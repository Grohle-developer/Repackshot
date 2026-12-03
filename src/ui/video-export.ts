// Exporting the Video workspace's edit (phase WS3): every frame drawn in the browser (ui/video-player.ts), encoded by
// the same writer the render queue's videos use (WebCodecs behind `services.video`), saved where the renders go, and
// recorded as a result of the project: a video the history keeps, so it plays in the project's results and can be cut
// again. One export at a time; it goes on when the workspace changes, and Cancel stops it.
//
// N7: with its sound, mixed from the same pieces the monitor plays (ui/video-sound.ts) and as long as the frames to the
// sample. A container whose sound this system does not encode is not written when the other one's is: it says so and
// offers it. Where neither is, the video goes without sound, said beforehand.

import { videoExtension, videoLabel, type VideoCodec } from '../core/render';
import type { ResultMeta } from '../core/results';
import { editFrames } from '../core/video-edit';
import { soundPlan } from '../core/video-sound';
import type { FrameResult } from './ports';
import type { Ctx } from './reactive';
import { ensureProjectId, recordResult, resultId, thumbnailOf } from './render-queue';
import { formatNumber, getLang, t } from './strings';
import { missingNames, soundBank, sourceFile } from './video';
import { VideoStage, drawEdit } from './video-player';
import { mixEdit, soundsOf } from './video-sound';

let running: AbortController | null = null;

/** The containers this system encodes, in the order they are offered. */
export function exportContainers(ctx: Ctx): VideoCodec[] {
  const s = ctx.ui.get().video;
  return (['MP4', 'WEBM'] as const).filter((c) => !!s?.[c]);
}

/** The container an export uses: the one chosen when this system encodes it, else the first it does; null: none. */
export function exportContainer(ctx: Ctx): VideoCodec | null {
  const all = exportContainers(ctx);
  const want = ctx.ui.get().videoEdit.container;
  return all.includes(want) ? want : (all[0] ?? null);
}

/**
 * N7: what an export does with the edit's sound in `container`: NONE, it has none; the codec it is written with; OTHER, this
 * system encodes the other container's sound and not this one's; SILENT, it encodes neither.
 */
export function exportSound(ctx: Ctx, container: VideoCodec): 'NONE' | 'AAC' | 'OPUS' | 'OTHER' | 'SILENT' {
  if (soundPlan(ctx.store.get().video).length === 0) return 'NONE';
  const s = ctx.ui.get().videoSound;
  const own = s?.[container];
  if (own) return own;
  const other: VideoCodec = container === 'MP4' ? 'WEBM' : 'MP4';
  return s?.[other] && exportContainers(ctx).includes(other) ? 'OTHER' : 'SILENT';
}

/** The sentence for a container whose sound is not encoded here while the other one's is. */
export function soundOtherText(container: VideoCodec): string {
  return t('video.soundOther', container === 'MP4' ? { video: 'MP4', codec: 'AAC', other: 'WebM' } : { video: 'WebM', codec: 'Opus', other: 'MP4' });
}

/** The file name of an export: the project's name and `_video`, numbered when the project already has one so named. */
export function exportName(ctx: Ctx, container: VideoCodec): string {
  const st = ctx.store.get();
  const base = `${(st.meta.name || t('app.untitled')).replace(/[\\/:*?"<>|]+/g, '_').trim() || 'video'}_video`;
  const ext = videoExtension(container);
  const taken = new Set(ctx.ui.get().results.map((r) => r.name));
  let name = `${base}.${ext}`;
  for (let n = 2; taken.has(name) && n < 1000; n++) name = `${base}_${n}.${ext}`;
  return name;
}

export function isExporting(ctx: Ctx): boolean {
  return ctx.ui.get().videoExport !== null;
}

export function cancelExport(): void {
  running?.abort();
}

/** Exports the edit. Resolves with the result's id, or null when it did not finish (it says why in a toast). */
export async function exportVideo(ctx: Ctx): Promise<string | null> {
  const { store, ui } = ctx;
  if (running || ui.get().videoExport) return null;
  const video = store.get().video;
  const frames = editFrames(video);
  if (frames === 0) {
    ui.toast(t('video.exportEmpty'));
    return null;
  }
  const port = ctx.services.video;
  const container = exportContainer(ctx);
  if (!port || !container) {
    ui.toast(t('video.exportCannot'));
    return null;
  }
  const sound = exportSound(ctx, container);
  if (sound === 'OTHER') {
    ui.toast(soundOtherText(container));
    return null;
  }
  if (sound === 'SILENT') ui.toast(t('video.soundNone'));
  const stage = new VideoStage((id) => sourceFile(ctx, id));
  const abort = new AbortController();
  running = abort;
  const name = exportName(ctx, container);
  ui.set({ videoExport: { frame: 0, frames, name } });
  const started = Date.now();
  let writer: Awaited<ReturnType<typeof port.open>> | null = null;
  try {
    const missing = [...new Set([...missingNames(ctx), ...(await stage.missing(video))])];
    if (missing.length > 0) {
      ui.toast(t('video.exportMissing', { names: missing.join(', ') }));
      return null;
    }
    // The sound first: what cannot be read is said before the frames are drawn, not after.
    const plan = sound === 'NONE' || sound === 'SILENT' ? [] : soundPlan(video);
    const { sounds, silent } = await soundsOf(soundBank(ctx), plan);
    if (silent.length > 0) {
      const names = [...new Set([...video.clips, ...video.audio].filter((c) => silent.includes(c.source)).map((c) => c.name))];
      ui.toast(t('video.soundUnread', { names: names.join(', ') }));
      return null;
    }
    writer = await port.open({ container, width: video.width, height: video.height, fps: video.fps });
    let last = 0;
    const first = await drawEdit(
      stage,
      video,
      frames,
      writer,
      (p) => {
        // The interface hears of it a few times a second, and of the last frame.
        const now = Date.now();
        if (p.frame < p.frames && now - last < 150) return;
        last = now;
        ui.set({ videoExport: { frame: p.frame, frames: p.frames, name } });
      },
      abort.signal,
    );
    let clipped = 0;
    if (plan.length > 0 && writer.addSound) {
      const mix = await mixEdit(plan, sounds, frames / video.fps);
      await writer.addSound(mix, abort.signal);
      clipped = mix.peak;
    }
    const file = await writer.finish();
    if (abort.signal.aborted) throw new DOMException('aborted', 'AbortError');
    const dest = store.get().render.destination;
    if (dest.kind === 'FOLDER') await ctx.services.files.ensureAccess(dest.id);
    const where = await ctx.services.files.save(dest, name, file);
    const meta: ResultMeta = {
      id: resultId(Date.now()),
      jobId: 'video-edit',
      project: ensureProjectId(ctx),
      name,
      createdAt: Date.now(),
      width: video.width,
      height: video.height,
      dpi: 72,
      samples: 0,
      seconds: (Date.now() - started) / 1000,
      cameraId: null,
      camera: t('video.resultCamera'),
      format: 'PNG',
      bitDepth: 8,
      savedTo: where === 'FOLDER' && dest.kind === 'FOLDER' ? dest : { kind: 'DOWNLOADS' },
      frame: 1,
      frames,
      video: { name, codec: writer.track, fps: video.fps, frames, kept: true, ...(plan.length > 0 ? { sound } : {}) },
      thumb: await thumbnailOf(first),
      bytes: file.size + first.size,
    };
    await recordResult(ctx, meta, { file, display: first } as FrameResult);
    ui.toast(where === 'FOLDER' && dest.kind === 'FOLDER' ? t('video.exportedFolder', { name, folder: dest.name, video: videoLabel(container, writer.track) }) : t('video.exported', { name, video: videoLabel(container, writer.track) }));
    if (clipped > 1.0001) ui.toast(t('video.soundClipped', { db: formatNumber(20 * Math.log10(clipped), getLang(), 1) }));
    return meta.id;
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') ui.toast(t('video.exportCancelled'));
    else ui.toast(t('video.exportFailed', { reason: err instanceof Error ? err.message : String(err) }));
    return null;
  } finally {
    writer?.close();
    stage.dispose();
    running = null;
    ui.set({ videoExport: null });
  }
}
