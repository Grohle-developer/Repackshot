//! The C ABI exported to the host. Every function here is a thin shim over the safe code in the
//! crate root; the pointer handling is the only `unsafe` in the whole engine and every block says
//! why it is sound.
//!
//! All pointers are offsets into the wasm linear memory. Buffers are created with [`rt_alloc`]
//! and released with [`rt_free`] (same length). Nothing here requires pointer alignment.
#![allow(unsafe_code)]

use crate::{STATUS_NULL_POINTER, STATUS_OK};

/// Engine version, packed as `major << 16 | minor << 8 | patch`.
#[no_mangle]
pub extern "C" fn rt_version() -> u32 {
    rt_core::VERSION
}

/// What the engine reads beyond the RSB every engine reads (`rt_core::FEATURES`; bit 0, M2b: the
/// texture data; bit 1, M3b: the material programs; bit 2, Q1: the section view; bit 3, L5: the
/// IES lights; bit 4, K3: the interior cameras; bit 5, M3c: the pattern nodes of a program). The
/// page writes them only when this says so.
#[no_mangle]
pub extern "C" fn rt_features() -> u32 {
    rt_core::FEATURES
}

/// Allocates `len` zeroed bytes in linear memory and returns their address. Never returns null
/// (a zero length gives a dangling but non-null pointer). Release with [`rt_free`].
#[no_mangle]
pub extern "C" fn rt_alloc(len: u32) -> *mut u8 {
    let buffer: Box<[u8]> = vec![0u8; len as usize].into_boxed_slice();
    Box::into_raw(buffer).cast::<u8>()
}

/// Releases a buffer obtained from [`rt_alloc`]. Null is ignored.
///
/// # Safety
///
/// `ptr` must be null or a pointer returned by `rt_alloc(len)` with exactly this `len`, and it
/// must not have been freed already.
#[no_mangle]
pub unsafe extern "C" fn rt_free(ptr: *mut u8, len: u32) {
    if ptr.is_null() {
        return;
    }
    // SAFETY: by the contract above `ptr` and `len` describe the boxed slice that `rt_alloc`
    // leaked, so rebuilding the box returns ownership (and the allocation) to Rust.
    drop(unsafe { Box::from_raw(std::ptr::slice_from_raw_parts_mut(ptr, len as usize)) });
}

/// Parses `len` bytes of RSB data at `ptr` and returns a scene handle, or 0 on error (then see
/// [`rt_scene_error_len`]). The bytes are copied; the caller may free them straight away.
///
/// # Safety
///
/// `ptr` must be null or point to `len` readable bytes.
#[no_mangle]
pub unsafe extern "C" fn rt_scene_load(ptr: *const u8, len: u32) -> u32 {
    if ptr.is_null() {
        crate::set_error("rt_scene_load: null pointer");
        return 0;
    }
    // SAFETY: non-null, and the caller promises `len` readable bytes; the slice does not outlive
    // this call.
    let bytes = unsafe { std::slice::from_raw_parts(ptr, len as usize) };
    crate::scene_load(bytes)
}

/// Replaces the loaded scene `handle` with the `len` bytes of RSB data at `ptr`. A file without
/// `MESH` sections keeps the scene's meshes and BVHs, so a host sends only what changed besides
/// the geometry (camera, image size, instances, materials, lights...). Returns 0 on success, 1
/// for a bad handle, 3 for a null `ptr`, 4 when the bytes are not a valid scene (then see
/// [`rt_scene_error_len`]; the scene is unchanged). The bytes are copied.
///
/// # Safety
///
/// `ptr` must be null or point to `len` readable bytes.
#[no_mangle]
pub unsafe extern "C" fn rt_scene_update(handle: u32, ptr: *const u8, len: u32) -> u32 {
    if ptr.is_null() {
        crate::set_error("rt_scene_update: null pointer");
        return STATUS_NULL_POINTER;
    }
    // SAFETY: non-null, and the caller promises `len` readable bytes; the slice does not outlive
    // this call.
    let bytes = unsafe { std::slice::from_raw_parts(ptr, len as usize) };
    crate::scene_update(handle, bytes)
}

/// Length in bytes of the last load error message (0 if the last load succeeded).
#[no_mangle]
pub extern "C" fn rt_scene_error_len() -> u32 {
    crate::error_message().len() as u32
}

/// Copies the last load error message (UTF-8, no terminator) to `ptr`.
///
/// # Safety
///
/// `ptr` must be null or point to at least [`rt_scene_error_len`] writable bytes.
#[no_mangle]
pub unsafe extern "C" fn rt_scene_error_copy(ptr: *mut u8) {
    if ptr.is_null() {
        return;
    }
    let message = crate::error_message();
    // SAFETY: the caller promises room for `rt_scene_error_len()` bytes, which is
    // `message.len()` unless the error changed in between (single threaded host); the regions
    // cannot overlap because `message` is a fresh allocation.
    unsafe { std::ptr::copy_nonoverlapping(message.as_ptr(), ptr, message.len()) };
}

/// Forgets a scene. Returns 0, or 1 if `handle` is not a loaded scene.
#[no_mangle]
pub extern "C" fn rt_scene_free(handle: u32) -> u32 {
    crate::scene_free(handle)
}

/// Renders sample `sample_index` of the pixel rectangle `(x, y, w, h)` of the image and writes
/// `w * h * 3` linear RGB floats (row major, no padding) to `out_ptr`. Parts of the tile outside
/// the image are written as zero. Returns 0 on success, 1 for a bad handle, 2 for an empty or
/// oversized tile (more than 2048 x 2048 pixels), 3 for a null `out_ptr`.
///
/// # Safety
///
/// `out_ptr` must be null or point to at least `w * h * 3 * 4` writable bytes (alignment is not
/// required).
#[no_mangle]
pub unsafe extern "C" fn rt_render_tile(
    handle: u32,
    x: u32,
    y: u32,
    w: u32,
    h: u32,
    sample_index: u32,
    out_ptr: *mut f32,
) -> u32 {
    if out_ptr.is_null() {
        return STATUS_NULL_POINTER;
    }
    match crate::render_tile(handle, x, y, w, h, sample_index) {
        Ok(pixels) => {
            // SAFETY: the caller promises `w * h * 3 * 4` writable bytes and `pixels` holds
            // exactly `w * h * 3` floats; byte-wise copy avoids any alignment requirement, and
            // `pixels` is a fresh allocation so the regions do not overlap.
            unsafe {
                std::ptr::copy_nonoverlapping(
                    pixels.as_ptr().cast::<u8>(),
                    out_ptr.cast::<u8>(),
                    pixels.len() * std::mem::size_of::<f32>(),
                );
            }
            STATUS_OK
        }
        Err(status) => status,
    }
}

/// Like [`rt_render_tile`] with coverage: writes `w * h * 4` floats, RGBA, radiance premultiplied
/// by alpha (alpha is 0 where a transparent background shows). Same status codes.
///
/// # Safety
///
/// `out_ptr` must be null or point to at least `w * h * 4 * 4` writable bytes (alignment is not
/// required).
#[no_mangle]
pub unsafe extern "C" fn rt_render_tile_rgba(
    handle: u32,
    x: u32,
    y: u32,
    w: u32,
    h: u32,
    sample_index: u32,
    out_ptr: *mut f32,
) -> u32 {
    if out_ptr.is_null() {
        return STATUS_NULL_POINTER;
    }
    match crate::render_tile_rgba(handle, x, y, w, h, sample_index) {
        Ok(pixels) => {
            // SAFETY: the caller promises `w * h * 4 * 4` writable bytes and `pixels` holds
            // exactly `w * h * 4` floats; byte-wise copy needs no alignment, and `pixels` is a
            // fresh allocation so the regions do not overlap.
            unsafe {
                std::ptr::copy_nonoverlapping(
                    pixels.as_ptr().cast::<u8>(),
                    out_ptr.cast::<u8>(),
                    pixels.len() * std::mem::size_of::<f32>(),
                );
            }
            STATUS_OK
        }
        Err(status) => status,
    }
}

/// E10, adaptive sampling: like [`rt_render_tile_rgba`] for a block of a round (`crate::render_block_rgba`):
/// sample `sample_index` of the pixel rectangle `(x, y, w, h)` with the photon map of `iteration`.
/// Same status codes.
///
/// # Safety
///
/// `out_ptr` must be null or point to at least `w * h * 4 * 4` writable bytes (alignment is not
/// required).
#[no_mangle]
#[allow(clippy::too_many_arguments)]
pub unsafe extern "C" fn rt_render_block_rgba(
    handle: u32,
    x: u32,
    y: u32,
    w: u32,
    h: u32,
    sample_index: u32,
    iteration: u32,
    out_ptr: *mut f32,
) -> u32 {
    if out_ptr.is_null() {
        return STATUS_NULL_POINTER;
    }
    match crate::render_block_rgba(handle, x, y, w, h, sample_index, iteration) {
        Ok(pixels) => {
            // SAFETY: the caller promises `w * h * 4 * 4` writable bytes and `pixels` holds
            // exactly `w * h * 4` floats; byte-wise copy needs no alignment, and `pixels` is a
            // fresh allocation so the regions do not overlap.
            unsafe {
                std::ptr::copy_nonoverlapping(
                    pixels.as_ptr().cast::<u8>(),
                    out_ptr.cast::<u8>(),
                    pixels.len() * std::mem::size_of::<f32>(),
                );
            }
            STATUS_OK
        }
        Err(status) => status,
    }
}

/// K8: like [`rt_render_tile_rgba`], with the passes that come with the image's own paths of `mask`
/// (the shadow, bit 128, the reflection, bit 256, and the light groups, bits 512 to 65536; other bits
/// are ignored) after the pixels: the
/// layout is `crate::render_tile_with_paths`'s. Same status codes.
///
/// # Safety
///
/// `out_ptr` must be null or point to at least `w * h * crate::path_floats(mask) * 4` writable bytes
/// (alignment is not required): 4 floats a pixel, 2 more with the shadow, 3 more with the
/// reflection and with each light group.
#[no_mangle]
#[allow(clippy::too_many_arguments)]
pub unsafe extern "C" fn rt_render_tile_paths(
    handle: u32,
    x: u32,
    y: u32,
    w: u32,
    h: u32,
    sample_index: u32,
    mask: u32,
    out_ptr: *mut f32,
) -> u32 {
    if out_ptr.is_null() {
        return STATUS_NULL_POINTER;
    }
    match crate::render_tile_with_paths(handle, x, y, w, h, sample_index, mask) {
        Ok(floats) => {
            // SAFETY: the caller promises as many writable bytes as the layout has, and `floats`
            // holds exactly those; byte-wise copy needs no alignment, and `floats` is a fresh
            // allocation so the regions do not overlap.
            unsafe {
                std::ptr::copy_nonoverlapping(
                    floats.as_ptr().cast::<u8>(),
                    out_ptr.cast::<u8>(),
                    floats.len() * std::mem::size_of::<f32>(),
                );
            }
            STATUS_OK
        }
        Err(status) => status,
    }
}

/// K8: [`rt_render_block_rgba`] with the passes of the image's own paths, laid out as
/// [`rt_render_tile_paths`] does. Same status codes.
///
/// # Safety
///
/// As [`rt_render_tile_paths`].
#[no_mangle]
#[allow(clippy::too_many_arguments)]
pub unsafe extern "C" fn rt_render_block_paths(
    handle: u32,
    x: u32,
    y: u32,
    w: u32,
    h: u32,
    sample_index: u32,
    iteration: u32,
    mask: u32,
    out_ptr: *mut f32,
) -> u32 {
    if out_ptr.is_null() {
        return STATUS_NULL_POINTER;
    }
    match crate::render_block_with_paths(handle, x, y, w, h, sample_index, iteration, mask) {
        Ok(floats) => {
            // SAFETY: as in `rt_render_tile_paths`.
            unsafe {
                std::ptr::copy_nonoverlapping(
                    floats.as_ptr().cast::<u8>(),
                    out_ptr.cast::<u8>(),
                    floats.len() * std::mem::size_of::<f32>(),
                );
            }
            STATUS_OK
        }
        Err(status) => status,
    }
}

/// E10: the adaptive decision (`crate::adaptive_decide`) of a `width × height` image: `counts_ptr`
/// the samples of its blocks (`u32`, `ceil(width / 8) × ceil(height / 8)` of them), `sums_ptr` its
/// RGBA sums (`f32`, 4 per pixel), `lum2_ptr` its squared-luminance sums (`f32`); writes one byte
/// per block to `active_ptr` (1: in the next round) and [`crate::DECISION_WORDS`] words to
/// `decision_ptr`. Status 2 when the sizes do not fit, 3 for a null pointer.
///
/// # Safety
///
/// Every pointer must be null or point to as many bytes as its plane holds (alignment is not
/// required).
#[no_mangle]
#[allow(clippy::too_many_arguments)]
pub unsafe extern "C" fn rt_adaptive_decide(
    width: u32,
    height: u32,
    ev: f32,
    target: f32,
    cap: u32,
    counts_ptr: *const u8,
    sums_ptr: *const u8,
    lum2_ptr: *const u8,
    active_ptr: *mut u8,
    decision_ptr: *mut u8,
) -> u32 {
    if [counts_ptr, sums_ptr, lum2_ptr].iter().any(|p| p.is_null())
        || active_ptr.is_null()
        || decision_ptr.is_null()
    {
        return STATUS_NULL_POINTER;
    }
    let (cols, rows) = rt_core::adaptive::block_grid(width, height);
    let (blocks, pixels) = (
        cols as usize * rows as usize,
        width as usize * height as usize,
    );
    let words = |ptr: *const u8, n: usize| -> Vec<u32> {
        // SAFETY: the caller promises each plane's bytes; they are read byte-wise (no alignment).
        let bytes = unsafe { std::slice::from_raw_parts(ptr, n * 4) };
        bytes
            .chunks_exact(4)
            .map(|c| u32::from_le_bytes([c[0], c[1], c[2], c[3]]))
            .collect()
    };
    let counts = words(counts_ptr, blocks);
    let sums: Vec<f32> = words(sums_ptr, pixels * 4)
        .into_iter()
        .map(f32::from_bits)
        .collect();
    let lum2: Vec<f32> = words(lum2_ptr, pixels)
        .into_iter()
        .map(f32::from_bits)
        .collect();
    match crate::adaptive_decide(width, height, ev, target, cap, &counts, &sums, &lum2) {
        Ok((active, decision)) => {
            let bytes: Vec<u8> = decision.iter().flat_map(|w| w.to_le_bytes()).collect();
            // SAFETY: the caller promises `blocks` bytes at `active_ptr` and
            // `DECISION_WORDS * 4` at `decision_ptr`; fresh allocations, no overlap.
            unsafe {
                std::ptr::copy_nonoverlapping(active.as_ptr(), active_ptr, active.len());
                std::ptr::copy_nonoverlapping(bytes.as_ptr(), decision_ptr, bytes.len());
            }
            STATUS_OK
        }
        Err(status) => status,
    }
}

/// Writes the exact passes of `mask` (normal 2, depth 4, part id 8, material id 16, circle of
/// confusion 32; the albedo bit 1, the alpha bit 64 and unknown bits are ignored) of the pixel rectangle
/// `(x, y, w, h)` to `out_ptr`: the planes one after another in that order, each
/// `w * h * channels` little-endian words (3 for the normal, 1 for the others; `f32`, `u32` for
/// the ids), rows from the top. One ray through the centre of each pixel: the same for every
/// sample. Same status codes as [`rt_render_tile`].
///
/// # Safety
///
/// `out_ptr` must be null or point to at least `w * h * 4 * (words per pixel of mask)` writable
/// bytes (alignment is not required).
#[no_mangle]
pub unsafe extern "C" fn rt_render_tile_passes(
    handle: u32,
    x: u32,
    y: u32,
    w: u32,
    h: u32,
    mask: u32,
    out_ptr: *mut u8,
) -> u32 {
    if out_ptr.is_null() {
        return STATUS_NULL_POINTER;
    }
    match crate::render_tile_passes(handle, x, y, w, h, mask) {
        Ok(bytes) => {
            // SAFETY: the caller promises room for the planes of `mask`, which is exactly
            // `bytes.len()`; byte-wise copy needs no alignment, and `bytes` is a fresh allocation
            // so the regions do not overlap.
            unsafe { std::ptr::copy_nonoverlapping(bytes.as_ptr(), out_ptr, bytes.len()) };
            STATUS_OK
        }
        Err(status) => status,
    }
}

/// Writes the albedo of sample `sample_index` of the pixel rectangle `(x, y, w, h)`: `w * h * 3`
/// linear floats, the base colour of what that sample's camera ray met first (0 for the
/// background and outside the image). Same status codes as [`rt_render_tile`].
///
/// # Safety
///
/// `out_ptr` must be null or point to at least `w * h * 3 * 4` writable bytes (alignment is not
/// required).
#[no_mangle]
pub unsafe extern "C" fn rt_render_tile_albedo(
    handle: u32,
    x: u32,
    y: u32,
    w: u32,
    h: u32,
    sample_index: u32,
    out_ptr: *mut f32,
) -> u32 {
    if out_ptr.is_null() {
        return STATUS_NULL_POINTER;
    }
    match crate::render_tile_albedo_sample(handle, x, y, w, h, sample_index) {
        Ok(albedo) => {
            // SAFETY: the caller promises `w * h * 3 * 4` writable bytes and `albedo` holds
            // exactly `w * h * 3` floats; byte-wise copy needs no alignment, and `albedo` is a
            // fresh allocation so the regions do not overlap.
            unsafe {
                std::ptr::copy_nonoverlapping(
                    albedo.as_ptr().cast::<u8>(),
                    out_ptr.cast::<u8>(),
                    albedo.len() * std::mem::size_of::<f32>(),
                );
            }
            STATUS_OK
        }
        Err(status) => status,
    }
}

/// E15: writes the denoiser's albedo guide through glass of sample `sample_index` of the pixel
/// rectangle `(x, y, w, h)`: `w * h * 3` linear floats (see
/// [`crate::render_tile_guide_albedo_sample`]). It is no pass of X2: [`rt_render_tile_albedo`] is
/// unchanged. Same status codes as [`rt_render_tile`].
///
/// # Safety
///
/// `out_ptr` must be null or point to at least `w * h * 3 * 4` writable bytes (alignment is not
/// required).
#[no_mangle]
pub unsafe extern "C" fn rt_render_tile_guide_albedo(
    handle: u32,
    x: u32,
    y: u32,
    w: u32,
    h: u32,
    sample_index: u32,
    out_ptr: *mut f32,
) -> u32 {
    if out_ptr.is_null() {
        return STATUS_NULL_POINTER;
    }
    match crate::render_tile_guide_albedo_sample(handle, x, y, w, h, sample_index) {
        // SAFETY: as for `rt_render_tile_albedo`: `w * h * 3` floats into `w * h * 3 * 4` bytes.
        Ok(guide) => unsafe { copy_floats(&guide, out_ptr) },
        Err(status) => status,
    }
}

/// E15: writes the denoiser's normal guide through glass of the pixel rectangle `(x, y, w, h)`:
/// `w * h * 3` floats (see [`crate::render_tile_guide_normal`]), one ray through each pixel's
/// centre. Same status codes as [`rt_render_tile`].
///
/// # Safety
///
/// `out_ptr` must be null or point to at least `w * h * 3 * 4` writable bytes (alignment is not
/// required).
#[no_mangle]
pub unsafe extern "C" fn rt_render_tile_guide_normal(
    handle: u32,
    x: u32,
    y: u32,
    w: u32,
    h: u32,
    out_ptr: *mut f32,
) -> u32 {
    if out_ptr.is_null() {
        return STATUS_NULL_POINTER;
    }
    match crate::render_tile_guide_normal(handle, x, y, w, h) {
        // SAFETY: as above.
        Ok(guide) => unsafe { copy_floats(&guide, out_ptr) },
        Err(status) => status,
    }
}

/// Copies `floats` to `out`, byte-wise (no alignment needed), and says `STATUS_OK`.
///
/// # Safety
///
/// `out` must have room for `floats.len() * 4` bytes and not overlap `floats`.
unsafe fn copy_floats(floats: &[f32], out: *mut f32) -> u32 {
    // SAFETY: the caller promises the room; `floats` is a fresh allocation of the shim's.
    unsafe {
        std::ptr::copy_nonoverlapping(
            floats.as_ptr().cast::<u8>(),
            out.cast::<u8>(),
            std::mem::size_of_val(floats),
        );
    }
    STATUS_OK
}

/// Writes the coverage (the `alpha` pass, N2) of sample `sample_index` of the pixel rectangle
/// `(x, y, w, h)`: `w * h` floats, 1 where that sample's camera ray met a surface of an instance
/// and 0 where it met anything else (0 outside the image; the mean of its sub-samples for an edge
/// pixel). The host sums the samples in index order and divides like the image. Same status codes
/// as [`rt_render_tile`].
///
/// # Safety
///
/// `out_ptr` must be null or point to at least `w * h * 4` writable bytes (alignment is not
/// required).
#[no_mangle]
pub unsafe extern "C" fn rt_render_tile_alpha(
    handle: u32,
    x: u32,
    y: u32,
    w: u32,
    h: u32,
    sample_index: u32,
    out_ptr: *mut f32,
) -> u32 {
    if out_ptr.is_null() {
        return STATUS_NULL_POINTER;
    }
    match crate::render_tile_alpha_sample(handle, x, y, w, h, sample_index) {
        Ok(alpha) => {
            // SAFETY: the caller promises `w * h * 4` writable bytes and `alpha` holds exactly
            // `w * h` floats; byte-wise copy needs no alignment, and `alpha` is a fresh
            // allocation so the regions do not overlap.
            unsafe {
                std::ptr::copy_nonoverlapping(
                    alpha.as_ptr().cast::<u8>(),
                    out_ptr.cast::<u8>(),
                    alpha.len() * std::mem::size_of::<f32>(),
                );
            }
            STATUS_OK
        }
        Err(status) => status,
    }
}

/// Caustic photons per sample the scene `handle` renders: 0 without caustics (none asked for, or
/// nothing that focuses light, or no light that sends photons), `u32::MAX` for a bad handle.
#[no_mangle]
pub extern "C" fn rt_scene_caustics(handle: u32) -> u32 {
    crate::scene_caustics(handle).unwrap_or(u32::MAX)
}

/// The particles of an ambient effect (S4a) for the Fast preview: reads the `FXAM` payload of
/// `params_len` bytes at `params_ptr` and writes at most `max` particles, 8 floats each (centre,
/// radius, axis, tint seed bits: [`crate::PARTICLE_FLOATS`]), to `out_ptr`. Returns the number of
/// particles written, or `u32::MAX` when a pointer is null or the payload is invalid (then see
/// [`rt_scene_error_len`]).
///
/// # Safety
///
/// `params_ptr` must be null or point to `params_len` readable bytes, and `out_ptr` null or to
/// `max * 8 * 4` writable bytes (alignment is not required).
#[no_mangle]
pub unsafe extern "C" fn rt_particles_eval(
    params_ptr: *const u8,
    params_len: u32,
    max: u32,
    out_ptr: *mut f32,
) -> u32 {
    if params_ptr.is_null() || out_ptr.is_null() {
        crate::set_error("rt_particles_eval: null pointer");
        return u32::MAX;
    }
    // SAFETY: non-null, and the caller promises `params_len` readable bytes; the slice does not
    // outlive this call.
    let params = unsafe { std::slice::from_raw_parts(params_ptr, params_len as usize) };
    match crate::particles_eval(params, max) {
        Ok(out) => {
            // SAFETY: at most `max` particles of 8 floats were evaluated, for which the caller
            // promises room; byte-wise copy needs no alignment, and `out` is a fresh allocation so
            // the regions do not overlap.
            unsafe {
                std::ptr::copy_nonoverlapping(
                    out.as_ptr().cast::<u8>(),
                    out_ptr.cast::<u8>(),
                    out.len() * std::mem::size_of::<f32>(),
                );
            }
            (out.len() / crate::PARTICLE_FLOATS) as u32
        }
        Err(_) => u32::MAX,
    }
}

/// The shapes of the particles of an ambient effect (S3) for the Fast preview, in the order of
/// [`rt_particles_eval`]: reads the `FXAM` payload of `params_len` bytes at `params_ptr` and writes
/// at most `max` shape codes, one `u32` each (0 sphere, 1 disc, 2 capsule, 3 drop:
/// `rt_sim::Shape::to_u32`), to `out_ptr`. Returns the number written, or `u32::MAX` when a pointer
/// is null or the payload is invalid (then see [`rt_scene_error_len`]).
///
/// # Safety
///
/// `params_ptr` must be null or point to `params_len` readable bytes, and `out_ptr` null or to
/// `max * 4` writable bytes (alignment is not required).
#[no_mangle]
pub unsafe extern "C" fn rt_particles_shapes(
    params_ptr: *const u8,
    params_len: u32,
    max: u32,
    out_ptr: *mut u32,
) -> u32 {
    if params_ptr.is_null() || out_ptr.is_null() {
        crate::set_error("rt_particles_shapes: null pointer");
        return u32::MAX;
    }
    // SAFETY: non-null, and the caller promises `params_len` readable bytes; the slice does not
    // outlive this call.
    let params = unsafe { std::slice::from_raw_parts(params_ptr, params_len as usize) };
    match crate::particles_shapes(params, max) {
        Ok(out) => {
            // SAFETY: at most `max` codes were evaluated, for which the caller promises room;
            // byte-wise copy needs no alignment, and `out` is a fresh allocation.
            unsafe {
                std::ptr::copy_nonoverlapping(
                    out.as_ptr().cast::<u8>(),
                    out_ptr.cast::<u8>(),
                    out.len() * std::mem::size_of::<u32>(),
                );
            }
            out.len() as u32
        }
        Err(_) => u32::MAX,
    }
}

/// Length in bytes of the lens information of scene `handle` (O2, JSON: [`crate::scene_lens_info`]),
/// `u32::MAX` for a bad handle.
#[no_mangle]
pub extern "C" fn rt_scene_lens_info_len(handle: u32) -> u32 {
    crate::scene_lens_info(handle).map_or(u32::MAX, |s| s.len() as u32)
}

/// Copies the lens information of scene `handle` (UTF-8, no terminator) to `ptr`. Returns 0, 1 for
/// a bad handle, 3 for a null `ptr`.
///
/// # Safety
///
/// `ptr` must be null or point to at least [`rt_scene_lens_info_len`] writable bytes.
#[no_mangle]
pub unsafe extern "C" fn rt_scene_lens_info_copy(handle: u32, ptr: *mut u8) -> u32 {
    if ptr.is_null() {
        return crate::STATUS_NULL_POINTER;
    }
    let Some(info) = crate::scene_lens_info(handle) else {
        return crate::STATUS_BAD_HANDLE;
    };
    // SAFETY: the caller promises room for `rt_scene_lens_info_len(handle)` bytes, which is
    // `info.len()` (the scene does not change in between: single threaded host); the regions
    // cannot overlap because `info` is a fresh allocation.
    unsafe { std::ptr::copy_nonoverlapping(info.as_ptr(), ptr, info.len()) };
    crate::STATUS_OK
}

/// S3b: length in bytes of the front glass of scene `handle` as the engine laid it out
/// ([`crate::scene_glass`]; 0 without one), `u32::MAX` for a bad handle.
#[no_mangle]
pub extern "C" fn rt_scene_glass_len(handle: u32) -> u32 {
    crate::scene_glass(handle).map_or(u32::MAX, |b| b.len() as u32)
}

/// S3b: copies the front glass of scene `handle` ([`crate::scene_glass`]) to `ptr`. Returns 0, 1
/// for a bad handle, 3 for a null `ptr`.
///
/// # Safety
///
/// `ptr` must be null or point to at least [`rt_scene_glass_len`] writable bytes.
#[no_mangle]
pub unsafe extern "C" fn rt_scene_glass_copy(handle: u32, ptr: *mut u8) -> u32 {
    if ptr.is_null() {
        return crate::STATUS_NULL_POINTER;
    }
    let Some(bytes) = crate::scene_glass(handle) else {
        return crate::STATUS_BAD_HANDLE;
    };
    // SAFETY: the caller promises room for `rt_scene_glass_len(handle)` bytes, which is
    // `bytes.len()`; `bytes` is a fresh allocation, so the regions cannot overlap.
    unsafe { std::ptr::copy_nonoverlapping(bytes.as_ptr(), ptr, bytes.len()) };
    crate::STATUS_OK
}

/// G11: length in bytes of the camera of scene `handle` prepared for the GPU ([`crate::scene_camera_gpu`]; 0 without a lens
/// or a front glass), `u32::MAX` for a bad handle.
#[no_mangle]
pub extern "C" fn rt_scene_camera_gpu_len(handle: u32) -> u32 {
    crate::scene_camera_gpu(handle).map_or(u32::MAX, |b| b.len() as u32)
}

/// G11: copies the camera of scene `handle` prepared for the GPU ([`crate::scene_camera_gpu`]) to `ptr`. Returns 0, 1 for a
/// bad handle, 3 for a null `ptr`.
///
/// # Safety
///
/// `ptr` must be null or point to at least [`rt_scene_camera_gpu_len`] writable bytes.
#[no_mangle]
pub unsafe extern "C" fn rt_scene_camera_gpu_copy(handle: u32, ptr: *mut u8) -> u32 {
    if ptr.is_null() {
        return crate::STATUS_NULL_POINTER;
    }
    let Some(bytes) = crate::scene_camera_gpu(handle) else {
        return crate::STATUS_BAD_HANDLE;
    };
    // SAFETY: the caller promises room for `rt_scene_camera_gpu_len(handle)` bytes, which is `bytes.len()`; `bytes` is a
    // fresh allocation, so the regions cannot overlap.
    unsafe { std::ptr::copy_nonoverlapping(bytes.as_ptr(), ptr, bytes.len()) };
    crate::STATUS_OK
}

/// G12: length in bytes of the effects of scene `handle` prepared for the GPU ([`crate::scene_effects_gpu`]), `u32::MAX` for a
/// bad handle.
#[no_mangle]
pub extern "C" fn rt_scene_effects_gpu_len(handle: u32) -> u32 {
    crate::scene_effects_gpu(handle).map_or(u32::MAX, |b| b.len() as u32)
}

/// G12: copies the effects of scene `handle` prepared for the GPU ([`crate::scene_effects_gpu`]) to `ptr`. Returns 0, 1 for a
/// bad handle, 3 for a null `ptr`.
///
/// # Safety
///
/// `ptr` must be null or point to at least [`rt_scene_effects_gpu_len`] writable bytes.
#[no_mangle]
pub unsafe extern "C" fn rt_scene_effects_gpu_copy(handle: u32, ptr: *mut u8) -> u32 {
    if ptr.is_null() {
        return crate::STATUS_NULL_POINTER;
    }
    let Some(bytes) = crate::scene_effects_gpu(handle) else {
        return crate::STATUS_BAD_HANDLE;
    };
    // SAFETY: the caller promises room for `rt_scene_effects_gpu_len(handle)` bytes, which is `bytes.len()`; `bytes` is a
    // fresh allocation, so the regions cannot overlap.
    unsafe { std::ptr::copy_nonoverlapping(bytes.as_ptr(), ptr, bytes.len()) };
    crate::STATUS_OK
}

/// F1, focus with a click: writes the [`rt_core::focus::PICK_FLOATS`] little-endian floats of the
/// chief ray of image point `(u, v)` of scene `handle` and of the part it meets
/// ([`crate::scene_pick`]: origin, direction, hit, `t`, point, instance, depth, focus distance) to
/// `out_ptr`. Returns 0, 1 for a bad handle, 3 for a null `out_ptr`.
///
/// # Safety
///
/// `out_ptr` must be null or point to at least `PICK_FLOATS * 4` writable bytes (alignment is
/// not required).
#[no_mangle]
pub unsafe extern "C" fn rt_scene_pick(handle: u32, u: f32, v: f32, out_ptr: *mut u8) -> u32 {
    if out_ptr.is_null() {
        return crate::STATUS_NULL_POINTER;
    }
    let Some(floats) = crate::scene_pick(handle, u, v) else {
        return crate::STATUS_BAD_HANDLE;
    };
    let mut bytes = [0u8; rt_core::focus::PICK_FLOATS * 4];
    for (chunk, f) in bytes.chunks_exact_mut(4).zip(floats) {
        chunk.copy_from_slice(&f.to_le_bytes());
    }
    // SAFETY: the caller promises room for `PICK_FLOATS * 4` bytes at `out_ptr`; `bytes` is a
    // local array, so the regions cannot overlap.
    unsafe { std::ptr::copy_nonoverlapping(bytes.as_ptr(), out_ptr, bytes.len()) };
    crate::STATUS_OK
}

/// F1: the focus distance that brings the world point `(x, y, z)` into focus through the camera
/// of scene `handle` ([`crate::scene_focus_at`]); NaN for a bad handle or when none does.
#[no_mangle]
pub extern "C" fn rt_scene_focus_at(handle: u32, x: f32, y: f32, z: f32) -> f32 {
    crate::scene_focus_at(handle, x, y, z)
}

/// The denoiser (E5b-1, the full filter) on a band of `rows` image rows from `origin_y` of an
/// image `width × height` of `samples` samples per pixel. `in_ptr` holds `width * rows * 14`
/// little-endian words: the planes `sums` (RGBA), `lum2`, `albedo` (3), `normal` (3), `depth`,
/// `part_id` and `material_id`, one after another. Writes the denoised RGBA sums of image rows
/// `y0 .. y1` (`width * (y1 - y0) * 4` floats) to `out_ptr`. Returns `STATUS_OK`,
/// `STATUS_NULL_POINTER` or `STATUS_BAD_DENOISE` (the sizes, the band or its halo do not fit).
///
/// # Safety
///
/// `in_ptr` must be null or point to `width * rows * 14 * 4` readable bytes, and `out_ptr` null
/// or to `width * (y1 - y0) * 4 * 4` writable bytes (alignment is not required).
#[no_mangle]
#[allow(clippy::too_many_arguments)]
pub unsafe extern "C" fn rt_denoise(
    width: u32,
    height: u32,
    origin_y: u32,
    rows: u32,
    samples: u32,
    y0: u32,
    y1: u32,
    in_ptr: *const u8,
    out_ptr: *mut f32,
) -> u32 {
    // SAFETY: the caller's promises are those of `rt_denoise_with`.
    unsafe {
        rt_denoise_with(
            0, 1.0, width, height, origin_y, rows, samples, y0, y1, in_ptr, out_ptr,
        )
    }
}

/// [`rt_denoise`] with a preset (U11): 0 the full filter, 1 the viewport's lighter one
/// (`rt_post::denoise::Preset::VIEWPORT`), whose band holds the rows with
/// [`rt_denoise_halo`]`(1)` rows around them; and a strength (U11b, `0..=1`): the rows are
/// `noisy × (1 − s) + denoised × s`, and at 0 the noisy rows (no filter runs). An unknown preset
/// is `STATUS_BAD_DENOISE`.
///
/// # Safety
///
/// As [`rt_denoise`].
#[no_mangle]
#[allow(clippy::too_many_arguments)]
pub unsafe extern "C" fn rt_denoise_with(
    preset: u32,
    strength: f32,
    width: u32,
    height: u32,
    origin_y: u32,
    rows: u32,
    samples: u32,
    y0: u32,
    y1: u32,
    in_ptr: *const u8,
    out_ptr: *mut f32,
) -> u32 {
    if in_ptr.is_null() || out_ptr.is_null() {
        return STATUS_NULL_POINTER;
    }
    let Some(preset) = crate::denoise_preset(preset) else {
        return crate::STATUS_BAD_DENOISE;
    };
    let len = width as usize * rows as usize * crate::DENOISE_WORDS * 4;
    // SAFETY: non-null, and the caller promises `len` readable bytes; the slice does not outlive
    // this call.
    let input = unsafe { std::slice::from_raw_parts(in_ptr, len) };
    match crate::denoise_with(
        preset, strength, width, height, origin_y, rows, samples, y0, y1, input,
    ) {
        Ok(out) => {
            // SAFETY: the caller promises room for `width * (y1 - y0) * 4` floats, which is
            // exactly `out.len()` (the rows asked for); byte-wise copy needs no alignment, and
            // `out` is a fresh allocation so the regions do not overlap.
            unsafe {
                std::ptr::copy_nonoverlapping(
                    out.as_ptr().cast::<u8>(),
                    out_ptr.cast::<u8>(),
                    out.len() * std::mem::size_of::<f32>(),
                );
            }
            STATUS_OK
        }
        Err(status) => status,
    }
}

/// Rows a band of denoiser preset `preset` holds above and below the rows it computes
/// (`rt_post::denoise::Preset::halo`: 72 for the full filter, the viewport's fewer); 0 for an
/// unknown preset.
#[no_mangle]
pub extern "C" fn rt_denoise_halo(preset: u32) -> u32 {
    crate::denoise_preset(preset).map_or(0, |p| p.halo())
}

// --- The rigid body simulator (S2) --------------------------------------------------------------

/// Builds a physics world from `len` bytes of a `PHY1` scene at `ptr` (rt-phys `scene` module) and
/// returns its handle, or 0 on error (then see [`rt_scene_error_len`]). The bytes are copied.
///
/// # Safety
///
/// `ptr` must be null or point to `len` readable bytes.
#[no_mangle]
pub unsafe extern "C" fn phys_new(ptr: *const u8, len: u32) -> u32 {
    if ptr.is_null() {
        crate::set_error("phys_new: null pointer");
        return 0;
    }
    // SAFETY: non-null, and the caller promises `len` readable bytes; the slice does not outlive
    // this call.
    let bytes = unsafe { std::slice::from_raw_parts(ptr, len as usize) };
    crate::phys::new(bytes)
}

/// Forgets a physics world. Returns 0, or 1 for a bad handle.
#[no_mangle]
pub extern "C" fn phys_free(handle: u32) -> u32 {
    if crate::phys::free(handle) {
        STATUS_OK
    } else {
        crate::STATUS_BAD_HANDLE
    }
}

/// Simulates `n` fixed steps of 1/240 s (at most a minute per call). Returns 0, or 1 for a bad
/// handle.
#[no_mangle]
pub extern "C" fn phys_step(handle: u32, n: u32) -> u32 {
    if crate::phys::step(handle, n) {
        STATUS_OK
    } else {
        crate::STATUS_BAD_HANDLE
    }
}

/// Number of dynamic bodies (0 for a bad handle).
#[no_mangle]
pub extern "C" fn phys_bodies(handle: u32) -> u32 {
    crate::phys::bodies(handle).unwrap_or(0)
}

/// Writes, for each dynamic body of the scene in order, its index among the poses (`u32::MAX`
/// when it had no mass and stayed static) to `out` (one little-endian `u32` each). Returns 0, 1
/// for a bad handle, 3 for a null `out`.
///
/// # Safety
///
/// `out` must be null or point to 4 writable bytes per dynamic body of the scene.
#[no_mangle]
pub unsafe extern "C" fn phys_ids(handle: u32, out: *mut u8) -> u32 {
    if out.is_null() {
        return STATUS_NULL_POINTER;
    }
    let Some(ids) = crate::phys::ids(handle) else {
        return crate::STATUS_BAD_HANDLE;
    };
    let bytes: Vec<u8> = ids.iter().flat_map(|v| v.to_le_bytes()).collect();
    // SAFETY: the caller promises 4 writable bytes per dynamic body, which is `bytes.len()`;
    // byte-wise copy needs no alignment and `bytes` is a fresh allocation.
    unsafe { std::ptr::copy_nonoverlapping(bytes.as_ptr(), out, bytes.len()) };
    STATUS_OK
}

/// Writes the pose of every body to `out`: 7 little-endian `f32` each (translation x, y, z, then
/// the rotation quaternion x, y, z, w). Returns 0, 1 for a bad handle, 3 for a null `out`.
///
/// # Safety
///
/// `out` must be null or point to `phys_bodies(handle) * 28` writable bytes.
#[no_mangle]
pub unsafe extern "C" fn phys_poses(handle: u32, out: *mut u8) -> u32 {
    if out.is_null() {
        return STATUS_NULL_POINTER;
    }
    let Some(poses) = crate::phys::poses(handle) else {
        return crate::STATUS_BAD_HANDLE;
    };
    let bytes: Vec<u8> = poses.iter().flat_map(|v| v.to_le_bytes()).collect();
    // SAFETY: the caller promises 28 writable bytes per body, which is `bytes.len()`; byte-wise
    // copy needs no alignment and `bytes` is a fresh allocation.
    unsafe { std::ptr::copy_nonoverlapping(bytes.as_ptr(), out, bytes.len()) };
    STATUS_OK
}

/// Bodies awake (0 for a bad handle).
#[no_mangle]
pub extern "C" fn phys_awake(handle: u32) -> u32 {
    crate::phys::awake(handle).unwrap_or(0)
}

/// 1 when every body sleeps (the simulation stops by itself), 0 when not, 2 for a bad handle.
#[no_mangle]
pub extern "C" fn phys_settled(handle: u32) -> u32 {
    match crate::phys::settled(handle) {
        Some(true) => 1,
        Some(false) => 0,
        None => 2,
    }
}

/// Steps simulated so far (0 for a bad handle): the simulated time is this over 240.
#[no_mangle]
pub extern "C" fn phys_steps(handle: u32) -> u32 {
    crate::phys::steps(handle).unwrap_or(0)
}

/// FNV-1a of the poses (rt-phys `World::hash`), for the parity check (0 for a bad handle).
#[no_mangle]
pub extern "C" fn phys_hash(handle: u32) -> u32 {
    crate::phys::hash(handle).unwrap_or(0)
}

/// S3b: builds a pane of the front glass from `WET1` bytes (`rt_phys::wet`). Returns its handle, or
/// 0 after recording the error (`rt_scene_error_len`, `rt_scene_error_copy`).
///
/// # Safety
///
/// `ptr` must be null or point to `len` readable bytes.
#[no_mangle]
pub unsafe extern "C" fn wet_new(ptr: *const u8, len: u32) -> u32 {
    if ptr.is_null() {
        crate::set_error("wet_new: null pointer");
        return 0;
    }
    // SAFETY: non-null, and the caller promises `len` readable bytes; the slice does not outlive
    // this call.
    let bytes = unsafe { std::slice::from_raw_parts(ptr, len as usize) };
    crate::wet::new(bytes)
}

/// Forgets a pane. Returns 0, or 1 for a bad handle.
#[no_mangle]
pub extern "C" fn wet_free(handle: u32) -> u32 {
    if crate::wet::free(handle) {
        STATUS_OK
    } else {
        crate::STATUS_BAD_HANDLE
    }
}

/// Simulates `n` fixed steps of 1/240 s (at most a minute per call). Returns 0, or 1 for a bad
/// handle.
#[no_mangle]
pub extern "C" fn wet_step(handle: u32, n: u32) -> u32 {
    if crate::wet::step(handle, n) {
        STATUS_OK
    } else {
        crate::STATUS_BAD_HANDLE
    }
}

/// Steps simulated (0 for a bad handle).
#[no_mangle]
pub extern "C" fn wet_steps(handle: u32) -> u32 {
    crate::wet::steps(handle).unwrap_or(0)
}

/// The pane's FNV-1a hash (0 for a bad handle).
#[no_mangle]
pub extern "C" fn wet_hash(handle: u32) -> u32 {
    crate::wet::hash(handle).unwrap_or(0)
}

/// Takes the record of a frame (the drops, the motes added and carried away since the last one;
/// the next frame starts now) and returns its length in bytes, `u32::MAX` for a bad handle; copy
/// it with [`wet_frame_copy`].
#[no_mangle]
pub extern "C" fn wet_frame(handle: u32) -> u32 {
    crate::wet::frame(handle).unwrap_or(u32::MAX)
}

/// Copies the record [`wet_frame`] took to `out`. Returns 0, 1 for a bad handle, 3 for a null `out`.
///
/// # Safety
///
/// `out` must be null or point to at least the length [`wet_frame`] returned, writable.
#[no_mangle]
pub unsafe extern "C" fn wet_frame_copy(handle: u32, out: *mut u8) -> u32 {
    if out.is_null() {
        return STATUS_NULL_POINTER;
    }
    let Some(bytes) = crate::wet::frame_bytes(handle) else {
        return crate::STATUS_BAD_HANDLE;
    };
    // SAFETY: the caller promises room for the length `wet_frame` returned, which is
    // `bytes.len()`; `bytes` is a fresh allocation.
    unsafe { std::ptr::copy_nonoverlapping(bytes.as_ptr(), out, bytes.len()) };
    STATUS_OK
}

/// S3c: builds the wet parts of a scene from `WPT1` bytes (`rt_phys::wet_parts`). Returns its
/// handle, or 0 after recording the error (`rt_scene_error_len`, `rt_scene_error_copy`).
///
/// # Safety
///
/// `ptr` must be null or point to `len` readable bytes.
#[no_mangle]
pub unsafe extern "C" fn wpt_new(ptr: *const u8, len: u32) -> u32 {
    if ptr.is_null() {
        crate::set_error("wpt_new: null pointer");
        return 0;
    }
    // SAFETY: non-null, and the caller promises `len` readable bytes; the slice does not outlive
    // this call.
    let bytes = unsafe { std::slice::from_raw_parts(ptr, len as usize) };
    crate::parts::new(bytes)
}

/// Forgets the wet parts. Returns 0, or 1 for a bad handle.
#[no_mangle]
pub extern "C" fn wpt_free(handle: u32) -> u32 {
    if crate::parts::free(handle) {
        STATUS_OK
    } else {
        crate::STATUS_BAD_HANDLE
    }
}

/// Simulates `n` fixed steps of 1/240 s (at most a minute per call). Returns 0, or 1 for a bad
/// handle.
#[no_mangle]
pub extern "C" fn wpt_step(handle: u32, n: u32) -> u32 {
    if crate::parts::step(handle, n) {
        STATUS_OK
    } else {
        crate::STATUS_BAD_HANDLE
    }
}

/// S3e: simulates `n` fixed steps of the wet parts of `handle` together with the bodies of the
/// physics world `world` (a `phys_new` handle), one after the other, the parts that move going
/// where their bodies are (at most a minute per call). Returns 0, or 1 for a bad handle.
#[no_mangle]
pub extern "C" fn wpt_step_with(handle: u32, world: u32, n: u32) -> u32 {
    if crate::parts::step_with(handle, world, n) {
        STATUS_OK
    } else {
        crate::STATUS_BAD_HANDLE
    }
}

/// S3e: the wet parts of `handle` that move with a body (0 for a bad handle).
#[no_mangle]
pub extern "C" fn wpt_moving(handle: u32) -> u32 {
    crate::parts::moving(handle).unwrap_or(0)
}

/// Steps simulated (0 for a bad handle).
#[no_mangle]
pub extern "C" fn wpt_steps(handle: u32) -> u32 {
    crate::parts::steps(handle).unwrap_or(0)
}

/// The simulation's FNV-1a hash (0 for a bad handle).
#[no_mangle]
pub extern "C" fn wpt_hash(handle: u32) -> u32 {
    crate::parts::hash(handle).unwrap_or(0)
}

/// Takes the layout of the samples (once per run: each triangle's resolution, the rates of dust
/// and snow) and returns its length in bytes, `u32::MAX` for a bad handle; copy it with
/// [`wpt_copy`].
#[no_mangle]
pub extern "C" fn wpt_layout(handle: u32) -> u32 {
    crate::parts::layout(handle).unwrap_or(u32::MAX)
}

/// Takes the record of a frame (the drops, the samples wet and wiped and the drips since the last
/// one; the next frame starts now) and returns its length in bytes, `u32::MAX` for a bad handle;
/// copy it with [`wpt_copy`].
#[no_mangle]
pub extern "C" fn wpt_frame(handle: u32) -> u32 {
    crate::parts::frame(handle).unwrap_or(u32::MAX)
}

/// Copies what [`wpt_layout`] or [`wpt_frame`] took last to `out`. Returns 0, 1 for a bad handle,
/// 3 for a null `out`.
///
/// # Safety
///
/// `out` must be null or point to at least the length that call returned, writable.
#[no_mangle]
pub unsafe extern "C" fn wpt_copy(handle: u32, out: *mut u8) -> u32 {
    if out.is_null() {
        return STATUS_NULL_POINTER;
    }
    let Some(bytes) = crate::parts::out_bytes(handle) else {
        return crate::STATUS_BAD_HANDLE;
    };
    // SAFETY: the caller promises room for the length the call returned, which is `bytes.len()`;
    // `bytes` is a fresh allocation.
    unsafe { std::ptr::copy_nonoverlapping(bytes.as_ptr(), out, bytes.len()) };
    STATUS_OK
}

// --- Cloth (S9) ------------------------------------------------------------------------------

/// S9: builds a cloth from `CLT1` bytes (`rt_phys::cloth`). Returns its handle, or 0 after
/// recording the error (`rt_scene_error_len`, `rt_scene_error_copy`).
///
/// # Safety
///
/// `ptr` must be null or point to `len` readable bytes.
#[no_mangle]
pub unsafe extern "C" fn cloth_new(ptr: *const u8, len: u32) -> u32 {
    if ptr.is_null() {
        crate::set_error("cloth_new: null pointer");
        return 0;
    }
    // SAFETY: non-null, and the caller promises `len` readable bytes; the slice does not outlive
    // this call.
    let bytes = unsafe { std::slice::from_raw_parts(ptr, len as usize) };
    crate::cloth::new(bytes)
}

/// Forgets a cloth. Returns 0, or 1 for a bad handle.
#[no_mangle]
pub extern "C" fn cloth_free(handle: u32) -> u32 {
    if crate::cloth::free(handle) {
        STATUS_OK
    } else {
        crate::STATUS_BAD_HANDLE
    }
}

/// Simulates `n` fixed steps of 1/240 s (at most a minute per call); with `world`, a `phys_new`
/// handle (0 for none), the rigid bodies step with it and push it. Returns 0, or 1 for a bad
/// handle (the cloth's or the world's).
#[no_mangle]
pub extern "C" fn cloth_step(handle: u32, world: u32, n: u32) -> u32 {
    if crate::cloth::step(handle, world, n) {
        STATUS_OK
    } else {
        crate::STATUS_BAD_HANDLE
    }
}

/// Vertices of all the cloth's pieces (0 for a bad handle).
#[no_mangle]
pub extern "C" fn cloth_vertices(handle: u32) -> u32 {
    crate::cloth::vertices(handle).unwrap_or(0)
}

/// Writes every vertex of every piece (world mm, three little-endian `f32` each) to `out`.
/// Returns 0, 1 for a bad handle, 3 for a null `out`.
///
/// # Safety
///
/// `out` must be null or point to `cloth_vertices(handle) * 12` writable bytes.
#[no_mangle]
pub unsafe extern "C" fn cloth_positions(handle: u32, out: *mut u8) -> u32 {
    if out.is_null() {
        return STATUS_NULL_POINTER;
    }
    let Some(p) = crate::cloth::positions(handle) else {
        return crate::STATUS_BAD_HANDLE;
    };
    let bytes: Vec<u8> = p.iter().flat_map(|v| v.to_le_bytes()).collect();
    // SAFETY: the caller promises 12 writable bytes per vertex, which is `bytes.len()`; `bytes` is
    // a fresh allocation.
    unsafe { std::ptr::copy_nonoverlapping(bytes.as_ptr(), out, bytes.len()) };
    STATUS_OK
}

/// 1 when the cloth has settled, 0 when not, 2 for a bad handle.
#[no_mangle]
pub extern "C" fn cloth_settled(handle: u32) -> u32 {
    match crate::cloth::settled(handle) {
        Some(true) => 1,
        Some(false) => 0,
        None => 2,
    }
}

/// Steps simulated (0 for a bad handle).
#[no_mangle]
pub extern "C" fn cloth_steps(handle: u32) -> u32 {
    crate::cloth::steps(handle).unwrap_or(0)
}

/// The cloth's FNV-1a hash (0 for a bad handle).
#[no_mangle]
pub extern "C" fn cloth_hash(handle: u32) -> u32 {
    crate::cloth::hash(handle).unwrap_or(0)
}

// --- Liquids (S7) --------------------------------------------------------------------------------

/// S7: builds the liquids of a scene from `LIQ1` bytes (`rt_phys::liquid`). Returns the world's
/// handle, or 0 after recording the error (`rt_scene_error_len`, `rt_scene_error_copy`).
///
/// # Safety
///
/// `ptr` must be null or point to `len` readable bytes.
#[no_mangle]
pub unsafe extern "C" fn liq_new(ptr: *const u8, len: u32) -> u32 {
    if ptr.is_null() {
        crate::set_error("liq_new: null pointer");
        return 0;
    }
    // SAFETY: non-null, and the caller promises `len` readable bytes; the slice does not outlive
    // this call.
    let bytes = unsafe { std::slice::from_raw_parts(ptr, len as usize) };
    crate::liquid::new(bytes)
}

/// Forgets a liquid world. Returns 0, or 1 for a bad handle.
#[no_mangle]
pub extern "C" fn liq_free(handle: u32) -> u32 {
    if crate::liquid::free(handle) {
        STATUS_OK
    } else {
        crate::STATUS_BAD_HANDLE
    }
}

/// Simulates `n` fixed steps of 1/240 s (at most ten seconds per call). Returns 0, or 1 for a bad
/// handle.
#[no_mangle]
pub extern "C" fn liq_step(handle: u32, n: u32) -> u32 {
    if crate::liquid::step(handle, n) {
        STATUS_OK
    } else {
        crate::STATUS_BAD_HANDLE
    }
}

/// Steps simulated (0 for a bad handle).
#[no_mangle]
pub extern "C" fn liq_steps(handle: u32) -> u32 {
    crate::liquid::steps(handle).unwrap_or(0)
}

/// The number of liquids of the world (0 for a bad handle).
#[no_mangle]
pub extern "C" fn liq_liquids(handle: u32) -> u32 {
    crate::liquid::liquids(handle).unwrap_or(0)
}

/// The particles of liquid `i` (0 for a bad handle or liquid).
#[no_mangle]
pub extern "C" fn liq_count(handle: u32, i: u32) -> u32 {
    crate::liquid::count(handle, i).unwrap_or(0)
}

/// FNV-1a of the particles (0 for a bad handle).
#[no_mangle]
pub extern "C" fn liq_hash(handle: u32) -> u32 {
    crate::liquid::hash(handle).unwrap_or(0)
}

/// Takes the frame record of liquid `i` (`LQF1`: its particles, quantised in the world's box) and
/// returns its length in bytes, `u32::MAX` for a bad handle; copy it with [`liq_copy`].
#[no_mangle]
pub extern "C" fn liq_frame(handle: u32, i: u32) -> u32 {
    crate::liquid::frame(handle, i).unwrap_or(u32::MAX)
}

/// Takes the surface of liquid `i` (marching cubes of its frame record: `u32 vertices, u32
/// indices, f32 positions[3n], f32 normals[3n], u32 indices[m]`) and returns its length in bytes,
/// `u32::MAX` for a bad handle; copy it with [`liq_copy`].
#[no_mangle]
pub extern "C" fn liq_surface(handle: u32, i: u32) -> u32 {
    crate::liquid::surface(handle, i).unwrap_or(u32::MAX)
}

/// Copies what [`liq_frame`] or [`liq_surface`] took last to `out`. Returns 0, 1 for a bad handle,
/// 3 for a null `out`.
///
/// # Safety
///
/// `out` must be null or point to at least the length that call returned, writable.
#[no_mangle]
pub unsafe extern "C" fn liq_copy(handle: u32, out: *mut u8) -> u32 {
    if out.is_null() {
        return STATUS_NULL_POINTER;
    }
    let Some(bytes) = crate::liquid::out_bytes(handle) else {
        return crate::STATUS_BAD_HANDLE;
    };
    // SAFETY: the caller promises room for the length the call returned, which is `bytes.len()`;
    // `bytes` is a fresh allocation.
    unsafe { std::ptr::copy_nonoverlapping(bytes.as_ptr(), out, bytes.len()) };
    STATUS_OK
}

/// Builds the surface of a frame record of `len` bytes at `ptr` (no world needed: a recorded frame
/// played back) and returns its length in bytes, or `u32::MAX` after recording the error; copy it
/// with [`liq_mesh_copy`].
///
/// # Safety
///
/// `ptr` must be null or point to `len` readable bytes.
#[no_mangle]
pub unsafe extern "C" fn liq_mesh(ptr: *const u8, len: u32) -> u32 {
    if ptr.is_null() {
        crate::set_error("liq_mesh: null pointer");
        return u32::MAX;
    }
    // SAFETY: non-null, and the caller promises `len` readable bytes; the slice does not outlive
    // this call.
    let bytes = unsafe { std::slice::from_raw_parts(ptr, len as usize) };
    crate::liquid::mesh(bytes).unwrap_or(u32::MAX)
}

/// Copies the surface [`liq_mesh`] built last to `out`. Returns 0, or 3 for a null `out`.
///
/// # Safety
///
/// `out` must be null or point to at least the length [`liq_mesh`] returned, writable.
#[no_mangle]
pub unsafe extern "C" fn liq_mesh_copy(out: *mut u8) -> u32 {
    if out.is_null() {
        return STATUS_NULL_POINTER;
    }
    let bytes = crate::liquid::mesh_bytes();
    // SAFETY: the caller promises room for the length `liq_mesh` returned, which is `bytes.len()`;
    // `bytes` is a fresh allocation.
    unsafe { std::ptr::copy_nonoverlapping(bytes.as_ptr(), out, bytes.len()) };
    STATUS_OK
}

// --- Smoke and steam (S6) ------------------------------------------------------------------------

/// S6: builds a gas world from `GAS1` bytes (`rt_sim::gas`). Returns its handle, or 0 after
/// recording the error (`rt_scene_error_len`, `rt_scene_error_copy`).
///
/// # Safety
///
/// `ptr` must be null or point to `len` readable bytes.
#[no_mangle]
pub unsafe extern "C" fn gas_new(ptr: *const u8, len: u32) -> u32 {
    if ptr.is_null() {
        crate::set_error("gas_new: null pointer");
        return 0;
    }
    // SAFETY: non-null, and the caller promises `len` readable bytes; the slice does not outlive
    // this call.
    let bytes = unsafe { std::slice::from_raw_parts(ptr, len as usize) };
    crate::gas::new(bytes)
}

/// Forgets a gas world. Returns 0, or 1 for a bad handle.
#[no_mangle]
pub extern "C" fn gas_free(handle: u32) -> u32 {
    if crate::gas::free(handle) {
        STATUS_OK
    } else {
        crate::STATUS_BAD_HANDLE
    }
}

/// Simulates `n` frames (at most 600 per call). Returns 0, or 1 for a bad handle.
#[no_mangle]
pub extern "C" fn gas_step(handle: u32, n: u32) -> u32 {
    if crate::gas::step(handle, n) {
        STATUS_OK
    } else {
        crate::STATUS_BAD_HANDLE
    }
}

/// Frames simulated (0 for a bad handle).
#[no_mangle]
pub extern "C" fn gas_frames(handle: u32) -> u32 {
    crate::gas::frames(handle).unwrap_or(0)
}

/// FNV-1a of the state (0 for a bad handle).
#[no_mangle]
pub extern "C" fn gas_hash(handle: u32) -> u32 {
    crate::gas::hash(handle).unwrap_or(0)
}

/// Takes the packed frame (`SMKF`) of the world as it is now and returns its length in bytes,
/// `u32::MAX` for a bad handle; copy it with [`gas_copy`].
#[no_mangle]
pub extern "C" fn gas_frame(handle: u32) -> u32 {
    crate::gas::frame(handle).unwrap_or(u32::MAX)
}

/// Copies what [`gas_frame`] took last to `out`. Returns 0, 1 for a bad handle, 3 for a null `out`.
///
/// # Safety
///
/// `out` must be null or point to at least the length that call returned, writable.
#[no_mangle]
pub unsafe extern "C" fn gas_copy(handle: u32, out: *mut u8) -> u32 {
    if out.is_null() {
        return STATUS_NULL_POINTER;
    }
    let Some(bytes) = crate::gas::out_bytes(handle) else {
        return crate::STATUS_BAD_HANDLE;
    };
    // SAFETY: the caller promises room for the length the call returned, which is `bytes.len()`;
    // `bytes` is a fresh allocation.
    unsafe { std::ptr::copy_nonoverlapping(bytes.as_ptr(), out, bytes.len()) };
    STATUS_OK
}
