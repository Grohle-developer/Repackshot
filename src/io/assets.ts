// Downloading the interior assets on demand (phase K7): each file of an asset (src/data/assets.json) comes from its
// pinned URL, is checked against the size and the sha256 the catalogue records, and is kept in a cache by content
// (`<sha256>`): the browser's OPFS (io/assets-opfs.ts; on the desktop the window's own OPFS is inside the data folder)
// or memory when there is none. A cache hit is hashed again before it is used, so a damaged cache entry is a miss.
// Offline, what is cached still opens and what is not says so. No request carries anything but the URL and a plain
// Accept header: no cookies, no referrer, no user data.

import { sha256Hex } from '../core/sha256';
import { AssetError, type AssetsPort } from '../core/assets';
import type { AssetFile, TextureAsset } from '../data/assets';
import { readZipEntry } from './zip-read';

/** Where verified files are kept, by the sha256 of their bytes. */
export interface AssetCache {
  get(sha256: string): Promise<Uint8Array | null>;
  put(sha256: string, bytes: Uint8Array): Promise<void>;
  remove(sha256: string): Promise<void>;
}

/** A cache in memory (tests, and browsers without OPFS: it lasts until the page closes). */
export function memoryCache(): AssetCache & { size(): number } {
  const m = new Map<string, Uint8Array>();
  return {
    async get(sha) {
      return m.get(sha) ?? null;
    },
    async put(sha, bytes) {
      m.set(sha, bytes);
    },
    async remove(sha) {
      m.delete(sha);
    },
    size: () => m.size,
  };
}

export type AssetFetch = (url: string, init: { signal?: AbortSignal; headers?: Record<string, string>; credentials?: 'omit'; referrerPolicy?: 'no-referrer' }) => Promise<Response>;

export interface AssetsOptions {
  fetch: AssetFetch;
  cache: AssetCache;
  /** Defaults to `navigator.onLine` (true where there is no navigator). */
  online?: () => boolean;
}

async function sha256Of(bytes: Uint8Array): Promise<string> {
  const subtle = (globalThis as { crypto?: Crypto }).crypto?.subtle;
  if (subtle) {
    const d = await subtle.digest('SHA-256', bytes as Uint8Array<ArrayBuffer>);
    return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
  }
  return sha256Hex(bytes);
}

/** Checks the size and the hash a catalogue file pins; throws `size` or `sha256`. */
export async function verifyAssetFile(file: AssetFile, bytes: Uint8Array): Promise<void> {
  if (bytes.length !== file.bytes) throw new AssetError('size', file.path, `${file.path}: ${bytes.length} bytes, expected ${file.bytes}`);
  if ((await sha256Of(bytes)) !== file.sha256) throw new AssetError('sha256', file.path, `${file.path}: the sha256 is not the pinned one`);
}

/** A download read to the end, reporting the bytes as they arrive. */
async function readBody(res: Response, onBytes: (n: number) => void, signal?: AbortSignal): Promise<Uint8Array> {
  const reader = res.body?.getReader();
  if (!reader) {
    const all = new Uint8Array(await res.arrayBuffer());
    onBytes(all.length);
    return all;
  }
  const chunks: Uint8Array[] = [];
  let length = 0;
  for (;;) {
    if (signal?.aborted) throw new DOMException('aborted', 'AbortError');
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    length += value.length;
    onBytes(value.length);
  }
  const out = new Uint8Array(length);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.length;
  }
  return out;
}

export { AssetError };

export function createAssetsService(opts: AssetsOptions): AssetsPort {
  const online = opts.online ?? (() => (typeof navigator === 'undefined' ? true : navigator.onLine !== false));

  /** A cached file that is still the pinned one, or null (a damaged entry is removed). */
  async function cached(file: AssetFile): Promise<Uint8Array | null> {
    let bytes: Uint8Array | null = null;
    try {
      bytes = await opts.cache.get(file.sha256);
    } catch {
      return null;
    }
    if (!bytes) return null;
    try {
      await verifyAssetFile(file, bytes);
      return bytes;
    } catch {
      await opts.cache.remove(file.sha256).catch(() => undefined);
      return null;
    }
  }

  return {
    online,
    textureMaps,
    async isCached(asset) {
      for (const f of asset.files) if (!(await cached(f))) return false;
      return true;
    },
    async load(asset, o = {}) {
      const out = new Map<string, Uint8Array>();
      let done = 0;
      const total = asset.totalBytes;
      const report = (file: string, index: number) => o.onProgress?.({ file, index, count: asset.files.length, done, total });
      for (const [index, f] of asset.files.entries()) {
        if (o.signal?.aborted) throw new AssetError('cancelled', f.path);
        const hit = await cached(f);
        if (hit) {
          out.set(f.path, hit);
          done += f.bytes;
          report(f.path, index);
          continue;
        }
        if (!online()) throw new AssetError('offline', f.path);
        if (!/^https:\/\//.test(f.url)) throw new AssetError('http', f.path, `${f.path}: not an https address`);
        let res: Response;
        try {
          res = await opts.fetch(f.url, { ...(o.signal ? { signal: o.signal } : {}), headers: { Accept: '*/*' }, credentials: 'omit', referrerPolicy: 'no-referrer' });
        } catch (err) {
          if (o.signal?.aborted || (err instanceof DOMException && err.name === 'AbortError')) throw new AssetError('cancelled', f.path);
          throw new AssetError(online() ? 'network' : 'offline', f.path);
        }
        if (!res.ok) throw new AssetError('http', f.path, `${f.path}: HTTP ${res.status}`);
        const before = done;
        let bytes: Uint8Array;
        try {
          bytes = await readBody(
            res,
            (n) => {
              done += n;
              report(f.path, index);
            },
            o.signal,
          );
        } catch (err) {
          if (o.signal?.aborted || (err instanceof DOMException && err.name === 'AbortError')) throw new AssetError('cancelled', f.path);
          throw new AssetError(online() ? 'network' : 'offline', f.path);
        }
        // A file that is not the pinned one is never cached and never used.
        await verifyAssetFile(f, bytes);
        done = before + f.bytes;
        await opts.cache.put(f.sha256, bytes).catch(() => undefined);
        out.set(f.path, bytes);
        report(f.path, index);
      }
      return out;
    },
    async adopt(asset, bytes) {
      const f = asset.files.find((x) => x.bytes === bytes.length) ?? asset.files[0];
      await verifyAssetFile(f, bytes);
      await opts.cache.put(f.sha256, bytes).catch(() => undefined);
    },
  };
}

/** The three maps of a texture asset out of its zip, by slot. */
async function textureMaps(asset: TextureAsset, files: Map<string, Uint8Array>): Promise<{ color: Uint8Array; normal: Uint8Array; roughness: Uint8Array }> {
  const zip = files.get(asset.files[0].path);
  if (!zip) throw new AssetError('missing', asset.files[0].path);
  const read = async (slot: 'color' | 'normal' | 'roughness') => {
    const bytes = await readZipEntry(zip, asset.maps[slot]);
    if (!bytes) throw new AssetError('missing', asset.maps[slot]);
    return bytes;
  };
  return { color: await read('color'), normal: await read('normal'), roughness: await read('roughness') };
}
