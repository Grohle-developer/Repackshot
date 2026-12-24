// The environment image of the GPU tracer (phase G4): an HDRI or the tabulated sky as a light, what rt-core's
// environment.rs `Map` and bitmap.rs `Distribution2D` prepare: the pixels, and the distribution the shader picks
// directions with (a cell of the image averaged down, by its luminance times sin θ).

import { SKY_HEIGHT, SKY_WIDTH, skyImage } from '../../core/sky';
import type { GpuScene } from './scene';

const ENV_SKY = 2;
const ENV_HDRI = 3;
const SKY_CLASSIC = 1;
const BITMAP_HDR = 16;
const BITMAP_EXR = 17;
const SAMPLING_WIDTH = 512;

/** An image as the engine keeps it: linear RGB, rows from the top, nothing negative, at most 4096 wide. */
export interface LinearPixels {
  width: number;
  height: number;
  rgb: Float32Array;
}
/** Reads an HDRI's file (io/hdri.ts `decodeEnvironment`, given by the host: `render` does not depend on `io`). */
export type DecodeHdri = (bytes: Uint8Array, format: 'HDR' | 'EXR') => Promise<LinearPixels>;

/** An image as a light. */
export interface EnvMap {
  width: number;
  height: number;
  /** RGBA floats for the texture. */
  rgba: Float32Array<ArrayBuffer>;
  /** The distribution's cells. */
  columns: number;
  rows: number;
  /** The weight of every cell over their mean, the cumulative columns of every row, the cumulative rows. */
  table: Float32Array<ArrayBuffer>;
  /** Mean luminance over the sphere of directions, before the scene's strength. */
  mean: number;
  /** G16: the mean luminance of every cell of the distribution (rows from the top), kept when the pixels go to the card: the portals' tables are made from it (portals.ts `skyLuminance`). */
  luminance: Float32Array<ArrayBuffer>;
}

/** The file of the HDRI that lights the scene, or null (then it is the dome, as in the engine). */
export function hdriOf(s: GpuScene): { data: Uint8Array; format: number } | null {
  return s.environment.kind === ENV_HDRI ? (s.bitmaps?.[s.environment.hdriMap] ?? null) : null;
}

/** An HDRI in a format that is not a file's: none of the app's (the engine reads raw floats too). */
export function unreadHdri(s: GpuScene): boolean {
  const b = hdriOf(s);
  return b !== null && b.format !== BITMAP_HDR && b.format !== BITMAP_EXR;
}

/** What tells one environment image from another: the HDRI's own bytes or the sky's values; null: the scene has none. */
export function envKey(s: GpuScene): unknown {
  const e = s.environment;
  if (e.kind === ENV_SKY) return JSON.stringify([e.skyModel, e.sunAzimuthDeg, e.sunElevationDeg, e.skyTurbidity, e.floor, e.horizon, e.zenith, e.strength]);
  return hdriOf(s)?.data ?? null;
}

/** What the image's values are times, and its turn about Z in degrees (the sky has both in its pixels). */
export function envPlacing(s: GpuScene): { scale: number; rotationDeg: number } {
  return s.environment.kind === ENV_SKY ? { scale: 1, rotationDeg: 0 } : { scale: Math.max(0, s.environment.strength), rotationDeg: s.environment.rotationDeg };
}

/** The environment image of a scene that has one; null: a black one. */
export async function makeEnvMap(s: GpuScene, decode: DecodeHdri | null): Promise<EnvMap | null> {
  const e = s.environment;
  if (e.kind === ENV_SKY) {
    const rgb = skyImage({ model: e.skyModel === SKY_CLASSIC ? 'CLASSIC' : 'PHYSICAL', sunAzimuthDeg: e.sunAzimuthDeg, sunElevationDeg: e.sunElevationDeg, turbidity: e.skyTurbidity, floor: e.floor, horizon: e.horizon, zenith: e.zenith, strength: e.strength });
    return envMap({ width: SKY_WIDTH, height: SKY_HEIGHT, rgb });
  }
  const file = hdriOf(s);
  if (!file || !decode) throw new Error('no reader for the HDRI');
  return envMap(await decode(file.data, file.format === BITMAP_EXR ? 'EXR' : 'HDR'));
}

/** `Map::new` and `Distribution2D::new`; null when the image is black. */
export function envMap({ width: w, height: h, rgb }: LinearPixels): EnvMap | null {
  const fx = Math.max(1, Math.ceil(w / SAMPLING_WIDTH));
  const fy = Math.max(1, Math.ceil(h / (SAMPLING_WIDTH / 2)));
  const columns = Math.ceil(w / fx);
  const rows = Math.ceil(h / fy);
  const cells = columns * rows;
  const table = new Float32Array(2 * cells + rows);
  const luminance = new Float32Array(cells);
  let total = 0;
  for (let gy = 0; gy < rows; gy++) {
    const sin = Math.sin((Math.PI * (gy + 0.5)) / rows);
    const [y0, y1] = [gy * fy, Math.min((gy + 1) * fy, h)];
    let row = 0;
    for (let gx = 0; gx < columns; gx++) {
      const [x0, x1] = [gx * fx, Math.min((gx + 1) * fx, w)];
      let lum = 0;
      for (let y = y0; y < y1; y++) for (let x = x0, i = 3 * (y * w + x0); x < x1; x++, i += 3) lum += 0.2126 * rgb[i] + 0.7152 * rgb[i + 1] + 0.0722 * rgb[i + 2];
      luminance[gy * columns + gx] = lum / ((y1 - y0) * (x1 - x0));
      const weight = luminance[gy * columns + gx] * sin;
      row += weight;
      table[gy * columns + gx] = weight;
      table[cells + gy * columns + gx] = row;
    }
    if (row > 0) {
      for (let gx = 0; gx < columns; gx++) table[cells + gy * columns + gx] /= row;
      table[cells + (gy + 1) * columns - 1] = 1;
    }
    total += row;
    table[2 * cells + gy] = total;
  }
  if (!(total > 0 && Number.isFinite(total))) return null;
  for (let i = 0; i < cells; i++) table[i] *= cells / total;
  for (let gy = 0; gy < rows; gy++) table[2 * cells + gy] /= total;
  table[2 * cells + rows - 1] = 1;
  const rgba = new Float32Array(4 * w * h);
  for (let i = 0, o = 0; o < rgba.length; i += 3, o += 4) {
    rgba[o] = rgb[i];
    rgba[o + 1] = rgb[i + 1];
    rgba[o + 2] = rgb[i + 2];
  }
  // ∫ L dω / 4π: the mean over the cells of L sin θ, times 2π² / 4π.
  return { width: w, height: h, rgba, columns, rows, table, mean: (total / cells) * 0.5 * Math.PI, luminance };
}
