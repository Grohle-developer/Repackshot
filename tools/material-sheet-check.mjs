#!/usr/bin/env node
// Browser check of phase Y9 (material sheet), end to end in the built app with the real engine
// (npm run engine:build && npm run build first):
//
//   REPACKSHOT_CHROMIUM="C:/Program Files/Google/Chrome/Application/chrome.exe" node tools/material-sheet-check.mjs [--shot docs/ui/material-sheet-result.png] [--shape SPHERE|BALL_BASE|ROUNDED_CUBE]
//
// It serves dist/ itself, opens the example, makes a material sheet of the project's materials (Fast, 3 columns, PNG) and
// then the PDF, and checks: the PNG's size against the layout maths (the margin, ball and gap, and the size the dialog
// announced), that every ball is not blank and no two are alike, that there is text under every ball, that the PNG is in the
// project's results box, that the PDF has its header, a cross-reference table whose offsets point at the objects, the
// image (a JPEG) and the names as text, and that the page raised no error. Exit code 1 on any failure.
// Results: out/material-sheet-check.json; the PNG of the sheet: out/material-sheet.png (and --shot).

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
const shape = opt('shape', 'SPHERE');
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

const COLUMNS = 3;
const BALL = 128;
const GAP = 32;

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

  /** Opens the dialog, sets it up and makes the sheet; resolves with the file that came down and the count line. */
  async function makeSheet(output, adjust) {
    const before = downloads.length;
    await page.locator('.brand-btn').click();
    await page.getByText('Export', { exact: true }).first().click();
    await page.getByText('Material sheet…').first().click();
    await page.waitForSelector('[data-material-sheet]', { timeout: 10000 });
    const dlg = page.locator('[data-material-sheet]');
    await dlg.locator('select[aria-label="Shape"]').selectOption(shape);
    await dlg.locator('select[aria-label="Quality"]').selectOption('FAST');
    await dlg.locator('select[aria-label="File"]').selectOption(output);
    // Columns 4 -> 3 and the ball 256 -> 128: the number fields step with the arrow keys.
    // (The dialog remembers its last choices, so the second sheet starts from them.)
    if (adjust) {
      await dlg.locator('[aria-label="Columns"]').focus();
      for (let v = 4; v > COLUMNS; v--) await page.keyboard.press('ArrowDown');
      await dlg.locator('[aria-label="Ball size (px)"]').focus();
      for (let v = 256; v > BALL; v -= 16) await page.keyboard.press('ArrowDown');
    }
    await page.waitForTimeout(300);
    const count = await dlg.locator('[data-sheet-count]').textContent();
    await dlg.locator('[data-sheet-make]').click();
    const t0 = Date.now();
    while (downloads.length === before && Date.now() - t0 < 600000) {
      if ((await page.locator('[data-sheet-status]').count()) > 0 && Date.now() - t0 > 2000 && (await page.locator('[data-material-sheet]').count()) === 0) await page.waitForTimeout(300);
      await page.waitForTimeout(500);
    }
    return { file: downloads[before], count };
  }

  const png = await makeSheet('PNG', true);
  const m = /(\d+) balls, the sheet is ([\d,]+) × ([\d,]+) px/.exec(png.count ?? '');
  const balls = m ? Number(m[1]) : 0;
  const announced = m ? [Number(m[2].replace(/,/g, '')), Number(m[3].replace(/,/g, ''))] : [0, 0];
  check('count', balls >= 2, { count: png.count });
  check('png file', !!png.file && png.file.name.endsWith('.png'), { name: png.file?.name, bytes: png.file?.bytes.length });
  if (!png.file) throw new Error('no PNG came down');
  writeFileSync(join(ROOT, 'out', 'material-sheet.png'), png.file.bytes);
  if (shot) writeFileSync(resolve(ROOT, shot), png.file.bytes);

  // The size against the layout maths: a margin (the gap, or an eighth of the ball when that is more) round a grid.
  const dv = new DataView(png.file.bytes.buffer, png.file.bytes.byteOffset);
  const W = dv.getUint32(16);
  const H = dv.getUint32(20);
  const margin = Math.max(GAP, Math.round(BALL / 8));
  const cols = Math.min(COLUMNS, balls);
  const rows = Math.ceil(balls / cols);
  const wantW = 2 * margin + cols * BALL + (cols - 1) * GAP;
  check('png size', W === wantW && W === announced[0] && H === announced[1], { W, H, wantW, announced, rows });

  // Pixels: each ball's middle is not the background and no two are alike; text sits under every ball.
  const analysis = await page.evaluate(
    async ({ b64, cols, rows, balls, ball, gap, margin }) => {
      const bin = atob(b64);
      const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
      const bmp = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
      const c = document.createElement('canvas');
      c.width = bmp.width;
      c.height = bmp.height;
      const g = c.getContext('2d');
      g.drawImage(bmp, 0, 0);
      const px = (x, y, w, h) => g.getImageData(x, y, w, h).data;
      const bg = [...px(2, 2, 1, 1)].slice(0, 3);
      const diff = (d, i) => Math.abs(d[i] - bg[0]) + Math.abs(d[i + 1] - bg[1]) + Math.abs(d[i + 2] - bg[2]);
      // Text rows: from the height, the cell is ball + the lines under it.
      const cellH = (bmp.height - 2 * margin - (rows - 1) * gap) / rows;
      const tiles = [];
      for (let i = 0; i < balls; i++) {
        const x = margin + (i % cols) * (ball + gap);
        const y = margin + Math.floor(i / cols) * (cellH + gap);
        const q = ball / 4;
        const mid = px(x + q, y + q, ball / 2, ball / 2);
        let off = 0;
        let sig = [0, 0, 0];
        for (let k = 0; k < mid.length; k += 4) {
          if (diff(mid, k) > 24) off++;
          sig[0] += mid[k];
          sig[1] += mid[k + 1];
          sig[2] += mid[k + 2];
        }
        const n = mid.length / 4;
        // Centre of mass of what differs from the background in the ball's cell, relative to the cell's centre.
        const cell = px(x, y, ball, ball);
        let sx = 0;
        let sy = 0;
        let cnt = 0;
        for (let k = 0; k < cell.length; k += 4) {
          if (diff(cell, k) > 24) {
            sx += (k / 4) % ball;
            sy += Math.floor(k / 4 / ball);
            cnt++;
          }
        }
        const text = px(x, y + ball, ball, Math.max(1, Math.round(cellH - ball)));
        let ink = 0;
        for (let k = 0; k < text.length; k += 4) if (diff(text, k) > 150) ink++;
        tiles.push({ share: off / n, sig: sig.map((v) => Math.round(v / n)), cx: cnt ? Math.round(sx / cnt) : -1, cy: cnt ? Math.round(sy / cnt) : -1, ink });
      }
      return { bg, tiles, cellH };
    },
    { b64: png.file.bytes.toString('base64'), cols, rows, balls, ball: BALL, gap: GAP, margin },
  );
  const filled = analysis.tiles.map((t) => t.share > 0.3);
  check('balls not blank', filled.every(Boolean), { shares: analysis.tiles.map((t) => +t.share.toFixed(2)), bg: analysis.bg });
  const sigs = analysis.tiles.map((t) => t.sig.join(','));
  check('balls differ', new Set(sigs).size === sigs.length, { sigs });
  check('balls centred', analysis.tiles.every((t) => Math.abs(t.cx - BALL / 2) < BALL * 0.12 && Math.abs(t.cy - BALL / 2) < BALL * 0.12), { centres: analysis.tiles.map((t) => [t.cx, t.cy]) });
  check('labels', analysis.tiles.every((t) => t.ink > 20), { ink: analysis.tiles.map((t) => t.ink) });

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
  check('results', inBox > 0 && names.some((n) => n.endsWith('material-sheet.png')), { names });

  // The PDF.
  const pdf = await makeSheet('PDF', false);
  check('pdf file', !!pdf.file && pdf.file.name.endsWith('.pdf'), { name: pdf.file?.name, bytes: pdf.file?.bytes.length });
  if (pdf.file) {
    const text = pdf.file.bytes.toString('latin1');
    writeFileSync(join(ROOT, 'out', 'material-sheet.pdf'), pdf.file.bytes);
    const start = Number(/startxref\n(\d+)\n%%EOF\n$/.exec(text)?.[1] ?? -1);
    const lines = start >= 0 ? text.slice(start).split('\n') : [];
    let offsetsOk = lines[0] === 'xref' && lines[1] === '0 8';
    for (let n = 1; n <= 7 && offsetsOk; n++) {
      const at = Number(lines[2 + n]?.slice(0, 10));
      offsetsOk = text.slice(at, at + `${n} 0 obj`.length) === `${n} 0 obj`;
    }
    const img = text.indexOf('/Filter /DCTDecode');
    const dataAt = text.indexOf('stream\n', img) + 7;
    const jpegOk = pdf.file.bytes[dataAt] === 0xff && pdf.file.bytes[dataAt + 1] === 0xd8;
    const shown = [...text.slice(text.indexOf('BT 3 Tr')).matchAll(/\(([^)]*)\) Tj/g)].map((x) => x[1]);
    check('pdf', text.startsWith('%PDF-1.4') && offsetsOk && img > 0 && jpegOk && /\/Width (\d+) \/Height (\d+)/.test(text) && shown.length >= balls, { header: text.slice(0, 8), offsetsOk, jpegOk, names: shown.slice(0, 8) });
    const wh = /\/MediaBox \[0 0 ([\d.]+) ([\d.]+)\]/.exec(text);
    check('pdf page', wh && Math.abs(Number(wh[1]) - W * 0.75) < 0.01 && Math.abs(Number(wh[2]) - H * 0.75) < 0.01, { box: wh?.slice(1) });
  }
  check('errors', errors.length === 0, { errors });
  writeFileSync(join(ROOT, 'out', 'material-sheet-check.json'), JSON.stringify(results, null, 2));
} catch (err) {
  check('run', false, { error: String(err) });
} finally {
  await browser.close();
  server.close();
}
process.exit(failed > 0 ? 1 : 0);
