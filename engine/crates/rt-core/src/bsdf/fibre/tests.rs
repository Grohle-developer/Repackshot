use super::*;
use crate::rng::Pcg32;

/// The direction with longitudinal angle `theta` and azimuth `phi` (degrees), in the fibre's frame.
fn dir(theta_deg: f32, phi_deg: f32) -> Vec3 {
    let (st, ct) = fmath::sin_cos(theta_deg * fmath::DEG_TO_RAD);
    let (sp, cp) = fmath::sin_cos(phi_deg * fmath::DEG_TO_RAD);
    Vec3::new(st, ct * sp, ct * cp)
}

fn white(beta_m: f32, beta_n: f32, tilt: f32) -> Fibre {
    Fibre::new(&FibreParams {
        color: [1.0, 1.0, 1.0],
        melanin: false,
        eta: 1.55,
        beta_m,
        beta_n,
        tilt_deg: tilt,
    })
}

/// `∫ g d(sin θ) dφ` over the sphere by the midpoint rule, in f64.
fn sphere(steps: u32, mut g: impl FnMut(Vec3) -> f64) -> f64 {
    let (ns, np) = (steps, steps);
    let (ds, dp) = (2.0 / ns as f64, std::f64::consts::TAU / np as f64);
    let mut sum = 0.0;
    for i in 0..ns {
        let s = -1.0 + (i as f64 + 0.5) * ds;
        let c = (1.0 - s * s).sqrt();
        for j in 0..np {
            let p = -std::f64::consts::PI + (j as f64 + 0.5) * dp;
            let w = Vec3::new(s as f32, (c * p.sin()) as f32, (c * p.cos()) as f32);
            sum += g(w);
        }
    }
    sum * ds * dp
}

#[test]
fn the_longitudinal_term_integrates_to_one_along_the_axis() {
    for v in [0.003f32, 0.02, 0.085, 0.4, 1.0] {
        for theta in [-70.0f32, -20.0, 0.0, 35.0, 80.0] {
            let (so, co) = fmath::sin_cos(theta * fmath::DEG_TO_RAD);
            let n = 40_000u32;
            let ds = 2.0 / n as f64;
            let mut total = 0.0f64;
            for i in 0..n {
                let s = (-1.0 + (i as f64 + 0.5) * ds) as f32;
                let c = (1.0 - s * s).sqrt();
                total += f64::from(longitudinal(v, s, c, so, co)) * ds;
            }
            assert!((total - 1.0).abs() < 0.01, "v {v}, theta {theta}: {total}");
        }
    }
}

#[test]
fn the_azimuthal_term_integrates_to_one_around_the_fibre() {
    for s in [0.05f32, 0.2, 0.5, 1.0] {
        let n = 20_000u32;
        let dx = std::f64::consts::TAU / n as f64;
        let total: f64 = (0..n)
            .map(|i| {
                let x = (-std::f64::consts::PI + (i as f64 + 0.5) * dx) as f32;
                f64::from(logistic(x, s)) * dx
            })
            .sum();
        assert!((total - 1.0).abs() < 1.0e-3, "s {s}: {total}");
    }
}

#[test]
fn a_fibre_that_absorbs_nothing_gives_back_all_the_light_it_gets_white_furnace() {
    // Every lobe is normalised and the attenuations of R, TT, TRT and the residual add up to one
    // for a fibre without absorption: ∫ f cosθi dω = 1 from any direction, tilted or not.
    for (beta_m, beta_n, tilt) in [(0.3, 0.3, 2.0), (0.5, 0.6, 0.0), (0.2, 0.15, 4.0)] {
        let fibre = white(beta_m, beta_n, tilt);
        for (theta, phi) in [
            (0.0, 0.0),
            (0.0, 50.0),
            (30.0, -20.0),
            (-60.0, 70.0),
            (75.0, 5.0),
        ] {
            let wo = dir(theta, phi);
            let total = sphere(1_600, |wi| {
                let f = fibre.eval(wo, wi);
                f64::from(f.g) * f64::from(Fibre::cosine(wi))
            });
            assert!(
                (total - 1.0).abs() < 0.02,
                "β {beta_m}/{beta_n} tilt {tilt}, θ {theta} φ {phi}: {total}"
            );
            assert!((f64::from(fibre.albedo(wo).g) - 1.0).abs() < 1.0e-3);
        }
    }
}

#[test]
fn an_absorbing_fibre_never_gives_back_more_than_it_gets_and_says_how_much() {
    let dark = Fibre::new(&FibreParams {
        color: [0.9, 0.5, 0.1],
        ..FibreParams::default()
    });
    for (theta, phi) in [(0.0, 0.0), (25.0, 30.0), (-50.0, -60.0)] {
        let wo = dir(theta, phi);
        let albedo = dark.albedo(wo);
        let total = sphere(1_200, |wi| {
            let f = dark.eval(wo, wi);
            f64::from(f.g) * f64::from(Fibre::cosine(wi))
        });
        assert!(albedo.r <= 1.0 && albedo.g <= 1.0 && albedo.b <= 1.0);
        assert!(albedo.r > albedo.g && albedo.g > albedo.b, "{albedo:?}");
        assert!(
            (total - f64::from(albedo.g)).abs() < 0.02,
            "{total} vs {albedo:?}"
        );
    }
}

#[test]
fn the_density_integrates_to_one_and_the_samples_follow_it() {
    let fibre = white(0.3, 0.3, 2.0);
    for (theta, phi) in [(0.0, 0.0), (30.0, 40.0), (-55.0, -10.0)] {
        let wo = dir(theta, phi);
        let total = sphere(1_600, |wi| f64::from(fibre.pdf(wo, wi)));
        assert!((total - 1.0).abs() < 0.02, "θ {theta}: {total}");
        // The mean weight of the samples is the albedo (1 here), and a sampled weight is
        // `f cosθ / pdf`.
        let mut rng = Pcg32::seeded(5, 17);
        let n = 200_000u32;
        let mut mean = 0.0f64;
        for k in 0..n {
            let u = [
                rng.next_f32(),
                rng.next_f32(),
                rng.next_f32(),
                rng.next_f32(),
            ];
            let Some(s) = fibre.sample(wo, u) else {
                continue;
            };
            assert!((s.wi.length() - 1.0).abs() < 1.0e-4);
            if k < 200 {
                let expected = fibre.eval(wo, s.wi) * (Fibre::cosine(s.wi) / s.pdf);
                assert!((s.weight.g / expected.g - 1.0).abs() < 1.0e-3);
                assert!((fibre.pdf(wo, s.wi) / s.pdf - 1.0).abs() < 1.0e-4);
            }
            mean += f64::from(s.weight.g);
        }
        mean /= f64::from(n);
        assert!((mean - 1.0).abs() < 0.02, "θ {theta}: {mean}");
    }
}

#[test]
fn the_samples_are_distributed_as_the_density_says() {
    // Histogram of the sampled azimuth and sin θ against the density integrated over each bin.
    let fibre = white(0.3, 0.3, 2.0);
    let wo = dir(20.0, 25.0);
    let n = 400_000u32;
    const BINS: usize = 12;
    let mut azimuth = [0u32; BINS];
    let mut longitude = [0u32; BINS];
    let mut rng = Pcg32::seeded(9, 4);
    for _ in 0..n {
        let u = [
            rng.next_f32(),
            rng.next_f32(),
            rng.next_f32(),
            rng.next_f32(),
        ];
        let Some(s) = fibre.sample(wo, u) else {
            continue;
        };
        let phi = fmath::atan2(s.wi.y, s.wi.z);
        azimuth[(((phi / PI + 1.0) * 0.5 * BINS as f32) as usize).min(BINS - 1)] += 1;
        longitude[(((s.wi.x + 1.0) * 0.5 * BINS as f32) as usize).min(BINS - 1)] += 1;
    }
    let mut expected_a = [0.0f64; BINS];
    let mut expected_l = [0.0f64; BINS];
    sphere(1_200, |wi| {
        let p = f64::from(fibre.pdf(wo, wi));
        let phi = fmath::atan2(wi.y, wi.z);
        expected_a[(((phi / PI + 1.0) * 0.5 * BINS as f32) as usize).min(BINS - 1)] += p;
        expected_l[(((wi.x + 1.0) * 0.5 * BINS as f32) as usize).min(BINS - 1)] += p;
        0.0
    });
    let cell = (2.0 / 1_200.0) * (std::f64::consts::TAU / 1_200.0);
    for b in 0..BINS {
        for (got, want) in [(azimuth[b], expected_a[b]), (longitude[b], expected_l[b])] {
            let want = want * cell * f64::from(n);
            let sigma = want.sqrt().max(1.0);
            assert!(
                (f64::from(got) - want).abs() < 6.0 * sigma + 0.01 * want,
                "bin {b}: {got} vs {want}"
            );
        }
    }
}

/// `f` averaged over the fibre's width for a fixed relative azimuth: the model has the offset `h`
/// of the ray across the fibre in `wo`, so a pair of directions that differ by the relative azimuth
/// `delta` is averaged over the azimuth of `wo` (the weight of an offset `h` is `cos γ dγ`).
fn averaged(fibre: &Fibre, theta_o: f32, theta_i: f32, delta: f32) -> f64 {
    let n = 720u32;
    let mut sum = 0.0f64;
    let mut weight = 0.0f64;
    for k in 0..n {
        let gamma = -89.5 + 179.0 * (k as f32 + 0.5) / n as f32;
        let w = f64::from(fmath::sin_cos(gamma * fmath::DEG_TO_RAD).1);
        let f = fibre.eval(dir(theta_o, gamma), dir(theta_i, gamma + delta));
        sum += f64::from(f.g) * w;
        weight += w;
    }
    sum / weight
}

#[test]
fn a_fibre_without_scales_is_reciprocal_over_its_width_for_equal_longitudinal_angles() {
    // The attenuations depend on the longitudinal angle of `wo` only: swapping the two directions
    // gives back the same `f` when they are as far from the plane across the fibre (`|θi| = |θo|`),
    // and a model of lobes with their own roughness (the light that leaves at another angle than
    // the mirror one) is not reciprocal beyond that, as the literature says: a looser bound there.
    let fibre = white(0.3, 0.3, 0.0);
    for (to, ti, delta) in [
        (30.0, 30.0, 60.0),
        (5.0, -5.0, 180.0),
        (0.0, 0.0, 90.0),
        (50.0, -50.0, 30.0),
        (20.0, -20.0, 130.0),
        (-35.0, 35.0, 170.0),
    ] {
        let a = averaged(&fibre, to, ti, delta);
        let b = averaged(&fibre, ti, to, -delta);
        assert!(
            (a / b - 1.0).abs() < 1.0e-3,
            "{to}/{ti}/{delta}: {a} vs {b}"
        );
    }
    for (to, ti, delta) in [
        (20.0, -35.0, 130.0),
        (-10.0, 40.0, 175.0),
        (40.0, 10.0, 150.0),
    ] {
        let a = averaged(&fibre, to, ti, delta);
        let b = averaged(&fibre, ti, to, -delta);
        assert!((a / b - 1.0).abs() < 0.3, "{to}/{ti}/{delta}: {a} vs {b}");
    }
}

#[test]
fn a_fibre_with_scales_is_not_reciprocal_and_the_test_can_tell() {
    // The check above is not vacuous: tilting the scales breaks it by ten times the tolerance.
    let fibre = white(0.1, 0.3, 8.0);
    let (to, ti, delta) = (50.0, -50.0, 30.0);
    let a = averaged(&fibre, to, ti, delta);
    let b = averaged(&fibre, ti, to, -delta);
    assert!((a / b - 1.0).abs() > 0.01, "{a} vs {b}");
}

#[test]
fn light_through_an_index_matched_fibre_goes_straight_on() {
    // With an index of 1.05 the fibre hardly bends the light that crosses it, and hardly reflects any
    // (the Fresnel reflectance is under a thousandth): from the direction `wo` at the offset `h` the
    // scattered light is the transmitted lobe, and its azimuth is opposite to the viewer's, `γo + π`, to within the little the fibre bends it.
    let fibre = Fibre::new(&FibreParams {
        color: [1.0, 1.0, 1.0],
        eta: 1.05,
        beta_m: 0.1,
        beta_n: 0.1,
        tilt_deg: 0.0,
        ..FibreParams::default()
    });
    for gamma_deg in [-60.0f32, -30.0, 25.0, 50.0] {
        let wo = dir(0.0, gamma_deg);
        let (mut best, mut at) = (0.0f32, 0.0f32);
        for k in 0..1440 {
            let phi = -180.0 + 0.25 * k as f32 + 0.125;
            let f = fibre.eval(wo, dir(0.0, phi)).g;
            if f > best {
                (best, at) = (f, phi);
            }
        }
        let straight = if gamma_deg > 0.0 {
            gamma_deg - 180.0
        } else {
            gamma_deg + 180.0
        };
        assert!(
            (at - straight).abs() < 12.0,
            "γo {gamma_deg}°: the lobe peaks at {at}°, straight on is {straight}°"
        );
    }
}
