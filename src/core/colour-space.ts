// The colour space a render is written in (phase C3, SPEC §3.8 "Colour space"): what each one is (its published
// primaries, white and transfer curve) and the conversion of the pixels. The profile that says it inside the file is
// io/icc.ts, made from the same numbers.
//
// The engine's light is linear with the primaries of Rec.709 (sRGB's). The order, always:
//
//   light × exposure → view transform (its curve is defined on Rec.709, and it ends between 0 and 1)
//                    → this file's matrix, on linear values → the space's transfer curve → 8 or 16 bits.
//
// The matrix goes after the view transform and before the transfer curve. Before the view transform it would change
// the look (the curves work channel by channel, and AgX's matrix is written for Rec.709), so the file would no longer
// be the picture on the screen; after the transfer curve it would be wrong arithmetic (a matrix of light applied to
// values that are not light). The linear formats (EXR, 32-bit TIFF) have no curve: light × exposure → matrix.
//
// Out of gamut: the triangles of Display P3 and Adobe RGB (1998) contain the whole of sRGB's, so a picture that ends
// between 0 and 1 in Rec.709 always fits: nothing is clipped by the conversion (what it clips is rounding, at most),
// and nothing is stretched into the wider space either. Linear formats are never clipped: values over 1 and under 0
// are kept.
//
// SRGB is today's output and does not go through here: its pixels are the engine's own, byte for byte.

import { f, powf } from './f32math';

/**
 * SRGB: sRGB (IEC 61966-2-1). DISPLAY_P3: the P3 primaries with the D65 white and sRGB's curve. ADOBE_RGB: the primaries
 * and the gamma of the Adobe RGB (1998) encoding (a file compatible with it). LINEAR: sRGB's primaries, no curve.
 */
export type ColourSpace = 'SRGB' | 'DISPLAY_P3' | 'ADOBE_RGB' | 'LINEAR';

export const COLOUR_SPACES: readonly ColourSpace[] = ['SRGB', 'DISPLAY_P3', 'ADOBE_RGB', 'LINEAR'];

export type Chromaticity = readonly [x: number, y: number];

export interface Primaries {
  readonly red: Chromaticity;
  readonly green: Chromaticity;
  readonly blue: Chromaticity;
  readonly white: Chromaticity;
}

/** CIE D65 as the three standards write it. */
const D65: Chromaticity = [0.3127, 0.329];

/** The published chromaticities of each space (ITU-R BT.709; SMPTE RP 431-2's P3 with D65; Adobe RGB (1998), 2005). */
export const PRIMARIES: Readonly<Record<ColourSpace, Primaries>> = {
  SRGB: { red: [0.64, 0.33], green: [0.3, 0.6], blue: [0.15, 0.06], white: D65 },
  DISPLAY_P3: { red: [0.68, 0.32], green: [0.265, 0.69], blue: [0.15, 0.06], white: D65 },
  ADOBE_RGB: { red: [0.64, 0.33], green: [0.21, 0.71], blue: [0.15, 0.06], white: D65 },
  LINEAR: { red: [0.64, 0.33], green: [0.3, 0.6], blue: [0.15, 0.06], white: D65 },
};

/** The gamma of the Adobe RGB (1998) encoding: 2 + 51/256, exactly. */
export const ADOBE_GAMMA = 563 / 256;

/** A 3 × 3 matrix, row by row. */
export type Matrix3 = readonly number[];

export function invert3(m: Matrix3): number[] {
  const [a, b, c, d, e, g, h, i, j] = m;
  const A = e * j - g * i;
  const B = g * h - d * j;
  const C = d * i - e * h;
  const det = a * A + b * B + c * C;
  return [A, c * i - b * j, b * g - c * e, B, a * j - c * h, c * d - a * g, C, b * h - a * i, a * e - b * d].map((v) => v / det);
}

export function multiply3(m: Matrix3, n: Matrix3): number[] {
  const out: number[] = [];
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) out.push(m[r * 3] * n[c] + m[r * 3 + 1] * n[c + 3] + m[r * 3 + 2] * n[c + 6]);
  return out;
}

/** XYZ (Y = 1) of a chromaticity. */
export const xyzOf = ([x, y]: Chromaticity): [number, number, number] => [x / y, 1, (1 - x - y) / y];

/** Linear RGB of these primaries to CIE XYZ relative to their own white (SMPTE RP 177): the white is RGB 1, 1, 1. */
export function rgbToXyz(p: Primaries): number[] {
  const r = xyzOf(p.red);
  const g = xyzOf(p.green);
  const b = xyzOf(p.blue);
  const columns = [r[0], g[0], b[0], r[1], g[1], b[1], r[2], g[2], b[2]];
  const w = xyzOf(p.white);
  const inv = invert3(columns);
  const s = [0, 1, 2].map((k) => inv[k * 3] * w[0] + inv[k * 3 + 1] * w[1] + inv[k * 3 + 2] * w[2]);
  return columns.map((v, i) => v * s[i % 3]);
}

/** Linear Rec.709 to the linear values of a space. The white is the same (D65): there is no adaptation, and each row adds up to 1. */
export function fromRec709(space: ColourSpace): number[] {
  return multiply3(invert3(rgbToXyz(PRIMARIES[space])), rgbToXyz(PRIMARIES.SRGB));
}

/** Whether a space has the engine's own primaries, so its linear values are the engine's. */
export const samePrimaries = (space: ColourSpace): boolean => space === 'SRGB' || space === 'LINEAR';

/**
 * Linear Rec.709 RGBA as linear RGBA of the space; alpha as it is, nothing clipped. A matrix of light, so straight and
 * premultiplied colour go alike. The image itself when the primaries are the same.
 */
export function convertLinear(px: Float32Array, space: ColourSpace): Float32Array {
  if (samePrimaries(space)) return px;
  const m = fromRec709(space);
  const out = new Float32Array(px.length);
  for (let i = 0; i < px.length; i += 4) {
    const r = px[i];
    const g = px[i + 1];
    const b = px[i + 2];
    // Each row adds up to 1, so a row is a colour plus its differences: a grey stays exactly that grey.
    out[i] = r + m[1] * (g - r) + m[2] * (b - r);
    out[i + 1] = g + m[3] * (r - g) + m[5] * (b - g);
    out[i + 2] = b + m[6] * (r - b) + m[7] * (g - b);
    out[i + 3] = px[i + 3];
  }
  return out;
}

const SRGB_CUT = f(0.0031308);
const SRGB_LIN = f(12.92);
const SRGB_A = f(1.055);
const SRGB_B = f(0.055);
const INV_2_4 = f(1 / f(2.4));
const INV_ADOBE = f(256 / 563);

/** Linear 0..1 (clamped) to the space's encoded 0..1, in the engine's f32 arithmetic: sRGB's is `color::srgb_encode`, bit for bit. */
export function encodeValue(linear: number, space: ColourSpace): number {
  const l = linear > 0 ? (linear < 1 ? f(linear) : 1) : 0;
  if (space === 'LINEAR') return l;
  if (space === 'ADOBE_RGB') return powf(l, INV_ADOBE);
  return l <= SRGB_CUT ? f(l * SRGB_LIN) : f(f(SRGB_A * powf(l, INV_2_4)) - SRGB_B);
}

/**
 * A display picture in linear Rec.709 light (after the view transform, 0..1, straight alpha, RGBA) as the 8-bit or
 * 16-bit pixels of the space: matrix, clamp, transfer curve, rounding. With SRGB it gives the engine's own pixels.
 */
export function encodeDisplay(px: Float32Array, space: ColourSpace, bits: 8): Uint8ClampedArray;
export function encodeDisplay(px: Float32Array, space: ColourSpace, bits: 16): Uint16Array;
export function encodeDisplay(px: Float32Array, space: ColourSpace, bits: 8 | 16): Uint8ClampedArray | Uint16Array {
  const max = bits === 8 ? 255 : 65535;
  const out = bits === 8 ? new Uint8ClampedArray(px.length) : new Uint16Array(px.length);
  const linear = convertLinear(px, space);
  for (let i = 0; i < px.length; i += 4) {
    for (let c = 0; c < 3; c++) out[i + c] = Math.min(max, Math.floor(f(f(encodeValue(linear[i + c], space) * max) + 0.5)));
    const a = px[i + 3];
    out[i + 3] = a >= 1 ? max : a > 0 ? Math.round(a * max) : 0;
  }
  return out;
}
