#!/usr/bin/env node
// Browser check of phase C3 in the built app (Render window ▸ Colour space): the files of a real render, read by the
// browser's own colour management (not by our parser).
//
//   npm run build && npx vite preview --port 4404 --strictPort
//   REPACKSHOT_CHROMIUM=… node tools/colour-check.mjs --url http://localhost:4404 [--shots docs/ui]
//
//   offered   the row lists what the format carries: PNG 8, JPEG, EXR and TIFF 32 three spaces; PNG and TIFF 16 also Linear;
//             RAW (DNG) only sRGB, disabled, saying why; a video only sRGB; in Spanish too.
//   srgb      the sRGB PNG: its raw numbers and what the browser shows of it are the same, to the byte.
//   png       Display P3 and Adobe RGB (1998) compatible, 8 and 16 bits, and Linear: the raw numbers differ from the sRGB
//             ones; the browser, which reads the profile, shows the sRGB picture: two levels away at most (both are rounded
//             to 8 bits). Of a 16-bit file it keeps 8 bits before it converts, so up to eight levels in the darks of Linear; tools/colour-wic.ps1 reads those with their 16 bits.
//   jpeg      the same with JPEG, within its own loss.
//   viewer    the results viewer shows the sRGB picture of a Display P3 render, to the byte.
//   ai        the synthetic AI step on a Display P3 job writes a Display P3 file, which shows as its sRGB one does.
//   errors    the page raised none.
//
// The files stay in out/colour/ for other readers: tools/colour-check.py (Pillow and LittleCMS) and, on Windows,
// tools/colour-wic.ps1 (the system's own decoders and colour management, 16 bits and floats).
// Screenshot (English): render-colour-space.png. Results: out/colour-check.json.

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const URL_ = opt('url', 'http://localhost:4404');
const SHOTS = resolve(ROOT, opt('shots', 'out'));
const FILES = join(ROOT, 'out', 'colour');
mkdirSync(SHOTS, { recursive: true });
mkdirSync(FILES, { recursive: true });
if (!process.env.REPACKSHOT_CHROMIUM) throw new Error('set REPACKSHOT_CHROMIUM to a Chromium');

const results = {};
let failed = 0;
const check = (name, ok, data) => {
  results[name] = { ok: Boolean(ok), ...data };
  if (!ok) failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name} ${JSON.stringify(data)}`);
};

async function open(browser, query) {
  const page = await (await browser.newContext({ viewport: { width: 1600, height: 1000 }, acceptDownloads: true })).newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && !m.text().startsWith('Failed to load resource') && errors.push(m.text()));
  // A gel setup over the example bottle: strong colours, which is where a space shows.
  await page.goto(`${URL_}/?example=1&setup=NEON_NOIR&theme=dark&mode=fast&${query}`);
  await page.waitForSelector('#app[data-ready="1"]', { timeout: 90000 });
  await page.waitForFunction(() => !document.querySelectorAll('.hdr .seg button')[1]?.disabled, null, { timeout: 60000 });
  return { page, errors };
}

const row = '.rw select[data-colour-space]';
const seg = (page, text) => page.locator('.rw .seg button:visible', { hasText: text });
async function openWindow(page) {
  await page.keyboard.press('Control+Enter');
  await page.waitForSelector('.rw');
}
async function setNumber(page, selector, value) {
  const el = page.locator(selector).first();
  await el.dblclick();
  const input = el.locator('input');
  await input.fill(String(value));
  await input.press('Enter');
}

/** Renders with the window in this format and space; returns the file (kept in out/colour/ as `name`). `count`: downloads. */
async function render(page, name, { format, bits, space }, count = 1) {
  await openWindow(page);
  await seg(page, format).first().click();
  if (bits) await seg(page, bits).click();
  if (space) await page.locator(row).selectOption(space);
  const files = [];
  const all = new Promise((done, bad) => {
    const timer = setTimeout(() => bad(new Error(`${name}: ${files.length} of ${count} files`)), 240000);
    const take = (d) => {
      files.push(d);
      if (files.length === count) {
        clearTimeout(timer);
        page.off('download', take);
        done();
      }
    };
    page.on('download', take);
  });
  await page.locator('.rw-foot .btn-primary').click();
  await all;
  await page.waitForSelector('.rv[data-ready="1"]', { timeout: 60000 });
  const viewer = await page.evaluate(() => {
    const c = document.querySelector('.rv .split-img');
    return c ? Array.from(c.getContext('2d').getImageData(0, 0, c.width, c.height).data) : null;
  });
  await page.keyboard.press('Escape');
  const bytes = [];
  for (const [i, d] of files.entries()) {
    const b = readFileSync(await d.path());
    bytes.push(b);
    const ext = d.suggestedFilename().split('.').pop();
    writeFileSync(join(FILES, `${name}${i > 0 ? '-ai' : ''}.${ext}`), b);
  }
  return { bytes, viewer, names: files.map((d) => d.suggestedFilename()) };
}

/** A picture as the browser shows it in sRGB (its profile read), and as its raw numbers (its profile ignored). */
const decode = (page, bytes, type) =>
  page.evaluate(
    async ({ data, type }) => {
      const blob = new Blob([Uint8Array.from(atob(data), (c) => c.charCodeAt(0))], { type });
      const read = async (options) => {
        const bitmap = await createImageBitmap(blob, options);
        const c = document.createElement('canvas');
        c.width = bitmap.width;
        c.height = bitmap.height;
        const g = c.getContext('2d', { colorSpace: 'srgb' });
        g.drawImage(bitmap, 0, 0);
        return Array.from(g.getImageData(0, 0, c.width, c.height).data);
      };
      return { shown: await read({}), raw: await read({ colorSpaceConversion: 'none', premultiplyAlpha: 'none' }) };
    },
    { data: bytes.toString('base64'), type },
  );

function difference(a, b) {
  let max = 0;
  let sum = 0;
  let over = 0;
  for (let i = 0; i < a.length; i++) {
    const d = Math.abs(a[i] - b[i]);
    max = Math.max(max, d);
    sum += d;
    if (d > 1) over++;
  }
  return { max, mean: Number((sum / a.length).toFixed(4)), over1: over };
}

const browser = await chromium.launch({ executablePath: process.env.REPACKSHOT_CHROMIUM, headless: true, args: ['--use-gl=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--force-color-profile=srgb'] });
try {
  const { page, errors } = await open(browser, 'lang=en');
  await page.locator('canvas[aria-label="viewport"]').focus();
  await openWindow(page);
  await page.locator('.rw-name').fill('colour_{n}');
  await page.locator('.rw-name').press('Enter');
  await setNumber(page, '.rw [data-section="rw.size"] .num[aria-label="Width"]', 240);
  await setNumber(page, '.rw .num[aria-label="Samples"]', 16);

  // offered
  const options = async () => ({ list: await page.locator(`${row} option`).allTextContents(), value: await page.locator(row).inputValue(), disabled: await page.locator(row).isDisabled(), note: await page.locator('.rw [data-space-note]').textContent() });
  const seen = {};
  seen.png8 = await options();
  await seg(page, '16-bit').click();
  await page.locator(row).selectOption('LINEAR');
  seen.png16 = await options();
  await seg(page, '8-bit').click();
  seen.back = await options();
  await seg(page, 'JPEG').first().click();
  seen.jpeg = await options();
  await seg(page, 'EXR').first().click();
  seen.exr = await options();
  await seg(page, 'TIFF').first().click();
  await seg(page, '32-bit float').click();
  seen.tiff32 = await options();
  await seg(page, 'RAW (DNG)').click();
  seen.dng = await options();
  await seg(page, 'Animation').first().click();
  const video = seg(page, 'Video');
  if (await video.count()) await video.first().click();
  seen.video = await options();
  await seg(page, 'Image').first().click();
  await seg(page, 'TIFF').first().click();
  await seg(page, '16-bit').click();
  await page.locator(row).selectOption('ADOBE_RGB');
  seen.adobe = await options();
  const summary = await page.locator('.rw-summary').textContent();
  await page.locator(row).scrollIntoViewIfNeeded();
  await page.mouse.move(10, 990);
  await page.waitForTimeout(400);
  await page.screenshot({ path: join(SHOTS, 'render-colour-space.png') });
  await page.locator(row).selectOption('SRGB');
  await page.keyboard.press('Escape');
  const wide = ['sRGB', 'Display P3', 'Adobe RGB (1998) compatible'];
  const is = (o, list) => o.list.join('|') === list.join('|');
  check(
    'offered',
    is(seen.png8, wide) &&
      is(seen.png16, [...wide, 'Linear sRGB']) &&
      seen.png16.value === 'LINEAR' &&
      seen.back.value === 'SRGB' &&
      is(seen.jpeg, wide) &&
      is(seen.exr, wide) &&
      seen.exr.note.includes('nothing clipped') &&
      is(seen.tiff32, wide) &&
      is(seen.dng, ['sRGB']) &&
      seen.dng.disabled &&
      seen.dng.note.includes('colour matrix') &&
      is(seen.video, ['sRGB']) &&
      seen.video.disabled &&
      seen.adobe.note.includes('no colour outside sRGB') &&
      summary.includes('TIFF 16-bit · Adobe RGB (1998) compatible'),
    { summary, options: Object.fromEntries(Object.entries(seen).map(([k, o]) => [k, `${o.value} of ${o.list.length}${o.disabled ? ', disabled' : ''}`])) },
  );

  // srgb
  const srgb = await render(page, 'png8-SRGB', { format: 'PNG', bits: '8-bit', space: 'SRGB' });
  const ref = await decode(page, srgb.bytes[0], 'image/png');
  const own = difference(ref.shown, ref.raw);
  let chroma = 0;
  for (let i = 0; i < ref.raw.length; i += 4) chroma = Math.max(chroma, Math.max(ref.raw[i], ref.raw[i + 1], ref.raw[i + 2]) - Math.min(ref.raw[i], ref.raw[i + 1], ref.raw[i + 2]));
  check('srgb', own.max === 0 && srgb.viewer && difference(srgb.viewer, ref.raw).max === 0 && chroma > 60, { shownVersusRaw: own, strongestChroma: chroma, bytes: srgb.bytes[0].length });

  // png, and the viewer
  // A 16-bit PNG goes through the browser's own 16 to 8 bits: the sRGB one says how far that alone is.
  const sixteen = await decode(page, (await render(page, 'png16-SRGB', { format: 'PNG', bits: '16-bit', space: 'SRGB' })).bytes[0], 'image/png');
  check('png_16-bit_SRGB', difference(sixteen.shown, ref.raw).max <= 2, { shownVersusSrgb8: difference(sixteen.shown, ref.raw) });
  for (const [bits, spaces] of [['8-bit', ['DISPLAY_P3', 'ADOBE_RGB']], ['16-bit', ['DISPLAY_P3', 'ADOBE_RGB', 'LINEAR']]])
    for (const space of spaces) {
      const out = await render(page, `png${parseInt(bits, 10)}-${space}`, { format: 'PNG', bits, space });
      const d = await decode(page, out.bytes[0], 'image/png');
      const shown = difference(d.shown, ref.raw);
      const raw = difference(d.raw, ref.raw);
      check(`png_${bits}_${space}`, shown.max <= (space === 'LINEAR' ? 8 : 2) && shown.mean < 1 && raw.max > 8, { shownVersusSrgb: shown, rawVersusSrgb: raw });
      if (bits === '8-bit' && space === 'DISPLAY_P3') check('viewer', out.viewer && difference(out.viewer, ref.raw).max === 0, { viewerVersusSrgb: out.viewer && difference(out.viewer, ref.raw) });
    }

  // jpeg
  const jpeg = await decode(page, (await render(page, 'jpeg-SRGB', { format: 'JPEG', space: 'SRGB' })).bytes[0], 'image/jpeg');
  for (const space of ['DISPLAY_P3', 'ADOBE_RGB']) {
    const d = await decode(page, (await render(page, `jpeg-${space}`, { format: 'JPEG', space })).bytes[0], 'image/jpeg');
    const shown = difference(d.shown, jpeg.shown);
    const raw = difference(d.raw, jpeg.raw);
    check(`jpeg_${space}`, shown.mean < 1 && raw.mean > shown.mean && raw.max > shown.max + 5, { shownVersusSrgb: shown, rawVersusSrgb: raw });
  }

  // The formats a browser does not open, for tools/colour-check.py.
  for (const space of ['SRGB', 'DISPLAY_P3', 'ADOBE_RGB']) {
    await render(page, `tiff8-${space}`, { format: 'TIFF', bits: '8-bit', space });
    await render(page, `tiff32-${space}`, { format: 'TIFF', bits: '32-bit float', space });
    await render(page, `exr-${space}`, { format: 'EXR', space });
  }
  for (const space of ['SRGB', 'DISPLAY_P3', 'ADOBE_RGB', 'LINEAR']) await render(page, `tiff16-${space}`, { format: 'TIFF', bits: '16-bit', space });
  check('errors', errors.length === 0, { errors });

  // ai
  const ai = await open(browser, 'lang=en&ai=synthetic');
  await ai.page.locator('canvas[aria-label="viewport"]').focus();
  await openWindow(ai.page);
  await setNumber(ai.page, '.rw [data-section="rw.size"] .num[aria-label="Width"]', 240);
  await setNumber(ai.page, '.rw .num[aria-label="Samples"]', 16);
  const section = '.rw [data-section="rw.ai"]';
  if ((await ai.page.locator(`${section}[data-collapsed]`).count()) > 0) await ai.page.locator(`${section} .section-head`).click();
  await ai.page.locator('.rw [data-ai-switch]').click();
  await ai.page.keyboard.press('Escape');
  const aiSrgb = await render(ai.page, 'ai-SRGB', { format: 'PNG', bits: '8-bit', space: 'SRGB' }, 2);
  const aiP3 = await render(ai.page, 'ai-DISPLAY_P3', { format: 'PNG', bits: '8-bit', space: 'DISPLAY_P3' }, 2);
  const a = await decode(ai.page, aiSrgb.bytes[1], 'image/png');
  const b = await decode(ai.page, aiP3.bytes[1], 'image/png');
  const shown = difference(b.shown, a.raw);
  const raw = difference(b.raw, a.raw);
  check('ai', aiP3.names[1].includes('_AI') && shown.max <= 1 && raw.max > 8 && ai.errors.length === 0, { files: aiP3.names, shownVersusSrgb: shown, rawVersusSrgb: raw, errors: ai.errors });

  // es
  const es = await open(browser, 'lang=es');
  await es.page.locator('canvas').first().focus();
  await openWindow(es.page);
  const list = await es.page.locator(`${row} option`).allTextContents();
  check('es', list.join('|') === 'sRGB|Display P3|Compatible con Adobe RGB (1998)' && (await es.page.locator(row).getAttribute('aria-label')) === 'Espacio de color' && es.errors.length === 0, { list, errors: es.errors });
} finally {
  await browser.close();
  writeFileSync(join(ROOT, 'out', 'colour-check.json'), JSON.stringify(results, null, 2));
}
if (failed > 0) {
  console.error(`${failed} check(s) failed`);
  process.exit(1);
}
