// The GPU tracer's device and its renders (phase G1): WebGPU compute, no library. A render is the same sums the CPU engines
// hand out (RGBA premultiplied, `samples` a pixel), so everything after it (exposure, curve, adjustments, files) is shared.
// The image is made by bands and few samples at a time, so that no dispatch is long enough for the driver to stop it and
// the desktop stays usable: the work of each is set by what the one before took.

import { packScene, type GpuScene } from './scene';
import { GROUP, WGSL } from './wgsl';

/** What a dispatch is aimed to take, ms (Windows resets a driver after 2 s). */
const TARGET_MS = 60;

// WebGPU's flags (their values are the standard's; TypeScript's library has the types but not these constants).
const MAP_READ = 0x1;
const COPY_SRC = 0x4;
const COPY_DST = 0x8;
const UNIFORM = 0x40;
const STORAGE = 0x80;
const MAP_MODE_READ = 0x1;

export interface GpuRender {
  sum: Float32Array;
  samples: number;
  seconds: number;
}

export interface GpuRenderOptions {
  samples: number;
  /** 0 or absent: no limit. */
  maxSeconds?: number;
  signal?: AbortSignal;
  onProgress?(samples: number, seconds: number): void;
}

export class GpuTracer {
  private constructor(
    private readonly device: GPUDevice,
    private readonly pipeline: GPUComputePipeline,
    /** The graphics card, as the browser names it. */
    readonly name: string,
  ) {}

  /** A tracer on this computer's graphics card, or null: no WebGPU, no card (a software adapter is the CPU's work, slower), or a shader it refuses. */
  static async open(opts: { software?: boolean } = {}): Promise<GpuTracer | null> {
    const gpu = typeof navigator === 'undefined' ? undefined : navigator.gpu;
    if (!gpu) return null;
    try {
      const adapter = await gpu.requestAdapter({ powerPreference: 'high-performance' });
      if (!adapter || (adapter.info.isFallbackAdapter && !opts.software)) return null;
      // Big models and big images: as much as the card binds.
      const { maxStorageBufferBindingSize, maxBufferSize } = adapter.limits;
      const device = await adapter.requestDevice({ requiredLimits: { maxStorageBufferBindingSize, maxBufferSize } });
      const pipeline = await device.createComputePipelineAsync({ layout: 'auto', compute: { module: device.createShaderModule({ code: WGSL }), entryPoint: 'main' } });
      const i = adapter.info;
      return new GpuTracer(device, pipeline, i.description || [i.vendor, i.architecture].filter(Boolean).join(' ') || 'GPU');
    } catch (err) {
      console.warn(`gpu: ${err instanceof Error ? err.message : String(err)}`);
      return null;
    }
  }

  /** Renders a scene without gaps (`gpuGaps`). Throws when it does not fit the card or the card is lost; an AbortError when stopped. */
  async render(scene: GpuScene, opts: GpuRenderOptions): Promise<GpuRender> {
    const d = this.device;
    const p = packScene(scene);
    const bytes = p.width * p.height * 16;
    const largest = Math.max(bytes, p.tris.byteLength, p.nodes.byteLength);
    if (largest > Math.min(d.limits.maxStorageBufferBindingSize, d.limits.maxBufferSize)) throw new Error(`the scene needs a buffer of ${Math.ceil(largest / 2 ** 20)} MB`);
    const made: GPUBuffer[] = [];
    const buffer = (size: number, usage: number) => {
      const b = d.createBuffer({ size, usage });
      made.push(b);
      return b;
    };
    const filled = (data: ArrayBuffer | Float32Array<ArrayBuffer>, usage: number) => {
      const b = buffer(data.byteLength, usage | COPY_DST);
      d.queue.writeBuffer(b, 0, data);
      return b;
    };
    d.pushErrorScope('validation');
    d.pushErrorScope('out-of-memory');
    try {
      const sums = buffer(bytes, STORAGE | COPY_SRC);
      const job = buffer(16, UNIFORM | COPY_DST);
      const group = d.createBindGroup({
        layout: this.pipeline.getBindGroupLayout(0),
        entries: [filled(p.nodes, STORAGE), filled(p.tris, STORAGE), filled(p.surfaces, STORAGE), filled(p.lights, STORAGE), filled(p.tables, STORAGE), sums, filled(p.uniforms, UNIFORM), job].map((b, binding) => ({ binding, resource: { buffer: b } })),
      });
      const t0 = performance.now();
      const seconds = () => (performance.now() - t0) / 1000;
      // The work of a dispatch, in pixel samples: grows or shrinks towards the target.
      let work = 1 << 18;
      let done = 0;
      while (done < opts.samples) {
        const count = Math.min(opts.samples - done, Math.max(1, Math.floor(work / (p.width * p.height))));
        const rows = count > 1 ? p.height : Math.min(p.height, Math.max(GROUP, Math.floor(work / p.width / GROUP) * GROUP));
        for (let row = 0; row < p.height; row += rows) {
          if (opts.signal?.aborted) throw new DOMException('aborted', 'AbortError');
          const h = Math.min(rows, p.height - row);
          d.queue.writeBuffer(job, 0, new Uint32Array([done, count, scene.render.seed >>> 0, row]));
          const e = d.createCommandEncoder();
          const c = e.beginComputePass();
          c.setPipeline(this.pipeline);
          c.setBindGroup(0, group);
          c.dispatchWorkgroups(Math.ceil(p.width / GROUP), Math.ceil(h / GROUP));
          c.end();
          const t = performance.now();
          d.queue.submit([e.finish()]);
          await d.queue.onSubmittedWorkDone();
          const ms = Math.max(0.5, performance.now() - t);
          work = Math.min(2 ** 30, Math.max(p.width * GROUP, p.width * h * count * Math.min(4, Math.max(0.25, TARGET_MS / ms))));
        }
        done += count;
        opts.onProgress?.(done, seconds());
        if (opts.maxSeconds && seconds() >= opts.maxSeconds) break;
      }
      const out = buffer(bytes, MAP_READ | COPY_DST);
      const e = d.createCommandEncoder();
      e.copyBufferToBuffer(sums, 0, out, 0, bytes);
      d.queue.submit([e.finish()]);
      await out.mapAsync(MAP_MODE_READ);
      return { sum: new Float32Array(out.getMappedRange().slice(0)), samples: done, seconds: seconds() };
    } finally {
      for (const b of made) b.destroy();
      const [memory, validation] = await Promise.all([d.popErrorScope(), d.popErrorScope()]);
      const fault = memory ?? validation;
      if (fault) throw new Error(`gpu: ${fault.message || 'out of memory'}`);
    }
  }

  dispose(): void {
    this.device.destroy();
  }
}
