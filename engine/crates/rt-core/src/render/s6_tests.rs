//! Smoke and steam (S6): a baked density grid as a heterogeneous medium, through the renderer and
//! the file. The tracking estimators against a numerical integral of the optical depth, the
//! constant grid against `exp(-σd)`, the majorant grid never below the density it bounds, a white
//! grid conserving light, the section's round trip, a scene without smoke unchanged to the bit, and
//! a pinned pixel hash.

use super::*;
use crate::color::Rgb;
use crate::integrator::smoke::{Grid, GridVolume, BRICK};
use crate::integrator::volume::{Draws, VolumeSet, DRAWS_FLIGHT};
use crate::math::{Ray, Vec3};
use crate::sampler::PixelSampler;
use crate::scene::{
    Camera, EnvKind, Environment, Light, LightKind, RenderSettings, BACKGROUND_ENVIRONMENT,
};
use rt_sim::gas::{encode_density, pack_frame};
use std::sync::Arc;

const HALF: f32 = 400.0;

/// A grid of `dims` voxels over a cube of side `2 HALF` around the origin, `f(x, y, z)` giving the
/// density of each voxel (0 to 1) from its coordinates in `0..1`.
fn grid_of(
    dims: [usize; 3],
    sigma_max: f32,
    mut f: impl FnMut(f32, f32, f32) -> f32,
) -> GridVolume {
    let mut voxels = Vec::with_capacity(dims[0] * dims[1] * dims[2]);
    for z in 0..dims[2] {
        for y in 0..dims[1] {
            for x in 0..dims[0] {
                let u = |i: usize, n: usize| (i as f32 + 0.5) / n as f32;
                voxels.push(encode_density(f(
                    u(x, dims[0]),
                    u(y, dims[1]),
                    u(z, dims[2]),
                )));
            }
        }
    }
    GridVolume {
        flags: 0,
        min: Vec3::new(-HALF, -HALF, -HALF),
        max: Vec3::new(HALF, HALF, HALF),
        sigma_max,
        albedo: Rgb::splat(1.0),
        g: 0.0,
        frame: Arc::new(pack_frame(dims, &voxels)),
    }
}

/// A soft round blob in the middle of the box.
fn blob(dims: [usize; 3], sigma_max: f32) -> GridVolume {
    grid_of(dims, sigma_max, |x, y, z| {
        let r2 = (x - 0.5).powi(2) + (y - 0.5).powi(2) + (z - 0.5).powi(2);
        (-r2 * 14.0).exp()
    })
}

fn constant(dims: [usize; 3], sigma_max: f32) -> GridVolume {
    grid_of(dims, sigma_max, |_, _, _| 1.0)
}

fn set_of(g: &GridVolume) -> VolumeSet {
    VolumeSet::build(&[], std::slice::from_ref(g)).expect("an active grid")
}

/// The optical depth of `grid` along `ray` for `t` in `[0, len]`, by the midpoint rule.
fn optical_depth(grid: &Grid, ray: &Ray, len: f32) -> f32 {
    let n = 40_000;
    let dt = len / n as f32;
    (0..n)
        .map(|i| grid.sigma(ray.at((i as f32 + 0.5) * dt)) * dt)
        .sum()
}

fn tracked(set: &VolumeSet, ray: &Ray, len: f32, n: u32) -> (f32, f32) {
    let (mut through, mut ratio) = (0u32, 0.0f64);
    for i in 0..n {
        let sampler = PixelSampler::new(11, i % 101, i / 101, i);
        if set
            .free_flight(ray, len, &mut Draws::new(&sampler, 0, DRAWS_FLIGHT))
            .is_none()
        {
            through += 1;
        }
        let sampler = PixelSampler::new(12, i % 101, i / 101, i);
        ratio += f64::from(set.transmittance(ray, len, &mut Draws::new(&sampler, 0, 1024)));
    }
    (through as f32 / n as f32, (ratio / f64::from(n)) as f32)
}

#[test]
fn a_constant_grid_lets_through_exp_minus_sigma_d() {
    // Inside the hull of the voxel centres the lookup is exactly the constant, so the tracking
    // gives the closed form: the free flight survives d with probability exp(-σ d) and the ratio
    // tracking's mean is that number.
    let sigma = 0.0006f32;
    let g = constant([24, 24, 24], sigma);
    let set = set_of(&g);
    for d in [100.0f32, 300.0, 600.0] {
        let ray = Ray::new(
            Vec3::new(-HALF * 0.75, -50.0, 20.0),
            Vec3::new(1.0, 0.0, 0.0),
        );
        let want = (-sigma * d).exp();
        let (survived, ratio) = tracked(&set, &ray, d, 20_000);
        assert!(
            (survived - want).abs() < 0.012,
            "d {d}: survived {survived}, exp(-σd) {want}"
        );
        assert!(
            (ratio - want).abs() < 0.012,
            "d {d}: ratio {ratio} vs {want}"
        );
    }
}

#[test]
fn the_estimators_agree_with_the_optical_depth_of_a_blob() {
    // Rays at three heights through a soft blob, one of them missing the dense part: the free
    // flight's survival and the ratio tracking's mean are exp(-τ) with τ from a fine integral.
    let g = blob([32, 32, 32], 0.01);
    let grid = Grid::new(&g).unwrap();
    let set = set_of(&g);
    for (y, z) in [(0.0f32, 0.0f32), (120.0, 60.0), (300.0, -250.0)] {
        let ray = Ray::new(Vec3::new(-HALF - 50.0, y, z), Vec3::new(1.0, 0.0, 0.0));
        let len = 2.0 * HALF + 100.0;
        let tau = optical_depth(&grid, &ray, len);
        let want = (-tau).exp();
        let (survived, ratio) = tracked(&set, &ray, len, 30_000);
        assert!(
            (survived - want).abs() < 0.012,
            "(y {y}, z {z}) τ {tau}: survived {survived} vs {want}"
        );
        assert!(
            (ratio - want).abs() < 0.012,
            "(y {y}, z {z}): ratio {ratio} vs {want}"
        );
    }
    // A slanted ray crossing several bricks at an angle.
    let ray = Ray::new(
        Vec3::new(-HALF, -HALF + 30.0, -100.0),
        Vec3::new(0.7, 0.55, 0.2).normalize(),
    );
    let tau = optical_depth(&grid, &ray, 1000.0);
    let (survived, ratio) = tracked(&set, &ray, 1000.0, 30_000);
    let want = (-tau).exp();
    assert!(
        (survived - want).abs() < 0.012,
        "slant: {survived} vs {want}"
    );
    assert!(
        (ratio - want).abs() < 0.012,
        "slant ratio: {ratio} vs {want}"
    );
}

/// A grid whose density climbs along every axis with some roughness on it, 20 voxels an axis (two
/// and a half bricks: partial bricks). The climb is what makes a brick's neighbour above it denser
/// than it is, which is where a majorant that forgets the neighbour's voxel goes wrong.
fn rough() -> GridVolume {
    let mut s = 0x1234_5678u32;
    let mut next = move || {
        s ^= s << 13;
        s ^= s >> 17;
        s ^= s << 5;
        (s >> 8) as f32 / 16_777_216.0
    };
    grid_of([20, 20, 20], 0.02, move |x, y, z| {
        (0.05 + 0.9 * (x + y + z) / 3.0) * (0.75 + 0.25 * next())
    })
}

#[test]
fn a_voxel_centre_reads_back_the_density_its_byte_stands_for() {
    // The byte is round(255 sqrt(d)): the lookup at the middle of a voxel is (byte/255)².
    let dims = [8usize, 8, 8];
    let g = grid_of(dims, 0.01, |x, y, z| x * y * z);
    let grid = Grid::new(&g).unwrap();
    let frame = rt_sim::gas::unpack_frame(&g.frame).unwrap();
    let cell = 2.0 * HALF / 8.0;
    for (i, j, k) in [(7usize, 7usize, 7usize), (4, 5, 6), (3, 3, 3), (1, 2, 5)] {
        let p = Vec3::new(
            -HALF + (i as f32 + 0.5) * cell,
            -HALF + (j as f32 + 0.5) * cell,
            -HALF + (k as f32 + 0.5) * cell,
        );
        let byte = frame.voxels[i + 8 * (j + 8 * k)];
        let want = rt_sim::gas::decode_density(byte);
        assert!(
            (grid.lookup(p) - want).abs() < 1.0e-6,
            "{i}{j}{k}: {} vs {want}",
            grid.lookup(p)
        );
    }
    // Between two voxels it is the mean of the two densities, not of the bytes.
    let a = rt_sim::gas::decode_density(frame.voxels[3 + 8 * (4 + 8 * 4)]);
    let b = rt_sim::gas::decode_density(frame.voxels[4 + 8 * (4 + 8 * 4)]);
    let mid = Vec3::new(-HALF + 4.0 * cell, -HALF + 4.5 * cell, -HALF + 4.5 * cell);
    assert!((grid.lookup(mid) - 0.5 * (a + b)).abs() < 1.0e-6);
}

#[test]
fn the_majorant_grid_never_undershoots_the_density_along_a_walk() {
    let g = rough();
    let grid = Grid::new(&g).unwrap();
    let mut s = 99u32;
    let mut next = move || {
        s = s.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
        (s >> 8) as f32 / 16_777_216.0
    };
    let mut segments = 0u32;
    let mut peak_ratio = 0.0f32;
    for _ in 0..3000 {
        // A random ray from outside the box towards a random point inside it.
        let from = Vec3::new(next() - 0.5, next() - 0.5, next() - 0.5).normalize() * 1200.0;
        let to = Vec3::new(next() - 0.5, next() - 0.5, next() - 0.5) * (2.0 * HALF);
        let ray = Ray::new(from, (to - from).normalize());
        let mut last: Option<f32> = None;
        for (a, b, majorant) in grid.segments(&ray, 0.0, 3000.0) {
            if let Some(prev) = last {
                assert!(
                    (a - prev).abs() < 1.0e-3,
                    "the segments are contiguous: {prev} then {a}"
                );
            }
            last = Some(b);
            segments += 1;
            for k in 0..6 {
                let t = a + (b - a) * (k as f32 + 0.5) / 6.0;
                let sigma = grid.sigma(ray.at(t));
                assert!(
                    sigma <= majorant * 1.0001 + 1.0e-9,
                    "σ {sigma} above the majorant {majorant} in [{a}, {b}]"
                );
                if majorant > 0.0 {
                    peak_ratio = peak_ratio.max(sigma / majorant);
                }
            }
        }
    }
    assert!(segments > 5000, "{segments} segments walked");
    // And the bound is tight somewhere (it is the voxels' own maximum, not a loose number).
    assert!(peak_ratio > 0.5, "the bound is never close: {peak_ratio}");
}

#[test]
fn the_brick_majorants_bound_every_lookup_in_their_brick() {
    // Points through the whole box, dense: the lookup is under the majorant of its brick.
    let g = rough();
    let grid = Grid::new(&g).unwrap();
    let step = 2.0 * HALF / 97.0;
    for i in 0..97 {
        for j in 0..97 {
            for k in 0..97 {
                let p = Vec3::new(
                    -HALF + (i as f32 + 0.37) * step,
                    -HALF + (j as f32 + 0.5) * step,
                    -HALF + (k as f32 + 0.61) * step,
                );
                let m = grid.majorant_at(p).expect("inside the box");
                assert!(
                    grid.lookup(p) <= m * 1.0001 + 1.0e-9,
                    "{} above {m} at {p:?}",
                    grid.lookup(p)
                );
            }
        }
    }
    let (_, bricks) = grid.majorants();
    assert_eq!(bricks, [3, 3, 3]);
    assert_eq!(BRICK, 8);
}

fn film_of(scene: &Scene, samples: u32) -> Vec<f32> {
    let prepared = Prepared::new(scene);
    let (w, h) = (scene.render.width, scene.render.height);
    let mut film = Film::new(w, h);
    for rect in tile_grid(w, h, 16) {
        for sample in 0..samples {
            render_tile_prepared(scene, &prepared, rect, sample, &mut film, Isa::detect());
        }
    }
    film.resolve()
}

fn mean_of(film: &[f32], columns: std::ops::Range<u32>, rows: std::ops::Range<u32>, w: u32) -> f32 {
    let mut sum = 0.0f64;
    let mut n = 0u32;
    for y in rows {
        for x in columns.clone() {
            let i = ((y * w + x) * 3) as usize;
            sum += f64::from(film[i] + film[i + 1] + film[i + 2]) / 3.0;
            n += 1;
        }
    }
    (sum / f64::from(n)) as f32
}

/// A furnace: a camera looking at the grid inside a uniform environment of radiance `l`.
fn furnace(grid: GridVolume, l: f32) -> Scene {
    Scene {
        camera: Camera {
            position: Vec3::new(0.0, -1500.0, 0.0),
            target: Vec3::ZERO,
            focal_mm: 35.0,
            sensor_mm: 36.0,
            ..Camera::default()
        },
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
            seed: 3,
            max_depth: 64,
            ..RenderSettings::default()
        },
        smoke: vec![grid],
        ..Scene::default()
    }
}

#[test]
fn a_white_grid_conserves_light_and_a_black_one_takes_its_share() {
    // Radiance l from everywhere: a white, non-absorbing smoke shows l everywhere; albedo 0 shows
    // l exp(-τ) of the ray through the centre.
    let l = 0.8f32;
    for g in [0.0f32, 0.6] {
        let mut grid = blob([32, 32, 32], 0.012);
        grid.g = g;
        let film = film_of(&furnace(grid, l), 128);
        let m = mean_of(&film, 0..16, 0..16, 16);
        assert!((m / l - 1.0).abs() < 0.02, "g {g}: mean {m} against {l}");
    }
    // (A flat slab of smoke, so that the few degrees of the central pixels change the path little.)
    let mut grid = constant([32, 32, 32], 0.0016);
    grid.albedo = Rgb::splat(0.0);
    let tau = {
        let probe = Grid::new(&grid).unwrap();
        let ray = Ray::new(Vec3::new(0.0, -HALF, 0.0), Vec3::new(0.0, 1.0, 0.0));
        optical_depth(&probe, &ray, 2.0 * HALF)
    };
    assert!(
        tau > 0.8 && tau < 2.5,
        "the blob is thick enough to see: τ {tau}"
    );
    let film = film_of(&furnace(grid, l), 128);
    let m = mean_of(&film, 7..9, 7..9, 16);
    let want = l * (-tau).exp();
    assert!((m / want - 1.0).abs() < 0.06, "absorbing: {m} vs {want}");
}

#[test]
fn smoke_that_does_nothing_changes_no_bit() {
    let base = furnace(blob([16, 16, 16], 0.01), 0.7);
    let mut plain = base.clone();
    plain.smoke.clear();
    let want = film_of(&plain, 4);
    assert!(Prepared::new(&plain).volumes.is_none());
    for dead in [
        GridVolume {
            sigma_max: 0.0,
            ..blob([16, 16, 16], 0.01)
        },
        GridVolume {
            max: Vec3::new(-HALF, HALF, HALF),
            ..blob([16, 16, 16], 0.01)
        },
        // Nothing in it: not one voxel above zero.
        grid_of([16, 16, 16], 0.01, |_, _, _| 0.0),
    ] {
        let mut scene = plain.clone();
        scene.smoke = vec![dead];
        // (An empty grid is active, and finds no collision: the rays draw their numbers from the
        // hashed dimensions beyond the Sobol table and change none of the others.)
        assert_eq!(film_of(&scene, 4), want);
    }
    // And a smoke that is there does change the picture.
    assert_ne!(film_of(&base, 4), want);
}

#[test]
fn the_section_round_trips_and_is_written_only_when_there_is_smoke() {
    let mut scene = furnace(blob([16, 12, 20], 0.01), 0.5);
    let bytes = scene.to_rsb();
    assert_eq!(bytes.windows(4).filter(|w| *w == b"SMOK").count(), 1);
    let back = Scene::from_rsb(&bytes).expect("a valid file");
    assert_eq!(back.smoke, scene.smoke);
    assert_eq!(back.to_rsb(), bytes);
    // An engine that does not know the section skips it.
    let mut renamed = bytes.clone();
    for i in 0..renamed.len() - 4 {
        if &renamed[i..i + 4] == b"SMOK" {
            renamed[i..i + 4].copy_from_slice(b"SMOX");
        }
    }
    assert!(Scene::from_rsb(&renamed).unwrap().smoke.is_empty());
    // A frame that does not decode is refused.
    let at = bytes.windows(4).position(|w| w == b"SMKF").unwrap();
    let mut bad = bytes.clone();
    bad[at] = b'X';
    assert!(Scene::from_rsb(&bad).is_err());
    scene.smoke.clear();
    assert!(!scene.to_rsb().windows(4).any(|w| w == b"SMOK"));
}

#[test]
fn the_smoke_feature_is_bit_23() {
    assert_eq!(crate::FEATURE_SMOKE, 1 << 23);
    assert_ne!(crate::FEATURES & crate::FEATURE_SMOKE, 0);
}

/// A sun through a blob of smoke and a flat grey sky.
fn lit_blob() -> Scene {
    let mut grid = blob([24, 24, 24], 0.02);
    grid.albedo = Rgb::new(0.9, 0.9, 0.95);
    grid.g = 0.5;
    let mut scene = furnace(grid, 0.15);
    scene.render.width = 24;
    scene.render.height = 24;
    scene.camera.position = Vec3::new(900.0, -1200.0, 300.0);
    scene.camera.up = Vec3::new(0.0, 0.0, 1.0);
    scene.lights = vec![Light {
        kind: LightKind::Sun,
        direction: Vec3::new(-0.5, 0.8, -0.3).normalize(),
        power: 3.0,
        angle_deg: 0.0,
        ..Light::default()
    }];
    scene
}

#[test]
fn the_same_smoke_renders_the_same_bits_every_time() {
    let scene = lit_blob();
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
fn a_lit_smoke_has_a_pinned_hash_on_every_platform() {
    // The grid, the walk, both trackings and the hashed dimensions use only IEEE add, mul, div,
    // `floor`, `min`, `max`, the deterministic `fmath` `ln`, and integers, so these bits are the
    // same on x86-64 (scalar, SSE2, AVX2), aarch64 and wasm32 (with and without simd128).
    let film = film_of(&lit_blob(), 3);
    assert!(film.iter().all(|v| v.is_finite()));
    assert!(mean_of(&film, 0..24, 0..24, 24) > 0.01);
    assert_eq!(fnv1a(&film), 3_455_248_609, "pinned");
}
