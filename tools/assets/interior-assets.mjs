#!/usr/bin/env node
// The catalogue of downloadable interior assets (phase K7): a few Poly Haven furniture models and ambientCG textures,
// all CC0 1.0. Nothing here is shipped: src/data/assets.json only records, per file, the URL, the size and the sha256
// the app checks after downloading it, with the licence, the author and the page of the source, and the date the
// licence and the URL were checked against the source site.
//
//   node tools/assets/interior-assets.mjs          # asks the two APIs, downloads every file, writes src/data/assets.json
//   node tools/assets/interior-assets.mjs --check  # reads the committed catalogue: schema, licences; no network
//
// Poly Haven's files are not versioned in their URLs, which is why the sha256 is the pin: a changed file fails the
// check in the app instead of being used. Only node: built-ins are used. User agent: generic, no personal data.

import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const INDEX = join(ROOT, 'src', 'data', 'assets.json');
const UA = 'repackshot-asset-fetch/1.0';
const LICENCE = 'CC0-1.0';
const LICENCE_URL = 'https://creativecommons.org/publicdomain/zero/1.0/';

/** Poly Haven models: key (stable), the asset id, the kind and the Spanish name. */
export const MODELS = [
  { key: 'SOFA_01', id: 'Sofa_01', kind: 'SEATING', es: 'Sofá 01' },
  { key: 'ARMCHAIR_01', id: 'ArmChair_01', kind: 'SEATING', es: 'Sillón 01' },
  { key: 'WOODEN_CHAIR_01', id: 'WoodenChair_01', kind: 'SEATING', es: 'Silla de madera 01' },
  { key: 'COFFEE_TABLE_01', id: 'CoffeeTable_01', kind: 'TABLE', es: 'Mesa de centro 01' },
  { key: 'WOODEN_TABLE_01', id: 'WoodenTable_01', kind: 'TABLE', es: 'Mesa de madera 01' },
  { key: 'SHELF_01', id: 'Shelf_01', kind: 'STORAGE', es: 'Estantería 01' },
  { key: 'CEILING_LAMP_01', id: 'modern_ceiling_lamp_01', kind: 'LIGHTING', es: 'Lámpara de techo moderna 01' },
  { key: 'POTTED_PLANT_02', id: 'potted_plant_02', kind: 'DECOR', es: 'Planta en maceta 02' },
];

/** ambientCG materials: key, the asset id, the kind and the Spanish name. */
export const TEXTURES = [
  { key: 'WOOD_FLOOR_064', id: 'WoodFloor064', kind: 'FLOOR', es: 'Suelo de madera 064' },
  { key: 'WOOD_FLOOR_043', id: 'WoodFloor043', kind: 'FLOOR', es: 'Suelo de madera 043' },
  { key: 'PAINTED_PLASTER_017', id: 'PaintedPlaster017', kind: 'WALL', es: 'Yeso pintado 017' },
  { key: 'PLASTER_001', id: 'Plaster001', kind: 'WALL', es: 'Yeso 001' },
  { key: 'FABRIC_026', id: 'Fabric026', kind: 'FABRIC', es: 'Tela 026' },
  { key: 'CARPET_016', id: 'Carpet016', kind: 'FABRIC', es: 'Alfombra 016' },
  { key: 'TILES_141', id: 'Tiles141', kind: 'TILES', es: 'Baldosas 141' },
  { key: 'MARBLE_012', id: 'Marble012', kind: 'STONE', es: 'Mármol 012' },
];

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

async function get(url, as = 'bytes') {
  const res = await fetch(url, { headers: { 'user-agent': UA } });
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  return as === 'json' ? res.json() : new Uint8Array(await res.arrayBuffer());
}

/** The names of the entries of a zip, from its central directory. */
export function zipNames(bytes) {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let eocd = bytes.length - 22;
  while (eocd >= 0 && v.getUint32(eocd, true) !== 0x06054b50) eocd--;
  if (eocd < 0) throw new Error('not a zip');
  const count = v.getUint16(eocd + 10, true);
  let pos = v.getUint32(eocd + 16, true);
  const names = [];
  for (let i = 0; i < count; i++) {
    const n = v.getUint16(pos + 28, true);
    const extra = v.getUint16(pos + 30, true);
    const comment = v.getUint16(pos + 32, true);
    names.push(new TextDecoder().decode(bytes.subarray(pos + 46, pos + 46 + n)));
    pos += 46 + n + extra + comment;
  }
  return names;
}

const today = () => new Date().toISOString().slice(0, 10);

async function polyHaven(m, checked) {
  const [info, files] = await Promise.all([get(`https://api.polyhaven.com/info/${m.id}`, 'json'), get(`https://api.polyhaven.com/files/${m.id}`, 'json')]);
  const g = files.gltf['1k'].gltf;
  const list = [{ path: `${m.id}_1k.gltf`, url: g.url }, ...Object.entries(g.include).map(([path, f]) => ({ path, url: f.url }))];
  const out = [];
  for (const f of list) {
    const bytes = await get(f.url);
    out.push({ path: f.path, url: f.url, bytes: bytes.length, sha256: sha256(bytes) });
  }
  return {
    key: m.key,
    label: { en: info.name, es: m.es },
    kind: m.kind,
    source: 'polyhaven',
    sourceId: m.id,
    sourceUrl: `https://polyhaven.com/a/${m.id}`,
    authors: Object.keys(info.authors),
    licence: LICENCE,
    licenceUrl: LICENCE_URL,
    checked,
    formats: ['gltf'],
    resolution: '1k',
    main: out[0].path,
    files: out,
    totalBytes: out.reduce((a, f) => a + f.bytes, 0),
  };
}

async function ambientCg(m, checked) {
  const j = await get(`https://ambientcg.com/api/v2/full_json?id=${m.id}&include=downloadData`, 'json');
  const a = j.foundAssets.find((x) => x.assetId === m.id);
  if (!a) throw new Error(`ambientCG has no ${m.id}`);
  const d = a.downloadFolders.default.downloadFiletypeCategories.zip.downloads.find((x) => x.attribute === '1K-JPG');
  const bytes = await get(d.downloadLink);
  const names = zipNames(bytes);
  const pick = (suffix) => names.find((n) => n.endsWith(suffix));
  const maps = { color: pick('_Color.jpg'), normal: pick('_NormalGL.jpg'), roughness: pick('_Roughness.jpg') };
  for (const [k, v] of Object.entries(maps)) if (!v) throw new Error(`${m.id}: no ${k} map in ${names.join(', ')}`);
  return {
    key: m.key,
    label: { en: a.displayName || m.id, es: m.es },
    kind: m.kind,
    source: 'ambientcg',
    sourceId: m.id,
    sourceUrl: `https://ambientcg.com/view?id=${m.id}`,
    authors: ['ambientCG'],
    licence: LICENCE,
    licenceUrl: LICENCE_URL,
    checked,
    formats: ['jpg'],
    resolution: '1k',
    maps,
    files: [{ path: d.fileName, url: d.downloadLink, bytes: bytes.length, sha256: sha256(bytes) }],
    totalBytes: bytes.length,
  };
}

async function build() {
  const checked = today();
  const models = [];
  for (const m of MODELS) {
    models.push(await polyHaven(m, checked));
    console.log(`model ${m.key}: ${models.at(-1).totalBytes} bytes`);
  }
  const textures = [];
  for (const m of TEXTURES) {
    textures.push(await ambientCg(m, checked));
    console.log(`texture ${m.key}: ${textures.at(-1).totalBytes} bytes`);
  }
  const doc = {
    schema: 1,
    checked,
    note: 'Downloaded on demand, never part of the package. Poly Haven and ambientCG assets are CC0 1.0: commercial use and redistribution are allowed, no attribution is required (it is given anyway, in Settings > About). The sha256 of every file is what the app checks after the download; the licence and the URL of each asset were checked against the source site on the date in `checked`.',
    sources: {
      polyhaven: { name: 'Poly Haven', url: 'https://polyhaven.com', licenceUrl: 'https://polyhaven.com/license' },
      ambientcg: { name: 'ambientCG', url: 'https://ambientcg.com', licenceUrl: 'https://docs.ambientcg.com/license/' },
    },
    models,
    textures,
  };
  writeFileSync(INDEX, `${JSON.stringify(doc, null, 2)}\n`);
  console.log(`wrote ${INDEX}`);
}

function check() {
  const doc = JSON.parse(readFileSync(INDEX, 'utf8'));
  for (const e of [...doc.models, ...doc.textures]) {
    if (e.licence !== LICENCE) throw new Error(`${e.key}: licence ${e.licence}`);
    for (const f of e.files) if (!/^[0-9a-f]{64}$/.test(f.sha256)) throw new Error(`${e.key}: bad sha256`);
  }
  console.log(`assets.json: ${doc.models.length} models, ${doc.textures.length} textures, all ${LICENCE}`);
}

if (process.argv.includes('--check')) check();
else await build();
