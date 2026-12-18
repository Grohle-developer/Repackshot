#!/usr/bin/env node
// Browser check of phase K5 (path guiding) in the built app, with the local Chromium and swiftshader, in Fast mode.
//
//   npm run engine:build && npm run build && node tools/k5-check.mjs [--url http://localhost:4475] [--shots docs/ui]
//
// Without --url it serves dist/ with `vite preview --port 4475 --strictPort` and stops it at the end (by the pid it
// started, never by name).
//
//   product   Render ▸ Advanced has Path guiding (Automatic · On · Off), Automatic pressed, and its note says that for
//             now Automatic renders without guiding and On turns it on;
//   interior  with the scene type Interior the same: Automatic guides nothing for now (the lead's call, ROADMAP K5);
//   on        On is one undo step ("Undo: Render settings") and its note says the render learns where the light comes
//             from first; undo brings Automatic back;
//   off       Off says the render samples without guiding;
//   engine    the page's engine (rt.wasm, through the worker) reports every feature bit, bit 31 included, as an unsigned
//             number;
//   es        the same labels in Spanish.
//
// Screenshot (docs/ui): k5-guiding-switch.png (the render window's Advanced section in an Interior scene).
// Results: out/k5-check.json.

import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 4475;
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
const failures = [];
const check = (key, ok, detail) => {
  results[key] = { ok: Boolean(ok), ...detail };
  if (!ok) failures.push(key);
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${key} ${JSON.stringify(detail)}`);
};

async function waitFor(url, ms = 30000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      // not yet
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`${url} did not answer`);
}

const settle = (page, ms = 120) => page.evaluate((wait) => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, wait)))), ms);

const ADVANCED = '.rw [data-section="rw.advanced"]';

async function openWindow(page) {
  await page.locator('canvas[aria-label="viewport"]').focus();
  await page.keyboard.press('Control+Enter');
  await page.waitForSelector('.rw');
  const head = page.locator(`${ADVANCED} > .section-head`);
  if ((await head.count()) && (await head.getAttribute('aria-expanded')) === 'false') await head.click();
  await page.locator(`${ADVANCED} [data-guiding]`).scrollIntoViewIfNeeded();
  await settle(page);
}

/** What the Path guiding row shows. */
const guidingState = (page) =>
  page.evaluate((sel) => {
    const box = document.querySelector(`${sel} [data-guiding]`);
    const row = box?.closest('.row, .rw-row') ?? box?.parentElement;
    return {
      label: row?.querySelector('label, .label, .row-label')?.textContent ?? row?.firstElementChild?.textContent ?? '',
      buttons: [...(box?.querySelectorAll('.seg button') ?? [])].map((b) => ({ text: b.textContent, pressed: b.getAttribute('aria-pressed') })),
      note: box?.querySelector('.note')?.textContent ?? '',
      aria: box?.querySelector('.seg')?.getAttribute('aria-label') ?? '',
    };
  }, ADVANCED);

const undoTip = (page) => page.locator('.hdr button[aria-label="Undo"], .hdr button[aria-label="Deshacer"]').first().getAttribute('data-tip');

let BASE_URL = opt('url', null);
let server = null;
let browser = null;
try {
  if (!existsSync(join(ROOT, 'dist', 'index.html'))) throw new Error('dist/ is missing: npm run build first');
  if (!BASE_URL) {
    server = spawn('npx', ['vite', 'preview', '--port', String(PORT), '--strictPort'], { cwd: ROOT, stdio: 'ignore', shell: process.platform === 'win32' });
    BASE_URL = `http://localhost:${PORT}`;
  }
  await waitFor(BASE_URL);
  const { chromium } = await import('playwright-core');
  browser = await chromium.launch({ executablePath: process.env.REPACKSHOT_CHROMIUM ?? '/opt/pw-browsers/chromium', headless: true, args: ['--no-sandbox', '--use-gl=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });

  for (const lang of ['en', 'es']) {
    const context = await browser.newContext({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 1 });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    page.on('console', (m) => m.type() === 'error' && !m.location().url.startsWith('https://api.github.com/') && errors.push(m.text()));
    // The engine's word, as the worker posts it (`ready.features`, already `>>> 0`).
    await page.addInitScript(() => {
      const W = window.Worker;
      window.__features = [];
      window.Worker = class extends W {
        constructor(...a) {
          super(...a);
          this.addEventListener('message', (e) => {
            if (e.data && e.data.type === 'ready') window.__features.push(e.data.features);
          });
        }
      };
    });
    await page.goto(`${BASE_URL}/?example=1&theme=dark&mode=fast&tour=0&lang=${lang}`);
    await page.waitForSelector('#app[data-ready="1"]', { timeout: 120000 });
    await settle(page, 400);
    const L = lang === 'en'
      ? { row: 'Path guiding', auto: 'Automatic', on: 'On', off: 'Off', interior: 'Interior', product: 'Product', offNote: 'samples without guiding', autoNote: 'For now Automatic renders without guiding', onNote: 'learns where the light comes from' }
      : { row: 'Guiado de caminos', auto: 'Automático', on: 'Activado', off: 'Desactivado', interior: 'Interior', product: 'Producto', offNote: 'muestrea sin guiado', autoNote: 'Por ahora Automático renderiza sin guiado', onNote: 'aprende primero de dónde viene la luz' };

    // (product) The row, Automatic pressed, its note.
    await openWindow(page);
    const product = await guidingState(page);
    check(`${lang}.product`, product.aria === L.row && JSON.stringify(product.buttons.map((b) => b.text)) === JSON.stringify([L.auto, L.on, L.off]) && product.buttons[0].pressed === 'true' && product.note.includes(L.autoNote), product);
    await page.keyboard.press('Escape');
    await settle(page);

    // (interior) The scene type Interior: Automatic still guides nothing.
    await page.locator('[data-guide="scene-type"] .seg button', { hasText: new RegExp(`^${L.interior}$`) }).click();
    await settle(page, 400);
    await openWindow(page);
    const interior = await guidingState(page);
    check(`${lang}.interior`, interior.buttons[0]?.pressed === 'true' && interior.note.includes(L.autoNote), interior);
    if (lang === 'en') {
      const box = await page.locator(`${ADVANCED}`).boundingBox();
      const win = await page.locator('.rw').boundingBox();
      await page.screenshot({ path: join(SHOTS, 'k5-guiding-switch.png'), clip: win ?? box ?? undefined });
    }

    // (on) On: one undo step; undo brings Automatic back.
    const tipBefore = await undoTip(page);
    await page.locator(`${ADVANCED} [data-guiding] .seg button`, { hasText: new RegExp(`^${L.on}$`) }).click();
    await settle(page);
    const on = await guidingState(page);
    const tipAfter = await undoTip(page);
    check(`${lang}.on`, on.buttons[1]?.pressed === 'true' && on.note.includes(L.onNote) && tipAfter !== tipBefore, { ...on, tipBefore, tipAfter });
    await page.keyboard.press('Control+z');
    await settle(page);
    const undone = await guidingState(page);
    check(`${lang}.undo`, undone.buttons[0]?.pressed === 'true' && undone.note.includes(L.autoNote), undone);

    // (off) Off says unguided.
    await page.locator(`${ADVANCED} [data-guiding] .seg button`, { hasText: new RegExp(`^${L.off}$`) }).click();
    await settle(page);
    const off = await guidingState(page);
    check(`${lang}.off`, off.buttons[2]?.pressed === 'true' && off.note.includes(L.offNote) && !off.note.includes(L.autoNote), off);

    // (engine) Every bit, read unsigned.
    const features = await page.evaluate(() => window.__features);
    check(`${lang}.engine`, features.length > 0 && features.every((f) => f === 4294967295), { features });
    check(`${lang}.errors`, errors.length === 0, { errors });
    await context.close();
  }
} catch (err) {
  results.error = String(err instanceof Error ? err.message : err);
  failures.push('error');
  console.log(`FAIL ${results.error}`);
} finally {
  results.ok = failures.length === 0;
  writeFileSync(join(OUT, 'k5-check.json'), JSON.stringify(results, null, 2));
  if (browser) await browser.close();
  if (server) server.kill();
  process.exitCode = failures.length ? 1 : 0;
}
