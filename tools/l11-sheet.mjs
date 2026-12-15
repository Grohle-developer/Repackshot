#!/usr/bin/env node
// L11: the contact sheet of the shape of a light, rendered by `rt` (the engine): the GPU check's scenes (tests/browser/gpu-scene.ts) with
// the world dimmed so that the light is what the picture shows. First row, a spot on a wall behind the parts, bare and with a window as
// its gobo; second row, the same spot with a hot centre, and a panel with a feather, a hot centre, barn doors and a grid; third row, a
// rim light from behind without and with a flag (a part hidden to the camera) between it and the parts. The scenes are the files
// tools/gpu-check.mjs wrote (`node tools/gpu-check.mjs --only wallPlain,wallGobo,wallHot,profilePanel,flagNone,flagRim --samples 16`).
//
//   REPACKSHOT_CHROMIUM=... node tools/l11-sheet.mjs [--samples 256] [--size 640x480] [--out docs/ui/l11-light-shaping.png]
//
// Needs `rt` (cargo build --release -p rt-cli in engine/) and `npm ci`. The sheet is composed in the local Chromium.

import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { findRt, render } from './rt-batch.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const SPP = opt('samples', '256');
const SIZE = opt('size', '640x480');
const OUT = resolve(ROOT, opt('out', 'docs/ui/l11-light-shaping.png'));
const WORK = join(ROOT, 'out', 'gpu-check');
if (!process.env.REPACKSHOT_CHROMIUM) throw new Error('set REPACKSHOT_CHROMIUM');

const rt = findRt(ROOT);
const cells = [
  ['wallPlain', 'A bare spot on the wall behind the parts'],
  ['wallGobo', 'With a window as its gobo'],
  ['wallHot', 'The same spot with a hot centre'],
  ['profilePanel', 'A panel: feather, hot centre, barn doors, grid'],
  ['flagNone', 'A rim light from behind'],
  ['flagRim', 'With a flag (hidden to the camera) cutting the left half'],
];
const pictures = {};
for (const [name] of cells) {
  const scene = join(WORK, `${name}.rsb`);
  if (!existsSync(scene)) throw new Error(`${scene} is missing: run tools/gpu-check.mjs --only ${cells.map((c) => c[0]).join(',')} first`);
  const png = join(WORK, `${name}-sheet.png`);
  render(rt, scene, png, ['--samples', SPP, '--size', SIZE]);
  pictures[name] = readFileSync(png).toString('base64');
  console.log(name);
}

const [w, h] = SIZE.split('x').map(Number);
const half = Math.round(w / 2);
const halfH = Math.round(h / 2);
const fig = ([name, caption]) => `<figure><img src="data:image/png;base64,${pictures[name]}" width="${half}" height="${halfH}"><figcaption>${caption}</figcaption></figure>`;
const html = `<!doctype html><meta charset="utf-8"><style>
body{margin:0;background:#fff;color:#000;font:14px/1.3 system-ui,sans-serif;padding:16px;width:${2 * half + 8}px}
h1{font-size:16px;margin:0 0 4px}p{margin:0 0 12px;color:#444}
.row{display:flex;gap:8px;align-items:flex-start;margin-bottom:2px}
figure{margin:0}figcaption{padding:2px 0 8px;color:#222}
</style>
<h1>The shape of a light (L11)</h1>
<p>${w} x ${h} px at ${SPP} samples, denoised, shown at half size. The light is the only strong one; the world is dim.</p>
<div class="row">${fig(cells[0])}${fig(cells[1])}</div>
<div class="row">${fig(cells[2])}${fig(cells[3])}</div>
<div class="row">${fig(cells[4])}${fig(cells[5])}</div>`;
const browser = await chromium.launch({ executablePath: process.env.REPACKSHOT_CHROMIUM, headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 2 * half + 8 + 32, height: 900 } });
  await page.setContent(html);
  mkdirSync(dirname(OUT), { recursive: true });
  await page.locator('body').screenshot({ path: OUT });
  console.log(`wrote ${OUT}`);
} finally {
  await browser.close();
}
