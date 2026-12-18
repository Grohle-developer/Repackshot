//! Integration tests: the library entry points that `rt` is built from, no subprocesses.

use rt_cli::cli::{parse_args, run, Command, K3View, Options, S3Example};
use rt_core::scene::Scene;
use std::path::PathBuf;

/// A scratch file path inside Cargo's per-target temporary directory.
fn scratch(name: &str) -> PathBuf {
    PathBuf::from(env!("CARGO_TARGET_TMPDIR")).join(name)
}

fn luma(rgb8: &[u8], width: usize, x: usize, y: usize) -> u32 {
    let p = &rgb8[(y * width + x) * 3..(y * width + x) * 3 + 3];
    p.iter().map(|&c| u32::from(c)).sum()
}

#[test]
fn example_scene_renders_a_bright_centre_and_a_darker_corner() {
    let (width, height) = (96usize, 72usize);
    let mut scene = rt_core::example::scene();
    let options = Options {
        samples: Some(2),
        threads: Some(2),
        size: Some((96, 72)),
        max_seconds: None,
        ..Options::default()
    };
    let (samples, threads) = options.apply(&mut scene);
    let output = rt_cli::render(&scene, samples, threads);

    // At least a camera ray per pixel and sample; shadow and bounce rays on top.
    assert!(output.rays > (width * height) as u64 * u64::from(samples));
    assert_eq!(output.samples, samples);
    let rgb8 = output.to_rgb8(&scene);
    assert_eq!(rgb8.len(), width * height * 3);
    // The lit sphere fills the middle of the frame: its brightest pixel (the highlight side)
    // outshines every corner, which shows the dome or the floor and is not black either.
    let centre = (width / 3..2 * width / 3)
        .flat_map(|x| (height / 3..2 * height / 3).map(move |y| (x, y)))
        .map(|(x, y)| luma(&rgb8, width, x, y))
        .max()
        .unwrap_or(0);
    for (x, y) in [
        (0, 0),
        (width - 1, 0),
        (0, height - 1),
        (width - 1, height - 1),
    ] {
        let corner = luma(&rgb8, width, x, y);
        assert!(
            centre > corner,
            "centre {centre} should be brighter than the corner ({x}, {y}) {corner}"
        );
        assert!(corner > 30, "corner ({x}, {y}) is black: {corner}");
    }
    assert!(
        centre > 400,
        "centre {centre} is too dark to be the lit sphere"
    );
}

#[test]
fn the_cli_writes_a_valid_png_for_the_example() {
    let png_path = scratch("example.png");
    let _ = std::fs::remove_file(&png_path);
    let args: Vec<String> = [
        "--example",
        "-o",
        png_path.to_str().unwrap(),
        "--samples",
        "1",
        "--size",
        "64x48",
    ]
    .iter()
    .map(|s| s.to_string())
    .collect();
    run(parse_args(&args).expect("valid arguments")).expect("render succeeds");

    let png = std::fs::read(&png_path).expect("PNG written");
    assert_eq!(&png[..8], &rt_core::png::SIGNATURE);
    assert_eq!(&png[12..16], b"IHDR");
    assert_eq!(u32::from_be_bytes(png[16..20].try_into().unwrap()), 64);
    assert_eq!(u32::from_be_bytes(png[20..24].try_into().unwrap()), 48);
    assert_eq!(&png[png.len() - 8..png.len() - 4], b"IEND");
}

#[test]
fn write_example_produces_a_readable_rsb_file() {
    let path = scratch("example.rsb");
    run(Command::WriteExample { path: path.clone() }).expect("write succeeds");
    let bytes = std::fs::read(&path).expect("RSB written");
    assert_eq!(Scene::from_rsb(&bytes), Ok(rt_core::example::scene()));
}

#[test]
fn rendering_an_rsb_file_matches_rendering_the_built_in_scene() {
    let path = scratch("roundtrip.rsb");
    std::fs::write(&path, rt_core::example::scene().to_rsb()).unwrap();
    let from_file = Scene::from_rsb(&std::fs::read(&path).unwrap()).unwrap();
    let mut a = from_file;
    let mut b = rt_core::example::scene();
    for scene in [&mut a, &mut b] {
        scene.render.width = 48;
        scene.render.height = 36;
    }
    assert_eq!(rt_cli::render(&a, 1, 1).film, rt_cli::render(&b, 1, 1).film);
}

#[test]
fn the_result_does_not_depend_on_the_thread_count() {
    let mut scene = rt_core::example::scene();
    scene.render.width = 70; // not a multiple of the tile size
    scene.render.height = 50;
    let one = rt_cli::render(&scene, 2, 1);
    let many = rt_cli::render(&scene, 2, 5);
    assert_eq!(one.film, many.film);
    assert_eq!(one.rays, many.rays);
    assert!(one.rays > 70 * 50 * 2);
}

#[test]
fn ies_lights_render_the_same_pixels_on_one_four_and_sixteen_threads() {
    // L5: the profile's lookup, the selection weights that read it and the sphere's cone are the
    // same arithmetic whoever runs them. 160 x 120 is twenty tiles, so sixteen threads all work.
    let mut scene = rt_core::example::l5_scene();
    assert!(scene.lights.iter().filter(|l| l.ies.is_some()).count() >= 2);
    scene.render.max_samples = 3;
    let one = rt_cli::render(&scene, 3, 1);
    for threads in [4, 16] {
        let many = rt_cli::render(&scene, 3, threads);
        assert_eq!(one.film, many.film, "{threads} threads");
        assert_eq!(one.rays, many.rays, "{threads} threads");
    }
    // And through the file the page would send: the scene read back renders the same film.
    let read = Scene::from_rsb(&scene.to_rsb()).expect("the scene reads back");
    assert_eq!(rt_cli::render(&read, 3, 4).film, one.film);
}

#[test]
fn write_l5_example_produces_a_readable_rsb_file() {
    let path = scratch("l5.rsb");
    run(Command::WriteL5Example { path: path.clone() }).expect("write succeeds");
    let bytes = std::fs::read(&path).expect("RSB written");
    assert_eq!(Scene::from_rsb(&bytes), Ok(rt_core::example::l5_scene()));
}

#[test]
fn the_k5_guided_room_renders_the_same_pixels_on_one_four_and_sixteen_threads() {
    // K5: the guide is trained on the host's threads (rt_cli::Threads), its chunks claimed in any
    // order and added up in theirs: the same tree, so the same pixels and the same rays, as the
    // guide `Prepared::new` trains on one thread (the wasm module's).
    let scene = rt_core::example::k5_guided_room();
    let isa = rt_core::simd::Isa::detect();
    let (one, rays) = rt_cli::prepare(&scene, 1, isa);
    assert!(one.guide().is_some() && rays > 0);
    for threads in [4, 16] {
        let (many, r) = rt_cli::prepare(&scene, threads, isa);
        assert_eq!(many.guide(), one.guide(), "{threads} threads");
        assert_eq!(r, rays);
    }
    assert_eq!(
        rt_core::integrator::Prepared::new(&scene).guide(),
        one.guide()
    );
    let first = rt_cli::render(&scene, 2, 1);
    for threads in [4, 16] {
        let many = rt_cli::render(&scene, 2, threads);
        assert_eq!(first.film, many.film, "{threads} threads");
        assert_eq!(first.rays, many.rays, "{threads} threads");
    }
    // The example `rt --write-k5-example` writes reads back as the scene.
    let path = scratch("k5.rsb");
    run(Command::WriteK5Example { path: path.clone() }).expect("write succeeds");
    let bytes = std::fs::read(&path).expect("RSB written");
    assert_eq!(Scene::from_rsb(&bytes), Ok(scene));
}

#[test]
fn the_k3_views_render_the_same_pixels_on_one_four_and_sixteen_threads() {
    // K3: the panoramic projections, the exterior factor and the instance hidden to the camera are
    // the same arithmetic whoever runs them. 160 x 120 is twenty tiles, so sixteen threads all work.
    for view in [K3View::Plan, K3View::Panorama, K3View::Fisheye] {
        let mut scene = view.scene();
        scene.render.width = 160;
        scene.render.height = 120;
        let one = rt_cli::render(&scene, 2, 1);
        for threads in [4, 16] {
            let many = rt_cli::render(&scene, 2, threads);
            assert_eq!(one.film, many.film, "{view:?}, {threads} threads");
            assert_eq!(one.rays, many.rays, "{view:?}, {threads} threads");
        }
        let read = Scene::from_rsb(&scene.to_rsb()).expect("the scene reads back");
        assert_eq!(rt_cli::render(&read, 2, 4).film, one.film, "{view:?}");
    }
}

#[test]
fn the_s3_scenes_render_the_same_pixels_on_one_four_and_sixteen_threads() {
    // S3: the drops, the mixes of shapes and the front glass are the same arithmetic whoever runs
    // them (the glass is laid out once per scene; the particles are evaluated in any order).
    // S3b: and the pane the simulation of the rain left, laid out drop by drop. S3c: and the
    // parts the rain, dust and snow left their weather on, with their drops' caps. S3d: and the
    // drops in the air. S3f: and the drops with their shapes (deformed caps). S3e: and the studio
    // floor's weather, a part that moved, the set's fine samples and the dust's motes. S7: and
    // the water poured into its glass, nested by priority.
    for which in [
        S3Example::Drops,
        S3Example::Glass,
        S3Example::WetGlass,
        S3Example::WetParts,
        S3Example::Flight,
        S3Example::Organic,
        S3Example::Floor,
        S3Example::Moving,
        S3Example::Dust,
        S3Example::Liquid,
    ] {
        let scene = which.scene();
        let one = rt_cli::render(&scene, 2, 1);
        for threads in [4, 16] {
            let many = rt_cli::render(&scene, 2, threads);
            assert_eq!(one.film, many.film, "{which:?}, {threads} threads");
            assert_eq!(one.rays, many.rays, "{which:?}, {threads} threads");
        }
        let read = Scene::from_rsb(&scene.to_rsb()).expect("the scene reads back");
        assert_eq!(rt_cli::render(&read, 2, 4).film, one.film, "{which:?}");
    }
}

#[test]
fn write_s3_examples_produce_readable_rsb_files() {
    for (which, flag, name) in [
        (S3Example::Drops, "--write-s3-drops-example", "s3-drops.rsb"),
        (S3Example::Glass, "--write-s3-glass-example", "s3-glass.rsb"),
        (
            S3Example::WetGlass,
            "--write-s3b-wet-example",
            "s3b-wet.rsb",
        ),
        (
            S3Example::WetParts,
            "--write-s3c-wet-example",
            "s3c-wet.rsb",
        ),
        (
            S3Example::Flight,
            "--write-s3d-flight-example",
            "s3d-flight.rsb",
        ),
        (
            S3Example::Organic,
            "--write-s3f-organic-example",
            "s3f-organic.rsb",
        ),
        (S3Example::Floor, "--write-s3e-example", "s3e-floor.rsb"),
        (
            S3Example::Moving,
            "--write-s3e-moving-example",
            "s3e-moving.rsb",
        ),
        (S3Example::Dust, "--write-s3e-dust-example", "s3e-dust.rsb"),
        (
            S3Example::Liquid,
            "--write-s7-liquid-example",
            "s7-liquid.rsb",
        ),
    ] {
        let path = scratch(name);
        let args = [flag.to_string(), path.to_str().unwrap().to_string()];
        let command = parse_args(&args).expect("valid arguments");
        assert_eq!(
            command,
            Command::WriteS3Example {
                which,
                path: path.clone()
            }
        );
        run(command).expect("write succeeds");
        let bytes = std::fs::read(&path).expect("RSB written");
        assert_eq!(Scene::from_rsb(&bytes), Ok(which.scene()));
        let extra = [
            flag.to_string(),
            name.to_string(),
            "--samples".into(),
            "2".into(),
        ];
        assert!(parse_args(&extra).is_err());
    }
}

#[test]
fn write_s3f_strip_writes_a_scene_per_frame() {
    let dir = scratch("s3f-strip");
    let args = [
        "--write-s3f-strip".to_string(),
        dir.to_str().unwrap().to_string(),
    ];
    let command = parse_args(&args).expect("valid arguments");
    assert_eq!(command, Command::WriteS3fStrip { dir: dir.clone() });
    run(command).expect("write succeeds");
    for steps in rt_phys::example::ORGANIC_STRIP_STEPS {
        let bytes = std::fs::read(dir.join(format!("s3f-strip-{steps}.rsb"))).expect("written");
        assert_eq!(
            Scene::from_rsb(&bytes),
            Ok(rt_phys::example::s3f_organic_scene_at(steps))
        );
    }
    assert!(parse_args(&[
        "--write-s3f-strip".into(),
        "x".into(),
        "--samples".into(),
        "2".into()
    ])
    .is_err());
}

#[test]
fn write_s3e_strip_writes_a_scene_per_frame() {
    let dir = scratch("s3e-strip");
    let args = [
        "--write-s3e-strip".to_string(),
        dir.to_str().unwrap().to_string(),
    ];
    let command = parse_args(&args).expect("valid arguments");
    assert_eq!(command, Command::WriteS3eStrip { dir: dir.clone() });
    run(command).expect("write succeeds");
    let frames = rt_phys::example::s3e_strip();
    assert!(frames.len() >= 10);
    for (name, scene) in frames {
        let bytes = std::fs::read(dir.join(format!("s3e-{name}.rsb"))).expect("written");
        assert_eq!(Scene::from_rsb(&bytes), Ok(scene), "{name}");
    }
    assert!(parse_args(&[
        "--write-s3e-strip".into(),
        "x".into(),
        "--samples".into(),
        "2".into()
    ])
    .is_err());
}

#[test]
fn the_water_table_reads_its_input_and_writes_a_row_per_family_and_tilt() {
    let input = scratch("water.txt");
    let output = scratch("water.json");
    std::fs::write(
        &input,
        "seconds 0.5\nrain 2e-5 6576 1.2 0.4\nfamily GLASS 70 50\nfamily PLASTIC 90 65\n",
    )
    .expect("written");
    let args = [
        "--water-table".to_string(),
        input.to_str().unwrap().to_string(),
        "-o".to_string(),
        output.to_str().unwrap().to_string(),
    ];
    let command = parse_args(&args).expect("valid arguments");
    assert_eq!(
        command,
        Command::WaterTable {
            input: input.clone(),
            output: output.clone()
        }
    );
    run(command).expect("the table runs");
    let json = std::fs::read_to_string(&output).expect("written");
    assert!(json.starts_with("{\"seconds\":0.5,\"rain\":{\"density\":0.00002"));
    assert_eq!(json.matches("\"family\":").count(), 2 * 5);
    for tilt in rt_phys::example::WATER_TILTS_DEG {
        assert!(json.contains(&format!("\"tiltDeg\":{tilt},")), "{tilt}");
    }
    assert!(json.contains("\"outline\":{\"round\":"));
    // Without -o, with another option, or a bad input: refused.
    assert!(parse_args(&args[..2]).is_err());
    assert!(parse_args(&[args.to_vec(), vec!["--samples".into(), "2".into()]].concat()).is_err());
    for bad in [
        "rain 2e-5 6576 1.2 0.4\n",
        "family GLASS 70 50\n",
        "rain 2e-5 x 1.2 0.4\nfamily GLASS 70 50\n",
        "rain 2e-5 6576 1.2 0.4\nfamily GLASS 70 50\nsnow 3\n",
    ] {
        assert!(rt_cli::cli::water_input(bad).is_err(), "{bad}");
    }
}

#[test]
fn write_s3b_wet_spec_writes_the_parity_panes_spec() {
    let path = scratch("s3b-wet.wet1");
    let args = [
        "--write-s3b-wet-spec".to_string(),
        path.to_str().unwrap().to_string(),
    ];
    let command = parse_args(&args).expect("valid arguments");
    assert_eq!(command, Command::WriteWetSpec { path: path.clone() });
    run(command).expect("write succeeds");
    let bytes = std::fs::read(&path).expect("written");
    assert_eq!(
        rt_phys::wet::WetSpec::parse(&bytes),
        Ok(rt_phys::example::wet_spec())
    );
    // The page's fixture is this file.
    let fixture = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../../tests/fixtures/s3b-wet.wet1");
    assert_eq!(
        std::fs::read(fixture).expect("tests/fixtures/s3b-wet.wet1"),
        bytes
    );
}

#[test]
fn write_k3_examples_produce_readable_rsb_files() {
    for (view, flag, name) in [
        (K3View::Plan, "--write-k3-plan-example", "k3-plan.rsb"),
        (
            K3View::Panorama,
            "--write-k3-panorama-example",
            "k3-panorama.rsb",
        ),
        (
            K3View::Fisheye,
            "--write-k3-fisheye-example",
            "k3-fisheye.rsb",
        ),
    ] {
        let path = scratch(name);
        let args = [flag.to_string(), path.to_str().unwrap().to_string()];
        let command = parse_args(&args).expect("valid arguments");
        assert_eq!(
            command,
            Command::WriteK3Example {
                view,
                path: path.clone()
            }
        );
        run(command).expect("write succeeds");
        let bytes = std::fs::read(&path).expect("RSB written");
        assert_eq!(Scene::from_rsb(&bytes), Ok(view.scene()));
        let extra = [
            flag.to_string(),
            name.to_string(),
            "--samples".into(),
            "2".into(),
        ];
        assert!(parse_args(&extra).is_err(), "{flag} takes no other option");
    }
}

#[test]
fn progressive_passes_give_the_film_of_one_tile_at_a_time() {
    // 7 samples are rendered in passes of 1, 2 and 4 sample indices over every tile; rendering
    // each tile's seven samples in one go (as E1 and E2 did) gives the same bits.
    let mut scene = rt_core::example::scene();
    scene.render.width = 40;
    scene.render.height = 36;
    let progressive = rt_cli::render(&scene, 7, 3);
    let mut reference = rt_core::image::Film::new(40, 36);
    for tile in rt_core::render::tile_grid(40, 36, rt_cli::TILE_SIZE) {
        for sample in 0..7 {
            rt_core::render::render_tile(&scene, tile, sample, &mut reference);
        }
    }
    assert_eq!(progressive.film, reference);
    assert!(progressive.film.alpha.iter().all(|&a| a == 7.0));
}

#[test]
fn the_time_budget_stops_between_passes() {
    let mut scene = rt_core::example::scene();
    scene.render.width = 32;
    scene.render.height = 32;
    // A budget already spent after the first pass: exactly one sample everywhere.
    let out = rt_cli::render_progressive(&scene, 64, 2, Some(std::time::Duration::from_nanos(1)));
    assert_eq!(out.samples, 1);
    assert!(out.film.weight.iter().all(|&w| w == 1.0));
    // And through the CLI, from the scene's own RNDR.max_seconds.
    let path = scratch("scene-with-budget.rsb");
    scene.render.max_seconds = 1.0e-6;
    std::fs::write(&path, scene.to_rsb()).unwrap();
    let png = scratch("budget.png");
    let args: Vec<String> = [path.to_str().unwrap(), "-o", png.to_str().unwrap()]
        .iter()
        .map(|s| s.to_string())
        .collect();
    run(parse_args(&args).expect("valid")).expect("render succeeds");
    assert!(std::fs::read(&png).is_ok());
}

#[test]
fn the_sheet_writes_every_image_with_its_statistics() {
    let dir = scratch("sheet");
    let _ = std::fs::remove_dir_all(&dir);
    let entries = rt_cli::sheet::run(&dir, (40, 30), 2, 2).expect("sheet renders");
    // The six recipes, then the E5 scenes at a multiple of the samples, then the E5b-1 pairs
    // (caustics at a multiple, the denoiser's at 4 samples).
    let e5 = rt_cli::scenes::e5_scenes((40, 30));
    let e5b = rt_cli::scenes::e5b_scenes((40, 30));
    assert_eq!(entries.len(), 6 + e5.len() + e5b.len());
    let factors = std::iter::repeat_n(1, 6)
        .chain(e5.iter().map(|s| s.sample_factor))
        .chain(
            e5b.iter()
                .map(|s| if s.low_samples { 2 } else { s.sample_factor }),
        );
    for (e, factor) in entries.iter().zip(factors) {
        let png = std::fs::read(dir.join(&e.file)).expect("PNG written");
        assert_eq!(&png[..8], &rt_core::png::SIGNATURE);
        assert!(
            e.stats.mean_luminance > 0.02 && e.stats.mean_luminance < 0.98,
            "{e:?}"
        );
        assert_eq!(e.samples, 2 * factor, "{}", e.key);
    }
    let html = std::fs::read_to_string(dir.join("index.html")).expect("index.html");
    let json = std::fs::read_to_string(dir.join("stats.json")).expect("stats.json");
    assert!(html.contains("key-only.png") && html.contains("sun.png"));
    assert!(html.contains("e5-glass-bottle.png") && html.contains("e5-sky-dawn.png"));
    assert!(
        html.contains("e5b-sphere-caustics-on.png") && html.contains("e5b-key-4spp-denoised.png")
    );
    assert!(json.contains("\"recipe\": \"backlit-panel\""));
}

#[test]
fn errors_name_the_file_and_the_problem() {
    let missing = scratch("does-not-exist.rsb");
    let out = scratch("never.png");
    let command = Command::Render {
        input: rt_cli::cli::Input::File(missing.clone()),
        output: out,
        options: Options::default(),
    };
    let error = run(command).expect_err("missing file");
    assert!(error.contains("does-not-exist.rsb"), "{error}");

    let garbage = scratch("garbage.rsb");
    std::fs::write(&garbage, b"definitely not a scene").unwrap();
    let command = Command::Render {
        input: rt_cli::cli::Input::File(garbage),
        output: scratch("never.png"),
        options: Options::default(),
    };
    let error = run(command).expect_err("bad magic");
    assert!(error.contains("RSB1"), "{error}");
}

#[test]
fn caustics_are_the_same_bits_with_1_4_or_16_threads() {
    // E5b-1: every sample's photon map is traced in photon ranges on all the threads and put back
    // together in order; the image does not depend on how many there are.
    let scene = rt_cli::scenes::caustic_sphere((48, 36), 3000);
    let one = rt_cli::render(&scene, 3, 1);
    for threads in [4, 16] {
        let many = rt_cli::render(&scene, 3, threads);
        assert_eq!(one.film, many.film, "{threads} threads");
        assert_eq!(one.rays, many.rays);
    }
    // And the photons change the image (the focus) against the path tracer alone.
    let without = rt_cli::render(&rt_cli::scenes::caustic_sphere((48, 36), 0), 3, 4);
    assert_ne!(one.film.rgb, without.film.rgb);
    assert!(one.rays > without.rays, "the photons' rays count");
}

#[test]
fn the_bevel_is_the_same_bits_with_1_4_or_16_threads() {
    // E6: the edge bevel is computed per shading point from data built once per mesh (the sharp
    // edges, extracted when the scene is prepared, before any thread starts); the image of the
    // E6 example is rt-core's pinned one (PINNED_E6_BEVEL_4SPP) on any number of threads.
    let scene = rt_core::example::e6_scene();
    for threads in [1, 4, 16] {
        let out = rt_cli::render(&scene, 4, threads);
        let hash = out
            .film
            .resolve()
            .iter()
            .flat_map(|v| v.to_le_bytes())
            .fold(0x811c_9dc5u32, |h, b| {
                (h ^ u32::from(b)).wrapping_mul(0x0100_0193)
            });
        assert_eq!(hash, 0xeaca_ae75, "{threads} threads");
    }
}

#[test]
fn the_patterns_are_the_same_bits_with_1_4_or_16_threads() {
    // E6: the procedural wood is a function of the point; the E6 pattern example is rt-core's
    // pinned image (PINNED_E6_PATTERNS_4SPP) on any number of threads.
    let scene = rt_core::example::e6_patterns_scene();
    for threads in [1, 4, 16] {
        let out = rt_cli::render(&scene, 4, threads);
        let hash = out
            .film
            .resolve()
            .iter()
            .flat_map(|v| v.to_le_bytes())
            .fold(0x811c_9dc5u32, |h, b| {
                (h ^ u32::from(b)).wrapping_mul(0x0100_0193)
            });
        assert_eq!(hash, 0x5ed1_bf32, "{threads} threads");
    }
}

#[test]
fn the_cloth_is_the_same_bits_with_1_4_or_16_threads() {
    // E6: the procedural cloth is a function of the point; the E6 cloth example is rt-core's
    // pinned image (PINNED_E6_CLOTH_4SPP) on any number of threads.
    let scene = rt_core::example::e6_cloth_scene();
    for threads in [1, 4, 16] {
        let out = rt_cli::render(&scene, 4, threads);
        let hash = out
            .film
            .resolve()
            .iter()
            .flat_map(|v| v.to_le_bytes())
            .fold(0x811c_9dc5u32, |h, b| {
                (h ^ u32::from(b)).wrapping_mul(0x0100_0193)
            });
        assert_eq!(hash, 0x53e6_a855, "{threads} threads");
    }
}

#[test]
fn the_thin_film_scene_is_the_same_bits_with_1_4_or_16_threads() {
    // M7: the film is a function of the point and the two directions; the M7 example is rt-core's
    // pinned image (PINNED_M7_FILMS_4SPP) on any number of threads.
    let scene = rt_core::example::m7_film_scene();
    for threads in [1, 4, 16] {
        let out = rt_cli::render(&scene, 4, threads);
        let hash = out
            .film
            .resolve()
            .iter()
            .flat_map(|v| v.to_le_bytes())
            .fold(0x811c_9dc5u32, |h, b| {
                (h ^ u32::from(b)).wrapping_mul(0x0100_0193)
            });
        assert_eq!(hash, 0x507b_117e, "{threads} threads");
    }
}

#[test]
fn the_l11_light_scene_is_the_same_bits_with_1_4_or_16_threads() {
    // L11: the profile and the gobo are functions of the point and the direction; the L11 example
    // is rt-core's pinned image (PINNED_L11_LIGHTS_4SPP) on any number of threads.
    let scene = rt_core::example::l11_scene();
    for threads in [1, 4, 16] {
        let out = rt_cli::render(&scene, 4, threads);
        let hash = out
            .film
            .resolve()
            .iter()
            .flat_map(|v| v.to_le_bytes())
            .fold(0x811c_9dc5u32, |h, b| {
                (h ^ u32::from(b)).wrapping_mul(0x0100_0193)
            });
        assert_eq!(hash, 0xbab5_2335, "{threads} threads");
    }
}

#[test]
fn the_pins_scene_is_the_same_bits_with_1_4_or_16_threads() {
    // W1: the pins are a function of the direction and the sampling of the sample's own numbers;
    // the W1 example is rt-core's pinned image (PINNED_W1_PINS_4SPP) on any number of threads.
    let scene = rt_core::example::w1_pins_scene();
    for threads in [1, 4, 16] {
        let out = rt_cli::render(&scene, 4, threads);
        let hash = out
            .film
            .resolve()
            .iter()
            .flat_map(|v| v.to_le_bytes())
            .fold(0x811c_9dc5u32, |h, b| {
                (h ^ u32::from(b)).wrapping_mul(0x0100_0193)
            });
        assert_eq!(hash, 0x0e3a_9273, "{threads} threads");
    }
}

#[test]
fn the_woven_material_is_the_same_bits_with_1_4_or_16_threads() {
    // M5a: the fabric is a function of the point and its sheen of the two directions; the M5a
    // example is rt-core's pinned image (PINNED_M5A_WOVEN_4SPP) on any number of threads.
    let scene = rt_core::example::m5a_woven_scene();
    for threads in [1, 4, 16] {
        let out = rt_cli::render(&scene, 4, threads);
        let hash = out
            .film
            .resolve()
            .iter()
            .flat_map(|v| v.to_le_bytes())
            .fold(0x811c_9dc5u32, |h, b| {
                (h ^ u32::from(b)).wrapping_mul(0x0100_0193)
            });
        assert_eq!(hash, 0x91e7_0d91, "{threads} threads");
    }
}

#[test]
fn the_textures_are_the_same_bits_with_1_4_or_16_threads() {
    // M2b: the mipmaps are computed when the scene is read, before any thread starts, and every
    // read is a function of the hit and the ray's footprint; the M2b example is rt-core's
    // pinned image (PINNED_M2B_TEXTURES_4SPP) on any number of threads.
    let scene = rt_core::example::m2b_scene();
    for threads in [1, 4, 16] {
        let out = rt_cli::render(&scene, 4, threads);
        let hash = out
            .film
            .resolve()
            .iter()
            .flat_map(|v| v.to_le_bytes())
            .fold(0x811c_9dc5u32, |h, b| {
                (h ^ u32::from(b)).wrapping_mul(0x0100_0193)
            });
        assert_eq!(hash, 0x5d94_b21c, "{threads} threads");
    }
}

#[test]
fn the_programs_are_the_same_bits_with_1_4_or_16_threads() {
    // M3b: a material program runs at each hit on registers of its own (on the stack of the
    // thread that shades the hit), from the hit and the ray alone; the M3b example is rt-core's
    // pinned image (PINNED_M3B_PROGRAMS_4SPP) on any number of threads.
    let scene = rt_core::example::m3b_scene();
    for threads in [1, 4, 16] {
        let out = rt_cli::render(&scene, 4, threads);
        let hash = out
            .film
            .resolve()
            .iter()
            .flat_map(|v| v.to_le_bytes())
            .fold(0x811c_9dc5u32, |h, b| {
                (h ^ u32::from(b)).wrapping_mul(0x0100_0193)
            });
        assert_eq!(hash, 0x90b4_2b6b, "{threads} threads");
    }
}

#[test]
fn the_pattern_nodes_are_the_same_bits_with_1_4_or_16_threads() {
    // M3c: the pattern nodes sample E6's wood and cloth at each hit, placed per part when the
    // scene is prepared; the M3c scenes are rt-core's pinned images (PINNED_M3C_WOOD_4SPP, the E6
    // pattern scene's, and PINNED_M3C_CLOTH_4SPP) on any number of threads. E7b: and so is what a
    // program sees around a point (PINNED_E7B_AROUND_4SPP), whose rays take no random number.
    for (scene, pinned) in [
        (rt_core::example::m3c_wood_scene(), 0x5ed1_bf32u32),
        (rt_core::example::m3c_cloth_scene(), 0x1cb5_860d),
        (rt_core::example::e7b_scene(), 0xdc59_fe7d),
    ] {
        for threads in [1, 4, 16] {
            let out = rt_cli::render(&scene, 4, threads);
            let hash = out
                .film
                .resolve()
                .iter()
                .flat_map(|v| v.to_le_bytes())
                .fold(0x811c_9dc5u32, |h, b| {
                    (h ^ u32::from(b)).wrapping_mul(0x0100_0193)
                });
            assert_eq!(hash, pinned, "{threads} threads");
        }
    }
}

#[test]
fn a_section_is_the_same_bits_with_1_4_or_16_threads() {
    // Q1: the plane clips every ray to the same interval and the cap is decided by the model alone,
    // so the E5 scene cut in two with a cap (its floor left whole: studio) is rt-core's pinned image (PINNED_Q1_SECTION_4SPP)
    // on any number of threads, read back from its own RSB.
    let scene = Scene::from_rsb(&rt_core::example::q1_scene().to_rsb()).expect("reads");
    assert!(scene.section.is_some());
    for threads in [1, 4, 16] {
        let out = rt_cli::render(&scene, 4, threads);
        assert_eq!(
            fnv1a_f32(&out.film.resolve()),
            0x7a41_82ea,
            "{threads} threads"
        );
    }
}

#[test]
fn media_are_the_same_bits_with_1_4_or_16_threads() {
    // E9b: a walk takes its random numbers from hashed dimensions of its pixel's sample, never
    // from a thread, and so does the wavelength a path chooses at a dispersive glass (E9c), so
    // the E9 scene (a medium in the E5 sphere, a crystal sphere beside it) does not depend on
    // how many threads render it, and gives rt-core's pinned image (`PINNED_E9_MEDIA_4SPP`).
    let scene = rt_core::example::e9_scene();
    let one = rt_cli::render(&scene, 4, 1);
    for threads in [4, 16] {
        let many = rt_cli::render(&scene, 4, threads);
        assert_eq!(one.film, many.film, "{threads} threads");
        assert_eq!(one.rays, many.rays);
    }
    let hash = one
        .film
        .resolve()
        .iter()
        .flat_map(|v| v.to_le_bytes())
        .fold(0x811c_9dc5u32, |h, b| {
            (h ^ u32::from(b)).wrapping_mul(0x0100_0193)
        });
    assert_eq!(hash, 0x5b5e_a281);
}

#[test]
fn a_lens_renders_the_same_bits_with_1_4_or_16_threads() {
    // O1: the pupil, the cat's eye and the chromatic band of every sample come from the pixel's
    // own sampler; the image does not depend on how many threads render it.
    let mut scene = rt_core::example::o1_scene();
    scene.render.width = 64;
    scene.render.height = 48;
    let one = rt_cli::render(&scene, 3, 1);
    for threads in [4, 16] {
        let many = rt_cli::render(&scene, 3, threads);
        assert_eq!(one.film, many.film, "{threads} threads");
        assert_eq!(one.rays, many.rays);
    }
    // And the lens changes the image against the plain thin lens.
    scene.camera.lens = None;
    assert_ne!(rt_cli::render(&scene, 3, 4).film.rgb, one.film.rgb);
}

#[test]
fn effect_filters_render_the_same_bits_with_1_4_or_16_threads() {
    // O3a: whether a filter scatters a sample, and where to, comes from the pixel's own sampler.
    let mut scene = rt_core::example::o3a_scene();
    scene.render.width = 64;
    scene.render.height = 48;
    let one = rt_cli::render(&scene, 3, 1);
    for threads in [4, 16] {
        let many = rt_cli::render(&scene, 3, threads);
        assert_eq!(one.film, many.film, "{threads} threads");
        assert_eq!(one.rays, many.rays);
    }
}

#[test]
fn the_traced_lens_renders_the_same_bits_with_1_4_or_16_threads() {
    // O2: the band, the point of the rear plane and every surface's numbers come from the pixel's
    // own sampler; the pupil bounds are computed once, when the scene is read.
    let mut scene = rt_core::example::o2_scene();
    scene.render.width = 64;
    scene.render.height = 48;
    let one = rt_cli::render(&scene, 3, 1);
    for threads in [4, 16] {
        let many = rt_cli::render(&scene, 3, threads);
        assert_eq!(one.film, many.film, "{threads} threads");
        assert_eq!(one.rays, many.rays);
    }
}

#[test]
fn the_tilted_traced_lens_renders_the_same_bits_with_1_4_or_16_threads() {
    // O4: the tilt's grid of bounds and its refocus are settled when the scene is read; every
    // sample's numbers come from the pixel's own sampler.
    let mut scene = rt_core::example::o4_scene();
    scene.render.width = 64;
    scene.render.height = 48;
    let one = rt_cli::render(&scene, 3, 1);
    for threads in [4, 16] {
        let many = rt_cli::render(&scene, 3, threads);
        assert_eq!(one.film, many.film, "{threads} threads");
        assert_eq!(one.rays, many.rays);
    }
}

/// Relative mean squared error of `image` against `reference` (linear RGB, values clamped at 8 so
/// a firefly of the reference cannot dominate).
fn rel_mse(image: &[f32], reference: &[f32]) -> f64 {
    image
        .iter()
        .zip(reference)
        .map(|(&x, &r)| {
            let (x, r) = (f64::from(x.min(8.0)), f64::from(r.min(8.0)));
            (x - r) * (x - r) / (r * r + 1.0e-2)
        })
        .sum::<f64>()
        / image.len() as f64
}

#[test]
fn denoise_lowers_the_error_against_a_long_reference_on_sheet_scenes() {
    // The E5b-1 criterion: at the same samples, the denoised image is closer to a long render
    // than the noisy one, on scenes of the sheet (a light recipe on the part, and the backlit
    // glass bottle with its gold cap).
    let size = (48, 36);
    let recipe = rt_cli::sheet::recipes()
        .into_iter()
        .find(|r| r.key == "key-only")
        .expect("recipe");
    let scenes = [
        ("key-only", rt_cli::sheet::scene_for(&recipe, size)),
        ("glass bottle", rt_cli::scenes::glass_bottle(size)),
    ];
    for (name, mut scene) in scenes {
        let reference = rt_cli::render(&scene, 384, 4).film.resolve();
        scene.render.denoise = rt_core::scene::DENOISE_IMAGE;
        for spp in [4u32, 16] {
            let out = rt_cli::render(&scene, spp, 4);
            let clean = out.denoised(4).expect("guide passes");
            let (noisy, denoised) = (
                rel_mse(&out.film.resolve(), &reference),
                rel_mse(&clean.resolve(), &reference),
            );
            eprintln!("{name} at {spp} spp: rMSE {noisy:.5} -> {denoised:.5}");
            // (At this small size edges are a good part of the image, and the reference has
            // its own noise: the gain is smaller than at the sheet's size.)
            let bound = if spp == 4 { 0.5 } else { 0.8 };
            assert!(
                denoised < bound * noisy,
                "{name} at {spp} spp: {noisy} -> {denoised}"
            );
            // The denoiser does not depend on the thread count either.
            assert_eq!(out.denoised(1).expect("guides"), clean);
        }
    }
}

#[test]
fn the_guides_through_glass_change_the_denoise_and_nothing_else() {
    // E15: with `RNDR.denoise` bit 2 the denoiser is guided through the glass: the image without
    // denoise, the passes of the contract (what the AI receives) and the thread-independence of the
    // denoise are what they were; only the denoised image moves.
    use rt_core::passes::{Plane, PASS_X2};
    use rt_core::scene::DENOISE_GLASS_GUIDES;
    let mut scene = rt_cli::scenes::glass_bottle((48, 36));
    scene.render.passes = PASS_X2;
    scene.render.denoise = rt_core::scene::DENOISE_IMAGE;
    let first_hit = rt_cli::render(&scene, 8, 4);
    scene.render.denoise |= DENOISE_GLASS_GUIDES;
    let through = rt_cli::render(&scene, 8, 4);
    assert_eq!(first_hit.film.resolve(), through.film.resolve());
    let (a, b) = (
        first_hit.passes.as_ref().expect("passes"),
        through.passes.as_ref().expect("passes"),
    );
    assert!(a.guide_albedo.is_empty() && !b.guide_albedo.is_empty());
    let planes =
        |p: &rt_core::passes::Passes| p.planes().iter().map(Plane::fnv1a).collect::<Vec<_>>();
    assert_eq!(planes(a), planes(b), "the passes of X2 are the first hit's");
    assert_ne!(
        first_hit.denoised(4).expect("guides"),
        through.denoised(4).expect("guides")
    );
    assert_eq!(
        through.denoised(1).expect("guides"),
        through.denoised(4).expect("guides")
    );
    // A scene that denoises without the bit is the one of before, bit for bit.
    let mut plain = rt_cli::scenes::glass_bottle((48, 36));
    plain.render.denoise = rt_core::scene::DENOISE_IMAGE;
    let plain = rt_cli::render(&plain, 8, 4);
    assert_eq!(
        plain.denoised(4).expect("guides"),
        first_hit.denoised(4).expect("guides")
    );
}

/// FNV-1a over the little-endian bytes of every float (rt-core's test hash).
fn fnv1a_f32(values: &[f32]) -> u32 {
    values
        .iter()
        .flat_map(|v| v.to_le_bytes())
        .fold(0x811c_9dc5u32, |h, b| {
            (h ^ u32::from(b)).wrapping_mul(0x0100_0193)
        })
}

#[test]
fn an_adaptive_render_is_the_pinned_image_with_1_4_or_16_threads() {
    // E10: the decisions read the whole image between rounds and the blocks of a round are
    // claimed one by one, so rt's adaptive image is rt-core's pinned one (PINNED_E10_ADAPTIVE)
    // whatever the threads; the counts too. Without the flag the scene is the plain one.
    let scene = rt_core::example::e10_scene();
    for threads in [1usize, 4, 16] {
        let out = rt_cli::render(&scene, scene.render.max_samples, threads);
        let run = out.adaptive.expect("adaptive");
        assert_eq!((run.min, run.max), (16, 48), "{threads} threads");
        assert!(run.converged);
        assert_eq!(out.samples, 48);
        assert_eq!(
            fnv1a_f32(&out.film.resolve()),
            0x264b_4106,
            "{threads} threads"
        );
    }
    let mut plain = scene.clone();
    plain.render.adaptive = 0;
    let out = rt_cli::render(&plain, 4, 4);
    assert!(out.adaptive.is_none());
    assert!(out.film.weight.iter().all(|&w| w == 4.0));
}

#[test]
fn the_reflection_of_an_adaptive_render_holds_every_sample_of_every_block() {
    // K8: a scene of metal alone over a black backdrop: what the image shows is its reflection, so
    // the pass is the image at every pixel only if it got the samples of the later rounds' blocks
    // too. The image is the one without the pass, bit for bit.
    let mut scene = rt_core::example::e10_scene();
    for m in &mut scene.materials {
        *m = rt_core::scene::Material {
            base_color: m.base_color,
            metallic: 1.0,
            roughness: 0.3,
            ..rt_core::scene::Material::default()
        };
    }
    for l in &mut scene.lights {
        l.flags &= !rt_core::scene::LIGHT_FLAG_CAMERA;
    }
    scene.environment.background_mode = rt_core::scene::BACKGROUND_COLOR;
    scene.environment.background_color = rt_core::color::Rgb::BLACK;
    scene.render.caustic_photons = 0;
    (scene.render.width, scene.render.height) = (96, 72);
    let plain = rt_cli::render(&scene, 48, 4);
    scene.render.passes = rt_core::passes::PASS_REFLECTION;
    for threads in [1usize, 4] {
        let out = rt_cli::render(&scene, 48, threads);
        let run = out.adaptive.expect("adaptive");
        assert!(run.max > run.min, "{run:?}");
        assert!(out.film == plain.film, "the image does not change");
        let image = out.film.resolve();
        let reflection = out.passes.expect("passes").reflection;
        let mut lit = 0;
        for (i, (r, c)) in reflection.iter().zip(&image).enumerate() {
            assert!((r - c).abs() <= 1.0e-5 * c.max(1.0), "{i}: {r} and {c}");
            lit += usize::from(*c > 0.0);
        }
        assert!(lit > 1000, "{lit}");
    }
}

#[test]
fn an_adaptive_render_by_time_stops_between_passes() {
    let mut scene = rt_core::example::scene();
    scene.render.width = 64;
    scene.render.height = 48;
    scene.render.adaptive = rt_core::adaptive::ADAPTIVE_ON;
    let out = rt_cli::render_progressive(
        &scene,
        1 << 24,
        2,
        Some(std::time::Duration::from_millis(300)),
    );
    let run = out.adaptive.expect("adaptive");
    assert!(!run.converged);
    assert!(run.max >= run.min && run.min >= 1);
    assert!(out.elapsed.as_secs_f64() < 10.0);
}

#[test]
fn the_cli_writes_the_denoised_image_and_the_noisy_one_beside_it() {
    let png = scratch("denoised.png");
    let noisy = scratch("denoised-noisy.png");
    let _ = std::fs::remove_file(&noisy);
    let args: Vec<String> = [
        "--example",
        "-o",
        png.to_str().unwrap(),
        "--samples",
        "2",
        "--size",
        "64x48",
        "--denoise",
        "--keep-noisy",
        "--caustics",
        "0",
    ]
    .iter()
    .map(|s| s.to_string())
    .collect();
    let command = parse_args(&args).expect("valid");
    match &command {
        Command::Render { options, .. } => {
            assert!(options.denoise && options.keep_noisy);
            assert_eq!(options.caustics, Some(0));
        }
        other => panic!("{other:?}"),
    }
    run(command).expect("render succeeds");
    let (a, b) = (std::fs::read(&png).unwrap(), std::fs::read(&noisy).unwrap());
    assert_eq!(&a[..8], &rt_core::png::SIGNATURE);
    assert_ne!(a, b, "the denoised image is not the noisy one");
    assert_eq!(
        rt_cli::cli::noisy_path(std::path::Path::new("out/x.png")),
        PathBuf::from("out/x-noisy.png")
    );
    assert!(parse_args(&[
        "--example".into(),
        "-o".into(),
        "x.png".into(),
        "--caustics".into(),
        "-3".into()
    ])
    .is_err());
}

#[test]
fn write_s3c_parts_spec_writes_the_parity_parts_spec() {
    let path = scratch("s3c-parts.wpt1");
    let args = [
        "--write-s3c-parts-spec".to_string(),
        path.to_str().unwrap().to_string(),
    ];
    let command = parse_args(&args).expect("valid arguments");
    assert_eq!(command, Command::WritePartsSpec { path: path.clone() });
    run(command).expect("write succeeds");
    let bytes = std::fs::read(&path).expect("written");
    assert_eq!(
        rt_phys::wet_parts::PartsSpec::parse(&bytes),
        Ok(rt_phys::example::parts_spec())
    );
    // The page's fixture is this file.
    let fixture = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../../tests/fixtures/s3c-parts.wpt1");
    assert_eq!(
        std::fs::read(fixture).expect("tests/fixtures/s3c-parts.wpt1"),
        bytes
    );
    let extra = [
        "--write-s3c-parts-spec".to_string(),
        "x.wpt1".to_string(),
        "--samples".into(),
        "2".into(),
    ];
    assert!(parse_args(&extra).is_err());
}
