// The render queue at work (UI.md §2.5, §2.7, SPEC §3.8): jobs run one after
// another, always with the path tracer (`services.renderFrame`, never the
// preview), each image saved where its settings say and kept in the results
// history. *Render* runs only the jobs it just put first ("render just this
// one"); *Start queue* runs every waiting job in order; *Pause* stops now (the
// engine is free at once) and the job in progress waits again (a render cannot
// resume halfway); what it had rendered so far is saved apart (`<name>-partial`,
// in the results history when it is the job's first frame), so the work is not
// lost. *Resume* goes on with what was paused. Pausing and resuming
// are taken at once, even while the stopped job is still winding down: a
// Resume pressed then is not lost, it carries on in the same loop.
//
// Status and progress go through volatile store actions (`render/job`,
// `render/running`), throttled, so they never reach the undo history. If the
// running job leaves the queue (removed, or an undo took it away) its render
// is stopped.
//
// AI post-processing (X3c): after the engine's image is saved, a job with the
// AI on posts it to the pipeline. On the desktop the source is the render the
// launcher kept with its linear image and passes (`RENDER`), and the AI's image
// comes back as the render's light and is written with the render's own
// exposure and curve, so a PNG of 16 bits or an EXR stays one; elsewhere the
// saved picture and three.js passes go along (`INLINE`). While it runs, the
// job's progress is the pipeline's, tile by tile. Stopping or pausing it then
// keeps the engine's image in the history: only the AI's is lost.
//
// Variants (X4b): a job with N variants is still one render; the AI step then
// posts it N times with consecutive seeds (seed, seed + 1…), the model kept
// loaded and the launcher's kept render reused, and saves each image under its
// own name (`_AI`, `_AI_2`…) with its own report. Stopping in the middle keeps
// the render and the variants already finished. The prompt is Settings' system
// prompt, the scene's and the job's own, fitted to the model (src/ai/prompt.ts).
//
// Plugins (P6 decision 9): a plugin switched on for render jobs (its `jobs` in
// the job's settings) takes every image the job renders, after the engine's is
// saved: a still with the seed set (seed0), and each frame of an animation with
// its own, seed0 + the frame's index in the animation (`frameControls`), so its
// grain is drawn again on every frame. Its image is saved next to the engine's
// (`<name>_<plugin>.png`); the first one is also kept in the history, with its
// provenance (seed0 and the rule). A plugin that is not installed, or fails,
// leaves the engine's images as they are and says so once.
//
// Batches (N2): a job may carry a saved studio (`settings.studio`, cameras × studios): the studio is put on a copy of
// the project (core/lighting.ts `restoreStudio`, keeping the job's camera) and that copy is what the engine renders;
// the open project is never touched. A job may also ask for passes (alpha, depth, normals, part id): the engine renders
// them with the image and the frame comes back with their files (`FrameResult.extras`), saved beside it under its name
// plus `_<pass>`. The jobs one Render or Add to queue made share a ZIP when the settings say so (`job.zip`): their files
// are kept in memory instead of saved, and the ZIP is written, with our own writer, when the last of them ends (done,
// failed, stopped or removed); if the ZIP cannot be made the files are saved one by one, so nothing is lost. A job with a
// studio does not go through the AI (its passes are drawn from the open project).
//
// The studio travels with the project (N2b): a job keeps a copy of its studio in the project (`render.studios`), made
// when the job was, and renders in that copy whatever the library holds now (core/job-studios.ts `resolveStudio`); a
// job of before N2b, without one, looks its studio up in the library as then, and fails with the reason without it.
//
// Focus stacking (O5): an image of a camera with its stack on is several renders, one per shot, merged by the engine's
// port into the one image the rest of the job sees (`FrameRequest.stack`); the shots are worked out here, from the camera
// and the product as they are when the job starts (core/focus-stack.ts `stackPlan`). With Keep the shots each one is saved
// (`<name>_shot01`…) as soon as it is done, so a stopped stack keeps them. An animation takes one shot a frame, a 360° viewer (R2) one a view.
//
// Output templates (R1): a job with one (`job.output`) renders a copy of the project whose camera is framed on the product
// for that image (core/output-frame.ts), and its result keeps what the finished image does not meet of the template.
//
// 360° viewer (R2): a job of mode VIEWER renders the product from every view of its rings (core/viewer-views.ts: a copy of
// the project turned for each, in its studio and with its variant when it has them), one after another like an
// animation's frames, and packs them with the page that shows them into one ZIP and, when it fits, one HTML file. Its
// pictures are kept in memory until the last one; a stopped viewer writes nothing. With the automatic exposure, every
// view has the exposure the first one was metered at, so the product does not flicker as it turns.
//
// Live view (U14): a job that runs while the live view shows it (a click on
// its row: `ui.liveView`) gets pictures of its render as it accumulates
// (`liveTap`: at most every LIVE_FRAME_MS, only while the view shows it and
// the page is visible), kept in `ui.liveFrame`; when it ends with a result,
// the view becomes the results viewer of that result.

import { playheadPose, shotFadeAt, totalDuration } from '../core/animation';
import { bakedFromOf, bakeState } from '../core/env-bake';
import { focusStackOf, isStackPlan, shotName, stackPlan } from '../core/focus-stack';
import { restoreStudio } from '../core/lighting';
import { findItem, savedStudioOf, type Library } from '../core/library';
import { resolveStudio } from '../core/job-studios';
import { activeVariant, applyVariant, variantById } from '../core/variants';
import type { AiPostProgress, AiPostRequest } from '../core/ai';
import { aiFileName, pipelineOf, variantSettings } from '../core/ai-post';
import { FrameCadence, liveBox } from '../core/live-frame';
import { outputFileName, zipFileName, type NameValues } from '../core/name-template';
import { fillOf, isCropped, projectForOutput, type OutputFraming } from '../core/output-frame';
import { checkOutput, type OutputIssue } from '../core/outputs';
import { regionActive } from '../core/region';
import { formatExtension, frameRange, frameTime, jobCamera, jobStudio, jobVariant, needsDisplayCopy, videoExtension, videoLabel, viewerPageVariants, type Destination, type JobRuntime, type JobStatus, type RenderJob, type RenderProgress, type RenderSettings, type StudioRef } from '../core/render';
import { autoExposure } from '../core/image-passes';
import { SINGLE_HTML_MAX } from '../core/viewer-output';
import { isStillView, variantSwatch, viewerPlan } from '../core/viewer-page';
import { viewerStates, type ViewerView } from '../core/viewer-views';
import { controlsFor, frameControls, seedProvenance, type PluginLabel, type PluginManifest, type PluginRenderSettings } from '../core/plugins';
import type { AiResultInfo, ResultMeta } from '../core/results';
import type { ProjectState } from '../core/store';
import { promptContext } from './ai-query';
import { cameraName, dyn, studioLabel } from './names';
import { pluginImageFile, recordPluginResult } from './plugin-results';
import type { FrameRequest, FrameResult, VideoWriterPort } from './ports';
import { outputIssueText } from './output-text';
import type { Ctx } from './reactive';
import type { ViewerDone } from './ui-state';
import { formatNumber, getLang, L, lbl, t, tIn } from './strings';

interface Runner {
  /** IDLE: not started; ALL: every waiting job; ONLY: Render's jobs; PAUSED: stopped by Pause, waiting for Resume. */
  mode: 'IDLE' | 'ALL' | 'ONLY' | 'PAUSED';
  /** Jobs Render asked for, in ONLY mode. */
  only: Set<string>;
  /** What Resume goes on with after a Pause. */
  resume: { mode: 'ALL' | 'ONLY'; only: string[] } | null;
  current: { id: string; abort: AbortController; why: 'PAUSE' | 'STOP' | 'GONE' | null } | null;
  loop: Promise<void> | null;
  unsubscribe: (() => void) | null;
}

const runners = new WeakMap<object, Runner>();

function runnerOf(ctx: Ctx): Runner {
  let r = runners.get(ctx.store);
  if (!r) {
    r = { mode: 'IDLE', only: new Set(), resume: null, current: null, loop: null, unsubscribe: null };
    runners.set(ctx.store, r);
  }
  return r;
}

/** A job of the queue is being rendered. */
export function isRendering(ctx: Ctx): boolean {
  return runnerOf(ctx).current !== null;
}

export function queueMode(ctx: Ctx): Runner['mode'] {
  return runnerOf(ctx).mode;
}

/**
 * Values of the name tokens for a job, now. `{studio}` is the saved studio of a batch job (N2) and, for any other, the
 * product type's name, as before.
 */
export function nameValues(state: ProjectState, job: Pick<RenderJob, 'seq' | 'settings' | 'output'>, cameraId: string | null, n = job.seq, date = new Date()): NameValues {
  const lang = state.meta.lang;
  const cam = cameraId ? state.camera.cameras[cameraId] : state.camera.cameras[state.camera.active];
  return {
    project: state.meta.name || tIn(lang, 'app.untitled'),
    camera: cameraName(state, cam, lang),
    studio: jobStudio(job)?.name ?? studioLabel(state.studio.preset, state.studio.customPreset)[lang],
    // V1: the job's variant; for the scene as it is, the variant it shows, if it shows one.
    variant: jobVariant(job)?.name ?? (job.settings.variant?.kind === 'ALL' ? tIn(lang, 'variants.allLooks') : null) ?? state.variants.list.find((v) => v.id === activeVariant(state))?.name ?? tIn(lang, 'variants.currentLook'),
    // R1: the output template of the job; without one, its size.
    output: job.output?.label[lang] ?? `${job.settings.width}x${job.settings.height}`,
    date,
    n,
  };
}

/** The frames a job writes: one image, every frame of its range (1-based) with its instant, or (R2) every view of a viewer. */
export function jobFrames(state: ProjectState, settings: RenderSettings): { n: number | null; time: number | undefined; view?: ViewerView; variant?: number }[] {
  if (settings.mode === 'VIEWER') {
    const c = settings.camera;
    const cam = (c.kind === 'ONE' && state.camera.cameras[c.id]) || state.camera.cameras[state.camera.active];
    // Y1: a product page has the views of each variant (its still is its first view's picture).
    return viewerPlan(cam, settings.viewer, viewerPageVariants(state, settings)?.length ?? 0).map((it, k) => ({ n: k + 1, time: undefined, view: it.view, variant: it.variant }));
  }
  if (settings.mode !== 'ANIMATION') return [{ n: null, time: undefined }];
  const a = settings.animation;
  const range = frameRange(a, totalDuration(state));
  const out: { n: number | null; time: number | undefined }[] = [];
  for (let f = range.first; f <= range.last; f++) out.push({ n: f, time: frameTime(f, a.fps) });
  return out;
}

/** N1: a job writes one encoded video (an animation output as video), not a frame sequence. */
export function isVideoJob(s: Pick<RenderSettings, 'mode' | 'animation'>): boolean {
  return s.mode === 'ANIMATION' && s.animation.output === 'VIDEO';
}

/** The file names a job writes, in order (images: one; animations: `…_0001.png` and on; a video: one `.webm` or `.mp4`). */
export function jobFileNames(state: ProjectState, job: RenderJob, date = new Date()): string[] {
  const cam = jobCamera(job, state);
  // N1: a video is one file, numbered like an image (its render number).
  if (isVideoJob(job.settings)) return [outputFileName(job.settings.name, nameValues(state, job, cam, job.seq, date), videoExtension(job.settings.animation.video))];
  // R2: a viewer is one package (its single HTML file, when there is one, has the same name).
  if (job.settings.mode === 'VIEWER') return [outputFileName(`${job.settings.name}_360`, nameValues(state, job, cam, job.seq, date), 'zip')];
  const ext = formatExtension(job.settings.format);
  return jobFrames(state, job.settings).map((f) =>
    f.n === null ? outputFileName(job.settings.name, nameValues(state, job, cam, job.seq, date), ext) : outputFileName(job.settings.name, nameValues(state, job, cam, f.n, date), ext, true),
  );
}

/** A small JPEG of an image for the queue and the history ('' when the browser cannot decode it). */
/** A small JPEG (data URL) of an image file, for the queue and the history; '' where it cannot be drawn. */
export async function thumbnailOf(blob: Blob): Promise<string> {
  try {
    if (typeof createImageBitmap !== 'function' || typeof document === 'undefined') return '';
    const bmp = await createImageBitmap(blob);
    const w = 192;
    const h = Math.max(1, Math.round((bmp.height / bmp.width) * w));
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const g = c.getContext('2d')!;
    // Transparent images over the checker grey of the viewport, so they read in both themes.
    g.fillStyle = '#808080';
    g.fillRect(0, 0, w, h);
    g.drawImage(bmp, 0, 0, w, h);
    bmp.close?.();
    return c.toDataURL('image/jpeg', 0.8);
  } catch {
    return '';
  }
}

let resultSeq = 0;
/** A new result id. */
/**
 * WS2: the project's identity, given the first time something is rendered from it: what its results are filed under.
 * It is not an edit: no undo step, and the project is as saved as it was (the next save writes it).
 */
export function ensureProjectId(ctx: Ctx): string {
  const have = ctx.store.get().meta.id;
  if (have) return have;
  const id = `p${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8).padEnd(6, '0')}`;
  ctx.store.dispatch({ type: 'meta/id', id });
  return ctx.store.get().meta.id ?? id;
}

export function resultId(now: number): string {
  return `r${now.toString(36)}${(++resultSeq).toString(36)}`;
}

function patchJob(ctx: Ctx, id: string, patch: Partial<JobRuntime>): void {
  ctx.store.dispatch({ type: 'render/job', id, patch });
}

const abortError = (): DOMException => new DOMException('aborted', 'AbortError');

/** One variant the AI step made (X4b): its image (null when the guard rejected it: the engine's stays) and its record. */
export interface AiVariantDone {
  blob: Blob | null;
  info: AiResultInfo;
}

/** Where the AI step is: the pipeline's progress of the variant in flight, and which variant of how many (X4b). */
export type AiStepProgress = AiPostProgress & { variant: number; variants: number };

/**
 * The AI post-processing of a finished image (AI-POST.md §4, §7): the engine's image has been saved already and
 * stays the result's own; the service gets the render the launcher kept (`RENDER`, desktop) or a copy of the
 * picture with the passes of its camera (`INLINE`), and what it makes is saved next to it (`…_AI.png`) and kept in
 * the history with the guard's report. With N variants (X4b) the same source is posted N times with consecutive
 * seeds, each image saved under its own name (`…_AI_2.png`…) with its own report; `done` gets each variant as it
 * ends, so a caller stopped in the middle keeps the ones finished. Never throws but for an abort: when the AI cannot
 * run, or fails, the person is told and what was finished (maybe nothing) is all there is. A REJECTED report keeps
 * the report (the viewer words it) and no image of its own: the delivered image is the engine's, unchanged.
 * `measure` hears the seconds each finished request took, measured around it.
 */
export async function aiStep(
  ctx: Ctx,
  s: RenderSettings,
  out: FrameResult,
  cam: string | null,
  fileName: string,
  signal: AbortSignal,
  onProgress: (p: AiStepProgress) => void = () => undefined,
  done: AiVariantDone[] = [],
  measure: (seconds: number) => void = () => undefined,
  save: (name: string, blob: Blob) => Promise<unknown> = (n, b) => ctx.services.files.save(s.destination, n, b),
  /** V1b: the project the image shows, when it is not the open one (a job with a variant). */
  shown: ProjectState | null = null,
): Promise<AiVariantDone[] | null> {
  const port = ctx.services.ai;
  if (!port) return null;
  const variants = Math.max(1, Math.round(s.ai.variants ?? 1));
  const skipped = (reason: string) => {
    ctx.ui.toast(done.length > 0 ? t('render.aiVariantFailed', { i: done.length + 1, n: variants, reason }) : t('render.aiSkipped', { reason }));
    return done.length > 0 ? done : null;
  };
  try {
    const status = await port.service.status();
    if (!status.available) return skipped(t(dyn(`rw.aiWhy.${status.reason ?? 'NOT_BUILT'}`)));
    const st = shown ?? ctx.store.get();
    const pipeline = pipelineOf(s.ai);
    // Settings' system prompt, the scene's and the job's own (when the model takes one), fitted to the model.
    const pc = promptContext(ctx.ui.get(), status);
    const text = port.scenePrompt(st, pipeline, { system: pc.system, caps: pc.caps });
    const materials = port.materials(st, cam);
    const kept = out.renderId !== undefined && (await port.renderSource());
    // V1b: the passes of the page are drawn from the open project: without the launcher's own, a variant is not posted.
    if (shown && !kept) return skipped(t('render.aiVariantPasses'));
    let source: AiPostRequest['source'];
    if (kept) source = { kind: 'RENDER', renderId: out.renderId! };
    else {
      const [image, passes] = await Promise.all([port.decode(out.display ?? out.file), port.passes({ width: out.width, height: out.height, camera: cam })]);
      source = { kind: 'INLINE', image, passes };
    }
    const opts = { format: s.format, bitDepth: s.bitDepth, jpegQuality: s.jpegQuality, colourSpace: s.colourSpace, dpi: s.dpi, transparent: s.transparent, ...(kept && out.tone ? { tone: out.tone } : {}) };
    for (let v = done.length + 1; v <= variants; v++) {
      if (signal.aborted) throw abortError();
      // Each variant is one request with its own seed; the source (the kept render, or the decoded picture) is the same.
      const t0 = performance.now();
      const result = await port.service.post(
        { source, settings: variantSettings(pipeline, v), prompt: text.prompt, negative: text.negative, modelKey: status.activeModel ?? '', materials },
        (p) => onProgress({ ...p, fraction: (v - 1 + Math.max(0, Math.min(1, p.fraction))) / variants, variant: v, variants }),
        signal,
      );
      if (signal.aborted) throw abortError();
      measure(Math.max(0, (performance.now() - t0) / 1000));
      const name = aiFileName(fileName, v);
      if (result.report.verdict === 'REJECTED') {
        ctx.ui.toast(variants > 1 ? t('render.aiVariantRejected', { i: v, n: variants }) : t('render.aiRejected'));
        done.push({ blob: null, info: { name, thumb: '', bytes: 0, report: result.report } });
        continue;
      }
      const blob = await port.encode(result.image, opts);
      await save(name, blob);
      // Browsers do not show EXR, TIFF or DNG: the thumbnail comes from an 8-bit picture of the same image (as the engine's does).
      const shown = needsDisplayCopy(s.format) ? await port.encode(result.image, { ...opts, format: 'PNG', bitDepth: 8, colourSpace: 'SRGB' }) : blob;
      done.push({ blob, info: { name, thumb: await thumbnailOf(shown), bytes: blob.size, report: result.report } });
    }
    return done;
  } catch (err) {
    if (signal.aborted || (err instanceof Error && err.name === 'AbortError')) throw err;
    return skipped(err instanceof Error ? err.message : String(err));
  }
}

/**
 * Stores a result in the history and in the interface's list (evicted ones leave both). `ai`: the image the AI
 * post-processing made (its first variant); `aiMore`: variants 2 and on (X4b), null for one the guard rejected.
 */
export async function recordResult(ctx: Ctx, meta: ResultMeta, out: FrameResult, ai: Blob | null = null, aiMore: readonly (Blob | null)[] = []): Promise<void> {
  let evicted: string[] = [];
  try {
    evicted = await (aiMore.length > 0 ? ctx.services.results.add(meta, out.file, out.display, ai, aiMore) : ctx.services.results.add(meta, out.file, out.display, ai));
  } catch (err) {
    console.warn(`results history: ${err instanceof Error ? err.message : String(err)}`);
  }
  const gone = new Set(evicted);
  ctx.ui.set({ results: [meta, ...ctx.ui.get().results.filter((r) => r.id !== meta.id && !gone.has(r.id))] });
}

/** The file name of a render stopped before its budget: `-partial` before the extension. */
export function partialName(name: string): string {
  const dot = name.lastIndexOf('.');
  const slash = Math.max(name.lastIndexOf('/'), name.lastIndexOf('\\'));
  return dot > slash && dot > 0 ? `${name.slice(0, dot)}-partial${name.slice(dot)}` : `${name}-partial`;
}

/** The file name of a render's image before denoise (E5b-1): `-noisy` before the extension. */
export function noisyName(name: string): string {
  const dot = name.lastIndexOf('.');
  const slash = Math.max(name.lastIndexOf('/'), name.lastIndexOf('\\'));
  return dot > slash && dot > 0 ? `${name.slice(0, dot)}-noisy${name.slice(dot)}` : `${name}-noisy`;
}

/** A plugin a job goes through (decision 9): its kept settings, and its manifest when it is installed and opens. */
interface JobPlugin {
  id: string;
  entry: PluginRenderSettings;
  manifest: PluginManifest | null;
  recipeName: PluginLabel | null | undefined;
  failed: boolean;
}

/** The plugins switched on for render jobs in `s`, in the order the settings keep them. */
export function jobPlugins(ctx: Ctx, s: RenderSettings): JobPlugin[] {
  if (!ctx.services.plugins) return [];
  const installed = ctx.ui.get().plugins?.installed ?? [];
  return Object.entries(s.plugins ?? {})
    .filter(([, e]) => e.jobs === true)
    .map(([id, entry]) => {
      const m = installed.find((p) => p.id === id)?.manifest ?? null;
      return { id, entry, manifest: m && m.slots.includes('render.plugins') ? m : null, recipeName: undefined, failed: false };
    });
}

/**
 * One image of a job through the plugins switched on for jobs (decision 9): frame `frame` of the animation (0 for a
 * still) with its seed, saved next to the engine's; the job's first image (`first`, the result just kept) is also
 * kept in the history with its provenance. Returns the names it saved. A failure is said once per plugin and job.
 */
async function pluginsStep(ctx: Ctx, s: RenderSettings, plugins: JobPlugin[], out: FrameResult, name: string, frame: number, first: ResultMeta | null, signal: AbortSignal): Promise<string[]> {
  const port = ctx.services.plugins;
  const saved: string[] = [];
  if (!port) return saved;
  for (const p of plugins) {
    if (p.failed) continue;
    const label = p.manifest ? p.manifest.name : { en: p.id, es: p.id };
    const skip = (reason: string) => {
      p.failed = true;
      ctx.ui.toast(t('render.pluginSkipped', { plugin: lbl(label), name, reason }));
    };
    if (!p.manifest) {
      skip(t('render.pluginMissing'));
      continue;
    }
    try {
      const seed0 = controlsFor(p.manifest, p.entry.controls);
      const controls = frameControls(p.manifest, seed0, frame);
      const run = await port.runImage({ plugin: p.id, file: out.file, display: out.display, recipe: p.entry.recipe, controls }, signal);
      if (signal.aborted) throw new DOMException('aborted', 'AbortError');
      if (first) {
        if (p.recipeName === undefined) p.recipeName = p.entry.recipe ? ((await port.presets(p.id).catch(() => null))?.presets.find((x) => x.id === p.entry.recipe)?.name ?? null) : null;
        const kept = await recordPluginResult(ctx, { source: first, run, manifest: p.manifest, recipe: p.entry.recipe, recipeName: p.recipeName, controls, seed: seedProvenance(p.manifest, seed0, frame) });
        saved.push(kept.name);
      } else {
        const file = await pluginImageFile(ctx, run, name, s.format, s.dpi, p.id);
        await ctx.services.files.save(s.destination, file.name, file.blob);
        saved.push(file.name);
      }
    } catch (err) {
      if (signal.aborted || (err instanceof Error && err.name === 'AbortError')) throw err;
      skip(err instanceof Error ? err.message : String(err));
    }
  }
  return saved;
}

/** The page is in a background tab (no live picture is wanted there). */
const pageHidden = (): boolean => typeof document !== 'undefined' && document.visibilityState === 'hidden';

/**
 * U14: what a job's frame requests ask the live view with (`FrameRequest.frameBox`, `onFrame`): a box while the live
 * view shows job `jobId` and a picture is due by the cadence, null otherwise; the pictures go to `ui.liveFrame`, unless
 * the view moved on while one was being made.
 */
export function liveTap(ctx: Ctx, jobId: string, now: () => number = Date.now): Required<Pick<FrameRequest, 'frameBox' | 'onFrame'>> {
  const cadence = new FrameCadence(now);
  // The opening of the view the last picture was for (each `watchJob` is a new one; a new size is not) and the image
  // it was made of (the launcher's pass; none: any image is new).
  let seen: number | null = null;
  let taken: number | undefined;
  return {
    frameBox: (image) => {
      const v = ctx.ui.get().liveView;
      const on = v !== null && v.jobId === jobId && !pageHidden();
      // Opened again (or on this job again): its picture at once, of the image there is.
      if (on && v.opened !== seen) {
        cadence.reset();
        taken = undefined;
      }
      seen = on ? v.opened : null;
      if (!on || !cadence.due() || (image !== undefined && image === taken)) return null;
      cadence.mark();
      taken = image;
      return liveBox(v.box);
    },
    onFrame: (frame) => {
      if (ctx.ui.get().liveView?.jobId !== jobId) return;
      ctx.ui.set({ liveFrame: { jobId, frame } });
    },
  };
}

// ------------------------------------------------------------------ batches (N2): studios and the ZIP

/** The saved studio with this id: the library's (the Studios tab) or one an older project kept inside itself. */
export function savedStudioOfId(ctx: Ctx, id: string): ReturnType<typeof savedStudioOf> | null {
  const item = findItem(ctx.ui.get().library, 'studio', id);
  if (item) return savedStudioOf(item);
  return ctx.store.get().studio.saved.find((x) => x.id === id) ?? null;
}

/**
 * The saved studios a batch can use, in the order the window lists them: the library's, then the project's own (older
 * files). With `snapshots` (N2b, to make jobs) each brings the studio itself, so the project keeps a copy of it.
 */
export function studioRefs(ctx: Ctx, opts: { snapshots?: boolean } = {}): StudioRef[] {
  const items = ctx.ui.get().library.studios;
  const saved = ctx.store.get().studio.saved;
  const lib = items.map((x) => (opts.snapshots ? { id: x.id, name: x.name, snapshot: savedStudioOf(x) } : { id: x.id, name: x.name }));
  const own = saved.filter((x) => !lib.some((l) => l.id === x.id)).map((x) => (opts.snapshots ? { id: x.id, name: x.name, snapshot: x } : { id: x.id, name: x.name }));
  return [...lib, ...own];
}

/** N2b: the refs a Render or an edit of these settings brings to the store: the studios it uses, each with the studio itself. */
export function studiosForJobs(ctx: Ctx, settings: Pick<RenderSettings, 'studio' | 'mode'>): StudioRef[] {
  if (settings.mode === 'ANIMATION' || settings.studio.kind === 'CURRENT') return [];
  const all = studioRefs(ctx, { snapshots: true });
  const one = settings.studio;
  return one.kind === 'ALL' ? all : all.filter((x) => x.id === one.id);
}

/**
 * The project a job renders: the open one, or, for a job with a saved studio, a copy with the studio on and the job's
 * camera kept. The studio is the project's copy of it (N2b), else the library's, else an older project's own. V1: and
 * for a job with a variant of the product, a copy with the variant applied (over the studio, when it has both).
 */
export function jobProject(ctx: Ctx, job: RenderJob): ProjectState {
  return jobProjectOf(ctx.store.get(), ctx.ui.get().library, job);
}

/** `jobProject` on plain data: the project and the library it looks studios up in (the command line has no interface). */
export function jobProjectOf(project: ProjectState, library: Library, job: RenderJob): ProjectState {
  const look = jobStudio(job);
  let state = project;
  if (look) {
    const found = resolveStudio(state, library, look.id, look.hash);
    if (!found) throw new Error(t('render.studioMissing', { name: look.name }));
    state = restoreStudio(state, found.studio, { camera: false });
  }
  const variant = jobVariant(job);
  if (variant) {
    const v = variantById(state, variant.id);
    // A variant deleted since the job was made: the job says so, it does not render another look in its name.
    if (!v) throw new Error(t('render.variantMissing', { name: variant.name }));
    state = applyVariant(state, v);
  }
  return state;
}

/**
 * R1: the project of a job and, when it has an output template, how the product stands in its image: the camera of the
 * copy framed on the product as the job's look has it (the variant and the studio are on it already).
 */
export function jobScene(ctx: Ctx, job: RenderJob): { project: ProjectState; framing: OutputFraming | null } {
  const project = jobProject(ctx, job);
  const cam = jobCamera(job, project);
  if (!job.output || !cam) return { project, framing: null };
  const out = projectForOutput(project, cam, job.output, job.settings.outputs);
  return { project: out.state, framing: out.framing };
}

/** R1: what the finished image of a job does not meet of its template. */
function outputIssues(job: RenderJob, framing: OutputFraming, out: FrameResult): OutputIssue[] {
  const t = job.output!;
  return checkOutput(t, {
    width: out.width,
    height: out.height,
    format: job.settings.format,
    background: t.background,
    shadow: framing.shadow,
    fill: framing.box ? fillOf(framing.box) : null,
    cropped: framing.box !== null && isCropped(framing.box),
    unframed: framing.unframed,
    offWhite: out.measured?.offWhite ?? null,
    bytes: out.file.size,
  });
}

/** The files of a ZIP waiting for the last job of its group. */
interface Bundle {
  entries: { name: string; data: Blob }[];
  destination: Destination;
  project: string;
  seqs: number[];
}

interface Bundles {
  groups: Map<string, Bundle>;
  /** Watching the queue while files wait: a group with no job left to run is written. */
  unwatch: (() => void) | null;
  /** The write in progress, if any: a call that comes meanwhile waits for it (and makes it look once more). */
  running: Promise<void> | null;
  again: boolean;
}

const bundleStores = new WeakMap<object, Bundles>();

function bundlesOf(ctx: Ctx): Bundles {
  let b = bundleStores.get(ctx.store);
  if (!b) {
    b = { groups: new Map(), unwatch: null, running: null, again: false };
    bundleStores.set(ctx.store, b);
  }
  return b;
}

/** How many files wait in ZIPs that are not written yet (the interface can say so). */
export function pendingZipFiles(ctx: Ctx): number {
  let n = 0;
  for (const g of bundlesOf(ctx).groups.values()) n += g.entries.length;
  return n;
}

/**
 * Saves a file of a job: straight to its destination, or, when the job belongs to a ZIP group, into the group's bundle
 * (the ZIP is written when the last job of the group ends). Resolves where the file will be: a folder or a download.
 */
export async function saveOutput(ctx: Ctx, job: RenderJob, name: string, blob: Blob): Promise<'FOLDER' | 'DOWNLOAD'> {
  const dest = job.settings.destination;
  if (!job.zip || !ctx.services.archive) return ctx.services.files.save(dest, name, blob);
  const stores = bundlesOf(ctx);
  let b = stores.groups.get(job.zip);
  if (!b) {
    const st = ctx.store.get();
    b = { entries: [], destination: dest, project: st.meta.name || tIn(st.meta.lang, 'app.untitled'), seqs: [] };
    stores.groups.set(job.zip, b);
    stores.unwatch ??= ctx.store.subscribe(() => void flushIdleZips(ctx));
  }
  b.entries.push({ name, data: blob });
  if (!b.seqs.includes(job.seq)) b.seqs.push(job.seq);
  return dest.kind === 'FOLDER' ? 'FOLDER' : 'DOWNLOAD';
}

/** Writes one bundle: the ZIP, or, if it cannot be made, its files one by one. Never throws. */
async function writeBundle(ctx: Ctx, b: Bundle): Promise<void> {
  const files = ctx.services.files;
  try {
    const archive = ctx.services.archive;
    if (!archive) throw new Error('no archive service');
    const blob = await archive.zip(b.entries);
    const name = zipFileName(b.project, b.seqs);
    await files.save(b.destination, name, blob);
    ctx.ui.toast(b.destination.kind === 'FOLDER' ? t('render.zipFolder', { name, n: b.entries.length, folder: b.destination.name }) : t('render.zipSaved', { name, n: b.entries.length }));
  } catch (err) {
    ctx.ui.toast(t('render.zipFailed', { reason: err instanceof Error ? err.message : String(err) }));
    for (const e of b.entries) {
      try {
        await files.save(b.destination, e.name, e.data);
      } catch (inner) {
        console.warn(`could not save ${e.name}: ${inner instanceof Error ? inner.message : String(inner)}`);
      }
    }
  }
}

/**
 * Writes the ZIP of every group that has files and no job left to run (a job waiting or running keeps its group open; a
 * job that ended, was stopped, failed or left the queue does not). Called when a job ends and on every change of the
 * queue while files wait, so removing the last waiting job of a batch (or undoing its Add) writes what the others made.
 */
export function flushIdleZips(ctx: Ctx): Promise<void> {
  const stores = bundlesOf(ctx);
  if (stores.running) {
    stores.again = true;
    return stores.running;
  }
  // Started on the next tick, so `running` is set before the body can end (a body that has nothing to write would
  // otherwise leave a finished promise there for good).
  const run = Promise.resolve().then(async () => {
    try {
      do {
        stores.again = false;
        for (;;) {
          const queue = ctx.store.get().render.queue;
          const ready = [...stores.groups].find(([id]) => !queue.some((j) => j.zip === id && (j.status === 'QUEUED' || j.status === 'RUNNING')));
          if (!ready) break;
          stores.groups.delete(ready[0]);
          await writeBundle(ctx, ready[1]);
        }
      } while (stores.again);
    } finally {
      stores.running = null;
      if (stores.groups.size === 0) {
        stores.unwatch?.();
        stores.unwatch = null;
      }
    }
  });
  stores.running = run;
  return run;
}

/**
 * Renders one job: every frame with the path tracer, each saved under its name where the job
 * says, the first image kept in the history. Throws an AbortError when stopped.
 */
export async function runJob(ctx: Ctx, job: RenderJob, signal: AbortSignal, now: () => number = Date.now): Promise<{ resultIds: string[]; names: string[]; extras: number; shots: number; viewer?: ViewerDone }> {
  // L9: a bake of the light setup to an environment is its own kind of job.
  if (job.bake) return runBake(ctx, job, signal, now);
  const state = ctx.store.get();
  const s = job.settings;
  const cam = jobCamera(job, state);
  const frames = jobFrames(state, s);
  const date = new Date(now());
  const names = jobFileNames(state, job, date);
  const total = frames.length;
  const anim = s.mode === 'ANIMATION';
  // R2: a 360° viewer: many views of one image, one package at the end.
  const viewer = s.mode === 'VIEWER';
  const many = anim || viewer;
  // N1: a video: every frame goes to the browser's encoder and the job saves one file at the end.
  const video = isVideoJob(s);
  patchJob(ctx, job.id, { status: 'RUNNING', progress: 0, startedAt: now(), finishedAt: null, error: null, frame: 0, frames: many ? total : 0 });
  // N2: the project the job renders (a saved studio on a copy; the open project is not touched) and where its files go.
  const look = jobStudio(job);
  // R1: with an output template, also its framing: the camera of the copy, never the project's.
  const { project, framing } = jobScene(ctx, job);
  // V1: a job with a variant of the product renders its copy too.
  const own = jobVariant(job) !== null;
  const save = (name: string, blob: Blob) => saveOutput(ctx, job, name, blob);
  // WS2: the results are filed under the project they were rendered from.
  const projectId = ensureProjectId(ctx);
  // WS2: a video's first frame as the result recorded it, to keep the finished video in its place.
  let videoFirst: { meta: ResultMeta; picture: Blob } | null = null;
  // R2: the views as they are rendered, all from the project as it was when the job began.
  // Y1: a product page: every variant in this one job, each turned on its own copy of the project.
  const page = viewerPageVariants(state, s);
  if (viewer && s.viewer.page && s.variant.kind === 'ALL' && !page) throw new Error(t('render.pageNeedsVariants'));
  const pageProducts = page?.map((ref) => {
    const v = variantById(project, ref.id);
    // A variant deleted since the job was made: the job says so, it does not leave it out of the page.
    if (!v) throw new Error(t('render.variantMissing', { name: ref.name }));
    return { ref, variant: v, project: applyVariant(project, v) };
  });
  const turning = viewer && cam ? (pageProducts ? pageProducts.map((x) => viewerStates(x.project, cam, s.viewer)) : [viewerStates(project, cam, s.viewer)]) : null;
  // The pictures of each variant (a plain viewer has the one) and its still; the exposure each was metered at.
  const pictures: Blob[][] = [];
  const stills: Blob[] = [];
  const metered: (number | null)[] = [];
  if (viewer && !ctx.services.viewer360) throw new Error(t('render.viewerCannot'));
  let writer: VideoWriterPort | null = null;
  if (video) {
    const port = ctx.services.video;
    if (!port) throw new Error(t('render.videoCannot', { video: videoLabel(s.animation.video) }));
    writer = await port.open({ container: s.animation.video, width: s.width, height: s.height, fps: s.animation.fps });
  }
  try {
    return await renderFrames();
  } finally {
    // Stopped, failed or done: the encoder is let go (a finished one already is).
    writer?.close();
  }

  /** R2: the project of a view; with the automatic exposure, at the one the first view was metered at. */
  function viewState(view: ViewerView, variant: number): ProjectState {
    const st = turning![variant].at(view);
    const ev = metered[variant] ?? null;
    return ev === null ? st : { ...st, image: { ...st.image, exposureMode: 'MANUAL', exposureEv: ev } };
  }

  async function renderFrames(): Promise<{ resultIds: string[]; names: string[]; extras: number; shots: number; viewer?: ViewerDone }> {
    const resultIds: string[] = [];
    const saved: string[] = [];
    let extras = 0;
    let lastTick = 0;
    const renderSource = async () => {
      try {
        return (await ctx.services.ai?.renderSource()) ?? false;
      } catch {
        return false;
      }
    };
    // AI post-processing: single images only (animations arrive later), after the engine's image is safe.
    // A studio of a batch is not posted to the AI: the passes it works from are drawn from the open project (N2).
    // O5: the shots of the camera's focus stack; null: one render. A stack the camera's lens cannot make is said once.
    const shooter = !many && cam ? project.camera.cameras[cam] : undefined;
    const plan = shooter ? stackPlan(project, shooter, Math.max(s.width, s.height), playheadPose(project)) : 'OFF';
    const stack = isStackPlan(plan) ? plan : null;
    if (!isStackPlan(plan) && plan !== 'OFF') ctx.ui.toast(t('render.stackNot', { reason: t(dyn(`camera.stackWhy.${plan}`)) }));
    const keptShots: string[] = [];
    // The launcher's AI works from the render it keeps, and a stack is made here: the AI does not run on it there.
    const stackNoAi = stack !== null && s.ai.enabled && !!ctx.services.ai && (await renderSource());
    if (stackNoAi) ctx.ui.toast(t('render.aiNoStack'));
    // E5b-2: the render region: a plain image only (an output template frames its own, a stack makes whole shots).
    const regionAsked = !many && regionActive(s.region);
    const region = regionAsked && !stack && !framing ? s.region : null;
    if (regionAsked && !region) ctx.ui.toast(t('render.regionNot'));
    const aiWanted = s.ai.enabled && !anim && !!ctx.services.ai && !stackNoAi && !region;
    if (region && s.ai.enabled && ctx.services.ai) ctx.ui.toast(t('render.aiNoRegion'));
    // V1b: a variant is posted where the launcher keeps the render with its own passes (desktop).
    // R1: nor is an output template: its white, its frame and its size limit are the engine image's.
    const withAi = aiWanted && !look && !framing && (!own || (await renderSource()));
    if (aiWanted && framing) ctx.ui.toast(t('render.aiNoOutput', { name: job.output!.label[ctx.store.get().meta.lang] }));
    else if (s.ai.enabled && !anim && look && ctx.services.ai) ctx.ui.toast(t('render.aiNoStudio', { name: look.name }));
    else if (aiWanted && own && !withAi) ctx.ui.toast(t('render.aiNoVariant', { name: jobVariant(job)?.name ?? '' }));
    // N2: the pass files of an image (not of an animation), named from the image.
    const passes = !anim && s.passes.keys.length > 0 ? s.passes : null;
    // Plugins switched on for render jobs (decision 9): every image, a frame's seed its own (a video's frames: not yet).
    const plugins = video || viewer ? [] : jobPlugins(ctx, s);
    // U14: the live view's pictures of this job (the results viewer in progress): only while it shows this job and
    // the page is visible, at most every LIVE_FRAME_MS (the first one at once, also when the view opens again). While
    // it asks for none the engine makes none (FrameRequest.frameBox).
    const live = liveTap(ctx, job.id, now);
    if (ctx.ui.get().liveFrame?.jobId === job.id) ctx.ui.set({ liveFrame: null });
    for (let k = 0; k < total; k++) {
      if (signal.aborted) throw new DOMException('aborted', 'AbortError');
      const f = frames[k];
      const tick = (p: number, samples: number, seconds: number, force = false, adaptive?: RenderProgress['adaptive'], shot = 0) => {
        const t = now();
        if (!force && t - lastTick < 200) return;
        lastTick = t;
        const progress = Math.min(1, (k + p) / total);
        ctx.store.dispatch({ type: 'render/running', running: { jobId: job.id, progress, samples, seconds, ...(many ? { frame: k + 1, frames: total } : {}), ...(adaptive ? { adaptive } : {}), ...(stack ? { shot: shot + 1, shots: stack.distances.length } : {}) } });
        patchJob(ctx, job.id, { progress, frame: many ? k + 1 : 0 });
      };
      tick(0, 0, 0, true);
      const req: FrameRequest = {
        width: s.width,
        height: s.height,
        ...(region ? { region } : {}),
        finishBy: s.finishBy,
        maxSamples: s.maxSamples,
        maxSeconds: s.maxSeconds,
        noiseThreshold: s.noiseThreshold,
        // N1: a video's frames are 8-bit opaque pictures for the encoder (its format is the container's).
        // R1: a white output is rendered without its background and put over pure white (core/outputs.ts `overWhite`).
        transparent: video ? false : s.transparent || (framing !== null && job.output!.background === 'WHITE'),
        ...(framing ? { output: { white: job.output!.background === 'WHITE', maxBytes: job.output!.maxBytes, box: framing.box } } : {}),
        format: video ? 'PNG' : s.format,
        bitDepth: video ? 8 : s.bitDepth,
        jpegQuality: s.jpegQuality,
        // C3: a video's frames are sRGB for the encoder.
        colourSpace: video ? 'SRGB' : s.colourSpace,
        dpi: s.dpi,
        advanced: video ? { ...s.advanced, saveNoisy: false } : s.advanced,
        // N1: the camera track's fade to a colour at this frame (a change of shot with a fade).
        ...(anim && f.time !== undefined ? { fade: shotFadeAt(state, f.time) } : {}),
        // N2: a saved studio on a copy of the project, and the passes beside the image.
        ...(turning && f.view ? { state: viewState(f.view, f.variant ?? 0) } : look || own || framing ? { state: project } : {}),
        ...(passes ? { passes, imageName: names[k] } : {}),
        signal,
        // Stopped (Pause, Stop this job): the engine hands back the accumulation so far, saved below as `-partial` (half a
        // view of a viewer is of no use).
        partialOnAbort: !viewer,
        onProgress: (p, samples, seconds, adaptive, shot) => tick(p, samples, seconds, false, adaptive, shot),
        // O5: the shots of the camera's focus stack, each saved as it ends when it is to be kept.
        ...(stack && shooter
          ? {
              stack: {
                plan: stack,
                merge: focusStackOf(shooter).merge,
                keepShots: focusStackOf(shooter).keepShots,
                onShot: async (i: number, file: Blob) => {
                  const name = shotName(names[k], i, stack.distances.length);
                  await save(name, file);
                  keptShots.push(name);
                },
              },
            }
          : {}),
        frameBox: live.frameBox,
        onFrame: live.onFrame,
        ...(cam ? { camera: cam } : {}),
        ...(f.time !== undefined ? { time: f.time } : {}),
        // The AI step works from the render the launcher keeps with its passes (desktop).
        ...(withAi && k === 0 && (await renderSource()) ? { aiPasses: true } : {}),
      };
      const out = await ctx.services.renderFrame(req);
      // Stopped (Pause, Stop this job) with progress: the engine handed back the accumulation so far. It is saved
      // apart (`<name>-partial`), kept in the history when it is the job's first frame, and the job still ends as
      // stopped (the throw below): a stopped job starts over on Resume, but the work it had done is not lost.
      if (out.partial) {
        const st = ctx.store.get();
        const frameName = writer ? outputFileName(s.name, nameValues(st, job, cam, f.n ?? 1, date), 'png', true) : names[k];
        const name = partialName(frameName);
        const where = await save(name, out.file);
        saved.push(name);
        if (out.seconds > 0 && out.samples > 0 && !stack) ctx.ui.set({ throughput: (out.samples * out.width * out.height) / out.seconds });
        if (k === 0) {
          const camId = cam ?? st.camera.active;
          const meta: ResultMeta = {
            id: resultId(now()),
            jobId: job.id,
            project: projectId,
            name,
            createdAt: now(),
            width: out.width,
            height: out.height,
            dpi: s.dpi,
            samples: out.samples,
            seconds: out.seconds,
            cameraId: anim ? null : camId,
            camera: anim ? t('rw.cameraTrack') : cameraName(st, st.camera.cameras[camId]),
            format: writer ? 'PNG' : s.format,
            bitDepth: writer ? 8 : s.bitDepth,
            ...(writer || s.colourSpace === 'SRGB' ? {} : { colourSpace: s.colourSpace }),
            savedTo: where === 'FOLDER' && s.destination.kind === 'FOLDER' ? s.destination : { kind: 'DOWNLOADS' },
            thumb: await thumbnailOf(out.display ?? out.file),
            bytes: out.file.size + (out.display?.size ?? 0),
            ...(anim ? { frame: frames[0].n ?? 1, frames: total } : {}),
            partial: true,
            ...(stack ? { stack: stack.distances.length } : {}),
          };
          await recordResult(ctx, meta, out);
          resultIds.push(meta.id);
          patchJob(ctx, job.id, { resultIds: [...resultIds] });
        }
        ctx.ui.toast(t('render.partialSaved', { name }));
        throw new DOMException('aborted', 'AbortError');
      }
      if (signal.aborted) throw new DOMException('aborted', 'AbortError');
      // N1: a video's frame goes to the encoder; a frame of a sequence, or an image, to its file.
      let where: 'DOWNLOAD' | 'FOLDER' = s.destination.kind === 'FOLDER' ? 'FOLDER' : 'DOWNLOAD';
      if (writer) await writer.add(out.file, k);
      else if (viewer) {
        const at = f.variant ?? 0;
        (pictures[at] ??= []).push(out.file);
        // The first view of each variant is also its still (Y1): the same pixels, written once and not rendered twice. It
        // meters the exposure the rest of its views have.
        if (f.view && isStillView(f.view)) stills[at] = out.file;
        if (f.view && isStillView(f.view) && autoExposure(project.image) && out.tone) metered[at] = out.tone.exposureEv;
      } else {
        where = await save(names[k], out.file);
        saved.push(names[k]);
      }
      if (signal.aborted) throw new DOMException('aborted', 'AbortError');
      // E5b-1: the image before denoise, next to it (`<name>-noisy`).
      if (out.noisyFile && !writer) {
        const noisy = noisyName(names[k]);
        await save(noisy, out.noisyFile);
        saved.push(noisy);
      }
      // N2: the pass files (and the part-id legend), under the image's name.
      for (const extra of out.extras ?? []) {
        await save(extra.name, extra.blob);
        saved.push(extra.name);
        extras++;
      }
      // A measured throughput for the window's estimate (the whole render, upload and conversion included).
      if (out.seconds > 0 && out.samples > 0) ctx.ui.set({ throughput: (out.samples * out.width * out.height * (stack?.distances.length ?? 1)) / out.seconds });
      // O5: the shots it kept, after the image in the list (they were saved before it).
      saved.push(...keptShots);
      extras += keptShots.length;
      // The history keeps the image of a job (the first frame of an animation).
      let first: ResultMeta | null = null;
      if (k === 0) {
        // The pipeline's progress, tile by tile (and variant by variant, X4b), in place of the render's (the render is done).
        let lastAi = '';
        const aiTick = (p: AiStepProgress) => {
          const t = now();
          const key = `${p.variant}|${p.stage}|${p.tile}|${p.attempt}|${p.reason ?? ''}`;
          if (key === lastAi && t - lastTick < 200) return;
          lastAi = key;
          lastTick = t;
          const where = { stage: p.stage, tile: p.tile, tiles: p.tiles, attempt: p.attempt, ...(p.maxAttempts ? { maxAttempts: p.maxAttempts } : {}), ...(p.reason ? { reason: p.reason } : {}), ...(p.variants > 1 ? { variant: p.variant, variants: p.variants } : {}) };
          ctx.store.dispatch({ type: 'render/running', running: { jobId: job.id, progress: Math.min(1, p.fraction), samples: out.samples, seconds: out.seconds, ai: where } });
          patchJob(ctx, job.id, { progress: Math.min(1, p.fraction) });
        };
        // Stopped or paused during the AI step: the engine's image is kept in the history all the same, with the
        // variants already finished (X4b).
        let interrupted: unknown = null;
        const variants: AiVariantDone[] = [];
        // The AI's own throughput on this computer (pixels a second, measured around each request), for the window's estimate.
        const measure = (seconds: number) => seconds > 0 && ctx.ui.set({ aiThroughput: (out.width * out.height) / seconds });
        if (withAi) {
          try {
            await aiStep(ctx, s, out, cam, names[k], signal, aiTick, variants, measure, save, own ? project : null);
          } catch (err) {
            interrupted = err;
          }
        }
        const [firstVariant, ...more] = variants;
        const st = ctx.store.get();
        const camId = cam ?? st.camera.active;
        const meta: ResultMeta = {
          id: resultId(now()),
          jobId: job.id,
          project: projectId,
          // N1: the history keeps a video's first frame as the picture it is (its name as a frame of a sequence); R2: and a
          // viewer's first view.
          name: writer ? outputFileName(s.name, nameValues(st, job, cam, f.n ?? 1, date), 'png', true) : viewer ? outputFileName(s.name, nameValues(st, job, cam, job.seq, date), formatExtension(s.format)) : names[k],
          createdAt: now(),
          width: out.width,
          height: out.height,
          dpi: s.dpi,
          samples: out.samples,
          seconds: out.seconds,
          cameraId: anim ? null : camId,
          camera: anim ? t('rw.cameraTrack') : cameraName(st, st.camera.cameras[camId]),
          format: writer ? 'PNG' : s.format,
          bitDepth: writer ? 8 : s.bitDepth,
          ...(writer || s.colourSpace === 'SRGB' ? {} : { colourSpace: s.colourSpace }),
          savedTo: where === 'FOLDER' && s.destination.kind === 'FOLDER' ? s.destination : { kind: 'DOWNLOADS' },
          ...(writer ? { video: { name: names[0], codec: writer.track } } : {}),
          thumb: await thumbnailOf(out.display ?? out.file),
          bytes: out.file.size + (out.display?.size ?? 0) + variants.reduce((n, v) => n + (v.blob?.size ?? 0), 0),
          ...(many ? { frame: frames[0].n ?? 1, frames: total } : {}),
          ...(stack ? { stack: stack.distances.length } : {}),
          ...(firstVariant ? { ai: firstVariant.info } : {}),
          ...(more.length > 0 ? { aiMore: more.map((v) => v.info) } : {}),
          ...(framing ? { output: { key: job.output!.key, label: job.output!.label, issues: outputIssues(job, framing, out) } } : {}),
        };
        // R1: an image that does not meet its template says so when it is done, not only in the results.
        if (meta.output && meta.output.issues.length > 0) ctx.ui.toast(t('render.outputIssues', { name: names[k], list: meta.output.issues.map((x) => outputIssueText(x)).join(' · ') }));
        await recordResult(ctx, meta, out, firstVariant?.blob ?? null, more.map((v) => v.blob));
        if (writer) videoFirst = { meta, picture: out.display ?? out.file };
        first = meta;
        resultIds.push(meta.id);
        patchJob(ctx, job.id, { resultIds: [...resultIds] });
        if (interrupted) {
          const kept = variants.filter((v) => v.blob).length;
          ctx.ui.toast(kept > 0 ? t('render.aiStoppedVariants', { n: kept }) : t('render.aiStopped'));
          throw interrupted;
        }
      }
      // The frame's index in the animation (its number less one): a range rendered in parts draws the same grain.
      if (plugins.length > 0) saved.push(...(await pluginsStep(ctx, s, plugins, out, names[k], anim ? Math.max(0, (f.n ?? 1) - 1) : 0, first, signal)));
      tick(1, out.samples, out.seconds, true);
    }
    if (writer) {
      // N1: every frame encoded: the video, muxed and saved as one file.
      const file = await writer.finish();
      if (signal.aborted) throw new DOMException('aborted', 'AbortError');
      await save(names[0], file);
      saved.push(names[0]);
      // WS2: the result becomes the video itself, with the first frame as its picture: it can be played in the
      // project's results and cut in the Video workspace. Until here it was the first frame alone.
      if (videoFirst) {
        const kept: ResultMeta = { ...videoFirst.meta, name: names[0], bytes: file.size + videoFirst.picture.size, video: { name: names[0], codec: writer.track, fps: s.animation.fps, frames: total, kept: true } };
        await recordResult(ctx, kept, { file, display: videoFirst.picture } as FrameResult);
      }
    }
    const done = viewer ? await packViewer() : null;
    if (done) saved.push(done.zip, ...(done.html ? [done.html] : []));
    return { resultIds, names: saved, extras, shots: stack?.distances.length ?? 0, ...(done ? { viewer: done } : {}) };
  }

  /** R2: every view rendered: the package, saved as its ZIP and, when it was asked for and fits, its single HTML file. */
  async function packViewer(): Promise<ViewerDone> {
    const variant = jobVariant(job)?.name;
    const title = `${state.meta.name || tIn(state.meta.lang, 'app.untitled')}${variant ? ` · ${variant}` : ''}`;
    const base = names[0].replace(/\.zip$/, '');
    const variants = pageProducts?.map((x, k) => ({ name: x.variant.name, swatch: variantSwatch(project, x.variant), thumb: x.variant.thumb ?? null, pictures: pictures[k] ?? [], still: stills[k] }));
    const p = await ctx.services.viewer360!.build({ title, lang: s.viewer.lang, pictures: variants ? [] : (pictures[0] ?? []), ...(variants ? { variants } : {}), views: s.viewer.views, width: s.width, height: s.height, autoRotate: s.viewer.autoRotate, folder: base, single: s.viewer.single });
    if (signal.aborted) throw abortError();
    const where = await save(names[0], p.zip);
    if (p.html) await save(`${base}.html`, p.html);
    else if (s.viewer.single) ctx.ui.toast(t('render.viewerTooBig', { mb: formatNumber(p.singleBytes / (1024 * 1024), getLang(), 0), max: formatNumber(SINGLE_HTML_MAX / (1024 * 1024), getLang(), 0) }));
    return { zip: names[0], html: p.html ? `${base}.html` : null, saved: where === 'FOLDER' && s.destination.kind === 'FOLDER' ? s.destination.name : null, folder: p.folder, embed: p.embed, views: pictures.reduce((n, list) => n + list.length, 0) };
  }
}

/**
 * L9: a job that bakes the light setup to an environment (core/env-bake.ts). It renders the bake's copy of the project (the
 * equirectangular camera at the product's centre, the product hidden) like any render, on the processor or the card, saves
 * the panorama as OpenEXR or Radiance HDR where the job's destination says, and keeps it as an environment: in the project
 * when its environment is not an HDRI of the person's own, and always as the session's baked environment, which Environment
 * offers to use in place of the lights (`useBakedEnvironment`). The setup it came from is recorded with it.
 */
async function runBake(ctx: Ctx, job: RenderJob, signal: AbortSignal, now: () => number): Promise<{ resultIds: string[]; names: string[]; extras: number; shots: number }> {
  const bake = job.bake!;
  const s = job.settings;
  const state = ctx.store.get();
  const date = new Date(now());
  patchJob(ctx, job.id, { status: 'RUNNING', progress: 0, startedAt: now(), finishedAt: null, error: null, frame: 0, frames: 0 });
  let lastTick = 0;
  const cam = jobCamera(job, state);
  const req: FrameRequest = {
    width: bake.width,
    height: bake.height,
    finishBy: s.finishBy,
    maxSamples: s.maxSamples,
    maxSeconds: s.maxSeconds,
    noiseThreshold: s.noiseThreshold,
    transparent: false,
    format: 'EXR',
    bitDepth: 32,
    jpegQuality: s.jpegQuality,
    colourSpace: 'SRGB',
    dpi: s.dpi,
    advanced: { ...s.advanced, saveNoisy: false },
    state: bakeState(state, bake),
    signal,
    onProgress: (p, samples, seconds, adaptive) => {
      const at = now();
      if (at - lastTick < 200) return;
      lastTick = at;
      ctx.store.dispatch({ type: 'render/running', running: { jobId: job.id, progress: p, samples, seconds, ...(adaptive ? { adaptive } : {}) } });
      patchJob(ctx, job.id, { progress: p });
    },
    ...(cam ? { camera: cam } : {}),
  };
  const out = await ctx.services.renderFrame(req);
  // Stopped: a half-baked panorama is of no use, so nothing is kept.
  if (out.partial || signal.aborted) throw abortError();
  const hdr = bake.format === 'HDR';
  let file: Blob = out.file;
  let name = jobFileNames(state, job, date)[0];
  if (hdr) {
    file = new Blob([(await ctx.services.images.toHdr(new Uint8Array(await out.file.arrayBuffer()))) as Uint8Array<ArrayBuffer>], { type: 'image/vnd.radiance' });
    name = name.replace(/\.exr$/i, '.hdr');
  }
  await saveOutput(ctx, job, name, file);
  const ref = await ctx.services.images.loadHdri(new File([file], name));
  const from = bakedFromOf(bake, now());
  ctx.ui.set({ bakedEnvironment: { ref, from } });
  // In the project too, unless its environment is an HDRI of the person's own (that one is not replaced behind their back).
  const env = ctx.store.get().environment;
  if (!(env.kind === 'HDRI' && env.hdri)) ctx.store.dispatch({ type: 'env/set', patch: { hdri: ref, bakedFrom: from }, label: L('undo.envBake') });
  if (out.seconds > 0 && out.samples > 0) ctx.ui.set({ throughput: (out.samples * out.width * out.height) / out.seconds });
  return { resultIds: [], names: [name], extras: 0, shots: 0 };
}

function nextJob(ctx: Ctx, r: Runner): RenderJob | undefined {
  const queue = ctx.store.get().render.queue;
  return queue.find((j) => j.status === 'QUEUED' && (r.mode === 'ALL' || r.only.has(j.id)));
}

function setMode(ctx: Ctx, r: Runner, mode: Runner['mode']): void {
  r.mode = mode;
  if (ctx.ui.get().queueRun !== mode) ctx.ui.set({ queueRun: mode });
}

/** Watches the queue while running: a job that leaves it (removed, or undone) stops rendering. */
function watchQueue(ctx: Ctx, r: Runner): void {
  if (r.unsubscribe) return;
  r.unsubscribe = ctx.store.subscribe((s) => {
    const c = r.current;
    if (c && !c.abort.signal.aborted && !s.render.queue.some((j) => j.id === c.id)) {
      c.why = 'GONE';
      c.abort.abort();
    }
  });
}

const running = (r: Runner) => r.mode === 'ALL' || r.mode === 'ONLY';

async function loop(ctx: Ctx, r: Runner): Promise<void> {
  watchQueue(ctx, r);
  try {
    for (;;) {
      // Paused (or never started): the loop ends here; resumed meanwhile, it goes on.
      if (!running(r)) break;
      const job = nextJob(ctx, r);
      if (!job) break;
      const abort = new AbortController();
      r.current = { id: job.id, abort, why: null };
      let status: JobStatus = 'DONE';
      let error: string | null = null;
      try {
        const out = await runJob(ctx, job, abort.signal);
        const n = out.names.length - out.extras;
        const dest = job.settings.destination;
        const first = out.names[0] ?? '';
        if (out.viewer) ctx.ui.toast(t(dest.kind === 'FOLDER' ? 'render.doneFolder' : 'render.done', { name: first, folder: dest.kind === 'FOLDER' ? dest.name : '' }));
        else if (job.zip) ctx.ui.toast(out.extras > 0 ? t('render.donePassesPacked', { name: first, n: out.extras }) : t('render.donePacked', { name: first }));
        else if (out.shots > 0) ctx.ui.toast(t('render.doneStack', { name: first, n: out.shots }));
        else if (n > 1) ctx.ui.toast(t('render.doneFrames', { n }));
        else if (out.extras > 0) ctx.ui.toast(t('render.donePasses', { name: first, n: out.extras }));
        else ctx.ui.toast(dest.kind === 'FOLDER' ? t('render.doneFolder', { name: first, folder: dest.name }) : t('render.done', { name: first }));
        // Its result opens in the viewer when the job says so, or when the live view was watching it (U14: the view
        // in progress becomes the result's).
        const watched = ctx.ui.get().liveView?.jobId === job.id;
        // R2: a viewer shows its iframe instead.
        if (out.viewer) {
          if (job.settings.showWhenDone) ctx.ui.set({ viewerDone: out.viewer });
          if (watched) ctx.ui.set({ liveView: null, liveFrame: null });
        } else if ((job.settings.showWhenDone || watched) && out.resultIds[0]) ctx.ui.set({ resultView: { id: out.resultIds[0], compare: null, split: 'SPLIT', position: 0.5 }, liveView: null, liveFrame: null });
      } catch (err) {
        const why = r.current?.why;
        if (abort.signal.aborted || (err instanceof Error && err.name === 'AbortError')) status = why === 'PAUSE' ? 'QUEUED' : 'CANCELLED';
        else {
          status = 'FAILED';
          error = err instanceof Error ? err.message : String(err);
          ctx.ui.toast(t('render.failed', { reason: error }));
        }
        if (why === 'STOP') ctx.ui.toast(t('render.cancelled'));
      } finally {
        r.only.delete(job.id);
        const why = r.current?.why;
        r.current = null;
        if (why !== 'GONE' && ctx.store.get().render.queue.some((j) => j.id === job.id)) {
          ctx.store.dispatch({
            type: 'render/job',
            id: job.id,
            patch:
              status === 'QUEUED'
                ? { status, progress: 0, startedAt: null, frame: 0 }
                : { status, progress: status === 'DONE' ? 1 : ctx.store.get().render.queue.find((j) => j.id === job.id)?.progress ?? 0, finishedAt: Date.now(), error },
          });
        }
        ctx.store.dispatch({ type: 'render/running', running: null });
        // N2: the last job of a ZIP group has ended (or was removed): the ZIP is written.
        await flushIdleZips(ctx);
      }
    }
  } finally {
    r.loop = null;
    r.unsubscribe?.();
    r.unsubscribe = null;
    // A Start or Resume that came while the loop was ending is not lost.
    if (running(r) && nextJob(ctx, r)) ensureLoop(ctx, r);
    else if (r.mode !== 'PAUSED') {
      r.only.clear();
      setMode(ctx, r, 'IDLE');
    }
  }
}

function ensureLoop(ctx: Ctx, r: Runner): void {
  if (r.loop) return;
  // A loop with nothing to run ends before its first `await`: its own `finally` has run by the time it returns, so
  // assigning the promise as it is would leave a finished loop in `r.loop` for good (no later Start could begin one,
  // and `queueSettled` would never return). The promise clears itself once it settles.
  const done: Promise<void> = loop(ctx, r).finally(() => {
    if (r.loop === done) r.loop = null;
  });
  if (!r.loop) r.loop = done;
}

/** Start queue: every waiting job, in order. After a Pause (Resume): what was paused goes on. */
export function startQueue(ctx: Ctx): void {
  const r = runnerOf(ctx);
  const resume = r.mode === 'PAUSED' ? r.resume : null;
  r.resume = null;
  const queued = new Set(ctx.store.get().render.queue.filter((j) => j.status === 'QUEUED' || j.status === 'RUNNING').map((j) => j.id));
  const only = resume?.mode === 'ONLY' ? resume.only.filter((id) => queued.has(id)) : [];
  if (only.length > 0) {
    r.only = new Set(only);
    setMode(ctx, r, 'ONLY');
  } else setMode(ctx, r, 'ALL');
  ensureLoop(ctx, r);
}

/**
 * Render: these jobs (just put first) start now. With the queue already running they are next
 * (the job in progress is not thrown away); with only Render's jobs running, they join them.
 */
export function runOnly(ctx: Ctx, ids: readonly string[]): 'NOW' | 'NEXT' {
  const r = runnerOf(ctx);
  // A job still winding down after a Pause does not count: Render starts now.
  const busy = r.current !== null && running(r);
  if (r.mode !== 'ALL') {
    // Render after a Pause renders just its job; what was paused stays waiting.
    if (r.mode !== 'ONLY') r.only.clear();
    r.resume = null;
    for (const id of ids) r.only.add(id);
    setMode(ctx, r, 'ONLY');
  }
  ensureLoop(ctx, r);
  return busy ? 'NEXT' : 'NOW';
}

/** Pause: stops now (the engine is free at once); the job in progress waits again and Resume goes on from there. */
export function pauseQueue(ctx: Ctx): void {
  const r = runnerOf(ctx);
  if (!running(r)) return;
  r.resume = { mode: r.mode === 'ONLY' ? 'ONLY' : 'ALL', only: [...r.only] };
  setMode(ctx, r, 'PAUSED');
  if (r.current) {
    r.current.why = 'PAUSE';
    r.current.abort.abort();
  }
}

/** Stops one job (the one in progress: cancelled); the queue goes on with the next. */
export function stopJob(ctx: Ctx, id: string): void {
  const r = runnerOf(ctx);
  if (r.current?.id === id) {
    r.current.why = 'STOP';
    r.current.abort.abort();
  }
}

/** For tests: waits until the runner is idle. */
export async function queueSettled(ctx: Ctx): Promise<void> {
  const r = runnerOf(ctx);
  while (r.loop) await r.loop;
}
