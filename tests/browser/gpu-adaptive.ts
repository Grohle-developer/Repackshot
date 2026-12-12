// G14: Finish by Noise by blocks, run the way the page runs it (render/schedule.ts `runAdaptive`, render/adaptive.ts
// `AdaptiveState`, the same loop `Pathtracer.renderNow` has) with whoever renders the passes behind it: the card
// (tools/gpu-check.mjs, tests/browser/gpu-page.ts) or the engine's own module (tests/wasm-engine.ts), one thread.
// The decisions are the engine's in both (the port is checked against `rt_adaptive_decide`); what is compared is what
// the two renderers' noise makes of them: the samples of every block, the rounds, the stop and the noise it ends at.

import { AdaptiveState, decide, floorFor, type BlockWork, type Decision } from '../../src/render/adaptive';
import { runAdaptive } from '../../src/render/schedule';
import { Accumulator, luminanceF32 } from '../../src/render/tiles';

/** The sums of an accumulation: RGBA and the squared luminance of every pixel. */
export interface AdaptiveSums {
  sum: Float32Array;
  lum2: Float32Array;
}

/** What renders for an adaptive run: the first round, whole (`pass`, `count` more samples of every pixel), and the rounds, by block. */
export interface AdaptiveRenderer {
  pass(count: number): Promise<AdaptiveSums>;
  blocks(work: readonly BlockWork[], iteration: number): Promise<AdaptiveSums>;
}

export interface AdaptiveOptions {
  width: number;
  height: number;
  /** The exposure the noise floor is for (the scene's, 0 here). */
  ev: number;
  /** The noise target, a fraction. */
  target: number;
  /** Samples of a pixel at the most. */
  cap: number;
  /** The most samples of a pass after the first round (the card's go in one). */
  maxPass?: number;
}

export interface AdaptiveResult {
  /** Samples every block ended with. */
  counts: number[];
  /** The mean of every pixel (its sum over its block's samples), RGBA. */
  image: Float32Array;
  /** The decision after every round. */
  rounds: Decision[];
  /** The most samples of a pixel. */
  samples: number;
  /** The largest block error of the finished image (what the last decision measured). */
  noise: number;
  /** The image's noise by the engine's own measure at the end, whatever the last decision said: the largest error of any block. */
  seconds: number;
  /** Why it stopped. */
  reason: string;
}

/** An image rendered by blocks to a noise target, by `renderer`. */
export async function adaptiveRun(o: AdaptiveOptions, renderer: AdaptiveRenderer): Promise<AdaptiveResult> {
  const state = new AdaptiveState(o.width, o.height, { ev: o.ev, target: o.target, cap: o.cap });
  const acc = new Accumulator(o.width, o.height, undefined, { blocks: true });
  const rounds: Decision[] = [];
  const t0 = performance.now();
  const result = await runAdaptive(
    { finishBy: 'NOISE', maxSamples: o.cap, maxSeconds: 0 },
    state,
    {
      now: () => performance.now(),
      ...(o.maxPass ? { maxPass: o.maxPass } : {}),
      pass: async (first, count) => {
        // The way Pathtracer.renderNow does it: the first round whole, then the blocks of each round.
        if (state.warmingUp) {
          const r = await renderer.pass(count);
          acc.take(r.sum, r.lum2, first + count);
        } else {
          const r = await renderer.blocks(state.work(count), state.iteration);
          acc.takeBlocks(r.sum, r.lum2, state.blockSamplesAfter(count));
        }
        return true;
      },
      decide: () => {
        const d = state.decide(acc.sum, 4, acc.lum2);
        rounds.push(d);
        return d;
      },
    },
  );
  const counts = Array.from(state.counts);
  const image = new Float32Array(o.width * o.height * 4);
  for (let p = 0; p < o.width * o.height; p++) {
    const n = acc.samplesAt(p);
    for (let c = 0; c < 4; c++) image[p * 4 + c] = n > 0 ? acc.sum[p * 4 + c] / n : 0;
  }
  // The noise the image has when it is over, measured as the engine measures it (without a target or a cap).
  const active = new Uint8Array(counts.length);
  const last = decide(o.width, o.height, counts, acc.sum, 4, acc.lum2, floorFor(o.ev), 0, 0, active);
  return { counts, image, rounds, samples: result.samples, noise: last.maxError, seconds: (performance.now() - t0) / 1000, reason: result.reason };
}

/** The reference side: the engine's module rendering the passes of a run, one thread (`rt` exports of tests/wasm-engine.ts). */
export interface BlockRt {
  memory: WebAssembly.Memory;
  rt_alloc(len: number): number;
  rt_free(ptr: number, len: number): void;
  rt_render_tile_rgba(handle: number, x: number, y: number, w: number, h: number, sample: number, out: number): number;
  rt_render_block_rgba(handle: number, x: number, y: number, w: number, h: number, sample: number, iteration: number, out: number): number;
}

/** The engine's module as an `AdaptiveRenderer` over scene `handle`. */
export function engineRenderer(rt: BlockRt, handle: number, width: number, height: number): AdaptiveRenderer & { free(): void } {
  const sum = new Float32Array(width * height * 4);
  const lum2 = new Float32Array(width * height);
  const out = rt.rt_alloc(32 * 32 * 16);
  let done = 0;
  // A sample of a rectangle, added where it is: f32 sums in sample order, as Accumulator.add does.
  const add = (x: number, y: number, w: number, h: number, render: () => number): void => {
    const status = render();
    if (status !== 0) throw new Error(`the engine returned ${status}`);
    const data = new Float32Array(rt.memory.buffer, out, w * h * 4);
    for (let j = 0; j < h; j++) {
      for (let i = 0; i < w; i++) {
        const p = (y + j) * width + x + i;
        const q = (j * w + i) * 4;
        for (let c = 0; c < 4; c++) sum[p * 4 + c] += data[q + c];
        const l = luminanceF32(data[q], data[q + 1], data[q + 2]);
        lum2[p] += Math.fround(l * l);
      }
    }
  };
  return {
    async pass(count) {
      for (let y = 0; y < height; y += 32) {
        for (let x = 0; x < width; x += 32) {
          const [w, h] = [Math.min(32, width - x), Math.min(32, height - y)];
          for (let s = 0; s < count; s++) add(x, y, w, h, () => rt.rt_render_tile_rgba(handle, x, y, w, h, done + s, out));
        }
      }
      done += count;
      return { sum, lum2 };
    },
    async blocks(work, iteration) {
      for (const b of work) for (let s = 0; s < b.count; s++) add(b.x, b.y, b.w, b.h, () => rt.rt_render_block_rgba(handle, b.x, b.y, b.w, b.h, b.first + s, iteration + s, out));
      return { sum, lum2 };
    },
    free: () => rt.rt_free(out, 32 * 32 * 16),
  };
}
