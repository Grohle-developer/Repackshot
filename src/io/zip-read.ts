// A small zip reader (phase K7): the entries of a zip held in memory, stored or deflated, by name. Written for the
// ambientCG material archives (a handful of JPGs); no zip64, no encryption, no streaming. Deflate goes through the
// platform's DecompressionStream, so nothing is added to the bundle.

export class ZipReadError extends Error {}

const u16 = (v: DataView, o: number) => v.getUint16(o, true);
const u32 = (v: DataView, o: number) => v.getUint32(o, true);

async function inflateRaw(data: Uint8Array): Promise<Uint8Array> {
  if (typeof DecompressionStream === 'undefined') throw new ZipReadError('no DecompressionStream');
  const stream = new Blob([data as Uint8Array<ArrayBuffer>]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** The names in a zip's central directory, in order. */
export function zipEntryNames(bytes: Uint8Array): string[] {
  return directory(bytes).map((e) => e.name);
}

interface Entry {
  name: string;
  method: number;
  compressed: number;
  size: number;
  offset: number;
}

function directory(bytes: Uint8Array): Entry[] {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let eocd = bytes.length - 22;
  while (eocd >= 0 && u32(v, eocd) !== 0x06054b50) eocd--;
  if (eocd < 0) throw new ZipReadError('not a zip');
  const count = u16(v, eocd + 10);
  let pos = u32(v, eocd + 16);
  const out: Entry[] = [];
  const dec = new TextDecoder();
  for (let i = 0; i < count; i++) {
    if (pos + 46 > bytes.length || u32(v, pos) !== 0x02014b50) throw new ZipReadError('damaged directory');
    const n = u16(v, pos + 28);
    out.push({
      name: dec.decode(bytes.subarray(pos + 46, pos + 46 + n)),
      method: u16(v, pos + 10),
      compressed: u32(v, pos + 20),
      size: u32(v, pos + 24),
      offset: u32(v, pos + 42),
    });
    pos += 46 + n + u16(v, pos + 30) + u16(v, pos + 32);
  }
  return out;
}

/** One entry's bytes, or null when the zip has none of that name. */
export async function readZipEntry(bytes: Uint8Array, name: string): Promise<Uint8Array | null> {
  const e = directory(bytes).find((x) => x.name === name);
  if (!e) return null;
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (e.offset + 30 > bytes.length || u32(v, e.offset) !== 0x04034b50) throw new ZipReadError('damaged entry');
  const start = e.offset + 30 + u16(v, e.offset + 26) + u16(v, e.offset + 28);
  const body = bytes.subarray(start, start + e.compressed);
  if (body.length !== e.compressed) throw new ZipReadError('truncated entry');
  let out: Uint8Array;
  if (e.method === 0) out = body.slice();
  else if (e.method === 8) out = await inflateRaw(body);
  else throw new ZipReadError(`unsupported method ${e.method}`);
  if (out.length !== e.size) throw new ZipReadError('entry size differs from the directory');
  return out;
}
