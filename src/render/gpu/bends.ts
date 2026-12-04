// G7: the convex bends of a mesh, for the worn edges of a part whose edges are modelled round (a program's ROUND): rt-core's
// geometry/bends.rs (`MeshBends::extract`: the curvature of each triangle after S. Rusinkiewicz, "Estimating Curvatures
// and Their Derivatives on Triangle Meshes", 3DPVT 2004, and the BVH of the bent ones), laid out for the shader's
// `bendWithin` (wgsl.ts). Everything is in the mesh's own space.
//
//   a node, two vec4: its box's low corner and the largest curvature below it; the high corner and where it goes on: the
//          left child (the right one follows), counted from the mesh's first node, or below 0 a leaf: -(8 × first + count) - 1
//   a bend, four vec4: its three corners (the first one's w: its curvature) and its outward normal

import { weldVertices, type EdgeMesh } from './edges';

const LEAF = 4;
const FLAT = 0.05;
const COS_SMOOTH = 0.9396926;
const SLIVER = 2e-5;
const MAX_FAN = 64;

/** vec4s of a node and of a bend. */
export const BEND_NODE_VEC4 = 2;
export const BEND_VEC4 = 4;

type V3 = [number, number, number];
const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: V3, b: V3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const scale = (a: V3, k: number): V3 => [a[0] * k, a[1] * k, a[2] * k];
const length = (a: V3): number => Math.sqrt(dot(a, a));
/** math.rs `Vec3::normalize`: a vector without a length stays as it is. */
const unit = (a: V3): V3 => {
  const l = length(a);
  return l > 0 && Number.isFinite(l) ? scale(a, 1 / l) : a;
};
const at = (a: ArrayLike<number>, i: number): V3 => [a[i * 3], a[i * 3 + 1], a[i * 3 + 2]];

/** What the shader reads of a mesh's bends. */
export interface MeshBends {
  /** The curvature of every triangle of the mesh (0: flat or concave). */
  own: Float32Array<ArrayBuffer>;
  nodes: Float32Array<ArrayBuffer>;
  bends: Float32Array<ArrayBuffer>;
}

/** `curvature`: the largest curvature (1 / mm, positive: convex) of the surface whose normals at the corners `p` are `n`. */
function curvature(p: [V3, V3, V3], n: [V3, V3, V3], sliver: number): number {
  const side = (i: number) => {
    const d = sub(p[(i + 1) % 3], p[i]);
    return dot(d, d);
  };
  let i = 0;
  for (let j = 1; j < 3; j++) if (side(j) > side(i)) i = j;
  const [a, b, c] = [i, (i + 1) % 3, (i + 2) % 3];
  const along = sub(p[b], p[a]);
  const len = length(along);
  if (!(len > sliver)) return 0;
  const x = scale(along, 1 / len);
  const to = sub(p[c], p[a]);
  const u = dot(to, x);
  const up = sub(to, scale(x, u));
  const h = length(up);
  if (!(h > 0)) return 0;
  const y = scale(up, 1 / h);
  const d = sub(n[b], n[a]);
  const [xx, yx] = [dot(d, x) / len, dot(d, y) / len];
  const e = sub(n[c], n[a]);
  const inverse = h / (h * h + sliver * sliver);
  const [xy, yy] = [(dot(e, x) - u * xx) * inverse, (dot(e, y) - u * yx) * inverse];
  const [mean, half, off] = [(xx + yy) * 0.5, (xx - yy) * 0.5, (xy + yx) * 0.5];
  const k = mean + Math.sqrt(half * half + off * off);
  return Number.isFinite(k) && k > 0 ? k : 0;
}

/** `corner_normals`: the three outward unit normals of every triangle: the mesh's own, or the ones its facets describe. */
function cornerNormals(m: EdgeMesh, insideOut: boolean): [V3, V3, V3][] {
  const count = Math.floor(m.indices.length / 3);
  const ids = (t: number): V3 => [m.indices[t * 3], m.indices[t * 3 + 1], m.indices[t * 3 + 2]];
  const corners = (t: number) => ids(t).map((i) => at(m.positions, i)) as [V3, V3, V3];
  if (m.normals.length > 0) {
    const all = Array.from({ length: count }, (_, t) => ids(t).map((i) => unit(at(m.normals, i))) as [V3, V3, V3]);
    const same = (a: V3, b: V3) => a[0] === b[0] && a[1] === b[1] && a[2] === b[2];
    if (all.some(([a, b, c]) => !same(a, b) || !same(a, c))) return all;
  }
  const outward = insideOut ? -1 : 1;
  const facets = Array.from({ length: count }, (_, t) => {
    const [a, b, c] = corners(t);
    return scale(unit(cross(sub(b, a), sub(c, a))), outward);
  });
  const weld = weldVertices(m).ids;
  // The triangles around each welded vertex, with their angle there.
  const around: [number, number, number][] = [];
  for (let t = 0; t < count; t++) {
    const p = corners(t);
    const id = ids(t);
    for (let k = 0; k < 3; k++) {
      const e = unit(sub(p[(k + 1) % 3], p[k]));
      const f = unit(sub(p[(k + 2) % 3], p[k]));
      around.push([weld[id[k]], t, Math.acos(Math.min(1, Math.max(-1, dot(e, f))))]);
    }
  }
  around.sort((x, y) => x[0] - y[0] || x[1] - y[1] || x[2] - y[2]);
  const firstOf = new Map<number, [number, number]>();
  for (let i = 0; i < around.length; ) {
    let j = i;
    while (j < around.length && around[j][0] === around[i][0]) j++;
    firstOf.set(around[i][0], [i, j - i]);
    i = j;
  }
  return facets.map((own, t) =>
    ids(t).map((i): V3 => {
      const [first, fan] = firstOf.get(weld[i]) ?? [0, 0];
      if (fan > MAX_FAN) return own;
      let n: V3 = [0, 0, 0];
      for (let k = first; k < first + fan; k++) {
        const other = facets[around[k][1]];
        if (dot(other, own) >= COS_SMOOTH) n = [n[0] + other[0] * around[k][2], n[1] + other[1] * around[k][2], n[2] + other[2] * around[k][2]];
      }
      n = unit(n);
      return n.every(Number.isFinite) && (n[0] !== 0 || n[1] !== 0 || n[2] !== 0) ? n : own;
    }) as [V3, V3, V3],
  );
}

/** `MeshBends::extract`; `insideOut`: the mesh's vertex normals say its winding is reversed (mesh.rs `inside_out`). */
export function extractBends(m: EdgeMesh, insideOut: boolean): MeshBends {
  const count = Math.floor(m.indices.length / 3);
  const own = new Float32Array(count);
  const empty: MeshBends = { own, nodes: new Float32Array(0), bends: new Float32Array(0) };
  const lo: V3 = [Infinity, Infinity, Infinity];
  const hi: V3 = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < m.positions.length; i++) {
    lo[i % 3] = Math.min(lo[i % 3], m.positions[i]);
    hi[i % 3] = Math.max(hi[i % 3], m.positions[i]);
  }
  const diagonal = m.positions.length > 0 ? length(sub(hi, lo)) : 0;
  if (!(diagonal > 0)) return empty;
  const normals = cornerNormals(m, insideOut);
  const list: { v: [V3, V3, V3]; n: V3; k: number; c: V3 }[] = [];
  normals.forEach((n, t) => {
    const v = [0, 1, 2].map((c) => at(m.positions, m.indices[t * 3 + c])) as [V3, V3, V3];
    const k = Math.fround(curvature(v, n, diagonal * SLIVER));
    if (k * diagonal <= FLAT) return;
    own[t] = k;
    list.push({ v, n: unit([n[0][0] + n[1][0] + n[2][0], n[0][1] + n[1][1] + n[2][1], n[0][2] + n[1][2] + n[2][2]]), k, c: scale([v[0][0] + v[1][0] + v[2][0], v[0][1] + v[1][1] + v[2][1], v[0][2] + v[1][2] + v[2][2]], 1 / 3) });
  });
  if (list.length === 0) return empty;
  // The BVH, the bends in the order of its leaves (median splits of the centroids).
  const items = list.map((_, i) => i);
  const nodes: number[] = new Array<number>(8).fill(0);
  const stack: [number, number, number][] = [[0, 0, items.length]];
  while (stack.length > 0) {
    const [node, first, n] = stack.pop()!;
    const b: V3[] = [[Infinity, Infinity, Infinity], [-Infinity, -Infinity, -Infinity]];
    const cb: V3[] = [[Infinity, Infinity, Infinity], [-Infinity, -Infinity, -Infinity]];
    let k = 0;
    for (let i = first; i < first + n; i++) {
      const bend = list[items[i]];
      for (let a = 0; a < 3; a++) {
        for (const v of bend.v) {
          b[0][a] = Math.min(b[0][a], v[a]);
          b[1][a] = Math.max(b[1][a], v[a]);
        }
        cb[0][a] = Math.min(cb[0][a], bend.c[a]);
        cb[1][a] = Math.max(cb[1][a], bend.c[a]);
      }
      k = Math.max(k, bend.k);
    }
    const extent = sub(cb[1], cb[0]);
    const axis = extent[0] >= extent[1] && extent[0] >= extent[2] ? 0 : extent[1] >= extent[2] ? 1 : 2;
    if (n <= LEAF) {
      nodes.splice(node * 8, 8, ...b[0], k, ...b[1], -(8 * first + n) - 1);
      continue;
    }
    const range = items.slice(first, first + n).sort((x, y) => list[x].c[axis] - list[y].c[axis] || x - y);
    for (let i = 0; i < n; i++) items[first + i] = range[i];
    const left = nodes.length / 8;
    nodes.push(...new Array<number>(16).fill(0));
    nodes.splice(node * 8, 8, ...b[0], k, ...b[1], left);
    const half = Math.floor(n / 2);
    stack.push([left + 1, first + half, n - half], [left, first, half]);
  }
  const bends = new Float32Array(items.length * BEND_VEC4 * 4);
  items.forEach((i, o) => {
    const { v, n, k } = list[i];
    bends.set([...v[0], k, ...v[1], 0, ...v[2], 0, ...n, 0], o * 16);
  });
  return { own, nodes: Float32Array.from(nodes), bends };
}
