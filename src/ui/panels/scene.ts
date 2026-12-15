// Scene panel (UI.md §2.2): tabs Parts · Cameras · Lights · Studios.

import { lightSetup } from '../../data/light-setups';
import { showsVariant, variantChanges } from '../../core/variants';
import type { StudioItem } from '../../core/library';
import type { NodeId, SceneNode, SelectionLevel } from '../../core/scene';
import { ancestors, effectiveVisible, levelForKind, SELECTION_LEVELS } from '../../core/scene';
import { lightShares } from '../../core/lighting';
import { treeDropTarget } from '../../core/material-drop';
import * as cmd from '../commands';
import { segmented, textField, toggle } from '../components/controls';
import { libraryFoot, mineEmpty, mineRows, namePrompt, type MineSpec } from '../components/library';
import { registerDropZone } from '../components/material-drag';
import { confirmBox, openMenu, tabs, type MenuItems } from '../components/widgets';
import { partMenu } from './part-menu';
import type { PaintLayer } from '../../core/paint';
import * as paintCmd from '../paint-commands';
import { layerName } from './viewport-brush';
import { clipIcon } from './anim-tree';
import * as anim from '../anim-commands';
import { clipSentence, clipShort } from '../sentence';
import type { MotionClip } from '../../core/animation';
import { lightMenuItems, primitiveMenuItems } from './add-menu';
import { openScalePanel } from './scale-panel';
import { h, icon } from '../dom';
import type { IconName } from '../icons';
import { cameraName, dyn, lightName, materialName, studioLabel } from '../names';
import { dynamic, shallowEq, type Ctx, type Scope } from '../reactive';
import { kbdFor } from '../shortcuts';
import { L, formatNumber, getLang, lbl, t } from '../strings';
import type { SceneTab } from '../ui-state';

const TAB_ICONS: Record<SceneTab, IconName> = { parts: 'part', cameras: 'camera', lights: 'light', studios: 'studio', variants: 'variants' };
const TABS: readonly SceneTab[] = ['parts', 'cameras', 'lights', 'studios', 'variants'];
const KIND_ICON: Record<string, IconName> = { MODEL: 'model', GROUP: 'group', PART: 'part', LIGHT: 'light' };

/** Four-position level selector with shortcuts 1–4 (UI.md §4.1). */
export function levelSelector(ctx: Ctx, scope: Scope): HTMLElement {
  const ids = ['level.MODEL', 'level.GROUP', 'level.PART', 'level.FACES'];
  const seg = segmented<SelectionLevel>(
    SELECTION_LEVELS.map((l, i) => ({ value: l, label: t(dyn(`level.${l}`)), title: t(dyn(`level.tip.${l}`)) + ` · ${kbdFor(ids[i])}` })),
    ctx.store.get().selection.level,
    (l) => cmd.setLevel(ctx, l),
    { full: true, ariaLabel: t('level.title') },
  );
  scope.watch((s) => s.selection.level, (l) => seg.set(l));
  seg.el.setAttribute('data-guide', 'levels');
  return seg.el;
}

function treeRows(ctx: Ctx, scope: Scope): HTMLElement {
  const { store, ui } = ctx;
  const list = h('div', { class: 'tree', role: 'tree', 'aria-label': t('tab.parts') });
  let anchor: NodeId | null = null;
  let order: NodeId[] = [];

  const select = (node: SceneNode, e: MouseEvent) => {
    const level = levelForKind(node.kind);
    if (e.shiftKey && anchor && order.includes(anchor)) {
      const a = order.indexOf(anchor);
      const b = order.indexOf(node.id);
      const range = order.slice(Math.min(a, b), Math.max(a, b) + 1).filter((id) => store.get().scene.nodes[id]?.kind === node.kind);
      store.dispatch({ type: 'scene/select', ids: range, mode: 'set', level });
      return;
    }
    anchor = node.id;
    store.dispatch({ type: 'scene/select', ids: [node.id], mode: e.ctrlKey || e.metaKey ? 'toggle' : 'set', level });
  };

  // The full menu of UI.md §2.2 (phase U3), shared with the viewport.
  const contextMenu = (node: SceneNode, row: HTMLElement) => {
    const s = store.get();
    const ids = s.selection.ids.includes(node.id) ? s.selection.ids.filter((id) => s.scene.nodes[id]) : [node.id];
    openMenu(row, partMenu(ctx, ids, { rename: () => startRename(node.id), scale: () => openScalePanel(ctx, ids, row) }));
  };

  const startRename = (id: NodeId) => {
    const row = list.querySelector(`[data-id="${id}"]`);
    const nameEl = row?.querySelector('.tree-name');
    if (!nameEl) return;
    const f = textField(store.get().scene.nodes[id].name, (v) => cmd.renameNode(ctx, id, v), t('common.rename'));
    nameEl.replaceWith(f.el);
    f.el.focus();
    (f.el as HTMLInputElement).select();
    f.el.addEventListener('blur', () => rebuild());
  };

  const actionBtn = (ic: IconName, label: string, on: boolean, fn: () => void) =>
    h('button', { type: 'button', class: `icon-btn sm${on ? ' is-on' : ''}`, 'aria-label': label, 'data-tip': label, onclick: (e: MouseEvent) => (e.stopPropagation(), fn()) }, icon(ic, 14));

  const row = (node: SceneNode, depth: number, hasKids: boolean, folded: boolean) => {
    const s = store.get();
    const mats = node.kind === 'PART' ? [node.material, ...(node.faceMaterials ?? []).map((f) => f.material)].filter((m, i, a) => m && a.indexOf(m) === i) : [];
    const matText = node.kind !== 'PART' ? null : mats.length > 1 ? t('tree.materials', { n: mats.length }) : mats.length === 1 ? materialName(s.materials[mats[0]!]) : t('tree.noMaterial');
    const visible = effectiveVisible(s, node.id);
    const el = h(
      'div',
      {
        class: `tree-row${visible ? '' : ' is-hidden'}`,
        role: 'treeitem',
        'aria-level': depth + 1,
        'aria-expanded': hasKids ? String(!folded) : undefined,
        'data-id': node.id,
        tabindex: -1,
      },
      h('span', { class: 'tree-indent', style: `width:${depth * 14}px` }),
      hasKids
        ? h('button', { type: 'button', class: 'tree-twisty', 'aria-label': folded ? t('common.expand') : t('common.collapse'), onclick: (e: MouseEvent) => {
            e.stopPropagation();
            const f = { ...ui.get().folded };
            if (folded) delete f[node.id];
            else f[node.id] = true;
            ui.set({ folded: f });
          } }, icon(folded ? 'chevronRight' : 'chevronDown', 12))
        : h('span', { class: 'tree-twisty' }),
      h('span', { class: 'tree-kind', 'data-tip': t(dyn(`kind.${node.kind}`)) }, icon(KIND_ICON[node.kind] ?? 'part', 14)),
      h('span', { class: 'tree-text' }, h('span', { class: 'tree-name' }, node.name), matText ? h('span', { class: 'aux tree-mat' }, matText) : null),
      h(
        'span',
        { class: 'tree-actions' },
        actionBtn(node.visible ? 'eye' : 'eyeOff', node.visible ? t('tree.hide') : t('tree.show'), !node.visible, () => cmd.hideSelection(ctx, [node.id], !node.visible)),
        actionBtn('target', t('tree.frame'), false, () => cmd.frameSelection(ctx, [node.id])),
        actionBtn(node.locked ? 'lock' : 'unlock', node.locked ? t('tree.unlock') : t('tree.lock'), node.locked, () => cmd.setLocked(ctx, [node.id], !node.locked)),
      ),
    );
    el.addEventListener('click', (e) => select(node, e));
    el.addEventListener('dblclick', () => cmd.frameSelection(ctx, [node.id]));
    el.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      if (!store.get().selection.ids.includes(node.id)) select(node, e);
      contextMenu(node, el);
    });
    el.addEventListener('mouseenter', () => ui.set({ hover: node.id }));
    el.addEventListener('mouseleave', () => ui.get().hover === node.id && ui.set({ hover: null }));
    return el;
  };

  // N1: a target's animations under it in the tree, as KeyShot shows them (SPEC §3.7): its icon and its short
  // sentence; a click opens the timeline with it selected.
  const clipRow = (clip: MotionClip, depth: number) => {
    const s = store.get();
    const lang = getLang();
    const el = h(
      'div',
      { class: 'tree-row tree-anim', role: 'treeitem', 'aria-level': depth + 1, 'data-clip-row': clip.id, tabindex: -1, 'data-tip': clipSentence(s, clip, lang) },
      h('span', { class: 'tree-indent', style: `width:${depth * 14}px` }),
      h('span', { class: 'tree-twisty' }),
      h('span', { class: 'tree-kind' }, icon(clipIcon(clip.move), 14)),
      h('span', { class: 'tree-text' }, h('span', { class: 'tree-name tree-anim-text' }, clipShort(clip, lang))),
    );
    el.addEventListener('click', (e) => {
      e.stopPropagation();
      ui.set({ workspace: 'animation' });
      anim.selectClips(ctx, [clip.id]);
    });
    return el;
  };

  // E7c: the paint layers of a part under it (top of the stack first, as a layers panel lists them): the layer's icon, its
  // name and what it is, an eye that hides it in Fast and in the render (its *Shown* flag), a click that opens the brush on
  // it, a double click that renames it and a menu that reorders and deletes it. Each is one undo step.
  const startLayerRename = (el: HTMLElement, part: NodeId, layer: PaintLayer) => {
    const nameEl = el.querySelector('.tree-name');
    if (!nameEl) return;
    const f = textField(layerName(ctx, layer), (v) => paintCmd.renameLayer(ctx, part, layer.id, v), t('common.rename'));
    nameEl.replaceWith(f.el);
    f.el.focus();
    (f.el as HTMLInputElement).select();
    f.el.addEventListener('blur', () => rebuild());
    f.el.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if ((e as KeyboardEvent).key === 'Escape') rebuild();
    });
  };
  const layerRow = (part: NodeId, layer: PaintLayer, index: number, count: number, depth: number) => {
    const kind = layer.kind === 'effect' ? t('tree.layer.effect') : t('tree.layer.material');
    const el = h(
      'div',
      {
        class: `tree-row tree-layer${layer.visible ? '' : ' is-hidden'}`,
        role: 'treeitem',
        'aria-level': depth + 1,
        'data-paint-part': part,
        'data-paint-layer': layer.id,
        'data-tip': `${kind} · ${layerName(ctx, layer)}`,
        tabindex: -1,
      },
      h('span', { class: 'tree-indent', style: `width:${depth * 14}px` }),
      h('span', { class: 'tree-twisty' }),
      h('span', { class: 'tree-kind' }, icon(layer.kind === 'effect' ? 'brush' : 'sphere', 14)),
      h(
        'span',
        { class: 'tree-text' },
        h('span', { class: 'tree-name' }, layerName(ctx, layer)),
        h('span', { class: 'aux tree-mat' }, Object.keys(layer.tiles).length === 0 ? `${kind} · ${t('tree.layer.empty')}` : layer.opacity < 1 ? `${kind} · ${Math.round(layer.opacity * 100)} %` : kind),
      ),
      h('span', { class: 'tree-actions' }, actionBtn(layer.visible ? 'eye' : 'eyeOff', layer.visible ? t('tree.hide') : t('tree.show'), !layer.visible, () => paintCmd.setLayerVisible(ctx, part, layer.id, !layer.visible))),
    );
    el.addEventListener('click', () => paintCmd.paintLayer(ctx, part, layer.id));
    el.addEventListener('dblclick', (e) => {
      e.stopPropagation();
      startLayerRename(el, part, layer);
    });
    el.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      const entries: MenuItems = [
        { label: t('tree.layer.paint'), run: () => void paintCmd.paintLayer(ctx, part, layer.id) },
        { label: t('common.rename'), run: () => startLayerRename(el, part, layer) },
        { label: layer.visible ? t('tree.hide') : t('tree.show'), run: () => paintCmd.setLayerVisible(ctx, part, layer.id, !layer.visible) },
        // Up is towards the top of the stack: the end of the array.
        { label: t('tree.layer.up'), disabled: index >= count - 1, run: () => paintCmd.moveLayer(ctx, part, layer.id, 1) },
        { label: t('tree.layer.down'), disabled: index <= 0, run: () => paintCmd.moveLayer(ctx, part, layer.id, -1) },
        { label: t('tree.layer.delete'), run: () => paintCmd.deleteLayer(ctx, part, layer.id) },
      ];
      openMenu(el, entries);
    });
    return el;
  };

  const rebuild = () => {
    const s = store.get();
    const u = ui.get();
    const filter = u.treeFilter.trim().toLowerCase();
    const keep = new Set<NodeId>();
    if (filter) {
      for (const n of Object.values(s.scene.nodes)) {
        if (n.name.toLowerCase().includes(filter)) {
          keep.add(n.id);
          for (const a of ancestors(s, n.id)) keep.add(a);
        }
      }
    }
    list.replaceChildren();
    order = [];
    const walk = (id: NodeId, depth: number) => {
      const node = s.scene.nodes[id];
      if (!node) return;
      if (filter && !keep.has(id)) return;
      const folded = !filter && u.folded[id] === true;
      const kids = node.children.filter((c) => s.scene.nodes[c]);
      const layers = node.kind === 'PART' ? (s.paint?.[id]?.layers ?? []) : [];
      list.appendChild(row(node, depth, kids.length > 0 || layers.length > 0, folded));
      order.push(id);
      if (!folded) for (let i = layers.length - 1; i >= 0; i--) list.appendChild(layerRow(id, layers[i], i, layers.length, depth + 1));
      // N1: its animations (the model's under the first root), before its children.
      if (!folded) for (const c of s.animation.clips) if ((c.target.kind === 'NODE' && c.target.id === id) || (c.target.kind === 'SUBJECT' && id === s.scene.roots[0])) list.appendChild(clipRow(c, depth + 1));
      if (!folded) for (const c of kids) walk(c, depth + 1);
    };
    for (const r of s.scene.roots) walk(r, 0);
    if (s.scene.roots.length === 0) list.appendChild(h('p', { class: 'note', style: 'padding:12px' }, t('tree.empty')));
    else if (order.length === 0) list.appendChild(h('p', { class: 'note', style: 'padding:12px' }, t('tree.noMatch')));
    paint();
  };

  const paint = () => {
    const s = store.get();
    const sel = new Set(s.selection.ids);
    const hover = ui.get().hover;
    const clips = new Set(ui.get().selectedClips);
    for (const el of list.querySelectorAll<HTMLElement>('.tree-row')) {
      const clip = el.dataset.clipRow;
      if (clip) {
        el.classList.toggle('is-selected', clips.has(clip));
        el.setAttribute('aria-selected', String(clips.has(clip)));
        continue;
      }
      const layer = el.dataset.paintLayer;
      if (layer) {
        // A paint layer's row is selected while the brush is on it.
        const tool = ui.get().brushTool;
        const on = !!tool && tool.part === el.dataset.paintPart && tool.layer === layer;
        el.classList.toggle('is-selected', on);
        el.setAttribute('aria-selected', String(on));
        continue;
      }
      const id = el.dataset.id!;
      el.classList.toggle('is-selected', sel.has(id));
      el.setAttribute('aria-selected', String(sel.has(id)));
      el.classList.toggle('is-hover', hover === id);
    }
  };

  scope.watch((s, u) => [s.scene.nodes, s.scene.roots, s.materials, s.paint, s.animation.clips, s.studio.lights, s.meta.lang, u.treeFilter, u.folded], rebuild, shallowEq);
  scope.watch((s, u) => [s.selection, u.hover, u.selectedClips, u.brushTool?.part, u.brushTool?.layer], paint, shallowEq);

  // A material dragged onto a row (a part, a group or the model) goes to everything under it, in one action.
  // The row lights up, and so do the parts in the viewport (the same outline as the pointer over them).
  const rowAt = (el: Element): HTMLElement | null => el.closest<HTMLElement>('.tree-row');
  let marked: HTMLElement | null = null;
  const mark = (row: HTMLElement | null) => {
    if (row === marked) return;
    marked?.classList.remove('is-drop');
    row?.classList.add('is-drop');
    marked = row;
  };
  scope.onDispose(
    registerDropZone(list, {
      over: (p) => {
        const row = rowAt(p.el);
        const id = row?.dataset.id;
        const target = id ? treeDropTarget(store.get(), id) : null;
        mark(target ? row : null);
        const hover = target ? (id ?? null) : null;
        if (ui.get().hover !== hover) ui.set({ hover });
        return target !== null;
      },
      leave: () => {
        mark(null);
        if (ui.get().hover) ui.set({ hover: null });
      },
      drop: (p, payload) => {
        const row = rowAt(p.el);
        const id = row?.dataset.id;
        const target = id ? treeDropTarget(store.get(), id) : null;
        const src = cmd.parseMaterialDrag(payload);
        if (!row || !target || !src) return;
        const spec = cmd.requestDrop(ctx, src, target, p.alt);
        if (spec) {
          const host = h('div', { class: 'tree-confirm' });
          row.after(host);
          host.appendChild(confirmBox(spec, () => host.remove()));
        }
      },
    }),
  );
  return list;
}

function partsTab(ctx: Ctx, scope: Scope): HTMLElement {
  const filter = h('input', { type: 'search', class: 'text-input', placeholder: t('tree.filter'), 'aria-label': t('tree.filter'), value: ctx.ui.get().treeFilter }) as HTMLInputElement;
  filter.addEventListener('input', () => ctx.ui.set({ treeFilter: filter.value }));
  filter.addEventListener('keydown', (e) => e.stopPropagation());
  // + : Add ▸ Primitive (phase U9).
  const add = h('button', { type: 'button', class: 'icon-btn', 'aria-label': t('menu.add'), 'aria-haspopup': 'menu', 'data-tip': t('add.aux'), 'data-add': 'primitive', 'data-guide': 'add-primitive' }, icon('plus', 16));
  add.addEventListener('click', () => openMenu(add, primitiveMenuItems(ctx), 'end'));
  return h(
    'div',
    { class: 'tab-body', 'data-guide': 'parts-tab' },
    h('div', { class: 'stack', style: 'padding:8px var(--pad);border-bottom:1px solid var(--line)' }, h('div', { class: 'row', style: 'gap:6px;align-items:center' }, h('div', { style: 'flex:1;min-width:0;display:flex' }, filter), add), levelSelector(ctx, scope)),
    h('div', { class: 'side-scroll' }, treeRows(ctx, scope)),
  );
}

function camerasTab(ctx: Ctx, scope: Scope): HTMLElement {
  const { store } = ctx;
  const list = h('div', { class: 'list' });
  scope.watch(
    (s) => [s.camera, s.selection.ids],
    () => {
      const s = store.get();
      list.replaceChildren(
        ...Object.values(s.camera.cameras).map((cam) => {
          const active = s.camera.active === cam.id;
          const el = h(
            'div',
            { class: `list-row${s.selection.ids.includes(cam.id) ? ' is-selected' : ''}`, role: 'button', tabindex: 0 },
            icon('camera', 14),
            h('span', { class: 'list-main' }, cameraName(s, cam)),
            active ? h('span', { class: 'aux' }, t('cameras.active')) : null,
            cam.locked ? icon('lock', 12) : null,
          );
          const go = () => {
            if (!active) cmd.activateCamera(ctx, cam.id);
            store.dispatch({ type: 'scene/select', ids: [cam.id], mode: 'set' });
          };
          el.addEventListener('click', go);
          el.addEventListener('keydown', (e) => e.key === 'Enter' && go());
          return el;
        }),
      );
    },
    shallowEq,
  );
  const target = () => {
    const s = store.get();
    return s.selection.ids.find((id) => s.camera.cameras[id]) ?? s.camera.active;
  };
  return h(
    'div',
    { class: 'tab-body' },
    h('div', { class: 'side-scroll' }, list),
    h(
      'div',
      { class: 'side-foot' },
      h('button', { type: 'button', class: 'btn btn-block', onclick: () => cmd.newCamera(ctx) }, icon('plus', 14), t('cameras.new')),
      h('div', { class: 'row' }, h('button', { type: 'button', class: 'btn', style: 'flex:1', onclick: () => cmd.duplicateCamera(ctx, target()) }, icon('duplicate', 14), t('common.duplicate')), h('button', { type: 'button', class: 'btn', style: 'flex:1', onclick: () => cmd.deleteCamera(ctx, target()) }, icon('trash', 14), t('common.delete'))),
    ),
  );
}

/** Aim at… of a light (L4): the product's centre, a point picked on a part, the centre of a part picked. */
export function aimMenu(ctx: Ctx, id: string): MenuItems {
  return [
    { label: t('lightEdit.aimCentre'), run: () => cmd.aimLight(ctx, id, null) },
    { label: t('lightEdit.aimPoint'), run: () => cmd.pickAim(ctx, id, false) },
    { label: t('lightEdit.aimPart'), run: () => cmd.pickAim(ctx, id, true) },
  ];
}

function lightsTab(ctx: Ctx, scope: Scope): HTMLElement {
  const { store } = ctx;
  const list = h('div', { class: 'list' });
  const note = h('p', { class: 'note', style: 'padding:8px var(--pad) 0' });
  const rowBtn = (ic: IconName, label: string, fn: () => void, action: string) =>
    h('button', { type: 'button', class: 'icon-btn sm', 'aria-label': label, 'data-tip': label, 'data-light-action': action, onclick: (e: MouseEvent) => (e.stopPropagation(), fn()) }, icon(ic, 14));
  scope.watch(
    (s) => [s.studio, s.selection.ids],
    () => {
      const s = store.get();
      const shares = lightShares(s.studio.lights);
      note.textContent = s.studio.built ? '' : t('lights.notBuilt', { preset: lbl(studioLabel(s.studio.preset, s.studio.customPreset)) });
      note.style.display = s.studio.built ? 'none' : '';
      if (s.studio.lights.length === 0) {
        list.replaceChildren(h('p', { class: 'note', style: 'padding:12px' }, t('lights.empty')));
        return;
      }
      list.replaceChildren(
        ...s.studio.lights.map((l, i) => {
          const tg = toggle(l.enabled, (v) => store.dispatch({ type: 'studio/setLight', id: l.id, patch: { enabled: v }, label: L('undo.editLight', { name: { en: lightName(s, l.id, 'en'), es: lightName(s, l.id, 'es') } }) }), t('lights.toggle'));
          tg.el.addEventListener('click', (e) => e.stopPropagation());
          // Duplicate, aim (the product's centre, a point, a part), delete (UI.md §2.2), on the selected light's row: the
          // selection is the light then, so aiming at the selected parts lives in the part's menu (Aim a light here ▸).
          const actions = h(
            'span',
            { class: 'tree-actions light-actions' },
            rowBtn('duplicate', t('common.duplicate'), () => cmd.duplicateLight(ctx, l.id), 'duplicate'),
            rowBtn('target', t('lights.aimMenu'), () => openMenu(el.querySelector('[data-light-action="aim"]') as HTMLElement, aimMenu(ctx, l.id)), 'aim'),
            rowBtn('trash', t('common.delete'), () => cmd.deleteLight(ctx, l.id), 'delete'),
          );
          const el = h(
            'div',
            { class: `list-row light-row${s.selection.ids.includes(l.id) ? ' is-selected' : ''}${l.enabled ? '' : ' is-off'}`, role: 'button', tabindex: 0, 'data-light': l.id },
            h(
              'div',
              { class: 'list-main' },
              h(
                'div',
                l.type === 'IES' && l.ies ? { 'data-tip': t('lights.iesTip', { name: l.ies.name }) } : null,
                lightName(s, l.id, getLang()),
                l.own ? h('span', { class: 'aux', style: 'margin-left:6px' }, t('lights.own')) : null,
              ),
              h('div', { class: 'bar-meter', 'data-tip': t('lights.share', { pct: formatNumber(shares[i] * 100, getLang(), 0) }) }, h('div', { style: `width:${Math.round(shares[i] * 100)}%` })),
            ),
            actions,
            h('span', { class: 'aux tabular', style: 'width:36px;text-align:right' }, `${formatNumber(shares[i] * 100, getLang(), 0)} %`),
            tg.el,
          );
          const pick = () => store.dispatch({ type: 'scene/select', ids: [l.id], mode: 'set' });
          el.addEventListener('click', pick);
          el.addEventListener('keydown', (e) => e.key === 'Enter' && pick());
          return el;
        }),
      );
    },
    shallowEq,
  );
  const reset = h('button', { type: 'button', class: 'btn', style: 'flex:1', onclick: () => store.dispatch({ type: 'studio/resetLights', label: L('undo.resetLights') }) }, t('lights.reset'));
  scope.watch((s) => s.studio.modified, (m) => (reset.disabled = !m));
  // Save setup as…: the lights as they are now go to the Mine tab of the light catalogue.
  const saveHost = h('div');
  const saveSetup = h(
    'button',
    { type: 'button', class: 'btn', style: 'flex:1', 'data-tip': t('light.saveSetupAux'), onclick: () => namePrompt(saveHost, { label: t('light.saveSetup'), initial: cmd.suggestSetupName(ctx), onSave: (name) => void cmd.saveSetupToLibrary(ctx, name) }) },
    t('lights.saveSetup'),
  ) as HTMLButtonElement;
  scope.watch((s) => s.studio.lights.some((l) => l.enabled), (on) => (saveSetup.disabled = !on));
  // + Add light ▸ (L4): area (rectangle, disc, sphere), point, spot, sun; IES… (L5) asks for a profile file.
  const add = h('button', { type: 'button', class: 'btn btn-block', 'aria-haspopup': 'menu', 'data-tip': t('lights.addAux'), 'data-add': 'light' }, icon('plus', 14), t('lights.add')) as HTMLButtonElement;
  add.addEventListener('click', () => openMenu(add, lightMenuItems(ctx, { heading: false })));
  return h(
    'div',
    { class: 'tab-body' },
    note,
    h('div', { class: 'side-scroll' }, list),
    h('div', { class: 'side-foot' }, add, h('div', { class: 'row' }, saveSetup, reset), saveHost),
  );
}

function studiosTab(ctx: Ctx, scope: Scope): HTMLElement {
  const { store } = ctx;
  const list = h('div', { class: 'list' });
  const confirm = h('div', { style: 'padding:0 var(--pad) 8px' });
  const promptHost = h('div', { style: 'padding:0 var(--pad) 8px' });
  const aux = (s: { preset: string; lightSetup: string; customPreset?: Parameters<typeof studioLabel>[1]; customSetup?: { key: string; name: string } | null }) => {
    const setup = s.lightSetup === 'PRESET' ? null : s.customSetup && s.customSetup.key === s.lightSetup ? s.customSetup.name : lbl(lightSetup(s.lightSetup)?.label ?? { en: s.lightSetup, es: s.lightSetup });
    return `${lbl(studioLabel(s.preset, s.customPreset))}${setup ? ` · ${setup}` : ''}`;
  };
  const spec: MineSpec<StudioItem> & { aux(item: StudioItem): string } = {
    icon: 'studio',
    active: () => false,
    choose: (item) => void cmd.restoreStudio(ctx, item.id),
    title: () => t('studios.restore'),
    aux: (item) => aux(item.studio),
  };
  const foot = libraryFoot(ctx, scope);
  scope.watch(
    (s, u) => [u.library.studios, s.studio.saved] as const,
    ([own, legacy]) => {
      const rows: HTMLElement[] = own.length === 0 ? [mineEmpty(t('catalog.mineEmptyStudios'))] : mineRows(ctx, own, spec, confirm);
      if (own.length === 0) rows[0].style.padding = '12px';
      // Studios saved inside the project (files from before the library): still restorable, and movable to it.
      if (legacy.length > 0) {
        rows.push(h('div', { class: 'subhead', style: 'padding:8px var(--pad) 2px' }, t('studios.project')));
        rows.push(
          ...legacy.map((st) => {
            const del = h('button', { type: 'button', class: 'icon-btn sm', 'aria-label': t('common.delete'), 'data-tip': t('common.delete'), onclick: (e: MouseEvent) => {
              e.stopPropagation();
              store.dispatch({ type: 'studio/deleteSaved', id: st.id, label: L('undo.deleteStudio', { name: st.name }) });
            } }, icon('trash', 14));
            const move = h('button', { type: 'button', class: 'icon-btn sm', 'aria-label': t('studios.moveToLibrary'), 'data-tip': t('studios.moveToLibrary'), onclick: (e: MouseEvent) => {
              e.stopPropagation();
              cmd.moveStudioToLibrary(ctx, st.id);
            } }, icon('save', 14));
            const el = h(
              'div',
              { class: 'list-row', role: 'button', tabindex: 0, 'data-tip': t('studios.restore') },
              icon('studio', 14),
              h('span', { class: 'list-main' }, h('div', null, st.name), h('div', { class: 'aux' }, aux(st))),
              move,
              del,
            );
            el.addEventListener('click', () => cmd.restoreStudio(ctx, st.id));
            el.addEventListener('keydown', (e) => e.key === 'Enter' && cmd.restoreStudio(ctx, st.id));
            return el;
          }),
        );
      }
      list.replaceChildren(...rows);
    },
    (a, b) => a[0] === b[0] && a[1] === b[1],
  );
  const save = h('button', { type: 'button', class: 'btn btn-block', onclick: () => namePrompt(promptHost, { label: t('studios.savePrompt'), initial: cmd.suggestStudioName(ctx), onSave: (name) => void cmd.saveStudio(ctx, name) }) }, icon('plus', 14), t('studios.save'));
  return h(
    'div',
    { class: 'tab-body' },
    h('div', { class: 'side-foot', style: 'border-top:0;border-bottom:1px solid var(--line)' }, save, promptHost),
    h('div', { class: 'side-scroll' }, list, confirm),
    h('div', { class: 'side-foot' }, foot),
  );
}

/**
 * V1: the product's variants (core/variants.ts): its looks, each a material and a visibility for every node. A click
 * puts a variant on the scene; the one the scene shows says so, the others say how many parts they would change.
 */
function variantsTab(ctx: Ctx, scope: Scope): HTMLElement {
  const { store } = ctx;
  const list = h('div', { class: 'list', 'data-guide': 'variants-list', 'data-variants': '' });
  const promptHost = h('div', { style: 'padding:0 var(--pad) 8px' });
  const renameHost = h('div', { style: 'padding:0 var(--pad) 8px' });
  scope.watch(
    (s) => [s.variants.list, s.scene.nodes, s.materials],
    () => {
      const s = store.get();
      if (s.variants.list.length === 0) {
        const empty = h('p', { class: 'note', 'data-field': 'variants.empty', style: 'padding:12px' }, t('variants.empty'));
        list.replaceChildren(empty);
        return;
      }
      list.replaceChildren(
        ...s.variants.list.map((v) => {
          // Two variants of the same look are both on the scene.
          const active = showsVariant(s, v);
          const changes = active ? 0 : variantChanges(s, v);
          const button = (key: 'variants.update' | 'common.rename' | 'common.delete', name: 'refresh' | 'edit' | 'trash', run: () => void, disabled = false) =>
            h('button', { type: 'button', class: 'icon-btn sm', 'aria-label': t(key), 'data-tip': t(key), 'data-action': key, disabled, onclick: (e: MouseEvent) => {
              e.stopPropagation();
              run();
            } }, icon(name, 14));
          const el = h(
            'div',
            { class: `list-row${active ? ' is-selected' : ''}`, role: 'button', tabindex: 0, 'data-variant': v.id, 'data-shown': String(active), 'data-tip': t('variants.apply') },
            v.thumb ? h('img', { class: 'mine-pic', src: v.thumb, alt: '', draggable: false }) : h('span', { class: 'mine-pic mine-pic-icon' }, icon('variants', 16)),
            h('span', { class: 'list-main' }, h('div', null, v.name), h('div', { class: 'aux' }, active ? t('variants.shown') : t('variants.changes', { n: changes }))),
            // Taking the look again is for a variant the scene does not show as it is.
            button('variants.update', 'refresh', () => void cmd.updateVariant(ctx, v.id), active),
            button('common.rename', 'edit', () => namePrompt(renameHost, { label: t('variants.renamePrompt'), initial: v.name, onSave: (name) => cmd.renameVariant(ctx, v.id, name) })),
            button('common.delete', 'trash', () => cmd.deleteVariant(ctx, v.id)),
          );
          el.addEventListener('click', () => cmd.applyVariant(ctx, v.id));
          el.addEventListener('keydown', (e) => e.key === 'Enter' && e.target === el && cmd.applyVariant(ctx, v.id));
          return el;
        }),
      );
    },
    shallowEq,
  );
  const save = h(
    'button',
    { type: 'button', class: 'btn btn-block', 'data-guide': 'variants-save', 'data-action': 'variants.save', onclick: () => namePrompt(promptHost, { label: t('variants.savePrompt'), initial: cmd.suggestVariantName(ctx), onSave: (name) => void cmd.saveVariant(ctx, name) }) },
    icon('plus', 14),
    t('variants.save'),
  );
  return h(
    'div',
    { class: 'tab-body' },
    h('div', { class: 'side-foot', style: 'border-top:0;border-bottom:1px solid var(--line)' }, save, promptHost),
    h('div', { class: 'side-scroll' }, list, renameHost),
    h('div', { class: 'side-foot', 'data-guide': 'variants-note' }, h('p', { class: 'note', 'data-field': 'variants.note' }, t('variants.note'))),
  );
}

export function scenePanel(ctx: Ctx, scope: Scope): HTMLElement {
  const { ui } = ctx;
  const tabItems = TABS.map((id) => ({ id, label: t(dyn(`tab.${id}`)), icon: TAB_ICONS[id] }));
  const head = h('div', { class: 'side-head' });
  scope.watch(
    (_s, u) => u.sceneTab,
    (tab) =>
      head.replaceChildren(
        tabs(tabItems, tab, (id) => ui.set({ sceneTab: id }), t('scene.title')),
        h('span', { style: 'flex:1' }),
        h('button', { type: 'button', class: 'icon-btn', 'aria-label': t('common.collapse'), 'data-tip': t('common.collapse'), 'data-kbd': kbdFor('panels'), onclick: () => ui.set({ leftCollapsed: true }) }, icon('panelLeft')),
      ),
  );
  const body = dynamic(
    scope,
    (_s, u) => u.sceneTab,
    (sc, tab) => (tab === 'parts' ? partsTab(ctx, sc) : tab === 'cameras' ? camerasTab(ctx, sc) : tab === 'lights' ? lightsTab(ctx, sc) : tab === 'variants' ? variantsTab(ctx, sc) : studiosTab(ctx, sc)),
    undefined,
    'div',
    'side-tab',
  );
  const rail = h(
    'div',
    { class: 'rail' },
    h('button', { type: 'button', class: 'icon-btn', 'aria-label': t('common.expand'), 'data-tip': t('common.panelLeft'), onclick: () => ui.set({ leftCollapsed: false }) }, icon('panelLeft')),
    ...TABS.map((id) => h('button', { type: 'button', class: 'icon-btn', 'aria-label': t(dyn(`tab.${id}`)), 'data-tip': t(dyn(`tab.${id}`)), onclick: () => ui.set({ sceneTab: id, leftCollapsed: false }) }, icon(TAB_ICONS[id]))),
  );
  return h('aside', { class: 'side side-left', 'aria-label': t('common.panelLeft'), 'data-guide': 'scene-panel' }, rail, h('div', { class: 'side-body' }, head, body));
}
