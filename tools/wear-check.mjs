#!/usr/bin/env node
// Browser check of phase E7 in the built app (visible wear), with the local Chromium; it needs the engine
// (public/engine/rt.wasm).
//
//   npm run engine:build && npm run build && node tools/wear-check.mjs [--url http://localhost:4204] [--shots docs/ui] [--only fast,full,render,chrome,scene]
//
// Without --url it serves dist/ with `vite preview` on port 4204 and stops it at the end.
//
//   fast    with the example's Body selected in Fast mode: the Wear section says where wear is seen, a new material
//           is clean (New pressed, Amount 0) and the bottle is drawn as ever. The basic Everything at once changes
//           the picture of the body once its bake arrives (what a bake holds of the wear: patina, scratches,
//           smudges, dust), in one undo step; undoing gives the clean picture back.
//   full    in Full mode the basic Aged starts the image over and the body is another picture (worn edges, dirt,
//           patina, scratches, dust on its shoulder); New gives the clean one back.
//   render  the render's file carries it: the same small render, clean and Aged, differ where the body is.
//   chrome  the note is achromatic and speaks Spanish.
//   scene   E7b, in Fast mode: "Follow the scene" is on for a new material and goes off and back in one undo step each;
//           every part of the model in one worn material draws its own variant ("Vary per part" off is another picture,
//           and undoing gives the first one back, pixel for pixel); the material's sphere in the inspector shows the wear
//           (it is not the clean one, and it is mottled), and the clean one is back when the wear goes.
//
// Screenshots (docs/ui): wear.png (the example in Full mode, its body under the basic Workshop, the Wear section
// beside it); wear-fast-variants.png (scene: the example in Fast mode, all its parts in one worn material).
// Results: out/wear-check.json.

import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 4204;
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

/** A page screenshot's clip as stats (decoded by the browser). */
async function clipStats(page, clip) {
  return fileStats(page, await page.screenshot({ clip }));
}

/** How far two pictures of the same size are: the cells (48 × 36) that differ by more than `by` levels, and the most. */
function apart(a, b, by = 3) {
  const d = a.grid.map((v, i) => Math.abs(v - b.grid[i]));
  return { cells: d.filter((v) => v > by).length, most: Math.max(...d) };
}

/** The frame of the camera on the page: where the picture is. */
const frameClip = (page) =>
  page.evaluate(() => {
    const r = document.querySelector('.frame-edge').getBoundingClientRect();
    return { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) };
  });

const wearPanel = (page) =>
  page.evaluate(() => {
    const sec = document.querySelector('[data-section="wear"]');
    return {
      note: sec?.querySelector('[data-field="wear.drawnNote"]')?.textContent ?? null,
      level: [...(sec?.querySelectorAll('.seg button[aria-pressed="true"]') ?? [])].map((b) => b.textContent.trim()),
      chip: [...(sec?.querySelectorAll('.chips .chip[aria-pressed="true"]') ?? [])].map((b) => b.textContent.trim()),
      amount: Number(sec?.querySelector('input[type="range"][aria-label="Amount"]')?.value ?? NaN),
    };
  });

async function openWear(page) {
  // The part may have been deselected on the way (Escape closes a window, and then deselects).
  if (!(await page.locator('[data-section="wear"]').count())) {
    await page.locator('.tree-name', { hasText: /^Body$/ }).click();
    await page.waitForSelector('[data-section="wear"]');
  }
  // The section may be folded: its body is shown when its head is pressed.
  const folded = await page.evaluate(() => {
    const sec = document.querySelector('[data-section="wear"]');
    sec?.scrollIntoView({ block: 'start' });
    const body = sec?.querySelector('.section-body');
    return !body || getComputedStyle(body).display === 'none' || body.getBoundingClientRect().height < 4;
  });
  if (folded) await page.locator('[data-section="wear"] .section-head').click();
  await settle(page, 200);
}

const chip = (page, text) => page.locator('[data-section="wear"] .chips .chip', { hasText: new RegExp(`^${text}$`) }).click();
const level = (page, text) => page.locator('[data-section="wear"] .seg button', { hasText: new RegExp(`^${text}$`) }).click();

async function setNumber(page, selector, value) {
  const el = page.locator(selector).first();
  await el.scrollIntoViewIfNeeded();
  await el.locator('.num-value').dblclick();
  await el.locator('input').fill(String(value));
  await el.locator('input').press('Enter');
  await settle(page, 150);
}

const samplesAtLeast = (page, n, timeout = 240000) =>
  page.waitForFunction((n) => Number(document.querySelector('.ov-bl')?.dataset.scale ?? 1) === 1 && Number(document.querySelector('.ov-bl')?.dataset.samples ?? 0) >= n, n, { timeout });

// ------------------------------------------------------------------ fast

async function fastCheck(browser) {
  const { page, context, errors } = await open(browser, `${EXAMPLE}&select=body&mode=fast`);
  const f = [];
  const log = {};
  await settle(page, 1500);
  await openWear(page);
  log.panel = await wearPanel(page);
  ok(/Wear is drawn in Full mode and in the render\. Fast mode shows an approximation/.test(log.panel.note ?? ''), `the note: ${log.panel.note}`, f);
  ok(log.panel.level.includes('New') && log.panel.amount === 0, `a new material is clean: ${JSON.stringify(log.panel)}`, f);
  const clip = await frameClip(page);
  await page.mouse.move(clip.x + 20, clip.y + clip.height + 30);
  const clean = await clipStats(page, clip);
  const again = await clipStats(page, clip);
  log.still = apart(clean, again);
  ok(log.still.cells === 0, `the Fast picture is not still: ${JSON.stringify(log.still)}`, f);
  await chip(page, 'Everything at once');
  // The bake comes in two passes.
  await settle(page, 6000);
  const worn = await clipStats(page, clip);
  log.worn = apart(clean, worn);
  log.undo = await undoTip(page);
  log.after = await wearPanel(page);
  ok(log.worn.cells >= 8 && log.worn.most > 6, `Everything at once in Fast: ${JSON.stringify(log.worn)}`, f);
  ok(/^Undo: Wear of /.test(log.undo), `the undo step: ${log.undo}`, f);
  ok(log.after.chip.includes('Everything at once') && log.after.amount === 1 && log.after.level.includes('Old'), `the panel after the basic: ${JSON.stringify(log.after)}`, f);
  await page.keyboard.press('Control+z');
  await settle(page, 3000);
  const back = await clipStats(page, clip);
  log.back = apart(clean, back);
  ok(log.back.cells === 0, `undone, the picture is not the clean one: ${JSON.stringify(log.back)}`, f);
  ok(errors.length === 0, `page errors: ${errors.join(' | ')}`, f);
  results.fast = { ok: f.length === 0, failures: f, ...log };
  console.log(`fast: ${f.length === 0 ? 'ok' : f.join('\n      ')}`);
  await context.close();
}

// ------------------------------------------------------------------ full

async function fullCheck(browser) {
  const { page, context, errors } = await open(browser, `${EXAMPLE}&select=body&mode=full`);
  const f = [];
  const log = {};
  await page.waitForFunction(() => document.querySelector('.ov-bl')?.dataset.mode === 'full', null, { timeout: 90000 });
  await samplesAtLeast(page, 32);
  await openWear(page);
  const clip = await frameClip(page);
  await page.mouse.move(clip.x + 20, clip.y + clip.height + 30);
  await settle(page, 400);
  const clean = await clipStats(page, clip);
  const before = (await meter(page)).samples;
  await chip(page, 'Aged');
  // The image starts over with the worn material.
  await page.waitForFunction((n) => Number(document.querySelector('.ov-bl')?.dataset.samples ?? 0) < n, before, { timeout: 60000 }).catch(() => {});
  log.restarted = (await meter(page)).samples < before;
  await samplesAtLeast(page, 48);
  await settle(page, 400);
  const worn = await clipStats(page, clip);
  log.worn = apart(clean, worn);
  ok(log.restarted, `Aged did not start the image over (${before} samples before)`, f);
  ok(log.worn.cells >= 12 && log.worn.most > 8, `Aged in Full: ${JSON.stringify(log.worn)}`, f);
  // The picture of the gallery: a part that has seen a workshop.
  await chip(page, 'Workshop');
  await settle(page, 1500);
  await page.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());
  await samplesAtLeast(page, 160, 400000);
  await settle(page, 600);
  await page.screenshot({ path: join(SHOTS, 'wear.png') });
  log.shot = 'wear.png';
  await level(page, 'New');
  await samplesAtLeast(page, 48);
  await settle(page, 400);
  const back = await clipStats(page, clip);
  log.back = apart(clean, back, 5);
  ok(log.back.cells <= 2, `New does not give the clean picture back: ${JSON.stringify(log.back)}`, f);
  ok(errors.length === 0, `page errors: ${errors.join(' | ')}`, f);
  results.full = { ok: f.length === 0, failures: f, ...log };
  console.log(`full: ${f.length === 0 ? 'ok' : f.join('\n      ')}`);
  await context.close();
}

// ------------------------------------------------------------------ render

async function renderCheck(browser) {
  const { page, context, errors } = await open(browser, `${EXAMPLE}&select=body`);
  const f = [];
  const log = {};
  const render = async () => {
    await page.click('.render-btn');
    await page.waitForSelector('.rw');
    await settle(page, 300);
    await page.locator('.rw .seg button', { hasText: /^PNG$/ }).first().click();
    await setNumber(page, '.rw [data-section="rw.size"] .num[aria-label="Width"]', 320);
    await setNumber(page, '.rw .num[aria-label="Samples"]', 24);
    const [d] = await Promise.all([page.waitForEvent('download', { timeout: 600000 }), page.locator('[data-render-window] .rw-foot .btn-primary').click()]);
    const bytes = readFileSync(await d.path());
    await page.keyboard.press('Escape');
    await settle(page, 300);
    await page.keyboard.press('Escape');
    await settle(page, 200);
    return fileStats(page, bytes);
  };
  await openWear(page);
  const clean = await render();
  const cleanAgain = await render();
  await openWear(page);
  await chip(page, 'Aged');
  await settle(page, 500);
  const worn = await render();
  log.noise = apart(clean, cleanAgain);
  log.worn = apart(clean, worn);
  // The same render twice is the same file; the worn one is another picture where the body is.
  ok(log.noise.cells === 0, `the same render twice differs: ${JSON.stringify(log.noise)}`, f);
  ok(log.worn.cells >= 12 && log.worn.most > 8, `the worn render against the clean one: ${JSON.stringify(log.worn)}`, f);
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
    const { page, context } = await open(browser, `example=1&select=body&theme=${theme}&lang=es`);
    await openWear(page);
    const note = await page.evaluate(() => {
      const el = document.querySelector('[data-field="wear.drawnNote"]');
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
    ok(note && /El desgaste se ve en el modo Completo y en el render\. El modo Rápido muestra una aproximación/.test(note.text), `${theme}: the note in Spanish: ${note?.text}`, f);
    ok(note && grey(note.color) && grey(note.background), `${theme}: the note is not grey: ${JSON.stringify(note)}`, f);
    await context.close();
  }
  results.chrome = { ok: f.length === 0, failures: f, ...log };
  console.log(`chrome: ${f.length === 0 ? 'ok' : f.join('\n        ')}`);
}

// ------------------------------------------------------------------ scene (E7b)

/** The material's sphere in the inspector: its picture's bytes, how much it varies across the sphere, and its mean. */
const sphereStats = (page) =>
  page.evaluate(async () => {
    const img = document.querySelector('img.mat-sphere');
    if (!img) return null;
    await img.decode();
    const c = document.createElement('canvas');
    c.width = img.naturalWidth;
    c.height = img.naturalHeight;
    const g = c.getContext('2d');
    g.drawImage(img, 0, 0);
    const { data, width: w, height: h } = g.getImageData(0, 0, c.width, c.height);
    const lum = (x, y) => 0.2126 * data[(y * w + x) * 4] + 0.7152 * data[(y * w + x) * 4 + 1] + 0.0722 * data[(y * w + x) * 4 + 2];
    // How far each point is from its neighbours, in the middle of the disc: a clean sphere is smooth.
    let rough = 0;
    let n = 0;
    for (let y = Math.round(h * 0.25); y < h * 0.75; y++)
      for (let x = Math.round(w * 0.25); x < w * 0.75; x++) {
        rough += Math.abs(4 * lum(x, y) - lum(x - 1, y) - lum(x + 1, y) - lum(x, y - 1) - lum(x, y + 1));
        n++;
      }
    return { src: img.src, rough: rough / n };
  });

async function sceneCheck(browser) {
  const { page, context, errors } = await open(browser, `${EXAMPLE}&select=body&mode=fast`);
  const f = [];
  const log = {};
  await settle(page, 1500);
  await openWear(page);
  const row = page.locator('[data-field="wear.around"]');
  const on = () => row.locator('[role="switch"]').first().evaluate((e) => e.getAttribute('aria-checked'));
  log.row = await row.textContent();
  log.tip = await row.getAttribute('data-tip');
  ok(/Follow the scene/.test(log.row ?? '') && /Modelled round edges wear/.test(log.tip ?? ''), `the row: ${log.row} / ${log.tip}`, f);
  ok((await on()) === 'true', `a new material does not follow the scene: ${await on()}`, f);
  await row.locator('[role="switch"]').first().click();
  await settle(page, 200);
  ok((await on()) === 'false', 'the switch does not go off', f);
  log.undo = await undoTip(page);
  ok(/^Undo: Wear of /.test(log.undo), `the undo step: ${log.undo}`, f);
  await page.keyboard.press('Control+z');
  await settle(page, 200);
  ok((await on()) === 'true', 'undone, the switch is not back on', f);

  // The sphere of the material.
  await page.waitForSelector('img.mat-sphere');
  const cleanSphere = await sphereStats(page);
  await chip(page, 'Weathered');
  await page.waitForFunction((src) => document.querySelector('img.mat-sphere') && document.querySelector('img.mat-sphere').src !== src, cleanSphere.src, { timeout: 60000 });
  await settle(page, 1000);
  const wornSphere = await sphereStats(page);
  log.sphere = { clean: cleanSphere.rough, worn: wornSphere.rough };
  ok(wornSphere.rough > cleanSphere.rough * 1.5, `the sphere is not mottled: ${JSON.stringify(log.sphere)}`, f);
  await level(page, 'New');
  await page.waitForFunction((src) => document.querySelector('img.mat-sphere')?.src === src, cleanSphere.src, { timeout: 60000 }).catch(() => ok(false, 'the clean sphere did not come back', f));
  await page.keyboard.press('Control+z');
  await page.keyboard.press('Control+z');
  await settle(page, 500);

  // Every part of the model in one material, worn.
  await page.locator('.tree-name').first().click();
  await settle(page, 300);
  const change = page.locator('[data-section="material"] button', { hasText: /^Change/ });
  if (await change.count()) await change.first().click();
  await settle(page, 300);
  await page.locator('[data-section="material"] .chips .chip', { hasText: /^Metal/ }).first().click();
  await page.locator('[data-section="material"] .thumbs button, [data-section="material"] .thumbs .thumb').filter({ hasText: /Copper/ }).first().click();
  await settle(page, 800);
  // More than one part changes material: the app may ask.
  const confirm = page.locator('button', { hasText: /^(Apply|Apply to all|Replace)/ });
  if (await confirm.count()) await confirm.first().click();
  await settle(page, 800);
  await openWear(page);
  await chip(page, 'Weathered');
  const clip = await frameClip(page);
  await page.mouse.move(clip.x + 20, clip.y + clip.height + 30);
  await settle(page, 12000);
  const varied = await clipStats(page, clip);
  log.parts = (await page.evaluate(() => document.querySelectorAll('.tree-name').length)) - 1;
  await page.screenshot({ path: join(SHOTS, 'wear-fast-variants.png') });
  const vary = page.locator('[data-section="wear"] .field', { hasText: /^Vary per part/ }).locator('[role="switch"]').first();
  await vary.click();
  await page.mouse.move(clip.x + 20, clip.y + clip.height + 30);
  await settle(page, 9000);
  const same = await clipStats(page, clip);
  log.vary = apart(varied, same);
  ok(log.vary.cells >= 8 && log.vary.most > 6, `"Vary per part" off is the same Fast picture: ${JSON.stringify(log.vary)}`, f);
  await page.keyboard.press('Control+z');
  await settle(page, 12000);
  log.back = apart(varied, await clipStats(page, clip));
  ok(log.back.cells === 0, `undone, the variants are not back: ${JSON.stringify(log.back)}`, f);
  ok(errors.length === 0, `page errors: ${errors.join(' | ')}`, f);
  await context.close();
  results.scene = { ok: f.length === 0, failures: f, ...log };
  console.log(`scene:  ${f.length === 0 ? 'ok' : f.join('\n        ')}`);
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
  const only = opt('only', 'fast,full,render,chrome,scene').split(',');
  if (only.includes('fast')) await fastCheck(browser);
  if (only.includes('full')) await fullCheck(browser);
  if (only.includes('render')) await renderCheck(browser);
  if (only.includes('chrome')) await chromeCheck(browser);
  if (only.includes('scene')) await sceneCheck(browser);
  writeFileSync(join(OUT, 'wear-check.json'), JSON.stringify(results, null, 2));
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
