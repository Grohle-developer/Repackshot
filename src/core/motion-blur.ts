// Motion blur (phase N5, SPEC §3.7 "Motion blur"): a frame is exposed for a fraction of its time, the camera's shutter
// angle over 360 degrees, and what moves inside that time (the parts the clips and the physics recordings move, the camera
// the walks and the moves carry) blurs. This module decides the three poses a frame needs: when the shutter opens (the
// frame's own time), in the middle of the exposure (what does not blur is posed there: the lights, the environment, the
// ambient effects) and when it closes. The engines (render/engine.ts) do the rest: the page writes the instances' and the
// camera's transforms at the opening and at the closing (io/rsb.ts `MOTN`) and each sample of a pixel draws a time between.
//
// Pure functions of the project: the same project and time always give the same three poses.

import { evaluate, playheadPose, type Pose } from './animation';
import { activeCamera, type CameraState } from './camera';
import { clamp } from './math';
import type { ProjectState } from './store';

/**
 * The shutter angle a camera takes when its motion blur is switched on, degrees: the film standard, a frame exposed for
 * half of its time, which blurs a part by half of what it moves between two frames. ◆ A photographic choice; the field
 * stays the person's.
 */
export const DEFAULT_SHUTTER_DEG = 180;
/** The widest shutter: the whole frame time. */
export const MAX_SHUTTER_DEG = 360;
/** Narrower than this a shutter blurs nothing anyone can see (a tenth of a degree is 1/3600 of the frame). */
export const MIN_SHUTTER_DEG = 0.1;

/** A camera's shutter angle as it counts: 0 (off) for a camera that has none or a value that is not a number. */
export function shutterAngle(cam: Pick<CameraState, 'shutterDeg'> | undefined): number {
  const v = cam?.shutterDeg;
  if (typeof v !== 'number' || !Number.isFinite(v) || v < MIN_SHUTTER_DEG) return 0;
  return Math.min(MAX_SHUTTER_DEG, v);
}

/** The frames per second the exposure is a fraction of: the animation render's, or the timeline's for a still. */
export function frameRate(state: ProjectState): number {
  const fps = state.render.mode === 'ANIMATION' ? state.render.animation.fps : state.animation.fps;
  return typeof fps === 'number' && Number.isFinite(fps) && fps >= 1 ? fps : 24;
}

/** Seconds the shutter is open for a frame: `angle / 360` of the frame time. */
export function exposureSeconds(state: ProjectState, cam: Pick<CameraState, 'shutterDeg'> | undefined): number {
  return shutterAngle(cam) / 360 / frameRate(state);
}

/** The three poses of an exposed frame. */
export interface ShutterPoses {
  /** When the shutter opens: the pose of the frame. */
  open: Pose;
  /** In the middle of the exposure: what does not blur is posed here. */
  mid: Pose;
  /** When the shutter closes. */
  close: Pose;
  /** Seconds the shutter is open. */
  exposure: number;
}

/**
 * The poses of the frame at `pose.t` seen by camera `cameraId` (default: the active one), or null when nothing is to
 * blur: the camera's shutter is off, or the project has no clips (so nothing moves). `pose` is the frame's pose, the one
 * the render takes (`playheadPose`): the shutter opens there.
 */
export function shutterPoses(state: ProjectState, pose: Pose | null, cameraId?: string): ShutterPoses | null {
  if (!pose || state.animation.clips.length === 0) return null;
  const cam = (cameraId && state.camera.cameras[cameraId]) || activeCamera(state);
  const exposure = exposureSeconds(state, cam);
  if (!(exposure > 0)) return null;
  return {
    open: pose,
    mid: evaluate(state, pose.t + exposure / 2),
    close: evaluate(state, pose.t + exposure),
    exposure,
  };
}

/** The poses of the frame the viewport or a still render shows (the playhead's), or null (see `shutterPoses`). */
export function playheadShutter(state: ProjectState, cameraId?: string): ShutterPoses | null {
  return shutterPoses(state, playheadPose(state), cameraId);
}

/** A shutter angle typed or loaded, brought to the range (a damaged value is off). */
export function clampShutter(deg: number): number {
  return Number.isFinite(deg) ? clamp(deg, 0, MAX_SHUTTER_DEG) : 0;
}
