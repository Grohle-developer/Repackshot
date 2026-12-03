// R1: output templates (data/output-templates.ts, core/outputs.ts, core/output-frame.ts): a whole output in one choice, one
// job each, with the camera of the job's copy framed on the product and a check of what the image does not meet. The
// framing is measured against the camera as it is written for the engine (io/rsb.ts), not with the code that made it.

import { afterEach, describe, expect, it } from 'vitest';
import { cameraBasis, cameraPosition, type CameraState } from '../src/core/camera';
import { emptyLibrary } from '../src/core/library';
import { dot, sub, type Vec3 } from '../src/core/math';
import { expandTemplate } from '../src/core/name-template';
import { OPTICS_NEUTRAL } from '../src/core/optics';
import { fillOf, frameProduct, isCropped, productBox, productPoints, projectForOutput } from '../src/core/output-frame';
import { checkOutput, fitQuality, MIN_LIMIT_QUALITY, NO_OUTPUTS, normaliseOutputs, offWhiteShare, outputsOf, overWhite, resolveTemplate, type OutputFacts, type OutputTemplate } from '../src/core/outputs';
import { batchSize, expandJobs, migrateRender, patchSettings, settingsOf, type RenderSettings } from '../src/core/render';
import { placePrimitive } from '../src/core/primitive-ops';
import { productParts } from '../src/core/scene';
import { createStore, type ProjectState } from '../src/core/store';
import { OUTPUT_TEMPLATES, outputTemplate } from '../src/data/output-templates';
import { parseProject, serializeProject } from '../src/io/project';
import { memoryResultsStore } from '../src/io/results';
import { cameraToRsb, projectScene } from '../src/io/rsb';
import * as cmd from '../src/ui/commands';
import { bytesText, outputIssueText, percentText } from '../src/ui/output-text';
import { foreseenIssues } from '../src/ui/panels/output-templates';
import { summaryLine } from '../src/ui/panels/render-window';
import type { AppServices, FrameRequest, FrameResult } from '../src/ui/ports';
import type { Ctx } from '../src/ui/reactive';
import { jobFileNames, jobScene, nameValues, queueSettled, startQueue } from '../src/ui/render-queue';
import { setLang, t } from '../src/ui/strings';
import { createUiStore } from '../src/ui/ui-state';
import { apply, exampleState, keyIds } from './helpers';

afterEach(() => setLang('en'));

const tpl = (key: string): OutputTemplate => resolveTemplate([], key)!;

/** The product's box in the image of the engine's camera: its own pinhole, 36 mm on the longer side, the shift of its lens. */
function engineBox(cam: CameraState, points: ArrayLike<number>, w: number, h: number): { x0: number; x1: number; y0: number; y1: number } {
  const c = cameraToRsb(cam, w, h, w, h);
  const forward = sub(c.target as Vec3, c.position as Vec3);
  const len = Math.hypot(...forward);
  const f: Vec3 = [forward[0] / len, forward[1] / len, forward[2] / len];
  const rl = Math.hypot(f[1], f[0]);
  const r: Vec3 = [f[1] / rl, -f[0] / rl, 0];
  const u: Vec3 = [r[1] * f[2] - r[2] * f[1], r[2] * f[0] - r[0] * f[2], r[0] * f[1] - r[1] * f[0]];
  const mm = c.sensorMm / Math.max(w, h);
  const out = { x0: Infinity, x1: -Infinity, y0: Infinity, y1: -Infinity };
  for (let i = 0; i < points.length; i += 3) {
    const p = sub([points[i], points[i + 1], points[i + 2]], c.position as Vec3);
    const z = dot(p, f);
    const px = c.ortho ? (dot(p, r) / c.orthoWidth) * w : ((dot(p, r) / z) * c.focalMm - (c.lens?.shiftXMm ?? 0)) / mm;
    const py = c.ortho ? (dot(p, u) / c.orthoWidth) * w : ((dot(p, u) / z) * c.focalMm - (c.lens?.shiftYMm ?? 0)) / mm;
    out.x0 = Math.min(out.x0, px / w + 0.5);
    out.x1 = Math.max(out.x1, px / w + 0.5);
    out.y0 = Math.min(out.y0, 0.5 - py / h);
    out.y1 = Math.max(out.y1, 0.5 - py / h);
  }
  return out;
}

describe('the catalogue', () => {
  it('has stable keys: they are added at the end of their group, never renamed', () => {
    expect(OUTPUT_TEMPLATES.map((x) => x.key)).toEqual([
      'SQUARE_WHITE', 'CUTOUT', 'SOCIAL_4_5', 'SOCIAL_SQUARE', 'STORY_9_16', 'BANNER_3_1',
      'AMAZON_MAIN', 'EBAY', 'GOOGLE_MERCHANT', 'ETSY_LISTING', 'SHOPIFY_PRODUCT', 'WALMART_CA_SILO', 'BOL_MAIN', 'MERCADO_LIBRE',
    ]);
  });

  it('every shop says the official page and the day it was read; a general one claims no rules', () => {
    for (const e of OUTPUT_TEMPLATES) {
      expect(e.label.en && e.label.es).toBeTruthy();
      if (e.group === 'MARKETPLACE') {
        expect(e.source!.url).toMatch(/^https:\/\//);
        expect(e.source!.consulted).toMatch(/^\d{4}-\d\d-\d\d$/);
        expect(Object.keys({ ...e.must, ...e.advice }).length).toBeGreaterThan(0);
      } else expect([e.must, e.advice, e.source]).toEqual([undefined, undefined, undefined]);
    }
  });

  it('every template meets what its own page asks', () => {
    const s = exampleState();
    for (const e of OUTPUT_TEMPLATES) expect([e.key, foreseenIssues(s, { ...settingsOf(s.render), outputs: { ...NO_OUTPUTS, keys: [e.key] } }, tpl(e.key))]).toEqual([e.key, []]);
  });
});

/** The scene with an infinity sweep behind the product. */
const withBackdrop = (s: ProjectState): ProjectState => {
  const { role: _role, ...place } = placePrimitive(s, 'SWEEP');
  return apply(s, { type: 'scene/addPrimitive', name: 'Backdrop', ...place });
};

describe('the framing', () => {
  const s = exampleState();
  const points = productPoints(s);
  const base = s.camera.cameras[s.camera.active];
  const cases: [string, Partial<CameraState>][] = [
    ['three-quarter', {}],
    ['from above', { elevation: 70, azimuth: -40 }],
    ['wide, close', { focalMm: 24, distance: 90 }],
    ['off centre', { target: [300, -200, 500] }],
    ['a lens shift', { optics: { ...OPTICS_NEUTRAL, shiftXMm: 4, shiftYMm: -6 } }],
    ['straight verticals', { straightVerticals: true, elevation: 25 }],
    ['orthographic', { projection: 'ORTHOGRAPHIC', orthoWidth: 900 }],
  ];
  it.each(cases)('%s: the product fills what is asked, centred, in every shape of image', (_name, patch) => {
    for (const [w, h, fill] of [[2000, 2000, 0.85], [1080, 1920, 0.7], [2400, 800, 0.95]] as const) {
      const cam = { ...base, ...patch };
      const out = frameProduct(cam, points, w / h, fill)!;
      const b = engineBox(out, points, w, h);
      expect(Math.max(b.x1 - b.x0, b.y1 - b.y0)).toBeCloseTo(fill, 4);
      expect((b.x0 + b.x1) / 2).toBeCloseTo(0.5, 4);
      expect((b.y0 + b.y1) / 2).toBeCloseTo(0.5, 4);
      // The same side of the product, the same lens.
      expect([out.azimuth, out.elevation, out.focalMm]).toEqual([cam.azimuth, cam.elevation, cam.focalMm]);
      // And what the check measures is what the engine's camera sees.
      const own = productBox(out, points, w / h)!;
      for (const k of ['x0', 'x1', 'y0', 'y1'] as const) expect(own[k]).toBeCloseTo(b[k], 6);
      expect(isCropped(own)).toBe(false);
    }
  });

  it('what was in focus stays in focus', () => {
    const cam = { ...base, focusDistance: base.distance * 0.9 };
    const out = frameProduct(cam, points, 1, 0.85)!;
    const { forward } = cameraBasis(cam.azimuth, cam.elevation);
    expect(dot(cameraPosition(out), forward) + out.focusDistance).toBeCloseTo(dot(cameraPosition(cam), forward) + cam.focusDistance, 6);
  });

  it('a panorama and an empty scene are not framed', () => {
    expect(frameProduct({ ...base, projection: 'EQUIRECTANGULAR' }, points, 2, 0.8)).toBeNull();
    expect(frameProduct(base, [], 1, 0.8)).toBeNull();
    expect(projectForOutput(apply(s, { type: 'scene/setVisible', ids: s.scene.roots, visible: false }), base.id, tpl('SQUARE_WHITE'), NO_OUTPUTS).framing).toMatchObject({ box: null, unframed: true });
  });

  it('only what is shown counts, not a primitive beside the product', () => {
    const ids = keyIds(s);
    const hidden = productPoints(apply(s, { type: 'scene/setVisible', ids: [ids.cap], visible: false }));
    expect(hidden.length).toBeLessThan(points.length);
    const withSweep = withBackdrop(s);
    expect(productParts(withSweep).length).toBe(productParts(s).length);
    expect(Object.keys(withSweep.scene.nodes).length).toBeGreaterThan(Object.keys(s.scene.nodes).length);
    // (A backdrop lifts nothing: the product is where it was.)
    expect(productPoints(withSweep).length).toBe(points.length);
  });

  it('a white or transparent output hides what is behind the product from the camera, and the light stays', () => {
    let st = withBackdrop(s);
    const sweep = Object.values(st.scene.nodes).find((n) => n.primitive?.kind === 'SWEEP')!;
    st = { ...st, studio: { ...st.studio, floor: true, shadow: true, lights: st.studio.lights.map((l) => ({ ...l, camera: true })) } };
    const white = projectForOutput(st, base.id, tpl('SQUARE_WHITE'), NO_OUTPUTS).state;
    expect(white.scene.nodes[sweep.id].cameraHidden).toBe(true);
    expect(white.scene.nodes[sweep.id].visible).toBe(sweep.visible);
    expect(white.studio.shadow).toBe(false);
    expect(white.studio.lights.length).toBeGreaterThan(0);
    expect(white.studio.lights.every((l) => !l.camera)).toBe(true);
    expect(projectForOutput(st, base.id, tpl('SQUARE_WHITE'), { frame: true, shadow: true }).state.studio.shadow).toBe(true);
    // The contact shadow is foreseen only where the scene has one.
    const foreseen = (x: ProjectState) => foreseenIssues(x, { ...settingsOf(x.render), outputs: { keys: ['AMAZON_MAIN'], frame: true, shadow: true } }, tpl('AMAZON_MAIN')).map((i) => i.code);
    expect([foreseen(st), foreseen({ ...st, studio: { ...st.studio, shadow: false } })]).toEqual([['SHADOW'], []]);
    // With the scene's background the scene is as it is, but for the camera.
    const scene = projectForOutput(st, base.id, tpl('BANNER_3_1'), NO_OUTPUTS).state;
    expect([scene.scene, scene.studio]).toEqual([st.scene, st.studio]);
    expect(scene.camera.cameras[base.id].aspect).toMatchObject({ w: 2400, h: 800 });
    // The engine writes that camera.
    const rsb = projectScene(scene, { width: 2400, height: 800, maxSamples: 1, maxSeconds: 0, camera: base.id }).scene;
    expect(rsb.camera.position).toEqual(cameraPosition(scene.camera.cameras[base.id]));
  });
});

describe('the jobs', () => {
  const two = (s: ProjectState, keys: string[], more: Partial<RenderSettings> = {}): RenderSettings => ({ ...settingsOf(s.render), outputs: { ...NO_OUTPUTS, keys }, ...more });

  it('without a template they are as before', () => {
    const s = exampleState();
    const [job] = expandJobs(s, settingsOf(s.render), 1);
    expect(job.output).toBeUndefined();
    expect([job.settings.width, job.settings.height, job.settings.format]).toEqual([1920, 1080, 'PNG']);
    expect(batchSize(s, settingsOf(s.render))).toBe(1);
  });

  it('of a template are sRGB (C3), and a 360° viewer has none (R2)', () => {
    const s = exampleState();
    const linear = { format: 'PNG', bitDepth: 16, colourSpace: 'LINEAR' } as const;
    expect(expandJobs(s, two(s, ['EBAY'], linear), 1)[0].settings).toMatchObject({ bitDepth: 8, colourSpace: 'SRGB' });
    const viewer = two(s, ['EBAY', 'CUTOUT'], { mode: 'VIEWER' });
    expect(batchSize(s, viewer)).toBe(1);
    const jobs = expandJobs(s, viewer, 1);
    expect(jobs).toHaveLength(1);
    expect(jobs[0].output).toBeUndefined();
    expect(jobs[0].settings).toMatchObject({ mode: 'VIEWER', width: s.render.width, height: s.render.height, outputs: { keys: [] } });
  });

  it('one for each template, × cameras × variants, with its size and file', () => {
    let s = exampleState();
    s = apply(s, { type: 'camera/add', name: 'Other' }, { type: 'variant/add', name: 'Blue' }, { type: 'variant/add', name: 'Red' });
    const set = two(s, ['AMAZON_MAIN', 'CUTOUT', 'ETSY_LISTING'], { camera: { kind: 'ALL' }, variant: { kind: 'ALL' }, name: '{output}_{variant}_{camera}' });
    expect(batchSize(s, set)).toBe(12);
    const jobs = expandJobs(s, set, 1);
    expect(jobs.length).toBe(12);
    expect(new Set(jobs.map((j) => j.seq)).size).toBe(12);
    expect(jobs.slice(0, 3).map((j) => [j.output!.key, j.settings.width, j.settings.height, j.settings.format, j.settings.transparent, j.settings.outputs.keys])).toEqual([
      ['AMAZON_MAIN', 2000, 2000, 'JPEG', false, ['AMAZON_MAIN']],
      ['CUTOUT', 2000, 2000, 'PNG', true, ['CUTOUT']],
      ['ETSY_LISTING', 2500, 2000, 'JPEG', false, ['ETSY_LISTING']],
    ]);
    expect(new Set(jobs.map((j) => jobFileNames(s, j)[0])).size).toBe(12);
    expect(jobFileNames(s, jobs[0])[0]).toBe('Amazon, main image_Blue_Camera 1.jpg');
    expect(expandTemplate('{output}', nameValues(s, { seq: 1, settings: settingsOf(s.render) }, null))).toBe('1920x1080');
    // 300 dpi where the page says so.
    expect(expandJobs(s, two(s, ['WALMART_CA_SILO'], { dpi: 72 }), 1)[0].settings.dpi).toBe(300);
    expect(expandJobs(s, two(s, ['EBAY'], { dpi: 72 }), 1)[0].settings.dpi).toBe(72);
  });

  it('a template that is gone, and an animation, are the window’s own output', () => {
    const s = exampleState();
    expect(outputsOf([], { ...NO_OUTPUTS, keys: ['own:o9'] })).toEqual([null]);
    const jobs = expandJobs(s, two(s, ['EBAY', 'CUTOUT'], { mode: 'ANIMATION' }), 1);
    expect(jobs.map((j) => [j.output, j.settings.width, j.settings.outputs.keys])).toEqual([[undefined, 1920, []]]);
  });

  it('choosing one changes neither the size of the window nor the camera, and is one undo step', () => {
    const store = createStore(exampleState());
    const before = store.get();
    store.dispatch({ type: 'render/set', patch: { outputs: { ...NO_OUTPUTS, keys: ['STORY_9_16'] } } });
    expect(store.get().render.outputs.keys).toEqual(['STORY_9_16']);
    expect([store.get().render.width, store.get().render.height, store.get().camera]).toEqual([before.render.width, before.render.height, before.camera]);
    store.undo();
    expect(store.get().render.outputs).toEqual(NO_OUTPUTS);
  });

  it('editing a queued job keeps its template, changes it or takes it away', () => {
    const store = createStore(exampleState());
    store.dispatch({ type: 'render/addTemplate', name: 'Mine', from: 'EBAY' });
    const key = store.get().render.templates[0].key;
    store.dispatch({ type: 'render/enqueue', at: 1, position: 'LAST' });
    const job = () => store.get().render.queue[0];
    expect(job().output).toMatchObject({ key, width: 1600, base: 'EBAY' });
    // The template is changed, then deleted: the job renders what it was made for.
    store.dispatch({ type: 'render/setTemplate', key, patch: { width: 900 } });
    store.dispatch({ type: 'render/removeTemplate', key });
    expect(store.get().render.outputs.keys).toEqual([]);
    expect(store.get().render.templates).toEqual([]);
    store.dispatch({ type: 'render/updateJob', id: job().id, settings: patchSettings(job().settings, { maxSamples: 9 }) });
    expect([job().output!.width, job().settings.width, job().settings.maxSamples]).toEqual([1600, 1600, 9]);
    store.dispatch({ type: 'render/updateJob', id: job().id, settings: patchSettings(job().settings, { outputs: { ...NO_OUTPUTS, keys: ['CUTOUT'] } }) });
    expect([job().output!.key, job().settings.width, job().settings.transparent]).toEqual(['CUTOUT', 2000, true]);
    store.dispatch({ type: 'render/updateJob', id: job().id, settings: patchSettings(job().settings, { outputs: NO_OUTPUTS }) });
    expect(job().output).toBeUndefined();
  });
});

describe('the person’s own templates', () => {
  it('are made from a template (with its page’s rules) or from the window, edited and deleted, one undo step each', () => {
    const store = createStore(exampleState());
    store.dispatch({ type: 'render/set', patch: { format: 'JPEG', jpegQuality: 80 } });
    store.dispatch({ type: 'render/addTemplate', name: ' My  shop ' });
    const list = () => store.get().render.templates;
    expect(list()[0]).toMatchObject({ key: 'own:o1', name: 'My shop', base: null, width: 1920, height: 1080, format: 'JPEG', jpegQuality: 80, background: 'SCENE' });
    expect(store.get().render.outputs.keys).toEqual(['own:o1']);
    store.dispatch({ type: 'render/addTemplate', name: 'My shop', from: 'AMAZON_MAIN' });
    expect(list()[1]).toMatchObject({ key: 'own:o2', name: 'My shop 2', base: 'AMAZON_MAIN', fill: 0.9 });
    store.dispatch({ type: 'render/setTemplate', key: 'own:o2', patch: { width: 400, height: 400, background: 'TRANSPARENT', fill: 0.5 } });
    // A transparent one is a PNG.
    expect(list()[1]).toMatchObject({ width: 400, background: 'TRANSPARENT', format: 'PNG', fill: 0.5 });
    const s = store.get();
    const issues = foreseenIssues(s, settingsOf(s.render), resolveTemplate(list(), 'own:o2')!);
    expect(issues.map((x) => [x.code, x.level])).toEqual([['LONGEST_SMALL', 'MUST'], ['NOT_WHITE', 'MUST'], ['PRODUCT_SMALL', 'MUST'], ['SIDE_SMALL', 'ADVICE']]);
    store.undo();
    expect(list()[1].width).toBe(2000);
    store.dispatch({ type: 'render/removeTemplate', key: 'own:o2' });
    expect(list().length).toBe(1);
    store.undo();
    expect(list().length).toBe(2);
    // Nothing changes, no step.
    const at = store.get();
    store.dispatch({ type: 'render/setTemplate', key: 'own:o1', patch: { width: 1920 } });
    expect(store.get().render.templates).toBe(at.render.templates);
  });

  it('travel with the project, with the choice and the jobs; a project of before has none; damage is left out', async () => {
    const store = createStore(exampleState());
    store.dispatch({ type: 'render/addTemplate', name: 'Mine', from: 'EBAY' });
    store.dispatch({ type: 'render/set', patch: { outputs: { keys: ['own:o1', 'CUTOUT'], frame: false, shadow: true } } });
    store.dispatch({ type: 'render/enqueue', at: 1, position: 'LAST' });
    const saved = store.get();
    const back = parseProject(await serializeProject(saved).text()).render;
    expect(back.templates).toEqual(saved.render.templates);
    expect(back.outputs).toEqual({ keys: ['own:o1', 'CUTOUT'], frame: false, shadow: true });
    expect(back.queue.map((j) => j.output)).toEqual(saved.render.queue.map((j) => j.output));
    expect(back.queue.map((j) => j.settings.width)).toEqual([1600, 2000]);
    // Before R1.
    const { outputs: _o, templates: _t, ...old } = exampleState().render;
    expect([migrateRender(old).outputs, migrateRender(old).templates]).toEqual([NO_OUTPUTS, []]);
    expect(settingsOf(migrateRender(old))).toEqual(settingsOf(exampleState().render));
    // Damage.
    const bad = migrateRender({ ...saved.render, outputs: { keys: ['EBAY', 3, 'EBAY', ''], frame: 'x' }, templates: [null, { key: 'x' }, { key: 'own:o4', name: 'A', base: 'NOPE', width: 1e9, fill: -3 }], queue: [{ ...saved.render.queue[0], output: { key: 'own:o1' } }] });
    expect(bad.outputs).toEqual({ keys: ['EBAY'], frame: true, shadow: false });
    expect(bad.templates).toEqual([{ key: 'own:o4', name: 'A', base: null, width: 8192, height: 2000, background: 'WHITE', fill: 0.2, format: 'JPEG', jpegQuality: 92, maxBytes: null, dpi: null }]);
    expect([bad.queue[0].output, bad.queue[0].settings.outputs.keys]).toEqual([undefined, []]);
    expect(normaliseOutputs({ keys: [] }, NO_OUTPUTS)).toBe(NO_OUTPUTS);
  });
});

describe('the check', () => {
  const good: OutputFacts = { width: 2200, height: 2200, format: 'JPEG', background: 'WHITE', shadow: false, fill: 0.9, cropped: false, unframed: false, offWhite: 0, bytes: 1_000_000 };
  const codes = (key: string, patch: Partial<OutputFacts>) => checkOutput(tpl(key), { ...good, ...patch }).map((x) => `${x.code}:${x.level}`);

  it('says nothing of an image that meets everything', () => expect(codes('WALMART_CA_SILO', {})).toEqual([]));

  it('says each thing the page requires, what the template set and what the page recommends', () => {
    expect(codes('WALMART_CA_SILO', { width: 2000, height: 1000, format: 'TIFF', offWhite: 0.001, fill: 0.97, bytes: 5_000_001 })).toEqual(['SIDE_SMALL:MUST', 'FORMAT:MUST', 'NOT_SQUARE:MUST', 'NOT_WHITE:MUST', 'PRODUCT_BIG:MUST', 'FILE_BIG:MUST']);
    expect(codes('AMAZON_MAIN', { fill: 0.6 })).toEqual(['PRODUCT_SMALL:MUST']);
    expect(codes('AMAZON_MAIN', { fill: 0.87 })).toEqual(['PRODUCT_SMALL:OWN']);
    expect(codes('AMAZON_MAIN', { shadow: true, offWhite: 0.02 })).toEqual(['NOT_WHITE:MUST', 'SHADOW:MUST']);
    expect(codes('AMAZON_MAIN', { width: 10001, height: 900 })).toEqual(['LONGEST_BIG:MUST', 'SIDE_SMALL:ADVICE']);
    expect(codes('SQUARE_WHITE', { shadow: true, offWhite: 0.02 })).toEqual([]);
    expect(codes('SQUARE_WHITE', { offWhite: 1e-7, cropped: true })).toEqual(['CROPPED:OWN', 'NOT_WHITE:OWN']);
    expect(codes('BOL_MAIN', { shadow: true, offWhite: null, bytes: 29_999 })).toEqual(['FILE_SMALL:MUST', 'SHADOW:ADVICE']);
    expect(codes('ETSY_LISTING', { background: 'TRANSPARENT', format: 'PNG', bytes: 1_000_001 })).toEqual(['TRANSPARENT:MUST', 'FILE_BIG:OWN']);
    expect(codes('SHOPIFY_PRODUCT', { width: 5000, height: 5001 })).toEqual(['LONGEST_BIG:MUST', 'PIXELS_MANY:MUST']);
    expect(codes('CUTOUT', { background: 'TRANSPARENT', unframed: true, fill: null })).toEqual(['NOT_FRAMED:OWN']);
  });

  it('has words for every one, in both languages, with the numbers', () => {
    const all = [...new Set(OUTPUT_TEMPLATES.flatMap((e) => checkOutput(tpl(e.key), { width: 9000, height: 100, format: 'DNG', background: e.group === 'GENERIC' ? 'WHITE' : 'TRANSPARENT', shadow: true, fill: 0.1, cropped: true, unframed: true, offWhite: 0.5, bytes: 1 })).map((x) => x.code))];
    expect(all.length).toBeGreaterThan(9);
    for (const lang of ['en', 'es'] as const) {
      setLang(lang);
      for (const code of ['SIDE_SMALL', 'LONGEST_SMALL', 'LONGEST_BIG', 'PIXELS_MANY', 'FORMAT', 'NOT_SQUARE', 'NOT_WHITE', 'SHADOW', 'TRANSPARENT', 'PRODUCT_SMALL', 'PRODUCT_BIG', 'CROPPED', 'NOT_FRAMED', 'FILE_BIG', 'FILE_SMALL'] as const) {
        const text = outputIssueText({ code, level: 'MUST', is: 0.5, want: 0.85 });
        expect(text).not.toMatch(/out\.issue|\{/);
      }
    }
    setLang('en');
    expect(outputIssueText({ code: 'PRODUCT_SMALL', level: 'ADVICE', is: 0.5, want: 0.85 })).toBe('product too small: 50 % of the frame, 85 % asked (recommended)');
    expect(outputIssueText({ code: 'FILE_BIG', level: 'MUST', is: 1_250_000, want: 1_000_000 })).toBe('file too big: 1.25 MB, 1 MB at most');
    // A trace is not nothing.
    expect(percentText(0.0002)).toBe('0.02 %');
    expect(percentText(0.000001)).toBe('0.0001 %');
    expect(bytesText(30_000)).toBe('30 kB');
  });

  it('with the camera as it is, the window foresees a product too small', () => {
    const s = exampleState();
    const cam = s.camera.cameras[s.camera.active];
    const far = apply(s, { type: 'camera/set', id: cam.id, patch: { distance: cam.distance * 4 } });
    const at = (frame: boolean) => foreseenIssues(far, { ...settingsOf(far.render), outputs: { keys: ['AMAZON_MAIN'], frame, shadow: false } }, tpl('AMAZON_MAIN')).map((x) => x.code);
    expect(at(true)).toEqual([]);
    expect(at(false)).toEqual(['PRODUCT_SMALL']);
    const pano = apply(s, { type: 'camera/set', id: cam.id, patch: { projection: 'EQUIRECTANGULAR' } });
    expect(foreseenIssues(pano, { ...settingsOf(pano.render), outputs: { ...NO_OUTPUTS, keys: ['CUTOUT'] } }, tpl('CUTOUT')).map((x) => x.code)).toEqual(['NOT_FRAMED']);
  });
});

describe('the picture', () => {
  it('over white: nothing is exactly white, opaque is as it was, between is mixed in light', () => {
    const px = new Uint8ClampedArray([9, 9, 9, 0, 10, 20, 30, 255, 0, 0, 0, 128]);
    const out = overWhite(px);
    expect([...out.slice(0, 8)]).toEqual([255, 255, 255, 255, 10, 20, 30, 255]);
    // Half the light of white is 188 in sRGB, not 127.
    expect([...out.slice(8)]).toEqual([187, 187, 187, 255]);
    expect(px[3]).toBe(0);
  });

  it('measures what is not white around the product, not in it', () => {
    const w = 40;
    const px = new Uint8ClampedArray(w * w * 4).fill(255);
    const set = (x: number, y: number, v: number) => (px[(y * w + x) * 4 + 1] = v);
    set(20, 20, 0);
    const box = { x0: 0.25, y0: 0.25, x1: 0.75, y1: 0.75 };
    expect(offWhiteShare(px, w, w, box)).toBe(0);
    set(1, 1, 254);
    // The box and 2 pixels round it are not looked at: 24 × 24.
    expect(offWhiteShare(px, w, w, box)).toBe(1 / (1600 - 576));
    expect(offWhiteShare(px, w, w, null)).toBe(2 / 1600);
    expect(offWhiteShare(px, w, w, { x0: 0, y0: 0, x1: 1, y1: 1 })).toBeNull();
  });

  it('a JPEG is brought under its limit at the best quality that fits, and no lower than the least', async () => {
    const asked: number[] = [];
    const make = async (q: number) => (asked.push(q), { size: q * 100 });
    expect(await fitQuality(make, 92, null)).toEqual({ file: { size: 9200 }, quality: 92 });
    expect(await fitQuality(make, 92, 7350)).toEqual({ file: { size: 7300 }, quality: 73 });
    expect(await fitQuality(make, 92, 9199)).toEqual({ file: { size: 9100 }, quality: 91 });
    expect((await fitQuality(make, 92, 10)).quality).toBe(MIN_LIMIT_QUALITY);
    expect(Math.min(...asked)).toBe(MIN_LIMIT_QUALITY);
  });
});

describe('the queue', () => {
  function makeCtx(state: ProjectState, measured: FrameResult['measured']): { ctx: Ctx; requests: FrameRequest[]; names: string[]; toasts: string[] } {
    const results = memoryResultsStore();
    const requests: FrameRequest[] = [];
    const names: string[] = [];
    const services = {
      viewport: null,
      renderFrame: async (req: FrameRequest): Promise<FrameResult> => {
        requests.push(req);
        return { file: new Blob(['x'.repeat(2000)]), display: null, width: req.width, height: req.height, samples: 4, seconds: 0.25, ...(req.output ? { measured } : {}) };
      },
      results: { persistent: async () => true, list: () => results.list(), add: (m: never, f: never, d: never) => results.add(m, f, d), get: (id: string) => results.get(id), remove: (id: string) => results.remove(id), clear: () => results.clear() },
      files: { canChooseFolder: false, canOpenFolder: false, chooseFolder: async () => null, ensureAccess: async () => false, save: async (_d: unknown, name: string) => (names.push(name), 'DOWNLOAD' as const), openFolder: async () => {} },
    } as unknown as AppServices;
    const ui = createUiStore();
    ui.set({ library: emptyLibrary() });
    const toasts: string[] = [];
    const toast = ui.toast.bind(ui);
    ui.toast = (text: string) => (toasts.push(text), toast(text));
    return { ctx: { store: createStore(state), ui, services }, requests, names, toasts };
  }

  it('renders each output from a camera of its own; the project’s is not moved, and the result says what it does not meet', async () => {
    let s = exampleState();
    s = apply(s, { type: 'variant/add', name: 'Whole' }, { type: 'scene/setVisible', ids: [keyIds(s).cap], visible: false }, { type: 'variant/add', name: 'Open' });
    s = apply(s, { type: 'render/set', patch: { outputs: { ...NO_OUTPUTS, keys: ['AMAZON_MAIN', 'STORY_9_16'] }, variant: { kind: 'ALL' }, name: '{variant}_{output}' } });
    const f = makeCtx(s, { offWhite: 0.25, quality: 92 });
    cmd.enqueue(f.ctx);
    const before = f.ctx.store.get();
    startQueue(f.ctx);
    await queueSettled(f.ctx);
    expect(f.names).toEqual(['Whole_Amazon, main image.jpg', 'Whole_Story 916.jpg', 'Open_Amazon, main image.jpg', 'Open_Story 916.jpg']);
    const [a, b, c] = f.requests;
    const cam = before.camera.active;
    expect([a.width, a.height, a.transparent, a.output!.white]).toEqual([2000, 2000, true, true]);
    expect([b.width, b.height, b.transparent, b.output!.white]).toEqual([1080, 1920, false, false]);
    for (const [req, key] of [[a, 'AMAZON_MAIN'], [b, 'STORY_9_16'], [c, 'AMAZON_MAIN']] as const) {
      const shown = productPoints(req.state!);
      const box = engineBox(req.state!.camera.cameras[cam], shown, req.width, req.height);
      expect(Math.max(box.x1 - box.x0, box.y1 - box.y0)).toBeCloseTo(outputTemplate(key)!.fill, 4);
      expect(fillOf(req.output!.box!)).toBeCloseTo(outputTemplate(key)!.fill, 4);
    }
    // The bottle without its cap is framed as it is then: from nearer.
    expect(c.state!.camera.cameras[cam].distance).not.toBeCloseTo(a.state!.camera.cameras[cam].distance, 1);
    const after = f.ctx.store.get();
    expect(after.camera).toBe(before.camera);
    expect(after.scene).toBe(before.scene);
    expect(after.studio).toBe(before.studio);
    const metas = f.ctx.ui.get().results;
    const of = (name: string) => metas.find((m) => m.name === name)!.output!;
    expect(of('Whole_Amazon, main image.jpg').issues).toEqual([{ code: 'NOT_WHITE', level: 'MUST', is: 0.25, want: 0 }]);
    expect(of('Whole_Story 916.jpg')).toMatchObject({ key: 'STORY_9_16', issues: [] });
    expect(f.toasts).toContain(t('render.outputIssues', { name: 'Whole_Amazon, main image.jpg', list: 'the background is not pure white: 25 % of the pixels around the product' }));
  });

  it('the product as it is: the job’s copy all the same, with the camera kept as it is when asked', async () => {
    const s = apply(exampleState(), { type: 'render/set', patch: { outputs: { keys: ['CUTOUT'], frame: false, shadow: false } } });
    const f = makeCtx(s, { offWhite: null, quality: null });
    cmd.enqueue(f.ctx);
    startQueue(f.ctx);
    await queueSettled(f.ctx);
    const [req] = f.requests;
    const cam = s.camera.active;
    expect([req.transparent, req.output!.white, req.format]).toEqual([true, false, 'PNG']);
    expect(req.state!.camera.cameras[cam]).toEqual({ ...s.camera.cameras[cam], aspect: { preset: '1:1', w: 1, h: 1 } });
    expect(f.ctx.ui.get().results[0].output!.issues.map((x) => x.code)).toEqual(foreseenIssues(s, settingsOf(s.render), tpl('CUTOUT')).map((x) => x.code));
  });

  it('a job without a template asks for what it always asked', async () => {
    const f = makeCtx(exampleState(), undefined);
    cmd.enqueue(f.ctx);
    const job = f.ctx.store.get().render.queue[0];
    expect(jobScene(f.ctx, job)).toEqual({ project: f.ctx.store.get(), framing: null });
    startQueue(f.ctx);
    await queueSettled(f.ctx);
    expect([f.requests[0].output, f.requests[0].state, f.requests[0].transparent]).toEqual([undefined, undefined, false]);
    expect(f.ctx.ui.get().results[0].output).toBeUndefined();
  });

  it('the footer says the outputs', () => {
    const s = settingsOf(exampleState().render);
    expect(summaryLine(s, 1, null, 3, 3)).toBe('3 outputs · 256 samples · → Downloads · 3 images · AI off');
    expect(summaryLine(s, 1)).toMatch(/^1920 × 1080/);
  });
});
