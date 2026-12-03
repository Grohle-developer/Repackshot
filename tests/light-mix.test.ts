// Light groups after the render (phase K8): who is in each group, the mix as a linear combination, the scene a mix makes,
// what the RSB says, and, with the real rt.wasm, the roadmap's two acceptances on a project: the groups add up to the
// render (±1e-4), and the mix is the render of the scene it was applied to (±2 %).

import { describe, expect, it } from 'vitest';
import { applyMix, groupIndexes, isNeutral, lightGroupsOf, lightPassKeys, MAX_LIGHT_GROUPS, mixFactor, mixPlanes, type LightMix } from '../src/core/light-mix';
import { passMask, PASS_KEYS } from '../src/core/passes';
import { createInitialState, createStore, type ProjectState } from '../src/core/store';
import { projectScene, writeRsb } from '../src/io/rsb';
import { parseProject, serializeProject } from '../src/io/project';
import { ENGINE_FEATURE_LIGHT_GROUPS, ENGINE_FEATURE_PATH_PASSES, readsLightGroups, readsPathPasses } from '../src/render/engine';
import { passScene } from './browser/pass-scene';
import { loadRt, renderWithPasses, RT_WASM } from './wasm-engine';

const W = 96;
const H = 54;

/** The X4 scene under a three-light setup, its lights all on. */
function scene(): ProjectState {
  const store = createStore(passScene(W, H));
  store.dispatch({ type: 'studio/setSetup', key: 'THREE_POINT' });
  const s = store.get();
  return { ...s, environment: { ...s.environment, kind: 'STUDIO', strength: 0.6, background: 'ENVIRONMENT' } };
}
const text = (b: Uint8Array) => Array.from(b, (v) => String.fromCharCode(v)).join('');
const lit = (s: ProjectState) => s.studio.lights.filter((l) => l.enabled && l.power > 0);

describe('the groups of a scene', () => {
  it('are the environment, the emissive parts and each light on its own, in the order of their planes', () => {
    const s = scene();
    const ids = lit(s).map((l) => l.id);
    expect(ids.length).toBeGreaterThan(1);
    const groups = lightGroupsOf(s);
    expect(groups.map((g) => g.key)).toEqual(['ENVIRONMENT', 'EMITTERS', ...ids.map((id) => `LIGHT:${id}`)]);
    expect(lightPassKeys(groups)).toEqual(groups.map((_, i) => `light${i + 1}`));
    const at = groupIndexes(groups);
    expect([at.environment, at.emitters, at.light(ids[1])]).toEqual([0, 1, 3]);
  });

  it('gather the lights put in a letter, leave out the ones that are off, and keep a plane for a background that lights nothing', () => {
    const s = scene();
    const lights = s.studio.lights.map((l, i) => ({ ...l, enabled: true, power: 10, group: (i < 2 ? 'B' : undefined) as 'B' | undefined }));
    lights[2] = { ...lights[2], enabled: false };
    const groups = lightGroupsOf({ studio: { ...s.studio, lights }, environment: { ...s.environment, background: 'COLOR' } });
    expect(groups[2]).toEqual({ key: 'GROUP:B', kind: 'LIGHTS', lights: [lights[0].id, lights[1].id] });
    expect(groups.some((g) => g.lights.includes(lights[2].id))).toBe(false);
    expect(groups.at(-1)!.kind).toBe('BACKDROP');
    expect(groupIndexes(groups).backdrop).toBe(groups.length - 1);
  });

  it('are never more than the engine’s eight planes: the last one is the rest, and no light is lost', () => {
    const s = scene();
    const lights = Array.from({ length: 12 }, (_, i) => ({ ...s.studio.lights[0], id: `l${i}`, enabled: true, power: 1 }));
    for (const background of ['ENVIRONMENT', 'GRADIENT'] as const) {
      const groups = lightGroupsOf({ studio: { ...s.studio, lights }, environment: { ...s.environment, background } });
      expect(groups).toHaveLength(MAX_LIGHT_GROUPS);
      expect(groups.flatMap((g) => g.lights)).toEqual(lights.map((l) => l.id));
      expect(groups.filter((g) => g.key === 'REST')).toHaveLength(1);
    }
  });

  it('the group of a light goes through the project file', async () => {
    const s = scene();
    const store = createStore(s);
    store.dispatch({ type: 'studio/setLight', id: s.studio.lights[0].id, patch: { group: 'C' } });
    const back = parseProject(await serializeProject(store.get()).text());
    expect(back.studio.lights[0].group).toBe('C');
    expect(createInitialState().studio.lights.every((l) => l.group === undefined)).toBe(true);
  });
});

describe('the mix', () => {
  it('is the linear combination of the planes: intensity for the environment, intensity and colour for the rest, nothing for the background', () => {
    const groups = [
      { key: 'ENVIRONMENT', kind: 'ENVIRONMENT' as const, lights: [] },
      { key: 'LIGHT:a', kind: 'LIGHTS' as const, lights: ['a'] },
      { key: 'BACKDROP', kind: 'BACKDROP' as const, lights: [] },
    ];
    const mix: LightMix = { ENVIRONMENT: { intensity: 2, color: [0, 1, 0] }, 'LIGHT:a': { intensity: 0.5, color: [1, 0.5, 0] }, BACKDROP: { intensity: 9, color: [0, 0, 0] } };
    expect(groups.map((g) => mixFactor(g, mix))).toEqual([[2, 2, 2], [0.5, 0.25, 0], [1, 1, 1]]);
    const planes = [Float32Array.from([1, 1, 1, 0, 0, 1]), Float32Array.from([2, 4, 8, 0, 0, 0]), Float32Array.from([0, 0, 0, 8, 8, 8])];
    expect([...mixPlanes(groups, planes, mix)]).toEqual([3, 3, 2, 1, 8, 8, 10, 1]);
    expect([...mixPlanes(groups, planes, {})]).toEqual([3, 5, 9, 1, 8, 8, 9, 1]);
    expect([isNeutral(groups, {}), isNeutral(groups, { BACKDROP: mix.BACKDROP }), isNeutral(groups, mix)]).toEqual([true, true, false]);
  });

  it('applied, it multiplies the power and the colour of the lights, the environment and the emissive materials, in one undo', () => {
    const s = scene();
    const [a, b] = lit(s);
    const groups = lightGroupsOf(s);
    const mix: LightMix = { ENVIRONMENT: { intensity: 0.5, color: [1, 1, 1] }, [`LIGHT:${a.id}`]: { intensity: 3, color: [1, 1, 1] }, [`LIGHT:${b.id}`]: { intensity: 2, color: [1, 0.5, 0.25] } };
    const store = createStore(s);
    const before = store.get();
    store.dispatch({ type: 'studio/applyMix', groups, mix });
    const after = store.get();
    const light = (id: string) => after.studio.lights.find((l) => l.id === id)!;
    expect(after.environment.strength).toBeCloseTo(0.3, 9);
    // White: the power alone; the light keeps its temperature and its very colour.
    expect([light(a.id).power, light(a.id).kelvin, light(a.id).color]).toEqual([a.power * 3, a.kelvin, a.color]);
    expect(light(b.id).kelvin).toBeNull();
    [1, 0.5, 0.25].forEach((f, c) => expect(light(b.id).color[c] * light(b.id).power).toBeCloseTo(b.color[c] * b.power * f * 2, 6));
    store.undo();
    expect(store.get().studio).toBe(before.studio);
    expect(store.get().environment).toBe(before.environment);
    expect(applyMix(s, groups, {})).toBe(s);
    // Off: no power, and the colour is not lost.
    const off = applyMix(s, groups, { [`LIGHT:${b.id}`]: { intensity: 1, color: [0, 0, 0] } });
    expect(off.studio.lights.find((l) => l.id === b.id)).toMatchObject({ power: 0, color: b.color });
  });

  it('gives an emissive material its power, and its colour when the mix has one', () => {
    const s = scene();
    const id = Object.keys(s.materials)[0];
    const m = { ...s.materials[id], family: 'EMISSIVE' as const, graph: undefined, params: { emitKind: 'BLACKBODY' as const, temperature: 3000, emitPower: 40 } };
    const state = { ...s, materials: { ...s.materials, [id]: m } } as ProjectState;
    const groups = lightGroupsOf(state);
    expect(applyMix(state, groups, { EMITTERS: { intensity: 2, color: [1, 1, 1] } }).materials[id].params).toEqual({ emitKind: 'BLACKBODY', temperature: 3000, emitPower: 80 });
    const tinted = applyMix(state, groups, { EMITTERS: { intensity: 1, color: [0.5, 1, 1] } }).materials[id].params;
    expect(tinted.emitKind).toBe('COLOR');
    const rgb = projectScene(state, { width: 8, height: 8, maxSamples: 1, maxSeconds: 0 }).scene.materials.find((x) => x.emissionPower > 0);
    if (rgb) expect(tinted.emitColor![0] * (tinted.emitPower as number)).toBeCloseTo(rgb.emission[0] * 40 * 0.5, 4);
  });
});

describe('what the engine is told', () => {
  it('LGRP is written only with the passes of the groups, and changes nothing else of the file', () => {
    const s = scene();
    const view = { width: W, height: H, maxSamples: 1, maxSeconds: 0 };
    const plain = projectScene(s, view).scene;
    expect(plain.lightGroups).toBeUndefined();
    const keys = lightPassKeys(lightGroupsOf(s));
    const asked = projectScene(s, { ...view, passes: keys }).scene;
    expect(asked.lightGroups).toEqual({ environment: 0, backdrop: 0, lights: lit(s).map((_, i) => i + 2), materials: asked.materials.map(() => 1) });
    const bytes = writeRsb({ ...asked, render: { ...asked.render, passes: 0 } });
    expect(bytes.length).toBe(writeRsb(plain).length + 8 + 16 + 4 * (asked.lights.length + asked.materials.length));
    expect(text(bytes).includes('LGRP')).toBe(true);
    expect(text(writeRsb(plain)).includes('LGRP')).toBe(false);
  });

  it('an engine says with bit 16 that it has the groups and with bit 17 that it has the shadow and the reflection', () => {
    expect([ENGINE_FEATURE_LIGHT_GROUPS, ENGINE_FEATURE_PATH_PASSES]).toEqual([1 << 16, 1 << 17]);
    expect([readsLightGroups(undefined), readsLightGroups(32767), readsLightGroups(1 << 16), readsLightGroups(1 << 17)]).toEqual([false, false, true, false]);
    expect([readsPathPasses(32768), readsPathPasses(1 << 16), readsPathPasses(1 << 17)]).toEqual([false, false, true]);
  });
});

describe.skipIf(!RT_WASM)('with the real rt.wasm', () => {
  const render = async (s: ProjectState, samples: number, passes: (typeof PASS_KEYS)[number][], seed = 0) => {
    const rt = await loadRt();
    const { scene: rsb } = projectScene(s, { width: W, height: H, maxSamples: 1, maxSeconds: 0, seed, passes });
    return renderWithPasses(rt, writeRsb(rsb), W, H, samples, passMask(passes));
  };

  it('its features have bits 16 and 17', async () => {
    const rt = (await loadRt()) as unknown as { rt_features(): number };
    expect([readsLightGroups(rt.rt_features() >>> 0), readsPathPasses(rt.rt_features() >>> 0)]).toEqual([true, true]);
  });

  it('the groups of a project add up to its render (±1e-4), and the image is the one without them', async () => {
    const s = scene();
    const keys = lightPassKeys(lightGroupsOf(s));
    const { image, passes } = await render(s, 4, keys);
    const { image: plain } = await render(s, 4, []);
    expect(image.sum.every((v, i) => v === plain.sum[i])).toBe(true);
    const sum = mixPlanes(lightGroupsOf(s), keys.map((k) => passes[k]!), {});
    let worst = 0;
    for (let i = 0; i < W * H; i++) for (let c = 0; c < 3; c++) worst = Math.max(worst, Math.abs(sum[i * 4 + c] - image.sum[i * 4 + c] / 4) / Math.max(1, sum[i * 4 + c]));
    expect(worst).toBeLessThan(1e-4);
    expect(keys.filter((k) => passes[k]!.some((v) => v > 0)).length).toBeGreaterThanOrEqual(3);
  }, 120000);

  it('a mix is the render of the scene it was applied to (±2 % in blocks)', async () => {
    const s = scene();
    const groups = lightGroupsOf(s);
    const keys = lightPassKeys(groups);
    const [a, b] = lit(s);
    const mix: LightMix = { ENVIRONMENT: { intensity: 0.4, color: [1, 1, 1] }, [`LIGHT:${a.id}`]: { intensity: 1.8, color: [1, 0.6, 0.3] }, [`LIGHT:${b.id}`]: { intensity: 0.3, color: [0.4, 0.7, 1] } };
    const samples = 768;
    const { passes } = await render(s, samples, keys);
    const mixed = mixPlanes(groups, keys.map((k) => passes[k]!), mix);
    const { image } = await render(applyMix(s, groups, mix), samples, [], 7);
    // Blocks of 24 × 18 pixels; a pixel of the catcher is the background times a ratio the mix does not change, so the
    // blocks are compared where the parts fill the middle of the frame.
    let worst = 0;
    for (const [x0, y0] of [[24, 18], [48, 18], [24, 0], [48, 0]])
      for (let c = 0; c < 3; c++) {
        let m = 0;
        let r = 0;
        for (let y = y0; y < y0 + 18; y++)
          for (let x = x0; x < x0 + 24; x++) {
            m += mixed[(y * W + x) * 4 + c];
            r += image.sum[(y * W + x) * 4 + c] / samples;
          }
        worst = Math.max(worst, Math.abs(m - r) / r);
      }
    expect(worst).toBeLessThan(0.02);
  }, 600000);
});
