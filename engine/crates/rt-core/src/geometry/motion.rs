//! N5: instances that move during the exposure ([`crate::shutter`]).
//!
//! A moving instance has two object-to-world transforms, at the opening and at the closing of the
//! shutter. [`Moving::at`] poses it at a time in between: both transforms are split into a
//! translation, a rotation (a quaternion, by polar decomposition) and a stretch; the translation
//! and the stretch are blended linearly and the quaternions by a normalised linear blend (the
//! shorter way round). A transform that cannot be split (a mirror, a singular one) is blended
//! entry by entry. Only IEEE `+ - * / sqrt` in a fixed order are used, so the pose is the same
//! bits on every platform.

use super::transform::Transform;
use crate::math::{Aabb, Vec3};

type M3 = [[f32; 3]; 3];

fn mul(a: &M3, b: &M3) -> M3 {
    let mut out = [[0.0; 3]; 3];
    for (i, row) in out.iter_mut().enumerate() {
        for (j, v) in row.iter_mut().enumerate() {
            *v = a[i][0] * b[0][j] + a[i][1] * b[1][j] + a[i][2] * b[2][j];
        }
    }
    out
}

fn transpose(a: &M3) -> M3 {
    let mut out = [[0.0; 3]; 3];
    for (i, row) in out.iter_mut().enumerate() {
        for (j, v) in row.iter_mut().enumerate() {
            *v = a[j][i];
        }
    }
    out
}

fn det(a: &M3) -> f32 {
    a[0][0] * (a[1][1] * a[2][2] - a[1][2] * a[2][1])
        - a[0][1] * (a[1][0] * a[2][2] - a[1][2] * a[2][0])
        + a[0][2] * (a[1][0] * a[2][1] - a[1][1] * a[2][0])
}

/// The transpose of the inverse, or `None` for a singular matrix.
fn inverse_transpose(a: &M3) -> Option<M3> {
    let d = det(a);
    if d == 0.0 || !d.is_finite() {
        return None;
    }
    let k = 1.0 / d;
    // The cofactor matrix over the determinant is the inverse transpose.
    let c = [
        [
            a[1][1] * a[2][2] - a[1][2] * a[2][1],
            a[1][2] * a[2][0] - a[1][0] * a[2][2],
            a[1][0] * a[2][1] - a[1][1] * a[2][0],
        ],
        [
            a[0][2] * a[2][1] - a[0][1] * a[2][2],
            a[0][0] * a[2][2] - a[0][2] * a[2][0],
            a[0][1] * a[2][0] - a[0][0] * a[2][1],
        ],
        [
            a[0][1] * a[1][2] - a[0][2] * a[1][1],
            a[0][2] * a[1][0] - a[0][0] * a[1][2],
            a[0][0] * a[1][1] - a[0][1] * a[1][0],
        ],
    ];
    let mut out = [[0.0; 3]; 3];
    for i in 0..3 {
        for j in 0..3 {
            out[i][j] = c[i][j] * k;
        }
    }
    Some(out)
}

fn frobenius(a: &M3) -> f32 {
    let mut s = 0.0;
    for row in a {
        for v in row {
            s += v * v;
        }
    }
    s.sqrt()
}

/// The rotation of the polar decomposition `m = r · s` (Higham's scaled Newton iteration), or
/// `None` when `m` is singular or mirrors.
fn rotation_of(m: &M3) -> Option<M3> {
    if det(m) <= 0.0 {
        return None;
    }
    let mut r = *m;
    for _ in 0..24 {
        let it = inverse_transpose(&r)?;
        let gamma = (frobenius(&it) / frobenius(&r)).sqrt();
        if !gamma.is_finite() || gamma == 0.0 {
            return None;
        }
        let mut next = [[0.0; 3]; 3];
        let mut change = 0.0f32;
        for i in 0..3 {
            for j in 0..3 {
                next[i][j] = 0.5 * (gamma * r[i][j] + it[i][j] / gamma);
                change = change.max((next[i][j] - r[i][j]).abs());
            }
        }
        r = next;
        if change < 1.0e-7 {
            break;
        }
    }
    r.iter().flatten().all(|v| v.is_finite()).then_some(r)
}

fn quaternion_of(r: &M3) -> [f32; 4] {
    // [x, y, z, w]
    let trace = r[0][0] + r[1][1] + r[2][2];
    let q = if trace > 0.0 {
        let s = (trace + 1.0).sqrt() * 2.0;
        [
            (r[2][1] - r[1][2]) / s,
            (r[0][2] - r[2][0]) / s,
            (r[1][0] - r[0][1]) / s,
            0.25 * s,
        ]
    } else if r[0][0] > r[1][1] && r[0][0] > r[2][2] {
        let s = (1.0 + r[0][0] - r[1][1] - r[2][2]).sqrt() * 2.0;
        [
            0.25 * s,
            (r[0][1] + r[1][0]) / s,
            (r[0][2] + r[2][0]) / s,
            (r[2][1] - r[1][2]) / s,
        ]
    } else if r[1][1] > r[2][2] {
        let s = (1.0 + r[1][1] - r[0][0] - r[2][2]).sqrt() * 2.0;
        [
            (r[0][1] + r[1][0]) / s,
            0.25 * s,
            (r[1][2] + r[2][1]) / s,
            (r[0][2] - r[2][0]) / s,
        ]
    } else {
        let s = (1.0 + r[2][2] - r[0][0] - r[1][1]).sqrt() * 2.0;
        [
            (r[0][2] + r[2][0]) / s,
            (r[1][2] + r[2][1]) / s,
            0.25 * s,
            (r[1][0] - r[0][1]) / s,
        ]
    };
    normalised(q)
}

fn normalised(q: [f32; 4]) -> [f32; 4] {
    let n = (q[0] * q[0] + q[1] * q[1] + q[2] * q[2] + q[3] * q[3]).sqrt();
    if n > 0.0 && n.is_finite() {
        [q[0] / n, q[1] / n, q[2] / n, q[3] / n]
    } else {
        [0.0, 0.0, 0.0, 1.0]
    }
}

fn matrix_of(q: [f32; 4]) -> M3 {
    let [x, y, z, w] = q;
    [
        [
            1.0 - 2.0 * (y * y + z * z),
            2.0 * (x * y - z * w),
            2.0 * (x * z + y * w),
        ],
        [
            2.0 * (x * y + z * w),
            1.0 - 2.0 * (x * x + z * z),
            2.0 * (y * z - x * w),
        ],
        [
            2.0 * (x * z - y * w),
            2.0 * (y * z + x * w),
            1.0 - 2.0 * (x * x + y * y),
        ],
    ]
}

fn linear(t: &Transform) -> M3 {
    let r = &t.rows;
    [
        [r[0][0], r[0][1], r[0][2]],
        [r[1][0], r[1][1], r[1][2]],
        [r[2][0], r[2][1], r[2][2]],
    ]
}

/// The two ends of a motion split into rotation, stretch and translation.
#[derive(Clone, Debug, PartialEq)]
struct Split {
    q0: [f32; 4],
    q1: [f32; 4],
    s0: M3,
    s1: M3,
}

impl Split {
    fn of(open: &Transform, close: &Transform) -> Option<Split> {
        let (m0, m1) = (linear(open), linear(close));
        let (r0, r1) = (rotation_of(&m0)?, rotation_of(&m1)?);
        let q0 = quaternion_of(&r0);
        let mut q1 = quaternion_of(&r1);
        // The shorter way round.
        if q0[0] * q1[0] + q0[1] * q1[1] + q0[2] * q1[2] + q0[3] * q1[3] < 0.0 {
            q1 = [-q1[0], -q1[1], -q1[2], -q1[3]];
        }
        Some(Split {
            q0,
            q1,
            s0: mul(&transpose(&r0), &m0),
            s1: mul(&transpose(&r1), &m1),
        })
    }
}

/// An instance's two transforms, and how to pose it in between.
#[derive(Clone, Debug, PartialEq)]
pub struct Moving {
    open: Transform,
    close: Transform,
    split: Option<Split>,
}

impl Moving {
    /// The motion from `open` to `close`; none when they are the same transform.
    pub fn new(open: Transform, close: Transform) -> Option<Moving> {
        if open == close || !close.is_finite() {
            return None;
        }
        Some(Moving {
            split: Split::of(&open, &close),
            open,
            close,
        })
    }

    /// The transform at time `t` (the ends exactly at 0 and 1).
    pub fn at(&self, t: f32) -> Transform {
        if t <= 0.0 {
            return self.open;
        }
        if t >= 1.0 {
            return self.close;
        }
        let mut rows = [[0.0f32; 4]; 3];
        match &self.split {
            Some(s) => {
                let q = normalised([
                    s.q0[0] + (s.q1[0] - s.q0[0]) * t,
                    s.q0[1] + (s.q1[1] - s.q0[1]) * t,
                    s.q0[2] + (s.q1[2] - s.q0[2]) * t,
                    s.q0[3] + (s.q1[3] - s.q0[3]) * t,
                ]);
                let mut stretch = [[0.0; 3]; 3];
                for (i, row) in stretch.iter_mut().enumerate() {
                    for (j, v) in row.iter_mut().enumerate() {
                        *v = s.s0[i][j] + (s.s1[i][j] - s.s0[i][j]) * t;
                    }
                }
                let m = mul(&matrix_of(q), &stretch);
                for (row, m) in rows.iter_mut().zip(&m) {
                    row[..3].copy_from_slice(m);
                }
            }
            None => {
                for (i, row) in rows.iter_mut().enumerate() {
                    for (j, v) in row.iter_mut().take(3).enumerate() {
                        *v = self.open.rows[i][j]
                            + (self.close.rows[i][j] - self.open.rows[i][j]) * t;
                    }
                }
            }
        }
        for (i, row) in rows.iter_mut().enumerate() {
            row[3] = self.open.rows[i][3] + (self.close.rows[i][3] - self.open.rows[i][3]) * t;
        }
        Transform { rows }
    }

    /// The box `mesh_bounds` sweeps through the exposure, with room for the curve of a rotation
    /// between the times it is sampled at.
    pub fn swept(&self, mesh_bounds: &Aabb) -> Aabb {
        const STEPS: usize = 32;
        if mesh_bounds.is_empty() {
            return Aabb::EMPTY;
        }
        let mut out = Aabb::EMPTY;
        let mut reach = 0.0f32;
        for k in 0..=STEPS {
            let t = Transform::aabb(&self.at(k as f32 / STEPS as f32), mesh_bounds);
            reach = reach.max(t.min.abs().max(t.max.abs()).max_component());
            out = out.union(t);
        }
        // A corner turning through an angle `a` between two samples leaves its chord by at most
        // `r a² / 8`; the whole turn is less than a half turn, so `a < pi / STEPS`. 2 % of the
        // box's size covers it for any radius up to the box's diagonal, and the same padding as
        // a static instance's covers the rounding.
        let size = out.max - out.min;
        let pad = size.max_component() * 0.02 + reach * 1.0e-5;
        Aabb::new(out.min - Vec3::splat(pad), out.max + Vec3::splat(pad))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rotation_z(angle: f32) -> Transform {
        let (s, c) = angle.sin_cos();
        Transform::from_rows([[c, -s, 0.0, 0.0], [s, c, 0.0, 0.0], [0.0, 0.0, 1.0, 0.0]])
    }

    #[test]
    fn a_translation_is_blended_linearly_and_the_ends_are_exact() {
        let a = Transform::translation(Vec3::new(1.0, 2.0, 3.0));
        let b = Transform::translation(Vec3::new(5.0, 2.0, -1.0));
        let m = Moving::new(a, b).unwrap();
        assert_eq!(m.at(0.0), a);
        assert_eq!(m.at(1.0), b);
        let mid = m.at(0.5).point(Vec3::ZERO);
        assert!((mid - Vec3::new(3.0, 2.0, 1.0)).length() < 1.0e-5);
        assert!(Moving::new(a, a).is_none());
    }

    #[test]
    fn a_rotation_stays_a_rotation_and_does_not_shrink_the_part() {
        let m = Moving::new(rotation_z(0.0), rotation_z(1.2)).unwrap();
        for k in 1..8 {
            let t = m.at(k as f32 / 8.0);
            let p = t.point(Vec3::new(10.0, 0.0, 0.0));
            // A plain blend of the matrices would pull the corner towards the axis (to 0.83 of
            // its radius at the middle of this turn).
            assert!((p.length() - 10.0).abs() < 1.0e-3, "radius {}", p.length());
            assert!((t.determinant() - 1.0).abs() < 1.0e-4);
        }
        // The middle of the turn is about half way (the normalised blend is not exactly even).
        let mid = m.at(0.5).point(Vec3::new(10.0, 0.0, 0.0));
        let angle = mid.y.atan2(mid.x);
        assert!((angle - 0.6).abs() < 0.02, "angle {angle}");
    }

    #[test]
    fn a_mirror_falls_back_to_the_plain_blend() {
        let mirror = Transform::scale(Vec3::new(-1.0, 1.0, 1.0));
        let m = Moving::new(Transform::IDENTITY, mirror).unwrap();
        let mid = m.at(0.5);
        assert!(mid.is_finite());
        assert!((mid.rows[0][0] - 0.0).abs() < 1.0e-6);
    }

    #[test]
    fn the_swept_box_holds_the_part_at_every_time() {
        let bounds = Aabb::new(Vec3::new(-5.0, -1.0, -2.0), Vec3::new(5.0, 1.0, 2.0));
        let a = rotation_z(0.0).then(&Transform::translation(Vec3::new(20.0, 0.0, 0.0)));
        let b = rotation_z(2.0).then(&Transform::translation(Vec3::new(-10.0, 30.0, 4.0)));
        let m = Moving::new(a, b).unwrap();
        let swept = m.swept(&bounds);
        for k in 0..=200 {
            let t = m.at(k as f32 / 200.0);
            let at = t.aabb(&bounds);
            for p in [at.min, at.max] {
                assert!(p.x >= swept.min.x && p.x <= swept.max.x);
                assert!(p.y >= swept.min.y && p.y <= swept.max.y);
                assert!(p.z >= swept.min.z && p.z <= swept.max.z);
            }
        }
    }
}
