//! The exact per-pixel passes written next to the image (phase X2, AI-POST.md §3.1 and §7.4):
//! what the AI post-processing guard leans on (`rt-post`), and the render passes of N2 (the alpha
//! matte is the seventh, appended by that phase).
//! The contract is `src/core/passes.ts`: one plane per pass, `width × height`, rows from the top
//! left like the image, in the order of [`PASS_KEYS`] (bit `i` of `RNDR.passes` is pass `i`).
//!
//! | Pass | Type | Content | Background |
//! | --- | --- | --- | --- |
//! | `albedo` | 3 × f32 | Base colour of the material at the first hit (no specular bounce is followed: glass gives its tint), averaged over the pixel's samples like the image | 0 |
//! | `normal` | 3 × f32 | Unit shading normal at the first hit, world space (Z up), turned towards the camera (both sides of a triangle count) | 0 |
//! | `depth` | f32 | Distance along the camera's view axis, scene units | +∞ |
//! | `partId` | u32 | RSB instance index + 1 (what `Scene::pick` finds); the studio floor [`FLOOR_ID`]; a particle of an ambient effect (S4a) the number of instances + the effect's index + 1 | 0 |
//! | `materialId` | u32 | RSB material index + 1 of that instance (of that effect for a particle); the floor [`FLOOR_ID`] | 0 |
//! | `coc` | f32 | Circle-of-confusion diameter in output pixels, of the thin lens ([`coc_diameter`]) | 0 (also without depth of field) |
//! | `alpha` | f32 | N2: coverage of the scene's objects, 0 to 1: the share of the pixel's samples whose camera ray meets a surface of an instance, averaged like the albedo (so the edges are anti-aliased). The studio floor, the environment, the background and the light panels the camera sees are not coverage | 0 |
//! | `shadow` | f32 | K8: how much of the light reaching the studio floor the scene blocks there, 0 (open) to 1 (dark), as the shadow catcher shows it: the mean over the pixel's samples that do **not** meet an object, so it is the opacity of a black layer that goes under the cut-out of the objects | 0 (also without a floor) |
//! | `reflection` | 3 × f32 | K8: the part of the image's light that the first surface reflected by its specular lobes (coat, mirror, gloss, the outside of glass), apart from its diffuse light, what it transmits and what it emits | 0 |
//! | `light1` … `light8` | 3 × f32 | K8: the part of the image's light that comes from the lights of that light group ([`crate::scene::LightGroups`]: lights, emitters, the environment, the background): together they are the image, so a mix of them by an intensity and a colour each is the image those lights would give | 0 (a background colour or image is the light of its group) |
//!
//! `normal`, `depth`, the ids and `coc` come from **one ray through the centre of the pixel,
//! without jitter, through the centre of the lens** ([`crate::render::centre_ray`]): they are
//! exact and never blend the two sides of an edge. `albedo` and `alpha` follow the camera ray of
//! every sample of the image (the same jitter and lens point), one trace for both, and are summed
//! in sample order in `f32` and divided like [`crate::image::Film::resolve`], so every host gets
//! the same bits.
//!
//! `shadow`, `reflection` and the `light` passes ([`PASS_PATHS`]) come with **the image's own
//! samples**: the same paths, the same photons and, with adaptive sampling (E10), every sample of
//! every block, so the reflection is exactly what the image's pixels hold of it ([`crate::render::render_tile_paths`]
//! and [`crate::render::render_block_paths`]). They are as noisy as the image is before its denoise.
//!
//! The background (0) is what the guard never changes: the environment, the background colour
//! or image, transparency, and the light panels the camera sees ([`crate::integrator::FirstHit`]).
//! The studio floor is not background: its contact shadows and bounced light are what the AI may
//! improve. Every surface stops the pass ray, cut-outs included, as `pick` does. An instance
//! whose material index is outside the scene's materials (it renders with the default material)
//! has `materialId` 0.
//!
//! Computing passes never touches the image: the others come from rays of their own, after the
//! image's samples, through [`crate::render::render_tile_exact`] and
//! [`crate::render::render_tile_albedo`].

use crate::color::Rgb;
use crate::integrator::FirstHit;
use crate::math::{Ray, Vec3};
use crate::scene::{Camera, Scene, LIGHT_GROUPS};

/// Bit of the albedo pass.
pub const PASS_ALBEDO: u32 = 1 << 0;
/// Bit of the normal pass.
pub const PASS_NORMAL: u32 = 1 << 1;
/// Bit of the depth pass.
pub const PASS_DEPTH: u32 = 1 << 2;
/// Bit of the part id pass.
pub const PASS_PART_ID: u32 = 1 << 3;
/// Bit of the material id pass.
pub const PASS_MATERIAL_ID: u32 = 1 << 4;
/// Bit of the circle of confusion pass.
pub const PASS_COC: u32 = 1 << 5;
/// Bit of the alpha pass (N2).
pub const PASS_ALPHA: u32 = 1 << 6;
/// Bit of the shadow pass (K8).
pub const PASS_SHADOW: u32 = 1 << 7;
/// Bit of the reflection pass (K8).
pub const PASS_REFLECTION: u32 = 1 << 8;
/// Bit of the `light1` pass (K8): the light of group 0; the others follow, up to `light8`.
pub const PASS_LIGHT1: u32 = 1 << 9;
/// The eight `light` passes (K8), one per light group.
pub const PASS_LIGHTS: u32 = ((1 << LIGHT_GROUPS) - 1) * PASS_LIGHT1;
/// E15: not a pass of the contract (it has no key, no plane and no bit of `RNDR.passes`): a host
/// that asks a [`PassFilm`] for it also gets the denoiser's guides through glass
/// ([`PassFilm::guide_albedo`], [`PassFilm::guide_normal`]), apart from the albedo and normal
/// passes, which stay what the first hit gives. Outside [`PASS_ALL`], so every mask of the
/// contract keeps meaning what it did.
pub const PASS_GUIDE_GLASS: u32 = 1 << 30;
/// Every pass this engine knows.
pub const PASS_ALL: u32 = (1 << PASS_KEYS.len()) - 1;
/// The six passes of phase X2, the AI guard's contract (`AI-POST.md` §7.4): `PASS_ALL` before N2
/// appended the alpha. Their pinned hashes are over these.
pub const PASS_X2: u32 = PASS_ALPHA - 1;
/// The passes that follow the samples of the image (the albedo and the alpha): a camera ray per
/// sample, summed and divided like the film.
pub const PASS_SAMPLED: u32 = PASS_ALBEDO | PASS_ALPHA;
/// The passes that come with the image's own paths (K8): the shadow, the reflection and the light
/// groups.
pub const PASS_PATHS: u32 = PASS_SHADOW | PASS_REFLECTION | PASS_LIGHTS;
/// The passes of the centre ray (all but the sampled ones and those of the image's paths).
pub const PASS_EXACT: u32 = PASS_ALL & !(PASS_SAMPLED | PASS_PATHS);

/// The pass names, in the order of their bits (`PASS_KEYS` of `src/core/passes.ts`). Stable:
/// passes are added at the end.
pub const PASS_KEYS: [&str; 17] = [
    "albedo",
    "normal",
    "depth",
    "partId",
    "materialId",
    "coc",
    "alpha",
    "shadow",
    "reflection",
    "light1",
    "light2",
    "light3",
    "light4",
    "light5",
    "light6",
    "light7",
    "light8",
];

/// Words (an `f32` or a `u32`) per pixel of each pass, in the order of [`PASS_KEYS`].
pub const PASS_CHANNELS: [usize; 17] = [3, 3, 1, 1, 1, 1, 1, 1, 3, 3, 3, 3, 3, 3, 3, 3, 3];

/// `partId` and `materialId` of the studio floor (the `FLOR` plane, not an instance).
pub const FLOOR_ID: u32 = u32::MAX;

/// The mask of a comma-separated list of pass names (`albedo,depth`; empty: none). `Err` names
/// the first name that is not a pass.
pub fn mask_of_keys(text: &str) -> Result<u32, String> {
    let mut mask = 0;
    for key in text.split(',').map(str::trim).filter(|k| !k.is_empty()) {
        match PASS_KEYS.iter().position(|&k| k == key) {
            Some(i) => mask |= 1 << i,
            None => return Err(key.to_string()),
        }
    }
    Ok(mask)
}

/// The names of the known passes of `mask`, in order.
pub fn keys_of_mask(mask: u32) -> Vec<&'static str> {
    PASS_KEYS
        .iter()
        .enumerate()
        .filter(|(i, _)| mask & (1 << i) != 0)
        .map(|(_, &k)| k)
        .collect()
}

/// Words per pixel of every known pass in `mask` together.
pub fn words_per_pixel(mask: u32) -> usize {
    PASS_CHANNELS
        .iter()
        .enumerate()
        .filter(|(i, _)| mask & (1 << i) != 0)
        .map(|(_, &c)| c)
        .sum()
}

/// The circle of confusion of a point at `depth` along the view axis, as a diameter in pixels
/// of an image whose longer side is `long_side` pixels (`cocDiameter` of `src/core/lens-coc.ts`).
///
/// It follows the camera of [`Camera::generate_ray`]: the sensor sits `focal_mm` behind the lens,
/// the aperture is `focal_mm / fstop` wide, and every ray through the lens centre meets the focus
/// plane `focus_dist` along the axis. A point at depth `d` is spread, on the focus plane, over
/// `aperture × |d − focus_dist| / d`, and one output pixel covers
/// `sensor_mm / long_side × focus_dist / focal_mm` of that plane. Zero on the focus plane, for a
/// pinhole, an orthographic camera or no focus distance ([`Camera::lens_radius`] 0), and for a
/// depth that is not positive and finite (the background).
///
/// It stays the circle of the plain thin lens whatever the camera's optics (O1, the `LENS`
/// section): a round, untilted aperture of `focal_mm / fstop`, without the iris shape, the
/// squeeze or the tilt of [`crate::optics`].
pub fn coc_diameter(camera: &Camera, depth: f32, long_side: u32) -> f32 {
    if camera.lens_radius() <= 0.0 || !(depth > 0.0 && depth.is_finite()) {
        return 0.0;
    }
    let aperture = camera.focal_mm / camera.fstop;
    let on_focus_plane = aperture * (depth - camera.focus_dist).abs() / depth;
    let pixel_on_focus_plane =
        camera.sensor_mm / long_side.max(1) as f32 * (camera.focus_dist / camera.focal_mm);
    on_focus_plane / pixel_on_focus_plane
}

/// The passes of the centre ray of one pixel (all but the albedo).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Exact {
    /// Unit shading normal facing the camera (0 on the background).
    pub normal: Vec3,
    /// Distance along the view axis (+∞ on the background); for a panoramic camera (K3), the
    /// distance from the camera.
    pub depth: f32,
    /// RSB instance index + 1, [`FLOOR_ID`] or 0.
    pub part_id: u32,
    /// RSB material index + 1, [`FLOOR_ID`] or 0.
    pub material_id: u32,
    /// Circle of confusion in pixels.
    pub coc: f32,
}

impl Exact {
    /// What a pixel that sees nothing holds.
    pub const BACKGROUND: Exact = Exact {
        normal: Vec3::ZERO,
        depth: f32::INFINITY,
        part_id: 0,
        material_id: 0,
        coc: 0.0,
    };

    /// The exact passes of what the centre ray `ray` of a pixel met.
    pub fn of(scene: &Scene, ray: &Ray, hit: FirstHit) -> Exact {
        let (t, normal, part_id, material_id) = match hit {
            FirstHit::Background => return Exact::BACKGROUND,
            FirstHit::Floor { t, normal } => (t, normal, FLOOR_ID, FLOOR_ID),
            FirstHit::Surface {
                instance,
                t,
                normal,
                ..
            } => {
                let material = scene
                    .geometry
                    .material_of(instance)
                    .filter(|&m| (m as usize) < scene.materials.len())
                    .map_or(0, |m| m + 1);
                (t, normal, instance + 1, material)
            }
        };
        let camera = &scene.camera;
        let forward = camera.basis().0;
        // Along the axis from the camera's plane: the lens centre for a perspective camera (the
        // ray starts there), the point on the image plane for an orthographic one. K3: a panorama
        // has no axis for what it sees around it: the distance from the camera.
        let depth = if camera.panoramic() {
            t * ray.dir.length()
        } else {
            t * ray.dir.dot(forward) + (ray.origin - camera.position).dot(forward)
        };
        let long_side = scene.render.width.max(scene.render.height);
        Exact {
            normal,
            depth,
            part_id,
            material_id,
            coc: coc_diameter(camera, depth, long_side),
        }
    }
}

/// The albedo of what a camera ray met: the base colour of the instance's material (the default
/// material for an index out of range, as the renderer does), the floor's colour, or black.
pub fn albedo_of(scene: &Scene, hit: FirstHit) -> Rgb {
    match hit {
        FirstHit::Background => Rgb::BLACK,
        FirstHit::Floor { .. } => scene.floor.color,
        FirstHit::Surface { albedo, .. } => albedo,
    }
}

/// The coverage of what a camera ray met (the `alpha` pass, one sample): 1 for a surface of an
/// instance, 0 for the background, the light panels the camera sees and the studio floor (visible
/// or a shadow catcher: the floor is a surface the other passes name, not an object to cut out).
/// Cut-outs and glass count as surfaces, as for every pass ray.
pub fn coverage_of(hit: FirstHit) -> f32 {
    match hit {
        FirstHit::Surface { .. } => 1.0,
        FirstHit::Background | FirstHit::Floor { .. } => 0.0,
    }
}

/// What one sample of the image says for the passes of its own paths ([`PASS_PATHS`], K8); an edge
/// pixel's (E11) is the mean of its sub-samples'.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct PathSample {
    /// The floor's shadow where the camera ray meets the floor.
    pub shadow: f32,
    /// 1 when the camera ray meets no object (the samples the shadow is the mean of), else 0.
    pub open: f32,
    /// The light of the sample its first surface reflected by a specular lobe.
    pub reflection: Rgb,
    /// The light of the sample by light group: together, the sample's.
    pub lights: [Rgb; LIGHT_GROUPS],
}

impl PathSample {
    /// Nothing.
    pub const ZERO: PathSample = PathSample {
        shadow: 0.0,
        open: 0.0,
        reflection: Rgb::BLACK,
        lights: [Rgb::BLACK; LIGHT_GROUPS],
    };

    /// Adds another sample.
    pub fn add(&mut self, o: &PathSample) {
        self.shadow += o.shadow;
        self.open += o.open;
        self.reflection += o.reflection;
        for (a, b) in self.lights.iter_mut().zip(&o.lights) {
            *a += *b;
        }
    }

    /// Every value times `k`.
    pub fn scaled(&self, k: f32) -> PathSample {
        PathSample {
            shadow: self.shadow * k,
            open: self.open * k,
            reflection: self.reflection * k,
            lights: self.lights.map(|c| c * k),
        }
    }
}

/// The passes of (a region of) the image as they are being rendered: the exact planes as they
/// are written, the albedo as sums with their sample counts, like [`crate::image::Film`].
/// Coordinates given to it are in image space; pixels outside the region are ignored. Planes not
/// in `mask` are empty.
#[derive(Clone, Debug, PartialEq)]
pub struct PassFilm {
    /// Width of the region in pixels.
    pub width: u32,
    /// Height of the region in pixels.
    pub height: u32,
    /// Image-space x of the region's left column.
    pub origin_x: u32,
    /// Image-space y of the region's top row.
    pub origin_y: u32,
    /// The passes it holds (known bits of the mask it was made with).
    pub mask: u32,
    /// Summed albedo, 3 per pixel.
    pub albedo: Vec<f32>,
    /// Samples summed into each pixel's albedo.
    pub albedo_weight: Vec<f32>,
    /// Normal, 3 per pixel.
    pub normal: Vec<f32>,
    /// Depth per pixel (+∞ until written).
    pub depth: Vec<f32>,
    /// Part id per pixel.
    pub part_id: Vec<u32>,
    /// Material id per pixel.
    pub material_id: Vec<u32>,
    /// Circle of confusion per pixel.
    pub coc: Vec<f32>,
    /// Summed coverage, per pixel (N2).
    pub alpha: Vec<f32>,
    /// Samples summed into each pixel's alpha.
    pub alpha_weight: Vec<f32>,
    /// Summed shadow, per pixel (K8).
    pub shadow: Vec<f32>,
    /// Samples off the objects, per pixel: what the shadow is divided by.
    pub shadow_weight: Vec<f32>,
    /// Summed reflected light, 3 per pixel (K8).
    pub reflection: Vec<f32>,
    /// Summed light of each light group, 3 per pixel (K8).
    pub lights: [Vec<f32>; LIGHT_GROUPS],
    /// Image samples summed into each pixel's reflection and light groups.
    pub path_weight: Vec<f32>,
    /// E15: summed guide albedo, 3 per pixel: the albedo multiplied by the throughput of the
    /// delta chain the camera ray followed through glass (only with [`PASS_GUIDE_GLASS`]).
    pub guide_albedo: Vec<f32>,
    /// E15: the normal of the same hit, 3 per pixel, from the centre ray (only with
    /// [`PASS_GUIDE_GLASS`]).
    pub guide_normal: Vec<f32>,
}

/// `n` values of `v` when `on`, else none.
fn plane<T: Clone>(on: bool, n: usize, v: T) -> Vec<T> {
    if on {
        vec![v; n]
    } else {
        Vec::new()
    }
}

impl PassFilm {
    /// An empty film of the passes in `mask` over the whole `width × height` image.
    pub fn new(width: u32, height: u32, mask: u32) -> PassFilm {
        PassFilm::region(0, 0, width, height, mask)
    }

    /// An empty film of the passes in `mask` over `width × height` pixels whose top-left pixel
    /// is `(origin_x, origin_y)` in image space. Everything starts as background.
    pub fn region(origin_x: u32, origin_y: u32, width: u32, height: u32, mask: u32) -> PassFilm {
        let mask = mask & (PASS_ALL | PASS_GUIDE_GLASS);
        let n = width as usize * height as usize;
        let has = |bit: u32| mask & bit != 0;
        // E15: the guides follow the albedo's samples and the exact normal's ray: both needed.
        let guides = has(PASS_GUIDE_GLASS) && has(PASS_ALBEDO) && has(PASS_NORMAL);
        PassFilm {
            width,
            height,
            origin_x,
            origin_y,
            mask,
            albedo: plane(has(PASS_ALBEDO), n * 3, 0.0),
            albedo_weight: plane(has(PASS_ALBEDO), n, 0.0),
            normal: plane(has(PASS_NORMAL), n * 3, 0.0),
            depth: plane(has(PASS_DEPTH), n, f32::INFINITY),
            part_id: plane(has(PASS_PART_ID), n, 0),
            material_id: plane(has(PASS_MATERIAL_ID), n, 0),
            coc: plane(has(PASS_COC), n, 0.0),
            alpha: plane(has(PASS_ALPHA), n, 0.0),
            alpha_weight: plane(has(PASS_ALPHA), n, 0.0),
            shadow: plane(has(PASS_SHADOW), n, 0.0),
            shadow_weight: plane(has(PASS_SHADOW), n, 0.0),
            reflection: plane(has(PASS_REFLECTION), n * 3, 0.0),
            lights: std::array::from_fn(|g| plane(has(PASS_LIGHT1 << g), n * 3, 0.0)),
            path_weight: plane(has(PASS_REFLECTION | PASS_LIGHTS), n, 0.0),
            guide_albedo: plane(guides, n * 3, 0.0),
            guide_normal: plane(guides, n * 3, 0.0),
        }
    }

    /// True when this film makes the guides through glass (E15).
    #[inline]
    pub fn has_guides(&self) -> bool {
        !self.guide_albedo.is_empty()
    }

    /// E15: adds one sample's guide albedo `c` to pixel `(x, y)`; [`PassFilm::resolve`] divides
    /// it by the albedo's own sample count (one ray serves both, [`PassFilm::add_albedo`]).
    #[inline]
    pub fn add_guide_albedo(&mut self, x: u32, y: u32, c: Rgb) {
        if self.guide_albedo.is_empty() {
            return;
        }
        if let Some(i) = self.index(x, y) {
            self.guide_albedo[i * 3] += c.r;
            self.guide_albedo[i * 3 + 1] += c.g;
            self.guide_albedo[i * 3 + 2] += c.b;
        }
    }

    /// E15: writes the guide normal of pixel `(x, y)`.
    #[inline]
    pub fn set_guide_normal(&mut self, x: u32, y: u32, n: Vec3) {
        if self.guide_normal.is_empty() {
            return;
        }
        if let Some(i) = self.index(x, y) {
            self.guide_normal[i * 3..i * 3 + 3].copy_from_slice(&[n.x, n.y, n.z]);
        }
    }

    /// Index of the image-space pixel `(x, y)`, or `None` outside of the region.
    #[inline]
    fn index(&self, x: u32, y: u32) -> Option<usize> {
        let lx = x.checked_sub(self.origin_x)?;
        let ly = y.checked_sub(self.origin_y)?;
        (lx < self.width && ly < self.height)
            .then(|| ly as usize * self.width as usize + lx as usize)
    }

    /// Adds one sample's albedo `c` to pixel `(x, y)` (nothing without the albedo pass).
    #[inline]
    pub fn add_albedo(&mut self, x: u32, y: u32, c: Rgb) {
        if self.mask & PASS_ALBEDO == 0 {
            return;
        }
        if let Some(i) = self.index(x, y) {
            self.albedo[i * 3] += c.r;
            self.albedo[i * 3 + 1] += c.g;
            self.albedo[i * 3 + 2] += c.b;
            self.albedo_weight[i] += 1.0;
        }
    }

    /// Adds one sample's coverage `a` (0 to 1) to pixel `(x, y)` (nothing without the alpha pass).
    #[inline]
    pub fn add_alpha(&mut self, x: u32, y: u32, a: f32) {
        if self.mask & PASS_ALPHA == 0 {
            return;
        }
        if let Some(i) = self.index(x, y) {
            self.alpha[i] += a;
            self.alpha_weight[i] += 1.0;
        }
    }

    /// Adds one image sample's passes of its own paths to pixel `(x, y)` (those in the mask, K8).
    #[inline]
    pub fn add_paths(&mut self, x: u32, y: u32, s: &PathSample) {
        let Some(i) = self.index(x, y) else {
            return;
        };
        if self.mask & PASS_SHADOW != 0 {
            self.shadow[i] += s.shadow;
            self.shadow_weight[i] += s.open;
        }
        if self.mask & (PASS_REFLECTION | PASS_LIGHTS) == 0 {
            return;
        }
        self.path_weight[i] += 1.0;
        let light = std::iter::once((&mut self.reflection, &s.reflection));
        for (sum, c) in light.chain(self.lights.iter_mut().zip(&s.lights)) {
            if !sum.is_empty() {
                sum[i * 3] += c.r;
                sum[i * 3 + 1] += c.g;
                sum[i * 3 + 2] += c.b;
            }
        }
    }

    /// The sums of the passes of the image's paths over the rectangle `width × height` from
    /// `(x, y)`, as [`crate::image::Film::cut`] cuts the image's: a host adds a block's samples to
    /// it and puts it back with [`PassFilm::paste_paths`], the same bits as adding them here.
    pub fn cut_paths(&self, x: u32, y: u32, width: u32, height: u32) -> PassFilm {
        let mut out = PassFilm::region(x, y, width, height, self.mask & PASS_PATHS);
        out.copy_paths(self);
        out
    }

    /// Puts back what [`PassFilm::cut_paths`] cut.
    pub fn paste_paths(&mut self, part: &PassFilm) {
        self.copy_paths(part);
    }

    /// Copies the path passes' sums of the pixels both films hold from `from`.
    fn copy_paths(&mut self, from: &PassFilm) {
        for y in self.origin_y..self.origin_y + self.height {
            for x in self.origin_x..self.origin_x + self.width {
                let (Some(i), Some(j)) = (self.index(x, y), from.index(x, y)) else {
                    continue;
                };
                let planes = [
                    (&mut self.shadow, &from.shadow, 1),
                    (&mut self.shadow_weight, &from.shadow_weight, 1),
                    (&mut self.reflection, &from.reflection, 3),
                    (&mut self.path_weight, &from.path_weight, 1),
                ];
                let lights = self.lights.iter_mut().zip(&from.lights);
                for (to, src, c) in planes.into_iter().chain(lights.map(|(a, b)| (a, b, 3))) {
                    if !to.is_empty() && !src.is_empty() {
                        to[i * c..i * c + c].copy_from_slice(&src[j * c..j * c + c]);
                    }
                }
            }
        }
    }

    /// Writes the exact passes of pixel `(x, y)` (those in the mask).
    #[inline]
    pub fn set_exact(&mut self, x: u32, y: u32, e: &Exact) {
        let Some(i) = self.index(x, y) else {
            return;
        };
        if self.mask & PASS_NORMAL != 0 {
            self.normal[i * 3..i * 3 + 3].copy_from_slice(&[e.normal.x, e.normal.y, e.normal.z]);
        }
        if self.mask & PASS_DEPTH != 0 {
            self.depth[i] = e.depth;
        }
        if self.mask & PASS_PART_ID != 0 {
            self.part_id[i] = e.part_id;
        }
        if self.mask & PASS_MATERIAL_ID != 0 {
            self.material_id[i] = e.material_id;
        }
        if self.mask & PASS_COC != 0 {
            self.coc[i] = e.coc;
        }
    }

    /// The finished passes of the region: the albedo divided by its sample count as
    /// [`crate::image::Film::resolve`] divides (the sum times the `f32` reciprocal; black for a
    /// pixel without samples), the exact planes as they are.
    pub fn resolve(&self) -> Passes {
        let mut albedo = vec![0.0; self.albedo.len()];
        for (i, &w) in self.albedo_weight.iter().enumerate() {
            if w > 0.0 {
                let inv = 1.0 / w;
                for c in 0..3 {
                    albedo[i * 3 + c] = self.albedo[i * 3 + c] * inv;
                }
            }
        }
        // E15: the guide albedo is divided by the albedo's count, the same way.
        let mut guide_albedo = vec![0.0; self.guide_albedo.len()];
        if !guide_albedo.is_empty() {
            for (i, &w) in self.albedo_weight.iter().enumerate() {
                if w > 0.0 {
                    let inv = 1.0 / w;
                    for c in 0..3 {
                        guide_albedo[i * 3 + c] = self.guide_albedo[i * 3 + c] * inv;
                    }
                }
            }
        }
        // The alpha is divided the same way, by its own count of samples.
        let mut alpha = vec![0.0; self.alpha.len()];
        for (i, &w) in self.alpha_weight.iter().enumerate() {
            if w > 0.0 {
                alpha[i] = self.alpha[i] * (1.0 / w);
            }
        }
        // The shadow by its samples off the objects, the others by the image's samples.
        let mean = |sum: &[f32], weight: &[f32], c: usize| {
            let mut out = vec![0.0; sum.len()];
            if sum.is_empty() {
                return out;
            }
            for (i, &w) in weight.iter().enumerate() {
                if w > 0.0 {
                    let inv = 1.0 / w;
                    for k in 0..c {
                        out[i * c + k] = sum[i * c + k] * inv;
                    }
                }
            }
            out
        };
        Passes {
            width: self.width,
            height: self.height,
            mask: self.mask & PASS_ALL,
            shadow: mean(&self.shadow, &self.shadow_weight, 1),
            reflection: mean(&self.reflection, &self.path_weight, 3),
            lights: std::array::from_fn(|g| match &self.lights[g] {
                sum if sum.is_empty() => Vec::new(),
                sum => mean(sum, &self.path_weight, 3),
            }),
            albedo,
            guide_albedo,
            guide_normal: self.guide_normal.clone(),
            normal: self.normal.clone(),
            depth: self.depth.clone(),
            part_id: self.part_id.clone(),
            material_id: self.material_id.clone(),
            coc: self.coc.clone(),
            alpha,
        }
    }
}

/// The finished passes of an image (or a region of it): one plane per pass of `mask`, rows from
/// the top left, the others empty.
#[derive(Clone, Debug, PartialEq)]
pub struct Passes {
    /// Width in pixels.
    pub width: u32,
    /// Height in pixels.
    pub height: u32,
    /// The passes present (known bits only).
    pub mask: u32,
    /// Albedo, 3 per pixel.
    pub albedo: Vec<f32>,
    /// Normal, 3 per pixel.
    pub normal: Vec<f32>,
    /// Depth per pixel.
    pub depth: Vec<f32>,
    /// Part id per pixel.
    pub part_id: Vec<u32>,
    /// Material id per pixel.
    pub material_id: Vec<u32>,
    /// Circle of confusion per pixel.
    pub coc: Vec<f32>,
    /// Coverage per pixel (N2).
    pub alpha: Vec<f32>,
    /// Shadow on the floor per pixel (K8).
    pub shadow: Vec<f32>,
    /// Reflected light, 3 per pixel (K8).
    pub reflection: Vec<f32>,
    /// The light of each light group, 3 per pixel (K8).
    pub lights: [Vec<f32>; LIGHT_GROUPS],
    /// E15: the denoiser's albedo guide through glass, 3 per pixel (empty without
    /// [`PASS_GUIDE_GLASS`]). Not a pass of the contract: [`Passes::planes`] never writes it.
    pub guide_albedo: Vec<f32>,
    /// E15: the denoiser's normal guide through glass, 3 per pixel (empty without it).
    pub guide_normal: Vec<f32>,
}

impl Passes {
    /// Background everywhere: the passes of `mask` over a `width × height` image.
    pub fn new(width: u32, height: u32, mask: u32) -> Passes {
        PassFilm::new(width, height, mask).resolve()
    }

    /// Copies the resolved `region`, whose top-left pixel is `(x, y)` of this image, into it
    /// (the pixels of the region outside the image are left out). Only the passes both hold.
    pub fn copy_region(&mut self, x: u32, y: u32, region: &Passes) {
        let (w, h) = (self.width as usize, self.height as usize);
        let rw = region.width as usize;
        let copy = |dst: &mut Vec<f32>, src: &[f32], channels: usize| {
            if dst.is_empty() || src.is_empty() {
                return;
            }
            for ly in 0..region.height as usize {
                let gy = y as usize + ly;
                if gy >= h {
                    break;
                }
                let gx = x as usize;
                if gx >= w {
                    break;
                }
                let n = rw.min(w - gx) * channels;
                let to = (gy * w + gx) * channels;
                let from = ly * rw * channels;
                dst[to..to + n].copy_from_slice(&src[from..from + n]);
            }
        };
        copy(&mut self.albedo, &region.albedo, 3);
        copy(&mut self.guide_albedo, &region.guide_albedo, 3);
        copy(&mut self.guide_normal, &region.guide_normal, 3);
        copy(&mut self.normal, &region.normal, 3);
        copy(&mut self.depth, &region.depth, 1);
        copy(&mut self.coc, &region.coc, 1);
        copy(&mut self.alpha, &region.alpha, 1);
        copy(&mut self.shadow, &region.shadow, 1);
        copy(&mut self.reflection, &region.reflection, 3);
        for (to, from) in self.lights.iter_mut().zip(&region.lights) {
            copy(to, from, 3);
        }
        let copy_ids = |dst: &mut Vec<u32>, src: &[u32]| {
            if dst.is_empty() || src.is_empty() {
                return;
            }
            for ly in 0..region.height as usize {
                let (gy, gx) = (y as usize + ly, x as usize);
                if gy >= h || gx >= w {
                    break;
                }
                let n = rw.min(w - gx);
                dst[gy * w + gx..gy * w + gx + n].copy_from_slice(&src[ly * rw..ly * rw + n]);
            }
        };
        copy_ids(&mut self.part_id, &region.part_id);
        copy_ids(&mut self.material_id, &region.material_id);
    }

    /// The planes of `mask` (known bits) as 4-byte words, in the order of [`PASS_KEYS`].
    pub fn planes(&self) -> Vec<Plane<'_>> {
        let all = [
            Plane::F32(&self.albedo),
            Plane::F32(&self.normal),
            Plane::F32(&self.depth),
            Plane::U32(&self.part_id),
            Plane::U32(&self.material_id),
            Plane::F32(&self.coc),
            Plane::F32(&self.alpha),
            Plane::F32(&self.shadow),
            Plane::F32(&self.reflection),
        ];
        all.into_iter()
            .chain(self.lights.iter().map(|l| Plane::F32(l)))
            .enumerate()
            .filter(|(i, _)| self.mask & (1 << i) != 0)
            .map(|(_, p)| p)
            .collect()
    }

    /// Bytes of every plane together.
    pub fn byte_len(&self) -> usize {
        self.width as usize * self.height as usize * words_per_pixel(self.mask) * 4
    }

    /// Appends every plane, little-endian, in the order of [`PASS_KEYS`].
    pub fn write_planes(&self, out: &mut Vec<u8>) {
        out.reserve(self.byte_len());
        for plane in self.planes() {
            plane.write(out);
        }
    }
}

/// One pass plane, borrowed.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Plane<'a> {
    /// Floats (everything but the ids).
    F32(&'a [f32]),
    /// Ids.
    U32(&'a [u32]),
}

impl Plane<'_> {
    /// Appends the plane's words, little-endian.
    pub fn write(&self, out: &mut Vec<u8>) {
        match self {
            Plane::F32(v) => v
                .iter()
                .for_each(|x| out.extend_from_slice(&x.to_le_bytes())),
            Plane::U32(v) => v
                .iter()
                .for_each(|x| out.extend_from_slice(&x.to_le_bytes())),
        }
    }

    /// FNV-1a over the little-endian bytes of the words (the hash the parity tests pin).
    pub fn fnv1a(&self) -> u32 {
        let mut hash = 0x811c_9dc5u32;
        let mut eat = |word: [u8; 4]| {
            for byte in word {
                hash = (hash ^ u32::from(byte)).wrapping_mul(0x0100_0193);
            }
        };
        match self {
            Plane::F32(v) => v.iter().for_each(|x| eat(x.to_le_bytes())),
            Plane::U32(v) => v.iter().for_each(|x| eat(x.to_le_bytes())),
        }
        hash
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn masks_follow_the_order_of_the_keys() {
        assert_eq!(PASS_ALL, 0x1_ffff);
        assert_eq!(PASS_X2, 0b11_1111, "the six of X2 stay the six");
        assert_eq!(PASS_SAMPLED, 0b100_0001);
        assert_eq!(PASS_EXACT, 0b11_1110);
        assert_eq!(PASS_PATHS, 0x1_ff80);
        assert_eq!(PASS_LIGHTS, 0x1_fe00);
        assert_eq!(mask_of_keys(""), Ok(0));
        assert_eq!(mask_of_keys("albedo"), Ok(PASS_ALBEDO));
        assert_eq!(
            mask_of_keys("coc, partId,depth"),
            Ok(PASS_COC | PASS_PART_ID | PASS_DEPTH)
        );
        assert_eq!(
            mask_of_keys(&PASS_KEYS.join(",")),
            Ok(PASS_ALL),
            "every key"
        );
        assert_eq!(mask_of_keys("albedo,shadows"), Err("shadows".into()));
        assert_eq!(mask_of_keys("PartId"), Err("PartId".into()), "case matters");
        assert_eq!(
            keys_of_mask(PASS_NORMAL | PASS_COC | 1 << 25),
            ["normal", "coc"]
        );
        assert_eq!(words_per_pixel(PASS_ALL), 39);
        assert_eq!(words_per_pixel(PASS_X2), 10);
        assert_eq!(mask_of_keys("alpha"), Ok(PASS_ALPHA));
        assert_eq!(PASS_KEYS[6], "alpha", "appended at the end");
        assert_eq!(mask_of_keys("shadow"), Ok(PASS_SHADOW));
        assert_eq!(mask_of_keys("reflection"), Ok(PASS_REFLECTION));
        assert_eq!(mask_of_keys("light1"), Ok(PASS_LIGHT1));
        assert_eq!(mask_of_keys("light8"), Ok(1 << 16));
        assert_eq!(words_per_pixel(PASS_ALBEDO | PASS_PART_ID), 4);
        assert_eq!(words_per_pixel(1 << 25), 0, "unknown bits hold nothing");
    }

    #[test]
    fn a_pass_film_starts_as_background_and_resolves_like_the_film() {
        let mut f = PassFilm::region(10, 20, 2, 2, PASS_ALL | 1 << 25);
        assert_eq!(f.mask, PASS_ALL, "unknown bits are dropped");
        let r = f.resolve();
        assert!(r.depth.iter().all(|d| *d == f32::INFINITY));
        assert!(r
            .albedo
            .iter()
            .chain(&r.normal)
            .chain(&r.coc)
            .all(|v| *v == 0.0));
        assert!(r.part_id.iter().chain(&r.material_id).all(|v| *v == 0));
        // Three samples of the albedo: the sum times the f32 reciprocal of three, as a film.
        for c in [0.1, 0.7, 0.3] {
            f.add_albedo(11, 21, Rgb::new(c, 2.0 * c, 0.5));
        }
        f.add_albedo(9, 20, Rgb::WHITE); // outside: ignored
        let sum = 0.1f32 + 0.7 + 0.3;
        assert_eq!(f.resolve().albedo[9], sum * (1.0 / 3.0));
        assert_eq!(f.albedo_weight, [0.0, 0.0, 0.0, 3.0]);
        // Alpha: four samples, three of them on an object, divided by its own count.
        for a in [1.0, 1.0, 0.0, 1.0] {
            f.add_alpha(10, 20, a);
        }
        f.add_alpha(9, 20, 1.0); // outside: ignored
        assert_eq!(f.alpha_weight, [4.0, 0.0, 0.0, 0.0]);
        assert_eq!(f.resolve().alpha, [0.75, 0.0, 0.0, 0.0]);
        // A film without the alpha pass ignores the samples.
        let mut none = PassFilm::new(2, 2, PASS_ALBEDO);
        none.add_alpha(0, 0, 1.0);
        assert!(none.alpha.is_empty() && none.resolve().alpha.is_empty());
        f.set_exact(
            10,
            20,
            &Exact {
                normal: Vec3::new(0.0, 0.0, 1.0),
                depth: 12.5,
                part_id: 3,
                material_id: FLOOR_ID,
                coc: 1.5,
            },
        );
        let r = f.resolve();
        assert_eq!(
            (r.depth[0], r.part_id[0], r.material_id[0], r.coc[0]),
            (12.5, 3, FLOOR_ID, 1.5)
        );
        assert_eq!(r.normal[..3], [0.0, 0.0, 1.0]);
        // Only the planes asked for exist.
        let only = PassFilm::new(4, 4, PASS_DEPTH).resolve();
        assert_eq!(
            (only.depth.len(), only.albedo.len(), only.part_id.len()),
            (16, 0, 0)
        );
        assert_eq!(only.byte_len(), 64);
    }

    #[test]
    fn regions_assemble_into_the_image_and_planes_go_out_in_key_order() {
        let mut whole = Passes::new(3, 2, PASS_ALL);
        let mut tile = PassFilm::region(2, 0, 2, 2, PASS_ALL);
        let e = Exact {
            normal: Vec3::new(1.0, 0.0, 0.0),
            depth: 4.0,
            part_id: 7,
            material_id: 2,
            coc: 0.25,
        };
        tile.set_exact(2, 1, &e);
        tile.set_exact(3, 1, &e); // beyond the image's right edge
        tile.add_albedo(2, 1, Rgb::new(0.5, 0.25, 1.0));
        tile.add_alpha(2, 1, 1.0);
        tile.add_alpha(2, 1, 0.0);
        whole.copy_region(2, 0, &tile.resolve());
        assert_eq!(whole.alpha, [0.0, 0.0, 0.0, 0.0, 0.0, 0.5]);
        assert_eq!(whole.part_id, [0, 0, 0, 0, 0, 7]);
        assert_eq!(whole.depth[5], 4.0);
        assert_eq!(whole.depth[2], f32::INFINITY);
        assert_eq!(whole.albedo[15..18], [0.5, 0.25, 1.0]);
        let mut bytes = Vec::new();
        whole.write_planes(&mut bytes);
        assert_eq!(bytes.len(), whole.byte_len());
        assert_eq!(bytes.len(), 6 * 39 * 4);
        // The part ids come after albedo (18 words), normal (18) and depth (6).
        let at = |w: usize| u32::from_le_bytes(bytes[w * 4..w * 4 + 4].try_into().unwrap());
        assert_eq!(at(18 + 18 + 6 + 5), 7);
        assert_eq!(f32::from_bits(at(18 + 18 + 5)), 4.0);
        assert_eq!(whole.planes().len(), 17);
        assert_ne!(whole.planes()[3].fnv1a(), Plane::U32(&[0; 6]).fnv1a());
    }

    #[test]
    fn the_passes_of_the_paths_divide_by_their_own_samples_and_cut_like_the_film() {
        let sample = |shadow, open, r: f32| PathSample {
            shadow,
            open,
            reflection: Rgb::new(r, 0.5 * r, 0.0),
            lights: std::array::from_fn(|g| Rgb::splat(r * g as f32)),
        };
        let mut f = PassFilm::region(4, 4, 2, 1, PASS_PATHS);
        // Three samples off the objects of four: the shadow is their mean, the reflection the
        // mean of the four.
        for s in [
            sample(0.5, 1.0, 1.0),
            sample(0.25, 1.0, 0.0),
            sample(0.0, 0.0, 4.0),
            sample(0.0, 1.0, 1.0),
        ] {
            f.add_paths(5, 4, &s);
            f.add_paths(6, 4, &s); // outside: ignored
        }
        let r = f.resolve();
        assert_eq!(r.shadow, [0.0, 0.75 * (1.0 / 3.0)]);
        assert_eq!(r.reflection, [0.0, 0.0, 0.0, 1.5, 0.75, 0.0]);
        for (g, l) in r.lights.iter().enumerate() {
            assert_eq!(l[..3], [0.0; 3]);
            assert_eq!(l[3..], [1.5 * g as f32; 3], "group {g}");
        }
        // Some groups alone: only their planes, divided by the same samples.
        let mut two = PassFilm::new(1, 1, PASS_LIGHT1 << 2 | PASS_LIGHT1 << 5);
        two.add_paths(0, 0, &sample(0.0, 0.0, 3.0));
        two.add_paths(0, 0, &sample(0.0, 0.0, 1.0));
        let t = two.resolve();
        assert_eq!((t.planes().len(), t.byte_len()), (2, 24));
        assert_eq!(
            (&t.lights[2], &t.lights[5]),
            (&vec![4.0; 3], &vec![10.0; 3])
        );
        assert!(t.lights[0].is_empty() && t.reflection.is_empty());
        // A pixel wholly on an object has no floor to shade.
        f.add_paths(4, 4, &sample(0.0, 0.0, 0.0));
        assert_eq!(f.resolve().shadow[0], 0.0);
        // Cut, added to and put back: the same sums as adding here.
        let mut whole = f.clone();
        whole.add_paths(5, 4, &sample(0.1, 1.0, 0.3));
        let mut part = f.cut_paths(5, 4, 1, 1);
        part.add_paths(5, 4, &sample(0.1, 1.0, 0.3));
        assert_ne!(f, whole);
        f.paste_paths(&part);
        assert_eq!(f, whole);
        // The other passes are not in the part.
        let all = PassFilm::new(2, 2, PASS_ALL);
        assert_eq!(all.cut_paths(0, 0, 2, 2).mask, PASS_PATHS);
    }

    #[test]
    fn coverage_is_one_on_an_instance_and_zero_on_everything_else() {
        let surface = FirstHit::Surface {
            instance: 0,
            t: 1.0,
            normal: Vec3::new(0.0, 0.0, 1.0),
            albedo: Rgb::WHITE,
        };
        let floor = FirstHit::Floor {
            t: 1.0,
            normal: Vec3::new(0.0, 0.0, 1.0),
        };
        assert_eq!(coverage_of(surface), 1.0);
        assert_eq!(coverage_of(floor), 0.0, "the floor is not an object");
        assert_eq!(coverage_of(FirstHit::Background), 0.0);
    }

    #[test]
    fn the_circle_of_confusion_is_zero_in_focus_and_without_a_lens() {
        let camera = Camera {
            focal_mm: 50.0,
            sensor_mm: 36.0,
            fstop: 2.0,
            focus_dist: 1000.0,
            ..Camera::default()
        };
        assert_eq!(coc_diameter(&camera, 1000.0, 1920), 0.0);
        // A point twice as far: aperture 25 mm × 1/2 = 12.5 mm on the focus plane, where a pixel
        // covers 36 / 1920 × 1000 / 50 = 0.375 mm: 33.3 pixels.
        let c = coc_diameter(&camera, 2000.0, 1920);
        assert!((c - 12.5 / 0.375).abs() < 1.0e-3, "{c}");
        assert_eq!(coc_diameter(&camera, f32::INFINITY, 1920), 0.0);
        assert_eq!(coc_diameter(&camera, 0.0, 1920), 0.0);
        assert_eq!(coc_diameter(&camera, -5.0, 1920), 0.0);
        for pinhole in [
            Camera {
                fstop: 0.0,
                ..camera.clone()
            },
            Camera {
                focus_dist: 0.0,
                ..camera.clone()
            },
            Camera {
                ortho: true,
                ..camera.clone()
            },
        ] {
            assert_eq!(coc_diameter(&pinhole, 2000.0, 1920), 0.0);
        }
    }
}
