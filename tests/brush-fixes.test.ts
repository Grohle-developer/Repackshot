// The brush fixes (the owner's report on the tablet, v0.2.12): a stroke painted the whole part or showed no effect, and it was
// very slow. The causes were the Fast preview drawing paint through a material graph (a new mask image, a new bake and a
// copy of the image to every worker for each frame of a stroke; until the bake came, the *mean* of the painted material over
// the whole part) and a store action and a mask image per frame. Without a DOM: the rasteriser's queue and live rows, the
// triangle grid against no grid, the bounded mask images, and the overlay the preview draws the paint with. The browser half
// is in brush-perf-browser.test.ts.

import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { getImage } from '../src/core/images';
import { meshRef, registerMesh, type MeshData } from '../src/core/meshes';
import { BRUSH_DEFAULTS, dabSurface, MaskEditor, Stroke, surfaceOf, type Brush } from '../src/core/paint-brush';
import { MASK_IMAGES_KEPT, maskImage, maskImageCount, maskImageId, maskPixels, newLayer, registerTile, TILE, type PaintLayer } from '../src/core/paint';
import { createStore, type ProjectState } from '../src/core/store';
import { meshWithUvs } from '../src/core/uv-edit';
import { unwrapData } from '../src/core/uv-unwrap';
import { PaintOverlays, effectLook } from '../src/render/paint-overlay';
import { exampleState } from './helpers';
import { cubeMesh, gridMesh } from './uv-fixtures';

const hard: Brush = { ...BRUSH_DEFAULTS, hardness: 1, strength: 1 };

/** A big flat grid (more triangles than the grid's threshold) with its second UV set the first. */
function bigPlane(): MeshData {
  const g = gridMesh(24, 100);
  return { ...g, uvs2: g.uvs };
}

describe('the triangle grid of a surface', () => {
  it('paints exactly what visiting every triangle paints', () => {
    const data = bigPlane();
    const withGrid = surfaceOf(data, 1)!;
    expect(withGrid.grid).not.toBeNull();
    const without = { ...withGrid, grid: null };
    const a = new MaskEditor({ size: 1024, tiles: {} });
    const b = new MaskEditor({ size: 1024, tiles: {} });
    for (const c of [[0, 0, 0], [20, -15, 0], [-45, 40, 0], [49, 49, 0]] as const) {
      dabSurface(a, withGrid, c, { ...hard, radius: 12, hardness: 0.4 });
      dabSurface(b, without, c, { ...hard, radius: 12, hardness: 0.4 });
    }
    expect(a.flush()).toEqual(b.flush());
  });

  it('visits only the triangles near the dab: far ones are never rasterised', () => {
    const data = bigPlane();
    const s = surfaceOf(data, 1)!;
    const ed = new MaskEditor({ size: 1024, tiles: {} });
    dabSurface(ed, s, [-40, -40, 0], { ...hard, radius: 5 });
    // Nothing is written on the far side of the plane.
    for (let y = 0; y < 1024; y += 7) for (let x = 600; x < 1024; x += 7) expect(ed.get(x, y)).toBe(0);
    expect(ed.changed).toBe(true);
  });
});

describe('a stroke that waits for the frame', () => {
  it('makes no dab until run, and run stops when the time is out (at least one dab each time)', () => {
    const data = bigPlane();
    const s = surfaceOf(data, 1)!;
    const ed = new MaskEditor({ size: 1024, tiles: {} });
    const st = new Stroke(ed, { ...hard, radius: 6 }, s, { deferred: true });
    for (let i = 0; i <= 10; i++) st.at([-40 + 8 * i, 0, 0]);
    expect(st.pending).toBeGreaterThan(10);
    expect(ed.changed).toBe(false);
    const left = st.run(0);
    expect(left).toBe(st.pending);
    expect(ed.changed).toBe(true);
    st.run(Infinity);
    expect(st.pending).toBe(0);
  });

  it('a dab keeps the radius and strength it was asked with, even when the brush changes before it is made', () => {
    const data = bigPlane();
    const s = surfaceOf(data, 1)!;
    const brush: Brush = { ...hard, radius: 3 };
    const ed = new MaskEditor({ size: 1024, tiles: {} });
    const st = new Stroke(ed, brush, s, { deferred: true });
    st.at([0, 0, 0]);
    brush.radius = 30;
    st.run(Infinity);
    let painted = 0;
    for (let y = 0; y < 1024; y++) for (let x = 0; x < 1024; x++) if (ed.get(x, y) > 0) painted++;
    // A 3 mm dab on a 100 mm plane covers about (3/100)^2 * pi of 1024^2 texels, not a 30 mm one's hundred times that.
    expect(painted).toBeLessThan(Math.PI * 0.05 * 0.05 * 1024 * 1024);
  });

  it('without `deferred` every dab is made at once, as before', () => {
    const data = bigPlane();
    const ed = new MaskEditor({ size: 1024, tiles: {} });
    const st = new Stroke(ed, { ...hard, radius: 6 }, surfaceOf(data, 1)!, {});
    st.at([0, 0, 0]);
    expect(st.pending).toBe(0);
    expect(ed.changed).toBe(true);
  });
});

describe('what a stroke has written, for the viewport', () => {
  it('takeLive gives the tiles and the rows written since the last call, then nothing', () => {
    const ed = new MaskEditor({ size: 1024, tiles: {} });
    expect(ed.takeLive()).toBeNull();
    ed.set(10, 20, 200);
    ed.set(300, 40, 100);
    const live = ed.takeLive()!;
    expect(live.tiles.map(([k]) => k).sort()).toEqual([0, 1]);
    expect(live.rows).toEqual([20, 40]);
    expect(ed.takeLive()).toBeNull();
    // The commit still has everything the stroke wrote.
    expect(Object.keys(ed.flush()).sort()).toEqual(['0', '1']);
    ed.set(11, 21, 5);
    expect(ed.takeLive()!.rows).toEqual([21]);
  });
});

describe('the mask images are a bounded cache', () => {
  it('a long session of strokes keeps at most MASK_IMAGES_KEPT images of 4 bytes a texel', () => {
    const ids: string[] = [];
    for (let i = 0; i < MASK_IMAGES_KEPT + 6; i++) {
      const ed = new MaskEditor({ size: 1024, tiles: {} });
      ed.set(5 + i, 5, 255);
      const layer = { size: 1024 as const, tiles: Object.fromEntries(Object.entries(ed.flush()).filter(([, v]) => v !== null)) as Record<string, string> };
      maskImage(layer);
      ids.push(maskImageId(layer));
    }
    expect(maskImageCount()).toBeLessThanOrEqual(MASK_IMAGES_KEPT);
    // The old ones are out of the registry (their 4 MB each), the newest is in.
    expect(getImage(ids[0])).toBeUndefined();
    expect(getImage(ids[ids.length - 1])).toBeDefined();
  });

  it('one that was dropped is made again, identical, when it is asked for', () => {
    const ed = new MaskEditor({ size: 1024, tiles: {} });
    ed.set(7, 7, 123);
    const layer = { size: 1024 as const, tiles: Object.fromEntries(Object.entries(ed.flush()).filter(([, v]) => v !== null)) as Record<string, string> };
    const first = maskImage(layer);
    const px = maskPixels(layer);
    for (let i = 0; i < MASK_IMAGES_KEPT + 2; i++) {
      const e = new MaskEditor({ size: 1024, tiles: {} });
      e.set(100 + i, 9, 255);
      maskImage({ size: 1024, tiles: Object.fromEntries(Object.entries(e.flush()).filter(([, v]) => v !== null)) as Record<string, string> });
    }
    expect(getImage(first.id)).toBeUndefined();
    const again = maskImage(layer);
    expect(again.id).toBe(first.id);
    expect(getImage(again.id)!.rgba8![4 * (7 * 1024 + 7) + 3]).toBe(px[7 * 1024 + 7]);
  });
});

// --- The overlay ----------------------------------------------------------------------------------------------------

/** The example with its body a painted cube, a layer on it and the part's mesh made as the preview makes it. */
function setup(): { state: ProjectState; part: string; layer: PaintLayer; objects: Map<string, THREE.Object3D>; mesh: THREE.Mesh } {
  const state = exampleState();
  const node = Object.values(state.scene.nodes).find((n) => n.kind === 'PART' && n.mesh && n.material)!;
  const data = meshWithUvs(cubeMesh(100), unwrapData(cubeMesh(100), { mode: 'axis' }), 1);
  registerMesh('bf-cube', data);
  const nodes = { ...state.scene.nodes, [node.id]: { ...node, mesh: meshRef('bf-cube', data) } };
  const store = createStore({ ...state, scene: { ...state.scene, nodes } });
  const layer = newLayer('pl1', { effect: 'dust' }, 1024);
  store.dispatch({ type: 'paint/addLayer', part: node.id, layer, label: { en: 'x', es: 'x' } as never });
  const mesh = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial());
  return { state: store.get(), part: node.id, layer, objects: new Map([[node.id, mesh]]), mesh };
}

/** Commits what an editor wrote as the store does and returns the state. */
function commit(state: ProjectState, part: string, ed: MaskEditor): ProjectState {
  const store = createStore(state);
  store.dispatch({ type: 'paint/tiles', part, layer: 'pl1', tiles: ed.flush(), label: { en: 'x', es: 'x' } as never });
  return store.get();
}

const alphaAt = (tex: THREE.DataTexture, size: number, x: number, y: number): number => tex.image.data![4 * (y * size + x) + 1];

describe('the paint over a part in the Fast preview', () => {
  it('a layer with no paint makes no overlay; its first stroke makes one, drawn through the alpha of its mask on UV set 2', () => {
    const { state, part, objects, mesh } = setup();
    const o = new PaintOverlays();
    o.sync(state, objects);
    expect(o.meshes()).toHaveLength(0);
    const ed = new MaskEditor({ size: 1024, tiles: {} });
    ed.set(500, 300, 255);
    o.live(part, 'pl1', ed.takeLive()!, objects);
    expect(o.meshes()).toHaveLength(1);
    const m = o.meshes()[0];
    expect(m.parent).toBe(mesh);
    const mat = m.material as THREE.MeshPhysicalMaterial;
    expect(mat.transparent).toBe(true);
    expect(mat.depthWrite).toBe(false);
    expect(mat.alphaMap!.channel).toBe(1);
    // Row 0 of the data is the top of the mask (v = 1): the texture is read upside down, as an image is.
    expect(mat.alphaMap!.repeat.y).toBe(-1);
    expect(mat.alphaMap!.offset.y).toBe(1);
    expect(alphaAt(mat.alphaMap as THREE.DataTexture, 1024, 500, 300)).toBe(255);
    expect(alphaAt(mat.alphaMap as THREE.DataTexture, 1024, 501, 300)).toBe(0);
    // It is never picked: a click goes through to the part.
    const hits: THREE.Intersection[] = [];
    m.raycast(new THREE.Raycaster(), hits);
    expect(hits).toHaveLength(0);
  });

  it('a stroke uploads the rows it wrote, not the texture, and builds nothing else', () => {
    const { state, part, objects } = setup();
    const o = new PaintOverlays();
    o.sync(state, objects);
    const ed = new MaskEditor({ size: 1024, tiles: {} });
    ed.set(500, 300, 255);
    o.live(part, 'pl1', ed.takeLive()!, objects);
    const base = { ...o.stats };
    for (let i = 0; i < 20; i++) {
      for (let x = 0; x < 30; x++) ed.set(500 + x, 300 + i, 200);
      o.live(part, 'pl1', ed.takeLive()!, objects);
    }
    // 20 frames: 20 uploads, one row each, one overlay, the material never restyled.
    expect(o.stats.uploads - base.uploads).toBe(20);
    expect(o.stats.rowsUploaded - base.rowsUploaded).toBe(20);
    expect(o.stats.created).toBe(1);
    expect(o.stats.restyled).toBe(base.restyled);
  });

  it('the commit that follows brings the texture to the registry\'s tiles and the same mask in the state shows the same', () => {
    const { state, part, objects } = setup();
    const o = new PaintOverlays();
    o.sync(state, objects);
    const ed = new MaskEditor({ size: 1024, tiles: {} });
    for (let x = 0; x < 40; x++) ed.set(300 + x, 100, 180);
    o.live(part, 'pl1', ed.takeLive()!, objects);
    const painted = commit(state, part, ed);
    o.sync(painted, objects);
    const tex = o.meshes()[0].material as THREE.MeshPhysicalMaterial;
    const data = (tex.alphaMap!.image as { data: Uint8Array }).data;
    const mask = maskPixels(painted.paint![part].layers[0]);
    for (let x = 295; x < 345; x++) expect(data[4 * (100 * 1024 + x) + 1]).toBe(mask[100 * 1024 + x]);
  });

  it('undo takes the paint off the texture; redo puts it back', () => {
    const { state, part, objects } = setup();
    const o = new PaintOverlays();
    const ed = new MaskEditor({ size: 1024, tiles: {} });
    ed.set(10, 10, 255);
    const painted = commit(state, part, ed);
    o.sync(painted, objects);
    const mat = () => o.meshes()[0].material as THREE.MeshPhysicalMaterial;
    expect(alphaAt(mat().alphaMap as THREE.DataTexture, 1024, 10, 10)).toBe(255);
    o.sync(state, objects);
    // The layer has no paint now: its texture is empty again.
    expect(alphaAt(mat().alphaMap as THREE.DataTexture, 1024, 10, 10)).toBe(0);
    o.sync(painted, objects);
    expect(alphaAt(mat().alphaMap as THREE.DataTexture, 1024, 10, 10)).toBe(255);
  });

  it('hiding a layer hides its overlay, and so does an opacity of 0; the effect and its opacity set the look', () => {
    const { state, part, objects } = setup();
    const o = new PaintOverlays();
    const ed = new MaskEditor({ size: 1024, tiles: {} });
    ed.set(10, 10, 255);
    const store = createStore(commit(state, part, ed));
    o.sync(store.get(), objects);
    const mesh = () => o.meshes()[0];
    expect(mesh().visible).toBe(true);
    const dust = effectLook(store.get().paint![part].layers[0])!;
    expect((mesh().material as THREE.MeshPhysicalMaterial).opacity).toBeCloseTo(dust.cover, 5);
    store.dispatch({ type: 'paint/patchLayer', part, layer: 'pl1', patch: { visible: false }, label: { en: 'x', es: 'x' } as never });
    o.sync(store.get(), objects);
    expect(mesh().visible).toBe(false);
    store.dispatch({ type: 'paint/patchLayer', part, layer: 'pl1', patch: { visible: true, opacity: 0.5 }, label: { en: 'x', es: 'x' } as never });
    o.sync(store.get(), objects);
    expect(mesh().visible).toBe(true);
    expect((mesh().material as THREE.MeshPhysicalMaterial).opacity).toBeCloseTo(dust.cover * 0.5, 5);
    store.dispatch({ type: 'paint/removeLayer', part, layer: 'pl1', label: { en: 'x', es: 'x' } as never });
    o.sync(store.get(), objects);
    expect(o.meshes()).toHaveLength(0);
  });

  it('wet darkens: a black film, as opaque as the darkening, with a clear coat; the others are their colour', () => {
    const wet = effectLook(newLayer('a', { effect: 'wet' }))!;
    expect(wet.color).toEqual([0, 0, 0]);
    expect(wet.cover).toBeGreaterThan(0.3);
    expect(wet.clearcoat).toBe(1);
    const rust = effectLook(newLayer('b', { effect: 'rust' }))!;
    expect(rust.color[0]).toBeGreaterThan(rust.color[2]);
    expect(effectLook({ ...newLayer('c', { effect: 'rust' }), color: [0.1, 0.2, 0.3] })!.color).toEqual([0.1, 0.2, 0.3]);
  });

  it('a registered tile is what a state\'s tile id means to the overlay (no tile: zero)', () => {
    const { state, part, objects } = setup();
    const o = new PaintOverlays();
    const tile = new Uint8Array(TILE * TILE).fill(0);
    tile[3 * TILE + 4] = 77;
    const id = registerTile(tile)!;
    const store = createStore(state);
    store.dispatch({ type: 'paint/tiles', part, layer: 'pl1', tiles: { '5': id }, label: { en: 'x', es: 'x' } as never });
    o.sync(store.get(), objects);
    const data = ((o.meshes()[0].material as THREE.MeshPhysicalMaterial).alphaMap!.image as { data: Uint8Array }).data;
    // Tile 5 of a 4-per-row mask: column 1, row 1.
    expect(data[4 * ((TILE + 3) * 1024 + TILE + 4) + 1]).toBe(77);
  });
});
