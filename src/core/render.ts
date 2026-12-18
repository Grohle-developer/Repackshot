// Render settings, the render job and the queue (SPEC §3.8, UI.md §2.7).
//
// `state.render` holds the settings of the render window (they are the
// project's: undoable, saved, remembered) next to the queue. A job copies the
// settings it was made with; "All cameras" becomes one job per camera when it
// enters the queue. Queue edits (add, edit, duplicate, reorder, remove) are
// project state and undoable; what changes while a job runs (status,
// progress, timestamps, results) is not: those actions are volatile and an
// undo carries them over (`carryRuntime`), so progress never floods the
// history and undo never resurrects a stale "running" job.

import { sanitizeEnvBake, type EnvBake } from './env-bake';
import { QUALITY_PRESETS, RESOLUTION_PRESETS } from '../data/quality';
import type { OutputSpec } from '../data/output-templates';
import type { QualityKey, ResolutionKey, SceneType } from '../data/types';
import { AI_STYLES, DEFAULT_AI_PIPELINE, MAX_VARIANTS, type AiPipelineSettings, type AiPostStage, type AiStyle } from './ai';
import { normaliseUserPrompt } from './ai-prompt';
import type { ActionBase, ProjectState } from './store';
import { activeCamera, aspectRatio, type CameraId } from './camera';
import { customFromPixels, type CameraAspect } from './aspect';
import { ASPECT_PRESETS } from '../data/aspects';
import { CAUSTICS_MODES, CAUSTICS_QUALITIES, DENOISE_MODES, denoiseBits, type CausticsMode, type CausticsQuality, type DenoiseMode } from './caustics';
import { nextId } from './ids';
import { embedStudio, findEmbedded, pruneEmbedded, studioHash, type EmbeddedStudio } from './job-studios';
import type { SavedStudio } from './lighting';
import { DEFAULT_NAME_TEMPLATE } from './name-template';
import { COLOUR_SPACES, type ColourSpace } from './colour-space';
import { NO_PASSES, normalisePasses, type PassesOutput } from './pass-files';
import { addTemplate, NO_OUTPUTS, normaliseOutputs, outputsOf, patchTemplate, resolveTemplate, sanitizeJobOutput, sanitizeTemplates, specOfWindow, withTemplate, type OutputsChoice, type OutputTemplate, type OwnTemplate } from './outputs';
import { normalisePlugins, NO_PLUGINS, type PluginsSettings } from './plugins';
import { DEFAULT_LINE_STYLE, normaliseLines, type LineStyle } from './line-drawing';
import { DEFAULT_VIEWER, normaliseViewer, type ViewerOutput } from './viewer-output';
import { clampDpi, DEFAULT_DPI, lockedSide, PRINT_UNITS, type PrintUnit } from './print-size';

import { DEFAULT_REGION, normaliseRegion, type RenderRegion } from './region';

export type RenderQuality = QualityKey | 'CUSTOM';
/** R2: VIEWER is the 360° viewer: an image job (its camera, studio, variant and size) of many views, written as one package. */
export type RenderMode = 'IMAGE' | 'ANIMATION' | 'VIEWER' | 'LINES';
export type OutputFormat = 'PNG' | 'JPEG' | 'EXR' | 'TIFF' | 'DNG';
/** Bits per channel: 8 and 16 are sRGB (PNG, TIFF); 32 is the float TIFF in linear light. */
export type BitDepth = 8 | 16 | 32;
/**
 * When a render ends: at a number of samples, at a time, whichever comes first (Advanced), or (E10) when its noise is
 * under a threshold everywhere, with adaptive sampling (at most its samples).
 */
export type FinishBy = 'SAMPLES' | 'TIME' | 'FIRST' | 'NOISE';
/** Every finish-by, in the order of the window. */
export const FINISH_BYS: readonly FinishBy[] = ['SAMPLES', 'TIME', 'FIRST', 'NOISE'];
/** E10: the noise threshold of Finish by Noise, percent (the relative error of a pixel's mean): its range and default. */
export const NOISE_THRESHOLD_MIN = 0.5;
export const NOISE_THRESHOLD_MAX = 5;
export const DEFAULT_NOISE_THRESHOLD = 1;

/** E10: a noise threshold in percent as the engine takes it (`RNDR.noise_threshold`), a fraction, within the range. */
export function noiseFraction(percent: number): number {
  const p = Number.isFinite(percent) ? percent : DEFAULT_NOISE_THRESHOLD;
  return Math.round(Math.max(NOISE_THRESHOLD_MIN, Math.min(NOISE_THRESHOLD_MAX, p)) * 10) / 1000;
}

/**
 * E10: what the engine is told of adaptive sampling for a render of these settings (io/rsb.ts `SceneView.adaptive`,
 * render/engine.ts `RenderOptions.adaptive`): by noise, its threshold as a fraction; otherwise nothing (every pixel
 * alike, the scene's bytes of before).
 */
export function adaptiveOf(s: Pick<RenderSettings, 'finishBy' | 'noiseThreshold'>): { adaptive?: { noiseThreshold: number } } {
  return s.finishBy === 'NOISE' ? { adaptive: { noiseThreshold: noiseFraction(s.noiseThreshold) } } : {};
}

/** E10: a threshold in percent clamped to the range, in tenths. */
export function clampNoiseThreshold(percent: number): number {
  return Math.round(noiseFraction(percent) * 1000) / 10;
}
/** Where an output goes: the browser's downloads, or a folder chosen with the File System Access API. */
export type Destination = { kind: 'DOWNLOADS' } | { kind: 'FOLDER'; id: string; name: string };
/** The camera of the render window: the active one, one by id, or every camera (one job each). */
export type CameraChoice = { kind: 'ACTIVE' } | { kind: 'ALL' } | { kind: 'ONE'; id: CameraId };
/**
 * The studio of the render window (N2): the scene as it is, one saved studio (the Studios tab or an older project's),
 * or every one of them: a job each and, with All cameras, a job for each camera in each studio. `name` is the studio's
 * name when it was chosen, for `{studio}` in the file name and for the queue.
 */
export type StudioChoice = { kind: 'CURRENT' } | { kind: 'ALL' } | { kind: 'ONE'; id: string; name: string };
/**
 * V1: the variant of the product an image shows: the scene as it is, one variant of the project (core/variants.ts), or
 * each of them (cameras × studios × variants). The same shape as a studio choice, read by the same function.
 */
export type VariantChoice = StudioChoice;
/**
 * A saved studio as the batch lists them: its id (library or project) and its name. N2b: when it comes to make jobs it
 * also brings the studio itself (`snapshot`, what `restoreStudio` applies), so the project keeps a copy of it, and the
 * hash of that copy (`hash`, `studioHash`), worked out from the snapshot when it is not given.
 */
export interface StudioRef {
  id: string;
  name: string;
  snapshot?: SavedStudio;
  hash?: string;
}
export type JobStatus = 'QUEUED' | 'RUNNING' | 'DONE' | 'FAILED' | 'CANCELLED';

/** Engine settings under Advanced; they map to RNDR fields the engine reads (io/rsb.ts). */
export interface AdvancedSettings {
  /** Most surface interactions per path (`RNDR.max_depth`); null: the quality tier's, or the engine's 8. */
  maxBounces: number | null;
  /** Cap on every channel of indirect light (`RNDR.clamp_indirect`); 0 is off. */
  clampIndirect: number;
  /**
   * E14, Advanced ▸ Glass and mirror bounces (`RNDR.glass_depth`): the most smooth-glass and mirror events of a path, counted apart from
   * `maxBounces` (which then counts only the diffuse and glossy ones), and the clamp leaves a path that met nothing but those whole.
   * null: the quality tier's (core/render.ts `effectiveGlassBounces`); 0: off, one counter and the old clamp, which is how a project
   * saved before E14 renders (`migrateRender`); a number: that many. A new project has null.
   */
  glassBounces: number | null;
  /** `RNDR.seed`: another seed, another noise pattern. */
  seed: number;
  /** E5b-1, Advanced ▸ Denoise: where the engine's denoiser runs (`RNDR.denoise`; default both). */
  denoise: DenoiseMode;
  /**
   * U11b, Advanced ▸ Denoise ▸ Strength, 0–100 % (default 100): the image handed out is noisy × (1 − s) + denoised × s,
   * per channel in linear light, in the engine (`RNDR.denoise_strength`); for the render and the Full viewport alike.
   * 0 % runs no filter (the noisy image itself).
   */
  denoiseStrength: number;
  /** E5b-1, Advanced ▸ Also save without denoise: a render also writes the image before denoise (`<name>-noisy`). */
  saveNoisy: boolean;
  /** E5b-1, the render window's Caustics switch (Quality section): Automatic · On · Off. */
  caustics: CausticsMode;
  /** E5b-1, Advanced ▸ Caustic quality: photons per sample and first radius (core/caustics.ts). */
  causticsQuality: CausticsQuality;
  /**
   * E15, Advanced ▸ Denoise ▸ Guide through glass (`RNDR.denoise` bit 2): the denoiser's albedo and normal guides follow the
   * reflection or refraction a smooth glass or mirror surface takes to the first surface that is not one, so what is seen
   * through a lens or a bottle stays sharp. Not the albedo and normal passes of the AI, which stay the first hit's. A new
   * project has it on; a project saved before E15 renders as it did (`migrateRender`: off).
   */
  denoiseGlass: boolean;
  /**
   * K5, Advanced ▸ Path guiding (`RNDR.guiding`): the engine learns where the light of the scene comes from before the image
   * (an SD-tree, rt_core::guiding) and sends its rays there. null: *Automatic*, which guides nothing for now (`guidingOf`:
   * K5's measurements found no scene where it pays; a later phase can turn it on where it does); true or false: always or
   * never. A render only, never the live viewport (which would learn again at every change). A new project has null; a
   * project saved before K5 renders as it did (`migrateRender`: false).
   */
  guiding: boolean | null;
}

/**
 * K5: whether a render of these Advanced settings in a scene of `sceneType` is guided. Only *On* guides: *Automatic* (null)
 * renders unguided in every scene type for now (the lead's call: in K4's rooms guiding cost time and gave no cleaner
 * picture). The scene type stays an argument so that *Automatic* can turn on where it pays.
 */
export function guidingOf(a: Pick<AdvancedSettings, 'guiding'> | undefined, _sceneType: SceneType): boolean {
  return a?.guiding === true;
}

/**
 * What the engine is told of the denoise and the caustics for a view (io/rsb.ts `SceneView.denoise` and
 * `.caustics`): the viewport (Full mode) or a Render. The viewport never keeps the noisy image.
 */
export function engineFieldsOf(a: AdvancedSettings, where: 'VIEWPORT' | 'RENDER'): { denoise: number; denoiseStrength: number; caustics: { mode: CausticsMode; quality: CausticsQuality } } {
  return { denoise: denoiseBits(a.denoise, where, a.saveNoisy, a.denoiseGlass), denoiseStrength: denoiseFraction(a.denoiseStrength), caustics: { mode: a.caustics, quality: a.causticsQuality } };
}

/** U11b: the strength of Advanced ▸ Denoise (percent) as the engine takes it, a fraction 0..1 (`RNDR.denoise_strength`). */
export function denoiseFraction(percent: number): number {
  return Number.isFinite(percent) ? Math.max(0, Math.min(100, Math.round(percent))) / 100 : 1;
}

/**
 * U11: whether two Advanced settings give the Full viewport another image. The denoise does not: the viewport's part
 * is its live switch (the engines turn it without starting the image over) and the rest is the Render's, as is
 * Also save without denoise.
 */
export function advancedTouchesView(a: AdvancedSettings, b: AdvancedSettings): boolean {
  if (a === b) return false;
  const keys = new Set([...Object.keys(a), ...Object.keys(b)] as (keyof AdvancedSettings)[]);
  // K5: nor does path guiding, which only a Render uses.
  for (const k of keys) if (k !== 'denoise' && k !== 'saveNoisy' && k !== 'guiding' && a[k] !== b[k]) return true;
  return false;
}

/** The Advanced settings of a new project (and what an older project lacks). */
export const DEFAULT_ADVANCED: Readonly<AdvancedSettings> = Object.freeze({
  maxBounces: null,
  clampIndirect: 0,
  glassBounces: null,
  seed: 0,
  denoise: 'BOTH',
  denoiseStrength: 100,
  saveNoisy: false,
  caustics: 'AUTO',
  causticsQuality: 'MEDIUM',
  denoiseGlass: true,
  guiding: null,
});

export type VideoCodec = 'MP4' | 'WEBM';

/** Animation output (UI.md §2.7 "2 bis"): range, fps, video or frames. */
export interface AnimationOutput {
  range: 'ALL' | 'RANGE';
  /** How the range is shown and typed; it is always stored in frames. */
  rangeUnit: 'FRAMES' | 'SECONDS';
  /** First and last frame, 1-based and inclusive (frame 1 is t = 0). */
  from: number;
  to: number;
  fps: number;
  /** One encoded video file (N1: WebCodecs, where the system encodes `video`), or a numbered frame sequence. */
  output: 'VIDEO' | 'FRAMES';
  /** The container of a video: MP4 (H.264) or WebM (VP9, or VP8 where VP9 is not encoded). */
  video: VideoCodec;
}

/**
 * AI post-processing (AI-POST.md §4, §7.5): the switch, whether the preview starts from the full engine
 * instead of Fast mode, and the pipeline's controls and seed (core/ai.ts), with the job's own prompt and its
 * number of variants (X4b: always present here). Each job copies it.
 */
export type AiSettings = { enabled: boolean; previewFullEngine: boolean } & Required<AiPipelineSettings>;

/** The AI settings of a new project: off, the preview from Fast mode, the configurator's defaults. */
export const DEFAULT_AI: Readonly<AiSettings> = Object.freeze({ enabled: false, previewFullEngine: false, ...DEFAULT_AI_PIPELINE });

/** The numeric controls of the configurator (0..100 each), in the order the window lists them. */
export const AI_PERCENT_KEYS = ['intervention', 'light', 'bounce', 'wear', 'styleStrength'] as const;
export type AiPercentKey = (typeof AI_PERCENT_KEYS)[number];

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * AI settings from anything that looks like them: an old project's `{ enabled: false }` (the rest takes
 * `base`'s values), a hand-edited file. Controls become integers 0..100, an unknown style becomes
 * NATURAL, the seed an unsigned 32-bit integer, the job's own prompt a trimmed string of at most
 * MAX_USER_PROMPT characters and the variants an integer 1..MAX_VARIANTS (X4b; a project of before has
 * neither: no prompt, one variant). Pure, idempotent, and it returns `base` itself when nothing differs
 * (so watchers comparing by reference do not wake for an unrelated edit).
 */
export function normaliseAi(raw: unknown, base: AiSettings = DEFAULT_AI): AiSettings {
  if (!isRecord(raw)) return base;
  const pct = (v: unknown, fallback: number): number => (typeof v === 'number' && Number.isFinite(v) ? Math.max(0, Math.min(100, Math.round(v))) : fallback);
  const style: AiStyle = raw.style === undefined ? base.style : (AI_STYLES as readonly unknown[]).includes(raw.style) ? (raw.style as AiStyle) : 'NATURAL';
  const seed = typeof raw.seed === 'number' && Number.isFinite(raw.seed) ? Math.max(0, Math.min(0xffffffff, Math.round(raw.seed))) : base.seed;
  const next: AiSettings = {
    enabled: typeof raw.enabled === 'boolean' ? raw.enabled : base.enabled,
    previewFullEngine: typeof raw.previewFullEngine === 'boolean' ? raw.previewFullEngine : base.previewFullEngine,
    intervention: pct(raw.intervention, base.intervention),
    light: pct(raw.light, base.light),
    bounce: pct(raw.bounce, base.bounce),
    wear: pct(raw.wear, base.wear),
    style,
    styleStrength: pct(raw.styleStrength, base.styleStrength),
    seed,
    userPrompt: raw.userPrompt === undefined ? base.userPrompt : normaliseUserPrompt(raw.userPrompt),
    variants: typeof raw.variants === 'number' && Number.isFinite(raw.variants) ? Math.max(1, Math.min(MAX_VARIANTS, Math.round(raw.variants))) : base.variants,
  };
  return (Object.keys(next) as (keyof AiSettings)[]).every((k) => next[k] === base[k]) ? base : next;
}

/** Everything the render window sets (SPEC §3.8). */
export interface RenderSettings {
  mode: RenderMode;
  /** Name template with tokens (core/name-template.ts). */
  name: string;
  destination: Destination;
  /** Open the result in the results viewer when the job ends. */
  showWhenDone: boolean;
  format: OutputFormat;
  /** PNG: 8 or 16 bits per channel; TIFF: 8, 16 or 32 (float, linear). Any other format keeps 8 (EXR and DNG are 32-bit float always). */
  bitDepth: BitDepth;
  /** JPEG quality, 1..100. */
  jpegQuality: number;
  /** C3: the colour space of the pixels and of the profile in the file (`colourSpacesOf`: not every format offers each). */
  colourSpace: ColourSpace;
  transparent: boolean;
  camera: CameraChoice;
  /**
   * N2: the studio the image is rendered in: the scene as it is, a saved studio, or each of them (cameras × studios).
   * Images only: an animation renders the scene as it is.
   */
  studio: StudioChoice;
  /**
   * V1: the variant of the product each image shows: the scene as it is, one variant, or each of them. V1b: an
   * animation too (one animation per variant).
   */
  variant: VariantChoice;
  /**
   * N2: the passes written next to each image (alpha, depth, normals, part id), as 16-bit PNG or EXR, one file each.
   * Images only. `NO_PASSES`: none.
   */
  passes: PassesOutput;
  /**
   * N2: the files of the jobs one Render or Add to queue makes go into a single ZIP (store method, our own writer)
   * once the last of them ends, in place of one download each.
   */
  zip: boolean;
  /**
   * R1, *Output for*: the output templates chosen (core/outputs.ts), one job each (× cameras × studios × variants), and how
   * they are taken. None (every project of before): the window's own size, format and background. Images only.
   */
  outputs: OutputsChoice;
  /**
   * The size in pixels. An image keeps the width and takes its height from the active camera's aspect ratio
   * (U13: `syncOutputSize`, and `reduceRender` for a size typed in the window); an animation has the size of its
   * own, as the window shows it.
   */
  width: number;
  height: number;
  /** With the lock, typing one side keeps the ratio (an image: the camera's); without it a typed size becomes the camera's ratio. */
  aspectLock: boolean;
  /**
   * width / height the size follows: an image's is always the active camera's ratio (`aspectRatio`); an
   * animation's is its own, the one its lock keeps. Jobs and the draft of an edited job keep their own.
   */
  aspect: number;
  /** Written into the file (PNG pHYs, JPEG JFIF). */
  dpi: number;
  printUnit: PrintUnit;
  finishBy: FinishBy;
  /** The tier the samples came from (Draft · Preview · Final), or CUSTOM; the tier also gives the bounces. */
  quality: RenderQuality;
  maxSamples: number;
  maxSeconds: number;
  /**
   * E10, Finish by Noise: the noise every pixel ends under, percent (the relative error of its mean; 0.5–5, default 1).
   * The engine samples adaptively to it (`RNDR.adaptive`, `RNDR.noise_threshold`), at most `maxSamples` per pixel.
   */
  noiseThreshold: number;
  advanced: AdvancedSettings;
  animation: AnimationOutput;
  /** R2: the 360° viewer's views, what turns, its pictures and its page (core/viewer-output.ts). */
  viewer: ViewerOutput;
  /** Y6: the line drawing's style (core/line-drawing.ts); LINES mode renders the edges of the model as PNG and SVG, without ray tracing. */
  lines: LineStyle;
  ai: AiSettings;
  /**
   * P6, Render window ▸ Plugins: each plugin's recipe and controls, by plugin id (core/plugins.ts). Undoable and saved
   * with the project; a project of before has none (`{}`), and an entry of a plugin that is not installed is kept as
   * it is. The values are checked against the plugin's manifest where it runs (`controlsFor`).
   */
  plugins: PluginsSettings;
  /**
   * E5b-2, the render region (core/region.ts): a rectangle of the frame the render traces alone, and what the file holds
   * (the region, or the frame with the rest empty). Images only: an animation and the 360° viewer ignore it. A project of
   * before has none (switched off).
   */
  region: RenderRegion;
}

/** One job of the render queue: the settings it was made with, and how it is going. */
export interface RenderJob {
  id: string;
  /** Its render number (`{n}` in the name of an image). */
  seq: number;
  /** Camera: always ONE for an image job; for an animation the timeline's camera track decides. */
  settings: RenderSettings;
  status: JobStatus;
  /** 0..1 */
  progress: number;
  /** Milliseconds since the epoch. */
  createdAt: number;
  startedAt: number | null;
  finishedAt: number | null;
  /**
   * N2: the id of the ZIP its files go into, shared by the jobs one Render or Add to queue made (null: they are saved one
   * by one). The ZIP is written when the last job of the group ends.
   */
  zip: string | null;
  /**
   * N2b: the hash of the project's copy of its saved studio (`RenderState.studios`), when the project keeps one. The
   * copy is what the job renders in, whatever the library holds now under the studio's id. Absent: the scene as it
   * is, or a job written before N2b (its studio is looked up by id, as then).
   */
  studioCopy?: string;
  /**
   * R1: the output template the job was made for, whole: what it renders whatever happens to the template. Its size and
   * file are also in `settings`. Absent: the settings' own output (every job of before).
   */
  output?: OutputTemplate;
  /**
   * L9: this job bakes the light setup to an environment (core/env-bake.ts): an equirectangular render of the lights and
   * the set, without the product, from the product's centre. Its other settings are an image's (the format, the
   * destination, the samples); the camera and the size are the bake's.
   */
  bake?: EnvBake;
  /** Results this job wrote to the history (the results store), oldest first. */
  resultIds: string[];
  error: string | null;
  /** Animation: frames written so far and in total. */
  frame: number;
  frames: number;
}

/** What changes while a job runs: volatile, never in the undo history. */
export type JobRuntime = Pick<RenderJob, 'status' | 'progress' | 'startedAt' | 'finishedAt' | 'resultIds' | 'error' | 'frame' | 'frames'>;
const RUNTIME_KEYS: readonly (keyof JobRuntime)[] = ['status', 'progress', 'startedAt', 'finishedAt', 'resultIds', 'error', 'frame', 'frames'];

/** Progress of the job in flight, as reported by the engine. */
export interface RenderProgress {
  /** Queue job being rendered. */
  jobId: string | null;
  /** 0..1 */
  progress: number;
  samples: number;
  seconds: number;
  /** Animation: the frame being rendered (1-based) and the frames in the job. */
  frame?: number;
  frames?: number;
  /** O5, a focus stack: the shot being rendered (1-based) and the shots of the job. */
  shot?: number;
  shots?: number;
  /**
   * E10, an adaptive render: its pixels' fewest and most samples, the noise of its noisiest block at the last decision
   * (a fraction; -1 before it), the target (a fraction) and the seconds the engine expects to the target from its last
   * pass (-1: unknown).
   */
  adaptive?: { min: number; max: number; noise: number; target: number; eta: number };
  /**
   * The AI post-processing of the job's image is running (X3c): `progress` is then the pipeline's own, and this
   * says where it is (the tile and the attempt, 1-based, of how many attempts there can be; why the guard sent the last
   * one back; X4b: the variant, 1-based, of how many).
   */
  ai?: { stage: AiPostStage; tile: number; tiles: number; attempt: number; maxAttempts?: number; reason?: string; variant?: number; variants?: number };
}

/** `state.render`: the window's settings, the queue, the job in flight and the last render number. */
export interface RenderState extends RenderSettings {
  queue: RenderJob[];
  running: RenderProgress | null;
  /** The last render number given to a job. */
  seq: number;
  /**
   * N2b: the saved studios the jobs render in, a copy each (once per studio id and content), so the project opens and
   * renders its batches on a machine whose library lacks them. Only the copies some job names are kept.
   */
  studios: EmbeddedStudio[];
  /** R1: the person's own output templates (core/outputs.ts). */
  templates: readonly OwnTemplate[];
}

/** Formats this version writes. */
export const WRITABLE_FORMATS: ReadonlySet<OutputFormat> = new Set<OutputFormat>(['PNG', 'JPEG', 'EXR', 'TIFF', 'DNG']);
/** Frame rates offered for animation output. */
export const FPS_CHOICES: readonly number[] = [24, 25, 30, 60];
/**
 * This version writes encoded video (N1). Whether this system can encode a container is asked at run time (WebCodecs);
 * the window offers only what it can, and the Doctor warns of a project that asks for one it cannot.
 */
export const VIDEO_AVAILABLE = true;

/** The file extension of a video container. */
export function videoExtension(video: VideoCodec): string {
  return video === 'WEBM' ? 'webm' : 'mp4';
}

/** The name of a container with the codec it carries here ("WebM VP9", "MP4 H.264"). */
export function videoLabel(video: VideoCodec, track?: string | null): string {
  if (video === 'MP4') return 'MP4 H.264';
  return `WebM ${track === 'VP8' ? 'VP8' : 'VP9'}`;
}
/** Formats that carry an alpha channel (a DNG is a raw: it has none). */
export function supportsAlpha(format: OutputFormat): boolean {
  return format === 'PNG' || format === 'EXR' || format === 'TIFF';
}

/** File extension of a format. */
export function formatExtension(format: OutputFormat): string {
  switch (format) {
    case 'JPEG':
      return 'jpg';
    case 'EXR':
      return 'exr';
    case 'TIFF':
      return 'tif';
    case 'DNG':
      return 'dng';
    default:
      return 'png';
  }
}

/** The bit depths a format offers: PNG 8 or 16, TIFF 8, 16 or 32 (float); the others have no choice. */
export function bitDepthsOf(format: OutputFormat): readonly BitDepth[] {
  return format === 'PNG' ? [8, 16] : format === 'TIFF' ? [8, 16, 32] : [8];
}

/** C3: whether the file holds linear light in floats (EXR, 32-bit TIFF, DNG): its colour space is then only the primaries. */
export function isLinearFile(format: OutputFormat, bitDepth: BitDepth): boolean {
  return format === 'EXR' || format === 'DNG' || (format === 'TIFF' && bitDepth === 32);
}

/**
 * C3: the colour spaces a format offers, sRGB first. Linear as a choice is for 16 bits (8 would band in the darks); the
 * float files are linear always, so there the choice is of primaries; a DNG carries the engine's own, said by its matrix.
 */
export function colourSpacesOf(format: OutputFormat, bitDepth: BitDepth): readonly ColourSpace[] {
  if (format === 'DNG') return ['SRGB'];
  return bitDepth === 16 && (format === 'PNG' || format === 'TIFF') ? ['SRGB', 'DISPLAY_P3', 'ADOBE_RGB', 'LINEAR'] : ['SRGB', 'DISPLAY_P3', 'ADOBE_RGB'];
}

/**
 * Whether the file is written from the engine's linear float sums (not from its 8-bit pixels): 16-bit PNG and TIFF, 32-bit
 * TIFF, EXR and DNG, and (C3) every file in a colour space other than sRGB, converted from them and not from 8 bits.
 */
export function needsLinearSums(format: OutputFormat, bitDepth: BitDepth, colourSpace: ColourSpace = 'SRGB'): boolean {
  return colourSpace !== 'SRGB' || format === 'EXR' || format === 'DNG' || (format === 'PNG' && bitDepth === 16) || (format === 'TIFF' && bitDepth !== 8);
}

/**
 * Whether a browser cannot show the file (EXR, TIFF, DNG): the render keeps an 8-bit PNG of the same image
 * beside it for the results viewer and the thumbnails.
 */
export function needsDisplayCopy(format: OutputFormat): boolean {
  return format === 'EXR' || format === 'TIFF' || format === 'DNG';
}

/**
 * Whether a result has an 8-bit sRGB picture beside its file: the formats a browser does not show, and (C3) every file in
 * another colour space, so what reads the picture's numbers (the AI step, the plugins) reads sRGB.
 */
export function hasDisplayCopy(r: { format: OutputFormat; colourSpace?: ColourSpace }): boolean {
  return needsDisplayCopy(r.format) || (r.colourSpace ?? 'SRGB') !== 'SRGB';
}

/** The RESOLUTION_PRESETS key for a size, or 'CUSTOM'. */
export function matchResolution(width: number, height: number): ResolutionKey | 'CUSTOM' {
  return RESOLUTION_PRESETS.find((r) => r.width === width && r.height === height)?.key ?? 'CUSTOM';
}

/** Largest side the engine renders in one go. */
export const MAX_OUTPUT_SIDE = 8192;
export const MIN_OUTPUT_SIDE = 16;
export const MAX_BOUNCES = 64;
/** E14: the most glass and mirror events Advanced takes (the engine honours up to 1024). */
export const MAX_GLASS_BOUNCES = 256;
/** E14: the glass and mirror events a render of custom quality uses when nothing sets them. */
export const ENGINE_DEFAULT_GLASS_BOUNCES = 48;
/** The engine's bounces when nothing sets them (`RNDR.max_depth` 0 means this; io/rsb.ts DEFAULT_MAX_DEPTH). */
export const ENGINE_DEFAULT_BOUNCES = 8;

/** The bounces a render of these settings uses: Advanced's, or the quality tier's, or the engine's. */
export function effectiveBounces(s: Pick<RenderSettings, 'advanced' | 'quality'>): number {
  if (s.advanced.maxBounces !== null) return s.advanced.maxBounces;
  return s.quality === 'CUSTOM' ? ENGINE_DEFAULT_BOUNCES : QUALITY_PRESETS[s.quality].bounces;
}

/**
 * E14: the glass and mirror events a render of these settings counts apart: Advanced's, or the quality tier's, or the default;
 * 0 when the glass bounces are off (the single counter of a project saved before E14).
 */
export function effectiveGlassBounces(s: Pick<RenderSettings, 'advanced' | 'quality'>): number {
  return glassBouncesOf(s.advanced.glassBounces, s.quality);
}

/** E14: `effectiveGlassBounces` of a setting (null: the tier's) and a quality. */
export function glassBouncesOf(glassBounces: number | null | undefined, quality: RenderSettings['quality']): number {
  if (glassBounces !== null && glassBounces !== undefined) return Math.max(0, Math.round(glassBounces));
  return quality === 'CUSTOM' ? ENGINE_DEFAULT_GLASS_BOUNCES : QUALITY_PRESETS[quality].glassBounces;
}
export const MAX_SAMPLES = 100000;
export const MAX_SECONDS = 7 * 24 * 3600;

export function defaultRenderSettings(): RenderSettings {
  return {
    mode: 'IMAGE',
    name: DEFAULT_NAME_TEMPLATE,
    destination: { kind: 'DOWNLOADS' },
    showWhenDone: true,
    format: 'PNG',
    bitDepth: 8,
    jpegQuality: 92,
    colourSpace: 'SRGB',
    transparent: false,
    camera: { kind: 'ACTIVE' },
    studio: { kind: 'CURRENT' },
    variant: { kind: 'CURRENT' },
    passes: NO_PASSES,
    zip: false,
    outputs: NO_OUTPUTS,
    width: 1920,
    height: 1080,
    aspectLock: true,
    aspect: 1920 / 1080,
    dpi: DEFAULT_DPI,
    printUnit: 'MM',
    finishBy: 'SAMPLES',
    quality: 'PREVIEW',
    maxSamples: QUALITY_PRESETS.PREVIEW.samples,
    maxSeconds: 120,
    noiseThreshold: DEFAULT_NOISE_THRESHOLD,
    advanced: { ...DEFAULT_ADVANCED },
    animation: { range: 'ALL', rangeUnit: 'FRAMES', from: 1, to: 1, fps: 24, output: 'FRAMES', video: 'MP4' },
    viewer: DEFAULT_VIEWER,
    lines: DEFAULT_LINE_STYLE,
    ai: DEFAULT_AI,
    plugins: NO_PLUGINS,
    region: DEFAULT_REGION,
  };
}

const DEFAULT_STUDIO: StudioChoice = { kind: 'CURRENT' };
const DEFAULT_VARIANT: VariantChoice = { kind: 'CURRENT' };

export function defaultRenderState(): RenderState {
  return { ...defaultRenderSettings(), queue: [], running: null, seq: 0, studios: [], templates: [] };
}

/** Just the settings of a render state (or of anything that has them). */
export function settingsOf(r: RenderSettings): RenderSettings {
  return {
    mode: r.mode,
    name: r.name,
    destination: r.destination,
    showWhenDone: r.showWhenDone,
    format: r.format,
    bitDepth: r.bitDepth,
    jpegQuality: r.jpegQuality,
    colourSpace: r.colourSpace ?? 'SRGB',
    transparent: r.transparent,
    camera: r.camera,
    studio: r.studio ?? DEFAULT_STUDIO,
    variant: r.variant ?? DEFAULT_VARIANT,
    passes: r.passes ?? NO_PASSES,
    zip: r.zip ?? false,
    outputs: r.outputs ?? NO_OUTPUTS,
    width: r.width,
    height: r.height,
    aspectLock: r.aspectLock,
    aspect: r.aspect,
    dpi: r.dpi,
    printUnit: r.printUnit,
    finishBy: r.finishBy,
    quality: r.quality,
    maxSamples: r.maxSamples,
    maxSeconds: r.maxSeconds,
    noiseThreshold: r.noiseThreshold ?? DEFAULT_NOISE_THRESHOLD,
    advanced: r.advanced,
    animation: r.animation,
    viewer: r.viewer ?? DEFAULT_VIEWER,
    lines: r.lines ?? DEFAULT_LINE_STYLE,
    ai: r.ai,
    plugins: r.plugins ?? NO_PLUGINS,
    region: r.region ?? DEFAULT_REGION,
  };
}

const clampInt = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, Math.round(Number.isFinite(v) ? v : lo)));
const clampSize = (v: number): number => clampInt(v, MIN_OUTPUT_SIDE, MAX_OUTPUT_SIDE);

/**
 * The size of an image of `ratio` (width / height) at this width: the width is kept (within the engine's limits)
 * and the height is `round(width / ratio)`, within the limits too. At the extremes (a 3:700 ratio at 1000 pixels
 * wide) the height stops at the limit and the pair no longer has the ratio, but the width is not lost: the ratio
 * that comes next gives the height back.
 */
export function sizeForWidth(width: number, ratio: number): { width: number; height: number } {
  const r = ratio > 0 && Number.isFinite(ratio) ? ratio : 16 / 9;
  const w = clampSize(width);
  return { width: w, height: clampSize(w / r) };
}

/** The size of an image of `ratio` at this height (the lock closed with the height typed): see `sizeForWidth`. */
export function sizeForHeight(height: number, ratio: number): { width: number; height: number } {
  const r = ratio > 0 && Number.isFinite(ratio) ? ratio : 16 / 9;
  const h = clampSize(height);
  return { width: clampSize(h * r), height: h };
}

/** Whether a size has this ratio to the pixel: the height is the one `sizeForWidth` gives, before the limits. */
function followsRatio(width: number, height: number, ratio: number): boolean {
  return Math.round(width / ratio) === height;
}

/**
 * The aspect ratio a size in pixels is, to the letter: the preset whose ratio gives exactly this height at this
 * width (so the size survives `syncOutputSize` as typed), else a custom ratio with the pixels as its terms.
 */
export function aspectForSize(width: number, height: number): CameraAspect {
  const w = clampSize(width);
  const h = clampSize(height);
  for (const p of ASPECT_PRESETS) if (followsRatio(w, h, p.w / p.h)) return { preset: p.key, w: p.w, h: p.h };
  return customFromPixels(w, h);
}

/**
 * A studio choice from anything that looks like one: CURRENT, ALL, or ONE with an id (and its name, kept as given or the id
 * when it has none). Anything else is `base`. Returns `base` itself when nothing differs (watchers compare by reference).
 */
export function normaliseStudio(raw: unknown, base: StudioChoice = DEFAULT_STUDIO): StudioChoice {
  if (!isRecord(raw)) return base;
  const same = (c: StudioChoice) => (c.kind === base.kind && (c.kind !== 'ONE' || (base.kind === 'ONE' && c.id === base.id && c.name === base.name)) ? base : c);
  if (raw.kind === 'ALL') return same({ kind: 'ALL' });
  if (raw.kind === 'ONE' && typeof raw.id === 'string' && raw.id !== '') return same({ kind: 'ONE', id: raw.id, name: typeof raw.name === 'string' && raw.name !== '' ? raw.name : raw.id });
  if (raw.kind === 'CURRENT') return same({ kind: 'CURRENT' });
  return base;
}

/**
 * Applies a patch of settings with every rule of the window: sizes clamped, the aspect lock (one
 * side typed: the other follows the locked ratio; both given, as a preset does: that becomes the
 * ratio), formats without alpha switch transparency off, 16 bits only in PNG, the samples away
 * from the tier make the quality custom, video stays off until it exists, the AI controls stay 0..100. Pure.
 */
export function patchSettings(s: RenderSettings, patch: Partial<RenderSettings>): RenderSettings {
  const p: Partial<RenderSettings> = { ...patch };
  const next: RenderSettings = { ...s, ...p };
  // Size and aspect.
  const hasW = p.width !== undefined;
  const hasH = p.height !== undefined;
  if (hasW) next.width = clampSize(p.width!);
  if (hasH) next.height = clampSize(p.height!);
  if (hasW && hasH) next.aspect = next.width / next.height;
  else if (hasW || hasH) {
    if (next.aspectLock) {
      if (hasW) next.height = clampSize(lockedSide('width', next.width, s.aspect));
      else next.width = clampSize(lockedSide('height', next.height, s.aspect));
    } else next.aspect = next.width / next.height;
  }
  if (p.aspectLock === true && !s.aspectLock) next.aspect = next.width / next.height;
  if (!(next.aspect > 0) || !Number.isFinite(next.aspect)) next.aspect = next.width / next.height;
  if (p.dpi !== undefined) next.dpi = clampDpi(p.dpi);
  if (p.printUnit !== undefined && !PRINT_UNITS.includes(p.printUnit)) next.printUnit = s.printUnit;
  // Budget.
  if (p.maxSamples !== undefined) {
    next.maxSamples = clampInt(p.maxSamples, 1, MAX_SAMPLES);
    // Touching the samples away from the tier makes the quality custom.
    if (p.quality === undefined && s.quality !== 'CUSTOM' && QUALITY_PRESETS[s.quality].samples !== next.maxSamples) next.quality = 'CUSTOM';
  }
  if (p.maxSeconds !== undefined) next.maxSeconds = clampInt(p.maxSeconds, 1, MAX_SECONDS);
  if (p.finishBy !== undefined && !FINISH_BYS.includes(p.finishBy)) next.finishBy = s.finishBy;
  // E10: a settings object of before has no threshold.
  next.noiseThreshold = clampNoiseThreshold(p.noiseThreshold ?? s.noiseThreshold ?? DEFAULT_NOISE_THRESHOLD);
  // Format.
  if (!WRITABLE_FORMATS.has(next.format)) next.format = 'PNG';
  if (!supportsAlpha(next.format)) next.transparent = false;
  if (!bitDepthsOf(next.format).includes(next.bitDepth)) next.bitDepth = 8;
  // C3: a settings object of before has no colour space, and a format without the one chosen writes sRGB.
  if (!colourSpacesOf(next.format, next.bitDepth).includes(next.colourSpace)) next.colourSpace = 'SRGB';
  if (p.jpegQuality !== undefined) next.jpegQuality = clampInt(p.jpegQuality, 1, 100);
  // N2: the studio, the passes and the ZIP; a settings object of before has none of them.
  next.studio = normaliseStudio(next.studio, s.studio ?? DEFAULT_STUDIO);
  // V1: the variant; a settings object of before has none.
  next.variant = normaliseStudio(next.variant, s.variant ?? DEFAULT_VARIANT);
  next.passes = normalisePasses(next.passes, s.passes ?? NO_PASSES);
  next.zip = typeof next.zip === 'boolean' ? next.zip : (s.zip ?? false);
  // R1: the output templates; a settings object of before has none.
  next.outputs = normaliseOutputs(next.outputs, s.outputs ?? NO_OUTPUTS);
  // Engine.
  if (p.advanced !== undefined) {
    const a = { ...s.advanced, ...p.advanced };
    next.advanced = {
      maxBounces: a.maxBounces === null || a.maxBounces === undefined ? null : clampInt(a.maxBounces, 1, MAX_BOUNCES),
      clampIndirect: Math.max(0, Number.isFinite(a.clampIndirect) ? a.clampIndirect : 0),
      glassBounces: a.glassBounces === null || a.glassBounces === undefined || !Number.isFinite(a.glassBounces) ? null : a.glassBounces <= 0 ? 0 : clampInt(a.glassBounces, 1, MAX_GLASS_BOUNCES),
      seed: clampInt(a.seed, 0, 0xffffffff),
      denoise: DENOISE_MODES.includes(a.denoise) ? a.denoise : DEFAULT_ADVANCED.denoise,
      denoiseStrength: typeof a.denoiseStrength === 'number' && Number.isFinite(a.denoiseStrength) ? clampInt(a.denoiseStrength, 0, 100) : DEFAULT_ADVANCED.denoiseStrength,
      saveNoisy: a.saveNoisy === true,
      caustics: CAUSTICS_MODES.includes(a.caustics) ? a.caustics : DEFAULT_ADVANCED.caustics,
      causticsQuality: CAUSTICS_QUALITIES.includes(a.causticsQuality) ? a.causticsQuality : DEFAULT_ADVANCED.causticsQuality,
      denoiseGlass: typeof a.denoiseGlass === 'boolean' ? a.denoiseGlass : DEFAULT_ADVANCED.denoiseGlass,
      guiding: typeof a.guiding === 'boolean' ? a.guiding : null,
    };
  }
  // Animation.
  if (p.animation !== undefined) {
    const a = { ...s.animation, ...p.animation };
    const fps = clampInt(a.fps, 1, 120);
    // A new frame rate keeps the range where it was in time.
    const keepsRange = (p.animation.from === undefined || p.animation.from === s.animation.from) && (p.animation.to === undefined || p.animation.to === s.animation.to);
    const k = fps !== s.animation.fps && keepsRange ? fps / s.animation.fps : 1;
    const from = clampInt(k === 1 ? a.from : (a.from - 1) * k + 1, 1, 1_000_000);
    const to = Math.max(from, clampInt(k === 1 ? a.to : (a.to - 1) * k + 1, 1, 1_000_000));
    next.animation = {
      range: a.range === 'RANGE' ? 'RANGE' : 'ALL',
      rangeUnit: a.rangeUnit === 'SECONDS' ? 'SECONDS' : 'FRAMES',
      from,
      to,
      fps,
      output: VIDEO_AVAILABLE && a.output === 'VIDEO' ? 'VIDEO' : 'FRAMES',
      video: a.video === 'WEBM' ? 'WEBM' : 'MP4',
    };
  }
  // R2: the 360° viewer; a settings object of before has none.
  next.viewer = normaliseViewer(p.viewer, s.viewer ?? DEFAULT_VIEWER);
  // Y6: the line drawing's style; a settings object of before has none.
  next.lines = p.lines !== undefined ? normaliseLines(p.lines, s.lines ?? DEFAULT_LINE_STYLE) : (s.lines ?? DEFAULT_LINE_STYLE);
  // AI post-processing: merged into the current settings, then every control clamped (a slider drag is many patches).
  next.ai = normaliseAi(p.ai !== undefined ? { ...s.ai, ...p.ai } : s.ai, s.ai);
  // Plugins: the shape checked, the entries that did not change kept as they were (watchers compare by reference).
  next.plugins = p.plugins !== undefined ? normalisePlugins(p.plugins, s.plugins ?? NO_PLUGINS) : (s.plugins ?? NO_PLUGINS);
  // E5b-2: the render region; a settings object of before has none. The rectangle is kept inside the frame.
  next.region = p.region !== undefined ? normaliseRegion(p.region, s.region ?? DEFAULT_REGION) : (s.region ?? DEFAULT_REGION);
  if (next.mode !== 'ANIMATION' && next.mode !== 'VIEWER' && next.mode !== 'LINES') next.mode = 'IMAGE';
  return next;
}

// ------------------------------------------------------------------ jobs

/** E5b-2: the same region switched off (an animation and a viewer render the whole frame). */
function noRegion(r: RenderRegion | undefined): RenderRegion {
  return r && r.on ? { ...r, on: false } : (r ?? DEFAULT_REGION);
}

/**
 * The settings a job keeps: the camera resolved (an animation follows the camera track) and, N2, the studio resolved
 * (null: the scene as it is). An animation renders the scene as it is and writes no pass files, whatever the window says.
 */
function jobSettings(s: RenderSettings, camera: CameraId | null, studio: StudioRef | null = null, variant: VariantRef | null = null, page = false): RenderSettings {
  const base = { ...s, camera: camera ? { kind: 'ONE' as const, id: camera } : { kind: 'ACTIVE' as const } };
  // V1b: an animation has a variant as an image has; a studio it has not. Y1: the job of a product page keeps them all.
  const dressed: VariantChoice = variant ? { kind: 'ONE', id: variant.id, name: variant.name } : page && s.mode === 'VIEWER' ? s.variant : DEFAULT_VARIANT;
  if (s.mode === 'ANIMATION') return { ...base, studio: DEFAULT_STUDIO, variant: dressed, passes: NO_PASSES, outputs: NO_OUTPUTS, region: noRegion(s.region) };
  const image: RenderSettings = { ...base, studio: studio ? { kind: 'ONE', id: studio.id, name: studio.name } : DEFAULT_STUDIO, variant: dressed };
  if (s.mode !== 'VIEWER') return image;
  // R2: a viewer's pictures are its own format, 8 bits; it is one package, with nothing beside its pictures.
  return {
    ...image,
    format: s.viewer.picture,
    bitDepth: 8,
    // C3: pictures for a web page: sRGB, whatever the files of an image are written in.
    colourSpace: 'SRGB',
    transparent: s.viewer.transparent,
    passes: NO_PASSES,
    outputs: NO_OUTPUTS,
    region: noRegion(s.region),
    zip: false,
    advanced: s.advanced.saveNoisy ? { ...s.advanced, saveNoisy: false } : s.advanced,
    ai: s.ai.enabled ? { ...s.ai, enabled: false } : s.ai,
  };
}

/** V1: a variant of the product as a job names it: its id in the project and its name when the job was made. */
export interface VariantRef {
  id: string;
  name: string;
}

/** V1: the variant a job renders; null for the scene as it is. */
export function jobVariant(job: Pick<RenderJob, 'settings'>): VariantRef | null {
  const { variant } = job.settings;
  return variant?.kind === 'ONE' ? { id: variant.id, name: variant.name } : null;
}

/**
 * V1: the variants a choice stands for, in the project's order: the scene as it is (null), the one named (with its
 * name of now when the project still has it), or each of them (the scene as it is when the project has none).
 */
export function variantsOf(state: Pick<ProjectState, 'variants'>, choice: VariantChoice | undefined): (VariantRef | null)[] {
  if (!choice || choice.kind === 'CURRENT') return [null];
  const all = state.variants?.list ?? [];
  if (choice.kind === 'ONE') return [{ id: choice.id, name: all.find((v) => v.id === choice.id)?.name ?? choice.name }];
  return all.length > 0 ? all.map((v) => ({ id: v.id, name: v.name })) : [null];
}

/**
 * Y1: the variants of a product page, in the project's order: a 360° viewer set to one page, with every variant chosen
 * and the project holding two or more. Null: not a page, a viewer for each variant (or for the scene as it is).
 */
export function viewerPageVariants(state: Pick<ProjectState, 'variants'>, s: Pick<RenderSettings, 'mode' | 'viewer' | 'variant'>): VariantRef[] | null {
  if (s.mode !== 'VIEWER' || !s.viewer.page || s.variant?.kind !== 'ALL') return null;
  const list = variantsOf(state, s.variant).filter((v): v is VariantRef => v !== null);
  return list.length >= 2 ? list : null;
}

/**
 * N2: the saved studio a job renders in; null for the scene as it is (and always for an animation). N2b: with the hash
 * of the project's copy of it, when the job has one.
 */
export function jobStudio(job: Pick<RenderJob, 'settings'> & { studioCopy?: string }): StudioRef | null {
  const { studio, mode } = job.settings;
  if (mode === 'ANIMATION' || studio?.kind !== 'ONE') return null;
  return job.studioCopy ? { id: studio.id, name: studio.name, hash: job.studioCopy } : { id: studio.id, name: studio.name };
}

/** N2b: the refs with the hash of each snapshot worked out (once), so the jobs and the project's copies agree. */
function hashed(refs: readonly StudioRef[]): StudioRef[] {
  return refs.map((x) => (x.snapshot && !x.hash ? { ...x, hash: studioHash(x.snapshot) } : x));
}

/** N2b: the queue's copies with those of `looks` that some job of `jobs` names. */
function withCopies(list: readonly EmbeddedStudio[], jobs: readonly RenderJob[], looks: readonly StudioRef[]): EmbeddedStudio[] {
  let next = list as EmbeddedStudio[];
  for (const j of jobs) {
    const look = jobStudio(j);
    if (!look?.hash) continue;
    const ref = looks.find((x) => x.id === look.id && x.hash === look.hash && x.snapshot);
    if (ref?.snapshot) next = embedStudio(next, { ...ref.snapshot, id: ref.id, name: ref.snapshot.name }, look.hash);
  }
  return next;
}

/**
 * The studios a choice stands for, in the order given (`all`: every saved studio, as the caller lists them): the one
 * chosen, each of them, or null alone for the scene as it is. ALL with no studio saved is the scene as it is. An
 * animation has none (null alone).
 */
export function studiosOf(choice: StudioChoice | undefined, all: readonly StudioRef[], animation = false): (StudioRef | null)[] {
  if (animation || !choice || choice.kind === 'CURRENT') return [null];
  // N2b: the studio itself (and its hash) comes with the ref of `all` that names it, when there is one.
  const keep = (x: StudioRef, name = x.name): StudioRef => ({ id: x.id, name, ...(x.snapshot ? { snapshot: x.snapshot } : {}), ...(x.hash ? { hash: x.hash } : {}) });
  if (choice.kind === 'ONE') {
    const ref = all.find((x) => x.id === choice.id);
    return [ref ? keep(ref, choice.name) : { id: choice.id, name: choice.name }];
  }
  return all.length > 0 ? all.map((x) => keep(x)) : [null];
}

/** The camera a job renders through (null: the camera track of the timeline). */
export function jobCamera(job: RenderJob, state: ProjectState): CameraId | null {
  if (job.settings.mode === 'ANIMATION') return null;
  const c = job.settings.camera;
  if (c.kind === 'ONE' && state.camera.cameras[c.id]) return c.id;
  return state.camera.active;
}

/** The cameras a choice stands for, in the order of the project. */
export function camerasOf(state: ProjectState, choice: CameraChoice): CameraId[] {
  if (choice.kind === 'ALL') return Object.keys(state.camera.cameras);
  if (choice.kind === 'ONE' && state.camera.cameras[choice.id]) return [choice.id];
  return [state.camera.active];
}

/**
 * L9: the settings of a bake job: an image of the active camera in the window's quality (samples, finish, advanced),
 * written as a 32-bit linear OpenEXR at the bake's size, without alpha, passes, outputs, region, AI or ZIP. Its name is
 * `<project>_environment_<n>` (a bake saved as HDR changes the extension when it is written).
 */
export function bakeSettings(r: RenderSettings, bake: Pick<EnvBake, 'width' | 'height'>): RenderSettings {
  return {
    ...r,
    mode: 'IMAGE',
    name: '{project}_environment_{n}',
    showWhenDone: false,
    format: 'EXR',
    bitDepth: 32,
    colourSpace: 'SRGB',
    transparent: false,
    camera: { kind: 'ACTIVE' },
    studio: DEFAULT_STUDIO,
    variant: DEFAULT_VARIANT,
    passes: NO_PASSES,
    outputs: NO_OUTPUTS,
    region: noRegion(r.region),
    zip: false,
    width: bake.width,
    height: bake.height,
    aspectLock: false,
    aspect: bake.width / bake.height,
    advanced: r.advanced.saveNoisy ? { ...r.advanced, saveNoisy: false } : r.advanced,
    ai: r.ai.enabled ? { ...r.ai, enabled: false } : r.ai,
  };
}

function freshRuntime(): JobRuntime {
  return { status: 'QUEUED', progress: 0, startedAt: null, finishedAt: null, resultIds: [], error: null, frame: 0, frames: 0 };
}

/**
 * The settings of an image job for a camera (U13): the window's size is the active camera's, so a camera with
 * another aspect ratio (One camera, or each of All cameras) renders at the same width and its own height. A camera
 * with the window's ratio, an animation, or no camera: the settings as they are.
 */
function sizedFor(state: ProjectState, s: RenderSettings, camera: CameraId | null): RenderSettings {
  const cam = camera ? state.camera.cameras[camera] : undefined;
  const active = activeCamera(state);
  if (s.mode === 'ANIMATION' || !cam || !active) return s;
  const ratio = aspectRatio(cam);
  if (ratio === aspectRatio(active)) return s;
  return { ...s, ...sizeForWidth(s.width, ratio), aspect: ratio };
}

/**
 * The jobs a set of settings becomes: one per camera for "All cameras", one for an animation
 * (whatever the camera says: the camera track decides). Ids and render numbers continue the queue's.
 */
export function expandJobs(state: ProjectState, settings: RenderSettings, at: number, studios: readonly StudioRef[] = []): RenderJob[] {
  const r = state.render;
  const s = patchSettings(settings, {});
  const animation = s.mode === 'ANIMATION';
  const cams = animation ? [null] : camerasOf(state, s.camera);
  // N2, cameras × studios: every camera in each studio, camera by camera (so the files read in the order of the template).
  const looks = studiosOf(s.studio, studios, animation);
  const taken = r.queue.map((j) => j.id);
  // The jobs of one action share a ZIP when the settings ask for one; its id is the render number of the first.
  const zip = s.zip && s.mode !== 'VIEWER' ? `z${r.seq + 1}` : null;
  const jobs: RenderJob[] = [];
  // V1, × variants: every camera in each studio shows each variant.
  // Y1: one product page has them all in one job.
  const page = viewerPageVariants(state, s) !== null;
  const variants = page ? [null] : variantsOf(state, s.variant);
  // R1, × outputs: each of them for each output template (the last, so the files of one picture go together).
  const outputs = outputsOf(r.templates, s.outputs, s.mode !== 'IMAGE');
  const each = variants.flatMap((variant) => outputs.map((output) => ({ variant, output })));
  for (const cam of cams) {
    for (const look of looks) {
      for (const { variant, output } of each) {
        const id = nextId('j', taken);
        taken.push(id);
        // N2b: the job names the project's copy of its studio when the studio itself came with the ref.
        const copy = look?.hash ?? (look?.snapshot ? studioHash(look.snapshot) : undefined);
        jobs.push({ id, seq: r.seq + jobs.length + 1, settings: jobSettings(withTemplate(sizedFor(state, s, cam), output), cam, look, variant, page), createdAt: at, ...freshRuntime(), zip, ...(look && copy && look.snapshot ? { studioCopy: copy } : {}), ...(output ? { output } : {}) });
      }
    }
  }
  return jobs;
}

/** N2: how many jobs a Render of these settings makes: cameras × studios × variants (V1) × outputs (R1) (an animation is one per variant). */
export function batchSize(state: ProjectState, settings: RenderSettings, studios: readonly StudioRef[] = []): number {
  const animation = settings.mode === 'ANIMATION';
  return (animation ? 1 : camerasOf(state, settings.camera).length) * studiosOf(settings.studio, studios, animation).length * (viewerPageVariants(state, settings) ? 1 : variantsOf(state, settings.variant).length) * outputsOf(state.render.templates, settings.outputs, settings.mode !== 'IMAGE').length;
}

export type RenderAction =
  | ({ type: 'render/quality'; quality: QualityKey } & ActionBase)
  | ({ type: 'render/set'; patch: Partial<RenderSettings> } & ActionBase)
  /**
   * Adds the jobs of `settings` (default: the window's) first or last. `at`: now, in ms. `studios` (N2): the saved studios
   * "All studios" stands for, as the interface lists them (the library's, then the project's).
   */
  | ({ type: 'render/enqueue'; at: number; position: 'FIRST' | 'LAST'; settings?: RenderSettings; studios?: readonly StudioRef[] } & ActionBase)
  /** L9: a job that bakes the light setup to an environment (core/env-bake.ts `planBake`), last in the queue. */
  | ({ type: 'render/enqueueBake'; at: number; bake: EnvBake } & ActionBase)
  /**
   * Edit: new settings for a job that is not running; it waits in the queue again. `studios` (N2b): the saved studios
   * the window lists, with each studio itself, for a job moved to another studio (its copy goes into the project).
   */
  | ({ type: 'render/updateJob'; id: string; settings: RenderSettings; studios?: readonly StudioRef[] } & ActionBase)
  | ({ type: 'render/duplicateJob'; id: string; at: number } & ActionBase)
  | ({ type: 'render/removeJob'; id: string } & ActionBase)
  /** Moves a job to an index of the queue (drag to reorder). */
  | ({ type: 'render/moveJob'; id: string; to: number } & ActionBase)
  | ({ type: 'render/clearFinished' } & ActionBase)
  | ({ type: 'render/clearQueue' } & ActionBase)
  /**
   * R1: a template of the person's own, made from the one `from` names (its output and the rules it is checked against) or,
   * without it, from the window's size and format; it becomes the one chosen.
   */
  | ({ type: 'render/addTemplate'; name: string; from?: string } & ActionBase)
  | ({ type: 'render/setTemplate'; key: string; patch: Partial<OutputSpec & { name: string }> } & ActionBase)
  | ({ type: 'render/removeTemplate'; key: string } & ActionBase)
  /** Volatile: what a running job reports. */
  | ({ type: 'render/job'; id: string; patch: Partial<JobRuntime> } & ActionBase)
  /** Volatile: the job in flight. */
  | ({ type: 'render/running'; running: RenderProgress | null } & ActionBase);

const isFinished = (j: RenderJob) => j.status === 'DONE' || j.status === 'FAILED' || j.status === 'CANCELLED';

/**
 * `render/set`. An animation takes the patch as it is (its size is its own). An image takes the active camera's
 * aspect ratio as the rule of its size (U13): a width keeps and the height follows; with the lock closed the
 * other side of a typed one follows too; with it open, or when both sides come at once (a size preset), the
 * size is what was asked and the camera takes its ratio (a preset of the list when the size is exactly one,
 * else a custom one with the pixels). One action, so one undo entry restores both.
 */
function setSettings(state: ProjectState, patch: Partial<RenderSettings>): ProjectState {
  const r = state.render;
  const cam = activeCamera(state);
  if (!cam || (patch.mode ?? r.mode) === 'ANIMATION') return { ...state, render: { ...r, ...patchSettings(r, patch) } };
  const ratio = aspectRatio(cam);
  const { width, height, aspect: _aspect, ...rest } = patch;
  const next = patchSettings({ ...r, aspect: ratio }, rest);
  // The size the window has now, as the camera's ratio gives it (an animation's own size becomes an image's).
  const following = r.mode !== 'ANIMATION' && r.aspect === ratio;
  let size = following ? { width: r.width, height: r.height } : sizeForWidth(r.width, ratio);
  let aspect = cam.aspect;
  const asked = (w: number, h: number) => {
    size = { width: clampSize(w), height: clampSize(h) };
    if (!followsRatio(size.width, size.height, ratio)) aspect = aspectForSize(size.width, size.height);
  };
  if (width !== undefined && height !== undefined) asked(width, height);
  else if (width !== undefined || height !== undefined) {
    if (next.aspectLock) size = width !== undefined ? sizeForWidth(width, ratio) : sizeForHeight(height!, ratio);
    else asked(width ?? size.width, height ?? size.height);
  }
  const finalRatio = aspectRatio({ aspect });
  if (aspect !== cam.aspect) size = sizeForWidth(size.width, finalRatio);
  const camera = aspect === cam.aspect ? state.camera : { ...state.camera, cameras: { ...state.camera.cameras, [cam.id]: { ...cam, aspect } } };
  return { ...state, camera, render: { ...r, ...next, width: size.width, height: size.height, aspect: finalRatio } };
}

/**
 * An image's size follows the active camera's aspect ratio (U13): when the ratio the window's size follows is not
 * the camera's any more (another camera became active, its ratio changed, an undo, a project was opened, the
 * window came back from Animation) the width is kept and the height derived. An animation's size is its own. The
 * same state when it already follows (the check is one comparison, so it runs on every action).
 */
export function syncOutputSize(state: ProjectState): ProjectState {
  const r = state.render;
  if (r.mode === 'ANIMATION') return state;
  const cam = activeCamera(state);
  if (!cam) return state;
  const ratio = aspectRatio(cam);
  if (r.aspect === ratio) return state;
  const size = sizeForWidth(r.width, ratio);
  return { ...state, render: { ...r, width: size.width, height: size.height, aspect: ratio } };
}

export function reduceRender(state: ProjectState, action: RenderAction): ProjectState {
  const r = state.render;
  // N2b: the project keeps only the copies of studios that some job names.
  const withQueue = (queue: RenderJob[], extra: Partial<RenderState> = {}): ProjectState => ({ ...state, render: { ...r, ...extra, queue, studios: pruneEmbedded(extra.studios ?? r.studios ?? [], queue) } });
  switch (action.type) {
    case 'render/quality': {
      const q = QUALITY_PRESETS[action.quality];
      if (!q) return state;
      return { ...state, render: { ...r, ...patchSettings(r, { quality: action.quality, maxSamples: q.samples }) } };
    }
    case 'render/set':
      return setSettings(state, action.patch);
    case 'render/enqueue': {
      const looks = hashed(action.studios ?? []);
      const jobs = expandJobs(state, action.settings ?? settingsOf(r), action.at, looks);
      if (jobs.length === 0) return state;
      const queue = action.position === 'FIRST' ? [...jobs, ...r.queue] : [...r.queue, ...jobs];
      // N2b: the studios of the new jobs go into the project with them (one undo entry takes both away).
      return withQueue(queue, { seq: r.seq + jobs.length, studios: withCopies(r.studios ?? [], jobs, looks) });
    }
    case 'render/enqueueBake': {
      const id = nextId('j', r.queue.map((j) => j.id));
      const job: RenderJob = { id, seq: r.seq + 1, settings: bakeSettings(r, action.bake), createdAt: action.at, ...freshRuntime(), zip: null, bake: action.bake };
      return withQueue([...r.queue, job], { seq: r.seq + 1 });
    }
    case 'render/updateJob': {
      const job = r.queue.find((j) => j.id === action.id);
      if (!job || job.status === 'RUNNING') return state;
      const s = patchSettings(action.settings, {});
      const cam = s.mode === 'ANIMATION' ? null : camerasOf(state, s.camera.kind === 'ALL' ? job.settings.camera : s.camera)[0];
      // One job is one studio: "All studios" in an edit keeps the job's own (as All cameras does with its camera).
      const own = jobStudio(job);
      const looks = hashed(action.studios ?? []);
      const look = s.studio.kind === 'ALL' ? own : studiosOf(s.studio, looks, s.mode === 'ANIMATION')[0];
      // V1: one job is one variant: "All variants" in an edit keeps the job's own.
      // Y1: a product page is one job for all of them.
      const page = viewerPageVariants(state, s) !== null;
      const variant = page ? null : s.variant.kind === 'ALL' ? jobVariant(job) : variantsOf(state, s.variant)[0];
      // R1: one job is one output: the same template keeps the job's copy of it, another one is copied now, none is the
      // draft's own size and file.
      const key = s.mode !== 'IMAGE' ? undefined : s.outputs.keys[0];
      const output = key === undefined ? null : job.output?.key === key ? job.output : resolveTemplate(r.templates, key);
      const settings = jobSettings(withTemplate(s, output), cam, look, variant, page);
      // N2b: the same studio keeps the job's copy (the copy wins: an edit does not swap it for the library's); another
      // one, or a job of before N2b without a copy, takes a copy of the studio the window brings, if it brings it.
      const keeps = !!look && !!own && look.id === own.id && !!findEmbedded(r.studios, own.id, job.studioCopy);
      const copy = !look ? undefined : keeps ? job.studioCopy : look.snapshot ? (look.hash ?? studioHash(look.snapshot)) : undefined;
      // Asking for a ZIP in an edit puts the job in a group of its own; not asking leaves its group.
      const zip = settings.zip ? (job.zip ?? `z${job.seq}`) : null;
      const queue = r.queue.map((j) => {
        if (j.id !== action.id) return j;
        const { studioCopy: _drop, output: _was, ...rest } = j;
        return { ...rest, settings, zip, status: 'QUEUED' as const, progress: 0, error: null, startedAt: null, finishedAt: null, frame: 0, frames: 0, ...(copy ? { studioCopy: copy } : {}), ...(output ? { output } : {}) };
      });
      const studios = copy && !keeps && look ? withCopies(r.studios ?? [], queue.filter((j) => j.id === action.id), [{ ...look, hash: copy }]) : (r.studios ?? []);
      return withQueue(queue, { studios });
    }
    case 'render/duplicateJob': {
      const i = r.queue.findIndex((j) => j.id === action.id);
      if (i < 0) return state;
      const id = nextId('j', r.queue.map((j) => j.id));
      // A copy starts a ZIP of its own when its settings ask for one (the group of the original may be written already).
      const copy: RenderJob = { ...r.queue[i], id, seq: r.seq + 1, createdAt: action.at, ...freshRuntime(), zip: r.queue[i].settings.zip ? `z${r.seq + 1}` : null };
      const queue = [...r.queue];
      queue.splice(i + 1, 0, copy);
      return withQueue(queue, { seq: r.seq + 1 });
    }
    case 'render/removeJob':
      return r.queue.some((j) => j.id === action.id) ? withQueue(r.queue.filter((j) => j.id !== action.id)) : state;
    case 'render/moveJob': {
      const i = r.queue.findIndex((j) => j.id === action.id);
      if (i < 0) return state;
      const to = Math.max(0, Math.min(r.queue.length - 1, Math.round(action.to)));
      if (to === i) return state;
      const queue = [...r.queue];
      const [job] = queue.splice(i, 1);
      queue.splice(to, 0, job);
      return withQueue(queue);
    }
    case 'render/clearFinished':
      return r.queue.some(isFinished) ? withQueue(r.queue.filter((j) => !isFinished(j))) : state;
    case 'render/clearQueue':
      return r.queue.some((j) => j.status !== 'RUNNING') ? withQueue(r.queue.filter((j) => j.status === 'RUNNING')) : state;
    case 'render/addTemplate': {
      const from = action.from ? resolveTemplate(r.templates, action.from) : specOfWindow(r);
      if (!from) return state;
      const made = addTemplate(r.templates, action.name, from);
      return made.key ? { ...state, render: { ...r, templates: made.list, outputs: { ...r.outputs, keys: [made.key] } } } : state;
    }
    case 'render/setTemplate': {
      const templates = patchTemplate(r.templates, action.key, action.patch);
      return templates === r.templates ? state : { ...state, render: { ...r, templates } };
    }
    case 'render/removeTemplate': {
      if (!r.templates.some((x) => x.key === action.key)) return state;
      const keys = r.outputs.keys.filter((k) => k !== action.key);
      return { ...state, render: { ...r, templates: r.templates.filter((x) => x.key !== action.key), outputs: normaliseOutputs({ keys }, r.outputs) } };
    }
    case 'render/job': {
      let changed = false;
      const queue = r.queue.map((j) => {
        if (j.id !== action.id) return j;
        const next = { ...j, ...action.patch };
        changed = RUNTIME_KEYS.some((k) => next[k] !== j[k]);
        return changed ? next : j;
      });
      return changed ? withQueue(queue) : state;
    }
    case 'render/running':
      return { ...state, render: { ...r, running: action.running } };
    default:
      return state;
  }
}

/**
 * The render block of a history snapshot with the runtime of the present: jobs that still exist
 * keep their current status, progress and results; a job that comes back with the snapshot was
 * not running any more (it waits again); the job in flight stays what it is.
 */
export function carryRuntime(snapshot: RenderState, current: RenderState): RenderState {
  if (snapshot.queue === current.queue && snapshot.running === current.running) return snapshot;
  const now = new Map(current.queue.map((j) => [j.id, j]));
  let changed = snapshot.running !== current.running;
  const queue = snapshot.queue.map((j) => {
    const c = now.get(j.id);
    if (c) {
      if (RUNTIME_KEYS.every((k) => j[k] === c[k])) return j;
      changed = true;
      const rt: Partial<JobRuntime> = {};
      for (const k of RUNTIME_KEYS) (rt as Record<string, unknown>)[k] = c[k];
      return { ...j, ...rt };
    }
    if (j.status !== 'RUNNING') return j;
    changed = true;
    return { ...j, status: 'QUEUED' as const, progress: 0, startedAt: null, frame: 0 };
  });
  return changed ? { ...snapshot, queue, running: current.running } : snapshot;
}

// ------------------------------------------------------------------ animation output

/** Frames of a timeline of `seconds` at `fps` (at least one: a still timeline is one frame). */
export function timelineFrames(seconds: number, fps: number): number {
  return Math.max(1, Math.round(Math.max(0, seconds) * Math.max(1, fps)));
}

/** First and last frame (1-based, inclusive) an animation output renders, for a timeline of `seconds`. */
export function frameRange(a: AnimationOutput, seconds: number): { first: number; last: number; count: number } {
  const total = timelineFrames(seconds, a.fps);
  const first = a.range === 'RANGE' ? Math.max(1, Math.round(a.from)) : 1;
  const last = a.range === 'RANGE' ? Math.max(first, Math.round(a.to)) : total;
  return { first, last, count: last - first + 1 };
}

/** The instant of a frame (frame 1 is t = 0). */
export function frameTime(frame: number, fps: number): number {
  return (frame - 1) / Math.max(1, fps);
}

// ------------------------------------------------------------------ estimate

/**
 * Seconds a job of these settings would take on this machine, from the measured throughput of the
 * engine (pixel-samples per second), for `frames` frames; null when nothing was measured and the
 * budget is in samples. A time budget is its own estimate. Never an invented number.
 */
export function estimateSeconds(s: RenderSettings, pixelSamplesPerSecond: number | null, frames = 1): number | null {
  const bySamples = pixelSamplesPerSecond && pixelSamplesPerSecond > 0 ? (s.maxSamples * s.width * s.height) / pixelSamplesPerSecond : null;
  let perFrame: number | null;
  if (s.finishBy === 'TIME') perFrame = s.maxSeconds;
  else if (s.finishBy === 'FIRST') perFrame = bySamples === null ? null : Math.min(bySamples, s.maxSeconds);
  // E10: by noise it takes what the image needs: the engine says it from its passes (UI.md §2.7), nothing before.
  else if (s.finishBy === 'NOISE') perFrame = null;
  else perFrame = bySamples;
  return perFrame === null ? null : perFrame * Math.max(1, frames);
}

/** Samples a time budget would reach on this machine, or null without a measurement. */
export function estimateSamples(s: RenderSettings, pixelSamplesPerSecond: number | null): number | null {
  if (!pixelSamplesPerSecond || pixelSamplesPerSecond <= 0) return null;
  return Math.max(1, Math.floor((pixelSamplesPerSecond * s.maxSeconds) / (s.width * s.height)));
}

// ------------------------------------------------------------------ migration

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);
const bool = (v: unknown): boolean | undefined => (typeof v === 'boolean' ? v : undefined);
const oneOf = <T extends string>(v: unknown, list: readonly T[]): T | undefined => (typeof v === 'string' && (list as readonly string[]).includes(v) ? (v as T) : undefined);
const QUALITIES: readonly RenderQuality[] = ['DRAFT', 'PREVIEW', 'FINAL', 'CUSTOM'];
const STATUSES: readonly JobStatus[] = ['QUEUED', 'RUNNING', 'DONE', 'FAILED', 'CANCELLED'];
const HASH_RE = /^[0-9a-f]{64}$/;

/**
 * N2b: the copies of studios of a render block, by their shape only (a hash, and a studio with its id and name); each
 * once. What is inside a studio is the project file's to check (io/project.ts), as for the project's own blocks. A
 * block of before N2b has none.
 */
function migrateStudios(raw: unknown): EmbeddedStudio[] {
  if (!Array.isArray(raw)) return [];
  const out: EmbeddedStudio[] = [];
  for (const e of raw) {
    if (!isObj(e) || typeof e.hash !== 'string' || !HASH_RE.test(e.hash) || !isObj(e.studio)) continue;
    const st = e.studio;
    if (typeof st.id !== 'string' || st.id === '' || typeof st.name !== 'string') continue;
    if (findEmbedded(out, st.id, e.hash)) continue;
    out.push({ hash: e.hash, studio: st as unknown as SavedStudio });
  }
  return out;
}

function defined<T extends object>(o: T): Partial<T> {
  const out: Partial<T> = {};
  for (const [k, v] of Object.entries(o)) if (v !== undefined) (out as Record<string, unknown>)[k] = v;
  return out;
}

/** Settings from anything that looks like them (a U1 render block, a U5 one, a U5 job's settings). */
function migrateSettings(raw: Record<string, unknown>, base: RenderSettings): RenderSettings {
  const dest = isObj(raw.destination) && raw.destination.kind === 'FOLDER' && typeof raw.destination.id === 'string'
    ? { kind: 'FOLDER' as const, id: raw.destination.id, name: str(raw.destination.name) ?? '' }
    : isObj(raw.destination)
      ? { kind: 'DOWNLOADS' as const }
      : undefined;
  let camera: CameraChoice | undefined;
  if (isObj(raw.camera)) {
    if (raw.camera.kind === 'ALL') camera = { kind: 'ALL' };
    else if (raw.camera.kind === 'ONE' && typeof raw.camera.id === 'string') camera = { kind: 'ONE', id: raw.camera.id };
    else camera = { kind: 'ACTIVE' };
  } else if (typeof raw.camera === 'string') camera = { kind: 'ONE', id: raw.camera }; // U1 jobs: a camera id
  const adv = isObj(raw.advanced) ? raw.advanced : null;
  const anim = isObj(raw.animation) ? raw.animation : null;
  const width = num(raw.width);
  const height = num(raw.height);
  const maxSeconds = num(raw.maxSeconds);
  const patch: Partial<RenderSettings> = defined({
    mode: oneOf<RenderMode>(raw.mode, ['IMAGE', 'ANIMATION', 'VIEWER', 'LINES']),
    name: str(raw.name),
    destination: dest,
    showWhenDone: bool(raw.showWhenDone),
    format: oneOf<OutputFormat>(raw.format, ['PNG', 'JPEG', 'EXR', 'TIFF', 'DNG']),
    bitDepth: raw.bitDepth === 32 ? (32 as const) : raw.bitDepth === 16 ? (16 as const) : raw.bitDepth === 8 ? (8 as const) : undefined,
    jpegQuality: num(raw.jpegQuality),
    // C3: before it every file was sRGB.
    colourSpace: oneOf<ColourSpace>(raw.colourSpace, COLOUR_SPACES),
    transparent: bool(raw.transparent),
    camera,
    // N2: before it there was no studio choice, no passes and no ZIP: the scene as it is, none, one file each.
    studio: isObj(raw.studio) ? normaliseStudio(raw.studio, DEFAULT_STUDIO) : undefined,
    // V1: before it there was no variant choice: the scene as it is.
    variant: isObj(raw.variant) ? normaliseStudio(raw.variant, DEFAULT_VARIANT) : undefined,
    passes: isObj(raw.passes) ? normalisePasses(raw.passes, NO_PASSES) : undefined,
    zip: bool(raw.zip),
    // R1: before it there were no output templates.
    outputs: isObj(raw.outputs) ? normaliseOutputs(raw.outputs, NO_OUTPUTS) : undefined,
    aspectLock: bool(raw.aspectLock),
    dpi: num(raw.dpi),
    printUnit: oneOf<PrintUnit>(raw.printUnit, PRINT_UNITS),
    // Before X4 the block was `{ enabled }` only: the patch merges it into the defaults and clamps every control.
    ai: isObj(raw.ai) ? (raw.ai as unknown as AiSettings) : undefined,
    // Before P6 there were no plugins: the patch keeps `{}`.
    plugins: isObj(raw.plugins) ? (raw.plugins as unknown as PluginsSettings) : undefined,
    // E5b-2: before it there was no region.
    region: isObj(raw.region) ? normaliseRegion(raw.region, DEFAULT_REGION) : undefined,
    // U1 had no finishBy: its budget was the samples or the time, whichever came first (0 s: no time limit).
    finishBy: oneOf<FinishBy>(raw.finishBy, FINISH_BYS) ?? (raw.finishBy === undefined && maxSeconds !== undefined ? (maxSeconds > 0 ? 'FIRST' : 'SAMPLES') : undefined),
    // E10: before it there was no Finish by Noise, nor its threshold.
    noiseThreshold: num(raw.noiseThreshold),
    quality: oneOf(raw.quality, QUALITIES),
    maxSamples: num(raw.maxSamples),
    maxSeconds: maxSeconds !== undefined && maxSeconds > 0 ? maxSeconds : undefined,
    // Before E5b-1 the block had no denoise or caustics: the defaults (denoise both ways, caustics automatic).
    advanced: adv
      ? {
          maxBounces: adv.maxBounces === null ? null : (num(adv.maxBounces) ?? null),
          clampIndirect: num(adv.clampIndirect) ?? 0,
          // E14: a project saved before it has no glass bounces: it renders as it did, with one counter (0). Explicit: only a
          // new project (DEFAULT_ADVANCED) has them on.
          glassBounces: adv.glassBounces === null ? null : (num(adv.glassBounces) ?? 0),
          seed: num(adv.seed) ?? 0,
          denoise: oneOf<DenoiseMode>(adv.denoise, DENOISE_MODES) ?? DEFAULT_ADVANCED.denoise,
          // U11b: a project of before has no strength: all of the filter.
          denoiseStrength: num(adv.denoiseStrength) !== undefined ? clampInt(num(adv.denoiseStrength)!, 0, 100) : DEFAULT_ADVANCED.denoiseStrength,
          saveNoisy: bool(adv.saveNoisy) ?? false,
          caustics: oneOf<CausticsMode>(adv.caustics, CAUSTICS_MODES) ?? DEFAULT_ADVANCED.caustics,
          causticsQuality: oneOf<CausticsQuality>(adv.causticsQuality, CAUSTICS_QUALITIES) ?? DEFAULT_ADVANCED.causticsQuality,
          // E15: a project saved before it has no guides through glass: its denoiser is guided as it was. Explicit: only a new
          // project (DEFAULT_ADVANCED) has them on.
          denoiseGlass: bool(adv.denoiseGlass) ?? false,
          // K5: a project saved before it has no guiding: it renders as it did, unguided. Explicit (null, the scene type's
          // choice): only a new project (DEFAULT_ADVANCED) has it.
          guiding: adv.guiding === null ? null : (bool(adv.guiding) ?? false),
        }
      : // E14, E15, K5: a settings block of before even Advanced renders as it did.
        { ...DEFAULT_ADVANCED, glassBounces: 0, denoiseGlass: false, guiding: false },
    animation: anim
      ? {
          range: oneOf<'ALL' | 'RANGE'>(anim.range, ['ALL', 'RANGE']) ?? 'ALL',
          rangeUnit: oneOf<'FRAMES' | 'SECONDS'>(anim.rangeUnit, ['FRAMES', 'SECONDS']) ?? 'FRAMES',
          from: num(anim.from) ?? 1,
          to: num(anim.to) ?? 1,
          fps: num(anim.fps) ?? base.animation.fps,
          output: oneOf<'VIDEO' | 'FRAMES'>(anim.output, ['VIDEO', 'FRAMES']) ?? 'FRAMES',
          video: oneOf<VideoCodec>(anim.video, ['MP4', 'WEBM']) ?? 'MP4',
        }
      : undefined,
    // Before R2 there was no viewer: the defaults (the patch checks every field).
    viewer: isObj(raw.viewer) ? (raw.viewer as unknown as ViewerOutput) : undefined,
    // Before Y6 there were no line drawings: the defaults.
    lines: isObj(raw.lines) ? (raw.lines as unknown as LineStyle) : undefined,
  });
  // The quality goes with its samples: set both together so the tier is not lost to "custom".
  const quality = patch.quality;
  delete patch.quality;
  let s = patchSettings({ ...base, ...(quality ? { quality } : {}) }, patch);
  // The size as it was (both sides at once: no aspect lock applies), with its own ratio.
  if (width !== undefined || height !== undefined) s = patchSettings(s, { width: width ?? s.width, height: height ?? s.height });
  if (num(raw.aspect) !== undefined && s.aspectLock) s = { ...s, aspect: num(raw.aspect)! };
  return s;
}

/** A job from a U1 job (flat fields) or a U5 one; null when it has no id. */
function migrateJob(raw: unknown, index: number): RenderJob | null {
  if (!isObj(raw) || typeof raw.id !== 'string') return null;
  const base = defaultRenderSettings();
  const settings = migrateSettings(isObj(raw.settings) ? raw.settings : raw, base);
  // Nothing runs after a load: a job that was running waits again.
  let status = oneOf(raw.status, STATUSES) ?? 'QUEUED';
  if (status === 'RUNNING') status = 'QUEUED';
  // R1: the template the job was made for; a damaged one leaves the job with its settings' own size and file.
  const output = settings.mode === 'ANIMATION' ? undefined : sanitizeJobOutput(raw.output);
  // L9: a bake keeps its own record (and its settings as they are: a bake is an image of its own size).
  const bake = sanitizeEnvBake(raw.bake);
  const resultIds = Array.isArray(raw.resultIds) ? raw.resultIds.filter((x): x is string => typeof x === 'string') : [];
  return {
    id: raw.id,
    seq: Math.max(1, Math.round(num(raw.seq) ?? index + 1)),
    settings: jobSettings(output ? settings : withTemplate(settings, null), settings.mode === 'ANIMATION' ? null : settings.camera.kind === 'ONE' ? settings.camera.id : null, settings.studio.kind === 'ONE' ? { id: settings.studio.id, name: settings.studio.name } : null, settings.variant?.kind === 'ONE' ? { id: settings.variant.id, name: settings.variant.name } : null, settings.mode === 'VIEWER' && settings.viewer.page && settings.variant?.kind === 'ALL'),
    zip: settings.zip ? (str(raw.zip) ?? `z${Math.max(1, Math.round(num(raw.seq) ?? index + 1))}`) : null,
    // N2b: the hash of its studio's copy (a job of before N2b, or of the scene as it is, has none).
    ...(settings.mode !== 'ANIMATION' && settings.studio.kind === 'ONE' && typeof raw.studioCopy === 'string' && HASH_RE.test(raw.studioCopy) ? { studioCopy: raw.studioCopy } : {}),
    ...(output ? { output } : {}),
    ...(bake ? { bake } : {}),
    status,
    progress: status === 'DONE' ? 1 : status === 'QUEUED' ? 0 : Math.max(0, Math.min(1, num(raw.progress) ?? 0)),
    createdAt: num(raw.createdAt) ?? 0,
    startedAt: status === 'QUEUED' ? null : (num(raw.startedAt) ?? null),
    finishedAt: num(raw.finishedAt) ?? null,
    resultIds,
    error: str(raw.error) ?? null,
    frame: status === 'QUEUED' ? 0 : Math.max(0, Math.round(num(raw.frame) ?? 0)),
    frames: Math.max(0, Math.round(num(raw.frames) ?? 0)),
  };
}

/**
 * Any persisted render block to the current shape: the U1 one (`quality`, `width`, `height`,
 * `maxSamples`, `maxSeconds`, `format`, `transparent`, a queue of flat jobs), a U5 one (unchanged
 * but for nothing running after a load), or garbage (the defaults). Pure and idempotent.
 */
export function migrateRender(raw: unknown): RenderState {
  const base = defaultRenderState();
  // E14, E15: no render block at all is a project of before them (a new project is never loaded this way): one counter for
  // the glass, and the denoiser guided as it was (the first hit).
  if (!isObj(raw)) return { ...base, advanced: { ...base.advanced, glassBounces: 0, denoiseGlass: false, guiding: false } };
  const settings = migrateSettings(raw, defaultRenderSettings());
  const seen = new Set<string>();
  const queue: RenderJob[] = [];
  if (Array.isArray(raw.queue)) {
    raw.queue.forEach((j, i) => {
      const job = migrateJob(j, i);
      if (job && !seen.has(job.id)) {
        seen.add(job.id);
        queue.push(job);
      }
    });
  }
  const seq = Math.max(Math.round(num(raw.seq) ?? 0), ...queue.map((j) => j.seq), 0);
  return { ...settings, queue, running: null, seq, studios: pruneEmbedded(migrateStudios(raw.studios), queue), templates: sanitizeTemplates(raw.templates) };
}
