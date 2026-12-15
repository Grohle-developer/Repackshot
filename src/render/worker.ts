// One worker of the path tracer's pool (ARCHITECTURE §5.3): its own instance
// of rt.wasm and its own copy of the scene. It renders the tiles it is given,
// one sample index after another, with `rt_render_tile_rgba`, and sends each
// tile's samples back as a Float32Array (linear, premultiplied RGBA); the
// main thread accumulates them. Between tiles it lets messages in, so a
// newer job (a higher generation) or a cancel stops the current one at once.
//
// It also converts accumulated sums to 8-bit pixels exactly, for Render:
// that is pure arithmetic, and the pool does it on slices in parallel.
//
// A Render that asks for the exact passes (phase X2) gets, with every tile, the
// albedo of each sample (N2: and the alpha, the coverage of each sample) and, in
// its first job, the tile's exact planes (render/pass-planes.ts); the main thread
// puts them together. K8: the shadow and the reflection come with the image's own
// samples, from the same call (`rt_render_tile_paths`).

import { exactBytes } from './tiles';
import { denoiseBand, hasDenoiseExport } from './denoise';
import { ALBEDO_BIT, ALPHA_BIT, EXACT_BITS, GUIDE_GLASS_BIT, hasAlphaExport, hasGuideExports, hasPassExports, hasPathExports, PATH_BITS, pathFloats, Scratch, tileAlbedo, tileAlpha, tileExact, tileGuideAlbedo, tileGuideNormal, tilePaths, type RtPassExports } from './pass-planes';
import type { WorkerReply, WorkerRequest } from './pool-protocol';

interface RtExports {
  memory: WebAssembly.Memory;
  rt_version(): number;
  /** M2b (absent in an older rt.wasm): what the engine reads beyond the plain RSB; bit 0, the textures. */
  rt_features?: () => number;
  rt_alloc(len: number): number;
  rt_free(ptr: number, len: number): void;
  rt_scene_load(ptr: number, len: number): number;
  rt_scene_update(handle: number, ptr: number, len: number): number;
  rt_scene_error_len(): number;
  rt_scene_error_copy(ptr: number): void;
  rt_scene_free(handle: number): number;
  rt_render_tile_rgba(handle: number, x: number, y: number, w: number, h: number, sample: number, out: number): number;
  /** E5b-1 (absent in an older rt.wasm): caustic photons per sample of a loaded scene. */
  rt_scene_caustics?: (handle: number) => number;
  /** E10 (absent in an older rt.wasm): a block of an adaptive round, with the photon map of `iteration`. */
  rt_render_block_rgba?: (handle: number, x: number, y: number, w: number, h: number, sample: number, iteration: number, out: number) => number;
  /** X2 (absent in an older rt.wasm). */
  rt_render_tile_passes?: RtPassExports['rt_render_tile_passes'];
  rt_render_tile_albedo?: RtPassExports['rt_render_tile_albedo'];
  /** E15 (absent in an older rt.wasm). */
  rt_render_tile_guide_albedo?: RtPassExports['rt_render_tile_guide_albedo'];
  rt_render_tile_guide_normal?: RtPassExports['rt_render_tile_guide_normal'];
  /** N2 (absent in an older rt.wasm). */
  rt_render_tile_alpha?: RtPassExports['rt_render_tile_alpha'];
  /** K8 (absent in an older rt.wasm). */
  rt_render_tile_paths?: RtPassExports['rt_render_tile_paths'];
  rt_render_block_paths?: RtPassExports['rt_render_block_paths'];
}

/** The parts of a dedicated worker's global scope used here (the DOM lib has no worker types). */
interface WorkerScope {
  postMessage(message: unknown, transfer: Transferable[]): void;
  onmessage: ((e: MessageEvent<WorkerRequest>) => void) | null;
}
const scope = self as unknown as WorkerScope;
let rt: RtExports | null = null;
let handle = 0;
/** Output buffer in wasm memory for one sample of the largest tile. */
let outPtr = 0;
let outLen = 0;
/** Wasm memory for the passes of one tile. */
let passScratch: Scratch | null = null;

interface Job {
  generation: number;
  /** x, y, w, h, index per tile. */
  tiles: Int32Array;
  first: number;
  count: number;
  next: number;
  passes: number;
  /** E10: a round of blocks (x, y, w, h, block, first, count each) and the photon-map iteration of its first sample. */
  blocks?: { items: Int32Array; iteration: number };
}
let job: Job | null = null;

const post = (msg: WorkerReply, transfer: Transferable[] = []) => scope.postMessage(msg, transfer);

function lastError(): string {
  if (!rt) return 'engine not loaded';
  const len = rt.rt_scene_error_len();
  if (len === 0) return 'unknown error';
  const ptr = rt.rt_alloc(len);
  rt.rt_scene_error_copy(ptr);
  const text = new TextDecoder().decode(new Uint8Array(rt.memory.buffer, ptr, len).slice());
  rt.rt_free(ptr, len);
  return text;
}

function loadScene(bytes: Uint8Array, full: boolean): string | null {
  if (!rt) return 'engine not loaded';
  const ptr = rt.rt_alloc(bytes.length);
  new Uint8Array(rt.memory.buffer, ptr, bytes.length).set(bytes);
  let error: string | null = null;
  if (full || handle === 0) {
    const next = rt.rt_scene_load(ptr, bytes.length);
    if (next === 0) error = lastError();
    else {
      if (handle !== 0) rt.rt_scene_free(handle);
      handle = next;
    }
  } else {
    const status = rt.rt_scene_update(handle, ptr, bytes.length);
    if (status !== 0) error = status === 4 ? lastError() : `rt_scene_update returned ${status}`;
  }
  rt.rt_free(ptr, bytes.length);
  return error;
}

// Continue the job in a new task, after any message that came in meanwhile.
const tick = new MessageChannel();
let scheduled = false;
function schedule(): void {
  if (scheduled) return;
  scheduled = true;
  tick.port2.postMessage(0);
}
tick.port1.onmessage = () => {
  scheduled = false;
  step();
};

const NO_PATHS = 'this rt.wasm renders no shadow and reflection passes (npm run engine:build)';

/** E10: renders the next blocks of an adaptive round (a few at a time, each all its samples) and sends them. */
function stepBlocks(j: Job & { blocks: { items: Int32Array; iteration: number } }): void {
  if (!rt) return;
  const { items, iteration } = j.blocks;
  if (!rt.rt_render_block_rgba) {
    job = null;
    post({ type: 'error', generation: j.generation, reason: 'this rt.wasm samples no blocks (npm run engine:build)' });
    return;
  }
  const pathBits = j.passes & PATH_BITS;
  const pathRt = pathBits && hasPassExports(rt) && hasPathExports(rt) ? rt : null;
  if (pathBits && !pathRt) {
    job = null;
    post({ type: 'error', generation: j.generation, reason: NO_PATHS });
    return;
  }
  // Blocks are small: several of them between two looks at the messages.
  for (let k = 0; k < 8 && j.next * 7 < items.length; k++) {
    const o = j.next * 7;
    const [x, y, w, h, block, first, count] = [items[o], items[o + 1], items[o + 2], items[o + 3], items[o + 4], items[o + 5], items[o + 6]];
    j.next++;
    const stride = w * h * 4;
    if (stride * 4 > outLen) {
      if (outPtr) rt.rt_free(outPtr, outLen);
      outLen = Math.max(stride * 4, 32 * 32 * 16);
      outPtr = rt.rt_alloc(outLen);
    }
    const data = new Float32Array(stride * count);
    if (pathRt) {
      const size = w * h * pathFloats(pathBits);
      const paths = new Float32Array(size * count);
      passScratch ??= new Scratch(pathRt);
      try {
        for (let s = 0; s < count; s++) tilePaths(pathRt, handle, { x, y, w, h }, first + s, iteration + s, pathBits, passScratch, data, s * stride, paths, s * size);
      } catch (err) {
        job = null;
        post({ type: 'error', generation: j.generation, reason: err instanceof Error ? err.message : String(err) });
        return;
      }
      post({ type: 'tile', generation: j.generation, index: block, first, count, data, paths, block: { x, y, w, h } }, [data.buffer, paths.buffer]);
      continue;
    }
    for (let s = 0; s < count; s++) {
      const status = rt.rt_render_block_rgba(handle, x, y, w, h, first + s, iteration + s, outPtr);
      if (status !== 0) {
        job = null;
        post({ type: 'error', generation: j.generation, reason: `rt_render_block_rgba returned ${status}` });
        return;
      }
      data.set(new Float32Array(rt.memory.buffer, outPtr, stride), s * stride);
    }
    post({ type: 'tile', generation: j.generation, index: block, first, count, data, block: { x, y, w, h } }, [data.buffer]);
  }
  if (j.next * 7 >= items.length) {
    job = null;
    post({ type: 'done', generation: j.generation });
    return;
  }
  schedule();
}

/** Renders the next tile of the job, all its samples, and sends them. */
function step(): void {
  const j = job;
  if (!j || !rt) return;
  if (j.blocks) {
    stepBlocks(j as Job & { blocks: { items: Int32Array; iteration: number } });
    return;
  }
  if (j.next * 5 >= j.tiles.length) {
    job = null;
    post({ type: 'done', generation: j.generation });
    return;
  }
  const o = j.next * 5;
  const [x, y, w, h, index] = [j.tiles[o], j.tiles[o + 1], j.tiles[o + 2], j.tiles[o + 3], j.tiles[o + 4]];
  j.next++;
  const stride = w * h * 4;
  const need = stride * 4;
  if (need > outLen) {
    if (outPtr) rt.rt_free(outPtr, outLen);
    outPtr = rt.rt_alloc(need);
    outLen = need;
  }
  const data = new Float32Array(stride * j.count);
  const passes = j.passes !== 0 && hasPassExports(rt) ? rt : null;
  if (j.passes !== 0 && !passes) {
    job = null;
    post({ type: 'error', generation: j.generation, reason: 'this rt.wasm renders no passes (npm run engine:build)' });
    return;
  }
  if (passes && j.passes & ALPHA_BIT && !hasAlphaExport(rt)) {
    job = null;
    post({ type: 'error', generation: j.generation, reason: 'this rt.wasm renders no alpha pass (npm run engine:build)' });
    return;
  }
  const pathBits = j.passes & PATH_BITS;
  if (pathBits && !hasPathExports(rt)) {
    job = null;
    post({ type: 'error', generation: j.generation, reason: NO_PATHS });
    return;
  }
  // E15: the denoiser's guides through glass, beside the albedo and the normal; an rt.wasm without them is told so.
  const glass = passes && j.passes & GUIDE_GLASS_BIT ? passes : null;
  if (glass && !hasGuideExports(glass)) {
    job = null;
    post({ type: 'error', generation: j.generation, reason: 'this rt.wasm renders no guides through glass (npm run engine:build)' });
    return;
  }
  const pathSize = w * h * pathFloats(pathBits);
  const paths = pathBits ? new Float32Array(pathSize * j.count) : undefined;
  const albedo = passes && j.passes & ALBEDO_BIT ? new Float32Array(w * h * 3 * j.count) : undefined;
  const guideAlbedo = glass && albedo ? new Float32Array(w * h * 3 * j.count) : undefined;
  const alpha = passes && j.passes & ALPHA_BIT ? new Float32Array(w * h * j.count) : undefined;
  let exact: Uint32Array | undefined;
  let guideNormal: Float32Array | undefined;
  try {
    passScratch ??= passes ? new Scratch(passes) : null;
    if (passes && j.first === 0 && j.passes & EXACT_BITS) exact = tileExact(passes, handle, { x, y, w, h }, j.passes, passScratch!);
    if (glass && guideAlbedo && j.first === 0) guideNormal = tileGuideNormal(glass, handle, { x, y, w, h }, passScratch!);
    for (let s = 0; s < j.count; s++) {
      if (paths) tilePaths(passes!, handle, { x, y, w, h }, j.first + s, null, pathBits, passScratch!, data, s * stride, paths, s * pathSize);
      else {
        const status = rt.rt_render_tile_rgba(handle, x, y, w, h, j.first + s, outPtr);
        if (status !== 0) throw new Error(`rt_render_tile_rgba returned ${status}`);
        // A fresh view every time: rendering may grow the memory and detach the old buffer.
        data.set(new Float32Array(rt.memory.buffer, outPtr, stride), s * stride);
      }
      if (albedo) tileAlbedo(passes!, handle, { x, y, w, h }, j.first + s, passScratch!, albedo, s * w * h * 3);
      if (glass && guideAlbedo) tileGuideAlbedo(glass, handle, { x, y, w, h }, j.first + s, passScratch!, guideAlbedo, s * w * h * 3);
      if (alpha) tileAlpha(passes!, handle, { x, y, w, h }, j.first + s, passScratch!, alpha, s * w * h);
    }
  } catch (err) {
    job = null;
    post({ type: 'error', generation: j.generation, reason: err instanceof Error ? err.message : String(err) });
    return;
  }
  const transfer: Transferable[] = [data.buffer];
  if (albedo) transfer.push(albedo.buffer);
  if (alpha) transfer.push(alpha.buffer);
  if (paths) transfer.push(paths.buffer);
  if (exact) transfer.push(exact.buffer);
  if (guideAlbedo) transfer.push(guideAlbedo.buffer);
  if (guideNormal) transfer.push(guideNormal.buffer);
  post({ type: 'tile', generation: j.generation, index, first: j.first, count: j.count, data, ...(albedo ? { albedo } : {}), ...(alpha ? { alpha } : {}), ...(paths ? { paths } : {}), ...(exact ? { exact } : {}), ...(guideAlbedo ? { guideAlbedo } : {}), ...(guideNormal ? { guideNormal } : {}) }, transfer);
  schedule();
}

scope.onmessage = async (e: MessageEvent<WorkerRequest>) => {
  const msg = e.data;
  switch (msg.type) {
    case 'init': {
      try {
        const instance = await WebAssembly.instantiate(msg.module, {});
        const exports = instance.exports as unknown as RtExports;
        if (typeof exports.rt_scene_update !== 'function' || typeof exports.rt_render_tile_rgba !== 'function') {
          post({ type: 'failed', reason: 'outdated' });
          return;
        }
        rt = exports;
        post({ type: 'ready', version: rt.rt_version(), features: rt.rt_features ? rt.rt_features() >>> 0 : 0, denoise: hasDenoiseExport(rt) });
      } catch (err) {
        post({ type: 'failed', reason: err instanceof Error ? err.message : String(err) });
      }
      return;
    }
    case 'scene': {
      job = null;
      const error = loadScene(new Uint8Array(msg.bytes), msg.full);
      const caustics = !error && rt?.rt_scene_caustics ? rt.rt_scene_caustics(handle) >>> 0 : 0;
      post({ type: 'scene', id: msg.id, error, caustics: caustics === 0xffffffff ? 0 : caustics });
      return;
    }
    case 'denoise': {
      if (!rt || !hasDenoiseExport(rt)) {
        post({ type: 'denoised', id: msg.id, data: null, error: 'this rt.wasm has no denoiser (npm run engine:build)' });
        return;
      }
      try {
        const data = denoiseBand(rt, {
          width: msg.width,
          height: msg.height,
          samples: msg.samples,
          band: { y0: msg.y0, y1: msg.y1, lo: msg.lo, hi: msg.hi },
          input: new Uint32Array(msg.input),
          ...(msg.preset ? { preset: msg.preset } : {}),
          ...(msg.strength !== undefined ? { strength: msg.strength } : {}),
        });
        post({ type: 'denoised', id: msg.id, data }, [data.buffer]);
      } catch (err) {
        post({ type: 'denoised', id: msg.id, data: null, error: err instanceof Error ? err.message : String(err) });
      }
      return;
    }
    case 'job':
      job = { generation: msg.generation, tiles: msg.tiles, first: msg.first, count: msg.count, next: 0, passes: msg.passes ?? 0 };
      schedule();
      return;
    case 'blocks':
      job = { generation: msg.generation, tiles: new Int32Array(0), first: 0, count: 0, next: 0, passes: msg.passes ?? 0, blocks: { items: msg.items, iteration: msg.iteration } };
      schedule();
      return;
    case 'cancel':
      // Exactly that generation: a Render and the viewport may run side by side in the pool.
      if (job && job.generation === msg.generation) job = null;
      return;
    case 'tonemap': {
      const bytes = exactBytes(new Float32Array(msg.sum), msg.samples, msg.ev, msg.tonemap);
      post({ type: 'pixels', id: msg.id, bytes }, [bytes.buffer]);
      return;
    }
  }
};
