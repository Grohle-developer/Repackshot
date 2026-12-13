// The baked interiors of the environment library (phase W2): a room, seen from a probe point as an equirectangular
// panorama, computed by our own code, no path tracer and no file: the room of src/data/environments.ts is a box of
// diffuse walls, a ceiling and a floor, with emitters (panels, tubes, spots, lamps, a skylight) and windows that look at
// an outdoor recipe (env-sky.ts).
//
// What is computed, in the order the pixel needs it:
//   1. Each of the six faces is divided into a grid of cells, and the irradiance each cell gets directly is summed from
//      the windows (the sky seen through them: a grid of points on the opening, each weighted by the cosines and the
//      inverse square) and from the emitters (the same, over points on the panel or the disc; a sphere is the
//      point-like closed form L pi r^2 / d^2 cos).
//   2. What the walls send back is the average interreflection of the closed room: the flux the first bounce reflects,
//      spread evenly over the room's surface, bouncing with its mean albedo: E_indirect = Phi / (A (1 - rho)). A single
//      number for the room, the cheap form of what a path tracer would converge to; it is why the walls of the baked
//      room are lit evenly where no light falls.
//   3. The sun that comes through a window is not smooth (it is a patch with edges), so it is computed per pixel: the
//      ray from the wall point to the sun leaves through the opening or not.
//   4. A pixel of the panorama is a ray from the probe: it ends at an emitter (its luminance), at an opening (the
//      sky outside, and the sun's disc, painted by the caller, only there), or at a wall (albedo times irradiance over
//      pi, the irradiance of the grid interpolated between the cells).
// The parallax of a panorama is right only at the probe point; the research asks for walls at least three times the
// product's size away from it, and the library's rooms are metres wide.

import type { EnvRoom, RoomEmitter, RoomFace, RoomWindow } from '../data/environments';
import { kelvinTint, LUX, CD, type Rgb, type SkyField } from './env-sky';

/** The per-column and per-row tables of the panorama that the builder keeps (env-recipes.ts). */
export interface RoomTables {
  w: number;
  h: number;
  cosPhi: Float64Array;
  sinPhi: Float64Array;
  st: Float64Array;
  ct: Float64Array;
}

/** A sky that is seen through windows, with the mask of the pixels that look at it (for the sun's disc). */
export interface RoomOutside {
  field: SkyField;
  tag: number;
}

export interface RoomResult {
  rgb: Float32Array;
  /** 0 where the pixel is not a window, else the tag of the sky it looks at. */
  mask: Uint8Array;
  outside: RoomOutside[];
}

const GRID = 24;
const FACES: readonly RoomFace[] = ['-X', '+X', '-Y', '+Y', '-Z', '+Z'];
type V3 = [number, number, number];

interface Face {
  axis: 0 | 1 | 2;
  sign: -1 | 1;
  plane: number;
  inward: V3;
  a: number;
  b: number;
  sizeA: number;
  sizeB: number;
  albedo: number;
}

interface Win {
  win: RoomWindow;
  face: number;
  field: SkyField;
  tag: number;
  /** Sample points on the opening and the area each stands for. */
  points: V3[];
  dA: number;
}

interface Emit {
  e: RoomEmitter;
  tint: Rgb;
  /** Sample points and the area each stands for (RECT, DISC). */
  points: V3[];
  dA: number;
}

function faceOf(room: EnvRoom, i: number): Face {
  const axis = (i >> 1) as 0 | 1 | 2;
  const sign: -1 | 1 = i & 1 ? 1 : -1;
  const others = [0, 1, 2].filter((k) => k !== axis);
  const inward: V3 = [0, 0, 0];
  inward[axis] = -sign;
  const albedo = room.albedo.faces?.[FACES[i]] ?? (i === 4 ? room.albedo.floor : i === 5 ? room.albedo.ceiling : room.albedo.wall);
  return { axis, sign, plane: sign < 0 ? 0 : room.size[axis], inward, a: others[0], b: others[1], sizeA: room.size[others[0]], sizeB: room.size[others[1]], albedo };
}

const dot3 = (a: readonly number[], b: readonly number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const lumOf = (c: readonly number[]) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];

/** True where (qa, qb), the face coordinates of a point, is on a bar between the panes of the window. */
function onBar(w: RoomWindow, qa: number, qb: number): boolean {
  const p = w.panes;
  if (!p) return false;
  const x = qa - (w.u - w.w / 2);
  const y = qb - (w.v - w.h / 2);
  const mx = Math.round((x / w.w) * p.cols);
  const my = Math.round((y / w.h) * p.rows);
  return (mx > 0 && mx < p.cols && Math.abs(x - (mx * w.w) / p.cols) < p.bar / 2) || (my > 0 && my < p.rows && Math.abs(y - (my * w.h) / p.rows) < p.bar / 2);
}

function inOpening(w: RoomWindow, qa: number, qb: number): boolean {
  return Math.abs(qa - w.u) <= w.w / 2 && Math.abs(qb - w.v) <= w.h / 2 && !onBar(w, qa, qb);
}

/** Bakes `room` into a `tb.w x tb.h` panorama; `lookup` gives the sky of an outdoor recipe key. */
export function buildRoom(room: EnvRoom, tb: RoomTables, lookup: (key: string) => SkyField): RoomResult {
  const { w, h } = tb;
  const faces = [0, 1, 2, 3, 4, 5].map((i) => faceOf(room, i));
  // The skies seen through the windows, each once.
  const outside: RoomOutside[] = [];
  const wins: Win[] = room.windows.map((win) => {
    const field = lookup(win.outside);
    let o = outside.find((s) => s.field === field);
    if (!o) {
      o = { field, tag: outside.length + 1 };
      outside.push(o);
    }
    const face = FACES.indexOf(win.face);
    const f = faces[face];
    const n = 8;
    const points: V3[] = [];
    for (let j = 0; j < n; j++) {
      for (let i = 0; i < n; i++) {
        const qa = win.u - win.w / 2 + ((i + 0.5) / n) * win.w;
        const qb = win.v - win.h / 2 + ((j + 0.5) / n) * win.h;
        if (onBar(win, qa, qb)) continue;
        const q: V3 = [0, 0, 0];
        q[f.axis] = f.plane;
        q[f.a] = qa;
        q[f.b] = qb;
        points.push(q);
      }
    }
    return { win, face, field, tag: o.tag, points, dA: (win.w * win.h) / (n * n) };
  });
  const emits: Emit[] = room.emitters.map((e) => {
    const tint = kelvinTint(e.k);
    const points: V3[] = [];
    let dA = 0;
    if (e.shape === 'RECT') {
      const na = Math.min(5, Math.max(1, Math.ceil(e.size[0] / 0.35)));
      const nb = Math.min(5, Math.max(1, Math.ceil(e.size[1] / 0.35)));
      for (let j = 0; j < nb; j++) for (let i = 0; i < na; i++) points.push([e.at[0] + ((i + 0.5) / na - 0.5) * e.size[0], e.at[1] + ((j + 0.5) / nb - 0.5) * e.size[1], e.at[2]]);
      dA = (e.size[0] * e.size[1]) / (na * nb);
    } else if (e.shape === 'DISC') {
      points.push([e.at[0], e.at[1], e.at[2]]);
      for (let k = 0; k < 6; k++) points.push([e.at[0] + 0.65 * e.r * Math.cos((k * Math.PI) / 3), e.at[1] + 0.65 * e.r * Math.sin((k * Math.PI) / 3), e.at[2]]);
      dA = (Math.PI * e.r * e.r) / 7;
    }
    return { e, tint, points, dA };
  });

  // Direct irradiance at a point of a surface with inward normal N: windows and emitters, scaled by `scale` (the emitters).
  const direct = (P: V3, N: V3, scale: number): Rgb => {
    const e: Rgb = [0, 0, 0];
    for (const wn of wins) {
      const nin = faces[wn.face].inward;
      for (const q of wn.points) {
        const dx = q[0] - P[0];
        const dy = q[1] - P[1];
        const dz = q[2] - P[2];
        const r2 = dx * dx + dy * dy + dz * dz;
        const r = Math.sqrt(r2);
        const cosP = (dx * N[0] + dy * N[1] + dz * N[2]) / r;
        const cosW = -(dx * nin[0] + dy * nin[1] + dz * nin[2]) / r;
        if (cosP <= 0 || cosW <= 0) continue;
        const L = wn.field.smoothAt([dx / r, dy / r, dz / r]);
        const k = (cosP * cosW * wn.dA) / r2;
        e[0] += L[0] * k;
        e[1] += L[1] * k;
        e[2] += L[2] * k;
      }
    }
    for (const em of emits) {
      const Lm = em.e.L * CD * scale;
      if (em.e.shape === 'SPHERE') {
        const dx = em.e.at[0] - P[0];
        const dy = em.e.at[1] - P[1];
        const dz = em.e.at[2] - P[2];
        const r = Math.sqrt(dx * dx + dy * dy + dz * dz);
        if (r <= em.e.r) continue;
        const cosP = (dx * N[0] + dy * N[1] + dz * N[2]) / r;
        if (cosP <= 0) continue;
        const k = (Lm * Math.PI * em.e.r * em.e.r * cosP) / (r * r);
        for (let c = 0; c < 3; c++) e[c] += k * em.tint[c];
        continue;
      }
      for (const s of em.points) {
        const dx = s[0] - P[0];
        const dy = s[1] - P[1];
        const dz = s[2] - P[2];
        const r2 = dx * dx + dy * dy + dz * dz;
        const r = Math.sqrt(r2);
        const cosP = (dx * N[0] + dy * N[1] + dz * N[2]) / r;
        const cosE = dz / r;
        if (cosP <= 0 || cosE <= 0) continue;
        const k = (Lm * cosP * cosE * em.dA) / r2;
        for (let c = 0; c < 3; c++) e[c] += k * em.tint[c];
      }
    }
    return e;
  };

  // The sun's irradiance at P (normal N): the ray to the sun leaves through an opening of a window that looks at that sky.
  const sunAt = (P: V3, N: V3): Rgb => {
    const e: Rgb = [0, 0, 0];
    for (const wn of wins) {
      const sun = wn.field.sun;
      if (!sun) continue;
      const cosN = dot3(sun.dir, N);
      if (cosN <= 0) continue;
      const f = faces[wn.face];
      const sa = sun.dir[f.axis] * f.sign;
      if (sa <= 1e-6) continue;
      const t = (f.plane - P[f.axis]) / sun.dir[f.axis];
      if (t <= 0) continue;
      if (inOpening(wn.win, P[f.a] + t * sun.dir[f.a], P[f.b] + t * sun.dir[f.b])) for (let c = 0; c < 3; c++) e[c] += sun.irradiance[c] * cosN;
    }
    return e;
  };

  const cellPoint = (f: Face, i: number, j: number): V3 => {
    const p: V3 = [0, 0, 0];
    p[f.axis] = f.plane;
    p[f.a] = ((i + 0.5) / GRID) * f.sizeA;
    p[f.b] = ((j + 0.5) / GRID) * f.sizeB;
    return p;
  };

  /** The room's grids for emitters scaled by `scale`: direct irradiance per cell, and the room's indirect irradiance. */
  const solve = (scale: number) => {
    const grids = faces.map((f) => {
      const g = new Float32Array(3 * GRID * GRID);
      for (let j = 0; j < GRID; j++) for (let i = 0; i < GRID; i++) g.set(direct(cellPoint(f, i, j), f.inward, scale), 3 * (j * GRID + i));
      return g;
    });
    let area = 0;
    let reflective = 0;
    let flux: Rgb = [0, 0, 0];
    faces.forEach((f, fi) => {
      const dA = (f.sizeA / GRID) * (f.sizeB / GRID);
      area += f.sizeA * f.sizeB;
      reflective += f.albedo * f.sizeA * f.sizeB;
      for (let j = 0; j < GRID; j++) {
        for (let i = 0; i < GRID; i++) {
          const s = sunAt(cellPoint(f, i, j), f.inward);
          for (let c = 0; c < 3; c++) flux[c] += f.albedo * (grids[fi][3 * (j * GRID + i) + c] + s[c]) * dA;
        }
      }
    });
    // The openings reflect nothing and the emitters' own surface is not counted.
    for (const wn of wins) reflective -= faces[wn.face].albedo * wn.win.w * wn.win.h;
    const rho = Math.min(0.98, Math.max(0, reflective / area));
    const indirect: Rgb = [flux[0] / (area * (1 - rho)), flux[1] / (area * (1 - rho)), flux[2] / (area * (1 - rho))];
    return { grids, indirect };
  };

  // A room without window tunes its emitters to the lux asked at a working plane.
  let scale = 1;
  if (room.tune && wins.length === 0) {
    const first = solve(1);
    const n = 10;
    let sum = 0;
    for (let j = 0; j < n; j++) {
      for (let i = 0; i < n; i++) {
        const P: V3 = [((i + 0.5) / n) * room.size[0], ((j + 0.5) / n) * room.size[1], room.tune.height];
        const e = direct(P, [0, 0, 1], 1);
        sum += lumOf(e) + lumOf(first.indirect);
      }
    }
    const mean = sum / (n * n);
    scale = mean > 0 ? (room.tune.lux * LUX) / mean : 1;
  }
  const { grids, indirect } = solve(scale);

  const rgb = new Float32Array(3 * w * h);
  const mask = new Uint8Array(w * h);
  const p = room.probe;
  const size = room.size;
  for (let y = 0; y < h; y++) {
    const st = tb.st[y];
    const dz = tb.ct[y];
    for (let x = 0; x < w; x++) {
      const dx = st * tb.cosPhi[x];
      const dy = -st * tb.sinPhi[x];
      const dir: V3 = [dx, dy, dz];
      let t = Infinity;
      let axis = 0;
      for (let k = 0; k < 3; k++) {
        const tk = dir[k] > 1e-12 ? (size[k] - p[k]) / dir[k] : dir[k] < -1e-12 ? -p[k] / dir[k] : Infinity;
        if (tk < t) {
          t = tk;
          axis = k;
        }
      }
      const pix = y * w + x;
      // An emitter in front of the wall.
      let hitT = t + 1e-9;
      let hit: Emit | null = null;
      for (const em of emits) {
        const e = em.e;
        let te = Infinity;
        if (e.shape === 'SPHERE') {
          const ox = p[0] - e.at[0];
          const oy = p[1] - e.at[1];
          const oz = p[2] - e.at[2];
          const b = ox * dx + oy * dy + oz * dz;
          const disc = b * b - (ox * ox + oy * oy + oz * oz - e.r * e.r);
          if (disc > 0) te = -b - Math.sqrt(disc);
        } else if (dz > 1e-9) {
          te = (e.at[2] - p[2]) / dz;
          if (te > 0) {
            const ix = p[0] + te * dx - e.at[0];
            const iy = p[1] + te * dy - e.at[1];
            const inside = e.shape === 'RECT' ? Math.abs(ix) <= e.size[0] / 2 && Math.abs(iy) <= e.size[1] / 2 : ix * ix + iy * iy <= e.r * e.r;
            if (!inside) te = Infinity;
          }
        }
        if (te > 0 && te < hitT) {
          hitT = te;
          hit = em;
        }
      }
      if (hit) {
        const L = hit.e.L * CD * scale;
        rgb[3 * pix] = L * hit.tint[0];
        rgb[3 * pix + 1] = L * hit.tint[1];
        rgb[3 * pix + 2] = L * hit.tint[2];
        continue;
      }
      const fi = axis * 2 + (dir[axis] > 0 ? 1 : 0);
      const f = faces[fi];
      const P: V3 = [p[0] + t * dx, p[1] + t * dy, p[2] + t * dz];
      P[axis] = f.plane;
      // An opening: the sky outside.
      let seen: Win | null = null;
      for (const wn of wins) if (wn.face === fi && inOpening(wn.win, P[f.a], P[f.b])) seen = wn;
      if (seen) {
        const L = seen.field.smoothAt(dir);
        rgb[3 * pix] = L[0];
        rgb[3 * pix + 1] = L[1];
        rgb[3 * pix + 2] = L[2];
        mask[pix] = seen.tag;
        continue;
      }
      // A wall: the grid's irradiance, interpolated, plus the sun and the room's indirect light.
      const fa = Math.min(GRID - 1, Math.max(0, (P[f.a] / f.sizeA) * GRID - 0.5));
      const fb = Math.min(GRID - 1, Math.max(0, (P[f.b] / f.sizeB) * GRID - 0.5));
      const i0 = Math.min(GRID - 2, Math.floor(fa));
      const j0 = Math.min(GRID - 2, Math.floor(fb));
      const ta = fa - i0;
      const tbb = fb - j0;
      const g = grids[fi];
      const s = sunAt(P, f.inward);
      for (let c = 0; c < 3; c++) {
        const top = g[3 * (j0 * GRID + i0) + c] * (1 - ta) + g[3 * (j0 * GRID + i0 + 1) + c] * ta;
        const bottom = g[3 * ((j0 + 1) * GRID + i0) + c] * (1 - ta) + g[3 * ((j0 + 1) * GRID + i0 + 1) + c] * ta;
        const e = top * (1 - tbb) + bottom * tbb + s[c] + indirect[c];
        rgb[3 * pix + c] = (f.albedo * e) / Math.PI;
      }
    }
  }
  return { rgb, mask, outside };
}
