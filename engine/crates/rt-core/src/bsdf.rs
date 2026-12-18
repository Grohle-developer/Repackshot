//! Surface scattering: the principled BSDF of `MATL.kind` 0 and 1 (glass is the principled
//! surface without metal).
//!
//! Lobes, all evaluated in the local shading frame (`z` is the shading normal on the side of
//! `wo`; `wo` and `wi` point away from the surface, `wi.z < 0` is transmission):
//!
//! * **Diffuse**: Lambert, albedo `base_color * (1 - metallic) * (1 - transmission)`, under the
//!   dielectric's specular layer, weighted (E9a2) by Kulla and Conty's
//!   `(1 - E_s(μo)) (1 - E_s(μi)) / (1 - E_s,avg)`, where `E_s` is the directional albedo of that
//!   specular layer (its single scattering with Schlick's Fresnel plus its extra lobe, from the
//!   energy tables; Schlick's `F(μ)` itself when smooth): a white base gives back exactly the
//!   energy the specular layer does not reflect, and the BSDF stays reciprocal. (Until E9a2 the
//!   weight was `(1 - F(μo)) (1 - F(μi))`, which lost `F_avg` of the diffuse, 8.6 % at ior 1.5.)
//!   Burley's retro-reflection term (B. Burley, "Physically-Based Shading at Disney", 2012) could
//!   replace the plain Lambert later.
//! * **Specular**: GGX / Trowbridge–Reitz microfacets (B. Walter et al., "Microfacet Models for
//!   Refraction through Rough Surfaces", EGSR 2007) with width `α = roughness²` (at least
//!   [`MIN_ALPHA`]), the height-correlated Smith masking-shadowing term (E. Heitz,
//!   "Understanding the Masking-Shadowing Function in Microfacet-Based BRDFs", *JCGT* 3(2), 2014)
//!   and Schlick's Fresnel (C. Schlick, "An Inexpensive BRDF Model for Physically-based
//!   Rendering", 1994): `F0 = ((ior - 1) / (ior + 1))²` for the opaque dielectric and
//!   `base_color` for the metal, blended by `metallic`. The grazing value is `F90 = min(1, 50 F0)`
//!   (S. Lagarde and C. de Rousiers, "Moving Frostbite to PBR", SIGGRAPH 2014 course notes), so an
//!   index-matched dielectric (`ior` 1) has no specular lobe at all instead of Schlick's invented
//!   grazing reflection.
//! * **Clear (transmission)**: the `transmission` share of the dielectric is clear glass: the
//!   same GGX microfacets reflect with the exact dielectric Fresnel `F(η)` and refract the rest
//!   (Walter et al. 2007, eqs. 15–21: the generalised half vector `h ∝ -(wo + η wi)`, the
//!   Jacobian `η² |wi·h| / (wo·h + η wi·h)²`, with the `1/η²` of radiance transport, so the
//!   radiance entering and leaving a solid comes back to what it was), with total internal
//!   reflection where `F = 1`. `η` is the index on the side of `wi` over the one of `wo`: `ior`
//!   entering, `1 / ior` leaving. Transmitted light is tinted by `√base_color` at each crossing
//!   (so a solid shows its colour once), or not at all when the material has an absorption
//!   distance (Beer–Lambert, applied by the integrator along the path inside). A **thin wall**
//!   (`MATL.flags` bit 1) has no inside: it reflects `R' = 2R / (1 + R)` (the sum of the
//!   reflections between its two faces, R the Fresnel of one) and transmits `1 - R'` straight
//!   through, tinted by `base_color`, without refraction; that straight lobe is a direction
//!   delta that only BSDF sampling produces ([`BsdfSample::straight`]).
//! * **Clear coat**: a second GGX lobe of width `coat_roughness²`, `ior` 1.5, scaled by `coat`;
//!   the specular lobes below are attenuated by `(1 - coat E_c(μo)) (1 - coat E_c(μi))` (the
//!   albedo-scaling layering, energy-conserving: what the coat reflects never reaches the base),
//!   with `E_c` the coat's directional albedo (E9a2; Schlick's curve when smooth), and the diffuse
//!   lobe by the product of both layers' transmissions normalised by their joint mean
//!   ([`energy::joint_norm`]). A solid clear material's coat is on its outside only, and the light
//!   it lets into the solid is `1 - coat E_c(μo)`.
//! * **Anisotropy**: with `anisotropy` `a > 0` the specular and clear lobes have the widths
//!   `αx = α / s`, `αy = α s` with `s = √(1 - 0.9 a)` (B. Burley 2012, the convention of
//!   Blender's Principled BSDF) along the frame's `x` (the tangent the integrator gives) and `y`;
//!   the distribution, Smith term and visible-normal sampling are the anisotropic GGX ones
//!   (Heitz 2014, 2018). `a = 0` computes exactly what the isotropic lobe computes.
//!
//! * **Thin film** (M7, [`film`]): a material with a film (a lens coating, a sensor's
//!   passivation) has, in place of Schlick's Fresnel of the specular lobe and of the exact one of
//!   the clear part, the reflectance of the film's layers over its substrate (the dielectric of
//!   `ior`, the metal's complex index, the glass on the far side of the surface): per channel,
//!   depending on the angle. What a clear part does not reflect it transmits, channel by
//!   channel, so reflection plus transmission is one. Sampling chooses between reflecting and
//!   refracting with the *luminance* of that reflectance (the weights carry the rest). The coat
//!   stays plain, over the film. A material without a film computes what it did before.
//! * **Forward lobe** (S4b, [`forward`]): the particles of the ambient effects that ask for it
//!   (dust, pollen, a dust cloud) scatter a share of the light by Henyey and Greenstein's phase
//!   function around the direction it travelled; the surface keeps the rest. Every other surface
//!   has none, and its BSDF is exactly the one described here.
//! * **Multiple scattering** (E9a, [`energy`]): rough lobes get back the light that single
//!   scattering loses between microfacets. The specular lobe (metal and opaque dielectric) and the
//!   coat get Kulla and Conty's extra lobe `F_ms (1 - E(μo)) (1 - E(μi)) / (π (1 - E_avg))`,
//!   sampled by the cosine; the clear part is divided by its own power albedo (Turquin 2019).
//!   Roughness 0 changes nothing.
//!
//! Sampling picks a lobe in proportion to an estimate of its reflectance towards `wo` (the
//! choice reuses the first BSDF dimension, rescaled): coat, specular, diffuse, clear. Inside the
//! clear lobe the same dimension, rescaled again, chooses reflection with the probability of the
//! macroscopic Fresnel `F(μo)` (at most 0.99) and refraction otherwise, then the GGX lobes are
//! sampled by their distribution of visible normals (E. Heitz, "Sampling the GGX Distribution of
//! Visible Normals", *JCGT* 7(4), 2018) and the diffuse lobe by the cosine. [`Bsdf::pdf`] is the
//! density of that whole procedure (the mixture of the lobes), which is what multiple importance
//! sampling needs, and the sample weight is `f |cos| / pdf` of the mixture.

use crate::color::Rgb;
use crate::fmath;
use crate::math::Vec3;
use crate::scene::{
    Material, MATERIAL_FLAG_EDGE_TINT, MATERIAL_FLAG_FILM, MATERIAL_FLAG_THIN, MATERIAL_GLASS,
};
use crate::warp;

pub mod conductor;
pub mod energy;
pub mod energy_table;
pub mod fibre;
pub mod film;
pub mod forward;

/// Smallest GGX width: roughness 0 renders as an almost perfect mirror.
pub const MIN_ALPHA: f32 = 1.0e-3;
/// E14: the widest GGX (`α`) whose samples spend the specular budget of a path instead of the
/// diffuse one: roughness 0.15 (`α = roughness²`), the narrowest [`crate::integrator::SHARP_PDF`]
/// calls a mirror-like lobe.
pub const NARROW_ALPHA: f32 = 0.0225;
/// Specular reflectance at normal incidence of the clear coat (ior 1.5).
const COAT_F0: f32 = 0.04;
/// M5a: the largest albedo of the sheen lobe of unit strength ([`Bsdf::sheen_f`]) over all
/// directions of `wo` (a test measures it): the layers under a sheen keep one minus this times its
/// strength, so that the whole stays below one.
pub const SHEEN_ALBEDO_MAX: f32 = 0.36;
/// M5a: the share of that a sheen's lobe is given among the others when sampling towards `wo`.
const SHEEN_CHOICE: f32 = 0.4;
/// Largest probability of choosing reflection inside the clear lobe (the rest refracts).
const MAX_REFLECT_PROBABILITY: f32 = 0.99;

/// Which lobes an evaluation includes.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Lobes {
    /// Everything.
    All,
    /// The diffuse lobe only (seen through the coat): what a light without the `glossy` flag
    /// lights.
    Diffuse,
}

/// A direction sampled from a [`Bsdf`].
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct BsdfSample {
    /// Incident direction in the local frame (`z > 0` reflection, `z < 0` transmission).
    pub wi: Vec3,
    /// `f(wo, wi) |cos(θi)| / pdf(wi)`; for a straight sample, its throughput.
    pub weight: Rgb,
    /// Density of the sampling procedure at `wi`, per steradian; for a straight sample, the
    /// probability of having chosen it.
    pub pdf: f32,
    /// The thin wall's straight transmission (`wi = -wo`, a direction delta): no other technique
    /// can find it, so it takes no part in multiple importance sampling.
    pub straight: bool,
    /// E14: the sample came from a lobe no wider than [`NARROW_ALPHA`] (a smooth dielectric's
    /// reflection or refraction, a mirror, a smooth coat), whichever direction it drew from the
    /// lobe's tails. A straight sample counts as narrow too. The integrator spends its specular
    /// budget on these ([`crate::scene::RenderSettings::glass_depth`]).
    pub narrow: bool,
}

/// A GGX distribution, isotropic or anisotropic.
#[derive(Clone, Copy, Debug, PartialEq)]
struct Ggx {
    ax: f32,
    ay: f32,
    /// `α²` of the isotropic lobe.
    a2: f32,
    iso: bool,
}

impl Ggx {
    /// E14: whether the distribution is no wider than [`NARROW_ALPHA`] along either axis.
    fn narrow(&self) -> bool {
        self.ax.max(self.ay) <= NARROW_ALPHA
    }

    fn new(alpha: f32, anisotropy: f32) -> Ggx {
        if anisotropy > 0.0 {
            let s = (1.0 - 0.9 * anisotropy).sqrt();
            Ggx {
                ax: (alpha / s).max(MIN_ALPHA),
                ay: (alpha * s).max(MIN_ALPHA),
                a2: alpha * alpha,
                iso: false,
            }
        } else {
            Ggx {
                ax: alpha,
                ay: alpha,
                a2: alpha * alpha,
                iso: true,
            }
        }
    }

    /// `D(h)` for a unit half vector in the local frame.
    #[inline]
    fn d(&self, h: Vec3) -> f32 {
        if self.iso {
            ggx_d(h, self.a2)
        } else {
            let x = h.x / self.ax;
            let y = h.y / self.ay;
            let t = x * x + y * y + h.z * h.z;
            if t <= 0.0 {
                return 0.0;
            }
            1.0 / (fmath::PI * self.ax * self.ay * t * t)
        }
    }

    /// Smith `Λ(w)`.
    #[inline]
    fn lambda(&self, w: Vec3) -> f32 {
        if self.iso {
            return ggx_lambda(w, self.a2);
        }
        let cos2 = w.z * w.z;
        if cos2 <= 0.0 {
            return f32::INFINITY;
        }
        let x = self.ax * w.x;
        let y = self.ay * w.y;
        ((1.0 + (x * x + y * y) / cos2).sqrt() - 1.0) * 0.5
    }

    /// `G1(wo) D(h) / (4 μo)`: the density of [`sample_vndf`] followed by mirror reflection.
    #[inline]
    fn reflection_pdf(&self, wo: Vec3, h: Vec3) -> f32 {
        let g1 = 1.0 / (1.0 + self.lambda(wo));
        g1 * self.d(h) / (4.0 * wo.z)
    }

    /// `D G2 / (4 μo μi)`: the microfacet reflection term without Fresnel.
    #[inline]
    fn microfacet(&self, wo: Vec3, wi: Vec3, h: Vec3) -> f32 {
        let g2 = 1.0 / (1.0 + self.lambda(wo) + self.lambda(wi));
        self.d(h) * g2 / (4.0 * wo.z * wi.z)
    }
}

/// Largest channel.
#[inline]
fn peak_of(c: Rgb) -> f32 {
    c.r.max(c.g).max(c.b)
}

/// Schlick's approximation between `f0` (normal incidence) and `f90` (grazing).
#[inline]
fn schlick(f0: f32, f90: f32, cos: f32) -> f32 {
    let m = (1.0 - cos).clamp(0.0, 1.0);
    let m2 = m * m;
    f0 + (f90 - f0) * (m2 * m2 * m)
}

/// The exact Fresnel reflectance of unpolarised light arriving at `cos_i` (≥ 0) on an interface
/// where the index rises by `eta` (the index of the far side over the near one): 1 under total
/// internal reflection. At normal incidence it is `((eta - 1) / (eta + 1))²`.
pub fn fresnel_dielectric(cos_i: f32, eta: f32) -> f32 {
    let cos_i = cos_i.clamp(0.0, 1.0);
    let sin2_t = (1.0 - cos_i * cos_i) / (eta * eta);
    if sin2_t >= 1.0 {
        return 1.0;
    }
    let cos_t = (1.0 - sin2_t).sqrt();
    let rs = (cos_i - eta * cos_t) / (cos_i + eta * cos_t);
    let rp = (eta * cos_i - cos_t) / (eta * cos_i + cos_t);
    0.5 * (rs * rs + rp * rp)
}

/// Reflectance `2R / (1 + R)` of a thin sheet of index `eta` (both faces, every bounce between).
#[inline]
fn thin_reflectance(cos: f32, eta: f32) -> f32 {
    let r = fresnel_dielectric(cos, eta);
    2.0 * r / (1.0 + r)
}

/// `wo` refracted through the microfacet `h` (`wo·h > 0`) into a medium `eta` times denser;
/// `None` under total internal reflection.
#[inline]
pub(crate) fn refract(wo: Vec3, h: Vec3, eta: f32) -> Option<Vec3> {
    let cos_i = wo.dot(h);
    let sin2_t = (1.0 - cos_i * cos_i) / (eta * eta);
    if sin2_t >= 1.0 {
        return None;
    }
    let cos_t = (1.0 - sin2_t).sqrt();
    Some((h * (cos_i / eta - cos_t) - wo / eta).normalize())
}

/// GGX normal distribution `D(h)` for a unit half vector in the local frame. Written with
/// `sin²` and `cos²` separately so that narrow lobes do not cancel catastrophically.
#[inline]
fn ggx_d(h: Vec3, a2: f32) -> f32 {
    let t = a2 * h.z * h.z + (h.x * h.x + h.y * h.y);
    if t <= 0.0 {
        return 0.0;
    }
    a2 / (fmath::PI * t * t)
}

/// Smith `Λ(w)` of GGX.
#[inline]
fn ggx_lambda(w: Vec3, a2: f32) -> f32 {
    let cos2 = w.z * w.z;
    if cos2 <= 0.0 {
        return f32::INFINITY;
    }
    let tan2 = (w.x * w.x + w.y * w.y) / cos2;
    ((1.0 + a2 * tan2).sqrt() - 1.0) * 0.5
}

/// A half vector distributed as the GGX visible normals seen from `wo` (Heitz 2018), for the
/// widths `ax`, `ay` along the frame's axes.
fn sample_vndf(wo: Vec3, ax: f32, ay: f32, u: (f32, f32)) -> Vec3 {
    let vh = Vec3::new(ax * wo.x, ay * wo.y, wo.z).normalize();
    let lensq = vh.x * vh.x + vh.y * vh.y;
    let t1 = if lensq > 0.0 {
        Vec3::new(-vh.y, vh.x, 0.0) / lensq.sqrt()
    } else {
        Vec3::new(1.0, 0.0, 0.0)
    };
    let t2 = vh.cross(t1);
    let r = u.0.sqrt();
    let (sp, cp) = fmath::sin_cos(fmath::TAU * u.1);
    let p1 = r * cp;
    let s = 0.5 * (1.0 + vh.z);
    let p2 = (1.0 - s) * (1.0 - p1 * p1).max(0.0).sqrt() + s * (r * sp);
    let nh = t1 * p1 + t2 * p2 + vh * (1.0 - p1 * p1 - p2 * p2).max(0.0).sqrt();
    Vec3::new(ax * nh.x, ay * nh.y, nh.z.max(1.0e-7)).normalize()
}

/// Lobe selection probabilities `(coat, specular, diffuse, clear)` towards `wo`, and the
/// multiple-scattering lobes', sampled by the cosine with the diffuse one.
struct LobeWeights {
    coat: f32,
    specular: f32,
    diffuse: f32,
    clear: f32,
    ms: f32,
}

/// The multiple-scattering compensation of one surface (E9a, [`energy`]); every part is `None`
/// when its lobe is smooth (or absent), so a smooth surface computes exactly what it did before.
#[derive(Clone, Copy, Debug, PartialEq)]
struct MultiScatter {
    /// The specular lobe's extra lobe and its colour: `F_ms` of the metal and of the opaque
    /// dielectric, by their weights.
    spec: Option<(energy::Lobe, Rgb)>,
    /// The coat's extra lobe and `coat · F_ms`.
    coat: Option<(energy::Lobe, f32)>,
    /// The clear part's GGX width when it is divided by its own albedo (Turquin).
    clear: Option<f32>,
}

impl MultiScatter {
    const NONE: MultiScatter = MultiScatter {
        spec: None,
        coat: None,
        clear: None,
    };
}

/// M7: the thin film of a surface and what it lies over ([`film`]).
#[derive(Clone, Copy, Debug, PartialEq)]
struct FilmSurface {
    film: film::Film,
    /// Index of the dielectric under it, for the specular lobe of an opaque surface (seen from air).
    ior: f32,
    /// `(n, k)` of the metal part under it (red, green, blue).
    metal: [(f32, f32); 3],
}

impl FilmSurface {
    /// The reflectance at `cos` of the dielectric specular lobe.
    #[inline]
    fn dielectric(&self, cos: f32) -> Rgb {
        self.film.over_dielectric(cos, 1.0, self.ior)
    }

    /// The reflectance at `cos` of the metal.
    #[inline]
    fn metal(&self, cos: f32) -> Rgb {
        self.film.over_metal(cos, self.metal)
    }

    /// The reflectance at `cos` of the clear part's interface (`R'` of the sheet when `thin`),
    /// for the relative index `eta` across it: the indices on its two sides are the air's 1 and
    /// `eta` (entering a solid, or a thin wall), or `1 / eta` and 1 (leaving it). A nested solid
    /// (S7), whose `eta` is the ratio of two glasses, has the film between the ratio and 1.
    #[inline]
    fn clear(&self, cos: f32, eta: f32, thin: bool) -> Rgb {
        let r = self
            .film
            .over_dielectric(cos, (1.0 / eta).max(1.0), eta.max(1.0));
        if thin {
            r.map(|v| 2.0 * v / (1.0 + v))
        } else {
            r
        }
    }

    /// The largest channel of the dielectric reflectance at a few angles: the specular layer the
    /// diffuse lobe sits under keeps its energy bounded by it (see [`energy::Layer`]).
    fn peak(&self) -> f32 {
        [1.0, 0.8, 0.6]
            .into_iter()
            .map(|c| peak_of(self.dielectric(c)))
            .fold(0.0, f32::max)
    }
}

/// The principled BSDF of one surface point, in its local frame.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Bsdf {
    /// M7: the thin film, when the material has one.
    film: Option<FilmSurface>,
    /// Lambert albedo before Fresnel weighting: `base * (1 - metallic) * (1 - transmission)`.
    diffuse: Rgb,
    /// Metal reflectance at normal incidence (the base colour).
    metal_f0: Rgb,
    /// Metal reflectance at grazing incidence.
    metal_f90: Rgb,
    /// M4: the metal's complex index, when the material has an edge tint: its Fresnel is then
    /// Gulbrandsen's conductor curve instead of Schlick between `metal_f0` and `metal_f90`.
    conductor: Option<conductor::Conductor>,
    /// Weight of the metal Fresnel in the specular lobe.
    metallic: f32,
    /// Weight of the opaque dielectric's Fresnel in the specular lobe:
    /// `(1 - metallic)(1 - transmission)`.
    dielectric: f32,
    /// Opaque dielectric reflectance at normal and grazing incidence.
    f0: f32,
    f90: f32,
    /// The specular (and clear) lobe's distribution.
    spec: Ggx,
    /// Clear coat strength and distribution.
    coat: f32,
    coat_ggx: Ggx,
    /// Weight of the clear part: `(1 - metallic) transmission`.
    clear: f32,
    /// Relative index across the surface, the side of `wi` over the side of `wo`.
    eta: f32,
    /// Colour of one crossing of the clear part.
    tint: Rgb,
    /// The clear part is a thin wall (or index-matched): straight transmission.
    thin: bool,
    /// Multiple-scattering compensation (E9a).
    ms: MultiScatter,
    /// Above zero, the surface is the exit of a scattering medium (E9b): a Lambertian
    /// transmission lobe of this albedo and nothing else ([`Bsdf::medium_exit`]).
    exit: f32,
    /// The opaque dielectric's specular layer, as the diffuse lobe under it sees it (E9a2).
    base_layer: energy::Layer,
    /// The clear coat, as the layers under it see it (E9a2).
    coat_layer: energy::Layer,
    /// The diffuse lobe's normalisation under both layers ([`energy::joint_norm`]).
    diffuse_norm: f32,
    /// The forward lobe of an ambient particle (S4b, [`forward`]); none for any other surface.
    forward: forward::Forward,
    /// M5a: the sheen of woven fibres, colour times strength (black: none), see [`Bsdf::sheen_f`].
    sheen: Rgb,
}

impl Bsdf {
    /// The BSDF of a principled material seen from outside (kinds 0 and 1). Parameters are
    /// clamped to their valid ranges: an albedo above one would create energy.
    pub fn principled(m: &Material) -> Bsdf {
        Bsdf::surface(m, true)
    }

    /// The BSDF of a principled material, with `wo` on the outside of the surface (`entering`)
    /// or inside it: only the clear part of a solid tells the difference (its relative index
    /// and coat).
    pub fn surface(m: &Material, entering: bool) -> Bsdf {
        Bsdf::surface_at(m, entering, m.ior)
    }

    /// S7: [`Bsdf::surface_at`] at a true interface of nested dielectrics
    /// ([`crate::integrator::nested`]): the clear part refracts at the ratio of the material's
    /// `ior` to `other`, the index of the medium on the far side (leaving) or the near side
    /// (entering), instead of against the air. Everything else is the material's own.
    pub fn surface_nested(m: &Material, entering: bool, ior: f32, other: f32) -> Bsdf {
        // O7: a thin film is a coating of an air-glass surface, designed for the air on one side. Between two
        // glasses (a cemented doublet) there is none: the interface is plain, at the ratio of their indices.
        let bare;
        let m = if m.flags & MATERIAL_FLAG_FILM != 0 && (other - 1.0).abs() > 1.0e-4 {
            bare = Material {
                flags: m.flags & !MATERIAL_FLAG_FILM,
                ..m.clone()
            };
            &bare
        } else {
            m
        };
        let mut b = Bsdf::surface_at(m, entering, ior);
        if !b.thin {
            b.eta = crate::integrator::nested::relative_index(ior.max(1.0), other, entering);
        }
        b
    }

    /// [`Bsdf::surface`] with the index of refraction `ior` instead of the material's (the index
    /// of a dispersive glass at one wavelength, E9c).
    pub fn surface_at(m: &Material, entering: bool, ior: f32) -> Bsdf {
        let base = m.base_color.map(|v| v.clamp(0.0, 1.0));
        let metallic = if m.kind == MATERIAL_GLASS {
            0.0
        } else {
            m.metallic.clamp(0.0, 1.0)
        };
        let transmission = m.transmission.clamp(0.0, 1.0);
        let ior = ior.max(1.0);
        let f0 = ((ior - 1.0) / (ior + 1.0)) * ((ior - 1.0) / (ior + 1.0));
        let roughness = m.roughness.clamp(0.0, 1.0);
        let coat_roughness = m.coat_roughness.clamp(0.0, 1.0);
        let anisotropy = m.anisotropy.clamp(0.0, 1.0);
        let clear = (1.0 - metallic) * transmission;
        // An index-matched solid does not refract either: it is a thin wall.
        let thin = m.flags & MATERIAL_FLAG_THIN != 0 || ior < 1.0001;
        let eta = if thin || entering { ior } else { 1.0 / ior };
        let tint = if thin {
            base
        } else if m.absorption_mm > 0.0 {
            Rgb::WHITE
        } else {
            base.map(|v| v.sqrt())
        };
        let coat = if clear > 0.0 && !thin && !entering {
            0.0
        } else {
            m.coat.clamp(0.0, 1.0)
        };
        // M5a: the sheen of woven fibres sits over the rest, which keeps what it leaves.
        let sheen = if m.sheen > 0.0 && m.kind != MATERIAL_GLASS {
            base.map(|v| 0.3 + 0.7 * v) * m.sheen.clamp(0.0, 1.0)
        } else {
            Rgb::BLACK
        };
        let under = 1.0 - peak_of(sheen) * SHEEN_ALBEDO_MAX;
        let conductor = (m.flags & MATERIAL_FLAG_EDGE_TINT != 0 && metallic > 0.0).then(|| {
            conductor::Conductor::from_artist(base, m.edge_tint.map(|v| v.clamp(0.0, 1.0)))
        });
        // M7: the film, over the dielectric and, with a metal part, over the metal (its edge tint,
        // or the brightest edge when it has none).
        let film = (m.flags & MATERIAL_FLAG_FILM != 0)
            .then(|| film::Film::from_numbers(m.film))
            .flatten()
            .map(|film| {
                let c = conductor
                    .unwrap_or_else(|| conductor::Conductor::from_artist(base, Rgb::WHITE));
                FilmSurface {
                    film,
                    ior,
                    metal: [(c.n.r, c.k.r), (c.n.g, c.k.g), (c.n.b, c.k.b)],
                }
            });
        // The energy tables of the layer under which the diffuse lobe sits know the film only by
        // its largest reflectance: Schlick between that and `min(1, 50 ·)`.
        let (f0, f90) = match &film {
            Some(f) if (1.0 - metallic) * (1.0 - transmission) > 0.0 => {
                let peak = f.peak().clamp(0.0, 1.0);
                (peak, (50.0 * peak).min(1.0))
            }
            _ => (f0, (50.0 * f0).min(1.0)),
        };
        let mut bsdf = Bsdf {
            film,
            diffuse: base * ((1.0 - metallic) * (1.0 - transmission) * under),
            metal_f0: base,
            metal_f90: base.map(|v| (50.0 * v).min(1.0)),
            conductor,
            metallic,
            dielectric: (1.0 - metallic) * (1.0 - transmission) * under,
            f0,
            f90,
            spec: Ggx::new((roughness * roughness).max(MIN_ALPHA), anisotropy),
            coat,
            coat_ggx: Ggx::new((coat_roughness * coat_roughness).max(MIN_ALPHA), 0.0),
            clear,
            eta,
            tint,
            thin,
            ms: MultiScatter::NONE,
            exit: 0.0,
            base_layer: energy::Layer::CLEAR,
            coat_layer: energy::Layer::CLEAR,
            diffuse_norm: 1.0,
            forward: forward::Forward::NONE,
            sheen,
        };
        bsdf.ms = bsdf.multiple_scattering();
        bsdf.layers();
        bsdf
    }

    /// The specular layer over the diffuse lobe and the coat over everything, with their
    /// albedos from the energy tables (E9a2, [`energy::Layer`]).
    fn layers(&mut self) {
        let alpha = if self.spec.iso {
            self.spec.ax
        } else {
            (self.spec.ax * self.spec.ay).sqrt()
        };
        if self.diffuse.r > 0.0 || self.diffuse.g > 0.0 || self.diffuse.b > 0.0 {
            let ms = self.ms.spec.map_or(0.0, |(lobe, _)| {
                energy::multiple_fresnel(energy::schlick_average(self.f0, self.f90), lobe.e_avg)
            });
            self.base_layer = energy::Layer::new(self.f0, self.f90, 1.0, alpha, ms);
        }
        if self.coat > 0.0 {
            let ms = self.ms.coat.map_or(0.0, |(lobe, _)| {
                energy::multiple_fresnel(energy::schlick_average(COAT_F0, 1.0), lobe.e_avg)
            });
            self.coat_layer = energy::Layer::new(COAT_F0, 1.0, self.coat, self.coat_ggx.ax, ms);
        }
        self.diffuse_norm = energy::joint_norm(&self.base_layer, &self.coat_layer);
    }

    /// The compensation of this surface's rough lobes (E9a).
    fn multiple_scattering(&self) -> MultiScatter {
        // Anisotropic lobes use the isotropic tables at the geometric mean of their widths.
        let alpha = if self.spec.iso {
            self.spec.ax
        } else {
            (self.spec.ax * self.spec.ay).sqrt()
        };
        let spec = energy::Lobe::new(alpha)
            .filter(|_| self.has_specular())
            .and_then(|lobe| {
                let ms = |f0: f32, f90: f32| {
                    energy::multiple_fresnel(energy::schlick_average(f0, f90), lobe.e_avg)
                };
                let dielectric = if self.dielectric > 0.0 {
                    self.dielectric * ms(self.f0, self.f90)
                } else {
                    0.0
                };
                let colour = if self.metallic > 0.0 {
                    let metal = match &self.conductor {
                        // M4: the conductor curve's own average, not Schlick's.
                        Some(c) => {
                            let avg = c.average();
                            Rgb::new(
                                energy::multiple_fresnel(avg.r, lobe.e_avg),
                                energy::multiple_fresnel(avg.g, lobe.e_avg),
                                energy::multiple_fresnel(avg.b, lobe.e_avg),
                            )
                        }
                        None => Rgb::new(
                            ms(self.metal_f0.r, self.metal_f90.r),
                            ms(self.metal_f0.g, self.metal_f90.g),
                            ms(self.metal_f0.b, self.metal_f90.b),
                        ),
                    };
                    metal * self.metallic + Rgb::splat(dielectric)
                } else {
                    Rgb::splat(dielectric)
                };
                (peak_of(colour) > 0.0).then_some((lobe, colour))
            });
        let coat = if self.coat > 0.0 {
            energy::Lobe::new(self.coat_ggx.ax).and_then(|lobe| {
                let c = self.coat
                    * energy::multiple_fresnel(energy::schlick_average(COAT_F0, 1.0), lobe.e_avg);
                (c > 0.0).then_some((lobe, c))
            })
        } else {
            None
        };
        let clear = (self.clear > 0.0 && !self.thin && alpha >= energy::MIN_COMPENSATED_ALPHA)
            .then_some(alpha);
        MultiScatter { spec, coat, clear }
    }

    /// Turquin's factor of the clear part towards `wo`: one over its single-scattering power
    /// albedo (1 when it is not compensated).
    #[inline]
    fn clear_compensation(&self, mu_o: f32) -> Option<f32> {
        self.ms.clear.map(|alpha| {
            let e = energy::clear_albedo(mu_o, alpha, self.eta);
            1.0 / e.max(0.05)
        })
    }

    /// A pure Lambertian BSDF of `albedo` (the visible floor).
    pub fn lambert(albedo: Rgb) -> Bsdf {
        Bsdf {
            film: None,
            diffuse: albedo.map(|v| v.clamp(0.0, 1.0)),
            metal_f0: Rgb::BLACK,
            metal_f90: Rgb::BLACK,
            conductor: None,
            metallic: 0.0,
            dielectric: 1.0,
            f0: 0.0,
            f90: 0.0,
            spec: Ggx::new(1.0, 0.0),
            coat: 0.0,
            coat_ggx: Ggx::new(1.0, 0.0),
            clear: 0.0,
            eta: 1.0,
            tint: Rgb::WHITE,
            thin: false,
            ms: MultiScatter::NONE,
            exit: 0.0,
            base_layer: energy::Layer::CLEAR,
            coat_layer: energy::Layer::CLEAR,
            diffuse_norm: 1.0,
            forward: forward::Forward::NONE,
            sheen: Rgb::BLACK,
        }
    }

    /// Where a random walk leaves a scattering medium (E9b, [`crate::integrator::medium`]): a
    /// Lambertian lobe that transmits through the surface (to `wi.z < 0`, the outside) with
    /// albedo `albedo` (`η²` of the solid: radiance inside is that much brighter), and reflects
    /// nothing. The walk has already chosen to leave with the probability `1 - F` of the
    /// boundary's Fresnel; the directions it arrives with are taken as isotropic.
    pub fn medium_exit(albedo: f32) -> Bsdf {
        Bsdf {
            exit: albedo.max(0.0),
            diffuse: Rgb::BLACK,
            clear: 1.0,
            ..Bsdf::lambert(Rgb::BLACK)
        }
    }

    /// True when the surface transmits (it has a clear part).
    pub fn is_transmissive(&self) -> bool {
        self.clear > 0.0
    }

    /// The relative index across the surface: the index on the side of `wi` over the one on the
    /// side of `wo` (`ior` entering a solid, `1 / ior` leaving it, `ior` for a thin wall). The
    /// refraction of [`Bsdf::sample`] carries the `1/η²` of radiance; light particles (the
    /// photons of [`crate::caustics`]) carry flux and take it back out.
    pub fn eta(&self) -> f32 {
        self.eta
    }

    /// True when the surface transmits straight through (a thin wall's clear part).
    pub fn is_thin(&self) -> bool {
        self.thin && self.clear > 0.0
    }

    /// K5: the share of the sampling of `wo` that the broad lobes take (the diffuse and
    /// multiple-scattering lobes, the sheen, and the specular and coat lobes wider than
    /// [`NARROW_ALPHA`]), in `[0, 1]`; 0 for a surface that transmits, a medium's exit and a
    /// particle's forward lobe, which path guiding leaves to the BSDF ([`crate::guiding`]).
    pub fn broad_share(&self, wo: Vec3) -> f32 {
        if wo.z <= 0.0 || self.exit > 0.0 || self.clear > 0.0 || self.forward.is_on() {
            return 0.0;
        }
        let w = self.lobe_weights(wo);
        let mut share = w.diffuse + w.ms;
        if !self.spec.narrow() {
            share += w.specular;
        }
        if !self.coat_ggx.narrow() {
            share += w.coat;
        }
        if share.is_finite() {
            share.clamp(0.0, 1.0)
        } else {
            0.0
        }
    }

    /// What a ray that crosses this surface straight keeps (thin walls: `1 - R'` of the clear
    /// part, tinted; opaque parts block). `cos` is the cosine with the normal. Shadow rays
    /// through thin walls use it.
    pub fn straight_transmittance(&self, cos: f32) -> Rgb {
        if !self.is_thin() {
            return Rgb::BLACK;
        }
        let cos = cos.abs().min(1.0);
        let through = if let Some(f) = &self.film {
            // M7: what the film does not reflect, per channel.
            let t = f.clear(cos, self.eta, true).map(|r| 1.0 - r);
            self.tint * t * (self.clear * (1.0 - self.coat_fresnel(cos)))
        } else {
            let t = 1.0 - thin_reflectance(cos, self.eta);
            self.tint * (self.clear * (1.0 - self.coat_fresnel(cos)) * t)
        };
        if self.forward.is_on() {
            // The surface's share of the mixture with the forward lobe (S4b).
            through * (1.0 - self.forward.share)
        } else {
            through
        }
    }

    /// True when the specular lobe can reflect anything.
    #[inline]
    fn has_specular(&self) -> bool {
        (self.f90 > 0.0 && self.dielectric > 0.0) || self.metallic > 0.0
    }

    /// Specular Fresnel at `cos` (opaque dielectric and metal blended by their weights).
    #[inline]
    fn specular_fresnel(&self, cos: f32) -> Rgb {
        if let Some(f) = &self.film {
            // M7: the film's reflectance over the dielectric and over the metal, by their weights.
            let d = f.dielectric(cos) * self.dielectric;
            return if self.metallic > 0.0 {
                d + f.metal(cos) * self.metallic
            } else {
                d
            };
        }
        let d = schlick(self.f0, self.f90, cos);
        if self.metallic <= 0.0 && self.clear <= 0.0 {
            // The weight is one but under a sheen (M5a), which leaves the layers below it less.
            return Rgb::splat(d * self.dielectric);
        }
        let metal = match &self.conductor {
            Some(c) => c.fresnel(cos),
            None => Rgb::new(
                schlick(self.metal_f0.r, self.metal_f90.r, cos),
                schlick(self.metal_f0.g, self.metal_f90.g, cos),
                schlick(self.metal_f0.b, self.metal_f90.b, cos),
            ),
        };
        Rgb::splat(d) * self.dielectric + metal * self.metallic
    }

    /// Clear coat Fresnel at `cos`, times the coat strength.
    #[inline]
    fn coat_fresnel(&self, cos: f32) -> f32 {
        if self.coat <= 0.0 {
            0.0
        } else {
            self.coat * schlick(COAT_F0, 1.0, cos)
        }
    }

    /// Fresnel reflectance of the clear part at the microfacet cosine `cos`.
    #[inline]
    fn clear_fresnel(&self, cos: f32) -> f32 {
        if let Some(f) = &self.film {
            // M7: the reflect-or-refract choice follows the film's luminance.
            return f
                .clear(cos, self.eta, self.thin)
                .luminance()
                .clamp(0.0, 1.0);
        }
        if self.thin {
            thin_reflectance(cos, self.eta)
        } else {
            fresnel_dielectric(cos, self.eta)
        }
    }

    /// Probability of choosing reflection inside the clear lobe, for `wo` at `cos` from the
    /// normal.
    #[inline]
    fn reflect_probability(&self, cos: f32) -> f32 {
        self.clear_fresnel(cos).min(MAX_REFLECT_PROBABILITY)
    }

    /// The probability with which the clear lobe reflects through the microfacet at `cos_h` from
    /// `wo` (at `mu_o` from the normal): the macroscopic choice of the smooth lobe, the
    /// microfacet's own Fresnel for the rough one ([`Bsdf::sample_rough_clear`]).
    #[inline]
    fn reflect_chance(&self, mu_o: f32, cos_h: f32) -> f32 {
        if self.ms.clear.is_some() {
            self.clear_fresnel(cos_h)
        } else {
            self.reflect_probability(mu_o)
        }
    }

    fn lobe_weights(&self, wo: Vec3) -> LobeWeights {
        let coat = self.coat_fresnel(wo.z);
        let below = 1.0 - coat;
        let specular = if self.has_specular() {
            below * self.specular_fresnel(wo.z).luminance().max(0.0)
        } else {
            0.0
        };
        let mut diffuse = below * self.diffuse.luminance() * self.base_layer.passes(wo.z);
        if self.sheen != Rgb::BLACK {
            diffuse += below * self.sheen.luminance() * SHEEN_CHOICE;
        }
        let clear = below * self.clear;
        let mut ms = 0.0;
        if let Some((lobe, colour)) = self.ms.spec {
            ms += below * colour.luminance().max(0.0) * lobe.lost(wo.z);
        }
        if let Some((lobe, c)) = self.ms.coat {
            ms += c * lobe.lost(wo.z);
        }
        let total = coat + specular + diffuse + clear + ms;
        if total > 0.0 {
            let inv = 1.0 / total;
            LobeWeights {
                coat: coat * inv,
                specular: specular * inv,
                diffuse: diffuse * inv,
                clear: clear * inv,
                ms: ms * inv,
            }
        } else {
            LobeWeights {
                coat: 0.0,
                specular: 0.0,
                diffuse: 0.0,
                clear: 0.0,
                ms: 0.0,
            }
        }
    }

    /// M5a: the sheen lobe of woven fibres, after Estevez and Kulla, "Production Friendly
    /// Microfacet Sheen BRDF" (SIGGRAPH 2017 course notes): the "Charlie" distribution of
    /// roughness one half, `D(h) = (2 + 1/r) sin(theta_h)^(1/r) / 2 pi = 2 sin^2(theta_h) / pi`,
    /// over Neubelt and Pettineo's visibility `1 / 4 (cos_o + cos_i - cos_o cos_i)` (2013). It
    /// peaks where the half vector lies in the surface, so it glows at grazing angles. Its gain
    /// is one half of the distribution's (`sin^2(theta_h) / pi`): at full strength the fibres add
    /// about 8 % of the light looking straight on and 40 % at the silhouette, no more.
    #[inline]
    fn sheen_f(&self, wo: Vec3, wi: Vec3) -> Rgb {
        let h = (wo + wi).normalize();
        let sin2 = (1.0 - h.z * h.z).max(0.0);
        let d = fmath::FRAC_1_PI * sin2;
        let v = 1.0 / (4.0 * (wo.z + wi.z - wo.z * wi.z));
        self.sheen * (d * v)
    }

    /// The surface's part of [`Bsdf::eval`] (everything but the forward lobe of S4b).
    fn eval_surface(&self, wo: Vec3, wi: Vec3, lobes: Lobes) -> Rgb {
        if wo.z <= 0.0 {
            return Rgb::BLACK;
        }
        if self.exit > 0.0 {
            return if wi.z < 0.0 {
                Rgb::splat(self.exit * fmath::FRAC_1_PI)
            } else {
                Rgb::BLACK
            };
        }
        if wi.z <= 0.0 {
            if wi.z < 0.0 && lobes == Lobes::All && self.clear > 0.0 && !self.thin {
                return self.eval_refraction(wo, wi);
            }
            return Rgb::BLACK;
        }
        // Under the coat, specular lobes keep what passes it down and back up; the diffuse lobe,
        // which spreads light over the hemisphere, is normalised under both layers (E9a2).
        let attenuation = self.coat_layer.passes(wo.z) * self.coat_layer.passes(wi.z);
        let diffuse = self.diffuse
            * (fmath::FRAC_1_PI
                * self.base_layer.passes(wo.z)
                * self.base_layer.passes(wi.z)
                * self.diffuse_norm);
        // M5a: the sheen is as broad as the diffuse lobe, and is sampled with it.
        let diffuse = if self.sheen != Rgb::BLACK {
            diffuse + self.sheen_f(wo, wi)
        } else {
            diffuse
        };
        if lobes == Lobes::Diffuse {
            return diffuse * attenuation;
        }
        let h = (wo + wi).normalize();
        let cos_h = wo.dot(h).max(0.0);
        let mut below = diffuse;
        if self.has_specular() {
            below += self.specular_fresnel(cos_h) * self.spec.microfacet(wo, wi, h);
        }
        if let Some((lobe, colour)) = self.ms.spec {
            below += colour * lobe.shape(wo.z, wi.z);
        }
        if self.clear > 0.0 {
            if let Some(f) = &self.film {
                // M7: the film tints the reflection of the clear part.
                let mut clear = f.clear(cos_h, self.eta, self.thin)
                    * (self.clear * self.spec.microfacet(wo, wi, h));
                if let Some(k) = self.clear_compensation(wo.z) {
                    clear = clear * k;
                }
                below += clear;
            } else {
                let mut clear =
                    self.clear * self.clear_fresnel(cos_h) * self.spec.microfacet(wo, wi, h);
                if let Some(k) = self.clear_compensation(wo.z) {
                    clear *= k;
                }
                below += Rgb::splat(clear);
            }
        }
        let mut f = below * attenuation;
        if self.coat > 0.0 {
            f += Rgb::splat(self.coat_fresnel(cos_h) * self.coat_ggx.microfacet(wo, wi, h));
        }
        if let Some((lobe, c)) = self.ms.coat {
            f += Rgb::splat(c * lobe.shape(wo.z, wi.z));
        }
        f
    }

    /// The half vector of a refraction, facing `wo`, and `(wo·h, wi·h)`; `None` when `wo` and
    /// `wi` are not on the two sides of it.
    #[inline]
    fn refraction_half(&self, wo: Vec3, wi: Vec3) -> Option<(Vec3, f32, f32)> {
        let mut h = (wo + wi * self.eta).normalize();
        if h.z < 0.0 {
            h = -h;
        }
        let (co, ci) = (wo.dot(h), wi.dot(h));
        (co > 0.0 && ci < 0.0 && h.length_squared() > 0.5).then_some((h, co, ci))
    }

    /// Walter et al.'s refraction term (radiance transport) of the clear part, coat and tint.
    fn eval_refraction(&self, wo: Vec3, wi: Vec3) -> Rgb {
        let Some((h, co, ci)) = self.refraction_half(wo, wi) else {
            return Rgb::BLACK;
        };
        let denom = co + self.eta * ci;
        let g2 = 1.0 / (1.0 + self.spec.lambda(wo) + self.spec.lambda(wi));
        if let Some(film) = &self.film {
            // M7: what the film does not reflect, per channel.
            let t = film.clear(co, self.eta, false).map(|r| 1.0 - r);
            let mut value = t * (self.spec.d(h) * g2 * (-ci) * co / (-wi.z * wo.z * denom * denom));
            if let Some(k) = self.clear_compensation(wo.z) {
                value = value * k;
            }
            let attenuation = self.coat_layer.passes(wo.z);
            return self.tint * value * (self.clear * attenuation);
        }
        let f = fresnel_dielectric(co, self.eta);
        let mut value =
            (1.0 - f) * self.spec.d(h) * g2 * (-ci) * co / (-wi.z * wo.z * denom * denom);
        if let Some(k) = self.clear_compensation(wo.z) {
            value *= k;
        }
        let attenuation = self.coat_layer.passes(wo.z);
        self.tint * (self.clear * attenuation * value)
    }

    /// The surface's part of [`Bsdf::pdf`]: the density with which [`Bsdf::sample_surface`]
    /// returns `wi`.
    fn pdf_surface(&self, wo: Vec3, wi: Vec3) -> f32 {
        if wo.z <= 0.0 {
            return 0.0;
        }
        if self.exit > 0.0 {
            return (-wi.z).max(0.0) * fmath::FRAC_1_PI;
        }
        if wi.z <= 0.0 {
            if wi.z < 0.0 && self.clear > 0.0 && !self.thin {
                return self.refraction_pdf(&self.lobe_weights(wo), wo, wi);
            }
            return 0.0;
        }
        self.pdf_with(&self.lobe_weights(wo), wo, wi)
    }

    /// [`Bsdf::pdf`] of a reflected `wi` with the lobe weights of `wo` already computed.
    fn pdf_with(&self, w: &LobeWeights, wo: Vec3, wi: Vec3) -> f32 {
        let mut pdf = (w.diffuse + w.ms) * wi.z * fmath::FRAC_1_PI;
        if w.specular > 0.0 || w.coat > 0.0 || w.clear > 0.0 {
            let h = (wo + wi).normalize();
            if wo.dot(h) > 0.0 {
                if w.specular > 0.0 {
                    pdf += w.specular * self.spec.reflection_pdf(wo, h);
                }
                if w.coat > 0.0 {
                    pdf += w.coat * self.coat_ggx.reflection_pdf(wo, h);
                }
                if w.clear > 0.0 {
                    pdf += w.clear
                        * self.reflect_chance(wo.z, wo.dot(h))
                        * self.spec.reflection_pdf(wo, h);
                }
            }
        }
        pdf
    }

    /// The density of a refracted `wi`: visible normals times the refraction Jacobian.
    fn refraction_pdf(&self, w: &LobeWeights, wo: Vec3, wi: Vec3) -> f32 {
        if w.clear.is_nan() || w.clear <= 0.0 {
            return 0.0;
        }
        let Some((h, co, ci)) = self.refraction_half(wo, wi) else {
            return 0.0;
        };
        let g1 = 1.0 / (1.0 + self.spec.lambda(wo));
        let visible = g1 * self.spec.d(h) * co / wo.z;
        let denom = co + self.eta * ci;
        let jacobian = self.eta * self.eta * (-ci) / (denom * denom);
        w.clear * (1.0 - self.reflect_chance(wo.z, co)) * visible * jacobian
    }

    /// The surface's part of [`Bsdf::sample`] (everything but the forward lobe of S4b).
    fn sample_surface(&self, wo: Vec3, u: (f32, f32)) -> Option<BsdfSample> {
        if wo.z <= 0.0 {
            return None;
        }
        if self.exit > 0.0 {
            let d = warp::cosine_hemisphere(u);
            let wi = Vec3::new(d.x, d.y, -d.z);
            let pdf = d.z * fmath::FRAC_1_PI;
            return (pdf > 0.0).then_some(BsdfSample {
                wi,
                weight: Rgb::splat(self.exit),
                pdf,
                straight: false,
                narrow: false,
            });
        }
        let w = self.lobe_weights(wo);
        let (u0, u1) = u;
        // E14: which lobe drew the direction says whether the event is specular.
        let mut narrow = false;
        let wi = if u0 < w.coat {
            narrow = self.coat_ggx.narrow();
            let h = sample_vndf(wo, self.coat_ggx.ax, self.coat_ggx.ay, (u0 / w.coat, u1));
            h * (2.0 * wo.dot(h)) - wo
        } else if u0 < w.coat + w.specular {
            narrow = self.spec.narrow();
            let h = sample_vndf(
                wo,
                self.spec.ax,
                self.spec.ay,
                ((u0 - w.coat) / w.specular, u1),
            );
            h * (2.0 * wo.dot(h)) - wo
        } else if w.diffuse + w.ms > 0.0
            && (w.clear <= 0.0 || u0 < w.coat + w.specular + (w.diffuse + w.ms))
        {
            // The diffuse and multiple-scattering lobes are both sampled by the cosine.
            let start = w.coat + w.specular;
            let u0 = ((u0 - start) / (w.diffuse + w.ms)).clamp(0.0, 0.999_999_94);
            warp::cosine_hemisphere((u0, u1))
        } else if w.clear > 0.0 {
            return self.sample_clear(&w, wo, u);
        } else {
            return None;
        };
        if wi.z <= 0.0 {
            return None;
        }
        let pdf = self.pdf_with(&w, wo, wi);
        if !(pdf > 0.0 && pdf.is_finite()) {
            return None;
        }
        let weight = self.eval_surface(wo, wi, Lobes::All) * (wi.z / pdf);
        Some(BsdfSample {
            wi,
            weight,
            pdf,
            straight: false,
            narrow,
        })
    }

    /// The clear lobe's part of [`Bsdf::sample`].
    fn sample_clear(&self, w: &LobeWeights, wo: Vec3, u: (f32, f32)) -> Option<BsdfSample> {
        let start = w.coat + w.specular + (w.diffuse + w.ms);
        let uc = ((u.0 - start) / w.clear).clamp(0.0, 0.999_999_94);
        if self.ms.clear.is_some() {
            return self.sample_rough_clear(w, wo, (uc, u.1));
        }
        let pr = self.reflect_probability(wo.z);
        if uc < pr {
            let h = sample_vndf(wo, self.spec.ax, self.spec.ay, (uc / pr, u.1));
            let wi = h * (2.0 * wo.dot(h)) - wo;
            if wi.z <= 0.0 {
                return None;
            }
            let pdf = self.pdf_with(w, wo, wi);
            if !(pdf > 0.0 && pdf.is_finite()) {
                return None;
            }
            let weight = self.eval_surface(wo, wi, Lobes::All) * (wi.z / pdf);
            return Some(BsdfSample {
                wi,
                weight,
                pdf,
                straight: false,
                narrow: self.spec.narrow(),
            });
        }
        if self.thin {
            // Straight through: chosen with probability w.clear (1 - pr).
            let chance = w.clear * (1.0 - pr);
            if chance.is_nan() || chance <= 0.0 {
                return None;
            }
            let weight = self.straight_transmittance(wo.z) / chance;
            return Some(BsdfSample {
                wi: -wo,
                weight,
                pdf: chance,
                straight: true,
                narrow: true,
            });
        }
        let ut = ((uc - pr) / (1.0 - pr)).clamp(0.0, 0.999_999_94);
        let h = sample_vndf(wo, self.spec.ax, self.spec.ay, (ut, u.1));
        let wi = refract(wo, h, self.eta)?;
        if wi.z >= 0.0 {
            return None;
        }
        let pdf = self.refraction_pdf(w, wo, wi);
        if !(pdf > 0.0 && pdf.is_finite()) {
            return None;
        }
        let weight = self.eval_refraction(wo, wi) * (-wi.z / pdf);
        Some(BsdfSample {
            wi,
            weight,
            pdf,
            straight: false,
            narrow: self.spec.narrow(),
        })
    }

    /// The rough (compensated) clear lobe: the microfacet first, from the visible normals, then
    /// reflection with the probability of its own Fresnel, refraction otherwise (Walter et al.
    /// 2007, §5.3). Choosing by the macroscopic Fresnel instead, as the smooth lobe does, leaves
    /// the microfacets that reflect totally inside a solid to the rarely chosen reflection and
    /// gives them weights of tens, which the compensation would multiply. The choice takes a
    /// number hashed from the sample (the lobe already used both dimensions).
    fn sample_rough_clear(&self, w: &LobeWeights, wo: Vec3, u: (f32, f32)) -> Option<BsdfSample> {
        let h = sample_vndf(wo, self.spec.ax, self.spec.ay, u);
        let fresnel = self.clear_fresnel(wo.dot(h));
        let key = (u64::from(u.0.to_bits()) << 32) | u64::from(u.1.to_bits());
        let choice =
            (crate::rng::mix64(key ^ 0x9e37_79b9_7f4a_7c15) >> 40) as f32 * (1.0 / 16_777_216.0);
        if choice < fresnel {
            let wi = h * (2.0 * wo.dot(h)) - wo;
            if wi.z <= 0.0 {
                return None;
            }
            let pdf = self.pdf_with(w, wo, wi);
            if !(pdf > 0.0 && pdf.is_finite()) {
                return None;
            }
            let weight = self.eval_surface(wo, wi, Lobes::All) * (wi.z / pdf);
            return Some(BsdfSample {
                wi,
                weight,
                pdf,
                straight: false,
                narrow: self.spec.narrow(),
            });
        }
        let wi = refract(wo, h, self.eta)?;
        if wi.z >= 0.0 {
            return None;
        }
        let pdf = self.refraction_pdf(w, wo, wi);
        if !(pdf > 0.0 && pdf.is_finite()) {
            return None;
        }
        let weight = self.eval_refraction(wo, wi) * (-wi.z / pdf);
        Some(BsdfSample {
            wi,
            weight,
            pdf,
            straight: false,
            narrow: self.spec.narrow(),
        })
    }
}

#[cfg(test)]
mod tests;
