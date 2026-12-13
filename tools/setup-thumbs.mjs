#!/usr/bin/env node
// The light-setup thumbnails (L6): every setup of the catalogue, the 16 sets and the 72 before them, rendered by our
// own engine on the object it is meant for (`LightSetup.hero`; the setups before L6 on the hero of their style:
// tests/set-heroes.ts), the scene built with the application's own code (the rig, the set's decoration, core/rig.ts →
// io/rsb.ts, in Node through vitest), rendered with the native `rt` at 256 × 256, 96 samples, denoised, seed 1.
//
//   node tools/setup-thumbs.mjs [--keys STRIP_EDGE,REMBRANDT] [--no-render]
//
// Writes public/thumbs/setups/thumb_<key>.png (the pixels `rt` wrote, re-encoded without loss: `rt` stores its PNG
// uncompressed, 197 kB at 256 × 256, and the repository keeps about 23 kB) and setup_<key>.png (64 × 64, the box
// average of it), and public/thumbs/setups/manifest.json: per setup the sha-256 of its RSB and of its thumb_ PNG
// (tests/sets.test.ts checks that the code still builds the same scenes and that the PNGs are those). Deterministic:
// the same code and the same engine give the same pixels, with any number of threads, and the encoder below the same
// bytes for them. `--no-render` re-encodes the PNGs `rt` left in out/setup-thumbs/ without rendering again.
//
// `rt`: REPACK_RT, else engine/target/release/rt, else /home/user/bin/rt.

import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { decodePng, encodePng, sha } from './png-util.mjs';
import { dumpScenes, findRt, render } from './rt-batch.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const KEYS = opt('keys', '');
const NO_RENDER = args.includes('--no-render');
const WORK = join(ROOT, 'out', 'setup-thumbs');
const PUBLIC = join(ROOT, 'public', 'thumbs', 'setups');
const MANIFEST = join(PUBLIC, 'manifest.json');
const SMALL = 64;

/** The box average of an image down to `size` × `size` (its sides a multiple of it). */
function shrink(img, size) {
  const k = img.width / size;
  const out = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++)
      for (let c = 0; c < 4; c++) {
        let sum = 0;
        for (let j = 0; j < k; j++) for (let i = 0; i < k; i++) sum += img.rgba[((y * k + j) * img.width + (x * k + i)) * 4 + c];
        out[(y * size + x) * 4 + c] = Math.round(sum / (k * k));
      }
  return out;
}

const rt = NO_RENDER ? null : findRt(ROOT);
mkdirSync(WORK, { recursive: true });
mkdirSync(PUBLIC, { recursive: true });
const plan = dumpScenes(ROOT, WORK, 'THUMBS', KEYS ? { REPACKSHOT_THUMBS_KEYS: KEYS } : {});
const manifest = existsSync(MANIFEST) ? JSON.parse(readFileSync(MANIFEST, 'utf8')) : { scenes: {} };
let total = 0;
for (const s of plan.scenes) {
  const key = s.setup.toLowerCase();
  const png = join(WORK, `${key}.png`);
  const seconds = NO_RENDER ? 0 : render(rt, join(WORK, s.file), png);
  total += seconds;
  const img = decodePng(readFileSync(png));
  const bytes = encodePng(img.width, img.height, img.rgba);
  writeFileSync(join(PUBLIC, `thumb_${key}.png`), bytes);
  writeFileSync(join(PUBLIC, `setup_${key}.png`), encodePng(SMALL, SMALL, shrink(img, SMALL)));
  manifest.scenes[s.setup] = { hero: s.hero, rsb: s.sha256, png: sha(bytes) };
  console.log(`${s.setup.padEnd(18)} ${s.hero.padEnd(8)} ${seconds.toFixed(1)} s`);
}
const sorted = Object.fromEntries(Object.keys(manifest.scenes).sort().map((k) => [k, manifest.scenes[k]]));
writeFileSync(MANIFEST, JSON.stringify({ size: `${plan.width}x${plan.height}`, spp: plan.spp, seed: plan.seed, denoise: true, scenes: sorted }, null, 1) + '\n');
console.log(`${plan.scenes.length} thumbnails in ${total.toFixed(0)} s of rendering; wrote ${MANIFEST}`);
