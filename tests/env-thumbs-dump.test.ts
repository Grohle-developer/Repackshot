// Writes the RSB files that tools/env-thumbs.mjs renders with the native `rt` (the environment thumbnails, W2). Skipped
// unless REPACKSHOT_ENV_THUMBS_DIR is set, so `npm run qa` writes nothing; the tool sets the variables itself.
//
//   REPACKSHOT_ENV_THUMBS_DIR=out/env-thumbs npx vitest run tests/env-thumbs-dump.test.ts
//
// REPACKSHOT_ENV_THUMBS_KEYS (a comma list) limits the recipes. Each RSB has a line in <dir>/scenes.json: its file, the
// recipe's key, the sha-256 of the RSB, of the recipe's data and of its map (core/env-recipes.ts `recipeHash`, `recipeMapHash`).

import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'vitest';
import { recipeHash, recipeMapHash } from '../src/core/env-recipes';
import { sha256Hex } from '../src/core/sha256';
import { ENV_RECIPES } from '../src/data/environments';
import { ENV_THUMB, envThumbRsb } from './env-thumb-scene';

const dir = process.env.REPACKSHOT_ENV_THUMBS_DIR;
const keys = process.env.REPACKSHOT_ENV_THUMBS_KEYS?.split(',').map((k) => k.trim()).filter(Boolean);

describe.skipIf(!dir)('environment thumbnails: RSB dump', () => {
  it('writes the scenes', async () => {
    mkdirSync(dir!, { recursive: true });
    const scenes = [];
    for (const recipe of ENV_RECIPES) {
      if (keys && !keys.includes(recipe.key)) continue;
      const { rsb, exposureEv } = await envThumbRsb(recipe);
      const file = `${recipe.key.toLowerCase()}.rsb`;
      writeFileSync(join(dir!, file), rsb);
      scenes.push({ file, key: recipe.key, exposureEv, sha256: sha256Hex(rsb), recipe: recipeHash(recipe), map: recipeMapHash(recipe) });
    }
    writeFileSync(join(dir!, 'scenes.json'), JSON.stringify({ width: ENV_THUMB.width, height: ENV_THUMB.height, spp: ENV_THUMB.spp, seed: ENV_THUMB.seed, scenes }, null, 1) + '\n');
  }, 600000);
});
