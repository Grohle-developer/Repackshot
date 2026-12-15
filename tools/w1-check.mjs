#!/usr/bin/env node
// W1: the pin editor in the real interface (the Fast preview, headless Chromium with software rendering): add a disc and a strip
// to the environment, drag a marker on the unrolled preview, change a pin's intensity, put a pin where the environment is
// reflected at a point of the product (Place highlight), undo all of it, and capture `docs/ui/w1-pins.png`.
//
//   REPACKSHOT_CHROMIUM=... node tools/w1-check.mjs [--out docs/ui]
//
// Needs `npm ci`; it starts Vite itself and needs no rt.wasm. Exits 1 when a check fails.

import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { createServer } from 'vite';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const i = args.indexOf('--out');
const OUT = resolve(ROOT, i >= 0 && args[i + 1] ? args[i + 1] : 'docs/ui');
if (!process.env.REPACKSHOT_CHROMIUM) throw new Error('set REPACKSHOT_CHROMIUM');
mkdirSync(OUT, { recursive: true });

const server = await createServer({ root: ROOT, configFile: false, logLevel: 'error', server: { host: '127.0.0.1', port: 0, strictPort: false, hmr: false } });
await server.listen();
const url = server.resolvedUrls?.local[0];
const browser = await chromium.launch({ executablePath: process.env.REPACKSHOT_CHROMIUM, headless: true, args: ['--no-sandbox', '--use-gl=swiftshader', '--enable-unsafe-swiftshader'] });
let failed = 0;
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ` (${detail})` : ''}`);
  if (!ok) failed++;
};
try {
  const context = await browser.newContext({ viewport: { width: 1500, height: 1000 } });
  await context.addInitScript(() => {
    try {
      localStorage.setItem('repackshot.settings', JSON.stringify({ schema: 1, settings: {}, layout: { tourSeen: true, guidesOff: true } }));
    } catch {
      // No storage.
    }
  });
  const page = await context.newPage();
  page.on('pageerror', (e) => console.log(`page error: ${e}`));
  const settle = (ms = 200) => page.evaluate((w) => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, w)))), ms);
  await page.goto(`${url}?lang=en&mode=fast&example=1&tour=0`, { waitUntil: 'load', timeout: 60000 });
  await page.waitForSelector('#app[data-ready="1"]', { timeout: 120000 });
  await page.waitForSelector('[data-id]', { timeout: 60000 });
  await settle(400);
  // The scene inspector: nothing selected. The environment section, open.
  await page.keyboard.press('Escape');
  const section = page.locator('[data-section="environment"]');
  await section.scrollIntoViewIfNeeded();
  if ((await section.getAttribute('data-collapsed')) !== null) await section.locator('.section-head').click();
  const pinCount = () => page.locator('[data-pin]').count();
  check('no pins at the start', (await pinCount()) === 0);
  check('the preview is hidden with no pins', !(await page.locator('[data-pin-map]').isVisible()));

  // Add a disc and a strip.
  await page.click('[data-pin-add="D"]');
  await page.click('[data-pin-add="S"]');
  await settle(300);
  check('two pins after adding a disc and a strip', (await pinCount()) === 2, String(await pinCount()));
  check('the preview shows', await page.locator('[data-pin-map]').isVisible());

  // The state, as the page keeps it.
  const pins = () => page.evaluate(() => window.__repackshot?.store?.get?.().environment.pins ?? null).catch(() => null);
  const have = await pins();
  if (have === null) console.log('note: no window.__repackshot store hook; the checks read the interface instead');

  // Drag the first marker on the unrolled preview.
  const map = page.locator('[data-pin-map]');
  await map.scrollIntoViewIfNeeded();
  const box = await map.boundingBox();
  const azBefore = await page.locator('[data-pin="0"] input[type="range"]').first().inputValue();
  // The first pin is at azimuth -40 (u = 0.75 + 40/360), elevation 35 (v = 55/180).
  const at = (az, el) => ({ x: box.x + box.width * (((0.75 - az / 360) % 1 + 1) % 1), y: box.y + box.height * ((90 - el) / 180) });
  const from = at(-40, 35);
  const to = at(60, 10);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move((from.x + to.x) / 2, (from.y + to.y) / 2, { steps: 4 });
  await page.mouse.move(to.x, to.y, { steps: 4 });
  await page.mouse.up();
  await settle(300);
  const azAfter = await page.locator('[data-pin="0"] input[type="range"]').first().inputValue();
  const elAfter = await page.locator('[data-pin="0"] input[type="range"]').nth(1).inputValue();
  check('dragging the marker moves the pin', azBefore !== azAfter && Math.abs(Number(azAfter) - 60) < 4 && Math.abs(Number(elAfter) - 10) < 4, `az ${azBefore} to ${azAfter}, el ${elAfter}`);

  // Intensity of the second pin.
  const stops = page.locator('[data-pin="1"] input[type="range"]').nth(2);
  await stops.focus();
  await stops.fill('2.5');
  await stops.dispatchEvent('input');
  await stops.dispatchEvent('change');
  await settle(200);
  check('the intensity changes', (await stops.inputValue()) === '2.5');

  // Place highlight: a click on the product.
  await page.click('[data-pin-place="1"]');
  await settle(200);
  const banner = page.locator('.ov-pick:visible');
  check('the banner asks for a click', (await banner.count()) > 0 && /highlight of pin 2/i.test((await banner.first().textContent()) ?? ''));
  const canvas = page.locator('.vp canvas:visible').first();
  const vb = await canvas.boundingBox();
  const az1 = await page.locator('[data-pin="1"] input[type="range"]').first().inputValue();
  for (const fy of [0.5, 0.45, 0.55, 0.4, 0.6]) {
    for (const fx of [0.5, 0.45, 0.55, 0.4, 0.6]) {
      await page.mouse.click(vb.x + vb.width * fx, vb.y + vb.height * fy);
      await settle(120);
      if ((await banner.count()) === 0) break;
    }
    if ((await banner.count()) === 0) break;
  }
  check('the click on the product places the pin and ends the mode', (await banner.count()) === 0);
  const az1After = await page.locator('[data-pin="1"] input[type="range"]').first().inputValue();
  check('the pin moved to the reflection', az1 !== az1After, `az ${az1} to ${az1After}`);

  await page.evaluate(() => document.querySelector('[data-env-pins]').scrollIntoView({ block: 'start' }));
  await settle(300);
  await page.screenshot({ path: resolve(OUT, 'w1-pins.png') });
  console.log('wrote', resolve(OUT, 'w1-pins.png'));

  // Undo all of it: place, intensity, drag, two adds.
  for (let k = 0; k < 5; k++) {
    await page.keyboard.press('Control+z');
    await settle(100);
  }
  check('undo takes every step back', (await pinCount()) === 0, String(await pinCount()));
  await page.keyboard.press('Control+Shift+z');
  await settle(100);
  check('redo brings the first pin back', (await pinCount()) === 1);
  await page.click('[data-pin-add="R"]');
  await settle(100);
  await page.click('[data-pin-remove="0"]');
  await settle(100);
  check('a pin is removed', (await pinCount()) === 1);
} finally {
  await browser.close();
  await server.close();
}
process.exit(failed ? 1 : 0);
