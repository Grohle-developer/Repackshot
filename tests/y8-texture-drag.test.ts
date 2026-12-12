// Phase Y8: placing a material's texture by dragging. The maths (a pointer's hit to an offset, a repeat and a turn, for
// every projection), one undo entry per drag, a material shared by several parts, the T key and the words. Nothing
// here needs the engine's wasm nor a DOM: the pointer handling (ui/panels/viewport-texture.ts) only feeds this maths.

import { afterEach, describe, expect, it } from 'vitest';
import { baseCoords, dominantAxis, distanceZoom, GESTURE_MIN_RADIUS, retarget, turnStep, uvAtPoint, zoomFromWheel, REPEAT_MAX, REPEAT_MIN } from '../src/core/texture-drag';
import { defaultMapping, newSlot, projectPoint, slotMapping, type TextureMapping, type TextureProjection } from '../src/core/textures';
import { ACTIONS, actionById, effectiveSpec, remapConflict } from '../src/ui/shortcuts';
import type { AppServices } from '../src/ui/ports';
import type { Ctx } from '../src/ui/reactive';
import { setLang, STRINGS, t, type StringKey } from '../src/ui/strings';
import { chosenSlot, cycleTextureSlot, mappedSlots, partsWith, startPlacingTexture, stopPlacingTexture, togglePlacingTexture } from '../src/ui/texture-commands';
import { createUiStore } from '../src/ui/ui-state';
import { GUIDES, guideKey } from '../src/ui/first-use';
import { exampleStore } from './helpers';

afterEach(() => setLang('en'));

const IMG = { id: 'tex:0000000000000000', name: 'a.png', width: 200, height: 100 };
const ASPECT = IMG.width / IMG.height;

const mapping = (projection: TextureProjection, over: Partial<TextureMapping> = {}): TextureMapping => ({
  ...defaultMapping(80),
  projection,
  rotationDeg: 25,
  offset: [0.13, -0.07],
  repeat: [1.5, 2],
  ...over,
});

/** Where a point reads the image: the first coordinate pair (every case here is one projection's single reading). */
const read = (m: TextureMapping, p: number[], n: number[], uv?: [number, number], axis?: 'X' | 'Y' | 'Z') => {
  const all = projectPoint(m, p, n, ASPECT, uv);
  // BOX blends by the face's axes; the dominant one is what a drag follows.
  const i = m.projection === 'BOX' ? ['X', 'Y', 'Z'].indexOf(axis ?? dominantAxis(n)) : 0;
  const hit = m.projection === 'BOX' ? all.find((_, k) => ['X', 'Y', 'Z'][k] === (axis ?? dominantAxis(n))) ?? all[Math.min(i, all.length - 1)] : all[0];
  return [hit.u, hit.v] as const;
};

/** A point on a surface and its normal, per projection: two points on the same face or sweep of surface. */
const SURFACES: { name: string; m: TextureMapping; p0: number[]; p1: number[]; n0: number[]; n1: number[]; uv0?: [number, number]; uv1?: [number, number] }[] = [
  { name: 'UV', m: mapping('UV'), p0: [0, 0, 0], p1: [0, 0, 0], n0: [0, 0, 1], n1: [0, 0, 1], uv0: [0.3, 0.4], uv1: [0.55, 0.2] },
  { name: 'PLANAR (Z)', m: mapping('PLANAR', { axis: 'Z' }), p0: [10, 20, 5], p1: [31, 4, 5], n0: [0, 0, 1], n1: [0, 0, 1] },
  { name: 'PLANAR (X)', m: mapping('PLANAR', { axis: 'X' }), p0: [10, 20, 5], p1: [10, 33, 17], n0: [1, 0, 0], n1: [1, 0, 0] },
  { name: 'BOX front (-Y)', m: mapping('BOX'), p0: [5, -30, 8], p1: [22, -30, -12], n0: [0, -1, 0], n1: [0, -1, 0] },
  { name: 'BOX back (+Y)', m: mapping('BOX'), p0: [5, 30, 8], p1: [-17, 30, 20], n0: [0, 1, 0], n1: [0, 1, 0] },
  { name: 'BOX top (+Z)', m: mapping('BOX'), p0: [5, 3, 30], p1: [-12, 18, 30], n0: [0, 0, 1], n1: [0, 0, 1] },
  { name: 'BOX side (+X)', m: mapping('BOX'), p0: [30, 3, 6], p1: [30, -14, 19], n0: [1, 0, 0], n1: [1, 0, 0] },
  { name: 'CYLINDRICAL (Z)', m: mapping('CYLINDRICAL', { axis: 'Z', repeat: [1, 1] }), p0: [20, 0, 4], p1: [14.14, 14.14, 13], n0: [1, 0, 0], n1: [0.707, 0.707, 0] },
  { name: 'CYLINDRICAL (X)', m: mapping('CYLINDRICAL', { axis: 'X' }), p0: [3, 18, 9], p1: [11, 9, 17], n0: [0, 1, 0], n1: [0, 0.5, 0.86] },
  { name: 'SPHERICAL', m: mapping('SPHERICAL'), p0: [20, 0, 0], p1: [10, 10, 10], n0: [1, 0, 0], n1: [0.577, 0.577, 0.577] },
];

const near = (a: readonly number[], b: readonly number[], tol = 1e-9) => {
  for (let i = 0; i < a.length; i++) expect(Math.abs(a[i] - b[i]), `component ${i}: ${a[i]} vs ${b[i]}`).toBeLessThan(tol);
};

describe('a move keeps the texel under the pointer', () => {
  for (const s of SURFACES) {
    it(`${s.name}: the texel read at the grab is read at the pointer afterwards`, () => {
      const axis = dominantAxis(s.n0);
      const c0 = baseCoords(s.m, s.p0, s.n0, ASPECT, s.uv0, axis);
      const c1 = baseCoords(s.m, s.p1, s.n1, ASPECT, s.uv1, axis);
      const before = read(s.m, s.p0, s.n0, s.uv0, axis);
      const moved = { ...s.m, ...retarget(s.m, c0, c1) };
      near(read(moved, s.p1, s.n1, s.uv1, axis), before);
      // A move leaves the scale and the turn alone.
      expect(moved.repeat).toEqual(s.m.repeat);
      expect(moved.rotationDeg).toBe(s.m.rotationDeg);
      // And it did move something.
      expect(moved.offset).not.toEqual(s.m.offset);
    });
  }

  it('a point that stays put changes nothing', () => {
    const s = SURFACES[1];
    const c = baseCoords(s.m, s.p0, s.n0, ASPECT);
    const r = retarget(s.m, c, c);
    near(r.offset, s.m.offset);
  });

  it('round the seam of a cylinder the texture follows the pointer the short way', () => {
    const m = mapping('CYLINDRICAL', { axis: 'Z', repeat: [1, 1], rotationDeg: 0 });
    // Just either side of the back (+Y), where u wraps from -0.5 to 0.5.
    const a = [1, 20, 5];
    const b = [-1, 20, 5];
    const c0 = baseCoords(m, a, [0, 1, 0], ASPECT);
    const c1 = baseCoords(m, b, [0, 1, 0], ASPECT);
    expect(Math.abs(c0[0] - c1[0])).toBeGreaterThan(0.9);
    const r = retarget(m, c0, c1);
    // The offset moves by the small angle between them, not by a whole turn.
    expect(Math.abs(r.offset[0] - m.offset[0])).toBeLessThan(0.05);
    const moved = { ...m, ...r };
    // Whole repeats: reading at b is reading a, modulo the repeat.
    const ua = read(m, a, [0, 1, 0])[0];
    const ub = read(moved, b, [0, 1, 0])[0];
    expect(Math.abs(((ua - ub) % 1) + (((ua - ub) % 1) < -0.5 ? 1 : ((ua - ub) % 1) > 0.5 ? -1 : 0))).toBeLessThan(1e-9);
  });
});

describe('scaling and turning about the point under the pointer', () => {
  for (const s of SURFACES) {
    it(`${s.name}: scaling keeps the grabbed texel fixed, and a point away from it moves by the zoom`, () => {
      const axis = dominantAxis(s.n0);
      const c0 = baseCoords(s.m, s.p0, s.n0, ASPECT, s.uv0, axis);
      const before = read(s.m, s.p0, s.n0, s.uv0, axis);
      const r = retarget(s.m, c0, c0, 2);
      const scaled = { ...s.m, ...r };
      near(read(scaled, s.p0, s.n0, s.uv0, axis), before);
      // Twice as large is half the repeats.
      near(scaled.repeat, [s.m.repeat[0] / 2, s.m.repeat[1] / 2]);
      expect(scaled.rotationDeg).toBe(s.m.rotationDeg);
      // The other point now reads closer to it: half the distance in the image (modulo the seam of the periodic ones).
      const far0 = read(s.m, s.p1, s.n1, s.uv1, axis);
      const far1 = read(scaled, s.p1, s.n1, s.uv1, axis);
      const d0 = Math.hypot(far0[0] - before[0], far0[1] - before[1]);
      const d1 = Math.hypot(far1[0] - before[0], far1[1] - before[1]);
      if (s.m.projection !== 'CYLINDRICAL' && s.m.projection !== 'SPHERICAL') expect(d1).toBeCloseTo(d0 / 2, 9);
      else expect(d1).toBeLessThan(d0 + 1e-9);
    });

    it(`${s.name}: turning keeps the grabbed texel fixed and adds the angle`, () => {
      const axis = dominantAxis(s.n0);
      const c0 = baseCoords(s.m, s.p0, s.n0, ASPECT, s.uv0, axis);
      const before = read(s.m, s.p0, s.n0, s.uv0, axis);
      const r = retarget(s.m, c0, c0, 1, 40);
      const turned = { ...s.m, ...r };
      near(read(turned, s.p0, s.n0, s.uv0, axis), before);
      expect(turned.rotationDeg).toBeCloseTo(s.m.rotationDeg + 40, 9);
      expect(turned.repeat).toEqual(s.m.repeat);
    });
  }

  it('a scale, a turn and a move together keep the texel under the pointer (a pinch)', () => {
    const s = SURFACES[1];
    const c0 = baseCoords(s.m, s.p0, s.n0, ASPECT);
    const c1 = baseCoords(s.m, s.p1, s.n1, ASPECT);
    const before = read(s.m, s.p0, s.n0);
    const pinched = { ...s.m, ...retarget(s.m, c0, c1, 1.7, -33) };
    near(read(pinched, s.p1, s.n1), before);
  });

  it('the repeat stops at the inspector\'s range, and a turn stays within a turn either way', () => {
    const m = mapping('PLANAR');
    expect(retarget(m, [0, 0], [0, 0], 1e9).repeat).toEqual([REPEAT_MIN, REPEAT_MIN]);
    expect(retarget(m, [0, 0], [0, 0], 1e-9).repeat).toEqual([REPEAT_MAX, REPEAT_MAX]);
    for (const deg of [-1000, -181, 0, 90, 540, 721]) {
      const r = retarget(m, [0, 0], [0, 0], 1, deg).rotationDeg;
      expect(r).toBeGreaterThan(-180.0001);
      expect(r).toBeLessThanOrEqual(180);
    }
  });

  it('the wheel: away from you enlarges, towards you shrinks', () => {
    expect(zoomFromWheel(-100)).toBeGreaterThan(1);
    expect(zoomFromWheel(100)).toBeLessThan(1);
  });

  it('a quarter-turn of the pointer around the grabbed point is 90 degrees, the way the hand goes', () => {
    const c: [number, number] = [200, 150];
    // On screen (y down): right of the point to above it is counter-clockwise, to below it clockwise.
    expect(turnStep(c, [240, 150], [200, 110])).toBeCloseTo(90, 9);
    expect(turnStep(c, [240, 150], [200, 190])).toBeCloseTo(-90, 9);
    expect(turnStep(c, [240, 150], [160, 150])).toBeCloseTo(180, 9);
    // Several steps add up to the whole turn; a different radius does not matter.
    let sum = 0;
    let at: [number, number] = [240, 150];
    for (const next of [[220, 120], [200, 90], [150, 80]] as [number, number][]) sum += turnStep(c, at, next)!, (at = next);
    expect(sum).toBeCloseTo(((Math.atan2(70, -50) * 180) / Math.PI) - 0, 6);
    // And the image takes it: its rotation grows by the angle, about the point.
    const m = mapping('PLANAR');
    expect(retarget(m, [0.1, 0.2], [0.1, 0.2], 1, turnStep(c, [240, 150], [200, 110])!).rotationDeg).toBeCloseTo(m.rotationDeg + 90, 9);
  });

  it('near the grabbed point the pointer says nothing: no wild spin, no wild zoom', () => {
    const c: [number, number] = [0, 0];
    expect(turnStep(c, [GESTURE_MIN_RADIUS - 1, 0], [0, 40])).toBeNull();
    expect(turnStep(c, [40, 0], [0, GESTURE_MIN_RADIUS - 1])).toBeNull();
    expect(distanceZoom(c, [GESTURE_MIN_RADIUS - 1, 0], [40, 0])).toBeNull();
    expect(distanceZoom(c, [40, 0], [3, 3])).toBeNull();
  });

  it('Shift+drag zooms by the change of distance from the grabbed point', () => {
    const c: [number, number] = [100, 100];
    expect(distanceZoom(c, [140, 100], [180, 100])).toBeCloseTo(2, 9);
    expect(distanceZoom(c, [100, 140], [100, 120])).toBeCloseTo(0.5, 9);
    // Round the point at the same distance it does not zoom.
    expect(distanceZoom(c, [140, 100], [100, 60])).toBeCloseTo(1, 9);
  });
})

describe('the face a BOX drag works on', () => {
  it('is the axis the normal looks along most', () => {
    expect(dominantAxis([0, -1, 0])).toBe('Y');
    expect(dominantAxis([0.2, 0.1, -0.97])).toBe('Z');
    expect(dominantAxis([-0.9, 0.3, 0.1])).toBe('X');
  });

  it('keeps tracking on that face when the pointer crosses onto a sloping one', () => {
    const m = mapping('BOX');
    const p0 = [5, -30, 8];
    const p1 = [22, -29, -12];
    const n1 = [0.1, -0.99, 0.05];
    const c0 = baseCoords(m, p0, [0, -1, 0], ASPECT, undefined, 'Y');
    const c1 = baseCoords(m, p1, n1, ASPECT, undefined, 'Y');
    const moved = { ...m, ...retarget(m, c0, c1) };
    near(read(moved, p1, n1, undefined, 'Y'), read(m, p0, [0, -1, 0], undefined, 'Y'));
  });
});

describe('texture coordinates under a pick (UV)', () => {
  // Two triangles of a unit quad in the plane Z = 0, with coordinates that are not the positions.
  const mesh = {
    positions: new Float32Array([0, 0, 0, 10, 0, 0, 10, 10, 0, 0, 10, 0]),
    indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
    uvs: new Float32Array([0, 0, 0.5, 0, 0.5, 1, 0, 1]),
    uvs2: new Float32Array([1, 1, 1, 0, 0, 0, 0, 1]),
  };

  it('are interpolated across the triangle that was hit', () => {
    near(uvAtPoint(mesh, 0, [5, 2, 0], 0)!, [0.25, 0.2]);
    near(uvAtPoint(mesh, 1, [2, 6, 0], 0)!, [0.1, 0.6]);
    near(uvAtPoint(mesh, 0, [5, 2, 0], 1)!, [0.8, 0.5]);
  });

  it('are nothing without a set, and a UV move follows the pointer over the mesh', () => {
    expect(uvAtPoint({ ...mesh, uvs: undefined }, 0, [5, 2, 0], 0)).toBeNull();
    const m = mapping('UV', { rotationDeg: 0, repeat: [2, 2] });
    const a = uvAtPoint(mesh, 0, [8, 3, 0], 0)!;
    const b = uvAtPoint(mesh, 1, [1, 7, 0], 0)!;
    const moved = { ...m, ...retarget(m, a, b) };
    near(read(moved, [1, 7, 0], [0, 0, 1], b), read(m, [8, 3, 0], [0, 0, 1], a));
  });
});

// ------------------------------------------------------------------ the store

function setup(slots: ('color' | 'roughness')[] = ['color']) {
  const { store, ids } = exampleStore();
  const mat = store.get().scene.nodes[ids.body].material!;
  for (const slot of slots) store.dispatch({ type: 'texture/setSlot', material: mat, slot, value: newSlot(slot, IMG), label: 'load' });
  const ctx: Ctx = { store, ui: createUiStore(), services: {} as unknown as AppServices };
  return { store, ids, mat, ctx };
}

describe('a drag is one undo entry', () => {
  it('many writes of one gesture undo together, and the inspector reads the same mapping', () => {
    const { store, mat } = setup();
    const loaded = store.get();
    const before = store.history().undo.length;
    const m0 = store.get().materials[mat].textures.mapping;
    for (let i = 1; i <= 12; i++) {
      const r = retarget(m0, [0.1, 0.1], [0.1 + i * 0.01, 0.1 - i * 0.02]);
      store.dispatch({ type: 'texture/setMapping', material: mat, patch: { offset: r.offset }, gesture: 'texture-1', label: 'place' });
    }
    expect(store.history().undo.length).toBe(before + 1);
    // What the inspector's offset field shows is this mapping's offset.
    expect(store.get().materials[mat].textures.mapping.offset).not.toEqual(m0.offset);
    store.undo();
    expect(store.get().materials[mat].textures).toEqual(loaded.materials[mat].textures);
    store.redo();
    expect(store.get().materials[mat].textures.mapping.offset).not.toEqual(m0.offset);
  });

  it('a slot with its own mapping is placed on its own and the shared one stays', () => {
    const { store, mat } = setup(['color', 'roughness']);
    store.dispatch({ type: 'texture/setMapping', material: mat, slot: 'roughness', patch: { projection: 'PLANAR' }, label: 'own' });
    const shared = store.get().materials[mat].textures.mapping;
    store.dispatch({ type: 'texture/setMapping', material: mat, slot: 'roughness', patch: { offset: [0.4, 0.4] }, gesture: 'texture-2', label: 'place' });
    const t = store.get().materials[mat].textures;
    expect(slotMapping(t, 'roughness').offset).toEqual([0.4, 0.4]);
    expect(slotMapping(t, 'color')).toEqual(shared);
  });
});

describe('the inspector follows the drag', () => {
  it("shows and edits the chosen slot's own mapping while the mode places it, and the shared one otherwise", () => {
    const { store, ids, mat, ctx } = setup(['color', 'roughness']);
    store.dispatch({ type: 'scene/select', ids: [ids.body], mode: 'set' });
    store.dispatch({ type: 'texture/setMapping', material: mat, slot: 'roughness', patch: { projection: 'PLANAR' }, label: 'own' });
    const shared0 = store.get().materials[mat].textures.mapping;
    // The mode on the colour map (shared mapping): the fields are the shared mapping.
    startPlacingTexture(ctx);
    expect(chosenSlot(store.get(), ctx.ui.get().textureTool, mat)).toBeUndefined();
    // Next map: the roughness map, which has its own: the fields are its mapping.
    cycleTextureSlot(ctx);
    const slot = chosenSlot(store.get(), ctx.ui.get().textureTool, mat);
    expect(slot).toBe('roughness');
    const read = () => {
      const t0 = store.get().materials[mat].textures;
      const k = chosenSlot(store.get(), ctx.ui.get().textureTool, mat);
      return k ? t0[k]!.mapping! : t0.mapping;
    };
    const m0 = read();
    expect(m0.projection).toBe('PLANAR');
    // A drag on that slot, as the viewport writes it (the slot's own mapping, one gesture).
    const c0 = baseCoords(m0, [10, 20, 5], [0, 0, 1], ASPECT);
    const c1 = baseCoords(m0, [31, 4, 5], [0, 0, 1], ASPECT);
    const r = retarget(m0, c0, c1, 1.5, 30);
    store.dispatch({ type: 'texture/setMapping', material: mat, slot: 'roughness', patch: r, gesture: 'texture-9', label: 'place' });
    // What the inspector's offset, repeat and rotation fields read is the dragged mapping, and the shared one is untouched.
    expect(read().offset).toEqual(r.offset);
    expect(read().repeat).toEqual(r.repeat);
    expect(read().rotationDeg).toBe(r.rotationDeg);
    expect(store.get().materials[mat].textures.mapping).toEqual(shared0);
    // A field edited there goes to the same slot.
    store.dispatch({ type: 'texture/setMapping', material: mat, slot: chosenSlot(store.get(), ctx.ui.get().textureTool, mat), patch: { rotationDeg: 5 }, label: 'field' });
    expect(read().rotationDeg).toBe(5);
    expect(store.get().materials[mat].textures.mapping.rotationDeg).toBe(shared0.rotationDeg);
    stopPlacingTexture(ctx);
    expect(read()).toEqual(store.get().materials[mat].textures.mapping);
  });
});

describe('a material shared by several parts', () => {
  it('is one mapping: every part that shows it changes, and the mode says how many', () => {
    const { store, ids, mat, ctx } = setup();
    // The collar shows the body's material too.
    store.dispatch({ type: 'material/assign', material: mat, targets: [ids.collar], mode: 'REPLACE', label: 'share' } as never);
    expect(store.get().scene.nodes[ids.collar].material).toBe(mat);
    expect(partsWith(ctx, mat).length).toBeGreaterThanOrEqual(2);
    store.dispatch({ type: 'texture/setMapping', material: mat, patch: { offset: [0.25, 0.5] }, gesture: 'texture-3', label: 'place' });
    for (const id of [ids.body, ids.collar]) {
      const m = store.get().materials[store.get().scene.nodes[id].material!];
      expect(slotMapping(m.textures, 'color').offset).toEqual([0.25, 0.5]);
    }
  });
});

describe('the mode', () => {
  it('starts on the selected part\'s first mapped slot, cycles the others, and leaves', () => {
    const { store, ids, mat, ctx } = setup(['color', 'roughness']);
    store.dispatch({ type: 'scene/select', ids: [ids.body], mode: 'set' });
    expect(mappedSlots(store.get().materials[mat].textures)).toEqual(['color', 'roughness']);
    expect(startPlacingTexture(ctx)).toBe(true);
    expect(ctx.ui.get().textureTool).toEqual({ material: mat, slot: 'color' });
    cycleTextureSlot(ctx);
    expect(ctx.ui.get().textureTool?.slot).toBe('roughness');
    cycleTextureSlot(ctx);
    expect(ctx.ui.get().textureTool?.slot).toBe('color');
    expect(togglePlacingTexture(ctx)).toBe(true);
    expect(ctx.ui.get().textureTool).toBeNull();
    stopPlacingTexture(ctx);
    expect(ctx.ui.get().textureTool).toBeNull();
  });

  it('is refused, with a word, where nothing has an image map; and the label tool gives way to it', () => {
    const { store, ids, ctx } = setup([]);
    store.dispatch({ type: 'scene/select', ids: [ids.body], mode: 'set' });
    expect(startPlacingTexture(ctx)).toBe(false);
    expect(ctx.ui.get().textureTool).toBeNull();
    expect(ctx.ui.get().toasts.some((x) => x.text === t('texture.place.none'))).toBe(true);
    const full = setup();
    full.store.dispatch({ type: 'scene/select', ids: [full.ids.body], mode: 'set' });
    full.ctx.ui.set({ labelTool: { kind: 'move', material: full.mat, label: 'lb1' } });
    expect(startPlacingTexture(full.ctx)).toBe(true);
    expect(full.ctx.ui.get().labelTool).toBeNull();
  });

  it('is the starting guide\'s feature: three steps, each with words in both languages', () => {
    const g = GUIDES.find((x) => x.id === 'texture-drag')!;
    expect(g.steps.map((s) => s.id)).toEqual(['drag', 'scale', 'leave']);
    for (const s of g.steps) for (const part of ['title', 'text'] as const) {
      const k = guideKey('texture-drag', s.id, part);
      expect(STRINGS.en[k].length, k).toBeGreaterThan(0);
      expect(STRINGS.es[k].length, k).toBeGreaterThan(0);
    }
  });
});

describe('the T shortcut', () => {
  it('belongs to Place texture and to no other action, even as an alternate', () => {
    const a = actionById('placeTexture')!;
    expect(effectiveSpec(a)).toBe('t');
    expect(remapConflict('placeTexture', 't')).toBeNull();
    const all = ACTIONS.flatMap((x) => [effectiveSpec(x), ...(x.altKeys ?? [])]).filter((k) => k !== undefined);
    expect(all.filter((k) => k === 't')).toHaveLength(1);
    // Every spec in the map is used once, so no two actions answer the same keys.
    const dup = all.filter((k, i) => all.indexOf(k) !== i);
    expect(dup).toEqual([]);
  });
});

describe('the words', () => {
  const KEYS: StringKey[] = [
    'action.placeTexture',
    'texture.place',
    'texture.placeAux',
    'texture.place.none',
    'texture.place.noUv',
    'viewport.placeTexture',
    'viewport.textureNext',
    'viewport.textureShared',
    'undo.texturePlace',
    'fug.name.texture-drag',
  ] as StringKey[];

  it('exist in English and in Spanish, and keep their placeholders', () => {
    for (const k of KEYS) {
      const en = STRINGS.en[k];
      const es = STRINGS.es[k];
      expect(en.length, k).toBeGreaterThan(0);
      expect(es.length, k).toBeGreaterThan(0);
      expect(es, k).not.toBe(en);
      const holes = (s: string) => (s.match(/\{\w+\}/g) ?? []).sort().join();
      expect(holes(es), k).toBe(holes(en));
    }
  });

  it('read in the language chosen', () => {
    setLang('es');
    expect(t('texture.place')).toBe('Colocar textura');
    setLang('en');
    expect(t('texture.place')).toBe('Place texture');
  });
});
