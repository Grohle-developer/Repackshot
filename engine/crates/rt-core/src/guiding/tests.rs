//! K5: the path guide. The square and the sphere map onto each other; a quadtree learns a cone and
//! draws what it reports; the vertex's mixture weighs its samples by what drew them; the training
//! is the same bits whatever runs its chunks; the guided room keeps the mean of the unguided one,
//! with each technique of multiple importance sampling alone too; the memory budget holds.

use super::*;
use crate::example::{k4_glass_table, k4_lamps_room, k4_window_room};
use crate::image::Film;
use crate::light::Techniques;
use crate::render::{render_tile_prepared, TileRect};
use crate::rng::Pcg32;

/// Renders samples `from..to` of `scene` with `prepared` (one thread).
fn film_of(scene: &Scene, prepared: &Prepared, from: u32, to: u32) -> Film {
    let (w, h) = (scene.render.width, scene.render.height);
    let mut film = Film::new(w, h);
    let tile = TileRect { x: 0, y: 0, w, h };
    for s in from..to {
        render_tile_prepared(scene, prepared, tile, s, &mut film, Isa::detect());
    }
    film
}

/// Mean of every channel of every pixel.
fn mean(pixels: &[f32]) -> f64 {
    pixels.iter().map(|&v| f64::from(v)).sum::<f64>() / pixels.len() as f64
}

/// `scene` asking for guiding.
fn guided(mut scene: Scene) -> Scene {
    scene.render.guiding = GUIDING_ON;
    scene
}

#[test]
fn the_square_and_the_sphere_map_onto_each_other() {
    for i in 0..64 {
        for j in 0..64 {
            let (u, v) = ((i as f32 + 0.37) / 64.0, (j as f32 + 0.61) / 64.0);
            let d = to_direction(u, v);
            assert!((d.length() - 1.0).abs() < 1.0e-5);
            let (u2, v2) = to_square(d);
            assert!(
                (u2 - u).abs() < 1.0e-5 && (v2 - v).abs() < 1.0e-5,
                "{u} {v} -> {u2} {v2}"
            );
        }
    }
    assert_eq!(normal_class(Vec3::new(0.0, 0.0, 1.0)), 4);
    assert_eq!(normal_class(Vec3::new(0.1, -0.9, 0.2)), 3);
    assert_eq!(normal_class(Vec3::new(-0.7, 0.5, 0.1)), 1);
}

/// A radiance over the sphere: a bright cone of 15° around a tilted axis over a dim floor.
fn cone(d: Vec3) -> f32 {
    let axis = Vec3::new(0.3, -0.5, 0.81).normalize();
    if d.dot(axis) > 0.966 {
        50.0
    } else {
        0.2
    }
}

/// A quadtree trained on [`cone`] by six iterations of 20 000 samples of the half-uniform,
/// half-guided mixture, as the training trains one.
fn cone_tree(rng: &mut Pcg32) -> DTree {
    let mut tree = DTree::uniform(INITIAL_DEPTH);
    for _ in 0..6 {
        let mut acc = vec![0.0f32; tree.node_count() * 4];
        for _ in 0..20_000 {
            let (d, p) = mixture_sample(&tree, rng);
            acc[tree.slot(to_square(d)) as usize] += cone(d) / p;
        }
        tree = tree.rebuild(&acc, RHO, MAX_DEPTH);
    }
    tree
}

/// A direction from half uniform, half `tree` (all uniform without energy), and its density.
fn mixture_sample(tree: &DTree, rng: &mut Pcg32) -> (Vec3, f32) {
    let u = (rng.next_f32(), rng.next_f32());
    let trained = tree.total() > 0.0;
    let s = if trained && rng.next_f32() < 0.5 {
        tree.sample(u)
    } else {
        u
    };
    let d = to_direction(s.0, s.1);
    let p = if trained {
        0.5 * INV_4PI + 0.5 * tree.pdf(to_square(d)) * INV_4PI
    } else {
        INV_4PI
    };
    (d, p)
}

#[test]
fn the_quadtree_learns_a_cone_and_its_samples_have_its_density() {
    // The integral of the cone by the mixture: unbiased whatever the tree (so the tree draws what
    // its density says), and with far less variance once it has learned the cone.
    let mut rng = Pcg32::seeded(7, 1);
    let estimate = |tree: &DTree, rng: &mut Pcg32| -> (f64, f64) {
        let n = 400_000;
        let (mut sum, mut sum2) = (0.0f64, 0.0f64);
        for _ in 0..n {
            let (d, p) = mixture_sample(tree, rng);
            let x = f64::from(cone(d) / p);
            sum += x;
            sum2 += x * x;
        }
        let mean = sum / f64::from(n);
        (mean, sum2 / f64::from(n) - mean * mean)
    };
    let (exact, plain) = estimate(&DTree::uniform(INITIAL_DEPTH), &mut rng);
    let tree = cone_tree(&mut rng);
    let (learned, var) = estimate(&tree, &mut rng);
    eprintln!(
        "cone: {exact:.4} with variance {plain:.4e} uniform; {learned:.4} with {var:.4e} guided ({} nodes)",
        tree.node_count()
    );
    assert!((learned / exact - 1.0).abs() < 0.01, "{learned} vs {exact}");
    assert!(var < 0.1 * plain, "{var} vs {plain}");
    // The density integrates to one over the square (a fine grid).
    let n = 512;
    let mut total = 0.0f64;
    for i in 0..n {
        for j in 0..n {
            let (u, v) = ((i as f32 + 0.5) / n as f32, (j as f32 + 0.5) / n as f32);
            total += f64::from(tree.pdf((u, v)));
        }
    }
    let total = total / f64::from(n * n);
    assert!((total - 1.0).abs() < 0.01, "{total}");
}

#[test]
fn a_vertex_weighs_its_samples_by_the_mixture_that_drew_them() {
    // A white Lambertian surface: whatever the guide and the share, the weights average its albedo
    // (f |cos| / p of the mixture over the mixture's samples), and every sample's density is the
    // mixture's at its direction.
    let mut rng = Pcg32::seeded(11, 3);
    let tree = cone_tree(&mut rng);
    let bsdf = Bsdf::lambert(Rgb::splat(0.6));
    let frame = Frame::from_normal(Vec3::new(0.0, 0.0, 1.0));
    let wo = Vec3::new(0.3, 0.1, 0.95).normalize();
    for alpha in [0.25f32, 0.5, 0.75] {
        let site = Site { tree: &tree, alpha };
        let n = 400_000;
        let mut sum = 0.0f64;
        for _ in 0..n {
            let u = (rng.next_f32(), rng.next_f32());
            if let Some((bs, p_bsdf)) = site.sample(&bsdf, &frame, wo, u) {
                let w = frame.to_world(bs.wi);
                let mix = site.mix(bsdf.pdf(wo, bs.wi), w);
                assert!((bs.pdf / mix - 1.0).abs() < 1.0e-3, "{} vs {mix}", bs.pdf);
                assert!((p_bsdf / bsdf.pdf(wo, bs.wi) - 1.0).abs() < 1.0e-3);
                sum += f64::from(bs.weight.g);
            }
        }
        let albedo = sum / f64::from(n);
        assert!((albedo / 0.6 - 1.0).abs() < 0.01, "alpha {alpha}: {albedo}");
    }
}

/// Runs the jobs backwards, one by one, and gives their records back in order.
struct Backwards;

impl Parallel for Backwards {
    fn run(&self, count: u32, job: &(dyn Fn(u32) -> Records + Sync)) -> Vec<Records> {
        let mut out: Vec<Records> = (0..count).rev().map(job).collect();
        out.reverse();
        out
    }
}

/// Runs the jobs as four workers interleaved would claim them (0, 4, 8, …, then 1, 5, …), one
/// after another (`rt-core` spawns no threads; `rt-cli`'s tests train on real ones).
struct Four;

impl Parallel for Four {
    fn run(&self, count: u32, job: &(dyn Fn(u32) -> Records + Sync)) -> Vec<Records> {
        let parts: Vec<Vec<(u32, Records)>> = (0..4u32)
            .map(|k| {
                (k..count)
                    .step_by(4)
                    .map(|i| (i, job(i)))
                    .collect::<Vec<_>>()
            })
            .collect();
        let mut all: Vec<(u32, Records)> = parts.into_iter().flatten().collect();
        all.sort_by_key(|(i, _)| *i);
        all.into_iter().map(|(_, r)| r).collect()
    }
}

#[test]
fn the_training_is_the_same_bits_whatever_runs_its_chunks() {
    let scene = guided(k4_window_room(true));
    let prepared = Prepared::untrained(&scene);
    let (a, rays_a) = train(&scene, &prepared, Isa::detect(), &Serial);
    let (b, rays_b) = train(&scene, &prepared, Isa::detect(), &Backwards);
    let (c, rays_c) = train(&scene, &prepared, Isa::detect(), &Four);
    assert!(a.leaves() > 1 && a.bytes() > 0);
    assert_eq!(a, b);
    assert_eq!(a, c);
    assert_eq!((rays_a, rays_a), (rays_b, rays_c));
    // And on every SIMD path (the render's pin checks the image too).
    for isa in Isa::available() {
        assert_eq!(
            train(&scene, &prepared, isa, &Serial).0,
            a,
            "{}",
            isa.name()
        );
    }
    // A scene that does not ask trains nothing.
    let plain = k4_window_room(true);
    let mut p = Prepared::untrained(&plain);
    assert!(!p.needs_training(&plain));
    assert_eq!(p.train(&plain, Isa::detect(), &Serial), 0);
    assert!(p.guide().is_none());
    assert!(Prepared::new(&scene).guide().is_some());
}

#[test]
fn the_guided_room_keeps_the_mean_of_the_unguided_one() {
    // The paper's half-and-half mixture (the most guided samples) and the learned shares: the
    // mean of 256 samples of K4's window room within its noise of the unguided one's.
    let scene = guided(k4_window_room(true));
    let plain = Prepared::untrained(&scene);
    let m0 = mean(&film_of(&scene, &plain, 0, 256).resolve());
    for learn in [false, true] {
        let mut plan = Plan::of(&scene);
        plan.learn = learn;
        let (tree, _) = train_by(&scene, &plain, Isa::detect(), &Serial, plan);
        let counts = tree.share_counts();
        let mut prepared = plain.clone();
        prepared.set_guide(Some(tree));
        let m1 = mean(&film_of(&scene, &prepared, 0, 256).resolve());
        eprintln!("K5 window room, 256 spp: unguided {m0:.5}, guided (learned {learn}, shares {counts:?}) {m1:.5}");
        assert!((m1 / m0 - 1.0).abs() < 0.01, "{m1} vs {m0}");
    }
}

#[test]
fn guided_each_technique_alone_finds_the_same_light() {
    // A crop of the room, guided half and half: MIS, next-event estimation alone and the BSDF and
    // guide alone converge to one mean when the mixture's density is the one every weight uses.
    let mut scene = guided(k4_window_room(true));
    scene.render.width = 16;
    scene.render.height = 12;
    let mut plan = Plan::of(&scene);
    plan.learn = false;
    plan.direct = true;
    plan.share = 0.75;
    let by = |techniques| {
        let mut prepared = Prepared::untrained(&scene);
        prepared.lights.techniques = techniques;
        let (tree, _) = train_by(&scene, &prepared, Isa::detect(), &Serial, plan);
        prepared.set_guide(Some(tree));
        mean(&film_of(&scene, &prepared, 0, 1024).resolve())
    };
    let mis = by(Techniques::Mis);
    let lights = by(Techniques::LightsOnly);
    let bsdf = by(Techniques::BsdfOnly);
    eprintln!("K5 techniques, guided: MIS {mis:.5}, lights only {lights:.5}, BSDF and guide only {bsdf:.5}");
    assert!((lights / mis - 1.0).abs() < 0.02, "{lights} vs {mis}");
    assert!((bsdf / mis - 1.0).abs() < 0.04, "{bsdf} vs {mis}");
}

#[test]
fn the_guide_keeps_to_its_memory_budget() {
    // K4's three scenes at their own size: far below the default budget; and a budget of 64 KiB
    // holds the window room's (fewer leaves, coarser quadtrees).
    for scene in [k4_window_room(true), k4_lamps_room(), k4_glass_table()] {
        let scene = guided(scene);
        let prepared = Prepared::new(&scene);
        let tree = prepared.guide().expect("trained");
        assert!(tree.bytes() <= memory_budget(&scene), "{}", tree.bytes());
    }
    let scene = guided(k4_window_room(true));
    let prepared = Prepared::untrained(&scene);
    let mut plan = Plan::of(&scene);
    plan.budget = 64 * 1024;
    let (small, _) = train_by(&scene, &prepared, Isa::detect(), &Serial, plan);
    let (full, _) = train(&scene, &prepared, Isa::detect(), &Serial);
    eprintln!(
        "K5 memory: {} bytes in {} leaves by default, {} bytes in {} leaves within 64 KiB",
        full.bytes(),
        full.leaves(),
        small.bytes(),
        small.leaves()
    );
    assert!(small.bytes() <= 64 * 1024, "{}", small.bytes());
    assert!(small.leaves() < full.leaves());
    // The budget of the file: 0 is the default, and at most the largest.
    let mut s = scene.clone();
    s.render.guide_memory_mb = 0;
    assert_eq!(memory_budget(&s), (DEFAULT_MEMORY_MB as usize) << 20);
    s.render.guide_memory_mb = 1 << 20;
    assert_eq!(memory_budget(&s), (MAX_MEMORY_MB as usize) << 20);
}
