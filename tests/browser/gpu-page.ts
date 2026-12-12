// The page of the GPU tracer's checks (tools/gpu-check.mjs): renders the scenes of gpu-scene.ts on the graphics card and
// hands out the sums, and each scene as the engine's file, for the reference.

import { decodeEnvironment } from '../../src/io/hdri';
import { cameraGpuRsb, writeRsb } from '../../src/io/rsb';
import { readCameraBlock, wantsCameraBlock } from '../../src/render/gpu/camera';
import { gpuGaps } from '../../src/render/gpu/scene';
import { GpuTracer, type GpuSession } from '../../src/render/gpu/tracer';
import type { GpuFeatures } from '../../src/render/gpu/scene';
import { crossScene, type Crossed } from './gpu-cross';
import { GPU_CASES, GPU_CONTROLS } from './gpu-scene';

const base64 = (b: Uint8Array): string => {
  let s = '';
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return btoa(s);
};

declare global {
  interface Window {
    gpuReady?: boolean;
    gpuOpen?: (software: boolean) => Promise<string | null>;
    gpuRun?: (name: string, samples: number, size: [number, number] | null, without?: (keyof GpuFeatures)[], everything?: boolean) => Promise<{ gaps: string[]; transparent: boolean; width: number; height: number; sum: string; lum2: string; samples: number; seconds: number; begin: number; rsb: string }>;
    /** G4: the sums of `hdri` begun alone, and begun while another session puts other parts in the place of its own, which were on the card. */
    gpuTogether?: (software: boolean) => Promise<{ alone: string; together: string }>;
    /** G7, G8: the programs and the patterns of a scene, the shader's numbers against the reference's, at `count` points each. */
    gpuCross?: (name: string, count: number) => Promise<Crossed[]>;
    gpuCases?: string[];
    gpuControls?: Record<string, string>;
  }
}

let tracer: GpuTracer | null = null;
/** G11: the page's own rt.wasm, which prepares a camera's lens and glass for the card as the app does (render/gpu/camera.ts). */
let engine: Promise<WebAssembly.Exports> | null = null;
const rtWasm = (): Promise<WebAssembly.Exports> => (engine ??= fetch('/engine/rt.wasm').then(async (r) => (await WebAssembly.instantiate(await r.arrayBuffer(), {})).instance.exports));
/** The scene as the card gets it: with its camera's block when it has a lens or a glass. */
export async function forCard(scene: ReturnType<(typeof GPU_CASES)[string]>): Promise<typeof scene> {
  if (!wantsCameraBlock(scene.camera)) return scene;
  const gpu = readCameraBlock((await rtWasm()) as never, cameraGpuRsb(scene));
  if (!gpu) throw new Error('the engine refuses this camera');
  return { ...scene, camera: { ...scene.camera, gpu } } as typeof scene;
}
window.gpuCases = Object.keys(GPU_CASES);
window.gpuControls = GPU_CONTROLS;
window.gpuOpen = async (software) => {
  tracer = await GpuTracer.open({ software, decode: decodeEnvironment });
  return tracer?.name ?? null;
};
window.gpuRun = async (name, samples, size, without = [], everything = false) => {
  Object.assign(tracer!, { without, everything });
  let scene = GPU_CASES[name]();
  if (size) [scene.render.width, scene.render.height] = size;
  // The reference writes linear light with the exposure on: none.
  scene.render = { ...scene.render, exposureEv: 0, denoise: 0, adaptive: 0, edgeSupersample: 1, maxSeconds: 0 };
  const reference = scene;
  scene = await forCard(scene);
  const start = performance.now();
  const session = await tracer!.begin(scene);
  const t0 = performance.now();
  const r = (await session.pass(samples))!;
  const seconds = (performance.now() - t0) / 1000;
  session.end();
  return { gaps: gpuGaps(scene), transparent: scene.environment.backgroundMode === 2, width: scene.render.width, height: scene.render.height, sum: base64(new Uint8Array(r.sum.slice().buffer)), lum2: base64(new Uint8Array(r.lum2.slice().buffer)), samples, seconds, begin: (t0 - start) / 1000, rsb: base64(writeRsb(reference)) };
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
