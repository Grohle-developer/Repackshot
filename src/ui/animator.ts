// The product animator's commands (phase WS2, UI.md §2.5), without the DOM: the quick moves of the Animation
// workspace's panel (one click, a finished animation at the playhead: a part opens about its hinge, slides, unscrews,
// spins, fades; the product turns on a turntable or comes apart; the camera orbits, pushes in, rises, pans) and the
// edits of a joint (where its line is on the part, which way it goes). Everything goes through the store and is
// undoable; a quick move over several parts is one undo step.

import { clipEnd, type ClipTarget, type MotionClip } from '../core/animation';
import { explodeParts, newExplode } from '../core/explode';
import { crossAxes, defaultJoint, isJointMove, jointFromAnchor, openingSign, sanitizeJoint, type ClipJoint, type JointAnchor, type JointAxis, type JointSide } from '../core/joints';
import { selectedNodes, type NodeId } from '../core/scene';
import type { ProjectState } from '../core/store';
import type { EasingKind, MoveKind } from '../data/types';
import { selectClips } from './anim-commands';
import type { IconName } from './icons';
import type { Ctx } from './reactive';
import { L } from './strings';

export type QuickScope = 'PART' | 'PRODUCT' | 'CAMERA';

export interface QuickMove {
  key: 'OPEN' | 'SLIDE' | 'UNSCREW' | 'SPIN' | 'FADE_OUT' | 'FADE_IN' | 'TURNTABLE' | 'EXPLODE' | 'ASSEMBLE' | 'ORBIT' | 'PUSH' | 'RISE' | 'PAN';
  scope: QuickScope;
  move: MoveKind;
  icon: IconName;
  /** Seconds the new clip lasts. */
  duration: number;
  easing: EasingKind;
  /** The amount it starts with (a joint's comes from the part). */
  amount: number;
  reverse?: boolean;
}

export type QuickKey = QuickMove['key'];

/** The quick moves, in the order the panel shows them within each group. */
export const QUICK_MOVES: readonly QuickMove[] = [
  { key: 'OPEN', scope: 'PART', move: 'HINGE', icon: 'hinge', duration: 2, easing: 'EASE', amount: 90 },
  { key: 'SLIDE', scope: 'PART', move: 'SLIDE', icon: 'slide', duration: 2, easing: 'EASE', amount: 100 },
  { key: 'UNSCREW', scope: 'PART', move: 'SCREW', icon: 'screw', duration: 3, easing: 'EASE', amount: 720 },
  { key: 'SPIN', scope: 'PART', move: 'SPIN', icon: 'spin', duration: 4, easing: 'EASE', amount: 360 },
  { key: 'FADE_OUT', scope: 'PART', move: 'FADE', icon: 'eyeOff', duration: 1.5, easing: 'EASE', amount: 0 },
  { key: 'FADE_IN', scope: 'PART', move: 'FADE', icon: 'eye', duration: 1.5, easing: 'EASE', amount: 0, reverse: true },
  { key: 'TURNTABLE', scope: 'PRODUCT', move: 'SPIN', icon: 'spin', duration: 8, easing: 'LINEAR', amount: 360 },
  { key: 'EXPLODE', scope: 'PRODUCT', move: 'EXPLODE', icon: 'explode', duration: 3, easing: 'EASE', amount: 1.5 },
  { key: 'ASSEMBLE', scope: 'PRODUCT', move: 'EXPLODE', icon: 'explode', duration: 3, easing: 'EASE', amount: 1.5, reverse: true },
  { key: 'ORBIT', scope: 'CAMERA', move: 'ORBIT', icon: 'orbit', duration: 4, easing: 'EASE', amount: 90 },
  { key: 'PUSH', scope: 'CAMERA', move: 'DOLLY', icon: 'zoom', duration: 3, easing: 'EASE_OUT', amount: 30 },
  { key: 'RISE', scope: 'CAMERA', move: 'RISE', icon: 'arrowUp', duration: 4, easing: 'EASE', amount: 15 },
  { key: 'PAN', scope: 'CAMERA', move: 'PAN', icon: 'pan', duration: 4, easing: 'EASE', amount: 30 },
];

export function quickMove(key: string): QuickMove | undefined {
  return QUICK_MOVES.find((q) => q.key === key);
}

/** The nodes of the scene's selection a part's quick move acts on: parts, groups and models, as they are selected. */
export function quickNodes(state: ProjectState): NodeId[] {
  return selectedNodes(state).filter((id) => {
    const n = state.scene.nodes[id];
    return !!n && (n.kind === 'PART' || n.kind === 'GROUP' || n.kind === 'MODEL');
  });
}

/** Why a quick move cannot be made now (a key of the interface's words), or null when it can. */
export function quickBlocked(state: ProjectState, key: QuickKey): 'animator.needPart' | 'animator.needModel' | 'animator.needParts' | null {
  const q = quickMove(key);
  if (!q) return 'animator.needPart';
  if (q.scope === 'PART') return quickNodes(state).length > 0 ? null : 'animator.needPart';
  if (q.scope === 'PRODUCT') {
    if (state.scene.roots.length === 0) return 'animator.needModel';
    if (q.move === 'EXPLODE' && explodeParts(state, null).length < 2) return 'animator.needParts';
  }
  return null;
}

/** Where a new clip starts: the playhead, on a tenth of a second. */
function startAt(state: ProjectState): number {
  return Math.max(0, Math.round(state.animation.playhead * 10) / 10);
}

/** The clips a quick move makes, without ids: one per selected node for a part's move, one otherwise. */
export function quickClips(state: ProjectState, key: QuickKey): Omit<MotionClip, 'id'>[] {
  const q = quickMove(key);
  if (!q || quickBlocked(state, key)) return [];
  const base = { move: q.move, shot: null, start: startAt(state), duration: q.duration, amount: q.amount, easing: q.easing, ...(q.reverse ? { reverse: true } : {}) };
  if (q.scope === 'CAMERA') return [{ ...base, target: { kind: 'CAMERA' } }];
  if (q.scope === 'PRODUCT') return [{ ...base, target: { kind: 'SUBJECT' }, ...(q.move === 'EXPLODE' ? { explode: newExplode() } : {}) }];
  const out: Omit<MotionClip, 'id'>[] = [];
  for (const id of quickNodes(state)) {
    const target: ClipTarget = { kind: 'NODE', id };
    if (isJointMove(q.move)) {
      const d = defaultJoint(state, id, q.move);
      if (d) out.push({ ...base, target, amount: d.amount, joint: d.joint });
    } else out.push({ ...base, target });
  }
  return out;
}

/** One click: the quick move's clips at the playhead, selected (the properties edit the last one). Returns their ids. */
export function addQuick(ctx: Ctx, key: QuickKey): string[] {
  const clips = quickClips(ctx.store.get(), key);
  if (clips.length === 0) return [];
  const before = new Set(ctx.store.get().animation.clips.map((c) => c.id));
  ctx.store.transaction(L('undo.addClip'), () => {
    for (const clip of clips) ctx.store.dispatch({ type: 'anim/addClip', clip, label: L('undo.addClip') });
  });
  const made = ctx.store.get().animation.clips.filter((c) => !before.has(c.id)).map((c) => c.id);
  if (made.length > 0) selectClips(ctx, made);
  ctx.ui.set({ workspace: 'animation' });
  return made;
}

/** A second clip right after a joint clip that takes the part back (the same joint, the opposite amount), selected. */
export function addReturn(ctx: Ctx, id: string): string | null {
  const s = ctx.store.get();
  const c = s.animation.clips.find((x) => x.id === id);
  if (!c || !isJointMove(c.move) || !c.joint) return null;
  const { id: _id, ...rest } = c;
  void _id;
  const joint = structuredClone(c.joint);
  if (joint.travel !== undefined) joint.travel = -joint.travel;
  const clip: Omit<MotionClip, 'id'> = { ...structuredClone(rest), joint, amount: -c.amount, start: Math.round(clipEnd(c) * 100) / 100 };
  const before = new Set(s.animation.clips.map((x) => x.id));
  ctx.store.dispatch({ type: 'anim/addClip', clip, label: L('undo.addReturn') });
  const made = ctx.store.get().animation.clips.find((x) => !before.has(x.id))?.id ?? null;
  if (made) selectClips(ctx, [made]);
  return made;
}

// --- a joint's line ------------------------------------------------------------------------------------------

function jointClip(state: ProjectState, id: string): (MotionClip & { target: { kind: 'NODE'; id: NodeId } }) | null {
  const c = state.animation.clips.find((x) => x.id === id);
  return c && isJointMove(c.move) && c.target.kind === 'NODE' ? (c as MotionClip & { target: { kind: 'NODE'; id: NodeId } }) : null;
}

/** The anchor the control shows for a clip's joint: the one it was placed with; null for a line typed by hand. */
export function jointAnchorOf(clip: Pick<MotionClip, 'joint'>): JointAnchor | null {
  return sanitizeJoint(clip.joint)?.anchor ?? null;
}

/**
 * Places a clip's joint on its part's box: along `axis`, at `u`, `v` across. A hinge keeps opening the way it did
 * relative to the product (away from it) when `keepOpening`; the amount keeps its size.
 */
export function setJointAnchor(ctx: Ctx, id: string, anchor: JointAnchor, gesture?: string): void {
  const s = ctx.store.get();
  const c = jointClip(s, id);
  if (!c) return;
  const joint = jointFromAnchor(s, c.target.id, anchor, sanitizeJoint(c.joint)?.travel);
  if (!joint) return;
  const patch: Partial<MotionClip> = { joint };
  // A hinge moved to another edge would otherwise swing into the product: it keeps opening away from it.
  if (c.move === 'HINGE') patch.amount = Math.abs(c.amount) * openingSign(s, c.target.id, joint);
  ctx.store.dispatch({ type: 'anim/setClip', id, patch, gesture, label: L('undo.editJoint') });
}

/** The joint's axis, keeping its place across (the edge it was on, as far as the new axis has one). */
export function setJointAxis(ctx: Ctx, id: string, axis: JointAxis): void {
  const c = jointClip(ctx.store.get(), id);
  if (!c) return;
  const a = jointAnchorOf(c);
  // A slide or a screw runs through the part's centre; a hinge keeps its corner.
  setJointAnchor(ctx, id, { axis, u: c.move === 'HINGE' ? (a?.u ?? 1) : 0, v: c.move === 'HINGE' ? (a?.v ?? -1) : 0 });
}

/** One of the nine places across the axis. */
export function setJointPlace(ctx: Ctx, id: string, u: JointSide, v: JointSide): void {
  const c = jointClip(ctx.store.get(), id);
  if (!c) return;
  const a = jointAnchorOf(c);
  setJointAnchor(ctx, id, { axis: a?.axis ?? 'X', u, v });
}

/** The other way: a hinge opens to the other side, a slide leaves the other way, a screw turns and travels back. */
export function flipJointDirection(ctx: Ctx, id: string): void {
  const s = ctx.store.get();
  const c = jointClip(s, id);
  const j = c ? sanitizeJoint(c.joint) : null;
  if (!c || !j) return;
  const joint: ClipJoint = c.move === 'SCREW' && j.travel !== undefined ? { ...j, travel: -j.travel } : j;
  ctx.store.dispatch({ type: 'anim/setClip', id, patch: { amount: -c.amount, joint }, label: L('undo.editJoint') });
}

/** A screw's travel along its line, mm. */
export function setJointTravel(ctx: Ctx, id: string, travel: number, gesture?: string): void {
  const c = jointClip(ctx.store.get(), id);
  const j = c ? sanitizeJoint(c.joint) : null;
  if (!c || !j) return;
  ctx.store.dispatch({ type: 'anim/setClip', id, patch: { joint: { ...j, travel } }, gesture, label: L('undo.editJoint') });
}

/** The names of the two axes the nine places run across, for the control's labels. */
export function placeAxes(axis: JointAxis): [JointAxis, JointAxis] {
  return crossAxes(axis);
}
