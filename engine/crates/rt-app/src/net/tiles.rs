//! A tile of a still, rendered by itself and sent over the wire (phase Y13).
//!
//! [`render_tile`] is the engine's own loop over one tile (`render.rs`, `rt_cli::render_until`):
//! the exact passes first when they are wanted, the tile's edge pixels once, then every sample in
//! index order, each with its albedo for the guides. `rt-core` draws its random numbers from the
//! pixel and the sample index alone, so a tile has the same bits whichever computer renders it,
//! and whichever thread: this is what makes the parts of a network render match (tests/net.rs).
//!
//! The wire form of a batch of tiles ([`encode`], [`decode`]): `RNT1`, the number of tiles, then
//! for each its index in the image's tile grid, its film (`rgb`, `weight`, `alpha`, `lum2`) and,
//! with a pass mask, every plane of its pass film, each as a length and its `f32`/`u32` words,
//! little endian. [`decode`] takes only what the tile it asked for must hold: a wrong size is an
//! error, never a short or long read.

use rt_core::image::Film;
use rt_core::integrator::Prepared;
use rt_core::passes::PassFilm;
use rt_core::pixel_filter::EdgeMask;
use rt_core::render::{
    render_tile_albedo_edges, render_tile_exact, render_tile_paths, tile_grid, TileRect,
};
use rt_core::scene::Scene;
use rt_core::simd::Isa;

/// Edge of the square tiles (`rt_cli::TILE_SIZE`, `render.rs`).
pub const TILE_SIZE: u32 = 32;

/// What rendering a tile gives.
pub struct Tile {
    /// The tile's film with all its samples.
    pub film: Film,
    /// The passes of its mask, if one was asked for.
    pub passes: Option<PassFilm>,
    /// Rays cast.
    pub rays: u64,
}

/// The tiles of a `width × height` image.
pub fn grid(width: u32, height: u32) -> Vec<TileRect> {
    tile_grid(width, height, TILE_SIZE)
}

/// Renders `tile` with sample indices `0..samples` as the engine does (no caustics: the photon
/// maps belong to the whole image), with the passes of `mask` (0: none).
pub fn render_tile(
    scene: &Scene,
    prepared: &Prepared,
    tile: TileRect,
    samples: u32,
    mask: u32,
    isa: Isa,
) -> Tile {
    let mut film = Film::region(tile.x, tile.y, tile.w, tile.h);
    let mut passes = (mask != 0).then(|| PassFilm::region(tile.x, tile.y, tile.w, tile.h, mask));
    let mut rays = 0u64;
    if let Some(p) = passes.as_mut() {
        rays += render_tile_exact(scene, prepared, tile, p, isa);
    }
    let edges = EdgeMask::of(scene, prepared, tile, isa);
    rays += edges.rays();
    for sample in 0..samples {
        rays += render_tile_paths(
            scene,
            prepared,
            None,
            &edges,
            sample,
            &mut film,
            passes.as_mut(),
            isa,
        );
        if let Some(p) = passes.as_mut() {
            rays += render_tile_albedo_edges(scene, prepared, &edges, sample, p, isa);
        }
    }
    Tile { film, passes, rays }
}

fn put_f32(out: &mut Vec<u8>, v: &[f32]) {
    out.extend_from_slice(&(v.len() as u32).to_le_bytes());
    for x in v {
        out.extend_from_slice(&x.to_le_bytes());
    }
}

fn put_u32(out: &mut Vec<u8>, v: &[u32]) {
    out.extend_from_slice(&(v.len() as u32).to_le_bytes());
    for x in v {
        out.extend_from_slice(&x.to_le_bytes());
    }
}

fn f32_planes(p: &PassFilm) -> Vec<&Vec<f32>> {
    let mut v = vec![
        &p.albedo,
        &p.albedo_weight,
        &p.normal,
        &p.depth,
        &p.coc,
        &p.alpha,
        &p.alpha_weight,
        &p.shadow,
        &p.shadow_weight,
        &p.reflection,
        &p.path_weight,
    ];
    v.extend(p.lights.iter());
    v
}

fn f32_planes_mut(p: &mut PassFilm) -> Vec<&mut Vec<f32>> {
    let mut v = vec![
        &mut p.albedo,
        &mut p.albedo_weight,
        &mut p.normal,
        &mut p.depth,
        &mut p.coc,
        &mut p.alpha,
        &mut p.alpha_weight,
        &mut p.shadow,
        &mut p.shadow_weight,
        &mut p.reflection,
        &mut p.path_weight,
    ];
    v.extend(p.lights.iter_mut());
    v
}

/// The wire form of rendered tiles: `(index in the grid, tile)` for each.
pub fn encode(tiles: &[(usize, &Tile)]) -> Vec<u8> {
    let mut out = b"RNT1".to_vec();
    out.extend_from_slice(&(tiles.len() as u32).to_le_bytes());
    for (index, t) in tiles {
        out.extend_from_slice(&(*index as u32).to_le_bytes());
        put_f32(&mut out, &t.film.rgb);
        put_f32(&mut out, &t.film.weight);
        put_f32(&mut out, &t.film.alpha);
        put_f32(&mut out, &t.film.lum2);
        match &t.passes {
            Some(p) => {
                out.push(1);
                for plane in f32_planes(p) {
                    put_f32(&mut out, plane);
                }
                put_u32(&mut out, &p.part_id);
                put_u32(&mut out, &p.material_id);
            }
            None => out.push(0),
        }
    }
    out
}

struct Reader<'a> {
    bytes: &'a [u8],
    at: usize,
}

impl Reader<'_> {
    fn take(&mut self, n: usize) -> Result<&[u8], String> {
        let end = self.at.checked_add(n).filter(|e| *e <= self.bytes.len());
        let end = end.ok_or("the answer is cut short")?;
        let part = &self.bytes[self.at..end];
        self.at = end;
        Ok(part)
    }

    fn u32(&mut self) -> Result<u32, String> {
        let b = self.take(4)?;
        Ok(u32::from_le_bytes([b[0], b[1], b[2], b[3]]))
    }

    /// A plane of exactly `len` words.
    fn f32s(&mut self, into: &mut [f32]) -> Result<(), String> {
        if self.u32()? as usize != into.len() {
            return Err("a plane has the wrong size".into());
        }
        let b = self.take(into.len() * 4)?;
        for (x, c) in into.iter_mut().zip(b.chunks_exact(4)) {
            *x = f32::from_le_bytes([c[0], c[1], c[2], c[3]]);
        }
        Ok(())
    }

    fn u32s(&mut self, into: &mut [u32]) -> Result<(), String> {
        if self.u32()? as usize != into.len() {
            return Err("a plane has the wrong size".into());
        }
        let b = self.take(into.len() * 4)?;
        for (x, c) in into.iter_mut().zip(b.chunks_exact(4)) {
            *x = u32::from_le_bytes([c[0], c[1], c[2], c[3]]);
        }
        Ok(())
    }
}

/// Reads the tiles `wanted` (index, rectangle), in that order, rendered with the passes of `mask`.
pub fn decode(
    bytes: &[u8],
    wanted: &[(usize, TileRect)],
    mask: u32,
) -> Result<Vec<(usize, Tile)>, String> {
    let mut r = Reader { bytes, at: 0 };
    if r.take(4)? != b"RNT1" {
        return Err("not a tile answer".into());
    }
    if r.u32()? as usize != wanted.len() {
        return Err("the answer has other tiles than asked".into());
    }
    let mut out = Vec::with_capacity(wanted.len());
    for &(index, rect) in wanted {
        if r.u32()? as usize != index {
            return Err("the answer has other tiles than asked".into());
        }
        let mut film = Film::region(rect.x, rect.y, rect.w, rect.h);
        r.f32s(&mut film.rgb)?;
        r.f32s(&mut film.weight)?;
        r.f32s(&mut film.alpha)?;
        r.f32s(&mut film.lum2)?;
        let passes = match r.take(1)?[0] {
            0 => None,
            1 if mask != 0 => {
                let mut p = PassFilm::region(rect.x, rect.y, rect.w, rect.h, mask);
                for plane in f32_planes_mut(&mut p) {
                    r.f32s(plane)?;
                }
                r.u32s(&mut p.part_id)?;
                r.u32s(&mut p.material_id)?;
                Some(p)
            }
            _ => return Err("the answer has other passes than asked".into()),
        };
        if (mask != 0) != passes.is_some() {
            return Err("the answer has other passes than asked".into());
        }
        out.push((
            index,
            Tile {
                film,
                passes,
                rays: 0,
            },
        ));
    }
    if r.at != bytes.len() {
        return Err("the answer is longer than asked".into());
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use rt_core::passes::{PASS_ALBEDO, PASS_DEPTH, PASS_NORMAL};

    fn scene() -> Scene {
        let mut s = rt_core::example::scene();
        s.render.width = 40;
        s.render.height = 36;
        s
    }

    #[test]
    fn tiles_cover_the_image_in_rows() {
        let g = grid(70, 40);
        assert_eq!(g.len(), 3 * 2);
        assert_eq!(
            g[0],
            TileRect {
                x: 0,
                y: 0,
                w: 32,
                h: 32
            }
        );
        assert_eq!(
            g[2],
            TileRect {
                x: 64,
                y: 0,
                w: 6,
                h: 32
            }
        );
        assert_eq!(
            g[5],
            TileRect {
                x: 64,
                y: 32,
                w: 6,
                h: 8
            }
        );
    }

    #[test]
    fn a_tile_survives_the_wire_bit_for_bit_with_and_without_passes() {
        let scene = scene();
        let prepared = Prepared::new(&scene);
        let g = grid(scene.render.width, scene.render.height);
        for mask in [0, PASS_ALBEDO | PASS_NORMAL | PASS_DEPTH] {
            let a = render_tile(&scene, &prepared, g[1], 3, mask, Isa::Scalar);
            let b = render_tile(&scene, &prepared, g[3], 3, mask, Isa::Scalar);
            let wire = encode(&[(1, &a), (3, &b)]);
            let back = decode(&wire, &[(1, g[1]), (3, g[3])], mask).unwrap();
            assert_eq!(back.len(), 2);
            assert_eq!(back[0].1.film, a.film);
            assert_eq!(back[1].1.film, b.film);
            assert_eq!(back[0].1.passes, a.passes);
            assert_eq!(back[1].1.passes, b.passes);
            assert_eq!(a.passes.is_some(), mask != 0);
        }
    }

    #[test]
    fn a_wrong_answer_is_an_error() {
        let scene = scene();
        let prepared = Prepared::new(&scene);
        let g = grid(scene.render.width, scene.render.height);
        let a = render_tile(&scene, &prepared, g[0], 1, 0, Isa::Scalar);
        let wire = encode(&[(0, &a)]);
        let want = [(0, g[0])];
        assert!(decode(&wire, &want, 0).is_ok());
        assert!(decode(&wire[..wire.len() - 1], &want, 0).is_err());
        let mut long = wire.clone();
        long.push(0);
        assert!(decode(&long, &want, 0).is_err());
        assert!(decode(&wire, &[(1, g[0])], 0).is_err(), "another index");
        assert!(decode(&wire, &[(0, g[1])], 0).is_err(), "another size");
        assert!(decode(&wire, &want, PASS_DEPTH).is_err(), "passes not sent");
        assert!(decode(b"XXXX", &want, 0).is_err());
    }
}
