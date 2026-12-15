// M5b: writes the scenes of the fuzzy fabrics contact sheet (tools/m5b-sheet.mjs runs this under vitest with REPACKSHOT_M5B_DIR set; it does
// nothing without it): a ball of each fuzzy fabric of the catalogue on the studio's floor, as the page would send it (`projectScene` with the
// strands on, the camera 120 mm away so that a fibre is a dozen pixels long), and the same ball with its fuzz off: the sheen alone, which is
// what the fabric looked like before the fibres.

import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'vitest';
import { defaultParams } from '../src/core/primitives';
import { createInitialState, reduce, type Action } from '../src/core/store';
import { projectScene, writeRsb } from '../src/io/rsb';

const DIR = process.env.REPACKSHOT_M5B_DIR;
const run = DIR ? describe : describe.skip;

const FABRICS = ['WOVEN_VELVET', 'WOVEN_FELT', 'WOVEN_FLANNEL', 'WOVEN_TENNIS_FELT'];

run('the fuzzy fabrics sheet scenes', () => {
  it('writes a fuzzy and a sheen-only scene for each fabric', () => {
    mkdirSync(DIR!, { recursive: true });
    const names: string[] = [];
    for (const key of FABRICS) {
      for (const fuzzy of [true, false]) {
        let s = createInitialState();
        s = reduce(s, { type: 'scene/addPrimitive', kind: 'SPHERE', params: { ...defaultParams('SPHERE'), radius: 18 }, position: [0, 0, 18.2], name: 'Ball', material: key } as Action);
        const ball = Object.values(s.scene.nodes).find((n) => n.name === 'Ball')!;
        if (!fuzzy) s = reduce(s, { type: 'material/setParam', id: ball.material!, key: 'fuzzAmount', value: 0 } as Action);
        s = reduce(s, { type: 'camera/frame' } as Action);
        const cam = s.camera.cameras[s.camera.active];
        s = reduce(s, { type: 'camera/set', id: cam.id, patch: { fstop: 0, distance: 120, elevation: 14, azimuth: 330, target: [0, 0, 17], focalMm: 85 } } as Action);
        const { scene } = projectScene(s, { width: 480, height: 360, maxSamples: 256, maxSeconds: 0, strands: true });
        const name = `${key}-${fuzzy ? 'fuzzy' : 'sheen'}`;
        writeFileSync(join(DIR!, `${name}.rsb`), writeRsb(scene));
        names.push(name);
      }
    }
    writeFileSync(join(DIR!, 'scenes.json'), JSON.stringify(names));
  }, 300_000);
});
