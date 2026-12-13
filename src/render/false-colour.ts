// False colour on the path-traced views (phase L9): the display curve that, instead of the picture, paints the exposure
// zone of each pixel (core/zones.ts). It stands where the view's DisplayCurve stands, so the tiles, the live frame and the
// whole-image drawing need nothing else: `pixel` is the one place linear light becomes bytes. It reads the linear image
// after the exposure (the gain of the curve's exposure) and before the view transform, and the view skips the image
// adjustments while it is on, so what is painted is what the zones mean.

import { exposureFactor, falseColourOf } from '../core/zones';
import { DisplayCurve } from './tonemap';

export class FalseColourCurve extends DisplayCurve {
  private readonly zoneGain: number;

  constructor(ev: number, curve: number) {
    super(ev, curve);
    this.zoneGain = exposureFactor(ev);
  }

  override get falseColour(): boolean {
    return true;
  }

  override pixel(r: number, g: number, b: number, out: Uint8Array | Uint8ClampedArray, at: number): void {
    const c = falseColourOf(r, g, b, this.zoneGain);
    out[at] = c[0];
    out[at + 1] = c[1];
    out[at + 2] = c[2];
  }
}

/** The curve a view draws with: the picture's, or (L9) the false colour's. */
export function makeCurve(ev: number, tonemap: number, falseColour: boolean): DisplayCurve {
  return falseColour ? new FalseColourCurve(ev, tonemap) : new DisplayCurve(ev, tonemap);
}
