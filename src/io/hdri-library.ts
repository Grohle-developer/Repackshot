// The bytes of a preloaded HDRI (public/hdris/), for the library in the
// Environment section. The files ship with the app, so this is a local read (the
// browser's cache serves the second one); the catalogue's size is checked before
// the bytes go to the reader, which is what catches a half-copied file.
//
// The reader itself is src/io/hdri.ts, the same one *Load HDRI…* uses: a library
// entry and a file the person picks end up as the same ImageRef.

import { hdriLibrary, type HdriLibraryEntry } from '../data/hdris';

/** What the section calls to get the bytes: the port keeps this module testable. */
export type Fetcher = (url: string) => Promise<Response>;

const cache = new Map<string, Uint8Array>();
const pending = new Map<string, Promise<Uint8Array>>();

/** The bytes of a library entry, read once per session. */
export async function fetchHdriBytes(entry: HdriLibraryEntry, fetcher: Fetcher = (u) => fetch(u)): Promise<Uint8Array> {
  const hit = cache.get(entry.file);
  if (hit) return hit;
  const known = pending.get(entry.file);
  if (known) return known;
  const base = typeof import.meta.env?.BASE_URL === 'string' ? import.meta.env.BASE_URL : '/';
  const job = (async () => {
    try {
      const res = await fetcher(`${base}hdris/${entry.file}`);
      if (!res.ok) throw new Error(`${entry.file}: ${res.status}`);
      const bytes = new Uint8Array(await res.arrayBuffer());
      if (bytes.length !== entry.bytes) throw new Error(`${entry.file}: ${bytes.length} bytes, the catalogue says ${entry.bytes}`);
      cache.set(entry.file, bytes);
      return bytes;
    } finally {
      pending.delete(entry.file);
    }
  })();
  pending.set(entry.file, job);
  return job;
}

/** The library entry of a key, or undefined when the catalogue has none. */
export function libraryEntry(key: string): HdriLibraryEntry | undefined {
  return hdriLibrary(key);
}

/** Forgets what was read (a test, or a project replaced). */
export function clearHdriCache(): void {
  cache.clear();
}
