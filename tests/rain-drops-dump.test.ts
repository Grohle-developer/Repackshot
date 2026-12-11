// Writes the scenes of docs/ui/rain-drops.png for the native `rt`: the example bottle in a dark flat studio under the
// Rain preset, backlit by a spot behind it (the drops glow at their rims) and lit from the side, and the drops from
// close, sharp, where their tip shows. Skipped unless REPACKSHOT_RAIN_DROPS_DIR is set, so `npm run qa` writes nothing.
//
//   REPACKSHOT_RAIN_DROPS_DIR=out/rain npx vitest run tests/rain-drops-dump.test.ts
//   rt out/rain/<name>.rsb -o out/rain/<name>.png --samples 256   (back, side, close: side by side, rain-drops.png)

import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'vitest';
import type { Action, ProjectState } from '../src/core/store';
import { projectScene, writeRsb } from '../src/io/rsb';
import { apply, exampleState } from './helpers';

const dir = process.env.REPACKSHOT_RAIN_DROPS_DIR;

function rain(back: boolean, zoom: number, patch: Record<string, unknown> = {}): ProjectState {
  let s = apply(exampleState(), { type: 'studio/setSetup', key: 'KEY_ONLY' }, { type: 'env/set', patch: { kind: 'FLAT', color: [0.012, 0.012, 0.012, 1], strength: 1, background: 'ENVIRONMENT' } });
  const key = s.studio.lights[0];
  s = apply(s, { type: 'studio/setLight', id: key.id, patch: back ? { type: 'SPOT' as const, az: 180, el: 15, spread: 35, blend: 0.3, camera: false } : { az: -90, el: 15 } });
  const cam = s.camera.cameras[s.camera.active];
  s = apply(s, { type: 'camera/set', id: cam.id, patch: { focalMm: cam.focalMm * zoom, lens: null, ...(zoom > 2 ? { fstop: 64 } : {}) } } as Action, { type: 'effect/add', preset: 'RAIN' });
  // From close, more of them, to see a few whole.
  s = apply(s, { type: 'effect/set', id: s.effects[0].id, patch: { ...patch, ...(zoom > 2 ? { density: 4 * Number(patch.density ?? s.effects[0].density) } : {}) } } as Action);
  return s;
}

describe.skipIf(!dir)('rain drops: RSB dump', () => {
  it('writes the rain backlit, lit from the side and from close', () => {
    mkdirSync(dir!, { recursive: true });
    const view = { width: 512, height: 288, maxSamples: 256, maxSeconds: 0, seed: 0, particleCap: 1_000_000, drops: true };
    const tries: Record<string, Record<string, unknown>> = JSON.parse(process.env.REPACKSHOT_RAIN_TRIES ?? '{"":{}}');
    for (const [name, patch] of Object.entries(tries)) {
      writeFileSync(join(dir!, `${name}back.rsb`), writeRsb(projectScene(rain(true, 1.5, patch), view).scene));
      writeFileSync(join(dir!, `${name}side.rsb`), writeRsb(projectScene(rain(false, 1.5, patch), view).scene));
      writeFileSync(join(dir!, `${name}close.rsb`), writeRsb(projectScene(rain(false, 6, patch), view).scene));
    }
  });
});
