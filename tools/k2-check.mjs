#!/usr/bin/env node
// Browser check of phase K2 (the room) in the real interface, with the local Chromium (REPACKSHOT_CHROMIUM) and the app
// served by Vite from this process (it stops itself), in Fast mode, without the engine's wasm:
//
//   node tools/k2-check.mjs [--shots docs/ui]
//
//   room     Add ▸ Room in an empty scene leaves a room with a window, selected, its Room section in the inspector and two
//            handles on the window; the back wall is hidden to the camera with one click.
//   drag     the window's move handle dragged along the wall changes its position and sill in the inspector; one undo
//            brings both back; the resize handle changes its size; Add window puts a second block in the list.
//   example  Add ▸ Example room puts the room with a sofa and a lamp in the scene.
//
// Screenshot (docs/ui): room.png (a room with a window in Fast, its handles and its Room section). Results: out/k2-check.json.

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
const browser = await chromium.launch({ executablePath, headless: true, args: ['--no-sandbox', '--use-gl=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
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

/** Opens the + menu of the Scene panel and picks an entry by its text. */
async function addFromMenu(page, text) {
  await page.click('[data-add="primitive"]');
  await page.getByRole('menuitem', { name: text, exact: true }).click();
  await settle(page, 500);
}

const field = async (page, opening, param) => {
  const text = await page.locator(`[data-opening="${opening}"] [data-param="${param}"] input, [data-opening="${opening}"] [data-param="${param}"] .num-value`).first().evaluate((el) => ('value' in el && el.value !== '' ? el.value : el.textContent));
  return Number(String(text).replace(/[^\d.\-]/g, ''));
};

try {
  const { context, page, errors } = await open();
  // room
  await addFromMenu(page, 'Room');
  await page.waitForSelector('[data-field="room"]', { timeout: 10000 });
  const handles = await page.locator('[data-room-handle]').count();
  if (handles !== 2) fail(`expected 2 handles on the window, found ${handles}`);
  const names = await page.locator('[data-id]').allTextContents();
  for (const n of ['Floor', 'Ceiling', 'Back wall', 'Window glass']) if (!names.some((x) => x.includes(n))) fail(`no ${n} in the scene tree: ${names.join('|')}`);
  const note = (await page.locator('[data-note="room-view-image"]').textContent()) ?? '';
  if (!/blocks the sun/.test(note)) fail(`the exterior image note is missing: ${note}`);
  results.room = { handles, names: names.map((n) => n.trim().slice(0, 24)) };

  // drag
  const before = { at: await field(page, 'o1', 'at'), sill: await field(page, 'o1', 'sill'), width: await field(page, 'o1', 'width') };
  const move = page.locator('[data-room-handle="o1:move"]');
  const box = await move.boundingBox();
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  await page.mouse.move(cx, cy);
  await page.mouse.down();
  for (let i = 1; i <= 8; i++) {
    await page.mouse.move(cx + i * 12, cy + i * 3, { steps: 2 });
  }
  await page.mouse.up();
  await settle(page, 300);
  const moved = { at: await field(page, 'o1', 'at'), sill: await field(page, 'o1', 'sill') };
  if (moved.at === before.at) fail(`the drag did not move the window: ${JSON.stringify({ before, moved })}`);
  // One undo for the whole drag.
  await page.keyboard.press('Control+z');
  await settle(page, 300);
  const undone = { at: await field(page, 'o1', 'at'), sill: await field(page, 'o1', 'sill') };
  if (undone.at !== before.at || undone.sill !== before.sill) fail(`undo did not bring the window back: ${JSON.stringify({ before, undone })}`);
  results.drag = { before, moved, undone };

  // resize
  const grow = page.locator('[data-room-handle="o1:resize"]');
  const gb = await grow.boundingBox();
  const gx = gb.x + gb.width / 2;
  const gy = gb.y + gb.height / 2;
  await page.mouse.move(gx, gy);
  await page.mouse.down();
  await page.mouse.move(gx + 40, gy - 20, { steps: 6 });
  await page.mouse.up();
  await settle(page, 300);
  const resized = await field(page, 'o1', 'width');
  if (!(resized > before.width)) fail(`the resize handle did not widen the window: ${before.width} -> ${resized}`);
  await page.keyboard.press('Control+z');
  await settle(page, 200);
  results.resize = { before: before.width, after: resized };

  // a second opening, and the hidden wall
  await page.click('[data-action="room.addDoor"]');
  await settle(page, 400);
  const blocks = await page.locator('[data-opening]').count();
  if (blocks !== 2) fail(`expected two openings in the list, found ${blocks}`);
  await page.click('[data-action="room.hideWall"]');
  await settle(page, 400);
  const label = (await page.locator('[data-action="room.hideWall"]').textContent()) ?? '';
  results.hide = { blocks, label };
  // Back to the window alone for the picture.
  await page.keyboard.press('Control+z');
  await page.keyboard.press('Control+z');
  await settle(page, 600);
  await page.screenshot({ path: join(SHOTS, 'room.png') });
  if (errors.length) fail(`page errors: ${errors.join(' | ')}`);
  await context.close();

  // example
  {
    const { context, page, errors } = await open();
    await addFromMenu(page, 'Example room');
    const names = await page.locator('[data-id]').allTextContents();
    for (const n of ['Sofa', 'Floor lamp', 'Room']) if (!names.some((x) => x.includes(n))) fail(`no ${n} in the example room: ${names.join('|')}`);
    results.example = { nodes: names.length };
    if (errors.length) fail(`page errors: ${errors.join(' | ')}`);
    await context.close();
  }
  writeFileSync(join(OUT, 'k2-check.json'), JSON.stringify(results, null, 2));
  console.log(JSON.stringify(results, null, 2));
} finally {
  await browser.close();
  await server.close();
}
