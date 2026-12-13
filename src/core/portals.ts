// The portals of a scene (phase K2, INTERIORS.md §3.3): the rectangles the sun, the sky and the environment come into an
// interior by. A parametric room (core/room.ts) knows its openings; for a room that was made elsewhere there is a
// heuristic: any pane of glass or transparent material that is a flat quadrilateral on the envelope of the scene is
// treated as a window. A drinking glass is not flat and is not one. The user never sees the word "portal".
//
// This only finds them and measures them (world space, millimetres); an engine that samples them is K4's. io/rsb.ts
// writes them as the optional `PORT` section, only for a scene with a room or in the Interior type, so every other
// project keeps its bytes.

import { cross, dot, length, normalize, sub, transformDirection, transformPoint, type Mat4, type Vec3 } from './math';
import { getMesh } from './meshes';
import { roomPortals, type Portal } from './room';
import { allParts, effectiveVisible, type NodeId } from './scene';
import type { ProjectState } from './store';

export type { Portal };

/** A pane lies this close to the extreme of the scene (in mm, or this fraction of its size) to be on its envelope. */
const ENVELOPE_MM = 20;
const ENVELOPE_FRACTION = 0.01;
/** Flat to this much: the dot product of two normals of the pane. */
const FLAT = 0.999;
/** A pane smaller than this on a side is a trinket, not a window. */
const MIN_SIDE_MM = 100;

/** A material that lets light through: glass, or a simple one that is mostly transmissive or transparent. */
export function letsLightThrough(state: Pick<ProjectState, 'materials'>, id: string | null | undefined): boolean {
  const m = id ? state.materials[id] : undefined;
  if (!m) return false;
  return m.family === 'GLASS' || Number(m.params.transmission ?? 0) >= 0.5 || Number(m.params.opacity ?? 1) <= 0.5;
}

const moved = (m: Mat4, p: readonly number[]): Vec3 => transformPoint(m, p);

/**
 * The quadrilateral a mesh is, if it is one: every triangle on one plane, together exactly a parallelogram (twice over for
 * a double-sided pane), at least `MIN_SIDE_MM` on each side. In world space.
 */
export function flatQuad(positions: ArrayLike<number>, indices: ArrayLike<number>, world: Mat4): { corner: Vec3; u: Vec3; v: Vec3 } | null {
  const T = Math.floor(indices.length / 3);
  if (T === 0 || T > 64) return null;
  const P = (i: number): Vec3 => moved(world, [positions[3 * i], positions[3 * i + 1], positions[3 * i + 2]]);
  let n0: Vec3 | null = null;
  let area = 0;
  const pts: Vec3[] = [];
  for (let t = 0; t < T; t++) {
    const a = P(indices[3 * t]);
    const b = P(indices[3 * t + 1]);
    const c = P(indices[3 * t + 2]);
    const cr = cross(sub(b, a), sub(c, a));
    const len = length(cr);
    if (len < 1e-9) continue;
    const n = normalize(cr);
    if (!n0) n0 = n;
    else if (Math.abs(dot(n, n0)) < FLAT) return null;
    area += len / 2;
    pts.push(a, b, c);
  }
  if (!n0) return null;
  // The plane, and two axes in it.
  const origin = pts[0];
  const ax = normalize(sub(pts.find((p) => length(sub(p, origin)) > 1e-6) ?? origin, origin));
  const ay = cross(n0, ax);
  for (const p of pts) if (Math.abs(dot(sub(p, origin), n0)) > 1e-3 * Math.max(1, length(sub(p, origin)))) return null;
  // The convex hull in the plane (Andrew's monotone chain) over the distinct points.
  const key = (p: [number, number]) => `${p[0].toFixed(3)},${p[1].toFixed(3)}`;
  const seen = new Map<string, [number, number]>();
  for (const p of pts) {
    const d = sub(p, origin);
    const q: [number, number] = [dot(d, ax), dot(d, ay)];
    seen.set(key(q), q);
  }
  const sorted = [...seen.values()].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const turn = (o: [number, number], a: [number, number], b: [number, number]) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const hull: [number, number][] = [];
  for (const pass of [sorted, [...sorted].reverse()]) {
    const start = hull.length;
    for (const p of pass) {
      while (hull.length >= start + 2 && turn(hull[hull.length - 2], hull[hull.length - 1], p) <= 1e-6) hull.pop();
      hull.push(p);
    }
    hull.pop();
  }
  if (hull.length !== 4) return null;
  const hullArea = Math.abs(turn(hull[0], hull[1], hull[2])) / 2 + Math.abs(turn(hull[0], hull[2], hull[3])) / 2;
  // The triangles fill the quadrilateral once, or twice for a pane drawn on both sides.
  const ratio = area / hullArea;
  if (!(Math.abs(ratio - 1) < 1e-3 || Math.abs(ratio - 2) < 1e-3)) return null;
  // A parallelogram: the diagonals share a midpoint.
  const [p0, p1, p2, p3] = hull;
  if (Math.hypot(p0[0] + p2[0] - p1[0] - p3[0], p0[1] + p2[1] - p1[1] - p3[1]) > 1e-3 * Math.max(1, Math.sqrt(hullArea))) return null;
  const at = (q: [number, number]): Vec3 => [origin[0] + ax[0] * q[0] + ay[0] * q[1], origin[1] + ax[1] * q[0] + ay[1] * q[1], origin[2] + ax[2] * q[0] + ay[2] * q[1]];
  const corner = at(p0);
  const u = sub(at(p1), corner);
  const v = sub(at(p3), corner);
  if (Math.min(length(u), length(v)) < MIN_SIDE_MM) return null;
  return { corner, u, v };
}

/**
 * The panes of glass of rooms made elsewhere that are windows: a visible part with a material that lets light through,
 * that is a flat quadrilateral, lying on the envelope of everything else (nothing of the scene beyond its plane, on the
 * side it faces away from the room). The portal faces the room: towards the middle of the rest of the scene.
 */
export function glassPortals(state: ProjectState, world: (id: NodeId) => Mat4): Portal[] {
  const parts = allParts(state).filter((id) => effectiveVisible(state, id) && !state.scene.nodes[id].roomPart);
  const panes = new Map<NodeId, { corner: Vec3; u: Vec3; v: Vec3 }>();
  for (const id of parts) {
    const node = state.scene.nodes[id];
    const data = node.mesh ? getMesh(node.mesh.id) : undefined;
    if (!data || !letsLightThrough(state, node.material)) continue;
    const quad = flatQuad(data.positions, data.indices, world(id));
    if (quad) panes.set(id, quad);
  }
  if (panes.size === 0) return [];
  // The rest of the scene: its points (the corners of each part's own box, world space).
  const rest: Vec3[] = [];
  for (const id of parts) {
    if (panes.has(id)) continue;
    const node = state.scene.nodes[id];
    const b = node.mesh?.bounds;
    if (!b) continue;
    const m = world(id);
    for (let c = 0; c < 8; c++) rest.push(moved(m, [c & 1 ? b.max[0] : b.min[0], c & 2 ? b.max[1] : b.min[1], c & 4 ? b.max[2] : b.min[2]]));
  }
  if (rest.length === 0) return [];
  const centre: Vec3 = [0, 0, 0];
  for (const p of rest) for (let k = 0; k < 3; k++) centre[k] += p[k] / rest.length;
  const size = Math.max(...[0, 1, 2].map((k) => Math.max(...rest.map((p) => p[k])) - Math.min(...rest.map((p) => p[k]))));
  const tol = Math.max(ENVELOPE_MM, ENVELOPE_FRACTION * size);
  const out: Portal[] = [];
  for (const [id, q] of panes) {
    let n = normalize(cross(q.u, q.v));
    let { u, v } = q;
    // Facing the room.
    if (dot(n, sub(centre, q.corner)) < 0) {
      [u, v] = [v, u];
      n = normalize(cross(u, v));
    }
    // On the envelope: nothing else lies out beyond the pane.
    if (rest.some((p) => dot(n, sub(p, q.corner)) < -tol)) continue;
    // And something of the room does lie inside it: a pane away from everything is not a wall's.
    if (!rest.some((p) => dot(n, sub(p, q.corner)) > tol)) continue;
    out.push({ id: `glass:${id}`, corner: q.corner, u, v, normal: n, area: length(cross(u, v)) });
  }
  return out;
}

/** A room's portals in world space. */
function placed(p: Portal, m: Mat4, id: string): Portal {
  const u = transformDirection(m, p.u);
  const v = transformDirection(m, p.v);
  return { id, corner: moved(m, p.corner), u, v, normal: normalize(cross(u, v)), area: length(cross(u, v)) };
}

/**
 * Every portal of the scene, in world space: the openings of its visible rooms that let light in, and (in the Interior
 * type) the panes of glass of imported rooms.
 */
export function scenePortals(state: ProjectState, world: (id: NodeId) => Mat4): Portal[] {
  const out: Portal[] = [];
  for (const node of Object.values(state.scene.nodes)) {
    if (!node.room || !effectiveVisible(state, node.id)) continue;
    const m = world(node.id);
    for (const p of roomPortals(node.room)) out.push(placed(p, m, `${node.id}:${p.id}`));
  }
  if (state.scene.type === 'INTERIOR') out.push(...glassPortals(state, world));
  return out;
}
