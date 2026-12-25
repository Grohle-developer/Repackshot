// The page of the GPU tracer's checks (tools/gpu-check.mjs): renders the scenes of gpu-scene.ts on the graphics card and
// hands out the sums, and each scene as the engine's file, for the reference.

import { decodeEnvironment } from '../../src/io/hdri';
import { writeRsb } from '../../src/io/rsb';
import { gpuGaps } from '../../src/render/gpu/scene';
import { GpuTracer, type GpuSession } from '../../src/render/gpu/tracer';
import type { GpuFeatures } from '../../src/render/gpu/scene';
import { crossScene, type Crossed } from './gpu-cross';
import { GPU_CASES, GPU_CONTROLS, TIMED_CASES, withCamera } from './gpu-scene';
import { gpuPassCap, nextPass } from '../../src/render/tiles';
import { withEffectsBlock } from './gpu-effects-scene';
import { adaptiveRun, type AdaptiveResult } from './gpu-adaptive';
import { passMask, PASS_KEYS, type PassKey } from '../../src/core/passes';
import { passContext, resolvePasses } from '../../src/render/gpu/passes';
import { expandEffects } from '../../src/render/gpu/scene';
import type { RsbScene } from '../../src/io/rsb';
import type { DenoisePreset } from '../../src/render/denoise';
import { AdaptiveState } from '../../src/render/adaptive';
import { FLOOR_ID } from '../../src/core/passes';
import { FIRST_RECORD } from '../../src/render/gpu/scene';

/** G20: what `gpuDenoise` is asked, and what it hands out (planes in base64, little-endian). */
export interface DenoiseCheckAsk {
  preset: DenoisePreset;
  strength: number;
  glass: boolean;
  /** Finish by Noise: rounds by blocks after the first samples (their target of noise). */
  adaptive?: number;
  /** The guides' samples (0: none are read back). */
  guides: number;
  /** The image given back to the card from the page, over a session of its own. */
  again?: boolean;
  /** The card's buffers taken to be this small, MB (the bands of a large image, on a small one). */
  buffersMB?: number;
  /** The samples of the image it is compared with. */
  far: number;
  /** How many times the denoise is repeated for its time. */
  times?: number;
}
export interface DenoiseCheck {
  width: number;
  height: number;
  /** The samples of the sums below (with Finish by Noise, the most of a pixel, and every block's own). */
  samples: number;
  blocks: string | null;
  sum: string;
  lum2: string;
  clean: string;
  /** The part and the material of each pixel, as the engine numbers them; the guides' colour (a mean), normal and depth. */
  part: string;
  material: string;
  albedo: string;
  normal: string;
  depth: string;
  rsb: string;
  gaps: string[];
  /** Milliseconds: the first denoise with the shaders there, the next (the guides kept), a pass of one sample. */
  first: number;
  next: number;
  pass: number;
  compile: number;
  /** The sums of `ask.far` samples: what the image tends to. */
  far: string;
}

const base64 = (b: Uint8Array): string => {
  let s = '';
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return btoa(s);
};

declare global {
  interface Window {
    gpuReady?: boolean;
    gpuOpen?: (software: boolean) => Promise<string | null>;
    gpuRun?: (name: string, samples: number, size: [number, number] | null, without?: (keyof GpuFeatures)[], everything?: boolean, seed?: number) => Promise<{ gaps: string[]; transparent: boolean; width: number; height: number; sum: string; lum2: string; samples: number; seconds: number; begin: number; rsb: string }>;
    /** G4: the sums of `hdri` begun alone, and begun while another session puts other parts in the place of its own, which were on the card. */
    gpuTogether?: (software: boolean) => Promise<{ alone: string; together: string }>;
    /** G7, G8: the programs and the patterns of a scene, the shader's numbers against the reference's, at `count` points each. */
    gpuCross?: (name: string, count: number) => Promise<Crossed[]>;
    /** G14: Finish by Noise by blocks, on the card, as the page runs it. */
    gpuAdaptive?: (name: string, size: [number, number], target: number, cap: number, seed?: number) => Promise<Omit<AdaptiveResult, 'image'> & { image: string; rsb: string; width: number; height: number; begin: number }>;
    /** G14: the passes of a scene on the card (`keys`), resolved as the page does, with the image's sums; `grouped`: the light groups of the check (every light, material, the environment and the background in groups of their own). */
    gpuPasses?: (name: string, samples: number, keys: PassKey[], size: [number, number] | null, grouped: boolean, without?: (keyof GpuFeatures)[], seed?: number) => Promise<{ width: number; height: number; sum: string; passes: Partial<Record<PassKey, string>>; rsb: string; seconds: number; gaps: string[] }>;
    /**
     * G15: a scene rendered on the card as the app's render window drives it (passes of about `targetMs`, render/tiles.ts `nextPass`, `gpuPassCap`, the
     * sums read back after each), the sums kept at each of `checkpoints` (seconds of rendering, after the shaders are compiled by a first begin).
     */
    gpuTimed?: (name: string, checkpoints: number[], targetMs: number, size: [number, number] | null, render?: Record<string, number>, card?: Record<string, number>, seed?: number, without?: string[]) => Promise<{ width: number; height: number; compile: number; begin: number; shots: { seconds: number; samples: number; sum: string }[]; rsb: string; rsbOther: string; gaps: string[] }>;
    /** G15: the engine's file of a scene with its seed moved by `delta` (the reference's second seed). */
    gpuSeeded?: (name: string, delta: number) => Promise<string>;
    /** G18: a frame with nothing in it over a transparent background (the camera turned away): the light and the coverage of its sums, the pixels the shader says it computed. */
    gpuEmpty?: (samples: number) => Promise<{ light: number; computed: number; pixels: number }>;
    /** G15: a scene's picture size. */
    gpuSize?: (name: string) => Promise<[number, number]>;
    /** G20: a scene rendered and denoised on the card, with the guides it was denoised by. */
    gpuDenoise?: (name: string, samples: number, size: [number, number] | null, ask: DenoiseCheckAsk, without?: (keyof GpuFeatures)[]) => Promise<DenoiseCheck>;
    gpuCases?: string[];
    gpuControls?: Record<string, string>;
  }
}

let tracer: GpuTracer | null = null;
/** G11: the page's own rt.wasm, which prepares a camera's lens and glass for the card as the app does (render/gpu/camera.ts). */
let engine: Promise<WebAssembly.Exports> | null = null;
const rtWasm = (): Promise<WebAssembly.Exports> => (engine ??= fetch('/engine/rt.wasm').then(async (r) => (await WebAssembly.instantiate(await r.arrayBuffer(), {})).instance.exports));
window.gpuCases = Object.keys(GPU_CASES);
window.gpuControls = GPU_CONTROLS;
window.gpuOpen = async (software) => {
  tracer = await GpuTracer.open({ software, decode: decodeEnvironment });
  return tracer?.name ?? null;
};
window.gpuRun = async (name, samples, size, without = [], everything = false, seed = 0) => {
  Object.assign(tracer!, { without, everything });
  let scene = (GPU_CASES[name] ?? TIMED_CASES[name])();
  if (size) [scene.render.width, scene.render.height] = size;
  // The reference writes linear light with the exposure on: none.
  scene.render = { ...scene.render, exposureEv: 0, denoise: 0, adaptive: 0, edgeSupersample: 1, maxSeconds: 0 };
  const reference = scene;
  // G15: `seed`, the card's seed moved (its noise against itself, or several of its renders averaged); the file stays the scene's.
  scene = withEffectsBlock(withCamera({ ...scene, render: { ...scene.render, seed: scene.render.seed + seed } }, await rtWasm()), await rtWasm(), writeRsb(reference));
  const start = performance.now();
  const session = await tracer!.begin(scene);
  const t0 = performance.now();
  const r = (await session.pass(samples))!;
  const seconds = (performance.now() - t0) / 1000;
  session.end();
  return { gaps: gpuGaps(scene), transparent: scene.environment.backgroundMode === 2, width: scene.render.width, height: scene.render.height, sum: base64(new Uint8Array(r.sum.slice().buffer)), lum2: base64(new Uint8Array(r.lum2.slice().buffer)), samples, seconds, begin: (t0 - start) / 1000, rsb: base64(writeRsb(reference)) };
};
window.gpuTimed = async (name, checkpoints, targetMs, size, render = {}, card = {}, seed = 0, without = []) => {
  // G16: `without`, features of the shader switched off (the card without the portals, against the same reference).
  Object.assign(tracer!, { without, everything: false });
  let scene = (GPU_CASES[name] ?? TIMED_CASES[name])();
  if (size) [scene.render.width, scene.render.height] = size;
  scene.render = { ...scene.render, exposureEv: 0, denoise: 0, adaptive: 0, edgeSupersample: 1, maxSeconds: 0, ...render };
  const reference = scene;
  // `card`: what the card alone is told (the photons of its passes, to try another number of them against the same reference); `seed`: its seed moved (the noise it has of its own, against itself).
  scene = withEffectsBlock(withCamera({ ...scene, render: { ...scene.render, ...card, seed: scene.render.seed + seed } }, await rtWasm()), await rtWasm(), writeRsb(reference));
  // The shaders (and the photon passes') compiled once, apart: the app compiles them once while it is open.
  const c0 = performance.now();
  const warm = await tracer!.begin(scene);
  await warm.pass(1);
  warm.end();
  const compile = (performance.now() - c0) / 1000;
  const t0 = performance.now();
  const session = await tracer!.begin(scene);
  const begin = (performance.now() - t0) / 1000;
  const shots: { seconds: number; samples: number; sum: string }[] = [];
  let [done, pass, ms, k] = [0, 0, 0, 0];
  while (k < checkpoints.length) {
    const next = nextPass(done, pass, 0, gpuPassCap(ms, targetMs))!;
    const s0 = performance.now();
    const r = (await session.pass(next.count))!;
    ms = (performance.now() - s0) / next.count;
    done += next.count;
    pass = next.count;
    const seconds = (performance.now() - t0) / 1000;
    for (; k < checkpoints.length && seconds >= checkpoints[k]; k++) shots.push({ seconds, samples: done, sum: base64(new Uint8Array(r.sum.slice().buffer)) });
  }
  session.end();
  const other = { ...reference, render: { ...reference.render, seed: reference.render.seed + 7777 } };
  return { width: scene.render.width, height: scene.render.height, compile, begin, shots, rsb: base64(writeRsb(reference)), rsbOther: base64(writeRsb(other)), gaps: gpuGaps(scene) };
};
window.gpuSeeded = async (name, delta) => {
  const scene = (GPU_CASES[name] ?? TIMED_CASES[name])();
  scene.render = { ...scene.render, exposureEv: 0, denoise: 0, adaptive: 0, edgeSupersample: 1, maxSeconds: 0 };
  return base64(writeRsb({ ...scene, render: { ...scene.render, seed: scene.render.seed + delta } }));
};
window.gpuEmpty = async (samples) => {
  Object.assign(tracer!, { without: [], everything: false });
  const s = GPU_CASES.catcher();
  const [e, t] = [s.camera.position, s.camera.target];
  const away = { ...s, floor: { ...s.floor, mode: 0 }, camera: { ...s.camera, target: [2 * e[0] - t[0], 2 * e[1] - t[1], 2 * e[2] - t[2]] as [number, number, number] } };
  const session = await tracer!.begin(away);
  const r = (await session.pass(samples))!;
  session.end();
  return { light: r.sum.reduce((a, v) => a + Math.abs(v), 0), computed: r.lum2.reduce((n, v) => n + (v !== 0 ? 1 : 0), 0), pixels: r.lum2.length };
};
window.gpuSize = async (name) => {
  const s = (GPU_CASES[name] ?? TIMED_CASES[name])();
  return [s.render.width, s.render.height];
};
window.gpuAdaptive = async (name, size, target, cap, seed) => {
  Object.assign(tracer!, { without: [], everything: false });
  let scene = GPU_CASES[name]();
  [scene.render.width, scene.render.height] = size;
  scene.render = { ...scene.render, exposureEv: 0, denoise: 0, adaptive: 1, noiseThreshold: target, maxSamples: cap, edgeSupersample: 1, maxSeconds: 0, ...(seed === undefined ? {} : { seed }) };
  const reference = scene;
  scene = withEffectsBlock(withCamera(scene, await rtWasm()), await rtWasm(), writeRsb(reference));
  const start = performance.now();
  const session = await tracer!.begin(scene);
  const t0 = performance.now();
  const r = await adaptiveRun({ width: size[0], height: size[1], ev: 0, target, cap, maxPass: Number.MAX_SAFE_INTEGER }, { pass: async (count) => (await session.pass(count))!, blocks: async (work, iteration) => (await session.blocks(work, iteration))! });
  session.end();
  const { image, ...rest } = r;
  return { ...rest, image: base64(new Uint8Array(image.buffer)), width: size[0], height: size[1], begin: (t0 - start) / 1000, rsb: base64(writeRsb(reference)) };
};
/** G14: the light groups of the checks: the lights in three, the environment, the background and what the materials emit in groups of their own. */
function withGroups(s: RsbScene, shift = 0): RsbScene {
  return { ...s, lightGroups: { environment: 3, backdrop: 4, lights: s.lights.map((_, i) => (i + shift) % 3), materials: s.materials.map((_, i) => 5 + (i % 2)) } };
}
window.gpuPasses = async (name, samples, keys, size, grouped, without = [], seed = 0) => {
  Object.assign(tracer!, { without, everything: false });
  let scene = GPU_CASES[name]();
  if (size) [scene.render.width, scene.render.height] = size;
  scene.render = { ...scene.render, exposureEv: 0, denoise: 0, adaptive: 0, edgeSupersample: 1, maxSeconds: 0 };
  if (grouped) scene = withGroups(scene, name.startsWith('caustic') ? 1 : 0);
  // Another seed: the same estimator with other noise, the floor the engine's own is compared against.
  // The reference is the engine's own passes, which the file asks for.
  const reference = { ...scene, render: { ...scene.render, passes: passMask(keys), seed: scene.render.seed + seed } };
  if (seed !== 0) scene = reference;
  scene = withEffectsBlock(withCamera(scene, await rtWasm()), await rtWasm(), writeRsb(reference));
  const session = await tracer!.begin(scene, '', { passes: passMask(keys) });
  const t0 = performance.now();
  const r = (await session.pass(samples))!;
  const raw = await session.passes();
  const seconds = (performance.now() - t0) / 1000;
  const planes = resolvePasses(raw!, session.plan, passContext(scene, expandEffects(scene)), { sampled: samples, paths: samples });
  session.end();
  const out: Partial<Record<PassKey, string>> = {};
  for (const k of PASS_KEYS) {
    const plane = (planes as unknown as Record<string, ArrayBufferView | undefined>)[k];
    if (plane) out[k] = base64(new Uint8Array(plane.buffer, plane.byteOffset, plane.byteLength));
  }
  return { width: scene.render.width, height: scene.render.height, sum: base64(new Uint8Array(r.sum.slice().buffer)), passes: out, rsb: base64(writeRsb(reference)), seconds, gaps: gpuGaps(scene) };
};
window.gpuDenoise = async (name, samples, size, ask, without = []) => {
  Object.assign(tracer!, { without, everything: false });
  let scene = (GPU_CASES[name] ?? TIMED_CASES[name])();
  if (size) [scene.render.width, scene.render.height] = size;
  const [width, height] = [scene.render.width, scene.render.height];
  scene.render = { ...scene.render, exposureEv: 0, denoise: 0, adaptive: 0, edgeSupersample: 1, maxSeconds: 0 };
  const reference = scene;
  scene = withEffectsBlock(withCamera(scene, await rtWasm()), await rtWasm(), writeRsb(reference));
  const c0 = performance.now();
  let session = await tracer!.begin(scene, `denoise:${name}`, { denoise: true, blocks: ask.adaptive !== undefined });
  while (!session.denoiseReady) await new Promise((r) => setTimeout(r, 20));
  const compile = performance.now() - c0;
  // (The first pass of a session is of a dispatch of unknown length.)
  let r: { sum: Float32Array; lum2: Float32Array };
  let most = samples;
  let blocks: Int32Array | null = null;
  const t0 = performance.now();
  if (ask.adaptive !== undefined) {
    const state = new AdaptiveState(width, height, { ev: 0, target: ask.adaptive, cap: samples });
    const count = state.left;
    r = (await session.pass(count))!;
    state.advance(count);
    for (state.decide(r.sum, 4, r.lum2); !state.converged; state.decide(r.sum, 4, r.lum2)) {
      const n = state.left;
      r = (await session.blocks(state.work(n), state.iteration))!;
      state.advance(n);
    }
    most = state.minMax().max;
    blocks = state.blockSamples();
  } else r = (await session.pass(samples))!;
  const pass = (performance.now() - t0) / most;
  if (ask.again) {
    session.end();
    session = await tracer!.begin(scene, `denoise:${name}`, { denoise: true });
  }
  if (ask.buffersMB) Object.defineProperty(tracer!, 'most', { configurable: true, get: () => ask.buffersMB! * 2 ** 20 });
  const wanted = { preset: ask.preset, samples: most, strength: ask.strength, glass: ask.glass, ...(blocks ? { counts: blocks } : {}), ...(ask.again ? { image: r } : {}) };
  let clean: Float32Array;
  let first = 0;
  let next = 0;
  try {
    const d0 = performance.now();
    clean = (await session.denoise(wanted))!;
    first = performance.now() - d0;
    const times = ask.times ?? 1;
    const d1 = performance.now();
    for (let k = 0; k < times; k++) await session.denoise(wanted);
    next = (performance.now() - d1) / times;
  } finally {
    if (ask.buffersMB) delete (tracer as unknown as Record<string, unknown>).most;
  }
  const n = width * height;
  const samplesOf = Math.max(1, ask.guides);
  const raw = await session.guides(samplesOf, ask.glass);
  session.end();
  const end = await tracer!.begin(scene, `denoise:${name}`);
  const far = (await end.pass(ask.far))!;
  end.end();
  // The surfaces as the engine numbers them (the check of the passes does the same with their own planes).
  const context = passContext(scene, expandEffects(scene));
  const [part, material, albedo, normal, depth] = [new Uint32Array(n), new Uint32Array(n), new Float32Array(n * 3), new Float32Array(n * 3), new Float32Array(n)];
  for (let p = 0; p < n; p++) {
    const mark = raw[p * 4 + 3];
    for (let c = 0; c < 3; c++) {
      albedo[p * 3 + c] = raw[p * 4 + c] / samplesOf;
      normal[p * 3 + c] = raw[(n + p) * 4 + c];
    }
    depth[p] = mark === 0 ? Infinity : raw[(n + p) * 4 + 3];
    if (mark === 0) continue;
    if (mark < 0) {
      part[p] = material[p] = FLOOR_ID;
      continue;
    }
    const instance = context.partOf(mark - 1 - FIRST_RECORD, 0xffffffff);
    part[p] = instance + 1;
    const m = context.materialOf(instance);
    material[p] = m >= 0 && m < context.materials ? m + 1 : 0;
  }
  const text = (a: ArrayBufferView) => base64(new Uint8Array(a.buffer, a.byteOffset, a.byteLength));
  return { width, height, samples: most, blocks: blocks && text(blocks), sum: text(r.sum), lum2: text(r.lum2), clean: text(clean), part: text(part), material: text(material), albedo: text(albedo), normal: text(normal), depth: text(depth), rsb: base64(writeRsb(reference)), gaps: gpuGaps(scene), first, next, pass, compile, far: text(far.sum) };
};
window.gpuTogether = async (software) => {
  // The HDRI takes longer to read than the other parts to be made ready.
  const open = async () => (await GpuTracer.open({ software, decode: async (...of) => (await new Promise((r) => setTimeout(r, 1500)), decodeEnvironment(...of)) }))!;
  const small = (name: string) => {
    const s = GPU_CASES[name]();
    Object.assign(s.render, { width: 48, height: 36 });
    return s;
  };
  const sum = async (session: GpuSession) => {
    const r = (await session.pass(4))!;
    session.end();
    return base64(new Uint8Array(r.sum.slice().buffer));
  };
  const one = await open();
  const alone = await sum(await one.begin(small('hdri'), 'a'));
  one.dispose();
  const two = await open();
  // `flat` has the same parts.
  (await two.begin(small('flat'), 'a')).end();
  const [mine, other] = await Promise.all([two.begin(small('hdri'), 'a'), two.begin(small('bevels'), 'b')]);
  other.end();
  const together = await sum(mine);
  two.dispose();
  return { alone, together };
};
window.gpuCross = async (name, count) => {
  const adapter = (await navigator.gpu.requestAdapter())!;
  const { maxStorageBufferBindingSize, maxBufferSize } = adapter.limits;
  const device = await adapter.requestDevice({ requiredLimits: { maxStorageBufferBindingSize, maxBufferSize } });
  try {
    return await crossScene(device, GPU_CASES[name](), count);
  } finally {
    device.destroy();
  }
};
window.gpuReady = true;
