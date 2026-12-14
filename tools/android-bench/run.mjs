// The Android test bench (tools/android-bench/README.md): the Android app on an emulator, inspected from inside.
//
//   node tools/android-bench/run.mjs <app.apk> [--keep] [--out <dir>] [--abi arm64-v8a] [--outside-engine]
//
// In WSL or on Linux, after setup.sh. It boots the bench's Android 15 x86_64 emulator (KVM, no window), installs the
// APK (a debug build, `node packaging/release.mjs --linux-only --android-debug`, so its WebView can be inspected),
// starts it, connects to its page over adb (Chrome DevTools Protocol) and checks what the owner's tablet failed:
//   - the page reaches the app's native engine: RepackshotAndroid.engine() gives an address, and /api/info answers
//     from the page itself (the request the WebView refused on the tablet);
//   - Settings would offer Native: the interface's own probe found the engine (no reason line);
//   - the graphics card: whether the WebView has WebGPU, and its adapter.
// It writes report.json, the page's screenshot, logcat's Repackshot lines and the engine's log to --out
// (out/android-bench by default), and exits non-zero when the page cannot reach the engine.

import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

const argv = process.argv.slice(2);
const apk = argv.find((a) => a.endsWith('.apk'));
if (!apk) {
  console.error('usage: node tools/android-bench/run.mjs <app.apk> [--keep] [--out <dir>]');
  process.exit(2);
}
const keep = argv.includes('--keep');
// --abi arm64-v8a: the ARM engine, run by the x86_64 image's ARM translation (as a tablet runs it, slower).
const abiAt = argv.indexOf('--abi');
const abi = abiAt >= 0 ? argv[abiAt + 1] : null;
// --outside-engine: the app's own x86_64 engine, started by the bench as the app's user but outside the app's process
// (whose system-call filter refuses the legacy calls a static x86_64 build makes), its address handed to the app
// (Engine.java reads files/engine/bench-engine.json in a debug build). What it tests is the page's way to the engine.
const outside = argv.includes('--outside-engine');
const outAt = argv.indexOf('--out');
const OUT = resolve(outAt >= 0 ? argv[outAt + 1] : 'out/android-bench');
mkdirSync(OUT, { recursive: true });

const BENCH = process.env.REPACKSHOT_ANDROID_BENCH ?? join(homedir(), '.repackshot-ci', 'android-bench');
const SDK = join(BENCH, 'sdk');
const env = { ...process.env, ANDROID_SDK_ROOT: SDK, ANDROID_HOME: SDK, ANDROID_AVD_HOME: join(BENCH, 'avd') };
const ADB = join(SDK, 'platform-tools', 'adb');
const PKG = 'app.repackshot';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const adb = (...args) => execFileSync(ADB, args, { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const log = (s) => console.log(`[bench] ${s}`);

async function boot() {
  const running = adb('devices').split('\n').some((l) => /^emulator-\d+\s+device/.test(l));
  if (running) {
    log('an emulator is already running: using it');
    return null;
  }
  log('booting the emulator (no window, KVM)');
  const emu = spawn(join(SDK, 'emulator', 'emulator'), ['-avd', 'repackshot-bench', '-no-window', '-no-audio', '-no-snapshot', '-no-boot-anim', '-gpu', 'swiftshader_indirect', '-memory', '4096', '-cores', '4'], {
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: false,
  });
  emu.stdout.on('data', () => {});
  emu.stderr.on('data', () => {});
  adb('wait-for-device');
  for (let i = 0; i < 180; i++) {
    let done = '';
    try {
      done = adb('shell', 'getprop', 'sys.boot_completed');
    } catch {
      // Not answering yet.
    }
    if (done === '1') break;
    await sleep(2000);
  }
  log(`booted: Android ${adb('shell', 'getprop', 'ro.build.version.release')}, ${adb('shell', 'getprop', 'ro.product.cpu.abi')}`);
  return emu;
}

/**
 * The page of a WebView over the Chrome DevTools Protocol, by hand: Playwright's connectOverCDP asks the browser for
 * contexts, which a WebView does not have. `evaluate` runs a function in the page and awaits its promise.
 */
async function cdpPage(base, urlPart) {
  let target = null;
  for (let i = 0; i < 60 && !target; i++) {
    try {
      const list = await (await fetch(`${base}/json`)).json();
      target = list.find((t) => t.type === 'page' && String(t.url).includes(urlPart)) ?? null;
    } catch {
      // The socket is not answering yet.
    }
    if (!target) await sleep(1000);
  }
  if (!target) throw new Error('the app’s page is not among the WebView’s');
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((ok, fail) => ((ws.onopen = ok), (ws.onerror = () => fail(new Error('DevTools socket error')))));
  let id = 0;
  const waiting = new Map();
  ws.onmessage = (e) => {
    const m = JSON.parse(String(e.data));
    const w = waiting.get(m.id);
    if (!w) return;
    waiting.delete(m.id);
    if (m.error) w.fail(new Error(m.error.message));
    else w.ok(m.result);
  };
  const send = (method, params = {}) =>
    new Promise((ok, fail) => {
      const n = ++id;
      waiting.set(n, { ok, fail });
      ws.send(JSON.stringify({ id: n, method, params }));
    });
  return {
    async evaluate(fn) {
      const r = await send('Runtime.evaluate', { expression: `(${fn.toString()})()`, awaitPromise: true, returnByValue: true });
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
      return r.result.value;
    },
    async screenshot() {
      const r = await send('Page.captureScreenshot', { format: 'png' });
      return Buffer.from(r.data, 'base64');
    },
    close: () => ws.close(),
  };
}

/** The app's x86_64 engine, started as the app's user from the bench (--outside-engine): its address and token. */
async function startOutsideEngine() {
  const dir = adb('shell', 'pm', 'path', PKG).replace(/^package:/, '').replace(/\/base\.apk$/, '');
  const exe = `${dir}/lib/x86_64/librepackshot.so`;
  // Detached, every stream redirected: adb shell would otherwise wait for it. Its standard input stays open an hour.
  const run = `sleep 3600 | ${exe} --serve-only --host android --data-dir files/engine/bench --app-dir files/engine/bench/app > files/engine/bench/out.txt 2> files/engine/bench/err.txt`;
  const script = `mkdir -p files/engine/bench; rm -f files/engine/bench/out.txt; nohup sh -c "${run}" </dev/null >/dev/null 2>&1 &`;
  adb('shell', `run-as ${PKG} sh -c '${script}'`);
  let line = '';
  for (let i = 0; i < 30 && !/#token=/.test(line); i++) {
    await sleep(500);
    line = adb('shell', 'run-as', PKG, 'cat', 'files/engine/bench/out.txt');
  }
  const m = line.match(/^(http:\/\/127\.0\.0\.1:\d+)\/#token=([0-9a-f]{32})/);
  if (!m) throw new Error(`the outside engine did not start: ${line || adb('shell', 'run-as', PKG, 'cat', 'files/engine/bench/err.txt')}`);
  const answer = JSON.stringify({ url: m[1], token: m[2] });
  adb('shell', `run-as ${PKG} sh -c 'echo ${Buffer.from(answer).toString('base64')} | base64 -d > files/engine/bench-engine.json'`);
  log(`outside engine at ${m[1]}`);
  return { url: m[1] };
}

async function main() {
  const emu = await boot();
  const report = { apk, started: new Date().toISOString() };
  try {
    report.android = adb('shell', 'getprop', 'ro.build.version.release');
    report.abi = adb('shell', 'getprop', 'ro.product.cpu.abi');
    report.webview = adb('shell', 'dumpsys', 'webviewupdate').match(/Current WebView package \(name, version\): \(([^)]*)\)/)?.[1] ?? null;
    log(`installing ${apk}`);
    adb('install', '-r', '-g', ...(abi ? ['--abi', abi] : []), apk);
    report.installedAbi = abi ?? 'default';
    adb('logcat', '-c');
    adb('shell', 'am', 'force-stop', PKG);
    adb('shell', 'run-as', PKG, 'rm', '-f', 'files/engine/bench-engine.json');
    if (outside) report.outsideEngine = await startOutsideEngine();
    adb('shell', 'am', 'start', '-W', '-n', `${PKG}/.MainActivity`);
    // The page's DevTools socket: webview_devtools_remote_<pid>.
    let socket = null;
    for (let i = 0; i < 60 && !socket; i++) {
      const pid = adb('shell', 'pidof', PKG);
      const unix = adb('shell', 'cat', '/proc/net/unix');
      socket = unix.match(new RegExp(`@(webview_devtools_remote_${pid})\\b`))?.[1] ?? null;
      if (!socket) await sleep(1000);
    }
    if (!socket) throw new Error('the app has no WebView DevTools socket: is the APK a debug build (--android-debug)?');
    adb('forward', 'tcp:9333', `localabstract:${socket}`);
    const page = await cdpPage('http://127.0.0.1:9333', 'appassets.androidplatform.net');
    for (let i = 0; i < 180 && !(await page.evaluate(() => document.querySelector('#app[data-ready="1"]') !== null)); i++) await sleep(1000);
    log('the interface painted');
    report.page = await page.evaluate(async () => {
      const bridge = window.RepackshotAndroid;
      const out = { bridge: !!bridge, engineAnswer: null, info: null, fetchError: null, engineState: null, console: null, gpu: null };
      if (!bridge) return out;
      out.engineAnswer = String(bridge.engine());
      try {
        const a = JSON.parse(out.engineAnswer);
        if (a.url) {
          const res = await fetch(`${a.url}/api/info`, { headers: { 'X-Repackshot-Token': a.token }, cache: 'no-store' });
          out.info = { status: res.status, body: await res.json() };
        }
      } catch (err) {
        out.fetchError = `${err?.name}: ${err?.message}`;
      }
      if (typeof bridge.engineState === 'function') out.engineState = String(bridge.engineState());
      if (typeof bridge.console === 'function') out.console = String(bridge.console(''));
      if (navigator.gpu) {
        try {
          const ad = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
          out.gpu = ad ? { vendor: ad.info.vendor, architecture: ad.info.architecture, description: ad.info.description, fallback: ad.info.isFallbackAdapter } : 'no adapter';
        } catch (err) {
          out.gpu = `error: ${err?.message}`;
        }
      } else out.gpu = 'no WebGPU';
      return out;
    });
    // What the interface itself concluded (Settings ▸ Render engine's choice and reason line).
    report.interface = await page.evaluate(() => {
      const el = document.querySelector('.status');
      return { status: el?.textContent?.replace(/\s+/g, ' ').trim() ?? null };
    });
    writeFileSync(join(OUT, 'page.png'), await page.screenshot());
    page.close();
  } catch (err) {
    report.error = err instanceof Error ? err.message : String(err);
  } finally {
    try {
      writeFileSync(join(OUT, 'logcat.txt'), adb('logcat', '-d', '-s', 'Repackshot', 'chromium'));
      writeFileSync(join(OUT, 'engine-log.txt'), adb('shell', 'run-as', PKG, 'sh', '-c', 'cat files/engine/launcher.err; tail -n 50 files/engine/logs/*.log 2>/dev/null'));
    } catch {
      // A release build has no run-as.
    }
    report.finished = new Date().toISOString();
    writeFileSync(join(OUT, 'report.json'), JSON.stringify(report, null, 2));
    if (emu && !keep) {
      try {
        adb('emu', 'kill');
      } catch {
        emu.kill();
      }
    }
  }
  const reached = report.page?.info?.status === 200 && report.page?.info?.body?.host === 'android';
  console.log(JSON.stringify({ reached, android: report.android, abi: report.abi, webview: report.webview, fetchError: report.page?.fetchError ?? null, gpu: report.page?.gpu ?? null, error: report.error ?? null }, null, 2));
  log(`report: ${join(OUT, 'report.json')}`);
  process.exit(reached ? 0 : 1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
