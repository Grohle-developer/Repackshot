// Y12: live links. A modelling program sends a model to the launcher; the page replaces the linked model with it through
// Y2's matching: one undo step, matched parts keep their materials, the link is remembered with the project, Auto-update
// on and off, and the sheet only when the matcher is unsure (or Preferences ask for it every time).

import { afterEach, describe, expect, it } from 'vitest';
import { createInitialState, createStore, type ProjectState, type Store } from '../src/core/store';
import { modelsOf, planReplace } from '../src/core/reimport';
import { isUnsure, linkFor, linkedModels, needsSheet, received, targetOf, type IncomingModel, type LinkPort } from '../src/core/live-link';
import { importFile } from '../src/io/import';
import { parseProject, serializeProject } from '../src/io/project';
import * as cmd from '../src/ui/commands';
import { dismiss, handleIncoming, replaceAndLink, setAutoUpdate, startLinkWatch, unlink, updateNow } from '../src/ui/link-commands';
import type { AppServices } from '../src/ui/ports';
import type { Ctx } from '../src/ui/reactive';
import { setLang, STRINGS, type StringKey } from '../src/ui/strings';
import { createUiStore } from '../src/ui/ui-state';
import { agoText, linkText } from '../src/ui/panels/insp-link';
import cubeObj from './fixtures/cube-two-groups.obj?raw';

afterEach(() => setLang('en'));

// --- A launcher that holds models, and a page over it ---------------------------------------------------------------

class FakePort implements LinkPort {
  files = new Map<number, string>();
  dropped: number[] = [];
  queue: IncomingModel[][] = [];
  enabled = true;
  async status() {
    return { enabled: this.enabled, pairingFile: '/data/link/pairing.json', addonSeconds: null };
  }
  async events() {
    const events = this.queue.shift() ?? [];
    if (events.length === 0) await new Promise((r) => setTimeout(r, 5));
    return { enabled: this.enabled, seq: Math.max(0, ...events.map((e) => e.seq)), events };
  }
  async file(seq: number) {
    return new Blob([this.files.get(seq) ?? '']);
  }
  async drop(seq: number) {
    this.dropped.push(seq);
  }
  async setEnabled(on: boolean) {
    this.enabled = on;
  }
  async pairAgain() {}
}

let seqCounter = 0;
/** A model arrives at the fake launcher: its text is what the "program" exported. */
function arrive(port: FakePort, text: string, over: Partial<IncomingModel> = {}): IncomingModel {
  const ev: IncomingModel = { seq: ++seqCounter, name: 'cube.obj', program: 'blender', object: 'Case', format: 'glb', bytes: text.length, at: 1, ...over };
  port.files.set(ev.seq, text);
  return ev;
}

function ctxFor(port: FakePort): Ctx {
  const services = {
    viewport: null,
    renderImage: async () => new Blob(),
    captureViewport: async () => null,
    importFile: (file: File, o?: Parameters<typeof importFile>[1]) => importFile(file, o),
    serializeProject: () => new Blob(),
    link: port,
  } as unknown as AppServices;
  return { store: createStore(createInitialState()), ui: createUiStore(), services };
}

/** The project with the cube imported through the interface, its Body painted (what Replace must keep). */
async function booted(port = new FakePort()): Promise<{ ctx: Ctx; port: FakePort; model: string }> {
  const ctx = ctxFor(port);
  await cmd.importFiles(ctx, [new File([cubeObj], 'cube.obj')]);
  await until(() => !!ctx.ui.get().importSheet);
  cmd.confirmImport(ctx);
  const model = modelsOf(ctx.store.get())[0];
  ctx.store.dispatch({ type: 'material/assign', preset: 'COPPER', targets: [idOf(ctx.store.get(), 'Body')], mode: 'REPLACE' });
  return { ctx, port, model };
}

const idOf = (s: ProjectState, name: string) => {
  const n = Object.values(s.scene.nodes).find((x) => x.name === name);
  if (!n) throw new Error(`no node named ${name}`);
  return n.id;
};
const steps = (store: Store) => store.history().undo.length;
const materialOf = (s: ProjectState, name: string) => s.scene.nodes[idOf(s, name)].material;

async function until(check: () => boolean): Promise<void> {
  for (let i = 0; i < 400 && !check(); i++) await new Promise((r) => setTimeout(r, 5));
  expect(check()).toBe(true);
}

/** The cube after a round of edits in the modelling program: a corner nudged, the Body group renamed. */
const EDITED = cubeObj.replace('v  10  10  10', 'v  10  10  10.4');
/** A model with nothing of the first: nothing can be matched with confidence. */
const OTHER = 'v 0 0 0\nv 50 0 0\nv 50 3 0\nv 0 3 0\nv 0 0 2\nv 50 0 2\nv 50 3 2\nv 0 3 2\ng Zed\nf 1 2 3 4\nf 5 6 7 8\nf 1 2 6 5\nf 3 4 8 7\n';

// --- What the pure part says ------------------------------------------------------------------------------------------

describe('which model an arrival belongs to', () => {
  it('matches the program, and the object when the link names one', async () => {
    const { ctx, model } = await booted();
    ctx.store.dispatch({ type: 'scene/setLink', model, link: { program: 'blender', object: 'Case', auto: true } });
    const s = ctx.store.get();
    const ev = (program: string, object: string) => ({ program, object });
    expect(targetOf(s, ev('blender', 'Case'))).toBe(model);
    expect(targetOf(s, ev('blender', 'Lid'))).toBeNull();
    expect(targetOf(s, ev('freecad', 'Case'))).toBeNull();
    ctx.store.dispatch({ type: 'scene/setLink', model, link: { program: 'blender', object: '', auto: true } });
    expect(targetOf(ctx.store.get(), ev('blender', 'Anything'))).toBe(model);
  });

  it('says when the matcher is unsure', () => {
    const match = (low: boolean, lost: number, added: number) => ({ match: { matches: [{ old: 'a', next: 'b', method: 'path' as const, confidence: 1, similarity: 1, low }], unmatchedOld: Array(lost).fill('x'), added: Array(added).fill('y') } });
    expect(isUnsure(match(false, 0, 0))).toBe(false);
    expect(isUnsure(match(false, 1, 0))).toBe(false);
    expect(isUnsure(match(false, 0, 2))).toBe(false);
    expect(isUnsure(match(true, 0, 0))).toBe(true);
    expect(isUnsure(match(false, 1, 1))).toBe(true);
    expect(needsSheet(match(false, 0, 0), 'UNSURE')).toBe(false);
    expect(needsSheet(match(false, 0, 0), 'ALWAYS')).toBe(true);
  });

  it('writes the link the first time and after each arrival', () => {
    const link = linkFor({ program: 'blender', object: 'Case', name: 'a.glb' }, true, 100);
    expect(link).toEqual({ program: 'blender', object: 'Case', auto: true, file: 'a.glb', at: 100 });
    expect(received({ ...link, auto: false }, { name: 'b.glb' }, 200)).toEqual({ program: 'blender', object: 'Case', auto: false, file: 'b.glb', at: 200 });
  });
});

// --- The first link ---------------------------------------------------------------------------------------------------

describe('an arrival no model is linked to', () => {
  it('waits, changes nothing, and links the model the person chooses', async () => {
    const { ctx, port, model } = await booted();
    const before = ctx.store.get();
    const ev = arrive(port, EDITED);
    expect(await handleIncoming(ctx, ev)).toBe('unmatched');
    expect(ctx.store.get()).toBe(before);
    expect(ctx.ui.get().link.waiting.map((w) => w.seq)).toEqual([ev.seq]);
    expect(ctx.ui.get().toasts.length).toBeGreaterThan(0);

    const n = steps(ctx.store);
    const copper = materialOf(before, 'Body');
    await replaceAndLink(ctx, ev, model);
    const s = ctx.store.get();
    // One undo step, matched parts kept their material, the model is linked, the file is let go.
    expect(steps(ctx.store)).toBe(n + 1);
    expect(materialOf(s, 'Body')).toBe(copper);
    expect(s.scene.nodes[idOf(s, 'Body')].material).toBeTruthy();
    const [linked] = linkedModels(s);
    expect(linked.link).toMatchObject({ program: 'blender', object: 'Case', auto: true, file: 'cube.obj' });
    expect(ctx.ui.get().link.waiting).toHaveLength(0);
    expect(port.dropped).toContain(ev.seq);
    expect(ctx.ui.get().replaceSheet).toBeNull();
    // The 0.4 mm nudge is in the geometry that came.
    ctx.store.undo();
    expect(linkedModels(ctx.store.get())).toHaveLength(0);
    expect(ctx.store.get().scene.nodes[idOf(ctx.store.get(), 'Body')].material).toBe(copper);
  });

  it('can be let go without using it', async () => {
    const { ctx, port } = await booted();
    const ev = arrive(port, EDITED);
    await handleIncoming(ctx, ev);
    dismiss(ctx, ev);
    expect(ctx.ui.get().link.waiting).toHaveLength(0);
    expect(port.dropped).toContain(ev.seq);
  });

  it('keeps only the newest of the same program and object', async () => {
    const { ctx, port } = await booted();
    const a = arrive(port, EDITED);
    const b = arrive(port, EDITED);
    await handleIncoming(ctx, a);
    await handleIncoming(ctx, b);
    expect(ctx.ui.get().link.waiting.map((w) => w.seq)).toEqual([b.seq]);
    expect(port.dropped).toContain(a.seq);
  });
});

// --- Auto-update ------------------------------------------------------------------------------------------------------

describe('a linked model', () => {
  async function linkedBoot() {
    const b = await booted();
    await replaceAndLink(b.ctx, arrive(b.port, cubeObj), b.model);
    return b;
  }

  it('is replaced on its own when Auto-update is on, in one undo step, keeping what was done to it', async () => {
    const { ctx, port } = await linkedBoot();
    const copper = materialOf(ctx.store.get(), 'Body');
    const n = steps(ctx.store);
    const ev = arrive(port, EDITED);
    expect(await handleIncoming(ctx, ev)).toBe('applied');
    expect(steps(ctx.store)).toBe(n + 1);
    expect(materialOf(ctx.store.get(), 'Body')).toBe(copper);
    // The link survived the replace and says what arrived.
    expect(linkedModels(ctx.store.get())[0].link).toMatchObject({ program: 'blender', object: 'Case', auto: true, file: 'cube.obj' });
    expect(ctx.ui.get().replaceSheet).toBeNull();
    expect(port.dropped).toContain(ev.seq);
    ctx.store.undo();
    expect(steps(ctx.store)).toBe(n);
    expect(materialOf(ctx.store.get(), 'Body')).toBe(copper);
  });

  it('waits for Update now when Auto-update is off', async () => {
    const { ctx, port } = await linkedBoot();
    setAutoUpdate(ctx, modelsOf(ctx.store.get())[0], false);
    expect(linkedModels(ctx.store.get())[0].link.auto).toBe(false);
    const before = ctx.store.get();
    const n = steps(ctx.store);
    const ev = arrive(port, EDITED);
    expect(await handleIncoming(ctx, ev)).toBe('waiting');
    expect(ctx.store.get()).toBe(before);
    expect(ctx.ui.get().link.waiting.map((w) => w.seq)).toEqual([ev.seq]);
    expect(port.dropped).not.toContain(ev.seq);
    await updateNow(ctx, ev);
    expect(steps(ctx.store)).toBe(n + 1);
    expect(ctx.ui.get().link.waiting).toHaveLength(0);
    expect(port.dropped).toContain(ev.seq);
    // Auto-update is still off.
    expect(linkedModels(ctx.store.get())[0].link.auto).toBe(false);
  });

  it('turning Auto-update on and off, and unlinking, are one undo step each', async () => {
    const { ctx } = await linkedBoot();
    const model = modelsOf(ctx.store.get())[0];
    const n = steps(ctx.store);
    setAutoUpdate(ctx, model, false);
    setAutoUpdate(ctx, model, false);
    unlink(ctx, model);
    expect(steps(ctx.store)).toBe(n + 2);
    expect(linkedModels(ctx.store.get())).toHaveLength(0);
    ctx.store.undo();
    expect(linkedModels(ctx.store.get())[0].link.auto).toBe(false);
    ctx.store.undo();
    expect(linkedModels(ctx.store.get())[0].link.auto).toBe(true);
  });

  it('opens Y2 sheet when the matcher is unsure, and applies nothing until the person does', async () => {
    const { ctx, port } = await linkedBoot();
    const before = ctx.store.get();
    const n = steps(ctx.store);
    await handleIncoming(ctx, arrive(port, OTHER));
    const sheet = ctx.ui.get().replaceSheet;
    expect(sheet?.stage).toBe('plan');
    expect(ctx.store.get()).toBe(before);
    expect(steps(ctx.store)).toBe(n);
    cmd.applyReplace(ctx);
    expect(steps(ctx.store)).toBe(n + 1);
    // The link is still there after the sheet.
    expect(linkedModels(ctx.store.get())).toHaveLength(1);
  });

  it('opens the sheet every time when Preferences say so', async () => {
    const { ctx, port } = await linkedBoot();
    ctx.ui.set({ settings: { ...ctx.ui.get().settings, 'link.sheet': 'ALWAYS' } });
    const n = steps(ctx.store);
    await handleIncoming(ctx, arrive(port, EDITED));
    expect(ctx.ui.get().replaceSheet?.stage).toBe('plan');
    expect(steps(ctx.store)).toBe(n);
    cmd.cancelReplace(ctx);
    expect(steps(ctx.store)).toBe(n);
  });

  it('is remembered with the project', async () => {
    const { ctx } = await linkedBoot();
    const text = await serializeProject(ctx.store.get()).text();
    const back = parseProject(text);
    expect(linkedModels(back)[0].link).toMatchObject({ program: 'blender', object: 'Case', auto: true });
    // And a model that was not linked has none.
    const plain = await booted();
    expect(linkedModels(parseProject(await serializeProject(plain.ctx.store.get()).text()))).toHaveLength(0);
  });

  it('keeps its link when the person replaces it from a file by hand (File > Replace model)', async () => {
    const { ctx } = await linkedBoot();
    const model = modelsOf(ctx.store.get())[0];
    const payload = await importFile({ name: 'cube.obj', bytes: new TextEncoder().encode(EDITED) });
    const plan = planReplace(ctx.store.get(), model, payload);
    ctx.store.dispatch({ type: 'scene/replaceModel', model, payload, choices: plan.choices });
    expect(linkedModels(ctx.store.get())[0].link).toMatchObject({ program: 'blender', object: 'Case' });
  });

  it('waits while a sheet is open and takes the model when the person is done', async () => {
    const { ctx, port } = await linkedBoot();
    await handleIncoming(ctx, arrive(port, OTHER));
    expect(ctx.ui.get().replaceSheet).not.toBeNull();
    const ev = arrive(port, EDITED);
    expect(await handleIncoming(ctx, ev)).toBe('waiting');
    expect(ctx.ui.get().link.waiting.map((w) => w.seq)).toEqual([ev.seq]);
    cmd.cancelReplace(ctx);
    const n = steps(ctx.store);
    port.queue.push([]);
    const stop = startLinkWatch(ctx, { retryMs: 5 });
    await until(() => steps(ctx.store) === n + 1);
    stop();
    expect(ctx.ui.get().link.waiting).toHaveLength(0);
  });
});

describe('following the launcher', () => {
  it('hears models as they arrive and applies them to the linked model', async () => {
    const { ctx, port, model } = await booted();
    await replaceAndLink(ctx, arrive(port, cubeObj), model);
    const n = steps(ctx.store);
    port.queue.push([arrive(port, EDITED)]);
    const stop = startLinkWatch(ctx, { retryMs: 5 });
    await until(() => steps(ctx.store) === n + 1);
    stop();
    expect(ctx.ui.get().link.status).toMatchObject({ enabled: true });
  });

  it('does nothing outside the desktop (no launcher)', () => {
    const ctx = ctxFor(new FakePort());
    (ctx.services as { link?: unknown }).link = null;
    expect(() => startLinkWatch(ctx)()).not.toThrow();
  });
});

// --- Words ------------------------------------------------------------------------------------------------------------

describe('the strings of the link', () => {
  const keys = (Object.keys(STRINGS.en) as StringKey[]).filter((k) => k.startsWith('link.') || k.startsWith('set.link.') || k === 'undo.linkAuto' || k === 'undo.modelUnlink');

  it('exist in English and Spanish, with the same {placeholders}', () => {
    expect(keys.length).toBeGreaterThan(30);
    for (const k of keys) {
      expect(STRINGS.en[k], k).toBeTruthy();
      expect(STRINGS.es[k], k).toBeTruthy();
      const holes = (s: string) => (s.match(/\{\w+\}/g) ?? []).sort().join();
      expect(holes(STRINGS.es[k]), k).toBe(holes(STRINGS.en[k]));
    }
  });

  it('say the link in both languages', () => {
    expect(linkText({ program: 'blender', object: 'Case' })).toBe('Blender: Case');
    expect(linkText({ program: 'blender', object: '' })).toBe('Blender');
    expect(agoText(12)).toBe('12 s ago');
    expect(agoText(600)).toBe('10 min ago');
    setLang('es');
    expect(agoText(12)).toBe('hace 12 s');
  });
});
