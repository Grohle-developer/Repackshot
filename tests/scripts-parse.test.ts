// The Node scripts the release and the checks run (packaging/, tools/) are not imported by any test, so a script
// that does not even parse went unseen until the release ran it: v0.2.3's first build stopped at a line of
// packaging/release.mjs that a shell had broken in two. Every one of them must at least parse.

import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(__dirname, '..');

/** Every `.mjs` under `dir`, recursively (no node_modules). */
function scripts(dir: string): string[] {
  const out: string[] = [];
  for (const e of readdirSync(join(ROOT, dir), { withFileTypes: true })) {
    if (e.name === 'node_modules') continue;
    const rel = join(dir, e.name);
    if (e.isDirectory()) out.push(...scripts(rel));
    else if (e.name.endsWith('.mjs')) out.push(rel);
  }
  return out;
}

describe('the release and check scripts', () => {
  const all = [...scripts('packaging'), ...scripts('tools')];

  it('are there to check', () => {
    expect(all).toContain(join('packaging', 'release.mjs'));
    expect(all.length).toBeGreaterThan(10);
  });

  it('all parse', () => {
    const broken = all.filter((f) => spawnSync(process.execPath, ['--check', join(ROOT, f)], { encoding: 'utf8' }).status !== 0);
    expect(broken).toEqual([]);
  }, 120_000);
});
