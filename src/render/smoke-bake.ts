// The smoke worker's client (phase S6): starts the worker with the scalar rt.wasm the first time a bake is asked for, hands it a `GAS1`
// block (core/smoke.ts) and the number of frames, and turns its messages into progress, a result or a cancel. One bake at a time; a new
// one replaces the old.

import type { SmokeBakeHandle, SmokeBakeResult } from '../core/smoke';
import type { SmokeReply, SmokeRequest } from './smoke-worker';

interface Pending {
  resolve: (r: SmokeBakeResult | null) => void;
  reject: (e: Error) => void;
  onProgress: (done: number, total: number) => void;
}

/** The gas simulator in a worker. */
export class SmokeClient {
  private worker: Worker | null = null;
  private ready: Promise<void> | null = null;
  private next = 1;
  private readonly runs = new Map<number, Pending>();

  /** `load` compiles rt.wasm (or rejects: the module is missing); `spawn` makes the worker. Neither runs before the first bake. */
  constructor(
    private readonly load: () => Promise<WebAssembly.Module>,
    private readonly spawn: () => Worker,
  ) {}

  private start(): Promise<void> {
    if (this.ready) return this.ready;
    this.ready = this.load().then(
      (module) =>
        new Promise<void>((resolve, reject) => {
          const w = this.spawn();
          this.worker = w;
          w.onmessage = (e: MessageEvent<SmokeReply>) => {
            const msg = e.data;
            if (msg.type === 'ready') resolve();
            else if (msg.type === 'error' && msg.id === null) reject(new Error(msg.message));
            else this.receive(msg);
          };
          w.onerror = (e) => reject(new Error(e.message || 'the smoke worker failed'));
          w.postMessage({ type: 'init', module } satisfies SmokeRequest);
        }),
    );
    // A failure is remembered once and tried again next time.
    this.ready.catch(() => {
      this.worker?.terminate();
      this.worker = null;
      this.ready = null;
    });
    return this.ready;
  }

  private receive(msg: SmokeReply): void {
    if (msg.type === 'ready') return;
    const id = msg.id;
    if (id === null) return;
    const run = this.runs.get(id);
    if (!run) return;
    switch (msg.type) {
      case 'progress':
        run.onProgress(msg.done, msg.total);
        break;
      case 'done':
        this.runs.delete(id);
        run.resolve({ frames: msg.frames, ms: msg.ms });
        break;
      case 'cancelled':
        this.runs.delete(id);
        run.resolve(null);
        break;
      case 'error':
        this.runs.delete(id);
        run.reject(new Error(msg.message));
        break;
    }
  }

  /** Bakes `frames` frames of the world of a `GAS1` block. The result is null when it was cancelled. */
  bake(block: Uint8Array, frames: number, onProgress: (done: number, total: number) => void): SmokeBakeHandle {
    const id = this.next++;
    let cancelled = false;
    const done = new Promise<SmokeBakeResult | null>((resolve, reject) => {
      this.runs.set(id, { resolve, reject, onProgress });
    });
    done.catch(() => undefined);
    void this.start().then(
      () => {
        if (!this.runs.has(id)) return;
        if (cancelled) {
          this.runs.get(id)?.resolve(null);
          this.runs.delete(id);
          return;
        }
        const copy = block.slice().buffer;
        this.worker!.postMessage({ type: 'bake', id, block: copy, frames } satisfies SmokeRequest, [copy]);
      },
      (err: unknown) => {
        const run = this.runs.get(id);
        this.runs.delete(id);
        run?.reject(err instanceof Error ? err : new Error(String(err)));
      },
    );
    return {
      done,
      cancel: () => {
        cancelled = true;
        this.worker?.postMessage({ type: 'cancel', id } satisfies SmokeRequest);
      },
    };
  }

  dispose(): void {
    this.worker?.terminate();
    this.worker = null;
    this.ready = null;
    this.runs.clear();
  }
}
