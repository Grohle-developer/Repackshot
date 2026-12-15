// Per-object screen quads (phase Y16): where each named part of a project lands in the image of a camera, for an interactive
// simulator that maps a canvas onto a device's screen with a CSS homography. Pure geometry on the engine's own scene: the
// camera is the RSB's camera of the render (`projectScene`, so the lens shift, the frame's crop, the sensor and the size are
// the render's), and a pixel is where the engine's chief ray through it would meet the point (`rt_core::scene::Camera::
// generate_ray`: the pinhole through the lens centre; `Lens::thin_ray`'s shift). Pixel coordinates are continuous, origin at the
// image's top-left corner, pixel `i` spanning `[i, i + 1)`: the numbers of a CSS box laid over the image at 0, 0.
//
// What it writes for each part: its projected 2-D bounding box; for a flat part (a screen, a display: by its flatness, or named
// in `screenParts`) the four corners of its front face in pixels, ordered top-left, top-right, bottom-right, bottom-left of the
// face's own picture (its "up" the model's +Z, or the camera's up for a face lying flat), with the homography from a content box
// to those corners and the CSS `matrix3d` of it; and, when the part-id pass is given, how much of the part is not hidden.
// No Node, no DOM.

import { isSetPiece, type SceneNode } from '../core/scene';
import type { ProjectScene, RsbCamera } from '../io/rsb';

export type Vec3 = [number, number, number];
export type Vec2 = [number, number];

const sub = (a: ArrayLike<number>, b: ArrayLike<number>): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: ArrayLike<number>, b: ArrayLike<number>): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: ArrayLike<number>, b: ArrayLike<number>): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const len = (a: ArrayLike<number>): number => Math.hypot(a[0], a[1], a[2]);
const norm = (a: ArrayLike<number>): Vec3 => {
  const l = len(a);
  return l > 0 ? [a[0] / l, a[1] / l, a[2] / l] : [0, 0, 0];
};
const scale = (a: ArrayLike<number>, k: number): Vec3 => [a[0] * k, a[1] * k, a[2] * k];
const add = (a: ArrayLike<number>, b: ArrayLike<number>): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];

// --- The camera ------------------------------------------------------------------------------------------------------

/** What the camera makes of a point: pixels, and its distance along the view axis. */
export interface Projected {
  x: number;
  y: number;
  /** Distance along the view axis (positive: in front of the camera). */
  depth: number;
}

export type ProjectionKind = 'perspective' | 'orthographic' | 'equirectangular' | 'fisheye';

export interface Projector {
  kind: ProjectionKind;
  /** The pixel a world point (mm) is seen at, or null behind the camera (or, for a fisheye, beyond its field). */
  project(p: ArrayLike<number>): Projected | null;
  /** The camera's position, view axis and up in the world: for facing and orientation. */
  position: Vec3;
  forward: Vec3;
  up: Vec3;
  /** False when the lens bends lines the pinhole does not (a traced lens, a panoramic projection): straight edges stay approximate. */
  exactLines: boolean;
  /** Whether the projection is a pinhole's (so the plane of a face maps to the image by a homography). */
  homographic: boolean;
}

/** The engine's camera basis (rt_core `Camera::basis`), also for a degenerate `up`. */
function basisOf(c: Pick<RsbCamera, 'position' | 'target' | 'up'>): { forward: Vec3; right: Vec3; up: Vec3 } {
  let forward = norm(sub(c.target, c.position));
  if (len(forward) === 0) forward = [0, 1, 0];
  let right = norm(cross(forward, c.up));
  if (len(right) < 0.7071) {
    const axis: Vec3 = Math.abs(forward[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
    right = norm(cross(forward, axis));
  }
  return { forward, right, up: cross(right, forward) };
}

/** The projection of the RSB's camera for an image of `width` x `height` pixels. */
export function projectorOf(camera: RsbCamera, width: number, height: number): Projector {
  const { forward, right, up } = basisOf(camera);
  const aspect = width / height;
  const kind: ProjectionKind = camera.projection === 1 ? 'equirectangular' : camera.projection === 2 ? 'fisheye' : camera.ortho ? 'orthographic' : 'perspective';
  const base = { kind, position: [...camera.position] as Vec3, forward, up };
  const rad = Math.PI / 180;
  if (kind === 'perspective') {
    const lens = camera.lens;
    const [shiftX, shiftY] = lens ? [lens.shiftXMm, lens.shiftYMm] : [0, 0];
    // The sensor size applies to the longer side (rt_core::optics::sensor_size).
    const [sw, sh] = aspect >= 1 ? [camera.sensorMm, camera.sensorMm / aspect] : [camera.sensorMm * aspect, camera.sensorMm];
    return {
      ...base,
      exactLines: !lens?.prescription,
      homographic: true,
      project(p) {
        const d = sub(p, camera.position);
        const z = dot(d, forward);
        if (!(z > 1e-9)) return null;
        // The sensor point of the chief ray is where the point lands, less the shift (`Lens::shifted` adds it to the pixel's).
        const sx = (camera.focalMm * dot(d, right)) / z - shiftX;
        const sy = (camera.focalMm * dot(d, up)) / z - shiftY;
        return { x: (sx / sw + 0.5) * width, y: (0.5 - sy / sh) * height, depth: z };
      },
    };
  }
  if (kind === 'orthographic') {
    return {
      ...base,
      exactLines: true,
      homographic: false,
      project(p) {
        const d = sub(p, camera.position);
        const z = dot(d, forward);
        if (!(z > 1e-9)) return null;
        return { x: (dot(d, right) / camera.orthoWidth + 0.5) * width, y: (0.5 - (dot(d, up) * aspect) / camera.orthoWidth) * height, depth: z };
      },
    };
  }
  const fovX = (camera.fovXDeg ?? 360) * rad;
  const fovY = (camera.fovYDeg ?? 180) * rad;
  return {
    ...base,
    exactLines: false,
    homographic: false,
    project(p) {
      const d = sub(p, camera.position);
      const l = len(d);
      if (!(l > 1e-9)) return null;
      const f = dot(d, forward);
      const r = dot(d, right);
      const u = dot(d, up);
      if (kind === 'equirectangular') return { x: (0.5 + Math.atan2(r, f) / fovX) * width, y: (0.5 - Math.asin(Math.max(-1, Math.min(1, u / l))) / fovY) * height, depth: l };
      const theta = Math.acos(Math.max(-1, Math.min(1, f / l)));
      const rho = Math.hypot(r, u);
      const [x, y] = rho > 0 ? [(theta * r) / rho, (theta * u) / rho] : [0, 0];
      return { x: (0.5 + x / fovX) * width, y: (0.5 - (y * aspect) / fovX) * height, depth: l };
    },
  };
}

// --- The parts -------------------------------------------------------------------------------------------------------

/** One RSB instance of a part, in the world: its vertices (xyz) and its triangles. */
export interface PartPiece {
  /** The pass id of the instance (RSB instance index + 1). */
  partId: number;
  world: Float64Array;
  indices: ArrayLike<number>;
}

export interface PartGeometry {
  node: string;
  name: string;
  pieces: PartPiece[];
}

/**
 * The named parts of a scene as the engine has them: every instance of `scene.instances` made from a part, moved by its
 * transform, grouped by the part (a part with several materials is several instances). Set pieces (the studio's backdrop,
 * floor, cards and pool) are left out.
 */
export function partsOfScene(made: Pick<ProjectScene, 'scene' | 'ids'>, nodes: Record<string, SceneNode>): PartGeometry[] {
  const { scene, ids } = made;
  const byNode = new Map<string, PartGeometry>();
  const order: PartGeometry[] = [];
  ids.instances.forEach((inst, i) => {
    const node = nodes[inst.node];
    if (!node || node.kind !== 'PART' || isSetPiece(node)) return;
    const item = scene.instances?.[i];
    const mesh = scene.meshes[item ? item.mesh : i];
    if (!mesh) return;
    const t = item?.transform ?? [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0];
    const p = mesh.positions;
    const world = new Float64Array(p.length);
    for (let k = 0; k + 2 < p.length; k += 3) {
      const x = p[k];
      const y = p[k + 1];
      const z = p[k + 2];
      world[k] = t[0] * x + t[1] * y + t[2] * z + t[3];
      world[k + 1] = t[4] * x + t[5] * y + t[6] * z + t[7];
      world[k + 2] = t[8] * x + t[9] * y + t[10] * z + t[11];
    }
    let part = byNode.get(inst.node);
    if (!part) {
      part = { node: inst.node, name: node.name, pieces: [] };
      byNode.set(inst.node, part);
      order.push(part);
    }
    part.pieces.push({ partId: i + 1, world, indices: mesh.indices });
  });
  return order;
}

export interface Box2 {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** The box of a part's points in the image; `behind` when some of its vertices are behind the camera (they are left out). */
export function projectedBox(part: PartGeometry, cam: Projector): { box: Box2 | null; behind: boolean } {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  let behind = false;
  for (const piece of part.pieces) {
    const w = piece.world;
    for (let k = 0; k + 2 < w.length; k += 3) {
      const q = cam.project([w[k], w[k + 1], w[k + 2]]);
      if (!q) {
        behind = true;
        continue;
      }
      if (q.x < x0) x0 = q.x;
      if (q.x > x1) x1 = q.x;
      if (q.y < y0) y0 = q.y;
      if (q.y > y1) y1 = q.y;
    }
  }
  return { box: x0 <= x1 ? { x: x0, y: y0, width: x1 - x0, height: y1 - y0 } : null, behind };
}

// --- Flatness and the face quad --------------------------------------------------------------------------------------

/** Eigenvectors of a symmetric 3 x 3 matrix by Jacobi rotations, ascending by eigenvalue. */
function eigen3(m: number[][]): { values: number[]; vectors: Vec3[] } {
  const a = m.map((r) => [...r]);
  const v = [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
  ];
  for (let sweep = 0; sweep < 50; sweep++) {
    const off = Math.abs(a[0][1]) + Math.abs(a[0][2]) + Math.abs(a[1][2]);
    if (off < 1e-14 * (Math.abs(a[0][0]) + Math.abs(a[1][1]) + Math.abs(a[2][2]) + 1e-300)) break;
    for (const [p, q] of [[0, 1], [0, 2], [1, 2]] as const) {
      if (Math.abs(a[p][q]) < 1e-300) continue;
      const theta = (a[q][q] - a[p][p]) / (2 * a[p][q]);
      const t = Math.sign(theta || 1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1));
      const c = 1 / Math.sqrt(t * t + 1);
      const s = t * c;
      for (let k = 0; k < 3; k++) {
        const akp = a[k][p];
        const akq = a[k][q];
        a[k][p] = c * akp - s * akq;
        a[k][q] = s * akp + c * akq;
      }
      for (let k = 0; k < 3; k++) {
        const apk = a[p][k];
        const aqk = a[q][k];
        a[p][k] = c * apk - s * aqk;
        a[q][k] = s * apk + c * aqk;
      }
      for (let k = 0; k < 3; k++) {
        const vkp = v[k][p];
        const vkq = v[k][q];
        v[k][p] = c * vkp - s * vkq;
        v[k][q] = s * vkp + c * vkq;
      }
    }
  }
  const order = [0, 1, 2].sort((i, j) => a[i][i] - a[j][j]);
  return { values: order.map((i) => a[i][i]), vectors: order.map((i) => norm([v[0][i], v[1][i], v[2][i]])) };
}

/** The points of a part (xyz triples, every piece) as one list, for the fit. */
function pointsOf(part: PartGeometry): Float64Array {
  let n = 0;
  for (const p of part.pieces) n += p.world.length;
  const out = new Float64Array(n);
  let at = 0;
  for (const p of part.pieces) {
    out.set(p.world, at);
    at += p.world.length;
  }
  return out;
}

/** The best-fit frame of a point cloud: its centre, the normal of the plane that fits it best, and the extents along the three axes. */
export function fitPlane(points: Float64Array): { centre: Vec3; normal: Vec3; axes: Vec3[]; extents: number[] } | null {
  const n = Math.floor(points.length / 3);
  if (n < 3) return null;
  const c: Vec3 = [0, 0, 0];
  for (let i = 0; i < n; i++) for (let k = 0; k < 3; k++) c[k] += points[3 * i + k] / n;
  const m = [
    [0, 0, 0],
    [0, 0, 0],
    [0, 0, 0],
  ];
  for (let i = 0; i < n; i++) {
    const d = [points[3 * i] - c[0], points[3 * i + 1] - c[1], points[3 * i + 2] - c[2]];
    for (let r = 0; r < 3; r++) for (let q = r; q < 3; q++) m[r][q] += d[r] * d[q];
  }
  m[1][0] = m[0][1];
  m[2][0] = m[0][2];
  m[2][1] = m[1][2];
  const { vectors } = eigen3(m);
  const extents = vectors.map((axis) => {
    let lo = Infinity;
    let hi = -Infinity;
    for (let i = 0; i < n; i++) {
      const s = (points[3 * i] - c[0]) * axis[0] + (points[3 * i + 1] - c[1]) * axis[1] + (points[3 * i + 2] - c[2]) * axis[2];
      if (s < lo) lo = s;
      if (s > hi) hi = s;
    }
    return hi - lo;
  });
  return { centre: c, normal: vectors[0], axes: vectors, extents };
}

/** The convex hull of 2-D points (Andrew's monotone chain), counter-clockwise, without the repeated first point. */
export function convexHull(pts: Vec2[]): Vec2[] {
  const p = [...pts].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (p.length < 3) return p;
  const turn = (o: Vec2, a: Vec2, b: Vec2) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower: Vec2[] = [];
  for (const q of p) {
    while (lower.length >= 2 && turn(lower[lower.length - 2], lower[lower.length - 1], q) <= 0) lower.pop();
    lower.push(q);
  }
  const upper: Vec2[] = [];
  for (const q of [...p].reverse()) {
    while (upper.length >= 2 && turn(upper[upper.length - 2], upper[upper.length - 1], q) <= 0) upper.pop();
    upper.push(q);
  }
  return [...lower.slice(0, -1), ...upper.slice(0, -1)];
}

/** The smallest rectangle around a convex hull: the direction of one side (a unit vector) and the extents along it and across it. */
export function minAreaRectangle(hull: Vec2[]): { dir: Vec2; along: [number, number]; across: [number, number] } {
  let best: { dir: Vec2; along: [number, number]; across: [number, number]; area: number } | null = null;
  for (let i = 0; i < hull.length; i++) {
    const a = hull[i];
    const b = hull[(i + 1) % hull.length];
    const l = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (l < 1e-12) continue;
    const dir: Vec2 = [(b[0] - a[0]) / l, (b[1] - a[1]) / l];
    let a0 = Infinity;
    let a1 = -Infinity;
    let c0 = Infinity;
    let c1 = -Infinity;
    for (const q of hull) {
      const s = q[0] * dir[0] + q[1] * dir[1];
      const t = -q[0] * dir[1] + q[1] * dir[0];
      if (s < a0) a0 = s;
      if (s > a1) a1 = s;
      if (t < c0) c0 = t;
      if (t > c1) c1 = t;
    }
    const area = (a1 - a0) * (c1 - c0);
    if (!best || area < best.area - 1e-12) best = { dir, along: [a0, a1], across: [c0, c1], area };
  }
  if (!best) return { dir: [1, 0], along: [0, 0], across: [0, 0] };
  return { dir: best.dir, along: best.along, across: best.across };
}

/** A face of a flat part: its four corners in the world, in the order top-left, top-right, bottom-right, bottom-left. */
export interface FaceQuad {
  corners: [Vec3, Vec3, Vec3, Vec3];
  /** The face's normal, towards the camera. */
  normal: Vec3;
  /** The face's `right` and `up` in the world. */
  right: Vec3;
  up: Vec3;
  /** Size of the face in mm (across, up) and how thick the part is behind it. */
  sizeMm: [number, number];
  thicknessMm: number;
}

/**
 * The front face of a part as a rectangle: the plane that fits its vertices best, the side that faces the camera, and the smallest
 * rectangle that holds the part's outline on that plane (so a rounded outline gets its bounding corners). The face is oriented as a
 * picture: its "up" is the one of the rectangle's axes that points most along the model's +Z (the camera's up for a face lying flat),
 * its "right" such that the picture reads correctly seen from the camera.
 */
export function faceQuad(points: Float64Array, cam: Pick<Projector, 'kind' | 'position' | 'forward' | 'up'>): FaceQuad | null {
  const fit = fitPlane(points);
  if (!fit) return null;
  let n = fit.normal;
  const toCamera: Vec3 = cam.kind === 'orthographic' ? scale(cam.forward, -1) : sub(cam.position, fit.centre);
  if (dot(n, toCamera) < 0) n = scale(n, -1);
  // The plane's own axes, for the outline.
  const helper: Vec3 = Math.abs(n[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
  const e1 = norm(cross(n, helper));
  const e2 = cross(n, e1);
  const count = Math.floor(points.length / 3);
  const flat: Vec2[] = [];
  let offset = -Infinity;
  let low = Infinity;
  for (let i = 0; i < count; i++) {
    const d: Vec3 = [points[3 * i] - fit.centre[0], points[3 * i + 1] - fit.centre[1], points[3 * i + 2] - fit.centre[2]];
    flat.push([dot(d, e1), dot(d, e2)]);
    const h = dot(d, n);
    if (h > offset) offset = h;
    if (h < low) low = h;
  }
  const rect = minAreaRectangle(convexHull(flat));
  const t0 = add(scale(e1, rect.dir[0]), scale(e2, rect.dir[1]));
  const t1 = add(scale(e1, -rect.dir[1]), scale(e2, rect.dir[0]));
  // Which way is the picture's up: the axis most along the model's +Z, or the camera's up when the face lies flat.
  const ref: Vec3 = Math.abs(n[2]) > 0.9 ? cam.up : [0, 0, 1];
  const candidates: Vec3[] = [t0, scale(t0, -1), t1, scale(t1, -1)];
  const up = candidates.reduce((best, c) => (dot(c, ref) > dot(best, ref) ? c : best));
  const right = norm(cross(up, n));
  let r0 = Infinity;
  let r1 = -Infinity;
  let u0 = Infinity;
  let u1 = -Infinity;
  for (const q of flat) {
    const p3 = add(scale(e1, q[0]), scale(e2, q[1]));
    const a = dot(p3, right);
    const b = dot(p3, up);
    if (a < r0) r0 = a;
    if (a > r1) r1 = a;
    if (b < u0) u0 = b;
    if (b > u1) u1 = b;
  }
  const at = (a: number, b: number): Vec3 => add(add(add(fit.centre, scale(right, a)), scale(up, b)), scale(n, offset));
  return { corners: [at(r0, u1), at(r1, u1), at(r1, u0), at(r0, u0)], normal: n, right, up, sizeMm: [r1 - r0, u1 - u0], thicknessMm: offset - low };
}

/** Whether a part is flat: its thickness, along the axis that fits it worst, is at most `ratio` of its longest extent. */
export function flatness(points: Float64Array): { thicknessMm: number; longestMm: number; ratio: number } | null {
  const fit = fitPlane(points);
  if (!fit) return null;
  const longest = Math.max(...fit.extents);
  return { thicknessMm: fit.extents[0], longestMm: longest, ratio: longest > 0 ? fit.extents[0] / longest : 1 };
}

// --- The homography ---------------------------------------------------------------------------------------------------

/** Solves `a x = b` by Gaussian elimination with pivoting (a is n x n). Null when singular. */
function solve(a: number[][], b: number[]): number[] | null {
  const n = b.length;
  const m = a.map((r, i) => [...r, b[i]]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(m[r][c]) > Math.abs(m[p][c])) p = r;
    if (Math.abs(m[p][c]) < 1e-12) return null;
    [m[c], m[p]] = [m[p], m[c]];
    for (let r = c + 1; r < n; r++) {
      const f = m[r][c] / m[c][c];
      for (let k = c; k <= n; k++) m[r][k] -= f * m[c][k];
    }
  }
  const x = new Array<number>(n).fill(0);
  for (let r = n - 1; r >= 0; r--) {
    let s = m[r][n];
    for (let k = r + 1; k < n; k++) s -= m[r][k] * x[k];
    x[r] = s / m[r][r];
  }
  return x;
}

/**
 * The homography (row-major 3 x 3, last entry 1) that takes the corners of a `w` x `h` box, (0,0) (w,0) (w,h) (0,h), to the four
 * points of `quad` in the same order. Null when the quad is degenerate.
 */
export function homographyOf(w: number, h: number, quad: readonly Vec2[]): number[] | null {
  const src: Vec2[] = [[0, 0], [w, 0], [w, h], [0, h]];
  const a: number[][] = [];
  const b: number[] = [];
  src.forEach(([x, y], i) => {
    const [u, v] = quad[i];
    a.push([x, y, 1, 0, 0, 0, -u * x, -u * y]);
    b.push(u);
    a.push([0, 0, 0, x, y, 1, -v * x, -v * y]);
    b.push(v);
  });
  const s = solve(a, b);
  return s ? [...s, 1] : null;
}

/** The point a homography takes (x, y) to. */
export function applyHomography(h: readonly number[], x: number, y: number): Vec2 {
  const d = h[6] * x + h[7] * y + h[8];
  return [(h[0] * x + h[1] * y + h[2]) / d, (h[3] * x + h[4] * y + h[5]) / d];
}

const num = (v: number): string => String(Math.round(v * 1e6) / 1e6);

/** The CSS transform of a homography (for an element of the content box's size with `transform-origin: 0 0`). */
export function matrix3d(h: readonly number[]): string {
  return `matrix3d(${[h[0], h[3], 0, h[6], h[1], h[4], 0, h[7], 0, 0, 1, 0, h[2], h[5], 0, h[8]].map(num).join(',')})`;
}

// --- What a part is in the image ---------------------------------------------------------------------------------------

export interface PlanarReport {
  /** True when the part was named in `screenParts`, whatever its thickness. */
  named: boolean;
  /** The face's size in mm (across, up) and the part's thickness behind it. */
  sizeMm: [number, number];
  thicknessMm: number;
  /** The face's normal in the world, towards the camera, and how squarely it faces it (1: face on; 0: edge on). */
  normal: Vec3;
  facing: number;
  /** The four corners in pixels: top-left, top-right, bottom-right, bottom-left of the face as a picture; null when one is behind the camera. */
  quad: [Vec2, Vec2, Vec2, Vec2] | null;
  /** The box a picture fills before the transform: the quad's mean width and height in pixels. */
  contentSize: Vec2 | null;
  /** Content box to image, row-major 3 x 3 (homography), and as the CSS `matrix3d` of an element of `contentSize` with `transform-origin: 0 0`. */
  homography: number[] | null;
  matrix3d: string | null;
}

export interface VisibilityReport {
  /** Pixels of the part-id pass that show the part, the pixels the part would cover if nothing hid it, and the ratio (0 to 1). */
  visiblePixels: number;
  footprintPixels: number;
  fraction: number | null;
}

export interface PartQuad {
  name: string;
  node: string;
  /** The pass ids of the part's instances (`partId` is the RSB instance index + 1). */
  partIds: number[];
  triangles: number;
  /** The part's 2-D bounding box in pixels (null when none of it is in front of the camera), and whether any of it is in the image. */
  bbox: Box2 | null;
  onScreen: boolean;
  partlyBehindCamera: boolean;
  /** Its thickness over its longest extent. */
  flatness: number | null;
  planar: PlanarReport | null;
  visibility?: VisibilityReport;
}

export interface QuadOptions {
  /** Part names (case aside) that are screens whatever their thickness. */
  screenParts?: readonly string[];
  /** A part whose thickness is at most this fraction of its longest extent is flat (default 0.03). */
  flatRatio?: number;
  /** Only these parts (names, case aside); default every part of the product. */
  only?: readonly string[];
}

export const DEFAULT_FLAT_RATIO = 0.03;

/** The corners of the face in pixels and everything the simulator needs of them. */
function planarOf(face: FaceQuad, cam: Projector, named: boolean): PlanarReport {
  const projected = face.corners.map((c) => cam.project(c));
  const quad = projected.every((q) => q !== null) ? (projected.map((q) => [q!.x, q!.y]) as [Vec2, Vec2, Vec2, Vec2]) : null;
  const toCamera = cam.kind === 'orthographic' ? scale(cam.forward, -1) : sub(cam.position, face.corners[0]);
  const facing = Math.max(0, dot(face.normal, norm(toCamera)));
  let contentSize: Vec2 | null = null;
  let homography: number[] | null = null;
  if (quad && cam.homographic) {
    const d = (a: Vec2, b: Vec2) => Math.hypot(a[0] - b[0], a[1] - b[1]);
    contentSize = [Math.round(((d(quad[0], quad[1]) + d(quad[3], quad[2])) / 2) * 100) / 100, Math.round(((d(quad[0], quad[3]) + d(quad[1], quad[2])) / 2) * 100) / 100];
    homography = contentSize[0] > 0 && contentSize[1] > 0 ? homographyOf(contentSize[0], contentSize[1], quad) : null;
  }
  return { named, sizeMm: face.sizeMm, thicknessMm: face.thicknessMm, normal: face.normal, facing, quad, contentSize, homography, matrix3d: homography ? matrix3d(homography) : null };
}

/** Fills `mask` (width x height, 1 byte a pixel) with the pixels whose centre lies inside any of the part's triangles in the image. */
export function footprintMask(part: PartGeometry, cam: Projector, width: number, height: number): Uint8Array {
  const mask = new Uint8Array(width * height);
  for (const piece of part.pieces) {
    const w = piece.world;
    const vertices = w.length / 3;
    const px = new Float64Array(vertices);
    const py = new Float64Array(vertices);
    const ok = new Uint8Array(vertices);
    for (let i = 0; i < vertices; i++) {
      const q = cam.project([w[3 * i], w[3 * i + 1], w[3 * i + 2]]);
      if (q) {
        px[i] = q.x;
        py[i] = q.y;
        ok[i] = 1;
      }
    }
    const idx = piece.indices;
    for (let t = 0; t + 2 < idx.length; t += 3) {
      const a = idx[t];
      const b = idx[t + 1];
      const c = idx[t + 2];
      if (!(ok[a] && ok[b] && ok[c])) continue;
      const minX = Math.max(0, Math.floor(Math.min(px[a], px[b], px[c]) - 0.5));
      const maxX = Math.min(width - 1, Math.ceil(Math.max(px[a], px[b], px[c]) - 0.5));
      const minY = Math.max(0, Math.floor(Math.min(py[a], py[b], py[c]) - 0.5));
      const maxY = Math.min(height - 1, Math.ceil(Math.max(py[a], py[b], py[c]) - 0.5));
      if (minX > maxX || minY > maxY) continue;
      const area = (px[b] - px[a]) * (py[c] - py[a]) - (px[c] - px[a]) * (py[b] - py[a]);
      if (Math.abs(area) < 1e-12) continue;
      for (let y = minY; y <= maxY; y++) {
        for (let x = minX; x <= maxX; x++) {
          const cx = x + 0.5;
          const cy = y + 0.5;
          const w0 = ((px[b] - cx) * (py[c] - cy) - (px[c] - cx) * (py[b] - cy)) / area;
          const w1 = ((px[c] - cx) * (py[a] - cy) - (px[a] - cx) * (py[c] - cy)) / area;
          const w2 = 1 - w0 - w1;
          if (w0 >= 0 && w1 >= 0 && w2 >= 0) mask[y * width + x] = 1;
        }
      }
    }
  }
  return mask;
}

/** How much of a part the part-id pass shows: its pixels over the pixels the part's triangles would cover alone. */
export function visibilityOf(part: PartGeometry, cam: Projector, width: number, height: number, plane: ArrayLike<number>): VisibilityReport {
  const mask = footprintMask(part, cam, width, height);
  const mine = new Set(part.pieces.map((p) => p.partId));
  let visible = 0;
  let footprint = 0;
  for (let i = 0; i < mask.length; i++) {
    if (mask[i]) footprint++;
    if (mine.has(plane[i])) visible++;
  }
  return { visiblePixels: visible, footprintPixels: footprint, fraction: footprint > 0 ? Math.min(1, visible / footprint) : null };
}

/** The quads and boxes of the parts of a scene, for the camera and size it was built for. */
export function quadsOf(made: Pick<ProjectScene, 'scene' | 'ids'>, nodes: Record<string, SceneNode>, width: number, height: number, options: QuadOptions = {}, partIdPlane?: ArrayLike<number>): { cam: Projector; parts: PartQuad[] } {
  const cam = projectorOf(made.scene.camera, width, height);
  const named = new Set((options.screenParts ?? []).map((n) => n.toLowerCase()));
  const only = options.only ? new Set(options.only.map((n) => n.toLowerCase())) : null;
  const flatRatio = options.flatRatio ?? DEFAULT_FLAT_RATIO;
  const parts: PartQuad[] = [];
  for (const part of partsOfScene(made, nodes)) {
    if (only && !only.has(part.name.toLowerCase())) continue;
    const { box, behind } = projectedBox(part, cam);
    const points = pointsOf(part);
    const flat = flatness(points);
    const isNamed = named.has(part.name.toLowerCase());
    const face = flat && (isNamed || flat.ratio <= flatRatio) ? faceQuad(points, cam) : null;
    let triangles = 0;
    for (const p of part.pieces) triangles += Math.floor(p.indices.length / 3);
    const onScreen = !!box && box.x < width && box.y < height && box.x + box.width > 0 && box.y + box.height > 0;
    parts.push({
      name: part.name,
      node: part.node,
      partIds: part.pieces.map((p) => p.partId),
      triangles,
      bbox: box,
      onScreen,
      partlyBehindCamera: behind,
      flatness: flat ? flat.ratio : null,
      planar: face ? planarOf(face, cam, isNamed) : null,
      ...(partIdPlane ? { visibility: visibilityOf(part, cam, width, height, partIdPlane) } : {}),
    });
  }
  return { cam, parts };
}
