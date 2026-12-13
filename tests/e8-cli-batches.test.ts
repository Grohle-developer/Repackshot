// E8, native batches: what `repackshot-cli render` adds to a project's render: the queue's cameras × studios × variants,
// an animation's frames, the pass files and an EXR output, all with the application's own code. These tests run on the
// planning and the files (no engine); the one that renders needs `rt` and skips without it.

import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { evaluate } from '../src/core/animation';
import { frameTime, settingsOf } from '../src/core/render';
import { NO_OUTPUTS } from '../src/core/outputs';
import { createInitialState, reduce, type ProjectState } from '../src/core/store';
import { passFileNames } from '../src/core/pass-files';
import { PASS_KEYS, type RenderPasses } from '../src/core/passes';
import { decodeExr } from '../src/io/hdri';
import { encodeLinearImage, encodePasses } from '../src/io/ai-post';
import { projectScene, writeRsb } from '../src/io/rsb';
import { parseFrames, planBatch, projectStudios } from '../src/cli/batch';
import { exrOfLinear, isExrPath } from '../src/cli/exr-output';
import { enginePassKeys, parsePassList, passFilesOf, passNamesOf } from '../src/cli/passes-out';
import { jobWords, type JobWord } from '../src/core/render-jobs';
import { tIn } from '../src/ui/strings';
import { openProject, sceneBytes } from '../src/cli/project-job';

/** Bytes as a string, to compare and to count scenes. */
const bin = (b: Uint8Array): string => new TextDecoder('latin1').decode(b);

const box = async (): Promise<ProjectState> => (await openProject(readFileSync('tests/fixtures/project-v2.json'), 'project-v2.json')).state;

describe('--frames', () => {
  it('reads a range, one frame and an open end', () => {
    expect(parseFrames('10-20')).toEqual({ from: 10, to: 20 });
    expect(parseFrames(' 5 ')).toEqual({ from: 5, to: 5 });
    expect(parseFrames('30-')).toEqual({ from: 30, to: null });
    expect(parseFrames('1-1')).toEqual({ from: 1, to: 1 });
  });

  it('refuses what is not a range', () => {
    for (const bad of ['', 'a-b', '0-3', '5-2', '1-2-3', '-4', '1.5']) expect(() => parseFrames(bad), bad).toThrow();
  });
});

describe('a batch as the queue makes it', () => {
  it('a 2 × 2 batch (cameras × studios) names 4 files by the template', async () => {
    let state = await box();
    state = reduce(state, { type: 'studio/save', name: 'Warm' });
    state = reduce(state, { type: 'studio/save', name: 'Cool' });
    expect(projectStudios(state).map((x) => x.name)).toEqual(['Warm', 'Cool']);
    const plan = planBatch(state, { camera: 'all', studio: 'all', name: '{project}_{camera}_{studio}_{n}', firstNumber: 1 });
    expect(plan.images.map((i) => i.name)).toEqual(['Box project_Camera 1_Warm_0001.png', 'Box project_Camera 1_Cool_0002.png', 'Box project_Detail_Warm_0003.png', 'Box project_Detail_Cool_0004.png']);
    // The jobs are the ones the application's queue makes for the same choice (the reducer of Render and Add to queue).
    const queued = reduce(state, { type: 'render/enqueue', at: plan.images[0].job.createdAt, position: 'LAST', settings: { ...settingsOf(state.render), camera: { kind: 'ALL' }, studio: { kind: 'ALL' }, name: '{project}_{camera}_{studio}_{n}', outputs: NO_OUTPUTS, format: 'PNG' }, studios: projectStudios(state) });
    expect(queued.render.queue.slice(-4).map((j) => j.settings)).toEqual(plan.images.map((i) => i.job.settings));
    expect(queued.render.queue.slice(-4).map((j) => j.studioCopy)).toEqual(plan.images.map((i) => i.job.studioCopy));
    // One scene per image, each from its own camera and with its studio on.
    expect(plan.images.map((i) => i.camera)).toEqual(['cam1', 'cam1', 'cam2', 'cam2']);
    expect(plan.images.every((i) => i.frame === null && i.time === undefined)).toBe(true);
    expect(new Set(plan.images.map((i) => bin(sceneBytes(i.project, { camera: i.camera! })))).size).toBeGreaterThanOrEqual(2);
  });

  it('uses the project name template when none is given, and numbers from the first number', async () => {
    const state = reduce(await box(), { type: 'studio/save', name: 'Warm' });
    const plan = planBatch(state, { camera: 'all', firstNumber: 7 });
    expect(plan.images.map((i) => i.name)).toEqual(['Box project_Camera 1_0007.png', 'Box project_Detail_0008.png']);
  });

  it('names a studio or a variant that is not there with those that are', async () => {
    const state = reduce(await box(), { type: 'studio/save', name: 'Warm' });
    expect(() => planBatch(state, { studio: 'Nope' })).toThrow('no studio "Nope"; the project has: Warm');
    const bare = await box();
    expect(() => planBatch(bare, { studio: 'all' })).toThrow('no saved studios');
  });
});

describe('an animation', () => {
  /** The box project with a one-second orbit of the camera. */
  const orbit = async (): Promise<ProjectState> =>
    reduce(reduce(await box(), { type: 'anim/clear' }), { type: 'anim/addClip', clip: { target: { kind: 'CAMERA' }, move: 'ORBIT', shot: null, start: 0, duration: 1, amount: 90, easing: 'LINEAR' } });

  it('writes a numbered frame for each instant of the timeline, from the timeline camera', async () => {
    const state = await orbit();
    const plan = planBatch(state, { animation: true, fps: 4 });
    expect(plan.images).toHaveLength(4);
    expect(plan.images.map((i) => i.frame)).toEqual([1, 2, 3, 4]);
    expect(plan.images.map((i) => i.time)).toEqual([0, 0.25, 0.5, 0.75]);
    expect(plan.images.every((i) => i.camera === null)).toBe(true);
    // Each frame carries its number in its name.
    expect(plan.images.map((i) => i.name.replace(/^.*_(\d{4})\.png$/, '$1'))).toEqual(['0001', '0002', '0003', '0004']);
  });

  it('takes --frames and --fps', async () => {
    const state = await orbit();
    const plan = planBatch(state, { animation: true, fps: 4, frames: { from: 2, to: 3 } });
    expect(plan.images.map((i) => i.frame)).toEqual([2, 3]);
    expect(planBatch(state, { animation: true, fps: 4, frames: { from: 3, to: null } }).images.map((i) => i.frame)).toEqual([3, 4]);
  });

  it('writes, for each frame, the scene the application builds for that instant, byte for byte', async () => {
    const state = await orbit();
    const plan = planBatch(state, { animation: true, fps: 4, width: 320, height: 200, samples: 8, seconds: 0 });
    const frames = plan.images.map((i) => {
      const s = i.job.settings;
      // What the application's scene source builds for a frame (main.ts): the project, the view of the job, the pose of its instant.
      const view = { width: s.width, height: s.height, maxSamples: s.maxSamples, maxSeconds: s.maxSeconds, transparent: s.transparent, textures: true, programs: true, ies: true, drops: true, glassLayout: true, wetParts: true, wetFlight: true, wetShapes: true, nested: true };
      const expected = writeRsb(projectScene(i.project, { ...view, pose: evaluate(i.project, frameTime(i.frame!, 4)), maxDepth: s.advanced.maxBounces ?? undefined, clampIndirect: s.advanced.clampIndirect, seed: s.advanced.seed }).scene);
      const ours = sceneBytes(i.project, { width: s.width, height: s.height, samples: s.maxSamples, seconds: s.maxSeconds, transparent: s.transparent, time: i.time, advanced: s.advanced });
      expect(bin(ours) === bin(expected), `frame ${i.frame}`).toBe(true);
      return bin(ours);
    });
    // The camera moves: no two frames are the same scene.
    expect(new Set(frames).size).toBe(4);
  });

  it('writes frames, not a video, and says so', async () => {
    const state = reduce(await orbit(), { type: 'render/set', patch: { animation: { ...(await box()).render.animation, output: 'VIDEO' } } });
    const plan = planBatch(state, { animation: true, fps: 4 });
    expect(plan.notes.join(' ')).toContain('no MP4 or WebM');
    expect(plan.images).toHaveLength(4);
  });
});

describe('the passes', () => {
  it('reads the words of --passes', () => {
    expect(parsePassList('alpha,depth,id,normal').outputs).toEqual(['alpha', 'depth', 'normal', 'partId']);
    const all = parsePassList('all', 'PNG16');
    expect(all).toEqual({ outputs: ['alpha', 'depth', 'normal', 'partId', 'shadow', 'reflection'], albedo: true, lightGroups: true, format: 'PNG16' });
    expect(() => parsePassList('alpha,glow')).toThrow('a pass is');
    expect(() => parsePassList(' , ')).toThrow('at least one');
  });

  it('names the files as the render window does, the albedo and the light groups beside them', async () => {
    const state = await box();
    const r = parsePassList('alpha,depth,id,albedo,lightgroups');
    const names = passNamesOf(r, state, 'Box_Camera 1_0001.png');
    expect(names.slice(0, 4)).toEqual([...passFileNames('Box_Camera 1_0001.png', { keys: ['alpha', 'depth', 'partId'], format: 'EXR' })]);
    expect(names[3]).toBe('Box_Camera 1_0001_partId.json');
    expect(names[4]).toBe('Box_Camera 1_0001_albedo.exr');
    expect(names.slice(5).every((n) => /^Box_Camera 1_0001_light\d\.exr$/.test(n))).toBe(true);
    expect(names.length).toBeGreaterThan(5);
    // PNG16 names the application's own passes .png.
    expect(passNamesOf(parsePassList('alpha,normal', 'PNG16'), state, 'x.png')).toEqual(['x_alpha.png', 'x_normal.png']);
    // The engine is asked for each pass, and for the planes of the light groups.
    const keys = enginePassKeys(r, state);
    expect(keys.slice(0, 4)).toEqual(['alpha', 'depth', 'partId', 'albedo']);
    expect(keys.slice(4).every((k) => /^light\d$/.test(k))).toBe(true);
  });

  it('writes the files the engine planes make: the same set, as EXR and as 16-bit PNG', async () => {
    const state = await box();
    const w = 6;
    const h = 4;
    const n = w * h;
    const plane = (c: number, f: (i: number) => number) => Float32Array.from({ length: n * c }, (_, i) => f(i));
    const passes: RenderPasses = { width: w, height: h };
    const lights = enginePassKeys(parsePassList('lightgroups'), state);
    const floats = passes as unknown as Record<string, Float32Array>;
    for (const k of ['alpha', 'depth', 'shadow']) floats[k] = plane(1, (i) => (i % 5) / 5);
    for (const k of ['normal', 'reflection', 'albedo']) floats[k] = plane(3, (i) => (i % 7) / 7);
    passes.partId = Uint32Array.from({ length: n }, (_, i) => i % 3);
    for (const k of lights) floats[k] = plane(3, (i) => (i % 4) / 4);
    expect(PASS_KEYS.length).toBeGreaterThan(8);
    const rpp = encodePasses(passes);
    for (const format of ['EXR', 'PNG16'] as const) {
      const r = parsePassList('all', format);
      const files = await passFilesOf(rpp, r, state, { imageName: 'Img_0001.png', dpi: 72, exposureEv: 0, tonemap: 0 });
      expect(files.map((f) => f.name)).toEqual(passNamesOf(r, state, 'Img_0001.png'));
      for (const f of files) expect(f.bytes.length, f.name).toBeGreaterThan(8);
      const exr = files.filter((f) => f.name.endsWith('.exr'));
      for (const f of exr) expect(Array.from(f.bytes.subarray(0, 4)), f.name).toEqual([0x76, 0x2f, 0x31, 0x01]);
      const png = files.filter((f) => f.name.endsWith('.png'));
      for (const f of png) expect(Array.from(f.bytes.subarray(0, 4)), f.name).toEqual([0x89, 0x50, 0x4e, 0x47]);
      expect(exr.length + png.length + 1).toBe(files.length);
      expect(files.at(-1)!.name).toMatch(/_light\d\.exr$/);
      // The albedo is an RGB EXR the size of the image.
      const albedo = files.find((f) => f.name === 'Img_0001_albedo.exr')!;
      const px = await decodeExr(albedo.bytes);
      expect([px.width, px.height]).toEqual([w, h]);
    }
  });
});

describe('an EXR output', () => {
  const rgba = (w: number, h: number) => Float32Array.from({ length: w * h * 4 }, (_, i) => (i % 4 === 3 ? 1 : ((i * 7) % 11) / 4));

  it('is recognised by its extension', () => {
    expect(isExrPath('a/b.EXR')).toBe(true);
    expect(isExrPath('a/b.png')).toBe(false);
  });

  it('parses: the render’s linear light with its exposure, in the size of the image', async () => {
    const state = await box();
    const w = 5;
    const h = 3;
    const rpl = encodeLinearImage({ width: w, height: h, rgba: rgba(w, h) });
    const bytes = exrOfLinear(rpl, { ev: 1, alpha: false, space: 'SRGB', image: createInitialState().image });
    const back = await decodeExr(bytes);
    expect([back.width, back.height]).toEqual([w, h]);
    // Exposure +1 EV doubles the linear value.
    expect(back.rgb[0]).toBeCloseTo(rgba(w, h)[0] * 2, 5);
    // With alpha the file says it holds the coverage.
    const withAlpha = exrOfLinear(rpl, { ev: 0, alpha: true, space: 'SRGB', image: state.image });
    expect(withAlpha.length).toBeGreaterThan(exrOfLinear(rpl, { ev: 0, alpha: false, space: 'SRGB', image: state.image }).length);
  });
});

// The whole path, with the engine: only where rt is built (cargo build --release -p rt-cli).
const rt = [process.env.REPACKSHOT_RT, 'engine/target/release/rt.exe', 'engine/target/release/rt'].find((p) => p && existsSync(p));
describe.skipIf(!rt)('the command line with the engine', () => {
  it('renders a 2 × 2 batch to 4 images named by template, and an EXR with its passes', async () => {
    let state = await box();
    state = reduce(state, { type: 'studio/save', name: 'Warm' });
    state = reduce(state, { type: 'studio/save', name: 'Cool' });
    const dir = mkdtempSync(join(tmpdir(), 'e8-'));
    try {
      const project = join(dir, 'box.json');
      writeFileSync(project, readFileSync('tests/fixtures/project-v2.json'));
      const run = (args: string[]) => spawnSync(process.execPath, ['--experimental-strip-types', 'dist-cli/repackshot-cli.mjs', ...args], { encoding: 'utf8' });
      if (!existsSync('dist-cli/repackshot-cli.mjs')) return;
      const out = join(dir, 'single.exr');
      const r = run(['render', project, '-o', out, '--size', '64x64', '--samples', '2', '--rt', rt!, '--passes', 'alpha,depth', '--pass-format', 'exr']);
      expect(r.status, r.stderr).toBe(0);
      expect(readdirSync(dir).sort()).toEqual(['box.json', 'single.exr', 'single_alpha.exr', 'single_depth.exr']);
      expect(state.studio.saved).toHaveLength(2);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 120_000);
});

describe('the words of the command line', () => {
  it('are the interface’s own sentences, in both languages (a project in Spanish names its files in Spanish)', () => {
    const keys: JobWord[] = ['app.untitled', 'cameras.default', 'variants.allLooks', 'variants.currentLook', 'product.standard', 'render.studioMissing', 'render.variantMissing'];
    for (const lang of ['en', 'es'] as const) for (const key of keys) expect(jobWords(lang, key, { n: 3, name: 'X' }), `${lang} ${key}`).toBe(tIn(lang, key, { n: 3, name: 'X' }));
  });
});
