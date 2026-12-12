// Line drawing (phase Y6): the model's edges as a picture, without ray tracing. For technical sheets and manuals.
//
//   1. The edges come from `line-edges.ts`: CAD face borders, creases over an angle, open borders and, for the view,
//      silhouettes.
//   2. They are projected with the camera (perspective or orthographic: `lineView`).
//   3. A depth buffer of the triangles is rasterised in software (`rasterDepth`): the nearest view depth of every
//      pixel. It is the same arithmetic on every machine and needs no GPU, so a test can run it.
//   4. Each projected edge is sampled along its length against that buffer (`classifySegment`): visible where it is
//      not behind anything, hidden where it is, split at the transitions. A small relative depth bias and the
//      nearest-neighbour tolerance of one pixel keep an edge that lies on its own surface visible.
//   5. Colinear runs of the same class are merged (`mergeSegments`), and the result is a `LineDrawing`: segments in
//      the pixel frame of the image, which `lineDrawingSvg` writes as paths and `ui/line-canvas.ts` draws.
//
// Everything here is pure. Lines have no colour: ink on paper, or light on dark.

import { cameraBasis, cameraPosition, fieldOfView, type CameraState } from './camera';
import { coveringRanges } from './faces';
import type { Vec3 } from './math';
import { transformPoint, type Mat4 } from './math';
import { getMesh } from './meshes';
import { productParts, worldMatrix, type NodeId } from './scene';
import type { ProjectState } from './store';
import { EDGE_BORDER, EDGE_FACE, EDGE_NONMANIFOLD, extractEdges, silhouetteOf, type FeatureEdges, type LineMesh } from './line-edges';

// ---------------------------------------------------------------------------------------------------- style

export type LineTheme = 'DARK_ON_PAPER' | 'LIGHT_ON_DARK';
export const LINE_THEMES: readonly LineTheme[] = ['DARK_ON_PAPER', 'LIGHT_ON_DARK'];
/** What is done with the lines behind something: drawn faint, drawn dashed, or left out. */
export type HiddenLines = 'FAINT' | 'DASHED' | 'REMOVED';
export const HIDDEN_LINES: readonly HiddenLines[] = ['FAINT', 'DASHED', 'REMOVED'];

/** Which files a line drawing writes. */
export type LineFiles = 'BOTH' | 'PNG' | 'SVG';
export const LINE_FILES: readonly LineFiles[] = ['BOTH', 'PNG', 'SVG'];

export interface LineStyle {
  /** The files written: the PNG, the SVG, or both. */
  files: LineFiles;
  theme: LineTheme;
  /** PNG and SVG without a paper (or dark) background. */
  transparent: boolean;
  hidden: HiddenLines;
  /** Pixels, at the size of the output. */
  widthVisible: number;
  widthHidden: number;
  /** Silhouettes drawn a bit heavier than the other lines. */
  heavySilhouette: boolean;
  /** Which edges are drawn. */
  faceBorders: boolean;
  creases: boolean;
  /** A crease is an edge whose two triangles turn by more than this many degrees. */
  creaseDeg: number;
  silhouettes: boolean;
  borders: boolean;
}

export const DEFAULT_LINE_STYLE: Readonly<LineStyle> = Object.freeze({
  files: 'BOTH',
  theme: 'DARK_ON_PAPER',
  transparent: false,
  hidden: 'FAINT',
  widthVisible: 2,
  widthHidden: 1,
  heavySilhouette: true,
  faceBorders: true,
  creases: true,
  creaseDeg: 30,
  silhouettes: true,
  borders: true,
});

export const MIN_LINE_WIDTH = 0.25;
export const MAX_LINE_WIDTH = 24;
export const MIN_CREASE_DEG = 1;
export const MAX_CREASE_DEG = 90;
/** The silhouette is this many times as wide as a visible line when it is heavy. */
export const SILHOUETTE_FACTOR = 1.6;
/** Opacity of a faint hidden line; a dashed one is a little stronger. */
export const FAINT_OPACITY = 0.3;
export const DASHED_OPACITY = 0.75;

/** The ink and the paper of a theme, with no colour: greys only. */
export function lineColours(theme: LineTheme): { ink: string; paper: string } {
  return theme === 'LIGHT_ON_DARK' ? { ink: '#f2f2f2', paper: '#111111' } : { ink: '#111111', paper: '#ffffff' };
}

/** The dash of a hidden line, in pixels (dash, gap), for a width. */
export function dashFor(width: number): [number, number] {
  const w = Math.max(width, 1);
  return [Math.round(w * 6 * 100) / 100, Math.round(w * 3.5 * 100) / 100];
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const clampNum = (v: unknown, lo: number, hi: number, fallback: number): number => (typeof v === 'number' && Number.isFinite(v) ? Math.max(lo, Math.min(hi, v)) : fallback);

/** A line style from anything that looks like one; every field checked. Returns `base` itself when nothing differs (watchers compare by reference). */
export function normaliseLines(raw: unknown, base: LineStyle = DEFAULT_LINE_STYLE): LineStyle {
  if (!isRecord(raw)) return base;
  const bool = (v: unknown, fallback: boolean): boolean => (typeof v === 'boolean' ? v : fallback);
  const next: LineStyle = {
    files: (LINE_FILES as readonly unknown[]).includes(raw.files) ? (raw.files as LineFiles) : base.files,
    theme: (LINE_THEMES as readonly unknown[]).includes(raw.theme) ? (raw.theme as LineTheme) : base.theme,
    transparent: bool(raw.transparent, base.transparent),
    hidden: (HIDDEN_LINES as readonly unknown[]).includes(raw.hidden) ? (raw.hidden as HiddenLines) : base.hidden,
    widthVisible: clampNum(raw.widthVisible, MIN_LINE_WIDTH, MAX_LINE_WIDTH, base.widthVisible),
    widthHidden: clampNum(raw.widthHidden, MIN_LINE_WIDTH, MAX_LINE_WIDTH, base.widthHidden),
    heavySilhouette: bool(raw.heavySilhouette, base.heavySilhouette),
    faceBorders: bool(raw.faceBorders, base.faceBorders),
    creases: bool(raw.creases, base.creases),
    creaseDeg: clampNum(raw.creaseDeg, MIN_CREASE_DEG, MAX_CREASE_DEG, base.creaseDeg),
    silhouettes: bool(raw.silhouettes, base.silhouettes),
    borders: bool(raw.borders, base.borders),
  };
  return (Object.keys(next) as (keyof LineStyle)[]).every((k) => next[k] === base[k]) ? base : next;
}

/** The same style for a picture `k` times as big (a preview at a fraction of the output): widths scale, the rest stays. */
export function scaleLineStyle(style: LineStyle, k: number): LineStyle {
  return { ...style, widthVisible: style.widthVisible * k, widthHidden: style.widthHidden * k };
}

/** The pen width of a class, pixels. */
export function penWidth(style: LineStyle, cls: LineClass): number {
  if (cls === 'HIDDEN') return style.widthHidden;
  return cls === 'SILHOUETTE' && style.heavySilhouette ? style.widthVisible * SILHOUETTE_FACTOR : style.widthVisible;
}

// ---------------------------------------------------------------------------------------------------- the view

/** A camera as the drawing sees it: its frame and how it projects onto an image of `width` x `height` pixels. */
export interface LineView {
  eye: Vec3;
  right: Vec3;
  up: Vec3;
  forward: Vec3;
  ortho: boolean;
  /** Perspective: the tangents of the half field of view across and up. */
  tanX: number;
  tanY: number;
  /** Orthographic: the half width and height of the view, millimetres. */
  halfW: number;
  halfH: number;
  /** Nearest depth drawn (perspective), millimetres. */
  near: number;
  width: number;
  height: number;
}

export function lineView(cam: CameraState, width: number, height: number): LineView {
  const aspect = width / height;
  const b = cameraBasis(cam.azimuth, cam.elevation);
  const fov = fieldOfView(cam.focalMm, aspect);
  const halfW = Math.max(cam.orthoWidth, 1e-6) / 2;
  return {
    eye: cameraPosition(cam),
    right: b.right,
    up: b.up,
    forward: b.forward,
    ortho: cam.projection === 'ORTHOGRAPHIC',
    tanX: Math.tan(fov.h / 2),
    tanY: Math.tan(fov.v / 2),
    halfW,
    halfH: halfW / aspect,
    near: Math.max(cam.clipStart, 1e-6),
    width,
    height,
  };
}

/** A world point in the camera's frame: x right, y up, z depth along the view. */
function toCamera(v: LineView, x: number, y: number, z: number, out: Float64Array, at: number): void {
  const dx = x - v.eye[0];
  const dy = y - v.eye[1];
  const dz = z - v.eye[2];
  out[at] = dx * v.right[0] + dy * v.right[1] + dz * v.right[2];
  out[at + 1] = dx * v.up[0] + dy * v.up[1] + dz * v.up[2];
  out[at + 2] = dx * v.forward[0] + dy * v.forward[1] + dz * v.forward[2];
}

/** The pixel x of a point in the camera's frame. */
function screenX(v: LineView, cx: number, cz: number): number {
  const n = v.ortho ? cx / v.halfW : cx / cz / v.tanX;
  return (n * 0.5 + 0.5) * v.width;
}
function screenY(v: LineView, cy: number, cz: number): number {
  const n = v.ortho ? cy / v.halfH : cy / cz / v.tanY;
  return (0.5 - n * 0.5) * v.height;
}

// ---------------------------------------------------------------------------------------------------- depth

/** The nearest view depth of every pixel (`Infinity`: nothing there). */
export interface DepthBuffer {
  width: number;
  height: number;
  data: Float32Array;
  /** The triangle that is nearest in each pixel (numbered across the meshes in order; -1: none). */
  ids: Int32Array;
  ortho: boolean;
}

export function emptyDepth(width: number, height: number, ortho: boolean): DepthBuffer {
  return { width, height, data: new Float32Array(width * height).fill(Infinity), ids: new Int32Array(width * height).fill(-1), ortho };
}

/**
 * Fills `depth` with one triangle already on the screen. `v0..v2` are what interpolates linearly on the screen: 1/z in
 * perspective, z in orthographic.
 */
export function rasterTriangle(depth: DepthBuffer, x0: number, y0: number, v0: number, x1: number, y1: number, v1: number, x2: number, y2: number, v2: number, id = -1): void {
  const area = (x1 - x0) * (y2 - y0) - (x2 - x0) * (y1 - y0);
  if (!(Math.abs(area) > 1e-12)) return;
  const W = depth.width;
  const H = depth.height;
  const minX = Math.max(0, Math.floor(Math.min(x0, x1, x2) - 0.5));
  const maxX = Math.min(W - 1, Math.ceil(Math.max(x0, x1, x2) - 0.5));
  const minY = Math.max(0, Math.floor(Math.min(y0, y1, y2) - 0.5));
  const maxY = Math.min(H - 1, Math.ceil(Math.max(y0, y1, y2) - 0.5));
  const inv = 1 / area;
  const eps = -1e-6;
  const ortho = depth.ortho;
  const data = depth.data;
  for (let py = minY; py <= maxY; py++) {
    const sy = py + 0.5;
    for (let px = minX; px <= maxX; px++) {
      const sx = px + 0.5;
      const l1 = ((sx - x0) * (y2 - y0) - (x2 - x0) * (sy - y0)) * inv;
      const l2 = ((x1 - x0) * (sy - y0) - (sx - x0) * (y1 - y0)) * inv;
      const l0 = 1 - l1 - l2;
      if (l0 < eps || l1 < eps || l2 < eps) continue;
      const val = l0 * v0 + l1 * v1 + l2 * v2;
      const z = ortho ? val : 1 / val;
      const at = py * W + px;
      if (z < data[at]) {
        data[at] = z;
        depth.ids[at] = id;
      }
    }
  }
}

/** The depth buffer of the triangles of the meshes, seen from the view. */
export function rasterDepth(meshes: readonly LineMesh[], view: LineView): DepthBuffer {
  const depth = emptyDepth(view.width, view.height, view.ortho);
  const c = new Float64Array(9);
  // A polygon (at most four corners after the near cut): camera x, y, z each.
  const poly: number[] = [];
  const cut: number[] = [];
  let base = 0;
  for (const m of meshes) {
    const P = m.positions;
    const I = m.indices;
    const T = Math.floor(I.length / 3);
    const first = base;
    base += T;
    for (let t = 0; t < T; t++) {
      for (let k = 0; k < 3; k++) {
        const i = I[3 * t + k];
        toCamera(view, P[3 * i], P[3 * i + 1], P[3 * i + 2], c, 3 * k);
      }
      poly.length = 0;
      for (let k = 0; k < 9; k++) poly.push(c[k]);
      let corners = poly;
      if (!view.ortho) {
        // Cut at the near plane (Sutherland-Hodgman, one plane).
        const n = view.near;
        if (c[2] < n && c[5] < n && c[8] < n) continue;
        if (c[2] < n || c[5] < n || c[8] < n) {
          cut.length = 0;
          for (let k = 0; k < 3; k++) {
            const a = 3 * k;
            const b = 3 * ((k + 1) % 3);
            const ina = poly[a + 2] >= n;
            const inb = poly[b + 2] >= n;
            if (ina) cut.push(poly[a], poly[a + 1], poly[a + 2]);
            if (ina !== inb) {
              const s = (n - poly[a + 2]) / (poly[b + 2] - poly[a + 2]);
              cut.push(poly[a] + s * (poly[b] - poly[a]), poly[a + 1] + s * (poly[b + 1] - poly[a + 1]), n);
            }
          }
          corners = cut;
        }
      }
      const N = corners.length / 3;
      for (let k = 1; k + 1 < N; k++) {
        const a = 0;
        const b = 3 * k;
        const d = 3 * (k + 1);
        const za = corners[a + 2];
        const zb = corners[b + 2];
        const zd = corners[d + 2];
        rasterTriangle(
          depth,
          screenX(view, corners[a], za),
          screenY(view, corners[a + 1], za),
          view.ortho ? za : 1 / za,
          screenX(view, corners[b], zb),
          screenY(view, corners[b + 1], zb),
          view.ortho ? zb : 1 / zb,
          screenX(view, corners[d], zd),
          screenY(view, corners[d + 1], zd),
          view.ortho ? zd : 1 / zd,
          first + t,
        );
      }
    }
  }
  return depth;
}

// ---------------------------------------------------------------------------------------------------- classification

/** An edge on the screen: pixels, and the view depth of each end. */
export interface ProjectedSegment {
  x0: number;
  y0: number;
  z0: number;
  x1: number;
  y1: number;
  z1: number;
}

/** A stretch of a segment, as fractions of its screen length, and whether it is in view. */
export interface Stretch {
  t0: number;
  t1: number;
  visible: boolean;
}

/** The depth, relative to the depth itself, an edge may lie behind the surface it is on and still be visible. */
export const DEPTH_BIAS = 0.003;
/** A hidden stretch shorter than this many pixels with visible ones on both sides is taken as visible. */
export const MIN_HIDDEN_RUN = 4;
/** An edge with a side whose normal is within this cosine of square to the view is at a grazing angle to it. */
export const GRAZING = 0.35;

/**
 * Splits a projected segment into the stretches that are in view and those that are behind something, by sampling the
 * depth buffer about once a pixel along it. The surface under a pixel is taken as the farthest one in the 3x3 pixels
 * around it (an edge on a silhouette sits beside the background, and an edge on a surface slanted to the view can be
 * off by a pixel's worth of depth), and the edge is visible when it is not farther than that plus the bias. A lone
 * sample that disagrees with both neighbours is the other way round (a pixel's noise).
 */
export function classifySegment(depth: DepthBuffer, s: ProjectedSegment, bias: number = DEPTH_BIAS, own: readonly number[] = [], grazing = false): Stretch[] {
  const len = Math.hypot(s.x1 - s.x0, s.y1 - s.y0);
  const n = Math.max(1, Math.min(8192, Math.ceil(len)));
  const W = depth.width;
  const H = depth.height;
  const seen: boolean[] = new Array<boolean>(n);
  for (let i = 0; i < n; i++) {
    const t = (i + 0.5) / n;
    const x = s.x0 + t * (s.x1 - s.x0);
    const y = s.y0 + t * (s.y1 - s.y0);
    const px = Math.floor(x);
    const py = Math.floor(y);
    if (px < 0 || py < 0 || px >= W || py >= H) {
      seen[i] = true;
      continue;
    }
    const z = depth.ortho ? s.z0 + t * (s.z1 - s.z0) : 1 / ((1 - t) / s.z0 + t / s.z1);
    const ownDepth = depth.data[py * W + px];
    // Nothing there: the edge is on the outline or off the model. Otherwise the farthest surface of the pixels around.
    if (ownDepth === Infinity) {
      seen[i] = true;
      continue;
    }
    let surface = ownDepth;
    let nearest = ownDepth;
    let onOwn = false;
    // An edge that lies at a grazing angle to its own surface (a silhouette, a crease seen edge-on) sits where the
    // depth changes fastest, so it looks two pixels around and allows for the depth that changes across them.
    const r = grazing ? 2 : 1;
    for (let dy = -r; dy <= r; dy++) {
      const yy = py + dy;
      if (yy < 0 || yy >= H) continue;
      for (let dx = -r; dx <= r; dx++) {
        const xx = px + dx;
        if (xx < 0 || xx >= W) continue;
        const d = depth.data[yy * W + xx];
        if (d !== Infinity) {
          if (d > surface) surface = d;
          if (d < nearest) nearest = d;
        }
        // The edge's own triangles in front of it: it is on its own surface, whatever the slope there makes of the depth.
        if (own.length > 0 && own.includes(depth.ids[yy * W + xx])) onOwn = true;
      }
    }
    const slack = grazing ? surface - nearest : 0;
    seen[i] = onOwn || z <= surface + slack + bias * Math.abs(z) + 1e-6;
  }
  const smooth = seen.slice();
  for (let i = 1; i + 1 < n; i++) if (seen[i - 1] === seen[i + 1] && seen[i] !== seen[i - 1]) smooth[i] = seen[i - 1];
  // A hidden stretch of a few pixels between two visible ones is a grazing surface's noise, not something in front.
  for (let i = 1; i < n; ) {
    if (smooth[i] || !smooth[i - 1]) {
      i++;
      continue;
    }
    let j = i;
    while (j < n && !smooth[j]) j++;
    if (j < n && j - i < MIN_HIDDEN_RUN) for (let k = i; k < j; k++) smooth[k] = true;
    i = j;
  }
  // A stretch of a few pixels at either end of the segment that disagrees with what follows it is the corner where the
  // edge meets an outline, where the pixel under it is half one surface and half another: it takes the state of its neighbour.
  const tail = 5;
  let head = 1;
  while (head < n && smooth[head] === smooth[0]) head++;
  if (head < n && head < tail) for (let i = 0; i < head; i++) smooth[i] = smooth[head];
  let back = n - 2;
  while (back >= 0 && smooth[back] === smooth[n - 1]) back--;
  if (back >= 0 && n - 1 - back < tail) for (let i = back + 1; i < n; i++) smooth[i] = smooth[back];
  const out: Stretch[] = [];
  let start = 0;
  for (let i = 1; i <= n; i++) {
    if (i === n || smooth[i] !== smooth[start]) {
      out.push({ t0: start / n, t1: i / n, visible: smooth[start] });
      start = i;
    }
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------- the drawing

export type LineClass = 'VISIBLE' | 'HIDDEN' | 'SILHOUETTE';

export interface LineSegment {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  cls: LineClass;
}

/** The result: segments in the pixel frame of an image of `width` x `height`. */
export interface LineDrawing {
  width: number;
  height: number;
  segments: LineSegment[];
}

const edgeCache = new Map<string, FeatureEdges>();
const EDGE_CACHE_MAX = 64;

/** The edges of a mesh, kept while the mesh has a key (a part of the scene with its matrix). */
function edgesOf(mesh: LineMesh): FeatureEdges {
  if (!mesh.key) return extractEdges(mesh);
  const have = edgeCache.get(mesh.key);
  if (have) return have;
  const made = extractEdges(mesh);
  if (edgeCache.size >= EDGE_CACHE_MAX) edgeCache.delete(edgeCache.keys().next().value as string);
  edgeCache.set(mesh.key, made);
  return made;
}

/** Builds the line drawing of the meshes from a camera, at `width` x `height` pixels. */
export function buildLineDrawing(meshes: readonly LineMesh[], cam: CameraState, width: number, height: number, style: LineStyle = DEFAULT_LINE_STYLE, bias: number = DEPTH_BIAS): LineDrawing {
  const W = Math.max(1, Math.round(width));
  const H = Math.max(1, Math.round(height));
  const view = lineView(cam, W, H);
  const depth = rasterDepth(meshes, view);
  const raw: LineSegment[] = [];
  const ca = new Float64Array(3);
  const cb = new Float64Array(3);
  const toEye: Vec3 = [-view.forward[0], -view.forward[1], -view.forward[2]];
  let base = 0;
  for (const mesh of meshes) {
    const edges = edgesOf(mesh);
    const first = base;
    base += Math.floor(mesh.indices.length / 3);
    for (let e = 0; e < edges.count; e++) {
      const kind = edges.kind[e];
      let feature: boolean;
      if (kind & EDGE_BORDER) feature = style.borders;
      else if (kind & EDGE_NONMANIFOLD) feature = style.creases;
      else feature = (!!(kind & EDGE_FACE) && style.faceBorders) || (style.creases && edges.angle[e] >= style.creaseDeg);
      if (!view.ortho) {
        toEye[0] = view.eye[0] - edges.a[3 * e];
        toEye[1] = view.eye[1] - edges.a[3 * e + 1];
        toEye[2] = view.eye[2] - edges.a[3 * e + 2];
      }
      const isSilhouette = silhouetteOf(edges, e, toEye);
      const silhouette = style.silhouettes && isSilhouette;
      if (!feature && !silhouette) continue;
      // Either side of the edge nearly edge-on to the eye: the edge is at a grazing angle to its own surface.
      const vl = Math.hypot(toEye[0], toEye[1], toEye[2]) || 1;
      const s0 = Math.abs(edges.n0[3 * e] * toEye[0] + edges.n0[3 * e + 1] * toEye[1] + edges.n0[3 * e + 2] * toEye[2]) / vl;
      const s1 = Math.abs(edges.n1[3 * e] * toEye[0] + edges.n1[3 * e + 1] * toEye[1] + edges.n1[3 * e + 2] * toEye[2]) / vl;
      const grazing = isSilhouette || Math.min(s0, s1) < GRAZING;
      toCamera(view, edges.a[3 * e], edges.a[3 * e + 1], edges.a[3 * e + 2], ca, 0);
      toCamera(view, edges.b[3 * e], edges.b[3 * e + 1], edges.b[3 * e + 2], cb, 0);
      let ax = ca[0];
      let ay = ca[1];
      let az = ca[2];
      let bx = cb[0];
      let by = cb[1];
      let bz = cb[2];
      if (!view.ortho) {
        const n = view.near;
        if (az < n && bz < n) continue;
        if (az < n) {
          const s = (n - az) / (bz - az);
          ax += s * (bx - ax);
          ay += s * (by - ay);
          az = n;
        } else if (bz < n) {
          const s = (n - bz) / (az - bz);
          bx += s * (ax - bx);
          by += s * (ay - by);
          bz = n;
        }
      }
      const seg: ProjectedSegment = { x0: screenX(view, ax, az), y0: screenY(view, ay, az), z0: az, x1: screenX(view, bx, bz), y1: screenY(view, by, bz), z1: bz };
      // Entirely off the image: nothing to draw.
      if ((seg.x0 < 0 && seg.x1 < 0) || (seg.y0 < 0 && seg.y1 < 0) || (seg.x0 > W && seg.x1 > W) || (seg.y0 > H && seg.y1 > H)) continue;
      for (const st of classifySegment(depth, seg, bias, edges.tri1[e] >= 0 ? [first + edges.tri0[e], first + edges.tri1[e]] : [first + edges.tri0[e]], grazing)) {
        if (!st.visible && style.hidden === 'REMOVED') continue;
        const cls: LineClass = !st.visible ? 'HIDDEN' : silhouette ? 'SILHOUETTE' : 'VISIBLE';
        raw.push({
          x0: seg.x0 + st.t0 * (seg.x1 - seg.x0),
          y0: seg.y0 + st.t0 * (seg.y1 - seg.y0),
          x1: seg.x0 + st.t1 * (seg.x1 - seg.x0),
          y1: seg.y0 + st.t1 * (seg.y1 - seg.y0),
          cls,
        });
      }
    }
  }
  return { width: W, height: H, segments: mergeSegments(raw) };
}

// ---------------------------------------------------------------------------------------------------- merging

/** The point the merge checks against its chord: closer than this many pixels it is on the line. */
export const MERGE_TOLERANCE = 0.02;

/**
 * Joins the segments of the same class that meet end to end along one straight line into one: where exactly two meet at
 * a point, and the point is within `MERGE_TOLERANCE` pixels of the line between their other ends, between them. The
 * test is against the joined chord, not the neighbour, so a long gentle curve of many facets does not drift into a line.
 */
export function mergeSegments(input: readonly LineSegment[]): LineSegment[] {
  const segs = input.map((s) => ({ ...s }));
  const alive = new Uint8Array(segs.length).fill(1);
  const key = (x: number, y: number): string => `${Math.round(x * 50)},${Math.round(y * 50)}`;
  for (let pass = 0; pass < 64; pass++) {
    const at = new Map<string, number[]>();
    for (let i = 0; i < segs.length; i++) {
      if (!alive[i]) continue;
      for (const k of [key(segs[i].x0, segs[i].y0), key(segs[i].x1, segs[i].y1)]) {
        const l = at.get(k);
        if (l) l.push(i);
        else at.set(k, [i]);
      }
    }
    const touched = new Uint8Array(segs.length);
    let merged = 0;
    for (const list of at.values()) {
      if (list.length !== 2) continue;
      const [i, j] = list;
      if (i === j || touched[i] || touched[j] || segs[i].cls !== segs[j].cls) continue;
      const a = segs[i];
      const b = segs[j];
      // The shared end: the pair of ends (one of each) that are closest.
      const ends = [
        [a.x0, a.y0, a.x1, a.y1],
        [a.x1, a.y1, a.x0, a.y0],
      ];
      const others = [
        [b.x0, b.y0, b.x1, b.y1],
        [b.x1, b.y1, b.x0, b.y0],
      ];
      let best: { px: number; py: number; mx: number; my: number; qx: number; qy: number } | null = null;
      let bestD = Infinity;
      for (const [ax, ay, ox, oy] of ends) {
        for (const [bx, by, qx, qy] of others) {
          const d = Math.hypot(ax - bx, ay - by);
          if (d < bestD) {
            bestD = d;
            best = { px: ox, py: oy, mx: (ax + bx) / 2, my: (ay + by) / 2, qx, qy };
          }
        }
      }
      if (!best) continue;
      const cx = best.qx - best.px;
      const cy = best.qy - best.py;
      const cl = Math.hypot(cx, cy);
      if (!(cl > 1e-9)) continue;
      const along = ((best.mx - best.px) * cx + (best.my - best.py) * cy) / (cl * cl);
      const off = Math.abs((best.mx - best.px) * cy - (best.my - best.py) * cx) / cl;
      if (along <= 0 || along >= 1 || off > MERGE_TOLERANCE) continue;
      a.x0 = best.px;
      a.y0 = best.py;
      a.x1 = best.qx;
      a.y1 = best.qy;
      alive[j] = 0;
      touched[i] = 1;
      touched[j] = 1;
      merged++;
    }
    if (merged === 0) break;
  }
  return segs.filter((_, i) => alive[i] === 1);
}

/** Runs of connected segments as polylines (points in order), for a path: each continues the last while it starts where it ended. */
export function polylines(segments: readonly LineSegment[]): number[][] {
  const out: number[][] = [];
  let cur: number[] | null = null;
  for (const s of segments) {
    if (cur && Math.abs(cur[cur.length - 2] - s.x0) < 1e-6 && Math.abs(cur[cur.length - 1] - s.y0) < 1e-6) {
      cur.push(s.x1, s.y1);
    } else {
      cur = [s.x0, s.y0, s.x1, s.y1];
      out.push(cur);
    }
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------- SVG

const num = (n: number): string => String(Math.round(n * 100) / 100);

/** One path's data for a set of polylines. */
export function pathData(lines: readonly number[][]): string {
  const parts: string[] = [];
  for (const p of lines) {
    parts.push(`M${num(p[0])} ${num(p[1])}`);
    for (let i = 2; i < p.length; i += 2) parts.push(`L${num(p[i])} ${num(p[i + 1])}`);
  }
  return parts.join('');
}

/**
 * The drawing as an SVG document in the camera's frame (its viewBox is the image in pixels): the paper, then the groups
 * `hidden`, `visible` and `silhouette`, each with its paths. A group with nothing in it is left out.
 */
export function lineDrawingSvg(d: LineDrawing, style: LineStyle = DEFAULT_LINE_STYLE, title = ''): string {
  const { ink, paper } = lineColours(style.theme);
  const group = (id: string, cls: LineClass, attrs: string): string => {
    const lines = polylines(d.segments.filter((s) => s.cls === cls));
    if (lines.length === 0) return '';
    return `<g id="${id}" fill="none" stroke="${ink}" stroke-width="${num(penWidth(style, cls))}" stroke-linecap="round" stroke-linejoin="round"${attrs}><path d="${pathData(lines)}"/></g>`;
  };
  const hiddenAttrs = style.hidden === 'DASHED' ? ` stroke-dasharray="${dashFor(style.widthHidden).join(' ')}" stroke-opacity="${DASHED_OPACITY}"` : ` stroke-opacity="${FAINT_OPACITY}"`;
  const body = [
    style.transparent ? '' : `<rect id="paper" width="${d.width}" height="${d.height}" fill="${paper}"/>`,
    style.hidden === 'REMOVED' ? '' : group('hidden', 'HIDDEN', hiddenAttrs),
    group('visible', 'VISIBLE', ''),
    group('silhouette', 'SILHOUETTE', ''),
  ].filter((x) => x !== '');
  const head = `<svg xmlns="http://www.w3.org/2000/svg" width="${d.width}" height="${d.height}" viewBox="0 0 ${d.width} ${d.height}">`;
  const name = title ? `<title>${title.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')}</title>` : '';
  return `<?xml version="1.0" encoding="UTF-8"?>\n${head}${name}\n${body.join('\n')}\n</svg>\n`;
}

// ---------------------------------------------------------------------------------------------------- the scene

/** The camera a line drawing is made from: the chosen camera, or the active one. */
export function lineCamera(state: ProjectState, cameraId: string | null): CameraState {
  return (cameraId ? state.camera.cameras[cameraId] : undefined) ?? state.camera.cameras[state.camera.active];
}

/** The meshes of the product's visible parts in world space, with the CAD faces of each. */
export function sceneLineMeshes(state: ProjectState): LineMesh[] {
  const out: LineMesh[] = [];
  const cache = new Map<NodeId, Mat4>();
  for (const id of productParts(state, true)) {
    const node = state.scene.nodes[id];
    const data = node?.mesh ? getMesh(node.mesh.id) : undefined;
    if (!node || !node.mesh || !data) continue;
    const m = worldMatrix(state, id, cache);
    const V = Math.floor(data.positions.length / 3);
    const positions = new Float32Array(3 * V);
    for (let v = 0; v < V; v++) {
      const p = transformPoint(m, [data.positions[3 * v], data.positions[3 * v + 1], data.positions[3 * v + 2]]);
      positions[3 * v] = p[0];
      positions[3 * v + 1] = p[1];
      positions[3 * v + 2] = p[2];
    }
    const T = Math.floor(data.indices.length / 3);
    const runs = coveringRanges(node.faceRanges, T);
    let faceIds: Int32Array | undefined;
    if (runs && runs.length >= 2) {
      faceIds = new Int32Array(T);
      runs.forEach((r, k) => faceIds!.fill(k, r.start, r.start + r.count));
    }
    out.push({ positions, indices: data.indices, ...(faceIds ? { faceIds } : {}), key: `${node.mesh.id}|${m.map((x) => Math.round(x * 1e4)).join(',')}|${runs ? runs.length : 0}` });
  }
  return out;
}
