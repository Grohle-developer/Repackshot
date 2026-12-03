//! What is around a point of a part (E7b), for the wear of a material program: how much the part's
//! own surface bends there ([`rounded`], the modelled fillets, `ROUND`) and how close something
//! else is to it ([`near`], the part itself or another one, `NEAR`).
//!
//! **Nearness** is an ambient occlusion of short reach (S. Zhukov, A. Iones and G. Kronin, "An
//! Ambient Light Illumination Model", 1998: the obscurance, whose rays weigh what they meet by its
//! distance), with the same [`RAYS`] directions at every point instead of random ones, so it needs
//! no samples and the picture is the same on every machine: eight directions 20° above the
//! surface, four at 55° and the normal. Each weighs what it meets within the radius by
//! `smoothstep(1 − t / r)`, and the sum over [`FULL`] is the nearness, at most 1. A wall standing
//! on the surface is met by the three low rays that face it, which is what `FULL` is: next to the
//! wall the nearness is 1, as next to a sharp concave corner ([`crate::bevel::BevelSetup::curvature`]).
//! A surface flush with the point's own meets no ray (two tiles side by side hold nothing), a plate
//! above it meets them all. The directions are laid in the part's space, so a part that moves
//! keeps them. Particles are not parts, and are not met.

use crate::bevel::instance_scale;
use crate::geometry::{Geometry, Hit, RayClass};
use crate::math::{offset_origin, Frame, Ray, Vec3};
use crate::simd::Isa;

/// The directions nearness looks along.
pub const RAYS: usize = 13;
/// The weight that is full nearness: the three low rays of eight that face a wall.
pub const FULL: f32 = 3.0;
/// The least sine above the triangle's plane of a direction looked along: lower ones (a coarse
/// mesh's shading normal leans) would meet the part's own next triangle.
const ABOVE: f32 = 0.05;

const LOW: (f32, f32) = (0.939_692_6, 0.342_020_15);
const HIGH: (f32, f32) = (0.573_576_45, 0.819_152_06);
const DIAGONAL: f32 = std::f32::consts::FRAC_1_SQRT_2;
/// The eight azimuths of the low ring.
const RING: [(f32, f32); 8] = [
    (1.0, 0.0),
    (DIAGONAL, DIAGONAL),
    (0.0, 1.0),
    (-DIAGONAL, DIAGONAL),
    (-1.0, 0.0),
    (-DIAGONAL, -DIAGONAL),
    (0.0, -1.0),
    (DIAGONAL, -DIAGONAL),
];

/// The directions in the frame of the surface (`z` its normal).
fn direction(i: usize) -> Vec3 {
    match i {
        0..=7 => Vec3::new(RING[i].0 * LOW.0, RING[i].1 * LOW.0, LOW.1),
        8..=11 => {
            let (x, y) = RING[2 * (i - 8) + 1];
            Vec3::new(x * HIGH.0, y * HIGH.0, HIGH.1)
        }
        _ => Vec3::new(0.0, 0.0, 1.0),
    }
}

/// How much the part's own surface bends (convex) at the hit `details` within `radius_mm`, 0 to 1
/// ([`crate::geometry::bends`]): 0 on a flat face, on a hollow and from the inside of a part.
pub fn rounded(geometry: &Geometry, details: &Hit, radius_mm: f32) -> f32 {
    let Some((mesh, _)) = geometry.instance_mesh(details.instance) else {
        return 0.0;
    };
    let r = radius_mm / instance_scale(geometry, details.instance);
    if !(details.outside && r > 0.0 && r.is_finite()) {
        return 0.0;
    }
    let bends = mesh.bends();
    if bends.is_empty() {
        return 0.0;
    }
    let Some([p0, p1, p2]) = mesh.triangle(details.triangle as usize) else {
        return 0.0;
    };
    let [b0, b1, b2] = details.barycentrics;
    let p = p0 * b0 + p1 * b1 + p2 * b2;
    let n = geometry
        .normal_to_object(details.instance, details.normal)
        .normalize();
    bends.within(p, n, details.triangle, r)
}

/// How close something is to the surface at the hit `details`, within `radius_mm`, 0 to 1: the
/// part itself or any other one, whatever faces the surface.
pub fn near(geometry: &Geometry, details: &Hit, radius_mm: f32) -> f32 {
    if !(radius_mm > 0.0 && radius_mm.is_finite()) {
        return 0.0;
    }
    if geometry.instance_mesh(details.instance).is_none() {
        return 0.0;
    }
    let own = geometry
        .normal_to_object(details.instance, details.normal)
        .normalize();
    if !own.is_finite() || own == Vec3::ZERO {
        return 0.0;
    }
    let frame = Frame::from_normal(own);
    let ng = details.geometric_normal;
    let origin = offset_origin(details.point, ng);
    let isa = Isa::detect();
    let mut sum = 0.0f32;
    for i in 0..RAYS {
        let dir = geometry
            .vector_to_world(details.instance, frame.to_world(direction(i)))
            .normalize();
        if !dir.is_finite() || dir.dot(ng) < ABOVE {
            continue;
        }
        let ray = Ray {
            t_max: radius_mm,
            ..Ray::new(origin, dir)
        };
        if let Some(hit) = geometry.trace_class(&ray, isa, RayClass::Parts) {
            let w = (1.0 - hit.t / radius_mm).clamp(0.0, 1.0);
            sum += (w * w) * (3.0 - 2.0 * w);
        }
    }
    (sum / FULL).min(1.0)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::geometry::bends::round_box;
    use crate::geometry::edges::faceted_box;
    use crate::geometry::{Instance, Mesh};
    use crate::math::Aabb;
    use crate::simd::Isa;

    fn slab(lo: [f32; 3], hi: [f32; 3]) -> Mesh {
        let v = |a: [f32; 3]| Vec3::new(a[0], a[1], a[2]);
        faceted_box(v(lo), v(hi), true)
    }

    fn placed(meshes: Vec<Mesh>, at: &[crate::geometry::Transform]) -> Geometry {
        let instances = at
            .iter()
            .enumerate()
            .map(|(i, t)| Instance::new(i as u32, *t, 0))
            .collect();
        Geometry::new(meshes, instances).expect("geometry")
    }

    const STILL: crate::geometry::Transform = crate::geometry::Transform::IDENTITY;

    /// The hit of a ray coming down on (x, y) from just over the floor's top.
    fn down(g: &Geometry, x: f32, y: f32, from: f32) -> Hit {
        g.intersect(&Ray::new(Vec3::new(x, y, from), Vec3::new(0.0, 0.0, -1.0)))
            .expect("hit")
    }

    #[test]
    fn a_wall_of_another_part_is_near_and_fades_with_its_distance() {
        let floor = slab([-100.0, -100.0, -10.0], [100.0, 100.0, 0.0]);
        let wall = slab([0.0, -90.0, 0.0], [20.0, 90.0, 60.0]);
        let g = placed(vec![floor.clone(), wall], &[STILL, STILL]);
        let r = 8.0;
        let at = |d: f32| near(&g, &down(&g, -d, 3.0, 40.0), r);
        assert!(at(0.05) > 0.99, "{}", at(0.05));
        assert_eq!(at(8.5), 0.0);
        let mut last = 1.0f32;
        for i in 1..=80 {
            let v = at(0.1 * i as f32);
            assert!(v <= last && last - v < 0.06, "{i}: {last} {v}");
            last = v;
        }
        assert!(at(2.0) > 0.4 && at(6.0) < 0.1, "{} {}", at(2.0), at(6.0));
        // The floor alone, away from it all, and with a tile flush beside it: nothing is near.
        let tile = slab([100.0, -100.0, -10.0], [200.0, 100.0, 0.0]);
        let g = placed(vec![floor.clone(), tile], &[STILL, STILL]);
        assert_eq!(near(&g, &down(&g, 99.9, 0.0, 40.0), r), 0.0);
        // Under a plate: full where it almost touches, none where it is farther than the radius.
        for (gap, lo, hi) in [(0.5f32, 0.99f32, 1.0f32), (4.0, 0.2, 0.8), (9.0, 0.0, 0.0)] {
            let plate = slab([-50.0, -50.0, gap], [50.0, 50.0, gap + 5.0]);
            let g = placed(vec![floor.clone(), plate], &[STILL, STILL]);
            let v = near(&g, &down(&g, 0.0, 0.0, gap * 0.5), r);
            assert!((lo..=hi).contains(&v), "gap {gap}: {v}");
        }
    }

    #[test]
    fn the_radii_are_the_worlds_and_a_turned_part_reads_the_same() {
        // The same step, at twice the size in the mesh and half in the instance; and turned.
        let floor = slab([-100.0, -100.0, -10.0], [100.0, 100.0, 0.0]);
        let wall = slab([0.0, -90.0, 0.0], [20.0, 90.0, 60.0]);
        let half = crate::geometry::Transform::from_rows([
            [0.5, 0.0, 0.0, 0.0],
            [0.0, 0.5, 0.0, 0.0],
            [0.0, 0.0, 0.5, 0.0],
        ]);
        let g = placed(vec![floor.clone(), wall.clone()], &[STILL, STILL]);
        let small = placed(vec![floor, wall], &[half, half]);
        let a = near(&g, &down(&g, -2.0, 3.0, 40.0), 8.0);
        let b = near(&small, &down(&small, -1.0, 1.5, 20.0), 4.0);
        assert!(a > 0.3 && (a - b).abs() < 1.0e-3, "{a} {b}");
        let block = round_box(
            Vec3::new(-30.0, -20.0, 0.0),
            Vec3::new(30.0, 20.0, 40.0),
            4.0,
            8,
            true,
        );
        let front = |t: crate::geometry::Transform, x: f32, r: f32| {
            let g = placed(vec![block.clone()], &[t]);
            let ray = Ray::new(Vec3::new(x, -200.0, 10.0), Vec3::new(0.0, 1.0, 0.0));
            rounded(&g, &g.intersect(&ray).expect("hit"), r)
        };
        assert_eq!(front(STILL, 0.0, 2.0), 0.0);
        let (one, two) = (front(STILL, 28.0, 2.0), front(half, 14.0, 1.0));
        assert!(
            (one - 0.55).abs() < 0.02 && (one - two).abs() < 1.0e-3,
            "{one} {two}"
        );
        // Seen from the inside (the back of its faces) the part has no edge to wear.
        let g = placed(vec![block], &[STILL]);
        let out = Ray::new(
            Vec3::new(0.0, 0.0, 10.0),
            Vec3::new(0.96, -0.6, 0.0).normalize(),
        );
        let hit = g.intersect(&out).expect("hit");
        assert!(!hit.outside);
        assert_eq!(rounded(&g, &hit, 4.0), 0.0);
    }

    #[test]
    fn every_path_of_the_engine_meets_the_same() {
        // The rays go by the machine's own path: the weights are of the same bits on each.
        let scene = crate::example::e7b_scene();
        let b: Aabb = scene.geometry.bounds();
        let mut met = 0;
        for i in 0..300u32 {
            let f = |k: f32| (i as f32 * k).fract();
            let from = Vec3::new(
                -50.0 + 100.0 * f(0.754_877_7),
                -50.0 + 100.0 * f(0.569_840_3),
                b.max.z + 10.0,
            );
            let ray = Ray::new(from, Vec3::new(0.0, 0.0, -1.0));
            let hits: Vec<Option<Hit>> = Isa::available()
                .into_iter()
                .map(|isa| scene.geometry.intersect_with(&ray, isa))
                .collect();
            assert!(hits.iter().all(|h| *h == hits[0]));
            let Some(hit) = hits[0] else { continue };
            let v = near(&scene.geometry, &hit, 9.0);
            assert!((0.0..=1.0).contains(&v));
            met += u32::from(v > 0.0);
        }
        assert!(met > 20, "{met}");
    }
}
