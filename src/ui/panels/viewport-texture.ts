// Placing a material's texture by dragging in the viewport (phase Y8, UI.md §2.3). While `textureTool` is set, a
// press on a part that carries the material grabs the texel under the pointer: a drag moves the mapping so that
// texel follows the pointer over the surface, Shift+drag (or the wheel) scales it about that point, Ctrl or Alt+drag
// turns it about it; with touch one finger moves and two pinch and twist. The maths is core/texture-drag.ts; this
// reads the pointer, finds the texel through the viewport's pick and writes the slot's mapping (its own, or the
// material's shared one) as one undo entry per gesture. The inspector's fields follow because they read the same
// mapping. It takes the pointer before the camera, the gizmo and the selection do, as the label tool does.

import { getMesh } from '../../core/meshes';
import { partMaterials } from '../../core/materials';
import { selectedNodes, worldMatrix, type NodeId } from '../../core/scene';
import { baseCoords, dominantAxis, GESTURE_MIN_RADIUS, distanceZoom, retarget, turnStep, uvAtPoint, zoomFromWheel } from '../../core/texture-drag';
import { placeLabel, slotMapping, type TextureAxis, type TextureMapping } from '../../core/textures';
import type { PickResult } from '../ports';
import { newGesture } from '../components/controls';
import { h } from '../dom';
import { materialLabel, materialName, dyn } from '../names';
import type { Ctx, Scope } from '../reactive';
import { getLang, L, t } from '../strings';
import { cycleTextureSlot, partsWith, slotLabel, stopPlacingTexture } from '../texture-commands';
import { carries } from './viewport-labels';

type Kind = 'move' | 'scale' | 'turn' | 'pinch';

interface Grab {
  gesture: string;
  kind: Kind;
  /** The mapping when the gesture (or the pinch) began, and the texel grabbed in it. */
  m0: TextureMapping;
  c0: [number, number];
  boxAxis: TextureAxis;
  aspect: number;
  startX: number;
  startY: number;
  /** Pinch: the fingers' distance and angle when it began. */
  d0: number;
  a0: number;
  /** Scale and turn: the first pointer position outside the dead radius (the reference the distance or the angle is measured from), and the turn so far. */
  ref: [number, number] | null;
  turned: number;
}

/** A wheel notch within this many ms of the last one is the same undo entry. */
const WHEEL_GESTURE_MS = 500;
const round = (x: number): number => Math.round(x * 1e6) / 1e6;

export function viewportTexture(ctx: Ctx, scope: Scope, vp: HTMLElement): HTMLElement {
  const { store, ui, services } = ctx;
  const port = services.viewport!;
  const canvas = port.canvas;

  // ---- the chip
  const text = h('span', { class: 'chip-text' });
  const cycle = h('button', { type: 'button', class: 'btn sm', 'data-texture-cycle': '', onclick: () => cycleTextureSlot(ctx) }, t('viewport.textureNext'));
  const shared = h('span', { class: 'note', 'data-texture-shared': '' });
  const chip = h('div', { class: 'ov ov-pick ov-texture-tool', role: 'status', hidden: true, 'data-texture-chip': '', 'data-guide': 'texture-chip' }, text, cycle, shared);
  scope.watch(
    (s, u) => [u.textureTool, s.materials, s.scene.nodes, s.selection] as const,
    ([tool]) => {
      vp.toggleAttribute('data-texture-tool', tool !== null);
      chip.hidden = tool === null;
      if (!tool) return;
      const s = store.get();
      const m = s.materials[tool.material];
      // The material or the slot went away, or the selection moved off every part that shows it: the mode ends.
      const stillOn = m && m.textures[tool.slot] && selectedNodes(s).some((id) => s.scene.nodes[id]?.kind === 'PART' && partMaterials(s.scene.nodes[id]).includes(tool.material));
      if (!stillOn) {
        stopPlacingTexture(ctx);
        return;
      }
      const slots = (['color', 'roughness', 'metal', 'normal', 'alpha', 'emission'] as const).filter((k) => m.textures[k]);
      text.textContent = t('viewport.placeTexture', { slot: t(dyn(`texture.slot.${tool.slot}`)), material: materialName(m, getLang()) });
      cycle.style.display = slots.length > 1 ? '' : 'none';
      const n = partsWith(ctx, tool.material).length;
      shared.style.display = n > 1 ? '' : 'none';
      shared.textContent = n > 1 ? t('viewport.textureShared', { n: String(n) }) : '';
    },
    (a, b) => a[0] === b[0] && a[1] === b[1] && a[2] === b[2] && a[3] === b[3],
  );

  // ---- reading the surface
  const off = new AbortController();
  scope.onDispose(() => off.abort());
  const listen = { signal: off.signal };
  const local = (e: { clientX: number; clientY: number }) => {
    const r = canvas.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };
  const swallow = (e: Event) => {
    e.stopImmediatePropagation();
    e.preventDefault();
  };

  /** The slot's mapping now and whether it is the slot's own. */
  const current = (): { m: TextureMapping; own: boolean; aspect: number } | null => {
    const tool = ui.get().textureTool;
    const mat = tool && store.get().materials[tool.material];
    const slot = mat && mat.textures[tool!.slot];
    if (!tool || !mat || !slot) return null;
    return { m: slotMapping(mat.textures, tool.slot), own: slot.mapping !== null, aspect: slot.image.width / slot.image.height };
  };

  /** The pick under a pointer when it is on a part that carries the material. */
  const hitAt = (x: number, y: number): PickResult | null => {
    const tool = ui.get().textureTool;
    const hit = tool && port.pick(x, y);
    return hit && tool && carries(ctx, hit.node, hit.face, tool.material) ? hit : null;
  };

  /** The mapping's own coordinates of a pick (part space), or null where it has none (UV without texture coordinates). */
  const coordsOf = (hit: PickResult, m: TextureMapping, aspect: number, boxAxis?: TextureAxis): { c: [number, number]; axis: TextureAxis } | null => {
    const s = store.get();
    const node = s.scene.nodes[hit.node as NodeId];
    const at = placeLabel(worldMatrix(s, hit.node), hit.point, hit.normal);
    let uv: [number, number] | undefined;
    if (m.projection === 'UV') {
      const data = node.mesh ? getMesh(node.mesh.id) : undefined;
      const got = data ? uvAtPoint(data, hit.face, at.origin, m.uvSet) : null;
      if (!got) return null;
      uv = got;
    }
    const axis = boxAxis ?? dominantAxis(at.normal);
    return { c: baseCoords(m, at.origin, at.normal, aspect, uv, axis), axis };
  };

  const write = (patch: Partial<TextureMapping>, gesture: string): void => {
    const tool = ui.get().textureTool;
    const cur = current();
    if (!tool || !cur) return;
    const mat = store.get().materials[tool.material];
    store.dispatch({
      type: 'texture/setMapping',
      material: tool.material,
      ...(cur.own ? { slot: tool.slot } : {}),
      patch,
      gesture,
      label: L('undo.texturePlace', { slot: slotLabel(tool.slot), material: materialLabel(mat) }),
    });
  };

  /** Starts a grab at a pick: the mapping as it is now and the texel under the pointer. */
  const grab = (hit: PickResult, kind: Kind, x: number, y: number, gesture: string, keepAxis?: TextureAxis): Grab | null => {
    const cur = current();
    if (!cur) return null;
    const got = coordsOf(hit, cur.m, cur.aspect, keepAxis);
    if (!got) {
      ui.toast(t('texture.place.noUv'));
      return null;
    }
    return { gesture, kind, m0: cur.m, c0: got.c, boxAxis: got.axis, aspect: cur.aspect, startX: x, startY: y, d0: 1, a0: 0, ref: null, turned: 0 };
  };

  // ---- the pointer
  const fingers = new Map<number, { x: number; y: number }>();
  let g: Grab | null = null;
  let primary = -1;

  const pinchOf = (): { x: number; y: number; d: number; a: number } | null => {
    const pts = [...fingers.values()];
    if (pts.length < 2) return null;
    const [p, q] = pts;
    return { x: (p.x + q.x) / 2, y: (p.y + q.y) / 2, d: Math.max(1, Math.hypot(q.x - p.x, q.y - p.y)), a: (Math.atan2(q.y - p.y, q.x - p.x) * 180) / Math.PI };
  };

  vp.addEventListener(
    'pointerdown',
    (e) => {
      if (!ui.get().textureTool || e.target !== canvas) return;
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      swallow(e);
      const p = local(e);
      try {
        canvas.setPointerCapture(e.pointerId);
      } catch {
        // Synthetic events have no pointer to capture.
      }
      fingers.set(e.pointerId, p);
      if (g && e.pointerType === 'touch') {
        // A second finger: from here the pair moves, scales and turns the image about where they are.
        const pair = pinchOf();
        const hit = pair && hitAt(pair.x, pair.y);
        const next = hit && pair ? grab(hit, 'pinch', pair.x, pair.y, g.gesture) : null;
        if (next && pair) {
          next.d0 = pair.d;
          next.a0 = pair.a;
          g = next;
        }
        return;
      }
      const hit = hitAt(p.x, p.y);
      if (!hit) {
        const tool = ui.get().textureTool;
        if (tool && port.pick(p.x, p.y)) {
          const m = store.get().materials[tool.material];
          ui.toast(t('viewport.labelWrongPart', { material: m ? materialName(m, getLang()) : '' }));
        }
        return;
      }
      const kind: Kind = e.shiftKey ? 'scale' : e.ctrlKey || e.altKey || e.metaKey ? 'turn' : 'move';
      g = grab(hit, kind, p.x, p.y, newGesture('texture'));
      if (g) primary = e.pointerId;
    },
    { capture: true, signal: off.signal },
  );

  window.addEventListener(
    'pointermove',
    (e) => {
      if (!fingers.has(e.pointerId)) return;
      const p = local(e);
      fingers.set(e.pointerId, p);
      if (!g) return;
      if (g.kind === 'pinch') {
        const pair = pinchOf();
        if (!pair) return;
        const hit = hitAt(pair.x, pair.y);
        const cur = hit && coordsOf(hit, g.m0, g.aspect, g.boxAxis);
        const c1 = cur ? cur.c : g.c0;
        const r = retarget(g.m0, g.c0, c1, pair.d / g.d0, -(pair.a - g.a0));
        write({ offset: [round(r.offset[0]), round(r.offset[1])], repeat: r.repeat, rotationDeg: round(r.rotationDeg) }, g.gesture);
        return;
      }
      if (e.pointerId !== primary) return;
      if (g.kind === 'move') {
        const hit = hitAt(p.x, p.y);
        const cur = hit && coordsOf(hit, g.m0, g.aspect, g.boxAxis);
        if (!cur) return;
        const r = retarget(g.m0, g.c0, cur.c);
        write({ offset: [round(r.offset[0]), round(r.offset[1])] }, g.gesture);
      } else {
        // Scale: the change in distance from the grabbed point. Turn: the change in angle about it, as the hand moves.
        const center: [number, number] = [g.startX, g.startY];
        const at: [number, number] = [p.x, p.y];
        if (!g.ref) {
          if (Math.hypot(p.x - g.startX, p.y - g.startY) >= GESTURE_MIN_RADIUS) g.ref = at;
          return;
        }
        if (g.kind === 'scale') {
          const z = distanceZoom(center, g.ref, at);
          if (z === null) return;
          const r = retarget(g.m0, g.c0, g.c0, z);
          write({ offset: [round(r.offset[0]), round(r.offset[1])], repeat: r.repeat }, g.gesture);
        } else {
          const step = turnStep(center, g.ref, at);
          if (step === null) return;
          g.turned += step;
          g.ref = at;
          const r = retarget(g.m0, g.c0, g.c0, 1, g.turned);
          write({ offset: [round(r.offset[0]), round(r.offset[1])], rotationDeg: round(r.rotationDeg) }, g.gesture);
        }
      }
    },
    listen,
  );

  const end = (e: PointerEvent) => {
    if (!fingers.has(e.pointerId)) return;
    fingers.delete(e.pointerId);
    swallow(e);
    try {
      canvas.releasePointerCapture(e.pointerId);
    } catch {
      // Not captured.
    }
    if (!g) return;
    const left = [...fingers.entries()][0];
    if (g.kind === 'pinch' && left) {
      // One finger stays: it carries on as a move from where the pinch left the image, in the same undo entry.
      const hit = hitAt(left[1].x, left[1].y);
      const next = hit ? grab(hit, 'move', left[1].x, left[1].y, g.gesture, g.boxAxis) : null;
      g = next;
      primary = left[0];
      return;
    }
    if (fingers.size === 0 || e.pointerId === primary) {
      g = null;
      primary = -1;
    }
  };
  window.addEventListener('pointerup', end, { capture: true, signal: off.signal });
  window.addEventListener('pointercancel', end, { capture: true, signal: off.signal });
  // While the mode is on, a release on the canvas is not a click that selects.
  vp.addEventListener(
    'pointerup',
    (e) => {
      if (ui.get().textureTool && e.target === canvas) swallow(e);
    },
    { capture: true, signal: off.signal },
  );

  // ---- the wheel: scale about the point under the pointer
  let wheelGesture = '';
  let wheelAt = 0;
  vp.addEventListener(
    'wheel',
    (e) => {
      if (!ui.get().textureTool || e.target !== canvas) return;
      swallow(e);
      const p = local(e);
      const hit = hitAt(p.x, p.y);
      const cur = current();
      if (!hit || !cur) return;
      const got = coordsOf(hit, cur.m, cur.aspect);
      if (!got) return;
      const now = Date.now();
      if (!wheelGesture || now - wheelAt > WHEEL_GESTURE_MS) wheelGesture = newGesture('texture');
      wheelAt = now;
      const r = retarget(cur.m, got.c, got.c, zoomFromWheel(e.deltaY));
      write({ offset: [round(r.offset[0]), round(r.offset[1])], repeat: r.repeat }, wheelGesture);
    },
    { capture: true, passive: false, signal: off.signal },
  );

  window.addEventListener(
    'keydown',
    (e) => {
      if (e.key !== 'Escape' || !ui.get().textureTool) return;
      e.preventDefault();
      e.stopPropagation();
      g = null;
      fingers.clear();
      stopPlacingTexture(ctx);
    },
    { capture: true, signal: off.signal },
  );
  return chip;
}
