// Phase Y1, the product page with its variants: one exported page in place of one 360° viewer for each variant. The
// setting and its default for a project of before, the plan of a job (the views of each variant and its still), the
// jobs a Render makes, the queue that renders and packs it, the package's two layouts, and the strings in both
// languages. The player itself is checked in a real browser by tools/viewer360-check.mjs. The engine and the files are
// fakes; the rest is the real thing.

import { unzipSync } from 'three/examples/jsm/libs/fflate.module.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { activeCamera } from '../src/core/camera';
import { batchSize, expandJobs, jobVariant, migrateRender, settingsOf, viewerPageVariants, defaultRenderSettings, type RenderSettings } from '../src/core/render';
import { createStore, type ProjectState } from '../src/core/store';
import { DEFAULT_VIEWER, normaliseViewer, viewerPictures, type ViewerOutput } from '../src/core/viewer-output';
import { variantSwatch, viewerPlan } from '../src/core/viewer-page';
import { parseProject, serializeProject } from '../src/io/project';
import { memoryResultsStore } from '../src/io/results';
import { buildViewer, PLAYER_TEXT, variantSlugs, viewerHtml } from '../src/io/viewer360';
import { zipStore } from '../src/io/zip';
import * as cmd from '../src/ui/commands';
import type { AppServices, FrameRequest, FrameResult } from '../src/ui/ports';
import type { Ctx } from '../src/ui/reactive';
import { jobFrames, queueSettled } from '../src/ui/render-queue';
import { setLang, t, tIn, type StringKey } from '../src/ui/strings';
import { createUiStore } from '../src/ui/ui-state';
import { apply, exampleState, keyIds } from './helpers';

// The test runner turns a `?raw` style sheet into nothing: the page has its real one here, as a browser gets it.
vi.mock('../src/io/viewer360/player.css?raw', async () => ({ default: (await import('node:fs')).readFileSync('src/io/viewer360/player.css', 'utf8') }));

afterEach(() => setLang('en'));

const viewer = (patch: Partial<ViewerOutput> = {}): ViewerOutput => ({ ...DEFAULT_VIEWER, ...patch });
const unzip = async (b: Blob) => unzipSync(new Uint8Array(await b.arrayBuffer()));
const text = (b: Uint8Array) => new TextDecoder().decode(b);

/** The example with two variants of its bottle: "Blue" (as it comes) and "Copper" (the body in copper, the cap in chrome). */
function twoVariants(): { state: ProjectState; ids: Record<string, string> } {
  let s = exampleState();
  const ids = keyIds(s);
  s = apply(s, { type: 'variant/add', name: 'Blue' });
  s = apply(
    s,
    { type: 'material/assign', preset: 'COPPER', targets: [ids.body], mode: 'REPLACE' },
    { type: 'material/assign', preset: 'CHROME', targets: [ids.cap], mode: 'REPLACE' },
    { type: 'variant/add', name: 'Copper' },
  );
  return { state: s, ids };
}

describe('the setting', () => {
  it('a project of before has a viewer for each variant; a saved choice comes back; anything else is cleaned', () => {
    expect(DEFAULT_VIEWER.page).toBe(false);
    const { viewer: _v, ...old } = defaultRenderSettings();
    expect(settingsOf(old as RenderSettings).viewer.page).toBe(false);
    // A viewer saved by R2 has no `page`: it reads the default, and the rest as it was.
    const { page: _p, ...r2 } = viewer({ views: 24 });
    expect(migrateRender({ mode: 'VIEWER', viewer: r2 }).viewer).toEqual(viewer({ views: 24 }));
    expect(migrateRender({ mode: 'VIEWER', viewer: viewer({ page: true }) }).viewer.page).toBe(true);
    expect(normaliseViewer({ page: 'yes' }).page).toBe(false);
    expect(normaliseViewer({ page: true }).page).toBe(true);
    expect(normaliseViewer({ ...DEFAULT_VIEWER })).toBe(DEFAULT_VIEWER);
  });

  it('is saved with the project', async () => {
    const s = apply(exampleState(), { type: 'render/set', patch: { mode: 'VIEWER', viewer: viewer({ page: true }) } });
    const back = parseProject(await serializeProject(s).text());
    expect(back.render.viewer.page).toBe(true);
  });
});

describe('the plan of a job', () => {
  const cam = { elevation: 20 };

  it('is the views of each variant and then its still; a plain viewer has the views alone', () => {
    const v = viewer({ views: 4, rings: 2 });
    const plain = viewerPlan(cam, v, 0);
    expect(plain).toHaveLength(8);
    expect(plain.every((p) => !p.still && p.variant === 0)).toBe(true);
    const page = viewerPlan(cam, v, 3);
    expect(page).toHaveLength(3 * (8 + 1));
    expect(page.filter((p) => p.still).map((p) => p.variant)).toEqual([0, 1, 2]);
    // The variant's views come first, in the order of a plain viewer, and the still closes them.
    for (let k = 0; k < 3; k++) {
      const mine = page.slice(k * 9, k * 9 + 9);
      expect(mine.map((p) => p.variant)).toEqual(Array(9).fill(k));
      expect(mine.slice(0, 8).map((p) => p.view)).toEqual(plain.map((p) => p.view));
      expect(mine[8].still).toBe(true);
    }
  });

  it('has the still at the render size from the first view: the camera’s own height, the front', () => {
    const page = viewerPlan(cam, viewer({ views: 6, rings: 3 }), 2);
    for (const p of page.filter((x) => x.still)) expect(p.view).toMatchObject({ ring: 0, step: 0, angleDeg: 0, elevationDeg: 20 });
  });

  it('is what the job writes: jobFrames counts it, and a project with fewer than two variants has no page', () => {
    const { state } = twoVariants();
    const page: RenderSettings = { ...settingsOf(state.render), mode: 'VIEWER', variant: { kind: 'ALL' }, viewer: viewer({ views: 4, rings: 2, page: true }) };
    expect(viewerPageVariants(state, page)?.map((v) => v.name)).toEqual(['Blue', 'Copper']);
    const frames = jobFrames(state, page);
    expect(frames).toHaveLength(2 * (viewerPictures(activeCamera(state).elevation, page.viewer) + 1));
    expect(frames.filter((f) => f.still).map((f) => f.variant)).toEqual([0, 1]);
    expect(frames.map((f) => f.n)).toEqual(frames.map((_, i) => i + 1));
    // Not a page: one variant's views, as before; not all the variants, or a project with one: the same.
    expect(jobFrames(state, { ...page, viewer: viewer({ views: 4, rings: 2 }) })).toHaveLength(8);
    expect(viewerPageVariants(state, { ...page, variant: { kind: 'CURRENT' } })).toBeNull();
    expect(viewerPageVariants(exampleState(), page)).toBeNull();
    expect(viewerPageVariants(apply(state, { type: 'variant/remove', id: state.variants.list[0].id }), page)).toBeNull();
  });
});

describe('the jobs a Render makes', () => {
  it('make one job for the page, and one for each variant otherwise', () => {
    const { state } = twoVariants();
    const base: RenderSettings = { ...settingsOf(state.render), mode: 'VIEWER', variant: { kind: 'ALL' } };
    const each = expandJobs(state, { ...base, viewer: viewer({ views: 4 }) }, 1000, []);
    expect(each.map((j) => jobVariant(j)?.name)).toEqual(['Blue', 'Copper']);
    expect(batchSize(state, { ...base, viewer: viewer({ views: 4 }) })).toBe(2);
    const page = expandJobs(state, { ...base, viewer: viewer({ views: 4, page: true }) }, 1000, []);
    expect(page).toHaveLength(1);
    expect(jobVariant(page[0])).toBeNull();
    expect(page[0].settings.variant).toEqual({ kind: 'ALL' });
    expect(page[0].settings.viewer.page).toBe(true);
    expect(batchSize(state, { ...base, viewer: viewer({ views: 4, page: true }) })).toBe(1);
    // An image of every variant is still one job each: the page is the viewer's.
    expect(expandJobs(state, { ...base, mode: 'IMAGE', viewer: viewer({ page: true }) }, 1000, [])).toHaveLength(2);
  });

  it('keep the page when the project file is read again', async () => {
    const { state } = twoVariants();
    const base: RenderSettings = { ...settingsOf(state.render), mode: 'VIEWER', variant: { kind: 'ALL' }, viewer: viewer({ views: 4, page: true }) };
    const queued = apply(state, { type: 'render/enqueue', at: 1000, position: 'LAST', settings: base, studios: [] });
    const back = parseProject(await serializeProject(queued).text());
    expect(back.render.queue).toHaveLength(1);
    expect(back.render.queue[0].settings.variant).toEqual({ kind: 'ALL' });
  });
});

describe('the swatch of a variant', () => {
  it('is the colour of its main material; each variant has its own', () => {
    const { state } = twoVariants();
    const [blue, copper] = state.variants.list;
    const a = variantSwatch(state, blue);
    const b = variantSwatch(state, copper);
    expect(a).toMatch(/^#[0-9a-f]{6}$/);
    expect(b).toMatch(/^#[0-9a-f]{6}$/);
    expect(a).not.toBe(b);
    // The copper is warm: red above blue.
    expect(parseInt(b!.slice(1, 3), 16)).toBeGreaterThan(parseInt(b!.slice(5, 7), 16));
  });

  it('is none for a variant that shows no part with a colour', () => {
    const { state } = twoVariants();
    const empty = { ...state.variants.list[0], nodes: {} };
    expect(variantSwatch(state, empty)).toBeNull();
  });
});

// ---------------------------------------------------------------------------------------------------- the queue

interface Fake {
  ctx: Ctx;
  requests: FrameRequest[];
  saved: { name: string; blob: Blob }[];
  metered: number[];
}

function makeCtx(state: ProjectState): Fake {
  const results = memoryResultsStore();
  const fake: Fake = { ctx: null as unknown as Ctx, requests: [], saved: [], metered: [] };
  const services = {
    viewport: null,
    async renderFrame(req: FrameRequest): Promise<FrameResult> {
      fake.requests.push(req);
      const n = fake.requests.length;
      req.onProgress?.(0.5, 2, 0.1);
      const type = req.format === 'PNG' ? 'image/png' : 'image/jpeg';
      return { file: new Blob([`picture ${n}`], { type }), display: null, width: req.width, height: req.height, samples: 4, seconds: 0.25, tone: { exposureEv: fake.metered[n - 1] ?? 0, tonemap: 0 } };
    },
    results: { persistent: async () => results.persistent, list: () => results.list(), add: (m, f, d) => results.add(m, f, d), get: (id) => results.get(id), remove: (id) => results.remove(id), clear: () => results.clear() },
    files: {
      canChooseFolder: true,
      canOpenFolder: false,
      chooseFolder: async () => null,
      ensureAccess: async () => true,
      save: async (dest, name, blob) => {
        fake.saved.push({ name, blob });
        return dest.kind === 'FOLDER' ? ('FOLDER' as const) : ('DOWNLOAD' as const);
      },
      openFolder: async () => {},
    },
    archive: { zip: (entries: readonly { name: string; data: Blob }[]) => zipStore(entries) },
    viewer360: { build: buildViewer },
  } as Partial<AppServices> as AppServices;
  fake.ctx = { store: createStore(apply(state, { type: 'meta/rename', name: 'Bottle' })), ui: createUiStore(), services };
  return fake;
}

describe('a page in the queue', () => {
  it('renders every variant’s views and its still from the variant’s own look, and writes one package', async () => {
    const { state, ids } = twoVariants();
    const f = makeCtx(state);
    const { ctx } = f;
    ctx.store.dispatch({ type: 'render/set', patch: { mode: 'VIEWER', variant: { kind: 'ALL' }, viewer: viewer({ views: 4, rings: 2, page: true }) } });
    const before = ctx.store.get();
    await cmd.renderNow(ctx);
    await queueSettled(ctx);
    // One job, (8 views + 1 still) for each of the two variants.
    expect(ctx.store.get().render.queue.map((j) => [j.status, j.frame, j.frames, j.error])).toEqual([['DONE', 18, 18, null]]);
    expect(f.requests).toHaveLength(18);
    // The look of each request is its variant's: the body's material is the variant's.
    const body = (r: FrameRequest) => r.state!.scene.nodes[ids.body].material;
    const [blue, copper] = state.variants.list.map((v) => v.nodes[ids.body].material);
    expect(blue).not.toBe(copper);
    expect(f.requests.map(body)).toEqual([...Array(9).fill(blue), ...Array(9).fill(copper)]);
    // The still is the first view's, at the render size.
    expect(f.requests[8].width).toBe(f.requests[0].width);
    expect(f.requests[8].state!.camera.cameras[f.requests[8].camera!]).toEqual(f.requests[0].state!.camera.cameras[f.requests[0].camera!]);
    // The open project is as it was.
    expect([ctx.store.get().scene, ctx.store.get().camera, ctx.store.get().animation]).toEqual([before.scene, before.camera, before.animation]);
    expect(f.saved.map((x) => x.name)).toEqual(['Bottle_Camera 1_0001_360.zip', 'Bottle_Camera 1_0001_360.html']);
    const files = await unzip(f.saved[0].blob);
    const dir = 'bottle-camera-1-0001-360';
    expect(Object.keys(files)).toEqual([
      `${dir}/index.html`,
      `${dir}/embed.txt`,
      ...['blue', 'copper'].flatMap((v) => Array.from({ length: 8 }, (_, i) => `${dir}/frames/${v}/00${i}.jpg`)),
      `${dir}/stills/blue.jpg`,
      `${dir}/stills/copper.jpg`,
    ]);
    // Each file holds the picture the queue rendered for it.
    expect(text(files[`${dir}/frames/blue/000.jpg`])).toBe('picture 1');
    expect(text(files[`${dir}/stills/blue.jpg`])).toBe('picture 9');
    expect(text(files[`${dir}/frames/copper/007.jpg`])).toBe('picture 17');
    expect(text(files[`${dir}/stills/copper.jpg`])).toBe('picture 18');
    const done = ctx.ui.get().viewerDone!;
    expect([done.zip, done.html, done.views]).toEqual([f.saved[0].name, f.saved[1].name, 16]);
    // The history keeps the first view, once.
    expect(ctx.ui.get().results.map((r) => r.name)).toEqual(['Bottle_Camera 1_0001.jpg']);
  });

  it('meters the automatic exposure for each variant on its first view, and its still has the same', async () => {
    const { state } = twoVariants();
    const f = makeCtx({ ...state, image: { ...state.image, exposureMode: 'AUTO' } });
    // 4 views and a still for each variant.
    f.metered = [1.5, 0, 0, 0, 0, 2.5];
    f.ctx.store.dispatch({ type: 'render/set', patch: { mode: 'VIEWER', variant: { kind: 'ALL' }, viewer: viewer({ views: 4, rings: 1, page: true, single: false }) } });
    await cmd.renderNow(f.ctx);
    await queueSettled(f.ctx);
    const ev = f.requests.map((r) => (r.state!.image.exposureMode === 'AUTO' ? 'auto' : r.state!.image.exposureEv));
    expect(ev).toEqual(['auto', 1.5, 1.5, 1.5, 1.5, 'auto', 2.5, 2.5, 2.5, 2.5]);
  });

  it('with the page off, each variant has its own viewer and no still, as before', async () => {
    const { state } = twoVariants();
    const f = makeCtx(state);
    f.ctx.store.dispatch({ type: 'render/set', patch: { mode: 'VIEWER', variant: { kind: 'ALL' }, viewer: viewer({ views: 4, single: false }) } });
    await cmd.renderNow(f.ctx);
    await queueSettled(f.ctx);
    expect(f.requests).toHaveLength(8);
    expect(f.saved).toHaveLength(2);
    expect(Object.keys(await unzip(f.saved[0].blob)).filter((n) => n.includes('stills/'))).toEqual([]);
  });

  it('a project that lost a variant since is no page: the one left has a viewer of its own', async () => {
    const { state } = twoVariants();
    const f = makeCtx(state);
    f.ctx.store.dispatch({ type: 'render/set', patch: { mode: 'VIEWER', variant: { kind: 'ALL' }, viewer: viewer({ views: 4, page: true }) } });
    await cmd.renderNow(f.ctx);
    await queueSettled(f.ctx);
    expect(f.ctx.store.get().render.queue[0].status).toBe('DONE');
    // The same settings on a project that has lost a variant: fewer than two is no page.
    const lost = makeCtx(apply(state, { type: 'variant/remove', id: state.variants.list[1].id }));
    lost.ctx.store.dispatch({ type: 'render/set', patch: { mode: 'VIEWER', variant: { kind: 'ALL' }, viewer: viewer({ views: 4, page: true }) } });
    await cmd.renderNow(lost.ctx);
    await queueSettled(lost.ctx);
    // One variant left: it is not a page, but a viewer of that variant.
    expect(lost.requests).toHaveLength(4);
  });
});

// ---------------------------------------------------------------------------------------------------- the package

const pictures = (n: number, tag: string, type = 'image/jpeg') => Array.from({ length: n }, (_, i) => new Blob([`${tag}${i}`], { type }));
const pack = { title: 'Bottle', lang: 'en' as const, pictures: [] as Blob[], views: 4, width: 800, height: 600, autoRotate: false, folder: 'Bottle 360', single: true };
const variants = (type = 'image/jpeg') => [
  { name: 'Blue', swatch: '#2255aa', pictures: pictures(4, 'b', type), still: new Blob(['still-b'], { type }) },
  { name: 'Copper', swatch: '#b87333', pictures: pictures(4, 'c', type), still: new Blob(['still-c'], { type }) },
];
const dataOf = (html: string) => JSON.parse(/id="v360-data">([\s\S]*?)<\/script>/.exec(html)![1]);

describe('the package of a page', () => {
  it('has the layout of a viewer with each variant’s frames in its own folder and its still in stills/', async () => {
    const out = await buildViewer({ ...pack, variants: variants() });
    const files = await unzip(out.zip);
    expect(Object.keys(files)).toEqual([
      'bottle-360/index.html',
      'bottle-360/embed.txt',
      ...['blue', 'copper'].flatMap((v) => [0, 1, 2, 3].map((i) => `bottle-360/frames/${v}/00${i}.jpg`)),
      'bottle-360/stills/blue.jpg',
      'bottle-360/stills/copper.jpg',
    ]);
    expect(text(files['bottle-360/stills/copper.jpg'])).toBe('still-c');
    const data = dataOf(text(files['bottle-360/index.html']));
    expect(data.variants.map((v: { name: string; swatch: string; still: string; files: string[] }) => [v.name, v.swatch, v.still, v.files[3]])).toEqual([
      ['Blue', '#2255aa', 'stills/blue.jpg', 'frames/blue/003.jpg'],
      ['Copper', '#b87333', 'stills/copper.jpg', 'frames/copper/003.jpg'],
    ]);
    // The first variant is what loads first: its files are the page's.
    expect(data.files).toEqual(data.variants[0].files);
    expect(out.embed).toContain('src="bottle-360/index.html"');
  });

  it('is still one folder or one HTML file: the single file has the pictures and the stills inside, with the same rule', async () => {
    const out = await buildViewer({ ...pack, variants: variants('image/png') });
    expect(Object.keys(await unzip(out.zip))).toContain('bottle-360/stills/blue.png');
    const data = dataOf(await out.html!.text());
    expect(data.variants[1].files[0]).toBe(`data:image/png;base64,${btoa('c0')}`);
    expect(data.variants[1].still).toBe(`data:image/png;base64,${btoa('still-c')}`);
    // Its size counts the stills: 8 pictures and 2 stills.
    expect(out.singleBytes).toBe([...Array(8).fill(2), 7, 7].reduce((n: number, b: number) => n + 4 * Math.ceil(b / 3), 0));
    expect((await buildViewer({ ...pack, single: false, variants: variants() })).html).toBeNull();
  });

  it('a package of a plain viewer is as R2 wrote it', async () => {
    const out = await buildViewer({ ...pack, pictures: pictures(4, 'p') });
    expect(Object.keys(await unzip(out.zip))).toEqual(['bottle-360/index.html', 'bottle-360/embed.txt', ...[0, 1, 2, 3].map((i) => `bottle-360/frames/00${i}.jpg`)]);
    const page = text((await unzip(out.zip))['bottle-360/index.html']);
    expect(page).not.toContain('id="v360-variants"');
    expect(page).not.toContain('id="v360-photo"');
    expect(dataOf(page).variants).toBeUndefined();
  });

  it('names a variant for any web space, and tells two apart', () => {
    expect(variantSlugs(['Blue', 'blue', 'Año 1 «Rojo»', '瓶', '../..', 'Blue'])).toEqual(['blue', 'blue-2', 'ano-1-rojo', 'variant', 'variant-2', 'blue-3']);
    expect(variantSlugs(['Viewer 360'])).toEqual(['viewer-360']);
  });

  it('has a picker and a Photo overlay a keyboard and a screen reader can use, in the language asked for', () => {
    for (const lang of ['en', 'es'] as const) {
      const txt = PLAYER_TEXT[lang];
      const list = [
        { name: 'Blue', swatch: '#2255aa', thumb: null, files: Array(4).fill('a.jpg'), still: 's.jpg' },
        { name: 'Copper', swatch: null, thumb: null, files: Array(4).fill('b.jpg'), still: 't.jpg' },
      ];
      const html = viewerHtml({ ...pack, lang }, list[0].files, null, list);
      expect(html).toContain(`<html lang="${lang}">`);
      expect(html).toContain(`role="radiogroup" aria-label="${txt.variants}"`);
      expect(html).toContain(`id="v360-photo" aria-label="${txt.photo}"`.replace('id="v360-photo" ', 'id="v360-photo" role="dialog" aria-modal="true" '));
      expect(html).toContain(`aria-label="${txt.photo}" title="${txt.photo}"`);
      expect(html).toContain(`aria-label="${txt.closePhoto}"`);
      expect(dataOf(html).text.photoOf).toBe(txt.photoOf);
      expect(html).toContain('<img id="v360-photo-img" alt="">');
    }
  });

  it('takes only a colour and a data picture for a swatch, and escapes the names', () => {
    const evil = `</script><img src=x onerror=alert(1)>"'`;
    const html = viewerHtml(pack, ['a.jpg'], null, [
      { name: evil, swatch: 'red;background:url(//x)', thumb: 'https://x.test/a.png', files: ['a.jpg'], still: 's.jpg' },
      { name: 'Ok', swatch: '#ABCDEF', thumb: 'data:image/png;base64,AAAA', files: ['b.jpg'], still: 't.jpg' },
    ]);
    const data = dataOf(html);
    expect(data.variants.map((v: { swatch: string | null; thumb: string | null }) => [v.swatch, v.thumb])).toEqual([
      [null, null],
      ['#abcdef', 'data:image/png;base64,AAAA'],
    ]);
    expect(data.variants[0].name).toBe(evil);
    expect(html.match(/<script/g)).toHaveLength(2);
    expect(html).not.toContain('<img src=x');
    expect(html).not.toContain('\r');
  });
});

describe('the words, in both languages', () => {
  it('the page’s labels exist in English and Spanish, and differ', () => {
    for (const k of ['variants', 'photo', 'photoOf', 'closePhoto'] as const) {
      expect(PLAYER_TEXT.en[k].length).toBeGreaterThan(0);
      expect(PLAYER_TEXT.es[k].length).toBeGreaterThan(0);
      expect(PLAYER_TEXT.es[k]).not.toBe(PLAYER_TEXT.en[k]);
    }
    expect(Object.keys(PLAYER_TEXT.es).sort()).toEqual(Object.keys(PLAYER_TEXT.en).sort());
  });

  it('the interface’s strings exist in both and the Spanish is its own', () => {
    const keys: StringKey[] = ['rw.viewerPage', 'rw.viewerPageNote', 'rw.viewerPageChoose', 'variants.allLooks', 'render.pageNeedsVariants'];
    for (const k of keys) {
      const en = tIn('en', k);
      const es = tIn('es', k);
      expect(en).not.toBe(k);
      expect(es).not.toBe(k);
      expect(es).not.toBe(en);
    }
    setLang('es');
    expect(t('rw.viewerPage')).toBe('Una página con todas las variantes');
  });
});

// ---------------------------------------------------------------------------------------------------- the browser's fixture

/**
 * With REPACKSHOT_Y1_PACKAGE set to a folder, writes there the packages tools/viewer360-page-check.mjs opens in a real
 * browser: pictures drawn here (no engine), an English package unpacked, its single HTML file, and a Spanish one that
 * turns by itself. Not part of the suite otherwise.
 */
describe.runIf(!!process.env.REPACKSHOT_Y1_PACKAGE)('the fixture of the browser check', () => {
  it('writes the packages', async () => {
    const { mkdirSync, writeFileSync } = await import('node:fs');
    const { deflateSync } = await import('node:zlib');
    const { dirname, join } = await import('node:path');
    const out = process.env.REPACKSHOT_Y1_PACKAGE!;
    const crcTable = Array.from({ length: 256 }, (_, n) => {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      return c >>> 0;
    });
    const crc = (b: Uint8Array) => {
      let c = 0xffffffff;
      for (const x of b) c = crcTable[(c ^ x) & 255] ^ (c >>> 8);
      return (c ^ 0xffffffff) >>> 0;
    };
    const chunk = (type: string, data: Uint8Array) => {
      const b = new Uint8Array(12 + data.length);
      const v = new DataView(b.buffer);
      v.setUint32(0, data.length);
      b.set(new TextEncoder().encode(type), 4);
      b.set(data, 8);
      v.setUint32(8 + data.length, crc(b.subarray(4, 8 + data.length)));
      return b;
    };
    /** A picture of a product turned `deg` degrees: a bottle in `rgb` over a floor, its highlight sliding as it turns. */
    const png = (w: number, h: number, rgb: number[], deg: number): Blob => {
      const px = new Uint8Array(h * (1 + w * 3));
      const cx = w / 2;
      const half = w * 0.14 * (0.7 + 0.3 * Math.abs(Math.cos((deg * Math.PI) / 180)));
      const hit = (deg / 360) * 2 * Math.PI;
      for (let y = 0; y < h; y++) {
        const row = y * (1 + w * 3);
        for (let x = 0; x < w; x++) {
          const floor = y > h * 0.78;
          const grey = floor ? 226 - (y - h * 0.78) * 0.3 : 243 - y * 0.02;
          let c = [grey, grey, grey];
          const body = y > h * 0.3 && y < h * 0.8 && Math.abs(x - cx) < half;
          const neck = y > h * 0.14 && y <= h * 0.3 && Math.abs(x - cx) < half * 0.38;
          if (body || neck) {
            const u = (x - cx) / half;
            const shade = 0.55 + 0.45 * Math.sqrt(Math.max(0, 1 - u * u));
            const glint = Math.max(0, 1 - Math.abs(u - 0.5 * Math.sin(hit)) * 6) * 0.55;
            c = rgb.map((k) => Math.min(255, k * shade + 255 * glint));
          }
          const o = row + 1 + x * 3;
          px[o] = c[0];
          px[o + 1] = c[1];
          px[o + 2] = c[2];
        }
      }
      const head = new Uint8Array(13);
      new DataView(head.buffer).setUint32(0, w);
      new DataView(head.buffer).setUint32(4, h);
      head.set([8, 2, 0, 0, 0], 8);
      const sig = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
      return new Blob([sig, chunk('IHDR', head), chunk('IDAT', deflateSync(px)), chunk('IEND', new Uint8Array(0))], { type: 'image/png' });
    };
    const look = [
      { name: 'Blue', swatch: '#2255aa', rgb: [34, 85, 170] },
      { name: 'Copper', swatch: '#b87333', rgb: [184, 115, 51] },
      { name: 'Graphite', swatch: '#3a3d42', rgb: [58, 61, 66] },
    ];
    for (const [dir, lang, autoRotate] of [['en', 'en', false], ['es', 'es', true]] as const) {
      const built = await buildViewer({
        title: 'Bottle',
        lang,
        pictures: [],
        views: 12,
        width: 480,
        height: 360,
        autoRotate,
        folder: 'bottle',
        single: true,
        variants: look.map((l) => ({ name: l.name, swatch: l.swatch, pictures: Array.from({ length: 12 }, (_, i) => png(480, 360, l.rgb, i * 30)), still: png(960, 720, l.rgb, 20) })),
      });
      for (const [name, data] of Object.entries(await unzip(built.zip))) {
        const file = join(out, dir, name);
        mkdirSync(dirname(file), { recursive: true });
        writeFileSync(file, data);
      }
      writeFileSync(join(out, dir, 'single.html'), new Uint8Array(await built.html!.arrayBuffer()));
    }
  });
});
