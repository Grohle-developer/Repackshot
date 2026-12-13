// The brush's rasteriser (phase E7c): strokes written into a layer's mask. Pure: no DOM, no three.
//
// Two ways to put a dab down. On the UV canvas a dab is a disc of texels. On the surface (*project paint*, as Blender
// calls it) a dab is a ball of the part's own space: every triangle the ball touches is rasterised through its UVs, and
// each texel it covers is weighted by how far the *surface point that texel stands for* is from the dab's centre. So the
// brush is round on the surface whatever the UV stretch, a stroke crosses a UV seam without a mark (each side of the
// seam is a triangle of its own, and each is rasterised), and a texel just outside a triangle is covered too (a texel
// of margin, as when baking) so that the filter never reads an unpainted texel at a seam.
//
// A stroke is a run of dabs spaced along the path (a fraction of the radius apart, so the stroke is even whatever the
// speed of the hand). It writes into a `MaskEditor`, which holds the mask as tiles, copies a tile when the stroke first
// touches it, and gives back what changed (`flush`) as the content ids the store's `paint/tiles` action takes.

import { getTile, registerTile, TILE, tilesPerRow, type PaintLayer } from './paint';
import type { MeshData } from './meshes';

export type BrushMode = 'paint' | 'erase';
export type Symmetry = 'none' | 'X' | 'Y' | 'Z' | 'U';

export interface Brush {
  /** Canvas: texels. Surface: the part's own units (mm). */
  radius: number;
  /** 0 (a soft falloff from the centre) to 1 (a hard disc). */
  hardness: number;
  /** How much one dab adds, 0..1. */
  strength: number;
  mode: BrushMode;
}

export const BRUSH_DEFAULTS: Brush = { radius: 24, hardness: 0.5, strength: 0.6, mode: 'paint' };

/** The falloff of a dab at `t` (distance over radius): 1 inside `hardness`, a smooth drop to 0 at 1. */
export function falloff(t: number, hardness: number): number {
  if (t >= 1) return 0;
  if (t <= hardness) return 1;
  const s = (1 - t) / (1 - hardness);
  return s * s * (3 - 2 * s);
}

// --- The mask being painted --------------------------------------------------------------------------------------

export class MaskEditor {
  readonly size: number;
  private readonly per: number;
  private readonly tiles = new Map<number, Uint8Array>();
  private readonly dirty = new Set<number>();

  constructor(layer: Pick<PaintLayer, 'size' | 'tiles'>) {
    this.size = layer.size;
    this.per = tilesPerRow(layer.size);
    for (const [k, id] of Object.entries(layer.tiles)) {
      const data = getTile(id);
      if (data) this.tiles.set(Number(k), Uint8Array.from(data));
    }
  }

  /** The mask's value (0..255) at a texel (column, row from the top); 0 outside. */
  get(x: number, y: number): number {
    if (x < 0 || y < 0 || x >= this.size || y >= this.size) return 0;
    const t = this.tiles.get(Math.floor(y / TILE) * this.per + Math.floor(x / TILE));
    return t ? t[(y % TILE) * TILE + (x % TILE)] : 0;
  }

  set(x: number, y: number, v: number): void {
    if (x < 0 || y < 0 || x >= this.size || y >= this.size) return;
    const i = Math.floor(y / TILE) * this.per + Math.floor(x / TILE);
    let t = this.tiles.get(i);
    if (!t) this.tiles.set(i, (t = new Uint8Array(TILE * TILE)));
    const at = (y % TILE) * TILE + (x % TILE);
    if (t[at] === v) return;
    t[at] = v;
    this.dirty.add(i);
  }

  /** Lays `a` (0..1) of paint, or takes `a` of it away, at a texel. */
  blend(x: number, y: number, a: number, mode: BrushMode): void {
    if (!(a > 0)) return;
    const v = this.get(x, y);
    let n: number;
    if (mode === 'paint') {
      n = Math.min(255, Math.round(v + (255 - v) * a));
      // A faint dab still moves the value, or soft strokes would never build up.
      if (n === v && v < 255 && a * (255 - v) >= 0.25) n = v + 1;
    } else {
      n = Math.max(0, Math.round(v * (1 - a)));
      if (n === v && v > 0 && a * v >= 0.25) n = v - 1;
    }
    this.set(x, y, n);
  }

  /** Whether anything changed since the last `flush`. */
  get changed(): boolean {
    return this.dirty.size > 0;
  }

  /** The tiles that changed, as the ids of their content (null: empty now), and a fresh start for the next stroke. */
  flush(): Record<string, string | null> {
    const out: Record<string, string | null> = {};
    for (const i of this.dirty) out[String(i)] = registerTile(this.tiles.get(i)!);
    this.dirty.clear();
    return out;
  }
}

// --- Dabs --------------------------------------------------------------------------------------------------------

/** The most a dab writes at each texel it covers (a texel in two triangles is written once). */
type Stamp = Map<number, number>;

function putStamp(stamp: Stamp, size: number, x: number, y: number, a: number): void {
  if (x < 0 || y < 0 || x >= size || y >= size || !(a > 0)) return;
  const k = y * size + x;
  if (a > (stamp.get(k) ?? 0)) stamp.set(k, a);
}

function applyStamp(ed: MaskEditor, stamp: Stamp, mode: BrushMode): void {
  for (const [k, a] of stamp) ed.blend(k % ed.size, Math.floor(k / ed.size), a, mode);
}

/** A dab on the UV canvas: a disc of `radius` texels at (u, v). */
export function dabCanvas(ed: MaskEditor, u: number, v: number, brush: Brush, pressure = 1): void {
  const r = brush.radius;
  const cx = u * ed.size;
  const cy = (1 - v) * ed.size;
  const stamp: Stamp = new Map();
  for (let y = Math.max(0, Math.floor(cy - r)); y <= Math.min(ed.size - 1, Math.ceil(cy + r)); y++) {
    for (let x = Math.max(0, Math.floor(cx - r)); x <= Math.min(ed.size - 1, Math.ceil(cx + r)); x++) {
      const d = Math.hypot(x + 0.5 - cx, y + 0.5 - cy);
      putStamp(stamp, ed.size, x, y, brush.strength * pressure * falloff(d / r, brush.hardness));
    }
  }
  applyStamp(ed, stamp, brush.mode);
}

/** A mesh made ready to be painted through one of its UV sets: the bounds of each triangle. */
export interface Surface {
  positions: Float32Array;
  indices: Uint32Array;
  uvs: Float32Array;
  lo: Float32Array;
  hi: Float32Array;
}

/** The surface of a mesh as UV set `set` (0 or 1) paints it, or null when the mesh has not that set. */
export function surfaceOf(data: Pick<MeshData, 'positions' | 'indices' | 'uvs' | 'uvs2'>, set: 0 | 1 = 1): Surface | null {
  const uvs = set === 1 ? data.uvs2 : data.uvs;
  if (!uvs || uvs.length < 2 * (data.positions.length / 3)) return null;
  const T = data.indices.length / 3;
  const lo = new Float32Array(3 * T);
  const hi = new Float32Array(3 * T);
  for (let t = 0; t < T; t++) {
    for (let k = 0; k < 3; k++) {
      let a = Infinity;
      let b = -Infinity;
      for (let j = 0; j < 3; j++) {
        const p = data.positions[3 * data.indices[3 * t + j] + k];
        a = Math.min(a, p);
        b = Math.max(b, p);
      }
      lo[3 * t + k] = a;
      hi[3 * t + k] = b;
    }
  }
  return { positions: data.positions, indices: data.indices, uvs, lo, hi };
}

/** Rasterises triangle `t` through its UVs, calling `put(x, y, point)` for every texel it covers (with a texel of margin). */
function rasterise(s: Surface, size: number, t: number, put: (x: number, y: number, p0: number, p1: number, p2: number, l0: number, l1: number, l2: number) => void): void {
  const i0 = s.indices[3 * t];
  const i1 = s.indices[3 * t + 1];
  const i2 = s.indices[3 * t + 2];
  const ax = s.uvs[2 * i0] * size;
  const ay = (1 - s.uvs[2 * i0 + 1]) * size;
  const bx = s.uvs[2 * i1] * size;
  const by = (1 - s.uvs[2 * i1 + 1]) * size;
  const cx = s.uvs[2 * i2] * size;
  const cy = (1 - s.uvs[2 * i2 + 1]) * size;
  const det = (bx - ax) * (cy - ay) - (cx - ax) * (by - ay);
  if (Math.abs(det) < 1e-9) return;
  // The altitude of each corner over its opposite edge, in texels: a barycentric coordinate of -1/h is a texel outside.
  const h0 = Math.abs(det) / Math.hypot(cx - bx, cy - by);
  const h1 = Math.abs(det) / Math.hypot(cx - ax, cy - ay);
  const h2 = Math.abs(det) / Math.hypot(bx - ax, by - ay);
  const x0 = Math.max(0, Math.floor(Math.min(ax, bx, cx)) - 1);
  const x1 = Math.min(size - 1, Math.ceil(Math.max(ax, bx, cx)) + 1);
  const y0 = Math.max(0, Math.floor(Math.min(ay, by, cy)) - 1);
  const y1 = Math.min(size - 1, Math.ceil(Math.max(ay, by, cy)) + 1);
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const px = x + 0.5 - ax;
      const py = y + 0.5 - ay;
      const l1 = (px * (cy - ay) - (cx - ax) * py) / det;
      const l2 = ((bx - ax) * py - px * (by - ay)) / det;
      const l0 = 1 - l1 - l2;
      if (l0 < -1 / h0 || l1 < -1 / h1 || l2 < -1 / h2) continue;
      // Outside the triangle the position is its nearest on the edge: the barycentrics are held inside.
      let m0 = Math.max(0, l0);
      let m1 = Math.max(0, l1);
      let m2 = Math.max(0, l2);
      const sum = m0 + m1 + m2;
      m0 /= sum;
      m1 /= sum;
      m2 /= sum;
      put(x, y, i0, i1, i2, m0, m1, m2);
    }
  }
}

/** A dab on the surface: a ball of `brush.radius` (the part's units) at `centre`, written through the UVs of every triangle it reaches. */
export function dabSurface(ed: MaskEditor, s: Surface, centre: readonly [number, number, number], brush: Brush, pressure = 1): void {
  const r = brush.radius;
  const stamp: Stamp = new Map();
  const T = s.indices.length / 3;
  for (let t = 0; t < T; t++) {
    // The ball against the triangle's box.
    let d2 = 0;
    for (let k = 0; k < 3; k++) {
      const c = centre[k];
      const e = c < s.lo[3 * t + k] ? s.lo[3 * t + k] - c : c > s.hi[3 * t + k] ? c - s.hi[3 * t + k] : 0;
      d2 += e * e;
    }
    if (d2 > r * r) continue;
    rasterise(s, ed.size, t, (x, y, i0, i1, i2, l0, l1, l2) => {
      const px = l0 * s.positions[3 * i0] + l1 * s.positions[3 * i1] + l2 * s.positions[3 * i2];
      const py = l0 * s.positions[3 * i0 + 1] + l1 * s.positions[3 * i1 + 1] + l2 * s.positions[3 * i2 + 1];
      const pz = l0 * s.positions[3 * i0 + 2] + l1 * s.positions[3 * i1 + 2] + l2 * s.positions[3 * i2 + 2];
      const d = Math.hypot(px - centre[0], py - centre[1], pz - centre[2]);
      putStamp(stamp, ed.size, x, y, brush.strength * pressure * falloff(d / r, brush.hardness));
    });
  }
  applyStamp(ed, stamp, brush.mode);
}

/** The whole part painted (or, with mode erase, cleared): every texel any triangle covers. */
export function fillSurface(ed: MaskEditor, s: Surface, mode: BrushMode = 'paint'): void {
  const stamp: Stamp = new Map();
  const T = s.indices.length / 3;
  for (let t = 0; t < T; t++) rasterise(s, ed.size, t, (x, y) => putStamp(stamp, ed.size, x, y, 1));
  applyStamp(ed, stamp, mode);
}

/** The whole canvas painted or cleared. */
export function fillCanvas(ed: MaskEditor, mode: BrushMode = 'paint'): void {
  for (let y = 0; y < ed.size; y++) for (let x = 0; x < ed.size; x++) ed.set(x, y, mode === 'paint' ? 255 : 0);
}

// --- Strokes -----------------------------------------------------------------------------------------------------

/** A mirrored point across the plane `axis` = `offset` (part space). */
export function mirrorPoint(p: readonly [number, number, number], axis: 'X' | 'Y' | 'Z', offset: number): [number, number, number] {
  const q: [number, number, number] = [p[0], p[1], p[2]];
  const k = axis === 'X' ? 0 : axis === 'Y' ? 1 : 2;
  q[k] = 2 * offset - p[k];
  return q;
}

export interface StrokeOptions {
  symmetry?: Symmetry;
  /** The mirror plane's position on its axis, part space. */
  symmetryOffset?: number;
  /** Distance between dabs as a fraction of the radius. */
  spacing?: number;
  /** Pressure scales the strength (1 for a mouse). */
  pressureStrength?: boolean;
  /** Pressure scales the radius. */
  pressureSize?: boolean;
}

/** One stroke, point by point. Make one on each press; `flush()` the editor to commit what it wrote. */
export class Stroke {
  private last: { p: [number, number, number]; pressure: number } | null = null;
  private lastUv: { u: number; v: number; pressure: number } | null = null;
  private carry = 0;

  constructor(
    readonly editor: MaskEditor,
    readonly brush: Brush,
    readonly surface: Surface | null,
    readonly options: StrokeOptions = {},
  ) {}

  private spacingOf(radius: number): number {
    return Math.max(radius * (this.options.spacing ?? 0.18), 1e-6);
  }

  private shaped(pressure: number): { brush: Brush; pressure: number } {
    const k = this.options.pressureSize ? Math.max(0.1, pressure) : 1;
    return { brush: { ...this.brush, radius: this.brush.radius * k }, pressure: this.options.pressureStrength ? pressure : 1 };
  }

  /** The brush at a point of the UV canvas (u, v in the unit square). */
  uv(u: number, v: number, pressure = 1): void {
    const prev = this.lastUv;
    this.lastUv = { u, v, pressure };
    const put = (uu: number, vv: number, pr: number) => {
      const s = this.shaped(pr);
      dabCanvas(this.editor, uu, vv, s.brush, s.pressure);
      if (this.options.symmetry === 'U') dabCanvas(this.editor, 1 - uu, vv, s.brush, s.pressure);
    };
    if (!prev) {
      put(u, v, pressure);
      return;
    }
    const size = this.editor.size;
    const len = Math.hypot((u - prev.u) * size, (v - prev.v) * size);
    this.walk(len, this.spacingOf(this.brush.radius), (f) => put(prev.u + (u - prev.u) * f, prev.v + (v - prev.v) * f, prev.pressure + (pressure - prev.pressure) * f));
  }

  /** The brush at a point of the surface (part space), the brush's radius being in the part's units. */
  at(point: readonly [number, number, number], pressure = 1): void {
    if (!this.surface) return;
    const p: [number, number, number] = [point[0], point[1], point[2]];
    const prev = this.last;
    this.last = { p, pressure };
    const put = (q: [number, number, number], pr: number) => {
      const s = this.shaped(pr);
      dabSurface(this.editor, this.surface!, q, s.brush, s.pressure);
      const sym = this.options.symmetry;
      if (sym === 'X' || sym === 'Y' || sym === 'Z') dabSurface(this.editor, this.surface!, mirrorPoint(q, sym, this.options.symmetryOffset ?? 0), s.brush, s.pressure);
    };
    if (!prev) {
      put(p, pressure);
      return;
    }
    const len = Math.hypot(p[0] - prev.p[0], p[1] - prev.p[1], p[2] - prev.p[2]);
    this.walk(len, this.spacingOf(this.brush.radius), (f) =>
      put([prev.p[0] + (p[0] - prev.p[0]) * f, prev.p[1] + (p[1] - prev.p[1]) * f, prev.p[2] + (p[2] - prev.p[2]) * f], prev.pressure + (pressure - prev.pressure) * f),
    );
  }

  /** Dabs every `spacing` along a segment of length `len`, continuing the distance left from the last segment. */
  private walk(len: number, spacing: number, dab: (fraction: number) => void): void {
    let at = spacing - this.carry;
    while (at <= len + 1e-12) {
      dab(len > 0 ? at / len : 1);
      at += spacing;
    }
    this.carry = len - (at - spacing);
  }

  /** A press that did not move: the stroke ends and the next point starts a new run. */
  lift(): void {
    this.last = null;
    this.lastUv = null;
    this.carry = 0;
  }
}
