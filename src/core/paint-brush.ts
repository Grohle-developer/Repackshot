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

/**
 * What one dab writes: the most weight it gives each texel it covers (a texel in two triangles is written once), in 16 bits,
 * with the list of texels touched so that clearing it costs what the dab touched, not the mask.
 */
export class StampBuffer {
  private readonly weight: Uint16Array;
  private touched = new Int32Array(1 << 14);
  private count = 0;

  constructor(readonly size: number) {
    this.weight = new Uint16Array(size * size);
  }

  /** Raises texel `k` (y * size + x) to weight `a` (0..1) if it is more than it has. */
  put(k: number, a: number): void {
    if (!(a > 0)) return;
    const w = Math.min(65535, Math.round(a * 65535));
    const cur = this.weight[k];
    if (cur === 0) {
      if (this.count === this.touched.length) {
        const bigger = new Int32Array(this.touched.length * 2);
        bigger.set(this.touched);
        this.touched = bigger;
      }
      this.touched[this.count++] = k;
    }
    if (w > cur) this.weight[k] = w;
  }

  /** Blends everything put into the mask and empties the buffer. */
  apply(ed: MaskEditor, mode: BrushMode): void {
    for (let i = 0; i < this.count; i++) {
      const k = this.touched[i];
      const w = this.weight[k];
      this.weight[k] = 0;
      if (w > 0) {
        const y = (k / this.size) | 0;
        ed.blend(k - y * this.size, y, w / 65535, mode);
      }
    }
    this.count = 0;
  }
}

// --- The mask being painted --------------------------------------------------------------------------------------

export class MaskEditor {
  readonly size: number;
  private readonly per: number;
  /** The tiles by number (undefined: no paint there yet): an array, since a dab reads and writes it for every texel. */
  private readonly tiles: (Uint8Array | undefined)[];
  private readonly dirty = new Set<number>();
  private readonly dirtyFlag: Uint8Array;
  private readonly liveFlag: Uint8Array;
  /** The tiles written since the last `takeLive` (the viewport shows a stroke before it is committed). */
  private readonly live = new Set<number>();
  /** The rows (of the mask, from the top) written since the last `takeLive`. */
  private readonly liveRows: Set<number> = new Set();

  constructor(layer: Pick<PaintLayer, 'size' | 'tiles'>) {
    this.size = layer.size;
    this.per = tilesPerRow(layer.size);
    this.tiles = new Array<Uint8Array | undefined>(this.per * this.per).fill(undefined);
    this.dirtyFlag = new Uint8Array(this.per * this.per);
    this.liveFlag = new Uint8Array(this.per * this.per);
    for (const [k, id] of Object.entries(layer.tiles)) {
      const data = getTile(id);
      const i = Number(k);
      if (data && i >= 0 && i < this.tiles.length) this.tiles[i] = Uint8Array.from(data);
    }
  }

  private scratch: StampBuffer | null = null;

  /** The scratch a dab writes its weights into (kept: a dab allocates nothing). */
  stamp(): StampBuffer {
    return (this.scratch ??= new StampBuffer(this.size));
  }

  /** The mask's value (0..255) at a texel (column, row from the top); 0 outside. */
  get(x: number, y: number): number {
    if (x < 0 || y < 0 || x >= this.size || y >= this.size) return 0;
    const t = this.tiles[((y / TILE) | 0) * this.per + ((x / TILE) | 0)];
    return t ? t[(y % TILE) * TILE + (x % TILE)] : 0;
  }

  set(x: number, y: number, v: number): void {
    if (x < 0 || y < 0 || x >= this.size || y >= this.size) return;
    const i = ((y / TILE) | 0) * this.per + ((x / TILE) | 0);
    let t = this.tiles[i];
    const at = (y % TILE) * TILE + (x % TILE);
    if (!t) {
      // A tile appears with its first paint (a write of nothing makes none).
      if (v === 0) return;
      this.tiles[i] = t = new Uint8Array(TILE * TILE);
    } else if (t[at] === v) return;
    t[at] = v;
    if (!this.dirtyFlag[i]) {
      this.dirtyFlag[i] = 1;
      this.dirty.add(i);
    }
    if (!this.liveFlag[i]) {
      this.liveFlag[i] = 1;
      this.live.add(i);
    }
    this.liveRows.add(y);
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

  /**
   * The tiles written since the last call (number and bytes: the editor's own, not copies, so read them now) and the first
   * mask rows written (a stroke over scattered charts touches rows far apart), so that the viewport can draw a stroke while it
   * is made and upload only those rows, without a store action per frame. `flush` still gives all of the stroke. Null when
   * nothing was written.
   */
  takeLive(): { tiles: [number, Uint8Array][]; rows: number[] } | null {
    if (this.live.size === 0) return null;
    const tiles: [number, Uint8Array][] = [];
    for (const i of this.live) {
      tiles.push([i, this.tiles[i]!]);
      this.liveFlag[i] = 0;
    }
    const rows = [...this.liveRows].sort((a, b) => a - b);
    this.live.clear();
    this.liveRows.clear();
    return { tiles, rows };
  }

  /** The tiles that changed, as the ids of their content (null: empty now), and a fresh start for the next stroke. */
  flush(): Record<string, string | null> {
    const out: Record<string, string | null> = {};
    for (const i of this.dirty) {
      out[String(i)] = registerTile(this.tiles[i]!);
      this.dirtyFlag[i] = 0;
    }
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

/** The triangles of a mesh binned in a coarse grid of its bounds: a dab visits the cells its ball reaches, not every triangle. */
interface Grid {
  n: number;
  min: [number, number, number];
  inv: [number, number, number];
  /** Offsets into `items` of each cell (n^3 + 1). */
  start: Int32Array;
  items: Int32Array;
  /** The dab (epoch) that last visited each triangle, so that one in several cells is visited once. */
  mark: Uint32Array;
  epoch: number;
}

/** A mesh made ready to be painted through one of its UV sets: the bounds of each triangle, and a grid of them. */
export interface Surface {
  positions: Float32Array;
  indices: Uint32Array;
  uvs: Float32Array;
  lo: Float32Array;
  hi: Float32Array;
  grid: Grid | null;
}

function gridOf(positions: Float32Array, lo: Float32Array, hi: Float32Array, T: number): Grid | null {
  if (T < 64) return null;
  const min: [number, number, number] = [Infinity, Infinity, Infinity];
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  for (let t = 0; t < T; t++) {
    for (let k = 0; k < 3; k++) {
      if (lo[3 * t + k] < min[k]) min[k] = lo[3 * t + k];
      if (hi[3 * t + k] > max[k]) max[k] = hi[3 * t + k];
    }
  }
  void positions;
  const n = Math.max(2, Math.min(32, Math.round(Math.cbrt(T / 6))));
  const inv: [number, number, number] = [0, 0, 0];
  for (let k = 0; k < 3; k++) inv[k] = max[k] - min[k] > 1e-12 ? n / (max[k] - min[k]) : 0;
  const cell = (v: number, k: number) => Math.max(0, Math.min(n - 1, Math.floor((v - min[k]) * inv[k])));
  const start = new Int32Array(n * n * n + 1);
  for (let pass = 0; pass < 2; pass++) {
    const fill = pass === 1 ? start.slice() : null;
    const items = pass === 1 ? new Int32Array(start[n * n * n]) : null;
    for (let t = 0; t < T; t++) {
      for (let z = cell(lo[3 * t + 2], 2); z <= cell(hi[3 * t + 2], 2); z++)
        for (let y = cell(lo[3 * t + 1], 1); y <= cell(hi[3 * t + 1], 1); y++)
          for (let x = cell(lo[3 * t], 0); x <= cell(hi[3 * t], 0); x++) {
            const c = (z * n + y) * n + x;
            if (fill && items) items[fill[c]++] = t;
            else start[c + 1]++;
          }
    }
    if (pass === 0) for (let c = 0; c < n * n * n; c++) start[c + 1] += start[c];
    else return { n, min, inv, start, items: items!, mark: new Uint32Array(T), epoch: 0 };
  }
  return null;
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
  return { positions: data.positions, indices: data.indices, uvs, lo, hi, grid: gridOf(data.positions, lo, hi, T) };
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

/** The triangles whose box is within `r` of `centre`: through the grid when there is one, else every triangle. */
export function nearTriangles(s: Surface, centre: readonly [number, number, number], r: number, visit: (t: number) => void): void {
  const near = (t: number): boolean => {
    let d2 = 0;
    for (let k = 0; k < 3; k++) {
      const c = centre[k];
      const e = c < s.lo[3 * t + k] ? s.lo[3 * t + k] - c : c > s.hi[3 * t + k] ? c - s.hi[3 * t + k] : 0;
      d2 += e * e;
    }
    return d2 <= r * r;
  };
  const g = s.grid;
  if (!g) {
    const T = s.indices.length / 3;
    for (let t = 0; t < T; t++) if (near(t)) visit(t);
    return;
  }
  const cell = (v: number, k: number) => Math.max(0, Math.min(g.n - 1, Math.floor((v - g.min[k]) * g.inv[k])));
  const epoch = ++g.epoch;
  for (let z = cell(centre[2] - r, 2); z <= cell(centre[2] + r, 2); z++)
    for (let y = cell(centre[1] - r, 1); y <= cell(centre[1] + r, 1); y++)
      for (let x = cell(centre[0] - r, 0); x <= cell(centre[0] + r, 0); x++) {
        const c = (z * g.n + y) * g.n + x;
        for (let i: number = g.start[c]; i < g.start[c + 1]; i++) {
          const t = g.items[i];
          if (g.mark[t] === epoch) continue;
          g.mark[t] = epoch;
          if (near(t)) visit(t);
        }
      }
}

/** A dab on the surface: a ball of `brush.radius` (the part's units) at `centre`, written through the UVs of every triangle it reaches. */
export function dabSurface(ed: MaskEditor, s: Surface, centre: readonly [number, number, number], brush: Brush, pressure = 1): void {
  const r = brush.radius;
  const r2 = r * r;
  const size = ed.size;
  const gain = brush.strength * pressure;
  const stamp = ed.stamp();
  nearTriangles(s, centre, r, (t) => {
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
    const m0 = -Math.hypot(cx - bx, cy - by) / Math.abs(det);
    const m1 = -Math.hypot(cx - ax, cy - ay) / Math.abs(det);
    const m2 = -Math.hypot(bx - ax, by - ay) / Math.abs(det);
    const x0 = Math.max(0, Math.floor(Math.min(ax, bx, cx)) - 1);
    const x1 = Math.min(size - 1, Math.ceil(Math.max(ax, bx, cx)) + 1);
    const y0 = Math.max(0, Math.floor(Math.min(ay, by, cy)) - 1);
    const y1 = Math.min(size - 1, Math.ceil(Math.max(ay, by, cy)) + 1);
    const p = s.positions;
    const ux = p[3 * i0] - centre[0];
    const uy = p[3 * i0 + 1] - centre[1];
    const uz = p[3 * i0 + 2] - centre[2];
    const vx = p[3 * i1] - centre[0];
    const vy = p[3 * i1 + 1] - centre[1];
    const vz = p[3 * i1 + 2] - centre[2];
    const wx = p[3 * i2] - centre[0];
    const wy = p[3 * i2 + 1] - centre[1];
    const wz = p[3 * i2 + 2] - centre[2];
    for (let y = y0; y <= y1; y++) {
      const py = y + 0.5 - ay;
      for (let x = x0; x <= x1; x++) {
        const px = x + 0.5 - ax;
        const l1 = (px * (cy - ay) - (cx - ax) * py) / det;
        const l2 = ((bx - ax) * py - px * (by - ay)) / det;
        const l0 = 1 - l1 - l2;
        if (l0 < m0 || l1 < m1 || l2 < m2) continue;
        // Outside the triangle the position is its nearest on the edge: the barycentrics are held inside.
        let k0 = l0 > 0 ? l0 : 0;
        let k1 = l1 > 0 ? l1 : 0;
        let k2 = l2 > 0 ? l2 : 0;
        const sum = k0 + k1 + k2;
        k0 /= sum;
        k1 /= sum;
        k2 /= sum;
        const dx = k0 * ux + k1 * vx + k2 * wx;
        const dy = k0 * uy + k1 * vy + k2 * wy;
        const dz = k0 * uz + k1 * vz + k2 * wz;
        const d2 = dx * dx + dy * dy + dz * dz;
        if (d2 >= r2) continue;
        stamp.put(y * size + x, gain * falloff(Math.sqrt(d2) / r, brush.hardness));
      }
    }
  });
  stamp.apply(ed, brush.mode);
}

/**
 * How far from the tangent plane a point of the surface may be and still be inside a projected dab, as a share of the radius:
 * the disc is cast along the normal onto what is under it, so a surface that curves away from the plane (a cylinder seen
 * from the side) is painted as far round as the disc reaches, and the far wall of a thin part, which is further than this, is not.
 */
export const PROJECT_DEPTH = 0.6;
/** Triangles that face away from the brush (their normal against the stroke's) by more than this cosine are not painted. */
const FACING_MIN = 0.05;

/**
 * A dab laid *along the surface's normal*: a disc of `brush.radius` (the part's units) on the tangent plane at `centre`, cast
 * onto the surface under it (phase E7c, brush orientation *follow the surface*). A texel is weighted by how far its surface
 * point is from the dab's axis (`centre`, `normal`), so the footprint is the same size on the surface at any angle of view and
 * does not stretch at a grazing angle; points further than `PROJECT_DEPTH` radii above or below the plane, and triangles
 * facing away from the brush, are left out, so the back of a thin plate is never painted through its front.
 */
export function dabProjected(ed: MaskEditor, s: Surface, centre: readonly [number, number, number], normal: readonly [number, number, number], brush: Brush, pressure = 1): void {
  const r = brush.radius;
  const r2 = r * r;
  const depth = r * PROJECT_DEPTH;
  const size = ed.size;
  const gain = brush.strength * pressure;
  const stamp = ed.stamp();
  const nl = Math.hypot(normal[0], normal[1], normal[2]) || 1;
  const nx = normal[0] / nl;
  const ny = normal[1] / nl;
  const nz = normal[2] / nl;
  // The triangles the disc can reach: the ball that holds the disc and its depth.
  nearTriangles(s, centre, Math.hypot(r, depth), (t) => {
    const i0 = s.indices[3 * t];
    const i1 = s.indices[3 * t + 1];
    const i2 = s.indices[3 * t + 2];
    const p = s.positions;
    const ux = p[3 * i0] - centre[0];
    const uy = p[3 * i0 + 1] - centre[1];
    const uz = p[3 * i0 + 2] - centre[2];
    const vx = p[3 * i1] - centre[0];
    const vy = p[3 * i1 + 1] - centre[1];
    const vz = p[3 * i1 + 2] - centre[2];
    const wx = p[3 * i2] - centre[0];
    const wy = p[3 * i2 + 1] - centre[1];
    const wz = p[3 * i2 + 2] - centre[2];
    // The triangle's own normal against the brush's.
    const ex = vx - ux;
    const ey = vy - uy;
    const ez = vz - uz;
    const fx = wx - ux;
    const fy = wy - uy;
    const fz = wz - uz;
    const gx = ey * fz - ez * fy;
    const gy = ez * fx - ex * fz;
    const gz = ex * fy - ey * fx;
    const gl = Math.hypot(gx, gy, gz);
    if (gl < 1e-18 || (gx * nx + gy * ny + gz * nz) / gl < FACING_MIN) return;
    // The triangle's heights over the plane: all beyond the depth on one side leaves it out.
    const hu = ux * nx + uy * ny + uz * nz;
    const hv = vx * nx + vy * ny + vz * nz;
    const hw = wx * nx + wy * ny + wz * nz;
    if ((hu > depth && hv > depth && hw > depth) || (hu < -depth && hv < -depth && hw < -depth)) return;
    const ax = s.uvs[2 * i0] * size;
    const ay = (1 - s.uvs[2 * i0 + 1]) * size;
    const bx = s.uvs[2 * i1] * size;
    const by = (1 - s.uvs[2 * i1 + 1]) * size;
    const cx = s.uvs[2 * i2] * size;
    const cy = (1 - s.uvs[2 * i2 + 1]) * size;
    const det = (bx - ax) * (cy - ay) - (cx - ax) * (by - ay);
    if (Math.abs(det) < 1e-9) return;
    const m0 = -Math.hypot(cx - bx, cy - by) / Math.abs(det);
    const m1 = -Math.hypot(cx - ax, cy - ay) / Math.abs(det);
    const m2 = -Math.hypot(bx - ax, by - ay) / Math.abs(det);
    const x0 = Math.max(0, Math.floor(Math.min(ax, bx, cx)) - 1);
    const x1 = Math.min(size - 1, Math.ceil(Math.max(ax, bx, cx)) + 1);
    const y0 = Math.max(0, Math.floor(Math.min(ay, by, cy)) - 1);
    const y1 = Math.min(size - 1, Math.ceil(Math.max(ay, by, cy)) + 1);
    for (let y = y0; y <= y1; y++) {
      const py = y + 0.5 - ay;
      for (let x = x0; x <= x1; x++) {
        const px = x + 0.5 - ax;
        const l1 = (px * (cy - ay) - (cx - ax) * py) / det;
        const l2 = ((bx - ax) * py - px * (by - ay)) / det;
        const l0 = 1 - l1 - l2;
        if (l0 < m0 || l1 < m1 || l2 < m2) continue;
        let k0 = l0 > 0 ? l0 : 0;
        let k1 = l1 > 0 ? l1 : 0;
        let k2 = l2 > 0 ? l2 : 0;
        const sum = k0 + k1 + k2;
        k0 /= sum;
        k1 /= sum;
        k2 /= sum;
        const dx = k0 * ux + k1 * vx + k2 * wx;
        const dy = k0 * uy + k1 * vy + k2 * wy;
        const dz = k0 * uz + k1 * vz + k2 * wz;
        const h = dx * nx + dy * ny + dz * nz;
        if (h > depth || h < -depth) continue;
        const t2 = dx * dx + dy * dy + dz * dz - h * h;
        if (t2 >= r2) continue;
        stamp.put(y * size + x, gain * falloff(Math.sqrt(t2) / r, brush.hardness));
      }
    }
  });
  stamp.apply(ed, brush.mode);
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

/** A normal reflected across a mirror plane of axis `axis`. */
export function mirrorNormal(n: readonly [number, number, number], axis: 'X' | 'Y' | 'Z'): [number, number, number] {
  const q: [number, number, number] = [n[0], n[1], n[2]];
  q[axis === 'X' ? 0 : axis === 'Y' ? 1 : 2] *= -1;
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
  /** Dabs wait in a queue until `run` (the viewport paints as many as a frame has time for); otherwise each is made at once. */
  deferred?: boolean;
}

/** One stroke, point by point. Make one on each press; `flush()` the editor to commit what it wrote. */
export class Stroke {
  private last: { p: [number, number, number]; pressure: number; n: [number, number, number] | null } | null = null;
  private lastUv: { u: number; v: number; pressure: number } | null = null;
  private carry = 0;
  private readonly queue: (() => void)[] = [];

  /** Dabs waiting for `run`. */
  get pending(): number {
    return this.queue.length;
  }

  private emit(dab: () => void): void {
    this.queue.push(dab);
    if (!this.options.deferred) this.run(Infinity);
  }

  /** Makes the waiting dabs, in order, until `ms` milliseconds have gone by (at least one); returns how many are left. */
  run(ms: number): number {
    const end = performance.now() + ms;
    let first = true;
    while (this.queue.length > 0 && (first || performance.now() < end)) {
      this.queue.shift()!();
      first = false;
    }
    return this.queue.length;
  }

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
      this.emit(() => {
        dabCanvas(this.editor, uu, vv, s.brush, s.pressure);
        if (this.options.symmetry === 'U') dabCanvas(this.editor, 1 - uu, vv, s.brush, s.pressure);
      });
    };
    if (!prev) {
      put(u, v, pressure);
      return;
    }
    const size = this.editor.size;
    const len = Math.hypot((u - prev.u) * size, (v - prev.v) * size);
    this.walk(len, this.spacingOf(this.brush.radius), (f) => put(prev.u + (u - prev.u) * f, prev.v + (v - prev.v) * f, prev.pressure + (pressure - prev.pressure) * f));
  }

  /**
   * The brush at a point of the surface (part space), the brush's radius being in the part's units. With a `normal` (unit, part
   * space) the dab is the disc on the tangent plane (`dabProjected`, brush orientation *follow the surface*); without, the
   * ball of the surface's own space as before.
   */
  at(point: readonly [number, number, number], pressure = 1, normal?: readonly [number, number, number]): void {
    if (!this.surface) return;
    const p: [number, number, number] = [point[0], point[1], point[2]];
    const n: [number, number, number] | null = normal ? [normal[0], normal[1], normal[2]] : null;
    const prev = this.last;
    this.last = { p, pressure, n };
    const put = (q: [number, number, number], pr: number, qn: [number, number, number] | null) => {
      const s = this.shaped(pr);
      const sym = this.options.symmetry;
      const mirrored = sym === 'X' || sym === 'Y' || sym === 'Z';
      this.emit(() => {
        const surface = this.surface!;
        if (qn) dabProjected(this.editor, surface, q, qn, s.brush, s.pressure);
        else dabSurface(this.editor, surface, q, s.brush, s.pressure);
        if (mirrored) {
          const mq = mirrorPoint(q, sym, this.options.symmetryOffset ?? 0);
          if (qn) dabProjected(this.editor, surface, mq, mirrorNormal(qn, sym), s.brush, s.pressure);
          else dabSurface(this.editor, surface, mq, s.brush, s.pressure);
        }
      });
    };
    if (!prev) {
      put(p, pressure, n);
      return;
    }
    const len = Math.hypot(p[0] - prev.p[0], p[1] - prev.p[1], p[2] - prev.p[2]);
    this.walk(len, this.spacingOf(this.brush.radius), (f) => {
      // The normal turns from one end to the other (the unit vector of the blend).
      let qn: [number, number, number] | null = null;
      if (n && prev.n) {
        const m: [number, number, number] = [prev.n[0] + (n[0] - prev.n[0]) * f, prev.n[1] + (n[1] - prev.n[1]) * f, prev.n[2] + (n[2] - prev.n[2]) * f];
        const l = Math.hypot(m[0], m[1], m[2]);
        qn = l > 1e-9 ? [m[0] / l, m[1] / l, m[2] / l] : n;
      } else qn = n;
      put([prev.p[0] + (p[0] - prev.p[0]) * f, prev.p[1] + (p[1] - prev.p[1]) * f, prev.p[2] + (p[2] - prev.p[2]) * f], prev.pressure + (pressure - prev.pressure) * f, qn);
    });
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
