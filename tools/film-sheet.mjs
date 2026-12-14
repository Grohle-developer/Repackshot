#!/usr/bin/env node
// M7: the contact sheet of the thin-film coatings and the optics and electronics presets, rendered by `rt` (the engine):
//   - the top row: a ball (80 mm) of each coated glass and a bare lens element beside them, so that the tint of the reflection and how it
//     moves from the middle of the ball (head on) to its rim (leaning over) show at once;
//   - the second row: the IR-cut glass, the silicon sensor with and without its film, the satin gold and the black materials (flock, black
//     ceramic, dead-front acrylic);
//   - the last row: a lens stack in a flocked tube, seen a little off the axis: three elements, plain on the left and multicoated on the right.
//
//   REPACKSHOT_CHROMIUM=... node tools/film-sheet.mjs [--samples 512] [--out docs/ui/m7-films.png] [--no-film]
//
// --no-film is the control: the same sheet with every film off (the reflections of the coated glass must be the white ones of plain glass).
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
const SAMPLES = Number(opt('samples', '512'));
const EV = Number(opt('ev', '-0.3'));
const OUT = resolve(ROOT, opt('out', 'docs/ui/m7-films.png'));
const NO_FILM = args.includes('--no-film');
const WORK = join(ROOT, 'out', 'm7-films');
mkdirSync(WORK, { recursive: true });
const CELL = 256;
const rt = [process.env.REPACKSHOT_RT, ...['rt.exe', 'rt'].map((n) => join(ROOT, 'engine/target/release', n))].find((f) => f && existsSync(f));
if (!rt) throw new Error('no reference engine: cargo build --release -p rt-cli in engine/');
if (!process.env.REPACKSHOT_CHROMIUM) throw new Error('set REPACKSHOT_CHROMIUM');

const BALLS = ['LENS_ELEMENT', 'GLASS_COATED_MULTI', 'GLASS_COATED_AMBER', 'GLASS_COATED_BLUE', 'GLASS_IRCUT'];
const OTHERS = ['SILICON_SENSOR', 'GOLD_SATIN', 'FLOCK_BLACK', 'CERAMIC_BLACK', 'ACRYLIC_DEADFRONT_BLACK'];

const server = await createServer({ root: ROOT, configFile: false, logLevel: 'error', server: { middlewareMode: true }, appType: 'custom' });
const pictures = {};
const names = {};
try {
  const { materialToRsb, writeRsb, defaultCamera, defaultEnvironment, defaultLight, defaultRender } = await server.ssrLoadModule('/src/io/rsb.ts');
  const { instanceFromPreset } = await server.ssrLoadModule('/src/core/materials.ts');
  const { MATERIAL_PRESETS } = await server.ssrLoadModule('/src/data/materials.ts');
  const { sphere } = await server.ssrLoadModule('/tests/browser/programs-scene.ts');
  const light = (l) => ({ ...defaultLight(), flags: 1, spreadDeg: 180, angleDeg: 0, color: [1, 1, 1], ...l });
  const lights = [
    light({ kind: 0, position: [-260, -240, 300], direction: [0.62, 0.55, -0.55], up: [0, 0, 1], sizeX: 240, sizeY: 170, power: 2.4 }),
    light({ kind: 0, position: [200, -120, 180], direction: [-0.7, 0.35, -0.5], up: [0, 0, 1], sizeX: 70, sizeY: 220, power: 1.4 }),
  ];
  const rsbOf = (inst) => {
    const m = materialToRsb(inst);
    if (NO_FILM) delete m.film;
    return m;
  };
  const mesh = (m, id) => ({ positions: m.positions, normals: m.normals, indices: m.indices, materialId: id });
  const ball = sphere(40);
  const camera = (position, target, focalMm) => ({ ...defaultCamera(), position, target, up: [0, 0, 1], focalMm, sensorMm: 36, fstop: 0, focusDist: 0, ortho: false, orthoWidth: 300 });
  const render = (name, scene) => {
    const file = join(WORK, `${name}.rsb`);
    const png = join(WORK, `${name}.png`);
    writeFileSync(file, writeRsb({ environment: defaultEnvironment(), lights, floor: { mode: 1, z: 0, color: [0.1, 0.1, 0.11] }, bitmaps: [], instances: null, ...scene }));
    execFileSync(rt, [file, '-o', png, '--samples', String(SAMPLES)], { stdio: 'pipe' });
    return readFileSync(png).toString('base64');
  };
  const frame = { ...defaultRender(), width: CELL, height: CELL, seed: 7, pixelFilter: 0, exposureEv: EV };
  const nameOf = (key) => {
    const p = MATERIAL_PRESETS.find((x) => x.key === key);
    names[key] = p.label.en;
  };
  // A ball of a preset, or a flat part (a slab 80 x 60 x 6 mm, tipped towards the camera).
  const ballOf = (key) => {
    nameOf(key);
    return render(`ball-${key}`, { camera: camera([0, -300, 46], [0, 0, 40], 85), materials: [rsbOf(instanceFromPreset('m', key, 100))], meshes: [mesh(ball, 0)], render: frame });
  };
  const slab = (w, d, h) => {
    const p = [];
    const n = [];
    const idx = [];
    const faces = [
      [[0, 0, 1], [[-1, -1, 1], [1, -1, 1], [1, 1, 1], [-1, 1, 1]]],
      [[0, 0, -1], [[-1, 1, -1], [1, 1, -1], [1, -1, -1], [-1, -1, -1]]],
      [[0, -1, 0], [[-1, -1, -1], [1, -1, -1], [1, -1, 1], [-1, -1, 1]]],
      [[0, 1, 0], [[1, 1, -1], [-1, 1, -1], [-1, 1, 1], [1, 1, 1]]],
      [[-1, 0, 0], [[-1, 1, -1], [-1, -1, -1], [-1, -1, 1], [-1, 1, 1]]],
      [[1, 0, 0], [[1, -1, -1], [1, 1, -1], [1, 1, 1], [1, -1, 1]]],
    ];
    for (const [nrm, corners] of faces) {
      const base = p.length / 3;
      for (const c of corners) {
        p.push((c[0] * w) / 2, (c[1] * d) / 2, (c[2] * h) / 2);
        n.push(...nrm);
      }
      idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
    }
    return { positions: p, normals: n, indices: idx };
  };
  const flatOf = (key) => {
    nameOf(key);
    // Tilt the slab towards the camera by 35 degrees about X and lift it.
    const s = slab(90, 70, 6);
    const a = (35 * Math.PI) / 180;
    const [c, si] = [Math.cos(a), Math.sin(a)];
    const rot = (v) => [v[0], v[1] * c - v[2] * si, v[1] * si + v[2] * c + 40];
    const positions = [];
    const normals = [];
    for (let i = 0; i < s.positions.length; i += 3) {
      positions.push(...rot(s.positions.slice(i, i + 3)));
      const r = rot(s.normals.slice(i, i + 3));
      normals.push(r[0], r[1], r[2] - 40);
    }
    return render(`flat-${key}`, { camera: camera([0, -170, 95], [0, 0, 40], 50), materials: [rsbOf(instanceFromPreset('m', key, 100))], meshes: [{ positions, normals, indices: s.indices, materialId: 0 }], render: frame });
  };
  for (const key of BALLS) pictures[key] = ballOf(key);
  for (const key of OTHERS) pictures[key] = key === 'GOLD_SATIN' || key === 'FLOCK_BLACK' || key === 'CERAMIC_BLACK' ? ballOf(key) : flatOf(key);
  // The sensor without its film, for comparison.
  {
    const inst = instanceFromPreset('m', 'SILICON_SENSOR', 100);
    inst.params = { ...inst.params, coating: 'NONE' };
    names.SENSOR_BARE = 'Silicon sensor, no film';
    const s = slab(90, 70, 6);
    const a = (35 * Math.PI) / 180;
    const [c, si] = [Math.cos(a), Math.sin(a)];
    const rot = (v) => [v[0], v[1] * c - v[2] * si, v[1] * si + v[2] * c + 40];
    const positions = [];
    const normals = [];
    for (let i = 0; i < s.positions.length; i += 3) {
      positions.push(...rot(s.positions.slice(i, i + 3)));
      const r = rot(s.normals.slice(i, i + 3));
      normals.push(r[0], r[1], r[2] - 40);
    }
    pictures.SENSOR_BARE = render('flat-SENSOR_BARE', { camera: camera([0, -170, 95], [0, 0, 40], 50), materials: [materialToRsb(inst)], meshes: [{ positions, normals, indices: s.indices, materialId: 0 }], render: frame });
  }
  // The lens stack: a flocked tube along Y (open towards the camera), with three elements (flattened balls) inside.
  const tube = (r0, r1, y0, y1, seg = 96) => {
    const p = [];
    const n = [];
    const idx = [];
    const ring = (r, y, nz) => {
      for (let k = 0; k <= seg; k++) {
        const a = (k / seg) * 2 * Math.PI;
        p.push(r * Math.cos(a), y, 40 + r * Math.sin(a));
        n.push(nz * Math.cos(a), 0, nz * Math.sin(a));
      }
    };
    // Outer wall, inner wall (normals inwards).
    ring(r1, y0, 1);
    ring(r1, y1, 1);
    ring(r0, y0, -1);
    ring(r0, y1, -1);
    const strip = (a, b, flip) => {
      for (let k = 0; k < seg; k++) {
        const i = a + k;
        const j = b + k;
        if (flip) idx.push(i, j + 1, i + 1, i, j, j + 1);
        else idx.push(i, i + 1, j + 1, i, j + 1, j);
      }
    };
    const w = seg + 1;
    strip(0, w, false);
    strip(2 * w, 3 * w, true);
    return { positions: p, normals: n, indices: idx };
  };
  const element = (cy, rad, squash) => {
    const b = sphere(1);
    const positions = [];
    const normals = [];
    for (let i = 0; i < b.positions.length; i += 3) {
      const [x, y, z] = [b.positions[i], b.positions[i + 1], b.positions[i + 2] - 1];
      positions.push(rad * x, cy + rad * squash * z, 40 + rad * y);
      const nx = b.normals[i];
      const ny = b.normals[i + 1];
      const nz = b.normals[i + 2];
      const q = Math.hypot(nx, ny, nz / squash);
      normals.push(nx / q, nz / squash / q, ny / q);
    }
    return { positions, normals, indices: b.indices };
  };
  const stack = (coated) => {
    const keys = coated ? ['GLASS_COATED_MULTI', 'GLASS_COATED_AMBER', 'GLASS_COATED_BLUE'] : ['LENS_ELEMENT', 'LENS_ELEMENT', 'LENS_ELEMENT'];
    const mats = [materialToRsb(instanceFromPreset('m', 'FLOCK_BLACK', 100)), ...keys.map((k) => rsbOf(instanceFromPreset('m', k, 100)))];
    if (coated) for (const m of mats.slice(1)) m.ior = 1.65;
    const parts = [{ ...tube(36, 40, 0, 150), materialId: 0 }, ...[30, 75, 120].map((y, i) => ({ ...element(y, 33, 0.7), materialId: i + 1 }))];
    return render(coated ? 'stack-coated' : 'stack-plain', {
      camera: camera([55, -330, 82], [0, 60, 40], 70),
      materials: mats,
      meshes: parts,
      render: { ...frame, width: 2 * CELL, height: CELL },
    });
  };
  names.STACK_PLAIN = 'Lens stack, uncoated elements';
  names.STACK_COATED = 'Lens stack, multicoated elements';
  pictures.STACK_PLAIN = stack(false);
  pictures.STACK_COATED = stack(true);
} finally {
  await server.close();
}

const cell = (key, width = CELL) => `<figure><img src="data:image/png;base64,${pictures[key]}" width="${width}" height="${CELL}"><figcaption>${names[key]}</figcaption></figure>`;
const row = (tag, keys) => `<div class="row"><span class="tag">${tag}</span>${keys.map((k) => cell(k, k.startsWith('STACK') ? 2 * CELL : CELL)).join('')}</div>`;
const W = 5 * CELL + 5 * 8 + 90;
const html = `<!doctype html><meta charset="utf-8"><style>
body{margin:0;background:#fff;color:#000;font:14px/1.3 system-ui,sans-serif;padding:16px;width:${W}px}
h1{font-size:16px;margin:0 0 4px}p{margin:0 0 12px;color:#444}
.row{display:flex;gap:8px;align-items:flex-start;margin-bottom:2px}.tag{width:82px;line-height:1.2;font-weight:600;padding-top:8px;flex:none}
figure{margin:0}figcaption{text-align:center;padding:2px 0 8px;color:#222;font-size:12px}.gap{height:10px}
</style>
<h1>Thin-film coatings and the materials of optics and electronics${NO_FILM ? ' (control: no film)' : ''} (M7)</h1>
<p>Rendered by the engine at ${SAMPLES} samples, ${EV} EV, over a dark floor under a soft box and a strip. In a ball the middle is looked at head on and the rim leaning over: the reflections of the lights take the tint of the film, and it changes with the angle.</p>
${row('Glass', BALLS)}<div class="gap"></div>${row('Others', ['SILICON_SENSOR', 'SENSOR_BARE', 'GOLD_SATIN', 'FLOCK_BLACK', 'CERAMIC_BLACK'])}<div class="gap"></div>${row('Lens stack', ['STACK_PLAIN', 'STACK_COATED'])}`;
const browser = await chromium.launch({ executablePath: process.env.REPACKSHOT_CHROMIUM, headless: true });
try {
  const page = await browser.newPage({ viewport: { width: W + 32, height: 1100 } });
  await page.setContent(html);
  mkdirSync(dirname(OUT), { recursive: true });
  await page.locator('body').screenshot({ path: OUT });
  console.log(`wrote ${OUT}`);
} finally {
  await browser.close();
}
