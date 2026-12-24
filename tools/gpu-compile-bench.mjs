#!/usr/bin/env node
// G17: how long the graphics card's shaders take to compile, and what the card renders with them once compiled.
//
//   node tools/gpu-compile-bench.mjs [--only plastics,glass] [--flags "--disable-dawn-features=use_dxc"] [--keep-cache] [--speed 3] [--json out/g17/x.json]
//
// Each scene of tests/browser/gpu-scene.ts is begun on a new tracer in a new browser profile, so nothing comes from the browser's cache; a constant of
// the shader's random numbers is changed at each run so that the driver's own cache has nothing either (--keep-cache leaves it as it is). Reported for
// each: the seconds of every pipeline (entry point, features) and of the whole `begin`, and with --speed S the million samples a second of S seconds at
// 1280 x 720. Measure speed with nothing else running on the card.

import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { createServer } from 'vite';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
if (!process.env.REPACKSHOT_CHROMIUM) throw new Error('set REPACKSHOT_CHROMIUM to a Chromium with WebGPU');
const names = opt('only', 'plastics,glass').split(',');
const speed = Number(opt('speed', '0'));
const nonce = args.includes('--keep-cache') ? null : `0x${(Math.floor(Math.random() * 0xffffff) + 0x1000000).toString(16)}u`;

const server = await createServer({ root: ROOT, configFile: false, logLevel: 'error', server: { host: '127.0.0.1', port: 0, hmr: false, watch: null } });
await server.listen();
const browser = await chromium.launch({ executablePath: process.env.REPACKSHOT_CHROMIUM, headless: true, args: ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist', ...opt('flags', '').split(' ').filter(Boolean)] });
const out = { flags: opt('flags', ''), cases: {} };
try {
  const page = await browser.newPage();
  page.setDefaultTimeout(0);
  page.on('console', (m) => ['error', 'warning'].includes(m.type()) && !m.text().includes('powerPreference') && console.log(`page: ${m.text().slice(0, 600)}`));
  await page.addInitScript((nonce) => {
    window.compiled = [];
    const proto = GPUDevice.prototype;
    const [module, pipeline] = [proto.createShaderModule, proto.createComputePipelineAsync];
    proto.createShaderModule = function (d) {
      const m = module.call(this, nonce ? { ...d, code: d.code.replaceAll('0x5851f42du', nonce) } : d);
      m.features = [...d.code.matchAll(/const (\w+): bool = true;/g)].map((f) => f[1]);
      return m;
    };
    proto.createComputePipelineAsync = async function (d) {
      const entry = { entry: d.compute.entryPoint, on: d.compute.module.features, at: performance.now(), seconds: null };
      window.compiled.push(entry);
      const p = await pipeline.call(this, d);
      entry.seconds = (performance.now() - entry.at) / 1000;
      return p;
    };
  }, nonce);
  await page.goto(`${server.resolvedUrls.local[0]}tests/browser/gpu.html`);
  await page.waitForFunction(() => window.gpuReady === true, null, { timeout: 60000 });
  const t0 = Date.now();
  out.adapter = await page.evaluate(() => window.gpuOpen(false));
  if (!out.adapter) throw new Error('no WebGPU here');
  out.open = (Date.now() - t0) / 1000;
  console.log(`${out.adapter} ${out.flags}: open ${out.open.toFixed(1)} s`);
  for (const name of names) {
    await page.evaluate(() => (window.compiled.length = 0));
    const r = await page.evaluate(async ([name, speed]) => {
      const first = await window.gpuRun(name, 1, [64, 48]);
      const pipelines = window.compiled.map(({ entry, on, seconds }) => ({ entry, on, seconds }));
      if (!speed) return { begin: first.begin, pipelines };
      const probe = await window.gpuRun(name, 8, [1280, 720]);
      const samples = Math.max(8, Math.min(4096, Math.round((8 * speed) / probe.seconds)));
      const run = await window.gpuRun(name, samples, [1280, 720]);
      return { begin: first.begin, pipelines, samples, seconds: run.seconds, again: run.begin, rate: (1280 * 720 * samples) / run.seconds / 1e6 };
    }, [name, speed]);
    out.cases[name] = r;
    console.log(`  ${name}: begin ${r.begin.toFixed(1)} s${r.rate ? `, ${r.rate.toFixed(1)} Msamples/s (${r.samples} in ${r.seconds.toFixed(1)} s; begun again in ${r.again.toFixed(2)} s)` : ''}`);
    for (const p of r.pipelines) console.log(`    ${p.entry} ${p.seconds?.toFixed(1)} s [${p.on.join(' ')}]`);
  }
} finally {
  await browser.close();
  await server.close();
}
const json = opt('json', '');
if (json) {
  mkdirSync(dirname(resolve(ROOT, json)), { recursive: true });
  writeFileSync(resolve(ROOT, json), JSON.stringify(out, null, 1));
}
