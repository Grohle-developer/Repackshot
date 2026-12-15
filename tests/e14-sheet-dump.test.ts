// E14: writes the scenes of the lens stack's before-and-after sheet (tools/e14-sheet.mjs runs this under vitest with REPACKSHOT_E14_DIR set; it
// does nothing without it): the lens stack of the GPU check (tests/browser/gpu-scene.ts `lensStack`: six glass elements in a black tube, an iris,
// a panel behind, a softbox in front) with the old single counter at 8 and the old clamp, the same with the counter raised to 64 (and the old
// clamp), the glass counted apart (48 beside 8) with the same clamp, and a reference with the counter at 512 and no clamp.

import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'vitest';
import { writeRsb } from '../src/io/rsb';
import { lensStack } from './browser/gpu-scene';

const DIR = process.env.REPACKSHOT_E14_DIR;
const run = DIR ? describe : describe.skip;

const VARIANTS: Record<string, { maxDepth: number; glassDepth: number; clampIndirect: number }> = {
  'depth8-old-clamp': { maxDepth: 8, glassDepth: 0, clampIndirect: 1.2 },
  'depth64-old-clamp': { maxDepth: 64, glassDepth: 0, clampIndirect: 1.2 },
  'glass-aware': { maxDepth: 8, glassDepth: 48, clampIndirect: 1.2 },
  reference: { maxDepth: 512, glassDepth: 0, clampIndirect: 0 },
};

run('the lens stack sheet scenes', () => {
  it('writes each variant', () => {
    mkdirSync(DIR!, { recursive: true });
    for (const [name, render] of Object.entries(VARIANTS)) writeFileSync(join(DIR!, `${name}.rsb`), writeRsb(lensStack({ width: 400, height: 400, ...render })));
    writeFileSync(join(DIR!, 'scenes.json'), JSON.stringify(Object.keys(VARIANTS)));
  }, 120_000);
});
