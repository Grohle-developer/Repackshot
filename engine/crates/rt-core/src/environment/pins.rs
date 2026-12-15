//! W1: pins, analytic light shapes painted on the environment.
//!
//! A pin is a soft disc or a rectangle (a strip is a thin one) of constant colour, at an azimuth
//! and an elevation of the environment's own frame (the frame of its image: the rotation of the
//! environment turns them too). The renderer adds them to whatever the environment is, a dome, a
//! flat colour, the sky or an HDRI, **where they are**: no map is baked, so a pin is as sharp as
//! its edge asks for, at any distance.
//!
//! **Shape.** A rectangle is `w x h` degrees seen from the subject, measured in the gnomonic plane
//! of its axis: a direction `d` with `c = d . n > 0` is at `x = d . t / c`, `y = d . b / c`, and
//! the rectangle is `|x| < tan(w/2)`, `|y| < tan(h/2)` (half-sizes capped at 89 degrees). A disc
//! is the cap of angular radius `r`. The *coverage* is 1 inside and falls to 0 at the edge over
//! `feather` of the shape's half-size by a smoothstep (`m` is the distance to the centre over the
//! half-size: for a rectangle the larger of the two, so the feather is the same fraction of each
//! side); `feather = 0` is a hard edge.
//!
//! **Power.** `stops` is the illuminance the pin gives to a card that faces it, relative to
//! `E_ref = pi` (a paper-white environment of radiance 1 gives `pi`): `E = pi * 2^stops`. The
//! radiance is `L = E / U * colour`, with `U = integral(coverage * cos) d omega` over the pin
//! (the same normalisation as the recipes of the library, `core/env-recipes.ts`, so that a pin
//! and a painted pin are the same light). `U` and the solid angle `integral(coverage) d omega`
//! are integrated here, deterministically: a disc in `theta` (2048 cells over the cap), a
//! rectangle in rings of equal `m` (512 rings of 256 points along the perimeter), where a hard
//! edge falls exactly on a ring and the smooth edge is integrated like the rest.
//!
//! **Sampling.** The directions of a pin are drawn uniformly over its support (the cap, or the
//! rectangle's plane area, whose density per steradian is `1 / (4AB c^3)`): a light of finite
//! size, sampled as one, so a small bright pin is found at every point and its radiance over
//! the density is bounded by the pin's peak times its solid angle. Pins are chosen in proportion
//! to their flux. `EnvLight` mixes this with the environment's own distribution (a mixture
//! density, `q` for the pins), so that multiple importance sampling sees one consistent pdf.

use crate::color::Rgb;
use crate::fmath;
use crate::math::Vec3;
use crate::scene::{EnvPin, PinShape};

/// Rings and points of the rectangle's integral, cells of the disc's.
const RINGS: usize = 512;
const PERIMETER: usize = 256;
const DISC_CELLS: usize = 2048;
/// Half-size of a rectangle's side at most, degrees; the radius of a disc at most and at least.
const MAX_HALF_DEG: f32 = 89.0;
const MAX_RADIUS_DEG: f32 = 90.0;
const MIN_RADIUS_DEG: f32 = 0.01;
/// The stops are limited to what the interface offers and then some.
const MAX_STOPS: f32 = 24.0;
/// `E_ref` of the library: the illuminance of a paper-white dome.
const E_REF: f32 = fmath::PI;

/// The smooth edge of a shape: coverage at normalised distance `m` (1 at the edge).
#[inline]
pub fn edge(m: f32, feather: f32) -> f32 {
    if feather <= 0.0 {
        return if m <= 1.0 { 1.0 } else { 0.0 };
    }
    let t = ((1.0 - m) / feather).clamp(0.0, 1.0);
    t * t * (3.0 - 2.0 * t)
}

#[derive(Clone, Debug, PartialEq)]
enum Geometry {
    /// A cap: the cosine of its angular radius, and the angular radius itself.
    Disc { cos_r: f32, radius: f32 },
    /// A rectangle: the half-sizes in the gnomonic plane.
    Rect { a: f32, b: f32 },
}

#[derive(Clone, Debug, PartialEq)]
struct Pin {
    /// The axis and the two tangents, in the frame of the world (the environment's rotation applied).
    n: Vec3,
    t: Vec3,
    b: Vec3,
    geometry: Geometry,
    feather: f32,
    /// Radiance where the coverage is 1 (strength applied).
    radiance: Rgb,
    /// `integral(coverage) d omega`, and the flux `integral(L) d omega` as luminance.
    solid: f32,
    flux: f32,
    /// The cumulative share of the flux of the pins up to and including this one.
    cumulative: f32,
}

/// The pins of an environment, prepared.
#[derive(Clone, Debug, PartialEq)]
pub struct Pins {
    pins: Vec<Pin>,
    flux: f32,
}

/// `(U, solid)` of a disc of radius `radius` (radians) with `feather`.
fn disc_integrals(radius: f32, feather: f32) -> (f32, f32) {
    let (mut unit, mut solid) = (0.0f64, 0.0f64);
    let d = f64::from(radius) / DISC_CELLS as f64;
    for i in 0..DISC_CELLS {
        let theta = (i as f64 + 0.5) * d;
        let cover = f64::from(edge((theta / f64::from(radius)) as f32, feather));
        // fmath, not `f64::sin`: the platform's libm may differ in the last bit.
        let (s, c) = fmath::sin_cos(theta as f32);
        let (s, c) = (f64::from(s), f64::from(c));
        unit += cover * c * s * d;
        solid += cover * s * d;
    }
    (
        (std::f64::consts::TAU * unit) as f32,
        (std::f64::consts::TAU * solid) as f32,
    )
}

/// `(U, solid)` of a rectangle of half-sizes `a`, `b` (the tangents) with `feather`: rings of
/// equal `m` (the area of the plane inside one is `4 m^2 a b`), each averaged along its perimeter.
fn rect_integrals(a: f32, b: f32, feather: f32) -> (f32, f32) {
    let (a, b) = (f64::from(a), f64::from(b));
    let (mut unit, mut solid) = (0.0f64, 0.0f64);
    let dm = 1.0 / RINGS as f64;
    for i in 0..RINGS {
        let m = (i as f64 + 0.5) * dm;
        let cover = f64::from(edge(m as f32, feather));
        if cover <= 0.0 {
            continue;
        }
        let (mut ring_unit, mut ring_solid) = (0.0f64, 0.0f64);
        for j in 0..PERIMETER {
            let t = (2.0 * (j as f64 + 0.5) / PERIMETER as f64 - 1.0) * m;
            // The two kinds of side, by symmetry.
            for (x, y) in [(m * a, t * b), (t * a, m * b)] {
                let rho2 = 1.0 + x * x + y * y;
                let rho = rho2.sqrt();
                ring_unit += 1.0 / (rho2 * rho2);
                ring_solid += 1.0 / (rho2 * rho);
            }
        }
        let w = 8.0 * a * b * m * dm / (2.0 * PERIMETER as f64);
        unit += cover * ring_unit * w;
        solid += cover * ring_solid * w;
    }
    (unit as f32, solid as f32)
}

impl Pin {
    fn new(p: &EnvPin, strength: f32, (sin_rot, cos_rot): (f32, f32)) -> Option<Pin> {
        let (sa, ca) = fmath::sin_cos(p.az_deg * fmath::DEG_TO_RAD);
        let (se, ce) = fmath::sin_cos(p.el_deg * fmath::DEG_TO_RAD);
        let turn = |v: Vec3| {
            Vec3::new(
                cos_rot * v.x - sin_rot * v.y,
                sin_rot * v.x + cos_rot * v.y,
                v.z,
            )
        };
        let n = Vec3::new(ce * sa, -ce * ca, se);
        let t = Vec3::new(ca, sa, 0.0);
        let b = n.cross(t);
        let feather = p.feather.max(0.0);
        let (geometry, unit, solid) = match p.shape {
            PinShape::Disc => {
                let radius = p.size[0].clamp(MIN_RADIUS_DEG, MAX_RADIUS_DEG) * fmath::DEG_TO_RAD;
                let (u, s) = disc_integrals(radius, feather);
                (
                    Geometry::Disc {
                        cos_r: fmath::cos(radius),
                        radius,
                    },
                    u,
                    s,
                )
            }
            PinShape::Rect => {
                let half = |w: f32| {
                    let deg = (0.5 * w).clamp(0.005, MAX_HALF_DEG);
                    let (s, c) = fmath::sin_cos(deg * fmath::DEG_TO_RAD);
                    s / c
                };
                let (a, b) = (half(p.size[0]), half(p.size[1]));
                let (u, s) = rect_integrals(a, b, feather);
                (Geometry::Rect { a, b }, u, s)
            }
        };
        if !(unit > 0.0 && solid > 0.0) {
            return None;
        }
        let l =
            E_REF * fmath::exp2(p.stops.clamp(-MAX_STOPS, MAX_STOPS)) / unit * strength.max(0.0);
        let radiance = Rgb::new(p.color.r.max(0.0), p.color.g.max(0.0), p.color.b.max(0.0)) * l;
        let flux = radiance.luminance() * solid;
        (flux > 0.0 && flux.is_finite()).then(|| Pin {
            n: turn(n),
            t: turn(t),
            b: turn(b),
            geometry,
            feather,
            radiance,
            solid,
            flux,
            cumulative: 0.0,
        })
    }

    /// Coverage at the unit direction `d`.
    #[inline]
    fn coverage(&self, d: Vec3) -> f32 {
        let c = d.dot(self.n);
        match self.geometry {
            Geometry::Disc { cos_r, radius } => {
                if c <= 0.0 || c <= cos_r {
                    return 0.0;
                }
                edge(fmath::acos(c.min(1.0)) / radius, self.feather)
            }
            Geometry::Rect { a, b } => {
                if c <= 1.0e-3 {
                    return 0.0;
                }
                let x = d.dot(self.t) / c;
                let y = d.dot(self.b) / c;
                let m = (x.abs() / a).max(y.abs() / b);
                if m >= 1.0 {
                    return 0.0;
                }
                edge(m, self.feather)
            }
        }
    }

    /// Density per steradian of [`Pin::sample`] at `d`.
    #[inline]
    fn pdf(&self, d: Vec3) -> f32 {
        let c = d.dot(self.n);
        match self.geometry {
            Geometry::Disc { cos_r, .. } => {
                if c > 0.0 && c > cos_r {
                    1.0 / (fmath::TAU * (1.0 - cos_r))
                } else {
                    0.0
                }
            }
            Geometry::Rect { a, b } => {
                if c <= 1.0e-3 {
                    return 0.0;
                }
                let x = d.dot(self.t) / c;
                let y = d.dot(self.b) / c;
                if x.abs() >= a || y.abs() >= b {
                    return 0.0;
                }
                1.0 / (4.0 * a * b * c * c * c)
            }
        }
    }

    fn sample(&self, u: (f32, f32)) -> Vec3 {
        match self.geometry {
            Geometry::Disc { cos_r, .. } => {
                let one_minus = u.0 * (1.0 - cos_r);
                let cos = 1.0 - one_minus;
                let sin = (one_minus * (2.0 - one_minus)).max(0.0).sqrt();
                let (sp, cp) = fmath::sin_cos(fmath::TAU * u.1);
                (self.t * (sin * cp) + self.b * (sin * sp) + self.n * cos).normalize()
            }
            Geometry::Rect { a, b } => {
                let x = a * (2.0 * u.0 - 1.0);
                let y = b * (2.0 * u.1 - 1.0);
                (self.n + self.t * x + self.b * y).normalize()
            }
        }
    }
}

impl Pins {
    /// Prepares `pins` for an environment of `strength`, turned by the rotation whose sine and
    /// cosine are given. `None` when there are no pins or none emits.
    pub fn new(pins: &[EnvPin], strength: f32, rotation: (f32, f32)) -> Option<Pins> {
        let mut list: Vec<Pin> = pins
            .iter()
            .filter_map(|p| Pin::new(p, strength, rotation))
            .collect();
        let flux: f32 = list.iter().map(|p| p.flux).sum();
        if list.is_empty() || !(flux > 0.0 && flux.is_finite()) {
            return None;
        }
        let mut acc = 0.0f32;
        for p in &mut list {
            acc += p.flux / flux;
            p.cumulative = acc;
        }
        if let Some(last) = list.last_mut() {
            last.cumulative = 1.0;
        }
        Some(Pins { pins: list, flux })
    }

    /// `integral(L) d omega` of every pin together, as luminance.
    pub fn flux(&self) -> f32 {
        self.flux
    }

    /// Number of pins that emit.
    pub fn len(&self) -> usize {
        self.pins.len()
    }

    /// Never true: [`Pins::new`] returns `None` for no pins.
    pub fn is_empty(&self) -> bool {
        self.pins.is_empty()
    }

    /// The radiance the pins add towards the unit direction `d`.
    #[inline]
    pub fn radiance(&self, d: Vec3) -> Rgb {
        let mut sum = Rgb::BLACK;
        for p in &self.pins {
            let c = p.coverage(d);
            if c > 0.0 {
                sum += p.radiance * c;
            }
        }
        sum
    }

    /// Density per steradian with which [`Pins::sample`] returns `d`.
    #[inline]
    pub fn pdf(&self, d: Vec3) -> f32 {
        let mut before = 0.0f32;
        let mut sum = 0.0f32;
        for p in &self.pins {
            let share = p.cumulative - before;
            before = p.cumulative;
            let pdf = p.pdf(d);
            if pdf > 0.0 {
                sum += share * pdf;
            }
        }
        sum
    }

    /// A direction of some pin, chosen by flux, and its density per steradian over all pins.
    pub fn sample(&self, u: (f32, f32)) -> Option<(Vec3, f32)> {
        let mut index = self.pins.len() - 1;
        let mut before = 0.0f32;
        let mut previous = 0.0f32;
        for (i, p) in self.pins.iter().enumerate() {
            if u.0 < p.cumulative {
                index = i;
                before = previous;
                break;
            }
            previous = p.cumulative;
            before = previous;
        }
        let p = &self.pins[index];
        let width = p.cumulative - before;
        let u0 = if width > 0.0 {
            ((u.0 - before) / width).clamp(0.0, 0.999_999_94)
        } else {
            0.5
        };
        let d = p.sample((u0, u.1));
        let pdf = self.pdf(d);
        (pdf > 0.0 && pdf.is_finite()).then_some((d, pdf))
    }

    /// `integral(coverage) d omega` of each pin, in the order of the pins that emit.
    pub fn solid_angles(&self) -> Vec<f32> {
        self.pins.iter().map(|p| p.solid).collect()
    }
}
