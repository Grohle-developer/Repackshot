#!/usr/bin/env node
// Screenshot of the paint layers in the scene tree (phase E7c): the example's Body with a Dust and a Rust layer painted, one of
// them hidden with its eye, the Parts tree showing them under the part. Needs REPACKSHOT_CHROMIUM; serves the app itself.
//
//   node tools/paint-layers-tree-shot.mjs [docs/ui/paint-layers-tree.png]

import { existsSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { createServer } from 'vite';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const out = resolve(ROOT, process.argv[2] ?? 'docs/ui/paint-layers-tree.png');
mkdirSync(dirname(out), { recursive: true });
const executablePath = process.env.REPACKSHOT_CHROMIUM;
if (!executablePath || !existsSync(executablePath)) throw new Error('set REPACKSHOT_CHROMIUM to a Chromium or Chrome executable');

const server = await createServer({ root: ROOT, configFile: false, logLevel: 'error', server: { host: '127.0.0.1', port: 0, strictPort: false, hmr: false } });
await server.listen();
const browser = await chromium.launch({ executablePath, headless: true, args: ['--no-sandbox', '--use-gl=swiftshader', '--enable-unsafe-swiftshader'] });
const settle = (page, ms = 150) => page.evaluate((wait) => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, wait)))), ms);
try {
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 800 } })).newPage();
  await page.goto(`${server.resolvedUrls.local[0]}?lang=en&mode=fast&example=1&tour=0`, { waitUntil: 'load', timeout: 90000 });
  await page.waitForSelector('#app[data-ready="1"]', { timeout: 120000 });
  await page.waitForSelector('[data-id]', { timeout: 60000 });
  await settle(page, 500);
  await page.locator('[data-id]', { hasText: /^Body/ }).first().click();
  await page.keyboard.press('b');
  await page.waitForSelector('[data-brush-bar]:not([hidden])');
  if ((await page.locator('[data-brush-uvs]:not([hidden])').count()) === 1) {
    await page.locator('[data-brush-make-uvs]').click();
    await page.waitForSelector('[data-brush-uvs][hidden]', { state: 'attached' });
  }
  for (const [effect, y, x0] of [['Dust', 372, 590], ['Rust', 400, 600]]) {
    await page.locator('[data-brush-add-effect]').click();
    await page.locator('.floating .menu-item', { hasText: new RegExp(`^${effect}`) }).first().click();
    await settle(page, 300);
    await page.mouse.move(x0, y);
    await page.mouse.down();
    for (let i = 1; i <= 14; i++) await page.mouse.move(x0 + i * 7, y + Math.sin(i / 3) * 6);
    await page.mouse.up();
    await settle(page, 300);
  }
  await page.locator('[data-brush-done]').click();
  await settle(page, 300);
  // Dust is hidden with its eye; Rust stays.
  const dust = page.locator('.tree-row[data-paint-layer]', { hasText: 'Dust' });
  await dust.hover();
  await dust.locator('.tree-actions button').first().click();
  await page.mouse.move(1000, 700);
  await settle(page, 2500);
  await page.screenshot({ path: out, clip: { x: 0, y: 130, width: 262, height: 290 } });
  console.log(out);
} finally {
  await browser.close();
  await server.close();
}
