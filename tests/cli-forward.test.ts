// Y17: a stale `repackshot-cli` forwards to the newer installed one (src/cli/forward.ts). The decision is tested with
// fakes; the forward itself, its exit code and the MCP stdio through it, against the built dist-cli/repackshot-cli.mjs
// (skipped when it is not built: `npm run qa` builds it before the tests) with a fake "newer install".

import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { FORWARDED_ENV, NO_FORWARD_ENV, forwardLine, forwardTarget } from '../src/cli/forward';
import type { UpdateDeps } from '../src/cli/update-notice';

const DIR = '/home/ana/.local/share/repackshot';
const SCRIPT = '/opt/repackshot/cli/repackshot-cli.mjs';
const SELF = '/home/ana/old/cli/repackshot-cli.mjs';

function deps(files: Record<string, string>, env: Record<string, string> = {}): UpdateDeps {
  return {
    env: { HOME: '/home/ana', ...env },
    platform: 'linux',
    home: '/home/ana',
    read: (p) => files[p] ?? null,
    write: () => {},
    exists: (p) => p in files,
    now: () => 0,
    fetchLatest: async () => ({ ok: false, fault: { code: 'OFFLINE' } }),
  };
}
const pointer = (version: string, script: string | null = SCRIPT) => JSON.stringify({ version, dir: '/opt/repackshot', script, portable: false });
const installed = (version: string) => ({ [`${DIR}/install.json`]: pointer(version), [SCRIPT]: '' });

describe('when a stale copy forwards', () => {
  it('to a newer installed version whose script is there', () => {
    expect(forwardTarget('0.2.11', SELF, deps(installed('0.2.15')), false)).toEqual({ version: '0.2.15', script: SCRIPT });
  });

  it('never to the same or a lower version', () => {
    expect(forwardTarget('0.2.15', SELF, deps(installed('0.2.15')), false)).toBeNull();
    expect(forwardTarget('0.2.16', SELF, deps(installed('0.2.15')), false)).toBeNull();
  });

  it('not when the script is gone or the pointer is unreadable (the copy runs itself and says where, as before)', () => {
    expect(forwardTarget('0.2.11', SELF, deps({ [`${DIR}/install.json`]: pointer('0.2.15') }), false)).toBeNull();
    expect(forwardTarget('0.2.11', SELF, deps({ [`${DIR}/install.json`]: pointer('0.2.15', null) }), false)).toBeNull();
    expect(forwardTarget('0.2.11', SELF, deps({ [`${DIR}/install.json`]: 'garbage' }), false)).toBeNull();
    expect(forwardTarget('0.2.11', SELF, deps({}), false)).toBeNull();
  });

  it('not with --no-forward or REPACKSHOT_NO_FORWARD', () => {
    expect(forwardTarget('0.2.11', SELF, deps(installed('0.2.15')), true)).toBeNull();
    expect(forwardTarget('0.2.11', SELF, deps(installed('0.2.15'), { [NO_FORWARD_ENV]: '1' }), false)).toBeNull();
    expect(forwardTarget('0.2.11', SELF, deps(installed('0.2.15'), { [NO_FORWARD_ENV]: '0' }), false)).not.toBeNull();
  });

  it('not twice in a row, and not to itself', () => {
    expect(forwardTarget('0.2.11', SELF, deps(installed('0.2.15'), { [FORWARDED_ENV]: '1' }), false)).toBeNull();
    expect(forwardTarget('0.2.11', SCRIPT, deps(installed('0.2.15')), false)).toBeNull();
  });

  it('says so in one line, in both languages', () => {
    const t = { version: '0.2.15', script: SCRIPT };
    expect(forwardLine('en', '0.2.11', t)).toBe(`repackshot-cli 0.2.11: forwarding to the installed 0.2.15 at ${SCRIPT}.`);
    expect(forwardLine('es', '0.2.11', t)).toContain('0.2.15');
    expect(forwardLine('es', '0.2.11', t)).not.toContain('\n');
  });
});

const CLI = 'dist-cli/repackshot-cli.mjs';

describe.skipIf(!existsSync(CLI))('the forward, end to end, with the built command line', () => {
  const root = mkdtempSync(join(tmpdir(), 'repackshot-forward-'));
  const data = join(root, 'data');
  const folder = join(data, process.platform === 'win32' ? 'Repackshot' : 'repackshot');
  mkdirSync(folder, { recursive: true });
  // The "newer install": prints one JSON-RPC line with what it got, and exits with 7.
  const fake = join(root, 'newer.mjs');
  writeFileSync(
    fake,
    "import { readFileSync } from 'node:fs';\nlet input = '';\ntry { input = readFileSync(0, 'utf8'); } catch {}\nprocess.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { fake: true, argv: process.argv.slice(2), forwarded: process.env.REPACKSHOT_FORWARDED, input } }) + '\\n');\nprocess.exitCode = 7;\n",
  );
  const point = (version: string, script: string) => writeFileSync(join(folder, 'install.json'), JSON.stringify({ version, dir: root, script, portable: false }));
  const run = (args: string[], env: Record<string, string> = {}, input = '') =>
    spawnSync('node', [CLI, ...args], { encoding: 'utf8', input, env: { ...process.env, LOCALAPPDATA: data, XDG_DATA_HOME: data, HOME: root, USERPROFILE: root, REPACKSHOT_NO_UPDATE_CHECK: '1', REPACKSHOT_NO_FORWARD: '', REPACKSHOT_FORWARDED: '', ...env } });

  it('runs the newer script with the same arguments, passes its exit code and says so on stderr only', () => {
    point('99.0.0', fake);
    const r = run(['info', 'x.repack', '--json']);
    expect(r.status).toBe(7);
    const out = JSON.parse(r.stdout);
    expect(out.result).toMatchObject({ fake: true, argv: ['info', 'x.repack', '--json'], forwarded: '1' });
    expect(r.stderr).toContain('forwarding to the installed 99.0.0');
    expect(r.stdout).not.toContain('forwarding');
  });

  it('keeps the MCP stdio clean through the forward: stdin reaches the newer server, its stdout is all there is', () => {
    point('99.0.0', fake);
    const line = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' });
    const r = run(['mcp'], {}, `${line}\n`);
    const lines = r.stdout.split('\n').filter(Boolean);
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0]).result.input).toBe(`${line}\n`);
    expect(r.stderr).toContain('forwarding');
  });

  it('does not forward with --no-forward, REPACKSHOT_NO_FORWARD, the loop marker, a missing script or an older pointer', () => {
    point('99.0.0', fake);
    for (const r of [run(['--version', '--no-forward']), run(['--version'], { REPACKSHOT_NO_FORWARD: '1' }), run(['--version'], { REPACKSHOT_FORWARDED: '1' })]) {
      expect(r.status).toBe(0);
      expect(r.stdout).toMatch(/^\d+\.\d+\.\d+\n$/);
      expect(r.stderr).not.toContain('forwarding');
    }
    point('99.0.0', join(root, 'gone.mjs'));
    expect(run(['--version']).stdout).toMatch(/^\d+\.\d+\.\d+\n$/);
    point('0.0.1', fake);
    const old = run(['--version']);
    expect(old.status).toBe(0);
    expect(old.stderr).not.toContain('forwarding');
  });
});
