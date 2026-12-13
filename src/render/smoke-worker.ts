// The smoke worker (phase S6): its own instance of rt.wasm, one bake at a time (render/smoke-wasm.ts). A bake steps the gas a frame at a
// time and reports each frame as it is done; between frames it lets messages in, so a cancel takes effect at once. It sends the packed
// frames when the last is done (nothing when it was cancelled: a half-baked smoke is not kept).

import { GasSim, hasGasExports, type GasExports } from './smoke-wasm';

export type SmokeRequest =
  | { type: 'init'; module: WebAssembly.Module }
  | { type: 'bake'; id: number; block: ArrayBuffer; frames: number }
  | { type: 'cancel'; id: number };

export type SmokeReply =
  | { type: 'ready' }
  | { type: 'progress'; id: number; done: number; total: number }
  | { type: 'done'; id: number; frames: Uint8Array[]; ms: number }
  | { type: 'cancelled'; id: number }
  | { type: 'error'; id: number | null; message: string };

interface WorkerScope {
  postMessage(message: unknown, transfer?: Transferable[]): void;
  onmessage: ((e: MessageEvent<SmokeRequest>) => void) | null;
}
const scope = self as unknown as WorkerScope;
let rt: GasExports | null = null;
/** The bake in progress, and whether it was asked to stop. */
let current: { id: number; cancel: boolean } | null = null;

const post = (msg: SmokeReply, transfer?: Transferable[]) => scope.postMessage(msg, transfer);
const yieldToMessages = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

scope.onmessage = (e) => {
  const msg = e.data;
  if (msg.type === 'init') {
    WebAssembly.instantiate(msg.module, {}).then(
      (instance) => {
        const exports = instance.exports;
        if (!hasGasExports(exports)) {
          post({ type: 'error', id: null, message: 'this rt.wasm does not simulate smoke (npm run engine:build)' });
          return;
        }
        rt = exports;
        post({ type: 'ready' });
      },
      (err: unknown) => post({ type: 'error', id: null, message: err instanceof Error ? err.message : String(err) }),
    );
    return;
  }
  if (msg.type === 'cancel') {
    if (current && current.id === msg.id) current.cancel = true;
    return;
  }
  if (!rt) {
    post({ type: 'error', id: msg.id, message: 'engine not loaded' });
    return;
  }
  void bake(rt, msg.id, new Uint8Array(msg.block), msg.frames);
};

async function bake(engine: GasExports, id: number, block: Uint8Array, frames: number): Promise<void> {
  // A new bake replaces the one in progress.
  if (current) current.cancel = true;
  const me = { id, cancel: false };
  current = me;
  let sim: GasSim | null = null;
  const started = performance.now();
  try {
    sim = new GasSim(engine, block);
    const out: Uint8Array[] = [sim.frame()];
    post({ type: 'progress', id, done: 1, total: frames });
    while (out.length < frames) {
      await yieldToMessages();
      if (me.cancel) {
        post({ type: 'cancelled', id });
        return;
      }
      sim.step(1);
      out.push(sim.frame());
      post({ type: 'progress', id, done: out.length, total: frames });
    }
    post({ type: 'done', id, frames: out, ms: performance.now() - started }, out.map((f) => f.buffer as ArrayBuffer));
  } catch (err) {
    post({ type: 'error', id, message: err instanceof Error ? err.message : String(err) });
  } finally {
    sim?.free();
    if (current === me) current = null;
  }
}
