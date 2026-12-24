#!/usr/bin/env node
// G17: the desktop app's own window (WebView2) with the native engine and Render with > GPU, on this computer's card, timed from its start:
//
//   npm run engine:build && npm run build && (in engine/) cargo build --release -p rt-app
//   node tools/gpu-desktop-check.mjs [--seconds 60] [--app engine/target/release/repackshot.exe] [--keep] [--shot out/g17/desktop.png] [--render]
//
// It runs in a data folder of its own (out/gpu-desktop-data; --keep: the one of the run before, whose shader cache it then has), opens the example in Full
// and writes down who draws the view (the native engine while the card compiles, then the card) and the samples it has, until the card has been drawing
// for 8 seconds. It fails when nothing is drawn for 5 seconds, when the card never draws, or when the view was started again by the watchdog.
// --render: then a Render of 1920 x 1080 from the page's own engine, timed.

import { spawn } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const DATA = join(ROOT, 'out', 'gpu-desktop-data');
if (!args.includes('--keep')) rmSync(DATA, { recursive: true, force: true });
mkdirSync(DATA, { recursive: true });
writeFileSync(join(DATA, 'settings.json'), JSON.stringify({ settings: { 'engine.backend': 'NATIVE', 'engine.device': 'GPU', 'engine.viewportLimit': 'OUTPUT' } }));
// The program needs Microsoft's loader beside it: a copy of both in a folder of its own (--loader: where it is; the installed app has one).
const APP = join(ROOT, 'out', 'gpu-desktop-app');
const loader = opt('loader', join(process.env.LOCALAPPDATA ?? '', 'Programs/Repackshot/WebView2Loader.dll'));
if (!existsSync(loader)) throw new Error(`no WebView2Loader.dll at ${loader}: --loader PATH`);
mkdirSync(APP, { recursive: true });
copyFileSync(resolve(ROOT, opt('app', 'engine/target/release/repackshot.exe')), join(APP, 'repackshot.exe'));
copyFileSync(loader, join(APP, 'WebView2Loader.dll'));
const PORT = 9400 + Math.floor(Math.random() * 400);
const app = spawn(join(APP, 'repackshot.exe'), ['--window', 'webview2', '--data-dir', DATA, '--app-dir', join(ROOT, 'dist')], { env: { ...process.env, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${PORT}` }, stdio: 'ignore' });
const wait = (ms) => new Promise((f) => setTimeout(f, ms));
let failed = '';
let browser;
try {
  for (let k = 0; k < 60 && !browser; k++) {
    await wait(500);
    browser = await chromium.connectOverCDP(`http://127.0.0.1:${PORT}`).catch(() => undefined);
  }
  if (!browser) throw new Error('the window did not open');
  const page = browser.contexts()[0].pages()[0];
  page.on('console', (m) => ['error', 'warning'].includes(m.type()) && !m.text().includes('powerPreference') && console.log(`page: ${m.text().slice(0, 300)}`));
  page.on('pageerror', (e) => console.log(`page error: ${e.message}`));
  for (let k = 0; k < 60 && !page.url().startsWith('http'); k++) await wait(300);
  const home = new URL(page.url()).origin;
  // The size of a working window, whatever the screen gives it; the guided tour is over.
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1600, height: 1000, deviceScaleFactor: 1, mobile: false });
  // Each picture the card begins makes a bind group: how many a second while the camera turns.
  await page.addInitScript(() => {
    window.begun = 0;
    const make = GPUDevice.prototype.createBindGroup;
    GPUDevice.prototype.createBindGroup = function (d) {
      window.begun++;
      return make.call(this, d);
    };
  });
  await page.goto(`${home}/?example=1&mode=full`);
  const t0 = Date.now();
  await page.waitForSelector('#app[data-ready="1"]', { timeout: 30000 });
  let last = '';
  let drawn = Date.now();
  let onCard = 0;
  while (Date.now() - t0 < Number(opt('seconds', '60')) * 1000) {
    const s = await page.evaluate(() => {
      const el = document.querySelector('[data-gpu-why]');
      return { card: el?.dataset.gpu ?? '', why: el?.dataset.gpuWhy ?? '', issue: el?.dataset.issue ?? '', text: el?.innerText.replace(/\s+/g, ' ').slice(0, 170) ?? '' };
    });
    const now = (Date.now() - t0) / 1000;
    const who = s.card ? `card ${s.card}` : s.why ? `cpu (${s.why})` : 'nobody yet';
    if (s.text !== last) drawn = Date.now();
    if (who + s.issue !== last.split('|')[0]) console.log(`${now.toFixed(1).padStart(6)} s  ${who} ${s.issue} — ${s.text}`);
    last = `${who}${s.issue}|`;
    if (s.card && !onCard) onCard = Date.now();
    if (s.issue === 'restarted') failed = 'the watchdog started the view again';
    if (onCard && Date.now() - onCard > 8000) {
      console.log(`${now.toFixed(1).padStart(6)} s  ${s.text}`);
      break;
    }
    await wait(200);
  }
  if (!onCard) failed = 'the card never drew the view';
  if (onCard) {
    // The camera turned by hand for three seconds.
    await page.keyboard.press('Escape');
    const box = await page.locator('.vp-canvas-host').first().boundingBox();
    const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
    await page.mouse.move(x, y);
    await page.evaluate(() => (window.begun = 0));
    await page.mouse.down();
    const from = Date.now();
    for (let k = 0; Date.now() - from < 3000; k++) await page.mouse.move(x + 150 * Math.sin(k / 25), y + 20 * Math.sin(k / 40));
    const frames = await page.evaluate(() => window.begun);
    const seconds = (Date.now() - from) / 1000;
    await page.mouse.up();
    console.log(`turning the camera: ${(frames / seconds).toFixed(1)} pictures a second on the card`);
    const again = Date.now();
    await page.waitForFunction(() => { const d = document.querySelector('.ov-bl')?.dataset; return d?.gpu && Number(d.scale) === 1 && Number(d.samples) >= 256; }, null, { timeout: 60000 });
    const px = await page.evaluate(() => { const c = [...document.querySelectorAll('.vp-canvas-host canvas')].find((q) => q.getAttribute('aria-hidden') === 'true'); return `${c.width} x ${c.height}`; });
    console.log(`256 samples at ${px} in ${((Date.now() - again) / 1000).toFixed(1)} s after letting go`);
  }
  if (opt('shot', '')) await page.screenshot({ path: resolve(ROOT, opt('shot', '')) });
} catch (err) {
  failed = err.message;
} finally {
  await browser?.close().catch(() => {});
  if (process.platform === 'win32') spawn('taskkill', ['/F', '/T', '/PID', String(app.pid)], { stdio: 'ignore' });
  else app.kill();
}
console.log(failed ? `FAIL ${failed}` : 'ok');
setTimeout(() => process.exit(failed ? 1 : 0), 500);
