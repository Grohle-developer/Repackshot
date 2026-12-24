// G14: the shader of a Render's passes is compiled ahead of it, once, and the person is told while it compiles. A fake device counts the
// pipelines the card is asked for: a set that is compiling or compiled is not compiled again, and a render that needs it waits for the same
// one; the warm-up is asked by the render window's settings (the passes, the engine chosen, the window open).

import { afterEach, describe, expect, it, vi } from 'vitest';
import { passMask } from '../src/core/passes';
import { warmMaskOf, WarmUp } from '../src/render/gpu/warm';
import { GpuTracer } from '../src/render/gpu/tracer';

/** A device whose pipelines take as long as the test lets them: `release` finishes the ones asked for so far. */
function fakeGpu() {
  /** The features each pipeline's shader was written with (G17: they are constants of its source). */
  const asked: string[][] = [];
  const waiting: (() => void)[] = [];
  let hold = false;
  const device = {
    lost: new Promise(() => undefined),
    limits: {},
    createBindGroupLayout: () => ({}),
    createShaderModule: ({ code }: { code: string }) => ({ on: [...code.matchAll(/const (\w+): bool = true;/g)].map((m) => m[1]!) }),
    createPipelineLayout: () => ({}),
    createComputePipelineAsync: (d: { compute: { module: { on: string[] } } }) => {
      asked.push(d.compute.module.on);
      return hold ? new Promise((done) => waiting.push(() => done({ id: asked.length }))) : Promise.resolve({ id: asked.length });
    },
    destroy: () => undefined,
  };
  const adapter = { info: { description: 'Fake card', isFallbackAdapter: false }, limits: { maxStorageBufferBindingSize: 1 << 20, maxBufferSize: 1 << 20 }, requestDevice: async () => device };
  vi.stubGlobal('navigator', { gpu: { requestAdapter: async () => adapter } });
  return { asked, hold: (on: boolean) => (hold = on), release: () => waiting.splice(0).forEach((f) => f()) };
}

afterEach(() => vi.unstubAllGlobals());

describe('compiling the shader of the passes ahead of the render (G14)', () => {
  it('compiles a set once, however many ask, and says so while it does', async () => {
    const gpu = fakeGpu();
    const card = (await GpuTracer.open())!;
    // G17: opening the card compiles nothing: a scene's shader is asked for with the scene.
    expect(gpu.asked).toHaveLength(0);
    const told: boolean[] = [];
    card.onPreparing = (on) => told.push(on);
    gpu.hold(true);
    const mask = passMask(['alpha', 'depth', 'shadow']);
    const a = card.prepare(mask);
    const b = card.prepare(mask);
    expect(card.preparing).toBe(true);
    expect(gpu.asked).toEqual([['PASSES', 'SPLIT']]);
    gpu.release();
    await Promise.all([a, b]);
    expect(card.preparing).toBe(false);
    expect(told).toEqual([true, false]);
    // Compiled: asking again does not compile and does not say anything.
    await card.prepare(mask);
    expect(gpu.asked).toHaveLength(1);
    expect(told).toEqual([true, false]);
    // Another set is another shader.
    gpu.hold(false);
    await card.prepare(passMask(['normal']));
    expect(gpu.asked).toHaveLength(2);
    await card.prepare(0);
    expect(gpu.asked).toEqual([['PASSES', 'SPLIT'], ['PASSES'], []]);
  });
});

describe('when the render window asks the card to prepare (G14)', () => {
  const ask = (over: Partial<Parameters<typeof warmMaskOf>[0]> = {}) => ({ device: 'AUTO' as const, open: true, passes: ['alpha' as const], ...over });

  it('asks for the passes of an open window, not for the CPU, a closed window or none', () => {
    expect(warmMaskOf(ask())).toBe(passMask(['alpha']));
    expect(warmMaskOf(ask({ device: 'CPU' }))).toBeNull();
    expect(warmMaskOf(ask({ open: false }))).toBeNull();
    expect(warmMaskOf(ask({ passes: [] }))).toBeNull();
  });

  it('asks once for each change: turning a pass on, opening the window with some on, not the same again', () => {
    const asked: number[] = [];
    const warm = new WarmUp(async (m) => void asked.push(m));
    // The window opens with passes already on.
    expect(warm.update(ask({ passes: ['alpha', 'depth'] }))).toBe(true);
    // A setting that is not a pass changes: nothing to ask.
    expect(warm.update(ask({ passes: ['alpha', 'depth'] }))).toBe(false);
    // A pass is turned on.
    expect(warm.update(ask({ passes: ['alpha', 'depth', 'shadow'] }))).toBe(true);
    // The window closes, and opens again with the same passes: asked again (the card keeps what it compiled).
    expect(warm.update(ask({ open: false }))).toBe(false);
    expect(warm.update(ask({ passes: ['alpha', 'depth', 'shadow'] }))).toBe(true);
    expect(asked).toEqual([passMask(['alpha', 'depth']), passMask(['alpha', 'depth', 'shadow']), passMask(['alpha', 'depth', 'shadow'])]);
  });
});
