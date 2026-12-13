// Phase S6 through the real rt.wasm (npm run engine:build; skipped without it, unless REPACK_REQUIRE_RT_WASM is set): the page's `GAS1`
// block asks the engine for the gas the native tests pin (the same bits: IEEE arithmetic and the counter hash only), the frames it
// returns decode in the page's own reader, a baked smoke put in a scene reaches the renderer through the page's own writer, and the
// engine reports the feature bit.

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { densityOf, gasBytes, makeCache, packedFrame, unpackFrame, type GasParams } from '../src/core/smoke';
import { trustCache } from '../src/core/effects';
import { createStore } from '../src/core/store';
import { projectScene, writeRsb } from '../src/io/rsb';
import { bakeGas, GasSim, hasGasExports, type GasExports } from '../src/render/smoke-wasm';
import { apply, exampleState } from './helpers';
import { loadRt, renderWithPasses, RT_WASM } from './wasm-engine';

const run = RT_WASM ? describe : describe.skip;

async function engine(): Promise<GasExports & { rt_features(): number }> {
  const { instance } = await WebAssembly.instantiate(readFileSync(RT_WASM!), {});
  const rt = instance.exports as unknown as GasExports & { rt_features(): number };
  expect(hasGasExports(rt)).toBe(true);
  return rt;
}

/** The numbers of `a_small_smoke_has_a_pinned_hash_on_every_platform` (rt-sim gas/tests.rs). */
const PINNED: GasParams = { res: 16, sizeMm: 160, seed: 1, fps: 24, substeps: 1, jacobi: 40, sourceX: 0.5, sourceY: 0.5, sourceZMm: 10, sourceRadiusMm: 20, sourceDensity: 1, sourceTemperature: 1, sourceSpeed: 0.3, sourceNoise: 0.5, jitter: 0.05, lift: 4, weight: 0.2, swirl: 4, fade: 0.4, cooling: 0.8, drag: 0.05, breezeX: 0, breezeY: 0, threads: 1 };

run('the gas in rt.wasm', () => {
  it('has the feature bit of the baked smoke, and the page’s GAS1 block makes the gas the native tests pin', async () => {
    const rt = await engine();
    expect(rt.rt_features() & 8388608).toBe(8388608);
    const sim = new GasSim(rt, gasBytes(PINNED));
    sim.step(6);
    expect(sim.frames).toBe(6);
    // rt-sim `PINNED_HASH`: the same bits natively and in wasm.
    expect(sim.hash).toBe(1_164_005_954);
    sim.free();
  });

  it('gives the same bits with any thread count in the block (the module runs one) and refuses a block that is not one', async () => {
    const rt = await engine();
    const hash = (threads: number) => {
      const sim = new GasSim(rt, gasBytes({ ...PINNED, threads }));
      sim.step(3);
      const h = sim.hash;
      sim.free();
      return h;
    };
    expect(hash(1)).toBe(hash(8));
    expect(() => new GasSim(rt, new Uint8Array(104))).toThrow(/GAS1/);
    expect(() => new GasSim(rt, gasBytes({ ...PINNED, res: 4 }))).toThrow(/res/);
  });

  it('bakes frames the page reads: the box at rest first, then smoke that rises', async () => {
    const rt = await engine();
    const seen: number[] = [];
    const out = bakeGas(rt, gasBytes({ ...PINNED, res: 24 }), 30, (done) => void seen.push(done))!;
    expect(out).toHaveLength(30);
    expect(seen[0]).toBe(1);
    expect(seen.at(-1)).toBe(30);
    const first = unpackFrame(out[0])!;
    expect(first.dims).toEqual([24, 24, 24]);
    expect(first.voxels.every((v) => v === 0)).toBe(true);
    const height = (f: Uint8Array) => {
      const un = unpackFrame(f)!;
      let num = 0;
      let den = 0;
      un.voxels.forEach((v, i) => {
        const d = densityOf(v);
        num += d * Math.floor(i / (24 * 24));
        den += d;
      });
      return den > 0 ? num / den : 0;
    };
    expect(height(out[29])).toBeGreaterThan(height(out[10]));
    expect(height(out[10])).toBeGreaterThan(0);
    // The mass is in the frames: it is a smoke, not an empty box.
    expect(out[29].length).toBeGreaterThan(out[0].length);
    // A cancel gives nothing.
    expect(bakeGas(rt, gasBytes({ ...PINNED, res: 16 }), 10, (done) => done < 3)).toBeNull();
  });

  it('renders the baked smoke: the picture has it, the same bits twice, and none without the section', async () => {
    const rt = await engine();
    const frames = bakeGas(rt, gasBytes({ ...PINNED, res: 24, sizeMm: 240 }), 24)!;
    let s = apply(exampleState(), { type: 'effect/add', preset: 'RISING_SMOKE' });
    const cache = trustCache(makeCache('wasm', 24, s.animation.fps, frames, 1));
    s = apply(s, { type: 'effect/set', id: 'fx1', patch: { time: 0.9, smoke: { ...s.effects[0].smoke!, point: [0, 0, 60], amount: 3, sizeMm: 240 } } });
    s = apply(s, { type: 'effect/smoke-cache', id: 'fx1', cache });
    expect(packedFrame(s.effects[0].smoke!.cache!, 21)).toBeTruthy();
    const view = (smoke: boolean) => ({ width: 48, height: 36, maxSamples: 4, maxSeconds: 0, ...(smoke ? { smoke: true } : {}) });
    const render = (smoke: boolean) => renderWithPasses(rt as never as Awaited<ReturnType<typeof loadRt>>, writeRsb(projectScene(s, view(smoke)).scene), 48, 36, 4, 0).image.sum;
    const withSmoke = render(true);
    const again = render(true);
    const without = render(false);
    expect(Array.from(again)).toEqual(Array.from(withSmoke));
    expect(Array.from(without)).not.toEqual(Array.from(withSmoke));
    // The store is untouched by all of it.
    expect(createStore(s).get().effects[0].smoke!.cache).toBe(cache);
  });
});
