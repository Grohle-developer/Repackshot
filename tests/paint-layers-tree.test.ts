// The paint layers in the scene tree (phase E7c, the owner's request): the effect and material layers the brush makes are rows
// under their part, with the same eye, selection, rename and menu as any row. Here, without a DOM: the commands the rows call
// (one undo step each, in English and Spanish), what the engine is sent when a layer is hidden, and that the brush follows a
// click on a row. The rows themselves, drawn in the real panel, are in paint-layers-tree-browser.test.ts.

import { describe, expect, it } from 'vitest';
import { meshRef, registerMesh } from '../src/core/meshes';
import { MaskEditor } from '../src/core/paint-brush';
import { paintedMaterialId, paintedState } from '../src/core/paint-graph';
import { newLayer, nextLayerId } from '../src/core/paint';
import { defaultLayout } from '../src/core/settings';
import { createStore } from '../src/core/store';
import { meshWithUvs } from '../src/core/uv-edit';
import { unwrapData } from '../src/core/uv-unwrap';
import { projectScene } from '../src/io/rsb';
import type { AppServices } from '../src/ui/ports';
import type { Ctx } from '../src/ui/reactive';
import { addPaintLayer, brushing, deleteLayer, moveLayer, paintLayer, renameLayer, setLayerVisible, stopBrush } from '../src/ui/paint-commands';
import { STRINGS, type StringKey } from '../src/ui/strings';
import { createUiStore } from '../src/ui/ui-state';
import { exampleState } from './helpers';
import { cubeMesh } from './uv-fixtures';

const VIEW = { width: 32, height: 32, maxSamples: 1, maxSeconds: 0, textures: true, programs: true } as const;

/** The example with its first part a cube with painting UVs, and two layers on it with a stroke each. */
function setup(): { ctx: Ctx; part: string; material: string } {
  const state = exampleState();
  const node = Object.values(state.scene.nodes).find((n) => n.kind === 'PART' && n.mesh && n.material)!;
  const data = meshWithUvs(cubeMesh(100), unwrapData(cubeMesh(100), { mode: 'axis' }), 1);
  registerMesh('plt-cube', data);
  const nodes = { ...state.scene.nodes, [node.id]: { ...node, mesh: meshRef('plt-cube', data) } };
  const store = createStore({ ...state, scene: { ...state.scene, nodes }, selection: { level: 'PART', ids: [node.id] } });
  const ui = createUiStore({}, { layout: defaultLayout(), onLayout: () => undefined });
  const ctx: Ctx = { store, ui, services: {} as unknown as AppServices };
  for (const [k, effect] of (['dust', 'rust'] as const).entries()) {
    const layer = addPaintLayer(ctx, node.id, { effect })!;
    const ed = new MaskEditor(layer);
    for (let x = 100; x < 160; x++) ed.set(x, 200 + 20 * k, 255);
    store.dispatch({ type: 'paint/tiles', part: node.id, layer: layer.id, tiles: ed.flush(), label: { en: 'stroke', es: 'trazo' } as never });
  }
  return { ctx, part: node.id, material: node.material! };
}

const layers = (c: Ctx, part: string) => c.store.get().paint![part].layers;

describe('the commands the layer rows call', () => {
  it('hiding and showing is the layer\'s own Shown flag, and one undo step each, named in the history', () => {
    const { ctx, part } = setup();
    const id = layers(ctx, part)[0].id;
    setLayerVisible(ctx, part, id, false);
    expect(layers(ctx, part)[0].visible).toBe(false);
    expect(ctx.store.history().undo[0]).toMatch(/Hide a paint layer of/);
    setLayerVisible(ctx, part, id, true);
    expect(layers(ctx, part)[0].visible).toBe(true);
    expect(ctx.store.history().undo[0]).toMatch(/Show a paint layer of/);
    ctx.store.undo();
    expect(layers(ctx, part)[0].visible).toBe(false);
    ctx.store.undo();
    expect(layers(ctx, part)[0].visible).toBe(true);
    ctx.store.redo();
    expect(layers(ctx, part)[0].visible).toBe(false);
  });

  it('renaming sets the layer\'s name (trimmed); an empty one gives back the effect\'s own; undoable', () => {
    const { ctx, part } = setup();
    const id = layers(ctx, part)[1].id;
    renameLayer(ctx, part, id, '  Dirty cap  ');
    expect(layers(ctx, part)[1].name).toBe('Dirty cap');
    renameLayer(ctx, part, id, '   ');
    expect(layers(ctx, part)[1].name).toBeNull();
    ctx.store.undo();
    expect(layers(ctx, part)[1].name).toBe('Dirty cap');
    ctx.store.undo();
    expect(layers(ctx, part)[1].name).toBeNull();
  });

  it('moving up draws a layer over the ones above it in the stack, one step; the ends do nothing', () => {
    const { ctx, part } = setup();
    const [a, b] = layers(ctx, part).map((l) => l.id);
    moveLayer(ctx, part, a, 1);
    expect(layers(ctx, part).map((l) => l.id)).toEqual([b, a]);
    expect(ctx.store.history().undo[0]).toMatch(/Move a paint layer of/);
    // At the top already: nothing changes, and no step is made.
    const before = ctx.store.get().paint;
    moveLayer(ctx, part, a, 1);
    expect(ctx.store.get().paint).toBe(before);
    ctx.store.undo();
    expect(layers(ctx, part).map((l) => l.id)).toEqual([a, b]);
  });

  it('deleting takes the layer away (one undo step) and the brush goes to the one below', () => {
    const { ctx, part } = setup();
    const [a, b] = layers(ctx, part).map((l) => l.id);
    expect(paintLayer(ctx, part, b)).toBe(true);
    expect(ctx.ui.get().brushTool!.layer).toBe(b);
    deleteLayer(ctx, part, b);
    expect(layers(ctx, part).map((l) => l.id)).toEqual([a]);
    expect(ctx.ui.get().brushTool!.layer).toBe(a);
    ctx.store.undo();
    expect(layers(ctx, part).map((l) => l.id)).toEqual([a, b]);
  });
});

describe('a click on a layer row', () => {
  it('selects the part and opens the brush on that layer; on another layer it just goes there', () => {
    const { ctx, part } = setup();
    const [a, b] = layers(ctx, part).map((l) => l.id);
    stopBrush(ctx);
    ctx.store.dispatch({ type: 'scene/select', ids: [], mode: 'set', level: 'PART' });
    expect(brushing(ctx)).toBe(false);
    expect(paintLayer(ctx, part, a)).toBe(true);
    expect(brushing(ctx)).toBe(true);
    expect(ctx.ui.get().brushTool).toMatchObject({ part, layer: a });
    expect(ctx.store.get().selection.ids).toEqual([part]);
    expect(paintLayer(ctx, part, b)).toBe(true);
    expect(ctx.ui.get().brushTool).toMatchObject({ part, layer: b });
    expect(paintLayer(ctx, part, 'pl99')).toBe(false);
  });
});

describe('a hidden layer is not drawn, in the render either', () => {
  it('the scene the engine is sent has the paint while the layer is shown and the part\'s own material when it is hidden', () => {
    const { ctx, part, material } = setup();
    const [a, b] = layers(ctx, part).map((l) => l.id);
    const drawn = paintedState(ctx.store.get());
    expect(drawn.scene.nodes[part].material).toBe(paintedMaterialId(material, part));
    const withBoth = projectScene(ctx.store.get(), VIEW).scene;
    const images = withBoth.images!.filter((i) => i.width === 2048 && i.height === 2048).length;
    expect(images).toBe(2);
    // One hidden: its mask is not sent, the other's is.
    setLayerVisible(ctx, part, a, false);
    expect(projectScene(ctx.store.get(), VIEW).scene.images!.filter((i) => i.width === 2048 && i.height === 2048).length).toBe(1);
    // Both hidden: the material is the part's own, no painted copy, no mask.
    setLayerVisible(ctx, part, b, false);
    const hidden = ctx.store.get();
    expect(paintedState(hidden)).toBe(hidden);
    expect(paintedState(hidden).scene.nodes[part].material).toBe(material);
    expect(projectScene(hidden, VIEW).scene.images!.filter((i) => i.width === 2048 && i.height === 2048).length).toBe(0);
    // Shown again, it is back; the paint was never lost.
    ctx.store.undo();
    expect(projectScene(ctx.store.get(), VIEW).scene.images!.filter((i) => i.width === 2048 && i.height === 2048).length).toBe(1);
    expect(Object.keys(layers(ctx, part)[1].tiles).length).toBeGreaterThan(0);
  });

  it('a layer added with ids that follow the existing ones is the new top of the tree\'s list', () => {
    const { ctx, part } = setup();
    expect(nextLayerId(ctx.store.get().paint![part])).toBe('pl3');
    const l = addPaintLayer(ctx, part, { effect: 'wet' })!;
    expect(layers(ctx, part)[layers(ctx, part).length - 1].id).toBe(l.id);
    expect(newLayer('x', { effect: 'wet' }).visible).toBe(true);
  });
});

describe('the words', () => {
  it('every string of the rows and their history is in English and Spanish', () => {
    const keys = ['tree.layer.effect', 'tree.layer.material', 'tree.layer.paint', 'tree.layer.up', 'tree.layer.down', 'tree.layer.delete', 'tree.layer.empty', 'undo.paintLayerShow', 'undo.paintLayerHide', 'undo.paintLayerRename', 'undo.paintLayerMove'] as StringKey[];
    for (const k of keys) {
      expect(STRINGS.en[k].length, k).toBeGreaterThan(0);
      expect(STRINGS.es[k].length, k).toBeGreaterThan(0);
      expect(STRINGS.es[k], k).not.toBe(STRINGS.en[k]);
    }
  });
});
