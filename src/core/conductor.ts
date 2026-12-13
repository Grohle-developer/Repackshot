// M4: the Fresnel reflectance of a metal from its artist-friendly parameters, the TypeScript twin of
// engine/crates/rt-core/src/bsdf/conductor.rs (read its header for the derivation). The pair is Gulbrandsen's
// "Artist Friendly Metallic Fresnel" (Journal of Computer Graphics Techniques 3(4), 2014): the reflectivity `r` of the metal
// at normal incidence and an edge tint `g` that says how its reflectance climbs to one at grazing angles (1: the brightest
// edge, 0: the darkest, the curve of a dielectric). What this module is for: the catalogue's metals are fitted from public
// tables of n and k (data/metals.ts, tools/metal-fit.mjs), the Fast preview picks a Schlick colour from the same curve, and the
// GPU's surface records need the curve's average (render/gpu/scene.ts). The engine does its own arithmetic in f32.

/** Largest reflectivity the inversion accepts: `k` is real below it. */
export const MAX_REFLECTIVITY = 0.9999;

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** `(n, k)` of one channel from its reflectivity and edge tint (both clamped to their range). */
export function artistToNk(reflectivity: number, edgeTint: number): [number, number] {
  const r = clamp(reflectivity, 0, MAX_REFLECTIVITY);
  const g = clamp(edgeTint, 0, 1);
  const sr = Math.sqrt(r);
  const nMin = (1 - r) / (1 + r);
  const nMax = (1 + sr) / (1 - sr);
  const n = g * nMin + (1 - g) * nMax;
  const k2 = Math.max(0, ((n + 1) * (n + 1) * r - (n - 1) * (n - 1)) / (1 - r));
  return [n, Math.sqrt(k2)];
}

/** `(reflectivity, edge tint)` of one channel from its `n` and `k`: the inverse of `artistToNk`. */
export function nkToArtist(n: number, k: number): [number, number] {
  const r = clamp(((n - 1) * (n - 1) + k * k) / ((n + 1) * (n + 1) + k * k), 0, MAX_REFLECTIVITY);
  const sr = Math.sqrt(r);
  const nMin = (1 - r) / (1 + r);
  const nMax = (1 + sr) / (1 - sr);
  const span = nMax - nMin;
  return [r, span > 1e-9 ? clamp((nMax - n) / span, 0, 1) : 1];
}

/**
 * Fresnel reflectance of unpolarised light arriving from the air at `cosI` on a conductor of index `n + i k`: the Fresnel
 * equations for an absorbing medium averaged over the two polarisations (Born and Wolf, Principles of Optics, 13.4).
 */
export function fresnelConductor(cosI: number, n: number, k: number): number {
  const c = clamp(cosI, 0, 1);
  const c2 = c * c;
  const s2 = 1 - c2;
  const t = n * n - k * k - s2;
  const w2 = Math.sqrt(t * t + 4 * n * n * k * k);
  const a = Math.sqrt(Math.max(0, 0.5 * (w2 + t)));
  const rs = (w2 - 2 * a * c + c2) / Math.max(1e-12, w2 + 2 * a * c + c2);
  const up = c2 * w2 + s2 * s2;
  const cross = 2 * a * c * s2;
  const rp = (rs * (up - cross)) / Math.max(1e-12, up + cross);
  return clamp(0.5 * (rs + rp), 0, 1);
}

/** Nodes and weights of 8-point Gauss-Legendre quadrature on [0, 1] (as rt-core's `bsdf::energy`). */
const GAUSS_8: readonly (readonly [number, number])[] = [
  [0.019855072, 0.05061427],
  [0.10166676, 0.11119052],
  [0.2372338, 0.15685332],
  [0.40828268, 0.18134189],
  [0.5917173, 0.18134189],
  [0.7627662, 0.15685332],
  [0.8983332, 0.11119052],
  [0.9801449, 0.05061427],
];

/** The reflectance of `(n, k)` averaged over the hemisphere with the cosine weight, `2 ∫ F(μ) μ dμ`. */
export function conductorAverage(n: number, k: number): number {
  return GAUSS_8.reduce((sum, [mu, w]) => sum + fresnelConductor(mu, n, k) * 2 * mu * w, 0);
}

/** A metal's reflectivity and edge tint, linear RGB. */
export interface ArtistMetal {
  reflectivity: readonly number[];
  edgeTint: readonly number[];
}

/** Per channel `(n, k)` of a metal. */
export function metalNk(m: ArtistMetal): { n: number[]; k: number[] } {
  const pairs = [0, 1, 2].map((c) => artistToNk(m.reflectivity[c], m.edgeTint[c]));
  return { n: pairs.map((p) => p[0]), k: pairs.map((p) => p[1]) };
}

/** The Fresnel reflectance of a metal at `cosI`, per channel. */
export function metalFresnel(m: ArtistMetal, cosI: number): number[] {
  const { n, k } = metalNk(m);
  return [0, 1, 2].map((c) => fresnelConductor(cosI, n[c], k[c]));
}

/** The hemispherical average of a metal's Fresnel, per channel. */
export function metalAverage(m: ArtistMetal): number[] {
  const { n, k } = metalNk(m);
  return [0, 1, 2].map((c) => conductorAverage(n[c], k[c]));
}

/**
 * The closest Schlick `F0` for a metal, per channel (three.js shades a metal as Schlick from its colour up to white: it has
 * no edge tint): the one whose Schlick curve has the same hemispherical average as the metal's own. Schlick's average is
 * `F0 + (1 - F0) / 21` (`2 ∫ (1 - μ)^5 μ dμ = 1 / 21`), so `F0 = (avg - 1/21) / (20/21)`.
 */
export function schlickColourOf(m: ArtistMetal): number[] {
  return metalAverage(m).map((avg) => clamp((avg - 1 / 21) / (20 / 21), 0, 1));
}
