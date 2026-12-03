// When the sound of a video file begins (phase N7). A browser decodes the sound of a file into samples
// (`decodeAudioData`) and forgets where in the file they began: a recorder that starts its sound track half a second
// after the picture would come in half a second early. This reads that instant from the container, and nothing else:
//
//   MP4   the edit list of the sound track (ISO/IEC 14496-12, `elst`): an empty edit is how late it begins. With one,
//         browsers keep the encoder's delay in the decoded samples (`media_time` of the edit after it), so it is taken
//         away; without one they cut it themselves;
//   WebM  the time of the sound track's first block (Matroska, RFC 9559).
//
// Anything it does not know, or that is not there, is 0: the sound starts with the file. Own code, no library.

type Read = (from: number, to: number) => Promise<Uint8Array>;

const u32 = (b: Uint8Array, at: number): number => (at + 4 <= b.length ? new DataView(b.buffer, b.byteOffset + at, 4).getUint32(0) : 0);
const i32 = (b: Uint8Array, at: number): number => (at + 4 <= b.length ? new DataView(b.buffer, b.byteOffset + at, 4).getInt32(0) : 0);
const u64 = (b: Uint8Array, at: number): number => u32(b, at) * 2 ** 32 + u32(b, at + 4);
const tag = (b: Uint8Array, at: number): string => String.fromCharCode(...b.subarray(at, at + 4));

/** The boxes directly inside `b` from `at` on. */
function boxes(b: Uint8Array, at = 0): { type: string; data: Uint8Array }[] {
  const out: { type: string; data: Uint8Array }[] = [];
  while (at + 8 <= b.length) {
    let size = u32(b, at);
    let head = 8;
    if (size === 1) {
      size = u64(b, at + 8);
      head = 16;
    } else if (size === 0) size = b.length - at;
    if (size < head || at + size > b.length) break;
    out.push({ type: tag(b, at + 4), data: b.subarray(at + head, at + size) });
    at += size;
  }
  return out;
}
const inside = (b: Uint8Array, type: string): Uint8Array | null => boxes(b).find((x) => x.type === type)?.data ?? null;

/** The seconds an MP4's sound track begins after its file does. */
async function mp4Start(size: number, read: Read): Promise<number> {
  // The movie box may be at the end: the boxes before it are stepped over by their size.
  let at = 0;
  let moov: Uint8Array | null = null;
  while (at + 8 <= size) {
    const head = await read(at, Math.min(size, at + 16));
    let len = u32(head, 0);
    let skip = 8;
    if (len === 1) {
      len = u64(head, 8);
      skip = 16;
    } else if (len === 0) len = size - at;
    if (len < skip) return 0;
    if (tag(head, 4) === 'moov') {
      if (len > 64 * 1024 * 1024) return 0;
      moov = await read(at + skip, Math.min(size, at + len));
      break;
    }
    at += len;
  }
  if (!moov) return 0;
  const mvhd = inside(moov, 'mvhd');
  const movieScale = mvhd ? u32(mvhd, mvhd[0] === 1 ? 20 : 12) : 0;
  for (const trak of boxes(moov).filter((x) => x.type === 'trak')) {
    const mdia = inside(trak.data, 'mdia');
    const hdlr = mdia && inside(mdia, 'hdlr');
    const mdhd = mdia && inside(mdia, 'mdhd');
    if (!hdlr || !mdhd || tag(hdlr, 8) !== 'soun') continue;
    const mediaScale = u32(mdhd, mdhd[0] === 1 ? 20 : 12);
    const edts = inside(trak.data, 'edts');
    const elst = edts && inside(edts, 'elst');
    if (!elst || !movieScale || !mediaScale) return 0;
    const wide = elst[0] === 1;
    const row = wide ? 20 : 12;
    let late = 0;
    for (let i = 0; i < Math.min(u32(elst, 4), 8); i++) {
      const o = 8 + i * row;
      const duration = wide ? u64(elst, o) : u32(elst, o);
      const high = i32(elst, o + (wide ? 8 : 4));
      if (high === -1) late += duration / movieScale;
      else return late > 0 ? late - (wide ? u64(elst, o + 8) : high) / mediaScale : 0;
    }
    return late;
  }
  return 0;
}

/** An EBML number at `at`: an id (its marker kept) or a size (-1: unknown), and how many bytes it takes. */
function vint(b: Uint8Array, at: number, id: boolean): { v: number; len: number } | null {
  const first = b[at];
  if (first === undefined || first === 0) return null;
  let len = 1;
  while (!(first & (0x80 >> (len - 1)))) len++;
  if (at + len > b.length) return null;
  let v = id ? first : first & (0xff >> len);
  let ones = v === 0xff >> len;
  for (let i = 1; i < len; i++) {
    v = v * 256 + b[at + i];
    ones &&= b[at + i] === 0xff;
  }
  return { v: !id && ones ? -1 : v, len };
}

/** The seconds a WebM's sound track begins after its file does: the time of its first block, in the first megabytes. */
async function webmStart(size: number, read: Read): Promise<number> {
  const b = await read(0, Math.min(size, 8 * 1024 * 1024));
  let scale = 1e6;
  let cluster = 0;
  let sound = -1;
  let number = -1;
  // The elements whose content is more elements: Segment, Info, Tracks, TrackEntry, Cluster, BlockGroup.
  const open = new Set([0x18538067, 0x1549a966, 0x1654ae6b, 0xae, 0x1f43b675, 0xa0]);
  const uint = (from: number, len: number): number => b.subarray(from, from + len).reduce((a, v) => a * 256 + v, 0);
  let at = 0;
  while (at < b.length) {
    const id = vint(b, at, true);
    const len = id && vint(b, at + id.len, false);
    if (!id || !len) return 0;
    const data = at + id.len + len.len;
    if (open.has(id.v)) {
      at = data;
      continue;
    }
    if (len.v < 0) return 0;
    if (id.v === 0x2ad7b1) scale = uint(data, len.v);
    else if (id.v === 0xd7) number = uint(data, len.v);
    else if (id.v === 0x83 && uint(data, len.v) === 2 && sound < 0) sound = number;
    else if (id.v === 0xe7) cluster = uint(data, len.v);
    else if (id.v === 0xa3 || id.v === 0xa1) {
      const track = vint(b, data, false);
      if (track && track.v === sound) {
        const o = data + track.len;
        const rel = ((b[o] << 8) | b[o + 1]) << 16 >> 16;
        return Math.max(0, ((cluster + rel) * scale) / 1e9);
      }
    }
    at = data + len.v;
  }
  return 0;
}

/** When the sound of a file begins, seconds of the file; 0 for anything this does not read. */
export async function soundStartOf(file: Blob): Promise<number> {
  const read: Read = async (from, to) => new Uint8Array(await file.slice(from, to).arrayBuffer());
  try {
    const head = await read(0, Math.min(file.size, 12));
    const start = u32(head, 0) === 0x1a45dfa3 ? await webmStart(file.size, read) : tag(head, 4) === 'ftyp' ? await mp4Start(file.size, read) : 0;
    return Number.isFinite(start) ? start : 0;
  } catch {
    return 0;
  }
}
