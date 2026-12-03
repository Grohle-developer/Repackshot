// Focus stacking with the real engine (phase O5; rt.wasm in Node, tests/wasm-engine.ts): the whole path of a stack
// (core/focus-stack.ts, render/focus-stack.ts, core/stack-merge.ts) on the deep scene of tests/browser/stack-scene.ts.
//
//   - sharpness at the front, in the middle and at the back: one shot, the stack and an f/64 reference;
//   - what is out of the range keeps its blur;
//   - the halo at a depth step (a light card 160 mm in front of a dark one): the stated amount, against the reference,
//     for the merge by depth, for the same without the hold at the edges, and for the merge by contrast;
//   - the thin lens does not breathe; a traced lens does, and what the sensor's scale leaves of it.
//
// With REPACK_STACK_MEASURE=1 the scene is rendered at 480 × 300 and its pictures and numbers go to out/focus-stack.

import { mkdirSync, writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { activeCamera, cameraBasis, type CameraState } from '../src/core/camera';
import { blurCoordinates, defaultFocusStack, isStackPlan, shotState, stackPlan, type StackMergeKind, type StackPlan } from '../src/core/focus-stack';
import { dot, type Vec3 } from '../src/core/math';
import { passMask, type PassKey } from '../src/core/passes';
import { DEFAULT_ADVANCED } from '../src/core/render';
import { DepthMerge, focusMap } from '../src/core/stack-merge';
import type { ProjectState } from '../src/core/store';
import { newTracedLens } from '../src/core/traced-lens';
import { OPTICS_NEUTRAL } from '../src/core/optics';
import { encodePng } from '../src/io/image';
import { focusPickRsb, projectScene, writeRsb } from '../src/io/rsb';
import type { RenderOptions } from '../src/render/engine';
import { enginePick, hasFocusExports } from '../src/render/focus-pick';
import { breathingScale, renderStack, type ChiefRay } from '../src/render/focus-stack';
import type { RenderedPixels } from '../src/render/pathtracer';
import { exactBytes } from '../src/render/tiles';
import { stackScene } from './browser/stack-scene';
import { loadRt, renderWithPasses, RT_WASM, type Rt } from './wasm-engine';

const MEASURE = !!process.env.REPACK_STACK_MEASURE;
const W = MEASURE ? 480 : 240;
const H = MEASURE ? 300 : 150;
const SAMPLES = MEASURE ? 64 : 24;

/** What the page's tracer does for a render, in Node. */
function tracerOf(rt: Rt, calls: RenderOptions[] = []): (o: RenderOptions) => Promise<RenderedPixels> {
  return async (o) => {
    calls.push(o);
    const keys = (o.passes ?? []) as PassKey[];
    const { scene } = projectScene(o.state!, {
      width: o.width,
      height: o.height,
      maxSamples: o.maxSamples,
      maxSeconds: 0,
      maxDepth: 1,
      seed: o.advanced?.seed ?? 0,
      transparent: o.transparent,
      ...(keys.length ? { passes: keys } : {}),
      ...(o.camera ? { camera: o.camera } : {}),
      ...(o.sensorScale !== undefined ? { sensorScale: o.sensorScale } : {}),
    });
    const { image, passes } = renderWithPasses(rt, writeRsb(scene, { meshes: true }), o.width, o.height, o.maxSamples, passMask(keys));
    return { width: o.width, height: o.height, data: new Uint8ClampedArray(0), sum: image.sum, samples: o.maxSamples, seconds: 0, exposureEv: 0, tonemap: 0, ...(keys.length ? { passes } : {}) };
  };
}

const options = (width: number, height: number, camera: string, samples = SAMPLES): RenderOptions => ({ width, height, maxSamples: samples, maxSeconds: 0, finishBy: 'SAMPLES', transparent: false, camera, advanced: { ...DEFAULT_ADVANCED, denoise: 'OFF' } });
const planOf = (s: ProjectState, cam: CameraState, side: number): StackPlan => {
  const p = stackPlan(s, cam, side, null, true);
  if (!isStackPlan(p)) throw new Error(p);
  return p;
};
const withCamera = (s: ProjectState, patch: Partial<CameraState>): ProjectState => {
  const cam = activeCamera(s);
  return { ...s, camera: { ...s.camera, cameras: { ...s.camera.cameras, [cam.id]: { ...cam, ...patch } } } };
};
const luma = (a: Float32Array, i: number, k: number) => (0.2126 * a[i * 4] + 0.7152 * a[i * 4 + 1] + 0.0722 * a[i * 4 + 2]) * k;

/** The contrast of a region: the standard deviation of its luminance over its mean (a checker in focus is near 1). */
function contrast(sum: Float32Array, samples: number, w: number, r: { x0: number; x1: number; y0: number; y1: number }): number {
  let s = 0;
  let s2 = 0;
  let n = 0;
  for (let y = Math.round(r.y0); y < Math.round(r.y1); y++) {
    for (let x = Math.round(r.x0); x < Math.round(r.x1); x++) {
      const v = luma(sum, y * w + x, 1 / samples);
      s += v;
      s2 += v * v;
      n++;
    }
  }
  const mean = s / n;
  return Math.sqrt(Math.max(0, s2 / n - mean * mean)) / mean;
}

// The heart of each thing on the image, as fractions of it (the cards' middles, away from every edge).
const at = (x0: number, x1: number, y0: number, y1: number) => ({ x0: x0 * W, x1: x1 * W, y0: y0 * H, y1: y1 * H });
const REGIONS = { front: at(0.1, 0.32, 0.15, 0.52), middle: at(0.46, 0.58, 0.28, 0.58), back: at(0.7, 0.86, 0.25, 0.58), wall: at(0.94, 1, 0.05, 0.5) };
type Where = keyof typeof REGIONS;
const measure = (p: RenderedPixels) => Object.fromEntries((Object.keys(REGIONS) as Where[]).map((k) => [k, contrast(p.sum!, p.samples, W, REGIONS[k])])) as Record<Where, number>;

describe.skipIf(!RT_WASM)('a deep product at f/2.8 (rt.wasm)', () => {
  it(
    'the stack is as sharp as f/64 at the front, in the middle and at the back, where one shot is not; the wall behind keeps its blur',
    async () => {
      const rt = await loadRt();
      const s = stackScene(W, H);
      const cam = activeCamera(s);
      const plan = planOf(s, cam, W);
      // 490 to 670 mm, and the wall (a set's piece at 1400 mm) is not the product.
      expect([plan.near, plan.far].map((v) => Math.round(v))).toEqual([490, 670]);
      expect(plan.distances.length).toBe(MEASURE ? 11 : 6);
      const calls: RenderOptions[] = [];
      const render = tracerOf(rt, calls);
      const tone = () => ({ exposureEv: 0, tonemap: 0 });
      const stackOf = (merge: StackMergeKind) => renderStack({ state: s, camera: cam, plan, merge, options: options(W, H, cam.id), render, tone });
      const stack = await stackOf('DEPTH');
      // One sample for the guide with the exact passes, then the shots, each with its own focus and seed.
      expect(calls.map((c) => [c.maxSamples, c.passes?.join() ?? '', c.advanced?.seed])).toEqual([[1, 'depth', 0], ...plan.distances.map((_, i) => [SAMPLES, '', i])]);
      expect(calls.slice(1).map((c) => c.state!.camera.cameras[cam.id].focusDistance)).toEqual(plan.distances);
      const middle = (n: number) => render({ ...options(W, H, cam.id, n), state: shotState(s, cam.id, plan.distances[plan.distances.length >> 1]) });
      const one = await middle(SAMPLES);
      const ref = await render({ ...options(W, H, cam.id, 2 * SAMPLES), state: withCamera(s, { fstop: 64 }) });
      const m = { one: measure(one), stack: measure(stack), reference: measure(ref) };
      for (const where of ['front', 'middle', 'back'] as const) {
        expect(m.reference[where], `${where}: f/64`).toBeGreaterThan(0.5);
        expect(m.stack[where] / m.reference[where], `${where}: the stack`).toBeGreaterThan(0.9);
        expect(m.stack[where] / m.reference[where], `${where}: no more than there is`).toBeLessThan(1.05);
      }
      // One shot, focused in the middle, loses the front and the back.
      expect(m.one.middle / m.reference.middle).toBeGreaterThan(0.85);
      expect(m.one.front / m.reference.front).toBeLessThan(0.65);
      expect(m.one.back / m.reference.back).toBeLessThan(0.65);
      // Outside the range the lens's look: f/64 has the wall sharp, the stack has it as blurred as a shot of f/2.8.
      expect(m.reference.wall).toBeGreaterThan(0.5);
      expect(m.stack.wall).toBeLessThan(0.25 * m.reference.wall);
      if (!MEASURE) return;
      const byContrast = await stackOf('CONTRAST');
      mkdirSync('out/focus-stack', { recursive: true });
      const png = async (name: string, p: RenderedPixels) => writeFileSync(`out/focus-stack/${name}.png`, await encodePng({ width: W, height: H, data: exactBytes(p.sum!, p.samples, 0, 0) }));
      await png('one-shot', one);
      await png('stack', stack);
      await png('contrast', byContrast);
      await png('reference-f64', ref);
      // The error against the reference over the range's own pixels, away from the edges (its blur and its noise).
      const depth = calls[0] ? (await render({ ...options(W, H, cam.id, 1), state: s, passes: ['depth'] })).passes!.depth! : new Float32Array(0);
      const coord = blurCoordinates(cam, plan, depth, W, H);
      const held = focusMap(coord, W, H);
      const rms = (p: RenderedPixels, pick: (i: number) => boolean) => {
        let e = 0;
        let n = 0;
        for (let i = 0; i < W * H; i++) {
          if (!pick(i)) continue;
          e += (luma(p.sum!, i, 1 / p.samples) - luma(ref.sum!, i, 1 / ref.samples)) ** 2;
          n++;
        }
        return Math.sqrt(e / n);
      };
      const inside = (i: number) => coord[i] > -0.5 && coord[i] < plan.width + 0.5 && coord[i] - held[i] < 0.01;
      const edges = (i: number) => coord[i] > -0.5 && coord[i] < plan.width + 0.5 && coord[i] - held[i] > 0.5;
      const errors = Object.fromEntries(Object.entries({ one, stack, byContrast }).map(([k, p]) => [k, { inside: rms(p, inside), edges: rms(p, edges) }]));
      writeFileSync('out/focus-stack/sharpness.json', `${JSON.stringify({ width: W, height: H, samples: SAMPLES, plan, contrast: { ...m, byContrast: measure(byContrast) }, rmsAgainstReference: errors }, null, 1)}\n`);
    },
    600000,
  );

  it(
    'at a depth step the light that should not be there stays under 3 % of the step past the edge’s own pixels (40 % without the hold)',
    async () => {
      const rt = await loadRt();
      const w = 480;
      const h = 24;
      const s = stackScene(w, h, {}, true);
      const cam = activeCamera(s);
      const plan = planOf(s, cam, w);
      // 500 and 660 mm: the front card is a disc of 23 pixels when the back one is sharp. Its faces are larger than the frame.
      expect([plan.near, plan.far].map((v) => Math.round(v))).toEqual([500, 660]);
      expect(plan.width).toBeGreaterThan(22);
      const render = tracerOf(rt);
      const tone = () => ({ exposureEv: 0, tonemap: 0 });
      const shots: Float32Array[] = [];
      const n = 48;
      const stack = await renderStack({ state: s, camera: cam, plan, merge: 'DEPTH', options: options(w, h, cam.id, n), render, tone, onShot: async (_i, p) => void shots.push(p.sum!) });
      const byContrast = await renderStack({ state: s, camera: cam, plan, merge: 'CONTRAST', options: options(w, h, cam.id, n), render, tone });
      const ref = await render({ ...options(w, h, cam.id, 4 * n), state: withCamera(s, { fstop: 64 }) });
      const depth = (await render({ ...options(w, h, cam.id, 1), state: s, passes: ['depth'] })).passes!.depth!;
      const loose = new DepthMerge(focusMap(blurCoordinates(cam, plan, depth, w, h), w, h, Infinity), plan.at);
      shots.forEach((sum, i) => loose.add(i, sum, n));
      const column = (sum: Float32Array, k: number) =>
        Array.from({ length: w }, (_, x) => {
          let v = 0;
          for (let y = 0; y < h; y++) v += luma(sum, y * w + x, k);
          return v / h;
        });
      const r = column(ref.sum!, 1 / ref.samples);
      const step = r[w / 2 - 30] - r[w / 2 + 30];
      expect(step).toBeGreaterThan(0.5);
      const error = (sum: Float32Array, k: number) => column(sum, k).map((v, x) => (v - r[x]) / step);
      const e = { depth: error(stack.sum!, 1 / stack.samples), loose: error(loose.result(), 1), contrast: error(byContrast.sum!, 1 / byContrast.samples) };
      // The edge is at w / 2: its own two pixels on either side are the reconstruction's; past them, up to 30 pixels away.
      const worst = (v: number[]) => Math.max(...v.map((d, x) => (Math.abs(x + 0.5 - w / 2) < 2 || Math.abs(x - w / 2) > 30 ? 0 : Math.abs(d))));
      if (MEASURE) {
        mkdirSync('out/focus-stack', { recursive: true });
        writeFileSync('out/focus-stack/halo.json', `${JSON.stringify({ discPx: plan.width, shots: plan.distances.length, step, worst: { depth: worst(e.depth), noHold: worst(e.loose), contrast: worst(e.contrast) }, profile: Object.fromEntries(Object.entries(e).map(([k, v]) => [k, v.slice(w / 2 - 8, w / 2 + 16).map((d) => Math.round(d * 1000) / 1000)])) }, null, 1)}\n`);
      }
      expect(worst(e.depth)).toBeLessThan(0.03);
      expect(worst(e.loose)).toBeGreaterThan(0.25);
      expect(worst(e.contrast)).toBeGreaterThan(worst(e.depth));
      // The edge's own pixels: no more than 6 %.
      expect(Math.max(...e.depth.map(Math.abs))).toBeLessThan(0.07);
    },
    600000,
  );

  it('the shadow and the reflection (K8) come from every shot’s samples, not from the guide’s one', async () => {
    const rt = await loadRt();
    const [w, h] = [120, 16];
    const s = stackScene(w, h, {}, true);
    const cam = activeCamera(s);
    const plan = planOf(s, { ...cam, focusStack: { ...defaultFocusStack(cam), shots: 4 } }, w);
    const asked: { samples: number; passes: readonly string[] }[] = [];
    const render = tracerOf(rt);
    const r = await renderStack({
      state: s, camera: cam, plan, merge: 'DEPTH', tone: () => ({ exposureEv: 0, tonemap: 0 }),
      options: { ...options(w, h, cam.id, 4), passes: ['shadow', 'reflection', 'normal'] },
      render: async (o) => {
        asked.push({ samples: o.maxSamples, passes: o.passes ?? [] });
        return render(o);
      },
    });
    expect(asked[0]).toEqual({ samples: 1, passes: ['depth', 'normal'] });
    expect(asked.slice(1)).toEqual(Array(4).fill({ samples: 4, passes: ['shadow', 'reflection'] }));
    expect(r.passes!.shadow).toHaveLength(w * h);
    expect(r.passes!.reflection).toHaveLength(w * h * 3);
    for (const v of r.passes!.reflection!) if (!Number.isFinite(v)) throw new Error('not a number in the reflection');
  });

  it('the alpha pass is merged with the image, and a stack stopped on the way is what there is of it', async () => {
    const rt = await loadRt();
    const w = 120;
    const h = 16;
    const s = stackScene(w, h, {}, true);
    const cam = activeCamera(s);
    const plan = planOf(s, { ...cam, focusStack: { ...defaultFocusStack(cam), shots: 4 } }, w);
    expect(plan.distances).toHaveLength(4);
    const render = tracerOf(rt);
    const tone = () => ({ exposureEv: 0, tonemap: 0 });
    const job = { state: s, camera: cam, plan, merge: 'DEPTH' as const, tone };
    const whole = await renderStack({ ...job, options: { ...options(w, h, cam.id, 4), passes: ['alpha', 'normal'] }, render });
    expect(Object.keys(whole.passes!).sort()).toEqual(['alpha', 'depth', 'height', 'normal', 'width']);
    // The cards fill the frame: covered everywhere, whatever the mix of shots.
    expect(Math.min(...whole.passes!.alpha!)).toBeCloseTo(1, 5);
    expect(whole.partial).toBeUndefined();

    const abort = new AbortController();
    let n = 0;
    const stopping = async (o: RenderOptions) => {
      if (o.maxSamples > 1 && ++n === 3) {
        abort.abort();
        throw new DOMException('aborted', 'AbortError');
      }
      return render(o);
    };
    const seen: number[] = [];
    const part = await renderStack({ ...job, options: { ...options(w, h, cam.id, 4), signal: abort.signal, partialOnAbort: true }, render: stopping, onShot: async (i) => void seen.push(i) });
    expect([part.partial, part.samples, seen]).toEqual([true, 4, [0, 1]]);
    // Nothing is missing from it: the shots' shares still make a whole, the back card as the last shot had it.
    const mean = (p: RenderedPixels, x: number) => luma(p.sum!, 8 * w + x, 1 / p.samples);
    expect(Math.abs(mean(part, 100) - mean(whole, 100)) / mean(whole, 100)).toBeLessThan(0.2);
    // Without a shot done, or without being asked for the partial, the stop is a stop.
    n = 0;
    const again = new AbortController();
    const quick = async (o: RenderOptions) => {
      if (o.maxSamples > 1) {
        again.abort();
        throw new DOMException('aborted', 'AbortError');
      }
      return render(o);
    };
    await expect(renderStack({ ...job, options: { ...options(w, h, cam.id, 4), signal: again.signal, partialOnAbort: true }, render: quick })).rejects.toThrow('aborted');
  }, 120000);
});

describe.skipIf(!RT_WASM)('breathing (rt.wasm’s chief rays)', () => {
  const size = { width: 480, height: 300 };
  async function chiefs(): Promise<ChiefRay> {
    const rt = await loadRt();
    if (!hasFocusExports(rt)) throw new Error('an rt.wasm without rt_scene_pick');
    return (st, sensorScale, u, v) => enginePick(rt, focusPickRsb(st, { ...size, sensorScale, pose: null }), u, v)?.dir ?? null;
  }
  const POINTS = [0, 0.1, 0.25, 0.5, 0.75, 0.9, 1].flatMap((u) => [0, 0.2, 0.5, 0.8, 1].map((v) => [u, v] as const));
  /** The worst distance on the image, in pixels, between where two cameras see the same point of it. */
  const apart = (chief: ChiefRay, s: ProjectState, a: ProjectState, ka: number, b: ProjectState, kb: number) => {
    const cam = activeCamera(s);
    const { forward, right, up } = cameraBasis(cam.azimuth, cam.elevation);
    const px = (d: Vec3) => [dot(d, right), dot(d, up)].map((c) => ((c / dot(d, forward)) * cam.focalMm * size.width) / 36);
    let worst = 0;
    for (const [u, v] of POINTS) {
      const p = px(chief(a, ka, u, v)!);
      const q = px(chief(b, kb, u, v)!);
      worst = Math.max(worst, Math.hypot(p[0] - q[0], p[1] - q[1]));
    }
    return worst;
  };

  it('the thin lens, tilted and shifted too, sees the same points whatever its focus', async () => {
    const chief = await chiefs();
    for (const optics of [undefined, { ...OPTICS_NEUTRAL, tiltDeg: 8, tiltAxisDeg: 30, shiftXMm: 4, shiftYMm: -3 }]) {
      const s = withCamera(stackScene(size.width, size.height), { optics });
      const id = activeCamera(s).id;
      const [a, b] = [shotState(s, id, 490), shotState(s, id, 670)];
      expect(apart(chief, s, a, 1, b, 1)).toBeLessThan(0.01);
      expect(breathingScale(chief, s, a)).toBeCloseTo(1, 5);
    }
  });

  it('a traced lens breathes by pixels, and the scaled sensor leaves less than half a pixel of it', async () => {
    const chief = await chiefs();
    const report: Record<string, unknown> = {};
    for (const key of ['double_gauss_fast', 'telephoto_internal_focus', 'petzval_portrait']) {
      for (const shift of [0, 4]) {
        const s = withCamera(stackScene(size.width, size.height), { fstop: 2.8, optics: { ...OPTICS_NEUTRAL, shiftXMm: shift, traced: newTracedLens(key) } });
        const id = activeCamera(s).id;
        const shots = [490, 670].map((d) => shotState(s, id, d));
        const before = Math.max(...shots.map((x) => apart(chief, s, s, 1, x, 1)));
        const scales = shots.map((x) => breathingScale(chief, s, x));
        const after = Math.max(...shots.map((x, i) => apart(chief, s, s, 1, x, scales[i])));
        report[`${key}${shift ? ' shifted' : ''}`] = { beforePx: before, afterPx: after, scales };
        expect(after, key).toBeLessThan(0.5);
        if (key === 'double_gauss_fast') expect(before).toBeGreaterThan(3);
      }
    }
    if (MEASURE) {
      mkdirSync('out/focus-stack', { recursive: true });
      writeFileSync('out/focus-stack/breathing.json', `${JSON.stringify(report, null, 1)}\n`);
    }
  }, 120000);
});
