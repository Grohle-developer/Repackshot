// Phase E14 on the page: the glass and mirror bounces. The setting (null: the quality tier's, 0: off, a number), the
// migration that keeps a project saved before it rendering as it did, the store's undo, and the RNDR field the engine
// reads (`glass_depth`, written only when set, so the bytes of an old project do not change).

import { describe, expect, it } from 'vitest';
import { createInitialState, createStore } from '../src/core/store';
import { projectScene, writeRsb } from '../src/io/rsb';
import { parseProject, serializeProject } from '../src/io/project';
import {
  DEFAULT_ADVANCED,
  defaultRenderSettings,
  effectiveBounces,
  effectiveGlassBounces,
  ENGINE_DEFAULT_GLASS_BOUNCES,
  glassBouncesOf,
  MAX_GLASS_BOUNCES,
  migrateRender,
  patchSettings,
} from '../src/core/render';
import { QUALITY_PRESETS } from '../src/data/quality';
import { readRender } from './rsb-reader';

/** The RNDR section of an RSB file: its payload's length and what the reader makes of it. */
function rndrOf(bytes: Uint8Array): { length: number; render: ReturnType<typeof readRender> } {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let pos = 8 + v.getUint32(4, true); pos + 8 <= bytes.length; ) {
    const tag = String.fromCharCode(...bytes.subarray(pos, pos + 4));
    const len = v.getUint32(pos + 4, true);
    if (tag === 'RNDR') return { length: len, render: readRender(new DataView(bytes.buffer, bytes.byteOffset + pos + 8, len)) };
    pos += 8 + len;
  }
  throw new Error('no RNDR');
}

const sceneBytes = (state: ReturnType<typeof createInitialState>, view: Partial<Parameters<typeof projectScene>[1]> = {}): Uint8Array =>
  writeRsb(projectScene(state, { width: 64, height: 48, maxSamples: 4, maxSeconds: 0, ...view }).scene);

describe('the setting', () => {
  it('is the quality tier’s in a new project, and each tier has its own', () => {
    expect(DEFAULT_ADVANCED.glassBounces).toBeNull();
    expect(defaultRenderSettings().advanced.glassBounces).toBeNull();
    expect(QUALITY_PRESETS.DRAFT.glassBounces).toBe(24);
    expect(QUALITY_PRESETS.PREVIEW.glassBounces).toBe(48);
    expect(QUALITY_PRESETS.FINAL.glassBounces).toBe(64);
    for (const q of ['DRAFT', 'PREVIEW', 'FINAL'] as const) {
      const s = { ...defaultRenderSettings(), quality: q };
      expect(effectiveGlassBounces(s)).toBe(QUALITY_PRESETS[q].glassBounces);
      // A lens of six elements needs about 25 events: Draft is the least that reaches the iris and back.
      expect(effectiveGlassBounces(s)).toBeGreaterThanOrEqual(24);
    }
    const custom = { ...defaultRenderSettings(), quality: 'CUSTOM' as const };
    expect(effectiveGlassBounces(custom)).toBe(ENGINE_DEFAULT_GLASS_BOUNCES);
    // The diffuse bounces (Max bounces) are untouched by it.
    expect(effectiveBounces({ ...defaultRenderSettings(), quality: 'FINAL' })).toBe(12);
  });

  it('is clamped, and 0 is off', () => {
    const s = defaultRenderSettings();
    const set = (glassBounces: number | null) => patchSettings(s, { advanced: { ...s.advanced, glassBounces } }).advanced.glassBounces;
    expect(set(0)).toBe(0);
    expect(set(-3)).toBe(0);
    expect(set(32)).toBe(32);
    expect(set(10_000)).toBe(MAX_GLASS_BOUNCES);
    expect(set(null)).toBeNull();
    expect(set(Number.NaN)).toBeNull();
    expect(glassBouncesOf(0, 'FINAL')).toBe(0);
    expect(glassBouncesOf(null, 'DRAFT')).toBe(24);
    expect(glassBouncesOf(undefined, 'FINAL')).toBe(64);
  });
});

describe('a project saved before E14 renders as it did', () => {
  const before = { quality: 'FINAL', maxSamples: 1024, advanced: { maxBounces: 12, clampIndirect: 4, seed: 7 } };

  it('loads with the glass bounces off, whatever else it kept', () => {
    const r = migrateRender(before);
    expect(r.advanced.glassBounces).toBe(0);
    expect(r.advanced.maxBounces).toBe(12);
    expect(r.advanced.clampIndirect).toBe(4);
    // No Advanced block at all, and no render block at all: the same.
    expect(migrateRender({ finishBy: 'SAMPLES', maxSamples: 64 }).advanced.glassBounces).toBe(0);
    expect(migrateRender(undefined).advanced.glassBounces).toBe(0);
    // A queued job of before too.
    const queued = migrateRender({ ...before, queue: [{ id: 'job-1', seq: 1, settings: before }] });
    expect(queued.queue.every((j) => j.settings.advanced.glassBounces === 0)).toBe(true);
  });

  it('keeps what a project of E14 saved, null (the tier’s) and numbers alike', () => {
    expect(migrateRender({ ...before, advanced: { ...before.advanced, glassBounces: null } }).advanced.glassBounces).toBeNull();
    expect(migrateRender({ ...before, advanced: { ...before.advanced, glassBounces: 40 } }).advanced.glassBounces).toBe(40);
    expect(migrateRender({ ...before, advanced: { ...before.advanced, glassBounces: 0 } }).advanced.glassBounces).toBe(0);
  });

  it('is off after a round trip through the project file, and a new project is on', async () => {
    const fresh = createInitialState();
    expect(fresh.render.advanced.glassBounces).toBeNull();
    const text = await serializeProject(fresh).text();
    expect(parseProject(text).render.advanced.glassBounces).toBeNull();
    // The same file with the field taken out, as an old project has it.
    const old = JSON.parse(text);
    delete old.state.render.advanced.glassBounces;
    expect(parseProject(JSON.stringify(old)).render.advanced.glassBounces).toBe(0);
  });

  it('writes the bytes of before (no glass_depth) for an old project and the field for a new one', () => {
    const fresh = createInitialState();
    const on = rndrOf(sceneBytes(fresh));
    expect(on.length).toBe(76);
    expect(on.render.glassDepth).toBe(effectiveGlassBounces(fresh.render));
    const old = { ...fresh, render: { ...fresh.render, advanced: { ...fresh.render.advanced, glassBounces: 0 } } };
    const off = rndrOf(sceneBytes(old));
    expect(off.length).toBe(64);
    expect(off.render.glassDepth).toBe(0);
    // A render job's own settings win over the project's (the view carries them).
    const job = rndrOf(sceneBytes(old, { glassBounces: 30 }));
    expect(job.render.glassDepth).toBe(30);
    const tier = rndrOf(sceneBytes(old, { glassBounces: null }));
    expect(tier.render.glassDepth).toBe(effectiveGlassBounces(fresh.render));
    // The diffuse bounces are still RNDR.max_depth, untouched.
    expect(on.render.maxDepth).toBe(off.render.maxDepth);
  });
});

describe('through the store', () => {
  it('changes in one undoable step and goes back', () => {
    const store = createStore();
    const before = store.get().render.advanced;
    expect(before.glassBounces).toBeNull();
    store.dispatch({ type: 'render/set', patch: { advanced: { ...before, glassBounces: 0 } }, label: 'Glass bounces' });
    expect(store.get().render.advanced.glassBounces).toBe(0);
    store.dispatch({ type: 'render/set', patch: { advanced: { ...store.get().render.advanced, glassBounces: 40 } }, label: 'Glass bounces' });
    expect(store.get().render.advanced.glassBounces).toBe(40);
    store.undo();
    expect(store.get().render.advanced.glassBounces).toBe(0);
    store.undo();
    expect(store.get().render.advanced.glassBounces).toBeNull();
  });
});
