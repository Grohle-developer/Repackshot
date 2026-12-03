// Media from outside for the Video workspace (phase N7): video files, still images and sound the person brings in, next
// to the project's own results. Like the images (core/images.ts), the bytes are large and immutable, so they live in a
// registry keyed by id and the project state only keeps a small `MediaItem`. Here the file is kept as a Blob (the
// browser holds a large one on disk, not in memory), with its base64 already made when the project file carries it, so
// saving a project does not read or encode it again.
//
// An id names the content (`media:` and 16 hex digits): the same file brought in twice, or opened again from a project,
// is one item. A file too large for the project file (`MEDIA_EMBED_BYTES` in all) is LINKED: it works for the session,
// and a project opened later says it is missing until the same file is located again.

import { VIDEO_LIMITS } from '../data/video';
import { clamp } from './math';
import { sha256Hex } from './sha256';

export type MediaKind = 'VIDEO' | 'IMAGE' | 'AUDIO';

/** What the state keeps of a file from outside. */
export interface MediaItem {
  id: string;
  name: string;
  kind: MediaKind;
  /** The file's size. */
  bytes: number;
  /** VIDEO, IMAGE: its pixels as the browser shows them; 0 for a sound. */
  width: number;
  height: number;
  /** VIDEO, AUDIO: how long it lasts; 0 for an image. */
  seconds: number;
  /** VIDEO: its rate as measured while it played, 0 when it could not be. */
  fps: number;
  /** VIDEO: whether it has sound this browser decodes (an AUDIO always has). */
  sound: boolean;
  /** Seconds of the file at which its decoded sound begins (a sound track that starts after the picture); usually 0. */
  soundStart: number;
  /** The project file carries it; false: it is linked, and located again when the project is opened elsewhere. */
  embedded: boolean;
  /** A small picture for the footage and the track (a data URL), or ''. */
  thumb: string;
}

/** A registered file: itself, and its base64 when the project file carries it. */
export interface MediaFile {
  file: Blob;
  base64: Blob | null;
}

/**
 * Bytes of media a project file carries in all. The project is one JSON text, the media in base64 (a third larger), and
 * a browser's longest text is about 512 MB: 200 MB of media is 267 MB of it, which leaves room for the geometry.
 */
export const MEDIA_EMBED_BYTES = 200_000_000;

const registry = new Map<string, MediaFile>();

export function registerMedia(id: string, data: MediaFile): void {
  const have = registry.get(id);
  // The same content: the base64 already made is kept.
  registry.set(id, have ? { file: data.file, base64: data.base64 ?? have.base64 } : data);
}

export function getMedia(id: string): MediaFile | undefined {
  return registry.get(id);
}

export function unregisterMedia(id: string): void {
  registry.delete(id);
}

/** Forgets every file but `keep` (a project was replaced). */
export function retainMedia(keep: Iterable<string>): void {
  const wanted = new Set(keep);
  for (const id of [...registry.keys()]) if (!wanted.has(id)) registry.delete(id);
}

/** Whether a source of a clip is media from outside (otherwise it is a result of the history). */
export const isMediaId = (source: string): boolean => source.startsWith('media:');

/** Bytes of the pieces of a file its id is made from, and how many pieces. */
const PIECE = 64 * 1024;
const PIECES = 16;

/**
 * The id of a file: its size and `PIECES` pieces of it spread evenly from its first byte to its last, or all of it when
 * it is smaller than that, so a file of gigabytes is named at once. `read` gives the bytes from `from` to `to`.
 */
export async function mediaIdOf(size: number, read: (from: number, to: number) => Promise<Uint8Array>): Promise<string> {
  const parts: Uint8Array[] = [new TextEncoder().encode(`${size};`)];
  if (size <= PIECE * PIECES) parts.push(await read(0, size));
  else for (let i = 0; i < PIECES; i++) {
    const from = Math.floor(((size - PIECE) * i) / (PIECES - 1));
    parts.push(await read(from, from + PIECE));
  }
  const all = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    all.set(p, at);
    at += p.length;
  }
  return `media:${sha256Hex(all).slice(0, 16)}`;
}

/** The id of a Blob's content. */
export const mediaIdOfBlob = (file: Blob): Promise<string> => mediaIdOf(file.size, async (from, to) => new Uint8Array(await file.slice(from, to).arrayBuffer()));

/** Bytes of the media a project file would carry. */
export function embeddedBytes(media: readonly MediaItem[]): number {
  return media.reduce((n, m) => n + (m.embedded ? m.bytes : 0), 0);
}

const num = (v: unknown, fallback: number): number => (typeof v === 'number' && Number.isFinite(v) ? v : fallback);

/** An item with every field where it can be, or null when it is not one. */
export function sanitizeMedia(raw: unknown): MediaItem | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Partial<MediaItem>;
  if (typeof r.id !== 'string' || !/^media:[0-9a-f]{16}$/.test(r.id)) return null;
  if (r.kind !== 'VIDEO' && r.kind !== 'IMAGE' && r.kind !== 'AUDIO') return null;
  const seconds = r.kind === 'IMAGE' ? 0 : Math.max(0, num(r.seconds, 0));
  if (r.kind !== 'IMAGE' && !(seconds > 0)) return null;
  const side = (v: unknown) => (r.kind === 'AUDIO' ? 0 : Math.max(1, Math.round(num(v, 1))));
  return {
    id: r.id,
    name: typeof r.name === 'string' ? r.name.slice(0, 200) : '',
    kind: r.kind,
    bytes: Math.max(0, Math.round(num(r.bytes, 0))),
    width: side(r.width),
    height: side(r.height),
    seconds,
    fps: r.kind === 'VIDEO' ? clamp(num(r.fps, 0), 0, 1000) : 0,
    sound: r.kind === 'AUDIO' || (r.kind === 'VIDEO' && r.sound === true),
    soundStart: r.kind === 'IMAGE' ? 0 : clamp(num(r.soundStart, 0), -seconds, seconds),
    embedded: r.embedded !== false,
    thumb: typeof r.thumb === 'string' && /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]*$/.test(r.thumb) && r.thumb.length < 100_000 ? r.thumb : '',
  };
}

// --- sound on the tracks under the picture ----------------------------------------------------------------------

/** A piece of sound on one of the sound tracks: music, a voice, the sound of a video by itself. */
export interface AudioClip {
  id: string;
  /** A media item with sound, or a result of the history that has it. */
  source: string;
  /** The source's name when it was added. */
  name: string;
  /** Seconds the source lasts. */
  sourceSeconds: number;
  /** The sound track it is on, 0 for the first. */
  track: number;
  /** Seconds of the edit at which it begins. */
  start: number;
  /** The part of the source it plays, seconds of the source. */
  in: number;
  out: number;
  /** 1: as it is; 0: silent; 2: twice the amplitude (+6 dB). */
  volume: number;
  /** Seconds it takes to come in and to go. */
  fadeIn: number;
  fadeOut: number;
  muted: boolean;
}

export function sanitizeAudioClip(raw: unknown): AudioClip | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Partial<AudioClip>;
  if (typeof r.id !== 'string' || typeof r.source !== 'string' || r.source === '') return null;
  const sourceSeconds = Math.max(0, num(r.sourceSeconds, 0));
  if (!(sourceSeconds > 0)) return null;
  const span = Math.min(VIDEO_LIMITS.minClip, sourceSeconds);
  const a = clamp(num(r.in, 0), 0, Math.max(0, sourceSeconds - span));
  const b = clamp(num(r.out, sourceSeconds), a + span, sourceSeconds);
  return {
    id: r.id,
    source: r.source,
    name: typeof r.name === 'string' ? r.name.slice(0, 200) : '',
    sourceSeconds,
    track: clamp(Math.round(num(r.track, 0)), 0, VIDEO_LIMITS.audioTracks - 1),
    start: clamp(num(r.start, 0), 0, VIDEO_LIMITS.maxStillSeconds * VIDEO_LIMITS.maxClips),
    in: a,
    out: b,
    volume: clamp(num(r.volume, 1), VIDEO_LIMITS.volume.min, VIDEO_LIMITS.volume.max),
    // Kept as they were asked for: a fade longer than the piece is as long as it (core/video-sound.ts).
    fadeIn: clamp(num(r.fadeIn, 0), 0, VIDEO_LIMITS.maxFade),
    fadeOut: clamp(num(r.fadeOut, 0), 0, VIDEO_LIMITS.maxFade),
    muted: r.muted === true,
  };
}

export const audioSeconds = (c: Pick<AudioClip, 'in' | 'out'>): number => Math.max(0, c.out - c.in);

/** The first sound track with nothing between `start` and `end` (the last one when every track has something). */
export function freeTrack(audio: readonly AudioClip[], start: number, end: number): number {
  for (let t = 0; t < VIDEO_LIMITS.audioTracks; t++) {
    if (!audio.some((c) => c.track === t && c.start < end - 1e-6 && c.start + audioSeconds(c) > start + 1e-6)) return t;
  }
  return VIDEO_LIMITS.audioTracks - 1;
}

/** The two pieces of a sound cut `local` seconds into it: the first keeps the fade in, the second the fade out. */
export function splitAudioClip(c: AudioClip, local: number): [Omit<AudioClip, 'id'>, Omit<AudioClip, 'id'>] | null {
  const len = audioSeconds(c);
  if (!(local >= VIDEO_LIMITS.minClip && local <= len - VIDEO_LIMITS.minClip)) return null;
  const { id: _id, ...rest } = c;
  void _id;
  return [
    { ...rest, out: c.in + local, fadeOut: 0 },
    { ...rest, start: c.start + local, in: c.in + local, fadeIn: 0 },
  ];
}
