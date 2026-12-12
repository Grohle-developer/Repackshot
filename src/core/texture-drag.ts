// Placing a material's texture by dragging (phase Y8). Pure: no DOM, no three.
//
// A mapping reads the image at `uv = R(rotation) · (c ⊙ repeat) + offset (+ 0.5)`, where `c` is the point's own
// coordinates in the projection (planar: its position over the image's size; cylindrical and spherical: turns and
// height or latitude; UV: the mesh's coordinates; BOX: the face axis' planar ones). Dragging is solving that for
// the mapping that keeps the texel the pointer grabbed (at `c0`) under the pointer now (at `c1`), after a zoom
// and a turn about it. One formula covers a move (`c1` is where the pointer went), a scale about the pointer
// and a turn about it; the inspector's offset, repeat and rotation are what changes.

import type { MeshData } from './meshes';
import type { TextureAxis, TextureMapping } from './textures';
import { boxCoords, planarCoords } from './textures';

/** The range the inspector lets a repeat take; a drag stops there rather than being refused. */
export const REPEAT_MIN = 0.01;
export const REPEAT_MAX = 1000;

const sectionIndices = (axis: TextureAxis): [number, number, number] => (axis === 'Z' ? [0, 1, 2] : axis === 'X' ? [1, 2, 0] : [2, 0, 1]);

/** The axis a face looks along most (what BOX uses under the pointer). */
export function dominantAxis(n: readonly number[]): TextureAxis {
  const a = [Math.abs(n[0]), Math.abs(n[1]), Math.abs(n[2])];
  return a[0] >= a[1] && a[0] >= a[2] ? 'X' : a[1] >= a[2] ? 'Y' : 'Z';
}

/**
 * The coordinates `c` (before repeat, turn and offset) a point of the part reads in a mapping: the arguments the
 * projection hands `transformUv`. `p` and `n` are in the part's own space (mm, Z up); `uv` is the mesh's
 * coordinates there (UV only); `boxAxis` is the face axis a BOX drag works on (its dominant one at the start).
 */
export function baseCoords(
  m: TextureMapping,
  p: readonly number[],
  n: readonly number[],
  aspect: number,
  uv: readonly [number, number] = [0, 0],
  boxAxis: TextureAxis = dominantAxis(n),
): [number, number] {
  const w = m.sizeMm;
  const h = m.sizeMm / (aspect > 0 ? aspect : 1);
  switch (m.projection) {
    case 'UV':
      return [uv[0], uv[1]];
    case 'PLANAR': {
      const [s, t] = planarCoords(m.axis, p);
      return [s / w, t / h];
    }
    case 'BOX': {
      const [s, t] = boxCoords(boxAxis, p, n);
      return [s / w, t / h];
    }
    case 'CYLINDRICAL':
    case 'SPHERICAL': {
      const [s, t, a] = sectionIndices(m.axis);
      let c = (Math.atan2(p[t], p[s]) + Math.PI / 2) / (2 * Math.PI);
      c -= Math.floor(c + 0.5);
      if (m.projection === 'CYLINDRICAL') return [c, p[a] / h];
      const r = Math.hypot(p[0], p[1], p[2]);
      return [c, r > 1e-12 ? Math.asin(Math.max(-1, Math.min(1, p[a] / r))) / Math.PI : 0];
    }
  }
}

/** A turn count brought to the shortest way round from `from` (the seam of a cylinder is not a jump). */
const nearestTurn = (c: number, from: number): number => c - Math.round(c - from);

const wrapDeg = (d: number): number => {
  const r = ((((d + 180) % 360) + 360) % 360) - 180;
  return r === -180 ? 180 : r;
};

const clampRepeat = (r: number): number => {
  const m = Math.min(REPEAT_MAX, Math.max(REPEAT_MIN, Math.abs(r)));
  return r < 0 ? -m : m;
};

const turned = (deg: number, x: number, y: number): [number, number] => {
  const a = (deg * Math.PI) / 180;
  const c = Math.cos(a);
  const s = Math.sin(a);
  return [c * x - s * y, s * x + c * y];
};

/**
 * The mapping after a drag: `m0` (the mapping when the gesture began) changed so that the texel at `c0` ends at
 * `c1`, with the image `zoom` times larger (its repeat divided by it) and turned `turnDeg` counter-clockwise, both
 * about that texel. A plain move has `zoom` 1, `turnDeg` 0 and `c1` where the pointer is now; a scale or a turn
 * about the pointer has `c1 = c0`. Returns only the fields that can change: offset, repeat, rotation.
 */
export function retarget(
  m0: Pick<TextureMapping, 'projection' | 'rotationDeg' | 'offset' | 'repeat'>,
  c0: readonly [number, number],
  c1: readonly [number, number],
  zoom = 1,
  turnDeg = 0,
): Pick<TextureMapping, 'rotationDeg' | 'offset' | 'repeat'> {
  const periodic = m0.projection === 'CYLINDRICAL' || m0.projection === 'SPHERICAL';
  const u1 = periodic ? nearestTurn(c1[0], c0[0]) : c1[0];
  const z = zoom > 0 ? zoom : 1;
  const repeat: [number, number] = [clampRepeat(m0.repeat[0] / z), clampRepeat(m0.repeat[1] / z)];
  const rotationDeg = wrapDeg(m0.rotationDeg + turnDeg);
  // Where the grabbed texel read before (without the 0.5 every projection but UV adds, which cancels) ...
  const before = turned(m0.rotationDeg, c0[0] * m0.repeat[0], c0[1] * m0.repeat[1]);
  // ... and where the new mapping would read the point the pointer is over; the offset closes the difference.
  const after = turned(rotationDeg, u1 * repeat[0], c1[1] * repeat[1]);
  return { rotationDeg, repeat, offset: [m0.offset[0] + before[0] - after[0], m0.offset[1] + before[1] - after[1]] };
}

/** The texture coordinates of the point `p` on triangle `face` of a mesh (barycentric), from the set the mapping names; null without any. */
export function uvAtPoint(mesh: Pick<MeshData, 'positions' | 'indices' | 'uvs' | 'uvs2'>, face: number, p: readonly number[], set: 0 | 1): [number, number] | null {
  const uvs = set === 1 ? mesh.uvs2 : mesh.uvs;
  if (!uvs) return null;
  const i = [mesh.indices[3 * face], mesh.indices[3 * face + 1], mesh.indices[3 * face + 2]];
  if (i.some((x) => x === undefined)) return null;
  const P = i.map((k) => [mesh.positions[3 * k], mesh.positions[3 * k + 1], mesh.positions[3 * k + 2]]);
  const e0 = [P[1][0] - P[0][0], P[1][1] - P[0][1], P[1][2] - P[0][2]];
  const e1 = [P[2][0] - P[0][0], P[2][1] - P[0][1], P[2][2] - P[0][2]];
  const d = [p[0] - P[0][0], p[1] - P[0][1], p[2] - P[0][2]];
  const dot = (a: number[], b: number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const d00 = dot(e0, e0);
  const d01 = dot(e0, e1);
  const d11 = dot(e1, e1);
  const d20 = dot(d, e0);
  const d21 = dot(d, e1);
  const den = d00 * d11 - d01 * d01;
  if (Math.abs(den) < 1e-18) return null;
  const v = (d11 * d20 - d01 * d21) / den;
  const w = (d00 * d21 - d01 * d20) / den;
  const u = 1 - v - w;
  const t = i.map((k) => [uvs[2 * k], uvs[2 * k + 1]]);
  return [u * t[0][0] + v * t[1][0] + w * t[2][0], u * t[0][1] + v * t[1][1] + w * t[2][1]];
}

/** How a wheel notch (`deltaY` in pixels, down is positive) zooms it: down shrinks it. */
export const zoomFromWheel = (deltaY: number): number => Math.exp(-Math.max(-300, Math.min(300, deltaY)) * 0.0015);

/** Within this many CSS pixels of the grabbed point the pointer's angle and distance mean nothing: a scale or a turn waits. */
export const GESTURE_MIN_RADIUS = 12;

/**
 * How far the pointer turned about the grabbed point on screen (CSS pixels, y down) between two positions, in
 * degrees counter-clockwise as the eye sees it (-180 to 180), so the texture turns the way the hand moves. Null while
 * either position is within `GESTURE_MIN_RADIUS` of the point.
 */
export function turnStep(center: readonly [number, number], from: readonly [number, number], to: readonly [number, number], minRadius = GESTURE_MIN_RADIUS): number | null {
  const [ax, ay] = [from[0] - center[0], center[1] - from[1]];
  const [bx, by] = [to[0] - center[0], center[1] - to[1]];
  if (Math.hypot(ax, ay) < minRadius || Math.hypot(bx, by) < minRadius) return null;
  const d = ((Math.atan2(by, bx) - Math.atan2(ay, ax)) * 180) / Math.PI;
  return wrapDeg(d);
}

/** The zoom a pointer's change of distance from the grabbed point gives (its distance now over the one it began at), or null within the radius. */
export function distanceZoom(center: readonly [number, number], from: readonly [number, number], to: readonly [number, number], minRadius = GESTURE_MIN_RADIUS): number | null {
  const d0 = Math.hypot(from[0] - center[0], from[1] - center[1]);
  const d1 = Math.hypot(to[0] - center[0], to[1] - center[1]);
  return d0 < minRadius || d1 < minRadius ? null : d1 / d0;
}
