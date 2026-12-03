// E5b-2a: the image adjustments applied (core/image-finish.ts): glow, sharpen, saturation, contrast and vignette on
// the linear image, in the order of SPEC §3.6; what the viewport draws with them is what a file gets
// (render/finish-view.ts against render/tiles.ts).

import { describe, expect, it } from 'vitest';
import { boxRadius, contrastPower, FINISH, finishKey, finishLinear, finishOf, glowShare, vignetteAt, type FinishSettings } from '../src/core/image-finish';
import { createInitialState } from '../src/core/store';
import { activeCamera, cameraFrameRect } from '../src/core/camera';
import { finishedBytes, FinishView, frameInImage } from '../src/render/finish-view';
import { liveImage } from '../src/render/live-frame';
import { Accumulator, straightBytes, straightOf } from '../src/render/tiles';
import { fnv1a, pinned } from './wasm-engine';
import { DisplayCurve } from '../src/render/tonemap';

const NONE: FinishSettings = { bloom: 0, sharpen: 0, saturation: 0, contrast: 0, vignette: 0 };
const only = (patch: Partial<FinishSettings>): FinishSettings => ({ ...NONE, ...patch });

/** A `w` × `h` straight linear image from a function of the pixel (alpha 1 unless given). */
function image(w: number, h: number, at: (x: number, y: number) => readonly number[]): Float32Array {
  const out = new Float32Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const v = at(x, y);
      out.set([v[0], v[1], v[2], v[3] ?? 1], (y * w + x) * 4);
    }
  }
  return out;
}

const px = (img: Float32Array, w: number, x: number, y: number) => [...img.subarray((y * w + x) * 4, (y * w + x) * 4 + 4)];

describe('the adjustments of an image state', () => {
  it('are none when every one is at zero, as in a new project', () => {
    expect(finishOf(createInitialState().image)).toBeNull();
    expect(finishKey(null)).toBe('');
  });

  it('are kept within their ranges, and what is not a number is zero', () => {
    const s = finishOf({ bloom: 3, sharpen: -1, saturation: -4, contrast: 2, vignette: Number.NaN })!;
    expect(s).toEqual({ bloom: 1, sharpen: 0, saturation: -1, contrast: 1, vignette: 0 });
    expect(finishKey(s)).not.toBe(finishKey(only({ bloom: 1 })));
  });

  it('leave the image itself when none is on', () => {
    const img = image(4, 4, (x, y) => [x / 4, y / 4, 0.3]);
    expect(finishLinear(img, 4, 4, 1, null)).toBe(img);
  });
});

describe('the vignette', () => {
  it('keeps the centre and takes its share at the corners, on any shape of picture', () => {
    for (const [w, h] of [
      [40, 40],
      [80, 20],
      [20, 80],
    ]) {
      // The corner itself (the outer corner of the corner pixel) is exactly one unit away.
      expect(vignetteAt(-0.5, -0.5, w, h, 1)).toBeCloseTo(1 - FINISH.vignetteGain, 6);
      expect(vignetteAt(w - 0.5, h - 0.5, w, h, 0.5)).toBeCloseTo(1 - FINISH.vignetteGain / 2, 6);
      expect(vignetteAt(w / 2 - 0.5, h / 2 - 0.5, w, h, 1)).toBe(1);
    }
  });

  it('darkens every channel alike and leaves the coverage alone', () => {
    const w = 9;
    const h = 5;
    const img = image(w, h, () => [0.5, 0.25, 0.125, 0.5]);
    const out = finishLinear(img, w, h, 1, only({ vignette: 1 }));
    expect(px(out, w, 4, 2)).toEqual([0.5, 0.25, 0.125, 0.5]);
    const k = vignetteAt(0, 0, w, h, 1);
    expect(k).toBeLessThan(0.6);
    const corner = px(out, w, 0, 0);
    expect(corner[0]).toBeCloseTo(0.5 * k, 6);
    expect(corner[1]).toBeCloseTo(0.25 * k, 6);
    expect(corner[2]).toBeCloseTo(0.125 * k, 6);
    expect(corner[3]).toBe(0.5);
    // The same at the four corners.
    expect(px(out, w, w - 1, h - 1)).toEqual(corner);
    expect(px(out, w, 0, h - 1)).toEqual(corner);
  });
});

describe('saturation and contrast', () => {
  const lum = (c: readonly number[]) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];

  it('saturation −1 is the luminance; 1 is twice as far from it; the luminance stays', () => {
    const colour = [0.3, 0.2, 0.15];
    const img = image(2, 2, () => colour);
    const grey = px(finishLinear(img, 2, 2, 1, only({ saturation: -1 })), 2, 0, 0);
    for (let c = 0; c < 3; c++) expect(grey[c]).toBeCloseTo(lum(colour), 6);
    const vivid = px(finishLinear(img, 2, 2, 1, only({ saturation: 1 })), 2, 1, 1);
    for (let c = 0; c < 3; c++) expect(vivid[c]).toBeCloseTo(lum(colour) + 2 * (colour[c] - lum(colour)), 6);
    expect(lum(vivid)).toBeCloseTo(lum(colour), 6);
  });

  it('contrast pivots at middle grey of the exposed image', () => {
    expect(contrastPower(1)).toBe(2);
    expect(contrastPower(-1)).toBe(0.5);
    expect(contrastPower(0)).toBe(1);
    const g = FINISH.middleGrey;
    const img = image(3, 1, (x) => [g * [0.5, 1, 2][x], g * [0.5, 1, 2][x], g * [0.5, 1, 2][x]]);
    const hard = finishLinear(img, 3, 1, 1, only({ contrast: 1 }));
    // (x / grey)² · grey: a stop under becomes two under, a stop over two over.
    expect(px(hard, 3, 0, 0)[0] / g).toBeCloseTo(0.25, 3);
    expect(px(hard, 3, 1, 0)[0] / g).toBeCloseTo(1, 4);
    expect(px(hard, 3, 2, 0)[0] / g).toBeCloseTo(4, 2);
    const soft = finishLinear(img, 3, 1, 1, only({ contrast: -1 }));
    expect(px(soft, 3, 0, 0)[0] / g).toBeCloseTo(Math.SQRT1_2, 3);
    expect(px(soft, 3, 2, 0)[0] / g).toBeCloseTo(Math.SQRT2, 3);
    // Two stops of exposure: the image that is middle grey once exposed is the one that stays.
    const dim = image(1, 1, () => [g / 4, g / 4, g / 4]);
    expect(px(finishLinear(dim, 1, 1, 4, only({ contrast: 1 })), 1, 0, 0)[0]).toBeCloseTo(g / 4, 5);
    expect(px(finishLinear(dim, 1, 1, 1, only({ contrast: 1 })), 1, 0, 0)[0]).toBeCloseTo(g / 16, 4);
  });

  it('contrast keeps black black and a bare light a light', () => {
    const img = image(2, 1, (x) => (x === 0 ? [0, 0, 0] : [5000, 5000, 5000]));
    const out = finishLinear(img, 2, 1, 1, only({ contrast: 1 }));
    expect(px(out, 2, 0, 0).slice(0, 3)).toEqual([0, 0, 0]);
    const light = px(out, 2, 1, 0)[0];
    expect(Number.isFinite(light)).toBe(true);
    expect(light).toBeGreaterThanOrEqual(5000);
  });
});

describe('the glow', () => {
  it('takes only what is over white, softly', () => {
    expect(glowShare(0.5)).toBe(0);
    expect(glowShare(FINISH.glowThreshold - FINISH.glowKnee)).toBe(0);
    expect(glowShare(FINISH.glowThreshold)).toBeGreaterThan(0);
    expect(glowShare(FINISH.glowThreshold)).toBeLessThan(0.1);
    // Well over the knee: everything over the threshold.
    expect(glowShare(11) * 11).toBeCloseTo(10, 6);
    expect(boxRadius(0.2)).toBe(1);
    expect(boxRadius(10)).toBeGreaterThan(boxRadius(3));
  });

  it('leaves an image without highlights exactly as it was', () => {
    const img = image(32, 32, (x, y) => [0.7 * (x / 31), 0.5, 0.6 * (y / 31)]);
    expect([...finishLinear(img, 32, 32, 1, only({ bloom: 1 }))]).toEqual([...img]);
  });

  it('spreads a highlight around it, falling with the distance, and adds no more light than what glows', () => {
    const n = 64;
    const lit = (x: number, y: number) => x >= 30 && x < 34 && y >= 30 && y < 34;
    const img = image(n, n, (x, y) => (lit(x, y) ? [50, 40, 30] : [0.2, 0.2, 0.2]));
    const out = finishLinear(img, n, n, 1, only({ bloom: 1 }));
    // Along the row of the block, outwards from its edge: never brighter than the pixel before.
    let last = Infinity;
    for (let x = 34; x < n; x++) {
      const v = px(out, n, x, 32)[0];
      expect(v).toBeLessThanOrEqual(last);
      expect(v).toBeGreaterThanOrEqual(0.2 - 1e-6);
      last = v;
    }
    expect(px(out, n, 34, 32)[0]).toBeGreaterThan(1);
    expect(px(out, n, n - 1, 32)[0]).toBeCloseTo(0.2, 4);
    // The glow has the highlight's colour.
    const near = px(out, n, 35, 32);
    expect(near[0] - 0.2).toBeGreaterThan(near[1] - 0.2);
    expect(near[1] - 0.2).toBeGreaterThan(near[2] - 0.2);
    // What was added, in all: the part of the block over the threshold, times the slider's gain.
    for (let c = 0; c < 3; c++) {
      let added = 0;
      for (let p = 0; p < n * n; p++) added += out[p * 4 + c] - img[p * 4 + c];
      const glows = 16 * [50, 40, 30][c] * glowShare(50);
      expect(added / (glows * FINISH.glowGain)).toBeCloseTo(1, 2);
    }
    // Half the slider, half the light.
    const half = finishLinear(img, n, n, 1, only({ bloom: 0.5 }));
    expect(px(half, n, 35, 32)[0] - 0.2).toBeCloseTo((near[0] - 0.2) / 2, 4);
  });

  it('is said of the exposed image: the same pixels glow two stops up and not as they are', () => {
    const img = image(32, 32, (x, y) => (x === 16 && y === 16 ? [0.7, 0.7, 0.7] : [0.05, 0.05, 0.05]));
    const asIs = finishLinear(img, 32, 32, 1, only({ bloom: 1 }));
    expect(px(asIs, 32, 17, 16)[0]).toBeCloseTo(0.05, 6);
    const up = finishLinear(img, 32, 32, 4, only({ bloom: 1 }));
    expect(px(up, 32, 17, 16)[0]).toBeGreaterThan(0.06);
  });

  it('is the same size on a picture twice as big', () => {
    // A highlight a sixteenth of the height wide, at 360 and at 720 lines: the glow a tenth of the height away is alike.
    const at = (h: number) => {
      const w = h;
      const b = h / 16;
      const img = image(w, h, (x, y) => (Math.abs(x - w / 2) < b / 2 && Math.abs(y - h / 2) < b / 2 ? [30, 30, 30] : [0, 0, 0]));
      const out = finishLinear(img, w, h, 1, only({ bloom: 1 }));
      return px(out, w, Math.round(w / 2 + h / 10), h / 2)[0];
    };
    const small = at(360);
    const big = at(720);
    expect(small).toBeGreaterThan(0.01);
    expect(big / small).toBeGreaterThan(0.85);
    expect(big / small).toBeLessThan(1.15);
  });
});

describe('the sharpening', () => {
  it('leaves a flat image flat', () => {
    const img = image(8, 8, () => [0.3, 0.6, 0.9]);
    const out = finishLinear(img, 8, 8, 1, only({ sharpen: 1 }));
    for (let p = 0; p < 64; p++) for (let c = 0; c < 3; c++) expect(out[p * 4 + c]).toBeCloseTo(img[p * 4 + c], 5);
  });

  it('steepens an edge: darker on its dark side, brighter on its bright side, nothing away from it', () => {
    const img = image(12, 6, (x) => (x < 6 ? [0.2, 0.2, 0.2] : [0.6, 0.6, 0.6]));
    const out = finishLinear(img, 12, 6, 1, only({ sharpen: 1 }));
    expect(px(out, 12, 5, 3)[0]).toBeLessThan(0.19);
    expect(px(out, 12, 6, 3)[0]).toBeGreaterThan(0.63);
    expect(px(out, 12, 2, 3)[0]).toBeCloseTo(0.2, 5);
    expect(px(out, 12, 9, 3)[0]).toBeCloseTo(0.6, 5);
    // Less of the slider, less of the edge.
    const mild = finishLinear(img, 12, 6, 1, only({ sharpen: 0.25 }));
    expect(px(mild, 12, 6, 3)[0]).toBeLessThan(px(out, 12, 6, 3)[0]);
    expect(px(mild, 12, 6, 3)[0]).toBeGreaterThan(0.6);
  });

  it('gives a light against black an edge, not a halo of thousands', () => {
    const img = image(12, 6, (x) => (x < 6 ? [0, 0, 0] : [800, 800, 800]));
    const out = finishLinear(img, 12, 6, 1, only({ sharpen: 1 }));
    expect(px(out, 12, 5, 3)[0]).toBe(0);
    expect(px(out, 12, 6, 3)[0]).toBeGreaterThanOrEqual(800);
    expect(px(out, 12, 6, 3)[0]).toBeLessThanOrEqual(1 + 2 * 800 + 1);
    // A value no float compression tells apart is left alone.
    const sun = image(4, 4, (x) => (x < 2 ? [0, 0, 0] : [1e9, 1e9, 1e9]));
    const kept = finishLinear(sun, 4, 4, 1, only({ sharpen: 1 }));
    expect(px(kept, 4, 2, 2)[0]).toBe(1e9);
  });
});

describe('the whole of it', () => {
  it('runs in the order of the specification: the vignette darkens the glow, the colour changes it', () => {
    const n = 48;
    const img = image(n, n, (x, y) => (x < 4 && y < 4 ? [60, 20, 20] : [0.1, 0.1, 0.1]));
    const glow = finishLinear(img, n, n, 1, only({ bloom: 1 }));
    const both = finishLinear(img, n, n, 1, only({ bloom: 1, vignette: 1 }));
    // A pixel by the corner's highlight: its glow is there before the vignette takes its share of everything.
    const at = px(glow, n, 6, 6);
    expect(at[0]).toBeGreaterThan(0.25);
    expect(px(both, n, 6, 6)[0]).toBeCloseTo(at[0] * vignetteAt(6, 6, n, n, 1), 5);
    // And the glow is grey once the colour is taken out after it.
    const grey = px(finishLinear(img, n, n, 1, only({ bloom: 1, saturation: -1 })), n, 6, 6);
    expect(grey[0]).toBeCloseTo(grey[1], 6);
    expect(grey[0]).toBeCloseTo(0.2126 * at[0] + 0.7152 * at[1] + 0.0722 * at[2], 5);
  });

  it('never touches the coverage, and leaves nothing where nothing is', () => {
    const img = image(16, 16, (x, y) => (x === 8 && y === 8 ? [40, 40, 40, 1] : x < 4 ? [0.3, 0.3, 0.3, 0] : [0.3, 0.2, 0.1, 0.25 + (y % 4) / 8]));
    const all: FinishSettings = { bloom: 1, sharpen: 1, saturation: 0.5, contrast: 0.5, vignette: 1 };
    const out = finishLinear(img, 16, 16, 1, all);
    for (let p = 0; p < 256; p++) {
      expect(out[p * 4 + 3]).toBe(img[p * 4 + 3]);
      if (img[p * 4 + 3] === 0) expect([out[p * 4], out[p * 4 + 1], out[p * 4 + 2]]).toEqual([0, 0, 0]);
      for (let c = 0; c < 3; c++) expect(out[p * 4 + c]).toBeGreaterThanOrEqual(0);
    }
  });

  it('gives the same pixels twice, and survives what is not a number', () => {
    const img = image(24, 24, (x, y) => [((x * 7 + y * 13) % 23) / 5, ((x * 3 + y * 5) % 11) / 9, ((x + y) % 4) * 2]);
    img[0] = Number.NaN;
    img[5] = Number.POSITIVE_INFINITY;
    img[8] = -3;
    const all: FinishSettings = { bloom: 0.7, sharpen: 0.4, saturation: -0.3, contrast: 0.6, vignette: 0.5 };
    const a = finishLinear(img, 24, 24, 1.5, all);
    const b = finishLinear(img.slice(), 24, 24, 1.5, all);
    expect([...a]).toEqual([...b]);
    for (const v of a) expect(Number.isFinite(v)).toBe(true);
    // The image given is not written.
    expect(Number.isNaN(img[0])).toBe(true);
  });
});

describe('a picture inside a larger image (the output frame in a viewport)', () => {
  it('has the vignette of the picture alone: the frame on screen is the file', () => {
    // A 40 × 20 picture, alone and inside a 64 × 48 image with a margin around it.
    const all = only({ vignette: 0.8 });
    const alone = finishLinear(image(40, 20, () => [0.5, 0.5, 0.5]), 40, 20, 1, all);
    const frame = { x: 12, y: 14, width: 40, height: 20 };
    const inside = finishLinear(image(64, 48, () => [0.5, 0.5, 0.5]), 64, 48, 1, all, frame);
    for (const [x, y] of [
      [0, 0],
      [39, 19],
      [20, 10],
      [7, 15],
    ]) {
      expect(px(inside, 64, x + 12, y + 14)[0]).toBeCloseTo(px(alone, 40, x, y)[0], 6);
    }
    // Outside the frame it goes on darkening, never under nothing.
    expect(px(inside, 64, 0, 0)[0]).toBeLessThan(px(inside, 64, 12, 14)[0]);
    expect(px(inside, 64, 0, 0)[0]).toBeGreaterThanOrEqual(0);
    expect(vignetteAt(-200, -200, 40, 20, 1)).toBe(0);
    // Without a frame the image is the picture.
    const whole = finishLinear(image(64, 48, () => [0.5, 0.5, 0.5]), 64, 48, 1, all);
    expect(px(whole, 64, 12, 14)[0]).toBeGreaterThan(px(inside, 64, 12, 14)[0]);
  });

  it('has the glow of the picture alone, by its height and not the image’s', () => {
    // The same highlight in a 360-line picture, alone and framed inside an image of 720 lines.
    const lit = (x: number, y: number, cx: number, cy: number) => Math.abs(x - cx) < 12 && Math.abs(y - cy) < 12;
    const alone = finishLinear(image(360, 360, (x, y) => (lit(x, y, 180, 180) ? [30, 30, 30] : [0, 0, 0])), 360, 360, 1, only({ bloom: 1 }));
    const frame = { x: 180, y: 180, width: 360, height: 360 };
    const big = image(720, 720, (x, y) => (lit(x, y, 360, 360) ? [30, 30, 30] : [0, 0, 0]));
    const inside = finishLinear(big, 720, 720, 1, only({ bloom: 1 }), frame);
    const whole = finishLinear(big, 720, 720, 1, only({ bloom: 1 }));
    const at = px(alone, 360, 180 + 30, 180)[0];
    expect(at).toBeGreaterThan(0.01);
    expect(px(inside, 720, 360 + 30, 360)[0]).toBeCloseTo(at, 5);
    // Counted by the image's own height the glow is twice as wide: another picture.
    expect(Math.abs(px(whole, 720, 360 + 30, 360)[0] - at)).toBeGreaterThan(at * 0.05);
  });

  it('is found from the camera on screen, in the pixels of the image drawn', () => {
    const state = createInitialState();
    const cam = activeCamera(state);
    const r = cameraFrameRect(cam, 1000, 800);
    expect(frameInImage(cam, 1000, 800, 1000, 800)).toEqual({ x: r.x, y: r.y, width: r.width, height: r.height });
    // A screen of two device pixels per CSS pixel, and a gesture's frame at a quarter of the size.
    expect(frameInImage(cam, 1000, 800, 2000, 1600)).toEqual({ x: r.x * 2, y: r.y * 2, width: r.width * 2, height: r.height * 2 });
    expect(frameInImage(cam, 1000, 800, 250, 200)).toEqual({ x: r.x / 4, y: r.y / 4, width: r.width / 4, height: r.height / 4 });
    expect(frameInImage(cam, 0, 0, 100, 100)).toBeNull();
  });
});

describe('the same adjustments in rt (E5b-2b, engine/crates/rt-cli/src/finish.rs)', () => {
  it('give the same bits: the hash both sides pin', () => {
    const w = 60;
    const h = 800;
    const img = image(w, h, (x, y) => {
      const lit = (x * 7 + y * 13) % 97 === 0 ? 40 : 0;
      return [((x * 3 + y) % 64) / 64 + lit, ((x + y * 5) % 128) / 128 + lit / 2, (y % 32) / 16, x < 4 ? 0 : 0.25 * (1 + (x % 4))];
    });
    const out = finishLinear(img, w, h, 1.5, { bloom: 0.7, sharpen: 0.4, saturation: -0.3, contrast: 0.6, vignette: 0.5 });
    expect(fnv1a(out).toString(16)).toBe(pinned('engine/crates/rt-cli/src/finish.rs', 'PINNED_FINISH').toString(16));
  });
});

describe('the live view of a render (E5b-2b)', () => {
  it('shows the adjustments, as the file will have them', () => {
    const w = 80;
    const h = 60;
    const sum = image(w, h, (x, y) => (x > 30 && x < 40 && y > 20 && y < 30 ? [6, 5, 4] : [0.4, 0.2, 0.1]));
    const curve = new DisplayCurve(0.5, 1);
    const all: FinishSettings = { bloom: 0.8, sharpen: 0.3, saturation: -0.5, contrast: 0.3, vignette: 0.9 };
    const live = liveImage({ sum, width: w, height: h, samples: 1 }, 1, curve, all).rgba;
    const file = straightBytes(finishLinear(sum, w, h, 2 ** 0.5, all), 0.5, 1);
    expect(Math.max(...live.map((v, i) => Math.abs(v - file[i])))).toBeLessThanOrEqual(1);
    const plain = liveImage({ sum, width: w, height: h, samples: 1 }, 1, curve).rgba;
    expect(Math.max(...live.map((v, i) => Math.abs(v - plain[i])))).toBeGreaterThan(20);
  });
});

describe('the viewport and the file', () => {
  /** An accumulation of `samples` samples of a picture with a highlight, a gradient and a partly covered band. */
  function accumulation(samples: number): Accumulator {
    const w = 80;
    const h = 72;
    const acc = new Accumulator(w, h);
    for (const t of acc.tiles) {
      const one = new Float32Array(t.w * t.h * 4);
      for (let y = 0; y < t.h; y++) {
        for (let x = 0; x < t.w; x++) {
          const gx = t.x + x;
          const gy = t.y + y;
          const a = gy > 60 ? 0.5 : 1;
          const v = gx > 36 && gx < 42 && gy > 30 && gy < 36 ? [9, 8, 6] : [gx / 160, 0.15, gy / 144];
          // Premultiplied sums, as the engine gives them.
          one.set([v[0] * a, v[1] * a, v[2] * a, a], (y * t.w + x) * 4);
        }
      }
      const data = new Float32Array(one.length * samples);
      for (let s = 0; s < samples; s++) data.set(one, s * one.length);
      expect(acc.add(t.index, 0, samples, data)).toBe(true);
    }
    return acc;
  }

  it('draw the same picture: the view with adjustments is the file with them', () => {
    const acc = accumulation(4);
    const all: FinishSettings = { bloom: 0.8, sharpen: 0.5, saturation: 0.3, contrast: 0.4, vignette: 0.6 };
    for (const [ev, tonemap] of [
      [0, 0],
      [1.5, 1],
      [-1, 2],
    ]) {
      const curve = new DisplayCurve(ev, tonemap);
      const view = finishedBytes(acc, curve, all);
      const gain = 2 ** ev;
      const file = straightBytes(finishLinear(straightOf(acc.sum, 4), acc.width, acc.height, gain, all), ev, tonemap);
      let worst = 0;
      for (let i = 0; i < view.length; i++) worst = Math.max(worst, Math.abs(view[i] - file[i]));
      expect(worst).toBeLessThanOrEqual(1);
      // And it is not the picture without them.
      const plain = acc.imageBytes(curve);
      let apart = 0;
      for (let i = 0; i < view.length; i++) apart = Math.max(apart, Math.abs(view[i] - plain[i]));
      expect(apart).toBeGreaterThan(20);
    }
  });

  it('a view notices its adjustments changing, once', () => {
    const view = new FinishView();
    const state = createInitialState();
    expect(view.update(state.image)).toBe(false);
    expect(view.settings).toBeNull();
    expect(view.update({ ...state.image, vignette: 0.4 })).toBe(true);
    expect(view.settings).toEqual(only({ vignette: 0.4 }));
    expect(view.update({ ...state.image, vignette: 0.4 })).toBe(false);
    // The exposure and the curve are not its business.
    expect(view.update({ ...state.image, vignette: 0.4, exposureEv: 2, viewTransform: 'AGX' })).toBe(false);
    expect(view.update(state.image)).toBe(true);
    expect(view.settings).toBeNull();
    expect(view.due(0)).toBe(true);
  });

  it('an accumulation without samples is nothing, and a picture kept between drawings is the same picture', () => {
    const empty = new Accumulator(40, 40);
    const curve = new DisplayCurve(0, 1);
    expect([...finishedBytes(empty, curve, only({ vignette: 1, bloom: 1 }))].every((v) => v === 0)).toBe(true);
    const acc = accumulation(2);
    const view = new FinishView();
    view.update({ ...createInitialState().image, bloom: 0.5, vignette: 0.5 });
    const first = view.picture(acc, curve).slice();
    expect([...view.picture(acc, curve)]).toEqual([...first]);
    expect([...first]).toEqual([...finishedBytes(acc, curve, view.settings!)]);
  });
});
