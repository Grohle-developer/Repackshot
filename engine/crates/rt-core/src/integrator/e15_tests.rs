//! E15: the denoiser's guides through glass ([`super::guide`]): the albedo of what is seen behind a
//! pane times what the pane lets through (against the closed form), the rule that picks the
//! reflection or the refraction, the first hit's own guide where there is nothing to follow, the
//! pass contract of X2 untouched, determinism, and the pinned guides of a pane over a label on
//! every platform.

use super::guide::{delta_of, through_glass, Delta, MAX_EVENTS};
use super::tests::box_mesh;
use super::*;
use crate::geometry::Mesh;
use crate::passes::{
    PassFilm, Passes, Plane, PASS_ALBEDO, PASS_DEPTH, PASS_GUIDE_GLASS, PASS_MATERIAL_ID,
    PASS_NORMAL, PASS_PART_ID, PASS_X2,
};
use crate::render::{render_tile_albedo, render_tile_exact, TileRect};
use crate::scene::{
    Camera, Geometry, RenderSettings, MATERIAL_EMISSIVE, MATERIAL_FLAG_THIN, MATERIAL_GLASS,
};

const IOR: f32 = 1.5;
/// The label's two halves, white paper and dark ink.
const PAPER: f32 = 0.8;
const INK: f32 = 0.1;

fn clear_glass() -> Material {
    Material {
        kind: MATERIAL_GLASS,
        base_color: Rgb::WHITE,
        roughness: 0.0,
        ior: IOR,
        transmission: 1.0,
        ..Material::default()
    }
}

fn paper(c: f32) -> Material {
    Material {
        base_color: Rgb::splat(c),
        ior: 1.0,
        ..Material::default()
    }
}

/// A quad in the plane `y = depth` spanning `x` and `z`, facing `-Y`.
fn quad(depth: f32, x: (f32, f32), z: (f32, f32), material: u32) -> Mesh {
    let p = [
        Vec3::new(x.0, depth, z.0),
        Vec3::new(x.1, depth, z.0),
        Vec3::new(x.1, depth, z.1),
        Vec3::new(x.0, depth, z.1),
    ];
    Mesh::new(&p, &[], &[0, 1, 2, 0, 2, 3], material).expect("quad")
}

/// The unit normal of the ink half, tilted so that its normal differs from the pane's:
/// `(20, -60, 0) / |.|`, facing the camera.
const INK_NORMAL: Vec3 = Vec3 {
    x: 0.316_227_77,
    y: -0.948_683_3,
    z: 0.0,
};

/// The ink half of the label: from `x = 0` (at `y = 30`) to `x = 60` (at `y = 50`), tilted.
fn tilted_ink() -> Mesh {
    let p = [
        Vec3::new(0.0, 30.0, -20.0),
        Vec3::new(60.0, 50.0, -20.0),
        Vec3::new(60.0, 50.0, 20.0),
        Vec3::new(0.0, 30.0, 20.0),
    ];
    Mesh::new(&p, &[], &[0, 1, 2, 0, 2, 3], 2).expect("ink")
}

/// A pane of glass (x within ±30, 10 mm thick, y from -5 to 5) 25 mm in front of a label (y = 30,
/// x within ±60): white paper on the left half, dark ink on the right. `label: false` leaves the
/// pane over the environment alone. The camera looks along +Y from 120 mm in front of the pane.
fn pane_over_label(label: bool, width: u32, height: u32) -> Scene {
    let mut meshes = vec![box_mesh(
        Vec3::new(-30.0, -5.0, -20.0),
        Vec3::new(30.0, 5.0, 20.0),
    )];
    if label {
        meshes.push(quad(30.0, (-60.0, 0.0), (-20.0, 20.0), 1));
        meshes.push(tilted_ink());
    }
    Scene {
        camera: Camera {
            position: Vec3::new(0.0, -120.0, 0.0),
            target: Vec3::new(0.0, 0.0, 0.0),
            focal_mm: 50.0,
            sensor_mm: 36.0,
            ..Camera::default()
        },
        materials: vec![clear_glass(), paper(PAPER), paper(INK)],
        geometry: Geometry::from_meshes(meshes),
        render: RenderSettings {
            width,
            height,
            max_depth: 8,
            ..RenderSettings::default()
        },
        ..Scene::default()
    }
}

/// The guide of the ray `origin` + `dir`, and what its first hit is.
fn guide_of(scene: &Scene, origin: Vec3, dir: Vec3) -> (guide::Guide, guide::Guide) {
    let prepared = Prepared::new(scene);
    let tracer = BvhTracer {
        geometry: &scene.geometry,
        isa: Isa::Scalar,
    };
    let ray = Ray::new(origin, dir.normalize());
    let hit = first_hit(scene, &prepared, &tracer, &ray);
    (
        through_glass(scene, &prepared, &tracer, &ray, hit),
        guide::first_guide(scene, hit),
    )
}

/// Unpolarised Fresnel reflectance of a dielectric interface (the indices `n1` to `n2`), in f64,
/// from the textbook formulas and Snell's law: an independent route to the engine's.
fn fresnel(cos_i: f64, n1: f64, n2: f64) -> f64 {
    let sin_t = n1 / n2 * (1.0 - cos_i * cos_i).sqrt();
    if sin_t >= 1.0 {
        return 1.0;
    }
    let cos_t = (1.0 - sin_t * sin_t).sqrt();
    let rs = (n1 * cos_i - n2 * cos_t) / (n1 * cos_i + n2 * cos_t);
    let rp = (n1 * cos_t - n2 * cos_i) / (n1 * cos_t + n2 * cos_i);
    0.5 * (rs * rs + rp * rp)
}

#[test]
fn the_albedo_behind_a_flat_pane_is_the_label_times_the_fresnel_transmittance() {
    let scene = pane_over_label(true, 48, 32);
    // On the axis: both faces reflect 4 %, and the paper is the left half's.
    let (guide, first) = guide_of(
        &scene,
        Vec3::new(-0.5, -120.0, 0.0),
        Vec3::new(0.0, 1.0, 0.0),
    );
    let t = (1.0 - fresnel(1.0, 1.0, IOR as f64)).powi(2);
    for c in [guide.albedo.r, guide.albedo.g, guide.albedo.b] {
        assert!((c as f64 / (PAPER as f64 * t) - 1.0).abs() < 1.0e-4, "{c}");
    }
    // The first hit's albedo is the glass's own (white), which is what blinds the denoiser.
    assert_eq!(first.albedo, Rgb::WHITE);
    // The normal is the label's, facing the ray.
    assert!((guide.normal - Vec3::new(0.0, -1.0, 0.0)).length() < 1.0e-5);
    // The dark half of the label (the ink is tilted: its normal is its own), 12 degrees off the
    // axis: (1 - F)^2 with F at that angle (the way out has the same Fresnel term by reciprocity).
    let theta = 12.0f64.to_radians();
    let dir = Vec3::new(theta.sin() as f32, theta.cos() as f32, 0.0);
    let (guide, _) = guide_of(&scene, Vec3::new(0.0, -120.0, 0.0), dir);
    assert!(
        (guide.normal - INK_NORMAL).length() < 1.0e-4,
        "{:?}",
        guide.normal
    );
    let f = fresnel(theta.cos(), 1.0, IOR as f64);
    let want = INK as f64 * (1.0 - f).powi(2);
    assert!(
        (guide.albedo.g as f64 / want - 1.0).abs() < 1.0e-3,
        "{} vs {want}",
        guide.albedo.g
    );
}

#[test]
fn a_tint_and_an_absorption_distance_count_once_per_pass() {
    // Tint without an absorption distance: the colour once at the exit.
    let mut scene = pane_over_label(true, 16, 16);
    scene.materials[0].base_color = Rgb::new(1.0, 0.5, 0.25);
    let origin = Vec3::new(-0.5, -120.0, 0.0);
    let up = Vec3::new(0.0, 1.0, 0.0);
    let t = (1.0 - fresnel(1.0, 1.0, IOR as f64)).powi(2);
    let (g, _) = guide_of(&scene, origin, up);
    for (got, tint) in [(g.albedo.r, 1.0), (g.albedo.g, 0.5), (g.albedo.b, 0.25)] {
        let want = PAPER as f64 * t * tint;
        assert!((got as f64 / want - 1.0).abs() < 1.0e-4, "{got} vs {want}");
    }
    // An absorption distance: Beer-Lambert over the 10 mm inside (the base colour is what is left
    // after that distance), and no tint at the exit.
    scene.materials[0].absorption_mm = 10.0;
    let (g, _) = guide_of(&scene, origin, up);
    for (got, left) in [(g.albedo.r, 1.0), (g.albedo.g, 0.5), (g.albedo.b, 0.25)] {
        let want = PAPER as f64 * t * left;
        assert!((got as f64 / want - 1.0).abs() < 2.0e-3, "{got} vs {want}");
    }
}

#[test]
fn the_larger_fresnel_term_picks_the_reflection_and_the_rule_is_fixed() {
    // A ray 85 degrees off the normal meets the pane's front face where it reflects more than half
    // (about 0.6): it follows the reflection, to a wall that faces it, and the guide is the wall's
    // albedo times that reflectance.
    let mut scene = pane_over_label(false, 16, 16);
    scene.materials.push(paper(0.5));
    let wall = Mesh::new(
        &[
            Vec3::new(0.0, -60.0, -100.0),
            Vec3::new(2000.0, -60.0, -100.0),
            Vec3::new(2000.0, -60.0, 100.0),
            Vec3::new(0.0, -60.0, 100.0),
        ],
        &[],
        &[0, 2, 1, 0, 3, 2],
        1,
    )
    .expect("wall");
    scene.geometry = Geometry::from_meshes(vec![
        box_mesh(Vec3::new(-30.0, -5.0, -20.0), Vec3::new(30.0, 5.0, 20.0)),
        wall,
    ]);
    scene.materials[1] = paper(0.5);
    let theta = 85.0f64.to_radians();
    let dir = Vec3::new(theta.sin() as f32, theta.cos() as f32, 0.0);
    let (guide, first) = guide_of(&scene, Vec3::new(-150.0, -20.0, 0.0), dir);
    let f = fresnel(theta.cos(), 1.0, IOR as f64);
    assert!(f > 0.5, "{f}");
    let want = 0.5 * f;
    assert!(
        (guide.albedo.g as f64 / want - 1.0).abs() < 2.0e-3,
        "{} vs {want}",
        guide.albedo.g
    );
    // The wall's normal faces the ray that reaches it (towards +Y: the ray goes towards -Y).
    assert!(guide.normal.y > 0.99, "{:?}", guide.normal);
    assert_ne!(guide, first);
    // The same ray 40 degrees off: it refracts through (F is 5 %), and finds only the environment
    // behind: the first hit's own guide.
    let theta = 40.0f64.to_radians();
    let dir = Vec3::new(theta.sin() as f32, theta.cos() as f32, 0.0);
    let (guide, first) = guide_of(&scene, Vec3::new(-60.0, -120.0, 0.0), dir);
    assert_eq!(guide, first);
}

#[test]
fn where_there_is_nothing_to_follow_the_guide_is_the_first_hits() {
    // A diffuse first hit: no ray more, the same bits.
    let scene = pane_over_label(true, 16, 16);
    let (guide, first) = guide_of(
        &scene,
        Vec3::new(0.0, -120.0, 0.0),
        Vec3::new(-45.0, 150.0, 0.0),
    );
    assert_eq!(guide, first);
    assert_eq!(guide.albedo, Rgb::splat(PAPER));
    // A pane over the environment alone: the chain escapes, the guide is the glass's.
    let bare = pane_over_label(false, 16, 16);
    let (guide, first) = guide_of(&bare, Vec3::new(0.0, -120.0, 0.0), Vec3::new(0.0, 1.0, 0.0));
    assert_eq!(guide, first);
    assert_eq!(guide.albedo, Rgb::WHITE);
    // The background: black and no normal.
    let (guide, first) = guide_of(&bare, Vec3::new(0.0, -120.0, 0.0), Vec3::new(0.0, 0.0, 1.0));
    assert_eq!((guide.albedo, guide.normal), (Rgb::BLACK, Vec3::ZERO));
    assert_eq!(guide, first);
}

#[test]
fn a_chain_longer_than_the_most_events_gives_the_first_hits_guide() {
    // A stack of panes, each a smooth glass box: more events than the chain follows.
    let mut meshes = Vec::new();
    let panes = MAX_EVENTS / 2 + 3;
    for k in 0..panes {
        let y = k as f32 * 4.0;
        meshes.push(box_mesh(
            Vec3::new(-30.0, y, -20.0),
            Vec3::new(30.0, y + 2.0, 20.0),
        ));
    }
    meshes.push(quad(
        panes as f32 * 4.0 + 10.0,
        (-60.0, 60.0),
        (-20.0, 20.0),
        1,
    ));
    let mut scene = pane_over_label(false, 16, 16);
    scene.materials = vec![clear_glass(), paper(PAPER)];
    scene.geometry = Geometry::from_meshes(meshes);
    let (guide, first) = guide_of(
        &scene,
        Vec3::new(0.0, -120.0, 0.0),
        Vec3::new(0.0, 1.0, 0.0),
    );
    assert_eq!(guide, first);
    // Fewer panes: the label is reached.
    let mut few = scene.clone();
    few.geometry = Geometry::from_meshes(vec![
        box_mesh(Vec3::new(-30.0, 0.0, -20.0), Vec3::new(30.0, 2.0, 20.0)),
        quad(10.0, (-60.0, 60.0), (-20.0, 20.0), 1),
    ]);
    let (guide, first) = guide_of(&few, Vec3::new(0.0, -120.0, 0.0), Vec3::new(0.0, 1.0, 0.0));
    assert_ne!(guide, first);
    assert!(guide.albedo.g > 0.5 * PAPER);
}

#[test]
fn a_stack_of_eight_slabs_is_followed_to_the_paper() {
    // A lens of six elements needs about 25 delta events: eight slabs are 16 surfaces. The guide
    // reaches the paper behind them (it falls back to the first hit's with a cap of 12) with
    // (1 - F)^16 of its light.
    const { assert!(MAX_EVENTS >= 25) };
    let mut meshes = Vec::new();
    for k in 0..8 {
        let y = k as f32 * 6.0;
        meshes.push(box_mesh(
            Vec3::new(-30.0, y, -20.0),
            Vec3::new(30.0, y + 3.0, 20.0),
        ));
    }
    meshes.push(quad(80.0, (-60.0, 60.0), (-20.0, 20.0), 1));
    let mut scene = pane_over_label(false, 16, 16);
    scene.materials = vec![clear_glass(), paper(PAPER)];
    scene.geometry = Geometry::from_meshes(meshes);
    let (guide, first) = guide_of(
        &scene,
        Vec3::new(0.0, -120.0, 0.0),
        Vec3::new(0.0, 1.0, 0.0),
    );
    assert_ne!(guide, first);
    let want = PAPER as f64 * (1.0 - fresnel(1.0, 1.0, IOR as f64)).powi(16);
    assert!(
        (guide.albedo.g as f64 / want - 1.0).abs() < 1.0e-3,
        "{} vs {want}",
        guide.albedo.g
    );
}

#[test]
fn which_materials_are_delta_surfaces() {
    let glass = clear_glass();
    assert_eq!(delta_of(&glass), Some(Delta::Glass { thin: false }));
    let thin = Material {
        flags: MATERIAL_FLAG_THIN,
        ..glass.clone()
    };
    assert_eq!(delta_of(&thin), Some(Delta::Glass { thin: true }));
    // Within the narrow lobe (roughness 0.15) and not beyond it.
    let narrow = Material {
        roughness: 0.15,
        ..glass.clone()
    };
    assert!(delta_of(&narrow).is_some());
    let frosted = Material {
        roughness: 0.3,
        ..glass.clone()
    };
    assert_eq!(delta_of(&frosted), None);
    let mirror = Material {
        metallic: 1.0,
        roughness: 0.02,
        transmission: 0.0,
        ..Material::default()
    };
    assert_eq!(delta_of(&mirror), Some(Delta::Mirror));
    let brushed = Material {
        roughness: 0.4,
        ..mirror.clone()
    };
    assert_eq!(delta_of(&brushed), None);
    // Plastic, a cut-out and an emitter are not.
    assert_eq!(delta_of(&Material::default()), None);
    let cutout = Material {
        opacity: 0.5,
        ..glass.clone()
    };
    assert_eq!(delta_of(&cutout), None);
    let lamp = Material {
        kind: MATERIAL_EMISSIVE,
        ..glass
    };
    assert_eq!(delta_of(&lamp), None);
}

#[test]
fn a_polished_mirror_guides_with_what_it_reflects() {
    // A mirror tilted 45 degrees over a label: the camera sees the label in it; its colour is the
    // label's times the mirror's Fresnel colour (white at 45 degrees is near but under 1).
    let mut scene = pane_over_label(false, 16, 16);
    scene.materials = vec![
        Material {
            base_color: Rgb::splat(0.9),
            metallic: 1.0,
            roughness: 0.0,
            transmission: 0.0,
            ..Material::default()
        },
        paper(PAPER),
    ];
    let m = Mesh::new(
        &[
            Vec3::new(-40.0, -1.0, -40.0),
            Vec3::new(40.0, -1.0, -40.0),
            Vec3::new(40.0, 40.0, 40.0),
            Vec3::new(-40.0, 40.0, 40.0),
        ],
        &[],
        &[0, 1, 2, 0, 2, 3],
        0,
    )
    .expect("mirror");
    // The camera ray goes along +Y and the mirror plane rises 45 degrees: it reflects up (+Z).
    let top = Mesh::new(
        &[
            Vec3::new(-40.0, -50.0, 60.0),
            Vec3::new(40.0, -50.0, 60.0),
            Vec3::new(40.0, 50.0, 60.0),
            Vec3::new(-40.0, 50.0, 60.0),
        ],
        &[],
        &[0, 1, 2, 0, 2, 3],
        1,
    )
    .expect("ceiling");
    scene.geometry = Geometry::from_meshes(vec![m, top]);
    let (guide, first) = guide_of(
        &scene,
        Vec3::new(0.0, -120.0, 0.0),
        Vec3::new(0.0, 1.0, 0.0),
    );
    // Not the mirror's colour (0.9): the ceiling's paper through the mirror's reflectance.
    assert_ne!(guide, first);
    assert!(
        guide.albedo.g > 0.5 * PAPER && guide.albedo.g < PAPER,
        "{:?}",
        guide.albedo
    );
}

/// The passes of `mask` of the whole image of `scene`, one tile of `tile` pixels at a time.
fn passes_with(scene: &Scene, mask: u32, samples: u32, tile: u32, isa: Isa) -> Passes {
    let prepared = Prepared::new(scene);
    let (w, h) = (scene.render.width, scene.render.height);
    let mut whole = Passes::new(w, h, mask);
    for t in crate::render::tile_grid(w, h, tile) {
        let mut film = PassFilm::region(t.x, t.y, t.w, t.h, mask);
        render_tile_exact(scene, &prepared, t, &mut film, isa);
        for s in 0..samples {
            render_tile_albedo(scene, &prepared, t, s, &mut film, isa);
        }
        whole.copy_region(t.x, t.y, &film.resolve());
    }
    whole
}

const GUIDES: u32 = PASS_ALBEDO | PASS_NORMAL | PASS_DEPTH | PASS_PART_ID | PASS_MATERIAL_ID;

#[test]
fn the_contract_passes_are_the_same_bytes_with_or_without_the_guides() {
    // X2's passes (what the AI receives) with the guides asked for next to them are byte for byte
    // those without, and the guides are not among the planes written.
    let scene = pane_over_label(true, 40, 24);
    let without = passes_with(&scene, PASS_X2, 3, 16, Isa::Scalar);
    let with = passes_with(&scene, PASS_X2 | PASS_GUIDE_GLASS, 3, 16, Isa::Scalar);
    assert!(without.guide_albedo.is_empty() && without.guide_normal.is_empty());
    assert_eq!(with.guide_albedo.len(), 40 * 24 * 3);
    assert_eq!(with.guide_normal.len(), 40 * 24 * 3);
    assert_eq!(with.mask, without.mask);
    let (mut a, mut b) = (Vec::new(), Vec::new());
    without.write_planes(&mut a);
    with.write_planes(&mut b);
    assert_eq!(a, b);
    for (p, q) in without.planes().iter().zip(with.planes()) {
        assert_eq!(p.fnv1a(), q.fnv1a());
    }
    // The guides through glass are not those passes: the pane changes them.
    assert_ne!(with.guide_albedo, with.albedo);
    assert_ne!(
        with.guide_normal, with.normal,
        "the tilted ink half has a normal of its own"
    );
    // A mask without the albedo or the normal has no guides to make (one ray serves both).
    let only = passes_with(&scene, PASS_ALBEDO | PASS_GUIDE_GLASS, 1, 16, Isa::Scalar);
    assert!(only.guide_albedo.is_empty());
}

#[test]
fn the_guides_are_the_same_bits_for_any_tiling_and_instruction_set() {
    let scene = pane_over_label(true, 40, 24);
    let mask = GUIDES | PASS_GUIDE_GLASS;
    let reference = passes_with(&scene, mask, 4, 64, Isa::Scalar);
    for tile in [8, 16, 24] {
        let tiled = passes_with(&scene, mask, 4, tile, Isa::Scalar);
        assert_eq!(tiled, reference, "tile {tile}");
    }
    let detected = passes_with(&scene, mask, 4, 16, Isa::detect());
    assert_eq!(detected, reference);
    // A guide of one tile is the guide of the same pixels in the whole image.
    let prepared = Prepared::new(&scene);
    let mut film = PassFilm::region(8, 4, 16, 8, mask);
    let tile = TileRect {
        x: 8,
        y: 4,
        w: 16,
        h: 8,
    };
    render_tile_exact(&scene, &prepared, tile, &mut film, Isa::Scalar);
    for s in 0..4 {
        render_tile_albedo(&scene, &prepared, tile, s, &mut film, Isa::Scalar);
    }
    let part = film.resolve();
    for y in 0..8usize {
        for x in 0..16usize {
            let (i, j) = (y * 16 + x, (y + 4) * 40 + x + 8);
            assert_eq!(
                part.guide_albedo[i * 3..i * 3 + 3],
                reference.guide_albedo[j * 3..j * 3 + 3]
            );
            assert_eq!(
                part.guide_normal[i * 3..i * 3 + 3],
                reference.guide_normal[j * 3..j * 3 + 3]
            );
        }
    }
}

#[test]
fn the_pane_over_a_label_has_pinned_guides_on_every_platform() {
    // The guides of the pane over its label at 4 samples (the albedo guide and the normal guide),
    // the same bits on every platform: the WebAssembly runs of this crate's tests check them too.
    let scene = pane_over_label(true, 40, 24);
    let p = passes_with(&scene, GUIDES | PASS_GUIDE_GLASS, 4, 16, Isa::Scalar);
    let albedo = Plane::F32(&p.guide_albedo).fnv1a();
    let normal = Plane::F32(&p.guide_normal).fnv1a();
    eprintln!("E15 guides: albedo {albedo:#010x} normal {normal:#010x}");
    assert_eq!(albedo, PINNED_GUIDE_ALBEDO);
    assert_eq!(normal, PINNED_GUIDE_NORMAL);
    // Seen through the pane the label's two halves are told apart by the guide, and not by X2's
    // albedo (the glass's, white), which is what the guide is for.
    let at = |plane: &[f32], x: usize, y: usize| plane[(y * 40 + x) * 3 + 1];
    let (left, right) = (at(&p.guide_albedo, 14, 12), at(&p.guide_albedo, 26, 12));
    assert!(left > 3.0 * right, "{left} vs {right}");
    assert_eq!(at(&p.albedo, 14, 12), at(&p.albedo, 26, 12));
}

/// Pinned FNV-1a of the guide albedo of [`pane_over_label`] at 4 samples.
pub(crate) const PINNED_GUIDE_ALBEDO: u32 = 0x5537_90ca;
/// Pinned FNV-1a of the guide normal of [`pane_over_label`].
pub(crate) const PINNED_GUIDE_NORMAL: u32 = 0x55fc_38f5;
