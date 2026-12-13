//! A gas for smoke and steam (phase S6): Stam's stable fluids, written from the paper.
//!
//! The solver follows J. Stam, "Stable Fluids" (SIGGRAPH 1999) and its game-sized variant (GDC
//! 2003), on a staggered (MAC) grid of cubic cells so that the projection is exact for the
//! cells: **forces** (buoyancy from temperature and the weight of the smoke, vorticity
//! confinement), **semi-Lagrangian advection** of the velocity (a second-order backtrace), a
//! **pressure projection** (a fixed number of Jacobi passes, warm-started from the last step's
//! pressure) and the advection of the density and the temperature with the projected velocity.
//! Buoyancy and vorticity confinement are the model of R. Fedkiw, J. Stam and H. W. Jensen,
//! "Visual Simulation of Smoke" (SIGGRAPH 2001) [FSJ01]: `f = (-κ ρ + α (T - T_amb)) ẑ` and
//! `f = ε h (N × ω)` with `ω = ∇ × u` and `N = ∇|ω| / |∇|ω||`.
//!
//! **Boundaries.** The floor and the four walls of the box are solid (the normal velocity is
//! zero there); the top is open (the pressure is zero beyond it), so the plume leaves instead
//! of piling up under a lid. No geometry of the scene is a boundary: the source stands where
//! the part is, and the smoke does not collide with it.
//!
//! **Determinism.** Every kernel is a pure function of the state before it and writes one
//! array: the same inputs give the same grid bit for bit on any architecture, and the work may
//! be split in slabs of `z` over any number of threads without changing a bit (each cell is
//! computed by the same instructions whoever runs them). Only `f32` IEEE `+ - * /`, `sqrt`,
//! `floor`, `min`, `max` and `abs` are used, the sources' randomness is the engine's counter hash
//! (`mix64(seed ^ …)`), and the order of every sum is fixed.
//!
//! **Output.** The density is clamped to `0..=1` (the source writes 1 at most and advection
//! never raises a maximum) and stored in one byte as `round(255 sqrt(d))`: a square-root
//! curve, so that thin steam keeps its precision. A frame is packed in bricks of 8 × 8 × 8
//! voxels that skip the empty ones ([`pack_frame`], [`unpack_frame`]): the form the project
//! stores and the `SMOK` section of the RSB carries.

use crate::rng::mix64;

/// Largest grid edge, in cells.
pub const MAX_RES: u32 = 192;
/// Smallest grid edge, in cells.
pub const MIN_RES: u32 = 8;
/// The side of a brick of the packed frame and of the renderer's majorant grid, in voxels.
pub const BRICK: usize = 8;
/// Bytes of the encoded [`GasParams`] (`GAS1`).
pub const GAS_BYTES: usize = 4 + 4 * 25;
/// The magic of an encoded [`GasParams`].
pub const GAS_MAGIC: [u8; 4] = *b"GAS1";
/// The magic of a packed frame.
pub const FRAME_MAGIC: [u8; 4] = *b"SMKF";

/// What a gas world is built from. Every field is a number the page chooses; the encoded form
/// ([`GasParams::encode`]) is what crosses to the engine.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct GasParams {
    /// Cells along each edge of the cubic box (`MIN_RES..=MAX_RES`).
    pub res: u32,
    /// The box's edge, millimetres.
    pub size_mm: f32,
    /// Seed of the source's randomness.
    pub seed: u32,
    /// Frames per second of the recording.
    pub fps: f32,
    /// Simulation steps per frame (1..=8).
    pub substeps: u32,
    /// Jacobi passes of the projection.
    pub jacobi: u32,
    /// Where the source is, as fractions of the box (x, y) and millimetres above its floor (z).
    pub source_x: f32,
    /// See [`GasParams::source_x`].
    pub source_y: f32,
    /// See [`GasParams::source_x`].
    pub source_z_mm: f32,
    /// The source's radius, millimetres (a disc; under one cell it is a point of one cell).
    pub source_radius_mm: f32,
    /// Density the source holds, 0..=1.
    pub source_density: f32,
    /// Temperature the source holds, 0..=1.
    pub source_temperature: f32,
    /// Upward speed the source pushes with, m/s.
    pub source_speed: f32,
    /// How much the source's density breaks up from step to step, 0..=1.
    pub source_noise: f32,
    /// Sideways speed the source's hashed jitter adds, m/s (the page ties it to the swirl).
    pub jitter: f32,
    /// Lift of heat, `α`, m/s² for a temperature of 1.
    pub lift: f32,
    /// Sinking weight of the smoke, `κ`, m/s² for a density of 1.
    pub weight: f32,
    /// Vorticity confinement strength, `ε` (0: none).
    pub swirl: f32,
    /// Density lost per second (the fraction `1 - exp(-fade dt)` each step).
    pub fade: f32,
    /// Temperature lost per second.
    pub cooling: f32,
    /// Velocity damped per second.
    pub drag: f32,
    /// A steady breeze along x and y, m/s, that the source is advected by (0: none).
    pub breeze_x: f32,
    /// See [`GasParams::breeze_x`].
    pub breeze_y: f32,
    /// Threads the slabs may use (1: none; the wasm build always runs 1).
    pub threads: u32,
}

impl Default for GasParams {
    fn default() -> GasParams {
        GasParams {
            res: 64,
            size_mm: 300.0,
            seed: 1,
            fps: 24.0,
            substeps: 1,
            jacobi: 40,
            source_x: 0.5,
            source_y: 0.5,
            source_z_mm: 12.0,
            source_radius_mm: 30.0,
            source_density: 1.0,
            source_temperature: 1.0,
            source_speed: 0.3,
            source_noise: 0.5,
            jitter: 0.05,
            lift: 4.0,
            weight: 0.2,
            swirl: 4.0,
            fade: 0.4,
            cooling: 0.8,
            drag: 0.05,
            breeze_x: 0.0,
            breeze_y: 0.0,
            threads: 1,
        }
    }
}

/// Why a [`GasParams`] was refused.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum GasError {
    /// Not `GAS1` or too short.
    Bytes,
    /// A field is not finite or out of its range (its name).
    Field(&'static str),
}

impl std::fmt::Display for GasError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            GasError::Bytes => write!(f, "not a GAS1 block"),
            GasError::Field(name) => write!(f, "GAS1: {name} is out of range"),
        }
    }
}

impl GasParams {
    /// The block `GAS1`: the magic, then every field as four little-endian bytes in the order of
    /// the struct (`res`, `size_mm`, `seed`, `fps`, `substeps`, `jacobi`, …).
    pub fn encode(&self) -> Vec<u8> {
        let mut out = Vec::with_capacity(GAS_BYTES);
        out.extend_from_slice(&GAS_MAGIC);
        let words = self.words();
        for w in words {
            out.extend_from_slice(&w.to_le_bytes());
        }
        out
    }

    fn words(&self) -> [u32; 25] {
        [
            self.res,
            self.size_mm.to_bits(),
            self.seed,
            self.fps.to_bits(),
            self.substeps,
            self.jacobi,
            self.source_x.to_bits(),
            self.source_y.to_bits(),
            self.source_z_mm.to_bits(),
            self.source_radius_mm.to_bits(),
            self.source_density.to_bits(),
            self.source_temperature.to_bits(),
            self.source_speed.to_bits(),
            self.source_noise.to_bits(),
            self.jitter.to_bits(),
            self.lift.to_bits(),
            self.weight.to_bits(),
            self.swirl.to_bits(),
            self.fade.to_bits(),
            self.cooling.to_bits(),
            self.drag.to_bits(),
            self.breeze_x.to_bits(),
            self.breeze_y.to_bits(),
            self.threads,
            0,
        ]
    }

    /// Reads a `GAS1` block and checks every field is in range.
    pub fn decode(bytes: &[u8]) -> Result<GasParams, GasError> {
        if bytes.len() < GAS_BYTES || bytes[..4] != GAS_MAGIC {
            return Err(GasError::Bytes);
        }
        let w = |i: usize| u32::from_le_bytes(bytes[4 + 4 * i..8 + 4 * i].try_into().unwrap());
        let f = |i: usize| f32::from_bits(w(i));
        let p = GasParams {
            res: w(0),
            size_mm: f(1),
            seed: w(2),
            fps: f(3),
            substeps: w(4),
            jacobi: w(5),
            source_x: f(6),
            source_y: f(7),
            source_z_mm: f(8),
            source_radius_mm: f(9),
            source_density: f(10),
            source_temperature: f(11),
            source_speed: f(12),
            source_noise: f(13),
            jitter: f(14),
            lift: f(15),
            weight: f(16),
            swirl: f(17),
            fade: f(18),
            cooling: f(19),
            drag: f(20),
            breeze_x: f(21),
            breeze_y: f(22),
            threads: w(23),
        };
        p.check()?;
        Ok(p)
    }

    /// Every number finite and inside what the solver is stable and sensible for.
    pub fn check(&self) -> Result<(), GasError> {
        let finite = |name: &'static str, v: f32, lo: f32, hi: f32| {
            if v.is_finite() && v >= lo && v <= hi {
                Ok(())
            } else {
                Err(GasError::Field(name))
            }
        };
        if !(MIN_RES..=MAX_RES).contains(&self.res) {
            return Err(GasError::Field("res"));
        }
        if !(1..=8).contains(&self.substeps) {
            return Err(GasError::Field("substeps"));
        }
        if self.jacobi > 400 {
            return Err(GasError::Field("jacobi"));
        }
        finite("size_mm", self.size_mm, 1.0, 100_000.0)?;
        finite("fps", self.fps, 1.0, 240.0)?;
        finite("source_x", self.source_x, 0.0, 1.0)?;
        finite("source_y", self.source_y, 0.0, 1.0)?;
        finite("source_z_mm", self.source_z_mm, 0.0, 100_000.0)?;
        finite("source_radius_mm", self.source_radius_mm, 0.0, 100_000.0)?;
        finite("source_density", self.source_density, 0.0, 1.0)?;
        finite("source_temperature", self.source_temperature, 0.0, 1.0)?;
        finite("source_speed", self.source_speed, 0.0, 50.0)?;
        finite("source_noise", self.source_noise, 0.0, 1.0)?;
        finite("jitter", self.jitter, 0.0, 50.0)?;
        finite("lift", self.lift, -100.0, 100.0)?;
        finite("weight", self.weight, -100.0, 100.0)?;
        finite("swirl", self.swirl, 0.0, 100.0)?;
        finite("fade", self.fade, 0.0, 1000.0)?;
        finite("cooling", self.cooling, 0.0, 1000.0)?;
        finite("drag", self.drag, 0.0, 1000.0)?;
        finite("breeze_x", self.breeze_x, -50.0, 50.0)?;
        finite("breeze_y", self.breeze_y, -50.0, 50.0)?;
        Ok(())
    }
}

/// The decoded form of a packed frame: its dimensions and the bytes of the density, `x` fastest.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Frame {
    /// Voxels along x, y and z.
    pub dims: [usize; 3],
    /// `round(255 sqrt(d))` per voxel.
    pub voxels: Vec<u8>,
}

/// The density of a stored byte: `(v / 255)²`, worked out from the byte alone so that every
/// reader (the engine, the page, the card) tables the same 256 numbers.
pub fn decode_density(v: u8) -> f32 {
    let s = f32::from(v) * (1.0 / 255.0);
    s * s
}

/// The byte of a density: `round(255 sqrt(clamp(d, 0, 1)))`.
pub fn encode_density(d: f32) -> u8 {
    let d = if d > 0.0 { d.min(1.0) } else { 0.0 };
    (d.sqrt() * 255.0 + 0.5).floor().min(255.0) as u8
}

fn brick_counts(dims: [usize; 3]) -> [usize; 3] {
    [
        dims[0].div_ceil(BRICK),
        dims[1].div_ceil(BRICK),
        dims[2].div_ceil(BRICK),
    ]
}

/// Packs a frame: `SMKF`, `u32 nx ny nz`, a bitmap with a bit for every brick (set: stored), the
/// stored bricks (512 bytes each, in brick order, x fastest; voxels beyond the grid are zero).
pub fn pack_frame(dims: [usize; 3], voxels: &[u8]) -> Vec<u8> {
    assert_eq!(voxels.len(), dims[0] * dims[1] * dims[2]);
    let b = brick_counts(dims);
    let n = b[0] * b[1] * b[2];
    let mut bitmap = vec![0u8; n.div_ceil(8)];
    let mut bricks: Vec<u8> = Vec::new();
    for bz in 0..b[2] {
        for by in 0..b[1] {
            for bx in 0..b[0] {
                let mut brick = [0u8; BRICK * BRICK * BRICK];
                let mut any = false;
                for z in 0..BRICK {
                    for y in 0..BRICK {
                        for x in 0..BRICK {
                            let (gx, gy, gz) = (bx * BRICK + x, by * BRICK + y, bz * BRICK + z);
                            if gx < dims[0] && gy < dims[1] && gz < dims[2] {
                                let v = voxels[gx + dims[0] * (gy + dims[1] * gz)];
                                brick[x + BRICK * (y + BRICK * z)] = v;
                                any |= v != 0;
                            }
                        }
                    }
                }
                if any {
                    let i = bx + b[0] * (by + b[1] * bz);
                    bitmap[i / 8] |= 1 << (i % 8);
                    bricks.extend_from_slice(&brick);
                }
            }
        }
    }
    let mut out = Vec::with_capacity(16 + bitmap.len() + bricks.len());
    out.extend_from_slice(&FRAME_MAGIC);
    for d in dims {
        out.extend_from_slice(&(d as u32).to_le_bytes());
    }
    out.extend_from_slice(&bitmap);
    out.extend_from_slice(&bricks);
    out
}

/// The number of bytes a packed frame has, read from its head and bitmap, or `None` when the
/// bytes are too short or not a frame (so a cache of several frames can be cut without decoding).
pub fn frame_len(bytes: &[u8]) -> Option<usize> {
    let dims = frame_dims(bytes)?;
    let b = brick_counts(dims);
    let n = b[0] * b[1] * b[2];
    let head = 16 + n.div_ceil(8);
    let bitmap = bytes.get(16..head)?;
    let stored: usize = bitmap.iter().map(|v| v.count_ones() as usize).sum();
    let len = head + stored * BRICK * BRICK * BRICK;
    (bytes.len() >= len).then_some(len)
}

/// The dimensions in a packed frame's head (each 1..=[`MAX_RES`]).
pub fn frame_dims(bytes: &[u8]) -> Option<[usize; 3]> {
    if bytes.len() < 16 || bytes[..4] != FRAME_MAGIC {
        return None;
    }
    let mut dims = [0usize; 3];
    for (k, d) in dims.iter_mut().enumerate() {
        *d = u32::from_le_bytes(bytes[4 + 4 * k..8 + 4 * k].try_into().ok()?) as usize;
        if !(1..=MAX_RES as usize).contains(d) {
            return None;
        }
    }
    Some(dims)
}

/// Unpacks a frame made by [`pack_frame`]; `None` when the bytes are not one or are cut short.
pub fn unpack_frame(bytes: &[u8]) -> Option<Frame> {
    let dims = frame_dims(bytes)?;
    let len = frame_len(bytes)?;
    let b = brick_counts(dims);
    let n = b[0] * b[1] * b[2];
    let head = 16 + n.div_ceil(8);
    let mut voxels = vec![0u8; dims[0] * dims[1] * dims[2]];
    let mut at = head;
    for bz in 0..b[2] {
        for by in 0..b[1] {
            for bx in 0..b[0] {
                let i = bx + b[0] * (by + b[1] * bz);
                if bytes[16 + i / 8] & (1 << (i % 8)) == 0 {
                    continue;
                }
                let brick = &bytes[at..at + BRICK * BRICK * BRICK];
                at += BRICK * BRICK * BRICK;
                for z in 0..BRICK {
                    for y in 0..BRICK {
                        for x in 0..BRICK {
                            let (gx, gy, gz) = (bx * BRICK + x, by * BRICK + y, bz * BRICK + z);
                            if gx < dims[0] && gy < dims[1] && gz < dims[2] {
                                voxels[gx + dims[0] * (gy + dims[1] * gz)] =
                                    brick[x + BRICK * (y + BRICK * z)];
                            }
                        }
                    }
                }
            }
        }
    }
    debug_assert_eq!(at, len);
    Some(Frame { dims, voxels })
}

// ------------------------------------------------------------------------------------------
// The kernels.

/// The threads a pass may use: what was asked for, and one in WebAssembly, where there are none to spawn
/// (the bits are the same with any number).
fn workers(threads: usize) -> usize {
    if cfg!(target_arch = "wasm32") {
        1
    } else {
        threads
    }
}

/// Fills `out` (a `dx × dy × dz` array, x fastest) with `f(x, y, z)`, the slabs of `z` split
/// over `threads`. Each cell is written once by one thread: the result never depends on them.
fn par_fill<F>(threads: usize, dims: [usize; 3], out: &mut [f32], f: F)
where
    F: Fn(usize, usize, usize) -> f32 + Sync,
{
    let plane = dims[0] * dims[1];
    let t = workers(threads).clamp(1, dims[2].max(1));
    let run = |z0: usize, chunk: &mut [f32]| {
        for (k, slab) in chunk.chunks_mut(plane).enumerate() {
            let z = z0 + k;
            for y in 0..dims[1] {
                for x in 0..dims[0] {
                    slab[x + dims[0] * y] = f(x, y, z);
                }
            }
        }
    };
    if t == 1 {
        run(0, out);
        return;
    }
    let per = dims[2].div_ceil(t);
    let f = &run;
    std::thread::scope(|s| {
        for (c, chunk) in out.chunks_mut(per * plane).enumerate() {
            s.spawn(move || f(c * per, chunk));
        }
    });
}

#[inline]
fn at(dims: [usize; 3], x: usize, y: usize, z: usize) -> usize {
    x + dims[0] * (y + dims[1] * z)
}

/// Trilinear sample of an array at grid coordinates, clamped to its edges.
#[inline]
fn sample(data: &[f32], dims: [usize; 3], gx: f32, gy: f32, gz: f32) -> f32 {
    let clampc = |g: f32, d: usize| {
        let top = (d - 1) as f32;
        if g > 0.0 {
            g.min(top)
        } else {
            0.0
        }
    };
    let (gx, gy, gz) = (
        clampc(gx, dims[0]),
        clampc(gy, dims[1]),
        clampc(gz, dims[2]),
    );
    let (x0, y0, z0) = (gx.floor(), gy.floor(), gz.floor());
    let (fx, fy, fz) = (gx - x0, gy - y0, gz - z0);
    let (x0, y0, z0) = (x0 as usize, y0 as usize, z0 as usize);
    let (x1, y1, z1) = (
        (x0 + 1).min(dims[0] - 1),
        (y0 + 1).min(dims[1] - 1),
        (z0 + 1).min(dims[2] - 1),
    );
    let c = |x, y, z| data[at(dims, x, y, z)];
    let a = c(x0, y0, z0) + (c(x1, y0, z0) - c(x0, y0, z0)) * fx;
    let b = c(x0, y1, z0) + (c(x1, y1, z0) - c(x0, y1, z0)) * fx;
    let cc = c(x0, y0, z1) + (c(x1, y0, z1) - c(x0, y0, z1)) * fx;
    let d = c(x0, y1, z1) + (c(x1, y1, z1) - c(x0, y1, z1)) * fx;
    let e = a + (b - a) * fy;
    let g = cc + (d - cc) * fy;
    e + (g - e) * fz
}

/// One Jacobi pass of the pressure equation `∇²q = div` over the `n³` cells: the walls are solid
/// (no neighbour there), the cell above the top is the open air (`q = 0`, still a neighbour).
/// The sum of the neighbours is taken in the order x-, x+, y-, y+, z-, z+ in every cell.
fn jacobi_pass(threads: usize, n: usize, q: &[f32], div: &[f32], h2: f32, out: &mut [f32]) {
    let plane = n * n;
    let run = |z0: usize, chunk: &mut [f32]| {
        for (k, slab) in chunk.chunks_mut(plane).enumerate() {
            let z = z0 + k;
            for y in 0..n {
                let row = z * plane + y * n;
                let mut diag_row = 1.0f32;
                if y > 0 {
                    diag_row += 1.0;
                }
                if y + 1 < n {
                    diag_row += 1.0;
                }
                if z > 0 {
                    diag_row += 1.0;
                }
                // (`diag_row` starts at 1: the cell above always counts, a neighbour or the
                // open air over the top.)
                for x in 0..n {
                    let i = row + x;
                    let mut sum = 0.0f32;
                    let mut diag = diag_row;
                    if x > 0 {
                        sum += q[i - 1];
                        diag += 1.0;
                    }
                    if x + 1 < n {
                        sum += q[i + 1];
                        diag += 1.0;
                    }
                    if y > 0 {
                        sum += q[i - n];
                    }
                    if y + 1 < n {
                        sum += q[i + n];
                    }
                    if z > 0 {
                        sum += q[i - plane];
                    }
                    if z + 1 < n {
                        sum += q[i + plane];
                    }
                    slab[y * n + x] = (sum - h2 * div[i]) / diag;
                }
            }
        }
    };
    let t = workers(threads).clamp(1, n.max(1));
    if t == 1 {
        run(0, out);
        return;
    }
    let per = n.div_ceil(t);
    let f = &run;
    std::thread::scope(|s| {
        for (c, chunk) in out.chunks_mut(per * plane).enumerate() {
            s.spawn(move || f(c * per, chunk));
        }
    });
}

/// A gas world: the state of the box between two steps.
#[derive(Clone, Debug)]
pub struct GasWorld {
    p: GasParams,
    n: usize,
    h: f32,
    dims_u: [usize; 3],
    dims_v: [usize; 3],
    dims_w: [usize; 3],
    dims_c: [usize; 3],
    u: Vec<f32>,
    v: Vec<f32>,
    w: Vec<f32>,
    density: Vec<f32>,
    temperature: Vec<f32>,
    pressure: Vec<f32>,
    steps: u64,
}

impl GasWorld {
    /// An empty box (no smoke, no motion) for `params`, which must pass [`GasParams::check`].
    pub fn new(params: &GasParams) -> GasWorld {
        let n = params.res as usize;
        let dims_c = [n, n, n];
        let dims_u = [n + 1, n, n];
        let dims_v = [n, n + 1, n];
        let dims_w = [n, n, n + 1];
        let count = |d: [usize; 3]| d[0] * d[1] * d[2];
        GasWorld {
            p: *params,
            n,
            h: params.size_mm * 0.001 / n as f32,
            dims_u,
            dims_v,
            dims_w,
            dims_c,
            u: vec![0.0; count(dims_u)],
            v: vec![0.0; count(dims_v)],
            w: vec![0.0; count(dims_w)],
            density: vec![0.0; count(dims_c)],
            temperature: vec![0.0; count(dims_c)],
            pressure: vec![0.0; count(dims_c)],
            steps: 0,
        }
    }

    /// The parameters it was built with.
    pub fn params(&self) -> &GasParams {
        &self.p
    }

    /// The edge of a cell, metres.
    pub fn cell(&self) -> f32 {
        self.h
    }

    /// Steps taken so far.
    pub fn steps(&self) -> u64 {
        self.steps
    }

    /// The time step, seconds.
    pub fn dt(&self) -> f32 {
        1.0 / (self.p.fps * self.p.substeps as f32)
    }

    fn threads(&self) -> usize {
        self.p.threads.max(1) as usize
    }

    /// The source's footprint weight at cell `(x, y, z)`: 1 in the middle of its disc, falling to
    /// 0 at its rim, and over two cells above its height.
    fn source_weight(&self, x: usize, y: usize, z: usize) -> f32 {
        let n = self.n as f32;
        let cx = self.p.source_x * n;
        let cy = self.p.source_y * n;
        let cz = self.p.source_z_mm * 0.001 / self.h;
        let r = (self.p.source_radius_mm * 0.001 / self.h).max(1.0);
        let (dx, dy) = (x as f32 + 0.5 - cx, y as f32 + 0.5 - cy);
        let dz = (z as f32 + 0.5 - cz).abs();
        if dz > 1.0 {
            return 0.0;
        }
        let q = (dx * dx + dy * dy).sqrt() / r;
        if q >= 1.0 {
            return 0.0;
        }
        let s = 1.0 - q;
        // Smooth falloff towards the rim, and across the two layers.
        s * s * (3.0 - 2.0 * s) * (1.0 - 0.5 * dz)
    }

    /// The random factor of the source at a cell for this step: a hash of the seed, the cell and
    /// the step's block of three.
    fn source_noise(&self, x: usize, y: usize, z: usize, salt: u64) -> f32 {
        let key = (self.p.seed as u64) << 32
            ^ ((x as u64) | (y as u64) << 10 | (z as u64) << 20)
            ^ (self.steps / 3 + salt).wrapping_mul(0x9E37_79B9_7F4A_7C15);
        (mix64(key) >> 40) as f32 * (1.0 / 16_777_216.0)
    }

    fn add_source(&mut self) {
        let n = self.n;
        let noise = self.p.source_noise;
        for z in 0..n {
            for y in 0..n {
                for x in 0..n {
                    let s = self.source_weight(x, y, z);
                    if s <= 0.0 {
                        continue;
                    }
                    let i = at(self.dims_c, x, y, z);
                    let r = self.source_noise(x, y, z, 0);
                    let d = self.p.source_density * s * (1.0 - noise * r);
                    if d > self.density[i] {
                        self.density[i] = d;
                    }
                    let t = self.p.source_temperature * s;
                    if t > self.temperature[i] {
                        self.temperature[i] = t;
                    }
                    // The push: the vertical face under the cell, and a hashed sideways jitter.
                    let up = self.p.source_speed * s;
                    let j = at(self.dims_w, x, y, z);
                    if up > self.w[j] {
                        self.w[j] = up;
                    }
                    if self.p.jitter > 0.0 {
                        let a = (self.source_noise(x, y, z, 1) - 0.5) * 2.0;
                        let b = (self.source_noise(x, y, z, 2) - 0.5) * 2.0;
                        if x > 0 {
                            self.u[at(self.dims_u, x, y, z)] += a * self.p.jitter * s;
                        }
                        if y > 0 {
                            self.v[at(self.dims_v, x, y, z)] += b * self.p.jitter * s;
                        }
                    }
                }
            }
        }
    }

    /// Buoyancy on the vertical faces and the breeze: `w += dt (α T - κ ρ)`.
    fn buoyancy(&mut self, dt: f32) {
        let (n, dc, dw) = (self.n, self.dims_c, self.dims_w);
        let (lift, weight) = (self.p.lift, self.p.weight);
        let (rho, temp) = (&self.density, &self.temperature);
        let old = self.w.clone();
        let mut next = old;
        par_fill(self.threads(), dw, &mut next, |x, y, z| {
            let cell = |k: usize| {
                let i = at(dc, x, y, k);
                lift * temp[i] - weight * rho[i]
            };
            let f = if z == 0 {
                0.0
            } else if z == n {
                cell(n - 1)
            } else {
                0.5 * (cell(z - 1) + cell(z))
            };
            // Nothing pushes the floor.
            if z == 0 {
                0.0
            } else {
                self.w[at(dw, x, y, z)] + dt * f
            }
        });
        self.w = next;
    }

    /// The velocity at the centre of every cell.
    fn centred(&self) -> [Vec<f32>; 3] {
        let n = self.n;
        let mut c = [
            vec![0.0; n * n * n],
            vec![0.0; n * n * n],
            vec![0.0; n * n * n],
        ];
        let (du, dv, dw) = (self.dims_u, self.dims_v, self.dims_w);
        let (u, v, w) = (&self.u, &self.v, &self.w);
        let [cx, cy, cz] = &mut c;
        let dc = self.dims_c;
        par_fill(self.threads(), dc, cx, |x, y, z| {
            0.5 * (u[at(du, x, y, z)] + u[at(du, x + 1, y, z)])
        });
        par_fill(self.threads(), dc, cy, |x, y, z| {
            0.5 * (v[at(dv, x, y, z)] + v[at(dv, x, y + 1, z)])
        });
        par_fill(self.threads(), dc, cz, |x, y, z| {
            0.5 * (w[at(dw, x, y, z)] + w[at(dw, x, y, z + 1)])
        });
        c
    }

    /// The curl of the cell-centred velocity (central differences, one-sided at the walls).
    fn curl_field(&self, c: &[Vec<f32>; 3]) -> [Vec<f32>; 3] {
        let n = self.n;
        let dc = self.dims_c;
        let inv = 1.0 / self.h;
        let mut out = [
            vec![0.0; n * n * n],
            vec![0.0; n * n * n],
            vec![0.0; n * n * n],
        ];
        // d/dk of component `comp` along axis `axis` at (x, y, z).
        let diff = |comp: &Vec<f32>, axis: usize, x: usize, y: usize, z: usize| {
            let p = [x, y, z];
            let lo = if p[axis] > 0 { p[axis] - 1 } else { 0 };
            let hi = if p[axis] + 1 < n { p[axis] + 1 } else { n - 1 };
            let mut a = p;
            let mut b = p;
            a[axis] = lo;
            b[axis] = hi;
            let span = (hi - lo) as f32;
            (comp[at(dc, b[0], b[1], b[2])] - comp[at(dc, a[0], a[1], a[2])]) * inv / span
        };
        let [ox, oy, oz] = &mut out;
        par_fill(self.threads(), dc, ox, |x, y, z| {
            diff(&c[2], 1, x, y, z) - diff(&c[1], 2, x, y, z)
        });
        par_fill(self.threads(), dc, oy, |x, y, z| {
            diff(&c[0], 2, x, y, z) - diff(&c[2], 0, x, y, z)
        });
        par_fill(self.threads(), dc, oz, |x, y, z| {
            diff(&c[1], 0, x, y, z) - diff(&c[0], 1, x, y, z)
        });
        out
    }

    /// Vorticity confinement [FSJ01]: `f = ε h (N × ω)`, applied to the faces.
    fn confine(&mut self, dt: f32) {
        let eps = self.p.swirl;
        if eps <= 0.0 {
            return;
        }
        let n = self.n;
        let dc = self.dims_c;
        let c = self.centred();
        let om = self.curl_field(&c);
        let mut mag = vec![0.0f32; n * n * n];
        {
            let om = &om;
            par_fill(self.threads(), dc, &mut mag, |x, y, z| {
                let i = at(dc, x, y, z);
                (om[0][i] * om[0][i] + om[1][i] * om[1][i] + om[2][i] * om[2][i]).sqrt()
            });
        }
        // The force at every cell centre.
        let mut force = [
            vec![0.0f32; n * n * n],
            vec![0.0f32; n * n * n],
            vec![0.0f32; n * n * n],
        ];
        let h = self.h;
        {
            let (mag, om) = (&mag, &om);
            let grad = |axis: usize, x: usize, y: usize, z: usize| {
                let p = [x, y, z];
                let lo = if p[axis] > 0 { p[axis] - 1 } else { 0 };
                let hi = if p[axis] + 1 < n { p[axis] + 1 } else { n - 1 };
                let mut a = p;
                let mut b = p;
                a[axis] = lo;
                b[axis] = hi;
                (mag[at(dc, b[0], b[1], b[2])] - mag[at(dc, a[0], a[1], a[2])])
                    / ((hi - lo) as f32 * h)
            };
            let nrm = |x: usize, y: usize, z: usize| {
                let g = [grad(0, x, y, z), grad(1, x, y, z), grad(2, x, y, z)];
                let len = (g[0] * g[0] + g[1] * g[1] + g[2] * g[2]).sqrt();
                if len > 1.0e-6 {
                    let k = 1.0 / len;
                    [g[0] * k, g[1] * k, g[2] * k]
                } else {
                    [0.0, 0.0, 0.0]
                }
            };
            let [fx, fy, fz] = &mut force;
            par_fill(self.threads(), dc, fx, |x, y, z| {
                let (nn, i) = (nrm(x, y, z), at(dc, x, y, z));
                eps * h * (nn[1] * om[2][i] - nn[2] * om[1][i])
            });
            par_fill(self.threads(), dc, fy, |x, y, z| {
                let (nn, i) = (nrm(x, y, z), at(dc, x, y, z));
                eps * h * (nn[2] * om[0][i] - nn[0] * om[2][i])
            });
            par_fill(self.threads(), dc, fz, |x, y, z| {
                let (nn, i) = (nrm(x, y, z), at(dc, x, y, z));
                eps * h * (nn[0] * om[1][i] - nn[1] * om[0][i])
            });
        }
        let (du, dv, dw) = (self.dims_u, self.dims_v, self.dims_w);
        let (old_u, old_v, old_w) = (self.u.clone(), self.v.clone(), self.w.clone());
        let f = &force;
        par_fill(self.threads(), du, &mut self.u, |x, y, z| {
            if x == 0 || x == n {
                return 0.0;
            }
            old_u[at(du, x, y, z)] + dt * 0.5 * (f[0][at(dc, x - 1, y, z)] + f[0][at(dc, x, y, z)])
        });
        par_fill(self.threads(), dv, &mut self.v, |x, y, z| {
            if y == 0 || y == n {
                return 0.0;
            }
            old_v[at(dv, x, y, z)] + dt * 0.5 * (f[1][at(dc, x, y - 1, z)] + f[1][at(dc, x, y, z)])
        });
        par_fill(self.threads(), dw, &mut self.w, |x, y, z| {
            if z == 0 {
                return 0.0;
            }
            if z == n {
                return old_w[at(dw, x, y, z)] + dt * f[2][at(dc, x, y, n - 1)];
            }
            old_w[at(dw, x, y, z)] + dt * 0.5 * (f[2][at(dc, x, y, z - 1)] + f[2][at(dc, x, y, z)])
        });
    }

    /// The velocity (m/s) at a point given in cells.
    #[inline]
    fn velocity_at(&self, px: f32, py: f32, pz: f32) -> [f32; 3] {
        [
            sample(&self.u, self.dims_u, px, py - 0.5, pz - 0.5),
            sample(&self.v, self.dims_v, px - 0.5, py, pz - 0.5),
            sample(&self.w, self.dims_w, px - 0.5, py - 0.5, pz),
        ]
    }

    /// Where a particle that ends at `p` (cells) was `dt` ago: a midpoint backtrace.
    #[inline]
    fn back(&self, p: [f32; 3], dt: f32) -> [f32; 3] {
        let k = dt / self.h;
        let v1 = self.velocity_at(p[0], p[1], p[2]);
        let m = [
            p[0] - 0.5 * k * v1[0],
            p[1] - 0.5 * k * v1[1],
            p[2] - 0.5 * k * v1[2],
        ];
        let v2 = self.velocity_at(m[0], m[1], m[2]);
        [p[0] - k * v2[0], p[1] - k * v2[1], p[2] - k * v2[2]]
    }

    fn advect_velocity(&mut self, dt: f32) {
        let n = self.n;
        let (du, dv, dw) = (self.dims_u, self.dims_v, self.dims_w);
        let mut nu = vec![0.0f32; self.u.len()];
        let mut nv = vec![0.0f32; self.v.len()];
        let mut nw = vec![0.0f32; self.w.len()];
        {
            let me = &*self;
            par_fill(me.threads(), du, &mut nu, |x, y, z| {
                if x == 0 || x == n {
                    return 0.0;
                }
                let p = me.back([x as f32, y as f32 + 0.5, z as f32 + 0.5], dt);
                sample(&me.u, du, p[0], p[1] - 0.5, p[2] - 0.5)
            });
            par_fill(me.threads(), dv, &mut nv, |x, y, z| {
                if y == 0 || y == n {
                    return 0.0;
                }
                let p = me.back([x as f32 + 0.5, y as f32, z as f32 + 0.5], dt);
                sample(&me.v, dv, p[0] - 0.5, p[1], p[2] - 0.5)
            });
            par_fill(me.threads(), dw, &mut nw, |x, y, z| {
                if z == 0 {
                    return 0.0;
                }
                let p = me.back([x as f32 + 0.5, y as f32 + 0.5, z as f32], dt);
                sample(&me.w, dw, p[0] - 0.5, p[1] - 0.5, p[2])
            });
        }
        self.u = nu;
        self.v = nv;
        self.w = nw;
    }

    /// The divergence of the velocity in every cell, 1/s.
    pub fn divergence(&self) -> Vec<f32> {
        let mut out = vec![0.0f32; self.n * self.n * self.n];
        let (du, dv, dw, dc) = (self.dims_u, self.dims_v, self.dims_w, self.dims_c);
        let inv = 1.0 / self.h;
        let (u, v, w) = (&self.u, &self.v, &self.w);
        par_fill(self.threads(), dc, &mut out, |x, y, z| {
            ((u[at(du, x + 1, y, z)] - u[at(du, x, y, z)])
                + (v[at(dv, x, y + 1, z)] - v[at(dv, x, y, z)])
                + (w[at(dw, x, y, z + 1)] - w[at(dw, x, y, z)]))
                * inv
        });
        out
    }

    /// The largest `|div u|` over the cells, 1/s.
    pub fn max_divergence(&self) -> f32 {
        self.divergence().iter().fold(0.0f32, |m, d| m.max(d.abs()))
    }

    /// Makes the velocity divergence-free: the Jacobi passes for the pressure, then its gradient
    /// taken off. The walls are solid, the top open.
    fn project(&mut self) {
        let n = self.n;
        let dc = self.dims_c;
        let h2 = self.h * self.h;
        let div = self.divergence();
        let mut a = std::mem::take(&mut self.pressure);
        let mut b = vec![0.0f32; a.len()];
        for _ in 0..self.p.jacobi {
            jacobi_pass(self.threads(), n, &a, &div, h2, &mut b);
            std::mem::swap(&mut a, &mut b);
        }
        self.pressure = a;
        let (du, dv, dw) = (self.dims_u, self.dims_v, self.dims_w);
        let inv = 1.0 / self.h;
        let q = &self.pressure;
        let (ou, ov, ow) = (self.u.clone(), self.v.clone(), self.w.clone());
        par_fill(self.threads(), du, &mut self.u, |x, y, z| {
            if x == 0 || x == n {
                0.0
            } else {
                ou[at(du, x, y, z)] - (q[at(dc, x, y, z)] - q[at(dc, x - 1, y, z)]) * inv
            }
        });
        par_fill(self.threads(), dv, &mut self.v, |x, y, z| {
            if y == 0 || y == n {
                0.0
            } else {
                ov[at(dv, x, y, z)] - (q[at(dc, x, y, z)] - q[at(dc, x, y - 1, z)]) * inv
            }
        });
        par_fill(self.threads(), dw, &mut self.w, |x, y, z| {
            if z == 0 {
                0.0
            } else if z == n {
                ow[at(dw, x, y, z)] - (0.0 - q[at(dc, x, y, n - 1)]) * inv
            } else {
                ow[at(dw, x, y, z)] - (q[at(dc, x, y, z)] - q[at(dc, x, y, z - 1)]) * inv
            }
        });
    }

    fn advect_scalars(&mut self, dt: f32) {
        let dc = self.dims_c;
        let mut nd = vec![0.0f32; self.density.len()];
        let mut nt = vec![0.0f32; self.temperature.len()];
        {
            let me = &*self;
            // One backtrace (a single velocity look-up) for both: the scalars are smooth.
            let k = dt / me.h;
            let trace = |x: usize, y: usize, z: usize| {
                let (px, py, pz) = (x as f32 + 0.5, y as f32 + 0.5, z as f32 + 0.5);
                let v = me.velocity_at(px, py, pz);
                [
                    px - k * v[0] - 0.5,
                    py - k * v[1] - 0.5,
                    pz - k * v[2] - 0.5,
                ]
            };
            par_fill(me.threads(), dc, &mut nd, |x, y, z| {
                let p = trace(x, y, z);
                sample(&me.density, dc, p[0], p[1], p[2])
            });
            par_fill(me.threads(), dc, &mut nt, |x, y, z| {
                let p = trace(x, y, z);
                sample(&me.temperature, dc, p[0], p[1], p[2])
            });
        }
        self.density = nd;
        self.temperature = nt;
    }

    /// One simulation step of [`GasWorld::dt`].
    pub fn step(&mut self) {
        let dt = self.dt();
        self.add_source();
        self.buoyancy(dt);
        self.confine(dt);
        // A steady breeze pushes the air that is still: it relaxes the velocity towards it.
        if self.p.breeze_x != 0.0 || self.p.breeze_y != 0.0 {
            let k = (dt * 2.0).min(1.0);
            let (bx, by) = (self.p.breeze_x, self.p.breeze_y);
            let n = self.n;
            for (i, v) in self.u.iter_mut().enumerate() {
                let x = i % (n + 1);
                if x != 0 && x != n {
                    *v += (bx - *v) * k;
                }
            }
            for (i, v) in self.v.iter_mut().enumerate() {
                let y = (i / n) % (n + 1);
                if y != 0 && y != n {
                    *v += (by - *v) * k;
                }
            }
        }
        self.advect_velocity(dt);
        self.project();
        self.advect_scalars(dt);
        // Dissipation: the density fades, the heat cools, the air has a little drag.
        let kd = 1.0 / (1.0 + self.p.fade * dt);
        let kt = 1.0 / (1.0 + self.p.cooling * dt);
        let kv = 1.0 / (1.0 + self.p.drag * dt);
        for d in &mut self.density {
            *d *= kd;
        }
        for t in &mut self.temperature {
            *t *= kt;
        }
        for v in self
            .u
            .iter_mut()
            .chain(self.v.iter_mut())
            .chain(self.w.iter_mut())
        {
            *v *= kv;
        }
        self.steps += 1;
    }

    /// One frame of the recording: `substeps` steps.
    pub fn advance_frame(&mut self) {
        for _ in 0..self.p.substeps {
            self.step();
        }
    }

    /// The density of every cell, as the solver holds it.
    pub fn density(&self) -> &[f32] {
        &self.density
    }

    /// The temperature of every cell.
    pub fn temperature(&self) -> &[f32] {
        &self.temperature
    }

    /// The grid's bytes, `round(255 sqrt(d))` per cell, x fastest.
    pub fn voxels(&self) -> Vec<u8> {
        self.density.iter().map(|&d| encode_density(d)).collect()
    }

    /// The frame as the project stores it and the render reads it ([`pack_frame`]).
    pub fn frame(&self) -> Vec<u8> {
        pack_frame(self.dims_c, &self.voxels())
    }

    /// The sum of the density, in cells (what rising, fading and conserving move).
    pub fn mass(&self) -> f64 {
        self.density.iter().map(|&d| f64::from(d)).sum()
    }

    /// The mean height of the density over the cells' `z`, in cells.
    pub fn centre_of_mass_z(&self) -> f32 {
        let n = self.n;
        let (mut num, mut den) = (0.0f64, 0.0f64);
        for (i, &d) in self.density.iter().enumerate() {
            let z = i / (n * n);
            num += f64::from(d) * (z as f64 + 0.5);
            den += f64::from(d);
        }
        if den > 0.0 {
            (num / den) as f32
        } else {
            0.0
        }
    }

    /// `Σ |ω|²` of the cell-centred velocity: the curl energy.
    pub fn curl_energy(&self) -> f64 {
        let c = self.centred();
        let om = self.curl_field(&c);
        (0..om[0].len())
            .map(|i| {
                f64::from(om[0][i]).powi(2)
                    + f64::from(om[1][i]).powi(2)
                    + f64::from(om[2][i]).powi(2)
            })
            .sum()
    }

    /// A hash of the whole state (FNV-1a over the bits of the velocity, the density and the
    /// temperature): equal for equal bits, whatever made them.
    pub fn hash(&self) -> u32 {
        let mut h = 0x811c_9dc5u32;
        let mut feed = |data: &[f32]| {
            for v in data {
                for b in v.to_bits().to_le_bytes() {
                    h = (h ^ u32::from(b)).wrapping_mul(0x0100_0193);
                }
            }
        };
        feed(&self.u);
        feed(&self.v);
        feed(&self.w);
        feed(&self.density);
        feed(&self.temperature);
        h
    }
}

#[cfg(test)]
mod tests;
