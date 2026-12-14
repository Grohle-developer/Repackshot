// A stale `repackshot-cli` hands over to the newer one the desktop application says is installed (phase Y17, the lead's
// call of 2026-12-14). `install.json` (src/cli/update-notice.ts, written by the launcher) names the install in use; when it
// is a newer version whose script is still there, this copy runs that script with the same arguments, stdin, stdout and
// stderr and exits with its exit code. So a path registered long ago (an old portable folder, an MCP registration)
// runs the current version. It says so on stderr first, and never forwards to a lower or equal version, to a script that
// is gone, to itself, or twice in a row (the child is started with REPACKSHOT_FORWARDED=1 and refuses to forward).
// `--no-forward` or REPACKSHOT_NO_FORWARD=1 keeps the old behaviour: run this copy and only say where the newer one is.

import { spawn } from 'node:child_process';
import { posix, win32 } from 'node:path';
import { isNewer } from '../core/updates';
import type { Lang } from '../data/types';
import { dataDir, parsePointer, pickLang, type UpdateDeps } from './update-notice';

export const NO_FORWARD_FLAG = '--no-forward';
export const NO_FORWARD_ENV = 'REPACKSHOT_NO_FORWARD';
export const FORWARDED_ENV = 'REPACKSHOT_FORWARDED';

export interface ForwardTarget {
  version: string;
  script: string;
}

const off = (v: string | undefined) => {
  const t = (v ?? '').trim().toLowerCase();
  return t === '' || t === '0' || t === 'false';
};

/** Forwarding is not wanted: the flag, or `REPACKSHOT_NO_FORWARD` set. */
export function forwardOptedOut(env: Record<string, string | undefined>, flag: boolean): boolean {
  return flag || !off(env[NO_FORWARD_ENV]);
}

/**
 * The install to hand over to, or null: not when opted out, when this run is already a forward, when there is no
 * readable pointer, when the pointer's version is not newer than `current`, or when its script is missing or is this one.
 */
export function forwardTarget(current: string, self: string, deps: UpdateDeps, optedOutFlag: boolean): ForwardTarget | null {
  if (forwardOptedOut(deps.env, optedOutFlag) || !off(deps.env[FORWARDED_ENV])) return null;
  const dir = dataDir(deps.env, deps.platform, deps.home);
  if (!dir) return null;
  const path = deps.platform === 'win32' ? win32 : posix;
  const text = deps.read(path.join(dir, 'install.json'));
  const pointer = text === null ? null : parsePointer(text);
  if (!pointer?.script || !isNewer(pointer.version, current) || !deps.exists(pointer.script)) return null;
  if (path.resolve(pointer.script) === path.resolve(self)) return null;
  return { version: pointer.version, script: pointer.script };
}

export function forwardLine(lang: Lang, current: string, target: ForwardTarget): string {
  return lang === 'es'
    ? `repackshot-cli ${current}: pasando el control a la versión ${target.version} instalada en ${target.script}.`
    : `repackshot-cli ${current}: forwarding to the installed ${target.version} at ${target.script}.`;
}

/**
 * Runs the newer script with the arguments of this run, sharing stdin, stdout and stderr (so an MCP session passes
 * through untouched), and resolves with its exit code (1 when it was killed or could not start).
 */
export function runForward(target: ForwardTarget, argv: readonly string[], env: Record<string, string | undefined>, node: string): Promise<number> {
  return new Promise((done) => {
    const child = spawn(node, [target.script, ...argv], { stdio: ['inherit', 'inherit', 'inherit'], env: { ...env, [FORWARDED_ENV]: '1' } });
    child.on('error', () => done(1));
    child.on('exit', (code) => done(code ?? 1));
  });
}

/** The line to print before forwarding, in the person's language. */
export function announce(current: string, target: ForwardTarget, env: Record<string, string | undefined>): string {
  return forwardLine(pickLang(env), current, target);
}
