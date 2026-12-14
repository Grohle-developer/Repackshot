#!/usr/bin/env node
// M5a: the contact sheet of the woven fabrics of the catalogue: one ball of each (100 mm across), rendered by `rt` (the engine), under
// the same soft box and a strip light behind it, seen from a metre or so (the top row: the fibres' sheen, the weave as a fine texture)
// and from a centimetre (the bottom row: a 12 mm field of the ball's front, where every thread shows, and the highlight across it).
//
//   REPACKSHOT_CHROMIUM=... node tools/woven-sheet.mjs [--samples 1024] [--out docs/ui/m5a-woven.png] [--no-sheen]
//
// --no-sheen is a control: the same sheet with the fibres' sheen off (it must look flatter at the rims).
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
const EV = Number(opt('ev', '-0.5'));
const OUT = resolve(ROOT, opt('out', 'docs/ui/m5a-woven.png'));
const NO_SHEEN = args.includes('--no-sheen');
const WORK = join(ROOT, 'out', 'm5a-woven');
mkdirSync(WORK, { recursive: true });
const BALL = 256;
const rt = [process.env.REPACKSHOT_RT, ...['rt.exe', 'rt'].map((n) => join(ROOT, 'engine/target/release', n))].find((f) => f && existsSync(f));
if (!rt) throw new Error('no reference engine: cargo build --release -p rt-cli in engine/');
if (!process.env.REPACKSHOT_CHROMIUM) throw new Error('set REPACKSHOT_CHROMIUM');

const SAME_YARN = ['PLAIN', 'TWILL21', 'TWILL31', 'SATIN5'];
const KEYS = ['WOVEN_POPLIN', 'WOVEN_TWILL', 'WOVEN_DENIM', 'WOVEN_SATIN', 'WOVEN_PANAMA', 'WOVEN_TWEED', 'WOVEN_JERSEY', 'WOVEN_GABARDINE'];
const server = await createServer({ root: ROOT, configFile: false, logLevel: 'error', server: { middlewareMode: true }, appType: 'custom' });
const pictures = {};
const names = {};
try {
  const rsb = await server.ssrLoadModule('/src/io/rsb.ts');
  const { materialToRsb, patternToRsb, writeRsb, defaultCamera, defaultEnvironment, defaultLight, defaultRender } = rsb;
  const { instanceFromPreset } = await server.ssrLoadModule('/src/core/materials.ts');
  const { sphere } = await server.ssrLoadModule('/tests/browser/programs-scene.ts');
  const ball = sphere(50);
  const light = (l) => ({ ...defaultLight(), flags: 1, spreadDeg: 180, angleDeg: 0, color: [1, 1, 1], ...l });
  const sceneOf = (inst, near) => {
    const pattern = patternToRsb(inst, 100, 0);
    if (NO_SHEEN) pattern.params[6] = 0;
    return {
      camera: near
        ? { ...defaultCamera(), position: [0, -170, 50], target: [0, 0, 50], up: [0, 0, 1], focalMm: 400, sensorMm: 36, fstop: 0, focusDist: 0, ortho: false, orthoWidth: 300 }
        : { ...defaultCamera(), position: [0, -330, 62], target: [0, 0, 50], up: [0, 0, 1], focalMm: 85, sensorMm: 36, fstop: 0, focusDist: 0, ortho: false, orthoWidth: 300 },
      materials: [materialToRsb(inst)],
      patterns: [pattern],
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
    };
  };
  const render = (name, inst, near) => {
    const file = join(WORK, `${name}.rsb`);
    const png = join(WORK, `${name}.png`);
    writeFileSync(file, writeRsb(sceneOf(inst, near)));
    execFileSync(rt, [file, '-o', png, '--samples', String(SAMPLES)], { stdio: 'pipe' });
    return readFileSync(png).toString('base64');
  };
  for (const key of KEYS) {
    const inst = instanceFromPreset('m', key, 100);
    names[key] = `${inst.name ?? key}`;
    pictures[key] = { far: render(`${key}-far`, inst, false), near: render(`${key}-near`, inst, true) };
    console.log(key);
  }
  // The same yarn in four weaves (a navy warp, a yellow weft, 10 threads per cm each way): plain, twill 2/1, twill 3/1 and satin tell apart at a centimetre.
  for (const weave of SAME_YARN) {
    const inst = instanceFromPreset('m', 'WOVEN_POPLIN', 100);
    inst.params = { ...inst.params, threadColor1: [0.04, 0.07, 0.3, 1], threadColor2: [0.85, 0.7, 0.2, 1], weaveType: weave, warpCount: 10, weftCount: 10, threadWidth: 0.94, yarnTwist: 0.3, weaveDepth: 0.35, fibreRoughness: 0.5, highlightWidth: 0.5, sheen: 0.15 };
    pictures[weave] = { near: render(`same-${weave}`, inst, true) };
  }
  const { MATERIAL_PRESETS } = await server.ssrLoadModule('/src/data/materials.ts');
  const { WOVEN_WEAVES } = await server.ssrLoadModule('/src/data/weaves.ts');
  for (const key of KEYS) {
    const p = MATERIAL_PRESETS.find((m) => m.key === key);
    const w = WOVEN_WEAVES.find((x) => x.key === p.params.weaveType);
    names[key] = `${p.label.en} · ${w.label.en}`;
  }
  for (const weave of SAME_YARN) names[weave] = WOVEN_WEAVES.find((x) => x.key === weave).label.en;
} finally {
  await server.close();
}

const cell = (key, which) => `<figure><img src="data:image/png;base64,${pictures[key][which]}" width="${BALL}" height="${BALL}"><figcaption>${names[key]}</figcaption></figure>`;
const row = (tag, which, keys) => `<div class="row"><span class="tag">${tag}</span>${keys.map((k) => cell(k, which)).join('')}</div>`;
const html = `<!doctype html><meta charset="utf-8"><style>
body{margin:0;background:#fff;color:#000;font:14px/1.3 system-ui,sans-serif;padding:16px;width:${4 * BALL + 4 * 8 + 90}px}
h1{font-size:16px;margin:0 0 4px}p{margin:0 0 12px;color:#444}
.row{display:flex;gap:8px;align-items:flex-start;margin-bottom:2px}.tag{width:82px;line-height:1.2;font-weight:600;padding-top:8px;flex:none}
figure{margin:0}figcaption{text-align:center;padding:2px 0 8px;color:#222;font-size:12px}.gap{height:10px}
</style>
<h1>The woven fabrics of the catalogue${NO_SHEEN ? ' (control: no sheen)' : ''} (M5a)</h1>
<p>One 100 mm ball of each, rendered by the engine at ${SAMPLES} samples, ${EV} EV. The top row is one yarn (a navy warp, a yellow weft, 10 threads per cm each way) in four weaves, from a centimetre (a 12 mm field, a hundred crossings): plain is a checkerboard, twill a diagonal, satin long floats. Then each fabric from a metre (the fibres' sheen, the weave a fine texture) and from a centimetre (every thread, the highlight across it).</p>
${row('Same yarn at 1 cm', 'near', SAME_YARN)}<div class="gap"></div>${row('At 1 m', 'far', KEYS.slice(0, 4))}${row('At 1 cm', 'near', KEYS.slice(0, 4))}<div class="gap"></div>${row('At 1 m', 'far', KEYS.slice(4))}${row('At 1 cm', 'near', KEYS.slice(4))}`;
const browser = await chromium.launch({ executablePath: process.env.REPACKSHOT_CHROMIUM, headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 4 * BALL + 4 * 8 + 90 + 32, height: 1200 } });
  await page.setContent(html);
  mkdirSync(dirname(OUT), { recursive: true });
  await page.locator('body').screenshot({ path: OUT });
  console.log(`wrote ${OUT}`);
} finally {
  await browser.close();
}
