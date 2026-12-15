//! K4: the closed room with one window ([`k4_window_room`]) with its portal, pinned on every SIMD
//! path (and, by `tools/wasm-parity.mjs`, in the real module); the same room without its portal
//! writes no `PORT` and runs nothing of the portals; the `PORT` section's reading.

use super::tests::scene_4spp_hash;
use super::*;
use crate::example::{k4_window_portal, k4_window_room};
use crate::scene::rsb::{RsbError, TAG_PORT};
use crate::scene::{Portal, Scene, MAX_PORTALS};

/// Pinned hash of [`k4_window_room`] with its portal at 4 samples per pixel.
pub(crate) const PINNED_K4_PORTAL_4SPP: u32 = 0x0e6c_57e3;

#[test]
fn the_k4_window_room_has_a_pinned_hash_on_every_platform() {
    // Through an RSB round trip (the PORT section); `tools/wasm-parity.mjs` checks the real
    // module against it (`rt --write-k4-example`). No hash pinned before K4 moved: no scene
    // before it has a portal.
    let scene = k4_window_room(true);
    assert_eq!(Scene::from_rsb(&scene.to_rsb()).as_ref(), Ok(&scene));
    let mut found = Vec::new();
    for isa in Isa::available() {
        let hash = scene_4spp_hash(&scene, isa);
        eprintln!("K4 window room at 4 spp on {}: {hash:#010x}", isa.name());
        found.push((isa.name(), hash));
    }
    for (isa, hash) in found {
        assert_eq!(hash, PINNED_K4_PORTAL_4SPP, "{isa}");
    }
    // Without the portal the file has no PORT and the picture is another (the same mean, other
    // noise).
    let plain = k4_window_room(false);
    assert!(!plain.to_rsb().windows(4).any(|w| w == TAG_PORT));
    assert_ne!(
        scene_4spp_hash(&plain, Isa::detect()),
        PINNED_K4_PORTAL_4SPP
    );
}

/// The bytes of a `PORT` section with `payload`.
fn port_section(payload: &[u8]) -> Vec<u8> {
    let mut out = TAG_PORT.to_vec();
    out.extend((payload.len() as u32).to_le_bytes());
    out.extend(payload);
    out
}

/// A `PORT` payload that says `count` and holds `portals`.
fn portal_bytes(count: u32, portals: &[Portal]) -> Vec<u8> {
    let mut out = count.to_le_bytes().to_vec();
    for p in portals {
        for v in [p.corner, p.u, p.v] {
            for c in [v.x, v.y, v.z] {
                out.extend(c.to_le_bytes());
            }
        }
    }
    out
}

#[test]
fn port_is_read_once_and_checked() {
    let plain = k4_window_room(false).to_rsb();
    let p = k4_window_portal();
    // A file of before with a PORT added reads the portal (the page's layout).
    let mut file = plain.clone();
    file.extend(port_section(&portal_bytes(1, &[p])));
    let scene = Scene::from_rsb(&file).expect("a portal");
    assert_eq!(scene.portals, vec![p]);
    assert_eq!(scene, k4_window_room(true));
    // An empty one is no portal; a degenerate one is kept, and never sampled.
    let mut empty = plain.clone();
    empty.extend(port_section(&portal_bytes(0, &[])));
    assert!(Scene::from_rsb(&empty).expect("empty").portals.is_empty());
    let flat = Portal { v: p.u, ..p };
    let mut degenerate = plain.clone();
    degenerate.extend(port_section(&portal_bytes(1, &[flat])));
    let scene = Scene::from_rsb(&degenerate).expect("degenerate");
    assert_eq!(scene.portals, vec![flat]);
    assert!(Prepared::new(&scene).lights().portals().is_none());
    // Twice, short, too many, or not finite: invalid.
    let mut twice = file.clone();
    twice.extend(port_section(&portal_bytes(1, &[p])));
    assert_eq!(
        Scene::from_rsb(&twice),
        Err(RsbError::DuplicateSection { tag: TAG_PORT })
    );
    let mut short = plain.clone();
    short.extend(port_section(&portal_bytes(2, &[p])));
    assert_eq!(
        Scene::from_rsb(&short),
        Err(RsbError::SectionTooShort { tag: TAG_PORT })
    );
    let mut many = plain.clone();
    many.extend(port_section(&portal_bytes(MAX_PORTALS as u32 + 1, &[])));
    assert!(matches!(
        Scene::from_rsb(&many),
        Err(RsbError::Invalid { tag: TAG_PORT, .. })
    ));
    let nan = Portal {
        corner: crate::math::Vec3::new(f32::NAN, 0.0, 0.0),
        ..p
    };
    let mut bad = plain;
    bad.extend(port_section(&portal_bytes(1, &[nan])));
    assert!(matches!(
        Scene::from_rsb(&bad),
        Err(RsbError::Invalid { tag: TAG_PORT, .. })
    ));
}
