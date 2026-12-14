//! Strands (S8): a patch of fibres through the renderer and the file. A white fibre in a uniform
//! environment gives back the environment (the furnace of the whole integrator: the fibre's lobes,
//! the light sampling and the weights that join them), fur shades the floor it stands on, the
//! section's round trip, a scene without strands unchanged to the bit, and a pinned pixel hash.

use super::*;
use crate::bsdf::fibre::FibreParams;
use crate::color::Rgb;
use crate::geometry::strands::grow::{grow, GrowParams};
use crate::geometry::{BvhWidth, StrandSet};
use crate::math::Vec3;
use crate::scene::{
    Camera, EnvKind, Environment, Floor, FloorMode, Light, LightKind, Material, RenderSettings,
    BACKGROUND_ENVIRONMENT,
};
use std::sync::Arc;

/// A fibre that absorbs nothing.
fn clear_fibre() -> FibreParams {
    FibreParams {
        color: [1.0, 1.0, 1.0],
        ..FibreParams::default()
    }
}

fn patch(count: u32, radius: f32, seed: u32) -> (Vec<[f32; 4]>, Vec<u32>) {
    grow(&GrowParams {
        count,
        patch: [-8.0, -8.0, 8.0, 8.0],
        length: 3.0,
        radius_root: radius,
        radius_tip: radius * 0.6,
        seed,
        ..GrowParams::default()
    })
}

/// A camera 12 mm over the patch, looking straight down.
fn camera() -> Camera {
    Camera {
        position: Vec3::new(0.0, -0.001, 12.0),
        target: Vec3::ZERO,
        up: Vec3::new(0.0, 1.0, 0.0),
        focal_mm: 35.0,
        sensor_mm: 36.0,
        ..Camera::default()
    }
}

fn scene_of(fibre: FibreParams, count: u32, radius: f32, l: f32) -> Scene {
    let (points, counts) = patch(count, radius, 5);
    let set = StrandSet::new(0, fibre, points, counts, BvhWidth::native()).expect("strands");
    let mut scene = Scene {
        materials: vec![Material::default()],
        camera: camera(),
        environment: Environment {
            kind: EnvKind::Flat,
            horizon: l,
            strength: 1.0,
            background_mode: BACKGROUND_ENVIRONMENT,
            ..Environment::default()
        },
        render: RenderSettings {
            width: 16,
            height: 16,
            seed: 7,
            max_depth: 128,
            ..RenderSettings::default()
        },
        strands: vec![Arc::new(set)],
        ..Scene::default()
    };
    scene.apply_section();
    scene
}

fn film_of(scene: &Scene, samples: u32) -> Vec<f32> {
    film_with(scene, samples, Isa::detect())
}

fn film_with(scene: &Scene, samples: u32, isa: Isa) -> Vec<f32> {
    let prepared = Prepared::new(scene);
    let (w, h) = (scene.render.width, scene.render.height);
    let mut film = Film::new(w, h);
    for rect in tile_grid(w, h, 16) {
        for sample in 0..samples {
            render_tile_prepared(scene, &prepared, rect, sample, &mut film, isa);
        }
    }
    film.resolve()
}

fn mean(film: &[f32]) -> f32 {
    let sum: f64 = film.iter().map(|&v| f64::from(v)).sum();
    (sum / film.len() as f64) as f32
}

#[test]
fn white_fur_in_a_uniform_environment_gives_back_the_environment() {
    // A fibre that absorbs nothing sends back all the light it gets, whatever lobe it uses: a
    // patch of them under a flat sky is the sky, with the sky found by the light sampling and by
    // the lobes' own rays and the two weighed against each other.
    let l = 0.6;
    for (count, radius) in [(400, 0.3), (6_000, 0.12)] {
        let scene = scene_of(clear_fibre(), count, radius, l);
        let film = film_of(&scene, 96);
        let m = mean(&film);
        assert!(
            (m / l - 1.0).abs() < 0.03,
            "{count} strands: {m} against {l}"
        );
    }
}

#[test]
fn dark_fur_takes_light_from_the_floor_it_stands_on() {
    // A sun straight down on a floor, a camera over it: the same floor under a thick layer of dark
    // strands is shaded by them (the shadow rays hit the strands).
    let mut bare = scene_of(
        FibreParams {
            color: [0.05, 0.05, 0.05],
            ..FibreParams::default()
        },
        0,
        0.1,
        0.0,
    );
    bare.floor = Floor {
        mode: FloorMode::Visible,
        z: 0.0,
        color: Rgb::splat(0.6),
    };
    bare.environment.horizon = 0.0;
    bare.lights = vec![Light {
        kind: LightKind::Sun,
        direction: Vec3::new(0.0, 0.0, -1.0),
        power: 3.0,
        angle_deg: 0.0,
        ..Light::default()
    }];
    let open = mean(&film_of(&bare, 32));
    let mut furred = scene_of(
        FibreParams {
            color: [0.05, 0.05, 0.05],
            ..FibreParams::default()
        },
        9_000,
        0.1,
        0.0,
    );
    furred.floor = bare.floor.clone();
    furred.lights = bare.lights.clone();
    let under = mean(&film_of(&furred, 32));
    assert!(open > 0.1, "{open}");
    assert!(under < 0.7 * open, "{under} against {open}");
}

#[test]
fn a_scene_without_strands_changes_no_bit() {
    let scene = scene_of(clear_fibre(), 500, 0.2, 0.5);
    let mut plain = scene.clone();
    plain.strands.clear();
    plain.apply_section();
    assert!(plain.geometry.strand_sets().is_empty());
    assert!(!Prepared::new(&plain).strands);
    // A set with no strand in it adds nothing either (its section is written, and hit by nothing).
    let mut empty = plain.clone();
    let set = StrandSet::new(0, clear_fibre(), Vec::new(), Vec::new(), BvhWidth::native()).unwrap();
    empty.strands = vec![Arc::new(set)];
    empty.apply_section();
    assert_eq!(film_of(&empty, 4), film_of(&plain, 4));
    assert_ne!(film_of(&scene, 4), film_of(&plain, 4));
}

#[test]
fn the_section_round_trips_and_is_written_only_when_there_are_strands() {
    let mut scene = scene_of(
        FibreParams {
            color: [0.3, 0.8, 0.0],
            melanin: true,
            eta: 1.4,
            beta_m: 0.45,
            beta_n: 0.2,
            tilt_deg: 3.0,
        },
        50,
        0.1,
        0.5,
    );
    let bytes = scene.to_rsb();
    assert_eq!(bytes.windows(4).filter(|w| *w == b"STRN").count(), 1);
    let back = Scene::from_rsb(&bytes).expect("a valid file");
    assert_eq!(back.strands, scene.strands);
    assert_eq!(back.geometry.strand_sets().len(), 1);
    assert_eq!(back.to_rsb(), bytes);
    // An engine that does not know the section skips it.
    let mut renamed = bytes.clone();
    for i in 0..renamed.len() - 4 {
        if &renamed[i..i + 4] == b"STRN" {
            renamed[i..i + 4].copy_from_slice(b"STRX");
        }
    }
    assert!(Scene::from_rsb(&renamed).unwrap().strands.is_empty());
    // A material that is not there, and a count that does not fit the points, are refused.
    let at = bytes.windows(4).position(|w| w == b"STRN").unwrap() + 8;
    let mut bad = bytes.clone();
    bad[at..at + 4].copy_from_slice(&9u32.to_le_bytes());
    assert!(Scene::from_rsb(&bad).is_err());
    let mut short = bytes.clone();
    // The point count (after the fibre's eleven numbers and the strand count).
    let at_points = at + 4 * 9 + 4;
    short[at_points..at_points + 4].copy_from_slice(&u32::MAX.to_le_bytes());
    assert!(Scene::from_rsb(&short).is_err());
    scene.strands.clear();
    assert!(!scene.to_rsb().windows(4).any(|w| w == b"STRN"));
}

#[test]
fn an_update_with_the_same_strands_keeps_their_bvh_and_one_with_other_strands_builds_it() {
    let scene = scene_of(FibreParams::default(), 200, 0.1, 0.5);
    let bytes = scene.to_rsb();
    let mut loaded = Scene::from_rsb(&bytes).unwrap();
    let first = Arc::clone(&loaded.strands[0]);
    loaded.update_from_rsb(&bytes).unwrap();
    assert!(Arc::ptr_eq(&first, &loaded.strands[0]));
    // Other numbers: another set.
    let other = scene_of(FibreParams::default(), 201, 0.1, 0.5).to_rsb();
    loaded.update_from_rsb(&other).unwrap();
    assert!(!Arc::ptr_eq(&first, &loaded.strands[0]));
    assert_eq!(loaded.strands[0].counts().len(), 201);
}

#[test]
fn the_strand_feature_is_bit_25() {
    assert_eq!(crate::FEATURE_STRANDS, 1 << 25);
    assert_ne!(crate::FEATURES & crate::FEATURE_STRANDS, 0);
}

/// A sun and a grey sky on a small patch of auburn fur.
fn lit_fur() -> Scene {
    let mut scene = scene_of(FibreParams::default(), 1_500, 0.12, 0.25);
    scene.camera.position = Vec3::new(0.0, -9.0, 8.0);
    scene.lights = vec![Light {
        kind: LightKind::Sun,
        direction: Vec3::new(-0.4, 0.5, -0.8).normalize(),
        power: 3.0,
        angle_deg: 0.0,
        ..Light::default()
    }];
    scene
}

#[test]
fn the_same_fur_renders_the_same_bits_every_time() {
    let scene = lit_fur();
    assert_eq!(film_of(&scene, 3), film_of(&scene, 3));
}

/// FNV-1a over the little-endian bytes of every float.
fn fnv1a(values: &[f32]) -> u32 {
    values
        .iter()
        .flat_map(|v| v.to_le_bytes())
        .fold(0x811c_9dc5u32, |hash, byte| {
            (hash ^ u32::from(byte)).wrapping_mul(0x0100_0193)
        })
}

#[test]
fn a_lit_fur_has_a_pinned_hash_on_every_platform() {
    // The curve test, the fibre's lobes and their sampling use only IEEE add, mul, div and sqrt
    // and the deterministic `fmath` sine, cosine, exponential, logarithm, arcsine and arctangent,
    // so these bits are the same on x86-64 (scalar, SSE2, AVX2), aarch64 and wasm32 (with and
    // without simd128).
    let scene = lit_fur();
    let film = film_of(&scene, 3);
    assert!(film.iter().all(|v| v.is_finite()));
    assert!(mean(&film) > 0.01);
    assert_eq!(fnv1a(&film), 3_331_882_877, "pinned");
    // Every SIMD path of this machine gives the same bits.
    for isa in Isa::available() {
        assert_eq!(
            fnv1a(&film_with(&scene, 3, isa)),
            3_331_882_877,
            "{}",
            isa.name()
        );
    }
}

/// Prints the BVH build times and the render times (run it with `--release -- --ignored
/// --nocapture`): the numbers the roadmap quotes.
#[test]
#[ignore]
fn report_build_and_render_times() {
    use std::time::Instant;
    for strands in [25_000u32, 250_000] {
        let (points, counts) = grow(&GrowParams {
            count: strands,
            patch: [-30.0, -30.0, 30.0, 30.0],
            points: 5,
            ..GrowParams::default()
        });
        let t = Instant::now();
        let set = StrandSet::new(
            0,
            FibreParams::default(),
            points,
            counts,
            BvhWidth::native(),
        )
        .expect("strands");
        println!(
            "BVH of {} segments: {:.0} ms",
            set.len(),
            t.elapsed().as_secs_f64() * 1e3
        );
    }
    // The engine's example (a sphere, a small one and a floor, three lights), with and without
    // 100 000 segments of fur on the floor round the sphere.
    for fur in [false, true] {
        let mut scene = crate::example::scene();
        scene.render.width = 160;
        scene.render.height = 120;
        scene.render.max_depth = 6;
        if fur {
            let (points, counts) = grow(&GrowParams {
                count: 25_000,
                patch: [-300.0, -300.0, 300.0, 300.0],
                length: 8.0,
                radius_root: 0.12,
                radius_tip: 0.07,
                points: 5,
                ..GrowParams::default()
            });
            let set = StrandSet::new(
                0,
                FibreParams::default(),
                points,
                counts,
                BvhWidth::native(),
            )
            .expect("strands");
            scene.strands = vec![Arc::new(set)];
            scene.apply_section();
        }
        let t = Instant::now();
        let film = film_of(&scene, 8);
        println!(
            "example scene, fur {fur}: {:.1} ms a sample, mean {:.4}",
            t.elapsed().as_secs_f64() * 1e3 / 8.0,
            mean(&film)
        );
    }
    // A floor under a sun and a sky, with and without fibres.
    let make = |count: u32| {
        let mut scene = scene_of(FibreParams::default(), count, 0.02, 0.3);
        scene.render.width = 160;
        scene.render.height = 120;
        scene.render.max_depth = 6;
        scene.camera.position = Vec3::new(0.0, -14.0, 9.0);
        scene.floor = Floor {
            mode: FloorMode::Visible,
            z: 0.0,
            color: Rgb::splat(0.5),
        };
        scene.lights = vec![Light {
            kind: LightKind::Sun,
            direction: Vec3::new(-0.4, 0.5, -0.8).normalize(),
            power: 3.0,
            angle_deg: 0.5,
            ..Light::default()
        }];
        scene
    };
    for (count, depth) in [(0u32, 6u32), (25_000, 1), (25_000, 2), (25_000, 6)] {
        let mut scene = make(count);
        scene.render.max_depth = depth;
        let t = Instant::now();
        let film = film_of(&scene, 8);
        let ms = t.elapsed().as_secs_f64() * 1e3 / 8.0;
        println!(
            "{count} strands ({} segments), depth {depth}: {ms:.1} ms a sample, mean {:.4}",
            scene.geometry.strand_sets().first().map_or(0, |s| s.len()),
            mean(&film)
        );
    }
}
