// The UV editor's window (phase Y10, UI.md §2.15): a part's UV set drawn in the unit square, its islands moved, turned and
// scaled with the pointer, edges cut and stitched, vertices pinned, a relax, a pack, an unwrap in one click, a checker and a
// stretch heatmap over the layout, and the layout out as SVG or PNG. The maths is core/uv-edit.ts and core/uv-unwrap.ts;
// this reads the pointer, draws, and writes each finished edit to the part as one undo step (a drag is one edit, not one a
// pointer move). It shows the part's own UVs or the second set the brush paints in. Esc closes it.

import { PAINT_EFFECTS } from '../../data/paint-effects';
import { getMesh } from '../../core/meshes';
import { maskImageId, maskPixels, type PaintLayer } from '../../core/paint';
import { MaskEditor, Stroke, type Brush } from '../../core/paint-brush';
import {
  cutEdges,
  heatColour,
  islandsOf,
  layoutPng,
  layoutSvg,
  moveIslands,
  nearestEdge,
  packIslands,
  relaxIslands,
  rotateIslands,
  scaleIslands,
  setPins,
  stitchEdges,
  stretchOf,
  triCount,
  uvBounds,
  uvEditAction,
  uvMeshOf,
  uvVertexCount,
  type SurfaceEdge,
  type UvMesh,
} from '../../core/uv-edit';
import type { UnwrapMode } from '../../core/uv-unwrap';
import { saveExport } from '../commands';
import { newGesture, segmented, select, toggle } from '../components/controls';
import { openMenu } from '../components/widgets';
import { h, icon } from '../dom';
import type { IconName } from '../icons';
import { addPaintLayer, brushSettings, unwrapPart } from '../paint-commands';
import { layerName } from './viewport-brush';
import type { Ctx, Scope } from '../reactive';
import { L, lbl, t, type StringKey } from '../strings';

type Tool = 'move' | 'rotate' | 'scale' | 'edge' | 'pin' | 'paint';

/** The key of a UV vertex that survives the mesh being written and read: its welded vertex and where it is. */
const pinKey = (m: UvMesh, v: number): string => `${m.vert[v]}|${Math.round(m.uv[2 * v] * 1e5)}|${Math.round(m.uv[2 * v + 1] * 1e5)}`;

/** What the person chose last time, so a second visit starts from it. */
let rememberedMode: UnwrapMode = 'angle';

export function uvEditorWindow(ctx: Ctx, scope: Scope): HTMLElement {
  const { store, ui } = ctx;
  const target = ui.get().uvEditor!;
  const part = target.part;
  const set = target.set;
  const close = () => ui.set({ uvEditor: null });
  const partNode = () => store.get().scene.nodes[part];

  // ---- state
  let work: UvMesh | null = null;
  /** The edit being dragged, drawn in place of `work` until the pointer is let go. */
  let preview: UvMesh | null = null;
  let tool: Tool = 'move';
  let selected = new Set<number>();
  let edges: SurfaceEdge[] = [];
  let checker = false;
  let heat = false;
  let mode: UnwrapMode = rememberedMode;
  const view = { cx: 0.5, cy: 0.5, zoom: 1 };
  /** The pins of each mesh version made here: they are not in the mesh, so they are kept with its id. */
  const pinned = new Map<string, Set<string>>();

  // ---- painting on the layout (the brush's canvas mode: the same masks as in the viewport)
  let paintId: string | null = null;
  const layersNow = (): PaintLayer[] => store.get().paint?.[part]?.layers ?? [];
  const paintLayer = (): PaintLayer | undefined => {
    const all = layersNow();
    return all.find((l) => l.id === paintId) ?? all[all.length - 1];
  };
  let overlayKey = '';
  const overlayCanvas = document.createElement('canvas');
  overlayCanvas.width = overlayCanvas.height = 512;
  /** The layer's mask as a 512 x 512 picture, kept while its content is the same. */
  const overlayOf = (layer: PaintLayer): HTMLCanvasElement => {
    const key = maskImageId(layer);
    if (key !== overlayKey) {
      overlayKey = key;
      const mask = maskPixels(layer);
      const step = layer.size / 512;
      const c = overlayCanvas.getContext('2d')!;
      const img = c.createImageData(512, 512);
      for (let y = 0; y < 512; y++) {
        for (let x = 0; x < 512; x++) {
          const i = (y * 512 + x) * 4;
          img.data[i] = img.data[i + 1] = img.data[i + 2] = 110;
          img.data[i + 3] = mask[Math.floor(y * step) * layer.size + Math.floor(x * step)];
        }
      }
      c.putImageData(img, 0, 0);
    }
    return overlayCanvas;
  };
  interface Painting {
    id: number;
    layer: string;
    stroke: Stroke;
    editor: MaskEditor;
    gesture: string;
    scheduled: boolean;
  }
  let painting: Painting | null = null;
  const flushPaint = (p: Painting): void => {
    p.scheduled = false;
    if (!p.editor.changed) return;
    store.dispatch({ type: 'paint/tiles', part, layer: p.layer, tiles: p.editor.flush(), gesture: p.gesture, label: L('undo.brushStroke', { part: partNode()?.name ?? part }) });
    redraw();
  };

  // ---- the canvas
  const SIZE = 560;
  const canvas = h('canvas', { class: 'uv-canvas', width: SIZE, height: SIZE, tabindex: 0, 'aria-label': t('uv.canvas'), 'data-guide': 'uv-canvas' }) as HTMLCanvasElement;
  const g = canvas.getContext('2d');
  const base = () => SIZE * 0.88;
  const toScreen = (u: number, v: number): [number, number] => [(u - view.cx) * base() * view.zoom + SIZE / 2, -(v - view.cy) * base() * view.zoom + SIZE / 2];
  const toUv = (x: number, y: number): [number, number] => [(x - SIZE / 2) / (base() * view.zoom) + view.cx, -(y - SIZE / 2) / (base() * view.zoom) + view.cy];
  const local = (e: { clientX: number; clientY: number }): [number, number] => {
    const r = canvas.getBoundingClientRect();
    return [((e.clientX - r.left) / r.width) * SIZE, ((e.clientY - r.top) / r.height) * SIZE];
  };

  let queued = false;
  const redraw = () => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => {
      queued = false;
      draw();
    });
  };

  function draw(): void {
    if (!g) return;
    const ink = getComputedStyle(canvas).color || '#000';
    g.clearRect(0, 0, SIZE, SIZE);
    // The unit square, with the checker when asked (8 x 8: what a texel grid would look like over it).
    const [x0, y0] = toScreen(0, 1);
    const [x1, y1] = toScreen(1, 0);
    g.save();
    g.globalAlpha = 0.07;
    g.fillStyle = ink;
    g.fillRect(x0, y0, x1 - x0, y1 - y0);
    g.restore();
    if (checker) {
      g.save();
      g.globalAlpha = 0.16;
      g.fillStyle = ink;
      const n = 8;
      for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) if ((i + j) & 1) g.fillRect(x0 + ((x1 - x0) * i) / n, y0 + ((y1 - y0) * j) / n, (x1 - x0) / n, (y1 - y0) / n);
      g.restore();
    }
    g.strokeStyle = ink;
    g.globalAlpha = 0.5;
    g.lineWidth = 1;
    g.strokeRect(x0, y0, x1 - x0, y1 - y0);
    g.globalAlpha = 1;
    // The mask being painted, over the square.
    const layer = paintLayer();
    if (tool === 'paint' && layer && Object.keys(layer.tiles).length > 0) {
      const o = overlayOf(layer);
      g.save();
      g.globalAlpha = 0.6;
      g.imageSmoothingEnabled = false;
      g.drawImage(o, x0, y0, x1 - x0, y1 - y0);
      g.restore();
    }
    const m = preview ?? work;
    if (!m) return;
    const isl = islandsOf(m);
    const T = triCount(m);
    const pos = (c: number): [number, number] => toScreen(m.uv[2 * c], m.uv[2 * c + 1]);
    // Fills: a flat tone per island (a stronger one for the selected), or the stretch heatmap, bucketed so that it is a few paths.
    if (heat) {
      const stretch = stretchOf(m).perTri;
      const buckets = new Map<string, Path2D>();
      for (let t0 = 0; t0 < T; t0++) {
        const q = Math.round(Math.min(1, stretch[t0]) * 15) / 15;
        const [r, gg, b] = heatColour(q);
        const k = `rgb(${r},${gg},${b})`;
        let p = buckets.get(k);
        if (!p) buckets.set(k, (p = new Path2D()));
        const a = pos(m.corner[3 * t0]);
        const bb = pos(m.corner[3 * t0 + 1]);
        const c = pos(m.corner[3 * t0 + 2]);
        p.moveTo(a[0], a[1]);
        p.lineTo(bb[0], bb[1]);
        p.lineTo(c[0], c[1]);
        p.closePath();
      }
      for (const [k, p] of buckets) {
        g.fillStyle = k;
        g.fill(p);
      }
    } else {
      const fill = new Path2D();
      const picked = new Path2D();
      for (let t0 = 0; t0 < T; t0++) {
        const p = selected.has(isl.of[t0]) ? picked : fill;
        const a = pos(m.corner[3 * t0]);
        const bb = pos(m.corner[3 * t0 + 1]);
        const c = pos(m.corner[3 * t0 + 2]);
        p.moveTo(a[0], a[1]);
        p.lineTo(bb[0], bb[1]);
        p.lineTo(c[0], c[1]);
        p.closePath();
      }
      g.fillStyle = ink;
      g.globalAlpha = 0.12;
      g.fill(fill);
      g.globalAlpha = 0.34;
      g.fill(picked);
      g.globalAlpha = 1;
    }
    // The wire.
    const wire = new Path2D();
    for (let t0 = 0; t0 < T; t0++) {
      const a = pos(m.corner[3 * t0]);
      const bb = pos(m.corner[3 * t0 + 1]);
      const c = pos(m.corner[3 * t0 + 2]);
      wire.moveTo(a[0], a[1]);
      wire.lineTo(bb[0], bb[1]);
      wire.lineTo(c[0], c[1]);
      wire.closePath();
    }
    g.strokeStyle = ink;
    g.globalAlpha = heat ? 0.55 : 0.7;
    g.lineWidth = 1;
    g.stroke(wire);
    g.globalAlpha = 1;
    // The outline of every selected island, heavier.
    if (selected.size > 0) {
      const outline = new Path2D();
      for (const id of selected) {
        const b = uvBounds(m, isl, id);
        const [a0, a1] = toScreen(b.u0, b.v1);
        const [c0, c1] = toScreen(b.u1, b.v0);
        outline.rect(a0, a1, c0 - a0, c1 - a1);
      }
      g.setLineDash([5, 4]);
      g.lineWidth = 1.5;
      g.stroke(outline);
      g.setLineDash([]);
    }
    // The edges chosen for a cut or a stitch.
    if (edges.length > 0) {
      g.lineWidth = 3;
      for (const e of edges) {
        for (let t0 = 0; t0 < T; t0++) {
          for (let k = 0; k < 3; k++) {
            const a = m.tris[3 * t0 + k];
            const b = m.tris[3 * t0 + ((k + 1) % 3)];
            if (!((a === e[0] && b === e[1]) || (a === e[1] && b === e[0]))) continue;
            const p = pos(m.corner[3 * t0 + k]);
            const q = pos(m.corner[3 * t0 + ((k + 1) % 3)]);
            g.beginPath();
            g.moveTo(p[0], p[1]);
            g.lineTo(q[0], q[1]);
            g.stroke();
          }
        }
      }
      g.lineWidth = 1;
    }
    // The pins.
    for (let v = 0; v < uvVertexCount(m); v++) {
      if (!m.pinned[v]) continue;
      const [x, y] = toScreen(m.uv[2 * v], m.uv[2 * v + 1]);
      g.beginPath();
      g.arc(x, y, 4.5, 0, Math.PI * 2);
      g.fillStyle = ink;
      g.fill();
      g.beginPath();
      g.arc(x, y, 7, 0, Math.PI * 2);
      g.stroke();
    }
  }

  // ---- the part's UVs, from the store
  const empty = h('div', { class: 'uv-empty note', hidden: true }, t('uv.empty'));
  const info = h('div', { class: 'uv-info note', 'data-uv-info': '', 'aria-live': 'polite' });
  function refreshInfo(): void {
    const m = work;
    empty.hidden = m !== null;
    if (!m) {
      info.textContent = '';
      return;
    }
    const isl = islandsOf(m);
    const s = stretchOf(m);
    const pins = m.pinned.reduce((a, b) => a + b, 0);
    info.textContent = [t('uv.info.islands', { n: isl.count, tris: triCount(m) }), t('uv.info.stretch', { v: s.mean.toFixed(2) }), selected.size > 0 ? t('uv.info.selected', { n: selected.size }) : '', pins > 0 ? t('uv.info.pins', { n: pins }) : '', edges.length > 0 ? t('uv.info.edges', { n: edges.length }) : '', s.flipped > 0 ? t('uv.info.flipped', { n: s.flipped }) : '']
      .filter((x) => x !== '')
      .join(' · ');
  }

  let loadedId = '';
  function load(): void {
    const node = partNode();
    if (!node?.mesh) {
      close();
      return;
    }
    const data = getMesh(node.mesh.id);
    const next = data ? uvMeshOf(data, set) : null;
    const keys = pinned.get(node.mesh.id);
    if (next && keys) for (let v = 0; v < uvVertexCount(next); v++) if (keys.has(pinKey(next, v))) next.pinned[v] = 1;
    const was = work ? islandsOf(work).count : -1;
    work = next;
    preview = null;
    loadedId = node.mesh.id;
    if (!next || islandsOf(next).count !== was) selected = new Set();
    edges = edges.filter((e) => next && e[0] < next.positions.length / 3 && e[1] < next.positions.length / 3);
    refreshInfo();
    redraw();
  }

  /** The finished edit goes to the part, as one undo step. */
  function commit(next: UvMesh, label: ReturnType<typeof L>): void {
    const node = partNode();
    if (!node?.mesh) return;
    const keys = new Set<string>();
    for (let v = 0; v < uvVertexCount(next); v++) if (next.pinned[v]) keys.add(pinKey(next, v));
    const action = uvEditAction(node.mesh.id, next, set, part, label);
    if (!action) return;
    if (keys.size > 0) pinned.set(action.mesh, keys);
    preview = null;
    store.dispatch(action);
    // An edit that changed nothing leaves the mesh as it was: the window shows what it holds.
    if (partNode()?.mesh?.id === loadedId) load();
  }
  const name = () => partNode()?.name ?? part;

  scope.watch((s) => s.scene.nodes[part]?.mesh?.id ?? '', () => load());

  // ---- picking
  const islandAt = (u: number, v: number): number => {
    if (!work) return -1;
    const m = work;
    const isl = islandsOf(m);
    for (let t0 = triCount(m) - 1; t0 >= 0; t0--) {
      const c = [0, 1, 2].map((k) => m.corner[3 * t0 + k]);
      const ax = m.uv[2 * c[0]];
      const ay = m.uv[2 * c[0] + 1];
      const bx = m.uv[2 * c[1]];
      const by = m.uv[2 * c[1] + 1];
      const cx = m.uv[2 * c[2]];
      const cy = m.uv[2 * c[2] + 1];
      const det = (bx - ax) * (cy - ay) - (cx - ax) * (by - ay);
      if (Math.abs(det) < 1e-14) continue;
      const l1 = ((u - ax) * (cy - ay) - (cx - ax) * (v - ay)) / det;
      const l2 = ((bx - ax) * (v - ay) - (u - ax) * (by - ay)) / det;
      if (l1 >= 0 && l2 >= 0 && l1 + l2 <= 1) return isl.of[t0];
    }
    return -1;
  };
  const px = (n: number): number => n / (base() * view.zoom);

  // ---- the pointer
  type Drag = { kind: 'move' | 'rotate' | 'scale'; start: [number, number]; pivot: [number, number]; ids: number[]; moved: boolean } | { kind: 'pan'; start: [number, number]; cx: number; cy: number };
  let drag: Drag | null = null;

  canvas.addEventListener('pointerdown', (e) => {
    canvas.focus({ preventScroll: true });
    const p = local(e);
    const [u, v] = toUv(p[0], p[1]);
    try {
      canvas.setPointerCapture(e.pointerId);
    } catch {
      // Synthetic events have no pointer to capture.
    }
    if (e.button === 1 || e.button === 2 || e.altKey) {
      drag = { kind: 'pan', start: p, cx: view.cx, cy: view.cy };
      return;
    }
    if (tool === 'paint') {
      let layer = paintLayer();
      if (!layer) layer = addPaintLayer(ctx, part, { effect: 'dust' }) ?? undefined;
      if (!layer) return;
      paintId = layer.id;
      const live = store.get().paint?.[part]?.layers.find((l) => l.id === layer!.id) ?? layer;
      const s = brushSettings();
      const erase = s.mode === 'erase' || e.ctrlKey || e.metaKey || (e.buttons & 32) !== 0;
      const editor = new MaskEditor(live);
      // The radius is in screen pixels, as in the viewport: texels of the mask under that many pixels of the canvas.
      const brush: Brush = { radius: Math.max(1, (s.radiusPx / (base() * view.zoom)) * live.size), hardness: s.hardness, strength: s.strength, mode: erase ? 'erase' : 'paint' };
      const stroke = new Stroke(editor, brush, null, { pressureSize: s.pressureSize && e.pointerType === 'pen', pressureStrength: s.pressureStrength && e.pointerType === 'pen', ...(s.symmetry !== 'none' ? { symmetry: 'U' as const } : {}) });
      painting = { id: e.pointerId, layer: live.id, stroke, editor, gesture: newGesture('uvpaint'), scheduled: false };
      stroke.uv(u, v, e.pointerType === 'pen' ? Math.max(0.05, e.pressure) : 1);
      flushPaint(painting);
      return;
    }
    if (!work) return;
    if (tool === 'pin') {
      let best = -1;
      let bestD = px(9);
      for (let i = 0; i < uvVertexCount(work); i++) {
        const d = Math.hypot(work.uv[2 * i] - u, work.uv[2 * i + 1] - v);
        if (d < bestD) {
          bestD = d;
          best = i;
        }
      }
      if (best >= 0) commit(setPins(work, [best], !work.pinned[best]), L('undo.uvPin', { part: name() }));
      return;
    }
    if (tool === 'edge') {
      const hit = nearestEdge(work, u, v, px(9));
      if (!hit) {
        if (!e.shiftKey) edges = [];
      } else {
        const same = (x: SurfaceEdge) => (x[0] === hit.edge[0] && x[1] === hit.edge[1]) || (x[0] === hit.edge[1] && x[1] === hit.edge[0]);
        edges = edges.some(same) ? edges.filter((x) => !same(x)) : [...edges, hit.edge];
      }
      refreshInfo();
      redraw();
      return;
    }
    const island = islandAt(u, v);
    if (island >= 0) {
      if (e.shiftKey) {
        selected = new Set(selected);
        if (selected.has(island)) selected.delete(island);
        else selected.add(island);
      } else if (!selected.has(island)) selected = new Set([island]);
    } else if (!e.shiftKey) selected = new Set();
    refreshInfo();
    if (selected.size === 0) {
      redraw();
      return;
    }
    const isl = islandsOf(work);
    let u0 = Infinity;
    let v0 = Infinity;
    let u1 = -Infinity;
    let v1 = -Infinity;
    for (const id of selected) {
      const b = uvBounds(work, isl, id);
      u0 = Math.min(u0, b.u0);
      v0 = Math.min(v0, b.v0);
      u1 = Math.max(u1, b.u1);
      v1 = Math.max(v1, b.v1);
    }
    drag = { kind: tool === 'rotate' ? 'rotate' : tool === 'scale' ? 'scale' : 'move', start: [u, v], pivot: [(u0 + u1) / 2, (v0 + v1) / 2], ids: [...selected], moved: false };
    redraw();
  });

  canvas.addEventListener('pointermove', (e) => {
    if (painting && e.pointerId === painting.id) {
      const [u, v] = toUv(...local(e));
      painting.stroke.uv(u, v, e.pointerType === 'pen' ? Math.max(0.05, e.pressure) : 1);
      if (!painting.scheduled) {
        const p = painting;
        p.scheduled = true;
        requestAnimationFrame(() => flushPaint(p));
      }
      return;
    }
    if (!drag) return;
    const p = local(e);
    if (drag.kind === 'pan') {
      view.cx = drag.cx - px(p[0] - drag.start[0]);
      view.cy = drag.cy + px(p[1] - drag.start[1]);
      redraw();
      return;
    }
    if (!work) return;
    const [u, v] = toUv(p[0], p[1]);
    const d = drag;
    if (d.kind === 'move') preview = moveIslands(work, d.ids, u - d.start[0], v - d.start[1]);
    else if (d.kind === 'rotate') {
      const a0 = Math.atan2(d.start[1] - d.pivot[1], d.start[0] - d.pivot[0]);
      const a1 = Math.atan2(v - d.pivot[1], u - d.pivot[0]);
      let deg = ((a1 - a0) * 180) / Math.PI;
      // Shift snaps to 15 degrees.
      if (e.shiftKey) deg = Math.round(deg / 15) * 15;
      preview = rotateIslands(work, d.ids, deg, d.pivot);
    } else {
      const r0 = Math.hypot(d.start[0] - d.pivot[0], d.start[1] - d.pivot[1]);
      const r1 = Math.hypot(u - d.pivot[0], v - d.pivot[1]);
      const k = r0 > 1e-9 ? Math.max(0.02, r1 / r0) : 1;
      preview = scaleIslands(work, d.ids, k, k, d.pivot);
    }
    d.moved = true;
    redraw();
  });

  const end = (e: PointerEvent) => {
    if (painting && e.pointerId === painting.id) {
      const p = painting;
      painting = null;
      flushPaint(p);
      p.stroke.lift();
    }
    const d = drag;
    drag = null;
    try {
      canvas.releasePointerCapture(e.pointerId);
    } catch {
      // Not captured.
    }
    if (d && d.kind !== 'pan' && d.moved && preview) {
      const label = d.kind === 'move' ? 'undo.uvMove' : d.kind === 'rotate' ? 'undo.uvRotate' : 'undo.uvScale';
      commit(preview, L(label, { part: name() }));
    }
  };
  canvas.addEventListener('pointerup', end);
  canvas.addEventListener('pointercancel', end);
  canvas.addEventListener('contextmenu', (e) => e.preventDefault());
  canvas.addEventListener(
    'wheel',
    (e) => {
      e.preventDefault();
      const p = local(e);
      const [u, v] = toUv(p[0], p[1]);
      view.zoom = Math.max(0.3, Math.min(60, view.zoom * Math.exp(-e.deltaY * 0.0015)));
      // The point under the pointer stays under it.
      const [u2, v2] = toUv(p[0], p[1]);
      view.cx += u - u2;
      view.cy += v - v2;
      redraw();
    },
    { passive: false },
  );

  // ---- the controls
  const toolButtons = new Map<Tool, HTMLButtonElement>();
  const toolDefs: { id: Tool; icon: IconName; label: StringKey; hint: StringKey }[] = [
    { id: 'move', icon: 'move', label: 'uv.tool.move', hint: 'uv.tool.moveHint' },
    { id: 'rotate', icon: 'orbit', label: 'uv.tool.rotate', hint: 'uv.tool.rotateHint' },
    { id: 'scale', icon: 'scale', label: 'uv.tool.scale', hint: 'uv.tool.scaleHint' },
    { id: 'edge', icon: 'select', label: 'uv.tool.edge', hint: 'uv.tool.edgeHint' },
    { id: 'pin', icon: 'target', label: 'uv.tool.pin', hint: 'uv.tool.pinHint' },
    ...(set === 1 ? [{ id: 'paint' as Tool, icon: 'brush' as IconName, label: 'uv.tool.paint' as StringKey, hint: 'uv.tool.paintHint' as StringKey }] : []),
  ];
  const hint = h('div', { class: 'note uv-hint', 'aria-live': 'polite' });
  const setTool = (tl: Tool) => {
    tool = tl;
    for (const [k, b] of toolButtons) b.setAttribute('aria-pressed', String(k === tl));
    hint.textContent = t(toolDefs.find((x) => x.id === tl)!.hint);
    canvas.dataset.tool = tl;
  };
  const tools = h(
    'div',
    { class: 'uv-group', role: 'group', 'aria-label': t('uv.tools'), 'data-guide': 'uv-tools' },
    ...toolDefs.map((d) => {
      const b = h('button', { type: 'button', class: 'icon-btn', 'aria-label': t(d.label), 'data-tip': t(d.label), 'data-uv-tool': d.id, onclick: () => setTool(d.id) }, icon(d.icon, 18)) as HTMLButtonElement;
      toolButtons.set(d.id, b);
      return b;
    }),
  );

  const act = (label: StringKey, onClick: () => void, extra: Record<string, unknown> = {}): HTMLButtonElement => h('button', { type: 'button', class: 'btn sm', onclick: onClick, ...extra }, t(label)) as HTMLButtonElement;
  const guard = (fn: (m: UvMesh) => void) => () => {
    if (work) fn(work);
    else ui.toast(t('uv.empty'));
  };

  const modeSel = select(
    [
      { value: 'angle', label: t('uv.unwrap.angle') },
      { value: 'axis', label: t('uv.unwrap.axis') },
    ],
    mode,
    (v) => {
      mode = v as UnwrapMode;
      rememberedMode = mode;
    },
    t('uv.unwrap.mode'),
  );
  const unwrapBtn = act('uv.unwrap', () => {
    if (set === 1 && (store.get().paint?.[part]?.layers.length ?? 0) > 0) ui.toast(t('uv.paintWarn'));
    unwrapPart(ctx, part, set, mode, L('undo.uvUnwrap', { part: name() }));
  }, { 'data-uv-unwrap': '' });
  const unwrapRow = h('div', { class: 'uv-group', 'data-guide': 'uv-unwrap' }, unwrapBtn, modeSel.el);

  const cutBtn = act('uv.cut', () => {
    if (edges.length === 0) return void ui.toast(t('uv.noEdges'));
    guard((m) => {
      const out = cutEdges(m, edges);
      edges = [];
      commit(out, L('undo.uvCut', { part: name() }));
    })();
  }, { 'data-uv-cut': '' });
  const stitchBtn = act('uv.stitch', () => {
    if (edges.length === 0) return void ui.toast(t('uv.noEdges'));
    guard((m) => {
      const out = stitchEdges(m, edges);
      edges = [];
      commit(out, L('undo.uvStitch', { part: name() }));
    })();
  }, { 'data-uv-stitch': '' });
  const relaxBtn = act('uv.relax', guard((m) => commit(relaxIslands(m, selected.size > 0 ? { islands: [...selected], iterations: 16 } : { iterations: 16 }), L('undo.uvRelax', { part: name() }))), { 'data-uv-relax': '' });
  const packBtn = act('uv.pack', guard((m) => commit(packIslands(m, { margin: 0.005, rotate: true }), L('undo.uvPack', { part: name() }))), { 'data-uv-pack': '' });
  const unpinBtn = act('uv.unpin', guard((m) => commit(setPins(m, Array.from({ length: uvVertexCount(m) }, (_, i) => i), false), L('undo.uvPin', { part: name() }))), { 'data-uv-unpin': '' });
  const fix = h('div', { class: 'uv-group', 'data-guide': 'uv-fix' }, relaxBtn, packBtn, unpinBtn);
  const edgeRow = h('div', { class: 'uv-group', 'data-guide': 'uv-edges' }, cutBtn, stitchBtn);

  const checkerT = toggle(checker, (v) => {
    checker = v;
    checkerT.set(v);
    redraw();
  }, t('uv.checker'));
  const heatT = toggle(heat, (v) => {
    heat = v;
    heatT.set(v);
    legend.hidden = !v;
    redraw();
  }, t('uv.stretch'));
  const legend = h('div', { class: 'uv-legend note', hidden: true }, t('uv.legend'), h('span', { class: 'uv-ramp', style: `background:linear-gradient(90deg, ${[0, 0.33, 0.66, 1].map((x) => `rgb(${heatColour(x).join(',')})`).join(', ')})` }));
  const display = h('div', { class: 'uv-group', 'data-guide': 'uv-display' }, h('label', { class: 'uv-check' }, checkerT.el, t('uv.checker')), h('label', { class: 'uv-check' }, heatT.el, t('uv.stretch')));

  const exportFile = async (kind: 'svg' | 'png') => {
    const m = work;
    if (!m) return void ui.toast(t('uv.empty'));
    const base0 = (name().replace(/[^\w.-]+/g, '_') || 'part') + (set === 1 ? '-paint-uv' : '-uv');
    const blob = kind === 'svg' ? new Blob([layoutSvg(m, { size: 2048, title: name() })], { type: 'image/svg+xml' }) : new Blob([layoutPng(m, { size: 2048, checker, heatmap: heat }) as Uint8Array<ArrayBuffer>], { type: 'image/png' });
    const saved = await saveExport(ctx, blob, `${base0}.${kind}`, t('uv.exportTitle'), kind === 'svg' ? { name: 'SVG', extensions: ['svg'] } : { name: t('dialog.pngImage'), extensions: ['png'] });
    if (saved) ui.toast(t('uv.exported', { name: saved }));
  };
  const exportRow = h('div', { class: 'uv-group', 'data-guide': 'uv-export' }, act('uv.exportSvg', () => void exportFile('svg'), { 'data-uv-svg': '' }), act('uv.exportPng', () => void exportFile('png'), { 'data-uv-png': '' }));

  const undoBtn = h('button', { type: 'button', class: 'icon-btn', 'aria-label': t('header.undo'), 'data-tip': t('header.undo'), onclick: () => store.undo() }, icon('undo', 18));
  const redoBtn = h('button', { type: 'button', class: 'icon-btn', 'aria-label': t('header.redo'), 'data-tip': t('header.redo'), onclick: () => store.redo() }, icon('redo', 18));

  const setSeg = segmented<'0' | '1'>(
    [
      { value: '0', label: t('uv.set.0') },
      { value: '1', label: t('uv.set.1') },
    ],
    String(set) as '0' | '1',
    (v) => ui.set({ uvEditor: { part, set: Number(v) as 0 | 1 } }),
    { ariaLabel: t('uv.set') },
  );

  const closeBtn = h('button', { type: 'button', class: 'btn', onclick: close }, t('uv.close'));

  // The layer the paint tool paints (an effect or a material of the part's layers), and a new effect layer.
  const paintSel = h('select', { class: 'select', 'aria-label': t('brush.layer'), 'data-uv-layer': '' }) as HTMLSelectElement;
  paintSel.addEventListener('change', () => {
    paintId = paintSel.value || null;
    redraw();
  });
  const paintAdd = h('button', { type: 'button', class: 'btn sm', 'aria-haspopup': 'menu', 'data-uv-add-effect': '' }, t('brush.addEffect')) as HTMLButtonElement;
  paintAdd.addEventListener('click', () =>
    openMenu(
      paintAdd,
      PAINT_EFFECTS.map((eff) => ({ label: lbl(eff.label), aux: lbl(eff.hint), run: () => void addPaintLayer(ctx, part, { effect: eff.key }) })),
    ),
  );
  const paintRow = h('div', { class: 'uv-group', hidden: set !== 1, 'data-uv-paint-row': '' }, paintSel, paintAdd);
  scope.watch(
    (s) => s.paint?.[part]?.layers,
    (layers) => {
      const list = layers ?? [];
      paintSel.replaceChildren(...list.map((l) => h('option', { value: l.id }, layerName(ctx, l))));
      const cur = paintLayer();
      if (cur) paintSel.value = cur.id;
      redraw();
    },
  );
  const side = h('div', { class: 'uv-side' }, tools, hint, paintRow, unwrapRow, edgeRow, fix, display, legend, exportRow, info, empty);
  const panel = h(
    'div',
    { class: 'update-window uv-window', role: 'dialog', 'aria-modal': 'true', 'aria-label': t('uv.title'), tabindex: -1, 'data-uv-editor': '' },
    h('div', { class: 'uv-head' }, h('h2', { class: 'update-window-title' }, `${t('uv.title')} · ${partNode()?.name ?? ''}`), setSeg.el, h('span', { class: 'uv-spacer' }), undoBtn, redoBtn, closeBtn),
    h('div', { class: 'uv-body' }, h('div', { class: 'uv-canvas-wrap' }, canvas), side),
  );
  const root = h('div', { class: 'update-shield ar-shield' }, panel);
  root.addEventListener('click', (e) => {
    if (e.target === root) close();
  });

  const back = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const onKey = (e: KeyboardEvent) => {
    const typing = e.target instanceof HTMLElement && (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT' || e.target.tagName === 'TEXTAREA');
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      close();
      return;
    }
    if ((e.ctrlKey || e.metaKey) && !typing) {
      const k = e.key.toLowerCase();
      if (k === 'z' || k === 'y') {
        e.preventDefault();
        e.stopPropagation();
        if (k === 'y' || e.shiftKey) store.redo();
        else store.undo();
        return;
      }
      if (k === 'a' && work) {
        e.preventDefault();
        selected = new Set(Array.from({ length: islandsOf(work).count }, (_, i) => i));
        refreshInfo();
        redraw();
        return;
      }
    }
    if (e.key === 'Tab') {
      const all = [...panel.querySelectorAll<HTMLElement>('button:not([disabled]), select, input, canvas')];
      const at = all.indexOf(document.activeElement as HTMLElement);
      e.preventDefault();
      all[(at < 0 ? (e.shiftKey ? all.length - 1 : 0) : at + (e.shiftKey ? all.length - 1 : 1)) % all.length]?.focus();
    }
  };
  document.addEventListener('keydown', onKey, true);
  scope.onDispose(() => {
    document.removeEventListener('keydown', onKey, true);
    back?.focus?.({ preventScroll: true });
  });
  setTool('move');
  load();
  requestAnimationFrame(() => canvas.focus({ preventScroll: true }));
  return root;
}
