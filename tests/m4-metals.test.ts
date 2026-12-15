// M4: the metals' artist-friendly conductor Fresnel on the interface's side: the maths (the twin of rt-core's `bsdf::conductor`),
// the fit of each catalogue metal from its public table of n and k, the catalogue, the RSB packing (MEDG), the Fast approximation
// and the GPU's surface record. No test here needs rt.wasm.

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { artistToNk, conductorAverage, fresnelConductor, metalAverage, metalFresnel, nkToArtist, schlickColourOf } from '../src/core/conductor';
import { coversVisible, fitMetal, metalColourAt, parseNkYaml, spectrumToRgb } from '../src/core/metal-fit';
import { FAMILY_PARAMS, instanceFromPreset } from '../src/core/materials';
import { MATERIAL_PRESETS, materialPreset } from '../src/data/materials';
import { COATED_PRESETS, METAL_OF_PRESET, METALS, type MetalKey } from '../src/data/metals';
import { defaultCamera, defaultEnvironment, defaultFloor, defaultRender, materialToRsb, writeRsb, type RsbScene } from '../src/io/rsb';
import { SURFACE_VEC4, surfaceRecord } from '../src/render/gpu/scene';
import { applyMaterial, fastMetalColour } from '../src/render/materials';
import { STRINGS } from '../src/ui/strings';
import { sections, readRsb } from './rsb-reader';

const tableOf = (file: string) => parseNkYaml(readFileSync(fileURLToPath(new URL(`../tools/assets/metal-nk/${file}`, import.meta.url)), 'utf8'));

describe('M4: the conductor Fresnel', () => {
  const grid = { r: [0.02, 0.1, 0.3, 0.55, 0.8, 0.92, 0.97, 0.995], g: [0, 0.25, 0.5, 0.75, 1] };

  it('is the reflectivity at normal incidence and goes to one at grazing incidence', () => {
    for (const r of grid.r) {
      for (const g of grid.g) {
        const [n, k] = artistToNk(r, g);
        expect(fresnelConductor(1, n, k), `${r} ${g}`).toBeCloseTo(r, 6);
        expect(fresnelConductor(0, n, k)).toBe(1);
        expect(fresnelConductor(1e-7, n, k)).toBeGreaterThan(0.99);
      }
    }
  });

  it('round-trips the pair through n and k, as the paper has it', () => {
    for (const r of grid.r) {
      for (const g of grid.g) {
        const [r2, g2] = nkToArtist(...artistToNk(r, g));
        expect(r2).toBeCloseTo(r, 6);
        expect(g2).toBeCloseTo(g, 4);
      }
    }
    // The bounds: the brightest edge is n = (1 - r) / (1 + r), the darkest has no absorption.
    const [n1, k1] = artistToNk(0.7, 1);
    expect(n1).toBeCloseTo(0.3 / 1.7, 9);
    expect(k1).toBeCloseTo((2 * Math.sqrt(0.7)) / 1.7, 9);
    expect(artistToNk(0.7, 0)[1]).toBeLessThan(1e-6);
  });

  it('brightens the edge with the tint, stays within [0, 1] and never averages above one', () => {
    for (const r of [0.3, 0.7, 0.95]) {
      let last = 0;
      let lastAverage = 0;
      for (const g of grid.g) {
        const [n, k] = artistToNk(r, g);
        const at80 = fresnelConductor(0.17, n, k);
        expect(at80).toBeGreaterThanOrEqual(last - 1e-9);
        last = at80;
        for (let i = 0; i <= 100; i++) {
          const f = fresnelConductor(i / 100, n, k);
          expect(f >= 0 && f <= 1).toBe(true);
        }
        // A brighter edge is a brighter average; the dielectric-like curve (g = 0) dips under r before it climbs.
        const avg = conductorAverage(n, k);
        expect(avg).toBeGreaterThanOrEqual(lastAverage - 1e-9);
        expect(avg).toBeLessThanOrEqual(1);
        lastAverage = avg;
      }
      expect(lastAverage).toBeGreaterThanOrEqual(r);
    }
  });

  it('is the dielectric Fresnel of the same index when there is no absorption', () => {
    const dielectric = (c: number, n: number) => {
      const s2 = (1 - c * c) / (n * n);
      const t = Math.sqrt(1 - s2);
      const rs = (c - n * t) / (c + n * t);
      const rp = (n * c - t) / (n * c + t);
      return 0.5 * (rs * rs + rp * rp);
    };
    for (const n of [1.2, 1.5, 2.4]) for (const c of [1, 0.8, 0.5, 0.2, 0.05]) expect(fresnelConductor(c, n, 0)).toBeCloseTo(dielectric(c, n), 9);
  });

  it('gives Fast the Schlick colour with the metal\'s own hemispherical average', () => {
    for (const key of Object.keys(METALS) as MetalKey[]) {
      const m = { reflectivity: METALS[key].reflectivity, edgeTint: METALS[key].edgeTint };
      const f0 = schlickColourOf(m);
      metalAverage(m).forEach((avg, c) => {
        // Schlick's average is F0 + (1 - F0) / 21; a channel that reflects everything head on stays at one.
        expect(f0[c] + (1 - f0[c]) / 21, key).toBeCloseTo(avg, 6);
        // Not far from the head-on value either way (the conductor dips a little under Schlick before it climbs).
        expect(Math.abs(f0[c] - m.reflectivity[c]), key).toBeLessThan(0.12);
      });
    }
  });
});

describe('M4: the metals of the catalogue', () => {
  const entries = Object.entries(METALS) as [MetalKey, (typeof METALS)[MetalKey]][];

  it('are fitted from the tables of tools/assets/metal-nk, as src/data/metals.ts says', () => {
    for (const [key, m] of entries) {
      const table = tableOf(m.source.table);
      expect(table.wavelengthUm.length, key).toBe(m.source.rows);
      expect(table.wavelengthUm[0], key).toBe(m.source.fromUm);
      expect(coversVisible(table), key).toBe(true);
      const fit = fitMetal(table);
      fit.reflectivity.forEach((v, c) => expect(v, `${key} r${c}`).toBeCloseTo(m.reflectivity[c], 3));
      fit.edgeTint.forEach((v, c) => expect(v, `${key} g${c}`).toBeCloseTo(m.edgeTint[c], 3));
      // The pair's curve follows the spectral one: its distance, over every angle, is small (gold's red leaves sRGB: 0.011).
      for (const rms of fit.rms) expect(rms, key).toBeLessThan(0.015);
      expect(m.source.reference.length, key).toBeGreaterThan(20);
    }
  });

  it('have the reflectivity of their spectrum at normal incidence and a white that is white', () => {
    expect(spectrumToRgb(Array.from({ length: 81 }, () => 1)).map((v) => Math.round(v * 1e6) / 1e6)).toEqual([1, 1, 1]);
    // Gold reflects red and green more than blue, copper red most, chromium and aluminium about equally.
    const colour = (k: MetalKey) => metalColourAt(tableOf(METALS[k].source.table), 1);
    const gold = colour('GOLD');
    expect(gold[0]).toBeGreaterThan(gold[1]);
    expect(gold[1]).toBeGreaterThan(gold[2]);
    const copper = colour('COPPER');
    expect(copper[0] - copper[2]).toBeGreaterThan(0.3);
    const chrome = colour('CHROMIUM');
    expect(Math.max(...chrome) - Math.min(...chrome)).toBeLessThan(0.02);
  });

  it('are what the presets carry, with their finish as it was and every key kept', () => {
    // The finishes (roughness, anisotropy) the presets had before M4.
    const finish: Record<string, [number, number?]> = {
      ALU_ANOD: [0.35], ALU_BRUSH: [0.28, 0.7], ALU_POLISH: [0.08], INOX: [0.3], STEEL_BRUSH: [0.32, 0.8], CHROME: [0.03],
      BRASS: [0.25], COPPER: [0.22], GOLD: [0.15], TITANIUM: [0.38], CAST_IRON: [0.62], ZINC: [0.42],
    };
    expect(Object.keys(METAL_OF_PRESET).sort()).toEqual(Object.keys(finish).sort());
    for (const [preset, metal] of Object.entries(METAL_OF_PRESET)) {
      const p = materialPreset(preset)!;
      expect(p.category, preset).toBe('METAL');
      expect(p.params.metallic, preset).toBe(1);
      expect(p.params.roughness, preset).toBe(finish[preset][0]);
      expect(p.params.anisotropic, preset).toBe(finish[preset][1]);
      // The bare metals take the table's reflectivity; the coated presets the colour of their finish (cast iron, anodised
      // aluminium, zinc plating), with the metal's edge tint.
      expect(p.params.baseColor, preset).toEqual([...(COATED_PRESETS[preset]?.reflectivity ?? METALS[metal].reflectivity), 1]);
      expect(p.params.edgeTint, preset).toEqual([...METALS[metal].edgeTint, 1]);
    }
    // The mirrors are not metals of the catalogue's list and keep their values (Fable decides them).
    expect(materialPreset('MIRROR')!.params.edgeTint).toBeUndefined();
    expect(materialPreset('MIRROR_BLACK')!.params.edgeTint).toBeUndefined();
    // Keys are added, never renamed.
    const keys = MATERIAL_PRESETS.map((m) => m.key);
    for (const k of Object.keys(finish)) expect(keys).toContain(k);
    // (M7 added the satin gold; O7 the black anodised aluminium of a lens barrel.)
    expect(MATERIAL_PRESETS.filter((m) => m.category === 'METAL')).toHaveLength(14);
  });

  it('keeps the colour of the finish on the three coated presets and the bare metal on every other', () => {
    expect(Object.keys(COATED_PRESETS).sort()).toEqual(['ALU_ANOD', 'CAST_IRON', 'ZINC']);
    for (const [preset, c] of Object.entries(COATED_PRESETS)) {
      expect(c.finish.length, preset).toBeGreaterThan(20);
      // The finish is darker than the bare metal on every channel, and cast iron is nowhere near white.
      c.reflectivity.forEach((v, i) => expect(v, preset).toBeLessThan(METALS[METAL_OF_PRESET[preset]].reflectivity[i]));
    }
    expect(Math.max(...materialPreset('CAST_IRON')!.params.baseColor!.slice(0, 3))).toBeLessThan(0.2);
    for (const preset of Object.keys(METAL_OF_PRESET).filter((k) => !(k in COATED_PRESETS))) {
      expect(materialPreset(preset)!.params.baseColor!.slice(0, 3), preset).toEqual([...METALS[METAL_OF_PRESET[preset]].reflectivity]);
    }
  });

  it('agree with the linear Rec.709 reflectances other references publish, to what the tables allow', () => {
    // Sanity values only (the numbers come from the tables of n and k): the commonly published normal-incidence reflectances of the
    // bare metals in linear sRGB, as listed in real-time rendering references (e.g. Hoffman, "Physically Based Shading in
    // Theory and Practice"; the Filament and glTF material guides). Where public tables of n and k disagree with one another
    // the fit follows its table: titanium's three tables (Johnson and Christy, Palm, Rakic) are 0.62/0.58/0.54, 0.44/0.40/0.36
    // and 0.57/0.57/0.63 against 0.54/0.50/0.45, so it is checked to 0.1; gold's blue is 0.07 above (Johnson and Christy).
    const published: Record<string, { rgb: number[]; within: number }> = {
      ALUMINIUM: { rgb: [0.91, 0.92, 0.92], within: 0.05 },
      CHROMIUM: { rgb: [0.55, 0.56, 0.55], within: 0.05 },
      COPPER: { rgb: [0.95, 0.64, 0.54], within: 0.05 },
      IRON: { rgb: [0.56, 0.57, 0.58], within: 0.05 },
      GOLD: { rgb: [1.0, 0.71, 0.29], within: 0.075 },
      TITANIUM: { rgb: [0.54, 0.5, 0.45], within: 0.1 },
    };
    for (const [key, p] of Object.entries(published)) {
      METALS[key as MetalKey].reflectivity.forEach((v, c) => expect(Math.abs(v - p.rgb[c]), `${key} ${'RGB'[c]}`).toBeLessThanOrEqual(p.within));
    }
  });

  it('are ordered by what they are: the warm metals have a warm head-on colour, grey ones a grey', () => {
    const p = (k: string) => [...materialPreset(k)!.params.baseColor!].slice(0, 3);
    expect(p('GOLD')[0]).toBeGreaterThan(p('GOLD')[2] * 2);
    expect(p('COPPER')[0]).toBeGreaterThan(p('COPPER')[2] * 1.5);
    expect(Math.max(...p('ALU_POLISH')) - Math.min(...p('ALU_POLISH'))).toBeLessThan(0.03);
  });
});

describe('M4: the RSB', () => {
  const scene = (materials: ReturnType<typeof materialToRsb>[]): RsbScene => ({
    camera: defaultCamera(),
    materials,
    meshes: [{ positions: [0, 0, 0, 1, 0, 0, 0, 1, 0], normals: [], indices: [0, 1, 2], materialId: 0 }],
    instances: null,
    lights: [],
    environment: defaultEnvironment(),
    floor: defaultFloor(),
    render: defaultRender(),
    bitmaps: [],
  });

  it('writes the edge tint of a metal in MEDG, only for the materials that have one, and a scene without any keeps its bytes', () => {
    const gold = materialToRsb(instanceFromPreset('m', 'GOLD', 100));
    const plastic = materialToRsb(instanceFromPreset('m', 'ABS_MATTE', 100));
    expect(gold.edgeTint).toEqual(METALS.GOLD.edgeTint.map((v) => v));
    expect(gold.baseColor).toEqual(METALS.GOLD.reflectivity.map((v) => v));
    expect(plastic.edgeTint).toBeUndefined();
    const bytes = writeRsb(scene([plastic, gold, plastic]));
    const medg = sections(bytes).filter((s) => s.tag === 'MEDG');
    expect(medg).toHaveLength(1);
    expect(medg[0].payload.byteLength).toBe(4 + 16);
    expect(medg[0].payload.getUint32(0, true)).toBe(1);
    expect(medg[0].payload.getUint32(4, true)).toBe(1);
    [0, 1, 2].forEach((c) => expect(medg[0].payload.getFloat32(8 + 4 * c, true)).toBeCloseTo(METALS.GOLD.edgeTint[c], 6));
    expect(readRsb(bytes).materials.map((m) => m.edgeTint !== undefined)).toEqual([false, true, false]);
    // No metal with an edge tint: no MEDG, and the file is the one of before M4 (MATL flags unchanged).
    const old = writeRsb(scene([plastic]));
    expect(sections(old).some((s) => s.tag === 'MEDG')).toBe(false);
    expect(sections(old).filter((s) => s.tag === 'MATL')[0].payload.getUint32(56, true)).toBe(0);
    // The MATL of a tinted material carries no flag of its own: the section says it.
    expect(sections(bytes).filter((s) => s.tag === 'MATL')[1].payload.getUint32(56, true)).toBe(0);
  });

  it('gives an edge tint only to a metal that has one set, and clamps it', () => {
    const inst = instanceFromPreset('m', 'GOLD', 100)!;
    inst.params = { ...inst.params, metallic: 0 };
    expect(materialToRsb(inst).edgeTint).toBeUndefined();
    inst.params = { ...inst.params, metallic: 1, edgeTint: [2, -1, 0.5, 1] };
    expect(materialToRsb(inst).edgeTint).toEqual([1, 0, 0.5]);
    delete inst.params.edgeTint;
    expect(materialToRsb(inst).edgeTint).toBeUndefined();
    // An older project's metal has no edge tint: Schlick, as before.
    expect(materialToRsb({ ...inst, params: { baseColor: [0.9, 0.7, 0.3, 1], metallic: 1, roughness: 0.2 } }).edgeTint).toBeUndefined();
  });

  it('has its parameter and its strings in both languages', () => {
    const spec = FAMILY_PARAMS.SIMPLE.find((p) => p.key === 'edgeTint')!;
    expect(spec.kind).toBe('color');
    expect(spec.preview).toBe(true);
    for (const key of ['param.edgeTint', spec.tip!]) {
      for (const lang of ['en', 'es'] as const) expect((STRINGS[lang] as Record<string, string>)[key]?.length, `${lang} ${key}`).toBeGreaterThan(0);
    }
  });
});

describe('M4: the Fast approximation', () => {
  it('shades a metal with an edge tint by its closest Schlick colour and one without it as it was', () => {
    const gold = instanceFromPreset('m', 'GOLD', 100)!;
    const m = new THREE.MeshPhysicalMaterial();
    applyMaterial(m, gold, 100);
    const want = fastMetalColour(gold.params);
    expect([m.color.r, m.color.g, m.color.b].map((v) => Math.round(v * 1e4) / 1e4)).toEqual(want.map((v) => Math.round(v * 1e4) / 1e4));
    expect(m.metalness).toBe(1);
    // Close to the reflectivity (the colour of the metal) and above it where the edge is bright.
    METALS.GOLD.reflectivity.forEach((r, c) => {
      expect(want[c]).toBeGreaterThanOrEqual(r - 1e-3);
      expect(want[c]).toBeLessThan(Math.min(1, r + 0.12));
    });
    const plain = new THREE.MeshPhysicalMaterial();
    applyMaterial(plain, { ...gold, params: { baseColor: [0.9, 0.7, 0.3, 1], metallic: 1, roughness: 0.2 } }, 100);
    expect([plain.color.r, plain.color.g, plain.color.b]).toEqual([0.9, 0.7, 0.3].map((v) => Math.fround(v)).map((v) => expect.closeTo(v, 5)));
    // A dielectric ignores the tint.
    const ceramic = new THREE.MeshPhysicalMaterial();
    applyMaterial(ceramic, { ...gold, params: { baseColor: [0.9, 0.7, 0.3, 1], edgeTint: [1, 1, 1, 1], metallic: 0 } }, 100);
    expect(ceramic.color.r).toBeCloseTo(0.9, 5);
  });
});

describe('M4: the GPU surface record', () => {
  const gpuMaterial = (over: Record<string, unknown> = {}) => ({ ...materialToRsb(instanceFromPreset('m', 'COPPER', 100)), ...over });

  it('carries the edge tint of a metal in its last vec4 and is as long as the shader reads', () => {
    const r = surfaceRecord(gpuMaterial(), null);
    expect(r).toHaveLength(SURFACE_VEC4 * 4);
    const last = r.slice(104, 108);
    METALS.COPPER.edgeTint.forEach((g, c) => expect(last[c]).toBeCloseTo(g, 6));
    expect(last[3]).toBe(1);
    // The base is the reflectivity.
    METALS.COPPER.reflectivity.forEach((v, c) => expect(r[4 + c]).toBeCloseTo(v, 6));
  });

  it('has no edge tint without one, with a dielectric, and the extra lobe of multiple scattering uses the conductor\'s average', () => {
    expect(surfaceRecord(gpuMaterial({ edgeTint: undefined }), null).slice(104, 108)).toEqual([0, 0, 0, 0]);
    expect(surfaceRecord(gpuMaterial({ metallic: 0 }), null).slice(104, 108)).toEqual([0, 0, 0, 0]);
    // The lobe's colour sits at vec4 5 (xyz) of the record: a rough metal has one, and it differs from Schlick's.
    const rough = { roughness: 0.7 };
    const tinted = surfaceRecord(gpuMaterial(rough), null).slice(20, 23);
    const plain = surfaceRecord(gpuMaterial({ ...rough, edgeTint: undefined }), null).slice(20, 23);
    expect(Math.max(...tinted)).toBeGreaterThan(0);
    expect(tinted).not.toEqual(plain);
    // And a smooth metal has none to give.
    expect(surfaceRecord(gpuMaterial({ roughness: 0 }), null).slice(20, 23)).toEqual([0, 0, 0]);
    // The curve the shader evaluates head on is the reflectivity.
    metalFresnel({ reflectivity: METALS.COPPER.reflectivity, edgeTint: METALS.COPPER.edgeTint }, 1).forEach((v, c) => expect(v).toBeCloseTo(METALS.COPPER.reflectivity[c], 6));
  });
});
