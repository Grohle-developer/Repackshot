// The skies of the environment library (phase W2): the outdoor recipes of src/data/environments.ts as a field of radiance
// over the sphere, which the panorama builder paints (env-recipes.ts) and a room's windows look through (env-rooms.ts).
//
// Units: 1.0 is paper white, the radiance of a perfect white card lit by E_ref = 20 000 lx (6 366 cd/m^2); an
// illuminance in lux is `lux * LUX` (so E_ref is pi), a luminance in cd/m^2 is `cd * CD`.
//
// What is ours and what is the literature's, clean room:
//   * the clear sky's shape is the physical sky of core/sky.ts (E5c, our own coefficients), scaled so that a horizontal
//     surface gets the sky illuminance below;
//   * the sun's direct illuminance on the normal is the clear-sky model of Meinel and Meinel, 126 klx * 0.7^(m^0.678)
//     (m the air mass, Kasten's formula), bent by the haze: exponent times (T / 2.5)^0.5 (a recipe parameter, not a
//     measurement); its colour is the transmittance of the atmosphere of Preetham et al. 1999 (Rayleigh and aerosol
//     terms of Appendix A), normalised to luminance 1;
//   * the sky's own illuminance is 3 klx + 17 klx * sin(el)^1.2, a little more with haze (a recipe parameter fitted to
//     the 7-8 klx and 18 klx a clear sky gives at 20 and 65 degrees);
//   * the overcast sky is the CIE overcast: L(el) = Lz (1 + 2 sin el) / 3, with Lz = 9 E_h / (7 pi);
//   * the twilight and the night are builders of our own (a luminance dome, a warm glow towards the sun, the moon as a
//     disc, seeded stars).
// The numbers are recipe parameters of the library, the look decisions of W2 (marked in the roadmap), not claims about
// a place and a date.
//
// A smooth part (sky, clouds, ground) is tabulated at SKY_BASE_WIDTH x SKY_BASE_HEIGHT and interpolated, like the
// engine's own sky; the sun, the moon and the stars are painted at the width of the map.

import { fbm } from './noise';
import { physicalSky } from './sky';
import { polar } from './light-math';
import type { EnvSky } from '../data/environments';

export const PAPER_WHITE_CDM2 = 20000 / Math.PI;
/** Lux to map units (E_ref = 20 000 lx is pi) and cd/m^2 to map units. */
export const LUX = Math.PI / 20000;
export const CD = 1 / PAPER_WHITE_CDM2;

export type Rgb = [number, number, number];

/** Width and height the smooth sky is tabulated at. */
export const SKY_BASE_WIDTH = 256;
export const SKY_BASE_HEIGHT = 128;
/** Solid angle of the sun's disc, sr (angular radius 0.2665 degrees). */
export const SUN_RADIUS_RAD = (0.2665 * Math.PI) / 180;

const lum = (c: ArrayLike<number>) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
const smooth = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/** Colour of a blackbody at `k` kelvin, linear Rec. 709, luminance 1 (the cubic fits of the Planckian locus of Kim et al. 2002). */
function planckian(k: number): Rgb {
  const T = Math.min(25000, Math.max(1667, k));
  const x =
    T <= 4000
      ? -0.2661239e9 / T ** 3 - 0.2343589e6 / T ** 2 + 0.8776956e3 / T + 0.17991
      : -3.0258469e9 / T ** 3 + 2.1070379e6 / T ** 2 + 0.2226347e3 / T + 0.24039;
  const y =
    T <= 2222
      ? -1.1063814 * x ** 3 - 1.3481102 * x ** 2 + 2.18555832 * x - 0.20219683
      : T <= 4000
        ? -0.9549476 * x ** 3 - 1.37418593 * x ** 2 + 2.09137015 * x - 0.16748867
        : 3.081758 * x ** 3 - 5.8733867 * x ** 2 + 3.75112997 * x - 0.37001483;
  const X = x / y;
  const Z = (1 - x - y) / y;
  const c: Rgb = [Math.max(0, 3.2404542 * X - 1.5371385 - 0.4985314 * Z), Math.max(0, -0.969266 * X + 1.8760108 + 0.041556 * Z), Math.max(0, 0.0556434 * X - 0.2040259 + 1.0572252 * Z)];
  const l = lum(c);
  return [c[0] / l, c[1] / l, c[2] / l];
}

const WHITE_6500 = planckian(6500);

/**
 * The tint of a light of `k` kelvin: luminance 1, and exactly neutral at 6500 K (the white of the map), warm below and
 * cool above, like a photographer's colour temperature dial.
 */
export function kelvinTint(k: number): Rgb {
  const c = planckian(k);
  const t: Rgb = [c[0] / WHITE_6500[0], c[1] / WHITE_6500[1], c[2] / WHITE_6500[2]];
  const l = lum(t);
  return [t[0] / l, t[1] / l, t[2] / l];
}

/** Direction of a rig-convention azimuth and elevation (the recipes') as a unit vector of the world. */
export function recipeDirection(az: number, el: number): [number, number, number] {
  return polar(az, el, 1);
}

/** Direction of the centre of pixel (x, y) of a `w x h` panorama in the engine's convention. */
export function pixelDirection(x: number, y: number, w: number, h: number): [number, number, number] {
  const phi = 2 * Math.PI * ((x + 0.5) / w - 0.5);
  const th = (Math.PI * (y + 0.5)) / h;
  const st = Math.sin(th);
  return [st * Math.cos(phi), -st * Math.sin(phi), Math.cos(th)];
}

/** Air mass of the sun at `el` degrees (Kasten and Young). */
export function airMass(elDeg: number): number {
  const e = Math.max(0, elDeg);
  return 1 / (Math.sin((e * Math.PI) / 180) + 0.15 * (e + 3.885) ** -1.253);
}

/** The colour the atmosphere gives the sun at `el`: Rayleigh and aerosol transmittance of Preetham et al. (Appendix A), luminance 1. */
export function sunTint(elDeg: number, turbidity: number): Rgb {
  const m = airMass(elDeg);
  const beta = 0.04608 * turbidity - 0.04586;
  const out: Rgb = [0, 0, 0];
  [0.65, 0.55, 0.45].forEach((l, i) => {
    out[i] = Math.exp(-(0.008735 * l ** -4.08 + beta * l ** -1.3) * m);
  });
  const l = lum(out);
  return [out[0] / l, out[1] / l, out[2] / l];
}

/** Direct normal illuminance of a clear-sky sun at `el`, lux. */
export function sunLux(elDeg: number, turbidity: number): number {
  const m = airMass(elDeg);
  return 126000 * 0.7 ** (m ** 0.678 * (turbidity / 2.5) ** 0.5);
}

/** Illuminance of a clear sky on a horizontal surface, lux. */
export function skyLuxClear(elDeg: number, turbidity: number): number {
  const s = Math.sin((Math.max(0, elDeg) * Math.PI) / 180);
  return (3000 + 17000 * s ** 1.2) * (1 + 0.05 * (turbidity - 2.5));
}

/** A disc that is painted with its flux conserved: the sun, the moon. */
export interface SkyDisc {
  dir: [number, number, number];
  radius: number;
  /** Radiance of the disc, map units. */
  radiance: Rgb;
}

/** A hash of integers to [0, 1): the stars' own, no `Math.random`. */
function hash01(a: number, b: number): number {
  let h = Math.imul(a ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul(b + 0x7f4a7c15, 0xc2b2ae35);
  h ^= h >>> 15;
  h = Math.imul(h, 0x2c1b3c6d);
  h ^= h >>> 12;
  h = Math.imul(h, 0x297a2d39);
  h ^= h >>> 15;
  return (h >>> 0) / 4294967296;
}

export interface Star {
  dir: [number, number, number];
  /** Illuminance at normal incidence, map units (radiance times solid angle). */
  flux: number;
}

/**
 * The sky of an outdoor recipe: the smooth radiance in every direction, the discs (sun, moon), the stars, and the
 * illuminances a room's windows need (the sun's direct normal illuminance and its direction).
 */
export class SkyField {
  readonly discs: SkyDisc[] = [];
  readonly stars: Star[] = [];
  /** The sun for a room's window: unit vector to the sun and its direct normal illuminance (map units, tinted); null when none shines. */
  sun: { dir: [number, number, number]; irradiance: Rgb } | null = null;
  /** Illuminance on a horizontal surface, map units: sky, and sky plus sun. */
  skyIrradiance = 0;
  groundIrradiance = 0;
  readonly ground: Rgb = [0, 0, 0];
  private readonly base: Float32Array;
  private readonly hb = SKY_BASE_HEIGHT / 2;

  constructor(readonly sky: EnvSky) {
    const wb = SKY_BASE_WIDTH;
    const hb = this.hb;
    this.base = new Float32Array(3 * wb * hb);
    if (sky.model === 'CLEAR') this.clear(sky);
    else if (sky.model === 'OVERCAST') this.overcast(sky);
    else if (sky.model === 'TWILIGHT') this.twilight(sky);
    else this.night(sky);
  }

  private fill(fn: (dir: [number, number, number]) => Rgb): void {
    const wb = SKY_BASE_WIDTH;
    for (let y = 0; y < this.hb; y++) for (let x = 0; x < wb; x++) this.base.set(fn(pixelDirection(x, y, wb, SKY_BASE_HEIGHT)), 3 * (y * wb + x));
  }

  /** Scales the tabulated sky so that a horizontal surface gets `irradiance` (map units). */
  private normalise(irradiance: number): void {
    const wb = SKY_BASE_WIDTH;
    const cell = (Math.PI / SKY_BASE_HEIGHT) * ((2 * Math.PI) / wb);
    let sum = 0;
    for (let y = 0; y < this.hb; y++) {
      const th = (Math.PI * (y + 0.5)) / SKY_BASE_HEIGHT;
      const w = Math.cos(th) * Math.sin(th) * cell;
      for (let x = 0; x < wb; x++) sum += lum(this.base.subarray(3 * (y * wb + x), 3 * (y * wb + x) + 3)) * w;
    }
    const k = sum > 0 ? irradiance / sum : 0;
    for (let i = 0; i < this.base.length; i++) this.base[i] *= k;
    this.skyIrradiance = irradiance;
  }

  private setGround(albedo: number, horizontal: number, tint: Rgb = [1, 1, 1]): void {
    this.groundIrradiance = horizontal;
    const l = (albedo * horizontal) / Math.PI;
    this.ground[0] = l * tint[0];
    this.ground[1] = l * tint[1];
    this.ground[2] = l * tint[2];
  }

  private clear(sky: EnvSky): void {
    const sun = sky.sun;
    const el = sun ? sun.el : 90;
    const sd = recipeDirection(sun ? sun.az : 0, el);
    const shape = physicalSky((Math.atan2(sd[1], sd[0]) * 180) / Math.PI, Math.min(90, Math.max(0, el)), sky.turbidity, sky.albedo);
    this.fill((d) => shape(d));
    const eh = sky.skyLux !== undefined ? sky.skyLux * LUX : skyLuxClear(el, sky.turbidity) * LUX;
    this.normalise(eh);
    let sunVis = 1;
    if (sky.clouds) sunVis = this.clouds(sky, eh, sun ? sd : null);
    let eSun = 0;
    if (sun && el > 0) {
      const dn = sunLux(el, sky.turbidity) * LUX * sunVis;
      const tint = sunTint(el, sky.turbidity);
      this.sun = { dir: sd, irradiance: [dn * tint[0], dn * tint[1], dn * tint[2]] };
      const omega = 2 * Math.PI * (1 - Math.cos(SUN_RADIUS_RAD));
      const L = dn / omega;
      this.discs.push({ dir: sd, radius: SUN_RADIUS_RAD, radiance: [L * tint[0], L * tint[1], L * tint[2]] });
      eSun = dn * Math.sin((el * Math.PI) / 180);
    }
    this.setGround(sky.albedo, eh + eSun);
  }

  /** Clouds over the clear sky: a shell of fractal noise, lit by the sky and the sun; returns the sun's visibility. */
  private clouds(sky: EnvSky, eh: number, sunDir: [number, number, number] | null): number {
    const c = sky.clouds!;
    const wb = SKY_BASE_WIDTH;
    const thr = 0.5 + (0.5 - c.coverage) * 0.5;
    const density = (d: readonly number[]) => {
      if (d[2] <= 0) return 0;
      const px = d[0] / (d[2] + 0.2);
      const py = d[1] / (d[2] + 0.2);
      return smooth(thr, thr + 0.15, fbm('PERLIN', px * 1.6 + 11, py * 1.6 + 5, 0.5, 5, 2, 0.5, c.seed)) * smooth(0, 0.12, d[2]);
    };
    const sunVis = sunDir ? 1 - 0.9 * density(sunDir) : 1;
    const eSunH = sunDir ? sunLux(sky.sun!.el, sky.turbidity) * LUX * Math.sin((sky.sun!.el * Math.PI) / 180) * sunVis : 0;
    const cloud = (0.85 * (eh + 0.5 * eSunH)) / Math.PI;
    for (let y = 0; y < this.hb; y++) {
      for (let x = 0; x < wb; x++) {
        const dd = density(pixelDirection(x, y, wb, SKY_BASE_HEIGHT));
        const i = 3 * (y * wb + x);
        for (let k = 0; k < 3; k++) this.base[i + k] = this.base[i + k] * (1 - dd) + cloud * dd;
      }
    }
    return sunVis;
  }

  private overcast(sky: EnvSky): void {
    const eh = (sky.skyLux ?? 12000) * LUX;
    const lz = (9 * eh) / (7 * Math.PI);
    const tint: Rgb = [0.97, 1, 1.04];
    const t = lum(tint);
    this.fill((d) => {
      const g = (lz * (1 + 2 * d[2])) / 3 / t;
      return [g * tint[0], g * tint[1], g * tint[2]];
    });
    this.skyIrradiance = eh;
    this.setGround(sky.albedo, eh);
  }

  private twilight(sky: EnvSky): void {
    const eh = (sky.skyLux ?? 30) * LUX;
    const sd = recipeDirection(sky.sun ? sky.sun.az : 0, 0);
    this.fill((d) => {
      const low = (1 - d[2]) ** 1.5;
      const glow = Math.exp(-Math.acos(Math.max(-1, Math.min(1, d[0] * sd[0] + d[1] * sd[1]))) / 0.6) * (1 - d[2]) ** 3;
      const l = 0.4 + 0.6 * low + 1.6 * glow;
      const w = Math.min(1, glow * 1.2);
      const blue: Rgb = [0.38, 0.55, 1];
      const warm: Rgb = [1.15, 0.7, 0.4];
      return [l * (blue[0] * (1 - w) + warm[0] * w), l * (blue[1] * (1 - w) + warm[1] * w), l * (blue[2] * (1 - w) + warm[2] * w)];
    });
    this.normalise(eh);
    this.setGround(sky.albedo, eh, [0.7, 0.85, 1.1]);
  }

  private night(sky: EnvSky): void {
    const n = sky.night ?? { skyLuminance: 1e-3, stars: 0, seed: 1 };
    const L = n.skyLuminance * CD;
    const tint: Rgb = [0.6, 0.75, 1.1];
    const t = lum(tint);
    this.fill((d) => {
      const g = (L * (1 + 1.5 * (1 - d[2]))) / t;
      return [g * tint[0], g * tint[1], g * tint[2]];
    });
    let eh = Math.PI * L * 0.9;
    if (sky.moon) {
      const m = sky.moon;
      const dir = recipeDirection(m.az, m.el);
      const radius = (m.radius * Math.PI) / 180;
      const Lm = m.luminance * CD;
      this.discs.push({ dir, radius, radiance: [Lm * 0.97, Lm * 0.98, Lm] });
      eh += Lm * 2 * Math.PI * (1 - Math.cos(radius)) * Math.max(0, dir[2]);
      this.sun = { dir, irradiance: [Lm * 2 * Math.PI * (1 - Math.cos(radius)), Lm * 2 * Math.PI * (1 - Math.cos(radius)), Lm * 2 * Math.PI * (1 - Math.cos(radius))] };
    }
    this.skyIrradiance = Math.PI * L;
    this.setGround(sky.albedo, eh);
    // Stars: positions on the upper hemisphere from the hash, a power-law brightness (N(>F) ~ F^-1.5), no catalogue.
    const faint = 1e-8 * LUX;
    for (let i = 0; i < n.stars; i++) {
      const z = hash01(n.seed, 3 * i);
      const phi = 2 * Math.PI * hash01(n.seed, 3 * i + 1);
      const r = Math.sqrt(1 - z * z);
      const u = Math.max(1e-4, hash01(n.seed, 3 * i + 2));
      this.stars.push({ dir: [r * Math.cos(phi), r * Math.sin(phi), z], flux: Math.min(2.5e-6 * LUX, faint * u ** (-1 / 1.5)) });
    }
  }

  /** The smooth radiance towards `dir` (a unit vector): the sky above the horizon, the ground below. */
  smoothAt(dir: readonly number[]): Rgb {
    if (dir[2] <= 0) return [this.ground[0], this.ground[1], this.ground[2]];
    const u = 0.5 + Math.atan2(-dir[1], dir[0]) / (2 * Math.PI);
    const v = Math.acos(Math.min(1, dir[2])) / Math.PI;
    return this.lookup(u, v);
  }

  /** The smooth radiance of pixel (x, y) of a `w x h` panorama. */
  smoothPixel(x: number, y: number, w: number, h: number): Rgb {
    if (y + 0.5 >= h / 2) return [this.ground[0], this.ground[1], this.ground[2]];
    return this.lookup((x + 0.5) / w, (y + 0.5) / h);
  }

  private lookup(u: number, v: number): Rgb {
    const wb = SKY_BASE_WIDTH;
    const fx = u * wb - 0.5;
    const fy = Math.min(this.hb - 1, Math.max(0, v * SKY_BASE_HEIGHT - 0.5));
    const x0 = Math.floor(fx);
    const y0 = Math.floor(fy);
    const tx = fx - x0;
    const ty = fy - y0;
    const y1 = Math.min(this.hb - 1, y0 + 1);
    const xa = ((x0 % wb) + wb) % wb;
    const xb = (xa + 1) % wb;
    const b = this.base;
    const out: Rgb = [0, 0, 0];
    for (let c = 0; c < 3; c++) {
      const top = b[3 * (y0 * wb + xa) + c] * (1 - tx) + b[3 * (y0 * wb + xb) + c] * tx;
      const bottom = b[3 * (y1 * wb + xa) + c] * (1 - tx) + b[3 * (y1 * wb + xb) + c] * tx;
      out[c] = top * (1 - ty) + bottom * ty;
    }
    return out;
  }
}

const cache = new Map<string, SkyField>();

/** The sky of an outdoor recipe, kept by its data (it is deterministic and a few tens of milliseconds to make). */
export function skyOfRecipe(sky: EnvSky): SkyField {
  const key = JSON.stringify(sky);
  let f = cache.get(key);
  if (!f) {
    f = new SkyField(sky);
    cache.set(key, f);
  }
  return f;
}
