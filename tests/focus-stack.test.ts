// Focus stacking without the engine (phase O5): the shots' optics against the engine's circle of confusion, the range of
// the product clipped to the frame, the tilt, the ends that follow a point, the merge's arithmetic, what a project and a
// library item keep of it, undo, the inspector and the queue. The pictures are tests/focus-stack-engine.test.ts.

import { describe, expect, it } from 'vitest';
import { activeCamera, cameraBasis, cameraPosition, type CameraState } from '../src/core/camera';
import { focusDistanceFor } from '../src/core/focus';
import {
  blurCoordinates,
  blurPerDioptre,
  defaultFocusStack,
  focusStackOf,
  isStackPlan,
  MAX_STACK_SHOTS,
  normaliseFocusStack,
  productFocusRange,
  shotName,
  shotState,
  STACK_BLUR_PX,
  STACK_OVERLAP,
  stackPlan,
  type FocusStack,
  type StackPlan,
} from '../src/core/focus-stack';
import { cocDiameter, lensOf } from '../src/core/lens-coc';
import { add, scale, type Vec3 } from '../src/core/math';
import { NO_OUTPUTS } from '../src/core/outputs';
import { OPTICS_NEUTRAL } from '../src/core/optics';
import { ContrastMerge, DepthMerge, focusMap, pyramidDown, pyramidUp, shotWeight } from '../src/core/stack-merge';
import { createStore, reduce, type ProjectState } from '../src/core/store';
import { projectScene } from '../src/io/rsb';
import { loadProject, serializeProject } from '../src/io/project';
import { memoryResultsStore } from '../src/io/results';
import * as cmd from '../src/ui/commands';
import { resultData } from '../src/ui/panels/results-viewer';
import { statusTextOf } from '../src/ui/panels/queue';
import type { AppServices, FrameRequest, FrameResult } from '../src/ui/ports';
import type { Ctx } from '../src/ui/reactive';
import { queueSettled } from '../src/ui/render-queue';
import { armStackPick, finishStackPick, setStack, stackByHand, stackPlanText, toggleFocusStack } from '../src/ui/stack-commands';
import { createUiStore } from '../src/ui/ui-state';
import { stackScene } from './browser/stack-scene';
import { apply, exampleState, keyIds } from './helpers';

const plan = (s: ProjectState, cam: CameraState, side = 1920, stack: Partial<FocusStack> = {}): StackPlan => {
  const p = stackPlan(s, { ...cam, focusStack: { ...defaultFocusStack(cam), ...stack, on: true } }, side);
  if (!isStackPlan(p)) throw new Error(p);
  return p;
};
const manual = (near: number, far: number): Partial<FocusStack> => ({ range: 'MANUAL', near: { distance: near, point: null }, far: { distance: far, point: null } });

describe('the shots', () => {
  const s = stackScene(480, 300);
  const cam = activeCamera(s);

  it('the blur coordinate is the engine’s circle of confusion: a point seen by a shot is |X − X’| pixels wide', () => {
    const p = plan(s, cam, 1920, manual(400, 900));
    const k = blurPerDioptre(cam, 1920);
    expect(p.perInverse).toBe(k);
    const x = (d: number) => k * (1 / 400 - 1 / d);
    p.distances.forEach((u, i) => {
      expect(x(u)).toBeCloseTo(p.at[i], 6);
      for (const d of [300, 400, 517, 900, 2500]) expect(cocDiameter(lensOf({ ...cam, focusDistance: u }), d, 1920)).toBeCloseTo(Math.abs(x(d) - p.at[i]), 6);
    });
  });

  it('Automatic is the fewest shots whose sharp depths overlap, each in the middle of its share', () => {
    for (const [near, far, fstop, side] of [[400, 900, 2.8, 1920], [490, 670, 5.6, 4000], [95, 130, 8, 3000], [2000, 2100, 1.4, 1280]]) {
      const c = { ...cam, fstop };
      const p = plan(s, c, side, manual(near, far));
      const n = p.distances.length;
      const step = p.width / n;
      const most = 2 * STACK_BLUR_PX * (1 - STACK_OVERLAP);
      expect(n).toBe(Math.min(MAX_STACK_SHOTS, p.automatic));
      if (p.automatic <= MAX_STACK_SHOTS) {
        expect(step).toBeLessThanOrEqual(most + 1e-9);
        if (n > 1) expect(p.width / (n - 1)).toBeGreaterThan(most);
        expect(p.worstPx).toBeLessThanOrEqual(STACK_BLUR_PX);
      }
      p.at.forEach((x, i) => expect(x).toBeCloseTo((i + 0.5) * step, 9));
      // The whole range is within reach of a shot: the widest disc between its ends is what the plan says.
      let worst = 0;
      for (let i = 0; i <= 500; i++) {
        const d = near + ((far - near) * i) / 500;
        worst = Math.max(worst, Math.min(...p.distances.map((u) => cocDiameter(lensOf({ ...c, focusDistance: u }), d, side))));
      }
      expect(worst).toBeLessThanOrEqual(p.worstPx + 1e-6);
      expect(worst).toBeGreaterThan(p.worstPx * 0.9);
      // The sharp depth it tells of: the blur criterion at both its ends.
      for (const d of [p.sharp.from, p.sharp.to]) if (Number.isFinite(d)) expect(cocDiameter(lensOf({ ...c, focusDistance: p.sharp.at }), d, side)).toBeCloseTo(STACK_BLUR_PX, 6);
    }
  });

  it('a smaller aperture and a smaller image need fewer, one is enough when it covers the range, and a hundred are the most', () => {
    const n = (fstop: number, side: number, near = 490, far = 670) => plan(s, { ...cam, fstop }, side, manual(near, far)).distances.length;
    expect(n(2.8, 1920)).toBeGreaterThan(n(8, 1920));
    expect(n(2.8, 1920)).toBeGreaterThan(n(2.8, 960));
    expect(n(32, 480, 590, 610)).toBe(1);
    const p = plan(s, { ...cam, fstop: 1 }, 8192, manual(200, 5000));
    expect([p.distances.length, p.automatic > 100, p.worstPx > STACK_BLUR_PX]).toEqual([100, true, true]);
    expect(stackPlanText({ ...cam, fstop: 1 }, p, 8192)).toContain('would overlap');
  });

  it('by hand takes the number asked for, and From and To go either way round', () => {
    const a = plan(s, cam, 1920, { ...manual(490, 670), shots: 3 });
    expect(a.distances).toHaveLength(3);
    expect(a.worstPx).toBeCloseTo(a.width / 6, 9);
    expect(plan(s, cam, 1920, { ...manual(670, 490), shots: 3 })).toEqual(a);
    expect(a.distances).toEqual([...a.distances].sort((x, y) => x - y));
  });

  it('there is none switched off, without a lens, without an aperture or without a product in the frame', () => {
    const on = { ...defaultFocusStack(cam), on: true };
    expect(stackPlan(s, cam, 1920)).toBe('OFF');
    expect(stackPlan(s, { ...cam, focusStack: { ...on, on: false } }, 1920)).toBe('OFF');
    for (const projection of ['ORTHOGRAPHIC', 'EQUIRECTANGULAR', 'FISHEYE'] as const) expect(stackPlan(s, { ...cam, projection, focusStack: on }, 1920)).toBe('PROJECTION');
    expect(stackPlan(s, { ...cam, fstop: 0, focusStack: on }, 1920)).toBe('PINHOLE');
    expect(stackPlan(s, { ...cam, target: [5000, 0, 0], focusStack: on }, 1920)).toBe('EMPTY');
  });
});

describe('the product’s range', () => {
  it('is its nearest and farthest surface inside the frame: a face larger than the frame is cut by it', () => {
    const s = stackScene(480, 300);
    const cam = activeCamera(s);
    const r = productFocusRange(s, cam)!;
    expect([1 / r.near, 1 / r.far].map((v) => Math.round(v * 10) / 10)).toEqual([490, 670]);
    // The plain cards of the step, whose corners are all outside the frame.
    const step = stackScene(480, 60, {}, true);
    const q = productFocusRange(step, activeCamera(step))!;
    expect([1 / q.near, 1 / q.far].map((v) => Math.round(v * 10) / 10)).toEqual([500, 660]);
    // Through a longer lens the ramp's ends are cut off.
    const close = productFocusRange(s, { ...cam, focalMm: 600 })!;
    expect(1 / close.near).toBeGreaterThanOrEqual(499.9);
  });

  it('with a tilted lens it is the focus distances that put the product’s corners in focus, shifted frame included', () => {
    const s = stackScene(480, 300);
    const cam: CameraState = { ...activeCamera(s), optics: { ...OPTICS_NEUTRAL, tiltDeg: 6, tiltAxisDeg: 0 } };
    const r = productFocusRange(s, cam)!;
    const ds: number[] = [];
    const parts = Object.values(s.scene.nodes).filter((n) => n.mesh && !n.setPiece);
    expect(parts).toHaveLength(8);
    for (const n of parts) {
      const b = n.mesh!.bounds;
      for (let i = 0; i < 8; i++) {
        const d = focusDistanceFor(cam, [i & 1 ? b.max[0] : b.min[0], i & 2 ? b.max[1] : b.min[1], i & 4 ? b.max[2] : b.min[2]]);
        if (d !== null) ds.push(1 / d);
      }
    }
    expect(r.near).toBeLessThanOrEqual(Math.max(...ds) + 1e-9);
    expect(r.far).toBeGreaterThanOrEqual(Math.min(...ds) - 1e-9);
    expect(r.far).toBeLessThan(r.near);
  });

  it('a pixel’s coordinate is that of the focus that puts it in focus, by the hinge rule too', () => {
    const s = stackScene(48, 30);
    for (const optics of [undefined, { ...OPTICS_NEUTRAL, tiltDeg: 7, tiltAxisDeg: 25, shiftXMm: 3, shiftYMm: -2 }]) {
      const cam: CameraState = { ...activeCamera(s), optics };
      const p = plan(s, cam, 48, manual(400, 900));
      const { forward, right, up } = cameraBasis(cam.azimuth, cam.elevation);
      const depth = new Float32Array(48 * 30).map((_, i) => 450 + (i % 48) * 7);
      const x = blurCoordinates(cam, p, depth, 48, 30);
      for (const [px, py] of [[0, 0], [47, 0], [10, 22], [31, 29]]) {
        const i = py * 48 + px;
        // The point the pixel shows: rt-core optics, forward·f + right·(x + shift) + up·(y + shift).
        const sx = ((px + 0.5 - 24) * 36) / 48 + (optics?.shiftXMm ?? 0);
        const sy = ((15 - py - 0.5) * 36) / 48 + (optics?.shiftYMm ?? 0);
        const ray: Vec3 = add(add(forward, scale(right, sx / cam.focalMm)), scale(up, sy / cam.focalMm));
        const u = focusDistanceFor(cam, add(cameraPosition(cam), scale(ray, depth[i])))!;
        expect(x[i]).toBeCloseTo(p.perInverse * (1 / 400 - 1 / u), 2);
      }
      // The background is beyond the far end.
      expect(blurCoordinates(cam, p, new Float32Array(48 * 30).fill(Infinity), 48, 30)[700]).toBeGreaterThan(p.width);
    }
  });

  it('straight verticals: the shots are the camera’s distances, focused at the level camera’s', () => {
    const s0 = exampleState();
    const cam: CameraState = { ...activeCamera(s0), elevation: 20, straightVerticals: true, fstop: 2 };
    const s = apply(s0, { type: 'camera/set', id: cam.id, patch: cam });
    const p = plan(s, cam, 1920, manual(500, 700));
    expect([p.near, p.far].map((v) => Math.round(v))).toEqual([500, 700]);
    const u = projectScene(shotState(s, cam.id, p.distances[0]), { width: 64, height: 36, maxSamples: 1, maxSeconds: 0, camera: cam.id }).scene.camera.focusDist;
    expect(p.perInverse * (p.nearInverse - 1 / u)).toBeCloseTo(p.at[0], 4);
  });
});

describe('the merge', () => {
  it('a pixel’s shares of the shots are its neighbours’ in focus and add up to one', () => {
    const at = [1, 3, 6, 7];
    for (const t of [-4, 1, 1.5, 3, 4.2, 6.5, 7, 30]) {
      const w = at.map((_, i) => shotWeight(at, i, t));
      expect(w.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 12);
      expect(w.filter((x) => x > 0).length).toBeLessThanOrEqual(2);
      // The mix is in focus where the pixel is, inside the shots.
      if (t >= 1 && t <= 7) expect(w.reduce((a, b, i) => a + b * at[i], 0)).toBeCloseTo(t, 12);
    }
  });

  it('the focus is held back beside something nearer by two pixels of disc a pixel, and never beside something farther', () => {
    const w = 40;
    const coord = new Float32Array(w * 9).map((_, i) => (i % w < 10 ? 0 : 20));
    const held = focusMap(coord, w, 9, 2, 1.5);
    const row = Array.from(held.subarray(4 * w, 5 * w));
    row.forEach((v, x) => expect(v).toBeCloseTo(x < 10 ? 0 : Math.min(20, 2 * (x - 9) - 1.5), 5));
    // The disc of the nearer thing at the focus given never reaches the pixel.
    row.forEach((v, x) => x >= 10 && expect(v / 2).toBeLessThanOrEqual(x - 9));
    // A slope a lens can follow is left alone (a surface that recedes), and no hold is the depth as it is.
    const ramp = new Float32Array(w * 9).map((_, i) => (i % w) * 0.4);
    expect(Array.from(focusMap(ramp, w, 9))).toEqual(Array.from(ramp));
    expect(Array.from(focusMap(coord, w, 9, Infinity))).toEqual(Array.from(coord));
  });

  it('by depth it takes the sums as means, whatever each shot’s samples', () => {
    const m = new DepthMerge(new Float32Array([0, 1, 1.5, 9]), [1, 2]);
    m.add(0, new Float32Array(16).fill(8), 4); // 2 a pixel
    m.add(1, new Float32Array(16).fill(8), 1); // 8 a pixel
    expect(Array.from(m.result()).filter((_, i) => i % 4 === 0)).toEqual([2, 2, 5, 8]);
    expect(() => m.add(0, new Float32Array(4), 1)).toThrow(/in a stack of/);
    // Stopped after the first: what the second would have had is the first's.
    const part = new DepthMerge(new Float32Array([0, 1, 1.5, 9]), [1, 2]);
    part.add(0, new Float32Array(16).fill(8), 4);
    part.fill(1, new Float32Array(16).fill(8), 4);
    expect(Array.from(part.result())).toEqual(Array(16).fill(2));
  });

  it('the pyramid of one image gives it back, odd sizes too; of two it keeps the detail of each', () => {
    const w = 37;
    const h = 21;
    const image = new Float32Array(w * h * 4).map((_, i) => 0.5 + 0.4 * Math.sin(i * 12.9898) * Math.cos(i * 0.37));
    for (let i = 3; i < image.length; i += 4) image[i] = 1;
    const one = new ContrastMerge(w, h);
    one.add(0, image.map((v) => v * 3), 3);
    one.result().forEach((v, i) => Math.abs(v - image[i]) > 1e-5 && expect(v).toBeCloseTo(image[i], 5));
    // A constant goes down and up as it is.
    const flat = { w, h, data: new Float32Array(w * h * 4).fill(0.7) };
    const down = pyramidDown(flat);
    expect([down.w, down.h]).toEqual([19, 11]);
    pyramidUp(down, w, h).forEach((v) => Math.abs(v - 0.7) > 1e-6 && expect(v).toBeCloseTo(0.7, 6));
    // Left half detailed in one, right half in the other.
    const W = 64;
    const check = (x: number, y: number) => ((x >> 1) + (y >> 1)) & 1;
    const make = (sharp: (x: number) => boolean) => new Float32Array(W * W * 4).map((_, i) => (i % 4 === 3 ? 1 : sharp((i >> 2) % W) ? check((i >> 2) % W, Math.floor((i >> 2) / W)) : 0.5));
    const both = new ContrastMerge(W, W);
    both.add(0, make((x) => x < 32), 1);
    both.add(1, make((x) => x >= 32), 1);
    const out = both.result();
    let worst = 0;
    for (let y = 8; y < 56; y++) for (const x of [8, 12, 20, 44, 50, 55]) worst = Math.max(worst, Math.abs(out[(y * W + x) * 4] - check(x, y)));
    expect(worst).toBeLessThan(0.1);
  });
});

describe('what is kept', () => {
  const picked = (): { s: ProjectState; ids: Record<string, string> } => {
    const s = exampleState();
    const ids = keyIds(s);
    const cam = activeCamera(s);
    const stack: FocusStack = { ...defaultFocusStack(cam), on: true, range: 'MANUAL', near: { distance: 1, point: { node: ids.label, point: [0, 0, 0] } }, far: { distance: 900, point: null }, shots: 7, merge: 'CONTRAST', keepShots: true };
    return { s: apply(s, { type: 'camera/set', id: cam.id, patch: { focusStack: stack } }), ids };
  };

  it('a camera of before has none and renders as before: no field in the project, the same scene bytes', async () => {
    const s = exampleState();
    expect(Object.values(s.camera.cameras).some((c) => 'focusStack' in c)).toBe(false);
    const { state } = loadProject(await serializeProject(s).text());
    expect(Object.values(state.camera.cameras).some((c) => 'focusStack' in c)).toBe(false);
    expect(focusStackOf(activeCamera(s))).toMatchObject({ on: false, range: 'AUTO', shots: null, merge: 'DEPTH', keepShots: false });
    const view = { width: 64, height: 36, maxSamples: 1, maxSeconds: 0 };
    expect(projectScene(apply(s, { type: 'camera/set', id: 'cam1', patch: { focusStack: { ...focusStackOf(activeCamera(s)), on: true } } }), view).scene.camera).toEqual(projectScene(s, view).scene.camera);
    expect(projectScene(s, { ...view, sensorScale: 1.02 }).scene.camera.sensorMm).toBeCloseTo(36.72, 9);
  });

  it('a picked end follows its point, and keeps its last distance when its part goes; undo gives it back', () => {
    const { s, ids } = picked();
    const cam = activeCamera(s);
    const d = cam.focusStack!.near.distance;
    expect(d).toBeGreaterThan(100);
    const store = createStore(s);
    store.dispatch({ type: 'camera/set', id: cam.id, patch: { distance: cam.distance + 50 } });
    expect(activeCamera(store.get()).focusStack!.near.distance).toBeCloseTo(d + 50, 6);
    store.dispatch({ type: 'scene/delete', ids: [ids.label] });
    expect(activeCamera(store.get()).focusStack!.near).toEqual({ distance: expect.closeTo(d + 50, 6), point: null });
    store.undo();
    expect(activeCamera(store.get()).focusStack!.near.point?.node).toBe(ids.label);
  });

  it('a project keeps it; one that cannot be read is dropped or takes its defaults', async () => {
    const { s } = picked();
    const { state } = loadProject(await serializeProject(s).text());
    expect(activeCamera(state).focusStack).toEqual(activeCamera(s).focusStack);
    const cam = { focusDistance: 800 };
    expect(normaliseFocusStack('yes', cam)).toBeUndefined();
    expect(normaliseFocusStack({ on: 1, range: 'X', near: { distance: -5, point: { node: 3 } }, shots: 1e9, merge: 0 }, cam)).toEqual({ ...defaultFocusStack(cam), shots: MAX_STACK_SHOTS });
  });

  it('shots are named beside the image', () => {
    expect([shotName('a.b/Bottle_1.png', 0, 8), shotName('Bottle.exr', 11, 100), shotName('Bottle', 2, 5)]).toEqual(['a.b/Bottle_1_shot01.png', 'Bottle_shot012.exr', 'Bottle_shot03']);
  });
});

// ------------------------------------------------------------------ the interface

function makeCtx(state: ProjectState): { ctx: Ctx; requests: FrameRequest[]; saved: string[] } {
  const results = memoryResultsStore();
  const requests: FrameRequest[] = [];
  const saved: string[] = [];
  const services = {
    viewport: null,
    async renderFrame(req: FrameRequest): Promise<FrameResult> {
      requests.push(req);
      for (let i = 0; i < (req.stack?.plan.distances.length ?? 0); i++) {
        req.onProgress?.((i + 0.5) / req.stack!.plan.distances.length, 2, 0.1, undefined, i);
        if (req.stack!.keepShots) await req.stack!.onShot!(i, new Blob([new Uint8Array(3)]));
      }
      return { file: new Blob([new Uint8Array(10)]), display: null, width: req.width, height: req.height, samples: 4, seconds: 2 };
    },
    results: {
      persistent: async () => results.persistent,
      list: () => results.list(),
      add: (m, f, d) => results.add(m, f, d),
      get: (id) => results.get(id),
      remove: (id) => results.remove(id),
      clear: () => results.clear(),
    },
    files: { canChooseFolder: false, canOpenFolder: false, chooseFolder: async () => null, ensureAccess: async () => false, save: async (_d, name) => (saved.push(name), 'DOWNLOAD' as const), openFolder: async () => {} },
  } as Partial<AppServices> as AppServices;
  const store = createStore(state);
  store.dispatch({ type: 'meta/rename', name: 'Bottle' });
  return { ctx: { store, ui: createUiStore(), services }, requests, saved };
}

describe('the interface', () => {
  it('two clicks set the range and switch it on in one undo entry, in either order', () => {
    const { ctx } = makeCtx(exampleState());
    const ids = keyIds(ctx.store.get());
    const cam = activeCamera(ctx.store.get());
    const { forward } = cameraBasis(cam.azimuth, cam.elevation);
    const point = (d: number): Vec3 => add(cameraPosition(cam), scale(forward, d));
    armStackPick(ctx, cam.id);
    finishStackPick(ctx, { node: ids.label, point: point(cam.distance + 30) });
    expect(ctx.ui.get().pickMode).toMatchObject({ kind: 'stack', near: { distance: expect.closeTo(cam.distance + 30, 6) } });
    finishStackPick(ctx, { node: ids.label, point: point(cam.distance - 20) });
    expect(ctx.ui.get().pickMode).toBeNull();
    const f = activeCamera(ctx.store.get()).focusStack!;
    expect([f.on, f.range, f.near.distance, f.far.distance]).toEqual([true, 'MANUAL', expect.closeTo(cam.distance - 20, 6), expect.closeTo(cam.distance + 30, 6)]);
    expect(f.near.point?.node).toBe(ids.label);
    expect(ctx.store.history().undo[0]).toBe('Focus stacking between two points');
    ctx.store.undo();
    expect(activeCamera(ctx.store.get()).focusStack).toBeUndefined();
    // Armed twice, it is put down.
    armStackPick(ctx, cam.id);
    armStackPick(ctx, cam.id);
    expect(ctx.ui.get().pickMode).toBeNull();
  });

  it('two distances start from the product’s; the palette’s switch says which it is now', () => {
    const { ctx } = makeCtx(exampleState());
    toggleFocusStack(ctx);
    expect(ctx.ui.get().toasts.at(-1)?.text).toBe('Camera 1: its images are focus stacks');
    const auto = plan(ctx.store.get(), activeCamera(ctx.store.get()), 1000);
    stackByHand(ctx, 'cam1');
    const f = activeCamera(ctx.store.get()).focusStack!;
    expect([f.on, f.range, f.near.distance, f.far.distance]).toEqual([true, 'MANUAL', auto.near, auto.far]);
  });

  it('the queue takes the shots of the camera as one image, saves the ones to keep, and says the shot it is at', async () => {
    const { ctx, requests, saved } = makeCtx(exampleState());
    setStack(ctx, 'cam1', { on: true, shots: 3, keepShots: true }, 'camera.stack');
    const said: string[] = [];
    ctx.store.subscribe((s) => {
      const j = s.render.queue[0];
      if (j?.status === 'RUNNING' && s.render.running) said.push(statusTextOf(j, s.render.running));
    });
    await cmd.renderFromWindow(ctx);
    await queueSettled(ctx);
    expect(requests).toHaveLength(1);
    const st = requests[0].stack!;
    expect([st.plan.distances.length, st.merge, st.keepShots, requests[0].camera]).toEqual([3, 'DEPTH', true, 'cam1']);
    const expected = plan(ctx.store.get(), activeCamera(ctx.store.get()), 1920, { shots: 3 });
    expect(st.plan).toEqual(expected);
    expect(saved).toEqual(['Bottle_Camera 1_0001_shot01.png', 'Bottle_Camera 1_0001_shot02.png', 'Bottle_Camera 1_0001_shot03.png', 'Bottle_Camera 1_0001.png']);
    expect(said[0]).toBe('Shot 1 of 3');
    expect(ctx.ui.get().toasts.at(-1)?.text).toBe('Saved Bottle_Camera 1_0001.png: 3 shots merged');
    const [r] = ctx.ui.get().results;
    expect([r.name, r.stack]).toEqual(['Bottle_Camera 1_0001.png', 3]);
    expect(resultData(r)).toContain('Focus stack of 3');
    // What the engine really did, for the estimate: three shots of 4 samples in 2 seconds.
    expect(ctx.ui.get().throughput).toBe((3 * 4 * 1920 * 1080) / 2);
  });

  it('with an output template (R1) the shots are those of the camera as the template frames it', async () => {
    const { ctx, requests } = makeCtx(exampleState());
    setStack(ctx, 'cam1', { on: true, shots: 3 }, 'camera.stack');
    ctx.store.dispatch({ type: 'render/set', patch: { outputs: { ...NO_OUTPUTS, keys: ['EBAY'] } } });
    await cmd.renderFromWindow(ctx);
    await queueSettled(ctx);
    const [req] = requests;
    const framed = req.state!;
    const cam = framed.camera.cameras.cam1;
    expect(cam.distance).not.toBe(ctx.store.get().camera.cameras.cam1.distance);
    expect(req.stack!.plan).toEqual(plan(framed, cam, 1600, { shots: 3 }));
  });

  it('an animation, a camera with it off and a lens that cannot: one render as before (the last one says so)', async () => {
    const off = makeCtx(exampleState());
    await cmd.renderFromWindow(off.ctx);
    await queueSettled(off.ctx);
    expect(off.requests[0].stack).toBeUndefined();
    expect(off.ctx.ui.get().results[0].stack).toBeUndefined();

    const ortho = makeCtx(exampleState());
    setStack(ortho.ctx, 'cam1', { on: true }, 'camera.stack');
    ortho.ctx.store.dispatch({ type: 'camera/set', id: 'cam1', patch: { projection: 'ORTHOGRAPHIC' } });
    await cmd.renderFromWindow(ortho.ctx);
    await queueSettled(ortho.ctx);
    expect(ortho.requests[0].stack).toBeUndefined();
    expect(ortho.ctx.ui.get().toasts.map((x) => x.text)).toContain('No focus stacking in this image: only a perspective camera has a lens to focus');

    const anim = makeCtx(reduce(exampleState(), { type: 'render/set', patch: { mode: 'ANIMATION', animation: { range: 'RANGE', rangeUnit: 'FRAMES', from: 1, to: 2, fps: 24, output: 'FRAMES', video: 'MP4' } } }));
    setStack(anim.ctx, 'cam1', { on: true }, 'camera.stack');
    await cmd.renderFromWindow(anim.ctx);
    await queueSettled(anim.ctx);
    expect(anim.requests.map((r) => r.stack)).toEqual([undefined, undefined]);
  });
});
