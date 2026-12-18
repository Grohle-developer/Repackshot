// K5: path guiding on the page. The feature bit (bit 31: every bit of the features set, read as unsigned), the setting
// (Automatic in a new project, which guides nothing for now: only On guides; off in a project saved before K5, which
// renders as it did), the
// RNDR fields the writer adds only for a guided render (the bytes of before otherwise, the viewport never), one undo step
// for the switch, and, with the real rt.wasm (skipped without it, or with an engine of before K5), K2's example room
// rendered guided from the page's own RSB: the same picture as unguided.

import { describe, expect, it } from 'vitest';
import { createInitialState, createStore } from '../src/core/store';
import { DEFAULT_ADVANCED, defaultRenderSettings, guidingOf, migrateRender, patchSettings } from '../src/core/render';
import { GUIDING_ON, projectScene, TAG_RNDR, writeRsb } from '../src/io/rsb';
import { ENGINE_FEATURE_GUIDING, ENGINE_FEATURE_PORTALS, readsGuiding, samplesPortals } from '../src/render/engine';
import { interiorsState, interiorsView } from './interiors-scene';
import { sections } from './rsb-reader';
import { loadRt, renderWithPasses, resolveRgb, RT_WASM } from './wasm-engine';

describe('the guiding feature bit', () => {
  it('is bit 31: with it every bit is set, and the page reads it unsigned', () => {
    expect(ENGINE_FEATURE_GUIDING).toBe(2 ** 31);
    const all = 4294967295;
    expect(readsGuiding(all)).toBe(true);
    // What a wasm export gives before `>>> 0`, and what a bit operation on the features makes of them.
    expect(readsGuiding(-1)).toBe(true);
    expect(readsGuiding(all | 0)).toBe(true);
    expect(readsGuiding(2 ** 31 - 1)).toBe(false);
    expect(readsGuiding(undefined)).toBe(false);
    // The bits below it are read as before from the same unsigned number.
    expect(samplesPortals(all)).toBe(true);
    expect(((all & ENGINE_FEATURE_PORTALS) >>> 0) === ENGINE_FEATURE_PORTALS).toBe(true);
  });
});

/** `bytes` compiled and instantiated without imports. */
const instantiate = async (bytes: Uint8Array): Promise<WebAssembly.Instance> =>
  new WebAssembly.Instance(await WebAssembly.compile(bytes as Uint8Array<ArrayBuffer>), {});

/** A module whose only function, `rt_features`, is `i32.const <leb>; end` (the shape rt.wasm's has). */
function featuresModule(leb: number[]): Uint8Array {
  const name = [...new TextEncoder().encode('rt_features')];
  const body = [0x00, 0x41, ...leb, 0x0b];
  const code = [0x01, body.length, ...body];
  const exp = [0x01, name.length, ...name, 0x00, 0x00];
  return new Uint8Array([
    ...[0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00],
    ...[0x01, 0x05, 0x01, 0x60, 0x00, 0x01, 0x7f],
    ...[0x03, 0x02, 0x01, 0x00],
    ...[0x07, exp.length, ...exp],
    ...[0x0a, code.length, ...code],
  ]);
}

describe('tools/wasm-features.mjs with bit 31', () => {
  // An engine with every bit compiles its features to `i32.const -1`, one byte of signed LEB128: the patch the browser
  // checks serve (an engine of before, without some bits) must read it signed and splice in the longer constant.
  it('patches a one-byte -1 and a five-byte constant alike', async () => {
    const { withFeatures } = (await import('../tools/wasm-features.mjs')) as unknown as {
      withFeatures: (wasm: Uint8Array, mask: number) => { wasm: Uint8Array; before: number; after: number };
    };
    const cases: [number[], number][] = [
      [[0x7f], 4294967295],
      [[0xff, 0xff, 0xff, 0xff, 0x07], 2147483647],
    ];
    for (const [leb, value] of cases) {
      const module = featuresModule(leb);
      const plain = (await instantiate(module)).exports as { rt_features: () => number };
      expect(plain.rt_features() >>> 0).toBe(value);
      for (const mask of [~(1 << 7), ~((1 << 11) | (1 << 13)), ~(1 << 31), 0xffffffff]) {
        const patched = withFeatures(module, mask);
        expect(patched.before).toBe(value);
        expect(patched.after).toBe((value & mask) >>> 0);
        const ex = (await instantiate(patched.wasm)).exports as { rt_features: () => number };
        expect(ex.rt_features() >>> 0).toBe((value & mask) >>> 0);
      }
    }
  });
});

describe('the setting', () => {
  it('is Automatic in a new project, which guides no scene type for now; only On guides; off in a project saved before K5', () => {
    expect(DEFAULT_ADVANCED.guiding).toBe(null);
    expect(defaultRenderSettings().advanced.guiding).toBe(null);
    // The lead's call (ROADMAP K5): guiding cost time for no cleaner picture in the rooms measured, so Automatic guides
    // nothing, an Interior scene included; On guides in any scene type.
    for (const type of ['INTERIOR', 'PRODUCT', 'CATALOGUE'] as const) {
      expect(guidingOf(DEFAULT_ADVANCED, type)).toBe(false);
      expect(guidingOf(undefined, type)).toBe(false);
      expect(guidingOf({ guiding: null }, type)).toBe(false);
      expect(guidingOf({ guiding: true }, type)).toBe(true);
      expect(guidingOf({ guiding: false }, type)).toBe(false);
    }
    const before = { quality: 'FINAL', advanced: { maxBounces: 12, clampIndirect: 4, seed: 7, denoise: 'BOTH' } };
    expect(migrateRender(before).advanced.guiding).toBe(false);
    expect(migrateRender({ finishBy: 'SAMPLES', maxSamples: 64 }).advanced.guiding).toBe(false);
    expect(migrateRender(undefined).advanced.guiding).toBe(false);
    // What a project of K5 saved is kept: Automatic, on and off.
    for (const g of [null, true, false]) expect(migrateRender({ ...before, advanced: { ...before.advanced, guiding: g } }).advanced.guiding).toBe(g);
  });

  it('is Automatic, on or off, and nonsense is Automatic', () => {
    const s = defaultRenderSettings();
    const set = (v: unknown) => patchSettings(s, { advanced: { ...s.advanced, guiding: v as boolean | null } }).advanced.guiding;
    expect([set(true), set(false), set(null), set('yes'), set(undefined)]).toEqual([true, false, null, null, null]);
  });

  it('is one undo step', () => {
    const store = createStore(createInitialState());
    const steps = store.history().undo.length;
    store.dispatch({ type: 'render/set', patch: { advanced: { ...store.get().render.advanced, guiding: false } }, label: 'Path guiding' });
    expect(store.get().render.advanced.guiding).toBe(false);
    expect(store.history().undo.length).toBe(steps + 1);
    store.undo();
    expect(store.get().render.advanced.guiding).toBe(null);
  });
});

/** The payload of the RNDR section of `rsb`. */
const rndr = (rsb: Uint8Array): DataView => {
  const r = sections(rsb).find((s) => s.tag === TAG_RNDR);
  if (!r) throw new Error('no RNDR');
  return r.payload;
};

describe('the RNDR fields', () => {
  it('are written for a guided render only; the bytes of before otherwise', () => {
    const state = interiorsState();
    const plain = rndr(writeRsb(projectScene(state, interiorsView(48, 30, 8)).scene));
    // K7's pinned interiors scene: no glass depth, no adaptive sampling, no guiding.
    expect(plain.byteLength).toBe(64);
    const guided = rndr(writeRsb(projectScene(state, { ...interiorsView(48, 30, 8), guiding: true }).scene));
    expect(guided.byteLength).toBe(84);
    expect(guided.getUint32(76, true)).toBe(GUIDING_ON);
    expect(guided.getUint32(80, true)).toBe(0);
    // The rest of the section is the same.
    for (let i = 0; i < 64; i += 4) expect(guided.getUint32(i, true)).toBe(plain.getUint32(i, true));
    expect(rndr(writeRsb(projectScene(state, { ...interiorsView(48, 30, 8), guiding: false }).scene)).byteLength).toBe(64);
  });
});

const engineGuides = async (): Promise<boolean> => {
  if (!RT_WASM) return false;
  const rt = (await loadRt()) as unknown as { rt_features?: () => number };
  return readsGuiding(rt.rt_features ? rt.rt_features() >>> 0 : 0);
};

describe.skipIf(!RT_WASM)('the example room guided, in the real rt.wasm', () => {
  it('has the mean of the unguided picture', async () => {
    if (!(await engineGuides())) return; // An engine of before K5: nothing to measure.
    const rt = await loadRt();
    const [w, h, spp] = [48, 30, 32];
    const mean = (guiding: boolean) => {
      const rsb = writeRsb(projectScene(interiorsState(), { ...interiorsView(w, h, spp), guiding }).scene);
      const img = resolveRgb(renderWithPasses(rt, rsb, w, h, spp, 0).image, spp);
      let sum = 0;
      for (const v of img) sum += v;
      return { sum: sum / img.length, img };
    };
    const plain = mean(false);
    const guided = mean(true);
    expect(Math.abs(guided.sum / plain.sum - 1)).toBeLessThan(0.05);
    // Another picture's noise: the guide sampled some directions.
    expect(guided.img.some((v, i) => v !== plain.img[i])).toBe(true);
  }, 300000);
});
