//! The smooth surface of a liquid (S10): the same marching cubes as [`super::surface`] over a
//! field whose kernels follow the particles' neighbourhoods, after Yu and Turk, "Reconstructing
//! Surfaces of Particle-Based Fluids Using Anisotropic Kernels", ACM TOG 32(1), 2013, written from
//! the paper.
//!
//! **Why.** The isotropic field puts a round bump of the same size on every particle, so a flat
//! pool shows the lattice as a faint ripple (S7 ◆6) and a thin sheet is eaten. Here each particle
//! gets an ellipsoid instead: where its neighbours lie in a plane (the liquid's surface) the
//! ellipsoid is wide along the plane and thin across it, where they lie all round (inside, or a
//! splash's lone drop) it stays a sphere.
//!
//! **The recipe.** For particle `i`, over the neighbours `j` within [`NEIGHBOUR_RADIUS`] spacings
//! with weight `w = 1 − (r/R)³`: the weighted mean `x̄ᵢ` and the weighted covariance `Cᵢ`. Its
//! eigen-decomposition `C = Q Λ Qᵀ` (cyclic Jacobi, a fixed number of sweeps, `sqrt` the only
//! function: the same bits on every platform) gives the axes `σₖ = √λₖ`, the two smaller ones held
//! to at least `σ₁ / `[`MAX_STRETCH`] (a sheet never becomes a needle) and scaled to a geometric
//! mean of one: the ellipsoid `sₖ`, whose volume is the sphere's. A particle with fewer than
//! [`MIN_NEIGHBOURS`] neighbours (a lone drop) keeps a sphere. Every other particle is moved
//! [`LAMBDA`] of the way to `x̄ᵢ`, which takes the lattice's bumps out of the iso-surface.
//!
//! **The field** `φ(x) = Σ_j k(|Gⱼ (x − x'ⱼ)|²) / n₀`, with `k` the isotropic field's kernel
//! (`(1 − q²)³`), `n₀` its lattice sum and `G = Q diag(1 / (h sₖ)) Qᵀ`. As `s₁ s₂ s₃ = 1` every
//! particle still stands for the same share of the liquid (the paper's `det G` factor), and a
//! field of lattice interior is the isotropic one.
//!
//! Everything is `f32`, every sum in a fixed order (the neighbour grid is a counting sort), no
//! threads: the same particles give the same mesh, bit for bit.

use super::surface::{self, Field, SurfaceMesh};
use rt_core::math::Vec3;

/// How far a particle looks for the neighbours that shape its ellipsoid, in spacings (◆).
pub const NEIGHBOUR_RADIUS: f32 = 2.5;
/// Fewer neighbours than this (itself included) and a particle keeps a sphere (◆).
pub const MIN_NEIGHBOURS: usize = 12;
/// The most an ellipsoid's longest axis exceeds its shortest (◆).
pub const MAX_STRETCH: f32 = 4.0;
/// The share of the way to the neighbours' mean a particle is moved (◆).
pub const LAMBDA: f32 = 0.5;
/// The level of the smooth field (◆). Lower than the isotropic field's [`surface::ISO`]: moving
/// the particles to their neighbours' mean shaves the liquid, and this level gives part of it
/// back (a block of particles keeps 95 to 97 % of the volume they stand for, the isotropic
/// field 99 %; below 0.38 a flat lattice grows a second skin).
pub const ISO: f32 = 0.40;

const SWEEPS: usize = 6;

/// A symmetric 3 × 3 matrix `[xx, xy, xz, yy, yz, zz]` as eigenvalues (descending) and their unit
/// eigenvectors, by cyclic Jacobi rotations.
#[allow(clippy::needless_range_loop)]
fn eigen(c: [f32; 6]) -> ([f32; 3], [Vec3; 3]) {
    let mut a = [[c[0], c[1], c[2]], [c[1], c[3], c[4]], [c[2], c[4], c[5]]];
    // The eigenvectors as columns of `v`, starting as the identity.
    let mut v = [[1.0f32, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]];
    for _ in 0..SWEEPS {
        let off = a[0][1].abs() + a[0][2].abs() + a[1][2].abs();
        let diag = a[0][0].abs() + a[1][1].abs() + a[2][2].abs();
        if off == 0.0 || off <= diag * 1e-7 {
            break;
        }
        for (p, q) in [(0usize, 1usize), (0, 2), (1, 2)] {
            if a[p][q] == 0.0 {
                continue;
            }
            let theta = (a[q][q] - a[p][p]) / (2.0 * a[p][q]);
            let sign = if theta < 0.0 { -1.0 } else { 1.0 };
            let t = sign / (theta.abs() + (theta * theta + 1.0).sqrt());
            let cs = 1.0 / (t * t + 1.0).sqrt();
            let sn = t * cs;
            // A ← Jᵀ A J for the rotation in the (p, q) plane.
            for row in a.iter_mut() {
                let (akp, akq) = (row[p], row[q]);
                row[p] = cs * akp - sn * akq;
                row[q] = sn * akp + cs * akq;
            }
            for k in 0..3 {
                let (apk, aqk) = (a[p][k], a[q][k]);
                a[p][k] = cs * apk - sn * aqk;
                a[q][k] = sn * apk + cs * aqk;
            }
            for row in v.iter_mut() {
                let (vp, vq) = (row[p], row[q]);
                row[p] = cs * vp - sn * vq;
                row[q] = sn * vp + cs * vq;
            }
        }
    }
    let mut order = [0usize, 1, 2];
    // A fixed three-element sort, ties by index.
    for (i, j) in [(0usize, 1usize), (1, 2), (0, 1)] {
        if a[order[j]][order[j]] > a[order[i]][order[i]] {
            order.swap(i, j);
        }
    }
    let vals = [
        a[order[0]][order[0]],
        a[order[1]][order[1]],
        a[order[2]][order[2]],
    ];
    let vec = |k: usize| Vec3::new(v[0][order[k]], v[1][order[k]], v[2][order[k]]);
    (vals, [vec(0), vec(1), vec(2)])
}

/// A cube root that is the same on every platform (Newton's method from a bit-level start).
fn cbrt(x: f32) -> f32 {
    if x.is_nan() || x <= 0.0 {
        return 0.0;
    }
    let mut r = f32::from_bits(x.to_bits() / 3 + 0x2a55_5555);
    for _ in 0..8 {
        r = (2.0 * r + x / (r * r)) * (1.0 / 3.0);
    }
    r
}

/// The shape ratios squared (◆: the covariance's own shape is too round for a flat surface, whose
/// neighbours are only 1.8 to one), then scaled back to a product of one.
fn sharpen(s: [f32; 3]) -> [f32; 3] {
    let q = [s[0] * s[0], s[1] * s[1], s[2] * s[2]];
    let g = cbrt(q[0] * q[1] * q[2]);
    [q[0] / g, q[1] / g, q[2] / g]
}

/// One particle's kernel.
#[derive(Clone, Copy, Debug)]
pub struct Kernel {
    /// The centre (the particle, moved towards its neighbours' mean).
    pub centre: Vec3,
    /// The unit axes of the ellipsoid.
    pub axes: [Vec3; 3],
    /// The scale along each axis (a sphere is `[1, 1, 1]`); their product is one.
    pub scale: [f32; 3],
}

/// The cells of a uniform grid over the points, a counting sort: the points of cell `c` are
/// `order[start[c]..start[c + 1]]`, in index order.
struct Grid {
    lo: Vec3,
    cell: f32,
    dims: [usize; 3],
    start: Vec<u32>,
    order: Vec<u32>,
}

impl Grid {
    fn new(points: &[Vec3], mut cell: f32) -> Grid {
        let mut lo = points[0];
        let mut hi = points[0];
        for p in points {
            lo = lo.min(*p);
            hi = hi.max(*p);
        }
        let mut dims;
        loop {
            dims = [
                ((hi.x - lo.x) / cell) as usize + 1,
                ((hi.y - lo.y) / cell) as usize + 1,
                ((hi.z - lo.z) / cell) as usize + 1,
            ];
            if dims[0].saturating_mul(dims[1]).saturating_mul(dims[2]) <= 1 << 22 {
                break;
            }
            cell *= 1.25;
        }
        let cells = dims[0] * dims[1] * dims[2];
        let mut grid = Grid {
            lo,
            cell,
            dims,
            start: vec![0; cells + 1],
            order: vec![0; points.len()],
        };
        let keys: Vec<usize> = points.iter().map(|p| grid.key(*p)).collect();
        for &k in &keys {
            grid.start[k + 1] += 1;
        }
        for c in 0..cells {
            grid.start[c + 1] += grid.start[c];
        }
        let mut next = grid.start.clone();
        for (i, &k) in keys.iter().enumerate() {
            grid.order[next[k] as usize] = i as u32;
            next[k] += 1;
        }
        grid
    }

    fn coords(&self, p: Vec3) -> [usize; 3] {
        let g = (p - self.lo) * (1.0 / self.cell);
        let c = |v: f32, n: usize| (v.max(0.0) as usize).min(n - 1);
        [
            c(g.x, self.dims[0]),
            c(g.y, self.dims[1]),
            c(g.z, self.dims[2]),
        ]
    }

    fn key(&self, p: Vec3) -> usize {
        let [x, y, z] = self.coords(p);
        x + self.dims[0] * (y + self.dims[1] * z)
    }

    /// Calls `f(j, distance²)` for every point within `r` of `p`, in a fixed order. `r` is at
    /// most the grid's cell.
    fn near(&self, points: &[Vec3], p: Vec3, r: f32, mut f: impl FnMut(usize, f32)) {
        let [cx, cy, cz] = self.coords(p);
        let r2 = r * r;
        for z in cz.saturating_sub(1)..=(cz + 1).min(self.dims[2] - 1) {
            for y in cy.saturating_sub(1)..=(cy + 1).min(self.dims[1] - 1) {
                for x in cx.saturating_sub(1)..=(cx + 1).min(self.dims[0] - 1) {
                    let c = x + self.dims[0] * (y + self.dims[1] * z);
                    for &j in &self.order[self.start[c] as usize..self.start[c + 1] as usize] {
                        let d2 = (points[j as usize] - p).length_squared();
                        if d2 < r2 {
                            f(j as usize, d2);
                        }
                    }
                }
            }
        }
    }
}

/// The kernel of every particle of `spacing` mm.
pub fn kernels(points: &[Vec3], spacing: f32) -> Vec<Kernel> {
    if points.is_empty() {
        return Vec::new();
    }
    let reach = NEIGHBOUR_RADIUS * spacing;
    let grid = Grid::new(points, reach);
    let weight = |d2: f32| {
        let q = d2.sqrt() / reach;
        1.0 - q * q * q
    };
    let mut out = Vec::with_capacity(points.len());
    for &p in points {
        let mut count = 0usize;
        let mut sum_w = 0.0f32;
        let mut mean = Vec3::ZERO;
        grid.near(points, p, reach, |j, d2| {
            let w = weight(d2);
            count += 1;
            sum_w += w;
            mean += points[j] * w;
        });
        let sphere = Kernel {
            centre: p,
            axes: [
                Vec3::new(1.0, 0.0, 0.0),
                Vec3::new(0.0, 1.0, 0.0),
                Vec3::new(0.0, 0.0, 1.0),
            ],
            scale: [1.0; 3],
        };
        if count < MIN_NEIGHBOURS || sum_w.is_nan() || sum_w <= 0.0 {
            out.push(sphere);
            continue;
        }
        let mean = mean * (1.0 / sum_w);
        let mut c = [0.0f32; 6];
        grid.near(points, p, reach, |j, d2| {
            let w = weight(d2);
            let d = points[j] - mean;
            c[0] += w * d.x * d.x;
            c[1] += w * d.x * d.y;
            c[2] += w * d.x * d.z;
            c[3] += w * d.y * d.y;
            c[4] += w * d.y * d.z;
            c[5] += w * d.z * d.z;
        });
        for v in c.iter_mut() {
            *v /= sum_w;
        }
        let (lambda, axes) = eigen(c);
        let sigma = [
            lambda[0].max(0.0).sqrt(),
            lambda[1].max(0.0).sqrt(),
            lambda[2].max(0.0).sqrt(),
        ];
        if sigma[0].is_nan() || sigma[0] <= 0.0 {
            out.push(sphere);
            continue;
        }
        let floor = sigma[0] / MAX_STRETCH;
        let s = [sigma[0], sigma[1].max(floor), sigma[2].max(floor)];
        let gm = cbrt(s[0] * s[1] * s[2]);
        out.push(Kernel {
            centre: p + (mean - p) * LAMBDA,
            axes,
            scale: sharpen([s[0] / gm, s[1] / gm, s[2] / gm]),
        });
    }
    out
}

/// The smooth field of the particles of `spacing` mm, on the same kind of grid as
/// [`surface::particle_field`]. `None` without particles.
#[allow(clippy::needless_range_loop)]
pub fn field(points: &[Vec3], spacing: f32) -> Option<Field> {
    if points.is_empty() || !(spacing > 0.0 && spacing.is_finite()) {
        return None;
    }
    let ks = kernels(points, spacing);
    let h = surface::SURFACE_RADIUS * spacing;
    // The grid holds every ellipsoid: the longest reach any has.
    let mut lo = ks[0].centre;
    let mut hi = ks[0].centre;
    let mut longest = 1.0f32;
    for k in &ks {
        lo = lo.min(k.centre);
        hi = hi.max(k.centre);
        longest = longest.max(k.scale[0]).max(k.scale[1]).max(k.scale[2]);
    }
    let mut cell = surface::CELL * spacing;
    let margin = h * longest + 2.0 * cell;
    let (lo, hi) = (lo - Vec3::splat(margin), hi + Vec3::splat(margin));
    let size = hi - lo;
    let mut dims;
    loop {
        dims = [
            (size.x / cell) as usize + 2,
            (size.y / cell) as usize + 2,
            (size.z / cell) as usize + 2,
        ];
        if dims[0].saturating_mul(dims[1]).saturating_mul(dims[2]) <= surface::MAX_GRID_POINTS {
            break;
        }
        cell *= 1.25;
    }
    let mut f = Field::zeros(lo, cell, dims);
    let n0 = surface::lattice_sum(spacing, h);
    for k in &ks {
        // The box that holds this ellipsoid: along world axis `c` it reaches
        // `h √Σ (axisₘ[c] sₘ)²`.
        let g = (k.centre - lo) * (1.0 / cell);
        let centre = [g.x, g.y, g.z];
        let mut ranges = [(0usize, 0usize); 3];
        for (c, range) in ranges.iter_mut().enumerate() {
            let comp = |a: Vec3| [a.x, a.y, a.z][c];
            let mut e = 0.0f32;
            for m in 0..3 {
                let v = comp(k.axes[m]) * k.scale[m];
                e += v * v;
            }
            let r = (h * e.sqrt() / cell) as i64 + 1;
            let ci = centre[c] as i64;
            let clamp = |v: i64| v.clamp(0, dims[c] as i64 - 1) as usize;
            *range = (clamp(ci - r), clamp(ci + r + 1));
        }
        let inv = [
            1.0 / (h * k.scale[0]),
            1.0 / (h * k.scale[1]),
            1.0 / (h * k.scale[2]),
        ];
        for z in ranges[2].0..=ranges[2].1 {
            for y in ranges[1].0..=ranges[1].1 {
                let row = dims[0] * (y + dims[1] * z);
                for x in ranges[0].0..=ranges[0].1 {
                    let p = lo + Vec3::new(x as f32, y as f32, z as f32) * cell;
                    let d = p - k.centre;
                    let mut q2 = 0.0f32;
                    for m in 0..3 {
                        let t = d.dot(k.axes[m]) * inv[m];
                        q2 += t * t;
                    }
                    let w = surface::kernel(q2, 1.0);
                    if w > 0.0 {
                        f.values[row + x] += w / n0;
                    }
                }
            }
        }
    }
    Some(f)
}

/// The smooth surface of particles of `spacing` mm (empty without particles).
pub fn surface_smooth(points: &[Vec3], spacing: f32) -> SurfaceMesh {
    match field(points, spacing) {
        Some(f) => surface::march(&f, ISO),
        None => SurfaceMesh::default(),
    }
}
