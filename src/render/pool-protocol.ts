// Messages between the path tracer (main thread) and its workers.

import type { DenoisePreset } from './denoise';

export type WorkerRequest =
  /** Instantiate this compiled rt.wasm. */
  | { type: 'init'; module: WebAssembly.Module }
  /** Load an RSB (`full`) or update the loaded scene with one that has no meshes. */
  | { type: 'scene'; id: number; bytes: ArrayBuffer; full: boolean }
  /**
   * Render samples first .. first + count - 1 of these tiles (x, y, w, h, index each). With `passes` (a
   * core/passes.ts mask; Render only), also the albedo of every sample and, in the job whose `first` is 0,
   * the exact planes of every tile (phase X2); N2: and, with the alpha bit, its coverage of every sample; K8: and, with the
   * bits of the image's paths, the shadow and the reflection of every sample.
   */
  | { type: 'job'; generation: number; tiles: Int32Array; first: number; count: number; passes?: number }
  /**
   * E10, a round of adaptive sampling: `count`-sample runs of these blocks (x, y, w, h, block, first sample, samples
   * each, `rt_render_block_rgba`), sample j of each with the photon map of `iteration + j`. K8: with the bits of the image's
   * paths in `passes`, those passes of every sample too.
   */
  | { type: 'blocks'; generation: number; items: Int32Array; iteration: number; passes?: number }
  /** Stop the job of this generation (only that one). */
  | { type: 'cancel'; generation: number }
  /** Convert accumulated RGBA sums of `samples` samples to 8-bit pixels, exactly. */
  | { type: 'tonemap'; id: number; sum: ArrayBuffer; samples: number; ev: number; tonemap: number }
  /**
   * E5b-1: denoise image rows `y0 .. y1` of a `width × height` image of `samples` samples, from rows `lo .. hi`
   * (`input`: render/denoise.ts `packBand`) with `rt_denoise`; U11: `preset` VIEWPORT, the viewport's lighter filter
   * (`rt_denoise_with`); U11b: `strength` 0..1 blends the noisy image back in (absent: 1).
   */
  | { type: 'denoise'; id: number; width: number; height: number; samples: number; y0: number; y1: number; lo: number; hi: number; input: ArrayBuffer; preset?: DenoisePreset; strength?: number };

export type WorkerReply =
  /**
   * M2b: `features`, the engine's `rt_features` (absent, or 0, in an rt.wasm of before: it reads no textures). D1:
   * `denoise`, whether this rt.wasm exports the denoiser (an older build does not; absent: not said).
   */
  | { type: 'ready'; version: number; features?: number; denoise?: boolean }
  | { type: 'failed'; reason: string }
  /** The scene is loaded; E5b-1: `caustics`, the caustic photons per sample it renders (0: none; `rt_scene_caustics`). */
  | { type: 'scene'; id: number; error: string | null; caustics?: number }
  /**
   * A tile's samples. With passes: `albedo`, `count` samples of `w * h * 3` floats each, N2: `alpha`, `count` samples of
   * `w * h` floats each, and once (the job with `first` 0) `exact`, the tile's exact planes in key order
   * (render/pass-planes.ts); K8: `paths`, `count` samples of the passes of the image's paths (`PassAccumulator.addPaths`).
   */
  | { type: 'tile'; generation: number; index: number; first: number; count: number; data: Float32Array; albedo?: Float32Array; alpha?: Float32Array; paths?: Float32Array; exact?: Uint32Array; guideAlbedo?: Float32Array; guideNormal?: Float32Array; block?: { x: number; y: number; w: number; h: number } }
  | { type: 'done'; generation: number }
  | { type: 'error'; generation: number; reason: string }
  | { type: 'pixels'; id: number; bytes: Uint8ClampedArray }
  /** E5b-1: the denoised RGBA sums of the rows asked for, or why not. */
  | { type: 'denoised'; id: number; data: Float32Array | null; error?: string };
