// Writes the interiors scene's RSB for tools/interiors-sheet.mjs, which renders it with the native `rt`. Skipped unless
// REPACKSHOT_INTERIORS_DIR is set, so `npm run qa` writes nothing.
//
//   REPACKSHOT_INTERIORS_DIR=out/interiors npx vitest run tests/k7-interiors-dump.test.ts
//
// REPACKSHOT_INTERIORS_SIZE (WxH) and REPACKSHOT_INTERIORS_SPP override 640x400 and 64 spp.

import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'vitest';
import { sha256Hex } from '../src/core/sha256';
import { interiorsRsb } from './interiors-scene';

const dir = process.env.REPACKSHOT_INTERIORS_DIR;
const [width, height] = (process.env.REPACKSHOT_INTERIORS_SIZE ?? '640x400').split('x').map(Number);
const spp = Number(process.env.REPACKSHOT_INTERIORS_SPP ?? 64);

describe.skipIf(!dir)('interiors scene: RSB dump', () => {
  it(`writes the example room at ${width}x${height}, ${spp} spp`, () => {
    mkdirSync(dir!, { recursive: true });
    const bytes = interiorsRsb(width, height, spp);
    writeFileSync(join(dir!, 'example-room.rsb'), bytes);
    writeFileSync(join(dir!, 'scenes.json'), JSON.stringify({ scenes: [{ file: 'example-room.rsb', width, height, spp, sha256: sha256Hex(bytes) }] }, null, 1));
  });
});
