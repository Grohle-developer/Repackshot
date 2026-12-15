// The first-use guides (owner's request, 2026-12-12; UI.md §4.8) without a DOM: the guides and their steps, that every
// step points at something that exists in the interface's source, the words in both languages, what is remembered
// and reset, `?tour=0` and automation suppressing them, and that each feature's guide starts once. The browser run of
// one guide (Physics: opens, steps through, does not come back) is tests/first-use-browser.test.ts.

import { readdirSync, readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { defaultLayout, validateLayout, type Layout } from '../src/core/settings';
import { createInitialState, createStore } from '../src/core/store';
import {
  GUIDES,
  endGuide,
  goToGuideStep,
  guideBack,
  guideById,
  guideDue,
  guideKey,
  guideKeyAction,
  guideName,
  guideNext,
  guideStepWords,
  guidesMayStart,
  guidesNever,
  installFirstUseGuides,
  replayGuide,
  resetGuides,
  startGuide,
  type GuideId,
} from '../src/ui/first-use';
import type { AppServices } from '../src/ui/ports';
import type { Ctx } from '../src/ui/reactive';
import { HELP_MENU_LABEL_KEYS } from '../src/ui/panels/header';
import { setLang, STRINGS, type StringKey } from '../src/ui/strings';
import { createUiStore, type UiState } from '../src/ui/ui-state';

// ------------------------------------------------------------------ a ctx

interface Made {
  ctx: Ctx;
  saved: Partial<Layout>[];
}

function make(opts: { ui?: Partial<UiState>; layout?: Layout } = {}): Made {
  const store = createStore(createInitialState());
  const saved: Partial<Layout>[] = [];
  const ui = createUiStore({ ...opts.ui }, { layout: opts.layout ?? defaultLayout(), onLayout: (p) => saved.push(p) });
  return { ctx: { store, ui, services: {} as unknown as AppServices }, saved };
}

const USER = { automated: false, param: null } as const;
const IDS: GuideId[] = ['physics', 'video', 'animation', 'queue', 'render-window', 'node-editor', 'lens-editor', 'variants', 'light-placement', 'ambient', 'presentation', 'texture-drag', 'camera-walk', 'camera-moves', 'uv-editor', 'brush'];

afterEach(() => setLang('en'));

// ------------------------------------------------------------------ the guides

describe('the guides', () => {
  it('are the sixteen features of the request, each with 3 to 6 steps', () => {
    expect(GUIDES.map((g) => g.id)).toEqual(IDS);
    for (const g of GUIDES) {
      expect(g.steps.length, g.id).toBeGreaterThanOrEqual(3);
      expect(g.steps.length, g.id).toBeLessThanOrEqual(6);
      expect(new Set(g.steps.map((s) => s.id)).size, `${g.id}: step ids are unique`).toBe(g.steps.length);
    }
  });

  it('every step but a card in the middle names the anchors it rings', () => {
    const centred = GUIDES.flatMap((g) => g.steps.filter((s) => s.targets.length === 0).map((s) => `${g.id}/${s.id}`));
    expect(centred).toEqual(['light-placement/click']);
  });

  it('a step that points at something that exists only in some states says it can be skipped', () => {
    const optional = GUIDES.flatMap((g) => g.steps.filter((s) => s.onMissing === 'skip').map((s) => `${g.id}/${s.id}`));
    expect(optional).toEqual(['light-placement/place', 'light-placement/reset', 'ambient/knobs', 'ambient/advanced', 'presentation/strips']);
  });
});

// ------------------------------------------------------------------ every step points at something that exists

const walk = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const path = `${dir}/${name}`;
    try {
      return walk(path);
    } catch {
      return path.endsWith('.ts') ? [path] : [];
    }
  });

/** The text of every source file of the interface but the guides' and the tour's own (which name anchors, not create them). */
function sources(): string {
  return walk('src/ui')
    .filter((p) => !/(^|\/)(first-use|tour)\.ts$/.test(p))
    .map((p) => readFileSync(p, 'utf8'))
    .join('\n');
}

describe('every step points at something that exists', () => {
  const code = sources();
  /** An anchor is a `data-guide` attribute, or a section of the inspector or of a window (`section-<id>`). */
  const exists = (name: string): boolean => {
    if (name.startsWith('section-')) return new RegExp(`section\\(ctx, '${name.slice('section-'.length).replace('.', '\\.')}'`).test(code);
    return new RegExp(`'data-guide'[:,] '${name}'|setAttribute\\('data-guide', '${name}'\\)`).test(code);
  };

  it('each anchor of each step is in the interface', () => {
    const missing: string[] = [];
    for (const g of GUIDES) for (const s of g.steps) for (const name of s.targets) if (!exists(name)) missing.push(`${g.id}/${s.id}: ${name}`);
    expect(missing).toEqual([]);
  });

  it('the finder is not fooled: an anchor nobody wrote is not found', () => {
    expect(exists('no-such-area')).toBe(false);
    expect(exists('section-nothing')).toBe(false);
    expect(exists('phys-transport')).toBe(true);
    expect(exists('section-rw.quality')).toBe(true);
  });
});

// ------------------------------------------------------------------ the words

describe('the words', () => {
  const keys = (): StringKey[] => [
    ...GUIDES.flatMap((g) => [dyn(`fug.name.${g.id}`), ...g.steps.flatMap((s) => [guideKey(g.id, s.id, 'title'), guideKey(g.id, s.id, 'text')])]),
    ...(['label', 'step', 'next', 'back', 'skip', 'finish', 'never', 'keys', 'dots', 'resetDone'] as const).map((k) => dyn(`fug.${k}`)),
    dyn('menu.guides'),
    dyn('menu.guidesAuto'),
    dyn('menu.guidesReset'),
  ];
  function dyn(k: string): StringKey {
    return k as StringKey;
  }

  it('exist in English and in Spanish, and Spanish is not the English left in place', () => {
    for (const k of keys()) {
      expect(STRINGS.en[k], k).toBeTruthy();
      expect(STRINGS.es[k], k).toBeTruthy();
      if (k.length > 8 && !/\.name\./.test(k) && !/^fug\.(step|dots|finish)$/.test(k)) expect(STRINGS.es[k], `${k} is translated`).not.toBe(STRINGS.en[k]);
    }
  });

  it('keep the same placeholders in both languages', () => {
    for (const k of keys()) {
      const slots = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
      expect(slots(STRINGS.es[k]), k).toEqual(slots(STRINGS.en[k]));
    }
  });

  it('are short: a title of a few words, a step of two or three sentences', () => {
    for (const g of GUIDES)
      for (const s of g.steps) {
        for (const lang of ['en', 'es'] as const) {
          expect(STRINGS[lang][guideKey(g.id, s.id, 'title')].length, `${lang} ${g.id}/${s.id} title`).toBeLessThanOrEqual(36);
          expect(STRINGS[lang][guideKey(g.id, s.id, 'text')].length, `${lang} ${g.id}/${s.id} text`).toBeLessThanOrEqual(420);
        }
      }
  });

  it('never name the browser and carry no emoji', () => {
    for (const k of keys())
      for (const lang of ['en', 'es'] as const) {
        expect(STRINGS[lang][k], k).not.toMatch(/browser|navegador/i);
        expect(STRINGS[lang][k], k).not.toMatch(/\p{Extended_Pictographic}/u);
      }
  });

  it('are worded in the interface language', () => {
    const g = guideById('physics')!;
    expect(guideStepWords(g, g.steps[0]).title).toBe('Start the simulation');
    setLang('es');
    expect(guideStepWords(g, g.steps[0]).title).toBe('Inicia la simulación');
    expect(guideName('queue')).toBe('Cola');
  });

  it('say nothing is coming soon as if it were there: the only such mention is the ambient gallery’s listed ones', () => {
    const soon = GUIDES.flatMap((g) => g.steps.filter((s) => /coming soon|próximamente/i.test(STRINGS.en[guideKey(g.id, s.id, 'text')] + STRINGS.es[guideKey(g.id, s.id, 'text')])).map((s) => `${g.id}/${s.id}`));
    expect(soon).toEqual(['ambient/gallery']);
  });

  it('Help lists the feature guides', () => {
    expect(HELP_MENU_LABEL_KEYS).toContain('menu.guides');
  });
});

// ------------------------------------------------------------------ what is remembered

describe('what is remembered', () => {
  it('starts with no guide seen and the guides on', () => {
    const l = defaultLayout();
    expect(l.guidesSeen).toEqual([]);
    expect(l.guidesOff).toBe(false);
    expect(createUiStore().get().guidesSeen).toEqual([]);
  });

  it('is saved in the settings document the moment a guide starts, per feature', () => {
    const { ctx, saved } = make();
    expect(startGuide(ctx, 'physics', 'first')).toBe(true);
    expect(ctx.ui.get().guidesSeen).toEqual(['physics']);
    expect(saved.some((p) => JSON.stringify(p.guidesSeen) === '["physics"]')).toBe(true);
  });

  it('comes back from the settings document: a seen guide is not due, an unseen one is', () => {
    const { ctx } = make({ layout: { ...defaultLayout(), guidesSeen: ['physics'] } });
    expect(guideDue(ctx.ui.get(), 'physics')).toBe(false);
    expect(guideDue(ctx.ui.get(), 'video')).toBe(true);
  });

  it('survives a damaged document: only short strings are kept, once each, at most 64', () => {
    const l = validateLayout({ guidesSeen: ['video', 'video', 7, '', 'x'.repeat(80), null, 'queue'], guidesOff: true });
    expect(l.guidesSeen).toEqual(['video', 'queue']);
    expect(l.guidesOff).toBe(true);
    expect(validateLayout({ guidesSeen: 'physics', guidesOff: 'yes' })).toMatchObject({ guidesSeen: [], guidesOff: false });
    expect(validateLayout({ guidesSeen: Array.from({ length: 200 }, (_, i) => `g${i}`) }).guidesSeen).toHaveLength(64);
  });

  it('is reset by Show all guides again, which also turns the guides back on', () => {
    const { ctx, saved } = make({ layout: { ...defaultLayout(), guidesSeen: ['physics', 'video'], guidesOff: true } });
    resetGuides(ctx);
    expect(ctx.ui.get().guidesSeen).toEqual([]);
    expect(ctx.ui.get().guidesOff).toBe(false);
    expect(saved.at(-1)).toMatchObject({ guidesSeen: [], guidesOff: false });
  });
});

// ------------------------------------------------------------------ when they may start

describe('?tour=0 and automation', () => {
  it('?tour=0 never; automation never unless ?tour=auto; a person always', () => {
    expect(guidesMayStart({ automated: false, param: null })).toBe(true);
    expect(guidesMayStart({ automated: false, param: '0' })).toBe(false);
    expect(guidesMayStart({ automated: true, param: '0' })).toBe(false);
    expect(guidesMayStart({ automated: true, param: null })).toBe(false);
    expect(guidesMayStart({ automated: true, param: '1' })).toBe(false);
    expect(guidesMayStart({ automated: true, param: 'auto' })).toBe(true);
    expect(guidesMayStart({ automated: false, param: 'auto' })).toBe(true);
  });

  it('?tour=0 keeps every feature quiet', () => {
    const { ctx } = make();
    installFirstUseGuides(ctx, { automated: false, param: '0' });
    for (const w of ['physics', 'video', 'animation', 'queue'] as const) ctx.ui.set({ workspace: w });
    ctx.ui.set({ renderWindow: { kind: 'NEW' }, sceneTab: 'variants', tuneOpen: true, effectGallery: true });
    expect(ctx.ui.get().firstUse).toBeNull();
    expect(ctx.ui.get().guidesSeen).toEqual([]);
  });

  it('a page driven by automation sees none, unless ?tour=auto', () => {
    const quiet = make();
    installFirstUseGuides(quiet.ctx, { automated: true, param: null });
    quiet.ctx.ui.set({ workspace: 'physics' });
    expect(quiet.ctx.ui.get().firstUse).toBeNull();
    const asked = make();
    installFirstUseGuides(asked.ctx, { automated: true, param: 'auto' });
    asked.ctx.ui.set({ workspace: 'physics' });
    expect(asked.ctx.ui.get().firstUse?.id).toBe('physics');
  });
});

// ------------------------------------------------------------------ the trigger

describe('the trigger', () => {
  it('fires the first time a feature is entered, and once only', () => {
    const { ctx } = make();
    installFirstUseGuides(ctx, USER);
    ctx.ui.set({ workspace: 'physics' });
    expect(ctx.ui.get().firstUse).toEqual({ id: 'physics', step: 0, how: 'first' });
    endGuide(ctx);
    ctx.ui.set({ workspace: 'render' });
    ctx.ui.set({ workspace: 'physics' });
    expect(ctx.ui.get().firstUse).toBeNull();
    // Another feature has its own.
    ctx.ui.set({ workspace: 'video' });
    expect(ctx.ui.get().firstUse?.id).toBe('video');
  });

  it('is per feature: each of the sixteen starts its own guide, from its own state', () => {
    const entries: [GuideId, Partial<UiState>][] = [
      ['physics', { workspace: 'physics' }],
      ['video', { workspace: 'video' }],
      ['animation', { workspace: 'animation' }],
      ['queue', { workspace: 'queue' }],
      ['render-window', { workspace: 'render', renderWindow: { kind: 'NEW' } }],
      ['node-editor', { workspace: 'render', materialEditor: { material: 'm1' } }],
      ['lens-editor', { workspace: 'render', lensEditor: { camera: 'c1' } }],
      ['variants', { workspace: 'render', sceneTab: 'variants' }],
      ['light-placement', { workspace: 'render', tuneOpen: true }],
      ['ambient', { workspace: 'render', effectGallery: true }],
      ['presentation', { presenting: { turntable: false, variant: null, studio: null, fullscreen: false } }],
      ['texture-drag', { workspace: 'render', textureTool: { material: 'm1', slot: 'color' } }],
      ['camera-walk', { workspace: 'render', walkTool: { points: [] } }],
      // N4: the library's section unfolded in the Animation workspace (whose own guide was seen).
      ['camera-moves', { workspace: 'animation', guidesSeen: ['animation'], sections: { 'camera-moves': false } }],
      // Y10 and E7c: the UV editor's window, and the brush mode.
      ['uv-editor', { workspace: 'render', uvEditor: { part: 'p1', set: 0 } }],
      ['brush', { workspace: 'render', brushTool: { part: 'p1', layer: null, mode: 'paint', radiusPx: 36, hardness: 0.5, strength: 0.6, symmetry: 'none', pressureSize: true, pressureStrength: true, orientation: 'surface' } }],
    ];
    expect(entries.map((e) => e[0])).toEqual(IDS);
    for (const [id, patch] of entries) {
      const { ctx } = make();
      installFirstUseGuides(ctx, USER);
      ctx.ui.set(patch);
      expect(ctx.ui.get().firstUse?.id, id).toBe(id);
      expect(ctx.ui.get().guidesSeen, id).toEqual([...(patch.guidesSeen ?? []), id]);
    }
  });

  it('Place by reflection starts the light placement guide too', () => {
    const { ctx } = make();
    installFirstUseGuides(ctx, USER);
    ctx.ui.set({ pickMode: { kind: 'reflect', light: 'l1' } });
    expect(ctx.ui.get().firstUse?.id).toBe('light-placement');
  });

  it('a feature already on screen when the application opens explains itself, except the ones that are remembered open', () => {
    const open = make({ ui: { workspace: 'queue' } });
    installFirstUseGuides(open.ctx, USER);
    expect(open.ctx.ui.get().firstUse?.id).toBe('queue');
    // Tune lights is remembered open between sessions: it is not a first use.
    const remembered = make({ ui: { tuneOpen: true } });
    installFirstUseGuides(remembered.ctx, USER);
    expect(remembered.ctx.ui.get().firstUse).toBeNull();
    // Closed and opened again, it is.
    remembered.ctx.ui.set({ tuneOpen: false });
    remembered.ctx.ui.set({ tuneOpen: true });
    expect(remembered.ctx.ui.get().firstUse?.id).toBe('light-placement');
  });

  it('waits its turn: not while the guided tour or another guide is on, and then it is not counted as seen', () => {
    const tour = make({ ui: { tour: { step: 0, how: 'menu' } } });
    installFirstUseGuides(tour.ctx, USER);
    tour.ctx.ui.set({ workspace: 'physics' });
    expect(tour.ctx.ui.get().firstUse).toBeNull();
    expect(tour.ctx.ui.get().guidesSeen).toEqual([]);

    const { ctx } = make();
    installFirstUseGuides(ctx, USER);
    ctx.ui.set({ workspace: 'physics' });
    ctx.ui.set({ renderWindow: { kind: 'NEW' } });
    expect(ctx.ui.get().firstUse?.id).toBe('physics');
    expect(ctx.ui.get().guidesSeen).toEqual(['physics']);
  });

  it('does not start a second guide while one is running, and the tour cannot start one either', () => {
    const { ctx } = make();
    expect(startGuide(ctx, 'video', 'menu')).toBe(true);
    expect(startGuide(ctx, 'queue', 'menu')).toBe(false);
    expect(ctx.ui.get().firstUse?.id).toBe('video');
    expect(startGuide(make({ ui: { tour: { step: 0, how: 'menu' } } }).ctx, 'video', 'menu')).toBe(false);
    expect(startGuide(ctx, 'nope' as GuideId, 'menu')).toBe(false);
  });
});

// ------------------------------------------------------------------ Don't show guides again

describe('Don’t show guides again', () => {
  it('ends the guide on screen, is remembered, and keeps every other feature quiet', () => {
    const { ctx, saved } = make();
    installFirstUseGuides(ctx, USER);
    ctx.ui.set({ workspace: 'physics' });
    guidesNever(ctx);
    expect(ctx.ui.get().firstUse).toBeNull();
    expect(ctx.ui.get().guidesOff).toBe(true);
    expect(saved.some((p) => p.guidesOff === true)).toBe(true);
    ctx.ui.set({ workspace: 'video' });
    expect(ctx.ui.get().firstUse).toBeNull();
    expect(ctx.ui.get().guidesSeen).toEqual(['physics']);
  });

  it('is undone by resetting: the guides come back', () => {
    const { ctx } = make();
    installFirstUseGuides(ctx, USER);
    ctx.ui.set({ workspace: 'physics' });
    guidesNever(ctx);
    resetGuides(ctx);
    ctx.ui.set({ workspace: 'render' });
    ctx.ui.set({ workspace: 'physics' });
    expect(ctx.ui.get().firstUse?.id).toBe('physics');
  });
});

// ------------------------------------------------------------------ moving

describe('moving', () => {
  it('Next goes on and the last Next ends; Back goes back and stops at the first; the step is clamped', () => {
    const { ctx } = make();
    const g = guideById('video')!;
    startGuide(ctx, 'video', 'first');
    guideBack(ctx);
    expect(ctx.ui.get().firstUse?.step).toBe(0);
    for (let i = 1; i < g.steps.length; i++) {
      guideNext(ctx);
      expect(ctx.ui.get().firstUse?.step).toBe(i);
    }
    guideBack(ctx);
    expect(ctx.ui.get().firstUse?.step).toBe(g.steps.length - 2);
    goToGuideStep(ctx, 99);
    expect(ctx.ui.get().firstUse?.step).toBe(g.steps.length - 1);
    goToGuideStep(ctx, -4);
    expect(ctx.ui.get().firstUse?.step).toBe(0);
    goToGuideStep(ctx, g.steps.length - 1);
    guideNext(ctx);
    expect(ctx.ui.get().firstUse).toBeNull();
  });

  it('Skip and Escape end it and count as seen', () => {
    const { ctx } = make();
    startGuide(ctx, 'queue', 'first');
    endGuide(ctx);
    expect(ctx.ui.get().firstUse).toBeNull();
    expect(guideDue(ctx.ui.get(), 'queue')).toBe(false);
    expect(guideKeyAction({ key: 'Escape', ctrlKey: false, metaKey: false, altKey: false, shiftKey: false })).toBe('end');
  });

  it('the keys are the arrows, the pages and Escape, and nothing with a modifier', () => {
    const k = (key: string, mod: Partial<KeyboardEvent> = {}) => guideKeyAction({ key, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...mod });
    expect(k('ArrowRight')).toBe('next');
    expect(k('PageDown')).toBe('next');
    expect(k('ArrowLeft')).toBe('back');
    expect(k('PageUp')).toBe('back');
    expect(k('Escape')).toBe('end');
    expect(k('a')).toBeNull();
    expect(k('ArrowRight', { ctrlKey: true })).toBeNull();
  });

  it('opens the side panel a step needs and folds it again at the end', () => {
    const { ctx } = make({ ui: { leftCollapsed: true, rightCollapsed: true } });
    startGuide(ctx, 'variants', 'menu');
    expect(ctx.ui.get().leftCollapsed).toBe(false);
    expect(ctx.ui.get().rightCollapsed).toBe(true);
    endGuide(ctx);
    expect(ctx.ui.get().leftCollapsed).toBe(true);
    expect(ctx.ui.get().rightCollapsed).toBe(true);
  });

  it('leaves the panels as they are when they were open', () => {
    const { ctx } = make({ ui: { leftCollapsed: false, rightCollapsed: false } });
    startGuide(ctx, 'variants', 'menu');
    endGuide(ctx);
    expect(ctx.ui.get().leftCollapsed).toBe(false);
    expect(ctx.ui.get().rightCollapsed).toBe(false);
  });
});

// ------------------------------------------------------------------ replaying

describe('replaying from Help', () => {
  it('puts the feature on screen and runs its guide, seen or not, with the guides off or on', () => {
    const { ctx } = make({ layout: { ...defaultLayout(), guidesSeen: ['physics'], guidesOff: true } });
    expect(replayGuide(ctx, 'physics')).toBe(true);
    expect(ctx.ui.get().workspace).toBe('physics');
    expect(ctx.ui.get().firstUse).toEqual({ id: 'physics', step: 0, how: 'menu' });
    endGuide(ctx);
    expect(ctx.ui.get().guidesOff).toBe(true);
  });

  it('one guide at a time: a replay while another runs does nothing', () => {
    const { ctx } = make();
    startGuide(ctx, 'video', 'menu');
    expect(replayGuide(ctx, 'physics')).toBe(false);
    expect(ctx.ui.get().firstUse?.id).toBe('video');
  });

  it('a feature that cannot be opened (no material to edit) says so and starts nothing', () => {
    const { ctx } = make();
    expect(replayGuide(ctx, 'node-editor')).toBe(false);
    expect(ctx.ui.get().firstUse).toBeNull();
    expect(ctx.ui.get().toasts.length).toBeGreaterThan(0);
    expect(replayGuide(ctx, 'lens-editor')).toBe(false);
  });

  it('opening a feature whose guide was not seen starts it once, not twice', () => {
    const { ctx } = make();
    installFirstUseGuides(ctx, USER);
    expect(replayGuide(ctx, 'video')).toBe(true);
    expect(ctx.ui.get().firstUse).toEqual({ id: 'video', step: 0, how: 'first' });
  });
});
