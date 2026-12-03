// V1: product variants (core/variants.ts): the looks of one product, each the material of every part and what is
// hidden; taken from the scene, put back on it in one undo step, kept with the project, and rendered as a batch takes a
// saved studio: cameras × studios × variants, every job on a copy of the project with its variant applied.

import { afterEach, describe, expect, it } from 'vitest';
import { emptyLibrary } from '../src/core/library';
import { pruneMaterials } from '../src/core/materials';
import { expandTemplate } from '../src/core/name-template';
import { batchSize, expandJobs, jobVariant, patchSettings, settingsOf, variantsOf } from '../src/core/render';
import { createStore, type ProjectState } from '../src/core/store';
import { activeVariant, applyVariant, captureLook, freeName, sanitizeVariants, showsVariant, VARIANT_LIMITS, variantChanges, variantMaterials } from '../src/core/variants';
import { parseProject, serializeProject } from '../src/io/project';
import { memoryResultsStore } from '../src/io/results';
import * as cmd from '../src/ui/commands';
import type { AppServices, FrameRequest, FrameResult } from '../src/ui/ports';
import type { Ctx } from '../src/ui/reactive';
import { jobFileNames, jobProject, nameValues, queueSettled, startQueue } from '../src/ui/render-queue';
import { setLang } from '../src/ui/strings';
import { createUiStore } from '../src/ui/ui-state';
import { apply, exampleState, keyIds } from './helpers';

afterEach(() => setLang('en'));

/** The preset of the material a part wears. */
const wears = (s: ProjectState, part: string): string | null => {
  const m = s.scene.nodes[part].material;
  return m ? (s.materials[m].preset ?? s.materials[m].origin) : null;
};

/**
 * The example with two variants of its bottle: "Blue" (as it comes) and "Copper" (the body in copper, the cap in
 * chrome, the label hidden), the scene left showing Copper.
 */
function twoVariants(): { state: ProjectState; ids: Record<string, string> } {
  let s = exampleState();
  const ids = keyIds(s);
  s = apply(s, { type: 'variant/add', name: 'Blue' });
  s = apply(
    s,
    { type: 'material/assign', preset: 'COPPER', targets: [ids.body], mode: 'REPLACE' },
    { type: 'material/assign', preset: 'CHROME', targets: [ids.cap], mode: 'REPLACE' },
    { type: 'scene/setVisible', ids: [ids.label], visible: false },
    { type: 'variant/add', name: 'Copper' },
  );
  return { state: s, ids };
}

describe('a variant is the look of the product', () => {
  it('holds the material of every part and the visibility of every node', () => {
    const s = exampleState();
    const look = captureLook(s);
    expect(Object.keys(look).sort()).toEqual(Object.keys(s.scene.nodes).sort());
    for (const n of Object.values(s.scene.nodes)) {
      expect(look[n.id].visible).toBe(n.visible);
      if (n.kind === 'PART') expect(look[n.id].material).toBe(n.material ?? null);
      else expect(look[n.id].material).toBeUndefined();
    }
  });

  it('is taken from the scene with a name of its own, in one step', () => {
    const { state } = twoVariants();
    expect(state.variants.list.map((v) => [v.id, v.name])).toEqual([
      ['v1', 'Blue'],
      ['v2', 'Copper'],
    ]);
    // The same name again is numbered; an empty one is no variant.
    const again = apply(state, { type: 'variant/add', name: '  Copper ' }, { type: 'variant/add', name: '   ' });
    expect(again.variants.list.map((v) => v.name)).toEqual(['Blue', 'Copper', 'Copper 2']);
    expect(freeName(again.variants.list, 'Copper')).toBe('Copper 3');
    // No more than the limit.
    let full = state;
    for (let i = 0; i < VARIANT_LIMITS.max + 5; i++) full = apply(full, { type: 'variant/add', name: `n${i}` });
    expect(full.variants.list).toHaveLength(VARIANT_LIMITS.max);
  });

  it('says which variant the scene shows, and how much another would change', () => {
    const { state } = twoVariants();
    const [blue, copper] = state.variants.list;
    expect(activeVariant(state)).toBe('v2');
    expect(showsVariant(state, copper)).toBe(true);
    expect(showsVariant(state, blue)).toBe(false);
    // The body, the cap and the label.
    expect(variantChanges(state, blue)).toBe(3);
    expect(variantChanges(state, copper)).toBe(0);
  });
});

describe('putting a variant on the scene', () => {
  it('gives every part its material and its visibility back, and is one undo step', () => {
    const { state, ids } = twoVariants();
    const store = createStore(state);
    const ctx = { store, ui: createUiStore() } as unknown as Ctx;
    cmd.applyVariant(ctx, 'v1');
    const blue = store.get();
    expect(wears(blue, ids.body)).toBe(wears(exampleState(), ids.body));
    expect(wears(blue, ids.cap)).toBe(wears(exampleState(), ids.cap));
    expect(blue.scene.nodes[ids.label].visible).toBe(true);
    expect(activeVariant(blue)).toBe('v1');
    expect(store.history().undo[0]).toBe('Undo: Show variant Blue'.replace('Undo: ', ''));
    store.undo();
    expect(wears(store.get(), ids.body)).toBe('COPPER');
    expect(store.get().scene.nodes[ids.label].visible).toBe(false);
    // The variant the scene already shows changes nothing: no step.
    const before = store.history().undo.length;
    cmd.applyVariant(ctx, 'v2');
    expect(store.history().undo.length).toBe(before);
  });

  it('keeps the materials its variants name, though no part wears them now', () => {
    const { state, ids } = twoVariants();
    // The scene shows Copper: the blue paint of the body is worn by nothing, and it is still there.
    const blueBody = state.variants.list[0].nodes[ids.body].material!;
    expect(Object.values(state.scene.nodes).some((n) => n.material === blueBody)).toBe(false);
    expect(state.materials[blueBody]).toBeDefined();
    expect(variantMaterials(state).has(blueBody)).toBe(true);
    expect(pruneMaterials(state)).toBe(state);
    // Without the variant it is pruned like any material nobody wears.
    const gone = pruneMaterials(apply(state, { type: 'variant/remove', id: 'v1' }));
    expect(gone.materials[blueBody]).toBeUndefined();
  });

  it('skips what is gone: a deleted part, a material that is no more', () => {
    const { state, ids } = twoVariants();
    const blue = state.variants.list[0];
    // The cap is deleted, and the variant's material of the body is taken out of the project by hand.
    const body = blue.nodes[ids.body].material!;
    const { [body]: _lost, ...materials } = state.materials;
    const { [ids.cap]: _cap, ...nodes } = state.scene.nodes;
    const broken = { ...state, materials, scene: { ...state.scene, nodes } };
    const out = applyVariant(broken, blue);
    expect(out.scene.nodes[ids.cap]).toBeUndefined();
    // The body keeps what it wears; the label, which the variant shows, is shown.
    expect(wears(out, ids.body)).toBe('COPPER');
    expect(out.scene.nodes[ids.label].visible).toBe(true);
    // And applying it again changes nothing more.
    expect(applyVariant(out, blue)).toBe(out);
  });

  it('leaves a part made after the variant as it is', () => {
    const { state, ids } = twoVariants();
    const extra = { ...state.scene.nodes[ids.cap], id: 'extra', name: 'Extra' };
    const more = { ...state, scene: { ...state.scene, nodes: { ...state.scene.nodes, extra } } };
    const out = applyVariant(more, state.variants.list[0]);
    expect(out.scene.nodes.extra).toBe(extra);
    // The scene shows the variant all the same: what it holds is as it says.
    expect(activeVariant(out)).toBe('v1');
  });
});

describe('editing the list', () => {
  it('takes the look again, renames, deletes and reorders, each undoable and none when nothing changes', async () => {
    const { state, ids } = twoVariants();
    // Update: the scene shows Copper with the label hidden; show the label and take the look again.
    let s = apply(state, { type: 'scene/setVisible', ids: [ids.label], visible: true });
    expect(activeVariant(s)).toBeNull();
    s = apply(s, { type: 'variant/update', id: 'v2' });
    expect(s.variants.list[1].nodes[ids.label].visible).toBe(true);
    expect(activeVariant(s)).toBe('v2');
    expect(apply(s, { type: 'variant/update', id: 'v2' })).toBe(s);
    // Rename: a name of its own; the same name is no change; another's name is numbered.
    expect(apply(s, { type: 'variant/rename', id: 'v2', name: 'Copper' })).toBe(s);
    expect(apply(s, { type: 'variant/rename', id: 'v2', name: 'Blue' }).variants.list[1].name).toBe('Blue 2');
    expect(apply(s, { type: 'variant/rename', id: 'v2', name: 'Rose gold' }).variants.list[1].name).toBe('Rose gold');
    expect(apply(s, { type: 'variant/rename', id: 'nope', name: 'x' })).toBe(s);
    // Move and remove.
    expect(apply(s, { type: 'variant/move', id: 'v2', to: 0 }).variants.list.map((v) => v.id)).toEqual(['v2', 'v1']);
    expect(apply(s, { type: 'variant/move', id: 'v2', to: 1 })).toBe(s);
    expect(apply(s, { type: 'variant/remove', id: 'v1' }).variants.list.map((v) => v.id)).toEqual(['v2']);
    expect(apply(s, { type: 'variant/remove', id: 'nope' })).toBe(s);
    // Through the store: one entry each, with its name.
    const store = createStore(s);
    const ctx = { store, ui: createUiStore(), services: { viewport: null } } as unknown as Ctx;
    await cmd.saveVariant(ctx, 'Third');
    cmd.renameVariant(ctx, 'v3', 'Black');
    cmd.deleteVariant(ctx, 'v1');
    expect(store.history().undo.slice(0, 3)).toEqual(['Delete variant Blue', 'Rename variant Third', 'Save variant Third']);
    expect(cmd.suggestVariantName(ctx)).toBe('Variant 3');
    store.undo();
    store.undo();
    store.undo();
    expect(store.get().variants).toEqual(s.variants);
  });
});

describe('V1b: the picture of a variant', () => {
  const PIC = 'data:image/jpeg;base64,AAAA';

  it('is kept with the look it was taken from, and only a picture of a sane size', async () => {
    const { state, ids } = twoVariants();
    let s = apply(state, { type: 'variant/add', name: 'Third', thumb: PIC });
    expect(s.variants.list[2].thumb).toBe(PIC);
    expect(apply(s, { type: 'variant/rename', id: 'v3', name: 'Other' }).variants.list[2].thumb).toBe(PIC);
    expect(parseProject(await serializeProject(s).text()).variants.list[2].thumb).toBe(PIC);
    // Another look taken without a picture does not keep the old one's.
    s = apply(s, { type: 'scene/setVisible', ids: [ids.cap], visible: false }, { type: 'variant/update', id: 'v3' });
    expect(s.variants.list[2].thumb).toBeUndefined();
    for (const bad of ['https://example.com/a.png', 'data:text/html;base64,AAAA', `data:image/png;base64,${'A'.repeat(VARIANT_LIMITS.thumb)}`]) {
      expect(apply(state, { type: 'variant/add', name: 'x', thumb: bad }).variants.list[2].thumb, bad.slice(0, 30)).toBeUndefined();
      expect(sanitizeVariants({ list: [{ id: 'a', name: 'A', nodes: {}, thumb: bad }] }).list[0].thumb).toBeUndefined();
    }
  });

  it('is made when the look is saved, and left out when the look changed meanwhile', async () => {
    const { state, ids } = twoVariants();
    const store = createStore(state);
    let during = () => undefined as void;
    const services = { viewport: {}, renderImage: async () => (during(), new Blob(['x'], { type: 'image/jpeg' })) };
    const ctx = { store, ui: createUiStore(), services } as unknown as Ctx;
    await cmd.saveVariant(ctx, 'With');
    const made = store.get().variants.list[2].thumb;
    during = () => store.dispatch({ type: 'scene/setVisible', ids: [ids.cap], visible: false });
    await cmd.saveVariant(ctx, 'Changed');
    expect(store.get().variants.list[3].thumb).toBeUndefined();
    expect(store.get().variants.list[3].nodes[ids.cap].visible).toBe(false);
    expect(made).toMatch(/^data:image\/jpeg;base64,/);
  });
});

describe('the variants in the project file', () => {
  it('are saved and read back, and what is damaged is left out', async () => {
    const { state } = twoVariants();
    const back = parseProject(await serializeProject(state).text());
    expect(back.variants).toEqual(state.variants);
    expect(activeVariant(back)).toBe('v2');
    // A project of before has none.
    const { variants: _none, ...old } = state;
    expect(parseProject(await serializeProject(old as ProjectState).text()).variants).toEqual({ list: [] });
    // Damage.
    const clean = sanitizeVariants({ list: [null, { id: 'a', name: 'A', nodes: { n1: { visible: false, material: 'm1', faces: [{ start: 0, count: 2, material: 'm2' }, { start: -1, count: 2, material: 'm2' }] }, n2: 7 } }, { id: 'a', name: 'Twice', nodes: {} }, { id: 'b', name: '', nodes: {} }, { id: 'c', name: 'A', nodes: { g: { visible: 'yes' } } }] });
    expect(clean.list).toEqual([
      { id: 'a', name: 'A', nodes: { n1: { visible: false, material: 'm1', faces: [{ start: 0, count: 2, material: 'm2' }] } } },
      { id: 'c', name: 'A 2', nodes: { g: { visible: true } } },
    ]);
    expect(sanitizeVariants(undefined)).toEqual({ list: [] });
    expect(sanitizeVariants({ list: 'no' })).toEqual({ list: [] });
  });
});

// ------------------------------------------------------------------ the render

interface Fake {
  ctx: Ctx;
  requests: FrameRequest[];
  saved: string[];
}

function makeCtx(state: ProjectState): Fake {
  const results = memoryResultsStore();
  const fake: Fake = { ctx: null as unknown as Ctx, requests: [], saved: [] };
  const services = {
    viewport: null,
    renderImage: async () => new Blob(),
    async renderFrame(req: FrameRequest): Promise<FrameResult> {
      fake.requests.push(req);
      return { file: new Blob(['image']), display: null, width: req.width, height: req.height, samples: 4, seconds: 0.25 };
    },
    results: { persistent: async () => results.persistent, list: () => results.list(), add: (m, f, d) => results.add(m, f, d), get: (id) => results.get(id), remove: (id) => results.remove(id), clear: () => results.clear() },
    files: {
      canChooseFolder: false,
      canOpenFolder: false,
      chooseFolder: async () => null,
      ensureAccess: async () => false,
      save: async (_dest, name) => {
        fake.saved.push(name);
        return 'DOWNLOAD' as const;
      },
      openFolder: async () => {},
    },
  } as Partial<AppServices> as AppServices;
  const store = createStore(state);
  const ui = createUiStore();
  ui.set({ library: emptyLibrary() });
  fake.ctx = { store, ui, services };
  return fake;
}

describe('rendering the variants', () => {
  /** The example with its two variants, a second camera and the project named. */
  function project(): { state: ProjectState; ids: Record<string, string> } {
    const { state, ids } = twoVariants();
    const cam1 = state.camera.cameras.cam1;
    const s = apply({ ...state, camera: { ...state.camera, cameras: { ...state.camera.cameras, cam2: { ...cam1, id: 'cam2', name: 'Top' } } } }, { type: 'meta/rename', name: 'Bottle' });
    return { state: s, ids };
  }

  it('a choice stands for the scene as it is, one variant, or each of them', () => {
    const { state } = project();
    expect(variantsOf(state, { kind: 'CURRENT' })).toEqual([null]);
    expect(variantsOf(state, undefined)).toEqual([null]);
    expect(variantsOf(state, { kind: 'ALL' })).toEqual([
      { id: 'v1', name: 'Blue' },
      { id: 'v2', name: 'Copper' },
    ]);
    // One: with its name of now; one that is gone keeps the name the choice had.
    expect(variantsOf(state, { kind: 'ONE', id: 'v2', name: 'Old name' })).toEqual([{ id: 'v2', name: 'Copper' }]);
    expect(variantsOf(state, { kind: 'ONE', id: 'gone', name: 'Gone' })).toEqual([{ id: 'gone', name: 'Gone' }]);
    // A project without variants renders the scene as it is.
    expect(variantsOf(exampleState(), { kind: 'ALL' })).toEqual([null]);
  });

  it('cameras × variants become jobs, each naming its variant, and their files are told apart by {variant}', () => {
    const { state } = project();
    const settings = patchSettings(settingsOf(state.render), { camera: { kind: 'ALL' }, variant: { kind: 'ALL' }, name: '{project}_{camera}_{variant}' });
    expect(batchSize(state, settings)).toBe(4);
    const jobs = expandJobs(state, settings, 0);
    expect(jobs.map((j) => [j.settings.camera, jobVariant(j)?.name])).toEqual([
      [{ kind: 'ONE', id: 'cam1' }, 'Blue'],
      [{ kind: 'ONE', id: 'cam1' }, 'Copper'],
      [{ kind: 'ONE', id: 'cam2' }, 'Blue'],
      [{ kind: 'ONE', id: 'cam2' }, 'Copper'],
    ]);
    expect(jobs.flatMap((j) => jobFileNames(state, j))).toEqual(['Bottle_Camera 1_Blue.png', 'Bottle_Camera 1_Copper.png', 'Bottle_Top_Blue.png', 'Bottle_Top_Copper.png']);
    // The scene as it is: one job, no variant; its {variant} is the one the scene shows, or "Current" when it shows none.
    const one = expandJobs(state, patchSettings(settingsOf(state.render), {}), 0);
    expect(one).toHaveLength(1);
    expect(jobVariant(one[0])).toBeNull();
    expect(expandTemplate('{variant}', nameValues(state, one[0], null))).toBe('Copper');
    const none = apply(state, { type: 'scene/setVisible', ids: [Object.keys(state.scene.nodes)[0]], visible: false });
    expect(activeVariant(none)).toBeNull();
    expect(expandTemplate('{variant}', nameValues(none, one[0], null))).toBe('Current');
    // V1b: an animation is one job per variant, whatever the cameras.
    const anim = expandJobs(state, patchSettings(settings, { mode: 'ANIMATION' }), 0);
    expect(anim.map((j) => jobVariant(j)?.name)).toEqual(['Blue', 'Copper']);
    expect(batchSize(state, patchSettings(settings, { mode: 'ANIMATION' }))).toBe(2);
  });

  it('a job renders its variant on a copy of the project, and the open project is not touched', async () => {
    const { state, ids } = project();
    const f = makeCtx(state);
    const { ctx } = f;
    ctx.store.dispatch({ type: 'render/set', patch: { variant: { kind: 'ALL' }, name: '{project}_{variant}' } });
    cmd.enqueue(ctx);
    const queue = ctx.store.get().render.queue;
    expect(queue).toHaveLength(2);
    // The copy of each job: its variant applied.
    const blue = jobProject(ctx, queue[0]);
    expect(wears(blue, ids.body)).not.toBe('COPPER');
    expect(blue.scene.nodes[ids.label].visible).toBe(true);
    expect(wears(jobProject(ctx, queue[1]), ids.body)).toBe('COPPER');
    // The job of the variant the scene shows renders the open project itself.
    expect(jobProject(ctx, queue[1])).toBe(ctx.store.get());
    startQueue(ctx);
    await queueSettled(ctx);
    expect(ctx.store.get().render.queue.map((j) => j.status)).toEqual(['DONE', 'DONE']);
    expect(f.saved).toEqual(['Bottle_Blue.png', 'Bottle_Copper.png']);
    // What the engine was given: each job's own look, whatever the scene shows.
    expect(wears(f.requests[0].state!, ids.body)).not.toBe('COPPER');
    expect(f.requests[0].state!.scene.nodes[ids.label].visible).toBe(true);
    expect(wears(f.requests[1].state!, ids.body)).toBe('COPPER');
    expect(f.requests[1].state!.scene.nodes[ids.label].visible).toBe(false);
    // And the scene still shows Copper.
    expect(wears(ctx.store.get(), ids.body)).toBe('COPPER');
    expect(activeVariant(ctx.store.get())).toBe('v2');
  });

  it('V1b: an animation gives every frame its variant', async () => {
    const { state, ids } = project();
    const f = makeCtx(state);
    const s = settingsOf(state.render);
    f.ctx.store.dispatch({ type: 'render/set', patch: { mode: 'ANIMATION', variant: { kind: 'ALL' }, name: '{variant}_{n}', animation: { ...s.animation, output: 'FRAMES', range: 'RANGE', from: 1, to: 2 } } });
    cmd.enqueue(f.ctx);
    startQueue(f.ctx);
    await queueSettled(f.ctx);
    expect(f.ctx.store.get().render.queue.map((j) => j.status)).toEqual(['DONE', 'DONE']);
    expect(f.saved).toEqual(['Blue_0001.png', 'Blue_0002.png', 'Copper_0001.png', 'Copper_0002.png']);
    expect(f.requests.map((r) => wears(r.state!, ids.body) === 'COPPER')).toEqual([false, false, true, true]);
    expect(f.requests.every((r) => r.time !== undefined)).toBe(true);
  });

  it('V1b: the AI step runs on a variant only from the passes of that very render', async () => {
    const { state, ids } = project();
    const run = async (desktop: boolean, keeps: boolean) => {
      const f = makeCtx(state);
      const prompted: ProjectState[] = [];
      const posted: unknown[] = [];
      const services = f.ctx.services as unknown as Record<string, unknown>;
      services.renderFrame = async (req: FrameRequest): Promise<FrameResult> => {
        f.requests.push(req);
        return { file: new Blob(['image']), display: null, width: req.width, height: req.height, samples: 4, seconds: 0.25, ...(keeps ? { renderId: 'r1' } : {}) };
      };
      services.ai = {
        service: {
          status: async () => ({ available: true, activeModel: 'm' }),
          post: async (req: { source: unknown }) => {
            posted.push(req.source);
            return { image: { width: 1, height: 1, rgba: new Float32Array(4) }, report: { verdict: 'REJECTED' } };
          },
        },
        renderSource: async () => desktop,
        scenePrompt: (s: ProjectState) => {
          prompted.push(s);
          return { prompt: '', negative: '' };
        },
        materials: () => [],
        decode: async () => ({ width: 1, height: 1, rgba: new Float32Array(4) }),
        passes: async () => ({}),
        encode: async () => new Blob(),
      };
      f.ctx.store.dispatch({ type: 'render/set', patch: { variant: { kind: 'ONE', id: 'v1', name: 'Blue' }, ai: { ...state.render.ai, enabled: true } } });
      cmd.enqueue(f.ctx);
      startQueue(f.ctx);
      await queueSettled(f.ctx);
      expect(f.ctx.store.get().render.queue[0].status).toBe('DONE');
      return { f, prompted, posted };
    };
    const desktop = await run(true, true);
    expect(desktop.f.requests[0].aiPasses).toBe(true);
    expect(desktop.posted).toEqual([{ kind: 'RENDER', renderId: 'r1' }]);
    // The prompt speaks of the variant, not of the scene (which shows Copper).
    expect(wears(desktop.prompted[0], ids.body)).not.toBe('COPPER');
    // In the browser, or when the launcher did not keep the render: the engine's image alone, never other passes.
    expect((await run(false, false)).posted).toEqual([]);
    expect((await run(true, false)).posted).toEqual([]);
  });

  it('a job whose variant was deleted says so, and renders nothing in its name', async () => {
    const { state } = project();
    const f = makeCtx(state);
    const { ctx } = f;
    ctx.store.dispatch({ type: 'render/set', patch: { variant: { kind: 'ONE', id: 'v1', name: 'Blue' } } });
    cmd.enqueue(ctx);
    cmd.deleteVariant(ctx, 'v1');
    const job = ctx.store.get().render.queue[0];
    expect(() => jobProject(ctx, job)).toThrow(/Blue/);
    startQueue(ctx);
    await queueSettled(ctx);
    const done = ctx.store.get().render.queue[0];
    expect(done.status).toBe('FAILED');
    expect(done.error).toMatch(/variant “Blue” is not in the project any more/);
    expect(f.requests).toHaveLength(0);
  });

  it('a queued job keeps its variant through a save, and an edit with All variants keeps its own', async () => {
    const { state } = project();
    const f = makeCtx(state);
    const { ctx } = f;
    ctx.store.dispatch({ type: 'render/set', patch: { variant: { kind: 'ALL' } } });
    cmd.enqueue(ctx);
    const back = parseProject(await serializeProject(ctx.store.get()).text());
    expect(back.render.queue.map((j) => j.settings.variant)).toEqual([
      { kind: 'ONE', id: 'v1', name: 'Blue' },
      { kind: 'ONE', id: 'v2', name: 'Copper' },
    ]);
    expect(back.render.variant).toEqual({ kind: 'ALL' });
    const q = ctx.store.get().render.queue;
    ctx.store.dispatch({ type: 'render/updateJob', id: q[1].id, settings: { ...q[1].settings, variant: { kind: 'ALL' } } });
    expect(ctx.store.get().render.queue[1].settings.variant).toEqual({ kind: 'ONE', id: 'v2', name: 'Copper' });
    ctx.store.dispatch({ type: 'render/updateJob', id: q[1].id, settings: { ...q[1].settings, variant: { kind: 'CURRENT' } } });
    expect(jobVariant(ctx.store.get().render.queue[1])).toBeNull();
  });
});
