// M5a: the woven material on the interface's side: the weaves (and that their numbers are the engine's), the catalogue's
// woven fabrics, the recipe the interface writes (`PATN` kind 3), the material's parameters and their strings, the store
// (assigning, editing, undoing), the Fast preview's approximation, the feature bit, and the real rt.wasm drawing a woven
// scene to rt-core's pinned image.

import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { FAMILY_PARAMS, instanceFromPreset, paramEnabled, visibleParams, wovenMeanColor } from '../src/core/materials';
import { PATN_PARAMS, PATTERN_WOVEN, recipeAnisotropy, recipeConsts, recipeHasRelief, wovenRecipe } from '../src/core/pattern-recipe';
import { MATERIAL_PRESETS, materialPreset } from '../src/data/materials';
import { WEAVE_KEYS, WOVEN_DEFAULTS, WOVEN_LIMITS, WOVEN_WEAVES, weaveCode, weaveWarpShare } from '../src/data/weaves';
import { defaultCamera, defaultEnvironment, defaultFloor, defaultRender, materialToRsb, patternToRsb, projectScene, writeRsb, type RsbScene } from '../src/io/rsb';
import { ENGINE_FEATURE_WOVEN, readsWoven } from '../src/render/engine';
import { applyMaterial } from '../src/render/materials';
import { STRINGS } from '../src/ui/strings';
import { exampleStore } from './helpers';
import { readPattern, sections } from './rsb-reader';
import { fnv1a, loadRt, pinned, renderWithPasses, resolveRgb, RT_WASM } from './wasm-engine';
import wovenSource from '../engine/crates/rt-core/src/pattern/woven.rs?raw';
import libSource from '../engine/crates/rt-core/src/lib.rs?raw';

/** The woven presets of the catalogue (keys are stable: added, never renamed). */
const WOVEN_KEYS = ['WOVEN_POPLIN', 'WOVEN_TWILL', 'WOVEN_DENIM', 'WOVEN_SATIN', 'WOVEN_PANAMA', 'WOVEN_TWEED', 'WOVEN_JERSEY', 'WOVEN_GABARDINE'];
/** M5b adds four fuzzy ones after them. */
const FUZZY_KEYS = ['WOVEN_VELVET', 'WOVEN_FLANNEL', 'WOVEN_FELT', 'WOVEN_TENNIS_FELT'];

const text = (lang: 'en' | 'es', key: string): string | undefined => (STRINGS[lang] as Record<string, string>)[key];

describe('M5a weaves', () => {
  it('have stable keys and the engine’s numbers: its enum, its periods and its warp shares', () => {
    expect(WEAVE_KEYS).toEqual(['PLAIN', 'TWILL21', 'TWILL31', 'SATIN5', 'BASKET', 'HERRINGBONE', 'KNIT', 'GABARDINE']);
    expect(WOVEN_WEAVES.map((w) => w.code)).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
    // rt_core::pattern::woven: `Weave::from_u32`, `period` and `warp_share`, by the name of each variant.
    const name = (key: string) => key[0] + key.slice(1).toLowerCase();
    const decode = [...wovenSource.matchAll(/^\s+(\d) => Weave::(\w+),$/gm)].map((m) => [Number(m[1]), m[2]]);
    for (const w of WOVEN_WEAVES) {
      if (w.code === 0) continue;
      expect(decode, w.key).toContainEqual([w.code, name(w.key)]);
    }
    expect(decode).toHaveLength(7);
    const periods = [...wovenSource.matchAll(/^\s+(Weave::\w+(?: \| Weave::\w+)*) => \((\d+), (\d+)\),$/gm)];
    for (const w of WOVEN_WEAVES) {
      const row = periods.find((p) => p[1].split(' | ').includes(`Weave::${name(w.key)}`));
      expect(row, w.key).toBeDefined();
      expect([Number(row![2]), Number(row![3])], w.key).toEqual([...w.period]);
    }
    const shareFn = wovenSource.slice(wovenSource.indexOf('pub fn warp_share'), wovenSource.indexOf('pub fn warp_up'));
    const shares = new Map([...shareFn.matchAll(/^\s+Weave::(\w+) => (0\.\d+),$/gm)].map((m) => [m[1], Number(m[2])]));
    for (const w of WOVEN_WEAVES) expect(shares.get(name(w.key)) ?? 0.5, w.key).toBe(w.warpShare);
  });

  it('decode with a fallback for the keys of a later version', () => {
    expect(weaveCode('SATIN5')).toBe(3);
    expect(weaveCode('A_WEAVE_OF_THE_FUTURE')).toBe(0);
    expect(weaveCode(undefined)).toBe(0);
    expect(weaveWarpShare('TWILL31')).toBe(0.685);
    expect(weaveWarpShare('?')).toBe(0.5);
  });

  it('are labelled in both languages in the select, with the strings the inspector looks up', () => {
    for (const w of WOVEN_WEAVES) {
      expect(w.label.en && w.label.es, w.key).toBeTruthy();
      expect(text('en', `weaveType.${w.key}`), w.key).toBe(w.label.en);
      expect(text('es', `weaveType.${w.key}`), w.key).toBe(w.label.es);
    }
  });
});

describe('M5a catalogue', () => {
  it('adds eight woven fabrics to the fabrics, one of each weave, keeping every older key', () => {
    const woven = MATERIAL_PRESETS.filter((m) => m.family === 'WOVEN');
    expect(woven.map((m) => m.key)).toEqual([...WOVEN_KEYS, ...FUZZY_KEYS]);
    for (const m of woven) expect(m.category, m.key).toBe('FABRIC');
    expect(new Set(woven.map((m) => m.params.weaveType)).size).toBe(8);
    for (const old of ['COTTON', 'LINEN', 'TWILL', 'DENIM', 'SATIN', 'CANVAS', 'VELVET', 'FELT', 'KNIT', 'MESH', 'MICROFIB', 'CARBON']) {
      expect(MATERIAL_PRESETS.find((m) => m.key === old), old).toBeDefined();
    }
    // The simple cloth of E6 stays what it was.
    expect(materialPreset('DENIM')!.family).toBe('FABRIC');
  });

  it('keeps every parameter of every woven fabric inside the limits of the inspector', () => {
    const specs = FAMILY_PARAMS.WOVEN;
    for (const key of WOVEN_KEYS) {
      const p = materialPreset(key)!.params;
      for (const s of specs) {
        if (s.kind === 'number') {
          const v = (p[s.key] ?? s.fallback) as number;
          expect(v, `${key} ${s.key}`).toBeGreaterThanOrEqual(s.min!);
          expect(v, `${key} ${s.key}`).toBeLessThanOrEqual(s.max!);
        }
        if (s.kind === 'select') expect(s.options, `${key} ${s.key}`).toContain(p[s.key] ?? s.fallback);
      }
      for (const c of [p.threadColor1, p.threadColor2] as unknown as number[][]) expect(c.every((x) => x >= 0 && x <= 1), key).toBe(true);
    }
  });

  it('has a string in both languages for every control of the family, its tip and its name', () => {
    for (const s of FAMILY_PARAMS.WOVEN) {
      expect(text('en', `param.${s.key}`), s.key).toBeTruthy();
      expect(text('es', `param.${s.key}`), s.key).toBeTruthy();
      if (s.tip) {
        expect(text('en', s.tip), s.tip).toBeTruthy();
        expect(text('es', s.tip), s.tip).toBeTruthy();
      }
    }
    expect(text('en', 'family.WOVEN')).toBeTruthy();
    expect(text('es', 'family.WOVEN')).toBeTruthy();
  });

  it('shows the controls a photographer reaches for, in an order that starts with the colours and the weave', () => {
    const inst = instanceFromPreset('m', 'WOVEN_SATIN', 100)!;
    expect(visibleParams(inst).map((s) => s.key)).toEqual([
      'threadColor1', 'threadColor2', 'weaveType', 'warpCount', 'weftCount', 'threadWidth', 'yarnTwist', 'weaveDepth', 'fibreRoughness', 'highlightWidth', 'sheen', 'frayed', 'fuzzAmount', 'fuzzLengthMm', 'fuzzLean',
    ]);
    expect(visibleParams(inst).every((s) => paramEnabled(inst, s))).toBe(true);
    // What the Fast preview draws (roughness and sheen) and what only the engine does.
    const by = Object.fromEntries(FAMILY_PARAMS.WOVEN.map((s) => [s.key, s]));
    expect(by.fibreRoughness.preview && by.sheen.preview).toBe(true);
    for (const k of ['weaveType', 'warpCount', 'weftCount', 'threadWidth', 'yarnTwist', 'weaveDepth', 'highlightWidth', 'frayed']) expect(by[k].engine, k).toBe(true);
  });
});

describe('M5a recipe', () => {
  it('lays a fabric out in PATN: colours, the warp pitch, then relief, twist, the weft pitch, width, roughness, highlight, sheen and wear', () => {
    const r = wovenRecipe({ ...materialPreset('WOVEN_TWEED')!.params }, 9);
    expect(r.kind).toBe(PATTERN_WOVEN);
    expect(r.kind).toBe(3);
    expect(r.colorA).toEqual([0.4, 0.32, 0.22]);
    expect(r.colorB).toEqual([0.14, 0.11, 0.08]);
    // 18 warp threads per cm: 10 / 18 mm; 16 weft: 10 / 16.
    expect(r.scaleMm).toBeCloseTo(10 / 18, 6);
    expect(r.params).toHaveLength(PATN_PARAMS);
    expect(r.params.slice(0, 8)).toEqual([0.65, 1, 10 / 16, 0.8, 0.7, 0.55, 0.35, 0.25].map((x, i) => (i === 2 ? expect.closeTo(x, 6) : x)));
    expect(r.params.slice(8)).toEqual(new Array(8).fill(0));
    expect(r.variant).toBe(weaveCode('HERRINGBONE'));
    expect(r.seed).toBe(9);
    expect(recipeConsts(r)).toHaveLength(25);
  });

  it('clamps what it is given and falls back to the defaults for what it is not', () => {
    const r = wovenRecipe({ warpCount: 5000, weftCount: 0, threadWidth: 2, weaveDepth: 9, yarnTwist: -1, fibreRoughness: 3, highlightWidth: 7, sheen: 2, frayed: 4, weaveType: 'NOPE' }, 0);
    expect(r.scaleMm).toBeCloseTo(10 / WOVEN_LIMITS.count.max, 6);
    expect(r.params[2]).toBeCloseTo(10 / WOVEN_LIMITS.count.min, 6);
    expect([r.params[0], r.params[1], r.params[3], r.params[4], r.params[5], r.params[6], r.params[7]]).toEqual([1, 0, WOVEN_LIMITS.threadWidth.max, 1, 1, 1, 1]);
    expect(r.variant).toBe(0);
    const d = wovenRecipe({}, 0);
    expect(d.scaleMm).toBeCloseTo(10 / WOVEN_DEFAULTS.warpCount, 6);
    expect(d.params[3]).toBe(WOVEN_DEFAULTS.threadWidth);
    expect(d.params[6]).toBe(WOVEN_DEFAULTS.sheen);
  });

  it('says it has a relief and an anisotropy the way the engine reads them', () => {
    const r = wovenRecipe(materialPreset('WOVEN_SATIN')!.params, 0);
    expect(recipeHasRelief(r)).toBe(true);
    expect(recipeHasRelief(wovenRecipe({ weaveDepth: 0 }, 0))).toBe(false);
    expect(recipeAnisotropy(r)).toBeCloseTo(1 - 0.12, 6);
    expect(recipeAnisotropy(wovenRecipe({ highlightWidth: 1 }, 0))).toBe(0);
  });

  it('is the pattern of a woven material, and of none that has a graph or another family', () => {
    const inst = instanceFromPreset('m', 'WOVEN_DENIM', 100)!;
    const p = patternToRsb(inst, 100, 4)!;
    expect(p.kind).toBe(PATTERN_WOVEN);
    expect(p.material).toBe(4);
    expect(p.variant).toBe(weaveCode('TWILL31'));
    expect(patternToRsb({ ...inst, graph: {} as never }, 100, 0)).toBeNull();
    expect(patternToRsb(instanceFromPreset('m', 'DENIM', 100)!, 100, 0)!.kind).toBe(2);
    expect(patternToRsb(instanceFromPreset('m', 'ALU_ANOD', 100)!, 100, 0)).toBeNull();
  });

  it('writes one yarn in four weaves as four patterns that differ in their weave and in nothing else', () => {
    const base = instanceFromPreset('m', 'WOVEN_POPLIN', 100)!;
    const made = ['PLAIN', 'TWILL21', 'TWILL31', 'SATIN5'].map((weaveType) => patternToRsb({ ...base, params: { ...base.params, weaveType } }, 100, 0)!);
    expect(made.map((p) => p.variant)).toEqual([0, 1, 2, 3]);
    for (const p of made) expect({ ...p, variant: 0 }).toEqual({ ...made[0], variant: 0 });
  });

  it('writes the material as what an engine without the woven material draws: the mean colour and the fibres’ roughness', () => {
    const inst = instanceFromPreset('m', 'WOVEN_SATIN', 100)!;
    const m = materialToRsb(inst);
    const [a, b, w] = [inst.params.threadColor1 as unknown as number[], inst.params.threadColor2 as unknown as number[], weaveWarpShare('SATIN5')];
    for (let i = 0; i < 3; i++) expect(m.baseColor[i]).toBeCloseTo(a[i] * w + b[i] * (1 - w), 6);
    expect(m.roughness).toBeCloseTo(0.22, 6);
    expect(wovenMeanColor(inst.params)).toEqual(m.baseColor);
  });

  it('goes through the RSB file: a PATN of kind 3 right after its material', () => {
    const inst = instanceFromPreset('m', 'WOVEN_TWILL', 100)!;
    const scene: RsbScene = {
      camera: defaultCamera(),
      materials: [materialToRsb(inst)],
      patterns: [patternToRsb(inst, 100, 0)!],
      meshes: [],
      instances: null,
      lights: [],
      environment: defaultEnvironment(),
      floor: defaultFloor(),
      render: defaultRender(),
      bitmaps: [],
    };
    const read = sections(writeRsb(scene)).filter((s) => s.tag === 'PATN').map((s) => readPattern(s.payload));
    expect(read).toHaveLength(1);
    expect(read[0].kind).toBe(3);
    expect(read[0].variant).toBe(weaveCode('TWILL21'));
    expect(read[0].scaleMm).toBeCloseTo(10 / 44, 5);
    expect(read[0].params[2]).toBeCloseTo(10 / 34, 5);
  });

  it('is in the scene a project writes for the engine, for a part that wears it', () => {
    const { store, ids } = exampleStore();
    const part = ids.BODY ?? Object.values(store.get().scene.nodes).find((n) => n.material)!.id;
    store.dispatch({ type: 'material/assign', preset: 'WOVEN_SATIN', targets: [part], mode: 'REPLACE' });
    const { scene } = projectScene(store.get(), { width: 64, height: 48, maxSamples: 1, maxSeconds: 0 });
    expect(scene.patterns?.some((p) => p.kind === PATTERN_WOVEN && p.variant === 3)).toBe(true);
  });
});

describe('M5a through the store', () => {
  it('assigns a woven fabric to a part, edits its parameters and undoes each step', () => {
    const { store, ids } = exampleStore();
    const part = ids.BODY ?? Object.values(store.get().scene.nodes).find((n) => n.material)!.id;
    const before = store.get().scene.nodes[part].material!;
    store.dispatch({ type: 'material/assign', preset: 'WOVEN_TWEED', targets: [part], mode: 'REPLACE' });
    const id = store.get().scene.nodes[part].material!;
    expect(store.get().materials[id].family).toBe('WOVEN');
    expect(store.get().materials[id].params.weaveType).toBe('HERRINGBONE');
    store.dispatch({ type: 'material/setParam', id, key: 'weaveType', value: 'SATIN5' });
    store.dispatch({ type: 'material/setParam', id, key: 'sheen', value: 0.9 });
    expect(store.get().materials[id].params.weaveType).toBe('SATIN5');
    expect(store.get().materials[id].params.sheen).toBe(0.9);
    store.undo();
    expect(store.get().materials[id].params.sheen).toBe(materialPreset('WOVEN_TWEED')!.params.sheen);
    expect(store.get().materials[id].params.weaveType).toBe('SATIN5');
    store.undo();
    expect(store.get().materials[id].params.weaveType).toBe('HERRINGBONE');
    store.undo();
    expect(store.get().scene.nodes[part].material).toBe(before);
    store.redo();
    expect(store.get().materials[store.get().scene.nodes[part].material!].family).toBe('WOVEN');
  });

  it('survives a trip through a saved project', async () => {
    const { serializeProject, loadProject } = await import('../src/io/project');
    const { store, ids } = exampleStore();
    const part = ids.BODY ?? Object.values(store.get().scene.nodes).find((n) => n.material)!.id;
    store.dispatch({ type: 'material/assign', preset: 'WOVEN_GABARDINE', targets: [part], mode: 'REPLACE' });
    const id = store.get().scene.nodes[part].material!;
    store.dispatch({ type: 'material/setParam', id, key: 'frayed', value: 0.4 });
    const back = loadProject(await serializeProject(store.get()).text());
    const m = back.state.materials[back.state.scene.nodes[part].material!];
    expect(m.family).toBe('WOVEN');
    expect(m.params.frayed).toBe(0.4);
    expect(m.params.weaveType).toBe('GABARDINE');
  });
});

describe('M5a in the Fast preview', () => {
  it('shows the mean colour, the fibres’ roughness and, as three.js’s sheen, their glow in the thread’s colour', () => {
    const inst = instanceFromPreset('m', 'WOVEN_SATIN', 100)!;
    const m = new THREE.MeshPhysicalMaterial();
    applyMaterial(m, inst, 100);
    expect(m.roughness).toBeCloseTo(0.22, 6);
    expect(m.sheen).toBeCloseTo(0.35, 6);
    const want = wovenMeanColor(inst.params);
    // three.js holds colours in the working space: back to linear for the comparison.
    const lin = new THREE.Color().copy(m.color);
    expect(lin.r).toBeCloseTo(want[0], 3);
    expect(lin.g).toBeCloseTo(want[1], 3);
    // The sheen is paler than the thread but of its hue: red stays the strongest channel.
    expect(m.sheenColor.r).toBeGreaterThan(m.sheenColor.g);
    expect(m.sheenColor.r).toBeGreaterThan(m.color.r);
    // A material of another family left no sheen behind.
    applyMaterial(m, instanceFromPreset('m', 'ALU_ANOD', 100)!, 100);
    expect(m.sheen).toBe(0);
  });
});

describe('M5a feature bit', () => {
  it('is bit 24 of the engine’s features, in the page and in rt-core', () => {
    expect(ENGINE_FEATURE_WOVEN).toBe(1 << 24);
    expect(readsWoven(16777216 | 1)).toBe(true);
    expect(readsWoven(16777215)).toBe(false);
    expect(readsWoven(undefined)).toBe(false);
    expect(libSource).toMatch(/pub const FEATURE_WOVEN: u32 = 16777216;/);
    // (S8 and M7 added bits after it, so it is no longer the last of the list.)
    expect(libSource).toMatch(/\|\s+FEATURE_WOVEN\b/);
  });
});

const live = RT_WASM ? describe : describe.skip;
live('M5a through the page’s code (the real rt.wasm)', () => {
  it('reports the woven bit and renders the M5a scene to rt-core’s pinned image', async () => {
    // tests/fixtures/m5a.rsb is `rt --write-m5a-example`: a satin cushion, a herringbone ball and a knit one.
    const rt = await loadRt();
    expect(((rt as unknown as { rt_features(): number }).rt_features() & 16777216) !== 0).toBe(true);
    const rsb = new Uint8Array(readFileSync('tests/fixtures/m5a.rsb'));
    const { image } = renderWithPasses(rt, rsb, 160, 120, 4, 0);
    expect(fnv1a(resolveRgb(image, 4))).toBe(pinned('engine/crates/rt-core/src/render.rs', 'PINNED_M5A_WOVEN_4SPP'));
  }, 120_000);
});
