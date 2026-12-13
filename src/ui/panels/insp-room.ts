// The Room section of the inspector (phase K2; a room, or one of its surfaces, is selected): its measures, a finish for each
// surface, its windows and doors, the wall on the camera's side and the exterior view. Every control is one action of the
// store (ui/commands.ts), a drag of a field is one undo step, and the handles on the openings in the viewport
// (viewport-room.ts) edit the same fields.

import { ROOM_SURFACE_CHOICES } from '../../data/room';
import { OPENING_MIN_MM, ROOM_SIZE_MAX, ROOM_SIZE_MIN, SKIRTING_MAX_MM, VIEW_DISTANCE_MAX, VIEW_DISTANCE_MIN, WALL_KEYS, piecesOfSurface, wallLength, type RoomOpening, type RoomSpec, type RoomSurface } from '../../core/room';
import { hiddenWall, roomParts } from '../../core/room-ops';
import type { NodeId } from '../../core/scene';
import * as cmd from '../commands';
import { field, lengthField, segmented, select, toggle } from '../components/controls';
import { section } from '../components/section';
import { h } from '../dom';
import { dyn, presetLabel } from '../names';
import { dynamic, type Ctx, type Scope } from '../reactive';
import { getLang, lbl, t } from '../strings';

const SURFACES: readonly Exclude<RoomSurface, 'GLASS'>[] = ['FLOOR', 'WALLS', 'CEILING', 'SKIRTING'];

/** The catalogue key a surface's parts share, or '' when they differ (or one has a material of its own). */
function surfacePreset(ctx: Ctx, id: NodeId, surface: RoomSurface): string {
  const s = ctx.store.get();
  const parts = roomParts(s, id);
  const presets = piecesOfSurface(surface).map((p) => {
    const part = parts.get(p);
    const mat = part ? s.materials[s.scene.nodes[part]?.material ?? ''] : undefined;
    return mat && !mat.edited && !s.scene.nodes[part!]?.faceMaterials ? (mat.preset ?? '') : '';
  });
  return presets.every((p) => p === presets[0]) ? presets[0] : '';
}

function surfaceRows(ctx: Ctx, scope: Scope, id: NodeId): HTMLElement[] {
  return SURFACES.map((surface) => {
    const choices = ROOM_SURFACE_CHOICES[surface];
    const current = surfacePreset(ctx, id, surface);
    const keys = current === '' || choices.includes(current) ? choices : [current, ...choices];
    const options = [{ value: '', label: t('room.surface.custom'), disabled: true }, ...keys.map((k) => ({ value: k, label: lbl(presetLabel(k)) }))];
    const ctrl = select(options, current, (v) => v && cmd.setRoomSurface(ctx, id, surface, v), t(dyn(`room.surface.${surface}`)));
    scope.watch((s) => [s.scene.nodes, s.materials] as const, () => ctrl.set(surfacePreset(ctx, id, surface)), (a, b) => a[0] === b[0] && a[1] === b[1]);
    const row = field(t(dyn(`room.surface.${surface}`)), ctrl.el);
    row.setAttribute('data-surface', surface);
    return row;
  });
}

/** The fields of one opening, live. */
function openingBlock(ctx: Ctx, scope: Scope, id: NodeId, opening: string): HTMLElement {
  const spec0 = ctx.store.get().scene.nodes[id]!.room!;
  const o0 = spec0.openings.find((o) => o.id === opening)!;
  const read = (s: ReturnType<Ctx['store']['get']>): RoomOpening | undefined => s.scene.nodes[id]?.room?.openings.find((o) => o.id === opening);
  const title = h('span', { class: 'opening-title' }, cmd.openingName(spec0, opening, getLang()));
  const remove = h('button', { type: 'button', class: 'btn sm', 'data-action': 'room.removeOpening', onclick: () => cmd.removeOpening(ctx, id, opening) }, t('room.remove'));
  const length = (key: 'at' | 'width' | 'height' | 'sill', label: Parameters<typeof t>[0], min: number | undefined, max: number | undefined) => {
    const ctrl = lengthField({
      value: o0[key],
      min,
      max,
      step: 10,
      ariaLabel: t(label),
      onChange: (v, g) => cmd.setOpening(ctx, id, opening, { [key]: v }, 'field', label, g),
    });
    scope.watch((s) => read(s)?.[key], (v) => v !== undefined && ctrl.set(v));
    const row = field(t(label), ctrl.el);
    row.setAttribute('data-param', key);
    return row;
  };
  const wall = select(
    WALL_KEYS.map((w) => ({ value: w, label: t(dyn(`room.wall.${w}`)) })),
    o0.wall,
    (v) => cmd.setOpening(ctx, id, opening, { wall: v as RoomOpening['wall'] }, 'field', 'room.wall'),
    t('room.wall'),
  );
  scope.watch((s) => read(s)?.wall, (v) => v && wall.set(v));
  const portal = toggle(o0.portal, (v) => cmd.setOpening(ctx, id, opening, { portal: v }, 'field', 'room.opening.portal'), t('room.opening.portal'));
  scope.watch((s) => read(s)?.portal, (v) => v !== undefined && portal.set(v));
  const L = wallLength(spec0, o0.wall);
  return h(
    'div',
    { class: 'stack room-opening', 'data-opening': opening, 'data-kind': o0.kind },
    h('div', { class: 'row', style: 'justify-content:space-between' }, title, remove),
    field(t('room.wall'), wall.el),
    length('at', 'room.at', -L / 2, L / 2),
    length('width', 'room.opening.width', OPENING_MIN_MM, undefined),
    length('height', 'room.opening.height', OPENING_MIN_MM, undefined),
    length('sill', 'room.opening.sill', 0, undefined),
    h('div', { class: 'field' }, h('label', { class: 'field-label', 'data-tip': t('room.opening.portalAux') }, t('room.opening.portal')), h('div', { class: 'field-control' }, portal.el)),
  );
}

function viewBlock(ctx: Ctx, scope: Scope, id: NodeId, spec: RoomSpec): HTMLElement {
  const read = (s: ReturnType<Ctx['store']['get']>) => s.scene.nodes[id]?.room?.view;
  const on = toggle(spec.view.on, (v) => cmd.setRoomView(ctx, id, { on: v }), t('room.view.on'));
  scope.watch((s) => read(s)?.on, (v) => v !== undefined && on.set(v));
  const parallax = toggle(spec.view.parallax, (v) => cmd.setRoomView(ctx, id, { parallax: v }), t('room.view.parallax'));
  scope.watch((s) => read(s)?.parallax, (v) => v !== undefined && parallax.set(v));
  const distance = lengthField({ value: spec.view.distance, min: VIEW_DISTANCE_MIN, max: VIEW_DISTANCE_MAX, step: 100, ariaLabel: t('room.view.distance'), onChange: (v, g) => cmd.setRoomView(ctx, id, { distance: v }, g) });
  scope.watch((s) => read(s)?.distance, (v) => v !== undefined && distance.set(v));
  const load = h('button', { type: 'button', class: 'btn', 'data-action': 'room.viewLoad', onclick: () => void cmd.loadViewImage(ctx, id) }, t('room.view.load'));
  const clear = h('button', { type: 'button', class: 'btn', 'data-action': 'room.viewClear', onclick: () => cmd.clearViewImage(ctx, id) }, t('room.view.clear'));
  const picture = h('div', { class: 'row' }, load, clear);
  const body = h('div', { class: 'stack' });
  const rebuild = (on: boolean) => {
    body.replaceChildren(field(t('room.view.parallax'), parallax.el), field(t('room.view.distance'), distance.el), picture);
    body.style.display = on ? '' : 'none';
  };
  scope.watch((s) => read(s)?.on, (v) => rebuild(v === true));
  rebuild(spec.view.on);
  return h(
    'div',
    { class: 'stack', 'data-field': 'room-view' },
    h('p', { class: 'note', style: 'margin:0', 'data-note': 'room-view-default' }, t('room.view.default')),
    field(t('room.view.on'), on.el),
    body,
    h('p', { class: 'note', style: 'margin:0', 'data-note': 'room-view-image' }, t('room.view.note')),
  );
}

function roomBody(ctx: Ctx, scope: Scope, id: NodeId): HTMLElement {
  const spec = ctx.store.get().scene.nodes[id]!.room!;
  const read = (s: ReturnType<Ctx['store']['get']>) => s.scene.nodes[id]?.room;
  const style = segmented(
    [
      { value: 'ROOM' as const, label: t('room.style.ROOM') },
      { value: 'CYCLORAMA' as const, label: t('room.style.CYCLORAMA') },
    ],
    spec.style,
    (v) => cmd.setRoom(ctx, id, { style: v }, 'room.style'),
    { full: true, ariaLabel: t('room.style') },
  );
  scope.watch((s) => read(s)?.style, (v) => v && style.set(v));
  const measure = (key: 'width' | 'depth' | 'height' | 'skirting' | 'curve', min: number, max: number) => {
    const ctrl = lengthField({ value: spec[key], min, max, step: 10, ariaLabel: t(dyn(`room.${key}`)), onChange: (v, g) => cmd.setRoom(ctx, id, { [key]: v }, dyn(`room.${key}`), g) });
    scope.watch((s) => read(s)?.[key], (v) => v !== undefined && ctrl.set(v));
    const row = field(t(dyn(`room.${key}`)), ctrl.el);
    row.setAttribute('data-param', key);
    return row;
  };
  const cyclorama = spec.style === 'CYCLORAMA';
  const rows: (HTMLElement | null)[] = [
    field(t('room.style'), style.el),
    measure('width', ROOM_SIZE_MIN, ROOM_SIZE_MAX),
    measure('depth', ROOM_SIZE_MIN, ROOM_SIZE_MAX),
    measure('height', ROOM_SIZE_MIN, ROOM_SIZE_MAX),
    cyclorama ? measure('curve', 0, Math.min(spec.depth, spec.height)) : measure('skirting', 0, SKIRTING_MAX_MM),
  ];
  const convert = h('button', { type: 'button', class: 'btn', 'data-tip': t('room.convertAux'), 'data-action': 'room.convert', onclick: () => cmd.convertRoom(ctx, id) }, t('room.convert'));
  if (cyclorama) return h('div', { class: 'stack', 'data-field': 'room', 'data-style': spec.style }, ...rows, h('p', { class: 'note', style: 'margin:0' }, t('room.note')), convert);

  // The windows and doors: one block each, rebuilt when one comes or goes.
  const list = dynamic(
    scope,
    (s) => (read(s)?.openings ?? []).map((o) => `${o.id}:${o.kind}`).join(','),
    (sc) => {
      const ops = read(ctx.store.get())?.openings ?? [];
      return h('div', { class: 'stack', 'data-field': 'room-openings' }, ...(ops.length > 0 ? ops.map((o) => openingBlock(ctx, sc, id, o.id)) : [h('p', { class: 'note', style: 'margin:0' }, t('room.opening.none'))]));
    },
  );
  const addWindow = h('button', { type: 'button', class: 'btn', 'data-action': 'room.addWindow', onclick: () => cmd.addOpening(ctx, id, 'WINDOW') }, t('room.addWindow'));
  const addDoor = h('button', { type: 'button', class: 'btn', 'data-action': 'room.addDoor', onclick: () => cmd.addOpening(ctx, id, 'DOOR') }, t('room.addDoor'));
  const hide = h('button', { type: 'button', class: 'btn', 'data-tip': t('room.hideWallAux'), 'data-action': 'room.hideWall', onclick: () => cmd.toggleHideWall(ctx, id) });
  scope.watch((s) => hiddenWall(s, id), (w) => (hide.textContent = t(w ? 'room.showWalls' : 'room.hideWall')));
  hide.textContent = t(hiddenWall(ctx.store.get(), id) ? 'room.showWalls' : 'room.hideWall');
  return h(
    'div',
    { class: 'stack', 'data-field': 'room', 'data-style': spec.style },
    ...rows,
    hide,
    h('p', { class: 'heading-sm' }, t('room.surfaces')),
    ...surfaceRows(ctx, scope, id),
    h('p', { class: 'heading-sm' }, t('room.openings')),
    list,
    h('div', { class: 'row' }, addWindow, addDoor),
    h('p', { class: 'heading-sm' }, t('room.view')),
    viewBlock(ctx, scope, id, spec),
    h('p', { class: 'note', style: 'margin:0' }, t('room.note')),
    convert,
  );
}

/** The section for room `id`, rebuilt when its kind changes (a cyclorama has no openings). */
export function roomSection(ctx: Ctx, scope: Scope, id: NodeId): HTMLElement {
  const host = dynamic(
    scope,
    (s) => `${s.scene.nodes[id]?.room?.style ?? ''}`,
    (sc, style) => (style ? roomBody(ctx, sc, id) : null),
  );
  return section(ctx, 'room', t('section.room'), host);
}
