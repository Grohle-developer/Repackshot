//! Camera optics beyond the plain thin lens: the `LENS` section of an RSB file.
//!
//! # The enhanced thin lens (O1)
//!
//! A camera with a [`Lens`] is still a thin lens of `focal_mm` at `fstop` focused at `focus_dist`
//! (`CAMR`), and a lens whose every knob is neutral renders exactly as the plain thin lens. On top
//! of it, per camera sample:
//!
//! 1. **Pupil.** The point on the aperture comes from the two lens dimensions of the sampler
//!    ([`DIM_LENS`]) through [`pupil::Pupil`]: a round iris, an iris of 3 to 18 straight or curved
//!    blades turned by a rotation, or a picture (an aperture mask that replaces the iris, or a
//!    texture multiplied with it), with a radial density profile (uniform, bright centre, bright
//!    ring, apodized) and a central obstruction. Everything is sampled with its exact density:
//!    nothing is rejected and no sample is weighted, so the stratification of the Sobol points
//!    carries over and the brightness does not change.
//! 2. **Swirl** (artistic, *not physical*): the pupil point is compressed along the image's
//!    radial direction, stretched along the tangential one and turned, in proportion to the
//!    image height `h` (0 on the axis, 1 at the corner of the frame, `field_mm`).
//! 3. **Cat's eye**: the beam of a point off the axis is clipped by a second disc of the pupil's
//!    radius, displaced towards the axis by `cats_eye × h` radii. A sample outside it is blocked:
//!    it still traces its ray (for the coverage of a transparent background) but brings no light,
//!    which is the optical vignetting that comes with the cat's eye of a real lens.
//! 4. **Chromatic aberration by bands** (artistic, *not physical*; decision 3 of the lead): with
//!    `ca_amount > 0` each sample takes one of the bands R, G, B, stratified over the samples of the
//!    pixel ([`PixelSampler::strata`] of [`DIM_LENS_BAND`]: every three consecutive samples are the
//!    three bands, and the three share one point of the pupil, the band's own Sobol sequence,
//!    so the colours of a disc's interior agree instead of speckling), scales its pupil point radially by
//!    `1 + a·CA_SCALE[band]` and moves it by `a·CA_SHIFT[band]·h` along the image's radial
//!    direction, and weighs only its own channel (three times, so the bands average to white).
//!    The focus plane is the same for every band: what is in focus stays sharp; out-of-focus
//!    discs get coloured rims, more of them towards the edge of the frame.
//! 5. **Anamorphic squeeze**: the pupil is `squeeze` times narrower than tall, so the blur discs
//!    are tall ovals. The image is rendered desqueezed: the projection does not change.
//! 6. **Tilt and shift**: the chief ray of a sensor point `(x, y)` (millimetres, from the centre
//!    of the frame) leaves along `forward·f + right·(x + shift_x) + up·(y + shift_y)`: a shift
//!    moves the frame without changing the perspective. A tilt of `tilt_deg` about an axis in the
//!    sensor plane at `tilt_axis_deg` from the camera's right turns the lens plane (the pupil
//!    lies in it) and the plane of sharp focus by the hinge rule (Merklinger, *Principles of View
//!    Camera Focus*): through the focus point on the axis, `focus_dist` in front of the lens, with
//!    the normal `f·forward + u·sin(α)·b` (`u` the focus distance, `b = forward × axis`), so that
//!    it meets the lens's front focal plane on the hinge line `f / sin α` from the lens, and the
//!    sensor plane `f u / (u cos α − f)` behind it on the lens plane (Scheimpflug). A positive tilt
//!    about the horizontal axis tips the lens down: the focus plane leans back towards the floor.
//!    A chief ray that does not meet the focus plane in front of the lens is focused at infinity.
//!
//! A traced lens (O2) takes the shift as a sensor offset too, and since O4 the tilt: the lens
//! turns about the camera position until its own plane of sharp focus (the conjugate of the
//! sensor plane) leans as this one does, with the frame's centre refocused on the focus point by
//! real rays (`traced::tilt`).
//!
//! # Effect filters (O3a)
//!
//! A stack of up to three filters in front of the lens ([`filters`]: diffusion, glimmer, soft,
//! net, star, streak) scatters the camera ray after the steps above: with the filter's probability
//! `s` the ray is turned by an angle from its PSF and weighs `a` (times the tint on the wide parts
//! of the PSF), otherwise it goes straight on, so the image is `(1 − s)·I + s·a·(I ⊗ K_T)` with
//! the bokeh and the focus of the lens. Each filter draws its numbers from its own dimensions
//! beyond the Sobol table ([`crate::sampler::DIM_LENS_FILTER`]); a lens without filters draws none
//! of them. Each camera sample with filters is also connected, through the PSF, to a light the
//! camera sees ([`Lens::connection`]), weighed against the scattering lobe by lobe.
//!
//! The exact passes (X2) keep the plain thin lens: the `coc` pass is the circle of confusion of a
//! round, untilted aperture of `focal_mm / fstop` ([`crate::passes::coc_diameter`]), whatever the
//! lens. The ray of the exact passes ([`crate::render::centre_ray`]) goes through the lens centre
//! and honours the shift.
//!
//! Only `+ − × ÷ sqrt` and the [`fmath`] functions are used, so a lens gives the same pixels on
//! every platform, and the only new random number (the band) lives beyond the Sobol table: a
//! scene without a `LENS` section draws exactly the numbers it drew before.
//!
//! [`DIM_LENS`]: crate::sampler::DIM_LENS
//! [`DIM_LENS_BAND`]: crate::sampler::DIM_LENS_BAND
//! [`PixelSampler::strata`]: crate::sampler::PixelSampler::strata

#[cfg(test)]
mod filter_tests;
pub mod filters;
pub mod glass;
pub mod paraxial;
pub mod pupil;
#[cfg(test)]
mod tests;
pub mod traced;
#[cfg(test)]
pub(crate) mod traced_tests;

use crate::color::Rgb;
use crate::fmath;
use crate::light::CameraLight;
use crate::math::{Ray, Vec3};
use crate::sampler::{
    PixelSampler, DIM_LENS, DIM_LENS_BAND, DIM_LENS_FILTER, DIM_LENS_FILTER_LIGHT,
};
use crate::scene::Camera;
use filters::{light_disc, Filter, FilterParams, Lobe, MAX_FILTERS};
use pupil::{Grid, Iris, Profile, Pupil};
use traced::{CameraOptics, Prescription, Traced, TracedLens};

/// `LENS.mask_kind` 0: no picture.
pub const MASK_NONE: u32 = 0;
/// `LENS.mask_kind` 1: the picture is the aperture: it replaces the iris.
pub const MASK_APERTURE: u32 = 1;
/// `LENS.mask_kind` 2: the picture is a transmission texture multiplied with the iris.
pub const MASK_TEXTURE: u32 = 2;
/// Largest side of a mask picture.
pub const MAX_MASK_SIZE: u32 = 1024;
/// Most blades of an iris.
pub const MAX_BLADES: u32 = 18;
/// Largest anamorphic squeeze.
pub const MAX_SQUEEZE: f32 = 4.0;
/// Largest tilt, degrees.
pub const MAX_TILT_DEG: f32 = 45.0;
/// Largest central obstruction, as a fraction of the aperture.
pub const MAX_OBSTRUCTION: f32 = 0.95;

/// Chromatic aberration: radial scale of the pupil per band (R, G, B) at `ca_amount` 1. The mean
/// is zero, so the average disc keeps its size: a green rim and a magenta core.
pub const CA_SCALE: [f32; 3] = [-0.06, 0.12, -0.06];
/// Chromatic aberration: shift of the pupil per band along the image's radial direction, in pupil
/// radii at `ca_amount` 1 and the corner of the frame.
pub const CA_SHIFT: [f32; 3] = [0.05, 0.0, -0.05];
/// Swirl at 1 and the corner of the frame: how much the pupil shrinks along the radius...
pub const SWIRL_COMPRESS: f32 = 0.35;
/// ... grows along the tangent...
pub const SWIRL_STRETCH: f32 = 0.25;
/// ... and turns, radians.
pub const SWIRL_TURN: f32 = 0.6;

/// The fields of a `LENS` section, in file order (see [`crate::scene::rsb`]).
#[derive(Clone, Debug, PartialEq)]
pub struct LensParams {
    /// Iris blades: 0 a circle, otherwise 3 to 18.
    pub blades: u32,
    /// 0 straight blades, 1 the inscribed circle.
    pub roundness: f32,
    /// Turn of the iris (and of an aperture mask), degrees counter-clockwise.
    pub rotation_deg: f32,
    /// Radial profile of the pupil (`pupil::PROFILE_*`); unknown values are uniform.
    pub profile: u32,
    /// Strength of the profile, 0 to 1.
    pub profile_param: f32,
    /// Central obstruction as a fraction of the aperture, 0 to 0.95.
    pub obstruction: f32,
    /// Cat's eye, 0 to 1: the offset of the clipping disc, in pupil radii, at the frame's corner.
    pub cats_eye: f32,
    /// Anamorphic squeeze, 1 to 4: the pupil is this many times taller than wide.
    pub squeeze: f32,
    /// Lens shift, millimetres on the sensor (right, up).
    pub shift_x_mm: f32,
    /// See `shift_x_mm`.
    pub shift_y_mm: f32,
    /// Tilt of the lens, degrees (−45 to 45).
    pub tilt_deg: f32,
    /// Direction of the tilt axis in the sensor plane, degrees from the camera's right.
    pub tilt_axis_deg: f32,
    /// Artistic chromatic aberration, 0 to 1.
    pub ca_amount: f32,
    /// Artistic swirl, 0 to 1.
    pub swirl: f32,
    /// Image height, millimetres on the sensor, where `h` is 1 (0: half the image's diagonal).
    pub field_mm: f32,
    /// [`MASK_NONE`], [`MASK_APERTURE`] or [`MASK_TEXTURE`].
    pub mask_kind: u32,
    /// Size of the picture (0 without one).
    pub mask_width: u32,
    /// See `mask_width`.
    pub mask_height: u32,
    /// The picture: 8-bit transmission (255 open), row-major, rows top to bottom, covering
    /// `[−1, 1]²` of the pupil with `y` up and the unit circle inscribed.
    pub mask: Vec<u8>,
    /// O3a: the effect filters in front of the lens, in order (`FILTER_NONE`: an empty slot).
    pub filters: [FilterParams; MAX_FILTERS],
    /// O2: the traced lens (the section's trailing prescription); `None` is the enhanced thin
    /// lens. With it the iris (blades, roundness, rotation, obstruction) sits at the stop, the
    /// squeeze desqueezes the image, and `ca_amount` and `swirl` are its artistic overrides; the
    /// thin-lens pupil, cat's eye and picture are not used. The shift moves the sensor (O2) and,
    /// since O4, the tilt turns the traced lens against the sensor ([`traced`]'s `tilt` module:
    /// the plane of sharp focus of the simple lens of the same tilt, through the real surfaces);
    /// a lens with cylinders refuses a tilt.
    pub prescription: Option<Prescription>,
    /// F1: the sensor of the output frame along its longer side, millimetres, when the camera's
    /// sensor covers more than the frame (a viewport's image, which shows the frame inset with
    /// what lies around it); 0 is the camera's own sensor. A traced lens derives what belongs to the
    /// frame's corner from it (the rims the source does not give, the height its artistic
    /// distortion and vignetting are measured against, where its squeeze is traced), so the
    /// viewport sees the lens of the render.
    pub frame_sensor_mm: f32,
}

impl Default for LensParams {
    fn default() -> LensParams {
        LensParams {
            blades: 0,
            roundness: 0.0,
            rotation_deg: 0.0,
            profile: pupil::PROFILE_UNIFORM,
            profile_param: 0.0,
            obstruction: 0.0,
            cats_eye: 0.0,
            squeeze: 1.0,
            shift_x_mm: 0.0,
            shift_y_mm: 0.0,
            tilt_deg: 0.0,
            tilt_axis_deg: 0.0,
            ca_amount: 0.0,
            swirl: 0.0,
            field_mm: 0.0,
            mask_kind: MASK_NONE,
            mask_width: 0,
            mask_height: 0,
            mask: Vec::new(),
            filters: [FilterParams::default(); MAX_FILTERS],
            prescription: None,
            frame_sensor_mm: 0.0,
        }
    }
}

/// What the effect filters did to one camera sample (O3a), for their connection to the lights.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct FilterPath {
    /// Where the ray leaves the lens.
    pub origin: Vec3,
    /// The camera's right and up: the axes of the deflections.
    pub right: Vec3,
    /// See `right`.
    pub up: Vec3,
    /// The ray's direction before each filter.
    pub dir_in: [Vec3; MAX_FILTERS],
    /// The sample's colour weight before each filter.
    pub weight_in: [Rgb; MAX_FILTERS],
    /// The last filter that scattered the sample, the lobe and the deflection.
    pub last: Option<(usize, Lobe, (f32, f32))>,
    /// The numbers of the filters (the band group's with chromatic aberration).
    numbers: PixelSampler,
}

/// A camera's optics: the parameters of its `LENS` section and what is precomputed from them.
#[derive(Clone, Debug, PartialEq)]
pub struct Lens {
    params: LensParams,
    pupil: Pupil,
    /// `(sin, cos)` of the tilt and of the direction of its axis.
    tilt: (f32, f32),
    tilt_axis: (f32, f32),
    /// The filters that scatter (empty slots and grade 0 left out), in order.
    filters: Vec<Filter>,
    /// Whether the filters connect the camera samples to the lights (always, but for measuring
    /// what the connections bring: [`Lens::with_connections`]).
    connect: bool,
    /// O2: the traced lens prepared for the camera ([`Lens::prepare`]); `None` until then, and
    /// always for the thin lens.
    traced: Option<TracedLens>,
}

fn unit(v: f32) -> bool {
    (0.0..=1.0).contains(&v)
}

impl Lens {
    /// Checks `params` and precomputes the pupil. The error says which field is wrong.
    pub fn new(params: LensParams) -> Result<Lens, &'static str> {
        let p = &params;
        if p.blades != 0 && !(3..=MAX_BLADES).contains(&p.blades) {
            return Err("blades must be 0 (a circle) or 3 to 18");
        }
        if !unit(p.roundness) || !unit(p.profile_param) || !unit(p.cats_eye) {
            return Err("roundness, profile_param and cats_eye must be between 0 and 1");
        }
        if !unit(p.ca_amount) || !unit(p.swirl) {
            return Err("ca_amount and swirl must be between 0 and 1");
        }
        if !(0.0..=MAX_OBSTRUCTION).contains(&p.obstruction) {
            return Err("obstruction must be between 0 and 0.95");
        }
        if !(1.0..=MAX_SQUEEZE).contains(&p.squeeze) {
            return Err("squeeze must be between 1 and 4");
        }
        if !(-MAX_TILT_DEG..=MAX_TILT_DEG).contains(&p.tilt_deg) {
            return Err("tilt_deg must be between -45 and 45");
        }
        if p.field_mm < 0.0 {
            return Err("field_mm must not be negative");
        }
        if !(p.frame_sensor_mm >= 0.0 && p.frame_sensor_mm.is_finite()) {
            return Err("frame_sensor_mm must be 0 or a positive size");
        }
        let iris = Iris::new(p.blades, p.roundness, p.rotation_deg);
        let profile = Profile::new(p.profile, p.profile_param, p.obstruction);
        let pupil = match p.mask_kind {
            MASK_NONE => {
                if p.mask_width != 0 || p.mask_height != 0 || !p.mask.is_empty() {
                    return Err("a lens without a mask has a mask size of 0");
                }
                Pupil::analytic(&iris, profile)
            }
            MASK_APERTURE | MASK_TEXTURE => {
                let (w, h) = (p.mask_width, p.mask_height);
                if w == 0 || h == 0 || w > MAX_MASK_SIZE || h > MAX_MASK_SIZE {
                    return Err("the mask must be 1 to 1024 pixels on each side");
                }
                if p.mask.len() != (w * h) as usize {
                    return Err("the mask holds the wrong number of pixels");
                }
                let aperture = p.mask_kind == MASK_APERTURE;
                let weights =
                    pupil::grid_weights(&p.mask, w as usize, h as usize, aperture, &iris, &profile);
                let rotation = if aperture { p.rotation_deg } else { 0.0 };
                Pupil::Grid(
                    Grid::new(w as usize, h as usize, &weights, rotation)
                        .ok_or("the mask lets no light through")?,
                )
            }
            _ => return Err("unknown mask_kind"),
        };
        let mut filters = Vec::new();
        for f in &p.filters {
            if let Some(f) = Filter::new(f)? {
                filters.push(f);
            }
        }
        Ok(Lens {
            filters,
            connect: true,
            traced: None,
            tilt: fmath::sin_cos(p.tilt_deg * fmath::DEG_TO_RAD),
            tilt_axis: fmath::sin_cos(p.tilt_axis_deg * fmath::DEG_TO_RAD),
            params,
            pupil,
        })
    }

    /// The parameters of the lens (what its `LENS` section holds).
    pub fn params(&self) -> &LensParams {
        &self.params
    }

    /// The pupil sampler.
    pub fn pupil(&self) -> &Pupil {
        &self.pupil
    }

    /// O2: prepares the traced lens for a camera's optics (scales, focuses, sizes the stop and
    /// precomputes the pupil bounds); nothing for a thin lens, nothing when it is already
    /// prepared for the same optics.
    pub fn prepare(&mut self, camera: CameraOptics) -> Result<(), &'static str> {
        let Some(p) = &self.params.prescription else {
            return Ok(());
        };
        if self.traced.as_ref().is_some_and(|t| t.key() == camera) {
            return Ok(());
        }
        self.traced = Some(TracedLens::new(p, &self.params, camera)?);
        Ok(())
    }

    /// Takes the prepared traced lens of `old` when it is the same lens prepared for `camera`
    /// (an update that only moved the camera keeps the precomputation).
    pub fn reuse(&mut self, old: &Lens, camera: CameraOptics) {
        if self.params == old.params && old.traced.as_ref().is_some_and(|t| t.key() == camera) {
            self.traced = old.traced.clone();
        }
    }

    /// O2: the traced lens, once prepared.
    pub fn traced(&self) -> Option<&TracedLens> {
        self.traced.as_ref()
    }

    /// The filters that scatter, in order (O3a).
    pub fn filters(&self) -> &[Filter] {
        &self.filters
    }

    /// The lens with or without the filters' connections to the lights: without them the filters
    /// are the pupil scattering alone (the same image on average, with more noise around small
    /// lights). For measuring what the connections bring; a scene file always has them.
    pub fn with_connections(mut self, on: bool) -> Lens {
        self.connect = on;
        self
    }

    /// Whether the filters connect the camera samples to the lights.
    pub fn connects(&self) -> bool {
        self.connect && !self.filters.is_empty()
    }

    fn tilted(&self) -> bool {
        self.params.tilt_deg != 0.0
    }

    /// The tilt's axis `a` and `b = forward × a`, from the camera basis.
    fn tilt_frame(&self, forward: Vec3, right: Vec3, up: Vec3) -> (Vec3, Vec3) {
        let (s, c) = self.tilt_axis;
        let a = right * c + up * s;
        (a, forward.cross(a))
    }

    /// The unit normal of the plane of sharp focus (`forward` without a tilt): the hinge rule.
    pub fn focus_normal(&self, camera: &Camera) -> Vec3 {
        let (forward, right, up) = camera.basis();
        if !self.tilted() {
            return forward;
        }
        let (_, b) = self.tilt_frame(forward, right, up);
        (forward * camera.focal_mm + b * (camera.focus_dist * self.tilt.0)).normalize()
    }

    /// F1: the focus distance that brings the world point `point` into sharp focus through this
    /// lens on `camera` ([`crate::focus`]). The thin lens: its depth along the view axis, or with
    /// a tilt the distance `u` whose hinge-rule plane passes through it, `u (f − sin α (p · b)) =
    /// f z`. A traced lens: [`Lens::traced_focus_distance`] (its paraxial focus, the depth, when
    /// that cannot be found). `None` for a point behind the lens or one the tilted plane never
    /// reaches (on the far side of the hinge's parallel through the lens).
    pub fn focus_distance_to(&self, camera: &Camera, point: Vec3) -> Option<f32> {
        let (forward, right, up) = camera.basis();
        let d = point - camera.position;
        let depth = d.dot(forward);
        if !(depth > 0.0 && depth.is_finite()) {
            return None;
        }
        if let Some(p) = &self.params.prescription {
            let exact = self.traced_focus_distance(p, camera, (forward, right, up), d, depth);
            return Some(exact.unwrap_or(depth));
        }
        if !self.tilted() {
            return Some(depth);
        }
        let (_, b) = self.tilt_frame(forward, right, up);
        let below = camera.focal_mm - self.tilt.0 * d.dot(b);
        let u = camera.focal_mm * depth / below;
        (below > 0.0 && u > 0.0 && u.is_finite()).then_some(u)
    }

    /// F1: a traced lens's focus distance for the point `d` from the camera position (`depth`
    /// along the axis): the one at which the best focus of the sensor position that images the
    /// point ([`TracedLens::film_position_through`], [`TracedLens::best_focus`]: where fine detail
    /// has its most contrast) lies at the point's depth. The lens is focused paraxially (its
    /// object plane `focus_dist` in front of the entrance pupil), and wide open its spherical
    /// aberration and its field curvature put the sharpest image of that plane some depths of
    /// field away from it; this is found by the secant method from the paraxial answer, the lens
    /// focused again for each try (at most six, the best kept), to a fifty-thousandth of the
    /// depth. `None` when the lens passes nothing there.
    fn traced_focus_distance(
        &self,
        p: &Prescription,
        camera: &Camera,
        basis: (Vec3, Vec3, Vec3),
        d: Vec3,
        depth: f32,
    ) -> Option<f32> {
        let (forward, right, up) = basis;
        // How far (along the axis) the best focus lies beyond the point with the lens focused at
        // `focus`.
        let error = |focus: f32| -> Option<f32> {
            let optics = CameraOptics {
                focal_mm: camera.focal_mm,
                fstop: camera.fstop,
                focus_dist: focus,
                sensor_mm: camera.sensor_mm,
            };
            let lens = TracedLens::new(p, &self.params, optics).ok()?;
            let q = Vec3::new(d.dot(right), d.dot(up), lens.pupil_z() - d.dot(forward));
            let guess = (camera.focal_mm * q.x / depth, camera.focal_mm * q.y / depth);
            let (x, y) = lens.film_position_through(q, guess)?;
            let (origin, dir, s) = lens.best_focus(x, y, self.params.swirl)?;
            Some((s - (q - origin).dot(dir)) * -dir.z)
        };
        let tol = 2.0e-5 * depth;
        let (mut f0, mut g0) = (depth, error(depth)?);
        if g0.abs() <= tol {
            return Some(f0);
        }
        // The secant, keeping the best try (the best focus moves in steps of its search as the
        // lens is focused again, so the error is not quite smooth; six tries at most).
        let mut best = (f0, g0);
        let mut f1 = depth - g0;
        for _ in 0..5 {
            if !(f1 > 0.0 && f1.is_finite()) {
                break;
            }
            let Some(g1) = error(f1) else {
                break;
            };
            if g1.abs() < best.1.abs() {
                best = (f1, g1);
            }
            if g1.abs() <= tol {
                break;
            }
            let slope = (g1 - g0) / (f1 - f0);
            let next = if slope.is_finite() && slope.abs() > 0.05 {
                f1 - g1 / slope
            } else {
                f1 - g1
            };
            (f0, g0, f1) = (f1, g1, next);
        }
        Some(best.0)
    }

    /// The unit normal of the lens plane (where the pupil lies): `forward` turned by the tilt.
    pub fn lens_normal(&self, camera: &Camera) -> Vec3 {
        let (forward, right, up) = camera.basis();
        if !self.tilted() {
            return forward;
        }
        let (_, b) = self.tilt_frame(forward, right, up);
        forward * self.tilt.1 + b * self.tilt.0
    }

    /// The thin-lens ray through the sensor point `(u, v)` and the point `p` of the unit pupil
    /// (after every pupil effect): the camera of `generate_ray` with the shift, the squeeze
    /// already applied to `p`, and the tilt.
    pub fn thin_ray(&self, camera: &Camera, aspect: f32, u: f32, v: f32, p: (f32, f32)) -> Ray {
        if let Some(traced) = &self.traced {
            if let Some(ray) = self.traced_ray(traced, camera, aspect, u, v, p) {
                return ray;
            }
        }
        let (forward, right, up) = camera.basis();
        let (x, y) = sensor_point(camera, aspect, u, v);
        let (x, y) = self.shifted(x, y);
        let dir = (forward * camera.focal_mm + right * x + up * y).normalize();
        let radius = camera.lens_radius();
        if radius == 0.0 {
            return Ray::new(camera.position, dir);
        }
        if !self.tilted() {
            let focus_point = camera.position + dir * (camera.focus_dist / dir.dot(forward));
            let origin = camera.position + (right * p.0 + up * p.1) * radius;
            return Ray::new(origin, (focus_point - origin).normalize());
        }
        let (a, b) = self.tilt_frame(forward, right, up);
        let (s, c) = self.tilt;
        // The pupil's axes turned with the lens plane (forward goes to forward cos α + b sin α).
        let turn = |w: Vec3| w * c + w.cross(a) * s + a * (a.dot(w) * (1.0 - c));
        let origin = camera.position + (turn(right) * p.0 + turn(up) * p.1) * radius;
        let normal = (forward * camera.focal_mm + b * (camera.focus_dist * s)).normalize();
        let along = dir.dot(normal);
        let t = camera.focus_dist * forward.dot(normal) / along;
        if along > 1.0e-6 && t > 0.0 && t < 1.0e12 {
            let focus_point = camera.position + dir * t;
            Ray::new(origin, (focus_point - origin).normalize())
        } else {
            // The chief ray never meets the focus plane in front of the lens: focus at infinity.
            Ray::new(origin, dir)
        }
    }

    /// A sensor position from the centre of the frame to one from the optical axis (the shift).
    fn shifted(&self, x: f32, y: f32) -> (f32, f32) {
        let p = &self.params;
        let x = if p.shift_x_mm != 0.0 {
            x + p.shift_x_mm
        } else {
            x
        };
        let y = if p.shift_y_mm != 0.0 {
            y + p.shift_y_mm
        } else {
            y
        };
        (x, y)
    }

    /// One camera sample through the sensor point `(u, v)`: the ray and the colour weight of what
    /// it brings back (white, black for a blocked sample, or one channel times three, and the
    /// tint of a filter that scattered it).
    pub fn sample(
        &self,
        camera: &Camera,
        aspect: f32,
        u: f32,
        v: f32,
        sampler: &PixelSampler,
    ) -> (Ray, Rgb) {
        let (ray, weight, _) = self.sample_filtered(camera, aspect, u, v, sampler);
        (ray, weight)
    }

    /// [`Lens::sample`] and, when the lens has filters, what they did to the sample
    /// ([`FilterPath`]: for their connection to the lights, multiple importance sampling against
    /// the scattering).
    pub fn sample_filtered(
        &self,
        camera: &Camera,
        aspect: f32,
        u: f32,
        v: f32,
        sampler: &PixelSampler,
    ) -> (Ray, Rgb, Option<FilterPath>) {
        let (ray, weight) = self.sample_lens(camera, aspect, u, v, sampler);
        self.filter_sample(camera, ray, weight, sampler)
    }

    /// O2: [`Lens::sample_filtered`] of several sensor points `(u, v)` with their samplers, into
    /// `out` (one per point): a traced lens traces them [`traced::LANES`] at a time (the same bits
    /// as one by one); any other lens samples them one by one.
    pub fn sample_filtered_batch(
        &self,
        camera: &Camera,
        aspect: f32,
        points: &[(f32, f32)],
        samplers: &[PixelSampler],
        out: &mut Vec<(Ray, Rgb, Option<FilterPath>)>,
    ) {
        out.clear();
        let n = points.len().min(samplers.len());
        let Some(traced) = &self.traced else {
            for k in 0..n {
                let (u, v) = points[k];
                out.push(self.sample_filtered(camera, aspect, u, v, &samplers[k]));
            }
            return;
        };
        let basis = camera.basis();
        let mut start = 0;
        while start < n {
            let end = (start + traced::LANES).min(n);
            let mut lanes = [traced::BatchSample::default(); traced::LANES];
            for k in start..end {
                let (u, v) = points[k];
                let (x, y) = self.traced_film(camera, aspect, u, v);
                let (band, group) = samplers[k].strata(DIM_LENS_BAND, 3);
                lanes[k - start] = traced::BatchSample {
                    x,
                    y,
                    u: group.get2(DIM_LENS),
                    band: band as usize,
                };
            }
            let traced_out = traced.sample_batch(&lanes[..end - start], self.params.swirl);
            for k in start..end {
                let (u, v) = points[k];
                let lane = &lanes[k - start];
                let (ray, weight) = self.traced_result(
                    traced,
                    camera,
                    aspect,
                    u,
                    v,
                    (lane.x, lane.y),
                    lane.band,
                    traced_out[k - start],
                    basis,
                );
                out.push(self.filter_sample_in(camera, basis, ray, weight, &samplers[k]));
            }
            start = end;
        }
    }

    /// The effect filters after the lens: what [`Lens::sample_filtered`] does to the ray and the
    /// weight of the lens's sample.
    fn filter_sample(
        &self,
        camera: &Camera,
        ray: Ray,
        weight: Rgb,
        sampler: &PixelSampler,
    ) -> (Ray, Rgb, Option<FilterPath>) {
        if self.filters.is_empty() {
            return (ray, weight, None);
        }
        self.filter_sample_in(camera, camera.basis(), ray, weight, sampler)
    }

    /// [`Lens::filter_sample`] with the camera's basis already at hand.
    #[inline(always)]
    fn filter_sample_in(
        &self,
        camera: &Camera,
        basis: (Vec3, Vec3, Vec3),
        ray: Ray,
        weight: Rgb,
        sampler: &PixelSampler,
    ) -> (Ray, Rgb, Option<FilterPath>) {
        if self.filters.is_empty() {
            return (ray, weight, None);
        }
        // The three bands of a group share their filters' numbers too (one scattering, three
        // colours), as they share the pupil.
        let banded =
            self.traced.is_some() || (self.params.ca_amount > 0.0 && camera.lens_radius() > 0.0);
        let numbers = if banded {
            sampler.strata(DIM_LENS_BAND, 3).1
        } else {
            *sampler
        };
        let (_, right, up) = basis;
        let mut path = FilterPath {
            origin: ray.origin,
            right,
            up,
            dir_in: [ray.dir; MAX_FILTERS],
            weight_in: [weight; MAX_FILTERS],
            last: None,
            numbers,
        };
        let mut dir = ray.dir;
        let mut weight = weight;
        for (i, f) in self.filters.iter().enumerate() {
            path.dir_in[i] = dir;
            path.weight_in[i] = weight;
            let d = DIM_LENS_FILTER + 4 * i as u32;
            let (a, b) = numbers.get2(d);
            let (c, e) = numbers.get2(d + 2);
            if let Some(sc) = f.scatter([a, b, c, e]) {
                dir = (dir + right * sc.delta.0 + up * sc.delta.1).normalize();
                weight = weight * Rgb::new(sc.weight[0], sc.weight[1], sc.weight[2]);
                path.last = Some((i, sc.lobe, sc.delta));
            }
        }
        (Ray::new(ray.origin, dir), weight, Some(path))
    }

    /// The weight of camera light `light` (of `lights`, chosen for the connections with
    /// probability `1 / lights.len()`) crossed by the ray of a sample whose filters did `path`:
    /// against the connection of the last filter that scattered it (1 when none did).
    pub fn crossed_weight(&self, path: &FilterPath, lights: &[CameraLight], light: usize) -> f32 {
        let (Some((j, lobe, delta)), Some(l)) = (path.last, lights.get(light)) else {
            return 1.0;
        };
        let Some(f) = self.filters.get(j) else {
            return 1.0;
        };
        match light_disc(
            path.origin,
            path.dir_in[j],
            path.right,
            path.up,
            l.centre,
            l.radius,
        ) {
            Some(disc) => f.mis_weight(lobe, delta, &disc, 1.0 / lights.len() as f32),
            None => 1.0,
        }
    }

    /// The connection of filter `i` of a sample that did `path` to one of `lights` (chosen by the
    /// sample's own numbers, each with probability `1 / lights.len()`): the ray to it, the light,
    /// and the weight its radiance takes (the colour before the filter, `s` and the filter's colour
    /// there, the chance that no later filter scatters, and the multiple importance sampling
    /// weight). `None` when the filter cannot reach the chosen light.
    pub fn connection(
        &self,
        path: &FilterPath,
        lights: &[CameraLight],
        i: usize,
    ) -> Option<(Ray, usize, Rgb)> {
        let f = self.filters.get(i)?;
        if lights.is_empty() {
            return None;
        }
        let d = DIM_LENS_FILTER_LIGHT + 6 * i as u32;
        let (pick, a) = path.numbers.get2(d);
        let (b, c) = path.numbers.get2(d + 2);
        let e = path.numbers.get1(d + 4);
        let n = lights.len();
        let light = ((pick * n as f32) as usize).min(n - 1);
        let l = &lights[light];
        let disc = light_disc(
            path.origin,
            path.dir_in[i],
            path.right,
            path.up,
            l.centre,
            l.radius,
        )?;
        let filters::Connection {
            delta,
            weight: w,
            colour,
            ..
        } = f.connect(&disc, 1.0 / n as f32, [a, b, c, e])?;
        let dir = (path.dir_in[i] + path.right * delta.0 + path.up * delta.1).normalize();
        let later: f32 = self.filters[i + 1..].iter().map(|g| 1.0 - g.s()).product();
        let weight =
            path.weight_in[i] * Rgb::new(colour[0], colour[1], colour[2]) * (f.s() * later * w);
        Some((Ray::new(path.origin, dir), light, weight))
    }

    /// [`Lens::sample`] without the filters.
    fn sample_lens(
        &self,
        camera: &Camera,
        aspect: f32,
        u: f32,
        v: f32,
        sampler: &PixelSampler,
    ) -> (Ray, Rgb) {
        if let Some(traced) = &self.traced {
            return self.sample_traced(traced, camera, aspect, u, v, sampler);
        }
        if camera.lens_radius() == 0.0 {
            return (self.thin_ray(camera, aspect, u, v, (0.0, 0.0)), Rgb::WHITE);
        }
        let prm = &self.params;
        // With chromatic aberration the samples go in groups of three, one per band, which share
        // their point of the pupil (each band walks the Sobol points of the lens in order).
        let (band, lens_numbers) = if prm.ca_amount > 0.0 {
            let (band, group) = sampler.strata(DIM_LENS_BAND, 3);
            (band as usize, group.get2(DIM_LENS))
        } else {
            (0, sampler.get2(DIM_LENS))
        };
        let mut p = self.pupil.sample(lens_numbers);
        let mut weight = Rgb::WHITE;
        let field = prm.swirl > 0.0 || prm.cats_eye > 0.0 || prm.ca_amount > 0.0;
        if field {
            // The image height and the radial direction of the sensor point, from the axis.
            let (sx, sy) = sensor_point(camera, aspect, u, v);
            let (x, y) = self.shifted(sx, sy);
            let reference = if prm.field_mm > 0.0 {
                prm.field_mm
            } else {
                let (w, h) = sensor_size(camera, aspect);
                0.5 * (w * w + h * h).sqrt()
            };
            let r = (x * x + y * y).sqrt();
            let h = r / reference;
            let (rx, ry) = if r > 0.0 { (x / r, y / r) } else { (1.0, 0.0) };
            if prm.swirl > 0.0 {
                let k = prm.swirl * h;
                let radial = (p.0 * rx + p.1 * ry) * (1.0 - SWIRL_COMPRESS * k).max(0.05);
                let tangential = (p.1 * rx - p.0 * ry) * (1.0 + SWIRL_STRETCH * k);
                let (s, c) = fmath::sin_cos(SWIRL_TURN * k);
                let (q0, q1) = (radial * rx - tangential * ry, radial * ry + tangential * rx);
                p = (c * q0 - s * q1, s * q0 + c * q1);
            }
            if prm.cats_eye > 0.0 {
                // The second disc, displaced towards the axis.
                let d = prm.cats_eye * h;
                let (dx, dy) = (p.0 + d * rx, p.1 + d * ry);
                if dx * dx + dy * dy > 1.0 {
                    weight = Rgb::BLACK;
                }
            }
            if prm.ca_amount > 0.0 {
                let a = prm.ca_amount;
                let scale = 1.0 + a * CA_SCALE[band];
                let shift = a * CA_SHIFT[band] * h;
                p = (p.0 * scale + shift * rx, p.1 * scale + shift * ry);
                weight = weight * band_weight(band);
            }
        }
        if prm.squeeze != 1.0 {
            p.0 /= prm.squeeze;
        }
        (self.thin_ray(camera, aspect, u, v, p), weight)
    }
}

/// G11: the camera's prepared optics for the GPU's shader (`render/gpu/wgsl.ts`, the lens and the front glass), in `f32`
/// numbers: what [`Camera::generate_ray`] and [`Camera::sample_ray`] read, worked out once by the engine (the traced
/// lens's focusing, stop and pupil bounds; the thin lens's pupil; the filters' tables; the pane's drops), so that the card
/// only traces. Empty for a camera with none of it: an orthographic or panoramic one has no lens and no pane.
///
/// A header of 8: the version (1), the parts (1 a lens, 2 a traced one, 4 filters, 8 a pane), the position of each part
/// (the thin lens's numbers and pupil, the traced lens, the filters, the pane; 0 when absent) and, last, 1 when the lens's
/// samples go in bands. Then the parts, each as its `gpu_block` writes it.
pub fn gpu_camera_block(camera: &Camera, glass: Option<&glass::FrontGlass>) -> Vec<f32> {
    let lens = camera.lens.as_ref().filter(|_| camera.through_lens());
    let pane = glass.filter(|g| !g.is_clear() && !camera.panoramic());
    if lens.is_none() && pane.is_none() {
        return Vec::new();
    }
    let mut out = vec![0.0f32; 8];
    out[0] = 1.0;
    let mut bits = 0u32;
    if let Some(l) = lens {
        bits |= 1;
        out[2] = out.len() as f32;
        let p = &l.params;
        out.extend_from_slice(&[
            p.shift_x_mm,
            p.shift_y_mm,
            l.tilt.0,
            l.tilt.1,
            l.tilt_axis.0,
            l.tilt_axis.1,
            p.ca_amount,
            p.swirl,
            p.cats_eye,
            p.squeeze,
            p.field_mm,
            0.0,
        ]);
        match &l.traced {
            Some(t) => {
                bits |= 2;
                out[3] = out.len() as f32;
                t.gpu_block(&mut out);
            }
            None => l.pupil.gpu_block(&mut out),
        }
        if !l.filters.is_empty() {
            bits |= 4;
            out[4] = out.len() as f32;
            let at = out.len();
            out.push(l.filters.len() as f32);
            out.resize(out.len() + l.filters.len(), 0.0);
            for (i, f) in l.filters.iter().enumerate() {
                out[at + 1 + i] = out.len() as f32;
                f.gpu_block(&mut out);
            }
        }
        if l.traced.is_some() || (p.ca_amount > 0.0 && camera.lens_radius() > 0.0) {
            out[7] = 1.0;
        }
    }
    if let Some(g) = pane {
        bits |= 8;
        out[5] = out.len() as f32;
        g.gpu_block(&mut out);
    }
    out[1] = bits as f32;
    out
}

/// The colour weight of a band: its own channel, three times.
pub fn band_weight(band: usize) -> Rgb {
    match band {
        0 => Rgb::new(3.0, 0.0, 0.0),
        1 => Rgb::new(0.0, 3.0, 0.0),
        _ => Rgb::new(0.0, 0.0, 3.0),
    }
}

/// The sensor's width and height, millimetres (the sensor size is along the longer side).
pub fn sensor_size(camera: &Camera, aspect: f32) -> (f32, f32) {
    if aspect >= 1.0 {
        (camera.sensor_mm, camera.sensor_mm / aspect)
    } else {
        (camera.sensor_mm * aspect, camera.sensor_mm)
    }
}

/// The sensor position of the image point `(u, v)`, millimetres from the centre (x right, y up).
pub fn sensor_point(camera: &Camera, aspect: f32, u: f32, v: f32) -> (f32, f32) {
    let (w, h) = sensor_size(camera, aspect);
    ((u - 0.5) * w, (0.5 - v) * h)
}

impl Lens {
    /// The sensor position of `(u, v)` for the traced lens, from the optical axis (shift
    /// included), desqueezed (an anamorphic lens's image is squeezed horizontally on the sensor).
    fn traced_film(&self, camera: &Camera, aspect: f32, u: f32, v: f32) -> (f32, f32) {
        let (sx, sy) = sensor_point(camera, aspect, u, v);
        let (x, y) = self.shifted(sx, sy);
        // An anamorphic lens desqueezes by its squeeze as traced at its focus; a lens without
        // cylinders by nothing (the thin lens's squeeze does not apply to a traced lens).
        let squeeze = match &self.traced {
            Some(t) => t.squeeze().unwrap_or(1.0),
            None => self.params.squeeze,
        };
        (x / squeeze, y)
    }

    /// A lens-frame ray (`traced`'s axis is −forward; its x and y are the camera's right and up)
    /// in the world.
    fn traced_world(traced: &TracedLens, camera: &Camera, origin: Vec3, dir: Vec3) -> Ray {
        Self::traced_world_in(traced, camera, camera.basis(), origin, dir)
    }

    /// [`Lens::traced_world`] with the camera's basis already at hand (a batch computes it once).
    #[inline(always)]
    fn traced_world_in(
        traced: &TracedLens,
        camera: &Camera,
        basis: (Vec3, Vec3, Vec3),
        origin: Vec3,
        dir: Vec3,
    ) -> Ray {
        let (forward, right, up) = basis;
        let o = camera.position
            + right * origin.x
            + up * origin.y
            + forward * (traced.pupil_z() - origin.z);
        let d = (right * dir.x + up * dir.y - forward * dir.z).normalize();
        Ray::new(o, d)
    }

    /// The traced ray of the image point `(u, v)` through `p` of the unit pupil: `(0, 0)` is the
    /// chief ray (through the centre of the stop, band G), what the exact passes use; `None` when
    /// the lens blocks it.
    fn traced_ray(
        &self,
        traced: &TracedLens,
        camera: &Camera,
        aspect: f32,
        u: f32,
        v: f32,
        p: (f32, f32),
    ) -> Option<Ray> {
        let (x, y) = self.traced_film(camera, aspect, u, v);
        match traced.chief(x, y, p) {
            Traced::Out { origin, dir } => Some(Self::traced_world(traced, camera, origin, dir)),
            Traced::Blocked => None,
        }
    }

    /// One camera sample through the traced lens: a band per sample (decision 3), stratified per
    /// pixel with the pupil point shared by the three bands of a group; the point on the rear
    /// plane from the lens dimensions; the weight of its radiometry and transmittance on its
    /// channel. A sample the lens blocks still traces the chief ray (for the coverage of a
    /// transparent background) and weighs black.
    fn sample_traced(
        &self,
        traced: &TracedLens,
        camera: &Camera,
        aspect: f32,
        u: f32,
        v: f32,
        sampler: &PixelSampler,
    ) -> (Ray, Rgb) {
        let (x, y) = self.traced_film(camera, aspect, u, v);
        let (band, group) = sampler.strata(DIM_LENS_BAND, 3);
        let band = band as usize;
        let numbers = group.get2(DIM_LENS);
        let sample = traced.sample(x, y, numbers, band, self.params.swirl);
        self.traced_result(
            traced,
            camera,
            aspect,
            u,
            v,
            (x, y),
            band,
            sample,
            camera.basis(),
        )
    }

    /// The world ray and the colour weight of a traced sample of the sensor point `(u, v)`
    /// (`film`, desqueezed) in `band`: what [`Lens::sample_traced`] makes of
    /// [`TracedLens::sample`]'s answer (one by one or from a batch).
    #[allow(clippy::too_many_arguments)]
    #[inline(always)]
    fn traced_result(
        &self,
        traced: &TracedLens,
        camera: &Camera,
        aspect: f32,
        u: f32,
        v: f32,
        film: (f32, f32),
        band: usize,
        sample: (Traced, f32),
        basis: (Vec3, Vec3, Vec3),
    ) -> (Ray, Rgb) {
        let (x, y) = film;
        let (out, weight) = sample;
        match out {
            Traced::Out { origin, dir } => (
                Self::traced_world_in(traced, camera, basis, origin, dir),
                band_weight(band) * weight,
            ),
            Traced::Blocked => {
                let ray = match traced.chief(x, y, (0.0, 0.0)) {
                    Traced::Out { origin, dir } => {
                        Self::traced_world_in(traced, camera, basis, origin, dir)
                    }
                    Traced::Blocked => {
                        let (forward, right, up) = basis;
                        let (sx, sy) = sensor_point(camera, aspect, u, v);
                        Ray::new(
                            camera.position,
                            (forward * camera.focal_mm + right * sx + up * sy).normalize(),
                        )
                    }
                };
                (ray, Rgb::BLACK)
            }
        }
    }
}
