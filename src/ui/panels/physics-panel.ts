// The Physics workspace's panels (phase WS4, UI.md §2.5).
//
// `physicsPanel` is the workspace's right panel, in place of the inspector: the physics of what is selected and
// nothing else. With parts selected: what they behave like (a row of presets that set density, friction and bounciness
// in one click, and From the material to give them back), then the Physics section itself (the role, the numbers, the
// cloth's fields, the weather) and, for a liquid, its Liquid section. With nothing selected: the simulation as a whole:
// how long a run lasts, the two setups of the scene (everything falls, nothing moves) and the scene's weather.
//
// `simulationTable` is under the transport in the dock: what takes part in the simulation, one row each (the bodies
// that fall with their numbers, the cloth with its fabric, the liquids and their sources, and how many parts stay
// still for them to land on); a click selects the row's part, so the panel edits it. `physicsActions` is the row of
// what can be done with the selection: drop it, drape cloth over it, make it cloth, a liquid or a source of one.

import { convertible } from '../../core/liquid';
import { simulationOverview } from '../../core/physics-overview';
import { partsToDrop, nodesThatMove } from '../../core/physics-overview';
import { physicsOf } from '../../core/physics';
import { partsUnder, selectedNodes, type NodeId } from '../../core/scene';
import { fabricPreset } from '../../data/fabrics';
import { LIQUID_PRESETS, liquidPreset } from '../../data/liquids';
import { BODY_PRESETS, SIMULATION_LIMITS } from '../../data/physics';
import { simulateAsCloth } from '../cloth-material';
import { field, numberField } from '../components/controls';
import { section } from '../components/section';
import { openMenu } from '../components/widgets';
import { h, icon } from '../dom';
import { convertToLiquid, convertToSource } from '../liquid';
import * as phys from '../physics';
import * as setup from '../physics-setup';
import { dynamic, shallowEq, type Ctx, type Scope } from '../reactive';
import { formatNumber, getLang, lbl, t } from '../strings';
import { ambientSection } from './insp-ambient';
import { liquidSection } from './insp-liquid';
import { physicsSection } from './insp-physics';

const n = (v: number, digits = 2) => formatNumber(v, getLang(), digits);

/** The scene's selection as the nodes the panel edits: parts, groups and models. */
function picked(ctx: Ctx): NodeId[] {
  const s = ctx.store.get();
  return selectedNodes(s).filter((id) => ['PART', 'GROUP', 'MODEL'].includes(s.scene.nodes[id]?.kind ?? ''));
}

function presets(ctx: Ctx, scope: Scope, ids: NodeId[]): HTMLElement {
  const { store } = ctx;
  const buttons = BODY_PRESETS.map((p) =>
    h(
      'button',
      { type: 'button', class: 'body-preset', 'aria-pressed': 'false', 'data-preset': p.key, 'data-tip': t('physw.presetTip', { density: n(p.density, 0), friction: n(p.friction), bounciness: n(p.bounciness) }), onclick: () => setup.applyBodyPreset(ctx, ids, p.key) },
      lbl(p.label),
    ),
  );
  const own = h('button', { type: 'button', class: 'btn btn-block', 'data-action': 'physw.fromMaterial', 'data-tip': t('physw.fromMaterialTip'), onclick: () => setup.clearBody(ctx, ids) }, t('physw.fromMaterial'));
  scope.watch(
    (s) => s.scene.nodes,
    () => {
      const p = physicsOf(store.get().scene.nodes[ids[0]]);
      // The preset whose three numbers the first of the selection has as its own.
      const key = BODY_PRESETS.find((x) => p.density === x.density && p.friction === x.friction && p.bounciness === x.bounciness)?.key ?? null;
      buttons.forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.preset === key)));
      own.toggleAttribute('disabled', p.density === undefined && p.friction === undefined && p.bounciness === undefined);
    },
  );
  return section(ctx, 'physw-presets', t('physw.behaves'), h('div', { class: 'stack' }, h('div', { class: 'body-presets', role: 'group', 'aria-label': t('physw.behaves') }, ...buttons), own, h('p', { class: 'note', style: 'margin:0' }, t('physw.behavesNote'))));
}

function selectionView(ctx: Ctx, scope: Scope, ids: NodeId[]): HTMLElement {
  const nodes = ctx.store.get().scene.nodes;
  const liquids = ids.every((id) => nodes[id]?.liquid);
  return h('div', { class: 'physw-panel', 'data-physw': 'selection' }, liquids ? liquidSection(ctx, scope, ids) : presets(ctx, scope, ids), physicsSection(ctx, scope, ids));
}

function worldView(ctx: Ctx, scope: Scope): HTMLElement {
  const { store, ui } = ctx;
  const lim = SIMULATION_LIMITS.seconds;
  const seconds = numberField({ value: store.get().simulation.seconds, min: lim.min, max: lim.max, step: 1, digits: 0, unit: 's', ariaLabel: t('physw.stopAfter'), onChange: (v, g) => setup.setRunSeconds(ctx, v, g ?? 'physw:seconds') });
  scope.watch((s) => s.simulation.seconds, (v) => seconds.set(v));
  const stop = field(t('physw.stopAfter'), seconds.el);
  stop.setAttribute('data-tip', t('physw.stopAfterTip'));
  stop.setAttribute('data-field', 'physw.stopAfter');

  const fall = h('button', { type: 'button', class: 'btn btn-block', 'data-action': 'physw.allFall', onclick: () => ui.toast(t('physw.allFallDone', { n: setup.everythingFalls(ctx) })) }, icon('drop', 14), t('physw.allFall'));
  const still = h('button', { type: 'button', class: 'btn btn-block', 'data-action': 'physw.noneMove', onclick: () => ui.toast(t('physw.noneMoveDone', { n: setup.nothingMoves(ctx) })) }, icon('stop', 14), t('physw.noneMove'));
  const fallNote = h('p', { class: 'note', style: 'margin:0', 'data-field': 'physw.allFallNote' });
  scope.watch(
    (s) => [s.scene.nodes, s.scene.roots] as const,
    () => {
      const s = store.get();
      const can = partsToDrop(s).length;
      const moving = nodesThatMove(s).length;
      fall.toggleAttribute('disabled', can === 0);
      still.toggleAttribute('disabled', moving === 0);
      fallNote.textContent = t('physw.setupsNote', { can, moving });
    },
    (a, b) => a[0] === b[0] && a[1] === b[1],
  );
  return h(
    'div',
    { class: 'physw-panel', 'data-physw': 'world' },
    h('p', { class: 'note physw-intro' }, t('physw.worldNote')),
    section(ctx, 'physw-run', t('physw.secRun'), h('div', { class: 'stack' }, stop, h('p', { class: 'note', style: 'margin:0' }, t('physw.stopAfterNote')))),
    section(ctx, 'physw-setups', t('physw.secSetups'), h('div', { class: 'stack' }, fall, still, fallNote)),
    ambientSection(ctx, scope),
  );
}

/** The Physics workspace's right panel. */
export function physicsPanel(ctx: Ctx, scope: Scope): HTMLElement {
  return dynamic(
    scope,
    (s) => {
      const ids = picked(ctx);
      // A liquid has its own section in place of the presets: the key says which the selection is.
      return ids.length > 0 ? `${ids.every((id) => s.scene.nodes[id]?.liquid) ? 'l' : 'p'}:${ids.join(',')}` : '';
    },
    (sc, key) => (key ? selectionView(ctx, sc, key.slice(2).split(',')) : worldView(ctx, sc)),
    undefined,
    'div',
    'physw',
  );
}

/** What can be done with the selection, as a row of the dock. */
export function physicsActions(ctx: Ctx, scope: Scope): HTMLElement {
  const { store } = ctx;
  const btn = (action: string, label: string, tip: string, run: () => void, ic?: Parameters<typeof icon>[0]) => h('button', { type: 'button', class: 'btn', 'data-action': action, 'data-tip': tip, onclick: run }, ic ? icon(ic, 14) : null, h('span', null, label)) as HTMLButtonElement;
  const drop = btn('physw.drop', t('ops.drop'), t('ops.dropAux'), () => phys.drop(ctx, picked(ctx)), 'drop');
  const drape = btn('physw.drape', t('ops.drape'), t('ops.drapeAux'), () => phys.drape(ctx, picked(ctx)));
  const cloth = btn('physw.asCloth', t('ops.asCloth'), t('ops.asClothAux'), () => simulateAsCloth(ctx, picked(ctx)));
  const menu = (action: string, label: string, tip: string, run: (preset: string) => void) => {
    const b = h('button', { type: 'button', class: 'btn', 'data-action': action, 'data-tip': tip, 'aria-haspopup': 'menu' }, h('span', null, label), icon('chevronDown', 12)) as HTMLButtonElement;
    b.addEventListener('click', () => openMenu(b, LIQUID_PRESETS.map((p) => ({ label: lbl(p.label), run: () => run(p.key) }))));
    return b;
  };
  const liquid = menu('physw.toLiquid', t('ops.toLiquid'), t('ops.toLiquidAux'), (p) => convertToLiquid(ctx, picked(ctx), p));
  const source = menu('physw.toSource', t('ops.toSource'), t('ops.toSourceAux'), (p) => convertToSource(ctx, picked(ctx), p));
  const what = h('span', { class: 'aux physw-what', 'data-field': 'physw.selection' });
  scope.watch(
    (s) => [s.selection.ids, s.scene.nodes] as const,
    () => {
      const s = store.get();
      const ids = picked(ctx);
      const parts = partsUnder(s, ids).length > 0;
      const wet = convertible(s, ids).length > 0;
      drop.disabled = !parts;
      drape.disabled = !parts;
      cloth.disabled = !parts;
      liquid.disabled = !wet;
      source.disabled = !wet;
      what.textContent = ids.length === 0 ? t('physw.selectFirst') : ids.length === 1 ? (s.scene.nodes[ids[0]]?.name ?? '') : t('inspector.parts', { n: ids.length });
    },
    (a, b) => a[0] === b[0] && a[1] === b[1],
  );
  return h('div', { class: 'physw-actions', role: 'toolbar', 'aria-label': t('physw.actions') }, what, drop, drape, cloth, liquid, source);
}

/** What takes part in the simulation, one row each. */
export function simulationTable(ctx: Ctx, scope: Scope): HTMLElement {
  const { store } = ctx;
  const host = h('div', { class: 'physw-table', 'data-field': 'physw.table' });
  const row = (id: NodeId, kind: string, name: string, cells: string[], selected: boolean) =>
    h(
      'button',
      { type: 'button', class: `physw-row${selected ? ' is-selected' : ''}`, 'data-row': id, 'data-kind': kind, onclick: () => setup.pickRow(ctx, id) },
      h('span', { class: 'physw-name' }, name),
      ...cells.map((c) => h('span', { class: 'aux tabular physw-cell' }, c)),
    );
  const group = (key: string, title: string, count: number, head: string[], rows: HTMLElement[], empty: string) =>
    h(
      'div',
      { class: 'physw-group', 'data-group': key },
      h('div', { class: 'physw-group-head' }, h('span', { class: 'field-label', style: 'font-weight:600' }, title), h('span', { class: 'aux tabular' }, String(count)), ...head.map((c) => h('span', { class: 'aux physw-cell' }, c))),
      ...(rows.length > 0 ? rows : [h('p', { class: 'note physw-none' }, empty)]),
    );
  scope.watch(
    (s) => [s.scene.nodes, s.scene.roots, s.materials, s.selection.ids] as const,
    () => {
      const s = store.get();
      const o = simulationOverview(s);
      const sel = new Set(s.selection.ids);
      host.replaceChildren(
        group(
          'bodies',
          t('physw.bodies'),
          o.bodies.length,
          [t('phys.density'), t('phys.friction'), t('phys.bounciness')],
          o.bodies.map((b) => {
            const preset = BODY_PRESETS.find((p) => p.key === b.preset);
            return row(b.id, 'body', `${b.name}${b.parts > 1 ? ` · ${t('inspector.parts', { n: b.parts })}` : ''}${preset ? ` · ${lbl(preset.label)}` : ''}`, [`${n(b.density, 0)} kg/m³`, n(b.friction), n(b.bounciness)], sel.has(b.id));
          }),
          t('physw.noBodies'),
        ),
        group(
          'cloth',
          t('physw.cloth'),
          o.cloth.length,
          [t('physw.fabric'), t('physw.weight'), ''],
          o.cloth.map((c) => row(c.id, 'cloth', c.name, [lbl(fabricPreset(c.fabric).label), `${n(c.weightGsm, 0)} g/m²`, ''], sel.has(c.id))),
          t('physw.noCloth'),
        ),
        group(
          'liquids',
          t('physw.liquids'),
          o.liquids.length,
          [t('physw.liquid'), t('physw.flow'), ''],
          o.liquids.map((l) => row(l.id, l.source ? 'source' : 'liquid', l.name, [lbl(liquidPreset(l.preset)?.label ?? { en: l.preset, es: l.preset }), l.source && l.flowLpm !== null ? `${n(l.flowLpm)} L/min` : t('physw.fills'), ''], sel.has(l.id))),
          t('physw.noLiquids'),
        ),
        h('p', { class: 'note physw-statics', 'data-field': 'physw.statics' }, t('physw.statics', { n: o.statics })),
      );
    },
    shallowEq,
  );
  return host;
}
