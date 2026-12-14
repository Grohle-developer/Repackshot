//! Strands (S8): the curve primitive of hair, fur, grass and fuzz.
//!
//! A strand is a list of control points `(x, y, z, radius)` from the root to the tip. Between two
//! of them the strand is a **cubic Bézier segment**: the Catmull–Rom spline through the points,
//! turned into Bézier form (the end tangents are one-sided), with the radius going linearly from
//! one point to the next. A segment is the primitive: it has its own box in a wide BVH (the same
//! builder and the same walk as the instances' and the particles'), and its id is the number of
//! the segment in file order (the segments of the first strand, then those of the second, ...).
//!
//! **Intersection.** A segment is cut into `N` pieces at equal steps of its parameter (`N` from 1
//! to [`MAX_PIECES`], chosen when the set is built from how far the segment bends away from its
//! chord compared with its radius: a straight segment is one piece, a curl is up to sixteen), and
//! each piece is a **capsule** (a cylinder of the radius at the middle of the piece, with a
//! sphere at each end). The test is closed-form and done from the ray's closest approach to the
//! piece's axis, not from the discriminant of the quadratic: with the origin 500 mm away and a
//! fibre 0.02 mm wide the discriminant is a difference of two numbers 10⁹ times larger than the
//! result, which `f32` cannot keep, and the closest approach loses only a part in 10⁷ of the
//! distance. The pieces share their end points exactly (the same parameter gives the same bits),
//! and the spheres cover the joint, so a ray that goes through the strand cannot slip between two
//! pieces; the radius changes by steps smaller than a thousandth of itself at the joints.
//!
//! **Boxes.** The Bézier segment lies in the convex hull of its four control points, and its
//! pieces' end points are on the segment: the box of the four points grown by the larger radius
//! (and a pad for the rounding of the slab test) holds every piece, so the BVH can never cut a hit
//! off. The tests walk every segment against a brute-force loop over all of them.
//!
//! **Determinism.** Only `+ - * /` and `sqrt` of `f32`, in one order, and the leaves are tested by
//! scalar code: the same pixels on every architecture, SIMD path and thread count. The nearest
//! hit is the smallest `(t, instance, segment)` as everywhere else.

pub mod grow;

use super::bvh::{leaf_range, leaf_ref, BuildParams, Bvh};
use super::BvhWidth;
use crate::bsdf::fibre::{Fibre, FibreParams};
use crate::math::{Aabb, Ray, Vec3};

/// The most pieces a segment is cut into.
pub const MAX_PIECES: u32 = 16;

/// The most segments one set holds (the leaf references hold 28 bits).
pub const MAX_SEGMENTS: usize = 1 << 26;

/// Leaf policy of a strand BVH: two or three segments of a strand in a leaf cost about as much as
/// the box tests they save.
const STRAND_LEAVES: BuildParams = BuildParams {
    leaf_target: 2,
    leaf_max: 4,
};

/// A cubic Bézier segment with its radii and the pieces it is tested in.
#[derive(Clone, Copy, Debug, PartialEq)]
struct Segment {
    p: [Vec3; 4],
    r0: f32,
    r1: f32,
    pieces: u32,
}

/// Where a ray met a strand, for shading.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct StrandShade {
    /// The point of the strand's axis the hit is around.
    pub centre: Vec3,
    /// The strand's direction there, a unit vector (towards the tip).
    pub tangent: Vec3,
    /// The strand's outward normal at the hit: perpendicular to the tangent, towards the ray.
    pub normal: Vec3,
    /// The radius of the strand there.
    pub radius: f32,
    /// How far along the segment, in `[0, 1]`.
    pub u: f32,
}

/// The strands of one part: control points, the segments' BVH, and the fibre they are made of.
#[derive(Clone, Debug, PartialEq)]
pub struct StrandSet {
    material_id: u32,
    fibre_params: FibreParams,
    fibre: Fibre,
    /// File order: `(x, y, z, radius)` of every control point, and how many each strand has.
    points: Vec<[f32; 4]>,
    counts: Vec<u32>,
    /// In slot (leaf) order.
    segments: Vec<Segment>,
    /// The id of the segment in each slot, and the slot of each id.
    ids: Vec<u32>,
    slots: Vec<u32>,
    bvh: Bvh,
    bounds: Aabb,
}

/// The point of the Bézier segment `p` at `u`.
#[inline(always)]
fn bezier(p: &[Vec3; 4], u: f32) -> Vec3 {
    let a = p[3] - p[0] + (p[1] - p[2]) * 3.0;
    let b = (p[0] - p[1] * 2.0 + p[2]) * 3.0;
    let c = (p[1] - p[0]) * 3.0;
    ((a * u + b) * u + c) * u + p[0]
}

/// The derivative of the Bézier segment `p` at `u`.
#[inline(always)]
fn bezier_derivative(p: &[Vec3; 4], u: f32) -> Vec3 {
    let a = p[3] - p[0] + (p[1] - p[2]) * 3.0;
    let b = (p[0] - p[1] * 2.0 + p[2]) * 3.0;
    let c = (p[1] - p[0]) * 3.0;
    (a * (3.0 * u) + b * 2.0) * u + c
}

impl Segment {
    /// The end point `k` of the `n` pieces: the segment's own ends exactly.
    #[inline(always)]
    fn node(&self, k: u32) -> Vec3 {
        if k == 0 {
            self.p[0]
        } else if k >= self.pieces {
            self.p[3]
        } else {
            bezier(&self.p, k as f32 / self.pieces as f32)
        }
    }

    /// The radius of the piece `k`.
    #[inline(always)]
    fn radius(&self, k: u32) -> f32 {
        let u = (k as f32 + 0.5) / self.pieces as f32;
        self.r0 + (self.r1 - self.r0) * u
    }
}

/// Where along a ray the sphere of centre `c` and radius `r` is entered, within `[t_min, t_max]`.
#[inline(always)]
fn sphere(o: Vec3, d: Vec3, c: Vec3, r: f32, t_min: f32, t_max: f32) -> Option<f32> {
    let dd = d.dot(d);
    let oc = c - o;
    let tp = oc.dot(d) / dd;
    let q = oc - d * tp;
    let q2 = q.dot(q);
    let r2 = r * r;
    if q2 > r2 {
        return None;
    }
    let t = tp - ((r2 - q2) / dd).sqrt();
    (t >= t_min && t <= t_max).then_some(t)
}

/// Where along a ray the capsule `a`-`b` of radius `r` is entered, within `[t_min, t_max]`, and
/// where along `a`-`b` (in `[0, 1]`, clamped) the point it is entered at is nearest to.
#[inline(always)]
fn capsule(
    o: Vec3,
    d: Vec3,
    a: Vec3,
    b: Vec3,
    r: f32,
    t_min: f32,
    t_max: f32,
) -> Option<(f32, f32)> {
    let e = b - a;
    let ee = e.dot(e);
    let m = d.cross(e);
    let mm = m.dot(m);
    let oa = a - o;
    // A ray that runs along the axis (or a point of a piece) meets only the end spheres.
    if mm > 1.0e-12 * d.dot(d) * ee && ee > 0.0 {
        let along = oa.dot(m);
        let dist2 = along * along / mm;
        let r2 = r * r;
        if dist2 > r2 {
            return None;
        }
        let t_c = oa.cross(e).dot(m) / mm;
        let half = ((r2 - dist2) * ee / mm).sqrt();
        let t = t_c - half;
        let s = (o + d * t - a).dot(e) / ee;
        if (0.0..=1.0).contains(&s) {
            // Entered before the interval (the ray starts inside) or after it: no hit.
            return (t >= t_min && t <= t_max).then_some((t, s));
        }
        let (centre, s_end) = if s < 0.0 { (a, 0.0) } else { (b, 1.0) };
        return sphere(o, d, centre, r, t_min, t_max).map(|t| (t, s_end));
    }
    // A zero-length piece, or a ray along the axis.
    let near = sphere(o, d, a, r, t_min, t_max);
    let far = sphere(o, d, b, r, t_min, t_max);
    match (near, far) {
        (Some(x), Some(y)) if y < x => Some((y, 1.0)),
        (Some(x), _) => Some((x, 0.0)),
        (None, Some(y)) => Some((y, 1.0)),
        (None, None) => None,
    }
}

impl StrandSet {
    /// The strands whose control points are `points` (`(x, y, z, radius)`, strand after strand)
    /// and `counts` (how many points each strand has; a strand of one point has no segments),
    /// made of the fibre `fibre`, shaded with material `material_id`.
    pub fn new(
        material_id: u32,
        fibre: FibreParams,
        points: Vec<[f32; 4]>,
        counts: Vec<u32>,
        width: BvhWidth,
    ) -> Result<StrandSet, &'static str> {
        let total: u64 = counts.iter().map(|&c| u64::from(c)).sum();
        if total != points.len() as u64 {
            return Err("the strands' point counts do not add up to the points");
        }
        if points
            .iter()
            .any(|p| !(p[0].is_finite() && p[1].is_finite() && p[2].is_finite()))
            || points.iter().any(|p| !(p[3].is_finite() && p[3] >= 0.0))
        {
            return Err("a strand point is not finite, or has a negative radius");
        }
        let mut file: Vec<Segment> = Vec::new();
        let mut first = 0usize;
        for &count in &counts {
            let n = count as usize;
            let pts = &points[first..first + n];
            first += n;
            if file.len() + n.saturating_sub(1) > MAX_SEGMENTS {
                return Err("too many strand segments");
            }
            let v = |i: usize| Vec3::new(pts[i][0], pts[i][1], pts[i][2]);
            for i in 0..n.saturating_sub(1) {
                let (prev, next) = (v(i.saturating_sub(1)), v((i + 2).min(n - 1)));
                let (p0, p3) = (v(i), v(i + 1));
                let p1 = p0 + (p3 - prev) * (1.0 / 6.0);
                let p2 = p3 - (next - p0) * (1.0 / 6.0);
                let (r0, r1) = (pts[i][3], pts[i + 1][3]);
                file.push(Segment {
                    p: [p0, p1, p2, p3],
                    r0,
                    r1,
                    pieces: pieces_for(&[p0, p1, p2, p3], r0.max(r1)),
                });
            }
        }
        let n = file.len();
        let mut boxes = Vec::with_capacity(n);
        let mut centroids = Vec::with_capacity(n);
        for s in &file {
            let mut b = Aabb::EMPTY;
            for p in s.p {
                b = b.extend(p);
            }
            let reach = s.r0.max(s.r1);
            // Padded so that the rounding of the box test can never cut off a hit.
            let pad = reach
                + (b.max - b.min).max_component() * 1.0e-4
                + b.min.abs().max(b.max.abs()).max_component() * 1.0e-6;
            let b = Aabb::new(b.min - Vec3::splat(pad), b.max + Vec3::splat(pad));
            centroids.push(b.centroid());
            boxes.push(b);
        }
        let mut order: Vec<u32> = Vec::with_capacity(n);
        let bvh = Bvh::build(&boxes, &centroids, STRAND_LEAVES, width, |prims| {
            let at = order.len();
            order.extend_from_slice(prims);
            leaf_ref(at, prims.len())
        });
        let mut slots = vec![0u32; n];
        for (slot, &i) in order.iter().enumerate() {
            slots[i as usize] = slot as u32;
        }
        let bounds = boxes.iter().fold(Aabb::EMPTY, |acc, b| acc.union(*b));
        let params = fibre.clamped();
        Ok(StrandSet {
            material_id,
            fibre_params: params,
            fibre: Fibre::new(&params),
            segments: order.iter().map(|&i| file[i as usize]).collect(),
            ids: order,
            slots,
            points,
            counts,
            bvh,
            bounds,
        })
    }

    /// The index of the material the strands are shaded with (its passes and emission).
    pub fn material_id(&self) -> u32 {
        self.material_id
    }

    /// The fibre the strands are made of.
    pub fn fibre(&self) -> &Fibre {
        &self.fibre
    }

    /// The numbers the fibre was made from.
    pub fn fibre_params(&self) -> &FibreParams {
        &self.fibre_params
    }

    /// The control points, strand after strand.
    pub fn points(&self) -> &[[f32; 4]] {
        &self.points
    }

    /// The number of control points of each strand.
    pub fn counts(&self) -> &[u32] {
        &self.counts
    }

    /// Number of segments (the primitives of the BVH).
    pub fn len(&self) -> usize {
        self.segments.len()
    }

    /// True when there is nothing to hit.
    pub fn is_empty(&self) -> bool {
        self.segments.is_empty()
    }

    /// The box of every segment.
    pub fn bounds(&self) -> Aabb {
        self.bounds
    }

    /// The BVH over the segments.
    pub(crate) fn bvh(&self) -> &Bvh {
        &self.bvh
    }

    /// The slots of a leaf reference.
    #[inline(always)]
    pub(crate) fn leaf(&self, reference: u32) -> std::ops::Range<usize> {
        let (first, count) = leaf_range(reference);
        let end = (first + count).min(self.ids.len());
        first.min(end)..end
    }

    /// The id of the segment in `slot`.
    #[inline(always)]
    pub(crate) fn id(&self, slot: usize) -> u32 {
        self.ids[slot]
    }

    /// Nearest `t` in `[t_min, t_max]` where `ray` meets the segment in `slot`.
    #[inline(always)]
    pub(crate) fn hit(&self, slot: usize, ray: &Ray, t_min: f32, t_max: f32) -> Option<f32> {
        self.piece_hit(&self.segments[slot], ray, t_min, t_max)
            .map(|(t, _, _)| t)
    }

    /// The nearest `(t, piece, s along the piece)` of `seg`.
    #[inline(always)]
    fn piece_hit(
        &self,
        seg: &Segment,
        ray: &Ray,
        t_min: f32,
        t_max: f32,
    ) -> Option<(f32, u32, f32)> {
        let mut best: Option<(f32, u32, f32)> = None;
        let mut a = seg.node(0);
        for k in 0..seg.pieces {
            let b = seg.node(k + 1);
            let limit = best.map_or(t_max, |x| x.0);
            if let Some((t, s)) = capsule(ray.origin, ray.dir, a, b, seg.radius(k), t_min, limit) {
                if best.is_none_or(|x| t < x.0) {
                    best = Some((t, k, s));
                }
            }
            a = b;
        }
        best
    }

    /// Where `ray` met segment `id` at `t` (a hit this set returned): the axis point, the tangent,
    /// the normal and the radius. `None` for an id that is not there.
    pub fn shade(&self, ray: &Ray, id: u32, t: f32) -> Option<StrandShade> {
        let seg = self.segments.get(*self.slots.get(id as usize)? as usize)?;
        // The piece that gave this `t` (the same arithmetic gives the same bits).
        let limit = t * (1.0 + 1.0e-6) + 1.0e-6;
        let (_, piece, s) = self.piece_hit(seg, ray, ray.t_min, limit)?;
        let u = ((piece as f32 + s) / seg.pieces as f32).clamp(0.0, 1.0);
        let (a, b) = (seg.node(piece), seg.node(piece + 1));
        let e = b - a;
        let ee = e.dot(e);
        let hit = ray.at(t);
        let along = if ee > 0.0 {
            ((hit - a).dot(e) / ee).clamp(0.0, 1.0)
        } else {
            0.0
        };
        let centre = a + e * along;
        let mut tangent = bezier_derivative(&seg.p, u);
        if tangent.length_squared() < 1.0e-20 {
            tangent = e;
        }
        let tangent = tangent.normalize();
        let radial = hit - centre;
        let radial = radial - tangent * radial.dot(tangent);
        let normal = if radial.length_squared() > 1.0e-20 {
            radial.normalize()
        } else {
            // On the axis (a ray that started inside): face the ray.
            let toward = -ray.dir;
            (toward - tangent * toward.dot(tangent)).normalize()
        };
        let radius = seg.r0 + (seg.r1 - seg.r0) * u;
        Some(StrandShade {
            centre,
            tangent,
            normal,
            radius,
            u,
        })
    }

    /// The point of the segment `id` at `u` (tests and the preview's reference).
    pub fn point_at(&self, id: u32, u: f32) -> Option<Vec3> {
        let seg = self.segments.get(*self.slots.get(id as usize)? as usize)?;
        Some(bezier(&seg.p, u))
    }

    /// The radius of the segment `id` at `u`.
    pub fn radius_at(&self, id: u32, u: f32) -> Option<f32> {
        let seg = self.segments.get(*self.slots.get(id as usize)? as usize)?;
        Some(seg.r0 + (seg.r1 - seg.r0) * u)
    }

    /// The number of pieces of the segment `id` (tests).
    pub fn pieces_of(&self, id: u32) -> Option<u32> {
        Some(
            self.segments
                .get(*self.slots.get(id as usize)? as usize)?
                .pieces,
        )
    }
}

/// How many pieces a segment with control points `p` and radius up to `reach` is tested in: enough
/// that the chord of a piece is within a quarter of the radius of the curve.
fn pieces_for(p: &[Vec3; 4], reach: f32) -> u32 {
    let e = p[3] - p[0];
    let ee = e.dot(e);
    let away = |q: Vec3| {
        let v = q - p[0];
        if ee > 0.0 {
            v.cross(e).length() / ee.sqrt()
        } else {
            v.length()
        }
    };
    let bend = away(p[1]).max(away(p[2]));
    let tolerance = (0.25 * reach).max(1.0e-6);
    // The cubic's departure from its chord is at most three quarters of its control points'.
    let n = ((0.75 * bend / tolerance).sqrt()).ceil();
    if n.is_finite() {
        (n as u32).clamp(1, MAX_PIECES)
    } else {
        MAX_PIECES
    }
}

#[cfg(test)]
mod tests;
