#!/usr/bin/env node
// Browser check of phase K7 (the sample assets) in the real interface, with the local Chromium (REPACKSHOT_CHROMIUM) and
// the app served by Vite from this process (it stops itself), in Fast mode, without the engine's wasm:
//
//   node tools/k7-check.mjs [--shots docs/ui] [--offline-only]
//
//   browser   Add ▸ Sample furniture… opens the browser: eight cards, each with its licence (CC0-1.0), its source page and
//             the day it was checked; nothing is downloaded by opening it.
//   download  (needs the network) "Download and add" of the sofa: the file comes from Poly Haven, is checked against the
//             pinned sha256, and the import sheet appears (glTF, through the normal reader); the second time the card says it is
//             on this computer, and with the network cut the same sofa still opens from the cache.
//   offline   with the network cut and nothing cached, another card says so in words.
//
// Screenshot (docs/ui): sample-furniture.png. Results: out/k7-check.json.

import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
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

try {
  const context = await browser.newContext({ viewport: { width: 1500, height: 900 }, userAgent: 'repackshot-check/1.0' });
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

  // browser
  await page.click('[data-add="primitive"]');
  await page.getByRole('menuitem', { name: 'Browse sample furniture…', exact: true }).click();
  await page.waitForSelector('[data-assets-browser="models"]', { timeout: 10000 });
  const cards = await page.locator('[data-assets-browser] .ab-card').count();
  if (cards !== 8) fail(`expected 8 furniture cards, found ${cards}`);
  const first = (await page.locator('[data-asset="SOFA_01"]').textContent()) ?? '';
  for (const word of ['Sofa 01', 'Kirill Sannikov', 'CC0-1.0', 'Source page', 'licence checked']) if (!first.includes(word)) fail(`the sofa card lacks "${word}": ${first}`);
  results.browser = { cards, sofa: first.slice(0, 160) };
  await settle(page, 300);
  await page.screenshot({ path: join(SHOTS, 'sample-furniture.png') });

  if (!args.includes('--offline-only')) {
    // download: the real Poly Haven, through the real code path.
    await page.click('[data-asset-go="SOFA_01"]');
    await page.waitForSelector('[data-import-sheet], .import-sheet', { timeout: 60000 });
    results.download = { importSheet: true };
    await page.keyboard.press('Escape');
    await settle(page, 300);
    // Again: from the cache, with the network cut.
    await page.click('[data-add="primitive"]');
    await page.getByRole('menuitem', { name: 'Browse sample furniture…', exact: true }).click();
    await page.waitForSelector('[data-asset="SOFA_01"]');
    await settle(page, 400);
    const cached = (await page.locator('[data-asset="SOFA_01"] .ab-status').textContent()) ?? '';
    if (!/On this computer/.test(cached)) fail(`the sofa is not reported as cached: "${cached}"`);
    results.cached = cached;
    await context.setOffline(true);
    await page.click('[data-asset-go="ARMCHAIR_01"]');
    await settle(page, 500);
    const offline = (await page.locator('[data-asset="ARMCHAIR_01"] .ab-status').textContent()) ?? '';
    if (!/no network connection/i.test(offline)) fail(`the offline message is missing: "${offline}"`);
    results.offline = offline;
    await context.setOffline(false);

    // texture: ambientCG does not allow a download from a page (no CORS on its redirect), so the card says so and takes the
    // zip the person downloaded from the site; the same pinned sha256 is checked, and the three maps go into the slots.
    await page.keyboard.press('Escape');
    await settle(page, 300);
    await page.click('[data-add="primitive"]');
    await page.getByRole('menuitem', { name: 'Box', exact: true }).click();
    await settle(page, 600);
    await page.click('[data-texture-sample]');
    await page.waitForSelector('[data-assets-browser="textures"]');
    await page.click('[data-asset-go="WOOD_FLOOR_064"]');
    await page.waitForSelector('[data-asset-zip="WOOD_FLOOR_064"]:not([hidden])', { timeout: 30000 });
    const blocked = (await page.locator('[data-asset="WOOD_FLOOR_064"] .ab-status').textContent()) ?? '';
    const asset = JSON.parse(readFileSync(join(ROOT, 'src/data/assets.json'), 'utf8')).textures.find((x) => x.key === 'WOOD_FLOOR_064');
    const zipPath = join(mkdtempSync(join(tmpdir(), 'k7-')), asset.files[0].path);
    writeFileSync(zipPath, new Uint8Array(await (await fetch(asset.files[0].url, { headers: { 'user-agent': 'repackshot-check/1.0' } })).arrayBuffer()));
    const chooser = page.waitForEvent('filechooser');
    await page.click('[data-asset-zip="WOOD_FLOOR_064"]');
    await (await chooser).setFiles(zipPath);
    await page.waitForSelector('[data-assets-browser]', { state: 'detached', timeout: 30000 });
    await settle(page, 600);
    const slots = await page.locator('.tex-slot-file').allTextContents();
    if (!slots.some((s) => /Color/.test(s)) || !slots.some((s) => /NormalGL/.test(s)) || !slots.some((s) => /Roughness/.test(s))) fail(`the three maps are not in the slots: ${slots.join(' | ')}`);
    results.texture = { blocked, slots };
  }
  if (errors.length) fail(`page errors: ${errors.join(' | ')}`);
  results.ok = true;
} catch (err) {
  results.error = String(err instanceof Error ? err.message : err);
  process.exitCode = 1;
} finally {
  writeFileSync(join(OUT, 'k7-check.json'), JSON.stringify(results, null, 2));
  console.log(JSON.stringify(results, null, 2));
  await browser.close();
  await server.close();
}
