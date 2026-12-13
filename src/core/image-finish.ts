// The image adjustments applied (phase E5b-2a, SPEC §3.6): glow, sharpen, saturation, contrast and vignette, on the
// linear image, in the fixed order glow → sharpen → colour → vignette, before the view transform. With every one at
// zero the image is not touched. One function for every picture the application makes: the viewport in Full converts
// its accumulation through it, and a render its sums, so what is seen is what is saved; the linear formats (EXR, a
// float TIFF, DNG) carry it too.
//
// The image is straight (not premultiplied) linear RGBA, as the engine's sums are once divided by their samples and
// their coverage, without the exposure; `gain` is the exposure as a factor, because what glows and where contrast
// pivots are said of the exposed image. Alpha is never changed.
//
//   veil      O3: a lens's veiling glare (core/veiling-glare.ts): a part f of the light is taken from where it is and
//             spread over the whole picture by a wide kernel, with the energy kept. It comes first, since it happens inside the lens.
//   lens fx   O6: the lens's ghosts, diffraction star, bloom, halation, dust and scratches (core/lens-effects-image.ts),
//             after the veil and before the glow.
//   glow      what is brighter than white bleeds around it: the part of each pixel over the threshold (with a soft
//             knee) is blurred at two sizes, a narrow one and a wide one, relative to the picture's height, and added.
//   sharpen   an unsharp mask of one pixel, taken on compressed values (x / (1 + x)) so a light against black gets an
//             edge, not a halo of thousands.
//   colour    saturation about the luminance (−1: grey; 1: twice as far from it); contrast about middle grey (0.18)
//             as a power in the log of the value (−1: half the slope; 1: twice).
//   vignette  the corners darken with the distance to the centre, the same on every shape of picture.
//
// A view shows the picture inside a larger image (the output frame inside the viewport): given that frame, the sizes
// of the glow and the shape of the vignette are the picture's, so the frame on screen is the file.
//
// Deterministic: sums, products, quotients and square roots, and for the contrast's power the engine's own f32
// functions (core/f32math.ts) through a table: the same image and settings give the same pixels on every machine.

import { powf } from './f32math';
import type { ImageState } from './store';
import { applyLensFx } from './lens-effects-image';
import type { LensFxPlan } from './lens-effects';
import { GLARE } from './veiling-glare';

export interface FinishSettings {
  bloom: number;
  sharpen: number;
  saturation: number;
  contrast: number;
  vignette: number;
  /** O3: the part of the light the lens's veiling glare spreads, 0 to GLARE.maxFraction (absent: none). */
  glare?: number;
  /** O6: the lens effects (ghosts, the star, bloom, halation, dust, scratches) of core/lens-effects.ts; absent: none. */
  lens?: LensFxPlan;
}

/** Where the picture is inside the image given, in its pixels (not necessarily whole). Absent: the image is the picture. */
export interface FinishFrame {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** The numbers of the adjustments (rule 11: for the lead's verdict). */
export const FINISH = {
  /** Glow: the exposed value over which a pixel glows, and the half-width of the soft knee under it. */
  glowThreshold: 1,
  glowKnee: 0.25,
  /** Glow: the two blurs, as a fraction of the picture's height (their standard deviations), and their mix. */
  glowNarrow: 0.008,
  glowWide: 0.04,
  glowNarrowMix: 0.6,
  /** Glow at 1: how much of the blurred light is added. */
  glowGain: 0.9,
  /** Sharpen at 1: the unsharp mask's amount. */
  sharpenGain: 1.6,
  /** Contrast pivots here (exposed linear): middle grey. */
  middleGrey: 0.18,
  /** Vignette at 1: what the corners lose. */
  vignetteGain: 0.85,
} as const;

const clamp01 = (v: number) => (v > 1 ? 1 : v > 0 ? v : 0);
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

/** The adjustments of an image state within their ranges, or null when none does anything. */
export function finishOf(img: Pick<ImageState, 'bloom' | 'sharpen' | 'saturation' | 'contrast' | 'vignette'>, veilFraction = 0, lens: LensFxPlan | null = null): FinishSettings | null {
  const s: FinishSettings = {
    bloom: clamp01(num(img.bloom)),
    sharpen: clamp01(num(img.sharpen)),
    saturation: Math.max(-1, Math.min(1, num(img.saturation))),
    contrast: Math.max(-1, Math.min(1, num(img.contrast))),
    vignette: clamp01(num(img.vignette)),
  };
  const glare = Math.min(GLARE.maxFraction, Math.max(0, num(veilFraction)));
  if (glare > 0) s.glare = glare;
  if (lens) s.lens = lens;
  return s.bloom === 0 && s.sharpen === 0 && s.saturation === 0 && s.contrast === 0 && s.vignette === 0 && glare === 0 && !lens ? null : s;
}

/** A key of the adjustments: two states with the same key give the same picture. */
export function finishKey(s: FinishSettings | null): string {
  return s ? `${s.bloom}|${s.sharpen}|${s.saturation}|${s.contrast}|${s.vignette}|${s.glare ?? 0}|${s.lens?.key ?? ''}` : '';
}

/** The radius of a box blur that, run three times, is a Gaussian of standard deviation `sigma` (in pixels). */
export function boxRadius(sigma: number): number {
  return Math.max(1, Math.round((Math.sqrt(4 * sigma * sigma + 1) - 1) / 2));
}

/** One pass of a box blur of radius `r` over the rows of a `w` × `h` × 3 image, the edges averaged over what is there. */
function boxRows(src: Float32Array, dst: Float32Array, w: number, h: number, r: number): void {
  for (let y = 0; y < h; y++) {
    const row = y * w * 3;
    for (let c = 0; c < 3; c++) {
      let sum = 0;
      let count = 0;
      for (let x = 0; x <= Math.min(r, w - 1); x++) {
        sum += src[row + x * 3 + c];
        count++;
      }
      for (let x = 0; x < w; x++) {
        dst[row + x * 3 + c] = sum / count;
        const add = x + r + 1;
        const drop = x - r;
        if (add < w) {
          sum += src[row + add * 3 + c];
          count++;
        }
        if (drop >= 0) {
          sum -= src[row + drop * 3 + c];
          count--;
        }
      }
    }
  }
}

/** The same over the columns. */
function boxColumns(src: Float32Array, dst: Float32Array, w: number, h: number, r: number): void {
  for (let x = 0; x < w; x++) {
    for (let c = 0; c < 3; c++) {
      const col = x * 3 + c;
      let sum = 0;
      let count = 0;
      for (let y = 0; y <= Math.min(r, h - 1); y++) {
        sum += src[y * w * 3 + col];
        count++;
      }
      for (let y = 0; y < h; y++) {
        dst[y * w * 3 + col] = sum / count;
        const add = y + r + 1;
        const drop = y - r;
        if (add < h) {
          sum += src[add * w * 3 + col];
          count++;
        }
        if (drop >= 0) {
          sum -= src[drop * w * 3 + col];
          count--;
        }
      }
    }
  }
}

/** Three box blurs each way: a Gaussian of `sigma` pixels, near enough. `a` holds the result; `b` is scratch. */
function gaussian(a: Float32Array, b: Float32Array, w: number, h: number, sigma: number): void {
  const r = boxRadius(sigma);
  for (let i = 0; i < 3; i++) {
    boxRows(a, b, w, h, r);
    boxColumns(b, a, w, h, r);
  }
}

/** How much of a pixel whose brightest channel is `m` glows: 0 under the knee, m − threshold well over it, over m. */
export function glowShare(m: number): number {
  const t = FINISH.glowThreshold;
  const k = FINISH.glowKnee;
  if (!(m > t - k)) return 0;
  const soft = m < t + k ? ((m - t + k) * (m - t + k)) / (4 * k) : m - t;
  return soft / m;
}

/** The glow of an exposed image (`e`: w × h × 3), added to it in place; `lines` is the picture's height. */
function glow(e: Float32Array, w: number, h: number, amount: number, lines: number): void {
  // The blurs are wide: they are made on a smaller copy (blocks of d × d averaged) and laid back bilinearly.
  const d = Math.max(1, Math.round(lines / 360));
  const sw = Math.ceil(w / d);
  const sh = Math.ceil(h / d);
  const small = new Float32Array(sw * sh * 3);
  const counts = new Float32Array(sw * sh);
  let any = false;
  for (let y = 0; y < h; y++) {
    const sy = Math.floor(y / d);
    for (let x = 0; x < w; x++) {
      const p = (y * w + x) * 3;
      const q = sy * sw + Math.floor(x / d);
      counts[q]++;
      const m = Math.max(e[p], e[p + 1], e[p + 2]);
      const share = glowShare(m);
      if (share <= 0) continue;
      any = true;
      small[q * 3] += e[p] * share;
      small[q * 3 + 1] += e[p + 1] * share;
      small[q * 3 + 2] += e[p + 2] * share;
    }
  }
  if (!any) return;
  for (let q = 0; q < sw * sh; q++) {
    const n = counts[q] || 1;
    small[q * 3] /= n;
    small[q * 3 + 1] /= n;
    small[q * 3 + 2] /= n;
  }
  const scratch = new Float32Array(small.length);
  const narrow = small;
  gaussian(narrow, scratch, sw, sh, (FINISH.glowNarrow * lines) / d);
  const wide = narrow.slice();
  gaussian(wide, scratch, sw, sh, (FINISH.glowWide * lines) / d);
  const mixN = FINISH.glowNarrowMix * FINISH.glowGain * amount;
  const mixW = (1 - FINISH.glowNarrowMix) * FINISH.glowGain * amount;
  for (let q = 0; q < small.length; q++) small[q] = narrow[q] * mixN + wide[q] * mixW;
  // Back at the picture's size: each pixel between the centres of the four blocks around it.
  for (let y = 0; y < h; y++) {
    const fy = Math.max(0, Math.min(sh - 1, (y + 0.5) / d - 0.5));
    const y0 = Math.floor(fy);
    const y1 = Math.min(sh - 1, y0 + 1);
    const ty = fy - y0;
    for (let x = 0; x < w; x++) {
      const fx = Math.max(0, Math.min(sw - 1, (x + 0.5) / d - 0.5));
      const x0 = Math.floor(fx);
      const x1 = Math.min(sw - 1, x0 + 1);
      const tx = fx - x0;
      const p = (y * w + x) * 3;
      for (let c = 0; c < 3; c++) {
        const top = small[(y0 * sw + x0) * 3 + c] * (1 - tx) + small[(y0 * sw + x1) * 3 + c] * tx;
        const bottom = small[(y1 * sw + x0) * 3 + c] * (1 - tx) + small[(y1 * sw + x1) * 3 + c] * tx;
        e[p + c] += top * (1 - ty) + bottom * ty;
      }
    }
  }
}

/**
 * O3: the veiling glare of an exposed image (`e`: w × h × 3), in place: `(1 − f) e + f V`, where `V` is `e` spread by
 * the kernel (GLARE.sigma, a fraction of the picture's height `lines`) and scaled so that its total is `e`'s per channel:
 * the veil moves light, it does not add any. A black image stays black. The kernel is wide and smooth, so it is made on a
 * smaller copy (blocks of d × d) and laid back bilinearly, as the glow is.
 */
export function veil(e: Float32Array, w: number, h: number, f: number, lines: number): void {
  if (!(f > 0)) return;
  const d = Math.max(1, Math.round(lines / 180));
  const sw = Math.ceil(w / d);
  const sh = Math.ceil(h / d);
  const small = new Float32Array(sw * sh * 3);
  const counts = new Float32Array(sw * sh);
  const total = [0, 0, 0];
  for (let y = 0; y < h; y++) {
    const sy = Math.floor(y / d);
    for (let x = 0; x < w; x++) {
      const p = (y * w + x) * 3;
      const q = sy * sw + Math.floor(x / d);
      counts[q]++;
      for (let c = 0; c < 3; c++) {
        small[q * 3 + c] += e[p + c];
        total[c] += e[p + c];
      }
    }
  }
  if (!(total[0] > 0 || total[1] > 0 || total[2] > 0)) return;
  for (let q = 0; q < sw * sh; q++) {
    const n = counts[q] || 1;
    small[q * 3] /= n;
    small[q * 3 + 1] /= n;
    small[q * 3 + 2] /= n;
  }
  const scratch = new Float32Array(small.length);
  const mixed = new Float32Array(small.length);
  for (let k = 0; k < GLARE.sigma.length; k++) {
    const blur = small.slice();
    gaussian(blur, scratch, sw, sh, (GLARE.sigma[k] * lines) / d);
    const share = GLARE.shares[k];
    for (let q = 0; q < blur.length; q++) mixed[q] += blur[q] * share;
  }
  // Back at the picture's size (bilinear between the centres of the blocks), then its total set to the image's.
  const v = new Float32Array(e.length);
  const got = [0, 0, 0];
  for (let y = 0; y < h; y++) {
    const fy = Math.max(0, Math.min(sh - 1, (y + 0.5) / d - 0.5));
    const y0 = Math.floor(fy);
    const y1 = Math.min(sh - 1, y0 + 1);
    const ty = fy - y0;
    for (let x = 0; x < w; x++) {
      const fx = Math.max(0, Math.min(sw - 1, (x + 0.5) / d - 0.5));
      const x0 = Math.floor(fx);
      const x1 = Math.min(sw - 1, x0 + 1);
      const tx = fx - x0;
      const p = (y * w + x) * 3;
      for (let c = 0; c < 3; c++) {
        const top = mixed[(y0 * sw + x0) * 3 + c] * (1 - tx) + mixed[(y0 * sw + x1) * 3 + c] * tx;
        const bottom = mixed[(y1 * sw + x0) * 3 + c] * (1 - tx) + mixed[(y1 * sw + x1) * 3 + c] * tx;
        const val = top * (1 - ty) + bottom * ty;
        v[p + c] = val;
        got[c] += val;
      }
    }
  }
  const scale = [0, 1, 2].map((c) => (got[c] > 0 ? total[c] / got[c] : 0));
  for (let p = 0; p < e.length; p += 3) {
    for (let c = 0; c < 3; c++) e[p + c] = e[p + c] * (1 - f) + v[p + c] * scale[c] * f;
  }
}

const SHARPEN_TOP = 0.9999;

/** The unsharp mask, in place: every channel on its compressed value, against the 3 × 3 blur of its neighbours. */
function sharpen(e: Float32Array, w: number, h: number, amount: number): void {
  const k = FINISH.sharpenGain * amount;
  const v = new Float32Array(e.length);
  for (let i = 0; i < e.length; i++) v[i] = e[i] > 0 ? e[i] / (1 + e[i]) : 0;
  for (let y = 0; y < h; y++) {
    // The rows above, here and below (the edges repeated), as offsets into `v`.
    const r0 = (y > 0 ? y - 1 : y) * w * 3;
    const r1 = y * w * 3;
    const r2 = (y < h - 1 ? y + 1 : y) * w * 3;
    for (let x = 0; x < w; x++) {
      const xa = (x > 0 ? x - 1 : x) * 3;
      const xc = x * 3;
      const xb = (x < w - 1 ? x + 1 : x) * 3;
      for (let c = 0; c < 3; c++) {
        const centre = v[r1 + xc + c];
        // 1 2 1 / 2 4 2 / 1 2 1 over 16.
        const blur = (v[r0 + xa + c] + v[r0 + xb + c] + v[r2 + xa + c] + v[r2 + xb + c] + 2 * (v[r0 + xc + c] + v[r2 + xc + c] + v[r1 + xa + c] + v[r1 + xb + c]) + 4 * centre) / 16;
        // A value past what the compression tells apart (a bare light) is left as it is.
        if (centre >= SHARPEN_TOP) continue;
        // Never under black, and never more than half the way to the top: an edge of x is at most 1 + 2x.
        const out = Math.min(centre + (1 - centre) / 2, Math.max(0, centre + k * (centre - blur)));
        e[r1 + xc + c] = out / (1 - out);
      }
    }
  }
}

/** The exponent of the contrast: half the slope at −1, twice at 1. */
export function contrastPower(contrast: number): number {
  return contrast >= 0 ? 1 + contrast : 1 + contrast / 2;
}

const CONTRAST_STEPS = 4096;

/**
 * The contrast as a table over u = x / (x + grey) in 0..1 (0.5 is middle grey): u to the u of grey · (x / grey)^k,
 * which is u^k / (u^k + (1 − u)^k). Built with the engine's f32 power.
 */
function contrastTable(k: number): Float32Array {
  const table = new Float32Array(CONTRAST_STEPS + 1);
  for (let i = 0; i <= CONTRAST_STEPS; i++) {
    const u = i / CONTRAST_STEPS;
    if (i === 0) table[i] = 0;
    else if (i === CONTRAST_STEPS) table[i] = 1;
    else {
      const a = powf(Math.fround(u), Math.fround(k));
      const b = powf(Math.fround(1 - u), Math.fround(k));
      table[i] = a / (a + b);
    }
  }
  return table;
}

/** Saturation and contrast, in place. */
function colour(e: Float32Array, saturation: number, contrast: number): void {
  const grey = FINISH.middleGrey;
  const table = contrast !== 0 ? contrastTable(contrastPower(contrast)) : null;
  const sat = 1 + saturation;
  for (let p = 0; p < e.length; p += 3) {
    let r = e[p];
    let g = e[p + 1];
    let b = e[p + 2];
    if (saturation !== 0) {
      const y = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      r = Math.max(0, y + (r - y) * sat);
      g = Math.max(0, y + (g - y) * sat);
      b = Math.max(0, y + (b - y) * sat);
    }
    if (table) {
      for (let c = 0; c < 3; c++) {
        const x = c === 0 ? r : c === 1 ? g : b;
        let out = 0;
        if (x > 0) {
          const u = (x / (x + grey)) * CONTRAST_STEPS;
          const i = Math.min(CONTRAST_STEPS - 1, Math.floor(u));
          const t = table[i] + (table[i + 1] - table[i]) * (u - i);
          // Never past what a float holds: the brightest light stays a light.
          out = t >= 0.999999 ? x : (grey * t) / (1 - t);
        }
        if (c === 0) r = out;
        else if (c === 1) g = out;
        else b = out;
      }
    }
    e[p] = r;
    e[p + 1] = g;
    e[p + 2] = b;
  }
}

/**
 * What a pixel keeps under a vignette of `amount`: 1 at the centre, 1 − gain · amount at the corners of a picture of
 * `w` × `h` (and less, down to nothing, outside it).
 */
export function vignetteAt(x: number, y: number, w: number, h: number, amount: number): number {
  const dx = (x + 0.5 - w / 2) / (w / 2);
  const dy = (y + 0.5 - h / 2) / (h / 2);
  // 0 at the centre, 1 at the corners, whatever the picture's shape.
  const r2 = (dx * dx + dy * dy) / 2;
  const keep = 1 - FINISH.vignetteGain * amount * r2 * Math.sqrt(r2);
  return keep > 0 ? keep : 0;
}

/**
 * The image with its adjustments: `rgba` is straight linear RGBA without the exposure, `gain` the exposure as a
 * factor. A new image; alpha as it was. With nothing to do (`s` null), the image itself. `frame`: the picture inside
 * the image (a viewport's output frame); absent, the whole image.
 */
export function finishLinear(rgba: Float32Array, width: number, height: number, gain: number, s: FinishSettings | null, frame?: FinishFrame | null): Float32Array {
  if (!s || !(width > 0 && height > 0) || rgba.length < width * height * 4) return rgba;
  const pic = frame && frame.width > 0 && frame.height > 0 ? frame : { x: 0, y: 0, width, height };
  const g = gain > 0 && Number.isFinite(gain) ? gain : 1;
  const n = width * height;
  const e = new Float32Array(n * 3);
  for (let p = 0; p < n; p++) {
    for (let c = 0; c < 3; c++) {
      const v = rgba[p * 4 + c] * g;
      e[p * 3 + c] = v > 0 && Number.isFinite(v) ? v : 0;
    }
  }
  if (s.glare && s.glare > 0) veil(e, width, height, s.glare, pic.height);
  if (s.lens) applyLensFx(e, width, height, pic, s.lens, gaussian);
  if (s.bloom > 0) glow(e, width, height, s.bloom, pic.height);
  if (s.sharpen > 0) sharpen(e, width, height, s.sharpen);
  if (s.saturation !== 0 || s.contrast !== 0) colour(e, s.saturation, s.contrast);
  const out = new Float32Array(rgba.length);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const p = y * width + x;
      const a = rgba[p * 4 + 3];
      out[p * 4 + 3] = a;
      // Nothing is there where the coverage is none: it stays nothing.
      if (!(a > 0)) continue;
      const k = (s.vignette > 0 ? vignetteAt(x - pic.x, y - pic.y, pic.width, pic.height, s.vignette) : 1) / g;
      out[p * 4] = Math.fround(e[p * 3] * k);
      out[p * 4 + 1] = Math.fround(e[p * 3 + 1] * k);
      out[p * 4 + 2] = Math.fround(e[p * 3 + 2] * k);
    }
  }
  return out;
}
