// L10: the placement tools beyond reflection (L1): Direct (a light faces a point of the product along its smoothed normal),
// Orbit (a light goes around the product keeping its distance and its aim), the smoothed normal both lean on and the
// obstacle check that keeps a light from being put inside, or behind, another part. Pure functions of numbers and of the
// project: the viewport supplies the triangles and the ray cast (render/preview.ts), the interface calls them
// (ui/commands.ts) and the store only receives the result (`studio/placeOnSurface`, `studio/setLight`).

import { lightFrame, placementOf, polarAboutPivot, rigPivot, type LightInstance } from './lighting';
import { add, cross, dot, length, normalize, scale, sub, type Vec3 } from './math';
import type { ProjectState } from './store';

// --- Smoothed normal -------------------------------------------------------------------------------------------

/** One triangle of the product in world space. */
export type Triangle = readonly [Vec3, Vec3, Vec3];

/** The radius of the neighbourhood the normal is averaged over, as a share of the product's size. */
export const SMOOTH_RADIUS_FRACTION = 0.03;

/** Neighbours that lean more than this from the picked facet (degrees) are a crease, not a curve: they do not count. */
export const SMOOTH_CREASE_DEG = 35;

/** The radius, in mm, of the neighbourhood for a product of `partSizeMm`. */
export const smoothRadius = (partSizeMm: number): number => Math.max(1e-6, (partSizeMm || 1) * SMOOTH_RADIUS_FRACTION);

/**
 * The surface normal at `point` averaged over the triangles of the neighbourhood (`radius`, mm): each triangle counts by its
 * area and by a smooth falloff of the distance from its centre to the point (zero at `radius`), so a faceted cylinder or a
 * tessellated fillet gives the normal of the curve it stands for and not of the one facet that was hit. A triangle that leans
 * more than `creaseDeg` from the facet's normal (`facet`, what the pick gave) is a crease or another wall and is left out, so
 * a box's edge never rounds off. Unit; `facet` itself when there is nothing to average (no triangles, or all of them out).
 */
export function smoothedNormal(tris: readonly Triangle[], point: Vec3, facet: Vec3, radius: number, creaseDeg = SMOOTH_CREASE_DEG): Vec3 {
  const f = normalize(facet);
  if (length(f) === 0 || !(radius > 0)) return f;
  const minCos = Math.cos((creaseDeg * Math.PI) / 180);
  let sum: Vec3 = [0, 0, 0];
  for (const [a, b, c] of tris) {
    const raw = cross(sub(b, a), sub(c, a));
    const area2 = length(raw);
    if (area2 < 1e-18) continue;
    const centre: Vec3 = [(a[0] + b[0] + c[0]) / 3, (a[1] + b[1] + c[1]) / 3, (a[2] + b[2] + c[2]) / 3];
    const d = length(sub(centre, point)) / radius;
    if (d >= 1) continue;
    let n = scale(raw, 1 / area2);
    // Triangles of one mesh wind alike, but a flipped one still has the surface's side: turn it to the facet's.
    if (dot(n, f) < 0) n = scale(n, -1);
    if (dot(n, f) < minCos) continue;
    const w = (1 - d * d) * (1 - d * d) * area2;
    sum = add(sum, scale(n, w));
  }
  const n = normalize(sum);
  return length(n) === 0 ? f : n;
}

// --- Obstacles ------------------------------------------------------------------------------------------------

/** What a ray cast finds first: how far from its origin, and what (a node id, for the chip). */
export interface RayFind {
  distance: number;
  node?: string;
}
export type CastRay = (origin: Vec3, dir: Vec3) => RayFind | null;

/** `clear`: nothing between the light and the point; `pushed`: moved nearer, in front of what was in the way; `blocked`: no room. */
export type ObstacleStatus = 'clear' | 'pushed' | 'blocked';

export interface ObstacleResult {
  status: ObstacleStatus;
  /** The distance from the point to the light, mm: what was asked, or less when pushed. */
  reach: number;
  /** What was in the way (`status` pushed or blocked). */
  node?: string;
  /** Where the obstacle starts, mm along the ray from the point. */
  obstacleAt?: number;
}

/** The nearest a pushed light may be to the point, as a share of the distance that was asked for. */
export const OBSTACLE_MIN_REACH = 0.15;

/**
 * Whether the light, `wanted` mm from `point` along `normal`, is clear: a ray from the point (a hair off the surface) along
 * the normal that meets something before `wanted` plus the light's `clearance` (mm, half its extent) says the light would be
 * in, or behind, another part. Then the light is pushed along that ray to just in front of it (`clearance` short of the
 * obstacle), unless that leaves less than `OBSTACLE_MIN_REACH` of the distance asked (or the clearance twice over): then
 * it is `blocked` and the light goes where it was asked, for the chip to warn about it.
 */
export function resolveObstacles(point: Vec3, normal: Vec3, wanted: number, clearance: number, cast: CastRay): ObstacleResult {
  const n = normalize(normal);
  if (length(n) === 0 || !(wanted > 0)) return { status: 'clear', reach: wanted };
  const eps = Math.max(wanted * 1e-4, 1e-4);
  const hit = cast(add(point, scale(n, eps)), n);
  if (!hit || !(hit.distance >= 0)) return { status: 'clear', reach: wanted };
  const at = hit.distance + eps;
  if (at >= wanted + clearance) return { status: 'clear', reach: wanted };
  const stop = at - clearance;
  const min = Math.max(wanted * OBSTACLE_MIN_REACH, clearance * 2);
  const found = { ...(hit.node !== undefined ? { node: hit.node } : {}), obstacleAt: at };
  if (stop >= min) return { status: 'pushed', reach: stop, ...found };
  return { status: 'blocked', reach: wanted, ...found };
}

/** Half of a light's longest side, mm, as the clearance obstacle resolution keeps in front of what is in the way. */
export function lightClearance(state: ProjectState, l: Pick<LightInstance, 'type' | 'shape' | 'size' | 'sizeY'>): number {
  const size = state.scene.partSizeMm || 1;
  const extent = l.type === 'AREA' && l.shape !== 'SPHERE' ? Math.max(l.size, l.shape === 'RECTANGLE' ? l.sizeY : l.size) : l.type === 'AREA' ? l.size : 0.02;
  return Math.max(extent * size * 0.25, size * 0.005);
}

// --- Direct ---------------------------------------------------------------------------------------------------

/** How far a Direct placement puts the light from the point when it has no better idea: what it was from its aim, at least 5 % of the product. */
export function directReach(state: ProjectState, l: LightInstance): number {
  const f = lightFrame(state, l);
  return Math.max(length(sub(f.position, f.target)), (state.scene.partSizeMm || 1) * 0.05);
}

export interface DirectResult {
  /** `studio/placeOnSurface`'s numbers: the point, the unit normal, the reach in mm. */
  point: Vec3;
  normal: Vec3;
  reach: number;
  obstacle: ObstacleResult;
}

/**
 * Direct: the light stands over `point` along `normal` (already smoothed) at the distance it had from its aim, and aims at the
 * point, so the point is lit head on; with `cast`, a light that would be in or behind another part is pushed in front of it.
 */
export function directPlacement(state: ProjectState, l: LightInstance, point: Vec3, normal: Vec3, cast: CastRay | null): DirectResult | null {
  const n = normalize(normal);
  if (length(n) === 0) return null;
  const wanted = directReach(state, l);
  const obstacle = cast ? resolveObstacles(point, n, wanted, lightClearance(state, l), cast) : { status: 'clear' as const, reach: wanted };
  return { point, normal: n, reach: obstacle.reach, obstacle };
}

// --- Orbit ----------------------------------------------------------------------------------------------------

/** The least and greatest elevation an orbit reaches, degrees: not through the pole, where the azimuth is lost. */
export const ORBIT_MAX_ELEVATION = 89;

/**
 * `position` turned about `centre`: its azimuth about the world's Z by `dAz` degrees and its elevation by `dEl` (clamped to
 * +-89), at the distance it had. Null when it is at the centre.
 */
export function orbitPosition(centre: Vec3, position: Vec3, dAz: number, dEl: number): Vec3 | null {
  const rel = sub(position, centre);
  const r = length(rel);
  if (r < 1e-9) return null;
  const az = Math.atan2(rel[1], rel[0]) + (dAz * Math.PI) / 180;
  const elDeg = Math.asin(Math.max(-1, Math.min(1, rel[2] / r))) * (180 / Math.PI) + dEl;
  const el = (Math.max(-ORBIT_MAX_ELEVATION, Math.min(ORBIT_MAX_ELEVATION, elDeg)) * Math.PI) / 180;
  const c = Math.cos(el);
  return add(centre, [r * c * Math.cos(az), r * c * Math.sin(az), r * Math.sin(el)]);
}

/**
 * Orbit: the patch (what `studio/setLight` takes) that moves a light `dAz` and `dEl` degrees about `centre`: the rig's
 * pivot (null: the product's centre), or a picked point. Around the pivot the light keeps its distance to it and its aim
 * point wherever it is (only `az` and `el` change); around a picked point it keeps its distance to that point and aims at
 * it. Null when it cannot move.
 */
export function orbitLight(state: ProjectState, l: LightInstance, centre: Vec3 | null, dAz: number, dEl: number): Partial<LightInstance> | null {
  const frame = lightFrame(state, l);
  const about = centre ?? rigPivot(state);
  const pos = orbitPosition(about, frame.position, dAz, dEl);
  if (!pos) return null;
  if (centre) return placementOf(state, pos, centre, null, l.roll ?? 0);
  const p = polarAboutPivot(state, pos);
  if (!p) return null;
  // The light's own aim stays where it was (in part sizes from the pivot: it does not depend on where the light is).
  return { az: p.az, el: p.el, dist: p.dist };
}

/**
 * The sign of the azimuth that makes a drag to the screen's right carry the light to the right: `right` is the camera's
 * right vector in the world. +1 when a positive turn about Z moves the light towards it at the start of the drag, else -1.
 */
export function orbitSign(state: ProjectState, l: LightInstance, centre: Vec3 | null, right: Vec3): 1 | -1 {
  const rel = sub(lightFrame(state, l).position, centre ?? rigPivot(state));
  return dot(cross([0, 0, 1], rel), right) >= 0 ? 1 : -1;
}

