// The brush's panel (E7c): the state the dock follows (entering, changing and leaving the mode, and the brush as the person
// left it), the words of its three steps, its chip and its tips in both languages, and the anchors of its first-use guide.
// Where the dock sits against the canvas, and a finger painting while two fingers move the view, are checked in a browser
// (responsive-layout-browser.test.ts and brush-touch-browser.test.ts).

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { defaultLayout } from '../src/core/settings';
import { createStore } from '../src/core/store';
import type { AppServices } from '../src/ui/ports';
import type { Ctx } from '../src/ui/reactive';
import { GUIDES } from '../src/ui/first-use';
import { brushing, BRUSH_START, setBrush, startBrush, stopBrush, toggleBrush } from '../src/ui/paint-commands';
import { STRINGS, type StringKey } from '../src/ui/strings';
import { createUiStore } from '../src/ui/ui-state';
import { exampleState } from './helpers';

function make(selected = true): Ctx {
  const state = exampleState();
  const part = Object.values(state.scene.nodes).find((n) => n.kind === 'PART' && n.mesh && n.material)!;
  const store = createStore({ ...state, selection: { level: 'PART', ids: selected ? [part.id] : [] } });
  const ui = createUiStore({}, { layout: defaultLayout(), onLayout: () => undefined });
  return { store, ui, services: {} as unknown as AppServices };
}

describe('the brush mode the dock follows', () => {
  it('starts on the selected part with the brush as it was left, and Done / Esc (stopBrush) leaves it', () => {
    const ctx = make();
    expect(brushing(ctx)).toBe(false);
    expect(startBrush(ctx)).toBe(true);
    const tool = ctx.ui.get().brushTool!;
    expect(tool.mode).toBe(BRUSH_START.mode);
    expect(tool.part).toBe(ctx.store.get().selection.ids[0]);
    stopBrush(ctx);
    expect(brushing(ctx)).toBe(false);
    expect(ctx.ui.get().brushTool).toBeNull();
  });

  it('keeps the size, the strength and the mode between visits, and B toggles', () => {
    const ctx = make();
    startBrush(ctx);
    setBrush(ctx, { radiusPx: 91, strength: 0.25, mode: 'erase', symmetry: 'X' });
    expect(ctx.ui.get().brushTool).toMatchObject({ radiusPx: 91, strength: 0.25, mode: 'erase', symmetry: 'X' });
    toggleBrush(ctx);
    expect(ctx.ui.get().brushTool).toBeNull();
    toggleBrush(ctx);
    expect(ctx.ui.get().brushTool).toMatchObject({ radiusPx: 91, strength: 0.25, mode: 'erase', symmetry: 'X' });
    setBrush(ctx, { ...BRUSH_START });
    stopBrush(ctx);
  });

  it('refuses, with its words, when there is no part to paint on', () => {
    const ctx = make(false);
    expect(startBrush(ctx)).toBe(false);
    expect(ctx.ui.get().brushTool).toBeNull();
    expect(ctx.ui.get().toasts.at(-1)?.text).toBe(STRINGS.en['brush.noPart']);
  });
});

describe('the words of the dock', () => {
  const source = readFileSync('src/ui/panels/viewport-brush.ts', 'utf8');
  const named = [...new Set([...source.matchAll(/'(brush\.[a-zA-Z0-9.]+)'/g)].map((m) => m[1]))] as StringKey[];

  it('every string the panel names exists in English and in Spanish, with the same placeholders', () => {
    expect(named.length).toBeGreaterThan(30);
    const holes = (s: string) => (s.match(/\{\w+\}/g) ?? []).sort().join();
    for (const k of named) {
      expect(STRINGS.en, k).toHaveProperty(k);
      expect(STRINGS.es[k].length, k).toBeGreaterThan(0);
      expect(holes(STRINGS.es[k]), k).toBe(holes(STRINGS.en[k]));
    }
  });

  it('has the three steps, the chip and the tips, written for each language and not left in English', () => {
    for (const k of ['brush.step1', 'brush.step2', 'brush.step3', 'brush.chip', 'brush.chipTouch', 'brush.tip.paint', 'brush.tip.mouse', 'brush.tip.touch', 'brush.fold', 'brush.unfold', 'brush.doneTip'] as StringKey[]) {
      expect(named, k).toContain(k);
      expect(STRINGS.es[k], k).not.toBe(STRINGS.en[k]);
    }
    // The chip says where it paints, and what leaves the mode.
    expect(STRINGS.en['brush.chip']).toContain('{part}');
    expect(STRINGS.en['brush.chip']).toContain('Esc');
    // One line: the chip is a banner over the viewport, not a card.
    for (const k of ['brush.chip', 'brush.chipTouch'] as StringKey[]) for (const lang of ['en', 'es'] as const) expect(STRINGS[lang][k].length, `${lang} ${k}`).toBeLessThanOrEqual(80);
    expect(STRINGS.en['brush.tip.touch']).toMatch(/two fingers/);
  });

  it('the first-use guide points at anchors the dock has, and the third step is the painting itself', () => {
    const g = GUIDES.find((x) => x.id === 'brush')!;
    expect(g.steps.map((s) => s.id)).toEqual(['bar', 'layers', 'controls', 'paint']);
    for (const s of g.steps) for (const target of s.targets) expect(source, target).toContain(`'${target}'`);
    for (const part of ['title', 'text']) {
      expect(STRINGS.en[`fug.brush.paint.${part}` as StringKey].length).toBeGreaterThan(0);
      expect(STRINGS.es[`fug.brush.paint.${part}` as StringKey].length).toBeGreaterThan(0);
    }
  });
});
