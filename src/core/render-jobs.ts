// The pure side of the render queue (phase E8): which images a job writes (its frames), how they are named, and the
// project a job renders (its studio and variant on). Moved from ui/render-queue.ts, which keeps thin wrappers that hand in
// the interface's words, so the command line (which may not import the interface) plans a batch with the same code.
//
// The words these functions need (an untitled project, "Camera 1", the variants' labels, two error sentences) come in as
// a `Words` function: the interface's own `tIn`/`t`, or `jobWords` below for the command line. tests/e8-cli-batches.test.ts
// checks `jobWords` against the interface's strings in both languages.

import type { CameraState } from './camera';
import { totalDuration } from './animation';
import type { Library } from './library';
import { resolveStudio } from './job-studios';
import { restoreStudio } from './lighting';
import { outputFileName, type NameValues } from './name-template';
import { formatExtension, frameRange, frameTime, jobCamera, jobStudio, jobVariant, videoExtension, viewerPageVariants, type RenderJob, type RenderSettings } from './render';
import type { ProjectState } from './store';
import { activeVariant, applyVariant, variantById } from './variants';
import { viewerPlan } from './viewer-page';
import type { ViewerView } from './viewer-views';
import { studioPreset } from '../data/studios';
import type { Label, Lang, StudioPreset } from '../data/types';

/** The words of these functions, by the keys of the interface's strings. */
export type JobWord = 'app.untitled' | 'cameras.default' | 'variants.allLooks' | 'variants.currentLook' | 'product.standard' | 'render.studioMissing' | 'render.variantMissing';

/** A sentence in a language (`null`: the language of the interface now), with its `{params}` filled in. */
export type Words = (lang: Lang | null, key: JobWord, params?: Record<string, string | number>) => string;

const TABLE: Readonly<Record<JobWord, readonly [string, string]>> = {
  'app.untitled': ['Untitled', 'Sin título'],
  'cameras.default': ['Camera {n}', 'Cámara {n}'],
  'variants.allLooks': ['All variants', 'Todas las variantes'],
  'variants.currentLook': ['Current', 'Actual'],
  'product.standard': ['Standard', 'Estándar'],
  'render.studioMissing': ['The studio “{name}” is not saved any more', 'El estudio «{name}» ya no está guardado'],
  'render.variantMissing': ['The variant “{name}” is not in the project any more', 'La variante «{name}» ya no está en el proyecto'],
};

/** The words of the command line: the interface's own sentences, in English unless the project says Spanish. */
export const jobWords: Words = (lang, key, params) => TABLE[key][(lang ?? 'en') === 'es' ? 1 : 0].replace(/\{(\w+)\}/g, (m, name: string) => (params && name in params ? String(params[name]) : m));

/** A camera's name: its own, or the default one by its place in the project. */
function cameraNameOf(state: ProjectState, cam: CameraState | undefined, lang: Lang, words: Words): string {
  if (!cam) return '';
  if (cam.name) return cam.name;
  return words(lang, 'cameras.default', { n: Object.keys(state.camera.cameras).indexOf(cam.id) + 1 });
}

/** The product type's label (an own type is called what the person called it; GENERIC is "Standard"). */
function studioLabelOf(key: string, lang: Lang, words: Words, custom?: StudioPreset | null): string {
  if (custom && custom.key === key) return custom.label[lang];
  if (key === 'GENERIC') return words(lang, 'product.standard');
  const label: Label = studioPreset(key)?.label ?? { en: key, es: key };
  return label[lang];
}

/**
 * Values of the name tokens for a job, now. `{studio}` is the saved studio of a batch job (N2) and, for any other, the
 * product type's name, as before.
 */
export function coreNameValues(state: ProjectState, job: Pick<RenderJob, 'seq' | 'settings' | 'output'>, cameraId: string | null, n: number, date: Date, words: Words): NameValues {
  const lang = state.meta.lang;
  const cam = cameraId ? state.camera.cameras[cameraId] : state.camera.cameras[state.camera.active];
  return {
    project: state.meta.name || words(lang, 'app.untitled'),
    camera: cameraNameOf(state, cam, lang, words),
    studio: jobStudio(job)?.name ?? studioLabelOf(state.studio.preset, lang, words, state.studio.customPreset),
    // V1: the job's variant; for the scene as it is, the variant it shows, if it shows one.
    variant: jobVariant(job)?.name ?? (job.settings.variant?.kind === 'ALL' ? words(lang, 'variants.allLooks') : null) ?? state.variants.list.find((v) => v.id === activeVariant(state))?.name ?? words(lang, 'variants.currentLook'),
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
export function coreJobFileNames(state: ProjectState, job: RenderJob, date: Date, words: Words): string[] {
  const cam = jobCamera(job, state);
  const values = (n: number) => coreNameValues(state, job, cam, n, date, words);
  // N1: a video is one file, numbered like an image (its render number).
  if (isVideoJob(job.settings)) return [outputFileName(job.settings.name, values(job.seq), videoExtension(job.settings.animation.video))];
  // R2: a viewer is one package (its single HTML file, when there is one, has the same name).
  if (job.settings.mode === 'VIEWER') return [outputFileName(`${job.settings.name}_360`, values(job.seq), 'zip')];
  const ext = formatExtension(job.settings.format);
  return jobFrames(state, job.settings).map((f) => (f.n === null ? outputFileName(job.settings.name, values(job.seq), ext) : outputFileName(job.settings.name, values(f.n), ext, true)));
}

/**
 * The project a job renders: the project, or, for a job with a saved studio, a copy with the studio on and the job's camera
 * kept. The studio is the project's copy of it (N2b), else the library's, else an older project's own. V1: and for a job
 * with a variant of the product, a copy with the variant applied (over the studio, when it has both).
 */
export function jobProjectOf(project: ProjectState, library: Library, job: RenderJob, words: Words): ProjectState {
  const look = jobStudio(job);
  let state = project;
  if (look) {
    const found = resolveStudio(state, library, look.id, look.hash);
    if (!found) throw new Error(words(null, 'render.studioMissing', { name: look.name }));
    state = restoreStudio(state, found.studio, { camera: false });
  }
  const variant = jobVariant(job);
  if (variant) {
    const v = variantById(state, variant.id);
    // A variant deleted since the job was made: the job says so, it does not render another look in its name.
    if (!v) throw new Error(words(null, 'render.variantMissing', { name: variant.name }));
    state = applyVariant(state, v);
  }
  return state;
}
