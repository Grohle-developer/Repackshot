#!/usr/bin/env node
// O7: the sheet of a generated lens (docs/ui/o7-lens-generator.png): a double Gauss made by Add ▸ Lens (from a prescription),
// 50 mm, lit by a long strip softbox above and a small frontal kicker, rendered by `rt` (the engine) from the project the
// application would save: front-on and at three-quarters, uncoated (the lens glass) and coated (the multicoat). The scene is
// made with the application's own code (core/lens-stack.ts, the store, the studio and the scene export of the CLI).
//
//   node tools/o7-sheet.mjs [--samples 256] [--width 640] [--out docs/ui/o7-lens-generator.png] [--prescription key] [--only name]
//
// Needs `rt` (cargo build --release -p rt-cli in engine/). The PNG is written here (no browser needed).

import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import { decodePng, encodePng } from './png-util.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const SAMPLES = Number(opt('samples', '256'));
const W = Number(opt('width', '640'));
const H = Math.round((W * 3) / 4);
const OUT = resolve(ROOT, opt('out', 'docs/ui/o7-lens-generator.png'));
const PRESCRIPTION = opt('prescription', 'double_gauss_normal');
const ONLY = opt('only', '');
const FOCAL = Number(opt('focal', '200'));
const FSTOP = Number(opt('fstop', '64'));
const WORK = join(ROOT, 'out', 'o7-sheet');
mkdirSync(WORK, { recursive: true });
const rt = [process.env.REPACKSHOT_RT, ...['rt.exe', 'rt'].map((n) => join(ROOT, 'engine/target/release', n))].find((f) => f && existsSync(f));
if (!rt) throw new Error('no reference engine: cargo build --release -p rt-cli in engine/');

const server = await createServer({ root: ROOT, configFile: false, logLevel: 'error', server: { middlewareMode: true }, appType: 'custom' });
const panels = [];
try {
  const { createInitialState, createStore } = await server.ssrLoadModule('/src/core/store.ts');
  const { buildLensStack, addLensStack } = await server.ssrLoadModule('/src/core/lens-stack.ts');
  const { sceneBytes } = await server.ssrLoadModule('/src/cli/project-job.ts');
  const { libraryKey } = await server.ssrLoadModule('/src/core/lighting.ts');

  // A long strip softbox above and a small frontal kicker almost on the camera's axis (the MACRO_MOUNT's fill).
  const setup = {
    key: libraryKey('o7'),
    name: 'O7 strip and kicker',
    world: 'STUDIO',
    lights: [
      { role: 'KEY', size: 0.5, sizeY: 4, az: 24, el: 4, dist: 4.5, share: 0.55, spread: 120 },
      { role: 'FILL', shape: 'DISK', size: 0.4, az: 5, el: 3, dist: 5, share: 0.3, spread: 160 },
      { role: 'RIM', size: 8, sizeY: 1, az: 20, el: 70, dist: 5, share: 0.15, spread: 120 },
    ],
  };
  const variants = [
    { name: 'front, uncoated', coated: false, az: 0, el: 1 },
    { name: 'three-quarter, uncoated', coated: false, az: -38, el: 14 },
    { name: 'front, coated', coated: true, az: 0, el: 1 },
    { name: 'three-quarter, coated', coated: true, az: -38, el: 14 },
  ].filter((v) => !ONLY || v.name.includes(ONLY));

  for (const v of variants) {
    const store = createStore(createInitialState());
    const build = buildLensStack({ prescription: PRESCRIPTION, sizeMm: 50, coated: v.coated });
    addLensStack(store, build, 'Add lens');
    store.dispatch({ type: 'camera/frame' });
    const s = store.get();
    const cam = s.camera.cameras[s.camera.active];
    const dist = cam.distance * Number(opt('zoom', '0.5')) * (FOCAL / 85);
    store.dispatch({ type: 'camera/set', id: s.camera.active, patch: { azimuth: v.az, elevation: v.el, focalMm: FOCAL, distance: dist, fstop: FSTOP, focusDistance: Math.round(dist - 24) } });
    store.dispatch({ type: 'studio/setPreset', key: opt('studio', 'ELECTRONICS') });
    store.dispatch({ type: 'studio/applySetup', setup });
    // A product shot is lit by its lights: the room around the camera is dark (a coated lens shows that room in its glass).
    store.dispatch({ type: 'env/set', patch: { strength: Number(opt('env', '0.2')) } });
    const state = store.get();
    const bytes = sceneBytes(state, { width: W, height: H, samples: SAMPLES, ...(args.includes('--bounces') ? { advanced: { maxBounces: Number(opt('bounces', '8')), clampIndirect: Number(opt('clamp', '0')), seed: 1 } } : {}) });
    const file = join(WORK, `${v.name.replace(/[^a-z]+/g, '-')}.rsb`);
    const png = file.replace(/\.rsb$/, '.png');
    writeFileSync(file, bytes);
    const t0 = Date.now();
    execFileSync(rt, [file, '-o', png, '--samples', String(SAMPLES), '--size', `${W}x${H}`, ...(opt('denoise', '1') === '1' ? ['--denoise'] : [])], { stdio: 'pipe' });
    const img = decodePng(readFileSync(png));
    panels.push({ name: v.name, img });
    console.log(`${v.name}: ${((Date.now() - t0) / 1000).toFixed(1)} s`);
  }
} finally {
  await server.close();
}

const COLS = Math.min(2, panels.length);
const ROWS = Math.ceil(panels.length / COLS);
const GAP = 6;
const SW = COLS * W + (COLS - 1) * GAP;
const SH = ROWS * H + (ROWS - 1) * GAP;
const sheet = new Uint8Array(SW * SH * 4).fill(255);
panels.forEach((p, k) => {
  const ox = (k % COLS) * (W + GAP);
  const oy = Math.floor(k / COLS) * (H + GAP);
  for (let y = 0; y < H; y++) sheet.set(p.img.rgba.subarray(y * W * 4, (y + 1) * W * 4), ((oy + y) * SW + ox) * 4);
});
mkdirSync(dirname(OUT), { recursive: true });
writeFileSync(OUT, encodePng(SW, SH, sheet));
console.log(`${PRESCRIPTION}, ${SAMPLES} spp, panels ${W} x ${H}: ${panels.map((p) => p.name).join(' | ')}`);
console.log(`wrote ${OUT}`);
