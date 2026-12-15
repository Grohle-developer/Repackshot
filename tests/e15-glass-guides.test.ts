// Phase E15 on the page: the denoiser's guides through glass. The setting (on in a new project, off in a project saved
// before it: the migration), the RNDR.denoise bit the engines read, the pass accumulator that keeps the guides apart from
// the passes of the contract (the AI receives those, first hit and byte for byte), and, with the real rt.wasm, the two
// exports the workers call: a label seen through a pane has its own albedo in the guide and the glass's in the pass.

import { describe, expect, it } from 'vitest';
import { DENOISE_GLASS_GUIDES, DENOISE_IMAGE, DENOISE_KEEP_NOISY, denoiseBits } from '../src/core/caustics';
import { AI_PASS_KEYS, passMask } from '../src/core/passes';
import { DEFAULT_ADVANCED, defaultRenderSettings, engineFieldsOf, migrateRender, patchSettings } from '../src/core/render';
import { defaultCamera, defaultEnvironment, defaultFloor, defaultMaterial, defaultRender, IDENTITY_ROWS, writeRsb, type RsbMesh, type RsbScene } from '../src/io/rsb';
import { ALBEDO_BIT, GUIDE_GLASS_BIT, hasGuideExports, NORMAL_BIT, PassAccumulator, Scratch, tileAlbedo, tileGuideAlbedo, tileGuideNormal } from '../src/render/pass-planes';
import { tileGrid } from '../src/render/tiles';
import { loadRt, RT_WASM } from './wasm-engine';

const X2 = passMask([...AI_PASS_KEYS]);

describe('the setting', () => {
  it('is on in a new project and off in a project saved before E15', () => {
    expect(DEFAULT_ADVANCED.denoiseGlass).toBe(true);
    expect(defaultRenderSettings().advanced.denoiseGlass).toBe(true);
    const before = { quality: 'FINAL', advanced: { maxBounces: 12, clampIndirect: 4, seed: 7, denoise: 'BOTH' } };
    expect(migrateRender(before).advanced.denoiseGlass).toBe(false);
    expect(migrateRender({ finishBy: 'SAMPLES', maxSamples: 64 }).advanced.denoiseGlass).toBe(false);
    expect(migrateRender(undefined).advanced.denoiseGlass).toBe(false);
    const queued = migrateRender({ ...before, queue: [{ id: 'job-1', seq: 1, settings: before }] });
    expect(queued.queue.every((j) => !j.settings.advanced.denoiseGlass)).toBe(true);
    // What a project of E15 saved is kept, on and off alike.
    expect(migrateRender({ ...before, advanced: { ...before.advanced, denoiseGlass: true } }).advanced.denoiseGlass).toBe(true);
    expect(migrateRender({ ...before, advanced: { ...before.advanced, denoiseGlass: false } }).advanced.denoiseGlass).toBe(false);
  });

  it('is a boolean, and nonsense is the default', () => {
    const s = defaultRenderSettings();
    const set = (v: unknown) => patchSettings(s, { advanced: { ...s.advanced, denoiseGlass: v as boolean } }).advanced.denoiseGlass;
    expect([set(true), set(false), set('yes'), set(undefined)]).toEqual([true, false, true, true]);
  });

  it('is bit 2 of RNDR.denoise, only where the image is denoised, and the contract stays as it was', () => {
    expect(DENOISE_GLASS_GUIDES).toBe(4);
    expect(denoiseBits('BOTH', 'RENDER', true, true)).toBe(DENOISE_IMAGE | DENOISE_KEEP_NOISY | DENOISE_GLASS_GUIDES);
    expect(denoiseBits('BOTH', 'RENDER', true)).toBe(DENOISE_IMAGE | DENOISE_KEEP_NOISY);
    expect(denoiseBits('VIEWPORT', 'RENDER', false, true)).toBe(0);
    expect(engineFieldsOf(DEFAULT_ADVANCED, 'RENDER').denoise).toBe(DENOISE_IMAGE | DENOISE_GLASS_GUIDES);
    expect(engineFieldsOf({ ...DEFAULT_ADVANCED, denoiseGlass: false }, 'RENDER').denoise).toBe(DENOISE_IMAGE);
    // The bit is no pass: it is outside the keys of the contract.
    expect(GUIDE_GLASS_BIT).toBe(1 << 30);
    expect(GUIDE_GLASS_BIT & ((1 << 17) - 1)).toBe(0);
  });
});

describe('the pass accumulator keeps the guides apart from the passes of the contract', () => {
  const tiles = tileGrid(40, 3, 32);
  const t = tiles[1]; // 8 x 3 at x = 32
  const albedo = (s: number) => new Float32Array(t.w * t.h * 3).fill(0.5 + 0.1 * s);
  const guide = (s: number) => new Float32Array(t.w * t.h * 3).fill(0.2 + 0.1 * s);
  const make = (mask: number) => {
    const acc = new PassAccumulator(40, 3, mask, tiles);
    for (let s = 0; s < 2; s++) expect(acc.addAlbedo(1, s, 1, albedo(s), guide(s))).toBe(true);
    acc.setGuideNormal(1, new Float32Array(t.w * t.h * 3).fill(0.25));
    return acc;
  };

  it('resolve() is the passes of the contract, with or without the guides', () => {
    const plain = make(X2);
    const guided = make(X2 | GUIDE_GLASS_BIT);
    expect(plain.hasGuides).toBe(false);
    expect(guided.hasGuides).toBe(true);
    const [a, b] = [plain.resolve(), guided.resolve()];
    expect(Object.keys(b).sort()).toEqual(Object.keys(a).sort());
    expect(Array.from(b.albedo!)).toEqual(Array.from(a.albedo!));
    expect(Array.from(b.normal!)).toEqual(Array.from(a.normal!));
  });

  it('resolveForDenoise() has the guides in the albedo and normal planes, divided like the albedo', () => {
    const acc = make(X2 | GUIDE_GLASS_BIT);
    const d = acc.resolveForDenoise();
    const i = (1 * 40 + 33) * 3; // a pixel of the second tile
    // Two samples of 0.2 and 0.3: the mean 0.25; the pass's own albedo is 0.55.
    expect(d.albedo![i]).toBeCloseTo(0.25, 6);
    expect(acc.resolve().albedo![i]).toBeCloseTo(0.55, 6);
    expect(d.normal![i]).toBe(0.25);
    expect(acc.resolve().normal![i]).toBe(0);
    // Without the guides, it is resolve().
    const plain = make(X2);
    expect(Array.from(plain.resolveForDenoise().albedo!)).toEqual(Array.from(plain.resolve().albedo!));
  });

  it('makes guides only with the albedo and the normal, and refuses a short plane', () => {
    expect(new PassAccumulator(40, 3, GUIDE_GLASS_BIT | ALBEDO_BIT, tiles).hasGuides).toBe(false);
    expect(new PassAccumulator(40, 3, GUIDE_GLASS_BIT | NORMAL_BIT, tiles).hasGuides).toBe(false);
    const acc = new PassAccumulator(40, 3, X2 | GUIDE_GLASS_BIT, tiles);
    expect(acc.setGuideNormal(1, new Float32Array(3))).toBe(false);
    // A guide shorter than the samples is not summed: the albedo's own sums are.
    expect(acc.addAlbedo(1, 0, 1, albedo(0), new Float32Array(4))).toBe(true);
    expect(acc.resolveForDenoise().albedo![(33) * 3]).toBe(0);
  });
});

/** A pane of glass over a two-tone label, as the engine's own test of E15 has them. */
function paneScene(): RsbScene {
  const box = (min: number[], max: number[]): RsbMesh => {
    const p = (x: boolean, y: boolean, z: boolean) => [x ? max[0] : min[0], y ? max[1] : min[1], z ? max[2] : min[2]];
    const c = [p(false, false, false), p(true, false, false), p(true, true, false), p(false, true, false), p(false, false, true), p(true, false, true), p(true, true, true), p(false, true, true)];
    const quads = [[0, 3, 2, 1], [4, 5, 6, 7], [0, 1, 5, 4], [2, 3, 7, 6], [1, 2, 6, 5], [3, 0, 4, 7]];
    return { positions: c.flat(), normals: [], indices: quads.flatMap((q) => [q[0], q[1], q[2], q[0], q[2], q[3]]), materialId: 0 };
  };
  const quad = (x0: number, x1: number, materialId: number): RsbMesh => ({ positions: [x0, 30, -20, x1, 30, -20, x1, 30, 20, x0, 30, 20], normals: [], indices: [0, 1, 2, 0, 2, 3], materialId });
  const glass = { ...defaultMaterial(), kind: 1, baseColor: [1, 1, 1] as [number, number, number], roughness: 0, ior: 1.5, transmission: 1 };
  const paper = (c: number) => ({ ...defaultMaterial(), baseColor: [c, c, c] as [number, number, number], ior: 1 });
  return {
    camera: { ...defaultCamera(), position: [0, -120, 0], target: [0, 0, 0] },
    materials: [glass, paper(0.8), paper(0.1)],
    meshes: [box([-30, -5, -20], [30, 5, 20]), quad(-60, 0, 1), quad(0, 60, 2)],
    instances: null,
    lights: [],
    environment: defaultEnvironment(),
    floor: defaultFloor(),
    render: { ...defaultRender(), width: 32, height: 16, maxSamples: 1, maxDepth: 8 },
    bitmaps: [],
  };
}

describe.skipIf(!RT_WASM)('with the real rt.wasm', () => {
  it('has the exports the workers call, and the label behind the pane is in the guide and not in the pass', async () => {
    const rt = await loadRt();
    expect(hasGuideExports(rt)).toBe(true);
    const rsb = writeRsb(paneScene());
    const ptr = rt.rt_alloc(rsb.length);
    new Uint8Array(rt.memory.buffer, ptr, rsb.length).set(rsb);
    const handle = rt.rt_scene_load(ptr, rsb.length);
    rt.rt_free(ptr, rsb.length);
    expect(handle).not.toBe(0);
    const scratch = new Scratch(rt);
    try {
      const t = { x: 0, y: 0, w: 32, h: 16 };
      const first = new Float32Array(32 * 16 * 3);
      const guide = new Float32Array(32 * 16 * 3);
      tileAlbedo(rt, handle, t, 0, scratch, first, 0);
      tileGuideAlbedo(rt, handle, t, 0, scratch, guide, 0);
      const normal = tileGuideNormal(rt, handle, t, scratch);
      expect(normal.length).toBe(32 * 16 * 3);
      // The pane covers the middle of the picture (x within ±30 of ±41 at its distance): the pixels at 12 and 20 of the
      // middle row, on the paper side and on the ink side.
      const at = (plane: Float32Array, x: number) => plane[(8 * 32 + x) * 3 + 1];
      // The pass is the glass's own colour (white) on both sides; the guide tells the paper from the ink, times what the
      // glass lets through (about 0.92 on the axis, a little less away from it).
      expect(at(first, 12)).toBe(1);
      expect(at(first, 20)).toBe(1);
      expect(at(guide, 12)).toBeGreaterThan(0.7 * 0.8);
      expect(at(guide, 12)).toBeLessThan(0.8);
      expect(at(guide, 20)).toBeGreaterThan(0.08 * 0.8);
      expect(at(guide, 20)).toBeLessThan(0.1);
      // Beyond the pane (x = 1, 30) the label is seen directly: the guide is the pass.
      expect(at(guide, 1)).toBe(at(first, 1));
      expect(at(guide, 30)).toBe(at(first, 30));
      // The normal faces the camera (-Y) behind the pane and anywhere on the flat label.
      expect(normal[(8 * 32 + 12) * 3 + 1]).toBeCloseTo(-1, 5);
    } finally {
      scratch.free();
      rt.rt_scene_free(handle);
    }
  });
});
