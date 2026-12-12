// G11: the camera as the engine prepares it for the card. A traced lens is focused, its stop sized and its pupil bounds
// traced once per camera; the thin lens's iris, the filters' tables and the front glass's drops are worked out once too.
// That is the engine's own work (rt-core `optics::gpu_camera_block`, the same code that gives the interface its lens
// numbers, rule 10): the page's rt.wasm reads a scene with only the camera in it and hands the numbers over, and the
// shader (wgsl-camera.ts) traces the samples with them. A camera without a lens or a glass needs none.

/** The exports of rt.wasm this needs. */
export interface RtCameraExports {
  memory: WebAssembly.Memory;
  rt_alloc(len: number): number;
  rt_free(ptr: number, len: number): void;
  rt_scene_load(ptr: number, len: number): number;
  rt_scene_free(handle: number): number;
  rt_scene_camera_gpu_len(handle: number): number;
  rt_scene_camera_gpu_copy(handle: number, ptr: number): number;
}

/** True when this build of the module prepares the camera for the card. */
export function hasCameraGpuExport(rt: object): rt is RtCameraExports {
  const e = rt as Partial<RtCameraExports>;
  return typeof e.rt_scene_camera_gpu_len === 'function' && typeof e.rt_scene_camera_gpu_copy === 'function' && typeof e.rt_scene_load === 'function';
}

/** What of a camera the card needs prepared: a lens through which the rays go, or a front glass that is not on a panorama. */
export function wantsCameraBlock(c: { ortho: boolean; projection?: number; lens?: unknown; glass?: unknown }): boolean {
  const panoramic = c.projection === 1 || c.projection === 2;
  return !!((c.lens && !c.ortho && !panoramic) || (c.glass && !panoramic));
}

/**
 * The camera of the scene `rsb` (io/rsb.ts `cameraGpuRsb`: the camera, its LENS and its GLAS, nothing else) prepared for the card:
 * the engine's numbers; empty when the camera has none of it; null when the module refuses the scene (a prescription that forms no
 * image) or answers nothing it can read.
 */
export function readCameraBlock(rt: RtCameraExports, rsb: Uint8Array): Float32Array | null {
  const ptr = rt.rt_alloc(rsb.length);
  new Uint8Array(rt.memory.buffer, ptr, rsb.length).set(rsb);
  const handle = rt.rt_scene_load(ptr, rsb.length);
  rt.rt_free(ptr, rsb.length);
  if (handle === 0) return null;
  try {
    const len = rt.rt_scene_camera_gpu_len(handle) >>> 0;
    if (len === 0xffffffff || len % 4 !== 0 || len > 1 << 28) return null;
    if (len === 0) return new Float32Array(0);
    const out = rt.rt_alloc(len);
    try {
      if (rt.rt_scene_camera_gpu_copy(handle, out) !== 0) return null;
      return new Float32Array(rt.memory.buffer.slice(out, out + len));
    } finally {
      rt.rt_free(out, len);
    }
  } finally {
    rt.rt_scene_free(handle);
  }
}

/**
 * The block of a scene's camera, asked of the engine once for each camera: the last answer is kept (a view that only moves
 * the camera's placement, the lights or the materials asks again for the same optics). `key` says what the numbers depend on
 * (the camera's bytes); undefined when the module cannot say or refuses the camera.
 */
export function cameraBlockCache(): (rt: object | null, key: string, rsb: () => Uint8Array) => Float32Array | undefined {
  let last: { key: string; block: Float32Array | null } | null = null;
  return (rt, key, rsb) => {
    if (!rt || !hasCameraGpuExport(rt)) return undefined;
    if (!last || last.key !== key) last = { key, block: readCameraBlock(rt, rsb()) };
    return last.block ?? undefined;
  };
}
