// Phase N5: motion blur, target lock and the recorded walk-through. What the page sends the engine for a frame that moves
// (the three poses, the MOTN section's bytes), the shutter's poses, the lock holding its target centred while the part
// moves (in an animation and over a walk), the recording (keyframe count, smoothness, one undo) and the words. Nothing
// here needs the engine's wasm nor a DOM: the engine's own checks are in rt-core (render/n5_tests.rs).

import { afterEach, describe, expect, it } from 'vitest';
import { clipEnd, evaluate, type MotionClip } from '../src/core/animation';
import { activeCamera, cameraPosition } from '../src/core/camera';
import { aimAt, lockCentre, sanitizeLock } from '../src/core/camera-lock';
import { buildRecording, CameraRecorder, RECORD_KEYS_PER_S, RECORD_MIN_S, recordingAt, recordingDuration, resampleUniform, sanitizeRecording, smoothRows, type RecordSample } from '../src/core/camera-record';
import { boxCenter, type Vec3 } from '../src/core/math';
import { DEFAULT_SHUTTER_DEG, exposureSeconds, MAX_SHUTTER_DEG, playheadShutter, shutterAngle, shutterPoses } from '../src/core/motion-blur';
import { boundsOf } from '../src/core/scene';
import { reduce } from '../src/core/store';
import { projectScene, writeRsb, MOTN_INSTANCE_BYTES, motnBytes, type RsbMotion } from '../src/io/rsb';
import { readsMotionBlur, ENGINE_FEATURE_MOTION_BLUR } from '../src/render/engine';
import { setCameraLock, setMotionBlur, setShutter, startRecordingCamera, stopRecordingCamera, lockOnSelection, clearLock, recordingCamera } from '../src/ui/motion-commands';
import { clipSentence, clipShort } from '../src/ui/sentence';
import { setLang, STRINGS, t, type StringKey } from '../src/ui/strings';
import { createUiStore } from '../src/ui/ui-state';
import type { AppServices } from '../src/ui/ports';
import type { Ctx } from '../src/ui/reactive';
import type { GpuScene } from '../src/render/gpu/scene';
import { poseAt, splitMotion, sweptBox } from '../src/render/gpu/motion';
import { FIRST_RECORD, geometryJob, gpuGaps, movingOf, packGeometry, packScene as packRest, SURFACE_VEC4, TRI_FLOATS } from '../src/render/gpu/scene';
import { glassTables } from '../src/render/gpu/glass-tables';
import { GPU_CASES } from './browser/gpu-scene';
import { exampleStore } from './helpers';

afterEach(() => setLang('en'));

const ctxOf = (store: ReturnType<typeof exampleStore>['store']): Ctx => ({ store, ui: createUiStore(), services: {} as unknown as AppServices });

/** The example with a spin on its model (a turn a second) and the active camera's shutter at `deg`. */
function spinning(deg: number) {
  const { store, ids } = exampleStore();
  store.dispatch({ type: 'anim/addClip', clip: { target: { kind: 'SUBJECT' }, move: 'SPIN', shot: null, start: 0, duration: 2, amount: 720, easing: 'LINEAR' }, label: 'spin' });
  const cam = activeCamera(store.get());
  store.dispatch({ type: 'camera/set', id: cam.id, patch: { shutterDeg: deg }, label: 'shutter' });
  store.dispatch({ type: 'anim/playhead', t: 0.5, label: 'playhead' });
  return { store, ids, cam: cam.id };
}

const sameBytes = (a: Uint8Array, b: Uint8Array): boolean => a.length === b.length && a.every((v, i) => v === b[i]);
const view = (over: Record<string, unknown> = {}) => ({ width: 64, height: 36, maxSamples: 8, maxSeconds: 0, ...over });

/** The MOTN payload of an RSB file, read back the way the engine reads it. */
function readMotn(bytes: Uint8Array): { flags: number; count: number; camera: number[] | null; instances: { instance: number; transform: number[] }[] } | null {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let pos = 8 + dv.getUint32(4, true);
  while (pos + 8 <= bytes.length) {
    const tag = String.fromCharCode(bytes[pos], bytes[pos + 1], bytes[pos + 2], bytes[pos + 3]);
    const len = dv.getUint32(pos + 4, true);
    if (tag === 'MOTN') {
      let at = pos + 8;
      const flags = dv.getUint32(at, true);
      const count = dv.getUint32(at + 4, true);
      at += 8;
      let camera: number[] | null = null;
      if (flags & 1) {
        camera = Array.from({ length: 9 }, (_, i) => dv.getFloat32(at + 4 * i, true));
        at += 36;
      }
      const instances = [];
      for (let k = 0; k < count; k++) {
        instances.push({ instance: dv.getUint32(at, true), transform: Array.from({ length: 12 }, (_, i) => dv.getFloat32(at + 4 + 4 * i, true)) });
        at += MOTN_INSTANCE_BYTES;
      }
      expect(at).toBe(pos + 8 + len);
      return { flags, count, camera, instances };
    }
    pos += 8 + len;
  }
  return null;
}

// ------------------------------------------------------------------ the shutter

describe('the shutter', () => {
  it('is off for a camera of before, 0, or a value that is not a number, and capped at the whole frame', () => {
    expect(shutterAngle({})).toBe(0);
    expect(shutterAngle({ shutterDeg: 0 })).toBe(0);
    expect(shutterAngle({ shutterDeg: Number.NaN })).toBe(0);
    expect(shutterAngle({ shutterDeg: 0.01 })).toBe(0);
    expect(shutterAngle({ shutterDeg: 180 })).toBe(180);
    expect(shutterAngle({ shutterDeg: 720 })).toBe(MAX_SHUTTER_DEG);
    expect(DEFAULT_SHUTTER_DEG).toBe(180);
  });

  it('exposes a frame for the angle over 360 of its time, at the animation\'s rate', () => {
    const { store, cam } = spinning(180);
    expect(exposureSeconds(store.get(), store.get().camera.cameras[cam])).toBeCloseTo(0.5 / 24, 9);
    store.dispatch({ type: 'anim/setFps', fps: 50, label: 'fps' });
    expect(exposureSeconds(store.get(), store.get().camera.cameras[cam])).toBeCloseTo(0.5 / 50, 9);
  });

  it('gives the three poses of a frame, and none when nothing is to blur', () => {
    const { store } = spinning(180);
    const poses = playheadShutter(store.get())!;
    expect(poses.open.t).toBe(0.5);
    expect(poses.mid.t).toBeCloseTo(0.5 + poses.exposure / 2, 12);
    expect(poses.close.t).toBeCloseTo(0.5 + poses.exposure, 12);
    const id = store.get().scene.roots[0];
    // The model has turned further at the close than at the open: 720 degrees in 2 s, 1/48 s apart.
    expect(poses.close.nodes[id].rotation[2] - poses.open.nodes[id].rotation[2]).toBeCloseTo((720 / 2) * poses.exposure, 6);
    const off = spinning(0);
    expect(playheadShutter(off.store.get())).toBeNull();
    const none = exampleStore();
    none.store.dispatch({ type: 'camera/set', id: activeCamera(none.store.get()).id, patch: { shutterDeg: 180 }, label: 'shutter' });
    expect(shutterPoses(none.store.get(), evaluate(none.store.get(), 0))).toBeNull();
  });
});

// ------------------------------------------------------------------ what goes to the engine

describe('the frame\'s motion in the scene file (MOTN)', () => {
  it('packs the instances and the camera when the shutter closes, read back as the engine reads it', () => {
    const { store } = spinning(180);
    const { scene } = projectScene(store.get(), view({ motionBlur: true }));
    expect(scene.motion).toBeDefined();
    const m = scene.motion as RsbMotion;
    expect(m.instances.length).toBeGreaterThan(0);
    // The instance moved is the part's, by its position in the file; its transform differs from the opening's.
    for (const i of m.instances) {
      expect(scene.instances![i.instance].transform).not.toEqual(i.transform);
      expect(i.transform).toHaveLength(12);
    }
    const bytes = writeRsb(scene);
    const read = readMotn(bytes)!;
    expect(read).not.toBeNull();
    expect(read.count).toBe(m.instances.length);
    expect(read.flags).toBe(m.cameraClose ? 1 : 0);
    expect(motnBytes(m)).toBe(8 + (m.cameraClose ? 36 : 0) + MOTN_INSTANCE_BYTES * m.instances.length);
    for (let k = 0; k < read.count; k++) {
      expect(read.instances[k].instance).toBe(m.instances[k].instance);
      m.instances[k].transform.forEach((v, j) => expect(read.instances[k].transform[j]).toBeCloseTo(v, 4));
    }
  });

  it('writes the camera too when it moves in the exposure, and only then', () => {
    const { store } = spinning(180);
    expect(projectScene(store.get(), view({ motionBlur: true })).scene.motion?.cameraClose).toBeUndefined();
    store.dispatch({ type: 'anim/addClip', clip: { target: { kind: 'CAMERA' }, move: 'ORBIT', shot: null, start: 0, duration: 2, amount: 360, easing: 'LINEAR' }, label: 'orbit' });
    const { scene } = projectScene(store.get(), view({ motionBlur: true }));
    const c = scene.motion!.cameraClose!;
    expect(c.position).not.toEqual(scene.camera.position);
    // It is the camera's own pose a frame later: the orbit's 180 degrees a second, 1/48 s on.
    const later = evaluate(store.get(), 0.5 + 0.5 / 24).camera!;
    const p = cameraPosition(later);
    for (let k = 0; k < 3; k++) expect(c.position[k]).toBeCloseTo(p[k], 3);
    const read = readMotn(writeRsb(scene))!;
    expect(read.flags & 1).toBe(1);
    expect(read.camera!.slice(0, 3).every((v, k) => Math.abs(v - c.position[k]) < 1e-2)).toBe(true);
  });

  it('writes nothing for a still frame, a shutter of 0, an engine that does not read it, or a frame at rest: the bytes of before', () => {
    const base = spinning(180);
    const sharp = spinning(0);
    const plain = writeRsb(projectScene(sharp.store.get(), view({ motionBlur: true })).scene);
    expect(readMotn(plain)).toBeNull();
    // The shutter of 0 and no flag give the same bytes; so does an engine without the bit.
    expect(sameBytes(writeRsb(projectScene(base.store.get(), view()).scene), writeRsb(projectScene(sharp.store.get(), view()).scene))).toBe(true);
    expect(readMotn(writeRsb(projectScene(base.store.get(), view()).scene))).toBeNull();
    // A frame whose pose has nothing moving between its two instants: no section.
    const still = exampleStore();
    still.store.dispatch({ type: 'camera/set', id: activeCamera(still.store.get()).id, patch: { shutterDeg: 180 }, label: 'shutter' });
    expect(projectScene(still.store.get(), view({ motionBlur: true })).scene.motion).toBeUndefined();
    // A project with no animation at all is the bytes of before whatever the camera says.
    const none = exampleStore();
    const a = writeRsb(projectScene(none.store.get(), view({ motionBlur: true })).scene);
    const b = writeRsb(projectScene(none.store.get(), view()).scene);
    expect(sameBytes(a, b)).toBe(true);
  });

  it('poses the lights in the middle of the exposure', () => {
    const { store } = spinning(360);
    const light = store.get().studio.lights[0];
    store.dispatch({ type: 'anim/addClip', clip: { target: { kind: 'LIGHT', id: light.id }, move: 'INTENSITY', shot: null, start: 0, duration: 2, amount: light.power * 3, easing: 'LINEAR' }, label: 'light' });
    const open = projectScene(store.get(), view()).scene.lights[0].power;
    const blurred = projectScene(store.get(), view({ motionBlur: true })).scene.lights[0].power;
    // One whole frame of exposure: the middle is half a frame later, so the light has brightened a little more.
    expect(blurred).toBeGreaterThan(open);
  });

  it('is gated on the engine\'s bit 20', () => {
    expect(ENGINE_FEATURE_MOTION_BLUR).toBe(1048576);
    expect(readsMotionBlur(1048575)).toBe(false);
    expect(readsMotionBlur(1048576)).toBe(true);
    expect(readsMotionBlur(undefined)).toBe(false);
  });
});

// ------------------------------------------------------------------ target lock

/** The angle in degrees between where the camera looks and the direction to `p`. */
function offAxis(cam: NonNullable<ReturnType<typeof evaluate>['camera']>, p: Vec3): number {
  const eye = cameraPosition(cam);
  const look = [cam.target[0] - eye[0], cam.target[1] - eye[1], cam.target[2] - eye[2]];
  const to = [p[0] - eye[0], p[1] - eye[1], p[2] - eye[2]];
  const dot = look[0] * to[0] + look[1] * to[1] + look[2] * to[2];
  return (Math.acos(Math.max(-1, Math.min(1, dot / (Math.hypot(...look) * Math.hypot(...to))))) * 180) / Math.PI;
}

describe('the target lock', () => {
  /** The example with its body sliding along x over 4 s and the camera orbiting, locked onto the body. */
  function locked() {
    const { store, ids } = exampleStore();
    const body = ids.body ?? store.get().scene.roots[0];
    store.dispatch({ type: 'anim/addClip', clip: { target: { kind: 'NODE', id: body }, move: 'MOVE', shot: null, start: 0, duration: 4, amount: 0, easing: 'LINEAR', vector: [3, 0, 0] }, label: 'move' });
    store.dispatch({ type: 'anim/addClip', clip: { target: { kind: 'CAMERA' }, move: 'ORBIT', shot: null, start: 0, duration: 4, amount: 60, easing: 'LINEAR' }, label: 'orbit' });
    const cam = activeCamera(store.get());
    return { store, body, cam: cam.id };
  }

  it('keeps the part centred as it moves, which the camera does not do without it', () => {
    const { store, body, cam } = locked();
    const centreAt = (t: number) => lockCentre(store.get(), evaluate(store.get(), t).nodes, { kind: 'NODE', id: body })!;
    let free = 0;
    for (let t = 0; t <= 4; t += 0.25) free = Math.max(free, offAxis(evaluate(store.get(), t).camera!, centreAt(t)));
    expect(free).toBeGreaterThan(5);
    setCameraLock(ctxOf(store), { kind: 'NODE', id: body }, cam);
    for (let t = 0; t <= 4; t += 0.25) {
      const pose = evaluate(store.get(), t);
      expect(offAxis(pose.camera!, centreAt(t)), `t=${t}`).toBeLessThan(0.01);
    }
    // The part really moved: the lock is not following something that stood still.
    expect(centreAt(4)[0] - centreAt(0)[0]).toBeGreaterThan(100);
  });

  it('does not move the camera, only turns it: its eye is where the orbit clip puts it', () => {
    const { store, body, cam } = locked();
    const t = 2.5;
    const free = cameraPosition(evaluate(store.get(), t).camera!);
    setCameraLock(ctxOf(store), { kind: 'NODE', id: body }, cam);
    const held = cameraPosition(evaluate(store.get(), t).camera!);
    for (let k = 0; k < 3; k++) expect(held[k]).toBeCloseTo(free[k], 3);
  });

  it('overrides the gaze of a walk', () => {
    const { store, ids } = exampleStore();
    const body = ids.body ?? store.get().scene.roots[0];
    store.dispatch({ type: 'anim/addClip', clip: { target: { kind: 'NODE', id: body }, move: 'MOVE', shot: null, start: 0, duration: 4, amount: 0, easing: 'LINEAR', vector: [0, 3, 0] }, label: 'move' });
    const walk: MotionClip = { id: '', target: { kind: 'CAMERA' }, move: 'WALK', shot: null, start: 0, duration: 4, amount: 0, easing: 'LINEAR', walk: { points: [[-2000, -2000, 0], [2000, -2000, 0], [2000, 2000, 0]], gaze: 'FORWARD', eyeMm: 1200 } };
    const { id: _id, ...clip } = walk;
    store.dispatch({ type: 'anim/addClip', clip, label: 'walk' });
    const cam = activeCamera(store.get()).id;
    const centreAt = (t: number) => lockCentre(store.get(), evaluate(store.get(), t).nodes, { kind: 'NODE', id: body })!;
    expect(offAxis(evaluate(store.get(), 2).camera!, centreAt(2))).toBeGreaterThan(5);
    setCameraLock(ctxOf(store), { kind: 'NODE', id: body }, cam);
    for (const t of [0.5, 1.5, 2.5, 3.5]) expect(offAxis(evaluate(store.get(), t).camera!, centreAt(t)), `t=${t}`).toBeLessThan(0.01);
  });

  it('can lock onto a point, and a missing target leaves the camera alone', () => {
    const { store, cam } = locked();
    setCameraLock(ctxOf(store), { kind: 'POINT', point: [500, 200, 100] }, cam);
    expect(offAxis(evaluate(store.get(), 1).camera!, [500, 200, 100])).toBeLessThan(0.01);
    const free = evaluate(store.get(), 1).camera!;
    // A lock on a part that is gone looks where the clips say.
    store.dispatch({ type: 'camera/set', id: cam, patch: { lock: { kind: 'NODE', id: 'gone' } }, label: 'lock' });
    const gone = evaluate(store.get(), 1).camera!;
    expect(gone.target).not.toEqual(free.target);
    expect(sanitizeLock({ kind: 'NODE' })).toBeNull();
    expect(sanitizeLock({ kind: 'POINT', point: [1, 2, Number.NaN] })).toBeNull();
    expect(sanitizeLock({ kind: 'POINT', point: [1, 2, 3] })).toEqual({ kind: 'POINT', point: [1, 2, 3] });
  });

  it('keeps what was in focus in focus, and a focus set by hand where it was', () => {
    const cp = { azimuth: 30, elevation: 20, distance: 1000, target: [0, 0, 0] as Vec3, focusDistance: 1000 };
    aimAt(cp, [400, 0, 0], true);
    expect(cp.focusDistance).toBeCloseTo(cp.distance, 9);
    const hand = { azimuth: 30, elevation: 20, distance: 1000, target: [0, 0, 0] as Vec3, focusDistance: 700 };
    aimAt(hand, [400, 0, 0], false);
    expect(hand.focusDistance).toBe(700);
    expect(hand.target).toEqual([400, 0, 0]);
  });

  it('is one undo step each way, and is saved with the camera', () => {
    const { store, body, cam } = locked();
    const ctx = ctxOf(store);
    const before = store.history().undo.length;
    setCameraLock(ctx, { kind: 'NODE', id: body }, cam);
    expect(store.history().undo.length).toBe(before + 1);
    expect(store.get().camera.cameras[cam].lock).toEqual({ kind: 'NODE', id: body });
    // The same lock again is no step.
    setCameraLock(ctx, { kind: 'NODE', id: body }, cam);
    expect(store.history().undo.length).toBe(before + 1);
    clearLock(ctx, cam);
    expect(store.get().camera.cameras[cam].lock).toBeNull();
    store.undo();
    expect(store.get().camera.cameras[cam].lock).toEqual({ kind: 'NODE', id: body });
    store.undo();
    expect(store.get().camera.cameras[cam].lock).toBeUndefined();
    // The selection's lock goes through the same door.
    store.dispatch({ type: 'scene/select', ids: [body], mode: 'set', label: 'select' });
    expect(lockOnSelection(ctx, cam)).toBe(true);
    expect(store.get().camera.cameras[cam].lock).toEqual({ kind: 'NODE', id: body });
  });

  it('switches the motion blur on at the default angle, off again, and edits the angle as one undo entry per drag', () => {
    const { store, cam } = locked();
    const ctx = ctxOf(store);
    setMotionBlur(ctx, true, cam);
    expect(store.get().camera.cameras[cam].shutterDeg).toBe(DEFAULT_SHUTTER_DEG);
    const n = store.history().undo.length;
    setShutter(ctx, 90, cam, 'drag');
    setShutter(ctx, 120, cam, 'drag');
    setShutter(ctx, 144, cam, 'drag');
    expect(store.history().undo.length).toBe(n + 1);
    expect(store.get().camera.cameras[cam].shutterDeg).toBe(144);
    setMotionBlur(ctx, false, cam);
    expect(store.get().camera.cameras[cam].shutterDeg).toBe(0);
  });
});

// ------------------------------------------------------------------ recording

/** A navigation by a hand: an orbit with a shaky mouse, then a pause, then a dolly in; samples at the rate of mouse events (60 a second). */
function navigation(shake: number): RecordSample[] {
  const out: RecordSample[] = [];
  let seed = 7;
  const noise = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return (seed / 2 ** 32 - 0.5) * 2 * shake;
  };
  for (let k = 0; k <= 90; k++) {
    const t = k / 60;
    out.push({ t, azimuth: 30 + 60 * (t / 1.5) + noise(), elevation: 20 + 5 * (t / 1.5) + noise() * 0.3, distance: 1000, target: [0, 0, 100], focalMm: 85 });
  }
  // A pause of a second with no events, then a dolly in over a second.
  for (let k = 0; k <= 60; k++) {
    const t = 2.5 + k / 60;
    out.push({ t, azimuth: 90, elevation: 25, distance: 1000 - 400 * (k / 60) + noise() * 4, target: [0, 0, 100], focalMm: 85 });
  }
  return out;
}

/** The roughness of a recording played back: the largest change of slope between frames (how a camera would jerk). */
function roughness(rec: ReturnType<typeof buildRecording> & object, channel: 'azimuth' | 'distance'): number {
  const d = recordingDuration(rec);
  const v: number[] = [];
  for (let k = 0; k <= Math.round(d * 60); k++) v.push(recordingAt(rec, k / 60)[channel]);
  let worst = 0;
  for (let k = 1; k + 1 < v.length; k++) worst = Math.max(worst, Math.abs(v[k + 1] - 2 * v[k] + v[k - 1]));
  return worst;
}

describe('recording a walk-through', () => {
  it('keeps few keyframes: about the rate the camera travels, more where it moves and fewer in the pause', () => {
    const rec = buildRecording(navigation(0))!;
    const d = recordingDuration(rec);
    expect(d).toBeCloseTo(3.5, 1);
    expect(rec.keys[0].t).toBe(0);
    // Far fewer than the 150 raw samples, no more than the rate allows (plus the holds a pause is given).
    expect(rec.keys.length).toBeGreaterThanOrEqual(8);
    expect(rec.keys.length).toBeLessThanOrEqual(Math.ceil(d * RECORD_KEYS_PER_S) + 4);
    // The moving second and a half has keys closer together than the still second.
    const gaps = rec.keys.slice(1).map((k, i) => k.t - rec.keys[i].t);
    const moving = gaps.filter((_, i) => rec.keys[i + 1].t <= 1.5);
    const standing = gaps.filter((_, i) => rec.keys[i].t >= 1.6 && rec.keys[i + 1].t <= 2.5);
    expect(Math.max(...moving)).toBeLessThan(Math.max(...standing));
    // And it ends where the camera ended.
    const last = rec.keys[rec.keys.length - 1];
    expect(last.distance).toBeCloseTo(600, 0);
    expect(last.azimuth).toBeCloseTo(90, 0);
  });

  it('smooths the hand: the played back camera jerks far less than the raw samples did', () => {
    const shaky = navigation(1.2);
    const rec = buildRecording(shaky)!;
    // The raw samples' jerk, as the same measure at the same rate.
    const raw = resampleUniform(shaky).map((r) => r[0]);
    let rawWorst = 0;
    for (let k = 1; k + 1 < raw.length; k++) rawWorst = Math.max(rawWorst, Math.abs(raw[k + 1] - 2 * raw[k] + raw[k - 1]));
    expect(roughness(rec, 'azimuth')).toBeLessThan(rawWorst / 4);
    // Smoothing keeps the shape: the recording is within the shake of the line it was made along.
    for (let t = 0; t <= 1.5; t += 0.1) expect(Math.abs(recordingAt(rec, t).azimuth - (30 + 60 * (t / 1.5)))).toBeLessThan(3.5);
    // A clean path is hardly changed by it (the end points are kept exactly).
    const clean = buildRecording(navigation(0))!;
    expect(clean.keys[0].azimuth).toBeCloseTo(30, 3);
    expect(smoothRows([[1, 2, 3, 4, 5, 6, 7]]).length).toBe(1);
  });

  it('plays back without overshoot: between two keys that are at rest it stays between them', () => {
    const rec = buildRecording(navigation(0))!;
    let lo = Infinity;
    let hi = -Infinity;
    for (const k of rec.keys) {
      lo = Math.min(lo, k.azimuth);
      hi = Math.max(hi, k.azimuth);
    }
    for (let t = 0; t <= recordingDuration(rec); t += 0.01) {
      const a = recordingAt(rec, t).azimuth;
      expect(a).toBeGreaterThanOrEqual(lo - 1e-6);
      expect(a).toBeLessThanOrEqual(hi + 1e-6);
    }
  });

  it('refuses what is too short, and a damaged recording is none', () => {
    const tiny: RecordSample[] = [0, 0.05, 0.1].map((t) => ({ t, azimuth: t * 100, elevation: 20, distance: 1000, target: [0, 0, 0], focalMm: 50 }));
    expect(RECORD_MIN_S).toBeGreaterThan(0.1);
    expect(buildRecording(tiny)).toBeNull();
    expect(buildRecording([])).toBeNull();
    expect(sanitizeRecording({ keys: [{ t: 0, azimuth: Number.NaN }] })).toBeNull();
    expect(sanitizeRecording(null)).toBeNull();
    expect(sanitizeRecording({ keys: [{ t: 0.3, azimuth: 10, elevation: 95, distance: 5, focalMm: 50, target: [0, 0, 0] }] })!.keys[0]).toMatchObject({ t: 0, elevation: 89.9 });
  });

  /** A recorder driven by a clock the test moves, navigating by dispatching what the viewport's gestures dispatch. */
  function session() {
    const { store } = exampleStore();
    let now = 1000;
    const recorder = new CameraRecorder(store, () => now, 'Record camera');
    const cam = activeCamera(store.get());
    const step = (ms: number, patch: Partial<typeof cam>) => {
      now += ms;
      store.dispatch({ type: 'camera/set', id: cam.id, patch, gesture: 'orbit', label: 'orbit' });
    };
    return { store, recorder, cam, step, wait: (ms: number) => (now += ms) };
  }

  it('is one undo step, however long the navigation was, and the camera is back where it began', () => {
    const { store, recorder, cam, step, wait } = session();
    const before = store.history().undo.length;
    const start = { azimuth: cam.azimuth, elevation: cam.elevation, distance: cam.distance };
    expect(recorder.start()).toBe(true);
    expect(recorder.start()).toBe(false);
    for (let k = 1; k <= 60; k++) step(33, { azimuth: start.azimuth + k * 1.5, distance: start.distance * (1 - k * 0.004) });
    wait(500);
    const r = recorder.stop();
    expect(r.clipId).not.toBeNull();
    // One entry: the clip. The navigation left none, and the camera is as it was.
    expect(store.history().undo.length).toBe(before + 1);
    const now = activeCamera(store.get());
    expect(now.azimuth).toBe(start.azimuth);
    expect(now.distance).toBe(start.distance);
    const clip = store.get().animation.clips.find((c) => c.id === r.clipId)!;
    expect(clip.move).toBe('RECORD');
    expect(clip.target).toEqual({ kind: 'CAMERA' });
    expect(clip.duration).toBeCloseTo(recordingDuration(clip.record!), 6);
    expect(clip.duration).toBeGreaterThan(2);
    expect(clip.record!.keys.length).toBeGreaterThanOrEqual(2);
    // And it plays: half way through, the camera is half way round.
    const mid = evaluate(store.get(), clip.start + clip.duration * 0.5).camera!;
    expect(mid.azimuth).toBeGreaterThan(start.azimuth + 20);
    expect(mid.azimuth).toBeLessThan(start.azimuth + 90);
    store.undo();
    expect(store.get().animation.clips.length).toBe(0);
    expect(store.history().undo.length).toBe(before);
  });

  it('adds nothing for a recording that did not move the camera, and can be cancelled', () => {
    const { store, recorder, wait } = session();
    const before = store.history().undo.length;
    recorder.start();
    wait(1000);
    expect(recorder.stop().clipId).toBeNull();
    expect(store.history().undo.length).toBe(before);
    expect(store.sandboxed()).toBe(false);
    recorder.start();
    expect(store.sandboxed()).toBe(true);
    recorder.cancel();
    expect(store.sandboxed()).toBe(false);
    expect(recorder.recording).toBe(false);
  });

  it('will not start while another mode holds the sandbox', () => {
    const { store, recorder } = session();
    store.beginSandbox();
    expect(recorder.start()).toBe(false);
    store.endSandbox();
    expect(recorder.start()).toBe(true);
    recorder.cancel();
  });

  it('is a clip like the others: it plays over the playhead, stretches, saves and says what it is', () => {
    const { store, recorder, cam, step, wait } = session();
    recorder.start();
    for (let k = 1; k <= 40; k++) step(50, { azimuth: cam.azimuth + k * 2 });
    wait(200);
    const id = recorder.stop().clipId!;
    const clip = store.get().animation.clips.find((c) => c.id === id)!;
    const dur = clip.duration;
    // Stretched to twice the time, the camera is half way round at half the time it was.
    const half = evaluate(store.get(), dur * 0.5).camera!.azimuth;
    store.dispatch({ type: 'anim/setClip', id, patch: { duration: dur * 2 }, label: 'stretch' });
    expect(evaluate(store.get(), dur).camera!.azimuth).toBeCloseTo(half, 3);
    expect(clipEnd(store.get().animation.clips.find((c) => c.id === id)!)).toBeCloseTo(dur * 2, 6);
    // A damaged recording is ignored, as a damaged shake is.
    store.dispatch({ type: 'anim/setClip', id, patch: { record: { keys: [] } }, label: 'damage' });
    expect(store.get().animation.clips.find((c) => c.id === id)!.record).toBeUndefined();
    store.undo();
    expect(clipSentence(store.get(), store.get().animation.clips.find((c) => c.id === id)!, 'en')).toContain('recorded walk-through');
    expect(clipShort(store.get().animation.clips.find((c) => c.id === id)!, 'es')).toContain('s');
  });

  it('the button\'s commands start, stop and report', () => {
    const { store, ids } = exampleStore();
    const ctx = ctxOf(store);
    void ids;
    expect(startRecordingCamera(ctx)).toBe(true);
    expect(recordingCamera(ctx)).toBe(true);
    // Nothing moved: stopping gives no clip and says so.
    expect(stopRecordingCamera(ctx)).toBeNull();
    expect(recordingCamera(ctx)).toBe(false);
    expect(store.get().animation.clips.length).toBe(0);
  });
});

// ------------------------------------------------------------------ the words

describe('the words of motion blur, target lock and recording', () => {
  const KEYS: StringKey[] = [
    'camera.motionBlur', 'camera.shutter', 'camera.motionBlurNote', 'camera.motionBlurNeedsClips', 'camera.lock', 'camera.lockOff', 'camera.lockSelection', 'camera.lockPoint', 'camera.lockClear', 'camera.lockedOn',
    'camera.lockedPoint', 'camera.lockNote', 'camera.lockNeedsSelection', 'undo.setShutter', 'undo.lockCamera', 'undo.unlockCamera', 'record.start', 'record.stop', 'record.recording', 'record.note', 'record.done',
    'record.tooShort', 'record.busy', 'action.recordCamera', 'say.RECORD', 'undo.recordCamera',
  ];

  it('exist in both languages, distinct, with the same placeholders', () => {
    for (const k of KEYS) {
      expect(STRINGS.en[k], `en ${k}`).toBeTruthy();
      expect(STRINGS.es[k], `es ${k}`).toBeTruthy();
      expect(STRINGS.es[k], `es ${k} is not the English`).not.toBe(STRINGS.en[k]);
      const ph = (s: string) => (s.match(/\{\w+\}/g) ?? []).sort();
      expect(ph(STRINGS.es[k])).toEqual(ph(STRINGS.en[k]));
    }
  });

  it('read well with their numbers', () => {
    expect(t('record.done', { n: 12, d: 3.5 })).toBe('Recorded 12 keyframes over 3.5 s');
    setLang('es');
    expect(t('record.done', { n: 12, d: 3.5 })).toContain('12');
    expect(t('camera.lockedOn', { name: 'Body' })).toBe('Mantiene Body centrado');
  });
});

describe('what a project of before N5 does', () => {
  it('has no shutter and no lock: nothing blurs and nothing is locked', () => {
    const { store } = exampleStore();
    const cam = activeCamera(store.get());
    expect(cam.shutterDeg).toBeUndefined();
    expect(cam.lock).toBeUndefined();
    const after = reduce(store.get(), { type: 'camera/set', id: cam.id, patch: {} });
    expect(after.camera.cameras[cam.id].shutterDeg).toBeUndefined();
    const c = boxCenter(boundsOf(store.get(), store.get().scene.roots));
    expect(c).toHaveLength(3);
  });
});

// ------------------------------------------------------------------ the card

describe('motion blur on the card', () => {
  const rz = (a: number, x = 0, y = 0, z = 0): number[] => [Math.cos(a), -Math.sin(a), 0, x, Math.sin(a), Math.cos(a), 0, y, 0, 0, 1, z];

  it('poses a part as the engine does: a turn stays a turn (a plain blend of the matrices would shrink the part)', () => {
    const p = splitMotion(rz(0), rz(1.2));
    for (let k = 1; k < 8; k++) {
      const m = poseAt(p, k / 8);
      const x = m[0] * 10 + m[1] * 0;
      const y = m[4] * 10;
      expect(Math.hypot(x, y)).toBeCloseTo(10, 3);
    }
    // The ends are the ends; the middle of a turn is about half way.
    const ends = [poseAt(p, 0), poseAt(p, 1)];
    ends[0].forEach((v, i) => expect(v).toBeCloseTo(rz(0)[i], 6));
    ends[1].forEach((v, i) => expect(v).toBeCloseTo(rz(1.2)[i], 6));
    expect(Math.atan2(poseAt(p, 0.5)[4], poseAt(p, 0.5)[0])).toBeCloseTo(0.6, 1);
    // A mirror cannot be split: its entries are blended.
    const mirror = splitMotion([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0], [-1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0]);
    expect(poseAt(mirror, 0.5)[0]).toBeCloseTo(0, 9);
    expect(mirror.q[0]).toEqual([0, 0, 0, 1]);
  });

  it('holds the box a part sweeps', () => {
    const p = splitMotion(rz(0, 20, 0), rz(2, -10, 30));
    const box = sweptBox(p, [-5, -1, -2], [5, 1, 2]);
    for (let k = 0; k <= 50; k++) {
      const m = poseAt(p, k / 50);
      for (const c of [[-5, -1, -2], [5, 1, 2], [5, -1, 2]]) {
        const w = [0, 1, 2].map((r) => m[r * 4] * c[0] + m[r * 4 + 1] * c[1] + m[r * 4 + 2] * c[2] + m[r * 4 + 3]);
        w.forEach((v, a) => {
          expect(v).toBeGreaterThanOrEqual(box.lo[a] - 1e-6);
          expect(v).toBeLessThanOrEqual(box.hi[a] + 1e-6);
        });
      }
    }
  });

  it('puts what moves in a BVH of its own, in its own space, after the static one', () => {
    const scene = GPU_CASES.motionSpin();
    const job = geometryJob(scene);
    expect(job.moving.map((m) => m !== null)).toEqual([true, false, false, false]);
    const g = packGeometry(job);
    expect(g.moving).toHaveLength(1);
    const [m] = g.moving;
    expect(m.instance).toBe(0);
    // The box is 12 triangles; the others are the static ones, before it.
    expect(m.end - m.first).toBe(12);
    expect(g.tris.length / TRI_FLOATS).toBe(m.end);
    expect(g.triangles).toBe(m.first);
    // Its triangles are in its own space (the box is centred on the origin there), and the bounds hold the box where it turns.
    const own = g.tris.subarray(m.first * TRI_FLOATS, m.end * TRI_FLOATS);
    expect(Math.max(...Array.from({ length: 12 }, (_, i) => Math.abs(own[i * TRI_FLOATS])))).toBeLessThanOrEqual(55 + 1e-4);
    const nodes = new Uint32Array(g.nodes);
    expect(nodes[m.root * 8 + 7] > 0 || nodes[m.root * 8 + 3] > m.root).toBe(true);
    // A scene with nothing moving has none of it, and is the bytes of before.
    const still = packGeometry(geometryJob(GPU_CASES.plastics()));
    expect(still.moving).toEqual([]);
  });

  it('a part alone, turning, leaves the static BVH one triangle no ray can hit', () => {
    const scene = GPU_CASES.motionSpin();
    const alone: GpuScene = { ...scene, instances: [scene.instances![0]], motion: scene.motion };
    const g = packGeometry(geometryJob(alone));
    expect(g.triangles).toBe(0);
    expect(g.moving[0].first).toBe(1);
    expect(Array.from(g.tris.subarray(0, TRI_FLOATS)).every((v) => v === 0)).toBe(true);
  });

  it('writes its poses and the camera in the scene, and only when something moves', () => {
    const pack = (s: GpuScene) => {
      const g = packGeometry(geometryJob(s));
      return packRest(s, g, undefined, glassTables());
    };
    const spin = pack(GPU_CASES.motionSpin());
    expect(spin.features.MOTION).toBe(true);
    const camera = pack(GPU_CASES.motionCamera());
    expect(camera.features.MOTION).toBe(true);
    const plain = pack(GPU_CASES.plastics());
    expect(plain.features.MOTION).toBe(false);
    // The uniforms: where the poses are, how many, the camera's close; absent in the scene without motion.
    // (The last four vec4 are S5's, the volumes', S8's, the strands', W1's, the pins', and G16's, the portals'.)
    const tail = (u: Float32Array) => Array.from(u.subarray(u.length - 40, u.length - 16));
    const [cam, at, n, first, ...rest] = tail(spin.uniforms);
    expect([cam, n]).toEqual([0, 1]);
    expect(at).toBeGreaterThan(0);
    expect(first).toBeGreaterThan(0);
    expect(rest[3]).toBeGreaterThan(first);
    const moved = tail(camera.uniforms);
    expect(moved[0]).toBe(1);
    expect(moved[2]).toBe(0);
    expect(tail(plain.uniforms).slice(0, 4)).toEqual([0, 0, 0, 0]);
  });

  it('leaves a lamp, a part that does not move and a mesh with no triangle out of the moving parts', () => {
    const s = GPU_CASES.motionSpin();
    const lamp: GpuScene = { ...s, materials: s.materials.map((m, i) => (i === s.instances![0].materialId ? { ...m, kind: 2, flags: 1 } : m)) };
    expect(movingOf(lamp).size).toBe(0);
    const same: GpuScene = { ...s, motion: { instances: [{ instance: 0, transform: s.instances![0].transform }] } };
    expect(movingOf(same).size).toBe(0);
    expect(movingOf(s).size).toBe(1);
    expect(movingOf({ ...s, motion: { instances: [{ instance: 99, transform: s.instances![0].transform }] } }).size).toBe(0);
  });

  // G19: until it, a moving part with a bevel (every catalogue material has one) was the CPU's.
  it('is the card’s with rounded edges, images, labels and programs on what moves, and each part’s record says which pose is its own', () => {
    for (const name of ['motionBevel', 'motionImages', 'motionLabels', 'motionCutouts', 'motionPrograms'] as const) {
      const s = GPU_CASES[name]() as unknown as GpuScene;
      expect([name, gpuGaps(s)]).toEqual([name, []]);
      const g = packGeometry(geometryJob(s));
      const packed = packRest(s, g, undefined, glassTables());
      const mover = s.instances!.map((_, k) => packed.surfaces[(FIRST_RECORD + k) * SURFACE_VEC4 * 4 + 101]);
      const moving = movingOf(s);
      expect(moving.size).toBeGreaterThan(1);
      s.instances!.forEach((_, k) => {
        if (!moving.has(k)) { expect([name, k, mover[k]]).toEqual([name, k, 0]); return; }
        // The place plus 1, and there, the part's own triangles.
        const own = g.moving[mover[k] - 1];
        expect([name, own.instance]).toEqual([name, k]);
        expect(g.tris[own.first * TRI_FLOATS + 3]).toBe(FIRST_RECORD + k);
        const at = packed.uniforms[packed.uniforms.length - 40 + 1] + (mover[k] - 1) * 11;
        expect(Array.from(packed.surfaces.subarray(at * 4, at * 4 + 3))).toEqual([own.root, own.first, own.end]);
      });
    }
    // The floor and what lies on none.
    const bevel = GPU_CASES.motionBevel() as unknown as GpuScene;
    expect(geometryJob(bevel).bevel).toEqual([true, true, true, false]);
  });

  it('is the card’s in the application: the example turning, with its catalogue materials', () => {
    const scene = projectScene(spinning(180).store.get(), view({ motionBlur: true, textures: true, programs: true })).scene as unknown as GpuScene;
    const moving = [...movingOf(scene).keys()];
    expect(moving.length).toBeGreaterThan(0);
    // They have rounded edges, as every material the application gives a part.
    const job = geometryJob(scene);
    expect(moving.some((k) => job.bevel[k])).toBe(true);
    expect(gpuGaps(scene)).toEqual([]);
  });

  it('is a gap where the card does not pose what moves: the cut, the particles and the weather', () => {
    const s = GPU_CASES.motionSpin();
    expect(gpuGaps(s)).toEqual([]);
    expect(gpuGaps({ ...s, section: { normal: [0, 0, 1], distance: 0, cap: false } })).toContain('MOTION');
    expect(gpuGaps({ ...s, wetParts: [{ drops: [] } as never] })).toContain('MOTION');
    // The camera alone moving is the card's whatever else there is.
    expect(gpuGaps({ ...GPU_CASES.motionCamera(), section: { normal: [0, 0, 1], distance: 0, cap: false } })).not.toContain('MOTION');
  });
});
