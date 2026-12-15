// W1: the pins of the environment on the card: what rt-core's `environment/pins.rs` prepares (the shapes, the radiance each gets
// from its stops, the flux that picks one) laid out for the shader, which evaluates, samples and weighs them as the engine does
// (wgsl.ts `pinsRadiance`, `pinsPdf`, `pinsSample`, and the mixture with the environment's own distribution in `sky`, `skyPdf`
// and `skySample`).

/** A pin as the scene carries it (src/io/rsb.ts `EnvPinWire`, rt-core `EnvPin`). */
export interface GpuPin {
  shape: number;
  azDeg: number;
  elDeg: number;
  size: readonly number[];
  feather: number;
  stops: number;
  color: readonly number[];
}

/** Floats of one pin in the tables (see `packPins`). */
export const PIN_FLOATS = 20;

/** The pins laid out for the tables, and what the scene needs to know of them. */
export interface PinPack {
  /** `PIN_FLOATS` floats a pin. */
  table: Float32Array;
  count: number;
  /** The share of the samples that go to the pins (the engine's `Overlay.share`). */
  share: number;
  /** `integral(L) d omega` of every pin, as luminance. */
  flux: number;
}

const E_REF = Math.PI;
const RINGS = 512;
const PERIMETER = 256;
const DISC_CELLS = 2048;
const MAX_HALF_DEG = 89;
const MAX_RADIUS_DEG = 90;
const MIN_RADIUS_DEG = 0.01;
const MAX_STOPS = 24;
const MIN_SHARE = 0.05;
const MAX_SHARE = 0.95;
const RAD = Math.PI / 180;

/** `pins::edge`: the smooth edge of a shape. */
export function pinEdge(m: number, feather: number): number {
  if (feather <= 0) return m <= 1 ? 1 : 0;
  const t = Math.min(1, Math.max(0, (1 - m) / feather));
  return t * t * (3 - 2 * t);
}

/** `disc_integrals`: `[U, solid]` of a disc of `radius` radians. */
export function discIntegrals(radius: number, feather: number): [number, number] {
  let unit = 0;
  let solid = 0;
  const d = radius / DISC_CELLS;
  for (let i = 0; i < DISC_CELLS; i++) {
    const theta = (i + 0.5) * d;
    const cover = pinEdge(theta / radius, feather);
    const s = Math.sin(theta);
    unit += cover * Math.cos(theta) * s * d;
    solid += cover * s * d;
  }
  return [2 * Math.PI * unit, 2 * Math.PI * solid];
}

/** `rect_integrals`: `[U, solid]` of a rectangle of half-sizes `a`, `b` (the tangents of its half angles). */
export function rectIntegrals(a: number, b: number, feather: number): [number, number] {
  let unit = 0;
  let solid = 0;
  const dm = 1 / RINGS;
  for (let i = 0; i < RINGS; i++) {
    const m = (i + 0.5) * dm;
    const cover = pinEdge(m, feather);
    if (cover <= 0) continue;
    let ringUnit = 0;
    let ringSolid = 0;
    for (let j = 0; j < PERIMETER; j++) {
      const t = (2 * ((j + 0.5) / PERIMETER) - 1) * m;
      for (const [x, y] of [
        [m * a, t * b],
        [t * a, m * b],
      ]) {
        const rho2 = 1 + x * x + y * y;
        ringUnit += 1 / (rho2 * rho2);
        ringSolid += 1 / (rho2 * Math.sqrt(rho2));
      }
    }
    const w = (8 * a * b * m * dm) / (2 * PERIMETER);
    unit += cover * ringUnit * w;
    solid += cover * ringSolid * w;
  }
  return [unit, solid];
}

/**
 * The pins of an environment of `strength`, turned by `rotationDeg` about +Z (the sky: 0), for the tables; `baseMean` is the mean
 * radiance of the environment without them (0 when it is black), which decides their share of the samples. Null: nothing emits.
 *
 * Per pin, 20 floats: 0-2 the axis `n` in the world, 3 the kind (0 a disc, 1 a rectangle); 4-6 the tangent `t`, 7 the feather; 8-10
 * the other tangent `b`, 11 the cumulative share of the flux; 12-14 the radiance where the coverage is 1; 16, 17 a disc's cosine
 * and angle of radius, or a rectangle's two half-sizes (tangents); the rest zero.
 */
export function packPins(pins: readonly GpuPin[] | undefined, strength: number, rotationDeg: number, baseMean: number): PinPack | null {
  if (!pins || pins.length === 0) return null;
  const k = Math.max(0, strength);
  const sr = Math.sin(rotationDeg * RAD);
  const cr = Math.cos(rotationDeg * RAD);
  const turn = (v: number[]): number[] => [cr * v[0] - sr * v[1], sr * v[0] + cr * v[1], v[2]];
  const rows: { floats: number[]; flux: number }[] = [];
  for (const p of pins) {
    const sa = Math.sin(p.azDeg * RAD);
    const ca = Math.cos(p.azDeg * RAD);
    const se = Math.sin(p.elDeg * RAD);
    const ce = Math.cos(p.elDeg * RAD);
    const n = [ce * sa, -ce * ca, se];
    const t = [ca, sa, 0];
    const b = [n[1] * t[2] - n[2] * t[1], n[2] * t[0] - n[0] * t[2], n[0] * t[1] - n[1] * t[0]];
    const feather = Math.max(0, p.feather);
    let kind = 0;
    let g0 = 0;
    let g1 = 0;
    let unit: number;
    let solid: number;
    if (p.shape === 0) {
      const radius = Math.min(MAX_RADIUS_DEG, Math.max(MIN_RADIUS_DEG, p.size[0])) * RAD;
      [unit, solid] = discIntegrals(radius, feather);
      g0 = Math.cos(radius);
      g1 = radius;
    } else {
      kind = 1;
      const half = (w: number) => Math.tan(Math.min(MAX_HALF_DEG, Math.max(0.005, 0.5 * w)) * RAD);
      g0 = half(p.size[0]);
      g1 = half(p.size[1]);
      [unit, solid] = rectIntegrals(g0, g1, feather);
    }
    if (!(unit > 0 && solid > 0)) continue;
    const l = ((E_REF * 2 ** Math.min(MAX_STOPS, Math.max(-MAX_STOPS, p.stops))) / unit) * k;
    const radiance = p.color.map((c) => Math.max(0, c) * l);
    const flux = (0.2126 * radiance[0] + 0.7152 * radiance[1] + 0.0722 * radiance[2]) * solid;
    if (!(flux > 0 && Number.isFinite(flux))) continue;
    const nw = turn(n);
    const tw = turn(t);
    const bw = turn(b);
    rows.push({ floats: [nw[0], nw[1], nw[2], kind, tw[0], tw[1], tw[2], feather, bw[0], bw[1], bw[2], 0, radiance[0], radiance[1], radiance[2], 0, g0, g1, 0, 0], flux });
  }
  const flux = rows.reduce((s, r) => s + r.flux, 0);
  if (rows.length === 0 || !(flux > 0 && Number.isFinite(flux))) return null;
  const table = new Float32Array(rows.length * PIN_FLOATS);
  let acc = 0;
  rows.forEach((r, i) => {
    acc += r.flux / flux;
    r.floats[11] = i === rows.length - 1 ? 1 : acc;
    table.set(r.floats, i * PIN_FLOATS);
  });
  const base = 4 * Math.PI * baseMean;
  const share = base > 0 ? Math.min(MAX_SHARE, Math.max(MIN_SHARE, flux / (flux + base))) : 1;
  return { table, count: rows.length, share, flux };
}
