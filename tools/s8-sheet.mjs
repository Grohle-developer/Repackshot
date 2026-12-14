#!/usr/bin/env node
// S8: the contact sheet of strands, rendered by `rt` (the engine): the five presets (short fur, grass, fuzz, brush bristles, long hair) grown over a small
// patch of ground, as the page sends them (a STRN section). The scenes are written by tests/s8-sheet-dump.test.ts under vitest.
//
//   REPACKSHOT_CHROMIUM=... REPACK_RT=engine/target/release/rt.exe node tools/s8-sheet.mjs [--samples 128] [--size 480x360] [--out docs/ui/s8-strands.png]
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
const OUT = resolve(ROOT, opt('out', 'docs/ui/s8-strands.png'));
const WORK = join(ROOT, 'out', 's8');
if (!process.env.REPACKSHOT_CHROMIUM) throw new Error('set REPACKSHOT_CHROMIUM');

mkdirSync(WORK, { recursive: true });
run(process.execPath, [join(ROOT, 'node_modules', 'vitest', 'vitest.mjs'), 'run', 'tests/s8-sheet-dump.test.ts'], { cwd: ROOT, quiet: true, env: { REPACKSHOT_S8_DIR: WORK } });
const rt = findRt(ROOT);
const cells = [
  ['FUR_SHORT', 'Short fur: a dense pile that lies over a little and catches the light along its length'],
  ['GRASS', 'Grass: tall, thin blades in clumps that stand and bend'],
  ['FUZZ', 'Fuzz: a haze of very short, pale fibres (what fabric fuzz will use)'],
  ['BRISTLES', 'Brush bristles: stiff, even and upright, kept apart'],
  ['LONG_HAIR', 'Long hair: curling strands that fall under their own weight'],
];
const pictures = {};
for (const [name] of cells) {
  const png = join(WORK, `${name}-sheet.png`);
  render(rt, join(WORK, `${name}.rsb`), png, ['--samples', SPP, '--size', SIZE, '--denoise']);
  pictures[name] = readFileSync(png).toString('base64');
  console.log(name);
}

const [w, h] = SIZE.split('x').map(Number);
const cell = Math.round(w / 1.6);
const cellH = Math.round((h / w) * cell);
const fig = ([name, caption]) => `<figure><img src="data:image/png;base64,${pictures[name]}" width="${cell}" height="${cellH}"><figcaption>${caption}</figcaption></figure>`;
const html = `<!doctype html><meta charset="utf-8"><style>
body{margin:0;background:#fff;color:#000;font:14px/1.3 system-ui,sans-serif;padding:16px;width:${3 * cell + 32}px}
h1{font-size:16px;margin:0 0 4px}p{margin:0 0 12px;color:#444}
.row{display:flex;gap:8px;align-items:flex-start;margin-bottom:2px}
figure{margin:0;width:${cell}px}figcaption{padding:2px 0 8px;color:#222}
</style>
<h1>Strands (S8)</h1>
<p>${w} x ${h} px at ${SPP} samples, denoised, shown smaller. Each strand is a chain of cubic Bézier segments, a curve primitive with its own BVH, shaded by a fibre's lobes (reflection, transmission, internal reflection).</p>
<div class="row">${cells.slice(0, 3).map(fig).join('')}</div>
<div class="row">${cells.slice(3).map(fig).join('')}</div>`;
const browser = await chromium.launch({ executablePath: process.env.REPACKSHOT_CHROMIUM, headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 3 * cell + 64, height: 900 } });
  await page.setContent(html);
  mkdirSync(dirname(OUT), { recursive: true });
  await page.locator('body').screenshot({ path: OUT });
  console.log(`wrote ${OUT}`);
} finally {
  await browser.close();
}
