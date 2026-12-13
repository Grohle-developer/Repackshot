// E5b-2: the pixels of a render region as the file wants them. The engine hands back either the region alone (the sensor
// window: `RenderOptions.window`) or, for a camera that cannot be cut down (panoramic, orthographic, a traced lens, a front
// glass), the whole frame; the output is the region alone (CROP) or the whole frame with the rest empty (FRAME).

import { cropPlane, placePlane, type PixelRect, type Plane } from '../core/region';
import type { RenderPasses } from '../core/passes';
import type { RenderedPixels } from './pathtracer';

const isPlane = (v: unknown): v is Plane => v instanceof Float32Array || v instanceof Uint8ClampedArray || v instanceof Uint32Array;

/** Every plane of a set of passes, cut or placed, with its new size. */
function mapPasses(passes: RenderPasses, width: number, height: number, plane: (p: Plane) => Plane): RenderPasses {
  const out: Record<string, unknown> = { ...passes, width, height };
  for (const [key, value] of Object.entries(passes)) if (isPlane(value)) out[key] = plane(value);
  return out as unknown as RenderPasses;
}

function mapPixels(px: RenderedPixels, width: number, height: number, plane: (p: Plane, w: number, h: number) => Plane): RenderedPixels {
  const at = <T extends Plane>(p: T): T => plane(p, px.width, px.height) as T;
  return {
    ...px,
    width,
    height,
    data: at(px.data),
    ...(px.sum ? { sum: at(px.sum) } : {}),
    ...(px.passes ? { passes: mapPasses(px.passes, width, height, (p) => plane(p, px.passes!.width, px.passes!.height)) } : {}),
    ...(px.noisy ? { noisy: { data: at(px.noisy.data), ...(px.noisy.sum ? { sum: at(px.noisy.sum) } : {}) } } : {}),
  };
}

/** The part `rect` of a full-frame render, as a render of its own. */
export function cropPixels(px: RenderedPixels, rect: PixelRect): RenderedPixels {
  return mapPixels(px, rect.w, rect.h, (p, w, h) => cropPlane(p, w, h, rect));
}

/**
 * A render of the region `rect` put in a `frameW × frameH` frame: the rest has no coverage (transparent, no sums, no depth,
 * no part), so the file is the frame of the full render with only the region drawn, on the same pixel grid.
 */
export function placePixels(px: RenderedPixels, rect: PixelRect, frameW: number, frameH: number): RenderedPixels {
  return mapPixels(px, frameW, frameH, (p) => placePlane(p, rect, frameW, frameH));
}

/**
 * The render of a region in the output the person chose. When the engine traced the whole frame (its camera cannot be
 * cut down to a window) the region is cut out of it first.
 */
export function regionOutput(px: RenderedPixels, rect: PixelRect, frameW: number, frameH: number, output: 'CROP' | 'FRAME'): RenderedPixels {
  const region = px.width === rect.w && px.height === rect.h ? px : cropPixels(px, rect);
  return output === 'FRAME' ? placePixels(region, rect, frameW, frameH) : region;
}
