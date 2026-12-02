// Draws frames of the Video workspace's edit in the browser (phase WS3): the monitor's picture while editing and
// every frame of an export, from the same recipe (core/video-edit.ts `frameAt`), so what is exported is what was
// seen. A stage keeps the footage it has opened: a video element per video result (seeked to the instant a frame
// asks for), a bitmap per image. A layer is drawn whole on a scratch canvas (the background where its picture does
// not reach, then the picture, fitted) and laid on the frame with its opacity, its wipe or its shift, so a dissolve is
// a true mix and a push carries its bars with it. Then the wash of a dip, then the titles.

import { fitRect, frameAt, frameSources, type FrameLayer, type FrameRecipe, type VideoState } from '../core/video-edit';
import type { TransitionDirection, VideoTone } from '../data/video';

type Media = { kind: 'VIDEO'; el: HTMLVideoElement; url: string } | { kind: 'IMAGE'; bitmap: ImageBitmap } | { kind: 'MISSING' };

/** What a stage needs of the results history: a result's file, and its picture when the file is not one a page shows. */
export type FootageLoader = (source: string) => Promise<{ file: Blob; display: Blob | null } | null>;

const TONE: Record<VideoTone, string> = { BLACK: '#000000', WHITE: '#ffffff' };
const VECTOR: Record<TransitionDirection, [number, number]> = { LEFT: [-1, 0], RIGHT: [1, 0], UP: [0, -1], DOWN: [0, 1] };

function once(el: HTMLMediaElement, event: string, ms: number): Promise<boolean> {
  return new Promise((resolve) => {
    const done = (ok: boolean) => {
      el.removeEventListener(event, yes);
      el.removeEventListener('error', no);
      clearTimeout(timer);
      resolve(ok);
    };
    const yes = () => done(true);
    const no = () => done(false);
    const timer = setTimeout(() => done(false), ms);
    el.addEventListener(event, yes);
    el.addEventListener('error', no);
  });
}

export class VideoStage {
  private media = new Map<string, Promise<Media>>();
  private scratch: HTMLCanvasElement | null = null;
  private disposed = false;
  /** Called when a video that was still seeking has its frame: the monitor draws again. */
  onFrame: (() => void) | null = null;

  constructor(private readonly load: FootageLoader) {}

  /** Opens a source (once): a video element ready to be seeked, or a bitmap. A source that is gone is MISSING. */
  open(source: string, kind: FrameLayer['kind']): Promise<Media> {
    let m = this.media.get(source);
    if (!m) {
      m = this.openNow(source, kind).catch((): Media => ({ kind: 'MISSING' }));
      this.media.set(source, m);
    }
    return m;
  }

  private async openNow(source: string, kind: FrameLayer['kind']): Promise<Media> {
    const blobs = await this.load(source);
    if (!blobs || this.disposed) return { kind: 'MISSING' };
    if (kind === 'IMAGE') return { kind: 'IMAGE', bitmap: await createImageBitmap(blobs.display ?? blobs.file) };
    const el = document.createElement('video');
    el.muted = true;
    el.playsInline = true;
    el.preload = 'auto';
    const url = URL.createObjectURL(blobs.file);
    el.src = url;
    const ok = el.readyState >= 2 || (await once(el, 'loadeddata', 15000));
    if (!ok) {
      URL.revokeObjectURL(url);
      return { kind: 'MISSING' };
    }
    el.addEventListener('seeked', () => this.onFrame?.());
    return { kind: 'VIDEO', el, url };
  }

  /** Whether every source of the recipe is open and none is missing. */
  async ready(recipe: FrameRecipe): Promise<boolean> {
    const all = await Promise.all(recipe.layers.map((l) => this.open(l.source, l.kind)));
    return all.every((m) => m.kind !== 'MISSING');
  }

  /** The sources of an edit that cannot be opened (deleted from the history): an export says so instead of starting. */
  async missing(video: VideoState): Promise<string[]> {
    const out: string[] = [];
    for (const c of video.clips) if ((await this.open(c.source, c.kind)).kind === 'MISSING' && !out.includes(c.name)) out.push(c.name);
    return out;
  }

  /**
   * Draws a frame. `exact`: every video is seeked to its instant and waited for (an export); otherwise the videos are
   * asked for their instant and drawn as they are now (the monitor: `onFrame` says when a late one has arrived).
   */
  async draw(g: CanvasRenderingContext2D, w: number, h: number, recipe: FrameRecipe, exact: boolean): Promise<void> {
    g.save();
    g.globalAlpha = 1;
    g.fillStyle = TONE[recipe.background];
    g.fillRect(0, 0, w, h);
    for (const layer of recipe.layers) {
      const m = await this.open(layer.source, layer.kind);
      if (this.disposed) break;
      if (m.kind === 'VIDEO') await this.seek(m.el, layer.time, exact);
      const pic = this.layerPicture(m, layer, w, h, recipe.background);
      g.save();
      g.globalAlpha = Math.min(1, Math.max(0, layer.opacity));
      if (layer.shift) {
        const [dx, dy] = VECTOR[layer.shift.direction];
        g.translate(Math.round(dx * layer.shift.amount * w), Math.round(dy * layer.shift.amount * h));
      }
      if (layer.reveal) {
        // The uncovered part grows from the side the incoming clip comes from (opposite to where it travels).
        const a = Math.min(1, Math.max(0, layer.reveal.amount));
        const [dx, dy] = VECTOR[layer.reveal.direction];
        g.beginPath();
        if (dx !== 0) g.rect(dx < 0 ? w * (1 - a) : 0, 0, w * a, h);
        else g.rect(0, dy < 0 ? h * (1 - a) : 0, w, h * a);
        g.clip();
      }
      g.drawImage(pic, 0, 0);
      g.restore();
    }
    if (recipe.wash && recipe.wash.amount > 0) {
      g.globalAlpha = Math.min(1, recipe.wash.amount);
      g.fillStyle = TONE[recipe.wash.tone];
      g.fillRect(0, 0, w, h);
    }
    for (const { title, opacity } of recipe.titles) {
      const px = Math.max(4, (title.size / 100) * h);
      g.globalAlpha = Math.min(1, Math.max(0, opacity));
      g.font = `600 ${px}px system-ui, -apple-system, "Segoe UI", Roboto, sans-serif`;
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      const lines = title.text.split('\n').slice(0, 6);
      const y0 = (title.place === 'UPPER' ? 0.14 : title.place === 'CENTER' ? 0.5 : 0.86) * h - ((lines.length - 1) * px * 1.2) / 2;
      // A soft edge of the other tone keeps the letters readable over any picture.
      g.shadowColor = TONE[title.tone === 'WHITE' ? 'BLACK' : 'WHITE'];
      g.shadowBlur = px * 0.18;
      g.fillStyle = TONE[title.tone];
      lines.forEach((line, i) => g.fillText(line, w / 2, y0 + i * px * 1.2, w * 0.94));
      g.shadowBlur = 0;
    }
    g.restore();
  }

  /** A layer as a whole picture of the frame's size: the background, and its source fitted over it. */
  private layerPicture(m: Media, layer: FrameLayer, w: number, h: number, background: VideoTone): HTMLCanvasElement {
    const c = (this.scratch ??= document.createElement('canvas'));
    if (c.width !== w || c.height !== h) {
      c.width = w;
      c.height = h;
    }
    const g = c.getContext('2d')!;
    g.globalAlpha = 1;
    g.fillStyle = TONE[background];
    g.fillRect(0, 0, w, h);
    if (m.kind === 'VIDEO' && m.el.readyState >= 2 && m.el.videoWidth > 0) {
      const r = fitRect(m.el.videoWidth, m.el.videoHeight, w, h, layer.fit);
      g.drawImage(m.el, r.x, r.y, r.w, r.h);
    } else if (m.kind === 'IMAGE') {
      const r = fitRect(m.bitmap.width, m.bitmap.height, w, h, layer.fit);
      g.drawImage(m.bitmap, r.x, r.y, r.w, r.h);
    }
    return c;
  }

  private async seek(el: HTMLVideoElement, time: number, exact: boolean): Promise<void> {
    const t = Math.max(0, Number.isFinite(el.duration) ? Math.min(time, Math.max(0, el.duration - 0.001)) : time);
    if (Math.abs(el.currentTime - t) < 0.002 && !el.seeking) return;
    if (!exact) {
      // The monitor: one seek at a time; a newer instant is asked for when this one lands (`onFrame` draws again).
      if (!el.seeking) el.currentTime = t;
      return;
    }
    if (el.seeking) await once(el, 'seeked', 5000);
    if (Math.abs(el.currentTime - t) < 0.002) return;
    el.currentTime = t;
    await once(el, 'seeked', 5000);
  }

  dispose(): void {
    this.disposed = true;
    this.onFrame = null;
    for (const p of this.media.values()) {
      void p.then((m) => {
        if (m.kind === 'VIDEO') {
          m.el.removeAttribute('src');
          m.el.load();
          URL.revokeObjectURL(m.url);
        } else if (m.kind === 'IMAGE') m.bitmap.close?.();
      });
    }
    this.media.clear();
  }
}

/** The instant frame `n` of an export shows: the middle of the frame, so a source frame is never asked for at its edge. */
export function exportTime(n: number, fps: number): number {
  return (n + 0.5) / fps;
}

export interface ExportProgress {
  frame: number;
  frames: number;
}

/** What encodes the frames of an export: the application's video writer (ui/ports.ts `VideoWriterPort`). */
export interface FrameSink {
  add(picture: Blob, index: number): Promise<void>;
}

/**
 * Draws every frame of the edit, in order, and gives each to `sink` as a PNG; returns the first frame's picture (the
 * result's). Throws an AbortError when `signal` aborts.
 */
export async function drawEdit(stage: VideoStage, video: VideoState, frames: number, sink: FrameSink, onProgress: (p: ExportProgress) => void, signal: AbortSignal): Promise<Blob> {
  const canvas = document.createElement('canvas');
  canvas.width = video.width;
  canvas.height = video.height;
  const g = canvas.getContext('2d')!;
  let first: Blob | null = null;
  for (let n = 0; n < frames; n++) {
    if (signal.aborted) throw new DOMException('aborted', 'AbortError');
    const recipe = frameAt(video, exportTime(n, video.fps));
    await stage.draw(g, video.width, video.height, recipe, true);
    const png = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
    if (!png) throw new Error('the frame could not be made a picture');
    first ??= png;
    await sink.add(png, n);
    onProgress({ frame: n + 1, frames });
  }
  if (!first) throw new Error('the edit has no frames');
  return first;
}

export { frameSources };
