// G3: the sharp edges of the parts, for the edge bevel of the GPU's shading: rt-core's geometry/edges.rs (which edges are
// sharp, their BVH, each triangle's clearance) and the part of bevel.rs that is worked out once (`BevelSetup`: what lies
// across an edge whose other face is in another mesh of the same part). Everything is in the mesh's own space.
//
// What the shader needs of an edge is written out whole (`EDGE_VEC4` vec4s), so that it reads no triangle but the one hit:
//
//   0 a, first triangle          1 b, second triangle (-1: none)
//   then for each of its two sides, seen from that side's triangle:
//   +0 its plane's normal as wound; w: what is across (0 a face, 1 nothing: an open rim, 2 the same surface: no edge)
//   +1 the direction in the plane from the edge into the face; w: 1 when the side is there
//   +2 the other face's normal, as wound consistently with this side
//   +3 the other face's vertex normal at a        +4 the same at b (both the plane's without vertex normals)

export interface EdgeMesh {
  positions: ArrayLike<number>;
  normals: ArrayLike<number>;
  indices: ArrayLike<number>;
}

export const EDGE_VEC4 = 12;
const COS_SHARP = 0.9396926;
const COS_SAME_NORMAL = 0.9993908;
const LEAF_EDGES = 4;
const WELD_TOLERANCE = 1e-5;

type V3 = [number, number, number];
const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: V3, b: V3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const neg = (a: V3): V3 => [-a[0], -a[1], -a[2]];
const unit = (a: V3): V3 => {
  const l = Math.sqrt(dot(a, a));
  return l > 0 ? [a[0] / l, a[1] / l, a[2] / l] : [0, 0, 0];
};
const at = (a: ArrayLike<number>, i: number): V3 => [a[i * 3], a[i * 3 + 1], a[i * 3 + 2]];
const before = (p: V3, q: V3): boolean => p[0] < q[0] || (p[0] === q[0] && (p[1] < q[1] || (p[1] === q[1] && p[2] < q[2])));

interface Face {
  triangle: number;
  corner: number;
  /** Its side along the edge runs from a to b. */
  forward: boolean;
}
export interface SharpEdge {
  a: V3;
  b: V3;
  faces: [Face, Face | null];
}

/** The sharp edges of a mesh in the order of their BVH's leaves, that BVH (bvh.ts's nodes: the left child is at `next`, the right one after it) and the clearance of each triangle. */
export interface MeshEdges {
  edges: SharpEdge[];
  nodes: ArrayBuffer;
  clearance: Float32Array;
}

const corners = (m: EdgeMesh, t: number): [V3, V3, V3] => [at(m.positions, m.indices[t * 3]), at(m.positions, m.indices[t * 3 + 1]), at(m.positions, m.indices[t * 3 + 2])];
/** The unit normal of a triangle as wound. */
const winding = (m: EdgeMesh, t: number): V3 => {
  const [a, b, c] = corners(m, t);
  return unit(cross(sub(b, a), sub(c, a)));
};
const hasNormals = (m: EdgeMesh) => m.normals.length > 0;

/** `weld_vertices`: equal positions are one vertex, and those within the tolerance on every axis; each group is at its smallest position. */
export function weldVertices(m: EdgeMesh): { ids: Int32Array; positions: V3[] } {
  const n = m.positions.length / 3;
  let lo: V3 = [Infinity, Infinity, Infinity];
  let hi: V3 = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < n * 3; i++) {
    lo[i % 3] = Math.min(lo[i % 3], m.positions[i]);
    hi[i % 3] = Math.max(hi[i % 3], m.positions[i]);
  }
  if (n === 0) lo = hi = [0, 0, 0];
  const tolerance = Math.max(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) * WELD_TOLERANCE;
  const parent = Int32Array.from({ length: n }, (_, i) => i);
  const root = (i: number): number => {
    while (parent[i] !== i) i = parent[i] = parent[parent[i]];
    return i;
  };
  // Cells twice the tolerance wide: what is within it of a point is in one of the (at most) eight cells its box touches. A
  // mesh without an extent is one point.
  const size = tolerance > 0 ? 2 * tolerance : 1;
  const cell = (v: number, a: number) => Math.floor((v - lo[a]) / size) + 1;
  const keyOf = (x: number, y: number, z: number) => (x * 65536 + y) * 65536 + z;
  const heads = new Map<number, number>();
  const next = new Int32Array(n).fill(-1);
  for (let i = 0; i < n; i++) {
    const p = at(m.positions, i);
    const from = p.map((v, a) => cell(v - tolerance, a));
    const to = p.map((v, a) => cell(v + tolerance, a));
    let twin = false;
    for (let x = from[0]; x <= to[0] && !twin; x++)
      for (let y = from[1]; y <= to[1] && !twin; y++)
        for (let z = from[2]; z <= to[2] && !twin; z++)
          for (let j = heads.get(keyOf(x, y, z)) ?? -1; j >= 0; j = next[j]) {
            const q = at(m.positions, j);
            if (Math.abs(p[0] - q[0]) > tolerance || Math.abs(p[1] - q[1]) > tolerance || Math.abs(p[2] - q[2]) > tolerance) continue;
            const [a, b] = [root(i), root(j)];
            parent[Math.max(a, b)] = Math.min(a, b);
            // The very same point is already in its cell: whatever is near one is near the other.
            if (p[0] === q[0] && p[1] === q[1] && p[2] === q[2]) {
              twin = true;
              break;
            }
          }
    if (twin) continue;
    const k = keyOf(cell(p[0], 0), cell(p[1], 1), cell(p[2], 2));
    next[i] = heads.get(k) ?? -1;
    heads.set(k, i);
  }
  const ids = new Int32Array(n).fill(-1);
  const positions: V3[] = [];
  for (let i = 0; i < n; i++) {
    const r = root(i);
    const p = at(m.positions, i);
    if (ids[r] < 0) {
      ids[r] = positions.length;
      positions.push(p);
    } else if (before(p, positions[ids[r]])) positions[ids[r]] = p;
    ids[i] = ids[r];
  }
  return { ids, positions };
}

/** `MeshEdges::extract`. */
export function extractEdges(m: EdgeMesh): MeshEdges {
  const triangles = Math.floor(m.indices.length / 3);
  const { ids, positions } = weldVertices(m);
  const heads = new Map<number, number>();
  const next = new Int32Array(triangles * 3).fill(-1);
  for (let t = 0; t < triangles; t++) {
    const [a, b, c] = corners(m, t);
    const n = cross(sub(b, a), sub(c, a));
    if (!(dot(n, n) > 0)) continue;
    for (let k = 2; k >= 0; k--) {
      const from = ids[m.indices[t * 3 + k]];
      const to = ids[m.indices[t * 3 + ((k + 1) % 3)]];
      if (from === to) continue;
      const key = Math.min(from, to) * 2 ** 26 + Math.max(from, to);
      next[t * 3 + k] = heads.get(key) ?? -1;
      heads.set(key, t * 3 + k);
    }
  }
  const edges: SharpEdge[] = [];
  for (const [key, first] of heads) {
    const halves = [first];
    for (let h = next[first]; h >= 0 && halves.length < 3; h = next[h]) halves.push(h);
    if (halves.length > 2) continue;
    const ends: [number, number] = [Math.floor(key / 2 ** 26), key % 2 ** 26];
    // The ends in their order in space, so that two meshes name the same edge alike.
    if (before(positions[ends[1]], positions[ends[0]])) ends.reverse();
    const faceOf = (h: number): Face => ({ triangle: Math.floor(h / 3), corner: h % 3, forward: ids[m.indices[h]] === ends[0] });
    const faces = halves.map(faceOf).sort((x, y) => x.triangle - y.triangle);
    if (faces.length === 2 && !sharpBetween(m, ids, ends, faces[0], faces[1])) continue;
    edges.push({ a: positions[ends[0]], b: positions[ends[1]], faces: [faces[0], faces[1] ?? null] });
  }
  const built = buildEdgeBvh(edges);
  const clearance = new Float32Array(triangles).fill(Infinity);
  if (edges.length > 0) {
    const near = nearestIn(built);
    for (let t = 0; t < triangles; t++) {
      const p = corners(m, t);
      const c: V3 = [0, 1, 2].map((a) => (p[0][a] + p[1][a] + p[2][a]) / 3) as V3;
      const reach = Math.max(...p.map((q) => Math.sqrt(dot(sub(q, c), sub(q, c)))));
      // A little less, so that rounding never takes a point near an edge for a far one.
      clearance[t] = Math.max(0, (near(c) - reach) * 0.9999 - 1e-6);
    }
  }
  return { ...built, clearance };
}

/** `sharp_between`: the two triangles of an edge meet at more than 20°, and the vertex normals do not shade it round already. */
function sharpBetween(m: EdgeMesh, ids: Int32Array, ends: readonly number[], f0: Face, f1: Face): boolean {
  let n1 = winding(m, f1.triangle);
  if (f0.forward === f1.forward) n1 = neg(n1);
  if (dot(winding(m, f0.triangle), n1) > COS_SHARP) return false;
  if (!hasNormals(m)) return true;
  const normalAt = (f: Face, id: number): V3 => {
    for (let k = 0; k < 3; k++) if (ids[m.indices[f.triangle * 3 + k]] === id) return unit(at(m.normals, m.indices[f.triangle * 3 + k]));
    return [0, 0, 0];
  };
  return !ends.every((id) => dot(normalAt(f0, id), normalAt(f1, id)) >= COS_SAME_NORMAL);
}

/** A binary BVH over the segments: the median of the middles along the widest axis. */
function buildEdgeBvh(edges: SharpEdge[]): { edges: SharpEdge[]; nodes: ArrayBuffer } {
  if (edges.length === 0) return { edges, nodes: new ArrayBuffer(0) };
  const order = edges.map((_, i) => i);
  const mid = edges.map((e) => [0, 1, 2].map((a) => (e.a[a] + e.b[a]) / 2) as V3);
  const buffer = new ArrayBuffer(edges.length * 2 * 32);
  const f = new Float32Array(buffer);
  const u = new Uint32Array(buffer);
  let used = 1;
  const stack: [number, number, number][] = [[0, 0, edges.length]];
  while (stack.length > 0) {
    const [node, first, count] = stack.pop()!;
    const lo = [Infinity, Infinity, Infinity];
    const hi = [-Infinity, -Infinity, -Infinity];
    const clo = [Infinity, Infinity, Infinity];
    const chi = [-Infinity, -Infinity, -Infinity];
    for (let k = first; k < first + count; k++) {
      const e = edges[order[k]];
      const c = mid[order[k]];
      for (let a = 0; a < 3; a++) {
        lo[a] = Math.min(lo[a], e.a[a], e.b[a]);
        hi[a] = Math.max(hi[a], e.a[a], e.b[a]);
        clo[a] = Math.min(clo[a], c[a]);
        chi[a] = Math.max(chi[a], c[a]);
      }
    }
    f.set(lo, node * 8);
    f.set(hi, node * 8 + 4);
    const ext = [0, 1, 2].map((a) => chi[a] - clo[a]);
    const axis = ext[0] >= ext[1] && ext[0] >= ext[2] ? 0 : ext[1] >= ext[2] ? 1 : 2;
    if (count <= LEAF_EDGES || !(ext[axis] > 0)) {
      u[node * 8 + 3] = first;
      u[node * 8 + 7] = count;
      continue;
    }
    const part = order.slice(first, first + count).sort((x, y) => mid[x][axis] - mid[y][axis] || x - y);
    for (let k = 0; k < count; k++) order[first + k] = part[k];
    const half = count >> 1;
    u[node * 8 + 3] = used;
    u[node * 8 + 7] = 0;
    stack.push([used + 1, first + half, count - half], [used, first, half]);
    used += 2;
  }
  return { edges: order.map((i) => edges[i]), nodes: buffer.slice(0, used * 32) };
}

/** The distance from a point to the nearest edge. */
function nearestIn({ edges, nodes }: { edges: SharpEdge[]; nodes: ArrayBuffer }): (p: V3) => number {
  const f = new Float32Array(nodes);
  const u = new Uint32Array(nodes);
  const box = (p: V3, n: number) => {
    let s = 0;
    for (let a = 0; a < 3; a++) {
      const d = Math.max(f[n * 8 + a] - p[a], 0, p[a] - f[n * 8 + 4 + a]);
      s += d * d;
    }
    return s;
  };
  const stack = new Int32Array(128);
  return (p) => {
    let best = Infinity;
    let top = 1;
    stack[0] = 0;
    while (top > 0) {
      const n = stack[--top];
      if (box(p, n) >= best) continue;
      const start = u[n * 8 + 3];
      const count = u[n * 8 + 7];
      if (count > 0) {
        for (let k = start; k < start + count; k++) {
          const { a, b } = edges[k];
          const ab = sub(b, a);
          const len = dot(ab, ab);
          const t = len > 0 ? Math.min(1, Math.max(0, dot(sub(p, a), ab) / len)) : 0;
          const q: V3 = [p[0] - a[0] - ab[0] * t, p[1] - a[1] - ab[1] * t, p[2] - a[2] - ab[2] * t];
          best = Math.min(best, dot(q, q));
        }
        continue;
      }
      const near = box(p, start) <= box(p, start + 1) ? start : start + 1;
      stack[top++] = near === start ? start + 1 : start;
      stack[top++] = near;
    }
    return Math.sqrt(best);
  };
}

/** The vertex normals of a face at the edge's a and b (`side_normals`), or null without normals. */
function sideNormals(m: EdgeMesh, f: Face): [V3, V3] | null {
  if (!hasNormals(m)) return null;
  const s = unit(at(m.normals, m.indices[f.triangle * 3 + f.corner]));
  const t = unit(at(m.normals, m.indices[f.triangle * 3 + ((f.corner + 1) % 3)]));
  return f.forward ? [s, t] : [t, s];
}

type Across = { kind: 'OPEN' } | { kind: 'SEAM' } | { kind: 'FACE'; normal: V3; corners: [V3, V3] };
const edgeKey = (e: SharpEdge) => [...e.a, ...e.b].map((v) => (v === 0 ? 0 : v)).join();

/** `across_from`: what another mesh's boundary edge in the same place is to this one. */
function acrossFrom(m: EdgeMesh, e: SharpEdge, other: EdgeMesh, o: SharpEdge): Across {
  const [fe, fo] = [e.faces[0], o.faces[0]];
  let no = winding(other, fo.triangle);
  if (fe.forward === fo.forward) no = neg(no);
  const theirs = sideNormals(other, fo);
  const around = (theirs ?? [no, no]).map((n) => (dot(n, no) < 0 ? neg(n) : n)) as [V3, V3];
  if (dot(winding(m, fe.triangle), no) > COS_SHARP) return { kind: 'SEAM' };
  const mine = sideNormals(m, fe);
  if (mine && theirs && mine.every((n, i) => Math.abs(dot(n, around[i])) >= COS_SAME_NORMAL)) return { kind: 'SEAM' };
  return { kind: 'FACE', normal: no, corners: around };
}

/** The edges of a mesh as the shader reads them, with the meshes of the same part (`others`) across its boundary edges. */
export function edgeRecords(m: EdgeMesh, mine: MeshEdges, others: readonly { mesh: EdgeMesh; edges: MeshEdges }[]): Float32Array<ArrayBuffer> {
  const theirs = new Map<string, { mesh: EdgeMesh; edge: SharpEdge }>();
  if (others.length > 0 && mine.edges.some((e) => !e.faces[1])) {
    for (const o of others) for (const e of o.edges.edges) if (!e.faces[1] && !theirs.has(edgeKey(e))) theirs.set(edgeKey(e), { mesh: o.mesh, edge: e });
  }
  const out = new Float32Array(mine.edges.length * EDGE_VEC4 * 4);
  mine.edges.forEach((e, i) => {
    const o = i * EDGE_VEC4 * 4;
    out.set([...e.a, e.faces[0].triangle, ...e.b, e.faces[1]?.triangle ?? -1], o);
    const along = unit(sub(e.b, e.a));
    e.faces.forEach((f, side) => {
      if (!f) return;
      const into = sub(corners(m, f.triangle)[(f.corner + 2) % 3], e.a);
      const k = dot(along, into);
      const u = unit([into[0] - along[0] * k, into[1] - along[1] * k, into[2] - along[2] * k]);
      const g = e.faces[1 - side];
      let across: Across = { kind: 'OPEN' };
      if (g) {
        let normal = winding(m, g.triangle);
        if (f.forward === g.forward) normal = neg(normal);
        across = { kind: 'FACE', normal, corners: sideNormals(m, g) ?? [normal, normal] };
      } else {
        const t = theirs.get(edgeKey(e));
        if (t) across = acrossFrom(m, e, t.mesh, t.edge);
      }
      const face = across.kind === 'FACE' ? across : { normal: [0, 0, 0] as V3, corners: [[0, 0, 0], [0, 0, 0]] as [V3, V3] };
      out.set(
        [...winding(m, f.triangle), across.kind === 'FACE' ? 0 : across.kind === 'OPEN' ? 1 : 2, ...u, dot(u, u) > 0 ? 1 : 0, ...face.normal, 0, ...face.corners[0], 0, ...face.corners[1], 0],
        o + 8 + side * 20,
      );
    });
  });
  return out;
}
