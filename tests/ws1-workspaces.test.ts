// Phase WS1 without a DOM (the browser walk is tools/workspaces-check.mjs): the workspaces of the top bar as the
// interface state holds them. Which there are and that Render is the one a session starts in; the URL parameter and
// the name it had as a drawer; what opens a workspace by itself (the queue, the physics actions, the palette); the
// guided tour showing its steps in Render and putting the person's workspace back; the height of the Animation dock;
// that the bottom bar's and the theme button's words are gone and the new ones exist in both languages; and that no
// source still speaks of the old drawer state.

import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildExample } from '../src/core/example';
import { createInitialState, createStore } from '../src/core/store';
import * as cmd from '../src/ui/commands';
import type { AppServices } from '../src/ui/ports';
import type { Ctx } from '../src/ui/reactive';
import { ACTIONS } from '../src/ui/shortcuts';
import { STRINGS } from '../src/ui/strings';
import { applyStage, endTour, goToStep, startTour, tourSteps } from '../src/ui/tour';
import { createUiStore, defaultUiState, DOCK_MAX, DOCK_MIN, WORKSPACES, type UiState } from '../src/ui/ui-state';
import { applyUrlParams, readUrlParams } from '../src/ui/url-params';

function make(ui: Partial<UiState> = {}): Ctx {
  const store = createStore(createInitialState());
  store.dispatch({ type: 'scene/addModel', payload: buildExample(cmd.exampleNames()), replace: true });
  return { store, ui: createUiStore(ui), services: { viewport: {} as never } as unknown as AppServices };
}

describe('the workspaces of the top bar', () => {
  it('are Render, Animation, Physics, Video (WS3) and Queue, in that order, and a session starts in Render', () => {
    expect(WORKSPACES).toEqual(['render', 'animation', 'physics', 'video', 'queue']);
    expect(defaultUiState().workspace).toBe('render');
    const h = defaultUiState().dockHeight;
    expect(h).toBeGreaterThanOrEqual(DOCK_MIN);
    expect(h).toBeLessThanOrEqual(DOCK_MAX);
  });

  it('every workspace has its name and its tooltip in both languages', () => {
    for (const w of WORKSPACES) {
      for (const key of [`workspace.${w}`, `workspace.${w}.tip`]) {
        for (const lang of ['en', 'es'] as const) expect(((STRINGS[lang] as Record<string, string>)[key] ?? '').length, `${lang} ${key}`).toBeGreaterThan(0);
      }
    }
  });

  it('the bottom bar and the header theme button left no words behind', () => {
    const keys = Object.keys(STRINGS.en);
    for (const gone of ['theme.toggle', 'render.drawerClose', 'render.barLabel', 'render.animation', 'render.queue', 'render.physics', 'render.physicsTip']) expect(keys, gone).not.toContain(gone);
    // The theme is still chosen in the app menu and in Settings.
    for (const kept of ['theme.dark', 'theme.light', 'theme.system', 'menu.theme']) expect(keys, kept).toContain(kept);
  });
});

describe('what puts a workspace on screen', () => {
  it('the URL: workspace=, and drawer= as it was called before', () => {
    expect(readUrlParams('?workspace=physics').workspace).toBe('physics');
    expect(readUrlParams('?drawer=queue').workspace).toBe('queue');
    expect(readUrlParams('?workspace=render').workspace).toBe('render');
    // The newer name wins; an unknown one is dropped.
    expect(readUrlParams('?workspace=animation&drawer=queue').workspace).toBe('animation');
    expect(readUrlParams('?workspace=timeline').workspace).toBeUndefined();
    const ctx = make();
    applyUrlParams(ctx, readUrlParams('?drawer=animation'));
    expect(ctx.ui.get().workspace).toBe('animation');
  });

  it('Open the queue, the Physics and Animation actions, and back to Render', () => {
    const ctx = make();
    const run = (id: string) => void ACTIONS.find((a) => a.id === id)!.run(ctx);
    run('openQueue');
    expect(ctx.ui.get().workspace).toBe('queue');
    run('physics');
    expect(ctx.ui.get().workspace).toBe('physics');
    run('animation');
    expect(ctx.ui.get().workspace).toBe('animation');
    run('workspaceRender');
    expect(ctx.ui.get().workspace).toBe('render');
  });

  it('the wizard of a new animation opens in the Animation workspace', async () => {
    const anim = await import('../src/ui/anim-commands');
    const ctx = make();
    anim.openWizard(ctx);
    expect(ctx.ui.get().workspace).toBe('animation');
    expect(ctx.ui.get().wizard).not.toBeNull();
  });
});

describe('the guided tour and the workspaces', () => {
  it('shows its steps in Render whatever the workspace was, the results in Queue, and puts the workspace back', () => {
    const ctx = make({ workspace: 'physics' });
    startTour(ctx, 'menu');
    const at = (id: string) => tourSteps(ctx).findIndex((s) => s.id === id);
    // The side panels and the viewport are Render's: a step that rings them is shown there. Mutation checked: with
    // the stage falling back to the workspace the tour began in, the parts step stays in Physics.
    goToStep(ctx, at('parts'));
    expect(ctx.ui.get().workspace).toBe('render');
    goToStep(ctx, at('results'));
    expect(ctx.ui.get().workspace).toBe('queue');
    goToStep(ctx, at('render'));
    expect(ctx.ui.get().workspace).toBe('render');
    applyStage(ctx, { workspace: 'animation' });
    expect(ctx.ui.get().workspace).toBe('animation');
    endTour(ctx);
    expect(ctx.ui.get().workspace).toBe('physics');
  });
});

describe('nothing still speaks of the drawer state', () => {
  it('no source sets or reads ui.drawer, and the bottom bar is gone', () => {
    const files = ['src/ui', 'src/ui/panels', 'src/ui/components'].flatMap((dir) => readdirSync(dir).filter((name) => /\.(ts|css)$/.test(name)).map((name) => join(dir, name)));
    expect(files.length).toBeGreaterThan(80);
    const bad: string[] = [];
    for (const f of files) {
      const text = readFileSync(f, 'utf8');
      if (/\bdrawer: (null|'(animation|physics|queue)')/.test(text) || /\bu\.drawer\b|\.get\(\)\.drawer\b/.test(text)) bad.push(`${f}: drawer state`);
      if (/\.bar-wrap\b|\.drawer-btn\b|--bar-h\b|--drawer-h\b/.test(text)) bad.push(`${f}: the bottom bar's styles`);
      if (/toggleTheme\b/.test(text)) bad.push(`${f}: the theme button's command`);
    }
    expect(bad).toEqual([]);
    expect(readdirSync('src/ui/panels')).not.toContain('renderbar.ts');
  });
});
