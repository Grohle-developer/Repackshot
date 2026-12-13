//! Motion blur (N5) through the renderer: a part crossing the frame during the exposure blurs
//! into a streak as long as its motion and keeps its energy; a still frame, and a shutter of
//! zero, are bit for bit what they were; the camera's motion blurs the background; the same
//! bits whatever the tiles; the RSB section; the emitters stay put.

use super::*;
use crate::color::Rgb;
use crate::geometry::{Geometry, Instance, Mesh, Transform};
use crate::math::Vec3;
use crate::scene::{
    Camera, Environment, Light, LightKind, Material, RenderSettings, BACKGROUND_COLOR,
};
use crate::shutter::{CameraPose, FrameMotion};

const W: u32 = 128;
const H: u32 = 16;
/// Millimetres per pixel at the plane the bars are in: 50 mm lens, 36 mm sensor, 1000 mm away,
/// 128 pixels across.
const MM_PER_PX: f32 = 720.0 / W as f32;

/// A tall quad in the plane y = 0, `width` wide, centred on the origin.
fn bar(width: f32) -> Mesh {
    let (x, z) = (width / 2.0, 2000.0);
    Mesh::new(
        &[
            Vec3::new(-x, 0.0, -z),
            Vec3::new(x, 0.0, -z),
            Vec3::new(x, 0.0, z),
            Vec3::new(-x, 0.0, z),
        ],
        &[],
        &[0, 1, 2, 0, 2, 3],
        0,
    )
    .expect("valid")
}

/// Black bars on a white background (the radiance of what escapes is 1, of a bar 0): the camera
/// looks along +Y from 1000 mm in front of them.
fn bars_scene(instances: Vec<Instance>) -> Scene {
    Scene {
        camera: Camera {
            position: Vec3::new(0.0, -1000.0, 0.0),
            target: Vec3::ZERO,
            focal_mm: 50.0,
            sensor_mm: 36.0,
            ..Camera::default()
        },
        materials: vec![Material {
            base_color: Rgb::BLACK,
            ior: 1.0,
            ..Material::default()
        }],
        geometry: Geometry::new(vec![bar(2.0 * MM_PER_PX)], instances).expect("valid"),
        lights: vec![Light {
            kind: LightKind::Sun,
            direction: Vec3::new(0.0, 1.0, 0.0),
            power: 1.0,
            angle_deg: 0.0,
            ..Light::default()
        }],
        environment: Environment {
            strength: 0.0,
            background_color: Rgb::splat(1.0),
            background_mode: BACKGROUND_COLOR,
            ..Environment::default()
        },
        render: RenderSettings {
            width: W,
            height: H,
            seed: 7,
            ..RenderSettings::default()
        },
        ..Scene::default()
    }
}

fn at_x(mm: f32) -> Transform {
    Transform::translation(Vec3::new(mm, 0.0, 0.0))
}

/// The film of `scene` at `samples` per pixel, in tiles of `tile` pixels.
fn film_of(scene: &Scene, samples: u32, tile: u32) -> Vec<f32> {
    let prepared = Prepared::new(scene);
    let mut film = Film::new(W, H);
    for rect in tile_grid(W, H, tile) {
        for sample in 0..samples {
            render_tile_prepared(scene, &prepared, rect, sample, &mut film, Isa::detect());
        }
    }
    film.resolve()
}

/// The darkness (1 minus the red value) of each column, the mean of its rows.
fn darkness(film: &[f32]) -> Vec<f32> {
    (0..W as usize)
        .map(|x| {
            (0..H as usize)
                .map(|y| 1.0 - film[(y * W as usize + x) * 3])
                .sum::<f32>()
                / H as f32
        })
        .collect()
}

fn with_motion(mut scene: Scene, motion: FrameMotion) -> Scene {
    scene.motion = Some(motion);
    scene.apply_motion();
    scene
}

#[test]
fn a_part_crossing_the_frame_blurs_into_a_streak_as_long_as_its_motion() {
    // A bar two pixels wide moves 40 pixels to the right during the exposure.
    let (width, travel) = (2.0, 40.0);
    let scene = with_motion(
        bars_scene(vec![Instance::new(0, at_x(-20.0 * MM_PER_PX), 0)]),
        FrameMotion {
            camera_close: None,
            instances: vec![(0, at_x(20.0 * MM_PER_PX))],
        },
    );
    let dark = darkness(&film_of(&scene, 512, 32));
    // No light is lost: the streak holds the bar's area (2 pixels of full darkness).
    let total: f32 = dark.iter().sum();
    assert!((total - width).abs() < 0.12, "the streak's area is {total}");
    // The streak is as long as the motion plus the bar: the columns that hold more than half of
    // the even darkness width / travel it spreads to.
    let level = 0.5 * width / travel;
    let first = dark.iter().position(|&d| d > level).expect("a streak");
    let last = dark.iter().rposition(|&d| d > level).expect("a streak");
    let length = (last - first + 1) as f32;
    assert!(
        (length - (travel + width)).abs() <= 3.0,
        "the streak is {length} pixels long, expected {}",
        travel + width
    );
    // It is where the motion went: from the opening column to the closing one.
    let centre = (W / 2) as f32;
    assert!(
        (first as f32 - (centre - 20.0 - 1.0)).abs() <= 3.0,
        "{first}"
    );
    assert!((last as f32 - (centre + 20.0)).abs() <= 3.0, "{last}");
    // And its darkness is even along its length, within the noise.
    let inside = &dark[first + 4..last - 3];
    let mean = inside.iter().sum::<f32>() / inside.len() as f32;
    assert!(
        inside.iter().all(|&d| (d - mean).abs() < 0.5 * mean),
        "uneven streak, mean {mean}"
    );
}

#[test]
fn a_frame_that_does_not_move_is_bit_for_bit_what_it_was() {
    let still = bars_scene(vec![Instance::new(0, at_x(10.0), 0)]);
    let reference = film_of(&still, 8, 32);
    // A shutter of zero (the closing pose is the opening pose) is no motion at all.
    let zero = with_motion(
        still.clone(),
        FrameMotion {
            camera_close: Some(CameraPose::of(&still.camera)),
            instances: vec![(0, at_x(10.0))],
        },
    );
    assert!(!zero.has_motion());
    assert_eq!(film_of(&zero, 8, 32), reference);
    // A motion that is there but moves nothing the instance's list names is the same.
    assert!(zero.geometry.moving_instances().is_empty());
    // And the same scene with something that does move is not.
    let moving = with_motion(
        still.clone(),
        FrameMotion {
            camera_close: None,
            instances: vec![(0, at_x(10.0 + 30.0 * MM_PER_PX))],
        },
    );
    assert!(moving.has_motion());
    assert_ne!(film_of(&moving, 8, 32), reference);
}

#[test]
fn the_cameras_motion_blurs_the_background() {
    // Two bars standing still; the camera slides 30 pixels to the left during the exposure,
    // so each bar is smeared 30 pixels to the right.
    let bars = [-20.0, 20.0]
        .iter()
        .map(|&px| Instance::new(0, at_x(px * MM_PER_PX), 0))
        .collect();
    let mut scene = bars_scene(bars);
    let sharp = darkness(&film_of(&scene, 256, 32));
    let slide = Vec3::new(-30.0 * MM_PER_PX, 0.0, 0.0);
    scene = with_motion(
        scene,
        FrameMotion {
            camera_close: Some(CameraPose {
                position: Vec3::new(0.0, -1000.0, 0.0) + slide,
                target: slide,
                up: Vec3::new(0.0, 0.0, 1.0),
            }),
            instances: Vec::new(),
        },
    );
    assert!(scene.has_motion());
    assert!(!scene.geometry.has_motion(), "nothing in the set moves");
    let blurred = darkness(&film_of(&scene, 256, 32));
    // The sharp bars are two pixels wide (full darkness); the blurred ones spread over ~32
    // pixels at about 2/30 of it, holding the same area.
    let peak = |d: &[f32]| d.iter().copied().fold(0.0f32, f32::max);
    assert!(peak(&sharp) > 0.9);
    assert!(peak(&blurred) < 0.2, "peak {}", peak(&blurred));
    let (a, b): (f32, f32) = (sharp.iter().sum(), blurred.iter().sum());
    assert!((a - b).abs() < 0.3, "area {a} against {b}");
    // The camera went left, so what stands still goes right in the picture: the bar at -20
    // pixels (column 43 and 44) leaves nothing to the left of itself and spreads to the right.
    let middle = W as usize / 2;
    let left: f32 = blurred[middle - 40..middle - 22].iter().sum();
    let right: f32 = blurred[middle - 20..middle + 10].iter().sum();
    assert!(left < 0.05, "left {left}");
    assert!(right > 1.5, "right {right}");
}

#[test]
fn the_same_bits_whatever_the_tiles_and_every_time() {
    let scene = with_motion(
        bars_scene(vec![Instance::new(0, at_x(-20.0 * MM_PER_PX), 0)]),
        FrameMotion {
            camera_close: Some(CameraPose {
                position: Vec3::new(5.0, -1000.0, 2.0),
                target: Vec3::new(5.0, 0.0, 2.0),
                up: Vec3::new(0.0, 0.0, 1.0),
            }),
            instances: vec![(0, at_x(20.0 * MM_PER_PX))],
        },
    );
    let a = film_of(&scene, 8, 32);
    assert_eq!(a, film_of(&scene, 8, 32), "twice");
    assert_eq!(a, film_of(&scene, 8, 16), "other tiles");
    assert_eq!(a, film_of(&scene, 8, 7), "odd tiles");
    for isa in Isa::available() {
        let prepared = Prepared::new(&scene);
        let mut film = Film::new(W, H);
        for rect in tile_grid(W, H, 32) {
            for sample in 0..8 {
                render_tile_prepared(&scene, &prepared, rect, sample, &mut film, isa);
            }
        }
        assert_eq!(film.resolve(), a, "on {}", isa.name());
    }
    // The held time is released: nothing leaks into the queries that are not camera samples.
    assert_eq!(crate::shutter::time(), 0.0);
}

#[test]
fn the_frames_motion_survives_the_rsb_and_names_instances_that_are_there() {
    let scene = with_motion(
        bars_scene(vec![Instance::new(0, at_x(0.0), 0)]),
        FrameMotion {
            camera_close: Some(CameraPose {
                position: Vec3::new(1.0, -1000.0, 0.0),
                target: Vec3::new(1.0, 0.0, 0.0),
                up: Vec3::new(0.0, 0.0, 1.0),
            }),
            instances: vec![(0, at_x(30.0))],
        },
    );
    let bytes = scene.to_rsb();
    assert_eq!(Scene::from_rsb(&bytes).as_ref(), Ok(&scene));
    // An old file (no `MOTN`) and a still one write no section at all.
    let still = bars_scene(vec![Instance::new(0, at_x(0.0), 0)]);
    let has_motn = |b: &[u8]| b.windows(4).any(|w| w == b"MOTN");
    assert!(has_motn(&bytes));
    assert!(!has_motn(&still.to_rsb()));
    // An instance that is not there is refused.
    let mut bad = scene.clone();
    bad.motion.as_mut().unwrap().instances = vec![(5, at_x(1.0))];
    assert!(Scene::from_rsb(&bad.to_rsb()).is_err());
}

#[test]
fn a_lamp_stays_where_it_is_lit_from() {
    // The light sampled for an emitter is posed once, so an emitter that moves in the frame is
    // left at its opening pose (and a part beside it moves).
    let mut scene = bars_scene(vec![
        Instance::new(0, at_x(0.0), 0),
        Instance::new(0, at_x(100.0), 1),
    ]);
    scene.materials.push(Material {
        kind: crate::scene::MATERIAL_EMISSIVE,
        emission: Rgb::WHITE,
        emission_power: 1.0,
        flags: crate::scene::MATERIAL_FLAG_LIGHT,
        ..Material::default()
    });
    let scene = with_motion(
        scene,
        FrameMotion {
            camera_close: None,
            instances: vec![(0, at_x(30.0)), (1, at_x(130.0))],
        },
    );
    assert_eq!(scene.geometry.moving_instances(), vec![0]);
}

#[test]
fn a_rebuilt_geometry_keeps_the_frames_motion() {
    // The particles and the weather rebuild the geometry; what moves keeps moving.
    let mut scene = with_motion(
        bars_scene(vec![Instance::new(0, at_x(0.0), 0)]),
        FrameMotion {
            camera_close: None,
            instances: vec![(0, at_x(30.0))],
        },
    );
    assert_eq!(scene.geometry.moving_instances(), vec![0]);
    scene.build_particles(Vec::new());
    assert_eq!(scene.geometry.moving_instances(), vec![0]);
    scene.apply_section();
    assert_eq!(scene.geometry.moving_instances(), vec![0]);
}
