// L10, Orbit: with a light's Orbit placement on, a drag anywhere on the viewport (a mouse, a pen or a finger) carries the
// light around the product, or around the point a click picked, and does not move the camera. The light keeps its distance
// and its aim (core/light-placement.ts `orbitLight`); the whole drag is one undo entry. A click (a press that does not
// move) picks the centre: on a part, that point; on nothing, the centre of the product again. Esc ends the mode.

import { activeCamera, cameraBasis } from '../../core/camera';
import { orbitLight, orbitSign } from '../../core/light-placement';
import type { LightInstance } from '../../core/lighting';
import type { ProjectState } from '../../core/store';
import { newGesture } from '../components/controls';
import { lightLabel } from '../commands';
import type { Ctx } from '../reactive';
import { L } from '../strings';

/** Degrees of azimuth or elevation for each pixel of the drag. */
export const ORBIT_DEG_PER_PIXEL = 0.4;

/** A press that moves less than this many pixels is a click. */
const CLICK_PIXELS = 4;

/**
 * The turn (azimuth, elevation, degrees) a drag of `dx`, `dy` pixels makes: right is `sign` times positive azimuth (the sign
 * that carries the light to the right of the screen), up is up. Pure, for the tests.
 */
export function orbitDelta(dx: number, dy: number, sign: 1 | -1): { dAz: number; dEl: number } {
  return { dAz: sign * dx * ORBIT_DEG_PER_PIXEL, dEl: -dy * ORBIT_DEG_PER_PIXEL };
}

interface Drag {
  start: ProjectState;
  light: LightInstance;
  x: number;
  y: number;
  pointer: number;
  gesture: string;
  sign: 1 | -1;
  moved: boolean;
}

export function orbitGesture(
  ctx: Ctx,
  vp: HTMLElement,
  canvas: HTMLCanvasElement,
  signal: AbortSignal,
  local: (e: { clientX: number; clientY: number }) => { x: number; y: number },
): void {
  const { store, ui, services } = ctx;
  let drag: Drag | null = null;
  const mode = () => {
    const pm = ui.get().pickMode;
    return pm?.kind === 'orbit' ? pm : null;
  };
  vp.addEventListener(
    'pointerdown',
    (e) => {
      const pm = mode();
      if (!pm || e.target !== canvas) return;
      // Taken before the camera's controls see it: orbiting a light does not orbit the camera. A second finger is not the camera's either.
      e.stopPropagation();
      e.preventDefault();
      if (drag || e.button !== 0) return;
      const start = store.get();
      const light = start.studio.lights.find((l) => l.id === pm.light);
      if (!light) return;
      const cam = activeCamera(start);
      const right = cameraBasis(cam.azimuth, cam.elevation).right;
      canvas.focus({ preventScroll: true });
      const p = local(e);
      drag = { start, light, x: p.x, y: p.y, pointer: e.pointerId, gesture: newGesture('orbit'), sign: orbitSign(start, light, pm.centre, right), moved: false };
      try {
        canvas.setPointerCapture(e.pointerId);
      } catch {
        // Synthetic events have no active pointer to capture.
      }
    },
    { capture: true, signal },
  );
  window.addEventListener(
    'pointermove',
    (e) => {
      const pm = mode();
      if (!drag || !pm || e.pointerId !== drag.pointer) return;
      const p = local(e);
      const dx = p.x - drag.x;
      const dy = p.y - drag.y;
      if (!drag.moved && Math.hypot(dx, dy) <= CLICK_PIXELS) return;
      drag.moved = true;
      const { dAz, dEl } = orbitDelta(dx, dy, drag.sign);
      const patch = orbitLight(drag.start, drag.light, pm.centre, dAz, dEl);
      if (!patch) return;
      store.dispatch({ type: 'studio/setLight', id: drag.light.id, patch, gesture: drag.gesture, label: L('undo.orbitLight', { name: lightLabel(drag.start, drag.light.id) }) });
    },
    { signal },
  );
  const end = (e: PointerEvent) => {
    if (!drag || e.pointerId !== drag.pointer) return;
    const d = drag;
    drag = null;
    try {
      canvas.releasePointerCapture(e.pointerId);
    } catch {
      // Not captured.
    }
    const pm = mode();
    if (!pm || d.moved || e.type === 'pointercancel') return;
    // A click: the centre of the orbit is the point on the part, or the product's centre again.
    const p = local(e);
    const hit = services.viewport?.pick(p.x, p.y);
    ui.set({ pickMode: { kind: 'orbit', light: pm.light, centre: hit ? [hit.point[0], hit.point[1], hit.point[2]] : null } });
  };
  window.addEventListener('pointerup', end, { signal });
  window.addEventListener('pointercancel', end, { signal });
}
