// Furniture deliverables (phase K6): what the dialog's Make button does. Each deliverable is rendered with the engine
// (`services.renderFrame`, the path tracer) from a project built in core/deliverables.ts, saved through the platform under the
// render window's destination and recorded in the results box. The jobs are not rows of the render queue (as the material
// sheet's, Y9): they take the engine as the queue does, refuse while it is rendering and report their own progress.

import { activeCamera } from '../core/camera';
import {
  dimensionLayerSvg,
  dimensionLines,
  elevationBatch,
  panoramaCamera,
  panoramaSize,
  silhouetteProject,
  stripPlan,
  type BatchWords,
  type ElevationKey,
  type LengthUnit,
  type SilhouetteFiles,
  type SilhouetteGround,
  type VariantPick,
  variantSheetFileName,
  variantSheetPlan,
} from '../core/deliverables';
import { SHEET_SAMPLES, defaultSheetOptions, type SheetQuality } from '../core/material-sheet';
import { expandTemplate, safeFileName } from '../core/name-template';
import { overWhite } from '../core/outputs';
import type { ResultMeta } from '../core/results';
import { productBounds } from '../core/scene';
import { canvasSheetDeps } from './material-sheet-canvas';
import { SheetStopped, runMaterialSheet } from './material-sheet-run';
import { cameraName } from './names';
import type { FrameRequest } from './ports';
import type { Ctx } from './reactive';
import { ensureProjectId, isRendering, nameValues, recordResult, resultId, thumbnailOf } from './render-queue';
import { t, type StringKey } from './strings';
import type { RenderRegion } from '../core/region';
import type { ProjectState } from '../core/store';

/** What every deliverable shares: how well it is rendered and what it is called. */
export interface CommonOptions {
  quality: SheetQuality;
  /** The name template: `{project}`, `{variant}`, `{camera}` (the view's name)... (core/name-template.ts). */
  template: string;
}

export interface SilhouetteOptions extends CommonOptions {
  width: number;
  height: number;
  unit: LengthUnit;
  ground: SilhouetteGround;
  files: SilhouetteFiles;
}

export interface ElevationOptions extends CommonOptions {
  width: number;
  height: number;
  views: readonly ElevationKey[];
  variants: readonly string[];
}

export interface PanoramaOptions extends CommonOptions {
  width: number;
}

export interface VariantSheetOptions {
  quality: SheetQuality;
  picks: readonly VariantPick[];
  columns: number;
  tilePx: number;
  title: string;
}

export type Progress = (done: number, total: number) => void;

const request = (state: ProjectState, width: number, height: number, quality: SheetQuality, imageName: string, extra: Partial<FrameRequest>, signal: AbortSignal): FrameRequest => ({
  width,
  height,
  finishBy: 'SAMPLES',
  maxSamples: SHEET_SAMPLES[quality],
  maxSeconds: 3600,
  transparent: true,
  format: 'PNG',
  bitDepth: 8,
  jpegQuality: 92,
  dpi: 72,
  state,
  imageName,
  signal,
  ...extra,
});

const withCamera = (state: ProjectState, cam: ReturnType<typeof activeCamera>): ProjectState => ({ ...state, camera: { ...state.camera, cameras: { ...state.camera.cameras, [cam.id]: cam } } });

function canvasOf(width: number, height: number): { canvas: HTMLCanvasElement; g: CanvasRenderingContext2D } {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return { canvas, g: canvas.getContext('2d')! };
}

const toBlob = (canvas: HTMLCanvasElement): Promise<Blob> => new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('The picture could not be made'))), 'image/png'));

/** The words of the interface for the batch (the views' names, the look of the scene as it is). */
function batchWords(ctx: Ctx): BatchWords {
  return {
    view: (key) => t(`deliver.view.${key}` as StringKey),
    currentLook: t('variants.currentLook'),
    untitled: t('app.untitled'),
    studio: nameValues(ctx.store.get(), { seq: 0, settings: ctx.store.get().render }, null).studio,
  };
}

async function record(ctx: Ctx, file: Blob, name: string, width: number, height: number, label: string, seconds: number): Promise<void> {
  const meta: ResultMeta = {
    id: resultId(Date.now()),
    jobId: `k6${Date.now().toString(36)}`,
    project: ensureProjectId(ctx),
    name,
    createdAt: Date.now(),
    width,
    height,
    dpi: 72,
    samples: 0,
    seconds,
    cameraId: null,
    camera: label,
    format: 'PNG',
    bitDepth: 8,
    savedTo: { kind: 'DOWNLOADS' },
    thumb: await thumbnailOf(file),
    bytes: file.size,
  };
  await recordResult(ctx, meta, { file, display: null, width, height, samples: 0, seconds });
}

/** Runs a maker: the engine guard, the message of a stop or a failure, and whether anything was written. */
async function guarded(ctx: Ctx, failed: StringKey, work: () => Promise<boolean>): Promise<boolean> {
  if (isRendering(ctx)) {
    ctx.ui.toast(t('sheet.busy'));
    return false;
  }
  try {
    return await work();
  } catch (err) {
    if (err instanceof SheetStopped || (err instanceof DOMException && err.name === 'AbortError')) {
      ctx.ui.toast(t('deliver.stopped'));
      return false;
    }
    ctx.ui.toast(t(failed, { reason: err instanceof Error ? err.message : String(err) }));
    return false;
  }
}

const check = (signal: AbortSignal): void => {
  if (signal.aborted) throw new SheetStopped();
};

// ------------------------------------------------------------------------------------------------- silhouette

/** The silhouette on white (or alpha) with its dimension layer: the files `o.files` asks for. */
export function makeSilhouette(ctx: Ctx, o: SilhouetteOptions, progress: Progress, signal: AbortSignal): Promise<boolean> {
  return guarded(ctx, 'deliver.failed', async () => {
    const state = ctx.store.get();
    const box = productBounds(state, true);
    const { state: framed, camera: cam } = silhouetteProject(state, o.width, o.height, o.ground);
    if (box.min[0] > box.max[0]) {
      ctx.ui.toast(t('deliver.empty'));
      return false;
    }
    const started = Date.now();
    progress(0, 1);
    const base = safeFileName(expandTemplate(o.template, nameValues(state, { seq: state.render.seq + 1, settings: state.render }, null, state.render.seq + 1)));
    const out = await ctx.services.renderFrame(request(framed, o.width, o.height, o.quality, `${base}.png`, {}, signal));
    check(signal);
    const bitmap = await createImageBitmap(out.file);
    const { canvas, g } = canvasOf(o.width, o.height);
    g.drawImage(bitmap, 0, 0, o.width, o.height);
    if (o.ground === 'WHITE') {
      const px = g.getImageData(0, 0, o.width, o.height);
      px.data.set(overWhite(px.data));
      g.putImageData(px, 0, 0);
    }
    const product = await toBlob(canvas);
    // The layer: the dimensions the bounds say, drawn where the camera puts the product's edges.
    const lines = dimensionLines(cam, box, o.width, o.height);
    const svg = dimensionLayerSvg(lines, o.unit, o.width, o.height, state.meta.name);
    const layerImg = await loadSvg(svg);
    const layer = canvasOf(o.width, o.height);
    layer.g.drawImage(layerImg, 0, 0, o.width, o.height);
    const layerPng = await toBlob(layer.canvas);
    g.drawImage(layerImg, 0, 0, o.width, o.height);
    const composite = await toBlob(canvas);
    const files: { name: string; blob: Blob }[] = [];
    if (o.files !== 'SEPARATE') files.push({ name: o.files === 'BOTH' ? `${base}-dimensioned.png` : `${base}.png`, blob: composite });
    if (o.files !== 'COMPOSITE') files.push({ name: `${base}.png`, blob: product }, { name: `${base}-dimensions.svg`, blob: new Blob([svg], { type: 'image/svg+xml' }) }, { name: `${base}-dimensions.png`, blob: layerPng });
    for (const f of files) await ctx.services.files.save(state.render.destination, f.name, f.blob);
    await record(ctx, composite, files[0].name, o.width, o.height, t('deliver.silhouette'), (Date.now() - started) / 1000);
    progress(1, 1);
    ctx.ui.toast(t('deliver.done', { n: files.length, name: files[0].name }));
    return true;
  });
}

/** An SVG as an image the canvas draws. */
function loadSvg(svg: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('The dimension layer could not be drawn'));
    };
    img.src = url;
  });
}

// ------------------------------------------------------------------------------------------------- elevations

/** Elevations and plan: every variant by every view, one image each, named by the template. */
export function makeElevations(ctx: Ctx, o: ElevationOptions, progress: Progress, signal: AbortSignal): Promise<boolean> {
  return guarded(ctx, 'deliver.failed', async () => {
    const state = ctx.store.get();
    const items = elevationBatch(state, { variants: o.variants, views: o.views, template: o.template, width: o.width, height: o.height, ext: 'png', date: new Date() }, batchWords(ctx));
    if (items.length === 0) {
      ctx.ui.toast(t('deliver.empty'));
      return false;
    }
    let done = 0;
    for (const it of items) {
      check(signal);
      progress(done, items.length);
      const started = Date.now();
      const out = await ctx.services.renderFrame(request(it.state, it.width, it.height, o.quality, it.file, {}, signal));
      await ctx.services.files.save(state.render.destination, it.file, out.file);
      await record(ctx, out.file, it.file, it.width, it.height, t(`deliver.view.${it.view}` as StringKey), (Date.now() - started) / 1000);
      done++;
    }
    progress(done, items.length);
    ctx.ui.toast(t('deliver.doneBatch', { n: items.length }));
    return true;
  });
}

// ------------------------------------------------------------------------------------------------- variant sheet

/** The sheet of variants (the Y9 sheet with a tile per variant or colourway), saved as one PNG. */
export function makeVariantSheet(ctx: Ctx, o: VariantSheetOptions, progress: Progress, signal: AbortSignal): Promise<boolean> {
  return guarded(ctx, 'deliver.failed', async () => {
    const state = ctx.store.get();
    const tiles = variantSheetPlan(state, o.picks);
    if (tiles.length === 0) {
      ctx.ui.toast(t('deliver.noPicks'));
      return false;
    }
    const sheet = { ...defaultSheetOptions(), quality: o.quality, columns: Math.min(o.columns, tiles.length), ballPx: o.tilePx, labels: 'NAME' as const, title: o.title, background: 'WHITE' as const, output: 'PNG' as const };
    const r = await runMaterialSheet(canvasSheetDeps((req) => ctx.services.renderFrame(req)), tiles, sheet, progress, signal);
    const name = variantSheetFileName(state.meta.name || t('app.untitled'));
    await ctx.services.files.save(state.render.destination, name, r.file);
    await record(ctx, r.picture, name, r.width, r.height, t('deliver.mode.VARIANTS'), r.seconds);
    if (r.failed > 0) ctx.ui.toast(t('sheet.someFailed', { n: r.failed }));
    ctx.ui.toast(t('deliver.done', { n: 1, name }));
    return true;
  });
}

// ------------------------------------------------------------------------------------------------- panorama

/** A 2:1 panorama rendered in strips (render regions, one at a time) and stitched on a canvas. */
export function makePanorama(ctx: Ctx, o: PanoramaOptions, progress: Progress, signal: AbortSignal): Promise<boolean> {
  return guarded(ctx, 'deliver.failed', async () => {
    const state = ctx.store.get();
    const { width, height } = panoramaSize(o.width);
    const cam = panoramaCamera(activeCamera(state));
    const pano = withCamera(state, cam);
    const strips = stripPlan(width, height);
    const started = Date.now();
    const base = safeFileName(expandTemplate(o.template, { ...nameValues(state, { seq: state.render.seq + 1, settings: state.render }, null, state.render.seq + 1), camera: t('deliver.panorama') }));
    const name = `${base}.png`;
    const { canvas, g } = canvasOf(width, height);
    for (const s of strips) {
      check(signal);
      progress(s.index, strips.length);
      const region: RenderRegion = { on: true, ...s.region, output: 'CROP', viewport: false };
      const out = await ctx.services.renderFrame(request(pano, width, height, o.quality, `${base}-strip-${s.index + 1}.png`, { region, transparent: false }, signal));
      const bitmap = await createImageBitmap(out.file);
      if (bitmap.width !== width || bitmap.height !== s.rows) throw new Error(t('deliver.stripSize', { n: s.index + 1 }));
      g.drawImage(bitmap, 0, s.y);
      bitmap.close?.();
    }
    check(signal);
    progress(strips.length, strips.length);
    const file = await toBlob(canvas);
    await ctx.services.files.save(state.render.destination, name, file);
    await record(ctx, file, name, width, height, cameraName(state, state.camera.cameras[cam.id]), (Date.now() - started) / 1000);
    ctx.ui.toast(t('deliver.done', { n: 1, name }));
    return true;
  });
}
