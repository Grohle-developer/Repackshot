// The conversions of linear light to files that need no engine (E8: moved from render/tiles.ts, which re-exports them, so the
// command line writes passes and EXR with the application's own numbers). Pure.

import { applyCurve, exposureGain, srgbEncode, toneCurve } from './tonemap';

/** Opaque coverage, give or take the rounding of `n * (1 / n)`. */
export const OPAQUE = 1 - 1e-6;

/** `(srgb_encode(v) × 65535 + 0.5)` as a 16-bit word: the 8-bit rule of the engine, at 16 bits. */
export function toWord(display: number): number {
  const v = Math.fround(Math.fround(srgbEncode(display) * 65535) + 0.5);
  if (!(v > 0)) return 0;
  return v >= 65535 ? 65535 : Math.floor(v);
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
