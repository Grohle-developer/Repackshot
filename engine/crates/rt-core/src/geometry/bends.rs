//! The convex bends of a mesh (E7b): how much its own surface curves, for the worn edges of a part
//! whose edges are modelled round (a fillet has no sharp edge, [`super::edges`], to be measured
//! from).
//!
//! **The curvature of a triangle** is that of the surface its three shading normals describe: the
//! normal is linear over the triangle, so its change per millimetre is a 2 × 2 matrix in the
//! triangle's plane (S. Rusinkiewicz, "Estimating Curvatures and Their Derivatives on Triangle
//! Meshes", 3DPVT 2004); its symmetric part's largest eigenvalue is the curvature across the bend
//! (1 / radius), positive where the surface is convex. It does not depend on how finely the fillet
//! was meshed. A mesh without vertex normals, or with each triangle's three equal (a faceted one),
//! is given the normals its facets describe, smoothed across folds of at most 20° (a sharper fold
//! is a sharp edge, measured as one).
//!
//! **The bend at a point** within a radius `r` ([`MeshBends::within`]): every bent triangle gives
//! `smoothstep(1 − d / r) · min(tan(r κ), 1)`, with `d` its distance to the point and `κ` its
//! curvature, and the largest counts. `tan(r κ)` is the half-angle the surface turns by within the
//! radius, the measure a sharp edge has (`tan(θ / 2)`, [`crate::bevel::BevelSetup::curvature`]): a
//! fillet much smaller than the radius reads as the edge it rounds, a wide one fades. The largest
//! of functions that are continuous is continuous, so the bend fades out beside the fillet rather
//! than ending at its last triangle. Triangles that face away from the point's normal (the fillet
//! on the other side of a plate) do not count.
//!
//! **Cost.** Branch and bound: the nodes hold the largest curvature below them, the point's own
//! triangle gives the first bound, and a node that cannot beat the best so far is not opened; at
//! most [`MAX_VISITS`] nodes.

use super::edges::{box_distance2, segment_distance2, weld_vertices, winding_normal};
use super::Mesh;
use crate::math::Vec3;
use std::fmt;
use std::sync::{Arc, OnceLock};

/// Most triangles in a leaf.
const LEAF: usize = 4;
/// Most nodes a query visits.
pub const MAX_VISITS: usize = 256;
/// A triangle whose curvature times the mesh's diagonal is at most this is flat.
const FLAT: f32 = 0.05;
/// `cos 20°`: the fold up to which a faceted mesh is smoothed.
const COS_SMOOTH: f32 = 0.939_692_6;
/// The height below which a triangle counts as a sliver, of the mesh's diagonal: its normals'
/// rounding would read as a curvature.
const SLIVER: f32 = 2.0e-5;
/// Triangles around a vertex above which it is the tip of a fan, and left with its facets.
const MAX_FAN: usize = 64;
/// `c` of `x + c x³`, the tangent of `x` within 1 % up to `π / 4`, where it is 1.
const TAN_CUBIC: f32 = 0.443;

/// One bent triangle.
#[derive(Clone, Copy, Debug)]
struct Bend {
    v: [Vec3; 3],
    /// Its outward normal (the sum of its shading normals).
    n: Vec3,
    /// Its convex curvature, 1 / mm of the mesh's space.
    k: f32,
}

#[derive(Clone, Copy, Debug)]
struct Node {
    lo: Vec3,
    hi: Vec3,
    /// The largest curvature below.
    k: f32,
    /// The first bend of a leaf, or the left child (the right one follows).
    start: u32,
    /// The bends of a leaf; 0 in a node.
    count: u32,
}

/// The convex bends of a mesh ([`Mesh::bends`]).
#[derive(Clone, Debug, Default)]
pub struct MeshBends {
    bends: Vec<Bend>,
    nodes: Vec<Node>,
    /// The curvature of every triangle of the mesh.
    own: Vec<f32>,
}

/// The half-angle's tangent of the turn of a surface of curvature `k` within `r`, at most 1.
#[inline]
fn turn(k: f32, r: f32) -> f32 {
    let x = k * r;
    if x.is_nan() || x <= 0.0 {
        return 0.0;
    }
    let x = x.min(1.0);
    (x + TAN_CUBIC * (x * x * x)).min(1.0)
}

/// 1 at the point, 0 at the radius, eased.
#[inline]
fn closeness(d2: f32, r: f32) -> f32 {
    let near = 1.0 - d2.sqrt() / r;
    if near.is_nan() || near <= 0.0 {
        return 0.0;
    }
    let near = near.min(1.0);
    (near * near) * (3.0 - 2.0 * near)
}

/// The squared distance from `p` to the triangle `v`.
fn triangle_distance2(p: Vec3, v: &[Vec3; 3]) -> f32 {
    let [a, b, c] = *v;
    let n = (b - a).cross(c - a);
    let l2 = n.length_squared();
    let inside = l2 > 0.0
        && (b - a).cross(p - a).dot(n) >= 0.0
        && (c - b).cross(p - b).dot(n) >= 0.0
        && (a - c).cross(p - c).dot(n) >= 0.0;
    if inside {
        let h = (p - a).dot(n);
        return h * h / l2;
    }
    segment_distance2(p, a, b)
        .0
        .min(segment_distance2(p, b, c).0)
        .min(segment_distance2(p, c, a).0)
}

/// The largest curvature (1 / mm, positive: convex) of the surface whose normals at the corners
/// `p` are `n` (unit, outward); `sliver` is the least height a triangle is trusted at.
fn curvature(p: [Vec3; 3], n: [Vec3; 3], sliver: f32) -> f32 {
    // Along the longest side, so that the other direction is the triangle's height over it.
    let side = |i: usize| (p[(i + 1) % 3] - p[i]).length_squared();
    let mut i = 0;
    for j in 1..3 {
        if side(j) > side(i) {
            i = j;
        }
    }
    let (a, b, c) = (i, (i + 1) % 3, (i + 2) % 3);
    let along = p[b] - p[a];
    let length = along.length();
    if length.is_nan() || length <= sliver {
        return 0.0;
    }
    let x = along / length;
    let to = p[c] - p[a];
    let u = to.dot(x);
    let up = to - x * u;
    let h = up.length();
    if h.is_nan() || h <= 0.0 {
        return 0.0;
    }
    let y = up / h;
    let d = n[b] - n[a];
    let (xx, yx) = (d.dot(x) / length, d.dot(y) / length);
    let e = n[c] - n[a];
    let inverse = h / (h * h + sliver * sliver);
    let (xy, yy) = ((e.dot(x) - u * xx) * inverse, (e.dot(y) - u * yx) * inverse);
    let (mean, half, off) = ((xx + yy) * 0.5, (xx - yy) * 0.5, (xy + yx) * 0.5);
    let k = mean + (half * half + off * off).sqrt();
    if k.is_finite() && k > 0.0 {
        k
    } else {
        0.0
    }
}

/// The three outward unit normals of every triangle: the mesh's own, or (for one without them, or
/// faceted) the ones its facets describe.
fn corner_normals(mesh: &Mesh) -> Vec<[Vec3; 3]> {
    let count = mesh.triangle_count();
    let given = |t: usize| -> [Vec3; 3] {
        match mesh.triangle_indices(t) {
            Some(ids) => ids.map(|i| mesh.normal(i as usize).unwrap_or(Vec3::ZERO).normalize()),
            None => [Vec3::ZERO; 3],
        }
    };
    if mesh.has_normals() {
        let all: Vec<[Vec3; 3]> = (0..count).map(given).collect();
        if all.iter().any(|[a, b, c]| a != b || a != c) {
            return all;
        }
    }
    let outward = if mesh.inside_out() { -1.0 } else { 1.0 };
    let facets: Vec<Vec3> = (0..count)
        .map(|t| winding_normal(mesh, t as u32) * outward)
        .collect();
    let weld = weld_vertices(mesh).ids;
    // The triangles around each welded vertex, with their angle there.
    let mut around: Vec<(u32, u32, f32)> = Vec::with_capacity(count * 3);
    for t in 0..count {
        let (Some(ids), Some(p)) = (mesh.triangle_indices(t), mesh.triangle(t)) else {
            continue;
        };
        for k in 0..3 {
            let e = (p[(k + 1) % 3] - p[k]).normalize();
            let f = (p[(k + 2) % 3] - p[k]).normalize();
            let angle = crate::fmath::acos(e.dot(f).clamp(-1.0, 1.0));
            around.push((weld[ids[k] as usize], t as u32, angle));
        }
    }
    around.sort_by(|x, y| (x.0, x.1).cmp(&(y.0, y.1)).then(x.2.total_cmp(&y.2)));
    (0..count)
        .map(|t| {
            let own = facets[t];
            let Some(ids) = mesh.triangle_indices(t) else {
                return [own; 3];
            };
            ids.map(|i| {
                let w = weld[i as usize];
                let first = around.partition_point(|e| e.0 < w);
                let fan = around[first..].partition_point(|e| e.0 == w);
                if fan > MAX_FAN {
                    return own;
                }
                let mut n = Vec3::ZERO;
                for &(_, s, angle) in &around[first..first + fan] {
                    let other = facets[s as usize];
                    if other.dot(own) >= COS_SMOOTH {
                        n += other * angle;
                    }
                }
                let n = n.normalize();
                if n.is_finite() && n != Vec3::ZERO {
                    n
                } else {
                    own
                }
            })
        })
        .collect()
}

impl MeshBends {
    /// Measures every triangle of `mesh` and builds the BVH of the bent ones. Deterministic.
    pub fn extract(mesh: &Mesh) -> MeshBends {
        let bounds = mesh.bounds();
        let diagonal = if bounds.is_empty() {
            0.0
        } else {
            (bounds.max - bounds.min).length()
        };
        if diagonal.is_nan() || diagonal <= 0.0 {
            return MeshBends::default();
        }
        let normals = corner_normals(mesh);
        let mut own = vec![0.0f32; mesh.triangle_count()];
        let mut bends = Vec::new();
        for (t, n) in normals.iter().enumerate() {
            let Some(v) = mesh.triangle(t) else {
                continue;
            };
            let k = curvature(v, *n, diagonal * SLIVER);
            if k * diagonal <= FLAT {
                continue;
            }
            own[t] = k;
            bends.push(Bend {
                v,
                n: (n[0] + n[1] + n[2]).normalize(),
                k,
            });
        }
        let mut out = MeshBends {
            bends,
            nodes: Vec::new(),
            own,
        };
        out.build();
        out
    }

    /// True when nothing of the mesh is bent.
    pub fn is_empty(&self) -> bool {
        self.bends.is_empty()
    }

    /// The convex curvature of triangle `t` (1 / mm of the mesh's space; 0: flat or concave).
    pub fn curvature(&self, t: u32) -> f32 {
        self.own.get(t as usize).copied().unwrap_or(0.0)
    }

    /// Builds the BVH, the bends in leaf order (median splits of the centroids).
    fn build(&mut self) {
        if self.bends.is_empty() {
            return;
        }
        let centroid = |b: &Bend| (b.v[0] + b.v[1] + b.v[2]) * (1.0 / 3.0);
        let mut items: Vec<(Vec3, u32)> = self
            .bends
            .iter()
            .enumerate()
            .map(|(i, b)| (centroid(b), i as u32))
            .collect();
        let empty = Node {
            lo: Vec3::ZERO,
            hi: Vec3::ZERO,
            k: 0.0,
            start: 0,
            count: 0,
        };
        self.nodes.push(empty);
        let mut stack = vec![(0usize, 0usize, items.len())];
        while let Some((node, first, count)) = stack.pop() {
            let range = &mut items[first..first + count];
            let (mut lo, mut hi) = (Vec3::splat(f32::INFINITY), Vec3::splat(f32::NEG_INFINITY));
            let (mut clo, mut chi) = (lo, hi);
            let mut k = 0.0f32;
            for &(c, i) in range.iter() {
                let b = &self.bends[i as usize];
                for v in b.v {
                    lo = lo.min(v);
                    hi = hi.max(v);
                }
                clo = clo.min(c);
                chi = chi.max(c);
                k = k.max(b.k);
            }
            let extent = chi - clo;
            let axis = if extent.x >= extent.y && extent.x >= extent.z {
                0
            } else if extent.y >= extent.z {
                1
            } else {
                2
            };
            if count <= LEAF {
                self.nodes[node] = Node {
                    lo,
                    hi,
                    k,
                    start: first as u32,
                    count: count as u32,
                };
                continue;
            }
            range.sort_by(|x, y| x.0[axis].total_cmp(&y.0[axis]).then(x.1.cmp(&y.1)));
            let left = self.nodes.len();
            self.nodes.push(empty);
            self.nodes.push(empty);
            self.nodes[node] = Node {
                lo,
                hi,
                k,
                start: left as u32,
                count: 0,
            };
            let half = count / 2;
            stack.push((left + 1, first + half, count - half));
            stack.push((left, first, half));
        }
        self.bends = items.iter().map(|&(_, i)| self.bends[i as usize]).collect();
    }

    /// The bend at the point `p` of triangle `triangle`, of outward normal `n`, within `radius`
    /// (all in the mesh's space): 0 (flat) to 1 (see the module's documentation).
    pub fn within(&self, p: Vec3, n: Vec3, triangle: u32, radius: f32) -> f32 {
        let mut best = turn(self.curvature(triangle), radius);
        if self.nodes.is_empty() || radius.is_nan() || radius <= 0.0 || best >= 1.0 {
            return best;
        }
        // The most a node can give.
        let most = |i: u32| -> f32 {
            let node = &self.nodes[i as usize];
            closeness(box_distance2(p, node.lo, node.hi), radius) * turn(node.k, radius)
        };
        let mut stack = [(0u32, 0.0f32); 64];
        stack[0] = (0, most(0));
        let mut top = 1usize;
        let mut visits = 0usize;
        while top > 0 && visits < MAX_VISITS {
            top -= 1;
            let (i, bound) = stack[top];
            if bound <= best {
                continue;
            }
            visits += 1;
            let node = self.nodes[i as usize];
            if node.count > 0 {
                let first = node.start as usize;
                for b in &self.bends[first..first + node.count as usize] {
                    let t = turn(b.k, radius);
                    if t > best && b.n.dot(n) > 0.0 {
                        best = best.max(closeness(triangle_distance2(p, &b.v), radius) * t);
                    }
                }
                continue;
            }
            let (l, r) = (node.start, node.start + 1);
            let (ml, mr) = (most(l), most(r));
            // The more promising child last, so it is visited first.
            let (first, second) = if ml >= mr {
                ((l, ml), (r, mr))
            } else {
                ((r, mr), (l, ml))
            };
            if top + 2 <= stack.len() {
                stack[top] = second;
                stack[top + 1] = first;
                top += 2;
            } else {
                stack[top] = first;
                top += 1;
            }
        }
        best
    }
}

/// A mesh's [`MeshBends`], measured the first time they are asked for and shared by the clones of
/// the mesh: derived data, so two caches always compare equal.
#[derive(Clone, Default)]
pub(crate) struct BendCache(OnceLock<Arc<MeshBends>>);

impl BendCache {
    /// The bends of `mesh` (which must be the mesh holding this cache).
    pub(crate) fn get(&self, mesh: &Mesh) -> &MeshBends {
        self.0.get_or_init(|| Arc::new(MeshBends::extract(mesh)))
    }
}

impl PartialEq for BendCache {
    fn eq(&self, _: &BendCache) -> bool {
        true
    }
}

impl fmt::Debug for BendCache {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self.0.get() {
            Some(b) => write!(f, "BendCache({} bends)", b.bends.len()),
            None => f.write_str("BendCache(not measured)"),
        }
    }
}

/// A box from `lo` to `hi` whose four edges along Z are round, of radius `r` in `steps` facets
/// each (its top and bottom edges are sharp), with its smooth vertex normals or none: for the
/// tests and the examples.
pub(crate) fn round_box(lo: Vec3, hi: Vec3, r: f32, steps: usize, normals: bool) -> Mesh {
    let mut outline: Vec<(Vec3, Vec3)> = Vec::new();
    let corners = [
        (hi.x - r, hi.y - r, 0.0f32),
        (lo.x + r, hi.y - r, 1.0),
        (lo.x + r, lo.y + r, 2.0),
        (hi.x - r, lo.y + r, 3.0),
    ];
    for (cx, cy, quarter) in corners {
        for i in 0..=steps {
            let a = (quarter + i as f32 / steps as f32) * std::f32::consts::FRAC_PI_2;
            let (s, c) = crate::fmath::sin_cos(a);
            let n = Vec3::new(c, s, 0.0);
            outline.push((Vec3::new(cx + r * c, cy + r * s, 0.0), n));
        }
    }
    let m = outline.len();
    let (mut p, mut n, mut idx) = (Vec::new(), Vec::new(), Vec::new());
    for &(at, normal) in &outline {
        for z in [lo.z, hi.z] {
            p.push(Vec3::new(at.x, at.y, z));
            n.push(normal);
        }
    }
    for i in 0..m {
        let (a, b) = (2 * i as u32, 2 * ((i + 1) % m) as u32);
        idx.extend([a, b, b + 1, a, b + 1, a + 1]);
    }
    for (z, up) in [(lo.z, -1.0f32), (hi.z, 1.0)] {
        let centre = p.len() as u32;
        let normal = Vec3::new(0.0, 0.0, up);
        p.push(Vec3::new((lo.x + hi.x) * 0.5, (lo.y + hi.y) * 0.5, z));
        n.push(normal);
        for &(at, _) in &outline {
            p.push(Vec3::new(at.x, at.y, z));
            n.push(normal);
        }
        for i in 0..m {
            let (a, b) = (centre + 1 + i as u32, centre + 1 + ((i + 1) % m) as u32);
            if up > 0.0 {
                idx.extend([centre, a, b]);
            } else {
                idx.extend([centre, b, a]);
            }
        }
    }
    let n = if normals { n } else { Vec::new() };
    Mesh::new(&p, &n, &idx, 0).unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::geometry::edges::faceted_box;

    fn block(r: f32, steps: usize, normals: bool) -> Mesh {
        round_box(
            Vec3::new(-30.0, -20.0, 0.0),
            Vec3::new(30.0, 20.0, 40.0),
            r,
            steps,
            normals,
        )
    }

    #[test]
    fn a_fillet_has_the_curvature_of_its_radius_however_it_is_meshed() {
        for (r, steps) in [(4.0f32, 8usize), (4.0, 3), (1.0, 6)] {
            let mesh = block(r, steps, true);
            let bends = mesh.bends();
            let mut bent = 0;
            for t in 0..mesh.triangle_count() as u32 {
                let k = bends.curvature(t);
                let v = mesh.triangle(t as usize).expect("triangle");
                let c = (v[0] + v[1] + v[2]) * (1.0 / 3.0);
                let round = c.x.abs() > 30.0 - r && c.y.abs() > 20.0 - r && c.z > 0.1 && c.z < 39.9;
                if round {
                    bent += 1;
                    assert!((k * r - 1.0).abs() < 0.01, "radius {r}, {steps}: {k}");
                } else {
                    assert_eq!(k, 0.0, "a flat face at {c:?}");
                }
            }
            assert_eq!(bent, 4 * 2 * steps);
        }
    }

    #[test]
    fn a_faceted_fillet_bends_too_and_a_sharp_box_does_not() {
        // Facets of 11.25°: smoothed. Without normals and with the facets' own.
        let mesh = block(4.0, 8, false);
        let bends = mesh.bends();
        let found: Vec<f32> = (0..mesh.triangle_count() as u32)
            .map(|t| bends.curvature(t))
            .filter(|&k| k > 0.1)
            .collect();
        assert_eq!(found.len(), 4 * 2 * 8);
        assert!(found.iter().all(|k| *k < 0.3), "{found:?}");
        for normals in [false, true] {
            let sharp = faceted_box(Vec3::ZERO, Vec3::new(10.0, 20.0, 30.0), normals);
            assert!(sharp.bends().is_empty());
        }
    }

    #[test]
    fn the_bend_fades_beside_a_fillet_and_a_hollow_has_none() {
        let mesh = block(2.0, 6, true);
        let bends = mesh.bends();
        // The front face y = -20 ends at x = 28, where the fillet starts.
        let n = Vec3::new(0.0, -1.0, 0.0);
        let on_face = (0..mesh.triangle_count() as u32)
            .find(|&t| winding_normal(&mesh, t).dot(n) > 0.999 && bends.curvature(t) == 0.0)
            .expect("the front");
        let at = |x: f32, r: f32| bends.within(Vec3::new(x, -20.0, 20.0), n, on_face, r);
        assert_eq!(at(0.0, 4.0), 0.0);
        assert_eq!(at(23.9, 4.0), 0.0);
        let mut last = 0.0;
        for i in 0..=40 {
            let v = at(24.0 + 0.1 * i as f32, 4.0);
            assert!(v >= last && v - last < 0.08, "{i}: {last} {v}");
            last = v;
        }
        // Twice the fillet's radius: the fillet reads as the edge it rounds.
        assert!(last > 0.99, "{last}");
        // A tenth of the fillet's radius: a tenth of the turn.
        let weak = at(28.0, 0.2);
        assert!((weak - 0.1).abs() < 0.005, "{weak}");
        // From the back of a plate the fillet's outward side does not count.
        let back = bends.within(Vec3::new(28.0, -20.0, 20.0), -n, u32::MAX, 0.05);
        assert_eq!(back, 0.0);
        // Turned inside out (the normals inwards) the same surface is a hollow: no convex bend.
        let (p, idx): (Vec<Vec3>, Vec<u32>) = (
            (0..mesh.vertex_count())
                .filter_map(|i| mesh.position(i))
                .collect(),
            mesh.indices()
                .chunks(3)
                .flat_map(|t| [t[0], t[2], t[1]])
                .collect(),
        );
        let inward: Vec<Vec3> = (0..mesh.vertex_count())
            .filter_map(|i| mesh.normal(i).map(|n| -n))
            .collect();
        let hollow = Mesh::new(&p, &inward, &idx, 0).expect("hollow");
        assert!(hollow.bends().is_empty());
    }

    #[test]
    fn queries_match_brute_force() {
        let mesh = block(6.0, 12, true);
        let bends = mesh.bends();
        for i in 0..400u32 {
            let f = |k: f32| (i as f32 * k).fract();
            let p = Vec3::new(
                (f(0.754_877_7) - 0.5) * 62.0,
                (f(0.569_840_3) - 0.5) * 42.0,
                f(0.362_437_1) * 40.0,
            );
            let n = Vec3::new(f(0.31) - 0.5, f(0.57) - 0.5, f(0.83) - 0.5).normalize();
            let r = 0.5 + 6.0 * f(0.618_034);
            let brute = bends
                .bends
                .iter()
                .filter(|b| b.n.dot(n) > 0.0)
                .map(|b| closeness(triangle_distance2(p, &b.v), r) * turn(b.k, r))
                .fold(0.0f32, f32::max);
            assert_eq!(bends.within(p, n, u32::MAX, r), brute, "{i}");
        }
    }
}
