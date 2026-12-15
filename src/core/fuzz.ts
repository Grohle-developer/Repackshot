// Fuzz (phase M5b, ROADMAP M5): real fibres standing off a woven fabric, so that its silhouette and its grazing sheen read as velvet, flannel,
// felt, the skin of a peach or a tennis ball, and not only as a BRDF's sheen. They are S8's strands (core/strands.ts: a curve primitive with
// a BVH and a fibre BSDF, in the engine and on the card), *generated from the fabric*: the density, the length and the lean are the
// material's (`fuzzAmount`, `fuzzLengthMm`, `fuzzLean` of the WOVEN family), the colour is the fabric's mean colour made a little lighter.
// They grow on the parts that wear the material (the whole part; a part with faces of their own materials has none yet).
//
// Fibres this fine are cheap to look at and dear to trace (S8 measured fur filling the view at 189 ms a sample against 7 without), so the
// page keeps them bounded and short:
//  - a **cap** on the strands of a part (`FUZZ_PART_CAP`) and on the scene's (`FUZZ_SCENE_CAP`): a part with more area than the cap
//    covers at the density asked for is covered by fewer fibres, which the sheen makes up for;
//  - a **level of detail** by distance: when a fibre is shorter than a quarter of a pixel it is not grown, from there to two pixels
//    more and more of them are (the first of the part's strands: a strand does not depend on those after it, so the fibres of a
//    farther view are always among those of a nearer one, and nothing pops), at a sixteenth of the whole at a time;
//  - the **sheen blends**: a fabric's sheen lobe is what its unresolved fibres look like, so where fibres are drawn the lobe is lessened
//    by the share of them that is in view (`sheenScale`), and where they are not it is whole. Both ends are the sheen the fabric
//    always had, and between them the two change together.
// The Fast view shows the sheen alone (the status bar says so). Nothing here changes a fabric whose `fuzzAmount` is 0.

import { clamp, transformBox, type Box, type Mat4, type Vec3 } from './math';
import { getMesh } from './meshes';
import { wovenMeanColor } from './fabric';
import { SCATTER_DEFAULTS, scatterCount, targetOf } from './scatter';
import { effectiveVisible, worldMatrix, type NodeId } from './scene';
import { resolveSpec, sanitizeStrands, STRAND_DEFAULTS, type StrandResult, type StrandSpec } from './strands';
import type { ProjectState } from './store';
import { FUZZ_DEFAULTS, FUZZ_LIMITS } from '../data/weaves';
import type { MaterialParams } from '../data/types';

/** Strands a square centimetre of fabric has at `fuzzAmount` 1 (◆: a felt's coarse fuzz; velvet's finer pile is thinner, not denser). */
export const FUZZ_MAX_DENSITY = 4000;
/** The most fuzz strands one part grows, and the most the scene's parts grow together (◆: S8 measured 100,000 strands of fur at 1.84 times a sample). */
export const FUZZ_PART_CAP = 60000;
export const FUZZ_SCENE_CAP = 120000;
/** ◆ The share of the sheen the fibres replace when all of them are in view: half (the threads' own fibres keep the rest of it). */
export const SHEEN_REPLACED = 0.5;
/** A fibre shorter than this many pixels is not grown; from here to `FULL_PIXELS` they come in. */
export const FUZZ_FADE_PIXELS = 0.25;
export const FUZZ_FULL_PIXELS = 2;
/** The share of the fibres in view moves in steps of a sixteenth (the strands the view keeps are the same for a while as the camera moves). */
export const FUZZ_STEPS = 16;
/** A fibre's radius over its length (◆: 0.02 mm for a 1.2 mm fibre; clamped to what a fibre of cloth is). */
const RADIUS_PER_LENGTH = 0.0167;
/** ◆ How much lighter the fibres are than the fabric's mean colour, a factor (their ends catch the light the weave shadows; a dark velvet stays dark: it is a factor and not a share of white). */
const LIGHTER = 1.2;

/** A woven fabric's fuzz, as its parameters say it. */
export interface FuzzSettings {
  /** Density as a share of `FUZZ_MAX_DENSITY`, 0 to 1. */
  amount: number;
  lengthMm: number;
  lean: number;
}

const num = (v: unknown, d: number): number => (typeof v === 'number' && Number.isFinite(v) ? v : d);

/** The fuzz of a fabric's parameters, or null when it has none (the family is WOVEN and `fuzzAmount` is above 0). */
export function fuzzOf(family: string, params: MaterialParams): FuzzSettings | null {
  if (family !== 'WOVEN') return null;
  const amount = clamp(num(params.fuzzAmount, FUZZ_DEFAULTS.amount), FUZZ_LIMITS.amount.min, FUZZ_LIMITS.amount.max);
  if (!(amount > 0)) return null;
  return {
    amount,
    lengthMm: clamp(num(params.fuzzLengthMm, FUZZ_DEFAULTS.lengthMm), FUZZ_LIMITS.lengthMm.min, FUZZ_LIMITS.lengthMm.max),
    lean: clamp(num(params.fuzzLean, FUZZ_DEFAULTS.lean), FUZZ_LIMITS.lean.min, FUZZ_LIMITS.lean.max),
  };
}

/** The Strands section the fabric's fuzz is: S8's own generator grows it. `seed` is the part's (two parts of one fabric grow different fuzz). */
export function fuzzSpec(fuzz: FuzzSettings, params: MaterialParams, seed: number): StrandSpec {
  const mean = wovenMeanColor(params);
  // ◆ A fibre of cloth is about 0.012 mm across at least (a short pile keeps its fibres, not thinner ones: coverage stays solid).
  const radius = clamp(fuzz.lengthMm * RADIUS_PER_LENGTH, 0.012, 0.04);
  return sanitizeStrands({
    ...STRAND_DEFAULTS,
    density: FUZZ_MAX_DENSITY * fuzz.amount,
    limit: FUZZ_PART_CAP,
    facing: 'ALL',
    lengthMm: fuzz.lengthMm,
    lengthVar: 0.4,
    radiusMm: radius,
    taper: 0.2,
    detail: 3,
    lay: fuzz.lean,
    combDeg: 0,
    messy: 0.6,
    curl: fuzz.lengthMm < 1 ? 0.1 : 0.3,
    curlRadius: 0.12,
    clump: 0,
    stiffness: 0.8,
    color: [Math.min(1, mean[0] * LIGHTER), Math.min(1, mean[1] * LIGHTER), Math.min(1, mean[2] * LIGHTER)],
    shine: 0.2,
    seed,
  });
}

/** How the camera sees: where it is, and how large a pixel is at a distance (an angle) or everywhere (orthographic: millimetres). */
export interface FuzzView {
  eye: Vec3;
  /** The angle a pixel covers, radians (perspective). */
  pixelAngle: number;
  /** Orthographic: the size of a pixel in millimetres (`pixelAngle` is then ignored). */
  pixelMm?: number;
}

/** The pixel angle of a camera of `focalMm` over a sensor whose longer side is `sensorMm` for an image whose longer side is `pixels`. */
export function pixelAngleOf(focalMm: number, sensorMm: number, pixels: number): number {
  return sensorMm / (Math.max(1, focalMm) * Math.max(1, pixels));
}

/**
 * The share of a fuzz's strands the view keeps, 0 to 1, in steps of a sixteenth. A fibre of `lengthMm` seen from `distanceMm` is
 * `lengthMm / pixel` pixels long: none of the fibres below `FUZZ_FADE_PIXELS`, all of them from `FUZZ_FULL_PIXELS`, a smooth step between.
 */
export function fuzzKeep(lengthMm: number, distanceMm: number, view: Pick<FuzzView, 'pixelAngle' | 'pixelMm'>): number {
  const pixel = view.pixelMm ?? Math.max(distanceMm, 0) * view.pixelAngle;
  const pixels = pixel > 0 ? lengthMm / pixel : Infinity;
  const t = clamp((pixels - FUZZ_FADE_PIXELS) / (FUZZ_FULL_PIXELS - FUZZ_FADE_PIXELS), 0, 1);
  const smooth = t * t * (3 - 2 * t);
  return Math.round(smooth * FUZZ_STEPS) / FUZZ_STEPS;
}

/** The sheen a fabric keeps when a share `keep` of its fuzz is in view (a factor of its `sheen`): all of it far off, `1 - SHEEN_REPLACED` of it near. */
export function sheenScale(keep: number): number {
  return 1 - SHEEN_REPLACED * clamp(keep, 0, 1);
}

/** The distance from the eye to a box (0 inside it). */
export function distanceToBox(eye: Vec3, box: Box): number {
  const d = [0, 1, 2].map((i) => Math.max(box.min[i] - eye[i], 0, eye[i] - box.max[i]));
  return Math.hypot(d[0], d[1], d[2]);
}

/** One part's fuzz: the part, its fuzzy material and how much of the fuzz is grown. */
export interface FuzzPart {
  part: NodeId;
  material: string;
  settings: FuzzSettings;
  spec: StrandSpec;
  /** Strands the density and the cap give over the part (before the level of detail). */
  full: number;
  /** Strands grown: `keep` of `full`, and fewer if the scene's cap says so. */
  count: number;
  /** The share of the fuzz that is in view (`count / full`): what the sheen lessens by. */
  keep: number;
}

/** What the camera makes of the scene's fuzz: each fuzzy part, and for each fuzzy material the largest share of its fuzz in view. */
export interface FuzzPlan {
  parts: FuzzPart[];
  materials: Map<string, number>;
}

const areaCache = new Map<string, number>();

/** The area of a part's faces in the world, in square millimetres, kept for the last few meshes and matrices. */
function areaOf(state: ProjectState, id: NodeId): number {
  const node = state.scene.nodes[id];
  const data = node?.mesh ? getMesh(node.mesh.id) : undefined;
  if (!node?.mesh || !data) return 0;
  const m = worldMatrix(state, id);
  const key = `${node.mesh.id}|${m.join(',')}`;
  const hit = areaCache.get(key);
  if (hit !== undefined) return hit;
  const target = targetOf(data.positions, data.indices, node.mesh.bounds, m);
  const spec = { ...SCATTER_DEFAULTS, mode: 'SURFACE' as const, facing: 'ALL' as const, density: 100, limit: 1e9 };
  const area = scatterCount(spec, target);
  areaCache.set(key, area);
  if (areaCache.size > 32) areaCache.delete(areaCache.keys().next().value as string);
  return area;
}

/** A number from a part's id: its fuzz is its own, and the same every time. */
export function partSeed(id: string): number {
  let h = 2166136261;
  for (let i = 0; i < id.length; i++) h = Math.imul(h ^ id.charCodeAt(i), 16777619);
  return (h >>> 1) & 0x7fffffff;
}

/**
 * The scene's fuzz for a camera: for every visible part that wears a fabric with fuzz, how many strands the density and the cap give, how
 * many of them the distance keeps, and so how much of the fuzz the sheen must give way to. `view` null: the whole fuzz (a count for the
 * inspector). The scene's cap thins every part's by the same factor.
 */
export function planFuzz(state: ProjectState, view: FuzzView | null): FuzzPlan {
  const parts: FuzzPart[] = [];
  for (const [id, node] of Object.entries(state.scene.nodes)) {
    if (node.kind !== 'PART' || !node.mesh || !node.material || node.faceMaterials?.length || !effectiveVisible(state, id)) continue;
    const mat = state.materials[node.material];
    const settings = mat ? fuzzOf(mat.family, mat.params) : null;
    if (!mat || !settings) continue;
    const spec = fuzzSpec(settings, mat.params, partSeed(id));
    // The strands the density asks for over the part's area (S8's own count), at most the cap.
    const full = Math.min(FUZZ_PART_CAP, Math.round((areaOf(state, id) / 100) * spec.density));
    if (full <= 0) continue;
    const box = transformBox(worldMatrix(state, id) as Mat4, node.mesh.bounds);
    const keep = view ? fuzzKeep(settings.lengthMm, distanceToBox(view.eye, box), view) : 1;
    parts.push({ part: id, material: node.material, settings, spec, full, count: Math.floor(full * keep), keep });
  }
  const total = parts.reduce((s, p) => s + p.count, 0);
  if (total > FUZZ_SCENE_CAP) {
    const k = FUZZ_SCENE_CAP / total;
    for (const p of parts) {
      p.count = Math.floor(p.count * k);
      p.keep = p.count / p.full;
    }
  }
  const materials = new Map<string, number>();
  for (const p of parts) materials.set(p.material, Math.max(materials.get(p.material) ?? 0, p.keep));
  return { parts, materials };
}

/**
 * The scene with each fuzzy fabric's sheen lessened by the share of its fuzz in view (`sheenScale`): the state the engine's materials are
 * written from. The fabrics with no fuzz in the plan, and the plan with none, give the same state back.
 */
export function withFuzzBlend(state: ProjectState, plan: FuzzPlan): ProjectState {
  if (plan.materials.size === 0) return state;
  const materials = { ...state.materials };
  for (const [id, keep] of plan.materials) {
    const mat = materials[id];
    if (!mat) continue;
    const sheen = clamp(num(mat.params.sheen, 0.3), 0, 1);
    materials[id] = { ...mat, params: { ...mat.params, sheen: sheen * sheenScale(keep) } };
  }
  return { ...state, materials };
}

/** The strands of one fuzzy part, as the engine reads them (a `StrandResult`): the first `count` of the part's `full` (S8's cache keeps the last few). */
export function resolveFuzz(state: ProjectState, p: FuzzPart): StrandResult | null {
  return p.count > 0 ? resolveSpec(state, p.part, { ...p.spec, limit: p.count }) : null;
}

/** The fuzz of the scene for a camera, as strands (S8's results, which the scene's file lists after the parts' own `visibleStrands`). */
export function visibleFuzz(state: ProjectState, view: FuzzView): StrandResult[] {
  const out: StrandResult[] = [];
  for (const p of planFuzz(state, view).parts) {
    const r = resolveFuzz(state, p);
    if (r && r.counts.length > 0) out.push(r);
  }
  return out;
}
