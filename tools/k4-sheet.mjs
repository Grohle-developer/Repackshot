#!/usr/bin/env node
// K4: the contact sheet of the seven interior light recipes on the interiors scene of the CI (K2's example room in the
// Interior scene type, its window a portal; tests/interiors-scene.ts), rendered by the native `rt` with denoise, each with
// the exposure the page's automatic meter gives it (tests/k4-recipes-dump.test.ts meters a small linear render first, as the
// page meters its own picture) and three numbers read from the 8-bit picture: the mean (luma, 0 to 255), the blown-out
// pixels (a channel at 255) and the blocked ones (every channel at 2 or below), in per cent.
//
//   REPACKSHOT_CHROMIUM=... node tools/k4-sheet.mjs [--samples 128] [--size 480x300] [--out docs/ui/k4-interior-recipes.png]
//
// Needs `rt` (cargo build --release -p rt-cli in engine/, or REPACK_RT) and `npm ci`. The sheet is composed in the local
// Chromium, which also reads the pixels. Writes out/k4-sheet/ (the scenes, the renders and stats.json).

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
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
const SIZE = opt('size', '480x300');
const OUT = resolve(ROOT, opt('out', 'docs/ui/k4-interior-recipes.png'));
const DIR = join(ROOT, 'out', 'k4-sheet');
if (!process.env.REPACKSHOT_CHROMIUM) throw new Error('set REPACKSHOT_CHROMIUM');
mkdirSync(DIR, { recursive: true });

const rt = findRt(ROOT);
const dump = (pass) => {
  run(process.execPath, [join(ROOT, 'node_modules', 'vitest', 'vitest.mjs'), 'run', 'tests/k4-recipes-dump.test.ts'], {
    cwd: ROOT,
    quiet: true,
    env: { REPACKSHOT_K4_DIR: DIR, REPACKSHOT_K4_PASS: pass, REPACKSHOT_K4_SIZE: SIZE, REPACKSHOT_K4_SPP: SPP },
  });
  return JSON.parse(readFileSync(join(DIR, `scenes-${pass}.json`), 'utf8')).scenes;
};

// 1. The meter: small linear renders the page's meter reads.
for (const s of dump('meter')) {
  run(rt, [join(DIR, s.file), '-o', join(DIR, `${s.key}-meter.tif`), '--format', 'tiff', '--bits', '32'], { quiet: true });
}
// 2. The pictures, at the metered exposure, denoised.
const scenes = dump('final');
const pictures = {};
for (const s of scenes) {
  const png = join(DIR, `${s.key}.png`);
  const seconds = render(rt, join(DIR, s.file), png);
  pictures[s.key] = readFileSync(png).toString('base64');
  console.log(`${s.key}: ${s.portals} portal(s), exposure ${s.ev.toFixed(2)} EV, ${seconds.toFixed(1)} s`);
}

const [w, h] = SIZE.split('x').map(Number);
const browser = await chromium.launch({ executablePath: process.env.REPACKSHOT_CHROMIUM, headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 3 * w + 64, height: 1200 } });
  // The numbers, from the pixels.
  await page.setContent('<!doctype html><canvas></canvas>');
  const stats = {};
  for (const s of scenes) {
    stats[s.key] = await page.evaluate(async (src) => {
      const img = new Image();
      img.src = src;
      await img.decode();
      const c = document.querySelector('canvas');
      c.width = img.width;
      c.height = img.height;
      const g = c.getContext('2d');
      g.drawImage(img, 0, 0);
      const d = g.getImageData(0, 0, img.width, img.height).data;
      let sum = 0;
      let blown = 0;
      let blocked = 0;
      const n = img.width * img.height;
      for (let p = 0; p < n; p++) {
        const r = d[4 * p];
        const gg = d[4 * p + 1];
        const b = d[4 * p + 2];
        sum += 0.2126 * r + 0.7152 * gg + 0.0722 * b;
        if (r >= 255 || gg >= 255 || b >= 255) blown++;
        if (r <= 2 && gg <= 2 && b <= 2) blocked++;
      }
      return { mean: sum / n, blown: (100 * blown) / n, blocked: (100 * blocked) / n };
    }, `data:image/png;base64,${pictures[s.key]}`);
  }
  writeFileSync(join(DIR, 'stats.json'), `${JSON.stringify({ size: SIZE, samples: Number(SPP), scenes: scenes.map((s) => ({ key: s.key, ev: s.ev, portals: s.portals, ...stats[s.key] })) }, null, 1)}\n`);
  const fig = (s) => {
    const st = stats[s.key];
    return `<figure><img src="data:image/png;base64,${pictures[s.key]}" width="${w}" height="${h}"><figcaption><b>${s.label}</b> · ${s.ev >= 0 ? '+' : ''}${s.ev.toFixed(2)} EV<br>mean ${st.mean.toFixed(1)} · blown-out ${st.blown.toFixed(2)} % · blocked ${st.blocked.toFixed(2)} %</figcaption></figure>`;
  };
  const html = `<!doctype html><meta charset="utf-8"><style>
body{margin:0;background:#fff;color:#000;font:13px/1.35 system-ui,sans-serif;padding:16px;width:${3 * w + 16}px}
h1{font-size:16px;margin:0 0 4px}p{margin:0 0 12px;color:#444}
.grid{display:grid;grid-template-columns:repeat(3,${w}px);gap:8px}
figure{margin:0}figcaption{padding:3px 0 8px;color:#222}
</style>
<h1>The seven interior recipes (K4)</h1>
<p>K2's example room in the Interior scene type, its window a portal; ${w} x ${h} px at ${SPP} samples, denoised, AgX, each at the exposure the automatic meter gives it. Mean: luma of the 8-bit picture (0 to 255). Blown-out: a channel at 255. Blocked: every channel at 2 or below.</p>
<div class="grid">${scenes.map(fig).join('')}</div>`;
  await page.setContent(html);
  mkdirSync(dirname(OUT), { recursive: true });
  await page.locator('body').screenshot({ path: OUT });
  console.log(`wrote ${OUT}`);
  for (const s of scenes) {
    const st = stats[s.key];
    console.log(`${s.key.padEnd(22)} ev ${s.ev.toFixed(2).padStart(6)}  mean ${st.mean.toFixed(1).padStart(5)}  blown ${st.blown.toFixed(2).padStart(5)} %  blocked ${st.blocked.toFixed(2).padStart(5)} %`);
  }
} finally {
  await browser.close();
}
