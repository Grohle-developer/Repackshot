//! The denoiser's guides through glass (phase E15).
//!
//! The albedo and normal passes of X2 stop at the first surface a camera ray meets: behind a
//! lens, a window or a bottle they give the glass's own colour and one normal, so a denoiser
//! guided by them cannot tell the label or the inner element it sees through the glass from the
//! glass. These guides follow the **delta chain** instead: when the first hit is a surface that
//! scatters nothing but a mirror reflection and a refraction (smooth clear glass, a thin clear
//! wall, a polished metal), the ray takes the one of the two that carries more of the light
//! (the larger Fresnel term, a fixed rule: no random draw, so every pixel and every sample
//! of one pixel agree), and so on, up to [`MAX_EVENTS`] events, until it meets a surface that
//! is not one. The guide there is that surface's albedo **multiplied by the throughput of the
//! chain** (what the interfaces and the tint let through) and its normal. This is what the
//! documentation of denoisers recommends for "denoising through glass" (Intel Open Image
//! Denoise's does, among them); the code is ours, from the physics.
//!
//! What the chain takes into account: the exact Fresnel reflectance of every dielectric
//! interface (and `2R / (1 + R)` for a thin sheet), total internal reflection, the tint of a
//! clear material once per pass (once per solid, at its exit; per thin wall), its absorption
//! distance (Beer–Lambert, over the segment inside) and a polished metal's Schlick reflectance.
//! What it leaves out, as a guide is not an image: dispersion, thin films, scattering media,
//! nested solids' priorities and the particles of the ambient effects.
//!
//! A chain that does not end on a surface (it escapes to the environment, is absorbed, is cut
//! off by the floor of a shadow catcher or runs out of events) gives the **first hit's own
//! guide**, what X2's passes give: with nothing to see behind the glass, the glass's edges and
//! tint are the best guide there is. A first hit that is not a delta surface is untouched
//! (and no ray is cast for it).
//!
//! These are not passes of X2's contract: the AI post-processing never receives them, only the
//! denoiser reads them ([`crate::passes::PASS_GUIDE_GLASS`]).

use super::{
    beer_lambert, medium_of, surface_albedo, FirstHit, Prepared, Tracer,
};
use crate::bsdf::{fresnel_dielectric, refract};
use crate::color::Rgb;
use crate::math::{offset_origin, Ray, Vec3};
use crate::scene::{Material, Scene, MATERIAL_FLAG_THIN, MATERIAL_GLASS};

/// Most events (reflections and refractions) of a delta chain. Beyond them the guide is the first
/// hit's. A pane, a bottle and a lens of a few elements fit; a whole camera lens does not.
pub const MAX_EVENTS: u32 = 12;
/// The widest GGX `α` (roughness squared) a lobe may have and still count as a delta here: 0.15
/// of roughness, the narrow-lobe definition of E14.
pub const NARROW_ALPHA: f32 = 0.0225;

/// What a surface does to a ray as far as the guides are concerned.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Delta {
    /// Smooth clear dielectric: reflects and refracts (a thin one transmits straight).
    Glass {
        /// A thin wall: the transmitted ray keeps its direction.
        thin: bool,
    },
    /// Polished metal: reflects only.
    Mirror,
}

/// What `m` is to a camera ray: a delta surface or not.
pub fn delta_of(m: &Material) -> Option<Delta> {
    let narrow = |roughness: f32| roughness * roughness <= NARROW_ALPHA;
    if m.is_emissive() || m.opacity < 1.0 || !narrow(m.roughness) {
        return None;
    }
    let glass = m.kind == MATERIAL_GLASS;
    if m.transmission >= 1.0
        && (glass || m.metallic <= 0.0)
        && (m.coat <= 0.0 || narrow(m.coat_roughness))
    {
        return Some(Delta::Glass {
            thin: m.flags & MATERIAL_FLAG_THIN != 0,
        });
    }
    (!glass && m.metallic >= 1.0 && m.transmission <= 0.0 && m.coat <= 0.0).then_some(Delta::Mirror)
}

/// What a denoiser is guided by at a pixel's sample.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Guide {
    /// Albedo times the throughput of the chain.
    pub albedo: Rgb,
    /// Unit normal at the end of the chain, facing the ray that arrived there (0 on the
    /// background).
    pub normal: Vec3,
}

/// The first-hit guide: X2's albedo and normal of `hit`.
pub fn first_guide(scene: &Scene, hit: FirstHit) -> Guide {
    match hit {
        FirstHit::Background => Guide {
            albedo: Rgb::BLACK,
            normal: Vec3::ZERO,
        },
        FirstHit::Floor { normal, .. } => Guide {
            albedo: scene.floor.color,
            normal,
        },
        FirstHit::Surface { albedo, normal, .. } => Guide { albedo, normal },
    }
}

/// The guide of a camera ray `ray` whose first hit (`first`, from [`super::first_hit`]) is known:
/// the first hit's own unless it is a delta surface, then the end of its chain.
pub fn through_glass<T: Tracer>(
    scene: &Scene,
    prepared: &Prepared,
    tracer: &T,
    ray: &Ray,
    first: FirstHit,
) -> Guide {
    let base = first_guide(scene, first);
    let FirstHit::Surface { instance, .. } = first else {
        return base;
    };
    if delta_of(prepared.material(scene, instance)).is_none() {
        return base;
    }
    chain(scene, prepared, tracer, ray).unwrap_or(base)
}

/// Follows the delta chain of the camera ray `ray`; `None` when it does not end on a surface.
fn chain<T: Tracer>(
    scene: &Scene,
    prepared: &Prepared,
    tracer: &T,
    ray: &Ray,
) -> Option<Guide> {
    let mut ray = *ray;
    let mut throughput = Rgb::WHITE;
    for event in 0..=MAX_EVENTS {
        let camera = event == 0;
        let hit = if camera {
            tracer.trace_camera(&ray)
        } else {
            tracer.trace(&ray)
        };
        let t_geometry = hit.map_or(f32::INFINITY, |h| h.t);
        let t_floor = prepared.floor_t(&ray, camera);
        if t_geometry == f32::INFINITY && t_floor == f32::INFINITY {
            return None;
        }
        if t_floor < t_geometry {
            // The floor is the end of the chain (it is not a delta surface).
            let normal = Vec3::new(0.0, 0.0, if ray.dir.z < 0.0 { 1.0 } else { -1.0 });
            return Some(Guide {
                albedo: scene.floor.color * throughput,
                normal,
            });
        }
        let details = scene.geometry.hit_details(&ray, hit?)?;
        let material = prepared.material(scene, details.instance);
        let Some(delta) = delta_of(material).filter(|_| details.instance < instance_count(scene))
        else {
            return Some(Guide {
                albedo: surface_albedo(scene, prepared, &ray, &details) * throughput,
                normal: prepared.bevel.pass_normal(scene, &ray, &details),
            });
        };
        if event == MAX_EVENTS {
            return None;
        }
        // The side the ray arrived on, and what the segment it travelled inside absorbed.
        let incoming = ray.dir.normalize();
        if !details.outside {
            if let Some(sigma) = medium_of(material) {
                throughput = throughput * beer_lambert(sigma, details.t * ray.dir.length());
            }
        }
        let n = details.normal;
        let cos_i = (-incoming).dot(n).clamp(0.0, 1.0);
        let reflected = incoming - n * (2.0 * incoming.dot(n));
        let geometric = details.geometric_normal;
        let reflect = |throughput: Rgb| {
            let dir = if reflected.dot(geometric) > 0.0 {
                reflected
            } else {
                incoming - geometric * (2.0 * incoming.dot(geometric))
            };
            (offset_origin(details.point, geometric), dir, throughput)
        };
        let (origin, dir, next) = match delta {
            Delta::Mirror => {
                // Schlick's approximation of a conductor's Fresnel term from its colour.
                let m = (1.0 - cos_i).clamp(0.0, 1.0);
                let w = m * m * m * m * m;
                let f = material.base_color.map(|c| c + (1.0 - c) * w);
                reflect(throughput * f)
            }
            Delta::Glass { thin } => {
                let eta = if details.outside {
                    material.ior.max(1.0)
                } else {
                    1.0 / material.ior.max(1.0)
                };
                let f = fresnel_dielectric(cos_i, eta);
                // A thin sheet: both faces and every bounce between them.
                let f = if thin { 2.0 * f / (1.0 + f) } else { f };
                // The larger Fresnel term wins; a tie transmits.
                let refracted = if thin {
                    Some(incoming)
                } else {
                    refract(-incoming, n, eta)
                };
                match refracted.filter(|_| f <= 0.5) {
                    None => reflect(throughput * f),
                    Some(dir) => {
                        let mut t = throughput * (1.0 - f);
                        // The tint of a clear material without an absorption distance: once
                        // per pass, at the exit of a solid or through a thin wall.
                        if (thin || !details.outside) && material.absorption_mm <= 0.0 {
                            t = t * material.base_color;
                        }
                        (offset_origin(details.point, -geometric), dir, t)
                    }
                }
            }
        };
        if !(next.r > 0.0 || next.g > 0.0 || next.b > 0.0) {
            return None;
        }
        throughput = next;
        ray = Ray::new(origin, dir);
    }
    None
}

/// Instances of the scene: the hits past them are the ambient effects' particles and strands,
/// which a chain does not follow.
fn instance_count(scene: &Scene) -> u32 {
    scene.geometry.instances().len() as u32
}
