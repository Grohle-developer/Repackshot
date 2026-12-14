// M7: thin-film coatings on the interface's side: the maths (the twin of rt-core's `bsdf::film`, whose numbers it pins), the
// coatings and what they make of a material's parameters, the catalogue's new presets, the RSB packing (MFLM), the Fast
// approximation (three.js's own iridescence), the GPU's surface record and the feature bit. No test here needs rt.wasm.

import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { FAMILY_PARAMS, instanceFromPreset, paramEnabled } from '../src/core/materials';
import {
  COATING_KINDS,
  coatingLayers,
  coatingOf,
  filmOverDielectric,
  filmOverMetal,
  previewFilm,
  reflectanceAt,
  sanitizeFilm,
  WEIGHTS,
} from '../src/core/thin-film';
import { MATERIAL_PRESETS, materialPreset } from '../src/data/materials';
import { defaultCamera, defaultEnvironment, defaultFloor, defaultRender, materialToRsb, writeRsb, type RsbScene } from '../src/io/rsb';
import { ENGINE_FEATURE_THIN_FILM, readsThinFilm } from '../src/render/engine';
import { SURFACE_VEC4, surfaceRecord } from '../src/render/gpu/scene';
import { applyMaterial } from '../src/render/materials';
import { STRINGS } from '../src/ui/strings';
import { readRsb, sections } from './rsb-reader';

const lang = (key: string, l: 'en' | 'es') => (STRINGS[l] as Record<string, string>)[key];

describe('M7: the film model', () => {
  it('weights every channel to one, so a flat reflectance comes out as it is', () => {
    for (let c = 0; c < 3; c++) expect(WEIGHTS.reduce((s, w) => s + w[c], 0)).toBeCloseTo(1, 5);
    expect(filmOverDielectric([0, 1, 0, 1], 1, 1, 1.5)).toEqual([expect.closeTo(0.04, 5), expect.closeTo(0.04, 5), expect.closeTo(0.04, 5)]);
  });

  it('is the engine\'s: the same numbers as rt-core pins in `the_pages_twin_gives_the_same_numbers`', () => {
    const close = (got: number[], want: number[]) => got.forEach((g, c) => expect(Math.abs(g - want[c]), `${got} vs ${want}`).toBeLessThan(2e-4));
    const multi = coatingLayers('MULTICOAT', 620, 0)!;
    close(filmOverDielectric(multi, 1, 1, 1.52), [0.01607, 0.00793, 0.01612]);
    close(filmOverDielectric(multi, 0.8, 1, 1.52), [0.00784, 0.01469, 0.00426]);
    close(filmOverDielectric(multi, 0.5, 1, 1.52), [0.02272, 0.04286, 0.0392]);
    close(filmOverDielectric(multi, 0.9, 1.52, 1), [0.08016, 0.01429, 0.10124]);
    const dichroic = coatingLayers('DICHROIC', 500, 0)!;
    close(filmOverDielectric(dichroic, 1, 1, 1.52), [0, 0.07529, 0.07422]);
    close(filmOverDielectric(dichroic, 0.7, 1, 1.52), [0.08164, 0.02974, 0.11917]);
    const gold: [number, number][] = [[0.16, 3.9], [0.2, 3.4], [1.2, 2.6]];
    const sensor = coatingLayers('CUSTOM', 130, 1.9)!;
    close(filmOverMetal(sensor, 1, gold), [0.99393, 0.93125, 0.46226]);
    close(filmOverMetal(sensor, 0.6, gold), [0.99017, 0.91791, 0.57943]);
  });

  it('reaches the closed-form minimum of a quarter wave of MgF2 on glass, and is the plain Fresnel with no layer', () => {
    const [n0, n1, n2] = [1, 1.38, 1.52];
    const want = ((n1 * n1 - n0 * n2) / (n1 * n1 + n0 * n2)) ** 2;
    expect(want).toBeCloseTo(0.0126, 4);
    expect(reflectanceAt(550, 1, 1, [550 / (4 * 1.38), 1.38, 0, 1], [1.52, 0])).toBeCloseTo(want, 6);
    const bare = ((1.52 - 1) / (1.52 + 1)) ** 2;
    expect(reflectanceAt(550, 1, 1, [0, 1, 0, 1], [1.52, 0])).toBeCloseTo(bare, 6);
  });

  it('shifts its hue with the angle (the 620 nm multicoat: magenta head on, green leaning over)', () => {
    const multi = coatingLayers('MULTICOAT', 620, 0)!;
    const green = (c: number[]) => c[1] / Math.max(0.5 * (c[0] + c[2]), 1e-6);
    expect(green(filmOverDielectric(multi, 1))).toBeLessThan(0.8);
    expect(green(filmOverDielectric(multi, 0.8))).toBeGreaterThan(1.8);
    // About a percent where the bare glass reflects 4.3.
    const head = filmOverDielectric(multi, 1);
    expect((head[0] + head[1] + head[2]) / 3).toBeLessThan(0.0215 / 1.5);
    const preview = previewFilm(multi);
    expect(preview.head).toBeLessThan(0.02);
    expect(Math.max(...preview.tint)).toBe(1);
  });

  it('never reflects more than it receives, over a dielectric or a metal', () => {
    for (const kind of COATING_KINDS) {
      const layers = coatingLayers(kind, kind === 'NONE' ? 0 : 400, 1.6);
      if (!layers) continue;
      for (let i = 0; i <= 20; i++) {
        for (const v of [...filmOverDielectric(layers, i / 20), ...filmOverDielectric(layers, i / 20, 1.52, 1), ...filmOverMetal(layers, i / 20, [[0.2, 3.4], [0.2, 3.4], [0.2, 3.4]])]) {
          expect(v).toBeGreaterThanOrEqual(0);
          expect(v).toBeLessThanOrEqual(1);
        }
      }
    }
  });
});

describe('M7: coatings', () => {
  it('turns the parameters into layers, as the engine reads them', () => {
    expect(coatingLayers('NONE', 100, 1.4)).toBeNull();
    expect(coatingLayers('AR', 99.6, 9)).toEqual([99.6, 1.38, 0, 1]);
    expect(coatingLayers('CUSTOM', 120, 1.9)).toEqual([120, 1.9, 0, 1]);
    expect(coatingLayers('CUSTOM', 120, 9)![1]).toBe(4);
    expect(coatingLayers('CUSTOM', 5000, 1.5)![0]).toBe(1000);
    expect(coatingLayers('AR', 0, 1.4)).toBeNull();
    const multi = coatingLayers('MULTICOAT', 620, 0)!;
    expect(multi[0]).toBeCloseTo(620 / (4 * 1.38), 9);
    expect(multi[2]).toBeCloseTo((0.92 * 620) / (2 * 1.8), 9);
    expect(coatingLayers('DICHROIC', 500, 0)).toEqual([240, 1.7, 110, 2]);
    // The engine's sanitising: a film with no thickness is none.
    expect(sanitizeFilm([0, 1.38, 0, 1.7])).toBeNull();
    expect(sanitizeFilm([-3, 1.38, Number.NaN, 1.7])).toBeNull();
    expect(sanitizeFilm([2000, 0.5, 0, 1])).toEqual([1000, 1, 0, 1]);
    expect(sanitizeFilm(undefined)).toBeNull();
  });

  it('reads a material\'s parameters, with the kind\'s own default thickness', () => {
    expect(coatingOf({})).toBeNull();
    expect(coatingOf({ coating: 'NONE', coatingNm: 300 })).toBeNull();
    expect(coatingOf({ coating: 'AR' })).toEqual([99.6, 1.38, 0, 1]);
    expect(coatingOf({ coating: 'MULTICOAT' })).toEqual(coatingLayers('MULTICOAT', 620, 0));
    expect(coatingOf({ coating: 'NOPE', coatingNm: 300 })).toBeNull();
  });

  it('has its parameters on the standard and glass families, in both languages, enabled only where they matter', () => {
    for (const family of ['SIMPLE', 'GLASS'] as const) {
      const keys = FAMILY_PARAMS[family].map((p) => p.key);
      expect(keys).toEqual(expect.arrayContaining(['coating', 'coatingNm', 'coatingIndex']));
    }
    const spec = FAMILY_PARAMS.GLASS.find((p) => p.key === 'coating')!;
    expect(spec.options).toEqual(COATING_KINDS);
    expect(spec.engine).toBe(true);
    for (const key of ['param.coating', 'param.coating.tip', 'param.coatingNm', 'param.coatingNm.tip', 'param.coatingIndex', 'param.coatingIndex.tip', 'material.noCoating', 'material.noCoatingIndex', ...COATING_KINDS.map((k) => `coating.${k}`)]) {
      for (const l of ['en', 'es'] as const) expect(lang(key, l)?.length, `${l} ${key}`).toBeGreaterThan(0);
    }
    const inst = instanceFromPreset('m', 'GLASS_CLEAR', 100)!;
    const nm = FAMILY_PARAMS.GLASS.find((p) => p.key === 'coatingNm')!;
    const index = FAMILY_PARAMS.GLASS.find((p) => p.key === 'coatingIndex')!;
    expect(paramEnabled(inst, nm)).toBe(false);
    const multi = instanceFromPreset('m', 'GLASS_COATED_MULTI', 100)!;
    expect(paramEnabled(multi, nm)).toBe(true);
    expect(paramEnabled(multi, index)).toBe(false);
    expect(paramEnabled({ ...multi, params: { ...multi.params, coating: 'CUSTOM' } }, index)).toBe(true);
  });
});

describe('M7: the catalogue', () => {
  const p = (key: string) => materialPreset(key)!;
  const coated = ['GLASS_COATED_MULTI', 'GLASS_COATED_AMBER', 'GLASS_COATED_BLUE'];

  it('adds the presets of the camera product, add-only, with a label in both languages', () => {
    const keys = ['GLASS_COATED_MULTI', 'GLASS_COATED_AMBER', 'GLASS_COATED_BLUE', 'LENS_ELEMENT', 'LENS_ELEMENT_GREEN', 'LENS_ELEMENT_AMBER', 'LENS_ELEMENT_BLUE', 'GLASS_IRCUT', 'ACRYLIC_DEADFRONT_BLACK', 'GOLD_SATIN', 'WALNUT_OILED', 'FLOCK_BLACK', 'SILICON_SENSOR', 'CERAMIC_BLACK', 'FLASH_LED'];
    for (const key of keys) {
      expect(p(key), key).toBeDefined();
      expect(p(key).label.en.length).toBeGreaterThan(0);
      expect(p(key).label.es.length).toBeGreaterThan(0);
      expect(MATERIAL_PRESETS.filter((m) => m.key === key)).toHaveLength(1);
    }
    // The old ones are untouched (their keys are stable: WALNUT is as it was, WALNUT_OILED is a new key).
    expect(p('WALNUT').params.woodColor1).toEqual([0.3, 0.18, 0.1, 1]);
    expect(p('GOLD').params.roughness).toBe(0.15);
  });

  it('has the owner\'s measured numbers', () => {
    expect(p('FLOCK_BLACK').params).toEqual({ baseColor: [0.008, 0.008, 0.008, 1], metallic: 0, roughness: 0.95 });
    expect(p('SILICON_SENSOR').params).toMatchObject({ baseColor: [0.16, 0.11, 0.3, 1], metallic: 0.55, roughness: 0.32, coat: 1, coatRoughness: 0.03 });
    expect(p('CERAMIC_BLACK').params).toEqual({ baseColor: [0.05, 0.05, 0.055, 1], roughness: 0.4, coat: 0.3, coatRoughness: 0.2 });
    expect(p('ACRYLIC_DEADFRONT_BLACK').params).toEqual({ baseColor: [0.012, 0.012, 0.013, 1], roughness: 0.06, coat: 0.8, coatRoughness: 0.03 });
    expect(p('GOLD_SATIN').params.roughness).toBe(0.25);
    expect(p('GOLD_SATIN').params.metallic).toBe(1);
    expect(p('WALNUT_OILED').params).toMatchObject({ woodColor1: [0.13, 0.07, 0.038, 1], woodColor2: [0.045, 0.022, 0.012, 1], ringContrast: 0.45, colorNoise: 0.3, woodScale: 0.55, poreSize: 0.25, poreDepth: 0.35, roughness: 0.38, knotCount: 0 });
    expect(p('FLASH_LED').params).toEqual({ emitKind: 'BLACKBODY', temperature: 6500, emitPower: 1500 });
    expect(p('FLASH_LED').params.temperature).toBe(p('LED_COOL').params.temperature);
    const tints = ['LENS_ELEMENT', 'LENS_ELEMENT_GREEN', 'LENS_ELEMENT_AMBER', 'LENS_ELEMENT_BLUE'].map((k) => p(k).params);
    expect(tints.map((q) => q.baseColor)).toEqual([[0.86, 0.8, 0.96, 1], [0.8, 0.95, 0.86, 1], [0.96, 0.88, 0.74, 1], [0.8, 0.86, 0.97, 1]]);
    for (const q of tints) {
      expect(q.roughness).toBe(0);
      expect(q.ior as number).toBeGreaterThanOrEqual(1.6);
      expect(q.ior as number).toBeLessThanOrEqual(1.7);
    }
    expect(p('GLASS_IRCUT').params).toMatchObject({ baseColor: [0.72, 0.92, 0.96, 1], ior: 1.52, coating: 'DICHROIC' });
  });

  it('coats the glass: about a percent where the bare glass reflects four, and a different hue for each preset', () => {
    const bare = ((1.52 - 1) / (1.52 + 1)) ** 2;
    const hues = coated.map((key) => {
      const film = coatingOf(p(key).params)!;
      expect(film, key).not.toBeNull();
      const mean = [1, 0.8].map((c) => filmOverDielectric(film, c)).map((v) => (v[0] + v[1] + v[2]) / 3);
      expect(Math.max(...mean), key).toBeLessThan(bare * 0.8);
      return filmOverDielectric(film, 0.8).map((v) => v / Math.max(...filmOverDielectric(film, 0.8)));
    });
    expect(hues[0]).not.toEqual(hues[1]);
    expect(hues[1]).not.toEqual(hues[2]);
    // The IR-cut's reflection is cyan: green and blue over red, head on.
    const ir = filmOverDielectric(coatingOf(p('GLASS_IRCUT').params)!, 1);
    expect(ir[1]).toBeGreaterThan(0.05);
    expect(ir[2]).toBeGreaterThan(0.05);
    expect(ir[0]).toBeLessThan(0.01);
  });
});

describe('M7: the RSB (MFLM)', () => {
  const scene = (materials: RsbScene['materials']): RsbScene => ({
    camera: defaultCamera(),
    materials,
    lights: [],
    meshes: [],
    instances: [],
    environment: defaultEnvironment(),
    floor: defaultFloor(),
    render: defaultRender(),
    bitmaps: [],
  });

  it('writes the film of a coated material in MFLM, only for the materials that have one, and a scene without any keeps its bytes', () => {
    const glass = materialToRsb(instanceFromPreset('m', 'GLASS_COATED_MULTI', 100));
    const plain = materialToRsb(instanceFromPreset('m', 'GLASS_CLEAR', 100));
    expect(plain.film).toBeUndefined();
    expect(glass.film).toEqual(coatingLayers('MULTICOAT', 620, 0));
    const bytes = writeRsb(scene([plain, glass, plain]));
    const mflm = sections(bytes).filter((s) => s.tag === 'MFLM');
    expect(mflm).toHaveLength(1);
    expect(mflm[0].payload.byteLength).toBe(4 + 20);
    expect(mflm[0].payload.getUint32(0, true)).toBe(1);
    expect(mflm[0].payload.getUint32(4, true)).toBe(1);
    glass.film!.forEach((v, i) => expect(mflm[0].payload.getFloat32(8 + 4 * i, true)).toBeCloseTo(v, 3));
    expect(readRsb(bytes).materials.map((m) => m.film !== undefined)).toEqual([false, true, false]);
    // No coating anywhere: no MFLM, the bytes of before M7.
    expect(sections(writeRsb(scene([plain]))).some((s) => s.tag === 'MFLM')).toBe(false);
    // The MATL of a coated material carries no flag of its own: the section says it.
    expect(sections(bytes).filter((s) => s.tag === 'MATL')[1].payload.getUint32(56, true)).toBe(0);
  });

  it('sends the sensor\'s coating over its coat and its metal, and nothing for the other families', () => {
    expect(materialToRsb(instanceFromPreset('m', 'SILICON_SENSOR', 100)).film).toEqual([225, 1.46, 0, 1]);
    expect(materialToRsb(instanceFromPreset('m', 'WALNUT_OILED', 100)).film).toBeUndefined();
    expect(materialToRsb(instanceFromPreset('m', 'FLASH_LED', 100)).film).toBeUndefined();
    const inst = instanceFromPreset('m', 'OAK', 100)!;
    expect(materialToRsb({ ...inst, params: { ...inst.params, coating: 'AR' } }).film).toBeUndefined();
  });

  it('is a feature bit the page knows', () => {
    expect(ENGINE_FEATURE_THIN_FILM).toBe(2 ** 25);
    expect(readsThinFilm(2 ** 25)).toBe(true);
    expect(readsThinFilm(2 ** 25 - 1)).toBe(false);
    expect(readsThinFilm(undefined)).toBe(false);
  });
});

describe('M7: Fast and the GPU', () => {
  it('draws a coating as three.js\'s iridescence at the outer layer, and nothing else', () => {
    const m = new THREE.MeshPhysicalMaterial();
    applyMaterial(m, instanceFromPreset('m', 'GLASS_COATED_MULTI', 100)!, 100);
    expect(m.iridescence).toBe(1);
    expect(m.iridescenceIOR).toBe(1.38);
    expect(m.iridescenceThicknessRange[0]).toBeCloseTo(620 / (4 * 1.38), 6);
    expect(m.iridescenceThicknessRange[1]).toBeCloseTo(620 / (4 * 1.38), 6);
    // The same material set to a clear glass loses it (the reset), and a wood never has one.
    applyMaterial(m, instanceFromPreset('m', 'GLASS_CLEAR', 100)!, 100);
    expect(m.iridescence).toBe(0);
    applyMaterial(m, instanceFromPreset('m', 'SILICON_SENSOR', 100)!, 100);
    expect(m.iridescence).toBe(1);
    expect(m.iridescenceIOR).toBe(1.46);
    applyMaterial(m, instanceFromPreset('m', 'WALNUT_OILED', 100)!, 100);
    expect(m.iridescence).toBe(0);
  });

  const gpu = (key: string) => materialToRsb(instanceFromPreset('m', key, 100));

  it('puts the film in two vec4 after the edge tint, and nothing there without one', () => {
    expect(SURFACE_VEC4).toBe(29);
    const r = surfaceRecord(gpu('GLASS_COATED_MULTI'), null);
    expect(r).toHaveLength(SURFACE_VEC4 * 4);
    const film = coatingLayers('MULTICOAT', 620, 0)!;
    film.forEach((v, i) => expect(r[108 + i]).toBeCloseTo(v, 6));
    expect(r[112]).toBeCloseTo(1.52, 6);
    expect(surfaceRecord(gpu('GLASS_CLEAR'), null).slice(108, 112)).toEqual([0, 0, 0, 0]);
  });

  it('gives the energy tables the film\'s largest reflectance over the dielectric, and the engine\'s numbers where there is no film', () => {
    const sensor = surfaceRecord(gpu('SILICON_SENSOR'), null);
    const plain = surfaceRecord({ ...gpu('SILICON_SENSOR'), film: undefined }, null);
    // f0 is the w of the third vec4 of the record and f90 the x of the fourth: the film changed them, nothing else of the Schlick part.
    expect(sensor[11]).not.toBe(plain[11]);
    const film = coatingOf(materialPreset('SILICON_SENSOR')!.params)!;
    const peak = Math.max(...[1, 0.8, 0.6].flatMap((c) => filmOverDielectric(film, c, 1, 1.5)));
    expect(sensor[11]).toBeCloseTo(peak, 6);
    expect(sensor[12]).toBeCloseTo(Math.min(1, 50 * peak), 6);
    expect(plain.slice(108, 112)).toEqual([0, 0, 0, 0]);
  });
});
