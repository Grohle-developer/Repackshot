// The camera walk (phase N3, SPEC §3.7 "Walk"): the camera walks a path at eye height. The path is a centripetal
// Catmull-Rom curve through the points the person clicked on the floor, travelled at constant speed by arc length with a
// soft start and stop; the gaze is forward, towards a target or by the path's points; optionally the walk simulates the
// steps of a person (cadence, vertical and lateral sway, a slight nod) tied to the distance travelled and off at rest.
//
// Everything here is a pure function of the clip's parameters and of time: the same `phase` always gives the same
// camera. The clip (`MotionClip.walk`, core/animation.ts) carries the parameters; `evaluate` calls `walkFrame`.
//
// Units: millimetres, seconds, degrees; Z up, the floor is where the points are (their own z, 0 for a floor click).

import { fitDistance, orbitFromPosition, type CameraState } from './camera';
import { add, clamp, dot, cross, length, normalize, scale, sub, type Vec3 } from './math';

// ---------------------------------------------------------------------------------------------------- parameters

export type WalkGaze = 'FORWARD' | 'TARGET' | 'POINTS';

/** What a walk looks at with the gaze `TARGET`: a part, a group or the model (its centre), or a point. */
export type WalkTarget = { kind: 'NODE'; id: string } | { kind: 'POINT'; point: Vec3 };

/** The parameters of a WALK clip, as saved. Everything but the points is optional; `resolveWalk` fills the defaults. */
export interface WalkParams {
  /** The path's control points on the floor, millimetres. */
  points: Vec3[];
  /** The path comes back to its first point and is smooth there (walk around the selection). */
  closed?: boolean;
  /** Eye height above the floor under each point, mm. */
  eyeMm?: number;
  gaze?: WalkGaze;
  /** `TARGET`: what it looks at. */
  target?: WalkTarget;
  /** `FORWARD`: how far ahead along the path the camera looks (a longer look turns more smoothly), mm. */
  lookAheadMm?: number;
  /** Simulate steps. */
  steps?: boolean;
  /** Steps per second at the cruising speed. */
  cadence?: number;
  /** Vertical sway (peak), mm. */
  bobMm?: number;
  /** Lateral sway (peak), mm. */
  swayMm?: number;
  /** The nod of the head at each step, degrees. */
  tiltDeg?: number;
  /** Seconds to get up to speed and to stop. */
  easeS?: number;
  /** The share of the curve that is walked, 0..1 (the walk stops there, the sway off with it). */
  stopAt?: number;
}

export interface ResolvedWalk {
  points: Vec3[];
  closed: boolean;
  eyeMm: number;
  gaze: WalkGaze;
  target: WalkTarget | null;
  lookAheadMm: number;
  steps: boolean;
  cadence: number;
  bobMm: number;
  swayMm: number;
  tiltDeg: number;
  easeS: number;
  stopAt: number;
}

/** 1.5 m standing, 1.1 m seated (K3's presets), and the limits of a free height. */
export const WALK_EYE_STANDING_MM = 1500;
export const WALK_EYE_SEATED_MM = 1100;
export const WALK_EYE_MIN_MM = 300;
export const WALK_EYE_MAX_MM = 3000;
/** Walking pace, mm/s (SPEC §3.7: 1.2 m/s). */
export const WALK_SPEED_MM_S = 1200;
/**
 * The steps of a person (SPEC §3.7): 1.8 steps per second, 2.5 cm of vertical sway, 1 cm of lateral sway, 0.5 degrees
 * of nod. ◆ Photographic proposals (a person's real gait varies); one constant each.
 */
export const WALK_CADENCE = 1.8;
export const WALK_BOB_MM = 25;
export const WALK_SWAY_MM = 10;
export const WALK_TILT_DEG = 0.5;
/**
 * The soft start and stop, seconds. Shorter than a step at the default cadence (1 / 1.8 = 0.56 s), so the sway is off
 * within one step of stopping (the acceptance of N3).
 */
export const WALK_EASE_S = 0.5;
/** How far ahead a forward gaze looks, mm. */
export const WALK_LOOK_AHEAD_MM = 1500;
/** How far the camera's target is from its eye when the gaze has no target of its own, mm. */
export const WALK_LOOK_DISTANCE_MM = 2000;
/** The most points a walk keeps. */
export const WALK_MAX_POINTS = 64;
/** Points closer than this (mm) are one. */
export const WALK_MIN_GAP_MM = 1;

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const num = (v: unknown, fallback: number, lo: number, hi: number): number => (finite(v) ? clamp(v, lo, hi) : fallback);

/** A point list from anything: finite triples only, the repeats and the points on top of each other removed. */
export function cleanPoints(raw: unknown, closed = false): Vec3[] {
  const out: Vec3[] = [];
  if (!Array.isArray(raw)) return out;
  for (const p of raw) {
    if (!Array.isArray(p) || p.length < 3 || !p.slice(0, 3).every(finite)) continue;
    const q: Vec3 = [p[0], p[1], p[2]];
    if (out.length > 0 && length(sub(q, out[out.length - 1])) < WALK_MIN_GAP_MM) continue;
    out.push(q);
    if (out.length >= WALK_MAX_POINTS) break;
  }
  // A closed path's last point is not its first one again.
  while (closed && out.length > 1 && length(sub(out[out.length - 1], out[0])) < WALK_MIN_GAP_MM) out.pop();
  return out;
}

function cleanTarget(raw: unknown): WalkTarget | null {
  const t = raw as { kind?: unknown; id?: unknown; point?: unknown } | null | undefined;
  if (t && t.kind === 'NODE' && typeof t.id === 'string') return { kind: 'NODE', id: t.id };
  if (t && t.kind === 'POINT' && Array.isArray(t.point) && t.point.length >= 3 && t.point.slice(0, 3).every(finite)) return { kind: 'POINT', point: [t.point[0], t.point[1], t.point[2]] };
  return null;
}

/** A walk's parameters with every default filled and every number within its limits; null without two points. */
export function resolveWalk(raw: WalkParams | null | undefined): ResolvedWalk | null {
  if (!raw) return null;
  const closed = raw.closed === true;
  const points = cleanPoints(raw.points, closed);
  if (points.length < 2) return null;
  const gaze: WalkGaze = raw.gaze === 'TARGET' || raw.gaze === 'POINTS' ? raw.gaze : 'FORWARD';
  return {
    points,
    closed: closed && points.length >= 3,
    eyeMm: num(raw.eyeMm, WALK_EYE_STANDING_MM, WALK_EYE_MIN_MM, WALK_EYE_MAX_MM),
    gaze,
    target: cleanTarget(raw.target),
    lookAheadMm: num(raw.lookAheadMm, WALK_LOOK_AHEAD_MM, 100, 20000),
    steps: raw.steps === true,
    cadence: num(raw.cadence, WALK_CADENCE, 0.5, 4),
    bobMm: num(raw.bobMm, WALK_BOB_MM, 0, 100),
    swayMm: num(raw.swayMm, WALK_SWAY_MM, 0, 100),
    tiltDeg: num(raw.tiltDeg, WALK_TILT_DEG, 0, 5),
    easeS: num(raw.easeS, WALK_EASE_S, 0, 5),
    stopAt: num(raw.stopAt, 1, 0.01, 1),
  };
}

// ---------------------------------------------------------------------------------------------------- the curve

/**
 * One segment of a Catmull-Rom curve, from `p1` (u = 0) to `p2` (u = 1), by the Barry-Goldman pyramid. `alpha` is the
 * parametrisation: 0.5 centripetal (the walk's), 0 uniform, 1 chordal. Centripetal is the one that has no cusps and no
 * self-intersections inside a segment (Yuksel, Schaefer, Keyser, "Parameterization and applications of Catmull-Rom
 * curves", 2011), whatever the spacing of the points. The points must not coincide (`cleanPoints`).
 */
export function catmullRomSegment(p0: readonly number[], p1: readonly number[], p2: readonly number[], p3: readonly number[], u: number, alpha = 0.5): Vec3 {
  const knot = (a: readonly number[], b: readonly number[], t: number): number => t + Math.pow(Math.max(Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]), 1e-9), alpha);
  const t0 = 0;
  const t1 = knot(p0, p1, t0);
  const t2 = knot(p1, p2, t1);
  const t3 = knot(p2, p3, t2);
  const t = t1 + (t2 - t1) * u;
  const mix = (a: readonly number[], b: readonly number[], ta: number, tb: number): Vec3 => {
    const d = tb - ta;
    const w = d > 0 ? (t - ta) / d : 0;
    return [a[0] * (1 - w) + b[0] * w, a[1] * (1 - w) + b[1] * w, a[2] * (1 - w) + b[2] * w];
  };
  const a1 = mix(p0, p1, t0, t1);
  const a2 = mix(p1, p2, t1, t2);
  const a3 = mix(p2, p3, t2, t3);
  const b1 = mix(a1, a2, t0, t2);
  const b2 = mix(a2, a3, t1, t3);
  return mix(b1, b2, t1, t2);
}

/** The four control points of segment `i` of a path: its neighbours, or a reflection past an open path's ends. */
export function segmentControls(points: readonly Vec3[], closed: boolean, i: number): [Vec3, Vec3, Vec3, Vec3] {
  const n = points.length;
  if (closed) return [points[(i + n - 1) % n], points[i % n], points[(i + 1) % n], points[(i + 2) % n]];
  const p0 = i > 0 ? points[i - 1] : sub(scale(points[0], 2), points[1]);
  const p3 = i + 2 < n ? points[i + 2] : sub(scale(points[n - 1], 2), points[n - 2]);
  return [p0, points[i], points[i + 1], p3];
}

/** How many segments a path has. */
export const segmentCount = (points: readonly unknown[], closed: boolean): number => (closed ? points.length : Math.max(0, points.length - 1));

/** The samples of a segment's curve in a path's table. */
const SAMPLES_PER_SEGMENT = 64;

export interface WalkPath {
  closed: boolean;
  points: Vec3[];
  /** The curve as a polyline, `SAMPLES_PER_SEGMENT` steps a segment. */
  samples: Vec3[];
  /** The distance along the curve of each sample, mm. */
  cum: number[];
  /** The whole curve, mm. */
  length: number;
  /** The distance along the curve of each control point (a closed path has its first point again at the end). */
  knots: number[];
}

const PATHS = new Map<string, WalkPath>();

/** The path of a walk's points as a table to walk along by arc length (cached: a clip is asked every frame). */
export function walkPath(points: readonly Vec3[], closed: boolean): WalkPath {
  const key = `${closed ? 1 : 0}|${points.map((p) => `${p[0]},${p[1]},${p[2]}`).join(';')}`;
  const hit = PATHS.get(key);
  if (hit) return hit;
  const segs = segmentCount(points, closed);
  const samples: Vec3[] = [];
  const knots: number[] = [0];
  const cum: number[] = [0];
  for (let i = 0; i < segs; i++) {
    const [p0, p1, p2, p3] = segmentControls(points, closed, i);
    for (let k = 0; k < SAMPLES_PER_SEGMENT; k++) {
      const p = k === 0 ? ([p1[0], p1[1], p1[2]] as Vec3) : catmullRomSegment(p0, p1, p2, p3, k / SAMPLES_PER_SEGMENT);
      if (samples.length > 0) cum.push(cum[cum.length - 1] + length(sub(p, samples[samples.length - 1])));
      samples.push(p);
    }
    const end: Vec3 = [p2[0], p2[1], p2[2]];
    cum.push(cum[cum.length - 1] + length(sub(end, samples[samples.length - 1])));
    samples.push(end);
    knots.push(cum[cum.length - 1]);
    // The next segment starts on this one's last sample: do not repeat it.
    if (i < segs - 1) {
      samples.pop();
      cum.pop();
    }
  }
  const path: WalkPath = { closed, points: points.map((p) => [...p] as Vec3), samples, cum, length: cum[cum.length - 1] ?? 0, knots };
  if (PATHS.size > 64) PATHS.clear();
  PATHS.set(key, path);
  return path;
}

/** The index `i` such that `cum[i] <= s < cum[i + 1]` (clamped to the table). */
function bracket(cum: readonly number[], s: number): number {
  let lo = 0;
  let hi = cum.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (cum[mid] <= s) lo = mid;
    else hi = mid;
  }
  return lo;
}

/** The point at distance `s` along the curve (clamped to its ends), and the unit tangent there. */
export function pathAt(path: WalkPath, s: number): { point: Vec3; tangent: Vec3 } {
  const n = path.samples.length;
  if (n < 2 || path.length <= 0) return { point: [...(path.samples[0] ?? [0, 0, 0])] as Vec3, tangent: [0, 1, 0] };
  const d = clamp(s, 0, path.length);
  const i = Math.min(bracket(path.cum, d), n - 2);
  const a = path.samples[i];
  const b = path.samples[i + 1];
  const span = path.cum[i + 1] - path.cum[i];
  const w = span > 0 ? (d - path.cum[i]) / span : 0;
  return { point: [a[0] + (b[0] - a[0]) * w, a[1] + (b[1] - a[1]) * w, a[2] + (b[2] - a[2]) * w], tangent: normalize(sub(b, a)) };
}

// ---------------------------------------------------------------------------------------------------- the speed

/**
 * The distance walked `tau` seconds into a walk of `duration` seconds over `total` millimetres, with a soft start and
 * stop of `ease` seconds each: the speed rises as a half cosine to its cruising value, holds it, and falls the same way.
 * Also the speed then, and the cruising one (mm/s). The curve is covered exactly by the end.
 */
export function walkProfile(tau: number, duration: number, ease: number, total: number): { distance: number; speed: number; cruise: number } {
  const D = Math.max(duration, 1e-6);
  const r = clamp(ease, 0, D / 2);
  const cruise = total / (D - r);
  if (tau <= 0) return { distance: 0, speed: 0, cruise };
  if (tau >= D) return { distance: total, speed: 0, cruise };
  if (r < 1e-9) return { distance: total * (tau / D), speed: cruise, cruise };
  const ramp = (x: number): { s: number; v: number } => ({ s: cruise * (x / 2 - (r / (2 * Math.PI)) * Math.sin((Math.PI * x) / r)), v: (cruise * (1 - Math.cos((Math.PI * x) / r))) / 2 });
  if (tau < r) {
    const q = ramp(tau);
    return { distance: q.s, speed: q.v, cruise };
  }
  if (tau <= D - r) return { distance: cruise * (r / 2 + (tau - r)), speed: cruise, cruise };
  const q = ramp(D - tau);
  return { distance: total - q.s, speed: q.v, cruise };
}

/** The curve's length that is walked: `stopAt` of it. */
export function walkedLength(walk: ResolvedWalk): number {
  return walkPath(walk.points, walk.closed).length * walk.stopAt;
}

/**
 * The seconds a walk of this length takes at `speedMmS` with a soft start and stop of `ease` seconds each. A walk too
 * short to reach its speed in that time (the soft start and stop are shortened to what it can) still has the speed asked
 * for: the clip's duration is the walk's own, `walkProfile` clamps the ease to half of it.
 */
export function walkDurationFor(lengthMm: number, speedMmS: number, ease: number = WALK_EASE_S): number {
  const v = speedMmS > 0 ? speedMmS : WALK_SPEED_MM_S;
  const travel = Math.max(lengthMm, 0) / v;
  return Math.max(0.05, travel + Math.min(Math.max(ease, 0), travel));
}

/** The cruising speed of a walk of `duration` seconds, mm/s (what its speed field shows). */
export function walkCruise(walk: ResolvedWalk, duration: number): number {
  const D = Math.max(duration, 1e-6);
  return walkedLength(walk) / (D - clamp(walk.easeS, 0, D / 2));
}

// ---------------------------------------------------------------------------------------------------- the camera

/** Where the camera is at an instant of a walk. */
export interface WalkFrame {
  /** The eye, with the sway. */
  eye: Vec3;
  /** What it looks at (a point on its axis; the target's own point for a target gaze). */
  look: Vec3;
  /** Distance walked along the curve, mm. */
  distance: number;
  /** The speed now, mm/s. */
  speed: number;
  /** How much of the sway shows: the speed over the cruising speed, 0 at rest. */
  sway: number;
  /** The eye without sway, on the curve at eye height. */
  base: Vec3;
}

const smooth = (x: number): number => (x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x));

/** The horizontal direction of a vector, or null when it points (almost) straight up or down. */
function level(v: readonly number[]): Vec3 | null {
  const l = Math.hypot(v[0], v[1]);
  return l > 1e-6 ? [v[0] / l, v[1] / l, 0] : null;
}

/**
 * The camera of a walk at `phase` (0..1 along the clip, before any curve: the walk has its own speed profile) of a clip
 * of `duration` seconds. `targetCentre` is the point a `TARGET` gaze looks at (the clip's target resolved by the
 * caller); without one that gaze looks forward.
 */
export function walkFrame(walk: ResolvedWalk, duration: number, phase: number, targetCentre: Vec3 | null): WalkFrame {
  const path = walkPath(walk.points, walk.closed);
  const total = path.length * walk.stopAt;
  const prof = walkProfile(clamp(phase, 0, 1) * duration, duration, walk.easeS, total);
  const s = prof.distance;
  const { point, tangent } = pathAt(path, s);
  const base: Vec3 = [point[0], point[1], point[2] + walk.eyeMm];
  const heading = level(tangent) ?? [0, 1, 0];

  // The steps: tied to the distance, the amplitude to the speed, so it is off at rest and fades with the stop.
  let eye: Vec3 = [base[0], base[1], base[2]];
  let shift: Vec3 = [0, 0, 0];
  let nod = 0;
  const sway = prof.cruise > 0 ? clamp(prof.speed / prof.cruise, 0, 1) : 0;
  if (walk.steps && sway > 0) {
    const stride = prof.cruise / walk.cadence;
    const n = s / stride;
    const right: Vec3 = [heading[1], -heading[0], 0];
    shift = add(scale([0, 0, 1], walk.bobMm * sway * Math.sin(2 * Math.PI * n)), scale(right, walk.swayMm * sway * Math.sin(Math.PI * n)));
    nod = walk.tiltDeg * sway * Math.cos(2 * Math.PI * n);
    eye = add(eye, shift);
  }

  // The gaze.
  let look: Vec3;
  if (walk.gaze === 'TARGET' && targetCentre) {
    look = [targetCentre[0], targetCentre[1], targetCentre[2]];
  } else if (walk.gaze === 'POINTS') {
    look = pointsGaze(walk, path, s, base, tangent, heading);
    look = add(look, shift);
  } else {
    look = add(base, scale(forwardHeading(walk, path, s, base, heading), WALK_LOOK_DISTANCE_MM));
    look = add(look, shift);
  }
  if (nod !== 0) {
    // The nod pitches the view about the eye: up is positive.
    const o = orbitFromPosition(eye, look);
    if (o.distance > 0) look = sub(eye, polarOffset(o.azimuth, o.elevation - nod, o.distance));
  }
  return { eye, look, distance: s, speed: prof.speed, sway, base };
}

/** The offset of the camera from its target for an azimuth, an elevation and a distance (core/light-math.ts `polar`). */
function polarOffset(az: number, el: number, dist: number): Vec3 {
  const a = (az * Math.PI) / 180;
  const e = (el * Math.PI) / 180;
  return [dist * Math.cos(e) * Math.sin(a), dist * Math.cos(e) * -Math.cos(a), dist * Math.sin(e)];
}

/** The unit horizontal direction a forward gaze looks along: towards the curve a little way ahead. */
function forwardHeading(walk: ResolvedWalk, path: WalkPath, s: number, base: Vec3, heading: Vec3): Vec3 {
  const ahead = aheadPoint(path, s, walk.lookAheadMm);
  return level(sub(ahead, [base[0], base[1], base[2] - walk.eyeMm])) ?? heading;
}

/** The point `d` mm ahead on the curve: past an open path's end it goes on straight; a closed path goes round. */
function aheadPoint(path: WalkPath, s: number, d: number): Vec3 {
  const target = s + d;
  if (path.closed) return pathAt(path, path.length > 0 ? target % path.length : 0).point;
  if (target <= path.length) return pathAt(path, target).point;
  const end = pathAt(path, path.length);
  return add(end.point, scale(end.tangent, target - path.length));
}

/**
 * Gaze by points: the camera looks at the control point it is heading for, and as it nears it the aim glides to the
 * next one (a smooth turn instead of a snap at each corner); past the last point it looks on along the path's end.
 */
function pointsGaze(walk: ResolvedWalk, path: WalkPath, s: number, base: Vec3, tangent: Vec3, heading: Vec3): Vec3 {
  const pts = walk.closed ? [...path.points, path.points[0]] : path.points;
  let j = 0;
  while (j < path.knots.length && path.knots[j] <= s + 1e-6) j++;
  const end = pathAt(path, path.length);
  const beyond = (p: Vec3): Vec3 => add(p, scale(end.tangent, 1000));
  const aimOf = (k: number): Vec3 => (k < pts.length ? pts[k] : beyond(pts[pts.length - 1]));
  let aim: Vec3;
  if (j >= pts.length) aim = beyond(pts[pts.length - 1]);
  else {
    const prev = j > 0 ? path.knots[j - 1] : 0;
    const remaining = path.knots[j] - s;
    const blend = Math.min(WALK_LOOK_AHEAD_MM, 0.5 * (path.knots[j] - prev));
    const here = aimOf(j);
    aim = remaining < blend && blend > 0 ? (() => {
      const next = aimOf(j + 1);
      const w = smooth(1 - remaining / blend);
      return [here[0] + (next[0] - here[0]) * w, here[1] + (next[1] - here[1]) * w, here[2] + (next[2] - here[2]) * w] as Vec3;
    })() : here;
  }
  const dir = level([aim[0] - base[0], aim[1] - base[1], 0]) ?? level(tangent) ?? heading;
  return add(base, scale(dir, WALK_LOOK_DISTANCE_MM));
}

/** The angle, degrees, between the camera's axis at `frame` and the direction to `point`. */
export function aimError(frame: Pick<WalkFrame, 'eye' | 'look'>, point: Vec3): number {
  const a = normalize(sub(frame.look, frame.eye));
  const b = normalize(sub(point, frame.eye));
  return (Math.acos(clamp(dot(a, b), -1, 1)) * 180) / Math.PI;
}

/** The camera pose fields (orbit form: target, azimuth, elevation, distance) for an eye looking at a point. */
export function orbitOf(eye: Vec3, look: Vec3): { target: Vec3; azimuth: number; elevation: number; distance: number } {
  const o = orbitFromPosition(eye, look);
  return { target: look, azimuth: o.azimuth, elevation: clamp(o.elevation, -89.9, 89.9), distance: o.distance };
}

// ---------------------------------------------------------------------------------------------------- edits

/**
 * A walk edited: the patch laid over the walk (the points cleaned), and the clip's duration so that its cruising speed
 * stays what it was when the curve changed length (a longer path takes longer). Returns the walk to store and the new
 * duration.
 */
export function editWalk(walk: WalkParams, duration: number, patch: Partial<WalkParams>): { walk: WalkParams; duration: number } {
  const before = resolveWalk(walk);
  const next: WalkParams = { ...walk, ...patch };
  if (patch.points || patch.closed !== undefined) next.points = cleanPoints(next.points, next.closed === true);
  const after = resolveWalk(next);
  if (!before || !after) return { walk: next, duration };
  const speed = walkCruise(before, duration);
  const changed = walkedLength(before) !== walkedLength(after) || before.easeS !== after.easeS;
  return { walk: next, duration: changed && speed > 0 ? walkDurationFor(walkedLength(after), speed, after.easeS) : duration };
}

/** A floor point inserted in a path, or appended; a closed path closes again with its first point. */
export function withPoint(points: readonly Vec3[], p: Vec3, at: number = points.length): Vec3[] {
  const out = points.map((q) => [...q] as Vec3);
  out.splice(clamp(at, 0, out.length), 0, [p[0], p[1], p[2]]);
  return out;
}

// ---------------------------------------------------------------------------------------------------- around a selection

export interface AroundParams {
  /** The centre to walk around, mm. */
  centre: Vec3;
  /** The radius of the sphere that holds what is walked around, mm. */
  boundsRadius: number;
  focalMm: number;
  /** The frame's width over its height. */
  aspect: number;
  eyeMm: number;
  /** Where on the circle it starts, as the camera's azimuth (degrees, the orbit's own). */
  startAzimuth: number;
  /** The floor's height, mm. */
  floorZ?: number;
}

/** How many points make the circle. */
export const AROUND_POINTS = 8;

/**
 * The radius of the walk around a selection: the framing distance of the camera's lens to the bounds' sphere (the
 * distance "Frame" would take), brought down to the horizontal from the eye's height over the centre, and never closer
 * than 40 % of it (an eye right above the piece still circles it).
 */
export function aroundRadius(a: Pick<AroundParams, 'boundsRadius' | 'focalMm' | 'aspect' | 'eyeMm' | 'centre' | 'floorZ'>): number {
  const d = fitDistance(Math.max(a.boundsRadius, 1), a.focalMm, a.aspect);
  const dz = (a.floorZ ?? 0) + a.eyeMm - a.centre[2];
  return Math.sqrt(Math.max(d * d - dz * dz, (0.4 * d) ** 2));
}

/** The closed circle of floor points around a centre, starting under `startAzimuth` and going the way the orbit turns. */
export function aroundPath(a: AroundParams): { points: Vec3[]; radius: number } {
  const radius = aroundRadius(a);
  const z = a.floorZ ?? 0;
  const points: Vec3[] = [];
  for (let k = 0; k < AROUND_POINTS; k++) {
    const az = ((a.startAzimuth + (360 * k) / AROUND_POINTS) * Math.PI) / 180;
    points.push([a.centre[0] + radius * Math.sin(az), a.centre[1] - radius * Math.cos(az), z]);
  }
  return { points, radius };
}

// ---------------------------------------------------------------------------------------------------- the viewport

/** The image's frame in the viewport, CSS pixels (core/camera.ts `cameraFrameRect`). */
export interface FrameRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface ViewBasis {
  eye: Vec3;
  forward: Vec3;
  right: Vec3;
  up: Vec3;
  focalMm: number;
  /** Half the sensor's width and height covered by the frame, mm. */
  halfW: number;
  halfH: number;
  shiftX: number;
  shiftY: number;
}

function viewBasis(cam: CameraState, frame: FrameRect): ViewBasis | null {
  if (cam.projection !== 'PERSPECTIVE' || !(frame.width > 0) || !(frame.height > 0)) return null;
  const el = clamp(cam.elevation, -89.9, 89.9);
  const az = (cam.azimuth * Math.PI) / 180;
  const e = (el * Math.PI) / 180;
  const eyeOff: Vec3 = [cam.distance * Math.cos(e) * Math.sin(az), cam.distance * Math.cos(e) * -Math.cos(az), cam.distance * Math.sin(e)];
  const eye = add(cam.target, eyeOff);
  const forward = normalize(scale(eyeOff, -1));
  const right = normalize(cross(forward, [0, 0, 1]));
  const up = cross(right, forward);
  const aspect = frame.width / frame.height;
  const halfW = aspect >= 1 ? 18 : 18 * aspect;
  const halfH = aspect >= 1 ? 18 / aspect : 18;
  return { eye, forward, right, up, focalMm: Math.max(cam.focalMm, 1), halfW, halfH, shiftX: cam.optics?.shiftXMm ?? 0, shiftY: cam.optics?.shiftYMm ?? 0 };
}

/**
 * The floor point under a pixel of the viewport (CSS pixels, the canvas's), by casting the camera's ray through it at
 * the plane z = `floorZ`. The camera is the one that is drawn (`renderedCamera`: straight verticals included). Null for a
 * camera that is not perspective, a pixel outside the frame, or a ray that does not come down to the floor.
 */
export function floorPoint(cam: CameraState, frame: FrameRect, px: number, py: number, floorZ = 0): Vec3 | null {
  const b = viewBasis(cam, frame);
  if (!b) return null;
  const nx = ((px - frame.x) / frame.width) * 2 - 1;
  const ny = 1 - ((py - frame.y) / frame.height) * 2;
  if (Math.abs(nx) > 1.0001 || Math.abs(ny) > 1.0001) return null;
  const u = b.shiftX + nx * b.halfW;
  const v = b.shiftY + ny * b.halfH;
  const dir = add(add(scale(b.forward, b.focalMm), scale(b.right, u)), scale(b.up, v));
  if (dir[2] >= -1e-9) return null;
  const k = (floorZ - b.eye[2]) / dir[2];
  if (!(k > 0)) return null;
  return [b.eye[0] + dir[0] * k, b.eye[1] + dir[1] * k, floorZ];
}

/**
 * The point where the camera's ray through a pixel meets the plane through `origin` with `normal` (K2: the wall an opening's
 * handle is dragged on). Null for a camera that is not perspective, a pixel outside the frame, a ray parallel to the plane or
 * a plane behind the camera.
 */
export function planePoint(cam: CameraState, frame: FrameRect, px: number, py: number, origin: Vec3, normal: Vec3): Vec3 | null {
  const b = viewBasis(cam, frame);
  if (!b) return null;
  const nx = ((px - frame.x) / frame.width) * 2 - 1;
  const ny = 1 - ((py - frame.y) / frame.height) * 2;
  if (Math.abs(nx) > 1.0001 || Math.abs(ny) > 1.0001) return null;
  const dir = add(add(scale(b.forward, b.focalMm), scale(b.right, b.shiftX + nx * b.halfW)), scale(b.up, b.shiftY + ny * b.halfH));
  const d = dot(dir, normal);
  if (Math.abs(d) < 1e-9) return null;
  const k = dot(sub(origin, b.eye), normal) / d;
  if (!(k > 0)) return null;
  return [b.eye[0] + dir[0] * k, b.eye[1] + dir[1] * k, b.eye[2] + dir[2] * k];
}

/** Where a world point is on the viewport (CSS pixels, the canvas's); null behind the camera or for a camera that is not perspective. */
export function screenOf(cam: CameraState, frame: FrameRect, p: Vec3): { x: number; y: number } | null {
  const b = viewBasis(cam, frame);
  if (!b) return null;
  const d = sub(p, b.eye);
  const z = dot(d, b.forward);
  if (!(z > 1e-6)) return null;
  const u = (b.focalMm * dot(d, b.right)) / z;
  const v = (b.focalMm * dot(d, b.up)) / z;
  const nx = (u - b.shiftX) / b.halfW;
  const ny = (v - b.shiftY) / b.halfH;
  return { x: frame.x + ((nx + 1) / 2) * frame.width, y: frame.y + ((1 - ny) / 2) * frame.height };
}

// ---------------------------------------------------------------------------------------------------- what the viewport draws

/**
 * The curve and its points for the viewport (the motion hint's lines and dots, model space): the curve as a polyline on
 * the floor, the control points as dots. An open path of fewer than two points is only dots.
 */
export function walkHint(points: readonly Vec3[], closed: boolean): { lines: Vec3[]; dots: Vec3[] } {
  const clean = cleanPoints(points, closed);
  const dots = clean.map((p) => [p[0], p[1], p[2]] as Vec3);
  if (clean.length < 2) return { lines: [], dots };
  const path = walkPath(clean, closed && clean.length >= 3);
  const lines: Vec3[] = [];
  const step = 4;
  for (let i = 0; i < path.samples.length - 1; i += step) lines.push(path.samples[i], path.samples[Math.min(i + step, path.samples.length - 1)]);
  return { lines, dots };
}
