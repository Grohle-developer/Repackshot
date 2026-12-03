// Media from outside for the Video workspace (phase N7): reads a video, a still image or a sound with what the browser
// decodes (no decoding library, ARCHITECTURE §5.4 sexies) and puts it in the registry (core/media.ts): its size, its
// length, its rate (measured while a few frames play: no browser says it), whether it has sound and when that begins
// (io/media-start.ts), and a small picture.
//
// The project file carries a file that fits in what is left of `MEDIA_EMBED_BYTES`: its bytes are copied out of the disk
// then, and its base64 made piece by piece, so saving does not read it again. A larger one stays as the file on the disk
// and is linked. A project file's own media come back here too (`placeMedia`).

import { mediaIdOfBlob, registerMedia, type MediaItem, type MediaKind } from '../core/media';
import { VIDEO_LIMITS } from '../data/video';
import { bytesToBase64 } from './base64';
import { soundStartOf } from './media-start';
import { mediaTypeOf } from './media-types';
import { SOUND_RATE } from './sound-encode';

/** Why a file was not taken: FORMAT, the browser does not decode it; EMPTY; TOO_LONG, more sound than can be held. */
export class MediaError extends Error {
  constructor(
    readonly code: 'FORMAT' | 'EMPTY' | 'TOO_LONG',
    message: string,
  ) {
    super(message);
    this.name = 'MediaError';
  }
}

const THUMB_WIDTH = 160;

/** A small JPEG of a picture, as a data URL; '' when it cannot be made. */
function thumbOf(picture: CanvasImageSource, w: number, h: number): string {
  try {
    const c = document.createElement('canvas');
    c.width = Math.min(THUMB_WIDTH, w);
    c.height = Math.max(1, Math.round((h * c.width) / w));
    c.getContext('2d')!.drawImage(picture, 0, 0, c.width, c.height);
    return c.toDataURL('image/jpeg', 0.7);
  } catch {
    return '';
  }
}

/** Whether `event` came before `ms` were up (false: it did not, or the element has an error). */
function heard(el: HTMLMediaElement, event: string, ms: number, ready: () => boolean = () => false): Promise<boolean> {
  if (ready()) return Promise.resolve(true);
  return new Promise((resolve) => {
    const done = (ok: boolean) => {
      clearTimeout(timer);
      el.removeEventListener(event, yes);
      el.removeEventListener('error', no);
      resolve(ok);
    };
    const yes = () => done(true);
    const no = () => done(false);
    const timer = setTimeout(() => done(false), ms);
    el.addEventListener(event, yes);
    el.addEventListener('error', no);
  });
}

const RATES = [24000 / 1001, 24, 25, 30000 / 1001, 30, 48, 50, 60000 / 1001, 60, 90, 120];

/** The rate in the times at which frames were shown: the usual one nearest to their steps, or the steps' own. */
export function rateOf(times: readonly number[]): number {
  const steps = times.slice(1).map((t, i) => t - times[i]).filter((d) => d > 1e-4);
  if (steps.length < 3) return 0;
  const sorted = [...steps].sort((a, b) => a - b);
  const median = sorted[sorted.length >> 1];
  // Containers that keep whole milliseconds (WebM) step by 33 and 34: the mean of the steps near the median is the rate.
  const near = steps.filter((d) => Math.abs(d - median) < median * 0.1);
  const fps = near.length / near.reduce((a, d) => a + d, 0);
  const usual = [...RATES, Math.round(fps)].reduce((a, r) => (Math.abs(r - fps) < Math.abs(a - fps) ? r : a));
  return Math.round((Math.abs(usual - fps) < fps * 0.005 ? usual : fps) * 1000) / 1000;
}

/** Plays a few frames without sound and times them; 0 where the browser does not say when a frame is. */
async function measureRate(el: HTMLVideoElement): Promise<number> {
  type Rvfc = HTMLVideoElement & { requestVideoFrameCallback?(fn: (now: number, meta: { mediaTime: number }) => void): number };
  const v = el as Rvfc;
  if (typeof v.requestVideoFrameCallback !== 'function') return 0;
  const times: number[] = [];
  el.currentTime = 0;
  await new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, 2500);
    const each = (_now: number, meta: { mediaTime: number }) => {
      times.push(meta.mediaTime);
      if (times.length >= 24 || el.ended) {
        clearTimeout(timer);
        resolve();
      } else v.requestVideoFrameCallback!(each);
    };
    v.requestVideoFrameCallback!(each);
    el.addEventListener('ended', () => resolve(), { once: true });
    el.play().catch(() => resolve());
  });
  el.pause();
  return rateOf(times);
}

/** The sound of a file as samples at the rate the edit is mixed at; null when there is none this browser decodes. */
export async function decodeSound(file: Blob): Promise<AudioBuffer | null> {
  if (typeof OfflineAudioContext !== 'function') return null;
  try {
    const sound = await new OfflineAudioContext(2, 1, SOUND_RATE).decodeAudioData(await file.arrayBuffer());
    return sound.length > 0 ? sound : null;
  } catch {
    return null;
  }
}

interface Probe {
  kind: MediaKind;
  width: number;
  height: number;
  seconds: number;
  fps: number;
  thumb: string;
}

async function probeVideo(file: Blob): Promise<Probe | null> {
  const el = document.createElement('video');
  el.muted = true;
  el.playsInline = true;
  el.preload = 'auto';
  const url = URL.createObjectURL(file);
  try {
    el.src = url;
    if (!(await heard(el, 'loadeddata', 20000, () => el.readyState >= 2)) || el.videoWidth === 0) return null;
    // A recording without its length (a recorder that never wrote it) says it when it is sought to its end.
    if (!Number.isFinite(el.duration)) {
      el.currentTime = 1e7;
      await heard(el, 'seeked', 10000);
      if (!Number.isFinite(el.duration)) return null;
    }
    const seconds = el.duration;
    const fps = await measureRate(el);
    el.currentTime = Math.min(1, seconds / 2);
    await heard(el, 'seeked', 5000);
    return { kind: 'VIDEO', width: el.videoWidth, height: el.videoHeight, seconds, fps, thumb: thumbOf(el, el.videoWidth, el.videoHeight) };
  } finally {
    el.removeAttribute('src');
    el.load();
    URL.revokeObjectURL(url);
  }
}

async function probeImage(file: Blob): Promise<Probe | null> {
  try {
    const bitmap = await createImageBitmap(file);
    const out: Probe = { kind: 'IMAGE', width: bitmap.width, height: bitmap.height, seconds: 0, fps: 0, thumb: thumbOf(bitmap, bitmap.width, bitmap.height) };
    bitmap.close();
    return out;
  } catch {
    return null;
  }
}

/** The base64 of a Blob, as a Blob, made 3 MB at a time (the interface goes on between pieces). */
export async function base64Blob(file: Blob): Promise<Blob> {
  const STEP = 3 * 1024 * 1024;
  const parts: string[] = [];
  for (let at = 0; at < file.size; at += STEP) parts.push(bytesToBase64(new Uint8Array(await file.slice(at, at + STEP).arrayBuffer())));
  return new Blob(parts, { type: 'text/plain' });
}

/** Puts a file in the registry: copied and encoded for the project file when it is `embedded`, as it is otherwise. */
async function keep(id: string, file: Blob, type: string, embedded: boolean): Promise<void> {
  if (embedded) {
    const own = new Blob([await file.arrayBuffer()], { type });
    registerMedia(id, { file: own, base64: await base64Blob(own) });
  } else registerMedia(id, { file: file.slice(0, file.size, type), base64: null });
}

/** Reads a file from outside and registers it; `room`: what the project file still has for media, bytes. */
export async function readMedia(file: File, room: number): Promise<{ item: MediaItem; sound: AudioBuffer | null }> {
  if (file.size === 0) throw new MediaError('EMPTY', `${file.name} is empty`);
  const type = mediaTypeOf(file.name) || file.type;
  const typed = file.slice(0, file.size, type);
  const image = type.startsWith('image/');
  let probe = image ? await probeImage(typed) : type.startsWith('audio/') ? null : await probeVideo(typed);
  let sound: AudioBuffer | null = null;
  if (!image && !(probe && probe.seconds > VIDEO_LIMITS.maxSoundSeconds)) sound = await decodeSound(typed);
  const soundStart = sound ? await soundStartOf(file) : 0;
  if (!probe && sound) probe = { kind: 'AUDIO', width: 0, height: 0, seconds: sound.duration + Math.max(0, soundStart), fps: 0, thumb: '' };
  if (!probe) throw new MediaError('FORMAT', `the browser does not decode ${file.name}`);
  if (probe.kind === 'AUDIO' && probe.seconds > VIDEO_LIMITS.maxSoundSeconds) throw new MediaError('TOO_LONG', `${file.name} lasts ${probe.seconds} s`);
  const id = await mediaIdOfBlob(file);
  const embedded = file.size <= room;
  await keep(id, file, type, embedded);
  return { item: { id, name: file.name, bytes: file.size, sound: sound !== null, soundStart, embedded, ...probe }, sound };
}

/** The file of an item that is not here: registered when its content is the item's. */
export async function locateMedia(item: MediaItem, file: File): Promise<boolean> {
  if (file.size !== item.bytes || (await mediaIdOfBlob(file)) !== item.id) return false;
  await keep(item.id, file, mediaTypeOf(item.name) || file.type, item.embedded);
  return true;
}
