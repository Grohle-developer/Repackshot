#!/usr/bin/env node
// Browser check of phase N3 (the camera walk) in the real interface, with the local Chromium (REPACKSHOT_CHROMIUM) and
// the app served by Vite from this process (it stops itself), in Fast mode, without the engine's wasm:
//
//   node tools/camera-walk-check.mjs [--shots docs/ui]
//
//   trace   W turns the Trace walk tool on over the example, four clicks on the floor leave four handles, Enter makes a
//           walk clip: its bar is in the camera track, selected, with its properties (eye height, speed, gaze, steps).
//   around  Walk around in the animator makes a closed walk with one click.
//
// Screenshot (docs/ui): camera-walk.png (a traced walk: the curve and its points in the viewport, the bar in the timeline
// and the walk's properties). Results: out/camera-walk-check.json.

import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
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
const SHOTS = resolve(ROOT, opt('shots', 'docs/ui'));
const OUT = join(ROOT, 'out');
mkdirSync(OUT, { recursive: true });
mkdirSync(SHOTS, { recursive: true });
const results = {};
const fail = (msg) => {
  throw new Error(msg);
};

const executablePath = process.env.REPACKSHOT_CHROMIUM;
if (!executablePath || !existsSync(executablePath)) fail('set REPACKSHOT_CHROMIUM to a Chromium or Chrome executable');

const server = await createServer({ root: ROOT, configFile: false, logLevel: 'error', server: { host: '127.0.0.1', port: 0, strictPort: false, hmr: false } });
await server.listen();
const base = server.resolvedUrls?.local[0];
const browser = await chromium.launch({ executablePath, headless: true, args: ['--no-sandbox'] });
const settle = (page, ms = 150) => page.evaluate((wait) => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, wait)))), ms);

async function open(query) {
  const context = await browser.newContext({ viewport: { width: 1500, height: 900 } });
  await context.addInitScript(() => {
    try {
      localStorage.setItem('repackshot.settings', JSON.stringify({ schema: 1, settings: {}, layout: { tourSeen: true, guidesOff: true } }));
    } catch {
      // No storage: nothing to seed.
    }
  });
  const page = await context.newPage();
  await page.goto(`${base}?lang=en&mode=fast&example=1&tour=0${query}`, { waitUntil: 'load', timeout: 60000 });
  await page.waitForSelector('#app[data-ready="1"]', { timeout: 120000 });
  await page.waitForSelector('[data-id]', { timeout: 60000 });
  await settle(page, 400);
  return { context, page };
}

try {
  // trace
  {
    const { context, page } = await open('');
    const canvas = page.locator('.vp canvas:visible').first();
    await canvas.hover();
    await page.keyboard.press('w');
    await page.waitForSelector('[data-walk-chip]:not([hidden])', { timeout: 5000 });
    const box = await canvas.boundingBox();
    for (const [fx, fy] of [[0.18, 0.7], [0.36, 0.76], [0.64, 0.76], [0.82, 0.7]]) {
      await page.mouse.click(box.x + box.width * fx, box.y + box.height * fy);
      await settle(page, 100);
    }
    const handles = await page.locator('[data-walk-handle]').count();
    if (handles !== 4) fail(`expected 4 handles, found ${handles}`);
    await page.keyboard.press('Enter');
    await page.waitForSelector('.tl-bar', { timeout: 5000 });
    await settle(page, 400);
    const bar = (await page.locator('.tl-bar').first().textContent()) ?? '';
    if (!/walks/.test(bar)) fail(`the bar does not say the walk: ${bar}`);
    results.trace = { handles, bar };
    // The right panel scrolled so that the camera's moves (Trace walk) and the walk's properties are both on screen.
    await page.evaluate(() => {
      let el = document.querySelector('[data-animator]');
      while (el && el.scrollHeight <= el.clientHeight + 2) el = el.parentElement;
      if (el) el.scrollTop = 230;
    });
    await settle(page, 200);
    await page.screenshot({ path: join(SHOTS, 'camera-walk.png') });
    await context.close();
  }
  // around
  {
    const { context, page } = await open('');
    await page.locator('[data-id]', { hasText: 'Body' }).first().click();
    await page.click('[data-workspace="animation"]');
    await settle(page, 300);
    await page.click('[data-quick="WALK_AROUND"]');
    await page.waitForSelector('.tl-bar', { timeout: 5000 });
    const bar = (await page.locator('.tl-bar').first().textContent()) ?? '';
    if (!/walks/.test(bar)) fail(`the bar does not say the walk: ${bar}`);
    results.around = { bar };
    await context.close();
  }
  writeFileSync(join(OUT, 'camera-walk-check.json'), JSON.stringify(results, null, 2));
  console.log(JSON.stringify(results, null, 2));
} finally {
  await browser.close();
  await server.close();
}
