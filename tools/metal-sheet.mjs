#!/usr/bin/env node
// M4: the contact sheet of the catalogue's metals, before and after the artist-friendly conductor Fresnel: one 256 px ball of each,
// rendered by `rt` (the engine), under the same soft box, a strip light behind it and the studio ramp. The "before" balls are
// the values the catalogue had until M4 (a colour with Schlick to white), the "after" ones are the catalogue now (a reflectivity
// and an edge tint fitted from public tables of n and k, src/data/metals.ts). For Fable's verdict (ROADMAP, M4).
//
//   REPACKSHOT_CHROMIUM=... node tools/metal-sheet.mjs [--samples 1024] [--out docs/ui/m4-metals.png]
//
// Needs `rt` (cargo build --release -p rt-cli in engine/). The sheet is composed in the local Chromium, where the names are text.

import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { createServer } from 'vite';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const SAMPLES = Number(opt('samples', '1024'));
// Exposure in stops: the studio is lit hard and the filmic curve takes a metal's colour to white in it, so the sheet is a stop down.
const EV = Number(opt('ev', '-1'));
const OUT = resolve(ROOT, opt('out', 'docs/ui/m4-metals.png'));
// --reference: a control, not the sheet: the "before" row is replaced by the published linear reflectances (the sanity values of tests/m4-metals.test.ts) with the table's edge tint.
const REFERENCE = args.includes('--reference');
const PUBLISHED = { ALU_POLISH: [0.91, 0.92, 0.92], CHROME: [0.55, 0.56, 0.55], COPPER: [0.95, 0.64, 0.54], GOLD: [1.0, 0.71, 0.29], TITANIUM: [0.54, 0.5, 0.45] };
const WORK = join(ROOT, 'out', 'm4-metals');
mkdirSync(WORK, { recursive: true });
const BALL = 256;
const rt = [process.env.REPACKSHOT_RT, ...['rt.exe', 'rt'].map((n) => join(ROOT, 'engine/target/release', n))].find((f) => f && existsSync(f));
if (!rt) throw new Error('no reference engine: cargo build --release -p rt-cli in engine/');
if (!process.env.REPACKSHOT_CHROMIUM) throw new Error('set REPACKSHOT_CHROMIUM');

/** What the catalogue's metals were before M4: [key, name, base colour, roughness, anisotropy]. */
const BEFORE = [
  ['ALU_ANOD', 'Anodised aluminium', [0.52, 0.54, 0.57], 0.35, 0],
  ['ALU_BRUSH', 'Brushed aluminium', [0.56, 0.57, 0.58], 0.28, 0.7],
  ['ALU_POLISH', 'Polished aluminium', [0.6, 0.61, 0.63], 0.08, 0],
  ['INOX', 'Stainless steel', [0.62, 0.63, 0.64], 0.3, 0],
  ['STEEL_BRUSH', 'Brushed steel', [0.55, 0.56, 0.57], 0.32, 0.8],
  ['CHROME', 'Polished chrome', [0.85, 0.86, 0.88], 0.03, 0],
  ['BRASS', 'Brass', [0.8, 0.6, 0.25], 0.25, 0],
  ['COPPER', 'Copper', [0.72, 0.32, 0.18], 0.22, 0],
  ['GOLD', 'Gold', [0.94, 0.72, 0.25], 0.15, 0],
  ['TITANIUM', 'Titanium', [0.48, 0.47, 0.46], 0.38, 0],
  ['CAST_IRON', 'Cast iron', [0.16, 0.16, 0.17], 0.62, 0],
  ['ZINC', 'Zinc plated', [0.66, 0.67, 0.68], 0.42, 0],
];

const server = await createServer({ root: ROOT, configFile: false, logLevel: 'error', server: { middlewareMode: true }, appType: 'custom' });
const pictures = {};
try {
  const rsb = await server.ssrLoadModule('/src/io/rsb.ts');
  const { materialToRsb, writeRsb, defaultCamera, defaultEnvironment, defaultLight, defaultRender } = rsb;
  const { instanceFromPreset } = await server.ssrLoadModule('/src/core/materials.ts');
  const { sphere } = await server.ssrLoadModule('/tests/browser/programs-scene.ts');
  const ball = sphere(40);
  const light = (l) => ({ ...defaultLight(), flags: 1, spreadDeg: 180, angleDeg: 0, color: [1, 1, 1], ...l });
  const sceneOf = (material) => ({
    camera: { ...defaultCamera(), position: [0, -330, 62], target: [0, 0, 38], up: [0, 0, 1], focalMm: 85, sensorMm: 36, fstop: 0, focusDist: 0, ortho: false, orthoWidth: 300 },
    materials: [material],
    meshes: [{ positions: ball.positions, normals: ball.normals, indices: ball.indices, materialId: 0 }],
    instances: null,
    lights: [
      light({ kind: 0, position: [-240, -200, 300], direction: [0.62, 0.5, -0.65], up: [0, 0, 1], sizeX: 220, sizeY: 160, power: 2.2 }),
      light({ kind: 0, position: [60, 300, 120], direction: [-0.12, -0.9, -0.3], up: [0, 0, 1], sizeX: 300, sizeY: 60, power: 1.8 }),
    ],
    environment: defaultEnvironment(),
    floor: { mode: 1, z: 0, color: [0.22, 0.22, 0.22] },
    render: { ...defaultRender(), width: BALL, height: BALL, seed: 7, pixelFilter: 0, exposureEv: EV },
    bitmaps: [],
  });
  const render = (name, material) => {
    const file = join(WORK, `${name}.rsb`);
    const png = join(WORK, `${name}.png`);
    writeFileSync(file, writeRsb(sceneOf(material)));
    execFileSync(rt, [file, '-o', png, '--samples', String(SAMPLES)], { stdio: 'pipe' });
    return readFileSync(png).toString('base64');
  };
  for (const [key, , colour, roughness, anisotropy] of BEFORE) {
    const was = instanceFromPreset('m', key, 100);
    was.params = { baseColor: [...colour, 1], metallic: 1, roughness, ...(anisotropy ? { anisotropic: anisotropy } : {}) };
    if (REFERENCE && !PUBLISHED[key]) continue;
    if (REFERENCE) {
      const ref = instanceFromPreset('m', key, 100);
      ref.params = { ...ref.params, baseColor: [...PUBLISHED[key], 1] };
      pictures[key] = { before: render(`${key}-published`, materialToRsb(ref)), after: render(`${key}-after`, materialToRsb(instanceFromPreset('m', key, 100))) };
      continue;
    }
    pictures[key] = { before: render(`${key}-before`, materialToRsb(was)), after: render(`${key}-after`, materialToRsb(instanceFromPreset('m', key, 100))) };
    console.log(key);
  }
} finally {
  await server.close();
}

const cell = ([key, name], which) => `<figure><img src="data:image/png;base64,${pictures[key][which]}" width="${BALL}" height="${BALL}"><figcaption>${name}</figcaption></figure>`;
const block = (list) =>
  ['before', 'after'].map((which) => `<div class="row"><span class="tag">${REFERENCE ? (which === 'before' ? 'Published' : 'Tables') : which === 'before' ? 'Before' : 'After'}</span>${list.map((m) => cell(m, which)).join('')}</div>`).join('');
const html = `<!doctype html><meta charset="utf-8"><style>
body{margin:0;background:#fff;color:#000;font:14px/1.3 system-ui,sans-serif;padding:16px;width:${6 * BALL + 6 * 8 + 90}px}
h1{font-size:16px;margin:0 0 4px}p{margin:0 0 12px;color:#444}
.row{display:flex;gap:8px;align-items:flex-start;margin-bottom:2px}.tag{width:82px;font-weight:600;padding-top:8px;flex:none}
figure{margin:0}figcaption{text-align:center;padding:2px 0 8px;color:#222}.gap{height:10px}
</style>
<h1>The catalogue's metals, before and after the conductor Fresnel (M4)</h1>
<p>One ball of each, rendered by the engine at ${SAMPLES} samples, ${EV} EV. Before: the colour the catalogue had, Schlick to white. After: the reflectivity and edge tint fitted from public tables of n and k.</p>
${REFERENCE ? block(BEFORE.filter((m) => PUBLISHED[m[0]])) : `${block(BEFORE.slice(0, 6))}<div class="gap"></div>${block(BEFORE.slice(6))}`}`;
const browser = await chromium.launch({ executablePath: process.env.REPACKSHOT_CHROMIUM, headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 6 * BALL + 6 * 8 + 90 + 32, height: 1200 } });
  await page.setContent(html);
  mkdirSync(dirname(OUT), { recursive: true });
  await page.locator('body').screenshot({ path: OUT });
  console.log(`wrote ${OUT}`);
} finally {
  await browser.close();
}
