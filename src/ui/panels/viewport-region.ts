// E5b-2, the render region on the viewport: a rectangle over the camera frame, with handles, that the person drags out,
// moves and resizes. It is the project's render setting (`render.region`, fractions of the frame), so a drag is one undo entry
// and the rectangle stays where it was when the frame changes size. Interface DOM over the canvas, like the composition
// guides: the engine's renders, captures and exports never contain it. The window's Region switch and its "Draw on the
// viewport" button live in panels/render-window.ts.

import { MIN_REGION_FRACTION, normaliseRegion, regionActive, regionPixels, type RenderRegion } from '../../core/region';
import { h } from '../dom';
import { newGesture } from '../components/controls';
import { shallowEq, type Ctx, type Scope } from '../reactive';
import { L, t } from '../strings';

/** The eight handles: which sides each moves. */
const HANDLES: readonly { key: string; x: -1 | 0 | 1; y: -1 | 0 | 1 }[] = [
  { key: 'nw', x: -1, y: -1 },
  { key: 'n', x: 0, y: -1 },
  { key: 'ne', x: 1, y: -1 },
  { key: 'e', x: 1, y: 0 },
  { key: 'se', x: 1, y: 1 },
  { key: 's', x: 0, y: 1 },
  { key: 'sw', x: -1, y: 1 },
  { key: 'w', x: -1, y: 0 },
];

type Corners = Pick<RenderRegion, 'x0' | 'y0' | 'x1' | 'y1'>;

/** The region after dragging the handle (`dx`, `dy` the sides it moves) by (`mx`, `my`) of the frame; the rectangle stays inside the frame and keeps its minimum size. */
export function resizedRegion(start: Corners, dx: -1 | 0 | 1, dy: -1 | 0 | 1, mx: number, my: number): Corners {
  const r = { ...start };
  if (dx < 0) r.x0 = Math.min(r.x1 - MIN_REGION_FRACTION, Math.max(0, start.x0 + mx));
  if (dx > 0) r.x1 = Math.max(r.x0 + MIN_REGION_FRACTION, Math.min(1, start.x1 + mx));
  if (dy < 0) r.y0 = Math.min(r.y1 - MIN_REGION_FRACTION, Math.max(0, start.y0 + my));
  if (dy > 0) r.y1 = Math.max(r.y0 + MIN_REGION_FRACTION, Math.min(1, start.y1 + my));
  return r;
}

/** The region moved by (`mx`, `my`) of the frame without leaving it. */
export function movedRegion(start: Corners, mx: number, my: number): Corners {
  const w = start.x1 - start.x0;
  const hh = start.y1 - start.y0;
  const x0 = Math.min(1 - w, Math.max(0, start.x0 + mx));
  const y0 = Math.min(1 - hh, Math.max(0, start.y0 + my));
  return { x0, y0, x1: x0 + w, y1: y0 + hh };
}

/** The layer over the camera frame: `layout` sets it where the frame is (CSS pixels in the viewport). */
export function viewportRegion(ctx: Ctx, scope: Scope): { el: HTMLElement; layout: (frame: { x: number; y: number; width: number; height: number }) => void } {
  const { store, ui } = ctx;
  const handles = HANDLES.map((hd) => h('div', { class: `vp-region-handle h-${hd.key}`, 'data-handle': hd.key, 'aria-label': t('viewport.regionHandle') }));
  const chipText = h('span', { class: 'tabular' });
  const redraw = h('button', { type: 'button', class: 'vp-region-btn', onclick: () => ui.set({ regionDraw: true }) }, t('viewport.regionRedraw'));
  const off = h('button', { type: 'button', class: 'vp-region-btn', 'data-region-off': '', onclick: () => ctx.store.dispatch({ type: 'render/set', patch: { region: { ...store.get().render.region, on: false } }, label: L('undo.region') }) }, t('viewport.regionOff'));
  const chip = h('div', { class: 'vp-region-chip' }, chipText, redraw, off);
  const rect = h('div', { class: 'vp-region-rect', 'data-region-rect': '', role: 'group', 'aria-label': t('viewport.region'), 'data-tip': t('viewport.regionMove') }, ...handles, chip);
  const hint = h('div', { class: 'vp-region-hint' }, t('viewport.regionDrawHint'));
  const el = h('div', { class: 'vp-region', 'data-region-layer': '' }, rect, hint);
  let box = { x: 0, y: 0, width: 1, height: 1 };

  const put = (region: Corners, gesture: string) => store.dispatch({ type: 'render/set', patch: { region: { ...store.get().render.region, ...region } }, label: L('undo.region'), gesture });
  const fraction = (e: PointerEvent): { x: number; y: number } => {
    const r = el.getBoundingClientRect();
    return { x: Math.min(1, Math.max(0, (e.clientX - r.left) / Math.max(1, r.width))), y: Math.min(1, Math.max(0, (e.clientY - r.top) / Math.max(1, r.height))) };
  };

  // Drag the body (move) or a handle (resize): one gesture, so one undo entry.
  let drag: { start: Corners; from: { x: number; y: number }; handle: (typeof HANDLES)[number] | null; gesture: string } | null = null;
  const begin = (e: PointerEvent, handle: (typeof HANDLES)[number] | null) => {
    if (e.button !== 0) return;
    const region = store.get().render.region;
    drag = { start: { x0: region.x0, y0: region.y0, x1: region.x1, y1: region.y1 }, from: fraction(e), handle, gesture: newGesture('region') };
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    e.preventDefault();
    e.stopPropagation();
  };
  const move = (e: PointerEvent) => {
    if (!drag) return;
    const p = fraction(e);
    const mx = p.x - drag.from.x;
    const my = p.y - drag.from.y;
    put(drag.handle ? resizedRegion(drag.start, drag.handle.x, drag.handle.y, mx, my) : movedRegion(drag.start, mx, my), drag.gesture);
  };
  const end = (e: PointerEvent) => {
    if (!drag) return;
    drag = null;
    (e.currentTarget as HTMLElement).releasePointerCapture?.(e.pointerId);
  };
  HANDLES.forEach((hd, i) => {
    const node = handles[i];
    node.addEventListener('pointerdown', (e) => begin(e, hd));
    node.addEventListener('pointermove', move);
    node.addEventListener('pointerup', end);
    node.addEventListener('pointercancel', end);
  });
  rect.addEventListener('pointerdown', (e) => {
    if (e.target === rect) begin(e, null);
  });
  rect.addEventListener('pointermove', move);
  rect.addEventListener('pointerup', end);
  rect.addEventListener('pointercancel', end);
  // The chip's buttons are clicks, not the start of a move.
  chip.addEventListener('pointerdown', (e) => e.stopPropagation());

  // Drawing out a new rectangle: the layer takes the pointer over the whole frame until it is drawn (or Esc).
  let draw: { from: { x: number; y: number }; gesture: string } | null = null;
  el.addEventListener('pointerdown', (e) => {
    if (!ui.get().regionDraw || e.target === rect || e.button !== 0) return;
    const from = fraction(e);
    draw = { from, gesture: newGesture('region') };
    el.setPointerCapture(e.pointerId);
    // The rectangle exists from the first move: switched on, a hair wide.
    store.dispatch({ type: 'render/set', patch: { region: normaliseRegion({ ...store.get().render.region, on: true, x0: from.x, y0: from.y, x1: from.x, y1: from.y }) }, label: L('undo.region'), gesture: draw.gesture });
    e.preventDefault();
    e.stopPropagation();
  });
  el.addEventListener('pointermove', (e) => {
    if (!draw) return;
    const p = fraction(e);
    put({ x0: Math.min(draw.from.x, p.x), y0: Math.min(draw.from.y, p.y), x1: Math.max(draw.from.x, p.x), y1: Math.max(draw.from.y, p.y) }, draw.gesture);
  });
  const finishDraw = () => {
    if (!draw) return;
    draw = null;
    ui.set({ regionDraw: false });
  };
  el.addEventListener('pointerup', finishDraw);
  el.addEventListener('pointercancel', finishDraw);
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape' && ui.get().regionDraw) {
      draw = null;
      ui.set({ regionDraw: false });
      e.stopPropagation();
    }
  };
  window.addEventListener('keydown', onKey, true);
  scope.onDispose(() => window.removeEventListener('keydown', onKey, true));

  const paint = () => {
    const s = store.get();
    const region = s.render.region;
    const drawing = ui.get().regionDraw;
    // Shown while it is on (and while it is being drawn), and only for an image: an animation renders the whole frame.
    const shown = (regionActive(region) || (drawing && region.on)) && s.render.mode !== 'ANIMATION' && s.render.mode !== 'VIEWER';
    el.classList.toggle('is-drawing', drawing);
    el.style.display = shown || drawing ? '' : 'none';
    rect.style.display = shown ? '' : 'none';
    hint.style.display = drawing ? '' : 'none';
    if (!shown) return;
    Object.assign(rect.style, { left: `${region.x0 * 100}%`, top: `${region.y0 * 100}%`, width: `${(region.x1 - region.x0) * 100}%`, height: `${(region.y1 - region.y0) * 100}%` });
    const px = regionPixels(region, s.render.width, s.render.height);
    chipText.textContent = t('viewport.regionSize', { w: px.w, h: px.h });
  };
  scope.watch((s, u) => [s.render.region, s.render.mode, s.render.width, s.render.height, u.regionDraw] as unknown[], paint, shallowEq);
  paint();

  return {
    el,
    layout: (frame) => {
      box = frame;
      Object.assign(el.style, { left: `${box.x}px`, top: `${box.y}px`, width: `${box.width}px`, height: `${box.height}px` });
    },
  };
}
