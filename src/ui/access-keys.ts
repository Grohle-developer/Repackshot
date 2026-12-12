// Access letters in menus (U8, Settings ▸ Accessibility ▸ Underline access letters in
// menus): when they are on, every menu underlines one letter of each entry — unique per
// level — and Alt + letter picks the entry; the application menu in the header (the menu
// bar) underlines its own letter and Alt + letter opens it. The letters are given by the
// labels as they are drawn, so they exist in the language on show (Spanish included:
// accents do not count). Pure assignment here; the drawing and the Alt routing live with
// the menus (components/widgets.ts) and the header (panels/header.ts).

import { h } from './dom';

/** Whether access letters are on; applied by settings-effects whenever the setting changes. */
let wanted = false;

export function setAccessKeys(on: boolean): void {
  wanted = on;
}

export function accessKeysOn(): boolean {
  return wanted;
}

/** One letter, lower case, accents off ("Añadir" and "ANEXO" give "a"). */
function foldLetter(ch: string): string | null {
  const deaccented = ch.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  const c = deaccented[deaccented.length - 1] ?? '';
  return /[a-z]/i.test(c) ? c.toLowerCase() : null;
}

/** The letters of a label, as the indexes they sit at ("Save as…" → [0, 5, 7…]). */
function letterIndexes(label: string): number[] {
  const out: number[] = [];
  [...label].forEach((ch, i) => {
    if (foldLetter(ch)) out.push(i);
  });
  return out;
}

/** One access letter: where it sits in the label and which letter it is (null: the entry got none). */
export interface AccessKey {
  at: number | null;
  letter: string | null;
}

/**
 * One letter per label, unique in the list: the first letter where it can be, else the next free letter of
 * the label; none for a label with no letter left to give (or none at all). Deterministic, whatever the
 * language: the same labels always give the same letters.
 */
export function assignAccessKeys(labels: readonly string[]): AccessKey[] {
  const indexes = labels.map(letterIndexes);
  const taken = new Set<string>();
  const out: AccessKey[] = labels.map(() => ({ at: null, letter: null }));
  // The first letter of a label is the letter a person looks for.
  labels.forEach((label, i) => {
    const at = indexes[i][0];
    if (at === undefined) return;
    const letter = foldLetter(label[at])!;
    if (taken.has(letter)) return;
    taken.add(letter);
    out[i] = { at, letter };
  });
  // A label whose first letter is taken (or was taken by an earlier label) gives the next letter it has.
  labels.forEach((label, i) => {
    if (out[i].at !== null) return;
    for (const at of indexes[i]) {
      const letter = foldLetter(label[at])!;
      if (taken.has(letter)) continue;
      taken.add(letter);
      out[i] = { at, letter };
      return;
    }
  });
  return out;
}

/** A label with its letter at `at` underlined (the letter itself, so the underline stays with the text). */
export function underlinedLabel(label: string, at: number | null): (string | HTMLElement)[] {
  if (at === null || at < 0 || at >= [...label].length) return [label];
  const chars = [...label];
  return [chars.slice(0, at).join(''), h('span', { class: 'access-key' }, chars[at]), chars.slice(at + 1).join('')];
}

/**
 * The letter an Alt key press names, or null: only Alt alone with a letter (AltGr types characters and is
 * Ctrl + Alt on Windows; Ctrl/⌘ + letter is a shortcut of the application). The letter reads `code`, so a
 * layout that types something else with Alt still names the key it pressed.
 */
export function accessLetter(e: { key: string; code: string; ctrlKey: boolean; metaKey: boolean; altKey: boolean }): string | null {
  if (!e.altKey || e.ctrlKey || e.metaKey) return null;
  const code = /^Key([A-Z])$/.exec(e.code)?.[1];
  return code ? code.toLowerCase() : /^[a-z]$/i.test(e.key) ? e.key.toLowerCase() : null;
}

/** The menu bar: what opens the application menu (the letter its word underlines). */
export interface MenuBarTarget {
  letter: string;
  open(): void;
}

let menuBar: MenuBarTarget | null = null;

/** Says what Alt + letter must open; the header registers the application menu. */
export function setMenuBarTarget(target: MenuBarTarget | null): void {
  menuBar = target;
}

/** Whether this key press opens the menu bar's menu; `typing` says the focus is in a text field. */
export function menuBarAccess(e: { key: string; code: string; ctrlKey: boolean; metaKey: boolean; altKey: boolean }, typing: boolean): boolean {
  if (!wanted || !menuBar || typing) return false;
  if (accessLetter(e) !== menuBar.letter) return false;
  menuBar.open();
  return true;
}
