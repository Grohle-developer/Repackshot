// Phase L11: the shape of a light's emission: a procedural profile (the feather, the hot centre, barn doors, an egg-crate grid),
// a gobo, and the flags and reflectors that cut and bounce it. The engine (rt-core, tested there) and the GPU shader
// (tools/gpu-check.mjs) light; the page decides what each light says: this checks what travels in the RSB (the `LMOD` section and
// the gobo's `IMGS` image), the limits, the cards' placement and their one undo step, the strings, and with the real rt.wasm
// the fixture scene's pinned image and a scene the page writes.

import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import { GOBOS } from '../src/data/gobos';
import { createStore, type ProjectState } from '../src/core/store';
import { registerImage } from '../src/core/images';
import { registerLabelImage } from '../src/core/material-examples';
import { textureImages } from '../src/core/textures';
import { loadProject, placeTextureImages, serializeProject } from '../src/io/project';
import { goboImageId, goboImagesOf, goboValues, hasLightShaping, hasProfile, newGobo, profileValues } from '../src/core/light-shaping';
import { lightPosition, rigPivot } from '../src/core/lighting';
import { LIGHT_CARD_KINDS, LIGHT_CARDS, placeLightCard } from '../src/core/light-cards';
import { lightToRsb, LIGHT_RECT, LIGHT_SPOT, projectScene, writeRsb } from '../src/io/rsb';
import { ENGINE_FEATURE_LIGHT_SHAPES, readsLightShapes } from '../src/render/engine';
import { addLightCard } from '../src/ui/panels/light-shaping';
import { STRINGS } from '../src/ui/strings';
import { apply, exampleState } from './helpers';
import { sections } from './rsb-reader';
import { thumbView } from './set-heroes';
import { fnv1a, loadRt, pinned, renderWithPasses, resolveRgb, RT_WASM } from './wasm-engine';

const view = () => thumbView({}, 64, 64, 8);
const first = (s: ProjectState) => s.studio.lights[0];
const set = (s: ProjectState, id: string, patch: object): ProjectState => apply(s, { type: 'studio/setLight', id, patch } as never);

/** A catalogue gobo's picture in the registry, as io/gobo.ts leaves it: 64 x 64 grey, a bar across. */
beforeAll(() => {
  const grey = new Uint8Array(64 * 64).map((_, k) => (Math.floor(k / 64) > 28 && Math.floor(k / 64) < 33 ? 255 : 0));
  const rgba = new Uint8Array(grey.length * 4);
  grey.forEach((g, i) => rgba.set([g, g, g, 255], 4 * i));
  registerImage('gobo:dots', 'dots.png', { format: 'PNG', bytes: new Uint8Array(), width: 64, height: 64, channels: 1, rgba8: rgba });
});

/** The decoded `LMOD`: per light the profile, the gobo's image and its four numbers. */
function lmod(bytes: Uint8Array) {
  const sec = sections(bytes).find((x) => x.tag === 'LMOD');
  if (!sec) return null;
  const v = sec.payload;
  const out = [];
  for (let i = 0, n = v.getUint32(0, true); i < n; i++) {
    const at = 4 + 40 * i;
    const f = (k: number) => v.getFloat32(at + 4 * k, true);
    out.push({ edge: f(0), hot: f(1), barn: f(2), barnSoft: f(3), grid: f(4), gobo: v.getUint32(at + 20, true), fov: f(6), depth: f(7), rotation: f(8), blur: f(9) });
  }
  expect(4 + 40 * out.length).toBe(v.byteLength);
  return out;
}

const imageCount = (bytes: Uint8Array): number => {
  const sec = sections(bytes).find((x) => x.tag === 'IMGS');
  return sec ? sec.payload.getUint32(0, true) : 0;
};

describe('the profile and the gobo in the RSB', () => {
  it('a scene whose lights have none writes no section, the bytes of before', () => {
    const s = exampleState();
    const bytes = writeRsb(projectScene(s, view()).scene);
    expect(lmod(bytes)).toBeNull();
    // Nothing set, or set to nothing: no profile.
    const same = set(s, first(s).id, { profile: { edge: 0, hot: 0, barn: 0, grid: 0 } });
    expect(writeRsb(projectScene(same, view()).scene)).toEqual(bytes);
    expect(hasLightShaping(first(same))).toBe(false);
  });

  it('a panel carries its profile, in range, and nothing else', () => {
    const s = set(exampleState(), first(exampleState()).id, { profile: { edge: 0.3, hot: 1.7, barn: 5, barnSoft: 0.4, grid: 60 } });
    const row = lmod(writeRsb(projectScene(s, view()).scene))![0];
    // The hot centre is clamped to 1 and the barn doors' angle to their least (10).
    expect(row).toMatchObject({ edge: expect.closeTo(0.3, 5), hot: 1, barn: 10, barnSoft: expect.closeTo(0.4, 5), grid: 60, gobo: 0xffffffff });
    expect(profileValues({ barn: 200 }).barn).toBe(89);
    expect(hasProfile({ barnSoft: 0.5 })).toBe(false);
  });

  it('a spot keeps its hot centre and its gobo, and a gobo brings its picture into the file', () => {
    let s = apply(exampleState(), { type: 'studio/addLight', kind: 'SPOT' });
    const spot = s.studio.lights[s.studio.lights.length - 1];
    s = set(s, spot.id, { profile: { hot: 0.5, edge: 0.9, barn: 40 }, gobo: { ...newGobo({ asset: 'dots' }, 52), rotation: 20, blur: 0.1 } });
    const built = projectScene(s, view());
    const bytes = writeRsb(built.scene);
    const rows = lmod(bytes)!;
    const row = rows[rows.length - 1];
    // A spot has no feather and no barn doors: they are not written for it. Its gobo has no depth.
    expect(row).toMatchObject({ edge: 0, hot: 0.5, barn: 0, grid: 0, gobo: 0, fov: 52, depth: 0, rotation: 20 });
    expect(row.blur).toBeCloseTo(0.1, 5);
    expect(imageCount(bytes)).toBe(1);
    // The image is the picture as a linear grey of IMGS, once however many lights use it.
    const twice = set(s, first(s).id, { gobo: newGobo({ asset: 'dots' }) });
    const both = writeRsb(projectScene(twice, view()).scene);
    expect(imageCount(both)).toBe(1);
    expect(lmod(both)!.filter((r) => r.gobo === 0).length).toBe(2);
    // A different picture is another file: the key of the geometry changes with it.
    expect(projectScene(s, view()).meshKey).toBe(built.meshKey);
    const without = set(s, spot.id, { gobo: undefined });
    expect(projectScene(without, view()).meshKey).not.toBe(built.meshKey);
  });

  it('lightToRsb attaches the shape to a rect or a disk and to a spot, not to a sun or a point', () => {
    const base = exampleState();
    const l = first(base);
    const p = { profile: { hot: 0.4 } };
    const goboImage = () => 3;
    expect(lightToRsb(set(base, l.id, p), first(set(base, l.id, p)), { goboImage }).kind).toBe(LIGHT_RECT);
    expect(lightToRsb(set(base, l.id, p), first(set(base, l.id, p)), { goboImage }).shape).toMatchObject({ hot: 0.4 });
    const sun = { ...l, type: 'SUN' as const, profile: { hot: 0.4 } };
    expect(lightToRsb(base, sun).shape).toBeUndefined();
    const spot = { ...l, type: 'SPOT' as const, profile: { hot: 0.4 }, gobo: newGobo({ asset: 'dots' }) };
    const r = lightToRsb(base, spot, { goboImage });
    expect(r.kind).toBe(LIGHT_SPOT);
    expect(r.shape?.gobo?.image).toBe(3);
    // A picture that has not been read (no pixels yet): the light has the rest of its shape.
    expect(lightToRsb(base, spot, { goboImage: () => -1 }).shape?.gobo).toBeUndefined();
  });

  it('the limits keep the gobo in range, and an unknown picture is none', () => {
    const g = goboValues({ asset: 'dots', fov: 500, depth: -3, rotation: Number.NaN, blur: 9 })!;
    expect(g).toMatchObject({ fov: 170, depth: 0, rotation: 0, blur: 1 });
    expect(goboValues({ asset: 'not-there', fov: 40, depth: 1, rotation: 0, blur: 0 })).toBeUndefined();
    expect(goboImageId({ asset: 'dots', fov: 40, depth: 1, rotation: 0, blur: 0 })).toBe('gobo:dots');
    expect(goboImagesOf([{ gobo: newGobo({ asset: 'dots' }), enabled: true }, { gobo: newGobo({ asset: 'dots' }), enabled: true }])).toHaveLength(1);
  });

  it('the catalogue is A6’s twelve masks, each with both languages', () => {
    expect(GOBOS.map((g) => g.id)).toEqual(JSON.parse(readFileSync('public/assets/gobo/index.json', 'utf8')).gobos.map((g: { id: string }) => g.id));
    for (const g of GOBOS) expect([g.label.en, g.label.es, g.hint.en, g.hint.es].every((x) => x.length > 0)).toBe(true);
  });
});

describe('an imported gobo', () => {
  it('travels in the project like a texture, and comes back as the same light', async () => {
    const ref = registerLabelImage();
    const store = createStore(exampleState());
    const id = first(store.get()).id;
    store.dispatch({ type: 'studio/setLight', id, patch: { gobo: newGobo({ image: ref }) } } as never);
    const state = store.get();
    expect([...textureImages(state).keys()]).toContain(ref.id);
    const text = await serializeProject(state).text();
    const loaded = loadProject(text);
    expect(loaded.images.map((i) => i.id)).toContain(ref.id);
    const placed = placeTextureImages(loaded.state, loaded.images);
    expect(placed.missing).toBe(0);
    expect(placed.state.studio.lights.find((l) => l.id === id)?.gobo?.image).toEqual(ref);
    expect(await serializeProject(placed.state).text()).toBe(text);
    // Its pixels go into the file as one grey channel, whatever the picture's.
    const bytes = writeRsb(projectScene(state, view()).scene);
    expect(imageCount(bytes)).toBe(1);
    const row = lmod(bytes)![0];
    expect(row.gobo).toBe(0);
  });
});

describe('the engine’s feature bit', () => {
  it('is bit 27', () => {
    expect(ENGINE_FEATURE_LIGHT_SHAPES).toBe(2 ** 27);
    expect(readsLightShapes(2 ** 27)).toBe(true);
    expect(readsLightShapes(2 ** 26)).toBe(false);
    expect(readsLightShapes(undefined)).toBe(false);
  });
});

describe('the cards', () => {
  it('place themselves the same way every time, hidden to the camera in one undo step', () => {
    const s0 = exampleState();
    const key = first(s0);
    const a = placeLightCard(s0, key, 'FLAG');
    expect(placeLightCard(s0, key, 'FLAG')).toEqual(a);
    const store = createStore(s0);
    const ctx = { store } as unknown as Parameters<typeof addLightCard>[0];
    const before = Object.keys(store.get().scene.nodes).length;
    addLightCard(ctx, key.id, 'FLAG');
    const state = store.get();
    expect(Object.keys(state.scene.nodes).length).toBe(before + 1);
    const card = state.scene.nodes[state.selection.ids[0]];
    expect(card.cameraHidden).toBe(true);
    expect(card.primitive?.kind).toBe('PLANE');
    expect(card.transform.position).toEqual(a.position);
    expect(store.history().undo).toHaveLength(1);
    store.undo();
    expect(Object.keys(store.get().scene.nodes).length).toBe(before);
    store.redo();
    expect(Object.values(store.get().scene.nodes).filter((n) => n.cameraHidden).length).toBe(1);
  });

  it('a flag stands between the light and the product, a bounce card on the far side, facing both', () => {
    const s = exampleState();
    const key = first(s);
    const flag = placeLightCard(s, key, 'FLAG');
    const bounce = placeLightCard(s, key, 'BOUNCE');
    // The flag is nearer the light than the pivot is; the bounce card is on the other side of the pivot.
    const at = lightPosition(s, key);
    const away = (p: readonly number[]) => Math.hypot(p[0] - at[0], p[1] - at[1], p[2] - at[2]);
    const pivot = rigPivot(s);
    expect(away(flag.position)).toBeLessThan(away(pivot));
    expect(away(bounce.position)).toBeGreaterThan(away(pivot));
    expect(LIGHT_CARD_KINDS).toEqual(['FLAG', 'NEGATIVE_FILL', 'BOUNCE', 'SILVER']);
    expect(LIGHT_CARDS.FLAG.material).toBe('CARD_BLACK');
    expect(LIGHT_CARDS.BOUNCE.material).toBe('CARD_WHITE');
    expect(LIGHT_CARDS.SILVER.material).toBe('ALU_BRUSH');
    // Neither stands in the floor.
    expect(flag.position[2]).toBeGreaterThan(0);
    expect(bounce.position[2]).toBeGreaterThan(0);
  });
});

describe('the light inspector’s edits', () => {
  it('are store actions that undo and redo, and a duplicate keeps them', () => {
    const store = createStore(exampleState());
    const id = first(store.get()).id;
    store.dispatch({ type: 'studio/setLight', id, patch: { profile: { hot: 0.6 }, gobo: newGobo({ asset: 'dots' }) } } as never);
    expect(first(store.get()).profile).toEqual({ hot: 0.6 });
    expect(first(store.get()).gobo?.asset).toBe('dots');
    store.dispatch({ type: 'studio/duplicateLight', id } as never);
    const copy = store.get().studio.lights.find((l) => l.id !== id && l.profile?.hot === 0.6);
    expect(copy?.gobo?.asset).toBe('dots');
    store.undo();
    store.undo();
    expect(first(store.get()).profile).toBeUndefined();
    store.redo();
    expect(first(store.get()).profile).toEqual({ hot: 0.6 });
  });
});

describe('the strings', () => {
  it('every lightShape key and the status note exist in English and in Spanish', () => {
    const keys = Object.keys(STRINGS.en).filter((k) => k.startsWith('lightShape.') || k === 'status.shapesApprox');
    expect(keys.length).toBeGreaterThan(15);
    for (const k of keys) {
      const [en, es] = [STRINGS.en, STRINGS.es].map((t) => (t as Record<string, string>)[k]);
      expect(en.length, k).toBeGreaterThan(0);
      expect(es.length, k).toBeGreaterThan(0);
    }
    for (const kind of LIGHT_CARD_KINDS) {
      const c = LIGHT_CARDS[kind];
      expect([c.label.en, c.label.es, c.aux.en, c.aux.es].every((x) => x.length > 0)).toBe(true);
    }
  });
});

const FIXTURE = new Uint8Array(readFileSync('tests/fixtures/l11.rsb'));
const live = RT_WASM ? describe : describe.skip;

live('the real rt.wasm draws light profiles and gobos', () => {
  it('says so, and renders the engine’s scene to rt-core’s pinned image', async () => {
    const rt = await loadRt();
    const features = (rt as unknown as { rt_features?: () => number }).rt_features;
    expect(readsLightShapes(features!())).toBe(true);
    const { image } = renderWithPasses(rt, FIXTURE, 160, 120, 4, 0);
    expect(fnv1a(resolveRgb(image, 4))).toBe(pinned('engine/crates/rt-core/src/render.rs', 'PINNED_L11_LIGHTS_4SPP'));
  });

  it('renders a scene the page writes: the gobo is on the floor, and without it the light is plain', async () => {
    const rt = await loadRt();
    const [w, h, spp] = [96, 72, 16];
    const alone = (patch: object): ProjectState => {
      let s = apply(exampleState(), { type: 'studio/addLight', kind: 'SPOT' });
      const own = s.studio.lights[s.studio.lights.length - 1].id;
      for (const l of s.studio.lights) if (l.id !== own) s = set(s, l.id, { enabled: false });
      s = apply(s, { type: 'env/set', patch: { strength: 0 } });
      return set(s, own, { power: 40, ...patch });
    };
    const render = (state: ProjectState): Float32Array => {
      const rsb = writeRsb(projectScene(state, { width: w, height: h, maxSamples: spp, maxSeconds: 0 }).scene);
      return resolveRgb(renderWithPasses(rt, rsb, w, h, spp, 0).image, spp);
    };
    const total = (rgb: Float32Array): number => rgb.reduce((a, v) => a + v, 0);
    const dark = total(render(alone({ power: 0 })));
    const plain = render(alone({}));
    const gobo = render(alone({ gobo: newGobo({ asset: 'dots' }, 40) }));
    expect(total(plain) - dark).toBeGreaterThan(1);
    // The mask has a bar across a dark plate: it takes most of the light away and changes the picture.
    expect(fnv1a(gobo)).not.toBe(fnv1a(plain));
    expect(total(gobo) - dark).toBeLessThan(0.7 * (total(plain) - dark));
  });
});
