// The commands of motion blur, target lock and camera recording (phase N5, UI.md §5.1), without the DOM. Every change goes
// through the store and is one undo step: the shutter angle and the lock are camera fields (`camera/set`), a recording is
// one bar of the camera track added when it stops (core/camera-record.ts keeps the navigation out of the history).

import { activeCamera, type CameraId } from '../core/camera';
import { recordingDuration, CameraRecorder } from '../core/camera-record';
import type { CameraLock } from '../core/camera-lock';
import { sanitizeLock } from '../core/camera-lock';
import { boundsOf, selectedNodes } from '../core/scene';
import { clampShutter, DEFAULT_SHUTTER_DEG, shutterAngle } from '../core/motion-blur';
import { isEmptyBox } from '../core/math';
import type { Store } from '../core/store';
import { selectClips } from './anim-commands';
import type { Ctx } from './reactive';
import { L, t } from './strings';

/** The camera `id`, or the active one. */
const camOf = (ctx: Ctx, id?: CameraId) => ctx.store.get().camera.cameras[id ?? ''] ?? activeCamera(ctx.store.get());

/** Sets the shutter angle of a camera (0: motion blur off). One undo entry per `gesture`. */
export function setShutter(ctx: Ctx, deg: number, camera?: CameraId, gesture?: string): void {
  const cam = camOf(ctx, camera);
  const v = clampShutter(deg);
  if ((cam.shutterDeg ?? 0) === v) return;
  ctx.store.dispatch({ type: 'camera/set', id: cam.id, patch: { shutterDeg: v }, gesture, label: L('undo.setShutter') });
}

/** Motion blur on (at the default angle, or the one it had) or off. */
export function setMotionBlur(ctx: Ctx, on: boolean, camera?: CameraId): void {
  const cam = camOf(ctx, camera);
  if (on === shutterAngle(cam) > 0) return;
  setShutter(ctx, on ? DEFAULT_SHUTTER_DEG : 0, cam.id);
}

/** Locks a camera onto `lock` (null: unlocks it). One undo step. */
export function setCameraLock(ctx: Ctx, lock: CameraLock | null, camera?: CameraId): void {
  const cam = camOf(ctx, camera);
  const next = sanitizeLock(lock);
  if (JSON.stringify(cam.lock ?? null) === JSON.stringify(next)) return;
  ctx.store.dispatch({ type: 'camera/set', id: cam.id, patch: { lock: next }, label: L(next ? 'undo.lockCamera' : 'undo.unlockCamera') });
}

/** Unlocks a camera. */
export function clearLock(ctx: Ctx, camera?: CameraId): void {
  setCameraLock(ctx, null, camera);
}

/** Locks the camera onto the selected part or group (the first of the selection; the model when it is the root). Says so when nothing is selected. */
export function lockOnSelection(ctx: Ctx, camera?: CameraId): boolean {
  const s = ctx.store.get();
  const id = selectedNodes(s).find((n) => !isEmptyBox(boundsOf(s, [n])));
  if (!id) {
    ctx.ui.toast(t('camera.lockNeedsSelection'));
    return false;
  }
  setCameraLock(ctx, { kind: 'NODE', id }, camera);
  return true;
}

/** Locks the camera onto the point it looks at now. */
export function lockOnTargetPoint(ctx: Ctx, camera?: CameraId): void {
  const cam = camOf(ctx, camera);
  setCameraLock(ctx, { kind: 'POINT', point: [cam.target[0], cam.target[1], cam.target[2]] }, cam.id);
}

// --- Record camera -----------------------------------------------------------------------------------

const recorders = new WeakMap<Store, CameraRecorder>();

/** True while the viewport's navigation is being recorded. */
export function recordingCamera(ctx: Ctx): boolean {
  return recorders.get(ctx.store)?.recording === true;
}

/** Starts watching the camera (false, with a toast, when another mode holds the project's sandbox). */
export function startRecordingCamera(ctx: Ctx): boolean {
  let r = recorders.get(ctx.store);
  if (!r) {
    r = new CameraRecorder(ctx.store, undefined, L('undo.recordCamera'));
    recorders.set(ctx.store, r);
  }
  if (!r.start()) {
    ctx.ui.toast(t('record.busy'));
    return false;
  }
  return true;
}

/** Stops and adds the bar; returns its id, or null (with a toast) when the recording was too short. */
export function stopRecordingCamera(ctx: Ctx): string | null {
  const r = recorders.get(ctx.store);
  if (!r?.recording) return null;
  const { clipId } = r.stop();
  if (!clipId) {
    ctx.ui.toast(t('record.tooShort'));
    return null;
  }
  const clip = ctx.store.get().animation.clips.find((c) => c.id === clipId);
  selectClips(ctx, [clipId]);
  if (clip?.record) ctx.ui.toast(t('record.done', { n: clip.record.keys.length, d: Math.round(recordingDuration(clip.record) * 10) / 10 }));
  return clipId;
}

/** The button: starts, or stops and adds the bar. */
export function toggleRecordingCamera(ctx: Ctx): void {
  if (recordingCamera(ctx)) stopRecordingCamera(ctx);
  else startRecordingCamera(ctx);
}
