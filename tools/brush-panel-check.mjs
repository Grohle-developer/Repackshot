#!/usr/bin/env node
// Browser check of the brush's panel (phases E7c and Y10) at the sizes of small screens, with the local Chromium
// (REPACKSHOT_CHROMIUM) and the app served by Vite from this process:
//
//   node tools/brush-panel-check.mjs [--size 1000x668] [--dpr 2] [--touch 1] [--lang en] [--name brush-panel] [--out docs/ui]
//
// Turns the brush on over the selected part of the example, makes its UVs, adds an effect layer, paints a stroke, leaves a
// screenshot (out/<name>.png) and prints how much of the viewport's canvas the brush's controls cover (the fix is that the
// number is zero: the controls sit beside the canvas, not over it).

import { existsSync, mkdirSync } from 'node:fs';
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
const [W, H] = opt('size', '1000x668').split('x').map(Number);
const DPR = Number(opt('dpr', '2'));
const TOUCH = opt('touch', '1') === '1';
const LANG = opt('lang', 'en');
const NAME = opt('name', 'brush-panel');
const OUT = resolve(ROOT, opt('out', 'out'));
mkdirSync(OUT, { recursive: true });

const executablePath = process.env.REPACKSHOT_CHROMIUM;
if (!executablePath || !existsSync(executablePath)) throw new Error('set REPACKSHOT_CHROMIUM to a Chromium or Chrome executable');

const server = await createServer({ root: ROOT, configFile: false, logLevel: 'error', server: { host: '127.0.0.1', port: 0, strictPort: false, hmr: false } });
await server.listen();
const base = server.resolvedUrls?.local[0];
const browser = await chromium.launch({ executablePath, headless: true, args: ['--no-sandbox'] });
const settle = (page, ms = 150) => page.evaluate((wait) => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, wait)))), ms);

try {
  const context = await browser.newContext({ viewport: { width: W, height: H }, deviceScaleFactor: DPR, hasTouch: TOUCH });
  await context.addInitScript(() => {
    try {
      localStorage.setItem('repackshot.settings', JSON.stringify({ schema: 1, settings: {}, layout: { tourSeen: true, guidesOff: true } }));
    } catch {
      // No storage: nothing to seed.
    }
  });
  const page = await context.newPage();
  await page.goto(`${base}?lang=${LANG}&mode=fast&example=1&tour=0&select=cap`, { waitUntil: 'load', timeout: 60000 });
  await page.waitForSelector('#app[data-ready="1"]', { timeout: 120000 });
  await settle(page, 500);
  await page.locator('[data-brush]').click();
  await page.waitForSelector('[data-brush-bar]:not([hidden])', { timeout: 5000 });
  if ((await page.locator('[data-brush-uvs]:not([hidden])').count()) === 1) {
    await page.locator('[data-brush-make-uvs]').click();
    await page.waitForSelector('[data-brush-uvs][hidden]', { state: 'attached', timeout: 10000 });
  }
  await page.locator('[data-brush-add-effect]').click();
  await page.locator('.floating .menu-item', { hasText: /^Rust|^Óxido/ }).first().click();
  await settle(page, 400);
  const measure = () =>
    page.evaluate(() => {
      const canvas = [...document.querySelectorAll('.vp-canvas-host canvas')].find((c) => !c.classList.contains('vp-backdrop')) ?? document.querySelector('.vp canvas');
      const c = canvas.getBoundingClientRect();
      const bar = document.querySelector('[data-brush-bar]').getBoundingClientRect();
      const ox = Math.min(c.right, bar.right) - Math.max(c.left, bar.left);
      const oy = Math.min(c.bottom, bar.bottom) - Math.max(c.top, bar.top);
      const covered = Math.max(0, ox) * Math.max(0, oy);
      return { canvas: [c.left, c.top, c.width, c.height].map(Math.round), bar: [bar.left, bar.top, bar.width, bar.height].map(Math.round), coveredShare: Number((covered / (c.width * c.height)).toFixed(3)) };
    });
  console.log(JSON.stringify({ size: `${W}x${H}@${DPR}`, ...(await measure()) }));
  await page.screenshot({ path: join(OUT, `${NAME}.png`) });
  await context.close();
} finally {
  await browser.close();
  await server.close();
}
