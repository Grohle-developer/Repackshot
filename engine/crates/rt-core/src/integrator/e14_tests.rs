//! E14: the two depth budgets and the clamp that counts the bounces after a diffuse or glossy one.
//!
//! The scenes: a stack of smooth glass slabs over a bright panel (its transmitted radiance has a
//! closed form that needs about two events per slab), a diffuse floor under a glass slab and an
//! emitter (a diffuse-then-glass path), and the lens stack of [`crate::example::e14_scene`].

use super::tests::{
    black_world, box_mesh, faceted_sphere, floor_quad, lambert, mean_where, ortho_down, render,
    settings, uniform_world,
};
use super::*;
use crate::color::Rgb;
use crate::image::Film;
use crate::render::{render_tile_prepared, TileRect};
use crate::scene::{
    Camera, Geometry, Instance, Material, Mesh, RenderSettings, Transform, MATERIAL_EMISSIVE,
    MATERIAL_GLASS,
};

fn glass(roughness: f32) -> Material {
    Material {
        kind: MATERIAL_GLASS,
        base_color: Rgb::WHITE,
        roughness,
        ior: 1.5,
        transmission: 1.0,
        ..Material::default()
    }
}

fn emitter(radiance: f32) -> Material {
    Material {
        kind: MATERIAL_EMISSIVE,
        emission: Rgb::WHITE,
        emission_power: radiance,
        ..Material::default()
    }
}

/// The big quad at height `z`, facing up, material 1.
fn panel(z: f32) -> Mesh {
    let q = floor_quad(3000.0);
    Mesh::new(
        &(0..q.vertex_count())
            .filter_map(|i| q.position(i))
            .map(|p| p + Vec3::new(0.0, 0.0, z))
            .collect::<Vec<_>>(),
        &[],
        q.indices(),
        1,
    )
    .expect("panel")
}

/// `n` slabs of smooth glass, 2 mm thick, 8 mm apart (the first one's bottom at z = 0), over an
/// emitter of radiance 1 at z = -50, in a black world, seen straight down: 2n glass surfaces.
fn slab_stack(n: u32, max_depth: u32, glass_depth: u32) -> Scene {
    let mut meshes = vec![panel(-50.0)];
    let mut instances = vec![Instance::new(0, Transform::IDENTITY, 1)];
    for k in 0..n {
        let z = 10.0 * k as f32;
        meshes.push(box_mesh(
            Vec3::new(-1000.0, -1000.0, z),
            Vec3::new(1000.0, 1000.0, z + 2.0),
        ));
        instances.push(Instance::new(k + 1, Transform::IDENTITY, 0));
    }
    Scene {
        camera: ortho_down(0.0, 0.0, 40.0),
        materials: vec![glass(0.0), emitter(1.0)],
        geometry: Geometry::new(meshes, instances).expect("geometry"),
        environment: black_world(),
        render: RenderSettings {
            max_depth,
            glass_depth,
            ..settings(8, 8)
        },
        ..Scene::default()
    }
}

/// The light a stack of `surfaces` lossless interfaces of reflectance `r` lets through, every
/// reflection kept between them (incoherent): `(1 - r) / (1 + (surfaces - 1) r)`.
fn stack_transmittance(surfaces: u32, r: f64) -> f64 {
    (1.0 - r) / (1.0 + f64::from(surfaces - 1) * r)
}

fn reflectance() -> f64 {
    f64::from(crate::bsdf::fresnel_dielectric(1.0, 1.5))
}

fn mean(film: &Film) -> f64 {
    mean_where(film, 1, |_, _| true)
}

#[test]
fn a_stack_of_slabs_is_black_at_depth_8_and_right_with_the_glass_depth() {
    // Eight slabs: sixteen surfaces between the camera and the panel, and the reflections
    // between them make the closed form of a stack. Before E14 a path ended after 8 events, so
    // the panel was never reached.
    let r = reflectance();
    let want = stack_transmittance(16, r);
    assert!((want - 0.6).abs() < 1.0e-3, "{want}");
    let old = mean(&render(&slab_stack(8, 8, 0), 64));
    assert!(old < 1.0e-6, "the panel is behind 16 events: {old}");
    // Eight events of the diffuse budget do not matter: nothing here is diffuse.
    let new = mean(&render(&slab_stack(8, 8, 128), 256));
    assert!(
        (new / want - 1.0).abs() < 0.015,
        "the stack passes {new}, closed form {want}"
    );
    // And the old counter set high enough agrees with both.
    let high = mean(&render(&slab_stack(8, 128, 0), 256));
    assert!(
        (high / want - 1.0).abs() < 0.015,
        "one counter at 128: {high}, closed form {want}"
    );
    // A specular budget of 10 cannot reach the panel (16 events), and one of 16 reaches it with
    // the straight paths only: T is the product (1 - r)^16.
    assert!(mean(&render(&slab_stack(8, 8, 10), 64)) < 1.0e-6);
    let straight = (1.0 - r).powi(16);
    let at_16 = mean(&render(&slab_stack(8, 8, 16), 256));
    assert!(
        (at_16 / straight - 1.0).abs() < 0.02,
        "{at_16} vs {straight}"
    );
}

#[test]
fn more_slabs_follow_the_closed_form() {
    let r = reflectance();
    for n in [2u32, 4, 6] {
        let want = stack_transmittance(2 * n, r);
        let got = mean(&render(&slab_stack(n, 4, 96), 256));
        assert!(
            (got / want - 1.0).abs() < 0.015,
            "{n} slabs: {got} vs {want}"
        );
    }
}

#[test]
fn a_pure_delta_chain_is_not_clamped_and_a_diffuse_then_glass_path_is() {
    let r = reflectance();
    let want = stack_transmittance(16, r);
    // Camera, glass, ..., glass, emitter: nothing after the camera is diffuse or glossy. The clamp
    // of 0.5 leaves it whole in the new mode and cuts it in the old one (at depth 128 so that
    // the old one gets there at all).
    let clamped = |mut s: Scene| {
        s.render.clamp_indirect = 0.5;
        mean(&render(&s, 256))
    };
    let new = clamped(slab_stack(8, 8, 128));
    assert!(
        (new / want - 1.0).abs() < 0.015,
        "delta chain kept: {new} vs {want}"
    );
    let old = clamped(slab_stack(8, 128, 0));
    assert!(old < 0.51 * want, "every bounce counted: {old}");
    // A diffuse floor under a glass slab and a bright ceiling beyond: the light comes by
    // diffuse, glass, glass, emitter, and is clamped in both modes.
    let under_glass = |glass_depth: u32, clamp: f32| {
        let mut s = diffuse_under_glass(glass_depth);
        s.render.clamp_indirect = clamp;
        mean_where(&render(&s, 256), 1, |x, y| {
            (3..5).contains(&x) && (3..5).contains(&y)
        })
    };
    let whole = under_glass(64, 0.0);
    assert!(whole > 3.0, "the ceiling lights the floor: {whole}");
    for glass_depth in [0, 64] {
        let cut = under_glass(glass_depth, 0.5);
        assert!(cut < 0.55 && cut > 0.0, "mode {glass_depth}: {cut}");
    }
}

/// A grey floor at z = 0, a smooth glass slab over it (z from 20 to 22), a ceiling emitter of
/// radiance 40 at z = 60 over y > 60 only, seen by an orthographic camera at 45 degrees from the
/// -y side, so that nothing is between it and the floor.
fn diffuse_under_glass(glass_depth: u32) -> Scene {
    let ceiling = Mesh::new(
        &[
            Vec3::new(-3000.0, 60.0, 60.0),
            Vec3::new(3000.0, 60.0, 60.0),
            Vec3::new(3000.0, 3000.0, 60.0),
            Vec3::new(-3000.0, 3000.0, 60.0),
        ],
        &[],
        &[0, 2, 1, 0, 3, 2],
        2,
    )
    .expect("ceiling");
    let meshes = vec![
        floor_quad(3000.0),
        box_mesh(
            Vec3::new(-3000.0, -3000.0, 20.0),
            Vec3::new(3000.0, 3000.0, 22.0),
        ),
        ceiling,
    ];
    let instances = vec![
        Instance::new(0, Transform::IDENTITY, 0),
        Instance::new(1, Transform::IDENTITY, 1),
        Instance::new(2, Transform::IDENTITY, 2),
    ];
    let s = 0.5f32.sqrt();
    Scene {
        camera: Camera {
            position: Vec3::new(0.0, -2000.0 * s, 2000.0 * s),
            target: Vec3::ZERO,
            up: Vec3::new(0.0, 0.0, 1.0),
            ortho: true,
            ortho_width: 40.0,
            ..Camera::default()
        },
        materials: vec![lambert(0.8), glass(0.0), emitter(40.0)],
        geometry: Geometry::new(meshes, instances).expect("geometry"),
        environment: black_world(),
        render: RenderSettings {
            max_depth: 8,
            glass_depth,
            ..settings(8, 8)
        },
        ..Scene::default()
    }
}

#[test]
fn a_glass_sphere_in_a_white_furnace_still_comes_out_white_with_the_new_budgets() {
    // The estimator stays unbiased: truncating by two budgets, and starting the roulette on the
    // vertices that are not specular, leaves a lossless glass sphere in a uniform world of radiance
    // one at radiance one (within what the truncation at 64 events drops).
    for roughness in [0.0f32, 0.3] {
        let scene = Scene {
            camera: Camera {
                position: Vec3::new(0.0, -1000.0, 0.0),
                target: Vec3::ZERO,
                up: Vec3::new(0.0, 0.0, 1.0),
                ortho: true,
                ortho_width: 260.0,
                ..Camera::default()
            },
            materials: vec![glass(roughness)],
            geometry: Geometry::from_meshes(vec![faceted_sphere(Vec3::ZERO, 100.0, 3)]),
            environment: uniform_world(1.0),
            render: RenderSettings {
                // A rough lobe spends the diffuse budget: as many as the old test had in all.
                max_depth: if roughness == 0.0 { 8 } else { 64 },
                glass_depth: 64,
                ..settings(16, 16)
            },
            ..Scene::default()
        };
        let film = render(&scene, 256);
        let m = mean(&film);
        assert!(m > 0.98 && m < 1.02, "roughness {roughness}: mean {m}");
    }
}

fn with_depth(mut scene: Scene, depth: u32) -> Scene {
    scene.render.max_depth = depth;
    scene
}

#[test]
fn the_lens_stack_agrees_with_a_reference_at_a_very_high_single_depth() {
    // The new budgets against the old counter at 512: the same image up to noise (what the
    // diffuse budget drops is what a 3 % tube lets pass at the ninth diffuse bounce).
    let reference = render(&with_depth(crate::example::e14_scene(0), 512), 96);
    let new = render(&crate::example::e14_scene(256), 96);
    let (a, b) = (mean(&reference), mean(&new));
    assert!(a > 0.05, "the reference is lit: {a}");
    assert!((b / a - 1.0).abs() < 0.015, "{b} vs {a}");
    // Quadrant by quadrant too.
    for (qx, qy) in [(0u32, 0u32), (1, 0), (0, 1), (1, 1)] {
        let q = |f: &Film| mean_where(f, 1, |x, y| x / 32 == qx && y / 32 == qy);
        let (a, b) = (q(&reference), q(&new));
        assert!((b / a - 1.0).abs() < 0.03, "quadrant {qx},{qy}: {b} vs {a}");
    }
    // At depth 8 with the old counter, the inside of the stack is black where the new one is lit.
    let old = render(&crate::example::e14_scene(0), 96);
    let middle = |f: &Film| mean_where(f, 1, |x, y| (28..36).contains(&x) && (28..36).contains(&y));
    assert!(
        middle(&old) < 0.05 * middle(&new),
        "{} vs {}",
        middle(&old),
        middle(&new)
    );
}

#[test]
fn the_new_mode_is_deterministic_whatever_the_tiles_and_their_order() {
    let scene = crate::example::e14_scene(48);
    let whole = render(&scene, 4);
    let prepared = Prepared::new(&scene);
    let mut film = Film::new(64, 64);
    // Tiles of 16 in reverse order (the film adds the samples of a pixel in index order).
    let mut tiles = crate::render::tile_grid(64, 64, 16);
    tiles.reverse();
    for tile in tiles {
        for sample in 0..4 {
            render_tile_prepared(
                &scene,
                &prepared,
                TileRect { ..tile },
                sample,
                &mut film,
                Isa::detect(),
            );
        }
    }
    assert_eq!(whole, film);
    assert_eq!(render(&scene, 4), whole);
}

#[test]
fn only_narrow_lobes_and_straight_events_are_specular() {
    let on = Prepared::new(&crate::example::e14_scene(48));
    let off = Prepared::new(&crate::example::e14_scene(0));
    // The lobe decides, not the density of the direction: a smooth dielectric's samples are
    // narrow however far in the tail of the lobe they fall; a diffuse one's never are.
    assert!(on.is_delta(false, true));
    assert!(!on.is_delta(false, false));
    // A thin wall's straight transmission.
    assert!(on.is_delta(true, false));
    // The mode off counts nothing as specular: the counter is the single one of before.
    assert!(!off.is_delta(true, true));
    // The budgets: either one ends the path; with the mode off only the first counts.
    assert!(on.spent(8, 0) && on.spent(0, 48) && !on.spent(7, 47));
    assert!(off.spent(8, 0) && !off.spent(0, 1000));
}

#[test]
fn every_sample_of_a_smooth_dielectric_is_narrow_and_none_of_a_rough_one() {
    // Even the samples in the tail of the smooth lobe (whose density is low): the lobe decides.
    let count = |m: &Material, entering: bool| {
        let bsdf = Bsdf::surface(m, entering);
        let wo = Vec3::new(0.3, 0.1, 0.9).normalize();
        let (mut total, mut narrow) = (0u32, 0u32);
        for i in 0..4096u32 {
            let u = (
                (i as f32 + 0.5) / 4096.0,
                ((i * 7919) % 4096) as f32 / 4096.0 + 1.0e-4,
            );
            if let Some(s) = bsdf.sample(wo, u) {
                total += 1;
                narrow += u32::from(s.narrow);
            }
        }
        (total, narrow)
    };
    for entering in [true, false] {
        let (total, narrow) = count(&glass(0.0), entering);
        assert!(
            total > 2000 && narrow == total,
            "smooth {entering}: {narrow}/{total}"
        );
        let (total, narrow) = count(&glass(0.14), entering);
        assert!(
            total > 2000 && narrow == total,
            "0.14 {entering}: {narrow}/{total}"
        );
        let (total, narrow) = count(&glass(0.3), entering);
        assert!(
            total > 2000 && narrow == 0,
            "rough {entering}: {narrow}/{total}"
        );
    }
    let (total, narrow) = count(&lambert(0.5), true);
    assert!(total > 2000 && narrow == 0, "{narrow}/{total}");
    // A plastic with a smooth coat: the coat's reflections are narrow, the rest not.
    let plastic = Material {
        base_color: Rgb::splat(0.5),
        coat: 1.0,
        coat_roughness: 0.0,
        roughness: 0.6,
        ..Material::default()
    };
    let (total, narrow) = count(&plastic, true);
    assert!(narrow > 0 && narrow < total, "{narrow}/{total}");
}
