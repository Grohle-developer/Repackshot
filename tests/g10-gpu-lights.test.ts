// G10, the lights left on the GPU tracer, without a graphics card: an IES light is the engine's point light masked by its profile
// (the shader reads the profile the way ies.rs evaluates it), a scene of more than 64 entries chooses its lights by flux as the
// engine does (light.rs `MAX_LOCAL_LIGHTS`, `build_cdf`), and a part hidden to the camera is told apart from the rest in its
// record. What it draws: tools/gpu-check.mjs (ies, ies2, many, hidden) and tests/g1-gpu-browser.test.ts.

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { iesIntensityDir, iesProfileOf } from '../src/core/ies';
import type { RsbScene } from '../src/io/rsb';
import { glassTables } from '../src/render/gpu/glass-tables';
import { geometryJob, gpuGaps, LIGHT_VEC4, packGeometry, packScene, SURFACE_VEC4, type GpuScene } from '../src/render/gpu/scene';
import { WGSL } from '../src/render/gpu/wgsl';
import { GPU_CASES } from './browser/gpu-scene';

const pack = (s: GpuScene) => packScene(s, packGeometry(geometryJob(s)), null, glassTables());
const rs = (name: string) => readFileSync(`engine/crates/rt-core/src/${name}`, 'utf8');
const constant = (source: string, name: string): number => {
  const m = new RegExp(`(?:const|static) ${name}: [a-z0-9]+ = ([0-9_.e-]+);`).exec(source);
  if (!m) throw new Error(`no constant ${name}`);
  return Number(m[1].replace(/_/g, ''));
};
type Packed = ReturnType<typeof pack>;
const lightsAt = (p: Packed): number => p.uniforms[13 * 4 + 3];
/** Float `k` of light `i`'s record (wgsl.ts `L`). */
const of = (p: Packed, i: number, k: number): number => p.surfaces[(lightsAt(p) + i * LIGHT_VEC4) * 4 + k];
const suns = (n: number): RsbScene['lights'] => Array.from({ length: n }, (_, i) => ({ ...GPU_CASES.plastics().lights[0], kind: 2, direction: [0.3, 0.2, -1] as [number, number, number], angleDeg: 0.5, power: 1 + i }));

/** wgsl.ts `iesShape`, as written there, over the floats the packer lays down: the shader's answer for a direction in the light's frame. */
function shaderShape(p: Packed, at: number, local: readonly number[]): number {
  const f = (k: number): number => p.surfaces[at * 4 + k];
  const [nv, nh, symmetry, peak] = [f(0), f(1), f(2), f(3)];
  const cell = (start: number, n: number, x: number): number => {
    let lo = 0;
    let hi = n;
    while (lo < hi) {
      const m = Math.floor((lo + hi) / 2);
      if (f(start + m) <= x) lo = m + 1;
      else hi = m;
    }
    return Math.min(lo === 0 ? 0 : lo - 1, n - 2);
  };
  const fold = (phi: number): number => {
    const q = phi - 360 * Math.floor(phi / 360);
    if (symmetry === 2) return q > 180 ? 360 - q : q;
    if (symmetry === 1) {
      const a = q > 180 ? 360 - q : q;
      return a > 90 ? 180 - a : a;
    }
    if (symmetry === 3) {
      if (q >= 90 && q <= 270) return q;
      const a = 180 - q;
      return a < 0 ? a + 360 : a;
    }
    return q;
  };
  if (nv < 2) return 0;
  const gamma = (Math.atan2(Math.hypot(local[0], local[1]), local[2]) * 180) / Math.PI;
  if (!(gamma >= f(4) && gamma <= f(4 + nv - 1))) return 0;
  const i = cell(4, nv, gamma);
  const t = (gamma - f(4 + i)) / (f(5 + i) - f(4 + i));
  const candela = 4 + nv + nh;
  const along = (row: number): number => f(candela + row * nv + i) + (f(candela + row * nv + i + 1) - f(candela + row * nv + i)) * t;
  if (nh === 1) return Math.min(along(0) / peak, 1);
  const phi = fold((Math.atan2(local[0], local[1]) * 180) / Math.PI);
  const j = cell(4 + nv, nh, phi);
  const s = (phi - f(4 + nv + j)) / (f(5 + nv + j) - f(4 + nv + j));
  return Math.min((along(j) + (along(j + 1) - along(j)) * s) / peak, 1);
}

describe('IES lights', () => {
  it('are not a gap while their profile reads, and are one when it does not (light.rs leaves such a light out)', () => {
    for (const name of ['ies', 'ies2']) expect([name, gpuGaps(GPU_CASES[name]())]).toEqual([name, []]);
    const s = GPU_CASES.ies();
    s.lights[0].ies = undefined;
    expect(gpuGaps(s)).toEqual(['IES']);
    s.lights[0].ies = 'not a profile';
    expect(gpuGaps(s)).toEqual(['IES']);
    s.lights[0].ies = GPU_CASES.ies().lights[0].ies;
    s.lights[1].kind = 6;
    expect(gpuGaps(s)).toEqual(['IES']);
  });

  it('are a point light whose record carries the light’s frame and the place of its profile; the others’ records are as before', () => {
    const s = GPU_CASES.ies();
    const p = pack(s);
    expect(p.features).toMatchObject({ IES: true, EMIT: false });
    expect(p.uniforms[8 * 4]).toBe(3);
    for (let i = 0; i < 3; i++) {
      expect(of(p, i, 0)).toBe(3);
      // x, y, z of the frame the engine makes (light_frame): orthonormal, z the axis.
      const v = (k: number) => [0, 1, 2].map((a) => of(p, i, k + a));
      const [x, y, z] = [v(8), v(12), v(16)];
      const dot = (a: number[], b: number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
      for (const u of [x, y, z]) expect(dot(u, u)).toBeCloseTo(1, 5);
      expect([dot(x, y), dot(y, z), dot(z, x)].map(Math.abs)).toEqual([0, 0, 0].map(() => expect.closeTo(0, 5)));
      const axis = s.lights[i].direction;
      const n = Math.hypot(...axis);
      expect(z.map((c) => c * n)).toEqual(axis.map((c) => expect.closeTo(c, 3)));
      // No cone: a mask by the profile only; the profile starts after the records and the triangles.
      expect([of(p, i, 28), of(p, i, 29)]).toEqual([-2, -2]);
      expect(of(p, i, 30)).toBeGreaterThan(lightsAt(p) + 3 * LIGHT_VEC4 - 1);
    }
    // A scene without them has no profile and no switch.
    expect(pack(GPU_CASES.lights()).features.IES).toBe(false);
    expect(of(pack(GPU_CASES.lights()), 2, 30)).toBe(0);
  });

  it('give the shader the profile once, however many lights follow it', () => {
    const s = GPU_CASES.ies2();
    expect(s.lights[0].ies).toBe(s.lights[2].ies);
    const p = pack(s);
    expect(of(p, 0, 30)).toBe(of(p, 2, 30));
    expect(of(p, 1, 30)).not.toBe(of(p, 0, 30));
    expect(p.surfaces.length).toBeLessThan(pack({ ...s, lights: [s.lights[0], s.lights[1], { ...s.lights[2], ies: s.lights[2].ies + ' ' }] }).surfaces.length);
  });

  it('read, in the shader’s own steps, what ies.rs evaluates: every symmetry, every angle', () => {
    for (const name of ['ies', 'ies2']) {
      const s = GPU_CASES[name]();
      const p = pack(s);
      s.lights.forEach((l, i) => {
        const profile = iesProfileOf(l.ies!)!;
        const at = of(p, i, 30);
        let worst = 0;
        let seed = 7 + i;
        const next = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
        for (let k = 0; k < 800; k++) {
          // Uniform over the sphere, and the poles and the table's own angles among them.
          const z = k < 4 ? [1, -1, 0, 0][k] : 2 * next() - 1;
          const a = 2 * Math.PI * next();
          const r = Math.sqrt(Math.max(0, 1 - z * z));
          const local = k < 4 ? [[0, 0, 1], [0, 0, -1], [0, 1, 0], [1, 0, 0]][k] : [r * Math.cos(a), r * Math.sin(a), z];
          const expected = Math.min(1, iesIntensityDir(profile, local as never) / profile.peak);
          worst = Math.max(worst, Math.abs(shaderShape(p, at, local) - expected));
        }
        expect([name, i, worst < 2e-4]).toEqual([name, i, true]);
      });
    }
  });

  it('are not the same read mirrored: the asymmetric profiles tell the two apart', () => {
    const s = GPU_CASES.ies();
    const p = pack(s);
    // The washer: a lobe strong at the horizontal angle 70 only, all 360 degrees given.
    const at = of(p, 1, 30);
    let apart = 0;
    for (let k = 0; k < 90; k++) {
      const a = (k / 90) * 2 * Math.PI;
      const d = [0.6 * Math.sin(a), 0.6 * Math.cos(a), 0.8];
      apart = Math.max(apart, Math.abs(shaderShape(p, at, d) - shaderShape(p, at, [-d[0], d[1], d[2]])));
    }
    expect(apart).toBeGreaterThan(0.2);
  });

  it('weigh the static selection as light.rs does: by the profile’s efficiency inside the scene’s sphere, the mask at its centre outside it', () => {
    const s = GPU_CASES.ies();
    // The washer sits outside the sphere that bounds the scene (about 300 mm), the beam inside it once it is moved in.
    const far = pack(s);
    s.lights[0].position = [0, 0, 40];
    const near = pack(s);
    const share = (p: Packed, i: number) => of(p, i, 32);
    expect(share(near, 0)).not.toBeCloseTo(share(far, 0), 3);
    expect(WGSL).toContain('fluxCdf');
  });

  it('are behind their own switch, which no scene without them pays for', () => {
    expect(WGSL).toContain('override IES: bool = false;');
    expect(WGSL).toContain('if (IES) {');
  });
});

describe('more than 64 lights', () => {
  it('chooses by flux past the engine’s limit, and per point up to it', () => {
    expect(constant(rs('light.rs'), 'MAX_LOCAL_LIGHTS')).toBe(64);
    expect(WGSL).toContain(`const MAX_LOCAL_LIGHTS = ${constant(rs('light.rs'), 'MAX_LOCAL_LIGHTS')}u;`);
    expect(WGSL).toContain('n < 2u || n > MAX_LOCAL_LIGHTS');
  });

  it('are not a gap, whatever their number, nor the parts that emit', () => {
    for (const n of [63, 64, 65, 300]) {
      const s = GPU_CASES.plastics();
      s.lights = suns(n);
      expect([n, gpuGaps(s)]).toEqual([n, []]);
    }
    expect(gpuGaps(GPU_CASES.many())).toEqual([]);
    const s = GPU_CASES.plastics();
    s.lights = suns(63);
    Object.assign(s.materials[0], { kind: 2, flags: 1, emission: [1, 1, 1], emissionPower: 4 });
    expect(gpuGaps(s)).toEqual([]);
  });

  it('have the engine’s cumulative distribution by flux: build_cdf in f32, the last entry exactly 1, each share a bucket’s width', () => {
    const s = GPU_CASES.plastics();
    s.lights = suns(70);
    const p = pack(s);
    expect(p.uniforms[8 * 4]).toBe(70);
    // A sun weighs π times the luminance of its irradiance: its power, for a white one.
    const weights = s.lights.map((l) => Math.fround(Math.PI * l.power));
    let total = 0;
    for (const w of weights) total = Math.fround(total + w);
    let acc = 0;
    let before = 0;
    weights.forEach((w, i) => {
      acc = Math.fround(acc + w);
      const cdf = i === weights.length - 1 ? 1 : Math.fround(acc / total);
      expect(of(p, i, 33)).toBe(cdf);
      expect(of(p, i, 32)).toBe(Math.fround(cdf - before));
      before = cdf;
    });
    expect(of(p, 69, 33)).toBe(1);
  });

  it('end the distribution at the environment, when there is one, which has the rest', () => {
    const s = GPU_CASES.flat();
    s.lights = suns(70);
    const p = packScene(s, packGeometry(geometryJob(s)), undefined, glassTables());
    const env = p.uniforms[8 * 4 + 1];
    // The whole of it is spoken for (a flat world with no image: its ramp has a mass).
    const sum = Array.from({ length: 70 }, (_, i) => of(p, i, 32)).reduce((a, b) => a + b, 0);
    expect(sum + env).toBeCloseTo(1, 5);
    expect(of(p, 69, 33)).toBeLessThanOrEqual(1);
    expect(env).toBeGreaterThan(0);
  });

  it('are found by halving the distribution, and the point on a part that emits is taken from what is left of u in its bucket', () => {
    expect(WGSL).toContain('fn fluxCdf(i: u32)');
    expect(WGSL).toContain('if (fluxCdf(m) <= us)');
    expect(WGSL).toContain('pick = select(0.0, clamp((us - begin) / width');
  });
});

describe('parts hidden to the camera', () => {
  it('are the camera flag of the engine, and only that is the GPU’s: a one-sided part is not', () => {
    const geometry = rs('geometry/mod.rs');
    expect(constant(geometry, 'INSTANCE_ONE_SIDED')).toBe(1);
    expect(constant(geometry, 'INSTANCE_NO_CAMERA')).toBe(4);
    const s = GPU_CASES.plastics();
    for (const [flags, gaps] of [[4, []], [2, []], [6, []], [1, ['INSTANCE_FLAGS']], [5, ['INSTANCE_FLAGS']], [8, []]] as const) {
      s.instances![0].flags = flags;
      expect([flags, gpuGaps(s)]).toEqual([flags, gaps]);
    }
    expect(gpuGaps(GPU_CASES.hidden())).toEqual([]);
  });

  it('are marked in their record, and in nothing else; a scene with none has no switch', () => {
    const s = GPU_CASES.hidden();
    const p = pack(s);
    expect(p.features.HIDDEN).toBe(true);
    s.instances!.forEach((inst, k) => expect([k, p.surfaces[(2 + k) * SURFACE_VEC4 * 4 + 91]]).toEqual([k, inst.flags === 4 ? 1 : 0]));
    expect(s.instances!.filter((i) => i.flags === 4)).toHaveLength(3);
    expect(pack(GPU_CASES.plastics()).features.HIDDEN).toBe(false);
    // The section view's flag (bit 1) says nothing to the hidden flag (G12: it is read by the section's own).
    const section = GPU_CASES.plastics();
    section.instances![0].flags = 2;
    const q = pack(section);
    expect([q.features.HIDDEN, q.surfaces[2 * SURFACE_VEC4 * 4 + 91]]).toEqual([false, 0]);
  });

  it('are stepped over by the camera’s ray alone: the first ray, and what goes on straight from it', () => {
    expect(WGSL).toContain('override HIDDEN: bool = false;');
    // G12: the ray has a kind (the engine's RayClass); the camera's alone steps over the hidden parts.
    expect(WGSL).toContain('if (HIDDEN && kind == KIND_CAMERA && surfaces[u32(tris[k].p0.w) * 29u + 22u].w > 0.5) { continue; }');
    // M4 appended a vec4 (the metal's edge tint) to the end of the record, and M7 two more (the thin film and its dielectric's index): the places before them did not move.
    expect(SURFACE_VEC4).toBe(29);
    // The path's ray is a camera ray while it has not scattered (its density is below 0); every other trace is not.
    expect(WGSL).toContain('traceKind(o, d, FAR, false, select(select(KIND_ROUGH, KIND_SECONDARY, sharp), KIND_CAMERA, pdf < 0.0))');
    expect(WGSL).toContain('fn trace(o: vec3f, d: vec3f, tmax: f32, any: bool) -> Hit { return traceKind(o, d, tmax, any, KIND_SECONDARY); }');
    expect(WGSL.match(/KIND_CAMERA/g)!.length).toBeGreaterThan(2);
  });
});
