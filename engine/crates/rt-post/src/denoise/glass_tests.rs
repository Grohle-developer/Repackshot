//! E15: the denoiser guided through glass. A pane over a striped label: with the guides of X2
//! (the glass's white and its one normal) the filter blurs the stripes it sees through the pane;
//! with the guides that follow the glass they stay sharp. Measured against a many-sample render
//! of the same scene, by error and by edge contrast; the denoised image has a pinned hash on
//! every platform (the WebAssembly runs of this crate's tests check the same bits).

use super::tests::{fnv1a, means};
use super::*;
use rt_core::color::Rgb;
use rt_core::image::Film;
use rt_core::integrator::Prepared;
use rt_core::math::Vec3;
use rt_core::passes::{PassFilm, Passes, PASS_GUIDE_GLASS};
use rt_core::render::{render_tile_albedo, render_tile_exact, render_tile_prepared, tile_grid};
use rt_core::scene::{Camera, Geometry, Material, Mesh, RenderSettings, Scene, MATERIAL_GLASS};
use rt_core::simd::Isa;

const W: u32 = 64;
const H: u32 = 32;
const STRIPE_MM: f32 = 12.0;

fn box_mesh(min: Vec3, max: Vec3) -> Mesh {
    let p = |x: bool, y: bool, z: bool| {
        Vec3::new(
            if x { max.x } else { min.x },
            if y { max.y } else { min.y },
            if z { max.z } else { min.z },
        )
    };
    let c = [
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
    Mesh::new(&c, &[], &indices, 0).expect("box")
}

fn stripe(x0: f32, x1: f32, material: u32) -> Mesh {
    let p = [
        Vec3::new(x0, 30.0, -25.0),
        Vec3::new(x1, 30.0, -25.0),
        Vec3::new(x1, 30.0, 25.0),
        Vec3::new(x0, 30.0, 25.0),
    ];
    Mesh::new(&p, &[], &[0, 1, 2, 0, 2, 3], material).expect("stripe")
}

/// A pane of glass over a label of alternating paper and ink stripes, seen from the front: the
/// pane covers the middle of the picture and the label runs on beyond it.
fn pane_over_stripes() -> Scene {
    let mut meshes = vec![box_mesh(
        Vec3::new(-30.0, -5.0, -25.0),
        Vec3::new(30.0, 5.0, 25.0),
    )];
    let n = (120.0 / STRIPE_MM) as usize;
    for k in 0..n {
        let x0 = -60.0 + k as f32 * STRIPE_MM;
        meshes.push(stripe(x0, x0 + STRIPE_MM, 1 + (k % 2) as u32));
    }
    let lambert = |c: f32| Material {
        base_color: Rgb::splat(c),
        ior: 1.0,
        ..Material::default()
    };
    Scene {
        camera: Camera {
            position: Vec3::new(0.0, -120.0, 0.0),
            target: Vec3::new(0.0, 0.0, 0.0),
            focal_mm: 50.0,
            sensor_mm: 36.0,
            ..Camera::default()
        },
        materials: vec![
            Material {
                kind: MATERIAL_GLASS,
                base_color: Rgb::WHITE,
                roughness: 0.0,
                ior: 1.5,
                transmission: 1.0,
                ..Material::default()
            },
            lambert(0.8),
            lambert(0.08),
        ],
        geometry: Geometry::from_meshes(meshes),
        render: RenderSettings {
            width: W,
            height: H,
            max_depth: 8,
            ..RenderSettings::default()
        },
        ..Scene::default()
    }
}

/// The film and the guides (with the ones through glass) of `scene` at `samples` samples.
fn render(scene: &Scene, samples: u32) -> (Film, Passes) {
    let prepared = Prepared::new(scene);
    let mask = GUIDE_PASSES | PASS_GUIDE_GLASS;
    let mut film = Film::new(W, H);
    let mut passes = Passes::new(W, H, mask);
    for tile in tile_grid(W, H, 32) {
        let mut pf = PassFilm::region(tile.x, tile.y, tile.w, tile.h, mask);
        render_tile_exact(scene, &prepared, tile, &mut pf, Isa::Scalar);
        for s in 0..samples {
            render_tile_prepared(scene, &prepared, tile, s, &mut film, Isa::Scalar);
            render_tile_albedo(scene, &prepared, tile, s, &mut pf, Isa::Scalar);
        }
        passes.copy_region(tile.x, tile.y, &pf.resolve());
    }
    (film, passes)
}

/// The green channel of the means of RGBA sums of `n` samples.
fn green(sums: &[f32], n: u32) -> Vec<f32> {
    sums.chunks_exact(4).map(|p| p[1] / n as f32).collect()
}

/// The pixels the pane covers, away from its edge.
fn behind_the_pane() -> Vec<usize> {
    let mut out = Vec::new();
    for y in 4..H - 4 {
        for x in 20..W - 20 {
            out.push((y * W + x) as usize);
        }
    }
    out
}

fn mse(a: &[f32], b: &[f32], at: &[usize]) -> f32 {
    at.iter().map(|&i| (a[i] - b[i]).powi(2)).sum::<f32>() / at.len() as f32
}

/// The mean absolute difference between horizontal neighbours: how much stripe contrast is left.
fn contrast(a: &[f32], at: &[usize]) -> f32 {
    at.iter().map(|&i| (a[i + 1] - a[i]).abs()).sum::<f32>() / at.len() as f32
}

struct Run {
    noisy: Vec<f32>,
    old: Vec<f32>,
    new: Vec<f32>,
    reference: Vec<f32>,
}

/// The same passes with the guides through glass left out: what the first hit's guides give.
fn first_hit_guides(passes: &Passes) -> Passes {
    Passes {
        guide_albedo: Vec::new(),
        guide_normal: Vec::new(),
        ..passes.clone()
    }
}

fn run(samples: u32) -> Run {
    let scene = pane_over_stripes();
    let (film, passes) = render(&scene, samples);
    let sums = rgba_sums(&film);
    let denoised = |p: &Passes| {
        let input = DenoiseInput::whole(samples, &sums, &film.lum2, p).expect("input");
        denoise(&input).expect("denoise")
    };
    let (reference, _) = render(&scene, 512);
    Run {
        noisy: green(&sums, samples),
        old: green(&denoised(&first_hit_guides(&passes)), samples),
        new: green(&denoised(&passes), samples),
        reference: green(&rgba_sums(&reference), 512),
    }
}

#[test]
fn the_stripes_seen_through_a_pane_stay_sharp_with_the_guides_that_follow_the_glass() {
    let samples = 4;
    let r = run(samples);
    let at = behind_the_pane();
    let (noisy, old, new) = (
        mse(&r.noisy, &r.reference, &at),
        mse(&r.old, &r.reference, &at),
        mse(&r.new, &r.reference, &at),
    );
    let want = contrast(&r.reference, &at);
    let (c_old, c_new) = (contrast(&r.old, &at), contrast(&r.new, &at));
    eprintln!(
        "mse noisy {noisy:.5} first-hit guides {old:.5} guides through glass {new:.5}; \
         edge contrast reference {want:.4} first-hit {c_old:.4} through glass {c_new:.4}"
    );
    // Both denoise (they beat the noisy image), and the guides through glass beat the first
    // hit's by a wide margin: the first-hit guides blur the stripes.
    assert!(old < noisy && new < noisy);
    assert!(new < 0.5 * old, "{new} vs {old}");
    // The stripes keep their contrast: most of the reference's, where the old guides keep less.
    assert!(c_new > 0.9 * want, "{c_new} vs {want}");
    assert!(c_old < 0.9 * c_new, "{c_old} vs {c_new}");
}

#[test]
fn the_denoised_pane_has_a_pinned_hash_and_bands_of_any_height_give_the_same_image() {
    let samples = 4;
    let scene = pane_over_stripes();
    let (film, passes) = render(&scene, samples);
    let sums = rgba_sums(&film);
    let input = DenoiseInput::whole(samples, &sums, &film.lum2, &passes).expect("input");
    let out = denoise(&input).expect("denoise");
    let hash = fnv1a(&means(&out, samples));
    eprintln!("denoised pane at 4 spp: {hash:#010x}");
    assert_eq!(hash, PINNED_DENOISED_PANE_4SPP);
    let mut banded = Vec::new();
    for k in 0..4 {
        let (y0, y1) = (H * k / 4, H * (k + 1) / 4);
        banded.extend(denoise_rows(&input.with_halo(y0, y1), y0, y1).expect("band"));
    }
    assert_eq!(banded, out);
    // Not what the first hit's guides give.
    let first = first_hit_guides(&passes);
    let old = DenoiseInput::whole(samples, &sums, &film.lum2, &first).expect("input");
    assert_ne!(
        fnv1a(&means(&denoise(&old).expect("denoise"), samples)),
        hash
    );
}

/// Pinned hash of the denoised pane over its stripes at 4 samples per pixel.
pub(crate) const PINNED_DENOISED_PANE_4SPP: u32 = 0x64fa_ec19;
