#!/usr/bin/env node
// E14: the before-and-after sheet of the glass depth, rendered by `rt` (the engine): a lens stack (six glass elements in a black tube, an iris, a
// panel behind, a softbox in front) with the old single counter at 8 and the old clamp, with the counter raised to 64 (the inside lit, the clamp
// still cutting what is seen through glass), with the glass counted apart (48 beside 8) and the same clamp, and a reference with a counter of 512
// and no clamp. The scenes are written by tests/e14-sheet-dump.test.ts under vitest.
//
//   REPACKSHOT_CHROMIUM=... REPACK_RT=engine/target/release/rt.exe node tools/e14-sheet.mjs [--samples 512] [--size 400x400] [--out docs/ui/e14-glass-depth.png]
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
const SPP = opt('samples', '512');
const SIZE = opt('size', '400x400');
const OUT = resolve(ROOT, opt('out', 'docs/ui/e14-glass-depth.png'));
const WORK = join(ROOT, 'out', 'e14');
if (!process.env.REPACKSHOT_CHROMIUM) throw new Error('set REPACKSHOT_CHROMIUM');

mkdirSync(WORK, { recursive: true });
run(process.execPath, [join(ROOT, 'node_modules', 'vitest', 'vitest.mjs'), 'run', 'tests/e14-sheet-dump.test.ts'], { cwd: ROOT, quiet: true, env: { REPACKSHOT_E14_DIR: WORK } });
const rt = findRt(ROOT);
const cells = [
  ['depth8-old-clamp', 'One counter at 8, old clamp (before)'],
  ['depth64-old-clamp', 'One counter at 64, old clamp'],
  ['glass-aware', 'Glass counted apart: 48 beside 8, same clamp (after)'],
  ['reference', 'Reference: counter 512, no clamp'],
];
const pictures = {};
for (const [name] of cells) {
  const png = join(WORK, `${name}-sheet.png`);
  render(rt, join(WORK, `${name}.rsb`), png, ['--samples', SPP, '--size', SIZE]);
  pictures[name] = readFileSync(png).toString('base64');
  console.log(name);
}
const [w, h] = SIZE.split('x').map(Number);
const cell = Math.round(w * 0.75);
const cellH = Math.round((h / w) * cell);
const fig = (name, caption) => `<figure><img src="data:image/png;base64,${pictures[name]}" width="${cell}" height="${cellH}"><figcaption>${caption}</figcaption></figure>`;
const html = `<!doctype html><meta charset="utf-8"><style>
body{margin:0;background:#fff;color:#000;font:14px/1.3 system-ui,sans-serif;padding:16px;width:${4 * cell + 60}px}
h1{font-size:16px;margin:0 0 4px}p{margin:0 0 12px;color:#444}
.row{display:flex;gap:8px;align-items:flex-start}
figure{margin:0;width:${cell}px}figcaption{padding:2px 0 8px;color:#222}
</style>
<h1>Glass-aware path depth and clamp (E14)</h1>
<p>${w} x ${h} px at ${SPP} samples, denoised, shown smaller. A lens stack of six clear elements: a ray to the panel behind crosses twelve glass surfaces. The clamp of 1.2 caps each channel of light that bounced twice.</p>
<div class="row">${cells.map(([name, caption]) => fig(name, caption)).join('')}</div>`;
const browser = await chromium.launch({ executablePath: process.env.REPACKSHOT_CHROMIUM, headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 4 * cell + 92, height: 700 } });
  await page.setContent(html);
  mkdirSync(dirname(OUT), { recursive: true });
  await page.locator('body').screenshot({ path: OUT });
  console.log(`wrote ${OUT}`);
} finally {
  await browser.close();
}
