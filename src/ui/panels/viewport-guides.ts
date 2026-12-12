// The composition guides of the camera frame (phase Y5): what the view bar's
// Composition guides turns on, drawn by `viewport.ts` as an SVG layer over the
// viewport, exactly over the frame the render covers. The geometry is pure
// (core/composition.ts); this file only turns it into elements. Chrome only:
// the layer is interface DOM, so the engine's renders, captures, thumbnails
// and exports never contain the guides.

import { GUIDE_KEYS, anyGuideOn, arcPointAt, guideGeometry, type CompositionGuides } from '../../core/composition';
import type { Ctx } from '../reactive';
import { dyn } from '../names';
import { t } from '../strings';
import type { MenuEntry, MenuItems } from '../components/widgets';
import * as cmd from '../commands';

const SVG_NS = 'http://www.w3.org/2000/svg';

const el = (tag: string, attrs: Record<string, string | number>): SVGElement => {
  const e = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
  return e;
};

/** One golden-spiral arc as an SVG path: from its start point to its end, the short way. */
function arcPath(a: { readonly cx: number; readonly cy: number; readonly r: number; readonly a0: number; readonly a1: number }): string {
  const [x0, y0] = arcPointAt(a, a.a0);
  const [x1, y1] = arcPointAt(a, a.a1);
  // The sweep flag follows the sign of the turn: 1 turns the way the screen does (y down).
  return `M ${x0} ${y0} A ${a.r} ${a.r} 0 0 ${a.a1 > a.a0 ? 1 : 0} ${x1} ${y1}`;
}

/**
 * Fills `svg` with the guides of `g` for a frame of `w × h` CSS pixels (cleared when none is on).
 * The element's style (`.vp-guides` in panels.css) does the drawing: thin grey lines of the theme.
 */
export function renderGuides(svg: SVGSVGElement, g: CompositionGuides, w: number, h: number): void {
  svg.replaceChildren();
  svg.setAttribute('viewBox', `0 0 ${w} ${h}`);
  if (!anyGuideOn(g) || !(w > 0) || !(h > 0)) return;
  for (const key of GUIDE_KEYS) {
    if (!g.on.includes(key)) continue;
    const geo = guideGeometry(key, w, h, g);
    for (const l of geo.lines) svg.appendChild(el('line', { x1: l.x1, y1: l.y1, x2: l.x2, y2: l.y2 }));
    for (const r of geo.rects) svg.appendChild(el('rect', { x: r.x, y: r.y, width: r.w, height: r.h }));
    for (const a of geo.arcs) svg.appendChild(el('path', { d: arcPath(a) }));
  }
}

/**
 * The menu of the view bar's Composition guides button: one checkable entry per
 * guide, the golden spiral's flips, and None. Every entry keeps the menu open,
 * so a person can put several on in one go; each `run` rewrites its own (and
 * what clearGuides changes) so the checks re-read after every click.
 */
export function guidesMenuEntries(ctx: Ctx): MenuItems {
  const g = () => ctx.ui.get().guides;
  const guideEntries = GUIDE_KEYS.map((key): MenuEntry => {
    const e: MenuEntry = {
      label: t(dyn(`guides.${key}`)),
      checked: g().on.includes(key),
      keepOpen: true,
      run: () => {
        cmd.toggleGuide(ctx, key);
        e.checked = ctx.ui.get().guides.on.includes(key);
      },
    };
    return e;
  });
  const flipH: MenuEntry = {
    label: t('guides.flipH'),
    checked: g().spiralFlipH,
    keepOpen: true,
    run: () => {
      cmd.toggleSpiralFlip(ctx, 'H');
      flipH.checked = ctx.ui.get().guides.spiralFlipH;
    },
  };
  const flipV: MenuEntry = {
    label: t('guides.flipV'),
    checked: g().spiralFlipV,
    keepOpen: true,
    run: () => {
      cmd.toggleSpiralFlip(ctx, 'V');
      flipV.checked = ctx.ui.get().guides.spiralFlipV;
    },
  };
  const none: MenuEntry = {
    label: t('guides.none'),
    keepOpen: true,
    run: () => {
      cmd.clearGuides(ctx);
      for (const ge of guideEntries) ge.checked = false;
    },
  };
  return [...guideEntries, null, flipH, flipV, null, none];
}
