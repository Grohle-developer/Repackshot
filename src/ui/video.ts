// The Video workspace's commands (phase WS3, UI.md §2.5), without the DOM: which of the project's results can be cut
// (its kept videos and its images), putting them on the track, trimming, splitting, reordering, transitions, titles,
// the playhead and what is selected (interface state), and the keys. Every change of the edit goes through the store
// and is undoable. The export draws frames in the browser (ui/video-player.ts) and is started from here.

import { isKeptVideo, projectResults, videoSeconds, type ResultMeta } from '../core/results';
import { clipFromSource, clipSeconds, editSeconds, layout, type VideoClip, type VideoState, type VideoTitle, type VideoTransition } from '../core/video-edit';
import { VIDEO_LIMITS, videoTransition, type TransitionKey } from '../data/video';
import { isTyping } from './dom';
import type { Ctx } from './reactive';
import { L } from './strings';

/** A result as footage: what a clip is made from. */
export interface VideoSource {
  id: string;
  name: string;
  width: number;
  height: number;
  /** Seconds of a video; 0 for an image. */
  seconds: number;
  fps: number;
  thumb: string;
}

/** Whether a result can be put on the track: a video the history keeps, or an image (not the lone first frame of a video). */
export function isFootage(r: ResultMeta): boolean {
  return isKeptVideo(r) || !r.video;
}

export function sourceOf(r: ResultMeta): VideoSource {
  const seconds = videoSeconds(r);
  return { id: r.id, name: r.name, width: r.width, height: r.height, seconds, fps: seconds > 0 ? (r.video?.fps ?? 0) : 0, thumb: r.thumb };
}

/** The project's footage, newest first: what the bin of the Video workspace lists. */
export function footage(ctx: Ctx): VideoSource[] {
  return projectResults(ctx.ui.get().results, ctx.store.get().meta.id).filter(isFootage).map(sourceOf);
}

const edit = (ctx: Ctx): VideoState => ctx.store.get().video;

function setUi(ctx: Ctx, patch: Partial<ReturnType<Ctx['ui']['get']>['videoEdit']>): void {
  ctx.ui.set({ videoEdit: { ...ctx.ui.get().videoEdit, ...patch } });
}

/** The playhead, kept inside the edit. */
export function seek(ctx: Ctx, t: number): void {
  const total = editSeconds(edit(ctx));
  const next = Math.min(Math.max(0, t), total);
  if (next !== ctx.ui.get().videoEdit.playhead) setUi(ctx, { playhead: next });
}

export function selectClip(ctx: Ctx, id: string | null): void {
  setUi(ctx, { selected: id, title: null });
}

export function selectTitle(ctx: Ctx, id: string | null): void {
  setUi(ctx, { title: id, selected: null });
}

export function selectedClip(ctx: Ctx): VideoClip | null {
  const id = ctx.ui.get().videoEdit.selected;
  return (id && edit(ctx).clips.find((c) => c.id === id)) || null;
}

/** A result onto the track: at the end, or at `index`. The new clip is selected and the playhead goes to its start. */
export function addToTrack(ctx: Ctx, resultId: string, index?: number): string | null {
  const r = ctx.ui.get().results.find((x) => x.id === resultId);
  if (!r || !isFootage(r)) return null;
  const before = new Set(edit(ctx).clips.map((c) => c.id));
  ctx.store.dispatch({ type: 'video/add', clip: clipFromSource(sourceOf(r)), index, label: L('undo.videoAdd') });
  const made = edit(ctx).clips.find((c) => !before.has(c.id));
  if (!made) return null;
  const at = layout(edit(ctx)).find((p) => p.clip.id === made.id)?.start ?? 0;
  setUi(ctx, { selected: made.id, title: null, playhead: at, playing: false });
  return made.id;
}

export function removeSelected(ctx: Ctx): void {
  const u = ctx.ui.get().videoEdit;
  if (u.title) {
    ctx.store.dispatch({ type: 'video/removeTitle', id: u.title, label: L('undo.videoRemoveTitle') });
    setUi(ctx, { title: null });
  } else if (u.selected) {
    ctx.store.dispatch({ type: 'video/remove', ids: [u.selected], label: L('undo.videoRemove') });
    setUi(ctx, { selected: null });
    seek(ctx, ctx.ui.get().videoEdit.playhead);
  }
}

/** The clip under the playhead (the one that came in last when two overlap). */
export function clipAtPlayhead(ctx: Ctx): VideoClip | null {
  const t = ctx.ui.get().videoEdit.playhead;
  let hit: VideoClip | null = null;
  for (const p of layout(edit(ctx))) if (p.start <= t && t < p.end) hit = p.clip;
  return hit;
}

/** Whether the selected clip (or, with none, the one under the playhead) can be cut where the playhead is. */
export function canSplit(ctx: Ctx): boolean {
  const c = selectedClip(ctx) ?? clipAtPlayhead(ctx);
  const p = c ? layout(edit(ctx)).find((x) => x.clip.id === c.id) : null;
  if (!p) return false;
  const local = ctx.ui.get().videoEdit.playhead - p.start;
  return local >= VIDEO_LIMITS.minClip && local <= clipSeconds(p.clip) - VIDEO_LIMITS.minClip;
}

/** Cuts at the playhead; the second piece is selected. */
export function splitAtPlayhead(ctx: Ctx): void {
  const c = selectedClip(ctx) ?? clipAtPlayhead(ctx);
  if (!c || !canSplit(ctx)) return;
  const before = new Set(edit(ctx).clips.map((x) => x.id));
  ctx.store.dispatch({ type: 'video/split', id: c.id, at: ctx.ui.get().videoEdit.playhead, label: L('undo.videoSplit') });
  const second = edit(ctx).clips.find((x) => !before.has(x.id));
  if (second) setUi(ctx, { selected: second.id, title: null });
}

export function duplicateSelected(ctx: Ctx): void {
  const c = selectedClip(ctx);
  if (!c) return;
  const before = new Set(edit(ctx).clips.map((x) => x.id));
  ctx.store.dispatch({ type: 'video/duplicate', id: c.id, label: L('undo.videoDuplicate') });
  const copy = edit(ctx).clips.find((x) => !before.has(x.id));
  if (copy) setUi(ctx, { selected: copy.id });
}

export function moveClip(ctx: Ctx, id: string, index: number): void {
  ctx.store.dispatch({ type: 'video/move', id, index, label: L('undo.videoMove') });
}

export function setClip(ctx: Ctx, id: string, patch: Partial<Omit<VideoClip, 'id' | 'source' | 'kind'>>, gesture?: string): void {
  ctx.store.dispatch({ type: 'video/set', id, patch, gesture, label: L('undo.videoEdit') });
}

/**
 * Drags an edge of a clip by `delta` seconds of the edit from where the clip was when the drag began (`from`): the
 * start edge moves where the part begins (for a clip played backwards, where it ends), the end edge the other.
 */
export function trimClip(ctx: Ctx, from: VideoClip, edge: 'start' | 'end', delta: number, gesture: string): void {
  if (from.kind === 'IMAGE') {
    setClip(ctx, from.id, { out: from.out + (edge === 'end' ? delta : -delta) }, gesture);
    return;
  }
  const run = delta * from.speed;
  const head = (edge === 'start') !== from.reverse;
  // Never past the other edge: a tenth of a second of the edit is left.
  const min = VIDEO_LIMITS.minClip * from.speed;
  if (head) setClip(ctx, from.id, { in: Math.min(Math.max(0, from.in + (from.reverse ? -run : run)), from.out - min) }, gesture);
  else setClip(ctx, from.id, { out: Math.max(Math.min(from.sourceSeconds, from.out + (from.reverse ? -run : run)), from.in + min) }, gesture);
}

/** The transition into a clip: its kind keeps the duration it had (a new one starts at the default). */
export function setTransition(ctx: Ctx, id: string, patch: Partial<VideoTransition>, gesture?: string): void {
  const c = edit(ctx).clips.find((x) => x.id === id);
  if (!c) return;
  const next: VideoTransition = { ...c.transition, ...patch };
  if (patch.kind && !videoTransition(patch.kind)?.directed) delete next.direction;
  ctx.store.dispatch({ type: 'video/set', id, patch: { transition: next }, gesture, label: L('undo.videoTransition') });
}

/** The transitions a clip can come in with: the first clip has nothing before it to wipe over or push. */
export function transitionsFor(ctx: Ctx, id: string): TransitionKey[] {
  const first = edit(ctx).clips[0]?.id === id;
  return (['CUT', 'DISSOLVE', 'DIP_BLACK', 'DIP_WHITE', 'WIPE', 'PUSH', 'SLIDE'] as const).filter((k) => !first || !videoTransition(k)?.directed);
}

export function addTitle(ctx: Ctx): string | null {
  const total = editSeconds(edit(ctx));
  const start = Math.min(ctx.ui.get().videoEdit.playhead, Math.max(0, total - VIDEO_LIMITS.minClip));
  const duration = Math.max(VIDEO_LIMITS.minClip, Math.min(VIDEO_LIMITS.titleSeconds, total > 0 ? total - start : VIDEO_LIMITS.titleSeconds));
  const before = new Set(edit(ctx).titles.map((t) => t.id));
  ctx.store.dispatch({ type: 'video/addTitle', title: { text: ctx.store.get().meta.name || '', start, duration, place: 'LOWER', size: VIDEO_LIMITS.titleSize.default, tone: 'WHITE', fade: 0.3 }, label: L('undo.videoAddTitle') });
  const made = edit(ctx).titles.find((t) => !before.has(t.id));
  if (made) selectTitle(ctx, made.id);
  return made?.id ?? null;
}

export function setTitle(ctx: Ctx, id: string, patch: Partial<Omit<VideoTitle, 'id'>>, gesture?: string): void {
  ctx.store.dispatch({ type: 'video/setTitle', id, patch, gesture, label: L('undo.videoTitle') });
}

export function setOutput(ctx: Ctx, patch: Partial<Pick<VideoState, 'width' | 'height' | 'fps' | 'background' | 'ending'>>, gesture?: string): void {
  ctx.store.dispatch({ type: 'video/output', patch, gesture, label: L('undo.videoOutput') });
}

// --- transport -------------------------------------------------------------------------------------------------

export function playPause(ctx: Ctx): void {
  const u = ctx.ui.get().videoEdit;
  const total = editSeconds(edit(ctx));
  if (total <= 0) return;
  // Play from the end starts over.
  if (!u.playing && u.playhead >= total - 1e-3) setUi(ctx, { playhead: 0, playing: true });
  else setUi(ctx, { playing: !u.playing });
}

export function stepFrames(ctx: Ctx, n: number): void {
  const fps = edit(ctx).fps;
  setUi(ctx, { playing: false });
  seek(ctx, Math.round(ctx.ui.get().videoEdit.playhead * fps + n) / fps);
}

/** The keys of the Video workspace (focus in it, not typing). Returns true when the key was used. */
export function videoKey(ctx: Ctx, e: KeyboardEvent): boolean {
  if (isTyping(e)) return false;
  const mod = e.ctrlKey || e.metaKey;
  const key = e.key;
  if (key === ' ' && !mod) playPause(ctx);
  else if (key === 'Home') {
    setUi(ctx, { playing: false });
    seek(ctx, 0);
  } else if (key === 'End') {
    setUi(ctx, { playing: false });
    seek(ctx, editSeconds(edit(ctx)));
  } else if (key === 'ArrowLeft' && !mod) stepFrames(ctx, e.shiftKey ? -10 : -1);
  else if (key === 'ArrowRight' && !mod) stepFrames(ctx, e.shiftKey ? 10 : 1);
  else if ((key === 's' || key === 'S') && !mod) splitAtPlayhead(ctx);
  else if ((key === 'd' || key === 'D') && mod) duplicateSelected(ctx);
  else if (key === 'Delete' || key === 'Backspace') removeSelected(ctx);
  else return false;
  return true;
}

/** "0:07.25": minutes, seconds and hundredths, for the monitor's clock. */
export function clock(seconds: number): string {
  const s = Math.max(0, seconds);
  const m = Math.floor(s / 60);
  const rest = s - m * 60;
  return `${m}:${rest.toFixed(2).padStart(5, '0')}`;
}
