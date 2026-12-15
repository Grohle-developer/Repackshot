// The brush mode in the viewport (phase E7c, UI.md §2.3): while `brushTool` is set, a press on the selected part paints on it.
// The stroke is cast from the screen onto the surface and written into the layer's mask at the texels it covers
// (core/paint-brush.ts), so it crosses UV seams with no mark; pressure from a pen scales its size and strength, and a mouse
// works as well. The brush's controls are a dock beside the image (a column of the app's grid, never over the part being
// painted) in three steps: what is painted (the layer, an effect or a material, its opacity and eye), the brush (paint or
// erase, the radius, softness and strength, symmetry, the pressure switches, undo and redo) and how to paint on the part; a
// chip over the viewport says in one line what the mode is, and Done or Esc leaves it. The strokes are committed as they go,
// all with one gesture, so a stroke is one undo step and shows in the viewport as it is made. A mouse keeps orbit, pan and
// zoom on the middle and right buttons and the wheel; on a touch screen one finger paints and two fingers move the view (the
// press of the first is handed to the camera's controls, so a pinch never leaves a mark). The rest is core/paint*.ts.

import { PAINT_EFFECTS, paintEffect } from '../../data/paint-effects';
import { getMesh } from '../../core/meshes';
import { mat4Invert, transformPoint, type Mat4 } from '../../core/math';
import { MAX_LAYERS, type PaintLayer } from '../../core/paint';
import { fillSurface, MaskEditor, Stroke, surfaceOf, type Brush, type Surface } from '../../core/paint-brush';
import { brushNormal, normalThrough } from '../../core/paint-surface';
import { worldMatrix, type NodeId } from '../../core/scene';
import type { PickResult } from '../ports';
import { newGesture, segmented, select, slider, toggle } from '../components/controls';
import { openMenu, type MenuItems } from '../components/widgets';
import { h, icon, isTyping, type Child } from '../dom';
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
/** Below this a layer's opacity is called faint in the dock. */
export const FAINT_OPACITY = 0.25;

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

  // ---- the controls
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
  const orientation = segmented<'surface' | 'screen'>(
    [
      { value: 'surface', label: t('brush.orientation.surface'), title: t('brush.orientation.tip') },
      { value: 'screen', label: t('brush.orientation.screen'), title: t('brush.orientation.tip') },
    ],
    'surface',
    (v) => setBrush(ctx, { orientation: v }),
    { ariaLabel: t('brush.orientation') },
  );
  orientation.el.setAttribute('data-brush-orientation', '');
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

  // The controls in three steps, top to bottom: what to paint, the brush, and how to paint on the part.
  const inline = (label: string, ...c: Node[]) => h('label', { class: 'brush-field is-inline' }, h('span', { class: 'aux' }, label), ...c);
  const step = (n: number, title: string, anchor: Record<string, string>, ...c: Child[]) =>
    h('section', { class: 'brush-step', 'data-brush-step': String(n), ...anchor }, h('h3', { class: 'brush-step-title' }, h('span', { class: 'brush-step-num', 'aria-hidden': 'true' }, String(n)), title), ...c);
  const touch = typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;
  const tips = h(
    'ul',
    { class: 'brush-hint note', 'data-brush-tips': '' },
    h('li', {}, t('brush.tip.paint')),
    h('li', {}, t(touch ? 'brush.tip.touch' : 'brush.tip.mouse')),
    h('li', {}, t('brush.tip.keys')),
    h('li', { 'data-brush-approx': '' }, t('brush.fastApprox')),
  );
  const faint = h('p', { class: 'note', hidden: true, role: 'status', 'data-brush-faint': '' });
  const step1 = step(1, t('brush.step1'), { 'data-guide': 'brush-layers' }, field(t('brush.layer'), layerSel), h('div', { class: 'brush-row' }, addEffect, addMaterial), field(t('brush.opacity'), opacity.el), faint, inline(t('brush.visible'), shown.el), h('div', { class: 'brush-row' }, fill, clear, remove));
  const step2 = step(2, t('brush.step2'), { 'data-guide': 'brush-controls' }, mode.el, field(t('brush.radius'), radius.el), field(t('brush.softness'), softness.el), field(t('brush.strength'), strength.el), field(t('brush.symmetry'), symmetry.el), field(t('brush.orientation'), orientation.el), inline(t('brush.pressureSize'), pSize.el), inline(t('brush.pressureStrength'), pStrength.el), h('div', { class: 'brush-row' }, undo, redo));
  const step3 = step(3, t('brush.step3'), { 'data-guide': 'brush-paint' }, tips);
  const needUvs = h('div', { class: 'brush-row brush-uvs', hidden: true, 'data-brush-uvs': '' }, h('span', { class: 'note' }, t('brush.needUvs')), h('button', { type: 'button', class: 'btn sm', 'data-brush-make-uvs': '', onclick: () => {
    const tl = tool();
    if (tl) makePaintUvs(ctx, tl.part);
  } }, t('brush.makeUvs')));
  // Folded to a slim strip (the image takes the room back); the way out stays in it.
  const fold = h('button', { type: 'button', class: 'icon-btn', 'data-brush-fold': '', 'aria-expanded': 'true', onclick: () => setFolded(dock.getAttribute('data-collapsed') === null) });
  const setFolded = (on: boolean) => {
    dock.toggleAttribute('data-collapsed', on);
    fold.setAttribute('aria-expanded', String(!on));
    fold.replaceChildren(icon(on ? 'chevronLeft' : 'chevronRight', 18));
    fold.setAttribute('aria-label', t(on ? 'brush.unfold' : 'brush.fold'));
    fold.setAttribute('data-tip', t(on ? 'brush.unfold' : 'brush.fold'));
  };
  const doneBtn = h('button', { type: 'button', class: 'btn sm', 'data-brush-done': '', 'aria-label': t('brush.done'), 'data-tip': t('brush.doneTip'), onclick: () => stopBrush(ctx) }, icon('check', 14), h('span', { class: 'brush-done-text' }, t('brush.done')));
  const dock = h(
    'aside',
    { class: 'brush-dock', 'aria-label': t('brush.title'), hidden: true, 'data-brush-bar': '', 'data-guide': 'brush-bar' },
    h('div', { class: 'brush-dock-head' }, h('div', { class: 'brush-dock-title' }, h('strong', {}, t('brush.title')), h('span', { class: 'brush-part', 'data-brush-part': '' })), doneBtn, fold),
    h('div', { class: 'brush-dock-body' }, needUvs, step1, step2, step3),
  );
  setFolded(false);

  // The circle under the pointer: the brush's radius, with its soft edge.
  const ring = h('div', { class: 'brush-ring', hidden: true }, h('div', { class: 'brush-ring-in' }));
  // The mode's chip, as the pick modes have: where the pointer is and what a gesture does, in one line.
  const chip = h('div', { class: 'ov ov-pick ov-brush-chip', role: 'status', hidden: true, 'data-brush-chip': '' });
  vp.append(ring, chip);
  scope.onDispose(() => {
    ring.remove();
    chip.remove();
  });
  const chipText = () => {
    const tl = tool();
    chip.textContent = tl ? t(touch ? 'brush.chipTouch' : 'brush.chip', { part: partName() }) : '';
    chip.hidden = !tl || ui.get().pickMode !== null || ui.get().lookThrough !== null;
  };
  scope.watch((_s, u) => [u.brushTool?.part ?? null, u.pickMode !== null, u.lookThrough !== null] as const, chipText, (a, b) => a.every((x, i) => x === b[i]));

  // Everything the dock shows follows the state.
  scope.watch(
    (_s, u) => u.brushTool,
    (tl) => {
      vp.toggleAttribute('data-brush-tool', tl !== null);
      dock.hidden = tl === null;
      if (!tl) {
        ring.hidden = true;
        return;
      }
      mode.set(tl.mode);
      radius.set(tl.radiusPx);
      softness.set(1 - tl.hardness);
      strength.set(tl.strength);
      symmetry.set(tl.symmetry);
      orientation.set(tl.orientation);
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
      (dock.querySelector('[data-brush-part]') as HTMLElement).textContent = ` · ${s.scene.nodes[part]?.name ?? ''}`;
      const layers = s.paint?.[part]?.layers ?? [];
      layerSel.replaceChildren(h('option', { value: '' }, layers.length === 0 ? t('brush.noLayer') : t('brush.pickLayer')), ...layers.map((l) => h('option', { value: l.id }, `${l.visible ? '' : '(–) '}${layerName(ctx, l)}`)));
      layerSel.value = layer ?? '';
      const l = layers.find((x) => x.id === layer);
      opacity.set(l?.opacity ?? 1);
      // A layer left nearly transparent paints nothing the eye can see: say so where the slider is.
      faint.hidden = !l || l.opacity >= FAINT_OPACITY;
      if (l) faint.textContent = t('brush.faint', { pct: Math.round(l.opacity * 100) });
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
  /** The part's own length of one world unit: a part is scaled, and the brush's radius is measured in what is on screen. */
  const localScaleOf = (part: NodeId): number => {
    const inv = mat4Invert(worldMatrix(store.get(), part));
    const a = transformPoint(inv, [0, 0, 0]);
    const b = transformPoint(inv, [1, 0, 0]);
    return Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]) || 1;
  };
  /** The sanest radius of a dab on `part`: none is wider than the part (a radius that blew up painted the whole of it). */
  const radiusLimit = (part: NodeId): number => {
    const b = store.get().scene.nodes[part]?.mesh?.bounds;
    return b ? Math.hypot(b.max[0] - b.min[0], b.max[1] - b.min[1], b.max[2] - b.min[2]) * 0.5 : Infinity;
  };
  /**
   * The part's own length the brush's radius is worth at a pick: from the camera (a pixel at that depth, with no second
   * pick), else from a second pick a radius away. Never above `radiusLimit`.
   */
  const radiusAt = (part: NodeId, hit: PickResult, x: number, y: number, radiusPx: number, scale: number): number => {
    const limit = radiusLimit(part);
    const perPx = port.unitsPerPixel?.(hit.point);
    if (perPx !== undefined && perPx !== null && perPx > 0) return Math.min(limit, perPx * radiusPx * scale);
    const a = toLocal(part, hit.point);
    for (const [dx, dy] of [[radiusPx, 0], [-radiusPx, 0], [0, radiusPx]]) {
      const other = port.pick(x + dx, y + dy);
      if (other && other.node === part) {
        const b = toLocal(part, other.point);
        const d = Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
        if (d > 0) {
          unitsPerPx = d / radiusPx;
          return Math.min(limit, d);
        }
      }
    }
    if (unitsPerPx === 0) {
      const m = store.get().scene.nodes[part].mesh;
      const b = m?.bounds;
      unitsPerPx = b ? (Math.hypot(b.max[0] - b.min[0], b.max[1] - b.min[1], b.max[2] - b.min[2]) * FALLBACK_FRACTION) / 8 : 1;
    }
    return Math.min(limit, unitsPerPx * radiusPx);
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
  /** A pointer sample waiting for the frame: a stroke is painted once a frame, whatever the rate of the pointer's events. */
  interface Sample {
    x: number;
    y: number;
    pressure: number;
  }
  interface Active {
    id: number;
    layer: string;
    part: NodeId;
    editor: MaskEditor;
    stroke: Stroke;
    gesture: string;
    erase: boolean;
    /** World-to-part scale of the part, fixed for the stroke, and the part's matrix and its inverse. */
    scale: number;
    world: Mat4;
    inv: Mat4;
    surface: Surface;
    queue: Sample[];
    /** The last sample painted, to fill the gap to the next one (a quick flick). */
    from: Sample | null;
    raf: number;
    /** When the store last heard of the stroke (Full mode shows the path tracer's image, which only the store feeds). */
    committed: number;
  }
  let active: Active | null = null;
  /** The most surface picks a frame may cost: a pick is a ray cast at every mesh. */
  const MAX_PICKS_PER_FRAME = 12;
  /** How long a frame may spend making dabs: what does not fit waits for the next (the stroke lags a little, the view never freezes). */
  const DAB_BUDGET_MS = 8;
  /** In Full mode the path tracer draws from the store: a long stroke is committed this often. */
  const FULL_COMMIT_MS = 350;

  /** Tells the store what the stroke has written (the actions of one gesture are one undo step). */
  const commit = (a: Active): void => {
    a.committed = performance.now();
    if (!a.editor.changed) return;
    store.dispatch({ type: 'paint/tiles', part: a.part, layer: a.layer, tiles: a.editor.flush(), gesture: a.gesture, label: L('undo.brushStroke', { part: partName() }) });
  };

  /** One dab at a screen point: the surface under it, the radius there, the stroke's next point. */
  const dab = (a: Active, sample: Sample): void => {
    const tl = tool();
    if (!tl) return;
    const hit = port.pick(sample.x, sample.y);
    if (!hit || hit.node !== a.part) {
      a.stroke.lift();
      return;
    }
    const radius = radiusAt(a.part, hit, sample.x, sample.y, tl.radiusPx, a.scale);
    (a.stroke.brush as Brush).radius = radius;
    const point = transformPoint(a.inv, hit.point);
    // Follow the surface: the stamp lies on the tangent plane, turned by the smoothed normal under the pointer.
    const normal = tl.orientation === 'surface' ? brushNormal(a.surface, point, normalThrough(a.world, hit.normal), radius) : undefined;
    a.stroke.at(point, sample.pressure, normal);
  };

  /** The samples to paint this frame: all of them up to the budget, thinned evenly (the last kept), and a long jump filled in. */
  const samplesFor = (a: Active): Sample[] => {
    const raw = a.queue.splice(0);
    if (raw.length === 0) return [];
    const px = Math.max(4, (tool()?.radiusPx ?? 36) * 0.35);
    const out: Sample[] = [];
    let prev = a.from;
    const keep = raw.length > MAX_PICKS_PER_FRAME ? Math.ceil(raw.length / MAX_PICKS_PER_FRAME) : 1;
    raw.forEach((r, i) => {
      if (i % keep !== 0 && i !== raw.length - 1) return;
      if (prev) {
        const d = Math.hypot(r.x - prev.x, r.y - prev.y);
        const n = Math.min(MAX_PICKS_PER_FRAME, Math.floor(d / px));
        for (let k = 1; k <= n; k++) out.push({ x: prev.x + ((r.x - prev.x) * k) / (n + 1), y: prev.y + ((r.y - prev.y) * k) / (n + 1), pressure: prev.pressure + ((r.pressure - prev.pressure) * k) / (n + 1) });
      }
      out.push(r);
      prev = r;
    });
    return out.length > 2 * MAX_PICKS_PER_FRAME ? out.filter((_x, i) => i % 2 === 0 || i === out.length - 1) : out;
  };

  /** Paints what is waiting and shows it: the rows written go to the viewport, the store hears at the end of the stroke. */
  const drain = (a: Active, final = false): void => {
    a.raf = 0;
    for (const s of samplesFor(a)) {
      dab(a, s);
      a.from = s;
    }
    // As many dabs as the frame has time for; the rest wait for the next.
    const left = a.stroke.run(final ? Infinity : DAB_BUDGET_MS);
    if (left > 0 && active === a) a.raf = requestAnimationFrame(() => drain(a));
    const written = a.editor.takeLive();
    if (written && port.paintLive) port.paintLive(a.part, a.layer, written);
    // Without a live view (the path tracer's image, a port without one) the store is fed as the stroke goes.
    if (written && (!port.paintLive || port.kind === 'pathtracer') && performance.now() - a.committed >= (port.paintLive ? FULL_COMMIT_MS : 0)) commit(a);
  };

  const enqueue = (a: Active, e: PointerEvent): void => {
    const p = local(e);
    // Pen pressure scales size and strength when asked; a mouse is a steady 1.
    a.queue.push({ x: p.x, y: p.y, pressure: e.pointerType === 'pen' ? Math.max(0.05, e.pressure) : 1 });
    if (!a.raf) a.raf = requestAnimationFrame(() => drain(a));
  };

  /** The press that starts a stroke (a mouse button, a pen, or a finger that stayed to paint). */
  const startStroke = (e: PointerEvent): void => {
    const tl = tool();
    if (!tl || active) return;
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
      deferred: true,
      pressureSize: live.pressureSize && e.pointerType === 'pen',
      pressureStrength: live.pressureStrength && e.pointerType === 'pen',
      ...(live.symmetry !== 'none' ? { symmetry: live.symmetry, symmetryOffset: centre } : {}),
    });
    active = { id: e.pointerId, layer: layer.id, part: tl.part, editor: stroke.editor, stroke, gesture: newGesture('brush'), erase, scale: localScaleOf(tl.part), world: worldMatrix(store.get(), tl.part), inv: mat4Invert(worldMatrix(store.get(), tl.part)), surface, queue: [], from: null, raf: 0, committed: performance.now() };
    // The first dab is at once (a tap leaves its dot), the rest follow the frames.
    enqueue(active, e);
    drain(active, false);
  };

  const finishStroke = (pointerId: number): void => {
    if (!active || pointerId !== active.id) return;
    const a = active;
    active = null;
    if (a.raf) cancelAnimationFrame(a.raf);
    // What was still waiting, then the whole stroke to the store in one action.
    drain(a, true);
    commit(a);
    a.stroke.lift();
    try {
      canvas.releasePointerCapture(pointerId);
    } catch {
      // Not captured.
    }
  };

  // Fingers: one paints, two move the view. A finger waits a moment (or until it has travelled a few pixels) before its first
  // dab, so that of two fingers that land together the first leaves no mark. The second finger hands both to the camera's own
  // controls (orbit, pinch to zoom, two-finger pan), which never saw the first: its press is replayed to them.
  const FINGER_WAIT_MS = 90;
  const FINGER_SLOP_PX = 10;
  const fingers = new Map<number, { e: PointerEvent; x: number; y: number }>();
  const toCamera = new Set<number>();
  let waiting: { e: PointerEvent; timer: number } | null = null;
  let replaying = false;
  const dropWaiting = (): void => {
    if (waiting) window.clearTimeout(waiting.timer);
    waiting = null;
  };
  const commitWaiting = (): void => {
    const w = waiting;
    dropWaiting();
    if (w && tool() && fingers.has(w.e.pointerId) && !toCamera.has(w.e.pointerId)) startStroke(w.e);
  };
  const replay = (id: number, f: { e: PointerEvent; x: number; y: number }): void => {
    toCamera.add(id);
    try {
      canvas.releasePointerCapture(id);
    } catch {
      // Not captured.
    }
    replaying = true;
    try {
      canvas.dispatchEvent(new PointerEvent('pointerdown', { pointerId: id, pointerType: 'touch', isPrimary: f.e.isPrimary, button: 0, buttons: 1, pressure: 0.5, width: f.e.width, height: f.e.height, clientX: f.x, clientY: f.y, screenX: f.e.screenX, screenY: f.e.screenY, bubbles: true, cancelable: true, composed: true }));
    } finally {
      replaying = false;
    }
  };
  const resetFingers = (): void => {
    dropWaiting();
    fingers.clear();
    toCamera.clear();
  };
  scope.watch((_s, u) => u.brushTool === null, (off) => off && resetFingers());

  vp.addEventListener(
    'pointerdown',
    (e) => {
      if (replaying) return;
      const tl = tool();
      if (!tl || e.target !== canvas) return;
      // The camera keeps the other buttons.
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      if (e.pointerType === 'touch') {
        fingers.set(e.pointerId, { e, x: e.clientX, y: e.clientY });
        if (fingers.size > 1 || toCamera.size > 0) {
          // A second finger: this is a gesture of the view, not a stroke. What was painted stays (it was one finger's).
          dropWaiting();
          if (active) finishStroke(active.id);
          for (const [id, f] of fingers) if (id !== e.pointerId && !toCamera.has(id)) replay(id, f);
          toCamera.add(e.pointerId);
          ring.hidden = true;
          return;
        }
        e.stopImmediatePropagation();
        e.preventDefault();
        waiting = { e, timer: window.setTimeout(commitWaiting, FINGER_WAIT_MS) };
        return;
      }
      e.stopImmediatePropagation();
      e.preventDefault();
      startStroke(e);
    },
    true,
  );
  vp.addEventListener(
    'pointermove',
    (e) => {
      const tl = tool();
      if (!tl) return;
      const f = fingers.get(e.pointerId);
      if (f) {
        f.x = e.clientX;
        f.y = e.clientY;
      }
      const p = local(e);
      const off = e.target !== canvas || toCamera.has(e.pointerId);
      // The screen circle is the cursor of the screen orientation; the surface's is a ring on the part (setBrushCursor).
      ring.hidden = off || (tl.orientation === 'surface' && !!port.setBrushCursor);
      ring.style.left = `${p.x}px`;
      ring.style.top = `${p.y}px`;
      if (off || e.pointerType === 'touch') hideCursor();
      else moveCursor(p.x, p.y);
      if (waiting && e.pointerId === waiting.e.pointerId) {
        e.stopImmediatePropagation();
        if (Math.hypot(e.clientX - waiting.e.clientX, e.clientY - waiting.e.clientY) <= FINGER_SLOP_PX) return;
        commitWaiting();
      }
      if (!active || e.pointerId !== active.id) return;
      e.stopImmediatePropagation();
      const list = typeof e.getCoalescedEvents === 'function' ? e.getCoalescedEvents() : [];
      for (const c of list.length > 0 ? list : [e]) enqueue(active, c);
    },
    true,
  );
  const up = (e: PointerEvent) => {
    if (e.pointerType === 'touch') {
      const owned = !toCamera.has(e.pointerId);
      fingers.delete(e.pointerId);
      toCamera.delete(e.pointerId);
      ring.hidden = true;
      hideCursor();
      if (waiting && e.pointerId === waiting.e.pointerId) {
        // A tap paints a dot; a cancelled touch paints nothing.
        const w = waiting;
        dropWaiting();
        if (e.type === 'pointerup' && owned) startStroke(w.e);
      }
      if (owned && active && e.pointerId === active.id) e.stopImmediatePropagation();
    }
    finishStroke(e.pointerId);
  };
  vp.addEventListener('pointerup', up, true);
  vp.addEventListener('pointercancel', up, true);
  vp.addEventListener('pointerleave', () => {
    ring.hidden = true;
    hideCursor();
  });

  // ---- the cursor on the surface (brush orientation *follow the surface*): a ring lying on the part under the pointer
  let cursorAt: { x: number; y: number } | null = null;
  let cursorFrame = 0;
  let cursorShown = false;
  const setCursor = (spec: Parameters<NonNullable<typeof port.setBrushCursor>>[0]): void => {
    cursorShown = spec !== null;
    port.setBrushCursor?.(spec);
  };
  const updateCursor = (): void => {
    cursorFrame = 0;
    const tl = tool();
    const at = cursorAt;
    if (!tl || !at || tl.orientation !== 'surface' || !port.setBrushCursor) return void (cursorShown && setCursor(null));
    const hit = port.pick(at.x, at.y);
    const perPx = hit ? port.unitsPerPixel?.(hit.point) : null;
    if (!hit || hit.node !== tl.part || !perPx) return void (cursorShown && setCursor(null));
    const mesh = store.get().scene.nodes[tl.part]?.mesh;
    const surface = mesh ? surfaceFor(mesh.id) : null;
    const world = worldMatrix(store.get(), tl.part);
    const inv = mat4Invert(world);
    let normal = hit.normal;
    if (surface) {
      // The smoothed normal of the part around the brush, back in world space.
      const local = transformPoint(inv, hit.point);
      const r = perPx * tl.radiusPx * localScaleOf(tl.part);
      normal = normalThrough(inv, brushNormal(surface, local, normalThrough(world, hit.normal), r));
    }
    setCursor({ point: hit.point, normal, radius: perPx * tl.radiusPx, hardness: tl.hardness, pixel: perPx });
  };
  /** The cursor is placed once a frame, from the last pointer position. */
  const moveCursor = (x: number, y: number): void => {
    cursorAt = { x, y };
    if (!cursorFrame) cursorFrame = requestAnimationFrame(updateCursor);
  };
  const hideCursor = (): void => {
    cursorAt = null;
    if (cursorFrame) cancelAnimationFrame(cursorFrame);
    cursorFrame = 0;
    if (cursorShown) setCursor(null);
  };
  scope.onDispose(hideCursor);
  scope.watch((_s, u) => [u.brushTool === null, u.brushTool?.orientation ?? null] as const, ([off, o]) => {
    if (off || o !== 'surface') hideCursor();
  });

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

  return dock;
}
