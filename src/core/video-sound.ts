// What sounds in the Video workspace's edit, and when (phase N7): the sound of the clips that keep theirs and the sounds
// on the tracks under them, as a list of pieces of a source, each with its instant, its speed and its gain over time.
// Pure. The browser plays the list in the monitor and mixes it for the export (ui/video-sound.ts), so both sound alike.
//
//   - The edit lasts what its clips last (core/video-edit.ts): a sound past the end is cut there, and its fade out ends
//     where it is heard last, not at an end nobody hears.
//   - A clip's own sound goes with its picture: over a transition that overlaps, one goes down as the other comes up; a
//     dip and the ending take it down and back with the colour; a cut cuts it. It plays at the clip's speed (higher when
//     faster). Played backwards it is silent.
//   - The sounds under the picture do not follow its transitions: they have fades of their own.

import { VIDEO_LIMITS } from '../data/video';
import { audioSeconds, type AudioClip, type MediaItem } from './media';
import { clipSeconds, dipAround, layout, type VideoState } from './video-edit';

/** A piece of a source that sounds. */
export interface SoundItem {
  /** The clip or the sound it comes from. */
  id: string;
  source: string;
  /** Seconds of the edit at which it begins, and how long it lasts there. */
  at: number;
  duration: number;
  /** Seconds into the decoded sound of the source at which it begins. */
  offset: number;
  /** How fast it plays. */
  rate: number;
  /** The gain at instants of the edit, in order: straight lines between them; the first is `at`, the last its end. */
  gain: [number, number][];
}

type Ramp = { up: number; down: number };

/** The points of a piece from `a` to `b` at `volume` that comes in over `up` seconds and goes over the last `down`. */
function gainPoints(a: number, b: number, volume: number, { up, down }: Ramp): [number, number][] {
  const len = b - a;
  const u = Math.min(Math.max(0, up), len);
  const d = Math.min(Math.max(0, down), len);
  const at = (t: number): number => volume * Math.min(1, u > 0 ? (t - a) / u : 1, d > 0 ? (b - t) / d : 1);
  // Where the two ramps meet when they do not leave a middle.
  const stops = u + d > len ? [a, a + (len * u) / (u + d), b] : [a, a + u, b - d, b];
  const out: [number, number][] = [];
  for (const t of stops) if (out.length === 0 || t > out[out.length - 1][0] + 1e-9) out.push([t, Math.max(0, at(t))]);
  return out;
}

/** The gain of a piece at `t` seconds of the edit; 0 outside it. */
export function soundGainAt(item: SoundItem, t: number): number {
  const g = item.gain;
  if (g.length === 0 || t < g[0][0] || t > g[g.length - 1][0]) return 0;
  for (let i = 1; i < g.length; i++) {
    if (t <= g[i][0]) {
      const [t0, v0] = g[i - 1];
      const [t1, v1] = g[i];
      return t1 > t0 ? v0 + ((v1 - v0) * (t - t0)) / (t1 - t0) : v1;
    }
  }
  return g[g.length - 1][1];
}

/** How the sound of clip `i` comes in and goes with its transitions and the ending. */
function clipRamp(video: VideoState, i: number): Ramp {
  const placed = layout(video);
  const up = i === 0 ? dipAround(video.clips, 0) : placed[i].lead > 0 ? placed[i].lead : dipAround(video.clips, i) / 2;
  let down = 0;
  if (i + 1 < placed.length) down = placed[i + 1].lead > 0 ? placed[i + 1].lead : dipAround(video.clips, i + 1) / 2;
  else if (video.ending.kind !== 'CUT') down = Math.min(video.ending.duration, clipSeconds(video.clips[i]));
  return { up, down };
}

/** A piece moved to where the decoded sound has it: a sound that starts `start` seconds into its file is silent before. */
function place(p: { id: string; source: string; at: number; end: number; in: number; rate: number }, start: number): Omit<SoundItem, 'gain'> | null {
  let { at } = p;
  let offset = p.in - start;
  if (offset < 0) {
    at += -offset / p.rate;
    offset = 0;
  }
  return p.end - at > 1e-6 ? { id: p.id, source: p.source, at, duration: p.end - at, offset, rate: p.rate } : null;
}

/** Cuts the gain of a piece to where it begins once placed. */
const from = (gain: [number, number][], item: Omit<SoundItem, 'gain'>): SoundItem => {
  const whole: SoundItem = { ...item, gain };
  if (gain[0][0] >= item.at - 1e-9) return whole;
  return { ...item, gain: [[item.at, soundGainAt(whole, item.at)], ...gain.filter(([t]) => t > item.at + 1e-9)] };
};

/** What sounds in the edit: the clips' own sound, then the sounds under them, in the order they are kept. */
export function soundPlan(video: VideoState): SoundItem[] {
  const placed = layout(video);
  const total = placed.length > 0 ? placed[placed.length - 1].end : 0;
  const media = new Map<string, MediaItem>(video.media.map((m) => [m.id, m]));
  const out: SoundItem[] = [];
  const push = (gain: [number, number][], item: Omit<SoundItem, 'gain'> | null) => {
    if (item && gain.some(([, v]) => v > 0)) out.push(from(gain, item));
  };
  for (const p of placed) {
    const c = p.clip;
    if (c.kind !== 'VIDEO' || !c.sound || c.sound.muted || c.sound.volume <= 0 || c.reverse) continue;
    const end = p.end;
    push(gainPoints(p.start, end, c.sound.volume, clipRamp(video, p.index)), place({ id: c.id, source: c.source, at: p.start, end, in: c.in, rate: c.speed }, media.get(c.source)?.soundStart ?? 0));
  }
  for (const a of video.audio) {
    if (a.muted || a.volume <= 0 || video.mutedTracks.includes(a.track)) continue;
    const end = audibleEnd(a, total);
    if (end - a.start <= 1e-6) continue;
    push(gainPoints(a.start, end, a.volume, { up: a.fadeIn, down: a.fadeOut }), place({ id: a.id, source: a.source, at: a.start, end, in: a.in, rate: 1 }, media.get(a.source)?.soundStart ?? 0));
  }
  return out;
}

/** Where a sound is heard last: its own end, or the end of the edit when that comes first. */
export function audibleEnd(a: AudioClip, total: number): number {
  return Math.min(a.start + audioSeconds(a), total);
}

/** The last instant anything of the edit is at: its clips, or a sound that goes on past them (what the track shows). */
export function timelineSeconds(video: VideoState): number {
  const placed = layout(video);
  return Math.max(placed.length > 0 ? placed[placed.length - 1].end : 0, ...video.audio.map((a) => a.start + audioSeconds(a)));
}

/** The sound tracks to show: those with something on them and an empty one to drag to, while there is room for it. */
export function shownTracks(audio: readonly AudioClip[]): number {
  return Math.min(VIDEO_LIMITS.audioTracks, Math.max(0, ...audio.map((a) => a.track + 1)) + 1);
}
