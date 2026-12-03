// A render written in a colour space other than sRGB (phase C3): the picture still in linear light, after the view
// transform and before any transfer curve, converted by core/colour-space.ts and written by the encoders of io/image.ts
// with the profile of its space. (An sRGB file does not come through here: its pixels are the engine's own conversion.)

import { encodeDisplay, fromRec709, invert3, PRIMARIES, type ColourSpace } from '../core/colour-space';
import type { BitDepth, OutputFormat } from '../core/render';
import type { HdrPixels } from './hdri';
import { iccProfile } from './icc';
import { encodePixels, encodePng16, encodeTiff } from './image';

export interface DisplayFileOptions {
  /** PNG, JPEG or TIFF: the linear formats have no display picture. */
  format: OutputFormat;
  bitDepth: BitDepth;
  /** 1..100 */
  jpegQuality: number;
  dpi: number;
  transparent: boolean;
  colourSpace: ColourSpace;
}

/** `light`: linear Rec.709 RGBA, 0..1, straight alpha, rows from the top. */
export async function encodeDisplayFile(light: Float32Array, width: number, height: number, o: DisplayFileOptions): Promise<Blob> {
  const icc = iccProfile(o.colourSpace);
  const blob = (bytes: Uint8Array, type: string) => new Blob([bytes as Uint8Array<ArrayBuffer>], { type });
  if (o.format === 'EXR' || o.format === 'DNG' || o.bitDepth === 32) throw new Error(`${o.format} at ${o.bitDepth} bits is linear light, not a display picture`);
  if (o.bitDepth === 16 && o.format !== 'JPEG') {
    const data = encodeDisplay(light, o.colourSpace, 16);
    return o.format === 'TIFF'
      ? blob(encodeTiff({ width, height, data }, { bits: 16, alpha: o.transparent, dpi: o.dpi, icc }), 'image/tiff')
      : blob(await encodePng16({ width, height, data }, { dpi: o.dpi, icc }), 'image/png');
  }
  const data = encodeDisplay(light, o.colourSpace, 8);
  if (o.format === 'TIFF') return blob(encodeTiff({ width, height, data }, { bits: 8, alpha: o.transparent, dpi: o.dpi, icc }), 'image/tiff');
  return encodePixels({ width, height, data }, o.format, o.jpegQuality / 100, { dpi: o.dpi, icc });
}

/** The space whose primaries an EXR of ours declares in `chromaticities` (its green tells them apart); SRGB without them. */
function exrSpace(bytes: Uint8Array): ColourSpace {
  const header = new TextDecoder('latin1').decode(bytes.subarray(0, 2048));
  const name = 'chromaticities\0chromaticities\0';
  const at = header.indexOf(name) + name.length + 4;
  if (at < name.length + 4 || at + 32 > bytes.length) return 'SRGB';
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const x = dv.getFloat32(at + 8, true);
  return (['DISPLAY_P3', 'ADOBE_RGB'] as const).find((s) => Math.abs(PRIMARIES[s].green[0] - x) < 1e-4) ?? 'SRGB';
}

/** An EXR a render job wrote, back in the engine's linear Rec.709 whatever its space: what a plugin works from. */
export async function decodeRenderExr(bytes: Uint8Array): Promise<HdrPixels> {
  // Loaded when needed, as the rest of the interface does.
  const px = await (await import('./hdri')).decodeExr(bytes);
  const space = exrSpace(bytes);
  if (space === 'SRGB') return px;
  const m = invert3(fromRec709(space));
  const rgb = new Float32Array(px.rgb.length);
  for (let i = 0; i < rgb.length; i += 3) for (let r = 0; r < 3; r++) rgb[i + r] = m[r * 3] * px.rgb[i] + m[r * 3 + 1] * px.rgb[i + 1] + m[r * 3 + 2] * px.rgb[i + 2];
  return { ...px, rgb };
}
