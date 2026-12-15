// First-use guides (owner's request, 2026-12-12; UI.md §4.8): the first time a person enters a feature, a short guide
// says what its controls do and the usual flow, in 3 to 6 steps, with the look and the card placement of the guided
// tour (ui/tour.ts, panels/tour.ts). The tour walks the whole application once; a guide belongs to one feature
// (a workspace, a window, a tab) and appears when that feature is first on screen.
//
// This file is the guides without the pictures: the guides and their steps as data (which controls each one points
// at, by `data-guide` anchor), the rules for starting by itself, and the commands that run one (start, next, back,
// end, replay, reset). The overlay that draws it is panels/first-use.ts. Which guides were seen is remembered with the
// interface's other state (`guidesSeen`, `guidesOff`: the settings document's layout), per feature and not per project.
//
// A guide starts by itself when its feature goes from off screen to on screen, once per feature, unless the person
// chose "Don't show guides again", the guided tour is running or another guide is. `?tour=0` suppresses all of them,
// and so does automation (`navigator.webdriver`) unless the address says `?tour=auto`, as with the tour.

import * as graph from './graph-commands';
import * as lens from './lens-edit-commands';
import { dyn } from './names';
import { enterPresentation } from './presentation';
import { startPlacingTexture } from './texture-commands';
import { startTracingWalk } from './walk-commands';
import { openUvEditor, startBrush } from './paint-commands';
import type { Ctx } from './reactive';
import { t, type StringKey } from './strings';
import type { SceneTab, UiState, Workspace } from './ui-state';

export type GuideId = 'physics' | 'video' | 'animation' | 'queue' | 'render-window' | 'node-editor' | 'lens-editor' | 'variants' | 'light-placement' | 'ambient' | 'presentation' | 'texture-drag' | 'camera-walk' | 'camera-moves' | 'uv-editor' | 'brush';

export interface GuideStep {
  /** Stable; the step's words are `fug.<guide>.<step>.title` and `.text`. */
  id: string;
  /** `data-guide` anchors: the first one that is on screen is highlighted. None: a card in the middle of the screen. */
  targets: readonly string[];
  /** A side panel the step needs open (a narrow window keeps them folded); it is folded again when the guide ends. */
  panel?: 'left' | 'right';
  /**
   * When none of the targets is on screen (a folded section, a smaller layout, a control that exists only in some
   * states): `center` (the default) shows the card in the middle of the screen, `skip` goes on to the next step.
   */
  onMissing?: 'center' | 'skip';
}

export interface Guide {
  id: GuideId;
  /** Whether the feature is on screen now. A guide starts when this turns true. */
  active: (u: UiState) => boolean;
  /** Whether it also starts when the application opens with the feature already on screen (a workspace, a tab, a window). */
  atStart: boolean;
  /** Puts the feature on screen (replaying from Help); false when it cannot be (it says why). */
  open: (ctx: Ctx) => boolean;
  steps: readonly GuideStep[];
}

const WORKSPACE = (w: Workspace) => (u: UiState) => u.workspace === w;

function openWorkspace(w: Workspace) {
  return (ctx: Ctx): boolean => {
    ctx.ui.set({ workspace: w });
    return true;
  };
}

function openSceneTab(tab: SceneTab) {
  return (ctx: Ctx): boolean => {
    ctx.ui.set({ workspace: 'render', sceneTab: tab, leftCollapsed: false });
    return true;
  };
}

/** The guides, in the order Help lists them. Adding one is adding a row here and its strings (`fug.<id>.<step>.title/.text`, `fug.name.<id>`). */
export const GUIDES: readonly Guide[] = [
  {
    id: 'physics',
    active: WORKSPACE('physics'),
    atStart: true,
    open: openWorkspace('physics'),
    steps: [
      { id: 'transport', targets: ['phys-transport'] },
      { id: 'status', targets: ['phys-status'] },
      { id: 'panel', targets: ['inspector'], panel: 'right' },
      { id: 'actions', targets: ['phys-actions'] },
      { id: 'table', targets: ['phys-table'] },
      { id: 'recording', targets: ['phys-recording'] },
    ],
  },
  {
    id: 'video',
    active: WORKSPACE('video'),
    atStart: true,
    open: openWorkspace('video'),
    steps: [
      { id: 'footage', targets: ['video-footage'] },
      { id: 'monitor', targets: ['video-monitor'] },
      { id: 'track', targets: ['video-track'] },
      { id: 'inspector', targets: ['video-inspector'] },
      { id: 'export', targets: ['video-export'] },
    ],
  },
  {
    id: 'animation',
    active: WORKSPACE('animation'),
    atStart: true,
    open: openWorkspace('animation'),
    steps: [
      { id: 'transport', targets: ['anim-head'] },
      { id: 'animate', targets: ['anim-animate'] },
      { id: 'timeline', targets: ['anim-rows'] },
      { id: 'quick', targets: ['animator'], panel: 'right' },
      { id: 'results', targets: ['project-results'] },
    ],
  },
  {
    id: 'queue',
    active: WORKSPACE('queue'),
    atStart: true,
    open: openWorkspace('queue'),
    steps: [
      { id: 'start', targets: ['queue-start'] },
      { id: 'jobs', targets: ['queue-list'] },
      { id: 'history', targets: ['history'] },
    ],
  },
  {
    id: 'render-window',
    active: (u) => u.renderWindow !== null,
    atStart: true,
    open: (ctx) => {
      if (!ctx.ui.get().renderWindow) ctx.ui.set({ renderWindow: { kind: 'NEW' }, paletteOpen: false });
      return true;
    },
    steps: [
      { id: 'mode', targets: ['rw-mode'] },
      { id: 'output', targets: ['section-rw.output'] },
      { id: 'size', targets: ['section-rw.size'] },
      { id: 'quality', targets: ['section-rw.quality'] },
      { id: 'actions', targets: ['rw-actions'] },
    ],
  },
  {
    id: 'node-editor',
    active: (u) => u.materialEditor !== null,
    atStart: true,
    open: (ctx) => ctx.ui.get().materialEditor !== null || graph.openMaterialEditor(ctx),
    steps: [
      { id: 'mode', targets: ['ge-mode'] },
      { id: 'canvas', targets: ['ge-canvas'] },
      { id: 'add', targets: ['ge-add'] },
      { id: 'preview', targets: ['ge-side'] },
    ],
  },
  {
    id: 'lens-editor',
    active: (u) => u.lensEditor !== null,
    atStart: true,
    open: (ctx) => ctx.ui.get().lensEditor !== null || lens.openLensEditor(ctx, ctx.store.get().camera.active),
    steps: [
      { id: 'section', targets: ['le-section'] },
      { id: 'list', targets: ['le-list'] },
      { id: 'tools', targets: ['le-tools'] },
      { id: 'numbers', targets: ['le-side'] },
      { id: 'apply', targets: ['le-apply'] },
    ],
  },
  {
    id: 'variants',
    active: (u) => u.workspace === 'render' && u.sceneTab === 'variants',
    atStart: true,
    open: openSceneTab('variants'),
    steps: [
      { id: 'save', targets: ['variants-save'], panel: 'left' },
      { id: 'list', targets: ['variants-list'], panel: 'left' },
      { id: 'render', targets: ['variants-note'], panel: 'left' },
    ],
  },
  {
    id: 'light-placement',
    // Tune lights opened, or Place by reflection pressed: not at the start (the section is remembered open).
    active: (u) => u.tuneOpen || u.pickMode?.kind === 'reflect',
    atStart: false,
    open: (ctx) => {
      ctx.ui.set({ workspace: 'render', rightCollapsed: false, tuneOpen: true });
      return true;
    },
    steps: [
      { id: 'tune', targets: ['tune-lights'], panel: 'right' },
      { id: 'place', targets: ['place-reflect', 'light-place-reflect'], panel: 'right', onMissing: 'skip' },
      { id: 'click', targets: [] },
      { id: 'reset', targets: ['reset-lights'], panel: 'right', onMissing: 'skip' },
    ],
  },
  {
    id: 'ambient',
    // The gallery of effects opened (the "Add" of the Ambient section): not at the start, it is not remembered.
    active: (u) => u.effectGallery,
    atStart: false,
    open: (ctx) => {
      ctx.ui.set({ workspace: 'render', rightCollapsed: false, effectGallery: true });
      return true;
    },
    steps: [
      { id: 'gallery', targets: ['ambient-gallery', 'ambient-add'], panel: 'right' },
      { id: 'list', targets: ['ambient-list'], panel: 'right' },
      { id: 'knobs', targets: ['ambient-knobs'], panel: 'right', onMissing: 'skip' },
      { id: 'advanced', targets: ['section-ambient-advanced', 'ambient-editor'], panel: 'right', onMissing: 'skip' },
    ],
  },
  {
    id: 'presentation',
    // The presentation mode (Y3) on screen: it starts the first time it is entered, not at the start (it is never on screen then).
    active: (u) => u.presenting !== null,
    atStart: false,
    open: (ctx) => enterPresentation(ctx),
    steps: [
      { id: 'turn', targets: ['present-nav'] },
      { id: 'strips', targets: ['present-strips'], onMissing: 'skip' },
      { id: 'exit', targets: ['present-exit'] },
    ],
  },
  {
    id: 'texture-drag',
    // Placing a texture by dragging (Y8) on: the first time the mode is entered, never at the start (it is off then).
    active: (u) => u.textureTool !== null,
    atStart: false,
    open: (ctx) => ctx.ui.get().textureTool !== null || startPlacingTexture(ctx),
    steps: [
      { id: 'drag', targets: ['texture-chip'] },
      { id: 'scale', targets: ['texture-chip'] },
      { id: 'leave', targets: ['texture-chip'] },
    ],
  },
  {
    id: 'camera-walk',
    // Tracing a camera walk (N3) on: the first time the tool is entered, never at the start (it is off then).
    active: (u) => u.walkTool !== null,
    atStart: false,
    open: (ctx) => ctx.ui.get().walkTool !== null || startTracingWalk(ctx),
    steps: [
      { id: 'points', targets: ['walk-chip'] },
      { id: 'finish', targets: ['walk-chip'] },
      { id: 'edit', targets: ['walk-chip'] },
    ],
  },
  {
    id: 'camera-moves',
    // The camera moves library (N4) opened in the animator: the first time its section is unfolded, never at the start (it is folded then).
    active: (u) => u.workspace === 'animation' && u.sections['camera-moves'] === false,
    atStart: false,
    open: (ctx) => {
      ctx.ui.set({ workspace: 'animation', rightCollapsed: false, sections: { ...ctx.ui.get().sections, 'camera-moves': false } });
      return true;
    },
    steps: [
      { id: 'grid', targets: ['moves-grid'], panel: 'right' },
      { id: 'params', targets: ['moves-params'], panel: 'right' },
      { id: 'handheld', targets: ['moves-handheld'], panel: 'right' },
      { id: 'edit', targets: ['anim-rows'] },
    ],
  },
  {
    id: 'uv-editor',
    // The UV editor (Y10) open: the first time its window is opened, never at the start (it is closed then).
    active: (u) => u.uvEditor !== null,
    atStart: false,
    open: (ctx) => ctx.ui.get().uvEditor !== null || openUvEditor(ctx),
    steps: [
      { id: 'canvas', targets: ['uv-canvas'] },
      { id: 'tools', targets: ['uv-tools', 'uv-edges'] },
      { id: 'unwrap', targets: ['uv-unwrap'] },
      { id: 'fix', targets: ['uv-fix', 'uv-display'] },
      { id: 'export', targets: ['uv-export'] },
    ],
  },
  {
    id: 'brush',
    // The brush mode (E7c) on: the first time it is entered, never at the start (it is off then).
    active: (u) => u.brushTool !== null,
    atStart: false,
    open: (ctx) => ctx.ui.get().brushTool !== null || startBrush(ctx),
    steps: [
      { id: 'bar', targets: ['brush-bar'] },
      { id: 'layers', targets: ['brush-layers'] },
      { id: 'controls', targets: ['brush-controls'] },
      { id: 'paint', targets: ['brush-paint'] },
    ],
  },
];

export function guideById(id: string): Guide | undefined {
  return GUIDES.find((g) => g.id === id);
}

// ------------------------------------------------------------------ words

/** The key of a string of a guide or of one of its steps. */
export function guideKey(guide: GuideId, step: string, part: 'title' | 'text'): StringKey {
  return dyn(`fug.${guide}.${step}.${part}`);
}

export function guideName(id: GuideId): string {
  return t(dyn(`fug.name.${id}`));
}

/** The words of a step in the interface language. */
export function guideStepWords(guide: Guide, step: GuideStep): { title: string; text: string } {
  return { title: t(guideKey(guide.id, step.id, 'title')), text: t(guideKey(guide.id, step.id, 'text')) };
}

// ------------------------------------------------------------------ starting

export interface GuideStartOptions {
  /** The page is driven by automation (`navigator.webdriver`). */
  automated: boolean;
  /** `?tour=`: `0` never; `auto` as a person's first start would (automation included). */
  param?: 'auto' | '0' | '1' | null;
}

/** Whether the guides may start by themselves at all: `?tour=0` never, and automation never unless `?tour=auto`. */
export function guidesMayStart(o: GuideStartOptions): boolean {
  if (o.param === '0') return false;
  if (o.automated) return o.param === 'auto';
  return true;
}

/** Whether `id` starts by itself now: the person has not turned the guides off nor seen this one, and nothing is on top. */
export function guideDue(u: Pick<UiState, 'guidesSeen' | 'guidesOff' | 'tour' | 'firstUse'>, id: GuideId): boolean {
  return !u.guidesOff && !u.guidesSeen.includes(id) && u.tour === null && u.firstUse === null;
}

/** Which guides' features are on screen. */
function activeSet(u: UiState): Set<GuideId> {
  return new Set(GUIDES.filter((g) => g.active(u)).map((g) => g.id));
}

/**
 * Watches the interface and starts the guide of a feature the first time it comes on screen. Returns what stops it.
 * Features already on screen when this is called (the application opened on a workspace) start theirs too, when the
 * guide says `atStart`; the first one in the guides' order wins when several are.
 */
export function installFirstUseGuides(ctx: Ctx, o: GuideStartOptions): () => void {
  if (!guidesMayStart(o)) return () => undefined;
  const { ui } = ctx;
  const consider = (now: Set<GuideId>, before: Set<GuideId>, atStart: boolean) => {
    for (const g of GUIDES) {
      if (!now.has(g.id) || before.has(g.id)) continue;
      if (atStart && !g.atStart) continue;
      if (guideDue(ui.get(), g.id)) {
        startGuide(ctx, g.id, 'first');
        return;
      }
    }
  };
  consider(activeSet(ui.get()), new Set(), true);
  return ui.subscribe((u, prev) => consider(activeSet(u), activeSet(prev), false));
}

/** What a guide changed in the layout to show its steps, to put back at its end. */
const folded = new WeakMap<object, { left: boolean; right: boolean }>();

/** Starts a guide at its first step; false when one is already running, the guided tour is, or the guide is unknown. */
export function startGuide(ctx: Ctx, id: GuideId, how: 'first' | 'menu'): boolean {
  const g = guideById(id);
  const u = ctx.ui.get();
  if (!g || u.firstUse || u.tour) return false;
  folded.set(ctx.ui, { left: u.leftCollapsed, right: u.rightCollapsed });
  // Seen as soon as it is shown: it does not come back by itself, whatever happens to it.
  const seen = u.guidesSeen.includes(id) ? u.guidesSeen : [...u.guidesSeen, id];
  ctx.ui.set({ firstUse: { id, step: 0, how }, guidesSeen: seen, paletteOpen: false });
  openPanelFor(ctx, g.steps[0]);
  return true;
}

/** Replays a guide from Help: puts its feature on screen and runs it, whether it was seen or the guides are off. */
export function replayGuide(ctx: Ctx, id: GuideId): boolean {
  const g = guideById(id);
  if (!g || ctx.ui.get().firstUse || ctx.ui.get().tour) return false;
  if (!g.open(ctx)) return false;
  // Opening the feature may have started its guide already (it was not seen yet): then there is nothing left to do.
  return ctx.ui.get().firstUse?.id === id || startGuide(ctx, id, 'menu');
}

// ------------------------------------------------------------------ moving

function openPanelFor(ctx: Ctx, step: GuideStep | undefined): void {
  if (!step?.panel) return;
  const u = ctx.ui.get();
  if (step.panel === 'left' && u.leftCollapsed) ctx.ui.set({ leftCollapsed: false });
  if (step.panel === 'right' && u.rightCollapsed) ctx.ui.set({ rightCollapsed: false });
}

/** Shows step `index` (clamped), opening the panel it needs. */
export function goToGuideStep(ctx: Ctx, index: number): void {
  const run = ctx.ui.get().firstUse;
  const g = run ? guideById(run.id) : undefined;
  if (!run || !g) return;
  const step = Math.max(0, Math.min(g.steps.length - 1, index));
  openPanelFor(ctx, g.steps[step]);
  ctx.ui.set({ firstUse: { ...run, step } });
}

/** Next; after the last step the guide ends. */
export function guideNext(ctx: Ctx): void {
  const run = ctx.ui.get().firstUse;
  const g = run ? guideById(run.id) : undefined;
  if (!run || !g) return;
  if (run.step >= g.steps.length - 1) endGuide(ctx);
  else goToGuideStep(ctx, run.step + 1);
}

export function guideBack(ctx: Ctx): void {
  const run = ctx.ui.get().firstUse;
  if (run && run.step > 0) goToGuideStep(ctx, run.step - 1);
}

/** Skip, Done and Escape: the guide closes, the panels it opened fold again, and it counts as seen (it already did). */
export function endGuide(ctx: Ctx): void {
  const run = ctx.ui.get().firstUse;
  if (!run) return;
  const was = folded.get(ctx.ui);
  folded.delete(ctx.ui);
  ctx.ui.set({ firstUse: null, ...(was ? { leftCollapsed: was.left, rightCollapsed: was.right } : {}) });
}

/** "Don't show guides again": ends the one on screen and keeps the others from starting by themselves. */
export function guidesNever(ctx: Ctx): void {
  endGuide(ctx);
  ctx.ui.set({ guidesOff: true });
}

/** Help ▸ Feature guides ▸ Show all guides again: every feature explains itself again the next time it is entered. */
export function resetGuides(ctx: Ctx): void {
  ctx.ui.set({ guidesSeen: [], guidesOff: false });
  ctx.ui.toast(t('fug.resetDone'));
}

/** The keys of a guide: the arrows move, Escape ends it; the same as the tour's. */
export function guideKeyAction(e: Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'>): 'next' | 'back' | 'end' | null {
  if (e.ctrlKey || e.metaKey || e.altKey) return null;
  if (e.key === 'ArrowRight' || e.key === 'PageDown') return 'next';
  if (e.key === 'ArrowLeft' || e.key === 'PageUp') return 'back';
  if (e.key === 'Escape') return 'end';
  return null;
}
