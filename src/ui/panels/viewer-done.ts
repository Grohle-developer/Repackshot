// The window that follows a 360° viewer's export (phase R2, UI.md §2.7): what was saved and where, and the iframe to paste
// in the shop's page, with Copy. Esc, Close or a click outside close it; the same code is in the ZIP (embed.txt).

import { h } from '../dom';
import type { Ctx, Scope } from '../reactive';
import { t } from '../strings';
import type { ViewerDone } from '../ui-state';
import { copyText } from './settings-sections';

export function viewerDone(ctx: Ctx, scope: Scope, done: ViewerDone): HTMLElement {
  const close = () => ctx.ui.set({ viewerDone: null });
  const code = h('pre', { class: 'sw-code', 'data-embed': '', tabindex: 0, translate: 'no', 'aria-label': t('vd.code') }, done.embed);
  const copy = h('button', { type: 'button', class: 'btn btn-primary', 'data-embed-copy': '' }, t('set.au.copy')) as HTMLButtonElement;
  copy.addEventListener('click', () => void copyText(ctx, done.embed, copy));
  const files = done.html ? `${done.zip}, ${done.html}` : done.zip;
  const panel = h(
    'div',
    { class: 'update-window vd-window', role: 'dialog', 'aria-modal': 'true', 'aria-label': t('vd.title'), tabindex: -1, 'data-viewer-done': '' },
    h('h2', { class: 'update-window-title' }, t('vd.title')),
    h('div', { class: 'update-window-line', 'data-viewer-files': '' }, t('vd.files', { files, n: done.views, where: done.saved ?? t('rw.downloads') })),
    h('div', { class: 'update-window-line' }, t('vd.how', { folder: done.folder })),
    code,
    h('div', { class: 'update-window-line' }, t('vd.kept')),
    h('div', { class: 'update-window-actions' }, copy, h('button', { type: 'button', class: 'btn', onclick: close }, t('common.close'))),
  );
  const root = h('div', { class: 'update-shield vd-shield' }, panel);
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
    // The focus stays in the window while it is up.
    if (e.key !== 'Tab') return;
    const all = [...panel.querySelectorAll<HTMLElement>('button, [tabindex="0"]')];
    const at = all.indexOf(document.activeElement as HTMLElement);
    e.preventDefault();
    all[(at < 0 ? (e.shiftKey ? all.length - 1 : 0) : at + (e.shiftKey ? all.length - 1 : 1)) % all.length]?.focus();
  };
  document.addEventListener('keydown', onKey, true);
  scope.onDispose(() => {
    document.removeEventListener('keydown', onKey, true);
    back?.focus?.({ preventScroll: true });
  });
  requestAnimationFrame(() => copy.focus({ preventScroll: true }));
  return root;
}
