//! Light sources prepared for rendering, and their sampling for next-event estimation.
//!
//! * **Rect and disk area lights** (`LGHT.kind` 0 and 1): one-sided emitters facing
//!   `direction`, sampled uniformly by area (density `d² / (A cos θl)` per steradian). Solid-angle
//!   sampling of rectangles (C. Ureña, J. Fajardo and A. King, "An Area-Preserving
//!   Parametrization for Spherical Rectangles", EGSR 2013) would lower the noise of large, close
//!   panels and can replace it later. Radiance is `color * power / (π A)` with the area in m²
//!   (the flux of a Lambertian emitter of `power` watts), times the spread falloff `cos^n θ`
//!   whose intensity halves at `spread_deg / 2`; on-axis radiance does not change with spread.
//!   Lights are transparent: they never occlude anything.
//! * **Sun** (kind 2): a disc of angular diameter `angle_deg`, sampled uniformly inside its cone;
//!   radiance `E / (π sin² θmax)` so that a surface facing it receives `E = power` W/m². An
//!   angle of zero is a delta direction.
//! * **Point and spot lights** (kinds 3 and 4, phase L4): a sphere of diameter `size_x` and
//!   uniform radiance `I / (π r²)`, with the intensity `I = power / 4π` W/sr of an isotropic
//!   source of `power` watts, so that a surface facing it at `d` receives `I / d²` whatever its
//!   size. Sampled uniformly inside the cone of directions it fills (density `1 / (2π (1 −
//!   cos θmax))`); a sphere of no size (or too small to tell from a point at that distance) is a
//!   delta position, `I / d²` with no other technique to find it. A spot is the point light it
//!   would be, masked by the direction from its centre: 1 inside its inner cone, a smoothstep to
//!   0 at the edge of its cone of `spread_deg` (the soft edge is `angle_deg` wide), as the
//!   preview's spot light draws it. Its sphere shows to the camera and in reflections like a
//!   panel does (flags `camera`, `glossy`).
//! * **IES lights** (kind 5, phase L5): the point light or small sphere above, with the intensity
//!   of a photometric profile ([`crate::ies`]) in each direction instead of a cone: the mask is
//!   the profile's candela towards the receiver, seen from the light's centre in its own frame
//!   (`direction` its axis, `up` its horizontal angle 0), over the profile's peak, so it is 1 in
//!   the brightest direction and the light is as bright there as the point light of `power`. The
//!   shape of the file is all that is used of it: its lumens and candela multiplier cancel. The
//!   selection weights need no flux of the file where the light is: the mask at the shading point
//!   is the exact intensity towards it. The static selection (see below) uses it only where it
//!   must: for a light inside the sphere that bounds the scene, whose light goes everywhere the
//!   scene is, its flux, which is the peak flux times the profile's efficiency
//!   ([`crate::ies::IesProfile::efficiency`]); outside it, as for a spot, the intensity towards the
//!   centre of the scene.
//! * **Emissive meshes**: instances whose material is emissive and carries
//!   [`crate::scene::MATERIAL_FLAG_LIGHT`]; triangles are chosen in proportion to their area,
//!   points uniformly on them. Two-sided unless the instance is one-sided. Not an emitter whose
//!   textures change its radiance over the surface (M2b, [`crate::texture`]), nor one whose
//!   program's emission is not a constant (M3b, [`crate::program`]): only the rays that hit it
//!   find it.
//! * **The environment** ([`EnvLight`]), importance sampled.
//!
//! **Which light** (E12). Next-event estimation picks **one** of them per vertex, with a
//! probability proportional to a cheap upper bound of the irradiance each one, unoccluded, can give
//! the vertex `x` that is being shaded ([`Lights::select`]): the flat, one-level case of the light
//! tree of C. Conty Estevez and C. Kulla, "Importance Sampling of Many Lights with Adaptive Tree
//! Splitting" (HPG 2018), whose §4.3 gives the orientation bound (`orientation_bound`). The
//! weight of each light at `x`, all in the same units (W/m², distances in metres):
//!
//! * a point light or a spot: `lum(I) · mask(x) / max(d², r²)`, its intensity over the squared
//!   distance from its centre (never closer than its radius), times the spot's mask, which is
//!   exact (the spot's model masks by the direction from its centre);
//! * a rect or disk: `lum(L) · A · cos θ' / max(d², A)`, with the orientation bound of the
//!   reference: `θ` the angle between the panel's normal and the direction from its centre to
//!   `x`, `θu` the half angle of the panel's bounding sphere seen from `x` (`sin θu = r / d`;
//!   every direction inside it), the spread of the panel's normals `θo = 0` and of its emission
//!   `θe = π/2`, and `θ' = max(0, θ − θo − θu)`; zero only when `θ' ≥ θe`. So a panel that `x`
//!   sees edge on from its centre but not from its rim keeps a chance: no light that can light
//!   `x` from any of its points has probability zero there;
//! * an emissive mesh: the same as a panel from its centroid, with the cone of its front faces'
//!   normals as `θo` and the sphere around the centroid that holds it for `θu`; two-sided, or
//!   closed, it may face `x` from anywhere (`cos θ' = 1`), and it counts once: one side faces `x`;
//! * the sun: `lum(E)`; the environment: `π L̄`, what a uniform world of its mean radiance gives a
//!   surface.
//!
//! Nothing of the size of the light list is stored per vertex: [`Lights::select`] sums the weights
//! and keeps the first few ([`Selection`]), and the pick rebuilds their cumulative distribution
//! entry by entry, with the operations of `build_cdf` and `pick`, up to the light it takes. The
//! cost grows with the number of lights, so this is for two to [`MAX_LOCAL_LIGHTS`] entries (one is
//! chosen for certain either way, with the same bits, and by flux costs nothing); a scene with more
//! uses, everywhere, the static selection of before E12 ([`Lights::select_by_flux`]), by an
//! estimate of the flux each light sends into the scene's bounding sphere (flux and distance for
//! area lights and emitters, `π E` for the sun, `4π² L̄` for the environment; a point light by its
//! flux and distance, a spot as the point light it is when its cone takes in the scene's centre).
//! The shadow catcher keeps that static selection too: its shadow is a ratio of one sample's light
//! (`crate::integrator`), whose value depends on the choice. Light trees (K4) will hang their
//! hierarchy from the same per-point measure.
//!
//! **MIS** needs the probability with which next-event estimation would have chosen a light that
//! a BSDF-sampled ray finds. It is the same function (`Lights::pmf`), evaluated at the same
//! vertex: the one where the ray was sampled (its [`Selection`], carried by [`Scattered`]),
//! also when the ray went on through thin walls and cut-outs before it found the light. Caustic
//! photons ([`crate::caustics`]) are emitted from no vertex and keep choosing their light by flux.
//!
//! A light flagged `LIGHT_FLAG_NO_SHADOW` (L4) lights through everything: its samples say so
//! ([`LightSample::shadow`]) and no shadow ray is traced.
//!
//! **Weights and links** (L8, [`crate::scene::LightLink`]). A light may carry a `diffuse` and a
//! `specular` weight, the parts it lights and the parts that cast its shadow. The *diffuse* weight
//! multiplies what the light gives the diffuse lobe of the surface ([`crate::bsdf::Lobes::Diffuse`],
//! seen through the coat); the *specular* weight everything else the surface scatters: the specular
//! lobes, the coat, the multiple-scattering compensation and what goes through the surface
//! (refraction), so a light reached through glass counts as specular. A particle's forward lobe
//! counts as diffuse; an exit vertex of a medium too. The classification is by the lobe at the last
//! scattering vertex before the light, and it is the same for both techniques: next-event estimation
//! evaluates `kd·f_diffuse + ks·(f_all − f_diffuse)` there, and a BSDF-sampled ray that finds the
//! light afterwards is weighed by `kd·(1 − s) + ks·s` with `s` the share of its sample that went
//! through the specular lobes ([`Receiver`], carried by [`Scattered`]); the product with
//! `f_all·cos/pdf` is the same, so the MIS weights (which keep the probabilities of the whole light)
//! stay consistent and the estimator unbiased. A part the light is not linked to receives nothing from
//! it by either technique: the sample is dropped after the choice of light, so the probabilities do
//! not change. The shadow link is applied to the shadow rays only (`Prepared::shadow_linked`). A light
//! with weights or links sends no caustic photons. The environment and the emissive meshes have
//! neither weights nor links. A scene whose lights have none runs the same code as before, bit for bit.

use crate::color::Rgb;
use crate::environment::EnvLight;
use crate::fmath;
use crate::ies::IesProfile;
use crate::math::{Frame, Ray, Vec3};
use crate::portal::{Portals, Seen, PORTAL_SHARE};
use crate::scene::{
    LightKind, Scene, INSTANCE_ONE_SIDED, LIGHT_FLAG_CAMERA, LIGHT_FLAG_CLEAR_FIELD,
    LIGHT_FLAG_GLOSSY, LIGHT_FLAG_NO_SHADOW, MATERIAL_FLAG_LIGHT,
};
use crate::scene::{LightLink, PartSet};
use crate::warp;
use shaping::Shaper;
use std::sync::Arc;

/// A light without weights or links (L8): [`LightSample::link`] of the lights that have none.
pub const NO_LINK: u32 = u32::MAX;

/// Square millimetres to square metres.
const MM2_TO_M2: f32 = 1.0e-6;
/// Millimetres to metres.
const MM_TO_M: f32 = 1.0e-3;

/// The clear field (L1): the rim of the soft disc a camera sees in place of a panel is this share
/// of the panel's apparent radius wide, measured in angle from the ray's origin. Photographic
/// judgement: the softness of the rim.
pub const CLEAR_FIELD_RIM: f32 = 0.5;
/// The narrowest rim of the clear field, in radians (a quarter of a degree): a light so small or
/// so far that its apparent radius is a few pixels still fades over several, never in one.
pub const CLEAR_FIELD_MIN_RIM: f32 = 0.25 * fmath::DEG_TO_RAD;
/// The most luminance, in the units of radiance (1 is a white card at exposure 0), a camera sees
/// of a light with a clear field: six stops above white, so that a small and very powerful light
/// is a bright disc and not an unbounded one.
pub const CLEAR_FIELD_MAX_RADIANCE: f32 = 64.0;

/// Most lights (entries of the selection: lights, emissive meshes and the environment) chosen
/// per shading point; a scene with more chooses by flux everywhere (the cost of the choice per
/// point grows with the number of lights).
pub const MAX_LOCAL_LIGHTS: usize = 64;

/// Weights a [`Selection`] keeps, so that neither the pick nor the MIS weights of the ray that
/// leaves the vertex compute them again; past them (scenes of more lights) they are computed
/// again where needed, with the same operations.
const KEPT_WEIGHTS: usize = 8;

/// Closest a point light is taken to be for its selection weight, in m² (1 mm): the weight of a
/// light at the shading point itself stays finite.
const MIN_DISTANCE2_M2: f32 = 1.0e-6;

/// The power heuristic with exponent 2 (E. Veach and L. Guibas, "Optimally Combining Sampling
/// Techniques for Monte Carlo Rendering", SIGGRAPH 1995): the weight of a sample drawn with
/// density `pa` against a technique of density `pb`. Written as `1 / (1 + (pb/pa)²)` so that
/// huge densities (near-mirror lobes) cannot overflow.
#[inline]
pub fn power_heuristic(pa: f32, pb: f32) -> f32 {
    if !positive(pa) {
        return 0.0;
    }
    let r = pb / pa;
    1.0 / (1.0 + r * r)
}

/// `x > 0`, false for NaN: the guard against degenerate (zero, negative or NaN) quantities.
#[inline]
fn positive(x: f32) -> bool {
    x > 0.0
}

/// A sum of selection weights that a probability can be divided by: positive and finite.
#[inline]
fn usable(total: f32) -> bool {
    total > 0.0 && total.is_finite()
}

/// Shape of an area light in its own frame.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) enum AreaShape {
    /// Half extents along the frame's x and y axes.
    Rect { half_x: f32, half_y: f32 },
    /// Radius in the frame's xy plane.
    Disk { radius: f32 },
}

/// A rect or disk light.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct AreaLight {
    pub(crate) shape: AreaShape,
    pub(crate) centre: Vec3,
    /// `z` is the emission normal, `x` and `y` the rectangle's axes.
    pub(crate) frame: Frame,
    /// Area in scene units (mm²).
    pub(crate) area: f32,
    /// Radiance along the normal.
    pub(crate) radiance: Rgb,
    /// Spread falloff exponent (0: Lambertian).
    pub(crate) exponent: f32,
    pub(crate) glossy: bool,
    camera: bool,
    /// The camera sees a soft disc, not the panel (`LIGHT_FLAG_CLEAR_FIELD`, L1).
    clear_field: bool,
    /// Its profile and gobo (L11), when it has any: it then sends no caustic photons.
    shaper: Option<Shaper>,
    shadow: bool,
    /// Its entry in the selection.
    entry: u32,
    pub(crate) group: u8,
    /// Its weights and links (L8): an index of [`Lights::links`], or [`NO_LINK`].
    pub(crate) link: u32,
    /// Selection weight before distance and orientation: `lum(L) · A` (A in m²), its on-axis
    /// intensity.
    base: f32,
    /// Radius of the sphere that bounds the panel, around its centre (mm).
    bound: f32,
}

/// The `cos^n` exponent whose intensity halves at `spread_deg / 2` (0 for 180 degrees or more).
pub fn spread_exponent(spread_deg: f32) -> f32 {
    if spread_deg >= 180.0 {
        return 0.0;
    }
    let half = 0.5 * spread_deg.max(1.0) * fmath::DEG_TO_RAD;
    -1.0 / fmath::log2(fmath::cos(half))
}

/// The orthonormal frame of a light: `z` along `normal`, `y` as close to `up` as possible.
fn light_frame(normal: Vec3, up: Vec3) -> Frame {
    let z = normal.normalize();
    let y = (up - z * z.dot(up)).normalize();
    if y.length_squared() < 0.5 {
        return Frame::from_normal(z);
    }
    Frame {
        x: y.cross(z),
        y,
        z,
    }
}

/// The orientation bound of Conty Estevez and Kulla (HPG 2018, §4.3) for an emitter whose normals
/// lie within `θo` of `axis` (`cos_sin_o` = `(cos θo, sin θo)`), that emits within `θe = π/2` of
/// its normals, inside a sphere of radius `bound` (mm) around its centre: an upper bound on the
/// cosine between an emitting normal and the direction from its point to `x`, `cos θ'` with `θ' =
/// max(0, θ − θo − θu)`, zero when `θ' ≥ θe`. `θ` is the angle between `axis` and the direction
/// from the centre to `x`, `θu` the half angle of the bounding sphere seen from `x` (`sin θu = r /
/// d`; inside it, any direction). `v` is `x` minus the centre and `d2` its squared length. Dot
/// products and square roots only: the angles add and subtract through `cos(a ± b) = cos a cos b ∓
/// sin a sin b`.
#[inline]
fn orientation_bound(v: Vec3, d2: f32, axis: Vec3, cos_sin_o: (f32, f32), bound: f32) -> f32 {
    if d2 <= bound * bound {
        return 1.0; // inside its bounding sphere: any direction
    }
    let (cos_o, sin_o) = cos_sin_o;
    let inv_d = 1.0 / d2.sqrt();
    let sin_u = bound * inv_d;
    let cos_u = (1.0 - sin_u * sin_u).max(0.0).sqrt();
    // θs = θo + θu, every direction when it reaches π.
    let cos_s = cos_o * cos_u - sin_o * sin_u;
    let sin_s = sin_o * cos_u + cos_o * sin_u;
    if sin_s < 0.0 {
        return 1.0;
    }
    let cos_t = v.dot(axis) * inv_d;
    if cos_t >= cos_s {
        return 1.0; // θ ≤ θo + θu: some normal may point straight at x
    }
    let sin_t = (1.0 - cos_t * cos_t).max(0.0).sqrt();
    (cos_t * cos_s + sin_t * sin_s).max(0.0)
}

impl AreaLight {
    /// L11: the factor of its profile and gobo for light leaving the point `p` of the panel in
    /// the direction `w` (unit, away from the panel); 1 for a light without them.
    #[inline]
    fn shaping(&self, p: Vec3, w: Vec3) -> f32 {
        let Some(s) = &self.shaper else { return 1.0 };
        let q = p - self.centre;
        let (px, py) = (q.dot(self.frame.x), q.dot(self.frame.y));
        let wz = w.dot(self.frame.z);
        if !positive(wz) {
            return 0.0;
        }
        let m = match self.shape {
            AreaShape::Rect { half_x, half_y } => (px.abs() / half_x).max(py.abs() / half_y),
            AreaShape::Disk { radius } => (px * px + py * py).sqrt() / radius,
        };
        s.panel(px, py, m, w.dot(self.frame.x), w.dot(self.frame.y), wz)
    }

    /// The radiance leaving the point `p` of the panel in the direction `w` (unit, away from it;
    /// `cos` from the normal): [`AreaLight::radiance_at`] times the profile and gobo.
    #[inline]
    pub(crate) fn emission(&self, p: Vec3, w: Vec3, cos: f32) -> Rgb {
        let le = self.radiance_at(cos);
        if self.shaper.is_none() {
            le
        } else {
            le * self.shaping(p, w)
        }
    }

    /// Radiance leaving at angle `cos` from the normal.
    #[inline]
    pub(crate) fn radiance_at(&self, cos: f32) -> Rgb {
        if self.exponent == 0.0 {
            self.radiance
        } else {
            self.radiance * fmath::powf(cos, self.exponent)
        }
    }

    /// What a camera ray (or one that went straight through glass) sees of this light where it
    /// crosses the face at `t` with `cos` from the normal: the panel's radiance; for a light with a
    /// clear field, [`AreaLight::clear_field_radiance`].
    #[inline]
    fn seen(&self, ray: &Ray, t: f32, cos: f32) -> Rgb {
        if self.clear_field {
            self.clear_field_radiance(ray, t, cos)
        } else {
            self.emission(ray.at(t), -ray.dir, cos)
        }
    }

    /// The clear field (L1): the soft disc a camera sees where it would see the panel.
    ///
    /// The disc is the ellipse inscribed in the panel (the disk itself for a disk) in *window
    /// coordinates*, the panel's own `(x, y)`, so it never reaches an edge, whatever the angle
    /// the panel is seen from. Its rim is a smootherstep (zero first and second derivative at both
    /// ends: no visible edge) that is `CLEAR_FIELD_RIM` of the panel's apparent radius wide,
    /// **in angle** from the ray's origin and no less than [`CLEAR_FIELD_MIN_RIM`]: the apparent
    /// radius is `atan(r / d)`, `r` the radius of the disc (`√(hx · hy)`, the equal-area radius of
    /// the ellipse) and `d` the distance of the panel's centre. The angular distance `a` from the ray to the rim is the first-order one, `(1 −
    /// s) / |∇θ s|` with `s` the normalised radius in the window and `∇θ s` its gradient with
    /// respect to the direction of the ray: seen at a grazing angle the panel is narrow, the
    /// gradient large, and the whole disc a soft glow that never reaches its full radiance, never
    /// a thin bright strip with edges. The radiance is the panel's, bounded in luminance by
    /// [`CLEAR_FIELD_MAX_RADIANCE`], times that falloff. Reflections and the light's emission are
    /// not touched.
    fn clear_field_radiance(&self, ray: &Ray, t: f32, cos: f32) -> Rgb {
        let w = self.clear_field_weight(ray, t);
        if w <= 0.0 {
            return Rgb::BLACK;
        }
        let le = self.emission(ray.at(t), -ray.dir, cos);
        let lum = le.luminance();
        let bound = if lum > CLEAR_FIELD_MAX_RADIANCE {
            CLEAR_FIELD_MAX_RADIANCE / lum
        } else {
            1.0
        };
        le * (w * bound)
    }

    /// The falloff of the clear field at the point `ray` meets the panel at `t`: 1 inside the
    /// core, 0 at and past the rim of the disc ([`AreaLight::clear_field_radiance`]).
    pub(crate) fn clear_field_weight(&self, ray: &Ray, t: f32) -> f32 {
        let (half_x, half_y) = match self.shape {
            AreaShape::Rect { half_x, half_y } => (half_x, half_y),
            AreaShape::Disk { radius } => (radius, radius),
        };
        let q = ray.at(t) - self.centre;
        let (u, v) = (q.dot(self.frame.x) / half_x, q.dot(self.frame.y) / half_y);
        let s2 = u * u + v * v;
        if s2 >= 1.0 {
            return 0.0;
        }
        let s = s2.sqrt();
        // The gradient of the normalised radius in the plane of the panel (the disc's own axis at
        // its centre, where it has no direction).
        let grad = if s > 1.0e-6 {
            (self.frame.x * (u / half_x) + self.frame.y * (v / half_y)) * (1.0 / s)
        } else {
            self.frame.x * (1.0 / half_x)
        };
        // Moving the ray by an angle moves the point by `t (e − d (n·e) / (n·d))` for each unit
        // direction `e` across it: the gradient with respect to the direction is `t` times the
        // length of `grad + n k` with `k = −(grad·d) / (n·d)`.
        let n = self.frame.z;
        let k = -grad.dot(ray.dir) / n.dot(ray.dir);
        let per_radian = t * (grad + n * k).length();
        let to_rim = if per_radian > 0.0 {
            (1.0 - s) / per_radian
        } else {
            f32::INFINITY
        };
        let distance = (self.centre - ray.origin).length().max(1.0e-6);
        let radius = (half_x * half_y).sqrt();
        let rim = (CLEAR_FIELD_RIM * fmath::atan(radius / distance)).max(CLEAR_FIELD_MIN_RIM);
        let x = (to_rim / rim).clamp(0.0, 1.0);
        x * x * x * (x * (6.0 * x - 15.0) + 10.0)
    }

    pub(crate) fn sample_point(&self, u: (f32, f32)) -> Vec3 {
        let (x, y) = match self.shape {
            AreaShape::Rect { half_x, half_y } => {
                ((2.0 * u.0 - 1.0) * half_x, (2.0 * u.1 - 1.0) * half_y)
            }
            AreaShape::Disk { radius } => {
                let (x, y) = warp::concentric_disk(u);
                (x * radius, y * radius)
            }
        };
        self.centre + self.frame.x * x + self.frame.y * y
    }

    /// Where `ray` (unit direction) crosses the emitting face before `t_max`: `(t, cos θl)`.
    fn intersect(&self, ray: &Ray, t_max: f32) -> Option<(f32, f32)> {
        let n = self.frame.z;
        let denom = ray.dir.dot(n);
        if denom >= 0.0 {
            return None; // parallel or seen from the back
        }
        let t = (self.centre - ray.origin).dot(n) / denom;
        if !(t > ray.t_min && t < t_max) {
            return None;
        }
        let q = ray.at(t) - self.centre;
        let (x, y) = (q.dot(self.frame.x), q.dot(self.frame.y));
        let inside = match self.shape {
            AreaShape::Rect { half_x, half_y } => x.abs() <= half_x && y.abs() <= half_y,
            AreaShape::Disk { radius } => x * x + y * y <= radius * radius,
        };
        inside.then_some((t, -denom))
    }

    /// [`orientation_bound`] of a flat emitter (`θo = 0`): `v` is `x` minus the centre, `d2` its
    /// squared length (mm²).
    #[inline]
    fn orientation(&self, v: Vec3, d2: f32) -> f32 {
        orientation_bound(v, d2, self.frame.z, (1.0, 0.0), self.bound)
    }

    /// Selection weight at `x`: `lum(L) · A · cos θ' / max(d², A)`.
    #[inline]
    fn weight(&self, x: Vec3) -> f32 {
        let v = x - self.centre;
        let d2 = v.length_squared();
        let orientation = self.orientation(v, d2);
        if orientation <= 0.0 {
            return 0.0;
        }
        self.base * orientation / (d2.max(self.area) * MM2_TO_M2)
    }
}

/// A sun.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct SunLight {
    /// `z` points at the sun.
    pub(crate) frame: Frame,
    cos_max: f32,
    pub(crate) one_minus_cos_max: f32,
    pub(crate) solid_angle: f32,
    /// Radiance of the disc; for a delta sun, the irradiance.
    pub(crate) radiance: Rgb,
    pub(crate) delta: bool,
    pub(crate) glossy: bool,
    camera: bool,
    shadow: bool,
    entry: u32,
    pub(crate) group: u8,
    pub(crate) link: u32,
    /// Selection weight, the same everywhere: `lum(E)`, the irradiance it gives a surface facing it.
    base: f32,
}

impl SunLight {
    fn contains(&self, dir: Vec3) -> bool {
        !self.delta && dir.dot(self.frame.z) >= self.cos_max
    }
}

/// Below this `1 − cos θmax` a sphere light is a point: its cone of directions is too narrow to
/// sample (f32) and its radiance too large to matter apart from its intensity.
const POINT_CONE: f32 = 1.0e-7;

/// A point light or a spot (kinds 3 and 4): a sphere of uniform radiance, a spot's masked by
/// the direction from its centre.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct SphereLight {
    pub(crate) centre: Vec3,
    /// Scene units (mm); 0 is a point.
    pub(crate) radius: f32,
    /// W/sr: `power / 4π`.
    pub(crate) intensity: Rgb,
    /// Radiance of the sphere's surface: `intensity / (π r²)`, r in metres (0 for a point).
    pub(crate) radiance: Rgb,
    /// A spot's axis and the cosines of the edge of its cone and of its inner cone; a point
    /// light has `cos_outer` below -1 (no mask).
    axis: Vec3,
    cos_outer: f32,
    cos_inner: f32,
    /// An IES light's profile and frame (L5): its mask is the profile's share of its peak towards
    /// the receiver.
    ies: Option<IesShape>,
    /// A spot's hot centre and gobo (L11) and the frame (`z` the axis) the gobo is projected in.
    shaper: Option<(Shaper, Frame)>,
    glossy: bool,
    camera: bool,
    shadow: bool,
    entry: u32,
    pub(crate) group: u8,
    pub(crate) link: u32,
    /// Selection weight before the mask and the distance: `lum(I)`.
    base: f32,
    /// Squared radius in m², at least [`MIN_DISTANCE2_M2`]: the closest its weight takes it.
    near2: f32,
}

/// The direction-dependent part of an IES light (L5).
#[derive(Clone, Debug, PartialEq)]
struct IesShape {
    profile: Arc<IesProfile>,
    /// `z` the light's axis (vertical angle 0), `y` its horizontal angle 0: [`crate::ies`].
    frame: Frame,
}

impl SphereLight {
    /// G15: the light sends caustic photons ([`crate::caustics`]): glossy, without weights or
    /// links (L8) and without a profile or a gobo (L11), as an area light.
    pub(crate) fn sends_photons(&self) -> bool {
        self.glossy && self.link == NO_LINK && self.shaper.is_none()
    }

    /// How much of its light reaches `x`: 1 for a point light; for a spot a smoothstep from 0 at
    /// the edge of its cone to 1 at its inner cone, by the direction from its centre to `x`; for an
    /// IES light the share of its peak intensity the profile gives in that direction.
    pub(crate) fn mask(&self, x: Vec3) -> f32 {
        if let Some(ies) = &self.ies {
            let d = x - self.centre;
            let len2 = d.length_squared();
            if !positive(len2) {
                return 0.0;
            }
            return ies.profile.shape(ies.frame.to_local(d / len2.sqrt()));
        }
        if self.cos_outer < -1.0 {
            return 1.0;
        }
        let d = x - self.centre;
        let len2 = d.length_squared();
        if !positive(len2) {
            return 0.0;
        }
        let c = d.dot(self.axis) / len2.sqrt();
        let edge = if c <= self.cos_outer {
            return 0.0;
        } else if c >= self.cos_inner {
            1.0
        } else {
            let t = (c - self.cos_outer) / (self.cos_inner - self.cos_outer);
            t * t * (3.0 - 2.0 * t)
        };
        match &self.shaper {
            None => edge,
            Some((s, frame)) => {
                let l = frame.to_local(d / len2.sqrt());
                edge * s.spot((1.0 - c) / (1.0 - self.cos_outer), l.x, l.y, l.z)
            }
        }
    }

    /// `1 − cos θmax` of the cone of directions the sphere fills seen from `dist2` (mm²) away;
    /// None from inside it, and below [`POINT_CONE`] (a point) zero.
    fn cone(&self, dist2: f32) -> Option<f32> {
        let r2 = self.radius * self.radius;
        if !positive(dist2 - r2) {
            return None;
        }
        let sin2 = r2 / dist2;
        let omc = sin2 / (1.0 + (1.0 - sin2).max(0.0).sqrt());
        Some(if omc < POINT_CONE { 0.0 } else { omc })
    }

    /// Where `ray` (unit direction) meets the sphere from outside before `t_max`.
    fn intersect(&self, ray: &Ray, t_max: f32) -> Option<f32> {
        if !positive(self.radius) {
            return None;
        }
        let oc = ray.origin - self.centre;
        let r2 = self.radius * self.radius;
        if oc.length_squared() <= r2 {
            return None; // from inside
        }
        let b = oc.dot(ray.dir);
        // The distance from the centre to the line, without the cancellation of b² − c.
        let disc = r2 - (oc - ray.dir * b).length_squared();
        if disc < 0.0 {
            return None;
        }
        let t = -b - disc.sqrt();
        (t > ray.t_min && t < t_max).then_some(t)
    }

    /// Selection weight at `x`: `lum(I) · mask(x) / max(d², r²)`.
    #[inline]
    fn weight(&self, x: Vec3) -> f32 {
        let mask = self.mask(x);
        if mask <= 0.0 {
            return 0.0;
        }
        let d2 = (x - self.centre).length_squared() * MM2_TO_M2;
        self.base * mask / d2.max(self.near2)
    }
}

/// An emissive instance sampled as an area light.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct MeshEmitter {
    /// World-space corners of each triangle.
    pub(crate) corners: Vec<[Vec3; 3]>,
    /// Unit normal of each triangle (winding order: the front face).
    pub(crate) normals: Vec<Vec3>,
    /// Cumulative area fractions.
    pub(crate) cdf: Vec<f32>,
    /// Total area (mm²).
    pub(crate) area: f32,
    pub(crate) radiance: Rgb,
    pub(crate) two_sided: bool,
    entry: u32,
    pub(crate) group: u8,
    /// Area-weighted centre of its triangles.
    centroid: Vec3,
    /// Radius of the sphere around the centroid that holds it (mm).
    bound: f32,
    /// The cone of its front faces' normals: axis and `(cos θo, sin θo)`; `cos θo = −1` (any
    /// direction) for a two-sided emitter, or a closed one.
    axis: Vec3,
    cos_sin_o: (f32, f32),
    /// Selection weight before distance and orientation: `lum(L) · A` (A in m²; one side faces x
    /// at a time, so a two-sided emitter counts once).
    base: f32,
}

impl MeshEmitter {
    /// Selection weight at `x`: `lum(L) · A · cos θ' / max(d², A)` from its centroid, with the
    /// cone of its normals for [`orientation_bound`].
    #[inline]
    fn weight(&self, x: Vec3) -> f32 {
        let v = x - self.centroid;
        let d2 = v.length_squared();
        let orientation = if self.cos_sin_o.0 <= -1.0 {
            1.0
        } else {
            orientation_bound(v, d2, self.axis, self.cos_sin_o, self.bound)
        };
        if orientation <= 0.0 {
            return 0.0;
        }
        self.base * orientation / (d2.max(self.area) * MM2_TO_M2)
    }
}

/// One entry of the light selection distribution.
#[derive(Clone, Copy, Debug, PartialEq)]
enum LightRef {
    Area(u32),
    Sun(u32),
    Sphere(u32),
    Mesh(u32),
    Environment,
}

/// A light sample for next-event estimation.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct LightSample {
    /// Unit direction from the shading point towards the light.
    pub wi: Vec3,
    /// Distance to the sampled point (infinite for the sun and the environment).
    pub distance: f32,
    /// Radiance arriving along `-wi` (for a delta sun: the irradiance).
    pub radiance: Rgb,
    /// Density per steradian of this sample, light selection included (for a delta sun: the
    /// selection probability).
    pub pdf: f32,
    /// A delta direction: no other technique can find it, so no MIS.
    pub delta: bool,
    /// The light lights every lobe and BSDF sampling can find it (MIS applies); otherwise it
    /// lights the diffuse lobe only and its weight is one.
    pub glossy: bool,
    /// The light also sends caustic photons ([`crate::caustics`]): a glossy area light or sun,
    /// or an emissive mesh; not the environment, nor a point light or a spot (L4).
    pub photon: bool,
    /// The light casts shadows: a shadow ray decides whether the sample arrives. Without it
    /// (`LIGHT_FLAG_NO_SHADOW`, L4) it always does.
    pub shadow: bool,
    /// Its light group (K8, [`crate::scene::LightGroups`]).
    pub group: u8,
    /// Its weights and links (L8, [`Lights::weights`], [`Lights::lights_part`],
    /// [`Lights::shadow_set`]): [`NO_LINK`] for a light with none.
    pub link: u32,
}

/// Light selection at one shading vertex ([`Lights::select`]): the vertex, the sum of the weights
/// of every light seen from it and the first few of them, which is all a choice and its
/// probabilities need (the cumulative distribution is rebuilt entry by entry when a light is
/// picked, so nothing of the size of the light list is written per vertex). The BSDF-sampled ray that leaves the vertex
/// carries it ([`Scattered`]), so the MIS weights of whatever it finds use the probabilities
/// next-event estimation used there; only [`Lights::select`] and [`Lights::select_by_flux`] make
/// one.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Selection {
    point: Vec3,
    /// Sum of the weights at `point` (0 with the static selection).
    total: f32,
    /// Chosen by the static distribution (by flux), not per point.
    by_flux: bool,
    /// The weights of the first [`KEPT_WEIGHTS`] entries at `point`.
    weights: [f32; KEPT_WEIGHTS],
}

/// A BSDF-sampled ray, for the MIS weights of the lights it finds: its density per steradian and
/// the selection at the vertex it was sampled at (where it went on straight through thin walls
/// and cut-outs, still that vertex).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Scattered<'a> {
    /// Density per steradian of the BSDF sample.
    pub pdf: f32,
    /// The light selection at the vertex it left.
    pub from: &'a Selection,
    /// What the vertex it left was (L8): the part that receives the light, and the share of the
    /// sample that its specular lobes gave.
    pub receiver: Receiver,
}

/// L8: the vertex a BSDF-sampled ray left, as far as the weights and links of the lights it may
/// find care: which part it is on and how specular the scattering was.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Receiver {
    /// The part is known; else no link applies and the light is weighed as diffuse.
    pub known: bool,
    /// The instance (`None`: the studio floor).
    pub part: Option<u32>,
    /// Per channel, the share of what the sample scattered that came from the specular lobes
    /// (everything but the diffuse lobe, transmission included).
    pub specular: Rgb,
}

impl Receiver {
    /// No vertex: nothing is linked and the light counts as diffuse.
    pub const UNKNOWN: Receiver = Receiver {
        known: false,
        part: None,
        specular: Rgb::BLACK,
    };
}

/// L8: what a light of weights `diffuse` and `specular` gives of what arrives from it, when
/// `specular` of it goes through the specular lobes.
#[inline]
pub fn mix_lobes(diffuse: f32, specular: f32, share: Rgb) -> Rgb {
    if diffuse == specular {
        return Rgb::splat(diffuse);
    }
    let one = |s: f32| diffuse * (1.0 - s) + specular * s;
    Rgb::new(one(share.r), one(share.g), one(share.b))
}

/// Which techniques may find a light (tests of the estimators): both, weighted by MIS, as
/// rendering always does, or one of them alone.
#[cfg(test)]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Techniques {
    Mis,
    LightsOnly,
    BsdfOnly,
}

/// Every light of a scene, ready for sampling.
#[derive(Clone, Debug, PartialEq)]
pub struct Lights {
    pub(crate) areas: Vec<AreaLight>,
    pub(crate) suns: Vec<SunLight>,
    pub(crate) spheres: Vec<SphereLight>,
    pub(crate) meshes: Vec<MeshEmitter>,
    env: EnvLight,
    /// The environment's entry, when it is one.
    env_entry: Option<u32>,
    /// Selection weight of the environment, the same everywhere: `π L̄`, the irradiance a uniform
    /// world of its mean radiance gives a surface.
    env_base: f32,
    /// The environment's light group (K8).
    env_group: u8,
    /// K4: the portals the environment's samples are drawn through ([`crate::portal`]); none
    /// without a portal or with a black environment.
    portals: Option<Box<Portals>>,
    entries: Vec<LightRef>,
    /// Cumulative selection probabilities of `entries` by flux (the last one is exactly 1): the
    /// static selection, for scenes of more than [`MAX_LOCAL_LIGHTS`] entries.
    cdf: Vec<f32>,
    /// The probability of each entry in `cdf`: its bucket's width.
    flux_pmf: Vec<f32>,
    /// Lights are chosen per shading point (from two to [`MAX_LOCAL_LIGHTS`] entries); otherwise
    /// by the static `cdf`, everywhere.
    pub(crate) per_point: bool,
    /// Emitter index of each instance, if it is one.
    instance_emitter: Vec<Option<u32>>,
    /// The lights a camera ray sees (O3a: the lens's filters connect to them), in the order of
    /// [`Lights::camera_lights`].
    camera: Vec<CameraLight>,
    /// The weights and links (L8) of the lights that have any, by [`NO_LINK`]-excluded index.
    links: Vec<LightLink>,
    #[cfg(test)]
    pub(crate) techniques: Techniques,
}

/// A light a camera ray can see: an area light or a sphere flagged `camera`, with the sphere
/// that bounds it (O3a, the connection of the lens's effect filters to the lights).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct CameraLight {
    /// The centre of its bounding sphere.
    pub centre: Vec3,
    /// The radius of its bounding sphere.
    pub radius: f32,
    /// A sphere light (else an area light), and its index there.
    sphere: bool,
    index: u32,
}

/// The lights a camera ray can see, by their bounding spheres: the area lights flagged `camera`
/// and the sphere lights flagged `camera` with a size (O3a).
fn camera_lights_of(areas: &[AreaLight], spheres: &[SphereLight]) -> Vec<CameraLight> {
    let mut camera = Vec::new();
    for (i, a) in areas.iter().enumerate() {
        if a.camera {
            let radius = match a.shape {
                AreaShape::Rect { half_x, half_y } => (half_x * half_x + half_y * half_y).sqrt(),
                AreaShape::Disk { radius } => radius,
            };
            camera.push(CameraLight {
                centre: a.centre,
                radius,
                sphere: false,
                index: i as u32,
            });
        }
    }
    for (i, l) in spheres.iter().enumerate() {
        if l.camera && positive(l.radius) {
            camera.push(CameraLight {
                centre: l.centre,
                radius: l.radius,
                sphere: true,
                index: i as u32,
            });
        }
    }
    camera
}

/// Index of the bucket of a CDF that holds `u`, and `u` rescaled to `[0, 1)` inside it.
pub(crate) fn pick(cdf: &[f32], u: f32) -> (usize, f32) {
    let i = cdf
        .partition_point(|&c| c <= u)
        .min(cdf.len().saturating_sub(1));
    let lo = if i == 0 { 0.0 } else { cdf[i - 1] };
    let width = cdf[i] - lo;
    let rest = if width > 0.0 {
        ((u - lo) / width).clamp(0.0, 0.999_999_94)
    } else {
        0.0
    };
    (i, rest)
}

/// Cumulative, normalised version of `weights` (the last entry exactly 1), or empty when they
/// sum to zero.
pub(crate) fn build_cdf(weights: &[f32]) -> Vec<f32> {
    let total: f32 = weights.iter().sum();
    if !(total > 0.0 && total.is_finite()) {
        return Vec::new();
    }
    let mut acc = 0.0;
    let mut cdf: Vec<f32> = weights
        .iter()
        .map(|&w| {
            acc += w;
            acc / total
        })
        .collect();
    if let Some(last) = cdf.last_mut() {
        *last = 1.0;
    }
    cdf
}

impl Lights {
    /// Prepares the lights of `scene`.
    pub fn new(scene: &Scene) -> Lights {
        let bounds = scene.bounds();
        let (centre, radius) = if bounds.is_empty() {
            (Vec3::ZERO, 1000.0)
        } else {
            (
                bounds.centroid(),
                (0.5 * (bounds.max - bounds.min).length()).max(1.0),
            )
        };
        let radius_m = radius * MM_TO_M;
        // The arms below name the radius of a light `radius` too.
        let scene_radius = radius;
        // The static selection: share of an emitter's flux that reaches the bounding sphere,
        // over R².
        let reach = |p: Vec3, normal: Option<Vec3>| -> f32 {
            let to_centre = centre - p;
            let d = to_centre.length() * MM_TO_M;
            let facing =
                normal.map_or(1.0, |n| 0.05 + 0.95 * n.dot(to_centre.normalize()).max(0.0));
            let d = d.max(radius_m);
            facing / (d * d)
        };

        let mut areas = Vec::new();
        let mut suns = Vec::new();
        let mut spheres = Vec::new();
        let mut weights = Vec::new();
        let mut entries = Vec::new();
        let mut links: Vec<LightLink> = Vec::new();
        for (i, light) in scene.lights.iter().enumerate() {
            let group = scene.light_group(i);
            // L8: its weights and links, when it has any.
            let link = match scene.light_link(i) {
                Some(l) => {
                    links.push(l.clone());
                    (links.len() - 1) as u32
                }
                None => NO_LINK,
            };
            let glossy = light.flags & LIGHT_FLAG_GLOSSY != 0;
            let camera = light.flags & LIGHT_FLAG_CAMERA != 0;
            let shadow = light.flags & LIGHT_FLAG_NO_SHADOW == 0;
            let power = light.power.max(0.0);
            let entry = entries.len() as u32;
            match light.kind {
                LightKind::Rect | LightKind::Disk => {
                    let shape = if light.kind == LightKind::Rect {
                        AreaShape::Rect {
                            half_x: 0.5 * light.size_x.abs(),
                            half_y: 0.5 * light.size_y.abs(),
                        }
                    } else {
                        AreaShape::Disk {
                            radius: 0.5 * light.size_x.abs(),
                        }
                    };
                    let (area, bound) = match shape {
                        AreaShape::Rect { half_x, half_y } => (
                            4.0 * half_x * half_y,
                            (half_x * half_x + half_y * half_y).sqrt(),
                        ),
                        AreaShape::Disk { radius } => (fmath::PI * radius * radius, radius),
                    };
                    let frame = light_frame(light.direction, light.up);
                    if !positive(area) || frame.z.length_squared() < 0.5 {
                        continue;
                    }
                    let shape_extent = shape;
                    let color = light.color.map(|v| v.max(0.0));
                    let radiance = color * (power / (fmath::PI * area * MM2_TO_M2));
                    let exponent = spread_exponent(light.spread_deg);
                    let flux = color.luminance() * power * 2.0 / (exponent + 2.0);
                    if !positive(flux) {
                        continue;
                    }
                    weights.push(flux * reach(light.position, Some(frame.z)));
                    entries.push(LightRef::Area(areas.len() as u32));
                    areas.push(AreaLight {
                        shape,
                        centre: light.position,
                        frame,
                        area,
                        radiance,
                        exponent,
                        glossy,
                        camera,
                        clear_field: camera && light.flags & LIGHT_FLAG_CLEAR_FIELD != 0,
                        shaper: scene.light_shape(i).map(|shape| {
                            let rc = match shape_extent {
                                AreaShape::Rect { half_x, half_y } => half_x.max(half_y),
                                AreaShape::Disk { radius } => radius,
                            };
                            Shaper::new(shape, &scene.images, rc)
                        }),
                        shadow,
                        entry,
                        group,
                        link,
                        base: radiance.luminance() * area * MM2_TO_M2,
                        bound,
                    });
                }
                LightKind::Sun => {
                    let to_sun = -light.direction.normalize();
                    if to_sun.length_squared() < 0.5 {
                        continue;
                    }
                    let half =
                        (0.5 * light.angle_deg.max(0.0) * fmath::DEG_TO_RAD).min(fmath::FRAC_PI_2);
                    let color = light.color.map(|v| v.max(0.0));
                    let irradiance = color * power;
                    if !positive(irradiance.luminance()) {
                        continue;
                    }
                    let delta = half < 1.0e-5;
                    let s = fmath::sin(0.5 * half);
                    let one_minus_cos_max = 2.0 * s * s;
                    let sin_max = fmath::sin(half);
                    let radiance = if delta {
                        irradiance
                    } else {
                        irradiance * (1.0 / (fmath::PI * sin_max * sin_max))
                    };
                    weights.push(fmath::PI * irradiance.luminance());
                    entries.push(LightRef::Sun(suns.len() as u32));
                    suns.push(SunLight {
                        frame: Frame::from_normal(to_sun),
                        cos_max: 1.0 - one_minus_cos_max,
                        one_minus_cos_max,
                        solid_angle: fmath::TAU * one_minus_cos_max,
                        radiance,
                        delta,
                        glossy,
                        camera,
                        shadow,
                        entry,
                        group,
                        link,
                        base: irradiance.luminance(),
                    });
                }
                LightKind::Point | LightKind::Spot | LightKind::Ies => {
                    let color = light.color.map(|v| v.max(0.0));
                    let intensity = color * (power / (4.0 * fmath::PI));
                    let radius = 0.5 * light.size_x.abs();
                    let radius = if radius.is_finite() { radius } else { 0.0 };
                    // L5: an IES light is a point light masked by its profile, in the frame of its
                    // axis and its `up`; one without a profile, or without an axis, is no light.
                    let ies = if light.kind == LightKind::Ies {
                        let Some(profile) = &light.ies else { continue };
                        let frame = light_frame(light.direction, light.up);
                        if frame.z.length_squared() < 0.5 {
                            continue;
                        }
                        Some(IesShape {
                            profile: Arc::clone(profile),
                            frame,
                        })
                    } else {
                        None
                    };
                    let (axis, cos_outer, cos_inner) = if light.kind == LightKind::Spot {
                        let axis = light.direction.normalize();
                        if axis.length_squared() < 0.5 {
                            continue;
                        }
                        let half = 0.5 * light.spread_deg.clamp(1.0, 180.0) * fmath::DEG_TO_RAD;
                        let soft = light.angle_deg.max(0.0) * fmath::DEG_TO_RAD;
                        let inner = (half - soft).max(0.0);
                        (axis, fmath::cos(half), fmath::cos(inner))
                    } else {
                        (Vec3::new(0.0, 0.0, -1.0), -2.0, -2.0)
                    };
                    let flux = color.luminance() * power;
                    if !positive(flux) {
                        continue;
                    }
                    // L11: a spot's hot centre and gobo, projected in the frame of its axis and
                    // its `up`.
                    let shaper = if light.kind == LightKind::Spot {
                        scene.light_shape(i).and_then(|shape| {
                            let frame = light_frame(light.direction, light.up);
                            (frame.z.length_squared() > 0.5)
                                .then(|| (Shaper::new(shape, &scene.images, 1.0), frame))
                        })
                    } else {
                        None
                    };
                    let r_m = radius * MM_TO_M;
                    let radiance = if radius > 0.0 {
                        intensity * (1.0 / (fmath::PI * r_m * r_m))
                    } else {
                        Rgb::BLACK
                    };
                    let sphere = SphereLight {
                        centre: light.position,
                        radius,
                        intensity,
                        radiance,
                        axis,
                        cos_outer,
                        cos_inner,
                        ies,
                        shaper,
                        glossy,
                        camera,
                        shadow,
                        entry,
                        group,
                        link,
                        base: intensity.luminance(),
                        near2: (r_m * r_m).max(MIN_DISTANCE2_M2),
                    };
                    // What matters is how bright it is where the scene is, not the little flux of a narrow cone: a
                    // spot aimed at the scene weighs as its point light would, one aimed away a twentieth of it.
                    // An IES light inside the sphere that bounds the scene sends its whole flux into it, in
                    // whatever directions the profile has it.
                    let toward = match &sphere.ies {
                        Some(ies) if (light.position - centre).length() <= scene_radius => {
                            ies.profile.efficiency()
                        }
                        _ => 0.05 + 0.95 * sphere.mask(centre),
                    };
                    weights.push(flux * toward * reach(light.position, None));
                    entries.push(LightRef::Sphere(spheres.len() as u32));
                    spheres.push(sphere);
                }
            }
        }

        let mut meshes = Vec::new();
        let mut instance_emitter = vec![None; scene.geometry.instances().len()];
        for (i, instance) in scene.geometry.instances().iter().enumerate() {
            let Some(material) = scene.materials.get(instance.material_id as usize) else {
                continue;
            };
            let radiance = material.radiance();
            if material.flags & MATERIAL_FLAG_LIGHT == 0 || !positive(radiance.luminance()) {
                continue;
            }
            // M2b: an emitter whose textures change its radiance over the surface is found by
            // the rays that hit it, not sampled by its flux.
            if crate::texture::shade::emission_varies(scene, instance.material_id) {
                continue;
            }
            // M3b: and so is one whose program's emission is not a constant.
            if crate::program::shade::emission_varies(scene, instance.material_id) {
                continue;
            }
            let Some(mesh) = scene.geometry.meshes().get(instance.mesh as usize) else {
                continue;
            };
            if instance.transform.inverse().is_none() {
                continue; // never hit, so never lit either
            }
            let mut corners = Vec::new();
            let mut normals = Vec::new();
            let mut tri_areas = Vec::new();
            let mut centroid = Vec3::ZERO;
            for t in 0..mesh.triangle_count() {
                let Some(local) = mesh.triangle(t) else {
                    continue;
                };
                let w = local.map(|p| instance.transform.point(p));
                let cross = (w[1] - w[0]).cross(w[2] - w[0]);
                let area = 0.5 * cross.length();
                if !(area > 0.0 && area.is_finite()) {
                    continue;
                }
                centroid += (w[0] + w[1] + w[2]) * (area / 3.0);
                corners.push(w);
                normals.push(cross.normalize());
                tri_areas.push(area);
            }
            let area: f32 = tri_areas.iter().sum();
            let cdf = build_cdf(&tri_areas);
            if cdf.is_empty() {
                continue;
            }
            let two_sided = instance.flags & INSTANCE_ONE_SIDED == 0;
            let sides = if two_sided { 2.0 } else { 1.0 };
            let flux = radiance.luminance() * fmath::PI * area * MM2_TO_M2 * sides;
            let centroid = centroid / area;
            let bound = corners
                .iter()
                .flatten()
                .fold(0.0f32, |r, p| r.max((*p - centroid).length()));
            // The cone of the front faces' normals, about their area-weighted mean.
            let mut mean = Vec3::ZERO;
            for (n, a) in normals.iter().zip(&tri_areas) {
                mean += *n * *a;
            }
            let length = mean.length();
            let (axis, cos_sin_o) = if two_sided || length <= 1.0e-3 * area {
                (Vec3::new(0.0, 0.0, 1.0), (-1.0, 0.0))
            } else {
                let axis = mean / length;
                let cos_o = normals
                    .iter()
                    .fold(1.0f32, |c, n| c.min(n.dot(axis)))
                    .clamp(-1.0, 1.0);
                (axis, (cos_o, (1.0 - cos_o * cos_o).max(0.0).sqrt()))
            };
            weights.push(flux * reach(centroid, None));
            let entry = entries.len() as u32;
            entries.push(LightRef::Mesh(meshes.len() as u32));
            instance_emitter[i] = Some(meshes.len() as u32);
            meshes.push(MeshEmitter {
                corners,
                normals,
                cdf,
                area,
                radiance,
                two_sided,
                entry,
                group: scene.material_group(instance.material_id as usize),
                centroid,
                bound,
                axis,
                cos_sin_o,
                base: radiance.luminance() * area * MM2_TO_M2,
            });
        }

        let env = EnvLight::new(&scene.environment, &scene.bitmaps);
        let mut env_entry = None;
        let env_base = fmath::PI * env.mean_radiance();
        if !env.is_black() {
            weights.push(4.0 * fmath::PI * fmath::PI * env.mean_radiance());
            env_entry = Some(entries.len() as u32);
            entries.push(LightRef::Environment);
        }

        // K4: the portals, for an environment that shines.
        let portals = if env.is_black() || scene.portals.is_empty() {
            None
        } else {
            Portals::new(&scene.portals, |d| env.radiance(d)).map(Box::new)
        };

        let cdf = build_cdf(&weights);
        let entries = if cdf.is_empty() { Vec::new() } else { entries };
        let flux_pmf = (0..cdf.len())
            .map(|e| cdf[e] - if e == 0 { 0.0 } else { cdf[e - 1] })
            .collect();
        let camera = camera_lights_of(&areas, &spheres);
        Lights {
            areas,
            suns,
            spheres,
            meshes,
            env,
            env_entry: env_entry.filter(|_| !entries.is_empty()),
            env_base,
            env_group: scene.environment_group(),
            portals,
            // One entry is chosen for certain either way, with the same bits (a test renders it both
            // ways): by flux it costs nothing.
            per_point: (2..=MAX_LOCAL_LIGHTS).contains(&entries.len()),
            entries,
            cdf,
            flux_pmf,
            instance_emitter,
            camera,
            links,
            #[cfg(test)]
            techniques: Techniques::Mis,
        }
    }

    /// L8: whether any light has weights or links, so that the paths must know what each vertex
    /// was ([`Receiver`]).
    pub fn has_links(&self) -> bool {
        !self.links.is_empty()
    }

    /// L8: the diffuse and specular weights of light `link` (1 and 1 for [`NO_LINK`]).
    #[inline]
    pub fn weights(&self, link: u32) -> (f32, f32) {
        self.links
            .get(link as usize)
            .map_or((1.0, 1.0), |l| (l.diffuse, l.specular))
    }

    /// L8: whether light `link` lights `part` (an instance, or `None` for the floor).
    #[inline]
    pub fn lights_part(&self, link: u32, part: Option<u32>) -> bool {
        self.links
            .get(link as usize)
            .and_then(|l| l.lit.as_ref())
            .is_none_or(|set| set.passes(part))
    }

    /// L8: the parts that cast the shadow of light `link`, when it limits them.
    #[inline]
    pub fn shadow_set(&self, link: u32) -> Option<&PartSet> {
        self.links
            .get(link as usize)
            .and_then(|l| l.shadow.as_ref())
    }

    /// L8: what light `link` gives of a BSDF-sampled ray that arrives from the vertex `receiver`:
    /// nothing when the part is not linked, else the weights mixed by the lobe the ray left by.
    #[inline]
    pub(crate) fn weigh(&self, link: u32, receiver: &Receiver) -> Rgb {
        let Some(l) = self.links.get(link as usize) else {
            return Rgb::WHITE;
        };
        if receiver.known && !self.lights_part(link, receiver.part) {
            return Rgb::BLACK;
        }
        mix_lobes(l.diffuse, l.specular, receiver.specular)
    }

    /// The environment.
    pub fn environment(&self) -> &EnvLight {
        &self.env
    }

    /// K4: the portals the environment's samples go through, when the scene has any.
    pub fn portals(&self) -> Option<&Portals> {
        self.portals.as_deref()
    }

    /// K4: the density per steradian of the environment's direction `dir` for next-event
    /// estimation at a point that sees the portals as `seen`: the mixture of the portals' share
    /// ([`PORTAL_SHARE`], where the point sees one) and the environment's own.
    #[inline]
    fn mixed_pdf(&self, portals: &Portals, seen: &Seen, dir: Vec3) -> f32 {
        let own = self.env.pdf(dir);
        if seen.total() > 0.0 {
            PORTAL_SHARE * seen.pdf(portals, dir) + (1.0 - PORTAL_SHARE) * own
        } else {
            own
        }
    }

    /// The density per steradian with which next-event estimation at `x` draws the environment's
    /// direction `dir` (its selection apart): the environment's own, or, where `x` sees a portal,
    /// the mixture of the portals' and the environment's ([`crate::portal`]).
    #[inline]
    pub(crate) fn environment_pdf(&self, x: Vec3, dir: Vec3) -> f32 {
        match self.portals.as_deref() {
            Some(p) => self.mixed_pdf(p, &p.seen(x), dir),
            None => self.env.pdf(dir),
        }
    }

    /// A direction of the environment for next-event estimation at `x`, and its density
    /// ([`Lights::environment_pdf`]); with `u` in `[0, 1)²`. Without portals, or where `x` sees
    /// none, the environment's own sample, bit for bit.
    fn environment_sample(&self, x: Vec3, u: (f32, f32)) -> Option<(Vec3, f32)> {
        let Some(portals) = self.portals.as_deref() else {
            return self.env.sample(u);
        };
        let seen = portals.seen(x);
        if seen.total() <= 0.0 {
            return self.env.sample(u);
        }
        // One number chooses the way and, rescaled, the direction.
        let share = PORTAL_SHARE;
        let dir = if u.0 < share {
            seen.sample(portals, ((u.0 / share).min(0.999_999_94), u.1))?
        } else {
            let rest = ((u.0 - share) / (1.0 - share)).clamp(0.0, 0.999_999_94);
            self.env.sample((rest, u.1))?.0
        };
        let pdf = self.mixed_pdf(portals, &seen, dir);
        (pdf > 0.0 && pdf.is_finite()).then_some((dir, pdf))
    }

    /// Number of lights next-event estimation chooses from.
    pub fn len(&self) -> usize {
        self.entries.len()
    }

    /// True when there is nothing to sample.
    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }

    /// Selection weight of entry `entry` seen from `x`: the bound of its unoccluded light there
    /// (the module's documentation).
    #[inline(always)]
    fn weight(&self, entry: usize, x: Vec3) -> f32 {
        match self.entries[entry] {
            LightRef::Area(a) => self.areas[a as usize].weight(x),
            LightRef::Sun(s) => self.suns[s as usize].base,
            LightRef::Sphere(s) => self.spheres[s as usize].weight(x),
            LightRef::Mesh(m) => self.meshes[m as usize].weight(x),
            LightRef::Environment => self.env_base,
        }
    }

    /// The light selection at the shading point `x`: the sum of every light's weight there
    /// (nothing to compute with the static selection).
    pub fn select(&self, x: Vec3) -> Selection {
        let n = self.entries.len();
        if !self.per_point || n == 0 {
            return self.select_by_flux(x);
        }
        // Summed in the order of the entries, as `build_cdf` sums.
        let mut selection = Selection {
            point: x,
            total: 0.0,
            by_flux: false,
            weights: [0.0; KEPT_WEIGHTS],
        };
        for entry in 0..n {
            let w = self.weight(entry, x);
            if let Some(kept) = selection.weights.get_mut(entry) {
                *kept = w;
            }
            selection.total += w;
        }
        selection
    }

    /// Weight of entry `entry` at the selection's vertex: kept, or computed again (the same
    /// value).
    #[inline(always)]
    fn weight_at(&self, entry: usize, selection: &Selection) -> f32 {
        match selection.weights.get(entry) {
            Some(&w) => w,
            None => self.weight(entry, selection.point),
        }
    }

    /// The static selection (by flux, as before E12) at `x`: the same at every point.
    pub fn select_by_flux(&self, x: Vec3) -> Selection {
        Selection {
            point: x,
            total: 0.0,
            by_flux: true,
            weights: [0.0; KEPT_WEIGHTS],
        }
    }

    /// Probability with which next-event estimation at `from` chooses entry `entry`: its weight
    /// there over the sum of all of them, or (static selection) its share of the flux. The one
    /// function behind every density of a light, for next-event estimation and for the MIS
    /// weights of BSDF-sampled rays alike.
    #[inline]
    pub(crate) fn pmf(&self, entry: u32, from: &Selection) -> f32 {
        let e = entry as usize;
        if e >= self.entries.len() {
            return 0.0;
        }
        if from.by_flux {
            return self.flux_pmf[e];
        }
        if !usable(from.total) {
            return 0.0;
        }
        self.weight_at(e, from) / from.total
    }

    /// The MIS weight of a light found by a BSDF-sampled ray of density `bsdf_pdf`, against
    /// next-event estimation's density `light_pdf` for it.
    #[inline]
    fn found_weight(&self, bsdf_pdf: f32, light_pdf: f32) -> f32 {
        #[cfg(test)]
        match self.techniques {
            Techniques::Mis => {}
            Techniques::LightsOnly => return if positive(light_pdf) { 0.0 } else { 1.0 },
            Techniques::BsdfOnly => return 1.0,
        }
        power_heuristic(bsdf_pdf, light_pdf)
    }

    /// The MIS weight of a light sample of density `light_pdf` that BSDF sampling would find
    /// with density `bsdf_pdf` (a glossy light that is not a delta).
    #[inline]
    pub(crate) fn sampled_weight(&self, light_pdf: f32, bsdf_pdf: f32) -> f32 {
        #[cfg(test)]
        match self.techniques {
            Techniques::Mis => {}
            Techniques::LightsOnly => return 1.0,
            Techniques::BsdfOnly => return 0.0,
        }
        power_heuristic(light_pdf, bsdf_pdf)
    }

    /// [`pick`] on the cumulative distribution [`build_cdf`] would make of the weights at the
    /// selection's vertex, built entry by entry with the same operations up to the bucket that
    /// holds `u`: the entry, `u` rescaled inside its bucket and its probability, `weight /
    /// total`, the very value of [`Lights::pmf`] there.
    #[inline]
    fn pick_at(&self, selection: &Selection, u: f32) -> (usize, f32, f32) {
        let total = selection.total;
        let last = self.entries.len() - 1;
        let mut acc = 0.0f32;
        let mut lo = 0.0f32;
        for entry in 0..=last {
            let w = self.weight_at(entry, selection);
            acc += w;
            // The last bucket ends at exactly 1, as `build_cdf` makes it.
            let hi = if entry == last { 1.0 } else { acc / total };
            // The first bucket whose end passes `u` (or the last), as `pick` finds it.
            if hi > u || entry == last {
                let width = hi - lo;
                let rest = if width > 0.0 {
                    ((u - lo) / width).clamp(0.0, 0.999_999_94)
                } else {
                    0.0
                };
                return (entry, rest, w / total);
            }
            lo = hi;
        }
        (last, 0.0, 0.0)
    }

    /// Picks a light with `u_select` and a point on it with `u`, as seen from `x`.
    pub fn sample(&self, x: Vec3, u_select: f32, u: (f32, f32)) -> Option<LightSample> {
        self.sample_selected(&self.select(x), u_select, u)
    }

    /// Picks a light from `selection` (made at the shading point by [`Lights::select`]) with
    /// `u_select`, and a point on it with `u`.
    pub fn sample_selected(
        &self,
        selection: &Selection,
        u_select: f32,
        u: (f32, f32),
    ) -> Option<LightSample> {
        let n = self.entries.len();
        if n == 0 {
            return None;
        }
        let from = selection;
        let x = from.point;
        let (index, rest, pmf) = if from.by_flux {
            let (index, rest) = pick(&self.cdf, u_select);
            (index, rest, self.pmf(index as u32, from))
        } else {
            if !usable(from.total) {
                return None;
            }
            self.pick_at(from, u_select)
        };
        if !positive(pmf) {
            return None;
        }
        let sample = match self.entries[index] {
            LightRef::Area(a) => {
                let light = &self.areas[a as usize];
                let p = light.sample_point(u);
                let d = p - x;
                let dist2 = d.length_squared();
                let distance = dist2.sqrt();
                let wi = d / distance;
                let cos = -wi.dot(light.frame.z);
                if !(cos > 0.0 && distance > 0.0) {
                    return None;
                }
                LightSample {
                    wi,
                    distance,
                    radiance: light.emission(p, -wi, cos),
                    pdf: pmf * dist2 / (light.area * cos),
                    delta: false,
                    glossy: light.glossy,
                    photon: light.glossy && light.link == NO_LINK && light.shaper.is_none(),
                    shadow: light.shadow,
                    group: light.group,
                    link: light.link,
                }
            }
            LightRef::Sun(s) => {
                let sun = &self.suns[s as usize];
                if sun.delta {
                    LightSample {
                        wi: sun.frame.z,
                        distance: f32::INFINITY,
                        radiance: sun.radiance,
                        pdf: pmf,
                        delta: true,
                        glossy: sun.glossy,
                        photon: sun.glossy && sun.link == NO_LINK,
                        shadow: sun.shadow,
                        group: sun.group,
                        link: sun.link,
                    }
                } else {
                    let local = warp::uniform_cone(u, sun.one_minus_cos_max);
                    LightSample {
                        wi: sun.frame.to_world(local).normalize(),
                        distance: f32::INFINITY,
                        radiance: sun.radiance,
                        pdf: pmf / sun.solid_angle,
                        delta: false,
                        glossy: sun.glossy,
                        photon: sun.glossy && sun.link == NO_LINK,
                        shadow: sun.shadow,
                        group: sun.group,
                        link: sun.link,
                    }
                }
            }
            LightRef::Sphere(s) => {
                let light = &self.spheres[s as usize];
                let mask = light.mask(x);
                let d = light.centre - x;
                let dist2 = d.length_squared();
                if !(mask > 0.0 && dist2 > 0.0) {
                    return None;
                }
                let dist = dist2.sqrt();
                let towards = d / dist;
                let omc = if light.radius > 0.0 {
                    light.cone(dist2)?
                } else {
                    0.0
                };
                if omc == 0.0 {
                    // A point (or a sphere too small to tell from one): its intensity over d².
                    LightSample {
                        wi: towards,
                        distance: dist,
                        radiance: light.intensity * (mask / (dist2 * MM2_TO_M2)),
                        pdf: pmf,
                        delta: true,
                        glossy: light.glossy,
                        photon: light.sends_photons(),
                        shadow: light.shadow,
                        group: light.group,
                        link: light.link,
                    }
                } else {
                    let local = warp::uniform_cone(u, omc);
                    let wi = Frame::from_normal(towards).to_world(local).normalize();
                    // The near side of the sphere along wi.
                    let b = wi.dot(d);
                    let r2 = light.radius * light.radius;
                    let near = b - (r2 - (d - wi * b).length_squared()).max(0.0).sqrt();
                    LightSample {
                        wi,
                        distance: near.max(0.0),
                        radiance: light.radiance * mask,
                        pdf: pmf / (fmath::TAU * omc),
                        delta: false,
                        glossy: light.glossy,
                        photon: light.sends_photons(),
                        shadow: light.shadow,
                        group: light.group,
                        link: light.link,
                    }
                }
            }
            LightRef::Mesh(m) => {
                let emitter = &self.meshes[m as usize];
                let (t, _) = pick(&emitter.cdf, rest);
                let [a, b, c] = emitter.corners[t];
                let w = warp::uniform_triangle(u);
                let p = a * w[0] + b * w[1] + c * w[2];
                let d = p - x;
                let dist2 = d.length_squared();
                let distance = dist2.sqrt();
                let wi = d / distance;
                let facing = -wi.dot(emitter.normals[t]);
                if !positive(distance) || (!emitter.two_sided && facing <= 0.0) {
                    return None;
                }
                let cos = facing.abs();
                if !positive(cos) {
                    return None;
                }
                LightSample {
                    wi,
                    distance,
                    radiance: emitter.radiance,
                    pdf: pmf * dist2 / (emitter.area * cos),
                    delta: false,
                    glossy: true,
                    photon: true,
                    shadow: true,
                    group: emitter.group,
                    link: NO_LINK,
                }
            }
            LightRef::Environment => {
                let (wi, pdf) = self.environment_sample(x, u)?;
                LightSample {
                    wi,
                    distance: f32::INFINITY,
                    radiance: self.env.radiance(wi),
                    pdf: pmf * pdf,
                    delta: false,
                    glossy: true,
                    photon: false,
                    shadow: true,
                    group: self.env_group,
                    link: NO_LINK,
                }
            }
        };
        (sample.pdf > 0.0 && sample.pdf.is_finite() && sample.radiance.luminance() > 0.0)
            .then_some(sample)
    }

    /// Radiance of the area lights that `ray` (unit direction) crosses from the front before
    /// `t_max`. A camera ray (`bsdf` `None`) sees the lights flagged `camera`, at full weight; a
    /// BSDF-sampled ray sees the lights flagged `glossy`, weighted against next-event estimation
    /// with the power heuristic.
    pub fn crossed(&self, ray: &Ray, t_max: f32, bsdf: Option<Scattered<'_>>) -> Rgb {
        self.crossed_from(ray, t_max, bsdf, 0.0)
    }

    /// [`Lights::crossed`] for a ray that continues, straight, one that left the last scattering
    /// vertex `offset` earlier (it went through thin walls or cut-outs): the MIS weights use the
    /// distance from that vertex, and the selection probabilities there, as next-event
    /// estimation there did.
    pub fn crossed_from(
        &self,
        ray: &Ray,
        t_max: f32,
        bsdf: Option<Scattered<'_>>,
        offset: f32,
    ) -> Rgb {
        self.crossed_telling(ray, t_max, bsdf, offset, true, &mut |_, _| {})
    }

    /// [`Lights::crossed_from`] that also tells `tell` the light group and the light of each one it
    /// adds (K8); without `photons`, only of the lights that send no caustic photons (the spheres of
    /// point lights and spots): what a path adds where the photon map brings the rest
    /// ([`crate::caustics`]). Every area light a BSDF-sampled ray can see sends photons (G15: and
    /// every sphere, but for those with weights, links, a profile or a gobo).
    pub(crate) fn crossed_telling(
        &self,
        ray: &Ray,
        t_max: f32,
        bsdf: Option<Scattered<'_>>,
        offset: f32,
        photons: bool,
        tell: &mut impl FnMut(u8, Rgb),
    ) -> Rgb {
        // The spheres add to the areas' sum in the same order as ever (the same bits).
        let areas = self.crossed_areas(ray, t_max, bsdf, offset, photons, tell);
        self.crossed_spheres(areas, ray, t_max, bsdf, offset, photons, tell)
    }

    fn crossed_areas(
        &self,
        ray: &Ray,
        t_max: f32,
        bsdf: Option<Scattered<'_>>,
        offset: f32,
        photons: bool,
        tell: &mut impl FnMut(u8, Rgb),
    ) -> Rgb {
        let mut sum = Rgb::BLACK;
        for light in &self.areas {
            let visible = match bsdf {
                None => light.camera,
                Some(_) => light.glossy,
            };
            // L8, L11: a light with weights, links, a profile or a gobo sends no photons, so the
            // paths find it always.
            if !visible || !(photons || light.link != NO_LINK || light.shaper.is_some()) {
                continue;
            }
            let Some((t, cos)) = light.intersect(ray, t_max) else {
                continue;
            };
            let weight = match bsdf {
                None => 1.0,
                Some(s) => {
                    let d = offset + t;
                    let light_pdf = self.pmf(light.entry, s.from) * d * d / (light.area * cos);
                    self.found_weight(s.pdf, light_pdf)
                }
            };
            let mut c = match bsdf {
                None => light.seen(ray, t, cos),
                Some(_) => light.emission(ray.at(t), -ray.dir, cos),
            } * weight;
            if let (Some(s), true) = (bsdf, light.link != NO_LINK) {
                c = c * self.weigh(light.link, &s.receiver);
            }
            tell(light.group, c);
            sum += c;
        }
        sum
    }

    /// `sum` plus the light of the spheres `ray` crosses; without `photons`, only of the spheres
    /// that send no caustic photons (G15).
    #[allow(clippy::too_many_arguments)]
    fn crossed_spheres(
        &self,
        mut sum: Rgb,
        ray: &Ray,
        t_max: f32,
        bsdf: Option<Scattered<'_>>,
        offset: f32,
        photons: bool,
        tell: &mut impl FnMut(u8, Rgb),
    ) -> Rgb {
        for light in &self.spheres {
            let visible = match bsdf {
                None => light.camera,
                Some(_) => light.glossy,
            };
            if !visible || !(photons || !light.sends_photons()) {
                continue;
            }
            let Some(_) = light.intersect(ray, t_max) else {
                continue;
            };
            // Seen from the vertex the ray left (offset back along it), as next-event estimation saw it.
            let vertex = ray.origin - ray.dir * offset;
            let mask = light.mask(vertex);
            if !positive(mask) {
                continue;
            }
            let weight = match bsdf {
                None => 1.0,
                Some(s) => match light.cone((light.centre - vertex).length_squared()) {
                    // Next-event estimation takes it for a point there: only it counts it.
                    Some(omc) if omc > 0.0 => {
                        self.found_weight(s.pdf, self.pmf(light.entry, s.from) / (fmath::TAU * omc))
                    }
                    _ => 0.0,
                },
            };
            let mut c = light.radiance * (mask * weight);
            if let (Some(s), true) = (bsdf, light.link != NO_LINK) {
                c = c * self.weigh(light.link, &s.receiver);
            }
            tell(light.group, c);
            sum += c;
        }
        sum
    }

    /// The light group of camera light `i` ([`Lights::camera_lights`], K8).
    pub(crate) fn camera_light_group(&self, i: usize) -> u8 {
        match self.camera.get(i) {
            Some(c) if c.sphere => self.spheres[c.index as usize].group,
            Some(c) => self.areas[c.index as usize].group,
            None => 0,
        }
    }

    /// The lights a camera ray sees, with their bounding spheres (O3a).
    pub fn camera_lights(&self) -> &[CameraLight] {
        &self.camera
    }

    /// The radiance of camera light `i` ([`Lights::camera_lights`]) that a camera ray crosses
    /// before `t_max`, as [`Lights::crossed`] counts it (black when it misses).
    pub fn camera_light_radiance(&self, i: usize, ray: &Ray, t_max: f32) -> Rgb {
        let Some(c) = self.camera.get(i) else {
            return Rgb::BLACK;
        };
        if c.sphere {
            let light = &self.spheres[c.index as usize];
            if light.intersect(ray, t_max).is_none() {
                return Rgb::BLACK;
            }
            let mask = light.mask(ray.origin);
            if positive(mask) {
                light.radiance * mask
            } else {
                Rgb::BLACK
            }
        } else {
            let light = &self.areas[c.index as usize];
            light
                .intersect(ray, t_max)
                .map_or(Rgb::BLACK, |(t, cos)| light.seen(ray, t, cos))
        }
    }

    /// The light a camera ray crosses before `t_max`, each camera light `i` weighted by
    /// `weight(i)` (O3a: against the filters' connections to the lights); the lights a camera ray
    /// does not see add nothing, as in [`Lights::crossed`].
    pub fn crossed_camera_weighted(
        &self,
        ray: &Ray,
        t_max: f32,
        weight: &dyn Fn(usize) -> f32,
    ) -> Rgb {
        self.crossed_camera_telling(ray, t_max, weight, &mut |_, _| {})
    }

    /// [`Lights::crossed_camera_weighted`] that tells the light groups (K8).
    pub(crate) fn crossed_camera_telling(
        &self,
        ray: &Ray,
        t_max: f32,
        weight: &dyn Fn(usize) -> f32,
        tell: &mut impl FnMut(u8, Rgb),
    ) -> Rgb {
        let mut sum = Rgb::BLACK;
        for i in 0..self.camera.len() {
            let le = self.camera_light_radiance(i, ray, t_max);
            if positive(le.r + le.g + le.b) {
                let c = le * weight(i);
                tell(self.camera_light_group(i), c);
                sum += c;
            }
        }
        sum
    }

    /// True when `ray` (unit direction) crosses the emitting face of an area light flagged
    /// `camera` before `t_max`: a light panel the camera sees (the passes count it as background,
    /// AI-POST.md §7.4).
    pub fn camera_sees_panel(&self, ray: &Ray, t_max: f32) -> bool {
        self.areas
            .iter()
            .any(|light| light.camera && light.intersect(ray, t_max).is_some())
            || self.spheres.iter().any(|light| {
                light.camera
                    && light.intersect(ray, t_max).is_some()
                    && light.mask(ray.origin) > 0.0
            })
    }

    /// True when a camera ray could see any light directly (the alpha of a transparent
    /// background then needs [`Lights::crossed`]).
    pub fn any_camera_visible(&self) -> bool {
        self.areas.iter().any(|l| l.camera)
            || self.suns.iter().any(|s| s.camera && !s.delta)
            || self.spheres.iter().any(|l| l.camera && l.radius > 0.0)
    }

    /// Radiance from the sky along the unit direction `dir` of a ray that left the scene: the
    /// environment and the sun discs. A camera ray (`bsdf` `None`) sees the environment and the
    /// suns flagged `camera`; a BSDF-sampled ray sees the environment and the suns flagged
    /// `glossy`, weighted against next-event estimation.
    pub fn escaped(&self, dir: Vec3, bsdf: Option<Scattered<'_>>) -> Rgb {
        self.escaped_telling(dir, bsdf, &mut |_, _| {})
    }

    /// [`Lights::escaped`] that tells the light groups (K8).
    pub(crate) fn escaped_telling(
        &self,
        dir: Vec3,
        bsdf: Option<Scattered<'_>>,
        tell: &mut impl FnMut(u8, Rgb),
    ) -> Rgb {
        let mut sum = match bsdf {
            Some(s) => self.escaped_environment(dir, s),
            None => self.env.radiance(dir),
        };
        tell(self.env_group, sum);
        for sun in &self.suns {
            let visible = match bsdf {
                None => sun.camera,
                Some(_) => sun.glossy,
            };
            if visible && sun.contains(dir) {
                let weight = bsdf.map_or(1.0, |s| {
                    self.found_weight(s.pdf, self.pmf(sun.entry, s.from) / sun.solid_angle)
                });
                let mut c = sun.radiance * weight;
                if let (Some(s), true) = (bsdf, sun.link != NO_LINK) {
                    c = c * self.weigh(sun.link, &s.receiver);
                }
                tell(sun.group, c);
                sum += c;
            }
        }
        sum
    }

    /// [`Lights::escaped`] without the suns (they send caustic photons): what a BSDF-sampled ray
    /// whose light the photon map brings instead sees of the sky ([`crate::caustics`]).
    pub fn escaped_environment(&self, dir: Vec3, bsdf: Scattered<'_>) -> Rgb {
        let env = self.env.radiance(dir);
        match self.env_entry {
            Some(e) => {
                let pdf = self.environment_pdf(bsdf.from.point, dir);
                env * self.found_weight(bsdf.pdf, self.pmf(e, bsdf.from) * pdf)
            }
            None => env,
        }
    }

    /// What a BSDF-sampled ray sees of the sky where the photon map brings the light of the suns
    /// ([`Lights::escaped_environment`]) and of the suns with weights or links, which send no
    /// photons (L8); tells their groups.
    pub(crate) fn escaped_dropped(
        &self,
        dir: Vec3,
        bsdf: Scattered<'_>,
        tell: &mut impl FnMut(u8, Rgb),
    ) -> Rgb {
        let mut sum = self.escaped_environment(dir, bsdf);
        tell(self.env_group, sum);
        for sun in self.suns.iter().filter(|s| s.link != NO_LINK) {
            if sun.glossy && sun.contains(dir) {
                let weight =
                    self.found_weight(bsdf.pdf, self.pmf(sun.entry, bsdf.from) / sun.solid_angle);
                let c = sun.radiance * weight * self.weigh(sun.link, &bsdf.receiver);
                tell(sun.group, c);
                sum += c;
            }
        }
        sum
    }

    /// True when instance `instance` is an emissive mesh sampled as a light (it sends caustic
    /// photons).
    pub fn is_mesh_light(&self, instance: u32) -> bool {
        matches!(self.instance_emitter.get(instance as usize), Some(Some(_)))
    }

    /// For a BSDF-sampled ray that hit instance `instance` at distance `t` (unit direction, from
    /// the vertex it left) with `cos` between the ray and the surface normal: the MIS weight of
    /// the emission found, or 1 when the instance is not sampled by next-event estimation.
    pub fn emitter_weight(&self, instance: u32, bsdf: Scattered<'_>, t: f32, cos: f32) -> f32 {
        let Some(Some(m)) = self.instance_emitter.get(instance as usize) else {
            return 1.0;
        };
        let emitter = &self.meshes[*m as usize];
        let light_pdf =
            self.pmf(emitter.entry, bsdf.from) * t * t / (emitter.area * cos.abs().max(1.0e-7));
        self.found_weight(bsdf.pdf, light_pdf)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::scene::{Environment, Light, Material, Mesh, MATERIAL_EMISSIVE};

    #[test]
    fn sphere_lights_too_small_to_tell_from_a_point_are_points() {
        // 0.01 mm across at 10 m: its cone underflows, so it is sampled as the point it looks like.
        let lights = Lights::new(&Scene {
            lights: vec![Light {
                kind: LightKind::Point,
                position: Vec3::new(0.0, 0.0, 10_000.0),
                size_x: 0.000_01,
                power: 5.0,
                ..Light::default()
            }],
            environment: Environment {
                strength: 0.0,
                ..Environment::default()
            },
            ..Scene::default()
        });
        let s = lights
            .sample(Vec3::ZERO, 0.5, (0.5, 0.5))
            .expect("tiny sphere");
        assert!(s.delta);
        assert!((s.radiance.g - 5.0 / (4.0 * fmath::PI * 100.0)).abs() < 1.0e-6);
    }

    fn rect(position: Vec3, direction: Vec3, size: f32, power: f32) -> Light {
        Light {
            kind: LightKind::Rect,
            position,
            direction,
            up: Vec3::new(0.0, 1.0, 0.0),
            size_x: size,
            size_y: size,
            power,
            ..Light::default()
        }
    }

    fn black_env() -> Environment {
        Environment {
            strength: 0.0,
            ..Environment::default()
        }
    }

    #[test]
    fn a_rect_light_has_the_radiance_of_its_flux() {
        let scene = Scene {
            lights: vec![rect(
                Vec3::new(0.0, 0.0, 1000.0),
                Vec3::new(0.0, 0.0, -1.0),
                500.0,
                10.0,
            )],
            environment: black_env(),
            ..Scene::default()
        };
        let lights = Lights::new(&scene);
        assert_eq!(lights.len(), 1);
        // 10 W over 0.25 m² of Lambertian emitter: L = 10 / (π 0.25).
        let s = lights
            .sample(Vec3::ZERO, 0.5, (0.5, 0.5))
            .expect("light above");
        assert!((s.radiance.g - 10.0 / (fmath::PI * 0.25)).abs() < 1.0e-4);
        assert!((s.wi - Vec3::new(0.0, 0.0, 1.0)).length() < 1.0e-6);
        assert!((s.distance - 1000.0).abs() < 1.0e-3);
        // pdf = d² / (A cos) with A in mm².
        assert!((s.pdf - 1.0e6 / 250_000.0).abs() < 1.0e-4);
        assert!(s.glossy && !s.delta);
        // From behind the light nothing is lit.
        assert_eq!(
            lights.sample(Vec3::new(0.0, 0.0, 2000.0), 0.5, (0.5, 0.5)),
            None
        );
        // A ray crossing it from below sees it; from above it does not.
        let up = Ray::new(Vec3::ZERO, Vec3::new(0.0, 0.0, 1.0));
        assert!(lights.crossed(&up, f32::INFINITY, None).g > 0.0);
        assert_eq!(lights.crossed(&up, 999.0, None), Rgb::BLACK);
        let down = Ray::new(Vec3::new(0.0, 0.0, 2000.0), Vec3::new(0.0, 0.0, -1.0));
        assert_eq!(lights.crossed(&down, f32::INFINITY, None), Rgb::BLACK);
        // The integral of radiance * cos over the hemisphere of emission is the flux.
        let mut flux = 0.0f64;
        let n = 400;
        for i in 0..n {
            let cos = (i as f32 + 0.5) / n as f32;
            flux += (s.radiance.g * cos) as f64 * std::f64::consts::TAU / n as f64;
        }
        assert!((flux * 0.25 - 10.0).abs() < 1.0e-3, "{flux}");
    }

    #[test]
    fn spread_halves_the_intensity_at_half_the_angle() {
        assert_eq!(spread_exponent(180.0), 0.0);
        for spread in [10.0f32, 60.0, 120.0, 179.0] {
            let n = spread_exponent(spread);
            let half = fmath::cos(0.5 * spread * fmath::DEG_TO_RAD);
            assert!(
                (fmath::powf(half, n) - 0.5).abs() < 1.0e-4,
                "{spread}: n = {n}"
            );
        }
        assert!((spread_exponent(90.0) - 2.0).abs() < 1.0e-4);
        assert!((spread_exponent(120.0) - 1.0).abs() < 1.0e-4);
    }

    #[test]
    fn suns_give_their_irradiance_and_cover_their_disc() {
        let mut sun = Light {
            kind: LightKind::Sun,
            direction: Vec3::new(0.0, 0.0, -1.0),
            power: 3.0,
            angle_deg: 0.53,
            ..Light::default()
        };
        let scene = Scene {
            lights: vec![sun.clone()],
            environment: black_env(),
            ..Scene::default()
        };
        let lights = Lights::new(&scene);
        // Irradiance on a horizontal surface: E[L cos / pdf] over cone samples equals 3.
        let mut e = 0.0f64;
        for i in 0..64 {
            for j in 0..64 {
                let u = ((i as f32 + 0.5) / 64.0, (j as f32 + 0.5) / 64.0);
                let s = lights.sample(Vec3::ZERO, 0.3, u).expect("sun");
                assert!(lights.suns[0].contains(s.wi));
                e += (s.radiance.g * s.wi.z / s.pdf) as f64;
            }
        }
        assert!((e / 4096.0 - 3.0).abs() < 1.0e-3, "{}", e / 4096.0);
        assert!(lights.escaped(Vec3::new(0.0, 0.0, 1.0), None).g > 1.0e3);
        assert_eq!(
            lights.escaped(Vec3::new(0.0, 0.1, 1.0).normalize(), None),
            Rgb::BLACK
        );
        // A delta sun: the irradiance itself, selection probability as density.
        sun.angle_deg = 0.0;
        let scene = Scene {
            lights: vec![sun],
            environment: black_env(),
            ..Scene::default()
        };
        let lights = Lights::new(&scene);
        let s = lights.sample(Vec3::ZERO, 0.9, (0.1, 0.2)).expect("sun");
        assert!(s.delta && s.pdf == 1.0 && s.radiance.g == 3.0);
        assert_eq!(lights.escaped(Vec3::new(0.0, 0.0, 1.0), None), Rgb::BLACK);
    }

    #[test]
    fn selection_follows_power() {
        let scene = Scene {
            lights: vec![
                rect(
                    Vec3::new(0.0, 0.0, 1000.0),
                    Vec3::new(0.0, 0.0, -1.0),
                    100.0,
                    30.0,
                ),
                rect(
                    Vec3::new(0.0, 0.0, 1000.0),
                    Vec3::new(0.0, 0.0, -1.0),
                    100.0,
                    10.0,
                ),
                rect(Vec3::ZERO, Vec3::new(0.0, 0.0, -1.0), 100.0, 0.0),
            ],
            environment: black_env(),
            ..Scene::default()
        };
        let lights = Lights::new(&scene);
        assert_eq!(lights.len(), 2);
        // By flux (the static selection) and, the two being in the same place, per point too.
        assert!((lights.cdf[0] - 0.75).abs() < 1.0e-6);
        assert!((lights.cdf[1] - lights.cdf[0] - 0.25).abs() < 1.0e-6);
        let at = lights.select(Vec3::ZERO);
        assert!((lights.pmf(0, &at) - 0.75).abs() < 1.0e-6);
        assert!((lights.pmf(1, &at) - 0.25).abs() < 1.0e-6);
        assert_eq!(pick(&lights.cdf, 0.0).0, 0);
        assert_eq!(pick(&lights.cdf, 0.74).0, 0);
        assert_eq!(pick(&lights.cdf, 0.76).0, 1);
        assert_eq!(pick(&lights.cdf, 0.999_999_9).0, 1);
        let (_, rest) = pick(&lights.cdf, 0.375);
        assert!((rest - 0.5).abs() < 1.0e-6);
        // No lights at all, and a black environment: nothing to sample.
        let empty = Lights::new(&Scene {
            environment: black_env(),
            ..Scene::default()
        });
        assert!(empty.is_empty());
        assert_eq!(empty.sample(Vec3::ZERO, 0.5, (0.5, 0.5)), None);
    }

    fn point(position: Vec3, diameter: f32, power: f32) -> Light {
        Light {
            kind: LightKind::Point,
            position,
            direction: Vec3::new(0.0, 0.0, -1.0),
            size_x: diameter,
            size_y: diameter,
            power,
            flags: LIGHT_FLAG_GLOSSY,
            ..Light::default()
        }
    }

    /// Irradiance at `x` on a surface facing +Z, by stratified samples of the only light.
    fn irradiance_up(lights: &Lights, x: Vec3) -> f64 {
        let mut e = 0.0f64;
        let n = 64;
        for i in 0..n {
            for j in 0..n {
                let u = ((i as f32 + 0.5) / n as f32, (j as f32 + 0.5) / n as f32);
                if let Some(s) = lights.sample(x, 0.5, u) {
                    e += (s.radiance.g * s.wi.z.max(0.0) / s.pdf) as f64;
                }
            }
        }
        e / (n * n) as f64
    }

    #[test]
    fn a_point_light_gives_its_intensity_over_the_distance_squared() {
        // 12 W sent the same in every direction, 400 mm above: E = 12 / (4π · 0.4²) W/m², a
        // delta position (no other technique finds it); off the axis, cos θ / d².
        let scene = Scene {
            lights: vec![point(Vec3::new(0.0, 0.0, 400.0), 0.0, 12.0)],
            environment: black_env(),
            ..Scene::default()
        };
        let lights = Lights::new(&scene);
        assert_eq!(lights.len(), 1);
        let s = lights
            .sample(Vec3::ZERO, 0.5, (0.3, 0.7))
            .expect("point above");
        let want = 12.0 / (4.0 * fmath::PI * 0.16);
        assert!(s.delta && s.pdf == 1.0 && s.shadow);
        assert!(
            (s.radiance.g - want).abs() < want * 1.0e-5,
            "{}",
            s.radiance.g
        );
        assert!((s.distance - 400.0).abs() < 1.0e-3);
        let side = Vec3::new(300.0, 0.0, 0.0);
        let e = irradiance_up(&lights, side);
        let (d2, cos) = (0.25f64, 0.8f64);
        let want = 12.0 / (4.0 * std::f64::consts::PI * d2) * cos;
        assert!((e / want - 1.0).abs() < 1.0e-4, "{e} vs {want}");
        // A point is never seen: no camera or reflection rays find it.
        let up = Ray::new(Vec3::ZERO, Vec3::new(0.0, 0.0, 1.0));
        assert_eq!(lights.crossed(&up, f32::INFINITY, None), Rgb::BLACK);
        assert!(!lights.any_camera_visible());
    }

    #[test]
    fn a_sphere_light_lights_like_its_point_and_shows_its_radiance() {
        // A sphere of 100 mm diameter and 12 W, 400 mm above: on its axis a facing surface
        // receives exactly I / d², the point light's irradiance, whatever its size.
        let scene = Scene {
            lights: vec![Light {
                flags: LIGHT_FLAG_GLOSSY | LIGHT_FLAG_CAMERA,
                ..point(Vec3::new(0.0, 0.0, 400.0), 100.0, 12.0)
            }],
            environment: black_env(),
            ..Scene::default()
        };
        let lights = Lights::new(&scene);
        let e = irradiance_up(&lights, Vec3::ZERO);
        let want = 12.0 / (4.0 * std::f64::consts::PI * 0.16);
        assert!((e / want - 1.0).abs() < 2.0e-3, "{e} vs {want}");
        let s = lights.sample(Vec3::ZERO, 0.5, (0.5, 0.5)).expect("sphere");
        assert!(!s.delta && s.distance > 340.0 && s.distance < 400.0);
        // Its surface has the radiance I / (π r²); the camera and reflections see it.
        let radiance = 12.0 / (4.0 * fmath::PI) / (fmath::PI * 0.05 * 0.05);
        let up = Ray::new(Vec3::ZERO, Vec3::new(0.0, 0.0, 1.0));
        assert!((lights.crossed(&up, f32::INFINITY, None).g - radiance).abs() < radiance * 1.0e-4);
        assert!(lights.crossed(&up, 300.0, None) == Rgb::BLACK);
        let at = lights.select(Vec3::ZERO);
        let bsdf = Scattered {
            pdf: 1.0,
            from: &at,
            receiver: Receiver::UNKNOWN,
        };
        let w = lights.crossed(&up, f32::INFINITY, Some(bsdf)).g;
        assert!(w > 0.0 && w < radiance, "MIS weight of a BSDF ray: {w}");
        assert!(lights.camera_sees_panel(&up, f32::INFINITY));
        assert!(lights.any_camera_visible());
        // From inside the sphere nothing is sampled.
        assert_eq!(
            lights.sample(Vec3::new(0.0, 0.0, 390.0), 0.5, (0.5, 0.5)),
            None
        );
    }

    #[test]
    fn a_spot_lights_its_cone_and_fades_at_its_edge() {
        // A 60 degree cone pointing down with a 10 degree soft edge: inside the inner cone it is
        // its point light; past the edge nothing; in between the smoothstep.
        let spot = Light {
            kind: LightKind::Spot,
            spread_deg: 60.0,
            angle_deg: 10.0,
            ..point(Vec3::new(0.0, 0.0, 1000.0), 0.0, 20.0)
        };
        let lights = Lights::new(&Scene {
            lights: vec![spot],
            environment: black_env(),
            ..Scene::default()
        });
        let on_axis = lights.sample(Vec3::ZERO, 0.5, (0.5, 0.5)).expect("axis");
        let want = 20.0 / (4.0 * fmath::PI * 1.0);
        assert!((on_axis.radiance.g - want).abs() < want * 1.0e-5);
        let at = |deg: f32| {
            let a = deg * fmath::DEG_TO_RAD;
            Vec3::new(1000.0 * fmath::sin(a) / fmath::cos(a), 0.0, 0.0)
        };
        // 15 degrees: inside the inner cone (20 degrees); 31: outside the cone (30).
        let inner = lights
            .sample(at(15.0), 0.5, (0.5, 0.5))
            .expect("inner cone");
        let d2 = at(15.0).length_squared() + 1.0e6;
        assert!((inner.radiance.g - 20.0 / (4.0 * fmath::PI * d2 * 1.0e-6)).abs() < 1.0e-4);
        assert_eq!(lights.sample(at(31.0), 0.5, (0.5, 0.5)), None);
        // 25 degrees: half way through the soft edge, the smoothstep of one half.
        let edge = lights.sample(at(25.0), 0.5, (0.5, 0.5)).expect("soft edge");
        let d2 = at(25.0).length_squared() + 1.0e6;
        let full = 20.0 / (4.0 * fmath::PI * d2 * 1.0e-6);
        let t = (fmath::cos(25.0 * fmath::DEG_TO_RAD) - fmath::cos(30.0 * fmath::DEG_TO_RAD))
            / (fmath::cos(20.0 * fmath::DEG_TO_RAD) - fmath::cos(30.0 * fmath::DEG_TO_RAD));
        let smooth = t * t * (3.0 - 2.0 * t);
        assert!((edge.radiance.g - full * smooth).abs() < full * 1.0e-4);
        // A hard edge (no soft edge): all or nothing.
        let hard = Lights::new(&Scene {
            lights: vec![Light {
                angle_deg: 0.0,
                ..lights_spot(60.0)
            }],
            environment: black_env(),
            ..Scene::default()
        });
        assert!(hard.sample(at(29.0), 0.5, (0.5, 0.5)).is_some());
        assert_eq!(hard.sample(at(31.0), 0.5, (0.5, 0.5)), None);
    }

    fn lights_spot(spread: f32) -> Light {
        Light {
            kind: LightKind::Spot,
            spread_deg: spread,
            ..point(Vec3::new(0.0, 0.0, 1000.0), 0.0, 20.0)
        }
    }

    #[test]
    fn a_spot_sends_the_flux_of_its_cone() {
        // The flux through a sphere around a spot of 80 degrees with a soft edge of 15: its
        // point's intensity times the solid angle of its mask, which the interface's lumens use
        // (`spotFraction` of core/photometry.ts): integrated here by sampling the mask.
        let spot = Light {
            angle_deg: 15.0,
            ..lights_spot(80.0)
        };
        let lights = Lights::new(&Scene {
            lights: vec![spot],
            environment: black_env(),
            ..Scene::default()
        });
        let light = &lights.spheres[0];
        let n = 4096;
        let mut sum = 0.0f64;
        for i in 0..n {
            // Uniform in cos over the lower hemisphere (the cone points down): mask times dω.
            let c = (i as f64 + 0.5) / n as f64;
            let s = (1.0 - c * c).sqrt();
            let x = light.centre + Vec3::new(s as f32, 0.0, -c as f32) * 100.0;
            sum += light.mask(x) as f64 * std::f64::consts::TAU / n as f64;
        }
        let half = 40.0f64.to_radians();
        let inner = 25.0f64.to_radians();
        // Bounds: between the solid angles of the inner cone and of the whole cone.
        let solid = |a: f64| std::f64::consts::TAU * (1.0 - a.cos());
        assert!(sum > solid(inner) && sum < solid(half), "{sum}");
        // The same as the interface's 256-step midpoint integral of the smoothstep, to 0.1 %.
        let mut ui = 0.0f64;
        for i in 0..256 {
            let a = (i as f64 + 0.5) / 256.0 * half;
            let (co, ci) = (half.cos(), inner.cos());
            let t = ((a.cos() - co) / (ci - co)).clamp(0.0, 1.0);
            let mask = if a <= inner {
                1.0
            } else {
                t * t * (3.0 - 2.0 * t)
            };
            ui += mask * a.sin() * half / 256.0;
        }
        let ui = ui * std::f64::consts::TAU;
        assert!((sum / ui - 1.0).abs() < 1.0e-3, "{sum} vs {ui}");
    }

    #[test]
    fn a_narrow_spot_aimed_at_the_scene_is_chosen_like_its_point_light() {
        // With a bright environment, a 9 degree spot aimed at the scene is picked as often as the
        // point light it masks would be (its little flux would leave its pool noisy); aimed away,
        // a twentieth of that.
        let env = Environment {
            strength: 1.0,
            ..Environment::default()
        };
        let quad = Mesh::new(
            &[
                Vec3::new(-100.0, -100.0, 0.0),
                Vec3::new(100.0, -100.0, 0.0),
                Vec3::new(100.0, 100.0, 0.0),
            ],
            &[],
            &[0, 1, 2],
            0,
        )
        .expect("triangle");
        let pmf = |light: Light| {
            let lights = Lights::new(&Scene {
                lights: vec![light],
                geometry: crate::scene::Geometry::from_meshes(vec![quad.clone()]),
                environment: env.clone(),
                ..Scene::default()
            });
            // The static selection (by flux) of the sphere, entry 0.
            lights.cdf[0]
        };
        let at = Vec3::new(0.0, 0.0, 600.0);
        let bare = pmf(point(at, 0.0, 5.0));
        let spot = |direction: Vec3| Light {
            kind: LightKind::Spot,
            spread_deg: 9.0,
            angle_deg: 2.0,
            direction,
            ..point(at, 0.0, 5.0)
        };
        let aimed = pmf(spot(Vec3::new(0.0, 0.0, -1.0)));
        let away = pmf(spot(Vec3::new(0.0, 0.0, 1.0)));
        assert!(bare > 0.01 && bare < 0.99, "{bare}");
        assert!((aimed - bare).abs() < 1.0e-6, "{aimed} vs {bare}");
        assert!(away < aimed * 0.1, "{away} vs {aimed}");
    }

    #[test]
    fn a_light_without_shadow_says_so() {
        let lights = Lights::new(&Scene {
            lights: vec![
                Light {
                    flags: LIGHT_FLAG_GLOSSY | LIGHT_FLAG_NO_SHADOW,
                    ..point(Vec3::new(0.0, 0.0, 400.0), 0.0, 12.0)
                },
                Light {
                    flags: LIGHT_FLAG_NO_SHADOW,
                    ..rect(
                        Vec3::new(0.0, 0.0, 1000.0),
                        Vec3::new(0.0, 0.0, -1.0),
                        100.0,
                        1.0e-6,
                    )
                },
            ],
            environment: black_env(),
            ..Scene::default()
        });
        assert!(!lights.sample(Vec3::ZERO, 0.1, (0.5, 0.5)).unwrap().shadow);
        assert!(
            !lights
                .sample(Vec3::ZERO, 0.999_999_9, (0.5, 0.5))
                .unwrap()
                .shadow
        );
    }

    #[test]
    fn emissive_meshes_are_sampled_by_area() {
        // Two triangles of different size forming one quad at z = 100, facing down.
        let quad = Mesh::new(
            &[
                Vec3::new(-50.0, -50.0, 100.0),
                Vec3::new(50.0, -50.0, 100.0),
                Vec3::new(50.0, 50.0, 100.0),
                Vec3::new(-50.0, 50.0, 100.0),
            ],
            &[],
            &[0, 2, 1, 0, 3, 2],
            0,
        )
        .expect("quad");
        let scene = Scene {
            materials: vec![Material {
                kind: MATERIAL_EMISSIVE,
                emission: Rgb::WHITE,
                emission_power: 2.0,
                flags: MATERIAL_FLAG_LIGHT,
                ..Material::default()
            }],
            geometry: crate::scene::Geometry::from_meshes(vec![quad]),
            environment: black_env(),
            ..Scene::default()
        };
        let lights = Lights::new(&scene);
        assert_eq!(lights.len(), 1);
        assert!((lights.meshes[0].area - 10_000.0).abs() < 1.0e-2);
        // Irradiance at the centre below: E[L cos / pdf] = L · (solid-angle integral of cos).
        let mut e = 0.0f64;
        for i in 0..64 {
            for j in 0..64 {
                let u = ((i as f32 + 0.5) / 64.0, (j as f32 + 0.5) / 64.0);
                let sel = ((i * 64 + j) as f32 + 0.5) / 4096.0;
                let s = lights.sample(Vec3::ZERO, sel, u).expect("emitter");
                e += (s.radiance.g * s.wi.z / s.pdf) as f64;
            }
        }
        // A square of half-size a at height h: E = 4 L F with the corner form factor.
        let x = 0.5f64;
        let f = |x: f64, y: f64| {
            (x / (1.0 + x * x).sqrt() * (y / (1.0 + x * x).sqrt()).atan()
                + y / (1.0 + y * y).sqrt() * (x / (1.0 + y * y).sqrt()).atan())
                / (2.0 * std::f64::consts::PI)
        };
        let want = 2.0 * 4.0 * std::f64::consts::PI * f(x, x);
        assert!(
            (e / 4096.0 / want - 1.0).abs() < 0.01,
            "{} vs {want}",
            e / 4096.0
        );
        let at = lights.select(Vec3::ZERO);
        let s = Scattered {
            pdf: 1.0,
            from: &at,
            receiver: Receiver::UNKNOWN,
        };
        assert_eq!(lights.emitter_weight(5, s, 1.0, 1.0), 1.0);
        assert!(lights.emitter_weight(0, s, 100.0, 1.0) < 1.0);
    }

    #[test]
    fn a_light_close_to_the_point_is_chosen_there() {
        // Two equal point lights, one 100 mm above x and one 1000 mm away: per point the near
        // one weighs (1000/100)² = 100 times the far one; by flux (the static selection, as
        // before E12) they are chosen alike wherever the point is.
        let mut lights = Lights::new(&Scene {
            lights: vec![
                point(Vec3::new(0.0, 0.0, 100.0), 0.0, 5.0),
                point(Vec3::new(1000.0, 0.0, 0.0), 0.0, 5.0),
            ],
            environment: black_env(),
            ..Scene::default()
        });
        assert!(lights.per_point);
        let at = lights.select(Vec3::ZERO);
        let (near, far) = (lights.pmf(0, &at), lights.pmf(1, &at));
        assert!((near / far - 100.0).abs() < 1.0e-3, "{near} vs {far}");
        assert!((near + far - 1.0).abs() < 1.0e-6);
        // Next-event estimation's density is that probability (a point light: a delta).
        let s = lights
            .sample(Vec3::ZERO, 0.5, (0.5, 0.5))
            .expect("near light");
        assert!(s.delta && s.pdf == near && s.distance == 100.0);
        lights.per_point = false;
        let at = lights.select(Vec3::ZERO);
        assert!((lights.pmf(0, &at) - 0.5).abs() < 1.0e-6);
        assert!((lights.pmf(1, &at) - 0.5).abs() < 1.0e-6);
    }

    #[test]
    fn a_spot_is_chosen_only_where_its_cone_reaches() {
        // A spot aimed down at x and a panel above: inside the cone both may light x; outside it
        // the spot has no chance, and the panel takes it all.
        let spot = Light {
            kind: LightKind::Spot,
            spread_deg: 40.0,
            angle_deg: 5.0,
            ..point(Vec3::new(0.0, 0.0, 300.0), 20.0, 1.0)
        };
        let panel = rect(
            Vec3::new(0.0, 0.0, 2500.0),
            Vec3::new(0.0, 0.0, -1.0),
            1000.0,
            10.0,
        );
        let lights = Lights::new(&Scene {
            lights: vec![spot, panel],
            environment: black_env(),
            ..Scene::default()
        });
        let under = lights.select(Vec3::ZERO);
        assert!(lights.pmf(0, &under) > 0.5, "{}", lights.pmf(0, &under));
        let aside = lights.select(Vec3::new(800.0, 0.0, 0.0));
        assert_eq!(lights.pmf(0, &aside), 0.0);
        assert_eq!(lights.pmf(1, &aside), 1.0);
    }

    #[test]
    fn a_panel_seen_edge_on_keeps_a_chance() {
        // A 1 m panel facing up at the origin, and a point light to make the choice a choice.
        // A point in the panel's plane, beyond its rim, is edge on to its centre: a bound by the
        // centre's cosine alone would give the panel no chance there, and 1 mm above the plane,
        // where its rim lights the point at a grazing angle, next to none. The bound of the
        // reference (θu, the cone of the panel's points seen from x) keeps it in the choice,
        // and next-event estimation finds its light.
        let lights = Lights::new(&Scene {
            lights: vec![
                rect(Vec3::ZERO, Vec3::new(0.0, 0.0, 1.0), 1000.0, 10.0),
                point(Vec3::new(1500.0, 0.0, 400.0), 0.0, 10.0),
            ],
            environment: black_env(),
            ..Scene::default()
        });
        for x in [Vec3::new(1500.0, 0.0, 0.0), Vec3::new(1500.0, 0.0, 1.0)] {
            let at = lights.select(x);
            let pmf = lights.pmf(0, &at);
            assert!(pmf > 0.05, "{x:?}: {pmf}");
        }
        let x = Vec3::new(1500.0, 0.0, 1.0);
        let selection = lights.select(x);
        let mut found = 0;
        for i in 0..64 {
            let u = ((i % 8) as f32 / 8.0 + 0.0625, (i / 8) as f32 / 8.0 + 0.0625);
            if let Some(s) = lights.sample_selected(&selection, 0.01, u) {
                assert!(!s.delta && s.pdf > 0.0 && s.wi.z < 0.0);
                found += 1;
            }
        }
        assert_eq!(
            found, 64,
            "every point of the panel lights x from above its plane"
        );
        // Behind the panel, away from it, nothing of it can arrive: no chance at all.
        let behind = lights.select(Vec3::new(0.0, 0.0, -3000.0));
        assert_eq!(lights.pmf(0, &behind), 0.0);
        assert_eq!(lights.pmf(1, &behind), 1.0);
    }

    #[test]
    fn the_orientation_bound_holds_for_every_point_of_the_panel() {
        // Rects and disks in random orientations and points around them: the bound is never
        // below the cosine between the normal and the direction from any point of the panel to
        // x (checked on a grid of points over the panel), so the weight is not zero where the
        // panel can light x.
        let mut rng = crate::rng::Pcg32::seeded(12, 34);
        let mut r = || 2.0 * rng.next_f32() - 1.0;
        for case in 0..400 {
            let kind = if case % 2 == 0 {
                LightKind::Rect
            } else {
                LightKind::Disk
            };
            let light = Light {
                kind,
                position: Vec3::new(100.0 * r(), 100.0 * r(), 100.0 * r()),
                direction: Vec3::new(r(), r(), r()),
                up: Vec3::new(r(), r(), r()),
                size_x: 50.0 + 400.0 * r().abs(),
                size_y: 50.0 + 400.0 * r().abs(),
                ..Light::default()
            };
            let lights = Lights::new(&Scene {
                lights: vec![light],
                environment: black_env(),
                ..Scene::default()
            });
            let Some(panel) = lights.areas.first() else {
                continue;
            };
            let scale = if case % 3 == 0 { 200.0 } else { 2000.0 };
            let x = Vec3::new(scale * r(), scale * r(), scale * r());
            let v = x - panel.centre;
            let bound = panel.orientation(v, v.length_squared());
            let mut most = 0.0f32;
            for i in 0..=16 {
                for j in 0..=16 {
                    let p = panel.sample_point((i as f32 / 16.0, j as f32 / 16.0));
                    most = most.max((x - p).normalize().dot(panel.frame.z));
                }
            }
            assert!(bound >= most - 1.0e-5, "case {case}: {bound} < {most}");
            if most > 1.0e-5 {
                assert!(panel.weight(x) > 0.0, "case {case}");
            }
        }
    }

    #[test]
    fn the_orientation_bound_holds_for_every_face_of_a_one_sided_emitter() {
        // A one-sided cap of a sphere (its front faces look up and out, within some 60 degrees
        // of +Z) and points all around it: the bound from the cone of its normals is never below
        // the cosine between a front face's normal and the direction from a point of that face
        // to x. Two-sided, the same cap may face x from anywhere: the bound is 1.
        let sphere = crate::example::icosphere(Vec3::new(30.0, -20.0, 50.0), 200.0, 2);
        let positions: Vec<Vec3> = (0..sphere.vertex_count())
            .filter_map(|i| sphere.position(i))
            .collect();
        let indices: Vec<u32> = sphere
            .indices()
            .chunks(3)
            .filter(|t| {
                let c = (positions[t[0] as usize]
                    + positions[t[1] as usize]
                    + positions[t[2] as usize])
                    * (1.0 / 3.0);
                c.z - 50.0 > 100.0
            })
            .flatten()
            .copied()
            .collect();
        let cap = Mesh::new(&positions, &[], &indices, 0).expect("cap");
        let lights = |flags: u32| {
            Lights::new(&Scene {
                materials: vec![Material {
                    kind: MATERIAL_EMISSIVE,
                    emission: Rgb::WHITE,
                    emission_power: 1.0,
                    flags: MATERIAL_FLAG_LIGHT,
                    ..Material::default()
                }],
                geometry: crate::scene::Geometry::new(
                    vec![cap.clone()],
                    vec![crate::geometry::Instance {
                        flags,
                        ..crate::geometry::Instance::new(0, crate::geometry::Transform::IDENTITY, 0)
                    }],
                )
                .expect("geometry"),
                environment: black_env(),
                ..Scene::default()
            })
        };
        let one_sided = lights(INSTANCE_ONE_SIDED);
        let two_sided = lights(0);
        let emitter = &one_sided.meshes[0];
        assert!(
            emitter.cos_sin_o.0 > 0.3 && emitter.cos_sin_o.0 < 0.9,
            "{:?}",
            emitter.cos_sin_o
        );
        assert_eq!(two_sided.meshes[0].cos_sin_o.0, -1.0);
        let mut rng = crate::rng::Pcg32::seeded(7, 8);
        let mut r = || 2.0 * rng.next_f32() - 1.0;
        let mut lit = 0;
        for case in 0..300 {
            let scale = if case % 3 == 0 { 300.0 } else { 3000.0 };
            let x = emitter.centroid + Vec3::new(scale * r(), scale * r(), scale * r());
            let v = x - emitter.centroid;
            let bound = orientation_bound(
                v,
                v.length_squared(),
                emitter.axis,
                emitter.cos_sin_o,
                emitter.bound,
            );
            let mut most = 0.0f32;
            for (t, [a, b, c]) in emitter.corners.iter().enumerate() {
                for w in [
                    [1.0, 0.0, 0.0],
                    [0.0, 1.0, 0.0],
                    [0.0, 0.0, 1.0],
                    [1.0 / 3.0; 3],
                ] {
                    let p = *a * w[0] + *b * w[1] + *c * w[2];
                    most = most.max((x - p).normalize().dot(emitter.normals[t]));
                }
            }
            assert!(bound >= most - 1.0e-5, "case {case}: {bound} < {most}");
            if most > 1.0e-5 {
                assert!(emitter.weight(x) > 0.0, "case {case}");
                lit += 1;
            }
            assert!(two_sided.meshes[0].weight(x) > 0.0);
        }
        assert!(lit > 50 && lit < 300, "{lit}");
    }

    /// A scene with one light of every kind next-event estimation samples by area or solid
    /// angle, all found by BSDF rays too: two panels, a sphere light, a sun disc, an emissive
    /// quad sampled as a light and the studio dome.
    fn every_kind() -> Scene {
        let quad = Mesh::new(
            &[
                Vec3::new(-400.0, 300.0, 100.0),
                Vec3::new(-200.0, 300.0, 100.0),
                Vec3::new(-200.0, 300.0, 300.0),
                Vec3::new(-400.0, 300.0, 300.0),
            ],
            &[],
            &[0, 1, 2, 0, 2, 3],
            0,
        )
        .expect("quad");
        Scene {
            lights: vec![
                rect(
                    Vec3::new(0.0, 0.0, 800.0),
                    Vec3::new(0.0, 0.0, -1.0),
                    600.0,
                    20.0,
                ),
                Light {
                    kind: LightKind::Disk,
                    ..rect(
                        Vec3::new(700.0, 0.0, 300.0),
                        Vec3::new(-1.0, 0.0, -0.2),
                        300.0,
                        8.0,
                    )
                },
                Light {
                    kind: LightKind::Spot,
                    spread_deg: 120.0,
                    angle_deg: 20.0,
                    ..point(Vec3::new(-300.0, -300.0, 250.0), 80.0, 3.0)
                },
                Light {
                    kind: LightKind::Sun,
                    direction: Vec3::new(0.3, 0.2, -1.0),
                    power: 2.0,
                    angle_deg: 8.0,
                    ..Light::default()
                },
                // L5: a sphere of 90 mm that glows as the wall washer's candela say, aimed at the
                // middle of the floor.
                Light {
                    kind: LightKind::Ies,
                    up: Vec3::new(0.0, 0.0, 1.0),
                    direction: Vec3::new(-0.6, 0.5, -0.6).normalize(),
                    ies: Some(ies_profile(crate::ies::tests::WALL_WASHER)),
                    ..point(Vec3::new(300.0, -250.0, 300.0), 90.0, 6.0)
                },
            ],
            materials: vec![Material {
                kind: MATERIAL_EMISSIVE,
                emission: Rgb::WHITE,
                emission_power: 4.0,
                flags: MATERIAL_FLAG_LIGHT,
                ..Material::default()
            }],
            geometry: crate::scene::Geometry::from_meshes(vec![quad]),
            ..Scene::default()
        }
    }

    #[test]
    fn next_event_estimation_and_bsdf_rays_agree_on_every_probability() {
        // MIS needs one density per light and direction, whichever technique found it. Here a
        // BSDF ray of the very density of a light sample, sent from the same vertex along the
        // sample's direction, must get the power heuristic's 1/2 for what it finds: the light's
        // density on the BSDF side (`crossed`, `escaped`, `emitter_weight`) is the sample's,
        // selection included.
        let lights = Lights::new(&every_kind());
        assert_eq!(lights.len(), 7);
        assert!(lights.per_point);
        let mut rng = crate::rng::Pcg32::seeded(5, 6);
        let mut checked = [0usize; 7];
        for _ in 0..4000 {
            let x = Vec3::new(
                600.0 * (rng.next_f32() - 0.5),
                400.0 * (rng.next_f32() - 0.5),
                10.0 + 50.0 * rng.next_f32(),
            );
            let selection = lights.select(x);
            let u_select = rng.next_f32();
            let u = (rng.next_f32(), rng.next_f32());
            let Some(s) = lights.sample_selected(&selection, u_select, u) else {
                continue;
            };
            if s.delta {
                continue;
            }
            // The entry chosen, by `pick` on what `build_cdf` makes of the weights at x (the
            // selection rebuilds that distribution entry by entry).
            let weights: Vec<f32> = (0..lights.len()).map(|e| lights.weight(e, x)).collect();
            let entry = pick(&build_cdf(&weights), u_select).0;
            let bsdf = Scattered {
                pdf: s.pdf,
                from: &selection,
                receiver: Receiver::UNKNOWN,
            };
            let ray = Ray::new(x, s.wi);
            // Only rays that cross the one light sampled (the sum would mix two weights).
            let crossings = lights
                .areas
                .iter()
                .filter(|l| l.intersect(&ray, f32::INFINITY).is_some())
                .count()
                + lights
                    .spheres
                    .iter()
                    .filter(|l| l.intersect(&ray, f32::INFINITY).is_some())
                    .count();
            let crosses_one = crossings == 1;
            let weight = match lights.entries[entry] {
                LightRef::Area(_) | LightRef::Sphere(_) if !crosses_one => continue,
                LightRef::Area(a) => {
                    let light = &lights.areas[a as usize];
                    let cos = -s.wi.dot(light.frame.z);
                    lights.crossed(&ray, f32::INFINITY, Some(bsdf)).g / light.radiance_at(cos).g
                }
                LightRef::Sphere(i) => {
                    let light = &lights.spheres[i as usize];
                    lights.crossed(&ray, f32::INFINITY, Some(bsdf)).g
                        / (light.radiance.g * light.mask(x))
                }
                LightRef::Sun(s0) => {
                    // What the sky adds beyond the environment is the sun disc.
                    let all = lights.escaped(s.wi, Some(bsdf)).g;
                    let env = lights.escaped_environment(s.wi, bsdf).g;
                    (all - env) / lights.suns[s0 as usize].radiance.g
                }
                LightRef::Environment => {
                    lights.escaped_environment(s.wi, bsdf).g / lights.env.radiance(s.wi).g
                }
                LightRef::Mesh(_) => {
                    let cos = s.wi.dot(Vec3::new(0.0, 1.0, 0.0));
                    lights.emitter_weight(0, bsdf, s.distance, cos)
                }
            };
            assert!(
                (weight - 0.5).abs() < 2.0e-3,
                "{:?} at {x:?}: {weight}",
                lights.entries[entry]
            );
            checked[entry] += 1;
        }
        assert!(checked.iter().all(|&n| n > 10), "{checked:?}");
    }

    #[test]
    fn beyond_sixty_four_lights_every_point_chooses_by_flux() {
        // Up to MAX_LOCAL_LIGHTS entries the choice is per point; one more and it is the static
        // one, for next-event estimation and for the MIS weights alike.
        let row = |n: usize| -> Vec<Light> {
            (0..n)
                .map(|i| point(Vec3::new(100.0 * i as f32, 0.0, 200.0), 0.0, 1.0))
                .collect()
        };
        for (n, per_point) in [(MAX_LOCAL_LIGHTS, true), (MAX_LOCAL_LIGHTS + 1, false)] {
            let lights = Lights::new(&Scene {
                lights: row(n),
                environment: black_env(),
                ..Scene::default()
            });
            assert_eq!((lights.len(), lights.per_point), (n, per_point));
            let x = Vec3::new(0.0, 0.0, 0.0);
            let s = lights.sample(x, 0.0, (0.5, 0.5)).expect("the first light");
            let at = lights.select(x);
            assert_eq!(s.pdf, lights.pmf(0, &at));
            if per_point {
                // The one straight above x weighs most.
                assert!(s.pdf > 0.2, "{}", s.pdf);
            } else {
                assert_eq!(s.pdf, lights.cdf[0]);
                assert!(s.pdf < 0.1, "{}", s.pdf);
            }
        }
    }

    #[test]
    fn one_light_is_chosen_with_probability_one_wherever_it_can_light() {
        // With a single entry the choice is certain, as it was by flux: the densities, and so
        // the pixels, of a scene with one light are those of before E12 (the render tests
        // compare whole films).
        for scene in [
            Scene {
                lights: vec![rect(
                    Vec3::new(0.0, 0.0, 800.0),
                    Vec3::new(0.0, 0.0, -1.0),
                    600.0,
                    20.0,
                )],
                environment: black_env(),
                ..Scene::default()
            },
            Scene {
                lights: vec![point(Vec3::new(0.0, 0.0, 300.0), 40.0, 3.0)],
                environment: black_env(),
                ..Scene::default()
            },
            Scene::default(),
        ] {
            let mut lights = Lights::new(&scene);
            assert_eq!(lights.len(), 1);
            // By flux it costs nothing, so a single entry is chosen that way; per point (forced
            // here) it is the same certainty.
            assert!(!lights.per_point);
            lights.per_point = true;
            for x in [Vec3::ZERO, Vec3::new(123.0, -45.0, 6.0)] {
                let at = lights.select(x);
                assert_eq!(lights.pmf(0, &at), 1.0);
            }
        }
    }

    // --- IES lights (L5) -------------------------------------------------------------------

    fn ies_profile(text: &str) -> Arc<IesProfile> {
        Arc::new(IesProfile::parse(text.as_bytes()).expect("a valid profile"))
    }

    /// An IES light of `power` watts and `diameter` mm at `position`, its axis `direction`, its
    /// horizontal angle 0 along `up`.
    fn ies_light(
        profile: &str,
        position: Vec3,
        direction: Vec3,
        up: Vec3,
        diameter: f32,
        power: f32,
    ) -> Light {
        Light {
            kind: LightKind::Ies,
            direction,
            up,
            ies: Some(ies_profile(profile)),
            ..point(position, diameter, power)
        }
    }

    /// The intensity in W/sr an IES point light at the origin sends towards `x` (the radiance of
    /// its sample times the squared distance in metres).
    fn ies_intensity(lights: &Lights, x: Vec3) -> Option<f32> {
        let s = lights.sample(x, 0.5, (0.5, 0.5))?;
        // G15: a glossy IES light sends caustic photons, as a point light does.
        assert!(s.delta && s.pdf == 1.0 && s.shadow && s.photon);
        Some(s.radiance.g * x.length_squared() * MM2_TO_M2)
    }

    fn only(light: Light) -> Lights {
        Lights::new(&Scene {
            lights: vec![light],
            environment: black_env(),
            ..Scene::default()
        })
    }

    #[test]
    fn an_ies_light_sends_the_candela_of_its_file_at_0_30_and_60_degrees() {
        // The criterion of L5. A downlight of the hand-written file (1000 cd on its axis, 750 at
        // 30°, 250 at 60°, nodes of its table) with power 12 W: as bright on its axis as the point
        // light of 12 W, 12 / 4π W/sr, and the file's share of that elsewhere. It points down.
        let power = 12.0f32;
        let peak = power / (4.0 * fmath::PI);
        let lights = only(ies_light(
            crate::ies::tests::DOWNLIGHT,
            Vec3::ZERO,
            Vec3::new(0.0, 0.0, -1.0),
            Vec3::new(0.0, 1.0, 0.0),
            0.0,
            power,
        ));
        assert_eq!(lights.len(), 1);
        // 0°, 30° and 60° are table nodes; 35°, 45° and 75° lie between them, where the file is
        // linear: 668.5, 500 and 73.5 cd (the smooth 1000 cos² would say 671.1, 500 and 67.0, so
        // a lookup that took the nearest node or the curve it was rounded from would fail).
        // Tolerance: the angle comes back from a unit vector through `atan2` in f32 (good to a few
        // 1e-7 rad) and the table's steepest slope is 14 cd per degree (800 cd/rad): the lookup is
        // within 6.3e-8 of the peak of the file's values at every direction below (measured), f32
        // round-off. The test allows 1e-6 of the peak, sixteen times that and 2 600 times under the
        // 0.26 % by which the smooth curve differs from the file at 35°, so a lookup that took the
        // nearest node or the curve it was rounded from would fail.
        for (theta, candela) in [
            (0.0f32, 1000.0f32),
            (30.0, 750.0),
            (60.0, 250.0),
            (35.0, 668.5),
            (45.0, 500.0),
            (75.0, 73.5),
        ] {
            for azimuth in [0.0f32, 90.0, 217.0] {
                let (t, a) = (theta.to_radians(), azimuth.to_radians());
                let x = Vec3::new(t.sin() * a.cos(), t.sin() * a.sin(), -t.cos()) * 500.0;
                let got = ies_intensity(&lights, x).expect("lit");
                let want = peak * candela / 1000.0;
                assert!(
                    (got - want).abs() <= 1.0e-6 * peak,
                    "{theta}° at {azimuth}°: {got} against {want}"
                );
            }
        }
        // The file sends nothing above the horizon: 90° is its last node (0 cd), and past it,
        // upwards, there is no light to sample.
        for x in [
            Vec3::new(500.0, 0.0, 0.0),
            Vec3::new(300.0, 0.0, 400.0),
            Vec3::new(0.0, 0.0, 500.0),
        ] {
            assert_eq!(lights.sample(x, 0.5, (0.5, 0.5)), None, "{x:?}");
        }
    }

    #[test]
    fn an_ies_light_is_turned_by_its_axis_and_its_up() {
        // The wall washer at 60° off its axis, 560 / 430 / 330 / 380 cd in C0, C90, C180, C270 of
        // 900 at its peak. Its axis is +y and its up +z: C0 lies towards +z, and C90 (up × axis)
        // towards -x, counter-clockwise looking along the axis from behind.
        let power = 4.0 * fmath::PI * 9.0; // 9 W/sr at the peak: 1 W/sr per 100 cd
        let lights = only(ies_light(
            crate::ies::tests::WALL_WASHER,
            Vec3::ZERO,
            Vec3::new(0.0, 1.0, 0.0),
            Vec3::new(0.0, 0.0, 1.0),
            0.0,
            power,
        ));
        let at = |side: Vec3| {
            let t = 60.0f32.to_radians();
            ies_intensity(
                &lights,
                (Vec3::new(0.0, 1.0, 0.0) * t.cos() + side * t.sin()) * 400.0,
            )
            .expect("lit")
        };
        for (side, candela) in [
            (Vec3::new(0.0, 0.0, 1.0), 5.60),
            (Vec3::new(-1.0, 0.0, 0.0), 4.30),
            (Vec3::new(0.0, 0.0, -1.0), 3.30),
            (Vec3::new(1.0, 0.0, 0.0), 3.80),
        ] {
            let got = at(side);
            assert!(
                (got - candela).abs() < 2.0e-3,
                "{side:?}: {got} against {candela}"
            );
        }
        // Turning the light about its axis turns the pattern with it: up = -x puts C0 on -x
        // (and C90, up × axis = (-1,0,0) × (0,1,0) = (0,0,-1), on -z).
        let turned = only(ies_light(
            crate::ies::tests::WALL_WASHER,
            Vec3::ZERO,
            Vec3::new(0.0, 1.0, 0.0),
            Vec3::new(-1.0, 0.0, 0.0),
            0.0,
            power,
        ));
        let t = 60.0f32.to_radians();
        let toward = |side: Vec3| {
            ies_intensity(
                &turned,
                (Vec3::new(0.0, 1.0, 0.0) * t.cos() + side * t.sin()) * 400.0,
            )
            .expect("lit")
        };
        assert!((toward(Vec3::new(-1.0, 0.0, 0.0)) - 5.60).abs() < 2.0e-3);
        assert!((toward(Vec3::new(0.0, 0.0, -1.0)) - 4.30).abs() < 2.0e-3);
        // An up that is not square to the axis is squared to it, as an area light's is.
        let slanted = only(ies_light(
            crate::ies::tests::WALL_WASHER,
            Vec3::ZERO,
            Vec3::new(0.0, 1.0, 0.0),
            Vec3::new(0.0, 1.0, 1.0),
            0.0,
            power,
        ));
        let again = ies_intensity(
            &slanted,
            (Vec3::new(0.0, 1.0, 0.0) * t.cos() + Vec3::new(0.0, 0.0, 1.0) * t.sin()) * 400.0,
        )
        .expect("lit");
        assert!((again - 5.60).abs() < 2.0e-3, "{again}");
    }

    #[test]
    fn an_ies_light_scales_with_its_power_and_not_with_the_file_s_lumens() {
        // The file gives the shape: doubling its candela multiplier changes nothing, doubling the
        // power doubles the light.
        let at = |profile: &str, power: f32| {
            let lights = only(ies_light(
                profile,
                Vec3::ZERO,
                Vec3::new(0.0, 0.0, -1.0),
                Vec3::new(0.0, 1.0, 0.0),
                0.0,
                power,
            ));
            ies_intensity(&lights, Vec3::new(300.0, 0.0, -400.0)).expect("lit")
        };
        let base = at(crate::ies::tests::DOWNLIGHT, 5.0);
        let doubled_file = crate::ies::tests::DOWNLIGHT.replacen("1 2094 1 10", "1 2094 2 10", 1);
        assert!((at(&doubled_file, 5.0) / base - 1.0).abs() < 1.0e-6);
        assert!((at(crate::ies::tests::DOWNLIGHT, 10.0) / base - 2.0).abs() < 1.0e-6);
        // And the colour tints it.
        let mut tinted = ies_light(
            crate::ies::tests::DOWNLIGHT,
            Vec3::ZERO,
            Vec3::new(0.0, 0.0, -1.0),
            Vec3::new(0.0, 1.0, 0.0),
            0.0,
            5.0,
        );
        tinted.color = Rgb::new(1.0, 0.5, 0.25);
        let s = only(tinted)
            .sample(Vec3::new(300.0, 0.0, -400.0), 0.5, (0.5, 0.5))
            .expect("lit");
        assert!((s.radiance.g / s.radiance.r - 0.5).abs() < 1.0e-6);
        assert!((s.radiance.b / s.radiance.r - 0.25).abs() < 1.0e-6);
    }

    #[test]
    fn an_ies_light_of_some_size_glows_as_its_profile_says() {
        // A sphere of 60 mm with a profile is sampled in the cone it fills, as a spot is, and
        // carries the profile's share of its peak radiance; the camera sees it with that share.
        let power = 8.0f32;
        let lights = only(Light {
            flags: LIGHT_FLAG_GLOSSY | LIGHT_FLAG_CAMERA,
            ..ies_light(
                crate::ies::tests::DOWNLIGHT,
                Vec3::ZERO,
                Vec3::new(0.0, 0.0, -1.0),
                Vec3::new(0.0, 1.0, 0.0),
                60.0,
                power,
            )
        });
        assert!(lights.any_camera_visible());
        let peak_radiance = power / (4.0 * fmath::PI) / (fmath::PI * 0.03 * 0.03);
        let on_axis = lights
            .sample(Vec3::new(0.0, 0.0, -500.0), 0.5, (0.3, 0.6))
            .expect("lit");
        assert!(!on_axis.delta && on_axis.photon);
        assert!((on_axis.radiance.g / peak_radiance - 1.0).abs() < 1.0e-5);
        let x = Vec3::new(
            500.0 * 30.0f32.to_radians().sin(),
            0.0,
            -500.0 * 30.0f32.to_radians().cos(),
        );
        let off_axis = lights.sample(x, 0.5, (0.3, 0.6)).expect("lit");
        assert!((off_axis.radiance.g / peak_radiance - 0.75).abs() < 1.0e-4);
        // The camera, 600 mm below, sees the sphere's face at the same share.
        let ray = Ray::new(Vec3::new(0.0, 0.0, -600.0), Vec3::new(0.0, 0.0, 1.0));
        let seen = lights.crossed(&ray, f32::INFINITY, None);
        assert!((seen.g / peak_radiance - 1.0).abs() < 1.0e-5);
        // From beyond the horizon of the profile it is dark.
        let side = Ray::new(Vec3::new(-600.0, 0.0, 0.0), Vec3::new(1.0, 0.0, 0.0));
        assert_eq!(lights.crossed(&side, f32::INFINITY, None), Rgb::BLACK);
        // A sphere of 60 mm at 1 m subtends 3.4° and the profile changes slowly: next-event
        // estimation and BSDF sampling together count it once, as for any sphere light.
        let again = lights.crossed(&ray, f32::INFINITY, None);
        assert_eq!(seen, again);
    }

    #[test]
    fn an_ies_light_without_a_profile_or_an_axis_is_no_light() {
        let mut bare = ies_light(
            crate::ies::tests::DOWNLIGHT,
            Vec3::ZERO,
            Vec3::new(0.0, 0.0, -1.0),
            Vec3::new(0.0, 1.0, 0.0),
            0.0,
            5.0,
        );
        bare.ies = None;
        assert!(only(bare).is_empty());
        let mut no_axis = ies_light(
            crate::ies::tests::DOWNLIGHT,
            Vec3::ZERO,
            Vec3::ZERO,
            Vec3::new(0.0, 1.0, 0.0),
            0.0,
            5.0,
        );
        no_axis.direction = Vec3::ZERO;
        assert!(only(no_axis).is_empty());
    }

    #[test]
    fn an_ies_light_is_chosen_where_its_profile_reaches() {
        // A downlight and a wall washer of the same power. Per point the weight of each is its
        // intensity towards the point over the distance squared, the profile's own value there.
        // The washer points up: below it, straight down, is its 180° (0 cd); the downlight is the
        // only light to be chosen there, whatever else is far away.
        let down = Vec3::new(0.0, 0.0, -1.0);
        let lights = Lights::new(&Scene {
            lights: vec![
                ies_light(
                    crate::ies::tests::DOWNLIGHT,
                    Vec3::new(-500.0, 0.0, 600.0),
                    down,
                    Vec3::new(0.0, 1.0, 0.0),
                    0.0,
                    10.0,
                ),
                ies_light(
                    crate::ies::tests::WALL_WASHER,
                    Vec3::new(500.0, 0.0, 600.0),
                    Vec3::new(0.0, 0.0, 1.0),
                    Vec3::new(0.0, 1.0, 0.0),
                    0.0,
                    10.0,
                ),
            ],
            environment: black_env(),
            ..Scene::default()
        });
        assert!(lights.per_point);
        // Under the downlight: 1000 cd at 0° and 0.6 m away against the washer at 121° off its
        // axis (60 cd on its table), 1.17 m away.
        let under_downlight = lights.select(Vec3::new(-500.0, 0.0, 0.0));
        assert!(
            lights.pmf(0, &under_downlight) > 0.99,
            "{}",
            lights.pmf(0, &under_downlight)
        );
        // Under the washer's back: 180° off its axis, 0 cd, so it cannot be chosen there.
        let under_washer = lights.select(Vec3::new(500.0, 0.0, 0.0));
        assert_eq!(lights.pmf(1, &under_washer), 0.0);
        assert_eq!(lights.pmf(0, &under_washer).to_bits(), 1.0f32.to_bits());
    }

    #[test]
    fn the_static_selection_weighs_an_ies_light_by_where_it_sends_its_flux() {
        // Inside the sphere that bounds the scene (empty geometry: 1 m around the origin) a light
        // sends its whole flux into the scene: its weight is its flux, the profile's efficiency
        // over the peak's point light. A downlight (efficiency 1/6) against an isotropic profile
        // (1) of the same power at the same distance: 1 to 6.
        let isotropic = "IESNA:LM-63-2002\n[LUMINAIRE] sphere\nTILT=NONE\n1 1000 1 3 1 1 2 0 0 0\n1 1 10\n0 90 180\n0\n100 100 100\n";
        let place = |profile: &str, side: f32| {
            ies_light(
                profile,
                Vec3::new(side * 400.0, 0.0, 0.0),
                Vec3::new(0.0, 0.0, -1.0),
                Vec3::new(0.0, 1.0, 0.0),
                0.0,
                10.0,
            )
        };
        let lights = Lights::new(&Scene {
            lights: vec![
                place(crate::ies::tests::DOWNLIGHT, 1.0),
                place(isotropic, -1.0),
            ],
            environment: black_env(),
            ..Scene::default()
        });
        let efficiency = ies_profile(crate::ies::tests::DOWNLIGHT).efficiency();
        let ratio = lights.flux_pmf[0] / lights.flux_pmf[1];
        assert!(
            (ratio / efficiency - 1.0).abs() < 1.0e-5,
            "{ratio} against {efficiency}"
        );
        assert!((efficiency - 1.0 / 6.0).abs() < 2.0e-3);
        // Outside it (a scene 1 m across seen from 20 m), as for a spot: the intensity towards the
        // centre of the scene. Aimed at it, a downlight weighs as the point light of its power;
        // turned away it weighs a twentieth of that (the floor of the heuristic).
        let far = |direction: Vec3| {
            Lights::new(&Scene {
                lights: vec![
                    ies_light(
                        crate::ies::tests::DOWNLIGHT,
                        Vec3::new(0.0, 0.0, 20_000.0),
                        direction,
                        Vec3::new(0.0, 1.0, 0.0),
                        0.0,
                        10.0,
                    ),
                    point(Vec3::new(0.0, 0.0, -20_000.0), 0.0, 10.0),
                ],
                environment: black_env(),
                ..Scene::default()
            })
        };
        let aimed = far(Vec3::new(0.0, 0.0, -1.0));
        assert!((aimed.flux_pmf[0] / aimed.flux_pmf[1] - 1.0).abs() < 1.0e-5);
        let away = far(Vec3::new(0.0, 0.0, 1.0));
        assert!((away.flux_pmf[0] / away.flux_pmf[1] - 0.05).abs() < 1.0e-5);
    }
}

#[cfg(test)]
mod clear_field_tests;

mod shaping;
#[cfg(test)]
mod shaping_tests;
