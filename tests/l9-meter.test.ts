// Phase L9, false colour by exposure zones, the light meter and baking the lights to an environment.
//
//   zones             middle grey is zone V, one stop is the next zone, the half-stop edges, clipped and crushed
//   palette, legend   one colour per zone, the legend dark to light, and the curve that paints it on the views
//   the meter         EV and zone of a luminance, the exposure moving the zones, a spot and an area on known buffers
//   the accumulation  the meter reads what a view holds, before the view transform
//   the bake          the plan: the camera at the product's centre, equirectangular, the product hidden, the size
//   the record        the environment keeps the setup it came from; a damaged record is dropped
//   the job            it sits in the queue as a bake, is kept by a project file, and runs: file, environment, record
//   files             the HDR writer reads back as the same light
//   strings           every new string in both languages

import { afterEach, describe, expect, it } from 'vitest';
import { cameraBasis, cameraPosition, activeCamera } from '../src/core/camera';
import {
  BAKE_AZIMUTH,
  BAKE_WIDTHS,
  bakeCamera,
  bakeCentre,
  bakeEye,
  bakeForward,
  bakeSize,
  bakeState,
  bakedFromOf,
  planBake,
  sanitizeBakedFrom,
  sanitizeEnvBake,
  useBakedPatch,
} from '../src/core/env-bake';
import { PROJECTION_EQUIRECTANGULAR, panoramaFov, projectionCode } from '../src/core/panorama';
import { expandJobs, migrateRender, reduceRender, settingsOf } from '../src/core/render';
import { productParts, sceneBounds } from '../src/core/scene';
import { createStore, reduce } from '../src/core/store';
import {
  CLIPPED_COLOUR,
  CLIP_LEVEL,
  CRUSH_LEVEL,
  MIDDLE_GREY,
  MIDDLE_ZONE,
  SPOT_PIXELS,
  ZONE_COUNT,
  ZONE_NAMES,
  ZONE_PALETTE,
  falseColourOf,
  formatStops,
  legend,
  luminance,
  readArea,
  readingOf,
  spotRect,
  stopsFromGrey,
  zoneCentre,
  zoneColour,
  zoneFlag,
  zoneName,
  zoneOf,
  zoneValue,
  type LuminanceSource,
} from '../src/core/zones';
import { decodeExr, decodeHdr, encodeHdr, loadHdri } from '../src/io/hdri';
import { encodeExr } from '../src/io/image';
import { FalseColourCurve, makeCurve } from '../src/render/false-colour';
import { Accumulator } from '../src/render/tiles';
import { DisplayCurve } from '../src/render/tonemap';
import * as cmd from '../src/ui/commands';
import type { AppServices, FrameRequest, FrameResult } from '../src/ui/ports';
import type { Ctx } from '../src/ui/reactive';
import { runJob } from '../src/ui/render-queue';
import { STRINGS, setLang, t } from '../src/ui/strings';
import { createUiStore } from '../src/ui/ui-state';
import { getImage } from '../src/core/images';
import { chipLines } from '../src/ui/panels/viewport-meter';
import { exampleState } from './helpers';

afterEach(() => setLang('en'));

describe('the zones', () => {
  it('puts middle grey in zone V and each stop in the next zone', () => {
    expect(MIDDLE_GREY).toBe(0.18);
    expect(zoneOf(0.18)).toBe(MIDDLE_ZONE);
    expect(zoneValue(0.18)).toBeCloseTo(5, 12);
    expect(zoneOf(0.36)).toBe(6);
    expect(zoneOf(0.09)).toBe(4);
    expect(zoneOf(0.72)).toBe(7);
    expect(zoneOf(0.045)).toBe(3);
    for (let z = 0; z < ZONE_COUNT; z++) expect(zoneOf(zoneCentre(z))).toBe(z);
    expect(stopsFromGrey(0.36)).toBeCloseTo(1, 12);
    expect(stopsFromGrey(0.09)).toBeCloseTo(-1, 12);
  });

  it('changes zone at the half stop between two of them', () => {
    const edge = (z: number) => MIDDLE_GREY * 2 ** (z - MIDDLE_ZONE + 0.5);
    expect(zoneOf(edge(5) * 0.999)).toBe(5);
    expect(zoneOf(edge(5) * 1.001)).toBe(6);
  });

  it('takes black, nothing and not-a-number to zone 0 and caps the top at X', () => {
    expect(zoneOf(0)).toBe(0);
    expect(zoneOf(-1)).toBe(0);
    expect(zoneOf(NaN)).toBe(0);
    expect(zoneOf(1e6)).toBe(ZONE_COUNT - 1);
    expect(zoneName(10)).toBe('X');
    expect(zoneName(5)).toBe('V');
    expect(zoneName(99)).toBe('X');
    expect(ZONE_NAMES).toHaveLength(ZONE_COUNT);
  });

  it('marks the highlights that clip and the shadows that are crushed', () => {
    expect(CLIP_LEVEL).toBe(1);
    expect(zoneFlag(1)).toBe('CLIPPED');
    expect(zoneFlag(0.999)).toBeNull();
    expect(zoneFlag(40)).toBe('CLIPPED');
    expect(zoneFlag(CRUSH_LEVEL * 0.99)).toBe('CRUSHED');
    expect(zoneFlag(CRUSH_LEVEL * 1.01)).toBeNull();
    expect(zoneFlag(0)).toBe('CRUSHED');
    expect(zoneFlag(NaN)).toBe('CRUSHED');
    // Zone 0 is the crushed shadows: its upper edge is the crush level.
    expect(zoneOf(CRUSH_LEVEL * 0.99)).toBe(0);
    expect(zoneOf(CRUSH_LEVEL * 1.01)).toBe(1);
    // Display white falls between VII and VIII, and VIII and above are all clipped.
    expect(zoneOf(1)).toBe(7);
    expect(zoneOf(1.1)).toBe(8);
  });

  it('measures Rec. 709 luminance', () => {
    expect(luminance(1, 1, 1)).toBeCloseTo(1, 12);
    expect(luminance(1, 0, 0)).toBeCloseTo(0.2126, 12);
    expect(luminance(0, 1, 0)).toBeCloseTo(0.7152, 12);
    expect(luminance(0, 0, 1)).toBeCloseTo(0.0722, 12);
  });
});

describe('the palette and the legend', () => {
  it('has a colour for each zone up to VII, all different, and one for the clipped', () => {
    expect(ZONE_PALETTE).toHaveLength(8);
    const keys = [...ZONE_PALETTE, CLIPPED_COLOUR].map((c) => c.join(','));
    expect(new Set(keys).size).toBe(9);
    for (const c of [...ZONE_PALETTE, CLIPPED_COLOUR]) for (const v of c) expect(v >= 0 && v <= 255 && Number.isInteger(v)).toBe(true);
  });

  it('paints each luminance with its zone, and everything from display white as clipped', () => {
    for (let z = 0; z <= 7; z++) expect(zoneColour(zoneCentre(z))).toEqual(ZONE_PALETTE[z]);
    expect(zoneColour(0.18)).toEqual(ZONE_PALETTE[5]);
    expect(zoneColour(1)).toEqual(CLIPPED_COLOUR);
    expect(zoneColour(500)).toEqual(CLIPPED_COLOUR);
    expect(zoneColour(0)).toEqual(ZONE_PALETTE[0]);
    expect(zoneColour(NaN)).toEqual(ZONE_PALETTE[0]);
  });

  it('paints a pixel from its luminance after the exposure', () => {
    // Middle grey at an exposure of +1 stop is zone VI; a grey of 0.36 at 0 is the same.
    expect(falseColourOf(0.09, 0.09, 0.09, 2)).toEqual(zoneColour(0.18));
    expect(falseColourOf(0.18, 0.18, 0.18, 2)).toEqual(ZONE_PALETTE[6]);
    // A colour counts by its luminance: pure green is brighter than pure blue.
    expect(zoneOf(luminance(0, 0.2, 0))).toBeGreaterThan(zoneOf(luminance(0, 0, 0.2)));
  });

  it('lists the legend dark to light with the luminance range of each entry', () => {
    const l = legend();
    expect(l.map((e) => e.label)).toEqual(['0', 'I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII+']);
    expect(l[0].flag).toBe('CRUSHED');
    expect(l[8].flag).toBe('CLIPPED');
    expect(l[8].zones).toEqual([8, 9, 10]);
    expect(l[8].to).toBeNull();
    expect(l[8].from).toBe(CLIP_LEVEL);
    expect(l[7].to).toBe(CLIP_LEVEL);
    // Each entry starts where the one before ends, except across the clip where VII is cut at white.
    for (let i = 1; i < 8; i++) expect(l[i].from).toBeCloseTo(l[i - 1].to!, 12);
    expect(l[5].from).toBeCloseTo(MIDDLE_GREY * 2 ** -0.5, 12);
    expect(l.map((e) => e.colour)).toEqual([...ZONE_PALETTE, CLIPPED_COLOUR]);
  });

  it('is painted by a curve that stands where the view transform stands', () => {
    const curve = new FalseColourCurve(1, 1);
    const out = new Uint8ClampedArray(4);
    curve.pixel(0.09, 0.09, 0.09, out, 0);
    expect([...out.subarray(0, 3)]).toEqual([...ZONE_PALETTE[5]]);
    curve.pixel(5, 5, 5, out, 0);
    expect([...out.subarray(0, 3)]).toEqual([...CLIPPED_COLOUR]);
    // The same value under another view transform paints the same: the zones are before it.
    const agx = makeCurve(1, 3, true);
    agx.pixel(0.09, 0.09, 0.09, out, 0);
    expect([...out.subarray(0, 3)]).toEqual([...ZONE_PALETTE[5]]);
    // The views rebuild the curve when the switch, the exposure or the transform change.
    expect(curve.falseColour).toBe(true);
    expect(curve.same(1, 1, true)).toBe(true);
    expect(curve.same(1, 1, false)).toBe(false);
    expect(curve.same(2, 1, true)).toBe(false);
    const plain = makeCurve(1, 1, false);
    expect(plain).toBeInstanceOf(DisplayCurve);
    expect(plain.falseColour).toBe(false);
    expect(plain.same(1, 1)).toBe(true);
    expect(plain.same(1, 1, true)).toBe(false);
  });
});

describe('the light meter', () => {
  it('reads a luminance as EV from middle grey and a zone, at the exposure in force', () => {
    const grey = readingOf(0.18, 0);
    expect(grey.stops).toBeCloseTo(0, 12);
    expect(grey.zoneIndex).toBe(5);
    expect(grey.flag).toBeNull();
    // One stop up, and the exposure moves everything by its stops.
    expect(readingOf(0.36, 0).stops).toBeCloseTo(1, 12);
    expect(readingOf(0.18, 1).stops).toBeCloseTo(1, 12);
    expect(readingOf(0.18, 1).zoneIndex).toBe(6);
    expect(readingOf(0.09, 1).zoneIndex).toBe(5);
    expect(readingOf(0.09, 1).luminance).toBe(0.09);
    expect(readingOf(0.09, 1).exposed).toBeCloseTo(0.18, 12);
    // Clipped from display white, after the exposure.
    expect(readingOf(0.6, 0).flag).toBeNull();
    expect(readingOf(0.6, 1).flag).toBe('CLIPPED');
    const black = readingOf(0, 0);
    expect(black.stops).toBe(-Infinity);
    expect(black.zoneIndex).toBe(0);
    expect(black.flag).toBe('CRUSHED');
  });

  it('writes the stops of a reading', () => {
    expect(formatStops(1)).toBe('+1.0');
    expect(formatStops(-2.54)).toBe('-2.5');
    expect(formatStops(0)).toBe('0.0');
    expect(formatStops(-0.04)).toBe('0.0');
    expect(formatStops(-Infinity)).toBe('-∞');
    expect(formatStops(NaN)).toBe('–');
    expect(formatStops(1.25, 2)).toBe('+1.25');
  });

  /** A source over a list of luminances, row by row (null: a pixel without samples). */
  const source = (width: number, height: number, v: (number | null)[]): LuminanceSource => ({ width, height, luminanceAt: (x, y) => (x >= 0 && y >= 0 && x < width && y < height ? (v[y * width + x] ?? null) : null) });

  it('averages the linear light of an area and gives its range', () => {
    // 2 × 2: one stop under grey, grey, one up, and two up (0.72).
    const src = source(2, 2, [0.09, 0.18, 0.36, 0.72]);
    const a = readArea(src, { x0: 0, y0: 0, x1: 2, y1: 2 }, 0)!;
    expect(a.pixels).toBe(4);
    // The mean of the light, not of the stops: (0.09 + 0.18 + 0.36 + 0.72) / 4.
    expect(a.mean.luminance).toBeCloseTo(0.3375, 12);
    expect(a.mean.stops).toBeCloseTo(Math.log2(0.3375 / 0.18), 12);
    expect(a.min.luminance).toBe(0.09);
    expect(a.max.luminance).toBe(0.72);
    expect(a.min.stops).toBeCloseTo(-1, 12);
    expect(a.max.stops).toBeCloseTo(2, 12);
    expect(a.rangeStops).toBeCloseTo(3, 12);
    // At another exposure the same pixels read further up, and the range stays.
    const b = readArea(src, { x0: 0, y0: 0, x1: 2, y1: 2 }, 1)!;
    expect(b.mean.stops).toBeCloseTo(a.mean.stops + 1, 12);
    expect(b.rangeStops).toBeCloseTo(3, 12);
  });

  it('leaves out the pixels without samples, clips the rectangle to the image and takes its corners in any order', () => {
    const src = source(3, 1, [0.18, null, 0.36]);
    const a = readArea(src, { x0: -5, y0: -5, x1: 10, y1: 10 }, 0)!;
    expect(a.pixels).toBe(2);
    expect(a.mean.luminance).toBeCloseTo(0.27, 12);
    expect(readArea(src, { x0: 3, y0: 1, x1: 0, y1: 0 }, 0)!.pixels).toBe(2);
    expect(readArea(src, { x0: 1, y0: 0, x1: 2, y1: 1 }, 0)).toBeNull();
    expect(readArea(source(1, 1, [NaN]), { x0: 0, y0: 0, x1: 1, y1: 1 }, 0)).toBeNull();
  });

  it('says there is no finite range when the darkest pixel is black', () => {
    const a = readArea(source(2, 1, [0, 0.18]), { x0: 0, y0: 0, x1: 2, y1: 1 }, 0)!;
    expect(a.rangeStops).toBeNull();
    expect(a.min.flag).toBe('CRUSHED');
    expect(a.max.zoneIndex).toBe(5);
  });

  it('reads a spot as a small square about the point, inside the image', () => {
    expect(SPOT_PIXELS % 2).toBe(1);
    const r = spotRect(10.7, 20.2, 100, 100);
    expect(r).toEqual({ x0: 8, y0: 18, x1: 13, y1: 23 });
    expect(spotRect(0, 0, 100, 100)).toEqual({ x0: 0, y0: 0, x1: 3, y1: 3 });
    expect(spotRect(99, 99, 100, 100)).toEqual({ x0: 97, y0: 97, x1: 100, y1: 100 });
    const src = source(100, 100, new Array<number>(10000).fill(0.18));
    expect(readArea(src, r, 0)!.pixels).toBe(25);
  });

  it('writes the chip: a spot in one line, an area with its range', () => {
    const area = readArea(source(2, 2, [0.09, 0.18, 0.36, 0.72]), { x0: 0, y0: 0, x1: 2, y1: 2 }, 0)!;
    const one = readArea(source(1, 1, [0.36]), { x0: 0, y0: 0, x1: 1, y1: 1 }, 0)!;
    expect(chipLines('SPOT', one, { w: 1, h: 1 })).toEqual(['Spot · +1.0 EV · zone VI · L 0.36']);
    const lines = chipLines('AREA', area, { w: 40, h: 30 });
    expect(lines).toHaveLength(2);
    expect(lines[0]).toContain('Area 40 × 30');
    expect(lines[0]).toContain('zone');
    expect(lines[1]).toBe('range 3.0 stops (-1.0 to +2.0 EV)');
    setLang('es');
    expect(chipLines('SPOT', one, { w: 1, h: 1 })[0]).toBe('Puntual · +1.0 EV · zona VI · L 0,36');
  });
});

describe('what a view holds', () => {
  const full = (width: number, height: number, pixel: (x: number, y: number) => number[]): Accumulator => {
    const acc = new Accumulator(width, height);
    const sum = new Float32Array(width * height * 4);
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) sum.set(pixel(x, y), (y * width + x) * 4);
    // Two samples of every pixel, as the sums of a render.
    acc.take(sum, new Float32Array(0), 2);
    return acc;
  };

  it('gives the linear luminance of a pixel: the mean of its samples, before the view transform', () => {
    // Sums over 2 samples of (0.36, 0.36, 0.36) are a mean of 0.18: zone V.
    const acc = full(4, 4, () => [0.72, 0.72, 0.72, 2]);
    expect(acc.luminanceAt(1, 1)).toBeCloseTo(0.36, 6);
    expect(readingOf(acc.luminanceAt(1, 1)!, -1).zoneIndex).toBe(5);
    expect(acc.luminanceAt(-1, 0)).toBeNull();
    expect(acc.luminanceAt(4, 0)).toBeNull();
  });

  it('is a source for the area readings, and nothing before the first samples', () => {
    const acc = full(8, 8, (x) => (x < 4 ? [0.18, 0.18, 0.18, 1] : [1.44, 1.44, 1.44, 1]));
    const a = readArea(acc, { x0: 0, y0: 0, x1: 8, y1: 8 }, 0)!;
    expect(a.pixels).toBe(64);
    expect(a.rangeStops).toBeCloseTo(3, 5);
    expect(a.max.flag).toBe('CLIPPED');
    expect(a.min.zoneIndex).toBe(5);
    const empty = new Accumulator(8, 8);
    expect(empty.luminanceAt(2, 2)).toBeNull();
    expect(readArea(empty, { x0: 0, y0: 0, x1: 8, y1: 8 }, 0)).toBeNull();
  });

  it('paints the tiles of an accumulation with the zones', () => {
    const acc = full(4, 4, () => [0.36, 0.36, 0.36, 2]);
    const out = new Uint8ClampedArray(4 * 4 * 4);
    acc.tileBytes(0, new FalseColourCurve(0, 1), out);
    expect([...out.subarray(0, 3)]).toEqual([...ZONE_PALETTE[5]]);
    acc.tileBytes(0, new FalseColourCurve(3, 1), out);
    expect([...out.subarray(0, 3)]).toEqual([...CLIPPED_COLOUR]);
  });
});

describe('the bake', () => {
  const state = exampleState();

  it('looks from the centre of the product', () => {
    const centre = bakeCentre(state);
    expect(centre).toEqual(expect.arrayContaining([expect.any(Number)]));
    const eye = bakeEye(activeCamera(state), centre);
    for (let i = 0; i < 3; i++) expect(eye[i]).toBeCloseTo(centre[i], 9);
    // The product's own bounds, not the scene's (a set around it would move the centre).
    const sb = sceneBounds(state);
    expect(sb.min[0]).toBeLessThanOrEqual(centre[0]);
    expect(sb.max[0]).toBeGreaterThanOrEqual(centre[0]);
  });

  it('falls back to the scene, and to the origin when there is nothing', () => {
    expect(bakeCentre(reduce(state, { type: 'scene/clear' } as never))).toEqual([0, 0, 0]);
  });

  it('is an equirectangular camera, level, that looks along +X where the engine puts the middle of an HDRI', () => {
    const cam = bakeCamera(activeCamera(state), bakeCentre(state));
    expect(cam.projection).toBe('EQUIRECTANGULAR');
    expect(projectionCode(cam.projection)).toBe(PROJECTION_EQUIRECTANGULAR);
    expect(cam.elevation).toBe(0);
    expect(cam.azimuth).toBe(BAKE_AZIMUTH);
    expect(cam.aspect).toMatchObject({ w: 2, h: 1 });
    const f = bakeForward();
    expect(f[0]).toBeCloseTo(1, 12);
    expect(f[1]).toBeCloseTo(0, 12);
    expect(f[2]).toBeCloseTo(0, 12);
    // The image grows towards -Y, as the engine's HDRI does: right = forward x up.
    expect(cameraBasis(BAKE_AZIMUTH, 0).right[1]).toBeCloseTo(-1, 12);
    // The whole sphere: 360 by 180 degrees across a 2:1 frame.
    expect(panoramaFov(cam, 2048, 1024, 2048, 1024)).toEqual({ x: 360, y: 180 });
    expect(cameraPosition(cam)).toEqual(bakeEye(activeCamera(state), bakeCentre(state)));
  });

  it('drops the lens effects of the camera it replaces', () => {
    const base = { ...activeCamera(state), optics: { kind: 'x' } as never, focusStack: { on: true } as never, fisheyeFovDeg: 120 };
    const cam = bakeCamera(base, [0, 0, 0]);
    expect(cam.optics).toBeUndefined();
    expect(cam.focusStack).toBeUndefined();
    expect(cam.fisheyeFovDeg).toBeUndefined();
  });

  it('is twice as wide as high, at one of the offered widths', () => {
    expect(BAKE_WIDTHS).toEqual([1024, 2048, 4096]);
    for (const w of BAKE_WIDTHS) expect(bakeSize(w)).toEqual({ width: w, height: w / 2 });
    expect(bakeSize(1500)).toEqual({ width: 2048, height: 1024 });
  });

  it('renders a copy without the product, the set kept, the lights in view and the picture untouched by the look', () => {
    const lit = reduce(state, { type: 'studio/setLight', id: state.studio.lights[0].id, patch: { camera: false, enabled: true } });
    const plan = planBake(lit, { width: 2048, format: 'EXR' });
    const copy = bakeState(lit, plan);
    for (const id of productParts(lit)) expect(copy.scene.nodes[id].visible).toBe(false);
    // Nothing of the open project changed.
    for (const id of productParts(lit)) expect(lit.scene.nodes[id].visible).toBe(true);
    expect(copy.studio.lights.filter((l) => l.enabled).every((l) => l.camera)).toBe(true);
    expect(lit.studio.lights[0].camera).toBe(false);
    expect(copy.environment.background).toBe('ENVIRONMENT');
    expect(copy.environment.groundShadow).toBe(0);
    expect(copy.environment.groundReflection).toBe(0);
    expect(copy.image).toMatchObject({ exposureEv: 0, exposureMode: 'MANUAL', bloom: 0, sharpen: 0, saturation: 0, contrast: 0, vignette: 0 });
    const cam = copy.camera.cameras[copy.camera.active];
    expect(cam.projection).toBe('EQUIRECTANGULAR');
    for (let i = 0; i < 3; i++) expect(cameraPosition(cam)[i]).toBeCloseTo(plan.centreMm[i], 9);
  });

  it('plans the job: size, format, centre and the setup in force', () => {
    const plan = planBake(state, { width: 4096, format: 'HDR' });
    expect(plan).toMatchObject({ width: 4096, height: 2048, format: 'HDR' });
    expect(plan.source).toMatchObject({ preset: state.studio.preset, lightSetup: state.studio.lightSetup, lights: state.studio.lights.filter((l) => l.enabled).length, width: 4096, height: 2048, format: 'HDR' });
    expect(plan.centreMm).toEqual(bakeCentre(state));
    expect(planBake(state, { width: 4096, format: 'XYZ' as never }).format).toBe('EXR');
  });
});

describe('the environment record', () => {
  const plan = planBake(exampleState(), { width: 2048, format: 'EXR' });

  it('keeps the setup the panorama came from, with the time', () => {
    const from = bakedFromOf(plan, 1234);
    expect(from).toMatchObject({ ...plan.source, at: 1234 });
    const env = reduce(exampleState(), { type: 'env/set', patch: { bakedFrom: from } }).environment;
    expect(env.bakedFrom).toEqual(from);
  });

  it('reads a good record back and drops a damaged one', () => {
    const from = bakedFromOf(plan, 5);
    expect(sanitizeBakedFrom(JSON.parse(JSON.stringify(from)))).toEqual(from);
    expect(sanitizeBakedFrom(null)).toBeNull();
    expect(sanitizeBakedFrom({ ...from, centreMm: [1, 2] })).toBeNull();
    expect(sanitizeBakedFrom({ ...from, lights: 'many' })).toBeNull();
    expect(sanitizeBakedFrom({ ...from, format: 'TIFF' })?.format).toBe('EXR');
  });

  it('uses the baked panorama as it comes', () => {
    expect(useBakedPatch()).toEqual({ kind: 'HDRI', rotationDeg: 0, strength: 1 });
  });
});

describe('the job in the queue', () => {
  const state0 = exampleState();
  const plan = planBake(state0, { width: 1024, format: 'EXR' });

  it('is a bake job: an OpenEXR of 32 bits at the bake’s size, with nothing beside it', () => {
    const s = reduceRender(state0, { type: 'render/enqueueBake', at: 7, bake: plan });
    const job = s.render.queue.at(-1)!;
    expect(job.bake).toEqual(plan);
    expect(job.status).toBe('QUEUED');
    expect(job.zip).toBeNull();
    expect(job.seq).toBe(state0.render.seq + 1);
    expect(job.settings).toMatchObject({ mode: 'IMAGE', format: 'EXR', bitDepth: 32, width: 1024, height: 512, transparent: false, zip: false, name: '{project}_environment_{n}' });
    expect(job.settings.region.on).toBe(false);
    expect(job.settings.passes.keys).toEqual([]);
    expect(job.settings.ai.enabled).toBe(false);
    expect(job.settings.showWhenDone).toBe(false);
    // The window's settings are untouched: the next ordinary render is what it was.
    expect(s.render.format).toBe(state0.render.format);
    expect(s.render.width).toBe(state0.render.width);
  });

  it('is one undo entry with the queue, and a render of settings makes no bake', () => {
    const store = createStore(state0);
    store.dispatch({ type: 'render/enqueueBake', at: 7, bake: plan });
    expect(store.get().render.queue).toHaveLength(1);
    store.undo();
    expect(store.get().render.queue).toHaveLength(0);
    expect(expandJobs(state0, settingsOf(state0.render), 1).every((j) => j.bake === undefined)).toBe(true);
  });

  it('survives a save: the project file keeps the bake of a job that waits', () => {
    const s = reduceRender(state0, { type: 'render/enqueueBake', at: 7, bake: plan });
    const back = migrateRender(JSON.parse(JSON.stringify(s.render)));
    expect(back.queue.at(-1)?.bake).toEqual(plan);
    expect(back.queue.at(-1)?.settings).toMatchObject({ format: 'EXR', width: 1024, height: 512 });
    expect(sanitizeEnvBake({ ...plan, centreMm: 'there' })).toBeUndefined();
    expect(sanitizeEnvBake(undefined)).toBeUndefined();
  });

  it('refuses to bake a scene with no product', () => {
    const f = fakeCtx(reduce(state0, { type: 'scene/clear' } as never));
    expect(cmd.bakeLights(f.ctx, { width: 1024, format: 'EXR' })).toBe(false);
    expect(f.ctx.store.get().render.queue).toHaveLength(0);
    expect(f.ctx.ui.get().toasts.at(-1)?.text).toBe(t('bake.noProduct'));
  });
});

// ---------------------------------------------------------------------------------------- running a bake

interface Fake {
  ctx: Ctx;
  requests: FrameRequest[];
  saved: { name: string; size: number }[];
}

/** A context whose engine hands back a small OpenEXR panorama (a gradient: brighter to the right). */
function fakeCtx(state = exampleState(), opts: { partial?: boolean } = {}): Fake {
  const requests: FrameRequest[] = [];
  const saved: { name: string; size: number }[] = [];
  const services = {
    viewport: null,
    async renderFrame(req: FrameRequest): Promise<FrameResult> {
      requests.push(req);
      req.onProgress?.(0.5, 4, 0.1);
      const w = 16;
      const h = 8;
      const data = new Float32Array(w * h * 4);
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) data.set([x / 4, x / 4, x / 4, 1], (y * w + x) * 4);
      }
      return { file: new Blob([encodeExr({ width: w, height: h, data }, { alpha: false }) as Uint8Array<ArrayBuffer>]), display: null, width: w, height: h, samples: 16, seconds: 1, ...(opts.partial ? { partial: true } : {}) };
    },
    images: {
      loadHdri: async (f: File) => loadHdri(f.name, new Uint8Array(await f.arrayBuffer())),
      toHdr: async (exr: Uint8Array) => encodeHdr(await decodeExr(exr)),
    },
    files: {
      canChooseFolder: false,
      canOpenFolder: false,
      chooseFolder: async () => null,
      ensureAccess: async () => false,
      save: async (_d: unknown, name: string, blob: Blob) => {
        saved.push({ name, size: blob.size });
        return 'DOWNLOAD' as const;
      },
      openFolder: async () => {},
    },
  } as unknown as AppServices;
  return { ctx: { store: createStore(state), ui: createUiStore(), services }, requests, saved };
}

describe('running a bake', () => {
  const run = async (format: 'EXR' | 'HDR', state = exampleState(), opts: { partial?: boolean } = {}) => {
    const f = fakeCtx(state, opts);
    f.ctx.store.dispatch({ type: 'render/enqueueBake', at: 1, bake: planBake(f.ctx.store.get(), { width: 1024, format }) });
    const job = f.ctx.store.get().render.queue[0];
    const out = await runJob(f.ctx, job, new AbortController().signal, () => 1000);
    return { f, job, out };
  };

  it('renders the copy of the project in 32-bit OpenEXR at the bake’s size, from the centre, without the product', async () => {
    const { f, job } = await run('EXR');
    const req = f.requests[0];
    expect([req.width, req.height]).toEqual([1024, 512]);
    expect(req).toMatchObject({ format: 'EXR', bitDepth: 32, transparent: false });
    const copy = req.state!;
    expect(copy.camera.cameras[copy.camera.active].projection).toBe('EQUIRECTANGULAR');
    for (const id of productParts(f.ctx.store.get())) expect(copy.scene.nodes[id].visible).toBe(false);
    // The open project is the one it was.
    expect(f.ctx.store.get().camera.cameras[f.ctx.store.get().camera.active].projection).not.toBe('EQUIRECTANGULAR');
    expect(job.bake?.centreMm).toEqual(bakeCentre(f.ctx.store.get()));
    // Progress reaches the queue.
    expect(f.ctx.store.get().render.queue[0].progress).toBeGreaterThan(0);
  });

  it('saves the file, keeps it as the environment and records the setup it came from', async () => {
    const { f, out } = await run('EXR');
    expect(out.names).toHaveLength(1);
    expect(out.names[0]).toMatch(/_environment_0*1\.exr$/);
    expect(f.saved).toEqual([{ name: out.names[0], size: expect.any(Number) }]);
    const env = f.ctx.store.get().environment;
    expect(env.hdri?.name).toBe(out.names[0]);
    expect(env.bakedFrom).toMatchObject({ lights: expect.any(Number), width: 1024, height: 512, format: 'EXR', at: 1000 });
    expect(getImage(env.hdri!.id)!.width).toBe(16);
    expect(f.ctx.ui.get().bakedEnvironment?.ref.id).toBe(env.hdri!.id);
    // Saved in the project, but the light is still the lights: the environment is not switched until it is asked.
    expect(env.kind).toBe(f.ctx.store.get().environment.kind);
    expect(env.kind).not.toBe('HDRI');
  });

  it('can save a Radiance HDR file instead, carrying the same light', async () => {
    const { f, out } = await run('HDR');
    expect(out.names[0]).toMatch(/\.hdr$/);
    expect(f.saved[0].name).toBe(out.names[0]);
    const img = getImage(f.ctx.store.get().environment.hdri!.id)!;
    expect(img.format).toBe('HDR');
    const px = decodeHdr(img.bytes);
    // The gradient: x / 4 in every channel, to RGBE's eight bits.
    expect(px.rgb[3 * 8]).toBeCloseTo(2, 1);
    expect(px.rgb[3 * 15]).toBeCloseTo(15 / 4, 1);
  });

  it('does not replace an HDRI of the person’s own behind their back', async () => {
    const f = fakeCtx();
    const own = await loadHdri('mine.hdr', encodeHdr({ width: 2, height: 1, rgb: new Float32Array([1, 1, 1, 2, 2, 2]) }));
    f.ctx.store.dispatch({ type: 'env/set', patch: { kind: 'HDRI', hdri: own } });
    f.ctx.store.dispatch({ type: 'render/enqueueBake', at: 1, bake: planBake(f.ctx.store.get(), { width: 1024, format: 'EXR' }) });
    await runJob(f.ctx, f.ctx.store.get().render.queue[0], new AbortController().signal, () => 5);
    expect(f.ctx.store.get().environment.hdri?.id).toBe(own.id);
    expect(f.ctx.store.get().environment.bakedFrom).toBeUndefined();
    const baked = f.ctx.ui.get().bakedEnvironment!;
    expect(baked.ref.id).not.toBe(own.id);
    // Using it is the explicit step, and one undo step takes it back.
    expect(cmd.useBakedEnvironment(f.ctx)).toBe(true);
    expect(f.ctx.store.get().environment.hdri?.id).toBe(baked.ref.id);
    expect(f.ctx.store.get().environment.bakedFrom).toEqual(baked.from);
    f.ctx.store.undo();
    expect(f.ctx.store.get().environment.hdri?.id).toBe(own.id);
  });

  it('writes nothing when it is stopped', async () => {
    const f = fakeCtx(exampleState(), { partial: true });
    f.ctx.store.dispatch({ type: 'render/enqueueBake', at: 1, bake: planBake(f.ctx.store.get(), { width: 1024, format: 'EXR' }) });
    await expect(runJob(f.ctx, f.ctx.store.get().render.queue[0], new AbortController().signal, () => 1)).rejects.toMatchObject({ name: 'AbortError' });
    expect(f.saved).toEqual([]);
    expect(f.ctx.ui.get().bakedEnvironment).toBeNull();
    expect(f.ctx.store.get().environment.hdri).toBeNull();
  });
});

describe('using the baked environment in place of the lights', () => {
  it('sets the HDRI as it comes, switches the lights off and is one undo step', async () => {
    const f = fakeCtx();
    f.ctx.store.dispatch({ type: 'render/enqueueBake', at: 1, bake: planBake(f.ctx.store.get(), { width: 1024, format: 'EXR' }) });
    await runJob(f.ctx, f.ctx.store.get().render.queue[0], new AbortController().signal, () => 9);
    const before = f.ctx.store.get();
    expect(before.studio.lights.some((l) => l.enabled)).toBe(true);
    expect(cmd.useBakedEnvironment(f.ctx)).toBe(true);
    const after = f.ctx.store.get();
    expect(after.environment).toMatchObject({ kind: 'HDRI', rotationDeg: 0, strength: 1 });
    expect(after.environment.hdri?.id).toBe(before.environment.hdri?.id);
    expect(after.studio.lights.some((l) => l.enabled)).toBe(false);
    f.ctx.store.undo();
    const undone = f.ctx.store.get();
    expect(undone.environment.kind).toBe(before.environment.kind);
    expect(undone.studio.lights.some((l) => l.enabled)).toBe(true);
  });

  it('hides the cards and backdrop the panorama holds, keeps the floor, and one undo brings it all back', async () => {
    // A set with decoration: cards, a backdrop and a floor.
    let set = exampleState();
    for (const key of ['RAKING_TEXTURE', 'MIRROR_FLOOR', 'REMBRANDT']) {
      const next = reduce(exampleState(), { type: 'studio/setSetup', key });
      const kinds = Object.values(next.scene.nodes).filter((n) => n.setPiece).map((n) => n.setPiece!.kind);
      if (kinds.includes('FLOOR') && kinds.some((k) => k !== 'FLOOR')) {
        set = next;
        break;
      }
      if (kinds.some((k) => k !== 'FLOOR')) set = next;
    }
    const pieces = Object.values(set.scene.nodes).filter((n) => n.setPiece && n.kind === 'PART');
    const others = pieces.filter((n) => n.setPiece!.kind !== 'FLOOR');
    expect(others.length).toBeGreaterThan(0);
    const f = fakeCtx(set);
    f.ctx.store.dispatch({ type: 'render/enqueueBake', at: 1, bake: planBake(f.ctx.store.get(), { width: 1024, format: 'EXR' }) });
    await runJob(f.ctx, f.ctx.store.get().render.queue[0], new AbortController().signal, () => 9);
    const before = f.ctx.store.get();
    // The bake left the open project's set standing.
    for (const n of others) expect(before.scene.nodes[n.id].visible).toBe(true);
    expect(cmd.useBakedEnvironment(f.ctx)).toBe(true);
    const after = f.ctx.store.get();
    for (const n of others) expect(after.scene.nodes[n.id].visible).toBe(false);
    for (const n of pieces.filter((p) => p.setPiece!.kind === 'FLOOR')) expect(after.scene.nodes[n.id].visible).toBe(true);
    for (const id of productParts(after)) expect(after.scene.nodes[id].visible).toBe(true);
    expect(after.studio.lights.some((l) => l.enabled)).toBe(false);
    expect(after.environment.kind).toBe('HDRI');
    expect(f.ctx.ui.get().toasts.at(-1)?.text).toBe(t('bake.usedHidden', { n: others.length }));
    f.ctx.store.undo();
    const back = f.ctx.store.get();
    for (const n of others) expect(back.scene.nodes[n.id].visible).toBe(true);
    expect(back.studio.lights.some((l) => l.enabled)).toBe(true);
    expect(back.environment.kind).toBe(before.environment.kind);
  });

  it('does nothing without a baked environment', () => {
    const f = fakeCtx();
    expect(cmd.useBakedEnvironment(f.ctx)).toBe(false);
  });
});

describe('the HDR writer', () => {
  it('reads back as the light that went in, to RGBE’s precision', () => {
    const rgb = new Float32Array([0, 0, 0, 1, 1, 1, 0.18, 0.36, 0.09, 1000, 10, 0.5, 3.9999, 2, 1, 1e-40, 0, 0]);
    const back = decodeHdr(encodeHdr({ width: 3, height: 2, rgb }));
    expect([back.width, back.height]).toEqual([3, 2]);
    for (let i = 0; i < rgb.length; i++) {
      const largest = Math.max(rgb[i - (i % 3)], rgb[i - (i % 3) + 1], rgb[i - (i % 3) + 2]);
      // One step of the mantissa: a 256th of the pixel's largest channel.
      expect(Math.abs(back.rgb[i] - rgb[i])).toBeLessThanOrEqual(largest / 128 + 1e-30);
    }
    expect([...back.rgb.subarray(0, 3)]).toEqual([0, 0, 0]);
  });

  it('starts as a Radiance file with its size', () => {
    const bytes = encodeHdr({ width: 4, height: 2, rgb: new Float32Array(24) });
    const head = new TextDecoder().decode(bytes.subarray(0, 60));
    expect(head.startsWith('#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n\n-Y 2 +X 4\n')).toBe(true);
    expect(bytes.length).toBe(head.indexOf('+X 4\n') + 5 + 4 * 8);
  });
});

describe('the commands of the view', () => {
  it('turn the zones on in the Full view only, and the meter on and off', () => {
    const ui = createUiStore();
    const toasts = () => ui.get().toasts.length;
    const make = (kind: 'preview' | 'pathtracer') => ({ store: createStore(exampleState()), ui, services: { viewport: { kind } } as unknown as AppServices }) as Ctx;
    cmd.toggleFalseColour(make('preview'));
    expect(ui.get().falseColour).toBe(false);
    expect(toasts()).toBe(1);
    const full = make('pathtracer');
    cmd.toggleFalseColour(full);
    expect(ui.get().falseColour).toBe(true);
    cmd.toggleFalseColour(full);
    expect(ui.get().falseColour).toBe(false);
    cmd.toggleLightMeter(full);
    expect(ui.get().meterTool).toBe(true);
    cmd.toggleLightMeter(full);
    expect(ui.get().meterTool).toBe(false);
  });
});

describe('strings', () => {
  const keys = (Object.keys(STRINGS.en) as (keyof typeof STRINGS.en)[]).filter((k) => /^(zones|meter|bake)\./.test(k) || ['action.falseColour', 'action.lightMeter', 'viewport.zones', 'viewport.zonesAux', 'viewport.zonesFast', 'viewport.meter', 'viewport.meterAux', 'undo.envBake', 'undo.envBakeUse'].includes(k));

  it('has every new string in English and in Spanish, with the same placeholders', () => {
    expect(keys.length).toBeGreaterThanOrEqual(35);
    const ph = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
    for (const k of keys) {
      expect(STRINGS.en[k].trim(), `en ${k}`).not.toBe('');
      expect(STRINGS.es[k].trim(), `es ${k}`).not.toBe('');
      expect(ph(STRINGS.es[k]), k).toEqual(ph(STRINGS.en[k]));
    }
  });

  it('says in the legend what the values are', () => {
    expect(t('zones.note')).toMatch(/after the exposure, before the view transform/);
    setLang('es');
    expect(t('zones.note')).toMatch(/tras la exposición, antes de la transformación de vista/);
  });
});
