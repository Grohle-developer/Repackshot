#!/usr/bin/env node
// Browser check of phase G2 in the built app (Settings ▸ Render engine ▸ Render with), on this computer's graphics card:
//
//   npm run engine:build && npm run build && npx vite preview --port 4391 --strictPort
//   node tools/gpu-choice-check.mjs --url http://localhost:4391 [--shots docs/ui]
//
//   none   without WebGPU: the row says there is no card; with GPU chosen all the same the CPU renders and the meter says why.
//   auto   the example, rounded edges and all, is the card's on Automatic, without a word of it but the card's name.
//   gpu    chosen CPU and then GPU: the meter names the card, the samples grow at once, and the picture is
//          the CPU's: the mean brightness of the view within 1 % and each of its 48 × 36 cells but the few of an edge
//          within 12 levels. The speed of both is written down.
//   (A scene that is not the GPU's: tests/pathtracer.test.ts and tests/g2-gpu-dual.test.ts.)
//   cpu    back on CPU, at once.
//   es     the row and the meter in Spanish.
//   measure   Measure performance (a Render of the example) on the GPU says it was the card.
//
//   With --desktop, the same through the launcher (engine/target/release/repackshot, which serves dist/): the card
//   on Automatic, the native engine on CPU, the card on GPU (the view and Measure performance), the native one again. Not the launcher's
//   own window: its page in this Chromium.
//
// Screenshots (docs/ui): gpu-setting.png, gpu-meter.png. Results: out/gpu-choice-check.json.

import { spawn } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const URL_ = opt('url', 'http://localhost:4391');
const SHOTS = resolve(ROOT, opt('shots', 'out'));
mkdirSync(SHOTS, { recursive: true });
mkdirSync(join(ROOT, 'out'), { recursive: true });
if (!process.env.REPACKSHOT_CHROMIUM) throw new Error('set REPACKSHOT_CHROMIUM to a Chromium with WebGPU');

const results = {};
let failed = 0;
const check = (name, ok, data) => {
  results[name] = { ok, ...data };
  if (!ok) failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name} ${JSON.stringify(data)}`);
};
const ROW = '.sw [data-row="engine.device"]';

async function open(browser, query) {
  const page = await (await browser.newContext({ viewport: { width: 1600, height: 1000 } })).newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && !m.text().startsWith('Failed to load resource') && errors.push(m.text()));
  await page.goto(`${URL_}/?example=1&theme=dark&mode=full&${query}`);
  await page.waitForSelector('#app[data-ready="1"]', { timeout: 90000 });
  await page.waitForFunction(() => document.querySelector('.ov-bl')?.dataset.mode === 'full', null, { timeout: 90000 });
  return { page, errors };
}
const meter = (page) =>
  page.evaluate(() => {
    const el = document.querySelector('.ov-bl');
    const d = el.dataset;
    return { gpu: d.gpu, why: d.gpuWhy, samples: Number(d.samples), seconds: Number(d.seconds), scale: Number(d.scale), text: el.innerText.replace(/\s+/g, ' '), status: document.querySelector('.status')?.innerText.replace(/\s+/g, ' ') ?? '' };
  });
const samples = (page, n) => page.waitForFunction((k) => Number(document.querySelector('.ov-bl')?.dataset.scale) === 1 && Number(document.querySelector('.ov-bl')?.dataset.samples) >= k, n, { timeout: 240000 });
/** G17: the card draws the view (while it compiles the scene's shader, the CPU does). */
const onCard = (page) => page.waitForFunction(() => !!document.querySelector('.ov-bl')?.dataset.gpu, null, { timeout: 240000 });
async function choose(page, value) {
  const list = page.locator(`${ROW} select`);
  // The window opens on the section it was left on; the engine's is one click away.
  if (!(await list.isVisible().catch(() => false))) {
    if (!(await page.locator('.sw').count())) await page.keyboard.press('Control+Comma');
    await page.locator('#sw-opt-engine').click();
  }
  await list.waitFor({ timeout: 10000 });
  await list.selectOption(value);
  await page.waitForTimeout(1200);
}
/** The Full view's canvas in 48 × 36 cells (mean of the three channels), and its mean. */
const cells = (page) =>
  page.evaluate(() => {
    const c = [...document.querySelectorAll('.vp-canvas-host canvas')].find((x) => x.getAttribute('aria-hidden') === 'true');
    const { data, width: w, height: h } = c.getContext('2d').getImageData(0, 0, c.width, c.height);
    const sum = new Float64Array(48 * 36);
    const n = new Float64Array(48 * 36);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const k = Math.floor((y * 36) / h) * 48 + Math.floor((x * 48) / w);
      const i = (y * w + x) * 4;
      sum[k] += (data[i] + data[i + 1] + data[i + 2]) / 3;
      n[k]++;
    }
    const grid = [...sum].map((s, k) => s / n[k]);
    return { grid, mean: grid.reduce((a, b) => a + b, 0) / grid.length };
  });

/** Settings ▸ Render engine ▸ Measure performance, and what it says. */
async function measure(page) {
  await choose(page, 'GPU');
  const row = page.locator('.sw [data-row="engine.measure"]');
  await row.locator('button').first().click();
  await page.waitForFunction(() => /samples/.test(document.querySelector('.sw [data-row="engine.measure"]')?.textContent ?? '') && /GPU|Native|workers/.test(document.querySelector('.sw [data-row="engine.measure"]')?.textContent ?? ''), null, { timeout: 60000 });
  return (await row.innerText()).replace(/\s+/g, ' ');
}

async function desktop() {
  const bin = ['repackshot.exe', 'repackshot'].map((n) => join(ROOT, 'engine/target/release', n)).find(existsSync);
  if (!bin) throw new Error('no launcher: cargo build --release -p rt-app in engine/');
  const dir = join(ROOT, 'out', 'gpu-desktop');
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const exe = join(dir, bin.endsWith('.exe') ? 'repackshot.exe' : 'repackshot');
  copyFileSync(bin, exe);
  writeFileSync(join(dir, 'portable.txt'), '');
  const child = spawn(exe, ['--serve-only', '--app-dir', join(ROOT, 'dist'), '--port', '4192'], { cwd: dir, stdio: ['ignore', 'pipe', 'pipe'] });
  const browser = await chromium.launch({ executablePath: process.env.REPACKSHOT_CHROMIUM, headless: true, args: ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist'] });
  try {
    const url = await new Promise((done, reject) => {
      let text = '';
      const timer = setTimeout(() => reject(new Error(`the launcher printed no URL: ${text}`)), 20000);
      const read = (c) => {
        text += c;
        const m = /http:\/\/127\.0\.0\.1:\d+\/#token=[0-9a-f]{32}/.exec(text);
        if (m) {
          clearTimeout(timer);
          done(m[0]);
        }
      };
      child.stdout.on('data', read);
      child.stderr.on('data', read);
    });
    const page = await (await browser.newContext({ viewport: { width: 1600, height: 1000 } })).newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => m.type() === 'error' && !m.text().startsWith('Failed to load resource') && errors.push(m.text()));
    await page.goto(url.replace('/#', '/?lang=en&theme=dark&example=1&mode=full#'));
    await page.waitForSelector('#app[data-ready="1"]', { timeout: 90000 });
    await page.waitForTimeout(1500);
    // The first start of a portable folder opens the model chooser.
    await page.locator('.sw .sw-chooser button', { hasText: 'Done' }).click({ timeout: 5000 }).catch(() => undefined);
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => document.querySelector('.ov-bl')?.dataset.mode === 'full', null, { timeout: 90000 });
    await onCard(page);
    await samples(page, 16);
    const first = await meter(page);
    check('desktop_auto', first.gpu !== '' && first.why === '', first);
    await choose(page, 'CPU');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => document.querySelector('.ov-bl')?.dataset.mode === 'full' && document.querySelector('.ov-bl')?.dataset.gpu === '', null, { timeout: 30000 });
    await samples(page, 40);
    const auto = await meter(page);
    const cpu = await cells(page);
    await choose(page, 'GPU');
    await page.keyboard.press('Escape');
    await onCard(page);
    await samples(page, 100);
    await page.waitForTimeout(2000);
    const onGpu = await meter(page);
    const gpu = await cells(page);
    check('desktop_gpu', onGpu.gpu !== '' && Math.abs(gpu.mean / cpu.mean - 1) < 0.01 && errors.length === 0, { ...onGpu, mean: [cpu.mean, gpu.mean], cpuSamplesPerSecond: auto.samples / auto.seconds, gpuSamplesPerSecond: onGpu.samples / onGpu.seconds, errors });
    const speed = await measure(page);
    check('desktop_measure', /GPU ·/.test(speed), { speed });
    await choose(page, 'CPU');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => document.querySelector('.ov-bl')?.dataset.mode === 'full', null, { timeout: 30000 });
    await samples(page, 2);
    const back = await meter(page);
    check('desktop_cpu', back.gpu === '' && /Native/i.test(back.text) && errors.length === 0, { ...back, errors });
  } finally {
    await browser.close();
    child.kill();
  }
}

if (args.includes('--desktop')) {
  await desktop();
  writeFileSync(join(ROOT, 'out', 'gpu-choice-desktop-check.json'), JSON.stringify(results, null, 1));
  process.exit(failed ? 1 : 0);
}

const withGpu = await chromium.launch({ executablePath: process.env.REPACKSHOT_CHROMIUM, headless: true, args: ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist'] });
const without = await chromium.launch({ executablePath: process.env.REPACKSHOT_CHROMIUM, headless: true, args: ['--disable-features=WebGPU', '--disable-webgpu', '--disable-gpu'] });
try {
  {
    const { page, errors } = await open(without, 'lang=en');
    await choose(page, 'GPU');
    await samples(page, 2);
    const row = (await page.locator(ROW).innerText()).replace(/\s+/g, ' ');
    const m = await meter(page);
    check('none', /No graphics card/.test(row) && /No graphics card/.test(m.text) && m.gpu === '' && errors.length === 0, { row, meter: m.text, errors });
  }
  {
    const { page, errors } = await open(withGpu, 'lang=en');
    await onCard(page);
    await samples(page, 24);
    const auto = await meter(page);
    check('auto', auto.gpu !== '' && auto.why === '' && !/Not on the GPU/.test(auto.text), auto);
    await choose(page, 'CPU');
    await page.keyboard.press('Escape');
    await samples(page, 100);
    const cpu = await cells(page);
    const cpuMeter = await meter(page);
    await choose(page, 'GPU');
    await page.locator(ROW).scrollIntoViewIfNeeded();
    const row = (await page.locator(ROW).innerText()).replace(/\s+/g, ' ');
    await page.screenshot({ path: join(SHOTS, 'gpu-setting.png') });
    await page.keyboard.press('Escape');
    await onCard(page);
    await samples(page, 100);
    await page.waitForTimeout(2500);
    const gpuMeter = await meter(page);
    const gpu = await cells(page);
    await page.screenshot({ path: join(SHOTS, 'gpu-meter.png') });
    const diff = gpu.grid.map((v, k) => Math.abs(v - cpu.grid[k])).sort((a, b) => b - a);
    const over = diff.filter((v) => v > 12).length;
    check('gpu', gpuMeter.gpu !== '' && gpuMeter.status.includes(`GPU · ${gpuMeter.gpu}`) && /Graphics card/.test(row) && Math.abs(gpu.mean / cpu.mean - 1) < 0.01 && over <= 8 && errors.length === 0, {
      card: gpuMeter.gpu, row, meter: gpuMeter.text, mean: [cpu.mean, gpu.mean], worst: diff.slice(0, 3), over,
      cpuSamplesPerSecond: cpuMeter.samples / cpuMeter.seconds, gpuSamplesPerSecond: gpuMeter.samples / gpuMeter.seconds, errors,
    });
    const speed = await measure(page);
    check('measure', /GPU ·/.test(speed), { speed });
    await choose(page, 'CPU');
    await samples(page, 2);
    const back = await meter(page);
    check('cpu', back.gpu === '' && !/GPU/.test(back.text), back);
  }
  {
    const { page, errors } = await open(withGpu, 'lang=es');
    await choose(page, 'GPU');
    const row = (await page.locator(ROW).innerText()).replace(/\s+/g, ' ');
    await page.keyboard.press('Escape');
    await onCard(page);
    await samples(page, 2);
    const es = await meter(page);
    check('es', /Renderizar con/.test(row) && /Tarjeta gráfica/.test(row) && /GPU/.test(es.text) && errors.length === 0, { row, meter: es.text, errors });
  }
} finally {
  await withGpu.close();
  await without.close();
  writeFileSync(join(ROOT, 'out', 'gpu-choice-check.json'), JSON.stringify(results, null, 1));
}
process.exit(failed ? 1 : 0);
