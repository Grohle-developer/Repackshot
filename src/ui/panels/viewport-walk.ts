// The Trace walk tool in the viewport (phase N3, UI.md §2.3 and §2.5). While `walkTool` is set, a click on the floor adds a
// point (a press that does not move: a drag still orbits the camera), Enter makes the walk of the points, Backspace takes
// the last one back and Esc leaves; the curve through the points is drawn in the overlay's ink (the motion hint, from
// core/camera-walk.ts). The points are handles that can be dragged, and so are the points of the walk that is selected in
// the timeline (one undo entry per drag); a double click on a handle, or Delete, takes it away.
//
// The ray of a click and the place of a handle come from the camera as it is drawn (core/camera-walk.ts `floorPoint` and
// `screenOf`): the handles are interface DOM over the canvas, the engine's image never contains them.

import { cameraFrameRect } from '../../core/camera';
import { floorPoint, screenOf } from '../../core/camera-walk';
import type { Vec3 } from '../../core/math';
import { viewedCamera } from '../../core/view-objects';
import { hintFor } from '../anim-commands';
import { newGesture } from '../components/controls';
import { h, isTyping } from '../dom';
import type { Ctx, Scope } from '../reactive';
import { t } from '../strings';
import { finishWalk, moveDraftPoint, removeDraftPoint, removeWalkPoint, setWalkPoint, stopTracingWalk, undoDraftPoint, walkViewCamera } from '../walk-commands';

/** A press that moves less than this (CSS pixels) is a click. */
const CLICK_SLOP = 4;

interface Editing {
  /** `draft`: the points being traced; `clip`: the walk selected in the timeline. */
  kind: 'draft' | 'clip';
  clip?: string;
  points: readonly Vec3[];
}

export function viewportWalk(ctx: Ctx, scope: Scope, vp: HTMLElement): HTMLElement {
  const { store, ui, services } = ctx;
  const port = services.viewport!;
  const canvas = port.canvas;

  // ---- the chip
  const text = h('span', { class: 'chip-text', 'data-walk-text': '' });
  const finish = h('button', { type: 'button', class: 'btn sm', 'data-walk-finish': '', onclick: () => void finishWalk(ctx) }, t('walk.finish'));
  const cancel = h('button', { type: 'button', class: 'btn sm', 'data-walk-cancel': '', onclick: () => stopTracingWalk(ctx) }, t('walk.cancel'));
  const chip = h('div', { class: 'ov ov-pick ov-walk-tool', role: 'status', hidden: true, 'data-walk-chip': '', 'data-guide': 'walk-chip' }, text, finish, cancel);
  const layer = h('div', { class: 'vp-walk', 'aria-hidden': 'false' });

  /** What the handles show now: the points being traced, else those of the selected walk (in the Animation workspace). */
  const editing = (): Editing | null => {
    const tool = ui.get().walkTool;
    if (tool) return { kind: 'draft', points: tool.points };
    const u = ui.get();
    if (u.workspace !== 'animation' || !u.selectedClip) return null;
    const c = store.get().animation.clips.find((x) => x.id === u.selectedClip);
    return c && c.move === 'WALK' && c.walk ? { kind: 'clip', clip: c.id, points: c.walk.points } : null;
  };

  const frameOf = () => cameraFrameRect(viewedCamera(store.get(), ui.get().lookThrough), vp.clientWidth, vp.clientHeight);
  const local = (e: { clientX: number; clientY: number }) => {
    const r = canvas.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };
  const swallow = (e: Event) => {
    e.stopImmediatePropagation();
    e.preventDefault();
  };
  /** The floor point under a pointer, at the height `z` of the floor there. */
  const floorAt = (e: { clientX: number; clientY: number }, z = 0): Vec3 | null => {
    const p = local(e);
    return floorPoint(walkViewCamera(ctx), frameOf(), p.x, p.y, z);
  };

  // ---- the handles
  let handles: HTMLButtonElement[] = [];
  let drag: { index: number; gesture: string; z: number } | null = null;

  const place = () => {
    const ed = editing();
    const pts = ed?.points ?? [];
    while (handles.length > pts.length) handles.pop()!.remove();
    const cam = walkViewCamera(ctx);
    const frame = frameOf();
    // The canvas fills the viewport: the frame's coordinates are the layer's.
    for (let i = 0; i < pts.length; i++) {
      if (!handles[i]) {
        const b = h('button', { type: 'button', class: 'walk-handle', 'data-walk-handle': String(i) }) as HTMLButtonElement;
        b.addEventListener('pointerdown', (e) => begin(e, b));
        b.addEventListener('dblclick', (e) => {
          e.preventDefault();
          drop(Number(b.dataset.walkHandle));
        });
        b.addEventListener('keydown', (e) => {
          if (e.key !== 'Delete' && e.key !== 'Backspace') return;
          swallow(e);
          drop(Number(b.dataset.walkHandle));
        });
        handles[i] = b;
        layer.appendChild(b);
      }
      const b = handles[i];
      const at = screenOf(cam, frame, pts[i]);
      b.dataset.walkHandle = String(i);
      b.style.display = at ? '' : 'none';
      b.classList.toggle('last', ed?.kind === 'draft' && i === pts.length - 1);
      b.classList.toggle('first', i === 0);
      if (at) {
        b.style.left = `${at.x}px`;
        b.style.top = `${at.y}px`;
        b.setAttribute('data-x', at.x.toFixed(1));
        b.setAttribute('data-y', at.y.toFixed(1));
      }
      b.setAttribute('aria-label', t('walk.pointLabel', { n: i + 1 }));
    }
    handles = handles.slice(0, pts.length);
  };

  const drop = (i: number) => {
    const ed = editing();
    if (!ed) return;
    if (ed.kind === 'draft') removeDraftPoint(ctx, i);
    else if (ed.clip) removeWalkPoint(ctx, ed.clip, i);
  };

  const begin = (e: PointerEvent, b: HTMLElement) => {
    if (e.button !== 0) return;
    const ed = editing();
    if (!ed) return;
    swallow(e);
    const index = Number(b.dataset.walkHandle);
    b.setPointerCapture(e.pointerId);
    drag = { index, gesture: newGesture('walk'), z: ed.points[index]?.[2] ?? 0 };
    b.focus({ preventScroll: true });
  };
  layer.addEventListener('pointermove', (e) => {
    if (!drag) return;
    const ed = editing();
    const p = floorAt(e, drag.z);
    if (!ed || !p) return;
    if (ed.kind === 'draft') moveDraftPoint(ctx, drag.index, p);
    else if (ed.clip) setWalkPoint(ctx, ed.clip, drag.index, p, drag.gesture);
  });
  const endDrag = () => {
    drag = null;
  };
  layer.addEventListener('pointerup', endDrag);
  layer.addEventListener('pointercancel', endDrag);

  // ---- the clicks on the floor
  const off = new AbortController();
  scope.onDispose(() => off.abort());
  let down: { x: number; y: number; id: number } | null = null;
  vp.addEventListener(
    'pointerdown',
    (e) => {
      down = ui.get().walkTool && e.target === canvas && e.button === 0 ? { x: e.clientX, y: e.clientY, id: e.pointerId } : null;
    },
    { capture: true, signal: off.signal },
  );
  vp.addEventListener(
    'pointerup',
    (e) => {
      if (!ui.get().walkTool || e.target !== canvas) return;
      // Not swallowed: the camera controls end their drag with this release (the selection ignores a click while the tool is on).
      const d = down;
      down = null;
      if (!d || d.id !== e.pointerId || Math.hypot(e.clientX - d.x, e.clientY - d.y) > CLICK_SLOP) return;
      const p = floorAt(e);
      if (!p) {
        ctx.ui.toast(t('walk.offFloor'));
        return;
      }
      const tool = ui.get().walkTool;
      if (tool) ui.set({ walkTool: { points: [...tool.points, p] } });
    },
    { capture: true, signal: off.signal },
  );
  window.addEventListener(
    'keydown',
    (e) => {
      if (!ui.get().walkTool || isTyping(e) || e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === 'Escape') stopTracingWalk(ctx);
      else if (e.key === 'Enter') void finishWalk(ctx);
      else if (e.key === 'Backspace') undoDraftPoint(ctx);
      else return;
      e.preventDefault();
      e.stopPropagation();
    },
    { capture: true, signal: off.signal },
  );

  // ---- keeping up
  scope.watch(
    (_s, u) => u.walkTool,
    (tool) => {
      vp.toggleAttribute('data-walk-tool', tool !== null);
      chip.hidden = tool === null;
      if (tool) text.textContent = t('walk.chip', { n: String(tool.points.length) });
      finish.disabled = !tool || tool.points.length < 2;
    },
  );
  // The curve in ink: the draft's, or (in the Animation workspace) the selected walk's, which that workspace's own watcher sets.
  scope.watch(
    (_s, u) => [u.walkTool, u.workspace] as const,
    ([tool, ws]) => {
      if (tool || ws !== 'animation') port.setMotionHint?.(tool ? hintFor(ctx) : null);
    },
    (a, b) => a[0] === b[0] && a[1] === b[1],
  );
  scope.watch((s, u) => [s.animation, s.camera, u.walkTool, u.selectedClip, u.workspace, u.lookThrough] as const, place, (a, b) => a.every((x, i) => x === b[i]));
  const stop = port.onFrame(place);
  scope.onDispose(stop);
  const ro = new ResizeObserver(place);
  ro.observe(vp);
  scope.onDispose(() => ro.disconnect());

  return h('div', { class: 'vp-walk-host' }, layer, chip);
}
