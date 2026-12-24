#!/usr/bin/env node
// G16: the card against the engine over many seeds, for what one render cannot tell from noise: a light whose block is a spike smaller
// than a pixel (a delta light's highlight on smooth glass, tests/browser/gpu-scene.ts TIMED_CASES `highlightGlass`, `highlightSpot`).
//
//   node tools/gpu-seeds.mjs [--only highlightGlass,highlightSpot] [--samples 4096] [--seeds 16] [--blocks 3] [--block 104,80]
//
//   Each scene is rendered K times on the card (src/render/gpu, in a page of the local Chromium) and K times by `rt` (REPACKSHOT_RT, or
//   engine/target/release), each render with a seed of its own and the same samples. Reported, for the whole picture and for the brightest
//   8 x 8 blocks of the engine's renders (and --block x,y): the mean of each side over its K renders and its standard error. Both sides are
//   unbiased estimates of the same picture when they agree within their errors; a bias shows as a difference that stays while the errors
//   shrink. It fails when a mean differs by more than four of the two errors together and by more than 2 % (0.5 % for the whole picture).
//
//   One render of a spike's block is off by 5 % or more at 4096 samples, and every render with the scene's own seed gives the same value:
//   G15 compared one of each side and saw a bias of 20 % where there is none.

import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { createServer } from 'vite';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const SAMPLES = Number(opt('samples', '4096'));
const SEEDS = Number(opt('seeds', '16'));
const NAMES = opt('only', 'highlightGlass,highlightSpot').split(',');
const OUT = join(ROOT, 'out', 'gpu-seeds');
mkdirSync(OUT, { recursive: true });
const rt = [process.env.REPACKSHOT_RT, ...['rt.exe', 'rt'].map((n) => join(ROOT, 'engine/target/release', n))].find((f) => f && existsSync(f));
if (!rt) throw new Error('no engine: cargo build --release -p rt-cli in engine/ (or REPACKSHOT_RT)');
if (!process.env.REPACKSHOT_CHROMIUM) throw new Error('set REPACKSHOT_CHROMIUM to a Chromium with WebGPU');

/** The floats of an uncompressed 32-bit TIFF of ours: RGB or RGBA, rows from the top. */
function readTiff(path) {
  const b = readFileSync(path);
  const at = b.readUInt32LE(4);
  const size = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8 };
  const tags = {};
  for (let i = 0; i < b.readUInt16LE(at); i++) {
    const e = at + 2 + i * 12;
    const [type, n] = [b.readUInt16LE(e + 2), b.readUInt32LE(e + 4)];
    const from = size[type] * n > 4 ? b.readUInt32LE(e + 8) : e + 8;
    tags[b.readUInt16LE(e)] = Array.from({ length: n }, (_, k) => (type === 3 ? b.readUInt16LE(from + 2 * k) : type === 4 ? b.readUInt32LE(from + 4 * k) : 0));
  }
  const all = Buffer.concat(tags[273].map((o, i) => b.subarray(o, o + tags[279][i])));
  const data = new Float32Array(all.length / 4);
  for (let i = 0; i < data.length; i++) data[i] = all.readFloatLE(i * 4);
  return { width: tags[256][0], height: tags[257][0], channels: tags[277][0], data };
}
const floats = (s) => {
  const b = Buffer.from(s, 'base64');
  return new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.length));
};
/** The mean of a list and its standard error. */
const stat = (v) => {
  const m = v.reduce((a, b) => a + b, 0) / v.length;
  const sd = Math.sqrt(v.reduce((a, b) => a + (b - m) ** 2, 0) / Math.max(1, v.length - 1));
  return { mean: m, error: sd / Math.sqrt(v.length) };
};

const server = await createServer({ root: ROOT, configFile: false, logLevel: 'error', server: { host: '127.0.0.1', port: 0, hmr: false, watch: null } });
await server.listen();
const browser = await chromium.launch({ executablePath: process.env.REPACKSHOT_CHROMIUM, headless: true, args: ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist'] });
let ok = true;
const results = { samples: SAMPLES, seeds: SEEDS, scenes: {} };
try {
  const page = await browser.newPage();
  page.on('pageerror', (e) => console.log(`page: ${e}`));
  await page.goto(`${server.resolvedUrls.local[0]}tests/browser/gpu.html`);
  await page.waitForFunction(() => window.gpuReady === true, null, { timeout: 60000 });
  results.adapter = await page.evaluate(() => window.gpuOpen(false));
  if (!results.adapter) throw new Error('no WebGPU here');
  console.log(`adapter: ${results.adapter}; ${SEEDS} seeds of ${SAMPLES} samples on each side`);
  for (const name of NAMES) {
    const [cards, cpus] = [[], []];
    let [w, h] = [0, 0];
    for (let k = 0; k < SEEDS; k++) {
      // The seed moved by the same amount on both sides (not the same numbers: each draws its own).
      const delta = 1000 * k + 1;
      const r = await page.evaluate(([n, s, sd]) => window.gpuRun(n, s, null, [], false, sd), [name, SAMPLES, delta]);
      [w, h] = [r.width, r.height];
      cards.push(floats(r.sum).map((v) => v / r.samples));
      const rsb = await page.evaluate(([n, d]) => window.gpuSeeded(n, d), [name, delta]);
      const file = join(OUT, `${name}.rsb`);
      const tif = join(OUT, `${name}.tif`);
      writeFileSync(file, Buffer.from(rsb, 'base64'));
      execFileSync(rt, [file, '-o', tif, '--bits', '32', '--samples', String(SAMPLES)], { stdio: 'pipe' });
      const t = readTiff(tif);
      const x = new Float32Array(w * h * 4);
      for (let i = 0; i < w * h; i++) for (let c = 0; c < 3; c++) x[i * 4 + c] = t.data[i * t.channels + c];
      cpus.push(x);
    }
    const block = (img, bx, by) => {
      let s = 0;
      for (let j = 0; j < 8; j++) for (let i = 0; i < 8; i++) for (let c = 0; c < 3; c++) s += img[((by + j) * w + bx + i) * 4 + c];
      return s / 192;
    };
    const whole = (img) => {
      let s = 0;
      for (let i = 0; i < w * h; i++) for (let c = 0; c < 3; c++) s += img[i * 4 + c];
      return s / (3 * w * h);
    };
    const list = [];
    for (let y = 0; y + 8 <= h; y += 8) for (let x = 0; x + 8 <= w; x += 8) list.push([x, y, cpus.reduce((a, im) => a + block(im, x, y), 0)]);
    list.sort((a, b) => b[2] - a[2]);
    const chosen = list.slice(0, Number(opt('blocks', '3'))).map(([x, y]) => [x, y]);
    const asked = opt('block', '') ? opt('block', '').split(',').map(Number) : null;
    if (asked && !chosen.some(([x, y]) => x === asked[0] && y === asked[1])) chosen.unshift(asked);
    const rows = [['whole picture', cards.map(whole), cpus.map(whole), 0.005], ...chosen.map(([x, y]) => [`block ${x},${y}`, cards.map((im) => block(im, x, y)), cpus.map((im) => block(im, x, y)), 0.02])];
    console.log(`${name} (${w} x ${h})`);
    results.scenes[name] = [];
    for (const [what, a, b, floor] of rows) {
      const [card, engine] = [stat(a), stat(b)];
      const off = engine.mean > 0 ? card.mean / engine.mean - 1 : 0;
      const spread = Math.hypot(card.error, engine.error);
      const good = Math.abs(card.mean - engine.mean) <= Math.max(4 * spread, floor * Math.abs(engine.mean));
      ok &&= good;
      results.scenes[name].push({ what, card, engine, off });
      console.log(`  ${good ? 'ok  ' : 'FAIL'} ${what.padEnd(16)} card ${card.mean.toFixed(4)} ± ${card.error.toFixed(4)}  rt ${engine.mean.toFixed(4)} ± ${engine.error.toFixed(4)}  (${(off * 100).toFixed(1)} % ± ${((spread / Math.max(1e-30, engine.mean)) * 100).toFixed(1)} %; one render of each: card ${a[0].toFixed(4)} rt ${b[0].toFixed(4)})`);
    }
  }
} finally {
  await browser.close();
  await server.close();
  writeFileSync(join(ROOT, 'out', 'gpu-seeds.json'), JSON.stringify(results, null, 1));
}
console.log(ok ? 'the card and the engine agree within their noise' : 'the card and the engine differ');
process.exit(ok ? 0 : 1);
