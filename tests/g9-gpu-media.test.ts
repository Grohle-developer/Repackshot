// G9, what is inside a solid, on the GPU tracer and without a graphics card: the coefficients of a scattering medium are the
// engine's (medium.rs `of`), the constants of the walk, of the nesting and of the exit walls are the engine's own, a scene
// that has neither a medium nor priorities is packed as before, and one that has either gets the records the shader reads.
// What it draws: tools/gpu-check.mjs (wax, milk, liquid, seen) and tests/g1-gpu-browser.test.ts.

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { glassTables } from '../src/render/gpu/glass-tables';
import { geometryJob, gpuGaps, isSolid, isWall, mediumOf, MEDIUM_VEC4, packGeometry, packScene, SURFACE_VEC4, type GpuScene } from '../src/render/gpu/scene';
import { WGSL } from '../src/render/gpu/wgsl';
import { GPU_CASES } from './browser/gpu-scene';

const pack = (s: GpuScene) => packScene(s, packGeometry(geometryJob(s)), null, glassTables());
type Material = ReturnType<(typeof GPU_CASES)[string]>['materials'][number];
const WAX: Material = { ...GPU_CASES.plastics().materials[0], kind: 1, transmission: 1, ior: 1.5, scatterMm: 4, scatterColor: [1, 0.5, 0], scatterG: 2, roughness: 0 };
const rs = (name: string) => readFileSync(`engine/crates/rt-core/src/${name}`, 'utf8');
/** The number a Rust constant (`const NAME: type = value;`) is. */
const constant = (source: string, name: string): number => {
  const m = new RegExp(`const ${name}: [a-z0-9]+ = ([0-9_.e-]+);`).exec(source);
  if (!m) throw new Error(`no constant ${name}`);
  return Number(m[1].replace(/_/g, ''));
};
/** The block of a material (wgsl.ts `matAt`): where it is, by the part that wears it. */
const blockOf = (p: ReturnType<typeof pack>, part: number): number => p.surfaces[(2 + part) * SURFACE_VEC4 * 4 + 47];
const vec4 = (p: ReturnType<typeof pack>, at: number): number[] => [...p.surfaces.subarray(at * 4, at * 4 + 4)];

describe('the medium inside a solid', () => {
  it('is its mean free path, its albedo and its absorption: medium.rs’s own test, number by number', () => {
    const s = mediumOf(WAX)!;
    expect(s.sigmaT).toEqual([0.25, 0.25, 0.25]);
    expect(s.sigmaS).toEqual([0.25, 0.125, 0]);
    expect(s.g).toBe(0.9);
    // The absorption adds to the extinction, per channel, and leaves the scattering as it was.
    const a = mediumOf({ ...WAX, baseColor: [1, 0.5, 0.25], absorptionMm: 10 })!;
    expect(a.sigmaT[1]).toBeCloseTo(0.25 + Math.abs(Math.log(0.5)) / 10, 6);
    expect(a.sigmaS).toEqual(s.sigmaS);
    // No medium without a mean free path, on thin walls, on metal, on opaque surfaces, in an emitter, where the index is the air's.
    for (const none of [{ scatterMm: 0 }, { flags: 2 }, { kind: 0, metallic: 1 }, { transmission: 0 }, { kind: 2 }, { ior: 1 }, { scatterMm: NaN }]) expect(mediumOf({ ...WAX, ...none }), JSON.stringify(none)).toBeNull();
    // A glass is a solid whatever its metallic number says.
    expect(isSolid({ ...WAX, kind: 1, metallic: 1 })).toBe(true);
    expect(mediumOf({ ...WAX, kind: 1, metallic: 1 })).not.toBeNull();
    expect(mediumOf({ ...WAX, scatterG: -3 })!.g).toBe(-0.9);
    expect(mediumOf({ ...WAX, scatterColor: [2, -1, 0.5] })!.sigmaS).toEqual([0.25, 0, 0.125]);
  });

  it('is not a gap any more, nor are priorities', () => {
    for (const name of ['wax', 'milk', 'liquid', 'wedge', 'seen']) expect([name, gpuGaps(GPU_CASES[name]())]).toEqual([name, []]);
    const s = GPU_CASES.plastics();
    Object.assign(s.materials[0], WAX);
    s.priorities = [0, 1];
    expect(gpuGaps(s)).toEqual([]);
  });

  it('is a wall for the exit vertices’ shadow rays only when it is smooth, wholly clear and has no medium, coat or cut-out (integrator/mod.rs `is_wall`)', () => {
    const glass: Material = { ...WAX, scatterMm: 0 };
    expect(isWall(glass)).toBe(true);
    for (const not of [{ scatterMm: 2 }, { roughness: 0.2 }, { coat: 0.1 }, { opacity: 0.9 }, { transmission: 0.9 }, { flags: 2 }]) expect(isWall({ ...glass, ...not }), JSON.stringify(not)).toBe(false);
    expect(isWall({ ...glass, roughness: 0.05 })).toBe(true);
    expect(isWall({ ...glass, kind: 0, metallic: 0 })).toBe(true);
    expect(isWall({ ...glass, kind: 0, metallic: 0.5 })).toBe(false);
  });
});

describe('the walk, the nesting and the walls of the shader are the engine’s', () => {
  const wgsl = (name: string) => new RegExp(`const ${name} = ([0-9.]+)u?;`).exec(WGSL)![1];
  it('take the same limits', () => {
    expect(Number(wgsl('MAX_EVENTS'))).toBe(constant(rs('sampler.rs'), 'MEDIUM_EVENTS'));
    expect(Number(wgsl('ROULETTE_AFTER'))).toBe(constant(rs('integrator/medium.rs'), 'ROULETTE_AFTER'));
    expect(Number(wgsl('MAX_FALSE_HITS'))).toBe(constant(rs('integrator/nested.rs'), 'MAX_FALSE_HITS'));
    expect(WGSL).toContain(`array<u32, ${constant(rs('integrator/nested.rs'), 'MAX_NESTED')}>`);
    expect(Number(wgsl('WALL_MIN_COS'))).toBeCloseTo(constant(rs('integrator/mod.rs'), 'WALL_MIN_COS'), 6);
    // The tolerance of an index-matched interface, and the wall's thickness, written where they are used.
    expect(WGSL).toContain(`< ${String(constant(rs('integrator/nested.rs'), 'MATCHED')).replace('0.0001', '1e-4')}`);
    expect(WGSL).toContain(`inside, ${constant(rs('integrator/mod.rs'), 'WALL_MAX_MM').toFixed(1)}, false)`);
    expect(constant(rs('integrator/mod.rs'), 'WALL_MAX_ROUGHNESS')).toBe(0.05);
    expect(rs('integrator/medium.rs')).toContain('pub const MAX_G: f32 = 0.9;');
  });
  it('are behind their own switch, which no scene without them pays for', () => {
    expect(WGSL).toContain('override MEDIA: bool = false;');
    expect(WGSL).toContain('override NESTED: bool = false;');
    for (const use of ['if (MEDIA && scat)', 'if (NESTED && rec > 0u)', 'if (NESTED && solid)']) expect(WGSL).toContain(use);
  });
});

describe('a scene packed with media and priorities', () => {
  it('has the records of its solids after the lights, and its materials’ blocks point at them', () => {
    const s = GPU_CASES.milk();
    const p = pack(s);
    expect(p.features).toMatchObject({ GLASS: true, MEDIA: true, NESTED: false });
    // The jar's wall (a glass) is a wall of the exit vertices' rays: code 2; the milk and the juice scatter: code 1.
    const parts = s.instances!.map((i) => i.materialId);
    expect(parts).toEqual([0, 1, 0, 2]);
    const wall = vec4(p, blockOf(p, 0) + 6);
    const milk = vec4(p, blockOf(p, 1) + 6);
    const juice = vec4(p, blockOf(p, 3) + 6);
    expect([wall[3], milk[3], juice[3]].every((at) => at > 0)).toBe(true);
    expect(vec4(p, wall[3] + 1)[3]).toBe(2);
    const m = mediumOf(s.materials[1])!;
    expect(vec4(p, milk[3])).toEqual([...m.sigmaT, m.g].map(Math.fround));
    expect(vec4(p, milk[3] + 1)).toEqual([...m.sigmaS, 1].map(Math.fround));
    expect(vec4(p, juice[3] + 1)[3]).toBe(1);
    // Two vec4 each, one record a solid, in a row.
    expect(MEDIUM_VEC4).toBe(2);
    expect(new Set([wall[3], milk[3], juice[3]]).size).toBe(3);
  });

  it('has the priority of each solid in its code, times four', () => {
    const s = GPU_CASES.liquid();
    const p = pack(s);
    expect(p.features).toMatchObject({ MEDIA: true, NESTED: true });
    const code = (part: number) => vec4(p, vec4(p, blockOf(p, part) + 6)[3] + 1)[3];
    // The glass of priority 2 (and a wall), the water of 1 (a wall too), the milk of 1 (a medium).
    expect([code(0), code(1), code(3)]).toEqual([2 * 4 + 2, 1 * 4 + 2, 1 * 4 + 1]);
  });

  it('gives a medium’s absorption to the walk: the plain absorption of its block is 0', () => {
    const s = GPU_CASES.plastics();
    s.materials[0] = { ...WAX, scatterMm: 5, absorptionMm: 20, baseColor: [0.9, 0.5, 0.2] };
    s.materials[1] = { ...s.materials[0], scatterMm: 0 };
    const p = pack(s);
    const sigma = (part: number) => vec4(p, blockOf(p, part) + 5).slice(0, 3);
    expect(sigma(0)).toEqual([0, 0, 0]);
    expect(sigma(1)[1]).toBeCloseTo(-Math.log(0.5) / 20, 6);
    // The medium has it, per channel.
    const t = vec4(p, vec4(p, blockOf(p, 0) + 6)[3]);
    expect(t[1]).toBeCloseTo(0.2 + -Math.log(0.5) / 20, 6);
  });

  it('is what it was without them: no record, no feature, a block that points at none', () => {
    for (const name of ['glass', 'glasses', 'plastics']) {
      const s = GPU_CASES[name]();
      const p = pack(s);
      expect([name, p.features.MEDIA, p.features.NESTED]).toEqual([name, false, false]);
      s.instances!.forEach((_, k) => {
        const block = blockOf(p, k);
        if (block > 0) expect(vec4(p, block + 6)[3]).toBe(0);
      });
    }
    // Priorities without a clear solid have nothing to nest.
    const s = GPU_CASES.plastics();
    s.priorities = [1, 2, 3, 4];
    expect(pack(s).features.NESTED).toBe(false);
    // And with one they do, whether or not it has a medium.
    s.materials[0] = { ...s.materials[0], kind: 1, transmission: 1, ior: 1.4 };
    expect(pack(s).features).toMatchObject({ NESTED: true, MEDIA: false, GLASS: true });
  });

  it('puts a solid of a material no part wears nowhere', () => {
    const s = GPU_CASES.plastics();
    s.materials.push({ ...WAX });
    expect(pack(s).features).toMatchObject({ MEDIA: false });
  });
});
