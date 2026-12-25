// G20: the denoiser of an image that is on the graphics card, on the card: the engine's filter (wgsl-denoise.ts), guided by what the camera
// rays of the image meet (wgsl-guides.ts, which the session renders: tracer.ts). Only the finished image comes back to the page.
//
// It works by bands of rows, each with the halo of its filter around it, so that an image of any size takes a bounded memory and the
// rows of a band are exactly those of the whole image (as the workers' bands are, render/denoise.ts).

import { BLOCK } from '../adaptive';
import { DENOISE_PRESETS, type DenoiseBand, type DenoisePreset } from '../denoise';
import { DENOISE_GROUP, DENOISE_JOB_BYTES, DENOISE_PASSES, FILTERS, WGSL_DENOISE, type DenoisePass } from './wgsl-denoise';

/** What to denoise, and how. */
export interface DenoiseAsk {
  preset: DenoisePreset;
  /** The samples of the image; with Finish by Noise (`counts`), the most of a pixel: the sums that come back are of as many. */
  samples: number;
  /** U11b: how much of the filter's image, 0..1. */
  strength: number;
  /** E15: the guides go on through glass. */
  glass: boolean;
  /** E10: the samples of each block of the image, when they are not the same for all. */
  counts?: ArrayLike<number>;
  /** The image, when the one on the card is not it (a pass that was stopped half way left it uneven): its sums and those of the squared luminance. */
  image?: { sum: Float32Array; lum2: Float32Array };
  stopped?: () => boolean;
}

// WebGPU's flags (the standard's values).
const [MAP_READ, COPY_SRC, COPY_DST, UNIFORM, STORAGE] = [0x1, 0x4, 0x8, 0x40, 0x80];
/** The bytes a pixel of a band's guides takes: two vec4. */
export const GUIDE_BYTES = 32;
/** The pixels of a band, halo included, while the card and the width of the image allow it: some 340 MB of buffers. */
export const BAND_PIXELS = 1 << 22;
/** The offsets a uniform buffer is bound at are multiples of this (the standard's most). */
const UNIFORM_STEP = 256;

/**
 * The bands of an image: as many rows as `most` pixels hold with the halo around them (more when the image is so wide that the halo would be most of
 * a band), all of them when they fit. Null when a buffer of `bufferBytes` holds no band.
 */
export function cardBands(width: number, height: number, preset: DenoisePreset, bufferBytes: number, most = BAND_PIXELS): DenoiseBand[] | null {
  const { halo } = DENOISE_PRESETS[preset];
  const room = Math.floor(bufferBytes / GUIDE_BYTES);
  const rows = Math.floor(Math.min(room, Math.max(most, width * halo * 5)) / width);
  if (rows >= height) return [{ y0: 0, y1: height, lo: 0, hi: height }];
  const own = rows - 2 * halo;
  if (own < 1) return null;
  const n = Math.ceil(height / own);
  return Array.from({ length: n }, (_, k) => {
    const y0 = Math.floor((height * k) / n);
    const y1 = Math.floor((height * (k + 1)) / n);
    return { y0, y1, lo: Math.max(0, y0 - halo), hi: Math.min(height, y1 + halo) };
  });
}

/** Whether the sums of an image have any light (its coverage is none). */
export function hasLight(sum: ArrayLike<number>): boolean {
  for (let i = 0; i < sum.length; i += 4) if (sum[i] !== 0 || sum[i + 1] !== 0 || sum[i + 2] !== 0) return true;
  return false;
}

/** What is wrong with a denoised image, or null: numbers that are not finite, or a black image of one that was not (a driver that did not run the filter). */
export function denoisedProblem(out: Float32Array, lit: boolean): string | null {
  let light = false;
  for (let i = 0; i < out.length; i++) {
    if (!Number.isFinite(out[i]!)) return 'the graphics card denoised the image into values that are not numbers';
    if (i % 4 !== 3 && out[i] !== 0) light = true;
  }
  return lit && !light ? 'the graphics card returned an empty denoised image' : null;
}

/** The buffers of a session's denoises, kept from one to the next (a view denoises every pass) and freed with the session. */
export class Bench {
  private readonly held = new Map<string, GPUBuffer>();

  constructor(private readonly device: GPUDevice) {}

  /** The buffer `name` of at least `size` bytes: the one there is when it is big enough. */
  buffer(name: string, size: number, usage: number): GPUBuffer {
    const was = this.held.get(name);
    if (was && was.size >= size) return was;
    was?.destroy();
    const b = this.device.createBuffer({ size, usage });
    this.held.set(name, b);
    return b;
  }

  free(): void {
    for (const b of this.held.values()) b.destroy();
    this.held.clear();
  }
}

/** The filter on a card: its shaders, compiled once. */
export class CardDenoiser {
  private made: Promise<Record<DenoisePass, GPUComputePipeline>> | null = null;
  /** The shaders are there. */
  ready = false;
  private readonly layout: GPUBindGroupLayout;

  constructor(private readonly device: GPUDevice) {
    const type = (binding: number): GPUBufferBindingType => (binding === 0 ? 'uniform' : binding === 6 ? 'storage' : 'read-only-storage');
    this.layout = device.createBindGroupLayout({ entries: Array.from({ length: 7 }, (_, binding) => ({ binding, visibility: 0x4, buffer: { type: type(binding) } })) });
  }

  /** Starts compiling (once; again after a refusal). */
  prepare(): Promise<Record<DenoisePass, GPUComputePipeline>> {
    if (!this.made) {
      const module = this.device.createShaderModule({ code: WGSL_DENOISE });
      const layout = this.device.createPipelineLayout({ bindGroupLayouts: [this.layout] });
      const made = Promise.all(DENOISE_PASSES.map((entryPoint) => this.device.createComputePipelineAsync({ layout, compute: { module, entryPoint } }))).then(
        (p) => {
          this.ready = true;
          return Object.fromEntries(DENOISE_PASSES.map((name, k) => [name, p[k]])) as Record<DenoisePass, GPUComputePipeline>;
        },
      );
      made.catch(() => {
        if (this.made === made) this.made = null;
      });
      this.made = made;
    }
    return this.made;
  }

  /**
   * The denoised sums of the image in `held` (or `ask.image`), or null when `ask.stopped` says so on the way. `guides`: a buffer with the two planes of a
   * band's guides, and over how many samples their colour is.
   */
  async run(width: number, height: number, ask: DenoiseAsk, held: { image: GPUBuffer; squares: GPUBuffer }, bench: Bench, bands: readonly DenoiseBand[], guides: (band: DenoiseBand) => Promise<{ buffer: GPUBuffer; samples: number } | null>): Promise<Float32Array | null> {
    const d = this.device;
    const pipelines = await this.prepare();
    const out = new Float32Array(width * height * 4);
    const room = Math.max(...bands.map((b) => b.hi - b.lo)) * width;
    const { levels, radius } = FILTERS[ask.preset];
    const counted = ask.counts ? Math.ceil(width / BLOCK) : 0;
    const strength = Number.isFinite(ask.strength) ? Math.min(1, Math.max(0, ask.strength)) : 1;
    for (const band of bands) {
      const guided = await guides(band);
      if (!guided || ask.stopped?.()) return null;
      const rows = band.hi - band.lo;
      const pixels = rows * width;
      const own = (band.y1 - band.y0) * width * 16;
      // What the card says of the buffers and of the work is heard here, not by whoever else uses it.
      d.pushErrorScope('validation');
      d.pushErrorScope('out-of-memory');
      let back: GPUBuffer | null = null;
      let said: Promise<(GPUError | null)[]>;
      try {
        const planes = [0, 1].map((k) => bench.buffer(`light${k}`, room * 16, STORAGE | COPY_SRC));
        const page = (back = bench.buffer('back', Math.max(...bands.map((b) => b.y1 - b.y0)) * width * 16, MAP_READ | COPY_DST));
        const samplesOf = bench.buffer('counts', Math.max(4, (ask.counts?.length ?? 1) * 4), STORAGE | COPY_DST);
        if (ask.counts) d.queue.writeBuffer(samplesOf, 0, Uint32Array.from(ask.counts));
        let { image, squares } = held;
        let first = band.lo * width;
        if (ask.image) {
          [image, squares] = [bench.buffer('image', room * 16, STORAGE | COPY_DST), bench.buffer('squares', room * 4, STORAGE | COPY_DST)];
          d.queue.writeBuffer(image, 0, ask.image.sum as Float32Array<ArrayBuffer>, first * 4, pixels * 4);
          d.queue.writeBuffer(squares, 0, ask.image.lum2 as Float32Array<ArrayBuffer>, first, pixels);
          first = 0;
        }
        const steps: { pass: DenoisePass; step: number }[] = [{ pass: 'prep', step: 1 }, { pass: 'firefly', step: 1 }];
        // (With as many samples in every pixel, the pass that looks for those with few has nothing to do.)
        if (ask.counts || ask.samples < 4) steps.push({ pass: 'spread', step: 1 });
        for (let k = 0; k < levels; k++) steps.push({ pass: 'wavelet', step: 1 << k });
        steps.push({ pass: 'finish', step: 1 });
        const jobs = bench.buffer('jobs', UNIFORM_STEP * (levels + 4), UNIFORM | COPY_DST);
        const words = new ArrayBuffer(UNIFORM_STEP * steps.length);
        steps.forEach(({ step }, k) => {
          new Uint32Array(words, k * UNIFORM_STEP, 4).set([width, rows, first, band.lo]);
          new Float32Array(words, k * UNIFORM_STEP + 16, 3).set([ask.samples, 1 / guided.samples, strength]);
          new Uint32Array(words, k * UNIFORM_STEP + 28, 1)[0] = counted;
          new Int32Array(words, k * UNIFORM_STEP + 32, 2).set([step, radius]);
        });
        d.queue.writeBuffer(jobs, 0, words);
        // A submission a pass: none is long.
        steps.forEach(({ pass }, k) => {
          const group = d.createBindGroup({
            layout: this.layout,
            entries: [{ buffer: jobs, offset: k * UNIFORM_STEP, size: DENOISE_JOB_BYTES }, ...[image, squares, guided.buffer, samplesOf, planes[(k + 1) % 2]!, planes[k % 2]!].map((buffer) => ({ buffer }))].map((resource, binding) => ({ binding, resource })),
          });
          const e = d.createCommandEncoder();
          const c = e.beginComputePass();
          c.setPipeline(pipelines[pass]);
          c.setBindGroup(0, group);
          c.dispatchWorkgroups(Math.ceil(width / DENOISE_GROUP), Math.ceil(rows / DENOISE_GROUP));
          c.end();
          if (k === steps.length - 1) e.copyBufferToBuffer(planes[k % 2]!, (band.y0 - band.lo) * width * 16, page, 0, own);
          d.queue.submit([e.finish()]);
        });
      } finally {
        // (Popped in one go, whatever happened between: the scopes are the device's.)
        said = Promise.all([d.popErrorScope(), d.popErrorScope()]);
      }
      const [memory, validation] = await said;
      const fault = memory ?? validation;
      if (fault || !back) throw new Error(fault?.message || 'out of memory');
      await back.mapAsync(0x1, 0, own);
      out.set(new Float32Array(back.getMappedRange(0, own)), band.y0 * width * 4);
      back.unmap();
      if (ask.stopped?.()) return null;
    }
    return out;
  }
}
