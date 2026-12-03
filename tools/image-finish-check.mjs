#!/usr/bin/env node
// Browser check of phase E5b-2a in the built app (the image adjustments applied), with the local Chromium; it needs
// the engine (public/engine/rt.wasm).
//
//   npm run engine:build && npm run build && node tools/image-finish-check.mjs [--url http://localhost:4203] [--shots docs/ui] [--only view,fast,render,chrome]
//
// Without --url it serves dist/ with `vite preview` on port 4203 and stops it at the end.
//
//   view    in Full mode, with the example and the samples growing: each slider of Scene ▸ Image changes the picture
//           on the canvas within a moment and without starting the image over (the samples never go back). Vignette:
//           the corners darken and the centre stays. Saturation −1: the picture is grey; 1: more colour than at 0.
//           Contrast 1: the picture's values spread; −1: they gather. Sharpen: more local contrast. Glow: more light
//           around what is brightest, none taken away. Back at zero the picture is the one of before. One undo step
//           per slider. The note under the sliders says where they are seen.
//   fast    E5b-2b: the same in Fast mode, whose picture is the WebGL canvas: a page screenshot of the camera's frame
//           (nothing selected). Vignette darkens its corners and not its centre, saturation -1 greys it, contrast
//           spreads it, sharpen raises its local contrast, glow adds light and takes none; at zero, the same picture.
//   render  the render's file carries them: the same small render twice, without adjustments and with saturation −1
//           and vignette 1, as an 8-bit PNG and as a 16-bit one (the path of the linear sums): the second is grey and
//           its corners darker by the vignette's share; the first is neither.
//   chrome  the note is achromatic and speaks Spanish.
//
// Screenshot (docs/ui): image-adjustments.png (the example in Full mode with glow, contrast and vignette on, the
// Image section beside it).
// Results: out/image-finish-check.json.

import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 4203;
const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const SHOTS = resolve(ROOT, opt('shots', 'docs/ui'));
const OUT = join(ROOT, 'out');
mkdirSync(OUT, { recursive: true });
mkdirSync(SHOTS, { recursive: true });
const results = {};
const fail = (msg) => {
  throw new Error(msg);
};

function findChromium() {
  if (process.env.REPACKSHOT_CHROMIUM) return process.env.REPACKSHOT_CHROMIUM;
  for (const base of [process.env.PLAYWRIGHT_BROWSERS_PATH, '/opt/pw-browsers'].filter(Boolean)) {
    try {
      const dirs = execFileSync('ls', [base]).toString().split('\n').filter((d) => /^chromium-\d+$/.test(d)).sort().reverse();
      for (const d of dirs) if (existsSync(join(base, d, 'chrome-linux', 'chrome'))) return join(base, d, 'chrome-linux', 'chrome');
    } catch {
      // next
    }
  }
  return fail('no Chromium found (set REPACKSHOT_CHROMIUM)');
}

function stopServer(port) {
  const run = spawnSync('lsof', ['-t', '-i', `:${port}`]);
  for (const pid of (run.stdout?.toString() ?? '').split(/\s+/).filter(Boolean)) {
    try {
      process.kill(Number(pid), 'SIGTERM');
    } catch {
      // gone
    }
  }
}

async function waitFor(url, ms = 30000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try {
      if ((await fetch(url)).ok) return;
    } catch {
      // not yet
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  fail(`${url} did not answer`);
}

let BASE_URL = opt('url', null);
const EXAMPLE = 'example=1&preset=JEWELLERY&setup=REMBRANDT&theme=dark';

async function open(browser, query, width = 1600) {
  const context = await browser.newContext({ viewport: { width, height: 1000 }, deviceScaleFactor: 1, acceptDownloads: true });
  await context.addInitScript(installStats);
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && !m.text().startsWith('Failed to load resource') && errors.push(m.text()));
  await page.goto(`${BASE_URL}/?${query}`);
  await page.waitForSelector('#app[data-ready="1"]', { timeout: 90000 });
  return { page, context, errors };
}

const settle = (page, ms = 60) => page.evaluate((wait) => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, wait)))), ms);
const ok = (cond, text, failures) => {
  if (!cond) failures.push(text);
  return cond;
};
const undoTip = (page) => page.evaluate(() => document.querySelector('.hdr-center .icon-btn')?.getAttribute('data-tip') ?? '');
const meter = (page) =>
  page.evaluate(() => {
    const d = document.querySelector('.ov-bl')?.dataset ?? {};
    return { mode: d.mode ?? null, samples: Number(d.samples ?? 0), scale: Number(d.scale ?? 1) };
  });

/**
 * What a picture is, from its RGBA bytes: the mean luminance of its centre and of its corners, how far its channels
 * are from each other, how spread its values are, its local contrast, and its light in all. Installed in every page.
 */
function installStats() {
  window.__pictureStats = (data, w, h) => {
    const lum = (i) => 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2];
    const boxMean = (x0, y0, x1, y1) => {
      let s = 0, n = 0;
      for (let y = Math.floor(y0); y < y1; y++) for (let x = Math.floor(x0); x < x1; x++) { s += lum((y * w + x) * 4); n++; }
      return s / Math.max(1, n);
    };
    const cw = w * 0.08, ch = h * 0.08;
    const corners = (boxMean(0, 0, cw, ch) + boxMean(w - cw, 0, w, ch) + boxMean(0, h - ch, cw, h) + boxMean(w - cw, h - ch, w, h)) / 4;
    const centre = boxMean(w * 0.4, h * 0.4, w * 0.6, h * 0.6);
    let chroma = 0, sum = 0, sum2 = 0, edges = 0;
    const n = w * h;
    for (let p = 0; p < n; p++) {
      const i = p * 4;
      chroma += Math.max(data[i], data[i + 1], data[i + 2]) - Math.min(data[i], data[i + 1], data[i + 2]);
      const l = lum(i);
      sum += l;
      sum2 += l * l;
    }
    for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
      const i = (y * w + x) * 4;
      edges += Math.abs(4 * lum(i) - lum(i - 4) - lum(i + 4) - lum(i - w * 4) - lum(i + w * 4));
    }
    const mean = sum / n;
    // The picture in 48 × 36 cells (their mean luminance), to tell where it changed.
    const grid = [];
    for (let gy = 0; gy < 36; gy++) for (let gx = 0; gx < 48; gx++) grid.push(boxMean((gx * w) / 48, (gy * h) / 36, ((gx + 1) * w) / 48, ((gy + 1) * h) / 36));
    return { w, h, corners, centre, chroma: chroma / n, mean, spread: Math.sqrt(Math.max(0, sum2 / n - mean * mean)), edges: edges / n, grid };
  };
}

/** The Full view's canvas as it is now. */
const viewStats = (page) =>
  page.evaluate(() => {
    const c = [...document.querySelectorAll('.vp-canvas-host canvas')].find((x) => x.getAttribute('aria-hidden') === 'true');
    if (!c || c.width === 0) return null;
    const g = c.getContext('2d');
    if (!g) return null;
    return window.__pictureStats(g.getImageData(0, 0, c.width, c.height).data, c.width, c.height);
  });

/** A picture file's stats, decoded by the browser as it was written. */
const fileStats = (page, bytes) =>
  page.evaluate(
    async (b64) => {
      const bin = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
      const bitmap = await createImageBitmap(new Blob([bin], { type: 'image/png' }), { premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
      const c = document.createElement('canvas');
      c.width = bitmap.width;
      c.height = bitmap.height;
      const g = c.getContext('2d');
      g.drawImage(bitmap, 0, 0);
      return window.__pictureStats(g.getImageData(0, 0, c.width, c.height).data, c.width, c.height);
    },
    bytes.toString('base64'),
  );

/** Sets a slider of the Image section (its range input), as dragging it to the value does. */
async function setSlider(page, label, value) {
  const range = page.locator(`[data-section="image"] input[type="range"][aria-label="${label}"]`);
  await range.scrollIntoViewIfNeeded();
  await range.fill(String(value));
  // The view draws a change at its cadence.
  await settle(page, 700);
}

const sliderValues = (page) =>
  page.evaluate(() => Object.fromEntries([...document.querySelectorAll('[data-section="image"] input[type="range"]')].map((r) => [r.getAttribute('aria-label'), Number(r.value)])));

async function setNumber(page, selector, value) {
  const el = page.locator(selector).first();
  await el.scrollIntoViewIfNeeded();
  await el.locator('.num-value').dblclick();
  await el.locator('input').fill(String(value));
  await el.locator('input').press('Enter');
  await settle(page, 150);
}

async function fullView(browser, query = EXAMPLE) {
  const opened = await open(browser, `${query}&mode=full`);
  const { page } = opened;
  await page.waitForFunction(() => document.querySelector('.ov-bl')?.dataset.mode === 'full', null, { timeout: 90000 });
  // A full-resolution image with enough samples for two readings a moment apart to be the same picture.
  await page.waitForFunction(() => Number(document.querySelector('.ov-bl')?.dataset.scale ?? 1) === 1 && Number(document.querySelector('.ov-bl')?.dataset.samples ?? 0) >= 24, null, { timeout: 240000 });
  await settle(page, 500);
  return opened;
}

// ------------------------------------------------------------------ view

async function viewCheck(browser) {
  const { page, context, errors } = await fullView(browser);
  const f = [];
  const log = {};
  const note = await page.evaluate(() => document.querySelector('[data-field="image.postNote"]')?.textContent ?? null);
  ok(/drawn as you move them and written into every render\. Fast mode draws them on its own approximate picture/.test(note ?? ''), `the note: ${note}`, f);
  log.sliders = await sliderValues(page);
  ok(['Glow', 'Sharpen', 'Saturation', 'Contrast', 'Vignette'].every((k) => log.sliders[k] === 0), `the sliders of a new project: ${JSON.stringify(log.sliders)}`, f);
  const before = await viewStats(page);
  const samples0 = (await meter(page)).samples;
  log.before = { ...before, grid: undefined };
  ok(before && before.w > 400 && before.mean > 5, `the Full view before: ${JSON.stringify(before)}`, f);

  // Vignette.
  await setSlider(page, 'Vignette', 1);
  const vig = await viewStats(page);
  log.vignette = { corners: [before.corners, vig.corners], centre: [before.centre, vig.centre], undo: await undoTip(page) };
  ok(vig.corners < before.corners * 0.75 && Math.abs(vig.centre - before.centre) < Math.max(2, before.centre * 0.04), `vignette 1: corners ${before.corners.toFixed(1)} → ${vig.corners.toFixed(1)}, centre ${before.centre.toFixed(1)} → ${vig.centre.toFixed(1)}`, f);
  ok(log.vignette.undo === 'Undo: Image: Vignette', `the undo step: ${log.vignette.undo}`, f);
  await setSlider(page, 'Vignette', 0);
  const back = await viewStats(page);
  ok(Math.abs(back.corners - before.corners) < Math.max(1.5, before.corners * 0.04), `vignette back at 0: corners ${back.corners.toFixed(1)} against ${before.corners.toFixed(1)}`, f);

  // Saturation.
  await setSlider(page, 'Saturation', -1);
  const grey = await viewStats(page);
  await setSlider(page, 'Saturation', 1);
  const vivid = await viewStats(page);
  await setSlider(page, 'Saturation', 0);
  const plain = await viewStats(page);
  log.saturation = { chroma: { '-1': grey.chroma, 0: plain.chroma, 1: vivid.chroma } };
  ok(grey.chroma < 0.6 && plain.chroma > 1.5 && vivid.chroma > plain.chroma * 1.25, `saturation: chroma ${grey.chroma.toFixed(2)} at −1, ${plain.chroma.toFixed(2)} at 0, ${vivid.chroma.toFixed(2)} at 1`, f);

  // Contrast.
  await setSlider(page, 'Contrast', 1);
  const hard = await viewStats(page);
  await setSlider(page, 'Contrast', -1);
  const soft = await viewStats(page);
  await setSlider(page, 'Contrast', 0);
  log.contrast = { spread: { '-1': soft.spread, 0: plain.spread, 1: hard.spread } };
  ok(hard.spread > plain.spread * 1.1 && soft.spread < plain.spread * 0.92, `contrast: spread ${soft.spread.toFixed(1)} at −1, ${plain.spread.toFixed(1)} at 0, ${hard.spread.toFixed(1)} at 1`, f);

  // Sharpen.
  const flat = await viewStats(page);
  await setSlider(page, 'Sharpen', 1);
  const sharp = await viewStats(page);
  await setSlider(page, 'Sharpen', 0);
  log.sharpen = { edges: [flat.edges, sharp.edges] };
  ok(sharp.edges > flat.edges * 1.3, `sharpen 1: local contrast ${flat.edges.toFixed(2)} → ${sharp.edges.toFixed(2)}`, f);

  // Glow.
  const dull = await viewStats(page);
  await setSlider(page, 'Glow', 1);
  const glow = await viewStats(page);
  // Cell by cell: light is added around what is brightest, and taken from nowhere.
  const rise = glow.grid.map((v, i) => v - dull.grid[i]);
  const most = Math.max(...rise);
  const least = Math.min(...rise);
  log.glow = { mean: [dull.mean, glow.mean], mostAdded: most, mostTaken: least, cellsLit: rise.filter((v) => v > 1).length };
  ok(most > 4 && least > -0.75 && glow.mean > dull.mean, `glow 1: the cell that gained most +${most.toFixed(2)}, the one that lost most ${least.toFixed(2)}, mean ${dull.mean.toFixed(2)} → ${glow.mean.toFixed(2)}`, f);
  await setSlider(page, 'Glow', 0);

  // Everything back at zero: the picture of before (more samples, the same picture), and it never started over.
  const after = await viewStats(page);
  const samples1 = (await meter(page)).samples;
  log.after = { ...after, grid: undefined };
  log.samples = [samples0, samples1];
  ok(Math.abs(after.mean - before.mean) < Math.max(1, before.mean * 0.03) && Math.abs(after.chroma - before.chroma) < Math.max(0.5, before.chroma * 0.1), `back at zero: ${JSON.stringify({ mean: [before.mean, after.mean], chroma: [before.chroma, after.chroma] })}`, f);
  ok(samples1 >= samples0, `the image started over: ${samples0} → ${samples1} samples`, f);

  // The picture of the gallery: a little of everything a packshot takes.
  await setSlider(page, 'Glow', 0.6);
  await setSlider(page, 'Sharpen', 0.3);
  await setSlider(page, 'Contrast', 0.2);
  await setSlider(page, 'Vignette', 0.55);
  await page.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());
  await page.evaluate(() => document.querySelector('[data-section="image"]')?.scrollIntoView({ block: 'end' }));
  await page.mouse.move(700, 840);
  await settle(page, 900);
  await page.screenshot({ path: join(SHOTS, 'image-adjustments.png') });
  log.shot = 'image-adjustments.png';
  ok(errors.length === 0, `page errors: ${errors.join(' | ')}`, f);
  results.view = { ok: f.length === 0, failures: f, ...log };
  console.log(`view: ${f.length === 0 ? 'ok' : f.join('\n      ')}`);
  await context.close();
}

// ------------------------------------------------------------------ fast

async function fastCheck(browser) {
  const { page, context, errors } = await open(browser, `${EXAMPLE}&mode=fast`);
  const f = [];
  const log = {};
  await settle(page, 1500);
  // The camera's frame, inside its edge line.
  const clip = await page.evaluate(() => {
    const r = document.querySelector('.frame-edge').getBoundingClientRect();
    return { x: Math.round(r.x) + 2, y: Math.round(r.y) + 2, width: Math.round(r.width) - 4, height: Math.round(r.height) - 4 };
  });
  const shot = async () => {
    await page.mouse.move(clip.x + 20, clip.y + clip.height + 40);
    await settle(page, 400);
    return fileStats(page, await page.screenshot({ clip }));
  };
  const plain = await shot();
  const at = async (label, value) => {
    await setSlider(page, label, value);
    const s = await shot();
    await setSlider(page, label, 0);
    return s;
  };
  // The least of a vignette: the picture as it was (the background went dark through the filters' targets).
  const least = await at('Vignette', 0.01);
  log.least = Math.max(...least.grid.map((v, i) => Math.abs(v - plain.grid[i])));
  ok(log.least < 4, `a vignette of 0.01 moves a cell by ${log.least.toFixed(2)} levels`, f);
  const vig = await at('Vignette', 1);
  ok(vig.corners < plain.corners * 0.75 && Math.abs(vig.centre - plain.centre) < Math.max(2, plain.centre * 0.04), `vignette: corners ${plain.corners.toFixed(1)} → ${vig.corners.toFixed(1)}, centre ${plain.centre.toFixed(1)} → ${vig.centre.toFixed(1)}`, f);
  const grey = await at('Saturation', -1);
  ok(plain.chroma > 1.5 && grey.chroma < 0.6, `saturation −1: chroma ${plain.chroma.toFixed(2)} → ${grey.chroma.toFixed(2)}`, f);
  const hard = await at('Contrast', 1);
  ok(hard.spread > plain.spread * 1.1, `contrast 1: spread ${plain.spread.toFixed(1)} → ${hard.spread.toFixed(1)}`, f);
  const sharp = await at('Sharpen', 1);
  ok(sharp.edges > plain.edges * 1.2, `sharpen 1: local contrast ${plain.edges.toFixed(2)} → ${sharp.edges.toFixed(2)}`, f);
  const glow = await at('Glow', 1);
  const rise = glow.grid.map((v, i) => v - plain.grid[i]);
  ok(Math.max(...rise) > 1 && Math.min(...rise) > -1, `glow 1: cells from ${Math.min(...rise).toFixed(2)} to +${Math.max(...rise).toFixed(2)}`, f);
  const back = await shot();
  const apart = Math.max(...back.grid.map((v, i) => Math.abs(v - plain.grid[i])));
  ok(apart < 0.5, `back at zero the picture is ${apart.toFixed(2)} levels apart`, f);
  Object.assign(log, { corners: [plain.corners, vig.corners], chroma: [plain.chroma, grey.chroma], spread: [plain.spread, hard.spread], edges: [plain.edges, sharp.edges], glow: [Math.min(...rise), Math.max(...rise)], apart });
  ok(errors.length === 0, `page errors: ${errors.join(' | ')}`, f);
  results.fast = { ok: f.length === 0, failures: f, ...log };
  console.log(`fast: ${f.length === 0 ? 'ok' : f.join('\n      ')}`);
  await context.close();
}

// ------------------------------------------------------------------ render

async function renderCheck(browser) {
  const { page, context, errors } = await open(browser, EXAMPLE);
  const f = [];
  const log = {};
  const render = async (bits) => {
    await page.click('.render-btn');
    await page.waitForSelector('.rw');
    await settle(page, 300);
    await page.locator('.rw .seg button', { hasText: /^PNG$/ }).first().click();
    await settle(page, 150);
    await page.locator('.rw .seg button', { hasText: new RegExp(`^${bits}-bit$`) }).first().click();
    await setNumber(page, '.rw [data-section="rw.size"] .num[aria-label="Width"]', 240);
    await setNumber(page, '.rw .num[aria-label="Samples"]', 12);
    const [d] = await Promise.all([page.waitForEvent('download', { timeout: 600000 }), page.locator('[data-render-window] .rw-foot .btn-primary').click()]);
    const bytes = readFileSync(await d.path());
    await page.keyboard.press('Escape');
    await settle(page, 300);
    // Whatever opened over the scene (the results viewer) is closed.
    await page.keyboard.press('Escape');
    await settle(page, 200);
    return { name: d.suggestedFilename(), size: bytes.length, depth: bytes[24], stats: { ...(await fileStats(page, bytes)), grid: undefined } };
  };
  for (const bits of [8, 16]) {
    const plain = await render(bits);
    await setSlider(page, 'Saturation', -1);
    await setSlider(page, 'Vignette', 1);
    const done = await render(bits);
    await setSlider(page, 'Saturation', 0);
    await setSlider(page, 'Vignette', 0);
    log[`png${bits}`] = { plain, done };
    ok(plain.depth === bits && done.depth === bits, `PNG ${bits}: the files' bit depth is ${plain.depth} and ${done.depth}`, f);
    ok(plain.stats.chroma > 1.5 && done.stats.chroma < 0.6, `PNG ${bits}: chroma ${plain.stats.chroma.toFixed(2)} without, ${done.stats.chroma.toFixed(2)} with saturation −1`, f);
    ok(done.stats.corners < plain.stats.corners * 0.75, `PNG ${bits}: corners ${plain.stats.corners.toFixed(1)} without, ${done.stats.corners.toFixed(1)} with vignette 1`, f);
  }
  ok(errors.length === 0, `page errors: ${errors.join(' | ')}`, f);
  results.render = { ok: f.length === 0, failures: f, ...log };
  console.log(`render: ${f.length === 0 ? 'ok' : f.join('\n        ')}`);
  await context.close();
}

// ------------------------------------------------------------------ chrome

async function chromeCheck(browser) {
  const f = [];
  const log = {};
  for (const theme of ['dark', 'light']) {
    const { page, context } = await open(browser, `example=1&theme=${theme}&lang=es`);
    const note = await page.evaluate(() => {
      const el = document.querySelector('[data-field="image.postNote"]');
      if (!el) return null;
      const cs = getComputedStyle(el);
      return { text: el.textContent, color: cs.color, background: cs.backgroundColor };
    });
    log[theme] = note;
    const grey = (c) => {
      const m = /rgba?\(([^)]+)\)/.exec(c ?? '');
      if (!m) return true;
      const [r, g, b] = m[1].split(',').map((v) => Number(v.trim()));
      return Math.abs(r - g) <= 2 && Math.abs(g - b) <= 2;
    };
    ok(note && /se ven al moverlos y van en cada render\. El modo Rápido los dibuja sobre su propia imagen aproximada/.test(note.text), `${theme}: the note in Spanish: ${note?.text}`, f);
    ok(note && grey(note.color) && grey(note.background), `${theme}: the note is not grey: ${JSON.stringify(note)}`, f);
    const labels = await page.evaluate(() => [...document.querySelectorAll('[data-section="image"] input[type="range"]')].map((r) => r.getAttribute('aria-label')));
    ok(['Halo', 'Nitidez', 'Saturación', 'Contraste', 'Viñeta'].every((k) => labels.includes(k)), `${theme}: the sliders in Spanish: ${labels.join(', ')}`, f);
    await context.close();
  }
  results.chrome = { ok: f.length === 0, failures: f, ...log };
  console.log(`chrome: ${f.length === 0 ? 'ok' : f.join('\n        ')}`);
}

// ------------------------------------------------------------------ main

let server = null;
let browser = null;
try {
  if (!BASE_URL) {
    server = spawn('npx', ['vite', 'preview', '--port', String(PORT), '--strictPort'], { cwd: ROOT, stdio: 'ignore', shell: process.platform === 'win32' });
    BASE_URL = `http://localhost:${PORT}`;
    await waitFor(BASE_URL);
  }
  const { chromium } = await import('playwright-core');
  browser = await chromium.launch({ executablePath: findChromium(), headless: true, args: ['--no-sandbox', '--disable-gpu', '--use-gl=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
  const only = opt('only', 'view,fast,render,chrome').split(',');
  if (only.includes('view')) await viewCheck(browser);
  if (only.includes('fast')) await fastCheck(browser);
  if (only.includes('render')) await renderCheck(browser);
  if (only.includes('chrome')) await chromeCheck(browser);
  writeFileSync(join(OUT, 'image-finish-check.json'), JSON.stringify(results, null, 2));
  const all = Object.values(results).every((r) => r.ok);
  console.log(all ? 'all checks passed' : 'SOME CHECKS FAILED');
  process.exitCode = all ? 0 : 1;
} catch (err) {
  console.error(err?.stack ?? err);
  process.exitCode = 1;
} finally {
  await browser?.close().catch(() => {});
  if (server) stopServer(PORT);
}
