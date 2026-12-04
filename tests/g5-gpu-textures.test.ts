// G5, the images of the GPU tracer without a graphics card: the pyramids are the engine's (texture/image.rs), and what the
// shader reads of a material and of a mesh's own coordinates is where it looks for it. What they draw: `images`, `mipmaps`,
// `labels`, `cutouts` and `glowing` in tools/gpu-check.mjs, `labels` in tests/g1-gpu-browser.test.ts.

import { describe, expect, it } from 'vitest';
import { geometryJob, hasGlass, packGeometry, packScene, SURFACE_VEC4 } from '../src/render/gpu/scene';
import { changesEmission, IMAGE_HEADER, packImages, type GpuImage } from '../src/render/gpu/textures';
import { GPU_CASES } from './browser/gpu-scene';

const image = (width: number, height: number, channels: number, colorSpace: number, data: number[]): GpuImage => ({ width, height, channels, colorSpace, data: Uint8Array.from(data) });
/** The texels of a level, RGBA. */
function level(packed: Uint32Array, i: number, k: number): number[][] {
  const [w, h] = [packed[i * IMAGE_HEADER], packed[i * IMAGE_HEADER + 1]].map((v) => Math.max(1, v >> k));
  const at = packed[i * IMAGE_HEADER + 4 + k];
  return Array.from({ length: w * h }, (_, t) => [0, 8, 16, 24].map((b) => (packed[at + t] >>> b) & 255));
}

describe('the pyramids', () => {
  it('start with the image’s own bytes, grey as three and opaque without alpha', () => {
    const p = packImages([image(2, 1, 1, 1, [7, 200]), image(1, 2, 3, 0, [1, 2, 3, 4, 5, 6]), image(1, 1, 4, 0, [9, 8, 7, 6])]);
    expect([...p.subarray(0, 4)]).toEqual([2, 1, 2, 0]);
    expect([...p.subarray(IMAGE_HEADER, IMAGE_HEADER + 4)]).toEqual([1, 2, 2, 1]);
    expect(p[2 * IMAGE_HEADER + 2]).toBe(1);
    expect(level(p, 0, 0)).toEqual([[7, 7, 7, 255], [200, 200, 200, 255]]);
    expect(level(p, 1, 0)).toEqual([[1, 2, 3, 255], [4, 5, 6, 255]]);
    expect(level(p, 2, 0)).toEqual([[9, 8, 7, 6]]);
  });
  it('average the data as it is, and the colour in linear light (188 is half of white), the alpha straight', () => {
    const p = packImages([image(2, 2, 1, 1, [0, 255, 255, 0]), image(2, 2, 4, 0, [0, 0, 0, 0, 255, 255, 255, 255, 255, 0, 0, 255, 0, 0, 0, 0])]);
    expect(level(p, 0, 1)).toEqual([[128, 128, 128, 255]]);
    expect(level(p, 1, 1)).toEqual([[188, 137, 137, 128]]);
  });
  it('weigh the texels an odd side shares between two', () => {
    // 5 → 2: each takes two whole texels and half of the middle one.
    const p = packImages([image(5, 1, 1, 1, [0, 100, 200, 50, 10])]);
    expect(p[2]).toBe(3);
    expect(level(p, 0, 1).map((t) => t[0])).toEqual([80, 64]);
    expect(level(p, 0, 2).map((t) => t[0])).toEqual([72]);
  });
});

describe('the material blocks', () => {
  it('are there for the materials with images or an opacity only, after the lights', () => {
    const s = GPU_CASES.cutouts();
    const g = packGeometry(geometryJob(s));
    const p = packScene(s, g);
    expect(p.features).toMatchObject({ TEXTURES: true, PASSABLE: true });
    const record = (k: number, i: number) => p.surfaces[(2 + k) * SURFACE_VEC4 * 4 + i];
    // Three materials over four parts: every one lets light through, the third one's block is the last.
    expect([0, 1, 2, 3].map((k) => record(k, 43))).toEqual([1, 1, 1, 1]);
    expect(record(3, 47)).toBe(record(0, 47));
    expect(record(1, 47)).toBeGreaterThan(record(0, 47));
    expect(p.surfaces[record(0, 47) * 4 + 9]).toBeCloseTo(0.4, 6);
    const plain = GPU_CASES.plastics();
    const q = packScene(plain, packGeometry(geometryJob(plain)));
    expect(q.features).toMatchObject({ TEXTURES: false, PASSABLE: false });
    expect([0, 1, 2, 3].map((k) => q.surfaces[(2 + k) * SURFACE_VEC4 * 4 + 47])).toEqual([0, 0, 0, 0]);
  });
  it('know where a mesh’s own coordinates are: three corners a triangle, in the mesh’s order, both sets', () => {
    const s = GPU_CASES.images();
    const job = geometryJob(s);
    // Only the box is read by its own coordinates.
    expect(job.uvs).toEqual([true, false, false, false]);
    const g = packGeometry(job);
    const p = packScene(s, g);
    const at = p.surfaces[2 * SURFACE_VEC4 * 4 + 80];
    expect(at).toBe(g.uvsOf[0]);
    const m = s.meshes[0];
    for (const k of [0, 4, m.indices.length - 1]) {
      const v = m.indices[k];
      expect([...g.edges.subarray((at + k) * 4, (at + k) * 4 + 4)]).toEqual([m.uvs![v * 2], m.uvs![v * 2 + 1], m.uvs2![v * 2], m.uvs2![v * 2 + 1]].map(Math.fround));
    }
    expect(p.surfaces[3 * SURFACE_VEC4 * 4 + 80]).toBe(-1);
  });
  it('an emitter whose image changes what it emits is not sampled as a light', () => {
    const s = GPU_CASES.glowing();
    expect(changesEmission(s.materials[1].textures, s.images!)).toBe(true);
    const p = packScene(s, packGeometry(geometryJob(s)));
    expect(p.uniforms[8 * 4]).toBe(s.lights.length);
    expect(p.surfaces[3 * SURFACE_VEC4 * 4 + 79]).toBe(-1);
  });
  it('a clear metal whose image or label uncovers the glass under it has glass (G6)', () => {
    const s = GPU_CASES.images();
    expect(hasGlass(s)).toBe(false);
    Object.assign(s.materials[1], { metallic: 1, transmission: 1 });
    expect(hasGlass(s)).toBe(true);
    Object.assign(s.materials[1], { textures: undefined });
    expect(hasGlass(s)).toBe(false);
  });
});
