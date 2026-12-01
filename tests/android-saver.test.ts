// The Android tablet app's saving (P9): the page hands a file to `RepackshotAndroid` in whole base64 pieces, the
// pieces put back together are the file, the name the app gave comes back, and a failure gives the piece up.

import { describe, expect, it } from 'vitest';
import { androidSaver, saveThroughAndroid, type AndroidSaver } from '../src/ui/dom';

function fakeApp(failAt = -1) {
  const files = new Map<number, { name: string; mime: string; parts: string[] }>();
  const done: { name: string; mime: string; bytes: Uint8Array }[] = [];
  const aborted: number[] = [];
  let next = 1;
  const saver: AndroidSaver = {
    begin: (name, mime) => (files.set(next, { name, mime, parts: [] }), next++),
    append: (id, b64) => {
      const f = files.get(id)!;
      if (f.parts.length === failAt) throw new Error('disk full');
      f.parts.push(b64);
    },
    finish: (id) => {
      const f = files.get(id)!;
      const parts = f.parts.map((p) => Uint8Array.from(atob(p), (c) => c.charCodeAt(0)));
      const bytes = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
      let at = 0;
      for (const p of parts) {
        bytes.set(p, at);
        at += p.length;
      }
      done.push({ name: f.name, mime: f.mime, bytes });
      return `${f.name.replace(/\.png$/, '')} (1).png`;
    },
    abort: (id) => void aborted.push(id),
  };
  return { saver, done, aborted, files };
}

describe('saving in the Android app', () => {
  it('is there only when the app gives it', () => {
    expect(androidSaver({})).toBeNull();
    expect(androidSaver(null)).toBeNull();
    expect(androidSaver({ RepackshotAndroid: { begin() {} } })).toBeNull();
    const { saver } = fakeApp();
    expect(androidSaver({ RepackshotAndroid: saver })).toBe(saver);
  });

  it('sends the file in whole base64 pieces that make the file again, and gives back the name it got', async () => {
    const { saver, done, files } = fakeApp();
    // Two pieces and a bit, with every byte value.
    const bytes = new Uint8Array(2 * 3 * 256 * 1024 + 1000).map((_, i) => (i * 7 + 3) & 0xff);
    const name = await saveThroughAndroid(saver, new Blob([bytes], { type: 'image/png' }), 'render.png');
    expect(name).toBe('render (1).png');
    expect(files.get(1)!.parts.length).toBe(3);
    // Every piece but the last is whole base64, with no padding inside the file.
    for (const p of files.get(1)!.parts.slice(0, -1)) expect(p.includes('=')).toBe(false);
    expect(done[0].name).toBe('render.png');
    expect(done[0].mime).toBe('image/png');
    // Compared byte by byte: a deep equality of 1.5 MB is slow.
    expect(done[0].bytes.length).toBe(bytes.length);
    expect(done[0].bytes.every((b, i) => b === bytes[i])).toBe(true);
  });

  it('an empty file is still a file; with no type it is octet-stream', async () => {
    const { saver, done } = fakeApp();
    await saveThroughAndroid(saver, new Blob([]), 'empty.bin');
    expect(done[0]).toMatchObject({ name: 'empty.bin', mime: 'application/octet-stream' });
    expect(done[0].bytes.length).toBe(0);
  });

  it('gives the file up when a piece fails, and says why', async () => {
    const { saver, aborted, done } = fakeApp(1);
    await expect(saveThroughAndroid(saver, new Blob([new Uint8Array(3 * 256 * 1024 * 2)]), 'big.exr')).rejects.toThrow('disk full');
    expect(aborted).toEqual([1]);
    expect(done).toEqual([]);
  });
});
