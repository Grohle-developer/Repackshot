//! Fuzz (M5b): a fabric whose raised fibres are real curves (S8's strands) over its threads and its
//! sheen. A white fabric with white fuzz in a uniform environment gives back no more than the
//! environment (energy), the same scene renders the same bits, the fuzz is there (it changes the
//! picture and its silhouette), the picture changes smoothly as the fibres are thinned out and the
//! sheen takes their place (the level of detail the page applies with distance), and a pinned
//! pixel hash that is the same on every platform.

use super::*;
use crate::color::Rgb;
use crate::example::{m5b_fuzz_scene, m5b_fuzz_scene_coloured, m5b_fuzz_scene_with};
use crate::math::Vec3;
use crate::scene::{EnvKind, Environment, FloorMode, BACKGROUND_ENVIRONMENT};

/// What the page takes of a fabric's sheen when a share `c` of its fuzz is in view: the fibres take
/// over that share of the sheen's job, up to half of it (`SHEEN_REPLACED` of `src/core/fuzz.ts`).
const SHEEN_REPLACED: f32 = 0.5;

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

fn film_of(scene: &Scene, samples: u32) -> Vec<f32> {
    film_with(scene, samples, Isa::detect())
}

fn mean(film: &[f32]) -> f32 {
    let sum: f64 = film.iter().map(|&v| f64::from(v)).sum();
    (sum / film.len() as f64) as f32
}

fn fnv1a(values: &[f32]) -> u32 {
    values
        .iter()
        .flat_map(|v| v.to_le_bytes())
        .fold(0x811c_9dc5u32, |hash, byte| {
            (hash ^ u32::from(byte)).wrapping_mul(0x0100_0193)
        })
}

/// The scene with a share `kept` of `full` fibres in view and the sheen the page would leave: the
/// fibres are the first of the full set (a strand does not depend on those after it), so thinning
/// them out only takes some away.
fn thinned(full: u32, kept: f32, sheen: f32) -> Scene {
    let n = (full as f32 * kept).round() as u32;
    m5b_fuzz_scene_with(n, sheen * (1.0 - SHEEN_REPLACED * kept))
}

/// A white fabric and white fuzz in a uniform environment of radiance `l`, with no light and a
/// floor that is white too.
fn furnace(strands: u32, l: f32) -> Scene {
    let mut scene = m5b_fuzz_scene_coloured(strands, 0.3, [1.0, 1.0, 1.0]);
    scene.lights.clear();
    scene.floor.mode = FloorMode::None;
    scene.environment = Environment {
        kind: EnvKind::Flat,
        horizon: l,
        strength: 1.0,
        background_mode: BACKGROUND_ENVIRONMENT,
        ..Environment::default()
    };
    scene.render.max_depth = 64;
    for m in &mut scene.materials {
        m.base_color = Rgb::new(1.0, 1.0, 1.0);
    }
    for p in &mut scene.patterns {
        p.color_a = Rgb::new(1.0, 1.0, 1.0);
        p.color_b = Rgb::new(1.0, 1.0, 1.0);
    }
    scene
}

#[test]
fn a_white_fuzzy_fabric_in_a_uniform_environment_gives_back_no_more_than_the_environment() {
    let l = 0.25;
    let bare = mean(&film_of(&furnace(0, l), 64));
    let fuzzy = mean(&film_of(&furnace(12_000, l), 64));
    eprintln!("furnace: bare {bare:.4}, fuzzy {fuzzy:.4}, environment {l}");
    assert!(bare <= l * 1.02, "{bare}");
    assert!(fuzzy <= l * 1.02, "{fuzzy}");
    assert!(fuzzy >= l * 0.9, "{fuzzy}");
    // White fibres lose and gain nothing: over a white fabric they only move light about, so the
    // fuzzy picture is the bare one to within 2 % of the environment.
    assert!(
        (fuzzy - bare).abs() <= 0.02 * l,
        "fuzzy {fuzzy} bare {bare}"
    );
}

#[test]
fn the_fuzz_adds_no_feature_bit() {
    // The fibres are S8's strands (bit 25) over M5a's woven sheen (bit 24): the page grows them,
    // so an engine that reads those two already draws a fuzzy fabric. M5b's last bit is M7's 26
    // (L11 added 27, W1 28, E14 29, K4 30 and K5 31 after it), and the total is the one
    // `rt-app/tests/server.rs` pins.
    assert_eq!(
        crate::FEATURES
            & !(crate::FEATURE_LIGHT_SHAPES
                | crate::FEATURE_ENV_PINS
                | crate::FEATURE_GLASS_DEPTH
                | crate::FEATURE_PORTALS
                | crate::FEATURE_GUIDING),
        134_217_727
    );
    assert_eq!(crate::FEATURE_THIN_FILM, 1 << 26);
}

#[test]
fn the_same_fuzz_renders_the_same_bits_every_time() {
    let scene = m5b_fuzz_scene();
    assert_eq!(film_of(&scene, 3), film_of(&scene, 3));
}

#[test]
fn the_fibres_change_the_picture_and_without_them_it_is_the_fabric_alone() {
    let with = film_of(&m5b_fuzz_scene(), 8);
    let without = film_of(&m5b_fuzz_scene_with(0, 0.3), 8);
    assert_ne!(fnv1a(&with), fnv1a(&without));
    let differing = with
        .iter()
        .zip(&without)
        .filter(|(a, b)| (**a - **b).abs() > 1e-4)
        .count();
    assert!(differing > with.len() / 50, "{differing} of {}", with.len());
}

#[test]
fn thinning_the_fibres_out_with_the_sheen_taking_their_place_changes_the_picture_smoothly() {
    let steps = 8u32;
    let means: Vec<f32> = (0..=steps)
        .map(|k| mean(&film_of(&thinned(12_000, k as f32 / steps as f32, 0.5), 48)))
        .collect();
    eprintln!("kept 0..1 in eighths: {means:.4?}");
    let far = means[0];
    let near = means[steps as usize];
    // The near picture (all the fibres, half the sheen) is the far one (none, all the sheen) to
    // within a few per cent...
    assert!((near - far).abs() <= 0.06 * far, "near {near} far {far}");
    // ...and no step of the way is larger than a few per cent of it.
    let largest = means
        .windows(2)
        .map(|w| (w[1] - w[0]).abs())
        .fold(0.0f32, f32::max);
    assert!(largest <= 0.02 * far, "largest step {largest} of {far}");
}

#[test]
fn the_first_fibres_to_appear_do_not_make_the_picture_jump() {
    // Where the level of detail switches the fibres on (the far end of the blend), the first
    // sixty-fourth of them with the sheen a sixty-fourth lessened is the sheen alone to within
    // a sixth of a per cent (it is 0.04 %): nothing pops, neither the fibres nor the sheen.
    let far = mean(&film_of(&m5b_fuzz_scene_with(0, 0.5), 48));
    let first = mean(&film_of(&thinned(12_000, 1.0 / 64.0, 0.5), 48));
    eprintln!("far {far:.5}, with the first sixty-fourth {first:.5}");
    assert!((first - far).abs() <= 0.0017 * far, "{first} {far}");
}

#[test]
fn a_fuzzy_fabric_has_a_pinned_hash_on_every_platform() {
    // Curves, the fibre's lobes, the woven threads and their sheen use only IEEE add, mul, div and
    // sqrt and `fmath`: the same bits on x86-64 (scalar, SSE2, AVX2), aarch64 and wasm32 (with
    // and without simd128). `cargo test` on `wasm32-wasip1` runs this very test.
    let scene = m5b_fuzz_scene();
    assert_eq!(Scene::from_rsb(&scene.to_rsb()).as_ref(), Ok(&scene));
    let film = film_with(&scene, 4, Isa::detect());
    assert!(film.iter().all(|v| v.is_finite()));
    for isa in Isa::available() {
        let hash = fnv1a(&film_with(&scene, 4, isa));
        eprintln!("M5b fuzz at 4 spp on {}: {hash:#010x}", isa.name());
        assert_eq!(hash, PINNED_M5B_FUZZ_4SPP, "fuzz on {}", isa.name());
    }
}

/// Pinned hash of the M5b fuzzy fabric at 4 samples per pixel.
const PINNED_M5B_FUZZ_4SPP: u32 = 0xd9a4_50b7;

/// Prints the time of a sample with and without 100,000 fibres, in the fuzzy fabric seen close
/// (the cushion fills the picture) and seen from afar (it is a fifth of it), at 160 x 120, one
/// thread (run it with `--release -- --ignored --nocapture`): the numbers the roadmap quotes.
#[test]
#[ignore]
fn report_the_time_of_a_hundred_thousand_fibres() {
    use std::time::Instant;
    let time = |scene: &Scene| {
        let prepared = Prepared::new(scene);
        let (w, h) = (scene.render.width, scene.render.height);
        let mut film = Film::new(w, h);
        let isa = Isa::detect();
        // One warm-up sample, then eight.
        for rect in tile_grid(w, h, 16) {
            render_tile_prepared(scene, &prepared, rect, 0, &mut film, isa);
        }
        let start = Instant::now();
        for sample in 1..9 {
            for rect in tile_grid(w, h, 16) {
                render_tile_prepared(scene, &prepared, rect, sample, &mut film, isa);
            }
        }
        start.elapsed().as_secs_f64() * 1000.0 / 8.0
    };
    for (name, back) in [("close", 0.0f32), ("afar", 260.0)] {
        for fibres in [0u32, 25_000, 100_000] {
            let mut scene = m5b_fuzz_scene_with(fibres, 0.15);
            scene.render.width = 160;
            scene.render.height = 120;
            scene.camera.position.y -= back;
            scene.camera.focus_dist = (scene.camera.target - scene.camera.position).length();
            let ms = time(&scene);
            eprintln!("{name}: {fibres} fibres: {ms:.2} ms a sample");
        }
    }
}

/// The mean of each 8 x 8 block of an RGB film's green channel.
fn blocks(film: &[f32], w: usize, h: usize) -> Vec<f32> {
    let mut out = vec![];
    for by in 0..h / 8 {
        for bx in 0..w / 8 {
            let mut sum = 0.0;
            for y in 0..8 {
                for x in 0..8 {
                    sum += film[3 * ((by * 8 + y) * w + bx * 8 + x) + 1];
                }
            }
            out.push(sum / 64.0);
        }
    }
    out
}

/// Prints how far the near picture (every fibre, the sheen lessened by `kappa`) is from the far
/// one (no fibre, all the sheen), in 8 x 8 blocks, for several `kappa` (run it with `--release --
/// --ignored --nocapture`): where the page's `SHEEN_REPLACED` comes from.
#[test]
#[ignore]
fn report_the_sheen_replaced_by_the_fibres() {
    let (w, h) = (96usize, 72usize);
    for (name, back) in [("key light", false), ("lit from behind", true)] {
        for sheen in [0.3f32, 0.6, 1.0] {
            let tweak = |mut s: Scene| {
                if back {
                    s.lights[0].position = Vec3::new(-20.0, 200.0, 120.0);
                    s.lights[0].direction =
                        (Vec3::new(0.0, 0.0, 10.0) - s.lights[0].position).normalize();
                }
                s
            };
            let far = blocks(&film_of(&tweak(m5b_fuzz_scene_with(0, sheen)), 256), w, h);
            let mut row = String::new();
            for kappa in [0.0f32, 0.25, 0.5, 0.75, 1.0] {
                let scene = tweak(m5b_fuzz_scene_with(12_000, sheen * (1.0 - kappa)));
                let near = blocks(&film_of(&scene, 256), w, h);
                let sq: f32 = near.iter().zip(&far).map(|(a, b)| (a - b) * (a - b)).sum();
                let rms = (sq / near.len() as f32).sqrt();
                let diff = (near.iter().sum::<f32>() - far.iter().sum::<f32>()) / near.len() as f32;
                row += &format!(" k={kappa}: rms {rms:.4} mean {diff:+.4};");
            }
            eprintln!("{name}, sheen {sheen}:{row}");
        }
    }
}
