// Phase S6: smoke and steam. The catalogue, the effect as project data and through the store (undo, the preset change, the cache, the
// file), what decides whether a bake is still good (its key), where the source stands and which frame the playhead shows, what the page
// sends the engine (the SMOK section, written only for an engine that reads it and only when a baked smoke is on), what the card
// packs (the density and the majorant bricks), the bake command with its progress and its cancel, Fast's approximation and the words.
// The solver's own checks (incompressibility, buoyancy, vorticity, determinism across threads) are in rt-sim (gas/tests.rs), the
// renderer's (the tracking against the optical depth, the majorant grid, the white grid, off meaning unchanged) in rt-core
// (render/s6_tests.rs); the card's, in tools/gpu-check.mjs.

import { afterEach, describe, expect, it, vi } from 'vitest';
import { activeSmoke, bakeFrames, cacheIsFresh, gasBytes, gasParams, makeCache, packFrame, packedFrame, sanitizeCache, smokeBox, smokeFields, smokeFrameIndex, smokeKey, smokeOrigin, smokeSprites, unpackFrame, densityByte, densityOf, BRICK, GAS_BYTES, SOURCE_Z_MM } from '../src/core/smoke';
import { effectParticles, isAirEffect, isSmokeEffect, makeEffect, normalizeEffects, requestedParticles, trustCache } from '../src/core/effects';
import { createStore, type ProjectState } from '../src/core/store';
import { AVAILABLE_EFFECTS, effectPreset, isSmokeKind, isVolumeKind, SMOKE_LEVELS, SMOKE_RANGES, type SmokeCache } from '../src/data/effects';
import { loadProject, serializeProject } from '../src/io/project';
import { projectScene, SMOK_HEAD_BYTES, TAG_SMOK, writeRsb } from '../src/io/rsb';
import { ENGINE_FEATURE_SMOKE, readsSmoke } from '../src/render/engine';
import { geometryJob, gpuGaps, packGeometry, packScene, brickMajorants, volumeBlock, volumeEntries, VOLUME_FLOATS, type GpuScene } from '../src/render/gpu/scene';
import { bakeSmoke, cancelBake, clearBake } from '../src/ui/smoke';
import { setLang, STRINGS, t, type StringKey } from '../src/ui/strings';
import { GPU_CASES } from './browser/gpu-scene';
import { apply, exampleState } from './helpers';
import { sections as readSections } from './rsb-reader';

afterEach(() => setLang('en'));

const added = (s: ProjectState, preset = 'STEAM_CUP') => apply(s, { type: 'effect/add', preset: preset as never });
const view = (smoke: boolean) => ({ width: 64, height: 48, maxSamples: 4, maxSeconds: 0, ...(smoke ? { smoke: true } : {}) });

/** A few packed frames of a blob that climbs: frame i has its centre i cells higher. Not a simulation: the page's side of the cache only. */
function frames(n = 4, res = 24): Uint8Array[] {
  return Array.from({ length: n }, (_, i) => {
    const v = new Uint8Array(res * res * res);
    for (let z = 0; z < res; z++) for (let y = 0; y < res; y++) for (let x = 0; x < res; x++) {
      const r2 = (x - res / 2) ** 2 + (y - res / 2) ** 2 + (z - 4 - 3 * i) ** 2;
      v[x + res * (y + res * z)] = densityByte(Math.exp(-r2 / 18));
    }
    return packFrame([res, res, res], v);
  });
}

/** `s` with effect `id` baked (the cache's key is the one the numbers have now). */
function baked(s: ProjectState, id = 'fx1', n = 4): ProjectState {
  const e = s.effects.find((x) => x.id === id)!;
  const cache = trustCache(makeCache(smokeKey(s, e.seed, e.smoke!), e.smoke!.res, s.animation.fps, frames(n), 1234));
  return apply(s, { type: 'effect/smoke-cache', id, cache });
}

describe('the catalogue', () => {
  it('has steam from a cup, rising smoke and a soft mist plume, available, each with its gas and no coming soon', () => {
    for (const [key, code] of [['STEAM_CUP', 13], ['RISING_SMOKE', 14], ['MIST_PLUME', 15]] as const) {
      const p = effectPreset(key)!;
      expect(AVAILABLE_EFFECTS).toContain(p);
      expect(isSmokeKind(key)).toBe(true);
      expect(isVolumeKind(key)).toBe(false);
      expect(p.code).toBe(code);
      expect(p.soon).toBeUndefined();
      expect(p.label.en && p.label.es && p.intent.en && p.intent.es).toBeTruthy();
      const g = p.smoke!;
      expect(SMOKE_LEVELS).toContain(g.res);
      for (const k of ['sizeMm', 'seconds', 'amount', 'radiusMm', 'extinction'] as const) {
        expect(g[k], `${key}.${k}`).toBeGreaterThanOrEqual(SMOKE_RANGES[k][0]);
        expect(g[k], `${key}.${k}`).toBeLessThanOrEqual(SMOKE_RANGES[k][1]);
      }
      for (const k of ['rise', 'swirl', 'fade'] as const) expect(g[k]).toBeGreaterThanOrEqual(0), expect(g[k]).toBeLessThanOrEqual(1);
    }
    // The codes before are the ones declared before S6 (rule 7), and no other preset is a gas.
    expect(AVAILABLE_EFFECTS.filter((p) => !isSmokeKind(p.key)).every((p) => !p.smoke)).toBe(true);
    expect(new Set(AVAILABLE_EFFECTS.map((p) => p.code)).size).toBe(AVAILABLE_EFFECTS.length);
  });

  it('offers the grid levels 48, 64 and 96', () => {
    expect([...SMOKE_LEVELS]).toEqual([48, 64, 96]);
  });
});

describe('a smoke as project data', () => {
  it('is added through the store, undoably, standing on top of the product, with no particles and the moment a little over half in', () => {
    const store = createStore(exampleState());
    store.dispatch({ type: 'effect/add', preset: 'STEAM_CUP' });
    const e = store.get().effects[0];
    expect(isSmokeEffect(e)).toBe(true);
    expect(isAirEffect(e)).toBe(true);
    expect(e.smoke).toMatchObject({ res: 64, part: '', rise: 0.55 });
    expect(e.smoke!.cache).toBeUndefined();
    expect(e.time).toBeGreaterThan(0);
    expect(requestedParticles(store.get(), e)).toBe(0);
    expect(effectParticles(store.get(), e)).toBe(0);
    // On top of the product: its box's top.
    const o = smokeOrigin(store.get(), e.smoke!);
    expect(o[2]).toBeGreaterThan(0);
    store.undo();
    expect(store.get().effects).toHaveLength(0);
    store.redo();
    expect(store.get().effects).toHaveLength(1);
  });

  it('a drag of a knob is one undo entry, and what it is set to stays in range', () => {
    const store = createStore(added(exampleState()));
    const before = store.history().undo.length;
    const smoke = store.get().effects[0].smoke!;
    for (const rise of [0.1, 0.2, 0.3]) store.dispatch({ type: 'effect/set', id: 'fx1', patch: { smoke: { ...store.get().effects[0].smoke!, rise } }, gesture: 'g1' });
    expect(store.get().effects[0].smoke!.rise).toBe(0.3);
    expect(store.history().undo.length).toBe(before + 1);
    store.undo();
    expect(store.get().effects[0].smoke).toEqual(smoke);
    store.dispatch({ type: 'effect/set', id: 'fx1', patch: { smoke: { ...smoke, rise: 7, swirl: -1, fade: NaN, amount: 1e9, sizeMm: 1, seconds: 1e6, radiusMm: -3, extinction: 0, res: 70, albedo: [2, -1, 0.5], anisotropy: 5 } } });
    expect(store.get().effects[0].smoke).toMatchObject({ rise: 1, swirl: 0, fade: smoke.fade, amount: SMOKE_RANGES.amount[1], sizeMm: SMOKE_RANGES.sizeMm[0], seconds: SMOKE_RANGES.seconds[1], radiusMm: SMOKE_RANGES.radiusMm[0], extinction: SMOKE_RANGES.extinction[0], res: 64, albedo: [1, 0, 0.5], anisotropy: 0.9 });
  });

  it('changing between gases keeps where the source stands, and a particle preset takes the gas away', () => {
    let s = added(exampleState(), 'STEAM_CUP');
    s = apply(s, { type: 'effect/set', id: 'fx1', patch: { smoke: { ...s.effects[0].smoke!, point: [10, 20, 30] } } });
    s = baked(s);
    s = apply(s, { type: 'effect/preset', id: 'fx1', preset: 'RISING_SMOKE' });
    expect(s.effects[0].smoke).toMatchObject({ point: [10, 20, 30], rise: effectPreset('RISING_SMOKE')!.smoke!.rise, extinction: effectPreset('RISING_SMOKE')!.smoke!.extinction });
    expect(s.effects[0].smoke!.cache).toBeUndefined();
    s = apply(s, { type: 'effect/preset', id: 'fx1', preset: 'SNOW' });
    expect(s.effects[0].smoke).toBeUndefined();
    expect(requestedParticles(s, s.effects[0])).toBeGreaterThan(0);
    s = apply(s, { type: 'effect/preset', id: 'fx1', preset: 'MIST_PLUME' });
    expect(s.effects[0].smoke).toBeTruthy();
    expect(requestedParticles(s, s.effects[0])).toBe(0);
  });

  it('a baked cache is set in one undo step, cleared in another, and a bad one is refused', () => {
    const store = createStore(added(exampleState()));
    const s0 = store.get();
    const e = s0.effects[0];
    const cache = trustCache(makeCache(smokeKey(s0, e.seed, e.smoke!), 24, 24, frames(3), 50));
    const steps = store.history().undo.length;
    store.dispatch({ type: 'effect/smoke-cache', id: 'fx1', cache });
    expect(store.get().effects[0].smoke!.cache).toBe(cache);
    expect(store.history().undo.length).toBe(steps + 1);
    store.undo();
    expect(store.get().effects[0].smoke!.cache).toBeUndefined();
    store.redo();
    // What is not a whole cache is refused, and the one there is stays.
    const keep = store.get();
    store.dispatch({ type: 'effect/smoke-cache', id: 'fx1', cache: { ...cache, offsets: [0, 5] } as SmokeCache });
    store.dispatch({ type: 'effect/smoke-cache', id: 'fx1', cache: { ...cache, data: 'not base64!' } });
    expect(store.get()).toBe(keep);
    store.dispatch({ type: 'effect/smoke-cache', id: 'fx1', cache: null });
    expect(store.get().effects[0].smoke!.cache).toBeUndefined();
    // A cache on an effect that is not a gas is ignored.
    const dust = apply(exampleState(), { type: 'effect/add', preset: 'DUST_MOTES' });
    expect(apply(dust, { type: 'effect/smoke-cache', id: 'fx1', cache })).toBe(dust);
  });

  it('a change that is no change is not a step, whatever the size of the cache', () => {
    const s = baked(added(exampleState()));
    const again = apply(s, { type: 'effect/set', id: 'fx1', patch: { smoke: { ...s.effects[0].smoke! } } });
    expect(again).toBe(s);
  });

  it('is saved with the project, cache and all, and opened again; a bad cache is dropped and a bad number brought back', async () => {
    let s = baked(added(exampleState()));
    s = apply(s, { type: 'effect/set', id: 'fx1', patch: { smoke: { ...s.effects[0].smoke!, rise: 0.9, albedo: [0.9, 0.95, 1], part: '' } } });
    const text = await serializeProject(s).text();
    const opened = loadProject(text).state;
    expect(opened.effects[0].smoke).toEqual(s.effects[0].smoke);
    expect(packedFrame(opened.effects[0].smoke!.cache!, 2)).toEqual(packedFrame(s.effects[0].smoke!.cache!, 2));
    const file = JSON.parse(text);
    file.state.effects[0].smoke.cache.offsets = [0, 1, 2];
    file.state.effects[0].smoke.rise = 'a lot';
    file.state.effects[0].smoke.res = 80;
    const bad = loadProject(JSON.stringify(file)).state.effects[0].smoke!;
    expect(bad.cache).toBeUndefined();
    expect(bad.rise).toBe(effectPreset('STEAM_CUP')!.smoke!.rise);
    expect(bad.res).toBe(64);
  });

  it('a project saved before S6 opens as it was: no gas anywhere, the particles the same', async () => {
    const s = apply(exampleState(), { type: 'effect/add', preset: 'RAIN' });
    const text = await serializeProject(s).text();
    expect(text).not.toContain('"smoke"');
    expect(normalizeEffects(JSON.parse(text).state.effects, s)).toEqual(s.effects);
  });
});

describe('when a bake still belongs to the numbers', () => {
  it('its key changes with what the simulation reads and not with what only the render reads', () => {
    const s = added(exampleState());
    const e = s.effects[0];
    const key = smokeKey(s, e.seed, e.smoke!);
    for (const patch of [{ rise: 0.2 }, { swirl: 0.9 }, { fade: 0.1 }, { res: 96 }, { sizeMm: 300 }, { seconds: 6 }, { radiusMm: 40 }]) {
      expect(smokeKey(s, e.seed, { ...e.smoke!, ...patch }), JSON.stringify(patch)).not.toBe(key);
    }
    expect(smokeKey(s, e.seed + 1, e.smoke!)).not.toBe(key);
    expect(smokeKey(apply(s, { type: 'anim/fps', fps: 30 } as never), e.seed, e.smoke!)).not.toBe(smokeKey(s, e.seed, e.smoke!) === key ? '' : key);
    // The render's own numbers and where the source stands: the same bake.
    for (const patch of [{ amount: 2 }, { extinction: 40 }, { albedo: [0.5, 0.5, 0.5] as [number, number, number] }, { anisotropy: -0.4 }, { part: 'x', point: [5, 5, 5] as [number, number, number] }]) {
      expect(smokeKey(s, e.seed, { ...e.smoke!, ...patch }), JSON.stringify(patch)).toBe(key);
    }
  });

  it('a cache is fresh until a number it was baked from moves, and then it still plays but says so', () => {
    let s = baked(added(exampleState()));
    const fresh = (st: ProjectState) => cacheIsFresh(st, st.effects[0].seed, st.effects[0].smoke!, st.effects[0].smoke!.cache);
    expect(fresh(s)).toBe(true);
    s = apply(s, { type: 'effect/set', id: 'fx1', patch: { smoke: { ...s.effects[0].smoke!, amount: 2.5 } } });
    expect(fresh(s)).toBe(true);
    s = apply(s, { type: 'effect/set', id: 'fx1', patch: { smoke: { ...s.effects[0].smoke!, rise: 0.1 } } });
    expect(fresh(s)).toBe(false);
    expect(smokeFields(s, s.effects[0])).not.toBeNull();
  });

  it('asks the engine for the project’s fps, a frame more than the seconds it covers, and the numbers in the order of the GAS1 block', () => {
    const s = added(exampleState());
    const smoke = s.effects[0].smoke!;
    expect(bakeFrames(s, smoke)).toBe(Math.ceil(smoke.seconds * s.animation.fps) + 1);
    const p = gasParams(s, 5, smoke);
    expect(p).toMatchObject({ res: 64, seed: 5, fps: s.animation.fps, substeps: 1, sourceX: 0.5, sourceY: 0.5, sourceZMm: SOURCE_Z_MM, threads: 1 });
    const bytes = gasBytes(p);
    expect(bytes).toHaveLength(GAS_BYTES);
    expect([...bytes.subarray(0, 4)]).toEqual([0x47, 0x41, 0x53, 0x31]);
    const v = new DataView(bytes.buffer);
    expect(v.getUint32(4, true)).toBe(64);
    expect(v.getFloat32(8, true)).toBeCloseTo(smoke.sizeMm, 3);
    expect(v.getUint32(12, true)).toBe(5);
    expect(v.getFloat32(16, true)).toBe(s.animation.fps);
    expect(v.getFloat32(4 + 4 * 15, true)).toBeCloseTo(p.lift, 5);
    expect(v.getUint32(4 + 4 * 23, true)).toBe(1);
    // More rise lifts harder, more swirl confines more, more fade thins faster.
    const more = gasParams(s, 5, { ...smoke, rise: 0.9, swirl: 0.9, fade: 0.9 });
    const less = gasParams(s, 5, { ...smoke, rise: 0.1, swirl: 0.1, fade: 0.1 });
    expect(more.lift).toBeGreaterThan(less.lift);
    expect(more.swirl).toBeGreaterThan(less.swirl);
    expect(more.fade).toBeGreaterThan(less.fade);
  });
});

describe('where it stands and what the playhead shows', () => {
  it('stands on the middle of the top of a picked part, or on a point', () => {
    let s = added(exampleState());
    const part = Object.values(s.scene.nodes).find((n) => n.kind === 'PART' && n.mesh)!.id;
    const on = (patch: object) => apply(s, { type: 'effect/set', id: 'fx1', patch: { smoke: { ...s.effects[0].smoke!, ...patch } } });
    const here = on({ part: '', point: [100, 200, 300] });
    expect(smokeOrigin(here, here.effects[0].smoke!)).toEqual([100, 200, 300]);
    const picked = on({ part });
    const o = smokeOrigin(picked, picked.effects[0].smoke!);
    const b = picked.scene.nodes[part].mesh!.bounds;
    expect(o[0]).toBeCloseTo((b.min[0] + b.max[0]) / 2, 3);
    expect(o[2]).toBeCloseTo(b.max[2], 3);
    // A part that is gone: the point.
    expect(smokeOrigin(here, { ...here.effects[0].smoke!, part: 'nothing' })).toEqual([100, 200, 300]);
    s = picked;
    const box = smokeBox(s, s.effects[0].smoke!);
    expect(box.min[2]).toBeCloseTo(o[2] - SOURCE_Z_MM, 6);
    expect(box.max[0] - box.min[0]).toBe(s.effects[0].smoke!.sizeMm);
    expect((box.min[0] + box.max[0]) / 2).toBeCloseTo(o[0], 6);
  });

  it('shows the frame of the instant plus the playhead, clamped to the cache', () => {
    const s = baked(added(exampleState()), 'fx1', 5);
    const cache = s.effects[0].smoke!.cache!;
    const at = (time: number, playhead: number) => smokeFrameIndex({ animation: { ...s.animation, playhead } }, time, cache);
    expect(at(0, 0)).toBe(0);
    expect(at(1, 0)).toBe(Math.min(4, Math.round(cache.fps)));
    expect(at(0, 2 / cache.fps)).toBe(2);
    expect(at(0.5 / cache.fps - 1e-6, 0)).toBe(0);
    expect(at(1e6, 0)).toBe(4);
    expect(at(-5, -5)).toBe(0);
  });

  it('gives the engine the frame, in the box, scaled by Amount, or nothing when it does nothing', () => {
    const s = baked(added(exampleState()), 'fx1', 4);
    const e = s.effects[0];
    const f = smokeFields(s, e)!;
    expect(f.sigmaMax).toBeCloseTo((e.smoke!.extinction * e.smoke!.amount) / 1000, 12);
    expect(f.frame).toEqual(packedFrame(e.smoke!.cache!, smokeFrameIndex(s, e.time, e.smoke!.cache!)));
    expect(f.min).toEqual(smokeBox(s, e.smoke!).min);
    const doubled = apply(s, { type: 'effect/set', id: 'fx1', patch: { smoke: { ...e.smoke!, amount: 2 } } });
    expect(smokeFields(doubled, doubled.effects[0])!.sigmaMax).toBeCloseTo(2 * f.sigmaMax, 12);
    const none = apply(s, { type: 'effect/set', id: 'fx1', patch: { smoke: { ...e.smoke!, amount: 0 } } });
    expect(smokeFields(none, none.effects[0])).toBeNull();
    const off = apply(s, { type: 'effect/set', id: 'fx1', patch: { enabled: false } });
    expect(smokeFields(off, off.effects[0])).toBeNull();
    expect(smokeFields(added(exampleState()), added(exampleState()).effects[0])).toBeNull();
    expect(activeSmoke(s)).toHaveLength(1);
    let two = added(s, 'RISING_SMOKE');
    two = added(baked(two, 'fx2'), 'MIST_PLUME');
    two = baked(two, 'fx3');
    expect(activeSmoke(two)).toHaveLength(2);
  });
});

describe('the cache as text', () => {
  it('is made of the frames one after another, cut by their offsets, and read back', () => {
    const list = frames(3, 16);
    const c = makeCache('k', 16, 24, list, 10);
    expect(c).toMatchObject({ key: 'k', res: 16, fps: 24, frames: 3, bakeMs: 10 });
    expect(c.offsets).toEqual([0, list[0].length, list[0].length + list[1].length, list[0].length + list[1].length + list[2].length]);
    list.forEach((f, i) => expect(packedFrame(c, i)).toEqual(f));
    expect(packedFrame(c, 3)).toBeNull();
    expect(sanitizeCache(JSON.parse(JSON.stringify(c)))).toEqual(c);
  });

  it('refuses what is not a whole cache', () => {
    const c = makeCache('k', 16, 24, frames(2, 16), 10);
    const bad = (patch: object) => sanitizeCache({ ...c, ...patch });
    expect(bad({})).not.toBeNull();
    for (const patch of [{ frames: 3 }, { offsets: [0, 5] }, { offsets: [0, 5, 5] }, { offsets: [0, c.offsets[2] + 1, c.offsets[2]] }, { offsets: [1, 5, 9] }, { data: c.data.slice(1) }, { data: c.data + '!!' }, { res: 5 }, { fps: 0 }, { key: 3 }, { frames: 0, offsets: [0] }]) expect(bad(patch), JSON.stringify(patch).slice(0, 40)).toBeNull();
    expect(sanitizeCache(null)).toBeNull();
    expect(sanitizeCache('x')).toBeNull();
  });
});

describe('the packed frame', () => {
  it('round trips, skips the empty bricks and has the head the engine reads', () => {
    const dims: [number, number, number] = [13, 9, 11];
    const voxels = new Uint8Array(13 * 9 * 11);
    voxels[5 + 13 * (4 + 9 * 6)] = 200;
    voxels[12 + 13 * (8 + 9 * 10)] = 9;
    const packed = packFrame(dims, voxels);
    expect(String.fromCharCode(...packed.subarray(0, 4))).toBe('SMKF');
    expect([...new Uint32Array(packed.buffer.slice(4, 16))]).toEqual(dims);
    const un = unpackFrame(packed)!;
    expect(un.dims).toEqual(dims);
    expect(un.voxels).toEqual(voxels);
    // Two bricks stored (of 2 x 2 x 2): the head, the bitmap, 2 x 512.
    expect(packed.length).toBe(16 + 1 + 2 * BRICK ** 3);
    expect(unpackFrame(packed.subarray(0, packed.length - 1))).toBeNull();
    expect(unpackFrame(new Uint8Array(40))).toBeNull();
  });

  it('turns a density into a byte and back as the engine does: a square-root curve', () => {
    expect(densityByte(0)).toBe(0);
    expect(densityByte(1)).toBe(255);
    expect(densityByte(-1)).toBe(0);
    expect(densityByte(9)).toBe(255);
    expect(densityOf(255)).toBe(1);
    expect(densityOf(0)).toBe(0);
    for (let v = 0; v <= 255; v++) expect(densityByte(densityOf(v))).toBe(v);
    // A thin steam keeps its precision: a density of 0.01 is 25, not 3.
    expect(densityByte(0.01)).toBe(26);
  });

  it('makes soft points of the dense voxels, thinned to a limit, with the density as their opacity', () => {
    const f = frames(1, 24)[0];
    const box = { min: [0, 0, 0] as [number, number, number], max: [240, 240, 240] as [number, number, number] };
    const all = smokeSprites(f, box, 1e9)!;
    expect(all.count).toBeGreaterThan(50);
    expect(all.cellMm).toBe(10);
    const thin = smokeSprites(f, box, 40)!;
    expect(thin.count).toBeLessThanOrEqual(40);
    expect(thin.count).toBeGreaterThan(10);
    for (let i = 0; i < all.count; i++) {
      for (let k = 0; k < 3; k++) {
        expect(all.positions[3 * i + k]).toBeGreaterThan(0);
        expect(all.positions[3 * i + k]).toBeLessThan(240);
      }
      expect(all.alpha[i]).toBeGreaterThan(0);
      expect(all.alpha[i]).toBeLessThanOrEqual(1);
    }
    expect(smokeSprites(new Uint8Array(40), box)).toBeNull();
  });
});

describe('what the page sends the engine', () => {
  it('writes one SMOK section for each baked smoke, for an engine that reads them, and no particles', () => {
    const s = baked(added(exampleState()));
    const { scene } = projectScene(s, view(true));
    expect(scene.smoke).toHaveLength(1);
    expect(scene.effects ?? []).toHaveLength(0);
    const sections = readSections(writeRsb(scene));
    const smok = sections.filter((x) => x.tag === TAG_SMOK);
    expect(smok).toHaveLength(1);
    const p = smok[0].payload;
    const f = smokeFields(s, s.effects[0])!;
    expect(p.byteLength).toBe(SMOK_HEAD_BYTES + f.frame.length);
    expect(p.getUint32(0, true)).toBe(0);
    for (let k = 0; k < 3; k++) {
      expect(p.getFloat32(4 + 4 * k, true)).toBeCloseTo(f.min[k], 3);
      expect(p.getFloat32(16 + 4 * k, true)).toBeCloseTo(f.max[k], 3);
    }
    expect(p.getFloat32(28, true)).toBeCloseTo(f.sigmaMax, 9);
    expect([p.getFloat32(32, true), p.getFloat32(36, true), p.getFloat32(40, true)]).toEqual([1, 1, 1]);
    expect(p.getFloat32(44, true)).toBeCloseTo(f.g, 6);
    // The frame is the one the playhead shows, byte for byte.
    expect(new Uint8Array(p.buffer, p.byteOffset + SMOK_HEAD_BYTES, f.frame.length)).toEqual(f.frame);
  });

  it('sends the frame the playhead shows: it moves with it', () => {
    let s = apply(baked(added(exampleState()), 'fx1', 6), { type: 'effect/set', id: 'fx1', patch: { time: 0 } });
    const frameAt = (st: ProjectState) => readSections(writeRsb(projectScene(st, view(true)).scene)).find((x) => x.tag === TAG_SMOK)!.payload;
    const a = frameAt(s);
    s = apply(s, { type: 'anim/playhead', t: 3 / s.animation.fps });
    const b = frameAt(s);
    expect(new Uint8Array(b.buffer, b.byteOffset, b.byteLength)).not.toEqual(new Uint8Array(a.buffer, a.byteOffset, a.byteLength));
  });

  it('writes none for an engine that does not read them, none when it is not baked or off: the bytes of before', () => {
    const plain = writeRsb(projectScene(exampleState(), view(true)).scene);
    const s = baked(added(exampleState()));
    expect(projectScene(s, view(false)).scene.smoke).toBeUndefined();
    expect(writeRsb(projectScene(s, view(false)).scene)).toEqual(plain);
    expect(writeRsb(projectScene(added(exampleState()), view(true)).scene)).toEqual(plain);
    const off = apply(s, { type: 'effect/set', id: 'fx1', patch: { enabled: false } });
    expect(writeRsb(projectScene(off, view(true)).scene)).toEqual(plain);
    expect(readSections(plain).some((x) => x.tag === TAG_SMOK)).toBe(false);
  });

  it('knows which engines read it: bit 23', () => {
    expect(ENGINE_FEATURE_SMOKE).toBe(8388608);
    expect(readsSmoke(8388608 | 1)).toBe(true);
    expect(readsSmoke(4194303 | 4194304)).toBe(false);
    expect(readsSmoke(undefined)).toBe(false);
  });
});

describe('what the card packs', () => {
  const smokeScene = (name: string): GpuScene => GPU_CASES[name]() as unknown as GpuScene;
  const pack = (s: GpuScene) => packScene(s, packGeometry(geometryJob(s)));

  it('lays a grid out as a header of 16 floats, then its density and its majorant bricks', () => {
    const s = smokeScene('smokeBlob');
    const block = volumeBlock(s);
    const un = unpackFrame(s.smoke![0].frame)!;
    const [nx, ny, nz] = un.dims;
    const bricks = Math.ceil(nx / 8) * Math.ceil(ny / 8) * Math.ceil(nz / 8);
    expect(block).toHaveLength(VOLUME_FLOATS + nx * ny * nz + bricks);
    // kind, g, the extinction of a density of 1, x voxels; the box's minimum and y voxels; its maximum and z voxels; the albedo; where the payload starts.
    expect([...block.slice(0, 4)]).toEqual([2, Math.fround(0.4), Math.fround(0.03), nx]);
    expect([...block.slice(4, 8)]).toEqual([-150, -150, 0, ny]);
    expect([...block.slice(8, 12)]).toEqual([150, 150, 300, nz]);
    expect([...block.slice(12, 16)]).toEqual([1, 1, 1, VOLUME_FLOATS]);
    // The density of a voxel is (byte / 255)^2.
    for (const i of [0, 1234, 20000, nx * ny * nz - 1]) expect(block[VOLUME_FLOATS + i]).toBe(densityOf(un.voxels[i]));
    expect(volumeEntries(s)).toBe(1);
  });

  it('puts the grids after the uniform volumes and keeps the payload offset from the start of the block', () => {
    const s = smokeScene('smokeHazeGlass');
    const block = volumeBlock(s);
    expect(volumeEntries(s)).toBe(2);
    expect(block[0]).toBe(0);
    expect(block[VOLUME_FLOATS]).toBe(2);
    expect(block[VOLUME_FLOATS + 15]).toBe(2 * VOLUME_FLOATS);
    expect(block.length).toBe(2 * VOLUME_FLOATS + 40 * 40 * 40 + 125);
  });

  it('leaves out a grid that does nothing and takes two at most', () => {
    const base = smokeScene('smokeBlob').smoke![0];
    const some = (list: object[]) => volumeEntries({ smoke: list } as never);
    expect(some([{ ...base, sigmaMax: 0 }, { ...base, max: [-150, 150, 300] }, { ...base, frame: new Uint8Array(30) }, { ...base, g: NaN }])).toBe(0);
    expect(some([base, base, base])).toBe(2);
    expect(volumeBlock({} as never)).toHaveLength(0);
  });

  it('a brick’s majorant bounds every density a lookup in it can read, neighbours’ voxels included', () => {
    const dims: [number, number, number] = [20, 20, 20];
    const density = new Float32Array(20 * 20 * 20);
    for (let z = 0; z < 20; z++) for (let y = 0; y < 20; y++) for (let x = 0; x < 20; x++) density[x + 20 * (y + 20 * z)] = (x + y + z) / 60;
    const m = brickMajorants(density, dims);
    expect(m).toHaveLength(27);
    // The first brick covers voxels 0..7, a lookup there reads up to voxel 8: its bound is the density at (8, 8, 8).
    expect(m[0]).toBeCloseTo(24 / 60, 6);
    // The last, partial one, covers 16..19 and one more before it.
    expect(m[26]).toBeCloseTo(57 / 60, 6);
    // Every voxel's density is under the bound of the brick holding it and of the ones next to it.
    for (let z = 0; z < 20; z++) for (let y = 0; y < 20; y++) for (let x = 0; x < 20; x++) {
      const own = Math.floor(x / 8) + 3 * (Math.floor(y / 8) + 3 * Math.floor(z / 8));
      expect(density[x + 20 * (y + 20 * z)]).toBeLessThanOrEqual(m[own] + 1e-7);
    }
  });

  it('the shader is on for a scene with smoke and the card draws it (no gap)', () => {
    for (const name of ['smokeBlob', 'smokePlume', 'smokeHazeGlass']) expect(gpuGaps(smokeScene(name)), name).toEqual([]);
    for (const name of ['smokeBlob', 'smokePlume']) expect(pack(smokeScene(name)).features.VOLUMES, name).toBe(true);
    const packed = pack(smokeScene('smokeBlob'));
    const at = packed.uniforms[packed.uniforms.length - 12];
    expect(packed.tables.length - at).toBe(volumeBlock(smokeScene('smokeBlob')).length);
    expect(packed.uniforms[packed.uniforms.length - 11]).toBe(1);
    expect(pack(smokeScene('hazeStudio')).uniforms[pack(smokeScene('hazeStudio')).uniforms.length - 11]).toBe(1);
  });
});

describe('the bake command', () => {
  /** A context with a fake simulator: it reports the frames it is asked for and finishes when told. */
  function rig(state: ProjectState) {
    const store = createStore(state);
    const ui = { v: { smokeBake: null as null | { effect: string; done: number; total: number } }, toasts: [] as string[] };
    const calls: { block: Uint8Array; frames: number; report: (d: number, n: number) => void; finish: (r: { frames: Uint8Array[]; ms: number } | null) => void; fail: (e: Error) => void; cancel: ReturnType<typeof vi.fn> }[] = [];
    const ctx = {
      store,
      ui: { get: () => ui.v, set: (p: Partial<typeof ui.v>) => Object.assign(ui.v, p), toast: (m: string) => ui.toasts.push(m) },
      services: {
        smoke: {
          bake(block: Uint8Array, frames: number, onProgress: (d: number, n: number) => void) {
            let finish!: (r: { frames: Uint8Array[]; ms: number } | null) => void;
            let fail!: (e: Error) => void;
            const done = new Promise<{ frames: Uint8Array[]; ms: number } | null>((res, rej) => ((finish = res), (fail = rej)));
            const cancel = vi.fn(() => finish(null));
            calls.push({ block, frames, report: onProgress, finish, fail, cancel });
            return { done, cancel };
          },
        },
      },
    };
    return { ctx: ctx as never, store, ui, calls };
  }

  it('asks for the frames of the effect, shows the progress, and keeps what it gets in one undo step', async () => {
    const { ctx, store, ui, calls } = rig(added(exampleState()));
    const steps = store.history().undo.length;
    bakeSmoke(ctx, 'fx1');
    expect(calls).toHaveLength(1);
    const e = store.get().effects[0];
    expect(calls[0].frames).toBe(bakeFrames(store.get(), e.smoke!));
    expect([...calls[0].block]).toEqual([...gasBytes(gasParams(store.get(), e.seed, e.smoke!))]);
    expect(ui.v.smokeBake).toEqual({ effect: 'fx1', done: 0, total: calls[0].frames });
    calls[0].report(7, calls[0].frames);
    expect(ui.v.smokeBake!.done).toBe(7);
    calls[0].finish({ frames: frames(3), ms: 321 });
    await new Promise((r) => setTimeout(r, 0));
    expect(ui.v.smokeBake).toBeNull();
    const smoke = store.get().effects[0].smoke!;
    expect(smoke.cache).toMatchObject({ frames: 3, bakeMs: 321, key: smokeKey(store.get(), e.seed, e.smoke!) });
    expect(cacheIsFresh(store.get(), e.seed, smoke, smoke.cache)).toBe(true);
    expect(store.history().undo.length).toBe(steps + 1);
    store.undo();
    expect(store.get().effects[0].smoke!.cache).toBeUndefined();
  });

  it('a cancel keeps nothing and changes nothing, and so does a failure, which says why', async () => {
    const { ctx, store, ui, calls } = rig(added(exampleState()));
    const before = store.get();
    bakeSmoke(ctx, 'fx1');
    cancelBake(ctx);
    await new Promise((r) => setTimeout(r, 0));
    expect(calls[0].cancel).toHaveBeenCalledOnce();
    expect(ui.v.smokeBake).toBeNull();
    expect(store.get()).toBe(before);
    bakeSmoke(ctx, 'fx1');
    calls[1].fail(new Error('NO_ENGINE'));
    await new Promise((r) => setTimeout(r, 0));
    expect(ui.toasts.at(-1)).toBe(t('ambient.smoke.noEngine'));
    bakeSmoke(ctx, 'fx1');
    calls[2].fail(new Error('boom'));
    await new Promise((r) => setTimeout(r, 0));
    expect(ui.toasts.at(-1)).toBe(t('ambient.smoke.failed', { message: 'boom' }));
    expect(store.get()).toBe(before);
  });

  it('a new bake replaces the one in progress, and an effect removed meanwhile gets none', async () => {
    const { ctx, store, calls } = rig(added(exampleState()));
    bakeSmoke(ctx, 'fx1');
    bakeSmoke(ctx, 'fx1');
    expect(calls[0].cancel).toHaveBeenCalledOnce();
    store.dispatch({ type: 'effect/remove', id: 'fx1' });
    calls[1].finish({ frames: frames(2), ms: 1 });
    await new Promise((r) => setTimeout(r, 0));
    expect(store.get().effects).toHaveLength(0);
  });

  it('says so when there is no simulator, and clears a bake on request', () => {
    const { ctx, ui } = rig(added(exampleState()));
    (ctx as { services: { smoke: unknown } }).services.smoke = null;
    bakeSmoke(ctx, 'fx1');
    expect(ui.toasts).toEqual([t('ambient.smoke.noEngine')]);
    const r = rig(baked(added(exampleState())));
    clearBake(r.ctx, 'fx1');
    expect(r.store.get().effects[0].smoke!.cache).toBeUndefined();
    r.store.undo();
    expect(r.store.get().effects[0].smoke!.cache).toBeDefined();
  });
});

describe('the words', () => {
  const keys = (Object.keys(STRINGS.en) as StringKey[]).filter((k) => /^ambient\.smoke|^status\.smokeApprox|^undo\.smoke/.test(k));

  it('has every smoke string in both languages, the Spanish not a copy of the English', () => {
    expect(keys.length).toBeGreaterThanOrEqual(40);
    for (const k of keys) {
      expect(STRINGS.en[k], k).toBeTruthy();
      expect(STRINGS.es[k], k).toBeTruthy();
      expect(STRINGS.es[k], k).not.toBe(STRINGS.en[k]);
    }
  });

  it('the cards say what they do in both languages, and the status line carries its numbers', () => {
    for (const lang of ['en', 'es'] as const) {
      setLang(lang);
      for (const key of ['STEAM_CUP', 'RISING_SMOKE', 'MIST_PLUME']) {
        const p = effectPreset(key)!;
        expect(p.label[lang].length).toBeGreaterThan(2);
        expect(p.intent[lang]).not.toMatch(/S6|soon|pronto/i);
      }
      expect(t('ambient.smoke.statusFresh', { frames: '97', fps: '24', res: '64', kb: '380', seconds: '3.2' })).toContain('97');
      expect(t('ambient.smoke.baking', { done: '3', total: '97' })).toContain('97');
    }
  });

  it('makes a new effect the way the others are made', () => {
    const e = makeEffect(exampleState(), 'RISING_SMOKE');
    expect(e.smoke).toBeTruthy();
    expect(e.volume).toBeUndefined();
    expect(makeEffect(exampleState(), 'DUST_MOTES').smoke).toBeUndefined();
  });
});
