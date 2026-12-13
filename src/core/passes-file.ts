// The launcher's `RPP1` passes file (engine/crates/rt-app/src/kept.rs) read back into planes (E8: moved from
// render/pass-planes.ts, which re-exports it, so the command line reads what `rt --ai-inputs` writes). Pure.

import { PASS_CHANNELS, PASS_KEYS, type PassKey, type RenderPasses } from './passes';

const isId = (k: PassKey) => k === 'partId' || k === 'materialId';

/** The keys of the passes a mask asks for, in `PASS_KEYS` order. */
export function keysOfMask(mask: number): PassKey[] {
  return PASS_KEYS.filter((_, i) => (mask >>> i) & 1);
}

export const PASSES_MAGIC = 0x31505052; // "RPP1" little-endian
export const PASSES_HEADER = 32;

/** Reads `GET /api/render/<id>/passes` (engine/crates/rt-app/src/kept.rs): the render's id, the albedo's samples and the planes. */
export function parsePasses(buf: ArrayBuffer): { id: number; samples: number; passes: RenderPasses } {
  if (buf.byteLength < PASSES_HEADER) throw new Error('short passes');
  const v = new DataView(buf);
  if (v.getUint32(0, true) !== PASSES_MAGIC) throw new Error('not a passes file');
  const u = (i: number) => v.getUint32(i, true);
  const header = u(4);
  if (header < PASSES_HEADER || header % 4 !== 0 || header > buf.byteLength) throw new Error('bad passes header');
  const width = u(8);
  const height = u(12);
  const mask = u(16);
  const n = width * height;
  const passes: RenderPasses = { width, height };
  let pos = header;
  for (const k of keysOfMask(mask)) {
    const len = n * PASS_CHANNELS[k];
    if (pos + len * 4 > buf.byteLength) throw new Error(`short passes data (${k})`);
    // The header is a multiple of 4 and so is every plane: aligned views; every browser is little-endian.
    (passes as unknown as Record<PassKey, Float32Array | Uint32Array>)[k] = isId(k) ? new Uint32Array(buf, pos, len) : new Float32Array(buf, pos, len);
    pos += len * 4;
  }
  return { id: u(24), samples: u(20), passes };
}
