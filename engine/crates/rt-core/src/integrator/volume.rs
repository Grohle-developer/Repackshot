//! Ambient volumes (phase S5): haze, light shafts and ground fog, the air of the whole set.
//!
//! **The model.** A volume is a participating medium inside an axis-aligned box (the scene's
//! bounds, the camera and a margin, or the box the person drew): extinction `σt` per millimetre
//! (grey: one number for the three channels), single-scattering albedo `ρ` per channel and
//! Henyey–Greenstein anisotropy `g` (L. G. Henyey and J. L. Greenstein, 1941; clamped to ±0.9,
//! [`crate::integrator::medium::phase`], the phase function of the scattering solids of E9b).
//! Two kinds: **uniform** (haze and light shafts: light shafts are haze with the occluders the set
//! already has, there is no separate primitive) and **ground fog**, whose extinction falls off
//! exponentially above the floor, `σt(z) = σ0 exp(-(z - z0) / H)` for `z ≥ z0` and nothing below
//! (the height `H` is the scale height, where the density has dropped by `1/e`). Up to
//! [`MAX_VOLUMES`] volumes live together; the air is their sum.
//!
//! **Free flight: delta tracking** (E. Woodcock et al., "Techniques used in the GEM code for
//! Monte Carlo neutronics calculations in reactors and other systems of complex geometry", 1965;
//! the formulation of J. Novák et al., "Monte Carlo methods for volumetric light transport
//! simulation", EG STAR 2018, written from the survey). Along the part of a ray inside a volume, a
//! tentative collision is drawn at distances `-ln ξ / σ̄` against a majorant `σ̄ ≥ σt`, and it is a
//! real one with probability `σt(x) / σ̄`; otherwise the collision is null and the walk goes on.
//! For a uniform volume `σ̄ = σt` and no collision is ever null. For ground fog the segment is
//! cut into chunks over which the density changes by at most a factor `e` (their length is
//! `H / |dz|`), and each chunk's majorant is the density at its lowest point (the density falls
//! with height), so the number of null collisions stays small for a ray at any slope. The
//! volumes are independent Poisson processes, so the first real collision of the air is the
//! nearest of theirs. The grey extinction makes the weight of a ray that goes through without a
//! real collision exactly one: the path is not attenuated, it is scattered with probability
//! `1 - T`. A real collision is a scattering vertex that multiplies the path by the albedo (the
//! absorbed share is the weight lost, so a white medium conserves light, which the energy test
//! measures).
//!
//! **Next-event estimation and MIS.** At a scattering vertex a light is sampled as at a surface
//! ([`crate::light::Lights::sample_selected`]) and weighed against the phase-function sample
//! with the power heuristic, as the lights a BSDF ray finds are, with the density of the phase
//! function as the BSDF's (the phase function is a normalised density that the sampling inverts,
//! so the sample's weight is one). The shadow ray's transmittance through the air comes from
//! **ratio tracking** (Novák et al.): at every tentative collision the estimate is multiplied by
//! `1 - σt(x) / σ̄`; it is unbiased and never zero, and for a uniform volume it is the analytic
//! `exp(-σt d)`. Surfaces' own next-event estimation multiplies by it too.
//!
//! **Random numbers.** Every number is a hashed dimension beyond the Sobol table
//! ([`crate::sampler::volume_dim`]): a scene without volumes draws exactly the numbers it drew
//! before, and nothing here runs for it.
//!
//! **What it does not do.** Volume caustics (light that reaches the air after refracting through
//! a glass, through the photon map): the photons land on surfaces only, so a shaft of light
//! through a glass is the path tracer's alone, noisy. The passes (albedo, normal, depth) look
//! through the air. Inside a solid the air is absent (it is the solid's medium that acts).

use crate::color::Rgb;
use crate::fmath;
use crate::math::{Ray, Vec3};
use crate::sampler::{volume_dim, PixelSampler};

/// Most volumes of a scene (the extra ones of a file are ignored).
pub const MAX_VOLUMES: usize = 4;
/// `Volume::kind`: the same density everywhere inside the box (haze, light shafts).
pub const KIND_UNIFORM: u32 = 0;
/// `Volume::kind`: density that falls off exponentially above `base_z` (ground fog).
pub const KIND_GROUND: u32 = 1;
/// Largest `|g|` of the phase function (the solids' one).
pub const MAX_G: f32 = super::medium::MAX_G;
/// Most tentative collisions drawn for one volume along one segment; past them the segment is
/// taken as clear (a safeguard, never reached by a sensible density).
const MAX_STEPS: u32 = 256;
/// Where the numbers of the free flight, of the light's shadow ray from a scattering vertex and of
/// the shadow rays of a surface start inside the dimensions of one path vertex.
pub const DRAWS_FLIGHT: u32 = 0;
/// See [`DRAWS_FLIGHT`].
pub const DRAWS_LIGHT: u32 = 1024;
/// See [`DRAWS_FLIGHT`].
pub const DRAWS_SURFACE: u32 = 2048;

/// One ambient volume, as the `VOLM` section holds it (units: millimetres).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Volume {
    /// [`KIND_UNIFORM`] or [`KIND_GROUND`].
    pub kind: u32,
    /// Reserved (0).
    pub flags: u32,
    /// The box the medium fills.
    pub min: Vec3,
    /// The far corner of the box.
    pub max: Vec3,
    /// Extinction per millimetre (at `base_z` for ground fog).
    pub sigma_t: f32,
    /// Single-scattering albedo per channel, 0 to 1.
    pub albedo: Rgb,
    /// Henyey–Greenstein anisotropy.
    pub g: f32,
    /// Ground fog: the height the fog lies on, mm.
    pub base_z: f32,
    /// Ground fog: the scale height, mm.
    pub height: f32,
}

impl Volume {
    /// A volume that does something: finite, a positive extinction and a box with volume.
    pub fn is_active(&self) -> bool {
        let finite = [
            self.min.x,
            self.min.y,
            self.min.z,
            self.max.x,
            self.max.y,
            self.max.z,
            self.sigma_t,
            self.g,
            self.base_z,
            self.height,
            self.albedo.r,
            self.albedo.g,
            self.albedo.b,
        ]
        .iter()
        .all(|v| v.is_finite());
        finite
            && self.sigma_t > 0.0
            && self.max.x > self.min.x
            && self.max.y > self.min.y
            && self.max.z > self.min.z
            && (self.kind == KIND_UNIFORM || (self.kind == KIND_GROUND && self.height > 0.0))
    }

    /// The extinction at `p` (zero outside the box is the caller's business).
    #[inline]
    pub fn density(&self, p: Vec3) -> f32 {
        if self.kind == KIND_GROUND {
            if p.z < self.base_z {
                0.0
            } else {
                self.sigma_t * fmath::exp(-(p.z - self.base_z) / self.height)
            }
        } else {
            self.sigma_t
        }
    }

    /// The parameters of `ray` inside the box, within `[lo, hi]`.
    fn clip(&self, ray: &Ray, lo: f32, hi: f32) -> Option<(f32, f32)> {
        clip_box(self.min, self.max, ray, lo, hi)
    }

    /// The end of the chunk that starts at `t` (the density changes by at most a factor `e` in a
    /// chunk of ground fog; a uniform volume is one chunk) and its majorant.
    #[inline]
    fn chunk(&self, ray: &Ray, t: f32, hi: f32) -> (f32, f32) {
        if self.kind != KIND_GROUND {
            return (hi, self.sigma_t);
        }
        let dz = ray.dir.z.abs();
        let end = if dz > 1.0e-9 {
            hi.min(t + self.height / dz)
        } else {
            hi
        };
        let (z0, z1) = (ray.origin.z + ray.dir.z * t, ray.origin.z + ray.dir.z * end);
        let (low, high) = (z0.min(z1), z0.max(z1));
        if high < self.base_z {
            return (end, 0.0);
        }
        (
            end,
            self.sigma_t * fmath::exp(-(low.max(self.base_z) - self.base_z) / self.height),
        )
    }

    /// Delta tracking: the first real collision of `ray` within `[lo, hi]`, if any.
    fn collide(&self, ray: &Ray, lo: f32, hi: f32, draws: &mut Draws<'_>) -> Option<f32> {
        let (mut t, hi) = self.clip(ray, lo, hi)?;
        let mut steps = 0u32;
        while t < hi {
            let (end, majorant) = self.chunk(ray, t, hi);
            if majorant > 0.0 {
                loop {
                    steps += 1;
                    if steps > MAX_STEPS {
                        return None;
                    }
                    let dt = -fmath::ln(1.0 - draws.next()) / majorant;
                    if t + dt >= end {
                        break;
                    }
                    t += dt;
                    // Real with probability σt / σ̄, null otherwise.
                    if draws.next() * majorant < self.density(ray.at(t)) {
                        return Some(t);
                    }
                }
            }
            t = end;
        }
        None
    }

    /// Ratio tracking: the transmittance of the part of `ray` inside the box within `[lo, hi]`.
    fn transmittance(&self, ray: &Ray, lo: f32, hi: f32, draws: &mut Draws<'_>) -> f32 {
        let Some((mut t, hi)) = self.clip(ray, lo, hi) else {
            return 1.0;
        };
        if self.kind != KIND_GROUND {
            return fmath::exp(-self.sigma_t * (hi - t) * ray.dir.length());
        }
        let mut transmittance = 1.0f32;
        let mut steps = 0u32;
        while t < hi {
            let (end, majorant) = self.chunk(ray, t, hi);
            if majorant > 0.0 {
                loop {
                    steps += 1;
                    if steps > MAX_STEPS {
                        return transmittance;
                    }
                    let dt = -fmath::ln(1.0 - draws.next()) / majorant;
                    if t + dt >= end {
                        break;
                    }
                    t += dt;
                    transmittance *= 1.0 - (self.density(ray.at(t)) / majorant).min(1.0);
                    if transmittance < 1.0e-4 {
                        return 0.0;
                    }
                }
            }
            t = end;
        }
        transmittance
    }
}

/// The parameters of `ray` inside the box `min..max`, within `[lo, hi]` (the slab test).
pub(super) fn clip_box(min: Vec3, max: Vec3, ray: &Ray, lo: f32, hi: f32) -> Option<(f32, f32)> {
    let (mut a, mut b) = (lo, hi);
    let o = [ray.origin.x, ray.origin.y, ray.origin.z];
    let d = [ray.dir.x, ray.dir.y, ray.dir.z];
    let (mn, mx) = ([min.x, min.y, min.z], [max.x, max.y, max.z]);
    for k in 0..3 {
        if d[k].abs() < 1.0e-12 {
            if o[k] < mn[k] || o[k] > mx[k] {
                return None;
            }
        } else {
            let inv = 1.0 / d[k];
            let (t0, t1) = ((mn[k] - o[k]) * inv, (mx[k] - o[k]) * inv);
            a = a.max(t0.min(t1));
            b = b.min(t0.max(t1));
        }
    }
    (b > a).then_some((a, b))
}

/// The numbers of one path vertex's volume work, drawn in order from hashed dimensions.
pub struct Draws<'a> {
    sampler: &'a PixelSampler,
    bounce: u32,
    next: u32,
}

impl<'a> Draws<'a> {
    /// The numbers of path vertex `bounce` from the block starting at `start` ([`DRAWS_FLIGHT`],
    /// [`DRAWS_LIGHT`], [`DRAWS_SURFACE`]).
    pub fn new(sampler: &'a PixelSampler, bounce: u32, start: u32) -> Draws<'a> {
        Draws {
            sampler,
            bounce,
            next: start,
        }
    }

    #[inline]
    pub(super) fn next(&mut self) -> f32 {
        let u = self.sampler.get1(volume_dim(self.bounce, self.next));
        self.next += 1;
        u
    }
}

/// What a real collision found.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Event {
    /// Where along the ray (its own parameter).
    pub t: f32,
    /// The albedo and anisotropy of the volume that scattered.
    pub albedo: Rgb,
    /// The anisotropy of the volume that scattered.
    pub g: f32,
}

/// The ambient volumes of a scene, ready to trace.
#[derive(Clone, Debug, PartialEq)]
pub struct VolumeSet {
    volumes: Vec<Volume>,
    /// S6: the baked smoke and steam, heterogeneous grids ([`super::smoke`]).
    grids: Vec<super::smoke::Grid>,
}

impl VolumeSet {
    /// The active volumes of a scene (at most [`MAX_VOLUMES`]), or `None` when there are none:
    /// then no path looks at them.
    pub fn new(volumes: &[Volume]) -> Option<VolumeSet> {
        let volumes: Vec<Volume> = volumes
            .iter()
            .filter(|v| v.is_active())
            .take(MAX_VOLUMES)
            .map(|v| Volume {
                albedo: v.albedo.map(|a| a.clamp(0.0, 1.0)),
                g: v.g.clamp(-MAX_G, MAX_G),
                ..*v
            })
            .collect();
        (!volumes.is_empty()).then_some(VolumeSet {
            volumes,
            grids: Vec::new(),
        })
    }

    /// The air of a scene: its active volumes and the active smoke grids (S6), or `None` when
    /// there is neither: then no path looks at them.
    pub fn build(volumes: &[Volume], smoke: &[super::smoke::GridVolume]) -> Option<VolumeSet> {
        let mut set = VolumeSet::new(volumes).unwrap_or(VolumeSet {
            volumes: Vec::new(),
            grids: Vec::new(),
        });
        set.grids = smoke
            .iter()
            .filter_map(super::smoke::Grid::new)
            .take(super::smoke::MAX_GRIDS)
            .collect();
        (!set.volumes.is_empty() || !set.grids.is_empty()).then_some(set)
    }

    /// The smoke grids.
    pub fn grids(&self) -> &[super::smoke::Grid] {
        &self.grids
    }

    /// The volumes.
    pub fn volumes(&self) -> &[Volume] {
        &self.volumes
    }

    /// The first real collision of `ray` before `t_max` (any distance, or infinity), if any: the
    /// nearest of the volumes'.
    pub fn free_flight(&self, ray: &Ray, t_max: f32, draws: &mut Draws<'_>) -> Option<Event> {
        let mut best: Option<Event> = None;
        for v in &self.volumes {
            let hi = best.map_or(t_max, |e| e.t.min(t_max));
            if let Some(t) = v.collide(ray, 0.0, hi, draws) {
                best = Some(Event {
                    t,
                    albedo: v.albedo,
                    g: v.g,
                });
            }
        }
        for grid in &self.grids {
            let hi = best.map_or(t_max, |e| e.t.min(t_max));
            if let Some(t) = grid.collide(ray, 0.0, hi, draws) {
                best = Some(Event {
                    t,
                    albedo: grid.albedo(),
                    g: grid.g(),
                });
            }
        }
        best
    }

    /// The transmittance of the air along `ray` (a unit direction) for `distance` (or infinity).
    pub fn transmittance(&self, ray: &Ray, distance: f32, draws: &mut Draws<'_>) -> f32 {
        let mut t = 1.0;
        for v in &self.volumes {
            t *= v.transmittance(ray, 0.0, distance, draws);
            if t <= 0.0 {
                return 0.0;
            }
        }
        for grid in &self.grids {
            t *= grid.transmittance(ray, 0.0, distance, draws);
            if t <= 0.0 {
                return 0.0;
            }
        }
        t
    }
}

/// The optical depth of `v` along the unit ray `o + t d` for `t` in `[0, len]`, by the closed form
/// (the tests' reference for the tracking estimators).
#[cfg(test)]
pub(crate) fn optical_depth(v: &Volume, o: Vec3, d: Vec3, len: f32) -> f32 {
    let ray = Ray::new(o, d);
    let Some((a, b)) = v.clip(&ray, 0.0, len) else {
        return 0.0;
    };
    if v.kind != KIND_GROUND {
        return v.sigma_t * (b - a);
    }
    // ∫ σ0 exp(-(z0 + dz s - base) / H) ds, from where z crosses the floor if it does.
    let z = |s: f32| o.z + d.z * s;
    let (mut a, mut b) = (a, b);
    if d.z.abs() < 1.0e-9 {
        return v.density(ray.at(a)) * (b - a);
    }
    let cross = (v.base_z - o.z) / d.z;
    if d.z > 0.0 {
        a = a.max(cross);
    } else {
        b = b.min(cross);
    }
    if b <= a {
        return 0.0;
    }
    let (ea, eb) = (
        (-(z(a) - v.base_z) / v.height).exp(),
        (-(z(b) - v.base_z) / v.height).exp(),
    );
    v.sigma_t * v.height / d.z.abs() * (ea - eb).abs()
}
