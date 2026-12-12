// Phase Y5: the composition guides of the camera frame. The geometry is pure
// (core/composition.ts), so this checks it with numbers: where every line sits
// for a given frame size, the golden spiral's four turns and its flips, the
// safe areas, the choice that persists with the layout, the URL parameter of
// the captures, and the strings of both languages.

import { describe, expect, it } from 'vitest';
import {
  GUIDE_KEYS,
  PHI,
  arcPointAt,
  centreLines,
  defaultGuides,
  diagonalLines,
  goldenLines,
  guidesKey,
  guidesOff,
  guideGeometry,
  safeRects,
  spiralArcs,
  thirdsLines,
  triangleLines,
  toggleGuide,
  toggleSpiralFlip,
  type GuideArc,
  type GuideKey,
} from '../src/core/composition';
import { defaultLayout, defaultSettings, migrateDoc, validateLayout, type Layout } from '../src/core/settings';
import { createUiStore } from '../src/ui/ui-state';
import { readUrlParams } from '../src/ui/url-params';
import { STRINGS } from '../src/ui/strings';

const close = (a: number, b: number, eps = 1e-9) => Math.abs(a - b) <= eps;
const near = (a: [number, number], b: [number, number], eps = 1e-9) => Math.hypot(a[0] - b[0], a[1] - b[1]) <= eps;
const ends = (a: GuideArc): [[number, number], [number, number]] => [arcPointAt(a, a.a0), arcPointAt(a, a.a1)];

describe('the guides of a frame (Y5)', () => {
  const W = 900;
  const H = 600;

  it('thirds cut the frame in three each way, edge to edge', () => {
    const lines = thirdsLines(W, H);
    expect(lines.map((l) => [l.x1, l.y1, l.x2, l.y2])).toEqual([
      [W / 3, 0, W / 3, H],
      [0, H / 3, W, H / 3],
      [(2 * W) / 3, 0, (2 * W) / 3, H],
      [0, (2 * H) / 3, W, (2 * H) / 3],
    ]);
  });

  it('the golden ratio grid sits at the golden sections, 1/φ² and 1/φ of each side', () => {
    const lines = goldenLines(W, H);
    const xs = lines.filter((l) => l.x1 === l.x2).map((l) => l.x1);
    const ys = lines.filter((l) => l.y1 === l.y2).map((l) => l.y1);
    expect(xs).toHaveLength(2);
    expect(ys).toHaveLength(2);
    for (const x of xs) {
      expect(close(x, W / PHI ** 2) || close(x, (W * 1) / PHI)).toBe(true);
      // A golden section and its mirror add up to the whole side.
      expect(xs.some((other) => close(x + other, W))).toBe(true);
    }
    for (const y of ys) expect(close(y, H / PHI ** 2) || close(y, H / PHI)).toBe(true);
    // The four power points are where a photographer expects them.
    expect(xs[0]).toBeLessThan(W / 2);
    expect(xs[1]).toBeGreaterThan(W / 2);
  });

  it('diagonals run corner to corner, both', () => {
    expect(diagonalLines(W, H)).toEqual([
      { x1: 0, y1: 0, x2: W, y2: H },
      { x1: W, y1: 0, x2: 0, y2: H },
    ]);
  });

  it('the centre cross spans the frame through the middle', () => {
    expect(centreLines(W, H)).toEqual([
      { x1: W / 2, y1: 0, x2: W / 2, y2: H },
      { x1: 0, y1: H / 2, x2: W, y2: H / 2 },
    ]);
  });

  it('triangles: each diagonal plus perpendiculars from the other two corners, landing on the diagonal', () => {
    const lines = triangleLines(W, H);
    expect(lines).toHaveLength(6);
    // The two diagonals are among them.
    expect(lines.some((l) => l.x1 === 0 && l.y1 === 0 && l.x2 === W && l.y2 === H)).toBe(true);
    expect(lines.some((l) => l.x1 === W && l.y1 === 0 && l.x2 === 0 && l.y2 === H)).toBe(true);
    // Each perpendicular starts at a corner and ends on its diagonal, at a right angle.
    const diagonals: [number, number, number, number][] = [
      [0, 0, W, H],
      [W, 0, 0, H],
    ];
    let perpendiculars = 0;
    for (const l of lines) {
      const dx = l.x2 - l.x1;
      const dy = l.y2 - l.y1;
      if (dx === 0 && dy === 0) continue;
      const atCorner = (l.x1 === 0 || l.x1 === W) && (l.y1 === 0 || l.y1 === H);
      expect(atCorner).toBe(true);
      for (const [ax, ay, bx, by] of diagonals) {
        const ddx = bx - ax;
        const ddy = by - ay;
        const t = ((l.x1 - ax) * ddx + (l.y1 - ay) * ddy) / (ddx * ddx + ddy * ddy);
        if (!close(l.x2, ax + t * ddx) || !close(l.y2, ay + t * ddy)) continue;
        // It ends on this diagonal: perpendicular to it, and inside the frame.
        expect(Math.abs(dx * ddx + dy * ddy)).toBeLessThan(1e-6);
        expect(t).toBeGreaterThan(0);
        expect(t).toBeLessThan(1);
        perpendiculars++;
      }
    }
    expect(perpendiculars).toBe(4);
  });

  it('the safe areas are 90 % and 80 % of the frame, centred', () => {
    expect(safeRects(W, H)).toEqual([
      { x: 0.05 * W, y: 0.05 * H, w: 0.9 * W, h: 0.9 * H },
      { x: 0.1 * W, y: 0.1 * H, w: 0.8 * W, h: 0.8 * H },
    ]);
    // The same fractions whatever the frame, portrait and square included.
    expect(safeRects(800, 1000)[1]).toEqual({ x: 80, y: 100, w: 640, h: 800 });
    expect(safeRects(750, 750)[0]).toEqual({ x: 37.5, y: 37.5, w: 675, h: 675 });
  });

  it('every guide returns its own kind of element and nothing else', () => {
    const flips = { spiralFlipH: false, spiralFlipV: false };
    for (const key of GUIDE_KEYS) {
      const g = guideGeometry(key, W, H, flips);
      expect(g.lines.length + g.rects.length + g.arcs.length).toBeGreaterThan(0);
      if (key === 'SAFE') expect(g.rects).toHaveLength(2);
      if (key === 'SPIRAL') expect(g.arcs).toHaveLength(4);
      if (key === 'THIRDS' || key === 'GOLDEN') expect(g.lines).toHaveLength(4);
      if (key === 'DIAGONALS' || key === 'CENTRE') expect(g.lines).toHaveLength(2);
      if (key === 'TRIANGLES') expect(g.lines).toHaveLength(6);
    }
  });
});

describe('the golden spiral (four turns, flippable)', () => {
  const W = 900;
  const H = 600;
  // The host: the largest φ : 1 rectangle that fits 900 × 600 is 900 × (900/φ), centred.
  const short = W / PHI;
  const oy = (H - short) / 2;

  it('has four turns, each a quarter circle shrinking by 1/φ', () => {
    const arcs = spiralArcs(W, H, false, false);
    expect(arcs).toHaveLength(4);
    for (let i = 0; i < 4; i++) {
      expect(arcs[i].r).toBeCloseTo(short / PHI ** i, 9);
      expect(Math.abs(arcs[i].a1 - arcs[i].a0)).toBeCloseTo(Math.PI / 2, 9);
    }
  });

  it('centres its turns at the corners of the whirling squares, starting at the host corner', () => {
    const arcs = spiralArcs(W, H, false, false);
    expect([arcs[0].cx, arcs[0].cy]).toEqual([0, oy]);
    expect([arcs[1].cx, arcs[1].cy]).toEqual([PHI * short, oy]);
    expect([arcs[2].cx, arcs[2].cy]).toEqual([PHI * short, oy + short]);
    expect([arcs[3].cx, arcs[3].cy]).toEqual([short, oy + short]);
    // The first arc begins at the host's bottom left corner.
    const [start] = ends(arcs[0]);
    expect(near(start, [0, oy + short])).toBe(true);
  });

  it('chains: each turn starts where the last ended, into the eye', () => {
    for (const [w, h, flipH, flipV] of [
      [900, 600, false, false],
      [900, 600, true, false],
      [900, 600, false, true],
      [900, 600, true, true],
      [600, 900, false, false],
      [600, 900, true, true],
      [1000, 1000, false, false],
      [720, 1280, false, true],
    ] as const) {
      const arcs = spiralArcs(w, h, flipH, flipV);
      expect(arcs).toHaveLength(4);
      for (let i = 1; i < 4; i++) expect(near(ends(arcs[i])[0], ends(arcs[i - 1])[1])).toBe(true);
      // Every point of every arc is inside the frame.
      for (const a of arcs) {
        for (const angle of [a.a0, a.a0 + (a.a1 - a.a0) / 2, a.a1]) {
          const [x, y] = arcPointAt(a, angle);
          expect(x).toBeGreaterThanOrEqual(-1e-9);
          expect(x).toBeLessThanOrEqual(w + 1e-9);
          expect(y).toBeGreaterThanOrEqual(-1e-9);
          expect(y).toBeLessThanOrEqual(h + 1e-9);
        }
      }
    }
  });

  it('the eye of the spiral sits on the diagonal, 0.7236 of the way to the far corner', () => {
    // A property of the four centres: C1 → C3 crosses the eye at φ²/(φ²+1) of the way.
    const arcs = spiralArcs(W, H, false, false);
    const f = PHI ** 2 / (PHI ** 2 + 1);
    const eye = [arcs[0].cx + f * (arcs[2].cx - arcs[0].cx), arcs[0].cy + f * (arcs[2].cy - arcs[0].cy)];
    expect(eye[0]).toBeCloseTo(short * (PHI ** 3 / (PHI ** 2 + 1)), 6);
    expect(eye[0] / W).toBeCloseTo(0.7236, 3);
    expect(eye[1] / H).toBeCloseTo((f * short + oy) / H, 6);
  });

  it('the flips mirror the whole spiral inside the frame, turn by turn', () => {
    const base = spiralArcs(W, H, false, false);
    const flipH = spiralArcs(W, H, true, false);
    const flipV = spiralArcs(W, H, false, true);
    for (let i = 0; i < 4; i++) {
      expect(flipH[i].r).toBeCloseTo(base[i].r, 9);
      expect(flipV[i].r).toBeCloseTo(base[i].r, 9);
      const [b0, b1] = ends(base[i]);
      const [h0, h1] = ends(flipH[i]);
      const [v0, v1] = ends(flipV[i]);
      // Horizontally: x ↦ W - x around the frame; the sweep turns the other way.
      expect(near(h0, [W - b0[0], b0[1]]) && near(h1, [W - b1[0], b1[1]])).toBe(true);
      expect(Math.sign(flipH[i].a1 - flipH[i].a0)).toBe(-Math.sign(base[i].a1 - base[i].a0));
      // Vertically: y ↦ H - y.
      expect(near(v0, [b0[0], H - b0[1]]) && near(v1, [b1[0], H - b1[1]])).toBe(true);
    }
    // Both flips at once is the 180° turn of the base: a rotation, so the sweep keeps its sign.
    const both = spiralArcs(W, H, true, true);
    for (let i = 0; i < 4; i++) {
      const [b0] = ends(base[i]);
      const [s0] = ends(both[i]);
      expect(near(s0, [W - b0[0], H - b0[1]])).toBe(true);
      expect(Math.sign(both[i].a1 - both[i].a0)).toBe(Math.sign(base[i].a1 - base[i].a0));
    }
  });

  it('a portrait frame takes the portrait host: the eye keeps its fraction of it', () => {
    const w = 600;
    const h = 900;
    const arcs = spiralArcs(w, h, false, false);
    // The host is 900/φ wide (the height is the limit) and as tall as the frame.
    const short = h / PHI;
    expect(arcs[0].r).toBeCloseTo(short, 9);
    expect([arcs[0].cx, arcs[0].cy]).toEqual([(w - short) / 2, 0]);
    // Its eye, at fraction f of the host from its top left corner, on the diagonal.
    const f = PHI ** 2 / (PHI ** 2 + 1);
    const eye = [arcs[0].cx + f * (arcs[2].cx - arcs[0].cx), arcs[0].cy + f * (arcs[2].cy - arcs[0].cy)];
    expect(eye[0]).toBeCloseTo((w - short) / 2 + f * short, 9);
    expect(eye[1]).toBeCloseTo(f * h, 9);
  });

  it('a square frame takes the landscape host, its height 1/φ of the side', () => {
    const arcs = spiralArcs(1000, 1000, false, false);
    expect(arcs[0].r).toBeCloseTo(1000 / PHI, 9);
    expect(arcs[0].cy).toBeCloseTo((1000 - 1000 / PHI) / 2, 9);
  });

  it('a degenerate frame draws nothing', () => {
    expect(spiralArcs(0, 100, false, false)).toEqual([]);
    expect(spiralArcs(100, 0, false, false)).toEqual([]);
  });
});

describe('the choice persists (Y5)', () => {
  const keys: GuideKey[] = ['SAFE', 'THIRDS', 'SPIRAL'];

  it('starts with every guide off', () => {
    expect(defaultGuides()).toEqual({ on: [], spiralFlipH: false, spiralFlipV: false });
    expect(defaultLayout().guides).toEqual(defaultGuides());
    expect(guidesKey(defaultGuides())).toBe('|00');
  });

  it('toggles a guide into the catalogue order, and back out', () => {
    let g = defaultGuides();
    // On in an odd order: what is saved is still the catalogue's order.
    for (const k of keys) g = toggleGuide(g, k);
    expect(g.on).toEqual(['THIRDS', 'SPIRAL', 'SAFE']);
    expect(g.spiralFlipH).toBe(false);
    g = toggleGuide(g, 'THIRDS');
    expect(g.on).toEqual(['SPIRAL', 'SAFE']);
    g = toggleGuide(g, 'THIRDS');
    expect(g.on).toEqual(['THIRDS', 'SPIRAL', 'SAFE']);
    expect(guidesKey(g)).toBe('THIRDS,SPIRAL,SAFE|00');
  });

  it('the spiral flips are part of the choice, and None keeps them', () => {
    let g = defaultGuides();
    g = toggleSpiralFlip(g, 'H');
    expect(g.spiralFlipH).toBe(true);
    g = toggleSpiralFlip(g, 'V');
    g = toggleSpiralFlip(g, 'H');
    expect(g).toEqual({ on: [], spiralFlipH: false, spiralFlipV: true });
    g = toggleGuide(g, 'CENTRE');
    g = guidesOff(g);
    expect(g).toEqual({ on: [], spiralFlipH: false, spiralFlipV: true });
  });

  it('the store restores the choice from the layout and saves what changes', () => {
    const layout = defaultLayout();
    layout.guides = { on: ['THIRDS', 'SAFE'], spiralFlipH: true, spiralFlipV: false };
    let saved: Partial<Layout> | null = null;
    const ui = createUiStore({}, { layout, onLayout: (patch) => (saved = patch) });
    expect(ui.get().guides).toEqual({ on: ['THIRDS', 'SAFE'], spiralFlipH: true, spiralFlipV: false });
    // Untouched: nothing is asked to be saved.
    ui.set({ tool: 'orbit' });
    expect(saved).toBe(null);
    // A guide on: the patch carries the whole choice.
    ui.set({ guides: toggleGuide(ui.get().guides, 'SPIRAL') });
    expect(saved).toEqual({ guides: { on: ['THIRDS', 'SPIRAL', 'SAFE'], spiralFlipH: true, spiralFlipV: false } });
    // The same choice by reference: no write.
    saved = null;
    ui.set({ guides: ui.get().guides });
    expect(saved).toBe(null);
  });

  it('a stored choice is validated: known guides in catalogue order, flips boolean, the rest factory', () => {
    const good = validateLayout({ guides: { on: ['SAFE', 'DIAGONALS', 'SAFE', 'nope', 7], spiralFlipH: true, spiralFlipV: 'x' } });
    expect(good.guides).toEqual({ on: ['DIAGONALS', 'SAFE'], spiralFlipH: true, spiralFlipV: false });
    expect(validateLayout({}).guides).toEqual(defaultGuides());
    expect(validateLayout({ guides: 'x' }).guides).toEqual(defaultGuides());
    expect(validateLayout({ guides: { on: 'THIRDS' } }).guides.on).toEqual([]);
    // The whole document round: whatever a stored version holds comes back valid.
    const doc = migrateDoc({ schema: 2, settings: defaultSettings(), layout: { guides: { on: ['CENTRE', 'GOLDEN'], spiralFlipV: true } } });
    expect(doc.layout.guides).toEqual({ on: ['GOLDEN', 'CENTRE'], spiralFlipH: false, spiralFlipV: true });
    expect(migrateDoc('garbage').layout.guides).toEqual(defaultGuides());
  });
});

describe('the URL parameter of the captures (Y5)', () => {
  it('turns on the named guides, with the spiral mirrored', () => {
    const p = readUrlParams('?example=1&guides=thirds,spiral,fliph');
    expect(p.guides).toEqual({ on: ['THIRDS', 'SPIRAL'], spiralFlipH: true, spiralFlipV: false });
    expect(readUrlParams('?guides=SAFE,diagonals,flipv').guides).toEqual({ on: ['DIAGONALS', 'SAFE'], spiralFlipH: false, spiralFlipV: true });
  });

  it('ignores what it does not know, and an empty list leaves everything off', () => {
    expect(readUrlParams('?guides=thirds,nope,7,triangles').guides?.on).toEqual(['THIRDS', 'TRIANGLES']);
    expect(readUrlParams('?guides=').guides).toEqual(defaultGuides());
    // Of two values the first wins, as with every parameter.
    expect(readUrlParams('?guides=thirds&guides=centre').guides?.on).toEqual(['THIRDS']);
  });

  it('is absent from a page without it', () => {
    expect(readUrlParams('?example=1').guides).toBeUndefined();
  });
});

describe('the strings of the guides (Y5)', () => {
  const keys = [
    'viewport.guides',
    'viewport.guidesAux',
    ...GUIDE_KEYS.map((k) => `guides.${k}`),
    'guides.flipH',
    'guides.flipV',
    'guides.none',
    ...GUIDE_KEYS.map((k) => `action.guides.${k}`),
    'action.guides.flipH',
    'action.guides.flipV',
  ];

  it('every new string exists in English and in Spanish, and says something', () => {
    for (const key of keys) {
      expect(STRINGS.en, key).toHaveProperty(key);
      expect(STRINGS.es, key).toHaveProperty(key);
      expect((STRINGS.en as Record<string, string>)[key].trim()).not.toBe('');
      expect((STRINGS.es as Record<string, string>)[key].trim()).not.toBe('');
    }
  });

  it('the guide names are the same word the interface already uses for them', () => {
    expect(STRINGS.en['guides.CENTRE']).toBe('Centre');
    expect(STRINGS.es['guides.TRIANGLES']).toBe('Triángulos');
  });
});
