// M4: from a public table of the optical constants of a metal (n and k by wavelength) to the pair the catalogue stores, its
// reflectivity and edge tint per RGB channel (core/conductor.ts). Pure: tools/metal-fit.mjs reads the tables
// (tools/assets/metal-nk) and writes src/data/metals.ts; tests/m4-metals.test.ts runs it again and checks the file against it.
//
// The method, all of it ours:
//   1. n(λ) and k(λ) are interpolated linearly in the wavelength between the table's rows, from 380 to 780 nm every 5 nm.
//   2. The spectral reflectance at an angle is the Fresnel equations for a conductor (`fresnelConductor`), unpolarised.
//   3. A spectrum becomes linear sRGB through the CIE 1931 2° colour matching functions (the multi-lobe Gaussian fit of
//      Wyman, Sloan and Shirley, "Simple Analytic Approximations to the CIE XYZ Color Matching Functions", JCGT 2(2), 2013)
//      under an equal-energy light, the XYZ to linear sRGB matrix of IEC 61966-2-1, and a per-channel white balance: the
//      spectrum that is 1 everywhere is (1, 1, 1).
//   4. The reflectivity of each channel is that colour of the normal-incidence spectrum.
//   5. The edge tint of each channel is the `g` whose artist-friendly curve (r, g) is nearest, in least squares over the
//      angles 0° to 89° every degree, to that colour of the spectral reflectance at each angle.

import { artistToNk, fresnelConductor } from './conductor';

/** A table of optical constants: wavelengths in micrometres, ascending. */
export interface NkTable {
  wavelengthUm: number[];
  n: number[];
  k: number[];
}

/** Reads the `tabulated nk` rows (`wavelength n k`, one per line) of a refractiveindex.info database file. */
export function parseNkYaml(text: string): NkTable {
  const t: NkTable = { wavelengthUm: [], n: [], k: [] };
  for (const line of text.split('\n')) {
    const m = /^\s+([0-9.]+(?:[eE][+-]?\d+)?)\s+([0-9.]+(?:[eE][+-]?\d+)?)\s+([0-9.]+(?:[eE][+-]?\d+)?)\s*$/.exec(line);
    if (!m) continue;
    t.wavelengthUm.push(Number(m[1]));
    t.n.push(Number(m[2]));
    t.k.push(Number(m[3]));
  }
  return t;
}

/** The visible range the spectra are integrated over, nm. */
export const LAMBDA_FROM_NM = 380;
export const LAMBDA_TO_NM = 780;
export const LAMBDA_STEP_NM = 5;

/** `(n, k)` at `nm`, linear between the rows of the table; the first or last row outside it. */
export function nkAt(t: NkTable, nm: number): [number, number] {
  const um = nm / 1000;
  const w = t.wavelengthUm;
  if (um <= w[0]) return [t.n[0], t.k[0]];
  if (um >= w[w.length - 1]) return [t.n[w.length - 1], t.k[w.length - 1]];
  let hi = 1;
  while (w[hi] < um) hi++;
  const f = (um - w[hi - 1]) / (w[hi] - w[hi - 1]);
  return [t.n[hi - 1] + f * (t.n[hi] - t.n[hi - 1]), t.k[hi - 1] + f * (t.k[hi] - t.k[hi - 1])];
}

/** Whether the table covers the visible range (the fit refuses a table that does not). */
export function coversVisible(t: NkTable): boolean {
  return t.wavelengthUm[0] <= LAMBDA_FROM_NM / 1000 && t.wavelengthUm[t.wavelengthUm.length - 1] >= LAMBDA_TO_NM / 1000;
}

/** One lobe of the Wyman-Sloan-Shirley fit. */
function lobe(nm: number, mu: number, s1: number, s2: number): number {
  const t = (nm - mu) / (nm < mu ? s1 : s2);
  return Math.exp(-0.5 * t * t);
}

/** CIE 1931 2° colour matching functions, multi-lobe Gaussian fit (JCGT 2(2), 2013, equations 4 to 6). */
export function cieXyz(nm: number): [number, number, number] {
  return [
    1.056 * lobe(nm, 599.8, 37.9, 31.0) + 0.362 * lobe(nm, 442.0, 16.0, 26.7) - 0.065 * lobe(nm, 501.1, 20.4, 26.2),
    0.821 * lobe(nm, 568.8, 46.9, 40.5) + 0.286 * lobe(nm, 530.9, 16.3, 31.1),
    1.217 * lobe(nm, 437.0, 11.8, 36.0) + 0.681 * lobe(nm, 459.0, 26.0, 13.8),
  ];
}

/** XYZ to linear sRGB (IEC 61966-2-1, D65). */
function xyzToRgb([x, y, z]: readonly number[]): number[] {
  return [3.2406 * x - 1.5372 * y - 0.4986 * z, -0.9689 * x + 1.8758 * y + 0.0415 * z, 0.0557 * x - 0.204 * y + 1.057 * z];
}

const WAVELENGTHS: number[] = [];
for (let nm = LAMBDA_FROM_NM; nm <= LAMBDA_TO_NM; nm += LAMBDA_STEP_NM) WAVELENGTHS.push(nm);

/** The white of an equal-energy light in linear sRGB: what each channel is divided by. */
const WHITE = (() => {
  const sum = [0, 0, 0];
  for (const nm of WAVELENGTHS) cieXyz(nm).forEach((v, i) => (sum[i] += v));
  return xyzToRgb(sum);
})();

/** A reflectance spectrum (a value at each of `WAVELENGTHS`) as linear sRGB, white balanced so that 1 everywhere is (1, 1, 1). */
export function spectrumToRgb(values: readonly number[]): number[] {
  const sum = [0, 0, 0];
  WAVELENGTHS.forEach((nm, i) => cieXyz(nm).forEach((v, c) => (sum[c] += v * values[i])));
  return xyzToRgb(sum).map((v, c) => Math.max(0, v / WHITE[c]));
}

/**
 * The colour of the table's metal at `cosI`: its spectral Fresnel reflectance as RGB. A saturated spectrum (gold's red) lands
 * outside sRGB and a channel can come out above one, which no reflectance does: it is clamped.
 */
export function metalColourAt(t: NkTable, cosI: number): number[] {
  return spectrumToRgb(WAVELENGTHS.map((nm) => fresnelConductor(cosI, ...nkAt(t, nm)))).map((v) => Math.min(1, v));
}

/** The fit of one metal: its reflectivity and edge tint per channel, and how far the curve is from the spectral one (RMS per channel). */
export interface MetalFit {
  reflectivity: number[];
  edgeTint: number[];
  rms: number[];
}

/** A reflectivity from which the curve is flat at one whatever the edge tint (the paper's clamp is 0.9999). */
const FLAT_ABOVE = 0.999;

/** The angles the edge tint is fitted over, degrees. */
export const FIT_ANGLES_DEG = Array.from({ length: 90 }, (_, i) => i);

export function fitMetal(t: NkTable): MetalFit {
  if (!coversVisible(t)) throw new Error('the table does not cover 380 to 780 nm');
  const cosines = FIT_ANGLES_DEG.map((d) => Math.cos((d * Math.PI) / 180));
  const target = cosines.map((c) => metalColourAt(t, c));
  const reflectivity = target[0].map((v) => Math.min(0.9999, Math.max(0, v)));
  const edgeTint: number[] = [];
  const rms: number[] = [];
  for (let c = 0; c < 3; c++) {
    const error = (g: number) => {
      const [n, k] = artistToNk(reflectivity[c], g);
      return cosines.reduce((s, mu, i) => s + (fresnelConductor(mu, n, k) - target[i][c]) ** 2, 0);
    };
    // A channel that reflects everything head on reflects everything at every angle: its edge tint changes nothing, and is 1.
    if (reflectivity[c] >= FLAT_ABOVE) {
      edgeTint.push(1);
      rms.push(Math.sqrt(error(1) / cosines.length));
      continue;
    }
    // The error is smooth in g with one minimum on [0, 1]: a grid, then the golden section inside its best cell.
    let best = 0;
    for (let i = 1; i <= 100; i++) if (error(i / 100) < error(best / 100)) best = i;
    let [lo, hi] = [Math.max(0, (best - 1) / 100), Math.min(1, (best + 1) / 100)];
    const phi = (Math.sqrt(5) - 1) / 2;
    for (let i = 0; i < 40; i++) {
      const [a, b] = [hi - phi * (hi - lo), lo + phi * (hi - lo)];
      if (error(a) < error(b)) hi = b;
      else lo = a;
    }
    const g = (lo + hi) / 2;
    edgeTint.push(g);
    rms.push(Math.sqrt(error(g) / cosines.length));
  }
  return { reflectivity, edgeTint, rms };
}
