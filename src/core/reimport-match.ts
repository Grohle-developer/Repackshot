// Re-import a changed model (phase Y2): which part of the new file is which part of the model in the project. Pure: no
// DOM, no store; it reads the parts' meshes from the registry (core/meshes.ts) and nothing else.
//
// Every part gets a fingerprint (its names from the model's root, the centre and size of its box, its triangles, its
// area and a shape signature made of the area-weighted second moments of its surface), taken in the model's own space
// and, for the model in the project, at the pose it had when it was imported (`initial`), so a part the person moved
// still matches the file's. The matching goes through four tiers, each one over what the tiers before it left:
//
//   1. path     the same names from the model's root. Duplicated paths pair by similarity.
//   2. name     the same name, unique among the parts left on both sides (the path changed: a regrouping).
//   3. shape    names differ: the best mutual pair by geometry, accepted only when it clearly beats the next one.
//   4. none     unmatched: an old part with nothing to go to, or a new part (an addition).
//
// A match carries a confidence; under `MATCH_LIMITS.lowConfidence` the sheet asks for it to be confirmed.

import type { Vec3 } from './math';
import { mat4Compose, mat4Multiply, mat4Identity, transformPoint, type Mat4 } from './math';
import { getMesh } from './meshes';
import type { NodeId, SceneNode } from './scene';

/** What the matcher knows about a part. Names are the file's (`SceneNode.fileName`), not the ones the person gave. */
export interface PartFingerprint {
  id: NodeId;
  name: string;
  /** The names from just below the model down to the part, the part's own last. */
  path: string[];
  /** Centre and size of the part's box in the model's space, mm. */
  centre: Vec3;
  size: Vec3;
  triangles: number;
  /** Surface area in the model's space, mm². 0 when the mesh is not there. */
  area: number;
  /** Scale-free invariants of the surface's second moments (0s when the mesh is not there). */
  shape: Vec3;
}

export type MatchMethod = 'path' | 'name' | 'shape';

export interface PartMatch {
  /** The part of the project. */
  old: NodeId;
  /** The part of the file. */
  next: NodeId;
  method: MatchMethod;
  /** 0..1: how sure the matcher is. */
  confidence: number;
  /** 0..1: how alike the two parts are, whatever the tier that paired them. */
  similarity: number;
  /** Under `MATCH_LIMITS.lowConfidence`: the sheet asks for it to be confirmed. */
  low: boolean;
}

export interface MatchResult {
  matches: PartMatch[];
  /** Parts of the project nothing in the file corresponds to. */
  unmatchedOld: NodeId[];
  /** Parts of the file nothing in the project corresponds to: additions. */
  added: NodeId[];
}

/**
 * The thresholds, kept together so a test can pin them. They are conservative: a match under `lowConfidence` is
 * listed for the person to confirm, and the shape tier takes only what is clearly the best pair.
 */
export const MATCH_LIMITS = {
  /** A match under this confidence is "low": the sheet asks to confirm or pick another. */
  lowConfidence: 0.8,
  /** The shape tier proposes a pair only when its similarity reaches this. */
  shapeMin: 0.7,
  /** ...and when it beats the next best pair of either part by this much. */
  shapeMargin: 0.04,
  /** Size ratio (smaller over larger, per axis): full score from here, none at `sizeZero`. */
  sizeFull: 0.98,
  sizeZero: 0.5,
  /** Centre distance over the model's diagonal: full score up to here, none from `centreZero`. */
  centreFull: 0.005,
  centreZero: 0.15,
  /** Triangle count ratio. */
  trianglesFull: 0.9,
  trianglesZero: 0.3,
  /** Area ratio. */
  areaFull: 0.95,
  areaZero: 0.5,
  /** Relative distance of the shape signatures. */
  shapeFull: 0.03,
  shapeZero: 0.4,
} as const;

/** Weights of the five measures of the similarity; they add up to 1. */
export const SIMILARITY_WEIGHTS = { size: 0.25, centre: 0.25, area: 0.15, triangles: 0.1, shape: 0.25 } as const;

const SEP = '\u0001';
const pathKey = (p: readonly string[]): string => p.join(SEP);

/** 1 up to `full`, 0 from `zero`, linear between (`x` is a distance: lower is better). */
function ramp(x: number, full: number, zero: number): number {
  if (x <= full) return 1;
  if (x >= zero) return 0;
  return (zero - x) / (zero - full);
}

/** min/max of two non-negative numbers, 1 when both are about nothing. */
function ratio(a: number, b: number, eps: number): number {
  return (Math.min(a, b) + eps) / (Math.max(a, b) + eps);
}

/** The model's diagonal as the matcher measures distances by: the larger of the two models' boxes. */
export function modelDiagonal(...sets: readonly (readonly PartFingerprint[])[]): number {
  let best = 0;
  for (const parts of sets) {
    const lo = [Infinity, Infinity, Infinity];
    const hi = [-Infinity, -Infinity, -Infinity];
    for (const p of parts) {
      for (let k = 0; k < 3; k++) {
        lo[k] = Math.min(lo[k], p.centre[k] - p.size[k] / 2);
        hi[k] = Math.max(hi[k], p.centre[k] + p.size[k] / 2);
      }
    }
    if (Number.isFinite(lo[0])) best = Math.max(best, Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]));
  }
  return best;
}

/** How alike two parts are, 0..1, from their geometry alone. `diag` is the model's diagonal. */
export function similarity(a: PartFingerprint, b: PartFingerprint, diag: number): number {
  const L = MATCH_LIMITS;
  const eps = 1e-6 + 1e-4 * diag;
  let r = 1;
  for (let k = 0; k < 3; k++) r = Math.min(r, ratio(a.size[k], b.size[k], eps));
  const size = ramp(1 - r, 1 - L.sizeFull, 1 - L.sizeZero);
  const d = Math.hypot(a.centre[0] - b.centre[0], a.centre[1] - b.centre[1], a.centre[2] - b.centre[2]);
  const centre = ramp(diag > 0 ? d / diag : d, L.centreFull, L.centreZero);
  const triangles = ramp(1 - ratio(a.triangles, b.triangles, 0), 1 - L.trianglesFull, 1 - L.trianglesZero);
  // Without a mesh on either side the area and the shape say nothing: half a point, never a verdict.
  let area = 0.5;
  let shape = 0.5;
  if (a.area > 0 && b.area > 0) {
    area = ramp(1 - ratio(a.area, b.area, 0), 1 - L.areaFull, 1 - L.areaZero);
    let dist = 0;
    for (let k = 0; k < 3; k++) dist = Math.max(dist, Math.abs(a.shape[k] - b.shape[k]) / (Math.abs(a.shape[k]) + Math.abs(b.shape[k]) + 1e-9));
    shape = ramp(dist, L.shapeFull, L.shapeZero);
  }
  const w = SIMILARITY_WEIGHTS;
  return w.size * size + w.centre * centre + w.area * area + w.triangles * triangles + w.shape * shape;
}

const confidenceOf = (method: MatchMethod, sim: number): number => (method === 'path' ? 0.5 + 0.5 * sim : method === 'name' ? 0.4 + 0.6 * sim : 0.9 * sim);

function makeMatch(a: PartFingerprint, b: PartFingerprint, method: MatchMethod, diag: number): PartMatch {
  const sim = similarity(a, b, diag);
  const confidence = confidenceOf(method, sim);
  return { old: a.id, next: b.id, method, confidence, similarity: sim, low: confidence < MATCH_LIMITS.lowConfidence };
}

/** Pairs two lists one to one, best similarity first (ties: the order they are given in). */
function pairBest(olds: readonly PartFingerprint[], news: readonly PartFingerprint[], method: MatchMethod, diag: number): PartMatch[] {
  const all: { m: PartMatch; i: number; j: number }[] = [];
  olds.forEach((a, i) => news.forEach((b, j) => all.push({ m: makeMatch(a, b, method, diag), i, j })));
  all.sort((x, y) => y.m.similarity - x.m.similarity || x.i - y.i || x.j - y.j);
  const usedOld = new Set<number>();
  const usedNew = new Set<number>();
  const out: PartMatch[] = [];
  for (const { m, i, j } of all) {
    if (usedOld.has(i) || usedNew.has(j)) continue;
    usedOld.add(i);
    usedNew.add(j);
    out.push(m);
  }
  return out;
}

/** The parts of a model matched with the parts of a new version of it. */
export function matchParts(olds: readonly PartFingerprint[], news: readonly PartFingerprint[]): MatchResult {
  const diag = modelDiagonal(olds, news);
  const matches: PartMatch[] = [];
  let restOld = [...olds];
  let restNew = [...news];
  const take = (ms: readonly PartMatch[]): void => {
    matches.push(...ms);
    const o = new Set(ms.map((m) => m.old));
    const n = new Set(ms.map((m) => m.next));
    restOld = restOld.filter((p) => !o.has(p.id));
    restNew = restNew.filter((p) => !n.has(p.id));
  };

  // 1. The same path.
  const byPath = new Map<string, PartFingerprint[]>();
  for (const p of restNew) byPath.set(pathKey(p.path), [...(byPath.get(pathKey(p.path)) ?? []), p]);
  const groups = new Map<string, PartFingerprint[]>();
  for (const p of restOld) if (byPath.has(pathKey(p.path))) groups.set(pathKey(p.path), [...(groups.get(pathKey(p.path)) ?? []), p]);
  const pathMatches: PartMatch[] = [];
  for (const [key, os] of groups) pathMatches.push(...pairBest(os, byPath.get(key)!, 'path', diag));
  take(pathMatches);

  // 2. The same name, when it is unique on both sides among what is left.
  const count = (list: readonly PartFingerprint[]): Map<string, number> => {
    const c = new Map<string, number>();
    for (const p of list) c.set(p.name, (c.get(p.name) ?? 0) + 1);
    return c;
  };
  const oc = count(restOld);
  const nc = count(restNew);
  const newByName = new Map(restNew.map((p) => [p.name, p]));
  const nameMatches: PartMatch[] = [];
  for (const a of restOld) {
    const b = newByName.get(a.name);
    if (b && oc.get(a.name) === 1 && nc.get(a.name) === 1) nameMatches.push(makeMatch(a, b, 'name', diag));
  }
  take(nameMatches);

  // 3. The shape and the position: mutual best pairs that clearly beat the rest.
  const L = MATCH_LIMITS;
  const sims = new Map<string, number>();
  const key = (o: NodeId, n: NodeId): string => `${o}${SEP}${n}`;
  const candidates: { a: PartFingerprint; b: PartFingerprint; sim: number }[] = [];
  for (const a of restOld) {
    for (const b of restNew) {
      const sim = similarity(a, b, diag);
      sims.set(key(a.id, b.id), sim);
      if (sim >= L.shapeMin) candidates.push({ a, b, sim });
    }
  }
  candidates.sort((x, y) => y.sim - x.sim);
  const doneOld = new Set<NodeId>();
  const doneNew = new Set<NodeId>();
  const shapeMatches: PartMatch[] = [];
  for (const { a, b, sim } of candidates) {
    if (doneOld.has(a.id) || doneNew.has(b.id)) continue;
    let rival = 0;
    for (const n of restNew) if (n.id !== b.id && !doneNew.has(n.id)) rival = Math.max(rival, sims.get(key(a.id, n.id)) ?? 0);
    for (const o of restOld) if (o.id !== a.id && !doneOld.has(o.id)) rival = Math.max(rival, sims.get(key(o.id, b.id)) ?? 0);
    if (rival > sim - L.shapeMargin) continue;
    doneOld.add(a.id);
    doneNew.add(b.id);
    shapeMatches.push(makeMatch(a, b, 'shape', diag));
  }
  take(shapeMatches);

  return { matches, unmatchedOld: restOld.map((p) => p.id), added: restNew.map((p) => p.id) };
}

/** The parts of a list, the most alike to `part` first (what the sheet offers for "pick another"). */
export function rankCandidates(part: PartFingerprint, pool: readonly PartFingerprint[], diag: number): { id: NodeId; similarity: number }[] {
  return pool.map((p) => ({ id: p.id, similarity: similarity(part, p, diag) })).sort((x, y) => y.similarity - x.similarity);
}

// --- Fingerprints -----------------------------------------------------------------------------------------------

/** Closest distance of a point to a triangle (Ericson, Real-Time Collision Detection §5.1.5). */
export function pointTriangleDistance(p: Vec3, a: Vec3, b: Vec3, c: Vec3): number {
  const sub = (u: Vec3, v: Vec3): Vec3 => [u[0] - v[0], u[1] - v[1], u[2] - v[2]];
  const dot = (u: Vec3, v: Vec3): number => u[0] * v[0] + u[1] * v[1] + u[2] * v[2];
  const ab = sub(b, a);
  const ac = sub(c, a);
  const ap = sub(p, a);
  const d1 = dot(ab, ap);
  const d2 = dot(ac, ap);
  const at = (q: Vec3): number => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
  if (d1 <= 0 && d2 <= 0) return at(a);
  const bp = sub(p, b);
  const d3 = dot(ab, bp);
  const d4 = dot(ac, bp);
  if (d3 >= 0 && d4 <= d3) return at(b);
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) {
    const v = d1 / (d1 - d3);
    return at([a[0] + v * ab[0], a[1] + v * ab[1], a[2] + v * ab[2]]);
  }
  const cp = sub(p, c);
  const d5 = dot(ab, cp);
  const d6 = dot(ac, cp);
  if (d6 >= 0 && d5 <= d6) return at(c);
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) {
    const w = d2 / (d2 - d6);
    return at([a[0] + w * ac[0], a[1] + w * ac[1], a[2] + w * ac[2]]);
  }
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
    const w = (d4 - d3) / (d4 - d3 + (d5 - d6));
    return at([b[0] + w * (c[0] - b[0]), b[1] + w * (c[1] - b[1]), b[2] + w * (c[2] - b[2])]);
  }
  const denom = 1 / (va + vb + vc);
  const v = vb * denom;
  const w = vc * denom;
  return at([a[0] + ab[0] * v + ac[0] * w, a[1] + ab[1] * v + ac[1] * w, a[2] + ab[2] * v + ac[2] * w]);
}

/** The matrix of a node's pose: at rest (`initial`) or as it is now. */
function poseMatrix(n: SceneNode, atRest: boolean): Mat4 {
  const t = atRest ? (n.initial ?? n.transform) : n.transform;
  return mat4Compose(t.position, t.rotation, t.scale);
}

/**
 * The fingerprints of the parts under a model. `nodes` is the project's tree or an import's payload, `model` the
 * MODEL node; `atRest` takes every pose from `initial` (the project's model: where the file put each part, not where
 * the person moved it).
 */
export function fingerprints(nodes: Readonly<Record<NodeId, SceneNode>>, model: NodeId, atRest: boolean): PartFingerprint[] {
  const out: PartFingerprint[] = [];
  const walk = (id: NodeId, m: Mat4, path: string[]): void => {
    const n = nodes[id];
    if (!n) return;
    const here = id === model ? mat4Identity() : mat4Multiply(m, poseMatrix(n, atRest));
    const p = id === model ? [] : [...path, n.fileName ?? n.name];
    if (n.kind === 'PART' && n.mesh) out.push(fingerprintOf(n, here, p));
    for (const c of n.children) walk(c, here, p);
  };
  walk(model, mat4Identity(), []);
  return out;
}

function fingerprintOf(n: SceneNode, m: Mat4, path: string[]): PartFingerprint {
  const data = getMesh(n.mesh!.id);
  const base = { id: n.id, name: n.fileName ?? n.name, path, triangles: n.mesh!.triangles };
  if (!data || data.indices.length < 3) {
    const b = n.mesh!.bounds;
    const lo = transformPoint(m, b.min);
    const hi = transformPoint(m, b.max);
    return { ...base, centre: [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2], size: [Math.abs(hi[0] - lo[0]), Math.abs(hi[1] - lo[1]), Math.abs(hi[2] - lo[2])], area: 0, shape: [0, 0, 0] };
  }
  const pos = data.positions;
  const lo = [Infinity, Infinity, Infinity];
  const hi = [-Infinity, -Infinity, -Infinity];
  const world = new Float64Array(pos.length);
  for (let i = 0; i < pos.length; i += 3) {
    const q = transformPoint(m, [pos[i], pos[i + 1], pos[i + 2]]);
    world[i] = q[0];
    world[i + 1] = q[1];
    world[i + 2] = q[2];
    for (let k = 0; k < 3; k++) {
      lo[k] = Math.min(lo[k], q[k]);
      hi[k] = Math.max(hi[k], q[k]);
    }
  }
  // Area and the area-weighted second moments of the triangles' centroids, about the area-weighted centroid.
  let area = 0;
  const mean = [0, 0, 0];
  const second = [0, 0, 0, 0, 0, 0];
  const idx = data.indices;
  for (let t = 0; t + 2 < idx.length; t += 3) {
    const a = idx[t] * 3;
    const b = idx[t + 1] * 3;
    const c = idx[t + 2] * 3;
    const ux = world[b] - world[a];
    const uy = world[b + 1] - world[a + 1];
    const uz = world[b + 2] - world[a + 2];
    const vx = world[c] - world[a];
    const vy = world[c + 1] - world[a + 1];
    const vz = world[c + 2] - world[a + 2];
    const ar = 0.5 * Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx);
    if (!(ar > 0)) continue;
    const g = [(world[a] + world[b] + world[c]) / 3, (world[a + 1] + world[b + 1] + world[c + 1]) / 3, (world[a + 2] + world[b + 2] + world[c + 2]) / 3];
    area += ar;
    for (let k = 0; k < 3; k++) mean[k] += ar * g[k];
    second[0] += ar * g[0] * g[0];
    second[1] += ar * g[1] * g[1];
    second[2] += ar * g[2] * g[2];
    second[3] += ar * g[0] * g[1];
    second[4] += ar * g[0] * g[2];
    second[5] += ar * g[1] * g[2];
  }
  let shape: Vec3 = [0, 0, 0];
  if (area > 0) {
    const g = mean.map((v) => v / area);
    const xx = second[0] / area - g[0] * g[0];
    const yy = second[1] / area - g[1] * g[1];
    const zz = second[2] / area - g[2] * g[2];
    const xy = second[3] / area - g[0] * g[1];
    const xz = second[4] / area - g[0] * g[2];
    const yz = second[5] / area - g[1] * g[2];
    // Invariants of the covariance (trace, sum of the 2x2 minors, determinant), divided by the area so they carry no
    // scale, then brought to one unit (a length² each) by roots.
    const i1 = xx + yy + zz;
    const i2 = xx * yy - xy * xy + xx * zz - xz * xz + yy * zz - yz * yz;
    const i3 = xx * (yy * zz - yz * yz) - xy * (xy * zz - yz * xz) + xz * (xy * yz - yy * xz);
    shape = [i1 / area, Math.sqrt(Math.max(0, i2)) / area, Math.cbrt(Math.max(0, i3)) / area];
  }
  return { ...base, centre: [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2], size: [hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]], area, shape };
}
