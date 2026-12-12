// The camera walk's commands (phase N3, UI.md §2.5), without the DOM: the Trace walk tool (floor points in the interface
// state until Enter makes the walk of them), Walk around the selection, and the edits of a walk's points. A walk is a
// WALK clip of the camera track (core/camera-walk.ts); every tool action that changes the project is one store action,
// so one undo undoes it.

import type { Label } from '../data/types';
import { evaluate, poseActive, type MotionClip } from '../core/animation';
import { cameraPosition, orbitFromPosition, activeCamera, type CameraState } from '../core/camera';
import { aroundPath, resolveWalk, walkDurationFor, walkedLength, withPoint, WALK_EASE_S, WALK_EYE_MAX_MM, WALK_EYE_MIN_MM, WALK_EYE_STANDING_MM, WALK_SPEED_MM_S, type WalkParams, type WalkTarget } from '../core/camera-walk';
import { eyeHeightOf, renderedCamera } from '../core/interior-camera';
import { boxCenter, boxRadius, clamp, isEmptyBox, type Vec3 } from '../core/math';
import { boundsOf, selectedNodes } from '../core/scene';
import type { ProjectState } from '../core/store';
import { viewedCamera } from '../core/view-objects';
import { selectClips } from './anim-commands';
import type { Ctx } from './reactive';
import { L, t } from './strings';

/** Whether the tool is on. */
export const tracingWalk = (ctx: Ctx): boolean => ctx.ui.get().walkTool !== null;

/**
 * The camera whose picture is on screen, as it is drawn: the one looked through, or the active one as the animation
 * poses it when the playhead is away from the start, with its straight verticals applied.
 */
export function walkViewCamera(ctx: Ctx): CameraState {
  const s = ctx.store.get();
  const lookThrough = ctx.ui.get().lookThrough;
  let cam = viewedCamera(s, lookThrough);
  if (!lookThrough && poseActive(s)) {
    const p = evaluate(s, s.animation.playhead).camera;
    if (p && p.camera === cam.id) cam = { ...cam, azimuth: p.azimuth, elevation: p.elevation, distance: p.distance, target: p.target, focalMm: p.focalMm };
  }
  return renderedCamera(cam);
}

/**
 * The eye height a new walk starts with: a person standing (SPEC §3.7) in a room or any scene of human size; in a scene
 * of a product (a part size under a metre) the height the camera is at now, which is the one that makes a picture of it.
 */
export function defaultEyeMm(state: ProjectState): number {
  if ((state.scene.partSizeMm || 0) >= 1000) return WALK_EYE_STANDING_MM;
  return clamp(eyeHeightOf(activeCamera(state)), WALK_EYE_MIN_MM, WALK_EYE_MAX_MM);
}

// --- Trace walk ----------------------------------------------------------------------------------

/** Enters the tool (false, with a toast, when the camera on screen is not a perspective one: a floor click needs it). */
export function startTracingWalk(ctx: Ctx): boolean {
  if (walkViewCamera(ctx).projection !== 'PERSPECTIVE') {
    ctx.ui.toast(t('walk.needPerspective'));
    return false;
  }
  ctx.ui.set({ walkTool: { points: [] }, pickMode: null, labelTool: null, textureTool: null });
  return true;
}

/** Leaves the tool; the points traced so far are dropped. */
export function stopTracingWalk(ctx: Ctx): void {
  if (ctx.ui.get().walkTool) ctx.ui.set({ walkTool: null });
}

/** W: in, or out when it is on. */
export function toggleTracingWalk(ctx: Ctx): boolean {
  if (tracingWalk(ctx)) {
    stopTracingWalk(ctx);
    return true;
  }
  return startTracingWalk(ctx);
}

/** A floor point added to the walk being traced. */
export function addWalkPoint(ctx: Ctx, p: Vec3): void {
  const w = ctx.ui.get().walkTool;
  if (w) ctx.ui.set({ walkTool: { points: withPoint(w.points, p) } });
}

/** The traced point `i` moved to `p` (a drag of its handle). */
export function moveDraftPoint(ctx: Ctx, i: number, p: Vec3): void {
  const w = ctx.ui.get().walkTool;
  if (!w || i < 0 || i >= w.points.length) return;
  ctx.ui.set({ walkTool: { points: w.points.map((q, k) => (k === i ? ([p[0], p[1], p[2]] as Vec3) : q)) } });
}

/** The traced point `i` taken away. */
export function removeDraftPoint(ctx: Ctx, i: number): void {
  const w = ctx.ui.get().walkTool;
  if (!w || i < 0 || i >= w.points.length) return;
  ctx.ui.set({ walkTool: { points: w.points.filter((_, k) => k !== i) } });
}

/** Backspace: the last point taken back. */
export function undoDraftPoint(ctx: Ctx): void {
  const w = ctx.ui.get().walkTool;
  if (w && w.points.length > 0) ctx.ui.set({ walkTool: { points: w.points.slice(0, -1) } });
}

/** Where a new walk starts: the playhead, on a tenth of a second. */
const startAt = (s: ProjectState): number => Math.max(0, Math.round(s.animation.playhead * 10) / 10);

/** The walk clip of a walk's parameters, at the playhead, at walking pace. */
function walkClip(s: ProjectState, walk: WalkParams): Omit<MotionClip, 'id'> | null {
  const w = resolveWalk(walk);
  if (!w) return null;
  return { target: { kind: 'CAMERA' }, move: 'WALK', shot: null, start: startAt(s), duration: walkDurationFor(walkedLength(w), WALK_SPEED_MM_S, WALK_EASE_S), amount: 0, easing: 'LINEAR', walk };
}

/** Adds a walk clip (one undo entry), selects it and shows the Animation workspace. Returns its id. */
function addWalk(ctx: Ctx, clip: Omit<MotionClip, 'id'>, label: Label): string | null {
  const before = new Set(ctx.store.get().animation.clips.map((c) => c.id));
  ctx.store.dispatch({ type: 'anim/addClip', clip, label });
  const id = ctx.store.get().animation.clips.find((c) => !before.has(c.id))?.id ?? null;
  ctx.ui.set({ walkTool: null, workspace: 'animation' });
  if (id) selectClips(ctx, [id]);
  return id;
}

/** Enter: the walk of the traced points, a forward gaze at the eye height of `defaultEyeMm`; false, with a toast, with fewer than two. */
export function finishWalk(ctx: Ctx): string | null {
  const w = ctx.ui.get().walkTool;
  if (!w) return null;
  const s = ctx.store.get();
  const clip = w.points.length >= 2 ? walkClip(s, { points: w.points, eyeMm: defaultEyeMm(s), gaze: 'FORWARD' }) : null;
  if (!clip) {
    ctx.ui.toast(t('walk.needTwo'));
    return null;
  }
  return addWalk(ctx, clip, L('undo.traceWalk'));
}

// --- Walk around the selection -----------------------------------------------------------------------

/** What a walk around the selection circles: the selected nodes' bounds, or the whole model when nothing is selected. */
function aroundSubject(s: ProjectState): { centre: Vec3; radius: number; target: WalkTarget } | null {
  const ids = selectedNodes(s);
  const nodes = ids.length > 0 ? ids : s.scene.roots;
  if (nodes.length === 0) return null;
  const b = boundsOf(s, nodes);
  if (isEmptyBox(b)) return null;
  const centre = boxCenter(b);
  return { centre, radius: boxRadius(b), target: nodes.length === 1 && s.scene.nodes[nodes[0]] ? { kind: 'NODE', id: nodes[0] } : { kind: 'POINT', point: centre } };
}

/** Whether there is something to walk around. */
export const canWalkAround = (s: ProjectState): boolean => aroundSubject(s) !== null;

/**
 * Walk around the selection, in one click: a closed circle of floor points around it at the framing distance, from where
 * the camera is now, at the camera's own height, looking at it. One undo entry. Null, with a toast, with nothing to circle.
 */
export function walkAroundSelection(ctx: Ctx): string | null {
  const s = ctx.store.get();
  const sub = aroundSubject(s);
  if (!sub) {
    ctx.ui.toast(t('walk.needSubject'));
    return null;
  }
  const cam = activeCamera(s);
  const eyeMm = clamp(eyeHeightOf(cam), WALK_EYE_MIN_MM, WALK_EYE_MAX_MM);
  const aspect = cam.aspect && cam.aspect.w > 0 && cam.aspect.h > 0 ? cam.aspect.w / cam.aspect.h : 16 / 9;
  const start = orbitFromPosition(cameraPosition(cam), sub.centre).azimuth;
  const { points } = aroundPath({ centre: sub.centre, boundsRadius: sub.radius, focalMm: cam.focalMm, aspect, eyeMm, startAzimuth: start });
  const clip = walkClip(s, { points, closed: true, eyeMm, gaze: 'TARGET', target: sub.target });
  return clip ? addWalk(ctx, clip, L('undo.walkAround')) : null;
}

// --- The points of a walk that is made ---------------------------------------------------------------

const walkOf = (s: ProjectState, id: string): MotionClip | null => {
  const c = s.animation.clips.find((x) => x.id === id);
  return c && c.move === 'WALK' && c.walk ? c : null;
};

/** The point `i` of a walk moved to `p` (a drag: one undo entry per `gesture`). */
export function setWalkPoint(ctx: Ctx, id: string, i: number, p: Vec3, gesture?: string): void {
  const c = walkOf(ctx.store.get(), id);
  if (!c?.walk || i < 0 || i >= c.walk.points.length) return;
  const points = c.walk.points.map((q, k) => (k === i ? ([p[0], p[1], p[2]] as Vec3) : q));
  ctx.store.dispatch({ type: 'anim/setWalk', id, patch: { points }, gesture, label: L('undo.editWalk') });
}

/** The point `i` of a walk taken away; a walk keeps two points at least (a closed one, three). */
export function removeWalkPoint(ctx: Ctx, id: string, i: number): boolean {
  const c = walkOf(ctx.store.get(), id);
  if (!c?.walk) return false;
  const keep = c.walk.closed ? 3 : 2;
  if (c.walk.points.length <= keep || i < 0 || i >= c.walk.points.length) return false;
  ctx.store.dispatch({ type: 'anim/setWalk', id, patch: { points: c.walk.points.filter((_, k) => k !== i) }, label: L('undo.editWalk') });
  return true;
}
