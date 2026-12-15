// What the importers need of a browser, in Node (phase Y14): the two libraries the app fetches at run time and runs in
// workers, `occt-import-js` (STEP and IGES; LGPL-2.1, ARCHITECTURE §1) and `rhino3dm` (3DM; MIT), and a `Worker` for the
// loader of 3DM. Neither library is bundled into the command line: the LGPL rule holds here as it does in the interface.
// They stay separate, unmodified files that this module finds beside the program and loads by path at run time
// (`createRequire`, which a bundler leaves alone), so anyone can replace them with another build of the same files:
//
//   REPACKSHOT_VENDOR=<folder>          (a folder holding occt-import-js/ and rhino3dm/, as public/vendor/ does)
//   <cli>/../app/vendor/                (every package: the interface's own copy, next to cli/)
//   <cli>/../public/vendor/             (a checkout, after `npm run vendor`)
//   <cli>/../node_modules/<package>/    (a checkout, before it)
//
// The importers themselves (src/io/import.ts and what it loads) are the application's, not copied.

import { resolveObjectURL } from 'node:buffer';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker as ThreadWorker } from 'node:worker_threads';
import { setRhinoLibraryPath } from '../io/rhino';
import { packOcctResult, type OcctModule, type WorkerReply, type WorkerRequest } from '../io/occt-protocol';
import { releaseCadWorker, setCadWorkerFactory, type CadWorker } from '../io/step';

type LibraryName = 'occt-import-js' | 'rhino3dm';

/** The folders a library may be in, best first: the ones that hold its files `needs`. */
export function libraryFolders(name: LibraryName, needs: readonly string[], env: Record<string, string | undefined> = process.env, here = dirname(fileURLToPath(import.meta.url))): string[] {
  const roots = [env.REPACKSHOT_VENDOR, join(here, '..', 'app', 'vendor'), join(here, '..', 'public', 'vendor'), join(here, '..', '..', 'public', 'vendor')];
  const folders = roots.filter((r): r is string => !!r).map((r) => join(r, name));
  for (const up of ['..', join('..', '..')]) {
    const pkg = join(here, up, 'node_modules', name);
    folders.push(name === 'occt-import-js' ? join(pkg, 'dist') : pkg);
  }
  return folders.filter((f) => needs.every((n) => existsSync(join(f, n))));
}

/** The folder of a library, or throws saying where to put it. */
export function findLibrary(name: LibraryName, needs: readonly string[]): string {
  const [found] = libraryFolders(name, needs);
  if (!found) throw new Error(`${name} (${needs.join(', ')}) was not found: it ships in the app folder next to cli/; REPACKSHOT_VENDOR names another folder that holds ${name}/`);
  return found;
}

let occt: Promise<OcctModule> | null = null;

/** occt-import-js, loaded once from its own file (never bundled). */
export function loadOcct(): Promise<OcctModule> {
  if (!occt) {
    const folder = findLibrary('occt-import-js', ['occt-import-js.js', 'occt-import-js.wasm']);
    // As a CommonJS module, whatever the type of the folder it sits in (the repository's package.json says ES): the file
    // hands its factory to `module.exports`, the way step-worker.ts runs it.
    const file = join(folder, 'occt-import-js.js');
    const cjs: { exports: unknown } = { exports: {} };
    new Function('module', 'exports', 'require', '__dirname', '__filename', readFileSync(file, 'utf8'))(cjs, cjs.exports, createRequire(file), folder, file);
    const factory = cjs.exports as (o: object) => Promise<OcctModule>;
    if (typeof factory !== 'function') throw new Error('occt-import-js.js did not export its factory');
    occt = factory({ wasmBinary: readFileSync(join(folder, 'occt-import-js.wasm')), print: () => {}, printErr: () => {} });
  }
  return occt;
}

/** A worker that answers like src/io/step-worker.ts, with the real library, in this thread. */
function inProcessWorker(): CadWorker {
  const w: CadWorker & { terminated: boolean } = {
    onmessage: null,
    onerror: null,
    terminated: false,
    postMessage(message: unknown) {
      const req = message as WorkerRequest;
      const reply = (r: WorkerReply) => setTimeout(() => !w.terminated && w.onmessage?.({ data: r } as MessageEvent), 0);
      loadOcct().then(
        (lib) => {
          reply({ type: 'progress', id: req.id, stage: 'read' });
          try {
            const raw = lib.ReadFile(req.format, req.bytes, req.params);
            if (!raw?.success) reply({ type: 'error', id: req.id, code: 'unreadable', detail: '' });
            else reply({ type: 'result', id: req.id, result: packOcctResult(raw).result });
          } catch (err) {
            reply({ type: 'error', id: req.id, code: 'crashed', detail: err instanceof Error ? err.message : String(err) });
          }
        },
        (err: unknown) => reply({ type: 'error', id: req.id, code: 'loadFailed', detail: err instanceof Error ? err.message : String(err) }),
      );
    },
    terminate() {
      w.terminated = true;
    },
  };
  return w;
}

/** STEP and IGES go through occt-import-js in this process (the app's reader, with its worker replaced). */
export function useNodeCad(): void {
  setCadWorkerFactory(inProcessWorker);
}

/** Stops what a read left running (the reader's idle timer would keep Node waiting half a minute). */
export function releaseNodeLibs(): void {
  releaseCadWorker();
}

// --- 3DM: the loader's Worker and fetch ---------------------------------------------------------------------

const RHINO_URL = 'http://repackshot.cli/vendor/rhino3dm/';

// Runs before the loader's worker source, inside the thread: `self`, `onmessage` and `postMessage` as a web worker has them.
const PRELUDE = `
const { parentPort } = require('node:worker_threads');
globalThis.self = globalThis;
globalThis.postMessage = (message, transfer) => parentPort.postMessage(message, transfer);
parentPort.on('message', (data) => { if (typeof globalThis.onmessage === 'function') globalThis.onmessage({ data }); });
`;

/** The loader builds its worker from a blob URL: this reads the blob back and runs it in a thread. */
class ThreadShim {
  onmessage: ((e: { data: unknown }) => void) | null = null;
  private thread: ThreadWorker | null = null;
  private queue: { message: unknown; transfer?: Transferable[] }[] = [];
  private closed = false;

  constructor(url: string) {
    const blob = resolveObjectURL(url);
    if (!blob) throw new Error(`no blob behind ${url}`);
    void blob.text().then((source) => {
      if (this.closed) return;
      this.thread = new ThreadWorker(PRELUDE + source, { eval: true });
      this.thread.on('message', (data) => this.onmessage?.({ data }));
      this.thread.on('error', (err) => process.stderr.write(`repackshot-cli: the 3DM reader failed: ${err.message}\n`));
      for (const q of this.queue) this.thread.postMessage(q.message, q.transfer as never);
      this.queue = [];
    });
  }

  postMessage(message: unknown, transfer?: Transferable[]): void {
    if (this.thread) this.thread.postMessage(message, transfer as never);
    else this.queue.push({ message, transfer });
  }

  terminate(): void {
    this.closed = true;
    void this.thread?.terminate();
  }
}

let rhinoInstalled = false;

/** 3DM: a `Worker`, a `ProgressEvent` and a `fetch` that serves rhino3dm.js and .wasm from their folder (idempotent). */
export function useNodeRhino(): void {
  const folder = findLibrary('rhino3dm', ['rhino3dm.js', 'rhino3dm.wasm']);
  setRhinoLibraryPath(RHINO_URL);
  if (rhinoInstalled) return;
  rhinoInstalled = true;
  const g = globalThis as unknown as { Worker?: unknown; ProgressEvent?: unknown; fetch: typeof fetch };
  g.Worker ??= ThreadShim;
  g.ProgressEvent ??= class extends Event {
    constructor(type: string, init: Record<string, unknown> = {}) {
      super(type);
      Object.assign(this, init);
    }
  };
  const real = g.fetch.bind(globalThis);
  g.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url.startsWith(RHINO_URL)) {
      const file = url.slice(RHINO_URL.length);
      if (!/^rhino3dm\.(js|wasm)$/.test(file)) return new Response('not found', { status: 404 });
      return new Response(readFileSync(resolve(folder, file)), { status: 200, headers: { 'content-type': file.endsWith('.wasm') ? 'application/wasm' : 'text/javascript' } });
    }
    return real(input, init);
  }) as typeof fetch;
}
