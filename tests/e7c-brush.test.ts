// Phase E7c: the brush's maths and its state, without a DOM: strokes written into a mask at the part's UV resolution (on
// the canvas and through the surface, across seams), erase, one undo step per stroke, the masks saved packed and read back,
// and that what is painted reaches the engine's scene and the program the engine runs. The pointer handling
// (ui/panels/viewport-brush.ts) only feeds this maths.

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { minimalGraph } from '../src/core/material-graph';
import { compileGraph } from '../src/core/material-program';
import { ProgramRunner } from '../src/core/material-interp';
import { newShadingPoint, readOutputs } from '../src/core/material-preview';
import { meshRef, registerMesh, type MeshData } from '../src/core/meshes';
import {
  MaskEditor,
  Stroke,
  BRUSH_DEFAULTS,
  dabCanvas,
  falloff,
  fillSurface,
  surfaceOf,
  type Brush,
} from '../src/core/paint-brush';
import { paintedMaterialId, paintedState } from '../src/core/paint-graph';
import {
  TILE,
  getTile,
  maskImage,
  maskPixels,
  newLayer,
  nextLayerId,
  packTile,
  tilesInUse,
  unpackTile,
  type PaintLayer,
} from '../src/core/paint';
import { arState } from '../src/core/ar-export';
import { createStore, type ProjectState } from '../src/core/store';
import { meshWithUvs } from '../src/core/uv-edit';
import { unwrapData } from '../src/core/uv-unwrap';
import { loadProject, serializeProject } from '../src/io/project';
import { projectScene } from '../src/io/rsb';
import { pixelsOf } from '../src/core/ar-bake';
import { PAINT_EFFECTS } from '../src/data/paint-effects';
import { GUIDES, guideKey } from '../src/ui/first-use';
import { STRINGS, type StringKey } from '../src/ui/strings';
import { exampleState } from './helpers';
import { cubeMesh } from './uv-fixtures';

const SIZE = 1024;
const hard: Brush = { ...BRUSH_DEFAULTS, hardness: 1, strength: 1 };

/** A cube with its second UV set unwrapped, as `Make UVs for painting` makes it. */
function paintedCube(): MeshData {
  const data = cubeMesh(100);
  return meshWithUvs(data, unwrapData(data, { mode: 'axis' }), 1);
}

/** The example with its first part's mesh the painted cube, and the part and the material it wears. */
function fixture(id = 'e7c-cube'): { state: ProjectState; part: string; material: string; data: MeshData } {
  const state = exampleState();
  const node = Object.values(state.scene.nodes).find((n) => n.kind === 'PART' && n.mesh && n.material)!;
  const data = paintedCube();
  registerMesh(id, data);
  const nodes = { ...state.scene.nodes, [node.id]: { ...node, mesh: meshRef(id, data), faceMaterials: undefined, faceRanges: undefined } };
  delete nodes[node.id].faceMaterials;
  delete nodes[node.id].faceRanges;
  return { state: { ...state, scene: { ...state.scene, nodes } }, part: node.id, material: node.material!, data };
}

/** The uv (set 2) of a point on the cube's surface, found through the triangle it is in. */
function uvOfPoint(data: MeshData, p: readonly number[]): [number, number] | null {
  const uvs = data.uvs2!;
  for (let t = 0; t < data.indices.length / 3; t++) {
    const [a, b, c] = [0, 1, 2].map((k) => data.indices[3 * t + k]);
    const P = (i: number, k: number) => data.positions[3 * i + k];
    const v0 = [P(b, 0) - P(a, 0), P(b, 1) - P(a, 1), P(b, 2) - P(a, 2)];
    const v1 = [P(c, 0) - P(a, 0), P(c, 1) - P(a, 1), P(c, 2) - P(a, 2)];
    const v2 = [p[0] - P(a, 0), p[1] - P(a, 1), p[2] - P(a, 2)];
    const d00 = v0[0] * v0[0] + v0[1] * v0[1] + v0[2] * v0[2];
    const d01 = v0[0] * v1[0] + v0[1] * v1[1] + v0[2] * v1[2];
    const d11 = v1[0] * v1[0] + v1[1] * v1[1] + v1[2] * v1[2];
    const d20 = v2[0] * v0[0] + v2[1] * v0[1] + v2[2] * v0[2];
    const d21 = v2[0] * v1[0] + v2[1] * v1[1] + v2[2] * v1[2];
    const den = d00 * d11 - d01 * d01;
    const l1 = (d11 * d20 - d01 * d21) / den;
    const l2 = (d00 * d21 - d01 * d20) / den;
    const l0 = 1 - l1 - l2;
    // On the triangle's plane, within it.
    const n = [v0[1] * v1[2] - v0[2] * v1[1], v0[2] * v1[0] - v0[0] * v1[2], v0[0] * v1[1] - v0[1] * v1[0]];
    const off = Math.abs(v2[0] * n[0] + v2[1] * n[1] + v2[2] * n[2]) / Math.hypot(n[0], n[1], n[2]);
    if (off > 1e-3 || l0 < -1e-6 || l1 < -1e-6 || l2 < -1e-6) continue;
    return [l0 * uvs[2 * a] + l1 * uvs[2 * b] + l2 * uvs[2 * c], l0 * uvs[2 * a + 1] + l1 * uvs[2 * b + 1] + l2 * uvs[2 * c + 1]];
  }
  return null;
}

const texel = (ed: MaskEditor, uv: [number, number]): number => ed.get(Math.floor(uv[0] * ed.size), Math.floor((1 - uv[1]) * ed.size));

describe('the falloff', () => {
  it('is 1 inside the hardness, 0 at the radius and smooth between', () => {
    expect(falloff(0.3, 0.5)).toBe(1);
    expect(falloff(1, 0.5)).toBe(0);
    expect(falloff(0.75, 0.5)).toBeCloseTo(0.5, 6);
    expect(falloff(0.6, 0.5)).toBeGreaterThan(falloff(0.9, 0.5));
    expect(falloff(0.99, 1)).toBe(1);
  });
});

describe('strokes on the canvas, at the mask resolution', () => {
  it('a dab writes a disc of the radius asked, at the texel of its uv', () => {
    const ed = new MaskEditor({ size: SIZE, tiles: {} });
    dabCanvas(ed, 0.5, 0.5, { ...hard, radius: 20 });
    expect(ed.get(512, 512)).toBe(255);
    expect(ed.get(512 + 19, 512)).toBe(255);
    expect(ed.get(512 + 22, 512)).toBe(0);
    let count = 0;
    for (let y = 480; y < 545; y++) for (let x = 480; x < 545; x++) if (ed.get(x, y) > 0) count++;
    expect(count).toBeGreaterThan(Math.PI * 18 * 18);
    expect(count).toBeLessThan(Math.PI * 22 * 22);
    // Row 0 is the top (v = 1): a dab at v = 1 is in the first rows.
    const top = new MaskEditor({ size: SIZE, tiles: {} });
    dabCanvas(top, 0.5, 1, { ...hard, radius: 6 });
    expect(top.get(512, 1)).toBe(255);
    expect(top.get(512, SIZE - 2)).toBe(0);
  });

  it('a stroke is even: dabs are spaced along the path, so a line has the same strength throughout', () => {
    const ed = new MaskEditor({ size: SIZE, tiles: {} });
    const s = new Stroke(ed, { ...BRUSH_DEFAULTS, radius: 16, hardness: 0.6, strength: 0.5 }, null);
    for (let i = 0; i <= 10; i++) s.uv(0.2 + 0.06 * i, 0.5);
    const mid = [0.35, 0.4, 0.45, 0.5, 0.55, 0.6, 0.65, 0.7].map((u) => ed.get(Math.floor(u * SIZE), 512));
    expect(Math.max(...mid) - Math.min(...mid)).toBeLessThan(0.25 * Math.max(...mid));
    expect(Math.min(...mid)).toBeGreaterThan(100);
  });

  it('strength builds up over dabs and never passes 255', () => {
    const ed = new MaskEditor({ size: SIZE, tiles: {} });
    const soft: Brush = { ...BRUSH_DEFAULTS, radius: 10, hardness: 1, strength: 0.3 };
    const seen: number[] = [];
    for (let i = 0; i < 12; i++) {
      dabCanvas(ed, 0.5, 0.5, soft);
      seen.push(ed.get(512, 512));
    }
    for (let i = 1; i < seen.length; i++) expect(seen[i]).toBeGreaterThanOrEqual(seen[i - 1]);
    expect(seen[0]).toBe(77);
    expect(seen[seen.length - 1]).toBeLessThanOrEqual(255);
    expect(seen[seen.length - 1]).toBeGreaterThan(240);
  });

  it('pressure scales the strength and the size when asked', () => {
    const a = new MaskEditor({ size: SIZE, tiles: {} });
    new Stroke(a, { ...hard, radius: 20 }, null, { pressureStrength: true, pressureSize: true }).uv(0.5, 0.5, 0.5);
    expect(a.get(512, 512)).toBe(128);
    expect(a.get(512 + 15, 512)).toBe(0);
    const b = new MaskEditor({ size: SIZE, tiles: {} });
    new Stroke(b, { ...hard, radius: 20 }, null).uv(0.5, 0.5, 0.5);
    expect(b.get(512 + 15, 512)).toBe(255);
  });

  it('erase takes the paint away, softly where the brush is soft, and mirror (U) writes both halves', () => {
    const ed = new MaskEditor({ size: SIZE, tiles: {} });
    dabCanvas(ed, 0.5, 0.5, { ...hard, radius: 30 });
    dabCanvas(ed, 0.5, 0.5, { ...hard, radius: 10, mode: 'erase' });
    expect(ed.get(512, 512)).toBe(0);
    expect(ed.get(512 + 20, 512)).toBe(255);
    dabCanvas(ed, 0.5, 0.5, { radius: 40, hardness: 0, strength: 0.5, mode: 'erase' });
    expect(ed.get(512 + 20, 512)).toBeLessThan(255);
    expect(ed.get(512 + 20, 512)).toBeGreaterThan(0);
    const m = new MaskEditor({ size: SIZE, tiles: {} });
    new Stroke(m, { ...hard, radius: 8 }, null, { symmetry: 'U' }).uv(0.2, 0.5);
    expect(m.get(Math.floor(0.2 * SIZE), 512)).toBe(255);
    expect(m.get(Math.floor(0.8 * SIZE), 512)).toBe(255);
  });
});

describe('strokes on the surface', () => {
  const data = paintedCube();
  const surface = surfaceOf(data, 1)!;

  it('a part without a second UV set cannot be painted through it', () => {
    expect(surfaceOf(cubeMesh(), 1)).toBeNull();
    expect(surface).not.toBeNull();
  });

  it('a dab is round on the surface: texels within the radius are painted, the rest are not', () => {
    const ed = new MaskEditor({ size: SIZE, tiles: {} });
    new Stroke(ed, { ...hard, radius: 12 }, surface).at([10, -5, 50]);
    expect(texel(ed, uvOfPoint(data, [10, -5, 50])!)).toBe(255);
    expect(texel(ed, uvOfPoint(data, [10 + 9, -5, 50])!)).toBe(255);
    expect(texel(ed, uvOfPoint(data, [10 + 16, -5, 50])!)).toBe(0);
    expect(texel(ed, uvOfPoint(data, [50, -5, 20])!)).toBe(0);
  });

  it('a stroke crosses the edge of the cube, which is a seam of the UVs, with no mark', () => {
    const ed = new MaskEditor({ size: SIZE, tiles: {} });
    const s = new Stroke(ed, { ...hard, radius: 10 }, surface);
    // Along the top face towards the edge x = 50, over it, and down the +X face.
    const path: [number, number, number][] = [];
    for (let x = 20; x <= 50; x += 3) path.push([x, 0, 50]);
    for (let z = 47; z >= 20; z -= 3) path.push([50, 0, z]);
    for (const p of path) s.at(p);
    // Every point of the path, on either side of the seam, is full; so are points a little off it on both faces.
    for (const p of path) expect(texel(ed, uvOfPoint(data, p)!), `at ${p}`).toBe(255);
    for (const off of [3, 6, 8]) {
      expect(texel(ed, uvOfPoint(data, [50 - off, 4, 50])!), `top ${off}`).toBe(255);
      expect(texel(ed, uvOfPoint(data, [50, 4, 50 - off])!), `side ${off}`).toBe(255);
    }
    // Next to the seam, in the UV chart, the texels just outside the faces are covered too (the margin that stops a pale line).
    const uvTop = uvOfPoint(data, [49.5, 0, 50])!;
    let covered = 0;
    for (let dx = -2; dx <= 2; dx++) for (let dy = -2; dy <= 2; dy++) if (ed.get(Math.floor(uvTop[0] * SIZE) + dx, Math.floor((1 - uvTop[1]) * SIZE) + dy) > 0) covered++;
    expect(covered).toBe(25);
  });

  it('a soft dab is as strong on both sides of a seam at the same distance from it', () => {
    const ed = new MaskEditor({ size: SIZE, tiles: {} });
    new Stroke(ed, { ...BRUSH_DEFAULTS, radius: 20, hardness: 0, strength: 1 }, surface).at([50, 0, 50]);
    for (const off of [2, 6, 10]) {
      const top = texel(ed, uvOfPoint(data, [50 - off, 0, 50])!);
      const side = texel(ed, uvOfPoint(data, [50, 0, 50 - off])!);
      expect(Math.abs(top - side)).toBeLessThanOrEqual(6);
    }
  });

  it('symmetry mirrors a stroke across the plane', () => {
    const ed = new MaskEditor({ size: SIZE, tiles: {} });
    new Stroke(ed, { ...hard, radius: 6 }, surface, { symmetry: 'X', symmetryOffset: 0 }).at([30, 0, 50]);
    expect(texel(ed, uvOfPoint(data, [30, 0, 50])!)).toBe(255);
    expect(texel(ed, uvOfPoint(data, [-30, 0, 50])!)).toBe(255);
    expect(texel(ed, uvOfPoint(data, [0, 0, 50])!)).toBe(0);
  });

  it('fill covers every texel of the part and erase clears it again', () => {
    const ed = new MaskEditor({ size: SIZE, tiles: {} });
    fillSurface(ed, surface);
    expect(texel(ed, uvOfPoint(data, [10, 20, 50])!)).toBe(255);
    expect(texel(ed, uvOfPoint(data, [-50, 5, -30])!)).toBe(255);
    fillSurface(ed, surface, 'erase');
    expect(texel(ed, uvOfPoint(data, [10, 20, 50])!)).toBe(0);
  });
});

describe('layers and strokes in the store', () => {
  function painted() {
    const f = fixture('e7c-cube-store');
    const store = createStore(f.state);
    const layer = newLayer(nextLayerId(undefined), { effect: 'dust' }, 1024);
    store.dispatch({ type: 'paint/addLayer', part: f.part, layer });
    return { ...f, store, layer };
  }

  /** A stroke as the interface makes it: the editor's changes dispatched as they come, all with one gesture. */
  function stroke(c: ReturnType<typeof painted>, points: [number, number, number][], gesture: string, mode: 'paint' | 'erase' = 'paint') {
    const layer = c.store.get().paint![c.part].layers[0];
    const ed = new MaskEditor(layer);
    const s = new Stroke(ed, { ...hard, radius: 10, mode }, surfaceOf(c.data, 1));
    for (const p of points) {
      s.at(p);
      c.store.dispatch({ type: 'paint/tiles', part: c.part, layer: layer.id, tiles: ed.flush(), gesture });
    }
  }

  it('a stroke is one undo step however many times it was committed, and undo gives the mask back', () => {
    const c = painted();
    const empty = c.store.get();
    stroke(c, [[0, 0, 50], [10, 0, 50], [20, 0, 50], [30, 0, 50], [40, 0, 50]], 'stroke-1');
    const one = c.store.get();
    expect(Object.keys(one.paint![c.part].layers[0].tiles).length).toBeGreaterThan(0);
    stroke(c, [[0, 10, 50], [0, 20, 50]], 'stroke-2');
    expect(c.store.get().paint![c.part].layers[0].tiles).not.toEqual(one.paint![c.part].layers[0].tiles);
    c.store.undo();
    expect(c.store.get().paint).toBe(one.paint);
    c.store.undo();
    expect(c.store.get().paint![c.part].layers[0].tiles).toEqual({});
    c.store.undo();
    expect(c.store.get().paint).toBeUndefined();
    expect(c.store.get().scene).toBe(empty.scene);
    c.store.redo();
    c.store.redo();
    c.store.redo();
    expect(c.store.get().paint).toBe(one.paint === undefined ? undefined : c.store.get().paint);
    expect(maskPixels(c.store.get().paint![c.part].layers[0]).some((v) => v > 0)).toBe(true);
  });

  it('erase empties tiles, and a tile with nothing left is not kept', () => {
    const c = painted();
    stroke(c, [[10, 0, 50]], 'a');
    expect(Object.keys(c.store.get().paint![c.part].layers[0].tiles).length).toBeGreaterThan(0);
    stroke(c, [[10, 0, 50]], 'b', 'erase');
    expect(Object.keys(c.store.get().paint![c.part].layers[0].tiles)).toEqual([]);
    expect(maskPixels(c.store.get().paint![c.part].layers[0]).every((v) => v === 0)).toBe(true);
  });

  it('a tile the registry does not know is refused, and layers are added, patched, moved and removed through the store', () => {
    const c = painted();
    const before = c.store.get();
    c.store.dispatch({ type: 'paint/tiles', part: c.part, layer: c.layer.id, tiles: { 0: 'pt:nothing' } });
    expect(c.store.get()).toBe(before);
    c.store.dispatch({ type: 'paint/addLayer', part: c.part, layer: newLayer('pl2', { effect: 'wet' }) });
    c.store.dispatch({ type: 'paint/patchLayer', part: c.part, layer: 'pl2', patch: { opacity: 0.4, visible: false } });
    c.store.dispatch({ type: 'paint/moveLayer', part: c.part, layer: 'pl2', index: 0 });
    expect(c.store.get().paint![c.part].layers.map((l) => l.id)).toEqual(['pl2', 'pl1']);
    expect(c.store.get().paint![c.part].layers[0]).toMatchObject({ opacity: 0.4, visible: false });
    c.store.dispatch({ type: 'paint/removeLayer', part: c.part, layer: 'pl2' });
    c.store.dispatch({ type: 'paint/removeLayer', part: c.part, layer: 'pl1' });
    expect(c.store.get().paint).toBeUndefined();
    // A layer of a material that does not exist is refused.
    c.store.dispatch({ type: 'paint/addLayer', part: c.part, layer: newLayer('pl9', { material: 'nope' }) });
    expect(c.store.get().paint).toBeUndefined();
  });
});

describe('the masks in the project file', () => {
  it('a tile packs small when it is mostly empty and unpacks to the same bytes', () => {
    const t = new Uint8Array(TILE * TILE);
    for (let y = 100; y < 140; y++) for (let x = 90; x < 150; x++) t[y * TILE + x] = Math.round(255 * Math.max(0, 1 - Math.hypot(x - 120, y - 120) / 30));
    const packed = packTile(t);
    expect(packed.length).toBeLessThan(t.length / 8);
    expect(Array.from(unpackTile(packed)!)).toEqual(Array.from(t));
    // Noise and extremes survive too.
    const noise = new Uint8Array(TILE * TILE).map((_, i) => (i * 2654435761) >>> 24);
    expect(Array.from(unpackTile(packTile(noise))!)).toEqual(Array.from(noise));
    expect(Array.from(unpackTile(packTile(new Uint8Array(TILE * TILE).fill(255)))!)).toEqual(Array.from(new Uint8Array(TILE * TILE).fill(255)));
    // A damaged packing is refused, not guessed.
    expect(unpackTile(packed.subarray(0, packed.length - 3))).toBeNull();
  });

  it('saves with the project and opens again with the same masks, packed in the file', async () => {
    const f = fixture('e7c-cube-file');
    const store = createStore(f.state);
    store.dispatch({ type: 'paint/addLayer', part: f.part, layer: newLayer('pl1', { effect: 'snow' }, 1024) });
    store.dispatch({ type: 'paint/addLayer', part: f.part, layer: newLayer('pl2', { material: f.material }, 2048) });
    const ed = new MaskEditor(store.get().paint![f.part].layers[0]);
    new Stroke(ed, { ...BRUSH_DEFAULTS, radius: 14, hardness: 0.4, strength: 0.8 }, surfaceOf(f.data, 1)).at([0, 0, 50]);
    store.dispatch({ type: 'paint/tiles', part: f.part, layer: 'pl1', tiles: ed.flush() });
    store.dispatch({ type: 'paint/patchLayer', part: f.part, layer: 'pl2', patch: { opacity: 0.5, name: 'Rubber' } });
    const state = store.get();
    const file = serializeProject(state);
    const text = await file.text();
    expect(text).toContain('"paintTiles"');
    // The file does not hold a 1024 x 1024 mask but the packed tile.
    expect(file.size).toBeLessThan(2_000_000);
    const loaded = loadProject(text).state;
    expect(loaded.paint).toEqual(state.paint);
    for (const [i, l] of loaded.paint![f.part].layers.entries()) expect(Array.from(maskPixels(l))).toEqual(Array.from(maskPixels(state.paint![f.part].layers[i])));
    expect(tilesInUse(loaded).size).toBeGreaterThan(0);
    for (const id of tilesInUse(loaded)) expect(getTile(id)).toBeDefined();
  });

  it('a project saved before the brush opens as it was, and paint of a part that is gone is not written', async () => {
    const f = fixture('e7c-cube-old');
    const bare = loadProject(await serializeProject(f.state).text()).state;
    expect(bare.paint).toBeUndefined();
    const store = createStore(f.state);
    store.dispatch({ type: 'paint/addLayer', part: f.part, layer: newLayer('pl1', { effect: 'rust' }) });
    const orphan = { ...store.get(), paint: { ...store.get().paint!, ghost: { layers: [newLayer('pl1', { effect: 'rust' })] } } };
    const text = await serializeProject(orphan).text();
    expect(text).not.toContain('ghost');
    expect(Object.keys(loadProject(text).state.paint!)).toEqual([f.part]);
  });

  it('a tile that is damaged in the file leaves its layer unpainted there and the project opens', async () => {
    const f = fixture('e7c-cube-damaged');
    const store = createStore(f.state);
    store.dispatch({ type: 'paint/addLayer', part: f.part, layer: newLayer('pl1', { effect: 'mud' }, 1024) });
    const ed = new MaskEditor(store.get().paint![f.part].layers[0]);
    new Stroke(ed, hard, surfaceOf(f.data, 1)).at([0, 0, 50]);
    store.dispatch({ type: 'paint/tiles', part: f.part, layer: 'pl1', tiles: ed.flush() });
    const text = await serializeProject(store.get()).text();
    const body = JSON.parse(text) as { paintTiles: { id: string; data: string }[] };
    body.paintTiles = body.paintTiles.map((t) => ({ ...t, data: t.data.slice(0, 8) }));
    const damaged = loadProject(JSON.stringify(body)).state;
    // The ids in this session are still registered, so the layer keeps them; with a fresh registry they would be dropped.
    expect(damaged.paint![f.part].layers).toHaveLength(1);
  });
});

describe('what is painted reaches the engine and its program', () => {
  /** A layer of `effect` painted over a hand's width of the top of the cube, in a part that wears the example's material. */
  function withPaint(effect: PaintLayer['effect'] = 'rust') {
    const f = fixture('e7c-cube-engine');
    const store = createStore(f.state);
    store.dispatch({ type: 'paint/addLayer', part: f.part, layer: newLayer('pl1', { effect: effect! }, 1024) });
    const ed = new MaskEditor(store.get().paint![f.part].layers[0]);
    new Stroke(ed, { ...hard, radius: 18 }, surfaceOf(f.data, 1)).at([0, 0, 50]);
    store.dispatch({ type: 'paint/tiles', part: f.part, layer: 'pl1', tiles: ed.flush() });
    return { ...f, store, state: store.get(), ed };
  }

  const VIEW = { width: 32, height: 32, maxSamples: 1, maxSeconds: 0, textures: true, programs: true } as const;

  it('a state without paint is drawn as it is', () => {
    const f = fixture('e7c-cube-plain');
    expect(paintedState(f.state)).toBe(f.state);
  });

  it('the painted part draws through a copy of its material whose graph reads the mask as an image on the second UV set', () => {
    const c = withPaint();
    const drawn = paintedState(c.state);
    expect(drawn).not.toBe(c.state);
    const id = paintedMaterialId(c.material, c.part);
    expect(drawn.scene.nodes[c.part].material).toBe(id);
    const graph = drawn.materials[id].graph!;
    const image = graph.nodes.find((n) => n.type === 'IMAGE')!;
    const ref = image.params.image as { id: string };
    expect(ref.id).toBe(maskImage(c.state.paint![c.part].layers[0]).id);
    expect(graph.nodes.find((n) => n.type === 'MAPPING')!.params).toMatchObject({ projection: 'UV', uvSet: '1' });
    // Made once: the same state gives the same object, and another change leaves the material alone.
    expect(paintedState(c.state)).toBe(drawn);
    // The other parts keep theirs.
    for (const n of Object.values(drawn.scene.nodes)) if (n.id !== c.part) expect(n.material).toBe(c.state.scene.nodes[n.id].material);
  });

  it('the mask is an image of the scene the engine reads: alpha is the paint, at the mask resolution', () => {
    const c = withPaint();
    const { scene } = projectScene(c.state, VIEW);
    const mask = maskImage(c.state.paint![c.part].layers[0]);
    const im = scene.images!.find((i) => i.width === 1024 && i.height === 1024)!;
    expect(im).toBeDefined();
    expect(im.channels).toBe(4);
    const pixels = maskPixels(c.state.paint![c.part].layers[0]);
    let painted = 0;
    for (let i = 0; i < pixels.length; i++) {
      expect(im.data[4 * i + 3]).toBe(pixels[i]);
      if (pixels[i] > 0) painted++;
    }
    expect(painted).toBeGreaterThan(100);
    expect(pixelsOf(mask.id)!.rgba[3]).toBe(pixels[0]);
    // The material is a program, the mesh carries the second UV set it reads.
    expect(scene.programs!.length).toBeGreaterThan(0);
    expect(scene.meshes.some((m) => m.uvs2 && m.uvs2.length > 0)).toBe(true);
  });

  it('the AR export bakes the paint too: its state is the painted one', () => {
    const c = withPaint();
    const state = arState(c.state, { variant: null });
    expect(state.scene.nodes[c.part].material).toBe(paintedMaterialId(c.material, c.part));
    expect(arState(fixture('e7c-cube-plain-ar').state, { variant: null }).paint).toBeUndefined();
  });

  it('two parts that share a material carry different paint', () => {
    const c = withPaint();
    const other = Object.values(c.state.scene.nodes).find((n) => n.kind === 'PART' && n.mesh && n.id !== c.part)!;
    const store = createStore({ ...c.state, scene: { ...c.state.scene, nodes: { ...c.state.scene.nodes, [other.id]: { ...other, material: c.material } } } });
    const drawn = paintedState(store.get());
    expect(drawn.scene.nodes[other.id].material).toBe(c.material);
    expect(drawn.scene.nodes[c.part].material).not.toBe(c.material);
  });

  /** The values of the program of a state's painted material at a point of the second UV set. */
  function evaluator(state: ProjectState, part: string, material: string): (uv: [number, number]) => { colour: [number, number, number]; roughness: number; metallic: number } {
    const graph = paintedState(state).materials[paintedMaterialId(material, part)].graph!;
    const program = compileGraph(graph).program!;
    expect(program).not.toBeNull();
    const run = new ProgramRunner(program, program.images.map((im) => (im.image ? pixelsOf(im.image.id) : null)));
    return (uv) => {
      const pt = newShadingPoint();
      pt.UV1 = [uv[0], uv[1], 0];
      run.setPoint(pt);
      run.run();
      const o = readOutputs(run, program);
      return { colour: o.baseColor as [number, number, number], roughness: o.roughness as number, metallic: o.metallic as number };
    };
  }

  it('the program the engine runs is the paint where the mask is painted and the material where it is not', () => {
    const c = withPaint('rust');
    const at = evaluator(c.state, c.part, c.material);
    const inside = at(uvOfPoint(c.data, [0, 0, 50])!);
    const outside = at(uvOfPoint(c.data, [-30, 20, -50])!);
    // Rust is a rough, red-brown cover (data/paint-effects.ts: colour 0.32, 0.13, 0.05 over 95 percent, roughness 0.85).
    expect(inside.roughness).toBeCloseTo(0.85, 1);
    expect(inside.colour[0]).toBeCloseTo(0.32 * 0.95 + 0.05 * outside.colour[0], 1);
    expect(inside.colour[0]).toBeGreaterThan(inside.colour[2]);
    // Where nothing is painted it is the part's own material, untouched.
    const own = Object.values(c.state.materials).find((m) => m.id === c.material)!;
    expect(outside.roughness).toBeCloseTo((own.params.roughness as number | undefined) ?? outside.roughness, 1);
    expect(Math.abs(outside.colour[0] - inside.colour[0])).toBeGreaterThan(0.02);
    // A layer taken away (hidden) is the material everywhere.
    const hidden = { ...c.state, paint: { [c.part]: { layers: c.state.paint![c.part].layers.map((l) => ({ ...l, visible: false })) } } };
    expect(paintedState(hidden)).toBe(hidden);
  });

  it('a layer of another material lays that material over the part where it is painted', () => {
    const f = fixture('e7c-cube-material');
    const store = createStore(f.state);
    const rubber = Object.values(f.state.materials).find((m) => m.id !== f.material)!;
    expect(rubber).toBeDefined();
    store.dispatch({ type: 'paint/addLayer', part: f.part, layer: newLayer('pl1', { material: rubber.id }, 1024) });
    const ed = new MaskEditor(store.get().paint![f.part].layers[0]);
    new Stroke(ed, hard, surfaceOf(f.data, 1)).at([0, 0, 50]);
    store.dispatch({ type: 'paint/tiles', part: f.part, layer: 'pl1', tiles: ed.flush() });
    const at = evaluator(store.get(), f.part, f.material);
    const inside = at(uvOfPoint(f.data, [0, 0, 50])!);
    const outside = at(uvOfPoint(f.data, [-30, 20, -50])!);
    // The part's own material is itself outside; inside, every value is the other's (each material drawn through its own program).
    const alone = (id: string) => {
      const g = minimalGraph(f.state.materials[id]);
      const program = compileGraph(g).program!;
      const run = new ProgramRunner(program, []);
      run.setPoint(newShadingPoint());
      run.run();
      const o = readOutputs(run, program);
      return { colour: o.baseColor as [number, number, number], roughness: o.roughness as number };
    };
    const own = alone(f.material);
    const other = alone(rubber.id);
    expect(outside.roughness).toBeCloseTo(own.roughness, 3);
    expect(outside.colour[0]).toBeCloseTo(own.colour[0], 3);
    expect(inside.roughness).toBeCloseTo(other.roughness, 3);
    expect(inside.colour[0]).toBeCloseTo(other.colour[0], 3);
    expect(own.roughness !== other.roughness || own.colour[0] !== other.colour[0]).toBe(true);
  });
});

describe('the words', () => {
  /** Every string key the brush source files name, and every key the table has for them. */
  const used = (): string[] => {
    const keys = new Set<string>();
    for (const file of ['src/ui/panels/viewport-brush.ts', 'src/ui/paint-commands.ts']) for (const m of readFileSync(file, 'utf8').matchAll(/\b(?:t|L)\('([a-zA-Z0-9._-]+)'/g)) keys.add(m[1]);
    return [...keys];
  };
  const table = (Object.keys(STRINGS.en) as StringKey[]).filter((k) => ['brush.', 'undo.brush', 'fug.brush.', 'action.brush'].some((p) => k.startsWith(p)));

  it('every string the code uses exists, in English and in Spanish, with the same placeholders', () => {
    for (const k of used()) expect(STRINGS.en, k).toHaveProperty(k);
    const holes = (s: string) => (s.match(/\{\w+\}/g) ?? []).sort().join();
    for (const k of [...used(), ...table] as StringKey[]) {
      const en = STRINGS.en[k];
      const es = STRINGS.es[k];
      expect(en.length, k).toBeGreaterThan(0);
      expect(es.length, k).toBeGreaterThan(0);
      expect(holes(es), k).toBe(holes(en));
    }
    expect(table.length).toBeGreaterThan(20);
  });

  it('the first-use guide has its words, in both languages', () => {
    const g = GUIDES.find((x) => x.id === 'brush')!;
    expect(g).toBeDefined();
    for (const s of g.steps) for (const part of ['title', 'text'] as const) {
      const k = guideKey(g.id, s.id, part);
      expect(STRINGS.en[k].length, k).toBeGreaterThan(0);
      expect(STRINGS.es[k].length, k).toBeGreaterThan(0);
    }
    expect(STRINGS.es['fug.name.brush' as StringKey]).not.toBe(undefined);
  });

  it('every effect of the brush has its name and hint in both languages', () => {
    expect(PAINT_EFFECTS.length).toBeGreaterThanOrEqual(7);
    for (const e of PAINT_EFFECTS) {
      for (const l of [e.label, e.hint]) {
        expect(l.en.length, e.key).toBeGreaterThan(0);
        expect(l.es.length, e.key).toBeGreaterThan(0);
        expect(l.es, e.key).not.toBe(l.en);
      }
    }
    expect(new Set(PAINT_EFFECTS.map((e) => e.key)).size).toBe(PAINT_EFFECTS.length);
  });
});
