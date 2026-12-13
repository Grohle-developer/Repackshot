#!/usr/bin/env node
// The interiors contact sheet of the CI (K7): the procedural example room of K2 (no download, so the CI is offline-capable)
// written with the application's own code (tests/k7-interiors-dump.test.ts, run by vitest) and rendered with the native `rt`
// at 640 x 400, 64 spp, seed 1, denoised. The render is checked against tests/fixtures/interiors-pins.json: the RSB's
// sha-256 (the same pin tests/k7-interiors.test.ts holds), the number of rays the engine traced (its render statistics)
// and the sha-256 of the PNG. The engine is deterministic, so all three hold on any machine and with any number of threads;
// a change of the room, of the scene type or of the engine that moves a pixel fails here and says which pin moved.
//
//   node tools/interiors-sheet.mjs [--out out] [--update]
//
// Writes <out>/interiors-sheet/example-room.rsb, .png, stats.json. `--update` writes the new pins instead of checking them
// (after a change of the room that is meant: say so in the PR).

import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { dumpRsb, findRt, run } from './rt-batch.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const OUT = resolve(ROOT, opt('out', 'out'));
const DIR = join(OUT, 'interiors-sheet');
const PINS = join(ROOT, 'tests', 'fixtures', 'interiors-pins.json');

mkdirSync(DIR, { recursive: true });
const rt = findRt(ROOT);
const dump = dumpRsb(ROOT, DIR);
const scene = dump.scenes[0];
const png = join(DIR, 'example-room.png');
const log = run(rt, [join(DIR, scene.file), '-o', png, '--denoise'], { quiet: true });
const rays = Number(/rendered \d+ spp, (\d+) rays/.exec(log)?.[1]);
if (!Number.isFinite(rays)) throw new Error(`no ray count in rt's output:\n${log}`);
const got = {
  width: scene.width,
  height: scene.height,
  spp: scene.spp,
  rsbSha256: scene.sha256,
  rays,
  pngSha256: createHash('sha256').update(readFileSync(png)).digest('hex'),
};
writeFileSync(join(DIR, 'stats.json'), `${JSON.stringify(got, null, 2)}\n`);

if (args.includes('--update')) {
  writeFileSync(PINS, `${JSON.stringify(got, null, 2)}\n`);
  console.log(`interiors: pins written to ${PINS}`);
} else {
  const want = JSON.parse(readFileSync(PINS, 'utf8'));
  const moved = Object.keys(want).filter((k) => want[k] !== got[k]);
  if (moved.length > 0) {
    for (const k of moved) console.error(`interiors: ${k} is ${got[k]}, pinned ${want[k]}`);
    process.exit(1);
  }
  console.log(`interiors: example room ${got.width}x${got.height} @ ${got.spp} spp, ${rays} rays, matches the pins -> ${png}`);
}
