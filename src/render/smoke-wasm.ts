// The gas of rt.wasm (phase S6, engine/crates/rt-sim `gas` through rt-wasm's `gas_*`), typed: a world built from a `GAS1` block
// (core/smoke.ts `gasBytes`), stepped a frame at a time and read back as packed frames (`SMKF`). No DOM and no workers here, so the
// smoke worker (render/smoke-worker.ts) and the tests in Node use the same code with the same module.

/** The exports of rt.wasm the gas uses (absent in an rt.wasm older than S6). */
export interface GasExports {
  memory: WebAssembly.Memory;
  rt_alloc(len: number): number;
  rt_free(ptr: number, len: number): void;
  rt_scene_error_len(): number;
  rt_scene_error_copy(ptr: number): void;
  gas_new(ptr: number, len: number): number;
  gas_free(handle: number): number;
  gas_step(handle: number, n: number): number;
  gas_frames(handle: number): number;
  gas_hash(handle: number): number;
  gas_frame(handle: number): number;
  gas_copy(handle: number, out: number): number;
}

/** True when a compiled engine simulates gas (S6). */
export function hasGasExports(x: unknown): x is GasExports {
  const e = x as Partial<GasExports> | null;
  return !!e && typeof e.gas_new === 'function' && typeof e.gas_step === 'function' && typeof e.gas_frame === 'function' && typeof e.gas_copy === 'function';
}

/** One gas world inside an instance of rt.wasm. */
export class GasSim {
  private handle: number;

  /** Builds the world of a `GAS1` block; throws with the engine's message when the block is not one. */
  constructor(
    private readonly rt: GasExports,
    block: Uint8Array,
  ) {
    const ptr = rt.rt_alloc(block.length);
    new Uint8Array(rt.memory.buffer, ptr, block.length).set(block);
    this.handle = rt.gas_new(ptr, block.length);
    rt.rt_free(ptr, block.length);
    if (this.handle === 0) {
      const len = rt.rt_scene_error_len();
      const at = rt.rt_alloc(Math.max(1, len));
      rt.rt_scene_error_copy(at);
      const message = new TextDecoder().decode(new Uint8Array(rt.memory.buffer, at, len).slice());
      rt.rt_free(at, Math.max(1, len));
      throw new Error(message || 'gas_new failed');
    }
  }

  private live(): number {
    if (this.handle === 0) throw new Error('the gas world was freed');
    return this.handle;
  }

  /** Simulates `n` frames. */
  step(n: number): void {
    this.rt.gas_step(this.live(), Math.max(0, Math.floor(n)));
  }

  /** Frames simulated so far. */
  get frames(): number {
    return this.rt.gas_frames(this.live());
  }

  /** FNV-1a of the whole state: the native tests pin it. */
  get hash(): number {
    return this.rt.gas_hash(this.live()) >>> 0;
  }

  /** The packed frame (`SMKF`) of the world as it is now (a copy). */
  frame(): Uint8Array {
    const len = this.rt.gas_frame(this.live()) >>> 0;
    const out = this.rt.rt_alloc(Math.max(4, len));
    this.rt.gas_copy(this.live(), out);
    const bytes = new Uint8Array(this.rt.memory.buffer, out, len).slice();
    this.rt.rt_free(out, Math.max(4, len));
    return bytes;
  }

  free(): void {
    if (this.handle !== 0) this.rt.gas_free(this.handle);
    this.handle = 0;
  }
}

/**
 * Bakes `frames` frames of the world of a `GAS1` block: the world at rest (frame 0), then a frame at a time. `onFrame` is called after each
 * one and may return false to stop (the bake is then cancelled and gives null). The frames are the engine's bytes, packed.
 */
export function bakeGas(rt: GasExports, block: Uint8Array, frames: number, onFrame?: (done: number) => boolean | void): Uint8Array[] | null {
  const sim = new GasSim(rt, block);
  try {
    const out: Uint8Array[] = [sim.frame()];
    if (onFrame?.(1) === false) return null;
    while (out.length < frames) {
      sim.step(1);
      out.push(sim.frame());
      if (onFrame?.(out.length) === false) return null;
    }
    return out;
  } finally {
    sim.free();
  }
}
