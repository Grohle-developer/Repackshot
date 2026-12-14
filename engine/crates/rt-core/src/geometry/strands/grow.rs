//! A small reference generator of strands over a flat patch (S8): what the tests, the benchmark and
//! the command line's *fur* scene grow. The page grows the strands of a real part with its own
//! generator (`src/core/strands.ts`, over the faces of a mesh, with S1's placement); this one is the
//! same recipe over a rectangle, so the engine can be measured and pinned on its own.
//!
//! Every strand has a root on the patch, a length (`length` ± `length_var`), a direction (the
//! patch's up, leaned by `lean` towards a random azimuth and combed along `comb`), a curl (the
//! direction turns around the strand's axis as it grows), and gravity bends it down as it gets
//! longer. A stream of numbers of the seed's own draws each strand's numbers in a fixed order, so a
//! strand does not depend on how many come before it.

use crate::fmath;
use crate::math::Vec3;
use crate::rng::Pcg32;

/// What to grow.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct GrowParams {
    /// Number of strands.
    pub count: u32,
    /// The patch `[x0, y0, x1, y1]`, on the plane `z = z0`.
    pub patch: [f32; 4],
    /// The height of the patch.
    pub z0: f32,
    /// The mean length, in millimetres.
    pub length: f32,
    /// The share the length varies by (0 to 1).
    pub length_var: f32,
    /// Radius at the root, in millimetres.
    pub radius_root: f32,
    /// Radius at the tip.
    pub radius_tip: f32,
    /// Control points of a strand (at least two).
    pub points: u32,
    /// How far from the up the strands lean (0 to 1: 1 is flat).
    pub lean: f32,
    /// The direction they are combed towards (a unit vector on the plane; with a lean).
    pub comb: [f32; 2],
    /// Turns of the curl over a strand's length (0 is straight).
    pub curl_turns: f32,
    /// The curl's radius as a share of the length.
    pub curl_radius: f32,
    /// How much gravity bends the tip down, as a share of the length.
    pub droop: f32,
    /// The seed.
    pub seed: u32,
}

impl Default for GrowParams {
    fn default() -> GrowParams {
        GrowParams {
            count: 1_000,
            patch: [-5.0, -5.0, 5.0, 5.0],
            z0: 0.0,
            length: 3.0,
            length_var: 0.3,
            radius_root: 0.02,
            radius_tip: 0.012,
            points: 5,
            lean: 0.3,
            comb: [1.0, 0.0],
            curl_turns: 0.0,
            curl_radius: 0.05,
            droop: 0.2,
            seed: 1,
        }
    }
}

/// Grows the strands: `(points, counts)` for [`super::StrandSet::new`].
pub fn grow(p: &GrowParams) -> (Vec<[f32; 4]>, Vec<u32>) {
    let n = p.points.max(2) as usize;
    let mut points = Vec::with_capacity(p.count as usize * n);
    let mut counts = Vec::with_capacity(p.count as usize);
    for i in 0..p.count {
        // One stream for each strand, so that a strand is the same whatever precedes it.
        let mut rng = Pcg32::seeded(u64::from(p.seed), u64::from(i));
        let root = Vec3::new(
            p.patch[0] + (p.patch[2] - p.patch[0]) * rng.next_f32(),
            p.patch[1] + (p.patch[3] - p.patch[1]) * rng.next_f32(),
            p.z0,
        );
        let length = p.length * (1.0 + p.length_var * (2.0 * rng.next_f32() - 1.0));
        let azimuth = 2.0 * std::f32::consts::PI * rng.next_f32();
        let phase = 2.0 * std::f32::consts::PI * rng.next_f32();
        let (sa, ca) = fmath::sin_cos(azimuth);
        // Leaned towards a random azimuth, and combed along the comb direction.
        let lean = Vec3::new(ca * 0.5 + p.comb[0] * 0.5, sa * 0.5 + p.comb[1] * 0.5, 0.0) * p.lean;
        let up = Vec3::new(lean.x, lean.y, 1.0).normalize();
        // A frame around the strand's first direction, for the curl.
        let side = up.cross(Vec3::new(0.0, 0.0, 1.0));
        let side = if side.length_squared() > 1.0e-8 {
            side.normalize()
        } else {
            Vec3::new(1.0, 0.0, 0.0)
        };
        let other = up.cross(side);
        let mut at = root;
        let step = length / (n - 1) as f32;
        for k in 0..n {
            let s = k as f32 / (n - 1) as f32;
            let radius = p.radius_root + (p.radius_tip - p.radius_root) * s;
            points.push([at.x, at.y, at.z, radius]);
            let (sc, cc) = fmath::sin_cos(phase + 2.0 * std::f32::consts::PI * p.curl_turns * s);
            let wobble = (side * cc + other * sc)
                * (p.curl_radius * 2.0 * std::f32::consts::PI * p.curl_turns);
            let sag = Vec3::new(0.0, 0.0, -p.droop * s);
            at += (up + wobble + sag).normalize() * step;
        }
        counts.push(n as u32);
    }
    (points, counts)
}
