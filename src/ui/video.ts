// The Video workspace's commands (phase WS3, UI.md §2.5), without the DOM: which of the project's results can be cut
// (its kept videos and its images), putting them on the track, trimming, splitting, reordering, transitions, titles,
// the playhead and what is selected (interface state), and the keys. Every change of the edit goes through the store
// and is undoable. The export draws frames in the browser (ui/video-player.ts) and is started from here.
//
// N7: and the media from outside: bringing files in (the system's dialog, or a drop), locating one whose file is not here,
// and the sounds on their tracks.

import { isKeptVideo, projectResults, videoSeconds, type ResultMeta } from '../core/results';
import { audioSeconds, embeddedBytes, freeTrack, getMedia, isMediaId, MEDIA_EMBED_BYTES, type AudioClip, type MediaItem } from '../core/media';
import { clipFromSource, clipSeconds, editSeconds, layout, type VideoClip, type VideoState, type VideoTitle, type VideoTransition } from '../core/video-edit';
import { VIDEO_LIMITS, videoTransition, type TransitionKey } from '../data/video';
import { allFiles, pickFiles } from './commands';
import { isTyping } from './dom';
import type { Ctx } from './reactive';
import { getLang, L, t } from './strings';
import { formatBytes } from '../core/models';
import { SoundBank } from './video-sound';

/** A result, or a file from outside, as footage: what a clip is made from. */
export interface VideoSource {
  id: string;
  name: string;
  width: number;
  height: number;
  /** Seconds of a video; 0 for an image. */
  seconds: number;
  fps: number;
  thumb: string;
  /** N7: it has sound. */
  sound?: boolean;
}

/** Whether a result can be put on the track: a video the history keeps, or an image (not the lone first frame of a video). */
export function isFootage(r: ResultMeta): boolean {
  return isKeptVideo(r) || !r.video;
}

export function sourceOf(r: ResultMeta): VideoSource {
  const seconds = videoSeconds(r);
  return { id: r.id, name: r.name, width: r.width, height: r.height, seconds, fps: seconds > 0 ? (r.video?.fps ?? 0) : 0, thumb: r.thumb, ...(r.video?.sound ? { sound: true } : {}) };
}

/** The project's footage, newest first: what the bin of the Video workspace lists. */
export function footage(ctx: Ctx): VideoSource[] {
  return projectResults(ctx.ui.get().results, ctx.store.get().meta.id).filter(isFootage).map(sourceOf);
}

const edit = (ctx: Ctx): VideoState => ctx.store.get().video;

/** N7: the files from outside, newest first. */
export function outside(ctx: Ctx): MediaItem[] {
  return [...edit(ctx).media].reverse();
}

/** N7: the file of a source: a file from outside, or a result of the history; null when it is not here. */
export async function sourceFile(ctx: Ctx, source: string): Promise<{ file: Blob; display: Blob | null } | null> {
  if (!isMediaId(source)) return ctx.services.results.get(source);
  const m = getMedia(source);
  return m ? { file: m.file, display: null } : null;
}

/** N7: whether a source's file is here. */
export function isHere(ctx: Ctx, source: string): boolean {
  return isMediaId(source) ? getMedia(source) !== undefined : ctx.ui.get().results.some((r) => r.id === source);
}

/** N7: the small picture of a source, '' for one without it. */
export function thumbOf(ctx: Ctx, source: string): string {
  return isMediaId(source) ? (edit(ctx).media.find((m) => m.id === source)?.thumb ?? '') : (ctx.ui.get().results.find((r) => r.id === source)?.thumb ?? '');
}

const banks = new WeakMap<Ctx['store'], SoundBank>();

/** N7: what the project's sources sound like, decoded once for the track, the monitor and the export. */
export function soundBank(ctx: Ctx): SoundBank {
  let bank = banks.get(ctx.store);
  if (!bank) {
    bank = new SoundBank(
      async (source) => (await sourceFile(ctx, source))?.file ?? null,
      async (file) => (await ctx.services.media?.decode(file)) ?? null,
    );
    banks.set(ctx.store, bank);
  }
  return bank;
}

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
  setUi(ctx, { selected: id, title: null, audio: null });
}

export function selectTitle(ctx: Ctx, id: string | null): void {
  setUi(ctx, { title: id, selected: null, audio: null });
}

export function selectAudio(ctx: Ctx, id: string | null): void {
  setUi(ctx, { audio: id, selected: null, title: null });
}

export function selectedAudio(ctx: Ctx): AudioClip | null {
  const id = ctx.ui.get().videoEdit.audio;
  return (id && edit(ctx).audio.find((c) => c.id === id)) || null;
}

export function selectedClip(ctx: Ctx): VideoClip | null {
  const id = ctx.ui.get().videoEdit.selected;
  return (id && edit(ctx).clips.find((c) => c.id === id)) || null;
}

/**
 * A result or a file from outside onto the track: at the end, or at `index`. The new clip is selected and the playhead goes
 * to its start. A sound goes on a sound track, at the playhead.
 */
export function addToTrack(ctx: Ctx, source: string, index?: number): string | null {
  const m = edit(ctx).media.find((x) => x.id === source);
  if (m?.kind === 'AUDIO') return addSound(ctx, source);
  const r = ctx.ui.get().results.find((x) => x.id === source);
  if (!m && (!r || !isFootage(r))) return null;
  const before = new Set(edit(ctx).clips.map((c) => c.id));
  ctx.store.dispatch({ type: 'video/add', clip: clipFromSource(m ?? sourceOf(r!)), index, label: L('undo.videoAdd') });
  const made = edit(ctx).clips.find((c) => !before.has(c.id));
  if (!made) return null;
  const at = layout(edit(ctx)).find((p) => p.clip.id === made.id)?.start ?? 0;
  setUi(ctx, { selected: made.id, title: null, audio: null, playhead: at, playing: false });
  return made.id;
}

export function removeSelected(ctx: Ctx): void {
  const u = ctx.ui.get().videoEdit;
  if (u.title) {
    ctx.store.dispatch({ type: 'video/removeTitle', id: u.title, label: L('undo.videoRemoveTitle') });
    setUi(ctx, { title: null });
  } else if (u.audio) {
    ctx.store.dispatch({ type: 'video/removeAudio', id: u.audio, label: L('undo.videoRemoveSound') });
    setUi(ctx, { audio: null });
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
  const a = selectedAudio(ctx);
  if (a) {
    const into = ctx.ui.get().videoEdit.playhead - a.start;
    return into >= VIDEO_LIMITS.minClip && into <= audioSeconds(a) - VIDEO_LIMITS.minClip;
  }
  const c = selectedClip(ctx) ?? clipAtPlayhead(ctx);
  const p = c ? layout(edit(ctx)).find((x) => x.clip.id === c.id) : null;
  if (!p) return false;
  const local = ctx.ui.get().videoEdit.playhead - p.start;
  return local >= VIDEO_LIMITS.minClip && local <= clipSeconds(p.clip) - VIDEO_LIMITS.minClip;
}

/** Cuts at the playhead; the second piece is selected. */
export function splitAtPlayhead(ctx: Ctx): void {
  const a = selectedAudio(ctx);
  if (a) {
    if (!canSplit(ctx)) return;
    const had = new Set(edit(ctx).audio.map((x) => x.id));
    ctx.store.dispatch({ type: 'video/splitAudio', id: a.id, at: ctx.ui.get().videoEdit.playhead, label: L('undo.videoSplitSound') });
    const half = edit(ctx).audio.find((x) => !had.has(x.id));
    if (half) selectAudio(ctx, half.id);
    return;
  }
  const c = selectedClip(ctx) ?? clipAtPlayhead(ctx);
  if (!c || !canSplit(ctx)) return;
  const before = new Set(edit(ctx).clips.map((x) => x.id));
  ctx.store.dispatch({ type: 'video/split', id: c.id, at: ctx.ui.get().videoEdit.playhead, label: L('undo.videoSplit') });
  const second = edit(ctx).clips.find((x) => !before.has(x.id));
  if (second) setUi(ctx, { selected: second.id, title: null });
}

export function duplicateSelected(ctx: Ctx): void {
  const a = selectedAudio(ctx);
  if (a) {
    const { id: _id, ...rest } = a;
    void _id;
    putSound(ctx, { ...rest, start: a.start + audioSeconds(a) }, 'undo.videoDuplicateSound');
    return;
  }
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

// --- N7: sounds ------------------------------------------------------------------------------------------------

function putSound(ctx: Ctx, clip: Omit<AudioClip, 'id'>, label: 'undo.videoAddSound' | 'undo.videoDuplicateSound'): string | null {
  const before = new Set(edit(ctx).audio.map((c) => c.id));
  ctx.store.dispatch({ type: 'video/addAudio', clip, label: L(label) });
  const made = edit(ctx).audio.find((c) => !before.has(c.id));
  if (made) selectAudio(ctx, made.id);
  return made?.id ?? null;
}

/**
 * The sound of a file from outside (a sound, or a video by its sound alone) on a sound track from `start` on (the
 * playhead; the beginning when that is at the end): on `track`, or the first that has room there.
 */
export function addSound(ctx: Ctx, source: string, start?: number, track?: number): string | null {
  const m = edit(ctx).media.find((x) => x.id === source);
  if (!m || !m.sound) return null;
  const head = ctx.ui.get().videoEdit.playhead;
  const at = Math.max(0, start ?? (head >= editSeconds(edit(ctx)) - 1e-6 ? 0 : head));
  return putSound(ctx, { source, name: m.name, sourceSeconds: m.seconds, track: track ?? freeTrack(edit(ctx).audio, at, at + m.seconds), start: at, in: 0, out: m.seconds, volume: 1, fadeIn: 0, fadeOut: 0, muted: false }, 'undo.videoAddSound');
}

export function setAudio(ctx: Ctx, id: string, patch: Partial<Omit<AudioClip, 'id' | 'source'>>, gesture?: string): void {
  ctx.store.dispatch({ type: 'video/setAudio', id, patch, gesture, label: L('undo.videoSound') });
}

/** Drags an edge of a sound by `delta` seconds from where it was (`from`): its start edge keeps what is heard in its place. */
export function trimAudio(ctx: Ctx, from: AudioClip, edge: 'start' | 'end', delta: number, gesture: string): void {
  const min = VIDEO_LIMITS.minClip;
  if (edge === 'end') {
    setAudio(ctx, from.id, { out: Math.min(from.sourceSeconds, Math.max(from.in + min, from.out + delta)) }, gesture);
    return;
  }
  const d = Math.min(Math.max(delta, -from.in, -from.start), audioSeconds(from) - min);
  setAudio(ctx, from.id, { in: from.in + d, start: from.start + d }, gesture);
}

export function muteTrack(ctx: Ctx, track: number, muted: boolean): void {
  ctx.store.dispatch({ type: 'video/muteTrack', track, muted, label: L(muted ? 'undo.videoMuteTrack' : 'undo.videoUnmuteTrack') });
}

// --- N7: media from outside ------------------------------------------------------------------------------------

/** What the dialog offers: the formats browsers decode (which of them this one does is known when it tries). */
export const MEDIA_EXTENSIONS = {
  video: ['mp4', 'm4v', 'mov', 'webm', 'mkv', 'ogv'],
  image: ['png', 'jpg', 'jpeg', 'webp', 'avif', 'gif', 'bmp'],
  sound: ['wav', 'mp3', 'm4a', 'aac', 'ogg', 'oga', 'opus', 'flac'],
} as const;

async function pickMedia(ctx: Ctx, multiple: boolean): Promise<File[]> {
  const all = [...MEDIA_EXTENSIONS.video, ...MEDIA_EXTENSIONS.image, ...MEDIA_EXTENSIONS.sound];
  // The desktop: the system's dialog through the launcher, as every other import; the browser: its file input.
  const dialogs = ctx.services.dialogs;
  return dialogs ? ((await dialogs.openFiles({ title: t('dialog.importMedia'), multiple, filters: [{ name: t('dialog.media'), extensions: all }, allFiles()] })) ?? []) : await pickFiles(all.map((e) => `.${e}`).join(','), multiple);
}

const touched = (ctx: Ctx): void => setUi(ctx, { mediaRev: ctx.ui.get().videoEdit.mediaRev + 1 });

/**
 * Files from outside into the footage (the dialog when none are given) and, with `place`, onto the tracks too: the videos
 * and the stills from `place.index` on, the sounds at `place.time`. Each file is one undo step. Returns what came in.
 */
export async function importMedia(ctx: Ctx, files?: readonly File[], place?: { index?: number; time?: number; track?: number }): Promise<string[]> {
  const port = ctx.services.media;
  if (!port) return [];
  const list = files ?? (await pickMedia(ctx, true));
  const project = ctx.store.get().meta.id;
  const out: string[] = [];
  let index = place?.index;
  for (const file of list) {
    setUi(ctx, { reading: file.name });
    try {
      const { item, sound } = await port.read(file, Math.max(0, MEDIA_EMBED_BYTES - embeddedBytes(edit(ctx).media)));
      // Another project was opened while it was read: the file is not for that one.
      if (project !== undefined && ctx.store.get().meta.id !== project) break;
      if (edit(ctx).media.length >= VIDEO_LIMITS.maxMedia && !edit(ctx).media.some((m) => m.id === item.id)) {
        ctx.ui.toast(t('video.mediaFull', { n: VIDEO_LIMITS.maxMedia }));
        break;
      }
      const known = edit(ctx).media.some((m) => m.id === item.id);
      ctx.store.transaction(L('undo.videoAddMedia', { name: item.name }), () => {
        ctx.store.dispatch({ type: 'video/addMedia', media: item });
        if (!place) return;
        if (item.kind === 'AUDIO') addSound(ctx, item.id, place.time, place.track);
        else {
          addToTrack(ctx, item.id, index);
          if (index !== undefined) index++;
        }
      });
      // After the item is in the edit: the track keeps the sounds of what the edit has.
      soundBank(ctx).put(item.id, sound);
      out.push(item.id);
      touched(ctx);
      if (known && !place) ctx.ui.toast(t('video.mediaKnown', { name: item.name }));
      if (!known && !item.embedded) ctx.ui.toast(t('video.mediaLinked', { name: item.name, size: formatBytes(item.bytes, getLang()), max: formatBytes(MEDIA_EMBED_BYTES, getLang()) }));
      if (item.kind === 'VIDEO' && item.seconds > VIDEO_LIMITS.maxSoundSeconds) ctx.ui.toast(t('video.mediaLongSound', { name: item.name, min: VIDEO_LIMITS.maxSoundSeconds / 60 }));
    } catch (err) {
      const code = (err as { code?: unknown } | null)?.code;
      console.warn(`media ${file.name}: ${err instanceof Error ? err.message : String(err)}`);
      ctx.ui.toast(code === 'EMPTY' ? t('video.mediaEmpty', { name: file.name }) : code === 'TOO_LONG' ? t('video.mediaTooLong', { name: file.name, min: VIDEO_LIMITS.maxSoundSeconds / 60 }) : code === 'FORMAT' ? t('video.mediaFormat', { name: file.name }) : t('video.mediaFailed', { name: file.name, reason: err instanceof Error ? err.message : String(err) }));
    }
  }
  setUi(ctx, { reading: null });
  return out;
}

/** The file of an item whose content is not here (a linked one, in a project opened again): the same file, chosen again. */
export async function locateMedia(ctx: Ctx, id: string, file?: File): Promise<boolean> {
  const item = edit(ctx).media.find((m) => m.id === id);
  const port = ctx.services.media;
  if (!item || !port) return false;
  const f = file ?? (await pickMedia(ctx, false))[0];
  if (!f) return false;
  if (!(await port.locate(item, f))) {
    ctx.ui.toast(t('video.locateOther', { file: f.name, name: item.name }));
    return false;
  }
  soundBank(ctx).forget(id);
  touched(ctx);
  ctx.ui.toast(t('video.located', { name: item.name }));
  return true;
}

/** A file out of the footage, with what was cut from it, in one undo step. */
export function removeMedia(ctx: Ctx, id: string): void {
  const item = edit(ctx).media.find((m) => m.id === id);
  if (!item) return;
  ctx.store.dispatch({ type: 'video/removeMedia', id, label: L('undo.videoRemoveMedia', { name: item.name }) });
  setUi(ctx, { selected: null, audio: null, playing: false });
  seek(ctx, ctx.ui.get().videoEdit.playhead);
}

/** The names of the sources the edit uses whose files are not here. */
export function missingNames(ctx: Ctx): string[] {
  const v = edit(ctx);
  return [...new Set([...v.clips, ...v.audio].filter((c) => !isHere(ctx, c.source)).map((c) => c.name))];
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
