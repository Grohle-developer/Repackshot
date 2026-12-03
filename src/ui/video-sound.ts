// The sound of the Video workspace's edit in the browser (phase N7), from the same list of pieces (core/video-sound.ts)
// in the monitor and in the export:
//
//   bank    what each source sounds like, decoded once (48 kHz) and kept while the project uses it, with the peaks its
//           waveform is drawn from;
//   mix     the whole edit as samples, through an OfflineAudioContext: the export's sound;
//   player  the same pieces on the loudspeakers. While it plays, its clock is the edit's clock (less the time the output
//           takes to be heard): the playhead and the pictures follow the sound, not the other way round.

import type { SoundItem } from '../core/video-sound';
import { soundGainAt } from '../core/video-sound';

/** The rate everything is decoded and mixed at (io/sound-encode.ts encodes it as it is). */
export const MIX_RATE = 48000;
/** Peaks a second of a waveform. */
export const PEAKS_PER_S = 100;

export interface SourceSound {
  buffer: AudioBuffer;
  /** The largest amplitude of every hundredth of a second, of all its channels. */
  peaks: Float32Array;
}

/** The peaks of a sound: the largest amplitude of each `1 / PEAKS_PER_S` of it, over its channels. */
export function peaksOf(channels: readonly Float32Array[], rate: number): Float32Array {
  const step = rate / PEAKS_PER_S;
  const out = new Float32Array(Math.ceil((channels[0]?.length ?? 0) / step));
  for (const ch of channels) {
    for (let i = 0; i < ch.length; i++) {
      const v = Math.abs(ch[i]);
      const k = Math.floor(i / step);
      if (v > out[k]) out[k] = v;
    }
  }
  return out;
}

const channelsOf = (b: AudioBuffer): Float32Array[] => Array.from({ length: b.numberOfChannels }, (_, i) => b.getChannelData(i));

export class SoundBank {
  private readonly wanted = new Map<string, Promise<SourceSound | null>>();
  private readonly ready = new Map<string, SourceSound | null>();
  /** Called when a source has been decoded: the track draws its waveform, and what plays takes it in. */
  readonly listeners = new Set<() => void>();

  constructor(
    private readonly file: (source: string) => Promise<Blob | null>,
    private readonly decode: (file: Blob) => Promise<AudioBuffer | null>,
  ) {}

  /** A sound somebody has decoded already (a file that has just been read). */
  put(source: string, buffer: AudioBuffer | null): void {
    const s = buffer ? { buffer, peaks: peaksOf(channelsOf(buffer), buffer.sampleRate) } : null;
    this.ready.set(source, s);
    this.wanted.set(source, Promise.resolve(s));
    for (const fn of this.listeners) fn();
  }

  get(source: string): Promise<SourceSound | null> {
    let p = this.wanted.get(source);
    if (!p) {
      p = this.file(source)
        .then((f) => (f ? this.decode(f) : null))
        .catch(() => null)
        .then((b) => {
          if (this.wanted.get(source) === p) this.put(source, b);
          return this.ready.get(source) ?? null;
        });
      this.wanted.set(source, p);
    }
    return p;
  }

  /** What is decoded of a source now; undefined while it is not (and it is asked for); null: it has no sound here. */
  peek(source: string): SourceSound | null | undefined {
    if (!this.ready.has(source)) void this.get(source);
    return this.ready.get(source);
  }

  /** Forgets a source (its file was located again). */
  forget(source: string): void {
    this.wanted.delete(source);
    this.ready.delete(source);
  }

  /** Forgets every source but these. */
  retain(sources: Iterable<string>): void {
    const keep = new Set(sources);
    for (const id of [...this.wanted.keys()]) if (!keep.has(id)) this.forget(id);
  }
}

/**
 * Puts the pieces on `out` from the edit's instant `from` on, which is heard at `when` of the context's clock; returns
 * the nodes to stop. A piece already going is taken from where it is.
 */
export function schedule(ctx: BaseAudioContext, out: AudioNode, plan: readonly SoundItem[], sounds: ReadonlyMap<string, AudioBuffer>, from: number, when: number): AudioBufferSourceNode[] {
  const nodes: AudioBufferSourceNode[] = [];
  for (const item of plan) {
    const buffer = sounds.get(item.source);
    const end = item.at + item.duration;
    if (!buffer || end <= from) continue;
    const begin = Math.max(item.at, from);
    const offset = item.offset + (begin - item.at) * item.rate;
    if (offset >= buffer.duration) continue;
    const node = ctx.createBufferSource();
    node.buffer = buffer;
    node.playbackRate.value = item.rate;
    const gain = ctx.createGain();
    const at = (t: number): number => when + (t - from);
    gain.gain.setValueAtTime(soundGainAt(item, begin), at(begin));
    for (const [t, v] of item.gain) if (t > begin) gain.gain.linearRampToValueAtTime(v, at(t));
    node.connect(gain).connect(out);
    node.start(at(begin), offset, (end - begin) * item.rate);
    nodes.push(node);
  }
  return nodes;
}

/** Every buffer a plan needs; the sources that have no sound here (gone, or not decoded) are named in `silent`. */
export async function soundsOf(bank: SoundBank, plan: readonly SoundItem[]): Promise<{ sounds: Map<string, AudioBuffer>; silent: string[] }> {
  const sounds = new Map<string, AudioBuffer>();
  const silent: string[] = [];
  for (const source of new Set(plan.map((p) => p.source))) {
    const s = await bank.get(source);
    if (s) sounds.set(source, s.buffer);
    else silent.push(source);
  }
  return { sounds, silent };
}

/** The edit's sound as samples: two channels, `seconds` long. */
export async function mixEdit(plan: readonly SoundItem[], sounds: ReadonlyMap<string, AudioBuffer>, seconds: number): Promise<{ sampleRate: number; channels: Float32Array[]; peak: number }> {
  const ctx = new OfflineAudioContext(2, Math.max(1, Math.round(seconds * MIX_RATE)), MIX_RATE);
  schedule(ctx, ctx.destination, plan, sounds, 0, 0);
  const mixed = await ctx.startRendering();
  const channels = channelsOf(mixed);
  return { sampleRate: MIX_RATE, channels, peak: peaksOf(channels, MIX_RATE).reduce((a, v) => Math.max(a, v), 0) };
}

/** A moment before the first piece, so it is never asked for in the past. */
const LEAD = 0.06;

export class SoundPlayer {
  private ctx: AudioContext | null = null;
  private nodes: AudioBufferSourceNode[] = [];
  private t0 = 0;
  private from = 0;
  private playing = false;
  /** Every start counts, so one that was still waiting for its context when it was stopped does nothing. */
  private turn = 0;

  constructor(private readonly bank: SoundBank) {}

  /** Starts at `from` seconds of the edit; false when this browser gives no sound (the edit plays by its own clock). */
  async start(plan: readonly SoundItem[], from: number): Promise<boolean> {
    this.stop();
    const turn = ++this.turn;
    if (plan.length === 0 || typeof AudioContext !== 'function') return false;
    try {
      this.ctx ??= new AudioContext({ sampleRate: MIX_RATE });
      const ctx = this.ctx;
      // A browser that has not been clicked yet does not resume it: the pictures do not wait for that.
      if (ctx.state !== 'running') await Promise.race([ctx.resume(), new Promise((r) => setTimeout(r, 600))]);
      if (turn !== this.turn || ctx.state !== 'running') return false;
    } catch {
      return false;
    }
    this.from = from;
    this.t0 = this.ctx.currentTime + LEAD;
    this.playing = true;
    this.put(plan, from, this.t0);
    return true;
  }

  private put(plan: readonly SoundItem[], from: number, when: number): void {
    const sounds = new Map<string, AudioBuffer>();
    for (const item of plan) {
      const s = this.bank.peek(item.source);
      if (s) sounds.set(item.source, s.buffer);
    }
    this.nodes = schedule(this.ctx!, this.ctx!.destination, plan, sounds, from, when);
  }

  /** The edit changed, or a source has been decoded, while it plays: the pieces are put again from where it is. */
  update(plan: readonly SoundItem[]): void {
    if (!this.playing || !this.ctx) return;
    for (const n of this.nodes) n.stop();
    const when = Math.max(this.ctx.currentTime + 0.01, this.t0);
    this.put(plan, this.from + (when - this.t0), when);
  }

  get active(): boolean {
    return this.playing;
  }

  /** The instant of the edit that is being heard. */
  position(): number {
    if (!this.ctx) return this.from;
    return this.from + Math.max(0, this.ctx.currentTime - this.t0 - (this.ctx.outputLatency || 0));
  }

  stop(): void {
    this.turn++;
    this.playing = false;
    for (const n of this.nodes) n.stop();
    this.nodes = [];
  }

  dispose(): void {
    this.stop();
    void this.ctx?.close();
    this.ctx = null;
  }
}
