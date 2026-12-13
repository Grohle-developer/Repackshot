// The local CI (tools/ci-local.py, CLAUDE.md rule 2b) on a fake repository: the engine's build cache is linked for the
// engine's workflow only. qa ran once with it, and its tests took another commit's rt.wasm from engine/target (on
// GitHub qa has none). Needs Linux with python3 and PyYAML, as the local CI itself does: skipped elsewhere.

import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

const linux = process.platform === 'linux' && spawnSync('python3', ['-c', 'import yaml']).status === 0;

describe.skipIf(!linux)('the local CI', () => {
  const home = mkdtempSync(join(tmpdir(), 'ci-local-'));
  afterAll(() => rmSync(home, { recursive: true, force: true }));

  it('links the engine’s build cache for the engine’s workflow, and not for qa', () => {
    const repo = join(home, 'repo');
    mkdirSync(join(repo, '.github/workflows'), { recursive: true });
    mkdirSync(join(repo, 'engine'), { recursive: true });
    const flow = (step: string) => `name: x\non: workflow_dispatch\njobs:\n  j:\n    runs-on: ubuntu-24.04\n    steps:\n      - name: the cache\n        run: ${step}\n`;
    writeFileSync(join(repo, '.github/workflows/qa.yml'), flow('test ! -e engine/target'));
    writeFileSync(join(repo, '.github/workflows/engine.yml'), flow('test -L engine/target'));
    writeFileSync(join(repo, 'engine/README'), 'engine');
    const tar = join(home, 'repo.tar');
    expect(spawnSync('tar', ['cf', tar, '-C', repo, '.']).status).toBe(0);
    const run = spawnSync('python3', [resolve('tools/ci-local.py'), tar, '0123456789abcdef', 'qa', 'engine'], { env: { ...process.env, HOME: home }, encoding: 'utf8' });
    expect(run.stdout).toContain('0123456: qa pass, engine pass');
    expect(run.status).toBe(0);
  });

  // A commit's files carry its commit's time (`git archive`), and the engine's build cache is shared between runs: a
  // commit older than the last one built looked already built to cargo, and another commit's crates were tested.
  it('unpacks every file with the time of the run, not the commit’s, so the shared cache cannot look newer', () => {
    const repo = join(home, 'old');
    mkdirSync(join(repo, '.github/workflows'), { recursive: true });
    mkdirSync(join(repo, 'engine'), { recursive: true });
    const flow = (step: string) => `name: x
on: workflow_dispatch
jobs:
  j:
    runs-on: ubuntu-24.04
    steps:
      - name: fresh
        run: ${step}
`;
    const fresh = 'test $(( $(date +%s) - $(stat -c %Y engine/README) )) -lt 3600';
    writeFileSync(join(repo, '.github/workflows/qa.yml'), flow(fresh));
    writeFileSync(join(repo, '.github/workflows/engine.yml'), flow(fresh));
    writeFileSync(join(repo, 'engine/README'), 'engine');
    // As old as a commit of years ago.
    utimesSync(join(repo, 'engine/README'), new Date('2001-01-01'), new Date('2001-01-01'));
    const tar = join(home, 'old.tar');
    expect(spawnSync('tar', ['cf', tar, '-C', repo, '.']).status).toBe(0);
    const run = spawnSync('python3', [resolve('tools/ci-local.py'), tar, 'fedcba9876543210', 'qa', 'engine'], { env: { ...process.env, HOME: home }, encoding: 'utf8' });
    expect(run.stdout).toContain('fedcba9: qa pass, engine pass');
    expect(run.status).toBe(0);
  });
});
