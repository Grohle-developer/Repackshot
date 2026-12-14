// S8: writes the scenes of the strands contact sheet (tools/s8-sheet.mjs runs this under vitest with REPACKSHOT_S8_DIR set; it does nothing
// without it): a small patch of ground off to one side of the example product, with each preset of the Strands section grown on it, as the page
// would send it (`projectScene` with the strands on), and the camera moved in to look at the patch.

import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'vitest';
import { defaultParams } from '../src/core/primitives';
import { reduce } from '../src/core/store';
import { STRAND_PRESETS } from '../src/data/strands';
import { projectScene, writeRsb } from '../src/io/rsb';
import { exampleState } from './helpers';

const DIR = process.env.REPACKSHOT_S8_DIR;
const run = DIR ? describe : describe.skip;

run('the strands sheet scenes', () => {
  it('writes one scene for each preset', () => {
    mkdirSync(DIR!, { recursive: true });
    const names: string[] = [];
    for (const preset of STRAND_PRESETS) {
      let state = exampleState();
      state = reduce(state, { type: 'scene/addPrimitive', kind: 'PLANE', params: { ...defaultParams('PLANE'), width: 100, depth: 80 }, position: [900, 0, 0], name: 'Patch' });
      const id = Object.keys(state.scene.nodes).find((k) => state.scene.nodes[k].name === 'Patch')!;
      state = reduce(state, { type: 'strands/set', id, patch: { ...preset.patch, seed: 11 } });
      const { scene } = projectScene(state, { width: 640, height: 480, maxSamples: 256, maxSeconds: 0, strands: true });
      // Close on the patch: a little above it, looking down at it, wide enough for the long hair.
      scene.camera = { ...scene.camera, position: [900, -130, 55], target: [900, 0, 12], up: [0, 0, 1], focalMm: 50, fstop: 0, focusDist: 0 };
      writeFileSync(join(DIR!, `${preset.key}.rsb`), writeRsb(scene));
      names.push(preset.key);
    }
    writeFileSync(join(DIR!, 'scenes.json'), JSON.stringify(names));
  }, 300_000);
});
