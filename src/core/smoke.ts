// Smoke and steam (phase S6, ROADMAP S6): a gas baked once into a cache of density grids, rendered by the engine as a
// heterogeneous participating medium (rt-core integrator/smoke.rs). An effect of the STEAM_CUP, RISING_SMOKE or MIST_PLUME
// preset has a `smoke` (its numbers in the photographer's terms, data/effects.ts `EffectSmoke`) and, once baked, a `cache`
// of packed frames. The simulation is the engine's own (rt-sim `gas`, in rt.wasm: render/smoke-bake.ts runs it in a worker);
// this file has what the page needs around it, none of which touches the DOM: the block that asks for a bake (`GAS1`), the
// key that says whether a cache still belongs to the numbers, where the source stands and the box the grid fills, which
// frame the playhead shows, the decoder of the packed frames (the Fast approximation and the tests read them), and the
// fields the RSB `SMOK` section carries.
//
// The cache is derived data (S0: a cache is rebuilt from its key), but it lives in the project so that a file opens with
// its smoke: base64, a frame after another, so the state stays plain JSON. Setting or clearing it is one action of the
// store (`effect/smoke-cache`), one undo step. The key is the hash of every number the simulation reads and the engine's
// solver version, so a cache of another solver or other numbers is *stale*: it still plays, and the interface says it needs
// a new bake. `amount`, the colour and the anisotropy are the render's: they change nothing in the grid and need no bake.

import { effectPreset, SMOKE_RANGES, type EffectSmoke, type SmokeCache } from '../data/effects';

export type { SmokeCache };
import type { RGB } from '../data/types';
import type { Box, Vec3 } from './math';
import { partWorldBounds } from './scene';
import type { ProjectState } from './store';

/** The solver's version: part of the key, so a cache of an earlier solver is stale (raise it when the simulation changes). */
export const SMOKE_SOLVER = 1;
/** The side of a brick of a packed frame and of the engine's majorant grid, voxels (rt_sim::gas::BRICK). */
export const BRICK = 8;
/** Height of the source above the box's floor, mm: the box stands on the surface the smoke rises from. */
export const SOURCE_Z_MM = 8;
/** Most grids the engine uses (rt_core integrator/smoke.rs `MAX_GRIDS`). */
export const MAX_GRIDS = 2;
/** Most frames of a cache (a guard on a hand-edited file). */
export const MAX_FRAMES = 1200;

/** The numbers of a gas world (rt_sim::gas::GasParams) in the order of the `GAS1` block. */
export interface GasParams {
  res: number;
  sizeMm: number;
  seed: number;
  fps: number;
  substeps: number;
  jacobi: number;
  sourceX: number;
  sourceY: number;
  sourceZMm: number;
  sourceRadiusMm: number;
  sourceDensity: number;
  sourceTemperature: number;
  sourceSpeed: number;
  sourceNoise: number;
  jitter: number;
  lift: number;
  weight: number;
  swirl: number;
  fade: number;
  cooling: number;
  drag: number;
  breezeX: number;
  breezeY: number;
  threads: number;
}

const finite = (v: unknown, fallback: number): number => (typeof v === 'number' && Number.isFinite(v) ? v : fallback);
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/**
 * The simulation's numbers for an effect: the photographer's `rise`, `swirl` and `fade` turned into the solver's lift, vorticity
 * confinement and dissipation (the mapping is the interface's first look: ◆ in the ROADMAP's S6), the seed the effect's own.
 */
export function gasParams(state: Pick<ProjectState, 'animation'>, seed: number, s: EffectSmoke): GasParams {
  const rise = clamp(finite(s.rise, 0.5), 0, 1);
  const swirl = clamp(finite(s.swirl, 0.5), 0, 1);
  const fade = clamp(finite(s.fade, 0.5), 0, 1);
  return {
    res: s.res,
    sizeMm: clamp(finite(s.sizeMm, 300), SMOKE_RANGES.sizeMm[0], SMOKE_RANGES.sizeMm[1]),
    seed: Math.max(0, Math.min(0xffffffff, Math.round(finite(seed, 0)))),
    fps: clamp(Math.round(finite(state.animation.fps, 24)), 1, 240),
    substeps: 1,
    jacobi: 40,
    sourceX: 0.5,
    sourceY: 0.5,
    sourceZMm: SOURCE_Z_MM,
    sourceRadiusMm: clamp(finite(s.radiusMm, 20), SMOKE_RANGES.radiusMm[0], SMOKE_RANGES.radiusMm[1]),
    sourceDensity: 1,
    sourceTemperature: 1,
    sourceSpeed: 0.02 + 0.25 * rise,
    sourceNoise: 0.5,
    jitter: 0.02 + 0.12 * swirl,
    lift: 0.2 + 5 * rise,
    weight: 0.1,
    swirl: 10 * swirl,
    fade: 0.05 + 2.2 * fade,
    cooling: 0.35,
    drag: 0.05,
    breezeX: 0,
    breezeY: 0,
    threads: 1,
  };
}

/** Bytes of a `GAS1` block (rt_sim::gas::GAS_BYTES). */
export const GAS_BYTES = 104;

/** The `GAS1` block of a gas world: the magic, then 25 little-endian words (rt_sim::gas::GasParams::encode). */
export function gasBytes(p: GasParams): Uint8Array {
  const out = new Uint8Array(GAS_BYTES);
  out.set([0x47, 0x41, 0x53, 0x31]);
  const v = new DataView(out.buffer);
  const u = (i: number, x: number) => v.setUint32(4 + 4 * i, x >>> 0, true);
  const f = (i: number, x: number) => v.setFloat32(4 + 4 * i, x, true);
  u(0, p.res);
  f(1, p.sizeMm);
  u(2, p.seed);
  f(3, p.fps);
  u(4, p.substeps);
  u(5, p.jacobi);
  f(6, p.sourceX);
  f(7, p.sourceY);
  f(8, p.sourceZMm);
  f(9, p.sourceRadiusMm);
  f(10, p.sourceDensity);
  f(11, p.sourceTemperature);
  f(12, p.sourceSpeed);
  f(13, p.sourceNoise);
  f(14, p.jitter);
  f(15, p.lift);
  f(16, p.weight);
  f(17, p.swirl);
  f(18, p.fade);
  f(19, p.cooling);
  f(20, p.drag);
  f(21, p.breezeX);
  f(22, p.breezeY);
  u(23, p.threads);
  u(24, 0);
  return out;
}

/** The frames a bake of this effect makes: its length in seconds at the project's fps, and the first one (the box at rest). */
export function bakeFrames(state: Pick<ProjectState, 'animation'>, s: EffectSmoke): number {
  const fps = clamp(Math.round(finite(state.animation.fps, 24)), 1, 240);
  return Math.min(MAX_FRAMES, Math.max(1, Math.ceil(clamp(finite(s.seconds, 4), SMOKE_RANGES.seconds[0], SMOKE_RANGES.seconds[1]) * fps) + 1));
}

/** FNV-1a of a string, as eight hex digits. */
function fnv(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}

/**
 * The key of the numbers a bake reads: the solver's version and every field of the `GAS1` block, the frames asked for. A cache with
 * another key is stale. Where the source stands is not in it (the same smoke rises from any place), nor are `amount`, the colour
 * and the anisotropy (the render's).
 */
export function smokeKey(state: Pick<ProjectState, 'animation'>, seed: number, s: EffectSmoke): string {
  const p = gasParams(state, seed, s);
  return `s${SMOKE_SOLVER}-${fnv(JSON.stringify([Object.values(p).slice(0, 23), bakeFrames(state, s)]))}`;
}

/** True when `cache` was baked from the numbers `s` has now. */
export function cacheIsFresh(state: Pick<ProjectState, 'animation'>, seed: number, s: EffectSmoke, cache: SmokeCache | undefined): boolean {
  return !!cache && cache.key === smokeKey(state, seed, s);
}

// ------------------------------------------------------------------ where it stands

/** Where the source stands, model space (Z up, mm): the middle of the top of the picked part, or the point. */
export function smokeOrigin(state: ProjectState, s: EffectSmoke): Vec3 {
  const node = s.part ? state.scene.nodes[s.part] : undefined;
  if (node && node.kind === 'PART') {
    const b = partWorldBounds(state, s.part);
    if (b.min[0] <= b.max[0]) return [(b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2, b.max[2]];
  }
  return [s.point[0], s.point[1], s.point[2]];
}

/** The box the grid fills, model space, mm: the cube of the effect's size, its floor under the source. */
export function smokeBox(state: ProjectState, s: EffectSmoke): Box {
  const o = smokeOrigin(state, s);
  const size = clamp(finite(s.sizeMm, 300), SMOKE_RANGES.sizeMm[0], SMOKE_RANGES.sizeMm[1]);
  const min: Vec3 = [o[0] - size / 2, o[1] - size / 2, o[2] - SOURCE_Z_MM];
  return { min, max: [min[0] + size, min[1] + size, min[2] + size] };
}

// ------------------------------------------------------------------ the cache

const decoded = new Map<string, Uint8Array>();

function bytesOf(cache: SmokeCache): Uint8Array {
  const hit = decoded.get(cache.key + cache.data.length);
  if (hit) return hit;
  const bin = atob(cache.data);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  if (decoded.size > 8) decoded.delete(decoded.keys().next().value as string);
  decoded.set(cache.key + cache.data.length, out);
  return out;
}

/** Base64 of bytes (chunked: a long cache does not overflow the call's arguments). */
export function toBase64(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

/** A cache of the frames a bake made (each one packed, as the engine gave it). */
export function makeCache(key: string, res: number, fps: number, frames: readonly Uint8Array[], bakeMs: number): SmokeCache {
  const offsets = [0];
  let total = 0;
  for (const f of frames) offsets.push((total += f.length));
  const all = new Uint8Array(total);
  frames.forEach((f, i) => all.set(f, offsets[i]));
  return { key, res, fps, frames: frames.length, offsets, data: toBase64(all), bakeMs };
}

/** A cache read from a file, checked: its numbers in range, its offsets rising and inside its data. Null when it is not one. */
export function sanitizeCache(raw: unknown): SmokeCache | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const c = raw as Partial<SmokeCache>;
  if (typeof c.key !== 'string' || typeof c.data !== 'string' || !Array.isArray(c.offsets)) return null;
  const frames = c.frames;
  if (typeof frames !== 'number' || !Number.isInteger(frames) || frames < 1 || frames > MAX_FRAMES || c.offsets.length !== frames + 1) return null;
  if (typeof c.res !== 'number' || !Number.isInteger(c.res) || c.res < 8 || c.res > 192) return null;
  if (typeof c.fps !== 'number' || !(c.fps >= 1 && c.fps <= 240)) return null;
  if (!c.offsets.every((o, i) => typeof o === 'number' && Number.isInteger(o) && o >= 0 && (i === 0 ? o === 0 : o > c.offsets![i - 1]))) return null;
  // Whole groups of base64 that decode to as many bytes as the last offset says.
  const len = Math.floor((c.data.length * 3) / 4) - (c.data.endsWith('==') ? 2 : c.data.endsWith('=') ? 1 : 0);
  if (c.data.length % 4 !== 0 || len !== c.offsets[frames] || !/^[A-Za-z0-9+/]*={0,2}$/.test(c.data)) return null;
  return { key: c.key, res: c.res, fps: c.fps, frames, offsets: c.offsets.slice(), data: c.data, bakeMs: typeof c.bakeMs === 'number' && Number.isFinite(c.bakeMs) ? Math.max(0, c.bakeMs) : 0 };
}

/** Which frame of the cache the playhead shows: the effect's own instant plus the playhead, at the cache's fps, clamped. */
export function smokeFrameIndex(state: Pick<ProjectState, 'animation'>, time: number, cache: Pick<SmokeCache, 'fps' | 'frames'>): number {
  const t = Math.max(0, finite(time, 0)) + Math.max(0, finite(state.animation.playhead, 0));
  return clamp(Math.round(t * cache.fps), 0, cache.frames - 1);
}

/** The packed bytes of frame `i` (a view into the decoded cache), or null. */
export function packedFrame(cache: SmokeCache, i: number): Uint8Array | null {
  if (!(i >= 0 && i < cache.frames)) return null;
  return bytesOf(cache).subarray(cache.offsets[i], cache.offsets[i + 1]);
}

// ------------------------------------------------------------------ the packed frame

/** A frame unpacked: its dimensions and one byte a voxel, `round(255 sqrt(d))`, x fastest. */
export interface SmokeVoxels {
  dims: [number, number, number];
  voxels: Uint8Array;
}

/** Unpacks a frame (rt_sim::gas::unpack_frame); null when the bytes are not one or are cut short. */
export function unpackFrame(bytes: Uint8Array): SmokeVoxels | null {
  if (bytes.length < 16 || bytes[0] !== 0x53 || bytes[1] !== 0x4d || bytes[2] !== 0x4b || bytes[3] !== 0x46) return null;
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const dims: [number, number, number] = [v.getUint32(4, true), v.getUint32(8, true), v.getUint32(12, true)];
  if (!dims.every((d) => d >= 1 && d <= 192)) return null;
  const b = dims.map((d) => Math.ceil(d / BRICK));
  const n = b[0] * b[1] * b[2];
  const head = 16 + Math.ceil(n / 8);
  if (bytes.length < head) return null;
  let stored = 0;
  for (let i = 16; i < head; i++) for (let m = bytes[i]; m; m &= m - 1) stored++;
  if (bytes.length < head + stored * BRICK ** 3) return null;
  const voxels = new Uint8Array(dims[0] * dims[1] * dims[2]);
  let at = head;
  for (let bz = 0; bz < b[2]; bz++) {
    for (let by = 0; by < b[1]; by++) {
      for (let bx = 0; bx < b[0]; bx++) {
        const i = bx + b[0] * (by + b[1] * bz);
        if ((bytes[16 + (i >> 3)] & (1 << (i & 7))) === 0) continue;
        for (let z = 0; z < BRICK; z++) {
          for (let y = 0; y < BRICK; y++) {
            for (let x = 0; x < BRICK; x++) {
              const gx = bx * BRICK + x;
              const gy = by * BRICK + y;
              const gz = bz * BRICK + z;
              if (gx < dims[0] && gy < dims[1] && gz < dims[2]) voxels[gx + dims[0] * (gy + dims[1] * gz)] = bytes[at + x + BRICK * (y + BRICK * z)];
            }
          }
        }
        at += BRICK ** 3;
      }
    }
  }
  return { dims, voxels };
}

/** The density a stored byte stands for: `(v / 255)²` (rt_sim::gas::decode_density). */
export function densityOf(v: number): number {
  const s = Math.fround(v * Math.fround(1 / 255));
  return Math.fround(s * s);
}

// ------------------------------------------------------------------ what the engine gets

/** The `SMOK` fields of a smoke effect, in the engine's units (mm, per mm). */
export interface SmokeFields {
  min: Vec3;
  max: Vec3;
  /** Extinction per millimetre of a density of 1. */
  sigmaMax: number;
  albedo: RGB;
  g: number;
  /** The packed frame at the playhead (a view into the decoded cache: copy before keeping). */
  frame: Uint8Array;
}

/** The anisotropy and the albedo the engine accepts (as the volumes'). */
const G_MAX = 0.9;

/**
 * The engine's grid of a smoke effect at the playhead (the `SMOK` section), or null when it does nothing: off, not a smoke,
 * not baked, no amount, or a cache whose frame does not decode.
 */
export function smokeFields(state: ProjectState, e: { enabled: boolean; preset: string; seed: number; time: number; smoke?: EffectSmoke }): SmokeFields | null {
  const s = e.smoke;
  if (!e.enabled || !s || !effectPreset(e.preset)?.smoke || !s.cache) return null;
  const sigmaMax = (clamp(finite(s.extinction, 0), 0, SMOKE_RANGES.extinction[1]) * clamp(finite(s.amount, 0), 0, SMOKE_RANGES.amount[1])) / 1000;
  if (!(sigmaMax > 0)) return null;
  const frame = packedFrame(s.cache, smokeFrameIndex(state, e.time, s.cache));
  if (!frame || !unpackFrame(frame)) return null;
  const box = smokeBox(state, s);
  return {
    min: box.min,
    max: box.max,
    sigmaMax,
    albedo: [clamp(finite(s.albedo[0], 1), 0, 1), clamp(finite(s.albedo[1], 1), 0, 1), clamp(finite(s.albedo[2], 1), 0, 1)],
    g: clamp(finite(s.anisotropy, 0), -G_MAX, G_MAX),
    frame,
  };
}

/** The smoke grids of the project that act, in the order they were added (at most [`MAX_GRIDS`]). */
export function activeSmoke(state: ProjectState): SmokeFields[] {
  const out: SmokeFields[] = [];
  for (const e of state.effects) {
    const f = smokeFields(state, e);
    if (f) out.push(f);
  }
  return out.slice(0, MAX_GRIDS);
}

// ------------------------------------------------------------------ Fast: an approximation

/** What Fast draws of a grid: points with a size and an opacity, in model space (mm). */
export interface SmokeSprites {
  /** x, y, z of each. */
  positions: Float32Array;
  /** Opacity of each, 0..1. */
  alpha: Float32Array;
  /** Side of a voxel, mm: the size of a point. */
  cellMm: number;
  count: number;
}

/**
 * The Fast viewport's approximation of a smoke: a point at the middle of every voxel whose density passes a threshold (its
 * opacity the density), thinned to at most `max` by taking every n-th. A cloud of soft points: no light in it, no shadow, and the
 * viewport says so. The numbers come from the same frame the engine renders.
 */
export function smokeSprites(frame: Uint8Array, box: Box, max = 6000): SmokeSprites | null {
  const un = unpackFrame(frame);
  if (!un) return null;
  const [nx, ny, nz] = un.dims;
  const picked: number[] = [];
  for (let i = 0; i < un.voxels.length; i++) if (un.voxels[i] >= 24) picked.push(i);
  const stride = Math.max(1, Math.ceil(picked.length / Math.max(1, max)));
  const used = picked.filter((_, k) => k % stride === 0);
  const positions = new Float32Array(used.length * 3);
  const alpha = new Float32Array(used.length);
  const cell = [(box.max[0] - box.min[0]) / nx, (box.max[1] - box.min[1]) / ny, (box.max[2] - box.min[2]) / nz];
  used.forEach((i, k) => {
    const x = i % nx;
    const y = Math.floor(i / nx) % ny;
    const z = Math.floor(i / (nx * ny));
    positions[3 * k] = box.min[0] + (x + 0.5) * cell[0];
    positions[3 * k + 1] = box.min[1] + (y + 0.5) * cell[1];
    positions[3 * k + 2] = box.min[2] + (z + 0.5) * cell[2];
    alpha[k] = Math.min(1, densityOf(un.voxels[i]) * stride);
  });
  return { positions, alpha, cellMm: cell[0], count: used.length };
}

// ------------------------------------------------------------------ a frame from voxels

/** The byte of a density: `round(255 sqrt(clamp(d, 0, 1)))` (rt_sim::gas::encode_density). */
export function densityByte(d: number): number {
  const c = d > 0 ? Math.min(1, d) : 0;
  return Math.min(255, Math.floor(Math.sqrt(c) * 255 + 0.5));
}

/** Packs a frame (rt_sim::gas::pack_frame): the head, a bitmap of the bricks that are not empty, the bricks. The tests and the sheets make grids with it. */
export function packFrame(dims: readonly [number, number, number], voxels: Uint8Array): Uint8Array {
  const b = dims.map((d) => Math.ceil(d / BRICK));
  const n = b[0] * b[1] * b[2];
  const bitmap = new Uint8Array(Math.ceil(n / 8));
  const bricks: Uint8Array[] = [];
  for (let bz = 0; bz < b[2]; bz++) {
    for (let by = 0; by < b[1]; by++) {
      for (let bx = 0; bx < b[0]; bx++) {
        const brick = new Uint8Array(BRICK ** 3);
        let any = false;
        for (let z = 0; z < BRICK; z++) {
          for (let y = 0; y < BRICK; y++) {
            for (let x = 0; x < BRICK; x++) {
              const gx = bx * BRICK + x;
              const gy = by * BRICK + y;
              const gz = bz * BRICK + z;
              if (gx < dims[0] && gy < dims[1] && gz < dims[2]) {
                const v = voxels[gx + dims[0] * (gy + dims[1] * gz)];
                brick[x + BRICK * (y + BRICK * z)] = v;
                if (v !== 0) any = true;
              }
            }
          }
        }
        if (any) {
          const i = bx + b[0] * (by + b[1] * bz);
          bitmap[i >> 3] |= 1 << (i & 7);
          bricks.push(brick);
        }
      }
    }
  }
  const out = new Uint8Array(16 + bitmap.length + bricks.length * BRICK ** 3);
  out.set([0x53, 0x4d, 0x4b, 0x46]);
  const v = new DataView(out.buffer);
  dims.forEach((d, k) => v.setUint32(4 + 4 * k, d, true));
  out.set(bitmap, 16);
  bricks.forEach((br, i) => out.set(br, 16 + bitmap.length + i * BRICK ** 3));
  return out;
}

// ------------------------------------------------------------------ the bake

/** What a finished bake gives: the packed frames and how long it took, ms. */
export interface SmokeBakeResult {
  frames: Uint8Array[];
  ms: number;
}

/** A bake in progress (render/smoke-bake.ts): its result (null when cancelled) and the way to cancel it. */
export interface SmokeBakeHandle {
  done: Promise<SmokeBakeResult | null>;
  cancel(): void;
}
