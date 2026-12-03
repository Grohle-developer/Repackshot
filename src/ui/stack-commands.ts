// Focus stacking in the interface (phase O5, UI.md §5.1 "Camera"): the edits of a camera's stack, its two-point pick in
// the viewport, and the words of its plan. The inspector's rows are panels/insp-stack.ts; the stack itself is
// core/focus-stack.ts.

import { playheadPose } from '../core/animation';
import type { CameraId, CameraState } from '../core/camera';
import { anchorOf, focusDistanceFor } from '../core/focus';
import { focusStackOf, isStackPlan, STACK_BLUR_PX, stackPlan, type FocusStack, type StackEnd, type StackPlan, type StackRefusal } from '../core/focus-stack';
import type { Vec3 } from '../core/math';
import type { NodeId } from '../core/scene';
import type { ProjectState } from '../core/store';
import { editLabel, focusCamera } from './commands';
import { getLengthUnit, lengthIn } from './components/controls';
import { cameraName, dyn } from './names';
import type { Ctx } from './reactive';
import { formatNumber, getLang, L, t, type StringKey } from './strings';

/** Edits the stack of camera `camId` (one it has not yet starts from its defaults): one undo entry, or a gesture's. */
export function setStack(ctx: Ctx, camId: CameraId, patch: Partial<FocusStack>, what: StringKey, gesture?: string): void {
  const s = ctx.store.get();
  const cam = s.camera.cameras[camId];
  if (!cam) return;
  ctx.store.dispatch({ type: 'camera/set', id: camId, patch: { focusStack: { ...focusStackOf(cam), ...patch } }, gesture, label: editLabel('camera', what) });
}

/** The range by hand starts from what the product's is, so switching to it does not move anything. */
export function stackByHand(ctx: Ctx, camId: CameraId): void {
  const s = ctx.store.get();
  const cam = s.camera.cameras[camId];
  if (!cam) return;
  const stack = focusStackOf(cam);
  const plan = stackPlan(s, { ...cam, focusStack: { ...stack, range: 'AUTO' } }, 1000, playheadPose(s), true);
  const ends = cam.focusStack?.near.point || cam.focusStack?.far.point || !isStackPlan(plan) ? {} : { near: { distance: plan.near, point: null }, far: { distance: plan.far, point: null } };
  setStack(ctx, camId, { range: 'MANUAL', ...ends }, 'camera.stackRange');
}

/** Switches the stack of `camera` (the camera that is seen by default) on or off and says which it is now (the palette). */
export function toggleFocusStack(ctx: Ctx, camera?: string): void {
  const cam = focusCamera(ctx, camera);
  if (!cam) return;
  const on = !focusStackOf(cam).on;
  setStack(ctx, cam.id, { on }, 'camera.stack');
  ctx.ui.toast(t(on ? 'toast.focusStackOn' : 'toast.focusStackOff', { camera: cameraName(ctx.store.get(), cam) }));
}

/** Arms the next two clicks for the two ends of camera `camId`'s stack (again, or Esc, puts them down). */
export function armStackPick(ctx: Ctx, camId: CameraId): void {
  const pm = ctx.ui.get().pickMode;
  ctx.ui.set({ pickMode: pm?.kind === 'stack' && pm.camera === camId ? null : { kind: 'stack', camera: camId, near: null } });
}

/** A click of the two-point pick: the first is kept; the second sets both ends, which follow their points (one undo entry). */
export function finishStackPick(ctx: Ctx, hit: { node: NodeId; point: Vec3 }): void {
  const pm = ctx.ui.get().pickMode;
  if (pm?.kind !== 'stack') return;
  const s = ctx.store.get();
  const cam = s.camera.cameras[pm.camera];
  const pose = playheadPose(s);
  const point = anchorOf(s, hit.node, hit.point, pose);
  const distance = cam ? focusDistanceFor(cam, hit.point) : null;
  if (!cam || !point || distance === null) {
    if (!cam) ctx.ui.set({ pickMode: null });
    return;
  }
  const end: StackEnd = { distance, point };
  if (!pm.near) {
    ctx.ui.set({ pickMode: { ...pm, near: end } });
    return;
  }
  // Clicked in either order: From is the nearer.
  const [near, far] = pm.near.distance <= end.distance ? [pm.near, end] : [end, pm.near];
  ctx.store.dispatch({ type: 'camera/set', id: pm.camera, patch: { focusStack: { ...focusStackOf(cam), on: true, range: 'MANUAL', near, far } }, label: L('undo.stackPick') });
  ctx.ui.set({ pickMode: null });
}

/** A distance of the plan: a tenth of a millimetre under a metre (a macro shot's depth is less than one). */
export function stackLength(mm: number): string {
  if (!Number.isFinite(mm)) return t('camera.stackInfinity');
  const unit = getLengthUnit();
  const perUnit = lengthIn(1);
  const digits = Math.max(0, Math.round(-Math.log10(perUnit))) + (mm < 1000 ? 1 : 0);
  return `${formatNumber(mm * perUnit, getLang(), digits)} ${t(dyn(`set.general.units.${unit}`))}`;
}

/** What the plan says: how many shots, why, and how sharp it comes out; or why there is none. */
export function stackPlanText(cam: CameraState, plan: StackPlan | StackRefusal, longSide: number): string {
  if (!isStackPlan(plan)) return plan === 'OFF' ? '' : t(dyn(`camera.stackWhy.${plan}`));
  const lang = getLang();
  const n = plan.distances.length;
  const words = {
    n,
    near: stackLength(plan.near),
    far: stackLength(plan.far),
    at: stackLength(plan.sharp.at),
    from: stackLength(plan.sharp.from),
    to: stackLength(plan.sharp.to),
    fstop: formatNumber(cam.fstop, lang, 1),
    focal: formatNumber(cam.focalMm, lang, 0),
    side: formatNumber(longSide, lang, 0),
    blur: formatNumber(plan.worstPx, lang, 1),
    auto: plan.automatic,
  };
  if (n === 1) return t('camera.stackPlanOne', words);
  return t(plan.worstPx > STACK_BLUR_PX ? 'camera.stackPlanFew' : 'camera.stackPlan', words);
}

/** The plan of a camera as the inspector and the render window show it: at the playhead, for the given size. */
export function shownStackPlan(s: ProjectState, cam: CameraState, width: number, height: number, force = false): StackPlan | StackRefusal {
  return stackPlan(s, cam, Math.max(width, height), playheadPose(s), force);
}
