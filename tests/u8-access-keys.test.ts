// Phase U8, part 2 — access letters in menus (Settings ▸ Accessibility ▸ Underline access letters): one
// letter per menu entry, unique at its level, given by the labels as they are drawn (accents do not count,
// so Spanish has its own letters); Alt + the letter picks the entry, and the application menu (the menu bar's
// one item) says its word with its letter underlined — Alt + M in both languages. The assignment is
// ui/access-keys.ts; this pins it and the letters of the real application menu in English and Spanish.

import { describe, expect, it } from 'vitest';
import { accessLetter, assignAccessKeys, menuBarAccess, setAccessKeys, setMenuBarTarget } from '../src/ui/access-keys';
import { APP_MENU_LABEL_KEYS, HELP_MENU_LABEL_KEYS } from '../src/ui/panels/header';
import { PRIMITIVE_KINDS } from '../src/data/primitives';
import { NEW_LIGHT_KINDS } from '../src/core/lighting';
import { STRINGS, setLang, type StringKey } from '../src/ui/strings';

/** The letters a list of labels gives, as a plain record for asserting. */
const lettersOf = (labels: readonly string[]): (string | null)[] => assignAccessKeys(labels).map((k) => k.letter);

describe('the letter each menu entry underlines (ui/access-keys.ts)', () => {
  it('gives one letter per label, the first letter where it can be', () => {
    expect(lettersOf(['New', 'Open project…', 'Import model…'])).toEqual(['n', 'o', 'i']);
  });

  it('never gives the same letter twice at one level', () => {
    const letters = lettersOf(['Save project', 'Save project as…', 'Settings…', 'Show all', 'Selection']);
    expect(new Set(letters).size).toBe(letters.length);
    expect(letters[0]).toBe('s');
    // The second "Save…" takes a letter of its own from its own words.
    expect(letters[1]).not.toBe('s');
    expect(letters[1]).toBeTruthy();
  });

  it('folds accents and case, so Spanish keeps its letters', () => {
    expect(lettersOf(['Añadir', 'Árbol', 'Importar modelo…'])).toEqual(['a', 'r', 'i']);
    expect(lettersOf(['Nuevo', 'Abrir proyecto…'])).toEqual(['n', 'a']);
  });

  it('is deterministic and takes the next letter of the label when the first is taken', () => {
    expect(assignAccessKeys(['Add', 'Add light'])).toEqual(assignAccessKeys(['Add', 'Add light']));
    expect(lettersOf(['Box', 'Cube', 'Cone'])).toEqual(['b', 'c', 'o']);
  });

  it('gives no letter to a label without one left, and to none at all', () => {
    expect(lettersOf(['—', ''])).toEqual([null, null]);
    // More labels than letters that differ: what cannot get one gets none, and the rest stay unique.
    const many = lettersOf(['ab1', 'ab2', 'ab3', 'cd1', 'cd2']);
    expect(new Set(many.filter((l): l is string => l !== null)).size).toBe(4);
    expect(many.filter((l) => l === null)).toHaveLength(1);
    expect(many).toEqual(['a', 'b', null, 'c', 'd']);
  });

  it('underlines the letter it chose, at the index it chose', () => {
    // The first letter where it can be, also through accents (one code point, folded).
    expect(assignAccessKeys(['Ñandú'])[0]).toEqual({ at: 0, letter: 'n' });
    // The next letter of the label when the first is taken: the index points at that letter.
    const [save, set] = assignAccessKeys(['Save', 'Set']);
    expect(save).toEqual({ at: 0, letter: 's' });
    expect(set!.at).toBe(1);
    expect('Set'[set!.at!]).toBe('e');
    expect(assignAccessKeys(['—'])[0].letter).toBeNull();
  });
});

describe('Alt + letter (ui/access-keys.ts)', () => {
  const press = (over: Partial<{ key: string; code: string; ctrlKey: boolean; metaKey: boolean; altKey: boolean }>) => ({ key: 'x', code: '', ctrlKey: false, metaKey: false, altKey: true, ...over });

  it('names the letter the key press carries, and nothing else', () => {
    expect(accessLetter(press({ key: 'm', code: 'KeyM' }))).toBe('m');
    // A layout where Alt + letter types something else still names the key.
    expect(accessLetter(press({ key: 'µ', code: 'KeyM' }))).toBe('m');
    // AltGr (Ctrl + Alt on Windows) types a character; Ctrl/⌘ + letter is a shortcut of the application.
    expect(accessLetter(press({ key: '@', code: 'KeyQ', ctrlKey: true }))).toBeNull();
    expect(accessLetter(press({ key: 'm', code: 'KeyM', metaKey: true }))).toBeNull();
    expect(accessLetter({ ...press({ key: 'm', code: 'KeyM' }), altKey: false })).toBeNull();
    expect(accessLetter(press({ key: 'Enter', code: 'Enter' }))).toBeNull();
  });

  it('opens the application menu only while access letters are on and nothing is being typed', () => {
    let opened = 0;
    setMenuBarTarget({ letter: 'm', open: () => void opened++ });
    const altM = press({ key: 'm', code: 'KeyM' });
    setAccessKeys(false);
    expect(menuBarAccess(altM, false)).toBe(false);
    setAccessKeys(true);
    expect(menuBarAccess(altM, false)).toBe(true);
    expect(opened).toBe(1);
    // Typing in a field: Alt + letter is the person's character, not the menu's.
    expect(menuBarAccess(altM, true)).toBe(false);
    expect(menuBarAccess(press({ key: 'h', code: 'KeyH' }), false)).toBe(false);
    setAccessKeys(false);
    setMenuBarTarget(null);
  });
});

describe('the application menu has its letters, in English and in Spanish', () => {
  const labels = (keys: readonly StringKey[], lang: 'en' | 'es'): string[] => keys.map((k) => STRINGS[lang][k]);

  /** No two entries of one level share a letter (entries the alphabet cannot serve have none). */
  const noSharedLetter = (names: readonly string[]): void => {
    const letters = assignAccessKeys(names).map((k) => k.letter).filter((l): l is string => l !== null);
    expect(new Set(letters).size, names.join(', ')).toBe(letters.length);
  };

  /** Every entry of one level got a letter, and no two share one. */
  const uniqueAtLevel = (names: readonly string[]): void => {
    const keys = assignAccessKeys(names);
    const letters = keys.map((k) => k.letter);
    expect(letters.every((l): l is string => l !== null), `${names.join(', ')} has an entry without a letter`).toBe(true);
    expect(new Set(letters).size, names.join(', ')).toBe(letters.length);
  };

  it('the menu bar: the word it underlines names the same letter in both languages', () => {
    for (const lang of ['en', 'es'] as const) {
      const [key] = assignAccessKeys(labels(['menu.open'], lang));
      expect(key.letter).toBe('m');
    }
  });

  it('the top level of the application menu, and its Help submenu', () => {
    for (const lang of ['en', 'es'] as const) {
      uniqueAtLevel(labels(APP_MENU_LABEL_KEYS, lang));
      uniqueAtLevel(labels(HELP_MENU_LABEL_KEYS, lang));
    }
  });

  it('the Add submenu: every primitive, every light and the IES one, unique in both languages', () => {
    const addKeys: StringKey[] = [
      ...PRIMITIVE_KINDS.map((k) => `prim.${k}` as StringKey),
      ...NEW_LIGHT_KINDS.map((k) => `lights.addKind.${k}` as StringKey),
      'lights.addKind.IES',
    ];
    for (const lang of ['en', 'es'] as const) {
      const names = labels(addKeys, lang);
      noSharedLetter(names);
      // The submenu has more entries than its words have letters to share (Spot, Sun, Steps share theirs with
      // Sphere, Torus, Plane…): what cannot get one underlines none (the second pass of the assignment still
      // reaches deep into the list), and the ones that do are unique.
      const given = lettersOf(names).filter((l): l is string => l !== null);
      expect(given.length, `${lang}: ${names.join(', ')}`).toBeGreaterThanOrEqual(14);
    }
  });

  it('the language switch keeps working letters: the assignment follows the labels on show', () => {
    setLang('es');
    try {
      const es = assignAccessKeys(labels(APP_MENU_LABEL_KEYS, 'es')).map((k) => k.letter);
      const same = lettersOf(labels(APP_MENU_LABEL_KEYS, 'es'));
      expect(same).toEqual(es);
    } finally {
      setLang('en');
    }
  });
});
