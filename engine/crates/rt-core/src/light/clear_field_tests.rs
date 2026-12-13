//! The clear field (L1): what a camera sees of a light with `LIGHT_FLAG_CLEAR_FIELD`.

use super::*;
use crate::scene::{Environment, Light};

/// A white square or round panel `distance` mm in front of the origin, facing it.
fn panel(kind: LightKind, distance: f32, size: f32, power: f32, flags: u32) -> Light {
    Light {
        kind,
        position: Vec3::new(0.0, 0.0, distance),
        direction: Vec3::new(0.0, 0.0, -1.0),
        up: Vec3::new(0.0, 1.0, 0.0),
        size_x: size,
        size_y: size,
        power,
        flags,
        ..Light::default()
    }
}

fn lights_of(light: Light) -> Lights {
    Lights::new(&Scene {
        lights: vec![light],
        environment: Environment {
            strength: 0.0,
            ..Environment::default()
        },
        ..Scene::default()
    })
}

const SEEN: u32 = LIGHT_FLAG_CAMERA | LIGHT_FLAG_CLEAR_FIELD;

/// The radiance a camera at `origin` sees along `dir`, over the panel's own `base`.
fn seen(lights: &Lights, origin: Vec3, dir: Vec3, base: f32) -> f32 {
    let ray = Ray::new(origin, dir.normalize());
    lights.crossed(&ray, f32::INFINITY, None).g / base
}

/// The panel's own radiance for `power` and `size` (mm), square: `power / (π area_m2)`.
fn radiance(size: f32, power: f32) -> f32 {
    power / (fmath::PI * size * size * 1.0e-6)
}

/// The same for a disk of that diameter.
fn disk_radiance(size: f32, power: f32) -> f32 {
    radiance(size, power) * 4.0 / fmath::PI
}

/// A camera 1800 mm from the origin, `off_axis` degrees from the normal of a panel there,
/// aimed at its centre; the two directions across its aim.
fn camera_at(off_axis: f32) -> (Vec3, Vec3, [Vec3; 2]) {
    let a = off_axis * fmath::DEG_TO_RAD;
    let camera = Vec3::new(1800.0 * a.sin(), 0.0, -1800.0 * a.cos());
    let aim = (Vec3::ZERO - camera).normalize();
    let right = aim.cross(Vec3::new(0.0, 1.0, 0.0)).normalize();
    let up = right.cross(aim).normalize();
    (camera, aim, [right, up])
}

#[test]
fn the_rim_is_half_the_apparent_radius_wide_and_follows_distance() {
    // On axis, a 1000 mm panel at 2000 mm and at 4000 mm: the disc is the panel's inscribed
    // circle (its edge at atan(500 / d)); the weight is 1 a rim inside it, 1/2 half a rim in,
    // 0 at it, and the rim is CLEAR_FIELD_RIM of the apparent radius: half as wide at twice
    // the distance.
    let mut widths = Vec::new();
    for d in [2000.0f32, 4000.0] {
        let power = 5.0;
        let base = radiance(1000.0, power);
        let lights = lights_of(panel(LightKind::Rect, d, 1000.0, power, SEEN));
        let edge = fmath::atan(500.0 / d);
        let rim = CLEAR_FIELD_RIM * edge;
        let at = |theta: f32| {
            let (s, c) = fmath::sin_cos(theta);
            seen(&lights, Vec3::ZERO, Vec3::new(s, 0.0, c), base)
        };
        assert!(at(0.0) > 0.9999, "centre {}", at(0.0));
        assert!(
            at(edge - 1.2 * rim) > 0.995,
            "core {}",
            at(edge - 1.2 * rim)
        );
        let half = at(edge - 0.5 * rim);
        assert!((half - 0.5).abs() < 0.1, "half a rim in: {half}");
        assert!(at(edge * 1.001) == 0.0);
        assert!(at(edge * 0.999) < 0.02, "edge {}", at(edge * 0.999));
        // The angle at which the weight is 1/2 is half a rim from the edge.
        let (mut lo, mut hi) = (edge - rim, edge);
        for _ in 0..40 {
            let mid = 0.5 * (lo + hi);
            if at(mid) > 0.5 {
                lo = mid;
            } else {
                hi = mid;
            }
        }
        widths.push(edge - 0.5 * (lo + hi));
    }
    let expected = 0.5 * CLEAR_FIELD_RIM * fmath::atan(0.25);
    assert!((widths[0] - expected).abs() < 0.002, "{widths:?}");
    assert!((widths[1] / widths[0] - 0.5).abs() < 0.1, "{widths:?}");
}

#[test]
fn no_corner_or_edge_of_the_panel_is_seen() {
    // The disc is inside the panel: along the middle of an edge and in every corner the camera
    // sees nothing, where the panel (without the flag) is at full radiance.
    let (d, size, power) = (1500.0, 1200.0, 8.0);
    let base = radiance(size, power);
    let clear = lights_of(panel(LightKind::Rect, d, size, power, SEEN));
    let hard = lights_of(panel(LightKind::Rect, d, size, power, LIGHT_FLAG_CAMERA));
    for (x, y) in [
        (590.0, 0.0),
        (0.0, -590.0),
        (590.0, 590.0),
        (-590.0, 590.0),
        (-590.0, -590.0),
    ] {
        let ray = Vec3::new(x, y, d);
        assert!((seen(&hard, Vec3::ZERO, ray, base) - 1.0).abs() < 1.0e-5);
        let w = seen(&clear, Vec3::ZERO, ray, base);
        assert!(w < 1.0e-3, "{x} {y}: {w}");
    }
    // The middle of the picture is the panel's own radiance.
    let centre = seen(&clear, Vec3::ZERO, Vec3::new(0.0, 0.0, d), base);
    assert!((centre - 1.0).abs() < 1.0e-5);
}

#[test]
fn the_gradient_across_the_rim_stays_below_a_threshold_from_any_side() {
    // A 1200 mm panel and a 600 mm disk seen on axis and from 45°, 70° and 85° off it (the
    // camera on a circle round the panel's centre, aimed at it): the weight changes by at most
    // 0.1 between rays 0.02° apart, over the whole panel and the rest of the picture, and is
    // never above 1 or below 0. A hard edge would jump by 1.
    let step = 0.02f32 * fmath::DEG_TO_RAD;
    for kind in [LightKind::Rect, LightKind::Disk] {
        let size = if kind == LightKind::Rect {
            1200.0
        } else {
            600.0
        };
        let lights = lights_of(panel(kind, 0.0, size, 5.0, SEEN));
        let base = if kind == LightKind::Rect {
            radiance(size, 5.0)
        } else {
            disk_radiance(size, 5.0)
        };
        for off_axis in [0.0f32, 45.0, 70.0, 85.0] {
            let (camera, aim, across) = camera_at(off_axis);
            for along in across {
                let (mut previous, mut worst, mut peak) = (0.0f32, 0.0f32, 0.0f32);
                let mut theta = -0.9f32;
                let mut first = true;
                while theta < 0.9 {
                    let dir = (aim * theta.cos() + along * theta.sin()).normalize();
                    let w = lights
                        .crossed(&Ray::new(camera, dir), f32::INFINITY, None)
                        .g
                        / base;
                    assert!((0.0..=1.0 + 1.0e-4).contains(&w), "{w}");
                    if !first {
                        worst = worst.max((w - previous).abs());
                    }
                    first = false;
                    peak = peak.max(w);
                    previous = w;
                    theta += step;
                }
                assert!(
                    worst < 0.1,
                    "{kind:?} at {off_axis}°: a step of {worst} (peak {peak})"
                );
                // The light is seen: never a hole for a panel in front of the camera.
                if off_axis < 80.0 {
                    assert!(peak > 0.5, "{kind:?} at {off_axis}°: peak {peak}");
                }
            }
        }
    }
}

#[test]
fn seen_from_the_side_it_gets_dimmer_and_softer_never_sharper() {
    // The same panel at the same distance: the brightest the camera sees falls as the panel
    // turns (its disc is narrower in angle than its rim), positive until it is edge on.
    let base = radiance(1200.0, 5.0);
    let lights = lights_of(panel(LightKind::Rect, 0.0, 1200.0, 5.0, SEEN));
    let mut last = 2.0f32;
    for off_axis in [0.0f32, 30.0, 60.0, 80.0, 88.0] {
        let (camera, aim, _) = camera_at(off_axis);
        let w = lights
            .crossed(&Ray::new(camera, aim), f32::INFINITY, None)
            .g
            / base;
        assert!(
            w > 0.0 && w <= last + 1.0e-4,
            "{off_axis}: {w} after {last}"
        );
        last = w;
    }
}

#[test]
fn the_radiance_the_camera_sees_is_bounded() {
    // A tiny, very powerful light: its panel radiance is far above the bound, the camera sees
    // at most CLEAR_FIELD_MAX_RADIANCE of luminance; a dim light is seen as it is.
    let size = 100.0;
    let forward = Ray::new(Vec3::ZERO, Vec3::new(0.0, 0.0, 1.0));
    let strong = lights_of(panel(LightKind::Disk, 1000.0, size, 1.0e5, SEEN));
    assert!(disk_radiance(size, 1.0e5) > 100.0 * CLEAR_FIELD_MAX_RADIANCE);
    let seen_strong = strong.crossed(&forward, f32::INFINITY, None).luminance();
    assert!(seen_strong <= CLEAR_FIELD_MAX_RADIANCE * 1.001 && seen_strong > 0.0);
    let dim = lights_of(panel(LightKind::Disk, 1000.0, size, 0.05, SEEN));
    let seen_dim = dim.crossed(&forward, f32::INFINITY, None).g;
    assert!(seen_dim > 0.0 && seen_dim <= disk_radiance(size, 0.05) * 1.0001);
    // Without the flag the light is seen at its radiance, bound or not (the file's old look).
    let hard = lights_of(panel(
        LightKind::Disk,
        1000.0,
        size,
        1.0e5,
        LIGHT_FLAG_CAMERA,
    ));
    let seen_hard = hard.crossed(&forward, f32::INFINITY, None).g;
    assert!((seen_hard / disk_radiance(size, 1.0e5) - 1.0).abs() < 1.0e-4);
}

#[test]
fn the_bound_leaves_a_light_below_it_untouched_in_its_core() {
    // A light of 5 units of radiance (below the bound) is seen at all of it where the disc is
    // full: the bound only caps.
    let size = 400.0;
    let base = disk_radiance(size, 20.0);
    assert!(base < CLEAR_FIELD_MAX_RADIANCE && base > 1.0);
    let lights = lights_of(panel(LightKind::Disk, 800.0, size, 20.0, SEEN));
    let w = seen(&lights, Vec3::ZERO, Vec3::new(0.0, 0.0, 1.0), base);
    assert!((w - 1.0).abs() < 1.0e-4, "{w}");
}

#[test]
fn a_tiny_distant_light_is_a_soft_glow_not_a_pixel_hard_dot() {
    // 50 mm at 20 m (0.07° of apparent radius): the rim is the minimum, a quarter of a degree,
    // wider than the light, so it never reaches its full radiance and falls to zero over the
    // rim with no step above 0.15 per 0.01°.
    let base = disk_radiance(50.0, 1.0);
    let lights = lights_of(panel(LightKind::Disk, 20_000.0, 50.0, 1.0, SEEN));
    let mut previous = seen(&lights, Vec3::ZERO, Vec3::new(0.0, 0.0, 1.0), base);
    let centre = previous;
    let mut theta = 0.0f32;
    let mut worst = 0.0f32;
    while theta < 0.4 * fmath::DEG_TO_RAD {
        let (s, c) = fmath::sin_cos(theta);
        let w = seen(&lights, Vec3::ZERO, Vec3::new(s, 0.0, c), base);
        worst = worst.max((previous - w).abs());
        previous = w;
        theta += 0.01 * fmath::DEG_TO_RAD;
    }
    assert!(worst < 0.15, "{worst}");
    assert!(centre < 0.5, "{centre}");
}

#[test]
fn reflections_emission_and_old_files_do_not_change() {
    // The flag changes what the camera sees, nothing else: the light's samples (its emission)
    // and what a BSDF-sampled ray sees are the same with and without it, and a light without
    // it is seen as the full panel.
    let glossy = LIGHT_FLAG_GLOSSY;
    let with = lights_of(panel(LightKind::Rect, 1000.0, 800.0, 4.0, SEEN | glossy));
    let without = lights_of(panel(
        LightKind::Rect,
        1000.0,
        800.0,
        4.0,
        LIGHT_FLAG_CAMERA | glossy,
    ));
    let x = Vec3::new(100.0, -50.0, 0.0);
    let a = with.sample(x, 0.5, (0.3, 0.6)).expect("lit");
    let b = without.sample(x, 0.5, (0.3, 0.6)).expect("lit");
    assert_eq!(a.radiance, b.radiance);
    assert_eq!(a.pdf, b.pdf);
    // The corner is at full radiance for a light without it, black with it; a glossy ray finds
    // the panel (the reflection of a softbox) with its edges in both.
    let corner = Ray::new(Vec3::ZERO, Vec3::new(390.0, 390.0, 1000.0).normalize());
    assert!(without.crossed(&corner, f32::INFINITY, None).g > 0.0);
    assert_eq!(with.crossed(&corner, f32::INFINITY, None), Rgb::BLACK);
    let selection = with.select(x);
    let scattered = Scattered {
        pdf: 1.0,
        from: &selection,
        receiver: crate::light::Receiver::UNKNOWN,
    };
    let r_with = with.crossed(&corner, f32::INFINITY, Some(scattered));
    let r_without = without.crossed(&corner, f32::INFINITY, Some(scattered));
    assert!(r_with.g > 0.0);
    assert_eq!(r_with, r_without);
}

#[test]
fn the_lens_filters_see_the_same_disc() {
    // `camera_light_radiance` (the connection of the lens's filters) and `crossed` agree.
    let lights = lights_of(panel(LightKind::Rect, 1000.0, 800.0, 4.0, SEEN));
    for (x, y) in [(0.0, 0.0), (250.0, 100.0), (360.0, 0.0), (390.0, 390.0)] {
        let ray = Ray::new(Vec3::ZERO, Vec3::new(x, y, 1000.0).normalize());
        let a = lights.crossed(&ray, f32::INFINITY, None);
        let b = lights.camera_light_radiance(0, &ray, f32::INFINITY);
        assert_eq!(a, b, "{x} {y}");
    }
}

#[test]
fn the_flag_alone_without_camera_shows_nothing() {
    // A clear field is the way a camera light looks: without `camera` the light is not seen.
    let lights = lights_of(panel(
        LightKind::Rect,
        1000.0,
        800.0,
        4.0,
        LIGHT_FLAG_CLEAR_FIELD,
    ));
    let ray = Ray::new(Vec3::ZERO, Vec3::new(0.0, 0.0, 1.0));
    assert_eq!(lights.crossed(&ray, f32::INFINITY, None), Rgb::BLACK);
    assert!(!lights.any_camera_visible());
}
