// Line drawing (phase Y6): what the render window's Line drawing mode does when it is asked to make one. The edges
// of the product's visible parts are projected with the chosen camera (core/line-drawing.ts), drawn on a canvas for
// the PNG and written as paths for the SVG; both go through the platform's save (a folder, or the downloads) and the
// PNG goes into the results box like an image. No ray tracing and no queue: it takes a moment.

import { buildLineDrawing, lineCamera, lineDrawingSvg, sceneLineMeshes, type LineDrawing } from '../core/line-drawing';
import { outputFileName } from '../core/name-template';
import type { RenderSettings } from '../core/render';
import type { ResultMeta } from '../core/results';
import type { ProjectState } from '../core/store';
import { lineDrawingPng } from '../render/line-canvas';
import { cameraName } from './names';
import type { Ctx } from './reactive';
import { ensureProjectId, nameValues, recordResult, resultId, thumbnailOf } from './render-queue';
import { t } from './strings';

let runs = 0;

/** The camera of the settings: the one chosen, or the active one (a line drawing is of one view). */
export function lineCameraId(state: ProjectState, s: Pick<RenderSettings, 'camera'>): string {
  return s.camera.kind === 'ONE' && state.camera.cameras[s.camera.id] ? s.camera.id : state.camera.active;
}

/** The file names of a line drawing: the PNG and the SVG share the name the template gives. */
export function lineFileNames(state: ProjectState, s: RenderSettings, n: number): { png: string; svg: string } {
  const cam = lineCameraId(state, s);
  const values = nameValues(state, { seq: n, settings: s }, cam, n);
  return { png: outputFileName(s.name, values, 'png'), svg: outputFileName(s.name, values, 'svg') };
}

/** The line drawing of the project as it is, at the size of the settings. Null when there is nothing visible to draw. */
export function drawingOf(state: ProjectState, s: RenderSettings, width = s.width, height = s.height): LineDrawing | null {
  const meshes = sceneLineMeshes(state);
  if (meshes.length === 0) return null;
  const cam = lineCamera(state, lineCameraId(state, s));
  return buildLineDrawing(meshes, cam, width, height, s.lines);
}

/** Makes the line drawing of the settings: writes the files it asks for and records the PNG in the results. */
export async function makeLineDrawing(ctx: Ctx, s: RenderSettings): Promise<void> {
  const state = ctx.store.get();
  const started = Date.now();
  try {
    const drawing = drawingOf(state, s);
    if (!drawing) {
      ctx.ui.toast(t('lines.empty'));
      return;
    }
    const n = state.render.seq + 1 + runs++;
    const names = lineFileNames(state, s, n);
    const where = s.destination.kind === 'FOLDER' ? ({ kind: 'FOLDER', id: s.destination.id, name: s.destination.name } as const) : ({ kind: 'DOWNLOADS' } as const);
    let saved: 'FOLDER' | 'DOWNLOAD' = 'DOWNLOAD';
    let png: Blob | null = null;
    if (s.lines.files !== 'SVG') {
      png = await lineDrawingPng(drawing, s.lines);
      saved = await ctx.services.files.save(s.destination, names.png, png);
    }
    if (s.lines.files !== 'PNG') {
      const svg = new Blob([lineDrawingSvg(drawing, s.lines, state.meta.name)], { type: 'image/svg+xml' });
      saved = await ctx.services.files.save(s.destination, names.svg, svg);
    }
    if (png) {
      const camId = lineCameraId(state, s);
      const meta: ResultMeta = {
        id: resultId(Date.now()),
        jobId: `lines${n}`,
        project: ensureProjectId(ctx),
        name: names.png,
        createdAt: Date.now(),
        width: drawing.width,
        height: drawing.height,
        dpi: s.dpi,
        samples: 0,
        seconds: (Date.now() - started) / 1000,
        cameraId: camId,
        camera: cameraName(state, state.camera.cameras[camId]),
        format: 'PNG',
        bitDepth: 8,
        savedTo: saved === 'FOLDER' && where.kind === 'FOLDER' ? where : { kind: 'DOWNLOADS' },
        thumb: await thumbnailOf(png),
        bytes: png.size,
      };
      await recordResult(ctx, meta, { file: png, display: null, width: drawing.width, height: drawing.height, samples: 0, seconds: meta.seconds });
    }
    ctx.ui.toast(t('lines.done', { name: s.lines.files === 'SVG' ? names.svg : names.png }));
  } catch (err) {
    ctx.ui.toast(t('lines.failed', { why: err instanceof Error ? err.message : String(err) }));
  }
}
