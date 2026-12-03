// The ICC profiles Repackshot writes into its images (phase C3): matrix/TRC display profiles made here, from the
// published primaries, white and transfer curve of each space (core/colour-space.ts), following ICC.1:2001-04 (profile
// version 2.4, the version every colour-managed program reads). No profile file of anybody is copied or embedded, and
// the names inside say "Repackshot" first: Display P3 and Adobe RGB (1998) are named only to say what the file is
// compatible with.
//
// What is inside: the three colorants (the primaries' XYZ adapted from D65 to the D50 of the profile connection space
// with the Bradford matrix, and rounded so that they add up to D50 exactly: a neutral stays neutral), the curve (sRGB's
// as a table of 1024 points; Adobe RGB (1998)'s as its exact gamma, 563/256; linear as the empty curve, which is the
// identity), the white point and the adaptation used (`chad`). The same profile is the same bytes on every machine: the
// date is fixed, and the table's values are nowhere near a rounding tie that a last-digit difference of `Math.pow`
// between browsers could tip (tests/colour-management.test.ts measures it).

import { ADOBE_GAMMA, invert3, multiply3, PRIMARIES, rgbToXyz, xyzOf, type ColourSpace, type Matrix3 } from '../core/colour-space';

/** A profile and the name the PNG chunk gives it. */
export interface IccProfile {
  /** 1 to 79 printable Latin-1 characters, no leading, trailing or double spaces (PNG `iCCP`). */
  readonly name: string;
  readonly data: Uint8Array;
}

/** The white of the profile connection space, D50, as ICC encodes it: s15Fixed16 numbers. */
const D50_FIXED: readonly [number, number, number] = [0xf6d6, 0x10000, 0xd32d];

const BRADFORD: Matrix3 = [0.8951, 0.2664, -0.1614, -0.7502, 1.7135, 0.0367, 0.0389, -0.0685, 1.0296];

/** The Bradford adaptation from a white to D50, as a matrix of XYZ. */
export function adaptationToD50(white: readonly [number, number, number]): number[] {
  const cone = (v: readonly number[]) => [0, 1, 2].map((r) => BRADFORD[r * 3] * v[0] + BRADFORD[r * 3 + 1] * v[1] + BRADFORD[r * 3 + 2] * v[2]);
  const from = cone(white);
  const to = cone(D50_FIXED.map((v) => v / 65536));
  const scale = [to[0] / from[0], 0, 0, 0, to[1] / from[1], 0, 0, 0, to[2] / from[2]];
  return multiply3(invert3(BRADFORD), multiply3(scale, BRADFORD));
}

/** The colorants of a space in s15Fixed16, `[red, green, blue]` each `[X, Y, Z]`: their sum is D50 exactly. */
export function colorants(space: ColourSpace): [number[], number[], number[]] {
  const p = PRIMARIES[space];
  const m = multiply3(adaptationToD50(xyzOf(p.white)), rgbToXyz(p));
  const column = (c: number) => [0, 1, 2].map((r) => Math.round(m[r * 3 + c] * 65536));
  const red = column(0);
  const blue = column(2);
  // The rounding left over (a 1/65536 at most per number) goes to green, the largest in Y.
  const green = [0, 1, 2].map((r) => D50_FIXED[r] - red[r] - blue[r]);
  return [red, green, blue];
}

/** The points of sRGB's curve in the table. */
export const CURVE_POINTS = 1024;

/** sRGB's transfer curve, encoded to linear (IEC 61966-2-1). */
const srgbDecode = (v: number): number => (v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4));

class Bytes {
  private readonly out: number[] = [];
  u8(...v: number[]): this {
    this.out.push(...v.map((x) => x & 0xff));
    return this;
  }
  u16(v: number): this {
    return this.u8(v >>> 8, v);
  }
  u32(v: number): this {
    return this.u8(v >>> 24, v >>> 16, v >>> 8, v);
  }
  ascii(text: string): this {
    return this.u8(...Array.from(text, (c) => c.charCodeAt(0)));
  }
  zeros(n: number): this {
    return this.u8(...new Array<number>(n).fill(0));
  }
  get bytes(): Uint8Array {
    return Uint8Array.from(this.out);
  }
}

/** textDescriptionType (v2): the ASCII description with its NUL, no Unicode text, no Macintosh text. */
const description = (text: string) =>
  new Bytes()
    .ascii('desc')
    .u32(0)
    .u32(text.length + 1)
    .ascii(text)
    .u8(0)
    .u32(0)
    .u32(0)
    .u16(0)
    .u8(0)
    .zeros(67).bytes;

const text = (value: string) => new Bytes().ascii('text').u32(0).ascii(value).u8(0).bytes;

const xyz = (v: readonly number[]) => {
  const b = new Bytes().ascii('XYZ ').u32(0);
  for (const x of v) b.u32(x);
  return b.bytes;
};

/** curveType: none (the identity), one u8Fixed8 gamma, or a table. */
function curve(kind: 'SRGB' | 'ADOBE' | 'LINEAR'): Uint8Array {
  const b = new Bytes().ascii('curv').u32(0);
  if (kind === 'LINEAR') return b.u32(0).bytes;
  if (kind === 'ADOBE') return b.u32(1).u16(ADOBE_GAMMA * 256).bytes;
  b.u32(CURVE_POINTS);
  for (let i = 0; i < CURVE_POINTS; i++) b.u16(Math.round(srgbDecode(i / (CURVE_POINTS - 1)) * 65535));
  return b.bytes;
}

const NAMES: Readonly<Record<ColourSpace, string>> = {
  SRGB: 'Repackshot sRGB',
  DISPLAY_P3: 'Repackshot, compatible with Display P3',
  ADOBE_RGB: 'Repackshot, compatible with Adobe RGB (1998)',
  LINEAR: 'Repackshot linear sRGB',
};
const LINEAR_NAMES: Readonly<Record<ColourSpace, string>> = {
  SRGB: NAMES.LINEAR,
  DISPLAY_P3: 'Repackshot linear, primaries of Display P3',
  ADOBE_RGB: 'Repackshot linear, primaries of Adobe RGB (1998)',
  LINEAR: NAMES.LINEAR,
};

function build(space: ColourSpace, linear: boolean): IccProfile {
  const name = (linear ? LINEAR_NAMES : NAMES)[space];
  const [red, green, blue] = colorants(space);
  const chad = new Bytes().ascii('sf32').u32(0);
  for (const v of adaptationToD50(xyzOf(PRIMARIES[space].white))) chad.u32(Math.round(v * 65536));
  const trc = curve(linear || space === 'LINEAR' ? 'LINEAR' : space === 'ADOBE_RGB' ? 'ADOBE' : 'SRGB');
  const tags: [string, Uint8Array][] = [
    ['desc', description(name)],
    ['cprt', text('No copyright, use freely. Generated by Repackshot from published primaries and transfer curves.')],
    ['wtpt', xyz(D50_FIXED)],
    ['chad', chad.bytes],
    ['rXYZ', xyz(red)],
    ['gXYZ', xyz(green)],
    ['bXYZ', xyz(blue)],
    // The three channels share one curve: the table's entries point at the same bytes.
    ['rTRC', trc],
    ['gTRC', trc],
    ['bTRC', trc],
  ];
  const offsets = new Map<Uint8Array, number>();
  let size = 128 + 4 + 12 * tags.length;
  for (const [, data] of tags) {
    if (offsets.has(data)) continue;
    offsets.set(data, size);
    size += (data.length + 3) & ~3;
  }
  const head = new Bytes()
    .u32(size)
    .u32(0) // no preferred CMM
    .u32(0x02400000) // version 2.4
    .ascii('mntrRGB XYZ ');
  for (const v of [2026, 1, 1, 0, 0, 0]) head.u16(v);
  head.ascii('acsp').u32(0).u32(0).u32(0).u32(0); // no platform, no flags, no device manufacturer, no model
  head.zeros(8).u32(0); // attributes: none; intent: perceptual (a matrix profile has one rendering)
  for (const v of D50_FIXED) head.u32(v);
  head.zeros(128 - 80).u32(tags.length); // no creator signature; reserved
  for (const [sig, data] of tags) head.ascii(sig).u32(offsets.get(data)!).u32(data.length);
  const out = new Uint8Array(size);
  out.set(head.bytes, 0);
  for (const [data, at] of offsets) out.set(data, at);
  return { name, data: out };
}

const made = new Map<string, IccProfile>();

/** The profile of a space; `linear`: the same primaries with no transfer curve (a 32-bit TIFF). */
export function iccProfile(space: ColourSpace, linear = false): IccProfile {
  const key = `${space}|${linear}`;
  let p = made.get(key);
  if (!p) made.set(key, (p = build(space, linear)));
  return p;
}
