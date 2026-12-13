// Lens effects (phase O6, STUDIO-TOOLS §1): ghost flare, the diffraction star, bloom and halation, dust and scratches.
// This file is the model: the controls a camera saves, the ghost list of a lens, and the plan the image adjustments run
// (`LensFxPlan`). The pixels are made in core/lens-effects-image.ts, from `finishLinear`, after the veil of O3.
//
// Where they are computed (decision of O6, as O3's): in image space, on the render's linear image, not in the tracer. A
// ghost path is a two-bounce path whose probability a path tracer cannot afford (research/optics.md §4.3: keep the main
// estimator ghost-free and add a deterministic flare pass for the brightest emitters), and the star and the halos are
// convolutions of the highlights. Doing them in the finishing pipeline makes them the same on the CPU, native and GPU
// engines, in every render, format and animation frame, with no change to the engine, the shader or the scene file.
//
// Ghosts (Lee and Eisemann 2013, *Practical Real-Time Lens-Flare Rendering*; Hullin et al. 2011; research §4.2–4.3).
// Light that reflects off a surface j of the prescription, again off an earlier surface i, and goes on to the sensor
// makes an image of the source: a ghost. For every pair of the lens's coated air–glass surfaces (N of them give
// N (N − 1) / 2 pairs), a paraxial trace along that path (written from the textbook paraxial equations, Welford's
// reflection as refraction with the negated index) gives
//   · its position: the ghost of a source at p is at c + k (p − c), with c the optical centre and k the ratio of the
//     ghost path's chief-ray height to the direct image's (a negative k is on the other side of the centre);
//   · its size: |A| times the entrance pupil, A the height on the sensor per unit of height at the entrance, since the
//     ghost is out of focus there; its shape is the iris (blades, roundness, rotation, turned half a turn when k < 0);
//   · its strength, per band: R_i R_j, the product of the two surfaces' reflectances (the engine's own coating curves,
//     rt-core `optics::traced::reflectance`, band by band), so a single-layer lens gives violet and amber ghosts and an
//     uncoated one white ghosts hundreds of times stronger than a multi-layer one.
// The list is made once per lens, by the lens alone (no image, no camera), cached on it, in `ghostList`.
//
// The numbers (rule 11, for the lead's verdict) are in `LENS_FX`. Deterministic: sums, products, quotients and square
// roots, and the engine's f32 sin/cos (core/f32math.ts) for angles; a seed per project for the dust.

import { sinCos } from './f32math';
import { composeLens, type TracedLens } from './traced-lens';
import type { CoatingId, LensSurface } from '../data/lenses';

/** What a camera saves of its lens effects (CameraOptics.effects); absent, or every control at 0: none. */
export interface LensEffects {
  /** Ghost flare, 0 (off) to 4; 1 is the lens's own (a traced lens only). */
  ghosts: number;
  /** Diffraction star, 0 (off) to 2; 1 is the nominal (needs an iris of three blades or more). */
  star: number;
  /** Bloom: the far tail of very bright lights, 0 (off) to 1. */
  bloom: number;
  /** Halation, the film's reddish halo around highlights, 0 (off) to 1. */
  halation: number;
  /** Specks of dust on the front element, 0 (none) to 1. */
  dust: number;
  /** Fine scratches on the front element, 0 (none) to 1. */
  scratches: number;
  /** The seed of the dust and the scratches: one per project, the same on every frame of an animation. */
  seed: number;
}

/** The numbers of the effects (rule 11: for the lead's verdict). */
export const LENS_FX = {
  /** Controls' ranges. */
  limits: { ghosts: { min: 0, max: 4, start: 1 }, star: { min: 0, max: 2, start: 1 }, unit: { min: 0, max: 1, start: 0.5 }, seed: { min: 0, max: 0xffffffff, start: 1 } },
  /** The exposed value above which a pixel is a source for ghosts and the star (what is over it is the source's light). */
  sourceThreshold: 2,
  /** At most this many sources are looked for (the brightest, each a cluster of nearby bright blocks). */
  maxSources: 8,
  /** The most ghosts drawn per source, the strongest first (a 20-surface lens has 190 pairs). */
  ghostCap: 12,
  /** A ghost's radius, as a fraction of the picture's height: never under the first; one over the second is not drawn (too faint, too costly). */
  ghostRadius: { min: 0.004, max: 2 },
  /** A ghost's edge, the circle of confusion of its defocus, as a fraction of its radius: from `min` (a nearly focused ghost) towards `max` (a strongly defocused one), by `spread / (spread + 1)`. */
  ghostEdge: { min: 0.06, max: 0.5 },
  /** A ghost whose brightest pixel would be under this (exposed) is not drawn. */
  ghostFloor: 1e-4,
  /** Star: the share of a source's light it adds at control 1, at f/∞ (times `stopFactor`). */
  starGain: 0.12,
  /** Star: the spikes' length as a fraction of the picture's height at f/8; it grows with the root of the f-number. */
  starLength: 0.2,
  /** Star: spikes are as long in each band as the wavelength: 610, 545 and 465 nm (the engine's bands) over 545. */
  starBands: [1.12, 1, 0.85],
  /** Bloom: the exposed value over which light blooms (with a knee of a quarter of it), and the share it moves at 1. */
  bloomThreshold: 3,
  bloomMax: 0.5,
  /** Bloom's kernel: Gaussians' standard deviations as fractions of the picture's height, and their shares. */
  bloomSigma: [0.05, 0.16],
  bloomShares: [0.5, 0.5],
  /** Halation: the exposed value over which light reaches the film base, the share of its luminance that returns at 1. */
  halationThreshold: 1.5,
  halationGain: 0.35,
  /** Halation's kernel (film base: narrower than the bloom's) and its colour (red, the anti-halation layer absent). */
  halationSigma: [0.012, 0.04],
  halationShares: [0.55, 0.45],
  halationTint: [1, 0.3, 0.08],
  /** Dust and scratches: the most of each at control 1. */
  dustMax: 70,
  scratchMax: 10,
  /** The f-number at which a stopped-down effect (the star, the dust) is half of what it will be. */
  stopRef: 8,
  /** The brightness (exposed) at which dust is half visible: it shows against bright, out-of-focus light, not in the dark. */
  dustHalf: 0.15,
} as const;

/** How much of its full effect a stopped-down one has at f-number `n`: 0 wide open, 1/2 at `stopRef`, near 1 at f/22. */
export function stopFactor(n: number): number {
  const q = n * n;
  const r = LENS_FX.stopRef * LENS_FX.stopRef;
  return n > 0 && Number.isFinite(n) ? q / (q + r) : 0;
}

/** The number of spikes of an iris of `blades` blades: n if n is even, 2n if odd (the opposite edges' pairs coincide); 0 for a round iris. */
export function spikeCount(blades: number): number {
  const n = Math.round(blades);
  if (!(n >= 3)) return 0;
  return n % 2 === 0 ? n : 2 * n;
}

const clampTo = (v: unknown, lo: number, hi: number, fallback: number): number => (typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : fallback);

/** The effects of a project file within their ranges, or undefined when it holds none (every project of before O6). */
export function normalizeLensEffects(v: unknown): LensEffects | undefined {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return undefined;
  const r = v as Partial<Record<keyof LensEffects, unknown>>;
  const L = LENS_FX.limits;
  const fx: LensEffects = {
    ghosts: clampTo(r.ghosts, L.ghosts.min, L.ghosts.max, 0),
    star: clampTo(r.star, L.star.min, L.star.max, 0),
    bloom: clampTo(r.bloom, 0, 1, 0),
    halation: clampTo(r.halation, 0, 1, 0),
    dust: clampTo(r.dust, 0, 1, 0),
    scratches: clampTo(r.scratches, 0, 1, 0),
    seed: Math.round(clampTo(r.seed, L.seed.min, L.seed.max, L.seed.start)),
  };
  return lensEffectsActive(fx) ? fx : undefined;
}

/** True when any control is above 0. */
export function lensEffectsActive(fx: LensEffects | undefined | null): boolean {
  return !!fx && (fx.ghosts > 0 || fx.star > 0 || fx.bloom > 0 || fx.halation > 0 || fx.dust > 0 || fx.scratches > 0);
}

/** A new set of effects with every control off and the project's seed. */
export function newLensEffects(): LensEffects {
  return { ghosts: 0, star: 0, bloom: 0, halation: 0, dust: 0, scratches: 0, seed: LENS_FX.limits.seed.start };
}

// ------------------------------------------------------------------------------------------------ the ghost list

/** One ghost of a lens: the double reflection at surfaces `i` and `j` (`i` < `j`, indices of the composed lens). */
export interface Ghost {
  i: number;
  j: number;
  /** Where the ghost of a source at p is: c + k (p − c). Negative: across the optical centre. */
  k: number;
  /** Its size, as the fraction of the entrance pupil's radius it covers on the sensor (|A|), in the green band. */
  spread: number;
  /**
   * Per band (red, green, blue): the same `k` and `spread` traced with the glass's index at that band's wavelength (the
   * engine's three-band Cauchy), so the bands of a ghost are a little apart and a little different in size when the glass
   * is dispersive, and identical when it is not. `k` and `spread` above are the green entry.
   */
  bands: [{ k: number; spread: number }, { k: number; spread: number }, { k: number; spread: number }];
  /** Its strength per band (red, green, blue): the product of the two surfaces' reflectances. */
  colour: [number, number, number];
  /** The mean of `colour`: what the list is sorted by. */
  strength: number;
}

const LAMBDA_D = 0.58756;
const LAMBDA_F = 0.48613;
const LAMBDA_C = 0.65627;
/** The engine's three bands, µm (rt-core `BAND_WAVELENGTHS_UM`). */
const BANDS_UM = [0.61, 0.545, 0.465];

/** The index of a glass in each band: the engine's two-term Cauchy through the d, F and C lines (`band_indices`). */
export function bandIndices(nd: number, vd: number): [number, number, number] {
  if (!(nd > 1) || !(vd > 0)) return [Math.max(nd, 1), Math.max(nd, 1), Math.max(nd, 1)];
  const b = (nd - 1) / (vd * (1 / (LAMBDA_F * LAMBDA_F) - 1 / (LAMBDA_C * LAMBDA_C)));
  const a = nd - b / (LAMBDA_D * LAMBDA_D);
  return [a + b / (BANDS_UM[0] * BANDS_UM[0]), a + b / (BANDS_UM[1] * BANDS_UM[1]), a + b / (BANDS_UM[2] * BANDS_UM[2])];
}

/** The reflectance of an air–glass surface per band, glass index per band `n`: the engine's (rt-core `reflectance`). */
export function bandReflectance(coating: CoatingId, n: readonly [number, number, number]): [number, number, number] {
  if (coating === 'none') return n.map((x) => ((x - 1) / (x + 1)) ** 2) as [number, number, number];
  if (coating === 'single') {
    const nc2 = 1.38 * 1.38;
    const r = (nc2 - n[1]) / (nc2 + n[1]);
    const base = r * r;
    return [base * (1.44 / 1.26), base, base * (1.62 / 1.26)];
  }
  return [0.0007, 0.0009, 0.0025];
}

const ghostCache = new WeakMap<TracedLens, readonly Ghost[]>();

/**
 * The ghosts of a traced lens, strongest first (ties by the surfaces' order), all of them (the cap is the plan's). Empty
 * for a lens with mirrors or cylinders (the catadioptric and the anamorphic adapter: their paraxial path is not this
 * one's), and for one with fewer than two coated air–glass surfaces.
 */
export function ghostList(t: TracedLens): readonly Ghost[] {
  let list = ghostCache.get(t);
  if (list === undefined) {
    const c = composeLens(t);
    list = c ? ghostsOfSurfaces(c.surfaces, c.stop) : [];
    ghostCache.set(t, list);
  }
  return list;
}

/** The ghost list of a sequence of surfaces with its stop (see `ghostList`). */
export function ghostsOfSurfaces(surfaces: readonly LensSurface[], stop: number): Ghost[] {
  const m = surfaces.length;
  if (m < 2 || surfaces.some((s) => s.kind === 'mirror' || s.kind === 'cylinder')) return [];
  const cur = surfaces.map((s) => (s.r === null || s.r === 0 ? 0 : 1 / s.r));
  // The index after each surface and before it, per band (red, green, blue).
  const afterB = [0, 1, 2].map((b) => surfaces.map((s) => (s.glass ? bandIndices(s.glass.nd, s.glass.vd)[b] : 1)));
  const beforeB = afterB.map((a) => a.map((_, k) => (k === 0 ? 1 : a[k - 1])));
  const gap = surfaces.map((s) => (s.d === null ? 0 : s.d));

  /** Traces the paraxial ray (y at the first surface, w = n u) along the path; reflect at j and then at i (−1: none). Returns the heights at the stop and at the last surface, and its final reduced angle. */
  const trace = (b: number, y0: number, w0: number, j: number, i: number): { yStop: number; y: number; w: number } => {
    let y = y0;
    let w = w0;
    let k = 0;
    let dir = 1;
    let s = 1;
    let reflected = false;
    let yStop = 0;
    const after = afterB[b];
    const before = beforeB[b];
    for (let guard = 0; guard < 4 * m + 8; guard++) {
      if (k === stop && dir === 1 && !reflected) yStop = y;
      const inAbs = dir === 1 ? before[k] : after[k];
      const outAbs = dir === 1 ? after[k] : before[k];
      let nIn = s * inAbs;
      let nOut = s * outAbs;
      if (j >= 0 && dir === 1 && k === j && !reflected) {
        nOut = -nIn;
        w -= y * cur[k] * (nOut - nIn);
        s = -s;
        dir = -1;
        reflected = true;
      } else if (j >= 0 && dir === -1 && k === i) {
        nOut = -nIn;
        w -= y * cur[k] * (nOut - nIn);
        s = -s;
        dir = 1;
      } else {
        w -= y * cur[k] * (nOut - nIn);
      }
      // To the next surface, in the medium the ray is now in (signed index nOut, signed distance).
      const next = k + dir;
      if (next >= m) return { yStop, y, w };
      if (next < 0) return { yStop, y, w: Number.NaN };
      const t = dir === 1 ? gap[k] : -gap[next];
      y += (t / nOut) * w;
      k = next;
    }
    return { yStop, y, w: Number.NaN };
  };

  // The direct path in green: the back focus (where a parallel ray focuses) fixes the sensor, which every band shares.
  const marginal = trace(1, 1, 0, -1, -1);
  if (!(Math.abs(marginal.w) > 1e-12) || !Number.isFinite(marginal.w)) return [];
  const bf = -marginal.y / marginal.w;
  if (!Number.isFinite(bf)) return [];
  const sensor = (r: { y: number; w: number }) => r.y + bf * r.w;
  // Per band: the chief ray through the stop (alpha) and where the direct image of a field angle lands (f).
  const chief: { alpha: number; f: number }[] = [];
  for (let band = 0; band < 3; band++) {
    const m1 = trace(band, 1, 0, -1, -1);
    const fld = trace(band, 0, 1, -1, -1);
    const alpha = Math.abs(m1.yStop) > 1e-12 ? -fld.yStop / m1.yStop : 0;
    const direct = trace(band, alpha, 1, -1, -1);
    const f = sensor(direct);
    if (!Number.isFinite(f) || !(Math.abs(f) > 1e-9)) return [];
    chief.push({ alpha, f });
  }

  const coated: number[] = [];
  const bands: [number, number, number][] = [];
  surfaces.forEach((s, k) => {
    if (s.coating === null || s.role === 'stop') return;
    const glass = s.glass ? s.glass : k > 0 ? surfaces[k - 1].glass : null;
    if (!glass) return;
    coated.push(k);
    bands.push(bandReflectance(s.coating, bandIndices(glass.nd, glass.vd)));
  });
  const out: Ghost[] = [];
  for (let a = 0; a < coated.length; a++) {
    for (let b = a + 1; b < coated.length; b++) {
      const i = coated[a];
      const j = coated[b];
      const tr = [0, 1, 2].map((band) => {
        const ray1 = trace(band, 1, 0, j, i);
        const ray2 = trace(band, chief[band].alpha, 1, j, i);
        return { k: sensor(ray2) / chief[band].f, spread: Math.abs(sensor(ray1)), ok: Number.isFinite(ray1.w) && Number.isFinite(ray2.w) };
      });
      if (!tr.every((x) => x.ok && Number.isFinite(x.k) && Number.isFinite(x.spread))) continue;
      const colour: [number, number, number] = [bands[a][0] * bands[b][0], bands[a][1] * bands[b][1], bands[a][2] * bands[b][2]];
      out.push({ i, j, k: tr[1].k, spread: tr[1].spread, bands: [tr[0], tr[1], tr[2]].map((x) => ({ k: x.k, spread: x.spread })) as Ghost['bands'], colour, strength: (colour[0] + colour[1] + colour[2]) / 3 });
    }
  }
  out.sort((p, q) => q.strength - p.strength || p.i - q.i || p.j - q.j);
  return out;
}

// ------------------------------------------------------------------------------------------------ the plan

/** What the image adjustments run of a project's lens effects: resolved, with no reference to the project. */
export interface LensFxPlan {
  /** Two plans with the same key give the same picture. */
  key: string;
  /** Ghosts: the strongest `ghostCap` of the lens's list, the knob, and the iris they take their shape from. */
  ghosts: { list: Ghost[]; gain: number } | null;
  /** The star: strength knob, the number of blades (its spikes), the iris's rotation. */
  star: { gain: number; blades: number } | null;
  bloom: number;
  halation: number;
  dust: number;
  scratches: number;
  seed: number;
  /** The iris of the camera, for the ghosts' shape and the spikes' angles. */
  iris: { blades: number; roundness: number; rotationDeg: number };
  /** The f-number, and the focal length as a fraction of the sensor's long side (so the plan does not depend on the picture's size). */
  fNumber: number;
  focalOverSensor: number;
}

/** The direction of the spikes of an iris of `blades` blades turned `rotationDeg`: radians, perpendicular to the edges. */
export function spikeAngles(blades: number, rotationDeg: number): number[] {
  const n = Math.round(blades);
  const s = spikeCount(n);
  const out: number[] = [];
  if (s === 0) return out;
  const base = (rotationDeg * Math.PI) / 180 + Math.PI / n;
  for (let k = 0; k < s; k++) out.push(base + (2 * Math.PI * k) / s);
  return out;
}

/** The unit vector of angle `a` (radians), by the engine's f32 sin/cos. */
export function unit(a: number): [number, number] {
  const [s, c] = sinCos(a);
  return [c, s];
}
