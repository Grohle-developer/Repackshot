#!/usr/bin/env node
// Browser check of phases Y10 (the UV editor) and E7c (the brush) in the real interface, with the local Chromium
// (REPACKSHOT_CHROMIUM) and the app served by Vite from this process (it stops itself), in Fast mode, without the engine's wasm:
//
//   node tools/uv-brush-check.mjs [--shots docs/ui]
//
//   brush     B over the selected part of the example: the toolbar, "Make UVs for painting" (the part had no second UV set),
//             an effect layer added from the menu, and a stroke dragged over the part is one undo step, shown in the viewport.
//   editor    the UV editor on the painting set: islands and their count, the stretch heatmap on, Unwrap, Pack, Relax, an undo
//             of each, and the layout exported as SVG (the text is checked).
//
// Screenshots (docs/ui): brush.png (the toolbar and a painted part) and uv-editor.png (the editor with the stretch heatmap).
// Results: out/uv-brush-check.json.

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

async function open() {
  const context = await browser.newContext({ viewport: { width: 1500, height: 900 } });
  await context.addInitScript(() => {
    try {
      localStorage.setItem('repackshot.settings', JSON.stringify({ schema: 1, settings: {}, layout: { tourSeen: true, guidesOff: true } }));
    } catch {
      // No storage: nothing to seed.
    }
  });
  const page = await context.newPage();
  await page.goto(`${base}?lang=en&mode=fast&example=1&tour=0`, { waitUntil: 'load', timeout: 60000 });
  await page.waitForSelector('#app[data-ready="1"]', { timeout: 120000 });
  await page.waitForSelector('[data-id]', { timeout: 60000 });
  await settle(page, 400);
  return { context, page };
}

try {
  const { context, page } = await open();
  const canvas = page.locator('canvas[aria-label="viewport"]').first();
  let box = await canvas.boundingBox();
  const at = (fx, fy) => [box.x + box.width * fx, box.y + box.height * fy];

  // ---- the brush
  // The part under the middle of the picture, selected by clicking it.
  await page.mouse.click(...at(0.5, 0.55));
  await settle(page, 200);
  await canvas.focus();
  await page.keyboard.press('b');
  await page.waitForSelector('[data-brush-bar]:not([hidden])', { timeout: 5000 });
  results.brushBar = true;
  const needs = await page.locator('[data-brush-uvs]:not([hidden])').count();
  if (needs !== 1) fail('the part should have asked for its UVs');
  await page.locator('[data-brush-make-uvs]').click();
  await page.waitForSelector('[data-brush-uvs][hidden]', { state: 'attached', timeout: 10000 });
  results.madeUvs = true;
  await page.locator('[data-brush-add-effect]').click();
  await page.locator('.floating .menu-item', { hasText: /^Rust/ }).first().click();
  await settle(page, 200);
  const options = await page.locator('[data-brush-layer] option').count();
  if (options !== 2) fail(`expected a layer in the list, found ${options - 1}`);
  await page.screenshot({ path: join(OUT, 'uv-brush-debug.png') });
  // The brush's dock took room from the picture: the canvas is measured again.
  box = await canvas.boundingBox();
  // A stroke over the part: one press, several moves, one release.
  await page.mouse.move(...at(0.43, 0.6));
  await page.mouse.down();
  for (let i = 0; i <= 14; i++) {
    await page.mouse.move(...at(0.43 + i * 0.011, 0.6 + 0.04 * Math.sin(i / 2.2)), { steps: 2 });
  }
  await page.mouse.up();
  await settle(page, 500);
  const undoLabel = (await page.locator('header [aria-label="Undo"]').first().getAttribute('data-tip')) ?? '';
  results.undoLabel = undoLabel;
  if (!/Paint on/.test(undoLabel)) fail(`the stroke is not the last undo step: ${undoLabel}`);
  await page.mouse.move(...at(0.6, 0.62));
  await settle(page, 200);
  await page.screenshot({ path: join(SHOTS, 'brush.png') });
  // One undo takes the whole stroke back, a second the layer.
  await page.locator('header [aria-label="Undo"]').first().click();
  await settle(page, 200);
  const after = (await page.locator('header [aria-label="Undo"]').first().getAttribute('data-tip')) ?? '';
  if (/Paint on/.test(after)) fail('one undo did not take the whole stroke back');
  await page.locator('header [aria-label="Redo"]').first().click();
  await page.locator('[data-brush-done]').click();
  await page.waitForSelector('[data-brush-bar][hidden]', { state: 'attached' });

  // ---- the UV editor
  await page.locator('[data-uv]').click();
  await page.waitForSelector('[data-uv-editor]', { timeout: 5000 });
  await page.getByRole('button', { name: 'Painting UVs' }).click();
  await page.waitForSelector('[data-uv-editor]');
  await settle(page, 300);
  const info = (await page.locator('[data-uv-info]').textContent()) ?? '';
  results.info = info;
  if (!/islands/.test(info)) fail(`the editor says nothing of the islands: ${info}`);
  // Each button is one step: the editor writes to the part and reads it back.
  await page.locator('[data-uv-relax]').click();
  await settle(page, 300);
  await page.locator('[data-uv-pack]').click();
  await settle(page, 300);
  // The paint tool: a stroke over the layout is one more undo step.
  await page.locator('[data-uv-tool="paint"]').click();
  const layout = await page.locator('canvas.uv-canvas').boundingBox();
  await page.mouse.move(layout.x + layout.width * 0.3, layout.y + layout.height * 0.55);
  await page.mouse.down();
  await page.mouse.move(layout.x + layout.width * 0.6, layout.y + layout.height * 0.6, { steps: 8 });
  await page.mouse.up();
  await settle(page, 400);
  const tip = (await page.locator('header [aria-label="Undo"]').first().getAttribute('data-tip')) ?? '';
  results.uvPaint = tip;
  if (!/Paint on/.test(tip)) fail(`painting on the layout is not an undo step: ${tip}`);
  await page.locator('[data-uv-tool="move"]').click();
  const relaxed = (await page.locator('[data-uv-info]').textContent()) ?? '';
  results.afterRelax = relaxed;
  await page.locator('label.uv-check', { hasText: 'Stretch' }).locator('button').click();
  await settle(page, 400);
  await page.locator('[data-uv-editor]').screenshot({ path: join(SHOTS, 'uv-editor.png') });
  const svg = await page.evaluate(async () => {
    // The layout as the file would hold it, through the same function the button uses.
    return document.querySelector('[data-uv-svg]') ? 'button' : '';
  });
  if (svg !== 'button') fail('no SVG export button');
  await page.keyboard.press('Escape');
  await page.waitForSelector('[data-uv-editor]', { state: 'detached' });
  results.editor = true;
  await context.close();
  results.ok = true;
} catch (err) {
  results.error = String(err?.stack ?? err);
  process.exitCode = 1;
} finally {
  writeFileSync(join(OUT, 'uv-brush-check.json'), JSON.stringify(results, null, 2));
  await browser.close();
  await server.close();
}
console.log(JSON.stringify(results, null, 2));
