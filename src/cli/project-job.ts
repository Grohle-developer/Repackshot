// The command line's work on a project (phase P8), with no window and no browser: open a .repack file, say what is
// in it, and write the engine's scene (RSB) of a camera exactly as Export scene writes it, for `rt` to render.
// Node only through what Node and browsers share (Blob, TextDecoder, DecompressionStream): the file system and the
// processes are the caller's (src/cli/main.ts), so this module runs in the tests as it is.
//
// Images: the textures and backplates of the project are decoded with the own PNG reader (alpha kept); JPEG has no
// decoder outside the browser yet, so a JPEG texture renders without its image and the result says so.

import { evaluate } from '../core/animation';
import { adaptiveOf, noiseFraction, type AdvancedSettings, type RenderSettings } from '../core/render';
import type { PassKey } from '../core/passes';
import { activeCamera, type CameraId, type CameraState } from '../core/camera';
import type { ColourSpace } from '../core/colour-space';
import { finishOf } from '../core/image-finish';
import { allParts } from '../core/scene';
import type { ProjectState } from '../core/store';
import { applyVariant, showsVariant, type ProductVariant } from '../core/variants';
import { ImageFileError, type PixelDecoder } from '../io/hdri';
import { decodePngRgba } from '../io/png-rgb';
import { readProjectFile, type ProjectWarning } from '../io/project';
import { projectScene, writeRsb, type ProjectScene } from '../io/rsb';
import { decodeTexturePixels } from '../io/texture-pixels';
import { textureImages } from '../core/textures';
import { getImage } from '../core/images';

/** The largest image decoded (as the browser's reader allows). */
const MAX_PIXELS = 16384 * 16384;

/** The command line's image decoder: PNG with its alpha; JPEG and WebP are refused (no decoder without a browser yet). */
export const nodeDecoder: PixelDecoder = async (bytes, format) => {
  if (format !== 'PNG') throw new ImageFileError('UNSUPPORTED', `${format} images are not decoded by the command line yet`);
  return decodePngRgba(bytes, MAX_PIXELS);
};

export interface OpenedProject {
  state: ProjectState;
  /** What the file lacked or what could not be read, in words. */
  warnings: string[];
}

/** A .repack file's bytes to a project ready to render (meshes registered, images decoded). Throws with the reason. */
export async function openProject(bytes: Uint8Array, name: string): Promise<OpenedProject> {
  const r = await readProjectFile(new Blob([bytes as Uint8Array<ArrayBuffer>]), nodeDecoder);
  if (!r.ok) throw new Error(`${name}: ${r.fault.code.toLowerCase().replace(/_/g, ' ')}: ${r.fault.detail}`);
  const warnings = r.warnings.map(warningText);
  await decodeTexturePixels(r.state, nodeDecoder);
  const undecoded = [...textureImages(r.state)].filter(([id]) => {
    const img = getImage(id);
    return img && !img.rgba8;
  });
  if (undecoded.length > 0) warnings.push(`${undecoded.length} texture image(s) render without their picture (${undecoded.map(([, ref]) => ref.name).join(', ')}): only PNG is decoded on the command line yet`);
  return { state: r.state, warnings };
}

function warningText(w: ProjectWarning): string {
  const count = 'count' in w ? ` (${(w as { count: number }).count})` : '';
  return `${w.code.toLowerCase().replace(/_/g, ' ')}${count}`;
}

/** The name a camera shows (the interface's default for one without a name is "Camera n"). */
export function cameraLabel(state: ProjectState, cam: CameraState): string {
  return cam.name || `Camera ${Object.keys(state.camera.cameras).indexOf(cam.id) + 1}`;
}

/**
 * The cameras a selection names: none for the active one, `all` for every camera, else a camera's name or id (case
 * aside). Throws with the cameras there are when none matches.
 */
export function resolveCameras(state: ProjectState, selection?: string): CameraState[] {
  const cams = Object.values(state.camera.cameras);
  if (!selection) return [activeCamera(state)];
  if (selection.toLowerCase() === 'all') return cams;
  const want = selection.toLowerCase();
  const hit = cams.find((c) => c.id.toLowerCase() === want) ?? cams.find((c) => cameraLabel(state, c).toLowerCase() === want);
  if (!hit) throw new Error(`no camera "${selection}"; the project has: ${cams.map((c) => cameraLabel(state, c)).join(', ')}`);
  return [hit];
}

/**
 * V1b: the looks a selection names: none for the product as the project was saved (one look, null), `all` for every
 * variant, else a variant's name or id (case aside). Each with the project in that look. Throws with the variants there
 * are when none matches.
 */
export function resolveVariants(state: ProjectState, selection?: string): { name: string | null; state: ProjectState }[] {
  if (!selection) return [{ name: null, state }];
  const list = state.variants.list;
  const dressed = (v: ProductVariant) => ({ name: v.name, state: applyVariant(state, v) });
  if (selection.toLowerCase() === 'all') {
    if (list.length === 0) throw new Error('the project has no variants');
    return list.map(dressed);
  }
  const want = selection.toLowerCase();
  const hit = list.find((v) => v.id.toLowerCase() === want) ?? list.find((v) => v.name.toLowerCase() === want);
  if (!hit) throw new Error(list.length === 0 ? `no variant "${selection}": the project has none` : `no variant "${selection}"; the project has: ${list.map((v) => v.name).join(', ')}`);
  return [dressed(hit)];
}

/** V1b: the one look a scene file is written for (`all` is several files, which only `render` writes). */
export function resolveLook(state: ProjectState, selection?: string): ProjectState {
  if (selection?.toLowerCase() === 'all') throw new Error('a scene is of one variant: name it (only render takes "all")');
  return resolveVariants(state, selection)[0].state;
}

/** `path`, or `name-2.ext`, `name-3.ext`… when one of `taken` is that file (two names may read the same once made safe). */
export function freeOutput(path: string, taken: readonly string[]): string {
  const used = new Set(taken.map((p) => p.toLowerCase()));
  if (!used.has(path.toLowerCase())) return path;
  const [, base, ext] = /^(.*?)(\.[A-Za-z0-9]+)?$/.exec(path)!;
  for (let i = 2; ; i++) {
    const next = `${base}-${i}${ext ?? ''}`;
    if (!used.has(next.toLowerCase())) return next;
  }
}

export interface ProjectInfo {
  name: string;
  /** V1b: the product's variants, and whether the project was saved showing each. */
  variants: { id: string; name: string; shown: boolean }[];
  cameras: { id: CameraId; name: string; active: boolean; focalMm: number }[];
  parts: number;
  materials: string[];
  render: { width: number; height: number; maxSamples: number; maxSeconds: number; format: string; colourSpace: ColourSpace; transparent: boolean };
}

/** What a project holds, for `info` and the MCP tool. */
export function projectInfo(state: ProjectState): ProjectInfo {
  const active = activeCamera(state);
  const r = state.render;
  return {
    name: state.meta.name,
    variants: state.variants.list.map((v) => ({ id: v.id, name: v.name, shown: showsVariant(state, v) })),
    cameras: Object.values(state.camera.cameras).map((c) => ({ id: c.id, name: cameraLabel(state, c), active: c.id === active.id, focalMm: c.focalMm })),
    parts: allParts(state).length,
    // A material without a name of its own shows its catalogue key (the interface shows that preset's label).
    materials: [...new Set(Object.values(state.materials).map((m) => m.name ?? m.origin ?? m.preset ?? m.id))].sort(),
    render: { width: r.width, height: r.height, maxSamples: r.maxSamples, maxSeconds: r.maxSeconds, format: r.format, colourSpace: r.colourSpace, transparent: r.transparent },
  };
}

export interface SceneRequest {
  camera?: CameraId;
  width?: number;
  height?: number;
  samples?: number;
  seconds?: number;
  transparent?: boolean;
  /** E8: the instant of a frame of an animation: the scene is the pose of that time (the camera track's camera unless one is named). */
  time?: number;
  /** E8: the engine's passes to write beside the image (`RNDR.passes`). */
  passes?: readonly PassKey[];
  /** E8: the job's advanced settings, as the application hands them to the engine (bounces, clamp, seed). */
  advanced?: Pick<AdvancedSettings, 'maxBounces' | 'clampIndirect' | 'seed'> & Partial<Pick<AdvancedSettings, 'glassBounces'>>;
  /**
   * Y15: finish by noise, a threshold in percent as the application's Finish by Noise field takes it (clamped to its range):
   * the engine samples adaptively to it (`RNDR.adaptive`, `RNDR.noise_threshold`), at most the samples. Absent: what the
   * render settings say (`finishSettings`, or the project's own): Finish by Noise is adaptive, any other every pixel alike.
   */
  noise?: number;
  /** Y15: the settings of a queue job whose Finish by decides when `noise` is absent (default: the project's). */
  finishSettings?: Pick<RenderSettings, 'finishBy' | 'noiseThreshold'>;
}

/** The engine's scene of a camera as Export scene writes it (the render settings of the project unless overridden), with what it was made from. */
export function projectSceneOf(state: ProjectState, req: SceneRequest = {}): ProjectScene {
  const r = state.render;
  return projectScene(state, {
    width: req.width ?? r.width,
    height: req.height ?? r.height,
    maxSamples: req.samples ?? r.maxSamples,
    maxSeconds: req.seconds ?? r.maxSeconds,
    transparent: req.transparent ?? (r.transparent && r.format === 'PNG'),
    ...(req.camera ? { camera: req.camera } : {}),
    // A frame of an animation: the pose of that instant, as the application's scene source builds it (main.ts).
    ...(req.time !== undefined ? { pose: evaluate(state, req.time) } : {}),
    ...(req.noise !== undefined ? { adaptive: { noiseThreshold: noiseFraction(req.noise) } } : adaptiveOf(req.finishSettings ?? r)),
    ...(req.advanced ? { maxDepth: req.advanced.maxBounces ?? undefined, clampIndirect: req.advanced.clampIndirect, seed: req.advanced.seed, glassBounces: req.advanced.glassBounces } : {}),
    ...(req.passes && req.passes.length > 0 ? { passes: req.passes } : {}),
    textures: true,
    programs: true,
    ies: true,
    drops: true,
    glassLayout: true,
    wetParts: true,
    wetFlight: true,
    wetShapes: true,
    nested: true,
    motionBlur: true,
    scatter: true,
    volumes: true,
    smoke: true,
    strands: true,
  });
}

/** The engine's scene of a camera, as Export scene writes it (the render settings of the project unless overridden). */
export function sceneBytes(state: ProjectState, req: SceneRequest = {}): Uint8Array {
  return writeRsb(projectSceneOf(state, req).scene);
}

export interface RenderRequest {
  /** Image file to write; its extension chooses PNG, TIFF or DNG for `rt`. */
  output: string;
  samples?: number;
  seconds?: number;
  width?: number;
  height?: number;
  threads?: number;
  denoise?: boolean;
  /** E5b-2b: the project's image adjustments, which `rt` makes as the interface does (`finishArgument`). */
  finish?: string;
  /** C3: the bits of the TIFF `rt` writes, for the conversion to another colour space (io/rt-output.ts); E8: or of a 16-bit file. */
  bits?: 16;
  /** E8: a path without extension: `rt` also writes there the linear image (`.rpl`) and the passes (`.rpp`) it was asked for. */
  aiInputs?: string;
}

/** E5b-2b: the project's image adjustments as `rt --finish` takes them; undefined without any on. */
export function finishArgument(state: ProjectState): string | undefined {
  const f = finishOf(state.image);
  return f ? [f.bloom, f.sharpen, f.saturation, f.contrast, f.vignette].join(',') : undefined;
}

/** The arguments of `rt` for a scene file and a request (only what the request sets: the scene carries the rest). */
export function rtArguments(scenePath: string, req: RenderRequest): string[] {
  const args = [scenePath, '-o', req.output];
  if (req.samples !== undefined) args.push('--samples', String(req.samples));
  if (req.seconds !== undefined) args.push('--max-seconds', String(req.seconds));
  if (req.width !== undefined && req.height !== undefined) args.push('--size', `${req.width}x${req.height}`);
  if (req.threads !== undefined) args.push('--threads', String(req.threads));
  if (req.denoise) args.push('--denoise');
  if (req.finish) args.push('--finish', req.finish);
  if (req.bits) args.push('--bits', String(req.bits));
  if (req.aiInputs) args.push('--ai-inputs', req.aiInputs);
  return args;
}

/** C3: how the command line names the colour spaces. */
export const SPACE_NAMES: Readonly<Record<string, ColourSpace>> = { srgb: 'SRGB', 'display-p3': 'DISPLAY_P3', 'adobe-rgb': 'ADOBE_RGB', linear: 'LINEAR' };

/** A colour space by its name on the command line (case aside), or throws with the names there are. */
export function parseSpace(text: string): ColourSpace {
  const space = Object.hasOwn(SPACE_NAMES, text.toLowerCase()) ? SPACE_NAMES[text.toLowerCase()] : undefined;
  if (!space) throw new Error(`a colour space is ${Object.keys(SPACE_NAMES).join(', ')} (got "${text}")`);
  return space;
}

/** `WxH` to a size, or throws. */
export function parseSize(text: string): { width: number; height: number } {
  const m = /^(\d{1,5})[xX×](\d{1,5})$/.exec(text.trim());
  if (!m || Number(m[1]) < 1 || Number(m[2]) < 1) throw new Error(`a size is WIDTHxHEIGHT, like 1920x1080 (got "${text}")`);
  return { width: Number(m[1]), height: Number(m[2]) };
}

/** The image file of a camera when several are rendered: `<base>-<camera>.<ext>`, the camera's name made safe for a file. */
export function cameraOutput(output: string, cameraName: string): string {
  const dot = output.lastIndexOf('.');
  const slash = Math.max(output.lastIndexOf('/'), output.lastIndexOf('\\'));
  const [stem, ext] = dot > slash ? [output.slice(0, dot), output.slice(dot)] : [output, '.png'];
  const safe = cameraName.replace(/[^\p{L}\p{N}._-]+/gu, '-').replace(/^-+|-+$/g, '') || 'camera';
  return `${stem}-${safe}${ext}`;
}
