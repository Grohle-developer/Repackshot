// G14, what an image asks for on the GPU tracer, without a graphics card: Finish by Noise by blocks (the page's own port of the engine's decision
// drives the card's rounds; the card is told which blocks, from which sample, with which photon map) and every pass the engine writes (the planes
// the card keeps, where they are, and how they become the engine's `RenderPasses`). What it draws: tools/gpu-check.mjs (--adaptive, --passes) and
// tests/g1-gpu-browser.test.ts.

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { FLOOR_ID, PASS_KEYS, passMask } from '../src/core/passes';
import { writeRsb } from '../src/io/rsb';
import { AdaptiveState, BLOCK, WARMUP } from '../src/render/adaptive';
import { gpuReasons } from '../src/render/gpu/choice';
import { NO_INSTANCE, passInstance, type FxOwners } from '../src/render/gpu/effects';
import { EXACT_BITS, LIGHTS_BITS, LIGHT_BIT, PATH_BITS, SAMPLED_BITS, SHADOW_BIT } from '../src/render/gpu/pass-bits';
import { passContext, passFeatures, planPasses, resolvePasses, type PassContext } from '../src/render/gpu/passes';
import { expandEffects, FIRST_RECORD, geometryJob, gpuGaps, LIGHT_VEC4, packGeometry, packScene, SURFACE_VEC4, type GpuScene } from '../src/render/gpu/scene';
import { glassTables } from '../src/render/gpu/glass-tables';
import { GROUP, WGSL } from '../src/render/gpu/wgsl';
import { Accumulator } from '../src/render/tiles';
import { adaptiveRun, type AdaptiveSums } from './browser/gpu-adaptive';
import { withEffectsBlock } from './browser/gpu-effects-scene';
import { GPU_CASES, withCamera } from './browser/gpu-scene';
import { loadRt, RT_WASM } from './wasm-engine';

const passes = readFileSync('engine/crates/rt-core/src/passes.rs', 'utf8');
const pack = (s: GpuScene) => {
  const x = expandEffects(s);
  const g = packGeometry(geometryJob(x));
  return { x, ...g, ...packScene(x, g, null, glassTables()) };
};
const withRt = RT_WASM ? it : it.skip;

describe('the passes the card keeps (G14)', () => {
  it('has the engine’s bits, in the engine’s order', () => {
    // `PASS_KEYS` of rt-core, in the order of its bits: the card's mask is `RNDR.passes`.
    const keys = /pub const PASS_KEYS: \[&str; \d+\] = \[([^\]]+)\]/.exec(passes)![1].match(/"([a-zA-Z0-9]+)"/g)!.map((k) => k.slice(1, -1));
    expect(keys).toEqual([...PASS_KEYS]);
    const channels = /pub const PASS_CHANNELS: \[usize; \d+\] = \[([^\]]+)\]/.exec(passes)![1].split(',').map(Number);
    expect(channels).toHaveLength(PASS_KEYS.length);
    // Which follow the samples, which the paths and which the centre ray: `PASS_SAMPLED`, `PASS_PATHS`, `PASS_EXACT`.
    expect(SAMPLED_BITS).toBe(passMask(['albedo', 'alpha']));
    expect(PATH_BITS).toBe(passMask(['shadow', 'reflection', 'light1', 'light2', 'light3', 'light4', 'light5', 'light6', 'light7', 'light8']));
    expect(EXACT_BITS).toBe(passMask(['normal', 'depth', 'partId', 'materialId', 'coc']));
    expect(passes).toContain('pub const PASS_SAMPLED: u32 = PASS_ALBEDO | PASS_ALPHA;');
    expect(passes).toContain('pub const PASS_PATHS: u32 = PASS_SHADOW | PASS_REFLECTION | PASS_LIGHTS;');
    expect(passes).toContain('pub const PASS_EXACT: u32 = PASS_ALL & !(PASS_SAMPLED | PASS_PATHS);');
    expect(SHADOW_BIT).toBe(1 << 7);
    expect(LIGHT_BIT).toBe(1 << 9);
    expect(LIGHTS_BITS).toBe(0xff << 9);
    // The shader reads the same bits (wgsl.ts is made with them).
    expect(WGSL).toContain(`(job.mask & ${EXACT_BITS}u)`);
    expect(WGSL).toContain(`(job.mask & ${SAMPLED_BITS}u)`);
    expect(WGSL).toContain(`(job.mask & ${SHADOW_BIT}u)`);
  });

  it('puts the planes one after another, only what is asked for, and compiles the shader for them', () => {
    expect(planPasses(0)).toEqual({ mask: 0, albedoAt: 0, exactAt: 0, pathAt: 0, lightsAt: 0, slots: 0, groups: [] });
    // The albedo and the coverage share a slot; the exact passes are two (normal and depth, then the part and its triangle), whichever of them.
    expect(planPasses(passMask(['albedo', 'alpha'])).slots).toBe(1);
    expect(planPasses(passMask(['coc'])).slots).toBe(2);
    const all = planPasses(passMask([...PASS_KEYS]));
    expect(all).toMatchObject({ albedoAt: 0, exactAt: 1, pathAt: 3, lightsAt: 5, slots: 13 });
    expect(all.groups).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
    // The shadow keeps the samples it is the mean of in a slot of its own; the groups are in the order of their bits, whichever are asked for.
    expect(planPasses(passMask(['reflection', 'light3', 'light6']))).toMatchObject({ pathAt: 0, lightsAt: 1, slots: 3, groups: [2, 5] });
    expect(planPasses(passMask(['shadow', 'light2']))).toMatchObject({ pathAt: 0, lightsAt: 2, slots: 3, groups: [1] });
    // Only what the shader does is compiled in.
    expect(passFeatures(0)).toEqual({ PASSES: false, SPLIT: false });
    expect(passFeatures(passMask(['depth']))).toEqual({ PASSES: true, SPLIT: false });
    expect(passFeatures(passMask(['alpha', 'light1']))).toEqual({ PASSES: true, SPLIT: true });
    expect(passFeatures(passMask(['reflection']))).toEqual({ PASSES: false, SPLIT: true });
  });

  const camera = { focalMm: 50, sensorMm: 36, fstop: 0, focusDist: 0, ortho: false };
  const ctx = (patch: Partial<PassContext> = {}): PassContext => ({ width: 2, height: 1, camera, materials: 3, materialOf: (i) => (i === 7 ? 9 : i % 3), partOf: (i) => i, ...patch });

  it('resolves the planes as the engine does: the sum by the f32 reciprocal of its samples, the shadow by those off the objects', () => {
    const plan = planPasses(passMask(['albedo', 'alpha', 'shadow', 'reflection', 'light2']));
    // Slots (planar, 2 pixels, a vec4 each): albedo + coverage, the reflection + the shadow sum, the samples off the objects, light2.
    const raw = new Float32Array(plan.slots * 2 * 4);
    raw.set([0.3, 0.6, 0.9, 3, 0.1, 0.2, 0.3, 5], plan.albedoAt * 8);
    raw.set([0.9, 0.6, 0.3, 2], plan.pathAt * 8);
    raw.set([0.5, 0.25, 0.125, 1], plan.pathAt * 8 + 4);
    raw.set([4, 0, 0, 0, 0, 0, 0, 0], (plan.pathAt + 1) * 8);
    raw.set([7, 8, 9, 0, 1, 1, 1, 0], plan.lightsAt * 8);
    const out = resolvePasses(raw, plan, ctx(), { sampled: 3, paths: [6, 8] });
    const f = Math.fround;
    const mean = (v: number, n: number) => f(f(v) * f(1 / n));
    expect([...out.albedo!]).toEqual([mean(0.3, 3), mean(0.6, 3), mean(0.9, 3), mean(0.1, 3), mean(0.2, 3), mean(0.3, 3)]);
    expect([...out.alpha!]).toEqual([mean(3, 3), mean(5, 3)]);
    // The shadow: its sum over the samples off the objects (4 for the first pixel, none for the second: nothing is open there).
    expect([...out.shadow!]).toEqual([mean(2, 4), 0]);
    expect([...out.reflection!]).toEqual([mean(0.9, 6), mean(0.6, 6), mean(0.3, 6), mean(0.5, 8), mean(0.25, 8), mean(0.125, 8)]);
    expect([...(out as unknown as Record<string, Float32Array>).light2]).toEqual([mean(7, 6), mean(8, 6), mean(9, 6), mean(1, 8), mean(1, 8), mean(1, 8)]);
    expect(Object.keys(out).sort()).toEqual(['albedo', 'alpha', 'height', 'light2', 'reflection', 'shadow', 'width']);
  });

  it('names the part, the material and the circle of confusion of the centre ray’s hit', () => {
    const plan = planPasses(passMask(['normal', 'depth', 'partId', 'materialId', 'coc']));
    const raw = new Float32Array(plan.slots * 4 * 4);
    // Four pixels: nothing, the floor, and two parts; depths 100 and 2000.
    raw.set([0, 0, 0, -1, 0, 0, 1, 100, 1, 0, 0, 2000, 0, 1, 0, 100], plan.exactAt * 16);
    // The parts: 0 nothing, -1 the floor; the third pixel is instance 0 and its triangle 3, the fourth instance 7 (the records are after the floor's and the first).
    raw.set([0, 0, 0, 0, -1, 0, 0, 0, FIRST_RECORD + 1, 3, 0, 0, FIRST_RECORD + 8, 12, 0, 0], plan.exactAt * 16 + 16);
    const lens = { ...camera, fstop: 2, focusDist: 1000 };
    const out = resolvePasses(raw, plan, ctx({ width: 4, camera: lens, partOf: (i, tri) => (i === 0 && tri === 3 ? 5 : i) }), { sampled: 1, paths: 1 });
    expect([...out.depth!]).toEqual([Infinity, 100, 2000, 100]);
    expect([...out.partId!]).toEqual([0, FLOOR_ID, 6, 8]);
    // The material of the instance the part pass names, or 0 for one that is not there (materialOf 9 of 3).
    expect([...out.materialId!]).toEqual([0, FLOOR_ID, 3, 0]);
    expect([...out.normal!.slice(0, 6)]).toEqual([0, 0, 0, 0, 0, 1]);
    // The coc of the thin lens: nothing for the background, none on the focus plane's depth, a circle for the rest (cocDiameter of core/lens-coc.ts).
    expect(out.coc![0]).toBe(0);
    expect(out.coc![1]).toBeGreaterThan(0);
    expect(out.coc![2]).toBeGreaterThan(0);
    const ortho = resolvePasses(raw, plan, ctx({ width: 4, camera: { ...lens, ortho: true } }), { sampled: 1, paths: 1 });
    expect([...ortho.coc!]).toEqual([0, 0, 0, 0]);
  });

  it('gives the instance the engine names for a hit on the weather’s meshes', () => {
    const owners: FxOwners = {
      caps: { caps: 2, capTriangles: 10, sphereTriangles: 4, owners: Uint32Array.from([3, 5, 1, NO_INSTANCE]) },
      motes: { triangles: 8, owners: Uint32Array.from([4, 2]) },
    };
    const plan = { caps: 20, motes: 21 };
    // A cap's triangles are its part's; a drop in the air after the caps is the part it left; one from nowhere (or past the table) is the drops' own instance.
    expect([0, 9, 10, 19].map((t) => passInstance(owners, plan, 20, t))).toEqual([3, 3, 5, 5]);
    expect([20, 23, 24, 27, 28].map((t) => passInstance(owners, plan, 20, t))).toEqual([1, 1, 20, 20, 20]);
    // A mote lies on the part its grain says.
    expect([0, 7, 8, 15, 16].map((t) => passInstance(owners, plan, 21, t))).toEqual([4, 4, 2, 2, 21]);
    // Any other instance, or a scene without weather, is itself.
    expect(passInstance(owners, plan, 2, 5)).toBe(2);
    expect(passInstance(null, plan, 20, 3)).toBe(20);
  });

  withRt('reads the owners the engine’s block holds for a scene with rain on its parts, and the page names the parts as the engine does', async () => {
    const rt = await loadRt();
    const scene = GPU_CASES.wetParts();
    const fx = (withEffectsBlock(scene, rt, writeRsb(scene)) as GpuScene).fx!;
    expect(fx.owners?.caps).not.toBeNull();
    const owners = fx.owners!.caps!;
    expect(owners.caps).toBeGreaterThan(0);
    expect(owners.owners.length).toBeGreaterThanOrEqual(owners.caps);
    const x = expandEffects({ ...scene, fx });
    const c = passContext(scene, x);
    const first = scene.instances!.length;
    // The drops' mesh is the instance after the file's: its first cap is the instance the engine says it lies on.
    expect(x.fxPlan!.caps).toBe(first);
    expect(c.partOf(first, 0)).toBe(owners.owners[0]);
    expect(c.partOf(0, 5)).toBe(0);
    // The page and the engine count the same instances and the same materials.
    expect(c.materials).toBe(x.materials.length);
    expect(c.materialOf(0)).toBe(scene.instances![0].materialId);
  });
});

describe('Finish by Noise on the card (G14)', () => {
  it('is no reason for the CPU any more, nor are the passes', () => {
    const s = GPU_CASES.plastics();
    expect(gpuGaps(s)).toEqual([]);
    expect(gpuReasons('GPU', s)).toEqual([]);
    expect(gpuReasons('AUTO', s)).toEqual([]);
    expect(gpuReasons('CPU', s)).toEqual(['NO_GPU']);
  });

  // The camera's lens, the traced one too, does not send the passes of the centre ray to the CPU: its chief ray is the card's (tools/gpu-check.mjs --passes: traced, squeeze).
  withRt('has no reason in a traced lens, nor in a thin one with a shift', async () => {
    const rt = await loadRt();
    for (const name of ['traced', 'squeeze', 'tracedTilt']) expect([name, gpuReasons('GPU', withCamera(GPU_CASES[name](), rt))]).toEqual([name, []]);
  });

  it('has a workgroup the size of a block, as the shader takes one for the other', () => {
    expect(GROUP).toBe(BLOCK);
  });

  it('hands the card the blocks of each round, from the sample each has, with the photon map of the round', () => {
    const state = new AdaptiveState(40, 24, { ev: 0, target: 0.02, cap: 64 });
    expect(state.warmingUp).toBe(true);
    // The first round is whole: 16 samples of everyone, the engine's constant.
    expect(state.left).toBe(WARMUP);
    state.advance(16);
    // The image decides: only the noisy corner is rendered next, at its own sample, with the round's photon map.
    const sums = new Float32Array(40 * 24 * 4);
    const lum2 = new Float32Array(40 * 24);
    for (let p = 0; p < 40 * 24; p++) {
      sums.fill(0.25 * 16, p * 4, p * 4 + 4);
      lum2[p] = 16 * (0.0625 + (p % 40 < 8 && Math.floor(p / 40) < 8 ? 0.05 : 0));
    }
    const d = state.decide(sums, 4, lum2);
    expect(d.active).toBeGreaterThan(0);
    const work = state.work(8);
    expect(work.length).toBe(d.active);
    for (const w of work) expect([w.first, w.w <= BLOCK, w.h <= BLOCK, w.count <= 8]).toEqual([16, true, true, true]);
    expect(state.iteration).toBe(16);
    // The blocks' samples once the pass is rendered, before `advance` (the accumulator takes them).
    const after = state.blockSamplesAfter(8);
    state.advance(8);
    expect([...after]).toEqual([...state.blockSamples()]);
    expect(state.iteration).toBe(24);
  });

  it('takes the sums of the card with every block’s samples', () => {
    const acc = new Accumulator(20, 20, undefined, { blocks: true });
    const counts = new Int32Array(9).fill(16);
    counts[4] = 48;
    const sum = new Float32Array(20 * 20 * 4).fill(1);
    acc.takeBlocks(sum, new Float32Array(400).fill(2), counts);
    expect(acc.adaptive).toBe(true);
    expect([...acc.blockSamples]).toEqual([...counts]);
    expect(acc.sampleRange).toEqual({ min: 16, max: 48 });
    // The first round, whole, counts for every block.
    const first = new Accumulator(20, 20, undefined, { blocks: true });
    first.take(sum, new Float32Array(400), 16);
    expect(first.sampleRange).toEqual({ min: 16, max: 16 });
    expect(first.complete).toBe(true);
  });

  it('runs the page’s loop with the card’s two calls, and stops where the engine would', async () => {
    // A renderer that is noisy in one corner only: the first round whole, then blocks. The loop is the page's (render/schedule.ts runAdaptive).
    const [w, h, n] = [40, 24, 40 * 24];
    const sum = new Float32Array(n * 4);
    const lum2 = new Float32Array(n);
    const done = new Int32Array(Math.ceil(w / 8) * Math.ceil(h / 8));
    const calls: string[] = [];
    const sums = (): AdaptiveSums => {
      for (let p = 0; p < n; p++) {
        const x = p % w;
        const y = Math.floor(p / w);
        const c = done[Math.floor(y / 8) * 5 + Math.floor(x / 8)];
        sum.fill(0.25 * c, p * 4, p * 4 + 4);
        lum2[p] = c * (0.0625 + (x < 8 && y < 8 ? 0.05 : 0));
      }
      return { sum, lum2 };
    };
    const run = await adaptiveRun(
      { width: w, height: h, ev: 0, target: 0.02, cap: 96 },
      {
        pass: async (count) => (calls.push(`pass ${count}`), done.fill(done[0] + count), sums()),
        blocks: async (work, iteration) => (calls.push(`blocks ${work.length} ${iteration}`), work.forEach((b) => (done[b.block] = b.first + b.count)), sums()),
      },
    );
    expect(calls[0]).toBe('pass 1');
    expect(calls.filter((c) => c.startsWith('pass')).reduce((a, c) => a + Number(c.split(' ')[1]), 0)).toBe(16);
    expect(calls.some((c) => c.startsWith('blocks'))).toBe(true);
    // The noisy corner (and the blocks the smoothing of the error reaches) go to the cap; the rest stay at the first round's samples.
    expect(run.counts[0]).toBe(96);
    expect(run.counts[run.counts.length - 1]).toBe(16);
    expect(run.reason).toBe('SAMPLES');
    expect(run.samples).toBe(96);
  });
});

describe('what the shader is told (G14)', () => {
  it('has the group of each light, of what is emitted, of the environment and of the background where the shader reads them', () => {
    const s = GPU_CASES.lights();
    const grouped: GpuScene = { ...s, lightGroups: { environment: 3, backdrop: 4, lights: s.lights.map((_, i) => i + 1), materials: s.materials.map(() => 5) } };
    const p = pack(grouped);
    const first = p.uniforms[13 * 4 + 3] * 4;
    // The last number of each light's record before its cumulative share is its group: slot 8, z.
    s.lights.forEach((_, i) => expect([i, p.surfaces[first + i * LIGHT_VEC4 * 4 + 8 * 4 + 2]]).toEqual([i, i + 1]));
    // What a part emits: the record of every instance, slot 25, x.
    grouped.instances!.forEach((_, k) => expect(p.surfaces[(FIRST_RECORD + k) * SURFACE_VEC4 * 4 + 100]).toBe(5));
    // The environment's (fx2.w) and the background's (caus.w).
    expect([p.uniforms[16 * 4 + 3], p.uniforms[17 * 4 + 3]]).toEqual([3, 4]);
    // Without the groups everything is in group 0, as the engine has it.
    const q = pack(s);
    expect([q.uniforms[16 * 4 + 3], q.uniforms[17 * 4 + 3], q.surfaces[FIRST_RECORD * SURFACE_VEC4 * 4 + 100]]).toEqual([0, 0, 0]);
  });

  it('takes a light that is left out of the card’s list (a spot without a direction) in the group of the one that follows it', () => {
    const s = GPU_CASES.lights();
    const lights = [{ ...s.lights[0], power: 0 }, ...s.lights.slice(1)];
    const p = pack({ ...s, lights, lightGroups: { environment: 0, backdrop: 0, lights: lights.map((_, i) => i + 1), materials: [] } });
    const first = p.uniforms[13 * 4 + 3] * 4;
    // The first light sends nothing and is not on the card: the second keeps its own number (2), not the first's.
    expect(p.surfaces[first + 8 * 4 + 2]).toBe(2);
  });

  it('keeps the passes’ planes, a list of blocks and the exact bits in the dispatch’s uniform, and compiles them only on request', () => {
    expect(WGSL).toContain('struct Step { sample: u32, count: u32, seed: u32, row: u32, iteration: u32, list: u32, blocks: u32, mask: u32, albedoAt: u32, exactAt: u32, pathAt: u32, lightsAt: u32, planes: u32,');
    expect(WGSL).toContain('override PASSES: bool = false;');
    expect(WGSL).toContain('override SPLIT: bool = false;');
    // A workgroup is a block, with its own first sample and count; the photon map of the round, not the pixel's sample, is the pass.
    expect(WGSL).toContain('let k = wg.y * groups.x + wg.x;');
    expect(WGSL).toContain('causIter = job.iteration + k;');
    // M4 appended a vec4 (the metal's edge tint) to the end of the record, and M7 two more (the thin film and its dielectric's index): the places before them did not move.
    expect(SURFACE_VEC4).toBe(29);
    const photons = readFileSync('src/render/gpu/wgsl-caustics.ts', 'utf8');
    // G15: a dispatch of photons traces the maps of the passes from job.mapBase (the round's iteration and on), each with its own pass's radius.
    expect(photons).toContain('photonSlot = index / n; photonIter = job.mapBase + photonSlot;');
    expect(photons).toContain('radiusOf(photonIter)');
    expect(photons).not.toContain('radiusOf(job.sample)');
  });
});
