// Phase S9c without the DOM: cloth for any material, and from the material itself. Which materials are soft and what
// their parts start with as cloth; the new handles of a cloth (how easily it folds, its damping, its friction) and
// that a cloth without them is simulated with the same numbers as before; *Simulate physics* of a material (every
// part that wears it, one undo step, the handles of all of them at once); *Simulate as cloth* of any part; the project
// round trip; both languages.

import { describe, expect, it } from 'vitest';
import { clothParams, clothParts, clothPropsOf, clothSpec, cltBytes, isClothPart, materialCloth, materialParts, sanitizeClothProps, softStart, type ClothProps } from '../src/core/cloth';
import type { Vec3 } from '../src/core/math';
import { defaultParams } from '../src/core/primitives';
import type { NodeId } from '../src/core/scene';
import { planIsEmpty, startPlan } from '../src/core/start-plan';
import { createInitialState, createStore, reduce, type ProjectState } from '../src/core/store';
import { CLOTH_LIMITS, DEFAULT_FABRIC, FABRIC_PRESETS, fabricPreset, SOFT_MATERIALS } from '../src/data/fabrics';
import { MATERIAL_PRESETS } from '../src/data/materials';
import type { PrimitiveKind } from '../src/data/primitives';
import { loadProject, serializeProject } from '../src/io/project';
import { setMaterialCloth, simulateAsCloth, simulateMaterial } from '../src/ui/cloth-material';
import { planLine } from '../src/ui/physics-lines';
import type { AppServices } from '../src/ui/ports';
import type { Ctx } from '../src/ui/reactive';
import { STRINGS } from '../src/ui/strings';
import { createUiStore } from '../src/ui/ui-state';

function addPrimitive(state: ProjectState, kind: PrimitiveKind, position: Vec3, name: string, params = defaultParams(kind, 200)): { state: ProjectState; id: NodeId } {
  const next = reduce(state, { type: 'scene/addPrimitive', kind, params, position, name });
  return { state: next, id: next.selection.ids[0] };
}

/** A box on the floor, two planes above it wearing `fabric` (one material for both) and a third plane of steel. */
function scene(fabric = 'DENIM'): { state: ProjectState; box: NodeId; a: NodeId; b: NodeId; steel: NodeId; material: string } {
  const box = addPrimitive(createInitialState(), 'BOX', [0, 0, 50], 'Box', { ...defaultParams('BOX', 200), width: 100, depth: 100, height: 100 });
  const a = addPrimitive(box.state, 'PLANE', [0, 0, 150], 'Sheet A', { width: 300, depth: 300 });
  const b = addPrimitive(a.state, 'PLANE', [0, 0, 200], 'Sheet B', { width: 200, depth: 200 });
  const c = addPrimitive(b.state, 'PLANE', [0, 0, 250], 'Plate', { width: 200, depth: 200 });
  let s = reduce(c.state, { type: 'material/assign', preset: fabric, targets: [a.id, b.id], mode: 'REPLACE' });
  s = reduce(s, { type: 'material/assign', preset: 'STEEL_BRUSHED', targets: [c.id], mode: 'REPLACE' });
  const material = s.scene.nodes[a.id].material!;
  expect(s.scene.nodes[b.id].material).toBe(material);
  return { state: s, box: box.id, a: a.id, b: b.id, steel: c.id, material };
}

function ctxOf(state: ProjectState): Ctx {
  return { store: createStore(state), ui: createUiStore(), services: {} as AppServices };
}

describe('which materials are soft, and what their parts start with', () => {
  it('a catalogue fabric moves like its fabric; any other fabric as the default; hard materials are not soft', () => {
    const inst = (preset: string | null, origin: string | null, category: string) => ({ preset, origin, category }) as Parameters<typeof softStart>[0];
    expect(softStart(inst('DENIM', 'DENIM', 'FABRIC'))).toEqual({ fabric: 'DENIM' });
    expect(softStart(inst('SATIN', 'SATIN', 'FABRIC'))).toEqual({ fabric: 'SILK', weightGsm: 100 });
    // Detached from the catalogue (the person's own material now): what it was made from still says how it moves.
    expect(softStart(inst(null, 'LEATHER', 'OTHER'))).toEqual({ fabric: 'LEATHER_THIN' });
    // A fabric that is in no table (imported, or the person's own): the default fabric.
    expect(softStart(inst(null, null, 'FABRIC'))).toEqual({ fabric: DEFAULT_FABRIC });
    // Not soft: a metal, glass, and carbon fibre (a weave by its look, a rigid part).
    expect(softStart(inst('STEEL_BRUSHED', 'STEEL_BRUSHED', 'METAL'))).toBeNull();
    expect(softStart(inst('CARBON', 'CARBON', 'OTHER'))).toBeNull();
    expect(softStart(undefined)).toBeNull();
    // What it gives back is a copy: editing it does not touch the table.
    const start = softStart(inst('COTTON', 'COTTON', 'FABRIC'))!;
    start.fabric = 'DENIM';
    expect(SOFT_MATERIALS.COTTON.fabric).toBe('COTTON_FINE');
  });

  it('the table names catalogue materials and fabrics that exist, with values within the cloth’s limits, and covers every catalogue fabric', () => {
    const catalogue = new Map(MATERIAL_PRESETS.map((m) => [m.key, m]));
    for (const [key, start] of Object.entries(SOFT_MATERIALS)) {
      expect(catalogue.has(key), key).toBe(true);
      expect(fabricPreset(start.fabric).key, key).toBe(start.fabric);
      expect(sanitizeClothProps(start), key).toEqual(start);
    }
    for (const m of MATERIAL_PRESETS) if (m.category === 'FABRIC') expect(SOFT_MATERIALS[m.key], m.key).toBeTruthy();
  });
});

describe('the handles of a cloth', () => {
  it('a cloth without the new handles is simulated with the numbers it had', () => {
    for (const f of FABRIC_PRESETS) {
      for (const k of [undefined, 0.5, 3]) {
        const p = clothParams({ fabric: f.key, ...(k ? { stiffness: k } : {}) });
        const s = k ?? 1;
        expect(p.stretch).toBe(f.stretch * s);
        expect(p.shear).toBe(f.shear * s);
        expect(p.bend).toBe(f.bend * s);
        expect(p.damping).toBe(f.damping);
        expect(p.friction).toBe(f.friction);
      }
    }
    // And so is the scene the simulator is given, byte for byte.
    const { state, a } = scene();
    const cloth = reduce(state, { type: 'physics/set', ids: [a], patch: { role: 'CLOTH' } });
    const same = reduce(cloth, { type: 'physics/cloth', ids: [a], patch: { bending: null, damping: null, friction: null } });
    expect(Array.from(cltBytes(clothSpec(same)!))).toEqual(Array.from(cltBytes(clothSpec(cloth)!)));
  });

  it('Folds scales the bending alone, on top of Stiffness; damping and friction are its own; all within their ranges', () => {
    const base = clothParams({ fabric: 'DENIM', stiffness: 2 });
    const soft = clothParams({ fabric: 'DENIM', stiffness: 2, bending: 0.25 });
    expect(soft.bend).toBeCloseTo(base.bend * 0.25, 12);
    expect(soft.stretch).toBe(base.stretch);
    expect(soft.shear).toBe(base.shear);
    const own = clothParams({ fabric: 'DENIM', damping: 4, friction: 0.1 });
    expect([own.damping, own.friction]).toEqual([4, 0.1]);
    expect(clothParams({ fabric: 'DENIM', bending: 1e9 }).bend).toBe(fabricPreset('DENIM').bend * CLOTH_LIMITS.bending.max);
    expect(clothParams({ fabric: 'DENIM', damping: -3, friction: 99 })).toMatchObject({ damping: CLOTH_LIMITS.damping.min, friction: CLOTH_LIMITS.friction.max });
    // The simulator gets them: another fold, other bytes.
    const { state, a } = scene();
    const cloth = reduce(state, { type: 'physics/set', ids: [a], patch: { role: 'CLOTH' } });
    const folded = reduce(cloth, { type: 'physics/cloth', ids: [a], patch: { bending: 0.25 } });
    expect(clothSpec(folded)!.pieces[0].params.bend).toBeCloseTo(clothSpec(cloth)!.pieces[0].params.bend * 0.25, 12);
    expect(Array.from(cltBytes(clothSpec(folded)!))).not.toEqual(Array.from(cltBytes(clothSpec(cloth)!)));
  });

  it('a project keeps them, and drops one out of range', async () => {
    const { state, a } = scene();
    const props: ClothProps = { fabric: 'LINEN', stiffness: 1.5, bending: 0.4, damping: 2.5, friction: 0.9 };
    let s = reduce(state, { type: 'physics/set', ids: [a], patch: { role: 'CLOTH' } });
    s = reduce(s, { type: 'physics/cloth', ids: [a], patch: props });
    const back = loadProject(await serializeProject(s).text()).state;
    expect(back.scene.nodes[a].physics).toEqual({ role: 'CLOTH', cloth: props });
    expect(sanitizeClothProps({ bending: 0.4, damping: 99, friction: -1 })).toEqual({ bending: 0.4 });
    expect(sanitizeClothProps({ bending: 'soft' })).toBeNull();
  });
});

describe('Simulate physics, from the material', () => {
  it('speaks for the parts that wear the material whole: all, none or some of them cloth', () => {
    const { state, a, b, steel, material } = scene();
    expect(materialParts(state, material)).toEqual([a, b]);
    expect(materialCloth(state, material)).toEqual({ parts: [a, b], on: false });
    const one = reduce(state, { type: 'physics/set', ids: [a], patch: { role: 'CLOTH' } });
    expect(materialCloth(one, material).on).toBeNull();
    const both = reduce(one, { type: 'physics/set', ids: [b], patch: { role: 'CLOTH' } });
    expect(materialCloth(both, material).on).toBe(true);
    // The steel plate is another material's (the box under it wears the same steel); a material nothing wears has no parts.
    expect(materialParts(state, state.scene.nodes[steel].material!)).toContain(steel);
    expect(materialParts(state, state.scene.nodes[steel].material!)).not.toContain(a);
    expect(materialCloth(state, 'nothing')).toEqual({ parts: [], on: false });
  });

  it('on: every part that wears it becomes cloth with the fabric the material moves like, as one undo step; off: static again', () => {
    const { state, a, b, steel, material } = scene('DENIM');
    const ctx = ctxOf(state);
    const steps = ctx.store.history().undo.length;
    simulateMaterial(ctx, material, true);
    let s = ctx.store.get();
    expect(ctx.store.history().undo.length).toBe(steps + 1);
    expect(ctx.store.history().undo[0]).toMatch(/Simulate physics of Denim/);
    for (const p of [a, b]) {
      expect(s.scene.nodes[p].physics).toEqual({ role: 'CLOTH', cloth: { fabric: 'DENIM' } });
      expect(isClothPart(s, p)).toBe(true);
    }
    expect(isClothPart(s, steel)).toBe(false);
    expect(clothParts(s)).toEqual([a, b]);
    expect(clothSpec(s)!.pieces.map((p) => p.params.massPerArea)).toEqual([0.4, 0.4]);
    // WS4: the switch is in the Material section, which the Physics workspace does not show: the workspace stays.
    expect(ctx.ui.get().workspace).toBe('render');
    // Off: static again; what was set stays for the next time.
    simulateMaterial(ctx, material, false);
    s = ctx.store.get();
    expect(ctx.store.history().undo.length).toBe(steps + 2);
    expect(materialCloth(s, material).on).toBe(false);
    expect(clothPropsOf(reduce(s, { type: 'physics/set', ids: [a], patch: { role: 'CLOTH' } }), a)).toEqual({ fabric: 'DENIM' });
    // One undo takes the whole switch back.
    ctx.store.undo();
    expect(materialCloth(ctx.store.get(), material).on).toBe(true);
    ctx.store.undo();
    expect(ctx.store.get().scene.nodes[a].physics).toBeUndefined();
  });

  it('a part that already chose its fabric keeps it; the handles edit every cloth part of the material at once', () => {
    const { state, a, b, material } = scene('SATIN');
    const chosen = reduce(reduce(state, { type: 'physics/set', ids: [a], patch: { role: 'CLOTH' } }), { type: 'physics/cloth', ids: [a], patch: { fabric: 'CANVAS' } });
    const ctx = ctxOf(chosen);
    expect(materialCloth(chosen, material).on).toBeNull();
    simulateMaterial(ctx, material, true);
    expect(clothPropsOf(ctx.store.get(), a)).toEqual({ fabric: 'CANVAS' });
    expect(clothPropsOf(ctx.store.get(), b)).toEqual({ fabric: 'SILK', weightGsm: 100 });
    const steps = ctx.store.history().undo.length;
    setMaterialCloth(ctx, material, { stiffness: 2, bending: 0.3 });
    expect(clothPropsOf(ctx.store.get(), a)).toMatchObject({ fabric: 'CANVAS', stiffness: 2, bending: 0.3 });
    expect(clothPropsOf(ctx.store.get(), b)).toMatchObject({ fabric: 'SILK', stiffness: 2, bending: 0.3 });
    expect(ctx.store.history().undo[0]).toMatch(/Cloth of Satin/);
    // A drag of a handle is one step; null gives the fabric's value back.
    setMaterialCloth(ctx, material, { weightGsm: 150 }, 'g');
    setMaterialCloth(ctx, material, { weightGsm: 180 }, 'g');
    expect(ctx.store.history().undo.length).toBe(steps + 2);
    setMaterialCloth(ctx, material, { weightGsm: null, bending: null });
    expect(clothPropsOf(ctx.store.get(), b)).toEqual({ fabric: 'SILK', stiffness: 2 });
    // With the switch off the handles touch nothing.
    simulateMaterial(ctx, material, false);
    const before = ctx.store.get();
    setMaterialCloth(ctx, material, { stiffness: 5 });
    expect(ctx.store.get()).toBe(before);
  });

  it('a material nothing wears says so and changes nothing', () => {
    const { state } = scene();
    const ctx = ctxOf(state);
    simulateMaterial(ctx, 'nothing', true);
    expect(ctx.store.get()).toBe(state);
    expect(ctx.ui.get().toasts.at(-1)?.text).toBe(STRINGS.en['cloth.materialNoParts']);
  });
});

describe('Simulate as cloth, for any part', () => {
  it('a part of any material becomes cloth: the default fabric for a hard material, its own for a soft one; one undo step', () => {
    const { state, a, steel, box } = scene('LINEN');
    const ctx = ctxOf(state);
    const steps = ctx.store.history().undo.length;
    simulateAsCloth(ctx, [steel, a]);
    const s = ctx.store.get();
    expect(ctx.store.history().undo.length).toBe(steps + 1);
    expect(ctx.store.history().undo[0]).toMatch(/as cloth/);
    // Steel has no fabric of its own: the default one, with no fields stored.
    expect(s.scene.nodes[steel].physics).toEqual({ role: 'CLOTH' });
    expect(clothParams(clothPropsOf(s, steel)).massPerArea).toBe(fabricPreset(DEFAULT_FABRIC).weightGsm / 1000);
    expect(s.scene.nodes[a].physics).toEqual({ role: 'CLOTH', cloth: { fabric: 'LINEN' } });
    expect(clothParts(s)).toContain(steel);
    expect(ctx.ui.get().workspace).toBe('physics');
    // The box under them is still what they fall on.
    expect(clothSpec(s)!.statics.length).toBeGreaterThan(0);
    expect(isClothPart(s, box)).toBe(false);
    // Already cloth: nothing to do, and it says so.
    simulateAsCloth(ctx, [steel]);
    expect(ctx.store.get()).toBe(s);
    expect(ctx.ui.get().toasts.at(-1)?.text).toBe(STRINGS.en['cloth.nothing']);
  });

  it('the physics bar says the cloth a Start will drape (it said "Nothing to simulate" over a scene whose only mover was cloth)', () => {
    const { state, a, b, material } = scene();
    expect(planIsEmpty(startPlan(state))).toBe(true);
    expect(planLine(startPlan(state))).toBe(STRINGS.en['phys.plan.nothing']);
    expect(STRINGS.en['phys.plan.nothing']).toMatch(/Dynamic or Cloth/);
    const one = reduce(state, { type: 'physics/set', ids: [a], patch: { role: 'CLOTH' } });
    expect(startPlan(one).cloth).toBe(1);
    expect(planIsEmpty(startPlan(one))).toBe(false);
    expect(planLine(startPlan(one))).toBe('Start simulates: 1 cloth part');
    const ctx = ctxOf(state);
    simulateMaterial(ctx, material, true);
    expect(planLine(startPlan(ctx.store.get()))).toBe('Start simulates: 2 cloth parts');
    // A hidden cloth is not draped, and is not counted.
    const hidden: ProjectState = { ...ctx.store.get(), scene: { ...ctx.store.get().scene, nodes: { ...ctx.store.get().scene.nodes, [b]: { ...ctx.store.get().scene.nodes[b], visible: false } } } };
    expect(startPlan(hidden).cloth).toBe(1);
  });

  it('every word of it is said in English and in Spanish', () => {
    const keys = [
      'cloth.bending', 'cloth.bendingAux', 'cloth.damping', 'cloth.dampingAux', 'cloth.friction', 'cloth.frictionAux', 'cloth.fabricValues', 'cloth.materialHead', 'cloth.simulate', 'cloth.movesLike', 'cloth.more',
      'cloth.materialOn', 'cloth.materialOff', 'cloth.materialSome', 'cloth.materialNoParts', 'cloth.nothing', 'ops.asCloth', 'ops.asClothAux', 'undo.asCloth', 'undo.simulateMaterial', 'undo.unsimulateMaterial', 'undo.materialCloth',
    ] as const;
    for (const k of keys) {
      expect(STRINGS.en[k], k).toBeTruthy();
      expect(STRINGS.es[k], k).toBeTruthy();
      expect(STRINGS.es[k], k).not.toBe(STRINGS.en[k]);
    }
  });
});
