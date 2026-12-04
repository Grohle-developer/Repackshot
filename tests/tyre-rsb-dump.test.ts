// Writes the scenes of the tyres' screenshots for the native `rt`: a torus in each of the catalogue's tyres (new, used,
// old) framed together (docs/ui/tyre-materials.png), and a ball 80 mm across in each, alone and sharp from front to
// back (the three side by side, white between them, are docs/ui/tyre-materials-close.png). Skipped unless
// REPACKSHOT_TYRE_RSB_DIR is set, so `npm run qa` writes nothing.
//
//   REPACKSHOT_TYRE_RSB_DIR=out/tyre npx vitest run tests/tyre-rsb-dump.test.ts
//   rt out/tyre/tyres.rsb -o docs/ui/tyre-materials.png --samples 256
//   rt out/tyre/macro-TYRE_NEW.rsb -o out/tyre/macro-TYRE_NEW.png --samples 256   (and TYRE_USED, TYRE_OLD)

import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'vitest';
import type { Action, ProjectState } from '../src/core/store';
import { projectScene, writeRsb } from '../src/io/rsb';
import { apply, exampleState } from './helpers';

const dir = process.env.REPACKSHOT_TYRE_RSB_DIR;
const TYRES = ['TYRE_NEW', 'TYRE_USED', 'TYRE_OLD'];

describe.skipIf(!dir)('tyre screenshots: RSB dump', () => {
  it('writes the three together and each one from close', () => {
    mkdirSync(dir!, { recursive: true });
    let s = exampleState();
    s = apply(s, { type: 'scene/delete', ids: s.scene.roots.slice() } as Action);
    const torus = (x: number, material: string) =>
      ({ type: 'scene/addPrimitive', kind: 'TORUS', params: { radius: 220, tube: 95 }, position: [x, 0, 315], rotation: [90, 0, 0], name: material, material }) as Action;
    s = apply(s, ...TYRES.map((k, i) => torus((i - 1) * 660, k)), { type: 'camera/frame' } as Action);
    const view = { maxSamples: 256, maxSeconds: 0, seed: 0, programs: true, textures: true };
    const write = (file: string, state: ProjectState, width: number, height: number) =>
      writeFileSync(join(dir!, file), writeRsb(projectScene(state, { ...view, width, height }).scene));
    write('tyres.rsb', s, 1500, 600);
    // Each one's skin from close: a ball 80 mm across, alone, with no blur of depth.
    for (const key of TYRES) {
      let b = apply(exampleState(), { type: 'scene/delete', ids: exampleState().scene.roots.slice() } as Action);
      b = apply(
        b,
        { type: 'scene/addPrimitive', kind: 'SPHERE', params: { radius: 40, segments: 128 }, position: [0, 0, 40], name: key, material: key } as Action,
        { type: 'camera/frame' } as Action,
      );
      const bc = b.camera.cameras[b.camera.active];
      b = apply(b, { type: 'camera/set', id: bc.id, patch: { focalMm: bc.focalMm * 3, lens: null, fstop: 64 } } as Action);
      write(`macro-${key}.rsb`, b, 500, 500);
    }
  });
});
