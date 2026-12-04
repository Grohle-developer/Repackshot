// G7, the material programs of the GPU tracer, without a graphics card: what is worked out of a program once is the
// engine's (program/shade.rs `Prepared::new`, program/interp.rs `Runner::new`), its block is what the shader's
// interpreter reads, the bends of a mesh are its curvature, and the shader runs every instruction the page compiles
// but the ones of another phase. What it draws: tools/gpu-check.mjs (tyres, worn, graphs, graphs2, outputs) and
// tests/g1-gpu-browser.test.ts.

import { describe, expect, it } from 'vitest';
import { exampleGraph, graphOfExample } from '../src/core/material-examples';
import { encodeProgram, OP, WORDS, type Program } from '../src/core/material-program';
import { TYRE_GRAPHS } from '../src/data/material-graphs';
import { graphProgram } from '../src/io/rsb';
import { BEND_NODE_VEC4, BEND_VEC4, extractBends } from '../src/render/gpu/bends';
import { GPU_F_REGISTERS, GPU_V_REGISTERS, OP_MAPLOD, programBlock, programsOf, PROGRAM_BEVEL_VARIES, PROGRAM_NORMAL } from '../src/render/gpu/programs';
import { geometryJob, gpuGaps, packGeometry, packScene, SURFACE_VEC4 } from '../src/render/gpu/scene';
import { WGSL } from '../src/render/gpu/wgsl';
import { GPU_CASES } from './browser/gpu-scene';
import { cylinder } from './browser/programs-scene';

const PLASTIC = { emissive: false, bevelMm: 0.25 };
const bytesOf = (p: Program): Uint8Array => encodeProgram(p);
const tyre = (key: keyof typeof TYRE_GRAPHS): Program => graphProgram(graphOfExample(TYRE_GRAPHS[key]))!;
const one = (p: Program, material = PLASTIC) => programsOf([{ material: 0, bytes: bytesOf(p) }], [material])[0]!;
/** The instructions of a block: eight numbers each. */
const instructions = (block: number[]): number[][] => Array.from({ length: block[0] }, (_, i) => block.slice(4 + i * 8, 12 + i * 8));

describe('what a program is to the tracer', () => {
  it('a tyre bends the normal, keeps the bevel whole, is all there, and only the used and the old ones read the edges', () => {
    for (const key of ['TYRE_NEW', 'TYRE_USED', 'TYRE_OLD'] as const) {
      const p = one(tyre(key));
      expect([key, p.normal, p.bevel, p.seeThrough, p.rounded, p.emissionVaries, p.patterns, p.tooBig]).toEqual([key, true, 1, false, false, false, false, false]);
      expect([key, p.curvature]).toEqual([key, key !== 'TYRE_NEW']);
    }
  });

  it('an emitter or a material without a bevel has none to weigh, and a constant weight is that weight', () => {
    const scene = GPU_CASES.outputs();
    const programs = programsOf(scene.programs, scene.materials.map((m) => ({ emissive: m.kind === 2, bevelMm: m.bevelMm })));
    // The holes: an opacity that varies. The glow: a strength that varies, on what is not an emitter. The weighed bevel.
    // The steps coloured by their edges: none of it, and they read the part's edges.
    expect(programs.map((p) => [p!.seeThrough, p!.emissionVaries, p!.bevel])).toEqual([[true, false, 1], [false, false, 1], [false, false, null], [false, false, 1]]);
    expect(programs.map((p) => p!.curvature)).toEqual([false, false, false, true]);
    const weighed = { ...scene.programs![2], material: 0 };
    expect(programsOf([weighed], [{ emissive: true, bevelMm: 8 }])[0]!.bevel).toBe(1);
    expect(programsOf([weighed], [{ emissive: false, bevelMm: 0 }])[0]!.bevel).toBe(1);
    // An emitter is never see-through, and one whose strength varies is not sampled as a light.
    const glow = programsOf([{ ...scene.programs![1], material: 0 }], [{ emissive: true, bevelMm: 0 }])[0]!;
    expect([glow.seeThrough, glow.emissionVaries]).toEqual([false, true]);
    expect(programsOf([{ ...scene.programs![0], material: 0 }], [{ emissive: true, bevelMm: 0 }])[0]!.seeThrough).toBe(false);
  });

  it('the first program of a material counts, one of another version is skipped, and what is not a program is no scene of the card', () => {
    const [a, b] = [bytesOf(tyre('TYRE_NEW')), bytesOf(tyre('TYRE_OLD'))];
    const both = programsOf([{ material: 0, bytes: a }, { material: 0, bytes: b }], [PLASTIC]);
    expect(both[0]!.curvature).toBe(false);
    const newer = a.slice();
    new DataView(newer.buffer).setUint32(4, 2, true);
    expect(programsOf([{ material: 0, bytes: newer }], [PLASTIC])).toEqual([null]);
    const s = GPU_CASES.plastics();
    s.programs = [{ material: 0, bytes: newer }];
    expect(gpuGaps(s)).toEqual([]);
    expect(packScene(s, packGeometry(geometryJob(s))).features.PROGRAMS).toBe(false);
    for (const bad of [a.slice(0, a.length - 4), new Uint8Array(40)]) {
      s.programs = [{ material: 0, bytes: bad }];
      expect(gpuGaps(s)).toEqual(['PROGRAMS']);
    }
    s.programs = [{ material: 99, bytes: a }];
    expect(gpuGaps(s)).toEqual(['PROGRAMS']);
  });

  it('a Wood node is another phase’s, and a program with more registers than the shader has is the CPU’s', () => {
    const s = GPU_CASES.plastics();
    s.programs = [{ material: 0, bytes: bytesOf(graphProgram(exampleGraph('WOOD_TWO_NOISES')!)!) }];
    expect(gpuGaps(s)).toEqual(['PATTERNS']);
    const big = tyre('TYRE_NEW');
    s.programs = [{ material: 0, bytes: bytesOf({ ...big, nF: GPU_F_REGISTERS + 1 }) }];
    expect(gpuGaps(s)).toEqual(['PROGRAMS']);
    s.programs = [{ material: 0, bytes: bytesOf({ ...big, nV: GPU_V_REGISTERS + 1 }) }];
    expect(gpuGaps(s)).toEqual(['PROGRAMS']);
    s.programs = [{ material: 0, bytes: bytesOf({ ...big, nF: GPU_F_REGISTERS, nV: GPU_V_REGISTERS }) }];
    expect(gpuGaps(s)).toEqual([]);
    // A material no part wears does not count.
    s.materials.push({ ...s.materials[0] });
    s.programs = [{ material: s.materials.length - 1, bytes: bytesOf(graphProgram(exampleGraph('WOOD_TWO_NOISES')!)!) }];
    expect(gpuGaps(s)).toEqual([]);
  });

  it('every program the app’s own graphs compile to fits the shader’s registers', () => {
    for (const name of ['tyres', 'worn', 'graphs', 'graphs2', 'outputs']) {
      const s = GPU_CASES[name]();
      for (const p of programsOf(s.programs, s.materials.map((m) => ({ emissive: m.kind === 2, bevelMm: m.bevelMm })))) expect([name, p?.tooBig ?? false]).toEqual([name, false]);
    }
  });
});

describe('a program’s block', () => {
  it('has the instructions, the constants and the fifteen outputs where its first vec4 says', () => {
    const program = tyre('TYRE_OLD');
    const p = one(program);
    const block = programBlock(p, () => true);
    const n = program.code.length / WORDS;
    expect(block.length % 4).toBe(0);
    expect(block.slice(0, 4)).toEqual([n, 1 + 2 * n, 1 + 2 * n + Math.ceil(program.consts.length / 4), PROGRAM_NORMAL]);
    const consts = block.slice(block[1] * 4, block[1] * 4 + program.consts.length);
    expect(consts).toEqual([...program.consts]);
    const outputs = block.slice(block[2] * 4, block[2] * 4 + 30);
    expect(outputs.filter((_, i) => i % 2 === 1)).toEqual(program.outputs.map((o) => o.index));
    expect(block.length).toBe((block[2] + 8) * 4);
    // Every instruction as the engine's six words, and a noise with its seed in two halves.
    instructions(block).forEach((w, i) => {
      const own = [...program.code.subarray(i * WORDS, i * WORDS + WORDS)];
      expect(w.slice(0, 6)).toEqual(own);
      if (own[0] === OP.NOISE) expect(w[6] + w[7] * 65536).toBe(program.consts[own[5] + 4]);
    });
    expect(programBlock(one(graphProgram(graphOfExample(TYRE_GRAPHS.TYRE_NEW))!), () => true)[3]).toBe(PROGRAM_NORMAL);
    const weighed = { ...GPU_CASES.outputs().programs![2], material: 0 };
    expect(programBlock(programsOf([weighed], [{ emissive: false, bevelMm: 8 }])[0]!, () => true)[3]).toBe(PROGRAM_BEVEL_VARIES);
  });

  it('a seed keeps its 32 bits', () => {
    const program = tyre('TYRE_NEW');
    const at = [...program.code].findIndex((v, i) => i % WORDS === 0 && v === OP.NOISE);
    const consts = program.consts.slice();
    consts[program.code[at + 5] + 4] = 4000000000;
    const w = instructions(programBlock(one({ ...program, consts }), () => true))[at / WORDS];
    expect((w[6] | (w[7] << 16)) >>> 0).toBe(4000000000);
    consts[program.code[at + 5] + 4] = -3;
    const v = instructions(programBlock(one({ ...program, consts }), () => true))[at / WORDS];
    expect((v[6] | (v[7] << 16)) >>> 0).toBe(4294967293);
  });

  it('an image read through a mapping has its level of detail measured after the MAP, and one that is not there reads none', () => {
    const scene = GPU_CASES.graphs();
    const label = scene.programs!.map((p) => programsOf([{ ...p, material: 0 }], [PLASTIC])[0]!).find((p) => p.decoded.images.length > 0)!;
    const image = label.decoded.images[0].index;
    const list = instructions(programBlock(label, () => true));
    const tex = list.find((w) => w[0] === OP.TEX)!;
    // The scene's image, its wrap, a slot a MAP sets.
    expect(tex.slice(4)).toEqual([label.decoded.images[0].wrap, image, 1, 0]);
    const at = list.findIndex((w) => w[0] === OP_MAPLOD);
    expect(list[at - 1][0]).toBe(OP.MAP);
    // The MAP's own operands and constants, the UV set of its third one (the first: 1 + 0), the slot and the image.
    expect(list[at].slice(2, 6)).toEqual(list[at - 1].slice(2, 6));
    expect([list[at][1], list[at][6], list[at][7]]).toEqual([1, 0, image]);
    expect(list.filter((w) => w[0] === OP_MAPLOD)).toHaveLength(1);
    const gone = instructions(programBlock(label, () => false));
    expect(gone.find((w) => w[0] === OP.TEX)![5]).toBe(-1);
    expect(gone.find((w) => w[0] === OP_MAPLOD)![7]).toBe(-1);
  });
});

describe('the scene of a program', () => {
  it('gives the part its program, the scale of its radii, its texture coordinates and, when it reads them, its edges and its bends', () => {
    const s = GPU_CASES.worn();
    const job = geometryJob(s);
    expect(job.curvature).toEqual([true, true, true, true]);
    expect(job.uvs.every(Boolean)).toBe(true);
    const g = packGeometry(job);
    const p = packScene(s, g);
    expect(p.features.PROGRAMS).toBe(true);
    expect(p.features.SEE_PROGRAMS).toBe(false);
    s.instances!.forEach((inst, k) => {
      const r = p.surfaces.subarray((2 + k) * SURFACE_VEC4 * 4, (3 + k) * SURFACE_VEC4 * 4);
      // Its program is after the records, the lights and the blocks, and starts with its instruction count.
      expect(r[82]).toBeGreaterThan((2 + s.instances!.length) * SURFACE_VEC4);
      expect(p.surfaces[r[82] * 4]).toBeGreaterThan(10);
      expect(r[47]).toBeGreaterThan(0);
      expect(r[83]).toBe(1);
      expect(r[87]).toBeCloseTo(Math.cbrt(Math.abs(inst.transform[0] * (inst.transform[5] * inst.transform[10] - inst.transform[6] * inst.transform[9]) - inst.transform[1] * (inst.transform[4] * inst.transform[10] - inst.transform[6] * inst.transform[8]) + inst.transform[2] * (inst.transform[4] * inst.transform[9] - inst.transform[5] * inst.transform[8]))), 5);
      expect([...r.subarray(84, 87)]).toEqual([...g.bendsOf.subarray(inst.mesh * 3, inst.mesh * 3 + 3)]);
    });
    // The cylinder and the ball are bent; every bend's place is inside the buffer.
    expect(g.bendsOf[1 * 3]).toBeGreaterThan(0);
    expect(g.bendsOf[3 * 3]).toBeGreaterThan(0);
    expect(Math.max(...g.bendsOf)).toBeLessThan(g.edges.length / 4);
  });

  it('the shadow rays run the program of whatever they cross: an opacity that varies, and a thin wall whose opacity does not', () => {
    const features = (name: string) => {
      const s = GPU_CASES[name]();
      return { s, f: packScene(s, packGeometry(geometryJob(s)), null, new Float32Array(34 * 1024)).features };
    };
    // The holes of `outputs`.
    expect(features('outputs').f.SEE_PROGRAMS).toBe(true);
    // The thin dusty glass of `graphs2`: its opacity is a constant of 1, and light crosses its walls.
    const { s, f } = features('graphs2');
    expect(f.SEE_PROGRAMS).toBe(true);
    const programs = programsOf(s.programs, s.materials.map((m) => ({ emissive: m.kind === 2, bevelMm: m.bevelMm })));
    expect(programs.some((p) => p?.seeThrough)).toBe(false);
    // Without that part, nothing with a program is crossed: the solid glass stops the shadow rays.
    const thin = s.materials.findIndex((m) => (m.flags & 2) !== 0);
    expect(thin).toBeGreaterThanOrEqual(0);
    s.instances = s.instances!.filter((i) => i.materialId !== thin);
    expect(packScene(s, packGeometry(geometryJob(s)), null, new Float32Array(34 * 1024)).features.SEE_PROGRAMS).toBe(false);
    // The tyres are all there.
    expect(features('tyres').f.SEE_PROGRAMS).toBe(false);
  });

  it('a part without a bevel whose program reads the edges has them, and its radius stays none', () => {
    const s = GPU_CASES.tyres();
    s.materials.forEach((m) => (m.bevelMm = 0));
    const job = geometryJob(s);
    expect(job.bevel).toEqual([false, false, false, false]);
    expect(job.curvature).toEqual([false, true, true, true]);
    const g = packGeometry(job);
    const p = packScene(s, g);
    // The cylinder (the third part): a root for the edges of its rims, no radius.
    expect(g.edgesOf[2 * 2]).toBeGreaterThan(0);
    const record = p.surfaces.subarray(4 * SURFACE_VEC4 * 4, 5 * SURFACE_VEC4 * 4);
    expect([record[48], record[49]]).toEqual([0, g.edgesOf[4]]);
    // The torus reads none, and without a bevel has none.
    expect(g.edgesOf[0]).toBe(0);
  });

  it('a constant weight of the bevel scales the part’s radius, and none takes it away', () => {
    const s = GPU_CASES.tyres();
    const radius = () => {
      const g = packGeometry(geometryJob(s));
      return packScene(s, g).surfaces[4 * SURFACE_VEC4 * 4 + 48];
    };
    // The cylinder, in the old tyre.
    const whole = radius();
    expect(whole).toBeGreaterThan(0);
    const used = s.programs!.find((p) => p.material === s.instances![2].materialId)!;
    const program = tyre('TYRE_OLD');
    const consts = Float32Array.from([...program.consts, 0.25]);
    const weigh = (index: number) => (used.bytes = bytesOf({ ...program, consts, outputs: program.outputs.map((o, i) => (i === 14 ? { kind: 'FC' as const, index } : o)) }));
    weigh(consts.length - 1);
    expect(radius()).toBeCloseTo(whole * 0.25, 6);
    consts[consts.length - 1] = 0;
    weigh(consts.length - 1);
    expect(radius()).toBe(0);
    expect(geometryJob(s).bevel[2]).toBe(false);
  });
});

describe('the bends of a mesh', () => {
  it('a cylinder’s side curves by one over its radius, and its caps not at all', () => {
    const mesh = cylinder();
    const radius = Math.max(...Array.from({ length: mesh.positions.length / 3 }, (_, i) => Math.hypot(mesh.positions[i * 3], mesh.positions[i * 3 + 1])));
    const b = extractBends(mesh, false);
    let side = 0;
    for (let t = 0; t < b.own.length; t++) {
      const zs = [0, 1, 2].map((c) => mesh.positions[mesh.indices[t * 3 + c] * 3 + 2]);
      const flat = zs[0] === zs[1] && zs[1] === zs[2];
      if (flat) expect(b.own[t]).toBe(0);
      else {
        side++;
        expect(Math.abs(b.own[t] * radius - 1)).toBeLessThan(0.03);
      }
    }
    expect(side).toBeGreaterThan(10);
    expect(b.bends.length).toBe(side * BEND_VEC4 * 4);
    // Every bend is in one leaf, and each node's curvature is the largest below it.
    const seen = new Set<number>();
    const walk = (node: number): number => {
      const code = b.nodes[node * 8 + 7];
      let most = 0;
      if (code < 0) {
        const c = -code - 1;
        for (let k = c >> 3; k < (c >> 3) + (c & 7); k++) {
          expect(seen.has(k)).toBe(false);
          seen.add(k);
          most = Math.max(most, b.bends[k * 16 + 3]);
          for (let v = 0; v < 3; v++) for (let a = 0; a < 3; a++) {
            expect(b.bends[k * 16 + v * 4 + a]).toBeGreaterThanOrEqual(b.nodes[node * 8 + a]);
            expect(b.bends[k * 16 + v * 4 + a]).toBeLessThanOrEqual(b.nodes[node * 8 + 4 + a]);
          }
        }
      } else most = Math.max(walk(code), walk(code + 1));
      expect(b.nodes[node * 8 + 3]).toBe(most);
      return most;
    };
    walk(0);
    expect(seen.size).toBe(side);
    expect(b.nodes.length % (BEND_NODE_VEC4 * 4)).toBe(0);
    // Wound the other way with the same normals, the outside is the same: so are the bends.
    const inwards = { ...mesh, indices: Array.from(mesh.indices, (_, i) => mesh.indices[i % 3 === 1 ? i + 1 : i % 3 === 2 ? i - 1 : i]) };
    expect([...extractBends(inwards, true).own].map((k) => Math.round(k * 1e4))).toEqual([...b.own].map((k) => Math.round(k * 1e4)));
  });

  it('a mesh without normals is given the ones its facets describe, and a box has no bend', () => {
    const mesh = cylinder();
    const b = extractBends({ ...mesh, normals: [] }, false);
    const radius = Math.max(...Array.from({ length: mesh.positions.length / 3 }, (_, i) => Math.hypot(mesh.positions[i * 3], mesh.positions[i * 3 + 1])));
    const bent = [...b.own].filter((k) => k > 0);
    expect(bent.length).toBeGreaterThan(10);
    for (const k of bent) expect(Math.abs(k * radius - 1)).toBeLessThan(0.1);
    const box = { positions: [0, 0, 0, 10, 0, 0, 10, 10, 0, 0, 10, 0, 0, 0, 10, 10, 0, 10, 10, 10, 10, 0, 10, 10], normals: [], indices: [0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 1, 2, 6, 1, 6, 5, 2, 3, 7, 2, 7, 6, 3, 0, 4, 3, 4, 7] };
    const flat = extractBends(box, false);
    expect([...flat.own]).toEqual(new Array(12).fill(0));
    expect(flat.bends.length + flat.nodes.length).toBe(0);
  });
});

describe('the shader', () => {
  it('runs every instruction the page compiles, but the Wood and Fabric ones', () => {
    const later: number[] = [OP.WOOD, OP.WOODR, OP.WOODH, OP.WOODN, OP.CLOTH, OP.CLOTHR, OP.CLOTHH, OP.CLOTHN];
    for (const [name, code] of Object.entries(OP)) {
      if (code === OP.NOP) continue;
      const there = new RegExp(`case (\\d+u, )*${code}u[,:]`).test(WGSL);
      expect([name, there]).toEqual([name, !later.includes(code)]);
    }
    expect(WGSL).toContain(`case ${OP_MAPLOD}u:`);
    expect(WGSL).toContain(`rf: array<f32, ${GPU_F_REGISTERS}>`);
    expect(WGSL).toContain(`rv: array<vec3f, ${GPU_V_REGISTERS}>`);
  });
});
