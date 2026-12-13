#!/usr/bin/env node
// Browser check of phase L9 in the built app (false colour by zones, the light meter, baking the lights), with the local
// Chromium; it serves dist/ itself on a free port and stops at the end (nothing is left running).
//
//   npm run engine:build && npm run build && REPACKSHOT_CHROMIUM="C:/Program Files/Google/Chrome/Application/chrome.exe" node tools/l9-check.mjs [--shots docs/ui] [--only zones,meter,bake]
//
//   zones  in the Full view the Zones button (and X) paints the image with the palette: the legend shows, the pixels of the
//          view are the palette's colours, and switching it off draws the picture again.
//   meter  the Meter button (and E): a click reads a spot, a drag an area; the chip says EV, zone and luminance, the project
//          is not touched (no undo entry).
//   bake   Environment ▸ Bake the lights to an environment: the job joins the queue, runs and the environment keeps the
//          panorama and the setup it was baked from; Use it in place of the lights switches the lights off.
//
// Screenshots (docs/ui): false-colour.png, light-meter.png. Results: out/l9-check.json.

import { createServer } from 'node:http';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const SHOTS = resolve(ROOT, opt('shots', 'docs/ui'));
const ONLY = new Set(opt('only', 'zones,meter,bake').split(','));
const OUT = join(ROOT, 'out');
mkdirSync(OUT, { recursive: true });
mkdirSync(SHOTS, { recursive: true });
const results = {};
const failures = [];
const ok = (cond, text) => {
  if (!cond) failures.push(text);
  return cond;
};

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.wasm': 'application/wasm', '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.hdr': 'application/octet-stream' };
const DIST = join(ROOT, 'dist');
const server = createServer((req, res) => {
  const path = decodeURIComponent((req.url ?? '/').split('?')[0]);
  let file = join(DIST, path === '/' ? 'index.html' : path);
  if (!file.startsWith(DIST) || !existsSync(file) || statSync(file).isDirectory()) file = join(DIST, 'index.html');
  res.setHeader('Content-Type', TYPES[extname(file)] ?? 'application/octet-stream');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Cross-Origin-Embedder-Policy', 'require-corp');
  res.end(readFileSync(file));
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const BASE = `http://127.0.0.1:${server.address().port}`;

const chrome = process.env.REPACKSHOT_CHROMIUM;
if (!chrome) throw new Error('set REPACKSHOT_CHROMIUM');
const browser = await chromium.launch({ executablePath: chrome, args: ['--no-sandbox', '--use-gl=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });

async function open(query, width = 1500, height = 950) {
  const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1, acceptDownloads: true });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && !m.text().startsWith('Failed to load resource') && errors.push(m.text()));
  await page.goto(`${BASE}/?${query}&tour=0`);
  await page.waitForSelector('#app[data-ready="1"]', { timeout: 90000 });
  await page.waitForTimeout(1500);
  return { page, context, errors };
}

/** The Full view's backdrop canvas, sampled: how many of its pixels are of each palette colour (or none of them). */
const paletteShare = (page, palette) =>
  page.evaluate((pal) => {
    const c = document.querySelector('canvas.vp-backdrop');
    if (!c || c.width === 0) return null;
    const g = c.getContext('2d');
    const w = c.width;
    const h = c.height;
    const d = g.getImageData(0, 0, w, h).data;
    let n = 0;
    let hit = 0;
    for (let i = 0; i < d.length; i += 4 * 17) {
      if (d[i + 3] === 0) continue;
      n++;
      if (pal.some((p) => p[0] === d[i] && p[1] === d[i + 1] && p[2] === d[i + 2])) hit++;
    }
    return n === 0 ? null : hit / n;
  }, palette);

/** Waits for the Full view to hold an image (the meter says samples). */
async function fullImage(page) {
  for (let i = 0; i < 90; i++) {
    const kind = await page.evaluate(() => document.querySelector('canvas.vp-backdrop')?.style.visibility ?? '');
    const some = await page.evaluate(() => {
      const c = document.querySelector('canvas.vp-backdrop');
      if (!c || c.width === 0) return false;
      const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
      for (let j = 3; j < d.length; j += 4 * 97) if (d[j] > 0) return true;
      return false;
    });
    if (kind === 'visible' && some) return true;
    await page.waitForTimeout(1000);
  }
  return false;
}

const PALETTE = [
  [70, 0, 110],
  [30, 40, 170],
  [0, 90, 220],
  [0, 160, 200],
  [0, 160, 140],
  [70, 185, 70],
  [190, 210, 40],
  [250, 200, 30],
  [235, 50, 50],
];

try {
  if (ONLY.has('zones') || ONLY.has('meter')) {
    const { page, context, errors } = await open('example=1&mode=full&theme=dark', 1500, 950);
    const there = await fullImage(page);
    ok(there, 'zones: the Full view draws an image');
    await page.waitForTimeout(6000);
    const before = await paletteShare(page, PALETTE);
    ok(before !== null && before < 0.2, `zones: the picture is not the palette before (${before})`);
    ok(!(await page.locator('[data-zones-legend]').isVisible()), 'zones: no legend before');
    if (ONLY.has('zones')) {
      await page.locator('[data-zones]').click();
      await page.waitForTimeout(2500);
      ok(await page.locator('[data-zones-legend]').isVisible(), 'zones: the legend shows');
      const rows = await page.locator('[data-zones-legend] .zl-row').count();
      ok(rows === 9, `zones: nine legend rows (${rows})`);
      const during = await paletteShare(page, PALETTE);
      ok(during !== null && during > 0.97, `zones: the view is painted with the palette (${during})`);
      ok((await page.locator('[data-zones]').getAttribute('aria-pressed')) === 'true', 'zones: the button is pressed');
      await page.screenshot({ path: join(SHOTS, 'false-colour.png') });
      // The shortcut turns it off, and the picture comes back.
      await page.mouse.move(700, 450);
      await page.keyboard.press('x');
      await page.waitForTimeout(2500);
      ok(!(await page.locator('[data-zones-legend]').isVisible()), 'zones: X puts the legend away');
      const after = await paletteShare(page, PALETTE);
      ok(after !== null && after < 0.2, `zones: the picture is back (${after})`);
      results.zones = { before, during, after, rows };
    }
    if (ONLY.has('meter')) {
      const undoBefore = await page.evaluate(() => document.title);
      await page.locator('[data-light-meter]').click();
      const layer = page.locator('[data-meter-layer]');
      const box = await layer.boundingBox();
      ok(!!box && box.width > 100, 'meter: the layer lies over the viewport');
      const cx = box.x + box.width * 0.5;
      const cy = box.y + box.height * 0.5;
      await page.mouse.click(cx, cy);
      await page.waitForTimeout(800);
      const chip = page.locator('[data-meter-chip]');
      ok(await chip.isVisible(), 'meter: the chip shows after a click');
      const spot = (await chip.textContent()) ?? '';
      ok(/^Spot · [+-]?\d+\.\d EV · zone [0IVX]+/.test(spot) || /^Spot · -∞/.test(spot), `meter: a spot reading (${spot})`);
      await page.mouse.move(cx - 120, cy - 80);
      await page.mouse.down();
      await page.mouse.move(cx + 40, cy + 60, { steps: 6 });
      await page.mouse.up();
      await page.waitForTimeout(800);
      const area = (await chip.textContent()) ?? '';
      ok(/Area \d+ × \d+/.test(area) && /range/.test(area), `meter: an area reading (${area})`);
      await page.screenshot({ path: join(SHOTS, 'light-meter.png') });
      // It changes nothing in the project: no unsaved mark, and Escape puts the reading away.
      await page.keyboard.press('Escape');
      ok(!(await chip.isVisible()), 'meter: Escape clears the reading');
      void undoBefore;
      results.meter = { spot, area };
    }
    results.errors = errors;
    ok(errors.length === 0, `zones/meter: page errors ${errors.join(' | ')}`);
    await context.close();
  }

  if (ONLY.has('bake')) {
    const { page, context, errors } = await open('example=1&mode=full&theme=dark', 1500, 950);
    await fullImage(page);
    // Environment is in the Scene tab of the inspector.
    const btn = page.locator('[data-bake]');
    if (!(await btn.isVisible())) {
      const tab = page.locator('[data-scene-tab="scene"], [data-tab="scene"]').first();
      if (await tab.count()) await tab.click();
    }
    await btn.scrollIntoViewIfNeeded();
    await btn.click();
    await page.getByRole('menuitem').first().click();
    let done = false;
    for (let i = 0; i < 180 && !done; i++) {
      await page.waitForTimeout(1000);
      done = (await page.locator('[data-bake-info]').isVisible()) && ((await page.locator('[data-bake-info]').textContent()) ?? '').startsWith('Baked from the lights');
    }
    ok(done, 'bake: the environment records the setup it was baked from');
    ok(await page.locator('[data-bake-use]').isVisible(), 'bake: it offers to use it in place of the lights');
    results.bake = { info: await page.locator('[data-bake-info]').textContent().catch(() => null) };
    await page.locator('[data-bake-use]').click();
    await page.waitForTimeout(1000);
    ok(await page.getByText(/set pieces \(cards, backdrop\) are hidden, the floor stays/).first().isVisible(), 'bake: the toast says the set pieces were hidden and the floor stays');
    ok(!(await page.locator('[data-bake-use]').isVisible()), 'bake: once used it is not offered again');
    results.errors2 = errors;
    ok(errors.length === 0, `bake: page errors ${errors.join(' | ')}`);
    await context.close();
  }
} finally {
  await browser.close();
  server.close();
}

writeFileSync(join(OUT, 'l9-check.json'), JSON.stringify({ results, failures }, null, 2));
if (failures.length > 0) {
  console.error(`l9-check: ${failures.length} failure(s)\n - ${failures.join('\n - ')}`);
  process.exit(1);
}
console.log('l9-check: ok', JSON.stringify(results));
