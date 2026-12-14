//! The woven material (M5a): cloth thread by thread, after the model of Irawan and Marschner,
//! "Specular Reflection from Woven Cloth" (ACM TOG 31(1), 2012), reduced to what the engine's
//! principled BSDF can carry.
//!
//! The paper's picture of a fabric is the one used here: a *weave diagram* says, at every
//! crossing of a warp thread and a weft thread, which of the two shows; each thread is a yarn
//! whose centre line rises where it floats over and sinks where it goes under, and whose surface
//! is a bundle of fibres twisted about its axis. At a point the thread on top is the *visible
//! segment*; it gives
//!
//! * the **colour** (the warp's or the weft's, a little different thread by thread, the crowns of
//!   the yarns lighter and the gaps between them darker),
//! * the **orientation** of the highlight: a cylinder reflects into a band across its axis, so
//!   the roughness is wide across the thread and narrow along it ([`WovenSample::along_v`]), and
//!   the fibres' pitch (the twist) tilts that band about the normal, the warp's one way and the
//!   weft's the mirror way ([`Woven::across`]),
//! * the **relief**: the height of the yarn (round across, rising and falling along it with the
//!   weave, grooved by the twist), whose slope bends the shading normal, which is what moves the
//!   glint along a float as the paper's curved segments do,
//! * the **sheen** of the fibres: the soft glow of fibre ends at grazing angles, which grows where
//!   the yarn is frayed.
//!
//! What is not the paper's: its closed-form lobe for a tilted cylinder is replaced by the
//! engine's anisotropic microfacet lobe with the fibre roughness and the highlight width of
//! the recipe, plus a sheen lobe for the fibres ([`crate::bsdf`]); its per-pixel visibility of
//! several yarns under one pixel by the renderer's own supersampling.
//!
//! The weaves ([`Weave`]; the key of each is its number, which is stable): plain, twill 2/1, twill
//! 3/1, five-harness satin, basket (panama), herringbone, jersey knit and gabardine (a steep
//! twill). Warp threads run along `v`, weft threads along `u`; the warp is `pitch_warp_mm` apart
//! (across `u`) and the weft `pitch_weft_mm` (across `v`), as the threads per centimetre say.
//!
//! Only IEEE `+ − ×`, comparisons, `floor` and integer operations, in a fixed order.

use super::wood::smoothstep;
use crate::color::Rgb;
use crate::fmath;
use crate::math::Vec3;
use crate::pattern::noise::hash01;

/// A weave (`PATN.variant` of kind [`crate::pattern::PATTERN_WOVEN`]).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Weave {
    /// 0: plain (tabby): every other crossing.
    Plain,
    /// 1: twill 2/1: the warp over two weft threads, under one; a diagonal.
    Twill21,
    /// 2: twill 3/1 (warp-faced, denim's): over three, under one.
    Twill31,
    /// 3: five-harness satin, warp-faced: the weft shows at one crossing in five, never two
    /// side by side.
    Satin5,
    /// 4: basket (panama): a 2 x 2 plain weave, threads in pairs.
    Basket,
    /// 5: herringbone: a 2/2 twill whose diagonal turns round every six warp threads.
    Herringbone,
    /// 6: jersey knit: stitches `pitch_warp_mm` wide and `pitch_weft_mm` high.
    Knit,
    /// 7: gabardine: a steep (63 degrees) warp-faced twill, three crossings in five over.
    Gabardine,
}

/// Number of weaves.
pub const WEAVES: usize = 8;

impl Weave {
    /// Decodes the RSB value (unknown values are plain).
    pub fn from_u32(v: u32) -> Weave {
        match v {
            1 => Weave::Twill21,
            2 => Weave::Twill31,
            3 => Weave::Satin5,
            4 => Weave::Basket,
            5 => Weave::Herringbone,
            6 => Weave::Knit,
            7 => Weave::Gabardine,
            _ => Weave::Plain,
        }
    }

    /// The crossings after which the weave repeats along the warp's width and along the weft's:
    /// `(i, j)`.
    pub fn period(self) -> (i32, i32) {
        match self {
            Weave::Plain => (2, 2),
            Weave::Twill21 => (3, 3),
            Weave::Twill31 => (4, 4),
            Weave::Satin5 | Weave::Gabardine => (5, 5),
            Weave::Basket => (4, 4),
            Weave::Herringbone => (12, 4),
            Weave::Knit => (1, 1),
        }
    }

    /// The share of the surface the warp covers (the rest is weft), as the mean colour uses it:
    /// measured at the default thread width (the test pins it). Flat floats of the warp are the
    /// higher threads, so the shares lean to the warp more than the crossings' count says.
    pub fn warp_share(self) -> f32 {
        match self {
            Weave::Twill21 => 0.62,
            Weave::Twill31 => 0.685,
            Weave::Satin5 => 0.72,
            Weave::Gabardine => 0.56,
            _ => 0.5,
        }
    }

    /// True when the warp is over the weft at crossing `(i, j)` (the `i`th warp thread, the
    /// `j`th weft thread).
    pub fn warp_up(self, i: i32, j: i32) -> bool {
        match self {
            Weave::Twill21 => (i + j).rem_euclid(3) < 2,
            Weave::Twill31 => (i + j).rem_euclid(4) < 3,
            Weave::Satin5 => (j - 2 * i).rem_euclid(5) != 0,
            Weave::Basket => (i.div_euclid(2) + j.div_euclid(2)).rem_euclid(2) == 0,
            Weave::Herringbone => {
                let m = i.rem_euclid(12);
                let folded = if m < 6 { m } else { 11 - m };
                (folded + j).rem_euclid(4) < 2
            }
            Weave::Gabardine => (j + 2 * i).rem_euclid(5) < 3,
            _ => (i + j).rem_euclid(2) == 0,
        }
    }

    /// The mean of the threads' shading over the weave, which the colour is divided by so that
    /// its mean stays the threads' own (measured, the test pins it).
    fn mean_shade(self) -> f32 {
        match self {
            Weave::Plain => 0.904,
            Weave::Twill21 => 0.898,
            Weave::Herringbone => 0.908,
            Weave::Twill31 | Weave::Satin5 => 0.907,
            Weave::Gabardine => 0.898,
            Weave::Basket => 0.91,
            Weave::Knit => 0.881,
        }
    }
}

/// Ridges of a yarn's twist per pitch along a thread (a whole number: the weaves keep their
/// period).
const TWIST_PER_PITCH: f32 = 2.0;
/// How deep the twist's grooves are at full twist, as a share of the thread's height.
const TWIST_DEPTH: f32 = 0.12;
/// The fibres' pitch at full twist, degrees: how far the highlight's band turns off the thread's
/// across direction (a worsted yarn's fibres lean 10 to 30 degrees to its axis).
pub const TWIST_MAX_DEG: f32 = 30.0;
/// A knit's legs lean out from the wale's middle by 15 degrees: its sine and cosine.
const KNIT_LEAN: (f32, f32) = (0.258_819, 0.965_926);
/// A knit leg: its centre's distance from the wale's middle, its half-length and half-width, in
/// stitches.
const KNIT_LEG: (f32, f32, f32) = (0.19, 0.62, 0.24);
/// How far the weave's diagram lifts a thread at its crossings: a thread over a crossing stands
/// at 1, one under it at this share.
const SUNK: f32 = 0.35;

/// A woven recipe in physical units.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Woven {
    /// Warp colour.
    pub warp: Rgb,
    /// Weft colour.
    pub weft: Rgb,
    /// Distance between warp threads (across `u`), millimetres.
    pub pitch_warp_mm: f32,
    /// Distance between weft threads (across `v`), millimetres.
    pub pitch_weft_mm: f32,
    /// Relief, 0..1 (half a pitch at 1).
    pub relief: f32,
    /// The yarn's twist, 0 (smooth filaments) to 1: its grooves and the tilt of its fibres.
    pub twist: f32,
    /// A thread's width over the pitch, `0.4..=0.98`.
    pub width: f32,
    /// The fibres' roughness (perceptual, the geometric mean of the lobe's two), 0..1.
    pub fibre_roughness: f32,
    /// The anisotropy of the highlight: 0 isotropic (the width of the highlight along the thread
    /// as large as across it) up to 1 (a tenth).
    pub anisotropy: f32,
    /// The sheen of the fibres, 0..1.
    pub sheen: f32,
    /// How worn the fabric is, 0..1: threads that fray, fade and lose their relief.
    pub wear: f32,
    /// The weave.
    pub weave: Weave,
    /// The sine and cosine of the fibres' pitch at this twist.
    pub tilt: (f32, f32),
}

/// What the fabric is at a point.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct WovenSample {
    /// Albedo.
    pub color: Rgb,
    /// The fibres' roughness there (perceptual).
    pub roughness: f32,
    /// Height of the surface, millimetres.
    pub height: f32,
    /// 1 where the warp is on top, 0 for the weft.
    pub warp: f32,
    /// True where the thread on top runs along `v` (the warp; a knit's legs).
    pub along_v: bool,
    /// The sheen there, 0..1.
    pub sheen: f32,
}

/// The relief of a yarn's twist at `s` along a thread and `c` across it (pitches).
#[inline]
fn twist_ridges(s: f32, c: f32, depth: f32) -> f32 {
    let t = s * TWIST_PER_PITCH + c * (TWIST_PER_PITCH * 1.4);
    let tri = (2.0 * (t - t.floor()) - 1.0).abs();
    1.0 - depth * (1.0 - smoothstep(0.0, 1.0, tri))
}

/// Height of a round thread `w` wide at `c` from its axis (both in pitches): a half circle.
#[inline]
fn round(c: f32, w: f32) -> f32 {
    let t = 2.0 * c / w;
    if t.abs() >= 1.0 {
        0.0
    } else {
        (1.0 - t * t).sqrt()
    }
}

impl Woven {
    /// A recipe with the fibres' pitch worked out for its twist.
    pub fn with_tilt(mut self) -> Woven {
        let (s, c) = fmath::sin_cos(self.twist * TWIST_MAX_DEG * (fmath::PI / 180.0));
        self.tilt = (s, c);
        self
    }

    /// The colour the preview shows: the mean of the pattern.
    pub fn mean_color(&self) -> Rgb {
        let w = self.weave.warp_share();
        self.warp * w + self.weft * (1.0 - w)
    }

    /// The fabric at `(u, v)` of its plane, millimetres.
    pub fn sample(&self, u: f32, v: f32) -> WovenSample {
        let pu = self.pitch_warp_mm.max(1.0e-3);
        let pv = self.pitch_weft_mm.max(1.0e-3);
        let (x, y) = (u / pu, v / pv);
        let width = self.width.clamp(0.4, 0.98);
        let (i, j, z, warp) = if self.weave == Weave::Knit {
            let (i, j) = (x.floor() as i32, y.floor() as i32);
            let (fx, fy) = (x - x.floor(), y - y.floor());
            // Each stitch is a V of two plump legs, pointing down and leaning out, a little
            // longer than the stitch so that the rows overlap.
            let (sin, cos) = KNIT_LEAN;
            let (mut z, mut at) = (0.0f32, (i, j));
            for dj in -1..=1 {
                for di in -1..=1 {
                    let (lx, ly) = (fx - di as f32, fy - dj as f32);
                    for side in [-1.0f32, 1.0] {
                        let (dx, dy) = (lx - (0.5 + side * KNIT_LEG.0), ly - 0.5);
                        let along = (dx * side * sin + dy * cos) / KNIT_LEG.1;
                        let across = (dx * cos - dy * side * sin) / KNIT_LEG.2;
                        let e = along * along + across * across;
                        if e < 1.0 {
                            let h = (1.0 - e).sqrt();
                            if h > z {
                                (z, at) = (h, (i + di, j + dj));
                            }
                        }
                    }
                }
            }
            (at.0, at.1, z, hash01(at.0, at.1, 11))
        } else {
            let weave = self.weave;
            let state = |a: i32, b: i32| if weave.warp_up(a, b) { 1.0f32 } else { 0.0 };
            let (i, j) = (x.floor() as i32, y.floor() as i32);
            let (cx, cy) = (x - x.floor() - 0.5, y - y.floor() - 0.5);
            // Along its length a thread rises and falls between the crossings' states.
            let (ky, ty) = ((y - 0.5).floor() as i32, (y - 0.5) - (y - 0.5).floor());
            let lift_warp =
                state(i, ky) + (state(i, ky + 1) - state(i, ky)) * smoothstep(0.0, 1.0, ty);
            let (kx, tx) = ((x - 0.5).floor() as i32, (x - 0.5) - (x - 0.5).floor());
            let lift_weft = (1.0 - state(kx, j))
                + ((1.0 - state(kx + 1, j)) - (1.0 - state(kx, j))) * smoothstep(0.0, 1.0, tx);
            let depth = TWIST_DEPTH * self.twist;
            let zw =
                (SUNK + (1.0 - SUNK) * lift_warp) * round(cx, width) * twist_ridges(y, cx, depth);
            let zf =
                (SUNK + (1.0 - SUNK) * lift_weft) * round(cy, width) * twist_ridges(x, cy, depth);
            if zw >= zf {
                (i, j, zw, 1.0)
            } else {
                (i, j, zf, 0.0)
            }
        };
        // The thread's own variation: by column for the warp, by row for the weft.
        let (thread, salt) = if warp > 0.5 { (i, 1) } else { (j, 2) };
        let h = hash01(thread, salt, 40 + self.weave as u32);
        let base = self.warp * warp + self.weft * (1.0 - warp);
        // Gaps and the flanks of round threads are darker, the crowns lighter.
        let shade = (0.7 + 0.3 * z.clamp(0.0, 1.0) * (1.0 / 0.95)) / self.weave.mean_shade();
        let mut color = base * (shade * (0.94 + 0.12 * h));
        let mut roughness = self.fibre_roughness * (0.9 + 0.2 * hash01(thread, salt + 7, 43));
        let mut relief = 1.0f32;
        let mut sheen = self.sheen;
        // Wear: crossings whose fibres have frayed (a share of them, the wear's) turn paler and
        // rougher, flatter, and fuzzier.
        if self.wear > 0.0 {
            let mix = smoothstep(0.0, 0.15, self.wear - hash01(i, j, 17));
            if mix > 0.0 {
                // Faded: a quarter of the way to white.
                color = color + (Rgb::splat(1.0) + color * -1.0) * (0.25 * mix);
                roughness += 0.3 * mix;
                relief = 1.0 - 0.4 * mix;
                sheen = (sheen + 0.5 * mix).min(1.0);
            }
        }
        WovenSample {
            color: color.map(|c| c.clamp(0.0, 1.0)),
            roughness: roughness.clamp(0.0, 1.0),
            height: z * self.relief * relief * 0.5 * pu.min(pv),
            warp,
            along_v: warp > 0.5 || self.weave == Weave::Knit,
            sheen,
        }
    }

    /// The height at `(u, v)` (for the bump's finite differences).
    pub fn height(&self, u: f32, v: f32) -> f32 {
        self.sample(u, v).height
    }

    /// The direction the roughness is wide along, in the plane of axes `a` and `b` (unit
    /// vectors; the warp runs along `b`): across the thread on top, turned by the fibres' pitch.
    pub fn across(&self, s: &WovenSample, a: Vec3, b: Vec3) -> Vec3 {
        let (sin, cos) = self.tilt;
        // The weft's fibres lean the mirror way of the warp's.
        if s.along_v {
            a * cos + b * sin
        } else {
            b * cos + a * sin
        }
    }
}
