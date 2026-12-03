// Phase WS4 without the DOM (the browser walk is tools/physics-workspace-check.mjs): the Physics workspace's setup.
// The body presets (what each sets, which one a body's numbers are, giving them back); the table of what takes part
// in a simulation (bodies with the numbers the simulator gets, cloth, liquids and sources, what stays still); the two
// setups of the whole scene; how long a run lasts (its limits, the project file, and that the run is given it); the
// words in both languages.

import { describe, expect, it } from 'vitest';
import type { Vec3 } from '../src/core/math';
import { physicsOf, physicsSpec, roleOf, sanitizeSimulation, type PhysicsRunOptions } from '../src/core/physics';
import { clearedPatch, nodesThatMove, partsToDrop, presetOf, presetPatch, simulationOverview } from '../src/core/physics-overview';
import { defaultParams } from '../src/core/primitives';
import type { NodeId } from '../src/core/scene';
import { createInitialState, createStore, reduce, type ProjectState } from '../src/core/store';
import { BODY_PRESETS, MAX_SIMULATED_SECONDS, PHYSICS_DEFAULTS, PHYSICS_LIMITS, SIMULATION_LIMITS } from '../src/data/physics';
import type { PrimitiveKind } from '../src/data/primitives';
import { loadProject, serializeProject } from '../src/io/project';
import { simulateAsCloth } from '../src/ui/cloth-material';
import { convertToLiquid, convertToSource } from '../src/ui/liquid';
import * as phys from '../src/ui/physics';
import { applyBodyPreset, clearBody, everythingFalls, nothingMoves, pickRow, setRole, setRunSeconds } from '../src/ui/physics-setup';
import type { AppServices } from '../src/ui/ports';
import type { Ctx } from '../src/ui/reactive';
import { STRINGS } from '../src/ui/strings';
import { createUiStore } from '../src/ui/ui-state';
import { exampleState, keyIds } from './helpers';

function addPrimitive(state: ProjectState, kind: PrimitiveKind, position: Vec3, name: string): { state: ProjectState; id: NodeId } {
  const next = reduce(state, { type: 'scene/addPrimitive', kind, params: { ...defaultParams(kind, 200), width: 100, depth: 100, height: 100 }, position, name });
  return { state: next, id: next.selection.ids[0] };
}

/** A box on the floor, a ball of a box above it, and a sheet above both. */
function scene(): { state: ProjectState; table: NodeId; ball: NodeId; sheet: NodeId } {
  const table = addPrimitive(createInitialState(), 'BOX', [0, 0, 50], 'Table');
  const ball = addPrimitive(table.state, 'BOX', [0, 0, 300], 'Ball');
  const sheet = reduce(ball.state, { type: 'scene/addPrimitive', kind: 'PLANE', params: { width: 300, depth: 300 }, position: [0, 0, 500], name: 'Sheet' });
  return { state: sheet, table: table.id, ball: ball.id, sheet: sheet.selection.ids[0] };
}

function ctxOf(state: ProjectState, services: Partial<AppServices> = {}): Ctx {
  return { store: createStore(state), ui: createUiStore(), services: services as AppServices };
}

describe('the body presets', () => {
  it('eight, with stable keys, every number within the fields’ limits, named in both languages', () => {
    expect(BODY_PRESETS.map((p) => p.key)).toEqual(['RUBBER', 'PLASTIC', 'WOOD', 'METAL', 'GLASS', 'STONE', 'FOAM', 'CARDBOARD']);
    for (const p of BODY_PRESETS) {
      expect(p.density, p.key).toBeGreaterThanOrEqual(PHYSICS_LIMITS.density.min);
      expect(p.density, p.key).toBeLessThanOrEqual(PHYSICS_LIMITS.density.max);
      expect(p.friction, p.key).toBeGreaterThanOrEqual(PHYSICS_LIMITS.friction.min);
      expect(p.friction, p.key).toBeLessThanOrEqual(PHYSICS_LIMITS.friction.max);
      expect(p.bounciness, p.key).toBeGreaterThanOrEqual(0);
      expect(p.bounciness, p.key).toBeLessThanOrEqual(1);
      expect(p.label.en.length * p.label.es.length, p.key).toBeGreaterThan(0);
      // Each is told apart from the others by its numbers.
      expect(presetOf(p.density, p.friction, p.bounciness)).toBe(p.key);
    }
    expect(presetOf(1000, PHYSICS_DEFAULTS.friction, PHYSICS_DEFAULTS.bounciness)).toBeNull();
    expect(presetPatch('RUBBER')).toEqual({ density: 1100, friction: 0.9, bounciness: 0.8 });
    expect(presetPatch('JELLY')).toBeNull();
  });

  it('a preset gives the body its three numbers in one undo step, keeps its role, and reaches the simulator', () => {
    const { state, ball } = scene();
    const ctx = ctxOf(reduce(state, { type: 'physics/set', ids: [ball], patch: { role: 'DYNAMIC' } }));
    const undo = ctx.store.history().undo.length;
    applyBodyPreset(ctx, [ball], 'RUBBER');
    expect(physicsOf(ctx.store.get().scene.nodes[ball])).toEqual({ role: 'DYNAMIC', density: 1100, friction: 0.9, bounciness: 0.8 });
    expect(ctx.store.history().undo.length).toBe(undo + 1);
    expect(ctx.store.history().undo[0]).toBe('How Ball behaves');
    const body = physicsSpec(ctx.store.get())!.bodies[0];
    expect([body.density, body.friction, body.bounciness]).toEqual([1100, 0.9, 0.8]);
    expect(simulationOverview(ctx.store.get()).bodies[0]).toMatchObject({ id: ball, name: 'Ball', parts: 1, preset: 'RUBBER' });
    // Given back: its material's density, the default friction and bounciness; nothing of its own is left but the role.
    clearBody(ctx, [ball]);
    expect(physicsOf(ctx.store.get().scene.nodes[ball])).toEqual({ role: 'DYNAMIC', friction: PHYSICS_DEFAULTS.friction, bounciness: PHYSICS_DEFAULTS.bounciness });
    expect(simulationOverview(ctx.store.get()).bodies[0].preset).toBeNull();
    expect(clearedPatch().density).toBeNull();
    // A node that is gone, or a liquid, is left alone.
    const before = ctx.store.get();
    applyBodyPreset(ctx, ['nope'], 'METAL');
    expect(ctx.store.get()).toBe(before);
  });
});

describe('what takes part in a simulation', () => {
  it('nothing moves in a new scene: every part is still', () => {
    const { state } = scene();
    expect(simulationOverview(state)).toEqual({ bodies: [], cloth: [], liquids: [], statics: 3 });
  });

  it('a body, a cloth, a liquid and a source, each in its group; what is left stays still', () => {
    const { state, table, ball, sheet } = scene();
    const ctx = ctxOf(state);
    setRole(ctx, [ball], 'DYNAMIC');
    simulateAsCloth(ctx, [sheet]);
    let o = simulationOverview(ctx.store.get());
    expect(o.bodies.map((b) => [b.id, b.density, b.friction, b.bounciness])).toEqual([[ball, physicsSpec(ctx.store.get())!.bodies[0].density, 0.5, 0.2]]);
    expect(o.cloth).toHaveLength(1);
    expect(o.cloth[0]).toMatchObject({ id: sheet, name: 'Sheet' });
    expect(o.cloth[0].weightGsm).toBeGreaterThan(0);
    expect(o.statics).toBe(1);
    // A liquid made from another box, and a tap.
    const cup = ctx.store.dispatch({ type: 'scene/addPrimitive', kind: 'BOX', params: { ...defaultParams('BOX', 200), width: 60, depth: 60, height: 60 }, position: [300, 0, 30], name: 'Cup' });
    void cup;
    const cupId = ctx.store.get().selection.ids[0];
    convertToLiquid(ctx, [cupId], 'WATER');
    ctx.store.dispatch({ type: 'scene/addPrimitive', kind: 'BOX', params: { ...defaultParams('BOX', 200), width: 20, depth: 20, height: 60 }, position: [-300, 0, 300], name: 'Tap' });
    const tapId = ctx.store.get().selection.ids[0];
    convertToSource(ctx, [tapId], 'HONEY');
    o = simulationOverview(ctx.store.get());
    expect(o.liquids.map((l) => [l.preset, l.source])).toEqual(expect.arrayContaining([['WATER', false], ['HONEY', true]]));
    expect(o.liquids.find((l) => l.source)!.flowLpm).toBeGreaterThan(0);
    expect(o.liquids.find((l) => !l.source)!.flowLpm).toBeNull();
    // The table and the tap itself (a source keeps its part) stay still; the cup became the liquid.
    expect(o.statics).toBeGreaterThanOrEqual(1);
    void table;
  });

  it('a row picks its part in the scene', () => {
    const { state, ball } = scene();
    const ctx = ctxOf(state);
    ctx.store.dispatch({ type: 'scene/select', ids: [], mode: 'set' });
    pickRow(ctx, ball);
    expect(ctx.store.get().selection).toMatchObject({ ids: [ball], level: 'PART' });
    pickRow(ctx, 'nope');
    expect(ctx.store.get().selection.ids).toEqual([ball]);
  });
});

describe('the two setups of the whole scene', () => {
  it('Everything falls makes every still part of the product a body; Nothing moves gives them back; one undo step each', () => {
    const s0 = exampleState();
    const ids = keyIds(s0);
    const ctx = ctxOf(s0);
    const product = partsToDrop(s0);
    // The bottle's parts (base, body, label, collar, cap), not the backdrop nor the set's floor.
    expect(product).toEqual(expect.arrayContaining([ids.base, ids.body, ids.label, ids.collar, ids.cap]));
    expect(product).toHaveLength(5);
    const undo = ctx.store.history().undo.length;
    expect(everythingFalls(ctx)).toBe(5);
    expect(ctx.store.history().undo.length).toBe(undo + 1);
    expect(ctx.store.history().undo[0]).toBe('Everything falls');
    expect(simulationOverview(ctx.store.get()).bodies).toHaveLength(5);
    expect(partsToDrop(ctx.store.get())).toEqual([]);
    expect(everythingFalls(ctx)).toBe(0);
    expect(nodesThatMove(ctx.store.get())).toHaveLength(5);
    expect(nothingMoves(ctx)).toBe(5);
    expect(ctx.store.history().undo[0]).toBe('Nothing moves');
    expect(simulationOverview(ctx.store.get()).bodies).toEqual([]);
    for (const p of product) expect(roleOf(ctx.store.get().scene.nodes[p])).toBe('STATIC');
  });

  it('a part that already falls with its group is not made a body of its own; a liquid stays a liquid', () => {
    const s0 = exampleState();
    const ids = keyIds(s0);
    const ctx = ctxOf(reduce(s0, { type: 'physics/set', ids: [ids.closure], patch: { role: 'DYNAMIC' } }));
    // The closure (collar and cap) falls as one body: the other three parts are what is left to drop.
    expect(partsToDrop(ctx.store.get())).toHaveLength(3);
    everythingFalls(ctx);
    expect(simulationOverview(ctx.store.get()).bodies.map((b) => b.parts).sort()).toEqual([1, 1, 1, 2]);
    convertToLiquid(ctx, [ids.label], 'WATER');
    const liquids = simulationOverview(ctx.store.get()).liquids.length;
    nothingMoves(ctx);
    expect(simulationOverview(ctx.store.get())).toMatchObject({ bodies: [], cloth: [] });
    expect(simulationOverview(ctx.store.get()).liquids).toHaveLength(liquids);
  });
});

describe('how long a run lasts', () => {
  it('thirty seconds unless said otherwise, within its limits, saved with the project', async () => {
    const s0 = createInitialState();
    expect(s0.simulation).toEqual({ seconds: MAX_SIMULATED_SECONDS });
    expect(SIMULATION_LIMITS.seconds).toMatchObject({ min: 1, max: 120, default: 30 });
    const ctx = ctxOf(s0);
    setRunSeconds(ctx, 5);
    expect(ctx.store.get().simulation.seconds).toBe(5);
    expect(ctx.store.history().undo[0]).toBe('Change the simulation');
    setRunSeconds(ctx, 9999);
    expect(ctx.store.get().simulation.seconds).toBe(120);
    setRunSeconds(ctx, 0);
    expect(ctx.store.get().simulation.seconds).toBe(1);
    expect(sanitizeSimulation(null)).toEqual({ seconds: 30 });
    expect(sanitizeSimulation({ seconds: 'long' })).toEqual({ seconds: 30 });
    setRunSeconds(ctx, 12);
    expect(loadProject(await serializeProject(ctx.store.get()).text()).state.simulation).toEqual({ seconds: 12 });
    // A project of before WS4 runs the default.
    const old = JSON.parse(await serializeProject(ctx.store.get()).text());
    delete old.state.simulation;
    expect(loadProject(JSON.stringify(old)).state.simulation).toEqual({ seconds: 30 });
  });

  it('the run is given the project’s seconds (mutation checked: the constant instead)', () => {
    const { state, ball } = scene();
    const asked: PhysicsRunOptions[] = [];
    const never = new Promise<never>(() => undefined);
    const physics = { run: (_spec: unknown, opts: PhysicsRunOptions) => (asked.push(opts), { started: never, done: never, pause: () => undefined, resume: () => undefined, stop: () => undefined }) };
    const ctx = ctxOf(reduce(state, { type: 'physics/set', ids: [ball], patch: { role: 'DYNAMIC' } }), { physics } as unknown as Partial<AppServices>);
    setRunSeconds(ctx, 7);
    phys.start(ctx);
    expect(asked).toHaveLength(1);
    expect(asked[0].maxSeconds).toBe(7);
    expect(ctx.ui.get().workspace).toBe('physics');
  });
});

describe('the words', () => {
  it('the workspace speaks both languages', () => {
    const keys = Object.keys(STRINGS.en).filter((k) => k.startsWith('physw.') || k.startsWith('undo.physics'));
    expect(keys.length).toBeGreaterThan(30);
    for (const key of keys) expect(((STRINGS.es as Record<string, string>)[key] ?? '').length, key).toBeGreaterThan(0);
  });
});
