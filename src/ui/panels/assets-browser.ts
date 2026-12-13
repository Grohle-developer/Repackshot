// The sample assets browser (phase K7): a window with the furniture models (Add ▸ Sample furniture…) or the textures
// (Textures ▸ Sample textures…) that can be downloaded on demand. Each card says what it is, who made it, where it
// comes from, its licence and the day that licence was checked, and how big the download is; the button downloads
// (with a progress bar and Cancel), checks the pinned sha256 and keeps the file on this computer, so the second use
// needs no network. Offline, an asset already on this computer still opens and the others say so. Esc and × close it
// (a download in progress is cancelled).

import { formatBytes } from '../../core/models';
import { ASSETS, type AnyAsset } from '../../data/assets';
import * as ac from '../asset-commands';
import { h, icon } from '../dom';
import type { Ctx, Scope } from '../reactive';
import { getLang, lbl, t } from '../strings';

const link = (ctx: Ctx, url: string, text: string): HTMLElement =>
  h('a', { href: url, rel: 'noopener noreferrer', target: '_blank', class: 'sw-link', onclick: (e: Event) => {
    e.preventDefault();
    void ctx.services.openExternal(url).catch(() => undefined);
  } }, text);

function card(ctx: Ctx, scope: Scope, a: AnyAsset, material: string | undefined): HTMLElement {
  const isModel = a.source === 'polyhaven';
  const status = h('div', { class: 'ab-status note', role: 'status', 'aria-live': 'polite' });
  const bar = h('div', { class: 'ab-bar', hidden: true }, h('div', { class: 'ab-bar-fill' }));
  const fill = bar.firstElementChild as HTMLElement;
  let controller: AbortController | null = null;
  const go = h('button', { type: 'button', class: 'btn', 'data-asset-go': a.key }, isModel ? t('assets.add') : t('assets.apply'));
  const cancel = h('button', { type: 'button', class: 'btn', hidden: true, 'data-asset-cancel': a.key }, t('common.cancel'));
  const manual = h('button', { type: 'button', class: 'btn', hidden: true, 'data-asset-zip': a.key }, t('assets.useZip'));
  const port = ctx.services.assets;

  const busy = (on: boolean): void => {
    go.disabled = on;
    cancel.hidden = !on;
    bar.hidden = !on;
    if (on) manual.hidden = true;
  };
  const say = (text: string): void => {
    status.textContent = text;
  };

  void port?.isCached(a).then((yes) => {
    if (yes && !controller) say(t('assets.cached'));
  });

  const run = async (zip?: File): Promise<void> => {
    if (!port) return say(t('assets.error.other', { name: lbl(a.label) }));
    if (!isModel && !material) return say(t('assets.noTarget'));
    controller = new AbortController();
    busy(true);
    say('');
    const onProgress = (p: { done: number; total: number }): void => {
      const f = p.total > 0 ? Math.min(1, p.done / p.total) : 0;
      fill.style.width = `${Math.round(f * 100)}%`;
      say(t('assets.downloading', { percent: Math.round(f * 100), done: formatBytes(p.done, getLang()), total: formatBytes(p.total, getLang()) }));
    };
    try {
      if (isModel) await ac.addSampleModel(ctx, a.key, { signal: controller.signal, onProgress });
      else await ac.applySampleTexture(ctx, a.key, material!, { signal: controller.signal, onProgress, ...(zip ? { zip } : {}) });
    } catch (err) {
      say(ac.assetErrorText(err, a));
      // A browser that blocks the cross-origin download of a texture: the zip from the source site goes through the checks too.
      manual.hidden = isModel || !(err && typeof err === 'object' && 'code' in err && ['network', 'http', 'offline'].includes((err as { code: string }).code));
    } finally {
      controller = null;
      busy(false);
    }
  };
  go.addEventListener('click', () => void run());
  cancel.addEventListener('click', () => controller?.abort());
  manual.addEventListener('click', () => void ac.pickTextureZip().then((zip) => (zip ? run(zip) : undefined)));
  scope.onDispose(() => controller?.abort());

  const authors = a.authors.join(', ');
  return h(
    'div',
    { class: 'ab-card', 'data-asset': a.key, 'data-source': a.source },
    h('div', { class: 'ab-head' }, h('div', { class: 'ab-name' }, lbl(a.label)), h('div', { class: 'ab-kind note' }, ac.kindLabel(a.kind))),
    h('div', { class: 'ab-meta note' }, t('assets.by', { authors }), ' · ', link(ctx, a.sourceUrl, t('assets.sourcePage')), ' · ', link(ctx, a.licenceUrl, a.licence)),
    h('div', { class: 'ab-meta note' }, t('assets.size', { size: formatBytes(a.totalBytes, getLang()), resolution: a.resolution.toUpperCase() }), ' · ', t('assets.checked', { date: a.checked })),
    bar,
    status,
    h('div', { class: 'ab-actions' }, go, cancel, manual),
  );
}

export function assetsBrowser(ctx: Ctx, scope: Scope): HTMLElement {
  const state = ctx.ui.get().assetsBrowser!;
  const models = state.kind === 'models';
  const list = models ? ASSETS.models : ASSETS.textures;
  const titleId = 'ab-title';

  const onKey = (e: KeyboardEvent): void => {
    if (e.key !== 'Escape' || e.defaultPrevented || !ctx.ui.get().assetsBrowser) return;
    const u = ctx.ui.get();
    if (u.paletteOpen || u.menuOpen || u.shortcutsOpen || u.tour) return;
    e.preventDefault();
    e.stopPropagation();
    ac.closeAssetsBrowser(ctx);
  };
  document.addEventListener('keydown', onKey, true);
  scope.onDispose(() => document.removeEventListener('keydown', onKey, true));

  const close = h('button', { type: 'button', class: 'icon-btn', 'aria-label': t('set.close'), 'data-tip': t('set.close'), 'data-kbd': t('key.escape'), onclick: () => ac.closeAssetsBrowser(ctx) }, icon('close'));
  const sources = models ? ASSETS.sources.polyhaven : ASSETS.sources.ambientcg;
  const win = h(
    'div',
    { class: 'ab', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': titleId, tabindex: -1, 'data-assets-browser': state.kind },
    h('div', { class: 'ab-titlebar' }, h('h2', { class: 'ab-title', id: titleId }, models ? t('assets.title.models') : t('assets.title.textures')), h('span', { style: 'flex:1' }), close),
    h(
      'div',
      { class: 'ab-body' },
      h('p', { class: 'note' }, t('assets.intro')),
      h('p', { class: 'note' }, t('assets.licenceNote', { source: sources.name }), ' ', link(ctx, sources.licenceUrl, sources.name)),
      h('div', { class: 'ab-list' }, ...list.map((a) => card(ctx, scope, a, state.material))),
    ),
  );
  const backdrop = h('div', { class: 'sw-backdrop', 'aria-hidden': 'true', onpointerdown: () => ac.closeAssetsBrowser(ctx) });
  const host = h('div', { class: 'ab-host' }, backdrop, win);
  requestAnimationFrame(() => win.focus());
  return host;
}
