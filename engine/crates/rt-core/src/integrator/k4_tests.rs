//! K4: the interior scenes through the path tracer. The portal of the closed room with one window
//! keeps its mean and cuts the error at 64 samples by more than half; next-event estimation alone
//! and with the BSDF agree with it (the densities are consistent); the room with twelve lamps
//! chooses them per point with the mean of choosing by flux and less variance; the clamp moves the
//! sunlit room by less than 2 % and takes the focused light of the glass table. `rt --k4-numbers` measures the same at full
//! size against long references (the numbers of ROADMAP K4).

use super::*;
use crate::example::{k4_glass_table, k4_lamps_room, k4_sun, k4_window_room};
use crate::image::Film;
use crate::light::Techniques;
use crate::render::{render_tile_prepared, TileRect};

/// Renders samples `from..to` of `scene` with `prepared` (one thread).
fn film(scene: &Scene, prepared: &Prepared, from: u32, to: u32) -> Film {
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

/// The mean squared error of an image of `n` samples per pixel, from two independent ones
/// (samples `0..n` and `n..2n`): for an unbiased estimator `E[(a - b)²] / 2` is its variance, its
/// error against the converged image. Every channel; and the mean of the two.
fn error_and_mean(scene: &Scene, prepared: &Prepared, n: u32) -> (f64, f64) {
    let a = film(scene, prepared, 0, n).resolve();
    let b = film(scene, prepared, n, 2 * n).resolve();
    let mse = a
        .iter()
        .zip(&b)
        .map(|(&x, &y)| {
            let d = f64::from(x) - f64::from(y);
            d * d / 2.0
        })
        .sum::<f64>()
        / a.len() as f64;
    (mse, (mean(&a) + mean(&b)) / 2.0)
}

#[test]
fn a_portal_keeps_the_mean_of_the_room_and_halves_its_error() {
    let plain = k4_window_room(false);
    let portal = k4_window_room(true);
    let (p0, p1) = (Prepared::new(&plain), Prepared::new(&portal));
    assert!(p0.lights.portals().is_none());
    assert_eq!(p1.lights.portals().map(|p| p.len()), Some(1));
    let (e0, m0) = error_and_mean(&plain, &p0, 64);
    let (e1, m1) = error_and_mean(&portal, &p1, 64);
    eprintln!(
        "K4 window room at 64 spp: error {e0:.3e} without the portal, {e1:.3e} with it ({:.3}x); means {m0:.5} and {m1:.5}",
        e1 / e0
    );
    assert!(e1 <= 0.5 * e0, "the error at 64 samples: {e1} vs {e0}");
    // The same picture: the means of 256 samples (the plain one's own noise is about 1 %).
    let (_, m0) = error_and_mean(&plain, &p0, 128);
    let (_, m1) = error_and_mean(&portal, &p1, 128);
    assert!((m1 / m0 - 1.0).abs() < 0.02, "means {m1} vs {m0}");
}

#[test]
fn with_a_portal_each_technique_alone_finds_the_same_light() {
    // A small crop of the room; MIS, next-event estimation alone and BSDF sampling alone all
    // converge to the one mean when the densities the portal reports are the densities it draws
    // with (BSDF sampling alone is noisy: many samples).
    let mut scene = k4_window_room(true);
    scene.render.width = 16;
    scene.render.height = 12;
    let by = |techniques| {
        let mut prepared = Prepared::new(&scene);
        prepared.lights.techniques = techniques;
        mean(&film(&scene, &prepared, 0, 1024).resolve())
    };
    let mis = by(Techniques::Mis);
    let lights = by(Techniques::LightsOnly);
    let bsdf = by(Techniques::BsdfOnly);
    eprintln!("K4 techniques: MIS {mis:.5}, lights only {lights:.5}, BSDF only {bsdf:.5}");
    assert!((lights / mis - 1.0).abs() < 0.02, "{lights} vs {mis}");
    assert!((bsdf / mis - 1.0).abs() < 0.04, "{bsdf} vs {mis}");
}

#[test]
fn twelve_lamps_chosen_per_point_keep_the_mean_of_flux_with_less_variance() {
    // E12's per-point selection (the flat light tree: every light weighed at the point, as K4
    // asks of a tree with few lights) against the selection by flux it replaced.
    let scene = k4_lamps_room();
    assert_eq!(scene.lights.len(), 12);
    let local = Prepared::new(&scene);
    assert!(local.lights.per_point);
    let mut flux = Prepared::new(&scene);
    flux.lights.per_point = false;
    let (e_local, m_local) = error_and_mean(&scene, &local, 64);
    let (e_flux, m_flux) = error_and_mean(&scene, &flux, 64);
    eprintln!(
        "K4 twelve lamps at 64 spp: per point error {e_local:.3e} mean {m_local:.5}; by flux error {e_flux:.3e} mean {m_flux:.5}"
    );
    assert!(
        (m_local / m_flux - 1.0).abs() < 0.01,
        "{m_local} vs {m_flux}"
    );
    assert!(e_local < e_flux, "{e_local} vs {e_flux}");
}

#[test]
fn the_clamp_keeps_the_mean_of_the_sunlit_room() {
    // The window room in the sun: the light of the sun's patch that bounces off the coated floor
    // and the satin ball is what clamping cuts. At the Doctor's clamp for fireflies
    // (`core/doctor-engine.ts` FIREFLY_CLAMP, 10) the mean moves by less than 2 %.
    let mut scene = k4_window_room(true);
    scene.lights = vec![k4_sun()];
    let mut clamped = scene.clone();
    clamped.render.clamp_indirect = 10.0;
    let (e0, m0) = error_and_mean(&scene, &Prepared::new(&scene), 128);
    let (e1, m1) = error_and_mean(&clamped, &Prepared::new(&clamped), 128);
    eprintln!(
        "K4 sunlit room at 128 spp: unclamped mean {m0:.5} error {e0:.3e}; clamped at 10 mean {m1:.5} error {e1:.3e}"
    );
    assert!((m1 / m0 - 1.0).abs() < 0.02, "{m1} vs {m0}");
    assert!(e1 <= e0);
}

#[test]
fn the_clamp_takes_the_focused_light_of_the_glass_table() {
    // Under the glass top the sun arrives only through two refractions, which next-event
    // estimation cannot follow: with no caustic photons it is fireflies, and the clamp takes it
    // (INTERIORS.md §4: focused light is off by default). It cuts the error by orders of
    // magnitude and the mean by the light of those patches.
    let scene = k4_glass_table();
    let mut clamped = scene.clone();
    clamped.render.clamp_indirect = 10.0;
    let (e0, m0) = error_and_mean(&scene, &Prepared::new(&scene), 64);
    let (e1, m1) = error_and_mean(&clamped, &Prepared::new(&clamped), 64);
    eprintln!(
        "K4 glass table at 64 spp: unclamped mean {m0:.5} error {e0:.3e}; clamped at 10 mean {m1:.5} error {e1:.3e}"
    );
    assert!(e1 < 0.01 * e0, "{e1} vs {e0}");
    assert!(m1 < m0);
}

/// `scene` at `width × height` with `seed`.
fn sized(scene: &Scene, width: u32, height: u32, seed: u32) -> Scene {
    let mut s = scene.clone();
    s.render.width = width;
    s.render.height = height;
    s.render.seed = seed;
    s
}

#[test]
#[ignore = "K4's acceptance numbers for the lamps (minutes): cargo test -p rt-core --release --lib k4_lamp_numbers -- --ignored --nocapture"]
fn k4_lamp_numbers() {
    // The room with twelve lamps at 128 × 96: the per-point selection and the one by flux, each
    // at 2048 samples (their means) and at 64 (their errors against the per-point reference of
    // another seed).
    let base = k4_lamps_room();
    let reference_scene = sized(&base, 128, 96, 1001);
    let reference = film(&reference_scene, &Prepared::new(&reference_scene), 0, 2048).resolve();
    let scene = sized(&base, 128, 96, 1);
    let local = Prepared::new(&scene);
    let mut flux = Prepared::new(&scene);
    flux.lights.per_point = false;
    let mse = |a: &[f32]| {
        a.iter()
            .zip(&reference)
            .map(|(&x, &y)| (f64::from(x) - f64::from(y)).powi(2))
            .sum::<f64>()
            / a.len() as f64
    };
    let (by_point, by_flux) = (
        film(&scene, &local, 0, 64).resolve(),
        film(&scene, &flux, 0, 64).resolve(),
    );
    let flux_mean = mean(&film(&scene, &flux, 0, 2048).resolve());
    let reference_mean = mean(&reference);
    eprintln!(
        "K4 twelve lamps 128x96: mean per point (2048 spp) {reference_mean:.5}, by flux (2048 spp) {flux_mean:.5} ({:+.2} %); MSE at 64 spp per point {:.4e}, by flux {:.4e} ({:.3}x)",
        100.0 * (flux_mean / reference_mean - 1.0),
        mse(&by_point),
        mse(&by_flux),
        mse(&by_point) / mse(&by_flux)
    );
}
