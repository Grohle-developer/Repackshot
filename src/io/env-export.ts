// Saving the current environment as a file (phase W2): any of them, a recipe of the library, an HDRI the person loaded
// (or one of the preloaded panoramas, or an L9 bake), the studio dome, the sky, the flat colour, as a Radiance `.hdr`
// or an OpenEXR `.exr`, linear light, at the width the person chooses (the height is half of it). The writers are L9's
// (`encodeHdr`) and the application's EXR (`encodeExr`, 32-bit float, no compression).
//
// A recipe is evaluated again at the width asked, so a 4096-wide file of a softbox has the edges of a 4096-wide
// softbox, not a 1024-wide one stretched; a file is resampled (averaged down, bilinear up). The environment's strength
// and rotation are settings of the scene, not part of its panorama, and are not in the file; the pins (W1) are painted on it; the dome and the sky have
// no file, so their strength is (the same values the preview draws).

import { bakePins, buildEnvironment, ENV_APPLY_WIDTH, type EnvMap } from '../core/env-recipes';
import { isLivePin } from '../core/env-pins';
import type { ImageRef } from '../core/images';
import { recipeFileName, recipeOfFileName, type EnvExportFormat } from '../core/env-library';
import { envRecipe } from '../data/environments';
import { DOME_FLOOR, DOME_HORIZON, DOME_ZENITH } from '../data/environment';
import { getImage } from '../core/images';
import { toWorldAzimuth, polar } from '../core/light-math';
import { skyImage } from '../core/sky';
import type { EnvironmentState } from '../core/store';
import { decodeHdri, encodeHdr, loadHdri, previewPixels, type HdrPixels } from './hdri';
import { encodeExr } from './image';

export type { EnvExportFormat };

/** What the environment is, for the file: a recipe of the library, an image of the registry, or one of the procedural kinds. */
export type EnvSource = { kind: 'RECIPE'; key: string } | { kind: 'IMAGE'; id: string; name: string } | { kind: 'DOME' } | { kind: 'SKY' } | { kind: 'FLAT' };

export function environmentSource(env: EnvironmentState): EnvSource {
  if (env.kind === 'HDRI') {
    if (!env.hdri) return { kind: 'DOME' };
    const key = recipeOfFileName(env.hdri.name);
    return key ? { kind: 'RECIPE', key } : { kind: 'IMAGE', id: env.hdri.id, name: env.hdri.name };
  }
  return { kind: env.kind === 'SKY' ? 'SKY' : env.kind === 'FLAT' ? 'FLAT' : 'DOME' };
}

/** Resamples a panorama to `width` x `width / 2`: averaged down by halves, then bilinear (wrapping horizontally). */
export function resampleEquirect(img: HdrPixels, width: number): HdrPixels {
  const w = Math.max(2, Math.round(width / 2) * 2);
  const h = w / 2;
  let src = img;
  if (src.width > w) src = previewPixels(src, w);
  if (src.width === w && src.height === h) return src === img ? { width: w, height: h, rgb: new Float32Array(src.rgb) } : src;
  const out = new Float32Array(3 * w * h);
  for (let y = 0; y < h; y++) {
    const fy = Math.min(src.height - 1, Math.max(0, ((y + 0.5) / h) * src.height - 0.5));
    const y0 = Math.floor(fy);
    const y1 = Math.min(src.height - 1, y0 + 1);
    const ty = fy - y0;
    for (let x = 0; x < w; x++) {
      const fx = ((x + 0.5) / w) * src.width - 0.5;
      const x0 = Math.floor(fx);
      const tx = fx - x0;
      const xa = ((x0 % src.width) + src.width) % src.width;
      const xb = (xa + 1) % src.width;
      for (let c = 0; c < 3; c++) {
        const top = src.rgb[3 * (y0 * src.width + xa) + c] * (1 - tx) + src.rgb[3 * (y0 * src.width + xb) + c] * tx;
        const bottom = src.rgb[3 * (y1 * src.width + xa) + c] * (1 - tx) + src.rgb[3 * (y1 * src.width + xb) + c] * tx;
        out[3 * (y * w + x) + c] = Math.max(0, top * (1 - ty) + bottom * ty);
      }
    }
  }
  return { width: w, height: h, rgb: out };
}

/** A map of one grey. */
function greyMap(grey: number, width: number): EnvMap {
  const w = Math.max(2, Math.round(width / 2) * 2);
  const rgb = new Float32Array(3 * w * (w / 2));
  rgb.fill(grey);
  return { width: w, height: w / 2, rgb };
}

/** The studio dome as the preview draws it (a ramp over sin(elevation)), times the environment's strength. */
function domePixels(strength: number, width: number): EnvMap {
  const m = greyMap(0, width);
  for (let y = 0; y < m.height; y++) {
    const el = (0.5 - (y + 0.5) / m.height) * Math.PI;
    const p = 0.5 + 0.5 * Math.sin(el);
    const g = (p < 0.5 ? DOME_FLOOR + (DOME_HORIZON - DOME_FLOOR) * (p / 0.5) : DOME_HORIZON + (DOME_ZENITH - DOME_HORIZON) * ((p - 0.5) / 0.5)) * Math.max(0, strength);
    m.rgb.fill(g, 3 * y * m.width, 3 * (y + 1) * m.width);
  }
  return m;
}

/**
 * The environment's panorama at `width`, with its pins (W1) painted on it: what the engine lights with, but baked. The pins have the
 * strength where the base has it (the dome, the sky and the flat colour carry it in their pixels; an image or a recipe does not).
 */
export async function environmentMap(env: EnvironmentState, width: number): Promise<EnvMap> {
  const map = await baseEnvironmentMap(env, width);
  const live = (env.pins ?? []).filter(isLivePin);
  if (live.length === 0) return map;
  const zero: EnvMap = { width: map.width, height: map.height, rgb: new Float32Array(map.rgb.length) };
  const painted = bakePins(zero, live, map.width);
  const k = environmentSource(env).kind === 'IMAGE' || environmentSource(env).kind === 'RECIPE' ? 1 : Math.max(0, env.strength);
  const rgb = new Float32Array(map.rgb);
  for (let i = 0; i < rgb.length; i++) rgb[i] += k * painted.rgb[i];
  return { width: map.width, height: map.height, rgb };
}

async function baseEnvironmentMap(env: EnvironmentState, width: number): Promise<EnvMap> {
  const src = environmentSource(env);
  if (src.kind === 'RECIPE') return buildEnvironment(envRecipe(src.key)!, width);
  if (src.kind === 'IMAGE') {
    const data = getImage(src.id);
    if (!data || (data.format !== 'HDR' && data.format !== 'EXR')) throw new Error(`the image ${src.name} is not in the registry`);
    return resampleEquirect(await decodeHdri(data.bytes, data.format), width);
  }
  if (src.kind === 'FLAT') return greyMap((0.2126 * env.color[0] + 0.7152 * env.color[1] + 0.0722 * env.color[2]) * Math.max(0, env.strength), width);
  if (src.kind === 'SKY') {
    const sun = polar(toWorldAzimuth(env.skySun.az), env.skySun.el, 1);
    const az = (Math.atan2(sun[1], sun[0]) * 180) / Math.PI;
    const tab = skyImage({ model: env.skyModel, sunAzimuthDeg: az, sunElevationDeg: env.skySun.el, turbidity: env.skyTurbidity, floor: DOME_FLOOR, horizon: DOME_HORIZON, zenith: DOME_ZENITH, strength: env.strength });
    return resampleEquirect({ width: 256, height: 128, rgb: tab }, width);
  }
  return domePixels(env.strength, width);
}

/** The file's bytes: Radiance RGBE or OpenEXR (32-bit float, RGB). */
export function encodeEnvironment(map: EnvMap, format: EnvExportFormat): Uint8Array {
  if (format === 'HDR') return encodeHdr(map);
  const data = new Float32Array(4 * map.width * map.height);
  for (let i = 0; i < map.width * map.height; i++) {
    data[4 * i] = map.rgb[3 * i];
    data[4 * i + 1] = map.rgb[3 * i + 1];
    data[4 * i + 2] = map.rgb[3 * i + 2];
    data[4 * i + 3] = 1;
  }
  return encodeExr({ width: map.width, height: map.height, data }, { alpha: false });
}

/** The default file name of the export: what the environment is, its width and the extension. */
export function environmentFileName(env: EnvironmentState, width: number, format: EnvExportFormat): string {
  const src = environmentSource(env);
  const base = src.kind === 'RECIPE' ? src.key.toLowerCase().replace(/_/g, '-') : src.kind === 'IMAGE' ? src.name.replace(/\.[^.]+$/, '') : src.kind.toLowerCase();
  return `${base}-${width}.${format.toLowerCase()}`;
}

/** A recipe of the library as an HDRI of the image registry: built at ENV_APPLY_WIDTH, named by `recipeFileName`. */
export async function loadRecipeHdri(key: string): Promise<ImageRef> {
  const recipe = envRecipe(key);
  if (!recipe) throw new Error(`no environment recipe called ${key}`);
  return loadHdri(recipeFileName(key), encodeHdr(buildEnvironment(recipe, ENV_APPLY_WIDTH)));
}

/** The current environment as a file: its bytes and the name it is saved under. */
export async function environmentFile(env: EnvironmentState, width: number, format: EnvExportFormat): Promise<{ bytes: Uint8Array; name: string }> {
  return { bytes: encodeEnvironment(await environmentMap(env, width), format), name: environmentFileName(env, width, format) };
}
