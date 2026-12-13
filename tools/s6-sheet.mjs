#!/usr/bin/env node
// S6: the contact sheet of smoke and steam, rendered by `rt` (the engine): the three presets (steam from a cup, rising smoke, a soft mist plume) baked by the
// engine's own gas (rt.wasm, `npm run engine:build`) over the example bottle, at an instant of each, and sent as the page sends them (a SMOK section). The scenes are written
// by tests/s6-sheet-dump.test.ts under vitest.
//
//   REPACKSHOT_CHROMIUM=... REPACK_RT=engine/target/release/rt.exe node tools/s6-sheet.mjs [--samples 256] [--size 640x480] [--out docs/ui/s6-smoke.png]
//
// Needs `rt` (cargo build --release -p rt-cli in engine/), rt.wasm and `npm ci`. The sheet is composed in the local Chromium.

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
const SPP = opt('samples', '256');
const SIZE = opt('size', '640x480');
const OUT = resolve(ROOT, opt('out', 'docs/ui/s6-smoke.png'));
const WORK = join(ROOT, 'out', 's6');
if (!process.env.REPACKSHOT_CHROMIUM) throw new Error('set REPACKSHOT_CHROMIUM');

mkdirSync(WORK, { recursive: true });
run(process.execPath, [join(ROOT, 'node_modules', 'vitest', 'vitest.mjs'), 'run', 'tests/s6-sheet-dump.test.ts'], { cwd: ROOT, quiet: true, env: { REPACKSHOT_S6_DIR: WORK } });
const rt = findRt(ROOT);
const cells = [
  ['STEAM_CUP', 'Steam from a cup: a soft wisp that curls and thins as it rises'],
  ['RISING_SMOKE', 'Rising smoke: a thin grey column that climbs, bends and breaks up'],
  ['MIST_PLUME', 'Soft mist plume: wide, slow and pale'],
];
const pictures = {};
for (const [name] of cells) {
  const png = join(WORK, `${name}-sheet.png`);
  render(rt, join(WORK, `${name}.rsb`), png, ['--samples', SPP, '--size', SIZE, '--denoise']);
  pictures[name] = readFileSync(png).toString('base64');
  console.log(name);
}

const [w, h] = SIZE.split('x').map(Number);
const third = Math.round(w / 2.4);
const thirdH = Math.round((h / w) * third);
const fig = ([name, caption]) => `<figure><img src="data:image/png;base64,${pictures[name]}" width="${third}" height="${thirdH}"><figcaption>${caption}</figcaption></figure>`;
const html = `<!doctype html><meta charset="utf-8"><style>
body{margin:0;background:#fff;color:#000;font:14px/1.3 system-ui,sans-serif;padding:16px;width:${3 * third + 16}px}
h1{font-size:16px;margin:0 0 4px}p{margin:0 0 12px;color:#444}
.row{display:flex;gap:8px;align-items:flex-start;margin-bottom:2px}
figure{margin:0;width:${third}px}figcaption{padding:2px 0 8px;color:#222}
</style>
<h1>Smoke and steam (S6)</h1>
<p>${w} x ${h} px at ${SPP} samples, denoised, shown smaller. The gas is the engine's own stable-fluids solver, baked once (64 cubed, 48 for the mist) and rendered as a medium: delta tracking over a majorant grid, ratio tracking for the shadow rays.</p>
<div class="row">${cells.map(fig).join('')}</div>`;
const browser = await chromium.launch({ executablePath: process.env.REPACKSHOT_CHROMIUM, headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 3 * third + 16 + 32, height: 700 } });
  await page.setContent(html);
  mkdirSync(dirname(OUT), { recursive: true });
  await page.locator('body').screenshot({ path: OUT });
  console.log(`wrote ${OUT}`);
} finally {
  await browser.close();
}
