#!/usr/bin/env node
// Browser check of phase W2 in the built app (the gallery of environments and saving the environment as a file), with
// the local Chromium; it serves dist/ itself on a free port and stops at the end (nothing is left running).
//
//   npm run build && REPACKSHOT_CHROMIUM="C:/Program Files/Google/Chrome/Application/chrome.exe" node tools/w2-check.mjs [--shots docs/ui]
//
//   gallery  Environment ▸ Environments lists the 39 recipes and the 8 panoramas by kind (Studio, Outdoor, Indoor,
//            Panoramas), each with its thumbnail loaded; the search narrows them in both languages.
//   apply    a click on a recipe lights the scene with it (the note names the recipe's file, 1024 × 512), the frame moves,
//            and one undo takes it back.
//   export   Save… downloads the current environment as .hdr and .exr at the size chosen: the Radiance header, the OpenEXR magic.
//
// Screenshot (docs/ui): environments.png. Results: out/w2-check.json.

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

try {
  const context = await browser.newContext({ viewport: { width: 1500, height: 1100 }, deviceScaleFactor: 1, acceptDownloads: true });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && !m.text().startsWith('Failed to load resource') && errors.push(m.text()));
  await page.goto(`${BASE}/?example=1&theme=dark&tour=0`);
  await page.waitForSelector('#app[data-ready="1"]', { timeout: 90000 });
  await page.waitForTimeout(1500);

  const section = page.locator('[data-section="environment"]');
  if ((await section.getAttribute('data-collapsed')) !== null) await section.locator('.section-head').click();
  const groups = section.locator('details[data-env-group]');
  ok((await groups.count()) === 4, `gallery: four groups (${await groups.count()})`);
  for (let i = 0; i < (await groups.count()); i++) {
    const g = groups.nth(i);
    if ((await g.getAttribute('open')) === null) await g.locator('summary').click();
  }
  const thumbs = section.locator('[data-env-gallery] .thumb');
  const total = await thumbs.count();
  ok(total === 39 + 8, `gallery: 39 recipes and 8 panoramas (${total})`);
  await page.waitForTimeout(800);
  const loaded = await thumbs.locator('img').evaluateAll((imgs) => imgs.filter((i) => i.complete && i.naturalWidth > 0).length);
  ok(loaded === total, `gallery: every thumbnail loaded (${loaded}/${total})`);
  const counts = await groups.evaluateAll((gs) => gs.map((g) => [g.getAttribute('data-env-group'), g.querySelectorAll('.thumb').length]));
  ok(JSON.stringify(counts) === JSON.stringify([['STUDIO', 20], ['OUTDOOR', 11], ['INDOOR', 8], ['PANORAMA', 8]]), `gallery: groups ${JSON.stringify(counts)}`);
  results.groups = counts;

  // Search, in both languages.
  const search = section.locator('[data-env-search]');
  await search.fill('window');
  const windows = await section.locator('[data-env-gallery] .thumb').count();
  await search.fill('ventana');
  const ventanas = await section.locator('[data-env-gallery] .thumb').count();
  ok(windows >= 5 && ventanas >= 5, `search: window and ventana both find the window recipes (${windows}/${ventanas})`);
  await search.fill('zzzz');
  ok(await section.getByText('No environment matches.').isVisible(), 'search: nothing matches says so');
  await search.fill('');
  await page.waitForTimeout(300);

  // Apply a recipe, then undo it.
  await search.fill('golden');
  await section.locator('[data-env-item="RECIPE:SKY_GOLDEN_HOUR_6"]').click();
  await page.waitForFunction(() => [...document.querySelectorAll('[data-section="environment"] p.note')].some((p) => p.textContent?.includes('repackshot-env-sky_golden_hour_6.hdr')), null, { timeout: 30000 });
  const note = (await section.locator('p.note').allTextContents()).find((n) => n.includes('repackshot-env-')) ?? '';
  ok(/1\D?024\D+512/.test(note), `apply: 1024 × 512 (${note})`);
  ok((await section.locator('[data-env-item="RECIPE:SKY_GOLDEN_HOUR_6"].is-active').count()) === 1, 'apply: the recipe is the active frame');
  await page.keyboard.press('Control+z');
  await page.waitForTimeout(500);
  ok((await section.locator('.is-active[data-env-item]').count()) === 0, 'apply: one undo takes it back');
  await page.keyboard.press('Control+y');
  await page.waitForTimeout(500);
  ok((await section.locator('[data-env-item="RECIPE:SKY_GOLDEN_HOUR_6"].is-active').count()) === 1, 'apply: redo brings it back');
  await search.fill('');
  await page.waitForTimeout(300);

  // Export: .hdr and .exr, at the size chosen.
  const box = section.locator('[data-env-export]');
  const selects = box.locator('select');
  const download = async (format, width) => {
    await selects.nth(0).selectOption(format);
    await selects.nth(1).selectOption(String(width));
    const [d] = await Promise.all([page.waitForEvent('download', { timeout: 30000 }), box.locator('button').click()]);
    const path = await d.path();
    return { name: d.suggestedFilename(), bytes: readFileSync(path) };
  };
  const hdr = await download('HDR', 512);
  ok(hdr.name === 'sky-golden-hour-6-512.hdr', `export: hdr name (${hdr.name})`);
  ok(hdr.bytes.subarray(0, 10).toString('latin1') === '#?RADIANCE' && hdr.bytes.toString('latin1', 0, 120).includes('-Y 256 +X 512'), 'export: the Radiance header and 512 × 256');
  const exr = await download('EXR', 1024);
  ok(exr.name === 'sky-golden-hour-6-1024.exr', `export: exr name (${exr.name})`);
  ok(exr.bytes[0] === 0x76 && exr.bytes[1] === 0x2f && exr.bytes[2] === 0x31 && exr.bytes[3] === 0x01, 'export: the OpenEXR magic');
  results.export = { hdr: [hdr.name, hdr.bytes.length], exr: [exr.name, exr.bytes.length] };

  // The shot: the whole window, the Studio group open and a recipe applied.
  await section.locator('[data-env-item="RECIPE:STUDIO_THREE_POINT"]').click();
  await page.waitForTimeout(1500);
  for (const name of ['OUTDOOR', 'INDOOR', 'PANORAMA']) {
    const g = section.locator(`details[data-env-group="${name}"]`);
    if ((await g.getAttribute('open')) !== null) await g.locator('summary').click();
  }
  await section.scrollIntoViewIfNeeded();
  await page.mouse.move(700, 250);
  await page.waitForTimeout(6000);
  await page.screenshot({ path: join(SHOTS, 'environments.png') });
  ok(errors.length === 0, `page errors: ${errors.join(' | ')}`);
  await context.close();
} finally {
  await browser.close();
  server.close();
}

writeFileSync(join(OUT, 'w2-check.json'), JSON.stringify({ results, failures }, null, 2));
if (failures.length > 0) {
  console.error(`w2-check: ${failures.length} failure(s)\n - ${failures.join('\n - ')}`);
  process.exit(1);
}
console.log('w2-check: ok', JSON.stringify(results));
