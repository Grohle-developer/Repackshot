//! Scattered instances (S1) through the renderer and the file: the `SCAT` section draws the same
//! pixels as the same copies written one by one, costs the mesh once and a fixed record per copy
//! whatever the mesh has, reads the same on every run, and is refused when it names what is not
//! there.

use super::*;
use crate::color::Rgb;
use crate::geometry::scatter::{Pose, ScatterSet, POSE_BYTES};
use crate::geometry::{Geometry, Instance, Mesh, Transform};
use crate::math::Vec3;
use crate::scene::{
    Camera, Environment, Light, LightKind, Material, RenderSettings, RsbError, BACKGROUND_COLOR,
};

const W: u32 = 48;
const H: u32 = 32;

/// A sphere of `subdivisions` of the example's icosphere, radius 1 at the origin.
fn ball(subdivisions: u32) -> Mesh {
    crate::example::icosphere(Vec3::ZERO, 1.0, subdivisions)
}

/// The poses of a jittered grid of `n` x `n` balls in the plane y = 0 (a small hash of the index
/// is the jitter, so the same poses come back on every run).
fn poses(n: u32) -> Vec<Pose> {
    let mut out = Vec::new();
    for j in 0..n {
        for i in 0..n {
            let h = (i.wrapping_mul(73856093) ^ j.wrapping_mul(19349663)) % 1000;
            let f = h as f32 / 1000.0;
            let (s, c) = (0.3 + 0.2 * f, (0.5 - 0.2 * f).max(0.1));
            let n2 = (s * s + c * c).sqrt();
            out.push(Pose {
                position: [
                    (i as f32 - (n as f32 - 1.0) / 2.0) * 2.4 + f - 0.5,
                    0.0,
                    (j as f32 - (n as f32 - 1.0) / 2.0) * 2.4 + 0.5 - f,
                ],
                rotation: [0.0, s / n2, 0.0, c / n2],
                scale: [0.5 + 0.4 * f, 0.5, 0.5 + 0.2 * f],
            });
        }
    }
    out
}

/// A cube of side 2 about the origin: 12 triangles, or (`fine`) each face split in four about its centre, 24 of them. The
/// same bounds either way, so the top level (which sees only the boxes) is the same by construction.
fn cube(fine: bool) -> Mesh {
    let mut p: Vec<Vec3> = Vec::new();
    for i in 0..8u32 {
        p.push(Vec3::new(
            if i & 1 == 0 { -1.0 } else { 1.0 },
            if i & 2 == 0 { -1.0 } else { 1.0 },
            if i & 4 == 0 { -1.0 } else { 1.0 },
        ));
    }
    // Faces as corner quads (counter-clockwise from outside).
    let quads: [[u32; 4]; 6] = [
        [0, 2, 3, 1],
        [4, 5, 7, 6],
        [0, 1, 5, 4],
        [2, 6, 7, 3],
        [0, 4, 6, 2],
        [1, 3, 7, 5],
    ];
    let mut idx: Vec<u32> = Vec::new();
    for q in quads {
        if fine {
            let c =
                (p[q[0] as usize] + p[q[1] as usize] + p[q[2] as usize] + p[q[3] as usize]) * 0.25;
            let ci = p.len() as u32;
            p.push(c);
            for k in 0..4 {
                idx.extend([q[k], q[(k + 1) % 4], ci]);
            }
        } else {
            idx.extend([q[0], q[1], q[2], q[0], q[2], q[3]]);
        }
    }
    Mesh::new(&p, &[], &idx, 0).expect("valid")
}

fn set_of(n: u32) -> ScatterSet {
    ScatterSet {
        mesh: 0,
        material_id: 0,
        flags: 0,
        poses: poses(n),
    }
}

fn scene_with(meshes: Vec<Mesh>, instances: Vec<Instance>) -> Scene {
    Scene {
        camera: Camera {
            position: Vec3::new(0.0, -30.0, 0.0),
            target: Vec3::ZERO,
            focal_mm: 50.0,
            sensor_mm: 36.0,
            ..Camera::default()
        },
        materials: vec![Material {
            base_color: Rgb::new(0.7, 0.5, 0.3),
            ior: 1.0,
            ..Material::default()
        }],
        geometry: Geometry::new(meshes, instances).expect("valid"),
        lights: vec![Light {
            kind: LightKind::Sun,
            direction: Vec3::new(0.3, 1.0, 0.5).normalize(),
            power: 2.0,
            angle_deg: 0.0,
            ..Light::default()
        }],
        environment: Environment {
            strength: 0.3,
            background_color: Rgb::splat(0.2),
            background_mode: BACKGROUND_COLOR,
            ..Environment::default()
        },
        render: RenderSettings {
            width: W,
            height: H,
            seed: 11,
            ..RenderSettings::default()
        },
        ..Scene::default()
    }
}

/// A `SCAT` section of `set`, with its header.
fn scat_section(set: &ScatterSet) -> Vec<u8> {
    let mut payload = Vec::new();
    for v in [set.mesh, set.material_id, set.flags, set.poses.len() as u32] {
        payload.extend_from_slice(&v.to_le_bytes());
    }
    for p in &set.poses {
        for v in p
            .position
            .iter()
            .chain(&p.rotation)
            .chain(&p.scale)
            .copied()
        {
            payload.extend_from_slice(&v.to_le_bytes());
        }
    }
    let mut s = b"SCAT".to_vec();
    s.extend_from_slice(&(payload.len() as u32).to_le_bytes());
    s.extend(payload);
    s
}

/// A file of one ball (an implicit instance) and the scattered copies after it.
fn file_with(set: &ScatterSet, mesh: Mesh) -> Vec<u8> {
    let base = scene_with(vec![mesh], vec![]);
    let mut bytes = base.to_rsb();
    bytes.extend(scat_section(set));
    bytes
}

fn film_of(scene: &Scene, samples: u32) -> Vec<f32> {
    let prepared = Prepared::new(scene);
    let mut film = Film::new(W, H);
    for rect in tile_grid(W, H, 16) {
        for sample in 0..samples {
            render_tile_prepared(scene, &prepared, rect, sample, &mut film, Isa::detect());
        }
    }
    film.resolve()
}

#[test]
fn scattered_instances_draw_the_same_pixels_as_the_same_copies_written_one_by_one() {
    let set = set_of(5);
    let from_file = Scene::from_rsb(&file_with(&set, ball(2))).expect("a valid file");
    // The ball itself, then the copies as plain instances, their matrices worked out here by hand
    // (every pose turns about Y only, so the matrix is short): not by the code under test.
    let mut instances = vec![Instance::new(0, Transform::IDENTITY, 0)];
    for p in &set.poses {
        let n = (p.rotation[1] * p.rotation[1] + p.rotation[3] * p.rotation[3]).sqrt();
        let (y, w) = (p.rotation[1] / n, p.rotation[3] / n);
        let (cos, sin) = (1.0 - 2.0 * (y * y), 2.0 * (y * w));
        let transform = Transform::from_rows([
            [cos * p.scale[0], 0.0, sin * p.scale[2], p.position[0]],
            [0.0, p.scale[1], 0.0, p.position[1]],
            [-sin * p.scale[0], 0.0, cos * p.scale[2], p.position[2]],
        ]);
        instances.push(Instance::new(0, transform, 0));
    }
    let by_hand = scene_with(vec![ball(2)], instances);
    assert_eq!(from_file.geometry.instances().len(), 26);
    assert_eq!(
        from_file.geometry.instances(),
        by_hand.geometry.instances(),
        "the file expands to the instances the copies are"
    );
    let a = film_of(&from_file, 4);
    let b = film_of(&by_hand, 4);
    assert!(
        a.iter().any(|&v| (v - 0.2).abs() > 0.05),
        "something is drawn"
    );
    assert_eq!(a, b, "the same pixels, bit for bit");
}

#[test]
fn each_copy_costs_the_same_whatever_the_mesh_has() {
    // The same 40 x 40 scatter of a 12-triangle cube and of a 24-triangle one (the same bounds): the top level
    // (what grows with the copies) is the same, the mesh is stored once, and the triangles that
    // would be written by copy are only counted.
    let n = 40;
    let low = Scene::from_rsb(&file_with(&set_of(n), cube(false))).expect("valid");
    let high = Scene::from_rsb(&file_with(&set_of(n), cube(true))).expect("valid");
    let (a, b) = (low.geometry.bvh_stats(), high.geometry.bvh_stats());
    assert_eq!(
        a.nodes, b.nodes,
        "the instance BVH does not look at the mesh"
    );
    assert_eq!(a.leaves, b.leaves);
    let copies = (n * n) as usize + 1;
    assert_eq!(low.geometry.instances().len(), copies);
    assert_eq!(high.geometry.instances().len(), copies);
    // The mesh once, not once per copy.
    assert_eq!(low.geometry.triangle_count(), 12);
    assert_eq!(high.geometry.triangle_count(), 24);
    assert_eq!(high.geometry.instanced_triangle_count(), 24 * copies);
    // The top level has one leaf per copy and fewer inner nodes than leaves.
    assert_eq!(a.leaves, copies);
    assert!(a.nodes < a.leaves);
    // The file: a pose is 40 bytes, an INST is 68, and no triangle of the mesh is repeated.
    let set_bytes = set_of(n).file_bytes();
    assert_eq!(set_bytes, 16 + POSE_BYTES * (n * n) as usize);
    assert!(set_bytes + 8 < (n * n) as usize * (60 + 8));
}

#[test]
fn the_instance_bvh_grows_with_the_copies_not_with_their_product_with_the_triangles() {
    let nodes = |n: u32| {
        Scene::from_rsb(&file_with(&set_of(n), ball(2)))
            .expect("valid")
            .geometry
            .bvh_stats()
            .nodes
    };
    let (small, large) = (nodes(10), nodes(40));
    // 16 times the copies: about 16 times the nodes, a long way under 16 times 320 triangles.
    assert!(large > small);
    assert!(large <= small * 20, "{small} nodes, then {large}");
}

#[test]
fn the_same_file_gives_the_same_scene_on_every_read() {
    let bytes = file_with(&set_of(7), ball(1));
    let a = Scene::from_rsb(&bytes).expect("valid");
    let b = Scene::from_rsb(&bytes).expect("valid");
    assert_eq!(a.geometry.instances(), b.geometry.instances());
    assert_eq!(film_of(&a, 2), film_of(&b, 2));
}

#[test]
fn a_pose_is_the_matrix_rotation_times_scale_plus_position() {
    let identity = Pose {
        position: [1.0, 2.0, 3.0],
        rotation: [0.0, 0.0, 0.0, 1.0],
        scale: [2.0, 3.0, 4.0],
    };
    assert_eq!(
        identity.transform().rows,
        [
            [2.0, 0.0, 0.0, 1.0],
            [0.0, 3.0, 0.0, 2.0],
            [0.0, 0.0, 4.0, 3.0]
        ]
    );
    // A quarter turn about Z (an unnormalised quaternion is normalised): X goes to Y.
    let turned = Pose {
        position: [0.0; 3],
        rotation: [0.0, 0.0, 2.0, 2.0],
        scale: [1.0; 3],
    }
    .transform();
    let p = turned.point(Vec3::new(1.0, 0.0, 0.0));
    assert!((p - Vec3::new(0.0, 1.0, 0.0)).length() < 1.0e-6, "{p:?}");
    // A zero quaternion is the identity rotation.
    let zero = Pose {
        position: [0.0; 3],
        rotation: [0.0; 4],
        scale: [1.0; 3],
    };
    assert!(zero.transform().is_identity());
}

#[test]
fn a_scatter_that_names_what_is_not_there_is_refused() {
    let mut set = ScatterSet {
        mesh: 3,
        ..set_of(2)
    };
    assert!(matches!(
        Scene::from_rsb(&file_with(&set, ball(0))),
        Err(RsbError::Invalid { tag, .. }) if &tag == b"SCAT"
    ));
    set.mesh = 0;
    set.material_id = 9;
    assert!(matches!(
        Scene::from_rsb(&file_with(&set, ball(0))),
        Err(RsbError::Invalid { tag, .. }) if &tag == b"SCAT"
    ));
    // A count past the bytes the section has.
    set.material_id = 0;
    let mut bytes = file_with(&set, ball(0));
    let at = bytes.len() - (16 + POSE_BYTES * 4) + 12;
    bytes[at..at + 4].copy_from_slice(&1000u32.to_le_bytes());
    assert!(matches!(
        Scene::from_rsb(&bytes),
        Err(RsbError::SectionTooShort { tag }) if &tag == b"SCAT"
    ));
}

#[test]
fn the_memory_of_the_copies_is_a_fixed_record_each_and_the_mesh_once() {
    use crate::geometry::{Instance, PreparedInstance};
    let per_copy = std::mem::size_of::<Instance>() + std::mem::size_of::<PreparedInstance>();
    // An instance and what the kernels keep of it: a few dozen bytes each, whatever the mesh has.
    assert!(per_copy <= 192, "{per_copy} bytes a copy");
    let mut report = Vec::new();
    for fine in [false, true] {
        for n in [10u32, 40] {
            let scene = Scene::from_rsb(&file_with(&set_of(n), cube(fine))).expect("valid");
            let g = &scene.geometry;
            let copies = g.instances().len();
            report.push((fine, copies, g.triangle_count(), g.bvh_stats().nodes));
            // What grows with the copies is the instances (and the nodes over them); the mesh's triangles are counted once.
            assert_eq!(
                g.instanced_triangle_count(),
                g.triangle_count() * (copies - 1) + g.triangle_count()
            );
        }
    }
    println!("S1 memory: {per_copy} B a copy (Instance + PreparedInstance); (fine, copies, mesh triangles, tlas nodes) {report:?}");
    // The same copies, in two meshes of the same bounds: the same number of top-level nodes.
    assert_eq!(report[0].3, report[2].3);
    assert_eq!(report[1].3, report[3].3);
}

#[test]
fn an_engine_that_reads_scatter_says_so() {
    assert_eq!(crate::FEATURES & crate::FEATURE_SCATTER, 2097152);
}

/// FNV-1a over the bits of a film.
fn hash_of(film: &[f32]) -> u64 {
    let mut h = 0xcbf2_9ce4_8422_2325u64;
    for v in film {
        for b in v.to_bits().to_le_bytes() {
            h = (h ^ u64::from(b)).wrapping_mul(0x0000_0100_0000_01b3);
        }
    }
    h
}

#[test]
fn a_scatter_scene_gives_the_same_pixels_on_every_architecture() {
    // Pinned: the native and the WebAssembly builds of this test must agree on the same hash (CLAUDE.md 8b).
    let scene = Scene::from_rsb(&file_with(&set_of(6), ball(2))).expect("valid");
    assert_eq!(hash_of(&film_of(&scene, 4)), PINNED_HASH);
}

const PINNED_HASH: u64 = 18428099214918978505;
