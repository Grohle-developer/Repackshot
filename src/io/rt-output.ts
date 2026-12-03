// The image `rt` writes, with its colour space said inside it (phase C3). `rt` writes sRGB without a profile (its TIFF
// and the interface's share their bytes, tests/fixtures/tiff/): the command line asks it for what the conversion needs
// and writes the final file itself, with the interface's own encoders. An sRGB image keeps rt's pixels, byte for byte; in
// another space they come from rt's 16-bit sRGB picture, which is finer than the 8 bits written. No DOM, no Node.

import { encodeDisplay, type ColourSpace } from '../core/colour-space';
import { srgbToLinear } from '../core/ai-image';
import { iccProfile } from './icc';
import { encodePng, encodePng16, encodeTiff, withPngProfile } from './image';

/** What an output file is written as: its extension says it, as `rt` reads it. */
export type RtFormat = 'PNG' | 'TIFF' | 'DNG';

export function rtFormatOf(path: string): RtFormat {
  return /\.tiff?$/i.test(path) ? 'TIFF' : /\.dng$/i.test(path) ? 'DNG' : 'PNG';
}

/** An RGB picture of a TIFF: its samples, interleaved, rows from the top. */
export interface RtPicture {
  width: number;
  height: number;
  bits: 8 | 16;
  rgb: Uint8Array | Uint16Array;
  dpi: number;
}

/** Reads the TIFF `rt` writes for 8 and 16 bits (little-endian, uncompressed, RGB, one directory); anything else throws. */
export function readRtTiff(bytes: Uint8Array): RtPicture {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length < 10 || dv.getUint16(0) !== 0x4949 || dv.getUint16(2, true) !== 42) throw new Error('not a little-endian TIFF');
  const ifd = dv.getUint32(4, true);
  const tags = new Map<number, number[]>();
  for (let i = 0, n = dv.getUint16(ifd, true); i < n; i++) {
    const e = ifd + 2 + i * 12;
    const type = dv.getUint16(e + 2, true);
    const count = dv.getUint32(e + 4, true);
    // SHORT, LONG and RATIONAL (its numerator and its denominator) are all this reader needs.
    const size = type === 3 ? 2 : type === 4 ? 4 : type === 5 ? 8 : 0;
    if (size === 0) continue;
    const at = size * count <= 4 ? e + 8 : dv.getUint32(e + 8, true);
    const values: number[] = [];
    for (let k = 0; k < count; k++) {
      if (type === 3) values.push(dv.getUint16(at + k * 2, true));
      else if (type === 4) values.push(dv.getUint32(at + k * 4, true));
      else values.push(dv.getUint32(at + k * 8, true) / dv.getUint32(at + k * 8 + 4, true));
    }
    tags.set(dv.getUint16(e, true), values);
  }
  const one = (tag: number): number => tags.get(tag)?.[0] ?? 0;
  const width = one(256);
  const height = one(257);
  const bits = one(258);
  if (one(259) !== 1 || one(262) !== 2 || one(277) !== 3 || (bits !== 8 && bits !== 16) || width < 1 || height < 1) throw new Error('not a plain 8 or 16-bit RGB TIFF');
  const samples = width * height * 3;
  const raw = new Uint8Array(samples * (bits / 8));
  const counts = tags.get(279) ?? [];
  let o = 0;
  for (const [i, at] of (tags.get(273) ?? []).entries()) {
    raw.set(bytes.subarray(at, at + counts[i]), o);
    o += counts[i];
  }
  if (o !== raw.length) throw new Error('the TIFF does not hold its whole picture');
  if (bits === 8) return { width, height, bits, rgb: raw, dpi: one(282) };
  const words = new Uint16Array(samples);
  const rv = new DataView(raw.buffer);
  for (let i = 0; i < samples; i++) words[i] = rv.getUint16(i * 2, true);
  return { width, height, bits, rgb: words, dpi: one(282) };
}

/**
 * What `rt` is asked for, for an output in a space: its own file (`null`: an sRGB PNG or TIFF, or a DNG, whose matrix
 * already says its colours), or the bits of a TIFF to convert.
 */
export function rtIntermediateBits(format: RtFormat, space: ColourSpace): 16 | null {
  return format === 'DNG' || space === 'SRGB' ? null : 16;
}

/** rt's own sRGB PNG or TIFF with the sRGB profile in it, the pixels as they were; a DNG as it is. */
export async function tagRtFile(bytes: Uint8Array, format: RtFormat): Promise<Uint8Array> {
  if (format === 'DNG') return bytes;
  const icc = iccProfile('SRGB');
  if (format === 'PNG') return withPngProfile(bytes, icc);
  const p = readRtTiff(bytes);
  const data = p.bits === 8 ? new Uint8Array(p.width * p.height * 4) : new Uint16Array(p.width * p.height * 4);
  for (let i = 0, o = 0; i < p.rgb.length; i += 3, o += 4) for (let c = 0; c < 3; c++) data[o + c] = p.rgb[i + c];
  return encodeTiff({ width: p.width, height: p.height, data }, { bits: p.bits, alpha: false, dpi: p.dpi, icc });
}

/** rt's 16-bit sRGB TIFF as a PNG or a TIFF in another space: 8 bits, or 16 for linear light (8 would band in the darks). */
export async function convertRtTiff(bytes: Uint8Array, format: 'PNG' | 'TIFF', space: ColourSpace): Promise<Uint8Array> {
  const p = readRtTiff(bytes);
  if (p.bits !== 16) throw new Error('the conversion needs the 16-bit picture');
  const { width, height } = p;
  const linear = new Float32Array(width * height * 4);
  for (let i = 0, o = 0; i < p.rgb.length; i += 3, o += 4) {
    for (let c = 0; c < 3; c++) linear[o + c] = srgbToLinear(p.rgb[i + c] / 65535);
    linear[o + 3] = 1;
  }
  const icc = iccProfile(space);
  if (space === 'LINEAR') {
    const data = encodeDisplay(linear, space, 16);
    return format === 'PNG' ? encodePng16({ width, height, data }, { icc }) : encodeTiff({ width, height, data }, { bits: 16, alpha: false, dpi: p.dpi, icc });
  }
  const data = encodeDisplay(linear, space, 8);
  return format === 'PNG' ? encodePng({ width, height, data }, { icc }) : encodeTiff({ width, height, data }, { bits: 8, alpha: false, dpi: p.dpi, icc });
}
