// Y3: presentation mode. The product full screen with nothing that edits it; variants, cameras and studios chosen from the
// strips are shown and never kept. The project goes into the store's sandbox on entering and comes back as it was on
// leaving: the same state, the same undo and redo stacks, the same revision, as clean or as dirty as it was. The layer's own
// DOM and the browser's full screen are in tests/y3-presentation-browser.test.ts.

import { afterEach, describe, expect, it } from 'vitest';
import { emptyLibrary } from '../src/core/library';
import { activeCamera } from '../src/core/camera';
import { ELEVATION_LIMIT_DEG, KEY_STEP_DEG, STEP_DEG, STEP_HOLD_S, STEP_MOVE_S, steppedTurn, ZOOM_MAX, ZOOM_MIN, keyOrbit, limitView, stripsEmpty, stripsOf, turntableAzimuth, turntableDefault, viewOf } from '../src/core/presentation';
import { createStore, type ProjectState, type Store } from '../src/core/store';
import { paletteItems } from '../src/ui/components/palette';
import { showsVariant } from '../src/core/variants';
import { ACTIONS, actionById, effectiveSpec, remapConflict, shortcutGroup } from '../src/ui/shortcuts';
import {
  PRESENT_SHORTCUT,
  chooseCamera,
  chooseStudio,
  chooseVariant,
  enterPresentation,
  exitPresentation,
  limitZoom,
  presentationKey,
  resetView,
  toggleTurntable,
  togglePresentation,
  turn,
  turntableStep,
  whyNotPresent,
} from '../src/ui/presentation';
import type { AppServices } from '../src/ui/ports';
import type { Ctx } from '../src/ui/reactive';
import { setLang, STRINGS, type StringKey } from '../src/ui/strings';
import { createUiStore } from '../src/ui/ui-state';
import { apply, exampleState, keyIds } from './helpers';

afterEach(() => setLang('en'));

/**
 * The example with two variants (Blue as it comes, Copper), a second camera, a studio saved with the project, and some
 * history behind it: shown with the second variant, the first camera and the saved studio not applied.
 */
function project(): { store: Store; ctx: Ctx; ids: Record<string, string> } {
  let s = exampleState();
  const ids = keyIds(s);
  s = apply(s, { type: 'variant/add', name: 'Blue' });
  s = apply(
    s,
    { type: 'studio/save', name: 'Neutral' },
    { type: 'material/assign', preset: 'COPPER', targets: [ids.body], mode: 'REPLACE' },
    { type: 'variant/add', name: 'Copper' },
    { type: 'camera/add', name: 'Side' },
    { type: 'camera/set', id: 'cam1', patch: { azimuth: 90, elevation: 10 } },
    { type: 'camera/activate', id: s.camera.active },
  );
  const store = createStore(s);
  store.dispatch({ type: 'scene/select', ids: [ids.body], mode: 'set' });
  // Some history, so there is an undo stack to leave alone.
  store.dispatch({ type: 'camera/set', id: s.camera.active, patch: { elevation: 25 }, label: 'Tilt' });
  store.dispatch({ type: 'env/set', patch: { strength: 1.5 }, label: 'Brighter' });
  store.undo();
  const ui = createUiStore();
  return { store, ctx: { store, ui, services: {} as unknown as AppServices }, ids };
}

/** Everything the person could see of the project's history. */
const record = (store: Store) => ({ state: store.get(), history: store.history(), revision: store.revision() });

describe('entering and leaving', () => {
  it('leaves the project as it was: the same state, the same undo and redo stacks, not dirty', () => {
    const { store, ctx } = project();
    // Saved: clean.
    store.dispatch({ type: 'meta/saved' });
    expect(store.get().meta.dirty).toBe(false);
    const before = record(store);
    expect(before.history.undo.length).toBeGreaterThan(0);
    expect(before.history.redo.length).toBeGreaterThan(0);

    expect(enterPresentation(ctx)).toBe(true);
    expect(ctx.ui.get().presenting).not.toBeNull();
    expect(store.sandboxed()).toBe(true);
    chooseVariant(ctx, 'v1');
    chooseCamera(ctx, 'cam2');
    chooseStudio(ctx, 'st1');
    turn(ctx, 'ArrowRight');
    turntableStep(ctx, 0.05);
    expect(store.get()).not.toEqual(before.state);
    // While inside: no history, no revision, not dirty.
    expect(store.history()).toEqual(before.history);
    expect(store.revision()).toBe(before.revision);
    expect(store.get().meta.dirty).toBe(false);

    exitPresentation(ctx);
    expect(ctx.ui.get().presenting).toBeNull();
    expect(store.sandboxed()).toBe(false);
    expect(store.get()).toEqual(before.state);
    expect(store.history()).toEqual(before.history);
    expect(store.revision()).toBe(before.revision);
    expect(store.get().meta.dirty).toBe(false);
  });

  it('a project with unsaved changes stays exactly as dirty', () => {
    const { store, ctx } = project();
    expect(store.get().meta.dirty).toBe(true);
    const before = record(store);
    enterPresentation(ctx);
    chooseVariant(ctx, 'v1');
    expect(store.get().meta.dirty).toBe(true);
    exitPresentation(ctx);
    expect(store.get()).toEqual(before.state);
    expect(store.revision()).toBe(before.revision);
    expect(store.get().meta.dirty).toBe(true);
    expect(store.history()).toEqual(before.history);
  });

  it('a save while presenting (Ctrl+S, the close prompt) writes the real project, never the presentation, and marks that project saved', async () => {
    const { store, ctx } = project();
    const real = store.get();
    const written: ProjectState[] = [];
    ctx.services = {
      project: { serialize: (st: ProjectState) => (written.push(st), new Blob(['x'])) },
      projectFiles: { save: async (make: () => Blob) => (make(), { kind: 'SAVED', name: 'p.repack' }) },
    } as unknown as AppServices;
    enterPresentation(ctx);
    chooseVariant(ctx, 'v1');
    chooseCamera(ctx, 'cam2');
    expect(store.get()).not.toEqual(real);
    expect(store.projectState()).toBe(real);
    // The shortcut's own action: Ctrl/⌘ S.
    await actionById('save')!.run(ctx);
    expect(written).toHaveLength(1);
    expect(written[0]).toBe(real);
    expect(store.get().meta.dirty).toBe(false);
    exitPresentation(ctx);
    expect(store.get()).toEqual({ ...real, meta: { ...real.meta, dirty: false } });
  });

  it('the palette offers only the way out while presenting, and the editor keys do nothing', () => {
    const { ctx } = project();
    enterPresentation(ctx);
    expect(paletteItems(ctx).map((i) => i.id)).toEqual(['action:present']);
    exitPresentation(ctx);
    expect(paletteItems(ctx).length).toBeGreaterThan(50);
  });

  it('undo and redo do nothing inside, and still work after', () => {
    const { store, ctx } = project();
    const before = record(store);
    enterPresentation(ctx);
    store.undo();
    store.redo();
    expect(store.history()).toEqual(before.history);
    exitPresentation(ctx);
    store.undo();
    expect(store.history().undo.length).toBe(before.history.undo.length - 1);
    store.redo();
    expect(store.get()).toEqual(before.state);
  });

  it('clears the selection inside and gives it back, and gives back the interface (tool, view through, workspace)', () => {
    const { store, ctx, ids } = project();
    ctx.ui.set({ tool: 'move', workspace: 'animation', lookThrough: { kind: 'CAMERA', id: 'cam2' } });
    expect(store.get().selection.ids).toEqual([ids.body]);
    enterPresentation(ctx);
    expect(store.get().selection.ids).toEqual([]);
    expect(ctx.ui.get().tool).toBe('orbit');
    expect(ctx.ui.get().lookThrough).toBeNull();
    expect(ctx.ui.get().workspace).toBe('render');
    exitPresentation(ctx);
    expect(store.get().selection.ids).toEqual([ids.body]);
    expect(ctx.ui.get().tool).toBe('move');
    expect(ctx.ui.get().workspace).toBe('animation');
    expect(ctx.ui.get().lookThrough).toEqual({ kind: 'CAMERA', id: 'cam2' });
  });

  it('what the running application changed meanwhile (a job’s progress, the language) is kept', () => {
    const { store, ctx } = project();
    enterPresentation(ctx);
    store.dispatch({ type: 'meta/lang', lang: 'es' });
    exitPresentation(ctx);
    expect(store.get().meta.lang).toBe('es');
  });

  it('a locked camera can be turned inside, and is locked again after', () => {
    const { store, ctx } = project();
    store.dispatch({ type: 'camera/set', id: store.get().camera.active, patch: { locked: true } });
    const before = record(store);
    enterPresentation(ctx);
    expect(activeCamera(store.get()).locked).toBe(false);
    exitPresentation(ctx);
    expect(store.get()).toEqual(before.state);
    expect(activeCamera(store.get()).locked).toBe(true);
  });

  it('another project taking the store’s place ends the sandbox', () => {
    const { store, ctx } = project();
    enterPresentation(ctx);
    chooseVariant(ctx, 'v1');
    store.reset(exampleState());
    expect(store.sandboxed()).toBe(false);
    // Leaving then only puts the interface back; it does not bring the old project back.
    const fresh = store.get();
    exitPresentation(ctx);
    expect(store.get()).toBe(fresh);
    expect(ctx.ui.get().presenting).toBeNull();
  });

  it('is entered and left by the same command, and not entered with nothing to show or a window open', () => {
    const { store, ctx } = project();
    togglePresentation(ctx);
    expect(ctx.ui.get().presenting).not.toBeNull();
    togglePresentation(ctx);
    expect(ctx.ui.get().presenting).toBeNull();
    expect(store.sandboxed()).toBe(false);

    ctx.ui.set({ renderWindow: { kind: 'NEW' } });
    expect(whyNotPresent(ctx)).toBe('present.busy');
    expect(enterPresentation(ctx)).toBe(false);
    expect(store.sandboxed()).toBe(false);
    expect(ctx.ui.get().toasts.at(-1)?.text).toBe(STRINGS.en['present.busy' as StringKey]);

    const empty = createStore();
    const e = { store: empty, ui: createUiStore(), services: {} as unknown as AppServices } as Ctx;
    expect(whyNotPresent(e)).toBe('present.empty');
    expect(enterPresentation(e)).toBe(false);
  });
});

describe('inside, nothing reaches the project', () => {
  it('a variant, a camera and a studio are shown and not kept', () => {
    const { store, ctx, ids } = project();
    const before = record(store);
    const blue = store.get().variants.list[0];
    enterPresentation(ctx);
    chooseVariant(ctx, 'v1');
    expect(showsVariant(store.get(), blue)).toBe(true);
    expect(ctx.ui.get().presenting?.variant).toBe('v1');
    // The Copper body is Blue's again, only in the sandbox.
    expect(store.get().scene.nodes[ids.body].material).toBe(blue.nodes[ids.body].material);
    chooseCamera(ctx, 'cam2');
    expect(store.get().camera.active).toBe('cam2');
    chooseStudio(ctx, 'st1');
    expect(ctx.ui.get().presenting?.studio).toBe('st1');
    exitPresentation(ctx);
    expect(store.get().camera.active).toBe(before.state.camera.active);
    expect(store.get().scene.nodes[ids.body].material).toBe(before.state.scene.nodes[ids.body].material);
    expect(store.get()).toEqual(before.state);
  });

  it('the strip offers the project’s studios first and then the library’s, and applying either stays in the sandbox', () => {
    const { store, ctx } = project();
    const saved = store.get().studio.saved[0];
    const lib = { ...emptyLibrary(), studios: [{ id: 'lib1', kind: 'studio' as const, name: 'Warm', studio: { ...saved, id: 'lib1', name: 'Warm', environment: { ...saved.environment, strength: 3 } } }] };
    ctx.ui.set({ library: lib as never });
    expect(stripsOf(store.get(), lib as never).studios.map((x) => [x.name, x.source])).toEqual([['Neutral', 'project'], ['Warm', 'library']]);
    const before = record(store);
    enterPresentation(ctx);
    chooseStudio(ctx, 'lib1');
    expect(store.get().environment.strength).toBe(3);
    expect(ctx.ui.get().presenting?.studio).toBe('lib1');
    exitPresentation(ctx);
    expect(store.get()).toEqual(before.state);
  });

  it('what is not in the project is ignored: no such variant, camera or studio', () => {
    const { store, ctx } = project();
    enterPresentation(ctx);
    const inside = store.get();
    chooseVariant(ctx, 'nope');
    chooseCamera(ctx, 'nope');
    chooseStudio(ctx, 'nope');
    expect(store.get()).toBe(inside);
    // And outside the mode the strips do nothing at all.
    exitPresentation(ctx);
    const outside = store.get();
    chooseVariant(ctx, 'v1');
    chooseCamera(ctx, 'cam2');
    expect(store.get()).toBe(outside);
  });

  it('every action dispatched inside, edits included, is gone on leaving', () => {
    const { store, ctx, ids } = project();
    const before = record(store);
    enterPresentation(ctx);
    store.dispatch({ type: 'scene/setVisible', ids: [ids.cap], visible: false });
    store.dispatch({ type: 'material/assign', preset: 'GOLD', targets: [ids.body], mode: 'REPLACE' });
    store.transaction('x', () => store.dispatch({ type: 'camera/set', id: store.get().camera.active, patch: { distance: 1 } }));
    expect(store.history()).toEqual(before.history);
    exitPresentation(ctx);
    expect(store.get()).toEqual(before.state);
    expect(store.history()).toEqual(before.history);
    expect(store.revision()).toBe(before.revision);
  });
});

describe('the view', () => {
  it('the arrow keys turn the product and tilt the view by steps, within limits', () => {
    const { store, ctx } = project();
    enterPresentation(ctx);
    const a = activeCamera(store.get());
    expect(presentationKey(ctx, { key: 'ArrowRight', ctrlKey: false, metaKey: false, altKey: false })).toBe(true);
    expect(activeCamera(store.get()).azimuth).toBeCloseTo(a.azimuth + KEY_STEP_DEG, 6);
    presentationKey(ctx, { key: 'ArrowLeft', ctrlKey: false, metaKey: false, altKey: false });
    presentationKey(ctx, { key: 'ArrowLeft', ctrlKey: false, metaKey: false, altKey: false });
    expect(activeCamera(store.get()).azimuth).toBeCloseTo(a.azimuth - KEY_STEP_DEG, 6);
    for (let i = 0; i < 20; i++) turn(ctx, 'ArrowUp');
    expect(activeCamera(store.get()).elevation).toBe(ELEVATION_LIMIT_DEG);
    for (let i = 0; i < 40; i++) turn(ctx, 'ArrowDown');
    expect(activeCamera(store.get()).elevation).toBe(-ELEVATION_LIMIT_DEG);
    // Ctrl/⌘/Alt are the browser's.
    expect(presentationKey(ctx, { key: 'ArrowRight', ctrlKey: true, metaKey: false, altKey: false })).toBe(false);
  });

  it('Reset view goes back to the active camera as the project had it', () => {
    const { store, ctx } = project();
    const cam = activeCamera(store.get());
    enterPresentation(ctx);
    turn(ctx, 'ArrowRight');
    store.dispatch({ type: 'camera/set', id: cam.id, patch: { distance: cam.distance * 2, target: [1, 2, 3] } });
    resetView(ctx);
    expect(viewOf(activeCamera(store.get()))).toEqual(viewOf(cam));
    // Another camera too, from the one it had.
    chooseCamera(ctx, 'cam2');
    const side = store.get().camera.cameras.cam2;
    turn(ctx, 'ArrowLeft');
    resetView(ctx);
    expect(viewOf(activeCamera(store.get()))).toEqual(viewOf(side));
  });

  it('the turntable turns the active camera, and the keys switch it', () => {
    const { store, ctx } = project();
    enterPresentation(ctx);
    if (ctx.ui.get().presenting!.turntable) toggleTurntable(ctx);
    const start = activeCamera(store.get()).azimuth;
    turntableStep(ctx, 1);
    expect(activeCamera(store.get()).azimuth).toBe(start);
    presentationKey(ctx, { key: 't', ctrlKey: false, metaKey: false, altKey: false });
    expect(ctx.ui.get().presenting?.turntable).toBe(true);
    turntableStep(ctx, 0.05);
    expect(activeCamera(store.get()).azimuth).toBeGreaterThan(start);
  });

  it('in Full the turntable steps and holds, so the path tracer can refine; Fast spins continuously', () => {
    expect(steppedTurn(0)).toBe(0);
    expect(steppedTurn(STEP_MOVE_S / 2)).toBeCloseTo(STEP_DEG / 2, 6);
    expect(steppedTurn(STEP_MOVE_S)).toBeCloseTo(STEP_DEG, 6);
    expect(steppedTurn(STEP_MOVE_S + STEP_HOLD_S / 2)).toBeCloseTo(STEP_DEG, 6);
    expect(steppedTurn(2 * (STEP_MOVE_S + STEP_HOLD_S))).toBeCloseTo(2 * STEP_DEG, 6);
    const { store, ctx } = project();
    ctx.ui.set({ viewportMode: 'FULL', engine: 'READY' });
    enterPresentation(ctx);
    if (!ctx.ui.get().presenting!.turntable) toggleTurntable(ctx);
    const az = () => activeCamera(store.get()).azimuth;
    const start = az();
    let changes = 0;
    store.subscribe((_s, _p, a) => a.type === 'camera/set' && changes++);
    for (let i = 0; i < 6; i++) turntableStep(ctx, 0.1); // 0.6 s: one move, done
    expect(az() - start).toBeCloseTo(STEP_DEG, 4);
    const moves = changes;
    for (let i = 0; i < 30; i++) turntableStep(ctx, 0.1); // 3 s of holding: the camera is not touched at all
    expect(changes).toBe(moves);
    // Fast: every frame moves it.
    ctx.ui.set({ viewportMode: 'FAST' });
    const a0 = az();
    turntableStep(ctx, 0.05);
    turntableStep(ctx, 0.05);
    expect(az()).toBeGreaterThan(a0);
    expect(changes).toBe(moves + 2);
  });

  it('zoom stays within limits of the distance the camera had', () => {
    const { store, ctx } = project();
    const cam = activeCamera(store.get());
    enterPresentation(ctx);
    store.dispatch({ type: 'camera/set', id: cam.id, patch: { distance: cam.distance * 100 } });
    limitZoom(ctx);
    expect(activeCamera(store.get()).distance).toBeCloseTo(cam.distance * ZOOM_MAX, 6);
    store.dispatch({ type: 'camera/set', id: cam.id, patch: { distance: cam.distance * 0.001 } });
    limitZoom(ctx);
    expect(activeCamera(store.get()).distance).toBeCloseTo(cam.distance * ZOOM_MIN, 6);
    exitPresentation(ctx);
    expect(activeCamera(store.get()).distance).toBe(cam.distance);
  });

  it('Esc leaves, and the other editor keys do nothing here', () => {
    const { store, ctx } = project();
    enterPresentation(ctx);
    const key = (k: string) => presentationKey(ctx, { key: k, ctrlKey: false, metaKey: false, altKey: false });
    for (const k of ['Delete', 'h', 'm', 's', 'Tab']) expect(key(k)).toBe(false);
    expect(ctx.ui.get().presenting).not.toBeNull();
    expect(key('Escape')).toBe(true);
    expect(ctx.ui.get().presenting).toBeNull();
    expect(store.sandboxed()).toBe(false);
    expect(key('Escape')).toBe(false);
  });
});

describe('the pure arithmetic', () => {
  it('keyOrbit wraps the azimuth and clamps the elevation', () => {
    expect(keyOrbit({ azimuth: 170, elevation: 0 }, 'ArrowRight').azimuth).toBe(-175);
    expect(keyOrbit({ azimuth: -170, elevation: 0 }, 'ArrowLeft').azimuth).toBe(175);
    expect(keyOrbit({ azimuth: 0, elevation: 80 }, 'ArrowUp').elevation).toBe(ELEVATION_LIMIT_DEG);
    expect(keyOrbit({ azimuth: 0, elevation: -80 }, 'ArrowDown').elevation).toBe(-ELEVATION_LIMIT_DEG);
  });

  it('the turntable never jumps on a stalled frame, and reduced motion turns it off by default', () => {
    expect(turntableAzimuth(0, 5)).toBeCloseTo(turntableAzimuth(0, 0.1), 9);
    expect(turntableAzimuth(0, -1)).toBe(0);
    expect(turntableDefault(true)).toBe(false);
    expect(turntableDefault(false)).toBe(true);
  });

  it('limitView is null within the limits and names what to bring back otherwise', () => {
    const cam = activeCamera(exampleState());
    expect(limitView(cam, cam)).toBeNull();
    expect(limitView({ ...cam, distance: cam.distance * 10 }, cam)).toEqual({ distance: cam.distance * ZOOM_MAX });
    expect(limitView({ ...cam, projection: 'ORTHOGRAPHIC', orthoWidth: cam.orthoWidth * 0.1 }, cam)).toEqual({ orthoWidth: cam.orthoWidth * ZOOM_MIN });
  });

  it('the strips offer the variants, the cameras and the studios saved with the project', () => {
    const { store } = project();
    const strips = stripsOf(store.get());
    expect(strips.variants.map((v) => [v.name, v.shown])).toEqual([
      ['Blue', false],
      ['Copper', true],
    ]);
    expect(strips.cameras.map((c) => c.id)).toEqual(Object.keys(store.get().camera.cameras));
    expect(strips.cameras.filter((c) => c.active)).toHaveLength(1);
    expect(strips.studios.map((s) => s.name)).toEqual(['Neutral']);
    expect(stripsEmpty(strips)).toBe(false);
    expect(stripsEmpty(stripsOf(exampleState()))).toBe(true);
  });
});

describe('the words and the shortcut', () => {
  const keys = Object.keys(STRINGS.en).filter((k) => /^(present\.|menu\.present$|action\.present$|fug\.(name\.)?presentation)/.test(k)) as StringKey[];

  it('every string of the mode exists in English and in Spanish, and Spanish is not the English left in place', () => {
    expect(keys.length).toBeGreaterThanOrEqual(18);
    for (const k of keys) {
      expect(STRINGS.en[k], k).toBeTruthy();
      expect(STRINGS.es[k], k).toBeTruthy();
      if (STRINGS.en[k].length > 12) expect(STRINGS.es[k], `${k} is translated`).not.toBe(STRINGS.en[k]);
    }
  });

  it('the mode’s own strings are all in use: the layer and the commands name every key it needs', () => {
    for (const k of ['present.label', 'present.exit', 'present.turntable', 'present.resetView', 'present.variants', 'present.cameras', 'present.studios', 'present.empty', 'present.busy', 'action.present', 'menu.present']) {
      expect(keys, k).toContain(k);
    }
  });

  it('the shortcut collides with no other, remapped ones included, and is not the reload or the browser’s full screen', () => {
    expect(PRESENT_SHORTCUT).toBe('shift+p');
    const a = actionById('present')!;
    expect(effectiveSpec(a)).toBe(PRESENT_SHORTCUT);
    expect(remapConflict('present', PRESENT_SHORTCUT)).toBeNull();
    const specs = ACTIONS.flatMap((x) => [effectiveSpec(x), ...(x.altKeys ?? [])].filter((s): s is string => !!s));
    expect(specs.filter((s) => s === PRESENT_SHORTCUT)).toHaveLength(1);
    for (const reserved of ['f5', 'f11', 'escape']) expect(PRESENT_SHORTCUT).not.toBe(reserved);
    expect(shortcutGroup('present')).toBe('view');
  });
});
