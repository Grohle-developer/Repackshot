// G13, the caustics on the GPU tracer, without a graphics card: what the card is told of a scene's photons (the parts that focus light, the spheres they are
// aimed at, the lights that send them and with what weight, the radius of each pass) is the engine's (rt-core caustics.rs), and the shader's constants are
// pinned to it. What it draws: tools/gpu-check.mjs (causticBall, causticTiny, causticOff, causticCylinder, causticMetal, causticDispersive, causticLiquid, causticMilk, causticWall, causticPane,
// causticCatcher, causticSoft) and tests/g1-gpu-browser.test.ts.

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { HEADER, MAX_SPHERES, RADII, RADIUS_ALPHA, SOURCES_AT, SPHERES_AT, causticSpheres, coneOneMinusCos, firstRadius, focusesLight, pixelFootprint, radiusTable, towards } from '../src/render/gpu/caustics';
import { geometryJob, gpuGaps, hasCaustics, packGeometry, packScene, SURFACE_VEC4, type GpuScene } from '../src/render/gpu/scene';
import { glassTables } from '../src/render/gpu/glass-tables';
import { WGSL } from '../src/render/gpu/wgsl';
import { GPU_CASES } from './browser/gpu-scene';

const engine = readFileSync('engine/crates/rt-core/src/caustics.rs', 'utf8');
const constant = (name: string): string => new RegExp(`const ${name}: [a-z0-9]+ = ([^;]+);`).exec(engine)![1].replace(/_/g, '');
const pack = (s: GpuScene) => {
  const g = packGeometry(geometryJob(s));
  return { ...g, ...packScene(s, g, null, glassTables()) };
};
/** The numbers of the photon pass in a packed scene. */
const block = (p: ReturnType<typeof pack>): { at: number; of: (k: number) => number } => {
  const at = p.uniforms[17 * 4];
  return { at, of: (k) => p.tables[at + k] };
};

describe('which parts focus light, and the spheres the photons are aimed at (G13)', () => {
  it('has the engine’s constants', () => {
    expect(MAX_SPHERES).toBe(Number(constant('MAX_SPHERES')));
    expect(RADIUS_ALPHA).toBe(Math.fround(2 / 3));
    expect(constant('RADIUS_ALPHA')).toBe('2.0 / 3.0');
    // The shader's: the roughest focusing glass, the cell hash, the agreement of the normals, the millimetres to metres.
    expect(constant('MAX_ROUGHNESS')).toBe('0.25');
    expect(constant('SAME_SIDE')).toBe('0.5');
    for (const prime of ['73_856_093', '19_349_663', '83_492_791']) expect(engine).toContain(prime);
    for (const prime of ['73856093u', '19349663u', '83492791u']) expect(WGSL).toContain(prime);
    expect(WGSL).toContain('dot(nrm, side) < 0.5');
    expect(WGSL).toContain('const C_MAX = 16u;');
    expect(WGSL).toContain('2.0 / (PI * rm * rm)');
    expect(WGSL).toContain('norm * (1.0 - d2)');
    // The facing weight of a one-sided light and the factor of the emitting parts.
    expect(engine).toContain('0.05 + n.dot');
    expect(WGSL).toContain('0.05 + max(dot(n, axis), 0.0)');
    expect(engine).toContain('min(10.0)');
    expect(WGSL).toContain('min(num / den, 10.0)');
    expect(engine).toContain('survive = throughput.clamp(0.05, 1.0)');
    expect(WGSL).toContain('clamp(throughput, 0.05, 1.0)');
    // The photon is stopped after the same number of events: depth - 1 casters, 64 cut-outs and 64 more.
    expect(engine).toContain('setup.max_bounces + MAX_PHOTON_CUTOUTS + 64');
    expect(constant('MAX_PHOTON_CUTOUTS')).toBe('64');
    expect(WGSL).toContain('maxBounces + 128u');
  });

  it('says what focuses light as the engine does: smooth glass and metal, brushed metal along its brush, never an emitter nor a medium', () => {
    const glass = { kind: 1, metallic: 0, roughness: 0, transmission: 1, anisotropy: 0 };
    expect(focusesLight(glass, false)).toBe(true);
    expect(focusesLight({ ...glass, roughness: 0.25 }, false)).toBe(true);
    expect(focusesLight({ ...glass, roughness: 0.26 }, false)).toBe(false);
    // A medium is a receiver: photons land on it and none enter it.
    expect(focusesLight(glass, true)).toBe(false);
    expect(focusesLight({ ...glass, kind: 2 }, false)).toBe(false);
    const metal = { kind: 0, metallic: 1, roughness: 0.3, transmission: 0, anisotropy: 0 };
    expect(focusesLight(metal, false)).toBe(false);
    // A brush makes it as sharp as r times the fourth root of (1 - 0.9 a) across: 0.3 * 0.9^0.25 ... at a = 1: 0.3 * 0.316 = 0.095.
    expect(focusesLight({ ...metal, anisotropy: 1 }, false)).toBe(true);
    // Half clear plastic is glass; opaque plastic is not.
    expect(focusesLight({ kind: 0, metallic: 0, roughness: 0.1, transmission: 0.5, anisotropy: 0 }, false)).toBe(true);
    expect(focusesLight({ kind: 0, metallic: 0, roughness: 0.1, transmission: 0.49, anisotropy: 0 }, false)).toBe(false);
  });

  it('aims at a tight sphere of each part, or at one of all of them past sixteen', () => {
    // A cube of side 2 about the origin: the box's centre, and the farthest vertex (sqrt 3), a hair wider.
    const cube = Float32Array.from([-1, -1, -1, 1, -1, -1, -1, 1, -1, 1, 1, -1, -1, -1, 1, 1, -1, 1, -1, 1, 1, 1, 1, 1]);
    const at = (x: number) => [1, 0, 0, x, 0, 1, 0, 0, 0, 0, 1, 0];
    const one = causticSpheres([{ positions: cube, transform: at(10) }])!;
    expect(one).toHaveLength(1);
    expect(one[0].slice(0, 3)).toEqual([10, 0, 0]);
    expect(one[0][3]).toBeCloseTo(Math.sqrt(3) * 1.0001 + 1e-3, 5);
    const many = causticSpheres(Array.from({ length: 17 }, (_, i) => ({ positions: cube, transform: at(10 * i) })))!;
    expect(many).toHaveLength(1);
    // The sphere of the union box: its centre and half its diagonal.
    expect(many[0][0]).toBe(80);
    expect(many[0][3]).toBeCloseTo(0.5 * Math.hypot(162, 2, 2), 4);
    expect(causticSpheres(Array.from({ length: 16 }, (_, i) => ({ positions: cube, transform: at(10 * i) })))).toHaveLength(16);
    expect(causticSpheres([])).toBeNull();
    expect(causticSpheres([{ positions: new Float32Array(0), transform: at(0) }])).toBeNull();
  });

  it('weighs a light by what it sends at the spheres', () => {
    const sphere: [number, number, number, number] = [0, 0, 0, 10];
    // Far: the solid angle of the cone, 2 pi (1 - cos); inside the sphere: pi, as the engine says.
    expect(towards([sphere], [0, 0, 100], null)).toBeCloseTo(2 * Math.PI * coneOneMinusCos(10, 100), 6);
    expect(towards([sphere], [0, 0, 5], null)).toBeCloseTo(Math.PI, 6);
    // A one-sided light faces them (1.05 at best) or turns its back (0.05).
    expect(towards([sphere], [0, 0, 100], [0, 0, -1]) / towards([sphere], [0, 0, 100], null)).toBeCloseTo(1.05, 6);
    expect(towards([sphere], [0, 0, 100], [0, 0, 1]) / towards([sphere], [0, 0, 100], null)).toBeCloseTo(0.05, 6);
    expect(coneOneMinusCos(1, 1000)).toBeCloseTo(0.5e-6, 9);
  });
});

describe('the radius of each pass (G13)', () => {
  it('is the first radius of the app’s own scene: its pixels across the target’s distance', () => {
    const s = GPU_CASES.causticBall();
    const c = s.camera;
    const distance = Math.hypot(c.target[0] - c.position[0], c.target[1] - c.position[1], c.target[2] - c.position[2]);
    const footprint = pixelFootprint(c, s.render.width, s.render.height);
    expect(footprint).toBeCloseTo((distance * c.sensorMm) / (c.focalMm * s.render.width), 8);
    expect(firstRadius(3, footprint)).toBeCloseTo(3 * footprint, 8);
    // A radius of 0 asks for the engine's 3 pixels; an orthographic camera's pixel is its width over the image's.
    expect(firstRadius(0, 2)).toBe(6);
    expect(pixelFootprint({ ...c, ortho: true, orthoWidth: 300 }, 240, 180)).toBe(1.25);
    expect(pixelFootprint({ ...c, projection: 1 }, 400, 200)).toBeCloseTo((distance * 360 * Math.PI) / 180 / 400, 3);
  });

  it('shrinks by (k + 2/3) / (k + 1) in area for each pass, in f32 as the engine adds it up', () => {
    const r = radiusTable(4);
    expect(r).toHaveLength(RADII);
    expect(r[0]).toBe(4);
    // r² of pass 1 is r₁² · (1 + 2/3) / 2; of pass 2 that times (2 + 2/3) / 3.
    expect(r[1] ** 2).toBeCloseTo(16 * (5 / 3 / 2), 4);
    expect(r[2] ** 2).toBeCloseTo(16 * (5 / 3 / 2) * (8 / 3 / 3), 4);
    // Falls as k^(-1/6): the shader goes on past the table by it.
    expect(r[RADII - 1] / r[RADII / 2 - 1]).toBeCloseTo(2 ** (-1 / 6), 3);
    expect(r.every((v, i) => i === 0 || (v < r[i - 1] && v > 0))).toBe(true);
    // The rule the engine's own `radius(i)` is: a loop over k = 1..=i of r² *= (k + α) / (k + 1).
    expect(engine).toContain('r2 *= (k as f32 + RADIUS_ALPHA) / (k as f32 + 1.0)');
  });
});

describe('the scene’s caustics, packed (G13)', () => {
  it('turns on with photons, a part that focuses light and a light that sends them, and not otherwise', () => {
    const on = GPU_CASES.causticBall();
    expect(hasCaustics(on)).toBe(true);
    expect(pack(on).features.CAUSTICS).toBe(true);
    expect(pack(on).caustics).toEqual({ photons: 16384, buckets: 32768 });
    // No photons: the picture of the path tracer alone, nothing of it on the card.
    const off = GPU_CASES.causticOff();
    expect(hasCaustics(off)).toBe(false);
    expect(pack(off).features.CAUSTICS).toBe(false);
    expect(pack(off).caustics).toBeNull();
    expect(block(pack(off)).at).toBe(0);
    // Nothing focuses light.
    const plain = GPU_CASES.plastics();
    plain.render.causticPhotons = 4096;
    expect(hasCaustics(plain)).toBe(false);
    // A light that sends no photons (a light that is not glossy). G15: a point light sends them.
    const dull = GPU_CASES.causticBall();
    dull.lights[0].flags = 0;
    expect(hasCaustics(dull)).toBe(false);
    dull.lights[0].flags = 1;
    dull.lights[0].kind = 3;
    expect(hasCaustics(dull)).toBe(true);
    dull.lights[0].flags = 0;
    expect(hasCaustics(dull)).toBe(false);
  });

  it('marks the parts that focus light in their records, and gives the shader its numbers', () => {
    const s = GPU_CASES.causticMetal();
    const p = pack(s);
    const caster = (k: number) => p.surfaces[(2 + k) * SURFACE_VEC4 * 4 + 99];
    // Chrome and gold are casters; the floor's records (0, 1) are not.
    expect([caster(0), caster(1)]).toEqual([1, 1]);
    expect(p.surfaces[99]).toBe(0);
    expect(p.surfaces[SURFACE_VEC4 * 4 + 99]).toBe(0);
    const b = block(p);
    expect(b.at).toBeGreaterThan(0);
    // Two spheres, one source (the small light); the scene's sphere; the depth less one.
    expect([b.of(0), b.of(1)]).toEqual([2, 1]);
    expect(b.of(5)).toBeGreaterThan(50);
    expect(b.of(6)).toBe(7);
    expect(b.of(7)).toBe(SOURCES_AT + 4);
    expect(b.of(8)).toBe(RADII);
    // The source: an area light, the first one, that holds the whole selection.
    expect([b.of(SOURCES_AT), b.of(SOURCES_AT + 1), b.of(SOURCES_AT + 2), b.of(SOURCES_AT + 3)]).toEqual([0, 0, 1, 1]);
    expect(b.of(SPHERES_AT + 3)).toBeGreaterThan(20);
    expect(HEADER).toBe(12);
    expect(p.tables.length).toBe(b.at + SOURCES_AT + 4 + RADII);
    // The radii of its table are the first radius and then its fall.
    const radii = p.tables.subarray(b.at + b.of(7), b.at + b.of(7) + 3);
    expect(radii[1] ** 2 / radii[0] ** 2).toBeCloseTo(5 / 6, 5);
    expect(p.uniforms.slice(17 * 4 + 1, 17 * 4 + 4)).toEqual(Float32Array.from([16384, 32768, 0]));
  });

  it('chooses its lights by the flux they send at the parts: area lights, suns, emitting parts', () => {
    const s = GPU_CASES.causticPane();
    const b = block(pack(s));
    // The small light and the emitting part (the box with its own light), by the cumulative share of each.
    expect(b.of(1)).toBe(2);
    const sources = [0, 1].map((j) => [0, 1, 2, 3].map((k) => b.of(SOURCES_AT + j * 4 + k)));
    expect(sources.map((q) => q[0])).toEqual([0, 2]);
    expect(sources[1][2]).toBe(1);
    expect(sources[0][2]).toBeGreaterThan(0);
    expect(sources[0][2]).toBeLessThan(1);
    expect(sources[0][3] + sources[1][3]).toBeCloseTo(1, 6);
    const sun = pack(GPU_CASES.causticDispersive());
    expect([0, 1, 2].map((k) => block(sun).of(SOURCES_AT + k))).toEqual([1, 0, 1]);
  });

  it('is the shader’s own for the scenes of its own kind, and the engine’s for the scenes with effects it has not been taught to cross', () => {
    for (const name of ['causticBall', 'causticTiny', 'causticOff', 'causticCylinder', 'causticMetal', 'causticDispersive', 'causticLiquid', 'causticMilk', 'causticWall', 'causticReceivers', 'causticPane', 'causticCatcher', 'causticSoft']) expect([name, gpuGaps(GPU_CASES[name]())]).toEqual([name, []]);
    const s = GPU_CASES.causticBall();
    s.effects = [{} as never];
    expect(gpuGaps(s)).toContain('CAUSTICS');
  });

  it('keeps the shader of every other scene the one it was: the feature is a constant, and the passes do nothing without it', () => {
    expect(WGSL).toContain('override CAUSTICS: bool = false;');
    expect(WGSL).toContain('fn photonClear(');
    expect(WGSL).toContain('fn photonTrace(');
    // G15: and the counting sort of the grids.
    expect(WGSL).toContain('fn photonScan(');
    expect(WGSL).toContain('fn photonSort(');
    expect(WGSL.match(/if \(!CAUSTICS\) \{ return; \}/g)).toHaveLength(4);
    // The camera path's split (CausticState): the state after a receiver, and after a caster once a receiver has been; light of photon lights is dropped in the last.
    expect(WGSL).toContain('nextState = select(1u, select(0u, 2u, cstate != 0u), caster);');
    expect(WGSL).toContain('let dropped = CAUSTICS && cstate == 2u;');
    expect(WGSL).toContain('!(dropNee && ls.photon)');
    // The photon lights' rule through a wall (E9b) from a medium's exit vertex.
    expect(WGSL).toContain('a.ok && !(CAUSTICS && a.walls && ls.photon)');
    // The shadow catcher adds its caustics relative to the open floor's light, as much as 64 times it.
    expect(WGSL).toContain('clamp(c, vec3f(0.0), vec3f(64.0))');
    expect(engine).toBeTruthy();
    expect(readFileSync('engine/crates/rt-core/src/integrator/mod.rs', 'utf8')).toContain('const CATCHER_MAX_CAUSTIC: f32 = 64.0;');
  });
});
