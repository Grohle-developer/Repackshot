//! `rt-core`: the Repackshot render engine.
//!
//! A CPU path tracer written from scratch with zero external dependencies. This crate holds
//! everything that is independent of the host: vector maths and deterministic elementary
//! functions (`fmath`), the random number generator and the Owen-scrambled Sobol sampler,
//! colour handling and tone curves, the film, the PNG, TIFF and DNG writers, the RSB scene format, SIMD,
//! geometry (meshes, instances, BVHs, ray queries), the BSDF, lights (with the IES photometric
//! profiles of `ies`) and environment (the studio dome, the daylight sky, HDRI images), the image readers (`inflate`, `hdr`, `exr`, `bitmap`),
//! the camera optics beyond the thin lens (`optics`), the edge bevel (`bevel`) and the procedural
//! patterns (`pattern`) of the shading, the material programs of node materials (`program`), the
//! path tracer (`integrator`), the photon map of the
//! caustics (`caustics`), the tile renderer, its pixel filters and edge samples
//! (`pixel_filter`), the exact passes written next to the image for the AI post-processing
//! (`passes`) and the chief ray and focus of a pixel for focus with a click (`focus`).
//!
//! It deliberately avoids every OS API (`std::fs`, `std::net`, `std::time`, `std::thread`) so
//! that it compiles unchanged to `wasm32-unknown-unknown` and to any native target. Threading,
//! timing and file access live in the host crates (`rt-cli`, `rt-wasm`).
//!
//! Scene units are millimetres, angles in the RSB format are degrees, and the world is Z-up.

#![deny(unsafe_code)]
#![deny(missing_docs)]

pub mod adaptive;
pub mod bevel;
pub mod bitmap;
pub mod bsdf;
pub mod caustics;
pub mod color;
pub mod dng;
pub mod environment;
pub mod example;
pub mod exr;
pub mod fmath;
pub mod focus;
pub mod geometry;
pub mod gpu_effects;
pub mod guiding;
pub mod hdr;
pub mod ies;
pub mod image;
pub mod inflate;
pub mod integrator;
pub mod light;
pub mod math;
pub mod optics;
pub mod passes;
pub mod pattern;
pub mod pixel_filter;
pub mod png;
pub mod portal;
pub mod program;
pub mod render;
pub mod rng;
pub mod sampler;
pub mod scene;
pub mod shutter;
#[allow(unsafe_code)]
pub mod simd;
pub mod sky;
pub mod sky_table;
pub mod surroundings;
pub mod texture;
pub mod tiff;
pub mod warp;
pub mod weather;

/// Parses a decimal component of the crate version at compile time.
const fn version_part(text: &str) -> u32 {
    let bytes = text.as_bytes();
    let mut value = 0u32;
    let mut i = 0;
    while i < bytes.len() {
        value = value * 10 + (bytes[i] - b'0') as u32;
        i += 1;
    }
    value
}

/// [`FEATURES`] bit 0 (M2b): the engine reads the texture data of the RSB (`IMGS`, the `MATL`
/// texture block, the meshes' UV sets), so a host may send it.
pub const FEATURE_TEXTURES: u32 = 1;

/// [`FEATURES`] bit 1 (M3b): the engine runs the material programs of the RSB (`PROG`,
/// [`program`]), so a host may send a node material as its program instead of the mean of its
/// outputs. Programs read their images from `IMGS` and the meshes' UV sets: an engine with this
/// bit has [`FEATURE_TEXTURES`] too.
pub const FEATURE_PROGRAMS: u32 = 2;

/// [`FEATURES`] bit 2 (Q1): the engine cuts the model by the `SECT` section of the RSB (the section
/// view, [`geometry::SectionPlane`]); an engine without it draws the whole model.
pub const FEATURE_SECTION: u32 = 4;

/// [`FEATURES`] bit 3 (L5): the engine renders the IES lights of the RSB (`LGHT` kind 5 and the
/// `IESP` sections, [`ies`]); an engine without it refuses a file that has one, so the page writes
/// an IES light as the spot light that approximates it (the Fast preview's) for such an engine.
pub const FEATURE_IES: u32 = 8;

/// [`FEATURES`] bit 4 (K3): the engine reads the interior cameras of the RSB: the projection and
/// the exterior factor at the end of `CAMR` (the equirectangular panorama and the fisheye,
/// [`scene::Projection`]) and the instances hidden to the camera (`INST.flags` bit 2,
/// [`geometry::INSTANCE_NO_CAMERA`]). An engine without it renders the standard camera of `CAMR` and
/// shows every instance, so the page writes none of them for such an engine.
pub const FEATURE_CAMERAS: u32 = 16;
/// Bit 5 of [`FEATURES`] (M3c): the engine runs the pattern instructions of a material program
/// (`WOOD*` and `CLOTH*`, [`program::op`]): E6's wood and cloth as nodes of a graph. An engine
/// without it refuses a program with them (an unknown opcode makes the RSB invalid), so the page
/// writes such a material as the mean of its outputs for it, as for an engine without programs.
pub const FEATURE_PATTERN_NODES: u32 = 32;
/// Bit 6 of [`FEATURES`] (S3): the engine draws drops: the drop shape, the mixes of shapes and the
/// shape variation of the ambient effects (the S3 fields of `FXAM`, [`rt_sim::params`]) and the
/// front glass (`GLAS`, [`optics::glass`]). An engine without it reads a drop as a sphere, ignores
/// a mix (every particle is the effect's shape) and skips `GLAS`, so the page writes an effect of
/// drops or of a mix for it as the shape the most particles have, and no front glass.
pub const FEATURE_DROPS: u32 = 64;
/// Bit 7 of [`FEATURES`] (S3b): the engine reads a front glass whose drops and motes are listed one
/// by one (the tail of `GLAS`, [`optics::glass::GlassLayout`]: what the simulation of the scene's
/// rain and dust left on the pane). An engine without it stops reading `GLAS` at its 48 bytes and
/// draws the pane's coverage, which the page writes as 0: a clean pane, so the page writes no front
/// glass fed by the scene for it.
pub const FEATURE_GLASS_LAYOUT: u32 = 128;
/// Bit 8 of [`FEATURES`] (S3c): the engine draws the rain, dust and snow on the parts (`WETP`,
/// [`weather`]: what the simulation of the scene's effects left on each instance, the wet film, the
/// dust and the snow over its material and its drops as caps of water). An engine without it skips
/// the section and draws the parts dry and clean, so the page writes none for it.
pub const FEATURE_WET_PARTS: u32 = 256;
/// Bit 9 of [`FEATURES`] (S3d): the engine draws the drops in the air (`WETF`,
/// [`weather::FallingDrop`]: the drips and the drops splashes throw, as the simulation of the
/// scene's rain has them in the frame), and names a drop on a part or in the air as its part in
/// the part and material passes. An engine without it skips the section (the drops in the air are
/// not drawn), so the page writes none for it.
pub const FEATURE_WET_FLIGHT: u32 = 512;
/// Bit 10 of [`FEATURES`] (S3f): the engine draws the drops on the parts with their shapes (the
/// shape tail of `WETP`, [`weather::DropShape`]: a sliding drop elongated along its motion with a
/// thinner tail, a pinned one bulging downhill, two that merge with a neck between them, one that
/// hangs stretched along gravity and pinching off). An engine without it ignores the tail and draws
/// round caps, so the page writes none for it.
pub const FEATURE_WET_SHAPES: u32 = 1024;
/// Bit 11 of [`FEATURES`] (S3e): the engine draws the rain, dust and snow on the studio floor (`WETG`,
/// [`weather::FloorWeather`]: the wet film, the dust and the snow over the floor of `FLOR`, and on a
/// shadow catcher the dust and snow where they cover it and the film's reflection). An engine without
/// it skips the section and draws the floor dry, so the page writes none for it.
pub const FEATURE_WET_FLOOR: u32 = 2048;
/// Bit 12 of [`FEATURES`] (S3e): the engine reads the weather of an instance whose triangles'
/// resolutions take two bytes (`WTP2`: the set's fine samples). An engine without it skips the
/// section (the part would be dry), so the page writes such a part as a `WETP` of one-byte
/// resolutions for it, coarser.
pub const FEATURE_WET_FINE: u32 = 4096;
/// Bit 13 of [`FEATURES`] (S3e): the engine draws the dust's motes (the motes tail of `WETP` and
/// `WTP2`, [`weather::motes_on`]: grains over the dust's layer where it is thick). An engine without
/// it ignores the tail and draws the layer alone, so the page writes none for it.
pub const FEATURE_WET_MOTES: u32 = 8192;
/// Bit 14 of [`FEATURES`] (S7): the engine resolves nested dielectrics by priority (`NEST`,
/// [`integrator::nested`]): a liquid inside its glass meets the glass at the ratio of their
/// indices. An engine without it skips the section and traces every clear solid against the air,
/// so the page writes no priorities for it and says that the liquid's contact with its glass is
/// drawn as against air.
pub const FEATURE_NESTED_DIELECTRICS: u32 = 16384;
/// Bit 17 of [`FEATURES`] (K8): the engine renders the passes that come with the image's own paths,
/// the shadow and the reflection ([`passes::PASS_PATHS`]). An engine without it ignores their bits
/// of `RNDR.passes` (the planes would be missing), so the page does not ask it for them and says so.
pub const FEATURE_PATH_PASSES: u32 = 131072;
/// Bit 16 of [`FEATURES`] (K8): the engine reads the light groups (`LGRP`,
/// [`scene::LightGroups`]) and renders the light of each ([`passes::PASS_LIGHTS`]). An engine
/// without it skips the section and the bits, so the page does not ask it for a light mix.
pub const FEATURE_LIGHT_GROUPS: u32 = 65536;
/// Bit 15 of [`FEATURES`] (E7b): the engine runs the instructions of a material program that look
/// around the point ([`program::op::ROUND`], [`program::op::NEAR`]: the part's modelled fillets,
/// and what is next to the surface, other parts included). An engine without it rejects a program
/// with them, so the page writes `EDGE` and `CAVITY` in their place for it.
pub const FEATURE_SURROUNDINGS: u32 = 32768;
/// Bit 18 of [`FEATURES`] (M4): the engine reads the edge tints of the metals (`MEDG`) and gives
/// them Gulbrandsen's conductor Fresnel ([`bsdf::conductor`]). An engine without it skips the
/// section and draws the metal as Schlick between its colour and white.
pub const FEATURE_CONDUCTOR_FRESNEL: u32 = 262144;
/// Bit 19 of [`FEATURES`] (L8): the engine reads the weights and links of the lights (`LLNK`,
/// [`scene::LightLink`]): a diffuse and a specular weight, the parts a light lights and the parts
/// that cast its shadow. An engine without it skips the section and every light lights every part
/// by every lobe, so the page says that the weights and links are not drawn.
pub const FEATURE_LIGHT_LINKS: u32 = 524288;
/// Bit 20 of [`FEATURES`] (N5): the engine reads the frame's motion (`MOTN`, [`shutter`]): the
/// instances and the camera at the closing of the shutter, and blurs what moves during the
/// exposure. An engine without it skips the section and draws the frame sharp, at the opening
/// pose.
pub const FEATURE_MOTION_BLUR: u32 = 1048576;
/// Bit 21 of [`FEATURES`] (S1): the engine reads the scattered meshes (`SCAT`,
/// [`geometry::scatter`]): one mesh, many compact poses, expanded into instances of it. An engine
/// without it skips the section and draws none of the copies.
pub const FEATURE_SCATTER: u32 = 2097152;
/// Bit 22 of [`FEATURES`] (S5): the engine reads the ambient volumes (`VOLM`,
/// [`integrator::volume`]): haze, light shafts and ground fog. An engine without it skips the
/// section and renders clear air.
pub const FEATURE_VOLUMES: u32 = 4194304;
/// Bit 23 of [`FEATURES`] (S6): the engine reads the baked smoke and steam (`SMOK`,
/// [`integrator::smoke`]): a density grid as a heterogeneous medium. An engine without it skips the
/// section and renders clear air.
pub const FEATURE_SMOKE: u32 = 8388608;
/// Bit 24 of [`FEATURES`] (M5a): the engine draws the woven material (`PATN` kind 3,
/// [`pattern::woven`]): thread by thread, with the fibres' sheen. An engine without it draws no
/// pattern for that kind and renders the material's flat colour.
pub const FEATURE_WOVEN: u32 = 16777216;
/// Bit 25 of [`FEATURES`] (S8): the engine reads the strands (`STRN`, [`geometry::strands`]):
/// hair, fur, grass and fuzz as curves, shaded by a fibre's lobes ([`bsdf::fibre`]). An engine
/// without it skips the section and draws none of the strands.
pub const FEATURE_STRANDS: u32 = 33554432;
/// Bit 26 of [`FEATURES`] (M7): the engine reads the thin films of the materials (`MFLM`,
/// [`bsdf::film`]) and gives their specular lobe and the clear part of their glass the film's
/// tinted reflectance. An engine without it skips the section and draws the plain Fresnel, so the
/// page says that the coatings are drawn in the preview only.
pub const FEATURE_THIN_FILM: u32 = 67108864;
/// Bit 27 of [`FEATURES`] (L11): the engine reads the profile and the gobo of the lights (`LMOD`,
/// [`scene::LightShape`]): the feather, the hot centre, the barn doors and the egg-crate grid of a
/// panel, and a mask a panel or a spot projects. An engine without it skips the section and the
/// lights are the bare panels and cones, so the page says that the profiles and gobos are not
/// drawn.
pub const FEATURE_LIGHT_SHAPES: u32 = 134217728;
/// Bit 28 of [`FEATURES`] (W1): the engine reads the pins of the environment (`ENVP`,
/// [`environment::pins`]) and adds them, exactly and importance sampled, to the environment's
/// radiance. An engine without it skips the section and lights with the environment alone, so the
/// page says that the pins are drawn in the preview only.
pub const FEATURE_ENV_PINS: u32 = 268435456;
/// Bit 29 of [`FEATURES`] (E14): the engine reads `RNDR.glass_depth` (the specular budget of a path
/// and the clamp that counts only the bounces that followed a diffuse or glossy one, see
/// [`integrator`]). An engine without it ends every path at `max_depth` events of any kind, so the
/// page says that a lens stack's inside renders dark there.
pub const FEATURE_GLASS_DEPTH: u32 = 536870912;
/// Bit 30 of [`FEATURES`] (K4): the engine reads the portals of a room (`PORT`, [`portal`]) and
/// draws the environment's samples through them. An engine without it skips the section and
/// renders the same picture with the noise of the whole sphere's sampling. (Bit 30 of a job's
/// *pass* mask is another set: [`passes::PASS_GUIDE_GLASS`].)
pub const FEATURE_PORTALS: u32 = 1_073_741_824;
/// Bit 31 of [`FEATURES`] (K5): the engine reads `RNDR.guiding` and `RNDR.guide_memory_mb` and
/// renders with path guiding ([`guiding`]: an SD-tree trained before the image). An engine without
/// it ignores the two fields and renders the same picture with the noise of the BSDF's sampling.
/// With it [`FEATURES`] is 4294967295, every bit of a `u32`: a page reads it as unsigned.
pub const FEATURE_GUIDING: u32 = 2_147_483_648;

/// What this engine reads beyond the RSB every engine reads: a bit set of `FEATURE_*` values. The
/// hosts report it (`rt_features` of `rt.wasm`, `features` of the launcher's `/api/info`) and the
/// page writes only what the engine says it reads.
pub const FEATURES: u32 = FEATURE_TEXTURES
    | FEATURE_PROGRAMS
    | FEATURE_SECTION
    | FEATURE_IES
    | FEATURE_CAMERAS
    | FEATURE_PATTERN_NODES
    | FEATURE_DROPS
    | FEATURE_GLASS_LAYOUT
    | FEATURE_WET_PARTS
    | FEATURE_WET_FLIGHT
    | FEATURE_WET_SHAPES
    | FEATURE_WET_FLOOR
    | FEATURE_WET_FINE
    | FEATURE_WET_MOTES
    | FEATURE_NESTED_DIELECTRICS
    | FEATURE_SURROUNDINGS
    | FEATURE_PATH_PASSES
    | FEATURE_LIGHT_GROUPS
    | FEATURE_CONDUCTOR_FRESNEL
    | FEATURE_LIGHT_LINKS
    | FEATURE_MOTION_BLUR
    | FEATURE_SCATTER
    | FEATURE_VOLUMES
    | FEATURE_SMOKE
    | FEATURE_WOVEN
    | FEATURE_STRANDS
    | FEATURE_THIN_FILM
    | FEATURE_LIGHT_SHAPES
    | FEATURE_ENV_PINS
    | FEATURE_GLASS_DEPTH
    | FEATURE_PORTALS
    | FEATURE_GUIDING;

/// Engine version packed as `major << 16 | minor << 8 | patch`.
pub const VERSION: u32 = (version_part(env!("CARGO_PKG_VERSION_MAJOR")) << 16)
    | (version_part(env!("CARGO_PKG_VERSION_MINOR")) << 8)
    | version_part(env!("CARGO_PKG_VERSION_PATCH"));

#[cfg(test)]
mod tests {
    use super::VERSION;

    #[test]
    fn version_is_packed_from_cargo_metadata() {
        let expected = env!("CARGO_PKG_VERSION")
            .split('.')
            .map(|part| part.parse::<u32>().expect("numeric version part"))
            .fold(0, |acc, part| (acc << 8) | part);
        assert_eq!(VERSION, expected);
    }
}
