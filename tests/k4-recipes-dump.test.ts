// K4: writes the seven interior light recipes on the interiors scene of the CI (tests/interiors-scene.ts: K2's example room
// in the Interior scene type, its window a portal) for tools/k4-sheet.mjs, which renders them with the native `rt`. Skipped
// unless REPACKSHOT_K4_DIR is set, so `npm run qa` writes nothing.
//
//   REPACKSHOT_K4_DIR=out/k4-sheet REPACKSHOT_K4_PASS=meter npx vitest run tests/k4-recipes-dump.test.ts
//   REPACKSHOT_K4_DIR=out/k4-sheet REPACKSHOT_K4_PASS=final npx vitest run tests/k4-recipes-dump.test.ts
//
// The Interior type meters its exposure automatically (K3), which the page does on its own picture after the render, not
// the engine: the `meter` pass writes small scenes, the tool renders them to 32-bit linear TIFFs (`<key>-meter.tif`), and the
// `final` pass meters each one with the page's own meter (`meterExposure`) and writes the scene to render with that
// exposure. REPACKSHOT_K4_SIZE (WxH, 480x300) and REPACKSHOT_K4_SPP (128) set the final render.

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DENOISE_IMAGE } from '../src/core/caustics';
import { meterExposure } from '../src/core/image-passes';
import { reduce } from '../src/core/store';
import { LIGHT_SETUPS } from '../src/data/light-setups';
import { projectScene, writeRsb } from '../src/io/rsb';
import { interiorsState } from './interiors-scene';

const dir = process.env.REPACKSHOT_K4_DIR;
const pass = process.env.REPACKSHOT_K4_PASS ?? 'meter';
const [width, height] = (process.env.REPACKSHOT_K4_SIZE ?? '480x300').split('x').map(Number);
const spp = Number(process.env.REPACKSHOT_K4_SPP ?? 128);
const METER = { width: 96, height: 60, spp: 32 };

/** The seven interior recipes, in the catalogue's order. */
const RECIPES = LIGHT_SETUPS.filter((s) => s.style === 'INTERIOR');

/** The linear RGB of a 32-bit TIFF that `rt` wrote: its strips are the file's last bytes (rt-core `tiff`). */
function tiffRgb(bytes: Uint8Array, w: number, h: number): Float32Array {
  const n = w * h * 3;
  const start = bytes.byteLength - 4 * n;
  return new Float32Array(bytes.buffer.slice(bytes.byteOffset + start, bytes.byteOffset + bytes.byteLength));
}

describe.skipIf(!dir)('K4 interior recipes: RSB dump', () => {
  it(`writes the seven recipes (${pass})`, () => {
    expect(RECIPES.length).toBe(7);
    mkdirSync(dir!, { recursive: true });
    const scenes: unknown[] = [];
    for (const recipe of RECIPES) {
      const state = reduce(interiorsState(), { type: 'studio/setSetup', key: recipe.key, label: 'Light setup' });
      const final = pass === 'final';
      const size = final ? { width, height, spp } : METER;
      const view = { width: size.width, height: size.height, maxSamples: size.spp, maxSeconds: 0, seed: 1, denoise: final ? DENOISE_IMAGE : 0 };
      const { scene } = projectScene(state, view);
      let ev = 0;
      if (final) {
        const rgb = tiffRgb(new Uint8Array(readFileSync(join(dir!, `${recipe.key}-meter.tif`))), METER.width, METER.height);
        const sum = new Float32Array(METER.width * METER.height * 4);
        for (let p = 0; p < METER.width * METER.height; p++) sum.set([rgb[3 * p], rgb[3 * p + 1], rgb[3 * p + 2], 1], 4 * p);
        ev = (meterExposure({ width: METER.width, height: METER.height, sum, samplesAt: () => 1 }) ?? 0) + state.image.exposureEv;
        scene.render.exposureEv = ev;
      }
      const file = `${recipe.key}${final ? '' : '-meter'}.rsb`;
      writeFileSync(join(dir!, file), writeRsb(scene));
      scenes.push({ key: recipe.key, label: recipe.label.en, file, ev, portals: scene.portals?.length ?? 0, ...size });
    }
    writeFileSync(join(dir!, `scenes-${pass}.json`), JSON.stringify({ scenes }, null, 1));
  });
});
