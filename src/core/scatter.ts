// Scatter (phase S1, SPEC §3.9, docs/research/particles.md §2.3): many copies of one part over a surface or through a
// volume, as *parameters*: a part (the target) carries a `scatter` with the part it scatters (the source), how many,
// how far apart, how they turn and how big, and a seed. The copies are not saved and not parts of the tree: they are
// worked out from those numbers (`scatterPoses`: the same numbers, the same copies, in any browser: only IEEE
// `+ - * / sqrt` and the engine's own f32 sine and cosine, core/f32math.ts) when a project opens, when the Fast view
// draws (an `InstancedMesh`, render/preview.ts) and when the scene goes to an engine (io/rsb.ts: the `SCAT` section, one
// mesh and a compact pose for each copy, or the same copies as `INST` sections for an engine without it).
//
// **Placement.** Candidates are drawn over the target's triangles by area (`SURFACE`; only the faces that look up with
// `facing` UP) or through its box (`VOLUME`); with a *minimum distance* each one is kept only when no kept one is nearer
// than that (dart throwing over a hash grid: Poisson-disc, `scatterPoints`), and the count is the density times the
// area (cm²) or the volume (cm³), at most the limit; a set too tight for its count simply has fewer.
// **Pose.** The copy stands on its point (the base of the source's box, along the normal and lifted by `offsetMm`), its
// up axis turned toward the normal by `align`, tilted at random up to `tiltDeg`, spun about its axis up to `spinDeg`,
// scaled by a size between `scaleMin` and `scaleMax` and stretched per axis by `stretch`, and shaken along the normal by
// `jitterMm`. It wears what the source part wears (its material, its turn and its size).

import { cross, dot, length, normalize, scale, sub, add, type Box, type Mat4, type Vec3, boxCenter, isEmptyBox } from './math';
import { sinCos, DEG_TO_RAD, f, mul as fmul, sqrt as fsqrt, add as fadd, sub as fsub, div as fdiv } from './f32math';
import { getMesh } from './meshes';
import { effectiveVisible, worldMatrix, type NodeId, type SceneNode } from './scene';
import type { ActionBase, ProjectState } from './store';

// ---------------------------------------------------------------------------
// The parameters
// ---------------------------------------------------------------------------

/** Where the copies go. */
export type ScatterMode = 'SURFACE' | 'VOLUME';
/** Which faces of the target take copies: all of them, or those that look up. */
export type ScatterFacing = 'ALL' | 'UP';

/** The *Scatter* section of a part (the target): what is scattered over it and how. Every field has a default. */
export interface ScatterSpec {
  /** The part whose mesh is copied (it stays where it is: hide it to show only the copies); null: none chosen yet. */
  source: NodeId | null;
  mode: ScatterMode;
  facing: ScatterFacing;
  /** Copies per square centimetre of the surface (SURFACE) or per cubic centimetre (VOLUME). */
  density: number;
  /** The most copies there are, whatever the density says. */
  limit: number;
  /** The nearest two copies' points may be, millimetres (0: no minimum). */
  minDistanceMm: number;
  /** The size of a copy, as a multiple of the source's own, between these two. */
  scaleMin: number;
  scaleMax: number;
  /** How much each axis of a copy differs from the others, 0 (a uniform scale) to 1. */
  stretch: number;
  /** How far the copy's up axis turns toward the surface normal, 0 (it stays upright) to 1 (it follows the normal). */
  align: number;
  /** The most a copy tilts at random, degrees. */
  tiltDeg: number;
  /** The most a copy spins about its up axis at random, degrees. */
  spinDeg: number;
  /** How far above the surface a copy stands, millimetres (negative: sunk in). */
  offsetMm: number;
  /** The most a copy is shaken along the normal, either way, millimetres. */
  jitterMm: number;
  /** The seed: the same one gives the same copies. */
  seed: number;
}

/** The largest number of copies one scatter makes in the page (the engine takes far more; the page keeps its memory). */
export const SCATTER_LIMIT = 100000;

/**
 * The defaults of a new scatter (◆ the look: Fable's call, rule 11): a few thousand small pieces, evenly spread
 * with a minimum distance, upright with a random spin, a size varying a quarter either way.
 */
export const SCATTER_DEFAULTS: Readonly<ScatterSpec> = {
  source: null,
  mode: 'SURFACE',
  facing: 'UP',
  density: 0.5,
  limit: 2000,
  minDistanceMm: 0,
  scaleMin: 0.75,
  scaleMax: 1.25,
  stretch: 0.15,
  align: 0,
  tiltDeg: 10,
  spinDeg: 360,
  offsetMm: 0,
  jitterMm: 0,
  seed: 1,
};

/** The limits of every number of the spec: the fields, in the order the section shows them. */
export const SCATTER_RANGES = {
  density: { min: 0, max: 1000, step: 0.05 },
  limit: { min: 1, max: SCATTER_LIMIT, step: 100 },
  minDistanceMm: { min: 0, max: 1e5, step: 0.1 },
  scaleMin: { min: 0.01, max: 100, step: 0.05 },
  scaleMax: { min: 0.01, max: 100, step: 0.05 },
  stretch: { min: 0, max: 1, step: 0.05 },
  align: { min: 0, max: 1, step: 0.05 },
  tiltDeg: { min: 0, max: 180, step: 1 },
  spinDeg: { min: 0, max: 360, step: 5 },
  offsetMm: { min: -1e5, max: 1e5, step: 0.1 },
  jitterMm: { min: 0, max: 1e5, step: 0.1 },
  seed: { min: 0, max: 0x7fffffff, step: 1 },
} as const satisfies Record<string, { min: number; max: number; step: number }>;

type NumericKey = keyof typeof SCATTER_RANGES;

const clampTo = (k: NumericKey, v: unknown): number => {
  const r = SCATTER_RANGES[k];
  const n = typeof v === 'number' && Number.isFinite(v) ? v : SCATTER_DEFAULTS[k];
  const c = Math.min(r.max, Math.max(r.min, n));
  return k === 'limit' || k === 'seed' ? Math.round(c) : c;
};

/** A spec as this version reads it: every field there and within its range, the scales in order. */
export function sanitizeScatter(raw: unknown): ScatterSpec {
  const o = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>;
  const spec: ScatterSpec = {
    source: typeof o.source === 'string' && o.source !== '' ? o.source : null,
    mode: o.mode === 'VOLUME' ? 'VOLUME' : 'SURFACE',
    facing: o.facing === 'ALL' ? 'ALL' : 'UP',
    density: clampTo('density', o.density),
    limit: clampTo('limit', o.limit),
    minDistanceMm: clampTo('minDistanceMm', o.minDistanceMm),
    scaleMin: clampTo('scaleMin', o.scaleMin),
    scaleMax: clampTo('scaleMax', o.scaleMax),
    stretch: clampTo('stretch', o.stretch),
    align: clampTo('align', o.align),
    tiltDeg: clampTo('tiltDeg', o.tiltDeg),
    spinDeg: clampTo('spinDeg', o.spinDeg),
    offsetMm: clampTo('offsetMm', o.offsetMm),
    jitterMm: clampTo('jitterMm', o.jitterMm),
    seed: clampTo('seed', o.seed),
  };
  if (spec.scaleMax < spec.scaleMin) [spec.scaleMin, spec.scaleMax] = [spec.scaleMax, spec.scaleMin];
  return spec;
}

/** A new scatter of `source` (the defaults), with `patch` over them. */
export function newScatter(source: NodeId | null, patch: Partial<ScatterSpec> = {}): ScatterSpec {
  return sanitizeScatter({ ...SCATTER_DEFAULTS, source, ...patch });
}

// ---------------------------------------------------------------------------
// Random numbers: a small counter generator (SplitMix32), the same numbers everywhere
// ---------------------------------------------------------------------------

/** A stream of numbers in [0, 1) from `seed` and a stream number (the placement and the pose each have their own). */
export function randomStream(seed: number, stream: number): () => number {
  let s = (Math.imul(seed | 0, 0x9e3779b1) ^ Math.imul(stream | 0, 0x85ebca6b)) >>> 0;
  return () => {
    s = (s + 0x9e3779b9) >>> 0;
    let z = s;
    z = Math.imul(z ^ (z >>> 16), 0x21f0aaad);
    z = Math.imul(z ^ (z >>> 15), 0x735a2d97);
    z = z ^ (z >>> 15);
    return (z >>> 0) / 4294967296;
  };
}

// ---------------------------------------------------------------------------
// Placement: points and normals over the target
// ---------------------------------------------------------------------------

/** A place a copy goes: a point of the target (world, millimetres) and the unit normal there. */
export interface ScatterPoint {
  p: Vec3;
  n: Vec3;
}

/** The target as the generator reads it: its triangles in the world, or its box and its matrix. */
export interface ScatterTarget {
  /** World-space corners, 9 numbers a triangle (SURFACE). */
  triangles: Float64Array;
  /** The target's local box and world matrix, for VOLUME. */
  box: Box;
  matrix: Mat4;
}

const UP: Vec3 = [0, 0, 1];

/** The target's mesh in the world: its triangles' corners, and the box and matrix of its volume. */
export function targetOf(positions: ArrayLike<number>, indices: ArrayLike<number>, box: Box, matrix: Mat4): ScatterTarget {
  const triangles = new Float64Array(Math.floor(indices.length / 3) * 9);
  const m = matrix;
  for (let t = 0; t + 2 < indices.length; t += 3) {
    for (let c = 0; c < 3; c++) {
      const v = indices[t + c] * 3;
      const [x, y, z] = [positions[v], positions[v + 1], positions[v + 2]];
      const o = t * 3 + c * 3;
      triangles[o] = m[0] * x + m[4] * y + m[8] * z + m[12];
      triangles[o + 1] = m[1] * x + m[5] * y + m[9] * z + m[13];
      triangles[o + 2] = m[2] * x + m[6] * y + m[10] * z + m[14];
    }
  }
  return { triangles, box, matrix };
}

/** The unit normal of triangle `t` of the target (its winding), and its area, mm². */
function faceOf(tri: Float64Array, t: number): { n: Vec3; area: number } {
  const o = t * 9;
  const e1: Vec3 = [tri[o + 3] - tri[o], tri[o + 4] - tri[o + 1], tri[o + 5] - tri[o + 2]];
  const e2: Vec3 = [tri[o + 6] - tri[o], tri[o + 7] - tri[o + 1], tri[o + 8] - tri[o + 2]];
  const c = cross(e1, e2);
  const len = length(c);
  return len > 0 ? { n: scale(c, 1 / len), area: len / 2 } : { n: [0, 0, 1], area: 0 };
}

/** A face that looks up takes copies when the scatter says UP (its normal's z is at least this). */
const FACING_UP = 0.2;

/** The area, in mm², the copies of a SURFACE scatter spread over. */
export function surfaceAreaMm2(target: ScatterTarget, facing: ScatterFacing): number {
  let a = 0;
  for (let t = 0; t < target.triangles.length / 9; t++) {
    const face = faceOf(target.triangles, t);
    if (facing === 'ALL' || face.n[2] >= FACING_UP) a += face.area;
  }
  return a;
}

/** The volume, in mm³, of the target's box in the world (VOLUME). */
export function volumeMm3(target: ScatterTarget): number {
  if (isEmptyBox(target.box)) return 0;
  const m = target.matrix;
  const [sx, sy, sz] = [Math.hypot(m[0], m[1], m[2]), Math.hypot(m[4], m[5], m[6]), Math.hypot(m[8], m[9], m[10])];
  return (target.box.max[0] - target.box.min[0]) * sx * (target.box.max[1] - target.box.min[1]) * sy * (target.box.max[2] - target.box.min[2]) * sz;
}

/** How many copies the density and the limit give over this target. */
export function scatterCount(spec: ScatterSpec, target: ScatterTarget): number {
  const measure = spec.mode === 'VOLUME' ? volumeMm3(target) / 1000 : surfaceAreaMm2(target, spec.facing) / 100;
  const n = Math.round(measure * spec.density);
  return Math.max(0, Math.min(spec.limit, n));
}

/** Tries per copy before a set that is too tight gives up on the rest. */
const ATTEMPTS = 30;

/**
 * The points of a scatter: `scatterCount` of them (fewer when the minimum distance does not leave room), drawn by area
 * over the faces or through the box; each at least `minDistanceMm` from every other (a hash grid of that cell size).
 */
export function scatterPoints(spec: ScatterSpec, target: ScatterTarget): ScatterPoint[] {
  const want = scatterCount(spec, target);
  if (want === 0) return [];
  const rand = randomStream(spec.seed, 1);
  const draw = spec.mode === 'VOLUME' ? volumeDrawer(target, rand) : surfaceDrawer(spec, target, rand);
  if (!draw) return [];
  const out: ScatterPoint[] = [];
  const r = spec.minDistanceMm;
  if (!(r > 0)) {
    for (let i = 0; i < want; i++) out.push(draw());
    return out;
  }
  const r2 = r * r;
  const grid = new Map<number, number[]>();
  const cell = (v: number) => Math.floor(v / r);
  const key = (x: number, y: number, z: number) => (Math.imul(x, 73856093) ^ Math.imul(y, 19349663) ^ Math.imul(z, 83492791)) | 0;
  let tries = 0;
  while (out.length < want && tries < want * ATTEMPTS) {
    tries++;
    const c = draw();
    const [cx, cy, cz] = [cell(c.p[0]), cell(c.p[1]), cell(c.p[2])];
    let clear = true;
    scan: for (let dx = -1; dx <= 1; dx++)
      for (let dy = -1; dy <= 1; dy++)
        for (let dz = -1; dz <= 1; dz++) {
          const list = grid.get(key(cx + dx, cy + dy, cz + dz));
          if (!list) continue;
          for (const j of list) {
            const q = out[j].p;
            const d0 = q[0] - c.p[0];
            const d1 = q[1] - c.p[1];
            const d2 = q[2] - c.p[2];
            if (d0 * d0 + d1 * d1 + d2 * d2 < r2) {
              clear = false;
              break scan;
            }
          }
        }
    if (!clear) continue;
    const k = key(cx, cy, cz);
    const list = grid.get(k);
    if (list) list.push(out.length);
    else grid.set(k, [out.length]);
    out.push(c);
  }
  return out;
}

/** A function that draws a point uniformly by area over the faces that take copies, or null when there are none. */
function surfaceDrawer(spec: ScatterSpec, target: ScatterTarget, rand: () => number): (() => ScatterPoint) | null {
  const tri = target.triangles;
  const faces: { t: number; n: Vec3 }[] = [];
  const cumulative: number[] = [];
  let total = 0;
  for (let t = 0; t < tri.length / 9; t++) {
    const face = faceOf(tri, t);
    if (!(face.area > 0) || (spec.facing === 'UP' && face.n[2] < FACING_UP)) continue;
    total += face.area;
    faces.push({ t, n: face.n });
    cumulative.push(total);
  }
  if (faces.length === 0) return null;
  return () => {
    const x = rand() * total;
    let lo = 0;
    let hi = faces.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (cumulative[mid] < x) lo = mid + 1;
      else hi = mid;
    }
    const { t, n } = faces[lo];
    // Uniform over the triangle: the square root of one draw gives the share toward the far edge.
    const s = Math.sqrt(rand());
    const u = rand();
    const [a, b, c] = [1 - s, s * (1 - u), s * u];
    const o = t * 9;
    return {
      p: [a * tri[o] + b * tri[o + 3] + c * tri[o + 6], a * tri[o + 1] + b * tri[o + 4] + c * tri[o + 7], a * tri[o + 2] + b * tri[o + 5] + c * tri[o + 8]],
      n,
    };
  };
}

/** A function that draws a point uniformly through the target's box (its volume in the world), or null for an empty box. */
function volumeDrawer(target: ScatterTarget, rand: () => number): (() => ScatterPoint) | null {
  const { box, matrix: m } = target;
  if (isEmptyBox(box)) return null;
  return () => {
    const x = box.min[0] + rand() * (box.max[0] - box.min[0]);
    const y = box.min[1] + rand() * (box.max[1] - box.min[1]);
    const z = box.min[2] + rand() * (box.max[2] - box.min[2]);
    return { p: [m[0] * x + m[4] * y + m[8] * z + m[12], m[1] * x + m[5] * y + m[9] * z + m[13], m[2] * x + m[6] * y + m[10] * z + m[14]], n: UP };
  };
}

// ---------------------------------------------------------------------------
// Pose: where one copy stands and how it is turned
// ---------------------------------------------------------------------------

/** Where a copy goes: its position, rotation (a unit quaternion x y z w) and scale along its own axes. */
export interface ScatterPose {
  position: Vec3;
  rotation: [number, number, number, number];
  scale: Vec3;
}

/** The source as the generator reads it: its mesh's box and the turn and size of its world matrix. */
export interface ScatterPiece {
  /** The centre of the source mesh's box, in the mesh's own space. */
  centre: Vec3;
  /** Half the box's height along the mesh's own Z. */
  halfHeight: number;
  /** The source part's own rotation (x y z w) and scale, which its copies keep. */
  rotation: [number, number, number, number];
  scale: Vec3;
}

type Quat = [number, number, number, number];

const qMul = (a: Quat, b: Quat): Quat => [
  a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
  a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
  a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
  a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
];

function qNormal(q: Quat): Quat {
  const n = Math.sqrt(q[0] * q[0] + q[1] * q[1] + q[2] * q[2] + q[3] * q[3]);
  return n > 0 ? [q[0] / n, q[1] / n, q[2] / n, q[3] / n] : [0, 0, 0, 1];
}

/** A turn of `deg` degrees about the unit axis, with the engine's own sine and cosine. */
function qAxis(axis: Vec3, deg: number): Quat {
  const [s, c] = sinCos(fmul(fmul(f(deg), 0.5), DEG_TO_RAD));
  return [axis[0] * s, axis[1] * s, axis[2] * s, c];
}

/** The turn that takes the unit vector `a` to `b` by the short way, shortened to `amount` (0 to 1) of it. */
function qFromTo(a: Vec3, b: Vec3, amount: number): Quat {
  const d = dot(a, b);
  let q: Quat;
  if (d < -0.999999) {
    // Opposite: a half turn about any axis across `a`.
    const across = Math.abs(a[0]) < 0.9 ? cross(a, [1, 0, 0]) : cross(a, [0, 1, 0]);
    const ax = normalize(across);
    q = [ax[0], ax[1], ax[2], 0];
  } else {
    const c = cross(a, b);
    q = qNormal([c[0], c[1], c[2], 1 + d]);
  }
  // A blend with the identity (normalised) is a turn by about `amount` of the angle.
  return qNormal([q[0] * amount, q[1] * amount, q[2] * amount, (1 - amount) + q[3] * amount]);
}

/** Rotates `v` by the unit quaternion `q`. */
function qRotate(q: Quat, v: Vec3): Vec3 {
  const [x, y, z, w] = q;
  const t: Vec3 = [2 * (y * v[2] - z * v[1]), 2 * (z * v[0] - x * v[2]), 2 * (x * v[1] - y * v[0])];
  return [v[0] + w * t[0] + (y * t[2] - z * t[1]), v[1] + w * t[1] + (z * t[0] - x * t[2]), v[2] + w * t[2] + (x * t[1] - y * t[0])];
}

/** The poses of the copies: one for each point, in order, from the spec's own numbers. */
export function scatterPoses(spec: ScatterSpec, points: readonly ScatterPoint[], piece: ScatterPiece): ScatterPose[] {
  const rand = randomStream(spec.seed, 2);
  const out: ScatterPose[] = [];
  const volume = spec.mode === 'VOLUME';
  for (const { p, n } of points) {
    const size = spec.scaleMin + rand() * (spec.scaleMax - spec.scaleMin);
    const axisSize = () => Math.max(0.05, 1 + spec.stretch * (2 * rand() - 1) * 0.5);
    const stretch: Vec3 = [axisSize(), axisSize(), axisSize()];
    const spin = rand() * spec.spinDeg;
    const tiltAxisTurn = rand() * 360;
    const tilt = rand() * spec.tiltDeg;
    const shake = (2 * rand() - 1) * spec.jitterMm;
    // The turn of the copy, from the source's own out: tilt about an axis across it, then the spin, then toward the normal.
    const [ts, tc] = sinCos(fmul(f(tiltAxisTurn), DEG_TO_RAD));
    const tiltQ = qAxis([tc, ts, 0], tilt);
    const spinQ = qAxis(UP, spin);
    const alignQ = volume ? ([0, 0, 0, 1] as Quat) : qFromTo(UP, n, spec.align);
    const rotation = qNormal(qMul(alignQ, qMul(spinQ, qMul(tiltQ, piece.rotation))));
    const sc: Vec3 = [piece.scale[0] * size * stretch[0], piece.scale[1] * size * stretch[1], piece.scale[2] * size * stretch[2]];
    // Where the centre of the copy's box goes: on the point, its half height up the copy's own up axis (the volume: on it).
    const up = qRotate(qMul(alignQ, qMul(spinQ, tiltQ)), UP);
    const lift = volume ? 0 : spec.offsetMm + shake + piece.halfHeight * sc[2];
    const centre = add(p, scale(volume ? UP : up, lift));
    // position + R · S · localCentre = centre
    const local: Vec3 = [piece.centre[0] * sc[0], piece.centre[1] * sc[1], piece.centre[2] * sc[2]];
    const position = sub(centre, qRotate(rotation, local));
    out.push({ position, rotation, scale: sc });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Pose to matrix: the engine's own arithmetic (rt-core geometry/scatter.rs `Pose::transform`)
// ---------------------------------------------------------------------------

/**
 * The 3 x 4 matrix of a pose by rows (12 numbers): the rotation times the scale, and the position, with the f32 steps
 * of the engine, so that the page, the card and the engine put each copy in the same place to the last bit.
 */
export function poseRows(p: Pick<ScatterPose, 'position' | 'rotation' | 'scale'>): number[] {
  const [qx, qy, qz, qw] = p.rotation.map(f);
  const n = fsqrt(fadd(fadd(fadd(fmul(qx, qx), fmul(qy, qy)), fmul(qz, qz)), fmul(qw, qw)));
  const ok = n > 0 && Number.isFinite(n);
  const x = ok ? fdiv(qx, n) : 0;
  const y = ok ? fdiv(qy, n) : 0;
  const z = ok ? fdiv(qz, n) : 0;
  const w = ok ? fdiv(qw, n) : 1;
  const two = (v: number) => fmul(2, v);
  const r = [
    [fsub(1, two(fadd(fmul(y, y), fmul(z, z)))), two(fsub(fmul(x, y), fmul(z, w))), two(fadd(fmul(x, z), fmul(y, w)))],
    [two(fadd(fmul(x, y), fmul(z, w))), fsub(1, two(fadd(fmul(x, x), fmul(z, z)))), two(fsub(fmul(y, z), fmul(x, w)))],
    [two(fsub(fmul(x, z), fmul(y, w))), two(fadd(fmul(y, z), fmul(x, w))), fsub(1, two(fadd(fmul(x, x), fmul(y, y))))],
  ];
  const s = p.scale.map(f);
  const t = p.position.map(f);
  const rows: number[] = [];
  for (let i = 0; i < 3; i++) rows.push(fmul(r[i][0], s[0]), fmul(r[i][1], s[1]), fmul(r[i][2], s[2]), t[i]);
  return rows;
}

/** The matrix rows of a pose given as the file's ten numbers: position, quaternion, scale. */
export function poseNumbersRows(v: ArrayLike<number>): number[] {
  return poseRows({ position: [v[0], v[1], v[2]], rotation: [v[3], v[4], v[5], v[6]], scale: [v[7], v[8], v[9]] });
}

// ---------------------------------------------------------------------------
// The scene: a target part, its source, and the copies
// ---------------------------------------------------------------------------

/** A part's matrix as a turn and a size: its columns' lengths and the rotation of what is left. */
export function decomposeMatrix(m: Mat4): { rotation: Quat; scale: Vec3 } {
  const cols: Vec3[] = [
    [m[0], m[1], m[2]],
    [m[4], m[5], m[6]],
    [m[8], m[9], m[10]],
  ];
  let s: Vec3 = [length(cols[0]), length(cols[1]), length(cols[2])];
  const det = dot(cols[0], cross(cols[1], cols[2]));
  if (det < 0) s = [-s[0], s[1], s[2]];
  const c0 = scale(cols[0], s[0] !== 0 ? 1 / s[0] : 0);
  const c1 = scale(cols[1], s[1] !== 0 ? 1 / s[1] : 0);
  const c2 = scale(cols[2], s[2] !== 0 ? 1 / s[2] : 0);
  // Rotation matrix with columns c0, c1, c2 to a quaternion (Shepperd).
  const [m00, m10, m20, m01, m11, m21, m02, m12, m22] = [c0[0], c0[1], c0[2], c1[0], c1[1], c1[2], c2[0], c2[1], c2[2]];
  const tr = m00 + m11 + m22;
  let q: Quat;
  if (tr > 0) {
    const k = Math.sqrt(tr + 1) * 2;
    q = [(m21 - m12) / k, (m02 - m20) / k, (m10 - m01) / k, k / 4];
  } else if (m00 > m11 && m00 > m22) {
    const k = Math.sqrt(1 + m00 - m11 - m22) * 2;
    q = [k / 4, (m01 + m10) / k, (m02 + m20) / k, (m21 - m12) / k];
  } else if (m11 > m22) {
    const k = Math.sqrt(1 + m11 - m00 - m22) * 2;
    q = [(m01 + m10) / k, k / 4, (m12 + m21) / k, (m02 - m20) / k];
  } else {
    const k = Math.sqrt(1 + m22 - m00 - m11) * 2;
    q = [(m02 + m20) / k, (m12 + m21) / k, k / 4, (m10 - m01) / k];
  }
  return { rotation: qNormal(q), scale: s };
}

/** What a resolved scatter is: the copies, and what they are copies of. */
export interface ScatterResult {
  /** The target part and the source part. */
  target: NodeId;
  source: NodeId;
  poses: ScatterPose[];
  /** The count the density and the limit asked for (more than `poses.length` when the minimum distance left no room). */
  wanted: number;
}

/** The targets of the scene: the parts with a scatter whose source is a part with a mesh that is not the target. */
export function scatterTargets(state: ProjectState): NodeId[] {
  const out: NodeId[] = [];
  for (const [id, n] of Object.entries(state.scene.nodes)) {
    if (n.kind !== 'PART' || !n.scatter || !n.mesh) continue;
    const src = n.scatter.source ? state.scene.nodes[n.scatter.source] : undefined;
    if (!src || src.kind !== 'PART' || !src.mesh || n.scatter.source === id) continue;
    out.push(id);
  }
  return out;
}

const cache = new Map<string, ScatterResult | null>();
const CACHE_ENTRIES = 12;

/**
 * The copies of a target part's scatter: worked out from its numbers, the target's mesh and matrix, and the source's
 * mesh and matrix, and kept for the last few. null: the part has no scatter, no usable source or no mesh.
 */
export function resolveScatter(state: ProjectState, id: NodeId): ScatterResult | null {
  const node: SceneNode | undefined = state.scene.nodes[id];
  const spec = node?.scatter;
  if (!node || !spec || !spec.source || spec.source === id || !node.mesh) return null;
  const src = state.scene.nodes[spec.source];
  if (!src || src.kind !== 'PART' || !src.mesh) return null;
  const targetData = getMesh(node.mesh.id);
  const sourceData = getMesh(src.mesh.id);
  if (!targetData || !sourceData || sourceData.indices.length < 3) return null;
  const tm = worldMatrix(state, id);
  const sm = worldMatrix(state, spec.source);
  const key = JSON.stringify([spec, node.mesh.id, tm, src.mesh.id, sm]);
  const hit = cache.get(key);
  if (hit !== undefined) {
    cache.delete(key);
    cache.set(key, hit);
    return hit;
  }
  const target = targetOf(targetData.positions, targetData.indices, node.mesh.bounds, tm);
  const points = scatterPoints(spec, target);
  const box = src.mesh.bounds;
  const { rotation, scale: sizes } = decomposeMatrix(sm);
  const centre = boxCenter(box);
  const piece: ScatterPiece = { centre, halfHeight: (box.max[2] - box.min[2]) / 2, rotation, scale: sizes };
  const result: ScatterResult = { target: id, source: spec.source, poses: scatterPoses(spec, points, piece), wanted: scatterCount(spec, target) };
  cache.set(key, result);
  if (cache.size > CACHE_ENTRIES) cache.delete(cache.keys().next().value as string);
  return result;
}

/** Every resolved scatter of the scene that the scene shows: its target and its source are visible parts, or the source alone is hidden. */
export function visibleScatters(state: ProjectState): ScatterResult[] {
  const out: ScatterResult[] = [];
  for (const id of scatterTargets(state)) {
    if (!effectiveVisible(state, id)) continue;
    const r = resolveScatter(state, id);
    if (r && r.poses.length > 0) out.push(r);
  }
  return out;
}

// ---------------------------------------------------------------------------
// The store's actions
// ---------------------------------------------------------------------------

export type ScatterAction =
  /** Puts a scatter on a part (or changes it): the fields of `patch` over the part's own, or over the defaults. */
  | ({ type: 'scatter/set'; id: NodeId; patch: Partial<ScatterSpec> } & ActionBase)
  /** Takes the scatter off a part. */
  | ({ type: 'scatter/clear'; id: NodeId } & ActionBase);

export function reduceScatter(state: ProjectState, action: ScatterAction): ProjectState {
  const node = state.scene.nodes[action.type === 'scatter/set' || action.type === 'scatter/clear' ? action.id : ''];
  if (!node || node.kind !== 'PART') return state;
  if (action.type === 'scatter/clear') {
    if (!node.scatter) return state;
    const { scatter: _gone, ...rest } = node;
    return { ...state, scene: { ...state.scene, nodes: { ...state.scene.nodes, [node.id]: rest } } };
  }
  const base = node.scatter ?? { ...SCATTER_DEFAULTS };
  const next = sanitizeScatter({ ...base, ...action.patch });
  // A part is never its own source.
  if (next.source === node.id) next.source = null;
  if (node.scatter && JSON.stringify(node.scatter) === JSON.stringify(next)) return state;
  return { ...state, scene: { ...state.scene, nodes: { ...state.scene.nodes, [node.id]: { ...node, scatter: next } } } };
}
