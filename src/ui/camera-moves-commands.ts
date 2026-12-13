// The camera moves library's commands (phase N4, UI.md §2.5), without the DOM: applying a move of data/camera-moves.json
// at the playhead, adding a handheld shake over the camera's clips, and the parameters the library's panel edits. A move
// is expanded by core/camera-moves.ts (the same expander the tests of A6 check) into clips of the timeline; everything
// goes through the store and is one undo step.

import { clipEnd, type MotionClip } from '../core/animation';
import { activeCamera } from '../core/camera';
import { expandCameraMove, type MoveContext } from '../core/camera-moves';
import { DEFAULT_CURVE } from '../core/curve';
import { handheldFromPreset, sanitizeHandheld, type HandheldParams } from '../core/handheld';
import type { ProjectState } from '../core/store';
import { cameraMove, handheldPreset, type CameraMove } from '../data/camera-moves';
import type { EasingKind } from '../data/types';
import { selectClips } from './anim-commands';
import type { Ctx } from './reactive';
import { L } from './strings';

/** What the library's panel lets a person change before a move is applied. */
export interface MoveParams {
  /** Seconds the move lasts. */
  durationS: number;
  /** A percentage of the move's own distances (the dolly's, the track's): 100 is the move as it is in the library. */
  distancePct: number;
  /** A percentage of the move's own angles (orbit, rise, spin). */
  anglePct: number;
  /** The ramp of its bars; null keeps the move's own. */
  ease: EasingKind | null;
  /** The handles of the curve, with ease CUSTOM. */
  curve: [number, number, number, number];
}

export const MOVE_LIMITS = {
  durationS: { min: 0.5, max: 60 },
  pct: { min: 10, max: 300 },
} as const;

/** The parameters a move starts with in the panel: its own length, distance, angle and ramp. */
export function defaultMoveParams(move: CameraMove): MoveParams {
  return { durationS: move.durationS, distancePct: 100, anglePct: 100, ease: null, curve: [...DEFAULT_CURVE] as [number, number, number, number] };
}

/** Whether a move has distances (a dolly, a track) and angles (an orbit, a rise, a spin) the panel can scale. */
export function moveHas(move: CameraMove): { distance: boolean; angle: boolean } {
  return {
    distance: move.clips.some((c) => c.move === 'DOLLY' || c.move === 'TRACK'),
    angle: move.clips.some((c) => c.move === 'ORBIT' || c.move === 'RISE' || c.move === 'SPIN'),
  };
}

/** Where a new clip starts: the playhead, on a tenth of a second. */
function startAt(state: ProjectState): number {
  return Math.max(0, Math.round(state.animation.playhead * 10) / 10);
}

function contextOf(state: ProjectState): MoveContext {
  const cam = activeCamera(state);
  return { focalMm: cam.focalMm, focusDistanceMm: cam.focusDistance };
}

/**
 * The clips of a move at the playhead for the active camera, and what the camera must have before they play.
 * Null for a key the library does not have.
 */
export function moveClips(state: ProjectState, key: string, params?: Partial<MoveParams>): { clips: Omit<MotionClip, 'id'>[]; focusDistanceMm?: number } | null {
  const move = cameraMove(key);
  if (!move) return null;
  const p = { ...defaultMoveParams(move), ...params };
  const ex = expandCameraMove(move, contextOf(state), {
    start: startAt(state),
    durationS: Math.max(MOVE_LIMITS.durationS.min, Math.min(MOVE_LIMITS.durationS.max, p.durationS)),
    distanceScale: p.distancePct / 100,
    angleScale: p.anglePct / 100,
    ...(p.ease ? { easing: p.ease, curve: p.curve } : {}),
  });
  return { clips: ex.clips, focusDistanceMm: ex.setup.focusDistanceMm };
}

/**
 * One click: the move's clips at the playhead, on the active camera (a turntable's turn on the product), selected.
 * One undo step; a rack focus that starts from another distance than the camera's sets the camera's focus too.
 * Returns the ids of the new clips.
 */
export function applyCameraMove(ctx: Ctx, key: string, params?: Partial<MoveParams>): string[] {
  const s = ctx.store.get();
  const made = moveClips(s, key, params);
  if (!made || made.clips.length === 0) return [];
  const before = new Set(s.animation.clips.map((c) => c.id));
  ctx.store.transaction(L('undo.addCameraMove'), () => {
    if (made.focusDistanceMm !== undefined) ctx.store.dispatch({ type: 'camera/set', id: activeCamera(ctx.store.get()).id, patch: { focusDistance: made.focusDistanceMm }, label: L('undo.addCameraMove') });
    for (const clip of made.clips) ctx.store.dispatch({ type: 'anim/addClip', clip, label: L('undo.addCameraMove') });
  });
  const ids = ctx.store.get().animation.clips.filter((c) => !before.has(c.id)).map((c) => c.id);
  if (ids.length > 0) selectClips(ctx, ids);
  ctx.ui.set({ workspace: 'animation' });
  return ids;
}

/** The handheld shake the panel starts with: the preset's own, at intensity 1. */
export function defaultHandheld(preset = 'medium'): HandheldParams {
  return handheldFromPreset(preset) ?? sanitizeHandheld({ intensity: 1 })!;
}

/** The clip of a shake at `start` for `durationS`, on the camera track. */
export function handheldClip(params: HandheldParams, start: number, durationS: number): Omit<MotionClip, 'id'> {
  const handheld = sanitizeHandheld(params) ?? defaultHandheld();
  return { target: { kind: 'CAMERA' }, move: 'HANDHELD', shot: null, start, duration: Math.max(0.05, durationS), amount: 0, easing: 'LINEAR', handheld };
}

/** A handheld clip at the playhead, on top of the other camera clips; selected. Returns its id. */
export function applyHandheld(ctx: Ctx, params: HandheldParams, durationS: number): string | null {
  const s = ctx.store.get();
  const before = new Set(s.animation.clips.map((c) => c.id));
  ctx.store.dispatch({ type: 'anim/addClip', clip: handheldClip(params, startAt(s), durationS), label: L('undo.addHandheld') });
  const id = ctx.store.get().animation.clips.find((c) => !before.has(c.id))?.id ?? null;
  if (id) selectClips(ctx, [id]);
  ctx.ui.set({ workspace: 'animation' });
  return id;
}

/** A handheld clip over a camera clip: the same span, the shake of `params`. Returns its id, or null when the clip is not a camera's. */
export function addHandheldOver(ctx: Ctx, clipId: string, params: HandheldParams = defaultHandheld()): string | null {
  const s = ctx.store.get();
  const c = s.animation.clips.find((x) => x.id === clipId);
  if (!c || c.target.kind !== 'CAMERA' || c.move === 'PHYSICS' || c.move === 'HANDHELD') return null;
  const before = new Set(s.animation.clips.map((x) => x.id));
  const clip = { ...handheldClip(params, c.start, clipEnd(c) - c.start), shot: c.shot };
  ctx.store.dispatch({ type: 'anim/addClip', clip, label: L('undo.addHandheld') });
  const id = ctx.store.get().animation.clips.find((x) => !before.has(x.id))?.id ?? null;
  if (id) selectClips(ctx, [id]);
  return id;
}

/** Changes the shake of a HANDHELD clip (one undo entry per drag of a field). */
export function editHandheld(ctx: Ctx, clipId: string, patch: Partial<HandheldParams>, gesture?: string): void {
  const c = ctx.store.get().animation.clips.find((x) => x.id === clipId);
  if (!c || c.move !== 'HANDHELD') return;
  const next = sanitizeHandheld({ ...(c.handheld ?? defaultHandheld()), ...patch });
  if (!next) return;
  ctx.store.dispatch({ type: 'anim/setClip', id: clipId, patch: { handheld: next }, gesture, label: L('undo.editHandheld') });
}

/** Starts the shake of a HANDHELD clip over from a preset (its own seed and amplitudes; the clip's intensity is kept). */
export function setHandheldPreset(ctx: Ctx, clipId: string, preset: string): void {
  const c = ctx.store.get().animation.clips.find((x) => x.id === clipId);
  if (!c || c.move !== 'HANDHELD' || !handheldPreset(preset)) return;
  const next = handheldFromPreset(preset, { intensity: c.handheld?.intensity ?? 1 });
  if (next) ctx.store.dispatch({ type: 'anim/setClip', id: clipId, patch: { handheld: next }, label: L('undo.editHandheld') });
}
