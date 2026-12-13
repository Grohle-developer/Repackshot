//! Smoke and steam (phase S6): a baked density grid as a heterogeneous participating medium.
//!
//! The grid is what [`rt_sim::gas`] baked: a box of `nx × ny × nz` voxels, each a byte that holds
//! `round(255 sqrt(d))` of a density `d` in `0..=1`, so the extinction of the medium at a point
//! is `σ_max` times the density, trilinearly interpolated between the voxel centres (grey, as the
//! uniform volumes' of S5; the albedo per channel and the Henyey–Greenstein `g` are the grid's).
//! Outside the voxel centres' hull the density falls to zero over half a voxel.
//!
//! **The majorant grid.** The box is cut in bricks of [`BRICK`] voxels; each brick keeps the
//! largest density of the voxels its trilinear lookups can read, which are the brick's own and
//! one voxel more on every side (a point in the brick reads the voxels `floor(x - ½)` and the
//! next, so up to one before the brick and one after). `σ̄ = σ_max · that` bounds the extinction
//! everywhere in the brick: that is what delta tracking needs ([`Grid::collide`]), and a brick
//! of zeros costs nothing.
//!
//! **The walk.** The ray is stepped from brick to brick by a 3D digital differential analyser
//! (J. Amanatides and A. Woo, "A Fast Voxel Traversal Algorithm for Ray Tracing", Eurographics
//! 1987) over the majorant grid. Inside each brick's segment a free flight is drawn at the brick's
//! majorant (E. Woodcock et al., 1965, written from the survey of J. Novák et al., "Monte Carlo
//! methods for volumetric light transport simulation", 2018): the exponential is memoryless, so a
//! fresh draw at the next brick is the same Poisson process. A tentative collision is real with
//! probability `σ(x) / σ̄`. **Ratio tracking** ([`Grid::transmittance`]) multiplies the estimate by
//! `1 - σ(x) / σ̄` at every tentative collision and is unbiased and never zero, which the shadow
//! rays of S5 use already.
//!
//! The arithmetic is IEEE `+ - * /`, `floor`, `min`, `max` and the deterministic [`crate::fmath`]
//! `ln`: the same bits on every architecture.

use super::volume::{clip_box, Draws};
use crate::color::Rgb;
use crate::fmath;
use crate::math::{Ray, Vec3};
use rt_sim::gas::{decode_density, unpack_frame};
use std::sync::Arc;

pub use rt_sim::gas::BRICK;

/// Most smoke grids of a scene (the extra ones of a file are ignored).
pub const MAX_GRIDS: usize = 2;
/// Most tentative collisions drawn for one grid along one segment (a safeguard).
const MAX_STEPS: u32 = 512;

/// One baked smoke or steam as the `SMOK` section holds it (units: millimetres).
#[derive(Clone, Debug, PartialEq)]
pub struct GridVolume {
    /// Reserved (0).
    pub flags: u32,
    /// The box the grid fills.
    pub min: Vec3,
    /// The far corner of the box.
    pub max: Vec3,
    /// Extinction per millimetre of a density of 1.
    pub sigma_max: f32,
    /// Single-scattering albedo per channel, 0 to 1.
    pub albedo: Rgb,
    /// Henyey–Greenstein anisotropy.
    pub g: f32,
    /// The density in the form [`rt_sim::gas::pack_frame`] makes.
    pub frame: Arc<Vec<u8>>,
}

/// The decoded grid and its majorants, ready to trace.
#[derive(Clone, Debug, PartialEq)]
pub struct Grid {
    min: Vec3,
    max: Vec3,
    sigma_max: f32,
    albedo: Rgb,
    g: f32,
    dims: [usize; 3],
    /// World size of one voxel, per axis.
    cell: [f32; 3],
    /// The density of every voxel, 0 to 1.
    density: Vec<f32>,
    /// Bricks along each axis.
    bricks: [usize; 3],
    /// The largest density a lookup in each brick can read.
    majorant: Vec<f32>,
}

#[inline]
fn comps(v: Vec3) -> [f32; 3] {
    [v.x, v.y, v.z]
}

impl Grid {
    /// The grid of a section, or `None` when it does nothing (not finite, no extinction, no box,
    /// or a frame that does not decode). The albedo and anisotropy are clamped as the uniform
    /// volumes' are.
    pub fn new(v: &GridVolume) -> Option<Grid> {
        let finite = comps(v.min)
            .iter()
            .chain(comps(v.max).iter())
            .chain([v.sigma_max, v.g, v.albedo.r, v.albedo.g, v.albedo.b].iter())
            .all(|x| x.is_finite());
        if !finite
            || v.sigma_max <= 0.0
            || !(v.max.x > v.min.x && v.max.y > v.min.y && v.max.z > v.min.z)
        {
            return None;
        }
        let frame = unpack_frame(&v.frame)?;
        let dims = frame.dims;
        let table: Vec<f32> = (0..=255u8).map(decode_density).collect();
        let density: Vec<f32> = frame.voxels.iter().map(|&b| table[b as usize]).collect();
        let size = [v.max.x - v.min.x, v.max.y - v.min.y, v.max.z - v.min.z];
        let cell = [
            size[0] / dims[0] as f32,
            size[1] / dims[1] as f32,
            size[2] / dims[2] as f32,
        ];
        let bricks = [
            dims[0].div_ceil(BRICK),
            dims[1].div_ceil(BRICK),
            dims[2].div_ceil(BRICK),
        ];
        let majorant = brick_majorants(&density, dims, bricks);
        Some(Grid {
            min: v.min,
            max: v.max,
            sigma_max: v.sigma_max,
            albedo: v.albedo.map(|a| a.clamp(0.0, 1.0)),
            g: v.g.clamp(-super::volume::MAX_G, super::volume::MAX_G),
            dims,
            cell,
            density,
            bricks,
            majorant,
        })
    }

    /// The albedo of the medium.
    pub fn albedo(&self) -> Rgb {
        self.albedo
    }

    /// The Henyey–Greenstein anisotropy.
    pub fn g(&self) -> f32 {
        self.g
    }

    /// The extinction per millimetre of a density of 1.
    pub fn sigma_max(&self) -> f32 {
        self.sigma_max
    }

    /// Voxels along each axis.
    pub fn dims(&self) -> [usize; 3] {
        self.dims
    }

    /// The majorant (a density, 0 to 1) of every brick, x fastest, and the bricks along each axis.
    pub fn majorants(&self) -> (&[f32], [usize; 3]) {
        (&self.majorant, self.bricks)
    }

    /// The density, 0 to 1, at `p` (millimetres): trilinear between voxel centres, zero beyond
    /// them. Zero outside the box.
    #[inline]
    pub fn lookup(&self, p: Vec3) -> f32 {
        let p = comps(p);
        let mn = comps(self.min);
        let mut i0 = [0i64; 3];
        let mut f = [0.0f32; 3];
        for k in 0..3 {
            let u = (p[k] - mn[k]) / self.cell[k] - 0.5;
            let fl = u.floor();
            i0[k] = fl as i64;
            f[k] = u - fl;
        }
        let at = |x: i64, y: i64, z: i64| -> f32 {
            if x < 0
                || y < 0
                || z < 0
                || x >= self.dims[0] as i64
                || y >= self.dims[1] as i64
                || z >= self.dims[2] as i64
            {
                0.0
            } else {
                self.density[x as usize + self.dims[0] * (y as usize + self.dims[1] * z as usize)]
            }
        };
        let (x, y, z) = (i0[0], i0[1], i0[2]);
        let c00 = at(x, y, z) + (at(x + 1, y, z) - at(x, y, z)) * f[0];
        let c10 = at(x, y + 1, z) + (at(x + 1, y + 1, z) - at(x, y + 1, z)) * f[0];
        let c01 = at(x, y, z + 1) + (at(x + 1, y, z + 1) - at(x, y, z + 1)) * f[0];
        let c11 = at(x, y + 1, z + 1) + (at(x + 1, y + 1, z + 1) - at(x, y + 1, z + 1)) * f[0];
        let c0 = c00 + (c10 - c00) * f[1];
        let c1 = c01 + (c11 - c01) * f[1];
        c0 + (c1 - c0) * f[2]
    }

    /// The extinction per millimetre at `p`.
    #[inline]
    pub fn sigma(&self, p: Vec3) -> f32 {
        self.sigma_max * self.lookup(p)
    }

    /// The majorant of the brick holding `p`, or `None` outside the box (a test hook).
    pub fn majorant_at(&self, p: Vec3) -> Option<f32> {
        let (p, mn) = (comps(p), comps(self.min));
        let mut idx = [0usize; 3];
        for k in 0..3 {
            let b = ((p[k] - mn[k]) / (self.cell[k] * BRICK as f32)).floor();
            if b < 0.0 || b >= self.bricks[k] as f32 {
                return None;
            }
            idx[k] = b as usize;
        }
        Some(self.majorant[idx[0] + self.bricks[0] * (idx[1] + self.bricks[1] * idx[2])])
    }

    /// Walks `ray` from `t0` to `t1` (inside the box) brick by brick and calls
    /// `f(start, end, σ̄)` for every brick segment, in order, until it returns false.
    fn walk(&self, ray: &Ray, t0: f32, t1: f32, mut f: impl FnMut(f32, f32, f32) -> bool) {
        let o = comps(ray.origin);
        let d = comps(ray.dir);
        let mn = comps(self.min);
        let mut idx = [0i64; 3];
        let mut step = [0i64; 3];
        let mut tmax = [f32::INFINITY; 3];
        let mut tdelta = [f32::INFINITY; 3];
        for k in 0..3 {
            let bw = self.cell[k] * BRICK as f32;
            let db = d[k] / bw;
            let pb = (o[k] + d[k] * t0 - mn[k]) / bw;
            let top = self.bricks[k] as i64 - 1;
            let i = (pb.floor() as i64).clamp(0, top);
            idx[k] = i;
            if db > 0.0 {
                step[k] = 1;
                tmax[k] = t0 + ((i + 1) as f32 - pb) / db;
                tdelta[k] = 1.0 / db;
            } else if db < 0.0 {
                step[k] = -1;
                tmax[k] = t0 + (i as f32 - pb) / db;
                tdelta[k] = -1.0 / db;
            }
        }
        let mut t = t0;
        loop {
            // The axis whose brick wall comes first (the lowest axis on a tie).
            let k = if tmax[0] <= tmax[1] && tmax[0] <= tmax[2] {
                0
            } else if tmax[1] <= tmax[2] {
                1
            } else {
                2
            };
            let end = tmax[k].min(t1);
            if end > t {
                let b = idx[0] as usize
                    + self.bricks[0] * (idx[1] as usize + self.bricks[1] * idx[2] as usize);
                if !f(t, end, self.sigma_max * self.majorant[b]) {
                    return;
                }
                t = end;
            }
            if t >= t1 {
                return;
            }
            idx[k] += step[k];
            if idx[k] < 0 || idx[k] >= self.bricks[k] as i64 {
                return;
            }
            tmax[k] += tdelta[k];
        }
    }

    /// The brick segments `(start, end, σ̄)` the ray crosses inside the box within `[lo, hi]`, in
    /// order (what the free flight and the transmittance walk).
    pub fn segments(&self, ray: &Ray, lo: f32, hi: f32) -> Vec<(f32, f32, f32)> {
        let mut out = Vec::new();
        if let Some((t0, t1)) = clip_box(self.min, self.max, ray, lo, hi) {
            self.walk(ray, t0, t1, |a, b, m| {
                out.push((a, b, m));
                true
            });
        }
        out
    }

    /// Delta tracking: the first real collision of `ray` within `[lo, hi]`, if any.
    pub fn collide(&self, ray: &Ray, lo: f32, hi: f32, draws: &mut Draws<'_>) -> Option<f32> {
        let (t0, t1) = clip_box(self.min, self.max, ray, lo, hi)?;
        let mut found = None;
        let mut steps = 0u32;
        self.walk(ray, t0, t1, |a, b, majorant| {
            if majorant <= 0.0 {
                return true;
            }
            let mut t = a;
            loop {
                steps += 1;
                if steps > MAX_STEPS {
                    return false;
                }
                let dt = -fmath::ln(1.0 - draws.next()) / majorant;
                if t + dt >= b {
                    return true;
                }
                t += dt;
                // Real with probability σ(x) / σ̄, null otherwise.
                if draws.next() * majorant < self.sigma(ray.at(t)) {
                    found = Some(t);
                    return false;
                }
            }
        });
        found
    }

    /// Ratio tracking: the transmittance of the part of `ray` inside the box within `[lo, hi]`.
    pub fn transmittance(&self, ray: &Ray, lo: f32, hi: f32, draws: &mut Draws<'_>) -> f32 {
        let Some((t0, t1)) = clip_box(self.min, self.max, ray, lo, hi) else {
            return 1.0;
        };
        let mut tr = 1.0f32;
        let mut steps = 0u32;
        self.walk(ray, t0, t1, |a, b, majorant| {
            if majorant <= 0.0 {
                return true;
            }
            let mut t = a;
            loop {
                steps += 1;
                if steps > MAX_STEPS {
                    return false;
                }
                let dt = -fmath::ln(1.0 - draws.next()) / majorant;
                if t + dt >= b {
                    return true;
                }
                t += dt;
                tr *= 1.0 - (self.sigma(ray.at(t)) / majorant).min(1.0);
                if tr < 1.0e-4 {
                    tr = 0.0;
                    return false;
                }
            }
        });
        tr
    }
}

/// The largest density in each brick's reach: its voxels and one more on every side.
fn brick_majorants(density: &[f32], dims: [usize; 3], bricks: [usize; 3]) -> Vec<f32> {
    let mut out = vec![0.0f32; bricks[0] * bricks[1] * bricks[2]];
    for bz in 0..bricks[2] {
        for by in 0..bricks[1] {
            for bx in 0..bricks[0] {
                let lo = |b: usize| (b * BRICK).saturating_sub(1);
                let hi = |b: usize, n: usize| ((b + 1) * BRICK).min(n - 1);
                let mut m = 0.0f32;
                for z in lo(bz)..=hi(bz, dims[2]) {
                    for y in lo(by)..=hi(by, dims[1]) {
                        for x in lo(bx)..=hi(bx, dims[0]) {
                            m = m.max(density[x + dims[0] * (y + dims[1] * z)]);
                        }
                    }
                }
                out[bx + bricks[0] * (by + bricks[1] * bz)] = m;
            }
        }
    }
    out
}
