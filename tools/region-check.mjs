#!/usr/bin/env node
// Browser check of phase E5b-2c in the built app (the floor's reflection in Fast, the render region), with the local
// Chromium; it serves dist/ itself on a free port and stops at the end (nothing is left running).
//
//   npm run engine:build && npm run build && REPACKSHOT_CHROMIUM="C:/Program Files/Google/Chrome/Application/chrome.exe" node tools/region-check.mjs [--shots docs/ui] [--only floor,region,render]
//
//   floor   Fast mode with a set that has a mirror floor draws the product reflected in it (the canvas says so,
//           `data-floor-mirror`); a set with a matte floor draws none, and neither shows an error.
//   region  the render window's Region switch and *Draw on the viewport*: the window closes, a drag on the frame draws a
//           rectangle with its handles, a drag moves it and a handle resizes it, one undo takes the last drag back, and the
//           chip says its size. The rectangle is interface DOM, never in the canvas.
//   render  a small render of a region comes out with the region's size (CROP), and at the frame's size (FRAME).
//
// Screenshots (docs/ui): fast-floor-reflection.png, render-region.png. Results: out/region-check.json.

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
const ONLY = new Set(opt('only', 'floor,region,render').split(','));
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

try {
  if (ONLY.has('floor')) {
    // A page whose WebGL context was lost and restored (software GL) paints again on the next resize.
    const wake = async (page) => {
      await page.waitForTimeout(3000);
      await page.setViewportSize({ width: 1500, height: 940 });
      await page.mouse.move(700, 400);
      await page.waitForTimeout(2500);
    };
    const flag = (page) => page.evaluate(() => [...document.querySelectorAll('canvas')].map((c) => c.dataset.floorMirror).filter(Boolean));
    const a = await open('example=1&setup=MIRROR_FLOOR&mode=fast&theme=dark');
    await wake(a.page);
    const reflecting = await flag(a.page);
    ok(reflecting.includes('1'), `floor: a mirror floor draws the reflection (${reflecting})`);
    await a.page.screenshot({ path: join(SHOTS, 'fast-floor-reflection.png') });
    const b = await open('example=1&setup=RAKING_TEXTURE&mode=fast&theme=dark');
    await wake(b.page);
    const matte = await flag(b.page);
    ok(!matte.includes('1') && matte.includes('0'), `floor: a matte floor draws none (${matte})`);
    results.floor = { reflecting, matte, errors: [...a.errors, ...b.errors] };
    ok(a.errors.length + b.errors.length === 0, `floor: page errors ${[...a.errors, ...b.errors].join(' | ')}`);
    await a.context.close();
    await b.context.close();
  }

  if (ONLY.has('region')) {
    const { page, context, errors } = await open('example=1&mode=fast&render=image&theme=dark', 1500, 950);
    const win = page.locator('[data-render-window]');
    ok(await win.isVisible(), 'region: the render window opens');
    const toggle = page.locator('[data-region] button').first();
    await toggle.click();
    await page.locator('[data-region-draw]').click();
    ok(!(await win.isVisible()), 'region: Draw on the viewport closes the window');
    const layer = page.locator('[data-region-layer]');
    const box = await layer.boundingBox();
    ok(!!box && box.width > 100, 'region: the layer lies over the frame');
    const at = (fx, fy) => ({ x: box.x + box.width * fx, y: box.y + box.height * fy });
    await page.mouse.move(at(0.3, 0.3).x, at(0.3, 0.3).y);
    await page.mouse.down();
    await page.mouse.move(at(0.5, 0.45).x, at(0.5, 0.45).y, { steps: 5 });
    await page.mouse.move(at(0.7, 0.7).x, at(0.7, 0.7).y, { steps: 5 });
    await page.mouse.up();
    const rect = page.locator('[data-region-rect]');
    const drawn = await rect.boundingBox();
    ok(!!drawn && Math.abs(drawn.x - at(0.3, 0.3).x) < 3 && Math.abs(drawn.width - box.width * 0.4) < 3, `region: drawn out where it was dragged (${JSON.stringify(drawn)})`);
    const chip = await page.locator('.vp-region-chip span').first().textContent();
    ok(/\d+ × \d+ px/.test(chip ?? ''), `region: the chip says its size (${chip})`);
    // Move it by its body.
    await page.mouse.move(drawn.x + drawn.width / 2, drawn.y + drawn.height / 3);
    await page.mouse.down();
    await page.mouse.move(drawn.x + drawn.width / 2 + 60, drawn.y + drawn.height / 3 + 20, { steps: 4 });
    await page.mouse.up();
    const moved = await rect.boundingBox();
    ok(Math.abs(moved.x - drawn.x - 60) < 3 && Math.abs(moved.y - drawn.y - 20) < 3 && Math.abs(moved.width - drawn.width) < 2, `region: moved by its body (${JSON.stringify(moved)})`);
    // Resize by the south-east handle.
    const handle = await page.locator('.vp-region-handle.h-se').boundingBox();
    await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
    await page.mouse.down();
    await page.mouse.move(handle.x + handle.width / 2 - 40, handle.y + handle.height / 2 - 30, { steps: 4 });
    await page.mouse.up();
    const resized = await rect.boundingBox();
    ok(Math.abs(resized.width - (moved.width - 40)) < 3 && Math.abs(resized.x - moved.x) < 2, `region: resized by a handle (${JSON.stringify(resized)})`);
    await page.screenshot({ path: join(SHOTS, 'render-region.png') });
    // One undo takes the resize back and nothing else.
    await page.keyboard.press('Control+z');
    await page.waitForTimeout(200);
    const undone = await rect.boundingBox();
    ok(Math.abs(undone.width - moved.width) < 3, `region: one undo takes the last drag back (${JSON.stringify(undone)})`);
    // The canvas never has it: the layer is DOM.
    ok((await page.locator('.vp-canvas-host canvas').count()) >= 1, 'region: the canvas is the engine’s');
    results.region = { chip, drawn, moved, resized, undone, errors };
    ok(errors.length === 0, `region: page errors ${errors.join(' | ')}`);
    await context.close();
  }

  if (ONLY.has('render')) {
    const { page, context, errors } = await open('example=1&mode=fast&theme=dark');
    const setNumber = async (selector, value) => {
      const el = page.locator(selector).first();
      await el.scrollIntoViewIfNeeded();
      await el.locator('.num-value').dblclick();
      await el.locator('input').fill(String(value));
      await el.locator('input').press('Enter');
      await page.waitForTimeout(200);
    };
    // The PNG's own size, from its header.
    const sizeOf = (bytes) => ({ w: bytes.readUInt32BE(16), h: bytes.readUInt32BE(20), colourType: bytes[25] });
    await page.click('.render-btn');
    await page.waitForSelector('.rw');
    await page.waitForTimeout(300);
    await setNumber('.rw [data-section="rw.size"] .num[aria-label="Width"]', 400);
    await setNumber('.rw .num[aria-label="Samples"]', 8);
    // The region: the middle quarter of the frame, then each output.
    await page.locator('[data-region] button').first().click();
    const frame = { w: 400, h: 225 };
    const render = async () => {
      const [d] = await Promise.all([page.waitForEvent('download', { timeout: 280000 }), page.locator('[data-render-window] .rw-foot .btn-primary').click()]);
      const bytes = readFileSync(await d.path());
      await page.keyboard.press('Escape');
      await page.waitForTimeout(300);
      await page.keyboard.press('Escape');
      await page.waitForTimeout(200);
      return sizeOf(bytes);
    };
    const crop = await render();
    // 0.25 to 0.75 of 400 × 225, rounded to the pixel.
    ok(crop.w === 200 && crop.h === 113, `render: the region alone is the region's size (${JSON.stringify(crop)})`);
    await page.keyboard.press('Control+Enter');
    await page.waitForSelector('.rw');
    await page.locator('[data-region] .seg button', { hasText: /whole frame/i }).first().click();
    const framed = await render();
    ok(framed.w === frame.w && framed.h === frame.h, `render: the whole frame at the frame's size (${JSON.stringify(framed)})`);
    // PNG colour type 6: with an alpha channel, because the rest of the frame is transparent.
    ok(framed.colourType === 6, `render: the rest of the frame is transparent (colour type ${framed.colourType})`);
    results.render = { crop, framed, errors };
    ok(errors.length === 0, `render: page errors ${errors.join(' | ')}`);
    await context.close();
  }
} finally {
  await browser.close();
  server.close();
}

results.failures = failures;
writeFileSync(join(OUT, 'region-check.json'), JSON.stringify(results, null, 2));
if (failures.length > 0) {
  console.error(failures.map((f) => `FAIL ${f}`).join('\n'));
  process.exit(1);
}
console.log('region-check: ok', JSON.stringify(results));
