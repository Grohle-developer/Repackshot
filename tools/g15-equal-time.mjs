#!/usr/bin/env node
// G15: the card against the engine at equal time, not at equal samples: what the owner sees after 10, 30 or 60 seconds.
//
//   node tools/g15-equal-time.mjs [--only causticBall,lensCoated] [--times 10,30,60] [--label after] [--view] [--ref 8192]
//   node tools/g15-equal-time.mjs --sheet docs/ui/g15-equal-time.png --before before --after after --at 30 [--only ...]
//
//   Each scene (tests/browser/gpu-scene.ts GPU_CASES and TIMED_CASES) is rendered on the card as the app's render window drives it (passes
//   of about 250 ms, the sums read back after each; --view: the viewport's 120 ms), its sums kept at each time, and by `rt` with all its
//   threads and `--max-seconds` for each time. Both are compared with the engine's reference: `rt` at --ref samples (per scene below) with
//   two seeds. The error is reported with the reference's own noise taken out (the two seeds' difference says how much it is):
//   E|x - truth|^2 = E|x - refMean|^2 - E|refA - refB|^2 / 4. Two numbers: the pixels' RMS error over the picture's mean (the grain the eye
//   sees) and the 8 x 8 blocks' (gpu-check's: the blotches). The shaders' compilation is apart (the app compiles them once while it is open).
//   The machine's load is sampled before each `rt` run (other work on the computer slows it, not the card).
//
//   --without KEYS (G16): the card's shader with those features switched off (the portals: what the card did before G16), the engine as it is.
//
//   Results: out/g15-equal-time/<label>.json, the pictures in out/g15-equal-time/<label>/. --sheet: the pictures of two labels at one time,
//   CPU and card side by side, before and after.

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { cpus } from 'node:os';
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
// G15_OUT: where the results go (a run of another checkout's code shares the references and the pictures of this one).
const OUT = process.env.G15_OUT ? resolve(process.env.G15_OUT) : join(ROOT, 'out', 'g15-equal-time');
mkdirSync(OUT, { recursive: true });
const DEFAULT_SCENES = ['causticBall', 'causticTiny', 'causticLiquid', 'causticMilk', 'causticWall', 'lensGenerated', 'lensCoated', 'projectCaustic'];
/** The reference's samples per seed: as many as `rt` makes in about two minutes (the error is corrected for its noise anyway). */
const REF = { causticBall: 16384, causticTiny: 16384, causticLiquid: 4096, causticMilk: 8192, causticWall: 8192, lensGenerated: 16384, lensCoated: 16384, projectCaustic: 2048 };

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
  return { width: tags[256][0], height: tags[257][0], channels: tags[277][0], data, extra: tags[338]?.[0] };
}

/** RGBA premultiplied, as the card's sums over their samples. */
function rgbaOf(path, w, h) {
  const t = readTiff(path);
  if (t.width !== w || t.height !== h) throw new Error(`${path} is ${t.width}x${t.height}`);
  const out = new Float32Array(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    const a = t.channels === 4 ? t.data[i * 4 + 3] : 1;
    for (let c = 0; c < 3; c++) out[i * 4 + c] = t.data[i * t.channels + c] * (t.extra === 2 ? a : 1);
    out[i * 4 + 3] = a;
  }
  return out;
}

/** The share of the machine's cores busy over `ms` (other agents' work: it slows `rt`, not the card). */
async function load(ms = 700) {
  const take = () => cpus().map((c) => ({ idle: c.times.idle, all: Object.values(c.times).reduce((a, b) => a + b, 0) }));
  const a = take();
  await new Promise((r) => setTimeout(r, ms));
  const b = take();
  let [idle, all] = [0, 0];
  b.forEach((x, i) => ((idle += x.idle - a[i].idle), (all += x.all - a[i].all)));
  return all > 0 ? 1 - idle / all : 0;
}

const rt = [process.env.REPACKSHOT_RT, ...['rt.exe', 'rt'].map((n) => join(ROOT, 'engine/target/release', n))].find((f) => f && existsSync(f));

/** `rt` on a scene file: its picture, the samples it made and its own time. */
function runRt(file, tif, extra) {
  const t0 = process.hrtime.bigint();
  const text = execFileSync(rt, [file, '-o', tif, '--bits', '32', ...extra], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const wall = Number(process.hrtime.bigint() - t0) / 1e9;
  const m = /rendered (\d+) spp.* in ([\d.]+) s/.exec(text);
  if (!m) throw new Error(`rt said: ${text}`);
  return { samples: Number(m[1]), seconds: Number(m[2]), wall };
}

/** The engine's reference with a seed, cached by the file, the samples and the engine. */
function reference(name, tag, rsb, samples, w, h) {
  const bytes = Buffer.from(rsb, 'base64');
  const key = createHash('sha1').update(bytes).update(String(samples)).update(readFileSync(rt)).digest('hex').slice(0, 16);
  const tif = join(OUT, 'refs', `${name}-${tag}-${key}.tif`);
  mkdirSync(join(OUT, 'refs'), { recursive: true });
  if (!existsSync(tif)) {
    const file = join(OUT, 'refs', `${name}-${tag}.rsb`);
    writeFileSync(file, bytes);
    const r = runRt(file, tif, ['--samples', String(samples)]);
    console.log(`  reference ${name} ${tag}: ${r.samples} samples in ${r.seconds.toFixed(1)} s`);
  }
  return rgbaOf(tif, w, h);
}

/** Squared errors of `x` against `ref`: the pixels' (over the mean squared) and the 8 x 8 blocks' (over the mean, squared), RGB. */
function errors(x, ref, w, h) {
  let level = 0;
  for (let i = 0; i < w * h; i++) for (let c = 0; c < 3; c++) level += ref[i * 4 + c];
  level /= w * h * 3;
  let pixel = 0;
  for (let i = 0; i < w * h; i++) for (let c = 0; c < 3; c++) pixel += (x[i * 4 + c] - ref[i * 4 + c]) ** 2;
  pixel /= w * h * 3 * level * level;
  let [blocks, n] = [0, 0];
  for (let y = 0; y + 8 <= h; y += 8) {
    for (let bx = 0; bx + 8 <= w; bx += 8) {
      for (let c = 0; c < 3; c++) {
        let d = 0;
        for (let j = 0; j < 8; j++) for (let i = 0; i < 8; i++) d += x[((y + j) * w + bx + i) * 4 + c] - ref[((y + j) * w + bx + i) * 4 + c];
        blocks += (d / 64 / level) ** 2;
        n++;
      }
    }
  }
  return { pixel, blocks: blocks / n, level };
}

/** The error of `x` with the reference's own noise taken out: RMS, pixels and blocks. */
function corrected(x, refA, refB, w, h) {
  const mean = refA.map((v, i) => 0.5 * (v + refB[i]));
  const e = errors(x, mean, w, h);
  const own = errors(refA, refB, w, h);
  // The means, channel by channel, against the reference's: light lost or won (a bias, not noise).
  const means = [0, 1, 2].map((c) => {
    let [a, b] = [0, 0];
    for (let i = 0; i < w * h; i++) (a += x[i * 4 + c]), (b += mean[i * 4 + c]);
    return b > 0 ? a / b - 1 : 0;
  });
  return { pixel: Math.sqrt(Math.max(0, e.pixel - own.pixel / 4)), blocks: Math.sqrt(Math.max(0, e.blocks - own.blocks / 4)), refPixel: Math.sqrt(own.pixel / 2), refBlocks: Math.sqrt(own.blocks / 2), means };
}

/** The noise of a picture against itself: two of them with other seeds, sqrt(E|x - y|^2 / 2), pixels and blocks (no bias, no reference). */
function ownNoise(x, y, w, h) {
  const e = errors(x, y, w, h);
  return { pixel: Math.sqrt(e.pixel / 2), blocks: Math.sqrt(e.blocks / 2) };
}

const floats = (s) => {
  const b = Buffer.from(s, 'base64');
  return new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.length));
};
const pct = (v) => `${(v * 100).toFixed(2)} %`;

if (opt('sheet', '')) {
  // The pictures at one time: the engine (`rt`, the after run's: the engine is the same in both), the card before and the card after.
  const at = Number(opt('at', '30'));
  const [before, after] = [opt('before', 'before'), opt('after', 'after')];
  const runs = [before, after].map((l) => JSON.parse(readFileSync(join(OUT, `${l}.json`), 'utf8')));
  const names = opt('only', '') ? opt('only', '').split(',') : Object.keys(runs[1].scenes);
  const rows = [];
  for (const name of names) {
    const row = { name, cells: [] };
    for (const [label, run, side] of [[after, runs[1], 'cpu'], [before, runs[0], 'gpu'], [after, runs[1], 'gpu']]) {
      const s = run.scenes[name];
      if (!s || s[side].length === 0) continue;
      const { width: w, height: h } = s;
      const ti = s.times.indexOf(at);
      const b = readFileSync(join(OUT, label, `${name}-${side}-${at}.f32`));
      const x = new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.length));
      const shot = s[side][ti];
      const who = side === 'cpu' ? 'CPU (rt)' : `GPU ${label === before ? 'before' : 'after'}`;
      row.cells.push({ w, h, label: `${who}: ${shot.seconds.toFixed(0)} s, ${shot.samples} spp, noise ${pct(shot.own.pixel)}`, x: Buffer.from(x.buffer).toString('base64') });
    }
    rows.push(row);
  }
  const browser = await chromium.launch({ executablePath: process.env.REPACKSHOT_CHROMIUM, headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 900, height: 400 } });
    await page.setContent('<body style="margin:8px;font:12px sans-serif;background:#fff;color:#111"></body>');
    await page.evaluate(
      ({ rows, at }) => {
        const enc = (v) => 255 * (v <= 0.0031308 ? 12.92 * v : 1.055 * Math.min(1, v) ** (1 / 2.4) - 0.055);
        document.body.append(Object.assign(document.createElement('div'), { textContent: `Equal time: ${at} s of rendering on each (the shaders compiled before). Noise: the pixels' RMS difference of two renders with other seeds, over the root of two, over the picture's mean.`, style: 'margin-bottom:6px;width:860px' }));
        for (const row of rows) {
          const line = document.createElement('div');
          line.style.cssText = 'display:flex;gap:6px;margin-bottom:8px;align-items:flex-start';
          line.append(Object.assign(document.createElement('b'), { textContent: row.name, style: 'width:110px' }));
          for (const c of row.cells) {
            const fig = document.createElement('figure');
            fig.style.cssText = 'margin:0;width:' + c.w + 'px';
            const cv = Object.assign(document.createElement('canvas'), { width: c.w, height: c.h });
            const g = cv.getContext('2d');
            const d = g.createImageData(c.w, c.h);
            const f = new Float32Array(Uint8Array.from(atob(c.x), (ch) => ch.charCodeAt(0)).buffer);
            for (let i = 0; i < c.w * c.h; i++) {
              const a = f[i * 4 + 3];
              for (let k = 0; k < 3; k++) d.data[i * 4 + k] = enc(f[i * 4 + k] + (1 - a));
              d.data[i * 4 + 3] = 255;
            }
            g.putImageData(d, 0, 0);
            fig.append(cv, Object.assign(document.createElement('figcaption'), { textContent: c.label, style: 'font-size:10px' }));
            line.append(fig);
          }
          document.body.append(line);
        }
      },
      { rows, at },
    );
    await page.screenshot({ path: resolve(ROOT, opt('sheet', '')), fullPage: true });
  } finally {
    await browser.close();
  }
  process.exit(0);
}

if (!rt) throw new Error('no engine: cargo build --release -p rt-cli in engine/ (or REPACKSHOT_RT)');
if (!process.env.REPACKSHOT_CHROMIUM) throw new Error('set REPACKSHOT_CHROMIUM to a Chromium with WebGPU');
const times = opt('times', '10,30,60').split(',').map(Number);
const label = opt('label', 'run');
const names = opt('only', '') ? opt('only', '').split(',') : DEFAULT_SCENES;
mkdirSync(join(OUT, label), { recursive: true });
const server = await createServer({ root: ROOT, configFile: false, logLevel: 'error', server: { host: '127.0.0.1', port: 0, hmr: false } });
await server.listen();
const browser = await chromium.launch({ executablePath: process.env.REPACKSHOT_CHROMIUM, headless: true, args: ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist'] });
const results = { label, times, view: args.includes('--view'), cardPhotons: Number(opt('card-photons', '0')), scenes: {} };
try {
  const page = await browser.newPage();
  page.on('console', (m) => ['error', 'warning'].includes(m.type()) && !m.text().includes('powerPreference') && console.log(`page: ${m.text().slice(0, 800)}`));
  page.on('pageerror', (e) => console.log(`page: ${e}`));
  await page.goto(`${server.resolvedUrls.local[0]}tests/browser/gpu.html`);
  await page.waitForFunction(() => window.gpuReady === true, null, { timeout: 60000 });
  results.adapter = await page.evaluate(() => window.gpuOpen(false));
  if (!results.adapter) throw new Error('no WebGPU here');
  console.log(`adapter: ${results.adapter}; times ${times.join(', ')} s; ${cpus().length} threads for rt`);
  const equal = Number(opt('equal-samples', '0'));
  // --gpu-seeds K (with --equal-samples N): K renders of the card with other seeds, averaged one more at a time, against the reference: an error that
  // falls as one over the root of the samples is noise, one that stays is a bias.
  const seeds = Number(opt('gpu-seeds', '0'));
  if (seeds > 0) {
    for (const name of names) {
      let sum = null;
      for (let k = 0; k < seeds; k++) {
        const r = await page.evaluate(([n, s, sd]) => window.gpuRun(n, s, null, [], false, sd), [name, equal, 1000 * k]);
        const x = floats(r.sum);
        sum = sum ? sum.map((v, i) => v + x[i]) : x;
        const samples = Number(opt('ref', String(REF[name] ?? 8192)));
        const refA = reference(name, 'a', r.rsb, samples, r.width, r.height);
        const rsbB = await page.evaluate(([n]) => window.gpuSeeded(n, 7777), [name]);
        const refB = reference(name, 'b', rsbB, samples, r.width, r.height);
        const img = sum.map((v) => v / ((k + 1) * equal));
        const e = corrected(img, refA, refB, r.width, r.height);
        console.log(`${name}: the card at ${(k + 1) * equal} samples (${k + 1} seeds): error ${pct(e.pixel)} blocks ${pct(e.blocks)} means ${e.means.map(pct).join(' ')} (the reference's own ${pct(e.refPixel)}, blocks ${pct(e.refBlocks)})`);
        if (k === seeds - 1) writeFileSync(join(OUT, `${name}-gpu-seeds.f32`), Buffer.from(img.buffer));
      }
    }
    names.length = 0;
  }
  if (args.includes('--refs-only')) {
    // The references alone (the engine's work, ahead of the runs that need them).
    for (const name of names) {
      const samples = Number(opt('ref', String(REF[name] ?? 8192)));
      const [a, b] = [await page.evaluate(([n]) => window.gpuSeeded(n, 0), [name]), await page.evaluate(([n]) => window.gpuSeeded(n, 7777), [name])];
      const size = await page.evaluate(([n]) => window.gpuSize(n), [name]);
      reference(name, 'a', a, samples, size[0], size[1]);
      reference(name, 'b', b, samples, size[0], size[1]);
    }
    names.length = 0;
  }
  // --card-photons N,M,...: the card's passes with N photons, then M... (the engine's reference keeps the scene's), each a result of its own.
  const variants = opt('card-photons', '') ? opt('card-photons', '').split(',').map(Number) : [0];
  for (const [name, photons] of names.flatMap((n) => variants.map((v) => [n, v]))) {
    if (equal > 0) {
      // At equal samples: the noise of a sample on each (what the random numbers give, Sobol on the engine, PCG on the card).
      const r = await page.evaluate(([n, s]) => window.gpuRun(n, s, null), [name, equal]);
      if (r.gaps.length) console.log(`  ${name}: gaps ${r.gaps}`);
      const { width: w, height: h } = r;
      const samples = Number(opt('ref', String(REF[name] ?? 8192)));
      const refA = reference(name, 'a', r.rsb, samples, w, h);
      const rsbB = await page.evaluate(([n]) => window.gpuSeeded(n, 7777), [name]);
      const refB = reference(name, 'b', rsbB, samples, w, h);
      const file = join(OUT, `${name}.rsb`);
      writeFileSync(file, Buffer.from(r.rsb, 'base64'));
      const tif = join(OUT, `${name}-equal.tif`);
      const c = runRt(file, tif, ['--samples', String(equal)]);
      const x = rgbaOf(tif, w, h);
      const gpu = floats(r.sum).map((v) => v / r.samples);
      const [ec, eg] = [corrected(x, refA, refB, w, h), corrected(gpu, refA, refB, w, h)];
      writeFileSync(join(OUT, label, `${name}-eq-cpu.f32`), Buffer.from(x.buffer));
      writeFileSync(join(OUT, label, `${name}-eq-gpu.f32`), Buffer.from(gpu.buffer));
      writeFileSync(join(OUT, label, `${name}-ref.f32`), Buffer.from(refA.map((v, i) => 0.5 * (v + refB[i])).buffer));
      results.scenes[name] = { equal, cpu: ec, gpu: eg, cpuSeconds: c.seconds, gpuSeconds: r.seconds };
      console.log(`${name} at ${equal} samples: cpu noise ${pct(ec.pixel)} blocks ${pct(ec.blocks)} (${c.seconds.toFixed(1)} s)  gpu noise ${pct(eg.pixel)} blocks ${pct(eg.blocks)} (${r.seconds.toFixed(1)} s)  variance per sample gpu/cpu ${((eg.pixel / ec.pixel) ** 2).toFixed(2)} (reference's own ${pct(ec.refPixel)}, blocks ${pct(ec.refBlocks)}); means cpu ${ec.means.map(pct).join(' ')} gpu ${eg.means.map(pct).join(' ')}`);
      continue;
    }
    // --card-photons N: the card's passes with N photons (the engine's reference keeps the scene's).
    const card = photons > 0 ? { causticPhotons: photons } : {};
    const without = opt('without', '') ? opt('without', '').split(',') : [];
    const g = await page.evaluate(([n, t, ms, c, w]) => window.gpuTimed(n, t, ms, null, {}, c, 0, w), [name, times, args.includes('--view') ? 120 : 250, card, without]);
    // Again with another seed: the noise of each side against itself (no reference needed, and none of its noise).
    const g2 = await page.evaluate(([n, t, ms, c, w]) => window.gpuTimed(n, t, ms, null, {}, c, 7777, w), [name, times, args.includes('--view') ? 120 : 250, card, without]);
    const { width: w, height: h } = g;
    if (g.gaps.length) console.log(`  ${name}: gaps ${g.gaps} (the card would not render it)`);
    const samples = Number(opt('ref', String(REF[name] ?? 8192)));
    const refA = reference(name, 'a', g.rsb, samples, w, h);
    const refB = reference(name, 'b', g.rsbOther, samples, w, h);
    const file = join(OUT, `${name}.rsb`);
    writeFileSync(file, Buffer.from(g.rsb, 'base64'));
    const fileOther = join(OUT, `${name}-other.rsb`);
    writeFileSync(fileOther, Buffer.from(g.rsbOther, 'base64'));
    const scene = { width: w, height: h, times, compile: g.compile, begin: g.begin, gpu: [], cpu: [], refSamples: samples };
    for (const [k, shot] of g.shots.entries()) {
      const x = floats(shot.sum).map((v) => v / shot.samples);
      const y = floats(g2.shots[k].sum).map((v) => v / g2.shots[k].samples);
      writeFileSync(join(OUT, label, `${name}-gpu-${times[k]}.f32`), Buffer.from(x.buffer));
      scene.gpu.push({ seconds: shot.seconds, samples: shot.samples, msPerSample: (1000 * shot.seconds) / shot.samples, error: corrected(x, refA, refB, w, h), own: ownNoise(x, y, w, h) });
    }
    // --gpu-only: the card's side alone (to try its settings; the engine's is the same whatever the card does).
    for (const t of args.includes('--gpu-only') ? [] : times) {
      const busy = await load();
      const tif = join(OUT, label, `${name}-cpu-${t}.tif`);
      const r = runRt(file, tif, ['--samples', '100000000', '--max-seconds', String(t)]);
      const x = rgbaOf(tif, w, h);
      const r2 = runRt(fileOther, tif, ['--samples', '100000000', '--max-seconds', String(t)]);
      const y = rgbaOf(tif, w, h);
      writeFileSync(join(OUT, label, `${name}-cpu-${t}.f32`), Buffer.from(x.buffer));
      scene.cpu.push({ seconds: r.seconds, samples: r.samples, msPerSample: (1000 * r.seconds) / r.samples, load: busy, error: corrected(x, refA, refB, w, h), own: ownNoise(x, y, w, h), other: { seconds: r2.seconds, samples: r2.samples } });
    }
    results.scenes[photons > 0 ? `${name}@${photons}` : name] = scene;
    console.log(`${name}${photons > 0 ? ` (the card's passes with ${photons} photons)` : ''} (${w} x ${h}; card: shaders ${g.compile.toFixed(1)} s, begin ${g.begin.toFixed(2)} s; reference ${samples} x 2, its own noise ${pct(scene.gpu[0].error.refPixel)} pixels)`);
    times.forEach((t, k) => {
      const [c, q] = [scene.cpu[k], scene.gpu[k]];
      if (!c) return console.log(`  ${String(t).padStart(3)} s  gpu ${String(q.samples).padStart(6)} spp ${q.msPerSample.toFixed(2).padStart(7)} ms/spp own noise ${pct(q.own.pixel)} blocks ${pct(q.own.blocks)}; error ${pct(q.error.pixel)} blocks ${pct(q.error.blocks)}`);
      console.log(`  ${String(t).padStart(3)} s  cpu ${String(c.samples).padStart(6)} spp ${c.msPerSample.toFixed(2).padStart(7)} ms/spp noise ${pct(c.own.pixel)} blocks ${pct(c.own.blocks)} error ${pct(c.error.pixel)} (load ${(c.load * 100).toFixed(0)} %) | gpu ${String(q.samples).padStart(6)} spp ${q.msPerSample.toFixed(2).padStart(7)} ms/spp noise ${pct(q.own.pixel)} blocks ${pct(q.own.blocks)} error ${pct(q.error.pixel)} | gpu/cpu noise ${(q.own.pixel / c.own.pixel).toFixed(2)}`);
    });
    writeFileSync(join(OUT, `${label}.json`), JSON.stringify(results, null, 1));
  }
} finally {
  await browser.close();
  await server.close();
}
