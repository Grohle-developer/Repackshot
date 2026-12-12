// G12, the effects left on the GPU tracer, without a graphics card: the section view, the rain, dust and snow, and the ambient effects' particles
// are the card's with what the engine prepares of them (rt-core `gpu_effects::gpu_effects_block`: the solids the cut caps, the weather's meshes,
// the evaluated particles), which these tests read from the real rt.wasm; the shader's constants are the engine's. What it draws:
// tools/gpu-check.mjs (sectionCut, sectionOpen, sectionStudio, motes, snowflakes, rain, dropShapes, mixed, unseen, specks, wetParts, dustParts,
// flight, wetFloor, wetCatcher) and tests/g1-gpu-browser.test.ts.

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { writeRsb } from '../src/io/rsb';
import { hasEffectsGpuExport, readEffectsBlock, wantsEffectsBlock } from '../src/render/gpu/effects';
import { packPart, packSection, sectionPlane, Words } from '../src/render/gpu/effects-pack';
import { expandEffects, geometryJob, gpuGaps, packGeometry, packScene, type GpuScene } from '../src/render/gpu/scene';
import { glassTables } from '../src/render/gpu/glass-tables';
import { WGSL } from '../src/render/gpu/wgsl';
import { GPU_CASES } from './browser/gpu-scene';
import { withEffectsBlock } from './browser/gpu-effects-scene';
import { loadRt, RT_WASM } from './wasm-engine';

const weather = readFileSync('engine/crates/rt-core/src/weather.rs', 'utf8');
const number = (name: string): number => Number(new RegExp(`const ${name}: f32 = ([0-9_.]+);`).exec(weather)![1].replace(/_/g, ''));
const shader = (name: string): string => new RegExp(`const ${name} = ([^;]+);`).exec(WGSL)![1];
const pack = (s: GpuScene) => {
  const x = expandEffects(s);
  const g = packGeometry(geometryJob(x));
  return { x, ...g, ...packScene(x, g, null, glassTables()) };
};
const withRt = RT_WASM ? it : it.skip;

describe('what of the effects is the card’s (G12)', () => {
  it('has the gaps without the engine’s block, and none with it', async () => {
    expect(gpuGaps(GPU_CASES.motes())).toEqual(['EFFECTS']);
    expect(gpuGaps(GPU_CASES.sectionCut())).toEqual(['SECTION']);
    expect(gpuGaps(GPU_CASES.flight())).toEqual(['WEATHER']);
    expect(gpuGaps(GPU_CASES.wetParts())).toEqual(['WEATHER']);
    // The cut that does not cap, the layers of weather without drops or grains and the floor's are the shader's own.
    expect(gpuGaps(GPU_CASES.sectionOpen())).toEqual([]);
    expect(gpuGaps(GPU_CASES.wetFloor())).toEqual([]);
    expect(gpuGaps(GPU_CASES.wetCatcher())).toEqual([]);
    expect(wantsEffectsBlock(GPU_CASES.sectionOpen())).toBe(false);
    expect(wantsEffectsBlock(GPU_CASES.motes())).toBe(true);
    if (!RT_WASM) return;
    const rt = await loadRt();
    expect(hasEffectsGpuExport(rt)).toBe(true);
    for (const name of ['motes', 'sectionCut', 'flight', 'wetParts', 'dustParts', 'rain', 'mixed']) {
      const s = GPU_CASES[name]();
      expect([name, gpuGaps(withEffectsBlock(s, rt, writeRsb(s)))]).toEqual([name, []]);
    }
  });

  it('packs the section’s plane as the engine normalises it, and the studio’s boxes after it', () => {
    expect(sectionPlane({ normal: [0, 0, 2], distance: 5 })).toEqual({ normal: [0, 0, 1], distance: 5 });
    expect(sectionPlane({ normal: [0, 0, 0], distance: 5 })).toBeNull();
    expect(sectionPlane({ normal: [1, 0, 0], distance: NaN })).toBeNull();
    const w = new Words();
    const at = packSection(w, { normal: [0, -1, 0], distance: 3 }, true, [{ box: [[0, 0, 0], [1, 2, 3]], exempt: -1 }, { box: [[-5, -5, -1], [5, 5, 0]], exempt: 7 }]);
    expect(at).toBe(0);
    // plane; (cap, studio boxes); the capped boxes' union with its flag; its far corner; the studio's box with its record.
    expect([...w.f.slice(0, 16)]).toEqual([0, -1, 0, 3, 1, 1, 0, 0, 0, 0, 0, 1, 1, 2, 3, 0]);
    expect([...w.f.slice(16, 24)]).toEqual([-5, -5, -1, 7, 5, 5, 0, 0]);
  });

  it('lays a part’s samples out with their words intact', () => {
    const w = new Words();
    const part = { instance: 0, resolution: [2, 1], values: Uint8Array.from({ length: (6 + 3) * 3 }, (_, i) => (i % 3 === 0 ? 255 : i % 3 === 1 ? 7 : 3)), porosity: 0.5 };
    expect(packPart(w, part)).toBe(0);
    expect([...w.f.slice(0, 4)]).toEqual([0.5, 2, 1, 2]);
    // The table: each triangle's resolution and where its grid starts; then a sample a word, its three bytes in the three low ones.
    expect([...w.u.slice(4, 8)]).toEqual([2, 0, 1, 6]);
    expect(w.u[8]).toBe(255 | (7 << 8) | (3 << 16));
    expect(packPart(new Words(), { ...part, values: new Uint8Array(27) })).toBe(-1);
  });

  it('keeps the shader’s constants the engine’s', () => {
    for (const [name, rust] of [['SNOW_STEP_MM', 'SNOW_STEP_MM'], ['SNOW_COVER_MM', 'SNOW_COVER_MM'], ['WET_COAT_ROUGHNESS', 'WET_COAT_ROUGHNESS'], ['WET_DARKEN', 'WET_DARKEN'], ['DUST_ROUGHNESS', 'DUST_ROUGHNESS'], ['SNOW_ALBEDO', 'SNOW_ALBEDO'], ['SNOW_ROUGHNESS', 'SNOW_ROUGHNESS'], ['WATER_F0', 'WATER_F0'], ['CATCHER_GREY', 'CATCHER_GREY']] as const) {
      expect([name, Number(shader(name))]).toEqual([name, number(rust)]);
    }
    expect(shader('DUST_ALBEDO')).toBe('vec3f(0.42, 0.39, 0.35)');
    expect(/MIN_PIXELS: f32 = 0.35/.test(readFileSync('engine/crates/rt-core/src/geometry/particles.rs', 'utf8'))).toBe(true);
    expect(Number(shader('MIN_PIXELS'))).toBe(0.35);
  });
});

describe('what the engine prepares (the real rt.wasm)', () => {
  withRt('gives the section’s capped solids, the weather’s meshes and the particles', async () => {
    const rt = await loadRt();
    const read = (name: string) => {
      const s = GPU_CASES[name]();
      return readEffectsBlock(rt as never, writeRsb(s), name)!;
    };
    const cut = read('sectionCut');
    expect(cut.section).toBe(true);
    // The box, the cylinder and the two balls are closed solids (outward), whatever the cut leaves of them.
    expect([...cut.caps]).toEqual([1, 1, 1, 1]);
    // A thin part is not capped; the studio's piece is not either.
    expect([...read('sectionStudio').caps]).toEqual([1, 1, 0, 1, 0]);
    const dust = read('motes');
    expect(dust.sets).toHaveLength(1);
    expect(dust.sets[0].count).toBe(4000);
    expect(dust.sets[0].forward).toBe(true);
    expect(dust.sets[0].forwardShare).toBe(0.5);
    expect(dust.sets[0].floats.every(Number.isFinite)).toBe(true);
    const wet = read('wetParts');
    expect(wet.meshes.map((m) => m.kind)).toEqual([0]);
    expect(wet.meshes[0].material).toMatchObject({ kind: 1, ior: Math.fround(1.333), transmission: 1 });
    expect(read('dustParts').meshes.map((m) => m.kind)).toEqual([1]);
    expect(read('flight').meshes[0].indices.length).toBeGreaterThan(0);
    // The sets' instances and records are laid among the scene's.
    const s = withEffectsBlock(GPU_CASES.rain(), rt, writeRsb(GPU_CASES.rain()));
    const p = pack(s);
    expect(p.features).toMatchObject({ EFFECTS: true, PASSABLE: true, GLASS: true });
    expect(p.x.instances!.length).toBe(GPU_CASES.rain().instances!.length + 1);
    // Each particle is a record in the BVH after the triangles of the parts, with its centre and radius in the normals and its marker.
    const plain = GPU_CASES.rain();
    const triangles = plain.instances!.reduce((n, i) => n + plain.meshes[i.mesh].indices.length / 3, 0);
    expect(p.triangles).toBe(triangles + 1200);
    let records = 0;
    for (let t = 0; t < p.triangles; t++) {
      if (p.tris[t * 24 + 15] !== -1) continue;
      records++;
      const r = p.tris[t * 24 + 19];
      const c = [12, 13, 14].map((k) => p.tris[t * 24 + k]);
      for (let a = 0; a < 3; a++) {
        expect(p.tris[t * 24 + a]).toBeLessThanOrEqual(c[a] - r + 1e-3);
        expect(p.tris[t * 24 + 4 + a]).toBeGreaterThanOrEqual(c[a] + r - 1e-3);
      }
    }
    expect(records).toBe(1200);
  });
});
