// `repackshot-cli`: renders without a window (phase P8). It opens .repack projects, writes the engine's scene of a
// camera (as Export scene does) and runs `rt`, the engine's command line renderer, on it; or serves the same as MCP
// tools on stdio. Built for Node 22 by `npm run cli:build` into dist-cli/repackshot-cli.mjs (vite.cli.config.ts).

import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, delimiter, dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import type { ColourSpace } from '../core/colour-space';
import { VERSION } from '../core/version';
import { iccProfile } from '../io/icc';
import { convertRtTiff, rtFormatOf, rtIntermediateBits, tagRtFile } from '../io/rt-output';
import { createMcpServer, objectSchema, type Tool, type ToolContent } from './mcp';
import { cameraLabel, cameraOutput, finishArgument, freeOutput, openProject, parseSize, parseSpace, projectInfo, resolveCameras, resolveLook, resolveVariants, rtArguments, sceneBytes, SPACE_NAMES, type RenderRequest, type SceneRequest } from './project-job';

const USAGE = `repackshot-cli ${VERSION}: Repackshot renders without a window

USAGE:
    repackshot-cli render <project.repack>... -o <image|folder> [options]
    repackshot-cli scene <project.repack> -o <scene.rsb> [options]
    repackshot-cli info <project.repack> [--json]
    repackshot-cli mcp
    repackshot-cli --help | --version

COMMANDS:
    render   renders a project with its own settings (camera, size, samples) to an image; PNG, or TIFF or DNG by the
             output's extension. Several projects, --camera all or --variant all write one image each: into the
             folder -o names, as <project>-<camera>.png (<project>-<camera>-<variant>.png with --variant)
    scene    writes the engine's scene (.rsb) of a camera, as Export scene does, for rt
    info     the project's cameras, variants, parts, materials and render settings
    mcp      a Model Context Protocol server on stdio, with the tools project_info, render_project, export_scene and
             render_scene, for an assistant (Claude Desktop, Claude Code...) to render with

OPTIONS:
    -o, --output <path>     the image, scene or folder to write
    --camera <name|id|all>  the camera to render (default: the project's active camera)
    --variant <name|id|all> the variant of the product to render (default: the look the project was saved with)
    --size <WxH>            image size in pixels (default: the project's)
    --samples <N>           samples per pixel (default: the project's)
    --max-seconds <S>       stop after S seconds (default: the project's)
    --threads <N>           render threads (default: every core)
    --denoise               denoise the image
    --transparent           transparent background (PNG)
    --colour-space <name>   srgb, display-p3, adobe-rgb or linear (16 bits); default: the project's. The image carries
                            its profile; a DNG carries its own colour matrix and takes no other space
    --rt <path>             the rt to run (default: REPACKSHOT_RT, then the one installed with Repackshot, then PATH)
    --json                  info as JSON

The images a project uses: PNG textures and backplates are decoded; a JPEG texture renders without its picture
(the command line has no JPEG decoder yet) and the command says so.
`;

class UsageError extends Error {}

interface Options {
  output?: string;
  camera?: string;
  variant?: string;
  size?: { width: number; height: number };
  samples?: number;
  seconds?: number;
  threads?: number;
  denoise: boolean;
  transparent: boolean;
  space?: ColourSpace;
  json: boolean;
  rt?: string;
  files: string[];
}

function parse(argv: string[]): Options {
  const o: Options = { denoise: false, transparent: false, json: false, files: [] };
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

/**
 * C3: `rt` renders the image and the file ends with its colour space said inside it: rt's own sRGB file with the profile
 * added, or its 16-bit picture (a TIFF in `work`) converted to another space. A DNG is rt's file as it is.
 */
async function renderTo(rt: string, scene: string, req: RenderRequest, space: ColourSpace, work: string, log: (line: string) => void): Promise<void> {
  const format = rtFormatOf(req.output);
  const bits = rtIntermediateBits(format, space);
  if (format === 'DNG' || bits === null) {
    await runRt(rt, rtArguments(scene, req), log);
    if (format !== 'DNG') writeFileSync(req.output, await tagRtFile(readFileSync(req.output), format));
    else if (space !== 'SRGB') log(`${req.output}: a DNG carries its own colour matrix; the colour space is chosen when developing it`);
    return;
  }
  const picture = join(work, 'picture.tif');
  await runRt(rt, rtArguments(scene, { ...req, output: picture, bits }), log);
  writeFileSync(req.output, await convertRtTiff(readFileSync(picture), format, space));
  rmSync(picture, { force: true });
  log(`${req.output}: ${iccProfile(space).name}`);
}

// ------------------------------------------------------------------ the work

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
}

/** Renders the projects; returns the images written. */
async function render(job: RenderJob, log: (line: string) => void): Promise<string[]> {
  const rt = findRt(job.rt);
  const work = mkdtempSync(join(tmpdir(), 'repackshot-cli-'));
  const written: string[] = [];
  try {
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
        writeFileSync(scene, sceneBytes(state, { camera: cam.id, width: job.width, height: job.height, samples: job.samples, seconds: job.seconds, transparent: job.transparent }));
        log(`${basename(path)} · ${name} → ${output}`);
        await renderTo(rt, scene, { output, threads: job.threads, denoise: job.denoise, finish: finishArgument(state) }, job.space ?? state.render.colourSpace, work, log);
        written.push(output);
      }
    }
  } finally {
    rmSync(work, { recursive: true, force: true });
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
          colour_space: { type: 'string', enum: Object.keys(SPACE_NAMES), description: 'Colour space of the image, with its ICC profile in the file (default: the project render settings)' },
        },
        ['project', 'output'],
      ),
      async call(a) {
        const lines: string[] = [];
        const files = await render(
          {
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
        return { content, structuredContent: { files } };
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

async function serveMcp(rtPath?: string): Promise<void> {
  const server = createMcpServer({ name: 'repackshot', version: VERSION }, tools(rtPath));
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
      writeFileSync(o.output, sceneBytes(state, { camera: cam.id, ...o.size, samples: o.samples, seconds: o.seconds, ...(o.transparent ? { transparent: true } : {}) }));
      log(`wrote ${o.output} (camera ${cameraLabel(state, cam)})`);
      return 0;
    }
    case 'render': {
      if (o.files.length === 0 || !o.output) throw new UsageError('render takes one or more projects and -o <image|folder>');
      await render({ projects: o.files, output: o.output, cameraSelection: o.camera, variantSelection: o.variant, ...o.size, samples: o.samples, seconds: o.seconds, threads: o.threads, denoise: o.denoise, ...(o.transparent ? { transparent: true } : {}), space: o.space, rt: o.rt }, log);
      return 0;
    }
    case 'mcp':
      await serveMcp(o.rt);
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
