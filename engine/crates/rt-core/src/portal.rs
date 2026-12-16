//! Portals (K4, `INTERIORS.md` §4.3): the openings of a room that the environment comes in by,
//! sampled as such.
//!
//! Inside a closed room lit through a window, sampling the environment over the whole sphere
//! wastes nearly every shadow ray on a wall: only the directions through the window reach the sky.
//! A **portal** (`PORT`, [`crate::scene::Portal`]: a rectangle, `u × v` pointing into the room)
//! says where those directions are. The method is the one of B. Bitterli, J. Novák and
//! W. Jarosz, "Portal-Masked Environment Map Sampling" (EGSR 2015), implemented from the paper:
//!
//! * **The rectified parameterisation.** In the portal's frame (`x`, `y` along its sides, `z` out
//!   of the room), a direction `w` with `w_z > 0` is the pair of angles `α = atan(w_x / w_z)`,
//!   `β = atan(w_y / w_z)`, both in `(-π/2, π/2)`. Its point is that the directions from a point
//!   `p` of the room through the portal are exactly an **axis-aligned rectangle** of `(α, β)`:
//!   `α ∈ [atan((x₀ - p_x) / d), atan((x₁ - p_x) / d)]` and so for `β`, with `d` the distance of
//!   `p` to the portal's plane. The measure is `dω = J dα dβ` with
//!   `J = (w_x² + w_z²)(w_y² + w_z²) / w_z` (the unit direction's components).
//! * **One image and one summed-area table per portal.** The environment's luminance times `J`
//!   is tabulated over [`RESOLUTION`]² cells of `(α, β)` when the scene is prepared, and summed
//!   into a summed-area table. Its integral over any rectangle of cells, fractions of cells
//!   included, is a bilinear lookup at each of the four corners (the integral of a piecewise
//!   constant function is bilinear inside a cell, so the lookup is exact).
//! * **Sampling at a point.** Each portal's rectangle from `p` is looked up in its table, which
//!   gives the light that comes through it (`T`); a portal is chosen in proportion to `T`, then a
//!   column of its rectangle by the marginal (a binary search over the table, linear inside the
//!   cell) and a row of that column by its own prefix sums. The density per steradian of a
//!   direction is `g / (ΣT Δ² J)`, `g` the cell's value and `Δ = π / R` the cell's side, summed
//!   over every portal whose rectangle holds it.
//! * **Mixed with the whole sphere.** A direction is drawn through the portals with probability
//!   [`PORTAL_SHARE`] and from the environment's own distribution otherwise, and the density is
//!   the mixture's, so the estimator stays unbiased for every light that does not come through a
//!   portal (an opening nobody marked, a point outside the room, which sees no portal and keeps
//!   the environment's distribution whole). Multiple importance sampling against the BSDF uses the
//!   mixture's density at the vertex the BSDF ray left ([`crate::light::Lights`]).
//!
//! What a portal does not change: the radiance (only where the samples go), the sun discs (sampled
//! by their own cone), the selection weight of the environment among the lights. A scene without
//! portals, or with a black environment, runs none of this and renders bit for bit as before.
//! A parallelogram is sampled by the rectangle that bounds it in its plane (the directions through
//! the bounding rectangle and not through the opening meet the wall: a shadow ray stops them).

use crate::color::Rgb;
use crate::fmath;
use crate::math::Vec3;
use crate::scene::Portal;

/// Cells of a portal's table along each of `α` and `β`.
pub const RESOLUTION: usize = 128;
/// At most this many portals are sampled (the first ones of the file with an area); the light of
/// the others comes in by the environment's own distribution and the BSDF, as without portals.
pub const MAX_SAMPLED: usize = 16;
/// Share of the environment's samples drawn through the portals at a point that sees one.
pub const PORTAL_SHARE: f32 = 0.9;

/// Side of a cell in radians.
const CELL: f32 = fmath::PI / RESOLUTION as f32;
/// Entries of a row of the summed-area table.
const ROW: usize = RESOLUTION + 1;
/// Nearest a point may be to a portal's plane and still look through it (millimetres).
const MIN_DISTANCE: f32 = 1.0e-3;

/// `J = dω / (dα dβ)` of the unit direction `(x, y, z)` in a portal's frame (`z > 0`).
#[inline]
fn jacobian(x: f32, y: f32, z: f32) -> f32 {
    (x * x + z * z) * (y * y + z * z) / z
}

/// The unit direction, in a portal's frame, of the angles `(α, β)`.
#[inline]
fn direction_of(alpha: f32, beta: f32) -> Vec3 {
    let (sa, ca) = fmath::sin_cos(alpha);
    let (sb, cb) = fmath::sin_cos(beta);
    Vec3::new(sa * cb, ca * sb, ca * cb).normalize()
}

/// The angle of a cell coordinate in `[0, R]`, and back.
#[inline]
fn angle_of(c: f32) -> f32 {
    c * CELL - fmath::FRAC_PI_2
}

#[inline]
fn cell_of(angle: f32) -> f32 {
    ((angle + fmath::FRAC_PI_2) / CELL).clamp(0.0, RESOLUTION as f32)
}

/// One portal, prepared: its frame, the bounding rectangle in its plane and its table.
#[derive(Clone, Debug, PartialEq)]
pub struct PortalMap {
    /// The corner of the portal (the origin of the plane coordinates).
    corner: Vec3,
    /// Its frame: `ex`, `ey` in its plane, `ez` out of the room; `ex × ey = ez`.
    ex: Vec3,
    ey: Vec3,
    ez: Vec3,
    /// The bounding rectangle in the plane, relative to the corner.
    x0: f32,
    x1: f32,
    y0: f32,
    y1: f32,
    /// Luminance of the environment times `J`, `RESOLUTION`² cells, row `β`, column `α`.
    cells: Vec<f32>,
    /// The summed-area table, `(R + 1)²`: entry `(b, a)` is the sum of the cells of rows below `b`
    /// and columns below `a`.
    sat: Vec<f32>,
}

/// The rectangle of cells a point sees a portal through, in cell coordinates.
#[derive(Clone, Copy, Debug, PartialEq)]
struct Window {
    a0: f32,
    a1: f32,
    b0: f32,
    b1: f32,
}

impl PortalMap {
    /// Prepares `portal` for an environment of radiance `radiance(world direction)`; `None` for a
    /// degenerate one (no area, not finite) or one through which nothing shines.
    pub fn new(portal: &Portal, radiance: &impl Fn(Vec3) -> Rgb) -> Option<PortalMap> {
        let (u, v) = (portal.u, portal.v);
        let inward = u.cross(v);
        let area = inward.length();
        if !(area > 0.0 && area.is_finite() && portal.corner.is_finite()) {
            return None;
        }
        let ez = -(inward / area);
        let ex = u.normalize();
        let ey = ez.cross(ex);
        let xs = [0.0, u.dot(ex), v.dot(ex), (u + v).dot(ex)];
        let ys = [0.0, u.dot(ey), v.dot(ey), (u + v).dot(ey)];
        let fold = |s: &[f32; 4], f: fn(f32, f32) -> f32| s[1..].iter().fold(s[0], |m, &q| f(m, q));
        let mut cells = vec![0.0f32; RESOLUTION * RESOLUTION];
        for (b, row) in cells.chunks_exact_mut(RESOLUTION).enumerate() {
            let beta = angle_of(b as f32 + 0.5);
            for (a, cell) in row.iter_mut().enumerate() {
                let local = direction_of(angle_of(a as f32 + 0.5), beta);
                let world = ex * local.x + ey * local.y + ez * local.z;
                let lum = radiance(world).luminance();
                let j = jacobian(local.x, local.y, local.z);
                *cell = if lum > 0.0 && lum.is_finite() {
                    lum * j
                } else {
                    0.0
                };
            }
        }
        let mut sat = vec![0.0f32; ROW * ROW];
        for b in 0..RESOLUTION {
            let mut run = 0.0f32;
            for a in 0..RESOLUTION {
                run += cells[b * RESOLUTION + a];
                sat[(b + 1) * ROW + a + 1] = sat[b * ROW + a + 1] + run;
            }
        }
        let total = sat[ROW * ROW - 1];
        if !(total > 0.0 && total.is_finite()) {
            return None;
        }
        Some(PortalMap {
            corner: portal.corner,
            ex,
            ey,
            ez,
            x0: fold(&xs, f32::min),
            x1: fold(&xs, f32::max),
            y0: fold(&ys, f32::min),
            y1: fold(&ys, f32::max),
            cells,
            sat,
        })
    }

    /// The summed-area table at the cell coordinates `(a, b)`, bilinear inside a cell (exact).
    #[inline]
    fn integral(&self, a: f32, b: f32) -> f32 {
        let last = (RESOLUTION - 1) as f32;
        let (ia, ib) = (a.floor().min(last), b.floor().min(last));
        let (fa, fb) = (a - ia, b - ib);
        let (ia, ib) = (ia as usize, ib as usize);
        let s = |b: usize, a: usize| self.sat[b * ROW + a];
        let lo = s(ib, ia) + fa * (s(ib, ia + 1) - s(ib, ia));
        let hi = s(ib + 1, ia) + fa * (s(ib + 1, ia + 1) - s(ib + 1, ia));
        lo + fb * (hi - lo)
    }

    /// The table's sum over the rectangle `[a0, a] × [b0, b1]` of `w`.
    #[inline]
    fn marginal(&self, w: &Window, a: f32) -> f32 {
        self.integral(a, w.b1) - self.integral(a, w.b0) - self.integral(w.a0, w.b1)
            + self.integral(w.a0, w.b0)
    }

    /// The rectangle of cells through which `p` sees the portal, or `None` from the outside (or
    /// from its plane).
    #[inline]
    fn window(&self, p: Vec3) -> Option<Window> {
        let q = p - self.corner;
        let d = -q.dot(self.ez);
        if d.is_nan() || d <= MIN_DISTANCE {
            return None;
        }
        let (px, py) = (q.dot(self.ex), q.dot(self.ey));
        let at = |s: f32| cell_of(fmath::atan2(s, d));
        let w = Window {
            a0: at(self.x0 - px),
            a1: at(self.x1 - px),
            b0: at(self.y0 - py),
            b1: at(self.y1 - py),
        };
        (w.a1 > w.a0 && w.b1 > w.b0).then_some(w)
    }

    /// The light (the table's sum) that comes through the portal to `p`, and the rectangle.
    #[inline]
    fn through(&self, p: Vec3) -> Option<(f32, Window)> {
        let w = self.window(p)?;
        let t = self.marginal(&w, w.a1);
        (t > 0.0 && t.is_finite()).then_some((t, w))
    }

    /// The cell value and `J` of the world direction `dir` if it is inside `w`, else `None`.
    #[inline]
    fn cell_at(&self, w: &Window, dir: Vec3) -> Option<(f32, f32)> {
        let (x, y, z) = (dir.dot(self.ex), dir.dot(self.ey), dir.dot(self.ez));
        if z.is_nan() || z <= 0.0 {
            return None;
        }
        let a = cell_of(fmath::atan2(x, z));
        let b = cell_of(fmath::atan2(y, z));
        if !(a >= w.a0 && a <= w.a1 && b >= w.b0 && b <= w.b1) {
            return None;
        }
        let last = RESOLUTION - 1;
        let (ia, ib) = ((a as usize).min(last), (b as usize).min(last));
        Some((self.cells[ib * RESOLUTION + ia], jacobian(x, y, z)))
    }

    /// A direction through the portal from the rectangle `w` (whose sum is `t`), distributed as
    /// the cells, with `u` in `[0, 1)²`.
    fn sample(&self, w: &Window, t: f32, u: (f32, f32)) -> Option<Vec3> {
        // The column: the marginal is piecewise linear in `a`, with its breaks at whole cells.
        let target = u.0 * t;
        let (mut lo, mut hi) = (w.a0.floor() as usize, w.a1.ceil() as usize);
        // The last whole cell edge whose marginal is at most the target, by bisection.
        while hi - lo > 1 {
            let mid = (lo + hi) / 2;
            if self.marginal(w, (mid as f32).clamp(w.a0, w.a1)) <= target {
                lo = mid;
            } else {
                hi = mid;
            }
        }
        let left = (lo as f32).max(w.a0);
        let right = (hi as f32).min(w.a1);
        let (m_left, m_right) = (self.marginal(w, left), self.marginal(w, right));
        let a = if m_right > m_left {
            left + (right - left) * ((target - m_left) / (m_right - m_left)).clamp(0.0, 1.0)
        } else {
            left
        };
        let column = (a.floor() as usize).min(RESOLUTION - 1);
        // The row: that column's own prefix sums, between `b0` and `b1`.
        let (ca, cb) = (column as f32, column as f32 + 1.0);
        let prefix = |b: f32| self.integral(cb, b) - self.integral(ca, b);
        let (p0, p1) = (prefix(w.b0), prefix(w.b1));
        if p1.partial_cmp(&p0) != Some(std::cmp::Ordering::Greater) {
            return None;
        }
        let target = p0 + u.1 * (p1 - p0);
        let (mut lo, mut hi) = (w.b0.floor() as usize, w.b1.ceil() as usize);
        while hi - lo > 1 {
            let mid = (lo + hi) / 2;
            if prefix((mid as f32).clamp(w.b0, w.b1)) <= target {
                lo = mid;
            } else {
                hi = mid;
            }
        }
        let low = (lo as f32).max(w.b0);
        let high = (hi as f32).min(w.b1);
        let (q_low, q_high) = (prefix(low), prefix(high));
        let b = if q_high > q_low {
            low + (high - low) * ((target - q_low) / (q_high - q_low)).clamp(0.0, 1.0)
        } else {
            low
        };
        let local = direction_of(angle_of(a), angle_of(b));
        Some((self.ex * local.x + self.ey * local.y + self.ez * local.z).normalize())
    }
}

/// Every sampled portal of a scene.
#[derive(Clone, Debug, PartialEq)]
pub struct Portals {
    maps: Vec<PortalMap>,
}

impl Portals {
    /// Prepares the first [`MAX_SAMPLED`] usable portals of `portals` for an environment of
    /// radiance `radiance`; `None` when none is.
    pub fn new(portals: &[Portal], radiance: impl Fn(Vec3) -> Rgb) -> Option<Portals> {
        let maps: Vec<PortalMap> = portals
            .iter()
            .filter_map(|p| PortalMap::new(p, &radiance))
            .take(MAX_SAMPLED)
            .collect();
        (!maps.is_empty()).then_some(Portals { maps })
    }

    /// The number of portals sampled.
    pub fn len(&self) -> usize {
        self.maps.len()
    }

    /// True when there is none (never, for a value [`Portals::new`] made).
    pub fn is_empty(&self) -> bool {
        self.maps.is_empty()
    }

    /// What `p` sees of every portal: the light through each and its rectangle of cells, looked
    /// up once for a vertex (next-event estimation draws and weighs with it).
    pub fn seen(&self, p: Vec3) -> Seen {
        let mut seen = Seen {
            total: 0.0,
            through: [None; MAX_SAMPLED],
        };
        for (slot, m) in seen.through.iter_mut().zip(&self.maps) {
            *slot = m.through(p);
            if let Some((t, _)) = *slot {
                seen.total += t;
            }
        }
        seen
    }

    /// The sum of the light through every portal seen from `p` (the tables' sums): 0 when `p`
    /// sees none, and then the portals take no share of the samples there.
    pub fn total(&self, p: Vec3) -> f32 {
        self.seen(p).total
    }

    /// A direction from `p` through one of the portals ([`Seen::sample`]).
    pub fn sample(&self, p: Vec3, u: (f32, f32)) -> Option<Vec3> {
        self.seen(p).sample(self, u)
    }

    /// The density of a direction from `p` ([`Seen::pdf`]).
    pub fn pdf(&self, p: Vec3, dir: Vec3) -> f32 {
        self.seen(p).pdf(self, dir)
    }
}

/// What a point sees of the portals ([`Portals::seen`]).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Seen {
    /// The sum of the light through all of them.
    total: f32,
    /// Per portal, the light through it and its rectangle, or `None` when the point does not
    /// see it.
    through: [Option<(f32, Window)>; MAX_SAMPLED],
}

impl Seen {
    /// The sum of the light through every portal seen: 0 when none is.
    pub fn total(&self) -> f32 {
        self.total
    }

    /// A direction through one of the portals of `portals` (the ones this was looked up in),
    /// chosen in proportion to the light through each, then distributed as its cells; with `u`
    /// in `[0, 1)²`. `None` when the point sees none. Its density is [`Seen::pdf`] (which the
    /// caller evaluates on the final direction).
    pub fn sample(&self, portals: &Portals, u: (f32, f32)) -> Option<Vec3> {
        if self.total <= 0.0 {
            return None;
        }
        // The portal, by the light through it; `u.0` rescaled inside its share.
        let target = u.0 * self.total;
        let mut acc = 0.0f32;
        let mut chosen = None;
        for (k, (t, w)) in self
            .through
            .iter()
            .enumerate()
            .filter_map(|(k, s)| s.map(|v| (k, v)))
        {
            chosen = Some((k, t, w, acc));
            if acc + t > target {
                break;
            }
            acc += t;
        }
        let (k, t, w, before) = chosen?;
        let rest = ((target - before) / t).clamp(0.0, 0.999_999_94);
        portals.maps.get(k)?.sample(&w, t, (rest, u.1))
    }

    /// Density per steradian with which [`Seen::sample`] returns the unit direction `dir`: 0
    /// when it goes through no portal the point sees.
    pub fn pdf(&self, portals: &Portals, dir: Vec3) -> f32 {
        if self.total <= 0.0 {
            return 0.0;
        }
        let mut sum = 0.0f32;
        for (m, s) in portals.maps.iter().zip(&self.through) {
            let Some((_, w)) = s else {
                continue;
            };
            if let Some((g, j)) = m.cell_at(w, dir) {
                if j > 0.0 {
                    sum += g / j;
                }
            }
        }
        if sum > 0.0 {
            sum / (self.total * CELL * CELL)
        } else {
            0.0
        }
    }
}

#[cfg(test)]
mod tests;
