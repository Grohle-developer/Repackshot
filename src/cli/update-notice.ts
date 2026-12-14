// The command line's update notice (phase Y17): `repackshot-cli` says, on stderr and never in the way, when a newer
// Repackshot exists. Two sources, both quiet:
//
//  1. the release feed (the same GitHub feed and rules as Settings ▸ Updates: core/updates.ts, io/updates.ts), asked
//     at most once a day (an answer that failed is asked again after an hour) with a short time limit, and kept in
//     `<data>/cli-update-check.json`;
//  2. the "current install" pointer `<data>/install.json`, which the desktop application writes each time it starts
//     (engine/crates/rt-app/src/install_mark.rs): a stale copy of the command line (an old portable folder, a path an
//     assistant registered long ago) reads it and says where the newer one is.
//
// Everything that touches the world (files, network, clock) comes in through `UpdateDeps`, so the rules are tested
// with none of them. Nothing here writes to stdout: stdout is the command's result (JSON) or the MCP protocol.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, posix, win32 } from 'node:path';
import { compareVersions, isNewer, type UpdateOutcome } from '../core/updates';
import type { Lang } from '../data/types';

/** A day: how long a good answer of the feed is trusted. */
export const CHECK_INTERVAL_MS = 24 * 3_600_000;
/** An hour: how long before asking again after an answer that failed (offline, rate limited...). */
export const RETRY_INTERVAL_MS = 3_600_000;
/** How long the feed has to answer for the command line; the command never waits for it longer than this. */
export const CHECK_TIMEOUT_MS = 2_000;

export const NO_CHECK_FLAG = '--no-update-check';
export const NO_CHECK_ENV = 'REPACKSHOT_NO_UPDATE_CHECK';

const pathOf = (platform: string) => (platform === 'win32' ? win32 : posix);

type Env = Record<string, string | undefined>;

/** The user's data folder of the desktop application (engine/crates/rt-app/src/paths.rs `default_data_dir`). */
export function dataDir(env: Env, platform: string, home?: string): string | null {
  if (platform === 'win32') {
    const base = env.LOCALAPPDATA || (env.USERPROFILE ? win32.join(env.USERPROFILE, 'AppData', 'Local') : '');
    return base ? win32.join(base, 'Repackshot') : null;
  }
  const user = home || env.HOME;
  const base = env.XDG_DATA_HOME?.startsWith('/') ? env.XDG_DATA_HOME : user ? posix.join(user, '.local', 'share') : '';
  return base ? posix.join(base, 'repackshot') : null;
}

/** The check is off: the flag, or the environment variable set to anything but empty, `0` or `false`. */
export function optedOut(env: Env, flag: boolean): boolean {
  if (flag) return true;
  const v = (env[NO_CHECK_ENV] ?? '').trim().toLowerCase();
  return v !== '' && v !== '0' && v !== 'false';
}

/** English, or Spanish when the person's locale says so (`REPACKSHOT_LANG`, else `LC_ALL`, `LC_MESSAGES`, `LANG`). */
export function pickLang(env: Env): Lang {
  const v = env.REPACKSHOT_LANG || env.LC_ALL || env.LC_MESSAGES || env.LANG || '';
  return /^es(\b|[_-])/i.test(v) ? 'es' : 'en';
}

// ------------------------------------------------------------------ the pointer

/** What the desktop application says about the install it runs from (`install.json`). */
export interface InstallPointer {
  version: string;
  /** The program's folder. */
  dir: string;
  /** `cli/repackshot-cli.mjs` of that install, when it has one. */
  script: string | null;
  /** The command to type (`repackshot-cli.cmd`, `/usr/bin/repackshot-cli`...), when it has one. */
  command: string | null;
  portable: boolean;
}

const str = (v: unknown, max = 1024): string | null => (typeof v === 'string' && v.length > 0 && v.length <= max ? v : null);

/** The pointer read from its text; null for anything that is not one (no readable version or folder). */
export function parsePointer(text: string): InstallPointer | null {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof json !== 'object' || json === null || Array.isArray(json)) return null;
  const o = json as Record<string, unknown>;
  const version = str(o.version, 64);
  const dir = str(o.dir);
  if (!version || !dir || compareVersions(version, '0.0.0') === null) return null;
  return { version, dir, script: str(o.script), command: str(o.command), portable: o.portable === true };
}

// ------------------------------------------------------------------ the cache

/** What the last look at the feed left. */
export interface CheckCache {
  /** Epoch milliseconds of the look. */
  checkedAt: number;
  /** The look got an answer. A failed one keeps the latest version known before it. */
  ok: boolean;
  latest: { version: string; pageUrl: string } | null;
}

export function parseCache(text: string): CheckCache | null {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof json !== 'object' || json === null || Array.isArray(json)) return null;
  const o = json as Record<string, unknown>;
  if (typeof o.checkedAt !== 'number' || !Number.isFinite(o.checkedAt) || typeof o.ok !== 'boolean') return null;
  let latest: CheckCache['latest'] = null;
  if (typeof o.latest === 'object' && o.latest !== null) {
    const l = o.latest as Record<string, unknown>;
    const version = str(l.version, 64);
    const pageUrl = str(l.pageUrl, 2048);
    if (version && pageUrl && compareVersions(version, '0.0.0') !== null && pageUrl.startsWith('https://')) latest = { version, pageUrl };
  }
  return { checkedAt: o.checkedAt, ok: o.ok, latest };
}

/** The cache needs no new look yet. A clock that went back (a `checkedAt` in the future) counts as stale. */
export function cacheIsFresh(cache: CheckCache, now: number): boolean {
  const age = now - cache.checkedAt;
  return age >= 0 && age < (cache.ok ? CHECK_INTERVAL_MS : RETRY_INTERVAL_MS);
}

// ------------------------------------------------------------------ the words

const WORDS = {
  en: {
    update: (v: string, current: string, url: string) =>
      `repackshot-cli: Repackshot ${v} is available (this is ${current}). Update in the app: Settings > Updates, or download it from ${url}. Turn this off with ${NO_CHECK_FLAG} or ${NO_CHECK_ENV}=1.`,
    stale: (v: string, current: string, where: string) =>
      `repackshot-cli: this copy is ${current}, but Repackshot ${v} is installed at ${where}. Run that one, or update this copy (Settings > Updates in the app). Turn this off with ${NO_CHECK_FLAG} or ${NO_CHECK_ENV}=1.`,
  },
  es: {
    update: (v: string, current: string, url: string) =>
      `repackshot-cli: hay una versión nueva de Repackshot, la ${v} (esta es la ${current}). Actualiza desde la aplicación: Ajustes > Actualizaciones, o descárgala en ${url}. Desactiva este aviso con ${NO_CHECK_FLAG} o ${NO_CHECK_ENV}=1.`,
    stale: (v: string, current: string, where: string) =>
      `repackshot-cli: esta copia es la ${current}, pero Repackshot ${v} está instalado en ${where}. Usa esa, o actualiza esta copia (Ajustes > Actualizaciones en la aplicación). Desactiva este aviso con ${NO_CHECK_FLAG} o ${NO_CHECK_ENV}=1.`,
  },
} as const;

/** The one line for a release that is newer than this copy. */
export function updateLine(lang: Lang, current: string, latest: { version: string; pageUrl: string }): string {
  return WORDS[lang].update(latest.version, current, latest.pageUrl);
}

/** The one line for a newer copy that the desktop application says is installed. */
export function staleLine(lang: Lang, current: string, pointer: InstallPointer): string {
  return WORDS[lang].stale(pointer.version, current, pointer.script ?? pointer.command ?? pointer.dir);
}

// ------------------------------------------------------------------ the check

/** What the check needs from the world. */
export interface UpdateDeps {
  env: Env;
  platform: string;
  home?: string;
  /** The file's text, or null when it is not there or cannot be read. */
  read(path: string): string | null;
  /** Writes the file (and its folder). Failures are the dependency's to swallow. */
  write(path: string, text: string): void;
  exists(path: string): boolean;
  now(): number;
  /** Asks the release feed (io/updates.ts `fetchLatestRelease`); never throws. */
  fetchLatest(timeoutMs: number): Promise<UpdateOutcome>;
}

/** The deps of a real command line: the file system, the clock and the feed. */
export function realDeps(fetchLatest: UpdateDeps['fetchLatest']): UpdateDeps {
  return {
    env: process.env,
    platform: process.platform,
    read: (p) => {
      try {
        return readFileSync(p, 'utf8');
      } catch {
        return null;
      }
    },
    write: (p, text) => {
      try {
        mkdirSync(dirname(p), { recursive: true });
        writeFileSync(p, text);
      } catch {
        // A folder that cannot be written only means the feed is asked again next time.
      }
    },
    exists: (p) => existsSync(p),
    now: () => Date.now(),
    fetchLatest,
  };
}

const CACHE_FILE = 'cli-update-check.json';
const POINTER_FILE = 'install.json';

/**
 * What can be said with no network: a newer install the desktop application points at, else what the last look at the
 * feed found. Null when there is nothing to say (up to date, no pointer, no cache). Used at once by the MCP server.
 */
export function knownNotice(current: string, deps: UpdateDeps): string | null {
  const dir = dataDir(deps.env, deps.platform, deps.home);
  if (!dir) return null;
  const lang = pickLang(deps.env);
  const pointerText = deps.read(pathOf(deps.platform).join(dir, POINTER_FILE));
  const pointer = pointerText === null ? null : parsePointer(pointerText);
  // The pointer counts when it is newer and the thing it points at is still there (a removed install says nothing).
  if (pointer && isNewer(pointer.version, current) && (pointer.script === null || deps.exists(pointer.script))) return staleLine(lang, current, pointer);
  const cacheText = deps.read(pathOf(deps.platform).join(dir, CACHE_FILE));
  const cache = cacheText === null ? null : parseCache(cacheText);
  if (cache?.latest && isNewer(cache.latest.version, current)) return updateLine(lang, current, cache.latest);
  return null;
}

/**
 * The line to print, or null: looks at the pointer and the cache first and asks the feed only when the cache has
 * gone stale. It never throws and never takes longer than `CHECK_TIMEOUT_MS` plus a file write.
 */
export async function checkForUpdate(current: string, deps: UpdateDeps): Promise<string | null> {
  try {
    const dir = dataDir(deps.env, deps.platform, deps.home);
    if (!dir) return null;
    const first = knownNotice(current, deps);
    // A newer install is the more useful thing to say; it needs no network.
    const cacheFile = pathOf(deps.platform).join(dir, CACHE_FILE);
    const cacheText = deps.read(cacheFile);
    const cache = cacheText === null ? null : parseCache(cacheText);
    if (cache && cacheIsFresh(cache, deps.now())) return first;
    const out = await deps.fetchLatest(CHECK_TIMEOUT_MS);
    const now = deps.now();
    if (out.ok) {
      const latest = { version: out.release.version, pageUrl: out.release.pageUrl };
      deps.write(cacheFile, JSON.stringify({ checkedAt: now, ok: true, latest } satisfies CheckCache));
      return first ?? (isNewer(latest.version, current) ? updateLine(pickLang(deps.env), current, latest) : null);
    }
    // Offline or refused: remember when we tried (and what was known), so the next commands do not all wait.
    deps.write(cacheFile, JSON.stringify({ checkedAt: now, ok: false, latest: cache?.latest ?? null } satisfies CheckCache));
    return first;
  } catch {
    return null;
  }
}
