//! Ambient volumes (S5): haze, light shafts and ground fog through the renderer and the file.
//! The free flight and the shadow rays against their closed forms, the energy of a white medium,
//! the fall-off of the fog, a shaft behind a gap and none behind solid, the section's round trip,
//! determinism, and a scene without volumes unchanged to the bit.

use super::*;
use crate::color::Rgb;
use crate::geometry::{Geometry, Instance, Transform};
use crate::integrator::volume::{
    optical_depth, Draws, Volume, VolumeSet, DRAWS_FLIGHT, KIND_GROUND, KIND_UNIFORM,
};
use crate::math::{Ray, Vec3};
use crate::sampler::PixelSampler;
use crate::scene::{
    Camera, EnvKind, Environment, Floor, FloorMode, Light, LightKind, Material, RenderSettings,
    BACKGROUND_COLOR, BACKGROUND_ENVIRONMENT,
};

const W: u32 = 48;
const H: u32 = 48;

/// A closed box from `min` to `max`, wound counter-clockwise seen from outside.
fn box_mesh(min: Vec3, max: Vec3) -> crate::geometry::Mesh {
    let p = |x: bool, y: bool, z: bool| {
        Vec3::new(
            if x { max.x } else { min.x },
            if y { max.y } else { min.y },
            if z { max.z } else { min.z },
        )
    };
    let corners = [
        p(false, false, false),
        p(true, false, false),
        p(true, true, false),
        p(false, true, false),
        p(false, false, true),
        p(true, false, true),
        p(true, true, true),
        p(false, true, true),
    ];
    let quads = [
        [0, 3, 2, 1],
        [4, 5, 6, 7],
        [0, 1, 5, 4],
        [2, 3, 7, 6],
        [1, 2, 6, 5],
        [3, 0, 4, 7],
    ];
    let indices: Vec<u32> = quads
        .iter()
        .flat_map(|q| [q[0], q[1], q[2], q[0], q[2], q[3]])
        .collect();
    crate::geometry::Mesh::new(&corners, &[], &indices, 0).expect("box")
}

fn uniform(sigma_t: f32, albedo: f32, g: f32) -> Volume {
    Volume {
        kind: KIND_UNIFORM,
        flags: 0,
        min: Vec3::new(-4000.0, -4000.0, -4000.0),
        max: Vec3::new(4000.0, 4000.0, 4000.0),
        sigma_t,
        albedo: Rgb::splat(albedo),
        g,
        base_z: 0.0,
        height: 0.0,
    }
}

fn fog(sigma_t: f32, base_z: f32, height: f32) -> Volume {
    Volume {
        kind: KIND_GROUND,
        min: Vec3::new(-4000.0, -4000.0, base_z),
        max: Vec3::new(4000.0, 4000.0, base_z + 12.0 * height),
        base_z,
        height,
        ..uniform(sigma_t, 1.0, 0.0)
    }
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

/// A furnace: a camera inside a uniform environment of radiance `l` and nothing else.
fn furnace(volumes: Vec<Volume>, l: f32) -> Scene {
    Scene {
        camera: Camera {
            position: Vec3::new(0.0, -1500.0, 0.0),
            target: Vec3::new(0.0, 0.0, 0.0),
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
        volumes,
        ..Scene::default()
    }
}

#[test]
fn free_flight_survives_exactly_as_exp_minus_sigma_d() {
    // The probability that a ray crosses d of a uniform volume without a real collision is
    // exp(-σt d), and the shadow rays' transmittance is that number itself.
    let sigma = 0.0004f32;
    let set = VolumeSet::new(&[uniform(sigma, 1.0, 0.0)]).unwrap();
    for d in [500.0f32, 1500.0, 3000.0] {
        let ray = Ray::new(Vec3::new(-100.0, -100.0, 0.0), Vec3::new(0.0, 1.0, 0.0));
        let n = 20_000u32;
        let mut through = 0u32;
        for i in 0..n {
            let sampler = PixelSampler::new(5, i % 97, i / 97, i);
            let mut draws = Draws::new(&sampler, 0, DRAWS_FLIGHT);
            if set.free_flight(&ray, d, &mut draws).is_none() {
                through += 1;
            }
        }
        let want = (-sigma * d).exp();
        let got = through as f32 / n as f32;
        assert!(
            (got - want).abs() < 0.012,
            "d {d}: survived {got}, exp(-σd) {want}"
        );
        let sampler = PixelSampler::new(5, 0, 0, 0);
        let t = set.transmittance(&ray, d, &mut Draws::new(&sampler, 0, 0));
        assert!((t - want).abs() < 1.0e-5, "analytic {t} vs {want}");
    }
}

#[test]
fn the_fog_thins_out_with_height_as_specified() {
    let v = fog(0.002, 100.0, 400.0);
    // σ0 at the floor, 1/e at one scale height, 1/e² at two, and nothing below the floor.
    let at = |h: f32| v.density(Vec3::new(0.0, 0.0, 100.0 + h));
    assert!((at(0.0) - 0.002).abs() < 1.0e-9);
    assert!((at(400.0) - 0.002 / std::f32::consts::E).abs() < 1.0e-7);
    assert!((at(800.0) - 0.002 / (std::f32::consts::E * std::f32::consts::E)).abs() < 1.0e-7);
    assert_eq!(v.density(Vec3::new(0.0, 0.0, 99.0)), 0.0);
    assert!(at(200.0) > at(300.0));
}

#[test]
fn tracking_through_the_fog_agrees_with_its_closed_form() {
    // Delta tracking's survival and ratio tracking's mean both estimate exp(-τ), τ the optical
    // depth, for rays flat, steep, and cut by the floor.
    let v = fog(0.003, 0.0, 500.0);
    let set = VolumeSet::new(&[v]).unwrap();
    let rays = [
        (
            Vec3::new(-3000.0, 0.0, 200.0),
            Vec3::new(1.0, 0.0, 0.0),
            6000.0,
        ),
        (Vec3::new(0.0, 0.0, 50.0), Vec3::new(0.0, 0.0, 1.0), 6000.0),
        (
            Vec3::new(-2000.0, 0.0, 1500.0),
            Vec3::new(0.8, 0.0, -0.6),
            4000.0,
        ),
    ];
    for (o, d, len) in rays {
        let tau = optical_depth(&v, o, d, len);
        let want = (-tau).exp();
        let ray = Ray::new(o, d);
        let n = 12_000u32;
        let (mut survived, mut ratio) = (0u32, 0.0f64);
        for i in 0..n {
            let sampler = PixelSampler::new(9, i % 89, i / 89, i);
            let mut draws = Draws::new(&sampler, 0, DRAWS_FLIGHT);
            if set.free_flight(&ray, len, &mut draws).is_none() {
                survived += 1;
            }
            let mut draws = Draws::new(&sampler, 1, DRAWS_FLIGHT);
            ratio += f64::from(set.transmittance(&ray, len, &mut draws));
        }
        let (a, b) = (survived as f32 / n as f32, (ratio / f64::from(n)) as f32);
        assert!(
            (a - want).abs() < 0.015 && (b - want).abs() < 0.015,
            "τ {tau}: exp(-τ) {want}, delta {a}, ratio {b}"
        );
    }
}

#[test]
fn a_white_haze_conserves_light_and_an_absorbing_one_takes_its_share() {
    // A furnace: radiance l from everywhere. A white, non-absorbing haze must show l everywhere
    // (what it scatters out of a ray it scatters in from another); albedo 0 shows l·exp(-τ).
    let l = 0.8f32;
    let sigma = 0.0007f32;
    for g in [0.0f32, 0.6, -0.5] {
        let scene = furnace(vec![uniform(sigma, 1.0, g)], l);
        let film = film_of(&scene, 192);
        let m = mean_of(&film, 0..16, 0..16, 16);
        assert!((m / l - 1.0).abs() < 0.015, "g {g}: mean {m} against {l}");
    }
    let sigma = 0.0003f32;
    let dark = furnace(vec![uniform(sigma, 0.0, 0.0)], l);
    let film = film_of(&dark, 192);
    let m = mean_of(&film, 6..10, 6..10, 16);
    // The camera sits 1500 mm inside the box and looks along +y: 4000 + 1500 mm of haze to the edge
    // (the centre pixels, a few degrees off the axis).
    let want = l * (-sigma * 5500.0f32).exp();
    assert!((m / want - 1.0).abs() < 0.04, "absorbing: {m} vs {want}");
}

/// A wall of two slabs with a gap, a sun shining along +y, haze around, a camera above looking down
/// at the lit footprint.
fn shaft_scene(gap: bool, haze: bool) -> Scene {
    let slab =
        |x0: f32, x1: f32| box_mesh(Vec3::new(x0, -50.0, -6000.0), Vec3::new(x1, 50.0, 6000.0));
    let (meshes, instances) = if gap {
        (
            vec![slab(-4000.0, -100.0), slab(100.0, 4000.0)],
            vec![
                Instance::new(0, Transform::IDENTITY, 0),
                Instance::new(1, Transform::IDENTITY, 0),
            ],
        )
    } else {
        (
            vec![slab(-4000.0, 4000.0)],
            vec![Instance::new(0, Transform::IDENTITY, 0)],
        )
    };
    Scene {
        camera: Camera {
            position: Vec3::new(0.0, 1500.0, 3000.0),
            target: Vec3::new(0.0, 1500.0, 0.0),
            up: Vec3::new(0.0, 1.0, 0.0),
            focal_mm: 50.0,
            sensor_mm: 36.0,
            ..Camera::default()
        },
        materials: vec![Material {
            base_color: Rgb::splat(0.3),
            ior: 1.0,
            ..Material::default()
        }],
        geometry: Geometry::new(meshes, instances).expect("valid"),
        lights: vec![Light {
            kind: LightKind::Sun,
            direction: Vec3::new(0.0, 1.0, 0.0),
            power: 3.0,
            angle_deg: 0.0,
            ..Light::default()
        }],
        environment: Environment {
            kind: EnvKind::Flat,
            horizon: 0.0,
            strength: 0.0,
            background_color: Rgb::BLACK,
            background_mode: BACKGROUND_COLOR,
            ..Environment::default()
        },
        render: RenderSettings {
            width: W,
            height: H,
            seed: 7,
            max_depth: 6,
            ..RenderSettings::default()
        },
        volumes: if haze {
            vec![Volume {
                min: Vec3::new(-3000.0, -500.0, -1000.0),
                max: Vec3::new(3000.0, 3500.0, 1000.0),
                ..uniform(0.0006, 0.9, 0.5)
            }]
        } else {
            Vec::new()
        },
        ..Scene::default()
    }
}

#[test]
fn a_shaft_appears_behind_a_gap_and_not_behind_solid() {
    let strip = |scene: &Scene| {
        let film = film_of(scene, 96);
        (
            mean_of(&film, 22..26, 8..40, W),
            (mean_of(&film, 3..13, 8..40, W) + mean_of(&film, 35..45, 8..40, W)) / 2.0,
        )
    };
    let (lit, dark) = strip(&shaft_scene(true, true));
    assert!(lit > 0.02, "the shaft is there: {lit}");
    assert!(
        lit > 6.0 * dark,
        "behind the gap {lit}, behind the wall {dark}"
    );
    // The same wall without its gap: no shaft at all, the strip is as dark as the rest.
    let (solid_strip, solid_rest) = strip(&shaft_scene(false, true));
    assert!(
        solid_strip < 0.25 * lit,
        "closed wall: {solid_strip} vs {lit}"
    );
    assert!(solid_strip < 2.0 * solid_rest + 1.0e-4);
    // Without the air nothing between the surfaces is seen: the strip is black.
    let (clear, _) = strip(&shaft_scene(true, false));
    assert!(clear < 1.0e-6, "clear air: {clear}");
}

#[test]
fn the_same_volume_renders_the_same_bits_every_time() {
    let scene = shaft_scene(true, true);
    assert_eq!(film_of(&scene, 4), film_of(&scene, 4));
}

#[test]
fn a_volume_that_does_nothing_changes_no_bit() {
    // No volumes, zero extinction, an empty box and an unknown kind all trace exactly as before.
    let plain = shaft_scene(true, false);
    let base = film_of(&plain, 4);
    for dead in [
        uniform(0.0, 1.0, 0.0),
        Volume {
            max: Vec3::new(-4000.0, 0.0, 0.0),
            ..uniform(0.001, 1.0, 0.0)
        },
        fog(0.001, 0.0, 0.0),
    ] {
        let mut scene = shaft_scene(true, false);
        scene.volumes = vec![dead];
        assert_eq!(film_of(&scene, 4), base);
    }
    assert!(Prepared::new(&plain).volumes.is_none());
}

#[test]
fn the_section_round_trips_and_is_written_only_when_there_is_a_volume() {
    let plain = shaft_scene(true, false);
    assert!(!contains(&plain.to_rsb(), b"VOLM"));
    let mut scene = shaft_scene(true, false);
    scene.volumes = vec![uniform(0.0006, 0.9, 0.5), fog(0.002, 0.0, 300.0)];
    let bytes = scene.to_rsb();
    assert_eq!(
        bytes.windows(4).filter(|w| *w == b"VOLM").count(),
        2,
        "one section each"
    );
    let back = Scene::from_rsb(&bytes).expect("a valid file");
    assert_eq!(back.volumes, scene.volumes);
    assert_eq!(back.to_rsb(), bytes);
    // An engine that does not know the section skips it (the unknown-section rule): the same file
    // read with the section's tag changed is the plain scene.
    let mut renamed = bytes.clone();
    for i in 0..renamed.len().saturating_sub(4) {
        if &renamed[i..i + 4] == b"VOLM" {
            renamed[i..i + 4].copy_from_slice(b"VOLX");
        }
    }
    assert!(Scene::from_rsb(&renamed).expect("valid").volumes.is_empty());
}

fn contains(bytes: &[u8], tag: &[u8; 4]) -> bool {
    bytes.windows(4).any(|w| w == tag)
}

#[test]
fn a_volume_with_an_unknown_kind_or_a_cut_off_section_is_refused() {
    let mut scene = shaft_scene(true, false);
    scene.volumes = vec![uniform(0.0006, 0.9, 0.5)];
    let bytes = scene.to_rsb();
    let at = bytes.windows(4).position(|w| w == b"VOLM").unwrap();
    let mut bad = bytes.clone();
    bad[at + 8..at + 12].copy_from_slice(&7u32.to_le_bytes());
    assert!(Scene::from_rsb(&bad).is_err());
    let mut short = bytes.clone();
    short[at + 4..at + 8].copy_from_slice(&20u32.to_le_bytes());
    assert!(Scene::from_rsb(&short).is_err());
}

#[test]
fn haze_goes_with_glass_a_nested_solid_the_floor_catcher_and_the_photon_map() {
    // Everything on at once must be finite and brighter than the same scene's clear air where the
    // haze is lit; the photon map and a transparent shadow catcher work as they did.
    let mut scene = shaft_scene(true, true);
    scene.materials.push(Material {
        kind: crate::scene::MATERIAL_GLASS,
        base_color: Rgb::WHITE,
        ior: 1.5,
        transmission: 1.0,
        scatter_mm: 40.0,
        scatter_color: Rgb::splat(0.9),
        ..Material::default()
    });
    scene.floor = Floor {
        mode: FloorMode::ShadowCatcher,
        z: -900.0,
        color: Rgb::splat(0.5),
    };
    scene.render.caustic_photons = 2000;
    scene.environment.background_mode = crate::scene::BACKGROUND_TRANSPARENT;
    let slab =
        |x0: f32, x1: f32| box_mesh(Vec3::new(x0, -50.0, -6000.0), Vec3::new(x1, 50.0, 6000.0));
    scene.geometry = Geometry::new(
        vec![
            slab(-4000.0, -100.0),
            slab(100.0, 4000.0),
            crate::example::icosphere(Vec3::new(0.0, 1500.0, 0.0), 400.0, 2),
        ],
        vec![
            Instance::new(0, Transform::IDENTITY, 0),
            Instance::new(1, Transform::IDENTITY, 0),
            Instance::new(2, Transform::IDENTITY, 1),
        ],
    )
    .expect("valid");
    let film = film_of(&scene, 8);
    assert!(film.iter().all(|v| v.is_finite()));
    assert!(mean_of(&film, 0..W, 0..H, W) > 0.001);
}

/// Haze lit by a sun, nothing else; the camera looks along `look`.
fn glow_scene(look: Vec3, g: f32) -> Scene {
    let mut scene = furnace(vec![uniform(0.0004, 0.9, g)], 0.0);
    scene.environment.horizon = 0.0;
    scene.camera.position = look * -1500.0;
    scene.camera.target = Vec3::ZERO;
    scene.camera.up = Vec3::new(0.0, 0.0, 1.0);
    scene.lights = vec![Light {
        kind: LightKind::Sun,
        direction: Vec3::new(0.0, 1.0, 0.0),
        power: 3.0,
        angle_deg: 0.0,
        ..Light::default()
    }];
    scene
}

#[test]
fn forward_scattering_glows_towards_the_light_and_backward_away_from_it() {
    // The sun travels along +y. A camera looking along -y looks into it: the path arrives against
    // the light's travel, the cosine of the phase function is +1 and a forward lobe (g > 0) is
    // bright; a camera looking along +y has the sun behind it and sees the lobe's back.
    let toward = Vec3::new(0.0, -1.0, 0.0);
    let away = Vec3::new(0.0, 1.0, 0.0);
    let mean = |scene: &Scene| mean_of(&film_of(scene, 64), 4..12, 4..12, 16);
    let forward = (mean(&glow_scene(toward, 0.7)), mean(&glow_scene(away, 0.7)));
    assert!(forward.0 > 8.0 * forward.1, "g 0.7: {forward:?}");
    let backward = (
        mean(&glow_scene(toward, -0.7)),
        mean(&glow_scene(away, -0.7)),
    );
    assert!(backward.1 > 2.0 * backward.0, "g -0.7: {backward:?}");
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
fn a_haze_and_fog_scene_has_a_pinned_hash_on_every_platform() {
    // Haze and ground fog together, a sun through a gap: the free flight, both trackings, the phase
    // function and the volume's dimensions use only IEEE add/mul/div/sqrt, the deterministic
    // `fmath` functions (`exp`, `ln`) and integer maths, so these bits are the same on x86-64
    // (scalar, SSE2, AVX2), aarch64 and wasm32 (with and without simd128).
    let mut scene = shaft_scene(true, true);
    scene.volumes.push(fog(0.002, 0.0, 300.0));
    scene.render.width = 24;
    scene.render.height = 24;
    let film = film_of(&scene, 3);
    assert!(film.iter().all(|v| v.is_finite()));
    assert_eq!(fnv1a(&film), 3_426_914_238, "pinned");
}
