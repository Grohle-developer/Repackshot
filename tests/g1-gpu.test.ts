// G1, the GPU tracer, without a graphics card: its tables are the engine's, its BVH holds every triangle, and a scene with
// something it does not do is never taken for one it does. What it draws: tests/g1-gpu-browser.test.ts, tools/gpu-check.mjs.

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { RsbScene } from '../src/io/rsb';
import { buildBvh, inOrder, MAX_DEPTH } from '../src/render/gpu/bvh';
import { RADII, SOURCES_AT } from '../src/render/gpu/caustics';
import { envMap } from '../src/render/gpu/environment';
import { MOVE_VEC4 } from '../src/render/gpu/motion';
import { geometryJob, gpuGaps, instancesOf, movingOf, hasEnvMap, LIGHT_VEC4, packGeometry, packScene as packRest, SURFACE_VEC4, volumeBlock, type GpuGap, type GpuScene } from '../src/render/gpu/scene';
import * as tables from '../src/render/gpu/tables';
import { glassTables } from '../src/render/gpu/glass-tables';
import { STACK, WGSL } from '../src/render/gpu/wgsl';
import { rustTable } from '../tools/gpu-tables.mjs';
import { GPU_CASES, withCamera } from './browser/gpu-scene';
import { withEffectsBlock } from './browser/gpu-effects-scene';
import { writeRsb } from '../src/io/rsb';
import { PIN_FLOATS } from '../src/render/gpu/pins';
import { PORTAL_FLOATS } from '../src/render/gpu/portals';
import { loadRt, RT_WASM } from './wasm-engine';

const packScene = (s: GpuScene, withGlass = true) => {
  const g = packGeometry(geometryJob(s));
  const e = s.environment;
  // G4: the image of the scenes that have one: three colours, one of them strong.
  const map = hasEnvMap(s) ? envMap({ width: 4, height: 2, rgb: Float32Array.from({ length: 24 }, (_, i) => (i === 3 ? 50 : 0.5 + e.strength * (i % 3))) }) : undefined;
  return { ...g, ...packRest(s, g, map, withGlass ? glassTables() : undefined) };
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
  it('the clear lobe’s (G6) are the engine’s, entering and then leaving', () => {
    const source = readFileSync('engine/crates/rt-core/src/bsdf/energy_table.rs', 'utf8');
    const rust = ['CLEAR_IN', 'CLEAR_OUT'].flatMap((name) => rustTable(source, name) as number[]);
    expect(rust).toHaveLength(2 * 17 * 32 * 32);
    expect(Array.from(glassTables(), (v) => Math.round(v * 65535))).toEqual(rust);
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
  // G11: a lens or a front glass is the card's with the camera as the engine prepared it; without the engine's module it is `LENS`, as a module
  // without the export leaves it to the CPU (the checks below run only with rt.wasm, `npm run engine:build`).
  it('has no gap in the scenes it is compared on', async () => {
    const rt = RT_WASM ? await loadRt() : null;
    for (const [name, make] of Object.entries(GPU_CASES)) {
      const s = make();
      // What needs the engine's preparation (scene.ts `gpuGaps`): a lens unless the camera is orthographic or a panorama, a front glass
      // unless it is a panorama (an orthographic camera keeps its pane).
      const needs = (!!s.camera.lens && !s.camera.ortho && !s.camera.projection) || (!!s.camera.glass && !s.camera.projection);
      // G12: and what the engine prepares of the effects (the particles, the weather's meshes, the cut's caps); the weather's layers and the floor's are the shader's own.
      const fx: GpuGap[] = [];
      if (s.effects?.length) fx.push('EFFECTS');
      if ((s.section as { cap?: boolean } | undefined)?.cap) fx.push('SECTION');
      if (s.wetFalling?.length || s.wetParts?.some((p) => p.drops.length > 0 || p.motes)) fx.push('WEATHER');
      expect([name, gpuGaps(rt ? withEffectsBlock(withCamera(s, rt), rt, writeRsb(s)) : s)]).toEqual([name, rt ? [] : [...fx, ...(needs ? ['LENS'] : [])]]);
    }
  });

  const cases: [GpuGap, string, (s: RsbScene) => void][] = [
    ['PROGRAMS', 'what is not a material program', (s) => void (s.programs = [{ material: 0, bytes: new Uint8Array(4) }])],
    ['EFFECTS', 'a dust in the air', (s) => void (s.effects = [{} as never])],
    ['SECTION', 'a section', (s) => void (s.section = { normal: [0, 0, 1], distance: 0, cap: true })],
    ['WEATHER', 'a part with drops', (s) => void (s.wetParts = [{ drops: [{}] } as never])],
    ['WEATHER', 'a drop falling', (s) => void (s.wetFalling = [{} as never])],
    ['LENS', 'a lens the engine has not prepared', (s) => void (s.camera.lens = {} as never)],
    ['LENS', 'a front glass the engine has not prepared', (s) => void (s.camera.glass = {} as never)],
    ['ENVIRONMENT', 'an HDRI that is not a file', (s) => void ((s.bitmaps = [{ format: 2, width: 1, height: 1, data: new Uint8Array(12) }]), Object.assign(s.environment, { kind: 3, hdriMap: 0 }))],
    ['BACKPLATE', 'a background image no card has to take', (s) => void ((s.bitmaps = [{ format: 1, width: 8193, height: 1, data: new Uint8Array(8193 * 4) }]), Object.assign(s.environment, { backgroundMode: 3, backplateMap: 0 }))],
    ['IES', 'a photometric light', (s) => void (s.lights[0].kind = 5)],
    ['INSTANCE_FLAGS', 'a one-sided part', (s) => void (s.instances![0].flags = 1)],
    ['EMPTY', 'nothing', (s) => void (s.instances = [])],
  ];
  it.each(cases)('%s: %s is the CPU’s', (gap, _what, change) => {
    const s = GPU_CASES.plastics();
    change(s);
    expect(gpuGaps(s)).toEqual([gap]);
  });

  // G13: the card traces the photons itself; what it does not is the photons of a scene whose effects the engine prepares (they would have to cross the particles, the weather's drops and the cut).
  it('CAUSTICS: only where the photons would cross the particles, the weather’s drops or the section', () => {
    const s = GPU_CASES.causticBall();
    expect(gpuGaps(s)).toEqual([]);
    expect(packScene(s).features.CAUSTICS).toBe(true);
    const gaps = (change: (x: RsbScene) => void): GpuGap[] => {
      const x = GPU_CASES.causticBall();
      change(x);
      return gpuGaps(x).filter((g) => g === 'CAUSTICS');
    };
    expect(gaps((x) => void (x.effects = [{} as never]))).toEqual(['CAUSTICS']);
    expect(gaps((x) => void (x.section = { normal: [0, 0, 1], distance: 0, cap: false }))).toEqual(['CAUSTICS']);
    expect(gaps((x) => void (x.wetFalling = [{} as never]))).toEqual(['CAUSTICS']);
    expect(gaps((x) => void (x.wetParts = [{ drops: [{}] } as never]))).toEqual(['CAUSTICS']);
    // The weather's layers have no mesh: the photons meet nothing new.
    expect(gaps((x) => void (x.wetParts = [{ drops: [] } as never]))).toEqual([]);
    // Without photons, or without a part that focuses light, or without a light that sends them, there are none to trace.
    expect(gaps((x) => void ((x.render.causticPhotons = 0), (x.effects = [{} as never])))).toEqual([]);
    expect(gaps((x) => void ((x.materials[0].kind = 0), (x.materials[0].transmission = 0), (x.effects = [{} as never])))).toEqual([]);
    expect(gaps((x) => void ((x.lights[0].flags = 0), (x.effects = [{} as never])))).toEqual([]);
  });

  it('does not mind a material no part has, a metal’s transmission nor a medium where there is no inside', () => {
    const s = GPU_CASES.plastics();
    s.materials.push({ ...s.materials[0], kind: 1, transmission: 1, scatterMm: 2 });
    expect(gpuGaps(s)).toEqual([]);
    Object.assign(s.materials[0], { metallic: 1, transmission: 1, scatterMm: 2 });
    expect(gpuGaps(s)).toEqual([]);
    expect(packScene(s, false).features).toMatchObject({ GLASS: false, MEDIA: false, NESTED: false });
    Object.assign(s.materials[1], { kind: 1, flags: 2, transmission: 1, scatterMm: 2 });
    expect(gpuGaps(s)).toEqual([]);
  });

  it('says which side of a part is its outside: the winding’s, turned by a mirror and by a mesh wound inwards', () => {
    const s = GPU_CASES.glasses();
    const side = () => [0, 1, 2, 3].map((k) => packScene(s).surfaces[(2 + k) * SURFACE_VEC4 * 4 + 81]);
    // Mirrored, as it comes, wound inwards, as it comes.
    expect(side()).toEqual([-1, 1, -1, 1]);
    expect(() => packScene(s, false)).toThrow(/clear lobe/);
  });

  it('does not mind a glow the engine ignores, an HDRI that is not there (the dome) nor a background image that is not (the colour)', () => {
    const s = GPU_CASES.plastics();
    Object.assign(s.materials[0], { emission: [1, 0, 0], emissionPower: 4 });
    Object.assign(s.environment, { kind: 3, backgroundMode: 3 });
    expect(gpuGaps(s)).toEqual([]);
    const p = packScene(s);
    expect(p.features).toEqual({ ENV_MAP: false, PLATE: false, EMIT: false, TEXTURES: false, PASSABLE: false, GLASS: false, PROGRAMS: false, SEE_PROGRAMS: false, PATTERNS: false, WOVEN: false, FILM: false, MEDIA: false, NESTED: false, IES: false, LINKS: false, SHAPES: false, HIDDEN: false, PANORAMA: false, LENS: false, PANE: false, SECTION: false, WEATHER: false, FLOORWET: false, CATCHER: false, EFFECTS: false, CAUSTICS: false, MOTION: false, INSTANCED: false, VOLUMES: false, STRANDS: false, PINS: false, PORTALS: false, GLASS_LOBE: false, GLASS_BUDGET: false, GLASS_CLAMP: false, PASSES: false, SPLIT: false });
    expect(p.uniforms[6 * 4 + 3]).toBe(1);
    expect([...p.uniforms.slice(20, 23)]).toEqual([0.1, 0.3, 0.6].map(Math.fround));
  });
});

describe('the weights and links of the lights (L8)', () => {
  it('a light without them packs the bytes of before, and one with them has a block of its own after the profiles', () => {
    const plain = GPU_CASES.linkNone();
    const p0 = packScene(plain);
    expect(p0.features.LINKS).toBe(false);
    // Weights of 1 and no sets are no link: the same buffers, bit for bit.
    const ones = { ...plain, lights: plain.lights.map((l) => ({ ...l, link: { diffuse: 1, specular: 1 } })) };
    const p1 = packScene(ones);
    expect(p1.features.LINKS).toBe(false);
    expect([...p1.surfaces]).toEqual([...p0.surfaces]);
    // A link: its block follows the lights' records, and the light's record says where (the vec4 after its head).
    const scene = GPU_CASES.linkPart();
    const linked = packScene(scene);
    expect(linked.features.LINKS).toBe(true);
    const at = (2 + scene.instances!.length) * SURFACE_VEC4;
    const word = linked.surfaces[(at + 8) * 4 + 3];
    expect(word).toBeGreaterThan(0);
    const block = (word - 1) * 4;
    // Weights, the modes (lights: only these), the floor flags, then the two bitsets: the cylinder and the small ball (instances 1 and 3).
    expect([...linked.surfaces.slice(block, block + 4)]).toEqual([1, 1, 1, 0]);
    const litAt = linked.surfaces[block + 6];
    expect(linked.surfaces[litAt * 4]).toBe(1);
    expect(linked.surfaces[litAt * 4 + 4]).toBe(2 ** 1 + 2 ** 3);
    // The shadow link has its own mode.
    const shadow = packScene(GPU_CASES.linkShadow());
    const b2 = (shadow.surfaces[(at + 8) * 4 + 3] - 1) * 4;
    expect([...shadow.surfaces.slice(b2, b2 + 4)]).toEqual([1, 1, 0, 2]);
  });
});

describe('the profile and gobo of the lights (L11)', () => {
  it('a light without them packs the bytes of before, and one with them has a block of its own after the links', () => {
    const plain = packScene(GPU_CASES.linkNone());
    expect(plain.features.SHAPES).toBe(false);
    // A shape that changes nothing is no shape: the same buffers, bit for bit.
    const base = GPU_CASES.linkNone();
    const nothing = { ...base, lights: base.lights.map((l) => ({ ...l, shape: { edge: 0, hot: 0, barnDeg: 0, barnSoft: 0, gridDeg: 0 } })) };
    const same = packScene(nothing);
    expect(same.features.SHAPES).toBe(false);
    expect([...same.surfaces]).toEqual([...plain.surfaces]);
    // A panel with a profile: its record's vec4 7 says where its three vec4 are, after the lights' other blocks.
    const scene = GPU_CASES.profilePanel();
    const shaped = packScene(scene);
    expect(shaped.features.SHAPES).toBe(true);
    const lights = (2 + scene.instances!.length) * SURFACE_VEC4;
    const where = shaped.surfaces[(lights + 7) * 4];
    expect(where).toBeGreaterThanOrEqual(lights + 9 * scene.lights.length);
    const block = [...shaped.surfaces.slice(where * 4, where * 4 + 12)];
    // The feather, the hot centre, the barn doors' tangent and softness; the grid's tangent, no gobo, no window, no depth; the turn.
    expect(block.slice(0, 2).map((v) => Math.round(v * 100) / 100)).toEqual([0.35, 0.6]);
    expect(block[2]).toBeCloseTo(Math.tan((50 * Math.PI) / 180), 5);
    expect(block[3]).toBeCloseTo(0.4, 5);
    expect(block[4]).toBeCloseTo(Math.tan((75 * Math.PI) / 180), 5);
    expect(block[5]).toBe(0);
    // A spot's gobo: the block is in the .w of its vec4 7, the image is named from 1, and the window is 1 / tan(half the pattern).
    const spot = GPU_CASES.goboSpot();
    const packed = packScene(spot);
    const at = (2 + spot.instances!.length) * SURFACE_VEC4;
    const place = packed.surfaces[(at + 7) * 4 + 3];
    expect(place).toBeGreaterThan(0);
    const g = [...packed.surfaces.slice(place * 4, place * 4 + 12)];
    expect(g[5]).toBe(1);
    expect(g[6]).toBeCloseTo(1 / Math.tan((26 * Math.PI) / 180), 5);
    expect(g[7]).toBe(0);
    expect(g[8]).toBeCloseTo(Math.cos((20 * Math.PI) / 180), 5);
    expect(g[10]).toBeCloseTo(0.72, 5);
    // The spot's frame is laid where an IES light keeps its own: x and y before the axis.
    const x = packed.surfaces.slice((at + 2) * 4, (at + 2) * 4 + 3);
    const y = packed.surfaces.slice((at + 3) * 4, (at + 3) * 4 + 3);
    expect(Math.hypot(...x)).toBeCloseTo(1, 5);
    expect(Math.abs(x[0] * y[0] + x[1] * y[1] + x[2] * y[2])).toBeLessThan(1e-6);
  });

  it('a light with a shape sends no photons, and a flag is the part hidden to the camera', () => {
    const flagged = packScene(GPU_CASES.flagRim());
    expect(flagged.features.HIDDEN).toBe(true);
    expect(packScene(GPU_CASES.flagNone()).features.HIDDEN).toBe(false);
  });
});

describe('the environment image (G4)', () => {
  it('is picked by the luminance of its cells times sin θ, and its mean is the sphere’s', () => {
    const rgb = new Float32Array(3 * 1030 * 515).fill(0.25);
    const m = envMap({ width: 1030, height: 515, rgb })!;
    // rt-core's grid: whole factors, at most 512 × 256.
    expect([m.columns, m.rows]).toEqual([344, 172]);
    expect(m.mean).toBeCloseTo(0.25, 3);
    const cells = m.columns * m.rows;
    expect(m.table.length).toBe(2 * cells + m.rows);
    expect(m.table.subarray(0, cells).reduce((a, b) => a + b, 0) / cells).toBeCloseTo(1, 4);
    const [first, middle] = [m.table[0], m.table[86 * m.columns]];
    expect(first / middle).toBeCloseTo(Math.sin((0.5 * Math.PI) / 172) / Math.sin((86.5 * Math.PI) / 172), 4);
    expect(m.table[2 * cells - 1]).toBe(1);
    expect(m.table[2 * cells + m.rows - 1]).toBe(1);
  });
  it('is none when it is black', () => {
    expect(envMap({ width: 4, height: 2, rgb: new Float32Array(24) })).toBeNull();
    const s = GPU_CASES.hdri();
    const g = packGeometry(geometryJob(s));
    const p = packRest(s, g, null);
    expect(p.features.ENV_MAP).toBe(false);
    expect([...p.uniforms.slice(20, 24)]).toEqual([0, 0, 0, 0]);
  });
});

describe('the emitting parts (G4)', () => {
  it('are lights after the others, with their triangles after every record', () => {
    const s = GPU_CASES.emitters();
    s.lights = [GPU_CASES.plastics().lights[0]];
    const p = packScene(s);
    const n = p.uniforms[8 * 4];
    expect(n).toBe(3); // the soft box and the two that are sampled; the third emits and is not
    const start = (2 + s.instances!.length) * SURFACE_VEC4;
    const of = (i: number, k: number) => p.surfaces[(start + i * LIGHT_VEC4 + Math.floor(k / 4)) * 4 + (k % 4)];
    expect([0, 1, 2].map((i) => of(i, 0))).toEqual([0, 5, 5]);
    let at = start + n * LIGHT_VEC4;
    for (const i of [1, 2]) {
      expect(of(i, 28)).toBe(at);
      const count = of(i, 29);
      // The shares of the area grow to 1.
      let before = 0;
      for (let t = 0; t < count; t++) {
        expect(p.surfaces[(at + 3 * t) * 4 + 3]).toBeGreaterThan(before);
        before = p.surfaces[(at + 3 * t) * 4 + 3];
      }
      expect(before).toBe(1);
      at += 3 * count;
    }
    expect(p.surfaces.length).toBe(at * 4);
    const emitter = (k: number) => p.surfaces[(2 + k) * SURFACE_VEC4 * 4 + 79];
    expect([0, 1, 2, 3].map(emitter)).toEqual([1, -1, -2, 2]);
  });
});

/** N5: the vec4 of the poses of the parts that move (a header and ten vec4 each, after the records). */
const movingRecords = (s: GpuScene): number => movingOf(s).size * MOVE_VEC4;

describe('the buffers', () => {
  // One test per scene, each with its own time, and one expect per buffer rather than per record: S8's fur scenes have
  // hundreds of thousands of records, and an expect each made the one test run past its time on a loaded machine.
  for (const [name, make] of Object.entries(GPU_CASES)) {
    it(`have whole records, finite numbers and the sizes the shader reads: ${name}`, () => {
      const s = make();
      const p = packScene(s);
      for (const b of [p.tris, p.edges, p.surfaces, p.tables, p.uniforms]) expect(b.every(Number.isFinite)).toBe(true);
      // The floor's and the catcher's records go first; the lights after the instances'.
      if (!p.features.EMIT && !p.features.TEXTURES && !p.features.PASSABLE && !p.features.GLASS && !p.features.PROGRAMS && !p.features.PATTERNS && !p.features.IES && !p.features.LINKS && !p.features.SHAPES && !s.effects?.length && !p.features.SECTION && !p.features.WEATHER && !p.features.FLOORWET) expect([name, p.surfaces.length]).toEqual([name, ((2 + instancesOf(s).length) * SURFACE_VEC4 + s.lights.length * LIGHT_VEC4 + movingRecords(s)) * 4]);
      // G8: the noise's permutation, twice, after the engine's tables.
      // G13: and, after them, the photon pass's numbers: the header, the spheres, the sources and the radii of every pass.
      const caustics = p.features.CAUSTICS ? SOURCES_AT + 4 * p.tables[p.uniforms[17 * 4] + 1] + RADII : 0;
      expect(p.tables.length).toBe(2048 + 256 + 64 + 512 + 64 * 64 + (p.features.ENV_MAP ? 2 * 8 + 2 : 0) + (p.features.GLASS ? 2 * 17 * 1024 : 0) + caustics + volumeBlock(s).length + (p.features.PINS ? PIN_FLOATS * (s.environment.pins?.length ?? 0) : 0) + (p.features.PORTALS ? PORTAL_FLOATS * (s.portals?.length ?? 0) : 0));
      // (N5: six vec4 for the motion, S5's one for the volumes, S8's for the strands, W1's for the pins and G16's for the portals, at the end.)
      expect(p.uniforms.length).toBe(28 * 4);
      expect(p.uniforms[13 * 4 + 3]).toBe((2 + instancesOf(s).length) * SURFACE_VEC4);
      let short = -1;
      for (let t = 0; t < p.triangles && short < 0; t++) if (!(p.tris[t * 24 + 3] >= 2)) short = t;
      expect([name, short]).toEqual([name, -1]);
    });
  }
  it('reads the lights at their stride', () => {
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
