// S8: the strands (hair, fur, grass and fuzz) for the graphics card: rt-core's geometry/strands.rs and bsdf/fibre.rs laid out for the shader
// (wgsl-strands.ts). A segment of a strand is a record in the BVH like a particle: its box in the corners, a marker in `n0.w` (-3) and the
// number of the segment in `n1.x`; its numbers (the four Bézier points, the radii at its ends, the pieces it is tested in, its set) are in the
// tables, 16 floats each, after the sets' fibres, 16 floats each (`SET_FLOATS`):
//   a set: 0..2 the absorption per unit of radius, 3 the index of refraction, 4..7 the longitudinal variances of the lobes, 8 the logistic
//          width, 9..14 the sine and cosine of the three tilts (R: -2a, TT: a, TRT: 4a)
//   a segment: 0..2 B0, 3 r0, 4..6 B1, 7 r1, 8..10 B2, 11 pieces, 12..14 B3, 15 its set

import type { GpuScene } from './scene';

export const SEGMENT_FLOATS = 16;
export const SET_FLOATS = 16;
/** The marker of a strand's record in `n0.w` (particles have -1). */
export const STRAND_MARK = -3;
/** rt-core `MAX_PIECES`. */
const MAX_PIECES = 16;

type Strands = NonNullable<GpuScene['strands']>[number];
type V3 = [number, number, number];

const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const len = (a: V3) => Math.hypot(a[0], a[1], a[2]);

/** rt-core `FibreParams::clamped` and `Fibre::new`: the numbers the shader reads (see the header). */
export function setBlock(f: Strands['fibre']): number[] {
  const fix = (v: number, lo: number, hi: number, d: number) => (Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d);
  const eta = fix(f.eta, 1.05, 3, 1.55);
  const bm = fix(f.betaM, 0.05, 1, 0.3);
  const bn = fix(f.betaN, 0.05, 1, 0.3);
  const tilt = fix(f.tiltDeg, 0, 10, 2);
  const color = [0, 1, 2].map((i) => fix(f.color[i], 0, 1e3, 0.2));
  const v0 = (0.726 * bm + 0.812 * bm * bm + 3.7 * Math.pow(bm, 20)) ** 2;
  const s = Math.sqrt(Math.PI / 8) * (0.265 * bn + 1.194 * bn * bn + 5.372 * Math.pow(bn, 22));
  let sigma: number[];
  if (f.melanin) {
    const [e, p] = color;
    sigma = [e * 0.419 + p * 0.187, e * 0.697 + p * 0.4, e * 1.37 + p * 1.05];
  } else {
    const d = 5.969 - 0.215 * bn + 2.532 * bn * bn - 10.73 * bn ** 3 + 5.574 * bn ** 4 + 0.245 * Math.pow(bn, 5);
    sigma = color.map((c) => (Math.log(Math.min(1, Math.max(1e-3, c))) / d) ** 2);
  }
  const a = (tilt * Math.PI) / 180;
  const tilts = [-2 * a, a, 4 * a].flatMap((x) => [Math.sin(x), Math.cos(x)]);
  return [...sigma, eta, v0, 0.25 * v0, 4 * v0, 4 * v0, s, ...tilts, 0];
}

/** How many pieces a segment with control points `p` and radius up to `reach` is tested in (rt-core `pieces_for`). */
function piecesFor(p: V3[], reach: number): number {
  const e = sub(p[3], p[0]);
  const ee = e[0] * e[0] + e[1] * e[1] + e[2] * e[2];
  const away = (q: V3) => {
    const v = sub(q, p[0]);
    return ee > 0 ? len(cross(v, e)) / Math.sqrt(ee) : len(v);
  };
  const bend = Math.max(away(p[1]), away(p[2]));
  const tolerance = Math.max(0.25 * reach, 1e-6);
  const n = Math.ceil(Math.sqrt((0.75 * bend) / tolerance));
  return Number.isFinite(n) ? Math.min(MAX_PIECES, Math.max(1, n)) : MAX_PIECES;
}

export interface LaidStrands {
  /** The BVH's records, 24 floats each, one for each segment. */
  records: Float32Array<ArrayBuffer>;
  /** The tables' part: the sets' numbers, then the segments'. */
  block: Float32Array<ArrayBuffer>;
  segments: number;
}

/** The segments of every set, in file order (the engine's own): `instances[k]` is the instance whose record stands for set `k`'s material. */
export function layStrands(sets: readonly Strands[], recordOf: readonly number[]): LaidStrands {
  let segments = 0;
  for (const s of sets) for (const c of s.counts) segments += Math.max(0, c - 1);
  const records = new Float32Array(segments * 24);
  const block = new Float32Array(sets.length * SET_FLOATS + segments * SEGMENT_FLOATS);
  const segAt = sets.length * SET_FLOATS;
  let g = 0;
  sets.forEach((set, si) => {
    block.set(setBlock(set.fibre), si * SET_FLOATS);
    let first = 0;
    for (const count of set.counts) {
      const pt = (i: number): V3 => [set.points[(first + i) * 4], set.points[(first + i) * 4 + 1], set.points[(first + i) * 4 + 2]];
      for (let i = 0; i + 1 < count; i++, g++) {
        const prev = pt(Math.max(i - 1, 0));
        const next = pt(Math.min(i + 2, count - 1));
        const p0 = pt(i);
        const p3 = pt(i + 1);
        const p1: V3 = [p0[0] + (p3[0] - prev[0]) / 6, p0[1] + (p3[1] - prev[1]) / 6, p0[2] + (p3[2] - prev[2]) / 6];
        const p2: V3 = [p3[0] - (next[0] - p0[0]) / 6, p3[1] - (next[1] - p0[1]) / 6, p3[2] - (next[2] - p0[2]) / 6];
        const r0 = set.points[(first + i) * 4 + 3];
        const r1 = set.points[(first + i + 1) * 4 + 3];
        const reach = Math.max(r0, r1);
        const pieces = piecesFor([p0, p1, p2, p3], reach);
        block.set([...p0, r0, ...p1, r1, ...p2, pieces, ...p3, si], segAt + g * SEGMENT_FLOATS);
        // The box (strands.rs): the four points grown by the radius, a hair of the box's size and of the coordinates.
        const lo = [0, 1, 2].map((a) => Math.min(p0[a], p1[a], p2[a], p3[a]));
        const hi = [0, 1, 2].map((a) => Math.max(p0[a], p1[a], p2[a], p3[a]));
        const biggest = Math.max(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]);
        const far = Math.max(...lo.map(Math.abs), ...hi.map(Math.abs));
        const pad = reach + biggest * 1e-4 + far * 1e-6;
        const o = g * 24;
        records.set([lo[0] - pad, lo[1] - pad, lo[2] - pad, recordOf[si], hi[0] + pad, hi[1] + pad, hi[2] + pad, 0, lo[0] - pad, lo[1] - pad, lo[2] - pad, 1e30], o);
        records.set([0, 0, 0, STRAND_MARK, g, si, 0, 0, 0, 0, 0, 0], o + 12);
      }
      first += count;
    }
  });
  return { records, block, segments };
}

/** The most segments the card takes (its buffers: the records are 96 bytes and the numbers 64 each); more fall back to the engine's CPU. */
export const MAX_GPU_SEGMENTS = 1_000_000;

/** The segments of a scene's strands. */
export function strandSegments(sets: readonly Pick<Strands, 'counts'>[] | undefined): number {
  let n = 0;
  for (const s of sets ?? []) for (const c of s.counts) n += Math.max(0, c - 1);
  return n;
}
