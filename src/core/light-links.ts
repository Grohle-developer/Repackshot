// L8: the fine control of a light: how much of it goes to the diffuse and to the specular lobes, which parts it lights
// and which cast its shadow, a flicker for the animation, and the solo of the viewport. The engine (rt-core light.rs,
// scene `LightLink`, the `LLNK` section) and the GPU shader do the lighting; this is what the page decides.
//
// The lobe classification the weights use (rt-core light.rs): the diffuse weight multiplies what the light gives the
// diffuse lobe of the surface it falls on; the specular weight, everything else the surface scatters: the specular
// lobes, the coat, the multiple-scattering compensation and what goes through the surface (refraction), so a light
// reached through glass is specular. It holds for what next-event estimation finds and for what a BSDF-sampled ray finds
// when it meets the light, by the lobe the ray left the last surface by, so both techniques agree and MIS stays unbiased.
// A particle's forward lobe (rain, dust) counts as diffuse; the environment and emissive meshes are not lights with
// weights.

import type { LightInstance } from './lighting';
import type { NodeId } from './scene';

/** A set of parts: only these (`include`) or all but these (`exclude`). `floor` puts the studio floor among them. */
export interface PartLink {
  mode: 'include' | 'exclude';
  /** The parts' node ids. */
  parts: NodeId[];
  floor?: boolean;
}

/** The flicker of a light in an animation: seeded noise, `amount` (0..1) of its power at `rate` changes a second. */
export interface LightFlicker {
  amount: number;
  /** Hertz: how many new random levels a second the noise passes through. */
  rate: number;
  seed: number;
}

/** The solo of the viewport (a view state, never project state): these lights alone, and the environment or not. */
export interface Solo {
  lights: readonly string[];
  environment: boolean;
}

export const FLICKER_DEFAULTS: LightFlicker = { amount: 0.3, rate: 8, seed: 1 };

const clamp01 = (v: number): number => (Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 1);

/** The diffuse and specular weights of a light (1 and 1 when it has none). */
export function lightWeights(l: Pick<LightInstance, 'diffuse' | 'specular'>): { diffuse: number; specular: number } {
  return { diffuse: l.diffuse === undefined ? 1 : clamp01(l.diffuse), specular: l.specular === undefined ? 1 : clamp01(l.specular) };
}

/** Whether a light carries anything of L8 that the engine reads (weights or a link). */
export function hasLightControl(l: Pick<LightInstance, 'diffuse' | 'specular' | 'link' | 'shadowLink'>): boolean {
  const w = lightWeights(l);
  return w.diffuse !== 1 || w.specular !== 1 || l.link !== undefined || l.shadowLink !== undefined;
}

/** The parts of a link that are still in the scene (a part that was deleted drops out of it). */
export function livePartLink(link: PartLink | undefined, exists: (id: NodeId) => boolean): PartLink | undefined {
  if (!link) return undefined;
  const parts = link.parts.filter(exists);
  return { ...link, parts, ...(link.floor ? { floor: true } : {}) };
}

/** The same link with `part` added or taken out (`add` false). A link with nothing in it is none (`undefined`) when `exclude`. */
export function togglePart(link: PartLink | undefined, part: NodeId | 'FLOOR', add: boolean, mode: PartLink['mode'] = 'include'): PartLink | undefined {
  const base: PartLink = link ?? { mode, parts: [] };
  if (part === 'FLOOR') {
    const next: PartLink = { ...base, parts: [...base.parts] };
    if (add) next.floor = true;
    else delete next.floor;
    return next;
  }
  const has = base.parts.includes(part);
  const parts = add ? (has ? base.parts : [...base.parts, part]) : base.parts.filter((p) => p !== part);
  return { ...base, parts };
}

/** The deterministic hash of two integers in [0, 1): a seeded lattice. */
function lattice(i: number, seed: number): number {
  let h = (Math.imul(i | 0, 0x9e3779b1) ^ Math.imul(seed | 0, 0x85ebca6b)) >>> 0;
  h = Math.imul(h ^ (h >>> 16), 0x7feb352d) >>> 0;
  h = Math.imul(h ^ (h >>> 15), 0x846ca68b) >>> 0;
  h = (h ^ (h >>> 16)) >>> 0;
  return h / 4294967296;
}

/**
 * The flicker of a light at time `t` (seconds), the factor its power is multiplied by: 1 plus `amount` times seeded value
 * noise in [-1, 1] that passes through `rate` new levels a second (smoothstep between them), never below 0. A pure
 * function of `(flicker, t)`: the same frame is the same everywhere, the viewport and the render alike.
 */
export function flickerFactor(f: LightFlicker | undefined, t: number): number {
  if (!f || !(f.amount > 0) || !(f.rate > 0)) return 1;
  const x = Math.max(0, t) * f.rate;
  const i = Math.floor(x);
  const u = x - i;
  const s = u * u * (3 - 2 * u);
  const a = lattice(i, f.seed) * 2 - 1;
  const b = lattice(i + 1, f.seed) * 2 - 1;
  return Math.max(0, 1 + clamp01(f.amount) * (a + (b - a) * s));
}

/** Whether light `id` is lit under `solo` (no solo: all are). */
export function litUnderSolo(solo: Solo | null | undefined, id: string): boolean {
  return !solo || solo.lights.includes(id);
}

/** `solo` with light `id` switched (a soloed light is added; the last one taken out ends the solo). */
export function toggleSolo(solo: Solo | null, id: string, on: boolean): Solo | null {
  const lights = (solo?.lights ?? []).filter((x) => x !== id);
  if (on) lights.push(id);
  return lights.length === 0 ? null : { lights, environment: solo?.environment ?? false };
}
