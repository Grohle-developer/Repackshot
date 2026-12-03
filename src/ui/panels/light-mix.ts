// The light mixer (phase K8, UI.md §2.12): a window over the application that renders the scene once with the light of each
// group apart, and then mixes it: an intensity and a colour per group, with the picture following at once (a linear
// combination of the groups, nothing is rendered again). *Apply to the scene* gives the factors to the real lights (one
// undo entry); *Save as studio* keeps the mixed light in the library, so the queue renders it as any other studio.

import { applyMix, isNeutral, LIGHT_GROUP_KEYS, NO_MIX, type GroupMix, type LightGroup, type LightMix } from '../../core/light-mix';
import * as cmd from '../commands';
import { colorField, select, slider } from '../components/controls';
import { namePrompt } from '../components/library';
import { h, icon, isTyping } from '../dom';
import { lightName } from '../names';
import type { LightMixRender } from '../ports';
import type { Ctx, Scope } from '../reactive';
import { formatNumber, getLang, L, t } from '../strings';

/** The longest side of the mixer's picture, in pixels, and its samples. */
export const MIX_LONG_SIDE = 960;
export const MIX_SAMPLES = 128;

/** What a group is called: its kind, its letter, or its light. */
export function groupLabel(ctx: Ctx, g: LightGroup): string {
  if (g.kind !== 'LIGHTS') return t(g.kind === 'ENVIRONMENT' ? 'mix.environment' : g.kind === 'EMITTERS' ? 'mix.emitters' : 'mix.backdrop');
  if (g.key === 'REST') return t('mix.rest');
  if (g.key.startsWith('GROUP:')) return t('mix.group', { name: g.key.slice(6) });
  return lightName(ctx.store.get(), g.lights[0], getLang());
}

export function lightMixWindow(ctx: Ctx, scope: Scope): HTMLElement {
  const { store, ui, services } = ctx;
  let mix: LightMix = {};
  let render: LightMixRender | null = null;
  let abort: AbortController | null = null;
  let frame = 0;

  const canvas = h('canvas', { class: 'lm-canvas', role: 'img', 'aria-label': t('mix.picture') }) as HTMLCanvasElement;
  const status = h('div', { class: 'note', 'data-mix-status': '' });
  const rows = h('div', { class: 'lm-rows' });
  const members = h('div', { class: 'lm-rows' });
  const saveHost = h('div');

  const draw = () => {
    frame = 0;
    if (!render) return;
    canvas.width = render.width;
    canvas.height = render.height;
    canvas.getContext('2d')?.putImageData(new ImageData(render.picture(mix) as Uint8ClampedArray<ArrayBuffer>, render.width, render.height), 0, 0);
  };
  const refresh = () => {
    if (!frame) frame = requestAnimationFrame(draw);
    sync();
  };
  scope.onDispose(() => {
    cancelAnimationFrame(frame);
    abort?.abort();
  });

  const setMix = (key: string, patch: Partial<GroupMix>) => {
    mix = { ...mix, [key]: { ...(mix[key] ?? NO_MIX), ...patch } };
    refresh();
  };

  /** A row for every group that gave light to the picture; the backdrop has none (a mix does not change it). */
  const buildRows = () => {
    const r = render;
    if (!r) {
      rows.replaceChildren(h('div', { class: 'note' }, t('mix.empty')));
      return;
    }
    rows.replaceChildren(
      ...r.groups
        .filter((g, i) => r.lit[i] && g.kind !== 'BACKDROP')
        .map((g) => {
          const label = groupLabel(ctx, g);
          const m = mix[g.key] ?? NO_MIX;
          const intensity = slider({ value: m.intensity, min: 0, max: 4, step: 0.01, digits: 2, ariaLabel: `${label}: ${t('mix.intensity')}`, onChange: (v) => setMix(g.key, { intensity: v }) });
          const color = g.kind === 'ENVIRONMENT' ? null : colorField(m.color, (rgb) => setMix(g.key, { color: rgb }), `${label}: ${t('mix.color')}`);
          return h('div', { class: 'lm-row', 'data-group': g.key }, h('div', { class: 'lm-label', title: g.lights.map((id) => lightName(store.get(), id, getLang())).join(', ') }, label), intensity.el, color ? color.el : h('span', { class: 'lm-nocolor', title: t('mix.noColor') }));
        }),
    );
  };

  /** Which group each light belongs to. */
  const buildMembers = () => {
    const s = store.get();
    members.replaceChildren(
      ...s.studio.lights
        .filter((l) => l.enabled && l.power > 0)
        .map((l) => {
          const name = lightName(s, l.id, getLang());
          const choice = select(
            [{ value: '', label: t('mix.own') }, ...LIGHT_GROUP_KEYS.map((k) => ({ value: k, label: t('mix.group', { name: k }) }))],
            l.group ?? '',
            (v) => store.dispatch({ type: 'studio/setLight', id: l.id, patch: { group: v === '' ? undefined : (v as (typeof LIGHT_GROUP_KEYS)[number]) }, label: L('undo.lightGroup', { name: { en: lightName(s, l.id, 'en'), es: lightName(s, l.id, 'es') } }) }),
            `${name}: ${t('mix.membership')}`,
          );
          return h('div', { class: 'lm-row' }, h('div', { class: 'lm-label' }, name), choice.el);
        }),
    );
  };

  const keysOf = (groups: readonly LightGroup[]) => groups.map((g) => `${g.key}=${g.lights.join('+')}`).join('|');
  const renderBtn = h('button', { type: 'button', class: 'btn', 'data-mix': 'render', onclick: () => void run() }) as HTMLButtonElement;
  const resetBtn = h('button', { type: 'button', class: 'btn', 'data-mix': 'reset', onclick: () => ((mix = {}), buildRows(), refresh()) }, t('mix.reset')) as HTMLButtonElement;
  const pngBtn = h('button', { type: 'button', class: 'btn', 'data-mix': 'png', onclick: () => void save('PNG') }, t('mix.savePng')) as HTMLButtonElement;
  const exrBtn = h('button', { type: 'button', class: 'btn', 'data-mix': 'exr', 'data-tip': t('mix.saveGroupsTip'), onclick: () => void save('GROUPS') }, t('mix.saveGroups')) as HTMLButtonElement;
  const studioBtn = h(
    'button',
    { type: 'button', class: 'btn', 'data-mix': 'studio', 'data-tip': t('mix.saveStudioTip'), onclick: () => namePrompt(saveHost, { label: t('mix.saveStudio'), initial: t('mix.studioName'), onSave: (name) => render && cmd.saveMixedStudio(ctx, name, applyMix(store.get(), render.groups, mix)) }) },
    t('mix.saveStudio'),
  ) as HTMLButtonElement;
  const applyBtn = h('button', { type: 'button', class: 'btn btn-primary', 'data-mix': 'apply', onclick: () => apply() }, t('mix.apply')) as HTMLButtonElement;

  /** The scene is the one rendered: its lights may be given the mix. */
  const current = () => render !== null && store.get().studio.lights === render.lights && store.get().environment === render.environment && store.get().materials === render.materials;

  function sync(): void {
    const busy = abort !== null;
    const neutral = !render || isNeutral(render.groups, mix);
    renderBtn.textContent = t(busy ? 'mix.stop' : render ? 'mix.renderAgain' : 'mix.render');
    renderBtn.disabled = ui.get().engineInfo?.lightGroups !== true;
    resetBtn.disabled = neutral;
    pngBtn.disabled = exrBtn.disabled = !render;
    applyBtn.disabled = studioBtn.disabled = busy || neutral || !current();
    if (busy) return;
    if (ui.get().engineInfo?.lightGroups !== true) status.textContent = t('mix.oldEngine');
    else if (!render) status.textContent = t('mix.hint');
    else if (!current()) status.textContent = t('mix.changed');
    else status.textContent = t('mix.ready', { w: render.width, h: render.height, n: formatNumber(render.samples, getLang(), 0) });
  }

  async function run(): Promise<void> {
    if (abort) {
      abort.abort();
      return;
    }
    const mine = new AbortController();
    abort = mine;
    sync();
    const r = store.get().render;
    const k = Math.min(1, MIX_LONG_SIDE / Math.max(r.width, r.height));
    const before = render ? keysOf(render.groups) : null;
    try {
      const done = await services.lightMix({
        width: Math.max(1, Math.round(r.width * k)),
        height: Math.max(1, Math.round(r.height * k)),
        samples: MIX_SAMPLES,
        signal: mine.signal,
        onProgress: (p) => (status.textContent = t('mix.rendering', { p: formatNumber(p * 100, getLang(), 0) })),
      });
      if (mine.signal.aborted) return;
      render = done;
      if (before !== null && before !== keysOf(done.groups)) mix = {};
    } catch (err) {
      if (!mine.signal.aborted) ctx.ui.toast(t('mix.failed', { reason: err instanceof Error ? err.message : String(err) }));
    } finally {
      abort = null;
      buildRows();
      refresh();
    }
  }

  async function save(what: 'PNG' | 'GROUPS'): Promise<void> {
    if (!render) return;
    for (const f of what === 'PNG' ? [await render.png(mix)] : render.groupFiles()) await services.files.save({ kind: 'DOWNLOADS' }, f.name, f.blob);
  }

  function apply(): void {
    if (!render || !current()) return;
    store.dispatch({ type: 'studio/applyMix', groups: render.groups, mix, label: L('undo.lightMix') });
    cmd.closeLightMix(ctx);
  }

  scope.watch(
    (s, u) => [s.studio.lights, s.environment, s.materials, u.engineInfo] as const,
    () => {
      buildMembers();
      sync();
    },
    (a, b) => a.every((v, i) => v === b[i]),
  );
  buildRows();
  buildMembers();
  sync();

  const win = h(
    'div',
    { class: 'rw lm', role: 'dialog', 'aria-modal': 'false', 'aria-label': t('mix.title'), tabindex: -1, 'data-light-mix': '' },
    h('div', { class: 'rw-titlebar' }, h('span', { class: 'rw-title-text' }, t('mix.title')), h('span', { style: 'flex:1' }), h('button', { type: 'button', class: 'icon-btn', 'aria-label': t('common.close'), onclick: () => cmd.closeLightMix(ctx) }, icon('close'))),
    h('div', { class: 'lm-body' }, h('div', { class: 'lm-view' }, canvas), h('div', { class: 'lm-side' }, rows, h('div', { class: 'subhead' }, t('mix.membership')), members)),
    h('div', { class: 'lm-foot' }, status, saveHost, h('div', { class: 'lm-actions' }, renderBtn, resetBtn, pngBtn, exrBtn, studioBtn, applyBtn)),
  );
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== 'Escape' || e.defaultPrevented || isTyping(e) || document.querySelector('.floating')) return;
    e.preventDefault();
    e.stopPropagation();
    cmd.closeLightMix(ctx);
  };
  document.addEventListener('keydown', onKey, true);
  scope.onDispose(() => document.removeEventListener('keydown', onKey, true));
  requestAnimationFrame(() => win.focus({ preventScroll: true }));
  // Nothing is rendered until it is asked for: the groups depend on who belongs to each.
  return h('div', {}, h('div', { class: 'rw-backdrop' }), win);
}
