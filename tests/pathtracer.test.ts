// The path tracer in the browser (phase E4), the parts that need no browser: tiles and their
// workers, the pass schedule, the generation counter, the accumulation, the resolution of gesture
// frames, and the pool itself driven by fake workers.

import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PathTracerEngine, Pool, SIMD_PROBE, simdSupported, touchesImage, viewportWorkers, type SceneSource, type TracerView } from '../src/render/pathtracer';
import { touchesImage as nativeTouchesImage } from '../src/render/native';
import { engineParticleCap, setEngineParticleCap } from '../src/core/effects';
import { reduce } from '../src/core/store';
import type { EngineStatus } from '../src/render/engine';
import { WATCHDOG } from '../src/render/watchdog';
import { installDom } from './launcher-mock';
import { exampleState } from './helpers';
import { DENOISE_GUIDE_MASK } from '../src/render/denoise';
/** The guides of a denoise in a new project: E15's guides through glass are on in it. */
const GUIDES = DENOISE_GUIDE_MASK | GUIDE_GLASS_BIT;
import { DEFAULT_ADVANCED } from '../src/core/render';
import type { WorkerReply, WorkerRequest } from '../src/render/pool-protocol';
import { Accumulator, alphaByte, assignTiles, chooseScale, exactBytes, Generations, gpuPassCap, LIVE_ALBEDO_SAMPLES, LIVE_PASS_MS, livePassCap, MAX_PASS_SAMPLES, nextPass, poolSize, scaledSize, TILE, tileGrid, type TileResult } from '../src/render/tiles';
import { exactPixel, exposureGain } from '../src/render/tonemap';
import { ALBEDO_BIT, EXACT_BITS, GUIDE_GLASS_BIT, PassAccumulator, wordsPerPixel } from '../src/render/pass-planes';
import { passMask } from '../src/core/passes';
import { GpuLane, type DeviceChoice } from '../src/render/gpu/choice';
import type { GpuScene } from '../src/render/gpu/scene';
import type { GpuTracer } from '../src/render/gpu/tracer';
import { ImageTooLarge } from '../src/render/gpu/errors';
import { GPU_CASES } from './browser/gpu-scene';
import { AdaptiveState, rescaledSums, rescaledSumsTiles, type BlockWork } from '../src/render/adaptive';
import { planPasses } from '../src/render/gpu/passes';
import type { DenoiseAsk } from '../src/render/gpu/denoiser';
import type { RenderProgress } from '../src/core/render';
import type { LiveFrame } from '../src/core/live-frame';

const f = Math.fround;

describe('tiles and workers', () => {
  it('cuts the image row by row like rt_core::render::tile_grid', () => {
    const tiles = tileGrid(70, 40);
    expect(tiles.map((t) => [t.x, t.y, t.w, t.h])).toEqual([
      [0, 0, 32, 32], [32, 0, 32, 32], [64, 0, 6, 32],
      [0, 32, 32, 8], [32, 32, 32, 8], [64, 32, 6, 8],
    ]);
    expect(tiles.map((t) => t.index)).toEqual([0, 1, 2, 3, 4, 5]);
    expect(tileGrid(1, 1)).toEqual([{ index: 0, x: 0, y: 0, w: 1, h: 1 }]);
    expect(tileGrid(TILE * 3, TILE)).toHaveLength(3);
  });

  it('interleaves tiles by worker index, every tile once, always the same worker', () => {
    const tiles = tileGrid(200, 130);
    const parts = assignTiles(tiles, 3);
    expect(parts).toHaveLength(3);
    parts.forEach((list, w) => list.forEach((t) => expect(t.index % 3).toBe(w)));
    expect(parts.flat().map((t) => t.index).sort((a, b) => a - b)).toEqual(tiles.map((t) => t.index));
    // Balanced: no worker has more than one tile more than another.
    const sizes = parts.map((p) => p.length);
    expect(Math.max(...sizes) - Math.min(...sizes)).toBeLessThanOrEqual(1);
    expect(assignTiles(tiles, 0)).toHaveLength(1);
  });

  it('sizes the pool from the cores: n - 1, between 1 and 8', () => {
    expect(poolSize(4)).toBe(3);
    expect(poolSize(1)).toBe(1);
    expect(poolSize(2)).toBe(1);
    expect(poolSize(32)).toBe(8);
    expect(poolSize(undefined)).toBe(1);
  });

  it('passes of 1, 2, 4, 8 and then 16 samples, the last cut at the budget', () => {
    const passes = (max: number, n = 8) => {
      const out: number[] = [];
      let done = 0;
      let prev = 0;
      for (let i = 0; i < n; i++) {
        const p = nextPass(done, prev, max);
        if (!p) break;
        expect(p.first).toBe(done);
        out.push(p.count);
        done += p.count;
        prev = p.count;
      }
      return out;
    };
    expect(passes(100)).toEqual([1, 2, 4, 8, 16, 16, 16, 16]);
    expect(passes(4)).toEqual([1, 2, 1]);
    expect(passes(1)).toEqual([1]);
    expect(passes(0, 6)).toEqual([1, 2, 4, 8, 16, 16]);
  });
});

describe('resolution of gesture frames', () => {
  it('starts at ¼ and picks ½ when it would fit in 50 ms', () => {
    expect(chooseScale(null, 4)).toBe(4);
    // ¼ took 10 ms: ½ has four times the pixels, 40 ms.
    expect(chooseScale(10, 4)).toBe(2);
    expect(chooseScale(13, 4)).toBe(4);
    expect(chooseScale(45, 2)).toBe(2);
    expect(chooseScale(60, 2)).toBe(4);
    expect(chooseScale(Number.NaN, 2)).toBe(4);
  });

  it('scales the image size up to whole pixels', () => {
    expect(scaledSize(1001, 875, 4)).toEqual({ width: 251, height: 219 });
    expect(scaledSize(1000, 874, 2)).toEqual({ width: 500, height: 437 });
    expect(scaledSize(3, 3, 4)).toEqual({ width: 1, height: 1 });
  });
});

/** A tile's samples: deterministic radiance per (pixel, sample), alpha 1. */
function sampleData(t: { x: number; y: number; w: number; h: number }, first: number, count: number, width: number, alpha = 1): Float32Array {
  const out = new Float32Array(count * t.w * t.h * 4);
  for (let s = 0; s < count; s++) {
    for (let y = 0; y < t.h; y++) {
      for (let x = 0; x < t.w; x++) {
        const p = (t.y + y) * width + t.x + x;
        const o = (s * t.w * t.h + y * t.w + x) * 4;
        const v = f(((p * 7 + (first + s) * 13) % 97) / 37 + 0.001);
        out.set([v * alpha, f(v * 0.5) * alpha, f(v * 0.25) * alpha, alpha], o);
      }
    }
  }
  return out;
}

describe('accumulation', () => {
  it('adds each tile in sample order in f32 and resolves like Film::resolve', () => {
    const width = 40;
    const height = 33;
    const acc = new Accumulator(width, height);
    // Passes of 1 and 2 samples, then one of 3: as the pool sends them.
    for (const [first, count] of [
      [0, 1],
      [1, 2],
      [3, 3],
    ]) {
      for (const t of acc.tiles) expect(acc.add(t.index, first, count, sampleData(t, first, count, width))).toBe(true);
    }
    expect(acc.minSamples).toBe(6);
    expect(acc.complete).toBe(true);
    // The native film: one f32 add per sample, in sample order.
    const p = 32 * width + 37;
    let sum = 0;
    for (let s = 0; s < 6; s++) sum = f(sum + f(((p * 7 + s * 13) % 97) / 37 + 0.001));
    expect(acc.sum[p * 4]).toBe(sum);
    const px = [0, 0, 0, 0];
    acc.meanAt(p, 6, px);
    expect(px[0]).toBe(f(sum * f(1 / 6)));
    expect(px[3]).toBe(f(6 * f(1 / 6)));
  });

  it('refuses samples out of order (a tile always continues where it stopped)', () => {
    const acc = new Accumulator(64, 32);
    const t = acc.tiles[1];
    expect(acc.add(1, 1, 1, sampleData(t, 1, 1, 64))).toBe(false);
    expect(acc.add(1, 0, 2, sampleData(t, 0, 2, 64))).toBe(true);
    expect(acc.add(1, 0, 1, sampleData(t, 0, 1, 64))).toBe(false);
    expect(acc.add(1, 2, 1, new Float32Array(3))).toBe(false);
    expect(acc.add(9, 0, 1, sampleData(t, 0, 1, 64))).toBe(false);
    expect([...acc.samples]).toEqual([0, 2]);
    expect(acc.complete).toBe(false);
    expect(acc.minSamples).toBe(0);
  });

  it('the exact conversion equals Film::to_srgb8_tonemapped (rt --tone-table)', () => {
    const table = JSON.parse(readFileSync('tests/fixtures/tonemap.json', 'utf8')) as { inputs: number[][]; srgb8: { tonemap: number; ev: number; bytes: number[] }[] };
    const acc = new Accumulator(20, 1);
    const one = new Float32Array(20 * 4);
    table.inputs.forEach((c, i) => one.set([c[0], c[1], c[2], 1], i * 4));
    expect(acc.add(0, 0, 1, one)).toBe(true);
    for (const row of table.srgb8) {
      const bytes = exactBytes(acc.sum, 1, row.ev, row.tonemap);
      const rgb = [...bytes].filter((_, i) => i % 4 !== 3);
      expect(rgb, `tonemap ${row.tonemap} at ${row.ev} EV`).toEqual(row.bytes);
      expect([...bytes].filter((_, i) => i % 4 === 3).every((a) => a === 255)).toBe(true);
    }
  });

  it('a transparent background keeps its alpha and the colour is not premultiplied', () => {
    const acc = new Accumulator(2, 1);
    // Pixel 0: half covered by a white-ish 0.5 radiance; pixel 1: nothing.
    acc.add(0, 0, 1, new Float32Array([0.25, 0.25, 0.25, 0.5, 0, 0, 0, 0]));
    const out = exactBytes(acc.sum, 1, 0, 4);
    const straight = new Uint8Array(3);
    exactPixel(0.5, 0.5, 0.5, exposureGain(0), 4, straight, 0);
    expect([...out.subarray(0, 3)]).toEqual([...straight]);
    expect(out[3]).toBe(128);
    expect([...out.subarray(4)]).toEqual([0, 0, 0, 0]);
    expect([alphaByte(1), alphaByte(0.9999999), alphaByte(0), alphaByte(-1)]).toEqual([255, 255, 0, 0]);
  });
});

describe('generations', () => {
  it('a restart takes the next number and only it is accepted', () => {
    const g = new Generations();
    const a = g.next();
    expect(g.accepts(a)).toBe(true);
    const b = g.next();
    expect(b).toBe(a + 1);
    expect(g.accepts(a)).toBe(false);
    expect(g.accepts(b)).toBe(true);
    expect(g.current).toBe(b);
  });
});

// ------------------------------------------------------------------ the pool with fake workers

/** A tile's albedo samples: deterministic per (pixel, sample). */
function albedoData(t: { x: number; y: number; w: number; h: number }, first: number, count: number, width: number): Float32Array {
  const out = new Float32Array(count * t.w * t.h * 3);
  for (let s = 0; s < count; s++)
    for (let y = 0; y < t.h; y++)
      for (let x = 0; x < t.w; x++) {
        const p = (t.y + y) * width + t.x + x;
        out.set([f(((p * 3 + (first + s) * 5) % 11) / 10), 0.5, f((first + s) / 8)], (s * t.w * t.h + y * t.w + x) * 3);
      }
  return out;
}

/** A tile's exact planes (`mask` & EXACT_BITS, key order): every word the pixel index plus the plane's number. */
function exactData(t: { x: number; y: number; w: number; h: number }, mask: number, width: number): Uint32Array {
  const n = t.w * t.h;
  const out = new Uint32Array(n * wordsPerPixel(mask & EXACT_BITS));
  for (let i = 0; i < out.length; i++) {
    const local = i % n;
    out[i] = (t.y + Math.floor(local / t.w)) * width + t.x + (local % t.w) + Math.floor(i / n) * 100000;
  }
  return out;
}

/** A worker that renders `sampleData` tiles, and can hold its replies until told to send them. */
class FakeWorker {
  onmessage: ((e: { data: WorkerReply }) => void) | null = null;
  onerror: ((e: { message: string }) => void) | null = null;
  readonly got: WorkerRequest[] = [];
  held: WorkerReply[] | null = null;
  /** With `held`: only replies of these types wait (the others go at once). */
  holdOnly: Set<WorkerReply['type']> | null = null;
  terminated = false;
  /** Milliseconds a message takes (0: a microtask), so a viewport can render for a while. */
  delay = 0;
  /** U11: with this, a job's message takes this many milliseconds per sample instead (a pass costs what it renders). */
  sampleDelay = 0;
  /** With `sampleDelay`: the clock the jobs advance, instead of the machine's. */
  clock: { now: number } | null = null;
  /** E10: the samples it renders (default `sampleData`), the same for a pixel in a tile or in a block. */
  data: typeof sampleData = sampleData;
  /** The denoise requests it answered (E5b-1). */
  readonly denoised: Extract<WorkerRequest, { type: 'denoise' }>[] = [];
  constructor(private readonly width: number) {}
  postMessage(msg: WorkerRequest): void {
    this.got.push(msg);
    const ms = msg.type === 'job' && this.sampleDelay > 0 ? this.sampleDelay * msg.count : this.delay;
    // A virtual clock (see `virtualClock`): a job that costs `ms` ends `ms` after the moment it was posted, however late
    // the real timer fires, so what the engine measures of a pass does not depend on the load of the machine.
    const clock = this.clock;
    const endsAt = clock && msg.type === 'job' && this.sampleDelay > 0 ? clock.now + ms : null;
    const run = () => {
      if (clock && endsAt !== null) clock.now = Math.max(clock.now, endsAt);
      this.handle(msg);
    };
    if (ms > 0) setTimeout(run, ms);
    else queueMicrotask(run);
  }
  private reply(m: WorkerReply): void {
    if (this.held && (!this.holdOnly || this.holdOnly.has(m.type))) this.held.push(m);
    else this.onmessage?.({ data: m });
  }
  release(): void {
    const held = this.held ?? [];
    this.held = null;
    for (const m of held) this.onmessage?.({ data: m });
  }
  /** Sends the held replies of these types only; the others stay held. */
  releaseOnly(types: ReadonlySet<WorkerReply['type']>): void {
    const held = this.held ?? [];
    this.held = held.filter((m) => !types.has(m.type));
    for (const m of held) if (types.has(m.type)) this.onmessage?.({ data: m });
  }
  private handle(msg: WorkerRequest): void {
    switch (msg.type) {
      case 'init':
        this.reply({ type: 'ready', version: 0x000300 });
        break;
      case 'scene':
        this.reply({ type: 'scene', id: msg.id, error: new Uint8Array(msg.bytes)[0] === 0 ? 'bad scene' : null });
        break;
      case 'job':
        for (let k = 0; k < msg.tiles.length; k += 5) {
          const [x, y, w, h, index] = msg.tiles.subarray(k, k + 5);
          const t = { x, y, w, h };
          const passes = msg.passes ?? 0;
          this.reply({
            type: 'tile',
            generation: msg.generation,
            index,
            first: msg.first,
            count: msg.count,
            data: this.data(t, msg.first, msg.count, this.width),
            ...(passes & ALBEDO_BIT ? { albedo: albedoData(t, msg.first, msg.count, this.width) } : {}),
            ...(passes & EXACT_BITS && msg.first === 0 ? { exact: exactData(t, passes, this.width) } : {}),
          });
        }
        this.reply({ type: 'done', generation: msg.generation });
        break;
      case 'blocks':
        // E10: a round's blocks, each its samples from where it stopped.
        for (let k = 0; k < msg.items.length; k += 7) {
          const [x, y, w, h, block, first, count] = msg.items.subarray(k, k + 7);
          this.reply({ type: 'tile', generation: msg.generation, index: block, first, count, data: this.data({ x, y, w, h }, first, count, this.width), block: { x, y, w, h } });
        }
        this.reply({ type: 'done', generation: msg.generation });
        break;
      case 'tonemap':
        this.reply({ type: 'pixels', id: msg.id, bytes: exactBytes(new Float32Array(msg.sum), msg.samples, msg.ev, msg.tonemap) });
        break;
      case 'denoise': {
        // A stand-in for rt_denoise: the band's rows of the sums it was given, radiance halved (coverage as it was),
        // and (U11b) blended with the noisy rows as the engine does: noisy × (1 − s) + halved × s.
        const sums = new Float32Array(msg.input, 0, msg.width * (msg.hi - msg.lo) * 4);
        const rows = sums.slice((msg.y0 - msg.lo) * msg.width * 4, (msg.y1 - msg.lo) * msg.width * 4);
        const s = msg.strength ?? 1;
        for (let i = 0; i < rows.length; i++) if (i % 4 !== 3) rows[i] = s === 1 ? rows[i] * 0.5 : Math.fround(Math.fround(rows[i] * (1 - s)) + Math.fround(rows[i] * 0.5 * s));
        this.denoised.push(msg);
        this.reply({ type: 'denoised', id: msg.id, data: rows });
        break;
      }
      case 'cancel':
        break;
    }
  }
  terminate(): void {
    this.terminated = true;
  }
}

async function fakePool(n: number, width: number): Promise<{ pool: Pool; workers: FakeWorker[] }> {
  const workers: FakeWorker[] = [];
  const pool = await Pool.create({} as WebAssembly.Module, n, () => {
    const w = new FakeWorker(width);
    workers.push(w);
    return w as unknown as Worker;
  });
  return { pool, workers };
}

describe('the pool', () => {
  it('starts every worker on the engine and sends each its own copy of the scene', async () => {
    const { pool, workers } = await fakePool(3, 64);
    expect(pool.size).toBe(3);
    expect(workers.every((w) => w.got[0].type === 'init')).toBe(true);
    const bytes = new Uint8Array([82, 83, 66, 49]);
    await pool.scene(bytes, true);
    const sent = workers.map((w) => w.got.find((m) => m.type === 'scene') as Extract<WorkerRequest, { type: 'scene' }>);
    expect(sent.every((m) => m.full && new Uint8Array(m.bytes).join() === bytes.join())).toBe(true);
    expect(new Set(sent.map((m) => m.bytes)).size).toBe(3);
    await expect(pool.scene(new Uint8Array([0]), false)).rejects.toThrow('bad scene');
  });

  it('renders a pass, every tile on worker index mod n, and the image matches one built by hand', async () => {
    const width = 70;
    const height = 45;
    const { pool, workers } = await fakePool(3, width);
    const acc = new Accumulator(width, height);
    let p: ReturnType<typeof nextPass> = null;
    let done = 0;
    let prev = 0;
    while ((p = nextPass(done, prev, 7))) {
      const ok = await pool.run(5, acc.tiles, p.first, p.count, (r) => acc.add(r.index, r.first, r.count, r.data));
      expect(ok).toBe(true);
      done += p.count;
      prev = p.count;
    }
    expect(acc.minSamples).toBe(7);
    workers.forEach((w, i) => {
      for (const m of w.got) if (m.type === 'job') for (let k = 4; k < m.tiles.length; k += 5) expect(m.tiles[k] % 3).toBe(i);
    });
    const ref = new Accumulator(width, height);
    for (const t of ref.tiles) ref.add(t.index, 0, 7, sampleData(t, 0, 7, width));
    expect([...acc.sum]).toEqual([...ref.sum]);
    // The exact conversion in slices by the workers equals the conversion of the whole image.
    const sliced = await pool.tonemap(acc.sum, width, height, 7, 0.5, 2);
    expect([...sliced]).toEqual([...exactBytes(acc.sum, 7, 0.5, 2)]);
  });

  it('drops the tiles of a cancelled generation that arrive late, even while a newer one runs', async () => {
    const width = 64;
    const { pool, workers } = await fakePool(2, width);
    const acc = new Accumulator(width, 64);
    const gens = new Generations();
    const stale = gens.next();
    workers.forEach((w) => (w.held = []));
    const seenStale: TileResult[] = [];
    const first = pool.run(stale, acc.tiles, 0, 1, (r) => seenStale.push(r));
    await new Promise((r) => setTimeout(r, 0));
    // A restart: the new generation cancels the old one before its tiles came back...
    const fresh = gens.next();
    pool.cancel(fresh - 1);
    expect(await first).toBe(false);
    expect(workers.every((w) => w.got.some((m) => m.type === 'cancel' && m.generation === stale))).toBe(true);
    // ...and starts at once, so the old tiles arrive while it is running.
    const seenFresh: number[] = [];
    const second = pool.run(fresh, acc.tiles, 0, 1, (r) => {
      seenFresh.push(r.generation);
      acc.add(r.index, r.first, r.count, r.data);
    });
    await new Promise((r) => setTimeout(r, 0));
    workers.forEach((w) => w.release());
    expect(await second).toBe(true);
    expect(seenStale).toHaveLength(0);
    expect(seenFresh.every((g) => g === fresh)).toBe(true);
    expect(seenFresh).toHaveLength(acc.tiles.length);
    expect(acc.minSamples).toBe(1);
  });

  it('a worker that fails to start fails the pool, and every worker is stopped', async () => {
    const workers: FakeWorker[] = [];
    await expect(
      Pool.create({} as WebAssembly.Module, 2, () => {
        const w = new FakeWorker(8);
        if (workers.length === 1) w.postMessage = () => queueMicrotask(() => w.onmessage?.({ data: { type: 'failed', reason: 'outdated' } }));
        workers.push(w);
        return w as unknown as Worker;
      }),
    ).rejects.toThrow('outdated');
    expect(workers.every((w) => w.terminated)).toBe(true);
  });
});

describe('Render with the path tracer', () => {
  /** A scene source that records the views it was asked for. */
  function source(views: TracerView[]): SceneSource {
    return {
      build: (_s, view) => {
        views.push(view);
        // The bytes say what the scene is: another budget, another update (the meshes stay the same).
        return { meshKey: 'k', bytes: (meshes) => new Uint8Array([meshes ? 2 : 1, view.maxSamples & 255, view.width & 255, 0]) };
      },
      tone: () => ({ exposureEv: 0.5, tonemap: 2 }),
    };
  }

  it('renders the output size to its sample budget, reporting progress, converting exactly', async () => {
    const { pool, workers } = await fakePool(3, 96);
    const views: TracerView[] = [];
    const engine = new PathTracerEngine(pool, source(views), true);
    engine.sync(exampleState(), null);
    const progress: number[] = [];
    const samples: number[] = [];
    const px = await engine.renderPixels({ width: 96, height: 40, maxSamples: 7, maxSeconds: 0, transparent: true, onProgress: (p) => (progress.push(p.progress), samples.push(p.samples)) });
    expect([px.width, px.height, px.samples]).toEqual([96, 40, 7]);
    expect(views[0]).toMatchObject({ width: 96, height: 40, maxSamples: 7, transparent: true });
    // The first scene is a full load; passes of 1, 2 and 4 samples.
    expect(workers[0].got.find((m) => m.type === 'scene')).toMatchObject({ full: true });
    expect(workers[0].got.filter((m) => m.type === 'job').map((m) => (m as { count: number }).count)).toEqual([1, 2, 4]);
    expect(progress[progress.length - 1]).toBe(1);
    expect(progress.every((p, i) => i === 0 || p >= progress[i - 1])).toBe(true);
    expect(samples[samples.length - 1]).toBe(7);
    // The bytes are the exact conversion of what the workers rendered.
    const ref = new Accumulator(96, 40);
    for (const t of ref.tiles) ref.add(t.index, 0, 7, sampleData(t, 0, 7, 96));
    expect([...px.data]).toEqual([...exactBytes(ref.sum, 7, 0.5, 2)]);
    // A second render of the same geometry is an update, without the meshes.
    await engine.renderPixels({ width: 96, height: 40, maxSamples: 1, maxSeconds: 0, transparent: false });
    expect(workers[0].got.filter((m) => m.type === 'scene').map((m) => (m as { full: boolean }).full)).toEqual([true, false]);
  });

  it('with passes: the jobs ask for them, and the tiles’ passes come back put together like the image (X2)', async () => {
    const { pool, workers } = await fakePool(3, 70);
    const views: TracerView[] = [];
    const engine = new PathTracerEngine(pool, source(views), true);
    engine.sync(exampleState(), null);
    const keys = ['albedo', 'normal', 'partId', 'coc'] as const;
    const mask = passMask([...keys]);
    const px = await engine.renderPixels({ width: 70, height: 40, maxSamples: 7, maxSeconds: 0, transparent: false, passes: keys });
    // The view (and so RNDR.passes) and every job carry the passes.
    expect(views[0].passes).toEqual(keys);
    expect(workers.flatMap((w) => w.got.filter((m) => m.type === 'job').map((m) => (m as { passes?: number }).passes))).toEqual(Array(9).fill(mask));
    const ref = new PassAccumulator(70, 40, mask, tileGrid(70, 40));
    for (const t of ref.tiles) {
      ref.setExact(t.index, exactData(t, mask, 70));
      for (const [first, count] of [[0, 1], [1, 2], [3, 4]]) ref.addAlbedo(t.index, first, count, albedoData(t, first, count, 70));
    }
    const want = ref.resolve();
    expect(Object.keys(px.passes!).sort()).toEqual(['albedo', 'coc', 'height', 'normal', 'partId', 'width']);
    for (const k of keys) expect(Array.from(px.passes![k]!), k).toEqual(Array.from(want[k]!));
    // The image is the one without passes.
    const plain = await engine.renderPixels({ width: 70, height: 40, maxSamples: 7, maxSeconds: 0, transparent: false });
    expect(plain.passes).toBeUndefined();
    expect(Array.from(plain.data)).toEqual(Array.from(px.data));
    expect(views[1].passes).toBeUndefined();
  });

  it('leaving Full mode during a Render does not stop it; the stop button does', async () => {
    const { pool, workers } = await fakePool(2, 64);
    const engine = new PathTracerEngine(pool, source([]), false);
    engine.sync(exampleState(), null);
    engine.setActive(true);
    // The scene is loaded and the first pass is out, its tiles not back yet.
    workers.forEach((w) => ((w.held = []), (w.holdOnly = new Set(['tile', 'done']))));
    const running = engine.renderPixels({ width: 64, height: 32, maxSamples: 3, maxSeconds: 0, transparent: false });
    await new Promise((r) => setTimeout(r, 0));
    expect(engine.status().rendering).toBe(true);
    // Full mode is on: the render leaves the viewport its share (worker 1 of 2) and takes the rest.
    expect(workers[0].got.some((m) => m.type === 'job')).toBe(true);
    expect(workers[1].got.some((m) => m.type === 'job')).toBe(false);
    engine.setActive(false);
    workers.forEach((w) => ((w.holdOnly = null), w.release()));
    const px = await running;
    expect(px.samples).toBe(3);
    expect(engine.status().rendering).toBe(false);
    const ref = new Accumulator(64, 32);
    for (const t of ref.tiles) ref.add(t.index, 0, 3, sampleData(t, 0, 3, 64));
    expect([...px.data]).toEqual([...exactBytes(ref.sum, 3, 0.5, 2)]);

    // Two renders at once (Render while the queue runs): the second waits, both are whole.
    const [a, b] = await Promise.all([
      engine.renderPixels({ width: 64, height: 32, maxSamples: 2, maxSeconds: 0, transparent: false }),
      engine.renderPixels({ width: 64, height: 32, maxSamples: 3, maxSeconds: 0, transparent: false }),
    ]);
    expect([a.samples, b.samples]).toEqual([2, 3]);
    expect([...b.data]).toEqual([...px.data]);

    const stop = new AbortController();
    workers.forEach((w) => (w.held = []));
    const aborted = engine.renderPixels({ width: 64, height: 32, maxSamples: 3, maxSeconds: 0, transparent: false, signal: stop.signal });
    await new Promise((r) => setTimeout(r, 0));
    stop.abort();
    // The scene the workers were loading is acknowledged, then the render stops.
    workers.forEach((w) => w.release());
    await expect(aborted).rejects.toMatchObject({ name: 'AbortError' });
    expect(engine.status().rendering).toBe(false);
  });

  it('stopped with partialOnAbort: the accumulation so far comes back as a partial image', async () => {
    const { pool } = await fakePool(3, 64);
    const engine = new PathTracerEngine(pool, source([]), true);
    engine.sync(exampleState(), null);
    const stop = new AbortController();
    const px = await engine.renderPixels({
      width: 64,
      height: 32,
      maxSamples: 7,
      maxSeconds: 0,
      transparent: false,
      signal: stop.signal,
      partialOnAbort: true,
      onProgress: (p) => {
        // After the first pass (1 sample): stop. The second pass never runs.
        if (p.samples >= 1) stop.abort();
      },
    });
    expect(px).toMatchObject({ partial: true, samples: 1 });
    const ref = new Accumulator(64, 32);
    for (const t of ref.tiles) ref.add(t.index, 0, 1, sampleData(t, 0, 1, 64));
    // The exposure is metered from the partial image itself (as a full render's is from its own), so the
    // reference uses the exposure the engine applied; the curve is the project's.
    expect(px.tonemap).toBe(2);
    expect([...px.data]).toEqual([...exactBytes(ref.sum, 1, px.exposureEv, px.tonemap)]);
    expect(engine.status().rendering).toBe(false);
    // The engine is not wedged: a render after it runs whole.
    const whole = await engine.renderPixels({ width: 64, height: 32, maxSamples: 1, maxSeconds: 0, transparent: false });
    expect(whole.samples).toBe(1);
    expect(whole.partial).toBeUndefined();
  });

  it('stopped mid-pass: the tile that got the interrupted pass is rescaled back, never brighter', async () => {
    const { pool, workers } = await fakePool(3, 64);
    const engine = new PathTracerEngine(pool, source([]), true);
    engine.sync(exampleState(), null);
    // Hold the tile replies (and the jobs' done) so the stop lands mid-pass, with tile 0 already in.
    workers.forEach((w) => ((w.held = []), (w.holdOnly = new Set(['tile', 'done']))));
    const stop = new AbortController();
    const rendering = engine.renderPixels({
      width: 64,
      height: 32,
      maxSamples: 7,
      maxSeconds: 0,
      transparent: false,
      signal: stop.signal,
      partialOnAbort: true,
    });
    const tick = () => new Promise((r) => setTimeout(r, 0));
    // Pass 1 (1 sample) out and back, all tiles.
    await tick();
    for (const w of workers) {
      const held = w.held ?? [];
      w.held = [];
      for (const m of held) w.onmessage?.({ data: m });
    }
    // Pass 2 (2 samples) out; only tile 0 — worker 0's, index 0 — comes back before the stop.
    await tick();
    const tile0 = workers[0].held?.find((m) => m.type === 'tile');
    expect(tile0?.type).toBe('tile');
    workers[0].held = (workers[0].held ?? []).filter((m) => m !== tile0);
    workers[0].onmessage?.({ data: tile0! });
    await tick();
    stop.abort();
    const px = await rendering;
    expect(px).toMatchObject({ partial: true, samples: 1 });
    // The accumulation: pass 1 on every tile, pass 2 on tile 0 only; the partial reads it as sums of 1.
    const ref = new Accumulator(64, 32);
    for (const t of ref.tiles) ref.add(t.index, 0, 1, sampleData(t, 0, 1, 64));
    ref.add(0, 1, 2, sampleData(ref.tiles[0], 1, 2, 64));
    const rescaled = rescaledSumsTiles(ref.sum, 64, ref.tiles, ref.samples, 1);
    // Without the rescale tile 0 would come out 3× too bright (its 3-sample sums divided by 1); with it, its
    // pixels are the 3-sample means read as sums of 1.
    expect([...px.data]).toEqual([...exactBytes(rescaled, 1, px.exposureEv, px.tonemap)]);
  });

  it('U14: pictures of the accumulation for the live view only when it asks, each tile with its own samples', async () => {
    const { pool } = await fakePool(3, 96);
    const engine = new PathTracerEngine(pool, source([]), true);
    engine.sync(exampleState(), null);
    // Asked with every tile, it wants one picture now and then (here: every 4th time).
    let asks = 0;
    const frames: { samples: number; width: number; height: number; rgba: Uint8ClampedArray }[] = [];
    const px = await engine.renderPixels({
      width: 96,
      height: 40,
      maxSamples: 7,
      maxSeconds: 0,
      transparent: false,
      frameBox: () => (++asks % 4 === 0 ? { width: 48, height: 48 } : null),
      onFrame: (f) => frames.push(f),
    });
    expect(px.samples).toBe(7);
    // 6 tiles × 3 passes: asked after every tile, a picture every 4th.
    expect(asks).toBe(18);
    expect(frames).toHaveLength(4);
    // 96 × 40 in 48 × 48: k = 2, 48 × 20, the samples every pixel has when it was made (the least over the tiles).
    expect(frames.map((f) => [f.width, f.height])).toEqual(Array(4).fill([48, 20]));
    expect(frames.map((f) => f.samples)).toEqual([0, 1, 3, 3]);
    // They are pictures of the accumulation (the first one, mid-pass, with some tiles still empty: transparent there).
    expect(frames[3].rgba.some((v) => v !== 0)).toBe(true);
    expect(frames[0].rgba.some((v, i) => i % 4 === 3 && v === 0)).toBe(true);
    const ref = new Accumulator(96, 40);
    for (const t of ref.tiles) ref.add(t.index, 0, 7, sampleData(t, 0, 7, 96));
    // Not asked: none, and the render is the same bits.
    frames.length = 0;
    const plain = await engine.renderPixels({ width: 96, height: 40, maxSamples: 7, maxSeconds: 0, transparent: false, frameBox: () => null, onFrame: (f) => frames.push(f) });
    expect(frames).toHaveLength(0);
    expect([...plain.data]).toEqual([...px.data]);
    expect([...px.data]).toEqual([...exactBytes(ref.sum, 7, 0.5, 2)]);
  });
});

describe('Render by noise with the path tracer (E10)', () => {
  function source(views: TracerView[]): SceneSource {
    return {
      build: (_s, view) => {
        views.push(view);
        return { meshKey: 'k', bytes: (meshes) => new Uint8Array([meshes ? 2 : 1, view.maxSamples & 255, view.width & 255, 0]) };
      },
      tone: () => ({ exposureEv: 0.5, tonemap: 2 }),
    };
  }

  /** Samples whose noise is ten times larger on the left third of the image than elsewhere. */
  function varied(t: { x: number; y: number; w: number; h: number }, first: number, count: number, width: number): Float32Array {
    const out = new Float32Array(count * t.w * t.h * 4);
    for (let s = 0; s < count; s++) {
      for (let y = 0; y < t.h; y++) {
        for (let x = 0; x < t.w; x++) {
          const p = (t.y + y) * width + t.x + x;
          const amp = t.x + x < width / 3 ? 0.5 : 0.05;
          const v = f(0.5 + f(amp * f((((p * 7 + (first + s) * 13) % 97) - 48) / 48)));
          out.set([v, f(v * 0.5), f(v * 0.25), 1], (s * t.w * t.h + y * t.w + x) * 4);
        }
      }
    }
    return out;
  }

  /** The adaptive render of the fake workers' samples, by hand: the port of the decision on an accumulation. */
  function byHand(width: number, height: number, cap: number, target: number): { acc: Accumulator; ad: AdaptiveState } {
    const ad = new AdaptiveState(width, height, { ev: 0.5, target, cap });
    const acc = new Accumulator(width, height, undefined, { blocks: true });
    for (;;) {
      if (ad.left === 0) {
        ad.decide(acc.sum, 4, acc.lum2);
        if (ad.converged) break;
      }
      const count = ad.left;
      if (ad.warmingUp) for (const t of acc.tiles) acc.add(t.index, acc.samples[t.index], count, varied(t, ad.iteration, count, width));
      else for (const b of ad.work(count)) acc.addBlock(b.block, b.x, b.y, b.w, b.h, b.first, b.count, varied(b, b.first, b.count, width));
      ad.advance(count);
    }
    return { acc, ad };
  }

  it('renders its first round by tiles, then only the blocks the decision chooses, and hands back sums rescaled to its most samples', async () => {
    const { pool, workers } = await fakePool(3, 96);
    workers.forEach((w) => (w.data = varied));
    const views: TracerView[] = [];
    const engine = new PathTracerEngine(pool, source(views), true);
    engine.sync(exampleState(), null);
    const progress: RenderProgress[] = [];
    const frames: LiveFrame[] = [];
    let asks = 0;
    const px = await engine.renderPixels({
      width: 96,
      height: 40,
      maxSamples: 64,
      maxSeconds: 0,
      transparent: false,
      finishBy: 'NOISE',
      adaptive: { noiseThreshold: 0.02 },
      keepLinear: true,
      onProgress: (p) => progress.push(p),
      frameBox: () => (++asks % 7 === 0 ? { width: 48, height: 48 } : null),
      onFrame: (fr) => frames.push(fr),
    });
    expect(views[0].adaptive).toEqual({ noiseThreshold: 0.02 });
    // The first round: tiles, passes of 1, 2, 4, 8 and 1; then the workers get blocks.
    const jobs = workers[0].got.filter((m) => m.type === 'job') as Extract<WorkerRequest, { type: 'job' }>[];
    expect(jobs.map((j) => j.count)).toEqual([1, 2, 4, 8, 1]);
    expect(workers.some((w) => w.got.some((m) => m.type === 'blocks'))).toBe(true);
    const { acc, ad } = byHand(96, 40, 64, 0.02);
    const { min, max } = ad.minMax();
    expect(min).toBeLessThan(max);
    expect(px.samples).toBe(max);
    expect([...px.sum!]).toEqual([...rescaledSums(acc.sum, 96, 40, acc.blockSamples, max)]);
    expect([...px.data]).toEqual([...exactBytes(px.sum!, max, 0.5, 2)]);
    // The progress says what the engine says of it, and ends at 1.
    const last = progress[progress.length - 2];
    expect(last.adaptive).toMatchObject({ min, max, target: 0.02 });
    expect(progress[progress.length - 1].progress).toBe(1);
    // U14: the live view's pictures of it, with the samples of its pixels.
    expect(frames.length).toBeGreaterThan(0);
    expect(frames.every((fr) => fr.minSamples !== undefined && fr.minSamples <= fr.samples)).toBe(true);
  });

  it('a view that follows the output samples adaptively when the output finishes by noise, and says its range', async () => {
    const dom = installDom();
    const { pool, workers } = await fakePool(2, 64);
    workers.forEach((w) => (w.data = varied));
    const views: TracerView[] = [];
    const engine = new PathTracerEngine(pool, source(views), true);
    const state = exampleState();
    const noisy = { ...state, render: { ...state.render, finishBy: 'NOISE' as const, noiseThreshold: 4, maxSamples: 48 } };
    engine.mount(dom.canvas as unknown as HTMLCanvasElement);
    engine.sync(noisy, null);
    engine.resize(64, 32, 1);
    engine.setActive(true);
    for (let i = 0; i < 400 && !engine.status().converged; i++) {
      engine.frame();
      await new Promise((r) => setTimeout(r, 2));
    }
    const st = engine.status();
    dom.restore();
    expect(views.some((v) => v.adaptive?.noiseThreshold === 0.04)).toBe(true);
    expect(st.converged).toBe(true);
    expect(st.adaptive).toBeDefined();
    expect(st.adaptive!.min).toBeLessThanOrEqual(st.adaptive!.max);
    expect(st.samples).toBe(st.adaptive!.max);
    // Another threshold starts the view over; another finish by is not adaptive.
    expect(touchesImage({ ...noisy, render: { ...noisy.render, noiseThreshold: 2 } }, noisy)).toBe(true);
    expect(nativeTouchesImage({ ...noisy, render: { ...noisy.render, noiseThreshold: 2 } }, noisy)).toBe(true);
    expect(touchesImage({ ...state, render: { ...state.render, finishBy: 'TIME' } }, state)).toBe(false);
    engine.setActive(false);
  });
});

describe('simd128 detection', () => {
  it('the probe is a valid module only where simd128 is (Node has it)', () => {
    expect(WebAssembly.validate(SIMD_PROBE)).toBe(true);
    expect(simdSupported()).toBe(true);
    const broken = SIMD_PROBE.slice();
    broken[broken.length - 2] = 0xff; // not an opcode of simd128
    expect(WebAssembly.validate(broken)).toBe(false);
  });
});

// ------------------------------------------------------------------ phase P3a: the viewport never stuck, and live while rendering

describe('the pool hands workers over exactly', () => {
  it('a worker given to another generation stops the old one, and cancel stops only its own generation', async () => {
    const { pool, workers } = await fakePool(3, 64);
    const acc = new Accumulator(64, 64);
    workers.forEach((w) => (w.held = []));
    const a = pool.run(5, acc.tiles, 0, 1, () => undefined, [0, 1]);
    // Worker 1 goes to generation 6: generation 5 cannot finish without it, so it stops (on every worker).
    const b = pool.run(6, acc.tiles, 0, 1, () => undefined, [1]);
    expect(await a).toBe(false);
    const c = pool.run(7, acc.tiles, 0, 1, () => undefined, [0]);
    const d = pool.run(8, acc.tiles, 0, 1, () => undefined, [2]);
    // A Render and the viewport run side by side: cancelling one never touches the other.
    pool.cancel(7);
    expect(await c).toBe(false);
    workers.forEach((w) => w.release());
    expect(await b).toBe(true);
    expect(await d).toBe(true);
    // Only the workers that rendered generation 7 heard of its cancel.
    expect(workers.map((w) => w.got.some((m) => m.type === 'cancel' && m.generation === 7))).toEqual([true, false, false]);
  });

  it('remembers which scene each worker holds: the whole scene once, then updates, then the whole again after an error', async () => {
    const { pool, workers } = await fakePool(2, 64);
    const tag = (n: number) => ({ meshKey: 'k', update: new Uint8Array([n]) });
    await pool.scene(new Uint8Array([2]), true, [0, 1], tag(1));
    expect(pool.tagOf(0)?.update[0]).toBe(1);
    await pool.scene(new Uint8Array([1, 5]), false, [1], tag(5));
    expect([pool.tagOf(0)?.update[0], pool.tagOf(1)?.update[0]]).toEqual([1, 5]);
    // A worker that refuses its scene holds who knows what.
    await expect(pool.scene(new Uint8Array([0]), false, [0], tag(9))).rejects.toThrow('bad scene');
    expect(pool.tagOf(0)).toBeNull();
    expect(workers[0].got.filter((m) => m.type === 'scene')).toHaveLength(2);
  });
});

describe('the viewport of the pool', () => {
  let restore: (() => void) | null = null;
  afterEach(() => {
    restore?.();
    restore = null;
    vi.restoreAllMocks();
  });

  function viewSource(): SceneSource {
    return {
      build: (_s, view) => ({ meshKey: 'k', bytes: (meshes) => new Uint8Array([meshes ? 2 : 1, view.width & 255, view.height & 255, view.maxSamples & 255, (view.cameraPatch?.azimuth ?? 0) & 255]) }),
      tone: () => ({ exposureEv: 0.5, tonemap: 2 }),
    };
  }

  async function viewport(n: number, width = 96, height = 64) {
    const dom = installDom();
    restore = dom.restore;
    const { pool, workers } = await fakePool(n, width);
    workers.forEach((w) => (w.delay = 1));
    const engine = new PathTracerEngine(pool, viewSource(), true);
    // A viewport that does not converge during the test.
    engine.setViewportLimit({ by: 'SAMPLES', samples: 100000, seconds: 120 });
    engine.mount(dom.canvas as unknown as HTMLCanvasElement);
    engine.sync(exampleState(), null);
    engine.resize(width, height, 1);
    engine.setActive(true);
    return { engine, workers, canvas: dom.canvas };
  }

  const settle = async (engine: PathTracerEngine, times = 20) => {
    for (let i = 0; i < times; i++) {
      engine.frame();
      await new Promise((r) => setTimeout(r, 3));
    }
  };
  const jobsOf = (w: FakeWorker) => w.got.filter((m): m is Extract<WorkerRequest, { type: 'job' }> => m.type === 'job');

  it('starts over when an ambient effect changes, and builds the scene again for a new particle cap (S4a)', async () => {
    const dom = installDom();
    restore = dom.restore;
    const { pool, workers } = await fakePool(1, 64);
    workers.forEach((w) => (w.delay = 1));
    // A scene whose bytes say how many effects there are and the engine's cap, as the RSB's FXAM sections do.
    const source: SceneSource = {
      build: (s, view) => ({ meshKey: 'k', bytes: (meshes) => new Uint8Array([meshes ? 2 : 1, view.width & 255, s.effects.length, (engineParticleCap() >> 8) & 255]) }),
      tone: () => ({ exposureEv: 0, tonemap: 2 }),
    };
    const engine = new PathTracerEngine(pool, source, true);
    engine.setViewportLimit({ by: 'SAMPLES', samples: 100000, seconds: 120 });
    engine.mount(dom.canvas as unknown as HTMLCanvasElement);
    const before = exampleState();
    engine.sync(before, null);
    engine.resize(64, 32, 1);
    engine.setActive(true);
    await settle(engine, 5);
    const scenes = () => workers[0].got.filter((m) => m.type === 'scene').length;
    const first = scenes();
    expect(first).toBeGreaterThan(0);
    // An effect: the image is not the same any more.
    const after = reduce(before, { type: 'effect/add', preset: 'SNOW' });
    expect(touchesImage(after, before)).toBe(true);
    expect(nativeTouchesImage(after, before)).toBe(true);
    engine.sync(after, before);
    await settle(engine, 5);
    expect(scenes()).toBeGreaterThan(first);
    // The cap is not in the project: the engine is told, and sends the scene again.
    const sent = scenes();
    const cap = engineParticleCap();
    try {
      setEngineParticleCap(cap + 4096);
      engine.sceneChanged();
      await settle(engine, 5);
      expect(scenes()).toBeGreaterThan(sent);
    } finally {
      setEngineParticleCap(cap);
    }
    // What does not reach the image does not start it over.
    const selected = { ...after, selection: { ...after.selection } };
    expect(touchesImage(selected, after)).toBe(false);
    expect(nativeTouchesImage(selected, after)).toBe(false);
  });

  it('meters an automatic exposure from the view’s accumulation and says it; by hand, no reading (K3)', async () => {
    const dom = installDom();
    restore = dom.restore;
    const { pool, workers } = await fakePool(1, 64);
    workers.forEach((w) => (w.delay = 1));
    const source: SceneSource = { build: viewSource().build, tone: (s) => ({ exposureEv: 0.25, tonemap: 2, auto: s.image.exposureMode === 'AUTO' }) };
    const engine = new PathTracerEngine(pool, source, true);
    engine.setViewportLimit({ by: 'SAMPLES', samples: 100000, seconds: 120 });
    engine.mount(dom.canvas as unknown as HTMLCanvasElement);
    const manual = exampleState();
    const auto = { ...manual, image: { ...manual.image, exposureMode: 'AUTO' as const } };
    engine.sync(auto, null);
    engine.resize(64, 32, 1);
    engine.setActive(true);
    await settle(engine, 30);
    const ev = engine.meteredExposure();
    expect(ev).not.toBeNull();
    expect(Math.abs(ev!)).toBeLessThan(16);
    expect(engine.status().meteredEv).toBe(ev);
    engine.sync(manual, auto);
    await settle(engine, 5);
    expect(engine.status().meteredEv).toBeUndefined();
  });

  it('Fast while a reduced-resolution frame is in flight does not keep Full from starting again', async () => {
    const { engine, workers } = await viewport(2, 64, 32);
    // A gesture: a reduced-resolution frame goes out and its tiles have not come back.
    workers.forEach((w) => ((w.held = []), (w.holdOnly = new Set(['tile', 'done']))));
    engine.beginGesture();
    engine.gestureView({ azimuth: 1 });
    await settle(engine, 3);
    expect(jobsOf(workers[0])).toHaveLength(1);
    // Fast, then Full again: the dropped frame no longer holds the next one back.
    engine.setActive(false);
    engine.endGesture();
    workers.forEach((w) => ((w.holdOnly = null), w.release()));
    engine.setActive(true);
    await settle(engine, 5);
    expect(jobsOf(workers[0]).length).toBeGreaterThan(1);
    expect(engine.status().samples).toBeGreaterThan(0);
  });

  it('stays live while a Render runs on its quarter of the workers, and the Render is the same bits either way', async () => {
    expect([viewportWorkers(1), viewportWorkers(2), viewportWorkers(4), viewportWorkers(8)]).toEqual([0, 1, 1, 2]);
    const { engine, workers } = await viewport(4);
    await settle(engine, 5);
    const before = workers.map((w) => jobsOf(w).length);
    // Five tiles: enough for every worker, so only the lanes keep the Render off the viewport's.
    const opts = { width: 160, height: 24, maxSamples: 7, maxSeconds: 0, transparent: false };
    const pending = engine.renderPixels(opts);
    // Render's tiles are 24 px tall (its whole height), the viewport's 32: they tell the jobs apart.
    const isRender = (m: Extract<WorkerRequest, { type: 'job' }>) => m.tiles[3] === 24;
    let shared = false;
    let rendering = true;
    void pending.finally(() => (rendering = false));
    while (rendering) {
      engine.frame();
      const st = engine.status();
      if (st.rendering && st.renderShare === 'SHARED' && st.share?.n === 1 && st.share.of === 4) shared = true;
      await new Promise((r) => setTimeout(r, 2));
    }
    const live = await pending;
    expect(shared).toBe(true);
    const during = workers.map((w, i) => jobsOf(w).slice(before[i]));
    // The Render never used the viewport's worker; the viewport went on there meanwhile.
    expect(during[3].some(isRender)).toBe(false);
    expect(during.slice(0, 3).every((jobs) => jobs.some(isRender))).toBe(true);
    expect(during[3].some((m) => !isRender(m))).toBe(true);
    // The same Render with no viewport (Fast): every worker, the same bytes.
    engine.setActive(false);
    const alone = await engine.renderPixels(opts);
    expect(Array.from(alone.data)).toEqual(Array.from(live.data));
    const ref = new Accumulator(160, 24);
    for (const t of ref.tiles) ref.add(t.index, 0, 7, sampleData(t, 0, 7, 96));
    expect(Array.from(live.data)).toEqual(Array.from(exactBytes(ref.sum, 7, 0.5, 2)));
  });

  it('a Render with passes while the viewport stays live: only the Render’s jobs ask for them, and they are the same as alone (X2)', async () => {
    const { engine, workers } = await viewport(4);
    await settle(engine, 5);
    const before = workers.map((w) => jobsOf(w).length);
    const keys = ['albedo', 'depth', 'partId'] as const;
    const mask = passMask([...keys]);
    const opts = { width: 160, height: 24, maxSamples: 7, maxSeconds: 0, transparent: false, passes: keys };
    const pending = engine.renderPixels(opts);
    let rendering = true;
    void pending.finally(() => (rendering = false));
    while (rendering) {
      engine.frame();
      await new Promise((r) => setTimeout(r, 2));
    }
    const live = await pending;
    const isRender = (m: Extract<WorkerRequest, { type: 'job' }>) => m.tiles[3] === 24;
    const during = workers.map((w, i) => jobsOf(w).slice(before[i]));
    // The viewport's worker rendered no part of the Render, and the viewport asks for no pass but the guides of its
    // denoise (E5b-1: denoise is on in the viewport by default).
    expect(during[3].some(isRender)).toBe(false);
    for (const jobs of during) for (const m of jobs) expect(m.passes ?? 0).toBe(isRender(m) ? mask : GUIDES);
    // Alone (Fast: every worker), the same passes, bit for bit, and what the tiles gave.
    engine.setActive(false);
    const alone = await engine.renderPixels(opts);
    const ref = new PassAccumulator(160, 24, mask, tileGrid(160, 24));
    for (const t of ref.tiles) {
      ref.setExact(t.index, exactData(t, mask, 96));
      for (const [first, count] of [[0, 1], [1, 2], [3, 4]]) ref.addAlbedo(t.index, first, count, albedoData(t, first, count, 96));
    }
    const want = ref.resolve();
    for (const k of keys) {
      expect(Array.from(live.passes![k]!), k).toEqual(Array.from(alone.passes![k]!));
      expect(Array.from(live.passes![k]!), k).toEqual(Array.from(want[k]!));
    }
  });

  it('denoises the Full viewport with its guide passes and shows the denoised image (E5b-1, U11: the viewport preset)', { timeout: 30000 }, async () => {
    const { engine, workers } = await viewport(3, 96, 64);
    await settle(engine, 30);
    // The jobs ask for the guides, and the denoiser runs on the viewport's workers with the viewport's preset, whose
    // halo is 24 rows (one band here: 64 rows).
    expect(workers.flatMap(jobsOf).every((m) => m.passes === GUIDES)).toBe(true);
    const asked = workers.flatMap((w) => w.denoised);
    expect(asked.length).toBeGreaterThan(0);
    expect(asked.every((m) => m.y0 === 0 && m.y1 === 64 && m.lo === 0 && m.hi === 64 && m.preset === 'VIEWPORT')).toBe(true);
    const st = engine.status();
    expect(st.denoised).toBe(true);
    expect(st.liveDenoise?.images).toBeGreaterThan(0);
    // The samples the meter shows are those of the denoised image on screen.
    expect(st.samples).toBe(asked[asked.length - 1].samples);
    // Viewport denoise off (U11): the image goes on (no new view), the accumulated sums are on screen at once, no more
    // denoise, and the guides' albedo only for the first samples.
    const on = exampleState();
    const off = { ...on, render: { ...on.render, advanced: { ...on.render.advanced, denoise: 'RENDER' as const } } };
    const before = workers.map((w) => [jobsOf(w).length, w.denoised.length]);
    // (Turned quickly off, on and off again: still no change of the image, so not a gesture's reduced frames either.)
    engine.sync(off, on);
    engine.sync(on, off);
    engine.sync(off, on);
    expect(engine.status().denoised).toBeUndefined();
    await settle(engine, 30);
    const after = workers.map((w, i) => jobsOf(w).slice(before[i][0]));
    expect(after.flat().length).toBeGreaterThan(0);
    expect(after.flat().every((m) => m.first > 0)).toBe(true);
    expect(engine.status().scale).toBe(1);
    expect(after.flat().every((m) => (m.first >= LIVE_ALBEDO_SAMPLES ? m.passes === (GUIDES & ~ALBEDO_BIT) : m.passes === GUIDES))).toBe(true);
    // (A denoise already on its way may still be answered, but none is asked for after.)
    await settle(engine, 10);
    const settled = workers.map((w) => w.denoised.length);
    await settle(engine, 20);
    workers.forEach((w, i) => expect(w.denoised.length).toBe(settled[i]));
    expect(settled.reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(before.reduce((a, b) => a + b[1], 0) + workers.length);
    expect(engine.status().denoised).toBeUndefined();
  });

  it('a denoise in flight does not stop the passes, and the next starts on the newest pass when it is back (U11)', { timeout: 30000 }, async () => {
    const { engine, workers } = await viewport(2, 64, 64);
    // The denoise answers wait: the passes go on meanwhile.
    workers.forEach((w) => ((w.held = []), (w.holdOnly = new Set(['denoised']))));
    for (let i = 0; i < 100 && workers.every((w) => w.denoised.length === 0); i++) await settle(engine, 1);
    const first = workers.flatMap((w) => w.denoised);
    expect(first.length).toBeGreaterThan(0);
    const jobsThen = workers.map((w) => jobsOf(w).length);
    await settle(engine, 25);
    const later = workers.flatMap((w, i) => jobsOf(w).slice(jobsThen[i]));
    expect(later.length).toBeGreaterThan(2);
    // No second denoise while one is out, and nothing denoised on screen yet.
    expect(workers.flatMap((w) => w.denoised)).toHaveLength(first.length);
    expect(engine.status().denoised).toBeUndefined();
    // The passes stop where they are (the one out waits), and the denoise comes back: shown at once, and the next
    // denoise is of the newest pass done (where the pass that is out begins), not of one before it.
    workers.forEach((w) => (w.holdOnly = new Set(['denoised', 'tile', 'done'])));
    await settle(engine, 5);
    const newest = Math.max(...workers.flatMap(jobsOf).map((m) => m.first));
    workers.forEach((w) => w.releaseOnly(new Set(['denoised'])));
    await new Promise((r) => setTimeout(r, 0));
    engine.frame();
    expect(engine.status().denoised).toBe(true);
    expect(engine.status().samples).toBe(first[0].samples);
    const second = workers.flatMap((w) => w.got).filter((m): m is Extract<WorkerRequest, { type: 'denoise' }> => m.type === 'denoise').slice(first.length);
    expect(second.length).toBeGreaterThan(0);
    expect(second[0].samples).toBe(newest);
    expect(newest).toBeGreaterThan(first[0].samples);
    workers.forEach((w) => w.release());
  });

  it('turned on, it denoises the last pass at once, without starting the image over (U11)', { timeout: 30000 }, async () => {
    const { engine, workers } = await viewport(2, 64, 32);
    const on = exampleState();
    const off = { ...on, render: { ...on.render, advanced: { ...on.render.advanced, denoise: 'OFF' as const } } };
    engine.sync(off, on);
    engine.setViewportLimit({ by: 'SAMPLES', samples: 20, seconds: 120 });
    for (let i = 0; i < 200 && !engine.status().converged; i++) await settle(engine, 1);
    expect(engine.status().converged).toBe(true);
    expect(workers.flatMap((w) => w.denoised)).toHaveLength(0);
    const jobs = workers.flatMap(jobsOf).length;
    engine.sync(on, off);
    // Asked for at once, of the 20 samples there are; no pass is rendered for it.
    const asked = workers.flatMap((w) => w.got).filter((m): m is Extract<WorkerRequest, { type: 'denoise' }> => m.type === 'denoise');
    expect(asked.length).toBeGreaterThan(0);
    expect(asked.every((m) => m.samples === 20)).toBe(true);
    await settle(engine, 5);
    expect(engine.status()).toMatchObject({ denoised: true, samples: 20, converged: true });
    expect(workers.flatMap(jobsOf)).toHaveLength(jobs);
    // Off and on again with nothing new: the same denoised image, at once, without denoising it again.
    const n = workers.flatMap((w) => w.denoised).length;
    engine.sync(off, on);
    expect(engine.status().denoised).toBeUndefined();
    engine.sync(on, off);
    expect(engine.status().denoised).toBe(true);
    expect(workers.flatMap((w) => w.denoised)).toHaveLength(n);
  });

  it('with the denoise on, the passes are about as long as a denoise; a gesture neither renders guides nor denoises (U11)', { timeout: 60000 }, async () => {
    expect([livePassCap(10, 400), livePassCap(40, 100), livePassCap(40, 400), livePassCap(500, 400), livePassCap(0, 400)]).toEqual([16, 6, 10, 1, MAX_PASS_SAMPLES]);
    expect(LIVE_PASS_MS).toBe(250);
    const { engine, workers } = await viewport(2, 64, 32);
    // The engine measures a pass with performance.now(). A virtual clock, moved only by the jobs, makes a pass cost exactly
    // 60 ms a sample and a denoise nothing, whatever the load: the passes then have the one length the rule gives (a
    // wall clock would stretch both, and a slow denoise on a busy machine legitimately allows longer passes).
    // It continues the real one (never starts at a fixed 1000): the viewport's own stamps (`previousChangeAt`, `tileAt`,
    // `lastFrameCall`) were taken from the real clock by the view that `viewport()` started, and a virtual clock behind them
    // makes the engine see changes "in the future", so it stays interactive (scale 2 or 4) until the jobs have advanced the
    // clock past the real one: on a process that has lived long (a loaded full suite) that never happens in the wait below.
    const clock = { now: performance.now() + 1000 };
    const timer = vi.spyOn(performance, 'now').mockImplementation(() => clock.now);
    try {
      // A pass costs 60 ms a sample: four samples fill the 250 ms a pass aims at.
      workers.forEach((w) => ((w.delay = 0), (w.sampleDelay = 60), (w.clock = clock)));
      engine.setViewportLimit({ by: 'SAMPLES', samples: 99999, seconds: 120 });
      const later = exampleState();
      const denoisedBefore = workers.flatMap((w) => w.denoised).length;
      engine.sync({ ...later, render: { ...later.render, maxSamples: later.render.maxSamples + 1 } }, later);
      // The cap applies once the live denoise is on (its guides are in): the first denoise asked says it is. The passes
      // before it, and the one in flight at that moment, are not under the rule, so they are left out of the count.
      const t0 = Date.now();
      while (workers.flatMap((w) => w.denoised).length === denoisedBefore && Date.now() - t0 < 20000) await settle(engine, 1);
      expect(workers.flatMap((w) => w.denoised).length, 'the live denoise of the new view started').toBeGreaterThan(denoisedBefore);
      const start = workers.map((w) => jobsOf(w).length + 1);
      const passes = () => workers.flatMap((w, i) => jobsOf(w).slice(start[i])).map((m) => m.count);
      // Until enough passes have gone, not for a fixed time: a loaded machine gets there later. Its own 20 s, not what the
      // wait for the denoise left of t0's (on a loaded machine that wait took nearly all of it, and no pass was counted).
      const t1 = Date.now();
      while (passes().length < 8 && Date.now() - t1 < 20000) await settle(engine, 1);
      const counts = passes();
      expect(counts.length).toBeGreaterThan(3);
      expect(Math.max(...counts)).toBe(livePassCap(60, LIVE_PASS_MS));
      // A gesture: reduced frames, no guides, no denoise.
      workers.forEach((w) => ((w.sampleDelay = 0), (w.delay = 1)));
      const asked = workers.flatMap((w) => w.denoised).length;
      const before = workers.map((w) => jobsOf(w).length);
      engine.beginGesture();
      engine.gestureView({ azimuth: 2 });
      const gestureJobs = () => workers.flatMap((w, i) => jobsOf(w).slice(before[i]));
      for (let i = 0; i < 400 && gestureJobs().length === 0; i++) await settle(engine, 1);
      await settle(engine, 20);
      const gesture = gestureJobs();
      expect(gesture.length).toBeGreaterThan(0);
      expect(gesture.every((m) => (m.passes ?? 0) === 0)).toBe(true);
      expect(engine.status().scale).toBeGreaterThan(1);
      expect(engine.status().denoised).toBeUndefined();
      expect(workers.flatMap((w) => w.denoised).length).toBeLessThanOrEqual(asked + workers.length);
    } finally {
      timer.mockRestore();
    }
    engine.endGesture();
  });

  it('U11b: the live denoise of the view uses the project’s strength, and at 0 % none runs', { timeout: 30000 }, async () => {
    const { engine, workers } = await viewport(2, 64, 32);
    const base = exampleState();
    const at = (n: number) => ({ ...base, render: { ...base.render, advanced: { ...base.render.advanced, denoiseStrength: n } } });
    engine.sync(at(40), base);
    for (let i = 0; i < 100 && !workers.some((w) => w.denoised.some((m) => m.strength === 0.4)); i++) await settle(engine, 1);
    expect(workers.flatMap((w) => w.denoised).some((m) => m.strength === 0.4 && m.preset === 'VIEWPORT')).toBe(true);
    // At 0 % (a new view: the strength is in the scene the engine gets) nothing is denoised.
    engine.sync(at(0), at(40));
    await settle(engine, 20);
    const before = workers.map((w) => w.denoised.length);
    await settle(engine, 30);
    workers.forEach((w, i) => expect(w.denoised.length).toBe(before[i]));
    expect(engine.status().denoised).toBeUndefined();
  });

  it('a Render denoises its image at the end and hands back the one before denoise when asked (E5b-1)', async () => {
    const { pool, workers } = await fakePool(3, 64);
    const engine = new PathTracerEngine(pool, viewSource(), false);
    engine.sync(exampleState(), null);
    const advanced = { ...DEFAULT_ADVANCED, denoise: 'RENDER' as const, saveNoisy: true };
    const opts = { width: 64, height: 24, maxSamples: 3, maxSeconds: 0, transparent: false, keepLinear: true, advanced };
    const px = await engine.renderPixels(opts);
    expect(px.denoised).toBe(true);
    expect(px.noisy).toBeDefined();
    // The stand-in denoiser halves the radiance: the image is the noisy one halved, coverage as it was.
    const noisy = px.noisy!.sum!;
    expect(Array.from(px.sum!.filter((_, i) => i % 4 !== 3))).toEqual(Array.from(noisy.filter((_, i) => i % 4 !== 3)).map((v) => Math.fround(v * 0.5)));
    expect(Array.from(px.sum!.filter((_, i) => i % 4 === 3))).toEqual(Array.from(noisy.filter((_, i) => i % 4 === 3)));
    expect(px.noisy!.data).not.toEqual(px.data);
    // Every job asked for the guides; no pass came back that was not asked for.
    expect(workers.flatMap(jobsOf).every((m) => m.passes === GUIDES)).toBe(true);
    expect(px.passes).toBeUndefined();
    // Denoise off (or only in the viewport): none, and no noisy copy.
    const plain = await engine.renderPixels({ ...opts, advanced: { ...advanced, denoise: 'VIEWPORT' } });
    expect(plain.denoised).toBeUndefined();
    expect(plain.noisy).toBeUndefined();
    expect(Array.from(plain.sum!)).toEqual(Array.from(noisy));
    // U11b: at 50 % the workers are asked for that strength and the image is the blend; at 0 % none is asked for.
    const asked = workers.flatMap((w) => w.denoised).length;
    const half = await engine.renderPixels({ ...opts, advanced: { ...advanced, denoiseStrength: 50 } });
    const halfAsks = workers.flatMap((w) => w.denoised).slice(asked);
    expect(halfAsks.length).toBeGreaterThan(0);
    expect(halfAsks.every((m) => m.strength === 0.5 && m.preset === undefined)).toBe(true);
    expect(half.denoised).toBe(true);
    expect(Array.from(half.sum!.filter((_, i) => i % 4 !== 3))).toEqual(Array.from(noisy.filter((_, i) => i % 4 !== 3)).map((v) => Math.fround(Math.fround(v * 0.5) + Math.fround(v * 0.25))));
    const before = workers.flatMap((w) => w.denoised).length;
    const zero = await engine.renderPixels({ ...opts, advanced: { ...advanced, denoiseStrength: 0 } });
    expect(workers.flatMap((w) => w.denoised)).toHaveLength(before);
    expect(zero.denoised).toBeUndefined();
    expect(zero.noisy).toBeUndefined();
    expect(Array.from(zero.sum!)).toEqual(Array.from(noisy));
  });

  it('waits while a Render runs when the settings say Pause, and the Render takes every worker', async () => {
    const { engine, workers } = await viewport(4);
    engine.setWhileRender('PAUSE');
    await settle(engine, 5);
    const before = workers.map((w) => jobsOf(w).length);
    workers.forEach((w) => ((w.held = []), (w.holdOnly = new Set(['tile', 'done']))));
    const pending = engine.renderPixels({ width: 80, height: 24, maxSamples: 3, maxSeconds: 0, transparent: false });
    await settle(engine, 5);
    expect(engine.status()).toMatchObject({ rendering: true, renderShare: 'PAUSED' });
    workers.forEach((w) => ((w.holdOnly = null), w.release()));
    for (let i = 0; i < 10; i++) await settle(engine, 1);
    await pending;
    const during = workers.map((w, i) => jobsOf(w).slice(before[i]));
    expect(during.every((jobs) => jobs.length > 0)).toBe(true);
  }, 30000);

  it('E11: the pixel filter reaches the view and every Render, a change starts the view over, gestures leave out the edge samples, and the status says it', { timeout: 30000 }, async () => {
    const dom = installDom();
    restore = dom.restore;
    const { pool, workers } = await fakePool(2, 64);
    workers.forEach((w) => (w.delay = 1));
    const views: TracerView[] = [];
    // The bytes say the filter: another filter, another scene.
    const recording: SceneSource = {
      build: (_s, view) => (views.push(view), { meshKey: 'k', bytes: (meshes) => new Uint8Array([meshes ? 2 : 1, view.width & 255, view.height & 255, view.maxSamples & 255, (view.cameraPatch?.azimuth ?? 0) & 255, view.pixelFilter ?? 9, view.edgeSupersample ?? 9]) }),
      tone: () => ({ exposureEv: 0.5, tonemap: 2 }),
    };
    const engine = new PathTracerEngine(pool, recording, true);
    engine.setViewportLimit({ by: 'SAMPLES', samples: 100000, seconds: 120 });
    engine.mount(dom.canvas as unknown as HTMLCanvasElement);
    engine.sync(exampleState(), null);
    engine.resize(64, 32, 1);
    engine.setActive(true);
    await settle(engine, 10);
    // Before Settings says anything: the factory choice, Fine; then Standard, the box.
    expect(views.at(-1)).toMatchObject({ width: 64, height: 32, pixelFilter: 3, edgeSupersample: 1 });
    expect(engine.status().pixelFilter).toEqual({ pixelFilter: 3, edgeSupersample: 1 });
    engine.setPixelFilter('STANDARD');
    await settle(engine, 10);
    expect(views.at(-1)).toMatchObject({ width: 64, height: 32, pixelFilter: 0, edgeSupersample: 1 });
    expect(engine.status().pixelFilter).toEqual({ pixelFilter: 0, edgeSupersample: 1 });
    const jobs = () => workers.flatMap(jobsOf).length;
    const scenes = () => workers.flatMap((w) => w.got.filter((m) => m.type === 'scene')).length;
    const before = scenes();
    engine.setPixelFilter('FINE_EDGES4');
    await settle(engine, 10);
    // A new scene went to the workers (the view started over) and its image says the filter.
    expect(scenes()).toBeGreaterThan(before);
    expect(views.at(-1)).toMatchObject({ width: 64, height: 32, pixelFilter: 3, edgeSupersample: 4 });
    expect(engine.status().samples).toBeGreaterThan(0);
    expect(engine.status().pixelFilter).toEqual({ pixelFilter: 3, edgeSupersample: 4 });
    // The same choice again: nothing starts over.
    const now = scenes();
    engine.setPixelFilter('FINE_EDGES4');
    await settle(engine, 5);
    expect(scenes()).toBe(now);
    expect(jobs()).toBeGreaterThan(0);
    // A gesture's reduced frames keep the filter, not the edge samples.
    engine.beginGesture();
    engine.gestureView({ azimuth: 1 });
    await settle(engine, 5);
    const reduced = views.filter((v) => v.width < 64);
    expect(reduced.length).toBeGreaterThan(0);
    expect(reduced.every((v) => v.pixelFilter === 3 && v.edgeSupersample === 1)).toBe(true);
    engine.endGesture();
    await settle(engine, 5);
    // A Render carries the filter in force.
    engine.setPixelFilter('SOFT');
    await engine.renderPixels({ width: 40, height: 20, maxSamples: 1, maxSeconds: 0, transparent: false });
    expect(views.find((v) => v.width === 40)).toMatchObject({ pixelFilter: 2, edgeSupersample: 1 });
  });

  it('the watchdog starts the view again when its tiles stop coming, and says so', async () => {
    const { engine, workers } = await viewport(2, 64, 32);
    await settle(engine, 5);
    const sent = () => workers[0].got.filter((m) => m.type === 'job').length;
    // A change; its tiles never come back.
    workers.forEach((w) => ((w.held = []), (w.holdOnly = new Set(['tile', 'done']))));
    const s = exampleState();
    engine.sync({ ...s, camera: { ...s.camera } }, s);
    await settle(engine, 3);
    const before = sent();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const clock = { now: performance.now() };
    vi.spyOn(performance, 'now').mockImplementation(() => clock.now);
    for (let t = 0; t < WATCHDOG.tileMs + 1000; t += 250) {
      clock.now += 250;
      engine.frame();
      await new Promise((r) => setTimeout(r, 0));
    }
    expect(warn.mock.calls.some((c) => /watchdog \(pool\): no tile/.test(String(c[0])))).toBe(true);
    expect(engine.watchdogFires).toBe(1);
    expect(sent()).toBeGreaterThan(before);
    expect(engine.status().issue?.kind).toBe('RESTARTED');
  }, 60000);

  it('a worker handed from the viewport to a Render gets the Render scene as an update, and back', async () => {
    const { engine, workers } = await viewport(4);
    await settle(engine, 5);
    const scenes = (w: FakeWorker) => w.got.filter((m): m is Extract<WorkerRequest, { type: 'scene' }> => m.type === 'scene').map((m) => m.full);
    expect(workers.map(scenes)).toEqual([[true], [true], [true], [true]]);
    await engine.renderPixels({ width: 80, height: 24, maxSamples: 1, maxSeconds: 0, transparent: false });
    await settle(engine, 5);
    // The render's three workers: an update to the render's scene and one back to the view; the viewport's
    // worker kept its scene the whole time.
    expect(workers.map(scenes)).toEqual([[true, false, false], [true, false, false], [true, false, false], [true]]);
  });
});

describe('G2: the GPU beside the workers', { timeout: 60000 }, () => {
  const scene = (patch: Partial<GpuScene> = {}): GpuScene => ({ ...GPU_CASES.plastics(), ...patch });
  const source = (s: () => GpuScene): SceneSource => ({
    build: (_s, view) => ({ meshKey: 'k', bytes: (meshes) => new Uint8Array([meshes ? 2 : 1, view.width & 255, view.maxSamples & 255, 0]), scene: s() }),
    tone: () => ({ exposureEv: 0.5, tonemap: 2 }),
  });
  /** A card whose every sample is `value`, that may fail as it begins or at its nth pass. */
  function card(opts: { value?: number; begin?: boolean; failAt?: number; pixels: number; noisy?: boolean; /** G18: as it fails it is lost. */ loses?: boolean; /** G18: it has no room for the image, known before it is begun or as it is. */ room?: 'NONE' | 'NOT_WITH_THE_SCENE'; /** G20: its denoiser fails, or its shaders are not there while the samples come. */ denoiser?: 'FAILS' | 'LATE' }) {
    // (G20: `denoised`: what it was asked to denoise, and whether the session was one of its own, begun for that.)
    const log = { begun: 0, ended: 0, counts: [] as number[], blocks: [] as { work: BlockWork[]; iteration: number }[], asked: [] as number[], denoised: [] as (DenoiseAsk & { own: boolean })[], hold: null as Promise<void> | null, gone: false };
    const tracer = {
      name: 'Card',
      lost: false,
      takes: () => opts.room !== 'NONE',
      begin: async (_scene: unknown, _key: string, o: { passes?: number } = {}) => {
        log.begun++;
        log.asked.push(o.passes ?? 0);
        // (Nobody asks this much: whoever does so without end is left waiting, so that the test can say it instead of never ending.)
        if (log.begun > 200) await new Promise(() => undefined);
        if (log.gone) throw new Error('the graphics card was lost');
        if (opts.begin === false) throw new Error('no memory');
        if (opts.room === 'NOT_WITH_THE_SCENE') throw new ImageTooLarge(2 ** 32);
        let done = 0;
        let passes = 0;
        // G14: the samples of each block of 8 x 8 pixels of the 64 x 32 image (a noisy card: the left quarter is noisy, the rest is clean).
        const counts = new Int32Array(8 * 4);
        const sums = () => {
          const sum = new Float32Array(opts.pixels * 4);
          const lum2 = new Float32Array(opts.pixels);
          for (let p = 0; p < opts.pixels; p++) {
            const x = p % 64;
            const n = counts[Math.floor(p / 64 / 8) * 8 + Math.floor(x / 8)];
            const v = opts.value ?? 0.25;
            sum.fill(v * n, p * 4, p * 4 + 4);
            lum2[p] = n * (v * v + (opts.noisy && x < 16 ? 0.05 : 0));
          }
          return { sum, lum2 };
        };
        return {
          pass: async (count: number, stopped?: () => boolean) => {
            await new Promise((r) => setTimeout(r, 1));
            if (stopped?.()) return null;
            if (++passes === opts.failAt) {
              tracer.lost = opts.loses === true;
              // What a browser says of a buffer that was being read when the card was lost.
              throw opts.loses ? new DOMException('the device was lost', 'AbortError') : new Error('card lost');
            }
            log.counts.push(count);
            done += count;
            counts.fill(done);
            return opts.noisy ? sums() : { sum: new Float32Array(opts.pixels * 4).fill((opts.value ?? 0.25) * done), lum2: new Float32Array(opts.pixels) };
          },
          blocks: async (work: BlockWork[], iteration: number, stopped?: () => boolean) => {
            await new Promise((r) => setTimeout(r, 1));
            if (stopped?.()) return null;
            log.blocks.push({ work, iteration });
            for (const w of work) counts[w.block] = w.first + w.count;
            return sums();
          },
          // G14: the planes of what was asked for, each of every pixel's slots filled with its own number.
          passes: async () => {
            const plan = planPasses(o.passes ?? 0);
            if (plan.slots === 0) return null;
            const raw = new Float32Array(plan.slots * opts.pixels * 4);
            for (let s = 0; s < plan.slots; s++) raw.fill(s + 1, s * opts.pixels * 4, (s + 1) * opts.pixels * 4);
            return raw;
          },
          plan: planPasses(o.passes ?? 0),
          // G20: a stand-in for its denoiser: the radiance halved, the coverage as it was, as the fake workers'.
          denoiseReady: opts.denoiser !== 'LATE',
          denoise: async (ask: DenoiseAsk) => {
            await (log.hold ?? new Promise((r) => setTimeout(r, 1)));
            if (ask.stopped?.()) return null;
            log.denoised.push({ ...ask, own: done === 0 });
            if (opts.denoiser === 'FAILS') throw new Error('no memory for the denoiser');
            const from = ask.image?.sum ?? (opts.noisy ? sums().sum : new Float32Array(opts.pixels * 4).fill((opts.value ?? 0.25) * done));
            return from.map((v, i) => (i % 4 === 3 ? v : v * 0.5));
          },
          end: () => void log.ended++,
        };
      },
    };
    return { log, lane: (choice: DeviceChoice) => new GpuLane(tracer as unknown as GpuTracer, choice) };
  }
  const size = { width: 64, height: 32, maxSeconds: 0, transparent: false };
  const jobs = (workers: FakeWorker[]) => workers.flatMap((w) => w.got.filter((m) => m.type === 'job'));
  let warn: ReturnType<typeof vi.spyOn>;
  beforeEach(() => void (warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)));
  afterEach(() => void vi.restoreAllMocks());

  it('renders on the card, with the workers for the exact 8 bits only, and says who made it', async () => {
    const { pool, workers } = await fakePool(2, 64);
    const engine = new PathTracerEngine(pool, source(() => scene()), true);
    const c = card({ pixels: 64 * 32 });
    engine.setGpu(c.lane('GPU'));
    engine.sync(exampleState(), null);
    const px = await engine.renderPixels({ ...size, maxSamples: 7, keepLinear: true });
    // How long the passes are depends on how fast the card was (a machine under load makes them short), not how many samples.
    expect([c.log.begun, c.log.ended, c.log.counts[0]]).toEqual([1, 1, 1]);
    expect(c.log.counts.reduce((a, b) => a + b, 0)).toBe(7);
    expect(jobs(workers)).toEqual([]);
    expect(px.gpu).toEqual({ name: 'Card' });
    expect(px.samples).toBe(7);
    expect(px.sum![0]).toBeCloseTo(0.25 * 7, 6);
    expect([...px.data]).toEqual([...exactBytes(new Float32Array(64 * 32 * 4).fill(0.25 * 7), 7, 0.5, 2)]);
  });

  // G20: the denoise of a Render is the card's too: with its session, the final preset, the samples it made; the workers do nothing.
  it('G20: denoises the render on the card, and hands back the one before when asked', async () => {
    const { pool, workers } = await fakePool(2, 64);
    const engine = new PathTracerEngine(pool, source(() => scene()), true);
    const c = card({ pixels: 64 * 32 });
    engine.setGpu(c.lane('GPU'));
    engine.sync(exampleState(), null);
    const advanced = { ...DEFAULT_ADVANCED, denoise: 'RENDER' as const, saveNoisy: true, denoiseStrength: 60 };
    const px = await engine.renderPixels({ ...size, maxSamples: 7, keepLinear: true, advanced, passes: ['albedo'] });
    expect([jobs(workers), workers.flatMap((w) => w.denoised)]).toEqual([[], []]);
    expect(px).toMatchObject({ gpu: { name: 'Card' }, denoised: true, samples: 7 });
    expect(c.log.denoised).toHaveLength(1);
    expect(c.log.denoised[0]).toMatchObject({ preset: 'FULL', samples: 7, strength: 0.6, glass: true, own: false });
    expect(c.log.denoised[0].counts).toBeUndefined();
    expect([px.sum![0], px.sum![3], px.noisy!.sum![0]]).toEqual([0.25 * 7 * 0.5, 0.25 * 7, 0.25 * 7]);
    // Only the passes asked for come back.
    expect(Object.keys(px.passes!).sort()).toEqual(['albedo', 'height', 'width']);
    // Finish by Noise: the card's sums are each block's own, and it is told how many samples each has.
    const noisy = card({ pixels: 64 * 32, noisy: true });
    engine.setGpu(noisy.lane('GPU'));
    const by = await engine.renderPixels({ ...size, maxSamples: 96, finishBy: 'NOISE', adaptive: { noiseThreshold: 0.02 }, advanced });
    expect(by.denoised).toBe(true);
    const counts = Array.from(noisy.log.denoised[0].counts!);
    expect([counts.length, Math.min(...counts), Math.max(...counts), noisy.log.denoised[0].samples]).toEqual([32, 16, 96, 96]);
    expect(jobs(workers)).toEqual([]);
  });

  it('G20: when the card cannot denoise the render, the workers do, of the card’s own image', async () => {
    const { pool, workers } = await fakePool(2, 64);
    const engine = new PathTracerEngine(pool, source(() => scene()), true);
    const c = card({ pixels: 64 * 32, denoiser: 'FAILS' });
    const lane = c.lane('GPU');
    engine.setGpu(lane);
    engine.sync(exampleState(), null);
    const advanced = { ...DEFAULT_ADVANCED, denoise: 'RENDER' as const };
    for (const gpuOnly of [false, true]) {
      engine.gpuOnly = gpuOnly;
      workers.forEach((w) => ((w.got.length = 0), (w.denoised.length = 0)));
      const px = await engine.renderPixels({ ...size, maxSamples: 7, keepLinear: true, advanced });
      expect(px).toMatchObject({ gpu: { name: 'Card' }, denoised: true, samples: 7 });
      expect([px.gpuWhy, lane.failure, c.log.begun]).toEqual([undefined, null, gpuOnly ? 2 : 1]);
      const guides = jobs(workers) as Extract<WorkerRequest, { type: 'job' }>[];
      expect(guides.length).toBeGreaterThan(0);
      expect(guides.every((j) => j.count === LIVE_ALBEDO_SAMPLES && j.passes === GUIDES)).toBe(true);
      expect(workers.flatMap((w) => w.denoised).every((m) => (m.preset ?? 'FULL') === 'FULL' && m.samples === 7)).toBe(true);
      expect(px.sum![0]).toBe(0.25 * 7 * 0.5);
    }
  });

  it('G20: a stop while the card denoises is a stop', async () => {
    const { pool, workers } = await fakePool(2, 64);
    const engine = new PathTracerEngine(pool, source(() => scene()), true);
    const c = card({ pixels: 64 * 32 });
    engine.setGpu(c.lane('GPU'));
    engine.sync(exampleState(), null);
    const abort = new AbortController();
    let go = () => undefined as void;
    c.log.hold = new Promise((r) => (go = r));
    const run = engine.renderPixels({ ...size, maxSamples: 2, advanced: { ...DEFAULT_ADVANCED, denoise: 'RENDER' as const }, signal: abort.signal });
    const seen = expect(run).rejects.toMatchObject({ name: 'AbortError' });
    while (c.log.counts.reduce((a, b) => a + b, 0) < 2) await new Promise((r) => setTimeout(r, 1));
    await new Promise((r) => setTimeout(r, 10));
    abort.abort();
    go();
    await seen;
    expect([c.log.denoised, jobs(workers), workers.flatMap((w) => w.denoised), c.log.ended]).toEqual([[], [], [], 1]);
  });

  // G14: Finish by Noise is the card's: the first round whole, then the blocks of each round, decided by the page's own port of the engine's decision.
  it('finishes by noise on the card, by blocks, as the workers would decide them', async () => {
    const { pool, workers } = await fakePool(2, 64);
    const engine = new PathTracerEngine(pool, source(() => scene()), true);
    const c = card({ pixels: 64 * 32, noisy: true });
    engine.setGpu(c.lane('GPU'));
    engine.sync(exampleState(), null);
    const progress: RenderProgress[] = [];
    const px = await engine.renderPixels({ ...size, maxSamples: 96, finishBy: 'NOISE', adaptive: { noiseThreshold: 0.02 }, keepLinear: true, onProgress: (p) => progress.push(p) });
    expect(jobs(workers)).toEqual([]);
    expect(px.gpu).toEqual({ name: 'Card' });
    // The first round: 16 samples of everyone, whole; then only the noisy blocks (the left quarter, 2 columns of the 8 x 4, and the column the 3 x 3 smoothing of the error reaches) get rounds, the cap is 96.
    expect(c.log.counts.reduce((a, b) => a + b, 0)).toBe(16);
    expect(c.log.blocks.length).toBeGreaterThan(0);
    for (const { work } of c.log.blocks) for (const w of work) expect([w.x < 24, w.first >= 16]).toEqual([true, true]);
    expect(c.log.blocks[0].iteration).toBe(16);
    expect(px.samples).toBe(96);
    const last = progress.filter((p) => p.adaptive).pop()!.adaptive!;
    expect([last.min, last.max]).toEqual([16, 96]);
    // The sums go on as the most samples' (every pixel rescaled), as the engine's frames do.
    expect(px.sum![0]).toBeCloseTo(0.25 * 96, 3);
    expect(px.sum![(40 + 8 * 64) * 4]).toBeCloseTo(0.25 * 96, 3);
  });

  // G14: the passes asked for are the card's: it is begun with them, the workers make only the denoiser's guides, and what it keeps is what the engine resolves.
  it('keeps the passes on the card', async () => {
    const { pool, workers } = await fakePool(2, 64);
    const engine = new PathTracerEngine(pool, source(() => scene()), true);
    const c = card({ pixels: 64 * 32 });
    engine.setGpu(c.lane('GPU'));
    engine.sync(exampleState(), null);
    const keys = ['albedo', 'alpha', 'normal', 'depth', 'partId', 'materialId', 'coc', 'shadow', 'reflection', 'light1', 'light4'] as const;
    const px = await engine.renderPixels({ ...size, maxSamples: 4, passes: [...keys] });
    expect(jobs(workers)).toEqual([]);
    expect(c.log.asked).toEqual([passMask([...keys])]);
    expect(px.gpu).toEqual({ name: 'Card' });
    const got = px.passes!;
    // The planes are those of the plan (render/gpu/passes.ts): the albedo's slot 1 over its 4 samples, the coverage in its w; the shadow's slot is 4 (its sum), the samples off the objects 5.
    expect([got.albedo![0], got.alpha![0]]).toEqual([1 / 4, 1 / 4]);
    expect(got.normal![0]).toBe(2);
    expect(got.depth![0]).toBe(2);
    expect(got.reflection![0]).toBeCloseTo(4 / 4, 6);
    expect(got.light1![0]).toBeCloseTo(6 / 4, 6);
    expect(got.light4![0]).toBeCloseTo(7 / 4, 6);
    expect(got.light2).toBeUndefined();
    // With Finish by Noise, the albedo and the coverage are those of the first round, the paths' those of every block's own samples.
    const noisy = card({ pixels: 64 * 32, noisy: true });
    engine.setGpu(noisy.lane('GPU'));
    const again = await engine.renderPixels({ ...size, maxSamples: 64, finishBy: 'NOISE', adaptive: { noiseThreshold: 0.02 }, passes: ['albedo', 'light1'] });
    expect(again.passes!.albedo![0]).toBeCloseTo(1 / 16, 6);
    // Its plan: the albedo's slot 1, the paths' slot 2 and the first light group's slot 3.
    expect(again.passes!.light1![0]).toBeCloseTo(3 / 64, 6);
    expect(again.passes!.light1![40 * 3 + 8 * 64 * 3]).toBeCloseTo(3 / 16, 6);
  });

  it.each([
    ['as it takes the scene', { begin: false }],
    ['on the way', { failAt: 2 }],
  ])('a card that fails %s leaves the whole render to the workers', async (_when, how) => {
    const { pool, workers } = await fakePool(2, 64);
    const engine = new PathTracerEngine(pool, source(() => scene()), true);
    const c = card({ pixels: 64 * 32, ...how });
    const lane = c.lane('GPU');
    engine.setGpu(lane);
    engine.sync(exampleState(), null);
    const px = await engine.renderPixels({ ...size, maxSamples: 7, keepLinear: true });
    expect(px.gpu).toBeUndefined();
    // Not a sample of the card's is in it.
    const ref = new Accumulator(64, 32);
    for (const t of ref.tiles) ref.add(t.index, 0, 7, sampleData(t, 0, 7, 64));
    expect(Array.from(px.sum!)).toEqual(Array.from(ref.sum));
    expect(lane.failed).not.toBeNull();
    expect(warn).toHaveBeenCalled();
    expect(jobs(workers).length).toBeGreaterThan(0);
    expect(c.log.ended).toBe(c.log.begun - ('begin' in how ? 1 : 0));
    // G18: the image says why.
    expect(px).toMatchObject({ gpuWhy: ['FAILED'], gpuFailure: lane.failure });
    // G18: the next Render is the card's to try (it was given up for the session); three failures in a row, and it is left alone for a while.
    for (const begun of [2, 3, 3]) {
      await engine.renderPixels({ ...size, maxSamples: 7 });
      expect(c.log.begun).toBe(begun);
    }
  });

  it('G18: a card that is lost on the way is waited for, and makes the render when it is back', async () => {
    const { pool, workers } = await fakePool(2, 64);
    const engine = new PathTracerEngine(pool, source(() => scene()), true);
    const [first, second] = [card({ pixels: 64 * 32, failAt: 2, loses: true }), card({ pixels: 64 * 32 })];
    engine.setGpu(first.lane('GPU'));
    engine.sync(exampleState(), null);
    engine.cardAgain = async () => (engine.setGpu(second.lane('GPU')), true);
    const px = await engine.renderPixels({ ...size, maxSamples: 7, keepLinear: true });
    expect(px.gpu).toEqual({ name: 'Card' });
    expect(px.gpuWhy).toBeUndefined();
    expect(px.sum![0]).toBeCloseTo(0.25 * 7, 6);
    expect([first.log.ended, second.log.begun, second.log.ended]).toEqual([1, 1, 1]);
    expect(jobs(workers)).toEqual([]);
    // One that does not come back, or is lost again, leaves the render to the workers.
    for (const again of [false, true]) {
      engine.setGpu(card({ pixels: 64 * 32, failAt: 1, loses: true }).lane('GPU'));
      engine.cardAgain = async () => (again && engine.setGpu(card({ pixels: 64 * 32, failAt: 1, loses: true }).lane('GPU')), again);
      const cpu = await engine.renderPixels({ ...size, maxSamples: 7 });
      expect([again, cpu.gpu, cpu.gpuWhy, cpu.samples]).toEqual([again, undefined, ['FAILED'], 7]);
    }
    // A stop while it waits is a stop.
    const abort = new AbortController();
    engine.setGpu(card({ pixels: 64 * 32, failAt: 1, loses: true }).lane('GPU'));
    engine.cardAgain = async () => (abort.abort(), true);
    await expect(engine.renderPixels({ ...size, maxSamples: 7, signal: abort.signal })).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('G18: an error of the page beside the card is not the card’s', async () => {
    const { pool } = await fakePool(1, 64);
    const engine = new PathTracerEngine(pool, source(() => scene()), true);
    const c = card({ pixels: 64 * 32 });
    const lane = c.lane('GPU');
    engine.setGpu(lane);
    engine.sync(exampleState(), null);
    pool.tonemap = async () => Promise.reject(new RangeError('Array buffer allocation failed'));
    await expect(engine.renderPixels({ ...size, maxSamples: 2 })).rejects.toThrow('allocation failed');
    expect([lane.failed, engine.gpuDown, c.log.ended]).toEqual([null, false, 1]);
  });

  it.each(['NONE', 'NOT_WITH_THE_SCENE'] as const)('G18: an image the card has no room for (%s) is the CPU’s, and the next one the card’s', async (room) => {
    const { pool, workers } = await fakePool(1, 64);
    const engine = new PathTracerEngine(pool, source(() => scene()), true);
    const c = card({ pixels: 64 * 32, room });
    const lane = c.lane('GPU');
    engine.setGpu(lane);
    engine.sync(exampleState(), null);
    const px = await engine.renderPixels({ ...size, maxSamples: 3 });
    expect([px.gpu, px.gpuWhy, px.gpuFailure, lane.failed]).toEqual([undefined, ['TOO_LARGE'], undefined, null]);
    expect(jobs(workers).length).toBeGreaterThan(0);
    // It is known from then on, without trying again; and with another engine to fall back on, it is that one's.
    expect(engine.renderReasons({ ...size, maxSamples: 3 })).toEqual(['TOO_LARGE']);
    expect(c.log.begun).toBe(room === 'NONE' ? 0 : 1);
    // A smaller one is the card's to make (nothing failed).
    if (room === 'NOT_WITH_THE_SCENE') expect(engine.renderReasons({ ...size, width: 32, maxSamples: 3 })).toEqual([]);
  });

  it('with another engine to fall back on, a card that fails throws', async () => {
    for (const how of [{ begin: false }, { failAt: 1 }]) {
      const { pool, workers } = await fakePool(1, 64);
      const engine = new PathTracerEngine(pool, source(() => scene()), true);
      engine.gpuOnly = true;
      engine.setGpu(card({ pixels: 64 * 32, ...how }).lane('GPU'));
      engine.sync(exampleState(), null);
      await expect(engine.renderPixels({ ...size, maxSamples: 3 })).rejects.toThrow();
      expect(engine.gpuDown).toBe(true);
      expect(jobs(workers)).toEqual([]);
    }
  });

  it('makes passes as long as the card allows, not of 16 samples, and stops at the budget', async () => {
    expect([gpuPassCap(0, 250), gpuPassCap(0.1, 250), gpuPassCap(1, 250), gpuPassCap(500, 250), gpuPassCap(1e-6, 250)]).toEqual([16, 2500, 250, 1, 4096]);
    const { pool } = await fakePool(1, 64);
    const engine = new PathTracerEngine(pool, source(() => scene()), true);
    const c = card({ pixels: 64 * 32 });
    engine.setGpu(c.lane('GPU'));
    engine.sync(exampleState(), null);
    const px = await engine.renderPixels({ ...size, maxSamples: 5000 });
    expect(px.samples).toBe(5000);
    expect(c.log.counts.reduce((a, b) => a + b, 0)).toBe(5000);
    expect(Math.max(...c.log.counts)).toBeGreaterThan(MAX_PASS_SAMPLES);
  });

  it('a stop is a stop, not a failure of the card', async () => {
    const { pool, workers } = await fakePool(1, 64);
    const engine = new PathTracerEngine(pool, source(() => scene()), true);
    const c = card({ pixels: 64 * 32 });
    engine.setGpu(c.lane('GPU'));
    engine.sync(exampleState(), null);
    const abort = new AbortController();
    const run = engine.renderPixels({ ...size, maxSamples: 10000, signal: abort.signal });
    setTimeout(() => abort.abort(), 15);
    await expect(run).rejects.toMatchObject({ name: 'AbortError' });
    expect(engine.gpuDown).toBe(false);
    expect(c.log.ended).toBe(1);
    expect(jobs(workers)).toEqual([]);
  });

  it('leaves to the workers what is not the card’s: the scene, the CPU chosen (not the passes nor Finish by Noise: G14)', async () => {
    const glass = () => scene({ materials: GPU_CASES.plastics().materials.map((m) => ({ ...m, transmission: 1 })) });
    const wax = () => scene({ materials: GPU_CASES.plastics().materials.map((m) => ({ ...m, transmission: 1, scatterMm: 2 })) });
    const dust = () => scene({ effects: [{}] });
    const round = () => scene({ materials: GPU_CASES.plastics().materials.map((m) => ({ ...m, bevelMm: 0.3 })) });
    const cases: [DeviceChoice, () => GpuScene, object, string[]][] = [
      ['CPU', () => scene(), {}, ['NO_GPU']],
      ['GPU', dust, {}, ['EFFECTS']],
      // G9: a wax is the card's.
      ['AUTO', wax, {}, []],
      // G6: a glass is the card's.
      ['AUTO', glass, {}, []],
      // G3: a rounded edge is the card's too.
      ['AUTO', round, {}, []],
      // G14: the passes and Finish by Noise are the card's too.
      ['GPU', () => scene(), { passes: ['albedo', 'normal', 'shadow', 'light1'] }, []],
      ['GPU', () => scene(), { adaptive: { noiseThreshold: 0.05 } }, []],
      ['AUTO', () => scene(), {}, []],
      ['GPU', round, {}, []],
    ];
    for (const [choice, make, ask, why] of cases) {
      const { pool } = await fakePool(1, 64);
      const engine = new PathTracerEngine(pool, source(make), true);
      engine.setGpu(card({ pixels: 64 * 32 }).lane(choice));
      engine.sync(exampleState(), null);
      expect([choice, why, engine.renderReasons({ ...size, maxSamples: 1, ...ask })]).toEqual([choice, why, why]);
    }
  });

  describe('in the viewport', () => {
    /** The viewport once `until` says what is awaited has come (never after a fixed time: the machine may be busy). */
    async function viewport(c: ReturnType<typeof card>, choice: DeviceChoice, until: (st: EngineStatus, workers: FakeWorker[]) => boolean, make: () => GpuScene = () => scene(), before: (engine: PathTracerEngine) => void = () => undefined) {
      const dom = installDom();
      const { pool, workers } = await fakePool(2, 64);
      workers.forEach((w) => (w.delay = 1));
      const engine = new PathTracerEngine(pool, source(make), true);
      engine.setViewportLimit({ by: 'SAMPLES', samples: 100000, seconds: 120 });
      engine.setGpu(c.lane(choice));
      before(engine);
      engine.mount(dom.canvas as unknown as HTMLCanvasElement);
      engine.sync(exampleState(), null);
      engine.resize(64, 32, 1);
      engine.setActive(true);
      const wait = async (for_: typeof until) => {
        for (const end = Date.now() + 20000; Date.now() < end && !for_(engine.status(), workers); ) {
          engine.frame();
          await new Promise((r) => setTimeout(r, 4));
        }
        return engine.status();
      };
      const st = await wait(until);
      const live = engine;
      return { st, engine, wait, workers, stop: () => (live.setActive(false), dom.restore()) };
    }

    it('G20: accumulates on the card and denoises there, after each pass; the workers do nothing', async () => {
      const c = card({ pixels: 64 * 32 });
      const v = await viewport(c, 'GPU', (st) => st.denoised === true && (st.liveDenoise?.images ?? 0) > 2);
      expect(v.st.gpu).toEqual({ name: 'Card' });
      expect([jobs(v.workers), v.workers.flatMap((w) => w.denoised)]).toEqual([[], []]);
      // Each of the newest pass, with the view's own session, the viewport's preset, the project's strength and its guides through glass.
      const asked = c.log.denoised;
      expect(asked.length).toBeGreaterThan(2);
      const passes = c.log.counts.map((_, k) => c.log.counts.slice(0, k + 1).reduce((a, n) => a + n, 0));
      for (const ask of asked) {
        expect(ask).toMatchObject({ preset: 'VIEWPORT', strength: 1, glass: true, own: false });
        expect([ask.image, ask.counts, passes.includes(ask.samples)]).toEqual([undefined, undefined, true]);
      }
      expect(c.log.begun).toBe(1);
      v.stop();
    });

    it('G20: turned on when the view is over, or with another strength, it is denoised at once, with no sample made again', async () => {
      const c = card({ pixels: 64 * 32 });
      const on = exampleState();
      const patch = (p: object) => ({ ...on, render: { ...on.render, advanced: { ...on.render.advanced, ...p } } });
      const off = patch({ denoise: 'OFF' });
      const v = await viewport(c, 'GPU', (st) => st.converged === true, undefined, (engine) => {
        engine.setViewportLimit({ by: 'SAMPLES', samples: 20, seconds: 120 });
        const sync = engine.sync.bind(engine);
        engine.sync = () => ((engine.sync = sync), sync(off, null));
      });
      expect([v.st.converged, v.st.denoised, c.log.denoised.length, c.log.begun]).toEqual([true, undefined, 0, 1]);
      const made = c.log.counts.length;
      v.engine.sync(on, off);
      const st = await v.wait((s) => s.denoised === true);
      expect(st).toMatchObject({ denoised: true, samples: 20, converged: true });
      // A session of its own, given the image from here, and freed.
      expect(c.log.denoised).toHaveLength(1);
      expect(c.log.denoised[0]).toMatchObject({ own: true, samples: 20, strength: 1 });
      expect(c.log.denoised[0].image!.sum[0]).toBeCloseTo(0.25 * 20, 5);
      expect([c.log.begun, c.log.ended, c.log.counts.length, jobs(v.workers)]).toEqual([2, 2, made, []]);
      v.stop();
    });

    it('G20: when the card cannot denoise, the workers do: the view goes on being the card’s', async () => {
      const c = card({ pixels: 64 * 32, denoiser: 'FAILS' });
      const v = await viewport(c, 'GPU', (st) => st.denoised === true && st.samples > 1);
      expect(v.st).toMatchObject({ denoised: true, gpu: { name: 'Card' } });
      expect([v.st.gpuWhy, v.engine.gpuFailure, v.engine.gpuDown]).toEqual([undefined, null, false]);
      // Asked once, and not again in this view; the workers make the guides, once, and no sample of the image.
      expect(c.log.denoised).toHaveLength(1);
      const guides = jobs(v.workers) as Extract<WorkerRequest, { type: 'job' }>[];
      expect(guides).toHaveLength(2);
      expect(guides.every((j) => j.first === 0 && j.count === LIVE_ALBEDO_SAMPLES && j.passes === GUIDES)).toBe(true);
      expect(v.workers.flatMap((w) => w.denoised).every((m) => m.preset === 'VIEWPORT')).toBe(true);
      expect(c.log.begun).toBe(1);
      v.stop();
    });

    it('G20: while the denoiser’s shaders are not there the samples are shown as they come, and the end waits for them', async () => {
      const c = card({ pixels: 64 * 32, denoiser: 'LATE' });
      const v = await viewport(c, 'GPU', (st) => st.converged === true && st.denoised === true, undefined, (engine) => engine.setViewportLimit({ by: 'SAMPLES', samples: 20, seconds: 120 }));
      expect(v.st).toMatchObject({ converged: true, denoised: true, samples: 20 });
      expect(c.log.denoised.map((d) => [d.samples, d.own])).toEqual([[20, false]]);
      expect(jobs(v.workers)).toEqual([]);
      v.stop();
    });

    it.each([false, true])('G20: a view a Render paused does not ask the card for its denoise again and again (the card gone: %s)', async (gone) => {
      const c = card({ pixels: 64 * 32 });
      const on = exampleState();
      const v = await viewport(c, 'GPU', (st) => st.denoised === true && st.samples > 1);
      v.engine.setWhileRender('PAUSE');
      // The Render waits at its own denoise.
      let go = () => undefined as void;
      c.log.hold = new Promise((r) => (go = r));
      const run = v.engine.renderPixels({ ...size, maxSamples: 2, advanced: { ...DEFAULT_ADVANCED, denoise: 'RENDER' as const } });
      for (const end = Date.now() + 5000; Date.now() < end && c.log.begun < 2; ) await new Promise((r) => setTimeout(r, 2));
      await new Promise((r) => setTimeout(r, 30));
      const begun = c.log.begun;
      expect(begun).toBe(2);
      c.log.gone = gone;
      const at = (n: number) => ({ ...on, render: { ...on.render, advanced: { ...on.render.advanced, denoiseStrength: n } } });
      v.engine.sync(at(40), on);
      await new Promise((r) => setTimeout(r, 60));
      expect(c.log.begun).toBe(begun);
      c.log.gone = false;
      c.log.hold = null;
      go();
      expect((await run).denoised).toBe(true);
      // The view goes on after it, and is denoised with the new strength.
      await v.wait(() => c.log.denoised.some((d) => d.preset === 'VIEWPORT' && d.strength === 0.4));
      expect(c.log.denoised.some((d) => d.preset === 'VIEWPORT' && d.strength === 0.4)).toBe(true);
      v.stop();
    });

    it('G20: the image given back to the card has the samples it is said to have, though a pass came as the view was to start over', async () => {
      const c = card({ pixels: 64 * 32, denoiser: 'LATE' });
      const v = await viewport(c, 'GPU', (st) => st.samples > 1);
      const passes = c.log.counts.length;
      v.engine.beginGesture();
      v.engine.endGesture();
      // (No frame meanwhile: the pass on its way comes before the view looks at what changed.)
      await new Promise((r) => setTimeout(r, 60));
      expect(c.log.counts.length).toBeGreaterThan(passes);
      for (const d of c.log.denoised) if (d.image) expect(d.image.sum[0]).toBeCloseTo(0.25 * d.samples, 4);
      v.stop();
    });

    it('G20: a denoise of a strength that changed meanwhile is not shown, and another is made', async () => {
      const c = card({ pixels: 64 * 32 });
      const on = exampleState();
      const v = await viewport(c, 'GPU', (st) => st.converged === true && st.denoised === true, undefined, (engine) => engine.setViewportLimit({ by: 'SAMPLES', samples: 20, seconds: 120 }));
      const of = (n: number) => ({ ...on, render: { ...on.render, advanced: { ...on.render.advanced, denoiseStrength: n } } });
      // The card's answers wait while the slider goes 50, 40.
      let go = () => undefined as void;
      c.log.hold = new Promise((r) => (go = r));
      const before = c.log.denoised.length;
      v.engine.sync(of(50), on);
      await new Promise((r) => setTimeout(r, 20));
      v.engine.sync(of(40), of(50));
      go();
      c.log.hold = null;
      await v.wait(() => c.log.denoised.slice(before).some((d) => d.strength === 0.4));
      const st = await v.wait((s) => s.denoised === true);
      expect(st.denoised).toBe(true);
      expect(c.log.denoised.slice(before).map((d) => d.strength)).toEqual([0.4]);
      v.stop();
    });

    it('goes on with the workers when the card fails, and says why', async () => {
      for (const how of [{ begin: false }, { failAt: 2 }]) {
        const v = await viewport(card({ pixels: 64 * 32, ...how }), 'GPU', (st) => st.gpuWhy !== undefined && st.samples > 0);
        expect(v.st.gpu).toBeUndefined();
        expect(v.st.gpuWhy).toEqual(['FAILED']);
        expect(v.st.samples).toBeGreaterThan(0);
        expect(jobs(v.workers).length).toBeGreaterThan(0);
        v.stop();
      }
    });

    it('G18: an error of the page is the view’s, and the next view is the card’s again', async () => {
      const c = card({ pixels: 64 * 32 });
      const v = await viewport(c, 'GPU', (st) => st.issue?.kind === 'FAILED', undefined, (engine) => {
        const { watchdog } = engine as unknown as { watchdog: { progressed: () => void } };
        const real = watchdog.progressed.bind(watchdog);
        watchdog.progressed = () => {
          watchdog.progressed = real;
          throw new RangeError('Array buffer allocation failed');
        };
      });
      expect(v.st.issue).toEqual({ kind: 'FAILED', detail: 'Array buffer allocation failed' });
      expect([v.engine.gpuFailure, v.engine.gpuDown, c.log.ended]).toEqual([null, false, c.log.begun]);
      // Another view: the card makes it.
      v.engine.resize(64, 31, 1);
      v.engine.resize(64, 32, 1);
      const st = await v.wait((s) => s.issue === undefined && s.samples > 1);
      expect([st.gpu, st.gpuWhy, jobs(v.workers).filter((j) => (j as { count: number }).count !== LIVE_ALBEDO_SAMPLES)]).toEqual([{ name: 'Card' }, undefined, []]);
      v.stop();
    });

    it('G18: a view the card has no room for is the workers’, and says that, not that the card failed', async () => {
      const c = card({ pixels: 64 * 32, room: 'NOT_WITH_THE_SCENE' });
      const v = await viewport(c, 'GPU', (st) => st.samples > 1);
      expect([v.st.gpu, v.st.gpuWhy, v.engine.gpuFailure]).toEqual([undefined, ['TOO_LARGE'], null]);
      expect(jobs(v.workers).length).toBeGreaterThan(0);
      v.stop();
    });

    it('a scene that is not the card’s is the workers’, with its reason', async () => {
      const c = card({ pixels: 64 * 32 });
      const v = await viewport(c, 'GPU', (st) => st.samples > 0, () => scene({ materials: GPU_CASES.plastics().materials, section: { normal: [0, 0, 1], distance: 10, cap: true } }));
      expect(c.log.begun).toBe(0);
      expect(v.st.gpuWhy).toEqual(['SECTION']);
      expect(v.st.samples).toBeGreaterThan(0);
      v.stop();
    });
  });
});
