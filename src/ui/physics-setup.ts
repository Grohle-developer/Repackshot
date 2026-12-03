// The Physics workspace's setup commands (phase WS4, UI.md §2.5), without the DOM: what a body behaves like (a preset
// of density, friction and bounciness), the two setups of the whole scene (everything falls, nothing moves), how long
// a run lasts, and picking a row of the table in the scene. Every change goes through the store and is undoable.

import { clearedPatch, nodesThatMove, partsToDrop, presetPatch } from '../core/physics-overview';
import { roleOf } from '../core/physics';
import type { NodeId } from '../core/scene';
import type { BodyPresetKey } from '../data/physics';
import { targetLabel } from './names';
import type { Ctx } from './reactive';
import { L } from './strings';

/** The nodes of `ids` a body preset is given to: the ones that are not liquids. */
function solid(ctx: Ctx, ids: readonly NodeId[]): NodeId[] {
  const nodes = ctx.store.get().scene.nodes;
  return ids.filter((id) => nodes[id] && !nodes[id].liquid);
}

/** Makes the nodes behave like a preset: its density, friction and bounciness, in one undo step. Their role stays. */
export function applyBodyPreset(ctx: Ctx, ids: readonly NodeId[], key: BodyPresetKey): void {
  const patch = presetPatch(key);
  const which = solid(ctx, ids);
  if (!patch || which.length === 0) return;
  ctx.store.dispatch({ type: 'physics/set', ids: which, patch, label: L('undo.physicsPreset', { target: targetLabel(ctx.store.get(), which) }) });
}

/** Gives the nodes back their material's density and the default friction and bounciness. */
export function clearBody(ctx: Ctx, ids: readonly NodeId[]): void {
  const which = solid(ctx, ids);
  if (which.length === 0) return;
  ctx.store.dispatch({ type: 'physics/set', ids: which, patch: clearedPatch(), label: L('undo.physicsPreset', { target: targetLabel(ctx.store.get(), which) }) });
}

/** Everything falls: every still part of the product becomes a body of its own. Returns how many. */
export function everythingFalls(ctx: Ctx): number {
  const parts = partsToDrop(ctx.store.get());
  if (parts.length > 0) ctx.store.dispatch({ type: 'physics/set', ids: parts, patch: { role: 'DYNAMIC' }, label: L('undo.physicsAllFall') });
  return parts.length;
}

/** Nothing moves: every body and every cloth is still again (what was set of each stays). Returns how many. */
export function nothingMoves(ctx: Ctx): number {
  const nodes = nodesThatMove(ctx.store.get());
  if (nodes.length > 0) ctx.store.dispatch({ type: 'physics/set', ids: nodes, patch: { role: 'STATIC' }, label: L('undo.physicsNoneMove') });
  return nodes.length;
}

/** The role of some nodes from the table (a liquid's is not changed from here). */
export function setRole(ctx: Ctx, ids: readonly NodeId[], role: 'STATIC' | 'DYNAMIC' | 'CLOTH'): void {
  const which = solid(ctx, ids).filter((id) => roleOf(ctx.store.get().scene.nodes[id]) !== role);
  if (which.length > 0) ctx.store.dispatch({ type: 'physics/set', ids: which, patch: { role }, label: L('undo.physics', { target: targetLabel(ctx.store.get(), which) }) });
}

/** Stop after: the simulated seconds a run of bodies and cloth lasts at most. */
export function setRunSeconds(ctx: Ctx, seconds: number, gesture?: string): void {
  ctx.store.dispatch({ type: 'physics/world', patch: { seconds }, gesture, label: L('undo.physicsWorld') });
}

/** A row of the table: its node selected in the scene, so the workspace's panel edits it. */
export function pickRow(ctx: Ctx, id: NodeId): void {
  const node = ctx.store.get().scene.nodes[id];
  if (!node) return;
  ctx.store.dispatch({ type: 'scene/select', ids: [id], mode: 'set', level: node.kind === 'MODEL' ? 'MODEL' : node.kind === 'GROUP' ? 'GROUP' : 'PART' });
}
