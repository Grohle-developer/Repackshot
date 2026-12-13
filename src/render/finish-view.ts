// The image adjustments on the viewport (E5b-2a): glow, sharpen, saturation, contrast and vignette drawn by both path
// tracers' views (render/pathtracer.ts, render/native.ts) exactly as a render's file gets them (core/image-finish.ts).
//
// Without adjustments a view draws tile by tile, each as it arrives. With them a tile cannot be drawn alone (a glow
// crosses tiles, a vignette knows the whole picture), so the view is drawn whole: the accumulation as a straight linear
// image, the adjustments, the display curve. That costs more than a tile, so it is done at a cadence, not on every
// frame: no sooner than `FINISH_VIEW_MS` after the last one, and never taking more than a third of the time.

import { finishKey, finishLinear, finishOf, type FinishFrame, type FinishSettings } from '../core/image-finish';
import type { LensFxPlan } from '../core/lens-effects';
import { cameraFrameRect, type CameraState } from '../core/camera';
import type { ImageState } from '../core/store';
import { alphaByte, type Accumulator } from './tiles';
import { exposureGain, type DisplayCurve } from './tonemap';

/** The least time between two whole drawings of a view with adjustments. */
export const FINISH_VIEW_MS = 180;

/**
 * The 8-bit picture of an accumulation with the adjustments (straight RGBA; a pixel without samples is transparent).
 * `frame`: the output frame inside the accumulation, in its pixels (a viewport's); absent, the whole of it (a render's).
 */
export function finishedBytes(acc: Accumulator, curve: DisplayCurve, settings: FinishSettings, frame?: FinishFrame | null, out: Uint8ClampedArray = new Uint8ClampedArray(acc.width * acc.height * 4), scratch?: Float32Array): Uint8ClampedArray {
  const lin = finishLinear(acc.straightImage(scratch), acc.width, acc.height, exposureGain(curve.ev), settings, frame);
  for (let i = 0; i < lin.length; i += 4) {
    curve.pixel(lin[i], lin[i + 1], lin[i + 2], out, i);
    out[i + 3] = alphaByte(lin[i + 3]);
  }
  return out;
}

/**
 * The output frame of a camera inside a view of `viewW` × `viewH` (CSS pixels, core/camera.ts `cameraFrameRect`), in the
 * pixels of an image of `width` × `height` of that view (its canvas, or a gesture's smaller frame).
 */
export function frameInImage(cam: CameraState, viewW: number, viewH: number, width: number, height: number): FinishFrame | null {
  if (!(viewW > 0 && viewH > 0)) return null;
  const r = cameraFrameRect(cam, viewW, viewH);
  const kx = width / viewW;
  const ky = height / viewH;
  return { x: r.x * kx, y: r.y * ky, width: r.width * kx, height: r.height * ky };
}

/** What a view keeps to draw itself with the adjustments. */
export class FinishView {
  private key = '';
  private current: FinishSettings | null = null;
  private nextAt = 0;
  private scratch: Float32Array | null = null;
  private bytes: Uint8ClampedArray<ArrayBuffer> | null = null;
  /** What the last whole drawing took, in ms (0: none yet). */
  lastMs = 0;

  /** Takes the project's adjustments; true when they are not the ones it had (the view must be drawn again). */
  update(image: ImageState, veil = 0, lens: LensFxPlan | null = null): boolean {
    const next = finishOf(image, veil, lens);
    const key = finishKey(next);
    if (key === this.key) return false;
    this.key = key;
    this.current = next;
    // A change is seen at once: the slider under the pointer answers.
    this.nextAt = 0;
    return true;
  }

  /** The adjustments on, or null: the view draws as it always did. */
  get settings(): FinishSettings | null {
    return this.current;
  }

  /** Whether a whole drawing may be made now. */
  due(now: number): boolean {
    return now >= this.nextAt;
  }

  /** The picture of `acc` with the adjustments (`frame`: the output frame inside it), in a buffer kept between drawings. */
  picture(acc: Accumulator, curve: DisplayCurve, frame?: FinishFrame | null): Uint8ClampedArray<ArrayBuffer> {
    const n = acc.width * acc.height * 4;
    if (!this.scratch || this.scratch.length !== n) this.scratch = new Float32Array(n);
    if (!this.bytes || this.bytes.length !== n) this.bytes = new Uint8ClampedArray(n);
    finishedBytes(acc, curve, this.current!, frame, this.bytes, this.scratch);
    return this.bytes;
  }

  /**
   * Draws `acc` whole on a canvas of its size: every tile that has samples (the rest keep what the canvas had, as
   * they do tile by tile).
   */
  draw(ctx: CanvasRenderingContext2D, acc: Accumulator, curve: DisplayCurve, frame?: FinishFrame | null): void {
    const t0 = performance.now();
    const img = new ImageData(this.picture(acc, curve, frame), acc.width, acc.height);
    let whole = acc.shownSamples > 0;
    if (!whole) {
      whole = true;
      for (let i = 0; i < acc.samples.length; i++) if (acc.samples[i] === 0) whole = false;
    }
    if (whole) ctx.putImageData(img, 0, 0);
    else for (const t of acc.tiles) if (acc.samples[t.index] > 0) ctx.putImageData(img, 0, 0, t.x, t.y, t.w, t.h);
    const end = performance.now();
    this.lastMs = end - t0;
    this.nextAt = end + Math.max(FINISH_VIEW_MS, 2 * this.lastMs);
  }
}
