// The asset cache (io/assets.ts) on the origin private file system, from the page itself: `assets/<sha256>`, written
// with a writable stream (committed when it closes, so a download cut short leaves no half file). In the desktop
// window the OPFS lives in the window's own profile inside the data folder (Settings ▸ Storage counts it there). A
// browser without it (or without writable streams) gets null and the caller falls back to memory.

import { SHA256_RE } from '../core/sha256';
import type { AssetCache } from './assets';

interface Writable {
  write(data: Uint8Array): Promise<void>;
  close(): Promise<void>;
}
interface FileHandle {
  getFile(): Promise<File>;
  createWritable?(): Promise<Writable>;
}
interface DirHandle {
  getFileHandle(name: string, o?: { create?: boolean }): Promise<FileHandle>;
  removeEntry(name: string): Promise<void>;
}

const ROOT = 'assets';

/** The OPFS cache, or null where the browser has none that can be written from the page. */
export async function opfsAssetCache(): Promise<AssetCache | null> {
  try {
    const storage = (navigator as unknown as { storage?: { getDirectory?: () => Promise<{ getDirectoryHandle(n: string, o?: { create?: boolean }): Promise<DirHandle> }> } }).storage;
    if (!storage?.getDirectory) return null;
    const dir = await (await storage.getDirectory()).getDirectoryHandle(ROOT, { create: true });
    const probe = await dir.getFileHandle('.probe', { create: true });
    if (typeof probe.createWritable !== 'function') return null;
    await dir.removeEntry('.probe').catch(() => undefined);
    const ok = (sha: string) => SHA256_RE.test(sha);
    return {
      async get(sha) {
        if (!ok(sha)) return null;
        try {
          return new Uint8Array(await (await (await dir.getFileHandle(sha)).getFile()).arrayBuffer());
        } catch {
          return null;
        }
      },
      async put(sha, bytes) {
        if (!ok(sha)) return;
        const w = await (await dir.getFileHandle(sha, { create: true })).createWritable!();
        await w.write(bytes);
        await w.close();
      },
      async remove(sha) {
        if (ok(sha)) await dir.removeEntry(sha).catch(() => undefined);
      },
    };
  } catch {
    return null;
  }
}
