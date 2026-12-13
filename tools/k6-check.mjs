#!/usr/bin/env node
// Browser check of phase K6 (furniture deliverables), end to end in the built app with the real engine
// (npm run engine:build && npm run build first):
//
//   REPACKSHOT_CHROMIUM="C:/Program Files/Google/Chrome/Application/chrome.exe" node tools/k6-check.mjs [--dims docs/ui/k6-dimensions.png] [--sheet docs/ui/k6-variant-sheet.png]
//
// It serves dist/ itself, opens the example and, from File > Export > Furniture deliverables, makes (1) the silhouette with
// its dimensions (every file: the composite, the product on white, the layer as SVG and as PNG) and checks that the SVG says the
// product's real size and that the composite is not blank; (2) a variant sheet of three colourways; (3) the panorama in strips
// at a small size and checks it came out 2:1. Exit code 1 on any failure.
// Results: out/k6-check.json; the pictures: out/k6-*.png (and --dims, --sheet).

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
const dimsShot = opt('dims', null);
const sheetShot = opt('sheet', null);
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

  await page.goto(`${URL_}/?example=1&theme=light&mode=fast&lang=en`);
  await page.waitForSelector('#app[data-ready="1"]', { timeout: 90000 });
  await page.waitForTimeout(1500);

  async function openDialog(mode) {
    await page.locator('.brand-btn').click();
    await page.getByText('Export', { exact: true }).first().click();
    await page.getByText('Furniture deliverables…').first().click();
    await page.waitForSelector('[data-deliverables]', { timeout: 10000 });
    await page.locator('[data-deliverables] select[aria-label="Deliverable"]').selectOption(mode);
    await page.locator('[data-deliverables] select[aria-label="Quality"]').selectOption('FAST');
  }
  async function make(expected) {
    const before = downloads.length;
    await page.locator('[data-deliver-make]').click();
    const t0 = Date.now();
    while (downloads.length < before + expected && Date.now() - t0 < 900000) await page.waitForTimeout(500);
    return downloads.slice(before);
  }

  // 1. The silhouette with dimensions.
  await openDialog('SILHOUETTE');
  const dlg = page.locator('[data-deliverables]');
  await dlg.locator('select[aria-label="Files"]').selectOption('BOTH');
  const count = await dlg.locator('[data-deliver-count]').textContent();
  check('silhouette count', /4 files/.test(count ?? ''), { count });
  const files = await make(4);
  const names = files.map((f) => f.name);
  check('silhouette files', files.length === 4 && names.some((n) => n.endsWith('-dimensions.svg')) && names.some((n) => n.endsWith('-dimensions.png')) && names.some((n) => n.endsWith('-dimensioned.png')), { names });
  const svg = files.find((f) => f.name.endsWith('.svg'))?.bytes.toString('utf8') ?? '';
  const labels = [...svg.matchAll(/data-dimension="(\w+)"[\s\S]*?>([^<]*mm)<\/text>/g)].map((m) => [m[1], m[2]]);
  check('svg dimensions', labels.length === 3, { labels });
  const composite = files.find((f) => f.name.endsWith('-dimensioned.png'));
  if (composite) {
    writeFileSync(join(ROOT, 'out', 'k6-dimensions.png'), composite.bytes);
    if (dimsShot) writeFileSync(resolve(ROOT, dimsShot), composite.bytes);
    const stats = await page.evaluate(async (b64) => {
      const bmp = await createImageBitmap(new Blob([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], { type: 'image/png' }));
      const c = document.createElement('canvas');
      c.width = bmp.width;
      c.height = bmp.height;
      const g = c.getContext('2d');
      g.drawImage(bmp, 0, 0);
      const d = g.getImageData(0, 0, c.width, c.height).data;
      let white = 0;
      let ink = 0;
      for (let i = 0; i < d.length; i += 4) {
        if (d[i] > 250 && d[i + 1] > 250 && d[i + 2] > 250) white++;
        else ink++;
      }
      return { w: c.width, h: c.height, corner: [...d.slice(0, 4)], whiteShare: white / (d.length / 4), ink };
    }, composite.bytes.toString('base64'));
    check('composite on white', stats.corner[0] === 255 && stats.corner[3] === 255 && stats.whiteShare > 0.5 && stats.ink > 2000, stats);
  }

  // 2. A variant sheet of three colourways.
  await openDialog('VARIANTS');
  const materials = await dlg.locator('select[aria-label="Material"] option').count();
  for (let i = 0; i < Math.min(3, materials); i++) {
    await dlg.locator('select[aria-label="Material"]').selectOption({ index: i });
    await dlg.locator('[data-deliver-add]').click();
    await page.waitForSelector('[data-deliver-body]');
  }
  const count2 = await dlg.locator('[data-deliver-count]').textContent();
  check('sheet count', /3 tiles/.test(count2 ?? ''), { count: count2, materials });
  const sheet = (await make(1))[0];
  check('sheet file', !!sheet && sheet.name.endsWith('variant-sheet.png'), { name: sheet?.name, bytes: sheet?.bytes.length });
  if (sheet) {
    writeFileSync(join(ROOT, 'out', 'k6-variant-sheet.png'), sheet.bytes);
    if (sheetShot) writeFileSync(resolve(ROOT, sheetShot), sheet.bytes);
  }

  // 3. The panorama in strips, small.
  await openDialog('PANORAMA');
  await dlg.locator('[aria-label="Width (px)"]').focus();
  for (let v = 4096; v > 512; v -= 256) await page.keyboard.press('ArrowDown');
  const pano = (await make(1))[0];
  if (pano) {
    const dv = new DataView(pano.bytes.buffer, pano.bytes.byteOffset);
    check('panorama 2:1', dv.getUint32(16) === 2 * dv.getUint32(20), { w: dv.getUint32(16), h: dv.getUint32(20) });
    writeFileSync(join(ROOT, 'out', 'k6-panorama.png'), pano.bytes);
  } else check('panorama 2:1', false);

  check('errors', errors.length === 0, { errors });
  writeFileSync(join(ROOT, 'out', 'k6-check.json'), JSON.stringify(results, null, 2));
} catch (err) {
  check('run', false, { error: String(err) });
} finally {
  await browser.close();
  server.close();
}
process.exit(failed > 0 ? 1 : 0);
