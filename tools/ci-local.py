"""The CI on this computer (Linux, or WSL through tools/ci-local.mjs): runs the `run` steps of the workflows as they are
written in .github/workflows (there is no second list of checks to keep), on a clean copy of a commit.

    python3 tools/ci-local.py <commit.tar> <sha> [qa] [engine]

Node and Rust of the versions the workflows ask for live in ~/.repackshot-ci (nothing else of the computer is touched),
with the copies and the engine's build cache. The steps that `use` an action (checkout, toolchains, artifacts) are what
this script does itself or leaves out. Prints one line per step; each step's output is in ~/.repackshot-ci/logs/<sha>.
Exits with 1 when a step fails (the rest of that workflow is not run, as on GitHub).

One run at a time: a second one waits for the first. They share the engine's build cache, and a test binary built by one
has that one's folder written in it (two at once failed on a fixture of a folder already removed).
"""

import fcntl
import os
import re
import shutil
import subprocess
import sys
import time
from pathlib import Path

import yaml

HOME = Path.home() / '.repackshot-ci'
NODE = HOME / 'node'
ENV = {
    'PATH': f'{NODE}/bin:{HOME}/cargo/bin:/usr/local/bin:/usr/bin:/bin',
    'HOME': str(Path.home()),
    'LANG': 'C.UTF-8',
    'CI': 'true',
    'CARGO_HOME': str(HOME / 'cargo'),
    'RUSTUP_HOME': str(HOME / 'rustup'),
    'npm_config_cache': str(HOME / 'npm'),
}


def sh(command, **kw):
    return subprocess.run(['bash', '-e', '-o', 'pipefail', '-c', command], env={**ENV, **kw.pop('env', {})}, **kw)


def uses(job, action):
    """The `with` of the first step of a job that uses an action."""
    return next((s.get('with', {}) for s in job['steps'] if str(s.get('uses', '')).startswith(action)), None)


def toolchains(flow, job):
    node = uses(job, 'actions/setup-node')
    if node:
        major = str(node['node-version'])
        have = sh('node -v', capture_output=True, text=True).stdout if NODE.exists() else ''
        if not have.startswith(f'v{major}.'):
            print(f'installing Node {major} in {NODE}', flush=True)
            shutil.rmtree(NODE, ignore_errors=True)
            NODE.mkdir(parents=True)
            base = f'https://nodejs.org/dist/latest-v{major}.x'
            # The archive's sum is checked against the one nodejs.org publishes next to it.
            sh(f'cd {HOME} && curl -fsSLO {base}/SHASUMS256.txt && f=$(grep -o "node-v.*-linux-x64.tar.xz" SHASUMS256.txt)'
               f' && curl -fsSLO {base}/$f && grep " $f$" SHASUMS256.txt | sha256sum -c - && tar xJf $f -C {NODE} --strip-components=1 && rm $f', check=True)
    rust = uses(job, 'dtolnay/rust-toolchain')
    if rust:
        version = str(flow['env']['RUST_VERSION'])
        if not (HOME / 'cargo/bin/rustup').exists():
            print(f'installing rustup in {HOME}', flush=True)
            sh(f'curl -fsSL https://sh.rustup.rs -o {HOME}/rustup-init.sh && sh {HOME}/rustup-init.sh -y --no-modify-path --profile minimal --default-toolchain none', check=True)
        targets = ' '.join(f'-t {t.strip()}' for t in rust['targets'].split(','))
        parts = ' '.join(f'-c {c.strip()}' for c in rust['components'].split(','))
        sh(f'rustup toolchain install {version} --profile minimal {parts} {targets}', check=True, capture_output=True)


def run(root, name, sha, logs):
    flow = yaml.safe_load((root / f'.github/workflows/{name}.yml').read_text(encoding='utf-8'))
    ok = True
    for job_name, job in flow['jobs'].items():
        toolchains(flow, job)
        temp = root.parent / 'tmp'
        shutil.rmtree(temp, ignore_errors=True)
        temp.mkdir()
        base = {**{k: str(v) for k, v in (flow.get('env') or {}).items()}, 'RUNNER_TEMP': str(temp), 'GITHUB_WORKSPACE': str(root), 'GITHUB_SHA': sha}
        if os.environ.get('REPACKSHOT_CHROMIUM'):
            base['REPACKSHOT_CHROMIUM'] = os.environ['REPACKSHOT_CHROMIUM']
        default = job.get('defaults', {}).get('run', {}).get('working-directory', '.')
        for i, step in enumerate(job['steps']):
            if 'run' not in step:
                continue
            fill = lambda s: re.sub(r'\$\{\{\s*github\.workspace\s*\}\}', str(root), str(s))
            command = fill(step['run'])
            if '${{' in command:
                sys.exit(f'{name}: a step uses an expression this script does not know: {command}')
            title = step.get('name') or command.strip().split('\n')[0]
            t0 = time.time()
            log = logs / f'{name}-{i:02}.log'
            with open(log, 'w', encoding='utf-8') as out:
                done = sh(command, cwd=root / step.get('working-directory', default), env={**base, **{k: fill(v) for k, v in step.get('env', {}).items()}}, stdout=out, stderr=subprocess.STDOUT)
            good = done.returncode == 0
            print(f'{"ok  " if good else "FAIL"} {name}/{job_name}: {title} ({time.time() - t0:.0f} s)', flush=True)
            if not good:
                print(f'     {log}\n' + '\n'.join('     ' + x for x in log.read_text(encoding='utf-8', errors='replace').splitlines()[-40:]), flush=True)
                ok = False
                break
    return ok


def main():
    tar, sha, *names = sys.argv[1:]
    names = names or ['qa', 'engine']
    HOME.mkdir(exist_ok=True)
    queue = open(HOME / 'lock', 'w')
    try:
        fcntl.flock(queue, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        print('another run is going: waiting for it', flush=True)
        fcntl.flock(queue, fcntl.LOCK_EX)
    # A copy of its own for each run, removed at the end.
    run_dir = HOME / 'work' / f'{sha[:12]}-{os.getpid()}'
    root = run_dir / 'repo'
    logs = HOME / 'logs' / sha[:12]
    root.mkdir(parents=True)
    logs.mkdir(parents=True, exist_ok=True)
    # `git archive` stamps every file with its commit's time, and the engine's build cache below is shared: a commit
    # older than the last one built looks already built to cargo (its sources older than the fingerprints), and the
    # other commit's crates are what gets tested. `m` gives every file the time it is unpacked instead.
    subprocess.run(['tar', 'xmf', tar, '-C', str(root)], check=True)
    # The engine's build cache stays between runs, for the engine's workflow only: the tests of qa look for a built
    # rt.wasm in engine/target too (tests/wasm-engine.ts), and there it would be another commit's (on GitHub qa has
    # none, and those tests are skipped).
    (HOME / 'target').mkdir(exist_ok=True)
    cache = root / 'engine/target'
    try:
        results = {}
        for n in names:
            if n == 'engine' and not cache.exists():
                cache.symlink_to(HOME / 'target')
            results[n] = run(root, n, sha, logs)
    finally:
        shutil.rmtree(run_dir, ignore_errors=True)
    print(f'{sha[:7]}: ' + ', '.join(f'{n} {"pass" if v else "FAIL"}' for n, v in results.items()), flush=True)
    sys.exit(0 if all(results.values()) else 1)


main()
