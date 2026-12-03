// Phase WS3 without the DOM (the browser walk is tools/video-edit-check.mjs): the Video workspace's edit. Where the
// clips fall, with transitions that overlap and dips that do not; what a frame is made of (which sources at which of
// their instants, the mix of a dissolve, the uncovering of a wipe, the shifts of a push and a slide, the wash of a dip
// and of the ending, the titles); the edits as undo steps (add, trim, split, move, duplicate, speed, reverse); what is
// read from a file; which results are footage; the commands and their keys; the words in both languages.

import { describe, expect, it } from 'vitest';
import type { ResultMeta } from '../src/core/results';
import { createInitialState, createStore, reduce, type ProjectState } from '../src/core/store';
import {
  clipFromSource,
  clipSeconds,
  defaultVideo,
  dipAround,
  editFrames,
  editSeconds,
  fitRect,
  frameAt,
  frameSources,
  layout,
  overlapBefore,
  sanitizeClip,
  sanitizeVideo,
  sourceTime,
  splitVideoClip,
  titleOpacity,
  type NewClip,
  type VideoState,
} from '../src/core/video-edit';
import { TITLE_PLACES, TRANSITION_DIRECTIONS, VIDEO_ENDINGS, VIDEO_FITS, VIDEO_LIMITS, VIDEO_SIZES, VIDEO_TRANSITIONS } from '../src/data/video';
import { loadProject, serializeProject } from '../src/io/project';
import type { AppServices } from '../src/ui/ports';
import type { Ctx } from '../src/ui/reactive';
import { STRINGS } from '../src/ui/strings';
import { createUiStore, WORKSPACES } from '../src/ui/ui-state';
import * as video from '../src/ui/video';
import { exportContainer, exportContainers, exportName } from '../src/ui/video-export';
import { exportTime } from '../src/ui/video-player';

const src = (id: string, seconds: number, fps = 24, w = 1920, h = 1080) => clipFromSource({ id, name: `${id}.mp4`, width: w, height: h, seconds, fps });
const still = (id: string) => clipFromSource({ id, name: `${id}.png`, width: 1000, height: 1000, seconds: 0, fps: 0 });
const add = (s: ProjectState, clip: NewClip, index?: number): ProjectState => reduce(s, { type: 'video/add', clip, index });
const set = (s: ProjectState, id: string, patch: Parameters<typeof reduce>[1] extends infer A ? (A extends { type: 'video/set'; patch: infer P } ? P : never) : never): ProjectState => reduce(s, { type: 'video/set', id, patch });

/** Three clips: a 4 s video, a 2 s video and a 6 s one. */
function three(): ProjectState {
  return add(add(add(createInitialState(), src('a', 4)), src('b', 2)), src('c', 6));
}
const v = (s: ProjectState): VideoState => s.video;

describe('the catalogues', () => {
  it('seven transitions, which overlap and which go somewhere; every label in both languages', () => {
    expect(VIDEO_TRANSITIONS.map((t) => t.key)).toEqual(['CUT', 'DISSOLVE', 'DIP_BLACK', 'DIP_WHITE', 'WIPE', 'PUSH', 'SLIDE']);
    expect(VIDEO_TRANSITIONS.filter((t) => t.overlap).map((t) => t.key)).toEqual(['DISSOLVE', 'WIPE', 'PUSH', 'SLIDE']);
    expect(VIDEO_TRANSITIONS.filter((t) => t.directed).map((t) => t.key)).toEqual(['WIPE', 'PUSH', 'SLIDE']);
    for (const list of [VIDEO_TRANSITIONS, TRANSITION_DIRECTIONS, VIDEO_ENDINGS, VIDEO_FITS, TITLE_PLACES, VIDEO_SIZES]) for (const item of list) for (const text of [item.label.en, item.label.es]) expect(text.length, item.key).toBeGreaterThan(0);
    for (const s of VIDEO_SIZES) expect(s.width % 2 + s.height % 2, s.key).toBe(0);
    expect(WORKSPACES).toEqual(['render', 'animation', 'physics', 'video', 'queue']);
  });
});

describe('where the clips fall', () => {
  it('one after another with no gap; the first clip gives the edit its picture and its rate', () => {
    const s = add(add(createInitialState(), src('a', 4, 30, 1280, 721)), src('b', 2));
    expect(layout(v(s)).map((p) => [p.start, p.end])).toEqual([[0, 4], [4, 6]]);
    expect(editSeconds(v(s))).toBe(6);
    expect(v(s)).toMatchObject({ width: 1280, height: 722, fps: 30 });
    expect(editFrames(v(s))).toBe(180);
    // The second clip does not change the picture.
    expect(v(add(s, src('c', 1, 60, 640, 360)))).toMatchObject({ width: 1280, height: 722, fps: 30 });
    expect(editSeconds(defaultVideo())).toBe(0);
    expect(editFrames(defaultVideo())).toBe(0);
  });

  it('a transition that overlaps starts its clip that much earlier; a dip does not move anything', () => {
    let s = three();
    const [, b, c] = v(s).clips;
    s = set(s, b.id, { transition: { kind: 'DISSOLVE', duration: 0.5 } });
    s = set(s, c.id, { transition: { kind: 'DIP_BLACK', duration: 1 } });
    expect(layout(v(s)).map((p) => [p.start, p.end, p.lead])).toEqual([[0, 4, 0], [3.5, 5.5, 0.5], [5.5, 11.5, 0]]);
    expect(editSeconds(v(s))).toBe(11.5);
    expect(overlapBefore(v(s).clips, 1)).toBe(0.5);
    expect(dipAround(v(s).clips, 2)).toBe(1);
    // Never more than half of either clip: a 2 s clip shares 1 s at most at each end.
    s = set(s, b.id, { transition: { kind: 'WIPE', duration: 5 } });
    expect(overlapBefore(v(s).clips, 1)).toBe(1);
    // The first clip has nothing before it to overlap.
    s = set(s, v(s).clips[0].id, { transition: { kind: 'DISSOLVE', duration: 1 } });
    expect(overlapBefore(v(s).clips, 0)).toBe(0);
    expect(layout(v(s))[0].start).toBe(0);
  });

  it('a clip lasts its part over its speed; an image the seconds it stays', () => {
    let s = add(add(createInitialState(), src('a', 4)), still('p'));
    const [a, p] = v(s).clips;
    s = set(s, a.id, { in: 1, out: 3, speed: 2 });
    expect(clipSeconds(v(s).clips[0])).toBe(1);
    expect(clipSeconds(p)).toBe(VIDEO_LIMITS.stillSeconds);
    s = set(s, p.id, { out: 5, speed: 3, reverse: true });
    // An image has no speed and no backwards.
    expect(v(s).clips[1]).toMatchObject({ out: 5, speed: 1, reverse: false });
    expect(editSeconds(v(s))).toBe(6);
  });
});

describe('which instant of its source a clip shows', () => {
  it('forwards from its start, backwards from its end, at its speed, never past its part', () => {
    const c = { ...src('a', 4), id: 'v1', in: 1, out: 3 };
    expect(sourceTime(c, 0)).toBe(1);
    expect(sourceTime(c, 1)).toBe(2);
    // The end shows the last frame of the part, not the one after it.
    expect(sourceTime(c, 2)).toBeCloseTo(3 - 0.5 / 24, 9);
    expect(sourceTime({ ...c, speed: 2 }, 0.5)).toBe(2);
    expect(sourceTime({ ...c, reverse: true }, 0)).toBeCloseTo(3 - 0.5 / 24, 9);
    expect(sourceTime({ ...c, reverse: true }, 1)).toBe(2);
    expect(sourceTime({ ...c, reverse: true }, 2)).toBe(1);
    expect(sourceTime({ ...still('p'), id: 'v2' }, 1.5)).toBe(0);
  });
});

describe('what a frame is made of', () => {
  it('one clip at its instant; at a cut, the next one', () => {
    const s = three();
    const [a, b] = v(s).clips;
    expect(frameAt(v(s), 1).layers).toEqual([{ clip: a.id, source: 'a', kind: 'VIDEO', time: 1, fit: 'FIT', opacity: 1 }]);
    expect(frameAt(v(s), 4).layers).toMatchObject([{ clip: b.id, time: 0 }]);
    expect(frameAt(v(s), 3.999).layers).toMatchObject([{ clip: a.id }]);
    // Past the end: the last frame.
    expect(frameAt(v(s), 99).layers).toMatchObject([{ source: 'c' }]);
    expect(frameAt(defaultVideo(), 0)).toEqual({ background: 'BLACK', layers: [], wash: null, titles: [] });
    expect(frameSources(frameAt(v(s), 1))).toEqual(['a']);
  });

  it('a dissolve mixes the two clips over the seconds they share, each at its own instant', () => {
    let s = three();
    const [a, b] = v(s).clips;
    s = set(s, b.id, { transition: { kind: 'DISSOLVE', duration: 1 } });
    // b starts at 3 s; at 3.25 s it is a quarter in. Mutation checked: without the overlap b starts at 4 s.
    const f = frameAt(v(s), 3.25);
    expect(f.layers).toHaveLength(2);
    expect(f.layers[0]).toMatchObject({ clip: a.id, time: 3.25, opacity: 1 });
    expect(f.layers[1]).toMatchObject({ clip: b.id, time: 0.25, opacity: 0.25 });
    expect(frameSources(f)).toEqual(['a', 'b']);
    expect(frameAt(v(s), 4).layers).toMatchObject([{ clip: b.id, time: 1 }]);
    expect(f.wash).toBeNull();
  });

  it('a wipe uncovers, a push moves both, a slide moves the incoming one', () => {
    let s = three();
    const [a, b] = v(s).clips;
    s = set(s, b.id, { transition: { kind: 'WIPE', duration: 1, direction: 'RIGHT' } });
    let f = frameAt(v(s), 3.5);
    expect(f.layers[0]).toMatchObject({ clip: a.id, opacity: 1 });
    expect(f.layers[1]).toMatchObject({ clip: b.id, opacity: 1, reveal: { direction: 'RIGHT', amount: 0.5 } });
    expect(f.layers[0].shift).toBeUndefined();
    s = set(s, b.id, { transition: { kind: 'PUSH', duration: 1, direction: 'LEFT' } });
    f = frameAt(v(s), 3.25);
    // The outgoing clip leaves to the left as the incoming one arrives from the right: a quarter and three quarters.
    expect(f.layers[0].shift).toEqual({ direction: 'LEFT', amount: 0.25 });
    expect(f.layers[1].shift).toEqual({ direction: 'RIGHT', amount: 0.75 });
    s = set(s, b.id, { transition: { kind: 'SLIDE', duration: 1, direction: 'UP' } });
    f = frameAt(v(s), 3.25);
    expect(f.layers[0].shift).toBeUndefined();
    expect(f.layers[1].shift).toEqual({ direction: 'DOWN', amount: 0.75 });
    // A direction is kept only where it means something; without one it goes left.
    s = set(s, b.id, { transition: { kind: 'DISSOLVE', duration: 1, direction: 'UP' } });
    expect(v(s).clips[1].transition.direction).toBeUndefined();
    s = set(s, b.id, { transition: { kind: 'WIPE', duration: 1 } });
    expect(v(s).clips[1].transition.direction).toBe('LEFT');
  });

  it('a dip washes the picture to its colour around the cut; the first clip fades in; the ending fades out', () => {
    let s = three();
    const [a, b] = v(s).clips;
    s = set(s, b.id, { transition: { kind: 'DIP_WHITE', duration: 1 } });
    // The cut is at 4 s: half a second each side, full at the cut.
    expect(frameAt(v(s), 3.4).wash).toBeNull();
    expect(frameAt(v(s), 3.75).wash).toEqual({ tone: 'WHITE', amount: 0.5 });
    expect(frameAt(v(s), 3.75).layers).toMatchObject([{ clip: a.id }]);
    expect(frameAt(v(s), 4).wash).toEqual({ tone: 'WHITE', amount: 1 });
    expect(frameAt(v(s), 4.25).wash).toEqual({ tone: 'WHITE', amount: 0.5 });
    expect(frameAt(v(s), 4.25).layers).toMatchObject([{ clip: b.id }]);
    expect(frameAt(v(s), 4.6).wash).toBeNull();
    // The first clip: from black over its whole duration; a dissolve there comes from the background.
    s = set(s, a.id, { transition: { kind: 'DIP_BLACK', duration: 1 } });
    expect(frameAt(v(s), 0).wash).toEqual({ tone: 'BLACK', amount: 1 });
    expect(frameAt(v(s), 0.5).wash).toEqual({ tone: 'BLACK', amount: 0.5 });
    expect(frameAt(v(s), 1).wash).toBeNull();
    s = reduce(set(s, a.id, { transition: { kind: 'DISSOLVE', duration: 1 } }), { type: 'video/output', patch: { background: 'WHITE' } });
    expect(frameAt(v(s), 0.25).wash).toEqual({ tone: 'WHITE', amount: 0.75 });
    // The ending.
    s = reduce(s, { type: 'video/output', patch: { ending: { kind: 'DIP_BLACK', duration: 2 } } });
    expect(frameAt(v(s), 9).wash).toBeNull();
    expect(frameAt(v(s), 11).wash).toEqual({ tone: 'BLACK', amount: 0.5 });
    expect(frameAt(v(s), 12).wash?.amount).toBeCloseTo(1, 5);
  });

  it('a title shows over its seconds, fading in and out', () => {
    let s = three();
    s = reduce(s, { type: 'video/addTitle', title: { text: 'Bottle', start: 1, duration: 2, place: 'LOWER', size: 7, tone: 'WHITE', fade: 0.5 } });
    const title = v(s).titles[0];
    expect(titleOpacity(title, 0.9)).toBe(0);
    expect(titleOpacity(title, 1.25)).toBe(0.5);
    expect(titleOpacity(title, 2)).toBe(1);
    expect(titleOpacity(title, 2.75)).toBe(0.5);
    expect(titleOpacity(title, 3)).toBe(0);
    expect(frameAt(v(s), 2).titles).toEqual([{ title, opacity: 1 }]);
    expect(frameAt(v(s), 5).titles).toEqual([]);
    // A title with nothing written draws nothing.
    s = reduce(s, { type: 'video/setTitle', id: title.id, patch: { text: '  ' } });
    expect(frameAt(v(s), 2).titles).toEqual([]);
    s = reduce(s, { type: 'video/removeTitle', id: title.id });
    expect(v(s).titles).toEqual([]);
  });

  it('a picture of another shape goes whole with bars, or fills with its edges cut', () => {
    expect(fitRect(1000, 1000, 1920, 1080, 'FIT')).toEqual({ x: 420, y: 0, w: 1080, h: 1080 });
    expect(fitRect(1000, 1000, 1920, 1080, 'FILL')).toEqual({ x: 0, y: -420, w: 1920, h: 1920 });
    expect(fitRect(1920, 1080, 1920, 1080, 'FIT')).toEqual({ x: 0, y: 0, w: 1920, h: 1080 });
    expect(fitRect(0, 0, 100, 50, 'FIT')).toEqual({ x: 0, y: 0, w: 100, h: 50 });
  });

  it('an export asks for the middle of each frame', () => {
    expect(exportTime(0, 24)).toBeCloseTo(1 / 48, 12);
    expect(exportTime(23, 24)).toBeCloseTo(47 / 48, 12);
    // A source at the same rate is asked for the middle of its own frames: never an edge.
    const c = { ...src('a', 4), id: 'v1' };
    for (let n = 0; n < 96; n++) expect((sourceTime(c, exportTime(n, 24)) * 24) % 1).toBeCloseTo(0.5, 6);
  });
});

describe('the edits', () => {
  it('a trim keeps the part inside its source and never shorter than a tenth of a second', () => {
    let s = three();
    const a = v(s).clips[0];
    s = set(s, a.id, { in: -3, out: 99 });
    expect(v(s).clips[0]).toMatchObject({ in: 0, out: 4 });
    s = set(s, a.id, { in: 3.99 });
    expect(v(s).clips[0].out - v(s).clips[0].in).toBeGreaterThanOrEqual(VIDEO_LIMITS.minClip - 1e-9);
    s = set(s, a.id, { speed: 99 });
    expect(v(s).clips[0].speed).toBe(VIDEO_LIMITS.speed.max);
    s = set(s, a.id, { speed: 0 });
    expect(v(s).clips[0].speed).toBe(VIDEO_LIMITS.speed.min);
    // Nothing else of a clip can be changed from here: its source and its kind are what it was made from.
    s = reduce(s, { type: 'video/set', id: a.id, patch: { name: 'x' } as never });
    expect(v(s).clips[0]).toMatchObject({ source: 'a', kind: 'VIDEO', name: 'x' });
  });

  it('a split leaves two pieces that show what the clip showed, forwards and backwards', () => {
    const c = { ...src('a', 4), id: 'v1', in: 1, out: 3, speed: 2, transition: { kind: 'DISSOLVE' as const, duration: 0.5 } };
    const [x, y] = splitVideoClip(c, 0.4)!;
    expect([x.in, x.out, y.in, y.out]).toEqual([1, 1.8, 1.8, 3]);
    expect(x.transition.kind).toBe('DISSOLVE');
    expect(y.transition.kind).toBe('CUT');
    const [p, q] = splitVideoClip({ ...c, reverse: true }, 0.4)!;
    // Backwards the first piece is the end of the part.
    expect([p.in, p.out, q.in, q.out]).toEqual([2.2, 3, 1, 2.2]);
    expect(splitVideoClip(c, 0.05)).toBeNull();
    expect(splitVideoClip(c, 0.96)).toBeNull();
    const [i, j] = splitVideoClip({ ...still('p'), id: 'v2' }, 1)!;
    expect([i.out, j.out]).toEqual([1, 2]);
    // In the store: at seconds of the edit, the pieces in the clip's place.
    let s = three();
    const b = v(s).clips[1];
    s = reduce(s, { type: 'video/split', id: b.id, at: 5 });
    expect(v(s).clips.map((k) => [k.source, k.in, k.out])).toEqual([['a', 0, 4], ['b', 0, 1], ['b', 1, 2], ['c', 0, 6]]);
    expect(editSeconds(v(s))).toBe(12);
    expect(reduce(s, { type: 'video/split', id: b.id, at: 4 })).toBe(s);
  });

  it('move, duplicate, remove and clear', () => {
    let s = three();
    const [a, b, c] = v(s).clips.map((k) => k.id);
    s = reduce(s, { type: 'video/move', id: c, index: 0 });
    expect(v(s).clips.map((k) => k.id)).toEqual([c, a, b]);
    expect(reduce(s, { type: 'video/move', id: c, index: 0 })).toBe(s);
    s = reduce(s, { type: 'video/duplicate', id: a });
    expect(v(s).clips.map((k) => k.source)).toEqual(['c', 'a', 'a', 'b']);
    expect(new Set(v(s).clips.map((k) => k.id)).size).toBe(4);
    s = reduce(s, { type: 'video/remove', ids: [a, 'nope'] });
    expect(v(s).clips.map((k) => k.source)).toEqual(['c', 'a', 'b']);
    s = reduce(s, { type: 'video/add', clip: still('p'), index: 1 });
    expect(v(s).clips.map((k) => k.source)).toEqual(['c', 'p', 'a', 'b']);
    s = reduce(s, { type: 'video/clear' });
    expect(v(s).clips).toEqual([]);
  });

  it('the output: even sizes within the limits, a rate, a background, an ending', () => {
    let s = reduce(createInitialState(), { type: 'video/output', patch: { width: 1001, height: 3, fps: 500, background: 'WHITE' } });
    expect(v(s)).toMatchObject({ width: 1002, height: VIDEO_LIMITS.size.min, fps: VIDEO_LIMITS.fps.max, background: 'WHITE' });
    s = reduce(s, { type: 'video/output', patch: { ending: { kind: 'DIP_WHITE', duration: 99 } } });
    expect(v(s).ending).toEqual({ kind: 'DIP_WHITE', duration: VIDEO_LIMITS.transition.max });
  });
});

describe('what is read from a file', () => {
  it('the edit travels with the project; what is not an edit becomes an empty one', async () => {
    let s = three();
    s = set(s, v(s).clips[1].id, { transition: { kind: 'PUSH', duration: 0.7, direction: 'UP' }, speed: 1.5, reverse: true, fit: 'FILL' });
    s = reduce(s, { type: 'video/addTitle', title: { text: 'Hello', start: 0.5, duration: 2, place: 'CENTER', size: 9, tone: 'BLACK', fade: 0.2 } });
    const back = loadProject(await serializeProject(s).text()).state;
    expect(back.video).toEqual(s.video);
    expect(sanitizeVideo(null)).toEqual(defaultVideo());
    expect(sanitizeVideo({ clips: 'x', titles: 7, width: 'big' })).toEqual(defaultVideo());
    // A clip without a source, a video without a length, a second clip with the same id: dropped.
    const dirty = sanitizeVideo({ clips: [{ id: 'v1', source: '' }, { id: 'v2', source: 'a', kind: 'VIDEO', sourceSeconds: 0 }, { ...src('a', 4), id: 'v3', in: 9, out: 1, speed: -1, fit: 'STRETCH', transition: { kind: 'SPIRAL', duration: -4 } }, { ...src('b', 2), id: 'v3' }] });
    expect(dirty.clips).toHaveLength(1);
    expect(dirty.clips[0]).toMatchObject({ id: 'v3', speed: VIDEO_LIMITS.speed.min, fit: 'FIT', transition: { kind: 'CUT', duration: VIDEO_LIMITS.transition.min } });
    expect(dirty.clips[0].out - dirty.clips[0].in).toBeGreaterThanOrEqual(VIDEO_LIMITS.minClip - 1e-9);
    expect(dirty.clips[0].out).toBeLessThanOrEqual(4);
    expect(sanitizeClip({ id: 'v1' })).toBeNull();
    // A project of before WS3 opens with an empty edit.
    const old = JSON.parse(await serializeProject(createInitialState()).text());
    delete old.state.video;
    expect(loadProject(JSON.stringify(old)).state.video).toEqual(defaultVideo());
  });
});

// ------------------------------------------------------------------ the commands

const result = (id: string, project: string, extra: Partial<ResultMeta> = {}): ResultMeta =>
  ({ id, jobId: 'j', name: `${id}.png`, createdAt: 1, width: 1920, height: 1080, dpi: 72, samples: 1, seconds: 1, cameraId: null, camera: '', format: 'PNG', bitDepth: 8, savedTo: { kind: 'DOWNLOADS' }, thumb: '', bytes: 1, project, ...extra }) as ResultMeta;
const kept = (id: string, project: string, frames = 96, fps = 24): ResultMeta => result(id, project, { name: `${id}.mp4`, video: { name: `${id}.mp4`, codec: 'H264', fps, frames, kept: true } });

function make(): Ctx {
  const store = createStore(createInitialState());
  store.dispatch({ type: 'meta/id', id: 'proj1' });
  const ui = createUiStore({
    results: [kept('clipA', 'proj1'), kept('clipB', 'proj1', 48), result('still', 'proj1'), result('frame1', 'proj1', { video: { name: 'x.mp4', codec: 'H264' } }), kept('other', 'proj2')],
    video: { MP4: null, WEBM: 'VP9' },
  });
  return { store, ui, services: {} as AppServices };
}

describe('the footage and the track, from the workspace', () => {
  it('the footage is the project’s kept videos and its images, not the lone first frame of a video nor another project’s', () => {
    const ctx = make();
    expect(video.footage(ctx).map((s) => [s.id, s.seconds, s.fps])).toEqual([['clipA', 4, 24], ['clipB', 2, 24], ['still', 0, 0]]);
    expect(video.addToTrack(ctx, 'frame1')).toBeNull();
    expect(video.addToTrack(ctx, 'nope')).toBeNull();
  });

  it('adding selects the clip and takes the playhead to it; each edit is one undo step with its name', () => {
    const ctx = make();
    const a = video.addToTrack(ctx, 'clipA')!;
    const b = video.addToTrack(ctx, 'clipB')!;
    expect(ctx.store.get().video.clips.map((c) => c.source)).toEqual(['clipA', 'clipB']);
    expect(ctx.ui.get().videoEdit).toMatchObject({ selected: b, playhead: 4, playing: false });
    expect(ctx.store.history().undo[0]).toBe('Add clip');
    // The image, between them.
    video.addToTrack(ctx, 'still', 1);
    expect(ctx.store.get().video.clips.map((c) => c.kind)).toEqual(['VIDEO', 'IMAGE', 'VIDEO']);
    expect(ctx.ui.get().videoEdit.playhead).toBe(4);
    // Split the first clip at 1 s.
    video.selectClip(ctx, a);
    video.seek(ctx, 1);
    expect(video.canSplit(ctx)).toBe(true);
    video.splitAtPlayhead(ctx);
    expect(ctx.store.get().video.clips.map((c) => [c.source, c.in, c.out])).toEqual([['clipA', 0, 1], ['clipA', 1, 4], ['still', 0, 3], ['clipB', 0, 2]]);
    expect(ctx.store.history().undo[0]).toBe('Split clip');
    expect(ctx.ui.get().videoEdit.selected).toBe(ctx.store.get().video.clips[1].id);
    video.seek(ctx, 1.02);
    expect(video.canSplit(ctx)).toBe(false);
    ctx.store.undo();
    expect(ctx.store.get().video.clips).toHaveLength(3);
  });

  it('trimming an edge moves the right end of the part, forwards and backwards, as one undo step', () => {
    const ctx = make();
    const id = video.addToTrack(ctx, 'clipA')!;
    const from = structuredClone(ctx.store.get().video.clips[0]);
    const undo = ctx.store.history().undo.length;
    // The start edge dragged 1 s to the right in three moves: the part starts 1 s later.
    for (const d of [0.3, 0.7, 1]) video.trimClip(ctx, from, 'start', d, 'g1');
    expect(ctx.store.get().video.clips[0]).toMatchObject({ in: 1, out: 4 });
    expect(ctx.store.history().undo.length).toBe(undo + 1);
    video.trimClip(ctx, structuredClone(ctx.store.get().video.clips[0]), 'end', -0.5, 'g2');
    expect(ctx.store.get().video.clips[0]).toMatchObject({ in: 1, out: 3.5 });
    // Backwards at double speed: the start edge is the end of the part, and a second of the edit is two of the source.
    video.setClip(ctx, id, { in: 0, out: 4, reverse: true, speed: 2 });
    video.trimClip(ctx, structuredClone(ctx.store.get().video.clips[0]), 'start', 0.5, 'g3');
    expect(ctx.store.get().video.clips[0]).toMatchObject({ in: 0, out: 3 });
    video.trimClip(ctx, structuredClone(ctx.store.get().video.clips[0]), 'end', -0.5, 'g4');
    expect(ctx.store.get().video.clips[0]).toMatchObject({ in: 1, out: 3 });
    // Past the other edge: a tenth of a second of the edit is left.
    video.trimClip(ctx, structuredClone(ctx.store.get().video.clips[0]), 'start', 99, 'g5');
    expect(clipSeconds(ctx.store.get().video.clips[0])).toBeCloseTo(VIDEO_LIMITS.minClip, 9);
    // An image: its end edge is how long it stays.
    const p = video.addToTrack(ctx, 'still')!;
    video.trimClip(ctx, structuredClone(ctx.store.get().video.clips[1]), 'end', 2, 'g6');
    expect(ctx.store.get().video.clips.find((c) => c.id === p)!.out).toBe(5);
  });

  it('transitions, titles, the transport and the keys', () => {
    const ctx = make();
    const a = video.addToTrack(ctx, 'clipA')!;
    const b = video.addToTrack(ctx, 'clipB')!;
    // The first clip has nothing to wipe over.
    expect(video.transitionsFor(ctx, a)).toEqual(['CUT', 'DISSOLVE', 'DIP_BLACK', 'DIP_WHITE']);
    expect(video.transitionsFor(ctx, b)).toHaveLength(7);
    video.setTransition(ctx, b, { kind: 'WIPE' });
    expect(ctx.store.get().video.clips[1].transition).toEqual({ kind: 'WIPE', duration: 0.5, direction: 'LEFT' });
    video.setTransition(ctx, b, { direction: 'DOWN', duration: 1 });
    video.setTransition(ctx, b, { kind: 'DISSOLVE' });
    expect(ctx.store.get().video.clips[1].transition).toEqual({ kind: 'DISSOLVE', duration: 1 });
    expect(ctx.store.history().undo[0]).toBe('Change transition');
    expect(editSeconds(ctx.store.get().video)).toBe(5);
    // A title at the playhead, selected (the clip is not any more).
    video.seek(ctx, 1);
    const title = video.addTitle(ctx)!;
    expect(ctx.ui.get().videoEdit).toMatchObject({ title, selected: null });
    expect(ctx.store.get().video.titles[0]).toMatchObject({ start: 1, duration: 3, place: 'LOWER' });
    video.removeSelected(ctx);
    expect(ctx.store.get().video.titles).toEqual([]);
    // The keys: Space plays (from the end it starts over), → a frame, S splits, Delete removes.
    const key = (k: string, extra: Partial<KeyboardEvent> = {}) => video.videoKey(ctx, { key: k, ctrlKey: false, metaKey: false, shiftKey: false, target: null, ...extra } as unknown as KeyboardEvent);
    video.seek(ctx, 5);
    expect(key(' ')).toBe(true);
    expect(ctx.ui.get().videoEdit).toMatchObject({ playing: true, playhead: 0 });
    expect(key('ArrowRight')).toBe(true);
    expect(ctx.ui.get().videoEdit.playing).toBe(false);
    expect(ctx.ui.get().videoEdit.playhead).toBeCloseTo(1 / 24, 9);
    key('ArrowRight', { shiftKey: true });
    expect(ctx.ui.get().videoEdit.playhead).toBeCloseTo(11 / 24, 9);
    key('End');
    expect(ctx.ui.get().videoEdit.playhead).toBe(5);
    key('Home');
    video.seek(ctx, 2);
    video.selectClip(ctx, a);
    expect(key('s')).toBe(true);
    expect(ctx.store.get().video.clips).toHaveLength(3);
    expect(key('Delete')).toBe(true);
    expect(ctx.store.get().video.clips).toHaveLength(2);
    expect(key('q')).toBe(false);
    expect(video.clock(67.257)).toBe('1:07.26');
    expect(video.clock(0)).toBe('0:00.00');
  });

  it('an export is in a container this system encodes, under a name the project does not have yet', () => {
    const ctx = make();
    expect(exportContainers(ctx)).toEqual(['WEBM']);
    // MP4 is the one asked for by default; this system does not encode it.
    expect(ctx.ui.get().videoEdit.container).toBe('MP4');
    expect(exportContainer(ctx)).toBe('WEBM');
    expect(exportName(ctx, 'WEBM')).toBe('Untitled_video.webm');
    ctx.store.dispatch({ type: 'meta/rename', name: 'Bottle: v2' });
    expect(exportName(ctx, 'WEBM')).toBe('Bottle_ v2_video.webm');
    ctx.ui.set({ results: [...ctx.ui.get().results, result('x', 'proj1', { name: 'Bottle_ v2_video.webm' })] });
    expect(exportName(ctx, 'WEBM')).toBe('Bottle_ v2_video_2.webm');
    ctx.ui.set({ video: { MP4: null, WEBM: null } });
    expect(exportContainer(ctx)).toBeNull();
  });

  it('the workspace speaks both languages', () => {
    for (const key of Object.keys(STRINGS.en).filter((k) => k.startsWith('video.') || k.startsWith('undo.video') || k.startsWith('workspace.video'))) {
      expect(((STRINGS.es as Record<string, string>)[key] ?? '').length, key).toBeGreaterThan(0);
    }
    expect(Object.keys(STRINGS.en).filter((k) => k.startsWith('video.')).length).toBeGreaterThan(50);
  });
});
