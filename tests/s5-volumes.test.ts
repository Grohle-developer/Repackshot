// Phase S5: the ambient volumes (haze, light shafts, ground fog). The catalogue (no longer coming soon), the effect as project
// data and through the store (undo, the preset change, the file), what the page sends the engine (the VOLM section, written only
// for an engine that reads it and only when a volume is on; no particles), what the card packs, the Fast approximation, and the
// words. The engine's own checks (the free flight against exp(-σd), the energy of a white haze, the fog's fall-off, a shaft behind
// a gap and none behind solid, determinism, off meaning unchanged) are in rt-core (render/s5_tests.rs); the card's, in
// tools/gpu-check.mjs.

import { afterEach, describe, expect, it } from 'vitest';
import { activeVolumes, effectParticles, fastFog, FOG_BOX_HEIGHTS, isVolumeEffect, makeEffect, normalizeEffects, requestedParticles, volumeBox, volumeFields } from '../src/core/effects';
import { createStore, type ProjectState } from '../src/core/store';
import { AVAILABLE_EFFECTS, EFFECT_PRESETS, effectPreset, isVolumeKind, VOLUME_ANISOTROPY_MAX, VOLUME_DENSITY_MAX } from '../src/data/effects';
import { loadProject, serializeProject } from '../src/io/project';
import { projectScene, TAG_VOLM, VOLM_BYTES, writeRsb } from '../src/io/rsb';
import { ENGINE_FEATURE_VOLUMES, readsVolumes } from '../src/render/engine';
import { geometryJob, gpuGaps, packGeometry, packScene, volumeBlock, VOLUME_FLOATS, type GpuScene } from '../src/render/gpu/scene';
import { setLang, STRINGS, t, type StringKey } from '../src/ui/strings';
import { GPU_CASES } from './browser/gpu-scene';
import { apply, exampleState } from './helpers';
import { sections as readSections } from './rsb-reader';

afterEach(() => setLang('en'));

const added = (s: ProjectState, preset = 'HAZE') => apply(s, { type: 'effect/add', preset: preset as never });
const view = (volumes: boolean) => ({ width: 64, height: 48, maxSamples: 4, maxSeconds: 0, ...(volumes ? { volumes: true } : {}) });

describe('the catalogue', () => {
  it('has haze, light shafts and ground fog, available, with a medium each and no coming soon', () => {
    expect(EFFECT_PRESETS.filter((p) => p.soon)).toEqual([]);
    for (const key of ['HAZE', 'LIGHT_SHAFTS', 'GROUND_FOG']) {
      const p = effectPreset(key)!;
      expect(AVAILABLE_EFFECTS).toContain(p);
      expect(isVolumeKind(key)).toBe(true);
      expect(p.volume!.density).toBeGreaterThan(0);
      expect(p.volume!.density).toBeLessThanOrEqual(VOLUME_DENSITY_MAX);
      expect(Math.abs(p.volume!.anisotropy)).toBeLessThanOrEqual(VOLUME_ANISOTROPY_MAX);
      expect(p.label.en && p.label.es && p.intent.en && p.intent.es).toBeTruthy();
      expect(p.intent.en + p.intent.es).not.toMatch(/phase S5|fase S5|soon|pronto/i);
    }
    // The keys and their FXAM codes are the ones declared before S5 (rule 7), and no particle preset is a volume.
    expect(['HAZE', 'LIGHT_SHAFTS', 'GROUND_FOG'].map((k) => effectPreset(k)!.code)).toEqual([9, 10, 11]);
    expect(AVAILABLE_EFFECTS.filter((p) => !isVolumeKind(p.key)).every((p) => !p.volume)).toBe(true);
    // Only the fog has a height; the shafts are denser and more forward than the haze.
    expect(effectPreset('GROUND_FOG')!.volume!.heightMm).toBeGreaterThan(0);
    expect(effectPreset('LIGHT_SHAFTS')!.volume!.density).toBeGreaterThan(effectPreset('HAZE')!.volume!.density);
    expect(effectPreset('LIGHT_SHAFTS')!.volume!.anisotropy).toBeGreaterThan(effectPreset('HAZE')!.volume!.anisotropy);
  });
});

describe('a volume as project data', () => {
  it('is added through the store, undoably, with the preset medium and no particles', () => {
    const store = createStore(exampleState());
    store.dispatch({ type: 'effect/add', preset: 'GROUND_FOG' });
    const e = store.get().effects[0];
    expect(e.preset).toBe('GROUND_FOG');
    expect(e.volume).toEqual(effectPreset('GROUND_FOG')!.volume);
    expect(isVolumeEffect(e)).toBe(true);
    expect(requestedParticles(store.get(), e)).toBe(0);
    expect(effectParticles(store.get(), e)).toBe(0);
    store.undo();
    expect(store.get().effects).toHaveLength(0);
    store.redo();
    expect(store.get().effects).toHaveLength(1);
  });

  it('a drag of the density is one undo entry, and what it is set to stays in range', () => {
    const store = createStore(added(exampleState()));
    const before = store.history().undo.length;
    const volume = store.get().effects[0].volume!;
    for (const density of [0.4, 0.5, 0.6]) store.dispatch({ type: 'effect/set', id: 'fx1', patch: { volume: { ...volume, density } }, gesture: 'g1' });
    expect(store.get().effects[0].volume!.density).toBe(0.6);
    expect(store.history().undo.length).toBe(before + 1);
    store.undo();
    expect(store.get().effects[0].volume).toEqual(volume);
    store.dispatch({ type: 'effect/set', id: 'fx1', patch: { volume: { ...volume, density: 1e9, anisotropy: 7, albedo: [2, -1, 0.5], heightMm: -4 } } });
    expect(store.get().effects[0].volume).toEqual({ density: VOLUME_DENSITY_MAX, anisotropy: VOLUME_ANISOTROPY_MAX, albedo: [1, 0, 0.5], heightMm: 0 });
  });

  it('changing between a volume and a particle preset gives or takes the medium', () => {
    let s = added(exampleState(), 'HAZE');
    s = apply(s, { type: 'effect/preset', id: 'fx1', preset: 'GROUND_FOG' });
    expect(s.effects[0].volume).toEqual(effectPreset('GROUND_FOG')!.volume);
    s = apply(s, { type: 'effect/preset', id: 'fx1', preset: 'SNOW' });
    expect(s.effects[0].volume).toBeUndefined();
    expect(requestedParticles(s, s.effects[0])).toBeGreaterThan(0);
    s = apply(s, { type: 'effect/preset', id: 'fx1', preset: 'LIGHT_SHAFTS' });
    expect(s.effects[0].volume).toEqual(effectPreset('LIGHT_SHAFTS')!.volume);
    expect(requestedParticles(s, s.effects[0])).toBe(0);
  });

  it('is saved with the project and opened again; a particle effect has no medium, and a bad one is brought back', async () => {
    let s = added(exampleState(), 'GROUND_FOG');
    s = added(s, 'DUST_MOTES');
    s = apply(s, { type: 'effect/set', id: 'fx1', patch: { volume: { density: 3.5, albedo: [0.9, 0.95, 1], anisotropy: -0.3, heightMm: 120 } } });
    const text = await serializeProject(s).text();
    const opened = loadProject(text).state;
    expect(opened.effects[0].volume).toEqual({ density: 3.5, albedo: [0.9, 0.95, 1], anisotropy: -0.3, heightMm: 120 });
    expect(opened.effects[1].volume).toBeUndefined();
    const file = JSON.parse(text);
    file.state.effects[0].volume = { density: 'thick', albedo: 'white', anisotropy: 5 };
    file.state.effects[1].volume = { density: 2 };
    const bad = loadProject(JSON.stringify(file)).state.effects;
    expect(bad[0].volume).toEqual({ density: effectPreset('GROUND_FOG')!.volume!.density, albedo: [1, 1, 1], anisotropy: VOLUME_ANISOTROPY_MAX, heightMm: 250 });
    expect(bad[1].volume).toBeUndefined();
  });

  it('a project saved before S5 opens as it was: no volume anywhere, the particles the same', async () => {
    const s = added(exampleState(), 'RAIN');
    const text = await serializeProject(s).text();
    expect(text).not.toContain('"volume"');
    expect(normalizeEffects(JSON.parse(text).state.effects, s)).toEqual(s.effects);
  });
});

describe('the box and the numbers the engine gets', () => {
  it('turns the density per metre into the extinction per millimetre, and keeps the albedo and the anisotropy in range', () => {
    const s = added(exampleState(), 'HAZE');
    const f = volumeFields(s, s.effects[0])!;
    expect(f.kind).toBe(0);
    expect(f.sigmaT).toBeCloseTo(effectPreset('HAZE')!.volume!.density / 1000, 12);
    expect(f.g).toBe(effectPreset('HAZE')!.volume!.anisotropy);
    expect(f.height).toBe(0);
    const off = apply(s, { type: 'effect/set', id: 'fx1', patch: { enabled: false } });
    expect(volumeFields(off, off.effects[0])).toBeNull();
    const none = apply(s, { type: 'effect/set', id: 'fx1', patch: { volume: { ...s.effects[0].volume!, density: 0 } } });
    expect(volumeFields(none, none.effects[0])).toBeNull();
    expect(activeVolumes(none)).toEqual([]);
  });

  it('is a box around the set that takes the camera in, from the floor up', () => {
    const s = added(exampleState(), 'HAZE');
    const eye: [number, number, number] = [3000, -4000, 900];
    const near = volumeBox(s, s.effects[0]);
    const withEye = volumeBox(s, s.effects[0], eye);
    expect(near.min[2]).toBe(0);
    for (let k = 0; k < 3; k++) {
      expect(withEye.min[k]).toBeLessThanOrEqual(Math.min(near.min[k], eye[k]));
      expect(withEye.max[k]).toBeGreaterThanOrEqual(Math.max(near.max[k], eye[k]));
    }
    // A box of its own is the one asked for.
    const own = apply(s, { type: 'effect/set', id: 'fx1', patch: { region: { ...s.effects[0].region, mode: 'BOX', center: [0, 0, 500], size: [800, 600, 1000] } } });
    expect(volumeBox(own, own.effects[0], eye)).toEqual({ min: [-400, -300, 0], max: [400, 300, 1000] });
  });

  it('puts the fog on the floor and ends its box where it has thinned out', () => {
    const s = added(exampleState(), 'GROUND_FOG');
    const f = volumeFields(s, s.effects[0], [0, -2000, 500])!;
    expect(f.kind).toBe(1);
    expect(f.baseZ).toBe(0);
    expect(f.height).toBe(effectPreset('GROUND_FOG')!.volume!.heightMm);
    expect(f.max[2]).toBeLessThanOrEqual(f.height * FOG_BOX_HEIGHTS);
    expect(f.min[2]).toBe(0);
  });

  it('uses at most four volumes, in the order they were added', () => {
    let s = exampleState();
    for (const k of ['HAZE', 'GROUND_FOG', 'LIGHT_SHAFTS', 'HAZE', 'GROUND_FOG']) s = added(s, k);
    expect(activeVolumes(s)).toHaveLength(4);
  });
});

describe('what the page sends the engine', () => {
  it('writes one VOLM section for each volume, for an engine that reads them, and no particles', () => {
    let s = added(exampleState(), 'HAZE');
    s = added(s, 'GROUND_FOG');
    const { scene } = projectScene(s, view(true));
    expect(scene.volumes).toHaveLength(2);
    expect(scene.effects ?? []).toHaveLength(0);
    const sections = readSections(writeRsb(scene));
    const volm = sections.filter((x) => x.tag === TAG_VOLM);
    expect(volm).toHaveLength(2);
    for (const v of volm) expect(v.payload.byteLength).toBe(VOLM_BYTES);
    const [haze, fog] = volm.map((v) => v.payload);
    const f = scene.volumes!;
    expect([haze.getUint32(0, true), fog.getUint32(0, true)]).toEqual([0, 1]);
    expect(haze.getFloat32(32, true)).toBeCloseTo(f[0].sigmaT, 9);
    expect([haze.getFloat32(36, true), haze.getFloat32(40, true), haze.getFloat32(44, true)]).toEqual([1, 1, 1]);
    expect(haze.getFloat32(48, true)).toBeCloseTo(f[0].g, 6);
    expect(fog.getFloat32(52, true)).toBe(0);
    expect(fog.getFloat32(56, true)).toBe(effectPreset('GROUND_FOG')!.volume!.heightMm);
    // The box is in the file as it is in the scene.
    for (let k = 0; k < 3; k++) {
      expect(haze.getFloat32(8 + 4 * k, true)).toBeCloseTo(f[0].min[k], 3);
      expect(haze.getFloat32(20 + 4 * k, true)).toBeCloseTo(f[0].max[k], 3);
    }
  });

  it('writes none for an engine that does not read them, and none when nothing is on: the bytes of before', () => {
    const plain = writeRsb(projectScene(exampleState(), view(true)).scene);
    const s = added(exampleState(), 'HAZE');
    expect(projectScene(s, view(false)).scene.volumes).toBeUndefined();
    expect(writeRsb(projectScene(s, view(false)).scene)).toEqual(plain);
    const off = apply(s, { type: 'effect/set', id: 'fx1', patch: { enabled: false } });
    expect(writeRsb(projectScene(off, view(true)).scene)).toEqual(plain);
    expect(readSections(plain).some((x) => x.tag === TAG_VOLM)).toBe(false);
    // And a volume leaves the particles' sections as they were.
    const mixed = apply(added(s, 'DUST_MOTES'), { type: 'effect/set', id: 'fx2', patch: { seed: 9 } });
    const only = apply(added(exampleState(), 'DUST_MOTES'), { type: 'effect/set', id: 'fx1', patch: { seed: 9 } });
    const tags = (state: ProjectState) => readSections(writeRsb(projectScene(state, view(true)).scene)).map((x) => x.tag);
    expect(tags(mixed).filter((x) => x === 'FXAM')).toEqual(tags(only).filter((x) => x === 'FXAM'));
  });

  it('knows which engines read it: bit 22', () => {
    expect(ENGINE_FEATURE_VOLUMES).toBe(4194304);
    expect(readsVolumes(4194304 | 1)).toBe(true);
    expect(readsVolumes(2097151)).toBe(false);
    expect(readsVolumes(undefined)).toBe(false);
  });
});

describe('what the card packs', () => {
  const room = (name: string): GpuScene => GPU_CASES[name]() as unknown as GpuScene;
  const pack = (s: GpuScene) => packScene(s, packGeometry(geometryJob(s)));

  it('lays the volumes out in 16 floats each, in the order the shader reads them', () => {
    const block = volumeBlock(room('groundFog'));
    expect(block).toHaveLength(VOLUME_FLOATS);
    // kind, g, extinction, the floor; the box's minimum and the height; its maximum; the albedo.
    expect([...block.slice(0, 4)]).toEqual([1, Math.fround(0.2), Math.fround(0.005), 0]);
    expect([...block.slice(4, 8)]).toEqual([-700, -800, 0, 40]);
    expect([...block.slice(8, 11)]).toEqual([700, 500, 400]);
    expect([...block.slice(12, 15)]).toEqual([1, 1, 1]);
  });

  it('leaves out what does nothing, takes four at most and clamps the anisotropy', () => {
    const v = (patch: object) => ({ kind: 0, min: [0, 0, 0], max: [1, 1, 1], sigmaT: 0.001, albedo: [1, 1, 1], g: 0.3, baseZ: 0, height: 0, ...patch });
    const some = (list: object[]) => volumeBlock({ volumes: list } as never);
    expect(some([v({ sigmaT: 0 }), v({ max: [0, 1, 1] }), v({ kind: 1, height: 0 }), v({ sigmaT: NaN })])).toHaveLength(0);
    expect(some(Array.from({ length: 6 }, () => v({})))).toHaveLength(4 * VOLUME_FLOATS);
    expect(some([v({ g: 3 })])[1]).toBeCloseTo(0.9, 6);
    expect(volumeBlock({} as never)).toHaveLength(0);
  });

  it('the shader is on for a scene with a volume and off for one without, and the card draws them (no gap)', () => {
    for (const name of ['hazeStudio', 'shaftsWindow', 'shaftsBlind', 'groundFog', 'hazeGlass']) expect(gpuGaps(room(name)), name).toEqual([]);
    for (const name of ['hazeStudio', 'shaftsWindow', 'groundFog']) expect(pack(room(name)).features.VOLUMES, name).toBe(true);
    expect(pack(GPU_CASES.linkNone() as unknown as GpuScene).features.VOLUMES).toBe(false);
    // The numbers are at the end of the tables, where the uniforms say.
    const packed = pack(room('hazeStudio'));
    const at = packed.uniforms[packed.uniforms.length - 12];
    expect(at).toBe(packed.tables.length - VOLUME_FLOATS);
    expect(packed.uniforms[packed.uniforms.length - 11]).toBe(1);
  });
});

describe('Fast', () => {
  it('draws haze and ground fog as a fog and the light shafts not at all, and says so', () => {
    expect(fastFog(exampleState())).toBeNull();
    const haze = fastFog(added(exampleState(), 'HAZE'))!;
    expect(haze).toMatchObject({ haze: true, fog: false, shafts: false });
    expect(haze.density).toBeCloseTo(effectPreset('HAZE')!.volume!.density / 1000, 12);
    const shafts = fastFog(added(exampleState(), 'LIGHT_SHAFTS'))!;
    expect(shafts).toMatchObject({ haze: false, fog: false, shafts: true });
    expect(shafts.density).toBe(0);
    // Ground fog counts for the share of the set's height it reaches.
    const s = added(exampleState(), 'GROUND_FOG');
    const fog = fastFog(s)!;
    expect(fog.fog).toBe(true);
    expect(fog.density).toBeGreaterThan(0);
    expect(fog.density).toBeLessThan(effectPreset('GROUND_FOG')!.volume!.density / 1000 + 1e-12);
    // Off, or without density: nothing.
    expect(fastFog(apply(s, { type: 'effect/set', id: 'fx1', patch: { enabled: false } }))).toBeNull();
    // Haze and fog together add.
    const both = fastFog(added(s, 'HAZE'))!;
    expect(both.density).toBeCloseTo(haze.density + fog.density, 12);
  });
});

describe('the words', () => {
  const keys = (Object.keys(STRINGS.en) as StringKey[]).filter((k) => /^ambient\.volume|^status\.volumesApprox/.test(k));

  it('has every volume string in both languages', () => {
    expect(keys.length).toBeGreaterThanOrEqual(12);
    for (const k of keys) {
      expect(STRINGS.en[k], k).toBeTruthy();
      expect(STRINGS.es[k], k).toBeTruthy();
      expect(STRINGS.es[k], k).not.toBe(STRINGS.en[k]);
    }
  });

  it('the card of a volume says what it does in both languages and nothing of coming soon', () => {
    for (const lang of ['en', 'es'] as const) {
      setLang(lang);
      for (const key of ['HAZE', 'LIGHT_SHAFTS', 'GROUND_FOG']) {
        const p = effectPreset(key)!;
        expect(p.label[lang].length).toBeGreaterThan(2);
        expect(p.intent[lang]).not.toMatch(/S5/);
      }
      expect(t('ambient.volumeLine', { density: '0.35' })).toContain('0.35');
    }
  });

  it('makes a new effect the way the others are made', () => {
    const e = makeEffect(exampleState(), 'HAZE');
    expect(e.volume).toBeTruthy();
    expect(e.region.mode).toBe('SCENE');
    // A volume's margin is wider than a particle's: the camera is in its box.
    expect(e.region.marginMm).toBeGreaterThan(makeEffect(exampleState(), 'DUST_MOTES').region.marginMm);
  });
});
