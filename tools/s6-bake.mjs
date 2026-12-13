#!/usr/bin/env node
// S6: how long the gas takes to bake in the engine's WebAssembly module, per grid level (npm run engine:build first):
//
//   node tools/s6-bake.mjs [--frames 12] [--levels 48,64,96] [--simd] [--cache]
//
// Bakes `frames` frames of the default smoke at each level in a fresh instance of public/engine/rt.wasm (rt-simd.wasm with --simd) and prints the
// milliseconds a frame (the first frame is the box at rest and is not counted), the packed bytes of the last frame and what a bake of the
// presets' length (4 s at 24 fps: 97 frames) comes to (with --cache, and its size: it bakes all 97). The numbers in the ROADMAP's S6 paragraph are this tool's.

import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const frames = Number(opt('frames', '12'));
const levels = opt('levels', '48,64,96').split(',').map(Number);
const file = args.includes('--simd') ? 'rt-simd.wasm' : 'rt.wasm';
const { instance } = await WebAssembly.instantiate(readFileSync(join(ROOT, 'public/engine', file)), {});
const rt = instance.exports;

/** The GAS1 block of the default gas (rt_sim::gas::GasParams::default) at a level. */
function block(res) {
  const out = new Uint8Array(104);
  out.set([0x47, 0x41, 0x53, 0x31]);
  const v = new DataView(out.buffer);
  const words = [res, 300, 1, 24, 1, 40, 0.5, 0.5, 12, 30, 1, 1, 0.3, 0.5, 0.05, 4, 0.2, 4, 0.4, 0.8, 0.05, 0, 0, 1, 0];
  const ints = new Set([0, 2, 4, 5, 23, 24]);
  words.forEach((w, i) => (ints.has(i) ? v.setUint32(4 + 4 * i, w, true) : v.setFloat32(4 + 4 * i, w, true)));
  return out;
}

console.log(`${file}, ${frames} frames a level`);
for (const res of levels) {
  const b = block(res);
  const ptr = rt.rt_alloc(b.length);
  new Uint8Array(rt.memory.buffer, ptr, b.length).set(b);
  const handle = rt.gas_new(ptr, b.length);
  rt.rt_free(ptr, b.length);
  if (!handle) throw new Error(`gas_new failed at ${res}`);
  rt.gas_step(handle, 1);
  const t0 = performance.now();
  rt.gas_step(handle, frames - 1);
  const ms = (performance.now() - t0) / (frames - 1);
  const bytes = rt.gas_frame(handle);
  // The whole cache of a bake of 97 frames (--cache): the packed frames' sizes added up as they are baked.
  let total = bytes;
  if (args.includes('--cache')) {
    total = rt.gas_frame(handle);
    for (let f = frames; f < 97; f++) {
      rt.gas_step(handle, 1);
      total += rt.gas_frame(handle);
    }
  }
  rt.gas_free(handle);
  console.log(`${res}^3: ${ms.toFixed(0)} ms a frame, ${(bytes / 1024).toFixed(1)} KB packed, 97 frames in ${((ms * 96) / 1000).toFixed(0)} s${args.includes('--cache') ? `, the cache of 97 frames ${(total / 1024).toFixed(0)} KB (${((total * 4) / 3 / 1024).toFixed(0)} KB as base64)` : ''}`);
}
