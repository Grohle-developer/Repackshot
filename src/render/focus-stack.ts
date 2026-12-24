// Taking a focus stack (phase O5, SPEC §3.5): the shots of core/focus-stack.ts through the path tracer, one after another,
// merged as they come (core/stack-merge.ts) into one image of linear sums, which the caller writes as any render's.
//
//   1. the guide: one sample with the exact passes (depth, and those of the pass files asked for), through the camera
//      as it is: what every pixel shows, the same for every shot;
//   2. the shots: the camera focused at each distance, with the job's own budget, each with a noise seed of its own;
//   3. the merge, and the exposure of an automatic camera metered on it.
//
// Breathing. The engine's thin lens does not breathe: the sensor sits at the focal length and the ray of a pixel through
// the lens's centre is the same whatever the focus, so the shots lie on each other to the pixel and nothing is aligned. A
// traced lens does (its gaps move), and the correction is made where it costs no sharpness, in the camera instead of in the
// image: each shot's sensor is scaled so that a point 70 % of the way to the corner looks where it looks at the camera's
// own focus (`breathingScale`, from the engine's own chief rays). What is left is the change of the distortion with the
// focus, measured in tests/focus-stack-engine.test.ts. The entrance pupil stays where the camera is, so there is no
// parallax either.

import type { CameraState } from '../core/camera';
import { blurCoordinates, shotState, type StackPlan } from '../core/focus-stack';
import { meterExposure } from '../core/image-passes';
import type { Vec3 } from '../core/math';
import { PASS_CHANNELS, PATH_PASS_KEYS, type PassKey, type RenderPasses } from '../core/passes';
import { DEFAULT_ADVANCED } from '../core/render';
import { ContrastMerge, DepthMerge, focusMap, type StackMerge } from '../core/stack-merge';
import type { StackMergeKind } from '../core/focus-stack';
import type { ProjectState } from '../core/store';
import type { RenderOptions } from './engine';
import { exactBytesSliced } from './native';
import type { RenderedPixels } from './pathtracer';

/** Where the chief rays are compared, as a fraction of the image each way: 70 % of the way from its centre to its corner. */
const ALIGN_AT = 0.5 + 0.7 / 2;

/** The direction of the chief ray of an image point (0..1) of a state's camera with its sensor scaled; null: not known. */
export type ChiefRay = (state: ProjectState, sensorScale: number, u: number, v: number) => Vec3 | null;

/** The tangent of the angle between two directions. */
function tangent(a: Vec3, b: Vec3): number {
  const d = a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const c = Math.hypot(a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]);
  return d > 0 ? c / d : NaN;
}

/**
 * The sensor scale that gives a shot the framing of `reference`: the point at ALIGN_AT looks as far from the image's
 * centre as it does there. 1 when the engine cannot say.
 */
export function breathingScale(chief: ChiefRay, reference: ProjectState, shot: ProjectState): number {
  const field = (s: ProjectState, k: number): number => {
    const centre = chief(s, k, 0.5, 0.5);
    const at = chief(s, k, ALIGN_AT, ALIGN_AT);
    return centre && at ? tangent(centre, at) : NaN;
  };
  const want = field(reference, 1);
  if (!(want > 0)) return 1;
  let k = 1;
  // The field grows almost in proportion to the sensor: each round leaves a small part of the error of the last.
  for (let i = 0; i < 6; i++) {
    const got = field(shot, k);
    if (!(got > 0)) return 1;
    const next = (k * want) / got;
    if (!(next > 0.5 && next < 2)) return 1;
    const done = Math.abs(next - k) < 1e-7;
    k = next;
    if (done) break;
  }
  return k;
}

/** What the stack needs of the engine and the page. */
export interface StackJob {
  /** The project rendered and the camera of it. */
  state: ProjectState;
  camera: CameraState;
  plan: StackPlan;
  merge: StackMergeKind;
  /** The render as the job asks for it (`keepLinear` is always on here; its passes are the guide's). */
  options: RenderOptions;
  render(options: RenderOptions): Promise<RenderedPixels>;
  /** The exposure and curve of the project (`SceneSource.tone`). */
  tone(state: ProjectState): { exposureEv: number; tonemap: number; auto?: boolean };
  /** For a lens that breathes (a traced one); absent: the shots are not aligned (the thin lens needs none). */
  chief?: ChiefRay | null;
  /** Each shot once rendered, with the exposure of the first (an automatic one is not metered shot by shot). */
  onShot?: (i: number, px: RenderedPixels) => Promise<void>;
  /** The shot in progress, 0-based; the progress is the whole stack's. */
  onProgress?: (p: { progress: number; samples: number; seconds: number; shot: number; adaptive?: Parameters<NonNullable<RenderOptions['onProgress']>>[0]['adaptive'] }) => void;
}

const isAbort = (err: unknown): boolean => err instanceof Error && err.name === 'AbortError';

/**
 * Renders and merges a stack. The result is as a render's: sums of `samples` samples (a shot's), its 8-bit picture, the
 * passes asked for, and the same without denoise when asked. Stopped with `partialOnAbort` after the first shot, it is
 * what the shots done so far make (what lies beyond the last keeps its blur), marked partial.
 */
export async function renderStack(job: StackJob): Promise<RenderedPixels> {
  const { state, camera, plan, options } = job;
  const { width, height, signal, onProgress: _p, partialOnAbort, passes: asked = [], ...rest } = options;
  const n = plan.distances.length;
  const started = performance.now();
  const stopped = () => new DOMException('aborted', 'AbortError');
  if (signal?.aborted) throw stopped();
  // The alpha pass is a mean over the samples, blurred by the shot's own focus: it comes with every shot and is merged. So
  // are the passes of the image's own paths (K8: the shadow, the reflection), which one sample would leave as noise.
  const perShot = asked.filter((k) => k === 'alpha' || (PATH_PASS_KEYS as readonly PassKey[]).includes(k));
  const exact: PassKey[] = [...new Set<PassKey>(['depth', ...asked.filter((k) => !perShot.includes(k))])];
  const advanced = rest.advanced ?? DEFAULT_ADVANCED;
  const { frameBox: _f, onFrame: _o, adaptive: _a, ...plain } = rest;
  const guide = await job.render({ ...plain, width, height, state, finishBy: 'SAMPLES', maxSamples: 1, maxSeconds: 0, advanced: { ...advanced, denoise: 'OFF', saveNoisy: false }, passes: exact, ...(signal ? { signal } : {}) });
  const depth = guide.passes?.depth;
  if (!depth) throw new Error('the engine returned no depth pass');
  const focus = focusMap(blurCoordinates(camera, plan, depth, width, height), width, height);
  const merger = (): StackMerge => (job.merge === 'CONTRAST' ? new ContrastMerge(width, height) : new DepthMerge(focus, plan.at));
  const image = merger();
  let noisy: StackMerge | null = null;
  const planes = perShot.map((key) => ({ key, merge: new DepthMerge(focus, plan.at, PASS_CHANNELS[key]) }));
  let last: RenderedPixels | null = null;
  let first: RenderedPixels | null = null;
  let done = 0;
  let samples = 0;
  let denoised = false;
  let partial = false;
  for (let i = 0; i < n; i++) {
    const shot = shotState(state, camera.id, plan.distances[i]);
    const scale = job.chief ? breathingScale(job.chief, state, shot) : 1;
    let px: RenderedPixels;
    try {
      if (signal?.aborted) throw stopped();
      px = await job.render({
        ...rest,
        width,
        height,
        state: shot,
        keepLinear: true,
        advanced: { ...advanced, seed: (advanced.seed + i) >>> 0 },
        ...(perShot.length > 0 ? { passes: perShot } : {}),
        ...(scale !== 1 ? { sensorScale: scale } : {}),
        ...(signal ? { signal } : {}),
        onProgress: (p) => job.onProgress?.({ progress: (i + p.progress) / n, samples: p.samples, seconds: (performance.now() - started) / 1000, shot: i, ...(p.adaptive ? { adaptive: p.adaptive } : {}) }),
      });
    } catch (err) {
      if (!partialOnAbort || !(signal?.aborted || isAbort(err)) || done === 0) throw err;
      partial = true;
      break;
    }
    if (!px.sum) throw new Error('the engine returned no linear image');
    image.add(i, px.sum, px.samples);
    if (px.noisy?.sum) {
      noisy ??= merger();
      noisy.add(i, px.noisy.sum, px.samples);
    }
    for (const { key, merge } of planes) {
      const plane = px.passes?.[key];
      if (!plane) throw new Error(`the engine returned no ${key} pass`);
      merge.add(i, plane as Float32Array, 1);
    }
    first ??= px;
    denoised ||= px.denoised === true;
    samples = done === 0 ? px.samples : Math.min(samples, px.samples);
    done++;
    last = px;
    // An automatic exposure is the first shot's for all the shots kept: they are one picture.
    if (job.onShot) {
      const ev = first.exposureEv;
      await job.onShot(i, px.exposureEv === ev ? px : { ...px, exposureEv: ev, data: await exactBytesSliced(px.sum, width, height, px.samples, ev, px.tonemap) });
    }
  }
  // Stopped on the way: what the shots to come would have had sharp is left as the last one has it.
  if (partial && last?.sum && image instanceof DepthMerge) image.fill(done, last.sum, last.samples);
  const sumOf = (m: StackMerge): Float32Array => {
    const out = m.result();
    for (let i = 0; i < out.length; i++) out[i] *= samples;
    return out;
  };
  const sum = sumOf(image);
  const tone0 = job.tone(state);
  const metered = tone0.auto && samples > 0 ? meterExposure({ width, height, sum, samplesAt: () => samples }) : null;
  const exposureEv = tone0.exposureEv + (metered ?? 0);
  const bytes = (s: Float32Array) => exactBytesSliced(s, width, height, samples, exposureEv, tone0.tonemap);
  const before = noisy && !partial ? sumOf(noisy) : null;
  const passes: RenderPasses | null = asked.length > 0 && guide.passes && !partial ? { ...guide.passes, ...Object.fromEntries(planes.map(({ key, merge }) => [key, merge.result()])) } : null;
  return {
    width,
    height,
    data: await bytes(sum),
    sum,
    samples,
    seconds: (performance.now() - started) / 1000,
    exposureEv,
    tonemap: tone0.tonemap,
    ...(passes ? { passes } : {}),
    ...(denoised ? { denoised: true } : {}),
    ...(before ? { noisy: { data: await bytes(before), sum: before } } : {}),
    ...(partial ? { partial: true } : {}),
    ...(last?.gpu ? { gpu: last.gpu } : {}),
    ...(last?.gpuWhy ? { gpuWhy: last.gpuWhy } : {}),
    ...(last?.gpuFailure ? { gpuFailure: last.gpuFailure } : {}),
  };
}
