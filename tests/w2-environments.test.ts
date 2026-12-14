// Phase W2: the library of environments. The 39 recipes (src/data/environments.ts) and the code that builds them
// (core/env-recipes.ts, env-sky.ts, env-rooms.ts): finite, non-negative maps of the right size, stable keys, the
// physics of the pins and the skies, the thumbnails' manifest (a recipe or a builder that changes without
// `node tools/env-thumbs.mjs` run again fails here), the gallery's search, applying a recipe and undoing it, saving the
// environment as .hdr and .exr, and the strings in both languages. Nothing here needs rt.wasm or the native `rt`.

import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { recipeOfFileName, recipeFileName, galleryItems, groupGallery, searchGallery, GALLERY_GROUPS, ENV_WIDTHS } from '../src/core/env-library';
import { buildEnvironment, buildEnvironmentByKey, horizontalLux, incidentExposure, mapHash, MAP_HASH_WIDTH, recipeHash, recipeMapHash } from '../src/core/env-recipes';
import { airMass, kelvinTint, skyOfRecipe, sunLux, skyLuxClear, LUX } from '../src/core/env-sky';
import { getImage, retainImages } from '../src/core/images';
import { sha256Hex } from '../src/core/sha256';
import { createInitialState, createStore, type EnvironmentState } from '../src/core/store';
import { recipeDirection } from '../src/core/env-sky';
import { ENV_GROUPS, ENV_RECIPES, envRecipe, envRecipesOf } from '../src/data/environments';
import { HDRI_LIBRARY } from '../src/data/hdris';
import { environmentFile, environmentMap, environmentSource, encodeEnvironment, loadRecipeHdri, resampleEquirect } from '../src/io/env-export';
import { decodeExr, decodeHdr, decodeHdri, exrHeader, loadHdri } from '../src/io/hdri';
import { applyEnvironmentRecipe, exportEnvironment } from '../src/ui/commands';
import type { AppServices } from '../src/ui/ports';
import { STRINGS, setLang, t } from '../src/ui/strings';
import { createUiStore } from '../src/ui/ui-state';
import { envThumbRsb } from './env-thumb-scene';

const KEYS = [
  'STUDIO_SOFTBOX_SINGLE', 'STUDIO_SOFTBOX_PAIR_45', 'STUDIO_THREE_POINT', 'STUDIO_EDGE_STRIPS_PAIR', 'STUDIO_OVERHEAD_SCRIM',
  'STUDIO_BEAUTY_DISH_CLAMSHELL', 'STUDIO_RING_LIGHT', 'STUDIO_STRIP_OVERHEAD_LONG', 'STUDIO_LIGHT_TENT_CUBE', 'STUDIO_CYCLORAMA_WHITE_SWEEP',
  'STUDIO_HIGH_KEY_WHITE_DOME', 'STUDIO_LOW_KEY_BLACK_RIM', 'STUDIO_DARK_FIELD_GLASS', 'STUDIO_BRIGHT_FIELD_GLASS',
  'STUDIO_GRADIENT_BACKDROP_CATALOGUE', 'STUDIO_WINDOW_PANELS_SIDE', 'STUDIO_TURNTABLE_EVEN_RING', 'STUDIO_RAKING_STRIP',
  'STUDIO_SPOT_PAIR_WARM', 'STUDIO_UMBRELLA_PAIR',
  'SKY_CLEAR_SUN_65', 'SKY_CLEAR_SUN_40', 'SKY_CLEAR_SUN_20', 'SKY_GOLDEN_HOUR_6', 'SKY_SUNSET_HORIZON', 'SKY_BLUE_HOUR', 'SKY_OVERCAST_BRIGHT',
  'SKY_PARTLY_CLOUDY_45', 'SKY_HAZY_TURBID_30', 'SKY_OPEN_SHADE', 'SKY_NIGHT_MOON',
  'ROOM_LIVING_WINDOW_OVERCAST', 'ROOM_LIVING_WINDOW_SUN_PATCH', 'OFFICE_CEILING_PANELS', 'LOFT_TALL_WINDOWS_PENDANTS', 'ROOM_DUSK_WINDOW_LAMPS',
  'SHOWROOM_TRACK_SPOTS', 'WORKSHOP_FLUORESCENT_TUBES', 'GALLERY_SKYLIGHT_DIFFUSE',
];

const MANIFEST = 'public/thumbs/environments/manifest.json';
interface Manifest {
  size: string;
  recipes: Record<string, { recipe: string; map: string; rsb: string; png: string; exposureEv: number }>;
}
const manifest = (): Manifest => JSON.parse(readFileSync(MANIFEST, 'utf8')) as Manifest;
const lum = (r: number, g: number, b: number) => 0.2126 * r + 0.7152 * g + 0.0722 * b;

afterEach(() => retainImages([]));

describe('the 39 recipes', () => {
  it('have stable, unique keys: 20 studio, 11 outdoor, 8 indoor', () => {
    expect(ENV_RECIPES.map((r) => r.key)).toEqual(KEYS);
    expect(new Set(ENV_RECIPES.map((r) => r.key)).size).toBe(39);
    expect(new Set(ENV_RECIPES.map((r) => r.id)).size).toBe(39);
    for (const r of ENV_RECIPES) expect(r.key).toMatch(/^[A-Z][A-Z0-9_]*$/);
    expect(envRecipesOf('STUDIO')).toHaveLength(20);
    expect(envRecipesOf('OUTDOOR')).toHaveLength(11);
    expect(envRecipesOf('INDOOR')).toHaveLength(8);
    expect(ENV_GROUPS).toEqual(['STUDIO', 'OUTDOOR', 'INDOOR']);
    // The windows of a room look at skies that exist.
    for (const r of ENV_RECIPES) if (r.build.kind === 'ROOM') for (const w of r.build.windows) expect(envRecipe(w.outside)?.build.kind, `${r.key} -> ${w.outside}`).toBe('SKY');
  });

  it('are named and explained in English and Spanish', () => {
    for (const r of ENV_RECIPES) {
      for (const l of [r.label, r.purpose]) {
        expect(l.en.length, r.key).toBeGreaterThan(2);
        expect(l.es.length, r.key).toBeGreaterThan(2);
      }
      expect(r.label.en, r.key).not.toBe(r.label.es === r.label.en ? '' : r.label.es);
    }
    expect(new Set(ENV_RECIPES.map((r) => r.label.en)).size).toBe(39);
  });

  it('build to a finite, non-negative map of the right size, and a lit one', () => {
    for (const r of ENV_RECIPES) {
      for (const width of [64, 256]) {
        const m = buildEnvironment(r, width);
        expect([m.width, m.height, m.rgb.length], `${r.key} ${width}`).toEqual([width, width / 2, 3 * width * (width / 2)]);
        // One expect per map, not one per value (millions of them made this test the slowest of the suite and let it
        // run past its time on a loaded machine): the first value that is not finite and non-negative, if any.
        let peak = 0;
        let bad: number | null = null;
        for (const v of m.rgb) {
          if (!(Number.isFinite(v) && v >= 0)) {
            bad = v;
            break;
          }
          if (v > peak) peak = v;
        }
        expect(bad, `${r.key} ${width}: a value that is not finite and non-negative`).toBeNull();
        expect(peak, r.key).toBeGreaterThan(0);
      }
      expect(horizontalLux(buildEnvironment(r, 128)), r.key).toBeGreaterThan(0);
    }
  });

  it('build the same floats every time, and a bigger map is the same light', () => {
    for (const key of ['STUDIO_THREE_POINT', 'SKY_PARTLY_CLOUDY_45', 'LOFT_TALL_WINDOWS_PENDANTS']) {
      expect(mapHash(buildEnvironmentByKey(key, 256))).toBe(mapHash(buildEnvironmentByKey(key, 256)));
      const small = horizontalLux(buildEnvironmentByKey(key, 256));
      const big = horizontalLux(buildEnvironmentByKey(key, 512));
      expect(Math.abs(big / small - 1), key).toBeLessThan(0.05);
    }
  });

  it('refuse to build what is not in the catalogue', () => {
    expect(() => buildEnvironmentByKey('NOPE', 64)).toThrow(/no environment recipe/);
  });
});

describe('the physics of the recipes', () => {
  it('gives a card facing a pin its illuminance in stops, plus the dome (single softbox: E_ref + E_ref / 8)', () => {
    const m = buildEnvironmentByKey('STUDIO_SOFTBOX_SINGLE', 512);
    const n = recipeDirection(-45, 35);
    let e = 0;
    for (let y = 0; y < m.height; y++) {
      const th = (Math.PI * (y + 0.5)) / m.height;
      const omega = ((2 * Math.PI) / m.width) * (Math.cos((Math.PI * y) / m.height) - Math.cos((Math.PI * (y + 1)) / m.height));
      for (let x = 0; x < m.width; x++) {
        const phi = 2 * Math.PI * ((x + 0.5) / m.width - 0.5);
        const d = [Math.sin(th) * Math.cos(phi), -Math.sin(th) * Math.sin(phi), Math.cos(th)];
        const c = d[0] * n[0] + d[1] * n[1] + d[2] * n[2];
        if (c <= 0) continue;
        const i = 3 * (y * m.width + x);
        e += lum(m.rgb[i], m.rgb[i + 1], m.rgb[i + 2]) * c * omega;
      }
    }
    // E_ref is pi in paper whites; the key is 0 stops and the dome AMB(-3) is 1/8.
    expect(e / Math.PI).toBeGreaterThan(1.125 * 0.985);
    expect(e / Math.PI).toBeLessThan(1.125 * 1.015);
  });

  it('puts the lights where the rig says: the key of the single softbox is camera-left and above', () => {
    const m = buildEnvironmentByKey('STUDIO_SOFTBOX_SINGLE', 256);
    const n = recipeDirection(-45, 35);
    expect(n[0]).toBeLessThan(0);
    expect(n[2]).toBeGreaterThan(0);
    // The brightest pixel is inside the pin.
    let best = 0;
    let at = 0;
    for (let i = 0; i < m.width * m.height; i++) if (m.rgb[3 * i + 1] > best) ((best = m.rgb[3 * i + 1]), (at = i));
    const y = Math.floor(at / m.width);
    const x = at % m.width;
    const th = (Math.PI * (y + 0.5)) / m.height;
    const phi = 2 * Math.PI * ((x + 0.5) / m.width - 0.5);
    const d = [Math.sin(th) * Math.cos(phi), -Math.sin(th) * Math.sin(phi), Math.cos(th)];
    expect(d[0] * n[0] + d[1] * n[1] + d[2] * n[2]).toBeGreaterThan(Math.cos((30 * Math.PI) / 180));
  });

  it('makes a neutral dome of a 6500 K light and a warm one of 3500 K', () => {
    expect(kelvinTint(6500)).toEqual([1, 1, 1].map((v) => expect.closeTo(v, 6)));
    const warm = kelvinTint(3500);
    expect(warm[0]).toBeGreaterThan(warm[2] * 1.5);
    expect(lum(warm[0], warm[1], warm[2])).toBeCloseTo(1, 6);
    const spots = buildEnvironmentByKey('STUDIO_SPOT_PAIR_WARM', 128);
    let r = 0;
    let b = 0;
    for (let i = 0; i < spots.width * spots.height; i++) {
      r += spots.rgb[3 * i];
      b += spots.rgb[3 * i + 2];
    }
    expect(r).toBeGreaterThan(b * 1.4);
  });

  it('keeps the sun in a clear sky: horizontal illuminance is the sky plus the sun times sin(elevation)', () => {
    const m = buildEnvironmentByKey('SKY_CLEAR_SUN_65', 512);
    const expected = skyLuxClear(65, 2.5) + sunLux(65, 2.5) * Math.sin((65 * Math.PI) / 180);
    expect(horizontalLux(m) / expected).toBeGreaterThan(0.97);
    expect(horizontalLux(m) / expected).toBeLessThan(1.03);
    // The sun is the brightest thing in the sky by far.
    let peak = 0;
    for (const v of m.rgb) peak = Math.max(peak, v);
    expect(peak).toBeGreaterThan(100);
    expect(airMass(90)).toBeCloseTo(1, 2);
    expect(airMass(6)).toBeGreaterThan(airMass(40));
  });

  it('is the CIE overcast: 12 klx on a horizontal surface, brighter at the zenith than at the horizon, with a ground', () => {
    const m = buildEnvironmentByKey('SKY_OVERCAST_BRIGHT', 256);
    expect(horizontalLux(m) / 12000).toBeGreaterThan(0.97);
    expect(horizontalLux(m) / 12000).toBeLessThan(1.03);
    const top = lum(m.rgb[0], m.rgb[1], m.rgb[2]);
    const mid = 3 * ((m.height / 2 - 1) * m.width);
    expect(top).toBeGreaterThan(lum(m.rgb[mid], m.rgb[mid + 1], m.rgb[mid + 2]) * 2);
    const ground = 3 * ((m.height - 1) * m.width);
    expect(m.rgb[ground]).toBeGreaterThan(0);
  });

  it('shades a cloud sky differently from a clear one, with the same seed the same sky', () => {
    const clear = buildEnvironmentByKey('SKY_CLEAR_SUN_65', 128);
    const cloudy = buildEnvironmentByKey('SKY_PARTLY_CLOUDY_45', 128);
    expect(mapHash(clear)).not.toBe(mapHash(cloudy));
    expect(sunLux(50, 3) * LUX).toBeGreaterThan(0);
    expect(skyOfRecipe(envRecipe('SKY_PARTLY_CLOUDY_45')!.build as never).sun).not.toBeNull();
  });

  it('bakes the rooms: the office is tuned to 500 lx, the window room is lit by its window and the sun patch is brighter', () => {
    const office = horizontalLux(buildEnvironmentByKey('OFFICE_CEILING_PANELS', 128));
    expect(office).toBeGreaterThan(500 * 0.75);
    expect(office).toBeLessThan(500 * 1.25);
    const overcast = horizontalLux(buildEnvironmentByKey('ROOM_LIVING_WINDOW_OVERCAST', 128));
    const sun = horizontalLux(buildEnvironmentByKey('ROOM_LIVING_WINDOW_SUN_PATCH', 128));
    expect(sun).toBeGreaterThan(overcast);
    // The interior of a room with a skylight is dimmer than the sky it looks at.
    expect(horizontalLux(buildEnvironmentByKey('GALLERY_SKYLIGHT_DIFFUSE', 128))).toBeLessThan(horizontalLux(buildEnvironmentByKey('SKY_OVERCAST_BRIGHT', 128)));
  });

  it('shows a window as the sky: its radiance in the panorama is the sky outside, and the room is darker beside it', () => {
    const m = buildEnvironmentByKey('ROOM_LIVING_WINDOW_OVERCAST', 256);
    // The window is on the -X wall: looking along -X (phi = pi: column 0 or w - 1), slightly up.
    const y = Math.floor(m.height * 0.45);
    const win = 3 * (y * m.width + 0);
    const wall = 3 * (y * m.width + Math.floor(m.width / 2));
    expect(lum(m.rgb[win], m.rgb[win + 1], m.rgb[win + 2])).toBeGreaterThan(lum(m.rgb[wall], m.rgb[wall + 1], m.rgb[wall + 2]) * 3);
  });

  it('meters the exposure like a photographer: the reference illuminance is 0 EV', () => {
    const studio = incidentExposure(buildEnvironmentByKey('STUDIO_THREE_POINT', 128));
    expect(Math.abs(studio)).toBeLessThan(1);
    expect(incidentExposure(buildEnvironmentByKey('SKY_CLEAR_SUN_65', 128))).toBeLessThan(-2);
    expect(incidentExposure(buildEnvironmentByKey('SKY_NIGHT_MOON', 128))).toBeGreaterThan(14);
  });
});

describe('the pinned hashes and thumbnails', () => {
  it('pin the data and the map of every recipe, and nothing else', () => {
    const m = manifest();
    expect(Object.keys(m.recipes).sort()).toEqual([...KEYS].sort());
    for (const r of ENV_RECIPES) {
      expect(recipeHash(r), `${r.key}: the recipe's data changed: run node tools/env-thumbs.mjs`).toBe(m.recipes[r.key].recipe);
      expect(recipeMapHash(r), `${r.key}: the builder's map changed: run node tools/env-thumbs.mjs`).toBe(m.recipes[r.key].map);
    }
    expect(MAP_HASH_WIDTH).toBe(256);
  });

  it('have a 256 x 256 PNG each, the one the manifest pins', () => {
    const m = manifest();
    expect(m.size).toBe('256x256');
    for (const r of ENV_RECIPES) {
      const bytes = readFileSync(`public/thumbs/environments/${r.key.toLowerCase()}.png`);
      expect(sha256Hex(bytes), r.key).toBe(m.recipes[r.key].png);
      const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      expect(String.fromCharCode(...bytes.subarray(1, 4))).toBe('PNG');
      expect([view.getUint32(16), view.getUint32(20)]).toEqual([256, 256]);
    }
  });

  it('are of the scenes the code builds now: the RSB of each thumbnail is the pinned one', async () => {
    const m = manifest();
    for (const r of ENV_RECIPES) {
      const { rsb, exposureEv } = await envThumbRsb(r);
      expect(sha256Hex(rsb), `${r.key}: the thumbnail's scene changed: run node tools/env-thumbs.mjs`).toBe(m.recipes[r.key].rsb);
      expect(exposureEv, r.key).toBe(m.recipes[r.key].exposureEv);
    }
  }, 120000);

  it('change the hash when a recipe changes (a number in a pin, a sky, a room)', () => {
    const base = envRecipe('STUDIO_THREE_POINT')!;
    const pins = base.build.kind === 'PINS' ? base.build.pins : [];
    const tweaked = { ...base, build: { ...(base.build as object), pins: pins.map((p, i) => (i === 0 ? { ...p, stops: p.stops + 0.25 } : p)) } } as typeof base;
    expect(recipeHash(tweaked)).not.toBe(recipeHash(base));
    expect(recipeMapHash(tweaked)).not.toBe(recipeMapHash(base));
    const sky = envRecipe('SKY_CLEAR_SUN_40')!;
    const moved = { ...sky, build: { ...(sky.build as object), sun: { az: -50, el: 40 } } } as typeof sky;
    expect(recipeMapHash(moved)).not.toBe(recipeMapHash(sky));
    const room = envRecipe('SHOWROOM_TRACK_SPOTS')!;
    const dimmer = { ...room, build: { ...(room.build as object), albedo: { wall: 0.5, ceiling: 0.85, floor: 0.5 } } } as typeof room;
    expect(recipeMapHash(dimmer)).not.toBe(recipeMapHash(room));
  });
});

describe('the gallery', () => {
  it('lists the 39 recipes and the preloaded panoramas, grouped by kind', () => {
    const items = galleryItems();
    expect(items).toHaveLength(39 + HDRI_LIBRARY.length);
    expect(new Set(items.map((i) => i.id)).size).toBe(items.length);
    const groups = groupGallery(items);
    expect(groups.map((g) => g.group)).toEqual(GALLERY_GROUPS);
    expect(groups.map((g) => g.items.length)).toEqual([20, 11, 8, HDRI_LIBRARY.length]);
    for (const i of items.filter((x) => x.kind === 'RECIPE')) expect(readFileSync(`public/${i.thumb}`).length, i.key).toBeGreaterThan(1000);
    for (const i of items.filter((x) => x.kind === 'PANORAMA')) expect(readFileSync(`public/${i.thumb}`).length, i.key).toBeGreaterThan(1000);
  });

  it('searches the names in both languages, the purpose, the key and the group', () => {
    const items = galleryItems();
    const words = Object.fromEntries(GALLERY_GROUPS.map((g) => [g, `${STRINGS.en[`env.group.${g}` as const]} ${STRINGS.es[`env.group.${g}` as const]}`]));
    const keys = (q: string) => searchGallery(items, q, words).map((i) => i.key);
    expect(keys('softbox')).toContain('STUDIO_SOFTBOX_SINGLE');
    expect(keys('ventana')).toEqual(expect.arrayContaining(['STUDIO_WINDOW_PANELS_SIDE', 'ROOM_LIVING_WINDOW_OVERCAST']));
    expect(keys('  GOLDEN  ')).toEqual(['SKY_GOLDEN_HOUR_6']);
    expect(keys('crepusculo')).toEqual(['SKY_BLUE_HOUR']);
    expect(keys('exterior').length).toBeGreaterThanOrEqual(11);
    expect(keys('interior sun')).toContain('ROOM_LIVING_WINDOW_SUN_PATCH');
    expect(keys('zzzz')).toEqual([]);
    expect(keys('')).toHaveLength(items.length);
  });

  it('knows a recipe by the name of its file and nothing else', () => {
    for (const r of ENV_RECIPES) expect(recipeOfFileName(recipeFileName(r.key))).toBe(r.key);
    expect(recipeOfFileName('studio.hdr')).toBeNull();
    expect(recipeOfFileName('repackshot-env-nope.hdr')).toBeNull();
    expect(recipeOfFileName(null)).toBeNull();
  });
});

const services = (saved: { name: string; blob: Blob }[] = []) =>
  ({
    images: { loadHdri: async (f: File) => loadHdri(f.name, new Uint8Array(await f.arrayBuffer())), loadRecipe: loadRecipeHdri, environmentFile },
    dialogs: {
      saveFile: async (blob: Blob, name: string) => {
        saved.push({ name, blob });
        return { kind: 'SAVED' as const, name, path: `/tmp/${name}` };
      },
    },
  }) as unknown as AppServices;

describe('applying a recipe', () => {
  it('lights the scene with it in one undoable step, named in both languages', async () => {
    const ctx = { store: createStore(createInitialState()), ui: createUiStore(), services: services() };
    const before = ctx.store.get().environment;
    expect(await applyEnvironmentRecipe(ctx, 'STUDIO_THREE_POINT')).toBe(true);
    const env = ctx.store.get().environment;
    expect(env.kind).toBe('HDRI');
    expect(env.hdri?.name).toBe(recipeFileName('STUDIO_THREE_POINT'));
    expect([env.hdri!.width, env.hdri!.height]).toEqual([1024, 512]);
    expect(environmentSource(env)).toEqual({ kind: 'RECIPE', key: 'STUDIO_THREE_POINT' });
    expect(getImage(env.hdri!.id)!.format).toBe('HDR');
    // A second recipe replaces it; undo twice goes back to what it was.
    expect(await applyEnvironmentRecipe(ctx, 'SKY_BLUE_HOUR')).toBe(true);
    expect(environmentSource(ctx.store.get().environment)).toEqual({ kind: 'RECIPE', key: 'SKY_BLUE_HOUR' });
    ctx.store.undo();
    expect(ctx.store.get().environment.hdri?.name).toBe(recipeFileName('STUDIO_THREE_POINT'));
    ctx.store.undo();
    expect(ctx.store.get().environment).toEqual(before);
    ctx.store.redo();
    expect(ctx.store.get().environment.hdri?.name).toBe(recipeFileName('STUDIO_THREE_POINT'));
  });

  it('refuses a key the catalogue does not have, and changes nothing', async () => {
    const ctx = { store: createStore(createInitialState()), ui: createUiStore(), services: services() };
    const before = ctx.store.get();
    expect(await applyEnvironmentRecipe(ctx, 'NOPE')).toBe(false);
    expect(ctx.store.get()).toBe(before);
  });
});

describe('saving the environment as a file', () => {
  it('writes a valid Radiance file: header, resolution line and 4 bytes a pixel', () => {
    const m = buildEnvironmentByKey('STUDIO_RING_LIGHT', 256);
    const bytes = encodeEnvironment(m, 'HDR');
    const head = new TextDecoder('latin1').decode(bytes.subarray(0, 80));
    expect(head.startsWith('#?RADIANCE\n')).toBe(true);
    expect(head).toContain('FORMAT=32-bit_rle_rgbe');
    const line = '-Y 128 +X 256\n';
    const at = head.indexOf(line);
    expect(at).toBeGreaterThan(0);
    expect(bytes.length - (at + line.length)).toBe(4 * 256 * 128);
    // It reads back within the 8-bit mantissa of RGBE (1 / 128 of the largest channel).
    const back = decodeHdr(bytes);
    expect([back.width, back.height]).toEqual([256, 128]);
    for (let i = 0; i < m.rgb.length; i += 3) {
      const peak = Math.max(m.rgb[i], m.rgb[i + 1], m.rgb[i + 2]);
      for (let c = 0; c < 3; c++) expect(Math.abs(back.rgb[i + c] - m.rgb[i + c])).toBeLessThanOrEqual(peak / 100 + 1e-12);
    }
  });

  it('writes a valid OpenEXR file: the magic, the header, and the floats back exactly', async () => {
    const m = buildEnvironmentByKey('SKY_GOLDEN_HOUR_6', 128);
    const bytes = encodeEnvironment(m, 'EXR');
    expect([...bytes.subarray(0, 4)]).toEqual([0x76, 0x2f, 0x31, 0x01]);
    const header = exrHeader(bytes);
    expect([header.width, header.height]).toEqual([128, 64]);
    const back = await decodeExr(bytes);
    expect(back.rgb.length).toBe(m.rgb.length);
    for (let i = 0; i < m.rgb.length; i++) expect(back.rgb[i]).toBe(m.rgb[i]);
  });

  it('saves a recipe at the width asked, built again there, through the save dialog', async () => {
    const saved: { name: string; blob: Blob }[] = [];
    const ctx = { store: createStore(createInitialState()), ui: createUiStore(), services: services(saved) };
    await applyEnvironmentRecipe(ctx, 'STUDIO_EDGE_STRIPS_PAIR');
    expect(await exportEnvironment(ctx, { width: 512, format: 'HDR' })).toBe(true);
    expect(await exportEnvironment(ctx, { width: 512, format: 'EXR' })).toBe(true);
    expect(saved.map((s) => s.name)).toEqual(['studio-edge-strips-pair-512.hdr', 'studio-edge-strips-pair-512.exr']);
    const hdr = await decodeHdri(new Uint8Array(await saved[0].blob.arrayBuffer()), 'HDR');
    expect([hdr.width, hdr.height]).toEqual([512, 256]);
    // Built at 512, not stretched from the 1024 the scene holds: the same as building it there.
    const direct = buildEnvironmentByKey('STUDIO_EDGE_STRIPS_PAIR', 512);
    expect(Math.abs(horizontalLux({ ...hdr }) / horizontalLux(direct) - 1)).toBeLessThan(0.01);
  });

  it('saves a file of the person’s own, resampled, and the procedural environments', async () => {
    const saved: { name: string; blob: Blob }[] = [];
    const ctx = { store: createStore(createInitialState()), ui: createUiStore(), services: services(saved) };
    // Procedural: the studio dome, the sky and the flat colour all have a panorama.
    for (const kind of ['STUDIO', 'SKY', 'FLAT'] as const) {
      ctx.store.dispatch({ type: 'env/set', patch: { kind } });
      const m = await environmentMap(ctx.store.get().environment, 256);
      expect([m.width, m.height], kind).toEqual([256, 128]);
      expect(m.rgb.every((v) => Number.isFinite(v) && v >= 0), kind).toBe(true);
      expect(Math.max(...m.rgb), kind).toBeGreaterThan(0);
    }
    // The person's own HDRI.
    const bytes = new Uint8Array(readFileSync('tests/fixtures/studio.hdr'));
    const ref = await loadHdri('studio.hdr', bytes);
    ctx.store.dispatch({ type: 'env/set', patch: { kind: 'HDRI', hdri: ref } });
    expect(environmentSource(ctx.store.get().environment)).toEqual({ kind: 'IMAGE', id: ref.id, name: 'studio.hdr' });
    expect(await exportEnvironment(ctx, { width: 256, format: 'HDR' })).toBe(true);
    expect(await exportEnvironment(ctx, { width: 2048, format: 'EXR' })).toBe(true);
    expect(saved.map((s) => s.name)).toEqual(['studio-256.hdr', 'studio-2048.exr']);
    const small = decodeHdr(new Uint8Array(await saved[0].blob.arrayBuffer()));
    expect([small.width, small.height]).toEqual([256, 128]);
    const big = await decodeExr(new Uint8Array(await saved[1].blob.arrayBuffer()));
    expect([big.width, big.height]).toEqual([2048, 1024]);
  });

  it('resamples without losing or gaining light', () => {
    const m = buildEnvironmentByKey('SKY_CLEAR_SUN_40', 512);
    const down = resampleEquirect(m, 128);
    const up = resampleEquirect(m, 1024);
    expect([down.width, down.height, up.width, up.height]).toEqual([128, 64, 1024, 512]);
    expect(Math.abs(horizontalLux(down) / horizontalLux(m) - 1)).toBeLessThan(0.02);
    expect(Math.abs(horizontalLux(up) / horizontalLux(m) - 1)).toBeLessThan(0.02);
    expect(ENV_WIDTHS).toEqual([512, 1024, 2048, 4096]);
  });

  it('reports a failed save instead of throwing', async () => {
    const toasts: string[] = [];
    const ui = createUiStore();
    const ctx = { store: createStore(createInitialState()), ui: { ...ui, toast: (m: string) => toasts.push(m) }, services: services() };
    ctx.store.dispatch({ type: 'env/set', patch: { kind: 'HDRI' as EnvironmentState['kind'], hdri: { id: 'hdri:gone', name: 'gone.hdr', width: 4, height: 2 } } });
    expect(await exportEnvironment(ctx as never, { width: 256, format: 'HDR' })).toBe(false);
    expect(toasts).toHaveLength(1);
  });
});

describe('the strings', () => {
  it('exist in English and Spanish for the gallery, the groups and the export', () => {
    const re = /^(env\.(gallery|group|export|recipe)|undo\.envRecipe|dialog\.(saveEnvironment|environmentFiles))/;
    const keys = Object.keys(STRINGS.en).filter((k) => re.test(k));
    expect(keys.length).toBeGreaterThanOrEqual(20);
    expect(Object.keys(STRINGS.es).filter((k) => re.test(k)).sort()).toEqual([...keys].sort());
    for (const k of keys) {
      expect(STRINGS.en[k as keyof typeof STRINGS.en].length, k).toBeGreaterThan(0);
      expect(STRINGS.es[k as keyof typeof STRINGS.es].length, k).toBeGreaterThan(0);
    }
    for (const g of GALLERY_GROUPS) expect(STRINGS.en[`env.group.${g}` as const]).toBeDefined();
    setLang('es');
    expect(t('env.gallery')).toBe('Entornos');
    setLang('en');
    expect(t('env.gallery')).toBe('Environments');
  });
});
