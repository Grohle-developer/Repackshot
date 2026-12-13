// Veiling glare (phase O3, STUDIO-TOOLS §1): the low-frequency haze that stray light adds inside a lens. Light that a
// glass surface does not transmit is mostly reflected away, but a part of it is scattered (at the surface, in the
// coating, at the barrel) and reaches the sensor by a wrong path, as a wide, smooth, almost featureless lift of the
// blacks that grows with the light in the frame (Wikipedia's *Veiling glare* and *Lens flare*; the point-spread tails of
// Spencer, Shirley, Zimmerman and Greenberg, SIGGRAPH '95; research/optics.md §4.2).
//
// Where it is computed (decision of O3): in image space, on the render's linear image, by the image adjustments
// (core/image-finish.ts `veil`), not in the tracer. The veil is a convolution of the whole image with a PSF as wide as
// the picture whose weight is a few per cent: path-tracing it would spend samples on a smooth term and add noise to it,
// while the convolution costs a blurred copy, is the same on the CPU and native engines and on the GPU's accumulation
// (they all pass through the adjustments) and needs no shader change. What it gives up is the light from outside the
// frame: the veil is made of what the picture shows (past the frame's edge the light is taken to continue with the
// average of its neighbourhood); see the ROADMAP's O3 notes.
//
// The model is `I' = (1 − f) I + f (I ⊗ K)`: energy is moved, never made. `K` is a normalised wide kernel (`GLARE.sigma`,
// Gaussians of different widths: a core and a long tail); `f`, the veil fraction, is
//
//   f = control · GLARE.scatter · Σ R_i
//
// over the air–glass surfaces of the lens (the light each does not transmit: its reflectance at normal incidence in the
// green band, from the glass's index and its coating, as the engine's traced lens takes its surface transmission,
// rt-core `optics::traced::reflectance`, with the d line standing for the green band), `GLARE.scatter` the part of that
// lost light that ends up in the veil, and `control` the person's *Veiling glare* knob. More surfaces and a poorer
// coating give more; a lens whose every surface is multi-layer coated gives almost none.

import type { CoatingId, LensSurface } from '../data/lenses';
import { activeCamera } from './camera';
import type { ProjectState } from './store';
import { composeLens, type TracedLens } from './traced-lens';

/** The numbers of the veil (rule 11: for the lead's verdict). */
export const GLARE = {
  /** Share of the light a surface does not transmit that reaches the sensor as veil. */
  scatter: 0.15,
  /** The kernel: the Gaussians' standard deviations as a fraction of the picture's height, and the share of each. */
  sigma: [0.04, 0.12, 0.35],
  shares: [0.4, 0.35, 0.25],
  /** The control's range; 1 is the lens's own glare. */
  control: { min: 0, max: 2, start: 1 },
  /** The veil never takes more than this share of the light. */
  maxFraction: 0.5,
  /** The multi-layer coating's green-band reflectance (the engine's, rt-core `reflectance`). */
  multiReflectance: 0.0009,
  /** The index of the quarter-wave layer of the single coating (magnesium fluoride). */
  singleLayerIndex: 1.38,
} as const;

/** The reflectance of an air–glass surface at normal incidence, green band: the engine's formulas (rt-core `reflectance`). */
export function surfaceReflectance(coating: CoatingId, index: number): number {
  if (coating === 'none') {
    const r = (index - 1) / (index + 1);
    return r * r;
  }
  if (coating === 'single') {
    const nc2 = GLARE.singleLayerIndex * GLARE.singleLayerIndex;
    const r = (nc2 - index) / (nc2 + index);
    return r * r;
  }
  return GLARE.multiReflectance;
}

/** The sum of the reflectances of the air–glass surfaces of a lens's surfaces, in the order of the light. */
export function lensReflectance(surfaces: readonly Pick<LensSurface, 'glass' | 'coating'>[]): number {
  let sum = 0;
  for (let i = 0; i < surfaces.length; i++) {
    const s = surfaces[i];
    if (s.coating === null) continue;
    const after = s.glass?.nd ?? 1;
    const before = i === 0 ? 1 : (surfaces[i - 1].glass?.nd ?? 1);
    sum += surfaceReflectance(s.coating, Math.max(after, before));
  }
  return sum;
}

const cache = new WeakMap<TracedLens, number>();

/** The reflectance sum of a traced lens as the engine traces it (its coating, its edited elements, an adapter). */
export function tracedReflectance(t: TracedLens): number {
  let sum = cache.get(t);
  if (sum === undefined) {
    const c = composeLens(t);
    sum = c ? lensReflectance(c.surfaces) : 0;
    cache.set(t, sum);
  }
  return sum;
}

/** The person's *Veiling glare* of a traced lens, 0 (off) to 2; a lens of before O3 has none (0). */
export function glareControl(t: TracedLens): number {
  const g = t.glare;
  return typeof g === 'number' && Number.isFinite(g) ? Math.min(GLARE.control.max, Math.max(GLARE.control.min, g)) : 0;
}

/** The part of the light a traced lens turns into veil, 0 .. GLARE.maxFraction. */
export function veilFraction(t: TracedLens | null | undefined): number {
  if (!t) return 0;
  const f = glareControl(t) * GLARE.scatter * tracedReflectance(t);
  return f > GLARE.maxFraction ? GLARE.maxFraction : f > 0 ? f : 0;
}

/** The veil of a project's active camera: only a traced lens has surfaces to scatter at; the simple lens has none. */
export function veilOfProject(state: Pick<ProjectState, 'camera'>): number {
  return veilFraction(activeCamera(state as ProjectState).optics?.traced);
}
