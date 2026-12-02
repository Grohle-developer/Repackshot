//! The acceptance tests of S7b (ROADMAP), a source of liquid: the volume that comes out is the
//! flow times the time it ran; the jet leaves its mouth as wide as the flow over the speed says,
//! at that speed, its rim tilted by the cone; a faster jet lands as much farther as its speed;
//! the tap fills its glass and nothing goes through it; the same scene gives the same particles
//! whatever the chunks or the threads, with the hashes pinned for the WebAssembly check; and a
//! scene without a source is written and simulated as it was before sources.

use rt_core::math::Vec3;
use rt_phys::liquid::example::{
    jet_spec, pour_spec, tap, tap_spec, TAP_FLOW, TAP_HEIGHT, TAP_SECONDS, TAP_SPACING, TAP_SPEED,
    TAP_STEPS,
};
use rt_phys::liquid::{
    frame_len, read_frame, Emitter, LiquidSpec, LiquidWorld, Runner, GRAVITY, MAX_PARTICLES,
    MAX_SPEED, MAX_SUBSTEPS, MIN_EXIT_SPEED, MIN_GAP, SMOOTHING, SUBSTEPS, VERSION,
    VERSION_SOURCES,
};
use rt_phys::world::STEP;

/// Each chunk of a pass on a thread of its own.
struct Threads;

impl Runner for Threads {
    fn run(&self, jobs: usize, job: &(dyn Fn(usize) -> Vec<f32> + Sync)) -> Vec<Vec<f32>> {
        #[cfg(not(target_family = "wasm"))]
        {
            std::thread::scope(|scope| {
                let handles: Vec<_> = (0..jobs).map(|k| scope.spawn(move || job(k))).collect();
                handles.into_iter().map(|h| h.join().unwrap()).collect()
            })
        }
        #[cfg(target_family = "wasm")]
        {
            (0..jobs).map(job).collect()
        }
    }
}

/// The volume the particles of liquid `i` stand for, mm³ (a cube of the spacing each).
fn volume(w: &LiquidWorld, i: usize) -> f32 {
    let s = w.spacing(i);
    w.particles(i).len() as f32 * s * s * s
}

#[test]
fn the_volume_that_comes_out_is_the_flow_times_the_time() {
    // While the source runs, and after it closes: within one layer of the volume the flow says,
    // for spacings that round the cross-section of the jet up, down and to a single particle.
    for spacing in [2.0f32, 3.0, 3.7, 8.0] {
        let mut spec = tap_spec();
        spec.statics.clear();
        spec.emitters[0].spacing = spacing;
        let e = spec.emitters[0];
        let layer = e.per_layer() as f32 * spacing * spacing * spacing;
        let mut w = LiquidWorld::new(&spec);
        assert_eq!(w.particle_count(), 0, "nothing before it opens");
        for (steps, open) in [(60u32, 0.25f32), (TAP_STEPS, 0.5), (TAP_STEPS + 60, 0.5)] {
            w.step(steps - w.steps() as u32);
            let want = TAP_FLOW * open;
            let got = volume(&w, 0);
            assert!(
                (got - want).abs() <= layer * 1.001,
                "spacing {spacing}: {got} mm³ after {steps} steps, the flow says {want} (a layer is {layer})"
            );
        }
    }
    // A source that opens later and closes: nothing before, nothing after.
    let mut spec = tap_spec();
    spec.statics.clear();
    spec.emitters[0].start = 0.1;
    spec.emitters[0].stop = 0.2;
    let mut w = LiquidWorld::new(&spec);
    w.step(24);
    assert_eq!(w.particle_count(), 0);
    w.step(48);
    let closed = w.particle_count();
    assert!(closed > 0);
    let want = TAP_FLOW * 0.1;
    assert!((volume(&w, 0) - want).abs() <= spec.emitters[0].per_layer() as f32 * 27.0 * 1.001);
    w.step(48);
    assert_eq!(w.particle_count(), closed);
}

#[test]
fn the_jet_is_as_wide_as_the_flow_over_the_speed_and_leaves_at_that_speed() {
    let e = tap(Vec3::new(0.0, 0.0, TAP_HEIGHT), Vec3::new(0.0, 0.0, -1.0));
    // 25,000 mm³/s at 800 mm/s is 31.25 mm²: a radius of 3.154 mm.
    assert!(
        (e.jet_radius() - 3.1539).abs() < 1.0e-3,
        "{}",
        e.jet_radius()
    );
    assert_eq!(e.per_layer(), 3);
    let mut spec = tap_spec();
    spec.statics.clear();
    let mut w = LiquidWorld::new(&spec);
    // One step: the first layers, just out of the mouth.
    w.step(1);
    assert!(w.particle_count() >= 3);
    for (p, v) in w.particles(0).iter().zip(w.velocities(0)) {
        let off = (p.x * p.x + p.y * p.y).sqrt();
        assert!(
            off <= e.jet_radius() + 0.5 * TAP_SPACING,
            "{off} mm off the axis"
        );
        assert!(p.z <= TAP_HEIGHT && p.z > TAP_HEIGHT - 2.0 * TAP_SPEED * STEP - 1.0);
        // Straight down at the exit speed (gravity has had a step at most; the particles of a
        // layer settle against each other, a few mm/s across).
        assert!(
            v.x.abs() < 0.02 * TAP_SPEED && v.y.abs() < 0.02 * TAP_SPEED,
            "{v:?}"
        );
        assert!(
            (-v.z - TAP_SPEED).abs() <= GRAVITY * STEP + 1.0,
            "leaving at {} mm/s",
            -v.z
        );
    }
    // A cone of 40°: the rim leaves tilted out by 20°, the middle straight.
    let mut cone = spec.clone();
    cone.emitters[0].spread = 40.0f32.to_radians();
    cone.emitters[0].flow = 4.0 * TAP_FLOW;
    let mut w = LiquidWorld::new(&cone);
    w.step(1);
    let mut widest = 0.0f32;
    for v in w.velocities(0) {
        let tilt = (v.x * v.x + v.y * v.y).sqrt().atan2(-v.z).to_degrees();
        assert!(tilt <= 20.5, "tilted {tilt}°");
        widest = widest.max(tilt);
    }
    assert!(widest > 15.0, "the rim tilts {widest}°");
    // A direction that is not a direction is straight down; no pressure still comes out.
    let mut odd = spec.clone();
    odd.emitters[0].direction = Vec3::ZERO;
    odd.emitters[0].speed = 0.0;
    assert_eq!(odd.emitters[0].exit_speed(), MIN_EXIT_SPEED);
    let mut w = LiquidWorld::new(&odd);
    w.step(4);
    assert!(w.particle_count() > 0);
    assert!(w.velocities(0).iter().all(|v| v.z < 0.0));
}

/// How far along +X the jet of `speed` lands, mm: where its front is when it reaches the floor.
fn reach(speed: f32) -> f32 {
    let mut w = LiquidWorld::new(&jet_spec(speed));
    let floor = 1.5 * w.spacing(0);
    for _ in 0..120 {
        w.step(1);
        let landed: Vec<f32> = w
            .particles(0)
            .iter()
            .filter(|p| p.z <= floor)
            .map(|p| p.x)
            .collect();
        if !landed.is_empty() {
            return landed.iter().copied().fold(f32::MIN, f32::max);
        }
    }
    panic!("the jet never reached the floor");
}

#[test]
fn a_faster_jet_lands_as_much_farther_as_its_speed() {
    // A horizontal jet 110 mm up falls for √(2 × 110 / 9810) = 0.1498 s: it lands 0.1498 s × its
    // speed away. At 2 m/s the particles go faster than two substeps let them (1.15 m/s for
    // 3 mm): the liquid of a source takes more substeps, or it would land where the slow one does.
    let fall = (2.0 * TAP_HEIGHT / GRAVITY).sqrt();
    let two = MAX_SPEED * SMOOTHING * TAP_SPACING * SUBSTEPS as f32 / STEP;
    assert!(two < 2000.0 && Emitter::speed_limit(TAP_SPACING) > 2000.0);
    assert_eq!(
        Emitter::speed_limit(TAP_SPACING),
        two * MAX_SUBSTEPS as f32 / SUBSTEPS as f32
    );
    for speed in [1000.0f32, 2000.0] {
        let want = speed * fall;
        let got = reach(speed);
        assert!(
            (got - want).abs() <= 0.1 * want,
            "at {speed} mm/s the jet reaches {got} mm, a free flight {want}"
        );
    }
    assert!(reach(2000.0) > 1.7 * reach(1000.0));
}

#[test]
fn the_tap_fills_its_glass_and_nothing_goes_through_it() {
    // Half a second of tap straight into the glass (inner radius 25 mm, 60 mm tall, a bottom of
    // 3 mm), then time to settle: the water is in the glass, none of it through its wall or its
    // bottom, at every tenth step.
    let mut w = LiquidWorld::new(&tap_spec());
    let gap = MIN_GAP * w.spacing(0);
    for _ in 0..30 {
        w.step(10);
        for p in w.particles(0) {
            let r = (p.x * p.x + p.y * p.y).sqrt();
            // Inside the bore of the cup, or above its rim on the way in.
            assert!(
                r < 25.0 || p.z > 60.0,
                "a particle {r} mm from the axis at z = {}",
                p.z
            );
            assert!(p.z >= 3.0 + 0.5 * gap, "a particle at z = {}", p.z);
        }
    }
    let n = w.particle_count();
    let want = (TAP_FLOW * TAP_SECONDS / (TAP_SPACING * TAP_SPACING * TAP_SPACING)) as usize;
    assert!(n.abs_diff(want) <= 3, "{n} particles, the flow says {want}");
    let inside = w
        .particles(0)
        .iter()
        .filter(|p| p.z < 60.0 && p.x * p.x + p.y * p.y < 25.0 * 25.0)
        .count();
    assert!(inside * 100 >= n * 95, "{inside} of {n} in the glass");
    // The frame record grows with the liquid, and reads back.
    let frame = w.frame(0);
    assert_eq!(frame.len(), frame_len(n));
    assert_eq!(read_frame(&frame).unwrap().0.len(), n);
    assert!(!w.surface(0).indices.is_empty());
}

/// The particle hash of the tap after these steps. The WebAssembly check
/// (`tests/s7b-liquid-source.test.ts`, with the scene and these numbers in
/// `tests/fixtures/liquid-source.json`) and these tests run as WebAssembly must get the same.
pub const PINNED_TAP: [(u32, u32); 2] = [(60, 0xf82f_8cdc), (TAP_STEPS, 0xf88f_dd8a)];

fn tap_hashes(workers: usize, threads: bool) -> Vec<(u32, u32)> {
    let mut w = LiquidWorld::new(&tap_spec());
    w.set_workers(workers);
    let mut out = Vec::new();
    let mut at = 0;
    for (steps, _) in PINNED_TAP {
        if threads {
            w.step_with(steps - at, &Threads);
        } else {
            w.step(steps - at);
        }
        at = steps;
        out.push((steps, w.hash()));
    }
    out
}

#[test]
fn the_tap_hashes_are_the_pinned_ones() {
    let got = tap_hashes(1, false);
    assert_eq!(got, PINNED_TAP.to_vec(), "{got:#010x?}");
}

#[test]
fn the_source_does_not_depend_on_the_chunks_or_the_threads() {
    let first = tap_hashes(1, false);
    for workers in [2, 3, 5, 8] {
        assert_eq!(tap_hashes(workers, false), first, "{workers} chunks");
    }
    assert_eq!(tap_hashes(4, true), first, "four threads");
}

#[test]
fn a_scene_with_a_source_reads_back_and_one_without_is_written_as_before() {
    let spec = tap_spec();
    let bytes = spec.to_bytes();
    assert_eq!(&bytes[4..8], &VERSION_SOURCES.to_le_bytes());
    assert_eq!(LiquidSpec::parse(&bytes), Ok(spec.clone()));
    assert!(LiquidSpec::parse(&bytes[..bytes.len() - 4]).is_err());
    // A scene without sources is version 1, and a version 1 scene has no room for them.
    let plain = pour_spec().to_bytes();
    assert_eq!(&plain[4..8], &VERSION.to_le_bytes());
    assert_eq!(LiquidSpec::parse(&plain).unwrap().emitters, Vec::new());
    let mut old = bytes.clone();
    old[4..8].copy_from_slice(&VERSION.to_le_bytes());
    assert!(
        LiquidSpec::parse(&old).is_err(),
        "sources after a version 1 scene"
    );
    // Refused: no spacing, a negative flow, a source that closes before it opens, a broken speed.
    let broken: [fn(&mut Emitter); 4] = [
        |e| e.spacing = 0.0,
        |e| e.flow = -1.0,
        |e| e.stop = e.start - 0.1,
        |e| e.speed = f32::NAN,
    ];
    for bad in broken {
        let mut s = spec.clone();
        bad(&mut s.emitters[0]);
        assert!(LiquidSpec::parse(&s.to_bytes()).is_err());
    }
    // A source beside a filled liquid: two liquids, the source the last.
    let mut both = pour_spec();
    both.emitters = spec.emitters.clone();
    let mut w = LiquidWorld::new(&LiquidSpec::parse(&both.to_bytes()).unwrap());
    assert_eq!((w.liquids(), w.sources()), (2, 1));
    let filled = w.particles(0).len();
    w.step(12);
    assert_eq!(w.particles(0).len(), filled);
    assert!(!w.particles(1).is_empty());
    assert!(w.particle_count() <= MAX_PARTICLES);
}

/// The fixture the WebAssembly check of the interface reads: the bytes of the scene, the pinned
/// hashes, and what the page repeats of the simulator (the jet and the speed limits).
#[cfg(not(target_family = "wasm"))]
#[test]
fn the_fixture_is_the_checked_in_one() {
    let mut w = LiquidWorld::new(&tap_spec());
    w.step(TAP_STEPS);
    let e = tap_spec().emitters[0];
    let limits = [1.0f32, 2.0, 3.0, 5.0, 12.5]
        .iter()
        .map(|s| format!("[{s}, {}]", Emitter::speed_limit(*s)))
        .collect::<Vec<_>>()
        .join(", ");
    let json = format!(
        "{{\n \"steps\": [{}],\n \"hashes\": [{}],\n \"particles\": {},\n \"jetRadius\": {},\n \"perLayer\": {},\n \"speedLimits\": [{}],\n \"scene\": \"{}\"\n}}\n",
        PINNED_TAP.iter().map(|p| p.0.to_string()).collect::<Vec<_>>().join(", "),
        PINNED_TAP.iter().map(|p| format!("\"0x{:08x}\"", p.1)).collect::<Vec<_>>().join(", "),
        w.particle_count(),
        e.jet_radius(),
        e.per_layer(),
        limits,
        base64(&tap_spec().to_bytes()),
    );
    let path = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../../tests/fixtures/liquid-source.json"
    );
    if std::env::var_os("REPACK_WRITE_FIXTURES").is_some() {
        std::fs::write(path, &json).expect("write the fixture");
    }
    let pinned = std::fs::read_to_string(path).unwrap_or_default();
    assert_eq!(
        json, pinned,
        "tests/fixtures/liquid-source.json is stale: REPACK_WRITE_FIXTURES=1 cargo test -p rt-phys --test liquid_source"
    );
}

/// The standard base64 alphabet, with padding.
#[cfg(not(target_family = "wasm"))]
fn base64(bytes: &[u8]) -> String {
    const ALPHABET: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let b = [
            chunk[0],
            *chunk.get(1).unwrap_or(&0),
            *chunk.get(2).unwrap_or(&0),
        ];
        let n = (b[0] as u32) << 16 | (b[1] as u32) << 8 | b[2] as u32;
        out.push(ALPHABET[(n >> 18) as usize & 63] as char);
        out.push(ALPHABET[(n >> 12) as usize & 63] as char);
        out.push(if chunk.len() > 1 {
            ALPHABET[(n >> 6) as usize & 63] as char
        } else {
            '='
        });
        out.push(if chunk.len() > 2 {
            ALPHABET[n as usize & 63] as char
        } else {
            '='
        });
    }
    out
}
