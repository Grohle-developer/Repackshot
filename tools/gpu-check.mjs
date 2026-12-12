#!/usr/bin/env node
// Check of the GPU tracer against the engine (phase G1), on this computer's graphics card:
//
//   cargo build --release -p rt-cli (in engine/) && node tools/gpu-check.mjs [--samples 4096] [--only plastics,lights] [--speed] [--sheet docs/ui/gpu-cpu.png]
//
//   Each scene of tests/browser/gpu-scene.ts is rendered on the GPU (src/render/gpu, in a page of the local Chromium) and
//   by `rt`, the reference (32-bit TIFF, linear light), with as many samples. Reported: the mean of each over the whole
//   picture (their ratio is the bias: light lost or won), and the differences of blocks of 8 × 8 pixels, over the
//   reference's mean (the noise of both averages out in them): their root mean square and their 99th percentile. It
//   fails when a mean is off by more than 0.5 % (a channel), or the blocks by more than 2 % (RMS) at 4096
//   samples, more with fewer, as noise goes.
//   A scene of a software adapter (--software) proves the shader, not the speed.
//
//   --controls  (G4) also every feature of the shader switched off on the scene that is for it: that comparison must fail.
//               (G6) And the shader with everything on three scenes that need none of it: the same picture.
//   --speed  also the example at 1920 × 1080: million samples a second of the GPU and of `rt` with every core.
//   --cross  (G7, G8) instead of the pictures: the programs and the patterns of each scene that has them, the shader's own
//            numbers at 4000 points each against the page's reference interpreter (tests/browser/gpu-cross.ts). It fails
//            when a number is more than 0.02 away, or more than one in 200 is more than 0.001 away.
//
// The cut-out's reference (`catcher`) is the engine's WebAssembly module (npm run engine:build), with 512 samples at most
// (--wasm-samples).
// Results: out/gpu-check.json; --sheet writes the two pictures of every scene and their difference × 10.

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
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
const OUT = join(ROOT, 'out', 'gpu-check');
mkdirSync(OUT, { recursive: true });
// REPACKSHOT_RT: the reference engine, when it was built somewhere else.
const rt = [process.env.REPACKSHOT_RT, ...['rt.exe', 'rt'].map((n) => join(ROOT, 'engine/target/release', n))].find((f) => f && existsSync(f));
if (!rt) throw new Error('no reference engine: cargo build --release -p rt-cli in engine/');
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
  const strips = tags[273].map((o, i) => b.subarray(o, o + tags[279][i]));
  const all = Buffer.concat(strips);
  const data = new Float32Array(all.length / 4);
  for (let i = 0; i < data.length; i++) data[i] = all.readFloatLE(i * 4);
  return { width: tags[256][0], height: tags[257][0], channels: tags[277][0], data, extra: tags[338]?.[0] };
}

/** The reference of a scene of transparent background, whose alpha `rt` does not write: the engine's module, one thread. */
async function referenceWasm(rsb, samples, width, height) {
  const { loadRt, renderWithPasses } = await server.ssrLoadModule('/tests/wasm-engine.ts');
  const t0 = process.hrtime.bigint();
  const { image } = renderWithPasses(await loadRt(), new Uint8Array(Buffer.from(rsb, 'base64')), width, height, samples, 0);
  return { image: image.sum.map((v) => v / samples), seconds: Number(process.hrtime.bigint() - t0) / 1e9 };
}

/** The reference of a scene: RGBA, premultiplied as the GPU's. */
function reference(name, rsb, samples, width, height) {
  const file = join(OUT, `${name}.rsb`);
  const tif = join(OUT, `${name}.tif`);
  writeFileSync(file, Buffer.from(rsb, 'base64'));
  // GPU_CHECK_REFCACHE: the reference of a scene that has not changed (the same file, samples and engine) is not rendered again (for breaking the shader on purpose, many times).
  const key = createHash('sha1').update(rsb).update(String(samples)).update(readFileSync(rt)).digest('hex').slice(0, 16);
  const cached = join(OUT, `cache-${name}-${key}`);
  let seconds;
  if (process.env.GPU_CHECK_REFCACHE && existsSync(`${cached}.tif`)) {
    writeFileSync(tif, readFileSync(`${cached}.tif`));
    seconds = Number(readFileSync(`${cached}.txt`, 'utf8'));
  } else {
    const t0 = process.hrtime.bigint();
    execFileSync(rt, [file, '-o', tif, '--samples', String(samples), '--bits', '32'], { stdio: 'pipe' });
    seconds = Number(process.hrtime.bigint() - t0) / 1e9;
    if (process.env.GPU_CHECK_REFCACHE) {
      writeFileSync(`${cached}.tif`, readFileSync(tif));
      writeFileSync(`${cached}.txt`, String(seconds));
    }
  }
  const t = readTiff(tif);
  if (t.width !== width || t.height !== height) throw new Error(`${name}: the reference is ${t.width}×${t.height}`);
  const out = new Float32Array(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    const a = t.channels === 4 ? t.data[i * 4 + 3] : 1;
    for (let c = 0; c < 3; c++) out[i * 4 + c] = t.data[i * t.channels + c] * (t.extra === 2 ? a : 1);
    out[i * 4 + 3] = a;
  }
  return { image: out, seconds };
}

function compare(a, b, w, h) {
  const mean = (x, c) => {
    let s = 0;
    for (let i = c; i < x.length; i += 4) s += x[i];
    return s / (w * h);
  };
  const means = [0, 1, 2, 3].map((c) => [mean(a, c), mean(b, c)]);
  const level = (means[0][1] + means[1][1] + means[2][1]) / 3;
  const errors = [];
  const worst = [];
  for (let y = 0; y + 8 <= h; y += 8) {
    for (let x = 0; x + 8 <= w; x += 8) {
      for (let c = 0; c < 3; c++) {
        let d = 0;
        let m = 0;
        for (let j = 0; j < 8; j++) for (let i = 0; i < 8; i++) (d += a[((y + j) * w + x + i) * 4 + c] - b[((y + j) * w + x + i) * 4 + c]), (m += b[((y + j) * w + x + i) * 4 + c]);
        errors.push(Math.abs(d / 64) / level);
        if (process.env.GPU_CHECK_WORST) worst.push({ x, y, c, gpu: (m + d) / 64, ref: m / 64, e: Math.abs(d / 64) / level });
      }
    }
  }
  if (process.env.GPU_CHECK_WORST) console.log(worst.sort((p, q) => q.e - p.e).slice(0, Number(process.env.GPU_CHECK_WORST)).map((q) => `  block ${q.x},${q.y} ch${q.c}: gpu ${q.gpu.toFixed(3)} ref ${q.ref.toFixed(3)} (${(q.e * 100).toFixed(0)}%)`).join(String.fromCharCode(10)));
  errors.sort((x, y) => x - y);
  return { bias: means.map(([x, y]) => (y > 0 ? x / y - 1 : 0)), rms: Math.sqrt(errors.reduce((s, e) => s + e * e, 0) / errors.length), p99: errors[Math.floor(errors.length * 0.99)] };
}

const server = await createServer({ root: ROOT, configFile: false, logLevel: 'error', server: { host: '127.0.0.1', port: 0, hmr: false } });
await server.listen();
const browser = await chromium.launch({ executablePath: process.env.REPACKSHOT_CHROMIUM, headless: true, args: ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist'] });
const results = { samples: SAMPLES, cases: {} };
const pictures = [];
let ok = true;
try {
  const page = await browser.newPage();
  page.on('console', (m) => ['error', 'warning'].includes(m.type()) && console.log(`page: ${m.text().slice(0, 1500)}`));
  page.on('pageerror', (e) => console.log(`page: ${e}`));
  await page.goto(`${server.resolvedUrls.local[0]}tests/browser/gpu.html`);
  await page.waitForFunction(() => window.gpuReady === true, null, { timeout: 60000 });
  results.adapter = await page.evaluate((s) => window.gpuOpen(s), args.includes('--software'));
  if (!results.adapter) throw new Error('no WebGPU here');
  console.log(`adapter: ${results.adapter}; ${SAMPLES} samples`);
  const only = opt('only', '');
  const names = (await page.evaluate(() => window.gpuCases)).filter((n) => !only || only.split(',').includes(n));
  const floats = (s) => {
    const b = Buffer.from(s, 'base64');
    return new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.length));
  };
  if (args.includes('--cross')) {
    // A thread or a pore is averaged away in a picture: here every number of every instruction is compared.
    for (const name of names) {
      const list = await page.evaluate(([n, k]) => window.gpuCross(n, k), [name, Number(opt('points', '4000'))]);
      for (const c of list) {
        const good = c.worst <= 0.02 && c.off <= 0.005;
        ok &&= good;
        console.log(`${good ? 'ok  ' : 'FAIL'} ${name}: ${c.what}: ${c.points} points, mean difference ${c.mean.toExponential(1)}, ${(c.off * 100).toFixed(2)}% over 0.001, worst ${c.worst.toExponential(1)}${c.worst > 1e-3 ? ` (${c.where})` : ''}`);
      }
      results.cases[name] = list;
    }
    names.length = 0;
  }
  const runs = names.map((name) => ({ name, without: [] }));
  if (args.includes('--controls')) runs.push(...Object.entries(await page.evaluate(() => window.gpuControls)).map(([feature, name]) => ({ name, without: [feature] })).filter((r) => names.includes(r.name)));
  if (args.includes('--controls')) runs.push(...['plastics', 'lens', 'hdri'].filter((n) => names.includes(n)).map((name) => ({ name, without: [], everything: true })));
  for (const { name, without, everything = false } of runs) {
    const r = await page.evaluate(([n, s, w, e]) => window.gpuRun(n, s, null, w, e), [name, SAMPLES, without, everything]);
    const gpu = floats(r.sum).map((v) => v / r.samples);
    const ref = r.transparent ? await referenceWasm(r.rsb, Math.min(SAMPLES, Number(opt('wasm-samples', '512'))), r.width, r.height) : reference(name, r.rsb, SAMPLES, r.width, r.height);
    const c = compare(gpu, ref.image, r.width, r.height);
    // The blocks' noise falls with the square root of the samples (the fewest of the two): 2 % at 4096.
    const limit = 0.02 * Math.sqrt(4096 / (r.transparent ? Math.min(SAMPLES, Number(opt('wasm-samples', '512'))) : SAMPLES));
    const same = r.gaps.length === 0 && c.bias.every((b) => Math.abs(b) < 0.005) && c.rms < limit;
    const good = without.length > 0 ? !same : same;
    ok &&= good;
    results.cases[without.length > 0 ? `${name} without ${without}` : everything ? `${name} with everything` : name] = { ...c, gaps: r.gaps, gpuBegin: r.begin, gpuSeconds: r.seconds, cpuSeconds: ref.seconds };
    if (without.length > 0) {
      console.log(`${good ? 'ok  ' : 'FAIL'} control: ${name} without ${without}: means ${c.bias.map((b) => `${(b * 100).toFixed(2)}%`).join(' ')}  blocks rms ${(c.rms * 100).toFixed(2)}%`);
      continue;
    }
    console.log(`${good ? 'ok  ' : 'FAIL'} ${`${name}${everything ? ' (everything)' : ''}`.padEnd(9)} means ${c.bias.map((b) => `${(b * 100).toFixed(2)}%`).join(' ')}  blocks rms ${(c.rms * 100).toFixed(2)}% p99 ${(c.p99 * 100).toFixed(2)}%  gpu ${r.seconds.toFixed(1)} s cpu ${ref.seconds.toFixed(1)} s${r.gaps.length ? `  gaps ${r.gaps}` : ''}`);
    if (!everything && opt('sheet', '')) {
      // The three pictures of the sheet, as bytes: over the background they would be shown on, and their difference × 10.
      const enc = (v) => 255 * (v <= 0.0031308 ? 12.92 * v : 1.055 * Math.min(1, v) ** (1 / 2.4) - 0.055);
      const bytes = (f) => Buffer.from(Uint8ClampedArray.from({ length: gpu.length }, (_, i) => (i % 4 === 3 ? 255 : enc(f(i, i - (i % 4) + 3))))).toString('base64');
      pictures.push({ name, w: r.width, h: r.height, shown: [bytes((i, a) => gpu[i] + (1 - gpu[a])), bytes((i, a) => ref.image[i] + (1 - ref.image[a])), bytes((i) => 10 * Math.abs(gpu[i] - ref.image[i]))] });
    }
  }
  if (args.includes('--speed')) {
    const r = await page.evaluate(() => window.gpuRun('example', 1024, [1920, 1080]));
    const ref = reference('speed', r.rsb, 256, 1920, 1080);
    const rate = (n, s) => (1920 * 1080 * n) / s / 1e6;
    results.speed = { gpu: rate(r.samples, r.seconds), cpu: rate(256, ref.seconds) };
    console.log(`example at 1920×1080: GPU ${results.speed.gpu.toFixed(0)} M samples/s, rt ${results.speed.cpu.toFixed(1)} (its start included)`);
  }
  if (opt('sheet', '')) {
    const sheet = await browser.newPage({ viewport: { width: 1010, height: 400 } });
    await sheet.setContent('<body style="margin:8px;font:12px sans-serif;background:#fff;color:#111"></body>');
    await sheet.evaluate((list) => {
      const grid = document.createElement('div');
      grid.style.cssText = 'display:grid;grid-template-columns:repeat(3,auto);gap:6px;justify-content:start';
      for (const t of ['GPU', 'CPU (rt)', 'difference × 10']) grid.append(Object.assign(document.createElement('b'), { textContent: t }));
      for (const p of list) {
        for (const shown of p.shown) {
          const c = Object.assign(document.createElement('canvas'), { width: p.w, height: p.h, title: p.name });
          const g = c.getContext('2d');
          const d = g.createImageData(p.w, p.h);
          d.data.set(Uint8Array.from(atob(shown), (ch) => ch.charCodeAt(0)));
          g.putImageData(d, 0, 0);
          grid.append(c);
        }
      }
      document.body.append(grid);
    }, pictures);
    await sheet.screenshot({ path: resolve(ROOT, opt('sheet', '')), fullPage: true });
  }
} finally {
  await browser.close();
  await server.close();
  writeFileSync(join(ROOT, 'out', 'gpu-check.json'), JSON.stringify(results, null, 1));
}
console.log(ok ? 'the GPU and the engine give the same picture' : 'the GPU and the engine differ');
process.exit(ok ? 0 : 1);
