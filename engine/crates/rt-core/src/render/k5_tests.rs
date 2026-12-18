//! K5: the window room rendered with path guiding ([`k5_guided_room`]), its guide trained and its
//! image rendered on every SIMD path, pinned (and, by `tools/wasm-parity.mjs`, in the real module);
//! the RSB fields of guiding (`RNDR.guiding`, `RNDR.guide_memory_mb`) and a file without them.

use super::*;
use crate::example::{k4_window_room, k5_guided_room};
use crate::guiding::{Serial, GUIDING_ON};
use crate::image::Film;
use crate::scene::rsb::TAG_RNDR;
use crate::scene::Scene;

/// Pinned hash of [`k5_guided_room`] at 4 samples per pixel, guide and image on one SIMD path.
pub(crate) const PINNED_K5_GUIDED_4SPP: u32 = 0x67fe_5c3d;

/// The hash of `scene`'s first four samples, its guide trained and its image rendered on `isa`.
fn guided_4spp_hash(scene: &Scene, isa: Isa) -> u32 {
    let mut prepared = Prepared::untrained(scene);
    prepared.train(scene, isa, &Serial);
    let (w, h) = (scene.render.width, scene.render.height);
    let mut film = Film::new(w, h);
    for tile in tile_grid(w, h, 32) {
        for sample in 0..4 {
            render_tile_prepared(scene, &prepared, tile, sample, &mut film, isa);
        }
    }
    super::tests::fnv1a(&film.resolve())
}

#[test]
fn the_k5_guided_room_has_a_pinned_hash_on_every_platform() {
    // Through an RSB round trip (the fields of guiding); `tools/wasm-parity.mjs` checks the real
    // module against it (`rt --write-k5-example`). No hash pinned before K5 moved: no scene before
    // it asks for guiding, and without it the path tracer runs what it ran.
    let scene = k5_guided_room();
    assert_eq!(Scene::from_rsb(&scene.to_rsb()).as_ref(), Ok(&scene));
    let mut found = Vec::new();
    for isa in Isa::available() {
        let hash = guided_4spp_hash(&scene, isa);
        eprintln!("K5 guided room at 4 spp on {}: {hash:#010x}", isa.name());
        found.push((isa.name(), hash));
    }
    for (isa, hash) in found {
        assert_eq!(hash, PINNED_K5_GUIDED_4SPP, "{isa}");
    }
    // Unguided it is K4's room, pinned by K4, bit for bit.
    assert_eq!(
        super::tests::scene_4spp_hash(&k4_window_room(true), Isa::detect()),
        super::k4_tests::PINNED_K4_PORTAL_4SPP
    );
    assert_ne!(
        guided_4spp_hash(&scene, Isa::detect()),
        super::k4_tests::PINNED_K4_PORTAL_4SPP
    );
}

/// The payload of `file`'s `RNDR` section.
fn rndr(file: &[u8]) -> Vec<u8> {
    let mut at = 8;
    while at + 8 <= file.len() {
        let tag = [file[at], file[at + 1], file[at + 2], file[at + 3]];
        let len =
            u32::from_le_bytes([file[at + 4], file[at + 5], file[at + 6], file[at + 7]]) as usize;
        if tag == TAG_RNDR {
            return file[at + 8..at + 8 + len].to_vec();
        }
        at += 8 + len;
    }
    panic!("no RNDR");
}

#[test]
fn the_fields_of_guiding_are_written_only_when_set() {
    // Without guiding the section is K4's, byte for byte (64 bytes here); with it, 84: adaptive,
    // threshold and glass depth (written whatever they are) and the two fields.
    let plain = k4_window_room(true);
    assert_eq!(rndr(&plain.to_rsb()).len(), 64);
    let guided = k5_guided_room();
    let bytes = guided.to_rsb();
    let section = rndr(&bytes);
    assert_eq!(section.len(), 84);
    assert_eq!(section[76..80], GUIDING_ON.to_le_bytes());
    assert_eq!(section[80..84], 0u32.to_le_bytes());
    let mut budget = guided.clone();
    budget.render.guide_memory_mb = 3;
    let back = Scene::from_rsb(&budget.to_rsb()).expect("a guided scene");
    assert_eq!(back.render.guiding, GUIDING_ON);
    assert_eq!(back.render.guide_memory_mb, 3);
    assert_eq!(crate::guiding::memory_budget(&back), 3 << 20);
    // A budget alone writes the fields too, and is read without guiding.
    let mut only = plain.clone();
    only.render.guide_memory_mb = 2;
    let back = Scene::from_rsb(&only.to_rsb()).expect("a budget");
    assert_eq!((back.render.guiding, back.render.guide_memory_mb), (0, 2));
    // A file of before (no fields) reads none: no guiding.
    let back = Scene::from_rsb(&plain.to_rsb()).expect("K4's room");
    assert_eq!((back.render.guiding, back.render.guide_memory_mb), (0, 0));
    assert!(Prepared::new(&back).guide().is_none());
}
