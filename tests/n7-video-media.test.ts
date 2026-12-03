// Phase N7 without the browser (the walk with real files and codecs is tools/video-media-check.mjs): media from outside and
// sound in the Video workspace. What a file is called by; what sounds and when, with its gain; the edits as undo steps; the
// project file with its media, without them and from before them; the sound tracks our writers make, read back by separate
// readers; the encoder's delay, with fake encoders that have one; when a file's sound begins; the commands.

import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { audioSeconds, embeddedBytes, freeTrack, getMedia, MEDIA_EMBED_BYTES, mediaIdOf, mediaIdOfBlob, registerMedia, retainMedia, sanitizeAudioClip, sanitizeMedia, splitAudioClip, type AudioClip, type MediaItem } from '../src/core/media';
import type { ResultMeta } from '../src/core/results';
import { createInitialState, createStore, reduce, type ProjectState } from '../src/core/store';
import { clipFromSource, editSeconds, type VideoState } from '../src/core/video-edit';
import { audibleEnd, shownTracks, soundGainAt, soundPlan, timelineSeconds } from '../src/core/video-sound';
import { VIDEO_LIMITS } from '../src/data/video';
import { bytesToBase64 } from '../src/io/base64';
import { rateOf } from '../src/io/media';
import { soundStartOf } from '../src/io/media-start';
import { mediaTypeOf } from '../src/io/media-types';
import { muxMp4 } from '../src/io/mp4';
import { loadProject, readProjectFile, serializeProject } from '../src/io/project';
import { encodeSound, measureDelay, probeSound, SOUND_RATE, type SoundChunkLike, type SoundConfig, type SoundEnv } from '../src/io/sound-encode';
import { frameTiming } from '../src/io/video';
import type { EncodedVideoFrame, SoundTrack } from '../src/io/video-track';
import { EBML_ID, muxWebm, vint } from '../src/io/webm';
import type { AppServices, MediaPort } from '../src/ui/ports';
import type { Ctx } from '../src/ui/reactive';
import { createUiStore } from '../src/ui/ui-state';
import * as video from '../src/ui/video';
import { exportSound } from '../src/ui/video-export';
import { playAhead, trimmedRate } from '../src/ui/video-player';
import { peaksOf, PEAKS_PER_S } from '../src/ui/video-sound';
import { child, findBox, floatOf, readEbml, readMp4, textOf, u32At, uintOf } from './video-readers';

const ID = (n: number): string => `media:${String(n).padStart(16, '0')}`;
const movie = (n: number, extra: Partial<MediaItem> = {}): MediaItem => ({ id: ID(n), name: `m${n}.mp4`, kind: 'VIDEO', bytes: 1000, width: 1920, height: 1080, seconds: 4, fps: 25, sound: true, soundStart: 0, embedded: true, thumb: '', ...extra });
const tune = (n: number, seconds = 10): MediaItem => movie(n, { name: `s${n}.mp3`, kind: 'AUDIO', width: 0, height: 0, fps: 0, seconds });
const audio = (extra: Partial<AudioClip> = {}): Omit<AudioClip, 'id'> => ({ source: ID(9), name: 's', sourceSeconds: 10, track: 0, start: 0, in: 0, out: 10, volume: 1, fadeIn: 0, fadeOut: 0, muted: false, ...extra });
const v = (s: ProjectState): VideoState => s.video;
const withClips = (...items: MediaItem[]): ProjectState => items.reduce((s, m) => reduce(reduce(s, { type: 'video/addMedia', media: m }), { type: 'video/add', clip: clipFromSource(m) }), createInitialState());

describe('a file from outside', () => {
  it('is called by its content: its size and pieces of it from the first byte to the last, all of it when small', async () => {
    const small = new Uint8Array(1000).fill(3);
    const id = await mediaIdOfBlob(new Blob([small]));
    expect(id).toMatch(/^media:[0-9a-f]{16}$/);
    expect(await mediaIdOfBlob(new Blob([small]))).toBe(id);
    const other = small.slice();
    other[999] = 4;
    expect(await mediaIdOfBlob(new Blob([other]))).not.toBe(id);
    // A file of 5 GB: named from a megabyte of it, its ends included.
    const asked: [number, number][] = [];
    await mediaIdOf(5e9, async (from, to) => {
      asked.push([from, to]);
      return new Uint8Array(to - from);
    });
    expect(asked).toHaveLength(16);
    expect(asked[0][0]).toBe(0);
    expect(asked[15][1]).toBe(5e9);
    expect(asked.reduce((n, [a, b]) => n + b - a, 0)).toBe(1024 * 1024);
    // The size counts on its own: two files whose pieces are alike are two files.
    const blank = async (from: number, to: number) => new Uint8Array(to - from);
    expect(await mediaIdOf(5e9, blank)).not.toBe(await mediaIdOf(5e9 + 1, blank));
  });

  it('keeps in the state what is true of it, or is not taken', () => {
    expect(sanitizeMedia(movie(1))).toEqual(movie(1));
    expect(sanitizeMedia({ ...movie(1), id: 'clipA' })).toBeNull();
    expect(sanitizeMedia({ ...movie(1), seconds: 0 })).toBeNull();
    expect(sanitizeMedia({ ...movie(1), kind: 'TEXT' })).toBeNull();
    expect(sanitizeMedia({ ...tune(2), sound: false, width: 50, fps: 3 })).toEqual(tune(2));
    expect(sanitizeMedia({ ...movie(3), kind: 'IMAGE' })).toMatchObject({ seconds: 0, fps: 0, sound: false });
    // A picture that is not one (a file edited by hand) is none: it goes into an <img>.
    expect(sanitizeMedia({ ...movie(1), thumb: 'javascript:alert(1)' })?.thumb).toBe('');
    expect(sanitizeMedia({ ...movie(1), thumb: 'data:image/jpeg;base64,AAAA' })?.thumb).toBe('data:image/jpeg;base64,AAAA');
    expect(embeddedBytes([movie(1), movie(2, { embedded: false }), movie(3, { bytes: 5 })])).toBe(1005);
    expect([mediaTypeOf('a.MP4'), mediaTypeOf('b.weird'), mediaTypeOf('c.m4a')]).toEqual(['video/mp4', '', 'audio/mp4']);
  });

  it('its rate is the usual one nearest to the times of its frames', () => {
    const times = (fps: number, ms = false, n = 24) => Array.from({ length: n }, (_, i) => (ms ? Math.round((i * 1000) / fps) / 1000 : i / fps));
    expect(rateOf(times(30))).toBe(30);
    expect(rateOf(times(30, true))).toBe(30);
    expect(rateOf(times(30000 / 1001))).toBe(29.97);
    expect(rateOf(times(24000 / 1001))).toBe(23.976);
    expect(rateOf(times(60, true))).toBe(60);
    expect(rateOf(times(12.5))).toBe(12.5);
    // Two frames the page did not see leave the rate as it is; too few to know: none is made up.
    expect(rateOf(times(25).filter((_, i) => i !== 5 && i !== 11))).toBe(25);
    expect(rateOf(times(25, false, 3))).toBe(0);
  });
});

describe('what sounds, and when', () => {
  it('a clip’s sound goes with its picture: its part, its speed, its volume, its transitions and the ending', () => {
    let s = withClips(movie(1), movie(2), movie(3));
    const [a, b, c] = v(s).clips.map((k) => k.id);
    s = reduce(s, { type: 'video/set', id: a, patch: { in: 1 } });
    s = reduce(s, { type: 'video/set', id: b, patch: { speed: 2, transition: { kind: 'DISSOLVE', duration: 0.5 }, sound: { muted: false, volume: 0.5 } } });
    s = reduce(s, { type: 'video/set', id: c, patch: { transition: { kind: 'DIP_BLACK', duration: 1 } } });
    s = reduce(s, { type: 'video/output', patch: { ending: { kind: 'DIP_BLACK', duration: 2 } } });
    // 3 s, 2 s at double speed over the last half second of it, 4 s.
    const plan = soundPlan(v(s));
    expect(plan.map((p) => [p.id, p.at, p.duration, p.offset, p.rate])).toEqual([[a, 0, 3, 1, 1], [b, 2.5, 2, 0, 2], [c, 4.5, 4, 0, 1]]);
    // The dissolve: one goes down as the other comes up. The dip: half of it each. The ending.
    expect(plan[0].gain).toEqual([[0, 1], [2.5, 1], [3, 0]]);
    expect(plan[1].gain).toEqual([[2.5, 0], [3, 0.5], [4, 0.5], [4.5, 0]]);
    expect(plan[2].gain).toEqual([[4.5, 0], [5, 1], [6.5, 1], [8.5, 0]]);
    expect(soundGainAt(plan[0], 2.75)).toBeCloseTo(0.5, 9);
    expect(soundGainAt(plan[0], 3.01)).toBe(0);
    // Muted, at no volume, backwards, or without sound: nothing.
    for (const patch of [{ sound: { muted: true, volume: 1 } }, { sound: { muted: false, volume: 0 } }, { reverse: true }]) expect(soundPlan(v(reduce(s, { type: 'video/set', id: a, patch }))).map((p) => p.id)).toEqual([b, c]);
    expect(soundPlan(v(withClips(movie(1, { sound: false }))))).toEqual([]);
  });

  it('a sound under the picture has fades of its own and is cut at the end of the video, where its fade out ends', () => {
    let s = withClips(movie(1, { sound: false }));
    s = reduce(s, { type: 'video/addMedia', media: tune(9) });
    s = reduce(s, { type: 'video/addAudio', clip: audio({ start: 1, in: 2, volume: 2, fadeIn: 1, fadeOut: 0.5 }) });
    expect(soundPlan(v(s))).toEqual([{ id: 's1', source: ID(9), at: 1, duration: 3, offset: 2, rate: 1, gain: [[1, 0], [2, 2], [3.5, 2], [4, 0]] }]);
    expect(audibleEnd(v(s).audio[0], 4)).toBe(4);
    // The video lasts what its clips last; the track shows the sound whole.
    expect([editSeconds(v(s)), timelineSeconds(v(s))]).toEqual([4, 9]);
    // Fades that do not leave a middle meet where they cross.
    const met = soundPlan(v(reduce(s, { type: 'video/setAudio', id: 's1', patch: { fadeIn: 3, fadeOut: 3, volume: 1 } })))[0].gain;
    expect(met).toEqual([[1, 0], [2.5, 0.5], [4, 0]]);
    // Past the end, muted, or on a muted track: nothing.
    expect(soundPlan(v(reduce(s, { type: 'video/setAudio', id: 's1', patch: { start: 4 } })))).toEqual([]);
    expect(soundPlan(v(reduce(s, { type: 'video/setAudio', id: 's1', patch: { muted: true } })))).toEqual([]);
    expect(soundPlan(v(reduce(s, { type: 'video/muteTrack', track: 0, muted: true })))).toEqual([]);
    expect(soundPlan(v(reduce(s, { type: 'video/muteTrack', track: 1, muted: true })))).toHaveLength(1);
  });

  it('a sound track that begins after its picture comes in where its file has it', () => {
    let s = withClips(movie(1, { soundStart: 0.5 }));
    // From the start: half a second of nothing, then the sound from its first sample; its gain from there on.
    expect(soundPlan(v(s))[0]).toMatchObject({ at: 0.5, duration: 3.5, offset: 0 });
    s = reduce(s, { type: 'video/set', id: 'v1', patch: { transition: { kind: 'DISSOLVE', duration: 1 } } });
    expect(soundPlan(v(s))[0].gain).toEqual([[0.5, 0.5], [1, 1], [4, 1]]);
    // From second 2 of the file: a second and a half into the samples.
    expect(soundPlan(v(reduce(s, { type: 'video/set', id: 'v1', patch: { in: 2 } })))[0]).toMatchObject({ at: 0, duration: 2, offset: 1.5 });
    // At double speed the half second lasts a quarter.
    expect(soundPlan(v(reduce(s, { type: 'video/set', id: 'v1', patch: { speed: 2 } })))[0]).toMatchObject({ at: 0.25, duration: 1.75, offset: 0 });
  });

  it('peaks for the waveform, a hundred a second, of every channel', () => {
    const l = new Float32Array(4800);
    const r = new Float32Array(4800);
    l[100] = 0.25;
    r[480] = -0.75;
    const p = peaksOf([l, r], 48000);
    expect(p).toHaveLength(4800 / (48000 / PEAKS_PER_S));
    expect([p[0], p[1], p[2]]).toEqual([0.25, 0.75, 0]);
  });
});

describe('the edits', () => {
  it('a file goes into the footage once, and out with what was cut from it', () => {
    let s = withClips(movie(1));
    expect(reduce(s, { type: 'video/addMedia', media: movie(1, { name: 'again' }) })).toBe(s);
    s = reduce(s, { type: 'video/addMedia', media: tune(9) });
    s = reduce(s, { type: 'video/addAudio', clip: audio() });
    s = reduce(s, { type: 'video/addAudio', clip: audio({ source: ID(1), sourceSeconds: 4, out: 4 }) });
    const gone = reduce(s, { type: 'video/removeMedia', id: ID(1) });
    expect([v(gone).media.map((m) => m.id), v(gone).clips, v(gone).audio.map((a) => a.source)]).toEqual([[ID(9)], [], [ID(9)]]);
    expect(reduce(s, { type: 'video/removeMedia', id: ID(5) })).toBe(s);
  });

  it('a clip of a source with sound keeps it; a still and a silent one have none; a large first clip gives 3840 at most', () => {
    const s = withClips(movie(1, { width: 6000, height: 4000 }), movie(2, { sound: false }), movie(3, { kind: 'IMAGE', seconds: 0, fps: 0 }));
    expect(v(s).clips.map((c) => c.sound)).toEqual([{ muted: false, volume: 1 }, undefined, undefined]);
    expect([v(s).width, v(s).height, v(s).fps]).toEqual([3840, 2560, 25]);
    // A result of the project is taken at its own size, as before.
    const own = reduce(createInitialState(), { type: 'video/add', clip: clipFromSource({ id: 'r1', name: 'r', width: 6000, height: 4000, seconds: 0, fps: 0 }) });
    expect([v(own).width, v(own).height]).toEqual([6000, 4000]);
  });

  it('sounds: within their source and their limits, on the first track with room, cut in two, muted by the track', () => {
    expect(sanitizeAudioClip({ ...audio(), id: 's1', in: -2, out: 99, volume: 9, fadeIn: 999, track: 77, start: -4 })).toMatchObject({ in: 0, out: 10, volume: VIDEO_LIMITS.volume.max, fadeIn: VIDEO_LIMITS.maxFade, track: VIDEO_LIMITS.audioTracks - 1, start: 0 });
    expect(sanitizeAudioClip({ ...audio(), id: 's1', in: 9.99 })).toMatchObject({ in: 9.9, out: 10 });
    expect(sanitizeAudioClip({ ...audio(), id: 's1', sourceSeconds: 0 })).toBeNull();
    const placed = [{ ...audio({ out: 5 }), id: 's1' }, { ...audio({ out: 5, track: 1, start: 3 }), id: 's2' }];
    expect([freeTrack(placed, 5, 8), freeTrack(placed, 4, 8), freeTrack(placed, 0, 3), freeTrack([], 0, 9)]).toEqual([0, 2, 1, 0]);
    expect([shownTracks([]), shownTracks(placed), shownTracks([{ ...placed[0], track: 3 }])]).toEqual([1, 3, 4]);
    const [x, y] = splitAudioClip({ ...audio({ start: 1, in: 2, out: 8, fadeIn: 1, fadeOut: 2 }), id: 's1' }, 2.5)!;
    expect([x.start, x.in, x.out, x.fadeIn, x.fadeOut, y.start, y.in, y.out, y.fadeIn, y.fadeOut]).toEqual([1, 2, 4.5, 1, 0, 3.5, 4.5, 8, 0, 2]);
    expect(splitAudioClip({ ...audio(), id: 's1' }, 0.05)).toBeNull();
    let s = reduce(createInitialState(), { type: 'video/addAudio', clip: audio() });
    s = reduce(s, { type: 'video/splitAudio', id: 's1', at: 4 });
    expect(v(s).audio.map((a) => [a.id, a.start, audioSeconds(a)])).toEqual([['s1', 0, 4], ['s2', 4, 6]]);
    s = reduce(s, { type: 'video/muteTrack', track: 2, muted: true });
    s = reduce(s, { type: 'video/muteTrack', track: 0, muted: true });
    expect(v(s).mutedTracks).toEqual([0, 2]);
    expect(reduce(s, { type: 'video/muteTrack', track: 0, muted: true })).toBe(s);
    expect(v(reduce(s, { type: 'video/muteTrack', track: 2, muted: false })).mutedTracks).toEqual([0]);
    expect(reduce(s, { type: 'video/muteTrack', track: 9, muted: true })).toBe(s);
    // The source of a sound is what it was made from.
    expect(v(reduce(s, { type: 'video/setAudio', id: 's1', patch: { source: 'x', volume: 0.5 } as never })).audio[0]).toMatchObject({ source: ID(9), volume: 0.5 });
  });
});

describe('the project file', () => {
  const bytes = Uint8Array.from({ length: 5000 }, (_, i) => (i * 7) & 255);
  const put = async (embedded = true, data = bytes): Promise<MediaItem> => {
    const file = new Blob([data as Uint8Array<ArrayBuffer>], { type: 'video/mp4' });
    const id = await mediaIdOfBlob(file);
    registerMedia(id, { file, base64: embedded ? new Blob([bytesToBase64(data)]) : null });
    return movie(1, { id, bytes: data.length, embedded });
  };

  it('carries the files that fit, byte for byte, and gives them back under their ids', async () => {
    const item = await put();
    const s = withClips(item);
    const blob = serializeProject(s);
    const body = JSON.parse(await blob.text());
    expect(body.schema).toBe(2);
    expect(body.media).toEqual([{ id: item.id, file: bytesToBase64(bytes) }]);
    retainMedia([]);
    expect(getMedia(item.id)).toBeUndefined();
    const back = await readProjectFile(blob);
    expect(back.ok && back.warnings).toEqual([]);
    expect(back.ok && back.state.video).toEqual(s.video);
    expect(new Uint8Array(await getMedia(item.id)!.file.arrayBuffer())).toEqual(bytes);
    expect(getMedia(item.id)!.file.type).toBe('video/mp4');
    // Saved again, the same bytes: nothing is read or encoded anew.
    expect(await serializeProject(back.ok ? back.state : s).text()).toBe(await blob.text());
  });

  it('a linked file is not in it; one missing, or another than its id says, keeps its place and is reported', async () => {
    const linked = await put(false);
    const text = await serializeProject(withClips(linked)).text();
    expect(JSON.parse(text).media).toBeUndefined();
    retainMedia([]);
    const lost = await readProjectFile(new Blob([text]));
    expect(lost.ok && lost.warnings).toEqual([{ code: 'MISSING_MEDIA', count: 1 }]);
    expect(lost.ok && lost.state.video.clips).toHaveLength(1);
    // Mutation checked: without the check of the content, the wrong bytes come in as the file.
    const item = await put();
    const body = JSON.parse(await serializeProject(withClips(item)).text());
    body.media[0].file = bytesToBase64(bytes.slice(1));
    retainMedia([]);
    const wrong = await readProjectFile(new Blob([JSON.stringify(body)]));
    expect(wrong.ok && wrong.warnings).toEqual([{ code: 'MISSING_MEDIA', count: 1 }]);
    expect(getMedia(item.id)).toBeUndefined();
    body.media = 'x';
    expect((await readProjectFile(new Blob([JSON.stringify(body)]))).ok).toBe(true);
  });

  it('a project of before opens as it did, and one without media writes no block for them', async () => {
    const s = reduce(createInitialState(), { type: 'video/add', clip: clipFromSource({ id: 'r1', name: 'r.mp4', width: 640, height: 360, seconds: 2, fps: 24 }) });
    const body = JSON.parse(await serializeProject(s).text());
    expect('media' in body).toBe(false);
    for (const k of ['media', 'audio', 'mutedTracks']) delete body.state.video[k];
    const back = loadProject(JSON.stringify(body)).state;
    expect(back.video).toEqual(s.video);
    expect('sound' in back.video.clips[0]).toBe(false);
    expect(soundPlan(back.video)).toEqual([]);
  });
});

// ------------------------------------------------------------------ the writers

const frames = (n: number, fps: number): EncodedVideoFrame[] => Array.from({ length: n }, (_, i) => ({ data: Uint8Array.from([1, i, 2, i]), ...frameTiming(i, fps), key: i % (2 * fps) === 0 }));
const packets = (n: number, samples: number) => Array.from({ length: n }, (_, i) => ({ data: Uint8Array.from({ length: 3 + (i % 5) }, () => 100 + (i % 100)), samples }));

describe('the sound track of a video', () => {
  it('WebM: an Opus track with its header, its delay and its pre-roll; its packets among the frames, in order', () => {
    const head = Uint8Array.from([79, 112, 117, 115, 72, 101, 97, 100, 1, 2, 56, 1, 128, 187, 0, 0, 0, 0, 0]);
    const sound: SoundTrack = { codec: 'OPUS', sampleRate: 48000, channels: 2, description: head, delay: 312, samples: 5 * 48000, packets: packets(251, 960) };
    const file = muxWebm({ codec: 'VP9', width: 64, height: 36, fps: 10 }, frames(50, 10), sound);
    const segment = readEbml(file)[1];
    expect(segment.dataOffset + segment.size).toBe(file.length);
    const tracks = child(segment, EBML_ID.Tracks)!.children;
    expect(tracks).toHaveLength(2);
    const t = tracks[1];
    expect([uintOf(child(t, EBML_ID.TrackNumber)!.data), uintOf(child(t, EBML_ID.TrackType)!.data), textOf(child(t, EBML_ID.CodecID)!.data)]).toEqual([2, 2, 'A_OPUS']);
    expect([...child(t, EBML_ID.CodecPrivate)!.data]).toEqual([...head]);
    expect([uintOf(child(t, EBML_ID.CodecDelay)!.data), uintOf(child(t, EBML_ID.SeekPreRoll)!.data)]).toEqual([6_500_000, 80_000_000]);
    expect([floatOf(child(child(t, EBML_ID.Audio)!, EBML_ID.SamplingFrequency)!.data), uintOf(child(child(t, EBML_ID.Audio)!, EBML_ID.Channels)!.data)]).toEqual([48000, 2]);
    const clusters = segment.children.filter((c) => c.id === EBML_ID.Cluster);
    expect(clusters.map((c) => uintOf(child(c, EBML_ID.Timestamp)!.data))).toEqual([0, 2000, 4000]);
    const blocks = clusters.flatMap((c) => c.children.filter((b) => b.id === EBML_ID.SimpleBlock).map((b) => ({ track: b.data[0] & 0x7f, t: uintOf(child(c, EBML_ID.Timestamp)!.data) + ((b.data[1] << 8) | b.data[2]), key: (b.data[3] & 0x80) !== 0, first: b === c.children[1], data: b.data.subarray(4) })));
    // A player seeks to a cluster: each begins with its key frame.
    expect(blocks.filter((b) => b.first).map((b) => [b.track, b.key])).toEqual([[1, true], [1, true], [1, true]]);
    expect(blocks.map((b) => b.t)).toEqual([...blocks].sort((a, b) => a.t - b.t).map((b) => b.t));
    const heard = blocks.filter((b) => b.track === 2);
    expect(heard.map((b) => b.t)).toEqual(Array.from({ length: 251 }, (_, i) => i * 20));
    expect(heard.every((b, i) => b.key && b.data[0] === 100 + (i % 100))).toBe(true);
    expect(blocks.filter((b) => b.track === 1).map((b) => b.data[1])).toEqual([...Array(50).keys()]);
    expect(() => muxWebm({ codec: 'VP9', width: 64, height: 36, fps: 10 }, frames(2, 10), { ...sound, codec: 'AAC' })).toThrow(/Opus/);
  });

  it('MP4: an AAC track with its esds, the edit that leaves the delay out, and every packet where its chunk says', () => {
    const track = { codec: 'H264' as const, width: 64, height: 36, fps: 10, description: Uint8Array.from([1, 2, 3]) };
    const fr = frames(50, 10);
    // 5 s at 48 kHz after a delay of 1024 samples: 236 packets of 1024.
    const sound: SoundTrack = { codec: 'AAC', sampleRate: 48000, channels: 2, description: Uint8Array.from([17, 144]), delay: 1024, samples: 5 * 48000, packets: packets(236, 1024) };
    const file = muxMp4(track, fr, sound);
    const top = readMp4(file);
    const traks = findBox(top, 'moov')!.children.filter((b) => b.type === 'trak');
    expect(traks).toHaveLength(2);
    expect(u32At(findBox(top, 'moov/mvhd')!.data, 96)).toBe(3);
    const inside = (path: string) => findBox(traks[1].children, path)!;
    expect(String.fromCharCode(...inside('mdia/hdlr').data.subarray(8, 12))).toBe('soun');
    expect([u32At(inside('mdia/mdhd').data, 12), u32At(inside('mdia/mdhd').data, 16)]).toEqual([48000, 236 * 1024]);
    const elst = inside('edts/elst').data;
    expect([u32At(elst, 4), u32At(elst, 8), u32At(elst, 12), u32At(elst, 16)]).toEqual([1, 5000, 1024, 0x10000]);
    const entry = inside('mdia/minf/stbl/stsd/mp4a');
    expect([(entry.data[16] << 8) | entry.data[17], u32At(entry.data, 24) / 65536]).toEqual([2, 48000]);
    const esds = findBox(entry.children, 'esds')!.data;
    // The descriptors: 3 (the stream), 4 (AAC, an audio stream), 5 with the AudioSpecificConfig, 6.
    const at5 = 4 + 5 + 3 + 5 + 13;
    expect([esds[4], esds[12], esds[17], esds[18], esds[at5], esds[at5 + 4], esds[at5 + 5], esds[at5 + 6], esds[at5 + 7], esds[esds.length - 1]]).toEqual([3, 4, 0x40, 0x15, 5, 2, 17, 144, 6, 2]);
    expect([esds[8], esds[16]]).toEqual([esds.length - 9, esds.length - 17 - 6]);
    // Every sample of both tracks, by its tables: the chunk it is in, where that is, its size.
    const samplesOf = (trak: (typeof traks)[number]) => {
      const t = (n: string) => findBox(trak.children, `mdia/minf/stbl/${n}`)!.data;
      const sizes = Array.from({ length: u32At(t('stsz'), 8) }, (_, i) => u32At(t('stsz'), 12 + 4 * i));
      const offsets = Array.from({ length: u32At(t('stco'), 4) }, (_, i) => u32At(t('stco'), 8 + 4 * i));
      const runs = Array.from({ length: u32At(t('stsc'), 4) }, (_, i) => [u32At(t('stsc'), 8 + 12 * i), u32At(t('stsc'), 12 + 12 * i)]);
      const out: Uint8Array[] = [];
      offsets.forEach((o, chunk) => {
        const n = runs.filter(([first]) => first <= chunk + 1).pop()![1];
        let at = o;
        for (let i = 0; i < n; i++) {
          const size = sizes[out.length];
          out.push(file.subarray(at, at + size));
          at += size;
        }
      });
      return { out, offsets, total: sizes.length };
    };
    const pics = samplesOf(traks[0]);
    const heard = samplesOf(traks[1]);
    expect([pics.out.length, pics.total, heard.out.length, heard.total]).toEqual([50, 50, 236, 236]);
    expect(pics.out.map((d) => [...d])).toEqual(fr.map((f) => [...f.data]));
    expect(heard.out.map((d) => [...d])).toEqual(sound.packets.map((p) => [...p.data]));
    // A second of each in turns: a player reads forwards.
    expect(pics.offsets).toHaveLength(5);
    const order = [...pics.offsets.map((o) => ['v', o] as const), ...heard.offsets.map((o) => ['a', o] as const)].sort((a, b) => a[1] - b[1]).map(([k]) => k).join('');
    expect(order).toBe('vavavavavaa'.slice(0, pics.offsets.length + heard.offsets.length));
    expect(() => muxMp4(track, fr, { ...sound, codec: 'OPUS' })).toThrow(/AAC/);
  });
});

const ffmpeg = (args: string[]) => spawnSync('ffmpeg', ['-v', 'error', '-y', ...args], { timeout: 60000 });

describe.skipIf(ffmpeg(['-version']).status !== 0)('real AAC in our MP4 (ffmpeg here)', () => {
  it('a click at 1 s of a sound whose encoder put 1024 samples first is at 1 s when ffmpeg plays it', () => {
    const dir = mkdtempSync(join(tmpdir(), 'rp-aac-'));
    try {
      const pcm = new Float32Array(2 * SOUND_RATE);
      for (let i = 0; i < 2048; i++) pcm[SOUND_RATE + i] = 0.6 * Math.sin((2 * Math.PI * (400 + (i * 1600) / 2048) * i) / SOUND_RATE);
      writeFileSync(join(dir, 'in.f32'), new Uint8Array(pcm.buffer));
      // ffmpeg's own AAC encoder puts 1024 samples before the sound and says nothing of it in ADTS.
      expect(ffmpeg(['-f', 'f32le', '-ar', String(SOUND_RATE), '-ac', '1', '-i', join(dir, 'in.f32'), '-c:a', 'aac', '-b:a', '128k', join(dir, 'in.aac')]).status).toBe(0);
      const adts = new Uint8Array(readFileSync(join(dir, 'in.aac')));
      const coded: { data: Uint8Array; samples: number }[] = [];
      for (let at = 0; at + 7 <= adts.length; ) {
        const size = ((adts[at + 3] & 3) << 11) | (adts[at + 4] << 3) | (adts[at + 5] >> 5);
        coded.push({ data: adts.subarray(at + (adts[at + 1] & 1 ? 7 : 9), at + size), samples: 1024 });
        at += size;
      }
      // AAC LC, 48 kHz, one channel.
      const file = muxMp4({ codec: 'H264', width: 64, height: 36, fps: 10, description: Uint8Array.from([1, 66, 0, 30, 255, 225, 0, 0, 1, 0, 0]) }, frames(20, 10), { codec: 'AAC', sampleRate: SOUND_RATE, channels: 1, description: Uint8Array.from([0x11, 0x88]), delay: 1024, samples: pcm.length, packets: coded });
      writeFileSync(join(dir, 'out.mp4'), file);
      expect(ffmpeg(['-i', join(dir, 'out.mp4'), '-map', '0:a:0', '-f', 'f32le', join(dir, 'out.f32')]).status).toBe(0);
      const heard = new Float32Array(new Uint8Array(readFileSync(join(dir, 'out.f32'))).buffer);
      // To the sample, and as long as the sound is (ffmpeg plays the last packet to its end).
      expect(measureDelay(pcm, heard, SOUND_RATE, 2048)).toBe(0);
      expect(heard.length - pcm.length).toBeGreaterThanOrEqual(0);
      expect(heard.length - pcm.length).toBeLessThan(1024);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60000);
});

// ------------------------------------------------------------------ the encoder

/**
 * An encoder that puts `delay` samples before the sound, as real ones do, and a decoder that gives back what is in the
 * packets: a packet's bytes are its samples as floats. `description`: what its first packet says.
 */
function fakeSound(delay: number, description: Uint8Array, log: { configs: SoundConfig[]; times: number[] }, packet = 1024): SoundEnv {
  class Data {
    constructor(readonly init: { numberOfFrames: number; timestamp: number; data: Float32Array }) {}
    close(): void {}
  }
  class Encoder {
    static async isConfigSupported(c: SoundConfig) {
      return { supported: c.codec !== 'mp4a.40.2' || delay < 5000 };
    }
    encodeQueueSize = 0;
    state = 'unconfigured';
    private samples: number[] = new Array<number>(delay).fill(0);
    private sent = 0;
    private given = 0;
    constructor(private readonly init: { output: (c: SoundChunkLike, m?: { decoderConfig?: SoundConfig & { description?: AllowSharedBufferSource } }) => void }) {}
    configure(c: SoundConfig) {
      log.configs.push(c);
      this.state = 'configured';
    }
    encode(d: Data) {
      log.times.push(d.init.timestamp);
      this.given += d.init.numberOfFrames;
      for (let i = 0; i < d.init.numberOfFrames; i++) this.samples.push(d.init.data[i]);
      this.drain(packet);
    }
    private drain(least: number, most = Infinity) {
      for (let n = 0; n < most && this.samples.length >= least && this.samples.length > 0; n++) {
        const part = new Float32Array(packet);
        part.set(this.samples.splice(0, packet));
        const bytes = new Uint8Array(part.buffer);
        // Its own clock is wrong on purpose: the packets follow one another whatever it says.
        this.init.output(
          { type: 'key', timestamp: 777 + this.sent * 31, duration: Math.round((packet * 1e6) / SOUND_RATE), byteLength: bytes.length, copyTo: (dest) => (dest as Uint8Array).set(bytes) },
          this.sent === 0 ? { decoderConfig: { codec: 'x', sampleRate: SOUND_RATE, numberOfChannels: 2, description: description.slice().buffer } } : undefined,
        );
        this.sent++;
      }
    }
    /** As the real ones: the packets that hold as many samples as went in; what its delay pushed past them is lost. */
    async flush() {
      while (this.sent * packet < this.given && this.samples.length > 0) this.drain(1, 1);
    }
    close() {
      this.state = 'closed';
    }
  }
  class Chunk {
    constructor(readonly init: { data: Uint8Array }) {}
  }
  class Decoder {
    state = 'configured';
    constructor(private readonly init: { output: (d: { numberOfFrames: number; copyTo(x: Float32Array): void; close(): void }) => void }) {}
    configure() {}
    decode(c: Chunk) {
      const f = new Float32Array(c.init.data.slice().buffer);
      this.init.output({ numberOfFrames: f.length, copyTo: (x) => x.set(f), close() {} });
    }
    async flush() {}
    close() {
      this.state = 'closed';
    }
  }
  return { AudioEncoder: Encoder, AudioData: Data, AudioDecoder: Decoder, EncodedAudioChunk: Chunk } as unknown as SoundEnv;
}

const samplesIn = (t: SoundTrack): Float32Array => {
  const all = new Float32Array(t.packets.reduce((n, p) => n + p.samples, 0));
  let at = 0;
  for (const p of t.packets) {
    all.set(new Float32Array(p.data.slice().buffer), at);
    at += p.samples;
  }
  return all;
};

/** The first place two sounds differ; -1 when they are the same. */
const differs = (a: Float32Array, b: Float32Array): number => (a.length !== b.length ? 0 : a.findIndex((x, i) => x !== b[i]));

describe('the encoder', () => {
  const ramp = Float32Array.from({ length: 48000 }, (_, i) => ((i % 4001) / 4001) * 0.9 + 0.01);

  it('AAC: the samples this system’s encoder puts first are measured, and left out of the sound', async () => {
    for (const delay of [0, 1105, 2112]) {
      const log = { configs: [] as SoundConfig[], times: [] as number[] };
      const env = fakeSound(delay, Uint8Array.from([17, 144]), log);
      const t = await encodeSound(env, 'MP4', { sampleRate: SOUND_RATE, channels: [ramp, ramp] });
      expect(t).toMatchObject({ codec: 'AAC', sampleRate: 48000, channels: 2, delay, samples: 48000 });
      expect([...t.description]).toEqual([17, 144]);
      // What a player hears: after the delay, every sample of the sound, the last one included.
      expect(differs(samplesIn(t).subarray(delay, delay + 48000), ramp)).toBe(-1);
      // No packet that has nothing of it.
      expect(t.packets.slice(0, -1).reduce((n, p) => n + p.samples, 0)).toBeLessThan(48000 + delay);
      expect(log.configs[0]).toMatchObject({ codec: 'mp4a.40.2', sampleRate: 48000, numberOfChannels: 2 });
      // Measured once: the second sound is encoded alone.
      const before = log.configs.length;
      await encodeSound(env, 'MP4', { sampleRate: SOUND_RATE, channels: [ramp, ramp] });
      expect(log.configs.length).toBe(before + 1);
    }
  });

  it('Opus says its delay in its header; louder than full scale is cut; another rate is refused; a stop stops it', async () => {
    const head = Uint8Array.from([79, 112, 117, 115, 72, 101, 97, 100, 1, 2, 56, 1, 128, 187, 0, 0, 0, 0, 0]);
    const env = fakeSound(312, head, { configs: [], times: [] }, 960);
    const loud = ramp.map((x) => x * 3);
    const t = await encodeSound(env, 'WEBM', { sampleRate: SOUND_RATE, channels: [loud] });
    expect(t).toMatchObject({ codec: 'OPUS', delay: 312, samples: 48000, channels: 1 });
    expect(t.packets.every((p) => p.samples === 960)).toBe(true);
    expect(differs(samplesIn(t).subarray(312, 312 + 48000), loud.map((x) => Math.min(1, x)))).toBe(-1);
    await expect(encodeSound(env, 'WEBM', { sampleRate: 44100, channels: [ramp] })).rejects.toThrow(/48000/);
    const stop = new AbortController();
    stop.abort();
    await expect(encodeSound(env, 'WEBM', { sampleRate: SOUND_RATE, channels: [ramp] }, stop.signal)).rejects.toThrow(/aborted/);
  });

  it('what the system encodes is asked: none without WebCodecs, only Opus where AAC is not', async () => {
    expect(await probeSound(null)).toEqual({ MP4: null, WEBM: null });
    expect(await probeSound(fakeSound(0, new Uint8Array(2), { configs: [], times: [] }))).toEqual({ MP4: 'AAC', WEBM: 'OPUS' });
    expect(await probeSound(fakeSound(9999, new Uint8Array(2), { configs: [], times: [] }))).toEqual({ MP4: null, WEBM: 'OPUS' });
  });

  it('a delay is found to the sample, early or late', () => {
    const a = Float32Array.from({ length: 9000 }, (_, i) => (i >= 5000 && i < 6000 ? Math.sin((i - 5000) ** 2 / 9000) : 0));
    for (const d of [-700, 0, 1, 1024, 4000]) expect(measureDelay(a, Float32Array.from({ length: 14000 }, (_, i) => a[i - d] ?? 0), 5000, 1000)).toBe(d);
  });
});

describe('when the sound of a file begins', () => {
  const ascii = (s: string) => [...s].map((c) => c.charCodeAt(0));
  const be32 = (n: number) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
  const box = (type: string, ...parts: number[][]): number[] => {
    const body = parts.flat();
    return [...be32(8 + body.length), ...ascii(type), ...body];
  };
  const trak = (kind: string, scale: number, edits: number[][]): number[] =>
    box('trak', ...(edits.length ? [box('edts', box('elst', be32(0), be32(edits.length), ...edits.map(([d, m]) => [...be32(d), ...be32(m), ...be32(0x10000)])))] : []), box('mdia', box('mdhd', be32(0), be32(0), be32(0), be32(scale), be32(0)), box('hdlr', be32(0), be32(0), ascii(kind), be32(0))));
  const mp4 = (...traks: number[][]) => new Blob([Uint8Array.from([...box('ftyp', ascii('isom')), ...box('mdat', new Array<number>(50).fill(0)), ...box('moov', box('mvhd', be32(0), be32(0), be32(0), be32(1000), be32(4000)), ...traks)])]);

  it('MP4: the empty edit of the sound track, less the delay the browser leaves in; 0 without one', async () => {
    expect(await soundStartOf(mp4(trak('vide', 600, [[700, -1], [1, 0]]), trak('soun', 48000, [[500, -1], [4000, 1024]])))).toBeCloseTo(0.5 - 1024 / 48000, 9);
    expect(await soundStartOf(mp4(trak('vide', 600, []), trak('soun', 48000, [[4000, 1024]])))).toBe(0);
    expect(await soundStartOf(mp4(trak('vide', 600, []), trak('soun', 48000, [])))).toBe(0);
  });

  it('WebM: the first block of the sound track, whichever number it has, in a file of unknown sizes too', async () => {
    const el = (id: number[], body: number[]) => [...id, ...vint(body.length), ...body];
    const tracks = el([0x16, 0x54, 0xae, 0x6b], [...el([0xae], [...el([0xd7], [1]), ...el([0x83], [1])]), ...el([0xae], [...el([0xd7], [2]), ...el([0x83], [2])])]);
    const info = el([0x15, 0x49, 0xa9, 0x66], el([0x2a, 0xd7, 0xb1], [0x0f, 0x42, 0x40]));
    const block = (track: number, rel: number) => el([0xa3], [0x80 | track, (rel >> 8) & 255, rel & 255, 0x80, 1, 2]);
    const unknown = [0x01, 255, 255, 255, 255, 255, 255, 255];
    const file = (...cluster: number[][]) => new Blob([Uint8Array.from([...el([0x1a, 0x45, 0xdf, 0xa3], el([0x42, 0x82], ascii('webm'))), 0x18, 0x53, 0x80, 0x67, ...unknown, ...info, ...tracks, 0x1f, 0x43, 0xb6, 0x75, ...unknown, ...cluster.flat()])]);
    expect(await soundStartOf(file(el([0xe7], [0]), block(1, 0), block(1, 33), block(2, 500)))).toBe(0.5);
    expect(await soundStartOf(file(el([0xe7], [100]), block(2, -20), block(1, 0)))).toBe(0.08);
    expect(await soundStartOf(file(el([0xe7], [0]), block(1, 0)))).toBe(0);
  });

  it('anything else begins with its file', async () => {
    expect(await soundStartOf(new Blob(['RIFF....WAVEfmt ']))).toBe(0);
    expect(await soundStartOf(new Blob([]))).toBe(0);
    expect(await soundStartOf(new Blob([Uint8Array.from([0x1a, 0x45, 0xdf, 0xa3, 0x00, 0x00])]))).toBe(0);
  });
});

// ------------------------------------------------------------------ the commands

function make(port?: Partial<MediaPort>): Ctx {
  const store = createStore(createInitialState());
  store.dispatch({ type: 'meta/id', id: 'proj1' });
  const meta = { id: 'r1', jobId: 'j', name: 'r1.mp4', createdAt: 1, width: 640, height: 360, dpi: 72, samples: 1, seconds: 1, cameraId: null, camera: '', format: 'PNG', bitDepth: 8, savedTo: { kind: 'DOWNLOADS' }, thumb: 'T', bytes: 1, project: 'proj1', video: { name: 'r1.mp4', codec: 'H264', fps: 24, frames: 48, kept: true, sound: 'AAC' } } as ResultMeta;
  const ui = createUiStore({ results: [meta], video: { MP4: 'H264', WEBM: 'VP9' }, videoSound: { MP4: 'AAC', WEBM: 'OPUS' } });
  const said: string[] = [];
  const toast = ui.toast.bind(ui);
  ui.toast = (text: string, ...rest) => {
    said.push(text);
    toast(text, ...rest);
  };
  const media = { decode: async () => null, locate: async () => true, read: async () => Promise.reject(new Error('no')), ...port } as MediaPort;
  return Object.assign({ store, ui, services: { media, results: { get: async () => null } } as unknown as AppServices }, { said }) as Ctx;
}
const said = (ctx: Ctx): string[] => (ctx as Ctx & { said: string[] }).said;

describe('from the workspace', () => {
  it('files come in one undo step each; with a place they go on the tracks; what does not come in says why', async () => {
    const items: Record<string, MediaItem> = { 'm1.mp4': movie(1), 'm2.mp4': movie(2, { embedded: false, bytes: 3e9 }), 's3.mp3': tune(3) };
    const rooms: number[] = [];
    const ctx = make({
      read: async (file, room) => {
        rooms.push(room);
        if (!items[file.name]) throw Object.assign(new Error('x'), { code: file.name === 'empty' ? 'EMPTY' : 'FORMAT' });
        return { item: items[file.name], sound: null };
      },
    });
    const files = (...n: string[]) => n.map((x) => new File(['x'], x));
    expect(await video.importMedia(ctx, files('m1.mp4', 'bad.mov', 'm2.mp4', 'empty'))).toEqual([ID(1), ID(2)]);
    expect(ctx.store.get().video.media.map((m) => m.name)).toEqual(['m1.mp4', 'm2.mp4']);
    expect(ctx.store.get().video.clips).toEqual([]);
    expect(ctx.store.history().undo.slice(0, 2)).toEqual(['Import m2.mp4', 'Import m1.mp4']);
    // Each file is told what the project file still has room for.
    expect(rooms).toEqual([MEDIA_EMBED_BYTES, MEDIA_EMBED_BYTES - 1000, MEDIA_EMBED_BYTES - 1000, MEDIA_EMBED_BYTES - 1000]);
    expect(said(ctx)[0]).toMatch(/does not decode bad\.mov/);
    expect(said(ctx)[1]).toMatch(/m2\.mp4 \(3(\.0)? GB\) does not fit in the project file, which carries 200 MB/);
    expect(said(ctx)[2]).toBe('empty is empty');
    expect(ctx.ui.get().videoEdit).toMatchObject({ reading: null, mediaRev: 2 });
    // Dropped on the track: the picture where it falls, the sound at its instant, each with its file in one step.
    ctx.store.dispatch({ type: 'video/removeMedia', id: ID(2) });
    video.addToTrack(ctx, ID(1));
    await video.importMedia(ctx, files('m2.mp4', 's3.mp3'), { index: 0, time: 1.5, track: 2 });
    expect(ctx.store.get().video.clips.map((c) => c.source)).toEqual([ID(2), ID(1)]);
    expect(ctx.store.get().video.audio).toMatchObject([{ source: ID(3), start: 1.5, track: 2, out: 10 }]);
    ctx.store.undo();
    expect([ctx.store.get().video.audio, ctx.store.get().video.media.length]).toEqual([[], 2]);
  });

  it('a sound goes on a track at the playhead; it is trimmed, split, duplicated and removed like a clip', () => {
    const ctx = make();
    for (const m of [movie(1, { seconds: 20 }), tune(9)]) ctx.store.dispatch({ type: 'video/addMedia', media: m });
    video.addToTrack(ctx, ID(1));
    video.seek(ctx, 2);
    const id = video.addToTrack(ctx, ID(9))!;
    expect(ctx.ui.get().videoEdit).toMatchObject({ audio: id, selected: null, title: null });
    expect(ctx.store.get().video.audio[0]).toMatchObject({ start: 2, track: 0, in: 0, out: 10 });
    // The sound of a video alone, beside it: the first track with room.
    video.addSound(ctx, ID(1));
    expect(ctx.store.get().video.audio[1]).toMatchObject({ source: ID(1), start: 2, track: 1, out: 20 });
    video.removeSelected(ctx);
    expect(ctx.store.get().video.audio).toHaveLength(1);
    video.selectAudio(ctx, id);
    const from = structuredClone(ctx.store.get().video.audio[0]);
    // The start edge: what is heard stays in its place; never before the source's start.
    video.trimAudio(ctx, from, 'start', 1.5, 'g');
    expect(ctx.store.get().video.audio[0]).toMatchObject({ start: 3.5, in: 1.5, out: 10 });
    video.trimAudio(ctx, from, 'start', -5, 'g');
    expect(ctx.store.get().video.audio[0]).toMatchObject({ start: 2, in: 0 });
    video.trimAudio(ctx, from, 'end', -4, 'g2');
    expect(ctx.store.get().video.audio[0]).toMatchObject({ start: 2, out: 6 });
    video.seek(ctx, 4);
    expect(video.canSplit(ctx)).toBe(true);
    video.splitAtPlayhead(ctx);
    expect(ctx.store.get().video.audio.map((a) => [a.start, a.in, a.out])).toEqual([[2, 0, 2], [4, 2, 6]]);
    expect(ctx.store.history().undo[0]).toBe('Split sound');
    video.duplicateSelected(ctx);
    expect(ctx.store.get().video.audio[2]).toMatchObject({ start: 8, in: 2, out: 6 });
    // The clips were not touched by any of it.
    expect(ctx.store.get().video.clips).toHaveLength(1);
    video.selectClip(ctx, 'v1');
    expect(ctx.ui.get().videoEdit.audio).toBeNull();
  });

  it('what is not here is named; the same file brings it back, another does not', async () => {
    const ctx = make({ locate: async (item, f) => f.name === item.name });
    ctx.store.dispatch({ type: 'video/addMedia', media: movie(4) });
    video.addToTrack(ctx, ID(4));
    video.addToTrack(ctx, 'r1');
    expect(video.missingNames(ctx)).toEqual(['m4.mp4']);
    expect(await video.locateMedia(ctx, ID(4), new File(['x'], 'other.mp4'))).toBe(false);
    expect(said(ctx)).toEqual(['other.mp4 is not the file that was brought in as m4.mp4']);
    expect(await video.locateMedia(ctx, ID(4), new File(['x'], 'm4.mp4'))).toBe(true);
    expect(ctx.ui.get().videoEdit.mediaRev).toBe(1);
    // An export of the project kept its sound: its clip has it.
    expect(ctx.store.get().video.clips[1].sound).toEqual({ muted: false, volume: 1 });
  });

  it('an export with sound: in the codec of its container; the other container when only that one has it; silent with neither', () => {
    const ctx = make();
    expect(exportSound(ctx, 'MP4')).toBe('NONE');
    ctx.store.dispatch({ type: 'video/addMedia', media: movie(1) });
    video.addToTrack(ctx, ID(1));
    expect([exportSound(ctx, 'MP4'), exportSound(ctx, 'WEBM')]).toEqual(['AAC', 'OPUS']);
    ctx.ui.set({ videoSound: { MP4: null, WEBM: 'OPUS' } });
    expect([exportSound(ctx, 'MP4'), exportSound(ctx, 'WEBM')]).toEqual(['OTHER', 'OPUS']);
    // A container whose pictures are not encoded here is no way out.
    ctx.ui.set({ video: { MP4: 'H264', WEBM: null } });
    expect(exportSound(ctx, 'MP4')).toBe('SILENT');
    ctx.ui.set({ videoSound: null });
    expect(exportSound(ctx, 'MP4')).toBe('SILENT');
  });

  it('while it plays: a video is kept in step by its speed, and the next one waits where it begins', () => {
    expect(trimmedRate(1, 0.005)).toBe(1);
    expect(trimmedRate(1, 0.05)).toBeCloseTo(0.85, 9);
    expect(trimmedRate(2, -0.05)).toBeCloseTo(2.15, 9);
    expect(trimmedRate(1, 5)).toBe(0.75);
    const s = withClips(movie(1), movie(2));
    const set = (patch: object) => v(reduce(reduce(s, { type: 'video/set', id: 'v2', patch: { in: 1 } }), { type: 'video/set', id: 'v2', patch }));
    expect(playAhead(set({}), 2).next).toBeNull();
    expect(playAhead(set({}), 3.5).next).toEqual({ source: ID(2), time: 1, rate: 1 });
    const back = playAhead(set({ reverse: true, speed: 2 }), 3.5);
    expect(back.next).toEqual({ source: ID(2), time: 4, rate: -2 });
    expect([back.rate('v1'), back.rate('v2'), back.rate('nope')]).toEqual([1, -2, 0]);
  });
});
