// Strands (phase S8, ROADMAP S8, docs/research/particles.md §2.6 and §4): hair, fur, grass and fuzz grown over a part, as
// *parameters*: a part carries a `strands` spec (how many to the square centimetre, how long, how thick, how they lie, curl and
// clump, how stiff they are, their colour and sheen, a seed). The strands themselves are not saved and not parts of the tree:
// they are worked out from those numbers (`growStrands`: the same numbers, the same strands, in any browser: only IEEE `+ - * /
// sqrt` and the engine's own f32 sine and cosine, core/f32math.ts) when a project opens, when the Fast view draws (lines,
// render/preview.ts) and when the scene goes to an engine (io/rsb.ts: the `STRN` section, control points root to tip, which the
// engine turns into cubic Bézier segments with a fibre BSDF, rt-core `geometry::strands` and `bsdf::fibre`).
//
// **Placement** is S1's: the roots are the scatter points of the part (`scatterPoints`: by area over the faces that take them,
// a minimum distance by dart throwing), so a part's fur and its scatter lie by the same rules. **Growth.** Each strand has a
// stream of numbers of its own (the seed and its index), so it does not depend on how many come before it: its length (± a
// variation), the way it leans (from the surface normal towards the comb direction by `lay`, a little disordered by `messy`),
// a curl (a helix about its axis), a clump (its tip drawn towards the centre of the clump its root is in) and gravity (the
// tip droops by what the stiffness does not hold up).

import { cross, dot, length, normalize, scale, sub, add, type Vec3 } from './math';
import { sinCos, DEG_TO_RAD, f, mul as fmul } from './f32math';
import { getMesh } from './meshes';
import { effectiveVisible, worldMatrix, type NodeId } from './scene';
import { SCATTER_DEFAULTS, randomStream, scatterCount, scatterPoints, targetOf, type ScatterSpec } from './scatter';
import type { ActionBase, ProjectState } from './store';

// ---------------------------------------------------------------------------
// The parameters
// ---------------------------------------------------------------------------

/** The *Strands* section of a part: the fibres that grow over it. Every field has a default. */
export interface StrandSpec {
  /** Strands per square centimetre of the surface. */
  density: number;
  /** The most strands there are, whatever the density says. */
  limit: number;
  /** Which faces grow strands: all of them, or those that look up. */
  facing: 'ALL' | 'UP';
  /** The nearest two roots may be, millimetres (0: no minimum). */
  minDistanceMm: number;
  /** The mean length of a strand, millimetres, and how much it varies (0 to 1 of it). */
  lengthMm: number;
  lengthVar: number;
  /** The radius at the root, millimetres, and how much thinner the tip is (0: as thick, 1: a point). */
  radiusMm: number;
  taper: number;
  /** Control points of a strand (the smoothness of its curve), 3 to 9. */
  detail: number;
  /** How far the strand lies over from the surface's normal towards the comb direction, 0 (upright) to 1 (flat). */
  lay: number;
  /** The comb direction, degrees about the up axis (0: along +X). */
  combDeg: number;
  /** How disordered the direction is, 0 (combed) to 1 (wild). */
  messy: number;
  /** Turns of curl over a strand's length (0: straight), and the curl's radius as a share of the length. */
  curl: number;
  curlRadius: number;
  /** How much the tips are drawn together into clumps, 0 to 1, and the size of a clump, millimetres. */
  clump: number;
  clumpMm: number;
  /** How stiff a strand is: 1 holds its shape, 0 droops under its own weight. */
  stiffness: number;
  /** The fibre's colour (linear RGB) and its sheen: 0 a matt fibre, 1 a glossy one. */
  color: [number, number, number];
  shine: number;
  /** The seed: the same one gives the same strands. */
  seed: number;
}

/** The most strands one part grows in the page (the engine takes far more; the page keeps its memory and the file's size). */
export const STRAND_LIMIT = 300000;

/**
 * The defaults of a new Strands section (◆ the look: Fable's call, rule 11): a short, dense, warm brown pile that lies over a
 * little, as fur does; the presets of data/strands.ts are the finished looks.
 */
export const STRAND_DEFAULTS: Readonly<StrandSpec> = {
  density: 300,
  limit: 20000,
  facing: 'ALL',
  minDistanceMm: 0,
  lengthMm: 5,
  lengthVar: 0.3,
  radiusMm: 0.03,
  taper: 0.4,
  detail: 5,
  lay: 0.45,
  combDeg: 0,
  messy: 0.25,
  curl: 0,
  curlRadius: 0.04,
  clump: 0,
  clumpMm: 2,
  stiffness: 0.7,
  color: [0.14, 0.075, 0.035],
  shine: 0.5,
  seed: 1,
};

/** The limits of every number of the spec: the fields, in the order the section shows them. */
export const STRAND_RANGES = {
  density: { min: 0, max: 20000, step: 5 },
  limit: { min: 1, max: STRAND_LIMIT, step: 500 },
  minDistanceMm: { min: 0, max: 1e3, step: 0.05 },
  lengthMm: { min: 0.05, max: 500, step: 0.1 },
  lengthVar: { min: 0, max: 1, step: 0.05 },
  radiusMm: { min: 0.001, max: 5, step: 0.005 },
  taper: { min: 0, max: 1, step: 0.05 },
  detail: { min: 3, max: 9, step: 1 },
  lay: { min: 0, max: 1, step: 0.05 },
  combDeg: { min: 0, max: 360, step: 5 },
  messy: { min: 0, max: 1, step: 0.05 },
  curl: { min: 0, max: 8, step: 0.1 },
  curlRadius: { min: 0, max: 0.5, step: 0.01 },
  clump: { min: 0, max: 1, step: 0.05 },
  clumpMm: { min: 0.1, max: 200, step: 0.1 },
  stiffness: { min: 0, max: 1, step: 0.05 },
  shine: { min: 0, max: 1, step: 0.05 },
  seed: { min: 0, max: 0x7fffffff, step: 1 },
} as const satisfies Record<string, { min: number; max: number; step: number }>;

type NumericKey = keyof typeof STRAND_RANGES;

const clampTo = (k: NumericKey, v: unknown): number => {
  const r = STRAND_RANGES[k];
  const n = typeof v === 'number' && Number.isFinite(v) ? v : STRAND_DEFAULTS[k];
  const c = Math.min(r.max, Math.max(r.min, n));
  return k === 'limit' || k === 'seed' || k === 'detail' ? Math.round(c) : c;
};

/** A spec as this version reads it: every field there and within its range. */
export function sanitizeStrands(raw: unknown): StrandSpec {
  const o = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>;
  const col = Array.isArray(o.color) ? o.color : [];
  const channel = (i: number): number => {
    const v = col[i];
    return typeof v === 'number' && Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : STRAND_DEFAULTS.color[i];
  };
  return {
    density: clampTo('density', o.density),
    limit: clampTo('limit', o.limit),
    facing: o.facing === 'UP' ? 'UP' : 'ALL',
    minDistanceMm: clampTo('minDistanceMm', o.minDistanceMm),
    lengthMm: clampTo('lengthMm', o.lengthMm),
    lengthVar: clampTo('lengthVar', o.lengthVar),
    radiusMm: clampTo('radiusMm', o.radiusMm),
    taper: clampTo('taper', o.taper),
    detail: clampTo('detail', o.detail),
    lay: clampTo('lay', o.lay),
    combDeg: clampTo('combDeg', o.combDeg),
    messy: clampTo('messy', o.messy),
    curl: clampTo('curl', o.curl),
    curlRadius: clampTo('curlRadius', o.curlRadius),
    clump: clampTo('clump', o.clump),
    clumpMm: clampTo('clumpMm', o.clumpMm),
    stiffness: clampTo('stiffness', o.stiffness),
    color: [channel(0), channel(1), channel(2)],
    shine: clampTo('shine', o.shine),
    seed: clampTo('seed', o.seed),
  };
}

/** The fibre a spec makes (rt-core `bsdf::fibre::FibreParams`): the colour, and the roughnesses its shine sets. */
export interface StrandFibre {
  color: [number, number, number];
  melanin: boolean;
  eta: number;
  betaM: number;
  betaN: number;
  tiltDeg: number;
}

/** ◆ The sheen's mapping (Fable's call): a glossy fibre has narrow highlights along and around it; a matt one wide ones. */
export function fibreOf(spec: StrandSpec): StrandFibre {
  const s = Math.min(1, Math.max(0, spec.shine));
  return { color: [...spec.color], melanin: false, eta: 1.55, betaM: 0.8 - 0.65 * s, betaN: 0.7 - 0.45 * s, tiltDeg: 2 };
}

// ---------------------------------------------------------------------------
// Growth
// ---------------------------------------------------------------------------

const UP: Vec3 = [0, 0, 1];

/** The strands of a part: control points `(x, y, z, radius)` root to tip, and how many each strand has. */
export interface GrownStrands {
  points: Float32Array;
  counts: Uint32Array;
}

/** S1's placement for a spec: the same dart throwing over the faces, with the strand's density, limit and minimum distance. */
export function rootsSpec(spec: StrandSpec): ScatterSpec {
  return { ...SCATTER_DEFAULTS, mode: 'SURFACE', facing: spec.facing, density: spec.density, limit: spec.limit, minDistanceMm: spec.minDistanceMm, seed: spec.seed };
}

/** A direction across `n`, whatever `n` is. */
function across(n: Vec3): Vec3 {
  return normalize(Math.abs(n[0]) < 0.9 ? cross(n, [1, 0, 0]) : cross(n, [0, 1, 0]));
}

/** The 32-bit hash of three integers (a clump's cell). */
function cellHash(x: number, y: number, z: number, seed: number): number {
  let h = (Math.imul(x, 73856093) ^ Math.imul(y, 19349663) ^ Math.imul(z, 83492791) ^ Math.imul(seed | 0, 0x9e3779b1)) | 0;
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return (h ^ (h >>> 16)) >>> 0;
}

/** The strands of `spec` over `target` (world space, the part's triangles): deterministic from the numbers. */
export function growStrands(spec: StrandSpec, target: ReturnType<typeof targetOf>): GrownStrands {
  const roots = scatterPoints(rootsSpec(spec), target);
  const n = spec.detail;
  const points = new Float32Array(roots.length * n * 4);
  const counts = new Uint32Array(roots.length).fill(n);
  const [sc, cc] = sinCos(fmul(f(spec.combDeg), DEG_TO_RAD));
  const comb: Vec3 = [cc, sc, 0];
  const tipRadius = spec.radiusMm * (1 - spec.taper);
  roots.forEach(({ p, n: normal }, i) => {
    // A stream for each strand: it is the same strand whatever the others are.
    const rand = randomStream((Math.imul(spec.seed, 0x2545f491) ^ Math.imul(i + 1, 0x9e3779b1)) | 0, 3);
    const length0 = spec.lengthMm * (1 + spec.lengthVar * (2 * rand() - 1));
    // The direction: the normal, laid over towards the comb direction (across the normal) by `lay`.
    const along = sub(comb, scale(normal, dot(comb, normal)));
    const tangent = length(along) > 1e-6 ? normalize(along) : across(normal);
    let dir = normalize(add(scale(normal, 1 - spec.lay), scale(tangent, spec.lay)));
    // Disorder: a random push across the direction, as large as `messy` of it.
    const u = across(dir);
    const v = cross(dir, u);
    const [sa, ca] = sinCos(fmul(f(360 * rand()), DEG_TO_RAD));
    const push = spec.messy * Math.sqrt(rand());
    dir = normalize(add(dir, add(scale(u, ca * push), scale(v, sa * push))));
    const side = across(dir);
    const other = cross(dir, side);
    const phase = 360 * rand();
    // The clump the root is in: the centre of its cell of `clumpMm`, shifted by the cell's own hash.
    let pull: Vec3 = [0, 0, 0];
    if (spec.clump > 0) {
      const cell: Vec3 = [Math.floor(p[0] / spec.clumpMm), Math.floor(p[1] / spec.clumpMm), Math.floor(p[2] / spec.clumpMm)];
      const hx = cellHash(cell[0], cell[1], cell[2], spec.seed);
      const hy = cellHash(cell[0], cell[1], cell[2], spec.seed + 1);
      const centre: Vec3 = [(cell[0] + 0.25 + 0.5 * (hx / 4294967296)) * spec.clumpMm, (cell[1] + 0.25 + 0.5 * (hy / 4294967296)) * spec.clumpMm, p[2]];
      const to = sub(centre, p);
      pull = scale(sub(to, scale(normal, dot(to, normal))), spec.clump);
    }
    const [s0, c0] = sinCos(fmul(f(phase), DEG_TO_RAD));
    for (let k = 0; k < n; k++) {
      const s = k / (n - 1);
      let x = add(p, scale(dir, length0 * s));
      if (spec.curl > 0 && spec.curlRadius > 0) {
        const [sk, ck] = sinCos(fmul(f(phase + 360 * spec.curl * s), DEG_TO_RAD));
        const r = spec.curlRadius * length0;
        x = add(x, add(scale(side, r * (ck - c0)), scale(other, r * (sk - s0))));
      }
      // The tip is pulled to its clump and bent down by gravity as the square of the way along.
      x = add(x, scale(pull, s * s));
      x = add(x, scale(UP, -(1 - spec.stiffness) * length0 * s * s * 0.6));
      const o = (i * n + k) * 4;
      points[o] = x[0];
      points[o + 1] = x[1];
      points[o + 2] = x[2];
      points[o + 3] = spec.radiusMm + (tipRadius - spec.radiusMm) * s;
    }
  });
  return { points, counts };
}

// ---------------------------------------------------------------------------
// The scene: a part, its strands
// ---------------------------------------------------------------------------

/** What a resolved Strands section is. */
export interface StrandResult {
  /** The part they grow on. */
  target: NodeId;
  spec: StrandSpec;
  fibre: StrandFibre;
  points: Float32Array;
  counts: Uint32Array;
  /** The count the density and the limit asked for (more than `counts.length` when the minimum distance left no room). */
  wanted: number;
  /** Cubic Bézier segments (the engine's primitives): a strand of `n` points has `n - 1`. */
  segments: number;
  /** What the strands are made from (the spec, the mesh and its matrix): equal keys, equal strands (the card keeps its BVH by it). */
  key: string;
}

const cache = new Map<string, StrandResult | null>();
const CACHE_ENTRIES = 10;

/** The strands of a part: worked out from its numbers and its mesh and matrix, and kept for the last few. null: none. */
export function resolveStrands(state: ProjectState, id: NodeId): StrandResult | null {
  const spec = state.scene.nodes[id]?.strands;
  return spec ? resolveSpec(state, id, spec) : null;
}

/** The strands `spec` grows over part `id` (its own section, or M5b's fuzz of its fabric), kept for the last few. null: none. */
export function resolveSpec(state: ProjectState, id: NodeId, spec: StrandSpec): StrandResult | null {
  const node = state.scene.nodes[id];
  if (!node || node.kind !== 'PART' || !node.mesh) return null;
  const data = getMesh(node.mesh.id);
  if (!data || data.indices.length < 3) return null;
  const m = worldMatrix(state, id);
  const key = JSON.stringify([spec, node.mesh.id, m]);
  const hit = cache.get(key);
  if (hit !== undefined) {
    cache.delete(key);
    cache.set(key, hit);
    return hit;
  }
  const target = targetOf(data.positions, data.indices, node.mesh.bounds, m);
  const grown = growStrands(spec, target);
  const result: StrandResult = {
    target: id,
    spec,
    fibre: fibreOf(spec),
    points: grown.points,
    counts: grown.counts,
    wanted: scatterCount(rootsSpec(spec), target),
    segments: grown.counts.length * (spec.detail - 1),
    key,
  };
  cache.set(key, result);
  if (cache.size > CACHE_ENTRIES) cache.delete(cache.keys().next().value as string);
  return result;
}

/** Every resolved Strands section the scene shows (the part is visible and has strands). */
export function visibleStrands(state: ProjectState): StrandResult[] {
  const out: StrandResult[] = [];
  for (const [id, n] of Object.entries(state.scene.nodes)) {
    if (n.kind !== 'PART' || !n.strands || !n.mesh || !effectiveVisible(state, id)) continue;
    const r = resolveStrands(state, id);
    if (r && r.counts.length > 0) out.push(r);
  }
  return out;
}

// ---------------------------------------------------------------------------
// The store's actions
// ---------------------------------------------------------------------------

export type StrandsAction =
  /** Grows strands on a part (or changes them): the fields of `patch` over the part's own, or over the defaults. */
  | ({ type: 'strands/set'; id: NodeId; patch: Partial<StrandSpec> } & ActionBase)
  /** Takes the strands off a part. */
  | ({ type: 'strands/clear'; id: NodeId } & ActionBase);

export function reduceStrands(state: ProjectState, action: StrandsAction): ProjectState {
  const node = state.scene.nodes[action.id];
  if (!node || node.kind !== 'PART') return state;
  if (action.type === 'strands/clear') {
    if (!node.strands) return state;
    const { strands: _gone, ...rest } = node;
    return { ...state, scene: { ...state.scene, nodes: { ...state.scene.nodes, [node.id]: rest } } };
  }
  const base = node.strands ?? { ...STRAND_DEFAULTS };
  const next = sanitizeStrands({ ...base, ...action.patch });
  if (node.strands && JSON.stringify(node.strands) === JSON.stringify(next)) return state;
  return { ...state, scene: { ...state.scene, nodes: { ...state.scene.nodes, [node.id]: { ...node, strands: next } } } };
}
