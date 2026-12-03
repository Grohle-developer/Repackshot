// The Video workspace's edit (phase WS3, SPEC §3.11): one track of clips cut from the project's results (its rendered
// videos and images), each with the part of its source it shows, its speed and the transition that brings it in; a
// track of titles over it; how it ends; and the size and rate of what is exported. Pure: where every clip falls
// (`layout`), what a frame of the edit is made of (`frameAt`: which sources at which of their instants, how they are
// laid over each other, what washes over them, which titles show), and the edits as actions of the store, undoable.
// The browser draws the recipe of a frame (ui/video-player.ts) for the monitor and for the export, so both show the
// same thing.
//
// N7: a clip may also be cut from media brought in from outside (`media`, core/media.ts), a source with sound plays it
// (`sound`), and sound goes on tracks of its own under the picture (`audio`). What sounds and when is
// core/video-sound.ts; the sound never makes the edit longer: it lasts what its clips last.
//
// Time. A clip shows its source from `in` to `out` (seconds of the source) at `speed`: it lasts (out − in) / speed on
// screen; an image has no instants (`in` is 0 and `out` the seconds it stays). The track is magnetic: clips follow one
// another with no gap. A transition that overlaps (a dissolve, a wipe, a push, a slide) starts its clip that much
// before the one before it ends, so both are on screen while it lasts and the edit is that much shorter; a dip to a
// colour does not overlap: the picture goes to the colour over its first half and comes back over the second.

import { VIDEO_LIMITS, videoTransition, type EndingKey, type FitKey, type TitlePlace, type TransitionDirection, type TransitionKey, type VideoTone } from '../data/video';
import { nextId } from './ids';
import { clamp } from './math';
import { isMediaId, sanitizeAudioClip, sanitizeMedia, splitAudioClip, type AudioClip, type MediaItem } from './media';
import type { ActionBase, ProjectState } from './store';

export interface VideoTransition {
  kind: TransitionKey;
  /** Seconds. */
  duration: number;
  /** WIPE, PUSH, SLIDE: where the incoming clip travels (absent: LEFT). */
  direction?: TransitionDirection;
}

export interface VideoClip {
  id: string;
  /** The result it is cut from (its id in the results history). */
  source: string;
  kind: 'VIDEO' | 'IMAGE';
  /** The source's name when it was added (shown, and what is left to say when the source is gone). */
  name: string;
  /** The source's pixels. */
  width: number;
  height: number;
  /** VIDEO: the source's length, seconds, and its rate; 0 for an image. */
  sourceSeconds: number;
  sourceFps: number;
  /** The part of the source it shows, seconds of the source (an image: 0 and the seconds it stays). */
  in: number;
  out: number;
  /** How fast it plays: 1 as rendered, 2 twice as fast. An image has none. */
  speed: number;
  /** Plays backwards. */
  reverse: boolean;
  fit: FitKey;
  /** How it comes in after the clip before it (for the first clip: from the background). */
  transition: VideoTransition;
  /** N7: the sound of its source, kept (with its volume) or muted; absent: the source has none. */
  sound?: ClipSound;
}

export interface ClipSound {
  muted: boolean;
  /** 1: as it is; 2: twice the amplitude. */
  volume: number;
}

export interface VideoTitle {
  id: string;
  text: string;
  /** Seconds of the edit. */
  start: number;
  duration: number;
  place: TitlePlace;
  /** Height of its letters, percent of the picture's height. */
  size: number;
  tone: VideoTone;
  /** Seconds it takes to appear and to go (0: at once). */
  fade: number;
}

export interface VideoState {
  /** The exported picture, pixels, and its rate. */
  width: number;
  height: number;
  fps: number;
  /** What shows where no clip covers the picture (bars beside a clip of another shape). */
  background: VideoTone;
  clips: VideoClip[];
  titles: VideoTitle[];
  ending: { kind: EndingKey; duration: number };
  /** N7: the files brought in from outside: the footage next to the project's results. */
  media: MediaItem[];
  /** N7: the sounds under the picture, each on one of the sound tracks. */
  audio: AudioClip[];
  /** N7: the sound tracks that are muted, in order. */
  mutedTracks: number[];
}

export function defaultVideo(): VideoState {
  return { width: 1920, height: 1080, fps: VIDEO_LIMITS.fps.default, background: 'BLACK', clips: [], titles: [], ending: { kind: 'CUT', duration: VIDEO_LIMITS.transition.default }, media: [], audio: [], mutedTracks: [] };
}

export const CUT: Readonly<VideoTransition> = Object.freeze({ kind: 'CUT', duration: VIDEO_LIMITS.transition.default });

// --- time ------------------------------------------------------------------------------------------------------

/** Seconds a clip is on screen. */
export function clipSeconds(c: Pick<VideoClip, 'in' | 'out' | 'speed' | 'kind'>): number {
  const span = Math.max(0, c.out - c.in);
  return Math.max(VIDEO_LIMITS.minClip, c.kind === 'IMAGE' ? span : span / (c.speed > 0 ? c.speed : 1));
}

/**
 * Seconds clip `i` shares with the one before it: its transition's, when it is one that overlaps, never more than
 * half of either clip (so a clip overlapped at both ends keeps a middle of its own).
 */
export function overlapBefore(clips: readonly VideoClip[], i: number): number {
  if (i <= 0 || i >= clips.length) return 0;
  const tr = clips[i].transition;
  if (!videoTransition(tr.kind)?.overlap) return 0;
  return clamp(tr.duration, 0, Math.min(clipSeconds(clips[i - 1]), clipSeconds(clips[i])) / 2);
}

/** Seconds a dip between clip `i - 1` and clip `i` takes in all (half in each); for the first clip, its fade in. */
export function dipAround(clips: readonly VideoClip[], i: number): number {
  if (i < 0 || i >= clips.length) return 0;
  const tr = clips[i].transition;
  const first = i === 0;
  // The first clip fades in from the background (a dissolve from nothing) or from a dip's colour.
  if (first ? tr.kind === 'CUT' || videoTransition(tr.kind)?.directed : tr.kind !== 'DIP_BLACK' && tr.kind !== 'DIP_WHITE') return 0;
  const room = first ? clipSeconds(clips[0]) / 2 : Math.min(clipSeconds(clips[i - 1]), clipSeconds(clips[i]));
  return clamp(tr.duration, 0, room);
}

export interface PlacedClip {
  clip: VideoClip;
  index: number;
  /** Seconds of the edit. */
  start: number;
  end: number;
  /** Seconds it shares with the clip before it. */
  lead: number;
}

/** Where every clip falls on the track. */
export function layout(video: Pick<VideoState, 'clips'>): PlacedClip[] {
  const out: PlacedClip[] = [];
  let at = 0;
  video.clips.forEach((clip, index) => {
    const lead = overlapBefore(video.clips, index);
    const start = Math.max(0, at - lead);
    const end = start + clipSeconds(clip);
    out.push({ clip, index, start, end, lead });
    at = end;
  });
  return out;
}

/** Seconds the edit lasts. */
export function editSeconds(video: Pick<VideoState, 'clips'>): number {
  const placed = layout(video);
  return placed.length > 0 ? placed[placed.length - 1].end : 0;
}

/** Frames the edit exports: its length at its rate, at least one when it has a clip. */
export function editFrames(video: Pick<VideoState, 'clips' | 'fps'>): number {
  const s = editSeconds(video);
  return s > 0 ? Math.max(1, Math.round(s * video.fps)) : 0;
}

/** The instant of its source a clip shows `local` seconds into it. */
export function sourceTime(c: VideoClip, local: number): number {
  if (c.kind === 'IMAGE') return 0;
  const run = clamp(local, 0, clipSeconds(c)) * c.speed;
  // The last instant shown is just inside the part (a frame's worth), so the end never asks for a frame past it.
  const edge = c.sourceFps > 0 ? 0.5 / c.sourceFps : 0.001;
  const t = c.reverse ? c.out - run : c.in + run;
  return clamp(t, c.in, Math.max(c.in, c.out - edge));
}

// --- a frame ---------------------------------------------------------------------------------------------------

export interface FrameLayer {
  clip: string;
  source: string;
  kind: VideoClip['kind'];
  /** Seconds of the source. */
  time: number;
  fit: FitKey;
  /** 0..1: how much of the layer covers what is under it. */
  opacity: number;
  /** A wipe: the part of the picture it shows, growing from the side opposite to `direction`, 0..1. */
  reveal?: { direction: TransitionDirection; amount: number };
  /** A push or a slide: how far from its place it is, in pictures, towards `direction` (1: wholly out). */
  shift?: { direction: TransitionDirection; amount: number };
}

export interface FrameRecipe {
  background: VideoTone;
  /** Bottom first. */
  layers: FrameLayer[];
  /** A colour over the clips (a dip, the ending): how much of the picture it is, 0..1. */
  wash: { tone: VideoTone; amount: number } | null;
  /** The titles on screen, each with how much of it shows. */
  titles: { title: VideoTitle; opacity: number }[];
}

const OPPOSITE: Record<TransitionDirection, TransitionDirection> = { LEFT: 'RIGHT', RIGHT: 'LEFT', UP: 'DOWN', DOWN: 'UP' };

function layerOf(p: PlacedClip, t: number): FrameLayer {
  return { clip: p.clip.id, source: p.clip.source, kind: p.clip.kind, time: sourceTime(p.clip, t - p.start), fit: p.clip.fit, opacity: 1 };
}

/** How much of a title shows at `t`: it fades in and out over its `fade`. */
export function titleOpacity(title: VideoTitle, t: number): number {
  const local = t - title.start;
  if (local < 0 || local >= title.duration) return 0;
  const f = Math.min(title.fade, title.duration / 2);
  if (f <= 0) return 1;
  return clamp(Math.min(local / f, (title.duration - local) / f), 0, 1);
}

/** What the frame at `t` seconds of the edit is made of. Past the end, the last frame. */
export function frameAt(video: VideoState, t: number): FrameRecipe {
  const placed = layout(video);
  const recipe: FrameRecipe = { background: video.background, layers: [], wash: null, titles: [] };
  if (placed.length === 0) return recipe;
  const total = placed[placed.length - 1].end;
  const at = clamp(t, 0, Math.max(0, total - 1e-6));
  // The clip on screen: the last one that has started. While its transition overlaps, the one before it is under it.
  let k = 0;
  for (let i = 0; i < placed.length; i++) if (placed[i].start <= at) k = i;
  const cur = placed[k];
  const washes: { tone: VideoTone; amount: number }[] = [];
  if (cur.lead > 0 && at < cur.start + cur.lead && k > 0) {
    const prev = placed[k - 1];
    const p = clamp((at - cur.start) / cur.lead, 0, 1);
    const under = layerOf(prev, at);
    const over = layerOf(cur, at);
    const dir = cur.clip.transition.direction ?? 'LEFT';
    switch (cur.clip.transition.kind) {
      case 'WIPE':
        over.reveal = { direction: dir, amount: p };
        break;
      case 'PUSH':
        under.shift = { direction: dir, amount: p };
        over.shift = { direction: OPPOSITE[dir], amount: 1 - p };
        break;
      case 'SLIDE':
        over.shift = { direction: OPPOSITE[dir], amount: 1 - p };
        break;
      default:
        over.opacity = p;
        break;
    }
    recipe.layers.push(under, over);
  } else recipe.layers.push(layerOf(cur, at));

  // Dips: around the cut into this clip and around the cut into the next one; the first clip's fade in.
  const tone = (kind: TransitionKey): VideoTone => (kind === 'DIP_WHITE' ? 'WHITE' : kind === 'DIP_BLACK' ? 'BLACK' : video.background);
  const dipAt = (i: number) => {
    const d = dipAround(video.clips, i);
    if (d <= 0) return;
    const cut = placed[i].start;
    const amount = i === 0 ? 1 - (at - cut) / d : 1 - Math.abs(at - cut) / (d / 2);
    if (amount > 0) washes.push({ tone: tone(video.clips[i].transition.kind), amount: clamp(amount, 0, 1) });
  };
  dipAt(k);
  if (k + 1 < placed.length) dipAt(k + 1);
  // The ending.
  if (video.ending.kind !== 'CUT') {
    const d = clamp(video.ending.duration, 0, clipSeconds(placed[placed.length - 1].clip));
    if (d > 0 && at > total - d) washes.push({ tone: tone(video.ending.kind), amount: clamp((at - (total - d)) / d, 0, 1) });
  }
  for (const w of washes) if (!recipe.wash || w.amount > recipe.wash.amount) recipe.wash = w;
  for (const title of video.titles) {
    const opacity = titleOpacity(title, at);
    if (opacity > 0 && title.text.trim() !== '') recipe.titles.push({ title, opacity });
  }
  return recipe;
}

/** The sources a frame needs, for the player to have them ready. */
export function frameSources(recipe: FrameRecipe): string[] {
  return [...new Set(recipe.layers.map((l) => l.source))];
}

/**
 * Where a picture of `sw` × `sh` goes in one of `dw` × `dh`: whole with bars (FIT) or filling it with its edges cut
 * (FILL). The rectangle of the destination it is drawn into (it may be larger than the picture for FILL).
 */
export function fitRect(sw: number, sh: number, dw: number, dh: number, fit: FitKey): { x: number; y: number; w: number; h: number } {
  if (!(sw > 0 && sh > 0 && dw > 0 && dh > 0)) return { x: 0, y: 0, w: dw, h: dh };
  const k = fit === 'FILL' ? Math.max(dw / sw, dh / sh) : Math.min(dw / sw, dh / sh);
  const w = sw * k;
  const h = sh * k;
  return { x: (dw - w) / 2, y: (dh - h) / 2, w, h };
}

// --- what can be trusted ---------------------------------------------------------------------------------------

const num = (v: unknown, fallback: number): number => (typeof v === 'number' && Number.isFinite(v) ? v : fallback);
const oneOf = <T extends string>(v: unknown, all: readonly T[], fallback: T): T => (all.includes(v as T) ? (v as T) : fallback);

export function sanitizeTransition(raw: unknown): VideoTransition {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Partial<VideoTransition>;
  const kind = videoTransition(String(r.kind)) ? (r.kind as TransitionKey) : 'CUT';
  const out: VideoTransition = { kind, duration: clamp(num(r.duration, VIDEO_LIMITS.transition.default), VIDEO_LIMITS.transition.min, VIDEO_LIMITS.transition.max) };
  if (videoTransition(kind)?.directed) out.direction = oneOf(r.direction, ['LEFT', 'RIGHT', 'UP', 'DOWN'] as const, 'LEFT');
  return out;
}

/** A clip with every number where it can be: the part inside its source, a speed within its limits. Null without a source. */
export function sanitizeClip(raw: unknown): VideoClip | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Partial<VideoClip>;
  if (typeof r.id !== 'string' || typeof r.source !== 'string' || r.source === '') return null;
  const kind = r.kind === 'IMAGE' ? 'IMAGE' : 'VIDEO';
  const sourceSeconds = kind === 'VIDEO' ? Math.max(0, num(r.sourceSeconds, 0)) : 0;
  if (kind === 'VIDEO' && !(sourceSeconds > 0)) return null;
  const min = VIDEO_LIMITS.minClip;
  let a = Math.max(0, num(r.in, 0));
  let b = num(r.out, kind === 'VIDEO' ? sourceSeconds : VIDEO_LIMITS.stillSeconds);
  if (kind === 'VIDEO') {
    const span = Math.min(min, sourceSeconds);
    a = clamp(a, 0, Math.max(0, sourceSeconds - span));
    b = clamp(b, a + span, sourceSeconds);
  } else {
    a = 0;
    b = clamp(b, min, VIDEO_LIMITS.maxStillSeconds);
  }
  return {
    id: r.id,
    source: r.source,
    kind,
    name: typeof r.name === 'string' ? r.name.slice(0, 200) : '',
    width: Math.max(1, Math.round(num(r.width, 1))),
    height: Math.max(1, Math.round(num(r.height, 1))),
    sourceSeconds,
    sourceFps: kind === 'VIDEO' ? Math.max(0, num(r.sourceFps, 0)) : 0,
    in: a,
    out: b,
    speed: kind === 'VIDEO' ? clamp(num(r.speed, 1), VIDEO_LIMITS.speed.min, VIDEO_LIMITS.speed.max) : 1,
    reverse: kind === 'VIDEO' && r.reverse === true,
    fit: oneOf(r.fit, ['FIT', 'FILL'] as const, 'FIT'),
    transition: sanitizeTransition(r.transition),
    ...(kind === 'VIDEO' && r.sound && typeof r.sound === 'object' ? { sound: { muted: r.sound.muted === true, volume: clamp(num(r.sound.volume, 1), VIDEO_LIMITS.volume.min, VIDEO_LIMITS.volume.max) } } : {}),
  };
}

export function sanitizeTitle(raw: unknown): VideoTitle | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Partial<VideoTitle>;
  if (typeof r.id !== 'string') return null;
  const duration = clamp(num(r.duration, VIDEO_LIMITS.titleSeconds), VIDEO_LIMITS.minClip, VIDEO_LIMITS.maxStillSeconds);
  return {
    id: r.id,
    text: typeof r.text === 'string' ? r.text.slice(0, VIDEO_LIMITS.titleChars) : '',
    start: Math.max(0, num(r.start, 0)),
    duration,
    place: oneOf(r.place, ['UPPER', 'CENTER', 'LOWER'] as const, 'LOWER'),
    size: clamp(num(r.size, VIDEO_LIMITS.titleSize.default), VIDEO_LIMITS.titleSize.min, VIDEO_LIMITS.titleSize.max),
    tone: oneOf(r.tone, ['BLACK', 'WHITE'] as const, 'WHITE'),
    fade: clamp(num(r.fade, 0.3), 0, duration / 2),
  };
}

/** The edit of a project as this version reads it: what is not an edit becomes an empty one. */
export function sanitizeVideo(raw: unknown): VideoState {
  const d = defaultVideo();
  if (!raw || typeof raw !== 'object') return d;
  const r = raw as Partial<VideoState>;
  const even = (v: number) => Math.round(v / 2) * 2;
  const size = (v: unknown, fallback: number) => even(clamp(Math.round(num(v, fallback)), VIDEO_LIMITS.size.min, VIDEO_LIMITS.size.max));
  const clips: VideoClip[] = [];
  const seen = new Set<string>();
  for (const c of Array.isArray(r.clips) ? r.clips.slice(0, VIDEO_LIMITS.maxClips) : []) {
    const clip = sanitizeClip(c);
    if (clip && !seen.has(clip.id)) {
      seen.add(clip.id);
      clips.push(clip);
    }
  }
  const titles: VideoTitle[] = [];
  const seenTitles = new Set<string>();
  for (const x of Array.isArray(r.titles) ? r.titles.slice(0, VIDEO_LIMITS.maxTitles) : []) {
    const title = sanitizeTitle(x);
    if (title && !seenTitles.has(title.id)) {
      seenTitles.add(title.id);
      titles.push(title);
    }
  }
  const media: MediaItem[] = [];
  for (const x of Array.isArray(r.media) ? r.media.slice(0, VIDEO_LIMITS.maxMedia) : []) {
    const item = sanitizeMedia(x);
    if (item && !media.some((m) => m.id === item.id)) media.push(item);
  }
  const audio: AudioClip[] = [];
  for (const x of Array.isArray(r.audio) ? r.audio.slice(0, VIDEO_LIMITS.maxAudio) : []) {
    const c = sanitizeAudioClip(x);
    if (c && !audio.some((a) => a.id === c.id)) audio.push(c);
  }
  const muted = (Array.isArray(r.mutedTracks) ? r.mutedTracks : []).filter((n) => Number.isInteger(n) && n >= 0 && n < VIDEO_LIMITS.audioTracks);
  const e = (r.ending && typeof r.ending === 'object' ? r.ending : {}) as Partial<VideoState['ending']>;
  return {
    width: size(r.width, d.width),
    height: size(r.height, d.height),
    fps: clamp(Math.round(num(r.fps, d.fps)), VIDEO_LIMITS.fps.min, VIDEO_LIMITS.fps.max),
    background: oneOf(r.background, ['BLACK', 'WHITE'] as const, 'BLACK'),
    clips,
    titles,
    ending: { kind: oneOf(e.kind, ['CUT', 'DIP_BLACK', 'DIP_WHITE'] as const, 'CUT'), duration: clamp(num(e.duration, VIDEO_LIMITS.transition.default), VIDEO_LIMITS.transition.min, VIDEO_LIMITS.transition.max) },
    media,
    audio,
    mutedTracks: [...new Set(muted)].sort((a, b) => a - b),
  };
}

// --- the edits -------------------------------------------------------------------------------------------------

/** What a new clip is made from: a result of the project or a file from outside (ui/video.ts). */
export type NewClip = Omit<VideoClip, 'id'>;

/** A clip of a whole source, as it is added to the track. */
export function clipFromSource(s: { id: string; name: string; width: number; height: number; seconds: number; fps: number; sound?: boolean }): NewClip {
  const video = s.seconds > 0;
  return {
    source: s.id,
    kind: video ? 'VIDEO' : 'IMAGE',
    name: s.name,
    width: s.width,
    height: s.height,
    sourceSeconds: video ? s.seconds : 0,
    sourceFps: video ? s.fps : 0,
    in: 0,
    out: video ? s.seconds : VIDEO_LIMITS.stillSeconds,
    speed: 1,
    reverse: false,
    fit: 'FIT',
    transition: { ...CUT },
    ...(video && s.sound ? { sound: { muted: false, volume: 1 } } : {}),
  };
}

/**
 * The two pieces of a clip cut `local` seconds into it (null when the cut would leave a piece too short): the first
 * keeps the transition in, the second starts with a cut. Played one after the other they show what the clip showed.
 */
export function splitVideoClip(c: VideoClip, local: number): [NewClip, NewClip] | null {
  const len = clipSeconds(c);
  if (!(local >= VIDEO_LIMITS.minClip && local <= len - VIDEO_LIMITS.minClip)) return null;
  const { id: _id, ...rest } = c;
  void _id;
  if (c.kind === 'IMAGE') return [{ ...rest, out: local }, { ...rest, out: len - local, transition: { ...CUT } }];
  const run = local * c.speed;
  // Forwards the first piece is the start of the part; backwards it is its end (that is what plays first).
  const first = c.reverse ? { in: c.out - run, out: c.out } : { in: c.in, out: c.in + run };
  const second = c.reverse ? { in: c.in, out: c.out - run } : { in: c.in + run, out: c.out };
  return [{ ...rest, ...first }, { ...rest, ...second, transition: { ...CUT } }];
}

export type VideoAction =
  /** A clip onto the track, at `index` (absent: at the end). */
  | ({ type: 'video/add'; clip: NewClip; index?: number } & ActionBase)
  | ({ type: 'video/remove'; ids: string[] } & ActionBase)
  /** A clip to another place of the track (its index once it is taken out). */
  | ({ type: 'video/move'; id: string; index: number } & ActionBase)
  | ({ type: 'video/set'; id: string; patch: Partial<Omit<VideoClip, 'id' | 'source' | 'kind'>> } & ActionBase)
  /** Cuts a clip in two at `at` seconds of the edit. */
  | ({ type: 'video/split'; id: string; at: number } & ActionBase)
  | ({ type: 'video/duplicate'; id: string } & ActionBase)
  | ({ type: 'video/output'; patch: Partial<Pick<VideoState, 'width' | 'height' | 'fps' | 'background' | 'ending'>> } & ActionBase)
  | ({ type: 'video/addTitle'; title: Omit<VideoTitle, 'id'> } & ActionBase)
  | ({ type: 'video/setTitle'; id: string; patch: Partial<Omit<VideoTitle, 'id'>> } & ActionBase)
  | ({ type: 'video/removeTitle'; id: string } & ActionBase)
  /** N7: a file from outside into the footage (one already there is left as it is). */
  | ({ type: 'video/addMedia'; media: MediaItem } & ActionBase)
  /** N7: a file out of the footage, with the clips and the sounds cut from it. */
  | ({ type: 'video/removeMedia'; id: string } & ActionBase)
  | ({ type: 'video/addAudio'; clip: Omit<AudioClip, 'id'> } & ActionBase)
  | ({ type: 'video/setAudio'; id: string; patch: Partial<Omit<AudioClip, 'id' | 'source'>> } & ActionBase)
  | ({ type: 'video/removeAudio'; id: string } & ActionBase)
  /** N7: cuts a sound in two at `at` seconds of the edit. */
  | ({ type: 'video/splitAudio'; id: string; at: number } & ActionBase)
  | ({ type: 'video/muteTrack'; track: number; muted: boolean } & ActionBase)
  | ({ type: 'video/clear' } & ActionBase);

export function reduceVideo(state: ProjectState, action: VideoAction): ProjectState {
  const v = state.video;
  const set = (patch: Partial<VideoState>): ProjectState => ({ ...state, video: { ...v, ...patch } });
  switch (action.type) {
    case 'video/add': {
      if (v.clips.length >= VIDEO_LIMITS.maxClips) return state;
      const clip = sanitizeClip({ ...action.clip, id: nextId('v', v.clips.map((c) => c.id)) });
      if (!clip) return state;
      const at = clamp(Math.round(action.index ?? v.clips.length), 0, v.clips.length);
      // The first clip of an edit gives it its picture: its size (even numbers, as the encoders want) and its rate.
      const first = v.clips.length === 0;
      const even = (n: number) => Math.max(VIDEO_LIMITS.size.min, Math.round(n / 2) * 2);
      // N7: a photograph or a film from outside may be larger than an encoder takes: its shape, 3840 pixels at most.
      const k = isMediaId(clip.source) ? Math.min(1, VIDEO_LIMITS.mediaSide / Math.max(clip.width, clip.height)) : 1;
      const output = first ? { width: even(clip.width * k), height: even(clip.height * k), ...(clip.sourceFps > 0 ? { fps: clamp(Math.round(clip.sourceFps), VIDEO_LIMITS.fps.min, VIDEO_LIMITS.fps.max) } : {}) } : {};
      return set({ clips: [...v.clips.slice(0, at), clip, ...v.clips.slice(at)], ...output });
    }
    case 'video/remove': {
      const gone = new Set(action.ids);
      const clips = v.clips.filter((c) => !gone.has(c.id));
      return clips.length === v.clips.length ? state : set({ clips });
    }
    case 'video/move': {
      const from = v.clips.findIndex((c) => c.id === action.id);
      if (from < 0) return state;
      const rest = v.clips.filter((c) => c.id !== action.id);
      const to = clamp(Math.round(action.index), 0, rest.length);
      if (to === from) return state;
      return set({ clips: [...rest.slice(0, to), v.clips[from], ...rest.slice(to)] });
    }
    case 'video/set': {
      const i = v.clips.findIndex((c) => c.id === action.id);
      if (i < 0) return state;
      const next = sanitizeClip({ ...v.clips[i], ...action.patch, id: v.clips[i].id, source: v.clips[i].source, kind: v.clips[i].kind });
      if (!next) return state;
      return set({ clips: v.clips.map((c, k) => (k === i ? next : c)) });
    }
    case 'video/split': {
      const p = layout(v).find((x) => x.clip.id === action.id);
      const halves = p ? splitVideoClip(p.clip, action.at - p.start) : null;
      if (!p || !halves || v.clips.length >= VIDEO_LIMITS.maxClips) return state;
      const second = { ...halves[1], id: nextId('v', v.clips.map((c) => c.id)) };
      return set({ clips: [...v.clips.slice(0, p.index), { ...halves[0], id: p.clip.id }, second, ...v.clips.slice(p.index + 1)] });
    }
    case 'video/duplicate': {
      const i = v.clips.findIndex((c) => c.id === action.id);
      if (i < 0 || v.clips.length >= VIDEO_LIMITS.maxClips) return state;
      const copy = { ...structuredClone(v.clips[i]), id: nextId('v', v.clips.map((c) => c.id)) };
      return set({ clips: [...v.clips.slice(0, i + 1), copy, ...v.clips.slice(i + 1)] });
    }
    case 'video/output': {
      const next = sanitizeVideo({ ...v, ...action.patch, ending: { ...v.ending, ...(action.patch.ending ?? {}) } });
      return set({ width: next.width, height: next.height, fps: next.fps, background: next.background, ending: next.ending });
    }
    case 'video/addTitle': {
      if (v.titles.length >= VIDEO_LIMITS.maxTitles) return state;
      const title = sanitizeTitle({ ...action.title, id: nextId('t', v.titles.map((t) => t.id)) });
      return title ? set({ titles: [...v.titles, title] }) : state;
    }
    case 'video/setTitle': {
      const i = v.titles.findIndex((t) => t.id === action.id);
      if (i < 0) return state;
      const next = sanitizeTitle({ ...v.titles[i], ...action.patch, id: v.titles[i].id });
      return next ? set({ titles: v.titles.map((t, k) => (k === i ? next : t)) }) : state;
    }
    case 'video/removeTitle':
      return v.titles.some((t) => t.id === action.id) ? set({ titles: v.titles.filter((t) => t.id !== action.id) }) : state;
    case 'video/clear':
      return v.clips.length === 0 && v.titles.length === 0 && v.audio.length === 0 ? state : set({ clips: [], titles: [], audio: [] });
    case 'video/addMedia': {
      const item = sanitizeMedia(action.media);
      if (!item || v.media.length >= VIDEO_LIMITS.maxMedia || v.media.some((m) => m.id === item.id)) return state;
      return set({ media: [...v.media, item] });
    }
    case 'video/removeMedia':
      if (!v.media.some((m) => m.id === action.id)) return state;
      return set({ media: v.media.filter((m) => m.id !== action.id), clips: v.clips.filter((c) => c.source !== action.id), audio: v.audio.filter((c) => c.source !== action.id) });
    case 'video/addAudio': {
      if (v.audio.length >= VIDEO_LIMITS.maxAudio) return state;
      const clip = sanitizeAudioClip({ ...action.clip, id: nextId('s', v.audio.map((c) => c.id)) });
      return clip ? set({ audio: [...v.audio, clip] }) : state;
    }
    case 'video/setAudio': {
      const i = v.audio.findIndex((c) => c.id === action.id);
      if (i < 0) return state;
      const next = sanitizeAudioClip({ ...v.audio[i], ...action.patch, id: v.audio[i].id, source: v.audio[i].source });
      return next ? set({ audio: v.audio.map((c, k) => (k === i ? next : c)) }) : state;
    }
    case 'video/removeAudio':
      return v.audio.some((c) => c.id === action.id) ? set({ audio: v.audio.filter((c) => c.id !== action.id) }) : state;
    case 'video/splitAudio': {
      const i = v.audio.findIndex((c) => c.id === action.id);
      const halves = i < 0 ? null : splitAudioClip(v.audio[i], action.at - v.audio[i].start);
      if (!halves || v.audio.length >= VIDEO_LIMITS.maxAudio) return state;
      const second = { ...halves[1], id: nextId('s', v.audio.map((c) => c.id)) };
      return set({ audio: [...v.audio.slice(0, i), { ...halves[0], id: v.audio[i].id }, second, ...v.audio.slice(i + 1)] });
    }
    case 'video/muteTrack': {
      if (!Number.isInteger(action.track) || action.track < 0 || action.track >= VIDEO_LIMITS.audioTracks) return state;
      if (v.mutedTracks.includes(action.track) === action.muted) return state;
      return set({ mutedTracks: action.muted ? [...v.mutedTracks, action.track].sort((a, b) => a - b) : v.mutedTracks.filter((t) => t !== action.track) });
    }
    default:
      return state;
  }
}
