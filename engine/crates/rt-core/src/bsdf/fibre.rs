//! The fibre BSDF of hair, fur and grass (S8): the light a thin dielectric cylinder, a fibre, sends
//! back, split into the lobes Marschner et al. described: **R**, the reflection off the cuticle;
//! **TT**, the light that goes through the fibre (in and out once); **TRT**, the light that goes
//! in, bounces once off the back of the fibre's inside and comes out; and the **residual** of every
//! longer path, spread evenly around the fibre.
//!
//! Written from the public literature: S. Marschner, H. Jensen, M. Cammarano, S. Worley and
//! P. Hanrahan, "Light Scattering from Human Hair Fibers", ACM TOG 22(3), 2003 (the lobes, the
//! cuticle tilt, the Bravais index); E. d'Eon, G. Francois, M. Hill, J. Letteri and J.-M. Aubry,
//! "An Energy-Conserving Hair Reflectance Model", EGSR 2011 (the longitudinal term `M`, the
//! attenuation of each lobe so that a fibre that absorbs nothing gives back all the light, the
//! melanin absorption) and M. Chiang, B. Bitterli, C. Tappan and B. Burley, "A Practical and
//! Controllable Hair and Fur Model for Production Path Tracing", EGSR 2016 (the roughness
//! parameters `β_m` and `β_n` the variances and the logistic width come from, the colour to
//! absorption fit).
//!
//! **Frame.** The fibre's axis is the frame's `x`; the point's outward normal (towards the ray) is
//! `z`, and `y` completes it. A direction has a *longitudinal* angle `θ` (`sin θ = w.x`, from the
//! plane perpendicular to the axis) and an *azimuth* `φ = atan2(w.y, w.z)` around the axis. The
//! viewer's direction `wo` tells the offset `h = sin γo` across the fibre's width where the ray
//! met it (`wo.y` over the length of its part perpendicular to the axis): the geometry of the hit
//! gives it, so the model is evaluated for that `h` and not averaged over the width.
//!
//! **Lobes.** For `p = 0` (R), `1` (TT), `2` (TRT) the light leaves around the azimuth
//! `Φp = 2 p γt − γo + p π` (`sin γt = h / η'`, the fibre's refraction seen along the axis, with
//! Bravais' `η'`), by a logistic distribution of width `s` trimmed to one turn (`N`); `p = 3` is
//! everything else, spread evenly. Its weight `A_p` is the Fresnel reflectance `f` for `p = 0`, the
//! light that gets in, crosses the fibre (the transmittance `T`, Beer–Lambert with the absorption
//! `σa` over the path) and gets out for `p = 1`, `A_{p-1} f T` for `p = 2`, and for `p = 3` what
//! all the later bounces add up to, `A_2 f T / (1 − f T)`. Their sum is exactly 1 for a fibre that
//! absorbs nothing, and less as it absorbs. Along the axis each lobe has the normalised
//! longitudinal term of d'Eon et al. (`M`, a von Mises–Fisher distribution seen along the
//! axis), tilted by the cuticle's scales (`−2α`, `α`, `4α` for R, TT and TRT).
//!
//! **Cosine.** The model's own `f` is divided by `cos θi` (the sine of the angle to the axis is
//! what a fibre's lighting depends on, not the angle to the surface's normal): the integrator
//! multiplies by [`Fibre::cosine`] instead of by `wi.z`, and `∫ f cosθi dω` is then the sum of the
//! `A_p`. Reciprocal (`f(wo, wi)` averaged over `h`, equal to `f(wi, wo)`) while the tilt is 0; a
//! tilted fibre is not, as the real ones are not (the scales point away from the root).

use crate::color::Rgb;
use crate::fmath;
use crate::math::Vec3;

/// The sphere's `π` as `f32`.
const PI: f32 = std::f32::consts::PI;
/// Smallest `cos θ` of a direction the model scatters to or from (the ends of the fibre).
const MIN_COS: f32 = 1.0e-4;
/// Smallest roughnesses (the lobes would be spikes the sampler and the float range cannot tell
/// from a mirror).
const MIN_BETA: f32 = 0.05;

/// What a fibre is made of and how smooth it is: the numbers the scene file carries.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct FibreParams {
    /// The colour of the fibre (its absorption fitted to it), or, with `melanin`, the amounts of
    /// eumelanin and pheomelanin (and 0).
    pub color: [f32; 3],
    /// `color` is melanin (`[eumelanin, pheomelanin, 0]`) and not a colour.
    pub melanin: bool,
    /// Index of refraction of the fibre (1.55 for hair).
    pub eta: f32,
    /// Longitudinal roughness `β_m`, in `[0.05, 1]`: the width of the highlights along the fibre.
    pub beta_m: f32,
    /// Azimuthal roughness `β_n`, in `[0.05, 1]`: how much the highlights spread around it.
    pub beta_n: f32,
    /// Tilt of the cuticle's scales, in degrees (2 for human hair; 0 for a fibre of no scales).
    pub tilt_deg: f32,
}

impl Default for FibreParams {
    fn default() -> FibreParams {
        FibreParams {
            color: [0.35, 0.22, 0.12],
            melanin: false,
            eta: 1.55,
            beta_m: 0.3,
            beta_n: 0.3,
            tilt_deg: 2.0,
        }
    }
}

impl FibreParams {
    /// The same parameters brought into their ranges (a non-finite number takes its default).
    pub fn clamped(&self) -> FibreParams {
        let d = FibreParams::default();
        let fix = |v: f32, lo: f32, hi: f32, dv: f32| {
            if v.is_finite() {
                v.clamp(lo, hi)
            } else {
                dv
            }
        };
        FibreParams {
            color: [0, 1, 2].map(|i| fix(self.color[i], 0.0, 1.0e3, d.color[i])),
            melanin: self.melanin,
            eta: fix(self.eta, 1.05, 3.0, d.eta),
            beta_m: fix(self.beta_m, MIN_BETA, 1.0, d.beta_m),
            beta_n: fix(self.beta_n, MIN_BETA, 1.0, d.beta_n),
            tilt_deg: fix(self.tilt_deg, 0.0, 10.0, d.tilt_deg),
        }
    }
}

/// A direction sampled from a [`Fibre`].
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct FibreSample {
    /// The incident direction, in the fibre's frame.
    pub wi: Vec3,
    /// `f cosθi / pdf`.
    pub weight: Rgb,
    /// The density of the sampling at `wi`, per steradian.
    pub pdf: f32,
}

/// The fibre scattering function of one fibre: [`FibreParams`] turned into what the lobes use.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Fibre {
    /// Absorption per unit of the fibre's radius, per channel.
    sigma_a: Rgb,
    eta: f32,
    /// The longitudinal variances of the four lobes.
    v: [f32; 4],
    /// The logistic width of the azimuthal term.
    s: f32,
    /// Sine and cosine of the three tilts (R: −2α, TT: α, TRT: 4α).
    tilt: [(f32, f32); 3],
}

/// What depends on `wo` only: the lobes' weights and centres.
#[derive(Clone, Copy, Debug)]
struct Lobes {
    /// `A_p`.
    a: [Rgb; 4],
    /// The azimuth each lobe is centred on.
    centre: [f32; 4],
    /// Sine and cosine of the longitudinal angle of `wo` as each lobe sees it (tilted).
    sin_o: [f32; 4],
    cos_o: [f32; 4],
    /// The probability of choosing each lobe when sampling.
    pick: [f32; 4],
}

/// `ln I0(x)` for `x >= 0`, `I0` the modified Bessel function of the first kind: the polynomial
/// fits of M. Abramowitz and I. Stegun, *Handbook of Mathematical Functions*, 9.8.1 and 9.8.2
/// (relative error below 2e-7), the second one on `e^{-x} √x I0(x)` so that it cannot overflow.
fn log_i0(x: f32) -> f32 {
    let t = x * (1.0 / 3.75);
    if x < 3.75 {
        let t2 = t * t;
        let p = 1.0
            + t2 * (3.515_622_9
                + t2 * (3.089_942_4
                    + t2 * (1.206_749_2
                        + t2 * (0.265_973_2 + t2 * (0.036_076_8 + t2 * 0.004_581_3)))));
        return fmath::ln(p);
    }
    let u = 1.0 / t;
    let q = 0.398_942_3
        + u * (0.013_285_92
            + u * (0.002_253_19
                + u * (-0.001_575_65
                    + u * (0.009_162_81
                        + u * (-0.020_577_06
                            + u * (0.026_355_37 + u * (-0.016_476_33 + u * 0.003_923_77)))))));
    fmath::ln(q) + x - 0.5 * fmath::ln(x)
}

/// The longitudinal term `M(v, sin θi, sin θo)`: normalised so that `∫ M d(sin θi) = 1`.
fn longitudinal(v: f32, sin_i: f32, cos_i: f32, sin_o: f32, cos_o: f32) -> f32 {
    let a = cos_i * cos_o / v;
    let b = sin_i * sin_o / v;
    let log = log_i0(a) - b - 1.0 / v + fmath::ln(0.5 / v) + std::f32::consts::LN_2;
    // `csch(1/v) / (2v) = e^{-1/v} / (v (1 - e^{-2/v}))`: the denominator only matters for a wide
    // lobe.
    let wide = 1.0 - fmath::exp(-2.0 / v);
    fmath::exp(log) / wide
}

/// The azimuthal term: a logistic distribution of width `s` over one turn, centred on 0, at `x`
/// (in `[-π, π]`), normalised to integrate to 1 there.
fn logistic(x: f32, s: f32) -> f32 {
    let e = fmath::exp(-x.abs() / s);
    let norm = 1.0 / (1.0 + fmath::exp(-PI / s)) - 1.0 / (1.0 + fmath::exp(PI / s));
    e / (s * (1.0 + e) * (1.0 + e) * norm)
}

/// An angle brought into `[-π, π]`.
fn wrap(mut x: f32) -> f32 {
    while x > PI {
        x -= 2.0 * PI;
    }
    while x < -PI {
        x += 2.0 * PI;
    }
    x
}

impl Fibre {
    /// The fibre of `params` (brought into their ranges).
    pub fn new(params: &FibreParams) -> Fibre {
        let p = params.clamped();
        let b = p.beta_m;
        let b20 = fmath::powf(b, 20.0);
        let v0 = {
            let r = 0.726 * b + 0.812 * b * b + 3.7 * b20;
            r * r
        };
        let n = p.beta_n;
        let s = (PI / 8.0).sqrt() * (0.265 * n + 1.194 * n * n + 5.372 * fmath::powf(n, 22.0));
        let sigma_a = if p.melanin {
            // Eumelanin and pheomelanin, d'Eon et al. 2011 (per unit radius).
            let (e, f) = (p.color[0], p.color[1]);
            Rgb::new(
                e * 0.419 + f * 0.187,
                e * 0.697 + f * 0.4,
                e * 1.37 + f * 1.05,
            )
        } else {
            // The absorption whose fibre, seen along its width, is the colour (Chiang et al. 2016).
            let d = 5.969 - 0.215 * n + 2.532 * n * n - 10.73 * n * n * n
                + 5.574 * n * n * n * n
                + 0.245 * fmath::powf(n, 5.0);
            let f = |c: f32| {
                let l = fmath::ln(c.clamp(1.0e-3, 1.0)) / d;
                l * l
            };
            Rgb::new(f(p.color[0]), f(p.color[1]), f(p.color[2]))
        };
        let a = p.tilt_deg * fmath::DEG_TO_RAD;
        let tilt = [-2.0 * a, a, 4.0 * a].map(fmath::sin_cos);
        Fibre {
            sigma_a,
            eta: p.eta,
            v: [v0, 0.25 * v0, 4.0 * v0, 4.0 * v0],
            s,
            tilt,
        }
    }

    /// The absorption per unit of the fibre's radius, per channel.
    pub fn sigma_a(&self) -> Rgb {
        self.sigma_a
    }

    /// `cos θ` of the direction `w` (in the fibre's frame): what a fibre's light is weighed by.
    #[inline]
    pub fn cosine(w: Vec3) -> f32 {
        (1.0 - w.x * w.x).max(0.0).sqrt()
    }

    /// The weights and centres of the lobes for `wo`; `None` for `wo` along the axis (no side to
    /// speak of).
    fn lobes(&self, wo: Vec3) -> Option<Lobes> {
        let sin_o = wo.x.clamp(-1.0, 1.0);
        let cos_o = (1.0 - sin_o * sin_o).sqrt();
        if cos_o < MIN_COS {
            return None;
        }
        let perp = (wo.y * wo.y + wo.z * wo.z).sqrt();
        let h = (wo.y / perp).clamp(-1.0, 1.0);
        let cos_gamma_o = (1.0 - h * h).sqrt();
        let gamma_o = fmath::asin(h);
        // Bravais' index, the fibre's refraction seen along its axis.
        let eta2 = (self.eta * self.eta - sin_o * sin_o).max(1.0e-6).sqrt() / cos_o;
        let sin_gamma_t = (h / eta2).clamp(-1.0, 1.0);
        let cos_gamma_t = (1.0 - sin_gamma_t * sin_gamma_t).sqrt();
        let gamma_t = fmath::asin(sin_gamma_t);
        let sin_t = sin_o / self.eta;
        let cos_t = (1.0 - sin_t * sin_t).sqrt();
        let through = |c: f32| fmath::exp(-c * 2.0 * cos_gamma_t / cos_t);
        let t = Rgb::new(
            through(self.sigma_a.r),
            through(self.sigma_a.g),
            through(self.sigma_a.b),
        );
        let f = crate::bsdf::fresnel_dielectric(cos_o * cos_gamma_o, self.eta);
        let a0 = Rgb::splat(f);
        let a1 = t * ((1.0 - f) * (1.0 - f));
        let a2 = a1 * t * f;
        let ft = t * f;
        let a3 = Rgb::new(
            a2.r * ft.r / (1.0 - ft.r).max(1.0e-6),
            a2.g * ft.g / (1.0 - ft.g).max(1.0e-6),
            a2.b * ft.b / (1.0 - ft.b).max(1.0e-6),
        );
        let a = [a0, a1, a2, a3];
        let mut centre = [0.0f32; 4];
        for (p, c) in centre.iter_mut().enumerate().take(3) {
            *c = wrap(2.0 * p as f32 * gamma_t - gamma_o + p as f32 * PI);
        }
        // The scales' tilt turns the longitudinal angle of `wo` for each lobe.
        let mut so = [sin_o; 4];
        let mut co = [cos_o; 4];
        for p in 0..3 {
            let (st, ct) = self.tilt[p];
            so[p] = sin_o * ct + cos_o * st;
            co[p] = (cos_o * ct - sin_o * st).abs();
        }
        let weight = |c: Rgb| (c.r + c.g + c.b) * (1.0 / 3.0);
        let total: f32 = a.iter().map(|&c| weight(c)).sum();
        let mut pick = [0.0f32; 4];
        if total > 0.0 {
            for (q, &c) in pick.iter_mut().zip(&a) {
                *q = weight(c) / total;
            }
        } else {
            pick = [0.25; 4];
        }
        Some(Lobes {
            a,
            centre,
            sin_o: so,
            cos_o: co,
            pick,
        })
    }

    /// The azimuthal term of lobe `p` at the azimuth `phi` of the incident direction.
    fn azimuthal(&self, l: &Lobes, p: usize, phi: f32) -> f32 {
        if p == 3 {
            return 0.5 / PI;
        }
        logistic(wrap(phi - l.centre[p]), self.s)
    }

    /// `Σ_p M_p N_p` weighted by `weights` over the lobes, for the incident direction `wi`.
    fn mix(&self, l: &Lobes, wi: Vec3, weights: &[Rgb; 4]) -> Rgb {
        let sin_i = wi.x.clamp(-1.0, 1.0);
        let cos_i = (1.0 - sin_i * sin_i).sqrt();
        let phi = fmath::atan2(wi.y, wi.z);
        let mut sum = Rgb::BLACK;
        for (p, &weight) in weights.iter().enumerate() {
            let m = longitudinal(self.v[p], sin_i, cos_i, l.sin_o[p], l.cos_o[p]);
            sum += weight * (m * self.azimuthal(l, p, phi));
        }
        sum
    }

    /// `f(wo, wi)` without the cosine: multiply by [`Fibre::cosine`] of `wi`.
    pub fn eval(&self, wo: Vec3, wi: Vec3) -> Rgb {
        let cos_i = Fibre::cosine(wi);
        if cos_i < MIN_COS {
            return Rgb::BLACK;
        }
        let Some(l) = self.lobes(wo) else {
            return Rgb::BLACK;
        };
        self.mix(&l, wi, &l.a) * (1.0 / cos_i)
    }

    /// The density, per steradian, with which [`Fibre::sample`] returns `wi` for `wo`.
    pub fn pdf(&self, wo: Vec3, wi: Vec3) -> f32 {
        if Fibre::cosine(wi) < MIN_COS {
            return 0.0;
        }
        let Some(l) = self.lobes(wo) else {
            return 0.0;
        };
        let w = l.pick.map(Rgb::splat);
        self.mix(&l, wi, &w).r
    }

    /// Samples an incident direction for `wo`: `u` picks the lobe and then its longitudinal and
    /// azimuthal angles (`u.0` the lobe and the azimuth's first variable, see the code).
    pub fn sample(&self, wo: Vec3, u: [f32; 4]) -> Option<FibreSample> {
        let l = self.lobes(wo)?;
        // The lobe.
        let mut p = 3;
        let mut acc = 0.0;
        for (q, &w) in l.pick.iter().enumerate() {
            acc += w;
            if u[0] < acc {
                p = q;
                break;
            }
        }
        if l.pick[p] <= 0.0 {
            return None;
        }
        // The longitudinal angle: `M` is a von Mises–Fisher distribution; its cosine to the axis
        // has a closed-form inverse.
        let v = self.v[p];
        let u0 = u[1].clamp(1.0e-6, 1.0 - 1.0e-6);
        let t = (1.0 + v * fmath::ln(u0 + (1.0 - u0) * fmath::exp(-2.0 / v))).clamp(-1.0, 1.0);
        let st = (1.0 - t * t).max(0.0).sqrt();
        let (_, cos_psi) = fmath::sin_cos(2.0 * PI * u[2]);
        let sin_i = (-t * l.sin_o[p] + st * cos_psi * l.cos_o[p]).clamp(-1.0, 1.0);
        let cos_i = (1.0 - sin_i * sin_i).sqrt();
        // The azimuth: a trimmed logistic around the lobe's centre, or any.
        let phi = if p == 3 {
            wrap(2.0 * PI * u[3] - PI)
        } else {
            let s = self.s;
            let lo = 1.0 / (1.0 + fmath::exp(PI / s));
            let hi = 1.0 / (1.0 + fmath::exp(-PI / s));
            let c = (lo + u[3] * (hi - lo)).clamp(1.0e-7, 1.0 - 1.0e-7);
            let x = (-s * fmath::ln(1.0 / c - 1.0)).clamp(-PI, PI);
            wrap(l.centre[p] + x)
        };
        let (sp, cp) = fmath::sin_cos(phi);
        let wi = Vec3::new(sin_i, cos_i * sp, cos_i * cp);
        let pdf = self.pdf(wo, wi);
        if !(pdf > 0.0 && pdf.is_finite()) {
            return None;
        }
        let weight = self.mix(&l, wi, &l.a) * (1.0 / pdf);
        Some(FibreSample { wi, weight, pdf })
    }

    /// The share of the light a fibre keeps for `wo`: `Σ_p A_p`, what `∫ f cosθi dω` is.
    pub fn albedo(&self, wo: Vec3) -> Rgb {
        match self.lobes(wo) {
            Some(l) => l.a[0] + l.a[1] + l.a[2] + l.a[3],
            None => Rgb::BLACK,
        }
    }
}

#[cfg(test)]
mod tests;
