//! The acceptance numbers of K4 (`rt --k4-numbers <dir>`), on K4's own interior scenes at
//! [`SIZE`]: the closed room with one window lit by the sky (`rt_core::example::k4_window_room`)
//! with and without its portal against a long reference; the same room in the sun and the glass
//! table, clamped and not; and the denoiser at 64 samples against 256 samples without it, both
//! against the reference (PSNR of the 8-bit image). `numbers.json` holds them and the table is
//! printed. The selection of twelve lamps per point against by flux is measured in `rt-core`
//! (`integrator::k4_tests`, which can turn the selection by flux on).

use crate::{render, RenderOutput};
use rt_core::example::{k4_glass_table, k4_sun, k4_window_room};
use rt_core::scene::{Scene, DENOISE_IMAGE};
use std::fmt::Write as _;
use std::path::Path;
use std::time::Instant;

/// The image size of the measurement.
pub const SIZE: (u32, u32) = (160, 120);
/// Samples of the references.
pub const REFERENCE: u32 = 4096;

/// `scene` at the measurement's size and `seed`.
fn sized(mut scene: Scene, seed: u32) -> Scene {
    scene.render.width = SIZE.0;
    scene.render.height = SIZE.1;
    scene.render.seed = seed;
    scene
}

/// The resolved linear RGB of a render.
fn linear(out: &RenderOutput) -> Vec<f32> {
    out.film.resolve()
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

/// Renders and says how long it took.
fn timed(scene: &Scene, samples: u32, threads: usize, what: &str) -> RenderOutput {
    let start = Instant::now();
    let out = render(scene, samples, threads);
    eprintln!(
        "  {what}: {samples} spp in {:.1} s",
        start.elapsed().as_secs_f64()
    );
    out
}

/// Runs the measurement, writes `numbers.json` into `dir` and returns the printed table.
pub fn run(dir: &Path, threads: usize) -> Result<String, String> {
    std::fs::create_dir_all(dir).map_err(|e| format!("{}: {e}", dir.display()))?;
    let mut json = String::from("{\n");
    let mut table = String::new();

    // 1. Portals: the error at 64 samples with and without, against the portal's reference.
    let reference = linear(&timed(
        &sized(k4_window_room(true), 1001),
        REFERENCE,
        threads,
        "window room reference",
    ));
    let plain = timed(&sized(k4_window_room(false), 1), 64, threads, "no portal");
    let portal = timed(&sized(k4_window_room(true), 1), 64, threads, "portal");
    let (e0, e1) = (
        mse(&linear(&plain), &reference),
        mse(&linear(&portal), &reference),
    );
    let (m0, m1, mr) = (
        mean(&linear(&plain)),
        mean(&linear(&portal)),
        mean(&reference),
    );
    let (t0, t1) = (plain.elapsed.as_secs_f64(), portal.elapsed.as_secs_f64());
    let _ = writeln!(
        table,
        "window room, 64 spp: MSE {e0:.4e} without the portal, {e1:.4e} with it ({:.3}x); \
         means {m0:.5} / {m1:.5}, reference {mr:.5}; time {t0:.2} s / {t1:.2} s",
        e1 / e0
    );
    let _ = writeln!(
        json,
        "  \"portal\": {{\"mse_without\": {e0:e}, \"mse_with\": {e1:e}, \"ratio\": {:.4}, \
         \"mean_without\": {m0:.6}, \"mean_with\": {m1:.6}, \"mean_reference\": {mr:.6}, \
         \"seconds_without\": {t0:.3}, \"seconds_with\": {t1:.3}}},",
        e1 / e0
    );

    // 2. The clamp: the sunlit room and the glass table, at the reference's samples, with the
    // Doctor's clamp for fireflies (10) and without.
    let mut sunlit = k4_window_room(true);
    sunlit.lights = vec![k4_sun()];
    for (name, scene) in [("sunlit room", sunlit), ("glass table", k4_glass_table())] {
        let scene = sized(scene, 2002);
        let mut clamped = scene.clone();
        clamped.render.clamp_indirect = 10.0;
        let free = mean(&linear(&timed(&scene, REFERENCE, threads, name)));
        let cut = mean(&linear(&timed(&clamped, REFERENCE, threads, name)));
        let _ = writeln!(
            table,
            "{name}, {REFERENCE} spp: mean {free:.5} unclamped, {cut:.5} clamped at 10 ({:+.2} %)",
            100.0 * (cut / free - 1.0)
        );
        let key = name.replace(' ', "_");
        let _ = writeln!(
            json,
            "  \"clamp_{key}\": {{\"unclamped\": {free:.6}, \"clamped\": {cut:.6}, \"change\": {:.5}}},",
            cut / free - 1.0
        );
    }

    // 3. The denoiser: 64 samples denoised and 256 without, against the reference (the sunlit
    // room, the denoiser's guides rendered with it).
    let mut sunlit = k4_window_room(true);
    sunlit.lights = vec![k4_sun()];
    let reference_scene = sized(sunlit.clone(), 3003);
    let reference = timed(&reference_scene, REFERENCE, threads, "sunlit reference");
    let reference8 = reference.to_rgb8(&reference_scene);
    let mut noisy = sized(sunlit, 3);
    noisy.render.denoise = DENOISE_IMAGE;
    let at64 = timed(&noisy, 64, threads, "64 spp with guides");
    let denoised = at64.denoised(threads).ok_or("the denoiser had no guides")?;
    let denoised8 = denoised.to_srgb8_tonemapped(
        noisy.render.exposure_ev,
        rt_core::color::Tonemap::from_u32(noisy.render.tonemap),
    );
    let at256 = timed(&noisy, 256, threads, "256 spp");
    let (p64, p64raw, p256) = (
        psnr8(&denoised8, &reference8),
        psnr8(&at64.to_rgb8(&noisy), &reference8),
        psnr8(&at256.to_rgb8(&noisy), &reference8),
    );
    let _ = writeln!(
        table,
        "sunlit room against {REFERENCE} spp: PSNR {p64:.2} dB at 64 spp denoised, \
         {p256:.2} dB at 256 spp without, {p64raw:.2} dB at 64 spp without"
    );
    let _ = writeln!(
        json,
        "  \"denoise\": {{\"psnr_64_denoised\": {p64:.3}, \"psnr_256\": {p256:.3}, \"psnr_64\": {p64raw:.3}}},"
    );
    let _ = writeln!(
        json,
        "  \"size\": [{}, {}],\n  \"reference_spp\": {REFERENCE}\n}}",
        SIZE.0, SIZE.1
    );
    let path = dir.join("numbers.json");
    std::fs::write(&path, &json).map_err(|e| format!("{}: {e}", path.display()))?;
    Ok(table)
}
