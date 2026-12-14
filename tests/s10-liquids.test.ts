// Phase S10, the liquid's options, without the DOM: the Liquid section's Surface (Standard, or the smooth one of
// anisotropic kernels), Thickness and Surface tension through the store (one undo step each, within their ranges,
// absent at their defaults), what they do to the LIQ1 the simulator is given (a scene without them byte for byte as
// before; a smooth liquid is version 3 with its style; thickness and tension change only the preset's number they
// multiply), the frame record that says how it is drawn (LQF2), the project round trip, and, with the real rt.wasm,
// the engine reading the page's version 3, drawing its frames smooth and moving the liquid as it moved.

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  liquidNumbers,
  liquidRunSpec,
  LIQ1_VERSION,
  LIQ1_VERSION_SOURCES,
  LIQ1_VERSION_STYLES,
  liquidRecord,
  LiquidTrackWriter,
  readRecordHeader,
  frameLength,
  sanitizeLiquidOptions,
  surfaceMesh,
  surfaceOf,
  tensionOf,
  thicknessOf,
} from '../src/core/liquid';
import { registerMesh, type MeshData } from '../src/core/meshes';
import { instanceFromPreset } from '../src/core/materials';
import type { ModelPayload, NodeId, SceneNode } from '../src/core/scene';
import { createStore, type ProjectState } from '../src/core/store';
import { LIQUID_PRESETS, LIQUID_SURFACE_LABELS, LIQUID_SURFACES, LIQUID_TENSION_LIMITS, LIQUID_THICKNESS_LIMITS, liquidPreset } from '../src/data/liquids';
import { loadProject, serializeProject } from '../src/io/project';
import { hasLiquidExports, LiquidSim, liquidSurface } from '../src/render/phys-wasm';
import { STRINGS } from '../src/ui/strings';
import { apply, exampleState } from './helpers';
import { RT_WASM } from './wasm-engine';

// ---------------------------------------------------------------------------
// A glass, a block to pour, and a tap
// ---------------------------------------------------------------------------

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

/** A glass 40 mm wide inside, a block of 30 × 30 × 20 mm in it, and a tap (10 × 10 × 20 mm) 120 mm up. */
function scene(): ProjectState {
  const w = 20;
  const t = 3;
  const h = 50;
  const glass = registerMesh(
    's10:glass',
    merged(boxMesh([-w - t, -w - t, 0], [w + t, w + t, t]), boxMesh([-w - t, -w - t, t], [-w, w + t, h]), boxMesh([w, -w - t, t], [w + t, w + t, h]), boxMesh([-w, -w - t, t], [w, -w, h]), boxMesh([-w, w, t], [w, w + t, h])),
  );
  const block = registerMesh('s10:block', boxMesh([-15, -15, 13], [15, 15, 33]));
  const tap = registerMesh('s10:tap', boxMesh([-5, -5, 120], [5, 5, 140]));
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
      model: { id: 'model', name: 'model', kind: 'MODEL', parent: null, children: ['glass', 'block', 'tap'], transform: { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] }, visible: true, locked: false },
      glass: node('glass', glass, 'm_glass'),
      block: node('block', block, 'm_block'),
      tap: node('tap', tap, 'm_tap'),
    },
    roots: ['model'],
    materials: { m_glass: instanceFromPreset('m_glass', 'GLASS_CLEAR', 50)!, m_block: instanceFromPreset('m_block', 'ABS_GLOSS', 50)!, m_tap: instanceFromPreset('m_tap', 'ABS_GLOSS', 50)! },
  };
  return apply(exampleState(), { type: 'scene/addModel', payload, replace: true });
}

const idOf = (s: ProjectState, name: string): NodeId => Object.values(s.scene.nodes).find((n) => n.name === name)!.id;

/** The block poured as `preset`: the state and the liquid part's id. */
function poured(preset = 'WATER'): { state: ProjectState; liquid: NodeId } {
  const state = apply(scene(), { type: 'liquid/convert', source: idOf(scene(), 'block'), preset });
  return { state, liquid: state.selection.ids[0] };
}

/** The block poured as water and the tap a source of honey: [state, filled liquid, source liquid]. */
function both(): { state: ProjectState; filled: NodeId; source: NodeId } {
  const s0 = scene();
  const s1 = apply(s0, { type: 'liquid/convert', source: idOf(s0, 'block'), preset: 'WATER' });
  const filled = s1.selection.ids[0];
  const s2 = apply(s1, { type: 'liquid/source', source: idOf(s1, 'tap'), preset: 'HONEY' });
  return { state: s2, filled, source: s2.selection.ids[0] };
}

const u32At = (b: Uint8Array, at: number) => new DataView(b.buffer, b.byteOffset, b.byteLength).getUint32(at, true);
const f32s = (b: Uint8Array) => new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + (b.byteLength & ~3)));

/** The byte offsets at which two same-length byte strings differ (as 4-byte words). */
function wordsDiffering(a: Uint8Array, b: Uint8Array): number[] {
  expect(b.length).toBe(a.length);
  const out: number[] = [];
  for (let i = 0; i < a.length; i += 4) {
    if (u32At(a, i) !== u32At(b, i)) out.push(i);
  }
  return out;
}

// ---------------------------------------------------------------------------

describe('the options and their words', () => {
  it('the surfaces have stable keys, a label in both languages, and every string exists in both', () => {
    expect([...LIQUID_SURFACES]).toEqual(['STANDARD', 'SMOOTH']);
    for (const k of LIQUID_SURFACES) {
      expect(LIQUID_SURFACE_LABELS[k].en.length).toBeGreaterThan(0);
      expect(LIQUID_SURFACE_LABELS[k].es.length).toBeGreaterThan(0);
    }
    for (const key of ['liquid.surface', 'liquid.thickness', 'liquid.tension'] as const) {
      expect(STRINGS.en[key], key).toBeTruthy();
      expect(STRINGS.es[key], key).toBeTruthy();
    }
    // The presets are as they were (S10 adds, never renames).
    expect(LIQUID_PRESETS.map((p) => p.key)).toEqual(['WATER', 'OIL', 'HONEY', 'MILK', 'GEL', 'SYRUP', 'JUICE_ORANGE', 'WINE']);
  });

  it('the Liquid section has its three controls, which the store’s action drives', () => {
    const panel = readFileSync('src/ui/panels/insp-liquid.ts', 'utf8');
    for (const f of ['liquid.surface', 'liquid.thickness', 'liquid.tension']) expect(panel).toContain(`'data-field', '${f}'`);
    expect(panel).toContain('setLiquidLook');
  });
});

describe('the Liquid section’s Surface, Thickness and Surface tension through the store', () => {
  it('a liquid carries none of them until one is set: Convert to liquid is as it was', () => {
    const { state, liquid } = poured();
    expect(state.scene.nodes[liquid].liquid).toEqual({ preset: 'WATER', source: idOf(state, 'block') });
    const n = state.scene.nodes[liquid];
    expect(surfaceOf(n)).toBe('STANDARD');
    expect(thicknessOf(n)).toBe(1);
    expect(tensionOf(n)).toBe(1);
  });

  it('each is one action and one undo step, and its default is the absence of the key', () => {
    const { state, liquid } = poured();
    const store = createStore(state);
    const label = { en: 'x', es: 'x' };
    const steps = () => store.history().undo.length;
    const before = steps();
    store.dispatch({ type: 'liquid/set', ids: [liquid], surface: 'SMOOTH', label });
    expect(steps()).toBe(before + 1);
    expect(store.get().scene.nodes[liquid].liquid!.surface).toBe('SMOOTH');
    store.dispatch({ type: 'liquid/set', ids: [liquid], thickness: 3, label });
    store.dispatch({ type: 'liquid/set', ids: [liquid], tension: 0, label });
    expect(store.get().scene.nodes[liquid].liquid).toMatchObject({ surface: 'SMOOTH', thickness: 3, tension: 0 });
    expect(tensionOf(store.get().scene.nodes[liquid])).toBe(0);
    // Back to the defaults: the keys go (a saved file stays as it was).
    store.dispatch({ type: 'liquid/set', ids: [liquid], surface: 'STANDARD', thickness: null, tension: null, label });
    expect(store.get().scene.nodes[liquid].liquid).toEqual({ preset: 'WATER', source: idOf(state, 'block') });
    // Undo walks back one at a time.
    store.undo();
    expect(store.get().scene.nodes[liquid].liquid).toMatchObject({ surface: 'SMOOTH', thickness: 3, tension: 0 });
    store.undo();
    store.undo();
    store.undo();
    expect(store.get().scene.nodes[liquid].liquid).toEqual({ preset: 'WATER', source: idOf(state, 'block') });
    expect(steps()).toBe(before);
  });

  it('a value outside its range is brought within it, and one that changes nothing is no step', () => {
    const { state, liquid } = poured();
    const hi = apply(state, { type: 'liquid/set', ids: [liquid], thickness: 1000, tension: 1000 });
    expect(hi.scene.nodes[liquid].liquid).toMatchObject({ thickness: LIQUID_THICKNESS_LIMITS.max, tension: LIQUID_TENSION_LIMITS.max });
    const lo = apply(state, { type: 'liquid/set', ids: [liquid], thickness: 0.0001, tension: -4 });
    expect(lo.scene.nodes[liquid].liquid).toMatchObject({ thickness: LIQUID_THICKNESS_LIMITS.min, tension: LIQUID_TENSION_LIMITS.min });
    expect(apply(state, { type: 'liquid/set', ids: [liquid], surface: 'STANDARD', thickness: 1, tension: null })).toBe(state);
    expect(apply(state, { type: 'liquid/set', ids: [liquid], surface: 'NOPE' as never })).toBe(state);
  });

  it('they reach every liquid of the selection and leave a part that is no liquid alone', () => {
    const { state, filled, source } = both();
    const glass = idOf(state, 'glass');
    const s = apply(state, { type: 'liquid/set', ids: [filled, source, glass], surface: 'SMOOTH', thickness: 2 });
    expect(s.scene.nodes[filled].liquid!.surface).toBe('SMOOTH');
    expect(s.scene.nodes[source].liquid).toMatchObject({ surface: 'SMOOTH', thickness: 2 });
    expect(s.scene.nodes[glass].liquid).toBeUndefined();
  });

  it('the numbers the simulator gets are the preset’s times the multiples', () => {
    const { state, liquid } = poured('HONEY');
    const honey = liquidPreset('HONEY')!;
    const s = apply(state, { type: 'liquid/set', ids: [liquid], thickness: 0.5, tension: 2 });
    expect(liquidNumbers(s.scene.nodes[liquid])).toEqual([honey.density, honey.viscosity * 0.5, honey.cohesion, honey.surfaceTension * 2, honey.adhesion]);
    expect(liquidNumbers(state.scene.nodes[liquid])).toEqual([honey.density, honey.viscosity, honey.cohesion, honey.surfaceTension, honey.adhesion]);
  });
});

describe('the scene the simulator is given', () => {
  it('without the options it is what it was (version 1, or 2 with a source) and returning to the defaults gives the same bytes', () => {
    const { state, liquid } = poured();
    const run = liquidRunSpec(state)!;
    expect(u32At(run.bytes, 4)).toBe(LIQ1_VERSION);
    const there = apply(apply(state, { type: 'liquid/set', ids: [liquid], surface: 'SMOOTH', thickness: 4, tension: 3 }), { type: 'liquid/set', ids: [liquid], surface: 'STANDARD', thickness: null, tension: null });
    expect(Array.from(liquidRunSpec(there)!.bytes)).toEqual(Array.from(run.bytes));
    expect(liquidRunSpec(there)!.key).toBe(run.key);
    const { state: withTap } = both();
    expect(u32At(liquidRunSpec(withTap)!.bytes, 4)).toBe(LIQ1_VERSION_SOURCES);
  });

  it('a smooth liquid is version 3: the emitters (none), then a style per liquid, the filled ones first', () => {
    const { state, liquid } = poured();
    const base = liquidRunSpec(state)!.bytes;
    const smooth = liquidRunSpec(apply(state, { type: 'liquid/set', ids: [liquid], surface: 'SMOOTH' }))!;
    expect(u32At(smooth.bytes, 4)).toBe(LIQ1_VERSION_STYLES);
    expect(smooth.key).not.toBe(liquidRunSpec(state)!.key);
    // The same scene, then the emitter count (0), then the styles.
    expect(smooth.bytes.length).toBe(base.length + 4 + 4 + 4);
    expect(Array.from(smooth.bytes.subarray(8, base.length))).toEqual(Array.from(base.subarray(8)));
    expect(u32At(smooth.bytes, base.length)).toBe(0);
    expect(u32At(smooth.bytes, base.length + 4)).toBe(1);
    expect(u32At(smooth.bytes, base.length + 8)).toBe(1);
  });

  it('a filled liquid and a source: their styles follow the order of the run’s liquids', () => {
    const { state, filled, source } = both();
    const run = (surfaces: Record<NodeId, 'STANDARD' | 'SMOOTH'>) => {
      let s = state;
      for (const [id, surface] of Object.entries(surfaces)) s = apply(s, { type: 'liquid/set', ids: [id], surface });
      return liquidRunSpec(s)!;
    };
    const none = run({});
    const onlySource = run({ [source]: 'SMOOTH' });
    expect(onlySource.nodes).toEqual([filled, source]);
    const n = onlySource.bytes.length;
    expect(u32At(onlySource.bytes, 4)).toBe(LIQ1_VERSION_STYLES);
    // Count 2, then the filled one (standard), then the source (smooth).
    expect([u32At(onlySource.bytes, n - 12), u32At(onlySource.bytes, n - 8), u32At(onlySource.bytes, n - 4)]).toEqual([2, 0, 1]);
    const onlyFilled = run({ [filled]: 'SMOOTH' });
    const m = onlyFilled.bytes.length;
    expect([u32At(onlyFilled.bytes, m - 12), u32At(onlyFilled.bytes, m - 8), u32At(onlyFilled.bytes, m - 4)]).toEqual([2, 1, 0]);
    // The emitters are the same bytes with and without.
    expect(Array.from(onlySource.bytes.subarray(8, n - 12))).toEqual(Array.from(none.bytes.subarray(8)));
  });

  it('thickness and tension change only the preset number they multiply', () => {
    const { state, liquid } = poured('HONEY');
    const base = liquidRunSpec(state)!.bytes;
    const honey = liquidPreset('HONEY')!;
    const thick = liquidRunSpec(apply(state, { type: 'liquid/set', ids: [liquid], thickness: 2 }))!.bytes;
    const at = wordsDiffering(base, thick);
    expect(at).toHaveLength(1);
    expect(f32s(base.subarray(at[0]))[0]).toBeCloseTo(honey.viscosity, 3);
    expect(f32s(thick.subarray(at[0]))[0]).toBeCloseTo(honey.viscosity * 2, 3);
    const beaded = liquidRunSpec(apply(state, { type: 'liquid/set', ids: [liquid], tension: 0 }))!.bytes;
    const at2 = wordsDiffering(base, beaded);
    expect(at2).toHaveLength(1);
    expect(f32s(beaded.subarray(at2[0]))[0]).toBe(0);
    // Viscosity sits two words before the surface tension, in one liquid's row.
    expect(at2[0] - at[0]).toBe(8);
  });
});

describe('the record that says how it is drawn', () => {
  /** A record of `n` particles with the magic number `magic`. */
  function record(magic: string, n = 12): Uint8Array {
    const out = new Uint8Array(frameLength(n));
    for (let i = 0; i < 4; i++) out[i] = magic.charCodeAt(i);
    const v = new DataView(out.buffer);
    v.setUint32(4, n, true);
    v.setFloat32(8, 2, true);
    [-10, -10, 0, 10, 10, 20].forEach((x, i) => v.setFloat32(12 + 4 * i, x, true));
    for (let i = 0; i < 3 * n; i++) v.setUint16(36 + 2 * i, (i * 104729) & 0xffff, true);
    return out;
  }

  it('LQF1 and LQF2 are frames, LQF3 is not; a track keeps either and gives it back byte for byte', () => {
    expect(readRecordHeader(record('LQF1'))).toEqual({ particles: 12, spacing: 2 });
    expect(readRecordHeader(record('LQF2'))).toEqual({ particles: 12, spacing: 2 });
    expect(readRecordHeader(record('LQF3'))).toBeNull();
    expect(readRecordHeader(record('LQF0'))).toBeNull();
    const w = new LiquidTrackWriter(24, 'liq1:00000001', 'n1');
    const a = record('LQF2');
    w.push(a);
    w.push(record('LQF2'));
    const track = w.track();
    expect(Array.from(liquidRecord(track, 1)!)).toEqual(Array.from(a));
    expect(String.fromCharCode(...liquidRecord(track, 0)!.subarray(0, 4))).toBe('LQF2');
  });
});

describe('the project file', () => {
  it('keeps the options, and brings a file’s numbers within their ranges', async () => {
    const { state, liquid } = poured();
    const set = apply(state, { type: 'liquid/set', ids: [liquid], surface: 'SMOOTH', thickness: 2.5, tension: 0.4 });
    const text = await serializeProject(set).text();
    expect(loadProject(text).state.scene.nodes[liquid].liquid).toMatchObject({ surface: 'SMOOTH', thickness: 2.5, tension: 0.4 });
    // A file from before S10 opens as it was.
    const plain = loadProject(await serializeProject(state).text()).state;
    expect(plain.scene.nodes[liquid].liquid).toEqual({ preset: 'WATER', source: idOf(state, 'block') });
    // A damaged one is brought within range.
    const raw = JSON.parse(text);
    const find = (o: unknown): Record<string, unknown> | null => {
      if (!o || typeof o !== 'object') return null;
      const r = o as Record<string, unknown>;
      if (r.surface === 'SMOOTH' && 'thickness' in r) return r;
      for (const v of Object.values(r)) {
        const hit = find(v);
        if (hit) return hit;
      }
      return null;
    };
    const props = find(raw)!;
    props.surface = 'SILKY';
    props.thickness = 999;
    props.tension = 'lots';
    const damaged = loadProject(JSON.stringify(raw)).state.scene.nodes[liquid].liquid!;
    expect(damaged.surface).toBeUndefined();
    expect(damaged.thickness).toBe(LIQUID_THICKNESS_LIMITS.max);
    expect(damaged.tension).toBeUndefined();
    expect(sanitizeLiquidOptions({ surface: 'SMOOTH', thickness: 1, tension: 1 })).toEqual({ surface: 'SMOOTH' });
  });
});

describe('S10: through the real engine', () => {
  it.skipIf(!RT_WASM)('the engine reads the page’s version 3: the same liquid moves the same, and its frames are drawn smooth', async () => {
    const { instance } = await WebAssembly.instantiate(readFileSync(RT_WASM!), {});
    const rt = instance.exports;
    if (!hasLiquidExports(rt)) throw new Error('rt.wasm without liquids');
    const { state, liquid } = poured();
    const tuned = apply(state, { type: 'liquid/set', ids: [liquid], spacingMm: 2.5 });
    const smoothState = apply(tuned, { type: 'liquid/set', ids: [liquid], surface: 'SMOOTH' });
    const a = new LiquidSim(rt, liquidRunSpec(tuned)!.bytes);
    const b = new LiquidSim(rt, liquidRunSpec(smoothState)!.bytes);
    a.step(24);
    b.step(24);
    // The simulation is the same; only the record's magic number and the surface differ.
    expect(b.hash).toBe(a.hash);
    const fa = a.frame(0);
    const fb = b.frame(0);
    expect(String.fromCharCode(...fa.subarray(0, 4))).toBe('LQF1');
    expect(String.fromCharCode(...fb.subarray(0, 4))).toBe('LQF2');
    expect(Array.from(fb.subarray(4))).toEqual(Array.from(fa.subarray(4)));
    const sa = surfaceMesh(a.surface(0))!;
    const sb = surfaceMesh(b.surface(0))!;
    expect(sb.indices.length).toBeGreaterThan(0);
    expect(Array.from(sb.positions)).not.toEqual(Array.from(sa.positions));
    // The page's own module draws a recorded frame as the world drew it live.
    expect(Array.from(liquidSurface(rt, fb)!)).toEqual(Array.from(b.surface(0)));
    // Thickness moves the liquid: a thicker one is not where the preset's water is.
    const thick = new LiquidSim(rt, liquidRunSpec(apply(tuned, { type: 'liquid/set', ids: [liquid], thickness: 10 }))!.bytes);
    thick.step(24);
    expect(thick.hash).not.toBe(a.hash);
    a.free();
    b.free();
    thick.free();
  }, 240_000);

  it.skipIf(!RT_WASM)('a mixed scene (a filled liquid smooth, a source standard) is read as the page wrote it', async () => {
    const { instance } = await WebAssembly.instantiate(readFileSync(RT_WASM!), {});
    const rt = instance.exports;
    if (!hasLiquidExports(rt)) throw new Error('rt.wasm without liquids');
    const { state, filled } = both();
    const s = apply(apply(state, { type: 'liquid/set', ids: [filled], surface: 'SMOOTH', spacingMm: 3 }), { type: 'liquid/set', ids: [filled], spacingMm: 3 });
    const sim = new LiquidSim(rt, liquidRunSpec(s)!.bytes);
    expect(sim.liquids).toBe(2);
    sim.step(30);
    expect(String.fromCharCode(...sim.frame(0).subarray(0, 4))).toBe('LQF2');
    expect(String.fromCharCode(...sim.frame(1).subarray(0, 4))).toBe('LQF1');
    sim.free();
  }, 240_000);
});
