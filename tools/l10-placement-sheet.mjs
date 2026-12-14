#!/usr/bin/env node
// L10: the screenshots of the two new placement modes, taken from the real interface (the Fast preview, headless Chromium
// with software rendering): `l10-direct.png` (Direct: a rectangle light after a click on the product, the viewport with its
// glyph and the inspector's three placement buttons) and `l10-orbit.png` (Orbit: the chip while a drag carries the light
// around the product, the light's azimuth changed).
//
//   REPACKSHOT_CHROMIUM=... node tools/l10-placement-sheet.mjs [--out docs/ui]
//
// Needs `npm ci`; it starts Vite itself and needs no rt.wasm.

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
const browser = await chromium.launch({ executablePath: process.env.REPACKSHOT_CHROMIUM, headless: true, args: ['--no-sandbox', '--use-gl=swiftshader'] });
try {
  const context = await browser.newContext({ viewport: { width: 1500, height: 900 } });
  await context.addInitScript(() => {
    try {
      localStorage.setItem('repackshot.settings', JSON.stringify({ schema: 1, settings: {}, layout: { tourSeen: true, guidesOff: true } }));
    } catch {
      // No storage.
    }
  });
  const page = await context.newPage();
  const settle = (ms = 200) => page.evaluate((w) => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, w)))), ms);
  await page.goto(`${url}?lang=en&mode=fast&example=1&tour=0`, { waitUntil: 'load', timeout: 60000 });
  await page.waitForSelector('#app[data-ready="1"]', { timeout: 120000 });
  await page.waitForSelector('[data-id]', { timeout: 60000 });
  await settle(400);
  await page.locator('[role="tab"]:visible:has-text("Lights"), button:visible[aria-label="Lights"]').first().click();
  await page.click('[data-add="light"]');
  await page.click('[role="menuitem"]:has-text("Rectangle")');
  await settle(300);
  const glyphs = page.locator('button[aria-label="Lights and cameras"]:visible').first();
  if (await glyphs.count()) await glyphs.click();
  const canvas = page.locator('.vp canvas:visible').first();
  const box = (await canvas.boundingBox());
  const shot = async (name) => {
    await settle(400);
    await page.screenshot({ path: resolve(OUT, name) });
    console.log('wrote', resolve(OUT, name));
  };

  // Direct: the click on the product.
  await page.click('[data-field="light"] [data-action="light.surface"]');
  await settle(200);
  const chip = page.locator('.ov-pick:visible', { hasText: 'smoothed normal' });
  for (const fy of [0.5, 0.45, 0.55, 0.4, 0.6]) {
    for (const fx of [0.5, 0.45, 0.55, 0.4, 0.6]) {
      await page.mouse.click(box.x + box.width * fx, box.y + box.height * fy);
      await settle(80);
      if ((await chip.count()) === 0) break;
    }
    if ((await chip.count()) === 0) break;
  }
  await shot('l10-direct.png');

  // Orbit: a drag, with the chip on.
  await page.click('[data-field="light"] [data-action="light.orbit"]');
  await settle(200);
  const x = box.x + box.width * 0.3;
  const y = box.y + box.height * 0.85;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 90, y - 14, { steps: 8 });
  await shot('l10-orbit.png');
  await page.mouse.up();
  await context.close();
} finally {
  await browser.close();
  await server.close();
}
