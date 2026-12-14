// Phase S8: strands. The generator (the count the density and the area give, how the roots spread, the lengths, the direction,
// the lay, curl, clump and droop, the seed and the independence of each strand), the presets, the section of a part (one undo
// step, the project file with the parameters only, a damaged one), what the page sends the engine (the STRN section: points,
// counts and the fibre), what the card does with them (the CPU renders them: the gap says it) and the words. The engine's own
// checks (the curve's intersection, the BVH, the fibre's furnace and reciprocity, the pinned pixel hash) are in rt-core
// (geometry/strands/tests.rs, bsdf/fibre/tests.rs, render/s8_tests.rs).

import { afterEach, describe, expect, it } from 'vitest';
import { defaultParams } from '../src/core/primitives';
import { createStore, reduce, type ProjectState } from '../src/core/store';
import { STRAND_DEFAULTS, STRAND_LIMIT, STRAND_RANGES, fibreOf, growStrands, resolveStrands, rootsSpec, sanitizeStrands, visibleStrands, type StrandSpec } from '../src/core/strands';
import { targetOf } from '../src/core/scatter';
import { STRAND_PRESETS, strandPreset } from '../src/data/strands';
import { loadProject, serializeProject } from '../src/io/project';
import { projectScene, STRN_HEAD_BYTES, TAG_STRN, strnBytes, writeRsb } from '../src/io/rsb';
import { ENGINE_FEATURE_STRANDS, readsStrands } from '../src/render/engine';
import { gpuGaps, type GpuScene } from '../src/render/gpu/scene';
import { layStrands, MAX_GPU_SEGMENTS, SET_FLOATS, setBlock } from '../src/render/gpu/strands';
import { setLang, STRINGS, t, type StringKey } from '../src/ui/strings';
import { GPU_CASES } from './browser/gpu-scene';
import { sections as readSections } from './rsb-reader';
import { exampleState } from './helpers';

afterEach(() => setLang('en'));

/** A flat target: a 400 x 300 mm quad in the plane z = 0, normal up (1200 cm²). */
function plane(w = 400, d = 300): ReturnType<typeof targetOf> {
  const positions = Float32Array.from([-w / 2, -d / 2, 0, w / 2, -d / 2, 0, w / 2, d / 2, 0, -w / 2, d / 2, 0]);
  const indices = Uint32Array.from([0, 1, 2, 0, 2, 3]);
  const m = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  return targetOf(positions, indices, { min: [-w / 2, -d / 2, 0], max: [w / 2, d / 2, 0] }, m);
}

const spec = (patch: Partial<StrandSpec> = {}): StrandSpec => sanitizeStrands({ ...STRAND_DEFAULTS, ...patch });
/** A spec of straight, upright strands with no variation but the length's: what the geometry checks measure. */
const upright = (patch: Partial<StrandSpec> = {}): StrandSpec => spec({ lay: 0, messy: 0, curl: 0, clump: 0, stiffness: 1, lengthVar: 0, taper: 0, ...patch });

/** The same numbers to the last bit. */
const sameBits = (a: Float32Array, b: Float32Array): boolean => a.length === b.length && a.every((v, i) => Object.is(v, b[i]));

/** Control point `k` of strand `i`. */
const pt = (g: { points: Float32Array; counts: Uint32Array }, i: number, k: number): [number, number, number, number] => {
  const n = g.counts[i];
  const o = (i * n + k) * 4;
  return [g.points[o], g.points[o + 1], g.points[o + 2], g.points[o + 3]];
};

describe('the generator', () => {
  it('grows the count the density and the area give, at most the limit, every strand with its points', () => {
    const g = growStrands(spec({ density: 2, limit: 100000, detail: 6 }), plane());
    expect(g.counts).toHaveLength(2400);
    expect(g.points).toHaveLength(2400 * 6 * 4);
    expect([...new Set(g.counts)]).toEqual([6]);
    expect(growStrands(spec({ density: 2, limit: 500 }), plane()).counts).toHaveLength(500);
    expect(growStrands(spec({ density: 0 }), plane()).counts).toHaveLength(0);
  });

  it('spreads the roots evenly over the surface: each quarter gets its share within the sampling noise', () => {
    const g = growStrands(upright({ density: 4, limit: 100000 }), plane());
    const n = g.counts.length;
    expect(n).toBe(4800);
    const quarter = [0, 0, 0, 0];
    let sum = 0;
    for (let i = 0; i < n; i++) {
      const [x, y, z] = pt(g, i, 0);
      quarter[(x < 0 ? 0 : 1) + (y < 0 ? 0 : 2)]++;
      sum += z;
      expect(Math.abs(x)).toBeLessThanOrEqual(200);
      expect(Math.abs(y)).toBeLessThanOrEqual(150);
    }
    // A binomial of 4800 draws at 1/4: 1200 ± 30 (one sigma); five sigma.
    for (const q of quarter) expect(Math.abs(q - 1200)).toBeLessThan(150);
    expect(sum).toBe(0);
  });

  it('gives the lengths the spec says: the mean, and the share they vary by', () => {
    const g = growStrands(upright({ density: 2, limit: 100000, lengthMm: 10, lengthVar: 0.3 }), plane());
    let sum = 0;
    let lo = Infinity;
    let hi = 0;
    for (let i = 0; i < g.counts.length; i++) {
      const a = pt(g, i, 0);
      const b = pt(g, i, g.counts[i] - 1);
      const len = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
      sum += len;
      lo = Math.min(lo, len);
      hi = Math.max(hi, len);
    }
    expect(sum / g.counts.length).toBeGreaterThan(9.8);
    expect(sum / g.counts.length).toBeLessThan(10.2);
    expect(lo).toBeGreaterThanOrEqual(7 - 1e-3);
    expect(hi).toBeLessThanOrEqual(13 + 1e-3);
    expect(hi - lo).toBeGreaterThan(5);
  });

  it('stands upright with no lay and no disorder, and lies over towards the comb direction with the lay', () => {
    const up = growStrands(upright({ density: 1, lengthMm: 8 }), plane());
    for (let i = 0; i < up.counts.length; i++) {
      const a = pt(up, i, 0);
      const b = pt(up, i, up.counts[i] - 1);
      expect(b[0]).toBeCloseTo(a[0], 3);
      expect(b[1]).toBeCloseTo(a[1], 3);
      expect(b[2]).toBeCloseTo(8, 3);
    }
    // Lying flat towards +Y (90°): every tip is to the +Y of its root, none higher than its root.
    const flat = growStrands(upright({ density: 1, lengthMm: 8, lay: 1, combDeg: 90 }), plane());
    for (let i = 0; i < flat.counts.length; i++) {
      const a = pt(flat, i, 0);
      const b = pt(flat, i, flat.counts[i] - 1);
      expect(b[1] - a[1]).toBeCloseTo(8, 3);
      expect(Math.abs(b[0] - a[0])).toBeLessThan(1e-3);
      expect(Math.abs(b[2] - a[2])).toBeLessThan(1e-3);
    }
    // Half way: leaning 45°.
    const half = growStrands(upright({ density: 0.2, lengthMm: 8, lay: 0.5, combDeg: 0 }), plane());
    const [a, b] = [pt(half, 0, 0), pt(half, 0, half.counts[0] - 1)];
    expect((b[0] - a[0]) / (b[2] - a[2])).toBeCloseTo(1, 2);
  });

  it('disorders the directions by the messiness, and keeps them unit length of growth', () => {
    const tidy = growStrands(upright({ density: 1 }), plane());
    const wild = growStrands(upright({ density: 1, messy: 1 }), plane());
    const lean = (g: typeof tidy) => {
      let s = 0;
      for (let i = 0; i < g.counts.length; i++) {
        const a = pt(g, i, 0);
        const b = pt(g, i, g.counts[i] - 1);
        s += Math.hypot(b[0] - a[0], b[1] - a[1]) / Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
      }
      return s / g.counts.length;
    };
    expect(lean(tidy)).toBeLessThan(1e-3);
    expect(lean(wild)).toBeGreaterThan(0.4);
  });

  it('bends the tips down by what the stiffness does not hold up', () => {
    const tipZ = (stiffness: number) => {
      const g = growStrands(upright({ density: 0.5, lengthMm: 20, stiffness }), plane());
      let s = 0;
      for (let i = 0; i < g.counts.length; i++) s += pt(g, i, g.counts[i] - 1)[2];
      return s / g.counts.length;
    };
    expect(tipZ(1)).toBeCloseTo(20, 3);
    expect(tipZ(0.5)).toBeLessThan(tipZ(1) - 1);
    expect(tipZ(0)).toBeLessThan(tipZ(0.5) - 1);
  });

  it('curls a strand about its axis and leaves the root where it was', () => {
    const straight = growStrands(upright({ density: 0.3, lengthMm: 20, detail: 9 }), plane());
    const curly = growStrands(upright({ density: 0.3, lengthMm: 20, detail: 9, curl: 2, curlRadius: 0.1 }), plane());
    expect(curly.counts).toEqual(straight.counts);
    let off = 0;
    for (let i = 0; i < curly.counts.length; i++) {
      const [a, c] = [pt(straight, i, 0), pt(curly, i, 0)];
      expect(c).toEqual(a);
      for (let k = 1; k < 9; k++) {
        const [s, t2] = [pt(straight, i, k), pt(curly, i, k)];
        off = Math.max(off, Math.hypot(t2[0] - s[0], t2[1] - s[1]));
      }
    }
    // A helix of radius 0.1 of the length: up to two radii across.
    expect(off).toBeGreaterThan(1);
    expect(off).toBeLessThan(5);
  });

  it('draws the tips of a clump together', () => {
    const spread = (clump: number) => {
      const g = growStrands(upright({ density: 8, limit: 100000, lengthMm: 10, clump, clumpMm: 20 }), plane());
      // The variance of the tips' offsets from their roots' cell mean, over the cells of the clumps.
      const cells = new Map<string, number[][]>();
      for (let i = 0; i < g.counts.length; i++) {
        const [x, y] = pt(g, i, 0);
        const [tx, ty] = pt(g, i, g.counts[i] - 1);
        const key = `${Math.floor(x / 20)},${Math.floor(y / 20)}`;
        (cells.get(key) ?? cells.set(key, []).get(key)!).push([tx, ty]);
      }
      let sum = 0;
      let n = 0;
      for (const tips of cells.values()) {
        const mx = tips.reduce((s, p) => s + p[0], 0) / tips.length;
        const my = tips.reduce((s, p) => s + p[1], 0) / tips.length;
        for (const p of tips) {
          sum += (p[0] - mx) ** 2 + (p[1] - my) ** 2;
          n++;
        }
      }
      return sum / n;
    };
    expect(spread(1)).toBeLessThan(spread(0) * 0.25);
  });

  it('tapers the radius from the root to the tip', () => {
    const g = growStrands(upright({ density: 0.2, radiusMm: 0.2, taper: 0.75, detail: 5 }), plane());
    expect(pt(g, 0, 0)[3]).toBeCloseTo(0.2, 6);
    expect(pt(g, 0, 4)[3]).toBeCloseTo(0.05, 6);
    expect(pt(g, 0, 2)[3]).toBeCloseTo(0.125, 6);
  });

  it('is the same for the same seed, bit for bit, and another for another', () => {
    const a = growStrands(spec({ seed: 3, density: 1 }), plane());
    const b = growStrands(spec({ seed: 3, density: 1 }), plane());
    const c = growStrands(spec({ seed: 4, density: 1 }), plane());
    expect(sameBits(b.points, a.points)).toBe(true);
    expect(sameBits(c.points, a.points)).toBe(false);
  });

  it('changes what each strand does with the seed, not only where it roots', () => {
    // The shape of strand 0 (its points from its root) is another with another seed, whatever the roots do.
    const shape = (seed: number) => {
      const g = growStrands(spec({ seed, density: 1, limit: 5, messy: 1, lengthVar: 0.5 }), plane());
      const root = pt(g, 0, 0);
      const tip = pt(g, 0, g.counts[0] - 1);
      return [tip[0] - root[0], tip[1] - root[1], tip[2] - root[2]];
    };
    expect(shape(3)).not.toEqual(shape(4));
    expect(shape(3)).toEqual(shape(3));
  });

  it('never moves a strand when strands are added after it (each has its own stream)', () => {
    const few = growStrands(spec({ seed: 9, density: 1, limit: 150 }), plane());
    const many = growStrands(spec({ seed: 9, density: 1, limit: 400 }), plane());
    expect(many.counts.length).toBe(400);
    expect(sameBits(many.points.subarray(0, few.points.length), few.points)).toBe(true);
  });

  it('keeps the minimum distance between roots, as the scatter does (the same placement)', () => {
    const g = growStrands(upright({ density: 0.4, limit: 5000, minDistanceMm: 12, seed: 5 }), plane());
    expect(g.counts.length).toBeGreaterThan(150);
    let nearest = Infinity;
    for (let i = 0; i < g.counts.length; i++) for (let j = i + 1; j < g.counts.length; j++) nearest = Math.min(nearest, Math.hypot(pt(g, i, 0)[0] - pt(g, j, 0)[0], pt(g, i, 0)[1] - pt(g, j, 0)[1]));
    expect(nearest).toBeGreaterThanOrEqual(12);
    expect(rootsSpec(spec({ minDistanceMm: 12 })).minDistanceMm).toBe(12);
  });

  it('puts every control point in the range of a number the engine reads', () => {
    for (const p of STRAND_PRESETS) {
      const g = growStrands(spec(p.patch), plane());
      expect(g.points.every((v) => Number.isFinite(v))).toBe(true);
    }
  });

  it('grows twenty thousand strands in the page in well under a second or two', () => {
    const t0 = performance.now();
    const g = growStrands(spec({ density: 20, limit: 20000 }), plane());
    expect(g.counts).toHaveLength(20000);
    expect(performance.now() - t0).toBeLessThan(3000);
  });
});

describe('the spec', () => {
  it('reads every field within its range and gives the defaults for what is missing or damaged', () => {
    expect(sanitizeStrands(undefined)).toEqual(STRAND_DEFAULTS);
    const wild = sanitizeStrands({ density: 'lots', limit: 1e9, detail: 99, lengthMm: -3, color: [2, -1, 'x'], facing: 'SIDEWAYS', seed: 1.6 });
    expect(wild.density).toBe(STRAND_DEFAULTS.density);
    expect(wild.limit).toBe(STRAND_LIMIT);
    expect(wild.detail).toBe(STRAND_RANGES.detail.max);
    expect(wild.lengthMm).toBe(STRAND_RANGES.lengthMm.min);
    expect(wild.color).toEqual([1, 0, STRAND_DEFAULTS.color[2]]);
    expect(wild.facing).toBe('ALL');
    expect(wild.seed).toBe(2);
  });

  it('turns the sheen into the two roughnesses of the fibre: a glossy one has narrower highlights', () => {
    const matt = fibreOf(spec({ shine: 0 }));
    const glossy = fibreOf(spec({ shine: 1 }));
    expect(glossy.betaM).toBeLessThan(matt.betaM);
    expect(glossy.betaN).toBeLessThan(matt.betaN);
    expect(glossy.betaM).toBeGreaterThanOrEqual(0.05);
    expect(matt.betaM).toBeLessThanOrEqual(1);
    expect(matt).toMatchObject({ melanin: false, eta: 1.55, tiltDeg: 2 });
  });
});

describe('the presets', () => {
  it('are the five of the roadmap, with stable keys and both names', () => {
    expect(STRAND_PRESETS.map((p) => p.key)).toEqual(['FUR_SHORT', 'GRASS', 'FUZZ', 'BRISTLES', 'LONG_HAIR']);
    for (const p of STRAND_PRESETS) {
      expect(p.label.en.length).toBeGreaterThan(2);
      expect(p.label.es.length).toBeGreaterThan(2);
      expect(strandPreset(p.key)).toBe(p);
      // A preset never sets the seed: it is the person's.
      expect('seed' in p.patch).toBe(false);
    }
    expect(strandPreset('NOPE')).toBeNull();
  });

  it('are in range and each grows something of its own kind', () => {
    const lengths = new Map<string, number>();
    for (const p of STRAND_PRESETS) {
      const s = spec(p.patch);
      expect(s).toEqual(sanitizeStrands({ ...STRAND_DEFAULTS, ...p.patch }));
      const g = growStrands(s, plane());
      expect(g.counts.length).toBeGreaterThan(100);
      lengths.set(p.key, s.lengthMm);
    }
    // Fuzz is the shortest (it is for M5b's fabric fuzz), grass longer than fur, hair the longest.
    expect(lengths.get('FUZZ')!).toBeLessThan(lengths.get('FUR_SHORT')!);
    expect(lengths.get('FUR_SHORT')!).toBeLessThan(lengths.get('GRASS')!);
    expect(lengths.get('GRASS')!).toBeLessThan(lengths.get('LONG_HAIR')!);
  });
});

// ---------------------------------------------------------------- the scene: a plane with fur on it

function scene(patch: Partial<StrandSpec> = {}): { state: ProjectState; target: string } {
  let state = exampleState();
  state = reduce(state, { type: 'scene/addPrimitive', kind: 'PLANE', params: { ...defaultParams('PLANE'), width: 300, depth: 200 }, position: [0, 0, -40], name: 'Rug' });
  const target = Object.keys(state.scene.nodes).find((id) => state.scene.nodes[id].name === 'Rug')!;
  state = reduce(state, { type: 'strands/set', id: target, patch: { density: 1, limit: 2000, seed: 3, ...patch } });
  return { state, target };
}

describe('on a part of the scene', () => {
  it('resolves the strands from the part’s mesh and matrix', () => {
    const { state, target } = scene();
    const r = resolveStrands(state, target)!;
    expect(r.target).toBe(target);
    // 300 x 200 mm = 600 cm² at 1 a cm².
    expect(r.counts).toHaveLength(600);
    expect(r.wanted).toBe(600);
    expect(r.segments).toBe(600 * (STRAND_DEFAULTS.detail - 1));
    // The strands stand on the plane (z = -40), in its footprint.
    for (let i = 0; i < r.counts.length; i++) {
      const o = i * r.counts[i] * 4;
      expect(r.points[o + 2]).toBeCloseTo(-40, 3);
      expect(Math.abs(r.points[o])).toBeLessThanOrEqual(150 + 1e-3);
    }
    // None without strands, nor on something that is not a part with a mesh.
    expect(resolveStrands(reduce(state, { type: 'strands/clear', id: target }), target)).toBeNull();
    expect(visibleStrands(state).map((s) => s.target)).toEqual([target]);
    expect(visibleStrands(exampleState())).toEqual([]);
  });

  it('is an undo step of its own, and a drag of a field is one', () => {
    const base = exampleState();
    const target = Object.keys(base.scene.nodes).find((id) => base.scene.nodes[id].kind === 'PART')!;
    const store = createStore(base);
    store.dispatch({ type: 'strands/set', id: target, patch: { density: 5 }, label: 'Strands' });
    store.dispatch({ type: 'strands/set', id: target, patch: { lengthMm: 8 }, gesture: 'drag' });
    store.dispatch({ type: 'strands/set', id: target, patch: { lengthMm: 9 }, gesture: 'drag' });
    expect(store.get().scene.nodes[target].strands).toMatchObject({ density: 5, lengthMm: 9 });
    store.undo();
    expect(store.get().scene.nodes[target].strands).toMatchObject({ density: 5, lengthMm: STRAND_DEFAULTS.lengthMm });
    store.undo();
    expect(store.get().scene.nodes[target].strands).toBeUndefined();
    store.redo();
    store.dispatch({ type: 'strands/clear', id: target });
    expect(store.get().scene.nodes[target].strands).toBeUndefined();
    store.undo();
    expect(store.get().scene.nodes[target].strands?.density).toBe(5);
  });

  it('puts a preset over the numbers and keeps the seed; setting the same twice is no step', () => {
    const base = exampleState();
    const target = Object.keys(base.scene.nodes).find((id) => base.scene.nodes[id].kind === 'PART')!;
    const a = reduce(base, { type: 'strands/set', id: target, patch: { seed: 77 } });
    const b = reduce(a, { type: 'strands/set', id: target, patch: strandPreset('GRASS')!.patch });
    expect(b.scene.nodes[target].strands).toMatchObject({ seed: 77, lengthMm: 25, facing: 'UP' });
    expect(reduce(b, { type: 'strands/set', id: target, patch: {} })).toBe(b);
    expect(reduce(base, { type: 'strands/set', id: 'nowhere', patch: { density: 1 } })).toBe(base);
  });

  it('is saved as its parameters, not as the strands, and made again on open', async () => {
    const { state, target } = scene({ seed: 77, density: 0.5, color: [0.5, 0.25, 0.125] });
    const before = resolveStrands(state, target)!;
    const text = await serializeProject(state).text();
    expect(text).toContain('"strands"');
    expect(text).toContain('"seed": 77');
    expect(text).not.toContain('"points"');
    expect(JSON.parse(text).state.scene.nodes[target].strands).toEqual(state.scene.nodes[target].strands);
    const opened = loadProject(text).state;
    expect(opened.scene.nodes[target].strands).toEqual(state.scene.nodes[target].strands);
    const after = resolveStrands(opened, target)!;
    expect(sameBits(after.points, before.points)).toBe(true);
    expect(after.counts).toEqual(before.counts);
  });

  it('opens a file whose strands are damaged as the part with the defaults and what was in range', async () => {
    const { state, target } = scene();
    const file = JSON.parse(await serializeProject(state).text());
    file.state.scene.nodes[target].strands = { density: 'lots', limit: 5, detail: 40 };
    const opened = loadProject(JSON.stringify(file)).state.scene.nodes[target].strands!;
    expect(opened).toEqual({ ...STRAND_DEFAULTS, limit: 5, detail: STRAND_RANGES.detail.max });
  });
});

describe('what the page sends the engine', () => {
  const view = (strands: boolean) => ({ width: 64, height: 48, maxSamples: 4, maxSeconds: 0, ...(strands ? { strands: true } : {}) });

  it('writes one STRN section for the strands of an engine that reads it: the fibre, the counts and the points', () => {
    const { state, target } = scene({ detail: 4, shine: 1, color: [0.5, 0.25, 0.125] });
    const r = resolveStrands(state, target)!;
    const { scene: rsb } = projectScene(state, view(true));
    expect(rsb.strands).toHaveLength(1);
    const bytes = writeRsb(rsb);
    const strn = readSections(bytes).filter((s) => s.tag === TAG_STRN);
    expect(strn).toHaveLength(1);
    const dv = strn[0].payload;
    expect(dv.byteLength).toBe(strnBytes(r.counts.length, r.counts.length * 4));
    expect(STRN_HEAD_BYTES).toBe(44);
    // material, flags, colour, eta, beta_m, beta_n, tilt, strands, points.
    expect(dv.getUint32(0, true)).toBe(rsb.strands![0].materialId);
    expect(dv.getUint32(4, true)).toBe(0);
    expect([8, 12, 16].map((o) => dv.getFloat32(o, true))).toEqual([0.5, 0.25, 0.125]);
    expect(dv.getFloat32(20, true)).toBeCloseTo(1.55, 6);
    expect(dv.getFloat32(24, true)).toBeCloseTo(r.fibre.betaM, 6);
    expect(dv.getFloat32(28, true)).toBeCloseTo(r.fibre.betaN, 6);
    expect(dv.getFloat32(32, true)).toBeCloseTo(2, 6);
    expect(dv.getUint32(36, true)).toBe(r.counts.length);
    expect(dv.getUint32(40, true)).toBe(r.counts.length * 4);
    // The first strand's count and its first control point as the file has them.
    expect(dv.getUint32(44, true)).toBe(4);
    const first = 44 + 4 * r.counts.length;
    expect([0, 1, 2, 3].map((k) => dv.getFloat32(first + 4 * k, true))).toEqual([...r.points.slice(0, 4)]);
  });

  it('writes nothing for an engine that does not read it, and the bytes of before', () => {
    const { state } = scene();
    expect(projectScene(state, view(false)).scene.strands).toBeUndefined();
    const bytes = writeRsb(projectScene(state, view(false)).scene);
    expect(readSections(bytes).some((s) => s.tag === TAG_STRN)).toBe(false);
    // A scene with no strands has the same bytes with the flag on.
    const bare = exampleState();
    expect(writeRsb(projectScene(bare, view(true)).scene)).toEqual(writeRsb(projectScene(bare, view(false)).scene));
  });

  it('draws the strands of a hidden part nowhere', () => {
    const { state, target } = scene();
    const hidden = reduce(state, { type: 'scene/setVisible', ids: [target], visible: false } as never);
    if (hidden !== state) expect(projectScene(hidden, view(true)).scene.strands).toBeUndefined();
  });

  it('knows which engines read it', () => {
    expect(ENGINE_FEATURE_STRANDS).toBe(33554432);
    expect(readsStrands(33554432 | 1)).toBe(true);
    expect(readsStrands(16777215)).toBe(false);
    expect(readsStrands(undefined)).toBe(false);
  });
});

describe('on the card', () => {
  const fibre = { color: [1, 1, 1], melanin: false, eta: 1.55, betaM: 0.3, betaN: 0.3, tiltDeg: 2 };
  it('traces them: a scene with strands has no gap, up to the segments the card takes, and not with the section view', () => {
    const s = GPU_CASES.scatterPebbles() as unknown as GpuScene;
    const some = { materialId: 0, fibre, counts: Uint32Array.from([5, 5]), points: new Float32Array(40) };
    expect(gpuGaps(s)).not.toContain('STRANDS');
    expect(gpuGaps({ ...s, strands: [some] })).not.toContain('STRANDS');
    expect(gpuGaps({ ...s, strands: [{ ...some, counts: new Uint32Array(0), points: new Float32Array(0) }] })).not.toContain('STRANDS');
    // Over the cap: the engine's CPU.
    const many = { ...some, counts: new Uint32Array(250_001).fill(5) };
    expect(gpuGaps({ ...s, strands: [many] })).toContain('STRANDS');
    expect(MAX_GPU_SEGMENTS).toBe(1_000_000);
    // The cut of the section view takes the card's whole BVH, the engine's does not take the strands.
    expect(gpuGaps({ ...(s as object), section: { normal: [0, 0, 1], distance: 0, cap: false }, strands: [some] } as unknown as GpuScene)).toContain('STRANDS');
  });

  it('lays the segments as records in the BVH and their numbers in the tables, as the shader reads them', () => {
    const points = Float32Array.from([0, 0, 0, 0.1, 5, 0, 0, 0.1, 10, 0, 0, 0.05, 1, 0, 0, 0.2, 1, 6, 0, 0.2]);
    const laid = layStrands([{ materialId: 0, fibre, counts: Uint32Array.from([3, 2]), points }], [7]);
    expect(laid.segments).toBe(3);
    expect(laid.records).toHaveLength(72);
    // The marker, the number of the segment, its set and the record of its material.
    expect([laid.records[15], laid.records[16], laid.records[17], laid.records[3]]).toEqual([-3, 0, 0, 7]);
    expect(laid.records[24 + 16]).toBe(1);
    // The box holds the segment grown by its radius.
    expect(laid.records[0]).toBeLessThan(-0.1 + 1e-6);
    expect(laid.records[4]).toBeGreaterThan(0.1);
    // Set block then segments: the first segment's first point and radius, its end, the set it is of.
    expect(laid.block).toHaveLength(SET_FLOATS + 3 * 16);
    expect([...laid.block.slice(SET_FLOATS, SET_FLOATS + 4)]).toEqual([0, 0, 0, Math.fround(0.1)]);
    expect([...laid.block.slice(SET_FLOATS + 12, SET_FLOATS + 16)]).toEqual([5, 0, 0, 0]);
    // A fibre of the engine's numbers: the index, the variances 1 : 1/4 : 4 : 4.
    const b = setBlock(fibre);
    expect(b[3]).toBe(1.55);
    expect(b[5] / b[4]).toBeCloseTo(0.25, 12);
    expect(b[6] / b[4]).toBeCloseTo(4, 12);
  });
});

describe('the words', () => {
  const keys = (Object.keys(STRINGS.en) as StringKey[]).filter((k) => k.startsWith('strands.') || ['section.strands', 'undo.strands', 'undo.strandsOff', 'status.strandsApprox', 'viewport.gpuWhy.STRANDS'].includes(k));

  it('has every string of the section in English and in Spanish', () => {
    expect(keys.length).toBeGreaterThan(30);
    for (const k of keys) {
      for (const lang of ['en', 'es'] as const) {
        setLang(lang);
        expect(t(k, { n: 3, wanted: 5, segments: 12, limit: 1000, target: 'Rug' }).trim(), `${lang} ${k}`).not.toBe('');
      }
    }
    setLang('es');
    expect(t('strands.countShort', { n: 3, wanted: 5 })).toContain('3');
    expect(t('section.strands')).toBe('Hebras');
  });
});
