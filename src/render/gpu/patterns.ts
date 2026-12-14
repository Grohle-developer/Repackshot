// G8: where the procedural wood and cloth lie on each part, for the GPU tracer: rt-core's pattern.rs `place` (the frame of
// a wood from the mesh's box, a cloth's from its corner, the knots where they meet the part's surface squarely), with
// the page's own ports of it (core/knots.ts, core/patterns.ts). The pattern itself is drawn by the shader
// (wgsl-patterns.ts) from its 25 numbers.
//
// The patterns of a part, in vec4s of the surfaces' buffer: how many, then each one's placement:
//
//   0   where its numbers are among its program's constants (-1: the material's own pattern), its kind (1 wood, 2 cloth, 3 woven),
//       its knots, their darkness
//   1   the frame's origin in the mesh's space, and the millimetres of a unit of it
//   2-4 the frame's axes
//   then four vec4 a knot (in the wood frame, mm): its origin and the distance to its middle; its axis and its radius
//       there; its flow and the angle of its crack; its across, and 1 when it has a crack

import { placeKnots, meetsSurface, woodFrame, type Knot } from '../../core/knots';
import type { Mat4 } from '../../core/math';
import { PATTERN_CLOTH, PATTERN_CONSTS, PATTERN_WOOD, recipeOf, type Recipe } from '../../core/patterns';
import { PATTERN_WOVEN } from '../../core/pattern-recipe';

/** vec4s of a placement before its knots, and of a knot. */
export const PATTERN_VEC4 = 5;
export const KNOT_VEC4 = 4;

/** A material's pattern, as the scene has it (src/io/rsb.ts `RsbPattern`). */
export interface GpuPattern {
  material: number;
  kind: number;
  colorA: readonly number[];
  colorB: readonly number[];
  scaleMm: number;
  params: readonly number[];
  variant: number;
  seed: number;
}

type V3 = [number, number, number];
interface PlacedMesh {
  positions: ArrayLike<number>;
  indices: ArrayLike<number>;
}

/** The 25 numbers of a pattern, in the order of `PATN` (what a pattern instruction's constants are). */
export function patternNumbers(p: GpuPattern): number[] {
  const out = [...p.colorA.slice(0, 3), ...p.colorB.slice(0, 3), p.scaleMm, ...Array.from({ length: 16 }, (_, i) => p.params[i] ?? 0), p.variant, p.seed];
  if (out.length !== PATTERN_CONSTS) throw new Error('a pattern of another size');
  return out;
}

/** The kinds the engine draws. */
export const isPatternKind = (kind: number): boolean => kind === PATTERN_WOOD || kind === PATTERN_CLOTH || kind === PATTERN_WOVEN;

/** Where a pattern lies on a part. */
export interface Placed {
  origin: V3;
  axes: [V3, V3, V3];
  mm: number;
  knots: Knot[];
  darkness: number;
}

/** The placements made, by mesh (its positions): a view that moves asks for the same ones again. */
const kept = new WeakMap<object, Map<string, Placed | null>>();

/**
 * pattern.rs `place`: the pattern of `numbers` (from `at`; `kind` 1 wood, 2 cloth) on the part of `mesh` placed by
 * `transform` (three rows of four); null when the recipe draws nothing.
 */
export function placePattern(mesh: PlacedMesh, transform: readonly number[], kind: number, numbers: ArrayLike<number>, at = 0): Placed | null {
  const key = `${kind}|${Array.from({ length: PATTERN_CONSTS }, (_, i) => numbers[at + i]).join()}|${transform.join()}|${mesh.indices.length}`;
  let of = kept.get(mesh.positions);
  if (!of) kept.set(mesh.positions, (of = new Map()));
  const was = of.get(key);
  if (was !== undefined) return was;
  // M5a: a woven fabric lies as a cloth does (from the box's corner, on the part's axes); the shader draws it, the page has no port of it.
  const scale = numbers[at + 6];
  const recipe = kind === PATTERN_WOVEN ? (scale > 0 && Number.isFinite(scale) ? 'WOVEN' : null) : recipeOf(kind, numbers, at);
  const made = place(mesh, transform, recipe);
  if (of.size > 64) of.clear();
  of.set(key, made);
  return made;
}

function place(mesh: PlacedMesh, t: readonly number[], recipe: Recipe | 'WOVEN' | null): Placed | null {
  if (!recipe) return null;
  const min: V3 = [Infinity, Infinity, Infinity];
  const max: V3 = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < mesh.positions.length; i++) {
    min[i % 3] = Math.min(min[i % 3], mesh.positions[i]);
    max[i % 3] = Math.max(max[i % 3], mesh.positions[i]);
  }
  if (mesh.positions.length === 0) return null;
  const size: V3 = [max[0] - min[0], max[1] - min[1], max[2] - min[2]];
  // bevel.rs `instance_scale`.
  const det = t[0] * (t[5] * t[10] - t[6] * t[9]) - t[1] * (t[4] * t[10] - t[6] * t[8]) + t[2] * (t[4] * t[9] - t[5] * t[8]);
  const scale = Math.cbrt(Math.abs(det));
  const mm = scale > 0 && Number.isFinite(scale) ? scale : 1;
  if (recipe === 'WOVEN' || recipe.kind === 'CLOTH') return { origin: min, axes: [[1, 0, 0], [0, 1, 0], [0, 0, 1]], mm, knots: [], darkness: 0 };
  const frame = woodFrame(min, size, mm);
  const { knots: ask } = recipe;
  let knots: Knot[] = [];
  if (ask.count > 0) {
    const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    const inFrame = (v: V3): V3 => [dot(v, frame.axes[0]), dot(v, frame.axes[1]), dot(v, frame.axes[2])];
    const centre = inFrame([min[0] + size[0] / 2 - frame.origin[0], min[1] + size[1] / 2 - frame.origin[1], min[2] + size[2] / 2 - frame.origin[2]]).map((v) => v * mm) as V3;
    const half = inFrame([size[0] / 2, size[1] / 2, size[2] / 2]).map((v) => Math.abs(v) * mm) as V3;
    const toMesh = (q: V3): V3 => [0, 1, 2].map((a) => frame.origin[a] + (frame.axes[0][a] * q[0] + frame.axes[1][a] * q[1] + frame.axes[2][a] * q[2]) / mm) as V3;
    // The mesh to the world, by columns.
    const m: Mat4 = [t[0], t[4], t[8], 0, t[1], t[5], t[9], 0, t[2], t[6], t[10], 0, t[3], t[7], t[11], 1];
    const all = Array.from({ length: Math.floor(mesh.indices.length / 3) }, (_, i) => i);
    const along = (k: Knot, s: number): V3 => [k.origin[0] + k.axis[0] * s, k.origin[1] + k.axis[1] * s, k.origin[2] + k.axis[2] * s];
    knots = placeKnots({ count: ask.count, diameterMm: ask.diameterMm, variation: ask.variation, darkness: ask.darkness, seed: ask.seed }, centre, half, (k, t0, t1) =>
      meetsSurface(mesh.positions, mesh.indices, all, m, toMesh(along(k, t0)), toMesh(along(k, t1))),
    );
  }
  return { origin: frame.origin, axes: frame.axes, mm, knots, darkness: ask.darkness };
}

/** A placement as the shader reads it; `k`: where its numbers are among its program's constants (-1: the material's own). */
export function placementRecord(k: number, kind: number, p: Placed): number[] {
  const out = [k, kind, p.knots.length, p.darkness, ...p.origin, p.mm, ...p.axes.flatMap((a) => [...a, 0])];
  for (const n of p.knots) out.push(...n.origin, n.middle, ...n.axis, n.radius, ...n.flow, n.crack ?? 0, ...n.across, n.crack === null || n.crack === undefined ? 0 : 1);
  if (out.length !== (PATTERN_VEC4 + KNOT_VEC4 * p.knots.length) * 4) throw new Error('a placement of another size');
  return out;
}
