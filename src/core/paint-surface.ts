// The brush's frame on a surface (phase E7c, brush orientation): where the pointer is, which way the surface faces there and
// how big the brush is on it, so that the stamp lies on the tangent plane instead of being a screen circle. Pure: no DOM, no
// three. The viewport (ui/panels/viewport-brush.ts) asks for the frame at each pointer position; the stroke
// (core/paint-brush.ts `dabProjected`) and the cursor (render/brush-cursor.ts) are drawn from it.
//
// The normal is the *smoothed* normal of phase L10 (core/light-placement.ts `smoothedNormal`): the triangles around the point,
// weighted by area and distance, with a crease cut-off, so that a tessellated cylinder or fillet gives the normal of the curve
// it stands for and the cursor does not jitter from facet to facet as the pointer crosses them.

import { smoothedNormal, type Triangle } from './light-placement';
import { normalize, type Mat4, type Vec3 } from './math';
import { nearTriangles, type Surface } from './paint-brush';

/** The brush's footprint follows the surface (a disc on the tangent plane) or the screen (a ball, as before). */
export type BrushOrientation = 'surface' | 'screen';
export const BRUSH_ORIENTATIONS: readonly BrushOrientation[] = ['surface', 'screen'];

/**
 * A direction of one space as the other sees a *normal*: the transpose of the matrix that takes points the other way. With
 * `m` the part's world matrix this gives a world normal's part-space direction; with its inverse, the other way. Unit.
 */
export function normalThrough(m: Mat4, n: readonly number[]): Vec3 {
  return normalize([m[0] * n[0] + m[1] * n[1] + m[2] * n[2], m[4] * n[0] + m[5] * n[1] + m[6] * n[2], m[8] * n[0] + m[9] * n[1] + m[10] * n[2]]);
}

/** The triangles of a surface whose box is within `r` of `centre`, as the points of each (part space). */
export function trianglesNear(s: Surface, centre: readonly [number, number, number], r: number): Triangle[] {
  const out: Triangle[] = [];
  nearTriangles(s, centre, r, (t) => {
    const p = (k: number): Vec3 => [s.positions[3 * s.indices[3 * t + k]], s.positions[3 * s.indices[3 * t + k] + 1], s.positions[3 * s.indices[3 * t + k] + 2]];
    out.push([p(0), p(1), p(2)]);
  });
  return out;
}

/**
 * The smoothed normal of the part at `point` (part space), around a brush of `radius`: averaged over the triangles within it,
 * the picked facet's normal (`facet`) deciding which of them are one surface and which a crease. The facet's own when there
 * is nothing to average.
 */
export function brushNormal(s: Surface, point: readonly [number, number, number], facet: readonly number[], radius: number): Vec3 {
  const f = normalize(facet);
  if (!(radius > 0)) return f;
  // The neighbourhood is the brush's footprint, but never so wide that a thin part's far wall is in it.
  return smoothedNormal(trianglesNear(s, point, radius), point as unknown as Vec3, f, radius);
}

/** The brush at one place on the surface. */
export interface BrushFrame {
  /** Part space. */
  point: Vec3;
  /** Unit, part space: the smoothed normal. */
  normal: Vec3;
  /** Part space: the radius of the footprint on the tangent plane (mm of the part). */
  radius: number;
}
