// G18: the graphics card is not given up for the session. Who keeps it (render/gpu/keeper.ts) with a clock of the test's: a card that was lost,
// one that was not there yet, one whose opening does not answer; when a card that failed is tried again (render/gpu/choice.ts `GpuLane`); and what
// the person is told of who rendered, for every reason there is.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GPU_REASONS, GpuLane } from '../src/render/gpu/choice';
import { CardKeeper, LOSSES_MS, LOST_AGAIN_MS, MOST_LOSSES, NONE_AGAIN_MS, OPEN_MOST_MS } from '../src/render/gpu/keeper';
import { gpuLog, keepGpuLog } from '../src/render/gpu/log';
import type { GpuScene } from '../src/render/gpu/scene';
import { GpuTracer } from '../src/render/gpu/tracer';
import { NativeClient, type NativeInfo } from '../src/io/native';
import type { ResultMeta } from '../src/core/results';
import { madeByName, madeByWhy } from '../src/ui/made-by';
import { resultData } from '../src/ui/panels/results-viewer';
import { gpuNote } from '../src/ui/panels/viewport-overlays';
import { getLang, setLang } from '../src/ui/strings';
import { GPU_CASES } from './browser/gpu-scene';

const lang = getLang();
let warn: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  vi.spyOn(console, 'info').mockImplementation(() => undefined);
});
afterEach(() => {
  setLang(lang);
  keepGpuLog(null);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** What is waiting on promises runs. */
const settle = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};

class FakeCard {
  lost = false;
  onLost: ((message: string) => void) | null = null;
  disposed = false;
  constructor(readonly name: string) {}
  lose(message = 'reset') {
    this.lost = true;
    this.onLost?.(message);
  }
  dispose() {
    this.disposed = true;
  }
}

/** A keeper whose cards and clock are the test's: `next` says what each opening gives. */
function kept(next: () => FakeCard | null | Promise<FakeCard | null>) {
  let now = 0;
  const timers: { at: number; fn: () => void }[] = [];
  const log = { opened: 0, changed: [] as (string | null)[] };
  const state = { possible: true, wanted: true };
  const keeper = new CardKeeper<FakeCard>({
    open: async () => (log.opened++, next()),
    possible: () => state.possible,
    wanted: () => state.wanted,
    changed: (c) => void log.changed.push(c?.name ?? null),
    now: () => now,
    later: (fn, ms) => void timers.push({ at: now + ms, fn }),
  });
  const pass = async (ms: number) => {
    const end = now + ms;
    for (;;) {
      await settle();
      const due = timers.filter((t) => t.at <= end).sort((a, b) => a.at - b.at)[0];
      if (!due) break;
      now = due.at;
      timers.splice(timers.indexOf(due), 1);
      due.fn();
    }
    now = end;
    await settle();
  };
  return { keeper, log, state, pass };
}

describe('G18: the keeper of the card', () => {
  it('opens it once for however many ask, and hands out the same', async () => {
    const one = new FakeCard('one');
    const k = kept(() => one);
    expect(k.keeper.current).toBeNull();
    expect(await Promise.all([k.keeper.card(), k.keeper.card()])).toEqual([one, one]);
    expect(await k.keeper.card()).toBe(one);
    expect(k.keeper.current).toBe(one);
    expect(k.log).toEqual({ opened: 1, changed: ['one'] });
  });

  it('opens a card that was lost again, and tells who waits for it', async () => {
    const cards = [new FakeCard('one'), new FakeCard('two')];
    const k = kept(() => cards[k.log.opened - 1]!);
    await k.keeper.card();
    cards[0]!.lose();
    expect(k.keeper.current).toBeNull();
    const back = k.keeper.back(15_000);
    await k.pass(LOST_AGAIN_MS - 1);
    expect(k.log.opened).toBe(1);
    await k.pass(1);
    expect(await back).toBe(cards[1]);
    expect(k.log).toEqual({ opened: 2, changed: ['one', null, 'two'] });
  });

  it('goes on waiting for a card that was lost when the browser refuses it for a moment, up to its time', async () => {
    const [one, two] = [new FakeCard('one'), new FakeCard('two')];
    const k = kept(() => (k.log.opened === 1 ? one : k.log.opened === 2 ? null : two));
    await k.keeper.card();
    one.lose();
    const [short, long] = [k.keeper.back(LOST_AGAIN_MS + NONE_AGAIN_MS[0] - 1), k.keeper.back(15_000)];
    await k.pass(LOST_AGAIN_MS + NONE_AGAIN_MS[0]);
    expect([await short, await long]).toEqual([null, two]);
  });

  it('leaves one that is lost again and again alone for a while, not for the session', async () => {
    let last: FakeCard | null = null;
    const k = kept(() => (last = new FakeCard('card')));
    await k.keeper.card();
    for (let i = 0; i < MOST_LOSSES; i++) {
      last!.lose();
      await k.pass(LOST_AGAIN_MS);
      expect(k.keeper.current).toBe(last);
    }
    last!.lose();
    await k.pass(60_000);
    expect(k.keeper.current).toBeNull();
    // Nobody who asks makes it open before its time, and nobody waits for it.
    expect([await k.keeper.card(), await k.keeper.back(15_000)]).toEqual([null, null]);
    expect(k.log.opened).toBe(MOST_LOSSES + 1);
    await k.pass(LOSSES_MS);
    expect(k.keeper.current).toBe(last);
    expect(k.log.opened).toBe(MOST_LOSSES + 2);
  });

  it('asks again for a card that was not there, less and less often, and takes it when it comes', async () => {
    let there: FakeCard | null = null;
    const k = kept(() => there);
    expect(await k.keeper.card()).toBeNull();
    let opened = 1;
    for (const ms of [...NONE_AGAIN_MS, NONE_AGAIN_MS[NONE_AGAIN_MS.length - 1]!]) {
      await k.pass(ms - 1);
      expect(k.log.opened).toBe(opened);
      await k.pass(1);
      expect(k.log.opened).toBe(++opened);
    }
    there = new FakeCard('late');
    await k.pass(NONE_AGAIN_MS[NONE_AGAIN_MS.length - 1]!);
    expect(k.keeper.current).toBe(there);
    expect(k.log.changed[k.log.changed.length - 1]).toBe('late');
  });

  it('does not ask on its own without WebGPU, nor with the CPU chosen', async () => {
    const without = kept(() => null);
    without.state.possible = false;
    await without.keeper.card();
    await without.pass(3_600_000);
    expect(without.log.opened).toBe(1);
    const cpu = kept(() => null);
    await cpu.keeper.card();
    cpu.state.wanted = false;
    await cpu.pass(3_600_000);
    expect(cpu.log.opened).toBe(1);
    // Chosen again: whoever needs it asks.
    await cpu.keeper.card();
    expect(cpu.log.opened).toBe(2);
  });

  it('waits no longer than it is told for an opening that does not answer, and takes the card if it comes late', async () => {
    const answers: ((c: FakeCard | null) => void)[] = [];
    const k = kept(() => new Promise<FakeCard | null>((done) => answers.push(done)));
    const asked = k.keeper.card(1500);
    await k.pass(1500);
    expect(await asked).toBeNull();
    await k.pass(OPEN_MOST_MS - 1500 + NONE_AGAIN_MS[0]);
    // Asked again: the second opening gives a card, and the first one's, that comes after it, is not needed.
    expect(k.log.opened).toBe(2);
    const [first, second] = [new FakeCard('first'), new FakeCard('second')];
    answers[1]!(second);
    await settle();
    expect(k.keeper.current).toBe(second);
    answers[0]!(first);
    await settle();
    expect([k.keeper.current, first.disposed, second.disposed]).toEqual([second, true, false]);
  });

  it('takes a card that comes after its time when there is no other, and asks for no more', async () => {
    let answer: (c: FakeCard | null) => void = () => undefined;
    const k = kept(() => new Promise<FakeCard | null>((done) => (answer = done)));
    void k.keeper.card();
    await k.pass(OPEN_MOST_MS + 500);
    expect(k.log.changed).toEqual([null]);
    const late = new FakeCard('late');
    answer(late);
    await settle();
    expect([k.keeper.current, late.disposed, k.log.changed]).toEqual([late, false, [null, 'late']]);
    await k.pass(NONE_AGAIN_MS[0]);
    expect(k.log.opened).toBe(1);
  });
});

describe('G18: a card that failed', () => {
  const scene: GpuScene = GPU_CASES.plastics();
  const lane = (takes = (_pixels: number, _passes: number) => true) => {
    const clock = { now: 1000 };
    const l = new GpuLane({ lost: false, takes } as unknown as GpuTracer, 'GPU', () => clock.now);
    const failed = (meshKey?: string, render = false) => l.reasons(scene, { ...(meshKey !== undefined ? { meshKey } : {}), render }).includes('FAILED');
    return { l, clock, failed };
  };

  it('G17: is tried again with other parts, when it was the parts it could not take', () => {
    const { l, failed } = lane();
    l.fail(new Error('out of memory'), 'big');
    expect(failed('big')).toBe(true);
    expect(failed()).toBe(true);
    expect(failed('small')).toBe(false);
    expect(l.failed).toBeNull();
    // What it said stays, for who asks, until it makes an image.
    expect(l.failure).toBe('out of memory');
    // Three scenes that do not fit: there is no room at all.
    l.fail(new Error('out of memory'), 'a');
    l.fail(new Error('out of memory'), 'b');
    expect(failed('c')).toBe(true);
    expect(failed('c', true)).toBe(true);
  });

  it('is tried again after a while, longer each time, and at once for a Render', () => {
    const { l, clock, failed } = lane();
    l.fail(new Error('the graphics card returned an empty image'));
    // Another scene says nothing of a failure of the card's own.
    expect(failed('other')).toBe(true);
    expect(l.down).toBe(true);
    clock.now += 14_999;
    expect(failed('other')).toBe(true);
    clock.now += 1;
    expect(l.down).toBe(false);
    expect(failed('other')).toBe(false);
    l.fail(new Error('again'));
    expect(failed('other', true)).toBe(false);
    l.fail(new Error('and again'));
    // The third in a row: not even for a Render, and four times the wait of the first.
    expect(failed('other', true)).toBe(true);
    clock.now += 59_999;
    expect(failed('other')).toBe(true);
    clock.now += 1;
    expect(failed('other')).toBe(false);
    // Never longer than ten minutes, however many.
    for (let i = 0; i < 40; i++) l.fail(new Error('once more'));
    clock.now += 600_000;
    expect(failed('other')).toBe(false);
  });

  it('starts over once it makes an image', () => {
    const { l, clock, failed } = lane();
    for (let i = 0; i < 3; i++) l.fail(new Error('no'));
    clock.now += 60_000;
    expect(failed()).toBe(false);
    l.worked();
    expect([l.failed, l.failure]).toEqual([null, null]);
    l.fail(new Error('no'));
    expect(failed('x', true)).toBe(false);
  });

  it('is not one that has no room for an image: a smaller one is its', () => {
    const { l } = lane((pixels, passes) => pixels * (passes ? 2 : 1) <= 1000);
    const why = (pixels: number, passes = 0) => l.reasons(scene, { meshKey: 'k', pixels, passes });
    expect([why(1000), why(1001), why(600, 1), why(500, 1)]).toEqual([[], ['TOO_LARGE'], ['TOO_LARGE'], []]);
    // What only the scene beside it showed is remembered, for that image.
    l.tooLarge(scene, { meshKey: 'k', pixels: 800 });
    expect([why(800), why(799), l.failed]).toEqual([['TOO_LARGE'], [], null]);
  });
});

describe('G18: the tracer', () => {
  /** A device that counts its buffers and error scopes; `refuse`: the compiler refuses the first shader. */
  function fakeDevice(opts: { limit?: number; refuse?: boolean } = {}) {
    const live = { buffers: 0, scopes: 0, asked: 0 };
    const thing = () => (live.buffers++, { destroy: () => void live.buffers--, createView: () => ({}) });
    const device = {
      lost: new Promise(() => undefined),
      limits: { maxStorageBufferBindingSize: opts.limit ?? 1 << 26, maxBufferSize: opts.limit ?? 1 << 26 },
      queue: { writeBuffer: () => undefined, writeTexture: () => undefined },
      createBindGroupLayout: () => ({}),
      createPipelineLayout: () => ({}),
      createShaderModule: () => ({}),
      createBindGroup: () => ({}),
      createBuffer: thing,
      createTexture: thing,
      pushErrorScope: () => void live.scopes++,
      popErrorScope: async () => (live.scopes--, null),
      createComputePipelineAsync: async () => {
        if (++live.asked === 1 && opts.refuse) throw new Error('the compiler ran out of memory');
        return {};
      },
      destroy: () => undefined,
    };
    const limits = device.limits;
    vi.stubGlobal('navigator', { gpu: { requestAdapter: async () => ({ info: { description: 'Fake card' }, limits, requestDevice: async () => device }) } });
    return live;
  }
  const small = (patch: Partial<GpuScene['render']> = {}): GpuScene => {
    const s = GPU_CASES.plastics();
    return { ...s, render: { ...s.render, width: 8, height: 8, ...patch } };
  };

  it('asks for a shader that was refused again, and frees what it had put on the card', async () => {
    const live = fakeDevice({ refuse: true });
    const card = (await GpuTracer.open())!;
    await expect(card.begin(small(), 'k')).rejects.toThrow('ran out of memory');
    // The scene's parts stay for the next one; the render's own buffers do not.
    const parts = live.buffers;
    const session = await card.begin(small(), 'k');
    expect(live.asked).toBe(2);
    session.end();
    expect([live.buffers, live.scopes]).toEqual([parts, 0]);
  });

  it('knows the images it has room for, and says it of one it has not', async () => {
    fakeDevice({ limit: 1 << 20 });
    const card = (await GpuTracer.open())!;
    // 65 536 pixels of 16 bytes are the megabyte; the albedo's plane takes as much again.
    expect([card.takes(65_536, 0), card.takes(65_537, 0), card.takes(32_768, 1), card.takes(32_769, 1)]).toEqual([true, false, true, false]);
    await expect(card.begin(small({ width: 512, height: 512 }), 'k')).rejects.toThrow(/image and its passes need a buffer of 4 MB/);
  });

  it('frees everything, and closes its error scopes, when the scene cannot be laid out', async () => {
    const live = fakeDevice();
    const card = (await GpuTracer.open())!;
    (await card.begin(small(), 'k')).end();
    const parts = live.buffers;
    // The caustics' photons beside the image do not fit: known once the scene is packed.
    const s = small();
    const broken = { ...s, get camera(): GpuScene['camera'] { return live.scopes > 0 ? (() => { throw new Error('packed'); })() : s.camera; } } as GpuScene;
    await expect(card.begin(broken, 'k')).rejects.toThrow('packed');
    expect([live.buffers, live.scopes]).toEqual([parts, 0]);
  });

  it('says why there is no card', async () => {
    const lines: string[] = [];
    keepGpuLog((l) => lines.push(l));
    vi.stubGlobal('navigator', {});
    expect(await GpuTracer.open()).toBeNull();
    vi.stubGlobal('navigator', { gpu: { requestAdapter: async () => null } });
    expect(await GpuTracer.open()).toBeNull();
    vi.stubGlobal('navigator', { gpu: { requestAdapter: async () => ({ info: { isFallbackAdapter: true, description: 'Software' } }) } });
    expect(await GpuTracer.open()).toBeNull();
    expect(lines).toEqual(['no WebGPU', 'offers none', 'only its software one (Software)'].map((x) => expect.stringContaining(x)));
    fakeDevice();
    await GpuTracer.open();
    expect(lines[3]).toBe('gpu: the card is Fake card (buffers of 64 MB)');
  });
});

describe('G18: who rendered, in words', () => {
  it('has the words of every reason, in both languages', () => {
    for (const l of ['en', 'es'] as const) {
      setLang(l);
      for (const why of GPU_REASONS) {
        const said = [gpuNote({ gpuWhy: [why] }, 'GPU', 'Card'), madeByWhy({ why: [why] })];
        // (A key without its string comes out as the key.)
        for (const s of said) expect([l, why, /gpuWhy|undefined/.test(s)]).toEqual([l, why, false]);
        expect([l, why, said[0] !== '']).toEqual([l, why, why !== 'NO_GPU']);
        // A render does not wait for a shader on the CPU: only a view does.
        expect([l, why, said[1] !== '']).toEqual([l, why, why !== 'NO_GPU' && why !== 'COMPILING']);
      }
    }
  });

  it('is in a result’s data', () => {
    setLang('en');
    const meta = { width: 8, height: 8, dpi: 300, samples: 64, seconds: 2, camera: 'Camera 1' } as ResultMeta;
    expect(resultData(meta)).not.toMatch(/GPU|CPU/);
    expect(resultData({ ...meta, madeBy: { gpu: 'GeForce' } })).toMatch(/Camera 1 · GPU · GeForce$/);
    expect(resultData({ ...meta, madeBy: { why: ['CAUSTICS'] } })).toMatch(/Camera 1 · CPU$/);
    expect(madeByName({})).toBe('CPU');
    expect(madeByWhy({ why: ['CAUSTICS', 'MOTION'] })).toMatch(/^The CPU rendered it\. Not on the GPU yet: caustics together with [^;]+; motion blur/);
    expect(madeByWhy({ why: ['FAILED'], failure: 'out of memory' })).toBe('The CPU rendered it: the graphics card failed (out of memory)');
    expect([madeByWhy({ gpu: 'GeForce' }), madeByWhy({}), madeByWhy({ why: ['NO_GPU'] })]).toEqual(['', '', '']);
  });

  it('goes to the launcher’s log, a line at a time, and a launcher that does not answer stops nothing', async () => {
    const asked: { path: string; init: RequestInit }[] = [];
    const client = new NativeClient('tok', {} as NativeInfo, async (input, init) => {
      asked.push({ path: String(input), init: init! });
      throw new Error('gone');
    });
    keepGpuLog((line) => client.log(line));
    gpuLog('the card was lost', true);
    expect(warn).toHaveBeenCalledWith('gpu: the card was lost');
    client.log('x'.repeat(9000));
    await settle();
    expect(asked.map((a) => [a.path, a.init.method, String(a.init.body).length])).toEqual([['/api/log', 'POST', 22], ['/api/log', 'POST', 2000]]);
    expect(new Headers(asked[0]!.init.headers).get('X-Repackshot-Token')).toBe('tok');
  });
});
