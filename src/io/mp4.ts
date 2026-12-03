// A minimal MP4 (ISO base media file format) writer for one H.264 video track (phase N1) and, N7, one AAC sound track,
// from the public ISO/IEC 14496-12 box layout, the AVC sample entry of ISO/IEC 14496-15 and the `mp4a` entry and `esds` of
// ISO/IEC 14496-14. Own code, no library.
//
//   ftyp  isom, with iso2, avc1 and mp41 compatible
//   moov  mvhd (timescale 1000), one trak: tkhd, mdia (mdhd at fps × 1000 per second, hdlr "vide", minf: vmhd,
//         dinf/dref, stbl: stsd with an avc1 entry and its avcC, stts, stss, stsc, stsz, stco or co64)
//   mdat  the frames one after another, as the encoder gave them (length-prefixed NAL units, the `avc` format)
//
// With sound, a second trak: tkhd, edts/elst (the part of the packets that is the sound: without the samples the encoder
// put before the first one, nor those that fill the last packet), mdia (mdhd at the sample rate, hdlr "soun", minf:
// smhd, dinf, stbl: stsd with mp4a and its esds, stts, stsc, stsz, stco), and both tracks in chunks of a second that
// take turns in mdat, so a player reads the file forwards.
//
// The movie box goes first ("fast start": a player can begin before the whole file has arrived); without sound every
// frame is in one chunk. Frames are in decoding order and presentation order alike (the encoder is asked for no B-frames, so
// there is no `ctts`). Pure: the same frames give the same bytes.

import type { EncodedVideoFrame, SoundTrack, VideoTrackInfo } from './video-track';

const enc = new TextEncoder();

/** A box: four bytes of size, its type, its payload. */
function box(type: string, ...parts: Uint8Array[]): Uint8Array {
  const size = 8 + parts.reduce((a, p) => a + p.length, 0);
  const out = new Uint8Array(size);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, size);
  out.set(enc.encode(type), 4);
  let at = 8;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

/** A full box: a box whose payload starts with a version byte and three bytes of flags. */
function fullBox(type: string, version: number, flags: number, ...parts: Uint8Array[]): Uint8Array {
  return box(type, u8(version, (flags >> 16) & 0xff, (flags >> 8) & 0xff, flags & 0xff), ...parts);
}

const u8 = (...v: number[]): Uint8Array => Uint8Array.from(v);
function u16(...v: number[]): Uint8Array {
  const b = new Uint8Array(2 * v.length);
  const dv = new DataView(b.buffer);
  v.forEach((x, i) => dv.setUint16(2 * i, x));
  return b;
}
function u32(...v: number[]): Uint8Array {
  const b = new Uint8Array(4 * v.length);
  const dv = new DataView(b.buffer);
  v.forEach((x, i) => dv.setUint32(4 * i, x >>> 0));
  return b;
}
/** A table of them, however long (an hour of sound has 170,000 packets: too many for an argument list). */
function u32s(list: readonly number[]): Uint8Array {
  const b = new Uint8Array(4 * list.length);
  const dv = new DataView(b.buffer);
  list.forEach((x, i) => dv.setUint32(4 * i, x >>> 0));
  return b;
}
function u64(v: number): Uint8Array {
  const b = new Uint8Array(8);
  const dv = new DataView(b.buffer);
  dv.setUint32(0, Math.floor(v / 2 ** 32));
  dv.setUint32(4, v % 2 ** 32);
  return b;
}
const zeros = (n: number): Uint8Array => new Uint8Array(n);
/** The unity matrix of mvhd and tkhd (16.16 and 2.30 fixed point). */
const MATRIX = u32(0x00010000, 0, 0, 0, 0x00010000, 0, 0, 0, 0x40000000);

/**
 * One MP4 file of an H.264 track: its frames in decoding order (the first a key frame) and the encoder's
 * configuration record (`track.description`, the avcC payload). N7: `sound`, its AAC track.
 */
export function muxMp4(track: VideoTrackInfo, frames: readonly EncodedVideoFrame[], sound?: SoundTrack): Uint8Array {
  if (track.codec !== 'H264') throw new Error(`this MP4 writer carries H.264, not ${track.codec}`);
  if (!track.description || track.description.length === 0) throw new Error('an H.264 track needs its configuration record (avcC)');
  if (sound && sound.codec !== 'AAC') throw new Error(`this MP4 writer carries AAC sound, not ${sound.codec}`);
  if (frames.length === 0) throw new Error('a video needs at least one frame');
  if (!frames[0].key) throw new Error('the first frame of a video must be a key frame');
  const timescale = Math.max(1, Math.round(track.fps)) * 1000;
  // Each frame lasts until the next one starts; the last one its own duration.
  const deltas = frames.map((f, i) => Math.max(1, Math.round((((i + 1 < frames.length ? frames[i + 1].timestampUs : f.timestampUs + f.durationUs) - f.timestampUs) * timescale) / 1e6)));
  const mediaDuration = deltas.reduce((a, d) => a + d, 0);
  const pictureDuration = Math.round((mediaDuration * 1000) / timescale);
  const soundDuration = sound ? Math.round((sound.samples * 1000) / sound.sampleRate) : 0;
  const movieDuration = Math.max(pictureDuration, soundDuration);
  const keys = frames.map((f, i) => (f.key ? i + 1 : 0)).filter((n) => n > 0);
  const w = Math.round(track.width);
  const h = Math.round(track.height);

  // The chunks, in the order they are in the file: all the frames, or a second of them and a second of sound in turns.
  const chunks: Chunk[] = [];
  if (!sound) chunks.push({ track: 0, data: frames.map((f) => f.data) });
  else {
    const bySecond = (track: 0 | 1, items: { t: number; data: Uint8Array }[]): (Chunk & { t: number })[] => {
      const out: (Chunk & { t: number })[] = [];
      for (const x of items) {
        const t = Math.floor(x.t + 1e-9);
        if (out.length === 0 || out[out.length - 1].t !== t) out.push({ track, t, data: [] });
        out[out.length - 1].data.push(x.data);
      }
      return out;
    };
    let at = 0;
    const packets = sound.packets.map((p) => {
      const x = { t: at / sound.sampleRate, data: p.data };
      at += p.samples;
      return x;
    });
    chunks.push(...[...bySecond(0, frames.map((f) => ({ t: f.timestampUs / 1e6, data: f.data }))), ...bySecond(1, packets)].sort((a, b) => a.t - b.t || a.track - b.track));
  }
  const sizeOf = (c: Chunk) => c.data.reduce((a, d) => a + d.length, 0);
  const mdatSize = 8 + chunks.reduce((a, c) => a + sizeOf(c), 0);

  /** The tables of a track's samples: how long each lasts, its size, and which chunk it is in. */
  const tables = (index: 0 | 1, durations: readonly number[], dataAt: number, wide: boolean): { stts: Uint8Array; rest: Uint8Array[] } => {
    const runs: [number, number][] = [];
    for (const d of durations) {
      const last = runs[runs.length - 1];
      if (last && last[1] === d) last[0]++;
      else runs.push([1, d]);
    }
    const sizes: number[] = [];
    const offsets: number[] = [];
    const perChunk: [number, number][] = [];
    let at = dataAt;
    for (const c of chunks) {
      if (c.track === index) {
        offsets.push(at);
        if (perChunk.length === 0 || perChunk[perChunk.length - 1][1] !== c.data.length) perChunk.push([offsets.length, c.data.length]);
        for (const d of c.data) sizes.push(d.length);
      }
      at += sizeOf(c);
    }
    return {
      stts: fullBox('stts', 0, 0, u32(runs.length), u32s(runs.flat())),
      rest: [
        fullBox('stsc', 0, 0, u32(perChunk.length), u32s(perChunk.flatMap(([first, n]) => [first, n, 1]))),
        fullBox('stsz', 0, 0, u32(0, sizes.length), u32s(sizes)),
        wide ? fullBox('co64', 0, 0, u32(offsets.length), ...offsets.map((o) => u64(o))) : fullBox('stco', 0, 0, u32(offsets.length), u32s(offsets)),
      ],
    };
  };

  const DINF = box('dinf', fullBox('dref', 0, 0, u32(1), fullBox('url ', 0, 1)));
  const pictureTrak = (dataAt: number, wide: boolean): Uint8Array => {
    const t = tables(0, deltas, dataAt, wide);
    return box(
      'trak',
      fullBox('tkhd', 0, 3, u32(0, 0, 1, 0, pictureDuration), zeros(8), u16(0, 0, 0, 0), MATRIX, u32(w * 0x10000, h * 0x10000)),
      box(
        'mdia',
        // Language "und", packed as three 5-bit letters.
        fullBox('mdhd', 0, 0, u32(0, 0, timescale, mediaDuration), u16(0x55c4, 0)),
        fullBox('hdlr', 0, 0, u32(0), enc.encode('vide'), zeros(12), enc.encode('VideoHandler\0')),
        box(
          'minf',
          fullBox('vmhd', 0, 1, u16(0, 0, 0, 0)),
          DINF,
          box(
            'stbl',
            fullBox(
              'stsd',
              0,
              0,
              u32(1),
              box(
                'avc1',
                zeros(6),
                u16(1), // data reference index
                zeros(16), // pre-defined and reserved
                u16(w, h),
                u32(0x00480000, 0x00480000), // 72 dpi
                u32(0),
                u16(1), // frames per sample
                zeros(32), // compressor name
                u16(0x0018, 0xffff), // depth, pre-defined -1
                box('avcC', track.description!),
              ),
            ),
            t.stts,
            fullBox('stss', 0, 0, u32(keys.length), u32s(keys)),
            ...t.rest,
          ),
        ),
      ),
    );
  };
  const soundTrak = (s: SoundTrack, dataAt: number, wide: boolean): Uint8Array => {
    const durations = s.packets.map((p) => p.samples);
    const t = tables(1, durations, dataAt, wide);
    return box(
      'trak',
      fullBox('tkhd', 0, 3, u32(0, 0, 2, 0, soundDuration), zeros(8), u16(0, 0, 0x0100, 0), MATRIX, u32(0, 0)),
      // The part of the packets that is the sound: from after the encoder's delay, as long as the sound is.
      box('edts', fullBox('elst', 0, 0, u32(1, soundDuration, s.delay, 0x00010000))),
      box(
        'mdia',
        fullBox('mdhd', 0, 0, u32(0, 0, s.sampleRate, durations.reduce((a, d) => a + d, 0)), u16(0x55c4, 0)),
        fullBox('hdlr', 0, 0, u32(0), enc.encode('soun'), zeros(12), enc.encode('SoundHandler\0')),
        box(
          'minf',
          fullBox('smhd', 0, 0, u16(0, 0)),
          DINF,
          box(
            'stbl',
            fullBox('stsd', 0, 0, u32(1), box('mp4a', zeros(6), u16(1), zeros(8), u16(s.channels, 16, 0, 0), u32(s.sampleRate * 0x10000), esds(s))),
            t.stts,
            ...t.rest,
          ),
        ),
      ),
    );
  };
  const moov = (dataAt: number, wide: boolean): Uint8Array =>
    box('moov', fullBox('mvhd', 0, 0, u32(0, 0, 1000, movieDuration, 0x00010000), u16(0x0100), zeros(10), MATRIX, zeros(24), u32(sound ? 3 : 2)), pictureTrak(dataAt, wide), ...(sound ? [soundTrak(sound, dataAt, wide)] : []));
  const ftyp = box('ftyp', enc.encode('isom'), u32(512), enc.encode('isom'), enc.encode('iso2'), enc.encode('avc1'), enc.encode('mp41'));
  // The chunks' offsets are after the movie box, whose size does not depend on their values (only on their width).
  const wide = ftyp.length + moov(0, false).length + mdatSize > 0xffffffff;
  const head = ftyp.length + moov(0, wide).length;
  const movie = moov(head + 8, wide);
  const out = new Uint8Array(head + mdatSize);
  out.set(ftyp, 0);
  out.set(movie, ftyp.length);
  const dv = new DataView(out.buffer);
  dv.setUint32(head, mdatSize);
  out.set(enc.encode('mdat'), head + 4);
  let at = head + 8;
  for (const c of chunks) {
    for (const d of c.data) {
      out.set(d, at);
      at += d.length;
    }
  }
  return out;
}

/** Samples of one track that are together in the file. */
interface Chunk {
  track: 0 | 1;
  data: Uint8Array[];
}

/** The elementary stream descriptor of an AAC track (ISO/IEC 14496-1): its `AudioSpecificConfig` and its bit rates. */
function esds(s: SoundTrack): Uint8Array {
  // A descriptor: its tag and its length in seven-bit groups.
  const descriptor = (tag: number, ...parts: Uint8Array[]): Uint8Array => {
    const n = parts.reduce((a, p) => a + p.length, 0);
    const out = new Uint8Array(5 + n);
    out.set([tag, 0x80 | ((n >> 21) & 0x7f), 0x80 | ((n >> 14) & 0x7f), 0x80 | ((n >> 7) & 0x7f), n & 0x7f]);
    let at = 5;
    for (const p of parts) {
      out.set(p, at);
      at += p.length;
    }
    return out;
  };
  const samples = s.packets.reduce((a, p) => a + p.samples, 0);
  const average = Math.round((s.packets.reduce((a, p) => a + p.data.length, 0) * 8 * s.sampleRate) / Math.max(1, samples));
  const peak = Math.round(s.packets.reduce((a, p) => Math.max(a, (p.data.length * 8 * s.sampleRate) / Math.max(1, p.samples)), 0));
  return fullBox(
    'esds',
    0,
    0,
    descriptor(
      3,
      u8(0, 2, 0), // ES id, no options
      // AAC (0x40), an audio stream, its buffer (of 24 bits: 6144 bits a channel, what AAC may keep) and its bit rates.
      descriptor(4, u8(0x40, 0x15, 0, (768 * s.channels) >> 8, (768 * s.channels) & 0xff), u32(peak, average), descriptor(5, s.description)),
      descriptor(6, u8(2)),
    ),
  );
}
