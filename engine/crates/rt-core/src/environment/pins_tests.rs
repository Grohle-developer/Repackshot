//! W1: the pins of the environment: their power, their sampling and their determinism.

use super::pins::{edge, Pins};
use super::EnvLight;
use crate::color::Rgb;
use crate::fmath;
use crate::math::Vec3;
use crate::rng::Pcg32;
use crate::scene::{EnvKind, EnvPin, Environment, PinShape};

fn pin(shape: PinShape, az: f32, el: f32, size: [f32; 2], feather: f32, stops: f32) -> EnvPin {
    EnvPin {
        shape,
        az_deg: az,
        el_deg: el,
        size,
        feather,
        stops,
        color: Rgb::WHITE,
    }
}

fn direction(az: f32, el: f32) -> Vec3 {
    let (a, e) = (az.to_radians(), el.to_radians());
    Vec3::new(e.cos() * a.sin(), -e.cos() * a.cos(), e.sin())
}

fn world(pins: Vec<EnvPin>, horizon: f32, strength: f32, rotation: f32) -> Environment {
    Environment {
        kind: EnvKind::Flat,
        horizon,
        strength,
        rotation_deg: rotation,
        pins,
        ..Environment::default()
    }
}

/// `integral(L(d) max(0, d . n)) d omega` over the hemisphere of `n`, by a grid in polar
/// coordinates about `n`, in double precision: not the engine's own integral (rings of the
/// gnomonic plane).
fn illuminance(light: &Pins, n: Vec3, cells: usize) -> f64 {
    let t = if n.z.abs() < 0.9 {
        Vec3::new(0.0, 0.0, 1.0).cross(n).normalize()
    } else {
        Vec3::new(1.0, 0.0, 0.0).cross(n).normalize()
    };
    let b = n.cross(t);
    let mut sum = 0.0f64;
    let (nt, np) = (cells, 2 * cells);
    for i in 0..nt {
        let theta = 0.5 * std::f64::consts::PI * (i as f64 + 0.5) / nt as f64;
        let (s, c) = theta.sin_cos();
        let dtheta = 0.5 * std::f64::consts::PI / nt as f64;
        for j in 0..np {
            let phi = std::f64::consts::TAU * (j as f64 + 0.5) / np as f64;
            let (sp, cp) = phi.sin_cos();
            let d = (t * (s * cp) as f32 + b * (s * sp) as f32 + n * c as f32).normalize();
            let l = f64::from(light.radiance(d).g);
            sum += l * c * s * dtheta * (std::f64::consts::TAU / np as f64);
        }
    }
    sum
}

fn pins_of(list: &[EnvPin], strength: f32) -> Pins {
    Pins::new(list, strength, (0.0, 1.0)).expect("a pin that emits")
}

#[test]
fn a_pins_power_is_what_its_stops_say() {
    // The card that faces a pin gets pi * 2^stops, whatever the shape, the soft edge, the size or the
    // strength: checked by a grid of the hemisphere that is not the engine's own integral.
    let cases = [
        (pin(PinShape::Disc, 20.0, 35.0, [12.0, 0.0], 0.0, 0.0), 1.0),
        (pin(PinShape::Disc, -70.0, 10.0, [25.0, 0.0], 0.6, 1.5), 1.0),
        (pin(PinShape::Disc, 0.0, 85.0, [4.0, 0.0], 0.3, -2.0), 2.0),
        (
            pin(PinShape::Rect, 135.0, 20.0, [40.0, 25.0], 0.0, 0.0),
            1.0,
        ),
        (
            pin(PinShape::Rect, -30.0, 50.0, [60.0, 40.0], 0.5, 2.0),
            0.5,
        ),
        // A strip: a soft box of 90 by 8 degrees.
        (pin(PinShape::Rect, 90.0, 30.0, [90.0, 8.0], 0.4, 1.0), 1.0),
        (pin(PinShape::Rect, 10.0, 60.0, [6.0, 6.0], 0.0, 3.0), 1.0),
    ];
    for (p, strength) in cases {
        let light = pins_of(&[p], strength);
        let n = direction(p.az_deg, p.el_deg);
        let got = illuminance(&light, n, 2048);
        let want = f64::from(strength) * std::f64::consts::PI * 2.0f64.powf(f64::from(p.stops));
        // A hard edge is a step the grid cannot resolve better than a cell of it.
        let tolerance = if p.feather == 0.0 { 8.0e-3 } else { 3.0e-3 };
        assert!(
            (got / want - 1.0).abs() < tolerance,
            "{p:?} strength {strength}: {got} against {want}"
        );
    }
}

#[test]
fn the_colour_is_the_ratio_between_channels_and_the_power_is_of_the_luminance_free_pin() {
    let mut p = pin(PinShape::Disc, 0.0, 40.0, [10.0, 0.0], 0.2, 0.0);
    p.color = Rgb::new(1.2, 1.0, 0.6);
    let light = pins_of(&[p], 1.0);
    let d = direction(0.0, 40.0);
    let c = light.radiance(d);
    assert!((c.r / c.g - 1.2).abs() < 1.0e-5 && (c.b / c.g - 0.6).abs() < 1.0e-5);
}

#[test]
fn the_edge_is_where_the_size_says_and_the_feather_is_a_smoothstep() {
    // A disc of radius 10 degrees with a feather of 0.5: full to 5 degrees, half at 7.5, zero at 10.
    let p = pin(PinShape::Disc, 0.0, 0.0, [10.0, 0.0], 0.5, 0.0);
    let light = pins_of(&[p], 1.0);
    let peak = light.radiance(direction(0.0, 0.0)).g;
    let at = |deg: f32| light.radiance(direction(0.0, deg)).g / peak;
    assert!((at(0.0) - 1.0).abs() < 1.0e-5);
    assert!((at(4.9) - 1.0).abs() < 1.0e-5);
    assert!((at(7.5) - 0.5).abs() < 2.0e-3);
    assert_eq!(at(10.2), 0.0);
    // A hard rectangle of 20 x 10 degrees: its half-width is tan(10 degrees) in the plane.
    let p = pin(PinShape::Rect, 0.0, 0.0, [20.0, 10.0], 0.0, 0.0);
    let light = pins_of(&[p], 1.0);
    // Azimuth 0 faces -Y; the tangent `t` is +X, the horizontal side is the width.
    let toward = |x: f32, z: f32| Vec3::new(x, -1.0, z).normalize();
    assert!(light.radiance(toward(0.17, 0.0)).g > 0.0);
    assert_eq!(light.radiance(toward(0.18, 0.0)).g, 0.0);
    assert!(light.radiance(toward(0.0, 0.0874)).g > 0.0);
    assert_eq!(light.radiance(toward(0.0, 0.0884)).g, 0.0);
    // Behind it, nothing.
    assert_eq!(light.radiance(Vec3::new(0.0, 1.0, 0.0)).g, 0.0);
    // edge() is the same smoothstep.
    assert_eq!(edge(0.5, 0.0), 1.0);
    assert_eq!(edge(1.5, 0.0), 0.0);
    assert!((edge(0.75, 0.5) - 0.5).abs() < 1.0e-6);
}

#[test]
fn the_rotation_turns_the_pins_with_the_environment() {
    let p = pin(PinShape::Disc, 0.0, 0.0, [8.0, 0.0], 0.0, 0.0);
    let rot = 90.0f32;
    let turned = Pins::new(&[p], 1.0, fmath::sin_cos(rot.to_radians())).unwrap();
    // The axis (0, -1, 0) turned 90 degrees counter-clockwise seen from above is (+1, 0, 0).
    assert!(turned.radiance(Vec3::new(1.0, 0.0, 0.0)).g > 0.0);
    assert_eq!(turned.radiance(Vec3::new(0.0, -1.0, 0.0)).g, 0.0);
    // Through EnvLight, the sky is not turned.
    let mut env = world(vec![p], 0.0, 1.0, rot);
    env.kind = EnvKind::Sky;
    let sky = EnvLight::new(&env, &[]);
    let base = {
        env.pins.clear();
        EnvLight::new(&env, &[])
    };
    let d = Vec3::new(0.0, -1.0, 0.0);
    assert!(sky.radiance(d).g > base.radiance(d).g);
}

/// The estimator of `integral(L g) d omega` by the environment's own sampling.
fn estimate(light: &EnvLight, g: impl Fn(Vec3) -> f32, n: u32, seed: u64) -> f64 {
    let mut rng = Pcg32::seeded(seed, 7);
    let mut sum = 0.0f64;
    for _ in 0..n {
        let u = (rng.next_f32(), rng.next_f32());
        if let Some((d, pdf)) = light.sample(u) {
            sum += f64::from(light.radiance(d).g * g(d) / pdf);
        }
    }
    sum / f64::from(n)
}

/// The same integral by a grid over the sphere (`z`, `phi`), fine enough for the edges of the test's pins.
fn brute_force(light: &EnvLight, g: impl Fn(Vec3) -> f32, cells: usize) -> f64 {
    let (nz, np) = (cells, 2 * cells);
    let mut sum = 0.0f64;
    for i in 0..nz {
        let z = 1.0 - 2.0 * (i as f64 + 0.5) / nz as f64;
        let r = (1.0 - z * z).sqrt();
        for j in 0..np {
            let phi = std::f64::consts::TAU * (j as f64 + 0.5) / np as f64;
            let d = Vec3::new((r * phi.cos()) as f32, (r * phi.sin()) as f32, z as f32);
            sum += f64::from(light.radiance(d).g * g(d));
        }
    }
    sum * (4.0 * std::f64::consts::PI) / (nz * np) as f64
}

#[test]
fn the_mixture_is_unbiased_and_its_pdf_is_the_density_of_its_samples() {
    // A dim dome and three pins: a small hot disc, a big soft one, a strip, turned by 30 degrees.
    let pins = vec![
        pin(PinShape::Disc, 35.0, 30.0, [5.0, 0.0], 0.2, 3.0),
        pin(PinShape::Disc, -110.0, 55.0, [30.0, 0.0], 0.8, 0.5),
        pin(PinShape::Rect, 170.0, 10.0, [80.0, 6.0], 0.3, 1.0),
    ];
    let light = EnvLight::new(&world(pins, 0.2, 1.0, 30.0), &[]);
    let g = |d: Vec3| 0.15 + d.dot(Vec3::new(0.3, -0.5, 0.8).normalize()).max(0.0);
    let truth = brute_force(&light, g, 900);
    let got = estimate(&light, g, 1_500_000, 11);
    assert!(
        (got / truth - 1.0).abs() < 8.0e-3,
        "sampled {got} against brute force {truth}"
    );
    // The density integrates to one over the sphere, and a sample's own pdf is the pdf function's.
    let mass = {
        let (nz, np) = (900usize, 1800usize);
        let mut s = 0.0f64;
        for i in 0..nz {
            let z = 1.0 - 2.0 * (i as f64 + 0.5) / nz as f64;
            let r = (1.0 - z * z).sqrt();
            for j in 0..np {
                let phi = std::f64::consts::TAU * (j as f64 + 0.5) / np as f64;
                let d = Vec3::new((r * phi.cos()) as f32, (r * phi.sin()) as f32, z as f32);
                s += f64::from(light.pdf(d));
            }
        }
        s * 4.0 * std::f64::consts::PI / (nz * np) as f64
    };
    assert!((mass - 1.0).abs() < 1.0e-2, "the pdf integrates to {mass}");
    let mut rng = Pcg32::seeded(5, 1);
    for _ in 0..2000 {
        let u = (rng.next_f32(), rng.next_f32());
        let (d, pdf) = light.sample(u).expect("a sample");
        assert!(((light.pdf(d) - pdf) / pdf).abs() < 1.0e-5);
        assert!(light.radiance(d).g > 0.0 || pdf > 0.0);
    }
}

#[test]
fn a_small_hot_pin_is_sampled_steadily() {
    // The variance, not only the mean: the estimate of the light of a 1.5 degree pin that the
    // mixture makes is stable. Ten runs of 2000 samples each stay within 6 % of their mean; the
    // dome's own distribution (smooth in z) would put one sample in a hundred on a pin that small.
    let p = pin(PinShape::Disc, 0.0, 40.0, [1.5, 0.0], 0.0, 4.0);
    let with = EnvLight::new(&world(vec![p], 0.05, 1.0, 0.0), &[]);
    let without = EnvLight::new(&world(vec![], 0.05, 1.0, 0.0), &[]);
    let g = |d: Vec3| d.z.max(0.0);
    let spread = |light: &EnvLight, pinned: bool| {
        let runs: Vec<f64> = (0..10)
            .map(|k| {
                let mut rng = Pcg32::seeded(100 + k, 3);
                let mut sum = 0.0f64;
                for _ in 0..2000 {
                    let u = (rng.next_f32(), rng.next_f32());
                    if let Some((d, pdf)) = light.sample(u) {
                        // The pin's part only, so both are estimating the same quantity.
                        let l = if pinned {
                            light.radiance(d).g - without.radiance(d).g
                        } else {
                            0.0
                        };
                        sum += f64::from(l * g(d) / pdf);
                    }
                }
                sum / 2000.0
            })
            .collect();
        let mean = runs.iter().sum::<f64>() / runs.len() as f64;
        let worst = runs
            .iter()
            .map(|r| (r / mean - 1.0).abs())
            .fold(0.0, f64::max);
        (mean, worst)
    };
    let (mean, worst) = spread(&with, true);
    assert!(mean > 0.0);
    assert!(worst < 0.06, "the runs differ by {worst}");
}

#[test]
fn pins_are_deterministic() {
    let pins = vec![
        pin(PinShape::Disc, 12.0, 33.0, [9.0, 0.0], 0.4, 1.0),
        pin(PinShape::Rect, -80.0, 12.0, [50.0, 10.0], 0.0, 0.5),
    ];
    let a = EnvLight::new(&world(pins.clone(), 0.1, 0.8, 17.0), &[]);
    let b = EnvLight::new(&world(pins, 0.1, 0.8, 17.0), &[]);
    assert_eq!(a, b);
    let mut ra = Pcg32::seeded(9, 9);
    let mut rb = Pcg32::seeded(9, 9);
    for _ in 0..500 {
        let ua = (ra.next_f32(), ra.next_f32());
        let ub = (rb.next_f32(), rb.next_f32());
        assert_eq!(a.sample(ua), b.sample(ub));
    }
}

#[test]
fn without_pins_the_environment_is_what_it_was() {
    let env = world(vec![], 0.3, 1.0, 0.0);
    let light = EnvLight::new(&env, &[]);
    assert!(light.pins().is_none());
    // A pin that does not emit (a zero-radius colour) is no pin.
    let mut dead = pin(PinShape::Disc, 0.0, 0.0, [5.0, 0.0], 0.0, 0.0);
    dead.color = Rgb::BLACK;
    let same = EnvLight::new(&world(vec![dead], 0.3, 1.0, 0.0), &[]);
    assert_eq!(light, same);
    // A black environment with a pin is lit by the pin, and sampled only through it.
    let black = EnvLight::new(
        &world(
            vec![pin(PinShape::Disc, 0.0, 0.0, [5.0, 0.0], 0.0, 0.0)],
            0.0,
            1.0,
            0.0,
        ),
        &[],
    );
    assert!(!black.is_black());
    let (d, pdf) = black.sample((0.4, 0.7)).unwrap();
    assert!(black.radiance(d).g > 0.0 && pdf > 0.0);
}

/// The radiance on the axis and the solid angle of three pins, as the page's `packPins` has them
/// (tests/w1-pins.test.ts pins the same numbers): the two implementations of the integrals agree.
const PINNED_PEAKS: [(f32, f32); 3] = [
    (336.4675, 0.026465628),
    (35.335636, 0.27835777),
    (8.878208, 0.17983446),
];

#[test]
fn the_peaks_and_the_solid_angles_are_the_ones_the_page_computes() {
    let list = [
        pin(PinShape::Disc, 0.0, 30.0, [6.0, 0.0], 0.25, 1.5),
        pin(PinShape::Rect, 40.0, 50.0, [110.0, 16.0], 0.6, 1.5),
        pin(PinShape::Rect, -70.0, 10.0, [30.0, 20.0], 0.0, -1.0),
    ];
    for (i, p) in list.iter().enumerate() {
        let light = pins_of(&[*p], 1.0);
        let peak = light.radiance(direction(p.az_deg, p.el_deg)).g;
        let solid = light.solid_angles()[0];
        eprintln!("PEAK {i}: {peak:?} {solid:?}");
        let (want_peak, want_solid) = PINNED_PEAKS[i];
        assert!(
            (peak / want_peak - 1.0).abs() < 1.0e-4,
            "peak of pin {i}: {peak}"
        );
        assert!(
            (solid / want_solid - 1.0).abs() < 1.0e-4,
            "solid angle of pin {i}: {solid}"
        );
    }
}
