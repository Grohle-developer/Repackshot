// G8, the wood and the cloth of the GPU tracer, without a graphics card: a pattern's numbers are the engine's 25, its
// placement on a part is the page's own (core/knots.ts, which follows rt-core's `place`), a part has the placements of
// its material's pattern or of its program's Wood and Fabric instructions, and never of both. What it draws:
// tools/gpu-check.mjs (woods, cloths, grains) and tests/g1-gpu-browser.test.ts.

import { describe, expect, it } from 'vitest';
import { exampleGraph } from '../src/core/material-examples';
import { encodeProgram, OP, WORDS } from '../src/core/material-program';
import { NOISE_PERMUTATION, PATTERN_CONSTS, PERM_FIRST, recipeOf } from '../src/core/patterns';
import { graphProgram } from '../src/io/rsb';
import { KNOT_VEC4, PATTERN_VEC4, patternNumbers, placementRecord, placePattern, type GpuPattern } from '../src/render/gpu/patterns';
import { programsOf } from '../src/render/gpu/programs';
import { geometryJob, gpuGaps, packGeometry, packScene, PERMUTATION_AT, SURFACE_VEC4 } from '../src/render/gpu/scene';
import { WGSL } from '../src/render/gpu/wgsl';
import { GPU_CASES } from './browser/gpu-scene';

const pack = (s: ReturnType<(typeof GPU_CASES)[string]>) => packScene(s, packGeometry(geometryJob(s)), null, new Float32Array(34 * 1024));
const record = (p: ReturnType<typeof pack>, k: number) => p.surfaces.subarray((2 + k) * SURFACE_VEC4 * 4, (3 + k) * SURFACE_VEC4 * 4);
const PINE: GpuPattern = { material: 0, kind: 1, colorA: [0.6, 0.45, 0.25], colorB: [0.35, 0.2, 0.1], scaleMm: 4, params: [0.4, 0.3, 0.2, 0.2, 0, 0.1, 0.5, 0.6, 1, 0.3, 4, 18, 0.3, 0.6, 0, 0], variant: 0, seed: 7 };
/** A board 260 × 140 × 36 mm, as two triangles a face. */
function board(): { positions: number[]; indices: number[] } {
  const [x, y, z] = [130, 70, 18];
  const positions = [-x, -y, -z, x, -y, -z, x, y, -z, -x, y, -z, -x, -y, z, x, -y, z, x, y, z, -x, y, z];
  return { positions, indices: [0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 1, 2, 6, 1, 6, 5, 2, 3, 7, 2, 7, 6, 3, 0, 4, 3, 4, 7] };
}
const STILL = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0];

describe('a pattern’s numbers', () => {
  it('are the 25 of PATN, in its order: what a Wood instruction’s constants are', () => {
    const n = patternNumbers(PINE);
    expect(n).toHaveLength(PATTERN_CONSTS);
    expect(n.slice(0, 7)).toEqual([0.6, 0.45, 0.25, 0.35, 0.2, 0.1, 4]);
    expect(n.slice(23)).toEqual([0, 7]);
    const recipe = recipeOf(1, n, 0)!;
    expect(recipe.kind).toBe('WOOD');
    if (recipe.kind === 'WOOD') expect([recipe.wood.ringMm, recipe.knots.count, recipe.knots.diameterMm, recipe.knots.seed, recipe.anisotropy]).toEqual([4, 4, 18, 7, 0.3]);
    // Fewer parameters than sixteen are 0.
    expect(patternNumbers({ ...PINE, params: [0.4] }).slice(7, 23)).toEqual([0.4, ...new Array(15).fill(0)]);
  });

  it('the noise’s permutation is in the tables, twice, where the shader reads it', () => {
    const p = pack(GPU_CASES.plastics());
    expect([...p.tables.subarray(PERMUTATION_AT, PERMUTATION_AT + 8)]).toEqual([...PERM_FIRST]);
    expect([...p.tables.subarray(PERMUTATION_AT + 256, PERMUTATION_AT + 264)]).toEqual([...PERM_FIRST]);
    expect([...p.tables.subarray(PERMUTATION_AT, PERMUTATION_AT + 256)].sort((a, b) => a - b)).toEqual(Array.from({ length: 256 }, (_, i) => i));
    expect(NOISE_PERMUTATION).toHaveLength(512);
    expect(WGSL).toContain(`tables[${PERMUTATION_AT}u + i]`);
  });
});

describe('where a pattern lies on a part', () => {
  it('a wood’s frame has its pith under the board and along its length, and its knots cross the board', () => {
    const placed = placePattern(board(), STILL, 1, patternNumbers(PINE))!;
    // Along the longest side (x), the pith below the thinnest (z).
    expect(placed.axes[2]).toEqual([1, 0, 0]);
    expect(placed.axes[1]).toEqual([0, 0, 1]);
    expect(placed.origin[2]).toBeLessThan(-18);
    expect(placed.mm).toBe(1);
    expect(placed.knots.length).toBeGreaterThan(0);
    expect(placed.knots.length).toBeLessThanOrEqual(4);
    expect(placed.darkness).toBe(0.6);
    for (const k of placed.knots) {
      expect(Math.hypot(...k.axis)).toBeCloseTo(1, 6);
      expect(k.radius).toBeGreaterThan(18 * 0.7 * 0.5 - 1e-6);
      expect(k.radius).toBeLessThan(18 * 1.3 * 0.5 + 1e-6);
    }
    // The same on a part half the size in a mesh twice as big: the frame is in millimetres of the part.
    const big = board();
    const twice = placePattern({ ...big, positions: big.positions.map((v) => v * 2) }, [0.5, 0, 0, 0, 0, 0.5, 0, 0, 0, 0, 0.5, 0], 1, patternNumbers(PINE))!;
    expect(twice.mm).toBeCloseTo(0.5, 6);
    expect(twice.knots.length).toBe(placed.knots.length);
    twice.knots.forEach((k, i) => expect(k.radius).toBeCloseTo(placed.knots[i].radius, 4));
  });

  it('another seed puts the knots elsewhere, no knots asked gives none, and a figure without rings has none', () => {
    const a = placePattern(board(), STILL, 1, patternNumbers(PINE))!;
    const b = placePattern(board(), STILL, 1, patternNumbers({ ...PINE, seed: 8 }))!;
    expect(b.knots.map((k) => k.origin)).not.toEqual(a.knots.map((k) => k.origin));
    const none = [...PINE.params];
    none[10] = 0;
    expect(placePattern(board(), STILL, 1, patternNumbers({ ...PINE, params: none }))!.knots).toEqual([]);
    expect(placePattern(board(), STILL, 1, patternNumbers({ ...PINE, variant: 1 }))!.knots).toEqual([]);
  });

  it('a cloth lies from the mesh’s corner along its axes, and a pattern without a size draws nothing', () => {
    const placed = placePattern(board(), STILL, 2, patternNumbers({ ...PINE, kind: 2, scaleMm: 0.5 }))!;
    expect(placed.origin).toEqual([-130, -70, -18]);
    expect(placed.axes).toEqual([[1, 0, 0], [0, 1, 0], [0, 0, 1]]);
    expect(placed.knots).toEqual([]);
    expect(placePattern(board(), STILL, 1, patternNumbers({ ...PINE, scaleMm: 0 }))).toBeNull();
    // M5a: a woven fabric (kind 3) lies as a cloth does; a kind nobody draws (4) lies nowhere.
    const woven = placePattern(board(), STILL, 3, patternNumbers({ ...PINE, kind: 3, scaleMm: 0.5 }))!;
    expect([woven.origin, woven.axes, woven.knots]).toEqual([placed.origin, placed.axes, []]);
    expect(placePattern(board(), STILL, 3, patternNumbers({ ...PINE, scaleMm: 0 }))).toBeNull();
    expect(placePattern(board(), STILL, 4, patternNumbers(PINE))).toBeNull();
  });

  it('its record is what the shader reads: five vec4, then four a knot', () => {
    const placed = placePattern(board(), STILL, 1, patternNumbers(PINE))!;
    const r = placementRecord(-1, 1, placed);
    expect(r).toHaveLength((PATTERN_VEC4 + KNOT_VEC4 * placed.knots.length) * 4);
    expect(r.slice(0, 8)).toEqual([-1, 1, placed.knots.length, 0.6, ...placed.origin, 1]);
    expect([r[8], r[9], r[10], r[12], r[13], r[14], r[16], r[17], r[18]]).toEqual(placed.axes.flat());
    const k = placed.knots[0];
    expect(r.slice(20, 36)).toEqual([...k.origin, k.middle, ...k.axis, k.radius, ...k.flow, k.crack ?? 0, ...k.across, k.crack === null || k.crack === undefined ? 0 : 1]);
    expect(placementRecord(40, 2, { ...placed, knots: [] })).toHaveLength(PATTERN_VEC4 * 4);
  });
});

describe('the scene of a pattern', () => {
  it('a wood and a cloth are the card’s, with their numbers and a placement a part', () => {
    for (const name of ['woods', 'cloths']) {
      const s = GPU_CASES[name]();
      expect([name, gpuGaps(s)]).toEqual([name, []]);
      const p = pack(s);
      expect(p.features.PATTERNS).toBe(true);
      expect(p.features.PROGRAMS).toBe(false);
      s.instances!.forEach((inst, k) => {
        const r = record(p, k);
        const pattern = s.patterns!.find((x) => x.material === inst.materialId)!;
        // The material's numbers, and the part's placements: one, of the material's own pattern.
        expect([...p.surfaces.subarray(r[89] * 4, r[89] * 4 + PATTERN_CONSTS)]).toEqual(patternNumbers(pattern).map(Math.fround));
        expect(r[90]).toBe(pattern.kind);
        expect([...p.surfaces.subarray(r[88] * 4, r[88] * 4 + 6)]).toEqual([1, 0, 0, 0, -1, pattern.kind]);
        expect(r[47]).toBeGreaterThan(0);
      });
    }
    // The pine board has its knots, in the wood frame.
    const s = GPU_CASES.woods();
    const p = pack(s);
    expect(p.surfaces[record(p, 0)[88] * 4 + 4 + 2]).toBeGreaterThan(0);
  });

  it('a program’s Wood and Fabric instructions are placed on each part, and the material’s own pattern is not drawn under a program', () => {
    const s = GPU_CASES.grains();
    expect(gpuGaps(s)).toEqual([]);
    const programs = programsOf(s.programs, s.materials.map((m) => ({ emissive: m.kind === 2, bevelMm: m.bevelMm })));
    const p = pack(s);
    expect(p.features.PATTERNS).toBe(true);
    s.instances!.forEach((inst, k) => {
      const r = record(p, k);
      const program = programs[inst.materialId]!;
      expect(program.patterns.length).toBeGreaterThan(0);
      // No pattern of its own; a placement for each recipe, keyed by where its numbers are among the constants.
      expect([r[89], r[90]]).toEqual([0, 0]);
      expect(p.surfaces[r[88] * 4]).toBe(program.patterns.length);
      expect([p.surfaces[r[88] * 4 + 4], p.surfaces[r[88] * 4 + 5]]).toEqual([program.patterns[0].k, program.patterns[0].kind]);
    });
    // The recipes of a program: each once, however many instructions read it.
    const wood = programsOf([{ material: 0, bytes: encodeProgram(graphProgram(exampleGraph('WOOD_TWO_NOISES')!)!) }], [{ emissive: false, bevelMm: 0 }])[0]!;
    const code = wood.decoded.program.code;
    const reads = Array.from({ length: code.length / WORDS }, (_, i) => code[i * WORDS]).filter((op) => ([OP.WOOD, OP.WOODR, OP.WOODN, OP.WOODH] as number[]).includes(op));
    expect(reads.length).toBeGreaterThan(1);
    expect(wood.patterns).toHaveLength(1);
    expect(wood.patterns[0].kind).toBe(1);
  });

  it('an emitter has no pattern, nor a material whose pattern is of no kind the engine draws; a scene without them pays nothing', () => {
    const s = GPU_CASES.woods();
    s.materials[s.instances![0].materialId].kind = 2;
    let p = pack(s);
    expect([record(p, 0)[88], record(p, 0)[89]]).toEqual([0, 0]);
    expect(record(p, 1)[88]).toBeGreaterThan(0);
    const t = GPU_CASES.woods();
    for (const x of t.patterns!) x.kind = 9;
    p = pack(t);
    expect(p.features.PATTERNS).toBe(false);
    expect(gpuGaps(t)).toEqual([]);
    expect(pack(GPU_CASES.plastics()).features.PATTERNS).toBe(false);
  });
});
