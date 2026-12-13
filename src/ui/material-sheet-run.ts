// Material sheet (phase Y9): what the dialog's Make sheet does. Each ball is rendered with the engine (`services.renderFrame`,
// the path tracer, never the preview: the same material evaluation as any render, wear and labels included) from its own tile
// project (core/material-sheet.ts: the same studio and the same camera for every ball), one after another with the progress
// "Ball 3 of 24" and a signal that stops it; the pictures are then laid out on a surface (a canvas in the browser, anything
// that draws in the tests) with the names under them and the title over them, and the sheet leaves as a PNG or, with a JPEG of
// the page, as a PDF (core/pdf.ts). The sheet lands in the results box as one image.
//
// The job is not a row of the render queue: the queue's jobs are renders of the project and have their own settings, files and
// history. The sheet takes the engine as the queue does (it refuses while the queue is rendering) and reports its own progress.

import { SHEET_BACKGROUND_RGB, SHEET_SAMPLES, sheetInk, sheetLayout, labelLines, type SheetLabelled, type SheetLayout, type SheetOptions, type SheetTile } from '../core/material-sheet';
import { writePdf, type PdfText } from '../core/pdf';
import type { FrameRequest, FrameResult } from './ports';

/** A picture the surface can draw: opaque to this file (a bitmap, or whatever the stand-in is). */
export type SheetImage = object;

export type Rgb = readonly [number, number, number];

/** What the sheet is drawn on. The canvas version is in material-sheet-canvas.ts. */
export interface SheetSurface {
  readonly width: number;
  readonly height: number;
  fill(rgb: Rgb, x: number, y: number, w: number, h: number): void;
  image(img: SheetImage, x: number, y: number, w: number, h: number): void;
  /** Width of the text at the size, pixels. */
  measure(text: string, size: number, bold: boolean): number;
  /** Draws the text with its baseline at `y` and its left edge at `x`. */
  text(text: string, x: number, y: number, size: number, rgb: Rgb, bold: boolean): void;
}

/** A line of text as it was drawn (the PDF repeats it, invisible, so it can be searched). */
export type SheetText = PdfText;

/** The text cut with an ellipsis to fit `maxWidth`. */
export function fitText(text: string, maxWidth: number, measure: (s: string) => number): string {
  if (measure(text) <= maxWidth) return text;
  const chars = [...text];
  let n = chars.length;
  while (n > 1 && measure(chars.slice(0, n).join('').trimEnd() + '…') > maxWidth) n--;
  return chars.slice(0, n).join('').trimEnd() + '…';
}

/**
 * Paints the sheet: the background, the title, each ball over its cell and the lines of text under it. `images[i]` is the ball
 * of `entries[i]`, or null for a ball that could not be rendered (its cell stays empty, its name still there). Returns the
 * text it drew.
 */
export function composeSheet(surface: SheetSurface, layout: SheetLayout, entries: readonly SheetLabelled[], images: readonly (SheetImage | null)[], o: Pick<SheetOptions, 'ballPx' | 'gap' | 'labels' | 'title' | 'background'>): SheetText[] {
  const ink = sheetInk(o.background);
  const runs: SheetText[] = [];
  surface.fill(SHEET_BACKGROUND_RGB[o.background], 0, 0, layout.width, layout.height);
  const put = (text: string, centre: number, y: number, size: number, bold: boolean, maxWidth: number): void => {
    const fitted = fitText(text, maxWidth, (s) => surface.measure(s, size, bold));
    const x = Math.round(centre - surface.measure(fitted, size, bold) / 2);
    surface.text(fitted, x, y, size, ink, bold);
    runs.push({ x, y, size, text: fitted });
  };
  if (o.title.length > 0) put(o.title, layout.width / 2, layout.titleY, layout.titlePx, true, layout.width - 2 * layout.margin);
  entries.forEach((entry, i) => {
    const cell = layout.cells[i];
    if (!cell) return;
    const img = images[i];
    if (img) surface.image(img, cell.x, cell.y, o.ballPx, o.ballPx);
    labelLines(entry, o.labels).forEach((line, k) => put(line, cell.textX, cell.textY + k * layout.lineHeight, layout.fontPx, k === 0, o.ballPx + o.gap));
  });
  return runs;
}

/** What the sheet needs from outside: the engine, a way to read its pictures and to make the output. */
export interface SheetDeps {
  /** `services.renderFrame`. */
  renderFrame(req: FrameRequest): Promise<FrameResult>;
  /** The engine's picture of a ball, as something the surface draws. */
  decode(file: Blob): Promise<SheetImage>;
  surface(width: number, height: number): SheetSurface;
  /** The surface's content as a file: PNG, or JPEG (the page of a PDF). */
  encode(surface: SheetSurface, type: 'image/png' | 'image/jpeg'): Promise<Blob>;
}

export interface SheetResult {
  /** The sheet: a PNG or a PDF, as the options say. */
  file: Blob;
  /** The sheet as a PNG, whatever the output (the results box shows pictures). */
  picture: Blob;
  width: number;
  height: number;
  /** Balls that were rendered, and those that failed (their cells are empty). */
  rendered: number;
  failed: number;
  seconds: number;
}

/** The request the engine gets for a ball: square, transparent (the sheet paints the background), the samples of the quality. */
export function tileRequest(tile: SheetTile, o: Pick<SheetOptions, 'ballPx' | 'quality'>, signal?: AbortSignal): FrameRequest {
  return {
    width: o.ballPx,
    height: o.ballPx,
    finishBy: 'SAMPLES',
    maxSamples: SHEET_SAMPLES[o.quality],
    maxSeconds: 3600,
    transparent: true,
    format: 'PNG',
    bitDepth: 8,
    jpegQuality: 92,
    dpi: 72,
    state: tile.state,
    imageName: `ball-${tile.index + 1}.png`,
    ...(signal ? { signal } : {}),
  };
}

/** Thrown when the signal stopped the sheet. */
export class SheetStopped extends Error {
  constructor() {
    super('stopped');
  }
}

/**
 * Renders every ball, lays the sheet out and makes the file. `progress(done, total)` is called as each ball starts
 * (`done` is how many are finished before it) and once at the end. A ball the engine fails on leaves its cell empty and is
 * counted; the engine not being there at all (every ball failing) is an error, not an empty sheet.
 */
export async function runMaterialSheet(deps: SheetDeps, tiles: readonly SheetTile[], o: SheetOptions, progress: (done: number, total: number) => void = () => {}, signal?: AbortSignal): Promise<SheetResult> {
  const started = Date.now();
  const entries = tiles.map((t) => t.entry);
  const images: (SheetImage | null)[] = [];
  let failed = 0;
  let lastError: unknown = null;
  for (const tile of tiles) {
    if (signal?.aborted) throw new SheetStopped();
    progress(tile.index, tiles.length);
    try {
      const out = await deps.renderFrame(tileRequest(tile, o, signal));
      images.push(await deps.decode(out.file));
    } catch (err) {
      if (signal?.aborted) throw new SheetStopped();
      failed++;
      lastError = err;
      images.push(null);
    }
  }
  if (tiles.length > 0 && failed === tiles.length) throw lastError instanceof Error ? lastError : new Error(String(lastError));
  progress(tiles.length, tiles.length);
  const layout = sheetLayout(tiles.length, o);
  const surface = deps.surface(layout.width, layout.height);
  const runs = composeSheet(surface, layout, entries, images, o);
  const picture = await deps.encode(surface, 'image/png');
  let file = picture;
  if (o.output === 'PDF') {
    const jpeg = await deps.encode(surface, 'image/jpeg');
    const pdf = writePdf({ width: layout.width, height: layout.height, jpeg: new Uint8Array(await jpeg.arrayBuffer()), jpegWidth: layout.width, jpegHeight: layout.height, ...(o.title ? { title: o.title } : {}), text: runs });
    file = new Blob([pdf as Uint8Array<ArrayBuffer>], { type: 'application/pdf' });
  }
  return { file, picture, width: layout.width, height: layout.height, rendered: tiles.length - failed, failed, seconds: (Date.now() - started) / 1000 };
}
