// S8: the commands of the Strands section (the part's inspector): grow strands on a part, change their fields, take them off.
// Every change is one action of the store (core/strands.ts), one undo step; a drag of a field is one gesture.

import type { NodeId } from '../core/scene';
import { resolveStrands, STRAND_RANGES, type StrandSpec } from '../core/strands';
import { strandPreset } from '../data/strands';
import { targetLabel } from './names';
import type { Ctx } from './reactive';
import { L } from './strings';

/** The Strands section: some fields of the strands of `id` (the defaults when it has none yet); a drag is one gesture. */
export function setStrands(ctx: Ctx, id: NodeId, patch: Partial<StrandSpec>, gesture?: string): void {
  ctx.store.dispatch({ type: 'strands/set', id, patch, gesture, label: L('undo.strands', { target: targetLabel(ctx.store.get(), [id]) }) });
}

/** The Strands section: a preset of `data/strands.ts` over the strands' numbers (the seed stays). */
export function applyStrandPreset(ctx: Ctx, id: NodeId, key: string): void {
  const preset = strandPreset(key);
  if (!preset) return;
  setStrands(ctx, id, preset.patch);
}

/** Takes the strands off a part. */
export function clearStrands(ctx: Ctx, id: NodeId): void {
  ctx.store.dispatch({ type: 'strands/clear', id, label: L('undo.strandsOff', { target: targetLabel(ctx.store.get(), [id]) }) });
}

/** Another arrangement of the same strands: a new seed. */
export function reseedStrands(ctx: Ctx, id: NodeId): void {
  const now = ctx.store.get().scene.nodes[id]?.strands?.seed ?? 0;
  // The next number of a fixed sequence: the same press, the same arrangement, in every session.
  const seed = (Math.imul(now + 1, 0x9e3779b1) >>> 0) % (STRAND_RANGES.seed.max + 1);
  setStrands(ctx, id, { seed });
}

/** How many strands the part grows now (and the segments they make), and how many the density asked for. */
export function strandCounts(ctx: Ctx, id: NodeId): { strands: number; segments: number; wanted: number } | null {
  const r = resolveStrands(ctx.store.get(), id);
  return r ? { strands: r.counts.length, segments: r.segments, wanted: r.wanted } : null;
}
