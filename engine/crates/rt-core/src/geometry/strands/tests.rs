use super::grow::{grow, GrowParams};
use super::*;
use crate::geometry::{Geometry, RayClass};
use crate::rng::Pcg32;
use crate::simd::Isa;
use std::sync::Arc;

fn set_of(points: Vec<[f32; 4]>, counts: Vec<u32>, width: BvhWidth) -> StrandSet {
    StrandSet::new(0, FibreParams::default(), points, counts, width).expect("strands")
}

fn geometry_of(set: StrandSet, width: BvhWidth) -> Geometry {
    let mut g = Geometry::with_particles(Vec::new(), Vec::new(), Vec::new(), width).unwrap();
    g.set_strands(vec![Arc::new(set)]);
    g
}

/// A strand along a circle of radius `big` in the xz plane, `n` points over `turn` of a turn.
fn arc(big: f32, n: usize, turn: f32, radius: f32) -> Vec<[f32; 4]> {
    (0..n)
        .map(|k| {
            let a = std::f32::consts::TAU * turn * k as f32 / (n - 1) as f32;
            [big * a.cos(), 0.0, big * a.sin(), radius]
        })
        .collect()
}

#[test]
fn a_straight_fibre_is_hit_where_the_cylinder_says_from_every_side() {
    // The axis is the x axis from 0 to 10 and the radius 0.5; the reference is the infinite
    // cylinder's quadratic in f64.
    let r = 0.5f32;
    let set = set_of(
        vec![[0.0, 0.0, 0.0, r], [5.0, 0.0, 0.0, r], [10.0, 0.0, 0.0, r]],
        vec![3],
        BvhWidth::Four,
    );
    assert_eq!(set.len(), 2);
    let g = geometry_of(set, BvhWidth::Four);
    let mut rng = Pcg32::seeded(3, 3);
    let (mut checked, mut worst) = (0, 0.0f64);
    for _ in 0..4_000 {
        // From 500 mm away, aimed at a point inside the tube's reach.
        let far = 500.0 * (0.5 + rng.next_f32());
        let theta = std::f32::consts::TAU * rng.next_f32();
        let (st, ct) = theta.sin_cos();
        let along = 1.5 + 7.0 * rng.next_f32();
        let aim = Vec3::new(along, 0.9 * r * (2.0 * rng.next_f32() - 1.0), 0.0);
        let origin = Vec3::new(along + 40.0 * (rng.next_f32() - 0.5), far * ct, far * st);
        let ray = Ray::new(origin, (aim - origin).normalize());
        let Some(hit) = g.trace_class(&ray, Isa::detect(), RayClass::Secondary) else {
            panic!("a ray aimed inside the tube missed: {ray:?}");
        };
        let (oy, oz) = (f64::from(origin.y), f64::from(origin.z));
        let (dy, dz) = (f64::from(ray.dir.y), f64::from(ray.dir.z));
        let (a, b, c) = (
            dy * dy + dz * dz,
            oy * dy + oz * dz,
            oy * oy + oz * oz - 0.25,
        );
        let t = (-b - (b * b - a * c).sqrt()) / a;
        let x = f64::from(origin.x) + t * f64::from(ray.dir.x);
        if !(0.2..9.8).contains(&x) {
            continue;
        }
        checked += 1;
        worst = worst.max((f64::from(hit.t) - t).abs());
    }
    assert!(checked > 3_000, "{checked}");
    // f32 at 500 mm is good to about a tenth of a micrometre per coordinate, so the distance to
    // a few micrometres, a hundredth of the radius.
    assert!(worst < 5.0e-3, "worst distance error {worst} mm");
}

#[test]
fn a_ray_along_the_axis_hits_the_end_and_one_that_misses_the_end_does_not() {
    let r = 0.5;
    let set = set_of(
        vec![[0.0, 0.0, 0.0, r], [10.0, 0.0, 0.0, r]],
        vec![2],
        BvhWidth::Four,
    );
    let g = geometry_of(set, BvhWidth::Four);
    let along = Ray::new(Vec3::new(-30.0, 0.0, 0.0), Vec3::new(1.0, 0.0, 0.0));
    let hit = g.trace(&along).unwrap();
    assert!((hit.t - 29.5).abs() < 1.0e-3, "{}", hit.t);
    let wide = Ray::new(Vec3::new(-30.0, 0.0, 0.6), Vec3::new(1.0, 0.0, 0.0));
    assert!(g.trace(&wide).is_none());
    // Inside the tube the entry is behind the ray: no hit.
    let inside = Ray::new(Vec3::new(5.0, 0.0, 0.1), Vec3::new(0.0, 1.0, 0.0));
    assert!(g.trace(&inside).is_none());
}

#[test]
fn a_ray_aimed_at_the_axis_of_a_curved_strand_never_slips_between_its_pieces() {
    // Watertight along the curve: every point of a strongly curved strand, seen from a sphere
    // around it, is hit. Aimed at the axis (offset zero) and half a radius off it.
    let radius = 0.04;
    for width in [BvhWidth::Four, BvhWidth::Eight] {
        let set = set_of(arc(5.0, 9, 0.8, radius), vec![9], width);
        let pieces: Vec<u32> = (0..set.len() as u32)
            .map(|i| set.pieces_of(i).unwrap())
            .collect();
        assert!(pieces.iter().any(|&p| p > 1), "{pieces:?}");
        let ids: Vec<u32> = (0..set.len() as u32).collect();
        let g = geometry_of(set, width);
        let set = &g.strand_sets()[0];
        let mut rng = Pcg32::seeded(8, 1);
        let mut tried = 0;
        for &id in &ids {
            for k in 0..=400 {
                let u = k as f32 / 400.0;
                let p = set.point_at(id, u).unwrap();
                // A direction at random, a distance of 20 to 60 mm.
                let z = 2.0 * rng.next_f32() - 1.0;
                let phi = std::f32::consts::TAU * rng.next_f32();
                let s = (1.0 - z * z).sqrt();
                let from =
                    p + Vec3::new(s * phi.cos(), s * phi.sin(), z) * (20.0 + 40.0 * rng.next_f32());
                // Half a radius off the axis, perpendicular to the ray.
                let dir = (p - from).normalize();
                let side = dir.cross(Vec3::new(0.3, 0.9, 0.1)).normalize();
                let offset = if k % 2 == 0 { 0.0 } else { 0.5 * radius };
                let ray = Ray::new(from, (p + side * offset - from).normalize());
                let hit = g.trace_class(&ray, Isa::detect(), RayClass::Secondary);
                assert!(hit.is_some(), "{width:?} segment {id} u {u} missed");
                tried += 1;
            }
        }
        assert_eq!(tried, ids.len() * 401);
    }
}

#[test]
fn the_bvh_returns_what_a_loop_over_every_segment_returns() {
    // Many fat, curly strands in a small box, so that rays cross several: the nearest hit and the
    // any-hit of the tree and of the loop are the same, on every SIMD path and width.
    let (points, counts) = grow(&GrowParams {
        count: 300,
        patch: [-8.0, -8.0, 8.0, 8.0],
        length: 9.0,
        length_var: 0.4,
        radius_root: 0.35,
        radius_tip: 0.2,
        points: 6,
        lean: 0.6,
        curl_turns: 1.5,
        curl_radius: 0.12,
        droop: 0.5,
        seed: 41,
        ..GrowParams::default()
    });
    let mut rng = Pcg32::seeded(77, 5);
    let mut f = || rng.next_f32();
    let mut rays = Vec::new();
    for i in 0..5_000 {
        let target = Vec3::new(18.0 * f() - 9.0, 18.0 * f() - 9.0, 10.0 * f());
        let origin = if i % 4 == 0 {
            Vec3::new(14.0 * f() - 7.0, 14.0 * f() - 7.0, 8.0 * f())
        } else {
            Vec3::new(60.0 * f() - 30.0, -50.0, 40.0 * f() - 10.0)
        };
        let mut ray = Ray::new(origin, (target - origin).normalize());
        if i % 5 == 1 {
            ray.t_max = 40.0 * f();
        }
        rays.push(ray);
    }
    let reference = geometry_of(
        set_of(points.clone(), counts.clone(), BvhWidth::Four),
        BvhWidth::Four,
    );
    let expected: Vec<_> = rays
        .iter()
        .map(|r| reference.brute_force(r, RayClass::Secondary))
        .collect();
    let hits = expected.iter().filter(|(h, _)| h.is_some()).count();
    assert!(hits > 1_500, "{hits}");
    for width in [BvhWidth::Four, BvhWidth::Eight] {
        let g = geometry_of(set_of(points.clone(), counts.clone(), width), width);
        let first = g.instances().len() as u32;
        for isa in Isa::available() {
            for (i, ray) in rays.iter().enumerate() {
                let got = g.trace_class(ray, isa, RayClass::Secondary);
                let (want, want_any) = expected[i];
                assert_eq!(
                    got.map(|h| (h.instance, h.triangle)),
                    want.map(|h| (h.instance, h.triangle)),
                    "{width:?} {} ray {i}",
                    isa.name()
                );
                if let (Some(a), Some(b)) = (got, want) {
                    assert_eq!(a.t, b.t);
                    assert_eq!(a.instance, first);
                }
                assert_eq!(
                    g.occluded_class(ray, isa, RayClass::Shadow),
                    want_any,
                    "any, ray {i}"
                );
            }
        }
    }
}

#[test]
fn a_hit_has_its_shading_frame_and_its_material() {
    let r = 0.3;
    let set = StrandSet::new(
        2,
        FibreParams::default(),
        vec![[0.0, 0.0, 0.0, r], [0.0, 0.0, 4.0, r], [0.0, 0.0, 8.0, r]],
        vec![3],
        BvhWidth::Four,
    )
    .unwrap();
    let g = geometry_of(set, BvhWidth::Four);
    let ray = Ray::new(Vec3::new(20.0, 0.1, 3.0), Vec3::new(-1.0, 0.0, 0.0));
    let hit = g.trace(&ray).unwrap();
    assert_eq!(g.material_of(hit.instance), Some(2));
    assert!(g.strand_set(hit.instance).is_some());
    assert!(g.strand_set(hit.instance + 1).is_none());
    let d = g.hit_details(&ray, hit).unwrap();
    // The tangent runs along z, the normal is perpendicular to it and faces the ray, the point is
    // on the surface.
    let s = g
        .strand_set(hit.instance)
        .unwrap()
        .shade(&ray, hit.triangle, hit.t)
        .unwrap();
    assert!(
        (s.tangent - Vec3::new(0.0, 0.0, 1.0)).length() < 1.0e-4,
        "{:?}",
        s.tangent
    );
    assert!(s.normal.dot(s.tangent).abs() < 1.0e-4);
    assert!(d.normal.dot(ray.dir) < 0.0);
    assert!((s.radius - r).abs() < 1.0e-6);
    let off_axis = Vec3::new(d.point.x, d.point.y, 0.0).length();
    assert!((off_axis - r).abs() < 2.0e-4, "{off_axis}");
    assert!((s.centre - Vec3::new(0.0, 0.0, 3.0)).length() < 1.0e-3);
}

#[test]
fn the_set_is_the_same_whatever_the_order_the_leaves_are_built_in() {
    // The same points give the same bits: the ids, the slots and the box.
    let (points, counts) = grow(&GrowParams::default());
    let a = set_of(points.clone(), counts.clone(), BvhWidth::Four);
    let b = set_of(points, counts, BvhWidth::Four);
    assert_eq!(a, b);
    assert_eq!(a.len(), 1_000 * 4);
}

#[test]
fn bad_points_and_counts_are_refused() {
    let ok = vec![[0.0, 0.0, 0.0, 0.1], [0.0, 0.0, 1.0, 0.1]];
    assert!(StrandSet::new(
        0,
        FibreParams::default(),
        ok.clone(),
        vec![3],
        BvhWidth::Four
    )
    .is_err());
    assert!(StrandSet::new(
        0,
        FibreParams::default(),
        vec![[f32::NAN, 0.0, 0.0, 0.1], [0.0, 0.0, 1.0, 0.1]],
        vec![2],
        BvhWidth::Four
    )
    .is_err());
    assert!(StrandSet::new(
        0,
        FibreParams::default(),
        vec![[0.0, 0.0, 0.0, -0.1], [0.0, 0.0, 1.0, 0.1]],
        vec![2],
        BvhWidth::Four
    )
    .is_err());
    // A strand of one point has nothing to hit.
    let one = StrandSet::new(
        0,
        FibreParams::default(),
        vec![[0.0; 4]],
        vec![1],
        BvhWidth::Four,
    )
    .unwrap();
    assert!(one.is_empty());
}

#[test]
fn a_curl_is_cut_in_more_pieces_than_a_straight_segment() {
    let straight = set_of(
        vec![
            [0.0, 0.0, 0.0, 0.05],
            [0.0, 0.0, 3.0, 0.05],
            [0.0, 0.0, 6.0, 0.05],
        ],
        vec![3],
        BvhWidth::Four,
    );
    assert!((0..2).all(|i| straight.pieces_of(i) == Some(1)));
    let curled = set_of(arc(1.0, 5, 0.9, 0.05), vec![5], BvhWidth::Four);
    assert!((0..4).all(|i| curled.pieces_of(i).unwrap() >= 4));
    assert!((0..4).all(|i| curled.pieces_of(i).unwrap() <= MAX_PIECES));
}
