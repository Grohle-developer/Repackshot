// Phase U8, part 3 — changing shortcuts (Settings ▸ Keyboard shortcuts): each action's shortcut can be
// reassigned by pressing a new combination, a combination another action already has is offered to swap, an
// action's alternate is refused, every change is kept in the settings document (and survives what the
// document survives: validation, migration), and the keyboard, the tooltips and the palette follow the map.

import { describe, expect, it } from 'vitest';
import { parseShortcutSpec, sameShortcut, validShortcutSpec } from '../src/core/shortcut-spec';
import { defaultSettings, isFactory, migrateDoc, validateValue, withSetting, type Settings } from '../src/core/settings';
import { actionById, actionMatches, effectiveSpec, kbdFor, remapConflict, setShortcutMap, specFromEvent, swappedRemap, withRemap } from '../src/ui/shortcuts';

/** A key press as the handlers read it. */
const press = (over: Partial<{ key: string; code: string; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean; altKey: boolean }> = {}) => ({
  key: '',
  code: '',
  ctrlKey: false,
  metaKey: false,
  shiftKey: false,
  altKey: false,
  ...over,
});

describe('a shortcut as the application writes it (core/shortcut-spec.ts)', () => {
  it('accepts the combinations the application uses, and writes them one way', () => {
    expect(validShortcutSpec('mod+k')).toBe('mod+k');
    expect(validShortcutSpec('MOD+K')).toBe('mod+k');
    expect(validShortcutSpec('shift+mod+z')).toBe('mod+shift+z');
    expect(validShortcutSpec('alt+h')).toBe('alt+h');
    expect(validShortcutSpec('mod+,')).toBe('mod+,');
    expect(validShortcutSpec('mod+shift+enter')).toBe('mod+shift+enter');
    expect(validShortcutSpec('d')).toBe('d');
    expect(validShortcutSpec('4')).toBe('4');
    expect(validShortcutSpec('escape')).toBe('escape');
  });

  it('refuses what is not one', () => {
    for (const bad of ['ctrl+k', 'mod+k+enter', 'mod+shift+shift+k', 'mod++', 'f5', 'arrowleft', 'mod+space', '', 3, null]) expect(validShortcutSpec(bad), String(bad)).toBeNull();
  });

  it('says what a spec holds, and whether two say the same', () => {
    expect(parseShortcutSpec('mod+shift+z')).toEqual({ mod: true, alt: false, shift: true, key: 'z' });
    expect(sameShortcut('mod+shift+z', 'shift+mod+z')).toBe(true);
    expect(sameShortcut('mod+shift+z', 'mod+z')).toBe(false);
    expect(sameShortcut('mod+z', 'z')).toBe(false);
  });
});

describe('what a key press is, as a spec (ui/shortcuts.ts)', () => {
  it('names the combination the person pressed', () => {
    expect(specFromEvent(press({ key: 'k', code: 'KeyK', ctrlKey: true }))).toBe('mod+k');
    expect(specFromEvent(press({ key: 'K', code: 'KeyK', ctrlKey: true, shiftKey: true }))).toBe('mod+shift+k');
    expect(specFromEvent(press({ key: 'h', code: 'KeyH', altKey: true }))).toBe('alt+h');
    expect(specFromEvent(press({ key: 'µ', code: 'KeyM', altKey: true, metaKey: true }))).toBe('mod+alt+m');
    expect(specFromEvent(press({ key: '4', code: 'Digit4' }))).toBe('4');
    expect(specFromEvent(press({ key: ',', ctrlKey: true }))).toBe('mod+,');
    expect(specFromEvent(press({ key: 'Enter' }))).toBe('enter');
    expect(specFromEvent(press({ key: 'Backspace' }))).toBe('backspace');
  });

  it('names nothing that is not a combination to assign', () => {
    // A lone modifier waits for the key; a dead key types a character.
    for (const key of ['Shift', 'Control', 'Alt', 'Dead']) expect(specFromEvent(press({ key })), key).toBeNull();
    // The page owns these whatever the action list says: find, close, reload.
    expect(specFromEvent(press({ key: 'f', code: 'KeyF', ctrlKey: true }))).toBeNull();
    expect(specFromEvent(press({ key: 'w', code: 'KeyW', ctrlKey: true }))).toBeNull();
    expect(specFromEvent(press({ key: 'F5' }))).toBeNull();
    expect(specFromEvent(press({ key: 'ArrowLeft' }))).toBeNull();
    expect(specFromEvent(press({ key: '§', code: '' }))).toBeNull();
  });
});

describe('conflicts and swaps (ui/shortcuts.ts)', () => {
  const map = { undo: 'mod+alt+z' };

  it('a free combination has no conflict; a taken one names its action', () => {
    expect(remapConflict('undo', 'mod+alt+u', {})).toBeNull();
    // Ctrl/⌘ ⇧ Z is Redo's primary.
    const redo = remapConflict('undo', 'mod+shift+z', {})!;
    expect(redo.other.id).toBe('redo');
    expect(redo.viaAlternate).toBe(false);
    // Ctrl/⌘ Y is Redo's alternate: it stays with Redo whatever moves.
    const alt = remapConflict('undo', 'mod+y', {})!;
    expect(alt.other.id).toBe('redo');
    expect(alt.viaAlternate).toBe(true);
    // The person's own remap counts too.
    expect(remapConflict('redo', 'mod+alt+z', map)!.other.id).toBe('undo');
  });

  it('keeps a change, and drops what is not one (the factory shortcut is not a change)', () => {
    expect(withRemap({}, 'undo', 'mod+alt+z')).toEqual(map);
    expect(withRemap(map, 'undo', 'mod+z')).toEqual({});
    expect(withRemap({}, 'redo', 'mod+shift+z')).toEqual({});
  });

  it('swaps the shortcuts of two actions, each taking the other’s primary', () => {
    const swapped = swappedRemap({}, 'undo', 'redo')!;
    expect(swapped).toEqual({ undo: 'mod+shift+z', redo: 'mod+z' });
    // A remap on one side moves with it: undo (remapped) trades places with redo (factory).
    const mine = swappedRemap(map, 'undo', 'redo')!;
    expect(mine).toEqual({ undo: 'mod+shift+z', redo: 'mod+alt+z' });
    expect(swappedRemap({}, 'undo', 'no-such-action')).toBeNull();
  });
});

describe('the keyboard follows the map (ui/shortcuts.ts)', () => {
  it('an action runs its remapped shortcut, and no longer its factory one', () => {
    const undo = actionById('undo')!;
    try {
      setShortcutMap({ undo: 'mod+alt+u' });
      expect(actionMatches(undo, press({ key: 'u', code: 'KeyU', ctrlKey: true, altKey: true }))).toBe(true);
      expect(actionMatches(undo, press({ key: 'z', code: 'KeyZ', ctrlKey: true }))).toBe(false);
      // What shows in tooltips and the palette is the shortcut in force.
      expect(kbdFor('undo')).toContain('U');
    } finally {
      setShortcutMap({});
    }
    expect(actionMatches(undo, press({ key: 'z', code: 'KeyZ', ctrlKey: true }))).toBe(true);
    expect(kbdFor('undo')).toContain('Z');
  });

  it('an action without a remap keeps its factory shortcut, alternates included', () => {
    const redo = actionById('redo')!;
    expect(effectiveSpec(redo, {})).toBe('mod+shift+z');
    expect(actionMatches(redo, press({ key: 'y', code: 'KeyY', ctrlKey: true }))).toBe(true);
    expect(effectiveSpec(redo, { redo: 'mod+r' })).toBe('mod+r');
  });
});

describe('the changes persist in the settings document (core/settings.ts)', () => {
  const changed: Settings = withSetting(defaultSettings(), 'shortcuts.map', { undo: 'mod+alt+z', 'tool.move': 'mod+alt+m' });

  it('only valid ids and specs are kept; the rest is dropped, never guessed', () => {
    expect(changed['shortcuts.map']).toEqual({ undo: 'mod+alt+z', 'tool.move': 'mod+alt+m' });
    expect(
      validateValue('shortcuts.map', { undo: 'mod+alt+z', 'bad name!': 'mod+q', redo: 'not a spec', hide: 'MOD+H' }),
      // An id no action has (a stale one from a document of a later version) is kept and never read.
    ).toEqual({ undo: 'mod+alt+z', hide: 'mod+h' });
    expect(validateValue('shortcuts.map', 'no')).toBeNull();
    expect(isFactory(changed, 'shortcuts.map')).toBe(false);
    expect(isFactory(withSetting(changed, 'shortcuts.map', {}), 'shortcuts.map')).toBe(true);
  });

  it('travels: what is stored is what a stored document gives back', () => {
    const read = migrateDoc(JSON.parse(JSON.stringify({ schema: 2, settings: changed, layout: migrateDoc(null).layout })));
    expect(read.settings['shortcuts.map']).toEqual(changed['shortcuts.map']);
    // A damaged value never breaks the document: the rest stays, the map starts over.
    const salvaged = migrateDoc({ schema: 2, settings: { ...changed, 'shortcuts.map': 'junk' as unknown }, layout: read.layout });
    expect(salvaged.settings['shortcuts.map']).toEqual({});
    expect(salvaged.settings['general.autosave']).toBe(changed['general.autosave']);
  });
});
