// The sound of an exported video (phase N7): samples through the browser's own encoder (WebCodecs `AudioEncoder`) into
// the packets our muxers write, Opus for WebM and AAC (low complexity) for MP4. What the system encodes is asked at run
// time, as for the picture (io/video.ts): AAC is there in Chrome, Edge and WebView2 on Windows and macOS and not in
// every Chromium; Opus wherever `AudioEncoder` is.
//
// In step with the picture. An encoder puts some samples of its own before the first one of the sound, and a player must
// leave them out. Opus says how many in its header (the pre-skip). AAC says nothing and every system's encoder has its
// own number, so it is measured once: a short click goes through the encoder and the decoder of this very system, and
// where it comes out says it. The packets' own times are not used: they follow one another without gaps.
//
// The encoder comes in as `SoundEnv`, so the tests drive this very code with a fake one.

import type { VideoCodec } from '../core/render';
import type { SoundCodec, SoundPacket, SoundTrack } from './video-track';

export interface SoundConfig {
  codec: string;
  sampleRate: number;
  numberOfChannels: number;
  bitrate?: number;
}

export interface SoundChunkLike {
  readonly type: 'key' | 'delta';
  readonly timestamp: number;
  readonly duration: number | null;
  readonly byteLength: number;
  copyTo(dest: AllowSharedBufferSource): void;
}

interface CoderLike {
  readonly state: string;
  flush(): Promise<void>;
  close(): void;
}

interface SamplesLike {
  readonly numberOfFrames: number;
  copyTo(dest: Float32Array, options: { planeIndex: number; format: 'f32-planar' }): void;
  close(): void;
}

/** The WebCodecs API of sound this module uses (the browser's, or a test's fake). */
export interface SoundEnv {
  AudioEncoder: {
    new (init: { output: (chunk: SoundChunkLike, meta?: { decoderConfig?: SoundConfig & { description?: AllowSharedBufferSource } }) => void; error: (e: Error) => void }): CoderLike & { readonly encodeQueueSize: number; configure(c: SoundConfig): void; encode(d: unknown): void };
    isConfigSupported(c: SoundConfig): Promise<{ supported?: boolean }>;
  };
  AudioData: new (init: { format: 'f32-planar'; sampleRate: number; numberOfFrames: number; numberOfChannels: number; timestamp: number; data: Float32Array }) => { close(): void };
  /** For the delay of AAC; without them it is taken as none. */
  AudioDecoder?: new (init: { output: (d: SamplesLike) => void; error: (e: Error) => void }) => CoderLike & { configure(c: unknown): void; decode(c: unknown): void };
  EncodedAudioChunk?: new (init: { type: 'key' | 'delta'; timestamp: number; duration?: number; data: Uint8Array }) => unknown;
}

export function browserSoundEnv(): SoundEnv | null {
  const g = globalThis as unknown as Partial<SoundEnv>;
  if (typeof g.AudioEncoder !== 'function' || typeof g.AudioData !== 'function') return null;
  return { AudioEncoder: g.AudioEncoder, AudioData: g.AudioData, ...(g.AudioDecoder && g.EncodedAudioChunk ? { AudioDecoder: g.AudioDecoder, EncodedAudioChunk: g.EncodedAudioChunk } : {}) } as SoundEnv;
}

/** The rate the sound is mixed and encoded at: Opus has only this one, and AAC takes it everywhere. */
export const SOUND_RATE = 48000;

const CHOICES: Record<VideoCodec, { codec: SoundCodec; string: string; bitrate: number; packet: number }> = {
  WEBM: { codec: 'OPUS', string: 'opus', bitrate: 160_000, packet: 960 },
  MP4: { codec: 'AAC', string: 'mp4a.40.2', bitrate: 192_000, packet: 1024 },
};

const configOf = (container: VideoCodec, channels: number): SoundConfig => ({ codec: CHOICES[container].string, sampleRate: SOUND_RATE, numberOfChannels: channels, bitrate: CHOICES[container].bitrate });

/** The sound codec each container is written with on this system; null: it cannot encode it. */
export async function probeSound(env: SoundEnv | null): Promise<Record<VideoCodec, SoundCodec | null>> {
  const out: Record<VideoCodec, SoundCodec | null> = { MP4: null, WEBM: null };
  if (!env) return out;
  for (const container of ['MP4', 'WEBM'] as const) {
    try {
      if ((await env.AudioEncoder.isConfigSupported(configOf(container, 2))).supported) out[container] = CHOICES[container].codec;
    } catch {
      // Not this one.
    }
  }
  return out;
}

/** Sound as samples: one array per channel, all as long. */
export interface SoundSamples {
  sampleRate: number;
  channels: readonly Float32Array[];
}

const bytesOf = (d: AllowSharedBufferSource): Uint8Array => (ArrayBuffer.isView(d) ? new Uint8Array(d.buffer.slice(d.byteOffset, d.byteOffset + d.byteLength) as ArrayBuffer) : new Uint8Array((d as ArrayBuffer).slice(0)));

/** Samples handed to the encoder at once: a tenth of a second. */
const BLOCK = 4800;

interface Encoded {
  packets: SoundPacket[];
  description: Uint8Array | null;
  decoderConfig: unknown;
  types: ('key' | 'delta')[];
}

/** `samples` and `pad` more of silence through the encoder. */
async function encode(env: SoundEnv, container: VideoCodec, sound: SoundSamples, pad: number, signal?: AbortSignal): Promise<Encoded> {
  const out: Encoded = { packets: [], description: null, decoderConfig: null, types: [] };
  let failure: Error | null = null;
  const channels = sound.channels.length;
  const encoder = new env.AudioEncoder({
    output: (chunk, meta) => {
      const data = new Uint8Array(chunk.byteLength);
      chunk.copyTo(data);
      out.packets.push({ data, samples: chunk.duration ? Math.round((chunk.duration * SOUND_RATE) / 1e6) : CHOICES[container].packet });
      out.types.push(chunk.type);
      if (meta?.decoderConfig && !out.decoderConfig) {
        out.decoderConfig = meta.decoderConfig;
        if (meta.decoderConfig.description) out.description = bytesOf(meta.decoderConfig.description);
      }
    },
    error: (e) => {
      failure = e instanceof Error ? e : new Error(String(e));
    },
  });
  try {
    encoder.configure(configOf(container, channels));
    const total = sound.channels[0].length + pad;
    for (let at = 0; at < total; at += BLOCK) {
      if (signal?.aborted) throw new DOMException('aborted', 'AbortError');
      const n = Math.min(BLOCK, total - at);
      const data = new Float32Array(n * channels);
      // Past full scale a file cannot hold it: it is cut there, as the loudspeaker's output does.
      sound.channels.forEach((ch, k) => {
        for (let i = 0; i < n && at + i < ch.length; i++) data[k * n + i] = Math.min(1, Math.max(-1, ch[at + i]));
      });
      const piece = new env.AudioData({ format: 'f32-planar', sampleRate: SOUND_RATE, numberOfFrames: n, numberOfChannels: channels, timestamp: Math.round((at * 1e6) / SOUND_RATE), data });
      encoder.encode(piece);
      piece.close();
      if (failure) throw failure;
      while (encoder.encodeQueueSize > 50 && !failure) await new Promise((r) => setTimeout(r, 2));
    }
    await encoder.flush();
    if (failure) throw failure;
  } finally {
    if (encoder.state !== 'closed') encoder.close();
  }
  return out;
}

/**
 * The samples `signal` comes out late by (the burst that went in from `at` on), by the largest agreement between the two;
 * up to `most` either way.
 */
export function measureDelay(input: Float32Array, output: Float32Array, at: number, length: number, most = 4096): number {
  let best = -Infinity;
  let delay = 0;
  for (let lag = -Math.min(most, at); lag <= most; lag++) {
    let sum = 0;
    for (let i = at; i < at + length; i++) sum += input[i] * (output[i + lag] ?? 0);
    if (sum > best) {
      best = sum;
      delay = lag;
    }
  }
  return delay;
}

const delays = new WeakMap<SoundEnv, Promise<number>>();

/** The samples this system's AAC encoder puts before the sound: a burst of noise encoded, decoded and looked for. */
async function aacDelay(env: SoundEnv): Promise<number> {
  const { AudioDecoder, EncodedAudioChunk } = env;
  if (!AudioDecoder || !EncodedAudioChunk) return 0;
  const n = SOUND_RATE / 2;
  const burst = { at: 8192, length: 2048 };
  const tone = new Float32Array(n);
  // A rising tone: it agrees with itself at one instant only.
  for (let i = 0; i < burst.length; i++) tone[burst.at + i] = 0.6 * Math.sin((2 * Math.PI * (400 + (i * 1600) / burst.length) * i) / SOUND_RATE);
  const coded = await encode(env, 'MP4', { sampleRate: SOUND_RATE, channels: [tone, tone] }, 0);
  const pieces: Float32Array[] = [];
  let failure: unknown = null;
  const decoder = new AudioDecoder({
    output: (d) => {
      const plane = new Float32Array(d.numberOfFrames);
      d.copyTo(plane, { planeIndex: 0, format: 'f32-planar' });
      pieces.push(plane);
      d.close();
    },
    error: (e) => (failure = e),
  });
  try {
    decoder.configure(coded.decoderConfig);
    let at = 0;
    coded.packets.forEach((p, i) => {
      decoder.decode(new EncodedAudioChunk({ type: coded.types[i], timestamp: Math.round((at * 1e6) / SOUND_RATE), duration: Math.round((p.samples * 1e6) / SOUND_RATE), data: p.data }));
      at += p.samples;
    });
    await decoder.flush();
  } finally {
    if (decoder.state !== 'closed') decoder.close();
  }
  if (failure) throw failure instanceof Error ? failure : new Error(String(failure));
  const out = new Float32Array(pieces.reduce((a, p) => a + p.length, 0));
  let at = 0;
  for (const p of pieces) {
    out.set(p, at);
    at += p.length;
  }
  return Math.max(0, measureDelay(tone, out, burst.at, burst.length));
}

/** The sound track of a video in `container`, from its samples (at `SOUND_RATE`, one or two channels). */
export async function encodeSound(env: SoundEnv, container: VideoCodec, sound: SoundSamples, signal?: AbortSignal): Promise<SoundTrack> {
  if (sound.sampleRate !== SOUND_RATE) throw new Error(`the sound is encoded at ${SOUND_RATE} samples a second, not ${sound.sampleRate}`);
  const { codec } = CHOICES[container];
  let delay = 0;
  if (codec === 'AAC') {
    let known = delays.get(env);
    if (!known) {
      known = aacDelay(env);
      delays.set(env, known);
    }
    delay = await known;
  }
  // Silence after the end, so the last samples are not left in the encoder when it has put its own before them.
  const coded = await encode(env, container, sound, codec === 'AAC' ? delay : 960, signal);
  if (!coded.description || coded.packets.length === 0) throw new Error(`the ${codec} encoder gave no sound`);
  if (codec === 'OPUS') delay = coded.description.length >= 12 ? coded.description[10] | (coded.description[11] << 8) : 0;
  const samples = sound.channels[0].length;
  // The packets that hold nothing of the sound (the silence after it) are left out.
  const packets: SoundPacket[] = [];
  let at = 0;
  for (const p of coded.packets) {
    if (at >= samples + delay) break;
    packets.push(p);
    at += p.samples;
  }
  return { codec, sampleRate: SOUND_RATE, channels: sound.channels.length, description: coded.description, delay, samples, packets };
}
