// L8: the fine control of a light in its inspector: the diffuse and specular weights, light linking and shadow
// linking by part, the flicker, and the solo toggle (here and in the Tune lights list). Every change is a
// `studio/setLight` action, so it is undoable; the solo is interface state, which is not.

import { FLICKER_DEFAULTS, toggleSolo, togglePart, type PartLink } from '../../core/light-links';
import type { LightInstance } from '../../core/lighting';
import { allParts, type NodeId } from '../../core/scene';
import { field, numberField, segmented, toggle } from '../components/controls';
import { h, icon } from '../dom';
import { lightName } from '../names';
import { dynamic, type Ctx, type Scope } from '../reactive';
import { L, getLang, t } from '../strings';

type LinkKey = 'link' | 'shadowLink';
type Mode = 'all' | 'include' | 'exclude';

const modeOf = (l: PartLink | undefined): Mode => (l ? l.mode : 'all');

/** One link editor: the mode (all, only these, all but these) and, beyond `all`, a row per part and the studio floor. */
function linkEditor(ctx: Ctx, scope: Scope, id: string, key: LinkKey, label: string): HTMLElement {
  const { store } = ctx;
  const name = () => ({ en: lightName(store.get(), id, 'en'), es: lightName(store.get(), id, 'es') });
  const cur = (): LightInstance | undefined => store.get().studio.lights.find((l) => l.id === id);
  const set = (link: PartLink | undefined) => store.dispatch({ type: 'studio/setLight', id, patch: { [key]: link }, label: L('undo.editLight', { name: name() }) });
  const mode = segmented(
    [
      { value: 'all' as Mode, label: t('lightFine.all') },
      { value: 'include' as Mode, label: t('lightFine.only') },
      { value: 'exclude' as Mode, label: t('lightFine.except') },
    ],
    modeOf(cur()?.[key]),
    (v) => {
      const l = cur()?.[key];
      if (v === 'all') set(undefined);
      else set({ mode: v, parts: l?.parts ?? [], ...(l?.floor ? { floor: true } : {}) });
    },
    { full: true, ariaLabel: label },
  );
  const list = dynamic(
    scope,
    (s) => {
      const l = s.studio.lights.find((x) => x.id === id)?.[key];
      return l ? `${l.mode}|${l.floor ? 'F' : ''}|${l.parts.join(',')}|${allParts(s).map((p) => `${p}:${s.scene.nodes[p]?.name}`).join(',')}` : '';
    },
    () => {
      const s = store.get();
      const l = s.studio.lights.find((x) => x.id === id)?.[key];
      if (!l) return h('div');
      const row = (text: string, on: boolean, flip: (v: boolean) => void, data: string) => {
        const box = h('input', { type: 'checkbox', 'data-link-part': data }) as HTMLInputElement;
        box.checked = on;
        box.addEventListener('change', () => flip(box.checked));
        return h('label', { class: 'row', style: 'gap:8px;align-items:center' }, box, h('span', null, text));
      };
      const parts = allParts(s);
      const rows = [
        row(t('lightFine.floor'), l.floor === true, (v) => set(togglePart(cur()?.[key], 'FLOOR', v)), 'FLOOR'),
        ...parts.map((p) => row(s.scene.nodes[p]?.name ?? p, l.parts.includes(p), (v) => set(togglePart(cur()?.[key], p as NodeId, v)), p)),
      ];
      return h('div', { class: 'stack', style: 'max-height:160px;overflow:auto;padding-left:4px', 'data-field': `${key}-parts` }, ...(parts.length === 0 ? [h('div', { class: 'note' }, t('lightFine.noParts'))] : []), ...rows);
    },
  );
  scope.watch(
    (s) => modeOf(s.studio.lights.find((x) => x.id === id)?.[key]),
    (m) => mode.set(m),
  );
  return h('div', { class: 'stack', 'data-field': key }, field(label, mode.el), list);
}

/** The solo switch of light `id`, for the inspector and for the Tune lights list. */
export function soloToggle(ctx: Ctx, scope: Scope, id: string): HTMLElement {
  const { ui } = ctx;
  const sw = toggle(ui.get().solo?.lights.includes(id) === true, (v) => ui.set({ solo: toggleSolo(ui.get().solo, id, v) }), t('solo.light'));
  sw.el.setAttribute('data-action', 'light.solo');
  sw.el.setAttribute('data-tip', t('solo.lightAux'));
  scope.watch(
    (_s, u) => u.solo?.lights.includes(id) === true,
    (on) => sw.set(on),
  );
  return sw.el;
}

/** The solo's own controls, under the lights list: the environment, the render, and the end of it. Hidden without a solo. */
export function soloBar(ctx: Ctx, scope: Scope): HTMLElement {
  const { ui, store } = ctx;
  const env = toggle(ui.get().solo?.environment === true, (v) => ui.get().solo && ui.set({ solo: { ...ui.get().solo!, environment: v } }), t('solo.environment'));
  const render = toggle(ui.get().soloInRender, (v) => ui.set({ soloInRender: v }), t('solo.render'));
  const end = h('button', { type: 'button', class: 'btn', 'data-action': 'solo.clear', onclick: () => ui.set({ solo: null }) }, icon('close', 14), t('solo.clear'));
  const note = h('div', { class: 'note' });
  const bar = h(
    'div',
    { class: 'stack', 'data-field': 'solo-bar', style: 'display:none' },
    note,
    h('div', { class: 'row', style: 'justify-content:space-between' }, h('span', { class: 'field-label' }, t('solo.environment')), env.el),
    h('div', { class: 'row', style: 'justify-content:space-between' }, h('span', { class: 'field-label' }, t('solo.render')), render.el),
    end,
  );
  scope.watch(
    (s, u) => [u.solo, u.soloInRender, s.studio.lights.length] as const,
    ([solo, inRender, all]) => {
      bar.style.display = solo ? '' : 'none';
      if (!solo) return;
      env.set(solo.environment);
      render.set(inRender);
      note.textContent = t('solo.active', { n: solo.lights.length, all });
    },
    (a, b) => a[0] === b[0] && a[1] === b[1] && a[2] === b[2],
  );
  void store;
  return bar;
}

/** The fine control of light `id`: weights, links, flicker and solo. */
export function lightFineControl(ctx: Ctx, scope: Scope, id: string): HTMLElement {
  const { store } = ctx;
  const name = () => ({ en: lightName(store.get(), id, 'en'), es: lightName(store.get(), id, 'es') });
  const cur = (): LightInstance | undefined => store.get().studio.lights.find((l) => l.id === id);
  const l0 = cur();
  const set = (patch: Partial<LightInstance>, g?: string) => store.dispatch({ type: 'studio/setLight', id, patch, gesture: g, label: L('undo.editLight', { name: name() }) });
  const pct = (key: 'diffuse' | 'specular', label: string) =>
    numberField({
      value: Math.round((l0?.[key] ?? 1) * 100),
      min: 0,
      max: 100,
      step: 1,
      unit: '%',
      ariaLabel: label,
      onChange: (v, g) => set({ [key]: v >= 100 ? undefined : v / 100 }, g),
    });
  const diffuse = pct('diffuse', t('lightFine.diffuse'));
  const specular = pct('specular', t('lightFine.specular'));
  const fl = (patch: Partial<NonNullable<LightInstance['flicker']>>, g?: string) => {
    const base = cur()?.flicker ?? { ...FLICKER_DEFAULTS, amount: 0 };
    const next = { ...base, ...patch };
    set({ flicker: next.amount > 0 ? next : undefined }, g);
  };
  const amount = numberField({ value: Math.round((l0?.flicker?.amount ?? 0) * 100), min: 0, max: 100, step: 1, unit: '%', ariaLabel: t('lightFine.flickerAmount'), onChange: (v, g) => fl({ amount: v / 100, ...(cur()?.flicker ? {} : { rate: FLICKER_DEFAULTS.rate, seed: FLICKER_DEFAULTS.seed }) }, g) });
  const rate = numberField({ value: l0?.flicker?.rate ?? FLICKER_DEFAULTS.rate, min: 0.1, max: 60, step: 0.5, unit: 'Hz', digits: 1, ariaLabel: t('lightFine.flickerRate'), onChange: (v, g) => cur()?.flicker && fl({ rate: v }, g) });
  const seed = numberField({ value: l0?.flicker?.seed ?? FLICKER_DEFAULTS.seed, min: 0, max: 9999, step: 1, ariaLabel: t('lightFine.flickerSeed'), onChange: (v, g) => cur()?.flicker && fl({ seed: Math.round(v) }, g) });
  scope.watch(
    (s) => s.studio.lights.find((x) => x.id === id),
    (l) => {
      if (!l) return;
      diffuse.set(Math.round((l.diffuse ?? 1) * 100));
      specular.set(Math.round((l.specular ?? 1) * 100));
      amount.set(Math.round((l.flicker?.amount ?? 0) * 100));
      rate.set(l.flicker?.rate ?? FLICKER_DEFAULTS.rate);
      seed.set(l.flicker?.seed ?? FLICKER_DEFAULTS.seed);
    },
  );
  const aux = (text: string) => h('div', { class: 'note', style: 'padding-left:112px;margin-top:-4px' }, text);
  void getLang;
  return h(
    'div',
    { class: 'stack', 'data-field': 'light-fine' },
    h('div', { class: 'field-label' }, t('lightFine.title')),
    field(t('lightFine.diffuse'), diffuse.el),
    field(t('lightFine.specular'), specular.el),
    aux(t('lightFine.weightsAux')),
    linkEditor(ctx, scope, id, 'link', t('lightFine.lights')),
    linkEditor(ctx, scope, id, 'shadowLink', t('lightFine.shadows')),
    aux(t('lightFine.linkAux')),
    field(t('lightFine.flickerAmount'), amount.el),
    field(t('lightFine.flickerRate'), rate.el),
    field(t('lightFine.flickerSeed'), seed.el),
    aux(t('lightFine.flickerAux')),
    field(t('solo.light'), soloToggle(ctx, scope, id)),
  );
}
