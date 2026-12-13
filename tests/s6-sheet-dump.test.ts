// S6: writes the scenes of the smoke contact sheet (tools/s6-sheet.mjs runs this under vitest with REPACKSHOT_S6_DIR set; it does nothing without
// it): the example bottle with each gas rising from the top of the product, baked by the engine's own gas in rt.wasm, at the frame the preset's still
// uses, as the page would send it (`projectScene` with the smoke on). Skipped without rt.wasm.

import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'vitest';
import { trustCache } from '../src/core/effects';
import { bakeFrames, gasBytes, gasParams, makeCache, smokeKey } from '../src/core/smoke';
import { projectScene, writeRsb } from '../src/io/rsb';
import { bakeGas, type GasExports } from '../src/render/smoke-wasm';
import { apply, exampleState } from './helpers';
import { RT_WASM } from './wasm-engine';

const DIR = process.env.REPACKSHOT_S6_DIR;
const run = DIR && RT_WASM ? describe : describe.skip;

run('the smoke sheet scenes', () => {
  it('writes one scene for each gas', async () => {
    const { instance } = await WebAssembly.instantiate(readFileSync(RT_WASM!), {});
    const rt = instance.exports as unknown as GasExports;
    mkdirSync(DIR!, { recursive: true });
    const names: string[] = [];
    for (const preset of ['STEAM_CUP', 'RISING_SMOKE', 'MIST_PLUME'] as const) {
      let s = apply(exampleState(), { type: 'effect/add', preset });
      const e = s.effects[0];
      // Thicker than the preset (the sheet is small), and an instant at which the plume is still in the picture.
      const smoke = { ...e.smoke!, part: '', amount: 2 };
      const time = { STEAM_CUP: 1.5, RISING_SMOKE: 2, MIST_PLUME: 2.5 }[preset];
      const frames = Math.min(bakeFrames(s, smoke), Math.ceil(time * s.animation.fps) + 1);
      const baked = bakeGas(rt, gasBytes(gasParams(s, e.seed, smoke)), frames)!;
      const cache = trustCache(makeCache(smokeKey(s, e.seed, smoke), smoke.res, s.animation.fps, baked, 0));
      s = apply(s, { type: 'effect/set', id: 'fx1', patch: { smoke, time } }, { type: 'effect/smoke-cache', id: 'fx1', cache });
      const { scene } = projectScene(s, { width: 640, height: 480, maxSamples: 256, maxSeconds: 0, smoke: true });
      writeFileSync(join(DIR!, `${preset}.rsb`), writeRsb(scene));
      names.push(preset);
    }
    writeFileSync(join(DIR!, 'scenes.json'), JSON.stringify(names));
  }, 300_000);
});
