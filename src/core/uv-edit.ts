// UV editor (phase Y10, UI.md §2.15): a part's UV set as islands that can be moved, turned, scaled, cut, stitched,
// pinned, relaxed and packed, a stretch measure for the heatmap, the layout as SVG or PNG, and the store action that
// puts an edited set on the part. Pure: no DOM, no three.
//
// Model. The editor does not work on the mesh's vertices (which are split along hard edges and wherever the UVs
// jump) but on the surface's own: `weldIds` gives every position one welded vertex; a *UV vertex* is a welded vertex
// at one UV position, so a vertex where two islands meet has two (one per island) and a vertex inside an island has
// one. Every corner of every triangle names its UV vertex. An *island* is a set of triangles that share UV vertices.
// What an operation changes is the coordinates of UV vertices (a move, a relax) or which corners share one (a cut
// gives a side of an edge its own, a stitch makes them one). Nothing here changes the triangles or their order, so
// the part's face materials and CAD faces stay valid; `meshWithUvs` splits the mesh's vertices along the UV vertices
// and keeps every other attribute.
//
// Conventions as core/textures.ts: u to the right, v up, the unit square is the image.
//
// The relax is "as rigid as possible" (Liu, Zhang, Xu, Gotsman, Gortler 2008, *A Local/Global Approach to Mesh
// Parameterization*): each triangle is flattened by itself, the best rotation to its current UVs is found (local
// step), and the UVs that best follow the flattened triangles with those rotations are solved for (global step,
// by Gauss-Seidel sweeps over the cotangent weights, which needs no linear solver). Pinned vertices stay where they
// are. The stretch is Sander, Snyder, Gortler, Hoppe 2001 (*Texture Mapping Progressive Meshes*): the singular values
// of the map from each triangle to its UVs.

import { getMesh, hasMesh, meshRef, registerMesh, weldIds, type MeshData, type MeshId } from './meshes';
import { encodePngStored } from './material-examples';
import type { ActionBase, ProjectState } from './store';
import type { NodeId } from './scene';

/** Distance within which two UV positions of a vertex are one (the unit square is 1). */
const UV_EPS = 1e-5;

export interface UvMesh {
  /** The welded vertices, xyz. */
  positions: Float32Array;
  /** Welded vertex of every corner, three a triangle. */
  tris: Uint32Array;
  /** UV vertex of every corner. */
  corner: Int32Array;
  /** Coordinates of every UV vertex, u then v. */
  uv: Float32Array;
  /** Welded vertex of every UV vertex. */
  vert: Int32Array;
  /** 1 for a UV vertex a relax must not move. */
  pinned: Uint8Array;
}

export const triCount = (m: UvMesh): number => m.tris.length / 3;
export const uvVertexCount = (m: UvMesh): number => m.vert.length;

const key = (a: number, b: number): number => (a < b ? a * 4294967296 + b : b * 4294967296 + a);

// --- Building and writing back -----------------------------------------------------------------------------------

/**
 * The editable form of a mesh's UV set (`set` 0 is `uvs`, 1 is `uvs2`), or null when the mesh has not got it.
 * UV vertices come from the welded position and the UV together, to 1e-5.
 */
export function uvMeshOf(data: Pick<MeshData, 'positions' | 'indices'> & { uvs?: Float32Array; uvs2?: Float32Array }, set: 0 | 1 = 0): UvMesh | null {
  const uvs = set === 0 ? data.uvs : data.uvs2;
  if (!uvs || uvs.length < 2 * (data.positions.length / 3) || data.indices.length === 0) return null;
  return uvMeshFrom(data.positions, data.indices, (v) => [uvs[2 * v], uvs[2 * v + 1]]);
}

/** The editable form of any per-corner UVs: `uvOfVertex(v)` for mesh vertex `v` (every corner of a vertex has it). */
export function uvMeshFrom(positions: ArrayLike<number>, indices: ArrayLike<number>, uvOf: (vertex: number) => readonly [number, number]): UvMesh {
  const V = Math.floor(positions.length / 3);
  const weld = weldIds(positions, 1e-5);
  const wp = new Float32Array(weld.count * 3);
  const seen = new Uint8Array(weld.count);
  for (let v = 0; v < V; v++) {
    const w = weld.ids[v];
    if (seen[w]) continue;
    seen[w] = 1;
    wp.set([positions[3 * v], positions[3 * v + 1], positions[3 * v + 2]], 3 * w);
  }
  const T = Math.floor(indices.length / 3);
  const tris = new Uint32Array(3 * T);
  const corner = new Int32Array(3 * T);
  const byKey = new Map<string, number>();
  const uv: number[] = [];
  const vert: number[] = [];
  for (let c = 0; c < 3 * T; c++) {
    const v = indices[c];
    const w = weld.ids[v];
    const [u, t] = uvOf(v);
    tris[c] = w;
    const k = `${w}|${Math.round(u / UV_EPS)}|${Math.round(t / UV_EPS)}`;
    let id = byKey.get(k);
    if (id === undefined) {
      id = vert.length;
      byKey.set(k, id);
      uv.push(u, t);
      vert.push(w);
    }
    corner[c] = id;
  }
  return { positions: wp, tris, corner, uv: Float32Array.from(uv), vert: Int32Array.from(vert), pinned: new Uint8Array(vert.length) };
}

/**
 * The mesh with its UV set `set` replaced by the editor's: vertices are split where the UV vertex differs, and the
 * triangles keep their order. Everything else a vertex has (position, normal, the other set) is copied. With no `uvs`
 * yet, setting the second set gives the first the same coordinates (a mesh ships a second set only with a first).
 */
export function meshWithUvs(data: MeshData, mesh: UvMesh, set: 0 | 1): MeshData {
  const T = data.indices.length / 3;
  const map = new Map<number, number>();
  const src: number[] = [];
  const uvOut: number[] = [];
  const indices = new Uint32Array(3 * T);
  for (let c = 0; c < 3 * T; c++) {
    const k = data.indices[c] * 4294967296 + mesh.corner[c];
    let id = map.get(k);
    if (id === undefined) {
      id = src.length;
      map.set(k, id);
      src.push(data.indices[c]);
      uvOut.push(mesh.uv[2 * mesh.corner[c]], mesh.uv[2 * mesh.corner[c] + 1]);
    }
    indices[c] = id;
  }
  const n = src.length;
  const positions = new Float32Array(3 * n);
  const normals = new Float32Array(3 * n);
  const copy2 = (from: Float32Array | undefined): Float32Array | undefined => {
    if (!from) return undefined;
    const out = new Float32Array(2 * n);
    for (let i = 0; i < n; i++) {
      out[2 * i] = from[2 * src[i]];
      out[2 * i + 1] = from[2 * src[i] + 1];
    }
    return out;
  };
  for (let i = 0; i < n; i++) {
    positions.set(data.positions.subarray(3 * src[i], 3 * src[i] + 3), 3 * i);
    normals.set(data.normals.subarray(3 * src[i], 3 * src[i] + 3), 3 * i);
  }
  const edited = Float32Array.from(uvOut);
  const out: MeshData = { positions, normals, indices };
  if (set === 0) {
    out.uvs = edited;
    const other = copy2(data.uvs2);
    if (other) out.uvs2 = other;
  } else {
    out.uvs = copy2(data.uvs) ?? edited;
    out.uvs2 = edited;
  }
  if (data.sharpEdges && data.sharpEdges.length > 0) {
    // A hard edge is a pair of vertices; it is kept for every triangle edge whose old pair it was.
    const old = new Set<number>();
    for (let i = 0; i < data.sharpEdges.length; i += 2) old.add(key(data.sharpEdges[i], data.sharpEdges[i + 1]));
    const made = new Set<number>();
    const list: number[] = [];
    for (let t = 0; t < T; t++) {
      for (let k = 0; k < 3; k++) {
        const a = data.indices[3 * t + k];
        const b = data.indices[3 * t + ((k + 1) % 3)];
        if (!old.has(key(a, b))) continue;
        const na = indices[3 * t + k];
        const nb = indices[3 * t + ((k + 1) % 3)];
        if (made.has(key(na, nb))) continue;
        made.add(key(na, nb));
        list.push(na, nb);
      }
    }
    out.sharpEdges = Uint32Array.from(list);
  }
  return out;
}

const cloneMesh = (m: UvMesh, uv = true): UvMesh => ({ ...m, uv: uv ? Float32Array.from(m.uv) : m.uv });

// --- Islands -----------------------------------------------------------------------------------------------------

export interface Islands {
  /** Island of each triangle, numbered from 0 in the order of their first triangle. */
  of: Int32Array;
  count: number;
}

/** The islands: triangles that share a UV vertex are one, so a cut that separates two sides makes two. */
export function islandsOf(m: UvMesh): Islands {
  const T = triCount(m);
  const parent = new Int32Array(T).map((_, i) => i);
  const find = (x: number): number => {
    while (parent[x] !== x) {
      parent[x] = parent[parent[x]];
      x = parent[x];
    }
    return x;
  };
  const first = new Int32Array(uvVertexCount(m)).fill(-1);
  for (let t = 0; t < T; t++) {
    for (let k = 0; k < 3; k++) {
      const v = m.corner[3 * t + k];
      if (first[v] < 0) first[v] = t;
      else {
        const a = find(first[v]);
        const b = find(t);
        if (a !== b) parent[Math.max(a, b)] = Math.min(a, b);
      }
    }
  }
  const of = new Int32Array(T);
  const id = new Map<number, number>();
  for (let t = 0; t < T; t++) {
    const r = find(t);
    let n = id.get(r);
    if (n === undefined) id.set(r, (n = id.size));
    of[t] = n;
  }
  return { of, count: id.size };
}

/** Bounds of an island (or of the whole set, with no island) in UV space. */
export function uvBounds(m: UvMesh, isl?: Islands, island?: number): { u0: number; v0: number; u1: number; v1: number } {
  let u0 = Infinity;
  let v0 = Infinity;
  let u1 = -Infinity;
  let v1 = -Infinity;
  const T = triCount(m);
  for (let t = 0; t < T; t++) {
    if (isl && island !== undefined && isl.of[t] !== island) continue;
    for (let k = 0; k < 3; k++) {
      const c = m.corner[3 * t + k];
      u0 = Math.min(u0, m.uv[2 * c]);
      u1 = Math.max(u1, m.uv[2 * c]);
      v0 = Math.min(v0, m.uv[2 * c + 1]);
      v1 = Math.max(v1, m.uv[2 * c + 1]);
    }
  }
  return u0 > u1 ? { u0: 0, v0: 0, u1: 0, v1: 0 } : { u0, v0, u1, v1 };
}

/** The UV vertices of the given islands. */
function vertsOfIslands(m: UvMesh, isl: Islands, ids: readonly number[]): Uint8Array {
  const take = new Set(ids);
  const used = new Uint8Array(uvVertexCount(m));
  for (let t = 0; t < triCount(m); t++) if (take.has(isl.of[t])) for (let k = 0; k < 3; k++) used[m.corner[3 * t + k]] = 1;
  return used;
}

// --- Move, turn, scale -------------------------------------------------------------------------------------------

/** The islands moved by (du, dv). The triangles, corners and every other island are unchanged. */
export function moveIslands(m: UvMesh, ids: readonly number[], du: number, dv: number): UvMesh {
  const isl = islandsOf(m);
  const used = vertsOfIslands(m, isl, ids);
  const out = cloneMesh(m);
  for (let i = 0; i < used.length; i++) {
    if (!used[i]) continue;
    out.uv[2 * i] += du;
    out.uv[2 * i + 1] += dv;
  }
  return out;
}

/** The islands turned counter-clockwise by `deg` about `pivot` (default: the centre of the selection's bounds). */
export function rotateIslands(m: UvMesh, ids: readonly number[], deg: number, pivot?: readonly [number, number]): UvMesh {
  const isl = islandsOf(m);
  const used = vertsOfIslands(m, isl, ids);
  const p = pivot ?? selectionCentre(m, isl, ids);
  const r = (deg * Math.PI) / 180;
  const c = Math.cos(r);
  const s = Math.sin(r);
  const out = cloneMesh(m);
  for (let i = 0; i < used.length; i++) {
    if (!used[i]) continue;
    const x = m.uv[2 * i] - p[0];
    const y = m.uv[2 * i + 1] - p[1];
    out.uv[2 * i] = p[0] + c * x - s * y;
    out.uv[2 * i + 1] = p[1] + s * x + c * y;
  }
  return out;
}

/** The islands scaled by (`su`, `sv`; `sv` is `su` when absent) about `pivot` (default: the centre of the selection's bounds). */
export function scaleIslands(m: UvMesh, ids: readonly number[], su: number, sv: number = su, pivot?: readonly [number, number]): UvMesh {
  const isl = islandsOf(m);
  const used = vertsOfIslands(m, isl, ids);
  const p = pivot ?? selectionCentre(m, isl, ids);
  const out = cloneMesh(m);
  for (let i = 0; i < used.length; i++) {
    if (!used[i]) continue;
    out.uv[2 * i] = p[0] + (m.uv[2 * i] - p[0]) * su;
    out.uv[2 * i + 1] = p[1] + (m.uv[2 * i + 1] - p[1]) * sv;
  }
  return out;
}

function selectionCentre(m: UvMesh, isl: Islands, ids: readonly number[]): [number, number] {
  let u0 = Infinity;
  let v0 = Infinity;
  let u1 = -Infinity;
  let v1 = -Infinity;
  for (const id of ids) {
    const b = uvBounds(m, isl, id);
    u0 = Math.min(u0, b.u0);
    v0 = Math.min(v0, b.v0);
    u1 = Math.max(u1, b.u1);
    v1 = Math.max(v1, b.v1);
  }
  return u0 > u1 ? [0.5, 0.5] : [(u0 + u1) / 2, (v0 + v1) / 2];
}

// --- Pins ---------------------------------------------------------------------------------------------------------

/** Pins (or unpins) the UV vertices; a pinned one stays where it is through a relax. */
export function setPins(m: UvMesh, verts: readonly number[], on: boolean): UvMesh {
  const pinned = Uint8Array.from(m.pinned);
  for (const v of verts) if (v >= 0 && v < pinned.length) pinned[v] = on ? 1 : 0;
  return { ...m, pinned };
}

/** The UV vertices within `radius` of a UV point, the nearest first. */
export function vertsNear(m: UvMesh, u: number, v: number, radius: number): number[] {
  const list: { id: number; d: number }[] = [];
  for (let i = 0; i < uvVertexCount(m); i++) {
    const d = Math.hypot(m.uv[2 * i] - u, m.uv[2 * i + 1] - v);
    if (d <= radius) list.push({ id: i, d });
  }
  return list.sort((a, b) => a.d - b.d).map((e) => e.id);
}

// --- Edges: cut and stitch ---------------------------------------------------------------------------------------

/** An edge of the surface, by its two welded vertices. */
export type SurfaceEdge = readonly [a: number, b: number];

/** Every edge of the surface and the corners (triangle, side) that have it. */
function edgeTable(m: UvMesh): Map<number, { tri: number; k: number }[]> {
  const out = new Map<number, { tri: number; k: number }[]>();
  for (let t = 0; t < triCount(m); t++) {
    for (let k = 0; k < 3; k++) {
      const e = key(m.tris[3 * t + k], m.tris[3 * t + ((k + 1) % 3)]);
      const list = out.get(e);
      if (list) list.push({ tri: t, k });
      else out.set(e, [{ tri: t, k }]);
    }
  }
  return out;
}

/** The edge of the UV layout nearest to a UV point within `radius`: its triangle, side and welded vertices. */
export function nearestEdge(m: UvMesh, u: number, v: number, radius: number): { edge: SurfaceEdge; tri: number; k: number } | null {
  let best: { edge: SurfaceEdge; tri: number; k: number } | null = null;
  let bestD = radius;
  for (let t = 0; t < triCount(m); t++) {
    for (let k = 0; k < 3; k++) {
      const a = m.corner[3 * t + k];
      const b = m.corner[3 * t + ((k + 1) % 3)];
      const ax = m.uv[2 * a];
      const ay = m.uv[2 * a + 1];
      const bx = m.uv[2 * b];
      const by = m.uv[2 * b + 1];
      const dx = bx - ax;
      const dy = by - ay;
      const l2 = dx * dx + dy * dy;
      const s = l2 > 0 ? Math.max(0, Math.min(1, ((u - ax) * dx + (v - ay) * dy) / l2)) : 0;
      const d = Math.hypot(u - (ax + s * dx), v - (ay + s * dy));
      if (d < bestD) {
        bestD = d;
        best = { edge: [m.tris[3 * t + k], m.tris[3 * t + ((k + 1) % 3)]], tri: t, k };
      }
    }
  }
  return best;
}

/**
 * Whether the triangles on the two sides of an edge are joined in the layout: both ends share a UV vertex. A border of
 * the surface (one triangle) is not a seam.
 */
export function isSeam(m: UvMesh, edge: SurfaceEdge): boolean {
  const list = edgeTable(m).get(key(edge[0], edge[1]));
  if (!list || list.length < 2) return false;
  for (let i = 1; i < list.length; i++) if (!joined(m, list[0], list[i], edge)) return true;
  return false;
}

function cornerAt(m: UvMesh, s: { tri: number; k: number }, w: number): number {
  for (let j = 0; j < 3; j++) if (m.tris[3 * s.tri + j] === w) return m.corner[3 * s.tri + j];
  return -1;
}

function joined(m: UvMesh, a: { tri: number; k: number }, b: { tri: number; k: number }, edge: SurfaceEdge): boolean {
  return cornerAt(m, a, edge[0]) === cornerAt(m, b, edge[0]) && cornerAt(m, a, edge[1]) === cornerAt(m, b, edge[1]);
}

/**
 * Cuts along the edges: the triangles on the two sides stop sharing UV vertices, so a closed cut makes a new island and
 * an open one a slit. The side that was cut off is moved apart a little (2% of the island, away from the cut) so the cut
 * shows and is still a cut when the mesh is written and read again (UV vertices come from the positions in the UVs).
 */
export function cutEdges(m: UvMesh, edges: readonly SurfaceEdge[]): UvMesh {
  const table = edgeTable(m);
  const cut = new Set<number>();
  const around = new Set<number>();
  for (const e of edges) {
    const list = table.get(key(e[0], e[1]));
    if (!list || list.length < 2) continue;
    cut.add(key(e[0], e[1]));
    around.add(e[0]);
    around.add(e[1]);
  }
  if (cut.size === 0) return m;
  const out = cloneMesh(m);
  const corner = Int32Array.from(m.corner);
  const uv: number[] = Array.from(m.uv);
  const vert: number[] = Array.from(m.vert);
  const pinned: number[] = Array.from(m.pinned);
  // The corners at each welded vertex of a cut, by the UV vertex they have.
  const atVertex = new Map<number, number[]>();
  for (let c = 0; c < corner.length; c++) {
    const w = m.tris[c];
    if (!around.has(w)) continue;
    (atVertex.get(w) ?? atVertex.set(w, []).get(w)!).push(c);
  }
  const moved = new Set<number>();
  for (const [w, corners] of atVertex) {
    // Corners are joined across an edge at `w` unless it is cut (or was one already: another UV vertex at its far end).
    const parent = new Map<number, number>(corners.map((c) => [c, c]));
    const find = (x: number): number => {
      while (parent.get(x) !== x) x = parent.get(x)!;
      return x;
    };
    const byTri = new Map<number, number>(corners.map((c) => [Math.floor(c / 3), c]));
    for (const c of corners) {
      const t = Math.floor(c / 3);
      const k = c % 3;
      // The two edges of the triangle at `w`: to the next corner and to the previous one.
      for (const other of [(k + 1) % 3, (k + 2) % 3]) {
        const x = m.tris[3 * t + other];
        if (cut.has(key(w, x))) continue;
        for (const s of table.get(key(w, x)) ?? []) {
          if (s.tri === t) continue;
          const c2 = byTri.get(s.tri);
          if (c2 === undefined || m.corner[c2] !== m.corner[c]) continue;
          // Also joined at the far end, or the edge is not one in the layout.
          if (cornerAt(m, { tri: t, k: 0 }, x) !== cornerAt(m, s, x)) continue;
          parent.set(find(c), find(c2));
        }
      }
    }
    const groups = new Map<number, number[]>();
    for (const c of corners) (groups.get(find(c)) ?? groups.set(find(c), []).get(find(c))!).push(c);
    // Group by old UV vertex: only the corners that shared one are split.
    const byUv = new Map<number, Map<number, number[]>>();
    for (const [root, list] of groups) {
      const old = m.corner[list[0]];
      (byUv.get(old) ?? byUv.set(old, new Map()).get(old)!).set(root, list);
    }
    for (const [old, parts] of byUv) {
      const lists = [...parts.values()];
      for (let i = 1; i < lists.length; i++) {
        const id = vert.length;
        vert.push(w);
        uv.push(m.uv[2 * old], m.uv[2 * old + 1]);
        pinned.push(m.pinned[old]);
        for (const c of lists[i]) {
          corner[c] = id;
          moved.add(c);
        }
      }
    }
  }
  const next: UvMesh = { ...out, corner, uv: Float32Array.from(uv), vert: Int32Array.from(vert), pinned: Uint8Array.from(pinned) };
  // Show the cut: the triangles whose corners were given a new UV vertex lean away from the edge by 2% of their island.
  const isl = islandsOf(next);
  const shifted = new Set<number>();
  for (const c of moved) {
    const t = Math.floor(c / 3);
    const id = next.corner[c];
    if (shifted.has(id)) continue;
    shifted.add(id);
    const b = uvBounds(next, isl, isl.of[t]);
    const size = Math.max(b.u1 - b.u0, b.v1 - b.v0, 1e-3);
    const cx = (next.uv[2 * next.corner[3 * t]] + next.uv[2 * next.corner[3 * t + 1]] + next.uv[2 * next.corner[3 * t + 2]]) / 3;
    const cy = (next.uv[2 * next.corner[3 * t] + 1] + next.uv[2 * next.corner[3 * t + 1] + 1] + next.uv[2 * next.corner[3 * t + 2] + 1]) / 3;
    // Toward the triangle's centroid: the cut-off side shrinks away from the lip, opening it by 2% of the island.
    const dx = cx - next.uv[2 * id];
    const dy = cy - next.uv[2 * id + 1];
    const l = Math.hypot(dx, dy) || 1;
    next.uv[2 * id] += (dx / l) * 0.02 * size;
    next.uv[2 * id + 1] += (dy / l) * 0.02 * size;
  }
  return next;
}

/**
 * Stitches the edges: where the two sides of an edge are not joined, the smaller island is turned and moved as one piece
 * so that the edge's two ends land on the other side's (a rigid motion, so it keeps its own shape), and the UV vertices
 * at the two ends become one at the average of the two. An edge already joined is left alone.
 */
export function stitchEdges(m: UvMesh, edges: readonly SurfaceEdge[]): UvMesh {
  let cur = m;
  const table0 = edgeTable(m);
  for (const e of edges) {
    const list = table0.get(key(e[0], e[1]));
    if (!list || list.length < 2) continue;
    const table = edgeTable(cur);
    const sides = table.get(key(e[0], e[1]))!;
    for (let i = 1; i < sides.length; i++) {
      const A = sides[0];
      const B = sides[i];
      if (joined(cur, A, B, e)) continue;
      cur = stitchPair(cur, A, B, e);
    }
  }
  return cur;
}

function stitchPair(m: UvMesh, A: { tri: number; k: number }, B: { tri: number; k: number }, e: SurfaceEdge): UvMesh {
  const isl = islandsOf(m);
  const a0 = cornerAt(m, A, e[0]);
  const a1 = cornerAt(m, A, e[1]);
  const b0 = cornerAt(m, B, e[0]);
  const b1 = cornerAt(m, B, e[1]);
  const out = cloneMesh(m);
  const ia = isl.of[A.tri];
  const ib = isl.of[B.tri];
  if (ia !== ib) {
    // Move the island with fewer triangles (B's, unless A's is smaller) so its edge lies on the other's.
    let sizeA = 0;
    let sizeB = 0;
    for (let t = 0; t < triCount(m); t++) {
      if (isl.of[t] === ia) sizeA++;
      else if (isl.of[t] === ib) sizeB++;
    }
    const moving = sizeA < sizeB ? ia : ib;
    const [p0, p1, q0, q1] = moving === ib ? [a0, a1, b0, b1] : [b0, b1, a0, a1];
    // The motion that takes q0, q1 (the moving island's) onto p0, p1.
    const pdx = m.uv[2 * p1] - m.uv[2 * p0];
    const pdy = m.uv[2 * p1 + 1] - m.uv[2 * p0 + 1];
    const qdx = m.uv[2 * q1] - m.uv[2 * q0];
    const qdy = m.uv[2 * q1 + 1] - m.uv[2 * q0 + 1];
    const ang = Math.atan2(pdy, pdx) - Math.atan2(qdy, qdx);
    const c = Math.cos(ang);
    const s = Math.sin(ang);
    const qmx = (m.uv[2 * q0] + m.uv[2 * q1]) / 2;
    const qmy = (m.uv[2 * q0 + 1] + m.uv[2 * q1 + 1]) / 2;
    const pmx = (m.uv[2 * p0] + m.uv[2 * p1]) / 2;
    const pmy = (m.uv[2 * p0 + 1] + m.uv[2 * p1 + 1]) / 2;
    const used = vertsOfIslands(m, isl, [moving]);
    for (let i = 0; i < used.length; i++) {
      if (!used[i]) continue;
      const x = m.uv[2 * i] - qmx;
      const y = m.uv[2 * i + 1] - qmy;
      out.uv[2 * i] = pmx + c * x - s * y;
      out.uv[2 * i + 1] = pmy + s * x + c * y;
    }
  }
  // One UV vertex at each end: B's corners take A's, at the average position.
  const corner = Int32Array.from(m.corner);
  const pinned = Uint8Array.from(m.pinned);
  for (const [keep, drop] of [
    [a0, b0],
    [a1, b1],
  ]) {
    if (keep === drop) continue;
    out.uv[2 * keep] = (out.uv[2 * keep] + out.uv[2 * drop]) / 2;
    out.uv[2 * keep + 1] = (out.uv[2 * keep + 1] + out.uv[2 * drop + 1]) / 2;
    pinned[keep] = pinned[keep] | pinned[drop];
    for (let c = 0; c < corner.length; c++) if (corner[c] === drop) corner[c] = keep;
  }
  return { ...out, corner, pinned };
}

// --- Stretch -----------------------------------------------------------------------------------------------------

/** A triangle's own plane: its vertices as (x, y) with the first at the origin and the second on x. */
function flatTriangle(p: Float32Array, a: number, b: number, c: number): [number, number, number, number, number, number] | null {
  const e1x = p[3 * b] - p[3 * a];
  const e1y = p[3 * b + 1] - p[3 * a + 1];
  const e1z = p[3 * b + 2] - p[3 * a + 2];
  const e2x = p[3 * c] - p[3 * a];
  const e2y = p[3 * c + 1] - p[3 * a + 1];
  const e2z = p[3 * c + 2] - p[3 * a + 2];
  const l = Math.hypot(e1x, e1y, e1z);
  if (l < 1e-12) return null;
  const x2 = (e1x * e2x + e1y * e2y + e1z * e2z) / l;
  const cx = e1y * e2z - e1z * e2y;
  const cy = e1z * e2x - e1x * e2z;
  const cz = e1x * e2y - e1y * e2x;
  const y2 = Math.hypot(cx, cy, cz) / l;
  if (y2 < 1e-12) return null;
  return [0, 0, l, 0, x2, y2];
}

export interface StretchResult {
  /** Per triangle: how far its map is from a similarity at the layout's own scale, 0 for none (see `stretchOf`). */
  perTri: Float32Array;
  /** Mean over the surface weighted by area; the number the heatmap's legend and the relax's tests read. */
  mean: number;
  /** Triangles whose UV winding is the other way round from the rest's majority (flipped). */
  flipped: number;
}

/**
 * How much each triangle is stretched, after Sander et al. 2001. The map from the triangle's own plane to its UVs has
 * singular values s1 >= s2 (in UV units per mm); with `g` the scale that gives the whole layout the surface's total
 * area, the triangle's stretch is `max(s1/g, g/s2) - 1`: 0 for an isometry (a pure scale of the layout is free), 1 for a
 * triangle twice as long as it should be in one direction or half as long in the other. A triangle with no area in
 * either space counts as 3.
 */
export function stretchOf(m: UvMesh): StretchResult {
  const T = triCount(m);
  const sv = new Float64Array(2 * T);
  const area3 = new Float64Array(T);
  let sum3 = 0;
  let sumUv = 0;
  let pos = 0;
  let neg = 0;
  for (let t = 0; t < T; t++) {
    const f = flatTriangle(m.positions, m.tris[3 * t], m.tris[3 * t + 1], m.tris[3 * t + 2]);
    const c0 = m.corner[3 * t];
    const c1 = m.corner[3 * t + 1];
    const c2 = m.corner[3 * t + 2];
    const u = [m.uv[2 * c0], m.uv[2 * c1], m.uv[2 * c2]];
    const v = [m.uv[2 * c0 + 1], m.uv[2 * c1 + 1], m.uv[2 * c2 + 1]];
    const detUv = (u[1] - u[0]) * (v[2] - v[0]) - (u[2] - u[0]) * (v[1] - v[0]);
    if (detUv > 0) pos++;
    else if (detUv < 0) neg++;
    if (!f) {
      sv[2 * t] = -1;
      continue;
    }
    const [, , x1, , x2, y2] = f;
    area3[t] = (x1 * y2) / 2;
    sum3 += area3[t];
    sumUv += Math.abs(detUv) / 2;
    // Jacobian of (x, y) -> (u, v): columns from the edges, J = [du/dx du/dy; dv/dx dv/dy].
    const ux = (u[1] - u[0]) / x1;
    const vx = (v[1] - v[0]) / x1;
    const uy = (u[2] - u[0] - x2 * ux) / y2;
    const vy = (v[2] - v[0] - x2 * vx) / y2;
    // Singular values of a 2x2.
    const a = ux * ux + vx * vx + uy * uy + vy * vy;
    const det = ux * vy - uy * vx;
    const root = Math.sqrt(Math.max(0, a * a - 4 * det * det));
    sv[2 * t] = Math.sqrt(Math.max(0, (a + root) / 2));
    sv[2 * t + 1] = Math.sqrt(Math.max(0, (a - root) / 2));
  }
  const g = sum3 > 0 && sumUv > 0 ? Math.sqrt(sumUv / sum3) : 1;
  const perTri = new Float32Array(T);
  let weighted = 0;
  for (let t = 0; t < T; t++) {
    if (sv[2 * t] < 0) {
      perTri[t] = 3;
      continue;
    }
    const s1 = sv[2 * t] / g;
    const s2 = sv[2 * t + 1] / g;
    const value = s2 < 1e-9 ? 3 : Math.min(3, Math.max(s1, 1 / s2) - 1);
    perTri[t] = value;
    weighted += value * area3[t];
  }
  return { perTri, mean: sum3 > 0 ? weighted / sum3 : 0, flipped: Math.min(pos, neg) };
}

// --- Relax (as rigid as possible) --------------------------------------------------------------------------------

export interface RelaxOptions {
  /** Islands to relax; absent: all of them. */
  islands?: readonly number[];
  /** Local/global rounds. */
  iterations?: number;
}

/**
 * Relaxes the islands towards an isometry (see the file's header). Every island keeps its place and size: it is brought
 * back to the centre of its bounds and to the area it had. Pinned UV vertices stay where they are (and then the island is
 * not moved back).
 */
export function relaxIslands(m: UvMesh, opts: RelaxOptions = {}): UvMesh {
  const isl = islandsOf(m);
  const ids = opts.islands ?? Array.from({ length: isl.count }, (_, i) => i);
  const rounds = opts.iterations ?? 12;
  const out = cloneMesh(m);
  for (const id of ids) relaxOne(m, out, isl, id, rounds);
  return out;
}

function relaxOne(m: UvMesh, out: UvMesh, isl: Islands, island: number, rounds: number): void {
  const tris: number[] = [];
  for (let t = 0; t < triCount(m); t++) if (isl.of[t] === island) tris.push(t);
  if (tris.length === 0) return;
  // The island's UV vertices, numbered from 0.
  const local = new Map<number, number>();
  for (const t of tris) for (let k = 0; k < 3; k++) if (!local.has(m.corner[3 * t + k])) local.set(m.corner[3 * t + k], local.size);
  const n = local.size;
  const global = new Int32Array(n);
  for (const [g, l] of local) global[l] = g;
  const at = (t: number, k: number): number => local.get(m.corner[3 * t + k])!;
  // Each triangle by itself, in its own plane, and the cotangent weight of each of its edges (edge k is from corner k to k + 1).
  const frames = tris.map((t) => flatTriangle(m.positions, m.tris[3 * t], m.tris[3 * t + 1], m.tris[3 * t + 2]));
  const weights = frames.map((f) => {
    if (!f) return [0, 0, 0];
    const [x0, y0, x1, y1, x2, y2] = f;
    const cot = (ax: number, ay: number, bx: number, by: number, cx: number, cy: number) => {
      const ux = bx - ax;
      const uy = by - ay;
      const vx = cx - ax;
      const vy = cy - ay;
      const cross = Math.abs(ux * vy - uy * vx);
      return cross > 1e-12 ? (ux * vx + uy * vy) / cross : 0;
    };
    // The weight of an edge is half the cotangent of the angle opposite it, kept above a small floor (an obtuse angle
    // would pull the other way).
    return [Math.max(0.5 * cot(x2, y2, x0, y0, x1, y1), 1e-3), Math.max(0.5 * cot(x0, y0, x1, y1, x2, y2), 1e-3), Math.max(0.5 * cot(x1, y1, x2, y2, x0, y0), 1e-3)];
  });
  // The system's edges: the weights of the triangles that share an edge add.
  const edgeAt = new Map<number, number>();
  const ea: number[] = [];
  const eb: number[] = [];
  const ew: number[] = [];
  const edgeOf = new Int32Array(tris.length * 3);
  tris.forEach((_, i) => {
    if (!frames[i]) return;
    for (let k = 0; k < 3; k++) {
      const a = at(tris[i], k);
      const b = at(tris[i], (k + 1) % 3);
      const key = a < b ? a * 4294967296 + b : b * 4294967296 + a;
      let e = edgeAt.get(key);
      if (e === undefined) {
        e = ea.length;
        edgeAt.set(key, e);
        ea.push(a);
        eb.push(b);
        ew.push(0);
      }
      ew[e] += weights[i][k];
      edgeOf[3 * i + k] = e;
    }
  });
  // Pinned vertices stay; with none, one vertex holds the island in place (the energy does not see where it is).
  const fixed = new Uint8Array(n);
  for (let l = 0; l < n; l++) if (m.pinned[global[l]]) fixed[l] = 1;
  const anyPin = fixed.some((x) => x === 1);
  if (!anyPin) fixed[0] = 1;
  const u = new Float64Array(2 * n);
  for (let l = 0; l < n; l++) {
    u[2 * l] = m.uv[2 * global[l]];
    u[2 * l + 1] = m.uv[2 * global[l] + 1];
  }
  const area0 = uvArea(m, tris);
  const before = uvBounds(m, isl, island);
  const diag = new Float64Array(n);
  for (let e = 0; e < ea.length; e++) {
    diag[ea[e]] += ew[e];
    diag[eb[e]] += ew[e];
  }
  /** y = L x over the free vertices (the fixed ones read 0 and give 0). */
  const apply = (x: Float64Array, y: Float64Array): void => {
    y.fill(0);
    for (let e = 0; e < ea.length; e++) {
      const a = ea[e];
      const b = eb[e];
      const w = ew[e];
      for (let c = 0; c < 2; c++) {
        const d = w * (x[2 * a + c] - x[2 * b + c]);
        y[2 * a + c] += d;
        y[2 * b + c] -= d;
      }
    }
    for (let l = 0; l < n; l++) if (fixed[l]) y[2 * l] = y[2 * l + 1] = 0;
  };
  const rot = new Float64Array(tris.length * 2);
  const rhs = new Float64Array(2 * n);
  const r = new Float64Array(2 * n);
  const p = new Float64Array(2 * n);
  const q = new Float64Array(2 * n);
  const z = new Float64Array(2 * n);
  const lu = new Float64Array(2 * n);
  for (let round = 0; round < rounds; round++) {
    // Local step: the rotation that best takes each triangle's own shape to its UVs.
    rhs.fill(0);
    for (let i = 0; i < tris.length; i++) {
      const f = frames[i];
      if (!f) {
        rot[2 * i] = 1;
        rot[2 * i + 1] = 0;
        continue;
      }
      let s00 = 0;
      let s01 = 0;
      let s10 = 0;
      let s11 = 0;
      for (let k = 0; k < 3; k++) {
        const k2 = (k + 1) % 3;
        const a = at(tris[i], k);
        const b = at(tris[i], k2);
        const w = weights[i][k];
        const du = u[2 * a] - u[2 * b];
        const dv = u[2 * a + 1] - u[2 * b + 1];
        const dx = f[2 * k] - f[2 * k2];
        const dy = f[2 * k + 1] - f[2 * k2 + 1];
        s00 += w * du * dx;
        s01 += w * du * dy;
        s10 += w * dv * dx;
        s11 += w * dv * dy;
      }
      const theta = Math.atan2(s10 - s01, s00 + s11);
      const c = Math.cos(theta);
      const s = Math.sin(theta);
      rot[2 * i] = c;
      rot[2 * i + 1] = s;
      // The right-hand side of the global step: each edge asks u_a - u_b to be R (x_a - x_b).
      for (let k = 0; k < 3; k++) {
        const k2 = (k + 1) % 3;
        const a = at(tris[i], k);
        const b = at(tris[i], k2);
        const w = weights[i][k];
        const dx = f[2 * k] - f[2 * k2];
        const dy = f[2 * k + 1] - f[2 * k2 + 1];
        const rx = c * dx - s * dy;
        const ry = s * dx + c * dy;
        rhs[2 * a] += w * rx;
        rhs[2 * a + 1] += w * ry;
        rhs[2 * b] -= w * rx;
        rhs[2 * b + 1] -= w * ry;
      }
    }
    // Global step: L u = rhs with the fixed vertices where they are, by conjugate gradients (Jacobi preconditioned).
    // The residual's terms from the fixed vertices go in through L u of the start.
    apply(u, lu);
    // `apply` zeroes the fixed rows; the free rows of L u hold the fixed vertices' pull, and they are the same in the solve.
    for (let l = 0; l < n; l++) {
      for (let c = 0; c < 2; c++) r[2 * l + c] = fixed[l] ? 0 : rhs[2 * l + c] - lu[2 * l + c];
    }
    // Solve L_ff d = r for the correction d of the free vertices, from d = 0.
    const du = new Float64Array(2 * n);
    for (let l = 0; l < n; l++) for (let c = 0; c < 2; c++) z[2 * l + c] = fixed[l] || diag[l] <= 0 ? 0 : r[2 * l + c] / diag[l];
    p.set(z);
    let rz = 0;
    for (let i = 0; i < 2 * n; i++) rz += r[i] * z[i];
    const rz0 = rz;
    for (let it = 0; it < Math.min(400, 4 * n) && rz > 1e-18 * Math.max(rz0, 1e-30); it++) {
      apply(p, q);
      let pq = 0;
      for (let i = 0; i < 2 * n; i++) pq += p[i] * q[i];
      if (!(pq > 0)) break;
      const alpha = rz / pq;
      for (let i = 0; i < 2 * n; i++) {
        du[i] += alpha * p[i];
        r[i] -= alpha * q[i];
      }
      for (let l = 0; l < n; l++) for (let c = 0; c < 2; c++) z[2 * l + c] = fixed[l] || diag[l] <= 0 ? 0 : r[2 * l + c] / diag[l];
      let rzNew = 0;
      for (let i = 0; i < 2 * n; i++) rzNew += r[i] * z[i];
      const beta = rzNew / rz;
      rz = rzNew;
      for (let i = 0; i < 2 * n; i++) p[i] = z[i] + beta * p[i];
    }
    for (let i = 0; i < 2 * n; i++) u[i] += du[i];
  }
  for (let l = 0; l < n; l++) {
    out.uv[2 * global[l]] = u[2 * l];
    out.uv[2 * global[l] + 1] = u[2 * l + 1];
  }
  // Back to the place and the area it had, unless a pin holds it.
  if (anyPin) return;
  const area1 = uvArea(out, tris);
  const k = area1 > 1e-18 && area0 > 1e-18 ? Math.sqrt(area0 / area1) : 1;
  const after = uvBounds(out, isl, island);
  const cx1 = (after.u0 + after.u1) / 2;
  const cy1 = (after.v0 + after.v1) / 2;
  const cx0 = (before.u0 + before.u1) / 2;
  const cy0 = (before.v0 + before.v1) / 2;
  for (const g of global) {
    out.uv[2 * g] = cx0 + (out.uv[2 * g] - cx1) * k;
    out.uv[2 * g + 1] = cy0 + (out.uv[2 * g + 1] - cy1) * k;
  }
}

function uvArea(m: UvMesh, tris: readonly number[]): number {
  let a = 0;
  for (const t of tris) {
    const c0 = m.corner[3 * t];
    const c1 = m.corner[3 * t + 1];
    const c2 = m.corner[3 * t + 2];
    a += Math.abs((m.uv[2 * c1] - m.uv[2 * c0]) * (m.uv[2 * c2 + 1] - m.uv[2 * c0 + 1]) - (m.uv[2 * c2] - m.uv[2 * c0]) * (m.uv[2 * c1 + 1] - m.uv[2 * c0 + 1])) / 2;
  }
  return a;
}

// --- Pack --------------------------------------------------------------------------------------------------------

export interface PackOptions {
  /** Gap between islands and to the border, as a fraction of the square. */
  margin?: number;
  /** Turn an island a quarter turn when that makes it fit better (taller than wide). */
  rotate?: boolean;
}

/**
 * Packs every island into the unit square: all scaled by one factor (so the texel density stays even from island to island),
 * laid in shelves, none overlapping, the whole inside `margin` of the border. Relative shape and size of the islands are kept.
 */
export function packIslands(m: UvMesh, opts: PackOptions = {}): UvMesh {
  const margin = Math.max(0, opts.margin ?? 0.005);
  const isl = islandsOf(m);
  if (isl.count === 0) return m;
  const boxes: { id: number; w: number; h: number; turn: boolean; b: ReturnType<typeof uvBounds> }[] = [];
  for (let i = 0; i < isl.count; i++) {
    const b = uvBounds(m, isl, i);
    let w = b.u1 - b.u0;
    let h = b.v1 - b.v0;
    let turn = false;
    if (opts.rotate && h > w) {
      [w, h] = [h, w];
      turn = true;
    }
    boxes.push({ id: i, w: Math.max(w, 1e-9), h: Math.max(h, 1e-9), turn, b });
  }
  const order = [...boxes].sort((a, b) => b.h - a.h || a.id - b.id);
  const inner = 1 - 2 * margin;
  const layout = (s: number): { x: number; y: number }[] | null => {
    const at: { x: number; y: number }[] = new Array(boxes.length);
    let x = 0;
    let y = 0;
    let row = 0;
    for (const bx of order) {
      const w = bx.w * s;
      const h = bx.h * s;
      if (w > inner + 1e-12) return null;
      if (x > 0 && x + w > inner + 1e-12) {
        x = 0;
        y += row + margin;
        row = 0;
      }
      if (y + h > inner + 1e-12) return null;
      at[bx.id] = { x, y };
      x += w + margin;
      row = Math.max(row, h);
    }
    return at;
  };
  let lo = 0;
  let hi = 1;
  // Grow the bound until it no longer fits, then bisect.
  for (let i = 0; i < 60 && layout(hi); i++) hi *= 2;
  for (let i = 0; i < 40; i++) {
    const mid = (lo + hi) / 2;
    if (layout(mid)) lo = mid;
    else hi = mid;
  }
  const s = lo > 0 ? lo : 1e-6;
  const at = layout(s) ?? boxes.map(() => ({ x: 0, y: 0 }));
  const out = cloneMesh(m);
  const placed = new Uint8Array(uvVertexCount(m));
  for (let t = 0; t < triCount(m); t++) {
    const bx = boxes[isl.of[t]];
    for (let k = 0; k < 3; k++) {
      const c = m.corner[3 * t + k];
      if (placed[c]) continue;
      placed[c] = 1;
      let x = m.uv[2 * c] - bx.b.u0;
      let y = m.uv[2 * c + 1] - bx.b.v0;
      if (bx.turn) {
        // A quarter turn counter-clockwise: (x, y) -> (height - y, x).
        [x, y] = [bx.b.v1 - bx.b.v0 - y, x];
      }
      out.uv[2 * c] = margin + at[bx.id].x + x * s;
      out.uv[2 * c + 1] = margin + at[bx.id].y + y * s;
    }
  }
  return out;
}

/** Whether any two islands' bounds overlap (what `packIslands` guarantees they do not). */
export function islandsOverlap(m: UvMesh, tolerance = 1e-9): boolean {
  const isl = islandsOf(m);
  const b = Array.from({ length: isl.count }, (_, i) => uvBounds(m, isl, i));
  for (let i = 0; i < b.length; i++) {
    for (let j = i + 1; j < b.length; j++) {
      if (b[i].u0 < b[j].u1 - tolerance && b[j].u0 < b[i].u1 - tolerance && b[i].v0 < b[j].v1 - tolerance && b[j].v0 < b[i].v1 - tolerance) return true;
    }
  }
  return false;
}

/** Whether every UV lies in the unit square. */
export function insideUnitSquare(m: UvMesh, eps = 1e-6): boolean {
  for (let i = 0; i < m.uv.length; i++) if (!(m.uv[i] >= -eps && m.uv[i] <= 1 + eps)) return false;
  return true;
}

// --- The layout as a picture -------------------------------------------------------------------------------------

/** The stretch heatmap's colour for a stretch value: grey-blue at 0 through yellow to red at 1 and over. */
export function heatColour(stretch: number): [number, number, number] {
  const x = Math.max(0, Math.min(1, stretch));
  const stops: [number, number, number][] = [
    [64, 96, 160],
    [80, 180, 120],
    [235, 210, 70],
    [215, 50, 40],
  ];
  const f = x * (stops.length - 1);
  const i = Math.min(stops.length - 2, Math.floor(f));
  const t = f - i;
  return [0, 1, 2].map((c) => Math.round(stops[i][c] + (stops[i + 1][c] - stops[i][c]) * t)) as [number, number, number];
}

export interface LayoutPictureOptions {
  /** Side of the square picture, pixels. */
  size: number;
  /** Fill the triangles with the stretch heatmap. */
  heatmap?: boolean;
  /** Fill the triangles with a checker, 8 squares across the unit square (the checker of the editor). */
  checker?: boolean;
}

/** An 8-bit RGBA picture of the layout (rows from the top, v up): white page, grey fills, black wire. */
export function layoutPixels(m: UvMesh, opts: LayoutPictureOptions): Uint8Array {
  const n = Math.max(8, Math.round(opts.size));
  const px = new Uint8Array(n * n * 4).fill(255);
  const stretch = opts.heatmap ? stretchOf(m).perTri : null;
  const T = triCount(m);
  const at = (c: number): [number, number] => [m.uv[2 * c] * n, (1 - m.uv[2 * c + 1]) * n];
  // Fills.
  for (let t = 0; t < T; t++) {
    const [ax, ay] = at(m.corner[3 * t]);
    const [bx, by] = at(m.corner[3 * t + 1]);
    const [cx, cy] = at(m.corner[3 * t + 2]);
    const det = (bx - ax) * (cy - ay) - (cx - ax) * (by - ay);
    if (Math.abs(det) < 1e-12) continue;
    const x0 = Math.max(0, Math.floor(Math.min(ax, bx, cx)));
    const x1 = Math.min(n - 1, Math.ceil(Math.max(ax, bx, cx)));
    const y0 = Math.max(0, Math.floor(Math.min(ay, by, cy)));
    const y1 = Math.min(n - 1, Math.ceil(Math.max(ay, by, cy)));
    const heat = stretch ? heatColour(stretch[t]) : null;
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const qx = x + 0.5 - ax;
        const qy = y + 0.5 - ay;
        const l1 = (qx * (cy - ay) - (cx - ax) * qy) / det;
        const l2 = ((bx - ax) * qy - qx * (by - ay)) / det;
        if (l1 < 0 || l2 < 0 || l1 + l2 > 1) continue;
        const i = (y * n + x) * 4;
        let c: [number, number, number] = heat ?? [214, 214, 214];
        if (opts.checker) {
          const odd = (Math.floor(((x + 0.5) / n) * 8) + Math.floor(((y + 0.5) / n) * 8)) & 1;
          const k = odd ? 0.78 : 1;
          c = c.map((v) => Math.round(v * k)) as [number, number, number];
        }
        px[i] = c[0];
        px[i + 1] = c[1];
        px[i + 2] = c[2];
      }
    }
  }
  // The wire and the frame.
  const line = (x0: number, y0: number, x1: number, y1: number) => {
    const steps = Math.ceil(Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0)));
    for (let s = 0; s <= steps; s++) {
      const f = steps === 0 ? 0 : s / steps;
      const x = Math.floor(x0 + (x1 - x0) * f);
      const y = Math.floor(y0 + (y1 - y0) * f);
      if (x < 0 || y < 0 || x >= n || y >= n) continue;
      const i = (y * n + x) * 4;
      px[i] = px[i + 1] = px[i + 2] = 20;
    }
  };
  for (let t = 0; t < T; t++) {
    for (let k = 0; k < 3; k++) {
      const [ax, ay] = at(m.corner[3 * t + k]);
      const [bx, by] = at(m.corner[3 * t + ((k + 1) % 3)]);
      line(ax, ay, bx, by);
    }
  }
  line(0, 0, n - 1, 0);
  line(n - 1, 0, n - 1, n - 1);
  line(n - 1, n - 1, 0, n - 1);
  line(0, n - 1, 0, 0);
  return px;
}

/** The layout as a PNG file. */
export function layoutPng(m: UvMesh, opts: LayoutPictureOptions): Uint8Array {
  const n = Math.max(8, Math.round(opts.size));
  return encodePngStored(n, n, layoutPixels(m, opts));
}

/** The layout as an SVG document: the unit square, v up, one path of the wire of every island, with the frame. */
export function layoutSvg(m: UvMesh, opts: { size?: number; title?: string } = {}): string {
  const size = Math.max(16, Math.round(opts.size ?? 1024));
  const f = (x: number): string => String(Math.round(x * 1e5) / 1e5);
  const isl = islandsOf(m);
  const paths: string[] = [];
  for (let i = 0; i < isl.count; i++) {
    const d: string[] = [];
    for (let t = 0; t < triCount(m); t++) {
      if (isl.of[t] !== i) continue;
      const pts = [0, 1, 2].map((k) => `${f(m.uv[2 * m.corner[3 * t + k]])} ${f(1 - m.uv[2 * m.corner[3 * t + k] + 1])}`);
      d.push(`M${pts[0]}L${pts[1]}L${pts[2]}Z`);
    }
    paths.push(`  <path id="island-${i + 1}" d="${d.join('')}" fill="none" stroke="#000" stroke-width="0.0008" stroke-linejoin="round"/>`);
  }
  const title = opts.title ? `  <title>${opts.title.replace(/[<>&"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' })[c]!)}</title>\n` : '';
  return `<?xml version="1.0" encoding="UTF-8"?>\n<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 1 1">\n${title}  <rect x="0" y="0" width="1" height="1" fill="#fff" stroke="#888" stroke-width="0.002"/>\n${paths.join('\n')}\n</svg>\n`;
}

// --- Unwrapped mesh to the part --------------------------------------------------------------------------------

export type UvAction =
  /** Puts a registered mesh (the same triangles with another UV set) on a part. One undo step. */
  | ({ type: 'uv/setMesh'; part: NodeId; mesh: MeshId } & ActionBase);

/** The id of a mesh made by editing a set of `base`: the same edit is the same id (and so one registered mesh). */
export function uvMeshId(base: MeshId, set: 0 | 1, uv: Float32Array, corner: Int32Array): MeshId {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < uv.length; i++) {
    const bits = Math.round(uv[i] * 1e6) | 0;
    h1 = Math.imul(h1 ^ bits, 0x01000193);
    h2 = Math.imul(h2 + bits, 0x85ebca6b) ^ (h2 >>> 13);
  }
  for (let i = 0; i < corner.length; i++) h1 = Math.imul(h1 ^ corner[i], 0x01000193);
  const stem = base.replace(/~uv[01]-[0-9a-z]+$/, '');
  return `${stem}~uv${set}-${(h1 >>> 0).toString(36)}${(h2 >>> 0).toString(36)}`;
}

/**
 * Registers the part's mesh with the editor's UV set and returns the action that puts it on the part, or null when the
 * mesh is not there. The registry keeps the old mesh, so the step is undone and redone as any other.
 */
export function uvEditAction(mesh: MeshId, edited: UvMesh, set: 0 | 1, part: NodeId, label?: ActionBase['label']): Extract<UvAction, { type: 'uv/setMesh' }> | null {
  const data = getMesh(mesh);
  if (!data) return null;
  const id = uvMeshId(mesh, set, edited.uv, edited.corner);
  if (!hasMesh(id)) registerMesh(id, meshWithUvs(data, edited, set));
  return { type: 'uv/setMesh', part, mesh: id, ...(label ? { label } : {}) };
}

export function reduceUv(state: ProjectState, action: UvAction): ProjectState {
  switch (action.type) {
    case 'uv/setMesh': {
      const node = state.scene.nodes[action.part];
      const data = getMesh(action.mesh);
      if (!node || node.kind !== 'PART' || !node.mesh || !data || node.mesh.id === action.mesh) return state;
      if (data.indices.length !== getMesh(node.mesh.id)?.indices.length) return state;
      const next = { ...node, mesh: meshRef(action.mesh, data) };
      return { ...state, scene: { ...state.scene, nodes: { ...state.scene.nodes, [action.part]: next } } };
    }
    default:
      return state;
  }
}
