// The viewport toolbar's position (Settings ▸ Preferences ▸ Viewport and navigation ▸ Toolbar position, Top or Left): the
// setting (factory value, validation, reset, search in both languages, its words), that changing it goes through the
// settings commands and is kept in the settings document, and that the strip's scroll hint knows a column. Where the strip
// and the cards stand in each position is checked in a browser (responsive-layout-browser.test.ts).

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { defaultDoc, defaultLayout, defaultSettings, migrateDoc, resetSetting, searchSettings, settingMeta, validateSettings, validateValue, withSetting, type RowMeta } from '../src/core/settings';
import { loadSettingsDoc, saveSettingsDoc, SETTINGS_STORAGE_KEY, type KeyValue } from '../src/io/prefs';
import { createStore } from '../src/core/store';
import * as cmd from '../src/ui/commands';
import type { AppServices } from '../src/ui/ports';
import type { Ctx } from '../src/ui/reactive';
import { STRINGS, type StringKey } from '../src/ui/strings';
import { createUiStore } from '../src/ui/ui-state';
import { exampleState } from './helpers';

function make(): Ctx {
  const store = createStore(exampleState());
  const ui = createUiStore({}, { layout: defaultLayout(), onLayout: () => undefined });
  return { store, ui, services: {} as unknown as AppServices };
}

describe('the toolbar position setting', () => {
  it('is Top at the factory, a choice of Top and Left, in Preferences with the viewport and navigation', () => {
    expect(defaultSettings()['viewport.toolbar']).toBe('TOP');
    const meta = settingMeta('viewport.toolbar');
    expect(meta.control).toEqual({ kind: 'choice', options: ['TOP', 'LEFT'] });
    expect(meta.section).toBe('preferences');
    expect(meta.block).toBe('viewport');
    // A setting of the person's, not a default for new projects: it never changes with the project.
    expect(meta.newProjects).toBeUndefined();
  });

  it('refuses a value that is not a position and keeps the good ones of a stored document', () => {
    expect(validateValue('viewport.toolbar', 'LEFT')).toBe('LEFT');
    expect(validateValue('viewport.toolbar', 'TOP')).toBe('TOP');
    for (const bad of ['RIGHT', 'left', '', 3, null, undefined, true]) expect(validateValue('viewport.toolbar', bad), String(bad)).toBeNull();
    const s = validateSettings({ 'viewport.toolbar': 'BOTTOM', 'viewport.floorGrid': false });
    expect(s['viewport.toolbar']).toBe('TOP');
    expect(s['viewport.floorGrid']).toBe(false);
    expect(validateSettings({ 'viewport.toolbar': 'LEFT' })['viewport.toolbar']).toBe('LEFT');
  });

  it('changing it goes through the settings, shows in the interface state at once and Reset puts it back', () => {
    const ctx = make();
    expect(ctx.ui.get().settings['viewport.toolbar']).toBe('TOP');
    const seen: string[] = [];
    ctx.ui.subscribe((u) => seen.push(u.settings['viewport.toolbar']));
    cmd.setSetting(ctx, 'viewport.toolbar', 'LEFT');
    expect(ctx.ui.get().settings['viewport.toolbar']).toBe('LEFT');
    expect(seen.at(-1)).toBe('LEFT');
    // Not a project change: nothing to undo, the project is not marked as edited.
    expect(ctx.store.get().meta.dirty).toBe(exampleState().meta.dirty);
    cmd.setSetting(ctx, 'viewport.toolbar', 'LEFT');
    cmd.resetOneSetting(ctx, 'viewport.toolbar');
    expect(ctx.ui.get().settings['viewport.toolbar']).toBe('TOP');
    expect(resetSetting(withSetting(defaultSettings(), 'viewport.toolbar', 'LEFT'), 'viewport.toolbar')['viewport.toolbar']).toBe('TOP');
  });

  it('is kept with the other interface settings, and a document from before it reads as Top', () => {
    const store = new Map<string, string>();
    const kv: KeyValue = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => void store.set(k, v), removeItem: (k) => void store.delete(k) } as KeyValue;
    const doc = { ...defaultDoc(), settings: withSetting(defaultSettings(), 'viewport.toolbar', 'LEFT') };
    expect(saveSettingsDoc(doc, kv)).toBe(true);
    expect(store.get(SETTINGS_STORAGE_KEY)).toContain('"viewport.toolbar":"LEFT"');
    expect(loadSettingsDoc(kv).doc.settings['viewport.toolbar']).toBe('LEFT');
    // The same document without the key (written by the version before): Top.
    const old = JSON.parse(store.get(SETTINGS_STORAGE_KEY)!);
    delete old.settings['viewport.toolbar'];
    expect(migrateDoc(old).settings['viewport.toolbar']).toBe('TOP');
  });

  it('has its words in English and in Spanish, and is found by search in either language', () => {
    for (const k of ['set.viewport.toolbar', 'set.viewport.toolbar.aux', 'set.viewport.toolbar.TOP', 'set.viewport.toolbar.LEFT'] as StringKey[]) {
      expect(STRINGS.en[k].length, k).toBeGreaterThan(0);
      expect(STRINGS.es[k].length, k).toBeGreaterThan(0);
      expect(STRINGS.es[k], k).not.toBe(STRINGS.en[k]);
    }
    const label = (row: RowMeta, lang: 'en' | 'es') => STRINGS[lang][`set.${row.id}` as StringKey] ?? '';
    const find = (q: string, lang: 'en' | 'es') => searchSettings(q, { lang, label, desktop: false }).map((h) => h.row.id);
    expect(find('toolbar', 'en')[0]).toBe('viewport.toolbar');
    expect(find('barra de herramientas', 'es')[0]).toBe('viewport.toolbar');
    expect(find('toolbar left', 'en')).toContain('viewport.toolbar');
    expect(find('izquierda', 'es')).toContain('viewport.toolbar');
  });
});

describe('the strip that moves', () => {
  it('scrollHint takes the strip as a column when asked, so its fade and its scroll follow the position', () => {
    const dom = readFileSync('src/ui/dom.ts', 'utf8');
    expect(dom).toMatch(/export function scrollHint\(row: HTMLElement, vertical/);
    expect(dom).toContain("row.dataset.axis = 'y'");
    expect(readFileSync('src/ui/components.css', 'utf8')).toContain(".scroll-hint[data-axis='y'][data-more]");
    // The viewport's toolbar passes the position it reads from the setting.
    const overlays = readFileSync('src/ui/panels/viewport-overlays.ts', 'utf8');
    expect(overlays).toContain("scrollHint(bar, () => vp.dataset.toolbar === 'left')");
    expect(overlays).toContain("u.settings['viewport.toolbar']");
  });

  it('the cards and banners take their room from the variables of the overlays, not fixed offsets', () => {
    const css = readFileSync('src/ui/panels.css', 'utf8');
    const left = css.slice(css.indexOf('/* The toolbar on the left'), css.indexOf('/* The chip keeps its size'));
    expect(left).toContain('--ov-col');
    expect(left).not.toMatch(/\bleft: (?:5[4-9]|6\d|7\d)px/);
    expect(css).toContain('--ov-col: 54px');
    expect(css).toContain('--ov-col: 62px');
  });
});
