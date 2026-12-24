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
//   --without KEYS  (O7) the scenes of --only with those features of the shader switched off (NESTED, GLASS...): what a control does, on any scene.
//   --noise  (G16) also the noise at equal samples: each side a second time with another seed, and the blocks' RMS of the two over the root
//            of two (no reference in it). The card's must be at most 1.25 times the engine's: a sampling the engine does and the card does not
//            (K4's portals, say) changes no mean, only the noise. A control (--controls, --without) then fails on the noise as well.
//   --speed  also the example at 1920 × 1080: million samples a second of the GPU and of `rt` with every core.
//   --adaptive  (G14) instead of the pictures: Finish by Noise by blocks, run by the page's own loop (render/schedule.ts, render/adaptive.ts) on the card
//            and on the engine's module (one thread, tests/browser/gpu-adaptive.ts): the samples of every block, the rounds, the stop and the noise the
//            image ends at, compared in distribution (the two noises differ, so the counts do: the means within 15 %, the correlation of the blocks'
//            counts over 0.8), and the finished images' means (0.5 %) and blocks (against the noise they were stopped at). --size, --target, --cap.
//   --passes  (G14) instead of the pictures: every pass the engine writes (--keys), on the card and on the engine's module with the same samples (--wasm-samples),
//            the passes of the centre ray pixel by pixel, the others as the pictures are, and the light groups together against the image.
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

/** G14: the passes the native engine writes for a scene that asks for them (RPP1: 32 bytes, then the planes of the mask in key order). */
function readRpp(path, keys) {
  const b = readFileSync(path);
  if (b.toString('latin1', 0, 4) !== 'RPP1') throw new Error(`${path} is no RPP1`);
  const [width, height, mask] = [b.readUInt32LE(8), b.readUInt32LE(12), b.readUInt32LE(16)];
  const channels = { albedo: 3, normal: 3, depth: 1, partId: 1, materialId: 1, coc: 1, alpha: 1, shadow: 1, reflection: 3 };
  const out = {};
  let at = 32;
  keys.forEach((key, i) => {
    if (!(mask & (1 << i))) return;
    const n = width * height * (channels[key] ?? 3);
    const view = Buffer.from(b.subarray(at, at + n * 4));
    out[key] = key === 'partId' || key === 'materialId' ? new Uint32Array(view.buffer, view.byteOffset, n) : new Float32Array(view.buffer, view.byteOffset, n);
    at += n * 4;
  });
  return { width, height, passes: out };
}

/** G14: the engine's passes of a scene file (the card's check wrote the passes it asks for into it). */
function referencePasses(name, rsb, samples, width, height) {
  const file = join(OUT, `${name}-passes.rsb`);
  writeFileSync(file, Buffer.from(rsb, 'base64'));
  const prefix = join(OUT, `${name}-passes`);
  const key = createHash('sha1').update(rsb).update(String(samples)).update(readFileSync(rt)).digest('hex').slice(0, 16);
  const cached = `${prefix}-${key}`;
  if (!(process.env.GPU_CHECK_REFCACHE && existsSync(`${cached}.rpp`))) {
    execFileSync(rt, [file, '-o', `${prefix}.tif`, '--samples', String(samples), '--bits', '32', '--ai-inputs', prefix], { stdio: 'pipe' });
    if (process.env.GPU_CHECK_REFCACHE) writeFileSync(`${cached}.rpp`, readFileSync(`${prefix}.rpp`));
  } else writeFileSync(`${prefix}.rpp`, readFileSync(`${cached}.rpp`));
  return readRpp(`${prefix}.rpp`, PASS_KEYS_ORDER);
}
/** G14: a pass as the sheet shows it: RGBA bytes (base64). */
function shownPass(key, plane, channels, n) {
  const enc = (v) => 255 * (v <= 0.0031308 ? 12.92 * v : 1.055 * Math.min(1, v) ** (1 / 2.4) - 0.055);
  let [lo, hi] = [Infinity, -Infinity];
  if (key === 'depth') for (const v of plane) if (Number.isFinite(v)) (lo = Math.min(lo, v)), (hi = Math.max(hi, v));
  const out = Buffer.alloc(n * 4, 255);
  for (let p = 0; p < n; p++) {
    for (let c = 0; c < 3; c++) {
      const v = plane[p * channels + (channels === 1 ? 0 : c)];
      out[p * 4 + c] = Math.max(0, Math.min(255, key === 'normal' ? 127.5 * (v + 1) : key === 'depth' ? (Number.isFinite(v) ? 255 * (1 - (v - lo) / Math.max(1e-6, hi - lo)) : 0) : key === 'alpha' || key === 'shadow' ? 255 * v : enc(v)));
    }
  }
  return out.toString('base64');
}
function diffPass(a, b, channels, n) {
  const out = Buffer.alloc(n * 4, 255);
  for (let p = 0; p < n; p++) for (let c = 0; c < 3; c++) out[p * 4 + c] = Math.max(0, Math.min(255, 10 * 255 * Math.abs((Number.isFinite(a[p * channels + (channels === 1 ? 0 : c)]) ? a[p * channels + (channels === 1 ? 0 : c)] : 0) - (Number.isFinite(b[p * channels + (channels === 1 ? 0 : c)]) ? b[p * channels + (channels === 1 ? 0 : c)] : 0))));
  return out.toString('base64');
}
const PASS_KEYS_ORDER = ['albedo', 'normal', 'depth', 'partId', 'materialId', 'coc', 'alpha', 'shadow', 'reflection', 'light1', 'light2', 'light3', 'light4', 'light5', 'light6', 'light7', 'light8'];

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

/** `weights`: each pixel's weight 0..1 (a block's error counts as much as the share of it that the weights say). `perBlock`: a block's error over its own light (and a quarter of the plane's mean, for the dark ones), not over the mean of all: the passes have highlights that dwarf it (G14). */
function compare(a, b, w, h, perBlock = false, weights = null) {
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
        let k = 0;
        for (let j = 0; j < 8; j++) for (let i = 0; i < 8; i++) (k += weights ? weights[(y + j) * w + x + i] : 1), (d += a[((y + j) * w + x + i) * 4 + c] - b[((y + j) * w + x + i) * 4 + c]), (m += b[((y + j) * w + x + i) * 4 + c]);
        errors.push((Math.abs(d / 64) / (perBlock ? Math.max(m / 64, 0) + 0.25 * level : level)) * (k / 64));
        if (process.env.GPU_CHECK_WORST) worst.push({ x, y, c, gpu: (m + d) / 64, ref: m / 64, e: Math.abs(d / 64) / level });
      }
    }
  }
  if (process.env.GPU_CHECK_WORST) console.log(worst.sort((p, q) => q.e - p.e).slice(0, Number(process.env.GPU_CHECK_WORST)).map((q) => `  block ${q.x},${q.y} ch${q.c}: gpu ${q.gpu.toFixed(3)} ref ${q.ref.toFixed(3)} (${(q.e * 100).toFixed(0)}%)`).join(String.fromCharCode(10)));
  errors.sort((x, y) => x - y);
  return { bias: means.map(([x, y]) => (y > 0 ? x / y - 1 : 0)), rms: Math.sqrt(errors.reduce((s, e) => s + e * e, 0) / errors.length), p99: errors[Math.floor(errors.length * 0.99)] };
}

const server = await createServer({ root: ROOT, configFile: false, logLevel: 'error', server: { host: '127.0.0.1', port: 0, hmr: false, watch: null } });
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
  if (args.includes('--adaptive')) {
    // G14: the blocks' samples of the card against the engine's, and the stop; the same loop on both.
    const { loadRt } = await server.ssrLoadModule('/tests/wasm-engine.ts');
    const { adaptiveRun, engineRenderer } = await server.ssrLoadModule('/tests/browser/gpu-adaptive.ts');
    const [aw, ah] = opt('size', '120x90').split('x').map(Number);
    const target = Number(opt('target', '0.02'));
    const cap = Number(opt('cap', '256'));
    const list = only ? names : ['plastics', 'glass', 'catcher', 'sky'];
    const stats = (c) => {
      const s = [...c].sort((x, y) => x - y);
      const q = (f) => s[Math.min(s.length - 1, Math.floor(f * s.length))];
      return { mean: c.reduce((x, y) => x + y, 0) / c.length, min: s[0], p10: q(0.1), p50: q(0.5), p90: q(0.9), max: s[s.length - 1] };
    };
    const pearson = (x, y) => {
      const [mx, my] = [x.reduce((a, b) => a + b, 0) / x.length, y.reduce((a, b) => a + b, 0) / y.length];
      let [sxy, sxx, syy] = [0, 0, 0];
      x.forEach((v, i) => ((sxy += (v - mx) * (y[i] - my)), (sxx += (v - mx) ** 2), (syy += (y[i] - my) ** 2)));
      return sxx > 0 && syy > 0 ? sxy / Math.sqrt(sxx * syy) : 1;
    };
    for (const name of list) {
      const g = await page.evaluate(([n, sz, t, c]) => window.gpuAdaptive(n, sz, t, c), [name, [aw, ah], target, cap]);
      const gpuImage = floats(g.image);
      const rt0 = await loadRt();
      const bytes = new Uint8Array(Buffer.from(g.rsb, 'base64'));
      const ptr = rt0.rt_alloc(bytes.length);
      new Uint8Array(rt0.memory.buffer, ptr, bytes.length).set(bytes);
      const handle = rt0.rt_scene_load(ptr, bytes.length);
      rt0.rt_free(ptr, bytes.length);
      const renderer = engineRenderer(rt0, handle, aw, ah);
      const c = await adaptiveRun({ width: aw, height: ah, ev: 0, target, cap }, renderer);
      renderer.free();
      rt0.rt_scene_free(handle);
      // The engine again with another seed: the noise the engine's own image has, which the card's may have as much of (a card whose extra samples are not new ones has more).
      const g2 = await page.evaluate(([n, sz, t, cp]) => window.gpuAdaptive(n, sz, t, cp, 1000), [name, [aw, ah], target, cap]);
      const rt2 = await loadRt();
      const bytes2 = new Uint8Array(Buffer.from(g2.rsb, 'base64'));
      const ptr2 = rt2.rt_alloc(bytes2.length);
      new Uint8Array(rt2.memory.buffer, ptr2, bytes2.length).set(bytes2);
      const handle2 = rt2.rt_scene_load(ptr2, bytes2.length);
      rt2.rt_free(ptr2, bytes2.length);
      const renderer2 = engineRenderer(rt2, handle2, aw, ah);
      const c2 = await adaptiveRun({ width: aw, height: ah, ev: 0, target, cap }, renderer2);
      renderer2.free();
      rt2.rt_scene_free(handle2);
      const own = compare(c2.image, c.image, aw, ah);
      // What the rounds gave: the light of the blocks both decided to go on with, against the engine's (a count off by one is 1 / n of it).
      let [sumG, sumC] = [0, 0];
      for (let y = 0; y < ah; y++) {
        for (let x = 0; x < aw; x++) {
          const b = Math.floor(y / 8) * Math.ceil(aw / 8) + Math.floor(x / 8);
          if (g.counts[b] > 16 && c.counts[b] > 16) for (let k = 0; k < 3; k++) (sumG += gpuImage[(y * aw + x) * 4 + k]), (sumC += c.image[(y * aw + x) * 4 + k]);
        }
      }
      const active = sumC > 0 ? sumG / sumC - 1 : 0;
      const [sg, sc] = [stats(g.counts), stats(c.counts)];
      const r = pearson(g.counts, c.counts);
      const img = compare(gpuImage, c.image, aw, ah);
      const capped = (k) => k.counts.filter((n) => n >= cap).length;
      // The noise both end at: every block under the target, or at the cap.
      const within = (k) => k.noise <= target * 1.02 || capped(k) > 0;
      const meanOff = Math.abs(sg.mean / sc.mean - 1);
      const roundsOff = Math.abs(g.rounds.length - c.rounds.length);
      // Where most blocks end at the cap their counts say little about each other: the means then say it all.
      const saturated = capped(g) + capped(c) > g.counts.length;
      const good = meanOff < (saturated ? 0.05 : 0.15) && (saturated || r > 0.8) && within(g) && within(c) && roundsOff <= Math.max(2, 0.3 * c.rounds.length) && img.bias.every((b) => Math.abs(b) < 0.005) && Math.abs(active) < 0.004 && img.rms < Math.max(0.01, 1.4 * own.rms);
      ok &&= good;
      results.cases[`adaptive ${name}`] = { gpu: { ...sg, rounds: g.rounds.length, noise: g.noise, seconds: g.seconds, capped: capped(g) }, cpu: { ...sc, rounds: c.rounds.length, noise: c.noise, seconds: c.seconds, capped: capped(c) }, correlation: r, image: img };
      const f = (k, st) => `n ${st.mean.toFixed(1)} (${st.min}/${st.p10}/${st.p50}/${st.p90}/${st.max}) rounds ${k.rounds.length} noise ${(k.noise * 100).toFixed(2)}% capped ${capped(k)} ${k.seconds.toFixed(1)} s`;
      console.log(`${good ? 'ok  ' : 'FAIL'} adaptive ${name} (target ${target * 100}%, cap ${cap}): correlation ${r.toFixed(3)}, images: means ${img.bias.map((b) => `${(b * 100).toFixed(2)}%`).join(' ')} blocks rms ${(img.rms * 100).toFixed(2)}% (the engine against itself ${(own.rms * 100).toFixed(2)}%), the blocks that went on ${(active * 100).toFixed(2)}%
       gpu ${f(g, sg)}
       cpu ${f(c, sc)}`);
    }
    names.length = 0;
  }
  if (args.includes('--passes')) {
    // G14: every pass of the image, on the card and on the engine's module (one thread, as many samples): the passes of the centre ray (normal, depth, the ids, the circle of confusion) pixel by pixel, the others, which follow the samples, as the images are compared, and the light groups against the image they make up.
    const { PASS_KEYS, passMask } = await server.ssrLoadModule('/src/core/passes.ts');
    const keys = opt('keys', '') ? opt('keys', '').split(',') : [...PASS_KEYS];
    // The reference is the native engine's own passes (`rt --ai-inputs`: RPP1) with --samples, twice (another seed): the noise of the engine's own is what the card is allowed to differ by. The card renders as many (--gpu-samples): a ratio of sums (the shadow over the samples that meet no object) is biased by how many there are, so the two must have the same.
    const samples = SAMPLES;
    const gpuSamples = Number(opt('gpu-samples', String(SAMPLES)));
    const size = opt('size', '') ? opt('size', '').split('x').map(Number) : null;
    const without = opt('without', '') ? opt('without', '').split(',') : [];
    const list = only ? names : ['plastics', 'catcher', 'emitters', 'glass'];
    const planeOf = (b64, Type) => {
      const b = Buffer.from(b64, 'base64');
      return new Type(b.buffer.slice(b.byteOffset, b.byteOffset + b.length));
    };
    const rgba = (plane, channels, n) => {
      const out = new Float32Array(n * 4);
      for (let p = 0; p < n; p++) {
        for (let c = 0; c < 3; c++) out[p * 4 + c] = plane[p * channels + (channels === 1 ? 0 : c)];
        out[p * 4 + 3] = 1;
      }
      return out;
    };
    const level0 = (b, c) => b.every((v, i) => !(Math.abs(v) > 1e-6) || false);
    const channels = { albedo: 3, normal: 3, depth: 1, partId: 1, materialId: 1, coc: 1, alpha: 1, shadow: 1, reflection: 3 };
    for (const name of list) {
      const g = await page.evaluate(([n, k, sm, sz, w]) => window.gpuPasses(n, sm, k, sz, true, w), [name, keys, gpuSamples, size, without]);
      // The same with another seed: the card's second render (its noise against its own) and the file for the engine's.
      const g2 = await page.evaluate(([n, k, sm, sz, w]) => window.gpuPasses(n, sm, k, sz, true, w, 1000), [name, keys, gpuSamples, size, without]);
      const { width: w, height: h } = g;
      const n = w * h;
      const ref = referencePasses(name, g.rsb, samples, w, h);
      const ref2 = referencePasses(`${name}-b`, g2.rsb, samples, w, h);
      const gpuImage = floats(g.sum).map((v) => v / gpuSamples);
      // The shadow goes under the cut-out of the objects: where they cover a pixel (alpha), its error counts as little. A ratio of sums over the few samples that meet no object is noise at the rim.
      const weightsOf = (key) => (key === 'shadow' && ref.passes.alpha ? Float32Array.from(ref.passes.alpha, (v) => 1 - v) : null);
      let sceneOk = g.gaps.length === 0;
      const lines = [];
      for (const key of keys) {
        const c = channels[key] ?? 3;
        const ids = key === 'partId' || key === 'materialId';
        const a = planeOf(g.passes[key], ids ? Uint32Array : Float32Array);
        const b = ref.passes[key];
        let good;
        let text;
        if (ids || key === 'depth' || key === 'normal' || key === 'coc') {
          // Pixel by pixel: the same ray, the same hit. A pixel on the edge of a part may fall on the other side by rounding.
          let off = 0;
          let worst = 0;
          for (let p = 0; p < n; p++) {
            let d = 0;
            for (let k = 0; k < c; k++) {
              const [x, y] = [a[p * c + k], b[p * c + k]];
              d = Math.max(d, ids ? (x === y ? 0 : 1) : x === y ? 0 : Number.isFinite(x) && Number.isFinite(y) ? Math.abs(x - y) / Math.max(1, Math.abs(y)) : 1);
            }
            if (d > (ids ? 0 : 1e-3)) off++;
            worst = Math.max(worst, d);
          }
          good = off <= n * 0.002;
          text = `${off} of ${n} pixels differ (${((off / n) * 100).toFixed(3)} %), worst ${worst.toExponential(1)}`;
        } else {
          const r = level0(b, c) ? { bias: [0, 0, 0], rms: 0, p99: 0 } : compare(rgba(a, c, n), rgba(b, c, n), w, h, true, weightsOf(key));
          const own = level0(b, c) ? { rms: 0, bias: [0, 0, 0] } : compare(rgba(ref2.passes[key], c, n), rgba(b, c, n), w, h, true, weightsOf(key));
          const mine = level0(b, c) ? { rms: 0, bias: [0, 0, 0] } : compare(rgba(planeOf(g2.passes[key], Float32Array), c, n), rgba(a, c, n), w, h, true, weightsOf(key));
          const mean = (x) => x.reduce((s2, v) => s2 + v, 0) / x.length;
          const level = mean(Array.from(rgba(b, c, n)).filter((_, i) => i % 4 !== 3));
          const limit = 0.02 * Math.sqrt(4096 / samples);
          // A plane with nothing in it on both sides (a light group with no light) is the same.
          // The card is as far from the engine as their noises say: the engine's own (it against itself with another seed) and the card's own (against itself), each over the root of two, and as much in the means.
          const spread = Math.sqrt((own.rms ** 2 + mine.rms ** 2) / 2);
          good = level < 1e-6 ? mean(Array.from(rgba(a, c, n)).filter((_, i) => i % 4 !== 3)) < 1e-6 : r.bias.slice(0, 3).every((v, k) => Math.abs(v) < Math.max(0.005, 4 * Math.hypot(own.bias?.[k] ?? 0, mine.bias?.[k] ?? 0) * 0.71)) && r.rms < Math.max(limit * 0.5, spread * 1.3);
          text = `means ${r.bias.slice(0, c === 1 ? 1 : 3).map((v) => `${(v * 100).toFixed(2)}%`).join(' ')} blocks rms ${(r.rms * 100).toFixed(2)}% (the engine against itself ${(own.rms * 100).toFixed(2)}%, the card ${(mine.rms * 100).toFixed(2)}%) p99 ${(r.p99 * 100).toFixed(2)}% (mean ${level.toExponential(2)})`;
        }
        sceneOk &&= good;
        lines.push(`${good ? 'ok  ' : 'FAIL'}   ${key.padEnd(10)} ${text}`);
        if (opt('sheet', '') && !['partId', 'materialId', 'coc', 'light2', 'light3', 'light5', 'light6', 'light7', 'light8'].includes(key)) pictures.push({ name: `${name} ${key}`, w, h, shown: [shownPass(key, a, c, n), shownPass(key, b, c, n), diffPass(a, b, c, n)] });
      }
      // The light groups are the image: their sum against the image's own sums.
      const groups = keys.filter((k) => /^light\d$/.test(k));
      if (groups.length === 8) {
        const sum = new Float32Array(n * 4);
        for (const k of groups) {
          const plane = planeOf(g.passes[k], Float32Array);
          for (let p = 0; p < n; p++) for (let c = 0; c < 3; c++) sum[p * 4 + c] += plane[p * 3 + c];
        }
        for (let p = 0; p < n; p++) sum[p * 4 + 3] = 1;
        const r = compare(sum, gpuImage, w, h);
        const good = r.bias.slice(0, 3).every((v) => Math.abs(v) < 0.005) && r.rms < 0.01;
        sceneOk &&= good;
        lines.push(`${good ? 'ok  ' : 'FAIL'}   light groups together against the image: means ${r.bias.slice(0, 3).map((v) => `${(v * 100).toFixed(2)}%`).join(' ')} blocks rms ${(r.rms * 100).toFixed(2)}%`);
      }
      ok &&= sceneOk;
      results.cases[`passes ${name}${without.length ? ` without ${without}` : ''}`] = lines;
      console.log(`${sceneOk ? 'ok  ' : 'FAIL'} passes ${name}${without.length ? ` without ${without}` : ''} (${gpuSamples} samples on the card, ${samples} on the engine, ${w} x ${h}, ${g.seconds.toFixed(1)} s on the card)${g.gaps.length ? ` gaps ${g.gaps}` : ''}\n${lines.join('\n')}`);
    }
    names.length = 0;
  }
  const runs = names.map((name) => ({ name, without: [] }));
  if (args.includes('--controls')) runs.push(...Object.entries(await page.evaluate(() => window.gpuControls)).map(([feature, name]) => ({ name, without: [feature] })).filter((r) => names.includes(r.name)));
  if (args.includes('--controls')) runs.push(...['plastics', 'lens', 'hdri'].filter((n) => names.includes(n)).map((name) => ({ name, without: [], everything: true })));
  // O7: --without NESTED,GLASS runs the scenes of --only with those features of the shader switched off (what a control does, on any scene).
  if (opt('without', '')) runs.splice(0, runs.length, ...names.map((name) => ({ name, without: opt('without', '').split(',') })));
  for (const { name, without, everything = false } of runs) {
    const r = await page.evaluate(([n, s, w, e]) => window.gpuRun(n, s, null, w, e), [name, SAMPLES, without, everything]);
    const gpu = floats(r.sum).map((v) => v / r.samples);
    const ref = r.transparent ? await referenceWasm(r.rsb, Math.min(SAMPLES, Number(opt('wasm-samples', '512'))), r.width, r.height) : reference(name, r.rsb, SAMPLES, r.width, r.height);
    const c = compare(gpu, ref.image, r.width, r.height);
    // The blocks' noise falls with the square root of the samples (the fewest of the two): 2 % at 4096.
    const limit = 0.02 * Math.sqrt(4096 / (r.transparent ? Math.min(SAMPLES, Number(opt('wasm-samples', '512'))) : SAMPLES));
    // G16: the noise of each side against itself, at the same samples (--noise; not for the transparent scenes, whose reference is the module's).
    let noise = null;
    if (args.includes('--noise') && !r.transparent) {
      const r2 = await page.evaluate(([n, s, w, e]) => window.gpuRun(n, s, null, w, e, 1000), [name, SAMPLES, without, everything]);
      const gpu2 = floats(r2.sum).map((v) => v / r2.samples);
      const ref2 = reference(`${name}-seed`, await page.evaluate(([n]) => window.gpuSeeded(n, 7777), [name]), SAMPLES, r.width, r.height);
      const [card, engine] = [compare(gpu2, gpu, r.width, r.height).rms / Math.SQRT2, compare(ref2.image, ref.image, r.width, r.height).rms / Math.SQRT2];
      noise = { card, engine, ratio: engine > 0 ? card / engine : card > 0 ? Infinity : 1 };
    }
    const same = r.gaps.length === 0 && c.bias.every((b) => Math.abs(b) < 0.005) && c.rms < limit && (!noise || noise.ratio <= 1.25);
    const noiseText = noise ? `  noise: card ${(noise.card * 100).toFixed(2)}% engine ${(noise.engine * 100).toFixed(2)}% (×${noise.ratio.toFixed(2)})` : '';
    const good = without.length > 0 ? !same : same;
    ok &&= good;
    results.cases[without.length > 0 ? `${name} without ${without}` : everything ? `${name} with everything` : name] = { ...c, gaps: r.gaps, gpuBegin: r.begin, gpuSeconds: r.seconds, cpuSeconds: ref.seconds, ...(noise ? { noise } : {}) };
    if (without.length > 0) {
      console.log(`${good ? 'ok  ' : 'FAIL'} control: ${name} without ${without}: means ${c.bias.map((b) => `${(b * 100).toFixed(2)}%`).join(' ')}  blocks rms ${(c.rms * 100).toFixed(2)}%${noiseText}`);
      continue;
    }
    console.log(`${good ? 'ok  ' : 'FAIL'} ${`${name}${everything ? ' (everything)' : ''}`.padEnd(9)} means ${c.bias.map((b) => `${(b * 100).toFixed(2)}%`).join(' ')}  blocks rms ${(c.rms * 100).toFixed(2)}% p99 ${(c.p99 * 100).toFixed(2)}%  gpu ${r.seconds.toFixed(1)} s cpu ${ref.seconds.toFixed(1)} s${noiseText}${r.gaps.length ? `  gaps ${r.gaps}` : ''}`);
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
