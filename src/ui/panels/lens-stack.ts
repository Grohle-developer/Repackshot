// The dialog of Add ▸ Lens (from a prescription) (phase O7, UI.md §2.2): a picker over the public prescriptions of
// data/lenses.json that a lens can be drawn from, the scale (by focal length or by the front element's diameter) and
// what the barrel has (coated glass, inked edges, an iris with its blades and f-number, baffles, a tube). Enter adds
// the lens, Esc closes the dialog. The summary under the fields comes from the plan (no mesh is made until Add).

import { LENS_STACK_DEFAULTS, LENS_STACK_LIMITS, buildableLenses, normalizeLensStack, planLens, type LensStackOptions } from '../../core/lens-stack';
import { numberField, select, toggle } from '../components/controls';
import * as cmd from '../commands';
import { h } from '../dom';
import type { Ctx, Scope } from '../reactive';
import { getLang, t } from '../strings';

/** What the person chose last time, so a second lens starts from it. */
let remembered: LensStackOptions = { ...LENS_STACK_DEFAULTS };

export function lensStackDialog(ctx: Ctx, scope: Scope): HTMLElement {
  const close = () => ctx.ui.set({ lensStack: false });
  let opts = normalizeLensStack(remembered);
  const lenses = buildableLenses();
  const lang = getLang();

  const summary = h('div', { class: 'update-window-line', 'data-lens-summary': '', 'aria-live': 'polite' });
  const refresh = () => {
    opts = normalizeLensStack(opts);
    const plan = planLens(opts);
    const cemented = plan.elements.filter((e) => e.group > 0).length;
    const last = plan.elements[plan.elements.length - 1];
    const length = Math.max(...plan.elements.map((e) => e.zBack + e.backShift)) - plan.elements[0].zFront;
    summary.textContent = t('lensStack.summary', { n: plan.elements.length, c: cemented, mm: Math.round((length || last.zBack) * 10) / 10 });
  };
  const set = (patch: Partial<LensStackOptions>) => {
    opts = { ...opts, ...patch };
    remembered = opts;
    refresh();
  };

  // A switch keeps its own size at the end of its row (the row stretches what it is given).
  const end = (el: HTMLElement): HTMLElement => h('span', { class: 'lens-stack-end' }, el);
  const row = (label: string, control: Node): HTMLElement => h('label', { class: 'ar-row sheet-row' }, h('span', { class: 'ar-label' }, label), control);
  const lens = select(
    lenses.map((l) => ({ value: l.key, label: t('lensStack.family', { name: l.name[lang], f: l.fNumber ?? '–', n: l.surfaces.filter((s, i) => s.glass && l.surfaces[i + 1]).length }) })),
    opts.prescription,
    (v) => set({ prescription: v }),
    t('lensStack.lens'),
  );
  const scaleBy = select(
    (['FOCAL', 'FRONT'] as const).map((v) => ({ value: v, label: t(`lensStack.scaleBy.${v}` as const) })),
    opts.scaleBy,
    (v) => set({ scaleBy: v === 'FRONT' ? 'FRONT' : 'FOCAL' }),
    t('lensStack.scaleBy'),
  );
  const size = numberField({ value: opts.sizeMm, min: LENS_STACK_LIMITS.sizeMm.min, max: LENS_STACK_LIMITS.sizeMm.max, step: 1, ariaLabel: t('lensStack.size'), onChange: (v) => set({ sizeMm: v }) });
  const blades = numberField({ value: opts.blades, min: LENS_STACK_LIMITS.blades.min, max: LENS_STACK_LIMITS.blades.max, step: 1, ariaLabel: t('lensStack.blades'), onChange: (v) => set({ blades: v }) });
  const fNumber = numberField({ value: opts.fNumber, min: LENS_STACK_LIMITS.fNumber.min, max: LENS_STACK_LIMITS.fNumber.max, step: 0.1, digits: 1, ariaLabel: t('lensStack.fNumber'), onChange: (v) => set({ fNumber: v }) });
  const flag = (key: 'coated' | 'inkedEdges' | 'iris' | 'baffles' | 'tube', label: string) => toggle(opts[key], (v) => { set({ [key]: v } as Partial<LensStackOptions>); control(key).set(v); }, label);
  const controls: Record<string, ReturnType<typeof toggle>> = {};
  const control = (key: string) => controls[key];
  for (const [key, label] of [
    ['coated', t('lensStack.coated')],
    ['inkedEdges', t('lensStack.inked')],
    ['iris', t('lensStack.iris')],
    ['baffles', t('lensStack.baffles')],
    ['tube', t('lensStack.tube')],
  ] as const) controls[key] = flag(key, label);

  const addBtn = h('button', { type: 'button', class: 'btn btn-primary', 'data-lens-add': '', onclick: () => cmd.addLensFromPrescription(ctx, opts) }, t('lensStack.add')) as HTMLButtonElement;
  const cancelBtn = h('button', { type: 'button', class: 'btn', onclick: close }, t('common.cancel'));

  const panel = h(
    'div',
    { class: 'update-window ar-window', role: 'dialog', 'aria-modal': 'true', 'aria-label': t('lensStack.title'), tabindex: -1, 'data-lens-stack': '' },
    h('h2', { class: 'update-window-title' }, t('lensStack.title')),
    h('div', { class: 'update-window-line' }, t('lensStack.intro')),
    row(t('lensStack.lens'), lens.el),
    row(t('lensStack.scaleBy'), scaleBy.el),
    row(t('lensStack.size'), size.el),
    row(t('lensStack.coated'), end(controls.coated.el)),
    row(t('lensStack.inked'), end(controls.inkedEdges.el)),
    row(t('lensStack.iris'), end(controls.iris.el)),
    row(t('lensStack.blades'), blades.el),
    row(t('lensStack.fNumber'), fNumber.el),
    row(t('lensStack.baffles'), end(controls.baffles.el)),
    row(t('lensStack.tube'), end(controls.tube.el)),
    summary,
    h('div', { class: 'update-window-actions' }, addBtn, cancelBtn),
  );
  const root = h('div', { class: 'update-shield ar-shield' }, panel);
  root.addEventListener('click', (e) => {
    if (e.target === root) close();
  });
  const back = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      close();
      return;
    }
    if (e.key !== 'Tab') return;
    const all = [...panel.querySelectorAll<HTMLElement>('button:not([disabled]), select, input, [tabindex="0"]')];
    const at = all.indexOf(document.activeElement as HTMLElement);
    e.preventDefault();
    all[(at < 0 ? (e.shiftKey ? all.length - 1 : 0) : at + (e.shiftKey ? all.length - 1 : 1)) % all.length]?.focus();
  };
  document.addEventListener('keydown', onKey, true);
  scope.onDispose(() => {
    document.removeEventListener('keydown', onKey, true);
    back?.focus?.({ preventScroll: true });
  });
  refresh();
  requestAnimationFrame(() => addBtn.focus({ preventScroll: true }));
  return root;
}
