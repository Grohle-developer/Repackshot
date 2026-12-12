// The Node scripts the release and the checks run (packaging/, tools/) are not imported by any test, so a script
// that does not even parse went unseen until the release ran it: v0.2.3's first build stopped at a line of
// packaging/release.mjs that a shell had broken in two. Every one of them must at least parse.

import { spawn } from 'node:child_process';
import { readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/** Every `.mjs` under `dir` (relative to the repository, where the tests run), recursively. */
function scripts(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules') continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) out.push(...scripts(path));
    else if (name.endsWith('.mjs')) out.push(path);
  }
  return out;
}

describe('the release and check scripts', () => {
  const all = [...scripts('packaging'), ...scripts('tools')];

  it('are there to check', () => {
    expect(all).toContain(join('packaging', 'release.mjs'));
    expect(all.length).toBeGreaterThan(10);
  });

  it('all parse', async () => {
    // One `node --check` a file, and each costs a process start (long where an antivirus scans every one), so they run a few
    // at a time instead of one after the other: the 126 sequential starts were what ran past the limit on a busy machine.
    const parses = (file: string) =>
      new Promise<boolean>((done) => {
        const child = spawn(process.execPath, ['--check', file], { stdio: ['ignore', 'ignore', 'ignore'] });
        child.on('error', () => done(false));
        child.on('exit', (code) => done(code === 0));
      });
    const ok = new Map<string, boolean>();
    const queue = [...all];
    const lanes = Array.from({ length: 6 }, async () => {
      for (let file = queue.shift(); file !== undefined; file = queue.shift()) ok.set(file, await parses(file));
    });
    await Promise.all(lanes);
    expect(all.filter((f) => ok.get(f) !== true)).toEqual([]);
  }, 120_000);
});
