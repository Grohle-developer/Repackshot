#!/usr/bin/env node
// Browser check of phase P9 (the Android tablet app) on the built interface, in the local Chromium with an Android
// tablet's profile: 1280 × 800 landscape at 2×, touch only, Android's user agent, and the app's `RepackshotAndroid`
// saver given to the page as packaging/android's MainActivity gives it (a stand-in that keeps the files). The APK's
// WebView is this same Chromium; what only the device has (its file picker, MediaStore) is checked on Android.
//
//   npm run engine:build && npm run build && node tools/tablet-check.mjs [--shots docs/ui]
//
//   load     a tap on Load example part fills the scene, with no console error
//   orbit    one finger dragged across the viewport turns the camera (the pixels change)
//   save     the menu (taps) ▸ Save project reaches the saver, not a browser download: one .repack, whole, whose
//            JSON opens (its parts are there)
//   shot     docs/ui/android-tablet.png
//
// Results: out/tablet-check.json.

import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 4231;
const args = process.argv.slice(2);
const shots = resolve(ROOT, args[args.indexOf('--shots') + 1] && args.includes('--shots') ? args[args.indexOf('--shots') + 1] : 'docs/ui');
const results = {};
const fail = (m) => {
  throw new Error(m);
};

const server = spawn('npx', ['vite', 'preview', '--port', String(PORT), '--strictPort'], { cwd: ROOT, stdio: 'ignore' });
await new Promise((r) => setTimeout(r, 2500));
const browser = await chromium.launch({ executablePath: process.env.REPACKSHOT_CHROMIUM ?? '/opt/pw-browsers/chromium', args: ['--no-sandbox', '--use-gl=swiftshader', '--enable-unsafe-swiftshader'] });
try {
  const context = await browser.newContext({
    viewport: { width: 1280, height: 800 },
    deviceScaleFactor: 2,
    hasTouch: true,
    isMobile: false,
    userAgent: 'Mozilla/5.0 (Linux; Android 15; Tablet; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/150.0.0.0 Safari/537.36',
  });
  await context.addInitScript(() => {
    // Android's WebView has none of the browser's file system pickers: the page saves through downloads, so the app.
    delete window.showSaveFilePicker;
    delete window.showOpenFilePicker;
    delete window.showDirectoryPicker;
    const files = [];
    const open = new Map();
    let next = 1;
    window.__saved = files;
    window.RepackshotAndroid = {
      begin: (name, mime) => (open.set(next, { name, mime, parts: [] }), next++),
      append: (id, b64) => open.get(id).parts.push(b64),
      finish: (id) => {
        const f = open.get(id);
        files.push({ name: f.name, mime: f.mime, text: f.parts.map((p) => atob(p)).join('') });
        return f.name;
      },
      abort: (id) => open.delete(id),
    };
  });
  const page = await context.newPage();
  const errors = [];
  let downloads = 0;
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && !/rt\.wasm|Failed to load resource/.test(m.text()) && errors.push(m.text()));
  page.on('download', () => downloads++);
  await page.goto(`http://localhost:${PORT}/`);
  await page.waitForSelector('#app[data-ready="1"]', { timeout: 90000 });

  // load
  await page.getByRole('button', { name: 'Load example part' }).tap();
  await page.waitForTimeout(2500);
  const parts = await page.evaluate(() => document.querySelector('aside')?.innerText ?? '');
  if (!/Body|Cap/.test(parts)) fail(`load: the tree shows no example parts: ${parts.slice(0, 200)}`);
  results.load = { ok: true, errors: [...errors] };

  // orbit: one finger across the canvas, through the DevTools protocol's touch events (as Android's WebView sends them)
  const canvas = await page.locator('main.vp canvas').first().boundingBox();
  const before = await page.locator('main.vp').screenshot();
  const cdp = await context.newCDPSession(page);
  const x0 = canvas.x + canvas.width * 0.4;
  const y0 = canvas.y + canvas.height * 0.5;
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: x0, y: y0 }] });
  for (let i = 1; i <= 12; i++) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x0 + i * 20, y: y0 }] });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await page.waitForTimeout(800);
  const after = await page.locator('main.vp').screenshot();
  if (before.equals(after)) fail('orbit: a finger dragged across the viewport changed nothing');
  results.orbit = { ok: true };

  // save, from the app menu with taps (no keyboard on a tablet)
  await page.locator('button.brand-btn').tap();
  await page.waitForTimeout(400);
  await page.locator('[role="menuitem"]', { hasText: 'Save project' }).first().tap();
  await page.waitForFunction(() => window.__saved.length > 0, null, { timeout: 30000 }).catch(async (err) => {
    await page.screenshot({ path: join(ROOT, 'out', 'tablet-check-save.png') });
    throw err;
  });
  const saved = await page.evaluate(() => window.__saved.map((f) => ({ name: f.name, mime: f.mime, size: f.text.length, head: f.text.slice(0, 1) })));
  if (downloads > 0) fail('save: the browser downloaded instead of the app saving');
  if (saved.length !== 1 || !saved[0].name.endsWith('.repack')) fail(`save: ${JSON.stringify(saved)}`);
  const project = await page.evaluate(() => JSON.parse(new TextDecoder().decode(Uint8Array.from(window.__saved[0].text, (c) => c.charCodeAt(0)))));
  if (!project || typeof project !== 'object') fail('save: the file is not JSON');
  results.save = { ok: true, file: saved[0] };

  if (errors.length > 0) fail(`console errors: ${errors.join(' | ')}`);
  mkdirSync(shots, { recursive: true });
  await page.keyboard.press('Escape');
  await page.waitForTimeout(500);
  await page.screenshot({ path: join(shots, 'android-tablet.png') });
  results.shot = join(shots, 'android-tablet.png');
  console.log('tablet check: load, orbit, save: ok');
} finally {
  mkdirSync(join(ROOT, 'out'), { recursive: true });
  writeFileSync(join(ROOT, 'out', 'tablet-check.json'), `${JSON.stringify(results, null, 2)}\n`);
  await browser.close();
  server.kill();
}
