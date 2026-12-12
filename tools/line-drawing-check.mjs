#!/usr/bin/env node
// Browser check of phase Y6 (line drawing), end to end in the built app (npm run build first):
//
//   REPACKSHOT_CHROMIUM="C:/Program Files/Google/Chrome/Application/chrome.exe" node tools/line-drawing-check.mjs [--shot docs/ui/line-drawing.png]
//
// It serves dist/ itself, opens the example in the render window's Line drawing mode, clicks Make line drawing and
// checks that a PNG and an SVG came down through the download path, that the PNG is the render size, that the SVG
// parses with its groups, and that the PNG is in the project's results box.
// Exit code 1 on any failure. Screenshot (--shot): the window with the preview. Results: out/line-drawing-check.json.

import { createServer } from 'node:http';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DIST = join(ROOT, 'dist');
const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const shot = opt('shot', null);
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

const results = {};
let failed = 0;
const check = (name, ok, data = {}) => {
  results[name] = { ok: !!ok, ...data };
  if (!ok) failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name} ${JSON.stringify(data)}`);
};

const browser = await chromium.launch({ executablePath: process.env.REPACKSHOT_CHROMIUM, args: ['--no-sandbox', '--use-gl=swiftshader', '--enable-unsafe-swiftshader'] });
try {
  const context = await browser.newContext({ viewport: { width: 1400, height: 1000 }, acceptDownloads: true });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  const downloads = [];
  page.on('download', async (d) => downloads.push({ name: d.suggestedFilename(), bytes: readFileSync(await d.path()) }));

  await page.goto(`${URL_}/?example=1&theme=light&mode=fast&lang=en&render=lines`);
  await page.waitForSelector('[data-lines-section]', { timeout: 90000 });
  await page.waitForTimeout(1500);
  if (shot) await page.locator('.rw').screenshot({ path: resolve(ROOT, shot) });
  const label = await page.locator('.rw-foot .btn-primary').textContent();
  check('window', /line drawing/i.test(label ?? ''), { label });

  await page.locator('.rw-foot .btn-primary').click();
  const t0 = Date.now();
  while (downloads.length < 2 && Date.now() - t0 < 60000) await page.waitForTimeout(200);
  const png = downloads.find((d) => d.name.endsWith('.png'));
  const svg = downloads.find((d) => d.name.endsWith('.svg'));
  check('downloads', !!png && !!svg && downloads.length === 2, { names: downloads.map((d) => [d.name, d.bytes.length]) });

  if (png) {
    const dv = new DataView(png.bytes.buffer, png.bytes.byteOffset);
    const sig = png.bytes[1] === 0x50 && png.bytes[2] === 0x4e && png.bytes[3] === 0x47;
    const w = dv.getUint32(16);
    const h = dv.getUint32(20);
    check('png', sig && w === 1920 && h === 1080, { w, h });
    writeFileSync(join(ROOT, 'out', 'line-drawing.png'), png.bytes);
  }
  if (svg) {
    const text = svg.bytes.toString('utf8');
    writeFileSync(join(ROOT, 'out', 'line-drawing.svg'), text);
    const doc = await page.evaluate((x) => {
      const d = new DOMParser().parseFromString(x, 'image/svg+xml');
      if (d.querySelector('parsererror')) return { error: d.querySelector('parsererror').textContent.slice(0, 200) };
      const root = d.documentElement;
      const groups = [...root.querySelectorAll('g')].map((g) => ({ id: g.id, paths: g.querySelectorAll('path').length, d: (g.querySelector('path')?.getAttribute('d') ?? '').length }));
      return { root: root.tagName, viewBox: root.getAttribute('viewBox'), groups };
    }, text);
    const ids = (doc.groups ?? []).map((g) => g.id);
    check('svg', !doc.error && doc.root === 'svg' && doc.viewBox === '0 0 1920 1080' && ['hidden', 'visible', 'silhouette'].every((id) => ids.includes(id)) && doc.groups.every((g) => g.paths >= 1 && g.d > 10), doc);
  } else check('svg', false, { reason: 'no svg' });

  // The PNG is in the results box (the project's results list).
  let inBox = await page.locator('[data-result]').count();
  if (inBox === 0) {
    for (const name of ['Animation', 'Video']) {
      const b = page.locator('button', { hasText: new RegExp(`^${name}$`) }).first();
      if (await b.count()) await b.click().catch(() => {});
      await page.waitForTimeout(500);
      inBox = await page.locator('[data-result]').count();
      if (inBox > 0) break;
    }
  }
  const names = await page.locator('[data-result] .results-name').allTextContents();
  check('results', inBox > 0 && png && names.includes(png.name), { names, png: png?.name });
  check('errors', errors.length === 0, { errors });
  writeFileSync(join(ROOT, 'out', 'line-drawing-check.json'), JSON.stringify(results, null, 2));
} finally {
  await browser.close();
  server.close();
}
process.exit(failed > 0 ? 1 : 0);
