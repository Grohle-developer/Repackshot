// Composition guides (phase Y5): thirds, the golden ratio, the golden spiral,
// diagonals, triangles, the centre cross and the safe areas, as pure functions
// of the size of the camera frame (the region the render covers, not the whole
// viewport). The viewport draws what comes out of here as thin grey lines over
// an SVG layer of the interface: the engine never sees them, so no render,
// capture, thumbnail or export can contain them.
//
// Coordinates follow the screen: x to the right, y down, the frame's top left
// corner at (0, 0), sizes in CSS pixels. Angles are radians in the same system
// (0 right, π/2 down), so an angle that grows turns the way the screen turns.

/** The guides a person can put on the camera frame. */
export type GuideKey = 'THIRDS' | 'GOLDEN' | 'SPIRAL' | 'DIAGONALS' | 'TRIANGLES' | 'CENTRE' | 'SAFE';

/** The catalogue's order: the menu lists them this way and the choice is saved this way. */
export const GUIDE_KEYS: readonly GuideKey[] = ['THIRDS', 'GOLDEN', 'SPIRAL', 'DIAGONALS', 'TRIANGLES', 'CENTRE', 'SAFE'];

/** The golden ratio, (1 + √5) / 2. */
export const PHI = (1 + Math.sqrt(5)) / 2;

/**
 * The choice the viewport remembers: which guides are on and how the golden
 * spiral is mirrored. Interface state, not project state (it is saved with the
 * layout, never undone, and never reaches the render).
 */
export interface CompositionGuides {
  /** The guides that show, in the catalogue's order. */
  on: readonly GuideKey[];
  /** The golden spiral mirrored horizontally: its eye moves to the other side. */
  spiralFlipH: boolean;
  /** The golden spiral mirrored vertically. */
  spiralFlipV: boolean;
}

/** All guides off, the spiral as drawn (its eye toward the frame's bottom right). */
export function defaultGuides(): CompositionGuides {
  return { on: [], spiralFlipH: false, spiralFlipV: false };
}

export function guideOn(g: CompositionGuides, key: GuideKey): boolean {
  return g.on.includes(key);
}

export function anyGuideOn(g: CompositionGuides): boolean {
  return g.on.length > 0;
}

/** The choice with one guide on or off (a new object: the interface store compares by reference; catalogue order). */
export function toggleGuide(g: CompositionGuides, key: GuideKey): CompositionGuides {
  const on = g.on.includes(key) ? g.on.filter((k) => k !== key) : GUIDE_KEYS.filter((k) => g.on.includes(k) || k === key);
  return { ...g, on };
}

/** The choice with the golden spiral mirrored the other way on one axis. */
export function toggleSpiralFlip(g: CompositionGuides, axis: 'H' | 'V'): CompositionGuides {
  return axis === 'H' ? { ...g, spiralFlipH: !g.spiralFlipH } : { ...g, spiralFlipV: !g.spiralFlipV };
}

/** The choice with every guide off (the spiral's flips are kept). */
export function guidesOff(g: CompositionGuides): CompositionGuides {
  return g.on.length === 0 ? g : { ...g, on: [] };
}

/** A stable key of the whole choice, for watchers that only redraw on a change. */
export function guidesKey(g: CompositionGuides): string {
  return `${g.on.join(',')}|${g.spiralFlipH ? 1 : 0}${g.spiralFlipV ? 1 : 0}`;
}

// ------------------------------------------------------------------ geometry

export interface GuideLine {
  readonly x1: number;
  readonly y1: number;
  readonly x2: number;
  readonly y2: number;
}

export interface GuideRect {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

/**
 * A circular arc: centre (cx, cy), radius r, from angle a0 to a1. A quarter
 * turn of the spiral sweeps |a1 - a0| = π / 2, towards a1 (a1 < a0 turns
 * counterclockwise on the screen).
 */
export interface GuideArc {
  readonly cx: number;
  readonly cy: number;
  readonly r: number;
  readonly a0: number;
  readonly a1: number;
}

export interface GuideGeometry {
  readonly lines: readonly GuideLine[];
  readonly rects: readonly GuideRect[];
  readonly arcs: readonly GuideArc[];
}

/** A point of an arc at `angle` radians (its ends at a0 and a1). */
export function arcPointAt(a: GuideArc, angle: number): [number, number] {
  return [a.cx + a.r * Math.cos(angle), a.cy + a.r * Math.sin(angle)];
}

/** Vertical and horizontal lines at the fractions `fs` of the frame (a grid). */
function gridLines(w: number, h: number, fs: readonly number[]): GuideLine[] {
  const out: GuideLine[] = [];
  for (const f of fs) {
    out.push({ x1: f * w, y1: 0, x2: f * w, y2: h });
    out.push({ x1: 0, y1: f * h, x2: w, y2: f * h });
  }
  return out;
}

/** Thirds: the frame cut in three each way. */
export function thirdsLines(w: number, h: number): GuideLine[] {
  return gridLines(w, h, [1 / 3, 2 / 3]);
}

/** The golden ratio (phi grid): the lines at the golden sections, 1/φ² and 1/φ of each side. */
export function goldenLines(w: number, h: number): GuideLine[] {
  return gridLines(w, h, [1 - 1 / PHI, 1 / PHI]);
}

/** Diagonals: corner to corner, both. */
export function diagonalLines(w: number, h: number): GuideLine[] {
  return [
    { x1: 0, y1: 0, x2: w, y2: h },
    { x1: w, y1: 0, x2: 0, y2: h },
  ];
}

/**
 * Triangles: each diagonal with the perpendiculars from the other two corners
 * (the diagonal and its "reciprocal" lines). Both diagonals, so the overlay is
 * the same whichever way the product is framed and needs no orientation of its
 * own; every perpendicular ends on its diagonal, inside the frame.
 */
export function triangleLines(w: number, h: number): GuideLine[] {
  const corners: readonly (readonly [number, number])[] = [
    [0, 0],
    [w, 0],
    [w, h],
    [0, h],
  ];
  const out: GuideLine[] = [];
  for (const [a, b] of [
    [0, 2],
    [1, 3],
  ] as const) {
    const [ax, ay] = corners[a];
    const [bx, by] = corners[b];
    out.push({ x1: ax, y1: ay, x2: bx, y2: by });
    const dx = bx - ax;
    const dy = by - ay;
    const len2 = dx * dx + dy * dy;
    for (let p = 0; p < 4; p++) {
      if (p === a || p === b) continue;
      const [px, py] = corners[p];
      const t = ((px - ax) * dx + (py - ay) * dy) / len2;
      out.push({ x1: px, y1: py, x2: ax + t * dx, y2: ay + t * dy });
    }
  }
  return out;
}

/** The centre cross: a horizontal and a vertical line through the middle. */
export function centreLines(w: number, h: number): GuideLine[] {
  return [
    { x1: w / 2, y1: 0, x2: w / 2, y2: h },
    { x1: 0, y1: h / 2, x2: w, y2: h / 2 },
  ];
}

/** The safe areas: action-safe at 90 % of the frame, title-safe at 80 %, both centred. */
export function safeRects(w: number, h: number): GuideRect[] {
  const inset = (f: number): GuideRect => ({ x: w * f, y: h * f, w: w * (1 - 2 * f), h: h * (1 - 2 * f) });
  return [inset(0.05), inset(0.1)];
}

/**
 * The golden spiral: four turns, each a quarter-circle arc in one square of the
 * whirling-squares tiling of a golden rectangle, the next square 1/φ of the
 * last, so the whole rectangle is covered once (what is left after the fourth
 * turn is 1/φ⁸ of its area, under 0.05 %). The rectangle is the largest φ : 1
 * rectangle that fits the frame, centred: wide as the frame when the frame is
 * at least φ : 1, its height otherwise, and the portrait of the same when the
 * frame is tall. `flipH` and `flipV` mirror the whole spiral inside the frame,
 * moving its eye to another corner.
 */
export function spiralArcs(w: number, h: number, flipH: boolean, flipV: boolean): GuideArc[] {
  const landscape = w >= h;
  const short = landscape ? Math.min(h, w / PHI) : Math.min(w, h / PHI);
  if (!(short > 0)) return [];
  const ox = (w - (landscape ? PHI * short : short)) / 2;
  const oy = (h - (landscape ? short : PHI * short)) / 2;
  // The four turns in a landscape host of short side 1: each arc centred at the
  // far corner of its square, starting where the last ended, sweeping -π/2
  // (counterclockwise on the screen), from the host's bottom left corner toward
  // the eye on its diagonal, 0.7236 of the way to the far corner.
  const turns: { readonly c: readonly [number, number]; readonly r: number; readonly a0: number }[] = [
    { c: [0, 0], r: 1, a0: Math.PI / 2 },
    { c: [PHI, 0], r: 1 / PHI, a0: Math.PI },
    { c: [PHI, 1], r: 1 / PHI ** 2, a0: (3 * Math.PI) / 2 },
    { c: [1, 1], r: 1 / PHI ** 3, a0: 2 * Math.PI },
  ];
  // Into the frame: transpose for a portrait host, then the mirrors. Each step
  // is a reflection and a reflection flips the sweep; two of them compose into
  // a rotation, which does not. The angles are read back from the mapped
  // points, which keeps every arc a true circle.
  const map = (x: number, y: number): [number, number] => {
    let px = (landscape ? x : y) + ox;
    let py = (landscape ? y : x) + oy;
    if (flipH) px = w - px;
    if (flipV) py = h - py;
    return [px, py];
  };
  const reflections = (landscape ? 0 : 1) + (flipH ? 1 : 0) + (flipV ? 1 : 0);
  const cw = reflections % 2 === 0;
  const out: GuideArc[] = [];
  for (const t of turns) {
    const [cx, cy] = map(t.c[0] * short, t.c[1] * short);
    const [sx, sy] = map(t.c[0] * short + t.r * short * Math.cos(t.a0), t.c[1] * short + t.r * short * Math.sin(t.a0));
    const a0 = Math.atan2(sy - cy, sx - cx);
    out.push({ cx, cy, r: t.r * short, a0, a1: a0 + (cw ? -Math.PI / 2 : Math.PI / 2) });
  }
  return out;
}

/**
 * The geometry of one guide in a frame of `w × h`, with the golden spiral's
 * flips of `g` (the only guide that has any). Empty lists for what the guide
 * does not draw.
 */
export function guideGeometry(key: GuideKey, w: number, h: number, g: Pick<CompositionGuides, 'spiralFlipH' | 'spiralFlipV'>): GuideGeometry {
  switch (key) {
    case 'THIRDS':
      return { lines: thirdsLines(w, h), rects: [], arcs: [] };
    case 'GOLDEN':
      return { lines: goldenLines(w, h), rects: [], arcs: [] };
    case 'SPIRAL':
      return { lines: [], rects: [], arcs: spiralArcs(w, h, g.spiralFlipH, g.spiralFlipV) };
    case 'DIAGONALS':
      return { lines: diagonalLines(w, h), rects: [], arcs: [] };
    case 'TRIANGLES':
      return { lines: triangleLines(w, h), rects: [], arcs: [] };
    case 'CENTRE':
      return { lines: centreLines(w, h), rects: [], arcs: [] };
    case 'SAFE':
      return { lines: [], rects: safeRects(w, h), arcs: [] };
  }
}
