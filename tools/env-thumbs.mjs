#!/usr/bin/env node
// The environment thumbnails (W2): every recipe of the library (src/data/environments.ts) on a chrome ball and a grey ball,
// lit only by the recipe's panorama, rendered by our own engine. The scene is built with the application's own code
// (tests/env-thumb-scene.ts, in Node through vitest) and rendered with the native `rt` at 256 x 256, 128 samples,
// denoised, seed 1, exposed by an incident meter reading of the panorama (core/env-recipes.ts `incidentExposure`).
//
//   node tools/env-thumbs.mjs [--keys STUDIO_THREE_POINT,SKY_BLUE_HOUR] [--no-render]
//
// Writes public/thumbs/environments/<key>.png (the pixels `rt` wrote, re-encoded without loss) and
// public/thumbs/environments/manifest.json: per recipe the sha-256 of its data, of its map (at 256 wide, each value
// quantised to 1/64 of a stop), of the RSB and of the PNG. tests/w2-environments.test.ts checks that the code still
// builds the same recipes and maps and that the PNGs are those: a recipe or a builder that changes without this tool
// run again fails it. `--no-render` re-encodes the PNGs `rt` left in out/env-thumbs/ without rendering again.
//
// `rt`: REPACK_RT, else engine/target/release/rt, else /home/user/bin/rt.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { decodePng, encodePng, sha } from './png-util.mjs';
import { findRt, render, run } from './rt-batch.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const KEYS = opt('keys', '');
const NO_RENDER = args.includes('--no-render');
const WORK = join(ROOT, 'out', 'env-thumbs');
const PUBLIC = join(ROOT, 'public', 'thumbs', 'environments');
const MANIFEST = join(PUBLIC, 'manifest.json');

const rt = NO_RENDER ? null : findRt(ROOT);
mkdirSync(WORK, { recursive: true });
mkdirSync(PUBLIC, { recursive: true });
// vitest by node, not `npx`: Windows does not spawn a .cmd without a shell.
run(process.execPath, [join(ROOT, 'node_modules', 'vitest', 'vitest.mjs'), 'run', 'tests/env-thumbs-dump.test.ts'], {
  cwd: ROOT,
  quiet: true,
  env: { REPACKSHOT_ENV_THUMBS_DIR: WORK, ...(KEYS ? { REPACKSHOT_ENV_THUMBS_KEYS: KEYS } : {}) },
});
const plan = JSON.parse(readFileSync(join(WORK, 'scenes.json'), 'utf8'));
const manifest = existsSync(MANIFEST) ? JSON.parse(readFileSync(MANIFEST, 'utf8')) : { recipes: {} };
let total = 0;
for (const s of plan.scenes) {
  const png = join(WORK, `${s.key.toLowerCase()}.png`);
  const seconds = NO_RENDER ? 0 : render(rt, join(WORK, s.file), png);
  total += seconds;
  const img = decodePng(readFileSync(png));
  const bytes = encodePng(img.width, img.height, img.rgba);
  writeFileSync(join(PUBLIC, `${s.key.toLowerCase()}.png`), bytes);
  manifest.recipes[s.key] = { recipe: s.recipe, map: s.map, exposureEv: s.exposureEv, rsb: s.sha256, png: sha(bytes) };
  console.log(`${s.key.padEnd(38)} ${String(s.exposureEv).padStart(6)} EV  ${seconds.toFixed(1)} s`);
}
const sorted = Object.fromEntries(Object.keys(manifest.recipes).sort().map((k) => [k, manifest.recipes[k]]));
writeFileSync(MANIFEST, JSON.stringify({ size: `${plan.width}x${plan.height}`, spp: plan.spp, seed: plan.seed, denoise: true, recipes: sorted }, null, 1) + '\n');
console.log(`${plan.scenes.length} thumbnails in ${total.toFixed(0)} s of rendering; wrote ${MANIFEST}`);
