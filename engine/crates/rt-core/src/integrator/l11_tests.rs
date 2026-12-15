//! L11: a light's profile and gobo through the integrator, and the flags that cut a light.

use super::tests::{
    black_world, box_mesh, film_mean, floor_quad, lambert, mean_where, ortho_down, render,
    render_tweaked, settings,
};
use super::*;
use crate::example::l11_gobo_mask;
use crate::geometry::INSTANCE_NO_CAMERA;
use crate::image::Film;
use crate::light::Techniques;
use crate::render::TileRect;
use crate::scene::{
    Geometry, Gobo, Instance, Light, LightKind, LightShape, Material, Transform, LIGHT_FLAG_GLOSSY,
};
use crate::texture::TextureImage;
use std::sync::Arc;

fn white_mask() -> TextureImage {
    TextureImage::new(
        64,
        64,
        1,
        crate::texture::image::COLOR_LINEAR,
        vec![255; 4096],
    )
    .expect("a valid mask")
}

fn plastic() -> Material {
    Material {
        base_color: Rgb::splat(0.6),
        roughness: 0.3,
        ior: 1.5,
        ..Material::default()
    }
}

/// A floor under a panel 400 mm above it, seen from above by an orthographic camera 8 x 8
/// pixels wide (`width` mm of floor), direct light only. Instance 0 is the floor.
fn floor_under(light: Light, shape: Option<LightShape>, width: f32) -> Scene {
    let mut scene = Scene {
        camera: ortho_down(0.0, 0.0, width),
        materials: vec![plastic()],
        geometry: Geometry::new(
            vec![floor_quad(3000.0)],
            vec![Instance::new(0, Transform::IDENTITY, 0)],
        )
        .expect("geometry"),
        lights: vec![light],
        environment: black_world(),
        render: settings(8, 8),
        images: vec![Arc::new(l11_gobo_mask()), Arc::new(white_mask())],
        light_shapes: shape.map(|s| vec![s]),
        ..Scene::default()
    };
    scene.render.max_depth = 1;
    scene
}

fn panel_above(power: f32) -> Light {
    Light {
        kind: LightKind::Rect,
        position: Vec3::new(0.0, 0.0, 400.0),
        direction: Vec3::new(0.0, 0.0, -1.0),
        up: Vec3::new(0.0, 1.0, 0.0),
        size_x: 120.0,
        size_y: 120.0,
        power,
        flags: LIGHT_FLAG_GLOSSY,
        ..Light::default()
    }
}

fn spot_above(power: f32) -> Light {
    Light {
        kind: LightKind::Spot,
        position: Vec3::new(0.0, 0.0, 400.0),
        direction: Vec3::new(0.0, 0.0, -1.0),
        up: Vec3::new(0.0, 1.0, 0.0),
        size_x: 30.0,
        size_y: 30.0,
        power,
        spread_deg: 60.0,
        angle_deg: 0.0,
        flags: LIGHT_FLAG_GLOSSY,
        ..Light::default()
    }
}

fn gobo(image: u32, fov_deg: f32) -> LightShape {
    LightShape {
        gobo: Some(Gobo {
            image,
            fov_deg,
            depth: 0.0,
            rotation_deg: 0.0,
            blur: 0.0,
        }),
        ..LightShape::default()
    }
}

#[test]
fn a_gobo_on_a_spot_lights_the_floor_with_the_mean_of_its_mask() {
    // The whole window of the pattern on the floor (a camera wide enough to see all of it): what
    // the floor gets through the holes is the mean of the mask times what it gets through the open
    // window, and the pattern is on the floor (the holes are bright, the plate is dark).
    let width = 2.0 * 400.0 * (15.0f32).to_radians().tan() * 0.98;
    let mut holes = floor_under(spot_above(30.0), Some(gobo(0, 30.0)), width);
    let mut open = floor_under(spot_above(30.0), Some(gobo(1, 30.0)), width);
    for s in [&mut holes, &mut open] {
        s.render = settings(32, 32);
        s.render.max_depth = 1;
    }
    let (h, o) = (render(&holes, 64), render(&open, 64));
    let (mh, mo) = (
        mean_where(&h, 1, |_, _| true),
        mean_where(&o, 1, |_, _| true),
    );
    assert!(mo > 0.0);
    let want = {
        let image = l11_gobo_mask();
        let p = image.pixels();
        p.iter().map(|&v| f64::from(v)).sum::<f64>() / (255.0 * p.len() as f64)
    };
    assert!(
        (mh / mo / want - 1.0).abs() < 0.06,
        "{} vs the mask's mean {want}",
        mh / mo
    );
    // Contrast: the brightest pixels are lit through holes, the darkest are the plate.
    let px = h.resolve();
    let (mut lo, mut hi) = (f32::MAX, 0.0f32);
    for i in (1..px.len()).step_by(3) {
        lo = lo.min(px[i]);
        hi = hi.max(px[i]);
    }
    assert!(
        hi > 0.0 && lo < 0.25 * hi,
        "the pattern is projected: {lo} .. {hi}"
    );
}

#[test]
fn a_gobo_turns_and_softens() {
    let width = 2.0 * 400.0 * (15.0f32).to_radians().tan() * 0.98;
    let pic = |shape: LightShape| {
        let mut s = floor_under(spot_above(30.0), Some(shape), width);
        s.render = settings(16, 16);
        s.render.max_depth = 1;
        render(&s, 32).resolve()
    };
    let plain = pic(gobo(0, 30.0));
    let mut turned = gobo(0, 30.0);
    turned.gobo.as_mut().expect("a gobo").rotation_deg = 90.0;
    let rotated = pic(turned);
    assert_ne!(plain, rotated, "a quarter turn moves the holes");
    // The mask has the symmetry of its grid: a quarter turn of a square window is the same picture
    // up to where its holes fall, so the total light is the same.
    let sum = |p: &[f32]| p.iter().map(|&v| f64::from(v)).sum::<f64>();
    assert!((sum(&plain) / sum(&rotated) - 1.0).abs() < 0.05);
    // Blur spreads the pattern: the same light in less contrast.
    let mut soft = gobo(0, 30.0);
    soft.gobo.as_mut().expect("a gobo").blur = 1.0;
    let blurred = pic(soft);
    let spread = |p: &[f32]| {
        let g: Vec<f64> = p.iter().skip(1).step_by(3).map(|&v| f64::from(v)).collect();
        let m = g.iter().sum::<f64>() / g.len() as f64;
        (g.iter().map(|v| (v - m) * (v - m)).sum::<f64>() / g.len() as f64).sqrt() / m
    };
    assert!(
        spread(&blurred) < 0.7 * spread(&plain),
        "{} vs {}",
        spread(&blurred),
        spread(&plain)
    );
}

/// A flag (instance 1, a slab 140 mm square 150 mm above the floor) between the panel and the
/// floor of [`floor_under`]; hidden to the camera or not.
fn flagged(hidden: bool, flag: bool) -> Scene {
    let mut scene = floor_under(panel_above(30.0), None, 500.0);
    scene.render = settings(16, 16);
    scene.render.max_depth = 1;
    if flag {
        scene.materials.push(lambert(1.0));
        let mut instance = Instance::new(1, Transform::IDENTITY, 1);
        if hidden {
            instance.flags = INSTANCE_NO_CAMERA;
        }
        scene.geometry = Geometry::new(
            vec![
                floor_quad(3000.0),
                box_mesh(Vec3::new(-70.0, -70.0, 150.0), Vec3::new(70.0, 70.0, 156.0)),
            ],
            vec![Instance::new(0, Transform::IDENTITY, 0), instance],
        )
        .expect("geometry");
    }
    scene
}

#[test]
fn a_flag_blocks_the_light() {
    // The middle of the picture, under the flag; and a corner, out of its shadow.
    let centre = |f: &Film| mean_where(f, 1, |x, y| (6..10).contains(&x) && (6..10).contains(&y));
    let corner = |f: &Film| mean_where(f, 1, |x, y| x < 2 && y < 2);
    let open = render(&flagged(false, false), 256);
    assert!(centre(&open) > 0.0 && corner(&open) > 0.0);
    // Hidden to the camera: the floor shows, in the shadow of the flag, and the rest is as before.
    let cut = render(&flagged(true, true), 256);
    assert!(
        centre(&cut) < 0.02 * centre(&open),
        "{} vs {}",
        centre(&cut),
        centre(&open)
    );
    assert!((corner(&cut) / corner(&open) - 1.0).abs() < 0.02);
    // Not hidden: the camera sees the flag's top, lit and white, so the flag is what blocks and
    // the hiding is what shows the floor.
    let seen = render(&flagged(false, true), 256);
    assert!(
        centre(&seen) > 2.0 * centre(&open),
        "{} vs {}",
        centre(&seen),
        centre(&open)
    );
}

#[test]
fn a_flag_cuts_the_light_whichever_technique_finds_it() {
    // A metal floor under the panel and a flag between them: next-event estimation alone and BSDF
    // sampling alone (the reflected ray finds the panel, or the flag) agree on the shadow.
    let mut scene = flagged(true, true);
    scene.materials[0] = Material {
        base_color: Rgb::splat(0.9),
        metallic: 1.0,
        roughness: 0.35,
        ..Material::default()
    };
    let tile = TileRect {
        x: 0,
        y: 0,
        w: 16,
        h: 16,
    };
    let m = |techniques| {
        film_mean(&render_tweaked(&scene, tile, 2048, |l| {
            l.techniques = techniques;
            l.per_point = true;
        }))
    };
    let (both, lights, bsdf) = (
        m(Techniques::Mis),
        m(Techniques::LightsOnly),
        m(Techniques::BsdfOnly),
    );
    assert!(both > 0.001);
    assert!((lights / both - 1.0).abs() < 0.03, "{lights} vs {both}");
    assert!((bsdf / both - 1.0).abs() < 0.03, "{bsdf} vs {both}");
}

#[test]
fn the_profile_and_the_gobo_agree_between_the_techniques() {
    // MIS stays consistent: light sampling alone, BSDF sampling alone and both weighted converge
    // to the same image under a feathered, hot, barn-doored, gridded panel, and under a spot
    // with a gobo (a glossy floor, so that the rays that find the light are BSDF-sampled).
    let shaped = LightShape {
        edge: 0.4,
        hot: 0.5,
        barn_deg: 50.0,
        barn_soft: 0.4,
        grid_deg: 70.0,
        ..LightShape::default()
    };
    let tile = TileRect {
        x: 0,
        y: 0,
        w: 8,
        h: 8,
    };
    for (light, shape, width) in [
        (panel_above(30.0), shaped, 700.0),
        (
            Light {
                size_x: 120.0,
                ..spot_above(30.0)
            },
            gobo(0, 30.0),
            2.0 * 400.0 * (15.0f32).to_radians().tan(),
        ),
    ] {
        let mut scene = floor_under(light, Some(shape), width);
        scene.materials[0] = Material {
            base_color: Rgb::splat(0.7),
            metallic: 0.0,
            roughness: 0.2,
            ior: 1.5,
            ..Material::default()
        };
        let m = |techniques| {
            film_mean(&render_tweaked(&scene, tile, 4096, |l| {
                l.techniques = techniques;
                l.per_point = true;
            }))
        };
        let (both, lights, bsdf) = (
            m(Techniques::Mis),
            m(Techniques::LightsOnly),
            m(Techniques::BsdfOnly),
        );
        assert!(both > 0.001);
        assert!(
            (lights / both - 1.0).abs() < 0.02,
            "lights {lights} vs MIS {both} ({})",
            scene.lights[0].size_x
        );
        assert!(
            (bsdf / both - 1.0).abs() < 0.02,
            "BSDF {bsdf} vs MIS {both} ({})",
            scene.lights[0].size_x
        );
    }
}

#[test]
fn the_camera_sees_the_gobo_through_the_panel() {
    // A camera looking at a camera-visible panel sees the same factor a floor does: with a gobo of
    // round holes in front of it, the panel is a pattern of lit and dark.
    let mut scene = floor_under(
        Light {
            position: Vec3::new(0.0, 0.0, 100.0),
            direction: Vec3::new(0.0, 0.0, 1.0),
            size_x: 600.0,
            size_y: 600.0,
            flags: LIGHT_FLAG_GLOSSY | crate::scene::LIGHT_FLAG_CAMERA,
            ..panel_above(30.0)
        },
        Some(gobo(0, 90.0)),
        100.0,
    );
    // The camera, from above, looks at the back of nothing: turn it to see the panel's face.
    scene.camera = crate::scene::Camera {
        position: Vec3::new(0.0, 0.0, 1000.0),
        target: Vec3::new(0.0, 0.0, 100.0),
        up: Vec3::new(0.0, 1.0, 0.0),
        focal_mm: 50.0,
        sensor_mm: 36.0,
        ..crate::scene::Camera::default()
    };
    scene.render = settings(32, 32);
    let film = render(&scene, 4);
    let px = film.resolve();
    let (mut lo, mut hi) = (f32::MAX, 0.0f32);
    for i in (1..px.len()).step_by(3) {
        lo = lo.min(px[i]);
        hi = hi.max(px[i]);
    }
    assert!(hi > 0.0 && lo == 0.0, "the panel shows holes: {lo} .. {hi}");
}

#[test]
fn a_shaped_scene_is_the_same_bits_twice() {
    let scene = crate::example::l11_scene();
    let a = render(&scene, 8).resolve();
    let b = render(&scene, 8).resolve();
    assert_eq!(a, b);
}

#[test]
fn a_camera_hidden_flag_contributes_nothing_to_pixels_outside_its_shadow() {
    // Direct light only: where the flag's shadow does not fall, the picture with the hidden flag is the
    // picture without it, pixel for pixel (camera rays do not see the flag, and a ray that misses it is
    // not changed); inside its shadow the floor is darker, and nothing of the flag shows.
    let open = render(&flagged(false, false), 64).resolve();
    let cut = render(&flagged(true, true), 64).resolve();
    let (mut same, mut darker) = (0, 0);
    for y in 0..16usize {
        for x in 0..16usize {
            let i = (y * 16 + x) * 3 + 1;
            if x < 2 || y < 2 || x >= 14 || y >= 14 {
                assert_eq!(open[i], cut[i], "outside the shadow ({x}, {y})");
                same += 1;
            } else if cut[i] < 0.5 * open[i] {
                darker += 1;
            }
        }
    }
    assert!(same > 0 && darker > 0, "{same} {darker}");
}
