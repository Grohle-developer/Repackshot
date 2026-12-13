//! M4: the Fresnel reflectance of a metal, from its artist-friendly parameters.
//!
//! A conductor has a complex index of refraction `n + i k`. Typing two spectral curves is not
//! how anyone describes a metal, so the surface carries the pair Gulbrandsen proposed in "Artist
//! Friendly Metallic Fresnel" (Journal of Computer Graphics Techniques 3(4), 2014):
//!
//! * **reflectivity** `r`, the reflectance at normal incidence (what the base colour has always
//!   been for a metal here), and
//! * **edge tint** `g`, a colour that says how the reflectance climbs to one at grazing angles:
//!   `g = 1` is the brightest edge (the curve of the smallest `n` that gives `r`), `g = 0` the
//!   darkest (`k = 0`, the largest `n`, the curve of a dielectric of the same reflectance).
//!
//! The paper's inversion is, per colour channel (with `r` held below one so that `k` stays real):
//!
//! ```text
//! n_min = (1 - r) / (1 + r)          n_max = (1 + √r) / (1 - √r)
//! n     = g n_min + (1 - g) n_max
//! k²    = ((n + 1)² r - (n - 1)²) / (1 - r)
//! ```
//!
//! and `r` is recovered from `n` and `k` by the normal-incidence reflectance
//! `((n - 1)² + k²) / ((n + 1)² + k²)`. The reflectance at any angle is the Fresnel equations
//! for light arriving from the air on an absorbing medium, averaged over the two
//! polarisations (the textbook closed form, e.g. Born and Wolf, *Principles of Optics*, §13.4):
//!
//! ```text
//! s² = 1 - cos²θ                     t = n² - k² - s²
//! w² = a² + b² = √(t² + 4 n² k²)     a² = (w² + t) / 2
//! R⊥ = (w² - 2 a cosθ + cos²θ) / (w² + 2 a cosθ + cos²θ)
//! R∥ = R⊥ (cos²θ w² - 2 a cosθ s² + s⁴) / (cos²θ w² + 2 a cosθ s² + s⁴)
//! F  = (R⊥ + R∥) / 2
//! ```
//!
//! Only `+ - * /` and `sqrt` (correctly rounded in IEEE 754): the result is the same on every
//! architecture. A surface without an edge tint keeps Schlick between its colour and
//! `min(1, 50 colour)`, as before.

use crate::color::Rgb;

/// Largest reflectivity the inversion accepts: `k` is real below it (the paper clamps it too).
pub const MAX_REFLECTIVITY: f32 = 0.9999;

/// The complex index `n + i k` of a metal, per colour channel.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Conductor {
    /// Real part of the index.
    pub n: Rgb,
    /// Imaginary part (the extinction coefficient).
    pub k: Rgb,
}

/// `(n, k)` of one channel from its reflectivity and edge tint (both clamped to their range).
pub fn artist_to_nk(reflectivity: f32, edge_tint: f32) -> (f32, f32) {
    let r = reflectivity.clamp(0.0, MAX_REFLECTIVITY);
    let g = edge_tint.clamp(0.0, 1.0);
    let sr = r.sqrt();
    let n_min = (1.0 - r) / (1.0 + r);
    let n_max = (1.0 + sr) / (1.0 - sr);
    let n = g * n_min + (1.0 - g) * n_max;
    let k2 = (((n + 1.0) * (n + 1.0) * r - (n - 1.0) * (n - 1.0)) / (1.0 - r)).max(0.0);
    (n, k2.sqrt())
}

/// `(reflectivity, edge tint)` of one channel from its `n` and `k`: the inverse of
/// [`artist_to_nk`] on the pairs it can make (`g` is clamped to `[0, 1]`, and is 1 for a
/// reflectivity so low that both bounds meet).
pub fn nk_to_artist(n: f32, k: f32) -> (f32, f32) {
    let r = (((n - 1.0) * (n - 1.0) + k * k) / ((n + 1.0) * (n + 1.0) + k * k))
        .clamp(0.0, MAX_REFLECTIVITY);
    let sr = r.sqrt();
    let n_min = (1.0 - r) / (1.0 + r);
    let n_max = (1.0 + sr) / (1.0 - sr);
    let span = n_max - n_min;
    let g = if span > 1.0e-6 {
        ((n_max - n) / span).clamp(0.0, 1.0)
    } else {
        1.0
    };
    (r, g)
}

/// Fresnel reflectance of unpolarised light arriving from the air at `cos_i` (clamped to
/// `[0, 1]`) on a conductor of index `n + i k`: `r` at normal incidence and 1 at grazing.
pub fn fresnel_conductor(cos_i: f32, n: f32, k: f32) -> f32 {
    let c = cos_i.clamp(0.0, 1.0);
    let c2 = c * c;
    let s2 = 1.0 - c2;
    let t = n * n - k * k - s2;
    let w2 = (t * t + 4.0 * n * n * k * k).sqrt();
    let a = (0.5 * (w2 + t)).max(0.0).sqrt();
    let rs = (w2 - 2.0 * a * c + c2) / (w2 + 2.0 * a * c + c2).max(1.0e-12);
    let up = c2 * w2 + s2 * s2;
    let cross = 2.0 * a * c * s2;
    let rp = rs * (up - cross) / (up + cross).max(1.0e-12);
    (0.5 * (rs + rp)).clamp(0.0, 1.0)
}

impl Conductor {
    /// The metal of a reflectivity and an edge tint per channel.
    pub fn from_artist(reflectivity: Rgb, edge_tint: Rgb) -> Conductor {
        let (nr, kr) = artist_to_nk(reflectivity.r, edge_tint.r);
        let (ng, kg) = artist_to_nk(reflectivity.g, edge_tint.g);
        let (nb, kb) = artist_to_nk(reflectivity.b, edge_tint.b);
        Conductor {
            n: Rgb::new(nr, ng, nb),
            k: Rgb::new(kr, kg, kb),
        }
    }

    /// The Fresnel reflectance at `cos_i`, per channel.
    #[inline]
    pub fn fresnel(&self, cos_i: f32) -> Rgb {
        Rgb::new(
            fresnel_conductor(cos_i, self.n.r, self.k.r),
            fresnel_conductor(cos_i, self.n.g, self.k.g),
            fresnel_conductor(cos_i, self.n.b, self.k.b),
        )
    }

    /// The reflectance averaged over the hemisphere with the cosine weight, `2 ∫ F(μ) μ dμ`
    /// (8-point Gauss–Legendre, as [`super::energy::joint_norm`]): what the multiple-scattering
    /// lobe's colour is built from, in place of Schlick's `f0 + (f90 - f0) / 21`.
    pub fn average(&self) -> Rgb {
        let mut sum = Rgb::BLACK;
        for &(mu, w) in &super::energy::GAUSS_8 {
            sum += self.fresnel(mu) * (2.0 * mu * w);
        }
        sum
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const REFLECTIVITIES: [f32; 8] = [0.02, 0.1, 0.3, 0.55, 0.8, 0.92, 0.97, 0.995];
    const TINTS: [f32; 5] = [0.0, 0.25, 0.5, 0.75, 1.0];

    #[test]
    fn head_on_the_reflectance_is_the_reflectivity_and_at_the_edge_it_is_one() {
        for &r in &REFLECTIVITIES {
            for &g in &TINTS {
                let (n, k) = artist_to_nk(r, g);
                let head = fresnel_conductor(1.0, n, k);
                assert!((head - r).abs() < 2.0e-4, "r {r} g {g}: {head}");
                assert_eq!(fresnel_conductor(0.0, n, k), 1.0, "r {r} g {g}");
                // The nearer to grazing, the nearer to one (the dielectric-like curve is slow).
                let near = fresnel_conductor(1.0e-7, n, k);
                assert!(near > 0.99, "r {r} g {g}: {near} at a graze");
            }
        }
    }

    #[test]
    fn the_pair_round_trips_through_n_and_k() {
        for &r in &REFLECTIVITIES {
            for &g in &TINTS {
                let (n, k) = artist_to_nk(r, g);
                let (r2, g2) = nk_to_artist(n, k);
                assert!((r2 - r).abs() < 5.0e-4, "r {r} g {g}: {r2}");
                // The edge tint is the position of n between its two bounds: the rounding of
                // f32 grows when the bounds meet (r near 0) or run away (r near 1).
                assert!((g2 - g).abs() < 5.0e-3, "r {r} g {g}: {g2}");
            }
        }
    }

    #[test]
    fn the_bounds_of_the_edge_tint_are_the_papers() {
        // g = 1: n = (1 - r) / (1 + r) and k = 2 √r / (1 + r); g = 0: no absorption at all.
        let r = 0.7f32;
        let (n1, k1) = artist_to_nk(r, 1.0);
        assert!((n1 - (1.0 - r) / (1.0 + r)).abs() < 1.0e-6);
        assert!((k1 - 2.0 * r.sqrt() / (1.0 + r)).abs() < 1.0e-4, "{k1}");
        let (n0, k0) = artist_to_nk(r, 0.0);
        assert!((n0 - (1.0 + r.sqrt()) / (1.0 - r.sqrt())).abs() < 1.0e-4);
        // (the square root of an f32 rounding error is a few thousandths)
        assert!(k0 < 1.0e-2, "{k0}");
    }

    #[test]
    fn real_metals_survive_the_inversion() {
        // n and k read from the public tables (tools/assets/metal-nk, at 550 nm, linear between
        // rows): the pair they make, taken back to n and k, is the metal.
        for (name, n, k) in [
            ("gold", 0.4241_f32, 2.4721),
            ("copper", 1.0066, 2.5823),
            ("aluminium", 1.0152, 6.6273),
            ("chromium", 3.1812, 3.3291),
            ("titanium", 2.5418, 3.4345),
            ("iron", 2.9497, 2.9318),
        ] {
            let (r, g) = nk_to_artist(n, k);
            assert!((0.0..=1.0).contains(&g), "{name}: g {g}");
            let (n2, k2) = artist_to_nk(r, g);
            assert!(
                (n2 - n).abs() < 5.0e-3 * n.max(1.0),
                "{name}: n {n2} vs {n}"
            );
            assert!(
                (k2 - k).abs() < 5.0e-3 * k.max(1.0),
                "{name}: k {k2} vs {k}"
            );
            let head = fresnel_conductor(1.0, n, k);
            assert!((head - r).abs() < 2.0e-4, "{name}: {head} vs {r}");
        }
    }

    #[test]
    fn without_absorption_it_is_the_dielectric_fresnel_of_the_same_index() {
        // The formula's own check: k = 0 must give the exact dielectric curve.
        for n in [1.2f32, 1.5, 2.4] {
            for cos in [1.0f32, 0.8, 0.5, 0.2, 0.05, 0.0] {
                let want = crate::bsdf::fresnel_dielectric(cos, n);
                let got = fresnel_conductor(cos, n, 0.0);
                assert!(
                    (got - want).abs() < 2.0e-5,
                    "n {n} cos {cos}: {got} vs {want}"
                );
            }
        }
    }

    #[test]
    fn the_edge_tint_brightens_the_edge_and_never_creates_energy() {
        for &r in &[0.3f32, 0.7, 0.95] {
            let mut last_edge = 0.0;
            let mut last_avg = 0.0;
            for &g in &TINTS {
                let (n, k) = artist_to_nk(r, g);
                let at80 = fresnel_conductor(0.17, n, k);
                assert!(
                    at80 >= last_edge - 1.0e-5,
                    "r {r}: {g} gives {at80} after {last_edge}"
                );
                last_edge = at80;
                let c = Conductor::from_artist(Rgb::splat(r), Rgb::splat(g));
                let avg = c.average().g;
                // A brighter edge is a brighter average, and nothing exceeds one.
                assert!(avg >= last_avg - 1.0e-5 && avg <= 1.0, "r {r} g {g}: {avg}");
                last_avg = avg;
                for i in 0..=100 {
                    let f = fresnel_conductor(i as f32 / 100.0, n, k);
                    assert!((0.0..=1.0).contains(&f), "r {r} g {g} cos {i}: {f}");
                }
            }
            // The brightest edge averages above the head-on value.
            assert!(last_avg >= r, "r {r}: {last_avg}");
        }
    }

    #[test]
    fn the_average_matches_a_fine_integration() {
        let c = Conductor::from_artist(Rgb::new(0.96, 0.78, 0.32), Rgb::new(1.0, 0.9, 0.7));
        let mut fine = Rgb::BLACK;
        let steps = 20_000;
        for i in 0..steps {
            let mu = (i as f32 + 0.5) / steps as f32;
            fine += c.fresnel(mu) * (2.0 * mu / steps as f32);
        }
        let got = c.average();
        for (a, b) in [(got.r, fine.r), (got.g, fine.g), (got.b, fine.b)] {
            assert!((a - b).abs() < 5.0e-3, "{a} vs {b}");
        }
    }

    #[test]
    fn out_of_range_inputs_are_clamped_not_nan() {
        for (r, g) in [
            (-1.0f32, 0.5),
            (1.0, 0.5),
            (2.0, -3.0),
            (0.0, 0.0),
            (0.5, 9.0),
        ] {
            let (n, k) = artist_to_nk(r, g);
            assert!(n.is_finite() && k.is_finite());
            for cos in [0.0f32, 0.3, 1.0, 1.5, -0.2] {
                let f = fresnel_conductor(cos, n, k);
                assert!((0.0..=1.0).contains(&f), "{r} {g} {cos}: {f}");
            }
        }
    }
}
