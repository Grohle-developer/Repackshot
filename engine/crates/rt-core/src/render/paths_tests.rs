//! The passes that come with the image's own paths (phase K8): the shadow on the floor against the
//! shadow catcher, the reflection against surfaces whose answer is known, that asking for them
//! changes no pixel of the image, and their pinned hashes on every SIMD path
//! (`tests/passes-engine.test.ts` checks the real `rt.wasm` against the same values).

use super::passes_tests::passes_of;
use super::*;
use crate::bsdf::{Bsdf, Lobes};
use crate::color::Rgb;
use crate::math::{Frame, Vec3};
use crate::passes::*;
use crate::scene::{
    Camera, Environment, Floor, FloorMode, Geometry, Instance, Light, LightKind, Material, Mesh,
    RenderSettings, Transform, BACKGROUND_COLOR, BACKGROUND_TRANSPARENT, LIGHT_FLAG_GLOSSY,
};

/// The image and the passes of `mask` as a host renders them, with the scene's own edge samples and
/// photons: `samples` samples of every tile of `tiles`.
pub(crate) fn image_and_paths(
    scene: &Scene,
    mask: u32,
    samples: u32,
    tiles: &[TileRect],
    isa: Isa,
) -> (Film, Passes) {
    let prepared = Prepared::new(scene);
    let (w, h) = (scene.render.width, scene.render.height);
    let maps: Vec<PhotonMap> = (0..samples)
        .filter(|_| prepared.has_caustics())
        .map(|s| PhotonMap::trace(scene, &prepared, s, isa))
        .collect();
    let mut film = Film::new(w, h);
    let mut whole = Passes::new(w, h, mask);
    for &tile in tiles {
        let edges = EdgeMask::of(scene, &prepared, tile, isa);
        let mut pf = PassFilm::region(tile.x, tile.y, tile.w, tile.h, mask);
        for s in 0..samples {
            let map = maps.get(s as usize);
            render_tile_paths(
                scene,
                &prepared,
                map,
                &edges,
                s,
                &mut film,
                Some(&mut pf),
                isa,
            );
        }
        whole.copy_region(tile.x, tile.y, &pf.resolve());
    }
    (film, whole)
}

/// The example's two spheres over the studio floor (the floor mesh of the example is hidden far
/// below), 64 × 48 pixels.
fn packshot(mode: FloorMode, background: u32) -> Scene {
    let mut scene = crate::example::scene();
    let mut instances = scene.geometry.instances().to_vec();
    instances[1] = Instance::new(1, Transform::translation(Vec3::new(0.0, 0.0, -1.0e6)), 1);
    let meshes = std::mem::take(&mut scene.geometry).into_meshes();
    scene.geometry = Geometry::new(meshes, instances).expect("valid");
    scene.floor = Floor {
        mode,
        z: 0.0,
        color: Rgb::new(0.6, 0.7, 0.8),
    };
    scene.environment.background_mode = background;
    scene.render.width = 64;
    scene.render.height = 48;
    scene
}

#[test]
fn the_passes_of_the_paths_change_no_pixel_of_the_image() {
    // The image of each scene with the shadow and the reflection beside it keeps its pinned hash:
    // the path tracer takes the same path whoever listens to it.
    let hash = |scene: &Scene| {
        let tiles = tile_grid(scene.render.width, scene.render.height, 32);
        let (film, p) = image_and_paths(scene, PASS_ALL, 4, &tiles, Isa::detect());
        assert!(
            p.reflection.iter().any(|&v| v > 0.0),
            "there is a reflection"
        );
        Plane::F32(&film.resolve()).fnv1a()
    };
    for (scene, pinned) in [
        (crate::example::scene(), super::tests::PINNED_EXAMPLE_4SPP),
        (
            crate::example::e5_scene(false),
            super::tests::PINNED_E5_HDRI_4SPP,
        ),
        (
            crate::example::e5b_scene(),
            super::tests::PINNED_E5B_CAUSTICS_4SPP,
        ),
        (
            crate::example::e11_scene(),
            super::tests::PINNED_E11_EDGES_4SPP,
        ),
    ] {
        assert_eq!(hash(&scene), pinned);
    }
}

#[test]
fn the_shadow_goes_under_the_cut_out_of_the_objects() {
    // A transparent render over a shadow catcher has, as alpha, the objects and the shadow in one;
    // the alpha pass over the shadow pass, composited as two layers (a over s: a + (1 - a) s), is
    // the same alpha at every pixel, the half-covered ones of the edges included.
    for k in [1, 3] {
        let mut scene = packshot(FloorMode::ShadowCatcher, BACKGROUND_TRANSPARENT);
        scene.render.edge_supersample = k;
        let tiles = tile_grid(64, 48, 16);
        let (film, p) = image_and_paths(&scene, PASS_SHADOW, 8, &tiles, Isa::detect());
        let prepared = Prepared::new(&scene);
        let mut covered = Passes::new(64, 48, PASS_ALPHA);
        for &tile in &tiles {
            let edges = EdgeMask::of(&scene, &prepared, tile, Isa::detect());
            let mut pf = PassFilm::region(tile.x, tile.y, tile.w, tile.h, PASS_ALPHA);
            for s in 0..8 {
                render_tile_albedo_edges(&scene, &prepared, &edges, s, &mut pf, Isa::detect());
            }
            covered.copy_region(tile.x, tile.y, &pf.resolve());
        }
        let image = film.resolve_alpha();
        let (mut dark, mut edge) = (0, 0);
        for (i, &shown) in image.iter().enumerate() {
            let (a, s) = (covered.alpha[i], p.shadow[i]);
            let both = a + (1.0 - a) * s;
            assert!(
                (both - shown).abs() < 1.0e-5,
                "pixel {i}: {a} over {s} is {both}, the image's alpha {}",
                shown
            );
            dark += usize::from(s > 0.5);
            edge += usize::from(a > 0.0 && a < 1.0 && s > 0.0);
        }
        assert!(dark > 50, "{dark} dark pixels");
        assert!(edge > 5, "{edge} pixels half object, half shadow");
    }
}

#[test]
fn the_shadow_is_the_same_on_a_visible_floor_and_there_is_none_without_a_floor() {
    let shadow = |mode, background| {
        let scene = packshot(mode, background);
        image_and_paths(
            &scene,
            PASS_SHADOW,
            4,
            &tile_grid(64, 48, 32),
            Isa::detect(),
        )
        .1
        .shadow
    };
    let catcher = shadow(FloorMode::ShadowCatcher, BACKGROUND_TRANSPARENT);
    assert!(catcher.iter().any(|&s| s > 0.5));
    assert_eq!(shadow(FloorMode::Visible, BACKGROUND_COLOR), catcher);
    assert!(shadow(FloorMode::None, BACKGROUND_COLOR)
        .iter()
        .all(|&s| s == 0.0));
}

/// A quad facing the camera, lit by one delta sun at 45°, in a black world: every pixel of its
/// centre has one light path, whose answer is the BSDF's.
fn lit_quad(material: Material, depth: u32, flags: u32) -> Scene {
    let p = [
        Vec3::new(-100.0, 0.0, -100.0),
        Vec3::new(100.0, 0.0, -100.0),
        Vec3::new(100.0, 0.0, 100.0),
        Vec3::new(-100.0, 0.0, 100.0),
    ];
    let n = [Vec3::new(0.0, -1.0, 0.0); 4];
    let quad = Mesh::new(&p, &n, &[0, 1, 2, 0, 2, 3], 0).expect("valid");
    Scene {
        camera: Camera {
            position: Vec3::new(0.0, -100.0, 0.0),
            target: Vec3::ZERO,
            focal_mm: 50.0,
            sensor_mm: 36.0,
            ortho: true,
            ortho_width: 10.0,
            ..Camera::default()
        },
        materials: vec![material],
        geometry: Geometry::from_meshes(vec![quad]),
        lights: vec![Light {
            kind: LightKind::Sun,
            direction: Vec3::new(0.0, 1.0, -0.4),
            power: 3.0,
            angle_deg: 0.0,
            flags,
            ..Light::default()
        }],
        environment: Environment {
            strength: 0.0,
            background_color: Rgb::BLACK,
            background_mode: BACKGROUND_COLOR,
            ..Environment::default()
        },
        render: RenderSettings {
            width: 4,
            height: 4,
            max_depth: depth,
            ..RenderSettings::default()
        },
        ..Scene::default()
    }
}

#[test]
fn the_reflection_is_what_the_specular_lobes_of_the_first_surface_send() {
    let paint = Material {
        base_color: Rgb::new(0.7, 0.3, 0.1),
        roughness: 0.4,
        coat: 1.0,
        coat_roughness: 0.3,
        ..Material::default()
    };
    let scene = lit_quad(paint.clone(), 1, LIGHT_FLAG_GLOSSY);
    let tiles = tile_grid(4, 4, 32);
    let (film, p) = image_and_paths(&scene, PASS_REFLECTION, 2, &tiles, Isa::detect());
    // By hand: f of the specular lobes alone times the irradiance.
    let bsdf = Bsdf::surface(&paint, true);
    let frame = Frame::from_normal(Vec3::new(0.0, -1.0, 0.0));
    let wo = frame.to_local(Vec3::new(0.0, -1.0, 0.0));
    let to_sun = -scene.lights[0].direction.normalize();
    let wi = frame.to_local(to_sun);
    let all = bsdf.eval(wo, wi, Lobes::All) * (3.0 * wi.z);
    let diffuse = bsdf.eval(wo, wi, Lobes::Diffuse) * (3.0 * wi.z);
    let image = film.resolve();
    for px in 0..16 {
        for (c, (a, d)) in [(all.r, diffuse.r), (all.g, diffuse.g), (all.b, diffuse.b)]
            .into_iter()
            .enumerate()
        {
            let got = p.reflection[px * 3 + c];
            assert!(
                (image[px * 3 + c] - a).abs() < 1.0e-4 * a,
                "the image is f E"
            );
            assert!(
                (got - (a - d)).abs() < 1.0e-4 * a && got > 0.01 * a,
                "channel {c}: {got}, not {}",
                a - d
            );
        }
    }
    // A light that only lights the diffuse lobe reflects nothing.
    let (film, p) = image_and_paths(
        &lit_quad(paint, 1, 0),
        PASS_REFLECTION,
        2,
        &tiles,
        Isa::detect(),
    );
    assert!(film.resolve().iter().all(|&v| v > 0.0));
    assert!(p.reflection.iter().all(|&v| v == 0.0));
}

#[test]
fn a_matt_surface_reflects_nothing_and_a_metal_everything() {
    // Under a whole studio and several bounces: the matt sphere's reflection is black; the metal's
    // is the image itself, whatever the path found afterwards.
    let mut scene = packshot(FloorMode::Visible, BACKGROUND_COLOR);
    scene.environment.background_color = Rgb::BLACK;
    let matt = Material {
        base_color: Rgb::new(0.8, 0.5, 0.2),
        ior: 1.0,
        ..Material::default()
    };
    let metal = Material {
        base_color: Rgb::new(0.9, 0.7, 0.4),
        metallic: 1.0,
        roughness: 0.2,
        ..Material::default()
    };
    scene.materials = vec![matt, Material::default(), metal];
    let tiles = tile_grid(64, 48, 32);
    let isa = Isa::detect();
    let (film, p) = image_and_paths(&scene, PASS_REFLECTION, 4, &tiles, isa);
    let ids = passes_of(&scene, PASS_ALPHA | PASS_PART_ID, 4, &tiles, isa);
    let image = film.resolve();
    let (mut matts, mut metals) = (0, 0);
    for i in 0..64 * 48 {
        let (r, c) = (&p.reflection[i * 3..i * 3 + 3], &image[i * 3..i * 3 + 3]);
        // The floor is Lambertian, the backdrop is seen straight.
        if ids.alpha[i] == 0.0 || (ids.alpha[i] == 1.0 && ids.part_id[i] == 1) {
            assert_eq!(r, [0.0; 3], "pixel {i}");
            matts += usize::from(ids.alpha[i] == 1.0);
        } else if ids.alpha[i] == 1.0 && ids.part_id[i] == 3 {
            for k in 0..3 {
                assert!((r[k] - c[k]).abs() <= 1.0e-5 * c[k].max(1.0), "pixel {i}");
            }
            assert!(c[0] > 0.0);
            metals += 1;
        }
    }
    assert!(matts > 100 && metals > 10, "{matts} matt, {metals} metal");
}

#[test]
fn glass_reflects_outside_and_what_comes_through_it_is_not_a_reflection() {
    // A glass plate in front of a bright matt wall, in a black world: what is seen is the wall
    // through the plate, so nothing is reflected; with a bright sky behind the camera instead, the
    // plate's outside reflects it.
    let glass = Material {
        base_color: Rgb::WHITE,
        transmission: 1.0,
        roughness: 0.0,
        ior: 1.5,
        ..Material::default()
    };
    let mut scene = lit_quad(glass, 6, LIGHT_FLAG_GLOSSY);
    scene.lights.clear();
    scene.environment.strength = 1.0;
    let tiles = tile_grid(4, 4, 32);
    let (film, p) = image_and_paths(&scene, PASS_REFLECTION, 64, &tiles, Isa::detect());
    let image: f32 = film.resolve().iter().sum::<f32>() / 48.0;
    let reflected: f32 = p.reflection.iter().sum::<f32>() / 48.0;
    assert!(image > 0.0);
    // Fresnel at normal incidence, 4 %: the rest of what the plate shows came through it.
    let share = reflected / image;
    assert!((0.005..0.15).contains(&share), "{share}");
}

#[test]
fn blocks_of_an_adaptive_round_add_the_bits_the_tile_would() {
    let mut scene = packshot(FloorMode::Visible, BACKGROUND_COLOR);
    scene.render.edge_supersample = 2;
    let prepared = Prepared::new(&scene);
    let isa = Isa::detect();
    let tile = TileRect {
        x: 0,
        y: 0,
        w: 32,
        h: 32,
    };
    let edges = EdgeMask::of(&scene, &prepared, tile, isa);
    let run = |blocks: bool| {
        let mut film = Film::region(0, 0, 32, 32);
        let mut pf = PassFilm::region(0, 0, 32, 32, PASS_ALL);
        for s in 0..2 {
            let (p, f) = (Some(&mut pf), &mut film);
            render_tile_paths(&scene, &prepared, None, &edges, s, f, p, isa);
        }
        for rect in tile_grid(32, 32, if blocks { 8 } else { 32 }) {
            let mut part = film.cut(rect.x, rect.y, rect.w, rect.h);
            let mut paths = pf.cut_paths(rect.x, rect.y, rect.w, rect.h);
            for s in 2..5 {
                let (p, f) = (Some(&mut paths), &mut part);
                render_block_paths(&scene, &prepared, None, &edges, rect, s, f, p, isa);
            }
            film.copy_region(&part);
            pf.paste_paths(&paths);
        }
        (film, pf)
    };
    let (tiles, blocks) = (run(false), run(true));
    assert_eq!(tiles, blocks);
    assert!(tiles.1.path_weight.iter().all(|&w| w == 5.0));
    // And they are what five samples of the tile add.
    let mut whole = PassFilm::region(0, 0, 32, 32, PASS_ALL);
    let mut film = Film::region(0, 0, 32, 32);
    for s in 0..5 {
        let (p, f) = (Some(&mut whole), &mut film);
        render_tile_paths(&scene, &prepared, None, &edges, s, f, p, isa);
    }
    assert_eq!(whole, tiles.1);
}

#[test]
fn the_shadow_and_the_reflection_of_the_example_have_pinned_hashes_on_every_platform() {
    // 4 samples: the reflection of the example, and the shadow of the example with the studio floor
    // 1 mm above its floor mesh, at 96 × 72.
    let mut floored = crate::example::scene();
    floored.floor = Floor {
        mode: FloorMode::Visible,
        z: 1.0,
        color: Rgb::splat(0.5),
    };
    (floored.render.width, floored.render.height) = (96, 72);
    for (scene, mask, pinned) in [
        (
            crate::example::scene(),
            PASS_REFLECTION,
            PINNED_PASS_REFLECTION,
        ),
        (floored, PASS_SHADOW, PINNED_PASS_SHADOW),
    ] {
        let tiles = tile_grid(scene.render.width, scene.render.height, 32);
        let mut odd = tile_grid(scene.render.width, scene.render.height, 7);
        odd.reverse();
        for isa in Isa::available() {
            for tiles in [&tiles, &odd] {
                let (_, p) = image_and_paths(&scene, mask, 4, tiles, isa);
                let got = p.planes()[0].fnv1a();
                eprintln!("pass {mask} on {}: {got:#010x}", isa.name());
                assert_eq!(got, pinned, "pass {mask} on {}", isa.name());
            }
        }
    }
}

/// The pinned hash of the shadow pass of the example over the studio floor.
pub(crate) const PINNED_PASS_SHADOW: u32 = 0x75d3_1cae;
/// The pinned hash of the reflection pass of the example (`rt --write-example`).
pub(crate) const PINNED_PASS_REFLECTION: u32 = 0x8058_c112;
