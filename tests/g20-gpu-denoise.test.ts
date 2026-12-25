// G20: the denoiser on the graphics card, without one: the bands it works by, what is refused of what comes back, what the guides' shader is told
// of the scene (whose the drops are, what a surface does to a ray), what is in that shader and what is not, and the numbers of the filter, which are
// the engine's. What it draws, against the engine: tools/gpu-denoise-check.mjs. How the renderer uses it: tests/pathtracer.test.ts.

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DENOISE_PRESETS } from '../src/render/denoise';
import { BAND_PIXELS, GUIDE_BYTES, cardBands, denoisedProblem, hasLight } from '../src/render/gpu/denoiser';
import { NO_INSTANCE, passInstance, type FxOwners } from '../src/render/gpu/effects';
import { GUIDE_FEATURES, deltaOf, ownersTable } from '../src/render/gpu/guides';
import { passContext } from '../src/render/gpu/passes';
import { FIRST_RECORD, expandEffects, geometryJob, instancesOf, packGeometry, type GpuScene } from '../src/render/gpu/scene';
import { specialise } from '../src/render/gpu/specialise';
import { WGSL, WGSL_GUIDES, WGSL_PLAIN } from '../src/render/gpu/wgsl';
import { FILTERS, WGSL_DENOISE } from '../src/render/gpu/wgsl-denoise';
import { GUIDE_EVENTS } from '../src/render/gpu/wgsl-guides';
import { GPU_CASES } from './browser/gpu-scene';

const rust = (path: string): string => readFileSync(`engine/crates/${path}`, 'utf8');
/** The number a Rust constant is, or its elements' (quotients written out). */
const constant = (source: string, name: string): number[] => {
  const [, value] = new RegExp(`const ${name}: [^=]+= \\[?([^;\\]]+)\\]?;`).exec(source)!;
  return value!.split(',').map((t) => t.trim()).filter(Boolean).map((t) => t.split('/').map(Number).reduce((a, b) => a / b));
};

describe('G20: the denoiser of the card', () => {
  it('works on the whole image while it fits, and else by bands that give each row once, with its filter’s halo', () => {
    const big = 2 ** 31;
    expect(cardBands(1920, 1080, 'FULL', big)).toEqual([{ y0: 0, y1: 1080, lo: 0, hi: 1080 }]);
    for (const preset of ['FULL', 'VIEWPORT'] as const) {
      const { halo } = DENOISE_PRESETS[preset];
      for (const [w, h, most] of [[7680, 4320, BAND_PIXELS], [3840, 2160, BAND_PIXELS], [240, 1000, 240 * 300], [16000, 9000, BAND_PIXELS]] as const) {
        const bands = cardBands(w, h, preset, big, most)!;
        expect(bands.length).toBeGreaterThan(1);
        expect(bands.flatMap((b) => Array.from({ length: b.y1 - b.y0 }, (_, k) => b.y0 + k))).toEqual(Array.from({ length: h }, (_, y) => y));
        for (const b of bands) {
          expect([b.lo, b.hi]).toEqual([Math.max(0, b.y0 - halo), Math.min(h, b.y1 + halo)]);
          expect((b.hi - b.lo) * w).toBeLessThanOrEqual(Math.max(most, w * halo * 5));
        }
      }
    }
    // A card whose buffers are small gets smaller bands; one that cannot hold a row with its halo, none.
    const small = cardBands(1000, 1000, 'FULL', 1000 * 200 * GUIDE_BYTES)!;
    expect(Math.max(...small.map((b) => b.hi - b.lo))).toBeLessThanOrEqual(200);
    expect(small.length).toBe(Math.ceil(1000 / (200 - 2 * DENOISE_PRESETS.FULL.halo)));
    expect(cardBands(1000, 1000, 'FULL', 1000 * 2 * DENOISE_PRESETS.FULL.halo * GUIDE_BYTES)).toBeNull();
  });

  it('refuses what a driver that failed gives back: no numbers, or a black image of one that was not', () => {
    expect(denoisedProblem(Float32Array.of(0.5, 0, 0, 1), true)).toBeNull();
    expect(denoisedProblem(Float32Array.of(0, 0, 0, 1, 0, NaN, 0, 1), true)).toContain('not numbers');
    expect(denoisedProblem(Float32Array.of(0, 0, 0, 1), true)).toContain('empty');
    // (A black scene is black, though it covers the picture; so is the floor's shadow over a transparent background.)
    const black = Float32Array.of(0, 0, 0, 1, 0, 0, 0, 0.4);
    expect(denoisedProblem(black, hasLight(black))).toBeNull();
    expect([hasLight(Float32Array.of(0, 0, 0, 1, 0, 0, 0.1, 1)), hasLight(new Float32Array(8))]).toEqual([true, false]);
  });

  it('has the numbers of the engine’s filter', () => {
    const src = rust('rt-post/src/denoise.rs');
    const inShader = (name: string): number[] => [...new RegExp(`const ${name}(?:: \\w+)? = (?:array<f32, \\d>\\()?([^;)]+)`).exec(WGSL_DENOISE)![1]!.split(',')].map(Number);
    for (const name of ['SIGMA_LUMINANCE', 'SIGMA_DEPTH', 'SIGMA_ALBEDO', 'MIN_ALBEDO', 'FIREFLY_RATIO', 'FIREFLY_FLOOR', 'KERNEL']) expect([name, inShader(name)]).toEqual([name, constant(src, name)]);
    expect(inShader('GAUSS')).toEqual(constant(src, 'GAUSS3'));
    expect(inShader('ENOUGH')).toEqual(constant(src, 'MIN_SAMPLES_FOR_VARIANCE'));
    expect(FILTERS.FULL.levels).toBe(constant(src, 'LEVELS')[0]);
    const presets = [...src.matchAll(/pub const (FULL|VIEWPORT): Preset = Preset \{\s*levels: (\w+),\s*variance_radius: (\d)/g)];
    expect(presets).toHaveLength(2);
    for (const [, name, levels, radius] of presets) {
      expect(FILTERS[name as 'FULL']).toEqual({ levels: levels === 'LEVELS' ? constant(src, 'LEVELS')[0] : Number(levels), radius: Number(radius) });
      // Preset::halo.
      expect(DENOISE_PRESETS[name as 'FULL'].halo).toBe((2 << FILTERS[name as 'FULL'].levels) + 8);
    }
    expect(constant(rust('rt-core/src/integrator/guide.rs'), 'MAX_EVENTS')).toEqual([GUIDE_EVENTS]);
  });
});

describe('G20: what the guides are told of the scene', () => {
  type Material = GpuScene['materials'][number];
  const [PRINCIPLED, GLASS, EMISSIVE, THIN] = [0, 1, 2, 2];
  const plain: Material = { ...GPU_CASES.plastics().materials[0]!, kind: PRINCIPLED, flags: 0, roughness: 0, metallic: 0, transmission: 0, opacity: 1, coat: 0, coatRoughness: 0 };

  it('which surfaces send the ray on: clear glass, a thin clear wall, a polished metal (guide.rs delta_of)', () => {
    const cases: [string, Partial<Material>, number][] = [
      ['a plastic', {}, 0],
      ['clear glass', { kind: GLASS, transmission: 1 }, 1],
      ['a principled material that transmits all', { transmission: 1 }, 1],
      ['a thin wall', { kind: GLASS, transmission: 1, flags: THIN }, 2],
      ['glass as smooth as a mirror to the engine', { kind: GLASS, transmission: 1, roughness: 0.15 }, 1],
      ['frosted glass', { kind: GLASS, transmission: 1, roughness: 0.16 }, 0],
      ['glass under a clear coat', { kind: GLASS, transmission: 1, coat: 1 }, 1],
      ['glass under a rough coat', { kind: GLASS, transmission: 1, coat: 1, coatRoughness: 0.3 }, 0],
      ['glass that is not all there', { kind: GLASS, transmission: 1, opacity: 0.5 }, 0],
      ['a half metal that transmits', { transmission: 1, metallic: 0.5 }, 0],
      ['glass, whose metalness says nothing', { kind: GLASS, transmission: 1, metallic: 1 }, 1],
      ['a polished metal', { metallic: 1 }, 3],
      ['a brushed metal', { metallic: 1, roughness: 0.3 }, 0],
      ['a lacquered metal', { metallic: 1, coat: 0.5 }, 0],
      ['a lamp', { kind: EMISSIVE, metallic: 1 }, 0],
    ];
    for (const [what, patch, want] of cases) expect([what, deltaOf({ ...plain, ...patch })]).toEqual([what, want]);
    // The width up to which a lobe is a mirror's is the engine's.
    expect(constant(rust('rt-core/src/bsdf.rs'), 'NARROW_ALPHA')[0]).toBeCloseTo(0.0225, 8);
  });

  it('whose each drop and each mote is, as the engine names them (Scene::pass_instance)', () => {
    /** The shader's `ownerOf`, on the numbers of the table. */
    const ownerOf = (t: Float32Array, id: number, tri: number): number => {
      const n = t[4]!;
      if (id === t[0]) {
        const inCaps = t[1]! * t[2]!;
        const k = tri < inCaps ? Math.floor(tri / t[2]!) : t[1]! + Math.floor((tri - inCaps) / t[3]!);
        return k < n && t[5 + k]! >= 0 ? t[5 + k]! : id;
      }
      const m = 5 + n;
      if (id === t[m]) {
        const k = Math.floor(tri / t[m + 1]!);
        if (k < t[m + 2]!) return t[m + 3 + k]!;
      }
      return id;
    };
    const caps = { caps: 3, capTriangles: 4, sphereTriangles: 6, owners: Uint32Array.of(0, 2, NO_INSTANCE, 1, NO_INSTANCE) };
    const motes = { triangles: 2, owners: Uint32Array.of(1, 1, 0) };
    const plans: [FxOwners, { caps: number; motes: number }][] = [
      [{ caps, motes }, { caps: 5, motes: 6 }],
      [{ caps, motes: null }, { caps: 5, motes: -1 }],
      [{ caps: null, motes }, { caps: -1, motes: 5 }],
    ];
    for (const [owners, plan] of plans) {
      const table = ownersTable(owners, plan, FIRST_RECORD)!;
      for (let instance = 0; instance < 8; instance++) {
        // (12 triangles of caps, 12 of the two drops in the air; one more, of nobody.)
        for (let tri = 0; tri < (instance === plan.motes ? 6 : 25); tri++) {
          expect([instance, tri, ownerOf(table, instance + FIRST_RECORD, tri)]).toEqual([instance, tri, passInstance(owners, plan, instance, tri) + FIRST_RECORD]);
        }
      }
    }
    expect(ownersTable(null, { caps: 1, motes: 2 }, FIRST_RECORD)).toBeNull();
    expect(ownersTable({ caps, motes }, undefined, FIRST_RECORD)).toBeNull();
  });
});

describe('G20: the guides’ shader', () => {
  it('is the image’s without its light, and the image’s is the one there was', () => {
    for (const src of [WGSL, WGSL_PLAIN, WGSL_GUIDES]) expect(src).not.toMatch(/\/\/#/);
    for (const src of [WGSL, WGSL_PLAIN]) for (const own of ['fn guides(', 'fn follow(', 'fhCode =', 'guideEvent >']) expect(src).not.toContain(own);
    expect(WGSL_GUIDES).toContain('fn guides(');
    // A path's light, its scattering in the air and its light samples are not in it.
    for (const lit of ['var vHit = false;', 'sum += seen;', 'escaped(d, pdf, prior, dropped)']) expect([lit, WGSL.includes(lit), WGSL_GUIDES.includes(lit)]).toEqual([lit, true, false]);
    for (const f of GUIDE_FEATURES) expect(WGSL_GUIDES).toContain(`override ${f}: bool`);
    // Every feature it is compiled with is one of its own.
    expect(() => specialise(WGSL_GUIDES, [...GUIDE_FEATURES, 'PASSES'])).not.toThrow();
  });

  it('asks for what the camera ray meets before anything may turn it: smoke does not hide the part behind it from the passes', () => {
    // (The air scattered the ray of the exact passes, and the part and the normal were those of where it went.)
    expect(WGSL).toMatch(/if \(VOLUMES && !\(PASSES && firstOnly\) && [^{]+\{ vHit = volFlight/);
    expect(WGSL.match(/volFlight\(o, d, near\)/g)).toHaveLength(1);
  });

  it('makes the ray through the centre of the pixel before the sample’s own', () => {
    // (After it, the compiler of a real card gave the pixels whose sample a drop on the glass stops a ray of nowhere.)
    for (const [src, entries] of [[WGSL, 2], [WGSL_GUIDES, 1]] as const) {
      const loops = src.split('rng = mix32(i ^ mix32(index ^ mix32(job.seed)));');
      expect(loops).toHaveLength(entries + 1);
      expect(src.match(/centreRay\(at\)/g)).toHaveLength(entries);
      for (const before of loops.slice(0, -1)) expect(before.slice(-400)).toContain('{ centre = centreRay(at); }');
    }
    expect(WGSL_PLAIN).not.toContain('centreRay(at)');
  });
});

describe('G20: what the guides found wrong in the passes', () => {
  it('keeps the normals of a stretched part in proportion: the engine blends them and then turns the blend', () => {
    // A triangle whose corners look three ways, in a part stretched four times along x.
    const normals = Float32Array.of(1, 0, 0, 0, 1, 0, 0, 0, 1);
    const s = GPU_CASES.plastics();
    const scene: GpuScene = { ...s, meshes: [{ positions: Float32Array.of(0, 0, 0, 1, 0, 0, 0, 1, 0), normals, indices: Uint32Array.of(0, 1, 2), materialId: 0 }], instances: [{ mesh: 0, materialId: 0, flags: 0, transform: [4, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0] }] };
    const { tris } = packGeometry(geometryJob(scene));
    const n = [12, 16, 20].map((o) => [...tris.subarray(o, o + 3)]);
    // The normal at the middle of the triangle: the blend of the mesh's, by the inverse transpose of the part's matrix (1/4, 1, 1).
    const engine = [1 / 4, 1, 1];
    const unit = (v: number[]) => v.map((x) => x / Math.hypot(...v));
    const card = unit([0, 1, 2].map((a) => n[0]![a]! + n[1]![a]! + n[2]![a]!));
    unit(engine).forEach((x, a) => expect(card[a]).toBeCloseTo(x, 6));
    expect(Math.max(...n.map((v) => Math.hypot(...v)))).toBeCloseTo(1, 6);
  });

  it('blends them so for the copies and the parts that move too, and lifts off a surface along unit ones', () => {
    for (const name of ['instTri', 'movedTri']) {
      const [, body] = new RegExp(`fn ${name}\\([^{]*\\{([\\s\\S]*?)\\n\\}`).exec(WGSL)!;
      expect(body).toContain('n0');
      expect([name, /n[012] = vec4f\(normalize\(/.test(body!)]).toEqual([name, false]);
    }
  });

  it('tells the strands as the engine does: a part of their own after the particles’, of their own material', () => {
    const page = GPU_CASES.furPatch();
    const scene = expandEffects(page);
    const c = passContext(page, scene);
    const count = instancesOf(page).length;
    expect(page.strands!.length).toBeGreaterThan(0);
    expect(scene.strandPlan!.instances.length).toBe(page.strands!.length);
    scene.strandPlan!.instances.forEach((instance, k) => {
      expect(c.partOf(instance, 0)).toBe(count + k);
      expect(c.materialOf(count + k)).toBe(page.strands![k]!.materialId);
    });
    // A set without a strand has no part on the card, and its number all the same.
    const bald = { ...page.strands![0]!, ...Object.fromEntries(Object.entries(page.strands![0]!).filter(([, v]) => ArrayBuffer.isView(v)).map(([k, v]) => [k, (v as Float32Array).slice(0, 0)])) };
    const two: GpuScene = { ...page, strands: [bald, page.strands![0]!] };
    const laid = expandEffects(two);
    expect(laid.strandPlan!.instances).toHaveLength(1);
    expect(passContext(two, laid).partOf(laid.strandPlan!.instances[0]!, 0)).toBe(count + 1);
    // The parts are themselves.
    expect(c.partOf(0, 0)).toBe(0);
    expect(c.materialOf(0)).toBe(instancesOf(page)[0]!.materialId);
  });
});
