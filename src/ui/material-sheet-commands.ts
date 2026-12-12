// Material sheet (phase Y9): opening the dialog from File ▸ Export, the palette and the library, and making the sheet: the
// balls rendered by the engine (ui/material-sheet-run.ts), the file saved through the platform and the picture put in the
// results box. See core/material-sheet.ts for what goes on the sheet.

import { sheetEntries, sheetFileName, sheetPlan, type SheetNamer, type SheetOptions, type SheetSource } from '../core/material-sheet';
import type { ResultMeta } from '../core/results';
import { saveExport } from './commands';
import { canvasSheetDeps } from './material-sheet-canvas';
import { SheetStopped, runMaterialSheet } from './material-sheet-run';
import { materialName } from './names';
import type { Ctx } from './reactive';
import { ensureProjectId, isRendering, recordResult, resultId, thumbnailOf } from './render-queue';
import { t, type StringKey } from './strings';

/** The interface's words for a material and its family. */
export function sheetNamer(): SheetNamer {
  return { name: (m) => materialName(m), family: (m) => t(`family.${m.family}` as StringKey) };
}

/** The entries a source gives now (what the dialog counts and the job renders). */
export function sourceEntries(ctx: Ctx, source: SheetSource) {
  return sheetEntries(ctx.store.get(), ctx.ui.get().library, source, sheetNamer());
}

/** Opens the dialog on a source; with nothing to show on any source it says so instead. */
export function openMaterialSheet(ctx: Ctx, source?: SheetSource): void {
  const pick: SheetSource = source ?? (sourceEntries(ctx, 'PROJECT_VISIBLE').length > 0 ? 'PROJECT_VISIBLE' : 'LIBRARY');
  if (sourceEntries(ctx, pick).length === 0 && sourceEntries(ctx, 'PROJECT_ALL').length === 0 && sourceEntries(ctx, 'LIBRARY').length === 0) {
    ctx.ui.toast(t('sheet.nothing'));
    return;
  }
  ctx.ui.set({ materialSheet: { source: pick } });
}

/**
 * Makes the sheet and saves it where the person says (the desktop) or downloads it (the browser); the picture goes in the
 * results box. False when nothing was written (stopped, nothing to show, the engine failed, or the save was cancelled).
 */
export async function makeMaterialSheet(ctx: Ctx, opts: SheetOptions, progress: (done: number, total: number) => void, signal: AbortSignal): Promise<boolean> {
  if (isRendering(ctx)) {
    ctx.ui.toast(t('sheet.busy'));
    return false;
  }
  const state = ctx.store.get();
  const entries = sourceEntries(ctx, opts.source);
  if (entries.length === 0) {
    ctx.ui.toast(t('sheet.nothing'));
    return false;
  }
  try {
    const tiles = sheetPlan(state, entries, opts);
    const r = await runMaterialSheet(canvasSheetDeps((req) => ctx.services.renderFrame(req)), tiles, opts, progress, signal);
    const name = sheetFileName(opts.title, state.meta.name, opts.output);
    const pdf = opts.output === 'PDF';
    const saved = await saveExport(ctx, r.file, name, t('dialog.exportSheet'), pdf ? { name: t('dialog.pdf'), extensions: ['pdf'] } : { name: t('dialog.pngImage'), extensions: ['png'] });
    const pngName = sheetFileName(opts.title, state.meta.name, 'PNG');
    const meta: ResultMeta = {
      id: resultId(Date.now()),
      jobId: `sheet${Date.now().toString(36)}`,
      project: ensureProjectId(ctx),
      name: pngName,
      createdAt: Date.now(),
      width: r.width,
      height: r.height,
      dpi: 72,
      samples: 0,
      seconds: r.seconds,
      cameraId: null,
      camera: t('sheet.title'),
      format: 'PNG',
      bitDepth: 8,
      savedTo: { kind: 'DOWNLOADS' },
      thumb: await thumbnailOf(r.picture),
      bytes: r.picture.size,
    };
    await recordResult(ctx, meta, { file: r.picture, display: null, width: r.width, height: r.height, samples: 0, seconds: r.seconds });
    if (r.failed > 0) ctx.ui.toast(t('sheet.someFailed', { n: r.failed }));
    if (saved) ctx.ui.toast(t('sheet.done', { name: saved, n: r.rendered }));
    return saved !== null;
  } catch (err) {
    if (err instanceof SheetStopped) {
      ctx.ui.toast(t('sheet.stopped'));
      return false;
    }
    ctx.ui.toast(t('sheet.failed', { reason: err instanceof Error ? err.message : String(err) }));
    return false;
  }
}
