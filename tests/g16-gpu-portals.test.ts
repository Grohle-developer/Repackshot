// G16, K4's portals on the card, without a graphics card: the tables the page lays out for the shader (portals.ts, rt-core portal.rs),
// what a direction through them is worth (the density of the procedure the shader runs, ported here line by line from wgsl.ts and
// integrated), the mixture with the environment's own distribution and where the shader reads it all. What it changes in the pictures:
// tools/gpu-check.mjs --noise (portalRoom: the means, the blocks, and the noise at equal samples against the engine's).

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { MAX_PORTALS, PORTAL_FLOATS, PORTAL_HEADER, PORTAL_RESOLUTION, PORTAL_SHARE, packPortals, portalAngle, portalDirection, portalJacobian, skyLuminance, type GpuPortal } from '../src/render/gpu/portals';
import { envMap } from '../src/render/gpu/environment';
import { glassTables } from '../src/render/gpu/glass-tables';
import { packPins } from '../src/render/gpu/pins';
import { geometryJob, packGeometry, packScene } from '../src/render/gpu/scene';
import { WGSL, WGSL_PLAIN } from '../src/render/gpu/wgsl';
import { GPU_CASES, GPU_CONTROLS } from './browser/gpu-scene';

const R = PORTAL_RESOLUTION;
const ROW = R + 1;
const CELL = Math.PI / R;
type V3 = [number, number, number];
const dot = (a: readonly number[], b: readonly number[]): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const unit = (a: readonly number[]): V3 => {
  const l = Math.hypot(a[0], a[1], a[2]);
  return [a[0] / l, a[1] / l, a[2] / l];
};

/** What the shader does with a portal's block (wgsl.ts `portSeen`, `portIntegral`, `portMarginal`, `portCellAt`, `portSample`), in doubles. */
function portal(t: Float32Array, k: number) {
  const at = k * PORTAL_FLOATS;
  const v = (i: number): V3 => [t[at + i], t[at + i + 1], t[at + i + 2]];
  const sat = (b: number, a: number): number => t[at + PORTAL_HEADER + R * R + b * ROW + a];
  const cellOf = (angle: number): number => Math.min(R, Math.max(0, (angle + Math.PI / 2) / CELL));
  const integral = (a: number, b: number): number => {
    const ia = Math.min(Math.floor(a), R - 1);
    const ib = Math.min(Math.floor(b), R - 1);
    const [fa, fb] = [a - ia, b - ib];
    const lo = sat(ib, ia) + fa * (sat(ib, ia + 1) - sat(ib, ia));
    const hi = sat(ib + 1, ia) + fa * (sat(ib + 1, ia + 1) - sat(ib + 1, ia));
    return lo + fb * (hi - lo);
  };
  const marginal = (w: number[], a: number): number => integral(a, w[3]) - integral(a, w[2]) - integral(w[0], w[3]) + integral(w[0], w[2]);
  const seen = (p: readonly number[]): { w: number[]; t: number } | null => {
    const q = [p[0] - t[at], p[1] - t[at + 1], p[2] - t[at + 2]];
    const d = -dot(q, v(12));
    if (!(d > 1e-3)) return null;
    const [px, py] = [dot(q, v(4)), dot(q, v(8))];
    const w = [cellOf(Math.atan2(t[at + 3] - px, d)), cellOf(Math.atan2(t[at + 7] - px, d)), cellOf(Math.atan2(t[at + 11] - py, d)), cellOf(Math.atan2(t[at + 15] - py, d))];
    if (!(w[1] > w[0] && w[3] > w[2])) return null;
    const s = marginal(w, w[1]);
    return s > 0 ? { w, t: s } : null;
  };
  const cellAt = (w: number[], dir: readonly number[]): number => {
    const [x, y, z] = [dot(dir, v(4)), dot(dir, v(8)), dot(dir, v(12))];
    if (!(z > 0)) return 0;
    const a = cellOf(Math.atan2(x, z));
    const b = cellOf(Math.atan2(y, z));
    if (!(a >= w[0] && a <= w[1] && b >= w[2] && b <= w[3])) return 0;
    const g = t[at + PORTAL_HEADER + Math.min(Math.floor(b), R - 1) * R + Math.min(Math.floor(a), R - 1)];
    return g / portalJacobian(x, y, z);
  };
  const sample = (w: number[], s: number, u: [number, number]): V3 | null => {
    const aim = u[0] * s;
    let [lo, hi] = [Math.floor(w[0]), Math.ceil(w[1])];
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (marginal(w, Math.min(w[1], Math.max(w[0], mid))) <= aim) lo = mid;
      else hi = mid;
    }
    const [left, right] = [Math.max(lo, w[0]), Math.min(hi, w[1])];
    const [ml, mr] = [marginal(w, left), marginal(w, right)];
    const a = mr > ml ? left + (right - left) * Math.min(1, Math.max(0, (aim - ml) / (mr - ml))) : left;
    const column = Math.min(Math.floor(a), R - 1);
    const prefix = (b: number): number => integral(column + 1, b) - integral(column, b);
    const [p0, p1] = [prefix(w[2]), prefix(w[3])];
    if (!(p1 > p0)) return null;
    const goal = p0 + u[1] * (p1 - p0);
    [lo, hi] = [Math.floor(w[2]), Math.ceil(w[3])];
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (prefix(Math.min(w[3], Math.max(w[2], mid))) <= goal) lo = mid;
      else hi = mid;
    }
    const [low, high] = [Math.max(lo, w[2]), Math.min(hi, w[3])];
    const [ql, qh] = [prefix(low), prefix(high)];
    const b = qh > ql ? low + (high - low) * Math.min(1, Math.max(0, (goal - ql) / (qh - ql))) : low;
    const l = portalDirection(portalAngle(a), portalAngle(b));
    return unit([0, 1, 2].map((i) => v(4)[i] * l[0] + v(8)[i] * l[1] + v(12)[i] * l[2]));
  };
  return { seen, cellAt, sample, header: t.slice(at, at + PORTAL_HEADER) };
}

/** The portals' density at `p` of the direction `dir` (`Seen::pdf`, wgsl.ts `envPdf`'s first half), and the sum of their light. */
function portalsPdf(t: Float32Array, count: number, p: readonly number[], dir: readonly number[]): { pdf: number; total: number } {
  let [total, sum] = [0, 0];
  for (let k = 0; k < count; k++) {
    const q = portal(t, k);
    const s = q.seen(p);
    if (!s) continue;
    total += s.t;
    sum += q.cellAt(s.w, dir);
  }
  return { pdf: total > 0 && sum > 0 ? sum / (total * CELL * CELL) : 0, total };
}

/** A direction through the portals from `p` (`Seen::sample`, wgsl.ts `envSample`'s portal branch). */
function portalsSample(t: Float32Array, count: number, p: readonly number[], u: [number, number]): V3 | null {
  const seen = Array.from({ length: count }, (_, k) => portal(t, k).seen(p));
  const total = seen.reduce((a, s) => a + (s?.t ?? 0), 0);
  if (!(total > 0)) return null;
  const aim = u[0] * total;
  let [acc, chosen, before] = [0, -1, 0];
  for (let k = 0; k < count; k++) {
    const s = seen[k];
    if (!s) continue;
    [chosen, before] = [k, acc];
    if (acc + s.t > aim) break;
    acc += s.t;
  }
  const s = seen[chosen]!;
  return portal(t, chosen).sample(s.w, s.t, [Math.min(0.99999994, Math.max(0, (aim - before) / s.t)), u[1]]);
}

/** A sky brighter towards the zenith and to one side (a varying environment), as the ramp and a gradient. */
const sky = (d: readonly number[]): number => Math.max(0, 0.3 + 0.7 * d[2] + 0.4 * d[0]);
/** K4's window (example.rs `k4_window_portal`) and a small one in the side wall. */
const WINDOW: GpuPortal = { corner: [800, -1500, 800], u: [-1600, 0, 0], v: [0, 0, 1200] };
const SIDE: GpuPortal = { corner: [-2000, 700, 1000], u: [0, 0, 600], v: [0, -500, 0] };
const POINTS: V3[] = [
  [0, 0, 1200],
  [1500, 1200, 300],
  [-1700, 900, 1500],
];

/** Low-discrepancy pairs (the R2 sequence) for integrals over the unit square. */
const r2 = (i: number): [number, number] => [(0.5 + i * 0.7548776662466927) % 1, (0.5 + i * 0.5698402909980532) % 1];

describe('the portals the page lays out (G16, portal.rs `PortalMap::new`)', () => {
  it('has the engine’s numbers: 128 cells a side, 16 portals at most, nine samples in ten through them', () => {
    const portal = readFileSync('engine/crates/rt-core/src/portal.rs', 'utf8');
    expect(portal).toContain(`pub const RESOLUTION: usize = ${PORTAL_RESOLUTION};`);
    expect(portal).toContain(`pub const MAX_SAMPLED: usize = ${MAX_PORTALS};`);
    expect(portal).toContain(`pub const PORTAL_SHARE: f32 = ${PORTAL_SHARE};`);
    expect(PORTAL_FLOATS).toBe(16 + 128 * 128 + 129 * 129);
    // The shader's own copies of the layout.
    expect(WGSL).toContain(`const PORT_FLOATS = ${PORTAL_FLOATS}u;`);
    expect(WGSL).toContain('const PORT_R = 128u;');
  });

  it('frames the portal as the engine does: the sides in its plane, z out of the room, the bounding rectangle', () => {
    const p = packPortals([WINDOW], sky)!;
    expect(p.count).toBe(1);
    const h = Array.from(p.table.slice(0, PORTAL_HEADER));
    // corner, x0; ex, x1; ey, y0; ez, y1. ex along u (-x), ez = -(u x v)/|u x v| = -y (the room is at +y), ey = ez x ex = -z.
    expect(h.map((x) => Math.round(x * 1e4) / 1e4 + 0)).toEqual([800, -1500, 800, 0, -1, 0, 0, 1600, 0, 0, -1, -1200, 0, -1, 0, 0]);
  });

  it('tabulates the luminance times J and sums it: the table of a uniform sky is the solid angle of the half sphere', () => {
    const p = packPortals([WINDOW], () => 1)!;
    const sat = p.table.subarray(PORTAL_HEADER + R * R);
    // The sum of all cells times the cell's area is the integral of J over the angles: 2 pi steradians.
    expect((sat[ROW * ROW - 1] * CELL * CELL) / (2 * Math.PI)).toBeCloseTo(1, 2);
    // Every entry is the sum of the cells below and to the left.
    const cells = p.table.subarray(PORTAL_HEADER, PORTAL_HEADER + R * R);
    for (const [b, a] of [[1, 1], [17, 90], [128, 128], [64, 3]]) {
      let s = 0;
      for (let j = 0; j < b; j++) for (let i = 0; i < a; i++) s += cells[j * R + i];
      expect(sat[b * ROW + a] / s).toBeCloseTo(1, 4);
    }
    // A cell is the luminance times J at its centre.
    const [a, b] = [40, 100];
    const d = portalDirection(portalAngle(a + 0.5), portalAngle(b + 0.5));
    expect(cells[b * R + a]).toBeCloseTo(portalJacobian(d[0], d[1], d[2]), 4);
  });

  it('leaves out a degenerate or dark portal, keeps the first sixteen that shine and none for a black sky', () => {
    expect(packPortals([], sky)).toBeNull();
    expect(packPortals([{ corner: [0, 0, 0], u: [1, 0, 0], v: [2, 0, 0] }], sky)).toBeNull();
    expect(packPortals([{ corner: [NaN, 0, 0], u: [1, 0, 0], v: [0, 0, 1] }], sky)).toBeNull();
    expect(packPortals([WINDOW], () => 0)).toBeNull();
    const many = Array.from({ length: 20 }, (_, i): GpuPortal => ({ corner: [i * 100, 0, 0], u: [50, 0, 0], v: [0, 0, 50] }));
    const p = packPortals([{ corner: [0, 0, 0], u: [0, 0, 0], v: [0, 0, 1] }, ...many], sky)!;
    expect(p.count).toBe(16);
    expect(p.table[0]).toBe(0);
    expect(p.table[(MAX_PORTALS - 1) * PORTAL_FLOATS]).toBe(1500);
  });
});

describe('a direction through the portals (G16, portal.rs `Seen::sample` and `Seen::pdf`, wgsl.ts `portSample`, `envPdf`)', () => {
  const table = packPortals([WINDOW, SIDE], sky)!;

  it('has the density it reports: E[f / pdf] is the light through the openings, from three points of the room', () => {
    for (const p of POINTS) {
      // The truth: the sky's light through the openings' areas, by quadrature over the two rectangles.
      let truth = 0;
      for (const w of [WINDOW, SIDE]) {
        const n = 200;
        const area = Math.hypot(...[w.u[1] * w.v[2] - w.u[2] * w.v[1], w.u[2] * w.v[0] - w.u[0] * w.v[2], w.u[0] * w.v[1] - w.u[1] * w.v[0]]);
        for (let i = 0; i < n; i++) {
          for (let j = 0; j < n; j++) {
            const q = [0, 1, 2].map((k) => w.corner[k] + ((i + 0.5) / n) * w.u[k] + ((j + 0.5) / n) * w.v[k]);
            const to = [q[0] - p[0], q[1] - p[1], q[2] - p[2]];
            const r2d = dot(to, to);
            const d = unit(to);
            const normal = unit([w.u[1] * w.v[2] - w.u[2] * w.v[1], w.u[2] * w.v[0] - w.u[0] * w.v[2], w.u[0] * w.v[1] - w.u[1] * w.v[0]]);
            truth += (sky(d) * Math.abs(dot(d, normal)) * area) / (n * n) / r2d;
          }
        }
      }
      let est = 0;
      const n = 40000;
      for (let i = 0; i < n; i++) {
        const d = portalsSample(table.table, table.count, p, r2(i));
        if (!d) continue;
        const { pdf } = portalsPdf(table.table, table.count, p, d);
        if (pdf > 0) est += sky(d) / pdf;
      }
      expect(est / n / truth).toBeCloseTo(1, 2);
    }
  });

  it('is a density: it integrates to one over the sphere, and is zero off the openings and from outside', () => {
    const p = POINTS[0];
    // Over the sphere by a fine grid of (z, phi).
    const [nz, nphi] = [600, 1200];
    let integral = 0;
    for (let i = 0; i < nz; i++) {
      const z = -1 + (2 * (i + 0.5)) / nz;
      const s = Math.sqrt(1 - z * z);
      for (let j = 0; j < nphi; j++) {
        const phi = (2 * Math.PI * (j + 0.5)) / nphi;
        integral += portalsPdf(table.table, table.count, p, [s * Math.cos(phi), s * Math.sin(phi), z]).pdf;
      }
    }
    expect((integral * 4 * Math.PI) / (nz * nphi)).toBeCloseTo(1, 1);
    expect(portalsPdf(table.table, table.count, p, [0, 0, 1]).pdf).toBe(0);
    expect(portalsPdf(table.table, table.count, [-2500, -3000, 1200], [0, 1, 0]).total).toBe(0);
  });
});

describe('the scene the shader gets (G16)', () => {
  const room = (): ReturnType<typeof packScene> => {
    const s = GPU_CASES.portalRoom();
    // The sky's image as the page makes it is the browser's work (core/sky.ts); a small stand-in does for the layout.
    const map = envMap({ width: 8, height: 4, rgb: Float32Array.from({ length: 96 }, (_, i) => 0.2 + (i % 7) * 0.1) });
    return packScene(s, packGeometry(geometryJob(s)), map, glassTables());
  };

  it('lays the portals after everything else and says where, how many and their share', () => {
    const p = room();
    expect(p.features.PORTALS).toBe(true);
    const u = p.uniforms.slice(27 * 4, 28 * 4);
    expect(Array.from(u)).toEqual([p.tables.length - 2 * PORTAL_FLOATS, 2, Math.fround(PORTAL_SHARE), 0]);
    expect(p.uniforms.length).toBe(28 * 4);
    // The first portal's header: K4's window.
    expect(Array.from(p.tables.slice(u[0], u[0] + 3))).toEqual([800, -1500, 800]);
  });

  it('has none without portals or with a black environment, and the same tables as before', () => {
    const s = GPU_CASES.portalRoom();
    const plain = { ...s, portals: undefined };
    const map = envMap({ width: 8, height: 4, rgb: Float32Array.from({ length: 96 }, (_, i) => 0.2 + (i % 7) * 0.1) });
    const a = packScene(plain, packGeometry(geometryJob(plain)), map, glassTables());
    expect(a.features.PORTALS).toBe(false);
    expect(Array.from(a.uniforms.slice(27 * 4))).toEqual([0, 0, 0, 0]);
    const p = room();
    expect(p.tables.length - 2 * PORTAL_FLOATS).toBe(a.tables.length);
    const black = packScene(s, packGeometry(geometryJob(s)), null, glassTables());
    expect(black.features.PORTALS).toBe(false);
  });

  it('makes the tables from the image the card keeps: its pixels go to the card, the luminance of its cells stays (tracer.ts `environmentOn`)', () => {
    const s = GPU_CASES.portalRoom();
    const map = envMap({ width: 8, height: 4, rgb: Float32Array.from({ length: 96 }, (_, i) => 0.2 + (i % 7) * 0.1) })!;
    expect(map.luminance.length).toBe(map.columns * map.rows);
    const kept = { ...map, rgba: new Float32Array(0) };
    const a = packScene(s, packGeometry(geometryJob(s)), map, glassTables());
    const b = packScene(s, packGeometry(geometryJob(s)), kept, glassTables());
    expect(b.features.PORTALS).toBe(true);
    expect(Array.from(b.tables)).toEqual(Array.from(a.tables));
    // The tracer keeps the luminance when it lets the pixels go.
    expect(readFileSync('src/render/gpu/tracer.ts', 'utf8')).toContain('map: map && { ...map, rgba: new Float32Array(0) }');
  });

  it('weighs the light by the sky as the shader sees it: the ramp, the image with its turn, the pins', () => {
    // The ramp: floor, horizon, zenith.
    const ramp = skyLuminance([0.1, 0.3, 0.9], null, { scale: 1, rotationDeg: 0 }, null);
    expect(ramp([0, 0, 1])).toBeCloseTo(0.9, 6);
    expect(ramp([1, 0, 0])).toBeCloseTo(0.3, 6);
    expect(ramp([0, 0, -1])).toBeCloseTo(0.1, 6);
    expect(ramp([0, Math.SQRT1_2, Math.SQRT1_2])).toBeCloseTo(0.3 + 0.6 * Math.SQRT1_2, 6);
    // An image of one bright column: where it is, and turned with the environment.
    const rgb = new Float32Array(16 * 8 * 3);
    for (let y = 0; y < 8; y++) for (let c = 0; c < 3; c++) rgb[(y * 16 + 4) * 3 + c] = 1;
    const map = envMap({ width: 16, height: 8, rgb })!;
    // Column 4 of 16 (its centre at u = 4.5 / 16): the direction whose atan2(-y, x) is 2 pi (u - 0.5).
    const phi = 2 * Math.PI * (4.5 / 16 - 0.5);
    const lit = skyLuminance([0, 0, 0], map, { scale: 2, rotationDeg: 0 }, null);
    expect(lit([Math.cos(phi), -Math.sin(phi), 0])).toBeCloseTo(2, 5);
    expect(lit([-Math.cos(phi), Math.sin(phi), 0])).toBe(0);
    const turned = skyLuminance([0, 0, 0], map, { scale: 1, rotationDeg: 90 }, null);
    // Turned by 90 degrees about Z (wgsl.ts \`envAt\`: x' = y, y' = -x): the column's direction turned by a quarter.
    expect(turned([Math.sin(phi), Math.cos(phi), 0])).toBeCloseTo(1, 5);
    expect(turned([Math.cos(phi), -Math.sin(phi), 0])).toBe(0);
    // A pin of a stop at the zenith adds its light there and nowhere far from it.
    const pins = packPins([{ shape: 0, azDeg: 0, elDeg: 90, size: [10, 0], feather: 0, stops: 0, color: [1, 1, 1] }], 1, 0, 0.3)!;
    const pinned = skyLuminance([0.3, 0.3, 0.3], null, { scale: 1, rotationDeg: 0 }, pins);
    expect(pinned([0, 0, 1])).toBeCloseTo(0.3 + 0.2126 * pins.table[12] + 0.7152 * pins.table[13] + 0.0722 * pins.table[14], 4);
    expect(pinned([1, 0, 0])).toBeCloseTo(0.3, 6);
  });

  it('is in the shader: the light’s sample and the escaped ray’s weight go through the mixture', () => {
    for (const code of [WGSL, WGSL_PLAIN]) {
      expect(code).toContain('override PORTALS: bool = false;');
      expect(code.match(/let e = envSample\(c\.x, u\);/g)?.length).toBe(1);
      expect(code).toContain('heuristic(pdf, chance(lightCount(), c) * envPdf(c.x, d))');
      expect(code).toContain('return sc.port.z * through + (1.0 - sc.port.z) * own;');
      expect(code).not.toMatch(/skySample\(u\); r\.radiance/);
    }
    expect(GPU_CONTROLS.PORTALS).toBe('portalRoom');
  });
});
