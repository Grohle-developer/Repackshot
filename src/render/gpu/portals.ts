// G16: the portals of a room on the card: what rt-core's `portal.rs` prepares (K4, after B. Bitterli, J. Novák and W. Jarosz,
// "Portal-Masked Environment Map Sampling", EGSR 2015), laid out for the shader, which looks a point's portals up, draws the
// environment's next-event directions through them and weighs them as the engine does (wgsl.ts `envSample`, `envPdf`).
//
// Per portal: its frame, the rectangle that bounds it in its plane, and an image of the environment's luminance times the
// measure `J` over 128 x 128 cells of the rectified angles `(alpha, beta) = (atan(w_x / w_z), atan(w_y / w_z))`, with its
// summed-area table. The tables are made here, on the page, from the environment as the shader sees it (`sky` in wgsl.ts: the
// ramp, or the image with its placing, and the pins), once a scene, as the environment's own distribution and the pins are:
// the card must render without rt.wasm, and the numbers are the page's anyway (the image the card samples is the page's).

import type { EnvMap } from './environment';
import { PIN_FLOATS, pinEdge, type PinPack } from './pins';

type Vec = readonly number[];
type V3 = [number, number, number];

/** A portal as the scene carries it (src/io/rsb.ts `RsbPortal`): a corner and two sides, `u x v` facing into the room. */
export interface GpuPortal {
  corner: Vec;
  u: Vec;
  v: Vec;
}

/** portal.rs `RESOLUTION`: cells of a portal's table along each angle. */
export const PORTAL_RESOLUTION = 128;
/** portal.rs `MAX_SAMPLED`: the first usable portals of the file that are sampled. */
export const MAX_PORTALS = 16;
/** portal.rs `PORTAL_SHARE`: the share of the environment's samples drawn through the portals where a point sees one. */
export const PORTAL_SHARE = 0.9;
/** Floats of a portal's header: corner, x0; ex, x1; ey, y0; ez, y1. */
export const PORTAL_HEADER = 16;
const ROW = PORTAL_RESOLUTION + 1;
/** Floats of one portal in the tables: the header, the cells, the summed-area table. */
export const PORTAL_FLOATS = PORTAL_HEADER + PORTAL_RESOLUTION * PORTAL_RESOLUTION + ROW * ROW;
const CELL = Math.PI / PORTAL_RESOLUTION;

/** The portals laid out for the tables. */
export interface PortalPack {
  /** `PORTAL_FLOATS` floats a portal. */
  table: Float32Array;
  count: number;
}

const dot = (a: Vec, b: Vec): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec, b: Vec): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const scale = (a: Vec, k: number): V3 => [a[0] * k, a[1] * k, a[2] * k];
const len = (a: Vec): number => Math.hypot(a[0], a[1], a[2]);
const lum = (r: number, g: number, b: number): number => 0.2126 * r + 0.7152 * g + 0.0722 * b;

/** portal.rs `jacobian`: `d omega / (d alpha d beta)` of the unit direction `(x, y, z)` in a portal's frame. */
export function portalJacobian(x: number, y: number, z: number): number {
  return ((x * x + z * z) * (y * y + z * z)) / z;
}

/** portal.rs `direction_of`: the unit direction, in a portal's frame, of the angles `(alpha, beta)`. */
export function portalDirection(alpha: number, beta: number): V3 {
  const [sa, ca, sb, cb] = [Math.sin(alpha), Math.cos(alpha), Math.sin(beta), Math.cos(beta)];
  const d: V3 = [sa * cb, ca * sb, ca * cb];
  return scale(d, 1 / len(d));
}

/** The angle of a cell coordinate in `[0, R]`. */
export const portalAngle = (c: number): number => c * CELL - Math.PI / 2;

/**
 * The luminance of the environment the shader lights with (`sky` in wgsl.ts) in the unit direction `d`: the ramp (floor, horizon,
 * zenith, the strength in them) or the image (its luminance by the cells of its sampling distribution, `EnvMap.luminance`: the pixels
 * themselves are on the card; bilinear, its columns going around, turned and scaled by `placing`), and the pins. Only the noise depends on
 * how close this is to the shader's `sky`: the mixture with the environment's own distribution keeps every direction that shines sampled.
 */
export function skyLuminance(ramp: Vec, map: EnvMap | null, placing: { scale: number; rotationDeg: number }, pins: PinPack | null): (d: Vec) => number {
  const sr = Math.sin((placing.rotationDeg * Math.PI) / 180);
  const cr = Math.cos((placing.rotationDeg * Math.PI) / 180);
  const base = (d: Vec): number => {
    if (!map) {
      const z = d[2];
      return z < 0 ? ramp[1] + (ramp[0] - ramp[1]) * -z : ramp[1] + (ramp[2] - ramp[1]) * z;
    }
    const x = cr * d[0] + sr * d[1];
    const y = cr * d[1] - sr * d[0];
    let u = x !== 0 || y !== 0 ? 0.5 + Math.atan2(-y, x) / (2 * Math.PI) : 0;
    u -= Math.floor(u);
    const v = Math.acos(Math.min(1, Math.max(-1, d[2]))) / Math.PI;
    // The image's luminance by the cells of its distribution (at most 512 x 256: a portal's cell is 1.4 degrees), bilinear, the columns going around.
    const { columns: w, rows: h, luminance } = map;
    const fx = u * w - 0.5;
    const fy = Math.min(h - 1, Math.max(0, v * h - 0.5));
    const ox = Math.floor(fx);
    const oy = Math.floor(fy);
    const [tx, ty] = [fx - ox, fy - oy];
    const x0 = (ox + w) % w;
    const x1 = (x0 + 1) % w;
    const y1 = Math.min(oy + 1, h - 1);
    const at = (px: number, py: number): number => luminance[py * w + px];
    const top = at(x0, oy) + (at(x1, oy) - at(x0, oy)) * tx;
    const bottom = at(x0, y1) + (at(x1, y1) - at(x0, y1)) * tx;
    return (top + (bottom - top) * ty) * placing.scale;
  };
  if (!pins) return base;
  const t = pins.table;
  const f = (i: number, k: number): number => t[i * PIN_FLOATS + k];
  const v3 = (i: number, k: number): V3 => [f(i, k), f(i, k + 1), f(i, k + 2)];
  // pins.rs `cover` as wgsl.ts `pinCover` reads the packed table.
  const cover = (i: number, d: Vec): number => {
    const c = dot(d, v3(i, 0));
    const feather = f(i, 7);
    if (f(i, 3) < 0.5) {
      if (c <= 0 || c <= f(i, 16)) return 0;
      return pinEdge(Math.acos(Math.min(c, 1)) / f(i, 17), feather);
    }
    if (c <= 0.001) return 0;
    const m = Math.max(Math.abs(dot(d, v3(i, 4)) / c) / f(i, 16), Math.abs(dot(d, v3(i, 8)) / c) / f(i, 17));
    return m >= 1 ? 0 : pinEdge(m, feather);
  };
  return (d) => {
    let sum = base(d);
    for (let i = 0; i < pins.count; i++) {
      const c = cover(i, d);
      if (c > 0) sum += lum(f(i, 12), f(i, 13), f(i, 14)) * c;
    }
    return sum;
  };
}

/**
 * portal.rs `PortalMap::new` for the first `MAX_PORTALS` usable portals: per portal its header (the corner and the bounding
 * rectangle's `x0`; `ex`, `x1`; `ey`, `y0`; `ez` out of the room, `y1`), the cells (the luminance times `J`, row `beta`, column
 * `alpha`) and the summed-area table (`(R + 1)^2`, entry `(b, a)` the sum of the cells of rows below `b` and columns below `a`).
 * A degenerate portal (no area, not finite) or a dark one is left out. Null: none is usable.
 */
export function packPortals(portals: readonly GpuPortal[] | undefined, luminance: (d: Vec) => number): PortalPack | null {
  if (!portals || portals.length === 0) return null;
  const blocks: Float32Array[] = [];
  for (const p of portals) {
    if (blocks.length >= MAX_PORTALS) break;
    const inward = cross(p.u, p.v);
    const area = len(inward);
    if (!(area > 0 && Number.isFinite(area) && p.corner.every(Number.isFinite))) continue;
    const ez = scale(inward, -1 / area);
    const ex = scale(p.u, 1 / len(p.u));
    const ey = cross(ez, ex);
    const corners = [[0, 0, 0], p.u, p.v, [p.u[0] + p.v[0], p.u[1] + p.v[1], p.u[2] + p.v[2]]];
    const xs = corners.map((c) => dot(c, ex));
    const ys = corners.map((c) => dot(c, ey));
    const block = new Float32Array(PORTAL_FLOATS);
    const cells = new Float64Array(PORTAL_RESOLUTION * PORTAL_RESOLUTION);
    for (let b = 0; b < PORTAL_RESOLUTION; b++) {
      const beta = portalAngle(b + 0.5);
      for (let a = 0; a < PORTAL_RESOLUTION; a++) {
        const local = portalDirection(portalAngle(a + 0.5), beta);
        const world = [0, 1, 2].map((k) => ex[k] * local[0] + ey[k] * local[1] + ez[k] * local[2]);
        const l = luminance(world);
        cells[b * PORTAL_RESOLUTION + a] = l > 0 && Number.isFinite(l) ? l * portalJacobian(local[0], local[1], local[2]) : 0;
      }
    }
    const sat = new Float64Array(ROW * ROW);
    for (let b = 0; b < PORTAL_RESOLUTION; b++) {
      let run = 0;
      for (let a = 0; a < PORTAL_RESOLUTION; a++) {
        run += cells[b * PORTAL_RESOLUTION + a];
        sat[(b + 1) * ROW + a + 1] = sat[b * ROW + a + 1] + run;
      }
    }
    const total = sat[ROW * ROW - 1];
    if (!(total > 0 && Number.isFinite(total))) continue;
    block.set([...p.corner.slice(0, 3), Math.min(...xs), ...ex, Math.max(...xs), ...ey, Math.min(...ys), ...ez, Math.max(...ys)]);
    block.set(cells, PORTAL_HEADER);
    block.set(sat, PORTAL_HEADER + cells.length);
    blocks.push(block);
  }
  if (blocks.length === 0) return null;
  const table = new Float32Array(blocks.length * PORTAL_FLOATS);
  blocks.forEach((b, i) => table.set(b, i * PORTAL_FLOATS));
  return { table, count: blocks.length };
}
