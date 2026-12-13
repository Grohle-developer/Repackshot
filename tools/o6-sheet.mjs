#!/usr/bin/env node
// O6: the capture of the lens effects, before and after (docs/ui/o6-lens-effects.png): a dark product in front of a bright
// window with a small, very bright light in frame, seen through a traced lens (a double Gauss with uncoated glass, a six-blade
// iris at f/11), rendered by `rt` (the engine) to a linear 32-bit TIFF; the left half is that image through the filmic curve as it
// is, the right half the same image through the application's own lens effects (core/finish-project.ts: ghosts, the star, bloom,
// halation, dust and scratches, on the linear image) and the same curve. The effects are made by the application, as in every
// render and in the Full view; `rt` does not apply the image adjustments.
//
//   node tools/o6-sheet.mjs [--samples 192] [--out docs/ui/o6-lens-effects.png] [--coating none] [--only star|ghosts|bloom|halation|dust]
//
// Needs `rt` (cargo build --release -p rt-cli in engine/). The PNG is written here (no browser needed).

import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';
import { createServer } from 'vite';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const SAMPLES = Number(opt('samples', '192'));
const COATING = opt('coating', 'none');
const OUT = resolve(ROOT, opt('out', 'docs/ui/o6-lens-effects.png'));
const W = Number(opt('width', '480'));
const H = Math.round((W * 9) / 16);
const WORK = join(ROOT, 'out', 'o6-sheet');
mkdirSync(WORK, { recursive: true });
const rt = [process.env.REPACKSHOT_RT, ...['rt.exe', 'rt'].map((n) => join(ROOT, 'engine/target/release', n))].find((f) => f && existsSync(f));
if (!rt) throw new Error('no reference engine: cargo build --release -p rt-cli in engine/');

/** The linear 32-bit TIFF `rt` writes: width, height and the floats. */
function readTiff(path) {
  const b = readFileSync(path);
  const at = b.readUInt32LE(4);
  const size = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8 };
  const tags = {};
  for (let i = 0; i < b.readUInt16LE(at); i++) {
    const e = at + 2 + i * 12;
    const [type, n] = [b.readUInt16LE(e + 2), b.readUInt32LE(e + 4)];
    const from = size[type] * n > 4 ? b.readUInt32LE(e + 8) : e + 8;
    tags[b.readUInt16LE(e)] = Array.from({ length: n }, (_, k) => (type === 3 ? b.readUInt16LE(from + 2 * k) : type === 4 ? b.readUInt32LE(from + 4 * k) : 0));
  }
  const all = Buffer.concat(tags[273].map((o, i) => b.subarray(o, o + tags[279][i])));
  const data = new Float32Array(all.length / 4);
  for (let i = 0; i < data.length; i++) data[i] = all.readFloatLE(i * 4);
  return { width: tags[256][0], height: tags[257][0], channels: tags[277][0], data };
}

/** A PNG of 8-bit RGB. */
function png(width, height, rgb) {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (buf) => {
    let c = 0xffffffff;
    for (const x of buf) c = crcTable[(c ^ x) & 255] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type, data) => {
    const out = Buffer.alloc(12 + data.length);
    out.writeUInt32BE(data.length, 0);
    out.write(type, 4, 'latin1');
    data.copy(out, 8);
    out.writeUInt32BE(crc(out.subarray(4, 8 + data.length)), 8 + data.length);
    return out;
  };
  const raw = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (width * 3 + 1)] = 0;
    Buffer.from(rgb.buffer, rgb.byteOffset + y * width * 3, width * 3).copy(raw, y * (width * 3 + 1) + 1);
  }
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0);
  head.writeUInt32BE(height, 4);
  head.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

const server = await createServer({ root: ROOT, configFile: false, logLevel: 'error', server: { middlewareMode: true }, appType: 'custom' });
let result;
try {
  const rsb = await server.ssrLoadModule('/src/io/rsb.ts');
  const { materialToRsb, writeRsb, defaultCamera, defaultEnvironment, defaultLight, defaultRender, lensToRsb } = rsb;
  const { instanceFromPreset } = await server.ssrLoadModule('/src/core/materials.ts');
  const { normalizeOptics } = await server.ssrLoadModule('/src/core/optics.ts');
  const { newTracedLens } = await server.ssrLoadModule('/src/core/traced-lens.ts');
  const { finishLinear } = await server.ssrLoadModule('/src/core/image-finish.ts');
  const { finishOfProject, lensFxOfProject } = await server.ssrLoadModule('/src/core/finish-project.ts');
  const { exactPixel, toneCurve } = await server.ssrLoadModule('/src/render/tonemap.ts');
  const { createInitialState } = await server.ssrLoadModule('/src/core/store.ts');
  const { activeCamera } = await server.ssrLoadModule('/src/core/camera.ts');
  const { box } = await server.ssrLoadModule('/tests/browser/programs-scene.ts');

  const FSTOP = Number(opt('fstop', '16'));
  const all = { ghosts: 1, star: 1, bloom: 0.6, halation: 0.8, dust: 1, scratches: 1, seed: 11 };
  const none = { ghosts: 0, star: 0, bloom: 0, halation: 0, dust: 0, scratches: 0, seed: 11 };
  // The veil of O3 is off here: the panels show the O6 effects alone.
  const tracedOf = (coating) => ({ ...newTracedLens('double_gauss_normal'), coating, glare: 0 });
  const m = box([-48, -34, 0], [48, 34, 120]);
  const material = instanceFromPreset('m', 'ACRYLIC_BLACK', 100);
  material.params = { ...material.params, roughness: 0.45 };
  const light = (l) => ({ ...defaultLight(), flags: 0, spreadDeg: 180, angleDeg: 0, color: [1, 1, 1], ...l });
  const camera = { ...defaultCamera(), position: [60, -520, 85], target: [0, 0, 62], up: [0, 0, 1], focalMm: 50, sensorMm: 36, fstop: FSTOP, focusDist: 0, ortho: false, orthoWidth: 300 };
  /** The scene rendered by `rt` with a lamp of power `lamp`: 0.3 is about 1200 times white, 30 a sun, about 100 000. */
  const renderScene = (lamp, name) => {
    const optics = normalizeOptics({ traced: tracedOf(COATING), blades: 6, roundness: 0, effects: all });
    const scene = {
      camera: { ...camera, lens: lensToRsb(optics, W, H) },
      materials: [materialToRsb(material)],
      meshes: [{ positions: new Float32Array(m.p.flat()), normals: new Float32Array(m.n.flat()), indices: new Uint32Array(m.i.flat()), materialId: 0 }],
      instances: null,
      lights: [
        // The window: a large rectangle behind the product that the camera sees (flag 2), facing it.
        light({ kind: 0, flags: 2, position: [0, 300, 105], direction: [0, -1, 0], up: [0, 0, 1], sizeX: 300, sizeY: 170, power: Number(opt('window', '0.3')) }),
        // The bright light: a small rectangle in front of the window, seen by the camera, far brighter than white.
        light({ kind: 0, flags: 2, position: [120, 290, 150], direction: [0, -1, 0], up: [0, 0, 1], sizeX: 10, sizeY: 10, power: lamp }),
        // A weak key from the front, so the product's face is dark but not black.
        light({ kind: 0, position: [-300, -260, 260], direction: [0.7, 0.55, -0.45], up: [0, 0, 1], sizeX: 200, sizeY: 140, power: 0.5 }),
      ],
      environment: { ...defaultEnvironment(), backgroundMode: 1, backgroundColor: [0.004, 0.004, 0.005] },
      floor: { mode: 1, z: 0, color: [0.05, 0.05, 0.05] },
      render: { ...defaultRender(), width: W, height: H, seed: 11, pixelFilter: 3, exposureEv: 0 },
      bitmaps: [],
    };
    const file = join(WORK, `${name}.rsb`);
    const tif = join(WORK, `${name}.tif`);
    writeFileSync(file, writeRsb(scene));
    execFileSync(rt, [file, '-o', tif, '--format', 'tiff', '--bits', '32', '--samples', String(SAMPLES)], { stdio: 'pipe' });
    const t = readTiff(tif);
    if (t.width !== W || t.height !== H) throw new Error(`rt wrote ${t.width}x${t.height}`);
    const rgba = new Float32Array(W * H * 4);
    for (let p = 0; p < W * H; p++) rgba.set([t.data[p * t.channels], t.data[p * t.channels + 1], t.data[p * t.channels + 2], 1], p * 4);
    return rgba;
  };
  const A = renderScene(Number(opt('lamp', '0.3')), 'lamp');
  const B = renderScene(Number(opt('sun', '30')), 'sun');

  const s0 = createInitialState();
  const cam = activeCamera(s0);
  // The image adjustments (the glow of a new project among them) are off: only the lens effects are in the panels.
  const image = { ...s0.image, bloom: 0, sharpen: 0, saturation: 0, contrast: 0, vignette: 0 };
  const stateOf = (effects, coating) => ({ ...s0, image, camera: { ...s0.camera, cameras: { ...s0.camera.cameras, [s0.camera.active]: { ...cam, fstop: FSTOP, focalMm: 50, optics: normalizeOptics({ traced: tracedOf(coating), blades: 6, roundness: 0, effects }) } } } });
  const EV = Number(opt('ev', '-0.5'));
  const gain = 2 ** EV;
  const curve = toneCurve(1);
  const bytes = (img) => {
    const out = new Uint8Array(W * H * 3);
    for (let p = 0; p < W * H; p++) exactPixel(img[p * 4], img[p * 4 + 1], img[p * 4 + 2], gain, curve, out, p * 3);
    return out;
  };
  // [name, the render, the effects, the lens's coating]. Row 1: the render, then each effect alone; row 2: the rest and all of
  // them; row 3: the same scene with a sun for a lamp (the bytes of the same render, the lens first uncoated, then single-layer
  // and multi-layer coated: ghosts only), and a 4x crop of the scratches.
  // The seed for the scratches' panels: of the first 80, the one whose scratches fall on the bright window and take most light
  // (a scratch over a dark wall shows nothing, so a seed that puts them there would make a poor picture, not a different effect).
  let scratchSeed = 11;
  let scratchLoss = -1;
  for (let seed = 1; seed <= 80; seed++) {
    const img = finishLinear(A, W, H, 1, finishOfProject(stateOf({ ...none, scratches: 1, seed }, 'none')));
    let loss = 0;
    for (let p = 0; p < W * H; p++) loss += A[p * 4 + 1] - img[p * 4 + 1];
    if (loss > scratchLoss) {
      scratchLoss = loss;
      scratchSeed = seed;
    }
  }
  const PANELS = [
    ['before', A, none, 'none'],
    ['ghosts, uncoated', A, { ...none, ghosts: all.ghosts }, 'none'],
    ['star', A, { ...none, star: all.star }, 'none'],
    ['bloom', A, { ...none, bloom: all.bloom }, 'none'],
    ['halation', A, { ...none, halation: all.halation }, 'none'],
    ['dust', A, { ...none, dust: all.dust }, 'none'],
    ['scratches', A, { ...none, scratches: all.scratches, seed: scratchSeed }, 'none'],
    ['all', A, all, 'none'],
    ['sun, before', B, none, 'none'],
    ['sun, ghosts single-layer', B, { ...none, ghosts: 4 }, 'single'],
    ['sun, ghosts multi-layer', B, { ...none, ghosts: 4 }, 'multi'],
    ['scratches, 4x crop', A, { ...none, scratches: all.scratches, seed: scratchSeed }, 'none'],
  ];
  const COLS = 4;
  const ROWS = Math.ceil(PANELS.length / COLS);
  const GAP = 6;
  const SW = COLS * W + (COLS - 1) * GAP;
  const SH = ROWS * H + (ROWS - 1) * GAP;
  const sheet = new Uint8Array(SW * SH * 3).fill(255);
  const stats = [];
  const total = (img) => {
    const t = [0, 0, 0];
    for (let p = 0; p < W * H; p++) for (let c = 0; c < 3; c++) t[c] += img[p * 4 + c];
    return t;
  };
  PANELS.forEach(([name, src, effects, coating], k) => {
    const settings = finishOfProject(stateOf(effects, coating));
    const t0 = performance.now();
    const img = settings ? finishLinear(src, W, H, 1, settings) : src;
    const ms = performance.now() - t0;
    let px = bytes(img);
    if (name.endsWith('crop')) {
      // The crop of a quarter of the picture's width where the scratches took the most light, magnified 4 times, pixels as they are.
      const cw = W / 4;
      const ch = Math.floor(H / 4);
      let best = [0, 0];
      let bestLoss = -1;
      for (let y0 = 0; y0 + ch <= H; y0 += 4) for (let x0 = 0; x0 + cw <= W; x0 += 4) {
        let loss = 0;
        for (let y = y0; y < y0 + ch; y += 2) for (let x = x0; x < x0 + cw; x += 2) loss += src[(y * W + x) * 4 + 1] - img[(y * W + x) * 4 + 1];
        if (loss > bestLoss) {
          bestLoss = loss;
          best = [x0, y0];
        }
      }
      const zoomed = new Uint8Array(W * H * 3).fill(0);
      for (let y = 0; y < ch * 4; y++) for (let x = 0; x < W; x++) zoomed.set(px.subarray(((best[1] + Math.floor(y / 4)) * W + best[0] + Math.floor(x / 4)) * 3, ((best[1] + Math.floor(y / 4)) * W + best[0] + Math.floor(x / 4)) * 3 + 3), (y * W + x) * 3);
      px = zoomed;
      stats.push(`crop at ${best.join(',')} of ${W} x ${H}`);
    }
    const ox = (k % COLS) * (W + GAP);
    const oy = Math.floor(k / COLS) * (H + GAP);
    for (let y = 0; y < H; y++) sheet.set(px.subarray(y * W * 3, (y + 1) * W * 3), ((oy + y) * SW + ox) * 3);
    const tt = total(img);
    const base = total(src);
    stats.push(`${name.padEnd(26)} ${ms.toFixed(0).padStart(4)} ms  light ${tt.map((v, c) => (v / base[c]).toFixed(4)).join(' ')} of the render's`);
  });
  stats.push(`scratch seed ${scratchSeed}`);
  const plan = lensFxOfProject(stateOf(all, 'none'));
  result = { sheet, width: SW, height: SH, stats, ghosts: plan?.ghosts?.list.length ?? 0 };
} finally {
  await server.close();
}
mkdirSync(dirname(OUT), { recursive: true });
writeFileSync(OUT, png(result.width, result.height, result.sheet));
console.log(`coating ${COATING}, ${SAMPLES} spp, ${opt('ev', '-0.5')} EV, panels ${W} x ${H}, f/${opt('fstop', '16')}, ${result.ghosts} ghosts`);
for (const l of result.stats) console.log(l);
console.log(`wrote ${OUT}`);
