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
    Camera, Environment, Floor, FloorMode, Geometry, Instance, Light, LightGroups, LightKind,
    Material, Mesh, RenderSettings, Transform, BACKGROUND_COLOR, BACKGROUND_ENVIRONMENT,
    BACKGROUND_TRANSPARENT, LIGHT_FLAG_GLOSSY, MATERIAL_EMISSIVE, MATERIAL_FLAG_LIGHT,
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

/// Every light, emitter and the environment in a group of its own (round and round the eight), the
/// backdrop in the last.
fn grouped(mut scene: Scene) -> Scene {
    let lights = scene.lights.len() as u32;
    scene.light_groups = Some(LightGroups {
        environment: 1,
        backdrop: 7,
        lights: (0..lights).map(|i| (2 + i) % 7).collect(),
        materials: (0..scene.materials.len() as u32).map(|i| i % 7).collect(),
    });
    scene
}

#[test]
fn the_light_groups_together_are_the_image() {
    // The roadmap's acceptance: the sum of the groups equals the render (±1e-4), in scenes with
    // everything that gives light and every way a path finds it: an HDRI over a background image
    // through glass, a sky and its sun, caustics, the clamp, edge samples, a catcher, emitters and
    // lamps in a room, IES lights, the lens's filters and their connections, textures and programs
    // that emit, a front glass, ambient particles. The image itself does not change by a bit.
    let mut clamped = crate::example::e5b_scene();
    clamped.render.clamp_indirect = 0.5;
    let mut emitter = packshot(FloorMode::Visible, BACKGROUND_ENVIRONMENT);
    emitter.materials[2] = Material {
        kind: MATERIAL_EMISSIVE,
        emission: Rgb::WHITE,
        emission_power: 4.0,
        flags: MATERIAL_FLAG_LIGHT,
        ..emitter.materials[2].clone()
    };
    let catcher = packshot(FloorMode::ShadowCatcher, BACKGROUND_ENVIRONMENT);
    let mut scenes = vec![
        ("example", crate::example::scene()),
        ("HDRI", crate::example::e5_scene(false)),
        ("sky", crate::example::e5_scene(true)),
        ("caustics", crate::example::e5b_scene()),
        ("clamp", clamped),
        ("edges", crate::example::e11_scene()),
        ("catcher", catcher),
        ("emitter", emitter),
        ("room", crate::example::k3_room()),
        ("IES", crate::example::l5_scene()),
        ("filters", crate::example::o3a_scene()),
        ("textures", crate::example::m2b_scene()),
        ("programs", crate::example::m3b_scene()),
        ("front glass", crate::example::s3_glass_scene()),
        ("particles", crate::example::ambient_scene()),
        ("media", crate::example::e9_scene()),
    ];
    for (name, scene) in &mut scenes {
        (scene.render.width, scene.render.height) = (48, 36);
        let scene = grouped(scene.clone());
        let tiles = tile_grid(48, 36, 32);
        let isa = Isa::detect();
        let (plain, _) = image_and_paths(&scene, 0, 3, &tiles, isa);
        let (film, p) = image_and_paths(&scene, PASS_LIGHTS | PASS_REFLECTION, 3, &tiles, isa);
        assert_eq!(film, plain, "{name}: the image");
        let image = film.resolve();
        for (i, &c) in image.iter().enumerate() {
            let sum: f32 = p.lights.iter().map(|l| l[i]).sum();
            assert!(
                (sum - c).abs() <= 1.0e-4 * c.max(1.0),
                "{name}, value {i}: the groups add up to {sum}, the image is {c}"
            );
        }
        let used = p
            .lights
            .iter()
            .filter(|l| l.iter().any(|&v| v > 0.0))
            .count();
        assert!(used >= 2, "{name}: {used} groups give light");
        // The reflection is the same beside the groups and alone.
        let (_, alone) = image_and_paths(&scene, PASS_REFLECTION, 3, &tiles, isa);
        for (i, (a, b)) in p.reflection.iter().zip(&alone.reflection).enumerate() {
            assert!(
                (a - b).abs() <= 1.0e-4 * b.max(1.0),
                "{name}, reflection {i}"
            );
        }
    }
}

#[test]
fn each_group_is_the_image_of_its_lights_alone() {
    // Delta lights on a matt floor: what each group holds is exactly what its light gives when the
    // others are off (every other scene only agrees on average).
    let mut scene = lit_quad(
        Material {
            base_color: Rgb::splat(0.6),
            ior: 1.0,
            ..Material::default()
        },
        1,
        LIGHT_FLAG_GLOSSY,
    );
    let mut second = scene.lights[0].clone();
    second.direction = Vec3::new(0.5, 1.0, 0.0);
    second.color = Rgb::new(1.0, 0.5, 0.1);
    second.power = 2.0;
    scene.lights.push(second);
    scene.light_groups = Some(LightGroups {
        lights: vec![4, 2],
        ..LightGroups::default()
    });
    let tiles = tile_grid(4, 4, 32);
    let mean = |v: &[f32], c: usize| v.iter().skip(c).step_by(3).sum::<f32>() / 16.0;
    let (_, p) = image_and_paths(&scene, PASS_LIGHTS, 1024, &tiles, Isa::detect());
    for (light, group) in [(0usize, 4usize), (1, 2)] {
        let mut alone = scene.clone();
        alone.lights = vec![scene.lights[light].clone()];
        let (film, _) = image_and_paths(&alone, 0, 4, &tiles, Isa::detect());
        let image = film.resolve();
        for c in 0..3 {
            let (got, want) = (mean(&p.lights[group], c), mean(&image, c));
            assert!((got - want).abs() < 0.02 * want, "{got}, not {want}");
        }
    }
    for g in [0, 1, 3, 5, 6, 7] {
        assert!(p.lights[g].iter().all(|&v| v == 0.0), "group {g}");
    }
}

#[test]
fn a_mix_of_the_groups_is_the_render_of_the_mixed_lights() {
    // The roadmap's second acceptance (±2 %): the example's panel at twice its power and in another
    // colour, its studio at a third, its emitter at a half: the linear combination of the groups
    // and the render of the scene with those lights have the same light, region by region.
    let mut scene = packshot(FloorMode::Visible, BACKGROUND_ENVIRONMENT);
    (scene.render.width, scene.render.height) = (32, 24);
    scene.materials[2] = Material {
        kind: MATERIAL_EMISSIVE,
        emission: Rgb::WHITE,
        emission_power: 2.0,
        flags: MATERIAL_FLAG_LIGHT,
        ..scene.materials[2].clone()
    };
    scene.light_groups = Some(LightGroups {
        environment: 1,
        backdrop: 7,
        lights: vec![0],
        materials: vec![0, 0, 2],
    });
    let mix = [
        (0usize, Rgb::new(2.0, 1.0, 0.5)),
        (1, Rgb::splat(1.0 / 3.0)),
        (2, Rgb::splat(0.5)),
    ];
    let tiles = tile_grid(32, 24, 32);
    let isa = Isa::detect();
    let samples = 1024;
    let (_, p) = image_and_paths(&scene, PASS_LIGHTS, samples, &tiles, isa);
    let mut real = scene.clone();
    real.lights[0].color = real.lights[0].color * mix[0].1;
    real.environment.strength /= 3.0;
    real.materials[2].emission_power *= 0.5;
    real.render.seed = 99;
    let (film, _) = image_and_paths(&real, 0, samples, &tiles, isa);
    let image = film.resolve();
    // Blocks of 8 × 8 pixels.
    for by in 0..3 {
        for bx in 0..4 {
            for c in 0..3 {
                let (mut mixed, mut want) = (0.0, 0.0);
                for y in by * 8..by * 8 + 8 {
                    for x in bx * 8..bx * 8 + 8 {
                        let i = (y * 32 + x) * 3 + c;
                        want += image[i];
                        for (g, f) in mix {
                            mixed += p.lights[g][i] * [f.r, f.g, f.b][c];
                        }
                    }
                }
                assert!(
                    (mixed - want).abs() < 0.02 * want,
                    "block ({bx}, {by}) channel {c}: {mixed}, not {want}"
                );
            }
        }
    }
}

#[test]
fn the_light_groups_travel_in_the_file_and_a_wrong_one_is_refused() {
    let plain = crate::example::scene();
    let scene = grouped(plain.clone());
    let bytes = scene.to_rsb();
    assert_eq!(
        Scene::from_rsb(&bytes).expect("valid").light_groups,
        scene.light_groups
    );
    assert_eq!(
        bytes.len(),
        plain.to_rsb().len() + 8 + 16 + 4 * (scene.lights.len() + scene.materials.len()),
        "a scene without groups has no section"
    );
    let with = |f: &dyn Fn(&mut LightGroups)| {
        let mut s = scene.clone();
        f(s.light_groups.as_mut().expect("groups"));
        Scene::from_rsb(&s.to_rsb())
    };
    assert!(with(&|g| g.environment = 8).is_err());
    assert!(with(&|g| g.materials[0] = 9).is_err());
    assert!(with(&|g| g.lights.push(0)).is_err());
    assert!(with(&|g| g.materials.push(0)).is_err());
    assert!(with(&|g| g.materials.clear()).is_ok());
    // An update replaces them.
    let mut kept = scene.clone();
    kept.update_from_rsb(&plain.to_rsb()).expect("valid");
    assert_eq!(kept.light_groups, None);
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
