//! The portals' sampling on its own: the measure of the rectified parameterisation, the light
//! through a portal against the closed form of a rectangle's solid angle, and the density of the
//! directions drawn against [`Portals::pdf`] (an estimator that divides by it is unbiased).

use super::*;
use crate::rng::Pcg32;

/// A 1600 × 1200 mm window in the plane `y = 0`, its corner at `(-800, 0, 800)`, facing `+y` (the
/// room is at `y > 0`).
fn window() -> Portal {
    Portal {
        corner: Vec3::new(800.0, 0.0, 800.0),
        u: Vec3::new(-1600.0, 0.0, 0.0),
        v: Vec3::new(0.0, 0.0, 1200.0),
    }
}

fn uniform(_: Vec3) -> Rgb {
    Rgb::WHITE
}

/// A sky brighter towards the zenith and towards `-x`, nothing below the horizon.
fn sky(d: Vec3) -> Rgb {
    if d.z <= 0.0 {
        Rgb::BLACK
    } else {
        Rgb::splat(0.2 + 2.0 * d.z + (0.5 - 0.5 * d.x).powi(3))
    }
}

/// Solid angle of the rectangle `[x0, x1] × [y0, y1]` of a plane at distance `d`, seen from the
/// origin of its coordinates (the closed form by corners).
fn rect_solid_angle(x0: f64, x1: f64, y0: f64, y1: f64, d: f64) -> f64 {
    let corner = |x: f64, y: f64| (x * y / (d * (x * x + y * y + d * d).sqrt())).atan();
    corner(x1, y1) - corner(x0, y1) - corner(x1, y0) + corner(x0, y0)
}

#[test]
fn the_rectified_measure_covers_the_hemisphere() {
    // Σ J Δ² over every cell is the solid angle of the half sphere, 2π (to the midpoint rule's
    // accuracy).
    let mut sum = 0.0f64;
    for b in 0..RESOLUTION {
        for a in 0..RESOLUTION {
            let d = direction_of(angle_of(a as f32 + 0.5), angle_of(b as f32 + 0.5));
            sum += f64::from(jacobian(d.x, d.y, d.z) * CELL * CELL);
        }
    }
    let want = 2.0 * std::f64::consts::PI;
    assert!((sum / want - 1.0).abs() < 5.0e-3, "{sum} vs {want}");
}

#[test]
fn the_light_through_a_portal_is_its_solid_angle_under_a_uniform_sky() {
    let portals = Portals::new(&[window()], uniform).expect("a portal");
    for p in [
        Vec3::new(0.0, 1500.0, 1400.0),
        Vec3::new(1200.0, 400.0, 300.0),
        Vec3::new(-300.0, 3000.0, 2500.0),
        Vec3::new(0.0, 20.0, 1400.0),
    ] {
        // In the portal's frame (x along -X, y along Z, the room at z < 0): the point at distance
        // `p.y`, the window from its corner.
        let (px, py, d) = (
            f64::from(800.0 - p.x),
            f64::from(p.z - 800.0),
            f64::from(p.y),
        );
        let want = rect_solid_angle(-px, 1600.0 - px, -py, 1200.0 - py, d);
        let got = f64::from(portals.total(p) * CELL * CELL);
        assert!((got / want - 1.0).abs() < 0.01, "{p:?}: {got} vs {want}");
    }
    // From outside, and from the plane, nothing.
    assert_eq!(portals.total(Vec3::new(0.0, -500.0, 1400.0)), 0.0);
    assert_eq!(portals.total(Vec3::new(0.0, 0.0, 1400.0)), 0.0);
}

/// Mean of `f(w) / pdf(w)` over `n` directions drawn from `p`, and how many had no density.
fn estimate(portals: &Portals, p: Vec3, n: u32, f: impl Fn(Vec3) -> f64) -> (f64, u32) {
    let mut rng = Pcg32::seeded(7, 3);
    let (mut sum, mut lost) = (0.0f64, 0u32);
    for _ in 0..n {
        let u = (rng.next_f32(), rng.next_f32());
        match portals.sample(p, u) {
            Some(w) => {
                let pdf = portals.pdf(p, w);
                assert!(pdf > 0.0, "a direction drawn has a density: {w:?}");
                sum += f(w) / f64::from(pdf);
            }
            None => lost += 1,
        }
    }
    (sum / f64::from(n), lost)
}

/// The radiance of `sky` through `portal` seen from `p`, by quadrature over the portal's area.
fn through_by_area(portal: &Portal, p: Vec3, sky: impl Fn(Vec3) -> Rgb) -> f64 {
    let n = 400;
    let normal = portal.u.cross(portal.v).normalize();
    let area = f64::from(portal.u.cross(portal.v).length());
    let mut sum = 0.0f64;
    for i in 0..n {
        for j in 0..n {
            let q = portal.corner
                + portal.u * ((i as f32 + 0.5) / n as f32)
                + portal.v * ((j as f32 + 0.5) / n as f32);
            let to = q - p;
            let d2 = f64::from(to.length_squared());
            let w = to.normalize();
            let cos = f64::from(w.dot(normal).abs());
            sum += f64::from(sky(w).luminance()) * cos / d2;
        }
    }
    sum * area / f64::from(n * n)
}

#[test]
fn directions_drawn_through_a_portal_have_the_density_it_reports() {
    // Dividing by the density gives back the light through the window, under a uniform sky and
    // under a sky that varies (to the accuracy of the cells: the density is piecewise constant).
    let portal = window();
    for (name, f) in [("uniform", uniform as fn(Vec3) -> Rgb), ("sky", sky)] {
        let portals = Portals::new(&[portal], f).expect("a portal");
        for p in [
            Vec3::new(0.0, 1500.0, 1400.0),
            Vec3::new(1500.0, 600.0, 200.0),
        ] {
            let want = through_by_area(&portal, p, f);
            let (got, lost) = estimate(&portals, p, 200_000, |w| f64::from(f(w).luminance()));
            assert!(lost == 0, "{name} {p:?}: {lost} samples lost");
            assert!(
                (got / want - 1.0).abs() < 0.01,
                "{name} {p:?}: {got} vs {want}"
            );
        }
    }
}

#[test]
fn the_density_integrates_to_one_and_is_zero_off_the_portal() {
    let portals = Portals::new(&[window()], sky).expect("a portal");
    let p = Vec3::new(300.0, 900.0, 1000.0);
    // ∫ pdf dω over the sphere, by uniform directions.
    let mut rng = Pcg32::seeded(3, 1);
    let n = 400_000;
    let mut sum = 0.0f64;
    for _ in 0..n {
        let z = 1.0 - 2.0 * rng.next_f32();
        let phi = fmath::TAU * rng.next_f32();
        let r = (1.0 - z * z).max(0.0).sqrt();
        let (s, c) = fmath::sin_cos(phi);
        sum += f64::from(portals.pdf(p, Vec3::new(r * c, r * s, z)));
    }
    let integral = sum * 4.0 * std::f64::consts::PI / f64::from(n);
    assert!((integral - 1.0).abs() < 0.02, "{integral}");
    // Into the room, along the wall and beside the window: nothing.
    assert_eq!(portals.pdf(p, Vec3::new(0.0, 1.0, 0.0)), 0.0);
    assert_eq!(portals.pdf(p, Vec3::new(1.0, 0.0, 0.0)), 0.0);
    let beside = (Vec3::new(2500.0, 0.0, 1400.0) - p).normalize();
    assert_eq!(portals.pdf(p, beside), 0.0);
    let through = (Vec3::new(0.0, 0.0, 1400.0) - p).normalize();
    assert!(portals.pdf(p, through) > 0.0);
}

#[test]
fn two_portals_share_the_samples_by_their_light() {
    // A second window in the side wall `x = 2000` (the room at x < 2000), half as tall.
    let side = Portal {
        corner: Vec3::new(2000.0, 500.0, 900.0),
        u: Vec3::new(0.0, 0.0, 600.0),
        v: Vec3::new(0.0, 1000.0, 0.0),
    };
    assert!(side.u.cross(side.v).x < 0.0, "it faces the room");
    let portals = Portals::new(&[window(), side], sky).expect("two portals");
    assert_eq!(portals.len(), 2);
    let p = Vec3::new(500.0, 1200.0, 900.0);
    let want = through_by_area(&window(), p, sky) + through_by_area(&side, p, sky);
    let (got, lost) = estimate(&portals, p, 200_000, |w| f64::from(sky(w).luminance()));
    assert_eq!(lost, 0);
    assert!((got / want - 1.0).abs() < 0.01, "{got} vs {want}");
}

#[test]
fn degenerate_and_dark_portals_are_left_out() {
    let flat = Portal {
        corner: Vec3::ZERO,
        u: Vec3::new(1000.0, 0.0, 0.0),
        v: Vec3::new(2000.0, 0.0, 0.0),
    };
    assert!(Portals::new(&[flat], uniform).is_none());
    // A hatch in a floor, `u × v` up: the room is above, the outside below, where the sky is
    // black.
    let hatch = Portal {
        corner: Vec3::ZERO,
        u: Vec3::new(1000.0, 0.0, 0.0),
        v: Vec3::new(0.0, 1000.0, 0.0),
    };
    assert!(hatch.u.cross(hatch.v).z > 0.0);
    assert!(Portals::new(&[hatch], sky).is_none());
    let mut many = vec![window(); MAX_SAMPLED + 3];
    many[0] = flat;
    assert_eq!(
        Portals::new(&many, uniform).map(|p| p.len()),
        Some(MAX_SAMPLED)
    );
}
