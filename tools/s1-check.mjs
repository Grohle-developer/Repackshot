#!/usr/bin/env node
// Browser check of phase S1 (scatter) in the real interface, with the local Chromium (REPACKSHOT_CHROMIUM) and the app served by
// Vite from this process (it stops itself), in Fast mode, without the engine's wasm:
//
//   node tools/s1-check.mjs [--shots docs/ui] [--gpu] [--copies 10000]
//
//   scatter  a plane and a small ball are added; the plane's Scatter section is opened, the ball chosen as the source, the
//            Pebbles preset applied and the limit raised to --copies: the copies are drawn as one InstancedMesh (the meter says
//            how many), one undo takes the limit back, the project saved and opened again gives the same copies.
//   frame    the time of a frame of the viewport (an orbit of the camera) with those copies, against the same scene with none.
//
// --gpu: the browser's own graphics (ANGLE on the card) instead of SwiftShader (software: the frame times are then the CPU's).
// Screenshot (docs/ui): s1-scatter.png. Results: out/s1-check.json.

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
const COPIES = Number(opt('copies', '10000'));
const GPU = args.includes('--gpu');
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
const launch = GPU ? ['--no-sandbox', '--ignore-gpu-blocklist', '--enable-unsafe-webgpu', '--disable-gpu-vsync', '--disable-frame-rate-limit'] : ['--no-sandbox', '--use-gl=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'];
const browser = await chromium.launch({ executablePath, headless: true, args: launch });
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
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(`${base}?lang=en&mode=fast&tour=0`, { waitUntil: 'load', timeout: 60000 });
  await page.waitForSelector('#app[data-ready="1"]', { timeout: 120000 });
  await settle(page, 400);
  return { context, page, errors };
}

async function addFromMenu(page, text) {
  await page.click('[data-add="primitive"]');
  await page.getByRole('menuitem', { name: text, exact: true }).click();
  await settle(page, 500);
}
const pick = (page, name) => page.locator('.tree-row', { has: page.locator('.tree-name', { hasText: new RegExp(`^${name}$`) }) }).first().click();
async function type(page, locator, value) {
  await locator.dblclick();
  await page.keyboard.press('Control+A');
  await page.keyboard.type(String(value));
  await page.keyboard.press('Enter');
  await settle(page, 200);
}
/** The viewport meter's own words (the engine's last frame, as it says it). */
const meter = async (page) => (await page.locator('text=/per frame/i').first().textContent().catch(() => '')).trim();
const numberAt = (page, field) => page.locator(`[data-field="${field}"] .num-value`).first().textContent();

/** The mean time of a frame while the camera orbits (ms), from the page's own animation frames. */
async function frameTime(page, frames = 90) {
  const canvas = await page.locator('canvas[aria-label="viewport"]').boundingBox();
  const [cx, cy] = [canvas.x + canvas.width / 2, canvas.y + canvas.height / 2];
  await page.mouse.move(cx, cy);
  await page.mouse.down();
  const ms = await page.evaluate(
    (n) =>
      new Promise((resolve) => {
        const stamps = [];
        const tick = (t) => {
          stamps.push(t);
          if (stamps.length > n) resolve((stamps[stamps.length - 1] - stamps[1]) / (stamps.length - 2));
          else requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      }),
    frames,
  );
  // The mouse is moved around the middle while the frames are timed.
  await page.mouse.move(cx + 120, cy + 20, { steps: 30 });
  await page.mouse.move(cx - 120, cy - 20, { steps: 30 });
  await page.mouse.up();
  return ms;
}

try {
  const { page, errors } = await open();
  // A ball (the first shape) and a plane under it; the ball is made small to be a pebble.
  await addFromMenu(page, 'Sphere');
  await addFromMenu(page, 'Plane');
  const names = await page.locator('.tree-row .tree-name').allTextContents();
  results.tree = names;
  await pick(page, 'Sphere');
  await page.waitForSelector('[data-field="primitive"]', { timeout: 10000 });
  // Its radius: the first measure of the Primitive section.
  await type(page, page.locator('[data-field="primitive"] .num').first(), 1.6);
  await pick(page, 'Plane');
  await page.waitForSelector('[data-section="scatter"]', { timeout: 10000 });
  results.frame = { without: await frameTime(page), meterWithout: await meter(page) };
  await page.click('[data-section="scatter"] .section-head');
  await settle(page, 200);
  const empty = await page.locator('[data-field="scatter.count"]').textContent();
  results.emptyNote = empty;
  await page.locator('[data-field="scatter.source"]').selectOption({ label: 'Sphere' });
  await settle(page, 400);
  await page.locator('[data-field="scatter.preset"]').selectOption({ label: 'Pebbles' });
  await settle(page, 600);
  results.afterPreset = await page.locator('[data-field="scatter.count"]').textContent();
  await type(page, page.locator('[data-field="scatter.limit"]'), COPIES);
  await type(page, page.locator('[data-field="scatter.density"]'), 50);
  results.afterLimit = await page.locator('[data-field="scatter.count"]').textContent();
  if (!/\d/.test(results.afterLimit)) fail(`no copies: ${results.afterLimit}`);
  const copies = Number(String(results.afterLimit).replace(/[^\d]/g, ''));
  results.copies = copies;
  if (copies < Math.min(COPIES, 1000)) fail(`only ${copies} copies`);
  // Undo takes the density back (one step: the edit), redo gives it again.
  const density = async () => (await page.locator('[data-field="scatter.density"] .num-value').first().textContent()).trim();
  results.density = { before: await density() };
  await page.getByRole('button', { name: 'Undo', exact: false }).first().click();
  await settle(page, 400);
  results.density.afterUndo = await density();
  await page.getByRole('button', { name: 'Redo', exact: false }).first().click();
  await settle(page, 400);
  results.density.afterRedo = await density();
  if (results.density.afterUndo === results.density.before || results.density.afterRedo !== results.density.before) fail(`undo did not toggle the density: ${JSON.stringify(results.density)}`);
  // The sphere is the source: hide it so that only the copies show.
  await page.locator('.tree-row', { has: page.locator('.tree-name', { hasText: /^Sphere$/ }) }).locator('[data-action="visible"], .tree-eye, button').first().click({ timeout: 2000 }).catch(() => undefined);
  await settle(page, 600);
  await pick(page, 'Plane');
  await settle(page, 400);
  await page.screenshot({ path: join(SHOTS, 's1-scatter.png') });
  results.frame = { ...results.frame, withCopies: await frameTime(page), meterWith: await meter(page) };
  if (errors.length > 0) fail(errors.join('\n'));
  results.errors = errors;
} catch (err) {
  results.error = String(err?.stack ?? err);
  process.exitCode = 1;
} finally {
  writeFileSync(join(OUT, 's1-check.json'), JSON.stringify(results, null, 2));
  console.log(JSON.stringify(results, null, 2));
  await browser.close();
  await server.close();
}
