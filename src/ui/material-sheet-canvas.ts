// Material sheet (phase Y9) on a canvas: the surface the sheet is drawn on, the decoding of the engine's pictures and the
// file the page leaves as. The app's own font (the interface's `--font`) draws the words; a chrome-free page, so the text is
// dark on white and grey and light on black (core/material-sheet.ts `sheetInk`).

import type { SheetDeps, SheetImage, SheetSurface } from './material-sheet-run';
import type { FrameRequest, FrameResult } from './ports';

const FONT = "Inter, system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif";

const css = (rgb: readonly number[]): string => `rgb(${rgb[0]}, ${rgb[1]}, ${rgb[2]})`;

/** A canvas as a sheet surface. */
export function canvasSurface(width: number, height: number): SheetSurface & { canvas: HTMLCanvasElement } {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d')!;
  const font = (size: number, bold: boolean) => `${bold ? '600 ' : ''}${size}px ${FONT}`;
  return {
    canvas,
    width,
    height,
    fill: (rgb, x, y, w, h) => {
      ctx.fillStyle = css(rgb);
      ctx.fillRect(x, y, w, h);
    },
    image: (img, x, y, w, h) => {
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(img as ImageBitmap, x, y, w, h);
    },
    measure: (text, size, bold) => {
      ctx.font = font(size, bold);
      return ctx.measureText(text).width;
    },
    text: (text, x, y, size, rgb, bold) => {
      ctx.font = font(size, bold);
      ctx.fillStyle = css(rgb);
      ctx.textBaseline = 'alphabetic';
      ctx.fillText(text, x, y);
    },
  };
}

/** The sheet's outside: the platform's engine, the browser's decoder and the canvas's encoders. */
export function canvasSheetDeps(renderFrame: (req: FrameRequest) => Promise<FrameResult>): SheetDeps {
  return {
    renderFrame,
    decode: (file): Promise<SheetImage> => createImageBitmap(file),
    surface: (w, h) => canvasSurface(w, h),
    encode: (surface, type) =>
      new Promise((resolve, reject) => {
        (surface as ReturnType<typeof canvasSurface>).canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('The picture could not be made'))), type, 0.92);
      }),
  };
}
