// What the UV editor and the brush do outside their own panels (phases Y10 and E7c): which part they work on, entering and
// leaving, the one-click unwrap that makes a part's second UV set for painting, and the layers of a part's paint. Every
// change is a store action, undoable; the geometry goes to the registry first (core/uv-edit.ts `uvEditAction`).

import type { PaintEffectKey } from '../data/paint-effects';
import { getMesh } from '../core/meshes';
import { newLayer, nextLayerId, MAX_LAYERS, type MaskSize, type PaintLayer } from '../core/paint';
import { selectedNodes, type NodeId } from '../core/scene';
import { uvEditAction } from '../core/uv-edit';
import { unwrapData, type UnwrapMode } from '../core/uv-unwrap';
import type { BrushSettings, BrushTool } from './ui-state';
import type { Ctx } from './reactive';
import { setSetting } from './commands';
import { L, t } from './strings';

/** The brush as the person left it, so that a second visit starts from it. */
export const BRUSH_START: BrushSettings = { mode: 'paint', radiusPx: 36, hardness: 0.5, strength: 0.6, symmetry: 'none', pressureSize: true, pressureStrength: true, orientation: 'surface' };
let remembered: BrushSettings = { ...BRUSH_START };

/** The brush as it is now (kept between uses), for the UV editor's paint tool. */
export const brushSettings = (): BrushSettings => ({ ...remembered });

export function rememberBrush(tool: NonNullable<BrushTool>): void {
  const { mode, radiusPx, hardness, strength, symmetry, pressureSize, pressureStrength, orientation } = tool;
  remembered = { mode, radiusPx, hardness, strength, symmetry, pressureSize, pressureStrength, orientation };
}

/** The part both tools work on: the first selected part that has a mesh. */
export function paintablePart(ctx: Ctx): NodeId | null {
  const s = ctx.store.get();
  const id = selectedNodes(s).find((x) => s.scene.nodes[x]?.kind === 'PART' && s.scene.nodes[x].mesh);
  return id ?? null;
}

/** Whether a part's mesh has the second UV set the masks are painted in. */
export function hasPaintUvs(ctx: Ctx, part: NodeId): boolean {
  const mesh = ctx.store.get().scene.nodes[part]?.mesh;
  const data = mesh ? getMesh(mesh.id) : undefined;
  return !!data?.uvs2 && data.uvs2.length >= data.positions.length / 3 * 2;
}

const partName = (ctx: Ctx, part: NodeId) => ctx.store.get().scene.nodes[part]?.name ?? part;

// --- The UV editor -----------------------------------------------------------------------------------------------

/** Opens the editor on the selected part; false, with a toast, without one. */
export function openUvEditor(ctx: Ctx, set?: 0 | 1): boolean {
  const part = paintablePart(ctx);
  if (!part) {
    ctx.ui.toast(t('uv.noPart'));
    return false;
  }
  // The set the masks are in when there is one and the part's own has none to show.
  const data = getMesh(ctx.store.get().scene.nodes[part].mesh!.id);
  const pick: 0 | 1 = set ?? (data?.uvs ? 0 : 1);
  ctx.ui.set({ uvEditor: { part, set: pick }, brushTool: null });
  return true;
}

export function closeUvEditor(ctx: Ctx): void {
  if (ctx.ui.get().uvEditor) ctx.ui.set({ uvEditor: null });
}

/**
 * Unwraps a part into UV set `set` (one undo step): its own for texturing, the second for painting. The first set is made
 * too when the mesh has none (a mesh ships a second set only with a first).
 */
export function unwrapPart(ctx: Ctx, part: NodeId, set: 0 | 1, mode: UnwrapMode = 'angle', label?: ReturnType<typeof L>): boolean {
  const node = ctx.store.get().scene.nodes[part];
  const data = node?.mesh ? getMesh(node.mesh.id) : undefined;
  if (!node || !node.mesh || !data) return false;
  const action = uvEditAction(node.mesh.id, unwrapData(data, { mode }), set, part, label ?? L('undo.uvUnwrap', { part: partName(ctx, part) }));
  if (!action) return false;
  ctx.store.dispatch(action);
  return true;
}

/** Brush ▸ Make UVs for painting: the automatic unwrap of the part into its second UV set. */
export function makePaintUvs(ctx: Ctx, part: NodeId): boolean {
  return unwrapPart(ctx, part, 1, 'angle', L('undo.uvMake', { part: partName(ctx, part) }));
}

// --- The brush ---------------------------------------------------------------------------------------------------

export const brushing = (ctx: Ctx): boolean => ctx.ui.get().brushTool !== null;

export function stopBrush(ctx: Ctx): void {
  const tool = ctx.ui.get().brushTool;
  if (!tool) return;
  rememberBrush(tool);
  ctx.ui.set({ brushTool: null });
}

/** Enters the mode on the selected part; false, with a toast, where there is nothing to paint. */
export function startBrush(ctx: Ctx): boolean {
  const part = paintablePart(ctx);
  const s = ctx.store.get();
  if (!part) {
    ctx.ui.toast(t('brush.noPart'));
    return false;
  }
  if (!s.scene.nodes[part].material || !s.materials[s.scene.nodes[part].material!]) {
    ctx.ui.toast(t('brush.noMaterial'));
    return false;
  }
  const layers = s.paint?.[part]?.layers ?? [];
  // The orientation is a preference (kept between sessions); the rest of the brush is as it was left.
  const orientation = ctx.ui.get().settings['brush.orientation'] === 'SCREEN' ? 'screen' : 'surface';
  ctx.ui.set({ brushTool: { part, layer: layers.length > 0 ? layers[layers.length - 1].id : null, ...remembered, orientation }, labelTool: null, textureTool: null, walkTool: null, pickMode: null, uvEditor: null });
  return true;
}

export function toggleBrush(ctx: Ctx): boolean {
  if (brushing(ctx)) {
    stopBrush(ctx);
    return true;
  }
  return startBrush(ctx);
}

/** Changes the brush's settings (kept for the next time). */
export function setBrush(ctx: Ctx, patch: Partial<BrushSettings & { layer: string | null }>): void {
  const tool = ctx.ui.get().brushTool;
  if (!tool) return;
  const next = { ...tool, ...patch };
  rememberBrush(next);
  ctx.ui.set({ brushTool: next });
  // The orientation outlives the session: it is a setting (Settings ▸ Preferences ▸ Viewport and navigation).
  if (patch.orientation !== undefined) setSetting(ctx, 'brush.orientation', patch.orientation === 'screen' ? 'SCREEN' : 'SURFACE');
}

/** A new layer on the part, painted next (one undo step). Null at the limit. */
export function addPaintLayer(ctx: Ctx, part: NodeId, what: { effect: PaintEffectKey } | { material: string }, size?: MaskSize): PaintLayer | null {
  const s = ctx.store.get();
  const paint = s.paint?.[part];
  if ((paint?.layers.length ?? 0) >= MAX_LAYERS) {
    ctx.ui.toast(t('brush.layerLimit', { n: MAX_LAYERS }));
    return null;
  }
  const layer = newLayer(nextLayerId(paint), what, size);
  ctx.store.dispatch({ type: 'paint/addLayer', part, layer, label: L('undo.brushLayerAdd', { part: partName(ctx, part) }) });
  if (!ctx.store.get().paint?.[part]?.layers.some((l) => l.id === layer.id)) return null;
  setBrush(ctx, { layer: layer.id });
  return layer;
}
