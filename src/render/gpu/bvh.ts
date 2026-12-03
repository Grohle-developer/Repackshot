// The GPU tracer's BVH (phase G1): binary, built with a binned surface area heuristic (I. Wald, "On fast Construction of
// SAH-based Bounding Volume Hierarchies", 2007), depth first: an inner node's left child is the next node.

/** 32 bytes a node: min xyz, then the right child (inner) or the first triangle (leaf); max xyz, then the leaf's count (0: inner). */
export interface Bvh {
  nodes: ArrayBuffer;
  /** The triangles in the leaves' order. */
  order: Uint32Array;
  /** The deepest leaf: what the traversal's stack must hold. */
  depth: number;
}

/** The triangles (`stride` floats each) in the leaves' order. */
export function inOrder(raw: Float32Array, stride: number, bvh: Pick<Bvh, 'order'>): Float32Array<ArrayBuffer> {
  const out = new Float32Array(bvh.order.length * stride);
  for (let k = 0; k < bvh.order.length; k++) out.set(raw.subarray(bvh.order[k] * stride, (bvh.order[k] + 1) * stride), k * stride);
  return out;
}

const BINS = 16;
const LEAF = 4;
/** The deepest a leaf may be: the traversal's stack (wgsl.ts `STACK`) holds one entry a level and would lose the rest. */
export const MAX_DEPTH = 60;

/** The BVH of `count` triangles whose corners are at 0, 4 and 8 of every `stride` floats. */
export function buildBvh(data: Float32Array, stride: number, count: number): Bvh {
  const bb = new Float32Array(count * 6);
  for (let i = 0; i < count; i++) {
    for (let a = 0; a < 3; a++) {
      const x = data[i * stride + a];
      const y = data[i * stride + 4 + a];
      const z = data[i * stride + 8 + a];
      bb[i * 6 + a] = Math.min(x, y, z);
      bb[i * 6 + 3 + a] = Math.max(x, y, z);
    }
  }
  const order = Uint32Array.from({ length: count }, (_, i) => i);
  const buffer = new ArrayBuffer(Math.max(1, 2 * count) * 32);
  const f = new Float32Array(buffer);
  const u = new Uint32Array(buffer);
  let used = 0;
  let deepest = 0;
  const mid = (t: number, a: number) => (bb[t * 6 + a] + bb[t * 6 + 3 + a]) / 2;
  const half = (x0: number, y0: number, z0: number, x1: number, y1: number, z1: number) => (x1 < x0 ? 0 : (x1 - x0) * (y1 - y0) + (y1 - y0) * (z1 - z0) + (z1 - z0) * (x1 - x0));
  const bins = new Float64Array(BINS * 6);
  const counts = new Int32Array(BINS);
  const right = new Float64Array(BINS);
  // Depth first with a stack of its own (a long thin mesh makes a deep tree). `parent`: whose right child the range is.
  const stack: { lo: number; hi: number; parent: number; depth: number }[] = [{ lo: 0, hi: count, parent: -1, depth: 0 }];
  while (stack.length > 0) {
    const { lo, hi, parent, depth } = stack.pop()!;
    const me = used++;
    if (parent >= 0) u[parent * 8 + 3] = me;
    deepest = Math.max(deepest, depth);
    const box = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
    const cb = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
    for (let k = lo; k < hi; k++) {
      const t = order[k];
      for (let a = 0; a < 3; a++) {
        box[a] = Math.min(box[a], bb[t * 6 + a]);
        box[a + 3] = Math.max(box[a + 3], bb[t * 6 + 3 + a]);
        const c = mid(t, a);
        cb[a] = Math.min(cb[a], c);
        cb[a + 3] = Math.max(cb[a + 3], c);
      }
    }
    f.set(box.slice(0, 3), me * 8);
    f.set(box.slice(3), me * 8 + 4);
    const n = hi - lo;
    let best = Infinity;
    let axis = -1;
    let split = 0;
    if (n > 1) {
      for (let a = 0; a < 3; a++) {
        const w = cb[a + 3] - cb[a];
        if (!(w > 0)) continue;
        counts.fill(0);
        for (let b = 0; b < BINS; b++) bins.set([Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity], b * 6);
        for (let k = lo; k < hi; k++) {
          const t = order[k];
          const b = Math.min(BINS - 1, Math.floor((BINS * (mid(t, a) - cb[a])) / w));
          counts[b]++;
          for (let q = 0; q < 3; q++) {
            bins[b * 6 + q] = Math.min(bins[b * 6 + q], bb[t * 6 + q]);
            bins[b * 6 + 3 + q] = Math.max(bins[b * 6 + 3 + q], bb[t * 6 + 3 + q]);
          }
        }
        const g = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
        const grow = (b: number) => {
          for (let q = 0; q < 3; q++) {
            g[q] = Math.min(g[q], bins[b * 6 + q]);
            g[q + 3] = Math.max(g[q + 3], bins[b * 6 + 3 + q]);
          }
          return half(g[0], g[1], g[2], g[3], g[4], g[5]);
        };
        let m = 0;
        for (let b = BINS - 1; b > 0; b--) {
          m += counts[b];
          right[b] = grow(b) * m;
        }
        g.splice(0, 6, Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity);
        m = 0;
        for (let b = 0; b < BINS - 1; b++) {
          m += counts[b];
          const cost = grow(b) * m + right[b + 1];
          if (m > 0 && m < n && cost < best) {
            best = cost;
            axis = a;
            split = b + 1;
          }
        }
      }
    }
    const whole = half(box[0], box[1], box[2], box[3], box[4], box[5]);
    if (depth >= MAX_DEPTH || (n <= LEAF && (axis < 0 || best + whole >= whole * n))) {
      u[me * 8 + 3] = lo;
      u[me * 8 + 7] = n;
      continue;
    }
    let i = lo;
    if (axis < 0) i = lo + (n >> 1); // every centre in the same place
    else {
      let j = hi - 1;
      const w = cb[axis + 3] - cb[axis];
      while (i <= j) {
        if (Math.min(BINS - 1, Math.floor((BINS * (mid(order[i], axis) - cb[axis])) / w)) < split) i++;
        else {
          const t = order[i];
          order[i] = order[j];
          order[j--] = t;
        }
      }
    }
    u[me * 8 + 7] = 0;
    // The left child is taken next.
    stack.push({ lo: i, hi, parent: me, depth: depth + 1 }, { lo, hi: i, parent: -1, depth: depth + 1 });
  }
  return { nodes: buffer.slice(0, Math.max(1, used) * 32), order, depth: deepest };
}
