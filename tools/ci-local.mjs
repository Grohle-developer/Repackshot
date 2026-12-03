#!/usr/bin/env node
// The CI on this computer (CLAUDE.md, rule 2b): the steps of .github/workflows/qa.yml and engine.yml, run on a clean copy
// of a commit by tools/ci-local.py: on Linux directly, on Windows in WSL (needs a distribution with python3-yaml and gcc).
//
//   npm run ci                         the commit checked out, both workflows
//   npm run ci -- --commit <ref>       another commit
//   npm run ci -- --only qa            only that workflow (qa, engine)
//   npm run ci -- --distro Ubuntu      the WSL distribution (default: WSL's own)
//
// Only what is committed is checked: changes not committed are said and left out.

import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const opt = (name) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};
const git = (...a) => execFileSync('git', ['-c', 'core.autocrlf=false', ...a], { cwd: ROOT }).toString().trim();

const sha = git('rev-parse', `${opt('commit') ?? 'HEAD'}^{commit}`);
if (!opt('commit') && git('status', '--porcelain')) console.log('changes not committed are not checked');
mkdirSync(join(ROOT, 'out'), { recursive: true });
const tar = join(ROOT, 'out', `ci-${sha.slice(0, 12)}-${process.pid}.tar`);
git('archive', '--format=tar', '-o', tar, sha);
const only = opt('only')?.split(',') ?? ['qa', 'engine'];
const script = join(ROOT, 'tools', 'ci-local.py');
let run;
if (process.platform === 'win32') {
  // C:\a\b is /mnt/c/a/b in WSL.
  const wsl = (p) => p.replace(/^([A-Za-z]):/, (_, d) => `/mnt/${d.toLowerCase()}`).replaceAll('\\', '/');
  const distro = opt('distro');
  run = spawnSync('wsl.exe', [...(distro ? ['-d', distro] : []), '--', 'python3', wsl(script), wsl(tar), sha, ...only], { stdio: 'inherit' });
} else run = spawnSync('python3', [script, tar, sha, ...only], { stdio: 'inherit' });
rmSync(tar, { force: true });
process.exitCode = run.status ?? 1;
