// The furniture deliverables' dialog (phase K6, INTERIORS.md §3.7): File ▸ Export ▸ Furniture deliverables…. One dialog, four
// outputs: the silhouette with its dimensions, the sheet of variants, the elevations and plan, the panorama by strips. It
// counts the images before anything is rendered and makes them with progress and a Stop. Esc closes it (and stops it).

import { ELEVATION_KEYS, LENGTH_UNITS, SILHOUETTE_FILES, SILHOUETTE_GROUNDS, colourway, panoramaSize, stripPlan, type ElevationKey, type LengthUnit, type SilhouetteFiles, type SilhouetteGround, type VariantPick } from '../../core/deliverables';
import { SHEET_QUALITIES, SHEET_LIMITS, type SheetQuality } from '../../core/material-sheet';
import { allParts } from '../../core/scene';
import { numberField, select, textField, toggle } from '../components/controls';
import { makeElevations, makePanorama, makeSilhouette, makeVariantSheet } from '../deliverables-run';
import { h } from '../dom';
import { sourceEntries } from '../material-sheet-commands';
import type { Ctx, Scope } from '../reactive';
import { t, type StringKey } from '../strings';

export type DeliverableMode = 'SILHOUETTE' | 'VARIANTS' | 'ELEVATIONS' | 'PANORAMA';
export const DELIVERABLE_MODES: readonly DeliverableMode[] = ['SILHOUETTE', 'VARIANTS', 'ELEVATIONS', 'PANORAMA'];

interface Form {
  quality: SheetQuality;
  template: string;
  width: number;
  height: number;
  unit: LengthUnit;
  ground: SilhouetteGround;
  files: SilhouetteFiles;
  views: ElevationKey[];
  variants: string[];
  picks: VariantPick[];
  columns: number;
  tilePx: number;
  title: string;
  panoramaWidth: number;
}

/** What the person chose last time, so a second run starts from it. */
let remembered: Form = {
  quality: 'FAST',
  template: '{project}_{variant}_{camera}',
  width: 1600,
  height: 1200,
  unit: 'MM',
  ground: 'WHITE',
  files: 'BOTH',
  views: ['FRONT', 'SIDE', 'BACK', 'TOP'],
  variants: [],
  picks: [],
  columns: 3,
  tilePx: 320,
  title: '',
  panoramaWidth: 4096,
};
let rememberedMode: DeliverableMode = 'SILHOUETTE';

export function deliverablesDialog(ctx: Ctx, scope: Scope): HTMLElement {
  const close = () => ctx.ui.set({ deliverables: false });
  let mode: DeliverableMode = rememberedMode;
  let form: Form = { ...remembered };
  let abort: AbortController | null = null;

  const count = h('div', { class: 'update-window-line', 'data-deliver-count': '' });
  const status = h('div', { class: 'update-window-line', 'data-deliver-status': '', 'aria-live': 'polite' });
  const makeBtn = h('button', { type: 'button', class: 'btn btn-primary', 'data-deliver-make': '' }, t('deliver.make')) as HTMLButtonElement;
  const cancelBtn = h('button', { type: 'button', class: 'btn', onclick: () => (abort ? abort.abort() : close()) }, t('common.cancel')) as HTMLButtonElement;
  const body = h('div', { 'data-deliver-body': '' });

  const row = (label: string, control: Node): HTMLElement => h('label', { class: 'ar-row sheet-row' }, h('span', { class: 'ar-label' }, label), control);
  const set = (patch: Partial<Form>) => {
    form = { ...form, ...patch };
    remembered = form;
    refreshCount();
  };
  const choice = (values: readonly string[], prefix: string, current: string, label: string, on: (v: string) => void) => select(values.map((v) => ({ value: v, label: t(`${prefix}.${v}` as StringKey) })), current, on, label);
  const num = (value: number, min: number, max: number, step: number, label: string, on: (v: number) => void) => numberField({ value, min, max, step, ariaLabel: label, onChange: on });
  const variantsOf = () => ctx.store.get().variants.list;
  const checks = (title: string, items: readonly { id: string; label: string }[], chosen: readonly string[], on: (ids: string[]) => void): HTMLElement => {
    const box = h('div', { class: 'ar-row sheet-row', role: 'group', 'aria-label': title });
    box.appendChild(h('span', { class: 'ar-label' }, title));
    const list = h('div', {});
    const on_ = new Set(chosen);
    for (const it of items) {
      const c = toggle(on_.has(it.id), (v) => {
        if (v) on_.add(it.id);
        else on_.delete(it.id);
        on(items.map((x) => x.id).filter((id) => on_.has(id)));
      }, it.label);
      list.appendChild(h('div', { class: 'ar-row' }, h('span', { class: 'ar-label' }, it.label), c.el));
    }
    box.appendChild(list);
    return box;
  };

  const total = (): number => {
    if (mode === 'SILHOUETTE') return form.files === 'BOTH' ? 4 : form.files === 'COMPOSITE' ? 1 : 3;
    if (mode === 'VARIANTS') return form.picks.length + form.variants.length;
    if (mode === 'ELEVATIONS') return form.views.length * Math.max(1, form.variants.length);
    return stripPlan(panoramaSize(form.panoramaWidth).width, panoramaSize(form.panoramaWidth).height).length;
  };
  function refreshCount(): void {
    if (mode === 'SILHOUETTE') count.textContent = t('deliver.count.SILHOUETTE', { n: total() });
    else if (mode === 'VARIANTS') count.textContent = total() === 0 ? t('deliver.noPicks') : t('deliver.count.VARIANTS', { n: total() });
    else if (mode === 'ELEVATIONS') count.textContent = form.views.length === 0 ? t('deliver.noViews') : t('deliver.count.ELEVATIONS', { n: total() });
    else {
      const p = panoramaSize(form.panoramaWidth);
      count.textContent = t('deliver.count.PANORAMA', { w: p.width, h: p.height, n: total() });
    }
    makeBtn.disabled = abort !== null || (mode === 'VARIANTS' && total() === 0) || (mode === 'ELEVATIONS' && form.views.length === 0);
  }

  const quality = () => row(t('sheet.quality'), choice(SHEET_QUALITIES, 'sheet.quality', form.quality, t('sheet.quality'), (v) => set({ quality: v as SheetQuality })).el);
  const template = () => row(t('deliver.template'), textField(form.template, (v) => set({ template: v || remembered.template }), t('deliver.template'), '{project}_{variant}_{camera}').el);
  const size = () => [row(t('deliver.width'), num(form.width, 256, 8192, 16, t('deliver.width'), (v) => set({ width: v })).el), row(t('deliver.height'), num(form.height, 256, 8192, 16, t('deliver.height'), (v) => set({ height: v })).el)];

  function build(): void {
    body.replaceChildren();
    const rows: Node[] = [];
    if (mode === 'SILHOUETTE') {
      rows.push(...size());
      rows.push(row(t('deliver.unit'), choice(LENGTH_UNITS, 'deliver.unit', form.unit, t('deliver.unit'), (v) => set({ unit: v as LengthUnit })).el));
      rows.push(row(t('deliver.ground'), choice(SILHOUETTE_GROUNDS, 'deliver.ground', form.ground, t('deliver.ground'), (v) => set({ ground: v as SilhouetteGround })).el));
      rows.push(row(t('deliver.files'), choice(SILHOUETTE_FILES, 'deliver.files', form.files, t('deliver.files'), (v) => set({ files: v as SilhouetteFiles })).el));
      rows.push(template(), quality());
    } else if (mode === 'VARIANTS') {
      const vs = variantsOf();
      if (vs.length > 0) rows.push(checks(t('deliver.variants'), vs.map((v) => ({ id: v.id, label: v.name })), form.variants, (ids) => set({ variants: ids })));
      rows.push(...colourwayRows());
      rows.push(row(t('sheet.columns'), num(form.columns, SHEET_LIMITS.columns.min, SHEET_LIMITS.columns.max, 1, t('sheet.columns'), (v) => set({ columns: v })).el));
      rows.push(row(t('sheet.ballPx'), num(form.tilePx, SHEET_LIMITS.ballPx.min, SHEET_LIMITS.ballPx.max, 16, t('sheet.ballPx'), (v) => set({ tilePx: v })).el));
      rows.push(row(t('sheet.titleLine'), textField(form.title, (v) => set({ title: v }), t('sheet.titleLine'), t('sheet.titlePlaceholder')).el), quality());
    } else if (mode === 'ELEVATIONS') {
      rows.push(checks(t('deliver.views'), ELEVATION_KEYS.map((k) => ({ id: k, label: t(`deliver.view.${k}` as StringKey) })), form.views, (ids) => set({ views: ids as ElevationKey[] })));
      const vs = variantsOf();
      if (vs.length > 0) rows.push(checks(t('deliver.variants'), vs.map((v) => ({ id: v.id, label: v.name })), form.variants, (ids) => set({ variants: ids })));
      rows.push(...size(), template(), quality());
    } else {
      rows.push(row(t('deliver.width'), num(form.panoramaWidth, 512, 8192, 256, t('deliver.width'), (v) => set({ panoramaWidth: v })).el), template(), quality());
    }
    for (const r of rows) body.appendChild(r);
    refreshCount();
  }

  /** The colourways of the variant sheet: a material on some parts, added one at a time. */
  function colourwayRows(): Node[] {
    const state = ctx.store.get();
    const entries = [...sourceEntries(ctx, 'PROJECT_ALL'), ...sourceEntries(ctx, 'LIBRARY')];
    const parts = allParts(state);
    const out: Node[] = [];
    if (entries.length > 0 && parts.length > 0) {
      let m = entries[0];
      let part = '';
      const matSel = select(entries.map((e, i) => ({ value: String(i), label: e.name })), '0', (v) => (m = entries[Number(v)] ?? m), t('deliver.material'));
      const partSel = select([{ value: '', label: t('deliver.allParts') }, ...parts.map((p) => ({ value: p, label: (state.scene.nodes[p]?.name ?? p) }))], '', (v) => (part = v), t('deliver.parts'));
      const add = h('button', { type: 'button', class: 'btn', 'data-deliver-add': '', onclick: () => {
        const ids = part ? [part] : parts;
        const label = `${m.name} · ${part ? (state.scene.nodes[part]?.name ?? part) : t('deliver.allParts')}`;
        set({ picks: [...form.picks, colourway(ids, label, m.material)] });
        build();
      } }, t('deliver.addColourway'));
      out.push(row(t('deliver.material'), matSel.el), row(t('deliver.parts'), partSel.el), h('div', { class: 'update-window-actions' }, add));
    }
    form.picks.forEach((p, i) => {
      if (p.kind !== 'MATERIAL') return;
      out.push(h('div', { class: 'ar-row' }, h('span', { class: 'ar-label' }, p.name), h('button', { type: 'button', class: 'btn', 'aria-label': t('deliver.remove'), onclick: () => {
        set({ picks: form.picks.filter((_, k) => k !== i) });
        build();
      } }, t('deliver.remove'))));
    });
    return out;
  }

  const modeSel = select(DELIVERABLE_MODES.map((m) => ({ value: m, label: t(`deliver.mode.${m}` as StringKey) })), mode, (v) => {
    mode = v as DeliverableMode;
    rememberedMode = mode;
    build();
  }, t('deliver.mode'));

  const run = async () => {
    if (abort) return;
    abort = new AbortController();
    makeBtn.disabled = true;
    cancelBtn.textContent = t('sheet.stop');
    const progress = (done: number, all: number) => (status.textContent = t('deliver.progress', { done: Math.min(done + 1, all), total: all }));
    const signal = abort.signal;
    let ok = false;
    if (mode === 'SILHOUETTE') ok = await makeSilhouette(ctx, { quality: form.quality, template: form.template, width: form.width, height: form.height, unit: form.unit, ground: form.ground, files: form.files }, progress, signal);
    else if (mode === 'ELEVATIONS') ok = await makeElevations(ctx, { quality: form.quality, template: form.template, width: form.width, height: form.height, views: form.views, variants: form.variants }, progress, signal);
    else if (mode === 'PANORAMA') ok = await makePanorama(ctx, { quality: form.quality, template: form.template, width: form.panoramaWidth }, progress, signal);
    else ok = await makeVariantSheet(ctx, { quality: form.quality, picks: [...form.variants.map((id) => ({ kind: 'VARIANT' as const, id })), ...form.picks], columns: form.columns, tilePx: form.tilePx, title: form.title }, progress, signal);
    abort = null;
    cancelBtn.textContent = t('common.cancel');
    if (ok) close();
    else {
      status.textContent = '';
      refreshCount();
    }
  };
  makeBtn.addEventListener('click', () => void run());

  const panel = h(
    'div',
    { class: 'update-window ar-window', role: 'dialog', 'aria-modal': 'true', 'aria-label': t('deliver.title'), tabindex: -1, 'data-deliverables': '' },
    h('h2', { class: 'update-window-title' }, t('deliver.title')),
    h('div', { class: 'update-window-line' }, t('deliver.intro')),
    row(t('deliver.mode'), modeSel.el),
    body,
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
  build();
  requestAnimationFrame(() => makeBtn.focus({ preventScroll: true }));
  return root;
}
