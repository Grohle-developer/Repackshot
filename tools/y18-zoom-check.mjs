#!/usr/bin/env node
// Browser check of Y18 (the interface never zooms as a web page), with the local Chrome and swiftshader.
//
//   npm run build && node tools/y18-zoom-check.mjs [--url http://host:port] [--port 4471]
//
// Without --url it serves dist/ with `vite preview` and stops it by its pid at the end.
//
//   (a) Ctrl + wheel on the chrome (the header) and a CDP pinch on the chrome leave visualViewport.scale at 1, the
//       layout width and devicePixelRatio unchanged;
//   (b) Ctrl + = and Ctrl + - (the browser's page zoom keys) change nothing either;
//   (c) a pinch and a Ctrl + wheel on the 3D viewport still move the camera (its canvas pixels change), while the
//       page does not scale.
// Results: out/y18-zoom-check.json.

import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const PORT = Number(opt('port', '4471'));
const BASE = opt('url', null);
const OUT = join(ROOT, 'out');
mkdirSync(OUT, { recursive: true });

const results = {};
const fail = (msg) => {
  throw new Error(msg);
};
const check = (key, ok, detail = {}) => {
  results[key] = { ok: Boolean(ok), ...detail };
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${key} ${JSON.stringify(detail)}`);
};

async function waitFor(url, ms = 60000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try {
      if ((await fetch(url)).ok) return;
    } catch {
      // not yet
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  fail(`${url} did not answer`);
}

let server = null;
let browser = null;
try {
  const chromium = (await import('playwright-core')).chromium;
  const exe = process.env.REPACKSHOT_CHROMIUM;
  if (!exe) fail('set REPACKSHOT_CHROMIUM to a Chrome/Chromium executable');
  const base = BASE ?? `http://localhost:${PORT}`;
  if (!BASE) {
    if (!existsSync(join(ROOT, 'dist', 'index.html'))) fail('dist/ is missing: run npm run build first');
    server = spawn(process.execPath, [join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js'), 'preview', '--port', String(PORT), '--strictPort'], { cwd: ROOT, stdio: 'ignore' });
    await waitFor(base);
  }
  browser = await chromium.launch({ executablePath: exe, headless: true, args: ['--no-sandbox', '--disable-gpu', '--use-gl=swiftshader', '--enable-unsafe-swiftshader', '--enable-pinch'] });
  const context = await browser.newContext({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 1, hasTouch: true, isMobile: args.includes('--mobile') });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(`${base}/?example=1&theme=dark&lang=en&mode=fast`);
  await page.waitForSelector('#app[data-ready="1"]', { timeout: 90000 });
  await page.waitForTimeout(1500);
  const cdp = await context.newCDPSession(page);

  const metrics = () =>
    page.evaluate(() => ({ scale: window.visualViewport?.scale ?? 1, dpr: window.devicePixelRatio, w: document.documentElement.clientWidth, iw: window.innerWidth }));
  const still = (a, b) => a.scale === 1 && b.scale === 1 && a.dpr === b.dpr && a.w === b.w && a.iw === b.iw;
  const before = await metrics();
  check('start_scale_1', before.scale === 1, before);

  // (a) the chrome: the header.
  const head = await page.locator('header, .header, .topbar').first().boundingBox();
  const hx = head ? head.x + head.width / 2 : 800;
  const hy = head ? head.y + head.height / 2 : 20;
  await page.mouse.move(hx, hy);
  await page.keyboard.down('Control');
  for (let i = 0; i < 4; i++) await page.mouse.wheel(0, -240);
  await page.keyboard.up('Control');
  await page.waitForTimeout(300);
  const afterWheel = await metrics();
  check('ctrl_wheel_on_chrome', still(before, afterWheel), afterWheel);

  await cdp.send('Input.synthesizePinchGesture', { x: hx, y: hy + 200, scaleFactor: 2.5, relativeSpeed: 300, gestureSourceType: 'touch' });
  await page.waitForTimeout(500);
  const afterPinch = await metrics();
  check('pinch_on_chrome', still(before, afterPinch), afterPinch);

  // (b) the zoom keys.
  for (const k of ['Control+Equal', 'Control+Equal', 'Control+Minus', 'Control+Digit0']) await page.keyboard.press(k);
  await page.waitForTimeout(300);
  const afterKeys = await metrics();
  check('zoom_keys', still(before, afterKeys), afterKeys);

  // (c) the viewport still zooms its camera. Its canvas pixels are the witness.
  const vp = await page.locator('.vp canvas').first().boundingBox();
  if (!vp) fail('no viewport canvas');
  const cx = vp.x + vp.width / 2;
  const cy = vp.y + vp.height / 2;
  const clip = { x: vp.x, y: vp.y, width: vp.width, height: vp.height };
  const shot = async () => (await page.screenshot({ clip })).toString('base64');
  const s0 = await shot();
  await page.mouse.move(cx, cy);
  await page.keyboard.down('Control');
  for (let i = 0; i < 4; i++) await page.mouse.wheel(0, -240);
  await page.keyboard.up('Control');
  await page.waitForTimeout(800);
  const s1 = await shot();
  const afterVpWheel = await metrics();
  check('ctrl_wheel_zooms_camera', s0 !== s1 && still(before, afterVpWheel), { changed: s0 !== s1, ...afterVpWheel });
  await cdp.send('Input.synthesizePinchGesture', { x: cx, y: cy, scaleFactor: 2.5, relativeSpeed: 300, gestureSourceType: 'touch' });
  await page.waitForTimeout(800);
  const s2 = await shot();
  const afterVpPinch = await metrics();
  check('pinch_zooms_camera', s1 !== s2 && still(before, afterVpPinch), { changed: s1 !== s2, ...afterVpPinch });

  check('no_page_errors', errors.length === 0, { errors });
  await context.close();
} finally {
  await browser?.close();
  if (server) server.kill();
  writeFileSync(join(OUT, 'y18-zoom-check.json'), JSON.stringify(results, null, 2));
}
const failed = Object.entries(results).filter(([, r]) => !r.ok);
if (failed.length) {
  console.error(`FAILED: ${failed.map(([k]) => k).join(', ')}`);
  process.exit(1);
}
console.log('y18-zoom-check: all ok');
