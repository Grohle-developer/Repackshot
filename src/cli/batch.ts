// The queue on the command line (phase E8): what Render does with cameras × studios × variants and with an animation's
// frames, planned with the application's own code (core/render.ts `expandJobs`, ui/render-queue.ts `jobFrames`,
// `jobFileNames`, `jobProjectOf`), so the images, their frames and their names are those the queue makes. Nothing is
// rendered here and nothing touches the file system: main.ts writes the scenes and runs `rt`.

import { totalDuration } from '../core/animation';
import type { CameraId } from '../core/camera';
import { embedStudio, studioHash } from '../core/job-studios';
import { emptyLibrary } from '../core/library';
import { NO_OUTPUTS } from '../core/outputs';
import { NO_PASSES } from '../core/pass-files';
import { expandJobs, jobCamera, timelineFrames, settingsOf, type RenderJob, type RenderSettings, type StudioChoice, type StudioRef } from '../core/render';
import type { ProjectState } from '../core/store';
import { coreJobFileNames, jobFrames, jobProjectOf, jobWords } from '../core/render-jobs';
import { resolveCameras } from './project-job';

/** `--frames`: `a-b`, `a` (that one frame) or `a-` (to the last), 1-based and inclusive, as the render window's range. */
export function parseFrames(text: string): { from: number; to: number | null } {
  const m = /^\s*(\d+)\s*(?:(-)\s*(\d*))?\s*$/.exec(text);
  if (!m) throw new Error(`frames are FIRST-LAST, like 10-20, or FIRST- to the end, or one number (got "${text}")`);
  const from = Number(m[1]);
  const to = m[2] === undefined ? from : m[3] === '' ? null : Number(m[3]);
  if (from < 1 || (to !== null && to < from)) throw new Error(`frames start at 1 and the last is not before the first (got "${text}")`);
  return { from, to };
}

/** What the batch is asked for. */
export interface BatchRequest {
  /** `all`, a camera's name or id; none: the active camera. */
  camera?: string;
  /** `all`, a studio's name or id; none: the scene as it is. */
  studio?: string;
  /** `all`, a variant's name or id; none: the look the project was saved with. */
  variant?: string;
  /** Frames of the project's timeline instead of images. */
  animation?: boolean;
  frames?: { from: number; to: number | null };
  fps?: number;
  /** The name template (default: the project's own). */
  name?: string;
  /** The render number of the first image (default: the project's next). */
  firstNumber?: number;
  width?: number;
  height?: number;
  samples?: number;
  seconds?: number;
  transparent?: boolean;
  /** The pass files of each image (images only, as in the render window). */
  passes?: RenderSettings['passes'];
  date?: Date;
}

/** One image of a batch. */
export interface BatchImage {
  job: RenderJob;
  /** The project this image renders: the job's studio and variant on. */
  project: ProjectState;
  /** The camera, or null for an animation (the timeline's camera track decides). */
  camera: CameraId | null;
  /** 1-based frame of an animation; null for a still. */
  frame: number | null;
  /** The instant of the frame, in seconds. */
  time: number | undefined;
  /** The file's name, from the template. */
  name: string;
}

export interface BatchPlan {
  images: BatchImage[];
  /** What the command line does not do as the application does, in words. */
  notes: string[];
}

/** The saved studios a batch can use: the project's copies (what a queue in the application embedded), then its own saved ones. */
export function projectStudios(state: ProjectState): StudioRef[] {
  const copies = state.render.studios.map((e) => ({ id: e.studio.id, name: e.studio.name, snapshot: e.studio, hash: e.hash }));
  const own = state.studio.saved.filter((x) => !copies.some((c) => c.id === x.id)).map((x) => ({ id: x.id, name: x.name, snapshot: x, hash: studioHash(x) }));
  return [...copies, ...own];
}

function studioChoice(refs: readonly StudioRef[], selection: string | undefined): StudioChoice {
  if (!selection) return { kind: 'CURRENT' };
  if (selection.toLowerCase() === 'all') {
    if (refs.length === 0) throw new Error('the project has no saved studios (those a queue of the application kept inside it)');
    return { kind: 'ALL' };
  }
  const want = selection.toLowerCase();
  const hit = refs.find((x) => x.id.toLowerCase() === want) ?? refs.find((x) => x.name.toLowerCase() === want);
  if (!hit) throw new Error(refs.length === 0 ? `no studio "${selection}": the project has none saved` : `no studio "${selection}"; the project has: ${refs.map((x) => x.name).join(', ')}`);
  return { kind: 'ONE', id: hit.id, name: hit.name };
}

function variantChoice(state: ProjectState, selection: string | undefined): StudioChoice {
  if (!selection) return { kind: 'CURRENT' };
  const list = state.variants.list;
  if (selection.toLowerCase() === 'all') {
    if (list.length === 0) throw new Error('the project has no variants');
    return { kind: 'ALL' };
  }
  const want = selection.toLowerCase();
  const hit = list.find((v) => v.id.toLowerCase() === want) ?? list.find((v) => v.name.toLowerCase() === want);
  if (!hit) throw new Error(list.length === 0 ? `no variant "${selection}": the project has none` : `no variant "${selection}"; the project has: ${list.map((v) => v.name).join(', ')}`);
  return { kind: 'ONE', id: hit.id, name: hit.name };
}

/**
 * The images a batch writes, in the order the queue renders them, each with the file name the template gives it. With
 * `animation`, one job per variant, each of every frame of its range (the timeline's, or `frames`).
 */
export function planBatch(project: ProjectState, req: BatchRequest = {}): BatchPlan {
  const notes: string[] = [];
  const refs = projectStudios(project);
  // The project's own copies of the studios the jobs name, so each job finds its studio as in the application (N2b).
  const state: ProjectState = {
    ...project,
    render: { ...project.render, studios: refs.reduce((list, x) => (x.snapshot ? embedStudio(list, x.snapshot, x.hash) : list), project.render.studios), ...(req.firstNumber !== undefined ? { seq: req.firstNumber - 1 } : {}) },
  };
  const base = settingsOf(state.render);
  const animation = req.animation === true;
  if (animation && req.studio) notes.push('an animation renders the scene as it is: --studio is ignored (as the render window does)');
  const camera = req.camera ? (req.camera.toLowerCase() === 'all' ? ({ kind: 'ALL' } as const) : ({ kind: 'ONE', id: resolveCameras(state, req.camera)[0].id } as const)) : ({ kind: 'ACTIVE' } as const);
  const a = base.animation;
  const settings: RenderSettings = {
    ...base,
    mode: animation ? 'ANIMATION' : 'IMAGE',
    name: req.name ?? base.name,
    camera,
    studio: animation ? { kind: 'CURRENT' } : studioChoice(refs, req.studio),
    variant: variantChoice(state, req.variant),
    // The window's outputs, region and ZIP are the application's: the command line renders each image as it is.
    outputs: NO_OUTPUTS,
    zip: false,
    passes: animation ? NO_PASSES : (req.passes ?? NO_PASSES),
    ...(req.width !== undefined && req.height !== undefined ? { width: req.width, height: req.height, aspect: req.width / req.height } : {}),
    ...(req.samples !== undefined ? { maxSamples: req.samples } : {}),
    ...(req.seconds !== undefined ? { maxSeconds: req.seconds } : {}),
    ...(req.transparent ? { transparent: true } : {}),
    // JPEG has no encoder outside the browser: the images are PNG, with the names the template gives.
    ...(base.format === 'JPEG' ? { format: 'PNG' as const } : {}),
    animation: {
      ...a,
      fps: req.fps ?? a.fps,
      range: req.frames ? 'RANGE' : 'ALL',
      ...(req.frames ? { from: req.frames.from, to: req.frames.to ?? Math.max(req.frames.from, timelineFrames(totalDuration(state), req.fps ?? a.fps)) } : {}),
      output: 'FRAMES',
    },
  };
  if (base.format === 'JPEG') notes.push('JPEG is not written by the command line: the images are PNG');
  if (animation && a.output === 'VIDEO') notes.push('the frames are written as images: the video encoders are the browser\'s (WebCodecs), so no MP4 or WebM is made here');
  const date = req.date ?? new Date();
  const jobs = expandJobs(state, settings, date.getTime(), refs);
  const images: BatchImage[] = [];
  for (const job of jobs) {
    const dressed = jobProjectOf(state, emptyLibrary(), job, jobWords);
    const names = coreJobFileNames(state, job, date, jobWords);
    const frames = jobFrames(state, job.settings);
    frames.forEach((f, k) => images.push({ job, project: dressed, camera: jobCamera(job, dressed), frame: f.n, time: f.time, name: names[k] }));
  }
  if (animation && totalDuration(state) <= 0) notes.push('the project has no animation: its timeline is one still frame');
  return { images, notes };
}
