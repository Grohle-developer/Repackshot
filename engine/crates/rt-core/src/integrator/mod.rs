//! The path tracer: unidirectional path tracing with next-event estimation and multiple
//! importance sampling (E. Veach, *Robust Monte Carlo Methods for Light Transport Simulation*,
//! PhD thesis, Stanford 1997, ch. 9; J. Kajiya, "The Rendering Equation", SIGGRAPH 1986).
//!
//! At every surface the path (1) adds the emission of what it hit, (2) samples **one** light
//! ([`Lights::sample`]) and traces a shadow ray, (3) samples the BSDF for the next direction.
//! Emitters reached by BSDF-sampled rays (area lights with the `glossy` flag, the environment,
//! sun discs, emissive meshes sampled as lights) are weighted against the light sampling with the
//! power heuristic, and light samples against the BSDF density, so nothing is counted twice.
//!
//! * **Depth**: at most [`RenderSettings::depth`](crate::scene::RenderSettings::depth) surface
//!   interactions (one: direct lighting only). Russian roulette from the third vertex on
//!   survives with probability `max(throughput)`, clamped to `[0.05, 1]`.
//! * **Clamp**: with `clamp_indirect > 0`, every contribution of light that bounced at least
//!   twice before reaching the camera is scaled so that its largest channel is at most that.
//! * **Glass depth** (E14, `RNDR.glass_depth`; 0, and a file without it, is everything above as
//!   it was). A lens of six elements needs about twenty-five specular events to reach its iris and
//!   come back, and one counter at 8 leaves its inside black; the clamp, counting bounces, cuts
//!   what is seen through two glass surfaces. With a glass depth the events are counted apart:
//!   a **specular** event is a straight one (a thin wall) or a sample of a lobe no wider than
//!   [`crate::bsdf::NARROW_ALPHA`] (a smooth dielectric's reflection and refraction, a mirror, a
//!   smooth coat: the *lobe* decides, not the density of the direction drawn, because a smooth
//!   GGX lobe's tail has low density), and every other event is a **diffuse** one. `max_depth`
//!   then counts only the diffuse events and `glass_depth` only the specular ones, and a path
//!   ends when either is spent ([`Prepared::spent`]). Russian roulette starts at the third diffuse
//!   vertex and never at a specular one: a delta chain keeps its weight, so skipping it is
//!   unbiased (the survival probability of the vertices that have it is unchanged). The clamp
//!   counts the vertices since the first one that was not specular, the one itself included:
//!   camera, glass, glass, emitter is not indirect; camera, diffuse, glass, emitter is. All of
//!   it with the paths of only diffuse events, as before, bit for bit.
//! * **Random numbers**: the [`PixelSampler`] of the pixel and sample, with the dimension layout
//!   of [`crate::sampler`]: the same numbers whatever the tile, thread or order.
//! * **Floor**: `FLOR` mode 1 is an infinite Lambertian plane seen by every ray; mode 2 (shadow
//!   catcher) is only seen by camera rays, which see the background darkened by the fraction of
//!   the light reaching the plane that the scene blocks: next-event estimation and one BSDF
//!   sample are evaluated with and without occlusion, and their ratio (in luminance) is the
//!   shadow. With a transparent background the shadow becomes alpha over black.
//! * **Background**: camera rays that escape see the environment (with sun discs flagged
//!   `camera`), the background colour, the background image, or nothing (alpha 0), per
//!   `ENVR.background_mode`. The environment lights the scene in every mode. K3: the environment a
//!   camera ray sees (also through cut-outs and thin walls, and behind a shadow catcher) is
//!   multiplied by the camera's `exterior` factor, and only that: a window darkens, the room it
//!   lights does not.
//!
//! **Glass and other clear materials** (E5). A refracted ray continues inside the solid; the
//! surface it leaves through is told apart by the side the ray arrives from
//! ([`crate::geometry::Hit::outside`]). Inside a solid with an absorption distance the throughput
//! falls by Beer–Lambert, `exp(-σ t)` with `σ = -ln(base_color) / absorption_mm` per channel.
//! Shadow rays are stopped by refracting surfaces (the light that crosses a solid arrives by the
//! paths that refract, the caustics); thin walls and cut-outs let them through attenuated by what
//! a straight ray keeps ([`Bsdf::straight_transmittance`], `1 - opacity`).
//!
//! **Straight events.** A cut-out the ray passes (probability `1 - opacity`, decided by a hashed
//! dimension of its own, [`cutout_dim`]) and a thin wall's straight transmission do not change
//! the direction. They are not scattering for multiple importance sampling: the ray keeps the
//! density of the last real vertex, and the distance travelled since it, so an emitter found
//! behind them is weighted exactly against the shadow ray that next-event estimation sent through
//! them from that vertex. A camera ray that only went straight is still a camera ray: it sees the
//! background and the lights flagged `camera`. A cut-out pass is not a path vertex (at most
//! [`MAX_CUTOUTS`] per path); a thin wall is.
//!
//! **Scattering media** (E9b, [`medium`]): inside a clear solid whose material has
//! `scatter_mm`, the path takes a random walk instead of a straight segment, with no light
//! sampled inside. A walk that did not scatter hands the path to the surface it reached, as clear
//! glass does; one that scattered leaves through a vertex shaded by the exit lobe
//! ([`Bsdf::medium_exit`]) instead of the surface's own BSDF: next-event estimation and the next
//! direction there are those of any surface. A walk does not see lights inside the solid, and its
//! exit vertex no cut-out or floor.
//!
//! **Thin walls around a medium** (E9b, an approximation): a shadow ray from an exit vertex, and
//! only from one, crosses a smooth clear wall where the light refracting through it would leave
//! it within [`WALL_MAX_MM`] by a face within 15° of the first, as if the two refractions
//! cancelled: it keeps the Fresnel transmittance in and out and the wall's absorption over that
//! path, and goes on in its own direction from the far face; a thicker, rougher or coated wall
//! still stops it (a liquid in a glass bottle sees the lights through the bottle's side). For multiple importance sampling, a BSDF sample of the exit vertex that
//! refracts in and out of such a wall is one straight event of that vertex (it keeps its density
//! and its distance), so a light it finds behind the wall is weighted against those shadow rays.
//! With caustics, light of photon lights through a wall is the photon map's, as through any
//! caster.
//!
//! **Nested dielectrics** (S7, [`nested`]): in a scene where some material has a priority above 0
//! a path keeps the list of the clear solids it is inside. A surface that does not change the
//! medium (entering a solid of lower priority than the one it is in, leaving one that is not the
//! one it is in) is crossed straight, as a cut-out is (a straight event for multiple importance
//! sampling); at the others the clear part refracts at the ratio of the indices on either side,
//! and the inside's absorption and scattering are those of the solid of highest priority. A walk
//! of a scattering medium still ends at the first surface it meets and leaves by its own index,
//! and the photons of the caustics follow the plain rule. Without priorities none of this runs.
//!
//! **Anisotropy**: the shading frame's tangent runs around the instance's local Z axis through
//! the centre of its mesh's bounds (the radial tangent Blender uses by default, which the
//! catalogue's brushed metals are tuned for), projected onto the tangent plane; where that
//! degenerates, the instance's X axis; then any.

pub mod dispersion;
pub mod guide;
pub mod medium;
pub mod nested;
pub mod smoke;
pub mod volume;

use crate::bevel::BevelSetup;
use crate::bitmap::Image;
use crate::bsdf::forward::Forward;
use crate::bsdf::{Bsdf, Lobes};
use crate::caustics::{gather_at, gather_catcher, CausticSetup, PhotonMap};
use crate::color::Rgb;
use crate::fmath;
use crate::geometry::{Geometry, Hit, RayClass, RayHit};
use crate::guiding::{GuideTree, PathRecord};
use crate::light::{Lights, Receiver, Scattered, NO_LINK};
use crate::math::{offset_origin, Frame, Ray, Vec3};
use crate::pattern::{PatternSetup, Tint};
use crate::program::{ProgramSetup, Resolved};
use crate::sampler::{
    bounce_dim, cutout_dim, fibre_dim, PixelSampler, DIM_DISPERSION, OFFSET_BSDF, OFFSET_LIGHT,
    OFFSET_LIGHT_SELECT, OFFSET_ROULETTE,
};
use crate::scene::PartSet;
use crate::scene::{
    Background, FloorMode, Material, Scene, BACKPLATE_FIT, BACKPLATE_STRETCH, INSTANCE_ONE_SIDED,
    LIGHT_GROUPS, MATERIAL_FLAG_THIN, NO_BITMAP,
};
use crate::simd::Isa;
use crate::texture::{Footprint, TextureSetup, Textured};
use std::sync::Arc;

/// Most cut-outs a path passes through (beyond them they are opaque).
pub const MAX_CUTOUTS: u32 = 64;
/// Most surfaces a shadow ray crosses through thin walls and cut-outs before it counts as
/// blocked.
pub const MAX_SHADOW_CROSSINGS: u32 = 32;
/// Thickest wall (along the shadow ray) that a shadow ray from a medium's exit vertex crosses, mm.
pub const WALL_MAX_MM: f32 = 5.0;
/// Least cosine between the normals of the two faces of such a wall (15°).
pub const WALL_MIN_COS: f32 = 0.965_925_8;
/// Roughest such wall.
pub const WALL_MAX_ROUGHNESS: f32 = 0.05;
/// Least density, per steradian, of a BSDF sample after which a path still sees small clear
/// particles refract (S4b): a lobe this narrow (a GGX of roughness about 0.15 or smoother: a
/// mirror, clear glass, a smooth coat) shows them as sharply as the camera does; a broader one
/// would make caustics of them.
pub const SHARP_PDF: f32 = 100.0;

/// Nearest-hit and shadow queries against the scene geometry. The particles of the ambient
/// effects (S4a) are seen by each kind of ray as their flags say ([`RayClass`]); a tracer that
/// knows no particles answers every query with [`Tracer::trace`].
pub trait Tracer {
    /// Nearest hit of a scattered ray within `[t_min, t_max]`.
    fn trace(&self, ray: &Ray) -> Option<RayHit>;
    /// True when anything that casts shadows blocks `ray` within `[t_min, t_max]`.
    fn occluded(&self, ray: &Ray) -> bool;
    /// Nearest hit of a camera ray (particles seen by the camera, widened to the minimum size).
    fn trace_camera(&self, ray: &Ray) -> Option<RayHit> {
        self.trace(ray)
    }
    /// Nearest hit of a shadow ray (particles that cast shadows): what a shadow ray crossing cut-outs
    /// and thin walls meets next.
    fn trace_shadow(&self, ray: &Ray) -> Option<RayHit> {
        self.trace(ray)
    }
    /// Nearest hit of a ray of a path that scattered off a rough lobe (S4b): the particles seen in
    /// reflections, but the clear ones only when they cast shadows ([`RayClass::Rough`]).
    fn trace_rough(&self, ray: &Ray) -> Option<RayHit> {
        self.trace(ray)
    }
}

/// The BVH of a [`Geometry`], on one SIMD path.
#[derive(Clone, Copy, Debug)]
pub struct BvhTracer<'a> {
    /// The geometry.
    pub geometry: &'a Geometry,
    /// SIMD path of the traversal (every path gives the same answers).
    pub isa: Isa,
}

impl Tracer for BvhTracer<'_> {
    #[inline]
    fn trace(&self, ray: &Ray) -> Option<RayHit> {
        self.geometry
            .trace_class(ray, self.isa, RayClass::Secondary)
    }

    #[inline]
    fn occluded(&self, ray: &Ray) -> bool {
        self.geometry
            .occluded_class(ray, self.isa, RayClass::Shadow)
    }

    #[inline]
    fn trace_camera(&self, ray: &Ray) -> Option<RayHit> {
        self.geometry.trace_class(ray, self.isa, RayClass::Camera)
    }

    #[inline]
    fn trace_shadow(&self, ray: &Ray) -> Option<RayHit> {
        self.geometry.trace_class(ray, self.isa, RayClass::Shadow)
    }

    #[inline]
    fn trace_rough(&self, ray: &Ray) -> Option<RayHit> {
        self.geometry.trace_class(ray, self.isa, RayClass::Rough)
    }
}

/// The background image, fitted to the frame.
#[derive(Clone, Debug, PartialEq)]
struct Backplate {
    image: Arc<Image>,
    fit: u32,
    /// The output frame inside the rendered image: `[u0, v0, u1, v1]`.
    rect: [f32; 4],
    /// Width over height of the output frame and of the image.
    frame_aspect: f32,
    image_aspect: f32,
}

impl Backplate {
    /// The image at the screen position `(u, v)` of the rendered image (`None`: the background
    /// colour, outside a fitted image).
    fn lookup(&self, screen: (f32, f32)) -> Option<Rgb> {
        let [u0, v0, u1, v1] = self.rect;
        let mut u = (screen.0 - u0) / (u1 - u0);
        let mut v = (screen.1 - v0) / (v1 - v0);
        if self.fit != BACKPLATE_STRETCH {
            // Fill crops the image's longer side, fit shows all of it and leaves a band of
            // background colour along the frame's longer side. `k` is below one for an image
            // wider than the frame.
            let fit = self.fit == BACKPLATE_FIT;
            let k = self.frame_aspect / self.image_aspect;
            if self.image_aspect > self.frame_aspect {
                if fit {
                    v = 0.5 + (v - 0.5) * (1.0 / k);
                } else {
                    u = 0.5 + (u - 0.5) * k;
                }
            } else if fit {
                u = 0.5 + (u - 0.5) * k;
            } else {
                v = 0.5 + (v - 0.5) * (self.image_aspect / self.frame_aspect);
            }
        }
        if self.fit == BACKPLATE_FIT && !((0.0..=1.0).contains(&u) && (0.0..=1.0).contains(&v)) {
            return None;
        }
        Some(
            self.image
                .bilinear(u.clamp(0.0, 1.0), v.clamp(0.0, 1.0), false),
        )
    }
}

/// What the integrator needs besides the scene, computed once per scene (lights, their
/// selection distribution, background and floor settings).
#[derive(Clone, Debug, PartialEq)]
pub struct Prepared {
    pub(crate) lights: Lights,
    background: Background,
    background_color: Rgb,
    backplate: Option<Backplate>,
    pub(crate) floor_mode: FloorMode,
    pub(crate) floor_z: f32,
    pub(crate) floor_bsdf: Bsdf,
    pub(crate) max_depth: u32,
    /// E14: the specular budget (0: the old single counter, see [`Prepared::spent`]).
    pub(crate) glass_depth: u32,
    clamp_indirect: f32,
    /// Used for instances whose material index is out of range.
    fallback: Material,
    /// Per instance: shadow rays may pass it (a cut-out or a thin wall).
    passable: Vec<bool>,
    any_passable: bool,
    /// Per material: the absorption coefficients per millimetre of its inside, if any (none for
    /// a scattering medium, which absorbs as it walks).
    pub(crate) media: Vec<Option<Rgb>>,
    /// Per material: the scattering medium of its inside, if any (E9b).
    pub(crate) scattering: Vec<Option<medium::ScatterMedium>>,
    /// Per material: a wall that shadow rays from a medium's exit vertex may cross (E9b).
    walls: Vec<bool>,
    /// The walks leave through the surface's own BSDF instead of the exit lobe (tests: the exact
    /// boundary, [`medium::WalkPath::exact`]).
    pub(crate) exact_media: bool,
    /// Shadow rays from exit vertices cross thin walls (always, but for the tests' reference).
    pub(crate) exit_walls: bool,
    /// Smooth clear particles leave their non-delta lights to their BSDF rays (always, but for the
    /// tests' reference, S4b).
    pub(crate) mirror_particles: bool,
    /// The scene has particles (S4b: without them a path skips every check of theirs).
    particles: bool,
    /// The scene has strands (S8: without them a path skips the fibre scattering).
    pub(crate) strands: bool,
    /// Per instance with an anisotropic material: the world centre and axis of its tangents.
    tangent_axes: Vec<Option<(Vec3, Vec3, Vec3)>>,
    /// The caustics of the scene (`RNDR.caustic_photons` above zero and something to focus
    /// light: [`crate::caustics`]).
    pub(crate) caustics: Option<CausticSetup>,
    /// The edge bevel of every instance ([`crate::bevel`], E6).
    pub(crate) bevel: BevelSetup,
    /// The procedural pattern of every instance ([`crate::pattern`], E6).
    pub(crate) patterns: PatternSetup,
    /// The image textures and labels of every instance ([`crate::texture`], M2b).
    pub(crate) textures: TextureSetup,
    /// The material programs of every instance ([`crate::program`], M3b).
    pub(crate) programs: ProgramSetup,
    /// The rain, dust and snow on the instances ([`crate::weather`], S3c).
    pub(crate) weather: crate::weather::WeatherSetup,
    /// S7: the nested-dielectric priority of every material; empty when none is above 0 (then
    /// every path follows the plain rule, [`nested`]).
    priorities: Vec<u32>,
    /// S5: the ambient volumes ([`volume`]); `None` for a scene without any, which no path looks
    /// at.
    pub(crate) volumes: Option<volume::VolumeSet>,
    /// K5: the path guide ([`crate::guiding`]), trained before the image; `None` without guiding.
    guide: Option<Arc<GuideTree>>,
}

/// True when a shadow ray from a medium's exit vertex may cross a solid of `m` (E9b): smooth,
/// wholly clear glass without a medium of its own, a coat or a cut-out.
fn is_wall(m: &Material) -> bool {
    medium::is_clear_solid(m)
        && medium::of(m).is_none()
        && (m.kind == crate::scene::MATERIAL_GLASS || m.metallic <= 0.0)
        && m.transmission >= 1.0
        && m.roughness <= WALL_MAX_ROUGHNESS
        && m.coat <= 0.0
        && m.opacity >= 1.0
}

/// Absorption coefficients (per millimetre) of a clear material with an absorption distance.
fn medium_of(m: &Material) -> Option<Rgb> {
    let clear = m.transmission > 0.0 && m.metallic < 1.0 && m.flags & MATERIAL_FLAG_THIN == 0;
    if !(clear && m.absorption_mm > 0.0 && !m.is_emissive()) {
        return None;
    }
    let sigma = m
        .base_color
        .map(|c| -fmath::ln(c.clamp(1.0e-4, 1.0)) / m.absorption_mm);
    (sigma.r > 0.0 || sigma.g > 0.0 || sigma.b > 0.0).then_some(sigma)
}

impl Prepared {
    /// Prepares `scene` for rendering. A scene that asks for path guiding (K5,
    /// [`crate::guiding`]) has its guide trained here, on this thread; a host with threads calls
    /// [`Prepared::untrained`] and [`Prepared::train`] instead (the same bits).
    pub fn new(scene: &Scene) -> Prepared {
        let mut prepared = Prepared::untrained(scene);
        prepared.train(scene, Isa::detect(), &crate::guiding::Serial);
        prepared
    }

    /// [`Prepared::new`] without training the path guide (the image renders unguided until
    /// [`Prepared::train`]).
    pub fn untrained(scene: &Scene) -> Prepared {
        let env = &scene.environment;
        let backplate = (env.backplate_map != NO_BITMAP)
            .then(|| scene.bitmaps.get(env.backplate_map as usize))
            .flatten()
            .map(|b| {
                let (w, h) = (scene.render.width.max(1), scene.render.height.max(1));
                let [u0, v0, u1, v1] = env.backplate_rect;
                let rect = if u1 > u0 && v1 > v0 {
                    [u0, v0, u1, v1]
                } else {
                    [0.0, 0.0, 1.0, 1.0]
                };
                Backplate {
                    image: b.image.clone(),
                    fit: env.backplate_fit,
                    frame_aspect: ((rect[2] - rect[0]) * w as f32)
                        / ((rect[3] - rect[1]) * h as f32),
                    image_aspect: b.image.width as f32 / b.image.height as f32,
                    rect,
                }
            });
        let background = match env.background() {
            Background::Backplate if backplate.is_none() => Background::Color,
            other => other,
        };
        let instances = scene.geometry.instances();
        // Instances, then the particle sets (whose hits report the instances' count plus their
        // index).
        let material = |i: usize| {
            scene
                .geometry
                .material_of(i as u32)
                .and_then(|id| scene.materials.get(id as usize))
        };
        // A particle disc is a thin wall whatever its material says (S3: a set that mixes shapes
        // may have some).
        let disc = |i: usize| {
            scene
                .geometry
                .particle_set(i as u32)
                .is_some_and(|set| set.has_discs())
        };
        // M2b: an alpha image makes the opacity vary over the surface; M3b: so does a program.
        let textures = TextureSetup::new(scene);
        let programs = ProgramSetup::new(scene);
        // S3c: the drops' caps are crossed straight by shadow rays, as small clear particles are.
        let weather = crate::weather::WeatherSetup::new(scene);
        // Small clear particles that cast shadows are crossed straight by shadow rays (S4b).
        let clear = |i: usize| {
            scene
                .geometry
                .particle_set(i as u32)
                .is_some_and(|set| set.is_clear() && set.params().visible_to(rt_sim::FLAG_SHADOW))
        };
        let passable: Vec<bool> = (0..instances.len() + scene.geometry.particle_sets().len())
            .map(|i| {
                material(i).is_some_and(|m| {
                    let thin = m.flags & MATERIAL_FLAG_THIN != 0 || disc(i);
                    weather.is_caps(i as u32)
                        || !m.is_emissive()
                            && (m.opacity < 1.0
                                || textures.has_alpha(i as u32)
                                || programs.see_through(i as u32)
                                || clear(i)
                                || (thin
                                    && m.transmission > 0.0
                                    && (m.metallic < 1.0
                                        || m.kind == crate::scene::MATERIAL_GLASS)))
                })
            })
            .collect();
        let tangent_axes = (0..instances.len())
            .map(|i| {
                let m = material(i)?;
                if m.anisotropy.is_nan() || m.anisotropy <= 0.0 || m.is_emissive() {
                    return None;
                }
                let inst = &instances[i];
                let mesh = scene.geometry.meshes().get(inst.mesh as usize)?;
                let centre = inst.transform.point(mesh.bounds().centroid());
                let axis = inst.transform.vector(Vec3::new(0.0, 0.0, 1.0)).normalize();
                let x_axis = inst.transform.vector(Vec3::new(1.0, 0.0, 0.0)).normalize();
                Some((centre, axis, x_axis))
            })
            .collect();
        let lights = Lights::new(scene);
        let caustics = CausticSetup::new(scene, &lights);
        Prepared {
            lights,
            background,
            background_color: env.background_color.map(|v| v.max(0.0)),
            backplate,
            floor_mode: scene.floor.mode,
            floor_z: scene.floor.z,
            floor_bsdf: Bsdf::lambert(scene.floor.color),
            max_depth: scene.render.depth(),
            glass_depth: scene.render.glass(),
            clamp_indirect: scene.render.clamp_indirect,
            fallback: Material::default(),
            any_passable: passable.iter().any(|&p| p),
            passable,
            media: scene
                .materials
                .iter()
                .map(|m| medium::of(m).map_or_else(|| medium_of(m), |_| None))
                .collect(),
            scattering: scene.materials.iter().map(medium::of).collect(),
            walls: scene.materials.iter().map(is_wall).collect(),
            exact_media: false,
            exit_walls: true,
            mirror_particles: true,
            particles: !scene.geometry.particle_sets().is_empty(),
            strands: !scene.geometry.strand_sets().is_empty(),
            tangent_axes,
            caustics,
            bevel: BevelSetup::new(scene),
            patterns: PatternSetup::new(scene),
            textures,
            programs,
            weather,
            priorities: if scene.priorities.iter().any(|&p| p > 0) {
                (0..scene.materials.len())
                    .map(|i| scene.priorities.get(i).copied().unwrap_or(0))
                    .collect()
            } else {
                Vec::new()
            },
            volumes: volume::VolumeSet::build(&scene.volumes, &scene.smoke),
            guide: None,
        }
    }

    /// K5: trains the path guide of a scene that asks for one ([`crate::guiding::wanted`]) and is
    /// not trained yet, on `parallel`'s threads; returns the rays the training cast (0: nothing to
    /// do). The guide is the same bits for any thread count.
    pub fn train(
        &mut self,
        scene: &Scene,
        isa: Isa,
        parallel: &dyn crate::guiding::Parallel,
    ) -> u64 {
        if self.guide.is_some() || !crate::guiding::wanted(scene) {
            return 0;
        }
        let (tree, rays) = crate::guiding::train(scene, self, isa, parallel);
        self.guide = Some(Arc::new(tree));
        rays
    }

    /// K5: sets the path guide (a training of its own, [`crate::guiding::train_by`]; `None`
    /// renders without guiding).
    pub fn set_guide(&mut self, guide: Option<GuideTree>) {
        self.guide = guide.map(Arc::new);
    }

    /// K5: the path guide, when the scene is guided and trained.
    pub fn guide(&self) -> Option<&GuideTree> {
        self.guide.as_deref()
    }

    /// K5: true when the scene asks for path guiding and its guide is not trained yet.
    pub fn needs_training(&self, scene: &Scene) -> bool {
        self.guide.is_none() && crate::guiding::wanted(scene)
    }

    /// S7: whether the scene's clear solids nest by priority ([`nested`]).
    pub fn nested(&self) -> bool {
        !self.priorities.is_empty()
    }

    /// S7: the clear solid of instance `i` as the interior list holds it (its priority and index),
    /// when the scene nests and the instance is a clear solid (not a particle set, not a thin
    /// wall, not an emitter or a metal).
    fn nested_solid(&self, scene: &Scene, i: u32) -> Option<nested::Entry> {
        if self.priorities.is_empty() || scene.geometry.particle_set(i).is_some() {
            return None;
        }
        let id = self.material_id(scene, i)?;
        let m = &scene.materials[id];
        medium::is_clear_solid(m).then(|| nested::Entry {
            instance: i,
            priority: self.priorities[id],
            ior: m.ior.max(1.0),
        })
    }

    /// S7: the absorption and the scattering medium inside the solid a path is in.
    fn inside_of(
        &self,
        scene: &Scene,
        top: Option<nested::Entry>,
    ) -> (Option<Rgb>, Option<medium::ScatterMedium>) {
        match top {
            Some(t) => (
                self.medium_inside(scene, t.instance),
                self.scattering_of(scene, t.instance),
            ),
            None => (None, None),
        }
    }

    /// True when the scene renders caustics from a photon map ([`crate::caustics`]): it asks for
    /// photons and has lights and surfaces that focus them. A host traces a [`PhotonMap`] per
    /// sample index then, and hands it to the tile renderer.
    pub fn has_caustics(&self) -> bool {
        self.caustics.is_some()
    }

    /// The prepared lights.
    pub fn lights(&self) -> &Lights {
        &self.lights
    }

    /// Ray parameter where `ray` meets the floor plane, if the floor is there for this ray.
    pub(crate) fn floor_t(&self, ray: &Ray, camera_ray: bool) -> f32 {
        let present = match self.floor_mode {
            FloorMode::None => false,
            FloorMode::Visible => true,
            FloorMode::ShadowCatcher => camera_ray,
        };
        if !present || ray.dir.z == 0.0 {
            return f32::INFINITY;
        }
        let t = (self.floor_z - ray.origin.z) / ray.dir.z;
        if t > ray.t_min && t < ray.t_max {
            t
        } else {
            f32::INFINITY
        }
    }

    /// The scattering medium inside a solid of instance `i`, if any. The particles of the ambient
    /// effects (S4a), whose hits report indices past the instances, never hold one: a drop, a
    /// bubble or a mote is crossed as clear glass, or absorbs.
    fn scattering_of(&self, scene: &Scene, i: u32) -> Option<medium::ScatterMedium> {
        let id = scene.geometry.instances().get(i as usize)?.material_id;
        self.scattering.get(id as usize).copied().flatten()
    }

    /// The material of instance `i` (or of the particle set whose hits report `i`).
    pub(crate) fn material<'a>(&'a self, scene: &'a Scene, i: u32) -> &'a Material {
        scene
            .geometry
            .material_of(i)
            .and_then(|id| scene.materials.get(id as usize))
            .unwrap_or(&self.fallback)
    }

    /// The material of particle `id` of the set whose hits report `i`, tinted by the particle's
    /// own variation (`rt_sim::tint_factor`); a disc's is always a thin wall (a flake has no
    /// inside). `None` for an instance, or a particle that is not a disc of a set without tints.
    pub(crate) fn particle_material(&self, scene: &Scene, i: u32, id: u32) -> Option<Material> {
        let set = scene.geometry.particle_set(i)?;
        let params = set.params();
        let disc = set.is_disc(id);
        let tinted = params.tint_var > 0.0 || params.palette_count > 0;
        if !(tinted || disc) {
            return None;
        }
        let m = self.material(scene, i);
        let mut out = m.clone();
        if tinted {
            let [r, g, b] = rt_sim::tint_factor(params, set.tint(id));
            out.base_color = m.base_color * Rgb::new(r, g, b);
        }
        if disc {
            out.flags |= MATERIAL_FLAG_THIN;
        }
        Some(out)
    }

    /// The forward lobe of the particles of the set whose hits report `i` (S4b), made of `m` (the
    /// particle's material, tinted): the effect's share and asymmetry, the material's colour as its
    /// albedo. `None` for an instance, an effect without one, or an emissive or transmissive
    /// material (whose rays the lobe could not tell from its refraction).
    pub(crate) fn forward_lobe(&self, scene: &Scene, i: u32, m: &Material) -> Option<Forward> {
        let params = scene.geometry.particle_set(i)?.params();
        let lobe = Forward::new(params.forward, params.forward_g, m.base_color);
        (lobe.is_on() && !m.is_emissive() && m.transmission <= 0.0).then_some(lobe)
    }

    /// The absorption inside what instance `i` (or the particle set of `i`) is made of: none for a
    /// set of discs, which have no inside (the discs of a mix are thin walls by their material:
    /// nothing goes into them).
    fn medium_inside(&self, scene: &Scene, i: u32) -> Option<Rgb> {
        if scene
            .geometry
            .particle_set(i)
            .is_some_and(|set| set.all_discs())
        {
            return None;
        }
        let id = scene.geometry.material_of(i)?;
        self.media.get(id as usize).copied().flatten()
    }

    /// What a ray crossing the surface it met (`hit`, with its `details`) straight keeps, and
    /// where it goes on from: a cut-out lets `1 - opacity` through and a thin wall its straight
    /// transmittance, from just behind it. A small clear particle that is not a thin wall itself
    /// ([`crate::geometry::ParticleSet::is_clear`]: a drop) is crossed whole and without refraction
    /// (S4b): it keeps the straight transmittance of a thin wall of the particle's material (the
    /// Fresnel of both faces and its tint) and goes on from beyond the particle's far side.
    fn straight_through(&self, scene: &Scene, r: &Ray, hit: RayHit, details: &Hit) -> (Rgb, Vec3) {
        // A particle's own tint and thinness.
        let own = self.particle_material(scene, hit.instance, hit.triangle);
        let m = match &own {
            Some(m) => m,
            None => self.material(scene, hit.instance),
        };
        // M3b: what its program makes of it there.
        let programmed = self.programs.at_shadow(scene, details, r.dir, m);
        let m = programmed.as_ref().unwrap_or(m);
        // M2b: the opacity, tint and transmission its textures give it there.
        let textured = self.textures.at_shadow(scene, details, m);
        let m = textured.as_ref().unwrap_or(m);
        // S3c: and the rain, dust and snow on it.
        let weathered = self.weather.at(scene, details, m);
        let m = weathered.as_ref().unwrap_or(m);
        let cos = details.geometric_normal.dot(r.dir);
        let opacity = m.opacity.clamp(0.0, 1.0);
        // S3c: a drop's cap is crossed straight, as a thin wall of water.
        if self.weather.is_caps(hit.instance) {
            let mut wall = m.clone();
            wall.flags |= MATERIAL_FLAG_THIN;
            return (
                Bsdf::principled(&wall).straight_transmittance(cos),
                offset_origin(details.point, -details.geometric_normal),
            );
        }
        let drop = scene
            .geometry
            .particle_set(hit.instance)
            .filter(|set| set.is_clear() && m.flags & MATERIAL_FLAG_THIN == 0);
        if let Some(set) = drop {
            let mut wall = m.clone();
            wall.flags |= MATERIAL_FLAG_THIN;
            let through = Bsdf::principled(&wall).straight_transmittance(cos) * opacity
                + Rgb::splat(1.0 - opacity);
            let far = r.at(set.exit(hit.triangle, r, hit.t, false));
            return (through, offset_origin(far, set.normal(hit.triangle, far)));
        }
        let through =
            Bsdf::principled(m).straight_transmittance(cos) * opacity + Rgb::splat(1.0 - opacity);
        (
            through,
            offset_origin(details.point, -details.geometric_normal),
        )
    }

    /// Follows `ray` through the cut-outs, thin walls and small clear particles it meets: what a
    /// straight ray keeps up to the first surface that stops it, and that surface's distance
    /// (infinite when nothing does; the visible floor stops it too).
    fn walk<T: Tracer>(&self, scene: &Scene, tracer: &T, ray: &Ray) -> (Rgb, f32) {
        let floor = if self.floor_mode == FloorMode::Visible {
            self.floor_t(ray, false)
        } else {
            f32::INFINITY
        };
        if !self.any_passable {
            let blocker = tracer.trace_shadow(ray).map_or(f32::INFINITY, |h| h.t);
            return (Rgb::WHITE, blocker.min(floor));
        }
        let mut keep = Rgb::WHITE;
        let mut r = *ray;
        let mut travelled = 0.0f32;
        for _ in 0..MAX_SHADOW_CROSSINGS {
            let Some(hit) = tracer.trace_shadow(&r) else {
                return (keep, floor);
            };
            let t = travelled + hit.t;
            if t >= floor {
                return (keep, floor);
            }
            if !self
                .passable
                .get(hit.instance as usize)
                .copied()
                .unwrap_or(false)
            {
                return (keep, t);
            }
            let Some(details) = scene.geometry.hit_details(&r, hit) else {
                return (keep, t);
            };
            let (through, origin) = self.straight_through(scene, &r, hit, &details);
            keep = keep * through;
            if keep.r.max(keep.g).max(keep.b) <= 0.0 {
                return (Rgb::BLACK, t);
            }
            travelled += (origin - r.origin).dot(r.dir);
            let mut next = Ray::new(origin, r.dir);
            next.t_max = ray.t_max - travelled;
            if next.t_max.is_nan() || next.t_max <= next.t_min {
                return (keep, f32::INFINITY);
            }
            r = next;
        }
        (Rgb::BLACK, travelled)
    }

    /// Shadow-ray test: `None` when the geometry or the visible floor blocks `ray`, else what
    /// passes (white unless it crossed cut-outs or thin walls).
    fn shadow<T: Tracer>(&self, scene: &Scene, tracer: &T, ray: &Ray) -> Option<Rgb> {
        if !self.any_passable {
            let blocked = (self.floor_mode == FloorMode::Visible
                && self.floor_t(ray, false) < f32::INFINITY)
                || tracer.occluded(ray);
            return (!blocked).then_some(Rgb::WHITE);
        }
        let (keep, blocker) = self.walk(scene, tracer, ray);
        (blocker == f32::INFINITY && peak(keep) > 0.0).then_some(keep)
    }

    /// [`Prepared::shadow`] for a light with a shadow link (L8): only the parts of `set` block the
    /// ray (a part that is not one is crossed as if it were not there; the floor too). A cut-out
    /// or thin wall of a part that casts the shadow is crossed as in [`Prepared::shadow`]; what lies
    /// behind a part that does not cast it is tested from there on.
    fn shadow_linked<T: Tracer>(
        &self,
        scene: &Scene,
        tracer: &T,
        ray: &Ray,
        set: &PartSet,
    ) -> Option<Rgb> {
        let floor = if self.floor_mode == FloorMode::Visible && set.passes(None) {
            self.floor_t(ray, false)
        } else {
            f32::INFINITY
        };
        let mut keep = Rgb::WHITE;
        let mut r = *ray;
        let mut travelled = 0.0f32;
        for _ in 0..MAX_SHADOW_CROSSINGS {
            let Some(hit) = tracer.trace_shadow(&r) else {
                return (floor == f32::INFINITY && peak(keep) > 0.0).then_some(keep);
            };
            if travelled + hit.t >= floor {
                return None;
            }
            let origin = if !set.passes(Some(hit.instance)) {
                r.at(hit.t)
            } else if self
                .passable
                .get(hit.instance as usize)
                .copied()
                .unwrap_or(false)
            {
                let details = scene.geometry.hit_details(&r, hit)?;
                let (through, origin) = self.straight_through(scene, &r, hit, &details);
                keep = keep * through;
                if peak(keep) <= 0.0 {
                    return None;
                }
                origin
            } else {
                return None;
            };
            travelled += (origin - r.origin).dot(r.dir);
            let mut next = Ray::new(origin, r.dir);
            next.t_max = ray.t_max - travelled;
            if next.t_max.is_nan() || next.t_max <= next.t_min {
                return (floor == f32::INFINITY).then_some(keep);
            }
            r = next;
        }
        None
    }

    /// [`Prepared::shadow`] for the tests of other modules (M2b: shadow rays through cut-outs of
    /// an alpha image).
    #[cfg(test)]
    pub(crate) fn shadow_for_tests<T: Tracer>(
        &self,
        scene: &Scene,
        tracer: &T,
        ray: &Ray,
    ) -> Option<Rgb> {
        self.shadow(scene, tracer, ray)
    }

    /// The shadow test of a medium's exit vertex (E9b): [`Prepared::shadow`], and the ray also
    /// crosses thin smooth walls ([`Prepared::far_face`]) as if the two refractions cancelled,
    /// keeping the Fresnel transmittance in and out and the wall's absorption over the refracted
    /// path inside (its tint at each face without an absorption distance), and going on in its
    /// own direction from the far face. Also says whether it crossed a wall.
    fn shadow_from_exit<T: Tracer>(
        &self,
        scene: &Scene,
        tracer: &T,
        ray: &Ray,
    ) -> Option<(Rgb, bool)> {
        let floor = if self.floor_mode == FloorMode::Visible {
            self.floor_t(ray, false)
        } else {
            f32::INFINITY
        };
        let mut keep = Rgb::WHITE;
        let mut r = *ray;
        let mut travelled = 0.0f32;
        let mut walls = false;
        for _ in 0..MAX_SHADOW_CROSSINGS {
            // The particles that cast shadows (S4a), as for any shadow ray.
            let Some(hit) = tracer.trace_shadow(&r) else {
                return (floor == f32::INFINITY && peak(keep) > 0.0).then_some((keep, walls));
            };
            if travelled + hit.t >= floor {
                return None;
            }
            let details = scene.geometry.hit_details(&r, hit)?;
            // A particle's own tint and thinness.
            let own = self.particle_material(scene, hit.instance, hit.triangle);
            let m = match &own {
                Some(m) => m,
                None => self.material(scene, hit.instance),
            };
            // M3b: what its program makes of it there.
            let programmed = self.programs.at_shadow(scene, &details, r.dir, m);
            let m = programmed.as_ref().unwrap_or(m);
            // M2b: the opacity, tint and transmission its textures give it there.
            let textured = self.textures.at_shadow(scene, &details, m);
            let m = textured.as_ref().unwrap_or(m);
            // S3c: and the rain, dust and snow on it.
            let weathered = self.weather.at(scene, &details, m);
            let m = weathered.as_ref().unwrap_or(m);
            let n = details.geometric_normal;
            let next_origin = if self
                .passable
                .get(hit.instance as usize)
                .copied()
                .unwrap_or(false)
            {
                let (through, origin) = self.straight_through(scene, &r, hit, &details);
                keep = keep * through;
                origin
            } else {
                if !details.outside {
                    return None;
                }
                let id = self.material_id(scene, hit.instance)?;
                let (t, far, n2, out) =
                    self.far_face(scene, tracer, hit.instance, details.point, n, r.dir)?;
                let into = 1.0 - crate::bsdf::fresnel_dielectric(-r.dir.dot(n), m.ior);
                let tint = if m.absorption_mm > 0.0 {
                    self.media
                        .get(id)
                        .copied()
                        .flatten()
                        .map_or(Rgb::WHITE, |sigma| beer_lambert(sigma, t))
                } else {
                    m.base_color.map(|c| c.clamp(0.0, 1.0))
                };
                keep = keep * tint * (into * out);
                walls = true;
                offset_origin(far, -n2)
            };
            if peak(keep) <= 0.0 {
                return None;
            }
            travelled += (next_origin - r.origin).dot(r.dir);
            let mut next = Ray::new(next_origin, r.dir);
            next.t_max = ray.t_max - travelled;
            if next.t_max.is_nan() || next.t_max <= next.t_min {
                return Some((keep, walls));
            }
            r = next;
        }
        None
    }

    /// Where light arriving along `dir` at `point` (on the outside of instance `i`, facing
    /// normal `n`) and refracting into it leaves it again, if `i` is a thin wall for exit
    /// vertices: the length of that path inside, the far point, the far face's facing normal and
    /// the Fresnel transmittance out of it. The far face must be within [`WALL_MAX_MM`] and its
    /// normal within 15° of the near one's.
    fn far_face<T: Tracer>(
        &self,
        scene: &Scene,
        tracer: &T,
        i: u32,
        point: Vec3,
        n: Vec3,
        dir: Vec3,
    ) -> Option<(f32, Vec3, Vec3, f32)> {
        let id = self.material_id(scene, i)?;
        if !(self.exit_walls && self.walls[id]) {
            return None;
        }
        let ior = scene.materials[id].ior;
        let inside = crate::bsdf::refract(-dir, n, ior)?;
        let mut inner = Ray::new(offset_origin(point, -n), inside);
        inner.t_max = WALL_MAX_MM;
        let hit = tracer.trace_shadow(&inner)?;
        let back = scene.geometry.hit_details(&inner, hit)?;
        let n2 = back.geometric_normal;
        if hit.instance != i || back.outside || n.dot(n2) < WALL_MIN_COS {
            return None;
        }
        let out = 1.0 - crate::bsdf::fresnel_dielectric(-inside.dot(n2), 1.0 / ior);
        Some((hit.t, back.point, n2, out))
    }

    /// The material index of instance `i`, if it has one in range (none for a particle set: a
    /// particle is never a wall for exit vertices).
    fn material_id(&self, scene: &Scene, i: u32) -> Option<usize> {
        let id = scene.geometry.instances().get(i as usize)?.material_id as usize;
        (id < scene.materials.len()).then_some(id)
    }

    /// The shading frame of instance `instance` at `point` with shading normal `n`.
    pub(crate) fn frame(&self, instance: Option<u32>, point: Vec3, n: Vec3) -> Frame {
        let axes = instance.and_then(|i| self.tangent_axes.get(i as usize).copied().flatten());
        let Some((centre, axis, x_axis)) = axes else {
            return Frame::from_normal(n);
        };
        for t in [axis.cross(point - centre), x_axis] {
            let t = t - n * n.dot(t);
            if t.length_squared() > 1.0e-12 {
                let x = t.normalize();
                return Frame {
                    x,
                    y: n.cross(x),
                    z: n,
                };
            }
        }
        Frame::from_normal(n)
    }

    /// E14: whether the path has used its budget. With `glass_depth` 0 (the single counter of
    /// before) every event counts as `diff`, which then equals the bounces; with it, a path ends
    /// when either the diffuse and glossy events or the specular ones are spent.
    #[inline]
    fn spent(&self, diff: u32, spec: u32) -> bool {
        diff >= self.max_depth || (self.glass_depth > 0 && spec >= self.glass_depth)
    }

    /// E14: whether the event a vertex sampled counts against the specular budget: a straight
    /// event, or a sample of a lobe as narrow as [`crate::bsdf::NARROW_ALPHA`] (a smooth
    /// dielectric, a mirror, a smooth coat; the lobe decides, not the density of the direction
    /// drawn, whose tail is wide). Never, with the mode off.
    #[inline]
    fn is_delta(&self, straight: bool, narrow: bool) -> bool {
        self.glass_depth > 0 && (straight || narrow)
    }

    /// Adds `c` to `sum`, dropping non-finite values and clamping indirect light. Returns what it
    /// added (for the [`Split`] of the passes).
    #[inline]
    fn add(&self, sum: &mut Rgb, c: Rgb, indirect: bool) -> Rgb {
        if !(c.r.is_finite() && c.g.is_finite() && c.b.is_finite()) {
            return Rgb::BLACK;
        }
        let peak = c.r.max(c.g).max(c.b);
        let added = if indirect && self.clamp_indirect > 0.0 && peak > self.clamp_indirect {
            c * (self.clamp_indirect / peak)
        } else {
            c
        };
        *sum += added;
        added
    }

    /// What a camera ray that escapes sees at `screen`: the background colour or image.
    fn backdrop(&self, screen: (f32, f32)) -> Rgb {
        match &self.backplate {
            Some(b) if self.background == Background::Backplate => {
                b.lookup(screen).unwrap_or(self.background_color)
            }
            _ => self.background_color,
        }
    }
}

/// What a ray from the camera meets first, for the passes of [`crate::passes`] (AI-POST.md §7.4):
/// the surface the path tracer would shade at its first vertex, before any bounce.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum FirstHit {
    /// Nothing that may change: the environment, the background colour or image, transparency,
    /// or a light panel the camera sees in front of everything else.
    Background,
    /// The studio floor (`FLOR`, visible or a shadow catcher): `t` along the ray, the plane's
    /// normal turned towards the camera.
    Floor {
        /// Ray parameter of the hit.
        t: f32,
        /// `(0, 0, ±1)`, facing the ray.
        normal: Vec3,
    },
    /// An instance: its index, `t` along the ray and the unit shading normal facing the ray
    /// (both sides of a triangle count).
    Surface {
        /// Instance index (the RSB instance order; S3d: for a drop on a part or in the air, that
        /// part's, [`crate::scene::Scene::pass_instance`]).
        instance: u32,
        /// Ray parameter of the hit.
        t: f32,
        /// Unit shading normal, facing the ray.
        normal: Vec3,
        /// The material's base colour there (its pattern's, where it has one).
        albedo: Rgb,
    },
}

/// The first thing `ray` (a camera ray: the floor of a shadow catcher counts) meets. Every
/// surface stops it, cut-outs and glass included (what [`crate::scene::Scene::pick`] finds), the
/// nearer of the geometry and the floor wins as in [`radiance_at`], and an area light flagged
/// `camera` crossed on the way makes it background. One ray is traced.
pub fn first_hit<T: Tracer>(scene: &Scene, prepared: &Prepared, tracer: &T, ray: &Ray) -> FirstHit {
    let hit = tracer.trace_camera(ray);
    let t_geometry = hit.map_or(f32::INFINITY, |h| h.t);
    let t_floor = prepared.floor_t(ray, true);
    let t_nearest = t_geometry.min(t_floor);
    if t_nearest == f32::INFINITY || prepared.lights.camera_sees_panel(ray, t_nearest) {
        return FirstHit::Background;
    }
    if t_floor < t_geometry {
        let normal = Vec3::new(0.0, 0.0, if ray.dir.z < 0.0 { 1.0 } else { -1.0 });
        return FirstHit::Floor { t: t_floor, normal };
    }
    match hit.and_then(|h| scene.geometry.hit_details(ray, h)) {
        Some(details) => FirstHit::Surface {
            // S3d: a drop counts as its part.
            instance: scene.pass_instance(details.instance, details.triangle),
            t: details.t,
            normal: prepared.bevel.pass_normal(scene, ray, &details),
            albedo: surface_albedo(scene, prepared, ray, &details),
        },
        None => FirstHit::Background,
    }
}

/// The base colour of the surface `details` that `ray` hit: its material's, its pattern's, its
/// program's, its textures' and labels', and the rain, dust and snow on it ([`first_hit`]'s
/// albedo, which E15's guides also take at the end of a delta chain).
pub(crate) fn surface_albedo(scene: &Scene, prepared: &Prepared, ray: &Ray, details: &Hit) -> Rgb {
    let material = prepared.material(scene, details.instance);
    let pattern = prepared.patterns.albedo(scene, details);
    let base = pattern.unwrap_or(material.base_color);
    // M3b: the base colour of its program there, over the camera ray's footprint.
    let programmed = prepared.programs.has(details.instance).then(|| {
        let footprint = prepared.textures.camera().footprint(
            ray.dir.normalize(),
            details.t * ray.dir.length(),
            details.geometric_normal,
        );
        prepared
            .programs
            .albedo(scene, &prepared.bevel, ray, details, material, &footprint)
    });
    let programmed = programmed.flatten();
    let base = programmed.as_ref().map_or(base, |m| m.base_color);
    // M2b: the colour of the textures and labels over it.
    let textured = prepared.textures.has(details.instance).then(|| {
        let m = match &programmed {
            Some(m) => m.clone(),
            None => Material {
                base_color: base,
                ..material.clone()
            },
        };
        prepared.textures.albedo(scene, ray, details, &m)
    });
    let albedo = textured.flatten().unwrap_or(base);
    // S3c: the rain, dust and snow on it.
    let weathered = prepared.weather.at(
        scene,
        details,
        &Material {
            base_color: albedo,
            ..material.clone()
        },
    );
    weathered.map_or(albedo, |m| m.base_color)
}

/// True for a smooth, fully clear dielectric (S4b): GGX lobes no wider than the narrowest the
/// engine renders ([`crate::bsdf::MIN_ALPHA`]), no metal, no diffuse, no rough coat; it scatters
/// nothing but mirror reflection and refraction (or a thin wall's straight transmission).
fn is_mirror(m: &Material) -> bool {
    let smooth = |roughness: f32| roughness * roughness <= crate::bsdf::MIN_ALPHA;
    let metallic = if m.kind == crate::scene::MATERIAL_GLASS {
        0.0
    } else {
        m.metallic
    };
    !m.is_emissive()
        && metallic <= 0.0
        && m.transmission >= 1.0
        && smooth(m.roughness)
        && (m.coat <= 0.0 || smooth(m.coat_roughness))
}

/// Largest channel.
#[inline]
pub(crate) fn peak(c: Rgb) -> f32 {
    c.r.max(c.g).max(c.b)
}

/// `exp(-σ t)` per channel.
#[inline]
pub(crate) fn beer_lambert(sigma: Rgb, t: f32) -> Rgb {
    sigma.map(|s| fmath::exp(-s * t))
}

/// A shadow ray from `origin` towards a light sample at `distance` (infinite for distant lights),
/// stopping just short of the light so that an emissive triangle does not shadow itself.
#[inline]
fn shadow_ray(origin: Vec3, dir: Vec3, distance: f32) -> Ray {
    let mut ray = Ray::new(origin, dir);
    if distance.is_finite() {
        ray.t_max = distance * (1.0 - 1.0e-4);
    }
    ray
}

/// What a camera or BSDF ray found.
struct Surface {
    /// Where lights are sampled from and reflected rays start (for smooth-shaded meshes, the hit
    /// lifted onto the smooth surface: [`Geometry::terminator_point`]).
    point: Vec3,
    /// The hit itself, where transmitted rays leave from.
    hit_point: Vec3,
    /// Shading normal, facing the side the ray came from.
    normal: Vec3,
    /// Geometric normal, facing the side the ray came from.
    geometric: Vec3,
    /// The floor (`None`) or an instance with its material.
    instance: Option<(u32, bool)>,
    /// The triangle (or, on a particle set, the particle's id).
    triangle: u32,
    /// The ray arrived from the outside of the surface.
    outside: bool,
    /// What the material's procedural pattern makes of it here, if it has one.
    tint: Option<Tint>,
    /// What the material's textures and labels make of it here, if it has any (M2b).
    textured: Option<Textured>,
    /// What the material's program makes of it here, if it has one (M3b).
    programmed: Option<Resolved>,
    /// The rain, dust and snow here and its instance's porosity, if any lies here (S3c).
    weather: Option<(crate::weather::Layers, f32)>,
}

/// Radiance and coverage arriving at the camera along `camera_ray`, for one sample of one
/// pixel. `rays` counts every ray cast (camera, extension and shadow rays). A background image
/// is looked up at the centre of the frame; [`radiance_at`] gives the screen position.
pub fn radiance<T: Tracer>(
    scene: &Scene,
    prepared: &Prepared,
    tracer: &T,
    sampler: &PixelSampler,
    camera_ray: Ray,
    rays: &mut u64,
) -> (Rgb, f32) {
    radiance_at(
        scene,
        prepared,
        tracer,
        sampler,
        camera_ray,
        (0.5, 0.5),
        rays,
    )
}

/// [`radiance`] for the camera ray through the screen position `screen` (`u` left to right, `v`
/// top to bottom, in `[0, 1]`), where the background image is looked up.
pub fn radiance_at<T: Tracer>(
    scene: &Scene,
    prepared: &Prepared,
    tracer: &T,
    sampler: &PixelSampler,
    camera_ray: Ray,
    screen: (f32, f32),
    rays: &mut u64,
) -> (Rgb, f32) {
    radiance_with(
        scene, prepared, tracer, sampler, camera_ray, screen, None, rays,
    )
}

/// Where a camera path is in the split of the caustics ([`crate::caustics`]): before its first
/// receiver (only casters and straight events since the camera), or after a receiver, with or
/// without casters since the last one.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum CausticState {
    Eye,
    AfterReceiver { casters: bool },
}

impl CausticState {
    /// The state after a scattering event (not a straight one) at a caster or a receiver. Every
    /// receiver starts the count again: the photon map brings the light of photon lights that
    /// reaches it through casters, at the first receiver of the path or at any later one.
    #[inline]
    fn after(self, caster: bool) -> CausticState {
        match (self, caster) {
            (CausticState::Eye, true) => CausticState::Eye,
            (_, false) => CausticState::AfterReceiver { casters: false },
            (CausticState::AfterReceiver { .. }, true) => {
                CausticState::AfterReceiver { casters: true }
            }
        }
    }

    /// Light of the photon lights arriving now is the photon map's (dropped here).
    #[inline]
    fn photons_bring_it(self) -> bool {
        self == CausticState::AfterReceiver { casters: true }
    }
}

/// [`radiance_at`] with the photon map of this sample index (`photons`, from
/// [`PhotonMap::trace`] with the same `sampler` index): the camera path gathers the caustics at
/// every receiver and leaves out the light the map brings ([`crate::caustics`]). Without a
/// map it is exactly [`radiance_at`].
#[allow(clippy::too_many_arguments)]
pub fn radiance_with<T: Tracer>(
    scene: &Scene,
    prepared: &Prepared,
    tracer: &T,
    sampler: &PixelSampler,
    camera_ray: Ray,
    screen: (f32, f32),
    photons: Option<&PhotonMap>,
    rays: &mut u64,
) -> (Rgb, f32) {
    radiance_weighted(
        scene, prepared, tracer, sampler, camera_ray, screen, photons, None, rays,
    )
}

/// Who hears of every piece of light a path brings, for the passes that come with the image's own
/// paths (K8, [`crate::passes::PASS_PATHS`]). `()` hears nothing: the path tracer is then compiled
/// without any of it, so an image without those passes costs what it did.
pub trait Split {
    /// Whether it listens.
    const ON: bool;
    /// Whether it wants to know the light groups (else every `group` may be 0, and the light of
    /// several lights together).
    const GROUPS: bool;
    /// `added` was added to the path's light by the lights of group `group`; `reflected` is the
    /// share of it, per channel, that the first surface reflected by a specular lobe.
    fn light(&mut self, added: Rgb, reflected: Rgb, group: u8);
}

impl Split for () {
    const ON: bool = false;
    const GROUPS: bool = false;
    #[inline(always)]
    fn light(&mut self, _added: Rgb, _reflected: Rgb, _group: u8) {}
}

/// The light of a path its first surface reflected by a specular lobe (K8, the reflection pass).
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Reflected(pub Rgb);

impl Split for Reflected {
    const ON: bool = true;
    const GROUPS: bool = false;
    #[inline]
    fn light(&mut self, added: Rgb, reflected: Rgb, _group: u8) {
        self.0 += added * reflected;
    }
}

/// The light of a path by light group (K8, the `light` passes), and what its first surface
/// reflected of it all.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Grouped {
    /// The light of each group: together, the path's.
    pub lights: [Rgb; LIGHT_GROUPS],
    /// As [`Reflected`].
    pub reflected: Rgb,
}

impl Split for Grouped {
    const ON: bool = true;
    const GROUPS: bool = true;
    #[inline]
    fn light(&mut self, added: Rgb, reflected: Rgb, group: u8) {
        self.lights[usize::from(group) % LIGHT_GROUPS] += added;
        self.reflected += added * reflected;
    }
}

/// The light several lights add to a path at once, by group, as it is being added up (K8). Empty
/// and never touched unless the listener wants the groups.
struct Parts([Rgb; LIGHT_GROUPS]);

impl Parts {
    #[inline(always)]
    fn new() -> Parts {
        Parts([Rgb::BLACK; LIGHT_GROUPS])
    }

    /// Who the lights tell.
    #[inline(always)]
    fn tell<S: Split>(&mut self) -> impl FnMut(u8, Rgb) + '_ {
        |group, c| {
            if S::GROUPS {
                self.0[usize::from(group) % LIGHT_GROUPS] += c;
            }
        }
    }

    /// Tells `split` what they added: `added` of `whole`, which is `by` times the sum of the parts
    /// (less than all of it when the clamp or a non-finite value cut it).
    #[inline(always)]
    fn give<S: Split>(&self, split: &mut S, by: Rgb, whole: Rgb, added: Rgb, reflected: Rgb) {
        if !S::GROUPS {
            split.light(added, reflected, 0);
            return;
        }
        let (a, w) = (peak(added), peak(whole));
        if a.is_nan() || a <= 0.0 {
            return;
        }
        let kept = if a == w { 1.0 } else { a / w };
        for (g, &part) in self.0.iter().enumerate() {
            if peak(part) > 0.0 {
                split.light(by * part * kept, reflected, g as u8);
            }
        }
    }
}

/// L8: the share, per channel, of what `bsdf` scatters from `wi` to `wo` that does not go through
/// the diffuse lobe: the specular lobes, the coat, the multiple-scattering compensation and what
/// goes through the surface (refraction). A particle's forward lobe counts as diffuse, like in
/// [`Bsdf::eval`], which lights it with the diffuse lobe.
fn lobe_share(bsdf: &Bsdf, wo: Vec3, wi: Vec3) -> Rgb {
    let all = bsdf.eval(wo, wi, Lobes::All);
    let diffuse = bsdf.eval(wo, wi, Lobes::Diffuse);
    let share = |a: f32, d: f32| {
        if a > 0.0 {
            (1.0 - d / a).clamp(0.0, 1.0)
        } else {
            0.0
        }
    };
    Rgb::new(
        share(all.r, diffuse.r),
        share(all.g, diffuse.g),
        share(all.b, diffuse.b),
    )
}

/// L8: `bsdf` evaluated for a light of weights `diffuse` and `specular`: `diffuse` times the
/// diffuse lobe plus `specular` times everything else (a light that only lights the diffuse lobe
/// has no other).
fn weighted_eval(
    bsdf: &Bsdf,
    wo: Vec3,
    wi: Vec3,
    lobes: Lobes,
    diffuse: f32,
    specular: f32,
) -> Rgb {
    let d = bsdf.eval(wo, wi, Lobes::Diffuse);
    if lobes == Lobes::Diffuse {
        return d * diffuse;
    }
    let a = bsdf.eval(wo, wi, Lobes::All);
    let rest = Rgb::new(
        (a.r - d.r).max(0.0),
        (a.g - d.g).max(0.0),
        (a.b - d.b).max(0.0),
    );
    d * diffuse + rest * specular
}

/// The share, per channel, of what `bsdf` scatters from `wi` to `wo` that its specular lobes
/// reflect (K8): everything above the surface but the diffuse lobe (and a particle's forward
/// lobe); nothing through the surface.
fn specular_share(bsdf: &Bsdf, wo: Vec3, wi: Vec3) -> Rgb {
    if wi.z <= 0.0 {
        return Rgb::BLACK;
    }
    let all = bsdf.eval(wo, wi, Lobes::All);
    let diffuse = bsdf.eval(wo, wi, Lobes::Diffuse);
    let share = |a: f32, d: f32| {
        if a > 0.0 {
            (1.0 - d / a).clamp(0.0, 1.0)
        } else {
            0.0
        }
    };
    Rgb::new(
        share(all.r, diffuse.r),
        share(all.g, diffuse.g),
        share(all.b, diffuse.b),
    )
}

/// [`radiance_with`] where the camera lights the camera ray crosses before it meets anything
/// count `camera_lights(i)` times (O3a: the weight of a sample the lens's filters scattered,
/// against their connection to light `i` of [`crate::light::Lights::camera_lights`]); `None` is
/// exactly [`radiance_with`].
#[allow(clippy::too_many_arguments)]
pub fn radiance_weighted<T: Tracer>(
    scene: &Scene,
    prepared: &Prepared,
    tracer: &T,
    sampler: &PixelSampler,
    camera_ray: Ray,
    screen: (f32, f32),
    photons: Option<&PhotonMap>,
    camera_lights: Option<&dyn Fn(usize) -> f32>,
    rays: &mut u64,
) -> (Rgb, f32) {
    radiance_split(
        scene,
        prepared,
        tracer,
        sampler,
        camera_ray,
        screen,
        photons,
        camera_lights,
        &mut (),
        rays,
    )
}

/// [`radiance_weighted`] that tells `split` every piece of light it adds (K8): the same path and
/// the same bits, whoever listens. What the camera sees straight (the background, a light panel,
/// the catcher) has no first surface, so nothing of it is reflected.
#[allow(clippy::too_many_arguments)]
pub fn radiance_split<T: Tracer, S: Split>(
    scene: &Scene,
    prepared: &Prepared,
    tracer: &T,
    sampler: &PixelSampler,
    camera_ray: Ray,
    screen: (f32, f32),
    photons: Option<&PhotonMap>,
    camera_lights: Option<&dyn Fn(usize) -> f32>,
    split: &mut S,
    rays: &mut u64,
) -> (Rgb, f32) {
    radiance_core(
        scene,
        prepared,
        tracer,
        sampler,
        camera_ray,
        screen,
        photons,
        camera_lights,
        split,
        Guiding {
            tree: prepared.guide(),
            record: None,
        },
        rays,
    )
}

/// K5: the path guide a path samples with and, for the training, where it records its vertices.
pub(crate) struct Guiding<'a> {
    /// The guide (`None`: the BSDF alone, as without guiding).
    pub(crate) tree: Option<&'a GuideTree>,
    /// The training's record of the path's vertices (`None`: the image).
    pub(crate) record: Option<&'a mut PathRecord>,
}

/// K5: one training path of [`crate::guiding::Training`]: the path of [`radiance_with`] without
/// photons, sampled with `tree` and recorded into `record`.
#[allow(clippy::too_many_arguments)]
pub(crate) fn radiance_training<T: Tracer>(
    scene: &Scene,
    prepared: &Prepared,
    tracer: &T,
    sampler: &PixelSampler,
    camera_ray: Ray,
    screen: (f32, f32),
    tree: &GuideTree,
    record: &mut PathRecord,
    rays: &mut u64,
) {
    radiance_core(
        scene,
        prepared,
        tracer,
        sampler,
        camera_ray,
        screen,
        None,
        None,
        &mut (),
        Guiding {
            tree: Some(tree),
            record: Some(record),
        },
        rays,
    );
}

/// The body of [`radiance_split`], with the path guide of K5.
#[allow(clippy::too_many_arguments)]
fn radiance_core<T: Tracer, S: Split>(
    scene: &Scene,
    prepared: &Prepared,
    tracer: &T,
    sampler: &PixelSampler,
    camera_ray: Ray,
    screen: (f32, f32),
    photons: Option<&PhotonMap>,
    camera_lights: Option<&dyn Fn(usize) -> f32>,
    split: &mut S,
    guiding: Guiding<'_>,
    rays: &mut u64,
) -> (Rgb, f32) {
    let Guiding {
        tree: guide,
        record: mut guide_record,
    } = guiding;
    let lights = &prepared.lights;
    // K8: the share of the path's light its first surface reflected by a specular lobe (none
    // before there is one).
    let mut reflected = Rgb::BLACK;
    // The first segment of the camera ray (until it meets anything), where `camera_lights` applies.
    let mut first = true;
    let caustics = photons.zip(prepared.caustics.as_ref());
    let mut state = CausticState::Eye;
    let mut ray = camera_ray;
    let mut throughput = Rgb::WHITE;
    let mut sum = Rgb::BLACK;
    let mut alpha = 1.0;
    // Density of the BSDF sample that produced `ray`; `None` for the camera ray.
    let mut bsdf_pdf: Option<f32> = None;
    // The light selection at the vertex where that sample was drawn (and next-event estimation
    // chose a light): the MIS weights of what `ray` finds use its probabilities. Unused until
    // the first BSDF sample.
    let mut sampled_at = lights.select_by_flux(camera_ray.origin);
    // L8: the vertex that sample left (its part and how specular it was), for the weights and links
    // of the lights the ray finds. Only kept when a light has any.
    let mut receiver = Receiver::UNKNOWN;
    let mut bounce = 0u32;
    // E14: the events spent against each budget, and the bounces the clamp counts (the vertices
    // since the first one that was not specular). With the mode off every event is a diffuse
    // one and all three are `bounce`, as before.
    let mut diff = 0u32;
    let mut spec = 0u32;
    let mut clamp_n = 0u32;
    // Nothing but straight events since the camera.
    let mut primary = true;
    // Every vertex since the camera scattered by a narrow lobe ([`SHARP_PDF`]): the path still sees
    // small clear particles refract (S4b); after a rough one it crosses them straight.
    let mut sharp = true;
    // Small clear particles crossed straight since the last vertex.
    let mut crossings = 0u32;
    // Distance from the last scattering vertex to the origin of `ray` (straight events).
    let mut offset = 0.0f32;
    // Absorption coefficients of the solid the ray is inside.
    let mut medium: Option<Rgb> = None;
    // The scattering medium of the solid the ray is inside (E9b), and the steps its walks took.
    let mut scatter: Option<medium::ScatterMedium> = None;
    let mut medium_events = 0u32;
    // Since the last exit vertex, through nothing but the walls its shadow rays cross: its BSDF
    // density and its light selection (E12); and the wall the path is inside, with the distance
    // from that vertex (E9b).
    let mut exit_pdf: Option<(f32, crate::light::Selection)> = None;
    let mut wall: Option<(u32, f32)> = None;
    // The wavelength the path carries since its first dispersive glass (E9c).
    let mut band: Option<dispersion::Band> = None;
    // S7: the clear solids the path is inside, and the false hits it crossed (nested dielectrics).
    let mut interior = nested::Interior::default();
    let mut false_hits = 0u32;
    let mut cutouts = 0u32;
    // The weight of the widened particles a camera ray went through or shaded (their coverage).
    let mut alpha_weight = 1.0f32;
    // The width of the path's cone at its last scattering vertex, for the texture reads (M2b).
    let mut cone_width = prepared.textures.camera().start_width();
    loop {
        // After a walk that scattered: the exit lobe's albedo at the surface it reached.
        let mut exit: Option<f32> = None;
        let hit = match scatter {
            None => {
                *rays += 1;
                if primary {
                    tracer.trace_camera(&ray)
                } else if sharp {
                    tracer.trace(&ray)
                } else {
                    tracer.trace_rough(&ray)
                }
            }
            Some(sm) => {
                let end = medium::walk(
                    scene,
                    tracer,
                    sampler,
                    &sm,
                    medium::WalkPath {
                        ray: &mut ray,
                        throughput: &mut throughput,
                        events: &mut medium_events,
                        rays: &mut *rays,
                        bounce,
                        exact: prepared.exact_media,
                    },
                );
                match end {
                    medium::WalkEnd::Absorbed => break,
                    medium::WalkEnd::Escaped => None,
                    medium::WalkEnd::Crossed { hit } => Some(hit),
                    medium::WalkEnd::Exit { hit, eta2, pdf } => {
                        // The last event is the vertex the ray left from.
                        scatter = None;
                        exit = Some(eta2);
                        bsdf_pdf = Some(pdf);
                        primary = false;
                        sharp = false;
                        offset = 0.0;
                        if let Some(record) = guide_record.as_deref_mut() {
                            record.arm(false);
                        }
                        Some(hit)
                    }
                }
            }
        };
        let t_geometry = hit.map_or(f32::INFINITY, |h| h.t);
        let t_floor = if exit.is_some() {
            f32::INFINITY
        } else {
            prepared.floor_t(&ray, primary)
        };
        let t_nearest = t_geometry.min(t_floor);

        if let Some(sigma) = medium {
            if t_nearest.is_finite() {
                throughput = throughput * beer_lambert(sigma, t_nearest);
            }
        }

        // S5: the ambient volumes (haze, light shafts, ground fog): delta tracking along the
        // segment decides whether the ray scatters in the air before it gets to the surface (or
        // to the sky). A ray that does not carries on untouched. Inside a solid the air is
        // absent (the solid's own medium acts).
        let mut volume_event: Option<volume::Event> = None;
        if let (Some(air), true) = (
            &prepared.volumes,
            medium.is_none() && scatter.is_none() && exit.is_none(),
        ) {
            let mut draws = volume::Draws::new(sampler, bounce, volume::DRAWS_FLIGHT);
            volume_event = air.free_flight(&ray, t_nearest, &mut draws);
        }
        // The area lights the ray crosses count up to the scattering vertex.
        let t_cut = volume_event.map_or(t_nearest, |e| e.t);

        let scattered = bsdf_pdf.map(|pdf| Scattered {
            pdf,
            from: &sampled_at,
            receiver,
        });

        // Area lights are transparent emitters: add every one crossed on the way (unless the
        // photon map brings their light here: every area light a BSDF-sampled ray sees sends
        // photons; point lights and spots do not).
        let dropped = caustics.is_some() && state.photons_bring_it();
        let mut parts = Parts::new();
        let crossed = match camera_lights {
            // After a walk, the segment to its exit vertex crosses no light.
            _ if exit.is_some() => Rgb::BLACK,
            Some(weight) if first && !dropped => {
                let tell = &mut parts.tell::<S>();
                lights.crossed_camera_telling(&ray, t_cut, weight, tell)
            }
            // Dropped: only the lights that send no photons (the spheres of point lights and spots).
            _ => {
                let tell = &mut parts.tell::<S>();
                lights.crossed_telling(&ray, t_cut, scattered, offset, !dropped, tell)
            }
        };
        first = false;
        let whole = throughput * crossed;
        let added = prepared.add(&mut sum, whole, clamp_n >= 2);
        parts.give(split, throughput, whole, added, reflected);
        if let Some(record) = guide_record.as_deref_mut() {
            record.exclude(added);
        }

        // S5: a real collision in the air: a scattering vertex (see [`volume`]).
        if let (Some(event), Some(air)) = (volume_event, &prepared.volumes) {
            if prepared.spent(diff, spec) {
                break;
            }
            let point = ray.at(event.t);
            // The albedo is what the vertex keeps: the rest is absorbed, as a weight, so a white
            // medium loses nothing.
            throughput = throughput * event.albedo;
            let dims = bounce_dim(bounce);
            // Next-event estimation, as at a surface: one light, the phase function for the BSDF.
            let selection = lights.select(point);
            let light_sample = lights.sample_selected(
                &selection,
                sampler.get1(dims + OFFSET_LIGHT_SELECT),
                sampler.get2(dims + OFFSET_LIGHT),
            );
            let drop_nee = caustics.is_some() && state.photons_bring_it();
            // (A light linked to some parts lights the air all the same: the air is no part.)
            if let Some(ls) = light_sample.filter(|ls| !(drop_nee && ls.photon)) {
                // The direction the path arrived along and the one it leaves along.
                let phase = medium::phase(ray.dir.dot(ls.wi), event.g);
                let arrives = if !ls.shadow {
                    Some(Rgb::WHITE)
                } else {
                    *rays += 1;
                    let shadow = shadow_ray(point, ls.wi, ls.distance);
                    match lights.shadow_set(ls.link) {
                        Some(set) => prepared.shadow_linked(scene, tracer, &shadow, set),
                        None => prepared.shadow(scene, tracer, &shadow),
                    }
                };
                if let Some(pass) = arrives {
                    let mut draws = volume::Draws::new(sampler, bounce, volume::DRAWS_LIGHT);
                    let through =
                        air.transmittance(&Ray::new(point, ls.wi), ls.distance, &mut draws);
                    let weight = if ls.delta || !ls.glossy {
                        1.0
                    } else {
                        lights.sampled_weight(ls.pdf, phase)
                    };
                    let mut c = throughput * ls.radiance * (phase * weight * through / ls.pdf);
                    if pass != Rgb::WHITE {
                        c = c * pass;
                    }
                    let added = prepared.add(&mut sum, c, clamp_n >= 1);
                    if S::ON {
                        split.light(added, Rgb::BLACK, ls.group);
                    }
                }
            }
            // The next direction: the phase function's own, so its weight is one.
            let (wi, pdf) =
                medium::sample_phase(ray.dir, event.g, sampler.get2(dims + OFFSET_BSDF));
            if !(pdf > 0.0 && pdf.is_finite()) {
                break;
            }
            if diff >= 2 {
                let survive = peak(throughput).clamp(0.05, 1.0);
                if sampler.get1(dims + OFFSET_ROULETTE) >= survive {
                    break;
                }
                throughput = throughput / survive;
            }
            if !(peak(throughput) > 0.0 && peak(throughput).is_finite()) {
                break;
            }
            cone_width += prepared.textures.camera().spread() * (offset + event.t);
            bsdf_pdf = Some(pdf);
            if let Some(record) = guide_record.as_deref_mut() {
                record.arm(false);
            }
            sampled_at = selection;
            receiver = Receiver::UNKNOWN;
            primary = false;
            sharp = false;
            crossings = 0;
            offset = 0.0;
            exit_pdf = None;
            wall = None;
            ray = Ray::new(point, wi);
            bounce += 1;
            diff += 1;
            clamp_n += 1;
            continue;
        }

        if t_nearest == f32::INFINITY {
            match (primary, prepared.background) {
                (true, Background::Environment) => {
                    // K3: the camera sees the environment (through a window too) times its
                    // exterior factor; what it lights is not touched.
                    let mut parts = Parts::new();
                    let seen = lights.escaped_telling(ray.dir, None, &mut parts.tell::<S>());
                    let c = throughput * exterior(scene, seen);
                    sum += c;
                    let by = throughput * exterior(scene, Rgb::WHITE);
                    parts.give(split, by, c, c, reflected);
                }
                (true, Background::Color | Background::Backplate) => {
                    let c = throughput * prepared.backdrop(screen);
                    sum += c;
                    split.light(c, reflected, scene.backdrop_group());
                }
                (true, Background::Transparent) => {
                    alpha = if peak(crossed) > 0.0 { 1.0 } else { 0.0 };
                }
                _ => {
                    let mut parts = Parts::new();
                    let sky = match scattered {
                        Some(s) if dropped => {
                            lights.escaped_dropped(ray.dir, s, &mut parts.tell::<S>())
                        }
                        _ => lights.escaped_telling(ray.dir, scattered, &mut parts.tell::<S>()),
                    };
                    let whole = throughput * sky;
                    let added = prepared.add(&mut sum, whole, clamp_n >= 2);
                    parts.give(split, throughput, whole, added, reflected);
                    if let Some(record) = guide_record.as_deref_mut() {
                        record.exclude(added);
                    }
                }
            }
            break;
        }

        // S3e: the material of the studio floor where rain, dust or snow lie on it.
        let mut floor_material: Option<Material> = None;
        let surface = if t_floor < t_geometry {
            let p = ray.at(t_floor);
            let point = Vec3::new(p.x, p.y, prepared.floor_z);
            let layers = prepared.weather.floor_layers(scene, point);
            if prepared.floor_mode == FloorMode::ShadowCatcher {
                // S3e: where dust and snow cover the catcher it shows them, and its water film
                // reflects by Fresnel; the rest is the catcher (one choice by their shares).
                if let Some((l, porosity)) = layers.filter(|_| cutouts < MAX_CUTOUTS) {
                    let (cover, film) = crate::weather::catcher_shares(l, ray.dir.z);
                    let u = sampler.get1(cutout_dim(bounce, cutouts));
                    cutouts += 1;
                    if u < cover {
                        floor_material = Some(crate::weather::catcher_cover(l, porosity));
                    } else if u < cover + film {
                        floor_material = Some(crate::weather::catcher_film());
                    }
                }
                if floor_material.is_none() {
                    let mut behind = Behind::new();
                    let (c, a) = shadow_catcher::<T, S>(
                        scene,
                        prepared,
                        tracer,
                        sampler,
                        &ray,
                        t_floor,
                        screen,
                        caustics.map(|(map, _)| map),
                        &mut behind,
                        rays,
                    );
                    // S3e: where its film wets it, the catcher darkens what is behind it as a wet
                    // porous floor darkens (crate::weather::catcher_wet).
                    let (c, a) = match layers {
                        Some((l, porosity)) if l.wet > 0.0 => {
                            let k = crate::weather::catcher_wet(l, porosity);
                            if prepared.background == Background::Transparent {
                                (c, 1.0 - (1.0 - a) * k)
                            } else {
                                (c * k, a)
                            }
                        }
                        _ => (c, a),
                    };
                    let shown = throughput * c;
                    behind.give(split, shown, reflected);
                    sum += shown;
                    alpha = a;
                    break;
                }
            } else if let Some((l, porosity)) = layers {
                floor_material = crate::weather::floor_material(scene.floor.color, l, porosity);
            }
            let n = Vec3::new(0.0, 0.0, if ray.dir.z < 0.0 { 1.0 } else { -1.0 });
            Surface {
                point,
                hit_point: point,
                normal: n,
                geometric: n,
                instance: None,
                triangle: 0,
                outside: true,
                tint: None,
                textured: None,
                programmed: None,
                weather: None,
            }
        } else {
            // S4b: a path that scattered off a rough lobe crosses a small clear particle (a drop)
            // straight, as a shadow ray does (`Prepared::straight_through`), so the drops make no
            // caustics: a straight event, which keeps the density and the light selection of the
            // last vertex for the MIS of what lies behind.
            if let Some(h) = hit.filter(|h| {
                !sharp
                    && prepared.particles
                    && exit.is_none()
                    && scene
                        .geometry
                        .particle_set(h.instance)
                        .is_some_and(|set| set.is_clear())
            }) {
                let Some(details) = scene.geometry.hit_details(&ray, h) else {
                    break;
                };
                crossings += 1;
                if crossings > MAX_SHADOW_CROSSINGS {
                    break;
                }
                let (through, origin) = prepared.straight_through(scene, &ray, h, &details);
                throughput = throughput * through;
                if !(peak(throughput) > 0.0 && peak(throughput).is_finite()) {
                    break;
                }
                offset += (origin - ray.origin).dot(ray.dir);
                ray = Ray::new(origin, ray.dir);
                continue;
            }
            // A particle widened to the minimum size on screen (S4a): the camera ray shades it
            // with probability q, weighted by its real share of the widened area over q, or goes
            // on through it, weighted by the rest over 1 - q, to see what is behind; on average
            // the pixel gets exactly the particle's share and the background's.
            if let Some((coverage, beyond)) = hit
                .filter(|_| primary)
                .and_then(|h| scene.geometry.widened_hit(&ray, &h))
            {
                let q = coverage.max(0.5);
                let weight = if cutouts < MAX_CUTOUTS {
                    let u = sampler.get1(cutout_dim(bounce, cutouts));
                    cutouts += 1;
                    if u < q {
                        coverage / q
                    } else {
                        let through = (1.0 - coverage) / (1.0 - q);
                        throughput = throughput * through;
                        alpha_weight *= through;
                        ray.t_min = beyond * (1.0 + 1.0e-6) + Ray::EPSILON;
                        continue;
                    }
                } else {
                    coverage
                };
                throughput = throughput * weight;
                alpha_weight *= weight;
            }
            // S8: a strand scatters by its fibre's lobes (see [`crate::bsdf::fibre`]): its own vertex.
            if let Some((h, set)) = hit
                .filter(|_| exit.is_none() && prepared.strands)
                .and_then(|h| scene.geometry.strand_set(h.instance).map(|set| (h, set)))
            {
                if prepared.spent(diff, spec) {
                    break;
                }
                let Some(s) = set.shade(&ray, h.triangle, h.t) else {
                    break;
                };
                let fibre = set.fibre();
                let tangent = s.tangent;
                let normal = (s.normal - tangent * s.normal.dot(tangent)).normalize();
                let frame = Frame {
                    x: tangent,
                    y: normal.cross(tangent),
                    z: normal,
                };
                let wo = frame.to_local(-ray.dir);
                let point = ray.at(h.t);
                let dims = bounce_dim(bounce);
                // Where a ray along `dir` leaves the strand's own tube from: beyond it, so that the
                // light and the next bounce are not lost in the fibre they came out of.
                let beyond = |dir: Vec3| -> (Vec3, f32) {
                    let along = dir.dot(tangent);
                    let across = (1.0 - along * along).max(1.0e-4).sqrt();
                    let go = s.radius / across * 1.01 + Ray::EPSILON;
                    (s.centre + dir * go, (s.centre + dir * go - point).dot(dir))
                };
                // Next-event estimation, as at a surface: one light, the fibre's lobes for the BSDF.
                let selection = lights.select(point);
                let light_sample = lights.sample_selected(
                    &selection,
                    sampler.get1(dims + OFFSET_LIGHT_SELECT),
                    sampler.get2(dims + OFFSET_LIGHT),
                );
                let part = Some(h.instance);
                if let Some(ls) = light_sample
                    .filter(|ls| ls.link == NO_LINK || lights.lights_part(ls.link, part))
                {
                    let wi = frame.to_local(ls.wi);
                    let f = fibre.eval(wo, wi);
                    if peak(f) > 0.0 {
                        let (from, gone) = beyond(ls.wi);
                        let distance = ls.distance - gone.max(0.0);
                        let arrives = if !ls.shadow || distance <= Ray::EPSILON {
                            Some(Rgb::WHITE)
                        } else {
                            *rays += 1;
                            let shadow = shadow_ray(from, ls.wi, distance);
                            match lights.shadow_set(ls.link) {
                                Some(set) => prepared.shadow_linked(scene, tracer, &shadow, set),
                                None => prepared.shadow(scene, tracer, &shadow),
                            }
                        };
                        if let Some(pass) = arrives {
                            let pass = match (&prepared.volumes, medium.is_none()) {
                                (Some(air), true) => {
                                    let mut draws =
                                        volume::Draws::new(sampler, bounce, volume::DRAWS_SURFACE);
                                    pass * air.transmittance(
                                        &Ray::new(from, ls.wi),
                                        distance.max(0.0),
                                        &mut draws,
                                    )
                                }
                                _ => pass,
                            };
                            let weight = if ls.delta || !ls.glossy {
                                1.0
                            } else {
                                lights.sampled_weight(ls.pdf, fibre.pdf(wo, wi))
                            };
                            let mut c = throughput
                                * f
                                * ls.radiance
                                * (crate::bsdf::fibre::Fibre::cosine(wi) * weight / ls.pdf);
                            if pass != Rgb::WHITE {
                                c = c * pass;
                            }
                            let added = prepared.add(&mut sum, c, clamp_n >= 1);
                            if S::ON {
                                split.light(added, reflected, ls.group);
                            }
                        }
                    }
                }
                // The next direction: the fibre's lobes, one of them chosen by the first number.
                let dim = fibre_dim(bounce);
                let (u1, u2) = sampler.get2(dims + OFFSET_BSDF);
                let Some(bs) = fibre.sample(wo, [sampler.get1(dim), u1, u2, sampler.get1(dim + 1)])
                else {
                    break;
                };
                throughput = throughput * bs.weight;
                if diff >= 2 {
                    let survive = peak(throughput).clamp(0.05, 1.0);
                    if sampler.get1(dims + OFFSET_ROULETTE) >= survive {
                        break;
                    }
                    throughput = throughput / survive;
                }
                if !(peak(throughput) > 0.0 && peak(throughput).is_finite()) {
                    break;
                }
                let wi = frame.to_world(bs.wi).normalize();
                let (origin, gone) = beyond(wi);
                cone_width += prepared.textures.camera().spread() * (offset + t_nearest);
                bsdf_pdf = Some(bs.pdf);
                if let Some(record) = guide_record.as_deref_mut() {
                    record.arm(false);
                }
                sampled_at = selection;
                receiver = Receiver::UNKNOWN;
                primary = false;
                sharp = sharp && bs.pdf >= SHARP_PDF;
                crossings = 0;
                offset = gone.max(0.0);
                exit_pdf = None;
                wall = None;
                ray = Ray::new(origin, wi);
                bounce += 1;
                diff += 1;
                clamp_n += 1;
                continue;
            }
            let Some(details) = hit.and_then(|h| scene.geometry.hit_details(&ray, h)) else {
                break;
            };
            // The shading normal on the geometric side, the terminator point of smooth meshes
            // and the edge bevel (crate::bevel).
            let mut shade = prepared.bevel.shading_point(scene, &ray, &details);
            // A procedural pattern colours the material here and tilts the normal by its relief
            // (crate::pattern).
            let tint = prepared.patterns.apply(scene, &ray, &details, &mut shade);
            // The ray's footprint for the image reads: the camera's ray differentials for a
            // camera ray, the path's cone after.
            let footprint = || {
                let camera = prepared.textures.camera();
                let distance = offset + details.t;
                if primary {
                    camera.footprint(ray.dir, distance, details.geometric_normal)
                } else {
                    Footprint::cone(
                        ray.dir,
                        cone_width + camera.spread() * distance,
                        details.geometric_normal,
                    )
                }
            };
            // A material program (crate::program, M3b) gives the material here, bends the
            // normal and weighs the bevel.
            let programmed = prepared.programs.has(details.instance).then(|| {
                let plain = prepared.material(scene, details.instance);
                prepared.programs.apply(
                    scene,
                    &prepared.bevel,
                    &ray,
                    &details,
                    &mut shade,
                    plain,
                    &footprint(),
                )
            });
            let programmed = programmed.flatten();
            // Image textures and labels (crate::texture, M2b), read over the ray's footprint, over
            // what the pattern or the program made of the material.
            let textured = prepared.textures.has(details.instance).then(|| {
                let plain = prepared.material(scene, details.instance);
                let tinted = tint.map(|t| t.apply(plain));
                let base = match &programmed {
                    Some(p) => &p.material,
                    None => tinted.as_ref().unwrap_or(plain),
                };
                prepared
                    .textures
                    .apply(scene, &ray, &details, &mut shade, base, &footprint())
            });
            Surface {
                point: shade.point,
                hit_point: details.point,
                normal: shade.normal,
                geometric: shade.geometric,
                instance: Some((details.instance, details.front_face)),
                triangle: details.triangle,
                outside: details.outside,
                tint,
                textured: textured.flatten(),
                programmed,
                weather: prepared.weather.layers(scene, &details),
            }
        };

        // A particle's material carries its own tint.
        let tinted = surface.instance.and_then(|(instance, _)| {
            prepared.particle_material(scene, instance, surface.triangle)
        });
        let material = match &tinted {
            Some(m) => Some(m),
            None => surface
                .instance
                .map(|(instance, _)| prepared.material(scene, instance)),
        };
        // S3e: the studio floor under rain, dust or snow.
        let material = material.or(floor_material.as_ref());
        let patterned = material.zip(surface.tint).map(|(m, t)| t.apply(m));
        let material = patterned.as_ref().or(material);
        // The program's material (M3b).
        let material = surface
            .programmed
            .as_ref()
            .map(|p| &p.material)
            .or(material);
        // The textures' material (M2b), made over the patterned one (or the program's).
        let material = surface.textured.as_ref().map(|t| &t.material).or(material);
        // S3c: the rain, dust and snow over all of it.
        let weathered = surface
            .weather
            .zip(material)
            .and_then(|((l, porosity), m)| crate::weather::weathered(m, l, porosity));
        let material = weathered.as_ref().or(material);

        // S7: a surface of a clear solid in a scene that nests them: a false hit is crossed
        // straight (the list notes or forgets the solid), a true one refracts against the medium
        // beyond it. An exit vertex of a walk is always a way out.
        let solid = surface
            .instance
            .and_then(|(i, _)| prepared.nested_solid(scene, i));
        let mut nested_other: Option<f32> = None;
        if let (Some(entry), None) = (solid, exit) {
            let crossing = interior.crossing(entry, surface.outside);
            let matched = match crossing {
                nested::Crossing::True { other } => {
                    nested_other = Some(other);
                    let eta = nested::relative_index(entry.ior, other, surface.outside);
                    (eta - 1.0).abs() < nested::MATCHED
                }
                nested::Crossing::False => true,
            };
            if matched && false_hits < nested::MAX_FALSE_HITS {
                false_hits += 1;
                interior.pass(entry, surface.outside);
                if crossing != nested::Crossing::False {
                    // An index-matched interface: the medium beyond is the list's top now.
                    (medium, scatter) = prepared.inside_of(scene, interior.top());
                }
                let origin = offset_origin(surface.hit_point, -surface.geometric);
                offset += (origin - ray.origin).dot(ray.dir);
                ray = Ray::new(origin, ray.dir);
                continue;
            }
        }

        // Emitters reflect nothing: add their light and stop.
        if let (Some((instance, front)), Some(m)) = (surface.instance, material) {
            if m.is_emissive() {
                let one_sided = scene
                    .geometry
                    .instances()
                    .get(instance as usize)
                    .is_some_and(|i| i.flags & INSTANCE_ONE_SIDED != 0);
                if (front || !one_sided) && !(dropped && lights.is_mesh_light(instance)) {
                    let weight = scattered.map_or(1.0, |s| {
                        let cos = surface.geometric.dot(ray.dir);
                        lights.emitter_weight(instance, s, offset + t_geometry, cos)
                    });
                    let radiance = match (&surface.textured, &surface.programmed) {
                        (Some(t), _) => t.emission,
                        (None, Some(p)) => p.emission,
                        (None, None) => m.radiance(),
                    };
                    let c = throughput * radiance * weight;
                    let added = prepared.add(&mut sum, c, clamp_n >= 2);
                    if let Some(record) = guide_record.as_deref_mut() {
                        record.exclude(added);
                    }
                    if S::ON {
                        split.light(added, reflected, emission_group(scene, instance));
                    }
                }
                break;
            }
            // A cut-out lets the ray through with probability 1 - opacity.
            if m.opacity < 1.0 && cutouts < MAX_CUTOUTS && exit.is_none() {
                let u = sampler.get1(cutout_dim(bounce, cutouts));
                cutouts += 1;
                if u >= m.opacity.max(0.0) {
                    let origin = offset_origin(surface.hit_point, -surface.geometric);
                    offset += (origin - ray.origin).dot(ray.dir);
                    ray = Ray::new(origin, ray.dir);
                    if !surface.outside {
                        scatter = None; // out of a scattering solid through a cut-out
                    }
                    continue;
                }
            }
            // An emission image adds its radiance to the surface's reflection (M2b); found by the
            // rays that hit it, it is not sampled as a light.
            if let Some(t) = surface.textured.as_ref().filter(|t| peak(t.emission) > 0.0) {
                let added = prepared.add(&mut sum, throughput * t.emission, clamp_n >= 2);
                split.light(added, reflected, emission_group(scene, instance));
            }
            // So does a program's emission on a material that is not an emitter (M3b).
            if let Some(p) = surface
                .programmed
                .as_ref()
                .filter(|p| peak(p.emission) > 0.0)
            {
                let added = prepared.add(&mut sum, throughput * p.emission, clamp_n >= 2);
                split.light(added, reflected, emission_group(scene, instance));
            }
        }

        if prepared.spent(diff, spec) {
            break;
        }

        let bsdf = match (exit, material) {
            (Some(eta2), _) => Bsdf::medium_exit(eta2),
            (None, Some(m)) if dispersion::is_dispersive(m) => {
                // The first dispersive glass chooses the path's wavelength (E9c).
                let b = match band {
                    Some(b) => b,
                    None => {
                        let b = dispersion::Band::choose(sampler.get1(DIM_DISPERSION));
                        throughput = b.mask(throughput);
                        band = Some(b);
                        b
                    }
                };
                match nested_other {
                    Some(other) => Bsdf::surface_nested(m, surface.outside, b.index(m), other),
                    None => Bsdf::surface_at(m, surface.outside, b.index(m)),
                }
            }
            (None, Some(m)) => match nested_other {
                Some(other) => Bsdf::surface_nested(m, surface.outside, m.ior, other),
                None => Bsdf::surface(m, surface.outside),
            },
            (None, None) => prepared.floor_bsdf,
        };
        // S4b: the forward lobe of a particle that has one (dust, pollen, a dust cloud).
        let forward = match (exit, surface.instance, material) {
            (None, Some((i, _)), Some(m)) if prepared.particles => {
                prepared.forward_lobe(scene, i, m)
            }
            _ => None,
        };
        let bsdf = match forward {
            Some(lobe) => bsdf.with_forward(lobe),
            None => bsdf,
        };
        // Through the particle: where the rays of its forward lobe that cross it go on from (from
        // the far side of what the ray that found it saw: the widened particle for a camera ray).
        let through = |dir: Vec3| -> Option<Vec3> {
            let (i, _) = surface.instance?;
            forward?;
            let set = scene.geometry.particle_set(i)?;
            let r = Ray::new(surface.hit_point, dir);
            let far = r.at(set.exit(surface.triangle, &r, 0.0, primary));
            let n = set.normal(surface.triangle, far);
            Some(offset_origin(far, if n.dot(dir) < 0.0 { -n } else { n }))
        };
        // A pattern that stretches the roughness along its grain gives the frame its tangent.
        // M3c: so does a program's wood (its grain, where its anisotropy is above 0).
        let frame = surface
            .tint
            .and_then(|t| t.frame(surface.normal))
            .or_else(|| {
                surface
                    .programmed
                    .as_ref()
                    .and_then(|p| p.frame(surface.normal))
            })
            .unwrap_or_else(|| {
                prepared.frame(
                    surface.instance.map(|(i, _)| i),
                    surface.point,
                    surface.normal,
                )
            });
        let wo = frame.to_local(-ray.dir);
        let ng = surface.geometric;
        let origin = offset_origin(surface.point, ng);
        let dims = bounce_dim(bounce);

        // Caustics: every receiver gathers the photons (the first one's light is direct, a later
        // one's indirect, clamped as such); the state after this vertex (unless its event turns
        // out straight) says whether its light of photon lights is the map's.
        let mut next_state = state;
        if let Some((map, setup)) = caustics {
            let caster = surface
                .instance
                .is_some_and(|(i, _)| setup.is_caster_instance(i));
            if !caster {
                let budget = prepared.max_depth.saturating_sub(diff + 1);
                // A medium's exit vertex gathers the photons on the outside of its surface,
                // where its lobe looks (E9b).
                let side = if exit.is_some() {
                    -surface.geometric
                } else {
                    surface.geometric
                };
                let mut parts = Parts::new();
                let c = gather_at(
                    map,
                    &bsdf,
                    &frame,
                    wo,
                    surface.hit_point,
                    side,
                    budget,
                    &mut parts.tell::<S>(),
                );
                let whole = throughput * c;
                let added = prepared.add(&mut sum, whole, state != CausticState::Eye);
                parts.give(split, throughput, whole, added, reflected);
            }
            next_state = state.after(caster);
        }
        let drop_nee = caustics.is_some() && next_state.photons_bring_it();

        // S4b: a smooth clear particle (a drop, a bubble) only reflects and refracts like a mirror:
        // next-event estimation there can only find delta lights, and every other light is left
        // to its BSDF ray, which counts what it finds whole (a density of infinity in the MIS).
        let mirror = prepared.particles
            && prepared.mirror_particles
            && surface.instance.is_some_and(|(i, _)| {
                scene
                    .geometry
                    .particle_set(i)
                    .is_some_and(|set| set.is_clear())
            })
            && material.is_some_and(is_mirror);

        // K5: where the path guide samples this vertex (the quadtree of its leaf and the BSDF's
        // share of the mixture); never at a medium's exit, a mirror particle or a particle's
        // forward lobe, nor where the BSDF has no broad lobe.
        let site = match guide {
            Some(g) if exit.is_none() && !mirror && forward.is_none() => {
                g.site(surface.point, surface.geometric, &bsdf, wo)
            }
            _ => None,
        };

        // Next-event estimation: one light, chosen by what each one can send to this point.
        let selection = lights.select(surface.point);
        let light_sample = lights.sample_selected(
            &selection,
            sampler.get1(dims + OFFSET_LIGHT_SELECT),
            sampler.get2(dims + OFFSET_LIGHT),
        );
        // No test against the geometric normal here: a light above the shading horizon but
        // below a coarse facet's plane is decided by the shadow ray from the lifted point, which
        // keeps the terminator smooth (a ray into the surface hits it and is shadowed).
        // L8: a light linked away from this part gives it nothing.
        let part = surface.instance.map(|(i, _)| i);
        if let Some(ls) = light_sample.filter(|ls| {
            !(drop_nee && ls.photon)
                && (ls.delta || !mirror)
                && (ls.link == NO_LINK || lights.lights_part(ls.link, part))
        }) {
            let wi = frame.to_local(ls.wi);
            let lobes = if ls.glossy {
                Lobes::All
            } else {
                Lobes::Diffuse
            };
            // L8: the light's weights for the diffuse and the specular lobes.
            let (kd, ks) = lights.weights(ls.link);
            let f = if kd == 1.0 && ks == 1.0 {
                bsdf.eval(wo, wi, lobes)
            } else {
                weighted_eval(&bsdf, wo, wi, lobes, kd, ks)
            };
            if peak(f) > 0.0 {
                // Light behind a refracting surface: the shadow ray leaves from its other side (from
                // beyond a particle that its forward lobe lights through, S4b, that much nearer
                // the light).
                let (from, distance) = if wi.z < 0.0 {
                    match through(ls.wi) {
                        Some(o) => (o, ls.distance - (o - surface.point).dot(ls.wi).max(0.0)),
                        None => (offset_origin(surface.hit_point, -ng), ls.distance),
                    }
                } else {
                    (origin, ls.distance)
                };
                // A light that casts no shadow (L4) arrives whatever is in the way.
                let arrives = if !ls.shadow {
                    Some(Rgb::WHITE)
                } else if exit.is_some() {
                    // From a medium's exit, through thin walls too (with caustics, what a
                    // photon light sends through a wall is the map's).
                    *rays += 1;
                    prepared
                        .shadow_from_exit(scene, tracer, &shadow_ray(from, ls.wi, distance))
                        .filter(|&(_, walls)| !(walls && ls.photon && caustics.is_some()))
                        .map(|(pass, _)| pass)
                } else {
                    *rays += 1;
                    let shadow = shadow_ray(from, ls.wi, distance);
                    match lights.shadow_set(ls.link) {
                        // L8: only some parts cast this light's shadow.
                        Some(set) => prepared.shadow_linked(scene, tracer, &shadow, set),
                        None => prepared.shadow(scene, tracer, &shadow),
                    }
                };
                if let Some(pass) = arrives {
                    // S5: what the air in between lets through (ratio tracking).
                    let pass = match (&prepared.volumes, medium.is_none()) {
                        (Some(air), true) => {
                            let mut draws =
                                volume::Draws::new(sampler, bounce, volume::DRAWS_SURFACE);
                            let through =
                                air.transmittance(&Ray::new(from, ls.wi), distance, &mut draws);
                            pass * through
                        }
                        _ => pass,
                    };
                    let weight = if ls.delta || !ls.glossy {
                        1.0
                    } else {
                        // K5: against the mixture's density where the guide samples.
                        let p = bsdf.pdf(wo, wi);
                        let p = match &site {
                            Some(s) => s.mix(p, ls.wi),
                            None => p,
                        };
                        lights.sampled_weight(ls.pdf, p)
                    };
                    let mut c = throughput * f * ls.radiance * (wi.z.abs() * weight / ls.pdf);
                    if pass != Rgb::WHITE {
                        c = c * pass;
                    }
                    let added = prepared.add(&mut sum, c, clamp_n >= 1);
                    if S::ON {
                        // At the first surface, the share of this light its specular lobes reflect
                        // (none of a light that only lights the diffuse lobe).
                        let share = match (primary, ls.glossy) {
                            (true, true) if kd != 1.0 || ks != 1.0 => {
                                let s = specular_share(&bsdf, wo, wi);
                                let kept =
                                    |s: f32| (ks * s) / (kd * (1.0 - s) + ks * s).max(1.0e-30);
                                Rgb::new(kept(s.r), kept(s.g), kept(s.b))
                            }
                            (true, true) => specular_share(&bsdf, wo, wi),
                            (true, false) => Rgb::BLACK,
                            (false, _) => reflected,
                        };
                        split.light(added, share, ls.group);
                    }
                }
            }
        }

        // The next direction (K5: from the BSDF or the guide, with the mixture's density; the
        // BSDF's own density decides how sharp the path still is).
        let (bs, lobe_pdf) = match &site {
            None => {
                let Some(bs) = bsdf.sample(wo, sampler.get2(dims + OFFSET_BSDF)) else {
                    break;
                };
                (bs, bs.pdf)
            }
            Some(s) => {
                let Some(sampled) = s.sample(&bsdf, &frame, wo, sampler.get2(dims + OFFSET_BSDF))
                else {
                    break;
                };
                sampled
            }
        };
        let transmitted = bs.wi.z < 0.0;
        let wi = if bs.straight {
            ray.dir
        } else {
            frame.to_world(bs.wi).normalize()
        };
        if transmitted {
            if wi.dot(ng) >= 0.0 {
                break; // a refraction the shading normal sent back out
            }
        } else if wi.dot(ng) <= 0.0 {
            break; // the shading normal sent it below the actual surface
        }
        throughput = throughput * bs.weight;
        // K5: the training records this vertex (its radiance is known when the path ends).
        let mut recorded = false;
        if let (Some(record), Some(g)) = (guide_record.as_deref_mut(), guide) {
            if !bs.straight
                && exit.is_none()
                && !mirror
                && forward.is_none()
                && bsdf.broad_share(wo) > 0.0
            {
                let pg = g.pdf_at(surface.point, surface.geometric, wi);
                let fcos = (bs.weight * bs.pdf).luminance();
                record.push(
                    g,
                    surface.point,
                    surface.geometric,
                    wi,
                    throughput,
                    sum,
                    (bs.pdf, lobe_pdf, pg, fcos),
                );
                recorded = true;
            }
        }
        // E14: a specular event spends the specular budget; Russian roulette waits for a vertex
        // that is not one.
        let delta = prepared.is_delta(bs.straight, bs.narrow);
        if S::ON && primary && !bs.straight {
            reflected = specular_share(&bsdf, wo, bs.wi);
        }
        // L8: what this vertex was, for the lights the ray finds.
        if lights.has_links() && !bs.straight {
            receiver = Receiver {
                known: true,
                part,
                specular: lobe_share(&bsdf, wo, bs.wi),
            };
        }
        if diff >= 2 && !delta {
            let survive = peak(throughput).clamp(0.05, 1.0);
            if sampler.get1(dims + OFFSET_ROULETTE) >= survive {
                break;
            }
            throughput = throughput / survive;
        }
        if !(peak(throughput) > 0.0 && peak(throughput).is_finite()) {
            break;
        }
        // Through a particle by its forward lobe (S4b): from its far side, and never into it.
        let beyond = if transmitted && !bs.straight {
            through(wi)
        } else {
            None
        };
        let next_origin = match beyond {
            Some(o) => o,
            None if transmitted => offset_origin(surface.hit_point, -ng),
            None => origin,
        };
        if bs.straight {
            offset += (next_origin - ray.origin).dot(ray.dir);
        } else {
            // From the last real vertex to this one.
            let distance = offset + t_geometry;
            cone_width += prepared.textures.camera().spread() * (offset + t_nearest);
            bsdf_pdf = Some(if mirror { f32::INFINITY } else { bs.pdf });
            if let Some(record) = guide_record.as_deref_mut() {
                record.arm(recorded);
            }
            sampled_at = selection;
            primary = false;
            sharp = sharp && lobe_pdf >= SHARP_PDF;
            crossings = 0;
            // A ray that leaves from beyond a particle is that far from its vertex already.
            offset = beyond.map_or(0.0, |o| (o - surface.point).dot(wi).max(0.0));
            state = next_state;
            // E9b: a BSDF sample of an exit vertex that crosses a thin wall in and out is, for
            // multiple importance sampling, one straight event of that vertex, as its shadow rays
            // cross the wall.
            let (mut next_exit, mut next_wall) = (None, None);
            if exit.is_some() {
                next_exit = Some((bs.pdf, selection));
            } else if let (Some((pdf, from)), Some((i, _)), true) =
                (exit_pdf, surface.instance, transmitted)
            {
                match wall {
                    // Into a wall the shadow rays along this direction would cross (the same
                    // test as theirs, on the straight ray).
                    None if surface.outside => {
                        *rays += 1;
                        let ng = surface.geometric;
                        if prepared
                            .far_face(scene, tracer, i, surface.hit_point, ng, ray.dir)
                            .is_some()
                        {
                            next_exit = Some((pdf, from));
                            next_wall = Some((i, distance));
                        }
                    }
                    // Out of it: the pair is one straight event of the exit vertex, with its
                    // density and the light selection its next-event estimation used.
                    Some((w, before)) if w == i && !surface.outside => {
                        bsdf_pdf = Some(pdf);
                        sampled_at = from;
                        offset = before + distance;
                        next_exit = Some((pdf, from));
                    }
                    _ => {}
                }
            }
            exit_pdf = next_exit;
            wall = next_wall;
            if transmitted && beyond.is_none() && solid.is_some() {
                // S7: into the solid or out of it by the list (an exit vertex leaves the walk's
                // medium into what is beyond its surface); the inside is the list's top.
                if let Some(entry) = solid {
                    interior.pass(entry, surface.outside);
                    (medium, scatter) = prepared.inside_of(scene, interior.top());
                }
            } else if transmitted && beyond.is_none() {
                // Into the solid, or out of it.
                medium = if surface.outside {
                    material.and_then(|_| {
                        surface
                            .instance
                            .and_then(|(i, _)| prepared.medium_inside(scene, i))
                    })
                } else {
                    None
                };
                scatter = if surface.outside {
                    surface
                        .instance
                        .and_then(|(i, _)| prepared.scattering_of(scene, i))
                } else {
                    None
                };
            }
        }
        ray = Ray::new(next_origin, wi);
        bounce += 1;
        if delta {
            spec += 1;
            if clamp_n > 0 {
                clamp_n += 1;
            }
        } else {
            diff += 1;
            clamp_n += 1;
        }
    }
    if let Some(record) = guide_record {
        record.close(sum);
    }
    (sum, alpha * alpha_weight)
}

/// K8: the light group of what instance `instance` (or a particle set) emits.
fn emission_group(scene: &Scene, instance: u32) -> u8 {
    scene
        .geometry
        .material_of(instance)
        .map_or(0, |id| scene.material_group(id as usize))
}

/// K8: what is behind the shadow catcher where a camera ray meets it, by light group.
struct Behind([Rgb; LIGHT_GROUPS]);

impl Behind {
    #[inline(always)]
    fn new() -> Behind {
        Behind([Rgb::BLACK; LIGHT_GROUPS])
    }

    /// Tells `split` of the light `shown` the catcher let through, each group by its share of what
    /// is behind it, channel by channel.
    fn give<S: Split>(&self, split: &mut S, shown: Rgb, reflected: Rgb) {
        if !S::GROUPS {
            split.light(shown, reflected, 0);
            return;
        }
        let mut whole = Rgb::BLACK;
        for &c in &self.0 {
            whole += c;
        }
        let share = |part: f32, whole: f32| if whole > 0.0 { part / whole } else { 0.0 };
        for (g, c) in self.0.iter().enumerate() {
            let k = Rgb::new(
                share(c.r, whole.r),
                share(c.g, whole.g),
                share(c.b, whole.b),
            );
            if peak(k) > 0.0 {
                split.light(shown * k, reflected, g as u8);
            }
        }
    }
}

/// Largest share of the open floor's light the caustics on the shadow catcher may add (a focus
/// is many times brighter than the floor around it).
const CATCHER_MAX_CAUSTIC: f32 = 64.0;

/// A camera ray that hit the shadow catcher at `t`: the background behind it times the fraction
/// of light the scene does not block, or (transparent background) black with the blocked
/// fraction as alpha. With the photon map of the sample (`photons`), the caustics on it as well:
/// their light over the open floor's, times the background ([`crate::caustics`]).
/// What is behind goes to `behind` by light group when the listener wants the groups (K8).
#[allow(clippy::too_many_arguments)]
fn shadow_catcher<T: Tracer, S: Split>(
    scene: &Scene,
    prepared: &Prepared,
    tracer: &T,
    sampler: &PixelSampler,
    ray: &Ray,
    t: f32,
    screen: (f32, f32),
    photons: Option<&PhotonMap>,
    behind: &mut Behind,
    rays: &mut u64,
) -> (Rgb, f32) {
    let lights = &prepared.lights;
    let (lit, open) = floor_light(scene, prepared, tracer, sampler, ray, t, rays);
    let unshadowed = unshadowed(lit, open);
    // The caustics on the catcher, relative to the open floor's light.
    let caustic = photons.filter(|_| open > 0.0).map(|map| {
        let (x, n) = floor_point(prepared, ray, t);
        let budget = prepared.max_depth.saturating_sub(1);
        gather_catcher(map, x, n, budget).map(|c| {
            let k = c / open;
            if k.is_finite() {
                k.clamp(0.0, CATCHER_MAX_CAUSTIC)
            } else {
                0.0
            }
        })
    });
    let shown = |behind: Rgb| match caustic {
        Some(k) => behind * unshadowed + behind * k,
        None => behind * unshadowed,
    };
    match prepared.background {
        Background::Transparent => (Rgb::BLACK, 1.0 - unshadowed),
        Background::Environment => {
            let seen = lights.escaped_telling(ray.dir, None, &mut |group, c| {
                if S::GROUPS {
                    behind.0[usize::from(group) % LIGHT_GROUPS] += c;
                }
            });
            (shown(exterior(scene, seen)), 1.0)
        }
        Background::Color | Background::Backplate => {
            let seen = prepared.backdrop(screen);
            if S::GROUPS {
                behind.0[usize::from(scene.backdrop_group())] = seen;
            }
            (shown(seen), 1.0)
        }
    }
}

/// Where `ray` meets the floor plane at `t`, and the plane's normal towards the ray.
#[inline]
fn floor_point(prepared: &Prepared, ray: &Ray, t: f32) -> (Vec3, Vec3) {
    let p = ray.at(t);
    (
        Vec3::new(p.x, p.y, prepared.floor_z),
        Vec3::new(0.0, 0.0, if ray.dir.z < 0.0 { 1.0 } else { -1.0 }),
    )
}

/// The fraction of the light reaching the floor that the scene does not block (1 where none
/// reaches it).
#[inline]
fn unshadowed(lit: f32, open: f32) -> f32 {
    if open > 0.0 {
        (lit / open).clamp(0.0, 1.0)
    } else {
        1.0
    }
}

/// The shadow of the scene on the studio floor, for one sample (K8, the shadow pass): `None` when
/// the camera ray `ray` meets an object first, 0 when it meets neither an object nor the floor, and
/// where it meets the floor (visible or a shadow catcher) the share of the light the scene blocks
/// there: for the same sample, the number the shadow catcher shows.
pub fn floor_shadow<T: Tracer>(
    scene: &Scene,
    prepared: &Prepared,
    tracer: &T,
    sampler: &PixelSampler,
    ray: &Ray,
    rays: &mut u64,
) -> Option<f32> {
    *rays += 1;
    let t_geometry = tracer.trace_camera(ray).map_or(f32::INFINITY, |h| h.t);
    let t_floor = prepared.floor_t(ray, true);
    if t_floor < t_geometry {
        let (lit, open) = floor_light(scene, prepared, tracer, sampler, ray, t_floor, rays);
        return Some(1.0 - unshadowed(lit, open));
    }
    (t_geometry == f32::INFINITY).then_some(0.0)
}

/// Luminance of the light reaching the floor plane where `ray` meets it at `t`, with the scene in
/// the way and without it: one light sample and one BSDF sample of a white Lambertian plane.
fn floor_light<T: Tracer>(
    scene: &Scene,
    prepared: &Prepared,
    tracer: &T,
    sampler: &PixelSampler,
    ray: &Ray,
    t: f32,
    rays: &mut u64,
) -> (f32, f32) {
    let lights = &prepared.lights;
    let (x, n) = floor_point(prepared, ray, t);
    let frame = Frame::from_normal(n);
    let origin = offset_origin(x, n);
    let lambert = Bsdf::lambert(Rgb::WHITE);
    let wo = frame.to_local(-ray.dir);
    let dims = bounce_dim(0);
    // Luminance of the light reaching the plane with and without the scene in the way.
    let mut lit = 0.0f32;
    let mut open = 0.0f32;

    // The catcher's shadow is a ratio of one sample's lit and open light, so how dark it comes
    // out depends on how the light is chosen: it keeps the choice by flux of before E12 (for its
    // light sample and its BSDF probe's MIS alike), and with it the look of every catcher.
    let selection = lights.select_by_flux(x);
    let light_sample = lights.sample_selected(
        &selection,
        sampler.get1(dims + OFFSET_LIGHT_SELECT),
        sampler.get2(dims + OFFSET_LIGHT),
    );
    if let Some(ls) = light_sample.filter(|ls| ls.wi.dot(n) > 0.0) {
        let wi = frame.to_local(ls.wi);
        let weight = if ls.delta || !ls.glossy {
            1.0
        } else {
            lights.sampled_weight(ls.pdf, lambert.pdf(wo, wi))
        };
        let c =
            (lambert.eval(wo, wi, Lobes::All) * ls.radiance).luminance() * wi.z * weight / ls.pdf;
        if c.is_finite() {
            open += c;
            // The catcher itself is invisible: only the geometry blocks (cut-outs and thin
            // walls in part); a light that casts no shadow (L4) is never blocked.
            let probe = shadow_ray(origin, ls.wi, ls.distance);
            if !ls.shadow {
                lit += c;
            } else if !prepared.any_passable {
                *rays += 1;
                if !tracer.occluded(&probe) {
                    lit += c;
                }
            } else {
                *rays += 1;
                let (keep, blocker) = prepared.walk(scene, tracer, &probe);
                if blocker == f32::INFINITY {
                    lit += c * keep.luminance();
                }
            }
        }
    }

    if let Some(bs) = lambert.sample(wo, sampler.get2(dims + OFFSET_BSDF)) {
        let wi = frame.to_world(bs.wi).normalize();
        let probe = Ray::new(origin, wi);
        *rays += 1;
        let (keep, blocker) = if prepared.any_passable {
            prepared.walk(scene, tracer, &probe)
        } else {
            (
                Rgb::WHITE,
                tracer.trace_shadow(&probe).map_or(f32::INFINITY, |h| h.t),
            )
        };
        let bsdf = Scattered {
            pdf: bs.pdf,
            from: &selection,
            receiver: crate::light::Receiver::UNKNOWN,
        };
        let all =
            lights.crossed(&probe, f32::INFINITY, Some(bsdf)) + lights.escaped(wi, Some(bsdf));
        let mut reached = if blocker == f32::INFINITY {
            all
        } else {
            lights.crossed(&probe, blocker, Some(bsdf))
        };
        if keep != Rgb::WHITE {
            reached = reached * keep;
        }
        let (a, r) = (
            (all * bs.weight).luminance(),
            (reached * bs.weight).luminance(),
        );
        if a.is_finite() && r.is_finite() {
            open += a;
            lit += r;
        }
    }

    (lit, open)
}

/// K3: what a camera ray sees of the environment, `seen`, times the camera's exterior factor
/// ([`crate::scene::Camera::exterior`]); unchanged at 1.
#[inline]
fn exterior(scene: &Scene, seen: Rgb) -> Rgb {
    let k = scene.camera.exterior;
    if k == 1.0 {
        seen
    } else {
        seen * k
    }
}

#[cfg(test)]
mod e14_tests;
#[cfg(test)]
mod e15_tests;
#[cfg(test)]
mod k4_tests;
#[cfg(test)]
mod l11_tests;
#[cfg(test)]
mod l8_tests;
#[cfg(test)]
mod nested_tests;
#[cfg(test)]
mod particle_tests;
#[cfg(test)]
mod section_tests;
#[cfg(test)]
mod tests;
#[cfg(test)]
mod w1_place_tests;
#[cfg(test)]
mod w1_tests;
