// S1: the commands of the Scatter section (the part's inspector and the palette): put a scatter on a part, change its fields,
// take it off. Every change is one action of the store (core/scatter.ts), one undo step; a drag of a field is one gesture.

import type { NodeId } from '../core/scene';
import { resolveScatter, SCATTER_RANGES, type ScatterSpec } from '../core/scatter';
import { scatterPreset } from '../data/scatter';
import { targetLabel } from './names';
import type { Ctx } from './reactive';
import { L } from './strings';

/** The Scatter section: some fields of the scatter of `id` (the defaults when it has none yet); a drag is one gesture. */
export function setScatter(ctx: Ctx, id: NodeId, patch: Partial<ScatterSpec>, gesture?: string): void {
  ctx.store.dispatch({ type: 'scatter/set', id, patch, gesture, label: L('undo.scatter', { target: targetLabel(ctx.store.get(), [id]) }) });
}

/** The Scatter section: a preset of `data/scatter.ts` over the scatter's numbers (its source and seed stay). */
export function applyScatterPreset(ctx: Ctx, id: NodeId, key: string): void {
  const preset = scatterPreset(key);
  if (!preset) return;
  setScatter(ctx, id, preset.patch);
}

/** Takes the scatter off a part. */
export function clearScatter(ctx: Ctx, id: NodeId): void {
  ctx.store.dispatch({ type: 'scatter/clear', id, label: L('undo.scatterOff', { target: targetLabel(ctx.store.get(), [id]) }) });
}

/** Another arrangement of the same scatter: a new seed. */
export function reseed(ctx: Ctx, id: NodeId): void {
  const now = ctx.store.get().scene.nodes[id]?.scatter?.seed ?? 0;
  // The next number of a fixed sequence: the same press, the same arrangement, in every session.
  const seed = (Math.imul(now + 1, 0x9e3779b1) >>> 0) % (SCATTER_RANGES.seed.max + 1);
  setScatter(ctx, id, { seed });
}

/** How many copies the scatter of `id` makes now, and how many its density asked for. */
export function scatterCounts(ctx: Ctx, id: NodeId): { copies: number; wanted: number } | null {
  const r = resolveScatter(ctx.store.get(), id);
  return r ? { copies: r.poses.length, wanted: r.wanted } : null;
}
