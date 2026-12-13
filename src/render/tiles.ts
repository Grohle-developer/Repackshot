// The pure parts of the path tracer in the browser (phase E4): tiles and
// their assignment to workers, the pass schedule, the generation counter
// that drops stale tiles, the accumulation and the choice of resolution
// during camera gestures. No DOM and no workers here, so tests run them in
// Node (tests/pathtracer.test.ts).
//
// Accumulation follows the native renderer exactly (engine/crates/rt-cli,
// `render_progressive`): every tile adds its samples in sample-index order,
// in f32 (a Float32Array rounds every sum), and a pixel's mean is the sum
// times the f32 reciprocal of the sample count, which is what
// `Film::resolve` computes. So the pool's image equals `rt`'s bit for bit.

import { luminance } from '../core/zones';
import { applyCurve, exactPixel, exposureGain, srgbEncode, toneCurve, type DisplayCurve } from './tonemap';
import { BLOCK } from './adaptive';

/** Edge of the square tiles (rt-cli's TILE_SIZE). */
export const TILE = 32;
/** Most samples per tile in one pass (rt-cli's MAX_PASS_SAMPLES). */
export const MAX_PASS_SAMPLES = 16;
/** A camera gesture should present a frame this often, milliseconds. */
export const GESTURE_TARGET_MS = 50;

export interface Tile {
  /** Position in the grid (row by row). */
  index: number;
  x: number;
  y: number;
  w: number;
  h: number;
}

/** The image cut into tiles of `size`, row by row (rt_core::render::tile_grid). */
export function tileGrid(width: number, height: number, size = TILE): Tile[] {
  const s = Math.max(1, size);
  const tiles: Tile[] = [];
  for (let y = 0; y < height; y += s) {
    const h = Math.min(s, height - y);
    for (let x = 0; x < width; x += s) tiles.push({ index: tiles.length, x, y, w: Math.min(s, width - x), h });
  }
  return tiles;
}

/**
 * Tiles interleaved by worker index: tile i goes to worker i mod n. Every worker gets tiles from
 * every part of the image (a balanced load), and a tile always goes to the same worker, so its
 * samples come back in order.
 */
export function assignTiles(tiles: readonly Tile[], workers: number): Tile[][] {
  const n = Math.max(1, Math.floor(workers));
  const out: Tile[][] = Array.from({ length: n }, () => []);
  for (const t of tiles) out[t.index % n].push(t);
  return out;
}

/** Workers for this machine: hardwareConcurrency - 1, at least 1, at most 8. */
export function poolSize(hardwareConcurrency: number | undefined): number {
  const n = Number.isFinite(hardwareConcurrency) ? Math.floor(hardwareConcurrency as number) : 2;
  return Math.max(1, Math.min(8, n - 1));
}

/**
 * Passes of a progressive render: 1, 2, 4, 8, then 16 samples at a time (rt-cli), the last one
 * cut at `max` (0: no limit). `done` samples are already in; returns the next pass or null. `cap`: the largest pass (G2, the GPU's).
 */
export function nextPass(done: number, previous: number, max: number, cap = MAX_PASS_SAMPLES): { first: number; count: number } | null {
  const size = previous <= 0 ? 1 : Math.min(previous * 2, cap);
  const count = max > 0 ? Math.min(size, max - done) : size;
  return count > 0 ? { first: done, count } : null;
}

/** G2: the largest pass of the GPU at `msPerSample`, to last about `targetMs`: the image is read back after each, and a card makes 16 samples in less than that. */
export function gpuPassCap(msPerSample: number, targetMs: number): number {
  return msPerSample > 0 ? Math.max(1, Math.min(4096, Math.floor(targetMs / msPerSample))) : MAX_PASS_SAMPLES;
}

/** U11: while a live viewport's denoise is off, the guides' albedo is still rendered for this many samples (render.rs LIVE_ALBEDO_SAMPLES). */
export const LIVE_ALBEDO_SAMPLES = 8;
/** U11: the shortest pass a live viewport aims at while its denoise is on (render.rs LIVE_PASS_MS). */
export const LIVE_PASS_MS = 250;

/**
 * U11 (render.rs `live_pass_cap`): the largest pass of a live viewport whose denoise is on, at `msPerSample` and with
 * its last denoise taking `denoiseMs`: a pass lasts about as long as a denoise, and at least LIVE_PASS_MS, so a new
 * denoised image comes within max(2 × the denoise, 0.5 s). Which pass a sample is in changes no pixel.
 */
export function livePassCap(msPerSample: number, denoiseMs: number): number {
  const target = Math.max(denoiseMs, LIVE_PASS_MS);
  if (!(msPerSample > 0) || !Number.isFinite(msPerSample)) return MAX_PASS_SAMPLES;
  return Math.min(MAX_PASS_SAMPLES, Math.max(1, Math.floor(target / msPerSample)));
}

/**
 * Resolution divisor for the next frame of a camera gesture, ½ or ¼ of the viewport, from how
 * long the last frame took at `lastScale`: the cost goes with the pixels, so ½ costs (lastScale /
 * 2)² times the last frame; ½ when that fits in the target, ¼ otherwise. Without a measurement it
 * starts at ¼.
 */
export function chooseScale(lastMs: number | null, lastScale: number, targetMs = GESTURE_TARGET_MS): 2 | 4 {
  if (lastMs === null || !(lastMs >= 0) || !(lastScale > 0)) return 4;
  const half = lastMs * (lastScale / 2) ** 2;
  return half <= targetMs ? 2 : 4;
}

/** The size of an image of `width x height` at a resolution divisor. */
export function scaledSize(width: number, height: number, scale: number): { width: number; height: number } {
  const s = Math.max(1, scale);
  return { width: Math.max(1, Math.ceil(width / s)), height: Math.max(1, Math.ceil(height / s)) };
}

/**
 * Generations: every restart (the scene, the camera, the size changed) takes the next number, and
 * anything a worker sends for an older one is dropped.
 */
export class Generations {
  private value = 0;
  get current(): number {
    return this.value;
  }
  next(): number {
    return ++this.value;
  }
  accepts(generation: number): boolean {
    return generation === this.value;
  }
}

/** A tile's samples as a worker sends them. */
export interface TileResult {
  generation: number;
  index: number;
  /** Sample index of the first sample in `data`. */
  first: number;
  count: number;
  /** `count` consecutive samples of the tile, each `w * h * 4` floats, RGBA premultiplied. */
  data: Float32Array;
  /** With passes (Render, phase X2): the albedo of the same samples, each `w * h * 3` floats. */
  albedo?: Float32Array;
  /** With the alpha pass (N2): the coverage of the same samples, each `w * h` floats. */
  alpha?: Float32Array;
  /** With passes, once per tile (the job whose `first` is 0): its exact planes (render/pass-planes.ts). */
  exact?: Uint32Array;
  /** E10: the samples are of a block of an adaptive round (`index` is the block's): its pixels. */
  block?: { x: number; y: number; w: number; h: number };
  /** K8: `count` samples of the passes of the image's paths (`PassAccumulator.addPaths`). */
  paths?: Float32Array;
}

/** Opaque coverage, give or take the rounding of `n * (1 / n)`. */
const OPAQUE = 1 - 1e-6;

/** Rec. 709 luminance in f32, as `rt_core::color::Rgb::luminance` computes it (the same order, the same constants). */
const LUMA_R = Math.fround(0.2126);
const LUMA_G = Math.fround(0.7152);
const LUMA_B = Math.fround(0.0722);
export function luminanceF32(r: number, g: number, b: number): number {
  const f = Math.fround;
  return f(f(f(LUMA_R * r) + f(LUMA_G * g)) + f(LUMA_B * b));
}

/** The accumulated image of one generation. */
export class Accumulator {
  readonly width: number;
  readonly height: number;
  readonly tiles: readonly Tile[];
  /** Sum of radiance (premultiplied) and coverage per pixel, RGBA. */
  readonly sum: Float32Array;
  /**
   * E5b-1, with `lum2`: the sum of the squared luminance of every sample per pixel, in f32 and in sample order,
   * as `Film::lum2` sums it (the denoiser's variance); empty otherwise.
   */
  readonly lum2: Float32Array;
  /** Samples summed into each tile (E10, with `blocks`: the fewest of its blocks). */
  readonly samples: Int32Array;
  /**
   * E10, adaptive sampling (`blocks`): the samples of every 8 × 8 block (render/adaptive.ts), row by row; a pixel has
   * its block's. Empty otherwise.
   */
  readonly blockSamples: Int32Array;
  private readonly blockCols: number;
  /** The image shown instead of the sums (the denoised one, E5b-1): its RGBA sums and their samples. */
  private shownSums: Float32Array | null = null;
  private shownCount = 0;
  private filled = 0;

  constructor(width: number, height: number, tiles?: readonly Tile[], opts: { lum2?: boolean; blocks?: boolean } = {}) {
    this.width = width;
    this.height = height;
    this.tiles = tiles ?? tileGrid(width, height);
    this.sum = new Float32Array(width * height * 4);
    this.lum2 = new Float32Array(opts.lum2 || opts.blocks ? width * height : 0);
    this.samples = new Int32Array(this.tiles.length);
    this.blockCols = Math.ceil(width / BLOCK);
    this.blockSamples = new Int32Array(opts.blocks ? this.blockCols * Math.ceil(height / BLOCK) : 0);
  }

  /** E10: the accumulation counts samples per block (adaptive sampling). */
  get adaptive(): boolean {
    return this.blockSamples.length > 0;
  }

  /** Samples of pixel `p` (its tile's, or with adaptive sampling its block's). */
  samplesAt(p: number): number {
    const x = p % this.width;
    const y = (p - x) / this.width;
    if (this.blockSamples.length > 0) return this.blockSamples[Math.floor(y / BLOCK) * this.blockCols + Math.floor(x / BLOCK)];
    const tx = Math.floor(x / TILE);
    const ty = Math.floor(y / TILE);
    return this.samples[ty * Math.ceil(this.width / TILE) + tx];
  }

  /** Shows `sums` (RGBA sums of `samples` samples, the denoised image) in place of the accumulated ones; null shows the accumulated ones again (U11). */
  show(sums: Float32Array | null, samples = 0): void {
    this.shownSums = sums;
    this.shownCount = sums ? samples : 0;
  }

  /** Samples of the image shown instead of the sums (0: the sums are shown). */
  get shownSamples(): number {
    return this.shownSums ? this.shownCount : 0;
  }

  /**
   * Adds a tile's samples. They must continue where the tile stopped (samples in index order,
   * like the native film); anything else is refused and false returned.
   */
  add(index: number, first: number, count: number, data: Float32Array): boolean {
    const t = this.tiles[index];
    if (!t || first !== this.samples[index] || count <= 0 || data.length < count * t.w * t.h * 4) return false;
    const stride = t.w * t.h * 4;
    const sum = this.sum;
    const lum2 = this.lum2.length > 0 ? this.lum2 : null;
    for (let s = 0; s < count; s++) {
      const base = s * stride;
      for (let y = 0; y < t.h; y++) {
        let o = ((t.y + y) * this.width + t.x) * 4;
        let i = base + y * t.w * 4;
        // A Float32Array store rounds the double sum to f32: f32 addition, as in Film::splat.
        for (let x = 0; x < t.w * 4; x++) sum[o++] += data[i++];
        if (lum2) {
          // The squared luminance of each sample, f32 all the way (Film::splat_alpha): l² rounded, then added.
          let p = (t.y + y) * this.width + t.x;
          for (let x = 0, j = base + y * t.w * 4; x < t.w; x++, j += 4, p++) {
            const l = luminanceF32(data[j], data[j + 1], data[j + 2]);
            lum2[p] += Math.fround(l * l);
          }
        }
      }
    }
    if (this.samples[index] === 0) this.filled++;
    this.samples[index] += count;
    // E10: every block of the tile has the tile's samples (the first round renders whole tiles).
    if (this.blockSamples.length > 0) {
      for (let by = Math.floor(t.y / BLOCK); by * BLOCK < t.y + t.h; by++) {
        for (let bx = Math.floor(t.x / BLOCK); bx * BLOCK < t.x + t.w; bx++) this.blockSamples[by * this.blockCols + bx] = this.samples[index];
      }
    }
    return true;
  }

  /**
   * E10: adds a block's samples (an adaptive round: `count` samples of the pixels `x, y, w × h` of block `block`,
   * `w * h * 4` floats each). They must continue where the block stopped; anything else is refused.
   */
  addBlock(block: number, x: number, y: number, w: number, h: number, first: number, count: number, data: Float32Array): boolean {
    if (block < 0 || block >= this.blockSamples.length || first !== this.blockSamples[block] || count <= 0 || data.length < count * w * h * 4) return false;
    const stride = w * h * 4;
    const sum = this.sum;
    const lum2 = this.lum2;
    for (let s = 0; s < count; s++) {
      const base = s * stride;
      for (let yy = 0; yy < h; yy++) {
        let o = ((y + yy) * this.width + x) * 4;
        let i = base + yy * w * 4;
        for (let k = 0; k < w * 4; k++) sum[o++] += data[i++];
        let p = (y + yy) * this.width + x;
        for (let xx = 0, j = base + yy * w * 4; xx < w; xx++, j += 4, p++) {
          const l = luminanceF32(data[j], data[j + 1], data[j + 2]);
          lum2[p] += Math.fround(l * l);
        }
      }
    }
    this.blockSamples[block] += count;
    // The tile's count is its least block's.
    const t = this.tiles[Math.floor(y / TILE) * Math.ceil(this.width / TILE) + Math.floor(x / TILE)];
    if (t) {
      let least = Infinity;
      for (let by = Math.floor(t.y / BLOCK); by * BLOCK < t.y + t.h; by++) {
        for (let bx = Math.floor(t.x / BLOCK); bx * BLOCK < t.x + t.w; bx++) least = Math.min(least, this.blockSamples[by * this.blockCols + bx]);
      }
      this.samples[t.index] = least;
    }
    return true;
  }

  /** G2: the sums of `samples` samples of every pixel, as the GPU tracer hands them out (they replace what there is). */
  take(sum: Float32Array, lum2: Float32Array, samples: number): void {
    this.sum.set(sum);
    if (this.lum2.length > 0) this.lum2.set(lum2);
    this.samples.fill(samples);
    this.blockSamples.fill(samples);
    this.filled = this.tiles.length;
  }

  /** G14 (E10): the sums of an adaptive image as the GPU tracer hands them out, with every block's samples (they replace what there is). */
  takeBlocks(sum: Float32Array, lum2: Float32Array, blockSamples: Int32Array): void {
    this.sum.set(sum);
    this.lum2.set(lum2);
    this.blockSamples.set(blockSamples);
    for (const t of this.tiles) {
      let least = Infinity;
      for (let by = Math.floor(t.y / BLOCK); by * BLOCK < t.y + t.h; by++) {
        for (let bx = Math.floor(t.x / BLOCK); bx * BLOCK < t.x + t.w; bx++) least = Math.min(least, this.blockSamples[by * this.blockCols + bx]);
      }
      this.samples[t.index] = least;
    }
    this.filled = this.tiles.length;
  }

  /** E10: the fewest and the most samples of a pixel (with adaptive sampling; else the tiles'). */
  get sampleRange(): { min: number; max: number } {
    const src = this.blockSamples.length > 0 ? this.blockSamples : this.samples;
    let min = Infinity;
    let max = 0;
    for (let i = 0; i < src.length; i++) {
      if (src[i] < min) min = src[i];
      if (src[i] > max) max = src[i];
    }
    return Number.isFinite(min) ? { min, max } : { min: 0, max: 0 };
  }

  /** Every tile has at least one sample. */
  get complete(): boolean {
    return this.filled === this.tiles.length;
  }

  /** Samples every pixel has (the least over the tiles). */
  get minSamples(): number {
    let m = Infinity;
    for (let i = 0; i < this.samples.length; i++) m = Math.min(m, this.samples[i]);
    return Number.isFinite(m) ? m : 0;
  }

  /** Sum of the samples of every tile. */
  get totalSamples(): number {
    let n = 0;
    for (let i = 0; i < this.samples.length; i++) n += this.samples[i];
    return n;
  }

  /**
   * The mean of pixel `p` (Film::resolve: sum times the f32 reciprocal of the count), its colour
   * un-premultiplied for a pixel the background partly shows through. Writes RGBA into `out`.
   */
  meanAt(p: number, n: number, out: number[], s: Float32Array = this.sum): void {
    const inv = Math.fround(1 / n);
    const a = Math.fround(s[p * 4 + 3] * inv);
    let r = Math.fround(s[p * 4] * inv);
    let g = Math.fround(s[p * 4 + 1] * inv);
    let b = Math.fround(s[p * 4 + 2] * inv);
    if (a < OPAQUE) {
      if (a > 0) {
        r = Math.fround(r / a);
        g = Math.fround(g / a);
        b = Math.fround(b / a);
      } else r = g = b = 0;
    }
    out[0] = r;
    out[1] = g;
    out[2] = b;
    out[3] = a;
  }

  /** Converts one tile to 8-bit RGBA (straight alpha) with a display curve, into `out` (w * h * 4). */
  tileBytes(index: number, curve: DisplayCurve, out: Uint8ClampedArray): void {
    const t = this.tiles[index];
    const shown = this.shownSums;
    const tileN = shown ? this.shownCount : this.samples[index];
    // E10: an adaptive accumulation's pixels have their blocks' counts (a shown image has one count).
    const perBlock = !shown && this.blockSamples.length > 0;
    const src = shown ?? this.sum;
    const px = [0, 0, 0, 0];
    let o = 0;
    for (let y = 0; y < t.h; y++) {
      for (let x = 0; x < t.w; x++, o += 4) {
        const n = perBlock ? this.blockSamples[Math.floor((t.y + y) / BLOCK) * this.blockCols + Math.floor((t.x + x) / BLOCK)] : tileN;
        if (n === 0) {
          out[o] = out[o + 1] = out[o + 2] = out[o + 3] = 0;
          continue;
        }
        this.meanAt((t.y + y) * this.width + t.x + x, n, px, src);
        curve.pixel(px[0], px[1], px[2], out, o);
        out[o + 3] = alphaByte(px[3]);
      }
    }
  }

  /**
   * The whole image as straight linear RGBA: the mean of every pixel of what is shown (a pixel without samples is
   * nothing). What the image adjustments read (core/image-finish.ts, render/finish-view.ts).
   */
  straightImage(out: Float32Array = new Float32Array(this.width * this.height * 4)): Float32Array {
    const shown = this.shownSums;
    const perBlock = !shown && this.blockSamples.length > 0;
    const src = shown ?? this.sum;
    const px = [0, 0, 0, 0];
    for (const t of this.tiles) {
      const tileN = shown ? this.shownCount : this.samples[t.index];
      for (let y = 0; y < t.h; y++) {
        let p = (t.y + y) * this.width + t.x;
        for (let x = 0; x < t.w; x++, p++) {
          const n = perBlock ? this.blockSamples[Math.floor((t.y + y) / BLOCK) * this.blockCols + Math.floor((t.x + x) / BLOCK)] : tileN;
          if (n === 0) {
            out[p * 4] = out[p * 4 + 1] = out[p * 4 + 2] = out[p * 4 + 3] = 0;
            continue;
          }
          this.meanAt(p, n, px, src);
          out[p * 4] = px[0];
          out[p * 4 + 1] = px[1];
          out[p * 4 + 2] = px[2];
          out[p * 4 + 3] = px[3];
        }
      }
    }
    return out;
  }

  /**
   * L9, the light meter: the Rec. 709 luminance (linear, before the exposure) of the pixel at (x, y) as the image on
   * screen shows it (the denoised sums while a denoised image is shown), or null where it has no samples yet.
   */
  luminanceAt(x: number, y: number): number | null {
    if (x < 0 || y < 0 || x >= this.width || y >= this.height) return null;
    const shown = this.shownSums;
    const perBlock = !shown && this.blockSamples.length > 0;
    const tile = this.tiles[Math.floor(y / TILE) * Math.ceil(this.width / TILE) + Math.floor(x / TILE)];
    if (!tile) return null;
    const n = shown ? this.shownCount : perBlock ? this.blockSamples[Math.floor(y / BLOCK) * this.blockCols + Math.floor(x / BLOCK)] : this.samples[tile.index];
    if (!(n > 0)) return null;
    const px = [0, 0, 0, 0];
    this.meanAt(y * this.width + x, n, px, shown ?? this.sum);
    return luminance(px[0], px[1], px[2]);
  }

  /** The whole image as 8-bit RGBA with a display curve (tiles without samples are transparent). */
  imageBytes(curve: DisplayCurve, out: Uint8ClampedArray = new Uint8ClampedArray(this.width * this.height * 4)): Uint8ClampedArray {
    const tile = new Uint8ClampedArray(TILE * TILE * 4);
    for (const t of this.tiles) {
      this.tileBytes(t.index, curve, tile);
      for (let y = 0; y < t.h; y++) out.set(tile.subarray(y * t.w * 4, (y + 1) * t.w * 4), ((t.y + y) * this.width + t.x) * 4);
    }
    return out;
  }
}

/** Coverage to an 8-bit alpha. */
export function alphaByte(a: number): number {
  return a >= OPAQUE ? 255 : a > 0 ? Math.round(a * 255) : 0;
}

/**
 * The exact 8-bit conversion of accumulated sums (Render): every pixel had `samples` samples; RGBA
 * sums in, straight RGBA bytes out, as `Film::to_srgb8_tonemapped` (for opaque pixels, bit for
 * bit). Workers run it on slices of the image in parallel.
 */
export function exactBytes(sum: Float32Array, samples: number, ev: number, tonemap: number, out: Uint8ClampedArray = new Uint8ClampedArray(sum.length)): Uint8ClampedArray {
  const gain = exposureGain(ev);
  const curve = toneCurve(tonemap);
  const inv = Math.fround(1 / Math.max(1, samples));
  const tmp = [0, 0, 0];
  const f = Math.fround;
  for (let i = 0; i < sum.length; i += 4) {
    const a = f(sum[i + 3] * inv);
    let r = f(sum[i] * inv);
    let g = f(sum[i + 1] * inv);
    let b = f(sum[i + 2] * inv);
    if (a < OPAQUE) {
      if (a > 0) {
        r = f(r / a);
        g = f(g / a);
        b = f(b / a);
      } else r = g = b = 0;
    }
    exactPixel(r, g, b, gain, curve, out, i, tmp);
    out[i + 3] = alphaByte(a);
  }
  return out;
}

/** `(srgb_encode(v) × 65535 + 0.5)` as a 16-bit word: the 8-bit rule of the engine, at 16 bits. */
export function toWord(display: number): number {
  const v = Math.fround(Math.fround(srgbEncode(display) * 65535) + 0.5);
  if (!(v > 0)) return 0;
  return v >= 65535 ? 65535 : Math.floor(v);
}

/** Coverage to a 16-bit alpha. */
export function alphaWord(a: number): number {
  return a >= OPAQUE ? 65535 : a > 0 ? Math.round(a * 65535) : 0;
}

/**
 * The 16-bit conversion of accumulated sums (a 16-bit PNG): the same exposure, curve and encoding
 * as `exactBytes`, quantised to 16 bits instead of 8. Straight RGBA words out.
 */
export function exactWords16(sum: Float32Array, samples: number, ev: number, tonemap: number, out: Uint16Array = new Uint16Array(sum.length)): Uint16Array {
  const gain = exposureGain(ev);
  const curve = toneCurve(tonemap);
  const inv = Math.fround(1 / Math.max(1, samples));
  const tmp = [0, 0, 0];
  const f = Math.fround;
  for (let i = 0; i < sum.length; i += 4) {
    const a = f(sum[i + 3] * inv);
    let r = f(sum[i] * inv);
    let g = f(sum[i + 1] * inv);
    let b = f(sum[i + 2] * inv);
    if (a < OPAQUE) {
      if (a > 0) {
        r = f(r / a);
        g = f(g / a);
        b = f(b / a);
      } else r = g = b = 0;
    }
    applyCurve(curve, f(r * gain), f(g * gain), f(b * gain), tmp);
    out[i] = toWord(tmp[0]);
    out[i + 1] = toWord(tmp[1]);
    out[i + 2] = toWord(tmp[2]);
    out[i + 3] = alphaWord(a);
  }
  return out;
}

/** K8: the 16-bit picture of an opaque linear RGB plane (a pass of light): the exposure, curve and encoding of `exactWords16`. RGB words out. */
export function rgbWords16(rgb: Float32Array, ev: number, tonemap: number): Uint16Array {
  const gain = exposureGain(ev);
  const curve = toneCurve(tonemap);
  const out = new Uint16Array(rgb.length);
  const tmp = [0, 0, 0];
  const f = Math.fround;
  for (let i = 0; i < rgb.length; i += 3) {
    applyCurve(curve, f(rgb[i] * gain), f(rgb[i + 1] * gain), f(rgb[i + 2] * gain), tmp);
    out[i] = toWord(tmp[0]);
    out[i + 1] = toWord(tmp[1]);
    out[i + 2] = toWord(tmp[2]);
  }
  return out;
}

/**
 * Scene-linear RGBA for an EXR: the mean of the samples times the exposure gain, no curve, no
 * encoding, alpha premultiplied (the convention of OpenEXR).
 */
export function linearRgba(sum: Float32Array, samples: number, ev: number, out: Float32Array = new Float32Array(sum.length)): Float32Array {
  const gain = Math.fround(exposureGain(ev));
  const inv = Math.fround(1 / Math.max(1, samples));
  const f = Math.fround;
  for (let i = 0; i < sum.length; i += 4) {
    out[i] = f(f(sum[i] * inv) * gain);
    out[i + 1] = f(f(sum[i + 1] * inv) * gain);
    out[i + 2] = f(f(sum[i + 2] * inv) * gain);
    const a = f(sum[i + 3] * inv);
    out[i + 3] = a >= OPAQUE ? 1 : a;
  }
  return out;
}

// ------------------------------------------------------------------ straight linear images (X3c)

/**
 * The exact conversions of a straight-alpha linear image: the render's average with its colour already divided by
 * its coverage (what the desktop launcher hands the AI and gets back from it, `linear_of` of
 * engine/crates/rt-app/src/ai/post.rs). Every pixel takes the same steps as in `exactBytes`, `exactWords16` and
 * `linearRgba` after their division, so an image nothing changed is the engine's own file: bit for bit at 8 and 16
 * bits, and in EXR for every opaque pixel (a partly transparent one is premultiplied again, within an f32 rounding).
 */
export function straightBytes(rgba: Float32Array, ev: number, tonemap: number, out: Uint8ClampedArray = new Uint8ClampedArray(rgba.length)): Uint8ClampedArray {
  const gain = exposureGain(ev);
  const curve = toneCurve(tonemap);
  const tmp = [0, 0, 0];
  for (let i = 0; i < rgba.length; i += 4) {
    exactPixel(rgba[i], rgba[i + 1], rgba[i + 2], gain, curve, out, i, tmp);
    out[i + 3] = alphaByte(rgba[i + 3]);
  }
  return out;
}

/** 16-bit PNG words of a straight-alpha linear image, as `exactWords16`. */
export function straightWords16(rgba: Float32Array, ev: number, tonemap: number, out: Uint16Array = new Uint16Array(rgba.length)): Uint16Array {
  const gain = exposureGain(ev);
  const curve = toneCurve(tonemap);
  const tmp = [0, 0, 0];
  const f = Math.fround;
  for (let i = 0; i < rgba.length; i += 4) {
    applyCurve(curve, f(rgba[i] * gain), f(rgba[i + 1] * gain), f(rgba[i + 2] * gain), tmp);
    out[i] = toWord(tmp[0]);
    out[i + 1] = toWord(tmp[1]);
    out[i + 2] = toWord(tmp[2]);
    out[i + 3] = alphaWord(rgba[i + 3]);
  }
  return out;
}

/**
 * C3: a straight-alpha linear image as the display picture in linear light, before any transfer curve: exposure and view
 * transform, between 0 and 1 (Rec.709), alpha as `alphaByte` and `alphaWord` read it. `encodeDisplay` of
 * core/colour-space.ts turns it into the pixels of a space; with sRGB they are `straightBytes` and `straightWords16`.
 */
export function straightDisplay(rgba: Float32Array, ev: number, tonemap: number, out: Float32Array = new Float32Array(rgba.length)): Float32Array {
  const gain = exposureGain(ev);
  const curve = toneCurve(tonemap);
  const tmp = [0, 0, 0];
  const f = Math.fround;
  for (let i = 0; i < rgba.length; i += 4) {
    applyCurve(curve, f(rgba[i] * gain), f(rgba[i + 1] * gain), f(rgba[i + 2] * gain), tmp);
    for (let c = 0; c < 3; c++) out[i + c] = tmp[c] > 0 ? Math.min(1, tmp[c]) : 0;
    out[i + 3] = rgba[i + 3] >= OPAQUE ? 1 : rgba[i + 3];
  }
  return out;
}

/** EXR data (premultiplied, with the exposure) of a straight-alpha linear image, as `linearRgba`. */
export function straightExr(rgba: Float32Array, ev: number, out: Float32Array = new Float32Array(rgba.length)): Float32Array {
  const gain = Math.fround(exposureGain(ev));
  const f = Math.fround;
  for (let i = 0; i < rgba.length; i += 4) {
    const a = rgba[i + 3];
    const opaque = a >= OPAQUE;
    for (let c = 0; c < 3; c++) out[i + c] = f((opaque ? rgba[i + c] : f(rgba[i + c] * a)) * gain);
    out[i + 3] = opaque ? 1 : a;
  }
  return out;
}

/**
 * Scene-linear RGBA with **straight** alpha for a 32-bit TIFF or a DNG: the mean of the samples with its
 * colour divided by its coverage where the pixel is partly transparent, times the exposure gain, no curve
 * (`linearRgba` premultiplies, as OpenEXR does; a TIFF declares unassociated alpha). For an opaque pixel it is
 * `linearRgba`, bit for bit.
 */
export function straightLinearRgba(sum: Float32Array, samples: number, ev: number, out: Float32Array = new Float32Array(sum.length)): Float32Array {
  const gain = Math.fround(exposureGain(ev));
  const inv = Math.fround(1 / Math.max(1, samples));
  const f = Math.fround;
  for (let i = 0; i < sum.length; i += 4) {
    const a = f(sum[i + 3] * inv);
    let r = f(sum[i] * inv);
    let g = f(sum[i + 1] * inv);
    let b = f(sum[i + 2] * inv);
    if (a < OPAQUE) {
      if (a > 0) {
        r = f(r / a);
        g = f(g / a);
        b = f(b / a);
      } else r = g = b = 0;
    }
    out[i] = f(r * gain);
    out[i + 1] = f(g * gain);
    out[i + 2] = f(b * gain);
    out[i + 3] = a >= OPAQUE ? 1 : a;
  }
  return out;
}

/** The same for a straight-alpha linear image (the AI's output, `straightExr` without the premultiplication). */
export function straightLinear(rgba: Float32Array, ev: number, out: Float32Array = new Float32Array(rgba.length)): Float32Array {
  const gain = Math.fround(exposureGain(ev));
  const f = Math.fround;
  for (let i = 0; i < rgba.length; i += 4) {
    for (let c = 0; c < 3; c++) out[i + c] = f(rgba[i + c] * gain);
    out[i + 3] = rgba[i + 3] >= OPAQUE ? 1 : rgba[i + 3];
  }
  return out;
}

/** The straight-alpha linear image of accumulated sums, as the launcher's `linear_of` gives it (tests). */
export function straightOf(sum: Float32Array, samples: number, out: Float32Array = new Float32Array(sum.length)): Float32Array {
  const inv = Math.fround(1 / Math.max(1, samples));
  const f = Math.fround;
  for (let i = 0; i < sum.length; i += 4) {
    const a = f(sum[i + 3] * inv);
    let r = f(sum[i] * inv);
    let g = f(sum[i + 1] * inv);
    let b = f(sum[i + 2] * inv);
    if (a < OPAQUE) {
      if (a > 0) {
        r = f(r / a);
        g = f(g / a);
        b = f(b / a);
      } else r = g = b = 0;
    }
    out[i] = r;
    out[i + 1] = g;
    out[i + 2] = b;
    out[i + 3] = a >= OPAQUE ? 1 : a;
  }
  return out;
}
