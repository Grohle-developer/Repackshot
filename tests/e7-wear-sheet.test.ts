// The wear sheet of phase E7 (`out/wear-sheet.html`, and the capture `docs/ui/wear-sheet.png`): library materials
// (rows) under the nine one-click basics of the wear (columns), each cell a box with a cylinder on it and a sphere
// beside it (tests/wear-scene.ts), rendered by the real rt.wasm under the default studio. It is what the look's numbers
// (core/wear-graph.ts `WEAR_LOOK`) are judged on. Runs only when asked and with rt.wasm:
//
//   npm run engine:build && REPACK_WRITE_CAPTURES=1 npx vitest run tests/e7-wear-sheet.test.ts
//
// REPACK_WEAR_ROWS=CHROME,OAK renders only those rows, REPACK_WEAR_COLS=WORKSHOP,ALL only those basics;
// REPACK_WEAR_SAMPLES sets the samples (96) and REPACK_WEAR_PX a cell's size (240).

import { mkdirSync, writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { WEAR_PRESETS } from '../src/data/wear';
import { encodePng } from '../src/io/image';
import { projectScene, tonemapFor, writeRsb } from '../src/io/rsb';
import { exactBytes } from '../src/render/tiles';
import { loadRt, renderWithPasses, RT_WASM } from './wasm-engine';
import { wearCell } from './wear-scene';

const CELL = Number(process.env.REPACK_WEAR_PX) || 240;
const SAMPLES = Number(process.env.REPACK_WEAR_SAMPLES) || 96;
const GAP = 6;
/** The rows: a mirror, a brushed metal, a metal that takes verdigris, paint over metal, a plastic, a wood, a glass, a leather and a cloth. */
const ROWS = ['CHROME', 'ALU_BRUSH', 'COPPER', 'CAR_PAINT', 'ABS_GLOSS', 'OAK', 'GLASS_CLEAR', 'LEATHER', 'DENIM'];

describe.skipIf(!process.env.REPACK_WRITE_CAPTURES || !RT_WASM)('the wear sheet (out/wear-sheet.html)', () => {
  it('renders every material under every basic', async () => {
    const rt = await loadRt();
    const rows = process.env.REPACK_WEAR_ROWS ? process.env.REPACK_WEAR_ROWS.split(',') : ROWS;
    const cols = process.env.REPACK_WEAR_COLS ? process.env.REPACK_WEAR_COLS.split(',') : WEAR_PRESETS.map((p) => p.key);
    mkdirSync('out/wear-sheet', { recursive: true });
    const width = cols.length * CELL + (cols.length - 1) * GAP;
    const height = rows.length * CELL + (rows.length - 1) * GAP;
    const sheet = new Uint8Array(width * height * 4).fill(255);
    const seconds: number[] = [];
    for (const [r, preset] of rows.entries()) {
      const strip = new Uint8Array(width * CELL * 4).fill(255);
      for (const [c, basic] of cols.entries()) {
        const state = wearCell(preset, basic, CELL);
        const t0 = performance.now();
        const rsb = writeRsb(projectScene(state, { width: CELL, height: CELL, maxSamples: SAMPLES, maxSeconds: 0, textures: true, programs: true }).scene);
        const { image } = renderWithPasses(rt, rsb, CELL, CELL, SAMPLES, 0);
        seconds.push((performance.now() - t0) / 1000);
        const px = exactBytes(image.sum, SAMPLES, state.image.exposureEv, tonemapFor(state.image.viewTransform));
        for (let y = 0; y < CELL; y++) {
          const row = px.subarray(y * CELL * 4, (y + 1) * CELL * 4);
          strip.set(row, (y * width + c * (CELL + GAP)) * 4);
          sheet.set(row, ((r * (CELL + GAP) + y) * width + c * (CELL + GAP)) * 4);
        }
      }
      for (let i = 3; i < strip.length; i += 4) strip[i] = 255;
      writeFileSync(`out/wear-sheet/${preset}.png`, await encodePng({ width, height: CELL, data: strip }));
    }
    for (let i = 3; i < sheet.length; i += 4) sheet[i] = 255;
    const png = await encodePng({ width, height, data: sheet });
    writeFileSync('out/wear-sheet/sheet.png', png);
    if (!process.env.REPACK_WEAR_ROWS && !process.env.REPACK_WEAR_COLS && !process.env.REPACK_WEAR_PX) writeFileSync('docs/ui/wear-sheet.png', png);
    const th = cols.map((c) => `<th>${WEAR_PRESETS.find((p) => p.key === c)!.label.en}</th>`).join('');
    const body = rows.map((p) => `<tr><th>${p}</th><td colspan="${cols.length}"><img src="wear-sheet/${p}.png" alt="${p} under the nine basics"></td></tr>`).join('\n');
    writeFileSync(
      'out/wear-sheet.html',
      `<!doctype html><meta charset="utf-8"><title>Wear sheet</title><style>body{font:13px system-ui;background:#222;color:#ddd;margin:16px}table{border-collapse:collapse}th{padding:4px 8px;text-align:left;font-weight:500}thead th{width:${CELL + GAP - 16}px}img{display:block}</style>\n<h1>Wear sheet · ${SAMPLES} samples · ${CELL} px</h1>\n<table><thead><tr><th></th>${th}</tr></thead><tbody>\n${body}\n</tbody></table>\n`,
    );
    writeFileSync('out/wear-sheet/times.txt', `cells ${seconds.length}, mean ${(seconds.reduce((a, b) => a + b, 0) / seconds.length).toFixed(2)} s, clean ${seconds.filter((_, i) => i % cols.length === 0).map((s) => s.toFixed(1)).join(' ')}, all ${seconds.filter((_, i) => i % cols.length === cols.length - 1).map((s) => s.toFixed(1)).join(' ')}\n`);
    expect(seconds.length).toBe(rows.length * cols.length);
  }, 3_600_000);
});
