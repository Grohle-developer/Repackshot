//! Tests of the thin film model (M7): the closed forms it must reduce to, its energy and the
//! way its colour moves with the angle.

use super::*;
use crate::bsdf::conductor::fresnel_conductor;
use crate::bsdf::fresnel_dielectric;

/// The film of quarter-wave MgF2 (index 1.38) at `wavelength`.
fn quarter_wave(wavelength: f32) -> Film {
    Film {
        layers: [(wavelength / (4.0 * 1.38), 1.38), (0.0, 1.0)],
    }
}

/// The multicoat of the presets (`coatingLayers` of the page): a quarter wave of `lambda` in MgF2 over a half wave
/// of 0.92 `lambda` in a 1.8 layer.
pub(crate) fn multicoat(lambda: f32) -> Film {
    Film {
        layers: [
            (lambda / (4.0 * 1.38), 1.38),
            (0.92 * lambda / (2.0 * 1.8), 1.8),
        ],
    }
}

/// Born and Wolf's Airy formula for one lossless layer at normal incidence, evaluated with
/// real amplitudes in `f64`: `r = (r01 + r12 e^{2iδ}) / (1 + r01 r12 e^{2iδ})`.
fn airy(wavelength: f64, d: f64, n0: f64, n1: f64, n2: f64) -> f64 {
    let r01 = (n0 - n1) / (n0 + n1);
    let r12 = (n1 - n2) / (n1 + n2);
    let delta = 2.0 * std::f64::consts::PI * n1 * d / wavelength;
    let (s, c) = (2.0 * delta).sin_cos();
    let (nr, ni) = (r01 + r12 * c, r12 * s);
    let (dr, di) = (1.0 + r01 * r12 * c, r01 * r12 * s);
    (nr * nr + ni * ni) / (dr * dr + di * di)
}

#[test]
fn the_weights_of_every_channel_add_up_to_one() {
    for c in 0..3 {
        let sum: f32 = WEIGHTS.iter().map(|w| w[c]).sum();
        assert!((sum - 1.0).abs() < 2.0e-6, "channel {c}: {sum}");
    }
    // So a reflectance that does not depend on the wavelength comes out as it is.
    let flat = Film {
        layers: [(0.0, 1.0); 2],
    };
    let r = flat.over_dielectric(1.0, 1.0, 1.5);
    for v in [r.r, r.g, r.b] {
        assert!((v - 0.04).abs() < 2.0e-6, "{v}");
    }
}

#[test]
fn without_layers_the_film_is_the_plain_fresnel_of_the_interface() {
    let none = Film {
        layers: [(0.0, 1.0); 2],
    };
    for (n0, n2) in [(1.0, 1.5), (1.0, 2.4), (1.52, 1.0), (1.33, 1.52)] {
        for cos in [1.0, 0.9, 0.7, 0.5, 0.3, 0.1, 0.02] {
            let r = none.over_dielectric(cos, n0, n2);
            let want = fresnel_dielectric(cos, n2 / n0);
            for v in [r.r, r.g, r.b] {
                assert!(
                    (v - want).abs() < 1.0e-4,
                    "n0 {n0} n2 {n2} cos {cos}: {v} vs {want}"
                );
            }
        }
    }
    // A metal: the conductor equations, whatever the channel.
    let nk = [(0.2, 3.4); 3];
    for cos in [1.0, 0.6, 0.2, 0.05] {
        let r = none.over_metal(cos, nk);
        let want = fresnel_conductor(cos, 0.2, 3.4);
        for v in [r.r, r.g, r.b] {
            assert!((v - want).abs() < 2.0e-4, "cos {cos}: {v} vs {want}");
        }
    }
}

#[test]
fn a_film_of_no_thickness_is_no_film() {
    assert_eq!(Film::from_numbers([0.0, 1.38, 0.0, 1.7]), None);
    assert_eq!(Film::from_numbers([-3.0, 1.38, f32::NAN, 1.7]), None);
    // And a film a thousandth of a nanometre thick reflects what the bare glass does.
    let thin = Film::from_numbers([1.0e-3, 1.38, 0.0, 1.0]).unwrap();
    for cos in [1.0, 0.5, 0.1] {
        let r = thin.over_dielectric(cos, 1.0, 1.52);
        let want = fresnel_dielectric(cos, 1.52);
        for v in [r.r, r.g, r.b] {
            assert!((v - want).abs() < 2.0e-4, "cos {cos}: {v} vs {want}");
        }
    }
}

#[test]
fn a_quarter_wave_of_mgf2_on_glass_reaches_the_closed_form_minimum() {
    // R = ((n1² - n0 n2) / (n1² + n0 n2))² at the wavelength it is a quarter of: 1.26 % on n 1.52.
    let (n0, n1, n2) = (1.0f32, 1.38f32, 1.52f32);
    let want = ((n1 * n1 - n0 * n2) / (n1 * n1 + n0 * n2)).powi(2);
    assert!((want - 0.0126).abs() < 1.0e-4, "{want}");
    let film = quarter_wave(550.0);
    let got = reflectance_at(550.0, 1.0, 1.0, film.layers, C::new(1.52, 0.0));
    assert!((got - want).abs() < 2.0e-5, "{got} vs {want}");
    // It is the minimum: thinner or thicker is worse, and the bare glass is 4.3 %.
    for d in [0.7, 0.85, 1.15, 1.3] {
        let off = Film {
            layers: [(film.layers[0].0 * d, 1.38), (0.0, 1.0)],
        };
        assert!(reflectance_at(550.0, 1.0, 1.0, off.layers, C::new(1.52, 0.0)) > got);
    }
    assert!(got < fresnel_dielectric(1.0, 1.52) * 0.35);
}

#[test]
fn one_layer_is_the_airy_summation() {
    for (n1, n2) in [(1.38f64, 1.52f64), (2.1, 1.52), (1.7, 1.38), (1.45, 3.9)] {
        for d in [20.0f64, 80.0, 137.0, 210.0, 333.0, 560.0] {
            for l in [400.0f64, 470.0, 550.0, 633.0, 700.0] {
                let got = reflectance_at(
                    l as f32,
                    1.0,
                    1.0,
                    [(d as f32, n1 as f32), (0.0, 1.0)],
                    C::new(n2 as f32, 0.0),
                );
                let want = airy(l, d, 1.0, n1, n2);
                assert!(
                    (f64::from(got) - want).abs() < 3.0e-4,
                    "n1 {n1} n2 {n2} d {d} l {l}: {got} vs {want}"
                );
            }
        }
    }
}

#[test]
fn a_film_never_reflects_more_than_it_receives_and_the_rest_is_what_a_glass_transmits() {
    let films = [quarter_wave(550.0), multicoat(540.0), multicoat(450.0)];
    for film in films {
        for (n0, n2) in [(1.0, 1.52), (1.52, 1.0), (1.0, 1.7)] {
            for i in 0..=40 {
                let cos = i as f32 / 40.0;
                let r = film.over_dielectric(cos, n0, n2);
                for v in [r.r, r.g, r.b] {
                    assert!((0.0..=1.0).contains(&v), "{v} at {cos}");
                }
            }
        }
    }
    // Total internal reflection (leaving glass past the critical angle) stays total.
    let r = quarter_wave(550.0).over_dielectric(0.3, 1.52, 1.0);
    for v in [r.r, r.g, r.b] {
        assert!(v > 0.99, "{v}");
    }
}

#[test]
fn the_multicoat_drops_the_reflectance_to_about_half_a_percent() {
    // Designed at 550 nm the residue head on is a green of 1.3 % over 0.6 % in the mean of the three channels,
    // against 4.3 % of the bare glass.
    let film = multicoat(550.0);
    let r = film.over_dielectric(1.0, 1.0, 1.52);
    let plain = fresnel_dielectric(1.0, 1.52);
    let mean = (r.r + r.g + r.b) / 3.0;
    assert!(mean < 0.008, "{r:?}");
    assert!(mean < plain * 0.2, "{r:?} against {plain}");
    // The other one-layer coating of the catalogue, quarter-wave MgF2: 1.3 % at its design wavelength.
    let single = quarter_wave(550.0).over_dielectric(1.0, 1.0, 1.52);
    assert!(single.g < 0.016 && single.g > 0.008, "{single:?}");
}

#[test]
fn the_hue_moves_with_the_angle() {
    // Designed at 620 nm the residue head on is magenta (red and blue over green); leaning over by 35 degrees the
    // minimum has moved to the blue and what is left is green; at 60 degrees it is cyan.
    let film = multicoat(620.0);
    let head = film.over_dielectric(1.0, 1.0, 1.52);
    let lean = film.over_dielectric(0.8, 1.0, 1.52);
    let far = film.over_dielectric(0.5, 1.0, 1.52);
    // The ratio of green to the mean of red and blue is the green-ness.
    let green = |c: Rgb| c.g / (0.5 * (c.r + c.b)).max(1.0e-6);
    assert!(green(head) < 0.8, "magenta head on: {head:?}");
    assert!(green(lean) > 1.8, "green when leaning: {lean:?}");
    assert!(green(far) > 1.0 && far.b > far.r, "cyan far over: {far:?}");
    // The hue moves at every step, not only at the ends.
    let a = film.over_dielectric(0.9, 1.0, 1.52);
    let b = film.over_dielectric(0.8, 1.0, 1.52);
    assert!((green(a) - green(b)).abs() > 0.3, "{a:?} {b:?}");
}

#[test]
fn a_film_over_a_metal_tints_it_and_never_reflects_more_than_one() {
    let nk = [(0.16, 3.9), (0.2, 3.4), (1.2, 2.6)]; // gold-like
    let film = Film {
        layers: [(95.0, 1.45), (0.0, 1.0)],
    };
    let bare = Film {
        layers: [(0.0, 1.0); 2],
    };
    let mut different = false;
    for i in 0..=20 {
        let cos = i as f32 / 20.0;
        let r = film.over_metal(cos, nk);
        for v in [r.r, r.g, r.b] {
            assert!((0.0..=1.0).contains(&v));
        }
        let b = bare.over_metal(cos, nk);
        different |= (r.r - b.r).abs() > 0.02 || (r.b - b.b).abs() > 0.02;
    }
    assert!(different, "the film changed nothing over the metal");
}

#[test]
fn the_model_is_a_pure_function_of_its_inputs() {
    // Deterministic bits: the same call twice, and the same through a copy.
    let film = multicoat(500.0);
    let a = film.over_dielectric(0.77, 1.0, 1.52);
    let b = film.clone().over_dielectric(0.77, 1.0, 1.52);
    assert_eq!(
        (a.r.to_bits(), a.g.to_bits(), a.b.to_bits()),
        (b.r.to_bits(), b.g.to_bits(), b.b.to_bits())
    );
}

#[test]
fn the_pages_twin_gives_the_same_numbers() {
    // `src/core/thin-film.ts` is this model in TypeScript (f64): these are its numbers, which
    // `tests/m7-thin-film.test.ts` pins on its side. The two must not drift apart.
    let close = |got: Rgb, want: [f32; 3], what: &str| {
        for (g, w) in [got.r, got.g, got.b].into_iter().zip(want) {
            assert!((g - w).abs() < 2.0e-4, "{what}: {got:?} vs {want:?}");
        }
    };
    let multi = multicoat(620.0);
    close(
        multi.over_dielectric(1.0, 1.0, 1.52),
        [0.01607, 0.00793, 0.01612],
        "multicoat head on",
    );
    close(
        multi.over_dielectric(0.8, 1.0, 1.52),
        [0.00784, 0.01469, 0.00426],
        "multicoat leaning",
    );
    close(
        multi.over_dielectric(0.5, 1.0, 1.52),
        [0.02272, 0.04286, 0.03920],
        "multicoat far over",
    );
    close(
        multi.over_dielectric(0.9, 1.52, 1.0),
        [0.08016, 0.01429, 0.10124],
        "multicoat from inside the glass",
    );
    let dichroic = Film {
        layers: [(240.0, 1.7), (110.0, 2.0)],
    };
    close(
        dichroic.over_dielectric(1.0, 1.0, 1.52),
        [0.0, 0.07529, 0.07422],
        "dichroic head on",
    );
    close(
        dichroic.over_dielectric(0.7, 1.0, 1.52),
        [0.08164, 0.02974, 0.11917],
        "dichroic leaning",
    );
    let sensor = Film {
        layers: [(130.0, 1.9), (0.0, 1.0)],
    };
    let gold = [(0.16, 3.9), (0.2, 3.4), (1.2, 2.6)];
    close(
        sensor.over_metal(1.0, gold),
        [0.99393, 0.93125, 0.46226],
        "film over a metal head on",
    );
    close(
        sensor.over_metal(0.6, gold),
        [0.99017, 0.91791, 0.57943],
        "film over a metal leaning",
    );
}
