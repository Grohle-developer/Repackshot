// A keyboard shortcut as the application writes it (UI.md §3): modifiers and one key,
// `mod+k`, `shift+h`, `alt+h`, `mod+shift+enter`, `mod+,`. `mod` is Ctrl on Windows and
// Linux and ⌘ on macOS. One parser and one validator for the three places that need
// them: the stored remaps of Settings ▸ Shortcuts (core/settings.ts checks what was
// saved), the keyboard (ui/shortcuts.ts matches what was pressed) and the list in the
// Settings window (what it shows). Pure: no DOM, no storage.

/** The keys a spec can name, besides a letter, a digit and the comma of Ctrl/⌘ ,. */
export const SHORTCUT_NAMED_KEYS: readonly string[] = ['enter', 'tab', 'escape', 'delete', 'backspace'];

/** The modifiers a spec can carry, in the order they are written. */
export const SHORTCUT_MODIFIERS: readonly string[] = ['mod', 'alt', 'shift'];

export interface ParsedSpec {
  mod: boolean;
  alt: boolean;
  shift: boolean;
  key: string;
}

/** A spec as it is written: lower case, `mod+alt+shift+<key>`, or null when it is not one. */
export function validShortcutSpec(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const parts = raw.toLowerCase().split('+').filter(Boolean);
  if (parts.length < 1) return null;
  const key = parts.pop() as string;
  const mods = new Set(parts);
  if (mods.size !== parts.length) return null;
  for (const m of mods) if (!SHORTCUT_MODIFIERS.includes(m)) return null;
  if (!(/^[a-z0-9,]$/.test(key) || SHORTCUT_NAMED_KEYS.includes(key))) return null;
  return [...SHORTCUT_MODIFIERS.filter((m) => mods.has(m)), key].join('+');
}

/** What a spec says, or null when it is not one. */
export function parseShortcutSpec(spec: string): ParsedSpec | null {
  const parts = spec.toLowerCase().split('+').filter(Boolean);
  if (parts.length < 1) return null;
  const key = parts.pop() as string;
  if (!(/^[a-z0-9,]$/.test(key) || SHORTCUT_NAMED_KEYS.includes(key))) return null;
  if (!parts.every((p) => SHORTCUT_MODIFIERS.includes(p))) return null;
  return { mod: parts.includes('mod'), alt: parts.includes('alt'), shift: parts.includes('shift'), key };
}

/** Whether two specs say the same thing ("mod+shift+z" and "shift+mod+z" do). */
export function sameShortcut(a: string, b: string): boolean {
  const x = parseShortcutSpec(a);
  const y = parseShortcutSpec(b);
  if (!x || !y) return false;
  return x.mod === y.mod && x.alt === y.alt && x.shift === y.shift && x.key === y.key;
}
