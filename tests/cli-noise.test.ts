// Finish by noise on the command line (phase Y15): `--noise <percent>` tells the engine what the application's Finish by Noise
// tells it (`RNDR.adaptive`, `RNDR.noise_threshold`), the samples and the time stay the caps, and what `rt` says it reached
// is reported. With the engine built, a tiny scene stops by noise with fewer samples than its cap.

import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { noiseTarget, parseNoise, sampleReader, sampleSummary, targetMet } from '../src/cli/noise';
import { projectSceneOf, rtArguments, sceneBytes } from '../src/cli/project-job';
import { serializeProject } from '../src/io/project';
import { reduce } from '../src/core/store';
import { cadBox, sceneWith } from './cad-fixtures';

const project = () => sceneWith(cadBox()).state;
const tmp: string[] = [];
afterAll(() => tmp.forEach((d) => rmSync(d, { recursive: true, force: true })));

describe('the threshold', () => {
  it('is a percentage, as the application\'s field takes it, with or without the % sign', () => {
    expect(parseNoise('1')).toBe(1);
    expect(parseNoise('0.8%')).toBe(0.8);
    expect(parseNoise(' 2.5 % ')).toBe(2.5);
    for (const bad of ['', '0', '-1', 'abc', '1,5', '1e2']) expect(() => parseNoise(bad), bad).toThrow(/--noise expects a percentage/);
  });

  it('is kept inside the application\'s range, 0.5 to 5 %, and says when it was moved', () => {
    expect(noiseTarget(1)).toEqual({ noiseThreshold: 0.01, percent: 1, clamped: false });
    expect(noiseTarget(0.1)).toMatchObject({ noiseThreshold: 0.005, percent: 0.5, clamped: true });
    expect(noiseTarget(20)).toMatchObject({ noiseThreshold: 0.05, percent: 5, clamped: true });
  });
});

describe('what the engine is told', () => {
  it('is the scene\'s RNDR: adaptive on and the target as a fraction, the samples as the cap', () => {
    const s = project();
    const plain = projectSceneOf(s, { width: 64, height: 48, samples: 200 }).scene.render;
    expect(plain.adaptive ?? 0).toBe(0);
    const noisy = projectSceneOf(s, { width: 64, height: 48, samples: 200, noise: 1 }).scene.render;
    expect(noisy.adaptive).toBe(1);
    expect(noisy.noiseThreshold).toBeCloseTo(0.01, 6);
    expect(noisy.maxSamples).toBe(200);
    // The scene of a render by noise is longer (RNDR 72 bytes instead of 64) and nothing else changes: with the glass counted apart off (a
    // project of before E14). With it on, as a new project has it, RNDR carries the two fields in both (76 bytes).
    const off = { ...s, render: { ...s.render, advanced: { ...s.render.advanced, glassBounces: 0 } } };
    expect(sceneBytes(off, { width: 64, height: 48, samples: 200, noise: 1 }).length).toBe(sceneBytes(off, { width: 64, height: 48, samples: 200 }).length + 8);
    expect(sceneBytes(s, { width: 64, height: 48, samples: 200, noise: 1 }).length).toBe(sceneBytes(s, { width: 64, height: 48, samples: 200 }).length);
    expect(sceneBytes(s, { width: 64, height: 48, samples: 200 }).length).toBe(sceneBytes(off, { width: 64, height: 48, samples: 200 }).length + 12);
  });

  it('follows a project saved with Finish by Noise, and --noise overrides its threshold', () => {
    let s = project();
    s = reduce(s, { type: 'render/set', patch: { finishBy: 'NOISE', noiseThreshold: 2 } });
    expect(s.render.finishBy).toBe('NOISE');
    const own = projectSceneOf(s, { width: 64, height: 48 }).scene.render;
    expect([own.adaptive, own.noiseThreshold]).toEqual([1, 0.02]);
    expect(projectSceneOf(s, { width: 64, height: 48, noise: 4 }).scene.render.noiseThreshold).toBeCloseTo(0.04, 6);
  });

  it('does not change the arguments of rt: the target is in the scene, the caps are rt\'s own', () => {
    expect(rtArguments('s.rsb', { output: 'o.png', samples: 256, seconds: 20 })).toEqual(['s.rsb', '-o', 'o.png', '--samples', '256', '--max-seconds', '20']);
  });
});

describe('what rt says it reached', () => {
  const adaptiveLines = ['scene: 12 triangles ...', 'rendered 212 spp, 1148832 rays in 0.134 s (8.57 Mrays/s)', 'adaptive: 16 to 212 spp in 18 rounds, converged, the noisiest block at 0.97 %'];

  it('reads the samples of a uniform render and of an adaptive one', () => {
    const uniform = sampleReader();
    uniform.line('rendered 64 spp, 100 rays in 1.500 s (0.00 Mrays/s)');
    expect(uniform.report()).toEqual({ min: 64, max: 64, seconds: 1.5 });
    const a = sampleReader();
    for (const l of adaptiveLines) a.line(l);
    expect(a.report()).toEqual({ min: 16, max: 212, adaptive: { rounds: 18, converged: true, noisiestPercent: 0.97 }, seconds: 0.134 });
    expect(sampleReader().report()).toBeNull();
  });

  it('says a render that stopped at its cap did not reach the target, even though rt calls it converged', () => {
    const a = sampleReader();
    for (const l of adaptiveLines) a.line(l);
    expect(targetMet(a.report(), 1)).toBe(true);
    const capped = sampleReader();
    capped.line('rendered 64 spp, 1 rays in 0.1 s (0 Mrays/s)');
    capped.line('adaptive: 16 to 64 spp in 14 rounds, converged, the noisiest block at 21.53 %');
    expect(targetMet(capped.report(), 0.5)).toBe(false);
    expect(sampleSummary(capped.report()!, 64, 0.5)).toBe('16 to 64 samples per pixel in 14 rounds, stopped at the cap of 64 samples with the noise still over 0.5 % somewhere (the noisiest block ended at 21.53 %)');
    expect(sampleSummary(a.report()!, 1000, 1)).toBe('16 to 212 samples per pixel in 18 rounds, every block under 1 % noise (the noisiest block ended at 0.97 %)');
    expect(targetMet(sampleReader().report(), 1)).toBeNull();
  });
});

// The whole path, with the engine: only where rt is built (cargo build --release -p rt-cli) and the command is.
const rt = [process.env.REPACKSHOT_RT, 'engine/target/release/rt.exe', 'engine/target/release/rt'].find((p) => p && existsSync(p));
const cli = 'dist-cli/repackshot-cli.mjs';
describe.skipIf(!rt || !existsSync(cli))('finish by noise with the engine', () => {
  const run = (args: string[]) => spawnSync(process.execPath, [cli, 'render', ...args, '--no-update-check', '--rt', rt!], { encoding: 'utf8' });

  it('stops by noise with fewer samples than the cap, and says how many it reached', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'y15-'));
    tmp.push(dir);
    const file = join(dir, 'box.repack.json');
    writeFileSync(file, new Uint8Array(await serializeProject(project()).arrayBuffer()));
    const cap = 512;
    const r = run([file, '-o', join(dir, 'noise.png'), '--size', '64x48', '--samples', String(cap), '--noise', '5', '--json']);
    expect(r.status, r.stderr).toBe(0);
    const [image] = (JSON.parse(r.stdout) as { images: { noise: number; cap: number; targetMet: boolean; samples: { min: number; max: number; adaptive?: { converged: boolean } } }[] }).images;
    expect(image.noise).toBe(5);
    expect(image.cap).toBe(cap);
    expect(image.samples.adaptive, 'rt reported an adaptive render').toBeDefined();
    expect(image.samples.max).toBeLessThan(cap);
    expect(image.samples.min).toBeGreaterThanOrEqual(16);
    expect(image.targetMet).toBe(true);
    expect(r.stderr).toMatch(/finished by noise at 5 %: \d+ to \d+ samples per pixel .* every block under 5 % noise/);
    // Without --noise the same scene takes every sample: the flag is what stopped it.
    const plain = JSON.parse(run([file, '-o', join(dir, 'plain.png'), '--size', '64x48', '--samples', '64', '--json']).stdout) as { images: { noise: number | null; samples: { min: number; max: number; adaptive?: unknown } }[] };
    expect(plain.images[0].noise).toBeNull();
    expect(plain.images[0].samples).toMatchObject({ min: 64, max: 64 });
    expect(plain.images[0].samples.adaptive).toBeUndefined();
  }, 120_000);

  it('a threshold it cannot reach in the samples allowed stops at the cap and says so', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'y15b-'));
    tmp.push(dir);
    const file = join(dir, 'noisy.repack.json');
    writeFileSync(file, readFileSync('tests/fixtures/project-v2.json'));
    const r = run([file, '-o', join(dir, 'x.png'), '--size', '64x48', '--samples', '16', '--noise', '0.5', '--json']);
    expect(r.status, r.stderr).toBe(0);
    const [image] = (JSON.parse(r.stdout) as { images: { targetMet: boolean; samples: { max: number } }[] }).images;
    expect(image.samples.max).toBe(16);
    expect(image.targetMet).toBe(false);
    expect(r.stderr).toMatch(/stopped at the cap of 16 samples/);
  }, 120_000);

  it('refuses a threshold that is not a percentage', () => {
    const r = run(['tests/fixtures/project-v2.json', '-o', 'x.png', '--noise', 'lots']);
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/--noise expects a percentage/);
  });
});
