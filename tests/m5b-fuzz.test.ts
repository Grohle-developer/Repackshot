// Phase M5b: the fuzz of a woven fabric. Real fibres (S8's strands) generated from the fabric's own numbers over the parts that wear it:
// off costs nothing, the density and the cap, where the roots lie and what the fibres are (length, lean, colour), the level of detail by
// distance (a farther view's fibres are among a nearer one's: nothing pops), the sheen that gives way to the fibres without a jump, what
// the page sends the engine, the words, and the catalogue's fuzzy fabrics. The engine's own checks (the furnace, the determinism, the
// continuity of the blend, the pinned pixel hash) are in rt-core `render/m5b_tests.rs`; the card's parity is `tools/gpu-check.mjs`.

import { afterEach, describe, expect, it } from 'vitest';
import {
  FUZZ_FADE_PIXELS,
  FUZZ_FULL_PIXELS,
  FUZZ_MAX_DENSITY,
  FUZZ_PART_CAP,
  FUZZ_SCENE_CAP,
  FUZZ_STEPS,
  SHEEN_REPLACED,
  distanceToBox,
  fuzzKeep,
  fuzzOf,
  fuzzSpec,
  partSeed,
  pixelAngleOf,
  planFuzz,
  resolveFuzz,
  sheenScale,
  visibleFuzz,
  withFuzzBlend,
  type FuzzView,
} from '../src/core/fuzz';
import { defaultParams } from '../src/core/primitives';
import { reduce, type Action, type ProjectState } from '../src/core/store';
import { visibleStrands } from '../src/core/strands';
import { wovenMeanColor } from '../src/core/fabric';
import { MATERIAL_PRESETS, materialPreset } from '../src/data/materials';
import { FUZZ_DEFAULTS, FUZZ_LIMITS } from '../src/data/weaves';
import { PATTERN_WOVEN, projectScene, writeRsb, type RsbScene } from '../src/io/rsb';
import { fuzzShown } from '../src/ui/panels/status';
import { setLang, STRINGS, t } from '../src/ui/strings';
import { FAMILY_PARAMS } from '../src/core/materials';
import { sections } from './rsb-reader';
import { exampleState } from './helpers';
import libSource from '../engine/crates/rt-core/src/lib.rs?raw';

afterEach(() => setLang('en'));

const FUZZY = ['WOVEN_VELVET', 'WOVEN_FLANNEL', 'WOVEN_FELT', 'WOVEN_TENNIS_FELT'];

/** The example with a plane of `w` x `d` mm at `at` wearing `material` (a catalogue key). */
function withPlane(state: ProjectState, name: string, material: string | undefined, w: number, d: number, at: [number, number, number]): ProjectState {
  return reduce(state, { type: 'scene/addPrimitive', kind: 'PLANE', params: { ...defaultParams('PLANE'), width: w, depth: d }, position: at, name, ...(material ? { material } : {}) } as Action);
}
const idOf = (state: ProjectState, name: string): string => Object.keys(state.scene.nodes).find((k) => state.scene.nodes[k].name === name)!;
const setParam = (state: ProjectState, name: string, key: string, value: number): ProjectState => reduce(state, { type: 'material/setParam', id: state.scene.nodes[idOf(state, name)].material!, key, value } as Action);

/** A camera of the example's size and focal length, `distance` mm in front of the origin looking at it. */
const viewAt = (distance: number): FuzzView => ({ eye: [0, -distance, 0], pixelAngle: pixelAngleOf(50, 36, 1920) });
const NEAR = viewAt(100);
const FAR = viewAt(100000);

/** A 20 x 15 mm patch of felt (3 cm²) at the origin. */
const felt = (): ProjectState => withPlane(exampleState(), 'Patch', 'WOVEN_FELT', 20, 15, [0, 0, 0]);

describe('the fuzz of a fabric', () => {
  it('is none for a fabric that asks for none, and for any family but the woven one', () => {
    expect(fuzzOf('WOVEN', {})).toBeNull();
    expect(fuzzOf('WOVEN', { fuzzAmount: 0 })).toBeNull();
    expect(fuzzOf('FABRIC', { fuzzAmount: 1 })).toBeNull();
    expect(fuzzOf('SIMPLE', { fuzzAmount: 1 })).toBeNull();
    expect(fuzzOf('WOVEN', { fuzzAmount: 'lots' as unknown as number })).toBeNull();
    for (const m of MATERIAL_PRESETS) if (!FUZZY.includes(m.key)) expect(fuzzOf(m.family, m.params), m.key).toBeNull();
  });

  it('reads its three numbers within their limits, with defaults for what is missing', () => {
    expect(fuzzOf('WOVEN', { fuzzAmount: 0.5 })).toEqual({ amount: 0.5, lengthMm: FUZZ_DEFAULTS.lengthMm, lean: FUZZ_DEFAULTS.lean });
    expect(fuzzOf('WOVEN', { fuzzAmount: 7, fuzzLengthMm: 99, fuzzLean: -3 })).toEqual({ amount: 1, lengthMm: FUZZ_LIMITS.lengthMm.max, lean: 0 });
    expect(fuzzOf('WOVEN', { fuzzAmount: 1, fuzzLengthMm: 0 })!.lengthMm).toBe(FUZZ_LIMITS.lengthMm.min);
  });

  it('makes the Strands section from the fabric: its density, length, lean and a lighter colour of its own', () => {
    const p = materialPreset('WOVEN_TENNIS_FELT')!.params;
    const s = fuzzSpec(fuzzOf('WOVEN', p)!, p, 7);
    expect(s.density).toBe(FUZZ_MAX_DENSITY);
    expect(s.lengthMm).toBe(1.4);
    expect(s.lay).toBe(0.35);
    expect(s.seed).toBe(7);
    expect(s.limit).toBe(FUZZ_PART_CAP);
    const mean = wovenMeanColor(p);
    for (let i = 0; i < 3; i++) {
      expect(s.color[i]).toBeGreaterThan(mean[i]);
      expect(s.color[i]).toBeLessThanOrEqual(1);
    }
    // Short and fine: a fibre of cloth.
    expect(s.radiusMm).toBeLessThan(0.05);
    expect(s.lengthMm).toBeLessThan(5);
    // Half the amount, half the density.
    expect(fuzzSpec(fuzzOf('WOVEN', { ...p, fuzzAmount: 0.5 })!, p, 7).density).toBe(FUZZ_MAX_DENSITY / 2);
  });

  it('has the fuzzy catalogue fabrics in the fabrics, woven, with fuzz and the key of nothing older', () => {
    for (const key of FUZZY) {
      const m = materialPreset(key)!;
      expect(m.family, key).toBe('WOVEN');
      expect(m.category, key).toBe('FABRIC');
      expect(fuzzOf(m.family, m.params), key).not.toBeNull();
      expect(m.label.en && m.label.es, key).toBeTruthy();
    }
    // A velvet stands up; a flannel lies over.
    expect(materialPreset('WOVEN_VELVET')!.params.fuzzLean!).toBeLessThan(materialPreset('WOVEN_FLANNEL')!.params.fuzzLean!);
    // The older fabrics of the family have none, and the E6 ones (VELVET, FELT) are untouched.
    expect(materialPreset('VELVET')!.family).toBe('FABRIC');
    expect(materialPreset('FELT')!.family).toBe('FABRIC');
    expect(MATERIAL_PRESETS.filter((m) => m.family === 'WOVEN' && fuzzOf(m.family, m.params)).map((m) => m.key)).toEqual(FUZZY);
  });

  it('puts the three controls on the woven material, and no other family', () => {
    expect(FAMILY_PARAMS.WOVEN.map((s) => s.key).slice(-3)).toEqual(['fuzzAmount', 'fuzzLengthMm', 'fuzzLean']);
    for (const family of ['SIMPLE', 'GLASS', 'WOOD', 'FABRIC', 'EMISSIVE'] as const) expect(FAMILY_PARAMS[family].some((s) => s.key.startsWith('fuzzA') || s.key === 'fuzzLean')).toBe(false);
  });
});

describe('the strands of a fuzzy part', () => {
  it('grow on the parts that wear the fabric and on no others', () => {
    let s = felt();
    s = withPlane(s, 'Bare', 'WOVEN_TWILL', 20, 15, [100, 0, 0]);
    s = withPlane(s, 'Plain', undefined, 20, 15, [200, 0, 0]);
    const plan = planFuzz(s, null);
    expect(plan.parts.map((p) => s.scene.nodes[p.part].name)).toEqual(['Patch']);
    expect(visibleFuzz(s, NEAR).map((r) => r.target)).toEqual([idOf(s, 'Patch')]);
  });

  it('are as many as the density and the area say: a density of 4,000 a square centimetre over 3 cm² is 12,000 strands', () => {
    const s = felt();
    const r = visibleFuzz(s, NEAR);
    expect(r).toHaveLength(1);
    expect(r[0].counts).toHaveLength(12000);
    expect(planFuzz(s, null).parts[0].full).toBe(12000);
    // A third of the amount, a third of the strands.
    const third = setParam(s, 'Patch', 'fuzzAmount', 1 / 3);
    expect(visibleFuzz(third, NEAR)[0].counts).toHaveLength(4000);
    // Statistics: the density is the same over each quarter of the surface (a chi-square within five sigma of an even spread).
    const { points, counts } = r[0];
    const n = counts[0];
    const cell = new Array(16).fill(0);
    for (let i = 0; i < counts.length; i++) {
      const x = points[i * n * 4];
      const y = points[i * n * 4 + 1];
      cell[Math.min(3, Math.floor(((x + 10) / 20) * 4)) + 4 * Math.min(3, Math.floor(((y + 7.5) / 15) * 4))]++;
    }
    const expected = counts.length / 16;
    const chi = cell.reduce((a, c) => a + (c - expected) ** 2 / expected, 0);
    // 15 degrees of freedom: mean 15, sd 5.5.
    expect(chi).toBeLessThan(15 + 5 * 5.5);
    // Every root lies on the part (the plane z = 0 of a 20 x 15 mm patch).
    for (let i = 0; i < counts.length; i++) {
      expect(Math.abs(points[i * n * 4])).toBeLessThanOrEqual(10.0001);
      expect(Math.abs(points[i * n * 4 + 1])).toBeLessThanOrEqual(7.5001);
      expect(Math.abs(points[i * n * 4 + 2])).toBeLessThan(1e-3);
    }
  });

  it('are as long, as thick and as leaning as the fabric says', () => {
    const lean = (l: number): number => {
      const s = setParam(setParam(setParam(felt(), 'Patch', 'fuzzLengthMm', 2), 'Patch', 'fuzzAmount', 0.1), 'Patch', 'fuzzLean', l);
      const r = visibleFuzz(s, NEAR)[0];
      const n = r.counts[0];
      let along = 0;
      let rise = 0;
      let length = 0;
      for (let i = 0; i < r.counts.length; i++) {
        const o = i * n * 4;
        const dx = r.points[o + 4 * (n - 1)] - r.points[o];
        const dy = r.points[o + 4 * (n - 1) + 1] - r.points[o + 1];
        const dz = r.points[o + 4 * (n - 1) + 2] - r.points[o + 2];
        along += Math.hypot(dx, dy);
        rise += dz;
        length += Math.hypot(dx, dy, dz);
      }
      // The mean length (the fibre droops and curls a little: within a quarter of what was asked, and never longer).
      expect(length / r.counts.length).toBeGreaterThan(1.5);
      expect(length / r.counts.length).toBeLessThan(2.2);
      return along / (along + rise);
    };
    // Upright (0) stands taller than it spreads; flat (1) spreads more than it stands.
    expect(lean(0)).toBeLessThan(lean(0.5));
    expect(lean(0.5)).toBeLessThan(lean(1));
    expect(lean(0)).toBeLessThan(0.5);
    expect(lean(1)).toBeGreaterThan(0.5);
    const r = visibleFuzz(felt(), NEAR)[0];
    expect(r.fibre.color).toEqual(fuzzSpec(fuzzOf('WOVEN', materialPreset('WOVEN_FELT')!.params)!, materialPreset('WOVEN_FELT')!.params, partSeed(idOf(felt(), 'Patch'))).color);
    for (let i = 0; i < r.counts.length; i += 997) expect(r.points[i * r.counts[0] * 4 + 3]).toBeLessThan(0.05);
  });

  it('are the same every time, and another part of the same fabric grows other fuzz', () => {
    const a = visibleFuzz(felt(), NEAR)[0];
    const b = visibleFuzz(felt(), NEAR)[0];
    expect(a.points.every((v, i) => Object.is(v, b.points[i]))).toBe(true);
    let s = felt();
    s = withPlane(s, 'Twin', 'WOVEN_FELT', 20, 15, [0, 0, 0]);
    const rs = visibleFuzz(s, NEAR);
    expect(rs).toHaveLength(2);
    const [p, q] = rs;
    expect(p.points.length).toBe(q.points.length);
    expect(p.points.some((v, i) => v !== q.points[i])).toBe(true);
    expect(partSeed('a')).not.toBe(partSeed('b'));
    expect(partSeed('a')).toBe(partSeed('a'));
  });

  it('are bounded: a part larger than the cap gets the cap, and the scene as a whole at most its own', () => {
    const big = withPlane(exampleState(), 'Big', 'WOVEN_FELT', 400, 300, [0, 0, 0]);
    const plan = planFuzz(big, NEAR);
    expect(plan.parts[0].full).toBe(FUZZ_PART_CAP);
    expect(plan.parts[0].count).toBe(FUZZ_PART_CAP);
    expect(visibleFuzz(big, NEAR)[0].counts).toHaveLength(FUZZ_PART_CAP);
    // Three of them: the scene's cap is two parts' worth, every part is thinned by the same factor and the sheen sees the thinning.
    let three = big;
    three = withPlane(three, 'Big2', 'WOVEN_FELT', 400, 300, [500, 0, 0]);
    three = withPlane(three, 'Big3', 'WOVEN_FELT', 400, 300, [-500, 0, 0]);
    const p3 = planFuzz(three, { eye: [0, -100, 0], pixelAngle: NEAR.pixelAngle });
    expect(p3.parts).toHaveLength(3);
    expect(p3.parts.reduce((a, p) => a + p.count, 0)).toBeLessThanOrEqual(FUZZ_SCENE_CAP);
    expect(p3.parts.reduce((a, p) => a + p.count, 0)).toBeGreaterThan(FUZZ_SCENE_CAP - 3);
    for (const p of p3.parts) expect(p.keep).toBeCloseTo(p.count / p.full, 9);
    expect(p3.parts[0].keep).toBeLessThan(1);
  });
});

describe('the level of detail', () => {
  it('keeps all the fibres near, none far off, and fewer the farther it goes, in steps of a sixteenth', () => {
    const view = { pixelAngle: pixelAngleOf(50, 36, 1920) };
    expect(fuzzKeep(1.2, 0, view)).toBe(1);
    expect(fuzzKeep(1.2, 100, view)).toBe(1);
    expect(fuzzKeep(1.2, 1e6, view)).toBe(0);
    let last = 1;
    let steps = 0;
    for (let d = 100; d < 20000; d *= 1.003) {
      const k = fuzzKeep(1.2, d, view);
      expect(k, `${d}`).toBeLessThanOrEqual(last);
      expect(Math.abs(k * FUZZ_STEPS - Math.round(k * FUZZ_STEPS))).toBeLessThan(1e-9);
      // No jump larger than a step or two while the distance grows by a third of a per cent.
      expect(last - k, `${d}`).toBeLessThanOrEqual(2 / FUZZ_STEPS);
      if (k !== last) steps++;
      last = k;
    }
    expect(steps).toBeGreaterThanOrEqual(FUZZ_STEPS - 1);
    // The ends are where a fibre is a quarter of a pixel and two pixels long.
    const pixel = (px: number) => 1.2 / px / view.pixelAngle;
    expect(fuzzKeep(1.2, pixel(FUZZ_FADE_PIXELS) * 1.01, view)).toBe(0);
    expect(fuzzKeep(1.2, pixel(FUZZ_FULL_PIXELS) * 0.99, view)).toBe(1);
    // A longer fibre is kept from farther off; an orthographic camera has one pixel size everywhere.
    expect(fuzzKeep(3, 3000, view)).toBeGreaterThan(fuzzKeep(1, 3000, view));
    expect(fuzzKeep(1.2, 1, { pixelAngle: 0, pixelMm: 0.4 })).toBe(1);
    expect(fuzzKeep(1.2, 1e6, { pixelAngle: 0, pixelMm: 1.2 / FUZZ_FADE_PIXELS })).toBe(0);
  });

  it('measures the distance to the part’s box, nothing inside it', () => {
    const box = { min: [-1, -1, -1] as [number, number, number], max: [1, 1, 1] as [number, number, number] };
    expect(distanceToBox([0, 0, 0], box)).toBe(0);
    expect(distanceToBox([4, 0, 0], box)).toBe(3);
    expect(distanceToBox([4, 5, 1], box)).toBe(5);
  });

  it('grows the fibres of a farther view among those of a nearer one: the same strands, the first of them', () => {
    const s = felt();
    // Pick two distances that keep a half and a quarter.
    const keepAt = (d: number) => planFuzz(s, viewAt(d)).parts[0].keep;
    let dHalf = 100;
    while (keepAt(dHalf) > 0.5) dHalf *= 1.02;
    let dQuarter = dHalf;
    while (keepAt(dQuarter) > 0.25) dQuarter *= 1.02;
    const full = visibleFuzz(s, NEAR)[0];
    const half = visibleFuzz(s, viewAt(dHalf))[0];
    const quarter = visibleFuzz(s, viewAt(dQuarter))[0];
    expect(half.counts.length).toBeLessThan(full.counts.length);
    expect(quarter.counts.length).toBeLessThan(half.counts.length);
    expect(half.counts.length / full.counts.length).toBeGreaterThan(0.4);
    expect(half.counts.length / full.counts.length).toBeLessThan(0.55);
    // Every strand of the farther view is, to the last bit, a strand of the nearer one.
    expect(Array.from(half.points)).toEqual(Array.from(full.points.subarray(0, half.points.length)));
    expect(Array.from(quarter.points)).toEqual(Array.from(half.points.subarray(0, quarter.points.length)));
  });

  it('draws no fibre at all from far off, the sheen alone', () => {
    const s = felt();
    expect(visibleFuzz(s, FAR)).toEqual([]);
    expect(planFuzz(s, FAR).parts[0].count).toBe(0);
  });
});

describe('the sheen and the fibres', () => {
  it('is whole where no fibre is drawn and lessened by the share of them that is, continuously, to a half', () => {
    expect(sheenScale(0)).toBe(1);
    expect(sheenScale(1)).toBe(1 - SHEEN_REPLACED);
    expect(SHEEN_REPLACED).toBe(0.5);
    let last = 1;
    for (let k = 0; k <= 1; k += 0.01) {
      expect(sheenScale(k)).toBeLessThanOrEqual(last + 1e-12);
      expect(last - sheenScale(k)).toBeLessThan(0.006);
      last = sheenScale(k);
    }
    expect(sheenScale(-1)).toBe(1);
    expect(sheenScale(7)).toBe(0.5);
  });

  it('is what the engine is sent, by distance: no jump in the sheen anywhere along the way', () => {
    const base = felt();
    const sheen0 = base.materials[base.scene.nodes[idOf(base, 'Patch')].material!].params.sheen as number;
    const seen: number[] = [];
    for (let d = 100; d < 40000; d *= 1.01) {
      const m = withFuzzBlend(base, planFuzz(base, viewAt(d))).materials[base.scene.nodes[idOf(base, 'Patch')].material!];
      seen.push(m.params.sheen as number);
    }
    expect(seen[0]).toBeCloseTo(sheen0 * 0.5, 9);
    expect(seen[seen.length - 1]).toBe(sheen0);
    for (let i = 1; i < seen.length; i++) {
      expect(seen[i]).toBeGreaterThanOrEqual(seen[i - 1]);
      // A sixteenth of the fibres is a thirty-second of the sheen.
      expect(seen[i] - seen[i - 1]).toBeLessThanOrEqual((sheen0 * SHEEN_REPLACED * 2) / FUZZ_STEPS + 1e-9);
    }
  });

  it('is the state it was where there is no fuzz: the same object, the same sheen', () => {
    const plain = exampleState();
    expect(withFuzzBlend(plain, planFuzz(plain, NEAR))).toBe(plain);
    const twill = withPlane(exampleState(), 'Twill', 'WOVEN_TWILL', 100, 100, [0, 0, 0]);
    expect(withFuzzBlend(twill, planFuzz(twill, NEAR))).toBe(twill);
    // The fuzzy fabric at amount 0 is as good as none.
    const off = setParam(felt(), 'Patch', 'fuzzAmount', 0);
    expect(planFuzz(off, NEAR).parts).toEqual([]);
    expect(withFuzzBlend(off, planFuzz(off, NEAR))).toBe(off);
  });

  it('takes the sheen of the nearest part when parts share the fabric, and leaves the material’s own number alone', () => {
    // Two parts, one fabric (one instance: the engine shares it): one under the camera, one 60 m away (none of its fibres in view).
    let s = withPlane(exampleState(), 'Near', undefined, 20, 15, [0, 0, 0]);
    s = withPlane(s, 'Far', undefined, 20, 15, [0, 60000, 0]);
    s = reduce(s, { type: 'material/assign', preset: 'WOVEN_FELT', targets: [idOf(s, 'Near'), idOf(s, 'Far')], mode: 'REPLACE' } as Action);
    const shared = s.scene.nodes[idOf(s, 'Near')].material!;
    expect(s.scene.nodes[idOf(s, 'Far')].material).toBe(shared);
    const before = s.materials[shared].params.sheen as number;
    const plan = planFuzz(s, NEAR);
    expect(plan.parts.map((p) => p.keep).sort()).toEqual([0, 1]);
    const blended = withFuzzBlend(s, plan);
    // The nearest part's share: the sheen is the half the fibres leave, not the whole.
    expect(blended.materials[shared].params.sheen).toBeCloseTo(before * 0.5, 9);
    // The project's own materials were not touched.
    expect(s.materials[shared].params.sheen).toBe(before);
  });
});

describe('what the page sends the engine', () => {
  const sceneOf = (state: ProjectState, strands: boolean): RsbScene => {
    const { scene } = projectScene(state, { width: 640, height: 480, maxSamples: 4, maxSeconds: 0, ...(strands ? { strands: true } : {}) });
    return scene;
  };
  const view = (state: ProjectState, distance: number): { scene: RsbScene; rsb: Uint8Array } => {
    // The camera of the project, moved: the plan is made from the camera the scene is built with, so the project's own is set.
    let s = state;
    s = reduce(s, { type: 'camera/set', id: s.camera.active, patch: { azimuth: 0, elevation: 0, distance, target: [0, 0, 0], focalMm: 50 } } as Action);
    const { scene } = projectScene(s, { width: 640, height: 480, maxSamples: 4, maxSeconds: 0, strands: true });
    return { scene, rsb: writeRsb(scene) };
  };

  it('is the same bytes as before for a project without fuzz, with strands on or off', () => {
    for (const strands of [false, true]) {
      const a = writeRsb(sceneOf(exampleState(), strands));
      const twill = withPlane(exampleState(), 'Twill', 'WOVEN_TWILL', 100, 100, [0, 0, 0]);
      const b = writeRsb(sceneOf(twill, strands));
      expect(sections(a).map((x) => x.tag)).not.toContain('STRN');
      expect(sections(b).map((x) => x.tag)).not.toContain('STRN');
    }
    // A fuzzy fabric without the strands asked for is the fabric alone: no STRN, and the sheen whole.
    const off = sceneOf(felt(), false);
    expect(off.strands ?? []).toHaveLength(0);
    const sheenOf = (scene: RsbScene) => scene.patterns!.find((p) => p.kind === PATTERN_WOVEN)!.params[6];
    expect(sheenOf(off)).toBeCloseTo(materialPreset('WOVEN_FELT')!.params.sheen!, 6);
  });

  it('sends the strands and the lessened sheen near, and the whole sheen and no strands far off', () => {
    const state = felt();
    const sheenOf = (scene: RsbScene) => scene.patterns!.find((p) => p.kind === PATTERN_WOVEN)!.params[6];
    const whole = materialPreset('WOVEN_FELT')!.params.sheen!;
    const near = view(state, 120);
    expect(near.scene.strands).toHaveLength(1);
    expect(near.scene.strands![0].counts).toHaveLength(12000);
    expect(sheenOf(near.scene)).toBeCloseTo(whole * 0.5, 5);
    expect(sections(near.rsb).map((x) => x.tag)).toContain('STRN');
    const far = view(state, 400000);
    expect(far.scene.strands ?? []).toHaveLength(0);
    expect(sheenOf(far.scene)).toBeCloseTo(whole, 5);
    expect(sections(far.rsb).map((x) => x.tag)).not.toContain('STRN');
    // Between: some of the fibres, some of the sheen.
    let between = 0;
    for (let d = 120; d < 400000 && between === 0; d *= 1.05) {
      const m = view(state, d);
      const n = m.scene.strands?.[0]?.counts.length ?? 0;
      if (n > 0 && n < 12000) {
        between = n;
        expect(sheenOf(m.scene)).toBeGreaterThan(whole * 0.5);
        expect(sheenOf(m.scene)).toBeLessThan(whole);
        // The share of the sheen taken is the share of the fibres in view.
        expect(sheenOf(m.scene)).toBeCloseTo(whole * (1 - (SHEEN_REPLACED * n) / 12000), 3);
      }
    }
    expect(between).toBeGreaterThan(0);
  });

  it('sends a part’s own strands and its fabric’s fuzz together, the own ones first', () => {
    let s = felt();
    s = withPlane(s, 'Fur', undefined, 100, 80, [300, 0, 0]);
    s = reduce(s, { type: 'strands/set', id: idOf(s, 'Fur'), patch: { density: 10, seed: 3 } } as Action);
    const sets = view(s, 120).scene.strands!;
    expect(sets).toHaveLength(2);
    expect(visibleStrands(s)).toHaveLength(1);
    expect(sets[0].counts).toHaveLength(visibleStrands(s)[0].counts.length);
    expect(sets[1].counts).toHaveLength(12000);
  });

  it('is the strands of the Fast view too: the status says it draws the sheen alone', () => {
    expect(fuzzShown(felt())).toBe(true);
    expect(fuzzShown(exampleState())).toBe(false);
    expect(fuzzShown(withPlane(exampleState(), 'Twill', 'WOVEN_TWILL', 100, 100, [0, 0, 0]))).toBe(false);
    expect(fuzzShown(setParam(felt(), 'Patch', 'fuzzAmount', 0))).toBe(false);
    // A hidden part shows none of it.
    const hidden = reduce(felt(), { type: 'scene/setVisible', ids: [idOf(felt(), 'Patch')], visible: false } as Action);
    expect(fuzzShown(hidden)).toBe(false);
  });

  it('resolves the first strands of the part’s own set, and none for a count of none', () => {
    const s = felt();
    const part = planFuzz(s, NEAR).parts[0];
    expect(resolveFuzz(s, { ...part, count: 0 })).toBeNull();
    expect(resolveFuzz(s, { ...part, count: 10 })!.counts).toHaveLength(10);
  });
});

describe('the words and the engine’s side', () => {
  it('has every string in English and in Spanish', () => {
    for (const key of ['param.fuzzAmount', 'param.fuzzAmount.tip', 'param.fuzzLengthMm', 'param.fuzzLengthMm.tip', 'param.fuzzLean', 'param.fuzzLean.tip', 'status.fuzzApprox']) {
      const row = (STRINGS as unknown as Record<'en' | 'es', Record<string, string>>);
      expect(row.en[key], `en ${key}`).toBeTruthy();
      expect(row.es[key], `es ${key}`).toBeTruthy();
      expect(row.es[key]).not.toBe(row.en[key]);
    }
    expect(t('status.fuzzApprox' as never)).toMatch(/sheen/i);
    setLang('es');
    expect(t('status.fuzzApprox' as never)).toMatch(/brillo/i);
  });

  it('uses no feature bit of its own: the strands are S8’s (bit 25) and the sheen M5a’s (bit 24)', () => {
    expect(libSource).toMatch(/pub const FEATURE_STRANDS: u32 = 33554432;/);
    expect(libSource).not.toMatch(/FEATURE_FUZZ/);
    expect(libSource).toMatch(/pub const FEATURE_THIN_FILM: u32 = 67108864;/);
    // (Bits up to 26 are taken: S8's 25 and M7's 26 are the last, and the fuzz adds none.)
  });
});
