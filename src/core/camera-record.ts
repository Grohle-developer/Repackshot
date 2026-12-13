// Recording a camera walk-through (phase N5, SPEC §3.7 "Record"): the person navigates the viewport (orbit, pan, dolly)
// while the recorder watches the active camera; when it stops, what it saw becomes a RECORD clip of the camera track:
// a few keyframes of the camera's orbit form (azimuth, elevation, distance, target, focal length) that play back what
// was done.
//
// Raw samples come when the camera changes, at the rate of the gesture, with gaps where it stood still. They are made
// uniform in time (a gap of more than a quarter of a second is a hold, not a drift), smoothed by a Gaussian of
// `RECORD_SMOOTH_S` seconds that keeps the ends where they were, and then thinned to keyframes spaced by what the camera
// travelled (the arc length of its eye and of its target along their paths, core/camera-walk.ts `walkPath`, plus the
// angle it turned through): a fast move gets many keys, a pause only the two around it. Playback is a monotone cubic
// (Fritsch and Carlson) through the keys, so the camera never overshoots a key it came to rest on.
//
// While it records the project is in a sandbox (core/store.ts): the navigation changes the view but leaves no history
// entries, and the camera is back where it began when the recording ends, so the clip it makes is the whole change and one
// undo takes it away. Pure but for the clock the recorder is given.

import { activeCamera, cameraPosition } from './camera';
import { walkPath } from './camera-walk';
import { clamp, type Vec3 } from './math';
import type { Store } from './store';

/** Samples a second the raw recording is made uniform at. */
export const RECORD_RATE_HZ = 30;
/**
 * The width of the Gaussian that smooths a recording, seconds (its standard deviation). ◆ A look choice: wide enough to take
 * the tremor of a hand on a mouse out of it, narrow enough to keep the turns of a deliberate move.
 */
export const RECORD_SMOOTH_S = 0.15;
/** The most keyframes a second of recording keeps when the camera moves all the time. */
export const RECORD_KEYS_PER_S = 6;
/** The longest a camera may go between two keys, seconds (a long pause is still keyed, so a clip stretched keeps its holds). */
export const RECORD_MAX_GAP_S = 0.5;
/** A gap between raw samples longer than this is the camera standing still, seconds. */
export const RECORD_HOLD_S = 0.25;
/** The shortest recording that is kept, seconds. */
export const RECORD_MIN_S = 0.2;
/** The most keys a recording holds (an hour of navigation would still be a few thousand). */
export const RECORD_MAX_KEYS = 600;

/** What the recorder sees of the camera at an instant. */
export interface RecordSample {
  /** Seconds since the recording began. */
  t: number;
  azimuth: number;
  elevation: number;
  distance: number;
  target: Vec3;
  focalMm: number;
}

/** A keyframe of a recording: the camera's orbit form `t` seconds into the clip. */
export type RecordKey = RecordSample;

/** What a RECORD clip carries. */
export interface CameraRecording {
  /** In time order, the first at 0; the last is where the recording ends. */
  keys: RecordKey[];
}

type Row = number[];

const CHANNELS = 7;
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

const rowOf = (s: RecordSample): Row => [s.azimuth, s.elevation, s.distance, s.target[0], s.target[1], s.target[2], s.focalMm];
const sampleOf = (t: number, r: Row): RecordSample => ({ t, azimuth: r[0], elevation: r[1], distance: r[2], target: [r[3], r[4], r[5]], focalMm: r[6] });

/** A saved recording brought to a usable one (keys in order, finite, the first at 0); a damaged one is null. */
export function sanitizeRecording(raw: unknown): CameraRecording | null {
  const keys = (raw as { keys?: unknown } | null | undefined)?.keys;
  if (!Array.isArray(keys)) return null;
  const out: RecordKey[] = [];
  for (const k of keys.slice(0, RECORD_MAX_KEYS)) {
    const key = k as Partial<RecordKey> | null;
    if (!key || !finite(key.t) || !finite(key.azimuth) || !finite(key.elevation) || !finite(key.distance) || !finite(key.focalMm)) continue;
    const target = key.target;
    if (!Array.isArray(target) || target.length !== 3 || !target.every(finite)) continue;
    if (out.length > 0 && key.t <= out[out.length - 1].t) continue;
    out.push({ t: Math.max(0, key.t), azimuth: key.azimuth, elevation: clamp(key.elevation, -89.9, 89.9), distance: Math.max(1e-3, key.distance), target: [target[0], target[1], target[2]], focalMm: Math.max(1, key.focalMm) });
  }
  if (out.length === 0) return null;
  out[0] = { ...out[0], t: 0 };
  return { keys: out };
}

/** Seconds a recording lasts (its last key). */
export function recordingDuration(rec: CameraRecording): number {
  return rec.keys[rec.keys.length - 1]?.t ?? 0;
}

// ------------------------------------------------------------------------------------------------ the raw samples

/** The raw samples in time order, finite, with the azimuth unwrapped so it never jumps by a turn. */
function cleaned(raw: readonly RecordSample[]): RecordSample[] {
  const out: RecordSample[] = [];
  for (const s of [...raw].sort((a, b) => a.t - b.t)) {
    if (!finite(s.t) || !finite(s.azimuth) || !finite(s.elevation) || !finite(s.distance) || !finite(s.focalMm) || !s.target.every(finite)) continue;
    if (out.length > 0 && s.t <= out[out.length - 1].t) continue;
    let azimuth = s.azimuth;
    if (out.length > 0) {
      const prev = out[out.length - 1].azimuth;
      azimuth = prev + ((((azimuth - prev) % 360) + 540) % 360) - 180;
    }
    out.push({ ...s, azimuth, target: [s.target[0], s.target[1], s.target[2]] });
  }
  return out;
}

/** The samples at every `1 / RECORD_RATE_HZ` second from the first to the last: linear between close samples, a hold across a gap. */
export function resampleUniform(raw: readonly RecordSample[]): Row[] {
  const s = cleaned(raw);
  if (s.length < 2) return [];
  const end = s[s.length - 1].t - s[0].t;
  const n = Math.max(2, Math.round(end * RECORD_RATE_HZ) + 1);
  const rows: Row[] = [];
  let i = 0;
  for (let k = 0; k < n; k++) {
    const t = s[0].t + Math.min(end, k / RECORD_RATE_HZ);
    while (i < s.length - 2 && s[i + 1].t <= t) i++;
    const a = s[i];
    const b = s[i + 1];
    const ra = rowOf(a);
    const gap = b.t - a.t;
    if (gap > RECORD_HOLD_S) {
      // Standing still: the camera stays where it was until the sample that says it moved (one step before it).
      rows.push(t >= b.t - 1 / RECORD_RATE_HZ ? rowOf(b) : ra);
      continue;
    }
    const w = clamp((t - a.t) / gap, 0, 1);
    const rb = rowOf(b);
    rows.push(ra.map((v, c) => v + (rb[c] - v) * w));
  }
  return rows;
}

/** The rows smoothed by a Gaussian of `sigmaS` seconds, the ends kept (the signal is reflected through its end points). */
export function smoothRows(rows: readonly Row[], sigmaS: number = RECORD_SMOOTH_S): Row[] {
  const n = rows.length;
  const sigma = sigmaS * RECORD_RATE_HZ;
  if (n < 3 || !(sigma > 0.25)) return rows.map((r) => [...r]);
  const radius = Math.min(n - 1, Math.ceil(sigma * 3));
  const kernel: number[] = [];
  let sum = 0;
  for (let j = -radius; j <= radius; j++) {
    const w = Math.exp(-(j * j) / (2 * sigma * sigma));
    kernel.push(w);
    sum += w;
  }
  const at = (c: number, i: number): number => {
    // An odd reflection about the end point keeps the end where it is and its slope.
    if (i < 0) return 2 * rows[0][c] - rows[Math.min(n - 1, -i)][c];
    if (i > n - 1) return 2 * rows[n - 1][c] - rows[Math.max(0, 2 * (n - 1) - i)][c];
    return rows[i][c];
  };
  return rows.map((_, i) => {
    const out: Row = [];
    for (let c = 0; c < CHANNELS; c++) {
      let acc = 0;
      for (let j = -radius; j <= radius; j++) acc += kernel[j + radius] * at(c, i + j);
      out.push(acc / sum);
    }
    return out;
  });
}

/**
 * How far the camera has gone by each row, a single number that grows with what it did: the length of the path its eye
 * and its target follow (by arc length, core/camera-walk.ts), and the angle it turned through at its distance.
 */
export function travelled(rows: readonly Row[]): number[] {
  const eyes: Vec3[] = rows.map((r) => cameraPosition({ azimuth: r[0], elevation: r[1], distance: r[2], target: [r[3], r[4], r[5]] }));
  const aims: Vec3[] = rows.map((r) => [r[3], r[4], r[5]]);
  const eye = walkPath(thinned(eyes), false);
  const aim = walkPath(thinned(aims), false);
  const out: number[] = [0];
  let turn = 0;
  for (let i = 1; i < rows.length; i++) {
    const a = rows[i - 1];
    const b = rows[i];
    turn += (((Math.abs(b[0] - a[0]) + Math.abs(b[1] - a[1])) * Math.PI) / 180) * Math.max(b[2], 1);
    out.push(eye.knots[Math.min(i, eye.knots.length - 1)] + aim.knots[Math.min(i, aim.knots.length - 1)] + turn);
  }
  return out;
}

/** The points as `walkPath` wants them: no two on the same spot (a pause would make a zero-length piece). */
function thinned(points: readonly Vec3[]): Vec3[] {
  return points.map((p, i) => (i > 0 && points[i - 1][0] === p[0] && points[i - 1][1] === p[1] && points[i - 1][2] === p[2] ? ([p[0] + 1e-6 * i, p[1], p[2]] as Vec3) : p));
}

/** The recording the raw samples make: uniform, smoothed and thinned by travel; null when it is too short to keep. */
export function buildRecording(raw: readonly RecordSample[]): CameraRecording | null {
  const uniform = resampleUniform(raw);
  if (uniform.length < 2) return null;
  const duration = (uniform.length - 1) / RECORD_RATE_HZ;
  if (duration < RECORD_MIN_S) return null;
  const rows = smoothRows(uniform);
  const m = travelled(rows);
  const total = m[m.length - 1];
  // A camera that did not move has nothing to play back.
  if (!(total > 1e-3)) return null;
  const wanted = clamp(Math.round(duration * RECORD_KEYS_PER_S), 2, RECORD_MAX_KEYS);
  const picked = new Set<number>([0, rows.length - 1]);
  if (total > 1e-6) {
    // One key each time the travel has gone another share of the whole.
    const step = total / (wanted - 1);
    let next = step;
    for (let i = 1; i < rows.length - 1; i++) {
      if (m[i] >= next) {
        picked.add(i);
        next = m[i] + step;
      }
    }
  }
  // A long stretch with nothing keyed (a pause) still gets keys, so that the camera holds there when the clip is stretched.
  const sorted = [...picked].sort((a, b) => a - b);
  const maxGap = Math.max(1, Math.round(RECORD_MAX_GAP_S * RECORD_RATE_HZ));
  for (let k = 0; k + 1 < sorted.length; k++) {
    for (let at = sorted[k] + maxGap; at < sorted[k + 1]; at += maxGap) picked.add(at);
  }
  const keys = [...picked]
    .sort((a, b) => a - b)
    .map((i) => {
      const s = sampleOf(Math.round((i / RECORD_RATE_HZ) * 1e4) / 1e4, rows[i].map((v) => Math.round(v * 1e4) / 1e4));
      return s;
    });
  return keys.length >= 2 ? { keys } : null;
}

// ---------------------------------------------------------------------------------------------------- playback

/** A monotone cubic Hermite through `(ts, vs)` at `x` (Fritsch and Carlson, 1980): flat where the data is, no overshoot. */
function monotone(ts: readonly number[], vs: readonly number[], x: number): number {
  const n = ts.length;
  if (n === 1 || x <= ts[0]) return vs[0];
  if (x >= ts[n - 1]) return vs[n - 1];
  let lo = 0;
  let hi = n - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (ts[mid] <= x) lo = mid;
    else hi = mid;
  }
  const slope = (i: number): number => (vs[i + 1] - vs[i]) / (ts[i + 1] - ts[i]);
  const tangent = (i: number): number => {
    if (i === 0) return slope(0);
    if (i === n - 1) return slope(n - 2);
    const a = slope(i - 1);
    const b = slope(i);
    return a * b <= 0 ? 0 : (2 * a * b) / (a + b);
  };
  const h = ts[lo + 1] - ts[lo];
  const u = (x - ts[lo]) / h;
  const u2 = u * u;
  const u3 = u2 * u;
  const secant = slope(lo);
  // Each end tangent is limited to three times the secant, as the method says, so the curve stays monotone in the piece.
  const cap = (m: number): number => (secant === 0 ? 0 : Math.sign(m) === Math.sign(secant) ? Math.min(Math.abs(m), 3 * Math.abs(secant)) * Math.sign(secant) : 0);
  const m0 = cap(tangent(lo));
  const m1 = cap(tangent(lo + 1));
  return (2 * u3 - 3 * u2 + 1) * vs[lo] + (u3 - 2 * u2 + u) * h * m0 + (-2 * u3 + 3 * u2) * vs[lo + 1] + (u3 - u2) * h * m1;
}

/** The camera `seconds` into a recording (held at its ends). */
export function recordingAt(rec: CameraRecording, seconds: number): Omit<RecordSample, 't'> {
  const ts = rec.keys.map((k) => k.t);
  const col = (f: (k: RecordKey) => number): number => monotone(ts, rec.keys.map(f), seconds);
  return {
    azimuth: col((k) => k.azimuth),
    elevation: clamp(col((k) => k.elevation), -89.9, 89.9),
    distance: Math.max(1e-3, col((k) => k.distance)),
    target: [col((k) => k.target[0]), col((k) => k.target[1]), col((k) => k.target[2])],
    focalMm: Math.max(1, col((k) => k.focalMm)),
  };
}

// ---------------------------------------------------------------------------------------------------- the recorder

/** The clip a recording makes, at `start`, on the camera track. */
export function recordClip(rec: CameraRecording, start: number): {
  target: { kind: 'CAMERA' };
  move: 'RECORD';
  shot: null;
  start: number;
  duration: number;
  amount: number;
  easing: 'LINEAR';
  record: CameraRecording;
} {
  return { target: { kind: 'CAMERA' }, move: 'RECORD', shot: null, start, duration: Math.max(0.05, recordingDuration(rec)), amount: 0, easing: 'LINEAR', record: rec };
}

/** What watching the camera ended with. */
export interface RecordResult {
  /** The id of the clip that was added, or null when the recording was too short (nothing changed). */
  clipId: string | null;
  /** The samples seen, for the caller's report. */
  samples: number;
}

/**
 * Watches the active camera while the person navigates. `start` opens the store's sandbox (the navigation leaves no history
 * entries and is undone when it ends); `stop` closes it and adds the clip, one undo step; `cancel` closes it and adds
 * nothing. The clock is injected so a test drives the time.
 */
export class CameraRecorder {
  private samples: RecordSample[] = [];
  private t0 = 0;
  private off: (() => void) | null = null;

  constructor(
    private readonly store: Store,
    private readonly now: () => number = () => performance.now(),
    private readonly label: string | { en: string; es: string } = 'Record camera',
  ) {}

  /** True while it is watching. */
  get recording(): boolean {
    return this.off !== null;
  }

  /** Begins; false when it already is, or when the project is in another sandbox (the presentation mode). */
  start(): boolean {
    if (this.off || this.store.sandboxed()) return false;
    this.store.beginSandbox();
    this.samples = [];
    this.t0 = this.now();
    this.take();
    this.off = this.store.subscribe(() => this.take());
    return true;
  }

  private take(): void {
    const cam = activeCamera(this.store.get());
    if (!cam) return;
    const t = Math.max(0, (this.now() - this.t0) / 1000);
    const last = this.samples[this.samples.length - 1];
    const s: RecordSample = { t, azimuth: cam.azimuth, elevation: cam.elevation, distance: cam.distance, target: [cam.target[0], cam.target[1], cam.target[2]], focalMm: cam.focalMm };
    if (last && last.azimuth === s.azimuth && last.elevation === s.elevation && last.distance === s.distance && last.focalMm === s.focalMm && last.target.every((v, i) => v === s.target[i])) return;
    this.samples.push(s);
  }

  /** Ends, adds the clip at the playhead and returns it (null clip id: too short to keep). */
  stop(): RecordResult {
    if (!this.off) return { clipId: null, samples: 0 };
    this.take();
    // A last sample at the moment of stopping, so the final hold is recorded.
    const end = Math.max(0, (this.now() - this.t0) / 1000);
    const last = this.samples[this.samples.length - 1];
    if (last && end > last.t) this.samples.push({ ...last, t: end });
    this.finish();
    const samples = this.samples.length;
    const rec = buildRecording(this.samples);
    this.samples = [];
    if (!rec) return { clipId: null, samples };
    const before = new Set(this.store.get().animation.clips.map((c) => c.id));
    const start = Math.max(0, Math.round(this.store.get().animation.playhead * 10) / 10);
    this.store.dispatch({ type: 'anim/addClip', clip: recordClip(rec, start), label: this.label });
    const clipId = this.store.get().animation.clips.find((c) => !before.has(c.id))?.id ?? null;
    return { clipId, samples };
  }

  /** Ends and adds nothing; the camera is back where it began. */
  cancel(): void {
    if (!this.off) return;
    this.finish();
    this.samples = [];
  }

  private finish(): void {
    this.off?.();
    this.off = null;
    this.store.endSandbox();
  }
}
