// Phase WS5 without the DOM (the browser walk is tools/physics-workspace-check.mjs ▸ run): the simulation a run left
// recorded, from the Physics workspace. Where it is in time and what it holds; the frames that show it, at the
// animation's rate and at a render's own; playing it and moving through it; Render animation… setting the render to
// the recording's range in one undo step; the words in both languages.

import { describe, expect, it } from 'vitest';
import type { MotionClip } from '../src/core/animation';
import { makeTrack, physicsClip, POSE_FLOATS } from '../src/core/physics';
import { recording, recordingKind } from '../src/core/physics-recording';
import { frameRange, frameTime } from '../src/core/render';
import { createInitialState, createStore, reduce, type ProjectState } from '../src/core/store';
import { playRecording, renderRecording, seekRecording } from '../src/ui/physics-recording';
import type { AppServices } from '../src/ui/ports';
import type { Ctx } from '../src/ui/reactive';
import { STRINGS } from '../src/ui/strings';
import { createUiStore } from '../src/ui/ui-state';
import { exampleState, keyIds } from './helpers';

/** A recorded fall of `frames` frames at 24 fps, starting at `start` seconds. */
function fall(id: string, mover: string, start: number, frames: number): MotionClip {
  return physicsClip(id, mover, start, makeTrack(24, new Float32Array(frames * POSE_FLOATS)));
}

function withClips(...clips: MotionClip[]): ProjectState {
  return reduce(exampleState(), { type: 'physics/begin', clips });
}

function ctxOf(state: ProjectState): Ctx {
  return { store: createStore(state), ui: createUiStore(), services: {} as AppServices };
}

describe('the recording a run left', () => {
  it('none in a project that simulated nothing; an animation made by hand is not one', () => {
    expect(recording(createInitialState())).toBeNull();
    const s = reduce(exampleState(), { type: 'anim/addClip', clip: { target: { kind: 'CAMERA' }, move: 'ORBIT', shot: null, start: 0, duration: 4, amount: 90, easing: 'EASE' } });
    expect(recording(s)).toBeNull();
    expect(recordingKind(s.animation.clips[0])).toBeNull();
  });

  it('spans from its first clip to its last one’s end, and its frames end on the one where everything came to rest', () => {
    const ids = keyIds(exampleState());
    // Two bodies: 49 frames from 0 s (2 s) and 25 frames from 1.5 s (1 s): the recording is 0 to 2.5 s.
    const s = withClips(fall('c1', ids.cap, 0, 49), fall('c2', ids.collar, 1.5, 25));
    const r = recording(s)!;
    expect(r).toMatchObject({ start: 0, end: 2.5, fps: 24, from: 1, to: 61, frames: 61, bodies: 2, cloth: 0, liquids: 0, weather: false, glass: false });
    // The last frame is the instant of its end, the first that of its start.
    expect(frameTime(r.from, r.fps)).toBe(r.start);
    expect(frameTime(r.to, r.fps)).toBe(r.end);
    // A render at another rate counts its own frames.
    expect(recording(s, 12)).toMatchObject({ from: 1, to: 31, frames: 31, fps: 12 });
    // A recording that starts later (the playhead was at 3 s when Start was pressed).
    const late = recording(withClips(fall('c1', ids.cap, 3, 49)))!;
    expect(late).toMatchObject({ start: 3, end: 5, from: 73, to: 121, frames: 49 });
  });

  it('says what it holds: bodies, cloth, liquids, the weather on the parts, the front glass', () => {
    const ids = keyIds(exampleState());
    const body = fall('c1', ids.cap, 0, 25);
    const kinds = [
      body,
      { ...fall('c2', ids.body, 0, 25), track: undefined, cloth: {} as never },
      { ...fall('c3', ids.label, 0, 25), track: undefined, liquid: {} as never },
      { ...fall('c4', ids.base, 0, 25), track: undefined, target: { kind: 'SCENE' as const }, parts: {} as never },
      { ...fall('c5', ids.base, 0, 25), track: undefined, target: { kind: 'CAMERA' as const }, glass: {} as never },
    ];
    expect(kinds.map(recordingKind)).toEqual(['BODY', 'CLOTH', 'LIQUID', 'WEATHER', 'GLASS']);
    const r = recording({ ...exampleState(), animation: { ...exampleState().animation, clips: kinds } })!;
    expect(r).toMatchObject({ bodies: 1, cloth: 1, liquids: 1, weather: true, glass: true });
    // A PHYSICS clip that lost what it recorded is not part of it.
    expect(recordingKind({ ...body, track: undefined })).toBeNull();
  });
});

describe('from the Physics workspace', () => {
  it('Play starts at the recording’s start when the playhead is outside it, and pauses; the slider stays inside it', () => {
    const ids = keyIds(exampleState());
    const ctx = ctxOf(withClips(fall('c1', ids.cap, 1, 49)));
    playRecording(ctx);
    expect(ctx.store.get().animation).toMatchObject({ playing: true, playhead: 1 });
    playRecording(ctx);
    expect(ctx.store.get().animation.playing).toBe(false);
    seekRecording(ctx, 2);
    playRecording(ctx);
    // Inside it, it goes on from where it is.
    expect(ctx.store.get().animation).toMatchObject({ playing: true, playhead: 2 });
    seekRecording(ctx, 99);
    expect(ctx.store.get().animation).toMatchObject({ playing: false, playhead: 3 });
    seekRecording(ctx, -5);
    expect(ctx.store.get().animation.playhead).toBe(1);
    // At its end, Play starts over.
    seekRecording(ctx, 3);
    playRecording(ctx);
    expect(ctx.store.get().animation.playhead).toBe(1);
    // With nothing recorded, nothing happens.
    const empty = ctxOf(exampleState());
    playRecording(empty);
    expect(empty.store.get().animation.playing).toBe(false);
  });

  it('Render animation… sets the render to the recording’s frames and opens the window, in one undo step', () => {
    const ids = keyIds(exampleState());
    const ctx = ctxOf(withClips(fall('c1', ids.cap, 1, 49)));
    ctx.store.dispatch({ type: 'render/set', patch: { animation: { ...ctx.store.get().render.animation, fps: 12 } } });
    const undo = ctx.store.history().undo.length;
    expect(renderRecording(ctx)).toBe(true);
    const r = ctx.store.get().render;
    // At the render's 12 fps: 1 s to 3 s are frames 13 to 37. Mutation checked: counted at the animation's 24 fps
    // the range is 25 to 73, twice as long as the recording.
    expect(r.mode).toBe('ANIMATION');
    expect(r.animation).toMatchObject({ range: 'RANGE', from: 13, to: 37, fps: 12 });
    expect(frameRange(r.animation, 3)).toEqual({ first: 13, last: 37, count: 25 });
    expect(ctx.store.history().undo.length).toBe(undo + 1);
    expect(ctx.ui.get().renderWindow).toEqual({ kind: 'NEW' });
    expect(ctx.store.get().animation.playing).toBe(false);
    // Asked again with the render already there: no second undo step.
    ctx.ui.set({ renderWindow: null });
    renderRecording(ctx);
    expect(ctx.store.history().undo.length).toBe(undo + 1);
    expect(renderRecording(ctxOf(exampleState()))).toBe(false);
  });

  it('the words exist in both languages', () => {
    const keys = Object.keys(STRINGS.en).filter((k) => k.startsWith('physw.rec') || k === 'physw.noRecording' || k === 'physw.playRecording' || k === 'physw.renderRecordingTip');
    expect(keys.length).toBeGreaterThanOrEqual(14);
    for (const key of keys) expect(((STRINGS.es as Record<string, string>)[key] ?? '').length, key).toBeGreaterThan(0);
  });
});
