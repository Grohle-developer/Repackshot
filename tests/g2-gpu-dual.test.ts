// G2, the desktop's two engines (render/gpu/dual.ts): who shows the view and who makes a Render, with fakes of both; and
// the meter's line about the GPU.

import { afterEach, describe, expect, it } from 'vitest';
import { createInitialState, type ProjectState } from '../src/core/store';
import { DualEngine } from '../src/render/gpu/dual';
import { GpuLane, type GpuReason } from '../src/render/gpu/choice';
import type { GpuScene } from '../src/render/gpu/scene';
import type { GpuTracer } from '../src/render/gpu/tracer';
import type { NativeEngine } from '../src/render/native';
import type { PathTracerEngine } from '../src/render/pathtracer';
import { gpuSumsProblem } from '../src/render/gpu/tracer';
import { gpuNote } from '../src/ui/panels/viewport-overlays';
import { getLang, setLang } from '../src/ui/strings';
import { GPU_CASES } from './browser/gpu-scene';

function fake(name: string) {
  const log: string[] = [];
  const e = {
    log,
    active: false,
    reasons: [] as GpuReason[],
    gpuOnly: false,
    gpuDown: false,
    gpuCompiling: false,
    prepareView: () => void log.push('prepare'),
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
    gpu.reasons = ['EFFECTS'];
    dual.frame();
    // Nothing changed: not asked again.
    expect([native.active, gpu.active]).toEqual([false, true]);
    dual.sync({ ...state }, state);
    dual.frame();
    expect([native.active, gpu.active]).toEqual([true, false]);
    expect(dual.status()).toMatchObject({ device: 'native', gpuWhy: ['EFFECTS'] });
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

  it('G17: shows the view on the native engine while the card compiles its shader, and on the card as soon as it is there', () => {
    const { native, gpu, dual, state } = make();
    dual.setActive(true);
    expect([native.active, gpu.active]).toEqual([false, true]);
    // The card says so when it is asked for the view.
    gpu.gpuCompiling = true;
    dual.frame();
    expect([native.active, gpu.active]).toEqual([true, false]);
    expect(dual.status()).toMatchObject({ device: 'native', gpuWhy: ['COMPILING'] });
    // Nothing changed: nothing more is asked; another scene, whose shader may be another, is.
    dual.frame();
    expect(gpu.log).not.toContain('prepare');
    dual.sync({ ...state }, state);
    dual.frame();
    expect(gpu.log.filter((x) => x === 'prepare')).toHaveLength(1);
    expect([native.active, gpu.active]).toEqual([true, false]);
    gpu.gpuCompiling = false;
    dual.frame();
    expect([native.active, gpu.active]).toEqual([false, true]);
    expect(dual.status().gpuWhy).toBeUndefined();
  });

  it('makes a Render where it can be made, and again natively when the card fails', async () => {
    const { native, gpu, dual } = make();
    expect(gpu.gpuOnly).toBe(true);
    expect(await dual.renderPixels(opts)).toBe('gpu');
    // The AI wants the passes in the launcher: the native engine's.
    expect(await dual.renderPixels({ ...opts, passesInLauncher: true })).toBe('native');
    gpu.reasons = ['SECTION'];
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

describe('G17: a card that failed', () => {
  const lane = () => new GpuLane({ lost: false } as GpuTracer, 'GPU');
  const scene: GpuScene = GPU_CASES.plastics();
  const failed = (l: GpuLane, key?: string) => l.reasons(scene, key).includes('FAILED');

  it('is tried again with other parts, when it was the parts it could not take', () => {
    const l = lane();
    l.fail(new Error('out of memory'), 'big');
    expect(failed(l, 'big')).toBe(true);
    expect(failed(l)).toBe(true);
    expect(failed(l, 'small')).toBe(false);
    expect(l.failed).toBeNull();
    // Three scenes that do not fit: there is no room at all.
    l.fail(new Error('out of memory'), 'a');
    l.fail(new Error('out of memory'), 'b');
    expect(failed(l, 'c')).toBe(true);
  });

  it('is not tried again when the failure is its own (a driver that computes the shader wrongly)', () => {
    const l = lane();
    l.fail(new Error('the graphics card returned an empty image'));
    expect(failed(l, 'other')).toBe(true);
  });
});

describe('what the meter says of the GPU', () => {
  const lang = getLang();
  afterEach(() => setLang(lang));
  it('names what the CPU renders for, only to who chose the GPU; a card that failed, always', () => {
    setLang('en');
    const card = 'Card';
    expect(gpuNote({ gpu: { name: card } }, 'GPU', card)).toBe('');
    expect(gpuNote({ gpuWhy: ['EFFECTS', 'SECTION'] }, 'GPU', card)).toMatch(/ambient effects.*, the section view/);
    expect(gpuNote({ gpuWhy: ['EFFECTS'] }, 'AUTO', card)).toBe('');
    // G17: the wait for the shader is said to both.
    for (const choice of ['AUTO', 'GPU'] as const) expect(gpuNote({ gpuWhy: ['COMPILING'] }, choice, card)).toMatch(/getting ready.*CPU renders meanwhile/);
    expect(gpuNote({ gpuWhy: ['FAILED'] }, 'AUTO', card)).toMatch(/failed/);
    expect(gpuNote({ gpuWhy: ['FAILED'] }, 'CPU', card)).toBe('');
    // Why it failed, when it is known: the person can read it and pass it on (an Android tablet's card gave a grey image).
    expect(gpuNote({ gpuWhy: ['FAILED'], gpuFailure: 'the graphics card returned an empty image' }, 'GPU', card)).toBe('The graphics card failed (the graphics card returned an empty image): the CPU renders');
    expect(gpuNote({}, 'GPU', null)).toMatch(/No graphics card/);
    expect(gpuNote({}, 'AUTO', null)).toBe('');
    setLang('es');
    expect(gpuNote({ gpuWhy: ['EFFECTS'] }, 'GPU', card)).toMatch(/efectos de ambiente/);
  });
});

describe('a card whose driver computes the shader wrongly', () => {
  it('has its image refused: values that are not numbers, or nothing at all after samples', () => {
    const image = new Float32Array([0.2, 0.3, 0.1, 1, 0, 0, 0, 1]);
    expect(gpuSumsProblem(image, 4)).toBeNull();
    // A transparent pixel over an empty set is a real zero; only an image with nothing anywhere is refused.
    expect(gpuSumsProblem(new Float32Array([0, 0, 0, 0, 0.5, 0.5, 0.5, 1]), 4)).toBeNull();
    expect(gpuSumsProblem(new Float32Array(8), 4)).toMatch(/empty image/);
    expect(gpuSumsProblem(new Float32Array(8), 0)).toBeNull();
    expect(gpuSumsProblem(new Float32Array([NaN, 0.3, 0.1, 1, Infinity, 0, 0, 1]), 4)).toMatch(/2 values that are not numbers/);
  });
});
