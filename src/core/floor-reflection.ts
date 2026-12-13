// E5b-2: which floor of the scene reflects, and how much. The studio's floor reflects when a set (L6) put a glossy or mirror
// floor under the product: its sheet (or the floor of its sweep) is a part with a catalogue material, and the engine
// reflects the product in it as in any shiny surface. The Fast preview draws a plausible version of that reflection
// (render/floor-mirror.ts) from what this says: the material's reflectance at normal incidence (the Fresnel term the
// shader grows towards grazing angles), and its roughness, which blurs the picture. Nothing here is drawn: it is read off
// the same material the engine reads, so Fast and the render agree on whether, and roughly how much.
//
// Not the shadow catcher (`studio.floor`, which only catches the shadow) and not `environment.groundReflection` (a slider
// that no engine draws yet): only a floor that is a part of the scene.

import type { MaterialInstance } from './materials';
import { effectiveVisible, type NodeId } from './scene';
import type { ProjectState } from './store';

/** The roughness above which a floor is left unreflected in Fast: the engine's reflection there is a smear nobody reads. */
export const REFLECTION_MAX_ROUGHNESS = 0.6;
/** The reflectance (largest channel, at normal incidence) below which it is not worth a second picture of the scene. */
export const REFLECTION_MIN_F0 = 0.03;

/** The floor Fast reflects the product in. */
export interface FloorReflection {
  /** The part that is the floor (a set's FLOOR sheet, or its BACKDROP sweep whose floor face is glossy). */
  node: NodeId;
  /** Which kind of piece it is: a sheet's top is its plane; a sweep's floor is the bottom of its box. */
  piece: 'FLOOR' | 'BACKDROP';
  material: string;
  /** Reflectance at normal incidence, linear RGB: ≈ 0.04 for a dielectric, the base colour for a metal. */
  f0: [number, number, number];
  /** The material's roughness, 0..1 (a sheet's own roughness is already in it). */
  roughness: number;
}

const clamp01 = (v: number): number => Math.min(1, Math.max(0, v));
const num = (v: unknown, fallback: number): number => (typeof v === 'number' && Number.isFinite(v) ? v : fallback);

/** The reflectance at normal incidence of a catalogue material, linear RGB (a dielectric's from its index, a metal's from its colour). */
export function f0Of(m: MaterialInstance): [number, number, number] {
  const p = m.params;
  const metallic = clamp01(num(p.metallic, 0));
  const ior = Math.max(1, num(p.ior, 1.5));
  const dielectric = ((ior - 1) / (ior + 1)) ** 2;
  const c = p.baseColor ?? [0.8, 0.8, 0.8, 1];
  const mix = (base: number): number => dielectric * (1 - metallic) + clamp01(base) * metallic;
  return [mix(c[0]), mix(c[1]), mix(c[2])];
}

/** The material of the floor of a node: its whole-part material, or the first face range's (a sweep with a glossy floor face). */
function floorMaterialOf(state: ProjectState, id: NodeId): string | null {
  const n = state.scene.nodes[id];
  if (!n) return null;
  if (n.setPiece?.kind === 'BACKDROP') return n.faceMaterials?.[0]?.material ?? null;
  return n.material ?? null;
}

/**
 * The floor of `state` that reflects, or null: none, or too rough, or too dull, or hidden. The first one in the tree when
 * a set has two (a sweep and a sheet on it: the sheet is the one that is on top).
 */
export function floorReflection(state: ProjectState): FloorReflection | null {
  const pieces = state.scene.roots.filter((r) => state.scene.nodes[r]?.setPiece && state.scene.nodes[r].setPiece!.kind !== 'CARD');
  // A sheet on a sweep lies above its floor: the sheet first.
  pieces.sort((a, b) => (state.scene.nodes[a].setPiece!.kind === 'FLOOR' ? 0 : 1) - (state.scene.nodes[b].setPiece!.kind === 'FLOOR' ? 0 : 1));
  for (const id of pieces) {
    const n = state.scene.nodes[id];
    if (!effectiveVisible(state, id)) continue;
    const key = floorMaterialOf(state, id);
    const m = key ? state.materials[key] : undefined;
    if (!m || m.family === 'EMISSIVE') continue;
    const roughness = clamp01(num(m.params.roughness, 0.5));
    const f0 = f0Of(m);
    if (roughness > REFLECTION_MAX_ROUGHNESS || Math.max(...f0) < REFLECTION_MIN_F0) continue;
    return { node: id, piece: n.setPiece!.kind === 'FLOOR' ? 'FLOOR' : 'BACKDROP', material: key!, f0, roughness };
  }
  return null;
}

/**
 * How far the reflection is blurred, as a fraction of the picture's height, for a roughness (a mirror 0, the limit
 * `REFLECTION_MAX_ROUGHNESS` about 6 %): the lobe's width grows with the square of the roughness, as the engine's GGX does.
 */
export function reflectionBlur(roughness: number): number {
  const r = clamp01(roughness);
  return 0.17 * r * r;
}

/**
 * The picture of the product reflected in the floor is made smaller while the camera moves (a gesture) and for a blurred
 * floor, where the detail is not there anyway: the fraction of the viewport's pixels each side has.
 */
export function mirrorScale(roughness: number, gesture: boolean): number {
  const base = roughness < 0.12 ? 1 : roughness < 0.35 ? 0.75 : 0.5;
  return gesture ? Math.max(0.25, base / 2) : base;
}
