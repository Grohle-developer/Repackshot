// Y9: the material sheet. The layout maths (grid, sizes, title and labels), the job's plan (one tile per material, each lit and
// framed alike), which materials come from the project and from the library, the job run against stand-ins for the engine and
// the canvas (so no wasm and no browser), the PDF writer's structure and the strings in both languages.

import { describe, expect, it } from 'vitest';
import { activeCamera } from '../src/core/camera';
import { emptyLibrary, fromMaterialInstance, addItem } from '../src/core/library';
import { instanceFromPreset } from '../src/core/materials';
import {
  SHEET_BACKGROUND_RGB,
  SHEET_MATERIAL_ID,
  SHEET_SAMPLES,
  cleanSheetOptions,
  defaultSheetOptions,
  labelLines,
  sheetEntries,
  sheetFileName,
  sheetLayout,
  sheetPlan,
  tileProject,
  type SheetEntry,
  type SheetNamer,
  type SheetOptions,
} from '../src/core/material-sheet';
import { lightsFromRig } from '../src/core/lighting';
import { reducePrimitive } from '../src/core/primitive-ops';
import { allParts } from '../src/core/scene';
import { createInitialState, type ProjectState } from '../src/core/store';
import { writePdf, pdfString, PDF_PT_PER_PX } from '../src/core/pdf';
import { SheetStopped, composeSheet, fitText, runMaterialSheet, tileRequest, type SheetDeps, type SheetSurface } from '../src/ui/material-sheet-run';
import { paletteItems } from '../src/ui/components/palette';
import { STRINGS, tIn, type StringKey } from '../src/ui/strings';
import { createUiStore } from '../src/ui/ui-state';
import { createStore } from '../src/core/store';
import type { Ctx } from '../src/ui/reactive';
import type { AppServices, FrameRequest, FrameResult } from '../src/ui/ports';

const namer: SheetNamer = { name: (m) => m.name ?? m.origin ?? m.id, family: (m) => m.family };

/** A project with a box wearing steel and a sphere wearing wood (hidden or not). */
function project(hideSphere = false): ProjectState {
  let s = createInitialState();
  s = reducePrimitive(s, { type: 'scene/addPrimitive', kind: 'BOX', params: {}, position: [0, 0, 0], name: 'Box' });
  s = reducePrimitive(s, { type: 'scene/addPrimitive', kind: 'SPHERE', params: {}, position: [300, 0, 0], name: 'Sphere' });
  const [box, sphere] = allParts(s);
  const steel = { ...instanceFromPreset('mSteel', 'INOX', s.scene.partSizeMm)!, name: 'Steel' };
  const wood = { ...instanceFromPreset('mWood', 'OAK_WHITE', s.scene.partSizeMm)!, name: 'Oak' };
  const unused = { ...instanceFromPreset('mUnused', 'ALU_ANOD', s.scene.partSizeMm)!, name: 'Unused' };
  return {
    ...s,
    scene: {
      ...s.scene,
      nodes: {
        ...s.scene.nodes,
        [box]: { ...s.scene.nodes[box], material: 'mSteel' },
        [sphere]: { ...s.scene.nodes[sphere], material: 'mWood', visible: !hideSphere },
      },
    },
    materials: { mSteel: steel, mWood: wood, mUnused: unused },
  };
}

const opts = (patch: Partial<SheetOptions> = {}): SheetOptions => ({ ...defaultSheetOptions(), ...patch });

describe('Y9 layout', () => {
  it('lays 10 balls out in 4 columns: 3 rows, the last one short, the page as wide as 4 balls and their gaps', () => {
    const o = opts({ columns: 4, ballPx: 200, gap: 20, labels: 'NAME', title: '' });
    const l = sheetLayout(10, o);
    expect(l.columns).toBe(4);
    expect(l.rows).toBe(3);
    expect(l.cells).toHaveLength(10);
    expect(l.width).toBe(2 * l.margin + 4 * 200 + 3 * 20);
    // Cells run along the row, then down; the ball sits at the grid's pitch.
    expect(l.cells[1].x - l.cells[0].x).toBe(220);
    expect(l.cells[4].x).toBe(l.cells[0].x);
    expect(l.cells[4].y).toBeGreaterThan(l.cells[0].y + 200);
    expect(l.cells[9].x).toBe(l.cells[1].x);
    // Height: margins, three rows of ball + text, two gaps.
    const cellH = (l.cells[4].y - l.cells[0].y) - 20;
    expect(l.height).toBe(2 * l.margin + 3 * cellH + 2 * 20);
    for (const c of l.cells) {
      expect(c.x).toBeGreaterThanOrEqual(l.margin);
      expect(c.x + 200).toBeLessThanOrEqual(l.width - l.margin);
      expect(c.y + 200).toBeLessThanOrEqual(l.height - l.margin);
    }
  });

  it('shrinks the columns to the number of balls, and gives an empty sheet a page of its own margins', () => {
    expect(sheetLayout(2, opts({ columns: 6 })).columns).toBe(2);
    expect(sheetLayout(1, opts({ columns: 6 })).rows).toBe(1);
    const none = sheetLayout(0, opts());
    expect(none.cells).toHaveLength(0);
    expect(none.width).toBeGreaterThan(0);
  });

  it('makes room for the title only when there is one, and for the lines under the ball only when asked', () => {
    const base = { columns: 3, ballPx: 160, gap: 16 } as const;
    const plain = sheetLayout(6, { ...base, labels: 'NONE', title: '' });
    const titled = sheetLayout(6, { ...base, labels: 'NONE', title: 'Catalogue' });
    const named = sheetLayout(6, { ...base, labels: 'NAME', title: '' });
    const two = sheetLayout(6, { ...base, labels: 'NAME_KEY', title: '' });
    expect(plain.titleBand).toBe(0);
    expect(titled.titleBand).toBeGreaterThan(0);
    expect(titled.height - plain.height).toBe(titled.titleBand);
    expect(titled.cells[0].y - plain.cells[0].y).toBe(titled.titleBand);
    expect(named.height).toBeGreaterThan(plain.height);
    // A second line adds one line height to each of the three rows... of two.
    expect(two.height - named.height).toBe(two.rows * two.lineHeight);
    // The words grow with the ball.
    expect(sheetLayout(1, opts({ ballPx: 512 })).fontPx).toBeGreaterThan(sheetLayout(1, opts({ ballPx: 96 })).fontPx);
    // The text sits under its ball, the title over everything.
    expect(named.cells[0].textY).toBeGreaterThan(named.cells[0].y + 160);
    expect(titled.titleY).toBeLessThan(titled.cells[0].y);
  });

  it('names the lines under a ball by the choice', () => {
    const e = { name: 'Oak', key: 'OAK_WHITE', family: 'Wood' };
    expect(labelLines(e, 'NONE')).toEqual([]);
    expect(labelLines(e, 'NAME')).toEqual(['Oak']);
    expect(labelLines(e, 'NAME_KEY')).toEqual(['Oak', 'OAK_WHITE']);
    expect(labelLines({ ...e, key: null }, 'NAME_KEY')).toEqual(['Oak']);
    expect(labelLines(e, 'NAME_FAMILY')).toEqual(['Oak', 'Wood']);
  });

  it('keeps the options inside their limits', () => {
    const c = cleanSheetOptions(opts({ columns: 99, ballPx: 3, gap: -5, title: `  ${'x'.repeat(200)}  ` }));
    expect(c.columns).toBe(12);
    expect(c.ballPx).toBe(64);
    expect(c.gap).toBe(0);
    expect(c.title).toHaveLength(80);
    expect(cleanSheetOptions(opts({ columns: Number.NaN })).columns).toBe(4);
  });

  it('names the file after the title, else the project', () => {
    expect(sheetFileName('Spring: oaks', 'Mug', 'PNG')).toBe('Spring-oaks-material-sheet.png');
    expect(sheetFileName('', 'My mug', 'PDF')).toBe('My-mug-material-sheet.pdf');
    expect(sheetFileName('', '', 'PNG')).toBe('repackshot-material-sheet.png');
  });
});

describe('Y9 which materials', () => {
  it('takes the ones the visible parts use, in tree order, and not the unused one', () => {
    const names = sheetEntries(project(), emptyLibrary(), 'PROJECT_VISIBLE', namer).map((e) => e.name);
    expect(names).toEqual(['Steel', 'Oak']);
  });

  it('leaves out the material of a hidden part', () => {
    const names = sheetEntries(project(true), emptyLibrary(), 'PROJECT_VISIBLE', namer).map((e) => e.name);
    expect(names).toEqual(['Steel']);
  });

  it('leaves the studio\'s set pieces out: their backdrop is not the product\'s, unless a part shares its material', () => {
    const s = project();
    const [box, sphere] = allParts(s);
    const backdrop = { ...instanceFromPreset('mBackdrop', 'ALU_ANOD', s.scene.partSizeMm)!, name: 'Backdrop' };
    // The sphere becomes a set piece with its own material; the box stays the product's.
    const withSet: ProjectState = {
      ...s,
      scene: { ...s.scene, nodes: { ...s.scene.nodes, [sphere]: { ...s.scene.nodes[sphere], material: 'mBackdrop', setPiece: { kind: 'BACKDROP', index: 0 } } } },
      materials: { ...s.materials, mBackdrop: backdrop },
    };
    expect(sheetEntries(withSet, emptyLibrary(), 'PROJECT_VISIBLE', namer).map((e) => e.name)).toEqual(['Steel']);
    expect(sheetEntries(withSet, emptyLibrary(), 'PROJECT_ALL', namer).map((e) => e.id)).not.toContain('mBackdrop');
    // A set piece in the product's own material keeps it on the sheet.
    const shared: ProjectState = { ...withSet, scene: { ...withSet.scene, nodes: { ...withSet.scene.nodes, [sphere]: { ...withSet.scene.nodes[sphere], material: 'mSteel' } } } };
    expect(sheetEntries(shared, emptyLibrary(), 'PROJECT_ALL', namer).map((e) => e.id)).toContain('mSteel');
    expect(box).toBeTruthy();
  });

  it('takes every material of the project, the unused one too', () => {
    const e = sheetEntries(project(true), emptyLibrary(), 'PROJECT_ALL', namer);
    expect(e.map((x) => x.id).sort()).toEqual(['mSteel', 'mUnused', 'mWood']);
    expect(e.find((x) => x.id === 'mSteel')!.key).toBe('INOX');
  });

  it('takes the library\'s materials, in its order, as materials ready to render', () => {
    const s = project();
    let lib = emptyLibrary();
    lib = addItem(lib, fromMaterialInstance(lib, s.materials.mWood, 'My oak', { now: 1 }));
    lib = addItem(lib, fromMaterialInstance(lib, s.materials.mSteel, 'My steel', { now: 2 }));
    const e = sheetEntries(createInitialState(), lib, 'LIBRARY', namer);
    expect(e.map((x) => x.name)).toEqual(['My oak', 'My steel']);
    expect(e[0].material.family).toBe(s.materials.mWood.family);
    expect(e[0].material.id).toBe(e[0].id);
    // A project with no part has nothing of its own.
    expect(sheetEntries(createInitialState(), lib, 'PROJECT_VISIBLE', namer)).toEqual([]);
  });
});

describe('Y9 the job plan', () => {
  const entries = sheetEntries(project(), emptyLibrary(), 'PROJECT_VISIBLE', namer);

  it('makes one tile per material, each a project of one ball with that material', () => {
    const tiles = sheetPlan(project(), entries, { shape: 'SPHERE', studio: 'NEUTRAL' });
    expect(tiles.map((t) => t.index)).toEqual([0, 1]);
    for (const [i, t] of tiles.entries()) {
      const parts = allParts(t.state);
      expect(parts).toHaveLength(1);
      const node = t.state.scene.nodes[parts[0]];
      expect(node.primitive?.kind).toBe('SPHERE');
      expect(node.material).toBe(SHEET_MATERIAL_ID);
      expect(t.state.materials[SHEET_MATERIAL_ID].family).toBe(entries[i].material.family);
      expect(t.state.materials[SHEET_MATERIAL_ID].params).toEqual(entries[i].material.params);
      expect(Object.keys(t.state.materials)).toEqual([SHEET_MATERIAL_ID]);
    }
  });

  it('keeps the wear and the labels of the material', () => {
    const s = project();
    const worn = { ...s.materials.mSteel, wear: { ...s.materials.mSteel.wear, enabled: true } } as typeof s.materials.mSteel;
    const [t] = sheetPlan(s, [{ id: 'mSteel', name: 'Steel', key: 'INOX', family: 'SIMPLE', material: worn }], { shape: 'SPHERE', studio: 'PROJECT' });
    expect(t.state.materials[SHEET_MATERIAL_ID].wear).toEqual(worn.wear);
    expect(t.state.materials[SHEET_MATERIAL_ID].textures).toEqual(worn.textures);
  });

  it('lights and frames every ball alike, square, with a fixed exposure', () => {
    const tiles = sheetPlan(project(), entries, { shape: 'SPHERE', studio: 'NEUTRAL' });
    const [a, b] = tiles.map((t) => t.state);
    expect(activeCamera(a)).toEqual(activeCamera(b));
    expect(a.studio.lights).toEqual(b.studio.lights);
    expect(a.studio.preset).toBe('GENERIC');
    expect(a.studio.floor).toBe(false);
    expect(activeCamera(a).aspect).toMatchObject({ w: 1, h: 1 });
    expect(a.image.exposureMode).toBe('MANUAL');
    expect(a.image.vignette).toBe(0);
    expect(a.section).toBeNull();
  });

  it('uses the project\'s studio, or the neutral one, as asked', () => {
    const s = project();
    const base = { ...s, studio: { ...s.studio, preset: 'JEWELLERY', lights: lightsFromRig('JEWELLERY', 'PRESET') } };
    const own = tileProject(base, entries[0], 'SPHERE', 'PROJECT');
    const neutral = tileProject(base, entries[0], 'SPHERE', 'NEUTRAL');
    expect(own.studio.preset).toBe('JEWELLERY');
    expect(own.studio.lights).toEqual(base.studio.lights);
    expect(neutral.studio.preset).toBe('GENERIC');
    expect(neutral.studio.lights).not.toEqual(base.studio.lights);
  });

  it('puts the material on the ball of a ball with a base, and on the cube of a rounded cube', () => {
    const base = tileProject(project(), entries[1], 'BALL_BASE', 'NEUTRAL');
    const parts = allParts(base).map((id) => base.scene.nodes[id]);
    expect(parts.map((n) => n.primitive?.kind).sort()).toEqual(['PEDESTAL', 'SPHERE']);
    expect(parts.find((n) => n.primitive?.kind === 'SPHERE')!.material).toBe(SHEET_MATERIAL_ID);
    expect(parts.find((n) => n.primitive?.kind === 'PEDESTAL')!.material).not.toBe(SHEET_MATERIAL_ID);
    const cube = tileProject(project(), entries[1], 'ROUNDED_CUBE', 'NEUTRAL');
    const node = cube.scene.nodes[allParts(cube)[0]];
    expect(node.primitive?.kind).toBe('BOX');
    expect(node.primitive!.params.bevel).toBeGreaterThan(0);
    expect(node.material).toBe(SHEET_MATERIAL_ID);
  });

  it('makes the ball as big as the project\'s part size, so patterns keep their scale', () => {
    const t = tileProject(project(), entries[0], 'SPHERE', 'NEUTRAL');
    expect(t.scene.partSizeMm).toBe(project().scene.partSizeMm);
    expect(t.scene.nodes[allParts(t)[0]].primitive!.params.radius).toBe(project().scene.partSizeMm / 2);
  });

  it('does not touch the project it is made from', () => {
    const s = project();
    const before = JSON.stringify({ n: s.scene.nodes, m: s.materials, c: s.camera, st: s.studio, i: s.image });
    sheetPlan(s, sheetEntries(s, emptyLibrary(), 'PROJECT_ALL', namer), { shape: 'BALL_BASE', studio: 'NEUTRAL' });
    expect(JSON.stringify({ n: s.scene.nodes, m: s.materials, c: s.camera, st: s.studio, i: s.image })).toBe(before);
  });
});

/** A surface that records what is drawn on it. */
function recorder(width: number, height: number): SheetSurface & { ops: string[] } {
  const ops: string[] = [];
  return {
    ops,
    width,
    height,
    fill: (rgb, x, y, w, h) => ops.push(`fill ${rgb.join(',')} ${x},${y} ${w}x${h}`),
    image: (img, x, y, w, h) => ops.push(`image ${(img as { name: string }).name} ${x},${y} ${w}x${h}`),
    measure: (text, size) => text.length * size * 0.5,
    text: (text, x, y, size, rgb, bold) => ops.push(`text ${text} ${x},${y} ${size} ${rgb.join(',')}${bold ? ' bold' : ''}`),
  };
}

describe('Y9 composing the sheet', () => {
  const entries: SheetEntry[] = [
    { id: 'a', name: 'Steel', key: 'INOX', family: 'Standard', material: {} as never },
    { id: 'b', name: 'Oak', key: null, family: 'Wood', material: {} as never },
    { id: 'c', name: 'Failed', key: null, family: 'Glass', material: {} as never },
  ];

  it('paints the background, the title, each ball in its cell and the names under them', () => {
    const o = opts({ columns: 2, ballPx: 100, gap: 10, labels: 'NAME_KEY', title: 'Sheet', background: 'BLACK' });
    const l = sheetLayout(3, o);
    const r = recorder(l.width, l.height);
    const runs = composeSheet(r, l, entries, [{ name: 'A' }, { name: 'B' }, null], o);
    expect(r.ops[0]).toBe(`fill ${SHEET_BACKGROUND_RGB.BLACK.join(',')} 0,0 ${l.width}x${l.height}`);
    expect(r.ops.filter((x) => x.startsWith('image'))).toEqual([`image A ${l.cells[0].x},${l.cells[0].y} 100x100`, `image B ${l.cells[1].x},${l.cells[1].y} 100x100`]);
    const words = runs.map((x) => x.text);
    expect(words).toEqual(['Sheet', 'Steel', 'INOX', 'Oak', 'Failed']);
    // Light ink on black, bold title and first line.
    expect(r.ops.find((x) => x.startsWith('text Sheet'))).toContain('235,235,235 bold');
    // The failed ball keeps its name and has no picture.
    expect(r.ops.some((x) => x.startsWith('text Failed'))).toBe(true);
  });

  it('cuts a name that does not fit with an ellipsis', () => {
    const m = (s: string) => s.length * 6;
    expect(fitText('short', 100, m)).toBe('short');
    const cut = fitText('A very long material name indeed', 100, m);
    expect(cut.endsWith('…')).toBe(true);
    expect(m(cut)).toBeLessThanOrEqual(100);
  });
});

describe('Y9 the job, run', () => {
  const state = project();
  const entries = sheetEntries(state, emptyLibrary(), 'PROJECT_ALL', namer);
  const tiles = sheetPlan(state, entries, { shape: 'SPHERE', studio: 'NEUTRAL' });

  function deps(over: Partial<SheetDeps> = {}) {
    const requests: FrameRequest[] = [];
    const surfaces: ReturnType<typeof recorder>[] = [];
    const d: SheetDeps = {
      async renderFrame(req) {
        requests.push(req);
        return { file: new Blob([`ball${requests.length}`]), display: null, width: req.width, height: req.height, samples: req.maxSamples, seconds: 0.1 } as FrameResult;
      },
      decode: async (file) => ({ name: await file.text() }),
      surface: (w, h) => {
        const r = recorder(w, h);
        surfaces.push(r);
        return r;
      },
      encode: async (_s, type) => new Blob([type === 'image/png' ? 'PNGDATA' : '\xff\xd8JPEG\xff\xd9'], { type }),
      ...over,
    };
    return { d, requests, surfaces };
  }

  it('renders one ball per material at the ball size, with the samples of the quality, and reports "Ball n of N"', async () => {
    const { d, requests, surfaces } = deps();
    const seen: string[] = [];
    const r = await runMaterialSheet(d, tiles, opts({ ballPx: 128, quality: 'FULL', columns: 3 }), (done, total) => seen.push(`${done}/${total}`));
    expect(requests).toHaveLength(3);
    expect(seen).toEqual(['0/3', '1/3', '2/3', '3/3']);
    for (const [i, q] of requests.entries()) {
      expect(q.width).toBe(128);
      expect(q.height).toBe(128);
      expect(q.maxSamples).toBe(SHEET_SAMPLES.FULL);
      expect(q.transparent).toBe(true);
      expect(q.finishBy).toBe('SAMPLES');
      // The right material and the same studio on every ball.
      expect(q.state).toBe(tiles[i].state);
      expect(q.state!.materials[SHEET_MATERIAL_ID].id).toBe(SHEET_MATERIAL_ID);
    }
    expect(requests[0].state!.studio.lights).toEqual(requests[2].state!.studio.lights);
    expect(r.rendered).toBe(3);
    expect(r.failed).toBe(0);
    expect(surfaces[0].ops.filter((x) => x.startsWith('image'))).toHaveLength(3);
    expect(await r.file.text()).toBe('PNGDATA');
    expect(r.width).toBe(surfaces[0].width);
  });

  it('uses the Fast samples when asked', () => {
    expect(tileRequest(tiles[0], opts({ quality: 'FAST', ballPx: 64 })).maxSamples).toBe(SHEET_SAMPLES.FAST);
    expect(SHEET_SAMPLES.FAST).toBeLessThan(SHEET_SAMPLES.FULL);
  });

  it('writes a PDF when asked, with the page of the sheet and the names in it', async () => {
    const { d } = deps();
    const r = await runMaterialSheet(d, tiles, opts({ output: 'PDF', title: 'Approvals', labels: 'NAME' }));
    const bytes = new Uint8Array(await r.file.arrayBuffer());
    const text = new TextDecoder('latin1').decode(bytes);
    expect(text.startsWith('%PDF-1.4')).toBe(true);
    expect(text).toContain('/Title (Approvals)');
    expect(text).toContain('(Steel) Tj');
    expect(await r.picture.text()).toBe('PNGDATA');
  });

  it('leaves the cell of a ball the engine failed on empty and counts it', async () => {
    let n = 0;
    const { d, surfaces } = deps({
      async renderFrame(req) {
        if (++n === 2) throw new Error('boom');
        return { file: new Blob(['x']), display: null, width: req.width, height: req.height, samples: 1, seconds: 0 } as FrameResult;
      },
    });
    const r = await runMaterialSheet(d, tiles, opts());
    expect(r.failed).toBe(1);
    expect(r.rendered).toBe(2);
    expect(surfaces[0].ops.filter((x) => x.startsWith('image'))).toHaveLength(2);
  });

  it('is an error, not an empty sheet, when the engine fails on every ball', async () => {
    const { d } = deps({
      async renderFrame() {
        throw new Error('no engine');
      },
    });
    await expect(runMaterialSheet(d, tiles, opts())).rejects.toThrow('no engine');
  });

  it('stops between balls when the signal fires, and makes nothing', async () => {
    const ctl = new AbortController();
    const { d, requests } = deps({
      async renderFrame(req) {
        if (requests0.length === 1) ctl.abort();
        requests0.push(req);
        return { file: new Blob(['x']), display: null, width: req.width, height: req.height, samples: 1, seconds: 0 } as FrameResult;
      },
    });
    const requests0: FrameRequest[] = [];
    await expect(runMaterialSheet(d, tiles, opts(), () => {}, ctl.signal)).rejects.toBeInstanceOf(SheetStopped);
    expect(requests0).toHaveLength(2);
    expect(requests).toHaveLength(0);
  });
});

describe('Y9 the PDF writer', () => {
  const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 0xff, 0xd9]);
  const bytes = writePdf({ width: 800, height: 600, jpeg, jpegWidth: 800, jpegHeight: 600, title: 'A (title)', text: [{ x: 40, y: 100, size: 16, text: 'Oak \\ (wood)' }] });
  const text = new TextDecoder('latin1').decode(bytes);

  it('starts with the header and ends with the trailer, startxref and EOF', () => {
    expect(text.startsWith('%PDF-1.4\n')).toBe(true);
    expect(text.endsWith('%%EOF\n')).toBe(true);
    expect(text).toMatch(/trailer\n<< \/Size 8 \/Root 1 0 R \/Info 7 0 R >>\nstartxref\n\d+\n%%EOF\n$/);
  });

  it('has a cross-reference table whose offsets point at each object', () => {
    const start = Number(/startxref\n(\d+)\n/.exec(text)![1]);
    expect(text.slice(start, start + 4)).toBe('xref');
    const lines = text.slice(start).split('\n');
    expect(lines[1]).toBe('0 8');
    expect(lines[2]).toBe('0000000000 65535 f ');
    for (let n = 1; n <= 7; n++) {
      const entry = lines[2 + n];
      expect(entry).toMatch(/^\d{10} 00000 n $/);
      const at = Number(entry.slice(0, 10));
      expect(text.slice(at, at + `${n} 0 obj`.length)).toBe(`${n} 0 obj`);
    }
  });

  it('embeds the image as it is, with its size and filter, and a page the size of the picture', () => {
    expect(text).toContain('/Subtype /Image /Width 800 /Height 600 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length 10');
    const at = text.indexOf('stream\nÿØ') + 'stream\n'.length;
    expect([...bytes.slice(at, at + jpeg.length)]).toEqual([...jpeg]);
    expect(text).toContain(`/MediaBox [0 0 ${800 * PDF_PT_PER_PX} ${600 * PDF_PT_PER_PX}]`);
    expect(text).toContain('/Type /Catalog /Pages 2 0 R');
    expect(text).toContain('/Kids [3 0 R] /Count 1');
  });

  it('declares each stream\'s length exactly', () => {
    for (const m of text.matchAll(/\/Length (\d+) >>\nstream\n/g)) {
      const from = (m.index ?? 0) + m[0].length;
      expect(text.slice(from + Number(m[1]), from + Number(m[1]) + '\nendstream'.length)).toBe('\nendstream');
    }
  });

  it('writes the text invisible, escaped, with the baseline flipped to the PDF\'s y', () => {
    expect(text).toContain('BT 3 Tr');
    expect(text).toContain('(Oak \\\\ \\(wood\\)) Tj');
    expect(text).toContain(`1 0 0 1 ${40 * PDF_PT_PER_PX} ${(600 - 100) * PDF_PT_PER_PX} Tm`);
    expect(text).toContain('/Title (A \\(title\\))');
    expect(pdfString('é€')).toBe('(é?)');
  });
});

describe('Y9 the entry points and the strings', () => {
  const keys = Object.keys(STRINGS.en).filter((k) => k.startsWith('sheet.') || k === 'menu.exportSheet' || k === 'dialog.exportSheet' || k === 'dialog.pdf') as StringKey[];

  it('has every sheet string in English and in Spanish, none empty', () => {
    expect(keys.length).toBeGreaterThan(40);
    for (const k of keys) {
      expect(tIn('en', k).length, k).toBeGreaterThan(0);
      expect(tIn('es', k).length, k).toBeGreaterThan(0);
    }
    // Every choice of every list has its word.
    for (const [prefix, values] of [
      ['sheet.source', ['PROJECT_VISIBLE', 'PROJECT_ALL', 'LIBRARY']],
      ['sheet.shape', ['SPHERE', 'BALL_BASE', 'ROUNDED_CUBE']],
      ['sheet.studio', ['PROJECT', 'NEUTRAL']],
      ['sheet.labels', ['NONE', 'NAME', 'NAME_KEY', 'NAME_FAMILY']],
      ['sheet.bg', ['WHITE', 'GREY', 'BLACK']],
      ['sheet.quality', ['FAST', 'FULL']],
      ['sheet.output', ['PNG', 'PDF']],
    ] as const) {
      for (const v of values) expect(keys, `${prefix}.${v}`).toContain(`${prefix}.${v}`);
    }
    expect(tIn('en', 'sheet.progress', { done: 3, total: 24 })).toBe('Ball 3 of 24…');
    expect(tIn('es', 'sheet.progress', { done: 3, total: 24 })).toBe('Bola 3 de 24…');
  });

  it('is in the palette', () => {
    const ctx = { store: createStore(project()), ui: createUiStore(), services: {} as AppServices } as unknown as Ctx;
    expect(paletteItems(ctx).map((i) => i.id)).toContain('action:materialSheet');
  });
});
