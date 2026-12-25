// The GPU tracer's device and its renders (phase G1): WebGPU compute, no library. A render is the same sums the CPU engines
// hand out (RGBA premultiplied), so everything after it (exposure, curve, adjustments, files) is shared.
// The image is made by bands and few samples at a time, so that no dispatch is long enough for the driver to stop it and
// the desktop stays usable: the work of each is set by what the one before took.

import type { BvhReply, BvhRequest } from './bvh-worker';
import { envKey, makeEnvMap, type DecodeHdri, type EnvMap } from './environment';
import { packImages, type GpuImage } from './textures';
import { FIRST_RECORD, expandEffects, geometryJob, hasEnvMap, hasGlass, packGeometry, packScene, type GeometryJob, type GpuFeatures, type GpuScene, type PackedGeometry } from './scene';
import { specialise } from './specialise';
import { GROUP, WGSL, WGSL_GUIDES, WGSL_PLAIN } from './wgsl';
import { passFeatures, planPasses, type PassPlan } from './passes';
import { PATH_BITS } from './pass-bits';
import { photonSlots } from './caustics';
import type { BlockWork } from '../adaptive';
import { ImageTooLarge } from './errors';
import { gpuLog } from './log';
import { Bench, CardDenoiser, GUIDE_BYTES, cardBands, denoisedProblem, type DenoiseAsk } from './denoiser';
import { GUIDE_FEATURES, GUIDE_SAMPLES, guideMask, ownersTable } from './guides';
import type { DenoiseBand } from '../denoise';

/** What a dispatch is aimed to take, ms (Windows resets a driver after 2 s). */
const TARGET_MS = 60;
/** G14: the bytes of the uniform that says what a dispatch does (wgsl.ts `Step`). */
const JOB_BYTES = 64;
/** G18: a shader that takes this long to compile, ms, is told in the log. */
const SLOW_SHADER_MS = 1000;
/** G20: the samples of the guides of a view that is denoised by bands: they are made again for every denoise. */
const BANDED_GUIDE_SAMPLES = 8;
/** G15: the most bytes the photon maps the card holds at once take (their photons and grids). */
const MAPS_BYTES = 256 * 2 ** 20;

// WebGPU's flags (their values are the standard's; TypeScript's library has the types but not these constants).
const MAP_READ = 0x1;
const COPY_SRC = 0x4;
const COPY_DST = 0x8;
const UNIFORM = 0x40;
const STORAGE = 0x80;
const MAP_MODE_READ = 0x1;
const TEXTURE_COPY_DST = 0x2;
const TEXTURE_BINDING = 0x4;
const COMPUTE = 0x4;

/** What every pixel has: the sums of its samples. */
export interface GpuSums {
  /** RGBA, premultiplied. */
  sum: Float32Array;
  /** The squared luminance of every sample (the denoiser's variance). */
  lum2: Float32Array;
}

/** A render in progress: the scene on the card and the samples it has. */
export interface GpuSession {
  /** Adds `count` samples to every pixel and hands out all there are so far; null when `stopped` says so on the way (the samples are then uneven: the session is over). */
  pass(count: number, stopped?: () => boolean): Promise<GpuSums | null>;
  /**
   * G14 (E10): adds to each of the blocks of `work` (render/adaptive.ts `BlockWork`: the block, the sample its pixels start at, how many samples)
   * and hands out all the sums there are; the photon map of sample j of the pass is the one of `iteration + j`. Null when `stopped` says so.
   */
  blocks(work: readonly BlockWork[], iteration: number, stopped?: () => boolean): Promise<GpuSums | null>;
  /** G14: the planes of the passes asked for at `begin`, as the card holds them (render/gpu/passes.ts `resolvePasses` reads them); null without any. */
  passes(): Promise<Float32Array | null>;
  /** The planes' layout. */
  readonly plan: PassPlan;
  /**
   * G20: the image as the engine's denoiser leaves it (render/gpu/denoiser.ts), as the sums of `ask.samples` samples: of the samples the card has, or of
   * `ask.image`. Null when `ask.stopped` says so. It waits for its shaders when they are not there; not to be asked while a pass is on its way.
   */
  denoise(ask: DenoiseAsk): Promise<Float32Array | null>;
  /** G20: the shaders of `denoise` are there: it starts at once (or fails at once, when the card refused one). */
  readonly denoiseReady: boolean;
  /** G20, for the checks: the guides of the whole image over `samples` samples, their two planes (wgsl-guides.ts). */
  guides(samples: number, glass: boolean): Promise<Float32Array>;
  /** Frees the card's memory. */
  end(): void;
}

/** Something on the card that sessions share. */
interface Held {
  users: number;
  /** Another one took its place: freed with its last user. */
  old: boolean;
  free(): void;
}

/**
 * What is wrong with the sums a card gave back after `samples` samples, or null when they can be an image: a value that
 * is not a number (the shader drops a sample that is not finite, so one can only come from a driver that computes it
 * wrongly), or pixels whose samples were not computed. G18: the shader says that in `lum2`, which it never leaves at zero:
 * an image of zeros is one (an animation's frame with nothing in it over a transparent background), if every pixel was.
 */
export function gpuSumsProblem({ sum, lum2 }: GpuSums, samples: number): string | null {
  let notFinite = 0;
  for (let i = 0; i < sum.length; i++) if (!Number.isFinite(sum[i]!)) notFinite++;
  if (notFinite > 0) return `the graphics card computed ${notFinite} values that are not numbers (its driver gets the shader wrong)`;
  if (samples <= 0) return null;
  let left = 0;
  for (let i = 0; i < lum2.length; i++) if (lum2[i] === 0) left++;
  if (left === 0) return null;
  return left === lum2.length ? 'the graphics card returned an empty image (its driver did not run the shader)' : `the graphics card left ${left} pixels without samples (its driver did not run the shader for them)`;
}

/** G17: what `begin` throws, asked not to wait, when a shader the scene needs is still compiling: `ready` resolves when it can be begun (and rejects when the card refuses the shader). */
export class ShaderPending extends Error {
  constructor(readonly ready: Promise<unknown>) {
    super('the shader of the scene is compiling');
  }
}

/** One user less. */
function release(h: Held): void {
  if (--h.users <= 0 && h.old) h.free();
}

/** Another takes its place. */
function retire(h: Held | null): void {
  if (!h) return;
  h.old = true;
  h.users++;
  release(h);
}

/** The parts of a scene on the card. */
interface HeldGeometry extends Held {
  key: string;
  bounds: Pick<PackedGeometry, 'lo' | 'hi' | 'edgesOf' | 'uvsOf' | 'bendsOf' | 'moving' | 'tlas'>;
  nodes: GPUBuffer;
  tris: GPUBuffer;
  edges: GPUBuffer;
}

/** G4: the environment's image on the card (`map` null: a black one). */
interface HeldEnvironment extends Held {
  key: unknown;
  map: EnvMap | null;
  texture: GPUTexture;
}

/** G5: the texture images on the card. */
interface HeldImages extends Held {
  key: string;
  texels: GPUBuffer;
}

/** The images of a mesh key (src/io/rsb.ts: the last thing it names); '': not known. */
const imagesKey = (meshKey: string): string => /\|textures:.+$/.exec(meshKey)?.[0] ?? '';

/** G13: the photon passes' entry points (G15: and the counting sort of their grids). */
interface PhotonPipelines {
  clear: GPUComputePipeline;
  trace: GPUComputePipeline;
  scan: GPUComputePipeline;
  sort: GPUComputePipeline;
}

const FEATURES = ['ENV_MAP', 'PLATE', 'EMIT', 'LINKS', 'SHAPES', 'TEXTURES', 'PASSABLE', 'GLASS', 'PROGRAMS', 'SEE_PROGRAMS', 'PATTERNS', 'WOVEN', 'FILM', 'MEDIA', 'NESTED', 'IES', 'HIDDEN', 'PANORAMA', 'LENS', 'PANE', 'SECTION', 'WEATHER', 'FLOORWET', 'CATCHER', 'EFFECTS', 'CAUSTICS', 'MOTION', 'INSTANCED', 'VOLUMES', 'STRANDS', 'PINS', 'PORTALS', 'GLASS_LOBE', 'GLASS_BUDGET', 'GLASS_CLAMP', 'PASSES', 'SPLIT'] as const satisfies readonly (keyof GpuFeatures)[];

export class GpuTracer {
  /** The card was lost (a driver reset, the computer slept): nothing renders on it any more. */
  lost = false;
  /** G4, for the checks: features the shader is compiled without, whatever the scene asks (a picture that must then differ). */
  without: readonly (keyof GpuFeatures)[] = [];
  /** G6, for the checks: the shader with everything, as a scene whose own is being compiled gets it. */
  everything = false;
  private held: HeldGeometry | null = null;
  private worker: Worker | null = null;
  private jobs = new Map<number, { done(r: BvhReply): void; failed(e: Error): void }>();
  private jobSeq = 0;
  private packing: { key: string; made: Promise<PackedGeometry> } | null = null;
  private images: HeldImages | null = null;
  private environment: HeldEnvironment | null = null;
  private reading: { key: unknown; made: Promise<EnvMap | null> } | null = null;
  /** A pipeline for each set of features the scenes have asked for. */
  private readonly pipelines = new Map<string, Promise<GPUComputePipeline>>();
  /** G6: those that are compiled. */
  private readonly ready = new Map<string, { on: readonly (keyof GpuFeatures)[]; pipeline: GPUComputePipeline }>();
  /** G17: the pipelines that are there, by their key (the photons' and the blocks' too). */
  private readonly settled = new Set<string>();
  /** G14: the features of the last scene begun: what a pass's shader is compiled ahead of time on (the passes are the one thing a Render adds). */
  private lastFeatures: Partial<GpuFeatures> = {};
  /** G14: renders and warm-ups waiting for a shader of passes to compile (the person is told while there are any). */
  private waiting = 0;
  /** G14: told when the shader a render or a warm-up waits for starts compiling (true) and when none is left (false). */
  onPreparing: ((on: boolean) => void) | null = null;
  /** G17: told when the card is lost by itself (a driver reset, the computer slept): it can be opened again. */
  onLost: ((message: string) => void) | null = null;

  /** True while something that was asked for waits for a shader to compile. */
  get preparing(): boolean {
    return this.waiting > 0;
  }

  private async announced<T>(p: Promise<T>): Promise<T> {
    if (++this.waiting === 1) this.onPreparing?.(true);
    try {
      return await p;
    } finally {
      if (--this.waiting === 0) this.onPreparing?.(false);
    }
  }

  /**
   * G14: starts compiling, in the background, the shader a Render of the last scene with `passes` (a mask of `RNDR.passes`) will need, so
   * that it is ready by the time Render is pressed. A set that is compiled or compiling is not compiled again (the render waits for the
   * same promise). Resolves when it is ready; never rejects.
   */
  prepare(passes: number): Promise<void> {
    const features = { ...this.lastFeatures, ...passFeatures(passes) };
    if (this.compiled(features)) return Promise.resolve();
    return this.announced(this.pipeline(features)).then(
      () => undefined,
      () => undefined,
    );
  }

  private constructor(
    private readonly device: GPUDevice,
    private readonly layout: GPUBindGroupLayout,
    /** The graphics card, as the browser names it. */
    readonly name: string,
    /** Starts render/gpu/bvh-worker.ts; null: the BVH is made in this thread. */
    private readonly spawn: (() => Worker) | null,
    private readonly decode: DecodeHdri | null,
  ) {
    this.denoiser = new CardDenoiser(device);
    void device.lost.then((info) => {
      this.lost = true;
      if (info.reason !== 'destroyed') this.onLost?.(info.message);
    });
  }

  /** A tracer on this computer's graphics card, or null (and the log says why): no WebGPU, no card (a software adapter is the CPU's work, slower), or one that gives no device. */
  static async open(opts: { software?: boolean; spawn?: () => Worker; decode?: DecodeHdri } = {}): Promise<GpuTracer | null> {
    const gpu = typeof navigator === 'undefined' ? undefined : navigator.gpu;
    const none = (why: string): null => (gpuLog(`no graphics card to render on: ${why}`, true), null);
    if (!gpu) return none('this browser has no WebGPU');
    try {
      const adapter = await gpu.requestAdapter({ powerPreference: 'high-performance' });
      if (!adapter) return none('WebGPU offers none');
      if (adapter.info.isFallbackAdapter && !opts.software) return none(`WebGPU offers only its software one (${adapter.info.description || adapter.info.vendor})`);
      // Big models and big images: as much as the card binds.
      const { maxStorageBufferBindingSize, maxBufferSize } = adapter.limits;
      const device = await adapter.requestDevice({ requiredLimits: { maxStorageBufferBindingSize, maxBufferSize } });
      const buffer = (binding: number, type: GPUBufferBindingType): GPUBindGroupLayoutEntry => ({ binding, visibility: COMPUTE, buffer: { type } });
      const image = (binding: number): GPUBindGroupLayoutEntry => ({ binding, visibility: COMPUTE, texture: { sampleType: 'unfilterable-float' } });
      const layout = device.createBindGroupLayout({
        entries: [...[0, 1, 2, 3, 4, 9].map((b) => buffer(b, 'read-only-storage')), buffer(5, 'storage'), buffer(8, 'storage'), buffer(6, 'uniform'), buffer(7, 'uniform'), image(10), image(11)],
      });
      const i = adapter.info;
      const name = i.description || [i.vendor, i.architecture].filter(Boolean).join(' ') || 'GPU';
      gpuLog(`the card is ${name} (buffers of ${Math.floor(Math.min(maxStorageBufferBindingSize, maxBufferSize) / 2 ** 20)} MB)`);
      return new GpuTracer(device, layout, name, opts.spawn ?? null, opts.decode ?? null);
    } catch (err) {
      return none(err instanceof Error ? err.message : String(err));
    }
  }

  private readonly modules = new Map<string, GPUShaderModule>();

  /** G17: the shader written for a set of features (specialise.ts: with the others' code in it, Direct3D's compiler takes minutes). G14: from the source without the passes' code when it has none of them. */
  private moduleFor(on: readonly (keyof GpuFeatures)[]): GPUShaderModule {
    const key = on.join();
    let m = this.modules.get(key);
    if (!m) this.modules.set(key, (m = this.device.createShaderModule({ code: specialise(on.includes('PASSES') || on.includes('SPLIT') ? WGSL : WGSL_PLAIN, on) })));
    return m;
  }

  /** G17: a shader that compiles, `made` of `all`: known to be there when it is. G18: one that is refused is not kept, so that the next who needs it asks again. */
  private watch<T>(made: Promise<T>, all: Map<string, Promise<T>>, key: string, settled: string): void {
    const t = performance.now();
    made.then(
      () => {
        this.settled.add(settled);
        const ms = performance.now() - t;
        if (ms >= SLOW_SHADER_MS) gpuLog(`a shader took ${(ms / 1000).toFixed(1)} s to compile (${settled || 'plain'})`);
      },
      () => {
        if (all.get(key) === made) all.delete(key);
      },
    );
  }

  /** The shader for a scene with `features`, compiled the first time one asks for it. */
  private pipeline(features: Partial<GpuFeatures>, entry: 'main' | 'blocks' = 'main'): Promise<GPUComputePipeline> {
    const on = this.features(features);
    const key = entry === 'main' ? on.join() : `${entry}:${on.join()}`;
    let p = this.pipelines.get(key);
    if (!p) {
      p = this.device.createComputePipelineAsync({ layout: this.device.createPipelineLayout({ bindGroupLayouts: [this.layout] }), compute: { module: this.moduleFor(on), entryPoint: entry } });
      this.pipelines.set(key, p);
      this.watch(p, this.pipelines, key, key);
      if (entry === 'main') p.then((pipeline) => this.ready.set(key, { on, pipeline })).catch(() => {});
    }
    return p;
  }

  /** G13: the photon passes of a scene's shader (empty the grid, trace the photons): the same constants as its own, other entry points. */
  private readonly photonPipelines = new Map<string, Promise<PhotonPipelines>>();

  private photons(features: Partial<GpuFeatures>): Promise<PhotonPipelines> {
    const on = this.features(features);
    const key = on.join();
    let p = this.photonPipelines.get(key);
    if (!p) {
      const make = (entryPoint: string) => this.device.createComputePipelineAsync({ layout: this.device.createPipelineLayout({ bindGroupLayouts: [this.layout] }), compute: { module: this.moduleFor(on), entryPoint } });
      p = Promise.all([make('photonClear'), make('photonTrace'), make('photonScan'), make('photonSort')]).then(([clear, trace, scan, sort]) => ({ clear, trace, scan, sort }));
      this.photonPipelines.set(key, p);
      this.watch(p, this.photonPipelines, key, `photons:${key}`);
    }
    return p;
  }

  /** G20: the shaders of the guides of the denoiser, by the features of the scene that change them, and the denoiser's. */
  private readonly guidePipelines = new Map<string, Promise<GPUComputePipeline>>();
  private readonly denoiser: CardDenoiser;

  private guideKey(features: Partial<GpuFeatures>): (keyof GpuFeatures)[] {
    return [...GUIDE_FEATURES.filter((k) => features[k] && !this.without.includes(k)), 'PASSES'];
  }

  private guide(features: Partial<GpuFeatures>): Promise<GPUComputePipeline> {
    const on = this.guideKey(features);
    const key = on.join();
    let p = this.guidePipelines.get(key);
    if (!p) {
      const module = this.device.createShaderModule({ code: specialise(WGSL_GUIDES, on) });
      p = this.device.createComputePipelineAsync({ layout: this.device.createPipelineLayout({ bindGroupLayouts: [this.layout] }), compute: { module, entryPoint: 'guides' } });
      this.guidePipelines.set(key, p);
      this.watch(p, this.guidePipelines, key, `guides:${key}`);
    }
    return p;
  }

  private features(f: Partial<GpuFeatures>): (keyof GpuFeatures)[] {
    return FEATURES.filter((k) => (f[k] || (this.everything && k !== 'ENV_MAP' && k !== 'SEE_PROGRAMS' && k !== 'MEDIA' && k !== 'NESTED' && k !== 'SECTION' && k !== 'WEATHER' && k !== 'FLOORWET' && k !== 'EFFECTS' && k !== 'CAUSTICS' && k !== 'PASSES' && k !== 'SPLIT')) && !this.without.includes(k));
  }

  /**
   * G6: the shader of a scene if it is compiled, or one that does more: the same picture, a little slower. (What a scene
   * does not use it says in its records; only the environment's image has to be there when the shader reads one.)
   */
  private compiled(features: Partial<GpuFeatures>): GPUComputePipeline | null {
    const on = this.features(features);
    const own = this.ready.get(on.join());
    if (own || this.without.length > 0) return own?.pipeline ?? null;
    for (const r of this.ready.values()) if (on.every((f) => r.on.includes(f)) && r.on.includes('ENV_MAP') === on.includes('ENV_MAP') && r.on.includes('CAUSTICS') === on.includes('CAUSTICS') && r.on.includes('PASSES') === on.includes('PASSES') && r.on.includes('SPLIT') === on.includes('SPLIT')) return r.pipeline;
    return null;
  }

  private texture(width: number, height: number, format: GPUTextureFormat, data: ArrayBufferView<ArrayBuffer> | null, bytesPerPixel: number): GPUTexture {
    const t = this.device.createTexture({ size: [width, height], format, usage: TEXTURE_BINDING | TEXTURE_COPY_DST });
    if (data) this.device.queue.writeTexture({ texture: t }, data, { bytesPerRow: width * bytesPerPixel }, [width, height]);
    return t;
  }

  /** The largest buffer the card binds. */
  private get most(): number {
    const { maxStorageBufferBindingSize, maxBufferSize } = this.device.limits;
    return Math.min(maxStorageBufferBindingSize, maxBufferSize);
  }

  /** Throws when the card has no buffer of `bytes` for a scene's parts or images. */
  private fits(bytes: number): void {
    if (bytes > this.most) throw new Error(`the scene needs a buffer of ${Math.ceil(bytes / 2 ** 20)} MB`);
  }

  /** G18: whether the card has room for an image of `pixels` with the passes of the mask `passes`. */
  takes(pixels: number, passes: number): boolean {
    return pixels * (1 + planPasses(passes).slots) * 16 <= this.most;
  }

  /** The parts of a scene with their BVH, made in the worker when there is one. */
  private async pack(job: GeometryJob, meshKey: string): Promise<PackedGeometry> {
    if (!this.spawn) return packGeometry(job);
    const r = await this.ask(this.spawn, (id) => ({ id, meshKey, job }));
    if (!('geometry' in r)) throw new Error('the worker answered something else');
    return r.geometry;
  }

  /** G5: the images with their pyramids. */
  private async packImages(images: GpuImage[]): Promise<Uint32Array<ArrayBuffer>> {
    if (!this.spawn) return packImages(images);
    const r = await this.ask(this.spawn, (id) => ({ id, images }));
    if (!('texels' in r)) throw new Error('the worker answered something else');
    return r.texels;
  }

  private ask(spawn: () => Worker, request: (id: number) => BvhRequest): Promise<BvhReply> {
    if (!this.worker) {
      this.worker = spawn();
      this.worker.onmessage = ({ data }: MessageEvent<BvhReply>) => {
        this.jobs.get(data.id)?.done(data);
        this.jobs.delete(data.id);
      };
      this.worker.onerror = (e) => {
        for (const j of this.jobs.values()) j.failed(new Error(e.message || 'the BVH worker failed'));
        this.jobs.clear();
        this.worker?.terminate();
        this.worker = null;
      };
    }
    const id = ++this.jobSeq;
    return new Promise<BvhReply>((done, failed) => {
      this.jobs.set(id, { done, failed });
      this.worker!.postMessage(request(id));
    });
  }

  /** The scene's parts on the card: the ones that are there when they are the same, else `p`'s. */
  private geometry(key: string, p: PackedGeometry | null): HeldGeometry {
    let g = this.held;
    if (p || !g) {
      if (!p) throw new Error('no geometry');
      this.fits(Math.max(p.tris.byteLength, p.nodes.byteLength, p.edges.byteLength));
      const put = (data: ArrayBuffer | Float32Array<ArrayBuffer>) => {
        const b = this.device.createBuffer({ size: data.byteLength, usage: STORAGE | COPY_DST });
        this.device.queue.writeBuffer(b, 0, data);
        return b;
      };
      retire(g);
      const [nodes, tris, edges] = [put(p.nodes), put(p.tris), put(p.edges)];
      g = this.held = { key, bounds: { lo: p.lo, hi: p.hi, edgesOf: p.edgesOf, uvsOf: p.uvsOf, bendsOf: p.bendsOf, moving: p.moving, tlas: p.tlas }, nodes, tris, edges, users: 0, old: false, free: () => [nodes, tris, edges].forEach((b) => b.destroy()) };
    }
    g.users++;
    return g;
  }

  /** G5: the images on the card: the ones that are there when they are the same, else `texels`. */
  private imagesOn(key: string, texels: Uint32Array<ArrayBuffer> | null): HeldImages {
    let h = this.images;
    if (!h || key === '' || h.key !== key) {
      if (!texels) throw new Error('no images');
      this.fits(texels.byteLength);
      retire(h);
      const buffer = this.device.createBuffer({ size: texels.byteLength, usage: STORAGE | COPY_DST });
      this.device.queue.writeBuffer(buffer, 0, texels);
      h = this.images = { key, texels: buffer, users: 0, old: false, free: () => buffer.destroy() };
    }
    h.users++;
    return h;
  }

  /** G4: a scene's environment image, read once however many sessions ask for it. */
  private async readEnvironment(key: unknown, scene: GpuScene): Promise<{ map: EnvMap | null }> {
    let reading = this.reading;
    if (!reading || reading.key !== key) reading = this.reading = { key, made: makeEnvMap(scene, this.decode) };
    try {
      return { map: await reading.made };
    } finally {
      if (this.reading === reading) this.reading = null;
    }
  }

  /** G4: that image on the card: the one that is there when it is the same, else `made`. */
  private environmentOn(key: unknown, made: { map: EnvMap | null } | null): HeldEnvironment {
    let e = this.environment;
    if (!e || e.key !== key) {
      if (!made) throw new Error('no environment image');
      const { map } = made;
      retire(e);
      const texture = this.texture(map?.width ?? 1, map?.height ?? 1, 'rgba32float', map?.rgba ?? null, 16);
      // The pixels are on the card: what is kept is what `packScene` reads.
      e = this.environment = { key, map: map && { ...map, rgba: new Float32Array(0) }, texture, users: 0, old: false, free: () => texture.destroy() };
    }
    e.users++;
    return e;
  }

  /**
   * Puts a scene without gaps (`gpuGaps`) on the card; `meshKey`: equal keys, equal meshes ('': not known). Throws when it does not fit.
   * `blocks`: it will be asked for blocks (Finish by Noise), whose shader is then compiled with the others. `wait: false` (G17): throws `ShaderPending`
   * at once when a shader is still compiling, for who has another engine to show the picture meanwhile. `denoise` (G20): it will be asked to denoise: the
   * shaders of that start compiling once the scene's own are there (nothing waits for them here).
   */
  async begin(page: GpuScene, pageKey = '', opts: { passes?: number; blocks?: boolean; wait?: boolean; denoise?: boolean } = {}): Promise<GpuSession> {
    const d = this.device;
    // G12: what the engine prepared of the effects is among the parts (the weather's meshes, the particles), and in their key.
    const scene = expandEffects(page);
    const meshKey = scene.fx && pageKey !== '' ? `${pageKey}|fx:${scene.fx.key}` : pageKey;
    const pixels = scene.render.width * scene.render.height;
    // G14: the passes asked for, in planes after the sums (and the photons).
    const plan = planPasses(opts.passes ?? 0);
    if (!this.takes(pixels, plan.mask)) throw new ImageTooLarge(pixels * (1 + plan.slots) * 16);
    const geometryOf = geometryJob(scene);
    const key = `${meshKey}|${JSON.stringify([geometryOf.uvs.indexOf(true) < 0 ? 0 : geometryOf.uvs, geometryOf.bends.indexOf(true) < 0 ? 0 : geometryOf.bends, geometryOf.instances.map((i, k) => [i.mesh, geometryOf.bevel[k] || geometryOf.curvature[k], geometryOf.instanced[k], ...i.transform, ...(geometryOf.moving[k] ?? [])])])}`;
    const same = () => meshKey !== '' && this.held?.key === key;
    const lit = hasEnvMap(scene) ? envKey(scene) : null;
    let packed: PackedGeometry | null = null;
    let image: { map: EnvMap | null } | null = null;
    const pictures = scene.images ?? [];
    const pictureKey = imagesKey(pageKey);
    let texels: Uint32Array<ArrayBuffer> | null = null;
    // G6: a file of its own, for the scenes with glass only.
    const clear = hasGlass(scene) ? (await import('./glass-tables')).glassTables() : undefined;
    // What is not on the card is made ready. While it waits for one thing another session may put something else in the
    // place of what was there: it looks again after each, and from the last look on nothing waits.
    for (;;) {
      if (this.lost) throw new Error('the graphics card was lost');
      if (!packed && !same()) {
        // A view that moves while a big model is being made ready asks for the same parts again: they are made once.
        if (meshKey === '' || this.packing?.key !== key) this.packing = { key, made: this.pack(geometryOf, meshKey) };
        const { made: making } = this.packing;
        try {
          packed = await making;
        } finally {
          if (this.packing?.made === making) this.packing = null;
        }
      } else if (lit !== null && !image && this.environment?.key !== lit) image = await this.readEnvironment(lit, scene);
      else if (pictures.length > 0 && !texels && (pictureKey === '' || this.images?.key !== pictureKey)) texels = await this.packImages(pictures);
      else break;
    }
    if (same()) packed = null;
    const made: (GPUBuffer | GPUTexture)[] = [];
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
    // The scopes open and close in one go: two sessions may begin at once.
    d.pushErrorScope('validation');
    d.pushErrorScope('out-of-memory');
    let geo: HeldGeometry | null = null;
    let env: HeldEnvironment | null = null;
    let held: HeldImages | null = null;
    const letGo = () => [geo, env, held].forEach((h) => h && release(h));
    try {
      geo = this.geometry(key, packed);
      if (lit !== null) env = this.environmentOn(lit, image);
      if (pictures.length > 0) held = this.imagesOn(pictureKey, texels);
    } catch (err) {
      void d.popErrorScope();
      void d.popErrorScope();
      letGo();
      throw err;
    }
    let over = false;
    // G20: what the denoises of the session use.
    const bench = new Bench(d);
    const end = () => {
      if (over) return;
      over = true;
      bench.free();
      made.splice(0).forEach((b) => b.destroy());
      letGo();
    };
    const [parts, sky, pics] = [geo, env, held];
    // The scene's records and the render's own buffers.
    const lay = () => {
      const p = packScene(scene, parts.bounds, sky?.map, clear);
      const texture = (...of: Parameters<GpuTracer['texture']>) => {
        const t = this.texture(...of);
        made.push(t);
        return t;
      };
      const none = sky && p.plate ? null : texture(1, 1, 'rgba8unorm', null, 4);
      const plate = p.plate ? texture(p.plate.width, p.plate.height, 'rgba8unorm', p.plate.data as Uint8Array<ArrayBuffer>, 4) : none!;
      // G13: the photons of a pass go after the pixels' sums (4 vec4 each), the heads of their grid after the pixels' variances.
      // G15: the maps of `slots` passes at once, one after the other.
      const caustics = p.caustics;
      const slots = caustics ? photonSlots(caustics.photons, caustics.buckets, Math.min(MAPS_BYTES, this.most - (1 + plan.slots) * pixels * 16)) : 1;
      // G15: the photons as traced (4 vec4 each), sorted (4 more), and a slot's buckets' starts, end and cursors.
      const planesAt = pixels + (caustics?.photons ?? 0) * 8 * slots;
      if ((planesAt + plan.slots * pixels) * 16 > this.most) throw new ImageTooLarge((planesAt + plan.slots * pixels) * 16);
      const sums = buffer((planesAt + plan.slots * pixels) * 16, STORAGE | COPY_SRC);
      const lum2 = buffer((pixels + (caustics ? (2 * caustics.buckets + 1) * slots : 0)) * 4, STORAGE | COPY_SRC);
      const out = buffer(pixels * 20, MAP_READ | COPY_DST);
      const job = buffer(JOB_BYTES, UNIFORM | COPY_DST);
      // G14: the list of blocks of an adaptive pass is after the tables (3 numbers each: the block, the sample its pixels start at, how many).
      const blockCount = Math.ceil(p.width / GROUP) * Math.ceil(p.height / GROUP);
      // G20: whose each drop and each mote is, for the guides, after the list.
      const owners = ownersTable(scene.fx?.owners, scene.fxPlan, FIRST_RECORD);
      const listAt = p.tables.length;
      const ownersAt = owners ? listAt + blockCount * 3 : 0;
      const tablesBuffer = buffer(p.tables.byteLength + blockCount * 12 + (owners?.byteLength ?? 0), STORAGE | COPY_DST);
      d.queue.writeBuffer(tablesBuffer, 0, p.tables);
      if (owners) d.queue.writeBuffer(tablesBuffer, ownersAt * 4, owners);
      const buffers = [parts.nodes, parts.tris, filled(p.surfaces, STORAGE), pics?.texels ?? buffer(4, STORAGE), tablesBuffer, sums, filled(p.uniforms, UNIFORM), job, lum2, parts.edges];
      const views = [sky?.texture ?? none!, plate].map((t) => t.createView());
      // (G20: the guides are written where the image's sums are, in a buffer of their own.)
      const grouped = (into: GPUBuffer): GPUBindGroup =>
        d.createBindGroup({
          layout: this.layout,
          entries: [...buffers.map((b, binding) => ({ binding, resource: { buffer: binding === 5 ? into : b } })), ...views.map((resource, k) => ({ binding: 10 + k, resource }))],
        });
      return { p, caustics, slots, planesAt, sums, lum2, out, job, tablesBuffer, listAt, ownersAt, grouped, group: grouped(sums) };
    };
    let laid: ReturnType<typeof lay>;
    try {
      laid = lay();
    } catch (err) {
      // G18: what was put on the card by then is freed, and the scopes closed: the next session's errors are its own.
      void d.popErrorScope();
      void d.popErrorScope();
      end();
      throw err;
    }
    const { p, caustics, slots, planesAt, sums, lum2, out, job, tablesBuffer, listAt, ownersAt, grouped, group } = laid;
    const [memory, validation] = await Promise.all([d.popErrorScope(), d.popErrorScope()]);
    const fault = memory ?? validation;
    if (fault) {
      // What is on the card may be what does not fit: nothing of it is used again.
      if (this.held === geo) this.held = null;
      geo.old = true;
      if (env) {
        if (this.environment === env) this.environment = null;
        env.old = true;
      }
      if (held) {
        if (this.images === held) this.images = null;
        held.old = true;
      }
      end();
      throw new Error(fault.message || 'out of memory');
    }
    // G14: what the passes ask of the shader, beside what the scene does.
    const features = { ...p.features, ...passFeatures(plan.mask) };
    let pipeline: GPUComputePipeline;
    let photon: PhotonPipelines | null = null;
    try {
      this.lastFeatures = p.features;
      const own = this.pipeline(features);
      own.catch(() => {});
      // G17: every shader of the session starts compiling now, side by side.
      const key = this.features(features).join();
      const byBlocks = opts.blocks ? this.pipeline(features, 'blocks') : null;
      byBlocks?.catch(() => {});
      const photons = caustics ? this.photons(features) : null;
      photons?.catch(() => {});
      const there = this.compiled(features);
      const all = Promise.all([there ?? own, photons, byBlocks]);
      const ready = there !== null && (!photons || this.settled.has(`photons:${key}`)) && (!byBlocks || this.settled.has(`blocks:${key}`));
      if (!ready && opts.wait === false) {
        all.catch(() => {});
        throw new ShaderPending(all);
      }
      // A render that waits for its shader says so (and the one compiled ahead of it is waited for, not compiled again).
      [pipeline, photon] = await (ready ? all : this.announced(all));
    } catch (err) {
      end();
      throw err;
    }
    // G20: a shader of the denoiser the card refused: the session does not wait for it.
    let refused: Error | null = null;
    if (opts.denoise) for (const making of [this.guide(p.features), this.denoiser.prepare()]) making.catch((err: unknown) => void (refused = new Error(`the denoiser's shader is refused: ${err instanceof Error ? err.message : String(err)}`)));
    // The workgroups of a dispatch of n threads in lines of 64.
    const groupsOf = (n: number): [number, number] => {
      const g = Math.ceil(n / 64);
      const x = Math.min(g, 4096);
      return [x, Math.ceil(g / x)];
    };
    // What a dispatch is told (wgsl.ts `Step`).
    const step = (w: { sample: number; count?: number; row?: number; iteration?: number; list?: number; blocks?: number; mask?: number; mapBase?: number; maps?: number; room?: number }): Uint32Array => {
      const out = new Uint32Array(JOB_BYTES / 4);
      out.set([w.sample, w.count ?? 1, scene.render.seed >>> 0, w.row ?? 0, w.iteration ?? w.sample, w.list ?? 0, w.blocks ?? 0, w.mask ?? plan.mask, plan.albedoAt, plan.exactAt, plan.pathAt, plan.lightsAt, planesAt, w.mapBase ?? 0, w.maps ?? 1, w.room ?? slots]);
      return out;
    };
    // G15: the photon maps of the passes base .. base + maps, traced in one dispatch (their counts emptied before), and sorted by bucket.
    const tracePhotons = (base: number, maps: number): void => {
      d.queue.writeBuffer(job, 0, step({ sample: base, iteration: base, mapBase: base, maps }));
      const [cx, cy] = groupsOf((2 * caustics!.buckets + 1) * maps);
      const [tx, ty] = groupsOf(caustics!.photons * maps);
      const e = d.createCommandEncoder();
      const c = e.beginComputePass();
      c.setBindGroup(0, group);
      c.setPipeline(photon!.clear);
      c.dispatchWorkgroups(cx, cy);
      c.setPipeline(photon!.trace);
      c.dispatchWorkgroups(tx, ty);
      c.setPipeline(photon!.scan);
      c.dispatchWorkgroups(maps);
      c.setPipeline(photon!.sort);
      c.dispatchWorkgroups(tx, ty);
      c.end();
      d.queue.submit([e.finish()]);
    };
    // The work of a dispatch, in pixel samples: grows or shrinks towards the target.
    let work = 1 << 18;
    // G14: what a sample of a block of a round takes, ms (a block is 64 threads on a card of thousands).
    let blockMs = 0.05;
    let done = 0;
    // G20: a pass is on its way, or was stopped there: not every pixel has the samples it should. And whether there is any light in the last sums that were read.
    let uneven = false;
    let bright = false;
    const pass = async (total: number, stopped?: () => boolean): Promise<GpuSums | null> => {
      const last = done + total;
      uneven = true;
      // Its own shader may be there by now.
      pipeline = this.compiled(features) ?? pipeline;
      if (caustics && photon) {
        // G13: every sample has its own pass of photons (as in the engine, where each sample index is a pass): the grid is emptied, the photons traced and put in it, and the sample's paths gather them.
        // G15: `slots` passes at a time: their photons in one dispatch, then their samples (several a pixel in a dispatch, each gathering its own pass's map). As many samples as `work` says are put in the queue and waited for together.
        while (done < last) {
          const count = Math.min(last - done, Math.max(1, Math.floor(work / pixels)));
          const t = performance.now();
          for (let k = 0; k < count; ) {
            if (stopped?.()) return null;
            if (this.lost) throw new Error('the graphics card was lost');
            const base = done + k;
            const maps = Math.min(slots, count - k);
            tracePhotons(base, maps);
            // The samples of the batch: as many a dispatch as `work` takes, in bands of rows when one sample of the image is more than it.
            const per = Math.max(1, Math.min(maps, Math.floor(work / pixels)));
            const rows = work >= pixels ? p.height : Math.min(p.height, Math.max(GROUP, Math.floor(work / p.width / GROUP) * GROUP));
            for (let j = 0; j < maps; j += per) {
              for (let row = 0; row < p.height; row += rows) {
                d.queue.writeBuffer(job, 0, step({ sample: base + j, count: Math.min(per, maps - j), iteration: base + j, row, mapBase: base, maps }));
                const m = d.createCommandEncoder();
                const mc = m.beginComputePass();
                mc.setPipeline(pipeline);
                mc.setBindGroup(0, group);
                mc.dispatchWorkgroups(Math.ceil(p.width / GROUP), Math.ceil(Math.min(rows, p.height - row) / GROUP));
                mc.end();
                d.queue.submit([m.finish()]);
              }
            }
            k += maps;
          }
          await d.queue.onSubmittedWorkDone();
          const ms = Math.max(0.5, performance.now() - t);
          work = Math.min(2 ** 30, Math.max(p.width * GROUP, p.width * p.height * count * Math.min(4, Math.max(0.25, TARGET_MS / ms))));
          done += count;
        }
      }
      while (done < last) {
        const count = Math.min(last - done, Math.max(1, Math.floor(work / pixels)));
        const rows = count > 1 ? p.height : Math.min(p.height, Math.max(GROUP, Math.floor(work / p.width / GROUP) * GROUP));
        for (let row = 0; row < p.height; row += rows) {
          if (stopped?.()) return null;
          if (this.lost) throw new Error('the graphics card was lost');
          const h = Math.min(rows, p.height - row);
          d.queue.writeBuffer(job, 0, step({ sample: done, count, iteration: done, row }));
          const e = d.createCommandEncoder();
          const c = e.beginComputePass();
          c.setPipeline(pipeline);
          c.setBindGroup(0, group);
          // A whole number of groups: the last band's extra rows are out of the image and do nothing.
          c.dispatchWorkgroups(Math.ceil(p.width / GROUP), Math.ceil(h / GROUP));
          c.end();
          const t = performance.now();
          d.queue.submit([e.finish()]);
          await d.queue.onSubmittedWorkDone();
          const ms = Math.max(0.5, performance.now() - t);
          work = Math.min(2 ** 30, Math.max(p.width * GROUP, p.width * h * count * Math.min(4, Math.max(0.25, TARGET_MS / ms))));
        }
        done += count;
      }
      return read();
    };
    // The sums so far, on the page.
    const read = async (): Promise<GpuSums> => {
      const e = d.createCommandEncoder();
      e.copyBufferToBuffer(sums, 0, out, 0, pixels * 16);
      e.copyBufferToBuffer(lum2, 0, out, pixels * 16, pixels * 4);
      d.queue.submit([e.finish()]);
      await out.mapAsync(MAP_MODE_READ);
      const all = out.getMappedRange().slice(0);
      out.unmap();
      if (this.lost) throw new Error('the graphics card was lost');
      const got: GpuSums = { sum: new Float32Array(all, 0, pixels * 4), lum2: new Float32Array(all, pixels * 16, pixels) };
      // A card whose driver computes the shader wrongly (an Android tablet's showed a grey image) must not pass for a
      // render: its image is refused, and the CPU renders it, saying why.
      const wrong = gpuSumsProblem(got, done);
      if (wrong) throw new Error(wrong);
      uneven = false;
      bright = got.sum.some((v) => v !== 0);
      return got;
    };
    // G14: the planes of the passes, on the page (the albedo and the exact passes are the first round's; the paths' go on).
    const planes = async (): Promise<Float32Array | null> => {
      if (plan.slots === 0) return null;
      const bytes = plan.slots * pixels * 16;
      const copy = buffer(bytes, MAP_READ | COPY_DST);
      const e = d.createCommandEncoder();
      e.copyBufferToBuffer(sums, planesAt * 16, copy, 0, bytes);
      d.queue.submit([e.finish()]);
      await copy.mapAsync(MAP_MODE_READ);
      const all = new Float32Array(copy.getMappedRange().slice(0));
      copy.unmap();
      copy.destroy();
      if (this.lost) throw new Error('the graphics card was lost');
      return all;
    };
    // G14 (E10): the blocks of a round, a workgroup each, in dispatches of about the same time as the whole image's.
    const blocks = async (items: readonly BlockWork[], iteration: number, stopped?: () => boolean): Promise<GpuSums | null> => {
      if (items.length === 0) return read();
      uneven = true;
      const list = new Float32Array(items.length * 3);
      items.forEach((b, k) => list.set([b.block, b.first, b.count], k * 3));
      d.queue.writeBuffer(tablesBuffer, listAt * 4, list);
      const most = items.reduce((m, b) => Math.max(m, b.count), 0);
      // A dispatch is a run of the list, as many blocks as `work` pixel-samples take at the most samples of the pass.
      const run = async (start: number, n: number, sample: number, count: number, mapBase = 0, maps = 1): Promise<void> => {
        const x = Math.min(n, 4096);
        d.queue.writeBuffer(job, 0, step({ sample, count, iteration: iteration + sample, list: listAt + start * 3, blocks: n, mask: plan.mask & PATH_BITS, mapBase, maps }));
        const e = d.createCommandEncoder();
        const c = e.beginComputePass();
        c.setPipeline(blockPipeline);
        c.setBindGroup(0, group);
        c.dispatchWorkgroups(x, Math.ceil(n / x));
        c.end();
        d.queue.submit([e.finish()]);
      };
      // G14: a block's pass is an entry point of its own (wgsl.ts), compiled the first time one is asked for.
      const blockPipeline = await this.pipeline(features, 'blocks');
      const slice = (count: number): number => Math.max(1, Math.floor(work / (GROUP * GROUP * Math.max(1, count))));
      if (caustics && photon) {
        // Every sample has its own pass of photons: sample j of the pass for every block that has it. G15: `slots` passes at a time, their samples gathered in dispatches of the blocks of several samples each.
        for (let j = 0; j < most; ) {
          if (stopped?.()) return null;
          if (this.lost) throw new Error('the graphics card was lost');
          const maps = Math.min(slots, most - j);
          const t = performance.now();
          tracePhotons(iteration + j, maps);
          const per = Math.max(1, Math.min(maps, Math.floor(work / (items.length * GROUP * GROUP))));
          for (let k = 0; k < maps; k += per) {
            const c = Math.min(per, maps - k);
            for (let start = 0; start < items.length; start += slice(c)) await run(start, Math.min(slice(c), items.length - start), j + k, c, iteration + j, maps);
          }
          await d.queue.onSubmittedWorkDone();
          const ms = Math.max(0.5, performance.now() - t);
          work = Math.min(2 ** 30, Math.max(GROUP * GROUP, items.length * GROUP * GROUP * maps * Math.min(4, Math.max(0.25, TARGET_MS / ms))));
          j += maps;
        }
        return read();
      }
      // Every block at once, and as many samples of each as a dispatch takes about TARGET_MS for: the card's threads are the pixels, so a dispatch of a few blocks leaves most of it idle for as long as one of every block would take. A round that no dispatch of one sample of every block finishes in time is cut by blocks.
      for (let j = 0; j < most; ) {
        if (stopped?.()) return null;
        if (this.lost) throw new Error('the graphics card was lost');
        const units = Math.max(1, Math.floor(TARGET_MS / blockMs));
        const n = units < items.length ? units : items.length;
        const samples = Math.min(Math.max(1, Math.floor(units / n)), most - j);
        for (let start = 0; start < items.length; start += n) {
          if (stopped?.()) return null;
          const k = Math.min(n, items.length - start);
          const t = performance.now();
          await run(start, k, j, samples);
          await d.queue.onSubmittedWorkDone();
          blockMs = Math.max(0.0005, 0.5 * blockMs + (0.5 * Math.max(0.2, performance.now() - t)) / (k * samples));
        }
        j += samples;
      }
      return read();
    };
    // G20: the guides of the rows of a band, over at least `wanted` samples of the image's own camera rays: the ones there are, when they are of those rows, with the samples they lack.
    let guideWork = 1 << 18;
    let kept: { lo: number; hi: number; glass: boolean; samples: number; buffer: GPUBuffer; group: GPUBindGroup } | null = null;
    const guideRows = async (band: Pick<DenoiseBand, 'lo' | 'hi'>, wanted: number, glass: boolean, room: number, stopped: () => boolean): Promise<{ buffer: GPUBuffer; samples: number } | null> => {
      const pipeline = await this.guide(p.features);
      if (stopped()) return null;
      const rows = band.hi - band.lo;
      const size = rows * p.width;
      d.pushErrorScope('validation');
      d.pushErrorScope('out-of-memory');
      const into = bench.buffer('guides', room * GUIDE_BYTES, STORAGE | COPY_SRC);
      if (!kept || kept.buffer !== into || kept.lo !== band.lo || kept.hi !== band.hi || kept.glass !== glass) kept = { lo: band.lo, hi: band.hi, glass, samples: 0, buffer: into, group: kept?.buffer === into ? kept.group : grouped(into) };
      const faults = await Promise.all([d.popErrorScope(), d.popErrorScope()]);
      const fault = faults[0] ?? faults[1];
      if (fault) throw new Error(fault.message || 'out of memory');
      const mine = kept;
      while (mine.samples < wanted) {
        const count = Math.min(wanted - mine.samples, Math.max(1, Math.floor(guideWork / size)));
        const high = count > 1 ? rows : Math.min(rows, Math.max(GROUP, Math.floor(guideWork / p.width / GROUP) * GROUP));
        for (let row = 0; row < rows; row += high) {
          if (stopped()) {
            kept = null;
            return null;
          }
          if (this.lost) throw new Error('the graphics card was lost');
          const h = Math.min(high, rows - row);
          d.queue.writeBuffer(job, 0, step({ sample: mine.samples, count, row: band.lo + row, list: ownersAt, mask: guideMask(glass), mapBase: band.lo, maps: band.hi, room: size }));
          const e = d.createCommandEncoder();
          const c = e.beginComputePass();
          c.setPipeline(pipeline);
          c.setBindGroup(0, mine.group);
          c.dispatchWorkgroups(Math.ceil(p.width / GROUP), Math.ceil(h / GROUP));
          c.end();
          const t = performance.now();
          d.queue.submit([e.finish()]);
          await d.queue.onSubmittedWorkDone();
          const ms = Math.max(0.5, performance.now() - t);
          guideWork = Math.min(2 ** 30, Math.max(p.width * GROUP, p.width * h * count * Math.min(4, Math.max(0.25, TARGET_MS / ms))));
        }
        mine.samples += count;
      }
      return mine;
    };
    const denoise = async (ask: DenoiseAsk): Promise<Float32Array | null> => {
      if (refused) throw refused;
      if (uneven && !ask.image) throw new Error('the image on the graphics card is half way through a pass');
      const bands = cardBands(p.width, p.height, ask.preset, this.most);
      if (!bands) throw new Error('the image is too wide for the denoiser of the graphics card');
      const stopped = (): boolean => over || ask.stopped?.() === true;
      const wanted = Math.min(Math.max(1, Math.floor(ask.samples)), bands.length > 1 && ask.preset === 'VIEWPORT' ? BANDED_GUIDE_SAMPLES : GUIDE_SAMPLES);
      const room = Math.max(...bands.map((b) => b.hi - b.lo)) * p.width;
      try {
        const clean = await this.denoiser.run(p.width, p.height, { ...ask, stopped }, { image: sums, squares: lum2 }, bench, bands, (band) => guideRows(band, wanted, ask.glass, room, stopped));
        if (this.lost) throw new Error('the graphics card was lost');
        const wrong = clean && denoisedProblem(clean, ask.image ? ask.image.sum.some((v) => v !== 0) : bright);
        if (wrong) throw new Error(wrong);
        return clean;
      } catch (err) {
        // What is there may be what did not fit: nothing of it is used again.
        kept = null;
        bench.free();
        throw err;
      }
    };
    const guidesOf = async (samples: number, glass: boolean): Promise<Float32Array> => {
      const bytes = pixels * GUIDE_BYTES;
      const got = (await guideRows({ lo: 0, hi: p.height }, samples, glass, pixels, () => over))!;
      const copy = buffer(bytes, MAP_READ | COPY_DST);
      const e = d.createCommandEncoder();
      e.copyBufferToBuffer(got.buffer, 0, copy, 0, bytes);
      d.queue.submit([e.finish()]);
      await copy.mapAsync(MAP_MODE_READ);
      const all = new Float32Array(copy.getMappedRange().slice(0));
      copy.destroy();
      return all;
    };
    const guidesKey = `guides:${this.guideKey(p.features).join()}`;
    const [denoiser, settled] = [this.denoiser, this.settled];
    return {
      pass,
      blocks,
      passes: planes,
      plan,
      denoise,
      get denoiseReady() {
        return refused !== null || (denoiser.ready && settled.has(guidesKey));
      },
      guides: guidesOf,
      end,
    };
  }

  dispose(): void {
    this.worker?.terminate();
    this.device.destroy();
  }
}
