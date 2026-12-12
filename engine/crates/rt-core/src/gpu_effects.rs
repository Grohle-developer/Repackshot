//! What the graphics card needs of the effects in a scene, as the engine prepares it (phase G12).
//!
//! The engine does three things for a scene that the card's shader only traces afterwards: it
//! *evaluates* the particles of the ambient effects ([`rt_sim`]: where each one is, how large, its
//! tint), it *meshes* the rain on the parts, the drops in the air and the dust's grains
//! ([`crate::weather`]: the caps of water, the spheres, the octahedra), and it *decides* which
//! solids the section view caps ([`crate::geometry::Solid`]: welding and a volume). That is the
//! engine's own work, the same that the CPU's pictures are made of, so the card does not repeat
//! it: the page's `rt.wasm` reads the whole scene once and hands these numbers over, as
//! little-endian 32-bit words (`f32` as their bits), and the shader (`src/render/gpu/wgsl.ts`)
//! does the per-sample work: the cut, the cap, the particles' shapes, the layers of weather.
//!
//! ```text
//! header (8 words)   version, instances (of the file), weather meshes, particle sets,
//!                    section plane 0/1 (its cap flag in bit 1), where the owners of the weather's
//!                    meshes start (0: none; G14), 2 spare
//! caps               one word per file instance: 0 open, 1 outward solid, 2 inward solid (empty without a section)
//! per weather mesh   kind (0 the caps of water and the drops in the air, 1 the dust's grains),
//!                    the material (12 words: kind, base colour 3, metallic, roughness, ior,
//!                    transmission, coat, coat roughness, opacity, flags), vertices, normals present,
//!                    indices, then the positions (3 per vertex), the normals (3 per vertex, when
//!                    present) and the indices
//! per particle set   20 words of header (see [`SET_HEADER`]), then [`PARTICLE_WORDS`] per particle
//! owners             G14, with weather: see [`push_owners`]
//! ```

use crate::geometry::Mesh;
use crate::math::Vec3;
use crate::scene::{Material, Scene};
use rt_sim::{tint_factor, Shape};

/// The version of the block's layout.
pub const VERSION: u32 = 1;
/// Words of the block's header.
pub const HEADER: usize = 8;
/// Words of a particle set's header.
pub const SET_HEADER: usize = 20;
/// Words of a particle: centre (3), radius, axis (3), shape, tint (3), id.
pub const PARTICLE_WORDS: usize = 12;
/// Bit of `HEADER[4]` set when the scene has a section view; bit 1 when it caps.
pub const SECTION_BIT: u32 = 1;

fn push_f(out: &mut Vec<u32>, v: f32) {
    out.push(v.to_bits());
}

fn push_material(out: &mut Vec<u32>, m: &Material) {
    out.push(m.kind);
    for v in [
        m.base_color.r,
        m.base_color.g,
        m.base_color.b,
        m.metallic,
        m.roughness,
        m.ior,
        m.transmission,
        m.coat,
        m.coat_roughness,
        m.opacity,
    ] {
        push_f(out, v);
    }
    out.push(m.flags);
}

fn push_mesh(out: &mut Vec<u32>, kind: u32, material: &Material, mesh: &Mesh) {
    out.push(kind);
    push_material(out, material);
    out.push(mesh.vertex_count() as u32);
    out.push(u32::from(mesh.has_normals()));
    out.push(mesh.indices().len() as u32);
    for i in 0..mesh.vertex_count() {
        let p = mesh.position(i).unwrap_or(Vec3::ZERO);
        push_f(out, p.x);
        push_f(out, p.y);
        push_f(out, p.z);
    }
    if mesh.has_normals() {
        for i in 0..mesh.vertex_count() {
            let n = mesh.normal(i).unwrap_or(Vec3::ZERO);
            push_f(out, n.x);
            push_f(out, n.y);
            push_f(out, n.z);
        }
    }
    out.extend_from_slice(mesh.indices());
}

/// The block of `scene` for the graphics card: its section's caps, the meshes of its weather and the
/// evaluated particles of its effects. The scene is the one the CPU renders (the page's own file,
/// read by the engine), with its particles built for its camera and its image.
pub fn gpu_effects_block(scene: &Scene) -> Vec<u32> {
    let geometry = &scene.geometry;
    let file = scene.file_instances().len() as u32;
    let weather: Vec<(u32, u32)> = [(0u32, scene.caps()), (1u32, scene.motes())]
        .into_iter()
        .filter_map(|(kind, at)| at.map(|c| (kind, c.mesh)))
        .collect();
    let sets = geometry.particle_sets();
    let mut out: Vec<u32> = vec![
        VERSION,
        file,
        weather.len() as u32,
        sets.len() as u32,
        match geometry.section_plane() {
            Some(p) => SECTION_BIT | (u32::from(p.cap) << 1),
            None => 0,
        },
        0,
        0,
        0,
    ];
    let solids = geometry.capped_solids();
    out.extend((0..file as usize).map(|i| u32::from(solids.get(i).copied().unwrap_or(0))));
    let fallback = Material::default();
    for (kind, mesh) in weather {
        let caps = if kind == 0 {
            scene.caps()
        } else {
            scene.motes()
        };
        let material = caps
            .and_then(|c| scene.materials.get(c.material as usize))
            .unwrap_or(&fallback);
        if let Some(mesh) = geometry.meshes().get(mesh as usize) {
            push_mesh(&mut out, kind, material, mesh);
        }
    }
    for set in sets {
        let params = set.params();
        let material = scene
            .materials
            .get(params.material_id as usize)
            .unwrap_or(&fallback);
        let tinted = params.tint_var > 0.0 || params.palette_count > 0;
        let lobe = crate::bsdf::forward::Forward::new(
            params.forward,
            params.forward_g,
            material.base_color,
        );
        let forward_on = lobe.is_on() && !material.is_emissive() && material.transmission <= 0.0;
        let footprint = set.footprint();
        let particles = set.particles();
        let header_at = out.len();
        out.extend([
            params.material_id,
            params.flags,
            particles.len() as u32,
            u32::from(set.is_clear()),
            u32::from(set.widened()),
            u32::from(set.has_discs()),
            u32::from(tinted) | (u32::from(forward_on) << 1),
            set.drop_tip().to_bits(),
            set.camera_pad().to_bits(),
            lobe.share.to_bits(),
            lobe.g.to_bits(),
            u32::from(set.all_discs()),
            footprint.origin.x.to_bits(),
            footprint.origin.y.to_bits(),
            footprint.origin.z.to_bits(),
            footprint.per_distance.to_bits(),
            footprint.constant.to_bits(),
            lobe.albedo.r.to_bits(),
            lobe.albedo.g.to_bits(),
            lobe.albedo.b.to_bits(),
        ]);
        debug_assert_eq!(out.len() - header_at, SET_HEADER);
        for p in &particles {
            let tint = tint_factor(params, p.tint);
            for v in p.centre {
                push_f(&mut out, v);
            }
            push_f(&mut out, p.radius);
            for v in p.axis {
                push_f(&mut out, v);
            }
            out.push(match p.shape {
                Shape::Sphere => 0,
                Shape::Disc => 1,
                Shape::Capsule => 2,
                Shape::Drop => 3,
            });
            for v in tint {
                push_f(&mut out, v);
            }
            out.push(p.id);
        }
    }
    push_owners(&mut out, scene);
    out
}

/// The owners of the weather's meshes, for the part and material passes (phase G14): after the
/// sets, when the scene has weather, with its offset in word 5 of the header (0: none).
///
/// ```text
/// caps     present 0/1, caps, triangles of each cap, triangles of a drop in the air, owners (count, then
///          the instance each cap lies on, then each drop in the air left: `NO_INSTANCE` for none)
/// motes    present 0/1, triangles of a mote, owners (count, then the instance each lies on)
/// ```
///
/// The card maps a hit on those meshes to the instance the engine's [`Scene::pass_instance`] says.
fn push_owners(out: &mut Vec<u32>, scene: &Scene) {
    if scene.caps().is_none() && scene.motes().is_none() {
        return;
    }
    out[5] = out.len() as u32;
    match scene.caps() {
        Some(c) => {
            out.extend([
                1,
                c.caps,
                c.cap_triangles,
                crate::weather::SPHERE_TRIANGLES,
                scene.cap_owners.len() as u32,
            ]);
            out.extend(scene.cap_owners.iter().copied());
        }
        None => out.extend([0, 0, 0, 0, 0]),
    }
    match scene.motes() {
        Some(_) => {
            out.extend([
                1,
                crate::weather::MOTE_TRIANGLES,
                scene.mote_owners.len() as u32,
            ]);
            out.extend(scene.mote_owners.iter().copied());
        }
        None => out.extend([0, 0, 0]),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::geometry::edges::faceted_box;
    use crate::geometry::{Geometry, SectionPlane};

    #[test]
    fn the_block_of_a_cut_scene_says_which_solids_it_caps() {
        let plane = SectionPlane::new(Vec3::new(0.0, 0.0, 1.0), 0.0, true).unwrap();
        let mut scene = Scene {
            materials: vec![Material::default()],
            geometry: Geometry::from_meshes(vec![faceted_box(
                Vec3::splat(-50.0),
                Vec3::splat(50.0),
                true,
            )]),
            section: Some(plane),
            ..Scene::default()
        };
        scene.apply_section();
        let block = gpu_effects_block(&scene);
        assert_eq!(block[0], VERSION);
        assert_eq!(block[1], 1, "one instance of the file");
        assert_eq!((block[2], block[3]), (0, 0), "no weather, no particles");
        assert_eq!(block[4], SECTION_BIT | 2, "a section that caps");
        assert_eq!(block[HEADER], 1, "a closed solid wound outward");
        assert_eq!(block.len(), HEADER + 1);
        // Without a section nothing is capped and the header says so.
        scene.section = None;
        scene.apply_section();
        let plain = gpu_effects_block(&scene);
        assert_eq!(plain[4], 0);
        assert_eq!(plain.len(), HEADER + 1);
        assert_eq!(plain[HEADER], 0);
    }
}
