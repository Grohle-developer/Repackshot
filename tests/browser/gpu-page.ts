// The page of the GPU tracer's checks (tools/gpu-check.mjs): renders the scenes of gpu-scene.ts on the graphics card and
// hands out the sums, and each scene as the engine's file, for the reference.

import { writeRsb } from '../../src/io/rsb';
import { gpuGaps } from '../../src/render/gpu/scene';
import { GpuTracer } from '../../src/render/gpu/tracer';
import { GPU_CASES } from './gpu-scene';

const base64 = (b: Uint8Array): string => {
  let s = '';
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return btoa(s);
};

declare global {
  interface Window {
    gpuReady?: boolean;
    gpuOpen?: (software: boolean) => Promise<string | null>;
    gpuRun?: (name: string, samples: number, size: [number, number] | null) => Promise<{ gaps: string[]; transparent: boolean; width: number; height: number; sum: string; lum2: string; samples: number; seconds: number; rsb: string }>;
    gpuCases?: string[];
  }
}

let tracer: GpuTracer | null = null;
window.gpuCases = Object.keys(GPU_CASES);
window.gpuOpen = async (software) => {
  tracer = await GpuTracer.open({ software });
  return tracer?.name ?? null;
};
window.gpuRun = async (name, samples, size) => {
  const scene = GPU_CASES[name]();
  if (size) [scene.render.width, scene.render.height] = size;
  // The reference writes linear light with the exposure on: none.
  scene.render = { ...scene.render, exposureEv: 0, denoise: 0, adaptive: 0, edgeSupersample: 1, maxSeconds: 0 };
  const session = await tracer!.begin(scene);
  const t0 = performance.now();
  const r = (await session.pass(samples))!;
  const seconds = (performance.now() - t0) / 1000;
  session.end();
  return { gaps: gpuGaps(scene), transparent: scene.environment.backgroundMode === 2, width: scene.render.width, height: scene.render.height, sum: base64(new Uint8Array(r.sum.slice().buffer)), lum2: base64(new Uint8Array(r.lum2.slice().buffer)), samples, seconds, rsb: base64(writeRsb(scene)) };
};
window.gpuReady = true;
