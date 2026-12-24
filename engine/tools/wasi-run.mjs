// Cargo runner for `wasm32-wasip1` test binaries: runs one under Node's WASI.
//
//   CARGO_TARGET_WASM32_WASIP1_RUNNER="node /abs/path/engine/tools/wasi-run.mjs" \
//   RUSTFLAGS="-C target-feature=+simd128" \
//   cargo test -p rt-core --release --target wasm32-wasip1
//
// This is how the engine's `simd128` path (and the scalar path on a 32-bit target) is executed
// and checked bit for bit against the scalar reference outside a browser. The module gets no
// preopened directories and no environment; only arguments (test filters) pass through.
//
// A WebAssembly module of this target has one thread, so libtest runs its tests one after another: rt-core's took six
// minutes a build with the other cores idle. When the arguments are only filters, the tests are listed first and handed
// out in small batches to worker threads that share the compiled module (one instance per batch): the same tests, each
// once. The count of what ran is checked against the list, so a test that no batch ran fails the run. WASI_RUN_JOBS sets
// how many at a time (1: one run of the whole binary, as before); any other argument of libtest does that too.
// A panic ends its module (`panic = abort`) with its message still in libtest's hands: the tests of a batch that broke are
// run again one by one, without that capture, which says which one it was and why.
import { closeSync, mkdtempSync, openSync, readFileSync, rmSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { availableParallelism, tmpdir } from 'node:os';
import { join } from 'node:path';
import { WASI } from 'node:wasi';
import process from 'node:process';
import v8 from 'node:v8';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';

// Node 22 hands the WASI calls (fd_write above all) to V8 as fast API calls, and every one of them reports its
// buffers to the heap as external memory. When that report is what starts a garbage collection, the collector
// walks a stack with an optimized frame in the middle of a fast call and the whole process dies with SIGSEGV
// (v8::internal::InnerPointerToCodeCache::GetCacheEntry, seen on Node 22.22 in rt-core's caustics tests, and
// anywhere else the heap happened to be at its limit at a write). Nothing in a test run needs the fast
// path: turn it off before the first one runs (a flag of the process: the worker threads have it too).
if (isMainThread) v8.setFlagsFromString('--no-turbo-fast-api-calls');

/** One run of the module with those arguments; what it writes goes to `out` when given (a file). Its exit code. */
async function run(module, file, args, out) {
  const fd = out === undefined ? undefined : openSync(out, 'w');
  try {
    const wasi = new WASI({ version: 'preview1', args: [file, ...args], env: {}, preopens: {}, returnOnExit: true, ...(fd === undefined ? {} : { stdout: fd, stderr: fd }) });
    return wasi.start(await WebAssembly.instantiate(module, wasi.getImportObject()));
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

const RESULT = /^test result: \w+\. (\d+) passed; (\d+) failed; (\d+) ignored;.*$/m;

async function main() {
  const [file, ...args] = process.argv.slice(2);
  if (!file) {
    console.error('usage: node wasi-run.mjs <test.wasm> [test args...]');
    process.exitCode = 2;
    return;
  }
  const module = await WebAssembly.compile(await readFile(file));
  const jobs = Math.max(1, Math.floor(Number(process.env.WASI_RUN_JOBS)) || Math.min(12, availableParallelism()));
  const dir = mkdtempSync(join(tmpdir(), 'wasi-run-'));
  try {
    let names = [];
    if (jobs > 1 && args.every((a) => !a.startsWith('-'))) {
      const list = join(dir, 'list');
      const code = await run(module, file, [...args, '--list', '--format', 'terse'], list);
      if (code !== 0) throw new Error(`listing the tests gave ${code}:\n${readFileSync(list, 'utf8')}`);
      names = readFileSync(list, 'utf8').split('\n').filter((l) => l.endsWith(': test')).map((l) => l.slice(0, -6));
    }
    if (names.length < 2) {
      // Let Node flush stdout before exiting instead of calling process.exit().
      process.exitCode = await run(module, file, args);
      return;
    }
    const t0 = performance.now();
    const size = Math.max(1, Math.min(4, Math.ceil(names.length / jobs)));
    const batches = [];
    for (let i = 0; i < names.length; i += size) batches.push(names.slice(i, i + size));
    const sum = { passed: 0, failed: 0, ignored: 0 };
    const broken = [];
    let next = 0;
    console.log(`\nrunning ${names.length} tests in ${Math.min(jobs, batches.length)} threads`);
    const thread = () => new Promise((done) => {
      if (next >= batches.length) return void done();
      const i = next++;
      const out = join(dir, String(i));
      let code;
      const worker = new Worker(new URL(import.meta.url), { workerData: { module, file, args: ['--exact', ...(batches[i].length > 1 ? [] : ['--nocapture']), ...batches[i]], out } });
      worker.on('message', (c) => { code = c; });
      // A panic is a trap.
      worker.on('error', (e) => { code = e.stack ?? String(e); });
      worker.on('exit', () => {
        const text = readFileSync(out, 'utf8');
        const m = RESULT.exec(text);
        if (code === 0 && m) {
          sum.passed += Number(m[1]);
          sum.failed += Number(m[2]);
          sum.ignored += Number(m[3]);
          process.stdout.write(text.split('\n').filter((l) => l.startsWith('test ') && !RESULT.test(l)).map((l) => `${l}\n`).join(''));
        } else if (batches[i].length > 1) batches.push(...batches[i].map((name) => [name]));
        else {
          broken.push(batches[i][0]);
          console.log(`${text.trim()}\n${code === 0 ? 'no result' : code}\ntest ${batches[i][0]} ... FAILED\n`);
        }
        rmSync(out, { force: true });
        done(thread());
      });
    });
    await Promise.all(Array.from({ length: Math.min(jobs, batches.length) }, thread));
    const ran = sum.passed + sum.failed + sum.ignored;
    const ok = !broken.length && !sum.failed && ran === names.length;
    if (ran + broken.length !== names.length) console.log(`${names.length} tests listed and ${ran + broken.length} run`);
    if (broken.length) console.log(`\nfailures:\n${broken.map((name) => `    ${name}\n`).join('')}`);
    console.log(`\ntest result: ${ok ? 'ok' : 'FAILED'}. ${sum.passed} passed; ${sum.failed + broken.length} failed; ${sum.ignored} ignored; 0 measured; finished in ${((performance.now() - t0) / 1000).toFixed(2)}s\n`);
    process.exitCode = ok ? 0 : 1;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

if (isMainThread) await main();
else parentPort.postMessage(await run(workerData.module, workerData.file, workerData.args, workerData.out));
