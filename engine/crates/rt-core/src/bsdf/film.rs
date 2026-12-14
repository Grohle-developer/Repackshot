//! M7: thin-film coatings. One or two transparent layers a few hundred nanometres thick over a
//! dielectric or a metal (a lens coating, an anti-reflective cover, the passivation over a
//! sensor): their reflectance is the Fresnel reflectance of the *stack*, which depends on the
//! angle and on the wavelength, and so is tinted where the plain Fresnel term is white.
//!
//! **The model.** The reflectance of a stack of homogeneous layers is the optical admittance
//! method of the characteristic matrix (M. Born and E. Wolf, *Principles of Optics*, §1.6; H. A.
//! Macleod, *Thin-Film Optical Filters*, ch. 2). For a layer of index `n` and thickness `d` at the
//! angle where the ray in it makes `θ`, the phase thickness is `δ = 2π n d cos θ / λ` and the
//! layer's matrix is `[[cos δ, i sin δ / η], [i η sin δ, cos δ]]`, with the tilted admittance
//! `η = n cos θ` for light polarised across the plane of incidence (s) and `n / cos θ` along it
//! (p). The stack and its substrate give `[B; C] = M₁ M₂ [1; η_s]` and the amplitude reflectance
//! `r = (η₀ B − C) / (η₀ B + C)`; the reflectance of unpolarised light is `(|r_s|² + |r_p|²) / 2`.
//! With one layer this is exactly the Airy summation of the reflections between its faces,
//! `r = (r₀₁ + r₁₂ e^{2iδ}) / (1 + r₀₁ r₁₂ e^{2iδ})`; a test compares the two. Complex indices
//! (`n − ik`, Macleod's sign) give the substrate a metal, and a layer or a substrate under total
//! internal reflection (the evanescent wave) falls out of the same complex arithmetic.
//!
//! **Colour.** The reflectance is evaluated at 12 wavelengths, 400 to 730 nm every 30 nm, and
//! summed into linear sRGB with fixed weights ([`WEIGHTS`]: the colour matching functions of
//! Wyman, Sloan and Shirley 2013 under a 6504 K white, `tools/film-weights.mjs`) that add up to one
//! per channel, so a reflectance that does not depend on the wavelength comes out unchanged.
//! This is the closed-form-free reading of C. Belcour and P. Barla, "A practical extension to
//! microfacet theory for the modeling of varying iridescence", *ACM TOG* 36(4), 2017: where they
//! integrate the spectrum analytically through a Fourier-space trick, this takes 12 samples,
//! which a film up to about 700 nm thick (optical path 1.4 µm) is sampled finely enough by. Each
//! channel is clamped to `[0, 1]` (the weights have the negative lobes of sRGB's red), so a film
//! never reflects more than it receives; what a transmissive surface does not reflect it
//! transmits, per channel, and the energy is conserved.
//!
//! **What it does not do.** A single film, over a *smooth* flat interface evaluated at the
//! microfacet's cosine (the rough lobes use it as they use Fresnel); the absorption of the layers
//! (they are transparent); more than two layers; the polarisation of the light is not tracked
//! past a surface. Everything is `f32` and uses [`crate::fmath`], so the pixels are the same on
//! every platform.

use crate::color::Rgb;
use crate::fmath;

/// The number of wavelengths of the spectral sum.
pub const SAMPLES: usize = 12;
/// The wavelengths of the sum, in nanometres.
pub const WAVELENGTH_NM: [f32; SAMPLES] = [
    400.0, 430.0, 460.0, 490.0, 520.0, 550.0, 580.0, 610.0, 640.0, 670.0, 700.0, 730.0,
];
/// Linear sRGB weights of each wavelength (`tools/film-weights.mjs`): every column adds up to one.
#[allow(clippy::excessive_precision)]
pub const WEIGHTS: [[f32; 3]; SAMPLES] = [
    [0.0015490, -0.0019628, 0.0185296],
    [0.0548600, -0.0601120, 0.4349609],
    [-0.0025592, -0.0315263, 0.5214308],
    [-0.1379470, 0.1216643, 0.1304402],
    [-0.2637185, 0.3833587, -0.0139759],
    [-0.0353346, 0.4201970, -0.0452686],
    [0.4354699, 0.2052624, -0.0319869],
    [0.6175339, -0.0078343, -0.0110737],
    [0.2823225, -0.0272040, -0.0023410],
    [0.0454163, -0.0024712, -0.0005962],
    [0.0023988, 0.0005481, -0.0001097],
    [0.0000090, 0.0000801, -0.0000094],
];
/// The wavelengths at which a metal's `(n, k)` of the blue, green and red channels are taken to
/// hold (they are interpolated in between, and held outside).
const METAL_ANCHOR_NM: [f32; 3] = [450.0, 550.0, 620.0];
/// Largest thickness of a layer in nanometres (the 12-sample sum stops being fine enough).
pub const MAX_THICKNESS_NM: f32 = 1000.0;

/// A complex number.
#[derive(Clone, Copy, Debug, PartialEq)]
struct C {
    re: f32,
    im: f32,
}

impl C {
    #[inline]
    const fn new(re: f32, im: f32) -> C {
        C { re, im }
    }

    #[inline]
    fn add(self, o: C) -> C {
        C::new(self.re + o.re, self.im + o.im)
    }

    #[inline]
    fn sub(self, o: C) -> C {
        C::new(self.re - o.re, self.im - o.im)
    }

    #[inline]
    fn mul(self, o: C) -> C {
        C::new(
            self.re * o.re - self.im * o.im,
            self.re * o.im + self.im * o.re,
        )
    }

    #[inline]
    fn scale(self, s: f32) -> C {
        C::new(self.re * s, self.im * s)
    }

    #[inline]
    fn norm2(self) -> f32 {
        self.re * self.re + self.im * self.im
    }

    #[inline]
    fn div(self, o: C) -> C {
        let d = o.norm2().max(1.0e-30);
        C::new(
            (self.re * o.re + self.im * o.im) / d,
            (self.im * o.re - self.re * o.im) / d,
        )
    }

    /// The principal square root (`im` of the result has the sign of `self.im`; a negative real
    /// number gives `+i √|x|`).
    #[inline]
    fn sqrt(self) -> C {
        let m = self.norm2().sqrt();
        let re = (0.5 * (m + self.re)).max(0.0).sqrt();
        let im = (0.5 * (m - self.re)).max(0.0).sqrt();
        C::new(re, if self.im < 0.0 { -im } else { im })
    }
}

/// `cos θ` of the ray in a medium of index `n`, from `s0 = n₀ sin θ₀` (Snell), on the branch of
/// the wave that does not grow: `Im(n cos θ) ≤ 0` (Macleod's `n − ik` convention).
#[inline]
fn cos_in(n: C, s0: f32) -> C {
    let q = C::new(s0 * s0, 0.0).div(n.mul(n));
    let c = C::new(1.0 - q.re, -q.im).sqrt();
    let y = n.mul(c);
    if y.im > 0.0 || (y.im == 0.0 && y.re < 0.0) {
        c.scale(-1.0)
    } else {
        c
    }
}

/// The reflectance of the stack at one wavelength, averaged over the two polarisations.
/// `layers` are `(thickness in nm, index)` from the incident side; a thickness of 0 is no layer.
fn reflectance_at(
    wavelength: f32,
    cos0: f32,
    n0: f32,
    layers: [(f32, f32); 2],
    substrate: C,
) -> f32 {
    let cos0 = cos0.clamp(1.0e-4, 1.0);
    let s0 = n0 * (1.0 - cos0 * cos0).max(0.0).sqrt();
    let cs = cos_in(substrate, s0);
    let mut cl = [C::new(1.0, 0.0); 2];
    for (c, &(d, n)) in cl.iter_mut().zip(layers.iter()) {
        if d > 0.0 {
            *c = cos_in(C::new(n, 0.0), s0);
        }
    }
    let mut total = 0.0;
    for p in [false, true] {
        // The tilted optical admittance of a medium: `n cos θ` (s) or `n / cos θ` (p).
        let eta = |n: C, c: C| if p { n.div(c) } else { n.mul(c) };
        let eta0 = eta(C::new(n0, 0.0), C::new(cos0, 0.0));
        let mut b = C::new(1.0, 0.0);
        let mut c = eta(substrate, cs);
        for j in (0..2).rev() {
            let (d, n) = layers[j];
            if d <= 0.0 {
                continue;
            }
            let nj = C::new(n, 0.0);
            let etaj = eta(nj, cl[j]);
            let delta = nj.mul(cl[j]).scale(fmath::TAU * d / wavelength);
            // cos δ and sin δ of a complex δ = a + ib.
            let (sa, ca) = fmath::sin_cos(delta.re);
            let (eb, emb) = (fmath::exp(delta.im), fmath::exp(-delta.im));
            let (cosh, sinh) = (0.5 * (eb + emb), 0.5 * (eb - emb));
            let cos_d = C::new(ca * cosh, -sa * sinh);
            let sin_d = C::new(sa * cosh, ca * sinh);
            let i_sin = C::new(-sin_d.im, sin_d.re);
            let nb = cos_d.mul(b).add(i_sin.div(etaj).mul(c));
            let nc = i_sin.mul(etaj).mul(b).add(cos_d.mul(c));
            b = nb;
            c = nc;
        }
        let num = eta0.mul(b).sub(c);
        let den = eta0.mul(b).add(c);
        total += num.norm2() / den.norm2().max(1.0e-30);
    }
    (0.5 * total).clamp(0.0, 1.0)
}

/// A thin film: up to two layers, `(thickness in nm, index)` from the outside in. A thickness of
/// zero is no layer, and a film of none is the bare interface (the plain Fresnel reflectance).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Film {
    /// The layers, outermost first.
    pub layers: [(f32, f32); 2],
}

impl Film {
    /// The film of a material's `film` numbers `[d₁, n₁, d₂, n₂]` (nanometres, indices), or `None`
    /// when both thicknesses are zero. Thicknesses are clamped to `0..=MAX_THICKNESS_NM` and
    /// indices to `1..=4`; a number that is not finite counts as a missing layer.
    pub fn from_numbers(v: [f32; 4]) -> Option<Film> {
        let layer = |d: f32, n: f32| {
            if d.is_finite() && n.is_finite() && d > 0.0 {
                (d.min(MAX_THICKNESS_NM), n.clamp(1.0, 4.0))
            } else {
                (0.0, 1.0)
            }
        };
        let layers = [layer(v[0], v[1]), layer(v[2], v[3])];
        (layers[0].0 > 0.0 || layers[1].0 > 0.0).then_some(Film { layers })
    }

    /// The reflectance in linear sRGB of the film over a dielectric of index `n2`, with the ray
    /// arriving from a medium of index `n0` at `cos` from the normal.
    pub fn over_dielectric(&self, cos: f32, n0: f32, n2: f32) -> Rgb {
        let sub = C::new(n2, 0.0);
        self.sum(|_| sub, cos, n0)
    }

    /// The reflectance of the film over a metal of complex indices `nk[c] = (n, k)` per channel
    /// (red, green, blue), in air.
    pub fn over_metal(&self, cos: f32, nk: [(f32, f32); 3]) -> Rgb {
        // Interpolated between the channels' anchors (blue, green, red).
        let at = |l: f32| {
            let (b, g, r) = (nk[2], nk[1], nk[0]);
            let (lo, hi, t) = if l <= METAL_ANCHOR_NM[0] {
                (b, b, 0.0)
            } else if l <= METAL_ANCHOR_NM[1] {
                (
                    b,
                    g,
                    (l - METAL_ANCHOR_NM[0]) / (METAL_ANCHOR_NM[1] - METAL_ANCHOR_NM[0]),
                )
            } else if l <= METAL_ANCHOR_NM[2] {
                (
                    g,
                    r,
                    (l - METAL_ANCHOR_NM[1]) / (METAL_ANCHOR_NM[2] - METAL_ANCHOR_NM[1]),
                )
            } else {
                (r, r, 0.0)
            };
            C::new(lo.0 + (hi.0 - lo.0) * t, -(lo.1 + (hi.1 - lo.1) * t))
        };
        self.sum(at, cos, 1.0)
    }

    /// The sum of the 12 wavelengths into linear sRGB.
    fn sum(&self, substrate: impl Fn(f32) -> C, cos: f32, n0: f32) -> Rgb {
        let mut out = [0.0f32; 3];
        for (&l, w) in WAVELENGTH_NM.iter().zip(WEIGHTS.iter()) {
            let r = reflectance_at(l, cos, n0, self.layers, substrate(l));
            out[0] += w[0] * r;
            out[1] += w[1] * r;
            out[2] += w[2] * r;
        }
        Rgb::new(
            out[0].clamp(0.0, 1.0),
            out[1].clamp(0.0, 1.0),
            out[2].clamp(0.0, 1.0),
        )
    }
}

#[cfg(test)]
mod tests;
