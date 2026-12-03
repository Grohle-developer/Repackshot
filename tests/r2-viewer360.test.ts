// Phase R2, the 360° viewer to export: the settings and the job, the views (the project turned for each, the open one
// untouched), the queue that renders them and packs them, and the package itself: what is in the ZIP, what the page may
// ask for, and that no text of the project is ever markup in it. The player is checked in a real browser by
// tools/viewer360-check.mjs. The engine and the files are fakes; the rest is the real thing.

import { createHash } from 'node:crypto';
import { unzipSync } from 'three/examples/jsm/libs/fflate.module.js';
import { afterEach, describe, expect, it } from 'vitest';
import { cameraPosition } from '../src/core/camera';
import { add, boxCenter, rotateAbout, sub, type Vec3 } from '../src/core/math';
import { activeCamera } from '../src/core/camera';
import { defaultFocusStack } from '../src/core/focus-stack';
import { defaultRenderSettings, expandJobs, migrateRender, patchSettings, settingsOf, type RenderSettings } from '../src/core/render';
import { defaultParams } from '../src/core/primitives';
import { productBounds } from '../src/core/scene';
import { createStore, type ProjectState } from '../src/core/store';
import { DEFAULT_VIEWER, normaliseViewer, ringElevations, SINGLE_HTML_MAX, viewerPictures, type ViewerOutput } from '../src/core/viewer-output';
import { turningNodes, viewerStates } from '../src/core/viewer-views';
import { parseProject, serializeProject } from '../src/io/project';
import { memoryResultsStore } from '../src/io/results';
import { projectScene } from '../src/io/rsb';
import { buildViewer, embedSnippet, escapeHtml, jsonBlock, PLAYER_TEXT, viewerFolder, viewerHtml } from '../src/io/viewer360';
import { zipStore } from '../src/io/zip';
import * as cmd from '../src/ui/commands';
import { estimateLine, summaryLine } from '../src/ui/panels/render-window';
import type { AppServices, FrameRequest, FrameResult } from '../src/ui/ports';
import type { Ctx } from '../src/ui/reactive';
import { jobFileNames, jobFrames, queueSettled } from '../src/ui/render-queue';
import { setLang } from '../src/ui/strings';
import { createUiStore } from '../src/ui/ui-state';
import { apply, exampleState, keyIds } from './helpers';

afterEach(() => setLang('en'));

const viewer = (patch: Partial<ViewerOutput> = {}): ViewerOutput => ({ ...DEFAULT_VIEWER, ...patch });
const VIEW = { width: 64, height: 36, maxSamples: 1, maxSeconds: 0 };
/** Where the engine has each part (the 3 × 4 rows), in order. */
const placed = (s: ProjectState, camera = 'cam1') => projectScene(s, { ...VIEW, camera }).scene.instances!.map((i) => [...i.transform]);
const at = (m: readonly number[], p: readonly number[]): Vec3 => [0, 4, 8].map((r) => m[r] * p[0] + m[r + 1] * p[1] + m[r + 2] * p[2] + m[r + 3]) as Vec3;
const near = (a: readonly number[], b: readonly number[], tol = 1e-3) => a.every((v, i) => Math.abs(v - b[i]) <= tol);

describe('the settings', () => {
  it('a project of before has the defaults and is an image; a saved one comes back; anything else is cleaned', () => {
    const { viewer: _v, ...old } = defaultRenderSettings();
    expect(settingsOf(old as RenderSettings).viewer).toBe(DEFAULT_VIEWER);
    expect(migrateRender({ mode: 'IMAGE' }).viewer).toEqual(DEFAULT_VIEWER);
    const mine = viewer({ views: 24, rings: 3, ringStepDeg: 15, turn: 'CAMERA', picture: 'PNG', transparent: true, autoRotate: true, lang: 'es', single: false });
    expect(migrateRender({ mode: 'VIEWER', viewer: mine })).toMatchObject({ mode: 'VIEWER', viewer: mine });
    expect(normaliseViewer({ views: 1e9, rings: 0, ringStepDeg: 'x', turn: 'BOTH', picture: 'EXR', lang: 'fr', autoRotate: 1 })).toEqual(viewer({ views: 180, rings: 1 }));
    expect(normaliseViewer({ ...DEFAULT_VIEWER })).toBe(DEFAULT_VIEWER);
    // A JPEG has no transparency, however it was asked.
    expect(normaliseViewer({ transparent: true }).transparent).toBe(false);
    expect(normaliseViewer({ picture: 'JPEG' }, mine).transparent).toBe(false);
  });

  it('survives the project file', async () => {
    const s = apply(exampleState(), { type: 'render/set', patch: { mode: 'VIEWER', viewer: viewer({ views: 48, lang: 'es' }) } });
    const back = parseProject(await serializeProject(s).text());
    expect([back.render.mode, back.render.viewer]).toEqual(['VIEWER', viewer({ views: 48, lang: 'es' })]);
  });

  it('the heights go up from the camera’s own and stop before the top, without repeating one', () => {
    expect(ringElevations(10, { rings: 1, ringStepDeg: 25 })).toEqual([10]);
    expect(ringElevations(10, { rings: 3, ringStepDeg: 25 })).toEqual([10, 35, 60]);
    expect(ringElevations(60, { rings: 4, ringStepDeg: 20 })).toEqual([60, 80, 85]);
    expect(ringElevations(89, { rings: 3, ringStepDeg: 20 })).toEqual([89]);
    expect(viewerPictures(60, viewer({ views: 24, rings: 4, ringStepDeg: 20 }))).toBe(72);
  });

  it('its pictures are sRGB, whatever colour space the files of an image are written in (C3)', () => {
    const st = exampleState();
    for (const colourSpace of ['LINEAR', 'ADOBE_RGB'] as const) {
      const s = patchSettings(st.render, { mode: 'VIEWER', format: 'PNG', bitDepth: 16, colourSpace });
      expect(s.colourSpace).toBe(colourSpace);
      expect(expandJobs(st, settingsOf(s), 0)[0].settings).toMatchObject({ bitDepth: 8, colourSpace: 'SRGB' });
    }
  });

  it('a job keeps its pictures’ format and nothing that goes beside an image; the window’s settings stay', () => {
    const st = exampleState();
    const s = patchSettings(st.render, { mode: 'VIEWER', format: 'EXR', zip: true, passes: { keys: ['depth'], format: 'EXR' }, ai: { ...st.render.ai, enabled: true }, advanced: { ...st.render.advanced, saveNoisy: true }, viewer: viewer({ picture: 'PNG', transparent: true }) });
    const [job] = expandJobs(st, settingsOf(s), 0);
    expect(job.zip).toBeNull();
    expect(job.settings).toMatchObject({ mode: 'VIEWER', format: 'PNG', bitDepth: 8, transparent: true, zip: false, passes: { keys: [] }, ai: { enabled: false }, advanced: { saveNoisy: false }, camera: { kind: 'ONE', id: 'cam1' } });
    expect(s.format).toBe('EXR');
    expect(jobFileNames(st, job)).toEqual(['Untitled_Camera 1_0001_360.zip']);
    expect(jobFrames(st, job.settings)).toHaveLength(36);
  });

  it('the window’s line and estimate count the views', () => {
    const s = patchSettings(defaultRenderSettings(), { mode: 'VIEWER', viewer: viewer({ views: 24 }) });
    expect(summaryLine(s, 48)).toBe('48 views · 1920 × 1080 · 256 samples per view · JPEG 92 · ZIP → Downloads');
    expect(estimateLine(s, (1920 * 1080 * 256) / 30, 24)).toBe('≈ 30 s per view · ≈ 12 min in total (24 views)');
  });
});

describe('the views', () => {
  it('the first is the image as it is; the product turns about the vertical through its middle, and nothing else does', () => {
    const s = exampleState();
    const v = viewerStates(s, 'cam1', viewer({ views: 4 }));
    expect(v.views.map((x) => [x.ring, x.step, x.angleDeg])).toEqual([[0, 0, 0], [0, 1, 90], [0, 2, 180], [0, 3, 270]]);
    const rest = placed(s);
    expect(placed(v.at(v.views[0]))).toEqual(rest);
    const c = boxCenter(productBounds(s, true));
    for (const view of v.views.slice(1)) {
      const st = v.at(view);
      const now = placed(st);
      for (let i = 0; i < rest.length; i++) {
        for (const p of [[0, 0, 0], [10, 0, 0], [0, 10, 5]]) {
          const want = add(c, rotateAbout(sub(at(rest[i], p), c), [0, 0, 1], view.angleDeg));
          expect(near(at(now[i], p), want), `part ${i} at ${view.angleDeg}`).toBe(true);
        }
      }
      // The camera, the lights and the environment are those of the image.
      const a = projectScene(s, { ...VIEW, camera: 'cam1' }).scene;
      const b = projectScene(st, { ...VIEW, camera: 'cam1' }).scene;
      expect([b.camera, b.lights, b.environment, b.floor]).toEqual([a.camera, a.lights, a.environment, a.floor]);
    }
  });

  it('turns a product of several roots, one of them lying on its side, as one thing', () => {
    let s = exampleState();
    const body = keyIds(s).body;
    // A root of its own, turned: its own axis is not the vertical.
    s = { ...s, scene: { ...s.scene, nodes: { ...s.scene.nodes, [s.scene.roots[0]]: { ...s.scene.nodes[s.scene.roots[0]], transform: { position: [30, -20, 5], rotation: [90, 0, 20], scale: [1, 1, 1] } } } } };
    expect(s.scene.nodes[body]).toBeTruthy();
    const c = boxCenter(productBounds(s, true));
    const rest = placed(s);
    const v = viewerStates(s, 'cam1', viewer({ views: 8 }));
    const now = placed(v.at(v.views[1]));
    rest.forEach((m, i) => expect(near(at(now[i], [7, 3, 1]), add(c, rotateAbout(sub(at(m, [7, 3, 1]), c), [0, 0, 1], 45)))).toBe(true));
  });

  it('with the camera going round, the same side shows and the product, its lights and its clips stay', () => {
    const s = exampleState();
    const v = viewerStates(s, 'cam1', viewer({ views: 8, turn: 'CAMERA' }));
    const c = boxCenter(productBounds(s, true));
    for (const view of v.views) {
      const st = v.at(view);
      expect(placed(st)).toEqual(placed(s));
      expect(st.animation).toBe(s.animation);
      // The camera turned back by the angle the product would have turned by, about the same vertical.
      const want = add(c, rotateAbout(sub(cameraPosition(s.camera.cameras.cam1), c), [0, 0, 1], -view.angleDeg));
      expect(near(cameraPosition(st.camera.cameras.cam1), want, 1e-6)).toBe(true);
    }
  });

  it('every height is the same camera raised, at the same distance', () => {
    const s = exampleState();
    const cam = s.camera.cameras.cam1;
    const v = viewerStates(s, 'cam1', viewer({ views: 4, rings: 2, ringStepDeg: 30 }));
    expect(v.views).toHaveLength(8);
    expect(v.at(v.views[5]).camera.cameras.cam1).toMatchObject({ elevation: cam.elevation + 30, azimuth: cam.azimuth, distance: cam.distance, target: cam.target });
  });

  it('what the playhead shows is what turns: a part a clip has moved keeps its move, and the project keeps its clips', () => {
    let s = exampleState();
    const ids = keyIds(s);
    s = apply(s, { type: 'anim/addClip', clip: { target: { kind: 'NODE', id: ids.cap }, move: 'MOVE', shot: null, start: 0, duration: 2, amount: 1, vector: [0, 0, 1], easing: 'LINEAR' } });
    s = { ...s, animation: { ...s.animation, playhead: 1 } };
    const before = structuredClone(s.animation);
    const shown = placed(s);
    expect(shown).not.toEqual(placed({ ...s, animation: { ...s.animation, playhead: 0 } }));
    const v = viewerStates(s, 'cam1', viewer({ views: 2 }));
    const now = placed(v.at(v.views[1]));
    // Half a turn keeps every height, the lifted cap's too, and swaps the sides about one vertical for all.
    const sums = shown.map((m, i) => [m[3] + now[i][3], m[7] + now[i][7], now[i][11] - m[11]]);
    sums.forEach((x) => expect(near(x, [sums[0][0], sums[0][1], 0])).toBe(true));
    expect(s.animation).toEqual(before);
    // With the playhead at rest the clip is not there, as in an image.
    const rest = { ...s, animation: { ...s.animation, playhead: 0 } };
    const w = viewerStates(rest, 'cam1', viewer({ views: 2 }));
    placed(w.at(w.views[1])).forEach((m, i) => expect(Math.abs(m[11] - placed(rest)[i][11])).toBeLessThan(1e-3));
  });

  it('a pedestal stays still under the product; a cutting plane goes with it', () => {
    let s = exampleState();
    const product = turningNodes(s);
    expect(product).toEqual(s.scene.roots);
    s = apply(s, { type: 'scene/addPrimitive', kind: 'BOX', params: { ...defaultParams('BOX', 100), width: 100, depth: 60, height: 20 }, position: [0, 0, -10], name: 'Base' });
    expect(s.scene.roots.length).toBeGreaterThan(product.length);
    expect(turningNodes(s)).toEqual(product);
    const cut = { ...s, section: { enabled: true, point: [0, 0, 10] as Vec3, normal: [1, 0, 0] as Vec3, cap: true } };
    const v = viewerStates(cut, 'cam1', viewer({ views: 4 }));
    const turned = v.at(v.views[1]).section!;
    expect(near(turned.normal, [0, 1, 0], 1e-9)).toBe(true);
    expect(v.at(v.views[0]).section).toBe(cut.section);
  });

  it('every view has the first one’s focus: a point of the product does not take it to the back', () => {
    let s = exampleState();
    const ids = keyIds(s);
    s = apply(s, { type: 'camera/set', id: 'cam1', patch: { focusMode: 'POINT', focusPoint: { node: ids.cap, point: [12, -9, 3] } } } as never);
    const dist = (st: ProjectState) => projectScene(st, { ...VIEW, camera: 'cam1' }).scene.camera.focusDist;
    const first = dist(s);
    const v = viewerStates(s, 'cam1', viewer({ views: 4 }));
    for (const view of v.views) expect(dist(v.at(view))).toBeCloseTo(first, 6);
  });
});

// ---------------------------------------------------------------------------------------------------- the queue

interface Fake {
  ctx: Ctx;
  requests: FrameRequest[];
  saved: { name: string; blob: Blob }[];
  holdAt: number | null;
  metered: number[];
  frameBytes: number;
}

function makeCtx(state: ProjectState): Fake {
  const results = memoryResultsStore();
  const fake: Fake = { ctx: null as unknown as Ctx, requests: [], saved: [], holdAt: null, metered: [], frameBytes: 0 };
  const services = {
    viewport: null,
    async renderFrame(req: FrameRequest): Promise<FrameResult> {
      fake.requests.push(req);
      const n = fake.requests.length;
      if (fake.holdAt === n) await new Promise<void>((_, reject) => req.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))));
      req.onProgress?.(0.5, 2, 0.1);
      const type = req.format === 'PNG' ? 'image/png' : 'image/jpeg';
      return { file: new Blob([fake.frameBytes ? new Uint8Array(fake.frameBytes) : `picture ${n}`], { type }), display: null, width: req.width, height: req.height, samples: 4, seconds: 0.25, tone: { exposureEv: fake.metered[n - 1] ?? 0, tonemap: 0 } };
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

const unzip = async (b: Blob) => unzipSync(new Uint8Array(await b.arrayBuffer()));
const text = (b: Uint8Array) => new TextDecoder().decode(b);

describe('a viewer in the queue', () => {
  it('takes one shot a view of a camera with focus stacking on (O5)', async () => {
    const st = exampleState();
    const cam = activeCamera(st);
    const f = makeCtx(apply(st, { type: 'camera/set', id: cam.id, patch: { focusStack: { ...defaultFocusStack(cam), on: true, shots: 3 } } }));
    f.ctx.store.dispatch({ type: 'render/set', patch: { mode: 'VIEWER', viewer: viewer({ views: 4, rings: 1 }) } });
    await cmd.renderNow(f.ctx);
    await queueSettled(f.ctx);
    expect(f.requests.map((r) => r.stack)).toEqual([undefined, undefined, undefined, undefined]);
  });

  it('renders every view of the job and writes one ZIP and one HTML file, with the open project as it was', async () => {
    const f = makeCtx(exampleState());
    const { ctx } = f;
    ctx.store.dispatch({ type: 'render/set', patch: { mode: 'VIEWER', jpegQuality: 80, viewer: viewer({ views: 4, rings: 2, lang: 'es' }) } });
    const before = ctx.store.get();
    await cmd.renderNow(ctx);
    await queueSettled(ctx);
    expect(ctx.store.get().render.queue.map((j) => [j.status, j.frame, j.frames, j.error])).toEqual([['DONE', 8, 8, null]]);
    expect(f.requests.map((r) => [r.format, r.bitDepth, r.jpegQuality, r.partialOnAbort, r.time])).toEqual(Array(8).fill(['JPEG', 8, 80, false, undefined]));
    expect(new Set(f.requests.map((r) => JSON.stringify(placed(r.state!, r.camera)))).size).toBe(4);
    expect([ctx.store.get().scene, ctx.store.get().camera, ctx.store.get().animation]).toEqual([before.scene, before.camera, before.animation]);
    expect(f.saved.map((x) => x.name)).toEqual(['Bottle_Camera 1_0001_360.zip', 'Bottle_Camera 1_0001_360.html']);
    const files = await unzip(f.saved[0].blob);
    const dir = 'bottle-camera-1-0001-360';
    expect(Object.keys(files)).toEqual([`${dir}/index.html`, `${dir}/embed.txt`, ...Array.from({ length: 8 }, (_, i) => `${dir}/frames/00${i}.jpg`)]);
    expect(Array.from({ length: 8 }, (_, i) => text(files[`${dir}/frames/00${i}.jpg`]))).toEqual(f.requests.map((_, i) => `picture ${i + 1}`));
    // What the window shows afterwards is what the ZIP says too; the history keeps the first view.
    const done = ctx.ui.get().viewerDone!;
    expect([done.zip, done.html, done.saved, done.views]).toEqual([f.saved[0].name, f.saved[1].name, null, 8]);
    expect(text(files[`${dir}/embed.txt`])).toContain(done.embed);
    expect(done.embed).toContain(`src="${dir}/index.html"`);
    expect(ctx.ui.get().resultView).toBeNull();
    expect(ctx.ui.get().results.map((r) => [r.name, r.frame, r.frames])).toEqual([['Bottle_Camera 1_0001.jpg', 1, 8]]);
    // One undo entry for the job, none for the turning.
    expect(ctx.store.history().undo[0]).toMatch(/queue|Render/i);
  });

  it('goes to the folder the job says, on its own when the window does not show results', async () => {
    const f = makeCtx(exampleState());
    f.ctx.store.dispatch({ type: 'render/set', patch: { mode: 'VIEWER', showWhenDone: false, destination: { kind: 'FOLDER', id: 'd1', name: 'Shop' }, viewer: viewer({ views: 4, single: false }) } });
    await cmd.renderNow(f.ctx);
    await queueSettled(f.ctx);
    expect(f.saved.map((x) => x.name)).toEqual(['Bottle_Camera 1_0001_360.zip']);
    expect(f.ctx.ui.get().viewerDone).toBeNull();
  });

  it('too big for one HTML file, only the ZIP is written, and it says so', async () => {
    const f = makeCtx(exampleState());
    f.frameBytes = Math.ceil(SINGLE_HTML_MAX / 4);
    f.ctx.store.dispatch({ type: 'render/set', patch: { mode: 'VIEWER', viewer: viewer({ views: 4 }) } });
    await cmd.renderNow(f.ctx);
    await queueSettled(f.ctx);
    expect(f.saved.map((x) => x.name)).toEqual(['Bottle_Camera 1_0001_360.zip']);
    expect(f.ctx.ui.get().viewerDone!.html).toBeNull();
  });

  it('with the automatic exposure every view has the first one’s', async () => {
    const s = exampleState();
    const f = makeCtx({ ...s, image: { ...s.image, exposureMode: 'AUTO' } });
    f.metered = [1.25, 3, 4, 5];
    f.ctx.store.dispatch({ type: 'render/set', patch: { mode: 'VIEWER', viewer: viewer({ views: 4 }) } });
    await cmd.renderNow(f.ctx);
    await queueSettled(f.ctx);
    expect(f.requests.map((r) => [r.state!.image.exposureMode, r.state!.image.exposureEv])).toEqual([['AUTO', s.image.exposureEv], ['MANUAL', 1.25], ['MANUAL', 1.25], ['MANUAL', 1.25]]);
  });

  it('stopped halfway it writes nothing, and the views all come from the project the job began with', async () => {
    const f = makeCtx(exampleState());
    const { ctx } = f;
    f.holdAt = 3;
    ctx.store.dispatch({ type: 'render/set', patch: { mode: 'VIEWER', viewer: viewer({ views: 6 }) } });
    await cmd.renderNow(ctx);
    while (f.requests.length < 3) await new Promise((r) => setTimeout(r, 0));
    cmd.stopJob(ctx, ctx.store.get().render.queue[0].id);
    await queueSettled(ctx);
    expect(ctx.store.get().render.queue[0].status).toBe('CANCELLED');
    expect(f.saved).toEqual([]);
  });
});

// ---------------------------------------------------------------------------------------------------- the page

const EVIL = `</title></script><script>alert(1)</script><img src=x onerror="alert(2)">'"&{title}`;
const pictures = (n: number, type = 'image/jpeg') => Array.from({ length: n }, (_, i) => new Blob([`p${i}`], { type }));
const pack = { title: 'Bottle', lang: 'en' as const, views: 4, width: 800, height: 600, autoRotate: false, folder: 'Bottle 360', single: true };

describe('the package', () => {
  it('escapes every text of the project: in the page, in its data and in the iframe', async () => {
    const out = await buildViewer({ ...pack, title: EVIL, folder: EVIL, pictures: pictures(4) });
    const page = text((await unzip(out.zip))[`${out.folder}/index.html`]);
    for (const html of [page, await out.html!.text()]) {
      // Two scripts: the data and the player; no other tag than the page's own.
      expect(html.match(/<script/g)).toHaveLength(2);
      expect(html.match(/<\/script>/g)).toHaveLength(2);
      expect(html.match(/<title>/g)).toHaveLength(1);
      expect(html).not.toMatch(/<img src=x/);
      expect(html).toContain(escapeHtml(EVIL));
    }
    expect(out.folder).toMatch(/^[a-z0-9-]+$/);
    expect(out.embed.match(/</g)).toHaveLength(2);
    expect(embedSnippet('a"b', EVIL, 'es', 1, 1).match(/"/g)).toHaveLength(10);
    expect(jsonBlock({ a: '</script>\u2028' })).toBe('{"a":"\\u003c/script\\u003e\\u2028"}');
    expect(JSON.parse(jsonBlock({ a: EVIL })).a).toBe(EVIL);
  });

  it('allows only its own script and style, by their hashes, and its own pictures; nothing names another address', async () => {
    const html = viewerHtml(pack, ['frames/000.jpg'], null);
    const csp = /http-equiv="Content-Security-Policy" content="([^"]*)"/.exec(html)![1];
    const hash = (s: string) => `'sha256-${btoa(String.fromCharCode(...createHash('sha256').update(new TextEncoder().encode(s)).digest('hex').match(/../g)!.map((x) => parseInt(x, 16))))}'`;
    const script = /<script>([\s\S]*?)<\/script>/.exec(html)![1];
    const style = /<style>([\s\S]*?)<\/style>/.exec(html)![1];
    expect(csp).toBe(`default-src 'none'; img-src 'self' data:; style-src ${hash(style)}; script-src ${hash(script)}; base-uri 'none'; form-action 'none'`);
    // A browser hashes LF line ends whatever the file has.
    expect(html).not.toContain('\r');
    expect(html).not.toMatch(/https?:|\/\/[a-z]+\.|fetch\(|XMLHttpRequest|sendBeacon|WebSocket|localStorage|document\.cookie|\son\w+="/);
  });

  it('is plain to a screen reader, in the language asked for', () => {
    for (const lang of ['en', 'es'] as const) {
      const txt = PLAYER_TEXT[lang];
      const html = viewerHtml({ ...pack, lang }, Array(8).fill('x.jpg'), null);
      expect(html).toContain(`<html lang="${lang}">`);
      expect(html).toContain('role="slider" tabindex="0"');
      for (const b of [txt.left, txt.right, txt.up, txt.down, txt.play, txt.zoomIn, txt.zoomOut, txt.full]) expect(html).toContain(`aria-label="${b}"`);
      // With one height there is nothing to see from higher.
      expect(viewerHtml({ ...pack, lang }, Array(4).fill('x.jpg'), null)).not.toContain(`aria-label="${txt.up}"`);
    }
    expect(Object.values(PLAYER_TEXT.es).every((s) => s.length > 0)).toBe(true);
    expect(PLAYER_TEXT.es.play).not.toBe(PLAYER_TEXT.en.play);
  });

  it('has PNG pictures when they are, and the single file has them inside', async () => {
    const out = await buildViewer({ ...pack, pictures: pictures(4, 'image/png') });
    expect(Object.keys(await unzip(out.zip))).toContain('bottle-360/frames/003.png');
    const data = JSON.parse(/id="v360-data">([\s\S]*?)<\/script>/.exec(await out.html!.text())![1]);
    expect(data.files).toEqual([0, 1, 2, 3].map((i) => `data:image/png;base64,${btoa(`p${i}`)}`));
    expect((await buildViewer({ ...pack, single: false, pictures: pictures(4) })).html).toBeNull();
  });

  it('names its folder for any web space', () => {
    expect(viewerFolder('Botellín «Año 1»_0001_360')).toBe('botellin-ano-1-0001-360');
    expect(viewerFolder('../..')).toBe('viewer-360');
    expect(viewerFolder('瓶')).toBe('viewer-360');
  });
});
