#!/usr/bin/env node
// E15: the sheet of the denoiser's guides through glass, rendered by the engine itself (rt-post's ignored test
// `the_sheet_of_the_pane_over_a_coloured_label`): a pane of glass over a coloured label, 2 x 2 at 320 x 180: the image at
// 4 samples (top left), denoised with the first hit's guides (top right: the stripes behind the glass are smeared),
// denoised with the guides through glass (bottom left) and a 1024-sample render (bottom right).
//
//   node tools/e15-sheet.mjs [--out docs/ui/e15-glass-guides.png]
//
// Needs the Rust toolchain (the engine's own, `RUSTUP_TOOLCHAIN=1.97.0` where it is pinned) and nothing else.

import { spawnSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const i = args.indexOf('--out');
const OUT = resolve(ROOT, i >= 0 && args[i + 1] ? args[i + 1] : 'docs/ui/e15-glass-guides.png');
mkdirSync(dirname(OUT), { recursive: true });

const run = spawnSync('cargo', ['test', '-p', 'rt-post', '--release', '--lib', 'the_sheet_of_the_pane_over_a_coloured_label', '--', '--ignored'], {
  cwd: resolve(ROOT, 'engine'),
  env: { ...process.env, REPACK_E15_SHEET: OUT },
  stdio: 'inherit',
});
process.exit(run.status ?? 1);
