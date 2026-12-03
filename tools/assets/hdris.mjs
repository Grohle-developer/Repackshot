#!/usr/bin/env node
// The preloaded HDRI library: the few Poly Haven panoramas the app ships in
// public/hdris/ (phase E5's own file reader; the recipes of src/data are the
// procedural ones and stay).
//
// Every file is CC0 1.0 (Poly Haven's own licence, which allows redistribution,
// including inside a product that is sold): the provenance of each one (id,
// authors, source URL, resolution, bytes, md5 of the source and sha256 of the
// file as committed) is written to src/data/hdris.json, which is the only place
// the interface reads it from. Nothing here is downloaded at build time by CI:
// the files are committed, and `--check` verifies them offline.
//
//   node tools/assets/hdris.mjs            # downloads what is missing, writes the index and the thumbnails
//   node tools/assets/hdris.mjs --force    # downloads everything again (a new Poly Haven version of a file)
//   node tools/assets/hdris.mjs --thumbs   # only regenerates the thumbnails
//   node tools/assets/hdris.mjs --check    # verifies the committed files against the index; no network
//
// The thumbnails are made here from the HDR pixels themselves (decode → tone map
// → 2:1 equirectangular preview), so no picture of Poly Haven's own gallery (which
// is not CC0) is ever committed. Only node: built-ins are used.

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const OUT = join(ROOT, 'public', 'hdris');
const INDEX = join(ROOT, 'src', 'data', 'hdris.json');

/**
 * The library. `key` is a stable catalogue key (src/data/hdris.ts labels it and
 * the interface lists it in that order); `asset` is the Poly Haven id and
 * `resolution` the file that is shipped.
 *
 * The resolution is a judgement call per role: 2k where the panorama is read in
 * reflections (the three studio rigs a hard, a soft and a window-light product
 * shot use), 1k where it mostly fills the frame or lights a room (a sky is
 * smooth, and the interiors are soft). 1k is 1024 × 512, 2k is 2048 × 1024, and
 * the engine decodes 4096 × 2048 at most (docs/ROADMAP.md, E5).
 */
export const ASSETS = [
  { key: 'HARD_STUDIO', asset: 'studio_small_03', resolution: '2k' },
  { key: 'SOFT_STUDIO', asset: 'studio_small_08', resolution: '2k' },
  { key: 'DAYLIGHT_STUDIO', asset: 'brown_photostudio_02', resolution: '2k' },
  { key: 'LOFT_STUDIO', asset: 'photo_studio_loft_hall', resolution: '1k' },
  { key: 'WINDOW_HALL', asset: 'studio_country_hall', resolution: '1k' },
  { key: 'ROOM', asset: 'lebombo', resolution: '1k' },
  { key: 'DAYLIGHT_SKY', asset: 'kloofendal_48d_partly_cloudy_puresky', resolution: '1k' },
  { key: 'SUNSET_SKY', asset: 'belfast_sunset_puresky', resolution: '1k' },
];

export const LICENCE = 'CC0-1.0';
export const THUMB_WIDTH = 256;

const UA = 'repackshot-hdri-fetch/1.0 (+https://github.com/Grohle-developer/Repackshot)';

/** `HARD_STUDIO` → `hard-studio` (the file name, stable once shipped). */
export const fileBase = (key) => key.toLowerCase().replace(/_/g, '-');

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const md5 = (bytes) => createHash('md5').update(bytes).digest('hex');

// --------------------------------------------------------------------------- Radiance RGBE

/**
 * Decodes a flat or run-length coded RGBE file (`-Y h +X w` or `+Y h +X w`) into
 * linear floats, rows from the top. It is the same subset src/io/hdri.ts and the
 * engine read; a file outside it stops the script instead of being thumbnailed
 * wrongly.
 */
export function decodeHdr(bytes) {
  const text = (a, b) => String.fromCharCode(...bytes.subarray(a, b));
  if (!(text(0, 10) === '#?RADIANCE' || text(0, 6) === '#?RGBE')) throw new Error('not a Radiance file');
  let pos = 0;
  // The header: lines up to an empty one.
  for (;;) {
    let end = pos;
    while (end < bytes.length && bytes[end] !== 0x0a) end++;
    const line = text(pos, end);
    pos = end + 1;
    if (line === '') break;
    if (pos > 1 << 16) throw new Error('no header end');
  }
  const m = /^([-+])([XY]) (\d+) ([-+])([XY]) (\d+)$/.exec(text(pos, Math.min(bytes.length, pos + 64)).split('\n')[0].trim());
  if (!m) throw new Error('unsupported resolution line');
  const height = Number(m[3]);
  const width = Number(m[6]);
  const topDown = m[2] === 'Y' ? m[1] === '-' : m[5] === '+';
  pos += text(pos, Math.min(bytes.length, pos + 64)).indexOf('\n') + 1;
  const rgb = new Float32Array(width * height * 3);
  const scanline = new Uint8Array(width * 4);
  const channel = new Uint8Array(width);
  for (let y = 0; y < height; y++) {
    // New-style run-length coding: a 2, 2, hi, lo scanline header and then four
    // channels, each its own runs (not interleaved pixels).
    if (bytes[pos] === 2 && bytes[pos + 1] === 2 && (bytes[pos + 2] << 8) + bytes[pos + 3] === width && width >= 8 && width < 32768) {
      pos += 4;
      for (let c = 0; c < 4; c++) {
        let x = 0;
        while (x < width) {
          const n = bytes[pos++];
          if (n > 128) {
            const v = bytes[pos++];
            for (let i = 0; i < n - 128 && x < width; i++) channel[x++] = v;
          } else {
            for (let i = 0; i < n; i++) channel[x++] = bytes[pos++];
          }
        }
        for (let x2 = 0; x2 < width; x2++) scanline[x2 * 4 + c] = channel[x2];
      }
    } else {
      scanline.set(bytes.subarray(pos, pos + width * 4));
      pos += width * 4;
    }
    const row = topDown ? y : height - 1 - y;
    for (let x = 0; x < width; x++) {
      const e = scanline[x * 4 + 3];
      const f = e === 0 ? 0 : 2 ** (e - 136);
      const at = (row * width + x) * 3;
      rgb[at] = scanline[x * 4] * f;
      rgb[at + 1] = scanline[x * 4 + 1] * f;
      rgb[at + 2] = scanline[x * 4 + 2] * f;
    }
  }
  return { width, height, rgb };
}

// --------------------------------------------------------------------------- Thumbnail

/** A 2:1 preview of the panorama, tone mapped: the picture the library shows. */
export function thumbnail({ width, height, rgb }, outWidth = THUMB_WIDTH) {
  // A 2:1 picture of the middle band (the horizon, where a product shot looks), not the whole sphere.
  const outHeight = Math.max(1, Math.round(outWidth / 2));
  const bandHeight = Math.max(1, Math.min(height, Math.round(width / 2)));
  const top = Math.max(0, Math.round((height - bandHeight) / 2));
  const sx = width / outWidth;
  const sy = bandHeight / outHeight;
  const pixels = new Uint8Array(outWidth * outHeight * 3);
  // Exposure from the geometric mean of the luminance (Reinhard's key), so a
  // dim interior and a noon sky both read, then a shoulder so the sun does not
  // turn into a white disc.
  let logSum = 0;
  let n = 0;
  for (let i = 0; i < rgb.length; i += 3) {
    const l = 0.2126 * rgb[i] + 0.7152 * rgb[i + 1] + 0.0722 * rgb[i + 2];
    if (l > 1e-4) {
      logSum += Math.log(l);
      n++;
    }
  }
  const key = n > 0 ? Math.exp(logSum / n) : 0.18;
  const exposure = 0.18 / Math.max(key, 1e-4);
  const white = 6;
  const tone = (v) => {
    const x = v * exposure;
    const y = (x * (1 + x / (white * white))) / (1 + x);
    return Math.round(clamp01(Math.pow(clamp01(y), 1 / 2.2)) * 255);
  };
  for (let y = 0; y < outHeight; y++) {
    const y0 = top + Math.floor(y * sy);
    const y1 = Math.min(height, Math.max(y0 + 1, top + Math.floor((y + 1) * sy)));
    for (let x = 0; x < outWidth; x++) {
      const x0 = Math.floor(x * sx);
      const x1 = Math.max(x0 + 1, Math.floor((x + 1) * sx));
      let r = 0;
      let g = 0;
      let b = 0;
      let c = 0;
      for (let yy = y0; yy < y1; yy++) {
        for (let xx = x0; xx < Math.min(width, x1); xx++) {
          const at = (yy * width + xx) * 3;
          r += rgb[at];
          g += rgb[at + 1];
          b += rgb[at + 2];
          c++;
        }
      }
      const at = (y * outWidth + x) * 3;
      pixels[at] = tone(r / c);
      pixels[at + 1] = tone(g / c);
      pixels[at + 2] = tone(b / c);
    }
  }
  return { width: outWidth, height: outHeight, pixels };
}

const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);

// --------------------------------------------------------------------------- PNG (RGB, 8 bits)

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

const crc32 = (bytes) => {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};

const chunk = (type, data) => {
  const out = new Uint8Array(12 + data.length);
  const v = new DataView(out.buffer);
  v.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  const crcInput = out.subarray(4, 8 + data.length);
  v.setUint32(8 + data.length, crc32(crcInput));
  return out;
};

/** Encodes 8-bit RGB (rows from the top, no filter) as a PNG. */
export function encodePngRgb({ width, height, pixels }) {
  const ihdr = new Uint8Array(13);
  const v = new DataView(ihdr.buffer);
  v.setUint32(0, width);
  v.setUint32(4, height);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // colour type: truecolour
  const raw = new Uint8Array((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (width * 3 + 1)] = 0; // filter: none
    raw.set(pixels.subarray(y * width * 3, (y + 1) * width * 3), y * (width * 3 + 1) + 1);
  }
  const idat = deflateSync(raw, { level: 9, memLevel: 9 });
  const parts = [
    new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', idat),
    chunk('IEND', new Uint8Array(0)),
  ];
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

// --------------------------------------------------------------------------- Poly Haven

async function getJson(url) {
  const res = await fetch(url, { headers: { 'user-agent': UA } });
  if (!res.ok) throw new Error(`${url}: ${res.status}`);
  return res.json();
}

async function getBytes(url) {
  const res = await fetch(url, { headers: { 'user-agent': UA } });
  if (!res.ok) throw new Error(`${url}: ${res.status}`);
  return new Uint8Array(await res.arrayBuffer());
}

/** The public metadata of an asset: authors and the file of a resolution. */
async function describe(spec) {
  const files = await getJson(`https://api.polyhaven.com/files/${spec.asset}`);
  const hdr = files.hdri?.[spec.resolution]?.hdr;
  if (!hdr) throw new Error(`${spec.asset}: no ${spec.resolution} HDR`);
  const asset = await getJson(`https://api.polyhaven.com/info/${spec.asset}`);
  return { url: hdr.url, sourceBytes: hdr.size, sourceMd5: hdr.md5, authors: asset.authors ?? {} };
}

// --------------------------------------------------------------------------- Index

const readIndex = () => (existsSync(INDEX) ? JSON.parse(readFileSync(INDEX, 'utf8')) : { assets: [] });

function writeIndex(entries) {
  const index = {
    generator: 'tools/assets/hdris.mjs',
    licence: LICENCE,
    source: 'https://polyhaven.com',
    note: 'Poly Haven assets are CC0 1.0: commercial use and redistribution are allowed, no attribution is required. sha256 is of the file in public/hdris; md5 is Poly Haven\'s own, of the file as downloaded.',
    assets: entries,
  };
  writeFileSync(INDEX, `${JSON.stringify(index, null, 2)}\n`);
}

// --------------------------------------------------------------------------- Modes

function check() {
  const index = readIndex();
  const failures = [];
  if (index.assets.length !== ASSETS.length) failures.push(`the index has ${index.assets.length} assets, the list ${ASSETS.length}`);
  for (const spec of ASSETS) {
    const entry = index.assets.find((a) => a.id === spec.key);
    if (!entry) {
      failures.push(`${spec.key}: not in the index`);
      continue;
    }
    if (entry.polyhaven !== spec.asset) failures.push(`${spec.key}: the index says ${entry.polyhaven}, the list ${spec.asset}`);
    const file = join(OUT, entry.file);
    if (!existsSync(file)) {
      failures.push(`${spec.key}: ${entry.file} is missing`);
      continue;
    }
    const bytes = new Uint8Array(readFileSync(file));
    if (bytes.length !== entry.bytes) failures.push(`${spec.key}: ${bytes.length} bytes, the index says ${entry.bytes}`);
    if (sha256(bytes) !== entry.sha256) failures.push(`${spec.key}: sha256 does not match the index`);
    if (md5(bytes) !== entry.md5) failures.push(`${spec.key}: md5 does not match Poly Haven's`);
    const thumbFile = join(OUT, entry.thumb);
    if (!existsSync(thumbFile)) failures.push(`${spec.key}: ${entry.thumb} is missing`);
  }
  if (failures.length > 0) {
    console.error(`hdris: ${failures.length} problem(s)`);
    for (const f of failures) console.error(`  ${f}`);
    process.exit(1);
  }
  console.log(`hdris: ${ASSETS.length} files verified`);
}

async function build({ force = false, thumbsOnly = false }) {
  mkdirSync(OUT, { recursive: true });
  const previous = readIndex().assets;
  const entries = [];
  for (const spec of ASSETS) {
    const base = fileBase(spec.key);
    const file = `${base}.hdr`;
    const thumb = `${base}.png`;
    const known = previous.find((a) => a.id === spec.key);
    const have = existsSync(join(OUT, file)) && !force && known?.polyhaven === spec.asset;
    let bytes;
    if (thumbsOnly) {
      if (!existsSync(join(OUT, file))) throw new Error(`${file} is missing: run without --thumbs`);
      bytes = new Uint8Array(readFileSync(join(OUT, file)));
    } else if (have) {
      bytes = new Uint8Array(readFileSync(join(OUT, file)));
      console.log(`hdris: ${file} is there`);
    } else {
      const info = await describe(spec);
      process.stdout.write(`hdris: downloading ${file} (${(info.sourceBytes / 1048576).toFixed(1)} MB)… `);
      bytes = await getBytes(info.url);
      if (info.sourceBytes !== bytes.length) throw new Error(`${file}: ${bytes.length} bytes, Poly Haven said ${info.sourceBytes}`);
      if (md5(bytes) !== info.sourceMd5) throw new Error(`${file}: md5 does not match Poly Haven's`);
      writeFileSync(join(OUT, file), bytes);
      console.log('ok');
    }
    const decoded = decodeHdr(bytes);
    writeFileSync(join(OUT, thumb), encodePngRgb(thumbnail(decoded)));
    const entry = {
      id: spec.key,
      polyhaven: spec.asset,
      file,
      thumb,
      width: decoded.width,
      height: decoded.height,
      bytes: bytes.length,
      sha256: sha256(bytes),
      md5: md5(bytes),
      resolution: spec.resolution,
      authors: (known?.polyhaven === spec.asset && known.authors) || null,
      licence: LICENCE,
      sourceUrl: `https://polyhaven.com/a/${spec.asset}`,
    };
    if (!entry.authors) {
      const asset = await getJson(`https://api.polyhaven.com/info/${spec.asset}`);
      entry.authors = asset.authors ?? {};
    }
    entries.push(entry);
  }
  writeIndex(entries);
  console.log(`hdris: ${entries.length} assets -> public/hdris and src/data/hdris.json`);
}

const arg = process.argv[2];
const isCli = process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isCli) {
  if (arg === '--check') {
    check();
  } else {
    await build({ force: arg === '--force', thumbsOnly: arg === '--thumbs' });
  }
}
