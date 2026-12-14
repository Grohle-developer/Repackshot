// L10: automatic power. A light whose `autoPower` is on keeps the exposure it makes at its target when it is moved,
// brought nearer or farther, or resized: its power follows the law below. Pure numbers; core/lighting.ts applies it.
//
// The engine's panel of power P has the radiance L = P / (4 A) (core/photometry.ts `areaLightRadiance`), so on its axis a disc
// of radius a at distance d makes the irradiance E = pi L a^2 / (a^2 + d^2) = P / (4 (a^2 + d^2)): far away (d >> a) the
// inverse square, E = P / (4 d^2), whatever the area; near, the panel's own size takes some of the distance. A point, a
// spot, a sphere and an IES light have no window (a = 0): E = P / (4 d^2) exactly. A sun is an irradiance, not a power
// over a distance: it has no law and is left alone.
//
// So the power that keeps E is P' = P (d'^2 + a'^2) / (d^2 + a^2): double the distance of a point light and its power is
// four times; the area enters only as the panel's near-field term.

import type { LightInstance } from './lighting';

/** What the law needs of a light: its kind and its size in part sizes. */
export type ExposureLight = Pick<LightInstance, 'type' | 'shape' | 'size' | 'sizeY'>;

/** The largest change of power a single move may make (a light dragged through its target must not blow up). */
export const EXPOSURE_FACTOR_LIMIT = 1e3;

/** True when the light has a law: everything but a sun. */
export function hasExposureLaw(l: Pick<LightInstance, 'type'>): boolean {
  return l.type !== 'SUN';
}

/**
 * The square of the radius, in part sizes squared, of the disc that has the same area as the light's window: a rectangle's
 * width times height over pi, a disc's own radius, 0 for what has no window.
 */
export function windowRadius2(l: ExposureLight): number {
  if (l.type !== 'AREA') return 0;
  if (l.shape === 'RECTANGLE') return Math.max(0, l.size * l.sizeY) / Math.PI;
  if (l.shape === 'DISK') return (l.size * l.size) / 4;
  return 0;
}

/**
 * The factor that multiplies a light's power so its irradiance at the target stays when it goes from `before` (distance
 * `dist` to the target and its size) to `after`, distances in part sizes. 1 for a sun, for a light whose numbers are
 * not finite, and when nothing changed; bounded to [1/1000, 1000].
 */
export function exposureFactor(before: ExposureLight & { dist: number }, after: ExposureLight & { dist: number }): number {
  if (!hasExposureLaw(after) || before.type !== after.type) return 1;
  const d0 = before.dist;
  const d1 = after.dist;
  if (![d0, d1].every((v) => Number.isFinite(v) && v > 0)) return 1;
  const den = d0 * d0 + windowRadius2(before);
  if (den <= 0) return 1;
  const f = (d1 * d1 + windowRadius2(after)) / den;
  if (!Number.isFinite(f) || f <= 0) return 1;
  return Math.min(EXPOSURE_FACTOR_LIMIT, Math.max(1 / EXPOSURE_FACTOR_LIMIT, f));
}
