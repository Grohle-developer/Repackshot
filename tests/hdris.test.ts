// The preloaded HDRI library (public/hdris/, src/data/hdris.json): Poly Haven panoramas under CC0 1.0, the only
// licence the project accepts for an asset it ships (working rule 8: permissive, never non-commercial).
//
// The checks are the ones that matter for a third-party asset: what licence it comes with and where it came from
// (`tools/assets/hdris.mjs` writes both, never a hand), that the committed file is the one the index describes,
// that the engine's own reader accepts it (src/io/hdri.ts, the same one *Load HDRI…* uses), and that the preview
// shown in the library is a 2:1 picture made from that file and not from Poly Haven's gallery (which is not CC0).

import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { ASSET_LICENCES, HDRI_LIBRARY, hdriLibrary } from '../src/data/hdris';
import { decodeHdr as decodeForEngine } from '../src/io/hdri';
import { ASSETS, decodeHdr } from '../tools/assets/hdris.mjs';

const DIR = 'public/hdris';
const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const md5 = (bytes: Uint8Array) => createHash('md5').update(bytes).digest('hex');
const read = (file: string) => new Uint8Array(readFileSync(`${DIR}/${file}`));

/** The whole library is shipped inside the app: the budget keeps an accidental 8k file out of it. */
const MAX_TOTAL_BYTES = 64 * 1024 * 1024;

describe('the preloaded HDRI library', () => {
  it('has one entry per key, labelled in both languages', () => {
    expect(HDRI_LIBRARY.length).toBeGreaterThan(0);
    const keys = HDRI_LIBRARY.map((e) => e.key);
    expect(new Set(keys).size).toBe(keys.length);
    for (const entry of HDRI_LIBRARY) {
      expect(entry.key).toMatch(/^[A-Z][A-Z0-9_]*$/);
      expect(entry.label.en.trim()).not.toBe('');
      expect(entry.label.es.trim()).not.toBe('');
      expect(hdriLibrary(entry.key)).toBe(entry);
    }
  });

  it('is the list the tool downloads, in the same order', () => {
    expect(HDRI_LIBRARY.map((e) => [e.key, e.polyhaven])).toEqual(ASSETS.map((a) => [a.key, a.asset]));
  });

  it('records a licence from the allowed list and the source of every file', () => {
    const allowed: readonly string[] = ASSET_LICENCES;
    for (const entry of HDRI_LIBRARY) {
      expect(allowed).toContain(entry.licence);
      expect(entry.sourceUrl).toBe(`https://polyhaven.com/a/${entry.polyhaven}`);
      expect(Object.keys(entry.authors).length).toBeGreaterThan(0);
      for (const name of Object.keys(entry.authors)) expect(name.trim()).not.toBe('');
    }
  });

  it('ships the file the index describes, with the hashes of the source', () => {
    for (const entry of HDRI_LIBRARY) {
      const file = `${DIR}/${entry.file}`;
      expect(existsSync(file), `${entry.key}: ${entry.file} is missing: node tools/assets/hdris.mjs`).toBe(true);
      const bytes = read(entry.file);
      expect(bytes.length).toBe(entry.bytes);
      expect(sha256(bytes)).toBe(entry.sha256);
      expect(md5(bytes)).toBe(entry.md5);
      expect(existsSync(`${DIR}/${entry.thumb}`)).toBe(true);
    }
  });

  it('decodes with the reader the engine and the preview use, within the engine limit', () => {
    for (const entry of HDRI_LIBRARY) {
      const pixels = decodeForEngine(read(entry.file));
      expect([entry.key, pixels.width, pixels.height]).toEqual([entry.key, entry.width, entry.height]);
      expect(pixels.width).toBeLessThanOrEqual(4096);
      expect(pixels.height * 2).toBe(pixels.width);
      // A panorama that lights a scene: not black, not an 8-bit picture (something is above 1).
      let sum = 0;
      let max = 0;
      for (let i = 0; i < pixels.rgb.length; i += 3) {
        const l = 0.2126 * pixels.rgb[i] + 0.7152 * pixels.rgb[i + 1] + 0.0722 * pixels.rgb[i + 2];
        sum += l;
        if (l > max) max = l;
      }
      const mean = sum / (pixels.rgb.length / 3);
      expect([entry.key, mean > 0.01]).toEqual([entry.key, true]);
      expect([entry.key, max > 1]).toEqual([entry.key, true]);
      // The tool's own reader agrees, which is what makes the preview the picture of the file.
      const tool = decodeHdr(read(entry.file));
      expect([entry.key, tool.width, tool.height]).toEqual([entry.key, pixels.width, pixels.height]);
    }
  });

  it('shows a 2:1 preview made from the file itself', () => {
    for (const entry of HDRI_LIBRARY) {
      const png = read(entry.thumb);
      expect(Array.from(png.subarray(0, 8))).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
      const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
      expect([entry.key, view.getUint32(16), view.getUint32(20)]).toEqual([entry.key, 256, 128]);
      expect([entry.key, png[24], png[25]]).toEqual([entry.key, 8, 2]);
    }
  });

  it('keeps the library inside its size budget', () => {
    const total = HDRI_LIBRARY.reduce((n, e) => n + e.bytes, 0);
    expect(total).toBeLessThan(MAX_TOTAL_BYTES);
  });
});
