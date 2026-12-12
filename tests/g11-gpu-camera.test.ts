// G11, the camera left on the GPU tracer, without a graphics card: a panorama is the card's with no preparation; a lens or a front glass
// is the card's with the camera as the engine prepares it (rt-core `optics::gpu_camera_block`: the traced lens's focusing, stop and pupil
// bounds, the thin lens's pupil, the filters' tables, the pane's drops), which these tests read from the real rt.wasm and check against what the
// engine says of the same camera in its other answers (the lens information, the laid-out glass); and the shader's constants are the engine's.
// What it draws: tools/gpu-check.mjs (equirect, panoramaPart, fisheye, fisheyeFull, iris, squeeze, fringe, mask, traced*, filters*, drops*)
// and tests/g1-gpu-browser.test.ts.

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { LENS_FILTER_GRADES, LENS_FILTER_S, LENS_FILTER_STAR_S, LENS_FILTER_STREAK_S } from '../src/data/lens-filters';
import { cameraGpuRsb } from '../src/io/rsb';
import { cameraBlockCache, hasCameraGpuExport, readCameraBlock, wantsCameraBlock } from '../src/render/gpu/camera';
import { geometryJob, gpuGaps, packGeometry, packScene, type GpuScene } from '../src/render/gpu/scene';
import { glassTables } from '../src/render/gpu/glass-tables';
import { WGSL } from '../src/render/gpu/wgsl';
import { GPU_CASES, withCamera } from './browser/gpu-scene';
import { loadRt, RT_WASM } from './wasm-engine';

const pack = (s: GpuScene) => packScene(s, packGeometry(geometryJob(s)), null, glassTables());
const rs = (name: string) => readFileSync(`engine/crates/rt-core/src/${name}`, 'utf8');
/** `pub const NAME: [f32; 3] = [a, b, c];` of a Rust source. */
const triple = (source: string, name: string): number[] => {
  const m = new RegExp(`const ${name}: \\[f32; 3\\] = \\[([^\\]]+)\\]`).exec(source);
  if (!m) throw new Error(`no constant ${name}`);
  return m[1].split(',').map((v) => Number(v.trim().replace(/_/g, '')));
};
const number = (source: string, name: string): number => {
  const m = new RegExp(`const ${name}: [a-z0-9]+ = ([0-9_.e-]+);`).exec(source);
  if (!m) throw new Error(`no constant ${name}`);
  return Number(m[1].replace(/_/g, ''));
};
/** Part of the shader's text, `const NAME = value;`. */
const shader = (name: string): string => new RegExp(`const ${name} = ([^;]+);`).exec(WGSL)![1];

const camera = (patch: Partial<GpuScene['camera']> = {}): GpuScene => {
  const s = GPU_CASES.plastics();
  return { ...s, camera: { ...s.camera, ...patch } };
};

describe('what of the camera is the card’s (G11)', () => {
  it('has no gap in a panorama, with or without a lens or a glass in the file (a panorama has neither)', () => {
    for (const projection of [1, 2]) {
      expect(gpuGaps(camera({ projection }))).toEqual([]);
      expect(gpuGaps(camera({ projection, lens: {} as never, glass: {} as never }))).toEqual([]);
    }
  });

  it('reads a projection it does not know as the standard camera, as the engine does', () => {
    expect(gpuGaps(camera({ projection: 3, lens: {} as never }))).toEqual(['LENS']);
    expect(pack(camera({ projection: 3 })).features.PANORAMA).toBe(false);
    expect(wantsCameraBlock({ ortho: false, projection: 3, lens: {} })).toBe(true);
  });

  it('wants the engine’s preparation for a lens (not under an orthographic camera) and for a glass (also under one)', () => {
    expect(wantsCameraBlock({ ortho: false, lens: {} })).toBe(true);
    expect(wantsCameraBlock({ ortho: true, lens: {} })).toBe(false);
    expect(wantsCameraBlock({ ortho: true, glass: {} })).toBe(true);
    expect(wantsCameraBlock({ ortho: false, projection: 2, glass: {} })).toBe(false);
    expect(wantsCameraBlock({ ortho: false })).toBe(false);
    expect(gpuGaps(camera({ ortho: true, lens: {} as never }))).toEqual([]);
    expect(gpuGaps(camera({ ortho: true, glass: {} as never }))).toEqual(['LENS']);
  });

  it('keeps `LENS` for exactly one case: a lens or a glass the engine has not prepared', () => {
    expect(gpuGaps(camera({ lens: {} as never }))).toEqual(['LENS']);
    expect(gpuGaps(camera({ glass: {} as never }))).toEqual(['LENS']);
    expect(gpuGaps(camera({ lens: {} as never, glass: {} as never, gpu: new Float32Array(0) }))).toEqual([]);
  });

  it('puts a panorama in the uniforms as the engine’s camera cone has it, whatever else the camera says', () => {
    const p = pack(camera({ projection: 2, fovXDeg: 200, ortho: true, fstop: 2, focusDist: 500 }));
    const u = p.uniforms;
    const view = [u[56], u[57], u[58], u[59]];
    expect(view[0]).toBe(2);
    expect(view[1]).toBeCloseTo((200 * Math.PI) / 180, 5);
    expect(view[2]).toBeCloseTo(Math.PI, 5);
    expect(view[3]).toBe(0);
    expect(u[3], 'no aperture').toBe(0);
    expect(u[7], 'not orthographic').toBe(0);
    // CameraCone: a pixel is the field of view over the width, as an angle, with a focal length of 1; the spread is a quarter of it.
    const width = GPU_CASES.plastics().render.width;
    expect(u[13 * 4 + 0]).toBeCloseTo(((200 * Math.PI) / 180) / width, 6);
    expect(u[13 * 4 + 1]).toBeCloseTo((0.25 * ((200 * Math.PI) / 180)) / width, 6);
    expect(u[13 * 4 + 2]).toBe(0);
    expect(p.features).toMatchObject({ PANORAMA: true, LENS: false, PANE: false });
  });

  it('keeps the camera’s block in the tables between the environment’s and the clear lobe’s, and says which parts it has', () => {
    const block = new Float32Array(40).map((_, i) => (i === 0 ? 1 : i === 1 ? 1 + 4 + 8 : 100 + i));
    const s = GPU_CASES.glass();
    const plain = pack(s);
    const p = pack({ ...s, camera: { ...s.camera, gpu: block } });
    expect(p.tables.length).toBe(plain.tables.length + block.length);
    const at = p.uniforms[59];
    expect(Array.from(p.tables.slice(at, at + block.length))).toEqual(Array.from(block));
    // The clear lobe's tables (the shader reads them from `grid.w`) are the last ones, after the block.
    expect(p.uniforms[10 * 4 + 3]).toBe(at + block.length);
    expect(Array.from(p.tables.slice(at + block.length))).toEqual(Array.from(plain.tables.slice(plain.uniforms[10 * 4 + 3])));
    expect(p.features).toMatchObject({ LENS: true, PANE: true, PANORAMA: false });
    expect(plain.features).toMatchObject({ LENS: false, PANE: false });
  });

  it('asks the engine for each camera once, and not at all without the export', () => {
    let reads = 0;
    const rt = { rt_scene_camera_gpu_len: () => 0, rt_scene_camera_gpu_copy: () => 0, rt_scene_load: () => 1, rt_scene_free: () => 0, rt_alloc: () => 8, rt_free: () => 0, memory: new WebAssembly.Memory({ initial: 1 }) };
    const ask = cameraBlockCache();
    const one = () => ask(rt, 'a', () => (reads++, new Uint8Array(4)));
    expect(one()).toEqual(new Float32Array(0));
    one();
    expect(reads).toBe(1);
    ask(rt, 'b', () => (reads++, new Uint8Array(4)));
    expect(reads).toBe(2);
    expect(ask({}, 'c', () => new Uint8Array(0))).toBeUndefined();
    expect(ask(null, 'c', () => new Uint8Array(0))).toBeUndefined();
  });
});

describe('the shader’s constants are the engine’s (G11)', () => {
  const optics = rs('optics/mod.rs');
  const filters = rs('optics/filters.rs');
  const glass = rs('optics/glass.rs');
  it('the chromatic aberration by bands and the swirl', () => {
    const numbers = (name: string) => (shader(name).match(/-?\d+\.\d+/g) ?? []).map(Number);
    expect(numbers('CA_SCALE')).toEqual(triple(optics, 'CA_SCALE'));
    expect(numbers('CA_SHIFT')).toEqual(triple(optics, 'CA_SHIFT'));
    expect(Number(shader('SWIRL_COMPRESS'))).toBe(number(optics, 'SWIRL_COMPRESS'));
    expect(Number(shader('SWIRL_STRETCH'))).toBe(number(optics, 'SWIRL_STRETCH'));
    expect(Number(shader('SWIRL_TURN'))).toBe(number(optics, 'SWIRL_TURN'));
  });

  it('the filters’ line width and sparkle width (degrees), the sparkles of a cloud, the grades', () => {
    expect(WGSL).toContain(`${number(filters, 'LINE_WIDTH_DEG')} * DEG`);
    expect(WGSL).toContain(`${number(filters, 'GLIMMER_SIGMA_DEG')} * DEG`);
    expect(number(filters, 'GLIMMER_SPARKLES')).toBe(4096);
    expect(WGSL).toContain('blk(spark + 8192u + 4095u)');
    expect(number(filters, 'TABLE')).toBe(256);
    expect(WGSL).toContain('let f = u * 255.0');
    expect(WGSL).toContain('min(u32(f), 254u)');
  });

  it('the front glass: bounces in a drop, drops crossed one after the other', () => {
    expect(number(glass, 'MAX_BOUNCES')).toBe(8);
    expect(WGSL).toContain('bounce <= 8u');
    expect(number(glass, 'MAX_DROPS_CROSSED')).toBe(4);
    expect(WGSL).toContain('crossed < 4u');
  });

  it('the traced lens: the iris’s outer limit, the Newton steps of an asphere, the bins and the grid of a tilt', () => {
    const traced = rs('optics/traced.rs');
    expect(number(traced, 'IRIS_OUTER2')).toBe(1.0002);
    expect(WGSL).toContain('r2 > 1.0002');
    expect(number(traced, 'ASPHERE_STEPS')).toBe(8);
    expect(WGSL).toContain('s < 8u; s++');
    expect(number(traced, 'PUPIL_BINS')).toBe(32);
    expect(WGSL).toContain('min(b0 + 1u, 31u)');
    expect(number(rs('optics/traced/tilt.rs'), 'TILT_GRID')).toBe(9);
    expect(WGSL).toContain('clamp((x + reach) / step, 0.0, 8.0)');
  });

  it('the lattice of the pupil’s points is two generators of 32 bits that are odd, the golden ratio’s and its square root’s companions', () => {
    for (const [g, v] of [[3242174889, 0.7548776662466927], [2447445415, 0.5698402909980532]] as const) {
      expect(g % 2).toBe(1);
      expect(Math.abs(g / 2 ** 32 - v)).toBeLessThan(1e-9);
      expect(WGSL).toContain(`${g}u`);
    }
  });
});

const engine = RT_WASM ? await loadRt() : null;
describe.skipIf(!engine)('the camera as the engine prepares it for the card (G11)', () => {
  const rt = engine as unknown as Parameters<typeof readCameraBlock>[0];
  const block = (name: string): Float32Array => {
    const s = withCamera(GPU_CASES[name](), rt) as GpuScene;
    expect(s.camera.gpu, name).toBeDefined();
    return s.camera.gpu!;
  };
  const asked = (s: GpuScene): Float32Array => readCameraBlock(rt, cameraGpuRsb(s as never))!;

  it('has the export (a module without it leaves a lens and a glass to the CPU)', () => {
    expect(hasCameraGpuExport(rt)).toBe(true);
  });

  it('is empty for a camera with nothing of it, a panorama with a lens in its file, and an orthographic one with a lens', () => {
    expect(asked(GPU_CASES.plastics())).toHaveLength(0);
    const s = GPU_CASES.iris();
    for (const camera of [{ ...s.camera, projection: 1 }, { ...s.camera, ortho: true }]) expect(asked({ ...s, camera })).toHaveLength(0);
    expect(asked(GPU_CASES.equirect())).toHaveLength(0);
    // The glass is not on a panorama, and with nothing on the pane it is nothing to draw.
    const glass = GPU_CASES.drops().camera.glass;
    expect(asked({ ...s, camera: { ...s.camera, projection: 2, glass } })).toHaveLength(0);
    expect(asked({ ...s, camera: { ...s.camera, lens: null, glass: { ...(glass as object), dropCoverage: 0, dustCoverage: 0 } } } as never)).toHaveLength(0);
    // A glass under an orthographic camera is drawn.
    expect(asked({ ...s, camera: { ...s.camera, ortho: true, glass } }).length).toBeGreaterThan(100);
  });

  it('says its parts in a header whose positions are inside it, in order', () => {
    const cases: [string, number][] = [['iris', 1], ['squeeze', 1], ['traced', 1 + 2], ['filters', 1 + 4], ['filters3', 1 + 2 + 4], ['drops', 1 + 8], ['dropsTraced', 1 + 2 + 8]];
    for (const [name, bits] of cases) {
      const b = block(name);
      expect(b[0], name).toBe(1);
      expect(b[1], name).toBe(bits);
      // The thin lens's numbers come first with a lens, the traced lens (when it has one) after them, then the filters and the pane.
      const places = [b[2], b[3], b[4], b[5]].filter((v) => v > 0);
      expect(places.length, name).toBe([1, 2, 4, 8].filter((bit) => bits & bit).length);
      expect([...places].sort((x, y) => x - y), name).toEqual(places);
      for (const v of places) expect(v, name).toBeLessThan(b.length);
      expect(b[7], name).toBe(bits & 2 || name === 'fringe' ? 1 : 0);
    }
  });

  it('holds the traced lens the engine says it has: its surfaces, stop and sensor', () => {
    const b = block('traced');
    const t = b[3];
    const n = b[t];
    expect(n).toBeGreaterThanOrEqual(2);
    expect(b[t + 1]).toBeLessThan(n);
    const z = Array.from({ length: n }, (_, i) => b[t + 63 + 12 * i + 2]);
    expect(z[0]).toBe(0);
    expect(z.every((v, i) => i === 0 || v >= z[i - 1])).toBe(true);
    expect(b[t + 2], 'the stop is open').toBeGreaterThan(0);
    expect(b[t + 5], 'the sensor is behind the lens').toBeGreaterThan(z[n - 1]);
    // 32 bins of rectangles and their chief points follow the surfaces; some bin passes light.
    const bins = t + 63 + 12 * n;
    expect(Array.from({ length: 32 }, (_, i) => b[bins + 4 * i + 1] >= b[bins + 4 * i])).toContain(true);
    expect(b[t + 10], 'the normaliser').toBeGreaterThan(0);
    expect(b[t + 11] * 0.2126 + b[t + 12] * 0.7152 + b[t + 13] * 0.0722, 'the lens’s colour has luminance 1').toBeCloseTo(1, 4);
    expect(b[t + 20], 'no tilt').toBe(0);
  });

  it('holds a tilt’s grid of bounds and chief points after the surfaces, and the turn that unit-length axes make', () => {
    const b = block('tracedTilt');
    const t = b[3];
    const n = b[t];
    expect(b[t + 20]).toBe(1);
    const tilt = t + 63 + 12 * n + 160;
    expect(b.length, 'the tilt is the last part').toBe(tilt + 24 + 81 * 4 + 81 * 2);
    const axis = [b[tilt], b[tilt + 1], b[tilt + 2]];
    expect(Math.hypot(...axis)).toBeCloseTo(1, 5);
    expect(Math.hypot(b[tilt + 3], b[tilt + 4])).toBeCloseTo(1, 5);
    const normal = [b[tilt + 15], b[tilt + 16], b[tilt + 17]];
    expect(Math.hypot(...normal)).toBeCloseTo(1, 5);
    expect(b[tilt + 19], 'a grid step').toBeGreaterThan(0);
  });

  it('holds the thin lens’s pupil as the iris draws it: a disc, equal triangles, and a fan of arcs with its areas', () => {
    const at = (b: Float32Array) => b[2] + 12;
    const disc = block('squeeze');
    expect(disc[at(disc)], 'a round iris is a disc').toBe(0);
    const hex = block('fringe');
    expect(hex[at(hex)], 'five straight blades: equal triangles').toBe(1);
    expect(hex[at(hex) + 7]).toBe(5);
    expect(hex[at(hex) + 8], 'no areas').toBe(0);
    const arcs = block('iris');
    expect(arcs[at(arcs)], 'curved blades: a fan with its areas').toBe(2);
    expect(arcs[at(arcs) + 7], '6 blades of 24 points').toBe(6 * 24);
    expect(arcs[at(arcs) + 8]).toBe(6 * 24 + 1);
    const cdf = Array.from({ length: arcs[at(arcs) + 8] }, (_, i) => arcs[at(arcs) + 9 + 2 * 6 * 24 + i]);
    expect(cdf[0]).toBe(0);
    expect(cdf[cdf.length - 1]).toBe(1);
    expect(cdf.every((v, i) => i === 0 || v >= cdf[i - 1])).toBe(true);
    const picture = block('mask');
    expect(picture[at(picture)], 'a picture').toBe(3);
    expect(picture[at(picture) + 7]).toBe(64);
    expect(picture[at(picture) + 8]).toBe(64);
    const marginal = at(picture) + 11;
    expect(picture[marginal]).toBe(0);
    expect(picture[marginal + 64]).toBe(1);
    expect(picture.length).toBe(marginal + 65 + 64 * 65);
  });

  it('holds each filter’s scattered fraction, the engine’s grade table, and its tables to the end', () => {
    const b = block('filters');
    const list = b[4];
    expect(b[list]).toBe(2);
    const gold = b[list + 1];
    const star = b[list + 2];
    const s = (grade: number, table: readonly number[]) => table[LENS_FILTER_GRADES.indexOf(grade)];
    expect(b[gold + 1]).toBeCloseTo(s(1, LENS_FILTER_S), 6);
    expect(b[star + 1]).toBeCloseTo(s(1, LENS_FILTER_STAR_S), 6);
    expect(b[gold]).toBe(3);
    expect(b[star]).toBe(7);
    // The lines of a six-pointed star, the table of its line, its tail shares (a gold diffusion's halation), its end.
    expect(b[star + 3]).toBe(6);
    expect(b[star + 4]).toBe(1);
    expect(b[gold + 5]).toBe(1);
    expect(b[star + 5]).toBe(0);
    expect(star - gold).toBe(16 + 256 + 256 + 16);
    expect(b.length).toBe(star + 16 + 256 + 256 + 16);
    // Its radial table rises from 0 (an inverse CDF); the streak's and the glimmer's: the other two kinds.
    const radial = gold + 16;
    expect(b[radial]).toBe(0);
    expect(b[radial + 255]).toBeGreaterThan(b[radial + 128]);
    const more = block('filters2');
    const [glimmer, streak] = [more[more[4] + 1], more[more[4] + 2]];
    expect(more[glimmer]).toBe(4);
    expect(more[glimmer + 6], 'a cloud of sparkles').toBe(1);
    expect(more[streak + 1]).toBeCloseTo(s(1, LENS_FILTER_STREAK_S), 6);
    expect(more[streak + 3], 'a streak has two lines').toBe(2);
    // A glimmer ends with its 4096 centres and their cumulative shares, the last of which is 1.
    const nextAt = more[more[4] + 2];
    expect(nextAt - glimmer).toBe(16 + 256 + 16 + 8192 + 4096);
    expect(more[nextAt - 1]).toBeCloseTo(1, 4);
  });

  it('holds the pane the engine laid out, its grid of drops pointing at them', () => {
    for (const name of ['drops', 'dropsTraced', 'dropsLaid']) {
      const b = block(name);
      const pane = b[5];
      const drops = b[pane + 8];
      const motes = b[pane + 9];
      expect(drops + motes, name).toBeGreaterThan(0);
      // The grids' items are indices of the drops and the motes.
      const dgb = pane + 16 + 3 * drops + 3 * motes;
      const items = b[dgb + 5];
      const starts = dgb + 6;
      const cells = b[dgb + 3] * b[dgb + 4];
      expect(b[starts + cells], name).toBe(items);
      for (let i = 0; i < items; i++) expect(b[starts + cells + 1 + i], name).toBeLessThan(drops);
      expect(b[pane + 2] ** 2 + b[pane + 3] ** 2, 'sine and cosine of the contact angle').toBeCloseTo(1, 5);
      expect(b[pane], 'the pane stands in front of the lens').toBeGreaterThan(0);
    }
  });

  it('puts a given pane drop by drop as it is given', () => {
    const b = block('dropsLaid');
    const pane = b[5];
    expect([b[pane + 8], b[pane + 9]]).toEqual([60, 80]);
    expect(b[pane]).toBeCloseTo(30, 4);
    const given = GPU_CASES.dropsLaid().camera.glass as { layout: { drops: Float32Array } };
    expect([b[pane + 16], b[pane + 17], b[pane + 18]]).toEqual(Array.from(given.layout.drops.slice(0, 3)));
  });

  it('refuses a camera whose lens forms no image', () => {
    const s = GPU_CASES.traced();
    const lens = (s.camera as { lens: { prescription: { surfaces: { thickness: number }[] } } }).lens;
    const broken = { ...s, camera: { ...s.camera, lens: { ...lens, prescription: { ...lens.prescription, surfaces: lens.prescription.surfaces.slice(0, 1) } } } };
    expect(() => withCamera(broken as never, rt)).toThrow(/refuses/);
  });
});
