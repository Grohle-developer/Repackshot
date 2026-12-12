// The material sheet's dialog (phase Y9, UI.md §2.14): File ▸ Export ▸ Material sheet…, the palette and the library's
// Material sheet button. It chooses where the materials come from, the shape of each ball, the studio, the grid (columns, ball
// size, gap, the lines under each ball and the title), the background, the quality and the file (PNG or PDF), counts the balls
// and the size of the sheet before anything is rendered, and makes it with the progress "Ball 3 of 24" and a Stop. Esc closes it
// (and, while it works, stops it).

import {
  SHEET_BACKGROUNDS,
  SHEET_LABELS,
  SHEET_LIMITS,
  SHEET_OUTPUTS,
  SHEET_QUALITIES,
  SHEET_SHAPES,
  SHEET_SOURCES,
  SHEET_STUDIOS,
  cleanSheetOptions,
  defaultSheetOptions,
  sheetLayout,
  type SheetOptions,
} from '../../core/material-sheet';
import { numberField, select, textField } from '../components/controls';
import { h } from '../dom';
import { makeMaterialSheet, sourceEntries } from '../material-sheet-commands';
import type { Ctx, Scope } from '../reactive';
import { t, type StringKey } from '../strings';

/** What the person chose last time, so a second sheet starts from it (the source is the entry point's). */
let remembered: SheetOptions = defaultSheetOptions();

export function materialSheetDialog(ctx: Ctx, scope: Scope): HTMLElement {
  const close = () => ctx.ui.set({ materialSheet: null });
  let opts: SheetOptions = { ...remembered, source: ctx.ui.get().materialSheet?.source ?? remembered.source };
  let abort: AbortController | null = null;

  const count = h('div', { class: 'update-window-line', 'data-sheet-count': '' });
  const status = h('div', { class: 'update-window-line', 'data-sheet-status': '', 'aria-live': 'polite' });
  const makeBtn = h('button', { type: 'button', class: 'btn btn-primary', 'data-sheet-make': '' }, t('sheet.make')) as HTMLButtonElement;
  const cancelBtn = h('button', { type: 'button', class: 'btn', onclick: () => (abort ? abort.abort() : close()) }, t('common.cancel')) as HTMLButtonElement;

  const entries = () => sourceEntries(ctx, opts.source);
  const refresh = () => {
    const n = entries().length;
    opts = cleanSheetOptions(opts);
    const layout = sheetLayout(n, opts);
    count.textContent = n === 0 ? t('sheet.empty') : t('sheet.count', { n, w: layout.width, h: layout.height });
    makeBtn.disabled = abort !== null || n === 0;
  };
  const set = (patch: Partial<SheetOptions>) => {
    opts = { ...opts, ...patch };
    remembered = opts;
    refresh();
  };

  const choice = <K extends keyof SheetOptions>(key: K, values: readonly string[], prefix: string, label: string) =>
    select(
      values.map((v) => ({ value: v, label: t(`${prefix}.${v}` as StringKey) })),
      String(opts[key]),
      (v) => set({ [key]: v } as Partial<SheetOptions>),
      label,
    );
  const num = (key: 'columns' | 'ballPx' | 'gap', label: string, step: number) =>
    numberField({ value: opts[key], min: SHEET_LIMITS[key].min, max: SHEET_LIMITS[key].max, step, ariaLabel: label, onChange: (v) => set({ [key]: v } as Partial<SheetOptions>) });
  const row = (label: string, control: Node): HTMLElement => h('label', { class: 'ar-row sheet-row' }, h('span', { class: 'ar-label' }, label), control);

  const source = choice('source', SHEET_SOURCES, 'sheet.source', t('sheet.source'));
  const shape = choice('shape', SHEET_SHAPES, 'sheet.shape', t('sheet.shape'));
  const studio = choice('studio', SHEET_STUDIOS, 'sheet.studio', t('sheet.studio'));
  const labels = choice('labels', SHEET_LABELS, 'sheet.labels', t('sheet.labels'));
  const background = choice('background', SHEET_BACKGROUNDS, 'sheet.bg', t('sheet.background'));
  const quality = choice('quality', SHEET_QUALITIES, 'sheet.quality', t('sheet.quality'));
  const output = choice('output', SHEET_OUTPUTS, 'sheet.output', t('sheet.output'));
  const title = textField(opts.title, (v) => set({ title: v }), t('sheet.titleLine'), t('sheet.titlePlaceholder'));

  const run = async () => {
    if (abort) return;
    abort = new AbortController();
    makeBtn.disabled = true;
    cancelBtn.textContent = t('sheet.stop');
    const total = entries().length;
    status.textContent = t('sheet.progress', { done: 1, total });
    const ok = await makeMaterialSheet(ctx, cleanSheetOptions(opts), (done, all) => (status.textContent = t('sheet.progress', { done: Math.min(done + 1, all), total: all })), abort.signal);
    abort = null;
    cancelBtn.textContent = t('common.cancel');
    if (ok) close();
    else {
      status.textContent = '';
      refresh();
    }
  };
  makeBtn.addEventListener('click', () => void run());

  const panel = h(
    'div',
    { class: 'update-window ar-window', role: 'dialog', 'aria-modal': 'true', 'aria-label': t('sheet.title'), tabindex: -1, 'data-material-sheet': '' },
    h('h2', { class: 'update-window-title' }, t('sheet.title')),
    h('div', { class: 'update-window-line' }, t('sheet.intro')),
    row(t('sheet.source'), source.el),
    row(t('sheet.shape'), shape.el),
    row(t('sheet.studio'), studio.el),
    row(t('sheet.columns'), num('columns', t('sheet.columns'), 1).el),
    row(t('sheet.ballPx'), num('ballPx', t('sheet.ballPx'), 16).el),
    row(t('sheet.gap'), num('gap', t('sheet.gap'), 4).el),
    row(t('sheet.labels'), labels.el),
    row(t('sheet.titleLine'), title.el),
    row(t('sheet.background'), background.el),
    row(t('sheet.quality'), quality.el),
    row(t('sheet.output'), output.el),
    count,
    status,
    h('div', { class: 'update-window-actions' }, makeBtn, cancelBtn),
  );
  const root = h('div', { class: 'update-shield ar-shield' }, panel);
  root.addEventListener('click', (e) => {
    if (e.target === root && !abort) close();
  });
  const back = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      if (abort) abort.abort();
      else close();
      return;
    }
    // The focus stays in the dialog while it is up.
    if (e.key !== 'Tab') return;
    const all = [...panel.querySelectorAll<HTMLElement>('button:not([disabled]), select, input, [tabindex="0"]')];
    const at = all.indexOf(document.activeElement as HTMLElement);
    e.preventDefault();
    all[(at < 0 ? (e.shiftKey ? all.length - 1 : 0) : at + (e.shiftKey ? all.length - 1 : 1)) % all.length]?.focus();
  };
  document.addEventListener('keydown', onKey, true);
  scope.onDispose(() => {
    abort?.abort();
    document.removeEventListener('keydown', onKey, true);
    back?.focus?.({ preventScroll: true });
  });
  refresh();
  requestAnimationFrame(() => makeBtn.focus({ preventScroll: true }));
  return root;
}
