// M7: thin-film coatings, the page's side. The model is the engine's (engine/crates/rt-core/src/bsdf/film.rs, which
// documents it: Born and Wolf's characteristic matrix of one or two layers, Macleod's admittances, 12 wavelengths
// summed into linear sRGB); this file is its twin for what the page draws itself (the Fast preview's tinted reflection,
// the coating's swatch, the numbers the tests compare with the engine's) and the one place that says which layers a
// coating is.

/** What a material's coating is (`coating` parameter of the SIMPLE and GLASS families). */
export type CoatingKind = 'NONE' | 'MULTICOAT' | 'AR' | 'CUSTOM' | 'DICHROIC';

export const COATING_KINDS: readonly CoatingKind[] = ['NONE', 'MULTICOAT', 'AR', 'CUSTOM', 'DICHROIC'];

/** Index of magnesium fluoride, the single-layer anti-reflective coating of the catalogue. */
export const MGF2_INDEX = 1.38;
/** The second layer of the multicoat, under the MgF2 one: a half wave of a high index (the engine's tests use the same). */
export const MULTICOAT_INNER_INDEX = 1.8;
/** The inner layer of the multicoat is a half wave of this share of the design wavelength (found by a search: the nearest to a green residue head on). */
export const MULTICOAT_INNER_RATIO = 0.92;
/** The largest thickness the engine reads for a layer. */
export const MAX_FILM_NM = 1000;

/** The default of the `coatingNm` parameter of each kind: a quarter wave of green MgF2 (99.6 nm), the multicoat's design wavelength (the one that reads magenta head on and green leaning over), a custom film. */
export const DEFAULT_COATING_NM: Readonly<Record<CoatingKind, number>> = { NONE: 0, MULTICOAT: 620, AR: 99.6, CUSTOM: 120, DICHROIC: 500 };

/** `[d1, n1, d2, n2]`: two layers from the outside in, each a thickness in nanometres and an index (0: no layer). */
export type FilmLayers = [number, number, number, number];

/**
 * The layers of a coating. `nm` is the thickness of `AR` and `CUSTOM`, and the wavelength a `MULTICOAT` is a quarter of
 * (a quarter-wave of MgF2 over a half-wave of a 1.8 layer: magenta head on and green leaning over at 620 nm). `index` is the
 * index of `CUSTOM`. `DICHROIC` is the two-layer stack of an infrared-cut filter, `nm` the centre of the cyan it reflects. `null` is no film.
 */
export function coatingLayers(kind: CoatingKind, nm: number, index: number): FilmLayers | null {
  const clampNm = (v: number) => Math.min(Math.max(Number.isFinite(v) ? v : 0, 0), MAX_FILM_NM);
  if (kind === 'AR') {
    const d = clampNm(nm);
    return d > 0 ? [d, MGF2_INDEX, 0, 1] : null;
  }
  if (kind === 'CUSTOM') {
    const d = clampNm(nm);
    return d > 0 ? [d, Math.min(Math.max(Number.isFinite(index) ? index : 1.38, 1), 4), 0, 1] : null;
  }
  if (kind === 'MULTICOAT') {
    const l = clampNm(nm);
    if (!(l > 0)) return null;
    return [clampNm(l / (4 * MGF2_INDEX)), MGF2_INDEX, clampNm((MULTICOAT_INNER_RATIO * l) / (2 * MULTICOAT_INNER_INDEX)), MULTICOAT_INNER_INDEX];
  }
  if (kind === 'DICHROIC') {
    // A two-layer stack (n 1.7 over n 2.0, 240 and 110 nm at 500 nm) that reflects a cyan band, and none of the red: the coating of an
    // infrared-cut filter. `nm` is the centre of the band it reflects, the layers scale with it.
    const l = clampNm(nm);
    return l > 0 ? [clampNm((240 * l) / 500), 1.7, clampNm((110 * l) / 500), 2.0] : null;
  }
  return null;
}

const finite = (v: unknown, fallback: number): number => (typeof v === 'number' && Number.isFinite(v) ? v : fallback);

/** The film of a material's coating parameters (`coating`, `coatingNm`, `coatingIndex`), or null when it has none. */
export function coatingOf(p: Readonly<Record<string, unknown>>): FilmLayers | null {
  const kind = typeof p.coating === 'string' && (COATING_KINDS as readonly string[]).includes(p.coating) ? (p.coating as CoatingKind) : 'NONE';
  return coatingLayers(kind, finite(p.coatingNm, DEFAULT_COATING_NM[kind]), finite(p.coatingIndex, MGF2_INDEX));
}

/** `Film::from_numbers` of the engine: the layers as it reads them (thicknesses to 0..MAX_FILM_NM, indices to 1..4, a layer that is not finite or thick is none), or null when both are none. */
export function sanitizeFilm(v: readonly number[] | undefined | null): FilmLayers | null {
  if (!v || v.length < 4) return null;
  const layer = (d: number, n: number): [number, number] => (Number.isFinite(d) && Number.isFinite(n) && d > 0 ? [Math.min(d, MAX_FILM_NM), Math.min(Math.max(n, 1), 4)] : [0, 1]);
  const [a, b] = [layer(v[0], v[1]), layer(v[2], v[3])];
  return a[0] > 0 || b[0] > 0 ? [a[0], a[1], b[0], b[1]] : null;
}

/** The thickness of a quarter wave of `lambda` nm in a layer of index `n`. */
export const quarterWaveNm = (lambda: number, n: number) => lambda / (4 * n);

export const WAVELENGTH_NM = [400, 430, 460, 490, 520, 550, 580, 610, 640, 670, 700, 730] as const;
/** Linear sRGB weights of each wavelength (tools/film-weights.mjs); every column adds up to one. */
export const WEIGHTS: readonly (readonly [number, number, number])[] = [
  [0.001549, -0.0019628, 0.0185296],
  [0.05486, -0.060112, 0.4349609],
  [-0.0025592, -0.0315263, 0.5214308],
  [-0.137947, 0.1216643, 0.1304402],
  [-0.2637185, 0.3833587, -0.0139759],
  [-0.0353346, 0.420197, -0.0452686],
  [0.4354699, 0.2052624, -0.0319869],
  [0.6175339, -0.0078343, -0.0110737],
  [0.2823225, -0.027204, -0.002341],
  [0.0454163, -0.0024712, -0.0005962],
  [0.0023988, 0.0005481, -0.0001097],
  [0.000009, 0.0000801, -0.0000094],
];
const METAL_ANCHOR_NM = [450, 550, 620] as const;

type C = readonly [number, number];
const cadd = (a: C, b: C): C => [a[0] + b[0], a[1] + b[1]];
const csub = (a: C, b: C): C => [a[0] - b[0], a[1] - b[1]];
const cmul = (a: C, b: C): C => [a[0] * b[0] - a[1] * b[1], a[0] * b[1] + a[1] * b[0]];
const cscale = (a: C, s: number): C => [a[0] * s, a[1] * s];
const cnorm2 = (a: C) => a[0] * a[0] + a[1] * a[1];
const cdiv = (a: C, b: C): C => {
  const d = Math.max(cnorm2(b), 1e-30);
  return [(a[0] * b[0] + a[1] * b[1]) / d, (a[1] * b[0] - a[0] * b[1]) / d];
};
const csqrt = (a: C): C => {
  const m = Math.sqrt(cnorm2(a));
  const re = Math.sqrt(Math.max(0, 0.5 * (m + a[0])));
  const im = Math.sqrt(Math.max(0, 0.5 * (m - a[0])));
  return [re, a[1] < 0 ? -im : im];
};
function cosIn(n: C, s0: number): C {
  const q = cdiv([s0 * s0, 0], cmul(n, n));
  const c = csqrt([1 - q[0], -q[1]]);
  const y = cmul(n, c);
  return y[1] > 0 || (y[1] === 0 && y[0] < 0) ? cscale(c, -1) : c;
}

/** The reflectance of the stack at one wavelength, averaged over the two polarisations (the engine's `reflectance_at`). */
export function reflectanceAt(wavelength: number, cos0: number, n0: number, layers: FilmLayers, substrate: C): number {
  cos0 = Math.min(Math.max(cos0, 1e-4), 1);
  const s0 = n0 * Math.sqrt(Math.max(0, 1 - cos0 * cos0));
  const cs = cosIn(substrate, s0);
  const stack: [number, number][] = [
    [layers[0], layers[1]],
    [layers[2], layers[3]],
  ];
  const cl: C[] = stack.map(([d, n]) => (d > 0 ? cosIn([n, 0], s0) : ([1, 0] as C)));
  let total = 0;
  for (const p of [false, true]) {
    const eta = (n: C, c: C): C => (p ? cdiv(n, c) : cmul(n, c));
    const eta0 = eta([n0, 0], [cos0, 0]);
    let b: C = [1, 0];
    let c: C = eta(substrate, cs);
    for (let j = 1; j >= 0; j--) {
      const [d, n] = stack[j];
      if (d <= 0) continue;
      const nj: C = [n, 0];
      const etaj = eta(nj, cl[j]);
      const delta = cscale(cmul(nj, cl[j]), (2 * Math.PI * d) / wavelength);
      const [sa, ca] = [Math.sin(delta[0]), Math.cos(delta[0])];
      const [eb, emb] = [Math.exp(delta[1]), Math.exp(-delta[1])];
      const [cosh, sinh] = [0.5 * (eb + emb), 0.5 * (eb - emb)];
      const cosD: C = [ca * cosh, -sa * sinh];
      const sinD: C = [sa * cosh, ca * sinh];
      const iSin: C = [-sinD[1], sinD[0]];
      const nb = cadd(cmul(cosD, b), cmul(cdiv(iSin, etaj), c));
      const nc = cadd(cmul(cmul(iSin, etaj), b), cmul(cosD, c));
      b = nb;
      c = nc;
    }
    total += cnorm2(csub(cmul(eta0, b), c)) / Math.max(cnorm2(cadd(cmul(eta0, b), c)), 1e-30);
  }
  return Math.min(Math.max(0.5 * total, 0), 1);
}

const clamp01 = (v: number) => Math.min(Math.max(v, 0), 1);

/** The film's reflectance in linear sRGB over a dielectric of index `n2`, from a medium of index `n0` (the engine's `over_dielectric`). */
export function filmOverDielectric(layers: FilmLayers, cos: number, n0 = 1, n2 = 1.52): [number, number, number] {
  const out = [0, 0, 0];
  WAVELENGTH_NM.forEach((l, i) => {
    const r = reflectanceAt(l, cos, n0, layers, [n2, 0]);
    for (let c = 0; c < 3; c++) out[c] += WEIGHTS[i][c] * r;
  });
  return out.map(clamp01) as [number, number, number];
}

/** The film over a metal of `(n, k)` per channel (red, green, blue), in air (the engine's `over_metal`). */
export function filmOverMetal(layers: FilmLayers, cos: number, nk: readonly [number, number][]): [number, number, number] {
  const [r, g, b] = [nk[0], nk[1], nk[2]];
  const at = (l: number): C => {
    const [lo, hi, t] =
      l <= METAL_ANCHOR_NM[0]
        ? [b, b, 0]
        : l <= METAL_ANCHOR_NM[1]
          ? [b, g, (l - METAL_ANCHOR_NM[0]) / (METAL_ANCHOR_NM[1] - METAL_ANCHOR_NM[0])]
          : l <= METAL_ANCHOR_NM[2]
            ? [g, r, (l - METAL_ANCHOR_NM[1]) / (METAL_ANCHOR_NM[2] - METAL_ANCHOR_NM[1])]
            : [r, r, 0];
    return [lo[0] + (hi[0] - lo[0]) * t, -(lo[1] + (hi[1] - lo[1]) * t)];
  };
  const out = [0, 0, 0];
  WAVELENGTH_NM.forEach((l, i) => {
    const v = reflectanceAt(l, cos, 1, layers, at(l));
    for (let c = 0; c < 3; c++) out[c] += WEIGHTS[i][c] * v;
  });
  return out.map(clamp01) as [number, number, number];
}

/**
 * The colour of a coating's reflection for the Fast preview: its reflectance over a glass of index `ior` at two angles
 * (head on and leaning over, 50 degrees), averaged and normalised by its peak into a tint in `[0, 1]`, plus the share
 * of light it reflects head on. The preview has one reflection colour, not an angle: it shows the mean hue, and says
 * so (the Full engine draws the shift).
 */
export function previewFilm(layers: FilmLayers, ior = 1.52): { tint: [number, number, number]; head: number } {
  const a = filmOverDielectric(layers, 1, 1, ior);
  const b = filmOverDielectric(layers, Math.cos((50 * Math.PI) / 180), 1, ior);
  const mean = a.map((v, c) => 0.5 * (v + b[c]));
  const peak = Math.max(...mean, 1e-6);
  return { tint: mean.map((v) => clamp01(v / peak)) as [number, number, number], head: (a[0] + a[1] + a[2]) / 3 };
}
