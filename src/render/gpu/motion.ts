// Motion blur on the card (phase N5): the parts that move during the exposure (the scene file's `MOTN`, src/io/rsb.ts) as the
// shader poses them (wgsl.ts `poseAt`): each is two transforms, the one when the shutter opens (its instance's) and the one when
// it closes, split as the engine splits them (rt-core geometry/motion.rs): a translation, a rotation (a quaternion, by the polar
// decomposition) and a stretch; at a time the translation and the stretch are blended linearly and the quaternions by a
// normalised linear blend. A transform that cannot be split (a mirror, a singular one) is blended entry by entry (no rotation, the
// whole matrix is the stretch).

type M3 = number[][];

/** The record of a moving part's pose in the surfaces' buffer, in vec4: after the header (its BVH root, its triangles), two quaternions, two stretches (three rows each), two translations. */
export const MOVE_VEC4 = 11;

const mul = (a: M3, b: M3): M3 => a.map((row) => [0, 1, 2].map((j) => row[0] * b[0][j] + row[1] * b[1][j] + row[2] * b[2][j]));
const transpose = (a: M3): M3 => [0, 1, 2].map((i) => [0, 1, 2].map((j) => a[j][i]));
const det = (a: M3): number => a[0][0] * (a[1][1] * a[2][2] - a[1][2] * a[2][1]) - a[0][1] * (a[1][0] * a[2][2] - a[1][2] * a[2][0]) + a[0][2] * (a[1][0] * a[2][1] - a[1][1] * a[2][0]);
const frobenius = (a: M3): number => Math.sqrt(a.flat().reduce((s, v) => s + v * v, 0));

/** The transpose of the inverse (the cofactors over the determinant), or null for a singular matrix. */
function inverseTranspose(a: M3): M3 | null {
  const d = det(a);
  if (d === 0 || !Number.isFinite(d)) return null;
  const c: M3 = [
    [a[1][1] * a[2][2] - a[1][2] * a[2][1], a[1][2] * a[2][0] - a[1][0] * a[2][2], a[1][0] * a[2][1] - a[1][1] * a[2][0]],
    [a[0][2] * a[2][1] - a[0][1] * a[2][2], a[0][0] * a[2][2] - a[0][2] * a[2][0], a[0][1] * a[2][0] - a[0][0] * a[2][1]],
    [a[0][1] * a[1][2] - a[0][2] * a[1][1], a[0][2] * a[1][0] - a[0][0] * a[1][2], a[0][0] * a[1][1] - a[0][1] * a[1][0]],
  ];
  return c.map((row) => row.map((v) => v / d));
}

/** The rotation of the polar decomposition (Higham's scaled Newton iteration), or null for a matrix that mirrors or is singular. */
function rotationOf(m: M3): M3 | null {
  if (!(det(m) > 0)) return null;
  let r = m.map((row) => [...row]);
  for (let n = 0; n < 24; n++) {
    const it = inverseTranspose(r);
    if (!it) return null;
    const gamma = Math.sqrt(frobenius(it) / frobenius(r));
    if (!Number.isFinite(gamma) || gamma === 0) return null;
    let change = 0;
    const next = r.map((row, i) => row.map((v, j) => {
      const x = 0.5 * (gamma * v + it[i][j] / gamma);
      change = Math.max(change, Math.abs(x - v));
      return x;
    }));
    r = next;
    if (change < 1e-9) break;
  }
  return r.flat().every(Number.isFinite) ? r : null;
}

function quaternionOf(r: M3): number[] {
  const trace = r[0][0] + r[1][1] + r[2][2];
  let q: number[];
  if (trace > 0) {
    const s = Math.sqrt(trace + 1) * 2;
    q = [(r[2][1] - r[1][2]) / s, (r[0][2] - r[2][0]) / s, (r[1][0] - r[0][1]) / s, 0.25 * s];
  } else if (r[0][0] > r[1][1] && r[0][0] > r[2][2]) {
    const s = Math.sqrt(1 + r[0][0] - r[1][1] - r[2][2]) * 2;
    q = [0.25 * s, (r[0][1] + r[1][0]) / s, (r[0][2] + r[2][0]) / s, (r[2][1] - r[1][2]) / s];
  } else if (r[1][1] > r[2][2]) {
    const s = Math.sqrt(1 + r[1][1] - r[0][0] - r[2][2]) * 2;
    q = [(r[0][1] + r[1][0]) / s, 0.25 * s, (r[1][2] + r[2][1]) / s, (r[0][2] - r[2][0]) / s];
  } else {
    const s = Math.sqrt(1 + r[2][2] - r[0][0] - r[1][1]) * 2;
    q = [(r[0][2] + r[2][0]) / s, (r[1][2] + r[2][1]) / s, 0.25 * s, (r[1][0] - r[0][1]) / s];
  }
  const n = Math.hypot(...q);
  return n > 0 && Number.isFinite(n) ? q.map((v) => v / n) : [0, 0, 0, 1];
}

const linearOf = (t: readonly number[]): M3 => [[t[0], t[1], t[2]], [t[4], t[5], t[6]], [t[8], t[9], t[10]]];

/** What the shader reads of a part that moves: two quaternions (x y z w), two stretches (rows) and two translations. */
export interface MovePose {
  q: [number[], number[]];
  s: [M3, M3];
  t: [number[], number[]];
}

/** A transform's two ends split (geometry/motion.rs `Split::of`). */
export function splitMotion(open: readonly number[], close: readonly number[]): MovePose {
  const [m0, m1] = [linearOf(open), linearOf(close)];
  const [r0, r1] = [rotationOf(m0), rotationOf(m1)];
  const t: MovePose['t'] = [[open[3], open[7], open[11]], [close[3], close[7], close[11]]];
  if (!r0 || !r1) return { q: [[0, 0, 0, 1], [0, 0, 0, 1]], s: [m0, m1], t };
  const q0 = quaternionOf(r0);
  let q1 = quaternionOf(r1);
  // The shorter way round.
  if (q0[0] * q1[0] + q0[1] * q1[1] + q0[2] * q1[2] + q0[3] * q1[3] < 0) q1 = q1.map((v) => -v);
  return { q: [q0, q1], s: [mul(transpose(r0), m0), mul(transpose(r1), m1)], t };
}

/** The transform (12 numbers, rows) at time `t` of a split motion: what `Moving::at` returns. */
export function poseAt(p: MovePose, t: number): number[] {
  const q = [0, 1, 2, 3].map((i) => p.q[0][i] + (p.q[1][i] - p.q[0][i]) * t);
  const n = Math.hypot(...q) || 1;
  const [x, y, z, w] = q.map((v) => v / n);
  const r: M3 = [
    [1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)],
    [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
    [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)],
  ];
  const s = p.s[0].map((row, i) => row.map((v, j) => v + (p.s[1][i][j] - v) * t));
  const m = [0, 1, 2].map((i) => [0, 1, 2].map((j) => r[i][0] * s[0][j] + r[i][1] * s[1][j] + r[i][2] * s[2][j]));
  const tr = [0, 1, 2].map((i) => p.t[0][i] + (p.t[1][i] - p.t[0][i]) * t);
  return [...m[0], tr[0], ...m[1], tr[1], ...m[2], tr[2]];
}

/** The box a part's local box sweeps through the exposure (sampled; with the padding the engine's `swept` gives). */
export function sweptBox(p: MovePose, lo: readonly number[], hi: readonly number[]): { lo: number[]; hi: number[] } {
  const a = [Infinity, Infinity, Infinity];
  const b = [-Infinity, -Infinity, -Infinity];
  for (let k = 0; k <= 32; k++) {
    const m = poseAt(p, k / 32);
    for (let c = 0; c < 8; c++) {
      const v = [c & 1 ? hi[0] : lo[0], c & 2 ? hi[1] : lo[1], c & 4 ? hi[2] : lo[2]];
      for (let r = 0; r < 3; r++) {
        const x = m[r * 4] * v[0] + m[r * 4 + 1] * v[1] + m[r * 4 + 2] * v[2] + m[r * 4 + 3];
        a[r] = Math.min(a[r], x);
        b[r] = Math.max(b[r], x);
      }
    }
  }
  return { lo: a, hi: b };
}

/** The floats of a moving part's record after its header: the two quaternions, the two stretches' rows, the two translations (10 vec4). */
export function moveRecord(p: MovePose): number[] {
  return [...p.q[0], ...p.q[1], ...p.s[0].flatMap((r) => [...r, 0]), ...p.s[1].flatMap((r) => [...r, 0]), ...p.t[0], 0, ...p.t[1], 0];
}
