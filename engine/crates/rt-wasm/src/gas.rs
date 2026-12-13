//! Smoke and steam (`rt_sim::gas`, phase S6) for the page: a registry of gas worlds built from
//! `GAS1` blocks, stepped a frame at a time and read back as packed frames (`SMKF`). The safe
//! logic only; the C ABI shims are in [`crate::ffi`] (`gas_*`).

use rt_sim::gas::{GasParams, GasWorld};
use std::sync::{Mutex, MutexGuard, PoisonError};

struct Loaded {
    world: GasWorld,
    frames: u32,
    /// The last bytes asked for ([`frame`]), until they are copied.
    out: Vec<u8>,
}

static WORLDS: Mutex<Vec<Option<Loaded>>> = Mutex::new(Vec::new());

fn worlds() -> MutexGuard<'static, Vec<Option<Loaded>>> {
    WORLDS.lock().unwrap_or_else(PoisonError::into_inner)
}

/// Builds a gas world from `GAS1` bytes. Returns its handle, or 0 after recording the error. The
/// module is single-threaded: the world always runs one thread here, whatever the block says
/// (the bits are the same with any number).
pub fn new(bytes: &[u8]) -> u32 {
    let mut params = match GasParams::decode(bytes) {
        Ok(p) => p,
        Err(e) => {
            crate::set_error(&e.to_string());
            return 0;
        }
    };
    if cfg!(target_arch = "wasm32") {
        params.threads = 1;
    }
    crate::set_error("");
    let loaded = Loaded {
        world: GasWorld::new(&params),
        frames: 0,
        out: Vec::new(),
    };
    let mut reg = worlds();
    let slot = match reg.iter().position(Option::is_none) {
        Some(free) => free,
        None => {
            reg.push(None);
            reg.len() - 1
        }
    };
    reg[slot] = Some(loaded);
    slot as u32 + 1
}

fn with<R>(handle: u32, f: impl FnOnce(&mut Loaded) -> R) -> Option<R> {
    let mut reg = worlds();
    handle
        .checked_sub(1)
        .and_then(|i| reg.get_mut(i as usize))
        .and_then(Option::as_mut)
        .map(f)
}

/// Forgets a world. True when there was one.
pub fn free(handle: u32) -> bool {
    let mut reg = worlds();
    match handle.checked_sub(1).and_then(|i| reg.get_mut(i as usize)) {
        Some(slot) if slot.is_some() => {
            *slot = None;
            true
        }
        _ => false,
    }
}

/// Simulates `n` frames (at most 600 per call). False for a bad handle.
pub fn step(handle: u32, n: u32) -> bool {
    with(handle, |l| {
        for _ in 0..n.min(600) {
            l.world.advance_frame();
            l.frames += 1;
        }
    })
    .is_some()
}

/// Frames simulated so far.
pub fn frames(handle: u32) -> Option<u32> {
    with(handle, |l| l.frames)
}

/// The state's hash ([`GasWorld::hash`]).
pub fn hash(handle: u32) -> Option<u32> {
    with(handle, |l| l.world.hash())
}

/// Takes the packed frame of the world as it is now and keeps it for [`out_bytes`]; its length.
pub fn frame(handle: u32) -> Option<u32> {
    with(handle, |l| {
        l.out = l.world.frame();
        l.out.len() as u32
    })
}

/// What [`frame`] took last.
pub fn out_bytes(handle: u32) -> Option<Vec<u8>> {
    with(handle, |l| l.out.clone())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_world_is_stepped_and_read_back_like_the_crate_does() {
        let params = GasParams {
            res: 16,
            size_mm: 160.0,
            ..GasParams::default()
        };
        let h = new(&params.encode());
        assert_ne!(h, 0);
        assert!(step(h, 4));
        assert_eq!(frames(h), Some(4));
        let mut direct = GasWorld::new(&params);
        for _ in 0..4 {
            direct.advance_frame();
        }
        assert_eq!(hash(h), Some(direct.hash()));
        assert_eq!(frame(h), Some(direct.frame().len() as u32));
        assert_eq!(out_bytes(h), Some(direct.frame()));
        assert!(free(h));
        assert!(!free(h));
        assert!(!step(h, 1));
        assert_eq!(new(b"nope"), 0);
    }
}
