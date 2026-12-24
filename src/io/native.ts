// The desktop launcher (engine/crates/rt-app, ARCHITECTURE §5.5), seen from
// the page: detection, and a client for its API (info, hardware, the model
// store by blob, the installer's pending choice, folders, heartbeat, and the
// system's dialogs with the files chosen in them).
//
// The launcher opens the window at http://127.0.0.1:<port>/#token=<hex>. The
// token is taken from the fragment at once, kept in sessionStorage (a reload
// keeps working) and removed from the address bar; every /api/* call carries
// it in X-Repackshot-Token. In the web version there is no token and nothing
// here is used. The contract is engine/crates/rt-app/README.md.

export const TOKEN_KEY = 'repackshot.token';
const TOKEN_RE = /^[0-9a-f]{32}$/;

export interface LocationLike {
  hash: string;
  pathname: string;
  search: string;
}
export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}
export interface HistoryLike {
  replaceState(data: unknown, unused: string, url?: string): void;
}

/**
 * The launcher's token: from `#token=` (then kept in `storage` and removed from the address
 * bar), else from `storage`. Null in the web version.
 */
export function takeLaunchToken(loc: LocationLike, storage: StorageLike | null, history: HistoryLike | null): string | null {
  const m = /(?:^#|&)token=([0-9a-f]{32})(?:&|$)/.exec(loc.hash);
  if (m) {
    try {
      storage?.setItem(TOKEN_KEY, m[1]);
    } catch {
      // Storage refused: the token still works for this page.
    }
    try {
      history?.replaceState(null, '', loc.pathname + loc.search);
    } catch {
      // Not fatal: the fragment never reaches the server or a Referer anyway.
    }
    return m[1];
  }
  try {
    const saved = storage?.getItem(TOKEN_KEY) ?? null;
    return saved && TOKEN_RE.test(saved) ? saved : null;
  } catch {
    return null;
  }
}

export interface NativeInfo {
  app: 'repackshot';
  version: string;
  engineVersion: string;
  /** M2b: what the engine reads beyond the plain RSB (`rt_core::FEATURES`; bit 0, the textures); absent before. */
  features?: number;
  threads: number;
  /** The SIMD path the native engine renders with (`avx2`, `sse2`, `neon`, `scalar`). */
  isa: string;
  simd: string[];
  os: string;
  arch: string;
  dataDir: string;
  modelsDir: string;
  logsDir: string;
  resultsDir: string;
  portable: boolean;
  /** The browser drawing the window (`msedge`, `chromium`, `default`), or null. */
  browser: string | null;
  /** What draws the window and why (P3c): `{kind: webview2|browser|default|none, detail, reason}`; null with --serve-only. */
  window?: { kind: string; detail: string | null; reason: string | null } | null;
  pid: number;
  /** P11: where the launcher runs: `android` inside the tablet app (only the engine is offered), else the desktop. */
  host?: 'desktop' | 'android';
  /** The dialogs and file API (files.rs), version 1; absent in a launcher without them. */
  filesApi?: number;
  /** The AI runtime API (ai/mod.rs, X3b), version 1; absent in a launcher without it. */
  aiApi?: number;
  /** The AI post-processing pipeline of rt-app/src/ai/post.rs (`/api/ai/post`, X3c): its version, when there is one. */
  aiPost?: number;
  /** X7: the launcher calls a remote API in place of the local runtime and keeps its keys (`/api/ai/apikeys`), version 1. */
  aiRemote?: number;
  /** Updating from inside the application (`/api/update/*`, rt-app/src/update/, P5): its version, when there is one. */
  updateApi?: number;
  /** P8: `GET /api/automation` (where this copy keeps the command line and `rt`, and its Node.js), version 1. */
  automationApi?: number;
  /** Y12: live links from modelling programs (`/api/link/*`, rt-app/src/link.rs), version 1; absent in a launcher without them. */
  linkApi?: number;
  /** Y13: rendering across computers (`/api/net/*`, rt-app/src/net/), version 1; absent in a launcher without it. */
  netApi?: number;
  /** This launcher was started by an update (`--after-update`): the page says so once. */
  afterUpdate?: boolean;
}

export interface NativeRecommendation {
  rowId: string | null;
  recommended: string | null;
  offered: string[];
  skipped: string[];
}

export interface NativeHardware {
  cpu: string;
  cores: number;
  threads: number;
  ramBytes: number | null;
  ramGiB: number | null;
  ramUsableBytes: number | null;
  gpus: { name: string; vendor: string; vramBytes: number | null; vramGiB: number | null }[];
  device: 'gpu' | 'cpu';
  gpuFound: boolean;
  /**
   * Whether any source of the graphics cards answered (`failed`: none could be asked, so an empty `gpus` is not
   * "no graphics card"). Absent from the launchers up to v0.1.2.
   */
  gpuDetection?: 'ok' | 'failed';
  /** What each source of the graphics cards said (DXGI, the registry, CIM, wmic; nvidia-smi, DRM). */
  gpuSources?: { source: string; ok: boolean; found: number; detail: string | null }[];
  detected: boolean;
  input: { device: 'gpu'; vramGiB: number } | { device: 'cpu'; ramGiB: number } | null;
  recommendation: NativeRecommendation | null;
}

export interface BlobStatus {
  sha256: string;
  state: 'missing' | 'partial' | 'complete';
  /** Bytes written from offset 0 without a gap: where a download resumes. */
  contiguous: number;
  written: number;
  bytes?: number;
  total?: number | null;
  ready?: boolean;
  damaged?: boolean;
  actual?: string | null;
  checking?: { done: number; total: number } | null;
}

export interface StoreFile {
  name: string;
  role: string;
  sha256: string;
  bytes: number;
  state: 'missing' | 'partial' | 'complete';
  written?: number;
  contiguous?: number;
  damaged?: boolean;
  checking?: boolean;
}

export interface StoreModel {
  key: string;
  source: 'catalogue' | 'imported';
  installed: boolean;
  state: 'missing' | 'partial' | 'complete';
  totalBytes: number;
  presentBytes: number;
  files: StoreFile[];
  manifest?: unknown;
}

export interface StoreList {
  dir: string;
  installed: string[];
  models: StoreModel[];
}

export interface PendingModels {
  device: 'gpu' | 'cpu';
  keys: string[];
  /**
   * The inference runtime the installer ticked beside the models (phase U10, `ai-runtimes.json` key). The launcher
   * starts downloading it itself at its first launch (`Ai::start_pending_runtime`); the page only knows it was there.
   */
  runtime?: string;
}

/** A path the person chose in one of the launcher's dialogs (engine/crates/rt-app/src/files.rs). */
export interface NativeGrant {
  id: string;
  /** The last part of the path. */
  name: string;
  /** The whole path, as the person reads it. */
  path: string;
  folder: boolean;
  read: boolean;
  write: boolean;
  /** Bytes of a file (null for a folder, or a file not written yet). */
  size: number | null;
}

/** A file type of a dialog: `extensions` without the dot (`png`, `repack`, `repack.json`); `*` is every file. */
export interface DialogFilter {
  name: string;
  extensions: string[];
}

export type DialogResult = { cancelled: true } | { cancelled: false; file: NativeGrant; files: NativeGrant[] };

export interface FolderDialogOptions {
  title: string;
  /** Where it starts: a grant id or a folder path (only a hint). */
  start?: string;
  /** The files under it can be listed and read (an import). */
  read?: boolean;
  /** New files can be created in it (default true). */
  write?: boolean;
  /** Windows' fallback folder dialog: the text of its file name box. */
  folderItem?: string;
}

export interface OpenDialogOptions {
  title: string;
  multiple?: boolean;
  filters?: DialogFilter[];
  start?: string;
  /** The chosen file can be written back (a project saved again). */
  writable?: boolean;
}

export interface SaveDialogOptions {
  title: string;
  defaultName: string;
  filters?: DialogFilter[];
  start?: string;
}

export type FinishResult =
  | { ok: true; bytes: number }
  | { ok: false; status: number; error: string; actual?: string; contiguous?: number };

/** An API error with its HTTP status and the launcher's error code. */
export class NativeError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

type FetchFn = (input: string, init?: RequestInit) => Promise<Response>;

const SHA_RE = /^[0-9a-f]{64}$/;
const NAME_RE = /^[A-Za-z0-9_-][A-Za-z0-9._-]{0,127}$/;

function checkSha(sha: string): string {
  if (!SHA_RE.test(sha)) throw new Error(`not a sha256: ${sha}`);
  return sha;
}
function checkKey(key: string): string {
  if (!NAME_RE.test(key) || key.includes('..')) throw new Error(`not a model key: ${key}`);
  return key;
}

export class NativeClient {
  constructor(
    readonly token: string,
    readonly info: NativeInfo,
    private readonly fetchFn: FetchFn = (input, init) => fetch(input, init),
  ) {}

  /** A request to the launcher with the token. */
  request(path: string, init: RequestInit = {}): Promise<Response> {
    const headers = new Headers(init.headers);
    headers.set('X-Repackshot-Token', this.token);
    return this.fetchFn(path, { ...init, headers, cache: 'no-store' });
  }

  private async json<T>(path: string, init?: RequestInit): Promise<T> {
    const res = await this.request(path, init);
    const text = await res.text();
    let body: unknown = null;
    try {
      body = text ? JSON.parse(text) : null;
    } catch {
      body = null;
    }
    if (!res.ok) {
      const e = (body ?? {}) as { error?: string; message?: string };
      throw new NativeError(res.status, e.error ?? 'http', e.message ?? `${res.status}`);
    }
    return body as T;
  }

  hardware(device?: 'gpu' | 'cpu', refresh = false): Promise<NativeHardware> {
    const q = new URLSearchParams();
    if (device) q.set('device', device);
    if (refresh) q.set('refresh', '1');
    const s = q.toString();
    return this.json(`/api/hardware${s ? `?${s}` : ''}`);
  }

  /** G18: a line for the launcher's log (`logs/repackshot.log`). One that cannot be written is let go. */
  log(line: string): void {
    void this.request('/api/log', { method: 'POST', body: line.slice(0, 2000) }).catch(() => undefined);
  }

  /** P8: the command line of this copy (null where it has none) and the Node.js it would run with. */
  automation(): Promise<{ cli: string | null; script: string | null; rt: string | null; node: string | null }> {
    return this.json('/api/automation');
  }

  models(): Promise<StoreList> {
    return this.json('/api/models');
  }

  async blobStatus(sha: string): Promise<BlobStatus> {
    return this.json(`/api/models/blobs/${checkSha(sha)}/status`);
  }

  /** Writes a chunk of a blob at `offset` (chunks may come in any order). */
  async putChunk(sha: string, offset: number, chunk: BodyInit, total?: number): Promise<BlobStatus> {
    const q = new URLSearchParams({ offset: String(offset) });
    if (total !== undefined) q.set('total', String(total));
    return this.json(`/api/models/blobs/${checkSha(sha)}?${q}`, { method: 'PUT', body: chunk });
  }

  /** Checks a fully written blob against its name; a mismatch leaves it damaged (422). */
  async finishBlob(sha: string, bytes?: number): Promise<FinishResult> {
    const q = bytes !== undefined ? `?bytes=${bytes}` : '';
    const res = await this.request(`/api/models/blobs/${checkSha(sha)}/finish${q}`, { method: 'POST' });
    const body = (await res.json().catch(() => ({}))) as { bytes?: number; error?: string; actual?: string; contiguous?: number };
    if (res.ok) return { ok: true, bytes: body.bytes ?? 0 };
    return { ok: false, status: res.status, error: body.error ?? 'http', ...(body.actual ? { actual: body.actual } : {}), ...(body.contiguous !== undefined ? { contiguous: body.contiguous } : {}) };
  }

  /** A complete blob, whole or a byte range `[start, end]` (inclusive). */
  async readBlob(sha: string, range?: [number, number]): Promise<Response> {
    return this.request(`/api/models/blobs/${checkSha(sha)}`, range ? { headers: { Range: `bytes=${range[0]}-${range[1]}` } } : {});
  }

  async deleteBlob(sha: string): Promise<void> {
    await this.json(`/api/models/blobs/${checkSha(sha)}`, { method: 'DELETE' });
  }

  async importModel(key: string, manifest: unknown): Promise<void> {
    await this.json(`/api/models/imported/${checkKey(key)}`, { method: 'PUT', body: JSON.stringify(manifest) });
  }

  /** Marks a model installed (every blob of it must be complete). */
  async install(key: string): Promise<{ installed: string[] }> {
    return this.json('/api/models/installed', { method: 'POST', body: JSON.stringify({ key: checkKey(key) }) });
  }

  /** Uninstalls a model and deletes the blobs no installed model (nor one in `keep`) uses. */
  async remove(key: string, keep: string[] = []): Promise<{ deleted: string[] }> {
    const q = keep.length ? `?keep=${keep.map(checkKey).join(',')}` : '';
    return this.json(`/api/models/${checkKey(key)}${q}`, { method: 'DELETE' });
  }

  /** What the installer chose to download, or null. */
  pendingModels(): Promise<PendingModels | null> {
    return this.json('/api/pending-models');
  }

  async consumePendingModels(): Promise<void> {
    await this.json('/api/pending-models', { method: 'DELETE' });
  }

  async openFolder(target: 'data' | 'models' | 'logs' | 'results' | { path: string }): Promise<void> {
    await this.json('/api/open-folder', { method: 'POST', body: JSON.stringify(typeof target === 'string' ? { folder: target } : target) });
  }

  /** The launcher answers the dialogs and the file API (`/api/info` filesApi ≥ 1). */
  get hasFiles(): boolean {
    return (this.info.filesApi ?? 0) >= 1;
  }

  /** The system's folder dialog. Throws a NativeError (`no-dialog`, `dialog-open`) when none can be shown. */
  dialogFolder(opts: FolderDialogOptions): Promise<DialogResult> {
    return this.json('/api/dialog/folder', { method: 'POST', body: JSON.stringify(opts) });
  }

  /** The system's open dialog. */
  dialogOpen(opts: OpenDialogOptions): Promise<DialogResult> {
    return this.json('/api/dialog/open', { method: 'POST', body: JSON.stringify(opts) });
  }

  /** The system's save dialog (it asks before replacing a file). */
  dialogSave(opts: SaveDialogOptions): Promise<DialogResult> {
    return this.json('/api/dialog/save', { method: 'POST', body: JSON.stringify(opts) });
  }

  /** A new file in a chosen folder (or `downloads`): `name`, or `name (2)`… when taken; never an overwrite. */
  writeNew(dir: string, name: string, body: Blob): Promise<NativeGrant> {
    return this.json(`/api/files?${new URLSearchParams({ dir, name })}`, { method: 'PUT', body });
  }

  /** Writes a chosen file whole (a temporary file renamed over it). */
  writeFile(id: string, body: Blob): Promise<NativeGrant> {
    return this.json(`/api/files/${encodeURIComponent(id)}`, { method: 'PUT', body });
  }

  /** A chosen file's bytes, whole or a range `[start, end]` (inclusive). */
  readFile(id: string, range?: [number, number]): Promise<Response> {
    return this.request(`/api/files/${encodeURIComponent(id)}`, range ? { headers: { Range: `bytes=${range[0]}-${range[1]}` } } : {});
  }

  fileInfo(id: string): Promise<NativeGrant & { hashing: { done: number; total: number } | null }> {
    return this.json(`/api/files/${encodeURIComponent(id)}/info`);
  }

  /** The SHA-256 of a chosen file, computed by the launcher. */
  hashFile(id: string): Promise<{ sha256: string; bytes: number }> {
    return this.json(`/api/files/${encodeURIComponent(id)}/sha256`, { method: 'POST' });
  }

  /** The files under a folder chosen for reading, with their paths relative to it. */
  listFolder(id: string): Promise<{ files: { id: string; name: string; rel: string; size: number }[] }> {
    return this.json(`/api/files/${encodeURIComponent(id)}/list`);
  }

  /** Shows a chosen file (selected) or folder in the system's file manager. */
  async reveal(id: string): Promise<void> {
    await this.json(`/api/files/${encodeURIComponent(id)}/reveal`, { method: 'POST' });
  }

  /** The project file opened or saved last (the launcher remembers it), granted again; null when there is none. */
  lastProject(): Promise<NativeGrant | null> {
    return this.json('/api/projects/last');
  }

  async setLastProject(id: string): Promise<void> {
    await this.json('/api/projects/last', { method: 'PUT', body: JSON.stringify({ id }) });
  }

  /** `GET /api/update`: where an update from inside the application is (P5). The caller reads it with `parseInstallStatus`. */
  updateStatus(): Promise<unknown> {
    return this.json('/api/update');
  }

  /** `POST /api/update/install` (202): the launcher downloads, checks and installs; throws a NativeError when it refuses (400 `bad-url`, 409 `not-updatable`, `busy`). */
  updateInstall(req: { tag: string; assetUrl: string; sumsUrl: string; size?: number }): Promise<unknown> {
    return this.json('/api/update/install', { method: 'POST', body: JSON.stringify(req) });
  }

  /** `POST /api/update/cancel`: stops a download or a check, and clears a failure. */
  updateCancel(): Promise<unknown> {
    return this.json('/api/update/cancel', { method: 'POST' });
  }

  /** Opens an https:// address in the system's browser. */
  async openUrl(url: string): Promise<void> {
    await this.json('/api/open-url', { method: 'POST', body: JSON.stringify({ url }) });
  }

  /**
   * Keeps the launcher alive: it quits 20 s after the last beat (the window was closed). The
   * beats run in a small worker where there is one, whose timers are not throttled in a hidden
   * tab; else on this page's timers. Returns the function that stops them.
   */
  startHeartbeat(intervalMs = 5000): () => void {
    const url = new URL('/api/alive', globalThis.location?.href ?? 'http://127.0.0.1/').href;
    if (typeof Worker === 'function' && typeof Blob === 'function' && typeof URL.createObjectURL === 'function') {
      try {
        const src = `let t=0;onmessage=(e)=>{const d=e.data;clearInterval(t);const beat=()=>fetch(d.url,{method:'POST',headers:{'X-Repackshot-Token':d.token},cache:'no-store'}).catch(()=>{});beat();t=setInterval(beat,d.ms);};`;
        const blobUrl = URL.createObjectURL(new Blob([src], { type: 'text/javascript' }));
        const w = new Worker(blobUrl);
        w.postMessage({ url, token: this.token, ms: intervalMs });
        return () => {
          w.terminate();
          URL.revokeObjectURL(blobUrl);
        };
      } catch {
        // Fall through to the page's own timers.
      }
    }
    const beat = () => void this.request('/api/alive', { method: 'POST' }).catch(() => undefined);
    beat();
    const id = setInterval(beat, intervalMs);
    return () => clearInterval(id);
  }
}

/**
 * The launcher, when the page runs in its window: the token from the URL or the session, and an
 * answer from `/api/info`. Null in the web version (no token) or when the launcher does not
 * answer. Call it early: it removes the token from the address bar synchronously.
 */
export function connectNative(
  opts: {
    location?: LocationLike;
    storage?: StorageLike | null;
    history?: HistoryLike | null;
    fetch?: FetchFn;
  } = {},
): Promise<NativeClient | null> {
  const g = globalThis as { location?: LocationLike; sessionStorage?: StorageLike; history?: HistoryLike };
  const loc = opts.location ?? g.location;
  if (!loc) return Promise.resolve(null);
  let storage: StorageLike | null = null;
  try {
    storage = opts.storage !== undefined ? opts.storage : (g.sessionStorage ?? null);
  } catch {
    storage = null;
  }
  const token = takeLaunchToken(loc, storage, opts.history !== undefined ? opts.history : (g.history ?? null));
  if (!token) return Promise.resolve(null);
  const fetchFn: FetchFn = opts.fetch ?? ((input, init) => fetch(input, init));
  return (async () => {
    try {
      const res = await fetchFn('/api/info', { headers: { 'X-Repackshot-Token': token }, cache: 'no-store' });
      if (!res.ok) return null;
      const info = (await res.json()) as NativeInfo;
      return info && info.app === 'repackshot' ? new NativeClient(token, info, fetchFn) : null;
    } catch {
      return null;
    }
  })();
}

/**
 * P11: the native engine the Android tablet app starts beside its page. The page stays at the app's own origin (its
 * storage, saver and updates as before) and calls the launcher at `http://127.0.0.1:<port>` across origins; the app
 * hands its address and token to its own page only (`RepackshotAndroid.engine()`: `{"url","token"}` as JSON, or an
 * empty text while there is none). Null in a browser, on the desktop, in an app from before it, or when the engine did
 * not start or does not answer: the page renders with its own engine then.
 */
export async function connectAndroidEngine(win: unknown = globalThis, fetchImpl?: FetchFn): Promise<NativeClient | null> {
  return (await probeAndroidEngine(win, fetchImpl)).client;
}

/**
 * The Android app's engine and, when the page is inside the app but cannot reach it, why (`problem`, a technical line
 * Settings ▸ Render engine shows as it is): what the app says of its launcher (`{"error": ...}`: not in the package,
 * would not start, ended, did not answer in time), or what the page met calling it. `problem` is null outside the app.
 */
export async function probeAndroidEngine(
  win: unknown = globalThis,
  fetchImpl?: FetchFn,
  wait: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
): Promise<{ client: NativeClient | null; problem: string | null }> {
  const bridge = (win as { RepackshotAndroid?: { engine?: unknown; engineState?: unknown; console?: unknown } } | null)?.RepackshotAndroid;
  if (!bridge || typeof bridge.engine !== 'function') return { client: null, problem: null };
  const fail = (problem: string) => ({ client: null, problem });
  let text: string;
  try {
    text = String((bridge.engine as () => unknown).call(bridge) ?? '');
  } catch (err) {
    return fail(`bridge: ${errText(err)}`);
  }
  if (!text) return fail('the app did not start its engine');
  let answer: { url?: unknown; token?: unknown; error?: unknown };
  try {
    answer = JSON.parse(text) as typeof answer;
  } catch {
    return fail('the app answered something unreadable');
  }
  if (typeof answer.error === 'string') return fail(answer.error);
  const { url, token } = answer;
  // Only the app's own launcher on this device: loopback, a port, nothing else.
  if (typeof url !== 'string' || !/^http:\/\/127\.0\.0\.1:\d{1,5}$/.test(url)) return fail('the app gave an address that is not this device’s');
  if (typeof token !== 'string' || !/^[0-9a-f]{32}$/.test(token)) return fail('the app gave a malformed token');
  const base = fetchImpl ?? ((input: string, init?: RequestInit) => fetch(input, init));
  const fetchFn: FetchFn = (path, init) => base(url + path, init);
  // A launcher that has just printed its address may still be opening its port: a few tries, a moment apart.
  let lastErr: unknown = null;
  for (let attempt = 0; attempt < ANDROID_TRIES; attempt++) {
    if (attempt > 0) await wait(ANDROID_RETRY_MS);
    try {
      const res = await fetchFn('/api/info', { headers: { 'X-Repackshot-Token': token }, cache: 'no-store' });
      if (!res.ok) return fail(`${url}/api/info answered ${res.status}`);
      const info = (await res.json()) as NativeInfo;
      if (!info || info.app !== 'repackshot' || info.host !== 'android') return fail(`${url} is not this app’s engine`);
      return { client: new NativeClient(token, info, fetchFn), problem: null };
    } catch (err) {
      lastErr = err;
    }
  }
  // The request never reached it: what the app knows of its engine and what the WebView logged of the request are the
  // only ways to tell a refused request (mixed content, CORS, cleartext) from an engine that is gone.
  return fail([`${url}/api/info: ${errText(lastErr)}`, ...androidDiagnosis(bridge, url)].join(' · '));
}

/** Tries of the Android engine's first request, and the pause between them. */
export const ANDROID_TRIES = 3;
export const ANDROID_RETRY_MS = 700;

/** The app's account of its engine and the WebView's console lines about its address (MainActivity's bridge), or nothing. */
function androidDiagnosis(bridge: { engineState?: unknown; console?: unknown }, url: string): string[] {
  const out: string[] = [];
  try {
    if (typeof bridge.engineState === 'function') {
      const st = JSON.parse(String((bridge.engineState as () => unknown).call(bridge))) as { alive?: unknown; problem?: unknown; log?: unknown };
      const parts = [st.alive === true ? 'engine running' : 'engine not running'];
      if (typeof st.problem === 'string' && st.problem) parts.push(st.problem);
      if (typeof st.log === 'string' && st.log) parts.push(`log: ${st.log}`);
      out.push(parts.join(', '));
    }
  } catch {
    // An app from before the bridge had it: nothing to add.
  }
  try {
    if (typeof bridge.console === 'function') {
      const host = url.replace(/^http:\/\//, '');
      const lines = JSON.parse(String((bridge.console as (needle: string) => unknown).call(bridge, host))) as unknown;
      if (Array.isArray(lines)) {
        const last = lines.filter((l): l is string => typeof l === 'string').slice(-2);
        if (last.length > 0) out.push(`WebView: ${last.join(' / ')}`);
      }
    }
  } catch {
    // Nothing readable: nothing to add.
  }
  return out;
}

function errText(err: unknown): string {
  return err instanceof Error ? `${err.name}: ${err.message}` : String(err);
}
