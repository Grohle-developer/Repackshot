// Phase C3, colour management: the conversion of core/colour-space.ts against published numbers, the ICC profiles of
// io/icc.ts read back here from ICC.1:2001-04, the files that carry them (PNG, JPEG, TIFF, EXR), the render settings, and
// the command line's output. An sRGB file must keep the pixels it had. (Independent readers: tools/colour-check.mjs.)

import { readFileSync } from 'node:fs';
import { inflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { parseSpace, rtArguments } from '../src/cli/project-job';
import { COLOUR_SPACES, convertLinear, encodeDisplay, fromRec709, invert3, multiply3, PRIMARIES, rgbToXyz, type ColourSpace } from '../src/core/colour-space';
import { fadeDisplay, fadeDisplayLight } from '../src/core/fade';
import { colourSpacesOf, defaultRenderSettings, hasDisplayCopy, isLinearFile, migrateRender, needsLinearSums, patchSettings, settingsOf } from '../src/core/render';
import type { ResultMeta } from '../src/core/results';
import { decodeRenderExr, encodeDisplayFile } from '../src/io/display-file';
import { decodeExr } from '../src/io/hdri';
import { colorants, CURVE_POINTS, iccProfile } from '../src/io/icc';
import { encodeExr, encodePng, encodePng16, encodeTiff, setJpegDpi, setJpegProfile, withPngProfile } from '../src/io/image';
import { launcherResultsStore, type LauncherResultsApi } from '../src/io/results';
import { convertRtTiff, readRtTiff, rtFormatOf, rtIntermediateBits, tagRtFile } from '../src/io/rt-output';
import { straightBytes, straightDisplay, straightWords16 } from '../src/render/tiles';
import { LANGS, STRINGS } from '../src/ui/strings';

/** A repeatable picture: straight RGBA light from 0 to about 4, some pixels partly covered. */
function picture(pixels: number): Float32Array {
  const out = new Float32Array(pixels * 4);
  let s = 12345;
  const next = () => (s = (s * 16807) % 2147483647) / 2147483647;
  for (let i = 0; i < pixels; i++) {
    for (let c = 0; c < 3; c++) out[i * 4 + c] = next() ** 3 * 4;
    out[i * 4 + 3] = i % 7 === 0 ? next() : 1;
  }
  return out;
}

const light = (...rgb: number[]) => Float32Array.from([...rgb, 1]);
const first3 = (a: ArrayLike<number>) => [a[0], a[1], a[2]];

describe('the conversion', () => {
  it('has the matrices the standards publish', () => {
    const near = (m: readonly number[], published: number[], digits: number) => m.forEach((v, i) => expect(v).toBeCloseTo(published[i], digits));
    // IEC 61966-2-1 (four decimals) and Adobe RGB (1998) §4.3.5.3 (five).
    near(rgbToXyz(PRIMARIES.SRGB), [0.4124, 0.3576, 0.1805, 0.2126, 0.7152, 0.0722, 0.0193, 0.1192, 0.9505], 3);
    near(rgbToXyz(PRIMARIES.ADOBE_RGB), [0.57667, 0.18556, 0.18823, 0.29734, 0.62736, 0.07529, 0.02703, 0.07069, 0.99134], 4);
    near(multiply3(invert3(rgbToXyz(PRIMARIES.ADOBE_RGB)), rgbToXyz(PRIMARIES.ADOBE_RGB)), [1, 0, 0, 0, 1, 0, 0, 0, 1], 12);
  });

  it('gives the well-known values of the sRGB primaries in the wider spaces', () => {
    const red = light(1, 0, 0);
    const green = light(0, 1, 0);
    expect(first3(encodeDisplay(red, 'DISPLAY_P3', 8))).toEqual([234, 51, 35]);
    expect(first3(encodeDisplay(green, 'DISPLAY_P3', 8))).toEqual([117, 251, 76]);
    expect(first3(encodeDisplay(red, 'ADOBE_RGB', 8))).toEqual([219, 0, 0]);
    expect(first3(encodeDisplay(green, 'ADOBE_RGB', 8))).toEqual([144, 255, 60]);
    expect(first3(encodeDisplay(light(0.5, 0.25, 1), 'LINEAR', 16))).toEqual([32768, 16384, 65535]);
  });

  it('sRGB comes out as the engine’s own pixels, byte for byte and word for word, in every view transform', () => {
    const px = picture(4000);
    for (const tonemap of [0, 1, 2, 3, 4])
      for (const ev of [-1.3, 0, 2]) {
        const display = straightDisplay(px, ev, tonemap);
        expect(encodeDisplay(display, 'SRGB', 8)).toEqual(straightBytes(px, ev, tonemap));
        expect(encodeDisplay(display, 'SRGB', 16)).toEqual(straightWords16(px, ev, tonemap));
      }
  });

  it('keeps a grey exactly grey and its white white, in every space', () => {
    for (const space of COLOUR_SPACES) {
      for (let i = 0; i <= 1000; i++) {
        const [r, g, b] = encodeDisplay(light(i / 1000, i / 1000, i / 1000), space, 16);
        expect([g, b]).toEqual([r, r]);
      }
      expect([...encodeDisplay(light(1, 1, 1), space, 8)]).toEqual([255, 255, 255, 255]);
    }
  });

  it('never leaves a wider space: no colour of sRGB has a negative part or one over 1 there', () => {
    for (const space of ['DISPLAY_P3', 'ADOBE_RGB'] as const) {
      const m = fromRec709(space);
      for (const v of m) expect(v).toBeGreaterThan(-1e-12);
      for (let r = 0; r < 3; r++) expect(m[r * 3] + m[r * 3 + 1] + m[r * 3 + 2]).toBeCloseTo(1, 12);
    }
  });

  it('is the same picture: the file decoded from its space is the sRGB one, view transform included', () => {
    const decode = (v: number, space: ColourSpace) => (space === 'LINEAR' ? v : space === 'ADOBE_RGB' ? v ** (563 / 256) : v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
    const px = picture(500);
    for (const tonemap of [2, 3, 4]) {
      const display = straightDisplay(px, 0.5, tonemap);
      for (const space of COLOUR_SPACES) {
        const back = invert3(fromRec709(space));
        const words = encodeDisplay(display, space, 16);
        for (let i = 0; i < display.length; i += 4) {
          const l = [0, 1, 2].map((c) => decode(words[i + c] / 65535, space));
          for (let r = 0; r < 3; r++) expect(Math.abs(back[r * 3] * l[0] + back[r * 3 + 1] * l[1] + back[r * 3 + 2] * l[2] - display[i + r])).toBeLessThan(1e-4);
        }
      }
    }
  });

  it('clips nothing of linear light: values over 1 and under 0 stay, alpha is not touched', () => {
    const px = Float32Array.from([8, 2, 2, 0.5, -1, 0, 0, 1]);
    const p3 = convertLinear(px, 'DISPLAY_P3');
    expect(p3[0]).toBeCloseTo(0.822462 * 8 + 0.177538 * 2, 4);
    expect(p3[3]).toBe(0.5);
    expect(p3[4]).toBeCloseTo(-0.822462, 4);
    // The engine's own primaries: the same image, not a copy with roundings.
    expect(convertLinear(px, 'SRGB')).toBe(px);
    expect(convertLinear(px, 'LINEAR')).toBe(px);
  });

  it('a fade to a colour is the sRGB one', () => {
    const px = picture(300);
    const fade = { color: [0.9, 0.2, 0.4] as [number, number, number], amount: 0.37 };
    const inSrgb = fadeDisplay(straightBytes(px, 0, 2), fade, 255);
    const faded = encodeDisplay(fadeDisplayLight(straightDisplay(px, 0, 2), fade), 'SRGB', 8);
    for (let i = 0; i < inSrgb.length; i++) expect(Math.abs(inSrgb[i] - faded[i])).toBeLessThanOrEqual(1);
    const whole = encodeDisplay(fadeDisplayLight(straightDisplay(px, 0, 2), { ...fade, color: [0, 0, 0], amount: 1 }), 'DISPLAY_P3', 8);
    expect([...whole.subarray(0, 4)]).toEqual([0, 0, 0, 255]);
  });
});

// ------------------------------------------------------------------ the profile, read from ICC.1:2001-04

function readIcc(data: Uint8Array) {
  const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const sig = (o: number) => String.fromCharCode(...data.subarray(o, o + 4));
  expect(dv.getUint32(0)).toBe(data.length);
  const tags = new Map<string, Uint8Array>();
  let last = 128 + 4 + 12 * dv.getUint32(128);
  for (let i = 0; i < dv.getUint32(128); i++) {
    const e = 132 + i * 12;
    const at = dv.getUint32(e + 4);
    const size = dv.getUint32(e + 8);
    expect(at % 4).toBe(0);
    expect(at + size).toBeLessThanOrEqual(data.length);
    last = Math.max(last, at + size);
    tags.set(sig(e), data.subarray(at, at + size));
  }
  expect(data.length - last).toBeLessThan(4);
  const view = (tag: string) => new DataView(tags.get(tag)!.buffer, tags.get(tag)!.byteOffset, tags.get(tag)!.byteLength);
  const fixed = (tag: string) => Array.from({ length: (tags.get(tag)!.length - 8) / 4 }, (_, i) => view(tag).getInt32(8 + i * 4) / 65536);
  return { dv, sig, tags, view, fixed };
}

/** The curve of a channel, evaluated as a colour engine does: none, a gamma, or a table with straight lines between points. */
function evaluateCurve(v: DataView, x: number): number {
  const n = v.getUint32(8);
  if (n === 0) return x;
  if (n === 1) return x ** (v.getUint16(12) / 256);
  const at = x * (n - 1);
  const i = Math.min(n - 2, Math.floor(at));
  return (v.getUint16(12 + i * 2) * (1 - (at - i)) + v.getUint16(14 + i * 2) * (at - i)) / 65535;
}

describe('the ICC profiles', () => {
  const every = COLOUR_SPACES.flatMap((s) => [false, true].map((linear) => ({ s, linear, p: iccProfile(s, linear) })));

  it('are version 2.4 display profiles of RGB over XYZ, with every tag a matrix profile needs', () => {
    for (const { p } of every) {
      const { dv, sig, tags } = readIcc(p.data);
      expect([dv.getUint32(8), sig(12), sig(16), sig(20), sig(36)]).toEqual([0x02400000, 'mntr', 'RGB ', 'XYZ ', 'acsp']);
      expect([dv.getUint32(68), dv.getUint32(72), dv.getUint32(76)]).toEqual([0xf6d6, 0x10000, 0xd32d]);
      expect([...p.data.subarray(80, 128)].every((b) => b === 0)).toBe(true);
      expect([...tags.keys()]).toEqual(['desc', 'cprt', 'wtpt', 'chad', 'rXYZ', 'gXYZ', 'bXYZ', 'rTRC', 'gTRC', 'bTRC']);
    }
  });

  it('have the colorants of sRGB known in D50, and colorants that add up to D50 to the last bit', () => {
    const { fixed } = readIcc(iccProfile('SRGB').data);
    const near = (got: number[], want: number[]) => got.forEach((v, i) => expect(Math.abs(v - want[i])).toBeLessThan(2e-4));
    near(fixed('rXYZ'), [0.4361, 0.2225, 0.0139]);
    near(fixed('gXYZ'), [0.3851, 0.7169, 0.0971]);
    near(fixed('bXYZ'), [0.1431, 0.0606, 0.7141]);
    near(readIcc(iccProfile('ADOBE_RGB').data).fixed('rXYZ'), [0.6097, 0.3111, 0.0195]);
    near(readIcc(iccProfile('DISPLAY_P3').data).fixed('rXYZ'), [0.5151, 0.2412, -0.0011]);
    for (const space of COLOUR_SPACES) {
      const [r, g, b] = colorants(space);
      expect([0, 1, 2].map((k) => r[k] + g[k] + b[k])).toEqual([0xf6d6, 0x10000, 0xd32d]);
    }
  });

  it('have the transfer curve the pixels were encoded with', () => {
    for (const { s, linear, p } of every) {
      const { view } = readIcc(p.data);
      for (const tag of ['rTRC', 'gTRC', 'bTRC']) {
        for (let i = 0; i <= 5000; i++) {
          const x = i / 5000;
          const want = linear || s === 'LINEAR' ? x : s === 'ADOBE_RGB' ? x ** 2.19921875 : x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
          expect(Math.abs(evaluateCurve(view(tag), x) - want)).toBeLessThan(2.4e-5);
        }
      }
    }
  });

  it('are the same bytes everywhere: no point of the table is near a rounding tie', () => {
    let nearest = 1;
    for (let i = 0; i < CURVE_POINTS; i++) {
      const x = i / (CURVE_POINTS - 1);
      const v = (x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4) * 65535;
      nearest = Math.min(nearest, Math.abs(v - Math.floor(v) - 0.5));
    }
    // A last-digit difference of Math.pow at this size is under 1e-10.
    expect(nearest).toBeGreaterThan(1e-7);
  });

  it('say "Repackshot" first, in a name a PNG takes, and claim nobody’s profile', () => {
    for (const { p } of every) {
      expect(p.name).toMatch(/^Repackshot[ ,][ -~]+$/);
      expect(p.name.length).toBeLessThan(80);
      expect(p.name).not.toMatch(/ {2}| $/);
      const desc = readIcc(p.data).tags.get('desc')!;
      expect(String.fromCharCode(...desc.subarray(12, 12 + p.name.length))).toBe(p.name);
      expect(desc.length).toBe(90 + p.name.length + 1);
      expect(new TextDecoder('latin1').decode(p.data)).not.toMatch(/IEC|Apple|Adobe Systems|Hewlett|HP /);
    }
  });
});

// ------------------------------------------------------------------ the files

const chunksOf = (png: Uint8Array) => {
  const dv = new DataView(png.buffer, png.byteOffset, png.byteLength);
  const out: { type: string; data: Uint8Array }[] = [];
  for (let o = 8; o < png.length; o += 12 + dv.getUint32(o)) out.push({ type: String.fromCharCode(...png.subarray(o + 4, o + 8)), data: png.subarray(o + 8, o + 8 + dv.getUint32(o)) });
  return out;
};

describe('the files', () => {
  const icc = iccProfile('DISPLAY_P3');

  it('PNG: an iCCP chunk before the pixels, which do not change', async () => {
    const data = new Uint8Array([1, 2, 3, 255, 4, 5, 6, 128]);
    const words = new Uint16Array([1, 2, 3, 65535, 40000, 5, 6, 65535]);
    for (const [plain, tagged] of [
      [await encodePng({ width: 2, height: 1, data }, { dpi: 300 }), await encodePng({ width: 2, height: 1, data }, { dpi: 300, icc })],
      [await encodePng16({ width: 2, height: 1, data: words }, { dpi: 300 }), await encodePng16({ width: 2, height: 1, data: words }, { dpi: 300, icc })],
    ]) {
      const chunks = chunksOf(tagged);
      expect(chunks.map((c) => c.type)).toEqual(['IHDR', 'iCCP', 'pHYs', 'IDAT', 'IEND']);
      const c = chunks[1].data;
      expect(new TextDecoder('latin1').decode(c.subarray(0, icc.name.length))).toBe(icc.name);
      expect([c[icc.name.length], c[icc.name.length + 1]]).toEqual([0, 0]);
      expect(new Uint8Array(inflateSync(c.subarray(icc.name.length + 2)))).toEqual(icc.data);
      // Everything else is the file without a profile.
      expect(chunks.filter((x) => x.type !== 'iCCP')).toEqual(chunksOf(plain));
    }
  });

  it('PNG of another writer: the profile replaces what said its colours, and nothing else', async () => {
    const plain = await encodePng({ width: 1, height: 1, data: new Uint8Array([9, 8, 7, 255]) }, { dpi: 72 });
    const once = await withPngProfile(plain, iccProfile('SRGB'));
    expect(chunksOf(once).map((c) => c.type)).toEqual(['IHDR', 'iCCP', 'pHYs', 'IDAT', 'IEND']);
    expect(await withPngProfile(once, icc)).toEqual(await withPngProfile(plain, icc));
    // A canvas's own sRGB chunk (Chromium) goes: PNG forbids both.
    const srgb = new Uint8Array(plain.length + 13);
    srgb.set(plain.subarray(0, 33));
    srgb.set([0, 0, 0, 1, 0x73, 0x52, 0x47, 0x42, 0, 0, 0, 0, 0], 33);
    srgb.set(plain.subarray(33), 46);
    expect(await withPngProfile(srgb, icc)).toEqual(await withPngProfile(plain, icc));
    await expect(withPngProfile(new Uint8Array(20), icc)).rejects.toThrow('not a PNG');
    await expect(withPngProfile(plain.subarray(0, 60), icc)).rejects.toThrow('cut short');
  });

  it('TIFF: tag 34675 of undefined bytes, the pixels and the other tags as without it', () => {
    const data = Uint8Array.from({ length: 64 }, (_, i) => i * 3);
    const px = { width: 4, height: 4, data };
    const plain = encodeTiff(px, { bits: 8, alpha: false });
    const tagged = encodeTiff(px, { bits: 8, alpha: false, icc });
    const entries = (t: Uint8Array) => {
      const dv = new DataView(t.buffer);
      return Array.from({ length: dv.getUint16(8, true) }, (_, i) => ({ tag: dv.getUint16(10 + i * 12, true), type: dv.getUint16(12 + i * 12, true), count: dv.getUint32(14 + i * 12, true), at: dv.getUint32(18 + i * 12, true) }));
    };
    const e = entries(tagged).find((x) => x.tag === 34675)!;
    expect([e.type, e.count, e.at % 2]).toEqual([7, icc.data.length, 0]);
    expect(tagged.subarray(e.at, e.at + e.count)).toEqual(icc.data);
    expect(entries(tagged).filter((x) => x.tag !== 34675).map((x) => x.tag)).toEqual(entries(plain).map((x) => x.tag));
    expect(entries(tagged).map((x) => x.tag)).toEqual([...entries(tagged).map((x) => x.tag)].sort((a, b) => a - b));
    expect(tagged.subarray(-48)).toEqual(plain.subarray(-48));
    // Without one, the bytes the engine writes (tests/fixtures/tiff).
    expect(plain.length).toBe(tagged.length - 12 - icc.data.length - (icc.data.length & 1));
  });

  it('JPEG: APP2 segments after the JFIF header, one per 64 KB, and the old profile goes', () => {
    const segment = (marker: number, body: number[]) => [0xff, marker, (body.length + 2) >> 8, (body.length + 2) & 255, ...body];
    const id = [...'ICC_PROFILE\0'].map((c) => c.charCodeAt(0));
    const tail = [...segment(0xdb, [1, 2, 3]), 0xff, 0xda, 0, 2, 11, 22, 33, 0xff, 0xd9];
    const jfif = segment(0xe0, [0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0]);
    const bare = Uint8Array.from([0xff, 0xd8, ...jfif, ...tail]);
    const old = Uint8Array.from([0xff, 0xd8, ...jfif, ...segment(0xe2, [...id, 1, 1, 99, 99]), ...tail]);
    const want = [0xff, 0xd8, ...jfif, ...segment(0xe2, [...id, 1, 1, ...icc.data]), ...tail];
    expect([...setJpegProfile(bare, icc)]).toEqual(want);
    expect([...setJpegProfile(old, icc)]).toEqual(want);
    // Without a JFIF header, right after SOI; the DPI's own header goes in front when it is added first.
    const raw = Uint8Array.from([0xff, 0xd8, ...tail]);
    expect([...setJpegProfile(raw, icc).subarray(0, 4)]).toEqual([0xff, 0xd8, 0xff, 0xe2]);
    expect([...setJpegProfile(setJpegDpi(raw, 300), icc).subarray(2, 4)]).toEqual([0xff, 0xe0]);
    // A large profile in three pieces, each saying which.
    const big = { name: 'big', data: new Uint8Array(140000).fill(7) };
    const out = setJpegProfile(bare, big);
    let o = 2 + jfif.length;
    const pieces: number[][] = [];
    while (out[o + 1] === 0xe2) {
      const n = (out[o + 2] << 8) | out[o + 3];
      pieces.push([out[o + 16], out[o + 17], n - 16]);
      o += 2 + n;
    }
    expect(pieces).toEqual([
      [1, 3, 65519],
      [2, 3, 65519],
      [3, 3, 140000 - 2 * 65519],
    ]);
    expect([...out.subarray(o)]).toEqual(tail);
    expect(() => setJpegProfile(new Uint8Array(8), icc)).toThrow('not a JPEG');
  });

  it('EXR: the primaries in the standard chromaticities attribute, the pixels as they were', async () => {
    const px = { width: 1, height: 1, data: Float32Array.from([0.25, 4, 1, 1]) };
    const exr = encodeExr(px, { alpha: false, primaries: PRIMARIES.ADOBE_RGB });
    const text = new TextDecoder('latin1').decode(exr);
    const at = text.indexOf('chromaticities\0chromaticities\0');
    expect(at).toBeGreaterThan(0);
    const dv = new DataView(exr.buffer);
    expect(dv.getInt32(at + 30, true)).toBe(32);
    expect(Array.from({ length: 8 }, (_, i) => Number(dv.getFloat32(at + 34 + i * 4, true).toFixed(4)))).toEqual([0.64, 0.33, 0.21, 0.71, 0.15, 0.06, 0.3127, 0.329]);
    expect([...(await decodeExr(exr)).rgb]).toEqual([0.25, 4, 1]);
    expect(encodeExr(px, { alpha: false }).length).toBe(exr.length - 30 - 4 - 32);
  });

  it('a plugin gets an EXR back in the engine’s primaries, whatever space it was written in', async () => {
    const data = Float32Array.from([0.25, 4, 1, 1, 3, 0, 0.5, 1]);
    for (const space of ['SRGB', 'DISPLAY_P3', 'ADOBE_RGB'] as const) {
      const exr = encodeExr({ width: 2, height: 1, data: convertLinear(data, space) }, { alpha: false, primaries: PRIMARIES[space] });
      const { rgb } = await decodeRenderExr(exr);
      [0.25, 4, 1, 3, 0, 0.5].forEach((v, i) => expect(Math.abs(rgb[i] - v)).toBeLessThan(1e-6));
    }
    expect([...(await decodeRenderExr(encodeExr({ width: 2, height: 1, data }, { alpha: true }))).rgb]).toEqual([0.25, 4, 1, 3, 0, 0.5]);
  });

  it('a display picture is written in its space, at its bits, with its profile; a linear format is refused', async () => {
    const px = straightDisplay(picture(12), 0, 2);
    const o = { jpegQuality: 92, dpi: 300, transparent: false };
    const tiff = new Uint8Array(await (await encodeDisplayFile(px, 4, 3, { ...o, format: 'TIFF', bitDepth: 16, colourSpace: 'LINEAR' })).arrayBuffer());
    expect(tiff).toEqual(encodeTiff({ width: 4, height: 3, data: encodeDisplay(px, 'LINEAR', 16) }, { bits: 16, alpha: false, dpi: 300, icc: iccProfile('LINEAR') }));
    const png = new Uint8Array(await (await encodeDisplayFile(px, 4, 3, { ...o, format: 'PNG', bitDepth: 8, colourSpace: 'ADOBE_RGB' })).arrayBuffer());
    expect(png).toEqual(await encodePng({ width: 4, height: 3, data: encodeDisplay(px, 'ADOBE_RGB', 8) }, { dpi: 300, icc: iccProfile('ADOBE_RGB') }));
    for (const bad of [{ format: 'EXR', bitDepth: 8 }, { format: 'DNG', bitDepth: 8 }, { format: 'TIFF', bitDepth: 32 }] as const)
      await expect(encodeDisplayFile(px, 4, 3, { ...o, ...bad, colourSpace: 'DISPLAY_P3' })).rejects.toThrow('linear light');
  });
});

// ------------------------------------------------------------------ the settings and the results

describe('the colour space of a render', () => {
  it('is sRGB by default, and in every project of before', () => {
    expect(defaultRenderSettings().colourSpace).toBe('SRGB');
    const old = migrateRender({ format: 'TIFF', bitDepth: 16, queue: [{ id: 'j1', settings: { format: 'PNG' } }] });
    expect([old.colourSpace, old.queue[0].settings.colourSpace]).toEqual(['SRGB', 'SRGB']);
    const { colourSpace: _none, ...before } = defaultRenderSettings();
    expect(settingsOf(before as ReturnType<typeof defaultRenderSettings>).colourSpace).toBe('SRGB');
  });

  it('is read from a project when it is one the format offers', () => {
    const read = (raw: Record<string, unknown>) => migrateRender(raw).colourSpace;
    expect(read({ format: 'JPEG', colourSpace: 'DISPLAY_P3' })).toBe('DISPLAY_P3');
    expect(read({ format: 'PNG', bitDepth: 16, colourSpace: 'LINEAR' })).toBe('LINEAR');
    expect(read({ format: 'PNG', bitDepth: 8, colourSpace: 'LINEAR' })).toBe('SRGB');
    expect(read({ format: 'DNG', colourSpace: 'ADOBE_RGB' })).toBe('SRGB');
    expect(read({ format: 'PNG', colourSpace: 'CMYK' })).toBe('SRGB');
    expect(migrateRender({ queue: [{ id: 'j1', settings: { format: 'TIFF', bitDepth: 32, colourSpace: 'ADOBE_RGB' } }] }).queue[0].settings.colourSpace).toBe('ADOBE_RGB');
  });

  it('follows the format: what it does not offer goes back to sRGB', () => {
    let s = patchSettings(defaultRenderSettings(), { bitDepth: 16, colourSpace: 'LINEAR' });
    expect(s.colourSpace).toBe('LINEAR');
    s = patchSettings(s, { bitDepth: 8 });
    expect(s.colourSpace).toBe('SRGB');
    s = patchSettings(patchSettings(s, { colourSpace: 'ADOBE_RGB' }), { format: 'EXR' });
    expect(s.colourSpace).toBe('ADOBE_RGB');
    expect(patchSettings(s, { format: 'DNG' }).colourSpace).toBe('SRGB');
  });

  it('is offered where the format carries it, and has its words in both languages', () => {
    expect(colourSpacesOf('PNG', 8)).toEqual(['SRGB', 'DISPLAY_P3', 'ADOBE_RGB']);
    expect(colourSpacesOf('TIFF', 16)).toEqual(['SRGB', 'DISPLAY_P3', 'ADOBE_RGB', 'LINEAR']);
    expect(colourSpacesOf('TIFF', 32)).not.toContain('LINEAR');
    expect(colourSpacesOf('DNG', 8)).toEqual(['SRGB']);
    expect([isLinearFile('TIFF', 32), isLinearFile('TIFF', 16), isLinearFile('EXR', 8), isLinearFile('JPEG', 8)]).toEqual([true, false, true, false]);
    for (const key of [...COLOUR_SPACES.map((s) => `rw.space.${s}`), ...['SRGB', 'WIDE', 'LINEAR', 'FLOAT', 'DNG', 'VIDEO'].map((s) => `rw.spaceNote.${s}`)]) for (const lang of LANGS) expect((STRINGS[lang] as Record<string, string>)[key]?.length, `${lang} ${key}`).toBeGreaterThan(0);
  });

  it('another space is made from the linear sums, and keeps an sRGB picture beside its file', () => {
    expect(needsLinearSums('JPEG', 8, 'DISPLAY_P3')).toBe(true);
    expect(needsLinearSums('JPEG', 8, 'SRGB')).toBe(false);
    expect([hasDisplayCopy({ format: 'PNG' }), hasDisplayCopy({ format: 'PNG', colourSpace: 'ADOBE_RGB' }), hasDisplayCopy({ format: 'EXR' })]).toEqual([false, true, true]);
  });

  it('the desktop history asks the launcher for that picture', async () => {
    const picture = new Blob(['sRGB']);
    const asked: string[] = [];
    const meta = (id: string, more: object) => ({ id, format: 'PNG', bitDepth: 8, name: `${id}.png`, createdAt: 1, bytes: 1, ...more }) as unknown as ResultMeta;
    const api = {
      results: async () => [meta('wide', { colourSpace: 'DISPLAY_P3' }), meta('plain', {})],
      resultFile: async (id: string, part?: unknown) => {
        asked.push(`${id}:${part ? 'display' : 'file'}`);
        return part ? picture : new Blob(['file']);
      },
    } as unknown as LauncherResultsApi;
    const store = launcherResultsStore(api);
    expect((await store.get('wide'))?.display).toBe(picture);
    expect((await store.get('plain'))?.display).toBeNull();
    expect(asked).toEqual(['wide:file', 'wide:display', 'plain:file']);
  });
});

// ------------------------------------------------------------------ the command line

describe('the images of repackshot-cli', () => {
  const rgb16 = new Uint8Array(readFileSync('tests/fixtures/tiff/rgb16.tif'));
  const rgb8 = new Uint8Array(readFileSync('tests/fixtures/tiff/rgb8.tif'));

  it('rt’s sRGB file keeps its pixels and gains the profile; a DNG is not touched', async () => {
    const srgb = iccProfile('SRGB');
    for (const file of [rgb8, rgb16]) {
      const before = readRtTiff(file);
      const tagged = await tagRtFile(file, 'TIFF');
      expect(readRtTiff(tagged)).toEqual(before);
      expect(new TextDecoder('latin1').decode(tagged)).toContain(srgb.name);
    }
    const png = await encodePng({ width: 1, height: 1, data: new Uint8Array([1, 2, 3, 255]) });
    expect(await tagRtFile(png, 'PNG')).toEqual(await withPngProfile(png, srgb));
    const dng = new Uint8Array(readFileSync('tests/fixtures/tiff/linear.dng'));
    expect(await tagRtFile(dng, 'DNG')).toBe(dng);
    expect(() => readRtTiff(dng)).toThrow();
    expect(() => readRtTiff(new Uint8Array(readFileSync('tests/fixtures/tiff/rgb32.tif')))).toThrow('8 or 16-bit');
  });

  it('another space is converted from rt’s 16 bits, to 8 or, for linear light, to 16', async () => {
    const { width, height, rgb } = readRtTiff(rgb16);
    const p3 = readRtTiff(await convertRtTiff(rgb16, 'TIFF', 'DISPLAY_P3'));
    expect([p3.width, p3.height, p3.bits]).toEqual([width, height, 8]);
    const linear = readRtTiff(await convertRtTiff(rgb16, 'TIFF', 'LINEAR'));
    expect(linear.bits).toBe(16);
    for (let i = 0; i < rgb.length; i++) {
      const v = rgb[i] / 65535;
      expect(Math.abs(linear.rgb[i] - (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4) * 65535)).toBeLessThan(0.51);
    }
    expect(chunksOf(await convertRtTiff(rgb16, 'PNG', 'ADOBE_RGB')).map((c) => c.type)).toEqual(['IHDR', 'iCCP', 'IDAT', 'IEND']);
    await expect(convertRtTiff(rgb8, 'PNG', 'ADOBE_RGB')).rejects.toThrow('16-bit');
  });

  it('asks rt for 16 bits only to convert, and names the spaces', () => {
    expect([rtFormatOf('a.PNG'), rtFormatOf('a.tif'), rtFormatOf('a.TIFF'), rtFormatOf('a.dng'), rtFormatOf('a')]).toEqual(['PNG', 'TIFF', 'TIFF', 'DNG', 'PNG']);
    expect([rtIntermediateBits('PNG', 'SRGB'), rtIntermediateBits('PNG', 'DISPLAY_P3'), rtIntermediateBits('DNG', 'DISPLAY_P3')]).toEqual([null, 16, null]);
    expect(rtArguments('s.rsb', { output: 'o.tif', bits: 16 })).toEqual(['s.rsb', '-o', 'o.tif', '--bits', '16']);
    expect([parseSpace('sRGB'), parseSpace('display-p3'), parseSpace('Adobe-RGB'), parseSpace('linear')]).toEqual(['SRGB', 'DISPLAY_P3', 'ADOBE_RGB', 'LINEAR']);
    expect(() => parseSpace('cmyk')).toThrow('srgb, display-p3, adobe-rgb, linear');
    expect(() => parseSpace('constructor')).toThrow();
  });
});
