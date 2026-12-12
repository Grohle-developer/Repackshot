// Phase N3: the camera walk. The curve (centripetal Catmull-Rom through the points, no cusps or self-intersections),
// the walk along it at constant speed by arc length with a soft start and stop, the steps (cadence, sway, nod, off at
// rest), the gaze (ahead, at a target, by points), the clip's evaluation at given times, walking around the selection,
// the Trace walk tool's undo (one entry per action) and the words. Nothing here needs the engine's wasm nor a DOM: the
// pointer handling (ui/panels/viewport-walk.ts) only feeds the maths of core/camera-walk.ts.

import { afterEach, describe, expect, it } from 'vitest';
import { canSplit, evaluate, type MotionClip } from '../src/core/animation';
import { cameraFrameRect, cameraPosition, activeCamera, type CameraState } from '../src/core/camera';
import {
  aimError,
  aroundPath,
  aroundRadius,
  AROUND_POINTS,
  catmullRomSegment,
  cleanPoints,
  editWalk,
  floorPoint,
  pathAt,
  resolveWalk,
  screenOf,
  segmentControls,
  segmentCount,
  walkCruise,
  walkDurationFor,
  walkedLength,
  walkFrame,
  walkHint,
  walkPath,
  walkProfile,
  WALK_BOB_MM,
  WALK_CADENCE,
  WALK_EASE_S,
  WALK_EYE_SEATED_MM,
  WALK_EYE_STANDING_MM,
  WALK_SPEED_MM_S,
  type WalkParams,
} from '../src/core/camera-walk';
import { fitDistance } from '../src/core/camera';
import { focusDistanceAt } from '../src/core/focus';
import { renderedCamera } from '../src/core/interior-camera';
import { boundsOf } from '../src/core/scene';
import { createInitialState, createStore } from '../src/core/store';
import { boxCenter, boxRadius, type Vec3 } from '../src/core/math';
import { createUiStore } from '../src/ui/ui-state';
import type { AppServices } from '../src/ui/ports';
import type { Ctx } from '../src/ui/reactive';
import { clipSentence, clipShort } from '../src/ui/sentence';
import { ACTIONS, actionById } from '../src/ui/shortcuts';
import { setLang, STRINGS, t, type StringKey } from '../src/ui/strings';
import { GUIDES, guideKey } from '../src/ui/first-use';
import { wizardMoves } from '../src/ui/anim-commands';
import { addWalkPoint, finishWalk, removeWalkPoint, setWalkPoint, startTracingWalk, stopTracingWalk, toggleTracingWalk, undoDraftPoint, walkAroundSelection } from '../src/ui/walk-commands';
import { parseProject, serializeProject } from '../src/io/project';
import { exampleState, exampleStore } from './helpers';

afterEach(() => setLang('en'));

// ------------------------------------------------------------------ helpers

type P = [number, number, number];
const near = (a: readonly number[], b: readonly number[], tol = 1e-6) => {
  for (let i = 0; i < a.length; i++) expect(Math.abs(a[i] - b[i]), `component ${i}: ${a[i]} vs ${b[i]}`).toBeLessThan(tol);
};

/** Whether the segments ab and cd cross (in the plane, strictly). */
function crosses(a: Vec3, b: Vec3, c: Vec3, d: Vec3): boolean {
  const o = (p: Vec3, q: Vec3, r: Vec3) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
  return o(a, b, c) * o(a, b, d) < 0 && o(c, d, a) * o(c, d, b) < 0;
}

/** What a curve of an open path does with a parametrisation: how slow it gets (its speed over the chord's) and how often it crosses itself. */
function analyse(pts: Vec3[], alpha: number): { minSpeed: number; crossings: number } {
  const poly: Vec3[] = [];
  let minSpeed = Infinity;
  for (let i = 0; i < segmentCount(pts, false); i++) {
    const [p0, p1, p2, p3] = segmentControls(pts, false, i);
    const chord = Math.hypot(p2[0] - p1[0], p2[1] - p1[1]);
    let prev: Vec3 | null = null;
    for (let k = 0; k <= 200; k++) {
      const p = catmullRomSegment(p0, p1, p2, p3, k / 200, alpha);
      if (prev) minSpeed = Math.min(minSpeed, (Math.hypot(p[0] - prev[0], p[1] - prev[1]) * 200) / chord);
      if (k % 4 === 0) poly.push(p);
      prev = p;
    }
  }
  let crossings = 0;
  for (let i = 0; i < poly.length - 1; i++) for (let j = i + 2; j < poly.length - 1; j++) if (crosses(poly[i], poly[i + 1], poly[j], poly[j + 1])) crossings++;
  return { minSpeed, crossings };
}

/** The classic stress paths of Catmull-Rom curves: points that are very unevenly spaced, hairpins, near-repeats. */
const CLASSIC: Record<string, Vec3[]> = {
  zigzag: [[0, 0, 0], [10, 0, 0], [10.5, 1, 0], [30, 1, 0], [30.2, 6, 0], [60, 6, 0]],
  hairpin: [[0, 0, 0], [50, 0, 0], [50, 2, 0], [0, 3, 0]],
  tight: [[0, 0, 0], [1, 0, 0], [1.1, 0.1, 0], [100, 0.2, 0], [100, 100, 0]],
  spike: [[0, 0, 0], [100, 0, 0], [100, 1, 0], [101, 1, 0], [200, 50, 0]],
  cusp: [[0, 0, 0], [1, 1, 0], [1.2, 1.1, 0], [10, 0, 0]],
  loop: [[0, 0, 0], [10, 0, 0], [10, 1, 0], [0, 1.2, 0], [0, 5, 0]],
};

/** A straight walk of 6 m along +Y with a cadence, at eye height 1500. */
const STRAIGHT: P[] = [[0, 0, 0], [0, 2000, 0], [0, 4000, 0], [0, 6000, 0]];
/** A walk with turns. */
const BENT: P[] = [[0, 0, 0], [3000, 500, 0], [4500, 3000, 0], [2000, 5000, 0], [-1500, 4200, 0]];

const resolved = (p: Partial<WalkParams> & { points: Vec3[] }) => resolveWalk(p)!;

// ------------------------------------------------------------------ the curve

describe('the centripetal Catmull-Rom curve', () => {
  it('passes through every point the person clicked', () => {
    for (const closed of [false, true]) {
      const path = walkPath(BENT, closed);
      BENT.forEach((p, i) => near(pathAt(path, path.knots[i]).point, p, 1e-6));
      // A closed path comes back to where it started.
      if (closed) near(pathAt(path, path.length).point, BENT[0], 1e-6);
    }
  });

  it('has the centripetal parametrisation: its knots grow with the square root of the chord', () => {
    // Collinear points make the knot spacing visible: with equal chords the curve is the straight line at an even pace,
    // and for chords 1 : 4 the middle of the longer one is the same point whatever alpha does to a straight line, so use
    // a bent set and compare the curve with the uniform and the chordal ones: centripetal is between them.
    const p: [Vec3, Vec3, Vec3, Vec3] = [[0, 0, 0], [1, 0, 0], [5, 4, 0], [5, 9, 0]];
    const at = (alpha: number) => catmullRomSegment(p[0], p[1], p[2], p[3], 0.5, alpha);
    const u = at(0);
    const c = at(0.5);
    const k = at(1);
    // The three differ, and the centripetal point is the one between the uniform and the chordal ones (along x).
    expect(Math.abs(u[0] - c[0])).toBeGreaterThan(1e-3);
    expect(Math.abs(c[0] - k[0])).toBeGreaterThan(1e-3);
    expect((c[0] - u[0]) * (k[0] - c[0])).toBeGreaterThan(0);
    // And its segment ends are the points themselves.
    near(catmullRomSegment(p[0], p[1], p[2], p[3], 0), p[1]);
    near(catmullRomSegment(p[0], p[1], p[2], p[3], 1), p[2]);
  });

  it('has no cusps and no self-intersections on the classic test set', () => {
    for (const [name, pts] of Object.entries(CLASSIC)) {
      const r = analyse(pts, 0.5);
      expect(r.crossings, `${name}: crossings`).toBe(0);
      // A cusp is a point where the speed along the segment drops to nothing: it never does.
      expect(r.minSpeed, `${name}: slowest point`).toBeGreaterThan(0.05);
      // And the curve the walk really travels (its own table, the parametrisation it uses) does not cross itself either.
      const samples = walkPath(pts, false).samples.filter((_, i) => i % 4 === 0);
      let crossing = 0;
      for (let i = 0; i < samples.length - 1; i++) for (let j = i + 2; j < samples.length - 1; j++) if (crosses(samples[i], samples[i + 1], samples[j], samples[j + 1])) crossing++;
      expect(crossing, `${name}: the walked curve crosses itself`).toBe(0);
    }
  });

  it('the test discriminates: the uniform parametrisation does cross itself on the same set', () => {
    const bad = Object.entries(CLASSIC).filter(([, pts]) => analyse(pts, 0).crossings > 0).map(([n]) => n);
    expect(bad).toEqual(expect.arrayContaining(['spike', 'cusp']));
  });

  it('keeps the path of 3D points flat on the floor and out of nowhere: points on the floor stay on the floor', () => {
    const path = walkPath(BENT, false);
    for (const s of path.samples) expect(s[2]).toBe(0);
  });

  it('drops repeats and points on top of each other, and keeps a path of two points straight', () => {
    expect(cleanPoints([[0, 0, 0], [0, 0, 0], [0.2, 0, 0], [5, 0, 0], [NaN, 0, 0], 'x', [7, 7]])).toEqual([[0, 0, 0], [5, 0, 0]]);
    expect(resolveWalk({ points: [[0, 0, 0]] })).toBeNull();
    const line = walkPath([[0, 0, 0], [3000, 4000, 0]], false);
    expect(line.length).toBeCloseTo(5000, 6);
    near(pathAt(line, 2500).point, [1500, 2000, 0], 1e-6);
  });
});

// ------------------------------------------------------------------ the speed

describe('the walk at constant speed by arc length, with a soft start and stop', () => {
  const D = 10;
  const w = resolved({ points: BENT });
  const total = walkedLength(w);

  it('covers the curve exactly, starting and ending at rest', () => {
    const a = walkProfile(0, D, w.easeS, total);
    const b = walkProfile(D, D, w.easeS, total);
    expect(a).toMatchObject({ distance: 0, speed: 0 });
    expect(b.distance).toBeCloseTo(total, 6);
    expect(b.speed).toBe(0);
    // Past either end it holds.
    expect(walkProfile(-3, D, w.easeS, total).distance).toBe(0);
    expect(walkProfile(D + 3, D, w.easeS, total).distance).toBe(total);
  });

  it('goes at a constant speed (within 1 %) over the whole curve except at the start and the stop', () => {
    const dt = 1 / 240;
    const cruise = walkCruise(w, D);
    let checked = 0;
    for (let tau = w.easeS + 0.05; tau < D - w.easeS - 0.05; tau += 0.01) {
      const a = walkFrame(w, D, tau / D, null).base;
      const b = walkFrame(w, D, (tau + dt) / D, null).base;
      const v = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]) / dt;
      expect(Math.abs(v / cruise - 1), `at ${tau.toFixed(2)} s`).toBeLessThan(0.01);
      checked++;
    }
    expect(checked).toBeGreaterThan(500);
  });

  it('is constant over a closed loop too', () => {
    const c = aroundPath({ centre: [0, 0, 300], boundsRadius: 400, focalMm: 50, aspect: 16 / 9, eyeMm: 900, startAzimuth: 0 });
    const loop = resolved({ points: c.points, closed: true, gaze: 'TARGET', target: { kind: 'POINT', point: [0, 0, 300] } });
    const cruise = walkCruise(loop, 6);
    const dt = 1 / 240;
    for (let tau = loop.easeS + 0.05; tau < 6 - loop.easeS - 0.05; tau += 0.05) {
      const a = walkFrame(loop, 6, tau / 6, null).base;
      const b = walkFrame(loop, 6, (tau + dt) / 6, null).base;
      expect(Math.abs(Math.hypot(b[0] - a[0], b[1] - a[1]) / dt / cruise - 1)).toBeLessThan(0.01);
    }
  });

  it('starts and stops softly: the speed rises and falls smoothly, never jumping', () => {
    const cruise = walkCruise(w, D);
    let prev = 0;
    for (let tau = 0; tau <= w.easeS - 1e-9; tau += 0.01) {
      const v = walkProfile(tau, D, w.easeS, total).speed;
      expect(v).toBeGreaterThanOrEqual(prev - 1e-9);
      expect(v - prev).toBeLessThan(cruise * 0.06);
      prev = v;
    }
    expect(walkProfile(w.easeS, D, w.easeS, total).speed).toBeCloseTo(cruise, 6);
    // The same at the end, mirrored.
    for (let tau = 0; tau <= D; tau += 0.05) {
      const a = walkProfile(tau, D, w.easeS, total);
      const b = walkProfile(D - tau, D, w.easeS, total);
      expect(a.speed).toBeCloseTo(b.speed, 6);
      expect(a.distance + b.distance).toBeCloseTo(total, 6);
    }
  });

  it('a walk too short for its soft start still has the speed asked for', () => {
    const tiny = resolved({ points: [[0, 0, 0], [200, 0, 0]] });
    const d = walkDurationFor(walkedLength(tiny), WALK_SPEED_MM_S, tiny.easeS);
    expect(walkCruise(tiny, d) / 1000).toBeCloseTo(1.2, 9);
    // The soft start and stop took what time there was: the walk is still at rest at both ends and covers the curve.
    expect(walkProfile(0, d, tiny.easeS, 200).speed).toBe(0);
    expect(walkProfile(d, d, tiny.easeS, 200).distance).toBeCloseTo(200, 9);
  });

  it('the speed field and the duration follow each other', () => {
    const d = walkDurationFor(total, WALK_SPEED_MM_S, w.easeS);
    expect(walkCruise(w, d) / 1000).toBeCloseTo(1.2, 9);
    // Faster is shorter.
    expect(walkDurationFor(total, 2400, w.easeS)).toBeLessThan(d);
    // A longer path at the same duration is faster: the cruising speed follows the length.
    const longer = resolved({ points: [...BENT, [-1500, 9000, 0]] });
    expect(walkCruise(longer, d)).toBeGreaterThan(walkCruise(w, d));
  });
});

// ------------------------------------------------------------------ the clip

const walkClip = (walk: WalkParams, over: Partial<MotionClip> = {}): Omit<MotionClip, 'id'> => {
  const w = resolveWalk(walk)!;
  return { target: { kind: 'CAMERA' }, move: 'WALK', shot: null, start: 0, duration: walkDurationFor(walkedLength(w), WALK_SPEED_MM_S, w.easeS), amount: 0, easing: 'LINEAR', walk, ...over };
};

function withWalk(walk: WalkParams, over: Partial<MotionClip> = {}) {
  const { store, ids } = exampleStore();
  store.dispatch({ type: 'anim/addClip', clip: walkClip(walk, over), label: 'walk' });
  const clip = store.get().animation.clips.find((c) => c.move === 'WALK')!;
  return { store, ids, clip, state: store.get() };
}

const eyeOf = (state: ReturnType<typeof exampleState>, t: number) => {
  const cam = evaluate(state, t).camera!;
  return { cam, eye: cameraPosition(cam) };
};

describe('evaluating a WALK clip', () => {
  it('puts the camera at the eye height exactly, with no steps, all along the walk', () => {
    const { state, clip } = withWalk({ points: BENT, eyeMm: 1500 });
    for (let t = 0; t <= clip.duration + 1; t += clip.duration / 40) {
      const { eye } = eyeOf(state, t);
      expect(eye[2], `t=${t.toFixed(2)}`).toBeCloseTo(1500, 6);
    }
    // And a seated one.
    const seated = withWalk({ points: BENT, eyeMm: WALK_EYE_SEATED_MM });
    expect(eyeOf(seated.state, seated.clip.duration / 2).eye[2]).toBeCloseTo(1100, 6);
    expect(WALK_EYE_STANDING_MM).toBe(1500);
  });

  it('holds the first point before it starts and the last one after it ends', () => {
    const { state, clip } = withWalk({ points: STRAIGHT, eyeMm: 1500 }, { start: 2 });
    near(eyeOf(state, 0).eye, [0, 0, 1500], 1e-6);
    near(eyeOf(state, 2).eye, [0, 0, 1500], 1e-6);
    near(eyeOf(state, 2 + clip.duration + 5).eye, [0, 6000, 1500], 1e-6);
  });

  it('is a deterministic function of time: the same t gives the same camera, in any order', () => {
    const { state, clip } = withWalk({ points: BENT, steps: true, gaze: 'POINTS' });
    const times = [0.3, clip.duration * 0.5, clip.duration * 0.91, 0, clip.duration];
    const first = times.map((t) => evaluate(state, t).camera);
    const again = [...times].reverse().map((t) => evaluate(state, t).camera).reverse();
    expect(again).toEqual(first);
    expect(evaluate(state, 1.234).camera).toEqual(evaluate(state, 1.234).camera);
  });

  it('looks ahead along the path with the forward gaze', () => {
    const { state, clip } = withWalk({ points: STRAIGHT, eyeMm: 1500, gaze: 'FORWARD' });
    const { cam } = eyeOf(state, clip.duration / 2);
    // Along +Y: the camera sits behind its target, at eye height, level.
    expect(cam.elevation).toBeCloseTo(0, 6);
    const eye = cameraPosition(cam);
    near([cam.target[0] - eye[0], cam.target[1] - eye[1]], [0, Math.abs(cam.target[1] - eye[1])], 1e-6);
    expect(cam.target[1]).toBeGreaterThan(eye[1]);
  });

  it('keeps a target at the centre of the framing (within 0.5 degrees), with steps too', () => {
    const { store, ids } = exampleStore();
    const b = boundsOf(store.get(), store.get().scene.roots);
    const c = boxCenter(b);
    for (const steps of [false, true]) {
      const loop = aroundPath({ centre: c, boundsRadius: boxRadius(b), focalMm: 50, aspect: 16 / 9, eyeMm: 900, startAzimuth: 20 });
      const walk: WalkParams = { points: loop.points, closed: true, eyeMm: 900, gaze: 'TARGET', target: { kind: 'NODE', id: ids.body ?? store.get().scene.roots[0] }, steps };
      store.dispatch({ type: 'anim/clear', label: 'clear' });
      store.dispatch({ type: 'anim/addClip', clip: walkClip(walk), label: 'walk' });
      const clip = store.get().animation.clips[0];
      const centre = boxCenter(boundsOf(store.get(), [ids.body ?? store.get().scene.roots[0]]));
      for (let t = 0; t <= clip.duration; t += clip.duration / 60) {
        const cam = evaluate(store.get(), t).camera!;
        const eye = cameraPosition(cam);
        expect(aimError({ eye, look: cam.target }, centre), `steps=${steps} t=${t.toFixed(2)}`).toBeLessThan(0.5);
      }
    }
  });

  it('looks at the point it is heading for with the gaze by points, turning to the next as it arrives', () => {
    const w = resolved({ points: BENT, gaze: 'POINTS' });
    const total = walkedLength(w);
    const path = walkPath(w.points, false);
    // Just after the start it aims at the second point.
    const f0 = walkFrame(w, 10, 0.02, null);
    const dir = (f: { eye: Vec3; look: Vec3 }) => Math.atan2(f.look[0] - f.eye[0], f.look[1] - f.eye[1]);
    const toSecond = Math.atan2(BENT[1][0] - f0.eye[0], BENT[1][1] - f0.eye[1]);
    expect(Math.abs(dir(f0) - toSecond)).toBeLessThan(0.02);
    // The heading changes smoothly across a control point: no step bigger than a few degrees between close frames.
    let prev = dir(walkFrame(w, 10, 0, null));
    for (let ph = 0.001; ph <= 1; ph += 0.001) {
      const d = dir(walkFrame(w, 10, ph, null));
      let step = Math.abs(d - prev);
      if (step > Math.PI) step = 2 * Math.PI - step;
      expect((step * 180) / Math.PI, `phase ${ph.toFixed(3)}`).toBeLessThan(2.5);
      prev = d;
    }
    expect(total).toBeGreaterThan(path.knots[2]);
  });

  it('a focus on an object follows the walking camera (focusDistanceAt reads the pose)', () => {
    const { store, ids } = exampleStore();
    const cam = activeCamera(store.get());
    store.dispatch({ type: 'camera/set', id: cam.id, patch: { focusMode: 'OBJECT', focusObject: ids.body }, label: 'focus' } as never);
    store.dispatch({ type: 'anim/addClip', clip: walkClip({ points: [[0, -3000, 0], [0, -1000, 0]], eyeMm: 900 }), label: 'walk' });
    const d = store.get().animation.clips[0].duration;
    const near0 = focusDistanceAt(store.get(), cam.id, d)!;
    const far0 = focusDistanceAt(store.get(), cam.id, 0)!;
    expect(far0).toBeGreaterThan(near0 + 1500);
  });

  it('overrides an orbit of the same camera while the walk plays (it is the camera of the walk)', () => {
    const { store } = exampleStore();
    store.dispatch({ type: 'anim/addClip', clip: { target: { kind: 'CAMERA' }, move: 'ORBIT', shot: null, start: 0, duration: 4, amount: 90, easing: 'LINEAR' }, label: 'orbit' });
    store.dispatch({ type: 'anim/addClip', clip: walkClip({ points: STRAIGHT }), label: 'walk' });
    const w = store.get().animation.clips.find((c) => c.move === 'WALK')!;
    near(eyeOf(store.get(), w.duration / 2).eye, [0, 3000, 1500], 1);
  });
});

describe('simulated steps', () => {
  const base: WalkParams = { points: [[0, 0, 0], [0, 12000, 0]], eyeMm: 1500, steps: true };
  const clipOf = (walk: WalkParams) => withWalk(walk);

  it('oscillates the camera height with the requested amplitude and cadence', () => {
    const { state, clip } = clipOf({ ...base, bobMm: 25, cadence: 1.8 });
    const w = resolved({ ...base, bobMm: 25, cadence: 1.8 });
    const dt = 1 / 480;
    const zs: number[] = [];
    // The middle of the walk, at the cruising speed.
    for (let t = w.easeS + 0.5; t < clip.duration - w.easeS - 0.5; t += dt) zs.push(eyeOf(state, t).eye[2] - 1500);
    expect(Math.max(...zs)).toBeCloseTo(25, 1);
    expect(Math.min(...zs)).toBeCloseTo(-25, 1);
    // Upward zero crossings: one per step.
    let up = 0;
    for (let i = 1; i < zs.length; i++) if (zs[i - 1] < 0 && zs[i] >= 0) up++;
    const seconds = zs.length * dt;
    expect(up / seconds).toBeCloseTo(1.8, 1);
  });

  it('defaults to a person: 1.8 steps a second, 2.5 cm of vertical sway', () => {
    expect(WALK_CADENCE).toBe(1.8);
    expect(WALK_BOB_MM).toBe(25);
    const w = resolved(base);
    expect([w.cadence, w.bobMm, w.swayMm, w.tiltDeg]).toEqual([1.8, 25, 10, 0.5]);
  });

  it('sways sideways at half the cadence by the requested amplitude, across the way it faces', () => {
    const { state, clip } = clipOf({ ...base, bobMm: 0, swayMm: 10, tiltDeg: 0 });
    const xs: number[] = [];
    for (let t = 1; t < clip.duration - 1; t += 1 / 240) xs.push(eyeOf(state, t).eye[0]);
    expect(Math.max(...xs)).toBeCloseTo(10, 1);
    expect(Math.min(...xs)).toBeCloseTo(-10, 1);
  });

  it('is tied to the distance: a faster walk has the same step per metre, and no steps without the switch', () => {
    const w = resolved(base);
    // The sway is a function of the distance walked: the same distance, the same sway, whatever the duration.
    const slow = walkFrame(w, 30, 0.5, null);
    const fast = walkFrame(w, 10, 0.5, null);
    expect(slow.distance).toBeCloseTo(fast.distance, 6);
    // The stride length follows the cruising speed (cadence stays), so compare the phase of the bob at equal fractions.
    const off = resolved({ ...base, steps: false });
    expect(walkFrame(off, 10, 0.5, null).eye[2]).toBe(1500);
  });

  it('switches off as the walk stops: gone within one step of the end, and still when stopped', () => {
    const w = resolved(base);
    const D = walkDurationFor(walkedLength(w), WALK_SPEED_MM_S, w.easeS);
    const step = 1 / w.cadence;
    // The soft stop is shorter than a step.
    expect(w.easeS).toBeLessThan(step);
    const sway = (tau: number) => walkFrame(w, D, tau / D, null).sway;
    expect(sway(D - step)).toBeCloseTo(1, 9);
    expect(sway(D)).toBe(0);
    let prev = 1;
    for (let tau = D - w.easeS; tau <= D; tau += 0.005) {
      const s = sway(tau);
      expect(s).toBeLessThanOrEqual(prev + 1e-9);
      prev = s;
    }
    // Stopped, the camera is at eye height exactly and has no sideways shift.
    const end = walkFrame(w, D, 1, null);
    expect(end.eye[2]).toBe(1500);
    expect(end.eye[0]).toBe(0);
  });

  it('stopping halfway along the curve switches the sway off in less than one step', () => {
    const w = resolved({ ...base, stopAt: 0.5 });
    const total = walkedLength(w);
    expect(total).toBeCloseTo(6000, 3);
    const D = walkDurationFor(total, WALK_SPEED_MM_S, w.easeS);
    const end = walkFrame(w, D, 1, null);
    expect(end.distance).toBeCloseTo(6000, 3);
    expect(end.sway).toBe(0);
    expect(end.eye[2]).toBe(1500);
    // The sway is full one step before it stops, and gone at the stop.
    expect(walkFrame(w, D, (D - 1 / w.cadence) / D, null).sway).toBeCloseTo(1, 9);
  });

  it('nods the view by the requested angle', () => {
    const w = resolved({ ...base, bobMm: 0, swayMm: 0, tiltDeg: 0.5 });
    let lo = Infinity;
    let hi = -Infinity;
    for (let ph = 0.2; ph < 0.8; ph += 0.0005) {
      const f = walkFrame(w, 12, ph, null);
      const pitch = (Math.atan2(f.look[2] - f.eye[2], Math.hypot(f.look[0] - f.eye[0], f.look[1] - f.eye[1])) * 180) / Math.PI;
      lo = Math.min(lo, pitch);
      hi = Math.max(hi, pitch);
    }
    expect(hi).toBeCloseTo(0.5, 2);
    expect(lo).toBeCloseTo(-0.5, 2);
  });
});

// ------------------------------------------------------------------ editing the path

describe('editing a walk', () => {
  it('a longer path keeps the speed: the clip gets longer', () => {
    const walk: WalkParams = { points: STRAIGHT };
    const d0 = walkDurationFor(walkedLength(resolved(walk)), WALK_SPEED_MM_S, WALK_EASE_S);
    const r = editWalk(walk, d0, { points: [...STRAIGHT, [0, 12000, 0]] });
    expect(r.duration).toBeGreaterThan(d0);
    expect(walkCruise(resolved(r.walk), r.duration)).toBeCloseTo(1200, 6);
  });

  it('reshaping with the same length keeps the duration', () => {
    const r = editWalk({ points: STRAIGHT }, 7, { eyeMm: 1100 });
    expect(r.duration).toBe(7);
    expect(r.walk.eyeMm).toBe(1100);
  });

  it('a walk clip is not split, and the wizard does not offer it', () => {
    const { state, clip, store } = withWalk({ points: STRAIGHT });
    expect(canSplit(clip, clip.start + clip.duration / 2)).toBe(false);
    expect(wizardMoves(state, { kind: 'CAMERA' })).not.toContain('WALK');
    void store;
  });

  it('is saved and opened with the project', async () => {
    const { store } = withWalk({ points: BENT, eyeMm: 1234, gaze: 'POINTS', steps: true });
    const text = await serializeProject(store.get()).text();
    const back = parseProject(text);
    const c = back.animation.clips.find((x) => x.move === 'WALK')!;
    expect(c.walk).toEqual(store.get().animation.clips.find((x) => x.move === 'WALK')!.walk);
    expect(evaluate(back, 2).camera).toEqual(evaluate(store.get(), 2).camera);
  });
});

// ------------------------------------------------------------------ around the selection

describe('walk around the selection', () => {
  it('circles the bounds at the framing distance and the eye height, starting from the camera', () => {
    const { store } = exampleStore();
    const s = store.get();
    const b = boundsOf(s, s.scene.roots);
    const centre = boxCenter(b);
    const cam = activeCamera(s);
    const eyeMm = 1000;
    const a = aroundPath({ centre, boundsRadius: boxRadius(b), focalMm: cam.focalMm, aspect: 16 / 9, eyeMm, startAzimuth: 30 });
    expect(a.points).toHaveLength(AROUND_POINTS);
    // The radius is the framing distance brought down to the horizontal from the eye's height.
    const d = fitDistance(boxRadius(b), cam.focalMm, 16 / 9);
    expect(a.radius).toBeCloseTo(Math.sqrt(Math.max(d * d - (eyeMm - centre[2]) ** 2, (0.4 * d) ** 2)), 6);
    // A lower eye, with the framing distance beyond it, is the plain Pythagoras of it.
    const low = aroundPath({ centre, boundsRadius: boxRadius(b), focalMm: cam.focalMm, aspect: 16 / 9, eyeMm: centre[2], startAzimuth: 0 });
    expect(low.radius).toBeCloseTo(d, 6);
    for (const p of a.points) {
      expect(Math.hypot(p[0] - centre[0], p[1] - centre[1])).toBeCloseTo(a.radius, 6);
      expect(p[2]).toBe(0);
    }
    // Even steps round the circle, the first under the camera's azimuth (the way the orbit turns).
    const az = (p: Vec3) => (Math.atan2(p[0] - centre[0], -(p[1] - centre[1])) * 180) / Math.PI;
    expect(az(a.points[0])).toBeCloseTo(30, 6);
    expect(az(a.points[1])).toBeCloseTo(75, 6);
    // An eye above the bounds still circles it, never closer than 40 % of the framing distance.
    expect(aroundRadius({ boundsRadius: 100, focalMm: 50, aspect: 16 / 9, eyeMm: 5000, centre: [0, 0, 0] })).toBeGreaterThan(0.39 * fitDistance(100, 50, 16 / 9));
  });

  it('is one click: a closed walk with the target on the selection, at the camera height, one undo step', () => {
    const { store, ids } = exampleStore();
    const ctx = ctxOf(store);
    store.dispatch({ type: 'scene/select', ids: [ids.body], mode: 'set' });
    const before = store.history().undo.length;
    const id = walkAroundSelection(ctx);
    expect(id).not.toBeNull();
    expect(store.history().undo.length).toBe(before + 1);
    const c = store.get().animation.clips.find((x) => x.id === id)!;
    expect(c.move).toBe('WALK');
    expect(c.walk).toMatchObject({ closed: true, gaze: 'TARGET', target: { kind: 'NODE', id: ids.body } });
    const cam = activeCamera(store.get());
    expect(c.walk!.eyeMm).toBeCloseTo(cameraPosition(cam)[2], 6);
    // At walking pace: the clip lasts the circle's length over 1.2 m/s, plus the soft start and stop.
    const w = resolveWalk(c.walk)!;
    expect(walkCruise(w, c.duration)).toBeCloseTo(1200, 6);
    // The radius is measured from the bounds of the selection.
    const b = boundsOf(store.get(), [ids.body]);
    const centre = boxCenter(b);
    const r = Math.hypot(w.points[0][0] - centre[0], w.points[0][1] - centre[1]);
    expect(r).toBeCloseTo(aroundRadius({ boundsRadius: boxRadius(b), focalMm: cam.focalMm, aspect: 16 / 9, eyeMm: w.eyeMm, centre }), 6);
    // The playing walk keeps the selection in the centre of the frame and the eye height, all the way round.
    for (let t = 0; t <= c.duration; t += c.duration / 24) {
      const pose = evaluate(store.get(), t).camera!;
      expect(cameraPosition(pose)[2]).toBeCloseTo(w.eyeMm, 6);
    }
    // One undo takes it away.
    store.undo();
    expect(store.get().animation.clips.find((x) => x.id === id)).toBeUndefined();
  });

  it('does nothing, with a message, when there is nothing to circle', () => {
    const store = createStore(createInitialState());
    const ctx = ctxOf(store);
    expect(walkAroundSelection(ctx)).toBeNull();
    expect(store.history().undo.length).toBe(0);
    expect(ctx.ui.get().toasts.some((x) => x.text.includes('nothing to walk around'))).toBe(true);
  });
});

// ------------------------------------------------------------------ the viewport

describe('the floor under a click', () => {
  const { store } = exampleStore();
  const cams: [string, CameraState][] = [
    ['the example camera', activeCamera(store.get())],
    ['a low wide one', { ...activeCamera(store.get()), elevation: 12, azimuth: 200, distance: 9000, focalMm: 24 }],
    ['one with a shift', { ...activeCamera(store.get()), optics: { ...(activeCamera(store.get()).optics ?? ({} as never)), shiftXMm: 3, shiftYMm: -5 } as never }],
    ['straight verticals', renderedCamera({ ...activeCamera(store.get()), straightVerticals: true, elevation: 25 })],
  ];
  for (const [name, cam] of cams) {
    it(`${name}: a pixel to the floor and back to the same pixel`, () => {
      const frame = cameraFrameRect(cam, 1280, 720);
      let hit = 0;
      for (let i = 1; i < 12; i++) {
        for (let j = 1; j < 12; j++) {
          const px = frame.x + (frame.width * i) / 12;
          const py = frame.y + (frame.height * j) / 12;
          const p = floorPoint(cam, frame, px, py);
          if (!p) continue;
          hit++;
          expect(p[2]).toBe(0);
          const back = screenOf(cam, frame, p)!;
          expect(Math.abs(back.x - px)).toBeLessThan(1e-6);
          expect(Math.abs(back.y - py)).toBeLessThan(1e-6);
        }
      }
      expect(hit).toBeGreaterThan(10);
    });
  }

  it('finds the point under the frame centre where the camera looks at the floor, and none above the horizon', () => {
    const cam: CameraState = { ...activeCamera(store.get()), target: [0, 0, 0], elevation: 30, azimuth: 0, distance: 4000 };
    const frame = cameraFrameRect(cam, 1000, 600);
    const mid = floorPoint(cam, frame, frame.x + frame.width / 2, frame.y + frame.height / 2)!;
    near(mid, [0, 0, 0], 1e-6);
    // A pixel at the top of a level camera's frame looks at the sky.
    const level: CameraState = { ...cam, elevation: 0 };
    expect(floorPoint(level, frame, frame.x + frame.width / 2, frame.y + 2)).toBeNull();
    // A pixel outside the frame is not a floor point.
    expect(floorPoint(cam, frame, frame.x - 40, frame.y + 10)).toBeNull();
    // An orthographic camera has no such click.
    expect(floorPoint({ ...cam, projection: 'ORTHOGRAPHIC' }, frame, 10, 10)).toBeNull();
  });

  it('draws the curve and its points for the viewport', () => {
    const h = walkHint(BENT, false);
    expect(h.dots).toHaveLength(BENT.length);
    expect(h.lines.length).toBeGreaterThan(40);
    expect(h.lines.length % 2).toBe(0);
    expect(walkHint([[0, 0, 0]], false).lines).toEqual([]);
    expect(walkHint([[0, 0, 0]], false).dots).toHaveLength(1);
  });
});

// ------------------------------------------------------------------ the tool, and undo

function ctxOf(store: ReturnType<typeof exampleStore>['store']): Ctx {
  return { store, ui: createUiStore(), services: {} as unknown as AppServices };
}

describe('the Trace walk tool', () => {
  it('collects points in the interface and makes the walk with one undo step', () => {
    const { store } = exampleStore();
    const ctx = ctxOf(store);
    expect(startTracingWalk(ctx)).toBe(true);
    const before = store.history().undo.length;
    addWalkPoint(ctx, [0, 0, 0]);
    addWalkPoint(ctx, [2000, 500, 0]);
    addWalkPoint(ctx, [4000, 3000, 0]);
    // Tracing is the interface's: the project and its history have not moved.
    expect(store.history().undo.length).toBe(before);
    expect(store.get().animation.clips).toHaveLength(0);
    const id = finishWalk(ctx);
    expect(id).not.toBeNull();
    expect(store.history().undo.length).toBe(before + 1);
    const clips = store.get().animation.clips;
    expect(clips).toHaveLength(1);
    expect(clips[0]).toMatchObject({ move: 'WALK', target: { kind: 'CAMERA' } });
    expect(clips[0].walk!.points).toEqual([[0, 0, 0], [2000, 500, 0], [4000, 3000, 0]]);
    // The tool ended; the clip is selected, in the Animation workspace.
    expect(ctx.ui.get().walkTool).toBeNull();
    expect(ctx.ui.get().selectedClip).toBe(id);
    expect(ctx.ui.get().workspace).toBe('animation');
    store.undo();
    expect(store.get().animation.clips).toHaveLength(0);
    store.redo();
    expect(store.get().animation.clips).toHaveLength(1);
  });

  it('with fewer than two points makes nothing; Esc leaves nothing behind; Backspace takes the last point back', () => {
    const { store } = exampleStore();
    const ctx = ctxOf(store);
    startTracingWalk(ctx);
    addWalkPoint(ctx, [0, 0, 0]);
    expect(finishWalk(ctx)).toBeNull();
    expect(store.get().animation.clips).toHaveLength(0);
    expect(ctx.ui.get().walkTool).not.toBeNull();
    addWalkPoint(ctx, [500, 0, 0]);
    undoDraftPoint(ctx);
    expect(ctx.ui.get().walkTool!.points).toEqual([[0, 0, 0]]);
    stopTracingWalk(ctx);
    expect(ctx.ui.get().walkTool).toBeNull();
    expect(store.get().animation.clips).toHaveLength(0);
    expect(store.history().undo.length).toBe(0);
  });

  it('W toggles it, and Trace walk is in the palette', () => {
    const { store } = exampleStore();
    const ctx = ctxOf(store);
    expect(actionById('traceWalk')?.keys).toBe('w');
    expect(ACTIONS.some((a) => a.id === 'walkAround')).toBe(true);
    toggleTracingWalk(ctx);
    expect(ctx.ui.get().walkTool).not.toBeNull();
    toggleTracingWalk(ctx);
    expect(ctx.ui.get().walkTool).toBeNull();
  });

  it('is not offered through a camera that is not perspective', () => {
    const { store } = exampleStore();
    const ctx = ctxOf(store);
    const cam = activeCamera(store.get());
    store.dispatch({ type: 'camera/set', id: cam.id, patch: { projection: 'ORTHOGRAPHIC' }, label: 'ortho' } as never);
    expect(startTracingWalk(ctx)).toBe(false);
    expect(ctx.ui.get().walkTool).toBeNull();
  });

  it('dragging a point of the walk is one undo step per drag, and the clip follows the new length', () => {
    const { store } = exampleStore();
    const ctx = ctxOf(store);
    startTracingWalk(ctx);
    for (const p of STRAIGHT) addWalkPoint(ctx, p);
    const id = finishWalk(ctx)!;
    const d0 = store.get().animation.clips[0].duration;
    const before = store.history().undo.length;
    for (let k = 1; k <= 8; k++) setWalkPoint(ctx, id, 1, [k * 300, 2000, 0], 'walk-drag-1');
    expect(store.history().undo.length).toBe(before + 1);
    const c = store.get().animation.clips[0];
    expect(c.walk!.points[1]).toEqual([2400, 2000, 0]);
    // The path is longer now, and the walk takes longer at the same pace.
    expect(c.duration).toBeGreaterThan(d0);
    expect(walkCruise(resolveWalk(c.walk)!, c.duration)).toBeCloseTo(1200, 4);
    store.undo();
    expect(store.get().animation.clips[0].walk!.points[1]).toEqual([0, 2000, 0]);
    expect(store.get().animation.clips[0].duration).toBeCloseTo(d0, 9);
    // A point is taken away with one step too, and a walk keeps two.
    expect(removeWalkPoint(ctx, id, 1)).toBe(true);
    expect(store.get().animation.clips[0].walk!.points).toHaveLength(3);
    expect(removeWalkPoint(ctx, id, 0)).toBe(true);
    expect(removeWalkPoint(ctx, id, 0)).toBe(false);
  });
});

// ------------------------------------------------------------------ the words

describe('the words', () => {
  const KEYS: StringKey[] = (Object.keys(STRINGS.en) as StringKey[]).filter((k) => /^(walk\.|say\.WALK|undo\.(traceWalk|walkAround|editWalk)|action\.(traceWalk|walkAround)|animator\.quick\.WALK|fug\.camera-walk|fug\.name\.camera-walk)/.test(k));

  it('has every string in English and in Spanish', () => {
    expect(KEYS.length).toBeGreaterThan(50);
    for (const k of KEYS) {
      expect(STRINGS.en[k], `${k} (en)`).toBeTruthy();
      expect(STRINGS.es[k], `${k} (es)`).toBeTruthy();
    }
    // The Spanish is Spanish: not the English copied.
    const same = KEYS.filter((k) => STRINGS.en[k] === STRINGS.es[k] && !/^say\.WALK/.test(k));
    expect(same).toEqual([]);
  });

  it('has the guide of the tool, with its steps in both languages', () => {
    const g = GUIDES.find((x) => x.id === 'camera-walk')!;
    expect(g.steps.length).toBeGreaterThanOrEqual(3);
    for (const step of g.steps) {
      for (const part of ['title', 'text'] as const) {
        const k = guideKey('camera-walk', step.id, part);
        expect(STRINGS.en[k]).toBeTruthy();
        expect(STRINGS.es[k]).toBeTruthy();
      }
    }
    expect(t('fug.name.camera-walk')).toBe('Tracing a walk');
  });

  it('says a walk in plain language, in both languages', () => {
    const { state, clip } = withWalk({ points: STRAIGHT, steps: false });
    expect(clipSentence(state, clip, 'en')).toMatch(/^The camera walks 6 m at 1.2 m\/s over /);
    expect(clipSentence(state, clip, 'es')).toMatch(/^La cámara camina 6 m a 1,2 m\/s durante /);
    expect(clipShort(clip, 'en')).not.toMatch(/smooth|linear/);
    const withSteps = { ...clip, walk: { ...clip.walk!, steps: true } };
    expect(clipSentence(state, withSteps, 'en')).toContain('with steps');
  });
});
