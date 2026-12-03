// E7: visible wear. The wear of a material is a graph over it (core/wear-graph.ts) that goes where every node
// material goes: a program for the engine. Here: what each of the eight types does to the material point by point
// (the reference interpreter; the curvature the engine measures is 0 in it), that a wear that does nothing changes no
// byte of the scene, the variation per part, the sizes in part sizes, and the wear of files from before it was drawn.

import { describe, expect, it } from 'vitest';
import { instanceFromPreset, type MaterialInstance } from '../src/core/materials';
import { ProgramRunner } from '../src/core/material-interp';
import { minimalGraph } from '../src/core/material-graph';
import { readOutputs } from '../src/core/material-preview';
import { compileGraph, WORDS, type Program } from '../src/core/material-program';
import { reduce } from '../src/core/store';
import { NEW_WEAR_AMOUNT, newWear, settleWear, wearDefaults } from '../src/core/wear';
import { buildWearGraph, drawnGraph, WEAR_LOOK, WEAR_ORDER, wearActive, wearAmounts, wearGraph, wearVariant } from '../src/core/wear-graph';
import { MATERIAL_PRESETS } from '../src/data/materials';
import type { WearProps, WearType } from '../src/data/types';
import { WEAR_FAMILY_TYPES } from '../src/data/wear';
import { parseProject, serializeProject } from '../src/io/project';
import { projectScene, writeRsb } from '../src/io/rsb';
import { cellMaterial, wearCell } from './wear-scene';

const NONE: Record<WearType, number> = { edges: 0, scratches: 0, smudges: 0, dust: 0, dirt: 0, patina: 0, roughVar: 0, dents: 0 };

/** A library material with only the wear given (the master at 1 unless said). */
function worn(preset: string, wear: Partial<WearProps>, partMm = 200): MaterialInstance {
  const m = instanceFromPreset('m', preset, partMm)!;
  return { ...m, wear: { ...m.wear, ...NONE, amount: 1, colorVar: 0, ...wear } };
}

function programOf(m: MaterialInstance, variant = 0): Program {
  const g = buildWearGraph(m, variant);
  expect(g, 'the wear draws something').not.toBeNull();
  const { program, error } = compileGraph(g!);
  expect(error).toBeNull();
  return program!;
}

type Out = { baseColor: number[]; roughness: number; metallic: number; coat: number; coatRoughness: number; transmission: number; normal: number[] };

/** The material at `count` points spread over a part of `sizeMm`, all facing `n`. */
function sample(p: Program, n: readonly [number, number, number] = [1, 0, 0], count = 2000, sizeMm = 200): Out[] {
  const run = new ProgramRunner(p);
  const t: [number, number, number] = Math.abs(n[2]) > 0.9 ? [1, 0, 0] : [0, 0, 1];
  const b: [number, number, number] = [n[1] * t[2] - n[2] * t[1], n[2] * t[0] - n[0] * t[2], n[0] * t[1] - n[1] * t[0]];
  const out: Out[] = [];
  for (let i = 0; i < count; i++) {
    // A low-discrepancy spread, the same every run.
    const P = [((i * 0.754877666) % 1) * sizeMm - sizeMm / 2, ((i * 0.569840291) % 1) * sizeMm - sizeMm / 2, ((i * 0.362437104) % 1) * sizeMm];
    run.setPoint({ P, N: [...n], UV0: [0, 0, 0], UV1: [0, 0, 0], I: [...n], T: t, B: b, dUVdT: [0, 0, 0], dUVdB: [0, 0, 0] });
    run.run();
    out.push(readOutputs(run, p) as unknown as Out);
  }
  return out;
}

const mean = (a: number[]) => a.reduce((x, y) => x + y, 0) / a.length;
const share = <T>(a: T[], f: (x: T) => boolean) => a.filter(f).length / a.length;
const far = (c: number[], from: readonly number[]) => Math.max(Math.abs(c[0] - from[0]), Math.abs(c[1] - from[1]), Math.abs(c[2] - from[2]));

describe('what a wear amounts to', () => {
  it('each type is its own amount times the master, and a family has only its own types', () => {
    const m = worn('COPPER', { amount: 0.5, edges: 0.8, patina: 2, dust: -1 });
    const a = wearAmounts(m);
    expect(a.edges).toBeCloseTo(0.4, 9);
    expect(a.patina).toBe(0.5);
    expect(a.dust).toBe(0);
    expect(wearActive(m)).toBe(true);
    // A cloth has no edges to wear and no scratches; a glass does not dent; an emitter takes none.
    const all: Partial<WearProps> = { edges: 1, scratches: 1, smudges: 1, dust: 1, dirt: 1, patina: 1, roughVar: 1, dents: 1 };
    for (const [preset, family] of [
      ['DENIM', 'FABRIC'],
      ['GLASS_CLEAR', 'GLASS'],
      ['OAK', 'WOOD'],
      ['LED_WARM', 'EMISSIVE'],
    ] as const) {
      const got = wearAmounts(worn(preset, all));
      for (const t of WEAR_ORDER) expect(got[t], `${preset} ${t}`).toBe(WEAR_FAMILY_TYPES[family].has(t) ? 1 : 0);
    }
    expect(wearActive(worn('LED_WARM', all))).toBe(false);
    expect(buildWearGraph(worn('LED_WARM', all))).toBeNull();
  });

  it('with the master at 0, or every type at 0, there is no wear at all', () => {
    expect(buildWearGraph(worn('COPPER', { amount: 0, edges: 1, patina: 1 }))).toBeNull();
    expect(buildWearGraph(worn('COPPER', {}))).toBeNull();
    const m = worn('COPPER', {});
    expect(drawnGraph(m)).toBeNull();
    // A material of nodes without wear draws through its own graph.
    const nodes = { ...m, graph: minimalGraph(m) };
    expect(drawnGraph(nodes)).toBe(nodes.graph);
  });
});

describe('a new material is clean', () => {
  it('comes out with the mix of its category and the master at 0', () => {
    expect(NEW_WEAR_AMOUNT).toBe(0);
    for (const p of MATERIAL_PRESETS) {
      const m = instanceFromPreset('m', p.key, 200)!;
      expect(m.wear.amount, p.key).toBe(0);
      expect(m.wear.drawn, p.key).toBe(true);
      expect(wearActive(m), p.key).toBe(false);
      // What it would wear is still its own: raising the master brings it in.
      const d = wearDefaults(p.key, 0.2)!;
      expect({ ...m.wear, amount: d.amount, drawn: undefined, around: undefined }, p.key).toEqual({ ...d, drawn: undefined });
    }
    expect(newWear('NOPE')).toBeNull();
    expect(wearActive({ ...instanceFromPreset('m', 'COPPER', 200)!, wear: { ...newWear('COPPER')!, amount: 0.35 } })).toBe(true);
  });

  it('and its scene is, byte for byte, the scene of a material without any wear', () => {
    const clean = wearCell('COPPER', 'CLEAN');
    const id = cellMaterial(clean);
    expect(clean.materials[id].wear.amount).toBe(0);
    expect(clean.materials[id].wear.edges).toBeGreaterThan(0);
    const bare = reduce(clean, { type: 'material/setWear', id, patch: { ...NONE, seed: 77, scale: 3 } });
    const view = { width: 64, height: 64, maxSamples: 4, maxSeconds: 0, textures: true, programs: true };
    const a = projectScene(clean, view).scene;
    expect(a.programs ?? []).toEqual([]);
    expect(a.materials).toHaveLength(1);
    expect([...writeRsb(a)]).toEqual([...writeRsb(projectScene(bare, view).scene)]);
  });
});

describe('the wear in the scene', () => {
  const view = { width: 64, height: 64, maxSamples: 4, maxSeconds: 0, textures: true, programs: true };

  it('is a program of the material, one for each variant its parts fall in', () => {
    const s = wearCell('COPPER', 'WORKSHOP');
    const id = cellMaterial(s);
    const m = s.materials[id];
    const variants = new Set(['base', 'post', 'ball'].map((p) => wearVariant(m, Object.values(s.scene.nodes).find((n) => n.name === p)!.id)));
    const scene = projectScene(s, view).scene;
    // The material itself (variant 0, the base of the copies) and a copy for every other variant.
    expect(scene.materials).toHaveLength(1 + [...variants].filter((v) => v !== 0).length);
    expect(scene.programs).toHaveLength(scene.materials.length);
    expect(new Set(scene.programs!.map((p) => p.bytes.join(','))).size).toBe(scene.programs!.length);
    // The copies are the same material: its kind and its means.
    for (const mat of scene.materials) expect({ ...mat, textures: undefined }).toEqual({ ...scene.materials[0], textures: undefined });
    expect(new Set(scene.instances!.map((i) => i.materialId)).size).toBe(variants.size);

    // Without "Vary per part" the three parts wear one material.
    const same = reduce(s, { type: 'material/setWear', id, patch: { perObject: false } });
    const one = projectScene(same, view).scene;
    expect(one.materials).toHaveLength(1);
    expect(one.programs).toHaveLength(1);
    expect(new Set(one.instances!.map((i) => i.materialId)).size).toBe(1);
  });

  it('is not written for an engine that runs no programs: the material is what it was', () => {
    const s = wearCell('COPPER', 'WORKSHOP');
    const none = projectScene(s, { ...view, programs: false }).scene;
    expect(none.programs ?? []).toEqual([]);
    expect(none.materials).toHaveLength(1);
    expect([...writeRsb(none)]).toEqual([...writeRsb(projectScene(wearCell('COPPER', 'CLEAN'), { ...view, programs: false }).scene)]);
  });

  it('a worn wood draws its rings through its program, not twice', () => {
    const clean = projectScene(wearCell('OAK', 'CLEAN'), view).scene;
    expect(clean.patterns).toHaveLength(1);
    expect(clean.programs ?? []).toEqual([]);
    const s = projectScene(wearCell('OAK', 'SHOWROOM'), view).scene;
    expect(s.patterns ?? []).toEqual([]);
    expect(s.programs!.length).toBeGreaterThanOrEqual(1);
    // An engine that runs programs but not their pattern instructions keeps the wood's own pattern, without wear.
    const old = projectScene(wearCell('OAK', 'SHOWROOM'), { ...view, patternNodes: false }).scene;
    expect(old.patterns).toHaveLength(1);
    expect(old.programs ?? []).toEqual([]);
  });

  it('compiles for every material of the library with everything on, well inside the program’s limits', () => {
    const all: Partial<WearProps> = { edges: 0.7, scratches: 0.7, smudges: 0.7, dust: 0.7, dirt: 0.7, patina: 0.7, roughVar: 0.7, dents: 0.7, colorVar: 0.15 };
    let compiled = 0;
    for (const p of MATERIAL_PRESETS) {
      const m = worn(p.key, all);
      const g = buildWearGraph(m);
      if (p.family === 'EMISSIVE') {
        expect(g, p.key).toBeNull();
        continue;
      }
      const { program, error } = compileGraph(g!);
      expect(error, p.key).toBeNull();
      expect(program!.code.length / WORDS, p.key).toBeLessThan(400);
      expect(program!.nF, p.key).toBeLessThan(64);
      for (const o of sample(program!, [0, 0, 1], 60)) {
        expect(o.roughness, p.key).toBeGreaterThanOrEqual(0);
        expect(o.roughness, p.key).toBeLessThanOrEqual(1);
        for (const c of o.baseColor) expect(Number.isFinite(c) && c >= 0, p.key).toBe(true);
      }
      compiled++;
    }
    expect(compiled).toBeGreaterThan(60);
  });

  it('is made once per material and variant', () => {
    const m = worn('COPPER', { patina: 0.5 });
    expect(wearGraph(m)).toBe(wearGraph(m));
    expect(wearGraph(m, 3)).toBe(wearGraph(m, 3));
    expect(wearGraph(m, 3)).not.toBe(wearGraph(m));
    expect(drawnGraph(m)).toBe(wearGraph(m));
  });
});

describe('the eight types, point by point', () => {
  const copper = instanceFromPreset('m', 'COPPER', 200)!;
  const rgbOf = (c: unknown): number[] => (c as number[]).slice(0, 3);
  const base = { color: rgbOf(copper.params.baseColor), rough: copper.params.roughness as number };

  it('roughness variation moves the roughness about what it was, and nothing else', () => {
    const pts = sample(programOf(worn('COPPER', { roughVar: 1 })));
    expect(mean(pts.map((o) => o.roughness))).toBeCloseTo(base.rough, 1);
    expect(Math.max(...pts.map((o) => o.roughness)) - Math.min(...pts.map((o) => o.roughness))).toBeGreaterThan(0.15);
    for (const o of pts) expect(far(o.baseColor, base.color)).toBeLessThan(1e-6);
    // Half of it, half the spread.
    const half = sample(programOf(worn('COPPER', { roughVar: 0.5 })));
    const spread = (a: Out[]) => Math.max(...a.map((o) => o.roughness)) - Math.min(...a.map((o) => o.roughness));
    expect(spread(half) / spread(pts)).toBeCloseTo(0.5, 1);
  });

  it('patina covers more surface the more of it there is, with its colour, rough and no longer a metal', () => {
    const covered = (amount: number) => {
      const m = worn('COPPER', { patina: amount });
      const pts = sample(programOf(m));
      return { pts, share: share(pts, (o) => far(o.baseColor, base.color) > 0.05), colour: m.wear.patinaColor };
    };
    const little = covered(0.2);
    const some = covered(0.6);
    const lots = covered(1);
    expect(little.share).toBeLessThan(0.12);
    expect(some.share).toBeGreaterThan(little.share + 0.1);
    expect(lots.share).toBeGreaterThan(some.share + 0.1);
    expect(lots.share).toBeLessThan(0.95);
    // Where it has taken hold it is the patina: verdigris on copper, rough, dielectric.
    const full = lots.pts.filter((o) => o.metallic === 0);
    expect(full.length).toBeGreaterThan(100);
    for (const o of full) {
      expect(far(o.baseColor, rgbOf(lots.colour))).toBeLessThan(1e-4);
      expect(o.roughness).toBeCloseTo(WEAR_LOOK.patinaRough, 4);
    }
    // And where it has not, the copper is the copper.
    expect(share(lots.pts, (o) => far(o.baseColor, base.color) < 1e-6 && o.metallic === 1)).toBeGreaterThan(0.05);
  });

  it('scratches are thin strokes in patches: the groove’s colour, rougher, and a relief', () => {
    const m = worn('COPPER', { scratches: 1 });
    const p = programOf(m);
    expect(p.uses.bump).toBe(true);
    const pts = sample(p, [1, 0, 0], 6000);
    const hit = pts.filter((o) => far(o.baseColor, base.color) > 0.01);
    expect(hit.length / pts.length).toBeGreaterThan(0.005);
    expect(hit.length / pts.length).toBeLessThan(0.15);
    for (const o of hit) expect(o.roughness).toBeGreaterThan(base.rough);
    // The relief bends the normal somewhere, and leaves it alone on most of the part.
    expect(share(pts, (o) => Math.abs(o.normal[0] - 1) > 1e-4)).toBeGreaterThan(0.005);
    expect(share(pts, (o) => Math.abs(o.normal[0] - 1) < 1e-6)).toBeGreaterThan(0.7);
    // Without depth there is no relief at all.
    expect(programOf(worn('COPPER', { scratches: 1, scratchDepth: 0 })).uses.bump).toBe(false);
    // Fewer of them cover less.
    const few = sample(programOf(worn('COPPER', { scratches: 0.2 })), [1, 0, 0], 6000);
    expect(share(few, (o) => far(o.baseColor, base.color) > 0.01)).toBeLessThan(hit.length / pts.length);
  });

  it('smudges pull the gloss towards a greasy sheen from both sides, and leave the colour', () => {
    const mirror = sample(programOf(worn('CHROME', { smudges: 1 })));
    const chromeRough = instanceFromPreset('m', 'CHROME', 200)!.params.roughness as number;
    expect(chromeRough).toBeLessThan(0.1);
    expect(Math.max(...mirror.map((o) => o.roughness))).toBeGreaterThan(chromeRough + 0.1);
    expect(Math.max(...mirror.map((o) => o.roughness))).toBeLessThanOrEqual(WEAR_LOOK.smudgeRough + 1e-6);
    // Blotches: part of the mirror is still a mirror.
    expect(share(mirror, (o) => Math.abs(o.roughness - chromeRough) < 1e-6)).toBeGreaterThan(0.05);
    const matte = { ...worn('CHROME', { smudges: 1 }) };
    matte.params = { ...matte.params, roughness: 0.9 };
    const dull = sample(programOf(matte));
    expect(Math.min(...dull.map((o) => o.roughness))).toBeLessThan(0.8);
    expect(Math.min(...dull.map((o) => o.roughness))).toBeGreaterThanOrEqual(WEAR_LOOK.smudgeRough - 1e-6);
    const colour = rgbOf(instanceFromPreset('m', 'CHROME', 200)!.params.baseColor);
    for (const o of mirror) expect(far(o.baseColor, colour)).toBeLessThan(1e-6);
    // On a varnished part it is the varnish that takes the prints.
    const paint = sample(programOf(worn('CAR_PAINT', { smudges: 1 })));
    expect(Math.max(...paint.map((o) => o.coatRoughness))).toBeGreaterThan(0.1);
  });

  it('dust lies on what faces up, and on nothing else', () => {
    const m = worn('COPPER', { dust: 1 });
    const p = programOf(m);
    const up = sample(p, [0, 0, 1]);
    const side = sample(p, [1, 0, 0]);
    const down = sample(p, [0, 0, -1]);
    expect(share(up, (o) => far(o.baseColor, base.color) > 0.05)).toBeGreaterThan(0.4);
    for (const o of [...side, ...down]) {
      expect(far(o.baseColor, base.color)).toBeLessThan(1e-6);
      expect(o.metallic).toBe(1);
    }
    // Dust is not a metal, and it is matte.
    const thick = up.filter((o) => o.metallic < 0.1);
    expect(thick.length).toBeGreaterThan(50);
    for (const o of thick) expect(o.roughness).toBeGreaterThan(0.8);
    // A slope takes some: less than a top.
    const slope = sample(p, [0.8, 0, 0.6]);
    const dusted = (pts: Out[]) => mean(pts.map((o) => far(o.baseColor, base.color)));
    expect(dusted(slope)).toBeGreaterThan(0.02);
    expect(dusted(slope)).toBeLessThan(dusted(up) * 0.9);
    // Less dust, less of the top covered.
    const light = sample(programOf(worn('COPPER', { dust: 0.2 })), [0, 0, 1]);
    expect(share(light, (o) => far(o.baseColor, base.color) > 0.05)).toBeLessThan(0.25);
  });

  it('dents are relief alone', () => {
    const p = programOf(worn('COPPER', { dents: 1 }));
    expect(p.uses.bump).toBe(true);
    const pts = sample(p);
    expect(share(pts, (o) => Math.abs(o.normal[0] - 1) > 1e-5)).toBeGreaterThan(0.8);
    for (const o of pts) {
      expect(far(o.baseColor, base.color)).toBeLessThan(1e-6);
      expect(o.roughness).toBeCloseTo(base.rough, 6);
      // A dent, not a crease: the normal stays near the surface's.
      expect(o.normal[0]).toBeGreaterThan(0.9);
    }
    expect(buildWearGraph(worn('COPPER', { dents: 1, relief: 0 }))).not.toBeNull();
    expect(programOf(worn('COPPER', { dents: 1, relief: 0 })).uses.bump).toBe(false);
  });

  it('worn edges and dirt in crevices read the part’s curvature, which the engine measures', () => {
    for (const [type, output] of [
      ['edges', 'rounded'],
      ['dirt', 'near'],
    ] as const) {
      const m = worn('CAR_PAINT', { [type]: 1 });
      const g = buildWearGraph(m)!;
      const node = g.nodes.find((n) => n.type === 'CURVATURE')!;
      expect(g.links.some((l) => l.from === node.id && l.output === output), type).toBe(true);
      const p = compileGraph(g).program!;
      expect(p.uses.curvature, type).toBe(true);
      // Away from every edge and crevice (the reference's curvature is 0) the paint is the paint.
      const colour = rgbOf(m.params.baseColor);
      for (const o of sample(p, [1, 0, 0], 300)) expect(far(o.baseColor, colour)).toBeLessThan(1e-6);
    }
    // The radius is the wear's own, in part sizes: 0.8 % of a 200 mm part, and of one ten times as big (no further
    // than the node's 100 mm).
    const radius = (partMm: number, patch: Partial<WearProps> = {}) => Number(buildWearGraph(worn('CAR_PAINT', { edges: 1, ...patch }, partMm))!.nodes.find((n) => n.type === 'CURVATURE')!.params.radiusMm);
    expect(radius(200)).toBeCloseTo(1.6, 6);
    expect(radius(2000)).toBeCloseTo(16, 6);
    expect(radius(200, { edgeWidth: 5 })).toBe(100);
  });

  it('a glass keeps the light out where dust lies on it', () => {
    const p = programOf(worn('GLASS_CLEAR', { dust: 1 }));
    const up = sample(p, [0, 0, 1]);
    const side = sample(p, [1, 0, 0]);
    expect(Math.min(...up.map((o) => o.transmission))).toBeLessThan(0.5);
    for (const o of side) expect(o.transmission).toBe(1);
  });

  it('the layers lie in their order: dust over patina, both over the metal', () => {
    const p = programOf(worn('COPPER', { patina: 1, dust: 1 }));
    const m = worn('COPPER', { patina: 1, dust: 1 });
    const up = sample(p, [0, 0, 1]);
    const dust = rgbOf(m.wear.dustColor);
    const patina = rgbOf(m.wear.patinaColor);
    // Somewhere the dust is nearly all there is, whatever is under it.
    const mix = (a: number[], b: number[], t: number) => a.map((x, i) => x + (b[i] - x) * t);
    expect(up.some((o) => far(o.baseColor, mix(patina, dust, WEAR_LOOK.dustOpacity)) < 0.02)).toBe(true);
    expect(up.some((o) => far(o.baseColor, mix(base.color, dust, WEAR_LOOK.dustOpacity)) < 0.02)).toBe(true);
  });
});

describe('seed, variation per part and size', () => {
  const mask = (m: MaterialInstance, variant = 0) => sample(programOf(m, variant), [1, 0, 0], 3000).map((o) => (o.metallic < 0.5 ? 1 : 0));
  const correlation = (a: number[], b: number[]) => {
    const ma = mean(a);
    const mb = mean(b);
    let num = 0;
    let da = 0;
    let db = 0;
    for (let i = 0; i < a.length; i++) {
      num += (a[i] - ma) * (b[i] - mb);
      da += (a[i] - ma) ** 2;
      db += (b[i] - mb) ** 2;
    }
    return num / Math.sqrt(da * db);
  };

  it('two parts with the same material do not repeat the pattern', () => {
    const m = worn('COPPER', { patina: 0.8 });
    const a = mask(m, 0);
    expect(correlation(a, mask(m, 0))).toBeCloseTo(1, 9);
    for (const v of [1, 2, 7, 15]) expect(Math.abs(correlation(a, mask(m, v))), `variant ${v}`).toBeLessThan(0.25);
    // The seed moves it too.
    expect(Math.abs(correlation(a, mask({ ...m, wear: { ...m.wear, seed: 5 } })))).toBeLessThan(0.25);
  });

  it('a part’s variant is its own, always the same, and none when the material does not vary per part', () => {
    const m = worn('COPPER', { patina: 0.8 });
    const ids = Array.from({ length: 200 }, (_, i) => `n${i + 1}`);
    const got = ids.map((id) => wearVariant(m, id));
    expect(got).toEqual(ids.map((id) => wearVariant(m, id)));
    for (const v of got) expect(Number.isInteger(v) && v >= 0 && v < WEAR_LOOK.variants).toBe(true);
    expect(new Set(got).size).toBe(WEAR_LOOK.variants);
    expect(ids.map((id) => wearVariant({ ...m, wear: { ...m.wear, perObject: false } }, id)).every((v) => v === 0)).toBe(true);
  });

  it('sizes are in part sizes: a part twice as big wears the same pattern, twice as big', () => {
    for (const patch of [{ patina: 0.8 }, { roughVar: 1 }, { scratches: 1 }, { smudges: 1 }] as Partial<WearProps>[]) {
      const small = sample(programOf(worn('COPPER', patch, 200)), [1, 0, 0], 400, 200);
      const big = sample(programOf(worn('COPPER', patch, 400)), [1, 0, 0], 400, 400);
      for (let i = 0; i < small.length; i++) {
        expect(big[i].roughness).toBeCloseTo(small[i].roughness, 4);
        expect(far(big[i].baseColor, small[i].baseColor)).toBeLessThan(1e-4);
      }
    }
    // And `scale` grows it on the same part: the pattern of scale 2 at a point is the pattern of scale 1 at half of it.
    const one = programOf(worn('COPPER', { patina: 0.8 }));
    const two = programOf(worn('COPPER', { patina: 0.8, scale: 2 }));
    const a = sample(one, [1, 0, 0], 400, 100);
    const b = sample(two, [1, 0, 0], 400, 200);
    for (let i = 0; i < a.length; i++) expect(far(b[i].baseColor, a[i].baseColor)).toBeLessThan(1e-4);
  });
});

describe('wear over a material of nodes', () => {
  it('lies over what the graph gives, and leaves the graph as it was', () => {
    const m0 = worn('COPPER', { dust: 1 });
    const own = minimalGraph(m0);
    // The material's own graph: a noise into its colour.
    own.nodes.push({ id: 'n9', type: 'NOISE', x: 0, y: 0, params: { kind: 'PERLIN', octaves: 2, lacunarity: 2, gain: 0.5, seed: 3 }, inputs: { scale: 4 } });
    own.links.push({ from: 'n9', output: 'color', to: 'n1', input: 'baseColor' });
    const before = JSON.stringify(own);
    const m = { ...m0, graph: own };
    const p = programOf(m);
    expect(JSON.stringify(own)).toBe(before);
    const plain = compileGraph(own).program!;
    // On a wall, where no dust lies, the material is its graph's.
    const a = sample(p, [1, 0, 0], 200);
    const b = sample(plain, [1, 0, 0], 200);
    for (let i = 0; i < a.length; i++) expect(far(a[i].baseColor, b[i].baseColor)).toBeLessThan(1e-6);
    // On top, the dust over it.
    const top = sample(p, [0, 0, 1], 400);
    const bare = sample(plain, [0, 0, 1], 400);
    expect(share(top.map((o, i) => far(o.baseColor, bare[i].baseColor)), (d) => d > 0.05)).toBeGreaterThan(0.3);
  });
});

describe('the wear of files from before it was drawn', () => {
  const was = (preset: string, partMm = 200): WearProps => wearDefaults(preset, partMm / 1000)!;

  it('a wear nobody chose is made clean; one somebody changed is theirs', () => {
    const old = was('COPPER', 340);
    expect(old.amount).toBeGreaterThan(0);
    expect(old.drawn).toBeUndefined();
    const settled = settleWear(old, 'COPPER');
    // E7b: with no look to keep, it goes by the scene from now on.
    expect(settled).toEqual({ ...old, amount: 0, drawn: true, around: true });
    // Changed in anything, even only its master: kept, and drawn from now on.
    for (const patch of [{ amount: 0.6 }, { edges: 0.9 }, { patinaColor: [0.1, 0.2, 0.3, 1] as [number, number, number, number] }, { seed: 4 }, { preset: 'WORKSHOP' }]) {
      const mine = { ...old, ...patch };
      expect(settleWear(mine, 'COPPER')).toEqual({ ...mine, drawn: true });
    }
    // One this version wrote is taken as it is, whatever it holds: the same master as the old default too.
    const kept = { ...old, drawn: true };
    expect(settleWear(kept, 'COPPER')).toBe(kept);
    // A material that comes from no library preset has no default to compare with.
    expect(settleWear(old, null)).toEqual({ ...old, drawn: true });
    expect(settleWear(old, 'NOPE')).toEqual({ ...old, drawn: true });
    // It was another preset's default: not this one's, so somebody put it there.
    expect(settleWear(was('CAST_IRON'), 'COPPER').amount).toBe(was('CAST_IRON').amount);
  });

  it('a project of before opens looking as it did, and stays as it is saved from then on', async () => {
    const s = wearCell('COPPER', 'CLEAN');
    const id = cellMaterial(s);
    // As a version before E7 saved it: the library's wear, its master at the catalogue's, no mark.
    const old = { ...s, materials: { [id]: { ...s.materials[id], wear: was('COPPER', 150) } } };
    expect(wearActive(old.materials[id])).toBe(true);
    const opened = parseProject(await serializeProject(old).text());
    expect(opened.materials[id].wear).toEqual({ ...was('COPPER', 150), amount: 0, drawn: true, around: true });
    expect(wearActive(opened.materials[id])).toBe(false);
    // The same file with its wear changed by hand: drawn now.
    const touched = { ...old, materials: { [id]: { ...old.materials[id], wear: { ...was('COPPER', 150), edges: 0.9 } } } };
    const mine = parseProject(await serializeProject(touched).text());
    expect(mine.materials[id].wear.amount).toBe(was('COPPER').amount);
    expect(wearActive(mine.materials[id])).toBe(true);
    // Saved by this version with the very numbers of the old default: it is a choice, and it stays.
    const chosen = reduce(opened, { type: 'material/setWear', id, patch: { amount: was('COPPER').amount } });
    const again = parseProject(await serializeProject(chosen).text());
    expect(again.materials[id].wear).toEqual({ ...was('COPPER', 150), drawn: true, around: true });
    expect(wearActive(again.materials[id])).toBe(true);
  });
});
