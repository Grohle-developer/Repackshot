// G15, the card converges faster on caustics and glass, without a graphics card: the Sobol points the camera paths draw (sobol.ts, the engine's
// sampler.rs ported: its direction numbers and layout pinned to the Rust source), where the shader reads them, and how many passes' photon maps the
// card holds at once. What it changes in the pictures: tools/gpu-check.mjs (the means, the blocks) and tools/g15-equal-time.mjs (the noise at equal time).

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { HEAD_BYTES, MAX_MAP_SLOTS, PHOTON_BYTES, PHOTON_THREADS, photonSlots, SOURCES_AT, towards } from '../src/render/gpu/caustics';
import { glassTables } from '../src/render/gpu/glass-tables';
import { WGSL_PLAIN as PLAIN } from '../src/render/gpu/wgsl';
import { JOE_KUO, LAYOUT, owenScramble, sobol, sobolMatrices, sobolTable, SOBOL_DIMENSIONS } from '../src/render/gpu/sobol';
import { geometryJob, hasCaustics, packGeometry, packScene, PERMUTATION_AT, SOBOL_AT } from '../src/render/gpu/scene';
import { WGSL, WGSL_PLAIN } from '../src/render/gpu/wgsl';
import { GPU_CASES } from './browser/gpu-scene';

const sampler = readFileSync('engine/crates/rt-core/src/sampler.rs', 'utf8');
const rustArray = (name: string): string => new RegExp(`const ${name}: [^=]+= \\[([\\s\\S]*?)\\];`).exec(sampler)![1].replace(/\/\/.*$/gm, '');

describe('the Sobol points of the camera paths (G15, sampler.rs)', () => {
  it('has the engine’s layout and direction numbers', () => {
    expect(SOBOL_DIMENSIONS).toBe(64);
    expect(LAYOUT).toEqual(rustArray('LAYOUT').split(',').map((x) => x.trim()).filter(Boolean).map(Number));
    const rows = [...rustArray('JOE_KUO').matchAll(/\((\d+), (\d+), \[([\d, ]+)\]\)/g)].map((m) => [Number(m[1]), Number(m[2]), m[3].split(',').map(Number).slice(0, Number(m[1]))]);
    expect(rows.length).toBe(63);
    expect(JOE_KUO.map(([s, a, m]) => [s, a, [...m]])).toEqual(rows);
    // The layout's logical dimensions: the camera, the lens, six a vertex.
    for (const [name, value] of [['DIM_CAMERA', 0], ['DIM_LENS', 2], ['DIM_FIRST_BOUNCE', 4], ['DIMS_PER_BOUNCE', 6], ['OFFSET_LIGHT_SELECT', 0], ['OFFSET_LIGHT', 1], ['OFFSET_BSDF', 3], ['OFFSET_ROULETTE', 5]] as const) {
      expect(new RegExp(`pub const ${name}: u32 = (\\d+);`).exec(sampler)![1]).toBe(String(value));
    }
    // The scramble's multipliers.
    for (const k of ['0x6c50_b47c', '0xb82f_1e52', '0xc7af_e638', '0x8d22_f6e6']) expect(sampler).toContain(k);
    for (const k of ['0x6c50b47cu', '0xb82f1e52u', '0xc7afe638u', '0x8d22f6e6u']) expect(WGSL).toContain(k);
  });

  it('gives the published points (Joe and Kuo, in Gray-code order), as the engine’s test does', () => {
    const expected = [
      [0, 0, 0],
      [0.5, 0.5, 0.5],
      [0.75, 0.25, 0.25],
      [0.25, 0.75, 0.75],
      [0.375, 0.375, 0.625],
      [0.875, 0.875, 0.125],
      [0.625, 0.125, 0.875],
      [0.125, 0.625, 0.375],
      [0.1875, 0.3125, 0.9375],
      [0.6875, 0.8125, 0.4375],
    ];
    expected.forEach((point, i) => point.forEach((want, dim) => expect(sobol(dim, i ^ (i >> 1)) / 2 ** 32).toBe(want)));
  });

  it('stratifies: every dimension a (0,1)-sequence, and the scramble keeps it', () => {
    for (let dim = 0; dim < SOBOL_DIMENSIONS; dim++) {
      for (const k of [4, 8]) {
        const n = 1 << k;
        const seen = new Set<number>();
        for (let i = 0; i < n; i++) seen.add(Math.floor((owenScramble(sobol(dim, i), 0x9e3779b9 * (dim + 1)) / 2 ** 32) * n));
        expect(seen.size).toBe(n);
      }
    }
  });

  it('puts the table where the shader reads it, each number as its two halves', () => {
    const m = sobolMatrices();
    const t = sobolTable();
    expect(t.length).toBe(64 * 64);
    for (const d of [0, 1, 4, 13, 63]) {
      for (const k of [0, 5, 31]) {
        const v = m[LAYOUT[d] * 32 + k];
        expect(((t[d * 64 + 2 * k] << 16) | t[d * 64 + 2 * k + 1]) >>> 0).toBe(v);
      }
    }
    const s = GPU_CASES.plastics();
    const g = packGeometry(geometryJob(s));
    const p = packScene(s, g, null);
    expect(SOBOL_AT).toBe(PERMUTATION_AT + 512);
    expect([...p.tables.subarray(SOBOL_AT, SOBOL_AT + t.length)]).toEqual([...t]);
    expect(WGSL).toContain(`let at = ${SOBOL_AT}u + dim * 64u;`);
  });

  it('draws the camera path’s numbers from them: the pixel, the lens, and each vertex its own six', () => {
    for (const code of [WGSL, WGSL_PLAIN]) {
      expect(code).toContain('pixel(sob(0u)), pixel(sob(1u))');
      expect(code).toContain('disk(sob2(2u))');
      expect(code).toContain('let us = sob(vd); let ls = lightSample(here, us, sob2(vd + 1u));');
      expect(code).toContain('l = scatter(s, wo, w, sob2(vd + 3u));');
      expect(code).toContain('if (sob(vd + 5u) >= q) { break; }');
      // A vertex moves the dimensions on, once: two vertices never share a number.
      expect(code.match(/vtx\+\+;/g)?.length).toBe(1);
      expect(code).toContain('fn vertexDim(v: u32) -> u32 { return 4u + 6u * min(v, 10u); }');
    }
  });
});

describe('the photon maps the card holds at once (G15)', () => {
  it('fills a dispatch with the photons of several passes', () => {
    expect(photonSlots(16384, 32768, 2 ** 30)).toBe(PHOTON_THREADS / 16384);
    expect(photonSlots(65536, 131072, 2 ** 30)).toBe(4);
    expect(photonSlots(4096, 8192, 2 ** 30)).toBe(MAX_MAP_SLOTS);
    expect(photonSlots(1 << 20, 1 << 21, 2 ** 30)).toBe(1);
  });

  it('holds no more than the room it has, nor more photons than an f32 index says, and at least one', () => {
    expect(photonSlots(16384, 32768, 3 * (16384 * PHOTON_BYTES + 32768 * HEAD_BYTES))).toBe(3);
    expect(photonSlots(16384, 32768, 0)).toBe(1);
    expect(photonSlots(4194304, 8388608, 2 ** 40)).toBe(1);
    expect(photonSlots(0, 0, 2 ** 30)).toBe(1);
    for (const n of [1000, 4096, 16384, 65536, 262144]) expect(photonSlots(n, 2 * n, 2 ** 40) * n).toBeLessThanOrEqual(2 ** 24);
  });

  it('gathers each sample in its own pass’s map', () => {
    expect(WGSL).toContain('fn slotOf(it: u32) -> u32 { return min(it - job.mapBase, max(job.maps, 1u) - 1u); }');
    expect(WGSL).toContain('let slot = slotOf(causIter);');
    expect(WGSL).toContain('let starts = startsAt(slot); let base = slot * u32(sc.caus.y);');
    expect(WGSL).toContain('let a = sums[sortedAt(base + i)];');
    // Photon i of slot k is photon i of pass mapBase + k, from its own stream: the one it had alone.
    expect(WGSL).toContain('rng = mix32(own ^ mix32(photonIter ^ mix32(job.seed ^ 0x0e5b0001u)));');
    expect(WGSL).toContain('let r = radiusOf(photonIter);');
    expect(WGSL).toContain('mapBase: u32, maps: u32');
  });
});

describe('the point lights and spots send photons (G15, caustics.rs Source::Sphere)', () => {
  const engine = readFileSync('engine/crates/rt-core/src/caustics.rs', 'utf8');
  const pack = (name: string) => {
    const s = GPU_CASES[name]();
    const p = packScene(s, packGeometry(geometryJob(s)), null, glassTables());
    const at = p.uniforms[17 * 4];
    return { s, p, at, source: (j: number) => [0, 1, 2, 3].map((k) => p.tables[at + SOURCES_AT + j * 4 + k]) };
  };

  it('takes a point light and a spot for sources, as the engine does, and caustics on for them', () => {
    expect(engine).toContain('Sphere(u32),');
    expect(engine).toContain('s.intensity.luminance() * towards(s.centre, None)');
    for (const name of ['causticSpot', 'causticPoint']) {
      const { s, p, at, source } = pack(name);
      expect(hasCaustics(s)).toBe(true);
      expect(p.features.CAUSTICS).toBe(true);
      expect(p.tables[at + 1]).toBe(1);
      // Kind 3, the light's place in the list (the first), the whole share.
      expect(source(0)).toEqual([3, 0, 1, 1]);
    }
  });

  it('weighs them by their intensity and the solid angle of the spheres seen from them, beside an area light', () => {
    const { s } = pack('causticSpot');
    const panel = GPU_CASES.causticBall().lights[0];
    const both = { ...s, lights: [panel, s.lights[0]] };
    const p = packScene(both, packGeometry(geometryJob(both)), null, glassTables());
    const at = p.uniforms[17 * 4];
    const spheres = [[p.tables[at + 12], p.tables[at + 13], p.tables[at + 14], p.tables[at + 15]] as [number, number, number, number]];
    const lum = (c: readonly number[]) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
    const spot = both.lights[1];
    const wSpot = lum(spot.color.map((v) => (v * spot.power) / (4 * Math.PI))) * towards(spheres, spot.position, null);
    const area = Math.abs(panel.sizeX * panel.sizeY);
    const z = (() => {
      const d = panel.direction;
      const n = Math.hypot(d[0], d[1], d[2]);
      return [d[0] / n, d[1] / n, d[2] / n];
    })();
    const wPanel = lum(panel.color.map((v) => (v * panel.power) / (Math.PI * area * 1e-6))) * area * 1e-6 * towards(spheres, panel.position, z);
    expect(p.tables[at + 1]).toBe(2);
    const kinds = [p.tables[at + SOURCES_AT], p.tables[at + SOURCES_AT + 4]];
    expect(kinds).toEqual([0, 3]);
    expect(p.tables[at + SOURCES_AT + 4 + 3]).toBeCloseTo(wSpot / (wSpot + wPanel), 4);
  });

  it('sends none from a light that is not glossy, has links, or a profile or a gobo (L8, L11)', () => {
    const dull = GPU_CASES.causticPoint();
    dull.lights[0].flags = 0;
    expect(hasCaustics(dull)).toBe(false);
    const shaped = GPU_CASES.causticSpot();
    shaped.lights[0].shape = { edge: 0, hot: 0.5, barnDeg: 0, barnSoft: 0, gridDeg: 0 };
    const p = packScene(shaped, packGeometry(geometryJob(shaped)), null, glassTables());
    expect(p.caustics).toBeNull();
  });

  it('masks a photon where it meets its first caster, and leaves the spheres’ light through casters to the map', () => {
    for (const code of [WGSL, PLAIN]) {
      expect(code).toContain('power *= spotMask(photonMask - 1u, hit); photonMask = 0u;');
      expect(code).toContain('photonMask = li + 1u;');
      expect(code).toContain('r.photon = r.glossy;');
      expect(code.match(/if \(noAreas && !\(LINKS && linkOfLight\(i\) != 0u\) && !\(SHAPES && shapeOf\(i\) != 0u\)\) \{ continue; \}/g)?.length).toBe(2);
      // The flux of a point (its intensity) and of a sphere (its radiance by its area and the cosine).
      expect(code).toContain('e.power = L(li, 6u).xyz * (1.0 / (sd.w * pl * count));');
      expect(code).toContain('e.power = L(li, 5u).xyz * (cs * area / (sd.w * pl * count));');
    }
    expect(engine).toContain('let area = 4.0 * fmath::PI * light.radius * light.radius * MM2_TO_M2;');
  });
});
