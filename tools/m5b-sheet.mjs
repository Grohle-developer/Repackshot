#!/usr/bin/env node
// M5b: the contact sheet of fuzzy fabrics, rendered by `rt` (the engine): a ball of velvet, felt, flannel and a tennis ball's felt, each twice, with
// its fuzz (real fibres standing off the threads, S8's strands thinned out with distance) above and with its fuzz off, the sheen alone, below. The scenes
// are written by tests/m5b-sheet-dump.test.ts under vitest.
//
//   REPACKSHOT_CHROMIUM=... REPACK_RT=engine/target/release/rt.exe node tools/m5b-sheet.mjs [--samples 128] [--size 480x360] [--out docs/ui/m5b-fuzz.png]
//
// Needs `rt` (cargo build --release -p rt-cli in engine/) and `npm ci`. The sheet is composed in the local Chromium.

import { mkdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { findRt, render, run } from './rt-batch.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const SPP = opt('samples', '128');
const SIZE = opt('size', '480x360');
const OUT = resolve(ROOT, opt('out', 'docs/ui/m5b-fuzz.png'));
const WORK = join(ROOT, 'out', 'm5b');
if (!process.env.REPACKSHOT_CHROMIUM) throw new Error('set REPACKSHOT_CHROMIUM');

mkdirSync(WORK, { recursive: true });
run(process.execPath, [join(ROOT, 'node_modules', 'vitest', 'vitest.mjs'), 'run', 'tests/m5b-sheet-dump.test.ts'], { cwd: ROOT, quiet: true, env: { REPACKSHOT_M5B_DIR: WORK } });
const rt = findRt(ROOT);
const fabrics = [
  ['WOVEN_VELVET', 'Velvet'],
  ['WOVEN_FELT', 'Felt'],
  ['WOVEN_FLANNEL', 'Flannel'],
  ['WOVEN_TENNIS_FELT', 'Tennis-ball felt'],
];
const pictures = {};
for (const [key] of fabrics) {
  for (const kind of ['fuzzy', 'sheen']) {
    const name = `${key}-${kind}`;
    const png = join(WORK, `${name}-sheet.png`);
    render(rt, join(WORK, `${name}.rsb`), png, ['--samples', SPP, '--size', SIZE, '--denoise']);
    pictures[name] = readFileSync(png).toString('base64');
    console.log(name);
  }
}

const [w, h] = SIZE.split('x').map(Number);
const cell = Math.round(w / 1.6);
const cellH = Math.round((h / w) * cell);
const fig = (name, caption) => `<figure><img src="data:image/png;base64,${pictures[name]}" width="${cell}" height="${cellH}"><figcaption>${caption}</figcaption></figure>`;
const html = `<!doctype html><meta charset="utf-8"><style>
body{margin:0;background:#fff;color:#000;font:14px/1.3 system-ui,sans-serif;padding:16px;width:${4 * cell + 40}px}
h1{font-size:16px;margin:0 0 4px}p{margin:0 0 12px;color:#444}
.row{display:flex;gap:8px;align-items:flex-start;margin-bottom:2px}
figure{margin:0;width:${cell}px}figcaption{padding:2px 0 8px;color:#222}
</style>
<h1>Fuzzy fabrics (M5b)</h1>
<p>${w} x ${h} px at ${SPP} samples, denoised, shown smaller. Above: real fibres standing off the threads (S8's strands, grown from the fabric's own numbers). Below: the same fabric with its fuzz off, the sheen alone.</p>
<div class="row">${fabrics.map(([key, label]) => fig(`${key}-fuzzy`, `${label}: with its fuzz`)).join('')}</div>
<div class="row">${fabrics.map(([key, label]) => fig(`${key}-sheen`, `${label}: sheen only`)).join('')}</div>`;
const browser = await chromium.launch({ executablePath: process.env.REPACKSHOT_CHROMIUM, headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 4 * cell + 72, height: 900 } });
  await page.setContent(html);
  mkdirSync(dirname(OUT), { recursive: true });
  await page.locator('body').screenshot({ path: OUT });
  console.log(`wrote ${OUT}`);
} finally {
  await browser.close();
}
