// A Debian package (.deb) written with Node only, like the other archives
// (archive.mjs): an `ar` archive holding `debian-binary`, `control.tar.gz`
// and `data.tar.gz` (deb(5)). Entries are sorted and carry one fixed time,
// so the same files give the same package bytes. No dpkg-deb is needed to
// build it; the tests read it back with an own `ar` reader and, when the
// machine has it, with `dpkg-deb`.

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { collect, targz } from './archive.mjs';

/** One member of an `ar` archive: the 60-byte header, the bytes, a newline to keep members on even offsets. */
function arMember(name, data, mtime) {
  if (Buffer.byteLength(name) > 16) throw new Error(`ar: member name too long: ${name}`);
  const field = (v, width) => {
    const s = String(v);
    if (s.length > width) throw new Error(`ar: field too long: ${s}`);
    return s.padEnd(width, ' ');
  };
  const header = Buffer.from(
    field(name, 16) + field(Math.floor(mtime.getTime() / 1000), 12) + field(0, 6) + field(0, 6) + field('100644', 8) + field(data.length, 10) + '`\n',
    'ascii',
  );
  return data.length % 2 === 1 ? [header, data, Buffer.from('\n')] : [header, data];
}

/** An `ar` archive of `[name, bytes]` members, in order. */
export function ar(members, mtime) {
  return Buffer.concat([Buffer.from('!<arch>\n', 'ascii'), ...members.flatMap(([name, data]) => arMember(name, data, mtime))]);
}

/** The members of an `ar` archive (for the tests and the release's own check). */
export function readAr(bytes) {
  const buf = Buffer.from(bytes);
  if (buf.subarray(0, 8).toString('ascii') !== '!<arch>\n') throw new Error('not an ar archive');
  const out = [];
  let at = 8;
  while (at + 60 <= buf.length) {
    const h = buf.subarray(at, at + 60).toString('ascii');
    if (h.slice(58, 60) !== '`\n') throw new Error(`ar: bad header at ${at}`);
    const name = h.slice(0, 16).trim().replace(/\/$/, '');
    const size = Number.parseInt(h.slice(48, 58).trim(), 10);
    out.push({ name, data: buf.subarray(at + 60, at + 60 + size) });
    at += 60 + size + (size % 2);
  }
  return out;
}

/** The `control` file: one `Field: value` per line; a long description continues on lines that start with a space. */
export function controlFile(fields) {
  const lines = [];
  for (const [key, value] of Object.entries(fields)) {
    if (value === undefined || value === null || value === '') continue;
    const [first, ...rest] = String(value).split('\n');
    lines.push(`${key}: ${first}`);
    for (const l of rest) lines.push(l.trim() === '' ? ' .' : ` ${l}`);
  }
  return `${lines.join('\n')}\n`;
}

/**
 * Writes a .deb from a staged root folder (`root` holds `opt/…`, `usr/…` as they are installed) and the
 * control fields. `md5sums` and `Installed-Size` are computed from the files; `modeOf` gives the mode of a
 * path inside the package (`./usr/bin/x`), else the file's own executable bit decides.
 */
export function deb({ root, control, mtime, modeOf = () => null, scripts = {} }) {
  const entries = collect(root, '.', modeOf);
  let bytes = 0;
  const sums = [];
  for (const e of entries) {
    if (e.dir) continue;
    const data = readFileSync(e.path);
    bytes += data.length;
    sums.push(`${createHash('md5').update(data).digest('hex')}  ${e.name.slice(2)}`);
  }
  const fields = { ...control, 'Installed-Size': String(Math.ceil(bytes / 1024)) };
  const controlEntries = [
    { name: './', dir: true, mode: 0o755 },
    { name: './control', text: controlFile(fields), mode: 0o644 },
    { name: './md5sums', text: `${sums.join('\n')}\n`, mode: 0o644 },
    ...Object.entries(scripts)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([name, text]) => ({ name: `./${name}`, text, mode: 0o755 })),
  ];
  return ar(
    [
      ['debian-binary', Buffer.from('2.0\n', 'ascii')],
      ['control.tar.gz', targz(controlEntries, mtime)],
      ['data.tar.gz', targz(entries, mtime)],
    ],
    mtime,
  );
}
