// The Debian package of the release (packaging/lib/deb.mjs, phase P7): an `ar` archive with debian-binary,
// control.tar.gz and data.tar.gz in that order; the control file with its computed fields; the files under
// their install paths with their modes; the same bytes for the same files; and, where the machine has dpkg,
// dpkg-deb itself reads it.

import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { afterAll, describe, expect, it } from 'vitest';
import { controlFile, deb, readAr } from '../packaging/lib/deb.mjs';

interface TarEntry {
  name: string;
  mode: number;
  type: string;
  data: Uint8Array;
}

const text = (b: Uint8Array) => new TextDecoder().decode(b);
const same = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((x, i) => x === b[i]);

/** The entries of an uncompressed ustar archive. */
function untar(buf: Uint8Array): TarEntry[] {
  const out: TarEntry[] = [];
  for (let at = 0; at + 512 <= buf.length; ) {
    const h = buf.subarray(at, at + 512);
    if (h.every((b) => b === 0)) break;
    const str = (from: number, len: number) => text(h.subarray(from, from + len)).replace(/\0.*$/s, '');
    const prefix = str(345, 155);
    const name = prefix ? `${prefix}/${str(0, 100)}` : str(0, 100);
    const size = Number.parseInt(str(124, 12).trim() || '0', 8);
    out.push({ name, mode: Number.parseInt(str(100, 8).trim(), 8), type: str(156, 1), data: buf.subarray(at + 512, at + 512 + size) });
    at += 512 + Math.ceil(size / 512) * 512;
  }
  return out;
}

const dir = mkdtempSync(join(tmpdir(), 'repackshot-deb-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function build(): Uint8Array {
  const root = join(dir, 'root');
  rmSync(root, { recursive: true, force: true });
  mkdirSync(join(root, 'opt', 'repackshot', 'app'), { recursive: true });
  mkdirSync(join(root, 'usr', 'bin'), { recursive: true });
  writeFileSync(join(root, 'opt', 'repackshot', 'repackshot'), 'binary');
  writeFileSync(join(root, 'opt', 'repackshot', 'app', 'index.html'), '<!doctype html>');
  writeFileSync(join(root, 'usr', 'bin', 'repackshot'), '#!/bin/sh\nexec /opt/repackshot/repackshot "$@"\n');
  const exec = new Set(['./opt/repackshot/repackshot', './usr/bin/repackshot']);
  return deb({
    root,
    mtime: new Date(1767225600 * 1000),
    modeOf: (rel: string) => (exec.has(rel) ? 0o755 : 0o644),
    control: { Package: 'repackshot', Version: '0.1.29', Architecture: 'amd64', Maintainer: 'Grohle <https://example.invalid>', Description: 'Product renderer\nFirst line.\n\nAfter a blank line.' },
  });
}

describe('the .deb', () => {
  it('is an ar archive with debian-binary, control.tar.gz and data.tar.gz, in that order', () => {
    const members = readAr(build());
    expect(members.map((m) => m.name)).toEqual(['debian-binary', 'control.tar.gz', 'data.tar.gz']);
    expect(text(members[0].data)).toBe('2.0\n');
  });

  it('writes the control file with Installed-Size and md5sums of every file', () => {
    const [, control] = readAr(build());
    const entries = untar(gunzipSync(control.data));
    const body = text(entries.find((e) => e.name === './control')!.data);
    expect(body).toContain('Package: repackshot\n');
    expect(body).toContain('Version: 0.1.29\n');
    expect(body).toMatch(/^Installed-Size: 1$/m);
    // A long description: continuation lines start with a space, a blank one is " .".
    expect(body).toContain('Description: Product renderer\n First line.\n .\n After a blank line.\n');
    const sums = text(entries.find((e) => e.name === './md5sums')!.data).trim().split('\n');
    expect(sums.map((l) => l.split('  ')[1]).sort()).toEqual(['opt/repackshot/app/index.html', 'opt/repackshot/repackshot', 'usr/bin/repackshot']);
  });

  it('puts every file under its install path with its mode', () => {
    const [, , data] = readAr(build());
    const entries = untar(gunzipSync(data.data));
    const modeOf = (name: string) => entries.find((e) => e.name === name)?.mode;
    expect(modeOf('./opt/repackshot/repackshot')).toBe(0o755);
    expect(modeOf('./usr/bin/repackshot')).toBe(0o755);
    expect(modeOf('./opt/repackshot/app/index.html')).toBe(0o644);
    expect(entries.find((e) => e.name === './opt/repackshot/app/')?.type).toBe('5');
  });

  it('gives the same bytes for the same files', () => {
    expect(same(build(), build())).toBe(true);
  });

  it('is read by dpkg-deb, where the machine has it', () => {
    if (spawnSync('dpkg-deb', ['--version']).status !== 0) return;
    const file = join(dir, 'repackshot_0.1.29_amd64.deb');
    writeFileSync(file, build());
    const info = spawnSync('dpkg-deb', ['--field', file, 'Package', 'Version', 'Architecture'], { encoding: 'utf8' });
    expect(info.status, info.stderr).toBe(0);
    expect(info.stdout).toContain('Package: repackshot');
    const list = spawnSync('dpkg-deb', ['--contents', file], { encoding: 'utf8' });
    expect(list.status, list.stderr).toBe(0);
    expect(list.stdout).toMatch(/-rwxr-xr-x root\/root .* \.\/usr\/bin\/repackshot/);
    // Unpacked, the files are where they are installed.
    const out = join(dir, 'unpacked');
    expect(spawnSync('dpkg-deb', ['--extract', file, out]).status).toBe(0);
    expect(spawnSync('test', ['-x', join(out, 'usr', 'bin', 'repackshot')]).status).toBe(0);
  });

  it('writes fields in order and skips empty ones', () => {
    expect(controlFile({ A: '1', B: '', C: undefined, D: 'x' })).toBe('A: 1\nD: x\n');
  });
});
