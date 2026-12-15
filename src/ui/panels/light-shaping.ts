// L11: the shape of a light's emission in its inspector: the profile of a panel (the feather, the hot centre, the barn doors
// and the egg-crate grid) or of a spot (the hot centre), a gobo it projects (a catalogue pattern or an image of the person's,
// how wide, how deep, turned, soft), and the flags and reflectors to place for it. Every change is a `studio/setLight` action,
// so it is undoable; a card is a primitive part added with the flag's camera visibility, in one undo step.

import { GOBOS } from '../../data/gobos';
import { LIGHT_CARDS, LIGHT_CARD_KINDS, placeLightCard, type LightCardKind } from '../../core/light-cards';
import { newGobo, type LightGobo, type LightProfile } from '../../core/light-shaping';
import type { LightInstance } from '../../core/lighting';
import { field, numberField, select } from '../components/controls';
import { h, icon } from '../dom';
import { lightName } from '../names';
import { L, getLang, t } from '../strings';
import type { Ctx, Scope } from '../reactive';
import { readTextureFile } from '../texture-commands';

const IMPORTED = '@file';
const NONE = '';

/** A light that is a flat panel (not a sphere): what the feather, the barn doors and the grid shape. */
const isPanel = (l: LightInstance | undefined): boolean => l?.type === 'AREA' && l.shape !== 'SPHERE';

/** The flag or reflector `kind` for light `id`: a plane of a card material placed for it, hidden to the camera, one undo step. */
export function addLightCard(ctx: Ctx, id: string, kind: LightCardKind): void {
  const { store } = ctx;
  const state = store.get();
  const light = state.studio.lights.find((l) => l.id === id);
  if (!light) return;
  const spec = LIGHT_CARDS[kind];
  const place = placeLightCard(state, light, kind);
  const name = getLang() === 'es' ? spec.label.es : spec.label.en;
  store.transaction(L('undo.addPrimitive', { name: { en: spec.label.en, es: spec.label.es } }), () => {
    store.dispatch({ type: 'scene/addPrimitive', kind: 'PLANE', params: place.params, position: place.position, rotation: place.rotation, name, material: place.material });
    const added = store.get().selection.ids[0];
    if (added) store.dispatch({ type: 'scene/setCameraHidden', ids: [added], hidden: true });
  });
}

/** The shape of light `id`: profile, gobo and cards. */
export function lightShapingControl(ctx: Ctx, scope: Scope, id: string): HTMLElement {
  const { store } = ctx;
  const name = () => ({ en: lightName(store.get(), id, 'en'), es: lightName(store.get(), id, 'es') });
  const cur = (): LightInstance | undefined => store.get().studio.lights.find((l) => l.id === id);
  const l0 = cur();
  const set = (patch: Partial<LightInstance>, g?: string) => store.dispatch({ type: 'studio/setLight', id, patch, gesture: g, label: L('undo.editLight', { name: name() }) });
  const prof = (patch: Partial<LightProfile>, g?: string) => {
    const next: LightProfile = { ...(cur()?.profile ?? {}), ...patch };
    const any = (next.edge ?? 0) > 0 || (next.hot ?? 0) > 0 || (next.barn ?? 0) > 0 || (next.grid ?? 0) > 0;
    set({ profile: any ? next : undefined }, g);
  };
  const pct = (key: 'edge' | 'hot' | 'barnSoft', label: string) =>
    numberField({ value: Math.round((l0?.profile?.[key] ?? 0) * 100), min: 0, max: 100, step: 1, unit: '%', ariaLabel: label, onChange: (v, g) => prof({ [key]: v / 100 }, g) });
  const deg = (key: 'barn' | 'grid', label: string) =>
    numberField({ value: l0?.profile?.[key] ?? 0, min: 0, max: 89, step: 1, unit: '°', ariaLabel: label, onChange: (v, g) => prof({ [key]: v > 0 && v < 10 ? 10 : v }, g) });
  const edge = pct('edge', t('lightShape.edge'));
  const hot = pct('hot', t('lightShape.hot'));
  const barn = deg('barn', t('lightShape.barn'));
  const barnSoft = pct('barnSoft', t('lightShape.barnSoft'));
  const grid = deg('grid', t('lightShape.grid'));

  // The gobo.
  const gobo = (patch: Partial<LightGobo>, g?: string) => {
    const base = cur()?.gobo;
    if (!base) return;
    set({ gobo: { ...base, ...patch } }, g);
  };
  const catalogue = [{ value: NONE, label: t('lightShape.goboNone') }, ...GOBOS.map((g) => ({ value: g.id, label: getLang() === 'es' ? g.label.es : g.label.en })), { value: IMPORTED, label: t('lightShape.goboFile') }];
  const pick = select(
    catalogue,
    l0?.gobo?.asset ?? (l0?.gobo?.image ? IMPORTED : NONE),
    (v) => {
      if (v === NONE) return set({ gobo: undefined });
      if (v === IMPORTED) return void importGobo();
      // (main.ts reads the picture as the light names it: ui never imports io.)
      const keep = cur()?.gobo;
      set({ gobo: { ...(keep ?? newGobo({}, cur()?.type === 'SPOT' ? Math.round(cur()?.spread ?? 40) : 40)), asset: v, image: undefined } });
    },
    t('lightShape.gobo'),
  );
  const importGobo = async () => {
    const ref = await readTextureFile(ctx);
    if (!ref) return void pick.set(cur()?.gobo?.asset ?? (cur()?.gobo?.image ? IMPORTED : NONE));
    const keep = cur()?.gobo;
    set({ gobo: { ...(keep ?? newGobo({}, cur()?.type === 'SPOT' ? Math.round(cur()?.spread ?? 40) : 40)), asset: undefined, image: ref } });
  };
  const fov = numberField({ value: l0?.gobo?.fov ?? 40, min: 10, max: 170, step: 1, unit: '°', ariaLabel: t('lightShape.goboFov'), onChange: (v, g) => gobo({ fov: v }, g) });
  const depth = numberField({ value: l0?.gobo?.depth ?? 1, min: 0, max: 10, step: 0.1, digits: 1, ariaLabel: t('lightShape.goboDepth'), onChange: (v, g) => gobo({ depth: v }, g) });
  const rotation = numberField({ value: l0?.gobo?.rotation ?? 0, min: -180, max: 180, step: 1, unit: '°', ariaLabel: t('lightShape.goboRotation'), onChange: (v, g) => gobo({ rotation: v }, g) });
  const blur = numberField({ value: Math.round((l0?.gobo?.blur ?? 0) * 100), min: 0, max: 100, step: 1, unit: '%', ariaLabel: t('lightShape.goboBlur'), onChange: (v, g) => gobo({ blur: v / 100 }, g) });

  const aux = (text: string) => h('div', { class: 'note', style: 'padding-left:112px;margin-top:-4px' }, text);
  const panelRows = h('div', { class: 'stack', 'data-field': 'light-profile-panel' }, field(t('lightShape.edge'), edge.el), field(t('lightShape.barn'), barn.el), field(t('lightShape.barnSoft'), barnSoft.el), field(t('lightShape.grid'), grid.el), aux(t('lightShape.profileAux')));
  const depthRow = field(t('lightShape.goboDepth'), depth.el);
  const goboRows = h('div', { class: 'stack', 'data-field': 'light-gobo-rows' }, field(t('lightShape.goboFov'), fov.el), depthRow, field(t('lightShape.goboRotation'), rotation.el), field(t('lightShape.goboBlur'), blur.el));
  const hotRow = field(t('lightShape.hot'), hot.el);
  const goboBlock = h('div', { class: 'stack', 'data-field': 'light-gobo' }, field(t('lightShape.gobo'), pick.el), aux(t('lightShape.goboAux')), goboRows);
  const cards = h(
    'div',
    { class: 'row', style: 'flex-wrap:wrap', 'data-field': 'light-cards' },
    ...LIGHT_CARD_KINDS.map((kind) => {
      const spec = LIGHT_CARDS[kind];
      return h('button', { type: 'button', class: 'btn', 'data-action': `light.card.${kind.toLowerCase()}`, 'data-tip': getLang() === 'es' ? spec.aux.es : spec.aux.en, onclick: () => addLightCard(ctx, id, kind) }, icon('plus', 14), getLang() === 'es' ? spec.label.es : spec.label.en);
    }),
  );
  scope.watch(
    (s) => s.studio.lights.find((x) => x.id === id),
    (l) => {
      if (!l) return;
      const panel = isPanel(l);
      const shaped = l.type === 'SPOT' || panel;
      edge.set(Math.round((l.profile?.edge ?? 0) * 100));
      hot.set(Math.round((l.profile?.hot ?? 0) * 100));
      barn.set(l.profile?.barn ?? 0);
      barnSoft.set(Math.round((l.profile?.barnSoft ?? 0) * 100));
      grid.set(l.profile?.grid ?? 0);
      pick.set(l.gobo?.asset ?? (l.gobo?.image ? IMPORTED : NONE));
      fov.set(l.gobo?.fov ?? 40);
      depth.set(l.gobo?.depth ?? 1);
      rotation.set(l.gobo?.rotation ?? 0);
      blur.set(Math.round((l.gobo?.blur ?? 0) * 100));
      panelRows.style.display = panel ? '' : 'none';
      hotRow.style.display = shaped ? '' : 'none';
      goboBlock.style.display = shaped ? '' : 'none';
      goboRows.style.display = l.gobo ? '' : 'none';
      depthRow.style.display = panel ? '' : 'none';
    },
  );
  return h(
    'div',
    { class: 'stack', 'data-field': 'light-shaping' },
    h('div', { class: 'field-label' }, t('lightShape.title')),
    hotRow,
    panelRows,
    goboBlock,
    h('div', { class: 'field-label' }, t('lightShape.cards')),
    cards,
    h('p', { class: 'note', style: 'margin:0' }, t('lightShape.cardsAux')),
  );
}
