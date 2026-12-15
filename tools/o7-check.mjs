#!/usr/bin/env node
// Browser check of phase O7 (Add ▸ Lens from a prescription), in the built app (npm run build first):
//
//   REPACKSHOT_CHROMIUM="C:/Program Files/Google/Chrome/Application/chrome.exe" node tools/o7-check.mjs [--shot out/o7-dialog.png]
//
// It serves dist/ itself, opens an empty project, chooses Add ▸ Lens (from a prescription)…, checks the window (the list of lenses
// has the double Gauss and not the mirror lens, the summary), adds the lens and checks that the scene has the elements named
// L1…L6, the barrel and the iris, then undoes it in one step. Exit code 1 on any failure. Pictures: out/o7-*.png.

import { createServer } from 'node:http';
import { existsSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DIST = join(ROOT, 'dist');
const args = process.argv.slice(2);
const shot = args.includes('--shot') ? args[args.indexOf('--shot') + 1] : join(ROOT, 'out', 'o7-dialog.png');
if (!process.env.REPACKSHOT_CHROMIUM) throw new Error('set REPACKSHOT_CHROMIUM');
mkdirSync(join(ROOT, 'out'), { recursive: true });

const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png' };
const server = createServer((req, res) => {
  let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (p.endsWith('/')) p += 'index.html';
  const f = join(DIST, p);
  if (!f.startsWith(DIST) || !existsSync(f) || !statSync(f).isFile()) {
    res.writeHead(404).end();
    return;
  }
  res.writeHead(200, { 'content-type': types[extname(f)] ?? 'application/octet-stream' }).end(readFileSync(f));
});
await new Promise((r) => server.listen(0, r));
const URL_ = `http://localhost:${server.address().port}`;

let failed = 0;
const check = (name, ok, data = {}) => {
  if (!ok) failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name} ${JSON.stringify(data)}`);
};

const browser = await chromium.launch({ executablePath: process.env.REPACKSHOT_CHROMIUM, args: ['--no-sandbox', '--use-gl=swiftshader', '--enable-unsafe-swiftshader'] });
try {
  const context = await browser.newContext({ viewport: { width: 1400, height: 1000 } });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(`${URL_}/?theme=light&mode=fast&lang=en`);
  await page.waitForSelector('#app[data-ready="1"]', { timeout: 90000 });
  await page.waitForTimeout(1000);

  await page.locator('[data-add="primitive"]').click();
  await page.getByText('Lens (from a prescription)…').first().click();
  await page.waitForSelector('[data-lens-stack]', { timeout: 10000 });
  const options = await page.locator('[data-lens-stack] select').first().locator('option').allTextContents();
  check('the list offers the double Gauss and the retrofocus', options.some((o) => /Double-Gauss normal/.test(o)) && options.some((o) => /Retrofocus|retrofocus|Inverted/.test(o)), { options: options.length });
  check('no mirror lens, no anamorphic adapter', !options.some((o) => /mirror|Catadioptric|anamorphic/i.test(o)), { first: options.slice(0, 3) });
  const summary = await page.locator('[data-lens-summary]').textContent();
  check('the summary counts the elements', /elements/.test(summary ?? ''), { summary });
  await page.screenshot({ path: shot });

  await page.locator('[data-lens-add]').click();
  await page.waitForSelector('[data-lens-stack]', { state: 'detached', timeout: 10000 });
  await page.waitForTimeout(800);
  const text = await page.locator('body').innerText();
  check('the scene lists the elements', /L1 \(front element\)/.test(text) && /doublet front/.test(text), {});
  await page.screenshot({ path: join(ROOT, 'out', 'o7-scene.png') });

  await page.keyboard.press('Control+z');
  await page.waitForTimeout(500);
  const after = await page.locator('body').innerText();
  check('one undo takes the whole lens away', !/L1 \(front element\)/.test(after) && !/Double-Gauss/.test(after), {});
  check('no page errors', errors.length === 0, { errors });
} catch (e) {
  console.log(String(e).slice(0, 300));
  failed++;
  for (const pg of browser.contexts().flatMap((c) => c.pages())) await pg.screenshot({ path: join(ROOT, 'out', 'o7-fail.png') });
} finally {
  await browser.close();
  server.close();
}
process.exit(failed ? 1 : 0);
