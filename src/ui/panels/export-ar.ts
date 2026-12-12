// The sheet of the AR export (phase Y4, UI.md §2.14): Application menu ▸ Export ▸ USDZ (AR)… and glTF binary (.glb)…. It offers which parts go
// (the visible ones, or the selection), which look of the product (as it is now, or one of its variants), the size of the baked
// maps, and the floor; it lists what the file leaves out, as the choices stand, before anything is written; Export bakes the
// materials and saves the file where the save dialog says on the desktop, as a download in the browser. Esc and Cancel close it.

import { AR_TEXTURE_SIZES, arNotes, arParts, arState, defaultArOptions, type ArOptions, type ArTextureSize } from '../../core/ar-export';
import { getMesh } from '../../core/meshes';
import * as cmd from '../commands';
import { select, toggle } from '../components/controls';
import { h } from '../dom';
import type { Ctx, Scope } from '../reactive';
import { t, type StringKey } from '../strings';

/** Sentinel of the variant picker: the scene as it is. */
const AS_IS = '';

export function exportArSheet(ctx: Ctx, scope: Scope): HTMLElement {
  const format = ctx.ui.get().exportAr ?? 'USDZ';
  const close = () => ctx.ui.set({ exportAr: null });
  let opts: ArOptions = defaultArOptions(format);
  let busy = false;

  const state = () => ctx.store.get();
  const hasSelection = () => arParts(state(), { parts: 'SELECTION' }).length > 0;

  const count = h('div', { class: 'update-window-line', 'data-ar-count': '' });
  const notes = h('ul', { class: 'update-window-changes-list ar-notes', 'data-ar-notes': '' });
  const status = h('div', { class: 'update-window-line', 'data-ar-status': '', 'aria-live': 'polite' });
  const exportBtn = h('button', { type: 'button', class: 'btn btn-primary', 'data-ar-export': '' }, t('ar.export')) as HTMLButtonElement;
  const cancelBtn = h('button', { type: 'button', class: 'btn', onclick: close }, t('common.cancel')) as HTMLButtonElement;

  const refresh = () => {
    const s = state();
    const ids = arParts(arState(s, opts), opts);
    let tris = 0;
    for (const id of ids) {
      const n = arState(s, opts).scene.nodes[id];
      tris += n.mesh && getMesh(n.mesh.id) ? n.mesh.triangles : 0;
    }
    count.textContent = t('ar.count', { parts: ids.length, tris });
    exportBtn.disabled = busy || ids.length === 0;
    notes.replaceChildren(
      ...arNotes(s, opts).map((n) => h('li', { 'data-ar-note': n.code }, t(`ar.note.${n.code}` as StringKey) + (n.count > 0 ? ` (${t('ar.note.materials', { n: n.count })})` : ''))),
    );
  };

  const variants = state().variants.list;
  const partsSelect = select(
    [
      { value: 'VISIBLE', label: t('ar.parts.visible') },
      { value: 'SELECTION', label: t('ar.parts.selection'), disabled: !hasSelection() },
    ],
    opts.parts,
    (v) => {
      opts = { ...opts, parts: v as ArOptions['parts'] };
      refresh();
    },
    t('ar.parts'),
  );
  const variantSelect = select(
    [{ value: AS_IS, label: t('ar.variant.active') }, ...variants.map((v) => ({ value: v.id, label: v.name }))],
    AS_IS,
    (v) => {
      opts = { ...opts, variant: v === AS_IS ? null : v };
      refresh();
    },
    t('ar.variant'),
  );
  const sizeSelect = select(
    AR_TEXTURE_SIZES.map((n) => ({ value: String(n), label: `${n} × ${n}` })),
    String(opts.textureSize),
    (v) => {
      opts = { ...opts, textureSize: Number(v) as ArTextureSize };
      refresh();
    },
    t('ar.size'),
  );
  const floor = toggle(
    opts.floor,
    (v) => {
      opts = { ...opts, floor: v };
      floor.set(v);
      refresh();
    },
    t('ar.floor'),
  );
  floor.el.setAttribute('data-tip', t('ar.floor.tip'));

  const row = (label: string, control: Node): HTMLElement => h('label', { class: 'ar-row' }, h('span', { class: 'ar-label' }, label), control);

  const run = async () => {
    if (busy) return;
    busy = true;
    exportBtn.disabled = true;
    cancelBtn.disabled = true;
    status.textContent = t('ar.baking', { done: 0, total: arParts(arState(state(), opts), opts).length });
    const ok = await cmd.exportArFile(ctx, opts, (done, total) => (status.textContent = t('ar.baking', { done, total })));
    busy = false;
    if (ok) close();
    else {
      status.textContent = '';
      cancelBtn.disabled = false;
      refresh();
    }
  };
  exportBtn.addEventListener('click', () => void run());

  const panel = h(
    'div',
    { class: 'update-window ar-window', role: 'dialog', 'aria-modal': 'true', 'aria-label': t(`ar.title.${format}` as StringKey), tabindex: -1, 'data-export-ar': format },
    h('h2', { class: 'update-window-title' }, t(`ar.title.${format}` as StringKey)),
    h('div', { class: 'update-window-line' }, t(`ar.intro.${format}` as StringKey)),
    row(t('ar.parts'), partsSelect.el),
    row(t('ar.variant'), variantSelect.el),
    row(t('ar.size'), sizeSelect.el),
    row(t('ar.floor'), floor.el),
    count,
    h('div', { class: 'update-window-changes-title' }, t('ar.simplified')),
    notes,
    status,
    h('div', { class: 'update-window-actions' }, exportBtn, cancelBtn),
  );
  const root = h('div', { class: 'update-shield ar-shield' }, panel);
  root.addEventListener('click', (e) => {
    if (e.target === root && !busy) close();
  });
  const back = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      if (!busy) close();
      return;
    }
    // The focus stays in the sheet while it is up.
    if (e.key !== 'Tab') return;
    const all = [...panel.querySelectorAll<HTMLElement>('button:not([disabled]), select, [tabindex="0"]')];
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
  requestAnimationFrame(() => exportBtn.focus({ preventScroll: true }));
  return root;
}
