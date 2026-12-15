//! L11: the procedural profile and the gobo of a light.
//!
//! A [`Shaper`] is a factor in `[0, 1]` that multiplies the radiance a panel or a spot sends out
//! of a point in a direction. It is a function of nothing else, so next-event estimation (which
//! knows the point it sampled and the direction it leaves it by), a ray that finds the panel (the
//! point it hit and its own direction reversed) and the camera (the same) all read the same
//! number. The pdfs the integrator uses (a point of the panel by area, a direction of a sphere
//! by solid angle, the choice of the light) never see it, so the estimators stay unbiased: the
//! factor lives in the radiance, as the spread of a panel always has.
//!
//! Panels (frame `x`, `y` across, `z` the emission normal; `(px, py)` the point on the panel and
//! `(wx, wy, wz)` the emitted direction, in that frame; `tx = wx / wz`, `ty = wy / wz`):
//!
//! * **feather**: with `m` the normalised distance from the centre (the largest of `|px| / hx` and
//!   `|py| / hy` for a rectangle, `r / R` for a disk) a smoothstep from 0 at the edge to 1 at
//!   `edge` of the half size inwards;
//! * **hot centre**: `1 − hot · m²`, the centre at full radiance and the rim dimmed;
//! * **barn doors**: across each axis, 1 up to `tan(barn)` of `|t|` and a smoothstep to 0 over
//!   the `barn_soft` of it inwards (a rectangular beam, as two pairs of flaps cut it);
//! * **egg crate**: the share of a cell that is open at that angle, `max(0, 1 − |t| / tan(grid))`
//!   across each axis (a point of the panel in a cell of width `w` and depth `d` sees through the
//!   share `1 − d |t| / w` of it, averaged over the cell, so `tan(grid) = w / d`);
//! * **gobo**: the pattern, read where the ray crosses the plane `depth` half sizes in front of
//!   the panel, scaled so that its edge is seen from the centre `fov` apart, right way round seen from the
//!   light (`u` to the viewer's right, `v` up) and turned anticlockwise by `rotation`.
//!
//! A spot has the hot centre (`1 − hot · s²`, with `s` the share of its cone from the axis, by
//! cosines) and the gobo, projected from its centre (a spot has no depth).

use crate::fmath;
use crate::scene::{LightShape, TextureImage};
use crate::texture::WRAP_CLAMP;
use std::sync::Arc;

/// The mipmap level the full blur reads.
const BLUR_LEVELS: f32 = 6.0;

/// `tan(degrees)`, 0 for an angle that opens nothing (0 or 90 or more).
fn tan_of(deg: f32) -> f32 {
    if !(deg > 0.0 && deg < 90.0) {
        return 0.0;
    }
    let (s, c) = fmath::sin_cos(deg * fmath::DEG_TO_RAD);
    s / c
}

/// A gobo ready to read.
#[derive(Clone, Debug)]
struct Projector {
    image: Arc<TextureImage>,
    /// `1 / tan(fov / 2)`.
    inv_tan: f32,
    /// `1 / (depth · rc)` in 1/mm; 0 for a point projection.
    inv_depth: f32,
    cos: f32,
    sin: f32,
    lod: f32,
}

impl PartialEq for Projector {
    fn eq(&self, other: &Projector) -> bool {
        Arc::ptr_eq(&self.image, &other.image)
            && self.inv_tan == other.inv_tan
            && self.inv_depth == other.inv_depth
            && self.cos == other.cos
            && self.sin == other.sin
            && self.lod == other.lod
    }
}

impl Projector {
    /// The pattern where a ray from the panel point `(px, py)` (mm) with the direction tangents
    /// `(tx, ty)` goes through: 0 outside its window.
    #[inline]
    fn transmit(&self, px: f32, py: f32, tx: f32, ty: f32) -> f32 {
        // The pattern reads as drawn seen from the light, as a slide reads on the wall: the panel's `x` axis is the
        // viewer's left (`x = y × z`), so `u` is turned about.
        let u = -(px * self.inv_depth + tx) * self.inv_tan;
        let v = (py * self.inv_depth + ty) * self.inv_tan;
        let (u, v) = (u * self.cos + v * self.sin, v * self.cos - u * self.sin);
        if !(u.abs() <= 1.0 && v.abs() <= 1.0) {
            return 0.0;
        }
        self.image
            .sample(0.5 * u + 0.5, 0.5 * v + 0.5, self.lod, WRAP_CLAMP)[0]
    }
}

/// The profile and gobo of a panel or a spot, ready to evaluate.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct Shaper {
    edge: f32,
    hot: f32,
    /// `tan` of the barn doors' angle; 0: open.
    barn: f32,
    barn_soft: f32,
    /// `tan` of the grid's angle; 0: no grid.
    grid: f32,
    gobo: Option<Projector>,
}

impl Shaper {
    /// The shaper of `shape`, against the scene's images (a gobo of an image that is not there
    /// is dropped; the reader rejects such a file). `rc` is the panel's reference length (mm):
    /// the depth of the gobo is in multiples of it.
    pub(crate) fn new(shape: &LightShape, images: &[Arc<TextureImage>], rc: f32) -> Shaper {
        let gobo = shape.gobo.as_ref().and_then(|g| {
            let image = images.get(g.image as usize)?;
            let half = tan_of(0.5 * g.fov_deg.clamp(1.0, 170.0));
            let (s, c) = fmath::sin_cos(g.rotation_deg * fmath::DEG_TO_RAD);
            let depth = g.depth * rc;
            Some(Projector {
                image: Arc::clone(image),
                inv_tan: 1.0 / half,
                inv_depth: if depth > 0.0 { 1.0 / depth } else { 0.0 },
                cos: c,
                sin: s,
                lod: g.blur.clamp(0.0, 1.0) * BLUR_LEVELS,
            })
        });
        Shaper {
            edge: shape.edge,
            hot: shape.hot,
            barn: tan_of(shape.barn_deg),
            barn_soft: shape.barn_soft,
            grid: tan_of(shape.grid_deg),
            gobo,
        }
    }

    /// The factor of a panel: `(px, py)` the point on it (mm, in its frame), `m` its normalised
    /// distance from the centre, `(wx, wy, wz)` the emitted direction in the frame (`wz > 0`).
    #[inline]
    pub(crate) fn panel(&self, px: f32, py: f32, m: f32, wx: f32, wy: f32, wz: f32) -> f32 {
        let mut f = 1.0;
        if self.edge > 0.0 {
            let k = ((1.0 - m) / self.edge).clamp(0.0, 1.0);
            f *= k * k * (3.0 - 2.0 * k);
        }
        if self.hot > 0.0 {
            let m = m.min(1.0);
            f *= 1.0 - self.hot * m * m;
        }
        let (tx, ty) = (wx / wz, wy / wz);
        if self.barn > 0.0 {
            f *= self.door(tx.abs()) * self.door(ty.abs());
        }
        if self.grid > 0.0 {
            f *= (1.0 - tx.abs() / self.grid).max(0.0) * (1.0 - ty.abs() / self.grid).max(0.0);
        }
        if let Some(g) = &self.gobo {
            f *= g.transmit(px, py, tx, ty);
        }
        f
    }

    /// One pair of barn doors at the tangent `t` (≥ 0).
    #[inline]
    fn door(&self, t: f32) -> f32 {
        let soft = self.barn * self.barn_soft;
        if soft > 0.0 {
            let k = ((self.barn - t) / soft).clamp(0.0, 1.0);
            k * k * (3.0 - 2.0 * k)
        } else if t <= self.barn {
            1.0
        } else {
            0.0
        }
    }

    /// The factor of a spot: `s` the share of its cone the direction is out from the axis (0 on
    /// it, 1 at the edge), `(lx, ly, lz)` the unit direction in the spot's frame (`lz > 0` inside
    /// the cone).
    #[inline]
    pub(crate) fn spot(&self, s: f32, lx: f32, ly: f32, lz: f32) -> f32 {
        let mut f = 1.0;
        if self.hot > 0.0 {
            let s = s.clamp(0.0, 1.0);
            f *= 1.0 - self.hot * s * s;
        }
        if let Some(g) = &self.gobo {
            if lz.is_nan() || lz <= 0.0 {
                return 0.0;
            }
            f *= g.transmit(0.0, 0.0, lx / lz, ly / lz);
        }
        f
    }
}
