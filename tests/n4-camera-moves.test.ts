// Phase N4: the camera moves library (the moves of data/camera-moves.json applied at the playhead), the handheld camera
// (a seeded smooth noise on the camera's turn and position) and the ramps of the camera clips.
//
// Mutations it was checked to fail on (rule 3): applying a move as several undo steps; the noise seeded from the clock or
// Math.random; the shake not bounded by its intensity or not zero at intensity 0; an octave out of the normalisation; a
// ramp that does not end where it began; the handheld clip dropped from a saved project.

import { afterEach, describe, expect, it } from 'vitest';
import { clipCurve, clipEnd, evaluate, TARGET_MOVES, type MotionClip } from '../src/core/animation';
import { activeCamera } from '../src/core/camera';
import { expandCameraMove } from '../src/core/camera-moves';
import { bezierEase, DEFAULT_CURVE } from '../src/core/curve';
import {
  fractalNoise,
  handheldAt,
  handheldEnvelope,
  handheldFromPreset,
  HANDHELD_MAX_INTENSITY,
  noise1,
  sanitizeHandheld,
} from '../src/core/handheld';
import { createInitialState, createStore } from '../src/core/store';
import { CAMERA_MOVE_LIBRARY, HANDHELD_PRESETS } from '../src/data/camera-moves';
import { EASING_KINDS, TOOL_MOVES } from '../src/data/animation';
import { parseProject, serializeProject } from '../src/io/project';
import { addHandheldOver, applyCameraMove, applyHandheld, defaultHandheld, editHandheld, handheldClip, moveClips } from '../src/ui/camera-moves-commands';
import { GUIDES, guideKey } from '../src/ui/first-use';
import type { AppServices } from '../src/ui/ports';
import type { Ctx } from '../src/ui/reactive';
import { clipSentence } from '../src/ui/sentence';
import { setLang, STRINGS, type StringKey } from '../src/ui/strings';
import { createUiStore } from '../src/ui/ui-state';
import { dyn } from '../src/ui/names';
import { exampleState } from './helpers';

afterEach(() => setLang('en'));

function ctxOf(): Ctx {
  return { store: createStore(exampleState()), ui: createUiStore(), services: {} as unknown as AppServices };
}

// ------------------------------------------------------------------ the library

describe('every move of the library', () => {
  it('has the moves a product shot asks for', () => {
    const keys = CAMERA_MOVE_LIBRARY.map((m) => m.key);
    for (const k of ['turntable', 'three_quarter_push_in', 'pull_back_reveal', 'truck_slide', 'pedestal', 'crane', 'arc_rise']) expect(keys).toContain(k);
  });

  it('expands to valid keyframes: finite clips with positive length, of kinds the animation knows', () => {
    const s = exampleState();
    const cam = activeCamera(s);
    for (const m of CAMERA_MOVE_LIBRARY) {
      const made = moveClips(s, m.key);
      expect(made, m.key).not.toBeNull();
      expect(made!.clips.length, m.key).toBeGreaterThan(0);
      for (const c of made!.clips) {
        expect(Number.isFinite(c.start) && c.start >= 0, `${m.key} start`).toBe(true);
        expect(Number.isFinite(c.duration) && c.duration > 0, `${m.key} duration`).toBe(true);
        expect(Number.isFinite(c.amount), `${m.key} amount`).toBe(true);
        expect(EASING_KINDS.map((e) => e.key), `${m.key} easing`).toContain(c.easing);
        const allowed = c.target.kind === 'CAMERA' ? TARGET_MOVES.CAMERA : TARGET_MOVES.SUBJECT;
        expect(allowed, `${m.key} ${c.move}`).toContain(c.move);
      }
      // And they play: the posed camera is finite at every instant of the move.
      const store = createStore(s);
      for (const c of made!.clips) store.dispatch({ type: 'anim/addClip', clip: c });
      for (const t of [0, 0.25, 0.5, 0.75, 1].map((x) => x * m.durationS)) {
        const p = evaluate(store.get(), t).camera;
        if (p) for (const v of [p.azimuth, p.elevation, p.distance, p.focalMm, ...p.target]) expect(Number.isFinite(v), `${m.key} at ${t}`).toBe(true);
      }
      void cam;
    }
  });

  it('uses the expander of A6: the same clips as expandCameraMove with the playhead as the start', () => {
    const s = exampleState();
    const cam = activeCamera(s);
    const m = CAMERA_MOVE_LIBRARY.find((x) => x.key === 'three_quarter_push_in')!;
    const direct = expandCameraMove(m, { focalMm: cam.focalMm, focusDistanceMm: cam.focusDistance }, { start: 0 }).clips;
    expect(moveClips(s, m.key)!.clips).toEqual(direct);
  });

  it('the parameters scale it: length, distance, angle and the ramp', () => {
    const s = exampleState();
    const base = moveClips(s, 'arc_rise')!.clips;
    const wide = moveClips(s, 'arc_rise', { durationS: 12, anglePct: 50 })!.clips;
    expect(wide[0].duration).toBeCloseTo(base[0].duration * 2, 9);
    expect(wide[0].amount).toBeCloseTo(base[0].amount * 0.5, 9);
    const push = moveClips(s, 'three_quarter_push_in')!.clips.find((c) => c.move === 'DOLLY')!;
    expect(moveClips(s, 'three_quarter_push_in', { distancePct: 200 })!.clips.find((c) => c.move === 'DOLLY')!.amount).toBeCloseTo(push.amount * 2, 9);
    for (const c of moveClips(s, 'arc_rise', { ease: 'EASE_OUT' })!.clips) expect(c.easing).toBe('EASE_OUT');
    for (const c of moveClips(s, 'arc_rise', { ease: 'CUSTOM', curve: [0.1, 0.2, 0.3, 0.4] })!.clips) expect(c.curve).toEqual([0.1, 0.2, 0.3, 0.4]);
    expect(moveClips(s, 'no-such-move')).toBeNull();
  });
});

// ------------------------------------------------------------------ applying one

describe('applying a move', () => {
  it('adds its clips at the playhead, on the camera, as one undo step', () => {
    const ctx = ctxOf();
    ctx.store.dispatch({ type: 'anim/playhead', t: 2.34 });
    const before = ctx.store.get().animation.clips.length;
    const steps = ctx.store.history().undo.length;
    const ids = applyCameraMove(ctx, 'arc_rise');
    const s = ctx.store.get();
    const m = CAMERA_MOVE_LIBRARY.find((x) => x.key === 'arc_rise')!;
    expect(ids).toHaveLength(m.clips.length);
    expect(s.animation.clips.length).toBe(before + m.clips.length);
    for (const id of ids) {
      const c = s.animation.clips.find((x) => x.id === id)!;
      expect(c.target.kind).toBe('CAMERA');
      expect(c.start).toBeCloseTo(2.3, 9);
    }
    expect(ctx.store.history().undo.length).toBe(steps + 1);
    expect(ctx.ui.get().selectedClips).toEqual(ids);
    ctx.store.undo();
    expect(ctx.store.get().animation.clips.length).toBe(before);
  });

  it('a turntable goes on the product, an unknown move adds nothing', () => {
    const ctx = ctxOf();
    const [id] = applyCameraMove(ctx, 'turntable');
    expect(ctx.store.get().animation.clips.find((c) => c.id === id)!.target.kind).toBe('SUBJECT');
    const n = ctx.store.get().animation.clips.length;
    expect(applyCameraMove(ctx, 'nope')).toEqual([]);
    expect(ctx.store.get().animation.clips.length).toBe(n);
  });

  it('a rack focus that starts from another distance sets the camera and still undoes in one step', () => {
    const ctx = ctxOf();
    const before = activeCamera(ctx.store.get()).focusDistance;
    const ids = applyCameraMove(ctx, 'rack_focus');
    expect(ids.length).toBeGreaterThan(0);
    ctx.store.undo();
    expect(activeCamera(ctx.store.get()).focusDistance).toBe(before);
    expect(ctx.store.get().animation.clips).toHaveLength(0);
  });
});

// ------------------------------------------------------------------ the handheld noise

describe('the handheld noise', () => {
  const P = handheldFromPreset('medium')!;

  it('is the same for the same seed, whatever the order it is asked in', () => {
    const times = [0, 0.3, 1.7, 12.5, 100.01];
    const a = times.map((t) => handheldAt(P, t));
    const b = [...times].reverse().map((t) => handheldAt(P, t)).reverse();
    expect(b).toEqual(a);
    // Pinned values: they must be the same on every machine (integer hashing, IEEE arithmetic).
    expect(noise1(7, 0, 0.5)).toBeCloseTo(0.11770743367208802, 12);
    expect(fractalNoise(1, 0, 0.37, 0.5, 3)).toBeCloseTo(-0.19084649622595612, 12);
    expect(fractalNoise(1, 3, 12.5, 2, 4)).toBeCloseTo(0.14765874975073584, 12);
    expect(handheldAt({ ...P, seed: 99 }, 1.7)).not.toEqual(handheldAt(P, 1.7));
  });

  it('is bounded by its intensity and its amplitudes', () => {
    for (const intensity of [0.25, 1, HANDHELD_MAX_INTENSITY]) {
      const p = { ...P, intensity };
      let maxPitch = 0;
      for (let i = 0; i < 4000; i++) {
        const s = handheldAt(p, i * 0.0137);
        maxPitch = Math.max(maxPitch, Math.abs(s.pitchDeg));
        expect(Math.abs(s.pitchDeg)).toBeLessThanOrEqual(p.pitchDeg * intensity + 1e-12);
        expect(Math.abs(s.yawDeg)).toBeLessThanOrEqual(p.yawDeg * intensity + 1e-12);
        for (const o of s.offset) expect(Math.abs(o)).toBeLessThanOrEqual(p.positionParts * intensity + 1e-12);
      }
      // And it does shake: it reaches a good part of its bound.
      expect(maxPitch).toBeGreaterThan(0.3 * p.pitchDeg * intensity);
    }
  });

  it('is exactly zero at intensity 0, and outside the clip', () => {
    for (let i = 0; i < 50; i++) expect(handheldAt({ ...P, intensity: 0 }, i * 0.31)).toEqual({ pitchDeg: 0, yawDeg: 0, offset: [0, 0, 0] });
    expect(handheldAt(P, 1, 0)).toEqual({ pitchDeg: 0, yawDeg: 0, offset: [0, 0, 0] });
    expect(handheldEnvelope(2, 5, 1.99)).toBe(0);
    expect(handheldEnvelope(2, 5, 5.01)).toBe(0);
    expect(handheldEnvelope(2, 5, 3.5)).toBe(1);
  });

  it('is continuous: no jump between frames, including where the clip begins and ends', () => {
    const fps = 60;
    for (const key of HANDHELD_PRESETS.map((p) => p.key)) {
      const p = handheldFromPreset(key, { intensity: 1 })!;
      // The noise moves at most about (2 × 1.875 × top frequency) of its range per second: bound a frame by that.
      const top = p.frequencyHz * 2 ** (p.octaves - 1);
      const bound = (3.75 * top) / fps;
      let prev = handheldAt(p, 0, handheldEnvelope(1, 9, 0));
      for (let i = 1; i < 12 * fps; i++) {
        const t = i / fps;
        const s = handheldAt(p, t, handheldEnvelope(1, 9, t));
        expect(Math.abs(s.pitchDeg - prev.pitchDeg), `${key} pitch at ${t}`).toBeLessThanOrEqual(p.pitchDeg * (bound + 0.1) + 1e-9);
        expect(Math.abs(s.yawDeg - prev.yawDeg), `${key} yaw at ${t}`).toBeLessThanOrEqual(p.yawDeg * (bound + 0.1) + 1e-9);
        prev = s;
      }
    }
  });

  it('keeps its parameters within limits', () => {
    const wild = sanitizeHandheld({ seed: 3.9, intensity: 99, frequencyHz: -4, octaves: 40, pitchDeg: -1, yawDeg: Number.NaN, positionParts: 1 })!;
    expect(wild.intensity).toBe(HANDHELD_MAX_INTENSITY);
    expect(wild.frequencyHz).toBeGreaterThan(0);
    expect(wild.octaves).toBeLessThanOrEqual(5);
    expect(wild.pitchDeg).toBe(0);
    expect(wild.yawDeg).toBe(0);
    expect(sanitizeHandheld(undefined)).toBeNull();
    expect(handheldFromPreset('nope')).toBeNull();
  });
});

// ------------------------------------------------------------------ the handheld clip

describe('the handheld clip', () => {
  it('shakes the camera over its time, and leaves it alone outside, as the other clips play', () => {
    const ctx = ctxOf();
    const s0 = ctx.store.get();
    const cam = activeCamera(s0);
    ctx.store.dispatch({ type: 'anim/addClip', clip: handheldClip(handheldFromPreset('strong')!, 2, 4) });
    const at = (t: number) => evaluate(ctx.store.get(), t).camera!;
    // Outside the clip: the camera as it is.
    for (const t of [0, 1.9, 6.1]) {
      expect(at(t).azimuth).toBe(cam.azimuth);
      expect(at(t).elevation).toBe(cam.elevation);
    }
    // Inside: it moves, but within the bound of the preset (a turn about where it stands, and a little of the position).
    let moved = 0;
    for (let t = 2.5; t < 5.5; t += 0.05) {
      const p = at(t);
      moved = Math.max(moved, Math.abs(p.azimuth - cam.azimuth) + Math.abs(p.elevation - cam.elevation));
      expect(Math.abs(p.azimuth - cam.azimuth)).toBeLessThan(2);
      expect(p.distance).toBeCloseTo(cam.distance, 6);
    }
    expect(moved).toBeGreaterThan(0.05);
  });

  it('plays the same on a project opened from its file (the same seed, the same shake)', async () => {
    const ctx = ctxOf();
    ctx.store.dispatch({ type: 'anim/playhead', t: 1 });
    const id = applyHandheld(ctx, { ...defaultHandheld('subtle'), seed: 4242 }, 5)!;
    expect(id).toBeTruthy();
    const back = parseProject(await serializeProject(ctx.store.get()).text());
    const c = back.animation.clips.find((x) => x.move === 'HANDHELD')!;
    expect(c.handheld).toEqual(ctx.store.get().animation.clips.find((x) => x.move === 'HANDHELD')!.handheld);
    for (const t of [1.2, 2.5, 3.3, 5.9]) expect(evaluate(back, t).camera).toEqual(evaluate(ctx.store.get(), t).camera);
  });

  it('goes over a camera clip with its span, as one undo step; not over a part\'s clip', () => {
    const ctx = ctxOf();
    const [orbit] = applyCameraMove(ctx, 'three_quarter_push_in');
    const clip = ctx.store.get().animation.clips.find((c) => c.id === orbit)!;
    const steps = ctx.store.history().undo.length;
    const id = addHandheldOver(ctx, orbit)!;
    const h = ctx.store.get().animation.clips.find((c) => c.id === id)!;
    expect(h.move).toBe('HANDHELD');
    expect(h.start).toBe(clip.start);
    expect(clipEnd(h)).toBeCloseTo(clipEnd(clip), 9);
    expect(ctx.store.history().undo.length).toBe(steps + 1);
    ctx.store.undo();
    expect(ctx.store.get().animation.clips.some((c) => c.id === id)).toBe(false);
    const [turn] = applyCameraMove(ctx, 'turntable');
    expect(addHandheldOver(ctx, turn)).toBeNull();
  });

  it('edits within its limits, and the edit undoes', () => {
    const ctx = ctxOf();
    const id = applyHandheld(ctx, defaultHandheld('medium'), 4)!;
    editHandheld(ctx, id, { intensity: 50, frequencyHz: 100 });
    const p = ctx.store.get().animation.clips.find((c) => c.id === id)!.handheld!;
    expect(p.intensity).toBe(HANDHELD_MAX_INTENSITY);
    expect(p.frequencyHz).toBeLessThanOrEqual(6);
    ctx.store.undo();
    expect(ctx.store.get().animation.clips.find((c) => c.id === id)!.handheld!.intensity).toBe(1);
  });

  it('is a tool\'s clip: the wizard does not offer it, the sentence says it, the camera may have it', () => {
    expect(TOOL_MOVES.has('HANDHELD')).toBe(true);
    expect(TARGET_MOVES.CAMERA).toContain('HANDHELD');
    const ctx = ctxOf();
    const id = applyHandheld(ctx, defaultHandheld('medium'), 4)!;
    const c = ctx.store.get().animation.clips.find((x) => x.id === id) as MotionClip;
    expect(clipSentence(ctx.store.get(), c, 'en')).toContain('handheld');
    expect(clipSentence(ctx.store.get(), c, 'es')).toContain('mano');
  });
});

// ------------------------------------------------------------------ the ramps

describe('the ramps', () => {
  const RAMPS = EASING_KINDS.filter((e) => e.key !== 'CUSTOM').map((e) => e.key);

  it('keep the start and the end of the clip: 0 at its start, 1 at its end', () => {
    for (const easing of RAMPS) {
      expect(clipCurve({ easing }, 0), easing).toBeCloseTo(0, 12);
      expect(clipCurve({ easing }, 1), easing).toBeCloseTo(1, 12);
    }
    for (const curve of [DEFAULT_CURVE, [0.9, 0, 0.1, 1], [0, 0.7, 1, 0.3], [0.5, -2, 0.5, 3]] as [number, number, number, number][]) {
      expect(clipCurve({ easing: 'CUSTOM', curve }, 0)).toBeCloseTo(0, 6);
      expect(clipCurve({ easing: 'CUSTOM', curve }, 1)).toBeCloseTo(1, 6);
    }
    for (const smoothness of [0, 0.25, 0.5, 0.75, 1]) {
      expect(clipCurve({ easing: 'EASE', smoothness }, 0)).toBeCloseTo(0, 12);
      expect(clipCurve({ easing: 'EASE', smoothness }, 1)).toBeCloseTo(1, 12);
    }
  });

  it('are monotonic for the standard eases', () => {
    for (const easing of RAMPS) {
      let prev = -1;
      for (let i = 0; i <= 400; i++) {
        const v = clipCurve({ easing }, i / 400);
        expect(v, `${easing} at ${i / 400}`).toBeGreaterThanOrEqual(prev - 1e-12);
        prev = v;
      }
    }
    // The classic custom curve is one of them too.
    let prev = -1;
    for (let i = 0; i <= 400; i++) {
      const v = bezierEase(i / 400, DEFAULT_CURVE);
      expect(v).toBeGreaterThanOrEqual(prev - 1e-9);
      prev = v;
    }
  });

  it('retime a move without moving where it ends: every ramp lands the camera on the same end pose', () => {
    const s = exampleState();
    const endOf = (ease: (typeof RAMPS)[number]) => {
      const store = createStore(s);
      for (const c of moveClips(s, 'arc_rise', { ease })!.clips) store.dispatch({ type: 'anim/addClip', clip: c });
      const m = CAMERA_MOVE_LIBRARY.find((x) => x.key === 'arc_rise')!;
      return { start: evaluate(store.get(), 0).camera, end: evaluate(store.get(), m.durationS).camera, mid: evaluate(store.get(), m.durationS / 2).camera };
    };
    const ref = endOf('LINEAR');
    for (const e of RAMPS) {
      const r = endOf(e);
      expect(r.end!.azimuth).toBeCloseTo(ref.end!.azimuth, 9);
      expect(r.end!.elevation).toBeCloseTo(ref.end!.elevation, 9);
      expect(r.start!.azimuth).toBeCloseTo(ref.start!.azimuth, 9);
    }
    // Ease in is behind linear at the middle, ease out ahead of it.
    expect(endOf('EASE_IN').mid!.azimuth - ref.start!.azimuth).toBeLessThan(ref.mid!.azimuth - ref.start!.azimuth);
    expect(endOf('EASE_OUT').mid!.azimuth - ref.start!.azimuth).toBeGreaterThan(ref.mid!.azimuth - ref.start!.azimuth);
  });
});

// ------------------------------------------------------------------ saved with the project

describe('save and load', () => {
  it('the moves applied and a handheld bar come back as they were', async () => {
    const ctx = ctxOf();
    applyCameraMove(ctx, 'arc_rise', { durationS: 7, ease: 'EASE_OUT' });
    applyHandheld(ctx, { ...defaultHandheld('strong'), seed: 77, frequencyHz: 1.25 }, 7);
    const back = parseProject(await serializeProject(ctx.store.get()).text());
    expect(back.animation.clips).toEqual(ctx.store.get().animation.clips);
    // A project saved before N4 has no handheld clip: it still opens and plays.
    const old = exampleState();
    expect(parseProject(await serializeProject(old).text()).animation.clips).toEqual([]);
  });

  it('a damaged shake in a file plays as no shake rather than as NaN', () => {
    const ctx = ctxOf();
    const cam = activeCamera(ctx.store.get());
    ctx.store.dispatch({ type: 'anim/addClip', clip: { target: { kind: 'CAMERA' }, move: 'HANDHELD', shot: null, start: 0, duration: 4, amount: 0, easing: 'LINEAR', handheld: { seed: Number.NaN, intensity: Number.NaN } as never } });
    const p = evaluate(ctx.store.get(), 2).camera!;
    expect(Number.isFinite(p.azimuth) && Number.isFinite(p.elevation)).toBe(true);
    expect(Number.isFinite(cam.azimuth)).toBe(true);
    const bare = createStore(createInitialState());
    expect(bare.get().animation.clips).toEqual([]);
  });
});

// ------------------------------------------------------------------ the words

describe('the strings', () => {
  const keys = Object.keys(STRINGS.en).filter((k) => k.startsWith('moves.') || k === 'say.HANDHELD' || /^undo\.(addCameraMove|addHandheld|editHandheld)$/.test(k) || k.startsWith('fug.camera-moves') || k === 'fug.name.camera-moves');

  it('exist in English and in Spanish', () => {
    expect(keys.length).toBeGreaterThan(25);
    for (const k of keys) {
      expect(STRINGS.en[k as StringKey], k).toBeTruthy();
      expect(STRINGS.es[k as StringKey], k).toBeTruthy();
    }
  });

  it('the first-use guide of the library has its words and 3 to 6 steps', () => {
    const g = GUIDES.find((x) => x.id === 'camera-moves')!;
    expect(g).toBeTruthy();
    expect(g.steps.length).toBeGreaterThanOrEqual(3);
    expect(g.steps.length).toBeLessThanOrEqual(6);
    for (const s of g.steps) for (const part of ['title', 'text'] as const) {
      expect(STRINGS.en[guideKey('camera-moves', s.id, part)], `${s.id} ${part}`).toBeTruthy();
      expect(STRINGS.es[guideKey('camera-moves', s.id, part)], `${s.id} ${part}`).toBeTruthy();
    }
    expect(STRINGS.en[dyn('fug.name.camera-moves')]).toBeTruthy();
  });

  it('every move of the library has its name and description in both languages', () => {
    for (const m of [...CAMERA_MOVE_LIBRARY, ...HANDHELD_PRESETS]) {
      expect(m.name.en && m.name.es, m.key).toBeTruthy();
      expect(m.description.en && m.description.es, m.key).toBeTruthy();
    }
  });
});
