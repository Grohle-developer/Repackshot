// Line drawing on a canvas (phase Y6): the PNG of a line drawing and the live preview in the render window. The drawing
// itself (core/line-drawing.ts) is pure; this only strokes it, antialiased, in the order paper, hidden, visible,
// silhouette.

import { DASHED_OPACITY, FAINT_OPACITY, dashFor, lineColours, penWidth, polylines, type LineClass, type LineDrawing, type LineStyle } from '../core/line-drawing';

/** The part of CanvasRenderingContext2D that is used (a test can pass a recorder). */
export interface Stroker {
  fillStyle: string | CanvasGradient | CanvasPattern;
  strokeStyle: string | CanvasGradient | CanvasPattern;
  lineWidth: number;
  lineCap: CanvasLineCap;
  lineJoin: CanvasLineJoin;
  globalAlpha: number;
  setLineDash(segments: number[]): void;
  clearRect(x: number, y: number, w: number, h: number): void;
  fillRect(x: number, y: number, w: number, h: number): void;
  beginPath(): void;
  moveTo(x: number, y: number): void;
  lineTo(x: number, y: number): void;
  stroke(): void;
}

/** What a canvas must be for `lineDrawingPng`. */
export interface LineCanvas {
  width: number;
  height: number;
  getContext(kind: '2d'): Stroker | null;
  toBlob(done: (blob: Blob | null) => void, type?: string): void;
}

/** Strokes the drawing onto a context, `scale` times as big (1: its own pixel frame). */
export function drawLineDrawing(ctx: Stroker, d: LineDrawing, style: LineStyle, scale = 1): void {
  const { ink, paper } = lineColours(style.theme);
  ctx.setLineDash([]);
  ctx.globalAlpha = 1;
  ctx.clearRect(0, 0, d.width * scale, d.height * scale);
  if (!style.transparent) {
    ctx.fillStyle = paper;
    ctx.fillRect(0, 0, d.width * scale, d.height * scale);
  }
  ctx.strokeStyle = ink;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  const pass = (cls: LineClass) => {
    if (cls === 'HIDDEN' && style.hidden === 'REMOVED') return;
    const lines = polylines(d.segments.filter((s) => s.cls === cls));
    if (lines.length === 0) return;
    ctx.lineWidth = penWidth(style, cls) * scale;
    ctx.globalAlpha = cls !== 'HIDDEN' ? 1 : style.hidden === 'DASHED' ? DASHED_OPACITY : FAINT_OPACITY;
    ctx.setLineDash(cls === 'HIDDEN' && style.hidden === 'DASHED' ? dashFor(style.widthHidden).map((x) => x * scale) : []);
    ctx.beginPath();
    for (const p of lines) {
      ctx.moveTo(p[0] * scale, p[1] * scale);
      for (let i = 2; i < p.length; i += 2) ctx.lineTo(p[i] * scale, p[i + 1] * scale);
    }
    ctx.stroke();
  };
  pass('HIDDEN');
  pass('VISIBLE');
  pass('SILHOUETTE');
  ctx.globalAlpha = 1;
  ctx.setLineDash([]);
}

/** A canvas of the drawing's size with the drawing on it. */
export function lineDrawingCanvas(d: LineDrawing, style: LineStyle, make: (w: number, h: number) => LineCanvas = defaultCanvas): LineCanvas {
  const c = make(d.width, d.height);
  c.width = d.width;
  c.height = d.height;
  const ctx = c.getContext('2d');
  if (!ctx) throw new Error('canvas');
  drawLineDrawing(ctx, d, style, 1);
  return c;
}

/** The PNG of the drawing, at the size of the drawing (the render size). */
export function lineDrawingPng(d: LineDrawing, style: LineStyle, make: (w: number, h: number) => LineCanvas = defaultCanvas): Promise<Blob> {
  const c = lineDrawingCanvas(d, style, make);
  return new Promise((resolve, reject) => c.toBlob((b) => (b ? resolve(b) : reject(new Error('encode'))), 'image/png'));
}

function defaultCanvas(w: number, h: number): LineCanvas {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c as unknown as LineCanvas;
}
