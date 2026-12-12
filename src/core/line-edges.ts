// Feature edges of a mesh (phase Y6, line drawing). Pure: a triangle mesh in world space goes in, the edges a technical
// drawing draws come out. Per part, an edge is one of:
//
//   - a CAD face border: the triangles on its two sides belong to different CAD faces (`faceIds`, the runs of
//     `SceneNode.faceRanges` that M1 selects by; none for a mesh that has no CAD faces);
//   - a crease: the dihedral angle between its two triangles, kept as a number (`angle`, degrees) so the threshold is
//     a style the person changes without extracting again;
//   - an open border: an edge with one triangle (a hole, or the rim of a sheet);
//   - a candidate for a silhouette: any other edge whose two triangles are not coplanar. Whether it is one depends on
//     the view (the triangles face the eye on one side and away on the other), so `silhouetteOf` answers it per view.
//
// The topology is welded by position (`weldIds`, the tolerance M1 uses): the tessellators of STEP, OBJ and STL
// duplicate vertices along seams and the triangles on both sides touch without sharing an index. A seam of split
// vertices is the same edge for this module, and is never a crease for being split. An edge with more than two
// triangles (non-manifold) counts as a crease.

import { weldIds } from './meshes';

/** The mesh of a part in world space, millimetres. */
export interface LineMesh {
  /** xyz per vertex. */
  positions: ArrayLike<number>;
  /** Three vertex indices per triangle. */
  indices: ArrayLike<number>;
  /** The CAD face of each triangle (one per triangle), when the part has CAD faces. */
  faceIds?: ArrayLike<number>;
  /** What identifies this exact mesh in world space (part, matrix, CAD faces): equal keys keep the extracted edges between calls. */
  key?: string;
}

/** Bits of `FeatureEdges.kind`. */
export const EDGE_FACE = 1;
export const EDGE_BORDER = 2;
export const EDGE_NONMANIFOLD = 4;

/** Below this angle (degrees) two triangles are coplanar and the edge between them is not a candidate for anything. */
export const COPLANAR_DEG = 0.06;
/** Positions closer than this fraction of the mesh's diagonal are the same vertex (M1's value). */
export const EDGE_WELD = 1e-5;

/** The edges of one mesh, as parallel arrays. */
export interface FeatureEdges {
  count: number;
  /** End points, xyz per edge. */
  a: Float32Array;
  b: Float32Array;
  /** `EDGE_*` bits. */
  kind: Uint8Array;
  /** Dihedral angle between the two triangles, degrees (0 flat .. 180 folded back); 180 for a border or a non-manifold edge. */
  angle: Float32Array;
  /** Unit normals of the two triangles on each side (zero for the missing second one of a border). */
  n0: Float32Array;
  n1: Float32Array;
  /** The triangles on the two sides (indices into the mesh; -1 for the missing second of a border). */
  tri0: Int32Array;
  tri1: Int32Array;
}

const DEG = 180 / Math.PI;

/** Extracts the feature edges and the silhouette candidates of a mesh. */
export function extractEdges(mesh: LineMesh): FeatureEdges {
  const P = mesh.positions;
  const I = mesh.indices;
  const T = Math.floor(I.length / 3);
  const V = Math.floor(P.length / 3);
  // The size of the mesh sets the weld tolerance.
  const lo = [Infinity, Infinity, Infinity];
  const hi = [-Infinity, -Infinity, -Infinity];
  for (let v = 0; v < V; v++) {
    for (let k = 0; k < 3; k++) {
      const x = P[3 * v + k];
      if (x < lo[k]) lo[k] = x;
      if (x > hi[k]) hi[k] = x;
    }
  }
  const diagonal = V > 0 ? Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) : 0;
  const weld = weldIds(P, Math.max(diagonal * EDGE_WELD, 1e-12));
  const w = weld.ids;
  // A vertex index of each welded vertex, for its position.
  const rep = new Int32Array(weld.count).fill(-1);
  for (let v = 0; v < V; v++) if (rep[w[v]] < 0) rep[w[v]] = v;

  // Normal of each triangle (valid unless it is a sliver).
  const normals = new Float64Array(3 * T);
  const valid = new Uint8Array(T);
  for (let t = 0; t < T; t++) {
    const i0 = I[3 * t];
    const i1 = I[3 * t + 1];
    const i2 = I[3 * t + 2];
    if (w[i0] === w[i1] || w[i1] === w[i2] || w[i0] === w[i2]) continue;
    const ux = P[3 * i1] - P[3 * i0];
    const uy = P[3 * i1 + 1] - P[3 * i0 + 1];
    const uz = P[3 * i1 + 2] - P[3 * i0 + 2];
    const vx = P[3 * i2] - P[3 * i0];
    const vy = P[3 * i2 + 1] - P[3 * i0 + 1];
    const vz = P[3 * i2 + 2] - P[3 * i0 + 2];
    const nx = uy * vz - uz * vy;
    const ny = uz * vx - ux * vz;
    const nz = ux * vy - uy * vx;
    const len = Math.hypot(nx, ny, nz);
    if (!(len > 1e-18)) continue;
    normals[3 * t] = nx / len;
    normals[3 * t + 1] = ny / len;
    normals[3 * t + 2] = nz / len;
    valid[t] = 1;
  }

  // Edges by welded end points; the first two triangles of each, and how many there are.
  const count = weld.count;
  const edgeOf = new Map<number, number>();
  const ea: number[] = [];
  const eb: number[] = [];
  const first: number[] = [];
  const second: number[] = [];
  const total: number[] = [];
  for (let t = 0; t < T; t++) {
    if (!valid[t]) continue;
    for (let s = 0; s < 3; s++) {
      const va = w[I[3 * t + s]];
      const vb = w[I[3 * t + ((s + 1) % 3)]];
      const lowId = va < vb ? va : vb;
      const highId = va < vb ? vb : va;
      const key = lowId * count + highId;
      const found = edgeOf.get(key);
      if (found === undefined) {
        edgeOf.set(key, ea.length);
        ea.push(lowId);
        eb.push(highId);
        first.push(t);
        second.push(-1);
        total.push(1);
      } else {
        if (total[found] === 1) second[found] = t;
        total[found]++;
      }
    }
  }

  const faces = mesh.faceIds;
  const keep: number[] = [];
  const kind: number[] = [];
  const angle: number[] = [];
  for (let e = 0; e < ea.length; e++) {
    let k = 0;
    let ang = 180;
    if (total[e] === 1) k |= EDGE_BORDER;
    else if (total[e] > 2) k |= EDGE_NONMANIFOLD;
    else {
      const t0 = first[e];
      const t1 = second[e];
      const d = normals[3 * t0] * normals[3 * t1] + normals[3 * t0 + 1] * normals[3 * t1 + 1] + normals[3 * t0 + 2] * normals[3 * t1 + 2];
      ang = Math.acos(Math.max(-1, Math.min(1, d))) * DEG;
      if (faces && faces[t0] !== faces[t1]) k |= EDGE_FACE;
    }
    if (k === 0 && ang < COPLANAR_DEG) continue;
    keep.push(e);
    kind.push(k);
    angle.push(ang);
  }

  const n = keep.length;
  const out: FeatureEdges = {
    count: n,
    a: new Float32Array(3 * n),
    b: new Float32Array(3 * n),
    kind: Uint8Array.from(kind),
    angle: Float32Array.from(angle),
    n0: new Float32Array(3 * n),
    n1: new Float32Array(3 * n),
    tri0: new Int32Array(n),
    tri1: new Int32Array(n),
  };
  for (let j = 0; j < n; j++) {
    const e = keep[j];
    out.tri0[j] = first[e];
    out.tri1[j] = second[e];
    const pa = 3 * rep[ea[e]];
    const pb = 3 * rep[eb[e]];
    for (let c = 0; c < 3; c++) {
      out.a[3 * j + c] = P[pa + c];
      out.b[3 * j + c] = P[pb + c];
      out.n0[3 * j + c] = normals[3 * first[e] + c];
      if (second[e] >= 0) out.n1[3 * j + c] = normals[3 * second[e] + c];
    }
  }
  return out;
}

/**
 * Whether an edge is a silhouette seen from the eye: the two triangles on its sides face opposite ways (one towards the
 * eye, one away). `view` is the vector from the edge to the eye (the same for every edge in an orthographic view).
 * Borders and non-manifold edges are never silhouettes: they are drawn for what they are.
 */
export function silhouetteOf(edges: FeatureEdges, e: number, view: readonly [number, number, number]): boolean {
  if (edges.kind[e] & (EDGE_BORDER | EDGE_NONMANIFOLD)) return false;
  const s0 = edges.n0[3 * e] * view[0] + edges.n0[3 * e + 1] * view[1] + edges.n0[3 * e + 2] * view[2];
  const s1 = edges.n1[3 * e] * view[0] + edges.n1[3 * e + 1] * view[1] + edges.n1[3 * e + 2] * view[2];
  return s0 * s1 < 0;
}
