#!/usr/bin/env node
// Browser check of the shadow and reflection passes (phase K8) in the built app:
//
//   npm run engine:build && npm run build && npx vite preview --port 4403 --strictPort
//   node tools/shadow-reflection-check.mjs [--url http://localhost:4403] [--shots docs/ui]
//
//   window      the render window offers them after the other passes, and names their files;
//   files       a transparent EXR render with alpha, shadow and reflection beside it: the cut-out over the shadow layer is
//               the image's own alpha at every pixel (a + (1 - a) s), and the reflection is never more than the image and
//               is there;
//   png         the same in PNG: the shadow is black with its opacity in the alpha, the reflection is RGB.
//   noise       with Finish by Noise (blocks of their own samples) the same two hold.
//
// Screenshots (docs/ui): shadow-reflection-window.png, shadow-reflection-layers.png (the render, its cut-out, the shadow
// and the reflection, and the three put back over a blue page). Results: out/shadow-reflection-check.json.

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inflateSync } from 'node:zlib';
import { chromium } from 'playwright-core';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const URL_ = opt('url', 'http://localhost:4403');
const SHOTS = resolve(ROOT, opt('shots', 'out'));
mkdirSync(SHOTS, { recursive: true });
mkdirSync(join(ROOT, 'out'), { recursive: true });

const results = {};
let failed = 0;
const check = (name, ok, data) => {
  results[name] = { ok: Boolean(ok), ...data };
  if (!ok) failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name} ${JSON.stringify(data)}`);
};

/** A single-part scan-line OpenEXR of uncompressed 32-bit float channels: the planes by channel name. */
function readExr(buf) {
  let o = 8;
  const cstr = () => {
    const end = buf.indexOf(0, o);
    const s = buf.toString('latin1', o, end);
    o = end + 1;
    return s;
  };
  const attrs = {};
  for (;;) {
    const name = cstr();
    if (!name) break;
    cstr();
    const size = buf.readInt32LE(o);
    attrs[name] = buf.subarray(o + 4, o + 4 + size);
    o += 4 + size;
  }
  const names = [];
  for (let i = 0; attrs.channels[i] !== 0; ) {
    const end = attrs.channels.indexOf(0, i);
    names.push(attrs.channels.toString('latin1', i, end));
    i = end + 1 + 16;
  }
  const width = attrs.dataWindow.readInt32LE(8) + 1;
  const height = attrs.dataWindow.readInt32LE(12) + 1;
  const planes = Object.fromEntries(names.map((n) => [n, new Float32Array(width * height)]));
  for (let y = 0; y < height; y++) {
    let p = Number(buf.readBigUInt64LE(o + y * 8)) + 8;
    for (const n of names) for (let x = 0; x < width; x++, p += 4) planes[n][y * width + x] = buf.readFloatLE(p);
  }
  return { width, height, names, planes };
}

/** A 16-bit PNG with filter 0, as the passes are written: its colour type and words. */
function readPng16(buf) {
  const idat = [];
  let head = null;
  for (let o = 8; o < buf.length; ) {
    const len = buf.readUInt32BE(o);
    const type = buf.toString('latin1', o + 4, o + 8);
    if (type === 'IHDR') head = buf.subarray(o + 8, o + 8 + len);
    if (type === 'IDAT') idat.push(buf.subarray(o + 8, o + 8 + len));
    o += 12 + len;
  }
  const [width, height, depth, colour] = [head.readUInt32BE(0), head.readUInt32BE(4), head[8], head[9]];
  const channels = { 0: 1, 2: 3, 6: 4 }[colour];
  const raw = inflateSync(Buffer.concat(idat));
  const words = new Uint16Array(width * height * channels);
  const row = width * channels * 2;
  for (let y = 0; y < height; y++) for (let i = 0; i < width * channels; i++) words[y * width * channels + i] = raw.readUInt16BE(y * (row + 1) + 1 + i * 2);
  return { width, height, depth, colour, channels, words };
}

async function setNumber(page, selector, value) {
  const el = page.locator(selector).first();
  await el.dblclick();
  await el.locator('input').fill(String(value));
  await el.locator('input').press('Enter');
}
const seg = (page, text) => page.locator('.rw .seg button:visible', { hasText: text });

const browser = await chromium.launch({ executablePath: process.env.REPACKSHOT_CHROMIUM ?? '/opt/pw-browsers/chromium', headless: true, args: ['--no-sandbox', '--use-gl=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
try {
  const context = await browser.newContext({ viewport: { width: 1600, height: 1000 }, acceptDownloads: true });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && !m.text().startsWith('Failed to load resource') && errors.push(m.text()));
  const files = new Map();
  page.on('download', async (d) => files.set(d.suggestedFilename(), readFileSync(await d.path())));
  await page.goto(`${URL_}/?example=1&setup=REMBRANDT&theme=dark&lang=en&mode=fast`);
  await page.waitForSelector('#app[data-ready="1"]', { timeout: 90000 });
  await page.waitForFunction(() => !document.querySelectorAll('.hdr .seg button')[1]?.disabled, null, { timeout: 60000 });
  await page.locator('canvas[aria-label="viewport"]').focus();
  await page.keyboard.press('Control+Enter');
  await page.waitForSelector('.rw');

  const chips = await page.locator('.rw .chip[data-pass]').evaluateAll((els) => els.map((e) => e.dataset.pass));
  await page.locator('.rw-name').fill('{project}_{####}');
  await page.locator('.rw-name').press('Enter');
  await setNumber(page, '.rw [data-section="rw.size"] .num[aria-label="Width"]', 384);
  await setNumber(page, '.rw .num[aria-label="Samples"]', 32);
  await seg(page, /^EXR$/).first().click();
  const transparent = page.locator('.rw [role="switch"][aria-label="Transparent background"]:visible');
  if ((await transparent.getAttribute('aria-checked')) !== 'true') await transparent.click();
  for (const k of ['alpha', 'shadow', 'reflection']) await page.locator(`.rw .chip[data-pass="${k}"]`).click();
  // Without the denoiser: the passes are the image's own samples, so they are compared with those.
  const advanced = page.locator('.rw [data-section="rw.advanced"]');
  const off = advanced.locator('.seg[aria-label="Denoise"] button', { hasText: /^Off$/ });
  if (!(await off.isVisible())) await advanced.locator('button').first().click();
  await off.click();
  const note = await page.locator('.rw [data-passes-note]').innerText();
  check('window', chips.join() === 'alpha,depth,normal,partId,shadow,reflection' && note.includes('_shadow.exr') && note.includes('_reflection.exr'), { chips, note });
  await page.locator('.rw .chip[data-pass="shadow"]').scrollIntoViewIfNeeded();
  await page.screenshot({ path: join(SHOTS, 'shadow-reflection-window.png') });

  /** Renders and waits for the files whose names end as asked. */
  const render = async (ends) => {
    files.clear();
    if (!(await page.locator('.rw').count())) await page.keyboard.press('Control+Enter');
    await page.waitForSelector('.rw');
    await page.locator('.rw button', { hasText: /^Render/ }).last().click();
    const end = Date.now() + 240000;
    const find = (e) => [...files.entries()].find(([n]) => n.endsWith(e))?.[1];
    while (Date.now() < end && !ends.every(find)) await new Promise((r) => setTimeout(r, 200));
    if (!ends.every(find)) throw new Error(`files missing: got ${[...files.keys()].join(', ')}`);
    // The results viewer opens on it.
    await page.waitForTimeout(800);
    await page.keyboard.press('Escape');
    await page.waitForTimeout(300);
    return ends.map(find);
  };
  const image = () => [...files.entries()].find(([n]) => n.endsWith('.exr') && !/_(alpha|shadow|reflection)\.exr$/.test(n))[1];
  const compare = (name, shadowBuf, reflectionBuf, alphaBuf, tolerance) => {
    const img = readExr(image());
    const alpha = readExr(alphaBuf);
    const shadow = readExr(shadowBuf);
    const refl = readExr(reflectionBuf);
    const n = img.width * img.height;
    let worst = 0;
    let dark = 0;
    let lit = 0;
    let above = 0;
    for (let i = 0; i < n; i++) {
      const a = alpha.planes.A[i];
      const s = shadow.planes.A[i];
      worst = Math.max(worst, Math.abs(a + (1 - a) * s - img.planes.A[i]));
      if (s > 0.2 && a < 1) dark++;
      if (refl.planes.G[i] > 0.01) lit++;
      if (refl.planes.G[i] > img.planes.G[i] * (1 + 1e-4) + 1e-4) above++;
    }
    check(name, worst < tolerance && dark > 500 && lit > 500 && above === 0 && shadow.names.join() === 'A,B,G,R' && shadow.planes.R.every((v) => v === 0) && refl.names.join() === 'B,G,R', { width: img.width, height: img.height, worst, dark, lit, above });
    return { img, alpha, shadow, refl };
  };

  const [a, s, r] = await render(['_alpha.exr', '_shadow.exr', '_reflection.exr']);
  const planes = compare('files', s, r, a, 1e-4);

  // PNG passes.
  await page.keyboard.press('Control+Enter');
  await page.waitForSelector('.rw');
  await page.locator('.rw .seg button:visible', { hasText: /^PNG 16-bit$/ }).click();
  const [ps, pr] = await render(['_shadow.png', '_reflection.png']);
  const shadowPng = readPng16(ps);
  const reflPng = readPng16(pr);
  let match = 0;
  for (let i = 0; i < shadowPng.width * shadowPng.height; i++) match = Math.max(match, Math.abs(shadowPng.words[i * 4 + 3] / 65535 - planes.shadow.planes.A[i]), shadowPng.words[i * 4]);
  check('png', shadowPng.colour === 6 && shadowPng.depth === 16 && reflPng.colour === 2 && match < 1e-4 && reflPng.words.some((w) => w > 20000), { shadowColour: shadowPng.colour, reflectionColour: reflPng.colour, match });

  // Finish by Noise: the alpha pass has the first round's samples only (as before), so the shadow is compared where it is
  // whole: off the objects the image's alpha is the shadow.
  await page.keyboard.press('Control+Enter');
  await page.waitForSelector('.rw');
  await page.locator('.rw .seg button:visible', { hasText: /^EXR 32-bit float$/ }).click();
  await seg(page, /^Noise$/).first().click();
  const [na, ns, nr] = await render(['_alpha.exr', '_shadow.exr', '_reflection.exr']);
  {
    const img = readExr(image());
    const [alpha, shadow, refl] = [readExr(na), readExr(ns), readExr(nr)];
    let worst = 0;
    let off = 0;
    let above = 0;
    let lit = 0;
    for (let i = 0; i < img.width * img.height; i++) {
      if (alpha.planes.A[i] === 0 && img.planes.A[i] < 1) {
        worst = Math.max(worst, Math.abs(shadow.planes.A[i] - img.planes.A[i]));
        off++;
      }
      if (refl.planes.G[i] > img.planes.G[i] * (1 + 1e-4) + 1e-4) above++;
      if (refl.planes.G[i] > 0.01) lit++;
    }
    // A pixel at an edge the first round missed may hold a sliver of an object: not one in a thousand.
    check('noise', off > 5000 && worst < 0.1 && above === 0 && lit > 500, { off, worst, above, lit });
  }
  check('no page errors', errors.length === 0, { errors });

  // The layers as a compositor has them, over a page of another colour.
  const sheet = await context.newPage();
  await sheet.setViewportSize({ width: 1586, height: 212 });
  const { width, height } = planes.img;
  const pack = (p) => ({ a: [...p.alpha.planes.A], s: [...p.shadow.planes.A], i: ['R', 'G', 'B', 'A'].map((c) => [...p.img.planes[c]]), r: ['R', 'G', 'B'].map((c) => [...p.refl.planes[c]]) });
  await sheet.setContent('<body style="margin:0;background:#202020;color:#ddd;font:13px system-ui;display:flex;gap:8px;padding:8px"></body>');
  await sheet.evaluate(
    ({ width, height, d }) => {
      const enc = (v) => 255 * (v <= 0.0031308 ? 12.92 * v : 1.055 * Math.pow(Math.min(v, 1), 1 / 2.4) - 0.055);
      const blue = [0.1, 0.3, 0.75];
      // Linear, premultiplied colour of each picture; the image's own light off the objects is none (the catcher is black).
      const pictures = [
        ['Transparent render', (i, c) => d.i[c][i] + (1 - d.i[3][i]) * 0.6],
        ['Cut-out (alpha)', (i) => d.a[i]],
        ['Shadow layer', (i) => (1 - d.s[i]) * 0.9],
        ['Reflection', (i, c) => d.r[c][i]],
        ['Over another page', (i, c) => d.i[c][i] + (1 - d.a[i]) * (1 - d.s[i]) * blue[c]],
      ];
      for (const [label, f] of pictures) {
        const fig = document.createElement('div');
        const canvas = Object.assign(document.createElement('canvas'), { width, height });
        canvas.style.width = '306px';
        const g = canvas.getContext('2d');
        const px = g.createImageData(width, height);
        for (let i = 0; i < width * height; i++) {
          for (let c = 0; c < 3; c++) px.data[i * 4 + c] = enc(Math.max(0, f(i, c)));
          px.data[i * 4 + 3] = 255;
        }
        g.putImageData(px, 0, 0);
        fig.append(canvas, Object.assign(document.createElement('div'), { textContent: label }));
        document.body.append(fig);
      }
    },
    { width, height, d: pack(planes) },
  );
  await sheet.screenshot({ path: join(SHOTS, 'shadow-reflection-layers.png') });
} finally {
  await browser.close();
  writeFileSync(join(ROOT, 'out', 'shadow-reflection-check.json'), JSON.stringify(results, null, 2));
}
process.exit(failed ? 1 : 0);
