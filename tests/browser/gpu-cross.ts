// The cross check of the GPU tracer's material programs and patterns (G7, G8; tools/gpu-check.mjs --cross): the
// shader's own interpreter and its wood and cloth, run at points away from any picture (wgsl.ts `probe`), against the
// page's reference (core/material-interp.ts `ProgramRunner` and core/patterns.ts `sampleAt`, which the engine is pinned
// to bit by bit). A picture averages a thread or a pore away; here each number of each instruction is compared.
//
// A program runs without a host, as the reference does (its EDGE, CAVITY, ROUND and NEAR read 0: those are compared in
// pictures), at the reference's own points; its Wood and Fabric instructions take the placements of the part it is on.

import { decodeProgram, OUTPUT_KEYS, type Program } from '../../src/core/material-program';
import { contractPoints, ProgramRunner, type ImagePixels } from '../../src/core/material-interp';
import { PATTERN_WOVEN } from '../../src/core/pattern-recipe';
import { f32Knot, recipeOf, sampleAt, type Placement, type V } from '../../src/core/patterns';
import type { RsbScene } from '../../src/io/rsb';
import { glassTables } from '../../src/render/gpu/glass-tables';
import { patternNumbers, placePattern, type Placed } from '../../src/render/gpu/patterns';
import { geometryJob, hasGlass, packGeometry, packScene, SURFACE_VEC4 } from '../../src/render/gpu/scene';
import { packImages } from '../../src/render/gpu/textures';
import { specialise } from '../../src/render/gpu/specialise';
import { WGSL } from '../../src/render/gpu/wgsl';

/** vec4s of an item of the probe. */
const ITEM = 16;
const STORAGE = 0x80;
const COPY_SRC = 0x4;
const COPY_DST = 0x8;
const UNIFORM = 0x40;
const MAP_READ = 0x1;
const COMPUTE = 0x4;
const TEXTURE_BINDING = 0x4;

/** One thing compared: a program or a pattern on a part. */
export interface Crossed {
  what: string;
  points: number;
  /** The largest difference of any number, where (the output and the point), and the mean of them all. */
  worst: number;
  where: string;
  mean: number;
  /** The share of numbers further than a thousandth from the reference. */
  off: number;
}

const placement = (p: Placed): Placement => ({ origin: p.origin.map(Math.fround) as V, axes: p.axes as [V, V, V], mm: Math.fround(p.mm), knots: { list: p.knots.map(f32Knot), darkness: Math.fround(p.darkness) } });

/** A generator of numbers in [0, 1), the same everywhere (xorshift32). */
function random(seed: number): () => number {
  let x = seed >>> 0 || 1;
  return () => {
    x ^= x << 13;
    x >>>= 0;
    x ^= x >>> 17;
    x ^= x << 5;
    x >>>= 0;
    return (x >>> 8) / 16777216;
  };
}

/** Runs the items on the card: sixteen vec4 each, in and out. */
async function probe(device: GPUDevice, scene: RsbScene, items: Float32Array<ArrayBuffer>): Promise<Float32Array> {
  const g = packGeometry(geometryJob(scene));
  const p = packScene(scene, g, null, hasGlass(scene) ? glassTables() : undefined);
  const buffer = (binding: number, type: GPUBufferBindingType): GPUBindGroupLayoutEntry => ({ binding, visibility: COMPUTE, buffer: { type } });
  const image = (binding: number): GPUBindGroupLayoutEntry => ({ binding, visibility: COMPUTE, texture: { sampleType: 'unfilterable-float' } });
  const layout = device.createBindGroupLayout({ entries: [...[0, 1, 2, 3, 4, 9].map((b) => buffer(b, 'read-only-storage')), buffer(5, 'storage'), buffer(8, 'storage'), buffer(6, 'uniform'), buffer(7, 'uniform'), image(10), image(11)] });
  const pipeline = await device.createComputePipelineAsync({
    layout: device.createPipelineLayout({ bindGroupLayouts: [layout] }),
    compute: { module: device.createShaderModule({ code: specialise(WGSL, ['PROGRAMS', 'PATTERNS', 'TEXTURES']) }), entryPoint: 'probe' },
  });
  const made: (GPUBuffer | GPUTexture)[] = [];
  const filled = (data: ArrayBuffer | ArrayBufferView<ArrayBuffer>, usage: number) => {
    const b = device.createBuffer({ size: Math.max(16, Math.ceil(data.byteLength / 4) * 4), usage: usage | COPY_DST });
    device.queue.writeBuffer(b, 0, data as ArrayBuffer);
    made.push(b);
    return b;
  };
  const texture = (format: GPUTextureFormat) => {
    const t = device.createTexture({ size: [1, 1], format, usage: TEXTURE_BINDING });
    made.push(t);
    return t;
  };
  const sums = filled(items, STORAGE | COPY_SRC);
  const out = device.createBuffer({ size: items.byteLength, usage: MAP_READ | COPY_DST });
  made.push(out);
  const group = device.createBindGroup({
    layout,
    entries: [
      ...[filled(g.nodes, STORAGE), filled(g.tris, STORAGE), filled(p.surfaces, STORAGE), filled(packImages(scene.images ?? []), STORAGE), filled(p.tables, STORAGE), sums, filled(p.uniforms, UNIFORM), filled(new Uint32Array(4), UNIFORM), filled(new Float32Array(4), STORAGE), filled(g.edges, STORAGE)].map((b, binding) => ({ binding, resource: { buffer: b } })),
      { binding: 10, resource: texture('rgba32float').createView() },
      { binding: 11, resource: texture('rgba8unorm').createView() },
    ],
  });
  const e = device.createCommandEncoder();
  const c = e.beginComputePass();
  c.setPipeline(pipeline);
  c.setBindGroup(0, group);
  c.dispatchWorkgroups(Math.ceil(items.length / (ITEM * 4) / 64));
  c.end();
  e.copyBufferToBuffer(sums, 0, out, 0, items.byteLength);
  device.queue.submit([e.finish()]);
  await out.mapAsync(MAP_READ);
  const result = new Float32Array(out.getMappedRange().slice(0));
  out.unmap();
  for (const m of made) m.destroy();
  return result;
}

/** The pixels of a scene's image, as the reference reads them. */
function pixelsOf(im: NonNullable<RsbScene['images']>[number]): ImagePixels {
  const rgba = new Uint8Array(im.width * im.height * 4);
  for (let i = 0; i < im.width * im.height; i++) {
    for (let c = 0; c < 3; c++) rgba[i * 4 + c] = im.data[i * im.channels + (im.channels === 1 ? 0 : c)];
    rgba[i * 4 + 3] = im.channels === 4 ? im.data[i * 4 + 3] : 255;
  }
  return { width: im.width, height: im.height, rgba };
}

/** What differs between the card's numbers and the reference's. */
class Differences {
  worst = 0;
  where = '';
  sum = 0;
  count = 0;
  far = 0;
  add(name: string, at: number, got: number, want: number): void {
    const d = Number.isFinite(got) && Number.isFinite(want) ? Math.abs(got - want) : got === want || (Number.isNaN(got) && Number.isNaN(want)) ? 0 : Infinity;
    this.sum += Math.min(d, 1e6);
    this.count++;
    if (d > 1e-3) this.far++;
    if (d > this.worst) [this.worst, this.where] = [d, `${name} at point ${at}: ${got} for ${want}`];
  }
  done(what: string, points: number): Crossed {
    return { what, points, worst: this.worst, where: this.where, mean: this.count > 0 ? this.sum / this.count : 0, off: this.count > 0 ? this.far / this.count : 0 };
  }
}

/** Every program and every pattern of a scene, at `count` points each. */
export async function crossScene(device: GPUDevice, scene: RsbScene, count: number): Promise<Crossed[]> {
  const g = packGeometry(geometryJob(scene));
  const packed = packScene(scene, g, null, hasGlass(scene) ? glassTables() : undefined);
  const record = (k: number) => packed.surfaces.subarray((2 + k) * SURFACE_VEC4 * 4, (3 + k) * SURFACE_VEC4 * 4);
  const instances = scene.instances!;
  const out: Crossed[] = [];
  const items: number[] = [];
  const jobs: { what: string; first: number; check: (result: Float32Array, at: number, d: Differences) => void; points: number }[] = [];
  const seenPrograms = new Set<number>();
  instances.forEach((inst, k) => {
    const r = record(k);
    const mesh = scene.meshes[inst.mesh];
    const bytes = scene.programs?.find((x) => x.material === inst.materialId)?.bytes;
    if (r[82] > 0 && bytes && !seenPrograms.has(r[82])) {
      // A program, at the reference's points.
      seenPrograms.add(r[82]);
      const d = decodeProgram(bytes);
      const program = { ...d.program, images: d.images.map((im) => ({ image: im.index === 0xffffffff ? null : ({} as never), srgb: im.srgb, wrap: im.wrap })), probes: [], uses: { coords: [], fresnel: false, curvature: false, bump: false } } as unknown as Program;
      const placed = new Map<string, Placement>();
      const runner = new ProgramRunner(
        program,
        d.images.map((im) => (scene.images?.[im.index] ? pixelsOf(scene.images[im.index]) : null)),
        (at, kind) => {
          const key = `${at}|${kind}`;
          if (!placed.has(key)) {
            const made = placePattern(mesh, inst.transform, kind, d.program.consts, at);
            if (made) placed.set(key, placement(made));
          }
          return placed.get(key) ?? null;
        },
      );
      const points = contractPoints(count);
      const first = items.length / (ITEM * 4);
      for (const pt of points) {
        const item = new Array<number>(ITEM * 4).fill(0);
        item.splice(0, 4, 1, r[82], 2 + k, 0);
        [pt.P, pt.N, pt.UV0, pt.UV1, pt.I, pt.T, pt.B, pt.dUVdT, pt.dUVdB].forEach((v, i) => item.splice(4 + i * 4, 3, v[0], v[1], v[2]));
        items.push(...item);
      }
      const want = new Float32Array(3);
      jobs.push({
        what: `program of material ${inst.materialId}`,
        first,
        points: points.length,
        check: (result, at, diff) => {
          runner.setPoint(points[at]);
          runner.run();
          program.outputs.forEach((o, j) => {
            want.fill(0);
            runner.read(o, want);
            const n = o.kind === 'V' || o.kind === 'VC' ? 3 : 1;
            for (let c = 0; c < n; c++) diff.add(OUTPUT_KEYS[j], at, result[(first + at) * ITEM * 4 + j * 4 + c], want[c]);
          });
        },
      });
    }
    if (r[89] > 0) {
      // The material's own pattern, at points of the part's box, each with a normal of its own and another for its projections.
      const pattern = scene.patterns!.find((x) => x.material === inst.materialId)!;
      // A fabric woven thread by thread (M5a) has no reference in the page, only the engine's: its pictures are compared (`woven`, `wovenClose`).
      if (pattern.kind === PATTERN_WOVEN) return;
      const numbers = patternNumbers(pattern).map(Math.fround);
      const recipe = recipeOf(pattern.kind, numbers, 0)!;
      const at = placement(placePattern(mesh, inst.transform, pattern.kind, patternNumbers(pattern))!);
      const lo = [Infinity, Infinity, Infinity];
      const hi = [-Infinity, -Infinity, -Infinity];
      for (let i = 0; i < mesh.positions.length; i++) {
        lo[i % 3] = Math.min(lo[i % 3], mesh.positions[i]);
        hi[i % 3] = Math.max(hi[i % 3], mesh.positions[i]);
      }
      const rnd = random(0x9e3779b9 ^ k);
      const unit = (): V => {
        const v = [2 * rnd() - 1, 2 * rnd() - 1, 2 * rnd() - 1];
        const l = Math.hypot(...v) || 1;
        return v.map((x) => Math.fround(x / l)) as V;
      };
      const points = Array.from({ length: count }, () => ({ p: lo.map((v, a) => Math.fround(v + (hi[a] - v) * rnd())) as V, ns: unit(), even: unit() }));
      const first = items.length / (ITEM * 4);
      const placedAt = r[88] + 1;
      for (const pt of points) {
        const item = new Array<number>(ITEM * 4).fill(0);
        item.splice(0, 16, 2, r[89], 0, placedAt, ...pt.p, pattern.kind, ...pt.ns, 0, ...pt.even, 0);
        items.push(...item);
      }
      jobs.push({
        what: `pattern of material ${inst.materialId} (${pattern.kind === 1 ? `wood, figure ${pattern.variant}, ${at.knots.list.length} knots` : `cloth, weave ${pattern.variant}`})`,
        first,
        points: points.length,
        check: (result, i, diff) => {
          const s = sampleAt(recipe, at, points[i].p, points[i].ns, points[i].even);
          const o = (first + i) * ITEM * 4;
          for (let c = 0; c < 3; c++) diff.add('colour', i, result[o + c], s.baseColor[c]);
          diff.add('roughness', i, result[o + 3], s.roughness);
          diff.add('roughness added', i, result[o + 4], s.roughnessAdd);
          diff.add('anisotropy', i, result[o + 5], s.anisotropy);
          // A height of hundredths of a millimetre, a slope of the same over a step of two hundredths: by their own size.
          diff.add('height × 100', i, result[o + 6] * 100, s.height * 100);
          diff.add('with a grain', i, result[o + 7] % 2, s.tangent ? 1 : 0);
          diff.add('with a slope', i, Math.floor(result[o + 7] / 2), s.slope ? 1 : 0);
          if (s.tangent) for (let c = 0; c < 3; c++) diff.add('grain', i, result[o + 8 + c], s.tangent[c]);
          if (s.slope) for (let c = 0; c < 3; c++) diff.add('slope', i, result[o + 12 + c], s.slope[c]);
        },
      });
    }
  });
  if (jobs.length === 0) return out;
  const result = await probe(device, scene, Float32Array.from(items));
  for (const job of jobs) {
    const diff = new Differences();
    for (let i = 0; i < job.points; i++) job.check(result, i, diff);
    out.push(diff.done(job.what, job.points));
  }
  return out;
}
