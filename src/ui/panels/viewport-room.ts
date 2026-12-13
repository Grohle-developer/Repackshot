// The handles on the openings of the selected room (phase K2, UI.md §2.3): a round handle at the middle of each window or
// door moves it along its wall and up or down (position and sill), a square one at its upper far corner resizes it. They
// are interface DOM over the canvas, like the points of a camera walk (viewport-walk.ts): the engine's image never contains
// them. A drag is a stream of `room/setOpening` actions with one gesture token, so it is one undo entry; an opening is kept
// inside its wall and refused where it would lie on another one (core/room-ops.ts), so a handle never makes a room invalid.
//
// The place of a handle and the ray of a pointer come from the camera as it is drawn (core/camera-walk.ts).

import { cameraFrameRect } from '../../core/camera';
import { planePoint, screenOf } from '../../core/camera-walk';
import { mat4Invert, transformDirection, transformPoint, type Vec3 } from '../../core/math';
import { movedOpening, openingSpan, resizedOpening, wallCoords, wallFrame, wallPoint } from '../../core/room';
import { roomOf } from '../../core/room-ops';
import { effectiveVisible, worldMatrix } from '../../core/scene';
import { viewedCamera } from '../../core/view-objects';
import * as cmd from '../commands';
import { newGesture } from '../components/controls';
import { h } from '../dom';
import type { Ctx, Scope } from '../reactive';
import { t } from '../strings';
import { walkViewCamera } from '../walk-commands';

type Mode = 'move' | 'resize';

export function viewportRoom(ctx: Ctx, scope: Scope, vp: HTMLElement): HTMLElement {
  const { store, ui, services } = ctx;
  const port = services.viewport!;
  const canvas = port.canvas;
  const layer = h('div', { class: 'vp-room', 'data-room-handles': '' });
  const handles = new Map<string, HTMLButtonElement>();
  let drag: { room: string; opening: string; mode: Mode; gesture: string } | null = null;

  const frameOf = () => cameraFrameRect(viewedCamera(store.get(), ui.get().lookThrough), vp.clientWidth, vp.clientHeight);
  const local = (e: { clientX: number; clientY: number }) => {
    const r = canvas.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };

  /** The room whose openings are shown: the selected one (or the one a selected surface belongs to), if it is shown. */
  const current = (): string | null => {
    const s = store.get();
    const id = roomOf(s, s.selection.ids[0]);
    if (!id || !effectiveVisible(s, id) || s.selection.level === 'FACES') return null;
    return s.scene.nodes[id].room?.style === 'ROOM' ? id : null;
  };

  const place = () => {
    const s = store.get();
    const id = current();
    const wanted = new Set<string>();
    if (id && !ui.get().walkTool) {
      const spec = s.scene.nodes[id].room!;
      const world = worldMatrix(s, id);
      const cam = walkViewCamera(ctx);
      const frame = frameOf();
      for (const o of spec.openings) {
        const f = wallFrame(spec, o.wall);
        const [s0, s1] = openingSpan(spec, o);
        const spots: [Mode, Vec3][] = [
          ['move', wallPoint(f, (s0 + s1) / 2, o.sill + o.height / 2)],
          ['resize', wallPoint(f, s1, o.sill + o.height)],
        ];
        for (const [mode, p] of spots) {
          const key = `${o.id}:${mode}`;
          wanted.add(key);
          let b = handles.get(key);
          if (!b) {
            b = h('button', { type: 'button', class: `room-handle room-handle-${mode}`, 'data-room-handle': key }) as HTMLButtonElement;
            b.addEventListener('pointerdown', (e) => begin(e, b!, o.id, mode));
            handles.set(key, b);
            layer.appendChild(b);
          }
          const at = screenOf(cam, frame, transformPoint(world, p));
          b.style.display = at ? '' : 'none';
          b.setAttribute('aria-label', t(mode === 'move' ? 'room.handle.move' : 'room.handle.resize', { opening: cmd.openingName(spec, o.id) }));
          if (at) {
            b.style.left = `${at.x}px`;
            b.style.top = `${at.y}px`;
            b.setAttribute('data-x', at.x.toFixed(1));
            b.setAttribute('data-y', at.y.toFixed(1));
          }
        }
      }
    }
    for (const [key, b] of handles) {
      if (wanted.has(key)) continue;
      b.remove();
      handles.delete(key);
    }
  };

  const begin = (e: PointerEvent, b: HTMLElement, opening: string, mode: Mode) => {
    if (e.button !== 0) return;
    const room = current();
    if (!room) return;
    e.stopImmediatePropagation();
    e.preventDefault();
    b.setPointerCapture(e.pointerId);
    drag = { room, opening, mode, gesture: newGesture('room') };
    b.focus({ preventScroll: true });
  };

  layer.addEventListener('pointermove', (e) => {
    if (!drag) return;
    const s = store.get();
    const spec = s.scene.nodes[drag.room]?.room;
    const o = spec?.openings.find((x) => x.id === drag!.opening);
    if (!spec || !o) return;
    const world = worldMatrix(s, drag.room);
    const f = wallFrame(spec, o.wall);
    const p = local(e);
    // The pointer's ray against the plane of the opening's wall, in world space, then into the room's own.
    const hit = planePoint(walkViewCamera(ctx), frameOf(), p.x, p.y, transformPoint(world, wallPoint(f, 0, 0)), transformDirection(world, f.normal));
    if (!hit) return;
    const at = wallCoords(spec, o.wall, transformPoint(mat4Invert(world), hit));
    const patch = drag.mode === 'move' ? movedOpening(spec, o, at.s, at.z) : resizedOpening(spec, o, at.s, at.z);
    cmd.setOpening(ctx, drag.room, o.id, patch, drag.mode, undefined, drag.gesture);
  });
  const end = () => {
    drag = null;
  };
  layer.addEventListener('pointerup', end);
  layer.addEventListener('pointercancel', end);

  scope.watch((st, u) => [st.scene.nodes, st.selection, st.camera, u.lookThrough, u.walkTool] as const, place, (a, b) => a.every((x, i) => x === b[i]));
  scope.onDispose(port.onFrame(place));
  const ro = new ResizeObserver(place);
  ro.observe(vp);
  scope.onDispose(() => ro.disconnect());
  return layer;
}
