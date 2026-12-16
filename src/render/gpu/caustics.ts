// G13: what the card needs to trace the caustics' photons (rt-core `caustics.rs`, `CausticSetup`): which parts focus light, the
// spheres the photons are aimed at, the lights that send them and the radius each pass gathers within. The photons themselves
// are traced by the shader (wgsl-caustics.ts), a pass for each sample, as the engine traces one for each sample index.

import { isCaster, type CasterMaterial } from '../../core/caustics';

type Vec = readonly number[];

/** caustics.rs `MAX_SPHERES`. */
export const MAX_SPHERES = 16;
/** caustics.rs `RADIUS_ALPHA`, as the engine holds it (`f32`). */
export const RADIUS_ALPHA = Math.fround(2 / 3);
/** How many passes' radii the table holds; past it the shader goes on by the same law (the radius falls as the sixth root of the pass). */
export const RADII = 65536;
/** The radius, in pixels, of a scene that does not say (scene/mod.rs `DEFAULT_CAUSTIC_RADIUS`). */
export const DEFAULT_RADIUS_PX = 3;
/** Square millimetres to square metres (caustics.rs `MM2_TO_M2`). */
export const MM2_TO_M2 = 1e-6;

/** caustics.rs `is_caster` (src/core/caustics.ts) without the material that scatters (the caller says whether it does): a scattering medium is a receiver, and photons land on it. */
export function focusesLight(m: CasterMaterial, scatters: boolean): boolean {
  return !scatters && isCaster(m);
}

/** A bounding sphere: its centre and radius. */
export type Sphere = [number, number, number, number];

/** The mesh's own bounds, by its positions. */
const boundsKept = new WeakMap<object, { lo: number[]; hi: number[] }>();
function boundsOf(positions: ArrayLike<number>): { lo: number[]; hi: number[] } {
  const kept = boundsKept.get(positions);
  if (kept) return kept;
  const lo = [Infinity, Infinity, Infinity];
  const hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < positions.length; i++) {
    const a = i % 3;
    if (positions[i] < lo[a]) lo[a] = positions[i];
    if (positions[i] > hi[a]) hi[a] = positions[i];
  }
  const b = { lo, hi };
  boundsKept.set(positions, b);
  return b;
}

const place = (t: Vec, x: number, y: number, z: number): [number, number, number] => [t[0] * x + t[1] * y + t[2] * z + t[3], t[4] * x + t[5] * y + t[6] * z + t[7], t[8] * x + t[9] * y + t[10] * z + t[11]];

/** caustics.rs `instance_bounds`: the box of the eight corners of the mesh's box, moved to the world; null when the mesh is empty. */
function instanceBox(positions: ArrayLike<number>, t: Vec): { lo: number[]; hi: number[] } | null {
  if (positions.length < 3) return null;
  const { lo: a, hi: b } = boundsOf(positions);
  const lo = [Infinity, Infinity, Infinity];
  const hi = [-Infinity, -Infinity, -Infinity];
  for (let k = 0; k < 8; k++) {
    const p = place(t, k & 1 ? b[0] : a[0], k & 2 ? b[1] : a[1], k & 4 ? b[2] : a[2]);
    for (let i = 0; i < 3; i++) (lo[i] = Math.min(lo[i], p[i])), (hi[i] = Math.max(hi[i], p[i]));
  }
  return lo.every(Number.isFinite) && hi.every(Number.isFinite) ? { lo, hi } : null;
}

/** caustics.rs `sphere_of`: a box's centre and half its diagonal. */
function sphereOfBox(b: { lo: number[]; hi: number[] }): Sphere {
  const c = [0, 1, 2].map((i) => (b.lo[i] + b.hi[i]) / 2);
  return [c[0], c[1], c[2], Math.max(0.5 * Math.hypot(b.hi[0] - b.lo[0], b.hi[1] - b.lo[1], b.hi[2] - b.lo[2]), 1e-3)];
}

/**
 * caustics.rs `CausticSetup::new`, the spheres: one for each part that focuses light (a tight one: its box's centre and its farthest vertex), or, past
 * `MAX_SPHERES`, one for all of them. Null: nothing focuses light.
 */
export function causticSpheres(parts: { positions: ArrayLike<number>; transform: Vec }[]): Sphere[] | null {
  const boxes = parts.map((p) => instanceBox(p.positions, p.transform));
  const live = parts.map((_, i) => i).filter((i) => boxes[i]);
  if (live.length === 0) return null;
  if (live.length > MAX_SPHERES) {
    const all = { lo: [Infinity, Infinity, Infinity], hi: [-Infinity, -Infinity, -Infinity] };
    for (const i of live) for (let k = 0; k < 3; k++) (all.lo[k] = Math.min(all.lo[k], boxes[i]!.lo[k])), (all.hi[k] = Math.max(all.hi[k], boxes[i]!.hi[k]));
    return [sphereOfBox(all)];
  }
  return live.map((i) => {
    const box = boxes[i]!;
    const [cx, cy, cz] = [0, 1, 2].map((k) => (box.lo[k] + box.hi[k]) / 2);
    const { positions, transform } = parts[i];
    let r2 = 0;
    for (let v = 0; v + 2 < positions.length; v += 3) {
      const p = place(transform, positions[v], positions[v + 1], positions[v + 2]);
      r2 = Math.max(r2, (p[0] - cx) ** 2 + (p[1] - cy) ** 2 + (p[2] - cz) ** 2);
    }
    const r = Math.sqrt(r2) * 1.0001 + 1e-3;
    return r > 0 && Number.isFinite(r) ? ([cx, cy, cz, r] as Sphere) : sphereOfBox(box);
  });
}

/** caustics.rs `cone_one_minus_cos`: `1 - cos θ` of the cone a sphere of radius `r` at distance `d` subtends. */
export function coneOneMinusCos(r: number, d: number): number {
  const sin2 = (r * r) / (d * d);
  return sin2 / (1 + Math.sqrt(Math.max(0, 1 - sin2)));
}

/** The flux a light at `x` sends at the spheres, roughly: its selection weight (`towards` of `CausticSetup::new`); `normal`: the side a one-sided light shines to. */
export function towards(spheres: readonly Sphere[], x: Vec, normal: Vec | null): number {
  let sum = 0;
  for (const [cx, cy, cz, r] of spheres) {
    const d = [cx - x[0], cy - x[1], cz - x[2]];
    const dist = Math.hypot(d[0], d[1], d[2]);
    const facing = normal ? 0.05 + Math.max(0, (normal[0] * d[0] + normal[1] * d[1] + normal[2] * d[2]) / Math.max(dist, 1e-6)) : 1;
    const omega = dist <= r ? Math.PI : 2 * Math.PI * coneOneMinusCos(r, dist);
    sum += omega * facing;
  }
  return sum;
}

/** The pixel footprint at the camera's target distance, mm (caustics.rs `pixel_footprint`). */
export function pixelFootprint(c: { position: Vec; target: Vec; focalMm: number; sensorMm: number; ortho: boolean; orthoWidth: number; projection?: number; fovXDeg?: number }, width: number, height: number): number {
  const distance = Math.hypot(c.target[0] - c.position[0], c.target[1] - c.position[1], c.target[2] - c.position[2]);
  if (c.projection === 1 || c.projection === 2) return (distance * (c.fovXDeg ?? 360) * Math.fround(Math.PI / 180)) / Math.max(1, width);
  if (c.ortho) return Math.abs(c.orthoWidth) / Math.max(1, width);
  return (distance * c.sensorMm) / (Math.max(1e-3, c.focalMm) * Math.max(1, Math.max(width, height)));
}

/** The first gather radius, mm: `RNDR.caustic_radius` pixels (3 when it is not above 0) across the target's distance. */
export function firstRadius(radiusPx: number, footprint: number): number {
  return Math.max((radiusPx > 0 ? radiusPx : DEFAULT_RADIUS_PX) * footprint, 1e-4);
}

/** caustics.rs `radius`: the gather radius of each pass, `r² = r₁² Π (k + α) / (k + 1)` (Knaus and Zwicker 2011), in `f32` as the engine adds it up. */
export function radiusTable(first: number, n = RADII): Float32Array<ArrayBuffer> {
  const out = new Float32Array(n);
  let r2 = Math.fround(first * first);
  out[0] = Math.fround(Math.sqrt(r2));
  for (let k = 1; k < n; k++) {
    r2 = Math.fround(r2 * Math.fround(Math.fround(k + RADIUS_ALPHA) / Math.fround(k + 1)));
    out[k] = Math.fround(Math.sqrt(r2));
  }
  return out;
}

/** One light that sends photons: 0 a glossy area light, 1 a glossy sun, 2 an emitting part, 3 (G15) a glossy point light, spot or IES light; the light's place in the shader's list; its selection weight. */
export interface PhotonSource {
  kind: 0 | 1 | 2 | 3;
  light: number;
  weight: number;
}

/** What the shader reads of a scene's caustics, in floats (wgsl-caustics.ts `cT`); its places are the constants below. */
export const HEADER = 12;
export const SPHERES_AT = HEADER;
export const SOURCES_AT = SPHERES_AT + MAX_SPHERES * 4;

/** The numbers of the photon pass: the header, the spheres, the sources by the cumulative share of their weight, the radii. */
export function causticBlock(spheres: readonly Sphere[], sources: readonly PhotonSource[], scene: { centre: Vec; radius: number }, maxBounces: number, radii: Float32Array): number[] | null {
  const live = sources.filter((s) => s.weight > 0 && Number.isFinite(s.weight));
  // caustics.rs `build_cdf`, in f32.
  let total = 0;
  for (const s of live) total = Math.fround(total + s.weight);
  if (!(total > 0 && Number.isFinite(total)) || live.length === 0) return null;
  const radiiAt = SOURCES_AT + live.length * 4;
  const out = new Array<number>(radiiAt + radii.length).fill(0);
  out.splice(0, 9, spheres.length, live.length, scene.centre[0], scene.centre[1], scene.centre[2], scene.radius, maxBounces, radiiAt, radii.length);
  spheres.forEach((s, i) => out.splice(SPHERES_AT + i * 4, 4, ...s));
  let acc = 0;
  live.forEach((s, j) => {
    const before = acc;
    acc = Math.fround(acc + s.weight);
    const cdf = j === live.length - 1 ? 1 : Math.fround(acc / total);
    const previous = j === 0 ? 0 : Math.fround(before / total);
    out.splice(SOURCES_AT + j * 4, 4, s.kind, s.light, cdf, Math.fround(cdf - previous));
  });
  for (let k = 0; k < radii.length; k++) out[radiiAt + k] = radii[k];
  return out;
}

/** G15: the photon threads a dispatch of the card aims at: one pass of 16384 (Medium) leaves most of a card idle. */
export const PHOTON_THREADS = 1 << 18;
/** G15: the most passes' maps the card holds at once. */
export const MAX_MAP_SLOTS = 64;
/** G15: the bytes of a photon on the card (4 vec4 as traced, 4 sorted) and of a bucket's start and cursor. */
export const PHOTON_BYTES = 128;
export const HEAD_BYTES = 8;

/**
 * G15: how many passes' photon maps the card traces and holds at once: enough for a dispatch of about PHOTON_THREADS photons, no more
 * than MAX_MAP_SLOTS, than `room` bytes hold (the photons and the grids' counts), nor than a photon's index can say exactly in an `f32`
 * (2^24: the sums' buffer is indexed by them as vec4s). At least one.
 */
export function photonSlots(photons: number, buckets: number, room: number): number {
  if (!(photons > 0)) return 1;
  const byThreads = Math.ceil(PHOTON_THREADS / photons);
  const byIndex = Math.floor(2 ** 24 / photons);
  const byRoom = Math.floor(room / (photons * PHOTON_BYTES + buckets * HEAD_BYTES));
  return Math.max(1, Math.min(byThreads, MAX_MAP_SLOTS, byIndex, byRoom));
}
