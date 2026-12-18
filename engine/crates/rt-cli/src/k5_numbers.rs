//! The acceptance numbers of K5 (`rt --k5-numbers <dir>`), path guiding on K4's interior scenes at
//! [`SIZE`]: in the one-window room (`rt_core::example::k4_window_room`, with its portal, the sky
//! alone), K4's render (unguided) and the guided one at the same sample counts against a long
//! reference (PSNR of the 8-bit image, squared error of the linear one), the fewest guided samples
//! that reach K4's quality at [`BASELINE`], the same at equal time with the training counted, and
//! the means; the paper's fixed half-and-half mixture beside the learned shares; the memory of the
//! guide in K4's three test scenes against its budget. `numbers.json` holds them, the table is
//! printed, `k5-guiding.png` is the comparison sheet (the reference, K4 at [`BASELINE`], guided
//! with learned shares and with the paper's half, each at [`BASELINE`]) and `bottle.rsb` (the
//! product bottle, which is not guided) is written for timing against an engine of before.

use crate::{Threads, TILE_SIZE};
use rt_core::example::{k4_glass_table, k4_lamps_room, k4_window_room};
use rt_core::guiding::{self, Plan, GUIDING_ON, SHARES};
use rt_core::image::Film;
use rt_core::integrator::Prepared;
use rt_core::render::{render_tile_prepared, tile_grid};
use rt_core::scene::Scene;
use rt_core::simd::Isa;
use std::fmt::Write as _;
use std::path::Path;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Mutex, PoisonError};
use std::time::Instant;

/// The image size of the measurement (K4's).
pub const SIZE: (u32, u32) = (160, 120);
/// Samples of the reference.
pub const REFERENCE: u32 = 4096;
/// Samples of K4's render the guided ones are measured against.
pub const BASELINE: u32 = 64;
/// The sample counts tried, K4's and guided.
pub const COUNTS: [u32; 6] = [24, 32, 40, 48, 56, 64];

/// `scene` at the measurement's size and `seed`, guided or not.
fn sized(mut scene: Scene, seed: u32, guided: bool) -> Scene {
    scene.render.width = SIZE.0;
    scene.render.height = SIZE.1;
    scene.render.seed = seed;
    scene.render.guiding = if guided { GUIDING_ON } else { 0 };
    scene
}

/// Renders `samples` samples of `scene` prepared as `prepared` on `threads` threads (tiles of
/// [`TILE_SIZE`], each its samples in order: the film of `crate::render`).
pub fn render_prepared(scene: &Scene, prepared: &Prepared, samples: u32, threads: usize) -> Film {
    let isa = Isa::detect();
    let tiles = tile_grid(scene.render.width, scene.render.height, TILE_SIZE);
    let films: Vec<Mutex<Film>> = tiles
        .iter()
        .map(|t| Mutex::new(Film::region(t.x, t.y, t.w, t.h)))
        .collect();
    let next = AtomicUsize::new(0);
    std::thread::scope(|scope| {
        for _ in 0..threads.clamp(1, tiles.len().max(1)) {
            scope.spawn(|| loop {
                let i = next.fetch_add(1, Ordering::Relaxed);
                let (Some(&tile), Some(film)) = (tiles.get(i), films.get(i)) else {
                    break;
                };
                let mut film = film.lock().unwrap_or_else(PoisonError::into_inner);
                for s in 0..samples {
                    render_tile_prepared(scene, prepared, tile, s, &mut film, isa);
                }
            });
        }
    });
    let mut out = Film::new(scene.render.width, scene.render.height);
    for f in films {
        out.copy_region(&f.into_inner().unwrap_or_else(PoisonError::into_inner));
    }
    out
}

/// The sums of `film` (radiance, weight, alpha, luminance squared) as little-endian `f32`.
fn film_bytes(film: &Film) -> Vec<u8> {
    let mut out = Vec::new();
    for v in film
        .rgb
        .iter()
        .chain(&film.weight)
        .chain(&film.alpha)
        .chain(&film.lum2)
    {
        out.extend_from_slice(&v.to_le_bytes());
    }
    out
}

/// [`film_bytes`] read back as a film of `size` (`None`: not one).
fn film_from_bytes(bytes: &[u8], size: (u32, u32)) -> Option<Film> {
    let n = (size.0 * size.1) as usize;
    if bytes.len() != n * 6 * 4 {
        return None;
    }
    let values: Vec<f32> = bytes
        .chunks_exact(4)
        .map(|b| f32::from_le_bytes([b[0], b[1], b[2], b[3]]))
        .collect();
    let mut film = Film::new(size.0, size.1);
    film.rgb.copy_from_slice(&values[..3 * n]);
    film.weight.copy_from_slice(&values[3 * n..4 * n]);
    film.alpha.copy_from_slice(&values[4 * n..5 * n]);
    film.lum2.copy_from_slice(&values[5 * n..]);
    Some(film)
}

/// Mean squared error of two linear images.
fn mse(a: &[f32], b: &[f32]) -> f64 {
    a.iter()
        .zip(b)
        .map(|(&x, &y)| {
            let d = f64::from(x) - f64::from(y);
            d * d
        })
        .sum::<f64>()
        / a.len() as f64
}

fn mean(a: &[f32]) -> f64 {
    a.iter().map(|&v| f64::from(v)).sum::<f64>() / a.len() as f64
}

/// PSNR in dB of two 8-bit images.
fn psnr8(a: &[u8], b: &[u8]) -> f64 {
    let m = a
        .iter()
        .zip(b)
        .map(|(&x, &y)| {
            let d = f64::from(x) - f64::from(y);
            d * d
        })
        .sum::<f64>()
        / a.len() as f64;
    10.0 * (255.0 * 255.0 / m.max(1.0e-12)).log10()
}

/// The 8-bit image of `film` with `scene`'s exposure and tone curve.
fn rgb8(scene: &Scene, film: &Film) -> Vec<u8> {
    film.to_srgb8_tonemapped(
        scene.render.exposure_ev,
        rt_core::color::Tonemap::from_u32(scene.render.tonemap),
    )
}

/// One render's numbers against the reference.
#[derive(Clone, Debug)]
struct Measured {
    samples: u32,
    psnr: f64,
    mse: f64,
    mean: f64,
    seconds: f64,
    rgb8: Vec<u8>,
}

/// `scene` (prepared as `prepared`) at `samples` against the reference.
fn measure(
    scene: &Scene,
    prepared: &Prepared,
    samples: u32,
    threads: usize,
    reference: &(Vec<f32>, Vec<u8>),
) -> Measured {
    let start = Instant::now();
    let film = render_prepared(scene, prepared, samples, threads);
    let seconds = start.elapsed().as_secs_f64();
    let linear = film.resolve();
    let rgb8 = rgb8(scene, &film);
    Measured {
        samples,
        psnr: psnr8(&rgb8, &reference.1),
        mse: mse(&linear, &reference.0),
        mean: mean(&linear),
        seconds,
        rgb8,
    }
}

/// Prepares `scene` with its guide trained by `plan` on `threads` threads; the seconds and rays
/// of the training.
fn prepare(scene: &Scene, plan: Plan, threads: usize) -> (Prepared, f64, u64) {
    let mut prepared = Prepared::untrained(scene);
    let start = Instant::now();
    let (tree, rays) = guiding::train_by(scene, &prepared, Isa::detect(), &Threads(threads), plan);
    let seconds = start.elapsed().as_secs_f64();
    prepared.set_guide(Some(tree));
    (prepared, seconds, rays)
}

/// One guided configuration measured: its training and its renders.
struct Guided {
    name: &'static str,
    seconds: f64,
    rays: u64,
    leaves: usize,
    bytes: usize,
    shares: [usize; 4],
    runs: Vec<Measured>,
}

/// The fewest samples of `runs` that reach `k4`'s quality (PSNR and squared error both).
fn fewest(runs: &[Measured], k4: &Measured) -> Option<u32> {
    runs.iter()
        .find(|m| m.psnr >= k4.psnr && m.mse <= k4.mse)
        .map(|m| m.samples)
}

/// The most samples of `runs` whose render and `training` seconds fit in `k4`'s.
fn equal_time<'a>(runs: &'a [Measured], training: f64, k4: &Measured) -> Option<&'a Measured> {
    runs.iter().rfind(|m| m.seconds + training <= k4.seconds)
}

/// `images` (8-bit, [`SIZE`] each) side by side, each twice as large, with a black gap of four
/// pixels: the comparison sheet.
fn sheet(images: &[&[u8]]) -> (u32, u32, Vec<u8>) {
    let (w, h) = SIZE;
    let gap = 4u32;
    let cols = images.len() as u32;
    let width = cols * 2 * w + (cols - 1) * gap;
    let height = 2 * h;
    let mut out = vec![0u8; (width * height * 3) as usize];
    for (k, img) in images.iter().enumerate() {
        let x0 = k as u32 * (2 * w + gap);
        for y in 0..height {
            for x in 0..2 * w {
                let src = (((y / 2) * w + x / 2) * 3) as usize;
                let dst = ((y * width + x0 + x) * 3) as usize;
                out[dst..dst + 3].copy_from_slice(&img[src..src + 3]);
            }
        }
    }
    (width, height, out)
}

/// Runs the measurement, writes `numbers.json`, `k5-guiding.png` and `bottle.rsb` into `dir` and
/// returns the table.
pub fn run(dir: &Path, threads: usize) -> Result<String, String> {
    std::fs::create_dir_all(dir).map_err(|e| format!("{}: {e}", dir.display()))?;
    let mut json = String::from("{\n");
    let mut table = String::new();

    // The reference: K4's, unguided, of another seed. It is kept in `dir` (`reference.film`: the
    // film's sums) and read back by a run that finds it.
    let reference_scene = sized(k4_window_room(true), 1001, false);
    let kept = dir.join("reference.film");
    let film = match std::fs::read(&kept)
        .ok()
        .and_then(|b| film_from_bytes(&b, SIZE))
    {
        Some(film) => film,
        None => {
            let start = Instant::now();
            let prepared = Prepared::new(&reference_scene);
            let film = render_prepared(&reference_scene, &prepared, REFERENCE, threads);
            eprintln!(
                "  reference: {REFERENCE} spp in {:.1} s",
                start.elapsed().as_secs_f64()
            );
            std::fs::write(&kept, film_bytes(&film))
                .map_err(|e| format!("{}: {e}", kept.display()))?;
            film
        }
    };
    let reference = (film.resolve(), rgb8(&reference_scene, &film));
    let reference_mean = mean(&reference.0);

    // K4's render (unguided) at each count.
    let k4_scene = sized(k4_window_room(true), 1, false);
    let k4_prepared = Prepared::new(&k4_scene);
    let k4_runs: Vec<Measured> = COUNTS
        .iter()
        .map(|&n| measure(&k4_scene, &k4_prepared, n, threads, &reference))
        .collect();
    let k4 = k4_runs.last().ok_or("no K4 render")?.clone();
    for m in &k4_runs {
        eprintln!(
            "  K4 at {} spp: PSNR {:.3} dB, MSE {:.4e}, {:.2} s",
            m.samples, m.psnr, m.mse, m.seconds
        );
    }

    // Guided: the defaults (learned shares) and the paper's half and half.
    let guided_scene = sized(k4_window_room(true), 1, true);
    let mut configurations = Vec::new();
    for (name, learn) in [("learned shares", true), ("half and half", false)] {
        let mut plan = Plan::of(&guided_scene);
        plan.learn = learn;
        let (prepared, seconds, rays) = prepare(&guided_scene, plan, threads);
        let tree = prepared.guide().ok_or("the guide was not trained")?;
        let (leaves, bytes, shares) = (tree.leaves(), tree.bytes(), tree.share_counts());
        eprintln!(
            "  {name}: training {seconds:.2} s, {rays} rays, {leaves} leaves, {} KiB, shares {shares:?}",
            bytes / 1024
        );
        let runs: Vec<Measured> = COUNTS
            .iter()
            .map(|&n| {
                let m = measure(&guided_scene, &prepared, n, threads, &reference);
                eprintln!(
                    "    {n} spp: PSNR {:.3} dB, MSE {:.4e}, mean {:.5}, {:.2} s",
                    m.psnr, m.mse, m.mean, m.seconds
                );
                m
            })
            .collect();
        configurations.push(Guided {
            name,
            seconds,
            rays,
            leaves,
            bytes,
            shares,
            runs,
        });
    }

    let _ = writeln!(
        table,
        "window room, K4 (unguided): {}; reference mean {reference_mean:.5}",
        k4_runs
            .iter()
            .map(|m| format!("{} spp {:.2} dB {:.3e}", m.samples, m.psnr, m.mse))
            .collect::<Vec<_>>()
            .join(", ")
    );
    let mut guided_json = Vec::new();
    for g in &configurations {
        let at = g.runs.last().ok_or("no guided render")?;
        let few = fewest(&g.runs, &k4);
        let equal = equal_time(&g.runs, g.seconds, &k4);
        let _ = writeln!(
            table,
            "window room, guided ({}): {}",
            g.name,
            g.runs
                .iter()
                .map(|m| format!("{} spp {:.2} dB {:.3e}", m.samples, m.psnr, m.mse))
                .collect::<Vec<_>>()
                .join(", ")
        );
        let _ = writeln!(
            table,
            "  at {BASELINE} spp: PSNR {:.2} dB against K4's {:.2} dB, MSE {:.3}x, mean {:.5} \
             (K4 {:.5}); K4's quality reached at {}; training {:.2} s ({} rays, {} leaves, {} KiB, \
             shares 0/0.25/0.5/0.75: {:?}); equal time ({:.2} s): {}",
            at.psnr,
            k4.psnr,
            at.mse / k4.mse,
            at.mean,
            k4.mean,
            match few {
                Some(n) => format!(
                    "{n} spp ({:.2}x fewer samples)",
                    f64::from(BASELINE) / f64::from(n)
                ),
                None => format!("no count below {BASELINE} spp"),
            },
            g.seconds,
            g.rays,
            g.leaves,
            g.bytes / 1024,
            g.shares,
            k4.seconds,
            match equal {
                Some(m) => format!(
                    "{} spp in {:.2} s with the training, PSNR {:.2} dB, MSE {:.3}x",
                    m.samples,
                    m.seconds + g.seconds,
                    m.psnr,
                    m.mse / k4.mse
                ),
                None => "no guided count fits".into(),
            }
        );
        guided_json.push(format!(
            "{{\"name\": \"{}\", \"training_seconds\": {:.3}, \"training_rays\": {}, \"leaves\": {}, \
             \"bytes\": {}, \"shares\": {:?}, \"fewest_spp\": {}, \"equal_time_spp\": {}, \"runs\": [{}]}}",
            g.name,
            g.seconds,
            g.rays,
            g.leaves,
            g.bytes,
            g.shares,
            few.map_or("null".into(), |n| n.to_string()),
            equal.map_or("null".into(), |m| m.samples.to_string()),
            g.runs
                .iter()
                .map(|m| format!(
                    "{{\"spp\": {}, \"psnr\": {:.4}, \"mse\": {:e}, \"mean\": {:.6}, \"seconds\": {:.3}}}",
                    m.samples, m.psnr, m.mse, m.mean, m.seconds
                ))
                .collect::<Vec<_>>()
                .join(", ")
        ));
    }
    let _ = writeln!(
        json,
        "  \"window_room\": {{\"reference_mean\": {reference_mean:.6}, \"k4\": [{}], \"guided\": [{}]}},",
        k4_runs
            .iter()
            .map(|m| format!(
                "{{\"spp\": {}, \"psnr\": {:.4}, \"mse\": {:e}, \"mean\": {:.6}, \"seconds\": {:.3}}}",
                m.samples, m.psnr, m.mse, m.mean, m.seconds
            ))
            .collect::<Vec<_>>()
            .join(", "),
        guided_json.join(", ")
    );

    // The comparison sheet.
    let images: Vec<&[u8]> = std::iter::once(reference.1.as_slice())
        .chain(std::iter::once(k4.rgb8.as_slice()))
        .chain(
            configurations
                .iter()
                .filter_map(|g| g.runs.last().map(|m| m.rgb8.as_slice())),
        )
        .collect();
    let (w, h, rgb) = sheet(&images);
    let path = dir.join("k5-guiding.png");
    std::fs::write(&path, rt_core::png::encode(w, h, &rgb))
        .map_err(|e| format!("{}: {e}", path.display()))?;

    // The guide's memory in K4's three scenes.
    let mut memory = Vec::new();
    for (name, scene) in [
        ("window room", k4_window_room(true)),
        ("lamps room", k4_lamps_room()),
        ("glass table", k4_glass_table()),
    ] {
        let scene = sized(scene, 7, true);
        let (prepared, seconds, _) = prepare(&scene, Plan::of(&scene), threads);
        let tree = prepared.guide().ok_or("the guide was not trained")?;
        let budget = guiding::memory_budget(&scene);
        let _ = writeln!(
            table,
            "{name}: guide {} KiB of {} KiB ({} leaves), trained in {seconds:.2} s",
            tree.bytes() / 1024,
            budget / 1024,
            tree.leaves()
        );
        memory.push(format!(
            "{{\"scene\": \"{name}\", \"bytes\": {}, \"budget\": {budget}, \"leaves\": {}}}",
            tree.bytes(),
            tree.leaves()
        ));
    }
    let _ = writeln!(json, "  \"memory\": [{}],", memory.join(", "));
    let _ = writeln!(
        json,
        "  \"shares\": {SHARES:?},\n  \"size\": [{}, {}],\n  \"reference_spp\": {REFERENCE}\n}}",
        SIZE.0, SIZE.1
    );
    let path = dir.join("numbers.json");
    std::fs::write(&path, &json).map_err(|e| format!("{}: {e}", path.display()))?;
    // The product bottle, for timing against an engine of before (`rt bottle.rsb`).
    let bottle = crate::scenes::glass_bottle((480, 360));
    let path = dir.join("bottle.rsb");
    std::fs::write(&path, bottle.to_rsb()).map_err(|e| format!("{}: {e}", path.display()))?;
    Ok(table)
}
