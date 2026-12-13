// The brush mode in the viewport (phase E7c, UI.md §2.3): while `brushTool` is set, a press on the selected part paints on it.
// The stroke is cast from the screen onto the surface and written into the layer's mask at the texels it covers
// (core/paint-brush.ts), so it crosses UV seams with no mark; pressure from a pen scales its size and strength, and a mouse
// works as well. The toolbar at the top of the viewport has what is painted (the layer, an effect or a material), paint or
// erase, the radius, softness and strength, symmetry, the pressure switches, the layer's opacity, and undo and redo; the
// strokes are committed as they go, all with one gesture, so a stroke is one undo step and shows in the viewport as it is made.
// Orbit, pan and zoom keep working with the middle and right buttons and the wheel. The rest is core/paint*.ts.

import { PAINT_EFFECTS, paintEffect } from '../../data/paint-effects';
import { getMesh } from '../../core/meshes';
import { mat4Invert, transformPoint } from '../../core/math';
import { MAX_LAYERS, type PaintLayer } from '../../core/paint';
import { fillSurface, MaskEditor, Stroke, surfaceOf, type Brush, type Surface } from '../../core/paint-brush';
import { worldMatrix, type NodeId } from '../../core/scene';
import type { PickResult } from '../ports';
import { newGesture, segmented, select, slider, toggle } from '../components/controls';
import { openMenu, type MenuItems } from '../components/widgets';
import { h, icon, isTyping } from '../dom';
import { materialName } from '../names';
import { addPaintLayer, hasPaintUvs, makePaintUvs, paintablePart, setBrush, startBrush, stopBrush } from '../paint-commands';
import type { Ctx, Scope } from '../reactive';
import { getLang, L, lbl, t } from '../strings';

/** The name a layer shows: its own, the effect's or the material's. */
export function layerName(ctx: Ctx, layer: PaintLayer): string {
  if (layer.name) return layer.name;
  if (layer.kind === 'effect') {
    const e = paintEffect(layer.effect ?? '');
    return e ? lbl(e.label) : layer.id;
  }
  return materialName(ctx.store.get().materials[layer.material ?? ''], getLang());
}

/** Radius units the radius slider's pixels are worth when the surface under the pointer cannot be measured. */
const FALLBACK_FRACTION = 0.02;

export function viewportBrush(ctx: Ctx, scope: Scope, vp: HTMLElement): HTMLElement {
  const { store, ui, services } = ctx;
  const port = services.viewport!;
  const canvas = port.canvas;
  const tool = () => ui.get().brushTool;
  const layerOf = (): PaintLayer | undefined => {
    const tl = tool();
    return tl ? store.get().paint?.[tl.part]?.layers.find((l) => l.id === tl.layer) : undefined;
  };
  const partName = () => {
    const tl = tool();
    return (tl && store.get().scene.nodes[tl.part]?.name) ?? '';
  };

  // ---- the toolbar
  const layerSel = h('select', { class: 'select', 'aria-label': t('brush.layer'), 'data-brush-layer': '' }) as HTMLSelectElement;
  layerSel.addEventListener('change', () => setBrush(ctx, { layer: layerSel.value === '' ? null : layerSel.value }));

  const addEffect = h('button', { type: 'button', class: 'btn sm', 'data-brush-add-effect': '', 'aria-haspopup': 'menu' }, icon('plus', 14), t('brush.addEffect'));
  addEffect.addEventListener('click', () => {
    const tl = tool();
    if (!tl) return;
    const entries: MenuItems = PAINT_EFFECTS.map((e) => ({ label: lbl(e.label), aux: lbl(e.hint), run: () => void addPaintLayer(ctx, tl.part, { effect: e.key }) }));
    openMenu(addEffect, entries);
  });
  const addMaterial = h('button', { type: 'button', class: 'btn sm', 'data-brush-add-material': '', 'aria-haspopup': 'menu' }, icon('plus', 14), t('brush.addMaterial'));
  addMaterial.addEventListener('click', () => {
    const tl = tool();
    if (!tl) return;
    const s = store.get();
    const own = s.scene.nodes[tl.part]?.material;
    const entries: MenuItems = Object.values(s.materials)
      .filter((m) => m.id !== own)
      .map((m) => ({ label: materialName(m, getLang()), run: () => void addPaintLayer(ctx, tl.part, { material: m.id }) }));
    openMenu(addMaterial, entries.length > 0 ? entries : [{ label: t('brush.noOtherMaterial'), disabled: true }]);
  });

  const mode = segmented<'paint' | 'erase'>(
    [
      { value: 'paint', label: t('brush.paint'), title: t('brush.paintTip') },
      { value: 'erase', label: t('brush.erase'), title: t('brush.eraseTip') },
    ],
    'paint',
    (v) => setBrush(ctx, { mode: v }),
    { ariaLabel: t('brush.mode') },
  );
  const radius = slider({ value: 36, min: 2, max: 240, step: 1, unit: 'px', ariaLabel: t('brush.radius'), onChange: (v) => setBrush(ctx, { radiusPx: v }) });
  const softness = slider({ value: 0.5, min: 0, max: 1, step: 0.01, ariaLabel: t('brush.softness'), onChange: (v) => setBrush(ctx, { hardness: 1 - v }) });
  const strength = slider({ value: 0.6, min: 0.01, max: 1, step: 0.01, ariaLabel: t('brush.strength'), onChange: (v) => setBrush(ctx, { strength: v }) });
  const symmetry = select(
    [
      { value: 'none', label: t('brush.symmetry.none') },
      { value: 'X', label: t('brush.symmetry.X') },
      { value: 'Y', label: t('brush.symmetry.Y') },
      { value: 'Z', label: t('brush.symmetry.Z') },
    ],
    'none',
    (v) => setBrush(ctx, { symmetry: v as 'none' | 'X' | 'Y' | 'Z' }),
    t('brush.symmetry'),
  );
  const pSize = toggle(true, (v) => setBrush(ctx, { pressureSize: v }), t('brush.pressureSize'));
  const pStrength = toggle(true, (v) => setBrush(ctx, { pressureStrength: v }), t('brush.pressureStrength'));
  const field = (label: string, ...c: Node[]) => h('label', { class: 'brush-field' }, h('span', { class: 'aux' }, label), ...c);

  const opacity = slider({
    value: 1,
    min: 0,
    max: 1,
    step: 0.01,
    ariaLabel: t('brush.opacity'),
    onChange: (v, gesture) => {
      const tl = tool();
      const l = layerOf();
      if (tl && l) store.dispatch({ type: 'paint/patchLayer', part: tl.part, layer: l.id, patch: { opacity: v }, gesture, label: L('undo.brushLayer', { part: partName() }) });
    },
  });
  const shown = toggle(true, (v) => {
    const tl = tool();
    const l = layerOf();
    if (tl && l) store.dispatch({ type: 'paint/patchLayer', part: tl.part, layer: l.id, patch: { visible: v }, label: L('undo.brushLayer', { part: partName() }) });
  }, t('brush.visible'));
  const fill = h('button', { type: 'button', class: 'btn sm', 'data-brush-fill': '', 'data-tip': t('brush.fillTip'), onclick: () => fillLayer() }, t('brush.fill'));
  const clear = h('button', { type: 'button', class: 'btn sm', 'data-brush-clear': '', onclick: () => {
    const tl = tool();
    const l = layerOf();
    if (tl && l) store.dispatch({ type: 'paint/clearLayer', part: tl.part, layer: l.id, label: L('undo.brushClear', { part: partName() }) });
  } }, t('brush.clear'));
  const remove = h('button', { type: 'button', class: 'btn sm', 'data-brush-remove': '', onclick: () => {
    const tl = tool();
    const l = layerOf();
    if (!tl || !l) return;
    store.dispatch({ type: 'paint/removeLayer', part: tl.part, layer: l.id, label: L('undo.brushLayerRemove', { part: partName() }) });
    const rest = store.get().paint?.[tl.part]?.layers ?? [];
    setBrush(ctx, { layer: rest.length > 0 ? rest[rest.length - 1].id : null });
  } }, t('brush.delete'));
  const undo = h('button', { type: 'button', class: 'icon-btn', 'aria-label': t('header.undo'), 'data-tip': t('header.undo'), onclick: () => store.undo() }, icon('undo', 18));
  const redo = h('button', { type: 'button', class: 'icon-btn', 'aria-label': t('header.redo'), 'data-tip': t('header.redo'), onclick: () => store.redo() }, icon('redo', 18));
  const done = h('button', { type: 'button', class: 'btn sm', 'data-brush-done': '', onclick: () => stopBrush(ctx) }, t('brush.done'));

  const rowLayers = h('div', { class: 'brush-row', 'data-guide': 'brush-layers' }, field(t('brush.layer'), layerSel), addEffect, addMaterial, field(t('brush.opacity'), opacity.el), field(t('brush.visible'), shown.el), fill, clear, remove);
  const rowControls = h('div', { class: 'brush-row', 'data-guide': 'brush-controls' }, mode.el, field(t('brush.radius'), radius.el), field(t('brush.softness'), softness.el), field(t('brush.strength'), strength.el), field(t('brush.symmetry'), symmetry.el), field(t('brush.pressureSize'), pSize.el), field(t('brush.pressureStrength'), pStrength.el), undo, redo, done);
  const needUvs = h('div', { class: 'brush-row brush-uvs', hidden: true, 'data-brush-uvs': '' }, h('span', { class: 'note' }, t('brush.needUvs')), h('button', { type: 'button', class: 'btn sm', 'data-brush-make-uvs': '', onclick: () => {
    const tl = tool();
    if (tl) makePaintUvs(ctx, tl.part);
  } }, t('brush.makeUvs')));
  const hintLine = h('div', { class: 'brush-hint note' }, t('brush.hint'));
  const bar = h('div', { class: 'ov ov-brush', role: 'toolbar', 'aria-label': t('brush.title'), hidden: true, 'data-brush-bar': '', 'data-guide': 'brush-bar' }, h('div', { class: 'brush-title' }, h('strong', {}, t('brush.title')), h('span', { class: 'brush-part', 'data-brush-part': '' })), needUvs, rowLayers, rowControls, hintLine);

  // The circle under the pointer: the brush's radius, with its soft edge.
  const ring = h('div', { class: 'brush-ring', hidden: true }, h('div', { class: 'brush-ring-in' }));
  vp.append(ring);
  scope.onDispose(() => ring.remove());

  // Everything the toolbar shows follows the state.
  scope.watch(
    (_s, u) => u.brushTool,
    (tl) => {
      vp.toggleAttribute('data-brush-tool', tl !== null);
      bar.hidden = tl === null;
      if (!tl) {
        ring.hidden = true;
        return;
      }
      mode.set(tl.mode);
      radius.set(tl.radiusPx);
      softness.set(1 - tl.hardness);
      strength.set(tl.strength);
      symmetry.set(tl.symmetry);
      pSize.set(tl.pressureSize);
      pStrength.set(tl.pressureStrength);
      sizeRing(tl.radiusPx, tl.hardness);
    },
    (a, b) => JSON.stringify(a) === JSON.stringify(b),
  );
  scope.watch(
    (s, u) => [u.brushTool?.part ?? null, u.brushTool?.layer ?? null, s.paint, s.materials, s.scene.nodes] as const,
    ([part, layer]) => {
      const tl = tool();
      if (!tl || part === null) return;
      const s = store.get();
      (bar.querySelector('[data-brush-part]') as HTMLElement).textContent = ` · ${s.scene.nodes[part]?.name ?? ''}`;
      const layers = s.paint?.[part]?.layers ?? [];
      layerSel.replaceChildren(h('option', { value: '' }, layers.length === 0 ? t('brush.noLayer') : t('brush.pickLayer')), ...layers.map((l) => h('option', { value: l.id }, `${l.visible ? '' : '(–) '}${layerName(ctx, l)}`)));
      layerSel.value = layer ?? '';
      const l = layers.find((x) => x.id === layer);
      opacity.set(l?.opacity ?? 1);
      shown.set(l?.visible ?? true);
      for (const b of [fill, clear, remove]) b.disabled = !l;
      opacity.setDisabled?.(!l);
      addEffect.disabled = layers.length >= MAX_LAYERS;
      addMaterial.disabled = layers.length >= MAX_LAYERS;
      needUvs.hidden = hasPaintUvs(ctx, part);
    },
    (a, b) => a.every((x, i) => Object.is(x, b[i])),
  );
  // The selection moved: the mode follows to another part, or ends when none can be painted.
  scope.watch(
    (s, u) => (u.brushTool ? [paintablePart(ctx), s.scene.nodes] : null),
    (v) => {
      const tl = tool();
      if (!tl || !v) return;
      const now = v[0] as NodeId | null;
      if (now === tl.part) return;
      if (!store.get().scene.nodes[tl.part]) return void stopBrush(ctx);
      if (now) {
        stopBrush(ctx);
        startBrush(ctx);
      }
    },
    (a, b) => (a === null || b === null ? a === b : a[0] === b[0]),
  );

  function sizeRing(px: number, hardness: number): void {
    ring.style.width = ring.style.height = `${px * 2}px`;
    (ring.firstElementChild as HTMLElement).style.inset = `${px * (1 - hardness)}px`;
  }

  // ---- the surface under the pointer
  const surfaces = new Map<string, Surface | null>();
  const surfaceFor = (id: string): Surface | null => {
    if (!surfaces.has(id)) {
      const data = getMesh(id);
      surfaces.set(id, data ? surfaceOf(data, 1) : null);
    }
    return surfaces.get(id) ?? null;
  };
  const local = (e: { clientX: number; clientY: number }) => {
    const r = canvas.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };
  const toLocal = (part: NodeId, point: readonly number[]): [number, number, number] => transformPoint(mat4Invert(worldMatrix(store.get(), part)), point);
  let unitsPerPx = 0;
  /** The part's own length one pixel of the brush's radius is worth at a pick: from a second pick a radius away. */
  const radiusAt = (part: NodeId, hit: PickResult, x: number, y: number, radiusPx: number): number => {
    const a = toLocal(part, hit.point);
    for (const [dx, dy] of [[radiusPx, 0], [-radiusPx, 0], [0, radiusPx]]) {
      const other = port.pick(x + dx, y + dy);
      if (other && other.node === part) {
        const b = toLocal(part, other.point);
        const d = Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
        if (d > 0) {
          unitsPerPx = d / radiusPx;
          return d;
        }
      }
    }
    if (unitsPerPx === 0) {
      const m = store.get().scene.nodes[part].mesh;
      const b = m?.bounds;
      unitsPerPx = b ? (Math.hypot(b.max[0] - b.min[0], b.max[1] - b.min[1], b.max[2] - b.min[2]) * FALLBACK_FRACTION) / 8 : 1;
    }
    return unitsPerPx * radiusPx;
  };

  // ---- fill the layer (the whole part)
  function fillLayer(): void {
    const tl = tool();
    const l = layerOf();
    if (!tl || !l) return;
    const mesh = store.get().scene.nodes[tl.part]?.mesh;
    const surface = mesh ? surfaceFor(mesh.id) : null;
    if (!surface) return void ui.toast(t('brush.needUvs'));
    const ed = new MaskEditor(l);
    fillSurface(ed, surface, tl.mode);
    store.dispatch({ type: 'paint/tiles', part: tl.part, layer: l.id, tiles: ed.flush(), label: L('undo.brushFill', { part: partName() }) });
  }

  // ---- the pointer
  interface Active {
    id: number;
    layer: string;
    part: NodeId;
    editor: MaskEditor;
    stroke: Stroke;
    gesture: string;
    scheduled: boolean;
    erase: boolean;
  }
  let active: Active | null = null;

  const flush = (a: Active): void => {
    a.scheduled = false;
    if (!a.editor.changed) return;
    store.dispatch({ type: 'paint/tiles', part: a.part, layer: a.layer, tiles: a.editor.flush(), gesture: a.gesture, label: L('undo.brushStroke', { part: partName() }) });
  };

  const dab = (a: Active, e: PointerEvent): void => {
    const tl = tool();
    if (!tl) return;
    const p = local(e);
    const hit = port.pick(p.x, p.y);
    if (!hit || hit.node !== a.part) {
      a.stroke.lift();
      return;
    }
    // Pen pressure scales size and strength when asked; a mouse is a steady 1.
    const pressure = e.pointerType === 'pen' ? Math.max(0.05, e.pressure) : 1;
    const radiusPx = tl.radiusPx;
    (a.stroke.brush as Brush).radius = radiusAt(a.part, hit, p.x, p.y, radiusPx);
    a.stroke.at(toLocal(a.part, hit.point), pressure);
    if (!a.scheduled) {
      a.scheduled = true;
      requestAnimationFrame(() => flush(a));
    }
  };

  vp.addEventListener(
    'pointerdown',
    (e) => {
      const tl = tool();
      if (!tl || e.target !== canvas) return;
      // The camera keeps the other buttons.
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      e.stopImmediatePropagation();
      e.preventDefault();
      if (active) return;
      const p = local(e);
      const hit = port.pick(p.x, p.y);
      if (!hit) return;
      if (hit.node !== tl.part) {
        ui.toast(t('brush.wrongPart', { part: partName() }));
        return;
      }
      const mesh = store.get().scene.nodes[tl.part]?.mesh;
      const surface = mesh ? surfaceFor(mesh.id) : null;
      if (!surface) {
        ui.toast(t('brush.needUvs'));
        return;
      }
      let layer = layerOf();
      if (!layer) {
        // The first stroke of a part with no layer makes the usual one.
        layer = addPaintLayer(ctx, tl.part, { effect: 'dust' }) ?? undefined;
        if (!layer) return;
      }
      const live = tool()!;
      try {
        canvas.setPointerCapture(e.pointerId);
      } catch {
        // Synthetic events have no pointer to capture.
      }
      const erase = live.mode === 'erase' || e.ctrlKey || e.metaKey || (e.buttons & 32) !== 0;
      const brush: Brush = { radius: 1, hardness: live.hardness, strength: live.strength, mode: erase ? 'erase' : 'paint' };
      const b = store.get().scene.nodes[tl.part].mesh?.bounds;
      const centre = b ? (live.symmetry === 'X' ? (b.min[0] + b.max[0]) / 2 : live.symmetry === 'Y' ? (b.min[1] + b.max[1]) / 2 : (b.min[2] + b.max[2]) / 2) : 0;
      const layerNow = store.get().paint?.[tl.part]?.layers.find((l) => l.id === layer!.id) ?? layer;
      const stroke = new Stroke(new MaskEditor(layerNow), brush, surface, {
        pressureSize: live.pressureSize && e.pointerType === 'pen',
        pressureStrength: live.pressureStrength && e.pointerType === 'pen',
        ...(live.symmetry !== 'none' ? { symmetry: live.symmetry, symmetryOffset: centre } : {}),
      });
      active = { id: e.pointerId, layer: layer.id, part: tl.part, editor: stroke.editor, stroke, gesture: newGesture('brush'), scheduled: false, erase };
      dab(active, e);
    },
    true,
  );
  vp.addEventListener(
    'pointermove',
    (e) => {
      const tl = tool();
      if (!tl) return;
      const p = local(e);
      ring.hidden = e.target !== canvas;
      ring.style.left = `${p.x}px`;
      ring.style.top = `${p.y}px`;
      if (!active || e.pointerId !== active.id) return;
      e.stopImmediatePropagation();
      const list = typeof e.getCoalescedEvents === 'function' ? e.getCoalescedEvents() : [];
      for (const c of list.length > 0 ? list : [e]) dab(active, c);
    },
    true,
  );
  const up = (e: PointerEvent) => {
    if (!active || e.pointerId !== active.id) return;
    const a = active;
    active = null;
    flush(a);
    a.stroke.lift();
    try {
      canvas.releasePointerCapture(e.pointerId);
    } catch {
      // Not captured.
    }
  };
  vp.addEventListener('pointerup', up, true);
  vp.addEventListener('pointercancel', up, true);
  vp.addEventListener('pointerleave', () => (ring.hidden = true));

  // ---- the keys: [ ] for the radius, Shift [ ] for the strength, E erase, X swaps, Esc leaves.
  const onKey = (e: KeyboardEvent) => {
    const tl = tool();
    if (!tl || isTyping(e) || e.ctrlKey || e.metaKey || e.altKey) return;
    const stop = () => {
      e.preventDefault();
      e.stopImmediatePropagation();
    };
    if (e.key === 'Escape') {
      stop();
      stopBrush(ctx);
    } else if (e.code === 'BracketLeft' || e.code === 'BracketRight') {
      stop();
      const up = e.code === 'BracketRight';
      if (e.shiftKey) setBrush(ctx, { strength: Math.min(1, Math.max(0.01, tl.strength + (up ? 0.05 : -0.05))) });
      else setBrush(ctx, { radiusPx: Math.min(240, Math.max(2, Math.round(tl.radiusPx * (up ? 1.15 : 1 / 1.15)))) });
    } else if (e.key === 'e' || e.key === 'E') {
      stop();
      setBrush(ctx, { mode: 'erase' });
    } else if (e.key === 'x' || e.key === 'X') {
      stop();
      setBrush(ctx, { mode: tl.mode === 'paint' ? 'erase' : 'paint' });
    } else if (e.key === 'p' || e.key === 'P') {
      stop();
      setBrush(ctx, { mode: 'paint' });
    }
  };
  window.addEventListener('keydown', onKey, true);
  scope.onDispose(() => window.removeEventListener('keydown', onKey, true));

  return bar;
}
