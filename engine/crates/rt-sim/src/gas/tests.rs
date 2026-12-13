//! The gas solver (S6): incompressibility, buoyancy, vorticity confinement, determinism across
//! threads, the packed frame, and a pinned hash that holds on every architecture.

use super::*;

fn plume(res: u32) -> GasParams {
    GasParams {
        res,
        size_mm: 240.0,
        source_z_mm: 10.0,
        source_radius_mm: 24.0,
        ..GasParams::default()
    }
}

fn run(p: &GasParams, frames: u32) -> GasWorld {
    let mut w = GasWorld::new(p);
    for _ in 0..frames {
        w.advance_frame();
    }
    w
}

#[test]
fn the_projection_leaves_the_velocity_nearly_free_of_divergence() {
    // After a few frames the plume has a real flow. Take the step apart: the divergence the
    // forces and the advection leave, and what is left once the pressure has been taken off.
    let p = plume(32);
    let mut w = run(&p, 12);
    let dt = w.dt();
    w.add_source();
    w.buoyancy(dt);
    w.confine(dt);
    w.advect_velocity(dt);
    let before = w.max_divergence();
    w.project();
    let after = w.max_divergence();
    assert!(before > 0.5, "the flow has divergence to remove: {before}");
    assert!(
        after < before * 0.1,
        "projection leaves {after} of {before} 1/s (max |div|)"
    );
    // The solid walls: no normal velocity through them.
    let n = w.n;
    for y in 0..n {
        for z in 0..n {
            assert_eq!(w.u[at(w.dims_u, 0, y, z)], 0.0);
            assert_eq!(w.u[at(w.dims_u, n, y, z)], 0.0);
        }
    }
    for x in 0..n {
        for y in 0..n {
            assert_eq!(w.w[at(w.dims_w, x, y, 0)], 0.0);
        }
    }
}

#[test]
fn more_jacobi_passes_leave_less_divergence() {
    let measure = |jacobi: u32| {
        let mut p = plume(24);
        p.jacobi = jacobi;
        let mut w = run(&p, 8);
        let dt = w.dt();
        w.add_source();
        w.buoyancy(dt);
        w.advect_velocity(dt);
        w.pressure.iter_mut().for_each(|q| *q = 0.0);
        w.project();
        w.max_divergence()
    };
    let (few, many) = (measure(8), measure(80));
    assert!(many < few * 0.5, "{many} should be well under {few}");
}

#[test]
fn heat_makes_the_density_rise() {
    let hot = plume(32);
    let cold = GasParams { lift: 0.0, ..hot };
    let (a, b) = (run(&hot, 30), run(&cold, 30));
    let (zh, zc) = (a.centre_of_mass_z(), b.centre_of_mass_z());
    assert!(zh > zc + 1.5, "hot smoke at {zh} cells, cold at {zc}");
    // And in time: later it is higher.
    let early = run(&hot, 10).centre_of_mass_z();
    assert!(zh > early + 1.0, "{zh} after 30 frames, {early} after 10");
    // The density stays a density.
    assert!(a.density().iter().all(|&d| (0.0..=1.0).contains(&d)));
}

/// A swirling column of air in the middle of an otherwise still box (a Gaussian vortex about
/// the vertical axis: divergence-free), with no source and no heat.
fn column(swirl: f32) -> GasWorld {
    let p = GasParams {
        swirl,
        source_density: 0.0,
        source_temperature: 0.0,
        source_speed: 0.0,
        jitter: 0.0,
        drag: 0.0,
        lift: 0.0,
        weight: 0.0,
        ..plume(32)
    };
    let mut w = GasWorld::new(&p);
    let n = w.n;
    let (c, sigma) = (n as f32 / 2.0, 3.0f32);
    let omega = 4.0f32;
    let g = |dx: f32, dy: f32| (-(dx * dx + dy * dy) / (2.0 * sigma * sigma)).exp();
    for z in 0..n {
        for y in 0..n {
            for x in 1..n {
                w.u[at(w.dims_u, x, y, z)] =
                    -omega * (y as f32 + 0.5 - c) * 0.01 * g(x as f32 - c, y as f32 + 0.5 - c);
            }
        }
        for y in 1..n {
            for x in 0..n {
                w.v[at(w.dims_v, x, y, z)] =
                    omega * (x as f32 + 0.5 - c) * 0.01 * g(x as f32 + 0.5 - c, y as f32 - c);
            }
        }
    }
    w
}

#[test]
fn vorticity_confinement_keeps_the_curl() {
    let (mut calm, mut swirly) = (column(0.0), column(8.0));
    let start = calm.curl_energy();
    for _ in 0..40 {
        calm.advance_frame();
        swirly.advance_frame();
    }
    let (a, b) = (calm.curl_energy(), swirly.curl_energy());
    assert!(
        a < start,
        "semi-Lagrangian advection smooths the curl away: {a} of {start}"
    );
    assert!(b > a * 1.1, "curl energy {b} with confinement, {a} without");
}

#[test]
fn the_same_box_with_any_number_of_threads_is_the_same_bits() {
    let reference = run(
        &GasParams {
            threads: 1,
            ..plume(24)
        },
        6,
    );
    for threads in [2u32, 3, 7, 24, 64] {
        let w = run(
            &GasParams {
                threads,
                ..plume(24)
            },
            6,
        );
        assert_eq!(w.hash(), reference.hash(), "{threads} threads");
        assert_eq!(w.frame(), reference.frame());
    }
}

#[test]
fn a_seed_decides_the_smoke_and_the_same_seed_gives_the_same_bits() {
    let a = run(&plume(24), 5);
    let b = run(&plume(24), 5);
    let c = run(
        &GasParams {
            seed: 99,
            ..plume(24)
        },
        5,
    );
    assert_eq!(a.hash(), b.hash());
    assert_ne!(a.hash(), c.hash());
}

#[test]
fn a_small_smoke_has_a_pinned_hash_on_every_platform() {
    // Only IEEE `+ - * /`, `sqrt`, `floor`, `min`, `max` and the integer counter hash: the same
    // bits on x86-64, aarch64 and wasm32 (with and without simd128).
    let w = run(
        &GasParams {
            res: 16,
            size_mm: 160.0,
            source_z_mm: 10.0,
            source_radius_mm: 20.0,
            ..GasParams::default()
        },
        6,
    );
    assert!(w.mass() > 0.0);
    assert_eq!(w.hash(), PINNED_HASH, "pinned (got {})", w.hash());
}

const PINNED_HASH: u32 = 1_164_005_954;

#[test]
fn the_top_is_open_so_a_plume_leaves_the_box_and_a_closed_lid_would_keep_it() {
    // A warm puff in the middle of the box, no source, no fading: it rises and goes out through
    // the top. (With a lid its mass would pile up under it.)
    let p = GasParams {
        source_density: 0.0,
        source_temperature: 0.0,
        source_speed: 0.0,
        jitter: 0.0,
        fade: 0.0,
        cooling: 0.0,
        lift: 8.0,
        ..plume(32)
    };
    let mut w = GasWorld::new(&p);
    for z in 2..10 {
        for y in 12..20 {
            for x in 12..20 {
                let i = at(w.dims_c, x, y, z);
                w.density[i] = 1.0;
                w.temperature[i] = 1.0;
            }
        }
    }
    let start = w.mass();
    let mut top_before = 0.0f32;
    let mut top_after = 0.0f32;
    for f in 0..120 {
        if f == 40 {
            // The plume is at the top: take the step apart and look at the divergence of the top layer
            // before the projection and after it. An open top lets the flow out, so the pressure can
            // take it away; a lid would leave it there.
            let dt = w.dt();
            w.add_source();
            w.buoyancy(dt);
            w.advect_velocity(dt);
            let top = |w: &GasWorld| {
                let n = w.n;
                w.divergence()[(n - 1) * n * n..]
                    .iter()
                    .fold(0.0f32, |m, d| m.max(d.abs()))
            };
            top_before = top(&w);
            w.project();
            top_after = top(&w);
        }
        w.advance_frame();
    }
    let left = w.mass();
    assert!(left < 0.35 * start, "{left} of {start} is still in the box");
    assert!(
        top_before > 0.5,
        "the plume reached the top with divergence to remove: {top_before}"
    );
    assert!(
        top_after < 0.1 * top_before,
        "the top layer keeps {top_after} of {top_before} 1/s"
    );
}

#[test]
fn a_packed_frame_round_trips_and_skips_the_empty_bricks() {
    let w = run(&plume(24), 10);
    let voxels = w.voxels();
    let packed = w.frame();
    let un = unpack_frame(&packed).unwrap();
    assert_eq!(un.dims, [24, 24, 24]);
    assert_eq!(un.voxels, voxels);
    assert_eq!(frame_len(&packed), Some(packed.len()));
    assert!(
        packed.len() < voxels.len(),
        "{} against {}",
        packed.len(),
        voxels.len()
    );
    // Something that is not a frame, or is cut short, is refused.
    assert!(unpack_frame(&packed[..packed.len() - 1]).is_none());
    assert!(unpack_frame(b"SMKF").is_none());
    assert!(unpack_frame(&[0u8; 40]).is_none());
    // An odd size has partial bricks.
    let dims = [13, 9, 11];
    let data: Vec<u8> = (0..13 * 9 * 11).map(|i| (i % 251) as u8).collect();
    assert_eq!(unpack_frame(&pack_frame(dims, &data)).unwrap().voxels, data);
}

#[test]
fn the_density_byte_is_a_square_root_curve_that_decodes_to_itself() {
    assert_eq!(encode_density(0.0), 0);
    assert_eq!(encode_density(1.0), 255);
    assert_eq!(encode_density(-3.0), 0);
    assert_eq!(encode_density(7.0), 255);
    assert_eq!(decode_density(255), 1.0);
    for v in 0..=255u8 {
        assert_eq!(encode_density(decode_density(v)), v);
    }
}

#[test]
fn the_parameters_round_trip_and_bad_ones_are_refused() {
    let p = GasParams {
        seed: 7,
        threads: 3,
        breeze_x: 0.2,
        ..GasParams::default()
    };
    assert_eq!(GasParams::decode(&p.encode()).unwrap(), p);
    assert_eq!(GasParams::decode(b"GAS1"), Err(GasError::Bytes));
    let bad = GasParams { res: 4, ..p };
    assert_eq!(
        GasParams::decode(&bad.encode()),
        Err(GasError::Field("res"))
    );
    let nan = GasParams {
        lift: f32::NAN,
        ..p
    };
    assert_eq!(
        GasParams::decode(&nan.encode()),
        Err(GasError::Field("lift"))
    );
}

/// The bake times of the grid levels, one thread and all of them: `cargo test -p rt-sim --release
/// bake_times -- --ignored --nocapture` (the numbers in the ROADMAP's S6 paragraph).
#[test]
#[ignore]
fn bake_times() {
    for res in [48u32, 64, 96, 128] {
        for threads in [1u32, 8] {
            let p = GasParams {
                res,
                threads,
                ..GasParams::default()
            };
            let mut w = GasWorld::new(&p);
            let start = std::time::Instant::now();
            for _ in 0..10 {
                w.advance_frame();
            }
            let per = start.elapsed().as_secs_f64() * 100.0;
            let packed = w.frame().len();
            println!("{res}^3, {threads} thread(s): {per:.1} ms a frame, {packed} bytes packed");
        }
    }
}

/// Where the plume goes for the interface's presets (`cargo test -p rt-sim --release calibration --
/// --ignored --nocapture`): the height of its centre of mass and the tallest cell with smoke.
#[test]
#[ignore]
fn calibration() {
    for (name, rise, swirl, fade, size, radius) in [
        ("steam", 0.55f32, 0.5f32, 0.65f32, 260.0f32, 28.0f32),
        ("smoke", 0.8, 0.7, 0.25, 400.0, 12.0),
        ("mist", 0.2, 0.35, 0.2, 500.0, 90.0),
    ] {
        let p = GasParams {
            res: 48,
            size_mm: size,
            fps: 24.0,
            lift: 0.2 + 5.0 * rise,
            source_speed: 0.02 + 0.25 * rise,
            swirl: 10.0 * swirl,
            jitter: 0.02 + 0.12 * swirl,
            fade: 0.05 + 2.2 * fade,
            cooling: 0.35,
            source_radius_mm: radius,
            source_z_mm: 8.0,
            ..GasParams::default()
        };
        let mut w = GasWorld::new(&p);
        for f in 1..=144 {
            w.advance_frame();
            if f % 24 == 0 {
                let top = w
                    .density()
                    .iter()
                    .enumerate()
                    .filter(|(_, &d)| d > 0.02)
                    .map(|(i, _)| i / (48 * 48))
                    .max()
                    .unwrap_or(0);
                println!(
                    "{name} t={}s: com {:.1} mm, top {} mm, mass {:.0}",
                    f / 24,
                    w.centre_of_mass_z() * size / 48.0,
                    top as f32 * size / 48.0,
                    w.mass()
                );
            }
        }
    }
}
