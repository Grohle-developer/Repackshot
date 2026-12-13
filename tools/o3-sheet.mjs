#!/usr/bin/env node
// O3: the capture of the veiling glare, before and after (docs/ui/o3-veiling-glare.png): a dark product with a bright window
// behind it, seen through a traced lens (a double Gauss with uncoated glass), rendered by `rt` (the engine) to a linear 32-bit
// TIFF; the left half is that image through the filmic curve as it is, the right half is the same image through the
// application's own veil (core/image-finish.ts, from the lens's coating, core/veiling-glare.ts) and the same curve.
// The veil is made by the application, as in every render and in the Full view; `rt` does not apply the image adjustments.
//
//   node tools/o3-sheet.mjs [--samples 192] [--out docs/ui/o3-veiling-glare.png] [--coating none]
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
const OUT = resolve(ROOT, opt('out', 'docs/ui/o3-veiling-glare.png'));
const W = 640;
const H = 360;
const WORK = join(ROOT, 'out', 'o3-sheet');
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
  const { veilFraction } = await server.ssrLoadModule('/src/core/veiling-glare.ts');
  const { finishLinear, finishOf } = await server.ssrLoadModule('/src/core/image-finish.ts');
  const { exactPixel, toneCurve } = await server.ssrLoadModule('/src/render/tonemap.ts');
  const { createInitialState } = await server.ssrLoadModule('/src/core/store.ts');
  const { box } = await server.ssrLoadModule('/tests/browser/programs-scene.ts');

  const traced = { ...newTracedLens('double_gauss_normal'), coating: COATING };
  const optics = normalizeOptics({ traced });
  const m = box([-48, -34, 0], [48, 34, 120]);
  const material = instanceFromPreset('m', 'ACRYLIC_BLACK', 100);
  material.params = { ...material.params, roughness: 0.45 };
  const light = (l) => ({ ...defaultLight(), flags: 0, spreadDeg: 180, angleDeg: 0, color: [1, 1, 1], ...l });
  const camera = { ...defaultCamera(), position: [60, -520, 85], target: [0, 0, 62], up: [0, 0, 1], focalMm: 50, sensorMm: 36, fstop: 8, focusDist: 0, ortho: false, orthoWidth: 300 };
  const scene = {
    camera: { ...camera, lens: lensToRsb(optics, W, H) },
    materials: [materialToRsb(material)],
    meshes: [{ positions: new Float32Array(m.p.flat()), normals: new Float32Array(m.n.flat()), indices: new Uint32Array(m.i.flat()), materialId: 0 }],
    instances: null,
    lights: [
      // The window: a large rectangle behind the product that the camera sees (flag 2), facing it.
      light({ kind: 0, flags: 2, position: [0, 300, 105], direction: [0, -1, 0], up: [0, 0, 1], sizeX: 300, sizeY: 170, power: Number(opt("window", "1.2")) }),
      // A weak key from the front, so the product's face is dark but not black.
      light({ kind: 0, position: [-300, -260, 260], direction: [0.7, 0.55, -0.45], up: [0, 0, 1], sizeX: 200, sizeY: 140, power: 0.5 }),
    ],
    environment: { ...defaultEnvironment(), backgroundMode: 1, backgroundColor: [0.004, 0.004, 0.005] },
    floor: { mode: 1, z: 0, color: [0.05, 0.05, 0.05] },
    render: { ...defaultRender(), width: W, height: H, seed: 11, pixelFilter: 3, exposureEv: 0 },
    bitmaps: [],
  };
  const file = join(WORK, 'scene.rsb');
  const tif = join(WORK, 'scene.tif');
  writeFileSync(file, writeRsb(scene));
  execFileSync(rt, [file, '-o', tif, '--format', 'tiff', '--bits', '32', '--samples', String(SAMPLES)], { stdio: 'pipe' });
  const t = readTiff(tif);
  if (t.width !== W || t.height !== H) throw new Error(`rt wrote ${t.width}x${t.height}`);
  const n = t.channels;
  const rgba = new Float32Array(W * H * 4);
  for (let p = 0; p < W * H; p++) rgba.set([t.data[p * n], t.data[p * n + 1], t.data[p * n + 2], 1], p * 4);

  const state = createInitialState();
  const f = veilFraction(traced);
  const settings = finishOf(state.image, f);
  const after = finishLinear(rgba, W, H, 1, settings);
  // The exposure keeps the window under the curve's shoulder and the product face visible.
  const EV = Number(opt('ev', '-2'));
  const gain = 2 ** EV;
  const curve = toneCurve(1);
  const bytes = (img) => {
    const out = new Uint8Array(W * H * 3);
    for (let p = 0; p < W * H; p++) exactPixel(img[p * 4], img[p * 4 + 1], img[p * 4 + 2], gain, curve, out, p * 3);
    return out;
  };
  const left = bytes(rgba);
  const right = bytes(after);
  const GAP = 6;
  const sheet = new Uint8Array((2 * W + GAP) * H * 3).fill(255);
  for (let y = 0; y < H; y++) {
    sheet.set(left.subarray(y * W * 3, (y + 1) * W * 3), y * (2 * W + GAP) * 3);
    sheet.set(right.subarray(y * W * 3, (y + 1) * W * 3), (y * (2 * W + GAP) + W + GAP) * 3);
  }
  // What the veil did to the product's face and to the window, linear, for the report.
  const probe = (img, x, y) => [0, 1, 2].map((c) => img[(y * W + x) * 4 + c]);
  result = { f, sheet, width: 2 * W + GAP, face: [probe(rgba, 300, 250), probe(after, 300, 250)], window: [probe(rgba, 300, 40), probe(after, 300, 40)], floor: [probe(rgba, 80, 340), probe(after, 80, 340)] };
} finally {
  await server.close();
}
mkdirSync(dirname(OUT), { recursive: true });
writeFileSync(OUT, png(result.width, H, result.sheet));
const r = (v) => v.map((x) => x.toFixed(4)).join(' ');
console.log(`veil fraction ${(result.f * 100).toFixed(2)} % (coating ${COATING}, ${SAMPLES} spp, ${EV_TEXT()})`);
console.log(`product face  before ${r(result.face[0])}  after ${r(result.face[1])}`);
console.log(`window        before ${r(result.window[0])}  after ${r(result.window[1])}`);
console.log(`floor         before ${r(result.floor[0])}  after ${r(result.floor[1])}`);
console.log(`wrote ${OUT}`);

function EV_TEXT() {
  return `${opt('ev', '-2')} EV`;
}
