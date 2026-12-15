// The builder of the environment library (phase W2): turns a recipe of src/data/environments.ts into an equirectangular
// panorama at any width, in the engine's convention (core/sky.ts `panoramaDirection`: the centre of the image looks
// along +X, rows from the top, u = 1/2 + atan2(-y, x) / 2 pi), linear, in paper whites (env-sky.ts). Pure and
// deterministic: the same recipe and width give the same floats, in the browser, in Node and in the tests.
//
//   * A studio recipe is painted: fields (a uniform dome, a floor, a gradient, a cyclorama) and pins (rectangle, strip,
//     disc, ring), each pin solved so that a card facing it gets exactly the illuminance it was given in stops, whatever
//     the feather and the pixel size (research §4.1: paint the coverage, integrate E_unit, set L = E / E_unit).
//   * An outdoor recipe is a sky (env-sky.ts) plus its sun, moon and stars, painted with their flux conserved.
//   * An indoor recipe is a room, baked by env-rooms.ts.
//
// `recipeHash` is the sha-256 of the recipe's data and `mapHash` the one of the panorama at MAP_HASH_WIDTH, each pixel
// quantised to 1/64 of a stop: the thumbnail manifest pins both, so a recipe or a builder that changes without the
// thumbnails being rendered again fails tests/w2-environments.test.ts.

import { ENV_RECIPES, envRecipe, type EnvField, type EnvPin, type EnvRecipe, type EnvSky, type EnvStudio } from '../data/environments';
import { buildRoom } from './env-rooms';
import { kelvinTint, pixelDirection, recipeDirection, SkyField, skyOfRecipe, type Rgb, type SkyDisc } from './env-sky';
import { sha256Hex } from './sha256';
import { isLivePin } from './env-pins';

/** A panorama: linear RGB floats, rows from the top, twice as wide as high. */
export interface EnvMap {
  width: number;
  height: number;
  rgb: Float32Array;
}

/** The width a recipe is applied at: 2 MB as a Radiance file, enough for the preview and sharp strips of 5 degrees. */
export const ENV_APPLY_WIDTH = 1024;
/** The width the hash of a map is taken at. */
export const MAP_HASH_WIDTH = 256;
/** The width of the thumbnails' environment: what the renderer sees behind and around the reference balls. */
export const THUMB_ENV_WIDTH = 1024;

const DEG = Math.PI / 180;

/** Per-column and per-row tables of a `w x h` panorama: the directions are `[st cos(phi), -st sin(phi), ct]`. */
interface Tables {
  w: number;
  h: number;
  cosPhi: Float64Array;
  sinPhi: Float64Array;
  st: Float64Array;
  ct: Float64Array;
  /** Solid angle of a pixel of each row, sr. */
  omega: Float64Array;
}

function tables(w: number, h: number): Tables {
  const cosPhi = new Float64Array(w);
  const sinPhi = new Float64Array(w);
  for (let x = 0; x < w; x++) {
    const phi = 2 * Math.PI * ((x + 0.5) / w - 0.5);
    cosPhi[x] = Math.cos(phi);
    sinPhi[x] = Math.sin(phi);
  }
  const st = new Float64Array(h);
  const ct = new Float64Array(h);
  const omega = new Float64Array(h);
  for (let y = 0; y < h; y++) {
    const th = (Math.PI * (y + 0.5)) / h;
    st[y] = Math.sin(th);
    ct[y] = Math.cos(th);
    omega[y] = ((2 * Math.PI) / w) * (Math.cos((Math.PI * y) / h) - Math.cos((Math.PI * (y + 1)) / h));
  }
  return { w, h, cosPhi, sinPhi, st, ct, omega };
}

const smoothstep = (x: number) => {
  const t = Math.min(1, Math.max(0, x));
  return t * t * (3 - 2 * t);
};
/** Coverage of a shape at normalised distance m (1 at its edge): 1 inside, a smooth edge of width `feather` inside it. */
const edge = (m: number, feather: number) => (feather <= 0 ? (m <= 1 ? 1 : 0) : smoothstep((1 - m) / feather));

// ---------------------------------------------------------------- pins

/** The pin's coverage at a direction, 0..1. */
type Coverage = (dx: number, dy: number, dz: number) => number;

function pinFrame(p: EnvPin): { n: [number, number, number]; t: [number, number, number]; b: [number, number, number] } {
  const n = recipeDirection(p.az, p.el);
  const a = p.az * DEG;
  const t: [number, number, number] = [Math.cos(a), Math.sin(a), 0];
  // b = n x t: up for a horizontal axis.
  const b: [number, number, number] = [n[1] * t[2] - n[2] * t[1], n[2] * t[0] - n[0] * t[2], n[0] * t[1] - n[1] * t[0]];
  return { n, t, b };
}

function coverageOf(p: EnvPin): { n: [number, number, number]; cover: Coverage } {
  const { n, t, b } = pinFrame(p);
  const feather = Math.max(0, p.feather);
  if (p.shape === 'R' || p.shape === 'S') {
    const A = Math.tan(Math.min(89, (p.w ?? 10) / 2) * DEG);
    const B = Math.tan(Math.min(89, (p.h ?? 10) / 2) * DEG);
    const panes = p.panes;
    return {
      n,
      cover(dx, dy, dz) {
        const c = dx * n[0] + dy * n[1] + dz * n[2];
        if (c <= 1e-3) return 0;
        const x = (dx * t[0] + dy * t[1] + dz * t[2]) / c;
        const y = (dx * b[0] + dy * b[1] + dz * b[2]) / c;
        const m = Math.max(Math.abs(x) / A, Math.abs(y) / B);
        if (m >= 1) return 0;
        let v = edge(m, feather);
        if (panes && v > 0) {
          // Bars between the panes, a fixed angle thick (an approximation in the gnomonic plane).
          const wDeg = p.w ?? 10;
          const hDeg = p.h ?? 10;
          const fx = ((x / A + 1) / 2) * panes.cols;
          const fy = ((y / B + 1) / 2) * panes.rows;
          const mx = Math.round(fx);
          const my = Math.round(fy);
          const hx = (panes.bar / wDeg) * panes.cols * 0.5;
          const hy = (panes.bar / hDeg) * panes.rows * 0.5;
          if ((mx > 0 && mx < panes.cols && Math.abs(fx - mx) < hx) || (my > 0 && my < panes.rows && Math.abs(fy - my) < hy)) v = 0;
        }
        return v;
      },
    };
  }
  const rOut = Math.max(0.01, p.r ?? 10) * DEG;
  const rIn = Math.max(0, p.rIn ?? 0) * DEG;
  const spokes = p.spokes ?? 0;
  return {
    n,
    cover(dx, dy, dz) {
      const c = dx * n[0] + dy * n[1] + dz * n[2];
      if (c <= 0) return 0;
      const ang = Math.acos(Math.min(1, c));
      if (ang >= rOut) return 0;
      let v = edge(ang / rOut, feather);
      if (p.shape === 'O') v *= 1 - edge(ang / Math.max(rIn, 1e-4), feather);
      if (spokes > 0 && v > 0) {
        const x = dx * t[0] + dy * t[1] + dz * t[2];
        const y = dx * b[0] + dy * b[1] + dz * b[2];
        const rib = 0.5 + 0.5 * Math.cos(spokes * Math.atan2(y, x));
        v *= 1 - 0.4 * rib ** 12;
      }
      return v;
    },
  };
}

/** Adds a pin to `rgb`: painted, then scaled so that a card facing it gets exactly E = E_ref * 2^stops. */
function paintPin(rgb: Float32Array, tb: Tables, p: EnvPin): void {
  const { n, cover } = coverageOf(p);
  const { w, h } = tb;
  const cov = new Float32Array(w * h);
  let unit = 0;
  for (let y = 0; y < h; y++) {
    const st = tb.st[y];
    const dz = tb.ct[y];
    for (let x = 0; x < w; x++) {
      const dx = st * tb.cosPhi[x];
      const dy = -st * tb.sinPhi[x];
      const c = cover(dx, dy, dz);
      if (c > 0) {
        cov[y * w + x] = c;
        unit += c * Math.max(0, dx * n[0] + dy * n[1] + dz * n[2]) * tb.omega[y];
      }
    }
  }
  if (unit <= 0) return;
  // E_ref is pi in paper whites; the light's illuminance in the same units.
  const L = (Math.PI * 2 ** p.stops) / unit;
  const tint = kelvinTint(p.k);
  for (let i = 0; i < w * h; i++) {
    const c = cov[i];
    if (c > 0) for (let k = 0; k < 3; k++) rgb[3 * i + k] += L * c * tint[k];
  }
}

// ---------------------------------------------------------------- fields

function paintField(rgb: Float32Array, tb: Tables, f: EnvField): void {
  const { w, h } = tb;
  const add = (i: number, v: number, tint?: Rgb) => {
    for (let k = 0; k < 3; k++) rgb[3 * i + k] += v * (tint ? tint[k] : 1);
  };
  if (f.t === 'AMB') {
    const tint = kelvinTint(f.k);
    for (let i = 0; i < w * h; i++) add(i, 2 ** f.stops, tint);
    return;
  }
  if (f.t === 'UNIFORM') {
    for (let i = 0; i < w * h; i++) add(i, f.p);
    return;
  }
  for (let y = 0; y < h; y++) {
    const dz = tb.ct[y];
    const el = (Math.asin(Math.max(-1, Math.min(1, dz))) * 180) / Math.PI;
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (f.t === 'FLOOR') {
        if (dz < 0) add(i, f.p);
      } else if (f.t === 'GRADIENT') {
        const v = el < 0 ? f.nadir + (f.horizon - f.nadir) * (1 + el / 90) : f.horizon + (f.zenith - f.horizon) * (el / 90);
        add(i, v);
      } else if (dz < 0) {
        add(i, f.floor);
      } else {
        const dx = tb.st[y] * tb.cosPhi[x];
        const dy = -tb.st[y] * tb.sinPhi[x];
        const az = (Math.atan2(dx, -dy) * 180) / Math.PI;
        const rel = Math.abs(((az - 180 + 540) % 360) - 180);
        const k = smoothstep((el - f.back.lowEl) / (f.back.highEl - f.back.lowEl));
        const back = f.back.lowP + (f.back.highP - f.back.lowP) * k;
        const wb = smoothstep((f.back.halfAz - rel) / 20);
        add(i, f.front + (back - f.front) * wb);
      }
    }
  }
}

// ---------------------------------------------------------------- discs and stars

/** Paints a disc with its flux conserved: weights falling off with the angle, normalised so that their sum is the disc's solid angle. */
function paintDisc(rgb: Float32Array, tb: Tables, d: SkyDisc, mask?: Uint8Array, tag = 0): void {
  const { w, h } = tb;
  const omegaDisc = 2 * Math.PI * (1 - Math.cos(d.radius));
  const reach = d.radius + 1.5 * (Math.PI / h);
  const cosReach = Math.cos(reach);
  const th = Math.acos(Math.max(-1, Math.min(1, d.dir[2])));
  const y0 = Math.max(0, Math.floor(((th - reach) / Math.PI) * h) - 1);
  const y1 = Math.min(h - 1, Math.ceil(((th + reach) / Math.PI) * h) + 1);
  const hits: number[] = [];
  const weights: number[] = [];
  let total = 0;
  for (let y = y0; y <= y1; y++) {
    const st = tb.st[y];
    for (let x = 0; x < w; x++) {
      const c = st * tb.cosPhi[x] * d.dir[0] - st * tb.sinPhi[x] * d.dir[1] + tb.ct[y] * d.dir[2];
      if (c < cosReach) continue;
      const wgt = Math.max(0, 1 - Math.acos(Math.min(1, c)) / reach);
      hits.push(y * w + x);
      weights.push(wgt);
      total += wgt * tb.omega[y];
    }
  }
  if (total <= 0) return;
  const k = omegaDisc / total;
  for (let j = 0; j < hits.length; j++) {
    const i = hits[j];
    if (mask && mask[i] !== tag) continue;
    for (let c = 0; c < 3; c++) rgb[3 * i + c] += d.radiance[c] * weights[j] * k;
  }
}

function paintStars(rgb: Float32Array, tb: Tables, field: SkyField): void {
  const { w, h } = tb;
  for (const s of field.stars) {
    const u = 0.5 + Math.atan2(-s.dir[1], s.dir[0]) / (2 * Math.PI);
    const v = Math.acos(Math.min(1, s.dir[2])) / Math.PI;
    const x = Math.min(w - 1, Math.floor(u * w));
    const y = Math.min(h - 1, Math.floor(v * h));
    const L = s.flux / tb.omega[y];
    for (let c = 0; c < 3; c++) rgb[3 * (y * w + x) + c] += L;
  }
}

// ---------------------------------------------------------------- build

function paintSky(rgb: Float32Array, tb: Tables, sky: EnvSky): void {
  const field = skyOfRecipe(sky);
  const { w, h } = tb;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const c = field.smoothPixel(x, y, w, h);
      const i = 3 * (y * w + x);
      rgb[i] = c[0];
      rgb[i + 1] = c[1];
      rgb[i + 2] = c[2];
    }
  }
  for (const d of field.discs) paintDisc(rgb, tb, d);
  paintStars(rgb, tb, field);
  for (const p of sky.pins ?? []) paintPin(rgb, tb, p);
}

function paintStudio(rgb: Float32Array, tb: Tables, s: EnvStudio): void {
  for (const f of s.fields) paintField(rgb, tb, f);
  for (const p of s.pins) paintPin(rgb, tb, p);
}

/** Builds a recipe at `width` (a multiple of 2, 16 to 8192): the panorama, linear, finite and non-negative. */
export function buildEnvironment(recipe: EnvRecipe, width: number): EnvMap {
  const w = Math.min(8192, Math.max(16, Math.round(width / 2) * 2));
  const h = w / 2;
  const rgb = new Float32Array(3 * w * h);
  const tb = tables(w, h);
  const b = recipe.build;
  if (b.kind === 'PINS') paintStudio(rgb, tb, b);
  else if (b.kind === 'SKY') paintSky(rgb, tb, b);
  else {
    const room = buildRoom(b, tb, (key) => {
      const r = envRecipe(key);
      if (!r || r.build.kind !== 'SKY') throw new Error(`room ${recipe.key}: window looks at ${key}, which is not a sky`);
      return skyOfRecipe(r.build);
    });
    rgb.set(room.rgb);
    // The sun (or the moon) only where a window shows it.
    for (const o of room.outside) for (const d of o.field.discs) paintDisc(rgb, tb, d, room.mask, o.tag);
  }
  for (let i = 0; i < rgb.length; i++) if (!(rgb[i] > 0)) rgb[i] = 0;
  return { width: w, height: h, rgb };
}

/** Builds the recipe of a key; throws for one the catalogue does not have. */
export function buildEnvironmentByKey(key: string, width: number): EnvMap {
  const r = envRecipe(key);
  if (!r) throw new Error(`no environment recipe called ${key}`);
  return buildEnvironment(r, width);
}

// ---------------------------------------------------------------- hashes and measures

/** The sha-256 of a recipe's data (its key, group, labels and what it builds). */
export function recipeHash(recipe: EnvRecipe): string {
  return sha256Hex(new TextEncoder().encode(JSON.stringify(recipe)));
}

/** The hash of a map: each value as a signed 16-bit count of 1/64 stops (zero for black), so rounding noise does not move it. */
export function mapHash(map: EnvMap): string {
  const q = new Int16Array(map.rgb.length);
  for (let i = 0; i < q.length; i++) {
    const v = map.rgb[i];
    q[i] = v > 1e-12 ? Math.max(-32000, Math.min(32000, Math.round(Math.log2(v) * 64))) : -32768;
  }
  return sha256Hex(new Uint8Array(q.buffer));
}

/** The hash of a recipe's map at MAP_HASH_WIDTH. */
export function recipeMapHash(recipe: EnvRecipe): string {
  return mapHash(buildEnvironment(recipe, MAP_HASH_WIDTH));
}

/** Illuminance on a horizontal surface facing up, in lux: what an incident meter held flat would read. */
export function horizontalLux(map: EnvMap): number {
  const tb = tables(map.width, map.height);
  let e = 0;
  for (let y = 0; y < map.height / 2; y++) {
    let row = 0;
    for (let x = 0; x < map.width; x++) {
      const i = 3 * (y * map.width + x);
      row += 0.2126 * map.rgb[i] + 0.7152 * map.rgb[i + 1] + 0.0722 * map.rgb[i + 2];
    }
    e += row * tb.ct[y] * tb.omega[y];
  }
  return (e * 20000) / Math.PI;
}

/**
 * The exposure in stops a photographer's incident meter gives the map: 0 at the reference illuminance, limited to
 * -8..+18 (a moonlit night is +17). The thumbnails are rendered with it, so a dusk room and a studio read at the same brightness.
 */
export function incidentExposure(map: EnvMap): number {
  const lux = horizontalLux(map);
  if (!(lux > 0)) return 0;
  return Math.max(-8, Math.min(18, Math.log2(20000 / lux)));
}

// ---------------------------------------------------------------- W1: the environment's pins, baked for the Fast preview

/** The width the Fast preview bakes the environment's pins at: a 2 degree pin is six pixels across. */
export const PIN_BAKE_WIDTH = 1024;

/**
 * The environment's pins painted over `base` (what the Fast preview lights and shows; the engine evaluates them exactly instead,
 * rt-core `environment/pins.rs`): `base` taken up to `minWidth` (`PIN_BAKE_WIDTH`) wide, each live pin added as the recipes' pins are, so that
 * a card facing it gets the illuminance its stops say. `base` itself when there is nothing to paint.
 */
export function bakePins(base: EnvMap, pins: readonly EnvPin[] | undefined, minWidth = PIN_BAKE_WIDTH): EnvMap {
  const live = (pins ?? []).filter(isLivePin);
  if (live.length === 0) return base;
  const w = Math.max(base.width, minWidth);
  const h = Math.max(base.height, w / 2);
  let rgb: Float32Array;
  if (w === base.width && h === base.height) rgb = Float32Array.from(base.rgb);
  else {
    // Up to the baking width by nearest pixel: the preview's own filter smooths it, and the pins are what the bake is for.
    rgb = new Float32Array(3 * w * h);
    for (let y = 0; y < h; y++) {
      const sy = Math.min(base.height - 1, Math.floor((y * base.height) / h));
      for (let x = 0; x < w; x++) {
        const sx = Math.min(base.width - 1, Math.floor((x * base.width) / w));
        for (let k = 0; k < 3; k++) rgb[3 * (y * w + x) + k] = base.rgb[3 * (sy * base.width + sx) + k];
      }
    }
  }
  const tb = tables(w, h);
  for (const p of live) paintPin(rgb, tb, p);
  return { width: w, height: h, rgb };
}

/** A panorama of the studio dome's ramp (`floor`, `horizon`, `zenith` by the sine of the elevation, as the preview's dome) or a flat colour. */
export function rampMap(w: number, h: number, floor: number, horizon: number, zenith: number, flat?: readonly number[]): EnvMap {
  const rgb = new Float32Array(3 * w * h);
  for (let y = 0; y < h; y++) {
    const el = (0.5 - (y + 0.5) / h) * Math.PI;
    const p = 0.5 + 0.5 * Math.sin(el);
    const g = p < 0.5 ? floor + (horizon - floor) * (p / 0.5) : horizon + (zenith - horizon) * ((p - 0.5) / 0.5);
    for (let x = 0; x < w; x++) for (let k = 0; k < 3; k++) rgb[3 * (y * w + x) + k] = flat ? flat[k] : g;
  }
  return { width: w, height: h, rgb };
}

export { ENV_RECIPES, pixelDirection };
export { ENV_WIDTHS } from './env-library';
