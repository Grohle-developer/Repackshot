// Phase K7: the downloadable sample assets (src/data/assets.json). The schema and the licences of the catalogue, every
// entry with its licence, source, size and sha256, the download that rejects a tampered file (a fake fetch), the cache
// hit and miss, the offline message, the zip of a texture, that nothing of it is bundled in dist/ or the repository's
// files, and the strings in both languages.

import { spawnSync } from 'node:child_process';
import { deflateSync } from 'node:zlib';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { AssetError, type AssetProgress } from '../src/core/assets';
import { sha256Hex } from '../src/core/sha256';
import { ALLOWED_ASSET_LICENCES, ASSETS, allAssets, modelAsset, textureAsset, type AnyAsset, type ModelAsset, type TextureAsset } from '../src/data/assets';
import { createAssetsService, memoryCache, verifyAssetFile, type AssetFetch } from '../src/io/assets';
import { zipStore } from '../src/io/zip';
import { readZipEntry, zipEntryNames } from '../src/io/zip-read';
import { STRINGS } from '../src/ui/strings';
import { assetErrorText } from '../src/ui/asset-commands';

const HOSTS: Record<string, { page: string; files: string[] }> = {
  polyhaven: { page: 'https://polyhaven.com/a/', files: ['https://dl.polyhaven.org/'] },
  ambientcg: { page: 'https://ambientcg.com/view?id=', files: ['https://ambientcg.com/get?file='] },
};

describe('K7 · the catalogue', () => {
  it('has the schema: a handful of models and of textures, unique keys, the sources', () => {
    expect(ASSETS.schema).toBe(1);
    expect(ASSETS.checked).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(ASSETS.models.length).toBeGreaterThanOrEqual(6);
    expect(ASSETS.models.length).toBeLessThanOrEqual(10);
    expect(ASSETS.textures.length).toBeGreaterThanOrEqual(6);
    expect(ASSETS.textures.length).toBeLessThanOrEqual(10);
    const keys = allAssets().map((a) => a.key);
    expect(new Set(keys).size).toBe(keys.length);
    for (const k of keys) expect(k).toMatch(/^[A-Z][A-Z0-9_]*$/);
    expect(Object.keys(ASSETS.sources).sort()).toEqual(['ambientcg', 'polyhaven']);
    for (const s of Object.values(ASSETS.sources)) {
      expect(s.url).toMatch(/^https:\/\//);
      expect(s.licenceUrl).toMatch(/^https:\/\//);
    }
    expect(ASSETS.models.every((m) => m.source === 'polyhaven')).toBe(true);
    expect(ASSETS.textures.every((m) => m.source === 'ambientcg')).toBe(true);
  });

  it.each(allAssets().map((a) => [a.key, a] as const))('%s records its licence, origin, size and sha256', (_key, a) => {
    expect(a.label.en.length).toBeGreaterThan(0);
    expect(a.label.es.length).toBeGreaterThan(0);
    // The licence is on the list (the acceptance of K7) and has its text's address.
    expect(ALLOWED_ASSET_LICENCES).toContain(a.licence);
    expect(a.licenceUrl).toMatch(/^https:\/\//);
    // The origin: the asset's page on the source site, and who made it.
    const host = HOSTS[a.source];
    expect(a.sourceUrl.startsWith(host.page)).toBe(true);
    expect(a.sourceUrl.endsWith(a.sourceId)).toBe(true);
    expect(a.authors.length).toBeGreaterThan(0);
    expect(a.authors.every((x) => x.trim().length > 0)).toBe(true);
    // The check of the licence and the URLs against the source site, dated.
    expect(a.checked).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(a.formats.length).toBeGreaterThan(0);
    expect(a.files.length).toBeGreaterThan(0);
    for (const f of a.files) {
      expect(host.files.some((p) => f.url.startsWith(p))).toBe(true);
      expect(f.sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(Number.isInteger(f.bytes) && f.bytes > 0).toBe(true);
      expect(f.path).not.toMatch(/\.\.|^\/|\\/);
    }
    expect(new Set(a.files.map((f) => f.path)).size).toBe(a.files.length);
    expect(a.totalBytes).toBe(a.files.reduce((n, f) => n + f.bytes, 0));
  });

  it('a model is a glTF with its buffer and images; a texture is one zip with the three maps', () => {
    for (const m of ASSETS.models as ModelAsset[]) {
      expect(m.main.endsWith('.gltf')).toBe(true);
      expect(m.files.map((f) => f.path)).toContain(m.main);
      expect(m.files.some((f) => f.path.endsWith('.bin'))).toBe(true);
    }
    for (const x of ASSETS.textures as TextureAsset[]) {
      expect(x.files).toHaveLength(1);
      expect(x.files[0].path.endsWith('.zip')).toBe(true);
      for (const map of Object.values(x.maps)) expect(map.endsWith('.jpg')).toBe(true);
      expect(new Set(Object.values(x.maps)).size).toBe(3);
    }
  });

  it('is CC0 only: nothing that is not on the list would pass', () => {
    expect(ALLOWED_ASSET_LICENCES).toEqual(['CC0-1.0']);
    for (const a of allAssets()) expect(a.licenceUrl).toBe('https://creativecommons.org/publicdomain/zero/1.0/');
  });

  it('looks assets up by key', () => {
    expect(modelAsset('SOFA_01')?.sourceId).toBe('Sofa_01');
    expect(textureAsset('WOOD_FLOOR_064')?.sourceId).toBe('WoodFloor064');
    expect(modelAsset('NOPE')).toBeUndefined();
  });
});

// ---------------------------------------------------------------- the downloader, with a fake fetch

const enc = new TextEncoder();
const bytesOf = (s: string) => enc.encode(s);

/** An asset made of two small files, with the real sha256 of their bytes. */
function fakeAsset(): { asset: ModelAsset; bodies: Record<string, Uint8Array> } {
  const bodies = { 'https://dl.polyhaven.org/x/a.gltf': bytesOf('{"asset":{"version":"2.0"}}'), 'https://dl.polyhaven.org/x/a.bin': bytesOf('0123456789abcdef') };
  const files = Object.entries(bodies).map(([url, b]) => ({ path: url.split('/').pop()!, url, bytes: b.length, sha256: sha256Hex(b) }));
  const asset: ModelAsset = {
    key: 'FAKE',
    label: { en: 'Fake', es: 'Falso' },
    kind: 'DECOR',
    source: 'polyhaven',
    sourceId: 'fake',
    sourceUrl: 'https://polyhaven.com/a/fake',
    authors: ['Nobody'],
    licence: 'CC0-1.0',
    licenceUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
    checked: '2026-12-13',
    formats: ['gltf'],
    resolution: '1k',
    main: 'a.gltf',
    files,
    totalBytes: files.reduce((n, f) => n + f.bytes, 0),
  };
  return { asset, bodies };
}

/** A fetch that serves `bodies` and counts its calls; `tamper` changes what it serves. */
function fakeFetch(bodies: Record<string, Uint8Array>, tamper?: (url: string, b: Uint8Array) => Uint8Array): AssetFetch & { calls: string[] } {
  const calls: string[] = [];
  const f = (async (url: string, _init?: unknown) => {
    calls.push(url);
    const b = bodies[url];
    if (!b) return new Response('no', { status: 404 });
    return new Response((tamper ? tamper(url, b) : b) as Uint8Array<ArrayBuffer>, { status: 200 });
  }) as unknown as AssetFetch & { calls: string[] };
  f.calls = calls;
  return f;
}

describe('K7 · downloading', () => {
  it('downloads every file, checks it and returns it by path', async () => {
    const { asset, bodies } = fakeAsset();
    const fetch = fakeFetch(bodies);
    const svc = createAssetsService({ fetch, cache: memoryCache(), online: () => true });
    const got = await svc.load(asset);
    expect([...got.keys()]).toEqual(['a.gltf', 'a.bin']);
    expect(new TextDecoder().decode(got.get('a.bin')!)).toBe('0123456789abcdef');
    expect(fetch.calls).toHaveLength(2);
  });

  it('rejects a tampered download (same size, other bytes) and keeps nothing of it', async () => {
    const { asset, bodies } = fakeAsset();
    const cache = memoryCache();
    const fetch = fakeFetch(bodies, (url, b) => (url.endsWith('a.bin') ? bytesOf('0123456789abcdeX') : b));
    const svc = createAssetsService({ fetch, cache, online: () => true });
    await expect(svc.load(asset)).rejects.toMatchObject({ code: 'sha256', file: 'a.bin' });
    // The good file before it was cached; the tampered one was not, so it is not used on the next try.
    expect(cache.size()).toBe(1);
    expect(await cache.get(asset.files[1].sha256)).toBeNull();
    expect(await svc.isCached(asset)).toBe(false);
  });

  it('rejects a download of the wrong size', async () => {
    const { asset, bodies } = fakeAsset();
    const svc = createAssetsService({ fetch: fakeFetch(bodies, (_u, b) => b.slice(0, b.length - 1)), cache: memoryCache(), online: () => true });
    await expect(svc.load(asset)).rejects.toMatchObject({ code: 'size' });
  });

  it('verifyAssetFile accepts the pinned bytes and says which check failed otherwise', async () => {
    const f = fakeAsset().asset.files[0];
    await expect(verifyAssetFile(f, bytesOf('{"asset":{"version":"2.0"}}'))).resolves.toBeUndefined();
    await expect(verifyAssetFile(f, bytesOf('{"asset":{"version":"2.1"}}'))).rejects.toMatchObject({ code: 'sha256' });
    await expect(verifyAssetFile(f, bytesOf('{}'))).rejects.toMatchObject({ code: 'size' });
  });

  it('a cache miss downloads and caches; a hit downloads nothing', async () => {
    const { asset, bodies } = fakeAsset();
    const cache = memoryCache();
    const fetch = fakeFetch(bodies);
    const svc = createAssetsService({ fetch, cache, online: () => true });
    expect(await svc.isCached(asset)).toBe(false);
    await svc.load(asset);
    expect(fetch.calls).toHaveLength(2);
    expect(cache.size()).toBe(2);
    expect(await svc.isCached(asset)).toBe(true);
    await svc.load(asset);
    expect(fetch.calls).toHaveLength(2);
  });

  it('a damaged cache entry is a miss: it is thrown away and fetched again', async () => {
    const { asset, bodies } = fakeAsset();
    const cache = memoryCache();
    const fetch = fakeFetch(bodies);
    const svc = createAssetsService({ fetch, cache, online: () => true });
    await svc.load(asset);
    await cache.put(asset.files[0].sha256, bytesOf('{"asset":{"version":"9.9"}}'));
    expect(await svc.isCached(asset)).toBe(false);
    const got = await svc.load(asset);
    expect(fetch.calls).toHaveLength(3);
    expect(new TextDecoder().decode(got.get('a.gltf')!)).toBe('{"asset":{"version":"2.0"}}');
  });

  it('offline: what is cached opens, what is not says so and asks for nothing', async () => {
    const { asset, bodies } = fakeAsset();
    const cache = memoryCache();
    const fetch = fakeFetch(bodies);
    let online = true;
    const svc = createAssetsService({ fetch, cache, online: () => online });
    await svc.load(asset);
    online = false;
    expect((await svc.load(asset)).size).toBe(2);
    expect(fetch.calls).toHaveLength(2);
    const cold = createAssetsService({ fetch, cache: memoryCache(), online: () => false });
    await expect(cold.load(asset)).rejects.toMatchObject({ code: 'offline' });
    expect(fetch.calls).toHaveLength(2);
    // The words for it, in both languages, name the asset.
    for (const lang of ['en', 'es'] as const) {
      const text = STRINGS[lang]['assets.error.offline'].replace('{name}', asset.label[lang]);
      expect(text).toContain(asset.label[lang]);
    }
    expect(assetErrorText(new AssetError('offline', 'a.bin'), asset)).toContain('Fake');
  });

  it('a request that fails is a network error, a bad status an http one, an https address is required', async () => {
    const { asset, bodies } = fakeAsset();
    const down = (async () => {
      throw new TypeError('Failed to fetch');
    }) as AssetFetch;
    await expect(createAssetsService({ fetch: down, cache: memoryCache(), online: () => true }).load(asset)).rejects.toMatchObject({ code: 'network' });
    await expect(createAssetsService({ fetch: fakeFetch({}), cache: memoryCache(), online: () => true }).load(asset)).rejects.toMatchObject({ code: 'http' });
    const plain = { ...asset, files: asset.files.map((f) => ({ ...f, url: f.url.replace('https', 'http') })) };
    await expect(createAssetsService({ fetch: fakeFetch(bodies), cache: memoryCache(), online: () => true }).load(plain)).rejects.toMatchObject({ code: 'http' });
  });

  it('reports progress up to the whole asset, and cancels', async () => {
    const { asset, bodies } = fakeAsset();
    const seen: AssetProgress[] = [];
    const svc = createAssetsService({ fetch: fakeFetch(bodies), cache: memoryCache(), online: () => true });
    await svc.load(asset, { onProgress: (p) => seen.push(p) });
    expect(seen.length).toBeGreaterThan(0);
    for (let i = 1; i < seen.length; i++) expect(seen[i].done).toBeGreaterThanOrEqual(seen[i - 1].done);
    expect(seen.at(-1)).toMatchObject({ done: asset.totalBytes, total: asset.totalBytes, count: 2 });
    const stop = new AbortController();
    stop.abort();
    await expect(svc.load(asset, { signal: stop.signal })).rejects.toMatchObject({ code: 'cancelled' });
  });

  it('adopt keeps a zip the person downloaded by hand, once it is the pinned one', async () => {
    const { asset } = fakeAsset();
    const one: AnyAsset = { ...asset, files: [asset.files[1]], totalBytes: asset.files[1].bytes };
    const cache = memoryCache();
    const svc = createAssetsService({ fetch: fakeFetch({}), cache, online: () => false });
    await expect(svc.adopt(one, bytesOf('not the file....'))).rejects.toMatchObject({ code: 'sha256' });
    expect(await svc.isCached(one)).toBe(false);
    await svc.adopt(one, bytesOf('0123456789abcdef'));
    expect(await svc.isCached(one)).toBe(true);
  });
});

// ---------------------------------------------------------------- the zip of a texture

describe('K7 · the zip of a texture', () => {
  const jpg = (n: number) => new Uint8Array(64).fill(n);

  it('reads stored and deflated entries by name', async () => {
    const stored = new Uint8Array(await (await zipStore([{ name: 'a_Color.jpg', data: jpg(1) }, { name: 'a_NormalGL.jpg', data: jpg(2) }])).arrayBuffer());
    expect(zipEntryNames(stored)).toEqual(['a_Color.jpg', 'a_NormalGL.jpg']);
    expect(await readZipEntry(stored, 'a_NormalGL.jpg')).toEqual(jpg(2));
    expect(await readZipEntry(stored, 'missing.jpg')).toBeNull();
    // A zip with a deflated entry (what ambientCG's are), written here by hand around node's deflate.
    const data = jpg(7);
    // zlib wraps the deflate stream in a 2-byte header and a 4-byte checksum; a zip entry is the raw stream.
    const wrapped = deflateSync(data);
    const comp = wrapped.slice(2, wrapped.length - 4);
    const name = bytesOf('d.jpg');
    const local = new Uint8Array(30 + name.length + comp.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(8, 8, true);
    lv.setUint32(18, comp.length, true);
    lv.setUint32(22, data.length, true);
    lv.setUint16(26, name.length, true);
    local.set(name, 30);
    local.set(comp, 30 + name.length);
    const central = new Uint8Array(46 + name.length);
    const cv = new DataView(central.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(10, 8, true);
    cv.setUint32(20, comp.length, true);
    cv.setUint32(24, data.length, true);
    cv.setUint16(28, name.length, true);
    cv.setUint32(42, 0, true);
    central.set(name, 46);
    const end = new Uint8Array(22);
    const ev = new DataView(end.buffer);
    ev.setUint32(0, 0x06054b50, true);
    ev.setUint16(8, 1, true);
    ev.setUint16(10, 1, true);
    ev.setUint32(12, central.length, true);
    ev.setUint32(16, local.length, true);
    const zip = new Uint8Array([...local, ...central, ...end]);
    expect(await readZipEntry(zip, 'd.jpg')).toEqual(data);
  });

  it('gives the three maps of a texture asset, and says which is missing', async () => {
    const x = ASSETS.textures[0];
    const zip = new Uint8Array(await (await zipStore([{ name: x.maps.color, data: jpg(1) }, { name: x.maps.normal, data: jpg(2) }, { name: x.maps.roughness, data: jpg(3) }])).arrayBuffer());
    const svc = createAssetsService({ fetch: fakeFetch({}), cache: memoryCache(), online: () => false });
    const files = new Map([[x.files[0].path, zip]]);
    const maps = await svc.textureMaps(x, files);
    expect([maps.color[0], maps.normal[0], maps.roughness[0]]).toEqual([1, 2, 3]);
    const partial = new Uint8Array(await (await zipStore([{ name: x.maps.color, data: jpg(1) }])).arrayBuffer());
    await expect(svc.textureMaps(x, new Map([[x.files[0].path, partial]]))).rejects.toMatchObject({ code: 'missing' });
  });

  it('rejects what is not a zip', async () => {
    await expect(readZipEntry(bytesOf('definitely not a zip file at all'), 'x')).rejects.toThrow();
  });
});

// ---------------------------------------------------------------- nothing bundled

// vitest runs from the repository root, as every other test here assumes.
const ROOT = '.';
const sizes = new Map<number, Set<string>>();
for (const a of allAssets()) for (const f of a.files) sizes.set(f.bytes, (sizes.get(f.bytes) ?? new Set()).add(f.sha256));
const names = new Set(allAssets().flatMap((a) => a.files.map((f) => f.path.split('/').pop()!.toLowerCase())));

function walk(dir: string, out: string[] = []): string[] {
  if (!existsSync(dir)) return out;
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === '.git' || name === 'target') continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}

/** What is wrong with a file: it is one of the assets (by name, or by the size and sha256 the catalogue pins). */
function isAsset(path: string): string | null {
  const base = path.split(/[\\/]/).pop()!.toLowerCase();
  if (names.has(base)) return `named like ${base}`;
  const sha = sizes.get(statSync(path).size);
  if (sha && sha.has(sha256Hex(new Uint8Array(readFileSync(path))))) return 'has the bytes of an asset';
  return null;
}

describe('K7 · nothing of it is bundled', () => {
  it('no asset file is in dist/ (the web package, which the desktop and Android packages carry) or in public/', () => {
    const found = [...walk(join(ROOT, 'dist')), ...walk(join(ROOT, 'public'))].map((p) => [p, isAsset(p)] as const).filter(([, why]) => why);
    expect(found).toEqual([]);
    // No glTF, glTF buffer or texture archive of the catalogue's kind either (the preloaded HDRIs are the one CC0 exception, and are not these).
    const kinds = [...walk(join(ROOT, 'dist')), ...walk(join(ROOT, 'public'))].filter((p) => /\.(gltf|glb|zip)$/i.test(p));
    expect(kinds).toEqual([]);
  });

  it('no file the repository tracks is an asset, and none has the catalogue bytes', () => {
    // The CI runs on an archive of the commit (no .git): then dist/ and public/ above are what there is to check.
    const ls = spawnSync('git', ['ls-files'], { encoding: 'utf8' });
    if (ls.status !== 0) return;
    const tracked = ls.stdout.split('\n').filter(Boolean);
    expect(tracked.length).toBeGreaterThan(100);
    const found = tracked
      .filter((p) => existsSync(join(ROOT, p)) && statSync(join(ROOT, p)).isFile() && !p.endsWith('assets.json'))
      .map((p) => [p, isAsset(join(ROOT, p))] as const)
      .filter(([, why]) => why);
    expect(found).toEqual([]);
  });

  it('the catalogue is data: its size does not grow with the assets (no file contents inside it)', () => {
    expect(statSync(join(ROOT, 'src/data/assets.json')).size).toBeLessThan(64 * 1024);
  });
});

// ---------------------------------------------------------------- the strings

const KEYS = Object.keys(STRINGS.en).filter((k) => k.startsWith('assets.') || k.startsWith('add.sample') || k === 'texture.sample' || k === 'texture.sampleAux' || k === 'undo.assetTexture' || k.startsWith('set.ab.assets'));

describe('K7 · the strings', () => {
  it('exist in English and Spanish, with the same placeholders', () => {
    expect(KEYS.length).toBeGreaterThan(30);
    const holes = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
    for (const k of KEYS) {
      const en = STRINGS.en[k as keyof typeof STRINGS.en];
      const es = STRINGS.es[k as keyof typeof STRINGS.es];
      expect(en?.length, k).toBeGreaterThan(0);
      expect(es?.length, k).toBeGreaterThan(0);
      expect(holes(es), k).toEqual(holes(en));
    }
  });

  it('name every kind of the catalogue and say every way a download can fail', () => {
    for (const a of allAssets()) expect(STRINGS.en[`assets.kind.${a.kind}` as keyof typeof STRINGS.en], a.kind).toBeTruthy();
    const asset = fakeAsset().asset;
    for (const code of ['offline', 'network', 'http', 'size', 'sha256', 'missing', 'cancelled'] as const) {
      expect(assetErrorText(new AssetError(code, 'x'), asset).length, code).toBeGreaterThan(10);
    }
    expect(assetErrorText(new Error('boom'), asset)).toContain('Fake');
    // A texture blocked by the browser points to the zip.
    const tex = ASSETS.textures[0];
    expect(assetErrorText(new AssetError('network', 'x'), tex).toLowerCase()).toContain('zip');
  });
});
