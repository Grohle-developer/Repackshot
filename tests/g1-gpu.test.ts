// G1, the GPU tracer, without a graphics card: its tables are the engine's, its BVH holds every triangle, and a scene with
// something it does not do is never taken for one it does. What it draws: tests/g1-gpu-browser.test.ts, tools/gpu-check.mjs.

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { RsbScene } from '../src/io/rsb';
import { buildBvh, inOrder, MAX_DEPTH } from '../src/render/gpu/bvh';
import { gpuGaps, ignoresBevel, LIGHT_VEC4, packGeometry, packScene as packRest, SURFACE_VEC4, type GpuGap, type GpuScene } from '../src/render/gpu/scene';
import * as tables from '../src/render/gpu/tables';
import { STACK, WGSL } from '../src/render/gpu/wgsl';
import { rustTable } from '../tools/gpu-tables.mjs';
import { GPU_CASES } from './browser/gpu-scene';

const packScene = (s: GpuScene) => {
  const g = packGeometry(s);
  return { ...g, ...packRest(s, g) };
};

describe('the tables', () => {
  it.each([
    ['ALBEDO', 'bsdf/energy_table.rs', 1024],
    ['ALBEDO_AVG', 'bsdf/energy_table.rs', 32],
    ['SCHLICK', 'bsdf/energy_table.rs', 1024],
    ['SCHLICK_AVG', 'bsdf/energy_table.rs', 32],
    ['BLACKMAN_HARRIS_INV_CDF', 'pixel_filter.rs', 256],
  ] as const)('%s is the engine’s', (name, file, length) => {
    const rust = rustTable(readFileSync(`engine/crates/rt-core/src/${file}`, 'utf8'), name) as number[];
    expect(rust).toHaveLength(length);
    expect(tables[name]).toEqual(rust);
  });
});

/** Walks the tree: each leaf's triangles once, inside the boxes of all its ancestors. Returns how deep it is. */
function check(data: Float32Array, count: number): number {
  const b = buildBvh(data, 24, count);
  const f = new Float32Array(b.nodes);
  const u = new Uint32Array(b.nodes);
  const seen = new Uint8Array(count);
  let deepest = 0;
  let nodes = 0;
  const stack = [{ at: 0, depth: 0, lo: [-Infinity, -Infinity, -Infinity], hi: [Infinity, Infinity, Infinity] }];
  while (stack.length > 0) {
    const s = stack.pop()!;
    nodes++;
    deepest = Math.max(deepest, s.depth);
    const lo = [0, 1, 2].map((a) => Math.max(s.lo[a], f[s.at * 8 + a]));
    const hi = [0, 1, 2].map((a) => Math.min(s.hi[a], f[s.at * 8 + 4 + a]));
    const n = u[s.at * 8 + 7];
    if (n === 0) {
      stack.push({ at: s.at + 1, depth: s.depth + 1, lo, hi }, { at: u[s.at * 8 + 3], depth: s.depth + 1, lo, hi });
      continue;
    }
    for (let k = u[s.at * 8 + 3]; k < u[s.at * 8 + 3] + n; k++) {
      const t = b.order[k];
      seen[t]++;
      for (let c = 0; c < 3; c++) for (let a = 0; a < 3; a++) if (data[t * 24 + c * 4 + a] < lo[a] || data[t * 24 + c * 4 + a] > hi[a]) throw new Error(`triangle ${t} is out of its box`);
    }
  }
  expect(seen.every((v) => v === 1)).toBe(true);
  expect(nodes * 32).toBe(b.nodes.byteLength);
  expect(deepest).toBe(b.depth);
  return deepest;
}

describe('the BVH', () => {
  const tris = (count: number, at: (i: number) => number[], size: number) => {
    const d = new Float32Array(count * 24);
    for (let i = 0; i < count; i++) for (let c = 0; c < 3; c++) for (let a = 0; a < 3; a++) d[i * 24 + c * 4 + a] = at(i)[a] + (c === a ? size : 0);
    return d;
  };
  it('holds every triangle of a scene once', () => {
    const p = packScene(GPU_CASES.example());
    expect(p.triangles).toBeGreaterThan(1000);
    expect(check(p.tris, p.triangles)).toBeLessThan(STACK);
  });
  it('puts the triangles in the order of its leaves', () => {
    const raw = tris(40, (i) => [(i * 37) % 40, 0, 0], 0.5);
    const b = buildBvh(raw, 24, 40);
    const out = inOrder(raw, 24, b);
    expect(Array.from(b.order, (_, k) => out[k * 24])).toEqual(Array.from(b.order, (t) => raw[t * 24]));
    expect(Array.from(b.order).sort((x, y) => x - y)).toEqual(Array.from({ length: 40 }, (_, i) => i));
  });
  it('holds triangles that are all in the same place, and one alone', () => {
    check(tris(500, () => [1, 2, 3], 1), 500);
    check(tris(1, () => [0, 0, 0], 1), 1);
  });
  it('is never deeper than the stack of the traversal', () => {
    expect(MAX_DEPTH).toBeLessThan(STACK);
    // Each one far smaller and nearer than the one before: every split takes a few off.
    const d = tris(400, (i) => [2 ** (60 - i / 3), 0, 0], 1e-9);
    expect(check(d, 400)).toBeLessThanOrEqual(MAX_DEPTH);
  });
});

describe('what is the GPU’s', () => {
  it('has no gap in the scenes it is compared on', () => {
    for (const [name, make] of Object.entries(GPU_CASES)) expect([name, gpuGaps(make())]).toEqual([name, []]);
  });

  const material = (patch: Partial<RsbScene['materials'][number]>) => (s: RsbScene) => void Object.assign(s.materials[0], patch);
  const cases: [GpuGap, string, (s: RsbScene) => void][] = [
    ['GLASS', 'a glass', material({ kind: 1, transmission: 1 })],
    ['GLASS', 'a clear plastic', material({ transmission: 0.3 })],
    ['CUTOUT', 'an opacity', material({ opacity: 0.5 })],
    ['EMISSIVE_MESH', 'an emitter', material({ kind: 2, emission: [1, 1, 1], emissionPower: 4 })],
    ['EMISSIVE_MESH', 'a glow on a surface', material({ emission: [1, 0, 0], emissionPower: 4 })],
    ['TEXTURES', 'an image', material({ textures: { slots: [{ image: 0 } as never], labels: [], emissionTint: [0, 0, 0] } })],
    ['TEXTURES', 'a label', material({ textures: { slots: [], labels: [{} as never], emissionTint: [0, 0, 0] } })],
    ['PROGRAMS', 'a node material', (s) => void (s.programs = [{ material: 0, bytes: new Uint8Array(4) }])],
    ['PATTERNS', 'a wood', (s) => void (s.patterns = [{} as never])],
    ['EFFECTS', 'a dust in the air', (s) => void (s.effects = [{} as never])],
    ['SECTION', 'a section', (s) => void (s.section = { normal: [0, 0, 1], distance: 0, cap: true })],
    ['WEATHER', 'a wet part', (s) => void (s.wetParts = [{} as never])],
    ['WEATHER', 'a wet floor', (s) => void (s.wetFloor = {} as never)],
    ['WEATHER', 'a drop falling', (s) => void (s.wetFalling = [{} as never])],
    ['NESTED', 'priorities', (s) => void (s.priorities = [0, 1])],
    ['CAUSTICS', 'caustics', (s) => void (s.render.causticPhotons = 1000)],
    ['LENS', 'a lens', (s) => void (s.camera.lens = {} as never)],
    ['LENS', 'a front glass', (s) => void (s.camera.glass = {} as never)],
    ['PANORAMA', 'a panorama', (s) => void (s.camera.projection = 1)],
    ['ENVIRONMENT', 'a sky', (s) => void (s.environment.kind = 2)],
    ['ENVIRONMENT', 'an HDRI', (s) => void (s.environment.kind = 3)],
    ['BACKPLATE', 'a backplate', (s) => void (s.environment.backgroundMode = 3)],
    ['IES', 'a photometric light', (s) => void (s.lights[0].kind = 5)],
    ['LIGHTS', 'too many lights', (s) => void (s.lights = Array.from({ length: 64 }, () => s.lights[0]))],
    ['INSTANCE_FLAGS', 'a part the camera does not see', (s) => void (s.instances![0].flags = 4)],
    ['EMPTY', 'nothing', (s) => void (s.instances = [])],
  ];
  it.each(cases)('%s: %s is the CPU’s', (gap, _what, change) => {
    const s = GPU_CASES.plastics();
    change(s);
    expect(gpuGaps(s)).toEqual([gap]);
  });

  it('does not mind a material no part has, nor a metal’s transmission', () => {
    const s = GPU_CASES.plastics();
    s.materials.push({ ...s.materials[0], kind: 1, transmission: 1 });
    expect(gpuGaps(s)).toEqual([]);
    Object.assign(s.materials[0], { metallic: 1, transmission: 1 });
    expect(gpuGaps(s)).toEqual([]);
  });

  it('knows the edges the CPU would round', () => {
    const s = GPU_CASES.plastics();
    expect(ignoresBevel(s)).toBe(false);
    s.materials[0].bevelMm = 0.5;
    expect(ignoresBevel(s)).toBe(true);
  });
});

describe('the buffers', () => {
  it('have whole records, finite numbers and the sizes the shader reads', () => {
    for (const make of Object.values(GPU_CASES)) {
      const s = make();
      const p = packScene(s);
      for (const b of [p.tris, p.surfaces, p.lights, p.tables, p.uniforms]) expect(b.every(Number.isFinite)).toBe(true);
      // The floor's and the catcher's records go first.
      expect(p.surfaces.length).toBe((2 + s.instances!.length) * SURFACE_VEC4 * 4);
      expect(p.lights.length).toBe(Math.max(1, s.lights.length) * LIGHT_VEC4 * 4);
      expect(p.tables.length).toBe(2048 + 256);
      expect(p.uniforms.length).toBe(9 * 4);
      for (let t = 0; t < p.triangles; t++) expect(p.tris[t * 24 + 3]).toBeGreaterThanOrEqual(2);
    }
    expect(WGSL).toContain(`i * ${LIGHT_VEC4}u`);
  });

  it('turn the normals of a mirrored part with it', () => {
    const s = GPU_CASES.plastics();
    s.instances = [{ ...s.instances![2], transform: [-1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0] }];
    const p = packScene(s);
    // A ball: every normal points away from its centre.
    const centre = [0, 1, 2].map((a) => {
      let [lo, hi] = [Infinity, -Infinity];
      for (let t = 0; t < p.triangles; t++) for (let c = 0; c < 3; c++) [lo, hi] = [Math.min(lo, p.tris[t * 24 + c * 4 + a]), Math.max(hi, p.tris[t * 24 + c * 4 + a])];
      return (lo + hi) / 2;
    });
    for (let t = 0; t < p.triangles; t++) {
      const out = [0, 1, 2].reduce((d, a) => d + (p.tris[t * 24 + a] - centre[a]) * p.tris[t * 24 + 12 + a], 0);
      expect(out).toBeGreaterThan(0);
    }
  });
});
