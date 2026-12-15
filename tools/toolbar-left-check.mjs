#!/usr/bin/env node
// Browser check of the viewport toolbar's position (Settings ▸ Preferences ▸ Viewport and navigation ▸ Toolbar position),
// with the local Chromium (REPACKSHOT_CHROMIUM) and the app served by Vite from this process:
//
//   node tools/toolbar-left-check.mjs [--size 1280x800] [--dpr 1] [--touch 0] [--lang en] [--pos LEFT] [--name toolbar-left] [--out out]
//
// Opens the example with the toolbar at the position asked (TOP is the factory one), leaves a screenshot (<out>/<name>.png)
// and prints the boxes of the toolbar, the camera chip and the bottom cards, and whether the toolbar fits or scrolls.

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
const [W, H] = opt('size', '1280x800').split('x').map(Number);
const DPR = Number(opt('dpr', '1'));
const TOUCH = opt('touch', '0') === '1';
const LANG = opt('lang', 'en');
const POS = opt('pos', 'LEFT');
const NAME = opt('name', `toolbar-${POS.toLowerCase()}`);
const OUT = resolve(ROOT, opt('out', 'out'));
mkdirSync(OUT, { recursive: true });

const executablePath = process.env.REPACKSHOT_CHROMIUM;
if (!executablePath || !existsSync(executablePath)) throw new Error('set REPACKSHOT_CHROMIUM to a Chromium or Chrome executable');

const server = await createServer({ root: ROOT, configFile: false, logLevel: 'error', server: { host: '127.0.0.1', port: 0, strictPort: false, hmr: false } });
await server.listen();
const base = server.resolvedUrls?.local[0];
const browser = await chromium.launch({ executablePath, headless: true, args: ['--no-sandbox'] });

try {
  const context = await browser.newContext({ viewport: { width: W, height: H }, deviceScaleFactor: DPR, hasTouch: TOUCH });
  await context.addInitScript((pos) => {
    try {
      localStorage.setItem('repackshot.settings', JSON.stringify({ schema: 1, settings: { 'viewport.toolbar': pos }, layout: { tourSeen: true, guidesOff: true } }));
    } catch {
      // No storage: nothing to seed.
    }
  }, POS);
  const page = await context.newPage();
  await page.goto(`${base}?lang=${LANG}&mode=fast&example=1&tour=0&select=cap`, { waitUntil: 'load', timeout: 60000 });
  await page.waitForSelector('#app[data-ready="1"]', { timeout: 120000 });
  await page.waitForTimeout(700);
  const r = await page.evaluate(() => {
    const box = (sel) => {
      const el = document.querySelector(sel);
      if (!el) return null;
      const b = el.getBoundingClientRect();
      return [b.left, b.top, b.width, b.height].map(Math.round);
    };
    const tl = document.querySelector('.ov-tl');
    return {
      position: document.querySelector('.vp').dataset.toolbar,
      toolbar: box('.ov-tl'),
      chip: box('.ov-tr'),
      meter: box('.ov-bl'),
      axes: box('.ov-br'),
      scrolls: tl.scrollHeight > tl.clientHeight + 1 || tl.scrollWidth > tl.clientWidth + 1,
      more: tl.dataset.more ?? null,
    };
  });
  console.log(JSON.stringify({ size: `${W}x${H}@${DPR}`, ...r }));
  await page.screenshot({ path: join(OUT, `${NAME}.png`) });
  await context.close();
} finally {
  await browser.close();
  await server.close();
}
