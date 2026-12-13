// The parametric room (phase K2, INTERIORS.md §3.2): the data of a `ROOM` node, the geometry it makes and the portals
// its openings are. Pure and deterministic: nothing here depends on anything but the spec.
//
// A room is a GROUP whose children are its surfaces, each a PART with its own mesh and its own material: the floor,
// the ceiling, the four walls (the front one is -Y, the back one +Y, the left one -X, the right one +X), the skirting,
// the window glass, the exterior view and, in the cyclorama variant, the infinity sweep. Every mesh is in the room's
// own space (millimetres, Z up), centred on the room's bounds, so the group's origin is the centre of the room.
//
// The room is a closed shell of one-sided surfaces: the normals of every wall, the floor and the ceiling point INTO the
// room. An opening is a hole in its wall (a door is only the hole; a window is the hole with a pane of thin glass in
// it). The walls are cut in columns: the breaks of the wall are the ends of its openings, and a column that meets no
// opening is a single quad from floor to ceiling, so the vertical corners of the room are never split and the
// openings are kept off the ends of the wall by `EDGE_MM`. The floor and the ceiling take the break points of the
// walls as vertices of their outline, so the shell has no T-junctions: with only windows (and no door) every edge of
// the room's surfaces belongs to exactly two triangles.
//
// Each opening is also a portal (INTERIORS.md §3.3): the rectangle the sun, the sky and the environment come in by.
// `roomPortals` gives its corners and its exact area; io/rsb.ts writes them as the optional `PORT` section.

import { Builder, generatePrimitive, type PrimitiveGeometry } from './primitives';
import type { Vec3 } from './math';

export type RoomStyle = 'ROOM' | 'CYCLORAMA';
export const ROOM_STYLES: readonly RoomStyle[] = ['ROOM', 'CYCLORAMA'];

export type WallKey = 'FRONT' | 'BACK' | 'LEFT' | 'RIGHT';
export const WALL_KEYS: readonly WallKey[] = ['FRONT', 'BACK', 'LEFT', 'RIGHT'];

export type OpeningKind = 'WINDOW' | 'DOOR';
export const OPENING_KINDS: readonly OpeningKind[] = ['WINDOW', 'DOOR'];

/** The surfaces a room is made of: one part each. */
export type RoomPiece = 'FLOOR' | 'CEILING' | 'WALL_FRONT' | 'WALL_BACK' | 'WALL_LEFT' | 'WALL_RIGHT' | 'SKIRTING' | 'GLASS' | 'VIEW' | 'SWEEP';
export const ROOM_PIECES: readonly RoomPiece[] = ['FLOOR', 'CEILING', 'WALL_FRONT', 'WALL_BACK', 'WALL_LEFT', 'WALL_RIGHT', 'SKIRTING', 'GLASS', 'VIEW', 'SWEEP'];

/** The surfaces the inspector offers a material for; the walls are one choice for the four. */
export type RoomSurface = 'FLOOR' | 'WALLS' | 'CEILING' | 'SKIRTING' | 'GLASS';
export const ROOM_SURFACES: readonly RoomSurface[] = ['FLOOR', 'WALLS', 'CEILING', 'SKIRTING', 'GLASS'];

/** The pieces a surface is. */
export function piecesOfSurface(surface: RoomSurface): RoomPiece[] {
  return surface === 'WALLS' ? ['WALL_FRONT', 'WALL_BACK', 'WALL_LEFT', 'WALL_RIGHT'] : [surface];
}

/** The piece of a wall. */
export const wallPiece = (wall: WallKey): RoomPiece => `WALL_${wall}` as RoomPiece;

export interface RoomOpening {
  /** Stable inside the room (`o1`, `o2`...): what the handles and the portals name. */
  id: string;
  kind: OpeningKind;
  wall: WallKey;
  /** Where its centre is along the wall, mm from the middle of the wall, in the wall's own direction (`wallFrame`). */
  at: number;
  width: number;
  height: number;
  /** Height of its lower edge over the floor, mm (a door's is 0). */
  sill: number;
  /** The opening lets the sun, the sky and the environment in (an engine of K4 samples it). */
  portal: boolean;
}

/** The exterior view (INTERIORS.md §3.3): an image on a plane behind each window. */
export interface RoomView {
  on: boolean;
  /** One large plane per wall at `distance` (the view shifts as the camera moves) instead of one flush plane per window. */
  parallax: boolean;
  /** How far outside the wall the plane of the view stands, mm. */
  distance: number;
}

export interface RoomSpec {
  style: RoomStyle;
  /** Along X, depth along Y, height along Z; mm. */
  width: number;
  depth: number;
  height: number;
  /** Height of the skirting board, mm (0: none). */
  skirting: number;
  /** CYCLORAMA: the radius of the curve between the floor and the wall, mm. */
  curve: number;
  openings: RoomOpening[];
  view: RoomView;
}

// ---------------------------------------------------------------------------
// Limits, defaults and normalisation
// ---------------------------------------------------------------------------

export const ROOM_SIZE_MIN = 500;
export const ROOM_SIZE_MAX = 100000;
/** An opening keeps this far from the ends of its wall, mm. */
export const EDGE_MM = 20;
/** The smallest side of an opening, mm. */
export const OPENING_MIN_MM = 100;
/** Thickness of the skirting board, mm. */
export const SKIRTING_DEPTH_MM = 15;
export const SKIRTING_MAX_MM = 500;
/** How far behind the wall the flush view plane stands, mm. */
export const FLUSH_VIEW_MM = 60;
export const VIEW_DISTANCE_MIN = 500;
export const VIEW_DISTANCE_MAX = 100000;

const r4 = (v: number): number => Math.round(v * 1e4) / 1e4;
const num = (v: unknown, fallback: number): number => (typeof v === 'number' && Number.isFinite(v) ? v : fallback);
const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

/** A new room: 5 × 4 × 2.7 m with a window in the back wall. */
export function defaultRoom(): RoomSpec {
  return {
    style: 'ROOM',
    width: 5000,
    depth: 4000,
    height: 2700,
    skirting: 80,
    curve: 800,
    openings: [{ id: 'o1', kind: 'WINDOW', wall: 'BACK', at: 0, width: 1600, height: 1300, sill: 900, portal: true }],
    view: { on: false, parallax: true, distance: 6000 },
  };
}

/** The default measures of a new opening of a kind (a door stands on the floor). */
export function defaultOpening(kind: OpeningKind): Pick<RoomOpening, 'width' | 'height' | 'sill'> {
  return kind === 'DOOR' ? { width: 900, height: 2100, sill: 0 } : { width: 1600, height: 1300, sill: 900 };
}

/** Length of a wall, mm. */
export function wallLength(spec: Pick<RoomSpec, 'width' | 'depth'>, wall: WallKey): number {
  return wall === 'FRONT' || wall === 'BACK' ? spec.width : spec.depth;
}

/** The ends of an opening along its wall, mm from the wall's start (`wallFrame`). */
export function openingSpan(spec: Pick<RoomSpec, 'width' | 'depth'>, o: Pick<RoomOpening, 'wall' | 'at' | 'width'>): [number, number] {
  const c = wallLength(spec, o.wall) / 2 + o.at;
  return [c - o.width / 2, c + o.width / 2];
}

/** Two openings of the same wall share some of their area (touching edges do not). */
export function openingsOverlap(spec: Pick<RoomSpec, 'width' | 'depth'>, a: RoomOpening, b: RoomOpening): boolean {
  if (a.wall !== b.wall) return false;
  const [a0, a1] = openingSpan(spec, a);
  const [b0, b1] = openingSpan(spec, b);
  return a0 < b1 && b0 < a1 && a.sill < b.sill + b.height && b.sill < a.sill + a.height;
}

/** An opening brought inside its wall: its sides, its place and its sill within what the room allows. */
export function fitOpening(spec: Pick<RoomSpec, 'width' | 'depth' | 'height'>, o: RoomOpening): RoomOpening {
  const L = wallLength(spec, o.wall);
  const width = r4(clamp(num(o.width, 900), OPENING_MIN_MM, Math.max(OPENING_MIN_MM, L - 2 * EDGE_MM)));
  const height = r4(clamp(num(o.height, 1200), OPENING_MIN_MM, spec.height));
  const room = L / 2 - EDGE_MM - width / 2;
  const at = r4(clamp(num(o.at, 0), -room, room));
  const sill = r4(clamp(num(o.sill, 0), 0, spec.height - height));
  return { ...o, at, width, height, sill };
}

/** A spec made valid: every measure within its range, openings inside their walls and not on one another. */
export function normalizeRoom(raw: unknown): RoomSpec {
  const d = defaultRoom();
  const src = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const style: RoomStyle = src.style === 'CYCLORAMA' ? 'CYCLORAMA' : 'ROOM';
  const width = r4(clamp(num(src.width, d.width), ROOM_SIZE_MIN, ROOM_SIZE_MAX));
  const depth = r4(clamp(num(src.depth, d.depth), ROOM_SIZE_MIN, ROOM_SIZE_MAX));
  const height = r4(clamp(num(src.height, d.height), ROOM_SIZE_MIN, ROOM_SIZE_MAX));
  const skirting = r4(clamp(num(src.skirting, d.skirting), 0, Math.min(SKIRTING_MAX_MM, height / 2)));
  const curve = r4(clamp(num(src.curve, d.curve), 0, Math.min(depth, height)));
  const v = (src.view && typeof src.view === 'object' ? src.view : {}) as Record<string, unknown>;
  const view: RoomView = {
    on: v.on === true,
    parallax: v.parallax !== false,
    distance: r4(clamp(num(v.distance, d.view.distance), VIEW_DISTANCE_MIN, VIEW_DISTANCE_MAX)),
  };
  const spec: RoomSpec = { style, width, depth, height, skirting, curve, openings: [], view };
  const list = Array.isArray(src.openings) ? src.openings : [];
  const seen = new Set<string>();
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const o = item as Record<string, unknown>;
    const wall = WALL_KEYS.find((w) => w === o.wall);
    const kind = OPENING_KINDS.find((k) => k === o.kind);
    if (!wall || !kind || typeof o.id !== 'string' || o.id === '' || seen.has(o.id)) continue;
    const dflt = defaultOpening(kind);
    const fitted = fitOpening(spec, {
      id: o.id,
      kind,
      wall,
      at: num(o.at, 0),
      width: num(o.width, dflt.width),
      height: num(o.height, dflt.height),
      sill: num(o.sill, dflt.sill),
      portal: typeof o.portal === 'boolean' ? o.portal : kind === 'WINDOW',
    });
    if (spec.openings.some((x) => openingsOverlap(spec, x, fitted))) continue;
    seen.add(o.id);
    spec.openings.push(fitted);
  }
  return spec;
}

export function sameRoom(a: RoomSpec, b: RoomSpec): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** The id for a new opening: the first `oN` not in use. */
export function nextOpeningId(spec: Pick<RoomSpec, 'openings'>): string {
  for (let i = 1; ; i++) if (!spec.openings.some((o) => o.id === `o${i}`)) return `o${i}`;
}

/** The pieces a spec makes, in the order of `ROOM_PIECES`. */
export function piecesOf(spec: RoomSpec): RoomPiece[] {
  if (spec.style === 'CYCLORAMA') return ['SWEEP'];
  const out: RoomPiece[] = ['FLOOR', 'CEILING', 'WALL_FRONT', 'WALL_BACK', 'WALL_LEFT', 'WALL_RIGHT'];
  if (spec.skirting > 0) out.push('SKIRTING');
  if (spec.openings.some((o) => o.kind === 'WINDOW')) out.push('GLASS');
  if (spec.view.on && spec.openings.some((o) => o.kind === 'WINDOW')) out.push('VIEW');
  return out;
}

/** The size of the bounding box of the room, mm (what the measures promise). */
export function roomExtent(spec: Pick<RoomSpec, 'width' | 'depth' | 'height'>): Vec3 {
  return [spec.width, spec.depth, spec.height];
}

// ---------------------------------------------------------------------------
// Walls
// ---------------------------------------------------------------------------

export interface WallFrame {
  /** The start of the wall at the floor, in the room's space. */
  origin: Vec3;
  /** Its direction, horizontal and unit; `along × Z` is the inward normal. */
  along: Vec3;
  /** Pointing into the room. */
  normal: Vec3;
  length: number;
}

/** The frame of a wall: a point of it is `origin + along * s + Z * z`. */
export function wallFrame(spec: Pick<RoomSpec, 'width' | 'depth' | 'height'>, wall: WallKey): WallFrame {
  const hx = spec.width / 2;
  const hy = spec.depth / 2;
  const z = -spec.height / 2;
  switch (wall) {
    case 'BACK':
      return { origin: [-hx, hy, z], along: [1, 0, 0], normal: [0, -1, 0], length: spec.width };
    case 'FRONT':
      return { origin: [hx, -hy, z], along: [-1, 0, 0], normal: [0, 1, 0], length: spec.width };
    case 'RIGHT':
      return { origin: [hx, hy, z], along: [0, -1, 0], normal: [-1, 0, 0], length: spec.depth };
    default:
      return { origin: [-hx, -hy, z], along: [0, 1, 0], normal: [1, 0, 0], length: spec.depth };
  }
}

/** A point of a wall, `s` along it and `z` up from the floor. */
export function wallPoint(f: WallFrame, s: number, z: number): Vec3 {
  return [f.origin[0] + f.along[0] * s, f.origin[1] + f.along[1] * s, f.origin[2] + z];
}

/** The openings of a wall, in order along it. */
function wallOpenings(spec: RoomSpec, wall: WallKey): RoomOpening[] {
  return spec.openings.filter((o) => o.wall === wall).sort((a, b) => openingSpan(spec, a)[0] - openingSpan(spec, b)[0]);
}

/** The places along a wall where its columns break: its two ends and the ends of every opening, ascending. */
function wallBreaks(spec: RoomSpec, wall: WallKey): number[] {
  const set = new Set<number>([0, wallLength(spec, wall)]);
  for (const o of wallOpenings(spec, wall)) for (const s of openingSpan(spec, o)) set.add(s);
  return [...set].sort((a, b) => a - b);
}

/** Pieces of the wall left by the openings of a column: the runs of height the column keeps. */
function columnRuns(spec: RoomSpec, ops: readonly RoomOpening[], s0: number, s1: number): [number, number][] {
  const inside = ops.filter((o) => {
    const [a, b] = openingSpan(spec, o);
    return a <= s0 && b >= s1;
  });
  inside.sort((a, b) => a.sill - b.sill);
  const out: [number, number][] = [];
  let cursor = 0;
  for (const o of inside) {
    if (o.sill > cursor) out.push([cursor, o.sill]);
    cursor = Math.max(cursor, o.sill + o.height);
  }
  if (cursor < spec.height) out.push([cursor, spec.height]);
  return out;
}

function buildWall(spec: RoomSpec, wall: WallKey): PrimitiveGeometry {
  const f = wallFrame(spec, wall);
  const B = new Builder(Math.max(spec.width, spec.depth, spec.height));
  const ops = wallOpenings(spec, wall);
  const breaks = wallBreaks(spec, wall);
  const n = f.normal;
  const H = spec.height;
  B.begin(`wall.${wall.toLowerCase()}`);
  const vert = (s: number, z: number): number => {
    const p = wallPoint(f, s, z);
    return B.v(p[0], p[1], p[2], n[0], n[1], n[2], s / f.length, z / H);
  };
  const runs = breaks.slice(0, -1).map((s0, i) => columnRuns(spec, ops, s0, breaks[i + 1]));
  // The heights at which the columns on either side of a break change: every one of them is a vertex of both columns'
  // sides there, so the wall has no T-junction where a window's column meets the next.
  const shared = breaks.map((_, i) => {
    if (i === 0 || i === breaks.length - 1) return [] as number[];
    return [...new Set([...runs[i - 1], ...runs[i]].flat())].sort((a, b) => a - b);
  });
  for (let i = 0; i < runs.length; i++) {
    const [s0, s1] = [breaks[i], breaks[i + 1]];
    for (const [z0, z1] of runs[i]) {
      const inside = (zs: number[]) => zs.filter((z) => z > z0 && z < z1);
      const left = inside(shared[i]);
      const right = inside(shared[i + 1]);
      if (left.length === 0 && right.length === 0) {
        B.quad(vert(s0, z0), vert(s1, z0), vert(s1, z1), vert(s0, z1));
        continue;
      }
      // Counter-clockwise: along the bottom, up the right side, back along the top, down the left side.
      const ring = [vert(s0, z0), vert(s1, z0), ...right.map((z) => vert(s1, z)), vert(s1, z1), vert(s0, z1), ...[...left].reverse().map((z) => vert(s0, z))];
      const centre = vert((s0 + s1) / 2, (z0 + z1) / 2);
      for (let k = 0; k < ring.length; k++) B.tri(centre, ring[k], ring[(k + 1) % ring.length]);
    }
  }
  return B.finish();
}

// ---------------------------------------------------------------------------
// Floor and ceiling
// ---------------------------------------------------------------------------

/** The outline of the room seen from above, counter-clockwise: the corners and every break of the walls. */
function outline(spec: RoomSpec): [number, number][] {
  const pts: [number, number][] = [];
  for (const wall of ['FRONT', 'RIGHT', 'BACK', 'LEFT'] as const) {
    const f = wallFrame(spec, wall);
    const breaks = wallBreaks(spec, wall);
    // Counter-clockwise from above runs every wall from its far end to its start, so `s` falls.
    for (let i = breaks.length - 1; i >= 1; i--) {
      const p = wallPoint(f, breaks[i], 0);
      pts.push([p[0], p[1]]);
    }
  }
  return pts;
}

function buildPlane(spec: RoomSpec, up: boolean): PrimitiveGeometry {
  const B = new Builder(Math.max(spec.width, spec.depth, spec.height));
  const z = up ? -spec.height / 2 : spec.height / 2;
  const nz = up ? 1 : -1;
  B.begin(up ? 'floor' : 'ceiling');
  const vert = (x: number, y: number): number => B.v(x, y, z, 0, 0, nz, (x + spec.width / 2) / spec.width, (y + spec.depth / 2) / spec.depth);
  const pts = outline(spec);
  if (pts.length === 4) {
    const [a, b, c, d] = pts.map((p) => vert(p[0], p[1]));
    B.quad(a, b, c, d);
  } else {
    // A fan from the centre: the collinear points the walls break at are vertices, never a degenerate triangle.
    const centre = vert(0, 0);
    const ring = pts.map((p) => vert(p[0], p[1]));
    for (let i = 0; i < ring.length; i++) B.tri(centre, ring[i], ring[(i + 1) % ring.length]);
  }
  return B.finish();
}

// ---------------------------------------------------------------------------
// Skirting, glass and the exterior view
// ---------------------------------------------------------------------------

function buildSkirting(spec: RoomSpec): PrimitiveGeometry {
  const B = new Builder(Math.max(spec.width, spec.depth, spec.height));
  const h = spec.skirting;
  const d = SKIRTING_DEPTH_MM;
  for (const wall of WALL_KEYS) {
    const f = wallFrame(spec, wall);
    // The runs of the wall the board covers: whatever an opening that reaches below its top leaves.
    const cuts = wallOpenings(spec, wall)
      .filter((o) => o.sill < h)
      .map((o) => openingSpan(spec, o));
    let cursor = 0;
    const runs: [number, number][] = [];
    for (const [a, b] of cuts) {
      if (a > cursor) runs.push([cursor, a]);
      cursor = Math.max(cursor, b);
    }
    if (cursor < f.length) runs.push([cursor, f.length]);
    const n = f.normal;
    const at = (s: number, z: number, out: number): Vec3 => {
      const p = wallPoint(f, s, z);
      return [p[0] + n[0] * out, p[1] + n[1] * out, p[2]];
    };
    for (const [a, b] of runs) {
      B.begin(`skirting.${wall.toLowerCase()}`);
      const front = [at(a, 0, d), at(b, 0, d), at(b, h, d), at(a, h, d)].map((p, i) => B.v(p[0], p[1], p[2], n[0], n[1], n[2], i === 1 || i === 2 ? 1 : 0, i >= 2 ? 1 : 0));
      B.quad(front[0], front[1], front[2], front[3]);
      const top = [at(a, h, 0), at(b, h, 0), at(b, h, d), at(a, h, d)].map((p, i) => B.v(p[0], p[1], p[2], 0, 0, 1, i === 1 || i === 2 ? 1 : 0, i >= 2 ? 1 : 0));
      B.quad(top[0], top[1], top[2], top[3]);
      // The end of a board at a door or window is seen; at a corner it is inside the next wall's board.
      for (const [s, sign] of [[a, -1], [b, 1]] as const) {
        if ((sign < 0 && s <= 0) || (sign > 0 && s >= f.length)) continue;
        const e = [at(s, 0, 0), at(s, 0, d), at(s, h, d), at(s, h, 0)].map((p, i) => B.v(p[0], p[1], p[2], f.along[0] * sign, f.along[1] * sign, 0, i === 1 || i === 2 ? 1 : 0, i >= 2 ? 1 : 0));
        B.quad(e[0], e[1], e[2], e[3]);
      }
    }
  }
  return B.finish();
}

/** The corners of an opening in the room's space: lower start, lower end, upper end, upper start (along the wall). */
export function openingCorners(spec: RoomSpec, o: RoomOpening): [Vec3, Vec3, Vec3, Vec3] {
  const f = wallFrame(spec, o.wall);
  const [s0, s1] = openingSpan(spec, o);
  return [wallPoint(f, s0, o.sill), wallPoint(f, s1, o.sill), wallPoint(f, s1, o.sill + o.height), wallPoint(f, s0, o.sill + o.height)];
}

function buildGlass(spec: RoomSpec): PrimitiveGeometry {
  const B = new Builder(Math.max(spec.width, spec.depth, spec.height));
  for (const o of spec.openings) {
    if (o.kind !== 'WINDOW') continue;
    const n = wallFrame(spec, o.wall).normal;
    B.begin(`glass.${o.id}`);
    const c = openingCorners(spec, o).map((p, i) => B.v(p[0], p[1], p[2], n[0], n[1], n[2], i === 1 || i === 2 ? 1 : 0, i >= 2 ? 1 : 0));
    B.quad(c[0], c[1], c[2], c[3]);
  }
  return B.finish();
}

function buildView(spec: RoomSpec): PrimitiveGeometry {
  const B = new Builder(Math.max(spec.width, spec.depth, spec.height, spec.view.distance));
  const flat = !spec.view.parallax;
  const plane = (wall: WallKey, name: string, s0: number, s1: number, z0: number, z1: number, out: number) => {
    const f = wallFrame(spec, wall);
    const n = f.normal;
    B.begin(name);
    const c = [wallPoint(f, s0, z0), wallPoint(f, s1, z0), wallPoint(f, s1, z1), wallPoint(f, s0, z1)].map((p, i) =>
      B.v(p[0] - n[0] * out, p[1] - n[1] * out, p[2], n[0], n[1], n[2], i === 1 || i === 2 ? 1 : 0, i >= 2 ? 1 : 0),
    );
    B.quad(c[0], c[1], c[2], c[3]);
  };
  for (const wall of WALL_KEYS) {
    const windows = wallOpenings(spec, wall).filter((o) => o.kind === 'WINDOW');
    if (windows.length === 0) continue;
    if (flat) {
      for (const o of windows) {
        const [s0, s1] = openingSpan(spec, o);
        plane(wall, `view.${o.id}`, s0, s1, o.sill, o.sill + o.height, FLUSH_VIEW_MM);
      }
      continue;
    }
    // One plane that every window of the wall looks through, wide enough for the view from anywhere in the room.
    const spans = windows.map((o) => openingSpan(spec, o));
    const reach = spec.view.distance * 0.75;
    const lo = Math.min(...windows.map((o) => o.sill));
    const hi = Math.max(...windows.map((o) => o.sill + o.height));
    plane(wall, `view.${wall.toLowerCase()}`, Math.min(...spans.map((s) => s[0])) - reach, Math.max(...spans.map((s) => s[1])) + reach, Math.max(-spec.view.distance, lo - reach), hi + reach, spec.view.distance);
  }
  return B.finish();
}

// ---------------------------------------------------------------------------
// The geometry of a room
// ---------------------------------------------------------------------------

/** The mesh of every piece of a spec. */
export function generateRoom(spec0: RoomSpec): Map<RoomPiece, PrimitiveGeometry> {
  const spec = normalizeRoom(spec0);
  const out = new Map<RoomPiece, PrimitiveGeometry>();
  if (spec.style === 'CYCLORAMA') {
    out.set('SWEEP', generatePrimitive({ kind: 'SWEEP', params: { width: spec.width, depth: spec.depth, height: spec.height, radius: spec.curve, segments: 24 } }));
    return out;
  }
  for (const piece of piecesOf(spec)) {
    switch (piece) {
      case 'FLOOR':
        out.set(piece, buildPlane(spec, true));
        break;
      case 'CEILING':
        out.set(piece, buildPlane(spec, false));
        break;
      case 'SKIRTING':
        out.set(piece, buildSkirting(spec));
        break;
      case 'GLASS':
        out.set(piece, buildGlass(spec));
        break;
      case 'VIEW':
        out.set(piece, buildView(spec));
        break;
      default:
        out.set(piece, buildWall(spec, piece.slice(5) as WallKey));
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Dragging an opening
// ---------------------------------------------------------------------------

/** Where a point of the room's space is on its wall: `s` along it and `z` up from the floor. */
export function wallCoords(spec: Pick<RoomSpec, 'width' | 'depth' | 'height'>, wall: WallKey, p: readonly number[]): { s: number; z: number } {
  const f = wallFrame(spec, wall);
  return { s: (p[0] - f.origin[0]) * f.along[0] + (p[1] - f.origin[1]) * f.along[1], z: p[2] - f.origin[2] };
}

/** The opening moved so that its centre is at (`s`, `z`) on its wall (the move handle). The reducer brings it inside the wall. */
export function movedOpening(spec: Pick<RoomSpec, 'width' | 'depth'>, o: RoomOpening, s: number, z: number): Pick<RoomOpening, 'at' | 'sill'> {
  return { at: s - wallLength(spec, o.wall) / 2, sill: z - o.height / 2 };
}

/** The opening with its upper far corner at (`s`, `z`) and its lower near corner where it was (the resize handle). */
export function resizedOpening(spec: Pick<RoomSpec, 'width' | 'depth'>, o: RoomOpening, s: number, z: number): Pick<RoomOpening, 'at' | 'width' | 'height'> {
  const [s0] = openingSpan(spec, o);
  const width = Math.max(OPENING_MIN_MM, s - s0);
  return { width, at: s0 + width / 2 - wallLength(spec, o.wall) / 2, height: Math.max(OPENING_MIN_MM, z - o.sill) };
}

// ---------------------------------------------------------------------------
// The wall on the camera's side
// ---------------------------------------------------------------------------

/**
 * The wall between the room and a camera: the one the camera stands nearest to, measured in half-sizes of the room, so a
 * long room is not always seen from its short end. `eye` is the camera's place in the room's own space (the centre is
 * the origin). Null for a cyclorama or a camera at the very centre.
 */
export function cameraSideWall(spec: Pick<RoomSpec, 'style' | 'width' | 'depth'>, eye: readonly number[]): WallKey | null {
  if (spec.style === 'CYCLORAMA') return null;
  const x = eye[0] / (spec.width / 2);
  const y = eye[1] / (spec.depth / 2);
  if (Math.abs(x) < 1e-9 && Math.abs(y) < 1e-9) return null;
  if (Math.abs(x) > Math.abs(y)) return x > 0 ? 'RIGHT' : 'LEFT';
  return y > 0 ? 'BACK' : 'FRONT';
}

// ---------------------------------------------------------------------------
// Portals
// ---------------------------------------------------------------------------

/** A rectangle the light comes in by: a corner, its two sides and where it faces. In the room's space unless said. */
export interface Portal {
  /** The opening it is (`id` of the room's opening), or `glass` for an imported room's pane. */
  id: string;
  corner: Vec3;
  /** The side along the wall, and the side up; their cross product is `normal`. */
  u: Vec3;
  v: Vec3;
  /** Unit, pointing into the room. */
  normal: Vec3;
  /** `|u × v|`, mm². */
  area: number;
}

/** The portals of a room: its openings that let light in, with the exact area of each. */
export function roomPortals(spec0: RoomSpec): Portal[] {
  const spec = normalizeRoom(spec0);
  if (spec.style === 'CYCLORAMA') return [];
  return spec.openings
    .filter((o) => o.portal)
    .map((o) => {
      const [a, b, , d] = openingCorners(spec, o);
      return { id: o.id, corner: a, u: [b[0] - a[0], b[1] - a[1], b[2] - a[2]], v: [d[0] - a[0], d[1] - a[1], d[2] - a[2]], normal: wallFrame(spec, o.wall).normal, area: o.width * o.height };
    });
}

// ---------------------------------------------------------------------------
// Mesh ids
// ---------------------------------------------------------------------------

/** Every mesh of a room starts with this. */
export const ROOM_ID_PREFIX = 'room:';

/** A short hash of what makes the geometry (djb2 of the spec's canonical text). */
export function roomHash(spec: RoomSpec): string {
  const s = JSON.stringify(spec);
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36);
}

/** The id of the mesh of a piece: `room:<owner>:<PIECE>:<hash>`. The owner is the room's node. */
export function roomMeshId(owner: string, piece: RoomPiece, spec: RoomSpec): string {
  return `${ROOM_ID_PREFIX}${owner}:${piece}:${roomHash(spec)}`;
}

/** The owner of a room mesh id, or null. */
export function roomOwner(id: string): string | null {
  const m = /^room:([^:~]+):[A-Z_]+:[0-9a-z]+$/.exec(id);
  return m ? m[1] : null;
}
