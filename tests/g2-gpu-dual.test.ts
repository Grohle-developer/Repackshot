// G2, the desktop's two engines (render/gpu/dual.ts): who shows the view and who makes a Render, with fakes of both; and
// the meter's line about the GPU.

import { afterEach, describe, expect, it, vi } from 'vitest';
import { createInitialState, type ProjectState } from '../src/core/store';
import { DualEngine } from '../src/render/gpu/dual';
import type { GpuReason } from '../src/render/gpu/choice';
import type { NativeEngine } from '../src/render/native';
import type { PathTracerEngine } from '../src/render/pathtracer';
import { gpuSumsProblem } from '../src/render/gpu/tracer';
import { WGSL, WGSL_PLAIN } from '../src/render/gpu/wgsl';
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
    gpuFailure: null as string | null,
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
      return { by: name };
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
    gpu.gpuFailure = 'out of memory';
    dual.frame();
    expect([native.active, gpu.active]).toEqual([true, false]);
    // G18: and what the card said (the meter gave no reason on the desktop).
    expect(dual.status()).toMatchObject({ gpuWhy: ['FAILED'], gpuFailure: 'out of memory' });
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
    expect(await dual.renderPixels(opts)).toEqual({ by: 'gpu' });
    // The AI wants the passes in the launcher: the native engine's.
    expect(await dual.renderPixels({ ...opts, passesInLauncher: true })).toEqual({ by: 'native' });
    // G18: the image says why it was not the card's.
    gpu.reasons = ['SECTION'];
    expect(await dual.renderPixels(opts)).toEqual({ by: 'native', gpuWhy: ['SECTION'] });
    gpu.reasons = [];
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    gpu.fails = new Error('card lost');
    gpu.gpuFailure = 'card lost';
    expect(await dual.renderPixels(opts)).toEqual({ by: 'native', gpuWhy: ['FAILED'], gpuFailure: 'card lost' });
    expect(native.log.filter((x) => x === 'render')).toHaveLength(3);
    // G18: an error of the page beside the card (its memory) is not the end of the render either: the native engine needs none of it.
    gpu.fails = new RangeError('Array buffer allocation failed');
    gpu.gpuFailure = null;
    expect(await dual.renderPixels(opts)).toEqual({ by: 'native', gpuWhy: ['FAILED'] });
    expect(warn).toHaveBeenCalledTimes(2);
    warn.mockRestore();
    // A stop is a stop.
    const abort = new AbortController();
    abort.abort();
    await expect(dual.renderPixels({ ...opts, signal: abort.signal })).rejects.toThrow('allocation failed');
  });
});

describe('what the meter says of the GPU', () => {
  const lang = getLang();
  afterEach(() => setLang(lang));
  it('names what the CPU renders for, and a card that failed; that there is no card, only to who chose it', () => {
    setLang('en');
    const card = 'Card';
    expect(gpuNote({ gpu: { name: card } }, 'GPU', card)).toBe('');
    expect(gpuNote({ gpuWhy: ['EFFECTS', 'SECTION'] }, 'GPU', card)).toMatch(/ambient effects.*, the section view/);
    // G18: on Automatic too (it said nothing, and the person did not know why a scene was slow).
    expect(gpuNote({ gpuWhy: ['EFFECTS'] }, 'AUTO', card)).toMatch(/ambient effects/);
    expect(gpuNote({ gpuWhy: ['EFFECTS'] }, 'CPU', card)).toBe('');
    expect(gpuNote({ gpuWhy: ['NO_GPU'] }, 'AUTO', card)).toBe('');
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
  it('has its image refused: values that are not numbers, or pixels whose samples it did not compute', () => {
    const problem = (sum: number[], lum2: number[], samples = 4) => gpuSumsProblem({ sum: new Float32Array(sum), lum2: new Float32Array(lum2) }, samples);
    expect(problem([0.2, 0.3, 0.1, 1, 0, 0, 0, 1], [0.2, 2 ** -149])).toBeNull();
    expect(problem(Array(8).fill(0), [0, 0])).toMatch(/empty image/);
    expect(problem(Array(8).fill(0), [0, 0], 0)).toBeNull();
    expect(problem([NaN, 0.3, 0.1, 1, Infinity, 0, 0, 1], [1, 1])).toMatch(/2 values that are not numbers/);
    // G18: a frame of an animation with nothing in it, over a transparent background, is zeros: the shader says that it computed them. (It was refused, and the card with it for the whole session.)
    expect(problem(Array(8).fill(0), [2 ** -149, 2 ** -149])).toBeNull();
    // G18: a dispatch the driver left out is a hole in the image.
    expect(problem([0.2, 0.3, 0.1, 1, 0, 0, 0, 0], [0.2, 0])).toMatch(/left 1 pixels without samples/);
  });

  it('G18: the shader leaves no pixel it computed at zero', () => {
    // The least number above zero, as bits: what `max(1u, …)` of the sum's bits leaves where every sample was black.
    expect(new Float32Array(new Uint32Array([1]).buffer)[0]).toBe(2 ** -149);
    for (const code of [WGSL, WGSL_PLAIN]) expect(code.match(/atomicStore\(&lum2\[i\], max\(1u, /g)).toHaveLength(2);
  });
});
