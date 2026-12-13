#!/usr/bin/env node
// L1: the contact sheet of the clear field: BACKLIT, SILHOUETTE and ECLIPSE (the setups whose light the camera sees), before
// and after, rendered by `rt` (the engine) from the camera that has the panel in frame (a low, wide one: the default framing
// is above the horizon of the floor, which hides the panel). Before is the file with LIGHT_FLAG_CLEAR_FIELD off, which the
// engine draws exactly as it did before L1; after is what the application writes now. The scenes are written by
// tests/setup-thumbs-dump.test.ts (mode CLEARFIELD) with the application's own code.
//
//   REPACKSHOT_CHROMIUM=... node tools/clear-field-sheet.mjs [--samples 256] [--size 640x480] [--out docs/ui/l1-clear-field.png]
//
// Needs `rt` (cargo build --release -p rt-cli in engine/) and `npm ci`. The sheet is composed in the local Chromium.

import { readFileSync, mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { dumpScenes, findRt, render } from './rt-batch.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const SPP = opt('samples', '256');
const SIZE = opt('size', '640x480');
const OUT = resolve(ROOT, opt('out', 'docs/ui/l1-clear-field.png'));
const WORK = join(ROOT, 'out', 'l1-clear-field');
if (!process.env.REPACKSHOT_CHROMIUM) throw new Error('set REPACKSHOT_CHROMIUM');

mkdirSync(WORK, { recursive: true });
const rt = findRt(ROOT);
const plan = dumpScenes(ROOT, WORK, 'CLEARFIELD', { REPACKSHOT_THUMBS_SPP: SPP, REPACKSHOT_THUMBS_SIZE: SIZE });
const pictures = {};
for (const s of plan.scenes) {
  const png = join(WORK, s.file.replace(/\.rsb$/, '.png'));
  render(rt, join(WORK, s.file), png);
  pictures[`${s.setup}|${s.variant}`] = readFileSync(png).toString('base64');
  console.log(`${s.setup} ${s.variant}`);
}

const [w, h] = SIZE.split('x').map(Number);
const keys = [...new Set(plan.scenes.map((s) => s.setup))];
const half = Math.round(w / 2);
const halfH = Math.round(h / 2);
const row = (key) =>
  `<div class="row"><span class="tag">${key}</span>${['before', 'after'].map((v) => `<figure><img src="data:image/png;base64,${pictures[`${key}|${v}`]}" width="${half}" height="${halfH}"><figcaption>${v === 'before' ? 'Before: the panel' : 'After: the clear field'}</figcaption></figure>`).join('')}</div>`;
const html = `<!doctype html><meta charset="utf-8"><style>
body{margin:0;background:#fff;color:#000;font:14px/1.3 system-ui,sans-serif;padding:16px;width:${2 * half + 8 + 110}px}
h1{font-size:16px;margin:0 0 4px}p{margin:0 0 12px;color:#444}
.row{display:flex;gap:8px;align-items:flex-start;margin-bottom:2px}.tag{width:100px;font-weight:600;padding-top:8px;flex:none}
figure{margin:0}figcaption{padding:2px 0 8px;color:#222}
</style>
<h1>The clear field (L1)</h1>
<p>${plan.width} x ${plan.height} px at ${plan.spp} samples, denoised, shown at half size. The camera sees a soft disc in the panel's window, never the panel with its edges; its light and its reflections are the same in both columns. The straight lower edge of the panel in BACKLIT and SILHOUETTE is the floor's horizon, not the light.</p>
${keys.map(row).join('')}`;
const browser = await chromium.launch({ executablePath: process.env.REPACKSHOT_CHROMIUM, headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 2 * half + 8 + 110 + 32, height: 1200 } });
  await page.setContent(html);
  mkdirSync(dirname(OUT), { recursive: true });
  await page.locator('body').screenshot({ path: OUT });
  console.log(`wrote ${OUT}`);
} finally {
  await browser.close();
}
