// G2, the desktop's two engines (render/gpu/dual.ts): who shows the view and who makes a Render, with fakes of both; and
// the meter's line about the GPU.

import { afterEach, describe, expect, it } from 'vitest';
import { createInitialState, type ProjectState } from '../src/core/store';
import { DualEngine } from '../src/render/gpu/dual';
import type { GpuReason } from '../src/render/gpu/choice';
import type { NativeEngine } from '../src/render/native';
import type { PathTracerEngine } from '../src/render/pathtracer';
import { gpuNote } from '../src/ui/panels/viewport-overlays';
import { getLang, setLang } from '../src/ui/strings';

function fake(name: string) {
  const log: string[] = [];
  const e = {
    log,
    active: false,
    reasons: [] as GpuReason[],
    gpuOnly: false,
    gpuDown: false,
    fails: null as Error | null,
    setActive(on: boolean) {
      if (on !== e.active) log.push(on ? 'on' : 'off');
      e.active = on;
    },
    viewReasons: () => e.reasons,
    renderReasons: () => e.reasons,
    sync: () => void log.push('sync'),
    resize: () => void log.push('resize'),
    frame: () => void log.push('frame'),
    status: () => ({ samples: 1, seconds: 0, converged: false, device: name }),
    renderPixels: async () => {
      log.push('render');
      if (e.fails) throw e.fails;
      return name;
    },
    dispose: () => void log.push('dispose'),
  };
  return e;
}

describe('the native engine and the GPU', () => {
  const make = () => {
    const native = fake('native');
    const gpu = fake('gpu');
    const dual = new DualEngine(native as unknown as NativeEngine, gpu as unknown as PathTracerEngine);
    const state: ProjectState = createInitialState();
    dual.sync(state, null);
    return { native, gpu, dual, state };
  };
  const opts = { width: 8, height: 8, maxSamples: 1, maxSeconds: 0, transparent: false };

  it('gives the view to the one that does the scene, one at a time, and asks again after a change', () => {
    const { native, gpu, dual, state } = make();
    dual.setActive(true);
    expect([native.active, gpu.active]).toEqual([false, true]);
    gpu.reasons = ['GLASS'];
    dual.frame();
    // Nothing changed: not asked again.
    expect([native.active, gpu.active]).toEqual([false, true]);
    dual.sync({ ...state }, state);
    dual.frame();
    expect([native.active, gpu.active]).toEqual([true, false]);
    expect(dual.status()).toMatchObject({ device: 'native', gpuWhy: ['GLASS'] });
    gpu.reasons = [];
    dual.sync(state, null);
    dual.frame();
    expect([native.active, gpu.active]).toEqual([false, true]);
    expect(dual.status().gpuWhy).toBeUndefined();
    dual.setActive(false);
    expect([native.active, gpu.active]).toEqual([false, false]);
  });

  it('goes back to the native engine when the card fails, without a change of the scene', () => {
    const { native, gpu, dual } = make();
    dual.setActive(true);
    gpu.gpuDown = true;
    gpu.reasons = ['FAILED'];
    dual.frame();
    expect([native.active, gpu.active]).toEqual([true, false]);
    expect(dual.status().gpuWhy).toEqual(['FAILED']);
  });

  it('makes a Render where it can be made, and again natively when the card fails', async () => {
    const { native, gpu, dual } = make();
    expect(gpu.gpuOnly).toBe(true);
    expect(await dual.renderPixels(opts)).toBe('gpu');
    // The AI wants the passes in the launcher: the native engine's.
    expect(await dual.renderPixels({ ...opts, passesInLauncher: true })).toBe('native');
    gpu.reasons = ['TEXTURES'];
    expect(await dual.renderPixels(opts)).toBe('native');
    gpu.reasons = [];
    gpu.fails = new Error('card lost');
    gpu.gpuDown = true;
    expect(await dual.renderPixels(opts)).toBe('native');
    expect(native.log.filter((x) => x === 'render')).toHaveLength(3);
    // A stop, and an error that is not the card's, are what they are.
    const abort = new AbortController();
    abort.abort();
    await expect(dual.renderPixels({ ...opts, signal: abort.signal })).rejects.toThrow('card lost');
    gpu.gpuDown = false;
    await expect(dual.renderPixels(opts)).rejects.toThrow('card lost');
  });
});

describe('what the meter says of the GPU', () => {
  const lang = getLang();
  afterEach(() => setLang(lang));
  it('names what the CPU renders for, only to who chose the GPU; a card that failed, always', () => {
    setLang('en');
    const card = 'Card';
    expect(gpuNote({ gpu: { name: card, sharp: false } }, 'GPU', card)).toBe('');
    expect(gpuNote({ gpu: { name: card, sharp: true } }, 'GPU', card)).toMatch(/sharp/);
    expect(gpuNote({ gpuWhy: ['GLASS', 'TEXTURES'] }, 'GPU', card)).toMatch(/glass, images and labels/);
    expect(gpuNote({ gpuWhy: ['GLASS'] }, 'AUTO', card)).toBe('');
    expect(gpuNote({ gpuWhy: ['FAILED'] }, 'AUTO', card)).toMatch(/failed/);
    expect(gpuNote({ gpuWhy: ['FAILED'] }, 'CPU', card)).toBe('');
    expect(gpuNote({}, 'GPU', null)).toMatch(/No graphics card/);
    expect(gpuNote({}, 'AUTO', null)).toBe('');
    setLang('es');
    expect(gpuNote({ gpuWhy: ['GLASS'] }, 'GPU', card)).toMatch(/vidrio/);
  });
});
