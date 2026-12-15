#!/usr/bin/env node
// W1: the contact sheet of the pins of the environment, rendered by `rt` (the engine):
//   - the top row: a small hot pin on chrome (a 6 degree disc and a wide soft one, the box, cylinder and balls polished) and a large soft
//     strip on glossy parts (satin metal, glossy paint and a white floor), from the scenes the card is checked with (tests/browser/gpu-scene.ts);
//   - Place highlight: a chrome ball and three clicks on it (the crosses); a pin of its own colour goes to where the environment is reflected
//     at each, and its highlight lands on the cross (the environment turned by 30 degrees, as the engine turns the pins with it);
//   - the last row: the shapes the editor makes, each alone on a chrome ball: a small hard disc, a large soft disc, a hard rectangle and a strip.
//
//   REPACKSHOT_CHROMIUM=... node tools/w1-sheet.mjs [--samples 1024] [--out docs/ui/w1-pins-sheet.png]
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
const OUT = resolve(ROOT, opt('out', 'docs/ui/w1-pins-sheet.png'));
const WORK = join(ROOT, 'out', 'w1-sheet');
mkdirSync(WORK, { recursive: true });
const CELL = 300;
const rt = [process.env.REPACKSHOT_RT, ...['rt.exe', 'rt'].map((n) => join(ROOT, 'engine/target/release', n))].find((f) => f && existsSync(f));
if (!rt) throw new Error('no reference engine: cargo build --release -p rt-cli in engine/');
if (!process.env.REPACKSHOT_CHROMIUM) throw new Error('set REPACKSHOT_CHROMIUM');

const server = await createServer({ root: ROOT, configFile: false, logLevel: 'error', server: { middlewareMode: true }, appType: 'custom' });
const cells = [];
try {
  const rsb = await server.ssrLoadModule('/src/io/rsb.ts');
  const store = await server.ssrLoadModule('/src/core/store.ts');
  const pinsLib = await server.ssrLoadModule('/src/core/env-pins.ts');
  const gpuScenes = await server.ssrLoadModule('/tests/browser/gpu-scene.ts');
  const render = (name, scene, width, height, ev = 0) => {
    const file = join(WORK, `${name}.rsb`);
    const png = join(WORK, `${name}.png`);
    const s = { ...scene, render: { ...scene.render, width, height, exposureEv: ev, pixelFilter: 0 } };
    writeFileSync(file, rsb.writeRsb(s));
    execFileSync(rt, [file, '-o', png, '--samples', String(SAMPLES)], { stdio: 'pipe' });
    return readFileSync(png).toString('base64');
  };

  // The card's own two pin scenes.
  cells.push({ key: 'hot', name: 'A small hot pin on chrome', picture: render('hot', gpuScenes.GPU_CASES.pinHot(), CELL, Math.round(CELL * 0.75), -1.2), width: CELL, height: Math.round(CELL * 0.75) });
  cells.push({ key: 'glossy', name: 'A large soft strip on glossy parts', picture: render('strip', gpuScenes.GPU_CASES.pinStrip(), CELL, Math.round(CELL * 0.75), -0.4), width: CELL, height: Math.round(CELL * 0.75) });

  // A chrome ball, from the project (so that the camera is the project's and Place highlight reads it), with the pins given.
  const ball = (pins, over = {}) => {
    let s = store.createInitialState();
    s = store.reduce(s, { type: 'scene/addPrimitive', kind: 'SPHERE', params: { radius: 40 }, position: [0, 0, 40], name: 'ball', material: 'CHROME' });
    s = store.reduce(s, { type: 'camera/frame' });
    // A long lens, so that the ball fills the frame.
    s = store.reduce(s, { type: 'camera/set', id: s.camera.active, patch: { focalMm: 200 } });
    s = { ...s, environment: { ...s.environment, strength: 0.25, rotationDeg: over.rotationDeg ?? 0, pins } };
    const size = over.size ?? [CELL, CELL];
    const { scene } = rsb.projectScene(s, { width: size[0], height: size[1], maxSamples: 64, maxSeconds: 0, textures: true, programs: true });
    scene.lights = [];
    scene.floor = { mode: 0, z: 0, color: [0, 0, 0] };
    scene.environment = { ...scene.environment, backgroundMode: 1, backgroundColor: [0.035, 0.035, 0.04] };
    return { state: s, scene, size };
  };

  // Place highlight: three clicks on the ball, and a pin at each.
  {
    const clicks = [
      [0.36, 0.4, 3200],
      [0.6, 0.5, 6500],
      [0.48, 0.7, 9500],
    ];
    const first = ball([], { rotationDeg: 30 });
    const cam = first.scene.camera;
    const sub = (a, b) => a.map((v, i) => v - b[i]);
    const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
    const unit = (a) => a.map((v) => v / Math.hypot(...a));
    const forward = unit(sub(cam.target, cam.position));
    const right = unit(cross(forward, cam.up));
    const up = cross(right, forward);
    const centre = [0, 0, 40];
    const R = 40;

    const pins = [];
    const marks = [];
    for (const [fx, fy, k] of clicks) {
      // The camera's ray through the pixel, and the nearer point of the ball.
      const dir = unit(forward.map((v, i) => v + right[i] * (fx - 0.5) * (cam.sensorMm / cam.focalMm) + up[i] * (0.5 - fy) * (cam.sensorMm / cam.focalMm)));
      const oc = sub(cam.position, centre);
      const b = dot(oc, dir);
      const disc = b * b - (dot(oc, oc) - R * R);
      if (disc < 0) throw new Error('the click misses the ball');
      const t = -b - Math.sqrt(disc);
      const point = cam.position.map((v, i) => v + dir[i] * t);
      const normal = unit(sub(point, centre));
      const at = pinsLib.highlightPosition(first.state, point, normal);
      pins.push({ shape: 'D', az: at.az, el: at.el, r: 7, feather: 0.3, stops: 1.5, k });
      marks.push([fx, fy]);
    }
    const placed = ball(pins, { rotationDeg: 30 });
    cells.push({ key: 'place', name: 'Place highlight: each pin goes where its click is reflected (the crosses)', picture: render('place', placed.scene, 2 * CELL, 2 * CELL, -0.6), width: 2 * CELL, height: 2 * CELL, marks });
  }

  // The shapes, one on a ball each.
  const shape = (key, name, pin) => cells.push({ key, name, picture: render(key, ball([pin]).scene, CELL, CELL, -0.8), width: CELL, height: CELL });
  shape('disc-hard', 'Disc, 3°, hard edge', { shape: 'D', az: 35, el: 30, r: 3, feather: 0, stops: 2, k: 6500 });
  shape('disc-soft', 'Disc, 20°, soft edge', { shape: 'D', az: 35, el: 30, r: 20, feather: 0.8, stops: 1, k: 6500 });
  shape('rect-hard', 'Rectangle, 40° × 25°, hard', { shape: 'R', az: 35, el: 30, w: 40, h: 25, feather: 0, stops: 1, k: 5000 });
  shape('strip', 'Strip, 100° × 6°, soft', { shape: 'S', az: 35, el: 30, w: 100, h: 6, feather: 0.5, stops: 1.5, k: 6500 });
} finally {
  await server.close();
}

const img = (c) => {
  const marks = (c.marks ?? []).map(([fx, fy]) => `<i class="x" style="left:${fx * 100}%;top:${fy * 100}%"></i>`).join('');
  return `<figure class="${c.key}"><div class="pic" style="width:${c.width}px;height:${c.height}px"><img src="data:image/png;base64,${c.picture}" width="${c.width}" height="${c.height}">${marks}</div><figcaption>${c.name}</figcaption></figure>`;
};
const by = (k) => cells.find((c) => c.key === k);
const W = 4 * CELL + 3 * 8 + 8;
const html = `<!doctype html><meta charset="utf-8"><style>
body{margin:0;background:#fff;color:#000;font:14px/1.3 system-ui,sans-serif;padding:16px;width:${W}px}
h1{font-size:16px;margin:0 0 4px}p{margin:0 0 12px;color:#444}
.row{display:flex;gap:8px;align-items:flex-start;margin-bottom:6px}
figure{margin:0}figcaption{text-align:left;padding:2px 0 8px;color:#222;font-size:12px;max-width:${CELL}px}
.pic{position:relative}.pic img{display:block}
.x{position:absolute;width:16px;height:16px;margin:-8px 0 0 -8px;pointer-events:none}
.x:before,.x:after{content:"";position:absolute;background:#fff;box-shadow:0 0 0 1px #000}
.x:before{left:7px;top:0;width:2px;height:16px}.x:after{top:7px;left:0;height:2px;width:16px}
.place figcaption{max-width:${2 * CELL}px}
</style>
<h1>Pins of the environment (W1)</h1>
<p>Rendered by the engine at ${SAMPLES} samples. A pin is a light shape painted on the environment and evaluated exactly: as sharp as its edge asks for, however small, and importance sampled.</p>
<div class="row"><div style="width:${2 * CELL + 8}px">
<div class="row">${img(by('hot'))}${img(by('glossy'))}</div>
<div class="row">${img(by('disc-hard'))}${img(by('disc-soft'))}</div>
<div class="row">${img(by('rect-hard'))}${img(by('strip'))}</div>
</div>${img(by('place'))}</div>`;
const browser = await chromium.launch({ executablePath: process.env.REPACKSHOT_CHROMIUM, headless: true });
try {
  const page = await browser.newPage({ viewport: { width: W + 32, height: 1400 } });
  await page.setContent(html);
  mkdirSync(dirname(OUT), { recursive: true });
  await page.locator('body').screenshot({ path: OUT });
  console.log(`wrote ${OUT}`);
} finally {
  await browser.close();
}
