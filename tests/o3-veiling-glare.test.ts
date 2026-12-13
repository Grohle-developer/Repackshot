// O3: the veiling glare (core/veiling-glare.ts, and `veil` of core/image-finish.ts): the haze stray light adds inside a
// lens, as a wide kernel on the linear image whose strength follows the lens's coatings and surfaces and a knob.

import { describe, expect, it } from 'vitest';
import { activeCamera } from '../src/core/camera';
import { finishKey, finishLinear, finishOf, veil, type FinishSettings } from '../src/core/image-finish';
import { normalizeOptics } from '../src/core/optics';
import { createInitialState, type ProjectState } from '../src/core/store';
import { composeLens, newTracedLens, normalizeTracedLens, type TracedLens } from '../src/core/traced-lens';
import { GLARE, glareControl, lensReflectance, surfaceReflectance, tracedReflectance, veilFraction, veilOfProject } from '../src/core/veiling-glare';
import { LENS_PRESCRIPTIONS } from '../src/data/lenses';
import { STRINGS } from '../src/ui/strings';

const NONE: FinishSettings = { bloom: 0, sharpen: 0, saturation: 0, contrast: 0, vignette: 0 };

/** A `w` × `h` exposed image (w × h × 3): `at(x, y)` per pixel. */
function frame(w: number, h: number, at: (x: number, y: number) => number): Float32Array {
  const e = new Float32Array(w * h * 3);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) e.fill(at(x, y), (y * w + x) * 3, (y * w + x) * 3 + 3);
  return e;
}
const sum = (e: Float32Array, c = 0) => {
  let s = 0;
  for (let i = c; i < e.length; i += 3) s += e[i];
  return s;
};

const W = 192;
const H = 108;
/** A bright window (the upper left) behind a dark product (the lower right) on a dark floor. */
const scene = () => frame(W, H, (x, y) => (x < 70 && y < 50 ? 40 : x > 110 && y > 55 && y < 100 ? 0.02 : 0.05));
const traced = (key: string, patch: Partial<TracedLens> = {}): TracedLens => ({ ...newTracedLens(key), ...patch });

describe('the strength of the veil', () => {
  it('follows the surface reflectance: the closed forms of the engine (uncoated, quarter-wave MgF2, multi-layer)', () => {
    expect(surfaceReflectance('none', 1.5)).toBeCloseTo(0.04, 6);
    expect(surfaceReflectance('none', 1.9)).toBeCloseTo(((1.9 - 1) / (1.9 + 1)) ** 2, 9);
    const nc2 = 1.38 * 1.38;
    expect(surfaceReflectance('single', 1.52)).toBeCloseTo(((nc2 - 1.52) / (nc2 + 1.52)) ** 2, 9);
    expect(surfaceReflectance('single', 1.52)).toBeCloseTo(0.0126, 3);
    expect(surfaceReflectance('multi', 1.52)).toBe(GLARE.multiReflectance);
    expect(surfaceReflectance('none', 1.5)).toBeGreaterThan(surfaceReflectance('single', 1.5));
    expect(surfaceReflectance('single', 1.5)).toBeGreaterThan(surfaceReflectance('multi', 1.5));
  });

  it('counts only the air-glass surfaces, from the glass on either side', () => {
    const g = { nd: 1.5, vd: 60 };
    const surfaces = [
      { glass: g, coating: 'none' as const }, // air to glass
      { glass: { nd: 1.7, vd: 40 }, coating: null }, // cemented: not counted
      { glass: null, coating: 'none' as const }, // glass to air, of the glass before it (1.7)
    ];
    expect(lensReflectance(surfaces)).toBeCloseTo(surfaceReflectance('none', 1.5) + surfaceReflectance('none', 1.7), 9);
    expect(lensReflectance([])).toBe(0);
  });

  it('is more with an uncoated lens than a single-layer one, and than a multi-layer one, by their reflectances', () => {
    const none = veilFraction(traced('double_gauss_normal', { coating: 'none' }));
    const single = veilFraction(traced('double_gauss_normal', { coating: 'single' }));
    const multi = veilFraction(traced('double_gauss_normal', { coating: 'multi' }));
    expect(none).toBeGreaterThan(single);
    expect(single).toBeGreaterThan(multi);
    expect(multi).toBeGreaterThan(0);
    // The ratio of two coatings is the ratio of their summed reflectances: the strength is f = control · scatter · Σ R.
    const sumOf = (c: 'none' | 'multi') => lensReflectance(composeLens(traced('double_gauss_normal', { coating: c }))!.surfaces);
    expect(none / multi).toBeCloseTo(sumOf('none') / sumOf('multi'), 9);
    expect(none).toBeCloseTo(GLARE.scatter * sumOf('none'), 9);
  });

  it('is more with more air-glass surfaces under the same coating', () => {
    const airGlass = (key: string) => composeLens(traced(key, { coating: 'none' }))!.surfaces.filter((s) => s.coating !== null).length;
    const few = LENS_PRESCRIPTIONS.find((p) => p.key === 'triplet')!.key;
    const many = LENS_PRESCRIPTIONS.find((p) => p.key === 'double_gauss_fast')!.key;
    expect(airGlass(many)).toBeGreaterThan(airGlass(few));
    expect(veilFraction(traced(many, { coating: 'none' }))).toBeGreaterThan(veilFraction(traced(few, { coating: 'none' })));
  });

  it('scales with the knob, is off at 0 and in a lens of before O3 (no knob), and never takes more than the cap', () => {
    const base = traced('double_gauss_normal', { coating: 'none' });
    expect(veilFraction({ ...base, glare: 0.5 })).toBeCloseTo(veilFraction({ ...base, glare: 1 }) / 2, 9);
    expect(veilFraction({ ...base, glare: 2 })).toBeCloseTo(veilFraction({ ...base, glare: 1 }) * 2, 9);
    expect(veilFraction({ ...base, glare: 0 })).toBe(0);
    const old = { ...base };
    delete old.glare;
    expect(veilFraction(old)).toBe(0);
    expect(glareControl({ ...base, glare: 9 })).toBe(2);
    expect(glareControl({ ...base, glare: Number.NaN })).toBe(0);
    expect(veilFraction(null)).toBe(0);
    expect(veilFraction({ ...base, glare: 2 })).toBeLessThanOrEqual(GLARE.maxFraction);
  });

  it('is a few per cent for an uncoated double Gauss and about nothing for a multi-layer coated one', () => {
    const uncoated = veilFraction(traced('double_gauss_normal', { coating: 'none' }));
    const coated = veilFraction(traced('double_gauss_normal', { coating: 'multi' }));
    expect(uncoated).toBeGreaterThan(0.03);
    expect(uncoated).toBeLessThan(0.1);
    expect(coated).toBeLessThan(0.005);
  });

  it('is read from the active camera, and only a traced lens has any; a project without one has none', () => {
    const s = createInitialState();
    expect(veilOfProject(s)).toBe(0);
    const withLens = (t: TracedLens | null): ProjectState => {
      const cam = activeCamera(s);
      return { ...s, camera: { ...s.camera, cameras: { ...s.camera.cameras, [s.camera.active]: { ...cam, optics: normalizeOptics({ traced: t }) } } } };
    };
    expect(veilOfProject(withLens(null))).toBe(0);
    expect(veilOfProject(withLens(traced('double_gauss_normal', { coating: 'none' })))).toBeGreaterThan(0.03);
    // A saved traced lens without the knob (every project of before O3) renders as it did.
    const saved = normalizeTracedLens({ key: 'double_gauss_normal', coating: 'none' })!;
    expect(saved.glare).toBeUndefined();
    expect(veilOfProject(withLens(saved))).toBe(0);
    expect(tracedReflectance(saved)).toBeGreaterThan(0);
  });

  it('starts on for a new traced lens and survives a save: the knob is kept within its range', () => {
    expect(newTracedLens('triplet').glare).toBe(1);
    expect(normalizeTracedLens({ ...newTracedLens('triplet'), glare: 7 })!.glare).toBe(2);
    expect(normalizeTracedLens({ ...newTracedLens('triplet'), glare: -1 })!.glare).toBeUndefined();
    expect(normalizeTracedLens({ ...newTracedLens('triplet'), glare: 0.4 })!.glare).toBe(0.4);
  });
});

describe('the veil on the image', () => {
  it('moves light and makes none: the total of every channel is the same', () => {
    const e = scene();
    const before = [sum(e, 0), sum(e, 1), sum(e, 2)];
    veil(e, W, H, 0.3, H);
    for (let c = 0; c < 3; c++) expect(Math.abs(sum(e, c) - before[c]) / before[c]).toBeLessThan(1e-4);
  });

  it('keeps each channel its own: a coloured light spreads as that colour', () => {
    const e = new Float32Array(W * H * 3);
    for (let y = 20; y < 40; y++) for (let x = 20; x < 40; x++) e.set([30, 6, 0], (y * W + x) * 3);
    const before = [sum(e, 0), sum(e, 1), sum(e, 2)];
    veil(e, W, H, 0.2, H);
    expect(sum(e, 2)).toBe(0);
    expect(Math.abs(sum(e, 0) - before[0]) / before[0]).toBeLessThan(1e-4);
    const far = (100 * W + 150) * 3;
    expect(e[far] / e[far + 1]).toBeGreaterThan(4.9);
    expect(e[far] / e[far + 1]).toBeLessThan(5.1);
  });

  it('leaves a black frame black, and a frame with the strength at 0 as it was', () => {
    const black = new Float32Array(W * H * 3);
    veil(black, W, H, 0.4, H);
    expect(black.every((v) => v === 0)).toBe(true);
    const e = scene();
    const copy = e.slice();
    veil(e, W, H, 0, H);
    expect(e).toEqual(copy);
  });

  it('lifts the blacks far from a bright window and lowers the window, and the lift grows with the strength', () => {
    const base = scene();
    const dark = (y: number, x: number) => (y * W + x) * 3;
    const at = (f: number) => {
      const e = scene();
      veil(e, W, H, f, H);
      return e;
    };
    const lo = at(0.05);
    const hi = at(0.2);
    const product = dark(80, 140);
    expect(lo[product]).toBeGreaterThan(base[product]);
    expect(hi[product] - base[product]).toBeGreaterThan(3 * (lo[product] - base[product]));
    // The window itself gives some of its light away, so the contrast between window and product falls.
    const window = dark(20, 30);
    expect(hi[window]).toBeLessThan(base[window]);
    expect(hi[window] / hi[product]).toBeLessThan(base[window] / base[product]);
  });

  it('is smooth and wide: away from edges, the veil falls off steadily, at most 7 % a pixel (no grain, no edges)', () => {
    const e = scene();
    veil(e, W, H, 0.2, H);
    const base = scene();
    // The veil alone (what was added to the product's flat dark floor) changes slowly across it.
    const lift = (x: number) => (e[(80 * W + x) * 3] - 0.8 * base[(80 * W + x) * 3]) / 0.2;
    for (let x = 128; x < 160; x++) {
      const step = lift(x + 1) / lift(x);
      expect(step).toBeLessThan(1);
      expect(step).toBeGreaterThan(0.93);
    }
  });

  it('is deterministic: the same image and strength give the same bits', () => {
    const a = scene();
    const b = scene();
    veil(a, W, H, 0.17, H);
    veil(b, W, H, 0.17, H);
    expect(new Uint32Array(a.buffer)).toEqual(new Uint32Array(b.buffer));
  });

  it('spreads the same over a picture of another size (the kernel is a fraction of the height)', () => {
    const small = frame(96, 54, (x, y) => (x < 35 && y < 25 ? 40 : 0.05));
    const large = frame(192, 108, (x, y) => (x < 70 && y < 50 ? 40 : 0.05));
    veil(small, 96, 54, 0.2, 54);
    veil(large, 192, 108, 0.2, 108);
    const a = small[(40 * 96 + 70) * 3];
    const b = large[(80 * 192 + 140) * 3];
    expect(Math.abs(a - b) / b).toBeLessThan(0.05);
  });
});

describe('the veil through the adjustments', () => {
  const rgba = (e: Float32Array) => {
    const out = new Float32Array(W * H * 4);
    for (let p = 0; p < W * H; p++) out.set([e[p * 3], e[p * 3 + 1], e[p * 3 + 2], 1], p * 4);
    return out;
  };

  it('is not an adjustment of a project that has none: nothing is touched', () => {
    const s = createInitialState();
    expect(finishOf(s.image)).toBeNull();
    expect(finishOf(s.image, 0)).toBeNull();
    expect(finishKey(null)).toBe('');
  });

  it('makes the settings of its own, with a key that changes with the strength', () => {
    const s = createInitialState();
    const a = finishOf(s.image, 0.05)!;
    const b = finishOf(s.image, 0.06)!;
    expect(a).toEqual({ ...NONE, glare: 0.05 });
    expect(finishKey(a)).not.toBe(finishKey(b));
    expect(finishKey(a)).not.toBe(finishKey(null));
    expect(finishOf(s.image, 9)!.glare).toBe(GLARE.maxFraction);
  });

  it('is made first, with the exposure kept: the file carries it, and a lit frame keeps its total', () => {
    const img = rgba(scene());
    const out = finishLinear(img, W, H, 2, { ...NONE, glare: 0.2 });
    expect(out).not.toBe(img);
    let a = 0;
    let b = 0;
    for (let p = 0; p < W * H; p++) {
      a += img[p * 4];
      b += out[p * 4];
      expect(out[p * 4 + 3]).toBe(1);
    }
    expect(Math.abs(a - b) / a).toBeLessThan(1e-4);
    expect(out[(80 * W + 140) * 4]).toBeGreaterThan(img[(80 * W + 140) * 4]);
  });

  it('is deterministic through the adjustments, and without it the image comes back as it was', () => {
    const img = rgba(scene());
    const a = finishLinear(img, W, H, 1, { ...NONE, glare: 0.1 });
    const b = finishLinear(img, W, H, 1, { ...NONE, glare: 0.1 });
    expect(new Uint32Array(a.buffer)).toEqual(new Uint32Array(b.buffer));
    expect(finishLinear(img, W, H, 1, null)).toBe(img);
  });
});

describe('the interface strings', () => {
  it('exist in English and in Spanish', () => {
    for (const k of ['camera.lensGlare', 'camera.lensGlareAux', 'camera.lensGlareNow'] as const) {
      const en = STRINGS.en[k];
      const es = STRINGS.es[k];
      expect(en.length).toBeGreaterThan(3);
      expect(es.length).toBeGreaterThan(3);
      expect(en).not.toBe(es);
    }
  });
});
