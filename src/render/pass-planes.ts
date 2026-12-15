// The engine's exact passes on the page (phase X2, AI-POST.md §7.4; the contract is core/passes.ts): how the
// planes come out of rt.wasm tile by tile and are put together, and the reader of the launcher's `RPP1` file.
// No DOM and no workers here, so the tests run it in Node, with the real rt.wasm where it is built.
//
//   - Per tile, `rt_render_tile_passes` gives the exact planes (normal, depth, the ids, coc: one ray through
//     each pixel's centre) once, and `rt_render_tile_albedo` the albedo of every sample (N2: and
//     `rt_render_tile_alpha` the coverage of every sample). `PassAccumulator` adds the samples in index order in
//     f32 (a Float32Array rounds every sum) and divides by the f32 reciprocal of their count, like
//     `Film::resolve` and the image's `Accumulator`, so the planes are the native engine's bit for bit
//     (engine/tools/wasm-parity.mjs and tests/passes-wasm.test.ts).
//   - K8: the passes of the image's own paths (the shadow and the reflection) come with the image's samples:
//     `rt_render_tile_paths` and `rt_render_block_paths` give the sample's RGBA and their planes after it, and
//     `addPaths` sums them per pixel, the blocks of adaptive sampling too.
//   - `RPP1` (engine/crates/rt-app/src/kept.rs): 32 bytes of header (magic, header length, width, height,
//     mask, samples, render id, 0), then the planes of the mask in key order, little-endian words.

import { PASS_CHANNELS, PASS_KEYS, passMask, PATH_PASS_KEYS, type PassKey, type RenderPasses } from '../core/passes';
import type { Tile } from './tiles';
import { keysOfMask, parsePasses, PASSES_HEADER, PASSES_MAGIC } from '../core/passes-file';

export { keysOfMask, parsePasses, PASSES_HEADER, PASSES_MAGIC };

/** Bit of the albedo, a pass that follows the samples. */
export const ALBEDO_BIT = 1;
/** Bit of the normal. */
export const NORMAL_BIT = 1 << PASS_KEYS.indexOf('normal');
/** N2: bit of the alpha, the other pass that follows the samples. */
export const ALPHA_BIT = 1 << PASS_KEYS.indexOf('alpha');
/** The passes that follow the samples of the image. */
export const SAMPLED_BITS = ALBEDO_BIT | ALPHA_BIT;
/** K8: the passes that come with the image's own paths. */
export const PATH_BITS = passMask(PATH_PASS_KEYS);
/** K8: bit of the shadow, whose mean is over the samples off the objects. */
export const SHADOW_BIT = passMask(['shadow']);
/** The passes of the centre ray (all but the sampled ones and those of the image's paths). */
export const EXACT_BITS = ((1 << PASS_KEYS.length) - 1) & ~(SAMPLED_BITS | PATH_BITS);

/**
 * E15: bit 30 of a job's pass mask (rt_core::passes::PASS_GUIDE_GLASS): not a pass of the contract (no key, no plane, outside
 * `PASS_KEYS`) but the denoiser's guides through glass, rendered beside the albedo: `rt_render_tile_guide_albedo` for every
 * sample and `rt_render_tile_guide_normal` once per tile. Kept apart from the contract's planes, which `resolve()` returns
 * as they are (what the AI receives); only `resolveForDenoise()` takes them.
 */
export const GUIDE_GLASS_BIT = 1 << 30;

/** Words per pixel of the known passes of `mask` together. */
export function wordsPerPixel(mask: number): number {
  return keysOfMask(mask).reduce((n, k) => n + PASS_CHANNELS[k], 0);
}

/**
 * K8: floats per pixel of one sample of the passes of the image's paths of `mask`, after its RGBA: their channels in key
 * order, the shadow with its weight (`rt_wasm::path_floats` less the four of the RGBA).
 */
export function pathFloats(mask: number): number {
  return wordsPerPixel(mask & PATH_BITS) + (mask & SHADOW_BIT ? 1 : 0);
}

const isId = (k: PassKey) => k === 'partId' || k === 'materialId';

/** A plane of `n` pixels as the contract has it at the start: background (depth +∞, the rest 0). */
function blank(k: PassKey, n: number): Float32Array | Uint32Array {
  if (isId(k)) return new Uint32Array(n);
  const p = new Float32Array(n * PASS_CHANNELS[k]);
  if (k === 'depth') p.fill(Infinity);
  return p;
}

/** The passes of a render being rendered, tile by tile. */
export class PassAccumulator {
  readonly width: number;
  readonly height: number;
  /** The known passes asked for. */
  readonly mask: number;
  readonly tiles: readonly Tile[];
  /** Albedo sums, 3 per pixel (empty without the albedo). */
  readonly albedoSum: Float32Array;
  /** Albedo samples summed into each tile. */
  readonly albedoSamples: Int32Array;
  /** The sample index each tile's albedo continues from. */
  private readonly albedoNext: Int32Array;
  /** N2: alpha (coverage) sums, 1 per pixel (empty without the alpha), and the samples summed into each tile. */
  readonly alphaSum: Float32Array;
  readonly alphaSamples: Int32Array;
  private readonly alphaNext: Int32Array;
  /** U11, a live viewport's guides: the albedo may skip samples (it is rendered while the switch is on), in index order still. */
  private readonly gaps: boolean;
  private readonly planes = new Map<PassKey, Float32Array | Uint32Array>();
  /** K8: the sums of the passes of the image's paths, the samples off the objects the shadow is divided by, and the samples of every pixel. */
  private readonly pathSums = new Map<PassKey, Float32Array>();
  private readonly shadowWeight: Float32Array;
  private readonly pathSamples: Uint32Array;
  /** E15: the albedo sums of the guide through glass (3 per pixel) and its normal; empty without `GUIDE_GLASS_BIT` (and the albedo). */
  private readonly guideAlbedoSum: Float32Array;
  private readonly guideNormal: Float32Array;

  constructor(width: number, height: number, mask: number, tiles: readonly Tile[], opts: { gaps?: boolean } = {}) {
    this.width = width;
    this.height = height;
    this.mask = mask & ((1 << PASS_KEYS.length) - 1);
    const guides = (mask & GUIDE_GLASS_BIT) !== 0 && (this.mask & ALBEDO_BIT) !== 0 && (this.mask & NORMAL_BIT) !== 0;
    this.guideAlbedoSum = new Float32Array(guides ? width * height * 3 : 0);
    this.guideNormal = new Float32Array(guides ? width * height * 3 : 0);
    this.tiles = tiles;
    const n = width * height;
    this.albedoSum = new Float32Array(this.mask & ALBEDO_BIT ? n * 3 : 0);
    this.albedoSamples = new Int32Array(tiles.length);
    this.albedoNext = new Int32Array(tiles.length);
    this.alphaSum = new Float32Array(this.mask & ALPHA_BIT ? n : 0);
    this.alphaSamples = new Int32Array(tiles.length);
    this.alphaNext = new Int32Array(tiles.length);
    this.gaps = opts.gaps === true;
    for (const k of keysOfMask(this.mask & EXACT_BITS)) this.planes.set(k, blank(k, n));
    for (const k of keysOfMask(this.mask & PATH_BITS)) this.pathSums.set(k, new Float32Array(n * PASS_CHANNELS[k]));
    this.shadowWeight = new Float32Array(this.mask & SHADOW_BIT ? n : 0);
    this.pathSamples = new Uint32Array(this.mask & PATH_BITS ? n : 0);
  }

  /** The exact passes asked for. */
  get exactMask(): number {
    return this.mask & EXACT_BITS;
  }

  /**
   * Adds `count` albedo samples of tile `index` (each `w * h * 3` floats), which must continue where the
   * tile stopped (samples in index order, like the image; with `gaps`, any later sample); anything else is
   * refused and false returned.
   */
  addAlbedo(index: number, first: number, count: number, data: Float32Array, guide?: Float32Array): boolean {
    const t = this.tiles[index];
    const next = this.albedoNext[index];
    if (!(this.mask & ALBEDO_BIT) || !t || (this.gaps ? first < next : first !== next) || count <= 0 || data.length < count * t.w * t.h * 3) return false;
    const stride = t.w * t.h * 3;
    const sum = this.albedoSum;
    // E15: the guide through glass of the same samples, summed with them (their count is the albedo's).
    const gSum = guide && this.guideAlbedoSum.length > 0 && guide.length >= count * stride ? this.guideAlbedoSum : null;
    for (let s = 0; s < count; s++) {
      for (let y = 0; y < t.h; y++) {
        let o = ((t.y + y) * this.width + t.x) * 3;
        let i = s * stride + y * t.w * 3;
        for (let x = 0; x < t.w * 3; x++) sum[o++] += data[i++];
        if (gSum) {
          o -= t.w * 3;
          i -= t.w * 3;
          for (let x = 0; x < t.w * 3; x++) gSum[o++] += guide![i++];
        }
      }
    }
    this.albedoSamples[index] += count;
    this.albedoNext[index] = first + count;
    return true;
  }

  /** N2: the alpha counterpart of `addAlbedo`: `count` samples of tile `index`, each `w * h` coverages. */
  addAlpha(index: number, first: number, count: number, data: Float32Array): boolean {
    const t = this.tiles[index];
    const next = this.alphaNext[index];
    if (!(this.mask & ALPHA_BIT) || !t || (this.gaps ? first < next : first !== next) || count <= 0 || data.length < count * t.w * t.h) return false;
    const stride = t.w * t.h;
    const sum = this.alphaSum;
    for (let s = 0; s < count; s++) {
      for (let y = 0; y < t.h; y++) {
        let o = (t.y + y) * this.width + t.x;
        let i = s * stride + y * t.w;
        for (let x = 0; x < t.w; x++) sum[o++] += data[i++];
      }
    }
    this.alphaSamples[index] += count;
    this.alphaNext[index] = first + count;
    return true;
  }

  /** K8: the passes of the image's paths asked for. */
  get pathMask(): number {
    return this.mask & PATH_BITS;
  }

  /**
   * K8: adds `count` samples of the passes of the image's paths over the rectangle `(x, y, w, h)` (a tile, or a block of
   * an adaptive round), which must continue where its pixels stopped (`first` samples so far, as the image's own). Each
   * sample is `w * h * pathFloats(pathMask)` floats, plane by plane: the shadow then its weight, then the others in key
   * order.
   */
  addPaths(x: number, y: number, w: number, h: number, first: number, count: number, data: Float32Array): boolean {
    const floats = pathFloats(this.pathMask);
    const n = w * h;
    if (floats === 0 || count <= 0 || data.length < count * n * floats || x + w > this.width || y + h > this.height || this.pathSamples[y * this.width + x] !== first) return false;
    const add = (sum: Float32Array, channels: number, from: number) => {
      for (let row = 0; row < h; row++) {
        let o = ((y + row) * this.width + x) * channels;
        let i = from + row * w * channels;
        for (let k = 0; k < w * channels; k++) sum[o++] += data[i++];
      }
    };
    for (let s = 0; s < count; s++) {
      let at = s * n * floats;
      for (const [k, sum] of this.pathSums) {
        add(sum, PASS_CHANNELS[k], at);
        at += n * PASS_CHANNELS[k];
        if (k !== 'shadow') continue;
        add(this.shadowWeight, 1, at);
        at += n;
      }
    }
    for (let row = 0; row < h; row++) {
      const o = (y + row) * this.width + x;
      for (let k = 0; k < w; k++) this.pathSamples[o + k] += count;
    }
    return true;
  }

  /** Puts the exact planes of tile `index` (`rt_render_tile_passes` of `exactMask`: planes in key order) in place. */
  setExact(index: number, words: Uint32Array): boolean {
    const t = this.tiles[index];
    const n = t ? t.w * t.h : 0;
    if (!t || words.length < n * wordsPerPixel(this.exactMask)) return false;
    let o = 0;
    for (const k of keysOfMask(this.exactMask)) {
      const c = PASS_CHANNELS[k];
      const plane = this.planes.get(k)!;
      // The plane's own words: a Float32Array view of a Uint32Array copies the bits as they are.
      const bits = plane instanceof Uint32Array ? plane : new Uint32Array(plane.buffer, plane.byteOffset, plane.length);
      for (let y = 0; y < t.h; y++) bits.set(words.subarray(o + y * t.w * c, o + (y + 1) * t.w * c), ((t.y + y) * this.width + t.x) * c);
      o += n * c;
    }
    return true;
  }

  /** E15: puts the guide normal of tile `index` (`rt_render_tile_guide_normal`: `w * h * 3` floats) in place. */
  setGuideNormal(index: number, data: Float32Array): boolean {
    const t = this.tiles[index];
    if (!t || this.guideNormal.length === 0 || data.length < t.w * t.h * 3) return false;
    for (let y = 0; y < t.h; y++) this.guideNormal.set(data.subarray(y * t.w * 3, (y + 1) * t.w * 3), ((t.y + y) * this.width + t.x) * 3);
    return true;
  }

  /** E15: true when this accumulator makes the guides through glass. */
  get hasGuides(): boolean {
    return this.guideAlbedoSum.length > 0;
  }

  /**
   * E15: the passes as `resolve()` gives them, but with the albedo and the normal the denoiser's guides through glass
   * (the albedo divided by the albedo's sample count, `Film::resolve`'s rule). What the denoiser reads, and never what is
   * handed to a caller as the passes of a render.
   */
  resolveForDenoise(): RenderPasses {
    const out = this.resolve();
    if (!this.hasGuides) return out;
    const albedo = new Float32Array(this.guideAlbedoSum.length);
    for (const t of this.tiles) {
      const n = this.albedoSamples[t.index];
      if (n <= 0) continue;
      const inv = Math.fround(1 / n);
      for (let y = 0; y < t.h; y++) {
        const o = ((t.y + y) * this.width + t.x) * 3;
        for (let x = 0; x < t.w * 3; x++) albedo[o + x] = Math.fround(this.guideAlbedoSum[o + x] * inv);
      }
    }
    out.albedo = albedo;
    out.normal = this.guideNormal.slice();
    return out;
  }

  /** The finished passes: the albedo divided by its sample count as `Film::resolve` does, the exact planes as they are. */
  resolve(): RenderPasses {
    const out: RenderPasses = { width: this.width, height: this.height };
    if (this.mask & ALBEDO_BIT) {
      const albedo = new Float32Array(this.albedoSum.length);
      for (const t of this.tiles) {
        const n = this.albedoSamples[t.index];
        if (n <= 0) continue;
        const inv = Math.fround(1 / n);
        for (let y = 0; y < t.h; y++) {
          const o = ((t.y + y) * this.width + t.x) * 3;
          for (let x = 0; x < t.w * 3; x++) albedo[o + x] = Math.fround(this.albedoSum[o + x] * inv);
        }
      }
      out.albedo = albedo;
    }
    if (this.mask & ALPHA_BIT) {
      const alpha = new Float32Array(this.alphaSum.length);
      for (const t of this.tiles) {
        const n = this.alphaSamples[t.index];
        if (n <= 0) continue;
        const inv = Math.fround(1 / n);
        for (let y = 0; y < t.h; y++) {
          const o = (t.y + y) * this.width + t.x;
          for (let x = 0; x < t.w; x++) alpha[o + x] = Math.fround(this.alphaSum[o + x] * inv);
        }
      }
      out.alpha = alpha;
    }
    for (const [k, sum] of this.pathSums) {
      // Each pixel by its own samples (the shadow by those off the objects), as `PassFilm::resolve` divides.
      const weight = k === 'shadow' ? this.shadowWeight : this.pathSamples;
      const c = PASS_CHANNELS[k];
      const plane = new Float32Array(sum.length);
      for (let i = 0; i < weight.length; i++) {
        if (weight[i] <= 0) continue;
        const inv = Math.fround(1 / weight[i]);
        for (let j = i * c; j < (i + 1) * c; j++) plane[j] = Math.fround(sum[j] * inv);
      }
      (out as unknown as Record<PassKey, Float32Array>)[k] = plane;
    }
    for (const [k, plane] of this.planes) (out as unknown as Record<PassKey, Float32Array | Uint32Array>)[k] = plane;
    return out;
  }
}

// ------------------------------------------------------------------ rt.wasm, one tile

/** The exports of rt.wasm the passes use. */
export interface RtPassExports {
  memory: WebAssembly.Memory;
  rt_alloc(len: number): number;
  rt_free(ptr: number, len: number): void;
  rt_render_tile_passes(handle: number, x: number, y: number, w: number, h: number, mask: number, out: number): number;
  rt_render_tile_albedo(handle: number, x: number, y: number, w: number, h: number, sample: number, out: number): number;
  /** N2: the coverage of one sample of a tile (`w * h` floats). Absent from an rt.wasm older than N2. */
  rt_render_tile_alpha?(handle: number, x: number, y: number, w: number, h: number, sample: number, out: number): number;
  /** E15: the denoiser's albedo guide through glass of one sample of a tile (`w * h * 3` floats). Absent from an rt.wasm older than E15. */
  rt_render_tile_guide_albedo?(handle: number, x: number, y: number, w: number, h: number, sample: number, out: number): number;
  /** E15: the denoiser's normal guide through glass of a tile (`w * h * 3` floats, one ray per pixel). Absent from an rt.wasm older than E15. */
  rt_render_tile_guide_normal?(handle: number, x: number, y: number, w: number, h: number, out: number): number;
  /** K8: one sample of a tile as RGBA and, after it, its passes of the image's paths. Absent from an rt.wasm older than K8. */
  rt_render_tile_paths?(handle: number, x: number, y: number, w: number, h: number, sample: number, mask: number, out: number): number;
  /** K8: the same of a block of an adaptive round, with the photon map of `iteration`. */
  rt_render_block_paths?(handle: number, x: number, y: number, w: number, h: number, sample: number, iteration: number, mask: number, out: number): number;
}

/** True when a compiled engine can render passes (an rt.wasm older than X2 cannot). */
export function hasPassExports(e: object): e is RtPassExports {
  const x = e as Partial<RtPassExports>;
  return typeof x.rt_render_tile_passes === 'function' && typeof x.rt_render_tile_albedo === 'function';
}

/** N2: true when a compiled engine can render the alpha pass (an rt.wasm older than N2 cannot). */
export function hasAlphaExport(e: object): e is RtPassExports & Required<Pick<RtPassExports, 'rt_render_tile_alpha'>> {
  return typeof (e as Partial<RtPassExports>).rt_render_tile_alpha === 'function';
}

/** E15: true when a compiled engine renders the denoiser's guides through glass (an rt.wasm older than E15 cannot). */
export function hasGuideExports(e: object): e is RtPassExports & Required<Pick<RtPassExports, 'rt_render_tile_guide_albedo' | 'rt_render_tile_guide_normal'>> {
  const x = e as Partial<RtPassExports>;
  return typeof x.rt_render_tile_guide_albedo === 'function' && typeof x.rt_render_tile_guide_normal === 'function';
}

/** K8: true when a compiled engine renders the passes of the image's paths (the shadow and the reflection). */
export function hasPathExports(e: object): e is RtPassExports & Required<Pick<RtPassExports, 'rt_render_tile_paths' | 'rt_render_block_paths'>> {
  const x = e as Partial<RtPassExports>;
  return typeof x.rt_render_tile_paths === 'function' && typeof x.rt_render_block_paths === 'function';
}

/** A buffer in wasm memory that grows as needed. */
export class Scratch {
  ptr = 0;
  len = 0;
  constructor(private readonly rt: RtPassExports) {}
  get(bytes: number): number {
    if (bytes > this.len) {
      if (this.ptr) this.rt.rt_free(this.ptr, this.len);
      this.ptr = this.rt.rt_alloc(bytes);
      this.len = bytes;
    }
    return this.ptr;
  }
  free(): void {
    if (this.ptr) this.rt.rt_free(this.ptr, this.len);
    this.ptr = 0;
    this.len = 0;
  }
}

/** The exact planes of a tile (`mask`'s known exact bits), copied out of wasm memory; a status other than 0 throws. */
export function tileExact(rt: RtPassExports, handle: number, t: { x: number; y: number; w: number; h: number }, mask: number, scratch: Scratch): Uint32Array {
  const words = t.w * t.h * wordsPerPixel(mask & EXACT_BITS);
  const ptr = scratch.get(Math.max(4, words * 4));
  const status = rt.rt_render_tile_passes(handle, t.x, t.y, t.w, t.h, mask & EXACT_BITS, ptr);
  if (status !== 0) throw new Error(`rt_render_tile_passes returned ${status}`);
  // A fresh view: rendering may grow the memory and detach the old buffer.
  return new Uint32Array(rt.memory.buffer, ptr, words).slice();
}

/** The albedo of sample `sample` of a tile into `out` at `offset` (w * h * 3 floats); a status other than 0 throws. */
export function tileAlbedo(rt: RtPassExports, handle: number, t: { x: number; y: number; w: number; h: number }, sample: number, scratch: Scratch, out: Float32Array, offset: number): void {
  const n = t.w * t.h * 3;
  const ptr = scratch.get(n * 4);
  const status = rt.rt_render_tile_albedo(handle, t.x, t.y, t.w, t.h, sample, ptr);
  if (status !== 0) throw new Error(`rt_render_tile_albedo returned ${status}`);
  out.set(new Float32Array(rt.memory.buffer, ptr, n), offset);
}

/** E15: the guide albedo through glass of sample `sample` of a tile into `out` at `offset` (w * h * 3 floats); a status other than 0 throws. */
export function tileGuideAlbedo(rt: RtPassExports, handle: number, t: { x: number; y: number; w: number; h: number }, sample: number, scratch: Scratch, out: Float32Array, offset: number): void {
  if (!hasGuideExports(rt)) throw new Error('this rt.wasm renders no guides through glass (npm run engine:build)');
  const n = t.w * t.h * 3;
  const ptr = scratch.get(n * 4);
  const status = rt.rt_render_tile_guide_albedo(handle, t.x, t.y, t.w, t.h, sample, ptr);
  if (status !== 0) throw new Error(`rt_render_tile_guide_albedo returned ${status}`);
  out.set(new Float32Array(rt.memory.buffer, ptr, n), offset);
}

/** E15: the guide normal through glass of a tile (w * h * 3 floats), copied out of wasm memory; a status other than 0 throws. */
export function tileGuideNormal(rt: RtPassExports, handle: number, t: { x: number; y: number; w: number; h: number }, scratch: Scratch): Float32Array {
  if (!hasGuideExports(rt)) throw new Error('this rt.wasm renders no guides through glass (npm run engine:build)');
  const n = t.w * t.h * 3;
  const ptr = scratch.get(n * 4);
  const status = rt.rt_render_tile_guide_normal(handle, t.x, t.y, t.w, t.h, ptr);
  if (status !== 0) throw new Error(`rt_render_tile_guide_normal returned ${status}`);
  return new Float32Array(rt.memory.buffer, ptr, n).slice();
}

/** N2: the coverage of sample `sample` of a tile into `out` at `offset` (w * h floats); a status other than 0 throws. */
export function tileAlpha(rt: RtPassExports, handle: number, t: { x: number; y: number; w: number; h: number }, sample: number, scratch: Scratch, out: Float32Array, offset: number): void {
  if (!hasAlphaExport(rt)) throw new Error('this rt.wasm renders no alpha pass (npm run engine:build)');
  const n = t.w * t.h;
  const ptr = scratch.get(n * 4);
  const status = rt.rt_render_tile_alpha(handle, t.x, t.y, t.w, t.h, sample, ptr);
  if (status !== 0) throw new Error(`rt_render_tile_alpha returned ${status}`);
  out.set(new Float32Array(rt.memory.buffer, ptr, n), offset);
}

/**
 * K8: sample `sample` of a tile (or of a block of an adaptive round, with the photon map of `iteration`) with the passes of
 * the image's paths of `mask`: the RGBA into `rgba` at `rgbaAt` (w * h * 4 floats) and the passes into `paths` at `pathsAt`
 * (w * h * `pathFloats(mask)`); a status other than 0 throws.
 */
export function tilePaths(rt: RtPassExports, handle: number, t: { x: number; y: number; w: number; h: number }, sample: number, iteration: number | null, mask: number, scratch: Scratch, rgba: Float32Array, rgbaAt: number, paths: Float32Array, pathsAt: number): void {
  if (!hasPathExports(rt)) throw new Error('this rt.wasm renders no shadow and reflection passes (npm run engine:build)');
  const n = t.w * t.h;
  const floats = n * (4 + pathFloats(mask));
  const ptr = scratch.get(floats * 4);
  const status = iteration === null ? rt.rt_render_tile_paths(handle, t.x, t.y, t.w, t.h, sample, mask & PATH_BITS, ptr) : rt.rt_render_block_paths(handle, t.x, t.y, t.w, t.h, sample, iteration, mask & PATH_BITS, ptr);
  if (status !== 0) throw new Error(`${iteration === null ? 'rt_render_tile_paths' : 'rt_render_block_paths'} returned ${status}`);
  // A fresh view: rendering may grow the memory and detach the old buffer.
  const out = new Float32Array(rt.memory.buffer, ptr, floats);
  rgba.set(out.subarray(0, n * 4), rgbaAt);
  paths.set(out.subarray(n * 4), pathsAt);
}

// ------------------------------------------------------------------ RPP1, the launcher's file
