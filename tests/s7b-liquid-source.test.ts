// Phase S7b, a source of liquid, without the DOM: what the numbers of a source mean (the page's formulas against the
// engine's fixture), Convert to liquid source (the part stays, a liquid that pours from its tip is born, one undo
// step), the mouth following the tap, the LIQ1 with its emitters (version 2; a scene without a source is version 1),
// the Liquid section's fields through the store, a track whose frames grow, the plug a source shows without a
// recording, the project round trip, and, with the real rt.wasm, the native tap's hashes and the page's own source
// read and poured by the engine.

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  exitSpeedMm,
  flowMm3s,
  frameLength,
  isLiquidTrack,
  isSource,
  jetRadiusMm,
  LIQ1_VERSION,
  LIQ1_VERSION_SOURCES,
  liquidClip,
  liquidRecord,
  liquidRunSpec,
  liquidSpacing,
  LiquidTrackWriter,
  meshVolume,
  posedLiquidMesh,
  readRecordHeader,
  sanitizeEmitter,
  setLiquidSurfacer,
  sourceMouth,
  sourcePlug,
  sourceSpacing,
  sourceVolume,
  speedLimitMm,
  surfaceMesh,
  type LiquidEmitter,
} from '../src/core/liquid';
import { playheadPose } from '../src/core/animation';
import { getMesh, registerMesh, type MeshData } from '../src/core/meshes';
import { instanceFromPreset } from '../src/core/materials';
import type { ModelPayload, NodeId, SceneNode } from '../src/core/scene';
import { createStore, type ProjectState } from '../src/core/store';
import { LIQUID_SPACING_LIMITS, SOURCE_DEFAULTS, SOURCE_DIRECTIONS, SOURCE_DIRECTION_LABELS, SOURCE_DIRECTION_VECTORS, SOURCE_ENGINE, SOURCE_LIMITS, SOURCE_TARGET_PARTICLES, liquidPreset } from '../src/data/liquids';
import { loadProject, serializeProject } from '../src/io/project';
import { hasLiquidExports, LiquidSim, liquidSurface } from '../src/render/phys-wasm';
import { convertToSource, setSource } from '../src/ui/liquid';
import type { AppServices } from '../src/ui/ports';
import type { Ctx } from '../src/ui/reactive';
import { STRINGS } from '../src/ui/strings';
import { createUiStore } from '../src/ui/ui-state';
import { apply, exampleState } from './helpers';
import { RT_WASM } from './wasm-engine';

const TAP = JSON.parse(readFileSync('tests/fixtures/liquid-source.json', 'utf8')) as { steps: number[]; hashes: string[]; particles: number; jetRadius: number; perLayer: number; speedLimits: [number, number][]; scene: string };
const WATER = liquidPreset('WATER')!;

// ---------------------------------------------------------------------------
// A tap over a glass
// ---------------------------------------------------------------------------

/** A closed box between `lo` and `hi`, its faces outward. */
function boxMesh(lo: [number, number, number], hi: [number, number, number]): MeshData {
  const positions: number[] = [];
  const normals: number[] = [];
  const indices: number[] = [];
  for (let axis = 0; axis < 3; axis++) {
    for (const sign of [-1, 1]) {
      const u = (axis + 1) % 3;
      const v = (axis + 2) % 3;
      const base = positions.length / 3;
      const corners: [number, number][] = sign > 0 ? [[0, 0], [1, 0], [1, 1], [0, 1]] : [[0, 0], [0, 1], [1, 1], [1, 0]];
      for (const [a, b] of corners) {
        const p = [0, 0, 0];
        p[axis] = sign < 0 ? lo[axis] : hi[axis];
        p[u] = a ? hi[u] : lo[u];
        p[v] = b ? hi[v] : lo[v];
        positions.push(...p);
        const n = [0, 0, 0];
        n[axis] = sign;
        normals.push(...n);
      }
      indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
    }
  }
  return { positions: new Float32Array(positions), normals: new Float32Array(normals), indices: new Uint32Array(indices) };
}

function merged(...parts: MeshData[]): MeshData {
  const positions: number[] = [];
  const normals: number[] = [];
  const indices: number[] = [];
  for (const m of parts) {
    const base = positions.length / 3;
    positions.push(...m.positions);
    normals.push(...m.normals);
    for (const i of m.indices) indices.push(base + i);
  }
  return { positions: new Float32Array(positions), normals: new Float32Array(normals), indices: new Uint32Array(indices) };
}

/** A square glass 40 mm wide inside, walls and bottom 3 mm, 50 mm tall, on the floor; and a tap: a block of 10 × 10 × 20 mm whose bottom is 120 mm up. */
function tapState(): ProjectState {
  const w = 20;
  const t = 3;
  const glass = registerMesh(
    's7b:glass',
    merged(boxMesh([-w - t, -w - t, 0], [w + t, w + t, t]), boxMesh([-w - t, -w - t, t], [-w, w + t, 50]), boxMesh([w, -w - t, t], [w + t, w + t, 50]), boxMesh([-w, -w - t, t], [w, -w, 50]), boxMesh([-w, w, t], [w, w + t, 50])),
  );
  const tap = registerMesh('s7b:tap', boxMesh([-5, -5, 120], [5, 5, 140]));
  const node = (id: string, mesh: typeof glass, material: string): SceneNode => ({
    id,
    name: id,
    kind: 'PART',
    parent: 'model',
    children: [],
    transform: { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] },
    visible: true,
    locked: false,
    mesh,
    material,
    smooth: false,
  });
  const payload: ModelPayload = {
    nodes: {
      model: { id: 'model', name: 'model', kind: 'MODEL', parent: null, children: ['glass', 'tap'], transform: { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] }, visible: true, locked: false },
      glass: node('glass', glass, 'm_glass'),
      tap: node('tap', tap, 'm_tap'),
    },
    roots: ['model'],
    materials: { m_glass: instanceFromPreset('m_glass', 'GLASS_CLEAR', 50)!, m_tap: instanceFromPreset('m_tap', 'ABS_GLOSS', 50)! },
  };
  return apply(exampleState(), { type: 'scene/addModel', payload, replace: true });
}

const idOf = (s: ProjectState, name: string): NodeId => Object.values(s.scene.nodes).find((n) => n.name === name)!.id;

/** The tap turned into a source of `preset`, and the liquid part's id. */
function pouring(preset = 'WATER'): { state: ProjectState; liquid: NodeId; tap: NodeId } {
  const s = tapState();
  const tap = idOf(s, 'tap');
  const state = apply(s, { type: 'liquid/source', source: tap, preset });
  return { state, liquid: state.selection.ids[0], tap };
}

/** A frame record (rt_phys::liquid `frame_bytes`) of `n` particles. */
function frameRecord(n: number, spacing = 2, seed = 1): Uint8Array {
  const out = new Uint8Array(frameLength(n));
  const v = new DataView(out.buffer);
  out.set([76, 81, 70, 49]);
  v.setUint32(4, n, true);
  v.setFloat32(8, spacing, true);
  [-10, -10, 0, 10, 10, 20].forEach((x, i) => v.setFloat32(12 + 4 * i, x, true));
  for (let i = 0; i < 3 * n; i++) v.setUint16(36 + 2 * i, (seed * 7919 + i * 104729) & 0xffff, true);
  return out;
}

const bytesOf = (b64: string) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));

/** Every edge of a closed mesh is shared by two triangles, once each way. */
function closedOutward(m: MeshData): boolean {
  const key = (p: number) => `${Math.round(m.positions[3 * p] * 1e3)},${Math.round(m.positions[3 * p + 1] * 1e3)},${Math.round(m.positions[3 * p + 2] * 1e3)}`;
  const edges = new Map<string, number>();
  for (let t = 0; t < m.indices.length; t += 3) {
    for (let k = 0; k < 3; k++) {
      const a = key(m.indices[t + k]);
      const b = key(m.indices[t + ((k + 1) % 3)]);
      if (a === b) continue;
      edges.set(`${a}|${b}`, (edges.get(`${a}|${b}`) ?? 0) + 1);
    }
  }
  for (const [e, n] of edges) {
    const [a, b] = e.split('|');
    if (n !== 1 || edges.get(`${b}|${a}`) !== 1) return false;
  }
  return meshVolume(m) > 0;
}

// ---------------------------------------------------------------------------

describe('what the numbers of a source mean', () => {
  it('the page’s formulas are the simulator’s (the engine’s fixture)', () => {
    // The native tap: 25,000 mm³/s leaving at 800 mm/s; for water that is 1.5 L/min at ρv²/2 = 0.31936 kPa.
    const e = { flowLpm: 1.5, pressureKpa: (WATER.density * 0.8 * 0.8) / 2 / 1000 };
    expect(flowMm3s(e)).toBeCloseTo(25000, 6);
    expect(exitSpeedMm(e.pressureKpa, WATER.density)).toBeCloseTo(800, 6);
    expect(jetRadiusMm(e, WATER.density)).toBeCloseTo(TAP.jetRadius, 4);
    for (const [spacing, limit] of TAP.speedLimits) expect(speedLimitMm(spacing) / limit).toBeCloseTo(1, 5);
    expect(TAP.speedLimits.length).toBe(5);
    // The constants themselves: 0.4 kernel radii of 2 spacings a substep, 8 substeps of 1/240 s.
    expect(speedLimitMm(1)).toBe(SOURCE_ENGINE.maxSpeed * SOURCE_ENGINE.smoothing * SOURCE_ENGINE.maxSubsteps * SOURCE_ENGINE.stepsPerSecond);
  });

  it('pressure gives the exit speed by Torricelli, never under the simulator’s slowest', () => {
    // √(2 × 1000 Pa / 998 kg/m³) = 1.4156 m/s; four times the pressure, twice the speed; a denser liquid is slower.
    expect(exitSpeedMm(1, 998)).toBeCloseTo(1415.6, 1);
    expect(exitSpeedMm(4, 998) / exitSpeedMm(1, 998)).toBeCloseTo(2, 9);
    expect(exitSpeedMm(1, 1420)).toBeLessThan(exitSpeedMm(1, 998));
    expect(exitSpeedMm(0, 998)).toBe(SOURCE_ENGINE.minExitSpeed);
    // The jet is the flow over the speed: more pressure, a thinner jet; more flow, a wider one.
    const base = { flowLpm: 3, pressureKpa: 0.5 };
    expect(jetRadiusMm({ ...base, pressureKpa: 2 }, 998)).toBeLessThan(jetRadiusMm(base, 998));
    expect(jetRadiusMm({ ...base, flowLpm: 12 }, 998) / jetRadiusMm(base, 998)).toBeCloseTo(2, 9);
  });

  it('a source’s fields stay within their ranges; anything else is the default', () => {
    expect(sanitizeEmitter(null)).toEqual({ ...SOURCE_DEFAULTS });
    expect(sanitizeEmitter({ flowLpm: 1e9, pressureKpa: -3, direction: 'SIDEWAYS' as never, spreadDeg: 500, seconds: 0 })).toEqual({
      flowLpm: SOURCE_LIMITS.flowLpm.max,
      pressureKpa: SOURCE_LIMITS.pressureKpa.min,
      direction: 'DOWN',
      spreadDeg: SOURCE_LIMITS.spreadDeg.max,
      seconds: SOURCE_LIMITS.seconds.min,
    });
    expect(sanitizeEmitter({ flowLpm: Number.NaN, seconds: 'x' as never }).flowLpm).toBe(SOURCE_DEFAULTS.flowLpm);
    for (const d of SOURCE_DIRECTIONS) {
      expect(Math.hypot(...SOURCE_DIRECTION_VECTORS[d])).toBe(1);
      expect(SOURCE_DIRECTION_LABELS[d].en && SOURCE_DIRECTION_LABELS[d].es).toBeTruthy();
    }
  });

  it('the automatic particle size follows the jet, the speed and the count', () => {
    const d = sanitizeEmitter(null);
    const size = sourceSpacing(d, 998);
    // The default tap: a third of its 8 mm jet would be 2.66 mm; 150 ml at 6,000 particles is 2.92 mm, the larger.
    expect((2 * jetRadiusMm(d, 998)) / 3).toBeCloseTo(2.66, 1);
    expect(size).toBeCloseTo(Math.cbrt(sourceVolume(d) / SOURCE_TARGET_PARTICLES), 2);
    expect(sourceVolume(d) / size ** 3).toBeLessThanOrEqual(SOURCE_TARGET_PARTICLES * 1.01);
    // A short burst: the jet's width decides.
    const brief = { ...d, seconds: 0.2 };
    expect(sourceSpacing(brief, 998)).toBeCloseTo((2 * jetRadiusMm(brief, 998)) / 3, 2);
    // High pressure, a thin fast jet: never so small that the simulator cannot move it that fast.
    const fast = { ...d, flowLpm: 0.5, pressureKpa: 20, seconds: 0.1 };
    const s = sourceSpacing(fast, 998);
    expect(s).toBeGreaterThan((2 * jetRadiusMm(fast, 998)) / 3);
    expect(speedLimitMm(s)).toBeGreaterThanOrEqual(exitSpeedMm(20, 998) * 1.49);
    // Within the limits, always.
    expect(sourceSpacing({ ...d, flowLpm: 30, seconds: 20 }, 998)).toBeLessThanOrEqual(LIQUID_SPACING_LIMITS.max);
    expect(sourceSpacing({ ...d, flowLpm: 0.1, pressureKpa: 0.02, seconds: 0.1 }, 998)).toBeGreaterThanOrEqual(LIQUID_SPACING_LIMITS.min);
  });
});

describe('Convert to liquid source', () => {
  it('leaves the part where it is and makes a liquid that pours from it, as one undo step', () => {
    const s = tapState();
    const tap = idOf(s, 'tap');
    const store = createStore(s);
    const before = store.history().undo.length;
    store.dispatch({ type: 'liquid/source', source: tap, preset: 'HONEY', label: { en: 'x', es: 'x' } });
    const state = store.get();
    expect(store.history().undo.length).toBe(before + 1);
    const liquid = state.selection.ids[0];
    const node = state.scene.nodes[liquid];
    expect(isSource(node)).toBe(true);
    expect(node.liquid).toEqual({ preset: 'HONEY', source: tap, emitter: { ...SOURCE_DEFAULTS } });
    expect(node.physics).toEqual({ role: 'LIQUID' });
    expect(node.name).toBe('tap (Honey)');
    // The tap is still there, a solid like any other; Convert to liquid would have hidden it.
    expect(state.scene.nodes[tap].visible).toBe(true);
    expect(state.scene.nodes[tap].liquid).toBeUndefined();
    expect(apply(s, { type: 'liquid/convert', source: tap, preset: 'HONEY' }).scene.nodes[tap].visible).toBe(false);
    // The liquid wears the preset's look, on a material of its own.
    expect(state.materials[node.material!].name).toBe('Honey');
    store.undo();
    expect(store.get().scene.nodes[liquid]).toBeUndefined();
    expect(Object.keys(store.get().scene.nodes).sort()).toEqual(Object.keys(s.scene.nodes).sort());
    // A liquid is not turned into a source, nor an unknown preset poured.
    expect(apply(state, { type: 'liquid/source', source: liquid, preset: 'WATER' })).toBe(state);
    expect(apply(s, { type: 'liquid/source', source: tap, preset: 'LAVA' })).toBe(s);
  });

  it('its own shape is the water at the mouth: a closed plug as wide as the jet, just under the tap', () => {
    const { state, liquid } = pouring();
    const node = state.scene.nodes[liquid];
    const plug = getMesh(node.mesh!.id)!;
    expect(closedOutward(plug)).toBe(true);
    const r = jetRadiusMm(node.liquid!.emitter!, WATER.density);
    // A cylinder of radius r and length 2r (a 24-gon: 97.4 % of the circle's area).
    expect(meshVolume(plug) / (Math.PI * r * r * 2 * r)).toBeGreaterThan(0.96);
    expect(meshVolume(plug) / (Math.PI * r * r * 2 * r)).toBeLessThan(1);
    const zs = Array.from(plug.positions).filter((_, i) => i % 3 === 2);
    const spacing = liquidSpacing(state, liquid);
    // The tap's bottom is at 120: the plug starts one particle under it and goes down.
    expect(Math.max(...zs)).toBeCloseTo(120 - spacing, 3);
    expect(Math.min(...zs)).toBeCloseTo(120 - spacing - 2 * r, 3);
    for (let i = 0; i < plug.positions.length; i += 3) expect(Math.hypot(plug.positions[i], plug.positions[i + 1])).toBeLessThanOrEqual(r + 1e-3);
    // Every direction gives a closed plug facing out.
    for (const d of SOURCE_DIRECTIONS) expect(closedOutward(sourcePlug([1, 2, 3], SOURCE_DIRECTION_VECTORS[d], 4)), d).toBe(true);
  });

  it('the mouth is the tip of the tap along the direction, and follows the tap', () => {
    const { state, liquid, tap } = pouring();
    const spacing = liquidSpacing(state, liquid);
    const down = sourceMouth(state, liquid)!;
    expect(down.direction).toEqual([0, 0, -1]);
    expect(down.origin[0]).toBeCloseTo(0, 6);
    expect(down.origin[1]).toBeCloseTo(0, 6);
    expect(down.origin[2]).toBeCloseTo(120 - spacing, 6);
    // Another direction, another tip: the +X face of the block (x = 5), at its middle height.
    const side = apply(state, { type: 'liquid/set', ids: [liquid], emitter: { direction: 'X_POS' } });
    const m = sourceMouth(side, liquid)!;
    expect(m.origin[0]).toBeCloseTo(5 + liquidSpacing(side, liquid), 6);
    expect(m.origin[2]).toBeCloseTo(130, 6);
    // The tap moved: the mouth goes with it (Convert to liquid keeps the shape where it was; a source reads its tap).
    const moved: ProjectState = { ...state, scene: { ...state.scene, nodes: { ...state.scene.nodes, [tap]: { ...state.scene.nodes[tap], transform: { ...state.scene.nodes[tap].transform, position: [30, -10, 15] } } } } };
    const there = sourceMouth(moved, liquid)!;
    expect(there.origin[0]).toBeCloseTo(30, 5);
    expect(there.origin[1]).toBeCloseTo(-10, 5);
    expect(there.origin[2]).toBeCloseTo(135 - spacing, 5);
    // Without a recording the liquid part draws the plug where the tap is now.
    const a = posedLiquidMesh(state, null, liquid)!;
    const b = posedLiquidMesh(moved, null, liquid)!;
    expect(a).not.toBe(b);
    expect(Math.max(...Array.from(getMesh(b)!.positions).filter((_, i) => i % 3 === 0))).toBeGreaterThan(25);
    // The tap deleted: the liquid pours from where its mouth was (its own shape).
    const nodes = { ...state.scene.nodes };
    delete nodes[tap];
    const gone: ProjectState = { ...state, scene: { ...state.scene, nodes: { ...nodes, [liquid]: { ...nodes[liquid], liquid: { ...nodes[liquid].liquid!, source: null } } } } };
    const still = sourceMouth(gone, liquid)!;
    expect(still.origin[0]).toBeCloseTo(0, 3);
    expect(still.origin[2]).toBeLessThan(120 - spacing);
    // A filled liquid has no mouth and no plug.
    const filled = apply(tapState(), { type: 'liquid/convert', source: tap, preset: 'WATER' });
    expect(sourceMouth(filled, filled.selection.ids[0])).toBeNull();
    expect(posedLiquidMesh(filled, null, filled.selection.ids[0])).toBeNull();
  });

  it('the command converts, selects the liquid and opens the physics bar; the section’s edits are undo steps', () => {
    const store = createStore(tapState());
    const ui = createUiStore();
    const ctx: Ctx = { store, ui, services: {} as AppServices };
    const tap = idOf(store.get(), 'tap');
    convertToSource(ctx, [tap], 'OIL');
    const liquid = store.get().selection.ids[0];
    expect(isSource(store.get().scene.nodes[liquid])).toBe(true);
    expect(ui.get().drawer).toBe('physics');
    expect(store.history().undo.at(-1)).toMatch(/Make tap a source of Oil/);
    const steps = store.history().undo.length;
    setSource(ctx, [liquid], { flowLpm: 6 });
    setSource(ctx, [liquid], { pressureKpa: 2, spreadDeg: 30 });
    expect(store.history().undo.length).toBe(steps + 2);
    expect(store.get().scene.nodes[liquid].liquid!.emitter).toMatchObject({ flowLpm: 6, pressureKpa: 2, spreadDeg: 30, direction: 'DOWN', seconds: 3 });
    // A drag of a field is one step.
    setSource(ctx, [liquid], { seconds: 4 }, 'g1');
    setSource(ctx, [liquid], { seconds: 5 }, 'g1');
    expect(store.history().undo.length).toBe(steps + 3);
    // Out of range is brought in; a liquid that is no source takes no source fields.
    setSource(ctx, [liquid], { flowLpm: 9999 });
    expect(store.get().scene.nodes[liquid].liquid!.emitter!.flowLpm).toBe(SOURCE_LIMITS.flowLpm.max);
    // Nothing to convert says so.
    convertToSource(ctx, [liquid]);
    expect(ui.get().toasts.at(-1)?.text).toBe(STRINGS.en['liquid.nothing']);
    // A new preset keeps the source's fields and changes how it leaves (denser: slower at the same pressure).
    const before = store.get();
    const honey = apply(before, { type: 'liquid/set', ids: [liquid], preset: 'HONEY' });
    expect(honey.scene.nodes[liquid].liquid!.emitter).toEqual(before.scene.nodes[liquid].liquid!.emitter);
    const filled = apply(tapState(), { type: 'liquid/convert', source: tap, preset: 'WATER' });
    const same = apply(filled, { type: 'liquid/set', ids: [filled.selection.ids[0]], emitter: { flowLpm: 9 } });
    expect(same.scene.nodes[filled.selection.ids[0]].liquid!.emitter).toBeUndefined();
  });
});

describe('the scene the simulator is given', () => {
  it('a source is an emitter of a version 2 LIQ1, after the filled liquids; without one the scene is version 1', () => {
    const { state, liquid, tap } = pouring();
    const tuned = apply(state, { type: 'liquid/set', ids: [liquid], emitter: { flowLpm: 6, pressureKpa: 2, spreadDeg: 30, seconds: 1.5 }, spacingMm: 2.5 });
    const run = liquidRunSpec(tuned)!;
    expect(run.nodes).toEqual([liquid]);
    const v = new DataView(run.bytes.buffer, run.bytes.byteOffset, run.bytes.byteLength);
    expect(String.fromCharCode(...run.bytes.subarray(0, 4))).toBe('LIQ1');
    expect(v.getUint32(4, true)).toBe(LIQ1_VERSION_SOURCES);
    // The tap and the glass hold and deflect the liquid: both are containers.
    const statics: number[] = [];
    let at = 8;
    const meshes = v.getUint32(at, true);
    at += 4;
    for (let m = 0; m < meshes; m++) {
      const nv = v.getUint32(at, true);
      const ni = v.getUint32(at + 4, true);
      at += 8 + 12 * nv + 4 * ni;
    }
    const ns = v.getUint32(at, true);
    at += 4;
    for (let k = 0; k < ns; k++) {
      statics.push(v.getUint32(at, true));
      at += 52;
    }
    expect(ns).toBe(2);
    expect(tap).toBeTruthy();
    at += 8; // the floor
    expect(v.getUint32(at, true)).toBe(0); // no filled liquid
    at += 4;
    expect(v.getUint32(at, true)).toBe(1); // one emitter
    at += 4;
    expect(run.bytes.length).toBe(at + 68);
    const f = (i: number) => v.getFloat32(at + 4 * i, true);
    const mouth = sourceMouth(tuned, liquid)!;
    expect([f(0), f(1), f(2)]).toEqual(mouth.origin.map(Math.fround));
    expect([f(3), f(4), f(5)]).toEqual([0, 0, -1]);
    expect(f(6)).toBeCloseTo(100000, 1); // 6 L/min in mm³/s
    expect(f(7)).toBeCloseTo(exitSpeedMm(2, WATER.density), 2);
    expect(f(8)).toBeCloseTo(Math.PI / 6, 6);
    expect([f(9), f(10)]).toEqual([0, 1.5]);
    expect(f(11)).toBe(2.5);
    expect([f(12), f(13), f(14), f(15), f(16)]).toEqual([WATER.density, WATER.viscosity, WATER.cohesion, WATER.surfaceTension, WATER.adhesion].map(Math.fround));
    // Another flow is another run (the key is the bytes').
    expect(liquidRunSpec(apply(tuned, { type: 'liquid/set', ids: [liquid], emitter: { flowLpm: 7 } }))!.key).not.toBe(run.key);
    // A filled liquid beside it comes first, as the simulator keeps them; alone, the scene is version 1.
    const both = apply(tuned, { type: 'liquid/convert', source: idOf(tuned, 'glass'), preset: 'WATER' });
    const filled = both.selection.ids[0];
    const two = liquidRunSpec(both)!;
    expect(two.nodes).toEqual([filled, liquid]);
    const alone = apply(tapState(), { type: 'liquid/convert', source: idOf(tapState(), 'tap'), preset: 'WATER' });
    const plain = liquidRunSpec(alone)!.bytes;
    expect(new DataView(plain.buffer, plain.byteOffset).getUint32(4, true)).toBe(LIQ1_VERSION);
    // A hidden source is not poured.
    const hidden: ProjectState = { ...tuned, scene: { ...tuned.scene, nodes: { ...tuned.scene.nodes, [liquid]: { ...tuned.scene.nodes[liquid], visible: false } } } };
    expect(liquidRunSpec(hidden)).toBeNull();
  });
});

describe('the record of a source', () => {
  it('a track whose frames grow says each record’s length, gives every record back, and a damaged one is no track', () => {
    const w = new LiquidTrackWriter(24, 'liq1:000000b7', 'n1');
    const counts = [0, 3, 9, 9, 14];
    counts.forEach((n, k) => w.push(frameRecord(n, 2, k + 1)));
    const t = w.track();
    expect(t.frames).toBe(5);
    // What it says of itself is its last frame: all the source poured.
    expect(t.particles).toBe(14);
    expect(w.particleCount).toBe(14);
    expect(t.record).toBe(frameLength(14));
    expect(t.lengths).toEqual(counts.map(frameLength));
    expect(isLiquidTrack(t)).toBe(true);
    counts.forEach((n, k) => {
      const r = liquidRecord(t, k)!;
      expect(Array.from(r)).toEqual(Array.from(frameRecord(n, 2, k + 1)));
      expect(readRecordHeader(r)!.particles).toBe(n);
    });
    expect(liquidRecord(t, 5)).toBeNull();
    // Damaged: a length that is not a record's, too few of them, the last not the track's, data that does not add up.
    expect(isLiquidTrack({ ...t, lengths: t.lengths!.map((l, i) => (i === 1 ? l + 1 : l)) })).toBe(false);
    expect(isLiquidTrack({ ...t, lengths: t.lengths!.slice(1) })).toBe(false);
    expect(isLiquidTrack({ ...t, lengths: [...t.lengths!.slice(0, -1), frameLength(9)] })).toBe(false);
    expect(isLiquidTrack({ ...t, data: t.data.slice(0, -16) })).toBe(false);
    expect(isLiquidTrack({ ...t, lengths: 'x' as never })).toBe(false);
    // Frames of one length are the track they always were: no lengths.
    const even = new LiquidTrackWriter(24, 'k', 'n1');
    for (let k = 0; k < 3; k++) even.push(frameRecord(7, 2, k));
    expect(even.track().lengths).toBeUndefined();
    expect(isLiquidTrack(even.track())).toBe(true);
    expect(() => even.push(new Uint8Array(48))).toThrow(/not a frame record/);
  });

  it('with a recording the pose shows its frame; before the source opens, nothing', () => {
    const { state, liquid } = pouring();
    const w = new LiquidTrackWriter(24, 'liq1:000000b8', liquid);
    [0, 6, 12].forEach((n, k) => w.push(frameRecord(n, 2, k + 1)));
    const recorded: ProjectState = { ...state, animation: { ...state.animation, clips: [liquidClip('c1', liquid, 0, w.track())] } };
    // The page's surfacer stands in for rt.wasm: a triangle per three particles.
    setLiquidSurfacer((record) => {
      const n = readRecordHeader(record)!.particles;
      const tris = Math.floor(n / 3);
      return { positions: new Float32Array(9 * tris), normals: new Float32Array(9 * tris).fill(1), indices: Uint32Array.from({ length: 3 * tris }, (_, i) => i) };
    });
    try {
      const pose = playheadPose(recorded)!;
      const first = posedLiquidMesh(recorded, pose, liquid)!;
      // Frame 0: the tap has not opened; the frame's (empty) surface, not the plug.
      expect(first).toMatch(/^liquid:liq1:000000b8/);
      expect(getMesh(first)!.indices.length).toBe(0);
      const later = playheadPose({ ...recorded, animation: { ...recorded.animation, playhead: 2 / 24 } })!;
      expect(getMesh(posedLiquidMesh(recorded, later, liquid)!)!.indices.length).toBe(12);
    } finally {
      setLiquidSurfacer(null);
    }
    // No recording: the plug.
    expect(posedLiquidMesh(state, playheadPose(state), liquid)).toMatch(/^liquid:plug:/);
  });

  it('a project keeps the source and its growing track, and brings a damaged source within its ranges', async () => {
    const { state, liquid, tap } = pouring('SYRUP');
    const tuned = apply(state, { type: 'liquid/set', ids: [liquid], emitter: { flowLpm: 4.5, pressureKpa: 1.25, direction: 'Y_NEG', spreadDeg: 12, seconds: 2.5 } });
    const w = new LiquidTrackWriter(24, 'liq1:000000b9', liquid);
    [0, 5, 11].forEach((n, k) => w.push(frameRecord(n, 2, k + 1)));
    const recorded: ProjectState = { ...tuned, animation: { ...tuned.animation, clips: [liquidClip('c1', liquid, 0, w.track())] } };
    const text = await serializeProject(recorded).text();
    const back = loadProject(text).state;
    expect(back.scene.nodes[liquid].liquid).toEqual({ preset: 'SYRUP', source: tap, emitter: { flowLpm: 4.5, pressureKpa: 1.25, direction: 'Y_NEG', spreadDeg: 12, seconds: 2.5 } });
    expect(back.animation.clips[0].liquid).toEqual(w.track());
    expect(isSource(back.scene.nodes[liquid])).toBe(true);
    // The same run would be recorded again from the opened project (its LIQ1 is the same bytes).
    expect(liquidRunSpec(back)!.key).toBe(liquidRunSpec(recorded)!.key);
    // A file with a source out of range, and one whose growing track is damaged.
    const raw = JSON.parse(text);
    const find = (o: unknown): { emitter: Record<string, unknown> } | null => {
      if (!o || typeof o !== 'object') return null;
      const r = o as Record<string, unknown>;
      if (r.emitter && typeof r.emitter === 'object' && 'flowLpm' in (r.emitter as object)) return r as { emitter: Record<string, unknown> };
      for (const v of Object.values(r)) {
        const hit = find(v);
        if (hit) return hit;
      }
      return null;
    };
    const props = find(raw)!;
    props.emitter = { flowLpm: -5, pressureKpa: 1e6, direction: 'NOWHERE', spreadDeg: 'wide', seconds: 99 };
    const fixed = loadProject(JSON.stringify(raw)).state.scene.nodes[liquid].liquid!.emitter!;
    expect(fixed).toEqual({ flowLpm: SOURCE_LIMITS.flowLpm.min, pressureKpa: SOURCE_LIMITS.pressureKpa.max, direction: 'DOWN', spreadDeg: SOURCE_DEFAULTS.spreadDeg, seconds: SOURCE_LIMITS.seconds.max });
    const broken = JSON.parse(text);
    const lengths = (o: unknown): number[] | null => {
      if (!o || typeof o !== 'object') return null;
      const r = o as Record<string, unknown>;
      if (Array.isArray(r.lengths)) return r.lengths as number[];
      for (const v of Object.values(r)) {
        const hit = lengths(v);
        if (hit) return hit;
      }
      return null;
    };
    lengths(broken)![0] = 13;
    expect(loadProject(JSON.stringify(broken)).state.animation.clips.some((c) => c.liquid)).toBe(false);
  });

  it('every word of a source is said in English and in Spanish', () => {
    const keys = ['ops.toSource', 'ops.toSourceAux', 'undo.toSource', 'liquid.source', 'liquid.flow', 'liquid.pressure', 'liquid.direction', 'liquid.spread', 'liquid.seconds', 'liquid.jet', 'liquid.jetLimit', 'liquid.sourceEstimate', 'liquid.sourceAutoTip', 'liquid.fromSource', 'liquid.sourceGone', 'liquid.sourceNote'] as const;
    for (const k of keys) {
      expect(STRINGS.en[k], k).toBeTruthy();
      expect(STRINGS.es[k], k).toBeTruthy();
      expect(STRINGS.es[k], k).not.toBe(STRINGS.en[k]);
    }
  });
});

describe('S7b: through the real engine', () => {
  it.skipIf(!RT_WASM)('the native tests’ tap gives their hashes and particles, twice the same, and its frames grow', async () => {
    const { instance } = await WebAssembly.instantiate(readFileSync(RT_WASM!), {});
    const rt = instance.exports;
    if (!hasLiquidExports(rt)) throw new Error('rt.wasm without liquids');
    const run = () => {
      const sim = new LiquidSim(rt, bytesOf(TAP.scene));
      const hashes: string[] = [];
      const counts: number[] = [sim.count(0)];
      for (const target of TAP.steps) {
        sim.step(target - sim.steps);
        hashes.push(`0x${sim.hash.toString(16).padStart(8, '0')}`);
        counts.push(sim.count(0));
      }
      const frame = sim.frame(0);
      const surface = sim.surface(0);
      sim.free();
      return { hashes, counts, frame, surface };
    };
    const a = run();
    expect(a.hashes).toEqual(TAP.hashes);
    expect(a.counts[0]).toBe(0);
    expect(a.counts[1]).toBeGreaterThan(0);
    expect(a.counts[2]).toBe(TAP.particles);
    expect(readRecordHeader(a.frame)!.particles).toBe(TAP.particles);
    expect(surfaceMesh(a.surface)!.indices.length).toBeGreaterThan(0);
    expect(Array.from(liquidSurface(rt, a.frame)!)).toEqual(Array.from(a.surface));
    expect(run().hashes).toEqual(a.hashes);
  }, 120_000);

  it.skipIf(!RT_WASM)('the page’s source is what the engine pours: the flow’s volume, from under the tap, into the glass', async () => {
    const { instance } = await WebAssembly.instantiate(readFileSync(RT_WASM!), {});
    const rt = instance.exports;
    if (!hasLiquidExports(rt)) throw new Error('rt.wasm without liquids');
    const { state, liquid } = pouring();
    const e: Partial<LiquidEmitter> = { flowLpm: 1.5, pressureKpa: 0.32, seconds: 0.4 };
    const s = apply(state, { type: 'liquid/set', ids: [liquid], emitter: e, spacingMm: 3 });
    const sim = new LiquidSim(rt, liquidRunSpec(s)!.bytes);
    expect(sim.liquids).toBe(1);
    expect(sim.count(0)).toBe(0);
    // A quarter of a second: 25,000 mm³/s × 0.25 s in particles of 27 mm³, within a layer.
    sim.step(60);
    expect(Math.abs(sim.count(0) - (25000 * 0.25) / 27)).toBeLessThanOrEqual(4);
    // Closed after 0.4 s: no more comes out, and what did is 0.4 s of flow.
    sim.step(60);
    const poured = sim.count(0);
    expect(Math.abs(poured - (25000 * 0.4) / 27)).toBeLessThanOrEqual(4);
    sim.step(120);
    expect(sim.count(0)).toBe(poured);
    // It fell from under the tap into the glass (inner 40 × 40, bottom at 3 mm).
    const frame = sim.frame(0);
    const v = new DataView(frame.buffer, frame.byteOffset);
    const lo = [12, 16, 20].map((o) => v.getFloat32(o, true));
    const hi = [24, 28, 32].map((o) => v.getFloat32(o, true));
    const at = (i: number, k: number) => lo[k] + (v.getUint16(36 + 6 * i + 2 * k, true) / 65535) * (hi[k] - lo[k]);
    let inside = 0;
    for (let i = 0; i < poured; i++) {
      expect(at(i, 2)).toBeGreaterThan(3);
      expect(at(i, 2)).toBeLessThan(120);
      if (Math.abs(at(i, 0)) < 20 && Math.abs(at(i, 1)) < 20 && at(i, 2) < 50) inside++;
    }
    expect(inside / poured).toBeGreaterThan(0.9);
    sim.free();
  }, 120_000);
});
