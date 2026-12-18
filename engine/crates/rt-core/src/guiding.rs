//! K5: path guiding by an SD-tree, after T. Müller, M. Gross and J. Novák, "Practical Path Guiding
//! for Efficient Light-Transport Simulation", *Computer Graphics Forum* 36(4), EGSR 2017.
//! Implemented from the paper alone.
//!
//! **The structure** ([`GuideTree`]). A binary tree over the scene's bounds, each node split in
//! the middle of its box along x, y and z in turn; every leaf holds *directional quadtrees*
//! ([`DTree`]) over the square `[0, 1)²` that the sphere of directions maps onto by the cylindrical
//! map `u = (cos θ + 1) / 2`, `v = φ / 2π` (area-preserving: a density on the square is `4π` times
//! the density per steradian). Every node of a quadtree holds the energy of its four quadrants, and
//! a quadrant is a leaf or the root of four smaller ones; a direction is drawn by going down the
//! quadrants with probabilities proportional to their energies, and uniformly inside the last one.
//! Beyond the paper, a leaf holds one quadtree per *class of the surface's normal* (the axis it is
//! nearest to, and its sign: [`normal_class`]), so that the floor and the wall that share a box of
//! a room do not share a distribution that is half below each of them ([`Plan::normals`]).
//!
//! **Training** ([`Training`]). Before the image, paths are traced from the camera through a
//! coarse grid of the frame ([`Plan`]), in iterations that double their samples (1, 2, 4, …). An
//! iteration samples with the tree the previous one left, frozen, and records at every vertex it
//! could guide the radiance its path found along the direction it took, over the density of that
//! direction (a one-sample estimate of the radiance arriving through the quadrant, whatever drew
//! it). What it records is the light that came by the next vertex and beyond, times the cosine
//! with the normal ([`Plan::cosine`]): the light the direction found straight from a light that
//! next-event estimation samples (a lamp, the sky through a portal) is that estimation's to bring,
//! and is left out ([`Plan::direct`]). After the iteration every quadtree is rebuilt from its
//! records (a quadrant with more than [`RHO`] of its tree's energy is split, one with less is
//! merged), and a spatial leaf that gathered more than `SPLIT · √(2^k)` records is split in two,
//! recursively, the halves starting from a copy of its quadtrees. The image is then rendered with
//! the last tree, frozen.
//!
//! **The guide's share** ([`SHARES`]). The paper mixes the BSDF and the guide half and half
//! everywhere. Here every quadtree learns its own share (as the selection probability the
//! paper's authors learn later, but chosen, not descended to): each record also says what the
//! second moment of its sample would have been under each of [`SHARES`] (`g² / (p_s p)`, with `g`
//! its integrand, `p_s` the mixture of that share and `p` the density it was drawn with), and the
//! share with the least sum is kept. Where the guide does not help (a room whose indirect light is
//! even) the share falls to 0 and the vertex samples as without guiding.
//!
//! **Determinism.** Training is a function of the scene alone: the paths of an iteration are cut
//! in *chunks* (a row of the training grid each) whose records are added up in chunk order, with
//! the random numbers of (seed, training pixel, sample) only. A host may trace the chunks on any
//! number of threads ([`Parallel`]); the sums, and so the tree and every pixel, are the same bits.
//! No tile of the image takes part, so the image does not depend on tile order either.
//!
//! **Sampling** ([`Site`]). At a vertex whose BSDF has broad lobes (diffuse, multiple scattering,
//! specular lobes wider than [`crate::bsdf::NARROW_ALPHA`]; nothing that transmits), the next
//! direction comes from the BSDF with probability `α = 1 − share · s` (`s` the share of the broad
//! lobes in the BSDF's own sampling of `wo`) and from the quadtree of the vertex otherwise, the
//! choice made by the first of the BSDF's two numbers (rescaled), so that both keep the
//! stratification of the sample; its density, wherever it came from, is the mixture's,
//! `α p_bsdf + (1 − α) p_guide`, and so is the density multiple importance sampling weighs every
//! light sample and every light found against (the portals' too: they are the environment's light
//! samples). A quadtree without energy or without a share, and every vertex without broad lobes,
//! samples the BSDF alone, exactly as without guiding.
//!
//! **Memory.** `RNDR.guide_memory_mb` (0: [`DEFAULT_MEMORY_MB`]) caps the tree: no spatial split
//! past it, and quadtrees that would exceed it are rebuilt coarser (a larger `ρ`).

use crate::bsdf::{Bsdf, BsdfSample, Lobes};
use crate::color::Rgb;
use crate::fmath;
use crate::integrator::{BvhTracer, Prepared};
use crate::math::{Frame, Vec3};
use crate::sampler::{PixelSampler, DIM_CAMERA};
use crate::scene::Scene;
use crate::simd::Isa;

/// `RNDR.guiding` bit 0: the scene is rendered with path guiding.
pub const GUIDING_ON: u32 = 1;
/// The memory budget of the tree when `RNDR.guide_memory_mb` is 0, MiB.
pub const DEFAULT_MEMORY_MB: u32 = 16;
/// The largest budget honoured, MiB.
pub const MAX_MEMORY_MB: u32 = 1024;
/// Pixels of the training grid at most: the frame is cut in cells of `stride × stride` pixels so
/// that there are no more of them (a 160 × 120 image trains on cells of 2 × 2, a 1920 × 1080 one
/// on cells of 16 × 16): the training costs the same whatever the image's size.
pub const TRAINING_PIXELS: u32 = 8192;
/// Training iterations (samples per training pixel 1, 2, 4, …, `2^(ITERATIONS − 1)`).
pub const ITERATIONS: u32 = 5;
/// A quadrant with more than this share of its tree's energy is split.
pub const RHO: f32 = 0.01;
/// Deepest quadrant of a directional tree (the root's quadrants are at depth 1).
pub const MAX_DEPTH: u32 = 20;
/// A spatial leaf that gathered more than `SPLIT · √(2^k)` records in iteration `k` is split.
pub const SPLIT: f32 = 1000.0;
/// Deepest spatial node.
pub const MAX_SPATIAL_DEPTH: u32 = 48;
/// The guide's share of the sampling at a vertex whose lobes are all broad (the BSDF keeps the
/// rest, and all of what its narrow lobes take) when the shares are not learned ([`Plan::learn`]).
pub const GUIDE_SHARE: f32 = 0.5;
/// Depth of the uniform quadtree training starts from.
const INITIAL_DEPTH: u32 = 3;
/// Most vertices of a path that record their radiance.
pub const MAX_RECORDED: usize = 32;
/// Bytes of a directional node and of a spatial node, for the budget.
const DNODE_BYTES: usize = std::mem::size_of::<DNode>();
const SNODE_BYTES: usize = std::mem::size_of::<SNode>();
/// Largest `f32` below one.
const ONE_MINUS: f32 = 0.999_999_94;
/// `1 / 4π`.
const INV_4PI: f32 = 0.25 * fmath::FRAC_1_PI;

/// The direction of the point `(u, v)` of the square (the cylindrical map, area-preserving).
pub fn to_direction(u: f32, v: f32) -> Vec3 {
    let z = 2.0 * u - 1.0;
    let r = (1.0 - z * z).max(0.0).sqrt();
    let (s, c) = fmath::sin_cos(fmath::TAU * v);
    Vec3::new(r * c, r * s, z)
}

/// The point of the square of the unit direction `d` ([`to_direction`]'s inverse).
pub fn to_square(d: Vec3) -> (f32, f32) {
    let u = ((d.z.clamp(-1.0, 1.0) + 1.0) * 0.5).clamp(0.0, ONE_MINUS);
    let mut v = fmath::atan2(d.y, d.x) * (1.0 / fmath::TAU);
    if v < 0.0 {
        v += 1.0;
    }
    (u, v.clamp(0.0, ONE_MINUS))
}

/// A node of a directional quadtree: the energy of its four quadrants (`i = qx + 2 qy`, `qx` the
/// right half in `u`, `qy` the upper half in `v`) and, per quadrant, the node that splits it (0:
/// a leaf; the root is never a child).
#[derive(Clone, Copy, Debug, PartialEq)]
struct DNode {
    sum: [f32; 4],
    child: [u32; 4],
}

impl DNode {
    const EMPTY: DNode = DNode {
        sum: [0.0; 4],
        child: [0; 4],
    };

    #[inline]
    fn total(&self) -> f32 {
        (self.sum[0] + self.sum[1]) + (self.sum[2] + self.sum[3])
    }
}

/// The quadrant of `(x, y)` (each in `[0, 1)`) and the point in its own square.
#[inline]
fn quadrant(x: f32, y: f32) -> (usize, f32, f32) {
    let qx = usize::from(x >= 0.5);
    let qy = usize::from(y >= 0.5);
    (
        qx + 2 * qy,
        (2.0 * x - qx as f32).clamp(0.0, ONE_MINUS),
        (2.0 * y - qy as f32).clamp(0.0, ONE_MINUS),
    )
}

/// A directional quadtree: a distribution of directions over the square of [`to_square`].
#[derive(Clone, Debug, PartialEq)]
pub struct DTree {
    nodes: Vec<DNode>,
}

impl DTree {
    /// A tree split uniformly down to `depth` (at least 1), with no energy.
    pub fn uniform(depth: u32) -> DTree {
        let mut nodes = vec![DNode::EMPTY];
        let mut level = vec![0usize];
        for _ in 1..depth.max(1) {
            let mut next = Vec::with_capacity(level.len() * 4);
            for &n in &level {
                for i in 0..4 {
                    let c = nodes.len();
                    nodes.push(DNode::EMPTY);
                    nodes[n].child[i] = c as u32;
                    next.push(c);
                }
            }
            level = next;
        }
        DTree { nodes }
    }

    /// Its nodes.
    pub fn node_count(&self) -> usize {
        self.nodes.len()
    }

    /// Bytes it takes.
    pub fn bytes(&self) -> usize {
        self.nodes.len() * DNODE_BYTES + std::mem::size_of::<DTree>()
    }

    /// The energy of the whole sphere (0: nothing to guide by).
    pub fn total(&self) -> f32 {
        self.nodes[0].total()
    }

    /// The slot (`node · 4 + quadrant`) of the leaf quadrant holding `(u, v)`.
    pub fn slot(&self, (u, v): (f32, f32)) -> u32 {
        let (mut x, mut y, mut n) = (u, v, 0usize);
        loop {
            let (i, nx, ny) = quadrant(x, y);
            let c = self.nodes[n].child[i];
            if c == 0 {
                return (n * 4 + i) as u32;
            }
            (x, y, n) = (nx, ny, c as usize);
        }
    }

    /// The density at `(u, v)` on the square (integrates to one over it; 0 without energy).
    pub fn pdf(&self, (u, v): (f32, f32)) -> f32 {
        let (mut x, mut y, mut n) = (u, v, 0usize);
        let mut p = 1.0f32;
        loop {
            let node = &self.nodes[n];
            let total = node.total();
            if total.is_nan() || total <= 0.0 {
                return 0.0;
            }
            let (i, nx, ny) = quadrant(x, y);
            p *= 4.0 * node.sum[i] / total;
            let c = node.child[i];
            if c == 0 || p.is_nan() || p <= 0.0 {
                return p;
            }
            (x, y, n) = (nx, ny, c as usize);
        }
    }

    /// A point of the square drawn from the distribution with the two numbers `u` (each in
    /// `[0, 1)`): the column of each level by the first, the row by the second, both rescaled
    /// into what they chose. Only for a tree with energy.
    pub fn sample(&self, u: (f32, f32)) -> (f32, f32) {
        let (mut u0, mut u1) = u;
        let (mut ox, mut oy, mut size) = (0.0f32, 0.0f32, 1.0f32);
        let mut n = 0usize;
        loop {
            let s = self.nodes[n].sum;
            let (left, right) = (s[0] + s[2], s[1] + s[3]);
            let pl = left / (left + right);
            let qx = if u0 < pl {
                u0 /= pl;
                0
            } else {
                u0 = (u0 - pl) / (1.0 - pl);
                1
            };
            let (bottom, top) = if qx == 0 { (s[0], s[2]) } else { (s[1], s[3]) };
            let pb = bottom / (bottom + top);
            let qy = if u1 < pb {
                u1 /= pb;
                0
            } else {
                u1 = (u1 - pb) / (1.0 - pb);
                1
            };
            u0 = u0.clamp(0.0, ONE_MINUS);
            u1 = u1.clamp(0.0, ONE_MINUS);
            size *= 0.5;
            ox += qx as f32 * size;
            oy += qy as f32 * size;
            let c = self.nodes[n].child[qx + 2 * qy];
            if c == 0 {
                return (
                    (ox + u0 * size).clamp(0.0, ONE_MINUS),
                    (oy + u1 * size).clamp(0.0, ONE_MINUS),
                );
            }
            n = c as usize;
        }
    }

    /// The tree the energies `acc` (per slot, deposited in this tree's leaf quadrants) describe:
    /// every quadrant with more than `rho` of the total is split (its four parts take the energies
    /// of this tree's split, or a quarter each where this tree had a leaf), down to `max_depth`;
    /// the rest are leaves. No energy at all gives a root without energy (nothing to guide by).
    pub fn rebuild(&self, acc: &[f32], rho: f32, max_depth: u32) -> DTree {
        // The energy of every quadrant, from the leaves up (children come after their parents).
        let mut energy = vec![[0.0f32; 4]; self.nodes.len()];
        for n in (0..self.nodes.len()).rev() {
            for i in 0..4 {
                let c = self.nodes[n].child[i] as usize;
                energy[n][i] = if c == 0 {
                    let a = acc.get(n * 4 + i).copied().unwrap_or(0.0);
                    if a.is_finite() && a > 0.0 {
                        a
                    } else {
                        0.0
                    }
                } else {
                    let e = energy[c];
                    (e[0] + e[1]) + (e[2] + e[3])
                };
            }
        }
        let total = {
            let e = energy[0];
            (e[0] + e[1]) + (e[2] + e[3])
        };
        if !(total > 0.0 && total.is_finite()) {
            return DTree {
                nodes: vec![DNode::EMPTY],
            };
        }
        let mut out = DTree {
            nodes: vec![DNode {
                sum: energy[0],
                child: [0; 4],
            }],
        };
        // Depth first, in a fixed order.
        let mut stack: Vec<(usize, Option<usize>, u32)> = vec![(0, Some(0), 1)];
        while let Some((at, old, depth)) = stack.pop() {
            for i in 0..4 {
                let e = out.nodes[at].sum[i];
                let share = e / total;
                if depth >= max_depth || share.is_nan() || share <= rho {
                    continue;
                }
                let from = old
                    .map(|o| self.nodes[o].child[i] as usize)
                    .filter(|&c| c != 0);
                let sum = match from {
                    Some(c) => energy[c],
                    None => [e * 0.25; 4],
                };
                let c = out.nodes.len();
                out.nodes.push(DNode { sum, child: [0; 4] });
                out.nodes[at].child[i] = c as u32;
                stack.push((c, from, depth + 1));
            }
        }
        out
    }
}

/// A node of the spatial tree: split (its children at `child` and `child + 1`, the lower and the
/// upper half along `depth % 3`) or a leaf (`child` 0) whose quadtree is `leaf`.
#[derive(Clone, Copy, Debug, PartialEq)]
struct SNode {
    child: u32,
    leaf: u32,
    depth: u32,
}

/// The guide: the spatial tree and the quadtrees of its leaves (see the module).
#[derive(Clone, Debug, PartialEq)]
pub struct GuideTree {
    lo: Vec3,
    hi: Vec3,
    nodes: Vec<SNode>,
    /// The quadtrees, [`GuideTree::classes`] per spatial leaf.
    trees: Vec<DTree>,
    /// Quadtrees per leaf: 1, or one per class of the surface's normal ([`normal_class`]).
    classes: u32,
    /// Per quadtree, the guide's share of the sampling where every lobe is broad: learned by the
    /// training among [`SHARES`] ([`Plan::learn`]), or [`Plan::share`].
    shares: Vec<f32>,
}

/// The guide's shares of the sampling the training chooses among, per quadtree: the one whose
/// estimator has the least second moment on the iteration's records.
pub const SHARES: [f32; 4] = [0.0, 0.25, 0.5, 0.75];

/// The class of the normal `n` (facing the side the ray came from) among six: the axis it is
/// nearest to and its sign (`2 · axis + negative`).
#[inline]
pub fn normal_class(n: Vec3) -> u32 {
    let a = n.abs();
    let axis = if a.x >= a.y && a.x >= a.z {
        0
    } else if a.y >= a.z {
        1
    } else {
        2
    };
    2 * axis + u32::from(n[axis as usize] < 0.0)
}

/// `v` with component `axis` set to `x`.
#[inline]
fn with_axis(v: Vec3, axis: u32, x: f32) -> Vec3 {
    match axis {
        0 => Vec3::new(x, v.y, v.z),
        1 => Vec3::new(v.x, x, v.z),
        _ => Vec3::new(v.x, v.y, x),
    }
}

impl GuideTree {
    /// One leaf over `scene`'s bounds (a little larger; a unit box for an empty scene) holding
    /// `tree`.
    fn root(scene: &Scene, tree: DTree, plan: &Plan) -> GuideTree {
        let b = scene.geometry.bounds();
        let (lo, hi) = if b.is_empty() || !(b.min.is_finite() && b.max.is_finite()) {
            (Vec3::new(-1.0, -1.0, -1.0), Vec3::new(1.0, 1.0, 1.0))
        } else {
            let pad = (b.max - b.min) * 0.01 + Vec3::new(1.0e-3, 1.0e-3, 1.0e-3);
            (b.min - pad, b.max + pad)
        };
        GuideTree {
            lo,
            hi,
            nodes: vec![SNode {
                child: 0,
                leaf: 0,
                depth: 0,
            }],
            trees: vec![tree; if plan.normals { 6 } else { 1 }],
            classes: if plan.normals { 6 } else { 1 },
            shares: vec![plan.share.clamp(0.0, 1.0); if plan.normals { 6 } else { 1 }],
        }
    }

    /// The quadtree of a vertex at `p` whose normal (facing the ray) is `n`.
    #[inline]
    pub fn index_of(&self, p: Vec3, n: Vec3) -> usize {
        if self.classes == 1 {
            self.leaf_of(p)
        } else {
            self.leaf_of(p) * self.classes as usize + normal_class(n) as usize
        }
    }

    /// The leaf holding `p` (a point outside the bounds: the nearest leaf along each split).
    pub fn leaf_of(&self, p: Vec3) -> usize {
        let (mut lo, mut hi, mut n) = (self.lo, self.hi, 0usize);
        loop {
            let node = self.nodes[n];
            if node.child == 0 {
                return node.leaf as usize;
            }
            let axis = node.depth % 3;
            let mid = 0.5 * (lo[axis as usize] + hi[axis as usize]);
            if p[axis as usize] < mid {
                hi = with_axis(hi, axis, mid);
                n = node.child as usize;
            } else {
                lo = with_axis(lo, axis, mid);
                n = node.child as usize + 1;
            }
        }
    }

    /// The quadtree `index` ([`GuideTree::index_of`]).
    pub fn tree(&self, index: usize) -> &DTree {
        &self.trees[index]
    }

    /// Spatial leaves.
    pub fn leaves(&self) -> usize {
        self.trees.len() / self.classes as usize
    }

    /// Bytes the guide takes (its nodes, its quadtrees).
    pub fn bytes(&self) -> usize {
        std::mem::size_of::<GuideTree>()
            + self.nodes.len() * SNODE_BYTES
            + self.trees.iter().map(DTree::bytes).sum::<usize>()
            + self.shares.len() * std::mem::size_of::<f32>()
    }

    /// The density per steradian of the quadtree of a vertex at `p` (normal `n`) at the world
    /// direction `w`, whatever its share (0 without energy).
    pub fn pdf_at(&self, p: Vec3, n: Vec3, w: Vec3) -> f32 {
        self.trees[self.index_of(p, n)].pdf(to_square(w)) * INV_4PI
    }

    /// How many quadtrees with energy took each of [`SHARES`] (with [`Plan::learn`]; else all
    /// count as the nearest one).
    pub fn share_counts(&self) -> [usize; 4] {
        let mut counts = [0usize; 4];
        for (t, &s) in self.trees.iter().zip(&self.shares) {
            if t.total() > 0.0 {
                let k = SHARES
                    .iter()
                    .enumerate()
                    .min_by(|a, b| (a.1 - s).abs().total_cmp(&(b.1 - s).abs()))
                    .map_or(0, |(k, _)| k);
                counts[k] += 1;
            }
        }
        counts
    }

    /// The guide's share of quadtree `index`.
    pub fn share(&self, index: usize) -> f32 {
        self.shares[index]
    }

    /// Where the guide samples at a vertex at `p` (normal `n`, facing the ray) whose BSDF is
    /// `bsdf` (`wo` in its local frame):
    /// `None` when it has no broad lobe there or the leaf's quadtree has no energy (the BSDF alone
    /// samples then).
    pub(crate) fn site(&self, p: Vec3, n: Vec3, bsdf: &Bsdf, wo: Vec3) -> Option<Site<'_>> {
        // The quadtree's own share first: most of a room's take none, and the BSDF's lobes are
        // not weighed for them.
        let index = self.index_of(p, n);
        let own = self.shares[index];
        let tree = &self.trees[index];
        if own <= 0.0 || tree.total().is_nan() || tree.total() <= 0.0 {
            return None;
        }
        let share = bsdf.broad_share(wo);
        if share.is_nan() || share <= 0.0 {
            return None;
        }
        let guide = own * share.min(1.0);
        (guide > 0.0).then_some(Site {
            tree,
            alpha: 1.0 - guide,
        })
    }
}

/// A vertex the guide samples at: the quadtree of its leaf and the BSDF's share of the mixture.
#[derive(Clone, Copy, Debug)]
pub(crate) struct Site<'a> {
    tree: &'a DTree,
    /// The probability of sampling the BSDF (the guide takes the rest).
    pub(crate) alpha: f32,
}

impl Site<'_> {
    /// The guide's density at the world direction `w`, per steradian.
    #[inline]
    pub(crate) fn pdf(&self, w: Vec3) -> f32 {
        self.tree.pdf(to_square(w)) * INV_4PI
    }

    /// The mixture's density at the world direction `w` whose BSDF density is `p_bsdf`.
    #[inline]
    pub(crate) fn mix(&self, p_bsdf: f32, w: Vec3) -> f32 {
        self.alpha * p_bsdf + (1.0 - self.alpha) * self.pdf(w)
    }

    /// The next direction: from the BSDF with probability `alpha`, from the guide otherwise, decided
    /// by the first of the two numbers `u` and drawn by them (the first rescaled into its part). The
    /// sample's weight and density are the mixture's (a straight sample, which only the BSDF draws,
    /// keeps its weight over `alpha`); the second number is the BSDF's own density there.
    pub(crate) fn sample(
        &self,
        bsdf: &Bsdf,
        frame: &Frame,
        wo: Vec3,
        u: (f32, f32),
    ) -> Option<(BsdfSample, f32)> {
        if u.0 < self.alpha {
            let bs = bsdf.sample(wo, ((u.0 / self.alpha).min(ONE_MINUS), u.1))?;
            if bs.straight {
                return Some((
                    BsdfSample {
                        weight: bs.weight * (1.0 / self.alpha),
                        pdf: bs.pdf * self.alpha,
                        ..bs
                    },
                    bs.pdf,
                ));
            }
            let w = frame.to_world(bs.wi).normalize();
            let p = self.mix(bs.pdf, w);
            if !(p > 0.0 && p.is_finite()) {
                return None;
            }
            return Some((
                BsdfSample {
                    weight: bs.weight * (bs.pdf / p),
                    pdf: p,
                    ..bs
                },
                bs.pdf,
            ));
        }
        let ug = (
            ((u.0 - self.alpha) / (1.0 - self.alpha)).clamp(0.0, ONE_MINUS),
            u.1,
        );
        let w = to_direction_checked(self.tree.sample(ug))?;
        let wi = frame.to_local(w);
        let f = bsdf.eval(wo, wi, Lobes::All);
        let p_bsdf = bsdf.pdf(wo, wi);
        let p = self.alpha * p_bsdf + (1.0 - self.alpha) * self.tree.pdf(to_square(w)) * INV_4PI;
        if !(p > 0.0 && p.is_finite()) || f.r.max(f.g).max(f.b) <= 0.0 {
            return None;
        }
        Some((
            BsdfSample {
                wi,
                weight: f * (wi.z.abs() / p),
                pdf: p,
                straight: false,
                narrow: false,
            },
            p_bsdf,
        ))
    }
}

/// [`to_direction`] of a sampled point, normalised (`None` if it is not finite).
#[inline]
fn to_direction_checked((u, v): (f32, f32)) -> Option<Vec3> {
    let d = to_direction(u, v);
    let l = d.length_squared();
    (l > 0.5 && l.is_finite()).then(|| d.normalize())
}

/// What a path tells the training: per vertex that recorded, its leaf, its quadrant, the path's
/// throughput after its sample, the light the path had gathered then and the sample's density.
#[derive(Clone, Copy, Debug)]
struct Vertex {
    leaf: u32,
    slot: u32,
    weight: Rgb,
    before: Rgb,
    /// The light its ray found straight (by its own BSDF sample, through straight events only)
    /// of what next-event estimation samples: left out of its radiance.
    excluded: Rgb,
    /// What its radiance is multiplied by: the cosine with the normal ([`Plan::cosine`]) over the
    /// sample's density.
    scale: f32,
    /// For the guide's share: the luminance of `f · |cos|` in its direction, the BSDF's density
    /// there, the guide's and the density it was drawn with.
    fcos: f32,
    pb: f32,
    pg: f32,
    pdf: f32,
}

/// The vertices of one training path, and the records of the chunk they go to.
#[derive(Clone, Debug)]
pub struct PathRecord {
    vertices: Vec<Vertex>,
    out: Records,
    /// The ray under way left the last vertex recorded (only straight events since).
    armed: bool,
    /// Its radiance keeps the light found straight ([`Plan::direct`]).
    direct: bool,
    /// Its radiance is weighed by the cosine with the normal ([`Plan::cosine`]).
    cosine: bool,
}

impl PathRecord {
    fn new(plan: &Plan) -> PathRecord {
        PathRecord {
            vertices: Vec::with_capacity(MAX_RECORDED),
            out: Records::default(),
            armed: false,
            direct: plan.direct,
            cosine: plan.cosine,
        }
    }

    /// A vertex sampled the ray under way: `recorded` says whether it is the last one recorded.
    #[inline]
    pub(crate) fn arm(&mut self, recorded: bool) {
        self.armed = recorded;
    }

    /// The ray under way found `c` of a light next-event estimation samples (weighted against
    /// it): it is direct light of the vertex it left, which the guide is not trained on (unless
    /// [`Plan::direct`]).
    #[inline]
    pub(crate) fn exclude(&mut self, c: Rgb) {
        if self.armed && !self.direct {
            if let Some(v) = self.vertices.last_mut() {
                v.excluded += c;
            }
        }
    }

    /// A vertex at `p` that sampled the world direction `w` with density `pdf`, after which the
    /// throughput is `weight` (before Russian roulette) and the path's light `before`.
    #[allow(clippy::too_many_arguments)]
    pub(crate) fn push(
        &mut self,
        guide: &GuideTree,
        p: Vec3,
        n: Vec3,
        w: Vec3,
        weight: Rgb,
        before: Rgb,
        sampled: (f32, f32, f32, f32),
    ) {
        let (pdf, pb, pg, fcos) = sampled;
        if self.vertices.len() >= MAX_RECORDED || !(pdf > 0.0 && pdf.is_finite()) {
            return;
        }
        let leaf = guide.index_of(p, n);
        let slot = guide.trees[leaf].slot(to_square(w));
        let cos = if self.cosine { n.dot(w).abs() } else { 1.0 };
        self.vertices.push(Vertex {
            leaf: leaf as u32,
            slot,
            weight,
            before,
            excluded: Rgb::BLACK,
            scale: cos / pdf,
            fcos,
            pb,
            pg,
            pdf,
        });
    }

    /// The path ended with the light `sum`: every vertex records the radiance that arrived along
    /// its direction (what the path gathered after it over its throughput, channel by channel),
    /// in luminance, over its density.
    pub(crate) fn close(&mut self, sum: Rgb) {
        self.armed = false;
        for v in self.vertices.drain(..) {
            let part = |s: f32, b: f32, x: f32, w: f32| {
                if w > 0.0 && w.is_finite() {
                    ((s - b - x) / w).max(0.0)
                } else {
                    0.0
                }
            };
            let radiance = Rgb::new(
                part(sum.r, v.before.r, v.excluded.r, v.weight.r),
                part(sum.g, v.before.g, v.excluded.g, v.weight.g),
                part(sum.b, v.before.b, v.excluded.b, v.weight.b),
            );
            let l = radiance.luminance();
            let value = l * v.scale;
            let value = if value.is_finite() && value > 0.0 {
                value
            } else {
                0.0
            };
            // The second moment of each share's estimator, from this sample of the mixture it
            // was drawn from: `g² / (p_s · p)` with `g` the integrand.
            let g = l * v.fcos;
            let mut moments = [0.0f32; 4];
            if g.is_finite() && g > 0.0 {
                for (m, &s) in moments.iter_mut().zip(&SHARES) {
                    let ps = (1.0 - s) * v.pb + s * v.pg;
                    let x = g * g / (ps * v.pdf);
                    *m = if x.is_finite() { x } else { f32::MAX };
                }
            }
            self.out.items.push(Record {
                index: v.leaf,
                slot: v.slot,
                value,
                moments,
            });
        }
    }
}

/// What a vertex records: its quadtree, its slot, its value and the second moments of the shares.
#[derive(Clone, Copy, Debug, PartialEq)]
struct Record {
    index: u32,
    slot: u32,
    value: f32,
    moments: [f32; 4],
}

/// The records of one chunk of a training iteration, in path order: per vertex its quadtree, its
/// slot, its value and the moments of the shares; and the rays the chunk cast.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Records {
    items: Vec<Record>,
    /// Rays the chunk cast.
    pub rays: u64,
}

impl Records {
    /// Vertices recorded.
    pub fn len(&self) -> usize {
        self.items.len()
    }

    /// True when nothing was recorded.
    pub fn is_empty(&self) -> bool {
        self.items.is_empty()
    }
}

/// How a scene trains: the grid, the iterations and the thresholds (the defaults by
/// [`Plan::of`]; a measurement may change them).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Plan {
    /// Pixels per side of a training cell.
    pub stride: u32,
    /// The training grid.
    pub width: u32,
    /// The training grid.
    pub height: u32,
    /// Iterations.
    pub iterations: u32,
    /// The tree's memory budget, bytes.
    pub budget: usize,
    /// The spatial split's constant ([`SPLIT`]).
    pub split: f32,
    /// The quadtrees' split threshold ([`RHO`]).
    pub rho: f32,
    /// The guide's share of the sampling at a vertex whose lobes are all broad ([`GUIDE_SHARE`]).
    pub share: f32,
    /// The guide learns the light next-event estimation brings too (the direct light its ray
    /// finds straight); off, only what comes by later vertices and what no light sample finds.
    pub direct: bool,
    /// Every spatial leaf holds one quadtree per class of the surface's normal
    /// ([`normal_class`]); off, one for all.
    pub normals: bool,
    /// The guide learns the radiance times the cosine with the surface's normal (what a diffuse
    /// surface reflects of it); off, the radiance alone.
    pub cosine: bool,
    /// Every quadtree learns its own share among [`SHARES`]; off, [`Plan::share`] everywhere.
    pub learn: bool,
}

impl Plan {
    /// The plan of `scene`.
    pub fn of(scene: &Scene) -> Plan {
        Plan::with_pixels(scene, TRAINING_PIXELS)
    }

    /// The plan of `scene` with a training grid of at most `pixels` cells.
    pub fn with_pixels(scene: &Scene, pixels: u32) -> Plan {
        let (w, h) = (scene.render.width.max(1), scene.render.height.max(1));
        let mut stride = 1u32;
        while u64::from(w.div_ceil(stride)) * u64::from(h.div_ceil(stride))
            > u64::from(pixels.max(1))
        {
            stride += 1;
        }
        Plan {
            stride,
            width: w.div_ceil(stride),
            height: h.div_ceil(stride),
            iterations: ITERATIONS,
            budget: memory_budget(scene),
            split: SPLIT,
            rho: RHO,
            share: GUIDE_SHARE,
            direct: false,
            normals: true,
            cosine: true,
            learn: true,
        }
    }

    /// Training paths of all the iterations.
    pub fn paths(&self) -> u64 {
        u64::from(self.width) * u64::from(self.height) * ((1u64 << self.iterations) - 1)
    }
}

/// The memory budget of `scene`'s guide, bytes.
pub fn memory_budget(scene: &Scene) -> usize {
    let mb = match scene.render.guide_memory_mb {
        0 => DEFAULT_MEMORY_MB,
        n => n.min(MAX_MEMORY_MB),
    };
    mb as usize * 1024 * 1024
}

/// True when `scene` asks for path guiding.
pub fn wanted(scene: &Scene) -> bool {
    scene.render.guiding & GUIDING_ON != 0
}

/// The seed of the training's random numbers: apart from the image's.
fn training_seed(scene: &Scene) -> u32 {
    scene.render.seed ^ 0x6b5f_7a31
}

/// A host's threads: runs `job(0)`, …, `job(count − 1)` on any threads in any order and gives back
/// their results in index order.
pub trait Parallel {
    /// Runs the jobs.
    fn run(&self, count: u32, job: &(dyn Fn(u32) -> Records + Sync)) -> Vec<Records>;
}

/// One thread, in order.
#[derive(Clone, Copy, Debug, Default)]
pub struct Serial;

impl Parallel for Serial {
    fn run(&self, count: u32, job: &(dyn Fn(u32) -> Records + Sync)) -> Vec<Records> {
        (0..count).map(job).collect()
    }
}

/// The training of a guide (see the module): iteration by iteration, the chunks of each traced by
/// [`Training::trace`] (on any thread) and added by [`Training::add`] in chunk order, then
/// [`Training::end_iteration`].
#[derive(Clone, Debug)]
pub struct Training {
    tree: GuideTree,
    acc: Vec<Vec<f32>>,
    /// Per quadtree, the second moments of the shares ([`SHARES`]).
    moments: Vec<[f32; 4]>,
    counts: Vec<u32>,
    iteration: u32,
    plan: Plan,
    seed: u32,
    rho: f32,
    /// Rays the training cast so far.
    pub rays: u64,
}

impl Training {
    /// The training of `scene`, before its first iteration.
    pub fn new(scene: &Scene) -> Training {
        Training::with_plan(scene, Plan::of(scene))
    }

    /// The training of `scene` by `plan`.
    pub fn with_plan(scene: &Scene, plan: Plan) -> Training {
        let tree = GuideTree::root(scene, DTree::uniform(INITIAL_DEPTH), &plan);
        let acc = vec![vec![0.0; tree.trees[0].nodes.len() * 4]; tree.trees.len()];
        let moments = vec![[0.0; 4]; tree.trees.len()];
        Training {
            tree,
            acc,
            moments,
            counts: vec![0],
            iteration: 0,
            plan,
            seed: training_seed(scene),
            rho: plan.rho,
            rays: 0,
        }
    }

    /// The plan.
    pub fn plan(&self) -> Plan {
        self.plan
    }

    /// The iteration under way (0 first).
    pub fn iteration(&self) -> u32 {
        self.iteration
    }

    /// True when every iteration is done.
    pub fn done(&self) -> bool {
        self.iteration >= self.plan.iterations
    }

    /// The chunks of an iteration: one per row of the training grid.
    pub fn chunks(&self) -> u32 {
        self.plan.height
    }

    /// The tree the iteration samples with.
    pub fn tree(&self) -> &GuideTree {
        &self.tree
    }

    /// Traces chunk `chunk` (row `chunk` of the training grid, every sample of this iteration of
    /// each of its cells) with the frozen tree and returns its records. Any thread, any order.
    pub fn trace(&self, scene: &Scene, prepared: &Prepared, chunk: u32, isa: Isa) -> Records {
        let tracer = BvhTracer {
            geometry: &scene.geometry,
            isa,
        };
        let (w, h) = (scene.render.width.max(1), scene.render.height.max(1));
        let aspect = w as f32 / h as f32;
        let first = (1u32 << self.iteration) - 1;
        let samples = 1u32 << self.iteration;
        let mut record = PathRecord::new(&self.plan);
        let mut rays = 0u64;
        let j = chunk;
        for i in 0..self.plan.width {
            for n in 0..samples {
                let sampler = PixelSampler::new(self.seed, i, j, first + n);
                let (du, dv) = sampler.get2(DIM_CAMERA);
                let u = (i as f32 + du) / self.plan.width as f32;
                let v = (j as f32 + dv) / self.plan.height as f32;
                let (ray, weight) = scene.camera.sample_ray(aspect, u, v, &sampler);
                if weight.r.max(weight.g).max(weight.b) <= 0.0 {
                    continue;
                }
                crate::integrator::radiance_training(
                    scene,
                    prepared,
                    &tracer,
                    &sampler,
                    ray,
                    (u.clamp(0.0, 1.0), v.clamp(0.0, 1.0)),
                    &self.tree,
                    &mut record,
                    &mut rays,
                );
            }
        }
        let mut out = std::mem::take(&mut record.out);
        out.rays = rays;
        out
    }

    /// Adds the records of the next chunk (chunks must come in order).
    pub fn add(&mut self, records: &Records) {
        let classes = self.tree.classes as usize;
        for r in &records.items {
            let (index, leaf) = (r.index as usize, r.index as usize / classes);
            if let (Some(acc), Some(count)) = (self.acc.get_mut(index), self.counts.get_mut(leaf)) {
                if let Some(a) = acc.get_mut(r.slot as usize) {
                    *a += r.value;
                }
                *count += 1;
                for (sum, &x) in self.moments[index].iter_mut().zip(&r.moments) {
                    *sum = (*sum + x).min(f32::MAX);
                }
            }
        }
        self.rays += records.rays;
    }

    /// Ends the iteration: rebuilds every quadtree from its records, splits the spatial leaves
    /// that gathered enough (not after the last iteration), within the memory budget.
    pub fn end_iteration(&mut self) {
        let budget = self.plan.budget;
        // The quadtrees, coarser until they fit.
        let mut trees: Vec<DTree>;
        loop {
            trees = self
                .tree
                .trees
                .iter()
                .zip(&self.acc)
                .map(|(t, acc)| t.rebuild(acc, self.rho, MAX_DEPTH))
                .collect();
            let bytes = std::mem::size_of::<GuideTree>()
                + self.tree.nodes.len() * SNODE_BYTES
                + trees.iter().map(DTree::bytes).sum::<usize>();
            if bytes <= budget || self.rho >= 0.5 {
                break;
            }
            self.rho *= 2.0;
        }
        self.tree.trees = trees;
        if self.plan.learn {
            // The share with the least second moment (the first of equals: none at all without
            // records).
            for (share, m) in self.tree.shares.iter_mut().zip(&self.moments) {
                let mut best = 0;
                for k in 1..4 {
                    if m[k] < m[best] {
                        best = k;
                    }
                }
                *share = SHARES[best];
            }
        }
        let last = self.iteration + 1 >= self.plan.iterations;
        if !last {
            self.split(budget);
        }
        self.acc = self
            .tree
            .trees
            .iter()
            .map(|t| vec![0.0; t.nodes.len() * 4])
            .collect();
        self.counts = vec![0; self.tree.leaves()];
        self.moments = vec![[0.0; 4]; self.tree.trees.len()];
        self.iteration += 1;
    }

    /// Splits the spatial leaves with more than `SPLIT · √(2^k)` records, the halves taking half
    /// the count each, while it fits `budget`.
    fn split(&mut self, budget: usize) {
        let threshold = self.plan.split * ((1u64 << self.iteration) as f32).sqrt();
        let mut bytes = self.tree.bytes();
        let mut queue: std::collections::VecDeque<(usize, f32)> = self
            .tree
            .nodes
            .iter()
            .enumerate()
            .filter(|(_, n)| n.child == 0)
            .map(|(i, n)| (i, self.counts[n.leaf as usize] as f32))
            .filter(|&(_, c)| c > threshold)
            .collect();
        let classes = self.tree.classes as usize;
        while let Some((at, count)) = queue.pop_front() {
            let node = self.tree.nodes[at];
            if node.depth >= MAX_SPATIAL_DEPTH {
                continue;
            }
            let first = node.leaf as usize * classes;
            let copies: Vec<DTree> = self.tree.trees[first..first + classes].to_vec();
            let shares: Vec<f32> = self.tree.shares[first..first + classes].to_vec();
            let more = copies.iter().map(DTree::bytes).sum::<usize>() + 2 * SNODE_BYTES;
            if bytes + more > budget {
                continue;
            }
            bytes += more;
            let child = self.tree.nodes.len() as u32;
            let other = (self.tree.trees.len() / classes) as u32;
            self.tree.trees.extend(copies);
            self.tree.shares.extend(shares);
            self.tree.nodes.push(SNode {
                child: 0,
                leaf: node.leaf,
                depth: node.depth + 1,
            });
            self.tree.nodes.push(SNode {
                child: 0,
                leaf: other,
                depth: node.depth + 1,
            });
            self.tree.nodes[at] = SNode {
                child,
                leaf: 0,
                depth: node.depth,
            };
            let half = count * 0.5;
            if half > threshold {
                queue.push_back((child as usize, half));
                queue.push_back((child as usize + 1, half));
            }
        }
    }

    /// The trained guide.
    pub fn finish(self) -> GuideTree {
        self.tree
    }
}

/// Trains `scene`'s guide (prepared as `prepared`, without one) on `parallel`'s threads; the same
/// bits for any thread count. Returns it and the rays the training cast.
pub fn train(
    scene: &Scene,
    prepared: &Prepared,
    isa: Isa,
    parallel: &dyn Parallel,
) -> (GuideTree, u64) {
    train_by(scene, prepared, isa, parallel, Plan::of(scene))
}

/// [`train`] by `plan`.
pub fn train_by(
    scene: &Scene,
    prepared: &Prepared,
    isa: Isa,
    parallel: &dyn Parallel,
    plan: Plan,
) -> (GuideTree, u64) {
    let mut training = Training::with_plan(scene, plan);
    while !training.done() {
        let records = {
            let t = &training;
            let job = |chunk: u32| t.trace(scene, prepared, chunk, isa);
            parallel.run(t.chunks(), &job)
        };
        for r in &records {
            training.add(r);
        }
        training.end_iteration();
    }
    let rays = training.rays;
    (training.finish(), rays)
}

#[cfg(test)]
mod tests;
