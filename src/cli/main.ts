// `repackshot-cli`: renders without a window (phase P8). It opens .repack projects, writes the engine's scene of a
// camera (as Export scene does) and runs `rt`, the engine's command line renderer, on it; or serves the same as MCP
// tools on stdio. Built for Node 22 by `npm run cli:build` into dist-cli/repackshot-cli.mjs (vite.cli.config.ts).

import { spawn } from 'node:child_process';
import * as fs from 'node:fs';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, delimiter, dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import type { ColourSpace } from '../core/colour-space';
import { VERSION } from '../core/version';
import { iccProfile } from '../io/icc';
import { convertRtTiff, rtFormatOf, rtIntermediateBits, tagRtFile } from '../io/rt-output';
import { planBatch, parseFrames, type BatchRequest } from './batch';
import { exrOfLinear, isExrPath } from './exr-output';
import { createMcpServer, objectSchema, type Tool, type ToolContent } from './mcp';
import { enginePassKeys, parsePassList, passFilesOf, passNamesOf, type PassRequest } from './passes-out';
import { cameraLabel, cameraOutput, finishArgument, freeOutput, openProject, parseSize, parseSpace, projectInfo, projectSceneOf, resolveCameras, resolveLook, resolveVariants, rtArguments, sceneBytes, SPACE_NAMES, type RenderRequest, type SceneRequest } from './project-job';
import type { PassFormat } from '../core/pass-files';
import type { ProjectState } from '../core/store';
import { writeRsb } from '../io/rsb';
import { fetchLatestRelease } from '../io/updates';
import { checkForUpdate, knownNotice, NO_CHECK_FLAG, optedOut, realDeps } from './update-notice';
import { announce, forwardTarget, NO_FORWARD_FLAG, runForward } from './forward';
import { logNotification } from './mcp';
import { noiseTarget, parseNoise, sampleReader, sampleSummary, targetMet, type SampleReport } from './noise';
import { importModel, parseUnits } from './import-job';
import { serializeProject } from '../io/project';
import type { ImportUnit } from '../core/import-options';
import { quadsOf, DEFAULT_FLAT_RATIO } from './quads';
import { parsePasses } from '../core/passes-file';

const USAGE = `repackshot-cli ${VERSION}: Repackshot renders without a window

USAGE:
    repackshot-cli render <project.repack>... -o <image|folder> [options]
    repackshot-cli render <project.repack> --animation -o <folder> [--frames A-B] [--fps N] [options]
    repackshot-cli render <project.repack> --camera all --studio all -o <folder> [options]
    repackshot-cli scene <project.repack> -o <scene.rsb> [options]
    repackshot-cli info <project.repack> [--json]
    repackshot-cli import <model> [-o <project.repack.json>] [--units mm|cm|m|in] [--template <project>] [--json]
    repackshot-cli quads <project.repack> [-o <quads.json>] [--camera <name|id>] [--size WxH] [--screen-parts <name,...>] [--visibility]
    repackshot-cli mcp
    repackshot-cli --help | --version

COMMANDS:
    render   renders a project with its own settings (camera, size, samples) to an image; PNG, or TIFF or DNG by the
             output's extension. Several projects, --camera all or --variant all write one image each: into the
             folder -o names, as <project>-<camera>.png (<project>-<camera>-<variant>.png with --variant)
             With --animation, --studio or --name it renders as the render window's queue does: cameras x studios x
             variants, or the frames of the timeline, each file named by the project's name template (-o is a folder)
    scene    writes the engine's scene (.rsb) of a camera, as Export scene does, for rt
    info     the project's cameras, variants, parts, materials and render settings
    import   reads a model (STEP, IGES, GLB/glTF, OBJ, 3DM... as the application's import does) into a project that
             keeps the name of every body in the file, with the application's default materials and studio
    quads    where each named part lands in the image of a camera (its 2-D bounding box and, for a flat part such as a
             screen, the four corners of its face with the CSS homography), as the render of that camera sees them
    mcp      a Model Context Protocol server on stdio, with the tools project_info, render_project, export_scene and
             render_scene, for an assistant (Claude Desktop, Claude Code...) to render with

OPTIONS:
    -o, --output <path>     the image, scene or folder to write
    --camera <name|id|all>  the camera to render (default: the project's active camera)
    --variant <name|id|all> the variant of the product to render (default: the look the project was saved with)
    --studio <name|id|all>  a studio saved in the project (the copies its queue kept), or all of them: one image each
    --animation             render the frames of the timeline (the camera track decides the camera), one image each
    --frames <A-B>          the frames to render, 1-based and inclusive: 10-20, 5, or 30- (to the end)
    --fps <N>               frames per second of the animation (default: the project's)
    --name <template>       the name template, with {project} {camera} {studio} {variant} {output} {date} {n} (default: the project's)
    --first-number <N>      the render number {n} of the first image of a batch (default: the project's next)
    --passes <list>         pass files beside each image: alpha, depth, normal, id, shadow, reflection, albedo, lightgroups
                            or all (images only, as the render window)
    --pass-format <f>       exr or png16, for the passes (default: the project's; albedo and light groups are always EXR)
    --size <WxH>            image size in pixels (default: the project's)
    --samples <N>           samples per pixel (default: the project's)
    --max-seconds <S>       stop after S seconds (default: the project's)
    --noise <P>             finish by noise, as the application's Finish by Noise: sample adaptively until every part of the
                            image is under P percent relative error (0.5 to 5; e.g. 1), at most --samples per pixel and
                            --max-seconds seconds. Says the samples reached (stderr, and --json)
    --threads <N>           render threads (default: every core)
    --denoise               denoise the image
    --transparent           transparent background (PNG)
    --colour-space <name>   srgb, display-p3, adobe-rgb or linear (16 bits); default: the project's. The image carries
                            its profile; a DNG carries its own colour matrix and takes no other space
    --rt <path>             the rt to run (default: REPACKSHOT_RT, then the one installed with Repackshot, then PATH)
    --json                  info, import and render as JSON (import: each part's name, triangles and bounds;
                            render: the images written and the samples each reached)
    --units <u>             import: the unit of the model's numbers, mm, cm, m or in (default: the file's own)
    --template <project>    import: keep this project's studio, cameras and render settings (its product is replaced)
    --screen-parts <names>  quads: part names (comma separated) that are screens, whatever their thickness
    --parts <names>         quads: only these parts (comma separated; default every part of the product)
    --flat-ratio <R>        quads: a part whose thickness is at most R of its longest side is flat (default ${DEFAULT_FLAT_RATIO})
    --visibility            quads: also say how much of each part the part-id pass shows (renders one sample with rt)
    --no-update-check       do not look for a newer Repackshot (also: REPACKSHOT_NO_UPDATE_CHECK=1)
    --no-forward            do not hand over to a newer installed Repackshot (also: REPACKSHOT_NO_FORWARD=1)

Once a day, at most, the command asks the release feed whether a newer Repackshot exists and, if so, says so in one line
on stderr (never on stdout). It never delays a command, and it needs no network to work.

The output's extension also chooses EXR (.exr): linear light, not denoised. Passes and EXR need the engine (rt).
An animation is written as numbered images: the video encoders are the browser's, so no MP4 or WebM is made here.

The images a project uses: PNG textures and backplates are decoded; a JPEG texture renders without its picture
(the command line has no JPEG decoder yet) and the command says so.
`;

class UsageError extends Error {}

interface Options {
  output?: string;
  camera?: string;
  variant?: string;
  studio?: string;
  animation: boolean;
  frames?: { from: number; to: number | null };
  fps?: number;
  name?: string;
  firstNumber?: number;
  passes?: PassRequest;
  passesText?: string;
  passFormat?: PassFormat;
  size?: { width: number; height: number };
  samples?: number;
  seconds?: number;
  threads?: number;
  denoise: boolean;
  transparent: boolean;
  space?: ColourSpace;
  json: boolean;
  noUpdateCheck: boolean;
  rt?: string;
  /** Y15: finish by noise, percent. */
  noise?: number;
  units?: ImportUnit;
  template?: string;
  screenParts?: string[];
  onlyParts?: string[];
  flatRatio?: number;
  visibility: boolean;
  files: string[];
}

function parse(argv: string[]): Options {
  const o: Options = { visibility: false, animation: false, denoise: false, transparent: false, json: false, noUpdateCheck: false, files: [] };
  const value = (i: number, name: string): string => {
    const v = argv[i + 1];
    if (v === undefined || v.startsWith('--')) throw new UsageError(`${name} needs a value`);
    return v;
  };
  const int = (text: string, name: string, min: number): number => {
    const n = Number(text);
    if (!Number.isFinite(n) || n < min || (name !== '--max-seconds' && !Number.isInteger(n))) throw new UsageError(`${name} expects a number of at least ${min} (got "${text}")`);
    return n;
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    switch (a) {
      case '-o':
      case '--output':
        o.output = value(i++, a);
        break;
      case '--camera':
        o.camera = value(i++, a);
        break;
      case '--variant':
        o.variant = value(i++, a);
        break;
      case '--studio':
        o.studio = value(i++, a);
        break;
      case '--animation':
        o.animation = true;
        break;
      case '--frames':
        o.frames = parseFrames(value(i++, a));
        break;
      case '--fps':
        o.fps = int(value(i++, a), a, 1);
        break;
      case '--name':
        o.name = value(i++, a);
        break;
      case '--first-number':
        o.firstNumber = int(value(i++, a), a, 1);
        break;
      case '--passes':
        o.passesText = value(i++, a);
        break;
      case '--pass-format': {
        const f = value(i++, a).toLowerCase();
        if (f !== 'exr' && f !== 'png16') throw new UsageError(`${a} is exr or png16 (got "${f}")`);
        o.passFormat = f === 'exr' ? 'EXR' : 'PNG16';
        break;
      }
      case '--size':
        o.size = parseSize(value(i++, a));
        break;
      case '--samples':
        o.samples = int(value(i++, a), a, 1);
        break;
      case '--max-seconds':
        o.seconds = int(value(i++, a), a, 0);
        break;
      case '--threads':
        o.threads = int(value(i++, a), a, 1);
        break;
      case '--rt':
        o.rt = value(i++, a);
        break;
      case '--denoise':
        o.denoise = true;
        break;
      case '--transparent':
        o.transparent = true;
        break;
      case '--colour-space':
      case '--color-space':
        o.space = parseSpace(value(i++, a));
        break;
      case '--json':
        o.json = true;
        break;
      case '--noise':
        o.noise = parseNoise(value(i++, a));
        break;
      case '--units':
        o.units = parseUnits(value(i++, a));
        break;
      case '--template':
        o.template = value(i++, a);
        break;
      case '--screen-parts':
        o.screenParts = value(i++, a).split(',').map((n) => n.trim()).filter(Boolean);
        break;
      case '--parts':
        o.onlyParts = value(i++, a).split(',').map((n) => n.trim()).filter(Boolean);
        break;
      case '--flat-ratio':
        o.flatRatio = Number(value(i, a));
        if (!Number.isFinite(o.flatRatio) || o.flatRatio <= 0) throw new UsageError(`${a} expects a positive number (got "${argv[i + 1]}")`);
        i++;
        break;
      case '--visibility':
        o.visibility = true;
        break;
      case NO_FORWARD_FLAG:
        break; // read before the parse (see main); a copy that does not forward ignores it here
      case NO_CHECK_FLAG:
        o.noUpdateCheck = true;
        break;
      default:
        if (a.startsWith('-')) throw new UsageError(`unknown option ${a}`);
        o.files.push(a);
    }
  }
  return o;
}

// ------------------------------------------------------------------ rt

function onPath(name: string): string | null {
  for (const dir of (process.env.PATH ?? '').split(delimiter)) {
    if (!dir) continue;
    const p = join(dir, name);
    if (existsSync(p) && statSync(p).isFile()) return p;
  }
  return null;
}

/** The `rt` to run: --rt, REPACKSHOT_RT, the one beside this file (the packages), then repackshot-rt or rt on PATH. */
export function findRt(explicit?: string): string {
  const exe = process.platform === 'win32' ? '.exe' : '';
  if (explicit) return explicit;
  if (process.env.REPACKSHOT_RT) return process.env.REPACKSHOT_RT;
  const here = dirname(fileURLToPath(import.meta.url));
  for (const p of [join(here, '..', `rt${exe}`), join(here, `rt${exe}`)]) if (existsSync(p)) return p;
  const found = onPath(`repackshot-rt${exe}`) ?? onPath(`rt${exe}`);
  if (found) return found;
  throw new Error('rt, the renderer, was not found: install Repackshot, or name it with --rt or REPACKSHOT_RT');
}

/** Runs rt; its output goes to `log` (stderr on the command line, the tool's result in MCP). */
function runRt(rt: string, args: string[], log: (line: string) => void): Promise<void> {
  return new Promise((done, failed) => {
    const child = spawn(rt, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let tail = '';
    const take = (chunk: Uint8Array) => {
      const text = new TextDecoder().decode(chunk);
      tail = (tail + text).slice(-4000);
      for (const line of text.split('\n')) if (line.trim()) log(line.trimEnd());
    };
    child.stdout?.on('data', take);
    child.stderr?.on('data', take);
    child.on('error', (err: Error) => failed(new Error(`could not start ${rt}: ${err.message}`)));
    child.on('exit', (code: number | null) => (code === 0 ? done() : failed(new Error(`rt exited with ${code}: ${tail.trim().split('\n').slice(-3).join(' / ')}`))));
  });
}

/** What an image is rendered with besides the picture (E8). */
interface Extras {
  /** The picture is an EXR, written from the linear image `rt` hands over. */
  exr?: { ev: number; alpha: boolean; image: ProjectState['image'] };
  /** The pass files beside the image. */
  passes?: { request: PassRequest; project: ProjectState; camera?: string; dpi: number; ev: number; tonemap: number };
}

/**
 * C3: `rt` renders the image and the file ends with its colour space said inside it: rt's own sRGB file with the profile
 * added, or its 16-bit picture (a TIFF in `work`) converted to another space. A DNG is rt's file as it is.
 * E8: an EXR is the linear image `rt` hands over, written by the application's encoder; the passes are written beside the
 * image, from the planes `rt` hands over.
 */
async function renderTo(rt: string, scene: string, req: RenderRequest, space: ColourSpace, work: string, say: (line: string) => void, extras: Extras = {}): Promise<SampleReport | null> {
  // Y15: what `rt` says of the samples it reached is read as it goes by.
  const seen = sampleReader();
  const log = (line: string) => {
    seen.line(line);
    say(line);
  };
  const inputs = extras.exr || extras.passes ? join(work, 'engine-out') : undefined;
  const asked: RenderRequest = inputs ? { ...req, aiInputs: inputs } : req;
  if (extras.exr) {
    const picture = join(work, 'picture.png');
    await runRt(rt, rtArguments(scene, { ...asked, output: picture, finish: undefined }), log);
    writeFileSync(req.output, exrOfLinear(readFileSync(`${inputs}.rpl`), { ...extras.exr, space }));
    rmSync(picture, { force: true });
    log(`${req.output}: OpenEXR, linear light, ${space === 'SRGB' ? 'sRGB (Rec. 709) primaries' : iccProfile(space).name}`);
  } else {
    const format = rtFormatOf(req.output);
    const bits = rtIntermediateBits(format, space);
    if (format === 'DNG' || bits === null) {
      await runRt(rt, rtArguments(scene, asked), log);
      if (format !== 'DNG') writeFileSync(req.output, await tagRtFile(readFileSync(req.output), format));
      else if (space !== 'SRGB') log(`${req.output}: a DNG carries its own colour matrix; the colour space is chosen when developing it`);
    } else {
      const picture = join(work, 'picture.tif');
      await runRt(rt, rtArguments(scene, { ...asked, output: picture, bits }), log);
      writeFileSync(req.output, await convertRtTiff(readFileSync(picture), format, space));
      rmSync(picture, { force: true });
      log(`${req.output}: ${iccProfile(space).name}`);
    }
  }
  if (extras.passes) {
    const p = extras.passes;
    const files = await passFilesOf(readFileSync(`${inputs}.rpp`), p.request, p.project, { imageName: basename(req.output), dpi: p.dpi, exposureEv: p.ev, tonemap: p.tonemap, ...(p.camera ? { camera: p.camera } : {}) });
    for (const f of files) {
      writeFileSync(join(dirname(resolve(req.output)), f.name), f.bytes);
      log(f.name);
    }
  }
  if (inputs) for (const ext of ['rpl', 'rpp']) rmSync(`${inputs}.${ext}`, { force: true });
  return seen.report();
}

// ------------------------------------------------------------------ the work

/** Y14: the files in a model's folder that it may name (not models themselves), by name; none when there are none. */
const COMPANION_EXTENSIONS = new Set(['mtl', 'bin', 'png', 'jpg', 'jpeg', 'tga', 'bmp', 'gif', 'webp', 'tif', 'tiff', 'ktx2', 'dds']);
async function companionsOf(model: string): Promise<Map<string, Blob> | undefined> {
  const dir = dirname(resolve(model));
  const found = new Map<string, Blob>();
  for (const f of readdirSync(dir)) {
    if (!COMPANION_EXTENSIONS.has(f.split('.').pop()?.toLowerCase() ?? '')) continue;
    if (found.size >= 256 || !statSync(join(dir, f)).isFile()) continue;
    found.set(f, await (fs as unknown as { openAsBlob(path: string): Promise<Blob> }).openAsBlob(join(dir, f))); // read only if the importer asks for it
  }
  return found.size > 0 ? found : undefined;
}

const stem = (path: string) => basename(path).replace(/(\.repack)?(\.json)?$/i, '');

async function open(path: string, log: (line: string) => void) {
  const { state, warnings } = await openProject(readFileSync(path), basename(path));
  for (const w of warnings) log(`${basename(path)}: ${w}`);
  return state;
}

interface RenderJob extends SceneRequest, Omit<RenderRequest, 'output'> {
  projects: string[];
  output: string;
  cameraSelection?: string;
  variantSelection?: string;
  /** C3: the colour space (default: the project's). */
  space?: ColourSpace;
  rt?: string;
  /** E8: pass files beside each image. */
  pass?: PassRequest;
  /** Y15: told what each image reached. */
  report?: (r: ImageReport) => void;
  /** E8: the batch the render window's queue makes (`--studio`, `--animation`, `--name`): `-o` is a folder. */
  batch?: Pick<BatchRequest, 'studio' | 'animation' | 'frames' | 'fps' | 'name' | 'firstNumber'>;
}

/** The engine scene of an image and what its files are made from (E8: with the passes and the linear image it asks for). */
function sceneOf(state: ProjectState, req: SceneRequest, extras: { passes?: PassRequest; exr: boolean }): { bytes: Uint8Array; ev: number; tonemap: number; noise: number | null; cap: number } {
  // An EXR is written from `rt`'s linear image, which it hands over together with the planes of the passes: ask for at least one.
  const keys = extras.passes ? enginePassKeys(extras.passes, state) : extras.exr ? (['albedo'] as const) : [];
  const { scene } = projectSceneOf(state, { ...req, passes: keys });
  // Y15: the noise target the scene carries, in percent (null: the samples or the time end the render), and its sample cap.
  const noise = (scene.render.adaptive ?? 0) !== 0 && (scene.render.noiseThreshold ?? 0) > 0 ? Math.round((scene.render.noiseThreshold ?? 0) * 1000) / 10 : null;
  return { bytes: writeRsb(scene), ev: scene.render.exposureEv, tonemap: scene.render.tonemap, noise, cap: scene.render.maxSamples };
}

/** Y15: what a render of one image reached, for `--json` and the line on stderr. */
export interface ImageReport {
  output: string;
  /** The noise target in percent (null: not finished by noise), the samples allowed, and what `rt` said it reached. */
  noise: number | null;
  cap: number;
  samples: SampleReport | null;
  /** Whether every block ended under the target (null: not finished by noise). */
  targetMet?: boolean | null;
}

/** Y15: hands the report to the job, and says it on stderr when the image was finished by noise (otherwise `rt`'s own line says it). */
function tell(job: { report?: (r: ImageReport) => void }, log: (line: string) => void, found: ImageReport): void {
  const r = { ...found, targetMet: targetMet(found.samples, found.noise) };
  job.report?.(r);
  if (r.noise !== null) log(`${r.output}: finished by noise at ${r.noise} %: ${r.samples ? sampleSummary(r.samples, r.cap, r.noise) : 'the samples reached were not reported by rt'}`);
}

/** Renders the projects; returns the images written. */
async function render(job: RenderJob, log: (line: string) => void): Promise<string[]> {
  const rt = findRt(job.rt);
  const work = mkdtempSync(join(tmpdir(), 'repackshot-cli-'));
  const written: string[] = [];
  try {
    if (job.batch) return await renderBatch(job, rt, work, log);
    const several = job.projects.length > 1 || job.cameraSelection?.toLowerCase() === 'all' || job.variantSelection?.toLowerCase() === 'all';
    if (several) mkdirSync(job.output, { recursive: true });
    for (const path of job.projects) {
      const saved = await open(path, log);
      const cams = resolveCameras(saved, job.cameraSelection);
      const looks = resolveVariants(saved, job.variantSelection);
      for (const { cam, look } of cams.flatMap((c) => looks.map((l) => ({ cam: c, look: l })))) {
        const state = look.state;
        const name = look.name === null ? cameraLabel(state, cam) : `${cameraLabel(state, cam)} ${look.name}`;
        const output = several ? freeOutput(cameraOutput(join(job.output, `${stem(path)}.png`), name), written) : job.output;
        if (!several) mkdirSync(dirname(resolve(output)), { recursive: true });
        const scene = join(work, `${written.length}.rsb`);
        // Size, samples and time go into the scene (the camera's frame follows the size); rt then just renders it.
        const exr = isExrPath(output);
        const pass = job.pass;
        const made = sceneOf(state, { camera: cam.id, width: job.width, height: job.height, samples: job.samples, seconds: job.seconds, transparent: job.transparent, noise: job.noise }, { passes: pass, exr });
        writeFileSync(scene, made.bytes);
        log(`${basename(path)} · ${name} → ${output}`);
        const space = job.space ?? state.render.colourSpace;
        const transparent = job.transparent ?? (state.render.transparent && state.render.format === 'PNG');
        const reached = await renderTo(rt, scene, { output, threads: job.threads, denoise: job.denoise, finish: finishArgument(state) }, space, work, log, {
          ...(exr ? { exr: { ev: made.ev, alpha: transparent, image: state.image } } : {}),
          ...(pass ? { passes: { request: pass, project: state, camera: cam.id, dpi: state.render.dpi, ev: made.ev, tonemap: made.tonemap } } : {}),
        });
        tell(job, log, { output, noise: made.noise, cap: made.cap, samples: reached });
        written.push(output);
      }
    }
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
  return written;
}

/**
 * E8: a batch as the render window's queue makes it: cameras x studios x variants, or the frames of the timeline, one image
 * each in the folder `-o`, named by the project's name template. The scene of each is the application's: its job's studio
 * and variant on, the pose of the frame's instant (core/animation.ts `evaluate`).
 */
async function renderBatch(job: RenderJob, rt: string, work: string, log: (line: string) => void): Promise<string[]> {
  const b = job.batch!;
  const written: string[] = [];
  mkdirSync(job.output, { recursive: true });
  for (const path of job.projects) {
    const saved = await open(path, log);
    const request: BatchRequest = {
      camera: job.cameraSelection,
      studio: b.studio,
      variant: job.variantSelection,
      animation: b.animation,
      frames: b.frames,
      fps: b.fps,
      name: b.name,
      firstNumber: b.firstNumber,
      width: job.width,
      height: job.height,
      samples: job.samples,
      seconds: job.seconds,
      transparent: job.transparent,
    };
    const plan = planBatch(saved, request);
    for (const note of plan.notes) log(`${basename(path)}: ${note}`);
    if (b.animation && job.pass) log(`${basename(path)}: passes are for images: an animation writes none (as the render window)`);
    log(`${basename(path)}: ${plan.images.length} image${plan.images.length === 1 ? '' : 's'}`);
    for (const [k, img] of plan.images.entries()) {
      const s = img.job.settings;
      const output = freeOutput(join(job.output, img.name), written);
      const exr = isExrPath(output);
      const pass = img.frame === null ? job.pass : undefined;
      const made = sceneOf(img.project, { ...(img.camera ? { camera: img.camera } : {}), width: s.width, height: s.height, samples: s.maxSamples, seconds: s.maxSeconds, transparent: s.transparent, ...(img.time !== undefined ? { time: img.time } : {}), advanced: s.advanced, noise: job.noise, finishSettings: s }, { passes: pass, exr });
      const scene = join(work, `${written.length}.rsb`);
      writeFileSync(scene, made.bytes);
      log(`${k + 1}/${plan.images.length} ${output}`);
      const space = job.space ?? s.colourSpace;
      // A 16-bit PNG or TIFF in sRGB is rt's own (a colour space of another kind converts from its 16-bit picture).
      const bits = !exr && space === 'SRGB' && s.bitDepth === 16 && (s.format === 'PNG' || s.format === 'TIFF') ? (16 as const) : undefined;
      const reached = await renderTo(rt, scene, { output, threads: job.threads, denoise: job.denoise, finish: finishArgument(img.project), ...(bits ? { bits } : {}) }, space, work, log, {
        ...(exr ? { exr: { ev: made.ev, alpha: s.transparent, image: img.project.image } } : {}),
        ...(pass ? { passes: { request: pass, project: img.project, ...(img.camera ? { camera: img.camera } : {}), dpi: s.dpi, ev: made.ev, tonemap: made.tonemap } } : {}),
      });
      tell(job, log, { output, noise: made.noise, cap: made.cap, samples: reached });
      written.push(output);
      if (pass) for (const n of passNamesOf(pass, img.project, basename(output))) written.push(join(job.output, n));
    }
  }
  return written;
}

// ------------------------------------------------------------------ MCP tools

const num = (v: unknown, name: string): number | undefined => {
  if (v === undefined || v === null) return undefined;
  if (typeof v !== 'number' || !Number.isFinite(v)) throw new Error(`${name} must be a number`);
  return v;
};
const str = (v: unknown, name: string): string => {
  if (typeof v !== 'string' || v === '') throw new Error(`${name} must be a path`);
  return v;
};
/** Images small enough to hand back to the assistant inline, besides the file. */
const INLINE_IMAGE_BYTES = 4 * 1024 * 1024;

function tools(rtPath?: string): Tool[] {
  const sizeProps = {
    width: { type: 'integer' as const, description: 'Image width in pixels (default: the project render settings)' },
    height: { type: 'integer' as const, description: 'Image height in pixels' },
    samples: { type: 'integer' as const, description: 'Samples per pixel (default: the project render settings)' },
    max_seconds: { type: 'number' as const, description: 'Stop after this many seconds' },
  };
  return [
    {
      name: 'project_info',
      title: 'Project info',
      description: 'Cameras, product variants, parts, materials and render settings of a Repackshot project (.repack).',
      inputSchema: objectSchema({ project: { type: 'string', description: 'Path of the .repack file' } }, ['project']),
      async call(a) {
        const info = projectInfo(await open(str(a.project, 'project'), () => undefined));
        return { content: [{ type: 'text', text: JSON.stringify(info, null, 2) }], structuredContent: info as unknown as Record<string, unknown> };
      },
    },
    {
      name: 'render_project',
      title: 'Render project',
      description: 'Renders a Repackshot project with its path tracer to an image file (PNG; TIFF or DNG by extension). camera "all" renders every camera, and variant "all" every variant of the product, into the output folder.',
      inputSchema: objectSchema(
        {
          project: { type: 'string', description: 'Path of the .repack file' },
          output: { type: 'string', description: 'Image file to write (a folder when camera or variant is "all")' },
          camera: { type: 'string', description: 'Camera name or id, or "all" (default: the active camera)' },
          variant: { type: 'string', description: 'Variant of the product by name or id, or "all" (default: the look the project was saved with)' },
          ...sizeProps,
          denoise: { type: 'boolean', description: 'Denoise the image' },
          transparent: { type: 'boolean', description: 'Transparent background (PNG)' },
          noise: { type: 'number', description: 'Finish by noise: sample adaptively until every part of the image is under this relative error, in percent (0.5 to 5; 1 is usual), at most samples and max_seconds. The result says the samples reached' },
          colour_space: { type: 'string', enum: Object.keys(SPACE_NAMES), description: 'Colour space of the image, with its ICC profile in the file (default: the project render settings)' },
        },
        ['project', 'output'],
      ),
      async call(a) {
        const lines: string[] = [];
        const images: ImageReport[] = [];
        const files = await render(
          {
            report: (r) => images.push(r),
            noise: num(a.noise, 'noise'),
            projects: [str(a.project, 'project')],
            output: str(a.output, 'output'),
            cameraSelection: typeof a.camera === 'string' ? a.camera : undefined,
            variantSelection: typeof a.variant === 'string' ? a.variant : undefined,
            width: num(a.width, 'width'),
            height: num(a.height, 'height'),
            samples: num(a.samples, 'samples'),
            seconds: num(a.max_seconds, 'max_seconds'),
            denoise: a.denoise === true,
            transparent: a.transparent === true ? true : undefined,
            space: typeof a.colour_space === 'string' ? parseSpace(a.colour_space) : undefined,
            rt: rtPath,
          },
          (l) => lines.push(l),
        );
        const content: ToolContent[] = [{ type: 'text', text: `Wrote ${files.join(', ')}\n\n${lines.slice(-12).join('\n')}` }];
        for (const f of files) {
          if (!/\.png$/i.test(f) || statSync(f).size > INLINE_IMAGE_BYTES) continue;
          content.push({ type: 'image', data: btoa(Array.from(readFileSync(f), (b) => String.fromCharCode(b)).join('')), mimeType: 'image/png' });
        }
        return { content, structuredContent: { files, images } };
      },
    },
    {
      name: 'export_scene',
      title: 'Export scene',
      description: 'Writes the engine scene (.rsb) of a project camera, as Export scene does, for render_scene or rt.',
      inputSchema: objectSchema(
        {
          project: { type: 'string', description: 'Path of the .repack file' },
          output: { type: 'string', description: 'The .rsb file to write' },
          camera: { type: 'string', description: 'Camera name or id (default: the active camera)' },
          variant: { type: 'string', description: 'Variant of the product by name or id (default: the look the project was saved with)' },
          ...sizeProps,
        },
        ['project', 'output'],
      ),
      async call(a) {
        const state = resolveLook(await open(str(a.project, 'project'), () => undefined), typeof a.variant === 'string' ? a.variant : undefined);
        const [cam] = resolveCameras(state, typeof a.camera === 'string' ? a.camera : undefined);
        const out = str(a.output, 'output');
        writeFileSync(out, sceneBytes(state, { camera: cam.id, width: num(a.width, 'width'), height: num(a.height, 'height'), samples: num(a.samples, 'samples'), seconds: num(a.max_seconds, 'max_seconds') }));
        return { content: [{ type: 'text', text: `Wrote ${out} (camera ${cameraLabel(state, cam)})` }], structuredContent: { file: out } };
      },
    },
    {
      name: 'render_scene',
      title: 'Render scene',
      description: 'Renders an engine scene (.rsb, from export_scene or Repackshot Export scene) to an image file.',
      inputSchema: objectSchema(
        {
          scene: { type: 'string', description: 'Path of the .rsb file' },
          output: { type: 'string', description: 'Image file to write' },
          ...sizeProps,
          denoise: { type: 'boolean', description: 'Denoise the image' },
        },
        ['scene', 'output'],
      ),
      async call(a) {
        const lines: string[] = [];
        const width = num(a.width, 'width');
        const height = num(a.height, 'height');
        const out = str(a.output, 'output');
        // An engine scene has no colour space of its own: sRGB, with its profile.
        await renderTo(findRt(rtPath), str(a.scene, 'scene'), { output: out, samples: num(a.samples, 'samples'), seconds: num(a.max_seconds, 'max_seconds'), width, height, denoise: a.denoise === true }, 'SRGB', dirname(resolve(out)), (l) => lines.push(l));
        return { content: [{ type: 'text', text: `Wrote ${out}\n\n${lines.slice(-6).join('\n')}` }], structuredContent: { file: out } };
      },
    },
  ];
}

async function serveMcp(rtPath?: string, noUpdateCheck = false): Promise<void> {
  // Y17: a newer Repackshot is told to the assistant inside the protocol (the instructions, and a log notification once the
  // client is ready) and on stderr; never as a loose line on stdout, which is the protocol's.
  const deps = realDeps((timeoutMs) => fetchLatestRelease({ timeoutMs }));
  const on = !optedOut(process.env, noUpdateCheck);
  let notice: string | null = on ? knownNotice(VERSION, deps) : null;
  let initialized = false;
  let told: string | null = null;
  const server = createMcpServer({ name: 'repackshot', version: VERSION }, tools(rtPath), { notice: () => notice });
  const tell = () => {
    if (initialized && notice && notice !== told) {
      told = notice;
      process.stdout.write(`${logNotification(notice)}\n`);
    }
  };
  server.whenReady(() => {
    initialized = true;
    tell();
  });
  if (on) {
    if (notice) process.stderr.write(`${notice}\n`);
    void checkForUpdate(VERSION, deps).then((fresh) => {
      if (!fresh || fresh === notice) return;
      notice = fresh;
      process.stderr.write(`${fresh}\n`);
      tell();
    });
  }
  const lines = createInterface({ input: process.stdin });
  // One message at a time, in order (rendering is long: a client waits for its answer).
  let chain = Promise.resolve();
  lines.on('line', (line: string) => {
    chain = chain.then(async () => {
      const reply = await server.handle(line);
      if (reply) process.stdout.write(`${reply}\n`);
    });
  });
  await new Promise<void>((done) => lines.on('close', () => void chain.then(done)));
}

// ------------------------------------------------------------------ main

async function main(argv: string[]): Promise<number> {
  // Y17: a stale copy hands over to the newer install the desktop app points at (same arguments and stdio, its exit code).
  const target = forwardTarget(VERSION, fileURLToPath(import.meta.url), realDeps((timeoutMs) => fetchLatestRelease({ timeoutMs })), argv.includes(NO_FORWARD_FLAG));
  if (target) {
    process.stderr.write(`${announce(VERSION, target, process.env)}\n`);
    return runForward(target, argv, process.env, process.execPath);
  }
  const [command, ...rest] = argv;
  if (!command || command === '--help' || command === '-h' || command === 'help') {
    process.stdout.write(USAGE);
    return command ? 0 : 2;
  }
  if (command === '--version' || command === '-V') {
    process.stdout.write(`${VERSION}\n`);
    return 0;
  }
  const o = parse(rest);
  const log = (line: string) => process.stderr.write(`${line}\n`);
  // Y17: the update notice runs beside the command (never in its way) and is said last, on stderr. `mcp` does it inside its protocol.
  const check = command === 'mcp' || optedOut(process.env, o.noUpdateCheck) ? null : checkForUpdate(VERSION, realDeps((timeoutMs) => fetchLatestRelease({ timeoutMs })));
  try {
    return await run(command, o, log);
  } finally {
    // The check has its own short time limit; a command that was quicker waits for it no longer than that.
    const line = check ? await check : null;
    if (line) log(line);
  }
}

async function run(command: string, o: Options, log: (line: string) => void): Promise<number> {
  switch (command) {
    case 'info': {
      if (o.files.length !== 1) throw new UsageError('info takes one project');
      const info = projectInfo(await open(o.files[0], log));
      if (o.json) process.stdout.write(`${JSON.stringify(info, null, 2)}\n`);
      else {
        const r = info.render;
        process.stdout.write(
          `${info.name || stem(o.files[0])}: ${info.parts} parts, ${info.materials.length} materials\n` +
            `render: ${r.width}×${r.height}, ${r.maxSamples} samples, ${r.maxSeconds} s, ${r.format}${r.transparent ? ', transparent' : ''}\n` +
            `cameras:\n${info.cameras.map((c) => `  ${c.active ? '*' : ' '} ${c.name}  (${c.id}, ${c.focalMm} mm)`).join('\n')}\n` +
            (info.variants.length > 0 ? `variants:\n${info.variants.map((v) => `  ${v.shown ? '*' : ' '} ${v.name}  (${v.id})`).join('\n')}\n` : ''),
        );
      }
      return 0;
    }
    case 'scene': {
      if (o.files.length !== 1 || !o.output) throw new UsageError('scene takes one project and -o <scene.rsb>');
      const state = resolveLook(await open(o.files[0], log), o.variant);
      const [cam] = resolveCameras(state, o.camera);
      writeFileSync(o.output, sceneBytes(state, { camera: cam.id, ...o.size, samples: o.samples, seconds: o.seconds, ...(o.noise !== undefined ? { noise: o.noise } : {}), ...(o.transparent ? { transparent: true } : {}) }));
      log(`wrote ${o.output} (camera ${cameraLabel(state, cam)})`);
      return 0;
    }
    case 'render': {
      if (o.files.length === 0 || !o.output) throw new UsageError('render takes one or more projects and -o <image|folder>');
      const batch = o.studio !== undefined || o.animation || o.name !== undefined || o.firstNumber !== undefined;
      if ((o.frames || o.fps !== undefined) && !o.animation) throw new UsageError('--frames and --fps are for --animation');
      if (o.passFormat && o.passesText === undefined) throw new UsageError('--pass-format goes with --passes');
      const pass = o.passesText !== undefined ? parsePassList(o.passesText, o.passFormat ?? 'EXR') : undefined;
      if (o.noise !== undefined && noiseTarget(o.noise).clamped) log(`--noise ${o.noise}: the application's Finish by Noise takes ${noiseTarget(o.noise).percent} % at most/least here (0.5 to 5 %), so ${noiseTarget(o.noise).percent} % is used`);
      const images: ImageReport[] = [];
      await render({ projects: o.files, output: o.output, cameraSelection: o.camera, variantSelection: o.variant, ...o.size, samples: o.samples, seconds: o.seconds, ...(o.noise !== undefined ? { noise: o.noise } : {}), report: (r) => images.push(r), threads: o.threads, denoise: o.denoise, ...(o.transparent ? { transparent: true } : {}), space: o.space, rt: o.rt, ...(pass ? { pass } : {}), ...(batch ? { batch: { studio: o.studio, animation: o.animation, frames: o.frames, fps: o.fps, name: o.name, firstNumber: o.firstNumber } } : {}) }, log);
      // Y15: what each image reached, for a script (stdout is only this, so it can be parsed).
      if (o.json) process.stdout.write(`${JSON.stringify({ images }, null, 2)}\n`);
      return 0;
    }
    case 'import': {
      if (o.files.length !== 1) throw new UsageError('import takes one model file');
      const model = o.files[0];
      const stemName = basename(model).replace(/\.[^.]+$/, '');
      const output = o.output ?? join(dirname(resolve(model)), `${stemName}.repack.json`);
      // The files beside the model that it may name (an OBJ's .mtl and textures, a glTF's .bin): read from its folder.
      const companions = await companionsOf(model);
      const template = o.template ? await open(o.template, log) : undefined;
      const done = await importModel({ name: basename(model), bytes: readFileSync(model), ...(o.units ? { units: o.units } : {}), ...(template ? { template } : {}), ...(companions ? { companions } : {}) });
      for (const m of done.messages) log(`${basename(model)}: ${m}`);
      mkdirSync(dirname(resolve(output)), { recursive: true });
      writeFileSync(output, new Uint8Array(await serializeProject(done.state).arrayBuffer()));
      log(`wrote ${output} (${done.parts.length} part${done.parts.length === 1 ? '' : 's'})`);
      if (o.json) process.stdout.write(`${JSON.stringify({ project: output, format: done.format, units: done.units, parts: done.parts, messages: done.messages }, null, 2)}
`);
      else for (const p of done.parts) process.stdout.write(`${p.name}  ${p.triangles} triangles  [${p.bounds.min.join(', ')}] to [${p.bounds.max.join(', ')}] mm
`);
      return 0;
    }
    case 'quads': {
      if (o.files.length !== 1) throw new UsageError('quads takes one project');
      if (o.camera?.toLowerCase() === 'all') throw new UsageError('quads is for one camera: name it (or leave the project\'s active one)');
      const state = resolveLook(await open(o.files[0], log), o.variant);
      const [cam] = resolveCameras(state, o.camera);
      const r = state.render;
      const width = o.size?.width ?? r.width;
      const height = o.size?.height ?? r.height;
      // The scene of the render's own camera: its size, lens shift and crop are the render's (the engine's RSB camera).
      const made = projectSceneOf(state, { camera: cam.id, width, height, passes: o.visibility ? ['partId'] : [] });
      let plane: Uint32Array | undefined;
      if (o.visibility) {
        const rt = findRt(o.rt);
        const work = mkdtempSync(join(tmpdir(), 'repackshot-cli-'));
        try {
          writeFileSync(join(work, 'q.rsb'), writeRsb(made.scene));
          await runRt(rt, rtArguments(join(work, 'q.rsb'), { output: join(work, 'q.png'), samples: 1, aiInputs: join(work, 'q') }), () => undefined);
          const rpp = readFileSync(join(work, 'q.rpp'));
          const passes = parsePasses(rpp.buffer.slice(rpp.byteOffset, rpp.byteOffset + rpp.byteLength) as ArrayBuffer).passes;
          plane = passes.partId as Uint32Array | undefined;
          if (!plane) throw new Error('the engine returned no partId pass');
        } finally {
          rmSync(work, { recursive: true, force: true });
        }
      }
      const done = quadsOf(made, state.scene.nodes, made.scene.render.width, made.scene.render.height, { screenParts: o.screenParts, only: o.onlyParts, flatRatio: o.flatRatio }, plane);
      const camera = made.scene.camera;
      const notes: string[] = [];
      if (!done.cam.exactLines) notes.push(done.cam.kind === 'perspective' ? 'the camera has a traced lens: its distortion is not applied, so straight edges are approximate' : `the ${done.cam.kind} projection bends straight lines: corners are exact, edges between them are not straight`);
      if (!done.cam.homographic) notes.push('no homography for this projection');
      for (const name of o.screenParts ?? []) if (!done.parts.some((p) => p.name.toLowerCase() === name.toLowerCase())) notes.push(`--screen-parts: no part named "${name}"`);
      for (const name of o.onlyParts ?? []) if (!done.parts.some((p) => p.name.toLowerCase() === name.toLowerCase())) notes.push(`--parts: no part named "${name}"`);
      const out = {
        project: state.meta.name || stem(o.files[0]),
        camera: { id: cam.id, name: cameraLabel(state, cam) },
        image: { width: made.scene.render.width, height: made.scene.render.height },
        projection: done.cam.kind,
        coordinates: 'pixels, origin at the top-left corner of the image, pixel i spanning i to i+1',
        corners: 'top-left, top-right, bottom-right, bottom-left of the face as a picture (its up is the model +Z; the camera up for a face lying flat)',
        lensShiftMm: camera.lens ? [camera.lens.shiftXMm, camera.lens.shiftYMm] : [0, 0],
        ...(notes.length > 0 ? { notes } : {}),
        parts: done.parts,
      };
      const text = `${JSON.stringify(out, null, 2)}\n`;
      if (o.output) {
        mkdirSync(dirname(resolve(o.output)), { recursive: true });
        writeFileSync(o.output, text);
        log(`wrote ${o.output} (${done.parts.length} part${done.parts.length === 1 ? '' : 's'}, ${done.parts.filter((p) => p.planar?.quad).length} with a face quad)`);
      } else process.stdout.write(text);
      for (const n of notes) log(`${basename(o.files[0])}: ${n}`);
      return 0;
    }
    case 'mcp':
      await serveMcp(o.rt, o.noUpdateCheck);
      return 0;
    default:
      throw new UsageError(`unknown command ${command}`);
  }
}

main(process.argv.slice(2)).then(
  (code) => {
    process.exitCode = code;
  },
  (err: unknown) => {
    process.stderr.write(`repackshot-cli: ${err instanceof Error ? err.message : String(err)}\n`);
    if (err instanceof UsageError) process.stderr.write('Run repackshot-cli --help for the usage.\n');
    process.exitCode = err instanceof UsageError ? 2 : 1;
  },
);
