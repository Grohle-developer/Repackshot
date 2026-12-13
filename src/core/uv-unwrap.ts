// The one automatic unwrap (phases Y4 and Y10): a part with no usable UVs is cut into charts that are nearly flat, each
// chart is laid on the plane it faces, and the charts are packed into the unit square. Two ways to choose the charts:
//
//   axis   every triangle goes to the chart of the axis its face looks along most, six charts at most: the rule of the AR
//          export's bake (core/ar-bake.ts `autoUnwrap`, which takes `chartCoords` from here), the plainest unwrap.
//   angle  a smart projection: charts grow over neighbouring triangles for as long as the triangle's normal stays within
//          `angleDeg` of the chart's average (Blender's default is 66°), and the chart is laid on the plane of that
//          average. Round things come out in a few more charts than boxes do, and with much less distortion.
//
// The editor's *Unwrap* is `unwrapData` (and so the paint mode's *Make UVs for painting*); the AR export keeps its own
// chart layout in rows for its bake, with the same planar rule. Pure: no DOM, no three. Deterministic.

import { cross, dot, normalize, type Vec3 } from './math';
import { weldIds, type MeshData } from './meshes';
import { packIslands, relaxIslands, type UvMesh } from './uv-edit';
import { tangentOf } from './textures';

export type UnwrapMode = 'angle' | 'axis';

export interface UnwrapOptions {
  mode?: UnwrapMode;
  /** `angle`: the widest a triangle may lean from its chart's average normal, degrees. */
  angleDeg?: number;
  /** Gap between charts and to the border, as a fraction of the square. */
  margin?: number;
  /** Local/global relax rounds on each chart after it is laid flat; 0 for none. */
  relax?: number;
}

export const UNWRAP_DEFAULTS = { mode: 'angle' as UnwrapMode, angleDeg: 66, margin: 0.004, relax: 0 };

/** The faces' planar chart: which two coordinates a triangle of dominant axis `axis` is laid out by. */
export function chartCoords(axis: number, sign: number, p: ArrayLike<number>, o: number): [number, number] {
  // Seen from outside, right-handed: the chart is never mirrored.
  if (axis === 0) return sign > 0 ? [p[o + 1], p[o + 2]] : [-p[o + 1], p[o + 2]];
  if (axis === 1) return sign > 0 ? [-p[o], p[o + 2]] : [p[o], p[o + 2]];
  return sign > 0 ? [p[o], p[o + 1]] : [p[o], -p[o + 1]];
}

const edgeKey = (a: number, b: number): number => (a < b ? a * 4294967296 + b : b * 4294967296 + a);

/** The chart of every triangle, how many charts, and each chart's average normal. */
export function chartsOf(positions: ArrayLike<number>, indices: ArrayLike<number>, mode: UnwrapMode, angleDeg: number): { of: Int32Array; count: number; normals: Float64Array } {
  const T = Math.floor(indices.length / 3);
  const normals = new Float64Array(3 * T);
  const area = new Float64Array(T);
  for (let t = 0; t < T; t++) {
    const a = indices[3 * t] * 3;
    const b = indices[3 * t + 1] * 3;
    const c = indices[3 * t + 2] * 3;
    const e1: Vec3 = [positions[b] - positions[a], positions[b + 1] - positions[a + 1], positions[b + 2] - positions[a + 2]];
    const e2: Vec3 = [positions[c] - positions[a], positions[c + 1] - positions[a + 1], positions[c + 2] - positions[a + 2]];
    const n = cross(e1, e2);
    const l = Math.hypot(n[0], n[1], n[2]);
    area[t] = l / 2;
    if (l > 0) normals.set([n[0] / l, n[1] / l, n[2] / l], 3 * t);
  }
  const of = new Int32Array(T).fill(-1);
  if (mode === 'axis') {
    const ids = new Map<number, number>();
    for (let t = 0; t < T; t++) {
      const n = [normals[3 * t], normals[3 * t + 1], normals[3 * t + 2]];
      const ax = Math.abs(n[0]) >= Math.abs(n[1]) && Math.abs(n[0]) >= Math.abs(n[2]) ? 0 : Math.abs(n[1]) >= Math.abs(n[2]) ? 1 : 2;
      const k = ax * 2 + (n[ax] >= 0 ? 0 : 1);
      if (!ids.has(k)) ids.set(k, ids.size);
      of[t] = ids.get(k)!;
    }
    // Each chart's direction is its axis and sign.
    const dir = new Float64Array(3 * ids.size);
    for (const [k, id] of ids) dir[3 * id + (k >> 1)] = k & 1 ? -1 : 1;
    return { of, count: ids.size, normals: dir };
  }
  // Neighbours across edges of the welded surface.
  const weld = weldIds(positions, 1e-5);
  const edge = new Map<number, number[]>();
  for (let t = 0; t < T; t++) {
    for (let k = 0; k < 3; k++) {
      const e = edgeKey(weld.ids[indices[3 * t + k]], weld.ids[indices[3 * t + ((k + 1) % 3)]]);
      (edge.get(e) ?? edge.set(e, []).get(e)!).push(t);
    }
  }
  const order = Array.from({ length: T }, (_, i) => i).sort((a, b) => area[b] - area[a] || a - b);
  const cos = Math.cos((Math.max(1, Math.min(179, angleDeg)) * Math.PI) / 180);
  const sum: number[] = [];
  let count = 0;
  for (const seed of order) {
    if (of[seed] >= 0) continue;
    const id = count++;
    const acc: Vec3 = [normals[3 * seed] * area[seed], normals[3 * seed + 1] * area[seed], normals[3 * seed + 2] * area[seed]];
    of[seed] = id;
    const queue = [seed];
    for (let q = 0; q < queue.length; q++) {
      const t = queue[q];
      for (let k = 0; k < 3; k++) {
        for (const u of edge.get(edgeKey(weld.ids[indices[3 * t + k]], weld.ids[indices[3 * t + ((k + 1) % 3)]])) ?? []) {
          if (of[u] >= 0) continue;
          const avg = normalize(acc);
          if (normals[3 * u] * avg[0] + normals[3 * u + 1] * avg[1] + normals[3 * u + 2] * avg[2] < cos) continue;
          of[u] = id;
          acc[0] += normals[3 * u] * area[u];
          acc[1] += normals[3 * u + 1] * area[u];
          acc[2] += normals[3 * u + 2] * area[u];
          queue.push(u);
        }
      }
    }
    sum.push(acc[0], acc[1], acc[2]);
  }
  const dir = new Float64Array(3 * count);
  for (let i = 0; i < count; i++) dir.set(normalize([sum[3 * i], sum[3 * i + 1], sum[3 * i + 2]]), 3 * i);
  return { of, count, normals: dir };
}

/**
 * The part's surface unwrapped: charts laid flat, then packed. The result has the welded surface's UV vertices (one per
 * chart and position), ready for `meshWithUvs`. A mesh with no triangles gives an empty layout.
 */
export function unwrapData(data: Pick<MeshData, 'positions' | 'indices'>, options: UnwrapOptions = {}): UvMesh {
  const o = { ...UNWRAP_DEFAULTS, ...options };
  const { positions, indices } = data;
  const T = Math.floor(indices.length / 3);
  const weld = weldIds(positions, 1e-5);
  const wp = new Float32Array(weld.count * 3);
  const seen = new Uint8Array(weld.count);
  for (let v = 0; v < positions.length / 3; v++) {
    const w = weld.ids[v];
    if (seen[w]) continue;
    seen[w] = 1;
    wp.set([positions[3 * v], positions[3 * v + 1], positions[3 * v + 2]], 3 * w);
  }
  const charts = chartsOf(positions, indices, o.mode, o.angleDeg);
  const tris = new Uint32Array(3 * T);
  const corner = new Int32Array(3 * T);
  const uv: number[] = [];
  const vert: number[] = [];
  const ids = new Map<number, number>();
  // The plane of every chart.
  const basis: { t1: Vec3; t2: Vec3 }[] = [];
  for (let c = 0; c < charts.count; c++) {
    const n: Vec3 = [charts.normals[3 * c], charts.normals[3 * c + 1], charts.normals[3 * c + 2]];
    const t1 = tangentOf(n);
    basis.push({ t1, t2: cross(n, t1) });
  }
  // `axis` lays a chart by the planar rule of Y4: from the axis and sign it was made for.
  const axisOf = (c: number): [number, number] => {
    const n = [charts.normals[3 * c], charts.normals[3 * c + 1], charts.normals[3 * c + 2]];
    const ax = Math.abs(n[0]) > 0.5 ? 0 : Math.abs(n[1]) > 0.5 ? 1 : 2;
    return [ax, n[ax] >= 0 ? 1 : -1];
  };
  for (let t = 0; t < T; t++) {
    const c = charts.of[t];
    for (let k = 0; k < 3; k++) {
      const i = 3 * t + k;
      const w = weld.ids[indices[i]];
      tris[i] = w;
      const key = c * 4294967296 + w;
      let id = ids.get(key);
      if (id === undefined) {
        id = vert.length;
        ids.set(key, id);
        let x: number;
        let y: number;
        if (o.mode === 'axis') {
          const [ax, sign] = axisOf(c);
          [x, y] = chartCoords(ax, sign, wp, 3 * w);
        } else {
          const p: Vec3 = [wp[3 * w], wp[3 * w + 1], wp[3 * w + 2]];
          x = dot(p, basis[c].t1);
          y = dot(p, basis[c].t2);
        }
        uv.push(x, y);
        vert.push(w);
      }
      corner[i] = id;
    }
  }
  let mesh: UvMesh = { positions: wp, tris, corner, uv: Float32Array.from(uv), vert: Int32Array.from(vert), pinned: new Uint8Array(vert.length) };
  if (o.relax > 0) mesh = relaxIslands(mesh, { iterations: o.relax });
  return packIslands(mesh, { margin: o.margin, rotate: o.mode === 'angle' });
}
