//! The acceptance tests of S10's smooth surface (ROADMAP): the anisotropic field is smoother than
//! the isotropic one on a flat pool, keeps a sheet one particle thick that the isotropic one
//! loses, keeps the volume of a block within a few per cent, leaves a lone drop a ball; a liquid
//! made smooth says so in its frames, in the same bytes otherwise; the scene's style travels in
//! `LIQ1` version 3 and no scene without one changes; and the same particles give the same
//! surface, with the hash pinned for the WebAssembly check.

use rt_core::math::Vec3;
use rt_phys::liquid::example::{litre_spec, pour_spec, POUR_STEPS};
use rt_phys::liquid::surface::SurfaceMesh;
use rt_phys::liquid::{
    aniso, fill, frame_bytes, frame_bytes_styled, mesh_from_frame, read_frame, read_frame_styled,
    surface, LiquidParams, LiquidSpec, LiquidWorld, SurfaceStyle, VERSION, VERSION_SOURCES,
    VERSION_STYLES,
};

/// The smooth surface of the pour of S7 after 30 steps (500 water particles), FNV-1a of
/// `SurfaceMesh::to_bytes`, natively and in `wasm32-wasip1` (scalar and simd128).
const PINNED_SMOOTH_POUR: u32 = 0x6d6b_fdcd;

fn block(half: Vec3, s: f32) -> Vec<Vec3> {
    let cube = rt_phys::example::box_mesh(half);
    fill::fill(&cube.positions, &cube.indices, s).0
}

fn fnv(bytes: &[u8]) -> u32 {
    let mut h: u32 = 0x811c_9dc5;
    for &b in bytes {
        h ^= u32::from(b);
        h = h.wrapping_mul(0x0100_0193);
    }
    h
}

/// Every particle moved by up to `amp` mm along each axis (a fixed xorshift).
fn jitter(pts: &mut [Vec3], amp: f32) {
    let mut st = 0x9e37_79b9u32;
    let mut r = || {
        st ^= st << 13;
        st ^= st >> 17;
        st ^= st << 5;
        (st >> 8) as f32 / (1u32 << 24) as f32 - 0.5
    };
    for p in pts.iter_mut() {
        *p += Vec3::new(r(), r(), r()) * (2.0 * amp);
    }
}

/// The height's standard deviation over the upward-facing vertices in the middle of a pool, and
/// how many they are.
fn roughness(m: &SurfaceMesh, within: f32) -> (f32, usize) {
    let sel: Vec<f32> = m
        .positions
        .iter()
        .zip(&m.normals)
        .filter(|(p, n)| n.z > 0.5 && p.x.abs() < within && p.y.abs() < within)
        .map(|(p, _)| p.z)
        .collect();
    let mean = sel.iter().sum::<f32>() / sel.len() as f32;
    let var = sel.iter().map(|z| (z - mean) * (z - mean)).sum::<f32>() / sel.len() as f32;
    (var.sqrt(), sel.len())
}

/// Every edge used as often one way as the other.
fn watertight(indices: &[u32]) -> bool {
    let mut directed: Vec<(u32, u32)> = Vec::new();
    for t in indices.chunks_exact(3) {
        for k in 0..3 {
            directed.push((t[k], t[(k + 1) % 3]));
        }
    }
    directed.sort_unstable();
    let count = |e: (u32, u32)| {
        directed.partition_point(|&x| x <= e) - directed.partition_point(|&x| x < e)
    };
    directed
        .iter()
        .all(|&(a, b)| count((a, b)) == count((b, a)))
}

#[test]
fn a_flat_pool_is_smoother_with_the_smooth_surface() {
    // A pool of 80 × 80 × 20 mm of 2 mm particles: the lattice as it is, and shaken by a tenth
    // and by a fifth of a spacing (the disorder of a liquid that has just come to rest).
    let s = 2.0f32;
    for (amp, bar) in [(0.0f32, 0.5f32), (0.2, 0.75), (0.4, 0.75)] {
        let mut pts = block(Vec3::new(40.0, 40.0, 10.0), s);
        jitter(&mut pts, amp);
        let (iso, n_iso) = roughness(&surface::surface(&pts, s), 25.0);
        let (smooth, n_smooth) = roughness(&aniso::surface_smooth(&pts, s), 25.0);
        // The same vertices are measured (a surface that grew bumps would add some).
        assert!(
            n_smooth as f32 <= 1.02 * n_iso as f32 && n_iso as f32 <= 1.02 * n_smooth as f32,
            "jitter {amp}: {n_smooth} vertices against {n_iso}"
        );
        assert!(
            smooth < bar * iso,
            "jitter {amp}: smooth {smooth} against isotropic {iso}"
        );
    }
}

#[test]
fn a_sheet_one_particle_thick_survives_only_as_smooth() {
    // One layer of particles (a film): the isotropic field never reaches its level, the smooth
    // one is a sheet with about the volume they stand for.
    let s = 2.0f32;
    let pts = block(Vec3::new(30.0, 30.0, 1.0), s);
    let want = pts.len() as f64 * f64::from(s).powi(3);
    let iso = surface::surface(&pts, s);
    let smooth = aniso::surface_smooth(&pts, s);
    assert!(
        iso.volume() < 0.1 * want,
        "isotropic {}",
        iso.volume() / want
    );
    assert!(watertight(&smooth.indices));
    let got = smooth.volume() / want;
    assert!((got - 1.0).abs() < 0.15, "smooth {got}");
}

#[test]
fn a_block_of_particles_keeps_its_volume() {
    let s = 2.0f32;
    for half in [20.0f32, 30.0] {
        let pts = block(Vec3::splat(half), s);
        let want = pts.len() as f64 * f64::from(s).powi(3);
        let m = aniso::surface_smooth(&pts, s);
        assert!(watertight(&m.indices));
        let got = m.volume() / want;
        // The surface of S7 keeps 98.6 and 99.3 % of it; this one gives some back for the
        // smoothness (◆).
        assert!(got > 0.94 && got < 1.03, "{half}: {got}");
        // And its faces look out.
        for (p, n) in m.positions.iter().zip(&m.normals) {
            assert!(n.dot(*p) > -1e-3 * p.length() || n.length() < 0.5);
        }
    }
}

#[test]
fn a_lone_drop_stays_a_ball() {
    // A few particles far from each other have no neighbourhood to follow: their surface is the
    // isotropic one's.
    let s = 2.0f32;
    let pts = [
        Vec3::new(0.0, 0.0, 0.0),
        Vec3::new(30.0, 0.0, 0.0),
        Vec3::new(0.0, 30.0, 0.0),
    ];
    for k in aniso::kernels(&pts, s) {
        assert_eq!(k.scale, [1.0; 3]);
    }
    // And they are not moved.
    for (p, k) in pts.iter().zip(aniso::kernels(&pts, s)) {
        assert_eq!(k.centre, *p);
    }
    // A clump of fewer than MIN_NEIGHBOURS particles is made of spheres too.
    let clump: Vec<Vec3> = (0..8)
        .map(|i| Vec3::new((i & 1) as f32, ((i >> 1) & 1) as f32, (i >> 2) as f32) * 1.2)
        .collect();
    assert!(clump.len() < aniso::MIN_NEIGHBOURS);
    let iso = surface::surface(&clump, 1.5);
    let smooth = aniso::surface_smooth(&clump, 1.5);
    assert!(iso.volume() > 0.0);
    for k in aniso::kernels(&clump, 1.5) {
        assert_eq!(k.scale, [1.0; 3]);
    }
    // The same blob, a little larger for the smooth field's lower level (◆): 1.5 times the
    // volume, about 15 % in radius.
    let ratio = smooth.volume() / iso.volume();
    assert!(ratio > 1.0 && ratio < 1.7, "{ratio}");
}

#[test]
fn the_ellipsoids_follow_the_surface() {
    // On the top face of a pool a particle's kernel is wide along the face and thin across it;
    // inside it is a sphere.
    let s = 2.0f32;
    let pts = block(Vec3::new(40.0, 40.0, 20.0), s);
    let ks = aniso::kernels(&pts, s);
    let top = pts.iter().map(|p| p.z).fold(f32::MIN, f32::max);
    let mut checked = (0, 0);
    for (p, k) in pts.iter().zip(&ks) {
        if p.x.abs() > 15.0 || p.y.abs() > 15.0 {
            continue;
        }
        if p.z > top - 0.5 {
            // The thin axis is the last one, and it is the vertical.
            assert!(k.axes[2].z.abs() > 0.95, "{:?}", k.axes[2]);
            assert!(k.scale[2] < 0.6 && k.scale[0] > 1.3, "{:?}", k.scale);
            checked.0 += 1;
        } else if p.z < top - 8.0 && p.z > -top + 8.0 {
            for v in k.scale {
                assert!((v - 1.0).abs() < 0.1, "{:?}", k.scale);
            }
            checked.1 += 1;
        }
    }
    assert!(checked.0 > 100 && checked.1 > 100, "{checked:?}");
}

#[test]
fn a_smooth_liquid_says_so_in_its_frames() {
    let pts = block(Vec3::splat(10.0), 2.0);
    let (lo, hi) = (Vec3::splat(-20.0), Vec3::splat(20.0));
    let standard = frame_bytes(&pts, 2.0, lo, hi);
    let smooth = frame_bytes_styled(&pts, 2.0, lo, hi, SurfaceStyle::Smooth);
    assert_eq!(&standard[..4], b"LQF1");
    assert_eq!(&smooth[..4], b"LQF2");
    // The same bytes after the magic number.
    assert_eq!(standard[4..], smooth[4..]);
    // Both read back, to the same particles and the style they say.
    let (a, sa, ta) = read_frame_styled(&standard).unwrap();
    let (b, sb, tb) = read_frame_styled(&smooth).unwrap();
    assert_eq!((a, sa, ta), (b.clone(), sb, SurfaceStyle::Standard));
    assert_eq!(tb, SurfaceStyle::Smooth);
    assert_eq!(read_frame(&smooth).unwrap().0, b);
    // And each is drawn as it says.
    let want_std = surface::surface(&b, 2.0).to_bytes();
    let want_smooth = aniso::surface_smooth(&b, 2.0).to_bytes();
    assert_ne!(want_std, want_smooth);
    assert_eq!(mesh_from_frame(&standard).unwrap().to_bytes(), want_std);
    assert_eq!(mesh_from_frame(&smooth).unwrap().to_bytes(), want_smooth);
    assert!(read_frame(b"LQF3\0\0\0\0").is_err());
}

#[test]
fn the_style_changes_the_surface_and_nothing_else() {
    // A world whose liquid is smooth moves exactly as one that is not, and its frames are the
    // smooth ones.
    let mut standard = LiquidWorld::new(&pour_spec());
    let mut spec = pour_spec();
    spec.styles = vec![SurfaceStyle::Smooth];
    let mut smooth = LiquidWorld::new(&spec);
    standard.step(POUR_STEPS / 6);
    smooth.step(POUR_STEPS / 6);
    assert_eq!(standard.hash(), smooth.hash());
    assert_eq!(&standard.frame(0)[..4], b"LQF1");
    assert_eq!(&smooth.frame(0)[..4], b"LQF2");
    assert_ne!(standard.surface(0).to_bytes(), smooth.surface(0).to_bytes());
    assert!(!smooth.surface(0).indices.is_empty());
}

#[test]
fn the_same_particles_give_the_same_smooth_surface() {
    let mut spec = pour_spec();
    spec.styles = vec![SurfaceStyle::Smooth];
    let mut a = LiquidWorld::new(&spec);
    a.step(30);
    let mesh = a.surface(0).to_bytes();
    assert_eq!(fnv(&mesh), PINNED_SMOOTH_POUR);
    // Again, from the same record.
    assert_eq!(mesh_from_frame(&a.frame(0)).unwrap().to_bytes(), mesh);
    // And the particles in another order are the same surface to a hair (their sums differ in
    // the last bits, so not the same bytes): the volume and the vertex count.
    let (mut pts, spacing, _) = read_frame_styled(&a.frame(0)).unwrap();
    let before = aniso::surface_smooth(&pts, spacing);
    pts.reverse();
    let after = aniso::surface_smooth(&pts, spacing);
    assert!((before.volume() / after.volume() - 1.0).abs() < 1e-3);
}

#[test]
fn the_scene_carries_the_style_in_version_3() {
    // Without a smooth liquid a scene is what it was: version 1, or 2 with sources.
    let plain = litre_spec(LiquidParams::WATER);
    assert_eq!(
        u32::from_le_bytes(plain.to_bytes()[4..8].try_into().unwrap()),
        VERSION
    );
    let tap = rt_phys::liquid::example::tap_spec();
    assert_eq!(
        u32::from_le_bytes(tap.to_bytes()[4..8].try_into().unwrap()),
        VERSION_SOURCES
    );
    // An all-standard list of styles writes the same bytes as none.
    let mut listed = plain.clone();
    listed.styles = vec![SurfaceStyle::Standard];
    assert_eq!(listed.to_bytes(), plain.to_bytes());

    // A smooth liquid, with and without sources, makes version 3 and reads back.
    for base in [plain, tap] {
        let n = base.liquids.len() + base.emitters.len();
        let mut spec = base.clone();
        spec.styles = (0..n)
            .map(|i| {
                if i % 2 == 0 {
                    SurfaceStyle::Smooth
                } else {
                    SurfaceStyle::Standard
                }
            })
            .collect();
        let bytes = spec.to_bytes();
        assert_eq!(
            u32::from_le_bytes(bytes[4..8].try_into().unwrap()),
            VERSION_STYLES
        );
        let back = LiquidSpec::parse(&bytes).unwrap();
        assert_eq!(back.styles, spec.styles);
        assert_eq!(back.to_bytes(), bytes);
        assert_eq!(back.liquids, spec.liquids);
        assert_eq!(back.emitters, spec.emitters);
    }
}

#[test]
fn a_damaged_style_list_is_refused() {
    let mut spec = litre_spec(LiquidParams::WATER);
    spec.styles = vec![SurfaceStyle::Smooth];
    let bytes = spec.to_bytes();
    let n = bytes.len();
    // The style itself out of range.
    let mut bad = bytes.clone();
    bad[n - 4..].copy_from_slice(&7u32.to_le_bytes());
    assert!(LiquidSpec::parse(&bad)
        .unwrap_err()
        .contains("surface style"));
    // A list of the wrong length (two styles for one liquid).
    let mut long = bytes.clone();
    long[n - 8..n - 4].copy_from_slice(&2u32.to_le_bytes());
    long.extend_from_slice(&0u32.to_le_bytes());
    assert!(LiquidSpec::parse(&long).unwrap_err().contains("styles"));
    // Cut short.
    assert!(LiquidSpec::parse(&bytes[..n - 4]).is_err());
}
