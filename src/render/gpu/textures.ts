// The texture images and the material blocks of the GPU tracer (phase G5): rt-core's texture/image.rs (the pyramids) and
// the preparation of texture/shade.rs and texture/mapping.rs, laid out for the shader's `evaluate` (wgsl.ts).

import type { GpuScene } from './scene';

type Textures = NonNullable<GpuScene['materials'][number]['textures']>;
export interface GpuImage {
  width: number;
  height: number;
  channels: number;
  colorSpace: number;
  data: Uint8Array;
}

const COLOR_SRGB = 0;
/** Words before an image's texels: width, height, levels, whether it is sRGB, and where each level starts (at most 15). */
export const IMAGE_HEADER = 20;

const SRGB = Float32Array.from({ length: 256 }, (_, i) => (i / 255 <= 0.04045 ? i / 255 / 12.92 : ((i / 255 + 0.055) / 1.055) ** 2.4));
const UNIT = Float32Array.from({ length: 256 }, (_, i) => i / 255);

/** The sRGB byte whose decoding is nearest (`encode_srgb`: ties to the lower one). */
function encodeSrgb(v: number): number {
  let lo = 0;
  let hi = 256;
  while (lo < hi) {
    const m = (lo + hi) >> 1;
    if (SRGB[m] < v) lo = m + 1;
    else hi = m;
  }
  if (lo === 0) return 0;
  if (lo === 256) return 255;
  return SRGB[lo] - v < v - SRGB[lo - 1] ? lo : lo - 1;
}

/** Along a side, the texels of the level before that each texel covers: from which one, and how much of each. */
function spans(count: number, limit: number): { first: number; weights: number[] }[] {
  const scale = limit / count;
  return Array.from({ length: count }, (_, i) => {
    const [start, end] = [i * scale, (i + 1) * scale];
    const first = Math.floor(start);
    const weights: number[] = [];
    for (let k = first; k < end && k < limit; k++) weights.push(Math.min(end, k + 1) - Math.max(start, k));
    return { first, weights: weights.filter((w) => w > 0) };
  });
}

/** `TextureImage::reduce`: half the size (RGBA here: a grey image's three are the same), the box average in linear values. */
function reduce(src: Uint8Array, w: number, h: number, srgb: boolean): { data: Uint8Array; width: number; height: number } {
  const width = Math.max(1, Math.floor(w / 2));
  const height = Math.max(1, Math.floor(h / 2));
  const data = new Uint8Array(width * height * 4);
  const xs = spans(width, w);
  const ys = spans(height, h);
  const colour = srgb ? SRGB : UNIT;
  let o = 0;
  for (const y of ys) {
    for (const x of xs) {
      let [r, g, b, a, total] = [0, 0, 0, 0, 0];
      for (let j = 0; j < y.weights.length; j++) {
        let at = ((y.first + j) * w + x.first) * 4;
        for (let i = 0; i < x.weights.length; i++, at += 4) {
          const k = x.weights[i] * y.weights[j];
          r += colour[src[at]] * k;
          g += colour[src[at + 1]] * k;
          b += colour[src[at + 2]] * k;
          a += UNIT[src[at + 3]] * k;
          total += k;
        }
      }
      for (const v of [r, g, b]) data[o++] = srgb ? encodeSrgb(v / total) : Math.floor((v / total) * 255 + 0.5);
      data[o++] = Math.floor((a / total) * 255 + 0.5);
    }
  }
  return { data, width, height };
}

/** The bytes of an image as RGBA. */
function rgba(im: GpuImage): Uint8Array {
  const n = im.width * im.height;
  if (im.channels === 4) return im.data;
  const out = new Uint8Array(n * 4);
  for (let i = 0; i < n; i++) {
    for (let c = 0; c < 3; c++) out[i * 4 + c] = im.data[i * im.channels + (im.channels === 1 ? 0 : c)];
    out[i * 4 + 3] = 255;
  }
  return out;
}

/** Every image with its pyramid, one after the other: a header each, then the texels (RGBA, 8 bits each) of every level. */
export function packImages(images: readonly GpuImage[]): Uint32Array<ArrayBuffer> {
  let size = images.length * IMAGE_HEADER;
  const places = images.map((im) => {
    const levels: number[] = [];
    for (let [w, h] = [im.width, im.height]; ; [w, h] = [Math.max(1, w >> 1), Math.max(1, h >> 1)]) {
      levels.push(size);
      size += w * h;
      if (w === 1 && h === 1) return levels;
    }
  });
  const out = new Uint32Array(Math.max(1, size));
  const bytes = new Uint8Array(out.buffer);
  images.forEach((im, i) => {
    const srgb = im.colorSpace === COLOR_SRGB;
    out.set([im.width, im.height, places[i].length, srgb ? 1 : 0, ...places[i]], i * IMAGE_HEADER);
    let level = { data: rgba(im), width: im.width, height: im.height };
    places[i].forEach((at, k) => {
      if (k > 0) level = reduce(level.data, level.width, level.height, srgb);
      bytes.set(level.data, at * 4);
    });
  });
  return out;
}

/** vec4s of a material block before its slots (wgsl.ts `matAt`), of a slot and of a label. */
const BLOCK_HEAD = 7;
const SLOT_VEC4 = 4;
const SLOTS = 6;
const SLOT_ALPHA = 4;

/** True when a texture block has an image that is there: it changes the material over the surface. */
export function usesImages(t: Textures | undefined, images: readonly GpuImage[]): boolean {
  return !!t && (t.slots.some((s) => !!images[s.image]) || t.labels.some((l) => !!images[l.image]));
}
/** `MaterialTextures::has_alpha`. */
export const hasAlpha = (t: Textures | undefined, images: readonly GpuImage[]): boolean => !!images[t?.slots[SLOT_ALPHA]?.image ?? -1];
/** `MaterialTextures::changes_emission`: an emitter of it is not sampled as a light. */
export const changesEmission = (t: Textures | undefined, images: readonly GpuImage[]): boolean => !!t && ([0, 5].some((k) => !!images[t.slots[k]?.image ?? -1]) || t.labels.some((l) => !!images[l.image]));
/** Whether a slot of the material reads the mesh's own coordinates. */
export const readsUvs = (t: Textures | undefined, images: readonly GpuImage[]): boolean => !!t && t.slots.some((s) => s.projection === 0 && !!images[s.image]);

/** What a clear material is inside and across (G6): the absorption by mm, a thin wall, a glass, its Abbe number, whether it has an absorption distance; (G9) where the record of its solid is. */
export interface ClearNumbers {
  sigma: readonly number[];
  thin: boolean;
  glass: boolean;
  abbe: number;
  absorbs: boolean;
  /** G9: where the record of its solid is (wgsl.ts `mediumT`); 0: none. */
  medium: number;
}

/** A material's own numbers, its slots and its labels, for what changes over the surface. `radiance`: an emitter's. */
export function materialBlock(m: GpuScene['materials'][number], emitter: boolean, radiance: readonly number[], images: readonly GpuImage[], clear: ClearNumbers): number[] {
  const t = m.textures;
  const labels = (t?.labels ?? []).filter((l) => !!images[l.image]);
  const out: number[] = [
    ...[0, 1, 2].map((c) => m.baseColor[c]), m.roughness,
    m.metallic, m.ior, m.coat, m.coatRoughness,
    m.anisotropy, m.opacity, m.transmission, emitter ? 1 : 0,
    ...[0, 1, 2].map((c) => (emitter ? radiance[c] : 0)), usesImages(t, images) ? 1 : 0,
    ...[0, 1, 2].map((c) => t?.emissionTint[c] ?? 0), labels.length,
    ...clear.sigma, clear.thin ? 1 : 0,
    clear.glass ? 1 : 0, clear.abbe, clear.absorbs ? 1 : 0, clear.medium,
  ];
  for (let k = 0; k < SLOTS; k++) {
    const s = t?.slots[k];
    const im = s && images[s.image];
    if (!im) {
      out.push(-1, ...new Array<number>(SLOT_VEC4 * 4 - 1).fill(0));
      continue;
    }
    const turn = (s.rotationDeg * Math.PI) / 180;
    out.push(
      s.image, s.projection, s.axis, s.uvSet === 1 ? 1 : 0,
      s.sizeMm, s.sizeMm / (im.width / im.height), Math.cos(turn), Math.sin(turn),
      ...s.repeat, ...s.offset,
      s.wrap, s.channel + 8 * s.flags, s.strength, s.cutoff,
    );
  }
  for (const l of labels) {
    out.push(
      ...l.origin, l.image,
      ...l.u.map((v) => v / l.widthMm), l.roughness,
      ...l.v.map((v) => v / l.heightMm), l.coat,
      ...l.normal, l.depthMm,
      l.relief, 0, 0, 0,
    );
  }
  if (out.length !== (BLOCK_HEAD + SLOTS * SLOT_VEC4 + labels.length * 5) * 4) throw new Error('a material block of another size');
  return out;
}
