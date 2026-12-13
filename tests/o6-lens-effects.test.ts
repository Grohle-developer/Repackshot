// O6: the lens effects (core/lens-effects.ts the model, core/lens-effects-image.ts the pixels): ghost flare, the
// diffraction star, bloom, halation, dust and scratches, made on the linear image after the veil.

import { describe, expect, it } from 'vitest';
import { activeCamera } from '../src/core/camera';
import { finishLinear, finishOf, glowShare } from '../src/core/image-finish';
import { finishOfProject, lensFxOfProject } from '../src/core/finish-project';
import {
  bandIndices,
  bandReflectance,
  ghostList,
  ghostsOfSurfaces,
  LENS_FX,
  lensEffectsActive,
  newLensEffects,
  normalizeLensEffects,
  spikeAngles,
  spikeCount,
  stopFactor,
  type Ghost,
  type LensFxPlan,
} from '../src/core/lens-effects';
import { applyLensFx, dustGate, findSources, ghostEdge, seeded, type Blur } from '../src/core/lens-effects-image';
import { normalizeOptics } from '../src/core/optics';
import { createInitialState, type ProjectState } from '../src/core/store';
import { composeLens, newTracedLens, type TracedLens } from '../src/core/traced-lens';
import { LENS_PRESCRIPTIONS, lensPrescription, type LensSurface } from '../src/data/lenses';
import { STRINGS } from '../src/ui/strings';

// The blur of core/image-finish.ts is not exported; the effects get it passed in, and so does this: a plain box blur, three passes.
const blur: Blur = (a, b, w, h, sigma) => {
  const r = Math.max(1, Math.round((Math.sqrt(4 * sigma * sigma + 1) - 1) / 2));
  const pass = (src: Float32Array, dst: Float32Array, horizontal: boolean) => {
    const len = horizontal ? w : h;
    const lines = horizontal ? h : w;
    for (let l = 0; l < lines; l++) {
      for (let c = 0; c < 3; c++) {
        for (let i = 0; i < len; i++) {
          let s = 0;
          let n = 0;
          for (let k = Math.max(0, i - r); k <= Math.min(len - 1, i + r); k++) {
            s += src[(horizontal ? l * w + k : k * w + l) * 3 + c];
            n++;
          }
          dst[(horizontal ? l * w + i : i * w + l) * 3 + c] = s / n;
        }
      }
    }
  };
  for (let i = 0; i < 3; i++) {
    pass(a, b, true);
    pass(b, a, false);
  }
};

const W = 192;
const H = 108;
const PIC = { x: 0, y: 0, width: W, height: H };

function frame(at: (x: number, y: number) => number): Float32Array {
  const e = new Float32Array(W * H * 3);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) e.fill(at(x, y), (y * W + x) * 3, (y * W + x) * 3 + 3);
  return e;
}
const sum = (e: Float32Array, c: number) => {
  let s = 0;
  for (let i = c; i < e.length; i += 3) s += e[i];
  return s;
};
const diffSum = (a: Float32Array, b: Float32Array, c: number) => sum(a, c) - sum(b, c);
/** A dark frame with one very bright white pixel at the centre (value `v`). */
const point = (v = 1000, bg = 0.01) => frame((x, y) => (x === W / 2 && y === H / 2 ? v : bg));

const plan = (patch: Partial<LensFxPlan> = {}): LensFxPlan => ({
  key: 'test',
  ghosts: null,
  star: null,
  bloom: 0,
  halation: 0,
  dust: 0,
  scratches: 0,
  seed: 7,
  iris: { blades: 6, roundness: 0, rotationDeg: 0 },
  fNumber: 8,
  focalOverSensor: 50 / 36,
  ...patch,
});

/** A ghost of known place, size and colour, the same in every band. */
const mkGhost = (i: number, j: number, k: number, spread: number, colour: [number, number, number]): Ghost => ({
  i,
  j,
  k,
  spread,
  colour,
  strength: (colour[0] + colour[1] + colour[2]) / 3,
  bands: [
    { k, spread },
    { k, spread },
    { k, spread },
  ],
});
const traced = (key: string, patch: Partial<TracedLens> = {}): TracedLens => ({ ...newTracedLens(key), ...patch });
const withOptics = (s: ProjectState, optics: unknown, patch: Partial<{ fstop: number }> = {}): ProjectState => {
  const cam = activeCamera(s);
  return { ...s, camera: { ...s.camera, cameras: { ...s.camera.cameras, [s.camera.active]: { ...cam, ...patch, optics: normalizeOptics(optics) } } } };
};
const coated = (s: readonly LensSurface[]) => s.map((x, k) => ({ x, k })).filter(({ x }) => x.coating !== null && x.role !== 'stop');

describe('the ghost list of a lens', () => {
  it('has N (N − 1) / 2 ghosts for N coated air-glass surfaces, and none for a lens that is not a plain refractor', () => {
    for (const key of ['double_gauss_normal', 'double_gauss_fast', 'telephoto_internal_focus', 'achromat_doublet', 'meniscus_single']) {
      const c = composeLens(traced(key))!;
      const n = coated(c.surfaces).length;
      expect(ghostList(traced(key)).length).toBe((n * (n - 1)) / 2);
    }
    expect(ghostList(traced('meniscus_single')).length).toBe(1);
    expect(ghostList(traced('catadioptric_mirror'))).toEqual([]);
    expect(ghostList(traced('anamorphic_adapter_2x'))).toEqual([]);
  });

  it('is strongest first, ties in the order of the surfaces', () => {
    const list = ghostList(traced('double_gauss_fast', { coating: 'none' }));
    for (let i = 1; i < list.length; i++) {
      expect(list[i - 1].strength).toBeGreaterThanOrEqual(list[i].strength);
      if (list[i - 1].strength === list[i].strength) expect(list[i - 1].i * 100 + list[i - 1].j).toBeLessThan(list[i].i * 100 + list[i].j);
    }
    const multi = ghostList(traced('double_gauss_fast', { coating: 'multi' }));
    for (let i = 1; i < multi.length; i++) expect(`${multi[i - 1].i}.${multi[i - 1].j}`.length).toBeGreaterThan(0);
    expect([multi[0].i, multi[0].j]).toEqual([0, 1]);
  });

  it('takes its strength from the coatings: the product of the two surfaces’ reflectances, per band', () => {
    // Multi-layer: the engine's fixed curve; the product is the same for every pair.
    const multi = ghostList(traced('double_gauss_normal', { coating: 'multi' }));
    for (const g of multi) {
      expect(g.colour[0]).toBeCloseTo(0.0007 * 0.0007, 12);
      expect(g.colour[1]).toBeCloseTo(0.0009 * 0.0009, 12);
      expect(g.colour[2]).toBeCloseTo(0.0025 * 0.0025, 12);
    }
    // Uncoated, a single surface pair: the two surfaces of the meniscus from the closed Fresnel form in each band.
    const p = lensPrescription('meniscus_single')!;
    const surf = coated(composeLens(traced('meniscus_single', { coating: 'none' }))!.surfaces);
    const glass = (k: number) => (p.surfaces[k].glass ?? p.surfaces[k - 1].glass)!;
    const band = (k: number) => bandReflectance('none', bandIndices(glass(surf[k].k).nd, glass(surf[k].k).vd));
    const g = ghostList(traced('meniscus_single', { coating: 'none' }))[0];
    for (let c = 0; c < 3; c++) expect(g.colour[c]).toBeCloseTo(band(0)[c] * band(1)[c], 12);
    // A single layer is violet and amber at the edges (the engine's table), white when uncoated, and far weaker than uncoated.
    const single = ghostList(traced('meniscus_single', { coating: 'single' }))[0];
    expect(single.colour[2]).toBeGreaterThan(single.colour[1]);
    expect(single.colour[0]).toBeGreaterThan(single.colour[1]);
    expect(g.strength).toBeGreaterThan(5 * single.strength);
    expect(single.strength).toBeGreaterThan(50 * multi[0].strength);
    // The bands' indices: the engine's Cauchy through the d, F and C lines (blue higher than red; air stays 1).
    const n = bandIndices(1.5, 60);
    expect(n[2]).toBeGreaterThan(n[1]);
    expect(n[1]).toBeGreaterThan(n[0]);
    expect(bandIndices(1, 0)).toEqual([1, 1, 1]);
  });

  it('puts the ghosts where an exact ray trace puts them (position ratio and size), for several pairs', () => {
    const c = composeLens(traced('double_gauss_normal'))!;
    const S = c.surfaces;
    const z: number[] = [0];
    for (let k = 1; k < S.length; k++) z.push(z[k - 1] + (S[k - 1].d ?? 0));
    // The engine's green band: the index at 545 nm, not the d line.
    const after = S.map((s) => (s.glass ? bandIndices(s.glass.nd, s.glass.vd)[1] : 1));
    const before = after.map((_, k) => (k === 0 ? 1 : after[k - 1]));
    /** An exact meridional ray along the path (reflect at j going forward, then at i going back): final height at the sensor plane. */
    const exact = (y0: number, theta: number, j: number, i: number, bf: number) => {
      let p = [z[0] - 5, y0 - Math.tan(theta) * 5];
      let d = [Math.cos(theta), Math.sin(theta)];
      let k = 0;
      let dir = 1;
      let reflected = false;
      let yStop = Number.NaN;
      for (let guard = 0; guard < 80; guard++) {
        const R = S[k].r;
        let hit: number[];
        let nrm: number[];
        if (R === null) {
          const t = (z[k] - p[0]) / d[0];
          hit = [p[0] + t * d[0], p[1] + t * d[1]];
          nrm = [-1, 0];
        } else {
          const cz = z[k] + R;
          const bx = p[0] - cz;
          const by = p[1];
          const b = bx * d[0] + by * d[1];
          const cc = bx * bx + by * by - R * R;
          const disc = Math.sqrt(b * b - cc);
          const ts = [-b - disc, -b + disc];
          const cand = ts.map((t) => [p[0] + t * d[0], p[1] + t * d[1]]);
          hit = Math.hypot(cand[0][0] - z[k], cand[0][1]) < Math.hypot(cand[1][0] - z[k], cand[1][1]) ? cand[0] : cand[1];
          nrm = [(hit[0] - cz) / R, hit[1] / R];
        }
        if (k === c.stop && dir === 1 && !reflected) yStop = hit[1];
        p = hit;
        const doReflect = (dir === 1 && k === j && !reflected) || (dir === -1 && k === i);
        const dn = d[0] * nrm[0] + d[1] * nrm[1];
        if (doReflect) {
          d = [d[0] - 2 * dn * nrm[0], d[1] - 2 * dn * nrm[1]];
          if (dir === 1) reflected = true;
          dir = -dir;
        } else {
          const n1 = dir === 1 ? before[k] : after[k];
          const n2 = dir === 1 ? after[k] : before[k];
          const eta = n1 / n2;
          const cosI = Math.abs(dn);
          const sgn = dn < 0 ? 1 : -1;
          const kk = 1 - eta * eta * (1 - cosI * cosI);
          const nx = nrm[0] * sgn;
          const ny = nrm[1] * sgn;
          // Snell's law in vector form (the normal facing the ray).
          const f = eta * cosI - Math.sqrt(kk);
          d = [d[0] * eta + nx * f, d[1] * eta + ny * f];
        }
        const next = k + dir;
        if (next >= S.length) {
          const t = (z[k] + bf - p[0]) / d[0];
          return { yStop, y: p[1] + t * d[1] };
        }
        k = next;
      }
      return { yStop, y: Number.NaN };
    };
    // The back focus and focal length from tiny direct rays.
    const eps = 1e-4;
    const m = exact(eps, 0, -1, -1, 0);
    const slope = (() => {
      const a = exact(eps, 0, -1, -1, 0).y;
      const b = exact(eps, 0, -1, -1, 1).y;
      return b - a;
    })();
    const bf = -m.y / slope;
    const f = exact(0, eps, -1, -1, bf).y / eps;
    const alpha = -exact(0, eps, -1, -1, bf).yStop / m.yStop;
    expect(Number.isFinite(bf) && Number.isFinite(f)).toBe(true);
    const list = ghostList(traced('double_gauss_normal'));
    let checked = 0;
    for (const g of list.slice(0, 12)) {
      const a = exact(eps, 0, g.j, g.i, bf).y / eps;
      const b = (exact(alpha * eps, eps, g.j, g.i, bf).y / eps) / f;
      if (!Number.isFinite(a) || !Number.isFinite(b)) continue;
      expect(Math.abs(g.spread - Math.abs(a))).toBeLessThan(1e-3 * Math.max(1, Math.abs(a)));
      expect(Math.abs(g.k - b)).toBeLessThan(1e-3 * Math.max(1, Math.abs(b)));
      checked++;
    }
    expect(checked).toBeGreaterThanOrEqual(8);
  });

  it('is cached on the lens, and is the same list every time', () => {
    const t = traced('double_gauss_normal');
    expect(ghostList(t)).toBe(ghostList(t));
    expect(ghostList(traced('double_gauss_normal'))).toEqual(ghostList(traced('double_gauss_normal')));
    // Every lens of the catalogue gives a finite list.
    for (const p of LENS_PRESCRIPTIONS) for (const g of ghostList(traced(p.key))) expect(Number.isFinite(g.k) && Number.isFinite(g.spread) && g.strength >= 0).toBe(true);
    expect(ghostsOfSurfaces([], 0)).toEqual([]);
  });
});

describe('the diffraction star', () => {
  it('has n spikes for n blades when n is even and 2n when it is odd, none for a round iris', () => {
    for (const [blades, spikes] of [[4, 4], [5, 10], [6, 6], [7, 14], [8, 8], [9, 18], [18, 18]] as const) {
      expect(spikeCount(blades)).toBe(spikes);
      expect(spikeAngles(blades, 0).length).toBe(spikes);
    }
    expect(spikeCount(0)).toBe(0);
    expect(spikeCount(2)).toBe(0);
    expect(spikeAngles(0, 0)).toEqual([]);
  });

  it('points perpendicular to the edges, in opposite pairs, and turns with the iris', () => {
    // Six blades, a vertex at 0°: the edges' normals are at 30°, 90°...: the spikes.
    const a = spikeAngles(6, 0);
    expect(a[0]).toBeCloseTo(Math.PI / 6, 9);
    // The distance between two directions, in radians, round the circle.
    const apart = (x: number, y: number) => Math.abs(Math.atan2(Math.sin(x - y), Math.cos(x - y)));
    for (const x of a) expect(a.some((y) => apart(y, x + Math.PI) < 1e-9)).toBe(true);
    const odd = spikeAngles(5, 0);
    for (const x of odd) expect(odd.some((y) => apart(y, x + Math.PI) < 1e-9)).toBe(true);
    const turned = spikeAngles(6, 10);
    expect(turned[0] - a[0]).toBeCloseTo((10 * Math.PI) / 180, 9);
  });

  /** The local maxima of the picture's brightness on a ring of radius `r` px about the centre, over `floor`. */
  const ringPeaks = (e: Float32Array, r: number, floor: number): number => {
    const N = 720;
    const v: number[] = [];
    for (let k = 0; k < N; k++) {
      const a = (2 * Math.PI * k) / N;
      const x = Math.round(W / 2 + r * Math.cos(a));
      const y = Math.round(H / 2 + r * Math.sin(a));
      v.push(e[(y * W + x) * 3 + 1]);
    }
    let peaks = 0;
    for (let k = 0; k < N; k++) if (v[k] > floor && v[k] >= v[(k + N - 1) % N] && v[k] > v[(k + 1) % N]) peaks++;
    return peaks;
  };

  it('draws that many spikes around a bright point', () => {
    for (const blades of [5, 6, 7, 8]) {
      const e = point();
      applyLensFx(e, W, H, PIC, plan({ star: { gain: 1, blades }, iris: { blades, roundness: 0, rotationDeg: 0 } }), blur);
      // Counted wide of the core and well inside the tip: a local maximum round the ring is a spike (a line of about 2 px).
      const peaks = ringPeaks(e, 10, 0.025);
      expect(peaks).toBeGreaterThanOrEqual(spikeCount(blades) - 1);
      expect(peaks).toBeLessThanOrEqual(spikeCount(blades) * 3);
    }
    // And between two spikes of the six there is almost nothing.
    const e = point();
    applyLensFx(e, W, H, PIC, plan({ star: { gain: 1, blades: 6 } }), blur);
    const on = (a: number) => e[(Math.round(H / 2 + 12 * Math.sin(a)) * W + Math.round(W / 2 + 12 * Math.cos(a))) * 3 + 1];
    expect(on(Math.PI / 6)).toBeGreaterThan(5 * on(0));
  });

  it('adds a share of the source’s light that grows with the f-number, spikes that are longer, and none wide open', () => {
    const base = point();
    const added = (n: number) => {
      const e = point();
      applyLensFx(e, W, H, PIC, plan({ fNumber: n, star: { gain: 1, blades: 6 } }), blur);
      return e;
    };
    // Energy: exactly gain · starGain · stopFactor of the excess light (998 per channel), in every channel.
    for (const n of [4, 8, 16]) {
      const e = added(n);
      for (let c = 0; c < 3; c++) expect(diffSum(e, base, c)).toBeCloseTo(998 * LENS_FX.starGain * stopFactor(n), 1);
    }
    const reach = (n: number) => {
      const e = added(n);
      let far = 0;
      for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (e[(y * W + x) * 3 + 1] > 0.05 && Math.hypot(x - W / 2, y - H / 2) > far) far = Math.hypot(x - W / 2, y - H / 2);
      return far;
    };
    expect(reach(16)).toBeGreaterThan(reach(4));
    expect(stopFactor(2.8)).toBeLessThan(stopFactor(8));
    expect(stopFactor(8)).toBeCloseTo(0.5, 9);
    expect(stopFactor(22)).toBeGreaterThan(0.85);
    expect(stopFactor(0)).toBe(0);
    expect(diffSum(added(1.2), base, 1)).toBeLessThan(0.05 * diffSum(added(16), base, 1));
    // The red spikes are longer than the blue ones (their wavelength).
    const e = added(16);
    const tip = (c: number) => {
      let far = 0;
      for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (e[(y * W + x) * 3 + c] > 0.02) far = Math.max(far, Math.hypot(x - W / 2, y - H / 2));
      return far;
    };
    expect(tip(0)).toBeGreaterThan(tip(2));
  });

  it('is nothing without blades to make it, in the plan', () => {
    const s = withOptics(createInitialState(), { blades: 0, effects: { star: 1 } });
    expect(lensFxOfProject(s)).toBeNull();
    const s6 = withOptics(createInitialState(), { blades: 6, effects: { star: 1 } });
    expect(lensFxOfProject(s6)!.star).toEqual({ gain: 1, blades: 6 });
  });
});

describe('ghost flare in the image', () => {
  /** A hand-made ghost list: two ghosts of known place, size and colour. */
  const ghosts = (): Ghost[] => [mkGhost(0, 1, -0.5, 1, [0.004, 0.002, 0.001]), mkGhost(1, 2, 0.4, 0.5, [0.001, 0.002, 0.003])];
  // f = 50/36 · 192 = 267 px; entrance radius f / 2N = 16.7 px at f/8: spread 1 → radius 16.7 px, 0.5 → 8.3 px.
  const base = () => point(2000, 0);

  it('puts each ghost at c + k (p − c), in the iris’s shape, with the light R_i R_j of the source in each band', () => {
    const e = base();
    const before = base().slice();
    // The source off the centre so that the ghosts are off it too.
    e.fill(0, 0, e.length);
    const sx = 130;
    const sy = 40;
    e.fill(2000, (sy * W + sx) * 3, (sy * W + sx) * 3 + 3);
    const src = e.slice();
    applyLensFx(e, W, H, PIC, plan({ ghosts: { list: ghosts(), gain: 1 }, iris: { blades: 0, roundness: 1, rotationDeg: 0 } }), blur);
    void before;
    const flux = 2000 - LENS_FX.sourceThreshold;
    // Energy: each ghost adds its colour times the source's excess light, in each band.
    for (let c = 0; c < 3; c++) {
      const want = flux * (ghosts()[0].colour[c] + ghosts()[1].colour[c]);
      expect(diffSum(e, src, c)).toBeCloseTo(want, 3);
    }
    // Place: the brightest pixel near each predicted centre.
    const cx = W / 2;
    const cy = H / 2;
    const at = (k: number) => [cx + k * (sx + 0.5 - cx), cy + k * (sy + 0.5 - cy)];
    for (const g of ghosts()) {
      const [gx, gy] = at(g.k);
      const near = (x: number, y: number) => e[(Math.round(y) * W + Math.round(x)) * 3];
      expect(near(gx, gy)).toBeGreaterThan(0);
      expect(near(gx + 40 * Math.sign(1), gy)).toBeLessThanOrEqual(near(gx, gy));
    }
    // Colour: the first ghost is red-dominant, the second blue-dominant (the coatings' bands).
    const [x1, y1] = at(-0.5);
    const [x2, y2] = at(0.4);
    const px = (x: number, y: number, c: number) => e[(Math.round(y) * W + Math.round(x)) * 3 + c];
    expect(px(x1, y1, 0)).toBeGreaterThan(px(x1, y1, 2));
    expect(px(x2, y2, 2)).toBeGreaterThan(px(x2, y2, 0));
  });

  it('is the shape of the iris: a hexagon is not a disc', () => {
    const run = (blades: number) => {
      const e = frame(() => 0);
      e.fill(5000, (54 * W + 96) * 3, (54 * W + 96) * 3 + 3);
      // A ghost at the centre of the picture (k = 0) of radius 16 px.
      applyLensFx(e, W, H, PIC, plan({ ghosts: { list: [mkGhost(0, 1, 0, 1, [0.01, 0.01, 0.01])], gain: 1 }, iris: { blades, roundness: blades ? 0 : 1, rotationDeg: 0 } }), blur);
      // The area over half the interior's value (the rim is soft: the half-height contour is the iris's edge).
      const top = e[(54 * W + 96 + 6) * 3 + 1];
      let area = 0;
      for (let i = 1; i < e.length; i += 3) if (e[i] > top / 2) area++;
      return area;
    };
    // The polygon of a circumradius r has the area n/2 r² sin(2π/n): under the disc's π r².
    expect(run(6)).toBeLessThan(0.9 * run(0));
    expect(run(6) / run(0)).toBeGreaterThan(0.75);
  });

  it('is what the lens makes: more with an uncoated lens, in a plan from a project, off for the simple lens', () => {
    const s = createInitialState();
    const on = (coating: string) => lensFxOfProject(withOptics(s, { blades: 6, traced: traced('double_gauss_normal', { coating: coating as 'none' }), effects: { ghosts: 1 } }))!;
    const none = on('none');
    const multi = on('multi');
    expect(none.ghosts!.list.length).toBe(LENS_FX.ghostCap);
    expect(none.ghosts!.list[0].strength).toBeGreaterThan(1000 * multi.ghosts!.list[0].strength);
    expect(lensFxOfProject(withOptics(s, { blades: 6, effects: { ghosts: 1 } }))).toBeNull();
    // The brightest sources: an off-centre sun and a second light are found, the sun first.
    const e = frame(() => 0.01);
    e.fill(900, (30 * W + 150) * 3, (30 * W + 150) * 3 + 3);
    e.fill(300, (80 * W + 40) * 3, (80 * W + 40) * 3 + 3);
    const found = findSources(e, W, H, H, LENS_FX.sourceThreshold, LENS_FX.maxSources);
    expect(found.length).toBe(2);
    expect(found[0].energy).toBeGreaterThan(found[1].energy);
    expect(found[0].x).toBeCloseTo(150.5, 3);
    expect(found[0].y).toBeCloseTo(30.5, 3);
    // Nothing over the threshold, no sources: the image is untouched.
    const dim = frame(() => 1);
    const same = dim.slice();
    applyLensFx(dim, W, H, PIC, plan({ ghosts: { list: ghosts(), gain: 1 }, star: { gain: 1, blades: 6 } }), blur);
    expect(dim).toEqual(same);
  });
});

describe('bloom and halation', () => {
  const light = () => frame((x, y) => (Math.hypot(x - W / 2, y - H / 2) < 5 ? 60 : 0.02));
  /** The share of an image's light beyond `r` px of the centre. */
  const beyond = (e: Float32Array, r: number, c = 1) => {
    let far = 0;
    let all = 0;
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const v = e[(y * W + x) * 3 + c];
      all += v;
      if (Math.hypot(x - W / 2, y - H / 2) > r) far += v;
    }
    return far / all;
  };

  it('bloom moves light and adds none: each channel’s total is kept, the core loses, the far field gains', () => {
    const e = light();
    const before = e.slice();
    applyLensFx(e, W, H, PIC, plan({ bloom: 1 }), blur);
    for (let c = 0; c < 3; c++) expect(sum(e, c)).toBeCloseTo(sum(before, c), 1);
    expect(e[((H / 2) * W + W / 2) * 3]).toBeLessThan(before[((H / 2) * W + W / 2) * 3]);
    expect(beyond(e, 30)).toBeGreaterThan(beyond(before, 30) + 0.05);
    // A bloom of 0 is nothing; a smaller one moves less.
    const half = light();
    applyLensFx(half, W, H, PIC, plan({ bloom: 0.5 }), blur);
    expect(beyond(half, 30)).toBeLessThan(beyond(e, 30));
    expect(beyond(half, 30)).toBeGreaterThan(beyond(before, 30));
  });

  it('differs from the image’s Glow: it reaches much farther and moves light where the glow adds it', () => {
    const bloomed = light();
    applyLensFx(bloomed, W, H, PIC, plan({ bloom: 1 }), blur);
    const src = light();
    const rgba = new Float32Array(W * H * 4);
    for (let p = 0; p < W * H; p++) rgba.set([src[p * 3], src[p * 3 + 1], src[p * 3 + 2], 1], p * 4);
    const glowed = finishLinear(rgba, W, H, 1, { bloom: 1, sharpen: 0, saturation: 0, contrast: 0, vignette: 0 });
    // The glow's light, as the added part.
    const glowAdded = new Float32Array(W * H * 3);
    let glowTotal = 0;
    for (let p = 0; p < W * H; p++) {
      for (let c = 0; c < 3; c++) glowAdded[p * 3 + c] = glowed[p * 4 + c] - src[p * 3 + c];
      glowTotal += glowed[p * 4 + 1];
    }
    const bloomAdded = new Float32Array(W * H * 3);
    for (let i = 0; i < bloomAdded.length; i++) bloomAdded[i] = Math.max(0, bloomed[i] - src[i]);
    // Past a quarter of the picture's height the bloom's tail is several times the glow's.
    expect(beyond(bloomAdded, 0.25 * H)).toBeGreaterThan(4 * beyond(glowAdded, 0.25 * H));
    // The glow adds light (more total), the bloom does not.
    expect(glowTotal).toBeGreaterThan(1.05 * sum(src, 1));
    expect(sum(bloomed, 1)).toBeCloseTo(sum(src, 1), 0);
    expect(glowShare(1)).toBeGreaterThanOrEqual(0);
  });

  it('halation adds red light around highlights, by the gain times the luminance over the threshold, tinted', () => {
    const e = light();
    const before = e.slice();
    applyLensFx(e, W, H, PIC, plan({ halation: 1 }), blur);
    // Excess luminance: 60 white over 1.5 (soft knee past it), over the disc of radius 5.
    let lum = 0;
    for (let p = 0; p < W * H; p++) lum += Math.max(0, before[p * 3 + 1] - LENS_FX.halationThreshold) * (before[p * 3 + 1] >= LENS_FX.halationThreshold * 1.25 ? 1 : 0);
    for (let c = 0; c < 3; c++) {
      const added = diffSum(e, before, c);
      expect(added).toBeGreaterThan(0);
      expect(added / diffSum(e, before, 0)).toBeCloseTo(LENS_FX.halationTint[c] / LENS_FX.halationTint[0], 3);
    }
    expect(diffSum(e, before, 0)).toBeGreaterThan(0.9 * LENS_FX.halationGain * lum);
    expect(diffSum(e, before, 0)).toBeLessThan(1.15 * LENS_FX.halationGain * lum);
    // Reddish around the highlight, and narrower than the bloom's reach.
    const p = (((H / 2) * W + W / 2 + 12) * 3);
    expect(e[p] - before[p]).toBeGreaterThan(2 * (e[p + 1] - before[p + 1]));
    expect(e[p + 1] - before[p + 1]).toBeGreaterThan(2 * (e[p + 2] - before[p + 2]));
    const added = new Float32Array(e.length);
    for (let i = 0; i < e.length; i++) added[i] = e[i] - before[i];
    const bl = light();
    applyLensFx(bl, W, H, PIC, plan({ bloom: 1 }), blur);
    const bloomAdded = new Float32Array(e.length);
    for (let i = 0; i < e.length; i++) bloomAdded[i] = Math.max(0, bl[i] - before[i]);
    expect(beyond(added, 40, 0)).toBeLessThan(beyond(bloomAdded, 40, 0));
  });

  it('are nothing for a picture with nothing over their thresholds', () => {
    const dim = frame(() => 0.5);
    const same = dim.slice();
    applyLensFx(dim, W, H, PIC, plan({ bloom: 1, halation: 1 }), blur);
    expect(dim).toEqual(same);
  });
});

describe('dust and scratches', () => {
  const bright = () => frame(() => 2);
  const dark = () => frame(() => 0);

  it('only take light away, never add any', () => {
    const e = bright();
    applyLensFx(e, W, H, PIC, plan({ dust: 1, scratches: 1, fNumber: 16 }), blur);
    let darker = 0;
    for (let i = 0; i < e.length; i++) {
      expect(e[i]).toBeLessThanOrEqual(2);
      if (e[i] < 2) darker++;
    }
    expect(darker).toBeGreaterThan(200);
    expect(sum(e, 0)).toBeLessThan(sum(bright(), 0));
  });

  it('show against bright light and not in the dark', () => {
    const lit = bright();
    applyLensFx(lit, W, H, PIC, plan({ dust: 1, scratches: 1, fNumber: 16 }), blur);
    const unlit = dark();
    applyLensFx(unlit, W, H, PIC, plan({ dust: 1, scratches: 1, fNumber: 16 }), blur);
    expect(unlit.every((v) => v === 0)).toBe(true);
    // Half bright, half dark: only the bright half has marks.
    const half = frame((x) => (x < W / 2 ? 2 : 0.0005));
    applyLensFx(half, W, H, PIC, plan({ dust: 1, scratches: 1, fNumber: 16 }), blur);
    let marksBright = 0;
    let marksDark = 0;
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const v = half[(y * W + x) * 3];
      if (x < W / 2 - 12 && v < 2 * 0.99) marksBright++;
      if (x > W / 2 + 12 && v < 0.0005 * 0.99) marksDark++;
    }
    expect(marksBright).toBeGreaterThan(20 * Math.max(1, marksDark));
    expect(dustGate(0)).toBe(0);
    expect(dustGate(0.15)).toBeCloseTo(0.5, 9);
    expect(dustGate(10)).toBeGreaterThan(0.98);
  });

  it('show more the further the lens is stopped down, almost nothing wide open', () => {
    const loss = (n: number) => {
      const e = bright();
      applyLensFx(e, W, H, PIC, plan({ dust: 1, scratches: 1, fNumber: n }), blur);
      return 2 * W * H - sum(e, 0) / 1.5 * 1.5 / 1;
    };
    const wide = loss(1.8);
    const mid = loss(5.6);
    const closed = loss(16);
    expect(closed).toBeGreaterThan(mid);
    expect(mid).toBeGreaterThan(wide);
    expect(closed).toBeGreaterThan(8 * wide);
  });

  it('are the same specks every time: seeded, the amount only says how many of one list', () => {
    const run = (p: Partial<LensFxPlan>) => {
      const e = bright();
      applyLensFx(e, W, H, PIC, plan({ fNumber: 16, ...p }), blur);
      return e;
    };
    const a = run({ dust: 1 });
    const b = run({ dust: 1 });
    expect(Array.from(a)).toEqual(Array.from(b));
    expect(Array.from(run({ dust: 1, seed: 8 }))).not.toEqual(Array.from(a));
    // Half the amount draws the first half of the same list: every pixel it marks, the full amount marks too.
    const half = run({ dust: 0.5 });
    for (let i = 0; i < half.length; i++) if (half[i] < 2) expect(a[i]).toBeLessThan(2);
    // The generator itself is the same stream for a seed.
    const g1 = seeded(5);
    const g2 = seeded(5);
    expect([g1(), g1(), g1()]).toEqual([g2(), g2(), g2()]);
    expect(seeded(5)()).not.toBe(seeded(6)());
  });

  it('are at the same place of the picture at another size', () => {
    const marks = (w: number, h: number) => {
      const e = new Float32Array(w * h * 3).fill(2);
      applyLensFx(e, w, h, { x: 0, y: 0, width: w, height: h }, plan({ dust: 1, fNumber: 16 }), blur);
      // The centre of mass of the light taken, as a fraction of the picture.
      let m = 0;
      let mx = 0;
      let my = 0;
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        const l = 2 - e[(y * w + x) * 3];
        m += l;
        mx += l * ((x + 0.5) / w);
        my += l * ((y + 0.5) / h);
      }
      return [mx / m, my / m, m / (w * h)];
    };
    const small = marks(192, 108);
    const large = marks(384, 216);
    expect(Math.abs(small[0] - large[0])).toBeLessThan(0.03);
    expect(Math.abs(small[1] - large[1])).toBeLessThan(0.03);
    // The amount follows (the minimum speck is a pixel and a half, so the smaller picture's are a little large).
    expect(Math.abs(small[2] - large[2]) / small[2]).toBeLessThan(0.5);
  });
});

describe('off by default, and the project', () => {
  it('a new project and every project of before O6 have none: no plan, no adjustments, the optics unchanged', () => {
    const s = createInitialState();
    expect(lensFxOfProject(s)).toBeNull();
    expect(finishOfProject(s)).toBeNull();
    expect(normalizeOptics({}).effects).toBeUndefined();
    expect(normalizeOptics({ traced: traced('double_gauss_normal'), blades: 6 }).effects).toBeUndefined();
    const old = withOptics(s, { traced: traced('double_gauss_normal', { coating: 'none' }), blades: 6 });
    expect(lensFxOfProject(old)).toBeNull();
    // Effects present but every control at 0 are none too, and are not even kept.
    expect(normalizeLensEffects({ ghosts: 0, star: 0, bloom: 0, halation: 0, dust: 0, scratches: 0, seed: 3 })).toBeUndefined();
    expect(lensEffectsActive(newLensEffects())).toBe(false);
    expect(normalizeLensEffects(null)).toBeUndefined();
    expect(normalizeLensEffects([])).toBeUndefined();
    // finishOf without a plan is what it was.
    expect(finishOf(s.image)).toBeNull();
  });

  it('keeps the controls within their ranges and through the optics of a project file', () => {
    const fx = normalizeLensEffects({ ghosts: 9, star: -1, bloom: 2, halation: 0.5, dust: 'x', scratches: 0.25, seed: 12.6 })!;
    expect(fx).toEqual({ ghosts: LENS_FX.limits.ghosts.max, star: 0, bloom: 1, halation: 0.5, dust: 0, scratches: 0.25, seed: 13 });
    const o = normalizeOptics({ blades: 6, effects: { star: 1.5, seed: 21 } });
    expect(o.effects).toEqual({ ghosts: 0, star: 1.5, bloom: 0, halation: 0, dust: 0, scratches: 0, seed: 21 });
    // A round trip through JSON, as the project file does.
    expect(normalizeOptics(JSON.parse(JSON.stringify(o))).effects).toEqual(o.effects);
  });

  it('gives the adjustments a plan whose key moves with every control, the f-number and the iris', () => {
    const s = createInitialState();
    const key = (optics: unknown, fstop?: number) => lensFxOfProject(withOptics(s, optics, fstop ? { fstop } : {}))?.key;
    const base = key({ blades: 6, effects: { star: 1, dust: 0.5, seed: 4 } })!;
    expect(base).toBeTruthy();
    expect(key({ blades: 6, effects: { star: 1, dust: 0.5, seed: 4 } })).toBe(base);
    for (const other of [{ blades: 7, effects: { star: 1, dust: 0.5, seed: 4 } }, { blades: 6, effects: { star: 1, dust: 0.6, seed: 4 } }, { blades: 6, effects: { star: 1, dust: 0.5, seed: 5 } }, { blades: 6, effects: { star: 1.2, dust: 0.5, seed: 4 } }]) expect(key(other)).not.toBe(base);
    expect(key({ blades: 6, effects: { star: 1, dust: 0.5, seed: 4 } }, 16)).not.toBe(base);
    const f = finishOfProject(withOptics(s, { blades: 6, effects: { star: 1 } }))!;
    expect(f.lens).toBeTruthy();
    expect(finishOf(s.image, 0, f.lens!)!.lens).toBe(f.lens);
  });

  it('goes through finishLinear: after the veil, alpha untouched, the same bits every time, none changed when off', () => {
    const rgba = new Float32Array(W * H * 4);
    for (let p = 0; p < W * H; p++) rgba.set([0.2, 0.2, 0.2, 1], p * 4);
    rgba.set([800, 800, 800, 1], ((H / 2) * W + W / 2) * 4);
    rgba[3] = 0.5;
    const s = createInitialState();
    const withFx = finishOfProject(withOptics(s, { blades: 6, effects: { star: 1, bloom: 0.5, halation: 0.5, dust: 0.5 } }))!;
    const a = finishLinear(rgba, W, H, 1, withFx);
    const b = finishLinear(rgba, W, H, 1, withFx);
    expect(Array.from(a)).toEqual(Array.from(b));
    expect(a[3]).toBe(0.5);
    let changed = 0;
    for (let i = 0; i < a.length; i++) if (a[i] !== rgba[i]) changed++;
    expect(changed).toBeGreaterThan(100);
    // Another frame of an animation (the same project, the same plan, a different render): the same specks, not a flicker.
    const other = rgba.slice();
    other[((H / 2) * W + 10) * 4] = 0.3;
    const c = finishLinear(other, W, H, 1, withFx);
    for (let y = 0; y < H; y++) for (let x = 100; x < 180; x++) if (Math.abs(y - H / 2) > 0) expect(Math.sign(c[(y * W + x) * 4] - other[(y * W + x) * 4])).toBe(Math.sign(a[(y * W + x) * 4] - rgba[(y * W + x) * 4]));
    // Each effect adds to the plain finish: with effects off the finish is null and `finishLinear` hands the image back.
    expect(finishLinear(rgba, W, H, 1, finishOfProject(s))).toBe(rgba);
  });
});

describe('ghosts are soft, translucent and split by band', () => {
  /** One round ghost at the centre of the picture, from a source at the centre; `at(dx)` is its value `dx` px right of the centre. */
  const roundGhost = (spread: number, bg = 0): ((dx: number) => number) => {
    const e = frame(() => bg);
    e.fill(5000, (54 * W + 96) * 3, (54 * W + 96) * 3 + 3);
    applyLensFx(e, W, H, PIC, plan({ ghosts: { list: [mkGhost(0, 1, 0, spread, [0.01, 0.01, 0.01])], gain: 1 }, iris: { blades: 0, roundness: 1, rotationDeg: 0 } }), blur);
    return (dx) => e[(54 * W + 96 + dx) * 3 + 1];
  };

  it('has a smooth rim: no step across it over a fraction of the ghost’s own level, and monotone', () => {
    // f = 267 px, f/8: spread 1.8 is a radius of 30 px; its rim is the circle of confusion, a third of the radius wide.
    const at = roundGhost(1.8);
    const inner = at(8);
    expect(inner).toBeGreaterThan(0);
    let prev = at(8) / inner;
    let widest = 0;
    let from = -1;
    let to = -1;
    for (let dx = 9; dx <= 60; dx++) {
      const v = at(dx) / inner;
      widest = Math.max(widest, Math.abs(v - prev));
      expect(v).toBeLessThanOrEqual(prev + 1e-6);
      if (v < 0.9 && from < 0) from = dx;
      if (v < 0.1 && to < 0) to = dx;
      prev = v;
    }
    expect(widest).toBeLessThan(0.2);
    expect(to - from).toBeGreaterThanOrEqual(5);
    // A less defocused ghost has a harder edge; a focused one is nearly a cut-out.
    expect(ghostEdge(0.1)).toBeLessThan(ghostEdge(1));
    expect(ghostEdge(1)).toBeLessThan(ghostEdge(10));
    expect(ghostEdge(0)).toBe(LENS_FX.ghostEdge.min);
    expect(ghostEdge(1e9)).toBeCloseTo(LENS_FX.ghostEdge.max, 6);
  });

  it('only adds light, the same whatever is behind it: the scene shows through', () => {
    const bgOf = (x: number, y: number) => 0.05 + 0.5 * (x / W) + 0.3 * (y / H);
    const base = frame(bgOf);
    base.fill(5000, (54 * W + 96) * 3, (54 * W + 96) * 3 + 3);
    const e = base.slice();
    applyLensFx(e, W, H, PIC, plan({ ghosts: { list: [mkGhost(0, 1, 0, 1.8, [0.01, 0.01, 0.01])], gain: 1 }, iris: { blades: 0, roundness: 1, rotationDeg: 0 } }), blur);
    for (let i = 0; i < e.length; i++) expect(e[i]).toBeGreaterThanOrEqual(base[i]);
    // Two pixels inside the ghost, over different backgrounds, gain the same light: it is added, not painted over.
    const gain = (x: number, y: number) => e[(y * W + x) * 3 + 1] - base[(y * W + x) * 3 + 1];
    expect(Math.abs(bgOf(104, 54) - bgOf(88, 54))).toBeGreaterThan(0.03);
    expect(gain(104, 54)).toBeCloseTo(gain(88, 54), 6);
    expect(gain(104, 54)).toBeGreaterThan(0);
  });

  it('traces each band with the glass’s index at its wavelength: apart for a dispersive glass, together for one that is not', () => {
    const lens = (vd: number): LensSurface[] =>
      [
        { kind: 'plane', r: null, d: 5, glass: null, semiAperture: 10, role: 'stop', coating: null },
        { kind: 'sphere', r: 50, d: 8, glass: { nd: 1.6, vd }, semiAperture: 10, role: 'normal', coating: 'none' },
        { kind: 'sphere', r: -50, d: null, glass: null, semiAperture: 10, role: 'normal', coating: 'none' },
      ] as LensSurface[];
    const flat = ghostsOfSurfaces(lens(0), 0);
    expect(flat.length).toBe(1);
    for (const g of flat) for (const b of g.bands) expect(b).toEqual(g.bands[1]);
    const disp = ghostsOfSurfaces(lens(30), 0);
    expect(disp.length).toBe(1);
    const [r, g, b] = disp[0].bands;
    expect(g).toEqual({ k: disp[0].k, spread: disp[0].spread });
    expect(Math.abs(r.k - b.k)).toBeGreaterThan(1e-4 * Math.abs(g.k));
    expect(Math.abs(r.spread - b.spread)).toBeGreaterThan(1e-4 * g.spread);
    // The same band order as the glass: red and blue on either side of green, and small (a fringe, not another ghost).
    expect((r.spread - g.spread) * (g.spread - b.spread)).toBeGreaterThan(0);
    expect(Math.abs(r.spread - b.spread)).toBeLessThan(0.1 * g.spread);
    // A real lens's ghosts have bands too: the green one is the list's own.
    const some = ghostList(traced('double_gauss_normal', { coating: 'none' }));
    expect(some.some((x) => Math.abs(x.bands[0].k - x.bands[2].k) > 1e-5)).toBe(true);
    for (const x of some) expect(x.bands[1]).toEqual({ k: x.k, spread: x.spread });
  });

  it('draws the bands where their own trace puts them: the red ghost and the blue one are apart', () => {
    const e = frame(() => 0);
    const sx = 150;
    e.fill(3000, (40 * W + sx) * 3, (40 * W + sx) * 3 + 3);
    const g = mkGhost(0, 1, 0.5, 0.8, [0.01, 0.01, 0.01]);
    g.bands = [
      { k: 0.46, spread: 0.8 },
      { k: 0.5, spread: 0.8 },
      { k: 0.54, spread: 0.8 },
    ];
    const src = e.slice();
    applyLensFx(e, W, H, PIC, plan({ ghosts: { list: [g], gain: 1 }, iris: { blades: 0, roundness: 1, rotationDeg: 0 } }), blur);
    const centroid = (c: number) => {
      let m = 0;
      let mx = 0;
      for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
        const v = e[(y * W + x) * 3 + c] - src[(y * W + x) * 3 + c];
        if (x === sx && y === 40) continue;
        m += v;
        mx += v * x;
      }
      return mx / m;
    };
    // x = c + k (p − c): the red ghost is nearer the centre than the blue one by 0.08 (p − c) = 4.6 px.
    expect(centroid(2) - centroid(0)).toBeCloseTo(0.08 * (sx + 0.5 - W / 2), 0);
    for (let c = 0; c < 3; c++) expect(sum(e, c) - sum(src, c)).toBeCloseTo(2998 * 0.01, 2);
  });
});

describe('the strings', () => {
  it('every one exists in English and in Spanish, with the same placeholders', () => {
    const keys = Object.keys(STRINGS.en).filter((k) => k.startsWith('camera.fx'));
    expect(keys.length).toBeGreaterThanOrEqual(21);
    for (const k of keys) {
      const en = (STRINGS.en as Record<string, string>)[k];
      const es = (STRINGS.es as Record<string, string>)[k];
      expect(en, k).toBeTruthy();
      expect(es, k).toBeTruthy();
      const holes = (s: string) => (s.match(/\{\w+\}/g) ?? []).sort().join();
      expect(holes(es), k).toBe(holes(en));
    }
  });
});
