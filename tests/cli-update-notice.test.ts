// Y17: the command line's update notice (src/cli/update-notice.ts) and its place in the MCP protocol (src/cli/mcp.ts).
// The files, the network and the clock are fakes: what is tested is when the notice is said, in which words, how
// often the feed is asked, and that nothing but protocol ever reaches an MCP client.

import { describe, expect, it } from 'vitest';
import { createMcpServer, logNotification } from '../src/cli/mcp';
import {
  CHECK_INTERVAL_MS,
  CHECK_TIMEOUT_MS,
  RETRY_INTERVAL_MS,
  cacheIsFresh,
  checkForUpdate,
  dataDir,
  knownNotice,
  optedOut,
  parseCache,
  parsePointer,
  pickLang,
  type UpdateDeps,
} from '../src/cli/update-notice';
import type { UpdateOutcome } from '../src/core/updates';

const DIR = '/home/ana/.local/share/repackshot';
const CACHE = `${DIR}/cli-update-check.json`;
const POINTER = `${DIR}/install.json`;
const T0 = Date.UTC(2026, 11, 14, 12);

function release(version: string): UpdateOutcome {
  return { ok: true, release: { version, publishedAt: null, pageUrl: `https://github.com/o/r/releases/tag/v${version}`, assets: [], highlights: [] } };
}

interface World {
  files: Record<string, string>;
  asked: number[];
  now: number;
  deps: UpdateDeps;
}

/** A world of files in a map, a clock and a feed that answers `answer` (and counts how often it is asked). */
function world(answer: UpdateOutcome | 'hang', files: Record<string, string> = {}, env: Record<string, string> = {}): World {
  const w: World = {
    files: { ...files } as Record<string, string>,
    asked: [] as number[],
    now: T0,
    deps: {
      env: { HOME: '/home/ana', ...env },
      platform: 'linux',
      read: (p: string) => w.files[p] ?? null,
      write: (p: string, t: string) => {
        w.files[p] = t;
      },
      exists: (p: string) => p in w.files,
      now: () => w.now,
      fetchLatest: async (timeoutMs: number) => {
        w.asked.push(timeoutMs);
        if (answer === 'hang') return { ok: false, fault: { code: 'TIMEOUT' } } as UpdateOutcome;
        return answer;
      },
    },
  };
  return w;
}

const OFFLINE: UpdateOutcome = { ok: false, fault: { code: 'OFFLINE' } };

describe('the notice when a newer Repackshot exists', () => {
  it('says so, with the version and how to update, when the feed has a newer release', async () => {
    const w = world(release('0.2.12'));
    const line = await checkForUpdate('0.2.11', w.deps);
    expect(line).toContain('0.2.12');
    expect(line).toContain('0.2.11');
    expect(line).toContain('Settings > Updates');
    expect(line).toContain('https://github.com/o/r/releases/tag/v0.2.12');
    expect(line).toContain('--no-update-check');
    expect(line).not.toContain('\n');
  });

  it('says nothing for the same version, or an older release, or a version this copy cannot read', async () => {
    expect(await checkForUpdate('0.2.11', world(release('0.2.11')).deps)).toBeNull();
    expect(await checkForUpdate('0.2.11', world(release('0.2.10')).deps)).toBeNull();
    // A development build with no readable version has nothing to compare: silence, not a guess.
    expect(await checkForUpdate('dev', world(release('9.9.9')).deps)).toBeNull();
  });

  it('is in Spanish when the locale says so', async () => {
    const w = world(release('0.2.12'), {}, { LANG: 'es_ES.UTF-8' });
    const line = await checkForUpdate('0.2.11', w.deps);
    expect(line).toContain('Ajustes > Actualizaciones');
    expect(line).toContain('0.2.12');
    expect(pickLang({ REPACKSHOT_LANG: 'en', LANG: 'es_ES' })).toBe('en');
    expect(pickLang({ LANG: 'esperanto' })).toBe('en');
    expect(pickLang({})).toBe('en');
  });
});

describe('how often the feed is asked, and never in the way', () => {
  it('asks once and keeps the answer for a day; a cached newer version is still said, with no new request', async () => {
    const w = world(release('0.2.12'));
    expect(await checkForUpdate('0.2.11', w.deps)).toContain('0.2.12');
    expect(w.asked).toEqual([CHECK_TIMEOUT_MS]);
    w.now += CHECK_INTERVAL_MS - 1000;
    expect(await checkForUpdate('0.2.11', w.deps)).toContain('0.2.12');
    expect(w.asked).toHaveLength(1);
    // The next day it asks again.
    w.now += 2000;
    await checkForUpdate('0.2.11', w.deps);
    expect(w.asked).toHaveLength(2);
  });

  it('says nothing from a cache that is the same version, and updating the CLI silences an old cache', async () => {
    const w = world(release('0.2.12'));
    await checkForUpdate('0.2.11', w.deps);
    expect(await checkForUpdate('0.2.12', w.deps)).toBeNull();
  });

  it('works offline: no line, no error, and the failed look is not repeated at every command', async () => {
    const w = world(OFFLINE);
    expect(await checkForUpdate('0.2.11', w.deps)).toBeNull();
    expect(w.asked).toHaveLength(1);
    expect(parseCache(w.files[CACHE])).toMatchObject({ ok: false, latest: null });
    expect(await checkForUpdate('0.2.11', w.deps)).toBeNull();
    expect(w.asked).toHaveLength(1);
    w.now += RETRY_INTERVAL_MS + 1;
    await checkForUpdate('0.2.11', w.deps);
    expect(w.asked).toHaveLength(2);
  });

  it('keeps what it knew when a later look fails', async () => {
    const w = world(OFFLINE, { [CACHE]: JSON.stringify({ checkedAt: T0 - CHECK_INTERVAL_MS - 5, ok: true, latest: { version: '0.2.12', pageUrl: 'https://github.com/o/r/releases/tag/v0.2.12' } }) });
    expect(await checkForUpdate('0.2.11', w.deps)).toContain('0.2.12');
    // The failed look kept the version known before it, so the next quiet read still says it.
    expect(knownNotice('0.2.11', w.deps)).toContain('0.2.12');
  });

  it('passes the feed a short time limit', async () => {
    const w = world('hang');
    await checkForUpdate('0.2.11', w.deps);
    expect(w.asked[0]).toBeLessThanOrEqual(3000);
  });

  it('never throws, whatever the world does', async () => {
    const w = world(release('0.2.12'));
    w.deps.fetchLatest = async () => {
      throw new Error('boom');
    };
    expect(await checkForUpdate('0.2.11', w.deps)).toBeNull();
    w.deps.read = () => {
      throw new Error('disk');
    };
    expect(await checkForUpdate('0.2.11', w.deps)).toBeNull();
  });

  it('treats a cache from the future, or a corrupt one, as stale', () => {
    expect(cacheIsFresh({ checkedAt: T0 + 5000, ok: true, latest: null }, T0)).toBe(false);
    expect(parseCache('not json')).toBeNull();
    expect(parseCache('{"checkedAt":"yesterday","ok":true}')).toBeNull();
    // A link that is not https is dropped from what is read back (it ends up in a terminal).
    expect(parseCache('{"checkedAt":1,"ok":true,"latest":{"version":"1.0.0","pageUrl":"javascript:alert(1)"}}')?.latest).toBeNull();
  });
});

describe('the opt-out', () => {
  it('is the flag or the environment variable', () => {
    expect(optedOut({}, false)).toBe(false);
    expect(optedOut({}, true)).toBe(true);
    expect(optedOut({ REPACKSHOT_NO_UPDATE_CHECK: '1' }, false)).toBe(true);
    expect(optedOut({ REPACKSHOT_NO_UPDATE_CHECK: 'true' }, false)).toBe(true);
    expect(optedOut({ REPACKSHOT_NO_UPDATE_CHECK: '0' }, false)).toBe(false);
    expect(optedOut({ REPACKSHOT_NO_UPDATE_CHECK: '' }, false)).toBe(false);
  });
});

describe('where the files are', () => {
  it('follows the desktop application’s data folder', () => {
    expect(dataDir({ LOCALAPPDATA: 'C:\\Users\\Ana\\AppData\\Local' }, 'win32')).toMatch(/Repackshot$/);
    expect(dataDir({ USERPROFILE: 'C:\\Users\\Ana' }, 'win32')).toMatch(/AppData[\\/]Local[\\/]Repackshot$/);
    expect(dataDir({ HOME: '/home/ana' }, 'linux')).toBe(DIR);
    expect(dataDir({ XDG_DATA_HOME: '/x/share', HOME: '/home/ana' }, 'linux')).toBe('/x/share/repackshot');
    // A relative XDG_DATA_HOME is ignored, as the launcher does.
    expect(dataDir({ XDG_DATA_HOME: 'share', HOME: '/home/ana' }, 'linux')).toBe(DIR);
    expect(dataDir({}, 'linux')).toBeNull();
  });
});

describe('the pointer to the current install (a stale copy reads it)', () => {
  const pointer = (v: string, extra: Record<string, unknown> = {}) => JSON.stringify({ version: v, dir: '/opt/repackshot', script: '/opt/repackshot/cli/repackshot-cli.mjs', command: '/usr/bin/repackshot-cli', portable: false, ...extra });

  it('reads a well-formed pointer and refuses the rest', () => {
    expect(parsePointer(pointer('0.2.12'))).toEqual({ version: '0.2.12', dir: '/opt/repackshot', script: '/opt/repackshot/cli/repackshot-cli.mjs', command: '/usr/bin/repackshot-cli', portable: false });
    expect(parsePointer('{"version":"0.2.12"}')).toBeNull();
    expect(parsePointer('{"version":"soon","dir":"/x"}')).toBeNull();
    expect(parsePointer('[]')).toBeNull();
    expect(parsePointer('')).toBeNull();
    expect(parsePointer('{"version":"1.0.0","dir":"/x"}')).toEqual({ version: '1.0.0', dir: '/x', script: null, command: null, portable: false });
  });

  it('tells a stale copy where the newer one is, with no network', async () => {
    const w = world('hang', { [POINTER]: pointer('0.2.12'), '/opt/repackshot/cli/repackshot-cli.mjs': '' });
    const line = knownNotice('0.2.0', w.deps);
    expect(line).toContain('0.2.0');
    expect(line).toContain('0.2.12');
    expect(line).toContain('/opt/repackshot/cli/repackshot-cli.mjs');
    expect(w.asked).toHaveLength(0);
    // The check says it too, and the pointer wins over the feed's page.
    const checked = await checkForUpdate('0.2.0', world(release('0.2.12'), { [POINTER]: pointer('0.2.12'), '/opt/repackshot/cli/repackshot-cli.mjs': '' }).deps);
    expect(checked).toContain('/opt/repackshot/cli/repackshot-cli.mjs');
  });

  it('says nothing when the pointer is the same or older, or points at something that is gone', () => {
    const script = { '/opt/repackshot/cli/repackshot-cli.mjs': '' };
    expect(knownNotice('0.2.12', world('hang', { [POINTER]: pointer('0.2.12'), ...script }).deps)).toBeNull();
    expect(knownNotice('0.2.13', world('hang', { [POINTER]: pointer('0.2.12'), ...script }).deps)).toBeNull();
    expect(knownNotice('0.2.0', world('hang', { [POINTER]: pointer('0.2.12') }).deps)).toBeNull();
    expect(knownNotice('0.2.0', world('hang', { [POINTER]: 'garbage' }).deps)).toBeNull();
  });
});

describe('the MCP stdio stays clean', () => {
  const tools = [] as const;
  const initialize = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } });

  it('carries the notice inside the protocol: the instructions of initialize', async () => {
    const server = createMcpServer({ name: 'repackshot', version: '0.2.11' }, tools, { notice: () => 'Repackshot 0.2.12 is available' });
    const line = await server.handle(initialize);
    const reply = JSON.parse(line as string);
    expect(reply.result.instructions).toContain('Repackshot 0.2.12 is available');
    expect(reply.result.capabilities.logging).toEqual({});
  });

  it('has no note when there is no notice (and says none about opting out)', async () => {
    const server = createMcpServer({ name: 'repackshot', version: '0.2.11' }, tools, { notice: () => null });
    const reply = JSON.parse((await server.handle(initialize)) as string);
    expect(reply.result.instructions).not.toContain('Note for the user');
  });

  it('sends the log notification as one JSON-RPC line, once the client is initialized', async () => {
    const server = createMcpServer({ name: 'repackshot', version: '0.2.11' }, tools);
    let ready = 0;
    server.whenReady(() => ready++);
    await server.handle(initialize);
    expect(ready).toBe(0);
    expect(await server.handle(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }))).toBeNull();
    expect(ready).toBe(1);
    await server.handle(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }));
    expect(ready).toBe(1);
    const line = logNotification('a newer Repackshot is out');
    expect(line).not.toContain('\n');
    expect(JSON.parse(line)).toEqual({ jsonrpc: '2.0', method: 'notifications/message', params: { level: 'notice', logger: 'repackshot-cli', data: 'a newer Repackshot is out' } });
  });

  it('answers logging/setLevel, and every line the server gives is JSON-RPC (nothing loose)', async () => {
    const server = createMcpServer({ name: 'repackshot', version: '0.2.11' }, tools, { notice: () => 'newer' });
    const lines = [
      initialize,
      JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'logging/setLevel', params: { level: 'info' } }),
      JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/list' }),
      JSON.stringify({ jsonrpc: '2.0', id: 4, method: 'ping' }),
      'garbage',
    ];
    for (const l of lines) {
      const out = await server.handle(l);
      expect(out).not.toBeNull();
      const parsed = JSON.parse(out as string);
      expect(parsed.jsonrpc).toBe('2.0');
    }
    expect(JSON.parse((await server.handle(lines[1])) as string).result).toEqual({});
  });
});
