// E5b-2: the render region. The person draws a rectangle on the output frame and only that part of the picture is
// traced. This file is the maths of it, with no DOM and nothing of the engines: the rectangle (fractions of the frame,
// so it survives a change of size), its pixels, the tiles it touches, the sensor window that makes the engine trace
// only those pixels, and the two outputs (the region alone, or the whole frame with the rest empty).
//
// How the engines trace only the region: the camera of the render is the camera of the frame with its sensor cut down
// to the region and moved over it (`windowSensor`: the same millimetres per pixel, a lens shift), so the image the
// engine makes IS the region, pixel for pixel (tests/e5b2-floor-region.test.ts and tests/e5b2-region-engine.test.ts
// compare it with a full render). The CPU, the GPU and the launcher need nothing of their own for it.

/** Where the region goes in the file: only the region (CROP), or the whole frame with the rest transparent (FRAME). */
export type RegionOutput = 'CROP' | 'FRAME';
export const REGION_OUTPUTS: readonly RegionOutput[] = ['CROP', 'FRAME'];

/**
 * The render region, in the render window's settings (undoable, saved with the project). `x0 y0 x1 y1` are fractions of
 * the output frame (0 left / top, 1 right / bottom), so a change of size or of the camera's ratio keeps it where it was.
 */
export interface RenderRegion {
  /** Render only the region. */
  on: boolean;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  /** What the file holds (default CROP: the region alone: exactly what was traced, and a smaller file). */
  output: RegionOutput;
  /** Full mode: the viewport refines only the region (to look at a detail), whatever the render does. */
  viewport: boolean;
}

/** The smallest side of a region, in pixels (a render of a handful of pixels tells nothing). */
export const MIN_REGION_PX = 16;
/** The smallest side of a region as a fraction of the frame, so the drawn rectangle never collapses. */
export const MIN_REGION_FRACTION = 0.02;

export const DEFAULT_REGION: Readonly<RenderRegion> = Object.freeze({ on: false, x0: 0.25, y0: 0.25, x1: 0.75, y1: 0.75, output: 'CROP' as const, viewport: false });

/** A rectangle of pixels of the output frame. */
export interface PixelRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

const unit = (v: number, fallback: number): number => (typeof v === 'number' && Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : fallback);

/**
 * A region from anything: every number clamped to the frame, the corners in order, each side at least
 * `MIN_REGION_FRACTION` (grown from the corner that moved least, so a rectangle at an edge stays inside). Anything
 * that is not a region is `base`.
 */
export function normaliseRegion(raw: unknown, base: RenderRegion = DEFAULT_REGION): RenderRegion {
  if (typeof raw !== 'object' || raw === null) return base;
  const r = raw as Partial<RenderRegion>;
  let x0 = unit(r.x0 as number, base.x0);
  let y0 = unit(r.y0 as number, base.y0);
  let x1 = unit(r.x1 as number, base.x1);
  let y1 = unit(r.y1 as number, base.y1);
  if (x0 > x1) [x0, x1] = [x1, x0];
  if (y0 > y1) [y0, y1] = [y1, y0];
  if (x1 - x0 < MIN_REGION_FRACTION) {
    if (x0 + MIN_REGION_FRACTION <= 1) x1 = x0 + MIN_REGION_FRACTION;
    else {
      x1 = 1;
      x0 = 1 - MIN_REGION_FRACTION;
    }
  }
  if (y1 - y0 < MIN_REGION_FRACTION) {
    if (y0 + MIN_REGION_FRACTION <= 1) y1 = y0 + MIN_REGION_FRACTION;
    else {
      y1 = 1;
      y0 = 1 - MIN_REGION_FRACTION;
    }
  }
  return {
    on: typeof r.on === 'boolean' ? r.on : base.on,
    x0,
    y0,
    x1,
    y1,
    output: REGION_OUTPUTS.includes(r.output as RegionOutput) ? (r.output as RegionOutput) : base.output,
    viewport: typeof r.viewport === 'boolean' ? r.viewport : base.viewport,
  };
}

/** Same region (the settings object is compared by reference by the window's watchers). */
export function sameRegion(a: RenderRegion, b: RenderRegion): boolean {
  return a.on === b.on && a.x0 === b.x0 && a.y0 === b.y0 && a.x1 === b.x1 && a.y1 === b.y1 && a.output === b.output && a.viewport === b.viewport;
}

/**
 * The pixels of the region in a frame of `width × height`: the corners rounded to the nearest pixel, inside the frame,
 * each side at least `MIN_REGION_PX` (or the frame's own side when that is smaller), the rectangle moved inside the
 * frame rather than cut when it had to grow.
 */
export function regionPixels(r: Pick<RenderRegion, 'x0' | 'y0' | 'x1' | 'y1'>, width: number, height: number): PixelRect {
  const W = Math.max(1, Math.round(width));
  const H = Math.max(1, Math.round(height));
  const side = (a: number, b: number, size: number): { at: number; len: number } => {
    const min = Math.min(size, MIN_REGION_PX);
    let lo = Math.round(Math.min(a, b) * size);
    let hi = Math.round(Math.max(a, b) * size);
    lo = Math.min(size, Math.max(0, lo));
    hi = Math.min(size, Math.max(0, hi));
    if (hi - lo < min) {
      hi = lo + min;
      if (hi > size) {
        hi = size;
        lo = size - min;
      }
    }
    return { at: lo, len: hi - lo };
  };
  const x = side(r.x0, r.x1, W);
  const y = side(r.y0, r.y1, H);
  return { x: x.at, y: y.at, w: x.len, h: y.len };
}

/** The region's width over its height, in pixels, for a frame of `width × height`. */
export function regionAspect(r: Pick<RenderRegion, 'x0' | 'y0' | 'x1' | 'y1'>, width: number, height: number): number {
  const p = regionPixels(r, width, height);
  return p.w / p.h;
}

/** The fractions of a pixel rectangle in a frame (what a drag in the viewport hands the store). */
export function fractionsOf(rect: PixelRect, width: number, height: number): Pick<RenderRegion, 'x0' | 'y0' | 'x1' | 'y1'> {
  const W = Math.max(1, width);
  const H = Math.max(1, height);
  return { x0: rect.x / W, y0: rect.y / H, x1: (rect.x + rect.w) / W, y1: (rect.y + rect.h) / H };
}

/** Whether the region is one that is rendered: switched on, and not the whole frame (which is no region). */
export function regionActive(r: RenderRegion | undefined): boolean {
  return !!r && r.on && !(r.x0 <= 0 && r.y0 <= 0 && r.x1 >= 1 && r.y1 >= 1);
}

// ------------------------------------------------------------------ tiles

/** Anything with a pixel box: the tiles of render/tiles.ts. */
export interface Boxed {
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * The tiles of a plan that touch the rectangle `rect`, in their order (the tile plan restricted to the region; each keeps
 * its index, so the accumulation of the full frame can take them as they are).
 */
export function regionTiles<T extends Boxed>(tiles: readonly T[], rect: PixelRect): T[] {
  return tiles.filter((t) => t.x < rect.x + rect.w && t.x + t.w > rect.x && t.y < rect.y + rect.h && t.y + t.h > rect.y);
}

/**
 * The region of an output frame as pixels of an image that shows more than the frame: a viewport's image has the frame inset
 * at `frame` (in the image's own pixels, render/finish-view.ts `frameInImage`). Used by the Full viewport to refine only
 * the region. Rounded outwards (a pixel the region touches is refined) and kept inside the image.
 */
export function regionInImage(r: Pick<RenderRegion, 'x0' | 'y0' | 'x1' | 'y1'>, frame: { x: number; y: number; width: number; height: number }, width: number, height: number): PixelRect {
  const x0 = Math.floor(frame.x + r.x0 * frame.width);
  const y0 = Math.floor(frame.y + r.y0 * frame.height);
  const x1 = Math.ceil(frame.x + r.x1 * frame.width);
  const y1 = Math.ceil(frame.y + r.y1 * frame.height);
  const x = Math.min(width - 1, Math.max(0, x0));
  const y = Math.min(height - 1, Math.max(0, y0));
  return { x, y, w: Math.max(1, Math.min(width, x1) - x), h: Math.max(1, Math.min(height, y1) - y) };
}

// ------------------------------------------------------------------ the sensor window

/** E5b-2: where a render of a region lies in its frame: `rect`'s pixels and the frame's size. */
export interface RegionWindow extends PixelRect {
  frameW: number;
  frameH: number;
}

/** The sensor the engine is given to trace `rect` of a frame of `frameW × frameH`: its size and its shift, millimetres. */
export interface SensorWindow {
  sensorMm: number;
  shiftXMm: number;
  shiftYMm: number;
}

/**
 * The window of the frame's sensor (`sensorMm` on its longer side) that `rect` shows: the same millimetres per pixel as the
 * frame, so the pixels of the region are the pixels of the frame, and a lens shift to the centre of the region (x to the
 * right, y up; the rows of an image go down). A region of the whole frame is no window: the frame's own sensor, no shift.
 */
export function windowSensor(rect: PixelRect, frameW: number, frameH: number, sensorMm: number): SensorWindow {
  const mm = sensorMm / Math.max(1, Math.max(frameW, frameH));
  return {
    sensorMm: mm * Math.max(rect.w, rect.h),
    shiftXMm: (rect.x + rect.w / 2 - frameW / 2) * mm,
    shiftYMm: -(rect.y + rect.h / 2 - frameH / 2) * mm,
  };
}

// ------------------------------------------------------------------ the output

/** Any typed array the planes of an image are made of. */
export type Plane = Float32Array | Uint8ClampedArray | Uint32Array;

const make = <T extends Plane>(like: T, length: number): T => new (like.constructor as new (n: number) => T)(length);

/** Floats (or bytes) per pixel of a plane of a `width × height` image: 4 for RGBA, 3 for a normal, 1 for a depth. */
export function channelsOf(plane: Plane, width: number, height: number): number {
  const n = width * height;
  return n > 0 && plane.length % n === 0 ? plane.length / n : 0;
}

/** The part `rect` of a plane of a `width`-wide image, as a plane of its own. */
export function cropPlane<T extends Plane>(plane: T, width: number, height: number, rect: PixelRect): T {
  const c = channelsOf(plane, width, height);
  const out = make(plane, rect.w * rect.h * c);
  for (let y = 0; y < rect.h; y++) {
    const from = ((rect.y + y) * width + rect.x) * c;
    out.set(plane.subarray(from, from + rect.w * c), y * rect.w * c);
  }
  return out;
}

/** A plane of a region put at `rect` in a `frameW × frameH` plane of zeros (transparent, depth 0, no part): the rest empty. */
export function placePlane<T extends Plane>(plane: T, rect: PixelRect, frameW: number, frameH: number): T {
  const c = channelsOf(plane, rect.w, rect.h);
  const out = make(plane, frameW * frameH * c);
  for (let y = 0; y < rect.h; y++) out.set(plane.subarray(y * rect.w * c, (y + 1) * rect.w * c), ((rect.y + y) * frameW + rect.x) * c);
  return out;
}

/** The frame the finishing adjustments see (the vignette and the glow's size are the frame's) for a region image: the frame's place in the region's pixels. */
export function frameInRegion(rect: PixelRect, frameW: number, frameH: number): { x: number; y: number; width: number; height: number } {
  return { x: -rect.x, y: -rect.y, width: frameW, height: frameH };
}
