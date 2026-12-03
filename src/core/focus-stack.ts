// Focus stacking (phase O5, SPEC §3.5): several shots of a camera, each focused a little farther, merged into one picture
// that is sharp from a near distance to a far one and keeps the lens's blur outside them. This file holds what a camera
// keeps of it and works the shots out; core/stack-merge.ts merges them and render/focus-stack.ts takes them.
//
// The optics. A point at distance d seen by a thin lens of focal length f and aperture f/N focused at u is a disc on the
// image of diameter (core/lens-coc.ts, the engine's own camera)
//
//     coc = K · |1/u − 1/d|        K = f² · (image's long side in pixels) / (N · 36 mm), in pixels · mm
//
// so in the inverse of the distance every shot is sharp over the same width, and the shots are evenly spaced there: close
// together near the camera, far apart away from it. The *blur coordinate* of a point is X = K · (1/near − 1/d): 0 at the
// near end, growing away, and the disc of a point at X in a shot focused at X' is |X − X'| pixels. A tilted lens focuses a
// plane that leans (rt-core `focus`, the hinge rule u (f − sin α (p·b)) = f z): along the ray of a pixel of tangent β
// towards b that plane is at 1/z = 1/u + β sin α / f, so the coordinate of a pixel takes that constant of its own off and
// the rest stays the same (`blurCoordinates`).
//
// The number of shots. A shot counts as sharp where its disc is at most STACK_BLUR_PX pixels of this picture wide;
// neighbours overlap by STACK_OVERLAP of that. Automatic takes the fewest shots that cover the range so. Each shot is in
// the middle of its share of the range, so the first and the last focus a little inside its ends and the worst blur is
// the same everywhere.
//
// A traced lens (O2): its shots are focused with the engine's own solve of the distance (core/focus.ts
// `exactFocusDistance`), but how many there are comes from the thin lens of the same focal length and f-number; its field
// curvature is not corrected from pixel to pixel.
//
// Pure functions over ProjectState.

import type { Pose } from './animation';
import { cameraBasis, cameraPosition, SENSOR_MM, type CameraState, type FocusPoint } from './camera';
import { exactFocusDistance, focusDistanceFor, normaliseFocus, posedWorldMatrix } from './focus';
import { renderedCamera, verticalsOf } from './interior-camera';
import { getMesh } from './meshes';
import { add, cross, scale, type Mat4, type Vec3 } from './math';
import { isNeutralOptics, tiltOf } from './optics';
import { tracedLensTilts } from './traced-lens';
import { productParts, type NodeId } from './scene';
import type { ProjectState } from './store';

/** One end of the range: a distance, and when it was picked in the viewport, the point, which it follows (as F1's focus). */
export interface StackEnd {
  /** A focus distance, millimetres from the camera (the same one as the camera's Focus distance). */
  distance: number;
  point: FocusPoint | null;
}

/** Which points the stack is sharp between: the product's nearest and farthest, or two the person says. */
export const STACK_RANGES = ['AUTO', 'MANUAL'] as const;
export type StackRange = (typeof STACK_RANGES)[number];

/** How the shots are merged (core/stack-merge.ts). */
export const STACK_MERGES = ['DEPTH', 'CONTRAST'] as const;
export type StackMergeKind = (typeof STACK_MERGES)[number];

/** A camera's focus stacking (`CameraState.focusStack`; absent: never set, off). */
export interface FocusStack {
  on: boolean;
  range: StackRange;
  near: StackEnd;
  far: StackEnd;
  /** Shots; null: Automatic. */
  shots: number | null;
  merge: StackMergeKind;
  /** Also save each shot next to the merged picture (`<name>_shot01`…). */
  keepShots: boolean;
}

/** Blur disc, in pixels of the picture, up to which a shot counts as sharp. */
export const STACK_BLUR_PX = 1.5;
/** How much of a shot's sharp depth its neighbour covers too. */
export const STACK_OVERLAP = 0.2;
/** Shots a person can ask for, and the most Automatic takes. */
export const MIN_STACK_SHOTS = 2;
export const MAX_STACK_SHOTS = 100;

/** The stack a camera starts from: off, the product from front to back, as many shots as it takes. */
export function defaultFocusStack(cam: Pick<CameraState, 'focusDistance'>): FocusStack {
  const d = cam.focusDistance > 0 && Number.isFinite(cam.focusDistance) ? cam.focusDistance : 1000;
  return { on: false, range: 'AUTO', near: { distance: d * 0.9, point: null }, far: { distance: d * 1.1, point: null }, shots: null, merge: 'DEPTH', keepShots: false };
}

/** The camera's stack, or the one it would start from. */
export function focusStackOf(cam: CameraState): FocusStack {
  return cam.focusStack ?? defaultFocusStack(cam);
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

function normaliseEnd(raw: unknown, base: StackEnd): StackEnd {
  if (!isRecord(raw)) return base;
  const distance = typeof raw.distance === 'number' && Number.isFinite(raw.distance) && raw.distance > 0 ? Math.min(1e9, raw.distance) : base.distance;
  return { distance, point: normaliseFocus({ focusMode: 'POINT', focusPoint: raw.point }).focusPoint ?? null };
}

/** A camera's stack as a project file or a library item has it; undefined when it is not one (the camera has none). */
export function normaliseFocusStack(raw: unknown, cam: Pick<CameraState, 'focusDistance'>): FocusStack | undefined {
  if (!isRecord(raw)) return undefined;
  const base = defaultFocusStack(cam);
  return {
    on: raw.on === true,
    range: raw.range === 'MANUAL' ? 'MANUAL' : 'AUTO',
    near: normaliseEnd(raw.near, base.near),
    far: normaliseEnd(raw.far, base.far),
    shots: typeof raw.shots === 'number' && Number.isFinite(raw.shots) ? clampShots(raw.shots) : null,
    merge: raw.merge === 'CONTRAST' ? 'CONTRAST' : 'DEPTH',
    keepShots: raw.keepShots === true,
  };
}

/** A number of shots within what can be asked for. */
export function clampShots(n: number): number {
  return Math.max(MIN_STACK_SHOTS, Math.min(MAX_STACK_SHOTS, Math.round(n)));
}

// ------------------------------------------------------------------ the lens, in inverse distances

/** A camera as it is rendered, reduced to what the stack needs: linear forms over world points. */
interface View {
  cam: CameraState;
  pos: Vec3;
  forward: Vec3;
  right: Vec3;
  up: Vec3;
  focal: number;
  /** The camera's focus distance over the rendered camera's (K3's straight verticals; 1 otherwise). */
  perRendered: number;
  /** The tilt's direction b on the image and its constant sin α / f (0: not tilted). */
  tiltB: Vec3;
  tiltK: number;
  shiftX: number;
  shiftY: number;
}

function viewOf(cam0: CameraState): View {
  const v = verticalsOf(cam0);
  const cam = renderedCamera(cam0);
  const { forward, right, up } = cameraBasis(cam.azimuth, cam.elevation);
  const focal = Math.max(1, cam.focalMm);
  const o = cam.optics && !isNeutralOptics(cam.optics) ? cam.optics : null;
  const tilt = !o || (o.traced && !tracedLensTilts(o.traced)) ? { deg: 0, axisDeg: 0 } : tiltOf(o);
  const alpha = (Math.min(45, Math.max(-45, tilt.deg)) * Math.PI) / 180;
  const axis = (tilt.axisDeg * Math.PI) / 180;
  const a = add(scale(right, Math.cos(axis)), scale(up, Math.sin(axis)));
  return {
    cam,
    pos: cameraPosition(cam),
    forward,
    right,
    up,
    focal,
    perRendered: v ? 1 / Math.cos((v.correctedDeg * Math.PI) / 180) : 1,
    tiltB: cross(forward, a),
    tiltK: tilt.deg ? Math.sin(alpha) / focal : 0,
    shiftX: o?.shiftXMm ?? 0,
    shiftY: o?.shiftYMm ?? 0,
  };
}

/** K of the header: pixels of blur disc per unit of inverse distance, for an image whose long side is `longSide`. */
export function blurPerDioptre(cam: Pick<CameraState, 'focalMm' | 'fstop'>, longSide: number): number {
  const f = Math.max(1, cam.focalMm);
  return cam.fstop > 0 ? (f * f * Math.max(1, longSide)) / (cam.fstop * SENSOR_MM) : 0;
}

/** Nothing nearer than this is looked at, millimetres (a part the camera is inside of). */
const NEAREST_MM = 1;

/**
 * The nearest and the farthest focus of the product inside the frame, as inverse distances of the rendered camera (near
 * the larger). Every triangle is clipped to the frame: the inverse of a plane's depth is linear on the image, and so is
 * that of a tilted focus, so the ends are at corners of the clipped triangles (a face larger than a macro shot's frame
 * has no vertex in it). A surface hidden behind the product counts too: what is seen through a hole, a glass or past an
 * edge is never left out, at the cost of shots for a back nobody sees. Null with nothing in the frame.
 */
export function productFocusRange(state: ProjectState, cam0: CameraState, pose?: Pose | null): { near: number; far: number } | null {
  const v = viewOf(cam0);
  const ratio = cam0.aspect.w > 0 && cam0.aspect.h > 0 ? cam0.aspect.w / cam0.aspect.h : 16 / 9;
  const halfW = (ratio >= 1 ? SENSOR_MM : SENSOR_MM * ratio) / 2;
  const halfH = (ratio >= 1 ? SENSOR_MM / ratio : SENSOR_MM) / 2;
  const matrices = new Map<NodeId, Mat4>();
  // A vertex as the view sees it: its distance to the frame's four sides and to the nearest plane (inside: none of the
  // SIDES is negative), its depth, and the numerator of its inverse focus distance. All linear in space: an edge is cut by
  // mixing its ends.
  const SIDES = 5;
  const DEPTH = 5;
  const NUMERATOR = 6;
  const SIZE = 7;
  let near = -Infinity;
  let far = Infinity;
  const take = (q: ArrayLike<number>, o: number) => {
    const inv = q[o + NUMERATOR] / q[o + DEPTH];
    if (inv > near) near = inv;
    if (inv < far) far = inv;
  };
  for (const id of productParts(state, true)) {
    const mesh = state.scene.nodes[id]?.mesh;
    const data = mesh ? getMesh(mesh.id) : undefined;
    const m = data ? posedWorldMatrix(state, id, pose, matrices) : null;
    if (!data || !m) continue;
    // Each coordinate of the view as a linear form of the part's own coordinates.
    const form = (d: Vec3): [number, number, number, number] => [
      m[0] * d[0] + m[1] * d[1] + m[2] * d[2],
      m[4] * d[0] + m[5] * d[1] + m[6] * d[2],
      m[8] * d[0] + m[9] * d[1] + m[10] * d[2],
      (m[12] - v.pos[0]) * d[0] + (m[13] - v.pos[1]) * d[1] + (m[14] - v.pos[2]) * d[2],
    ];
    const fz = form(v.forward);
    const fx = form(v.right);
    const fy = form(v.up);
    const fb = form(v.tiltB);
    const p = data.positions;
    const q = new Float64Array(Math.floor(p.length / 3) * SIZE);
    for (let i = 0, o = 0; i + 2 < p.length; i += 3, o += SIZE) {
      const a = p[i];
      const b = p[i + 1];
      const c = p[i + 2];
      const z = fz[0] * a + fz[1] * b + fz[2] * c + fz[3];
      const x = v.focal * (fx[0] * a + fx[1] * b + fx[2] * c + fx[3]) - v.shiftX * z;
      const y = v.focal * (fy[0] * a + fy[1] * b + fy[2] * c + fy[3]) - v.shiftY * z;
      q[o] = halfW * z - x;
      q[o + 1] = halfW * z + x;
      q[o + 2] = halfH * z - y;
      q[o + 3] = halfH * z + y;
      q[o + 4] = z - NEAREST_MM;
      q[o + DEPTH] = z;
      q[o + NUMERATOR] = 1 - v.tiltK * (fb[0] * a + fb[1] * b + fb[2] * c + fb[3]);
    }
    const idx = data.indices;
    for (let k = 0; k + 2 < idx.length; k += 3) {
      const a = idx[k] * SIZE;
      const b = idx[k + 1] * SIZE;
      const c = idx[k + 2] * SIZE;
      let whole = true;
      let out = false;
      for (let s = 0; s < SIDES && !out; s++) {
        const n = (q[a + s] < 0 ? 1 : 0) + (q[b + s] < 0 ? 1 : 0) + (q[c + s] < 0 ? 1 : 0);
        if (n > 0) whole = false;
        out = n === 3;
      }
      if (out) continue;
      if (whole) {
        take(q, a);
        take(q, b);
        take(q, c);
        continue;
      }
      // Sutherland and Hodgman (1974): the triangle cut by each side of the frame in turn.
      let poly: number[][] = [a, b, c].map((o) => Array.from(q.subarray(o, o + SIZE)));
      for (let s = 0; s < SIDES && poly.length > 0; s++) {
        const next: number[][] = [];
        for (let i = 0; i < poly.length; i++) {
          const from = poly[i];
          const to = poly[(i + 1) % poly.length];
          if (from[s] >= 0) next.push(from);
          if (from[s] >= 0 !== to[s] >= 0) {
            const t = from[s] / (from[s] - to[s]);
            next.push(from.map((f, j) => f + (to[j] - f) * t));
          }
        }
        poly = next;
      }
      for (const corner of poly) take(corner, 0);
    }
  }
  return near > 0 && Number.isFinite(far) ? { near, far } : null;
}

/** The distance of one end now: the point it follows, through the camera as it is, or the typed one. */
export function stackEndDistance(state: ProjectState, cam: CameraState, end: StackEnd, pose?: Pose | null): number {
  if (end.point) {
    const m = posedWorldMatrix(state, end.point.node, pose);
    const p = end.point.point;
    const d = m ? focusDistanceFor(cam, [m[0] * p[0] + m[4] * p[1] + m[8] * p[2] + m[12], m[1] * p[0] + m[5] * p[1] + m[9] * p[2] + m[13], m[2] * p[0] + m[6] * p[1] + m[10] * p[2] + m[14]]) : null;
    if (d !== null && d > 0) return d;
  }
  return end.distance;
}

// ------------------------------------------------------------------ the plan

/** The shots of a stack. Distances are the camera's focus distances, millimetres. */
export interface StackPlan {
  near: number;
  far: number;
  /** The focus distance of each shot, nearest first, as the camera takes it. */
  distances: number[];
  /** The blur coordinate of each shot (pixels of blur disc from the near end), growing. */
  at: number[];
  /** The blur coordinate of the far end (0 is the near one's). */
  width: number;
  /** The inverse distance of the near end and K, for the coordinates of the image (`blurCoordinates`). */
  nearInverse: number;
  perInverse: number;
  /** How many shots Automatic takes (what it would take when the number is the person's), before its limit. */
  automatic: number;
  /** The widest blur disc left inside the range, pixels: half a step between shots. */
  worstPx: number;
  /** The sharp depth of the middle shot (from, to; `to` infinite beyond the hyperfocal), millimetres. */
  sharp: { from: number; at: number; to: number };
}

/** Why a camera has no stack: it is off, its lens blurs nothing, its projection has no lens, or nothing is in the frame. */
export type StackRefusal = 'OFF' | 'PROJECTION' | 'PINHOLE' | 'EMPTY';

export function isStackPlan(p: StackPlan | StackRefusal): p is StackPlan {
  return typeof p !== 'string';
}

/**
 * The shots of `cam` (as it is at `pose`) for an image whose longer side is `longSide` pixels, or why there are none.
 * `force` works it out with the stack switched off (what the inspector shows before it is on).
 */
export function stackPlan(state: ProjectState, cam: CameraState, longSide: number, pose?: Pose | null, force = false): StackPlan | StackRefusal {
  const s = focusStackOf(cam);
  if (!s.on && !force) return 'OFF';
  if (cam.projection !== 'PERSPECTIVE') return 'PROJECTION';
  const k = blurPerDioptre(cam, longSide);
  if (!(k > 0)) return 'PINHOLE';
  const v = viewOf(cam);
  let nearInv: number;
  let farInv: number;
  if (s.range === 'AUTO') {
    const r = productFocusRange(state, cam, pose);
    if (!r) return 'EMPTY';
    nearInv = r.near;
    farInv = r.far;
  } else {
    const a = v.perRendered / stackEndDistance(state, cam, s.near, pose);
    const b = v.perRendered / stackEndDistance(state, cam, s.far, pose);
    // From and to in either order: the stack goes from the nearer to the farther.
    nearInv = Math.max(a, b);
    farInv = Math.min(a, b);
  }
  // A focus beyond infinity (a point a tilted plane never reaches) stops a kilometre away.
  farInv = Math.max(farInv, 1e-6);
  nearInv = Math.max(nearInv, farInv);
  const width = k * (nearInv - farInv);
  const automatic = Math.max(1, Math.ceil(width / (2 * STACK_BLUR_PX * (1 - STACK_OVERLAP)) - 1e-9));
  const n = s.shots === null ? Math.min(MAX_STACK_SHOTS, automatic) : clampShots(s.shots);
  const at = Array.from({ length: n }, (_, i) => ((i + 0.5) * width) / n);
  const traced = !!cam.optics?.traced;
  const distances = at.map((x) => {
    const u = 1 / (nearInv - x / k);
    const own = u * v.perRendered;
    return traced ? (exactFocusDistance(cam, add(v.pos, scale(v.forward, u))) ?? own) : own;
  });
  const mid = nearInv - at[(n - 1) >> 1] / k;
  const c = STACK_BLUR_PX / k;
  return {
    near: v.perRendered / nearInv,
    far: v.perRendered / farInv,
    distances,
    at,
    width,
    nearInverse: nearInv,
    perInverse: k,
    automatic,
    worstPx: width / (2 * n),
    sharp: { from: v.perRendered / (mid + c), at: v.perRendered / mid, to: mid > c ? v.perRendered / (mid - c) : Infinity },
  };
}

/**
 * The blur coordinate of every pixel of a depth pass (distance along the rendered camera's axis, +∞ for the background)
 * of `cam`: what `focusMap` takes. Points nearer than the range are negative, farther ones over `plan.width`.
 */
export function blurCoordinates(cam: CameraState, plan: StackPlan, depth: Float32Array, width: number, height: number): Float32Array {
  const v = viewOf(cam);
  const out = new Float32Array(depth.length);
  const mm = SENSOR_MM / Math.max(width, height);
  const bx = v.right[0] * v.tiltB[0] + v.right[1] * v.tiltB[1] + v.right[2] * v.tiltB[2];
  const by = v.up[0] * v.tiltB[0] + v.up[1] * v.tiltB[1] + v.up[2] * v.tiltB[2];
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      const z = depth[i];
      let inv = z > 0 && z < Infinity ? 1 / z : 0;
      if (v.tiltK !== 0) {
        const sx = (x + 0.5 - width / 2) * mm + v.shiftX;
        const sy = (height / 2 - y - 0.5) * mm + v.shiftY;
        inv -= (v.tiltK * (sx * bx + sy * by)) / v.focal;
      }
      out[i] = plan.perInverse * (plan.nearInverse - inv);
    }
  }
  return out;
}

/** The project a shot renders: the camera focused at `distance`, its stack off (the shot is one photograph). */
export function shotState(state: ProjectState, camId: string, distance: number): ProjectState {
  const cam = state.camera.cameras[camId];
  if (!cam) return state;
  const { focusStack: _s, focusPoint: _p, focusObject: _o, ...rest } = cam;
  return { ...state, camera: { ...state.camera, cameras: { ...state.camera.cameras, [camId]: { ...rest, focusMode: 'DISTANCE', focusDistance: distance } } } };
}

/** The file name of shot `i` (0-based) of `n`: `_shot01` before the extension. */
export function shotName(name: string, i: number, n: number): string {
  const dot = name.lastIndexOf('.');
  const slash = Math.max(name.lastIndexOf('/'), name.lastIndexOf('\\'));
  const tag = `_shot${String(i + 1).padStart(Math.max(2, String(n).length), '0')}`;
  return dot > slash + 1 ? `${name.slice(0, dot)}${tag}${name.slice(dot)}` : `${name}${tag}`;
}

/**
 * Keeps the picked ends in step (store.ts `reduce`, as F1's `syncFocus`): the distance of each follows its point, and an
 * end whose part is gone keeps its last distance and lets the point go. The same state when nothing changes.
 */
export function syncFocusStack(state: ProjectState, prev: ProjectState | null): ProjectState {
  if (prev && state.camera === prev.camera && state.scene === prev.scene) return state;
  let cameras: Record<string, CameraState> | null = null;
  for (const [id, cam] of Object.entries(state.camera.cameras)) {
    const s = cam.focusStack;
    if (!s || (!s.near.point && !s.far.point)) continue;
    const follow = (end: StackEnd): StackEnd => {
      if (!end.point) return end;
      if (!state.scene.nodes[end.point.node]) return { distance: end.distance, point: null };
      const d = stackEndDistance(state, cam, end);
      return Math.abs(d - end.distance) > Math.max(1, end.distance) * 1e-9 ? { ...end, distance: d } : end;
    };
    const near = follow(s.near);
    const far = follow(s.far);
    if (near !== s.near || far !== s.far) (cameras ??= { ...state.camera.cameras })[id] = { ...cam, focusStack: { ...s, near, far } };
  }
  return cameras ? { ...state, camera: { ...state.camera, cameras } } : state;
}
