// Furniture deliverables (phase K6, INTERIORS.md §3.7): what a furniture maker sends out besides the beauty render. The pure
// side, with no browser and no engine:
//
//   - the product's dimensions from its real bounds (never typed in) and how they are written in millimetres or inches;
//   - the dimension layer: the width, depth and height drawn as dimension lines with arrows and values over the picture of the
//     product, as an SVG that any canvas can also draw (the PNG layer) -- the silhouette on white is a plain render with alpha;
//   - the variant sheet: one tile per variant, or per (material x parts) colourway the person picked, each a copy of the
//     project (the sheet itself is core/material-sheet.ts's layout and ui/material-sheet-run.ts's compositor, Y9);
//   - the elevations and the plan: orthographic, axis-aligned cameras round the product, one image per view and variant, named
//     by the output template (`{variant}` and `{camera}`, the view's name, are in core/name-template.ts);
//   - the panorama by strips: a 2:1 equirectangular image cut into horizontal bands that the engine renders one at a time as
//     render regions (E5b-2), so no render holds the whole image, and their stitching.

import { activeCamera, cameraBasis, frameBox, type CameraState } from './camera';
import { customFromPixels } from './aspect';
import { lineView, type LineView } from './line-drawing';
import { boxCenter, isEmptyBox, type Box, type Vec3 } from './math';
import { pruneMaterials, type MaterialInstance } from './materials';
import { expandTemplate, safeFileName, type NameValues } from './name-template';
import { projectForOutput } from './output-frame';
import type { OutputTemplate } from './outputs';
import { MIN_REGION_PX, regionPixels } from './region';
import { productBounds } from './scene';
import type { SheetLabelled, SheetTile } from './material-sheet';
import type { ProjectState } from './store';
import { applyVariant, variantById } from './variants';

// ------------------------------------------------------------------------------------------------------ dimensions

export type LengthUnit = 'MM' | 'IN';
export const LENGTH_UNITS: readonly LengthUnit[] = ['MM', 'IN'];
export const MM_PER_INCH = 25.4;

/** The three sizes of a box: the model is Z-up, so width runs along X, depth along Y and height along Z. */
export interface Dimensions {
  width: number;
  depth: number;
  height: number;
}

/** The product's dimensions in millimetres from the bounds of its (visible) parts; null for an empty scene. */
export function dimensionsOf(box: Box): Dimensions | null {
  if (isEmptyBox(box)) return null;
  return { width: box.max[0] - box.min[0], depth: box.max[1] - box.min[1], height: box.max[2] - box.min[2] };
}

export function productDimensions(state: ProjectState, visibleOnly = true): Dimensions | null {
  return dimensionsOf(productBounds(state, visibleOnly));
}

/** A length in millimetres in the unit. */
export function convertMm(mm: number, unit: LengthUnit): number {
  return unit === 'IN' ? mm / MM_PER_INCH : mm;
}

/** `1200 mm`, `7.5 mm`, `47.24 in`: whole millimetres from 10 up (what a drawing says), one decimal below; two decimals in inches. */
export function formatLength(mm: number, unit: LengthUnit): string {
  if (unit === 'IN') return `${convertMm(mm, 'IN').toFixed(2)} in`;
  const v = Math.abs(mm) >= 10 ? Math.round(mm) : Math.round(mm * 10) / 10;
  return `${v} mm`;
}

// ------------------------------------------------------------------------------------------------------ the dimension layer

export type DimensionKey = 'width' | 'depth' | 'height';

export interface DimensionLine {
  key: DimensionKey;
  /** The real length, millimetres. */
  mm: number;
  /** The ends of the edge on the picture, pixels. */
  a: readonly [number, number];
  b: readonly [number, number];
  /** The dimension line itself, offset from the edge, with the arrows at its ends. */
  from: readonly [number, number];
  to: readonly [number, number];
  /** Where the value is written (its centre). */
  label: readonly [number, number];
}

/** A world point on the picture: pixels, or null behind a perspective camera. */
function project(v: LineView, p: Vec3): [number, number] | null {
  const dx = p[0] - v.eye[0];
  const dy = p[1] - v.eye[1];
  const dz = p[2] - v.eye[2];
  const cx = dx * v.right[0] + dy * v.right[1] + dz * v.right[2];
  const cy = dx * v.up[0] + dy * v.up[1] + dz * v.up[2];
  const cz = dx * v.forward[0] + dy * v.forward[1] + dz * v.forward[2];
  if (!v.ortho && cz <= v.near) return null;
  const nx = v.ortho ? cx / v.halfW : cx / cz / v.tanX;
  const ny = v.ortho ? cy / v.halfH : cy / cz / v.tanY;
  return [(nx * 0.5 + 0.5) * v.width, (0.5 - ny * 0.5) * v.height];
}

/** An edge shorter than this on the picture (the depth of a product seen from the front) is not dimensioned. */
export const MIN_DRAWN_PX = 12;

/** The font of the layer's values, pixels, for a picture of this size. */
export function dimensionFontPx(width: number, height: number): number {
  return Math.max(12, Math.round(Math.min(width, height) * 0.022));
}

/**
 * The three dimension lines of the product seen by `cam` in a `width x height` picture. They run along the three edges of the
 * bounds: width and depth from the lowest bottom corner on the picture (the one nearest the viewer), height on the left-most vertical edge, each offset outwards from the
 * box. An edge too short on the picture to draw is left out (the front view has no depth to show), though the product still has
 * it: `productDimensions` has all three.
 */
export function dimensionLines(cam: CameraState, box: Box, width: number, height: number): DimensionLine[] {
  const dims = dimensionsOf(box);
  if (!dims) return [];
  const v = lineView(cam, width, height);
  const corner = (xi: number, yi: number, zi: number): Vec3 => [xi ? box.max[0] : box.min[0], yi ? box.max[1] : box.min[1], zi ? box.max[2] : box.min[2]];
  // The anchor: the bottom corner that is lowest on the picture.
  let anchor = { xi: 0, yi: 0, y: -Infinity };
  // The height goes on the left-most vertical edge, where it stands clear of the product (the nearest corner is in front of it).
  let left = { xi: 0, yi: 0, x: Infinity };
  for (const xi of [0, 1]) {
    for (const yi of [0, 1]) {
      const p = project(v, corner(xi, yi, 0));
      if (p && p[1] > anchor.y) anchor = { xi, yi, y: p[1] };
      if (p && p[0] < left.x) left = { xi, yi, x: p[0] };
    }
  }
  const mid = project(v, boxCenter(box));
  if (!mid) return [];
  const font = dimensionFontPx(width, height);
  const offset = Math.max(font * 2, Math.min(width, height) * 0.045);
  const edges: { key: DimensionKey; mm: number; from: Vec3; to: Vec3 }[] = [
    { key: 'width', mm: dims.width, from: corner(anchor.xi, anchor.yi, 0), to: corner(1 - anchor.xi, anchor.yi, 0) },
    { key: 'depth', mm: dims.depth, from: corner(anchor.xi, anchor.yi, 0), to: corner(anchor.xi, 1 - anchor.yi, 0) },
    { key: 'height', mm: dims.height, from: corner(left.xi, left.yi, 0), to: corner(left.xi, left.yi, 1) },
  ];
  const out: DimensionLine[] = [];
  for (const e of edges) {
    const a = project(v, e.from);
    const b = project(v, e.to);
    if (!a || !b) continue;
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (len < MIN_DRAWN_PX) continue;
    const d: [number, number] = [(b[0] - a[0]) / len, (b[1] - a[1]) / len];
    let n: [number, number] = [-d[1], d[0]];
    const m: [number, number] = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    // Outwards: away from the box's centre on the picture (straight down for an edge through it).
    const side = (m[0] - mid[0]) * n[0] + (m[1] - mid[1]) * n[1];
    if (side < 0 || (side === 0 && n[1] < 0)) n = [-n[0], -n[1]];
    const r2 = (x: number): number => Math.round(x * 100) / 100;
    out.push({
      key: e.key,
      mm: e.mm,
      a: [r2(a[0]), r2(a[1])],
      b: [r2(b[0]), r2(b[1])],
      from: [r2(a[0] + n[0] * offset), r2(a[1] + n[1] * offset)],
      to: [r2(b[0] + n[0] * offset), r2(b[1] + n[1] * offset)],
      label: [r2(m[0] + n[0] * (offset + font * 0.9)), r2(m[1] + n[1] * (offset + font * 0.9))],
    });
  }
  return out;
}

const esc = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** The ink of the layer: content, not chrome (it is drawn over a render). */
export const DIMENSION_INK = '#111111';

/**
 * The dimension layer as an SVG on a transparent ground, the size of the picture: each line with its extension lines, its two
 * arrowheads and its value in the unit. Each group carries `data-dimension` (width, depth or height) and the text is the value.
 */
export function dimensionLayerSvg(lines: readonly DimensionLine[], unit: LengthUnit, width: number, height: number, title = ''): string {
  const font = dimensionFontPx(width, height);
  const stroke = Math.max(1, Math.round(font / 10));
  const head = font * 0.7;
  const f = (x: number): string => String(Math.round(x * 100) / 100);
  const arrow = (p: readonly [number, number], q: readonly [number, number]): string => {
    // A head at p pointing away from q.
    const len = Math.hypot(q[0] - p[0], q[1] - p[1]) || 1;
    const ux = (q[0] - p[0]) / len;
    const uy = (q[1] - p[1]) / len;
    const bx = p[0] + ux * head * 1.8;
    const by = p[1] + uy * head * 1.8;
    return `<polygon points="${f(p[0])},${f(p[1])} ${f(bx - uy * head * 0.5)},${f(by + ux * head * 0.5)} ${f(bx + uy * head * 0.5)},${f(by - ux * head * 0.5)}" fill="${DIMENSION_INK}"/>`;
  };
  const body = lines.map((l) => {
    const ext = (p: readonly [number, number], q: readonly [number, number]): string => {
      // From a little off the edge to a little past the dimension line.
      const len = Math.hypot(q[0] - p[0], q[1] - p[1]) || 1;
      const ux = (q[0] - p[0]) / len;
      const uy = (q[1] - p[1]) / len;
      const gap = font * 0.3;
      const over = font * 0.5;
      return `<line x1="${f(p[0] + ux * gap)}" y1="${f(p[1] + uy * gap)}" x2="${f(q[0] + ux * over)}" y2="${f(q[1] + uy * over)}"/>`;
    };
    const text = formatLength(l.mm, unit);
    return [
      `<g data-dimension="${l.key}">`,
      ext(l.a, l.from),
      ext(l.b, l.to),
      `<line x1="${f(l.from[0])}" y1="${f(l.from[1])}" x2="${f(l.to[0])}" y2="${f(l.to[1])}"/>`,
      arrow(l.from, l.to),
      arrow(l.to, l.from),
      `<text x="${f(l.label[0])}" y="${f(l.label[1])}" text-anchor="middle" dominant-baseline="middle" font-size="${font}" font-family="Arial, Helvetica, sans-serif" fill="${DIMENSION_INK}" stroke="#ffffff" stroke-width="${f(stroke * 2.5)}" stroke-linejoin="round" paint-order="stroke">${esc(text)}</text>`,
      '</g>',
    ].join('\n');
  });
  const name = title ? `<title>${esc(title)}</title>\n` : '';
  return `<?xml version="1.0" encoding="UTF-8"?>\n<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">\n${name}<g stroke="${DIMENSION_INK}" stroke-width="${stroke}" fill="none" stroke-linecap="round">\n${body.join('\n')}\n</g>\n</svg>\n`;
}

/** What the silhouette output is made of: the render alone, the layer alone, or both, composited or kept apart. */
export type SilhouetteFiles = 'COMPOSITE' | 'SEPARATE' | 'BOTH';
export const SILHOUETTE_FILES: readonly SilhouetteFiles[] = ['COMPOSITE', 'SEPARATE', 'BOTH'];
export type SilhouetteGround = 'WHITE' | 'ALPHA';
export const SILHOUETTE_GROUNDS: readonly SilhouetteGround[] = ['WHITE', 'ALPHA'];

/** Room left round the product for the dimension lines and their values: the framing margin of `frameBox`. */
export const SILHOUETTE_MARGIN = 1.6;

/**
 * The camera of the silhouette: the chosen one, turned to look at the product from where it is and framed with room for the
 * dimension lines; the same orientation and lens as the person set.
 */
export function silhouetteCamera(state: ProjectState, cam: CameraState, aspect: number): CameraState {
  const box = productBounds(state, true);
  return isEmptyBox(box) ? cam : frameBox(cam, box, aspect, SILHOUETTE_MARGIN);
}

/**
 * The project the silhouette renders (R1's way of making a white or transparent output, `projectForOutput`): the camera framed
 * for the lines, and what stands behind the product (the flats, the backdrops, the floor, the pieces of a set, the lights seen
 * by the camera) hidden to the camera while still lighting and reflected as they were; no contact shadow.
 */
export function silhouetteProject(state: ProjectState, width: number, height: number, ground: SilhouetteGround): { state: ProjectState; camera: CameraState } {
  const cam = silhouetteCamera(state, activeCamera(state), width / height);
  const framed: CameraState = { ...cam, aspect: customFromPixels(width, height) };
  const template: OutputTemplate = { key: 'k6:silhouette', label: { en: 'Silhouette', es: 'Silueta' }, base: null, width, height, background: ground === 'WHITE' ? 'WHITE' : 'TRANSPARENT', fill: 1, format: 'PNG', jpegQuality: 92, maxBytes: null, dpi: null };
  const withCam: ProjectState = { ...state, camera: { ...state.camera, cameras: { ...state.camera.cameras, [framed.id]: framed } } };
  return { state: projectForOutput(withCam, framed.id, template, { frame: false, shadow: false }).state, camera: framed };
}

// ------------------------------------------------------------------------------------------------------ variants

/** What goes in one tile of the variant sheet: a saved variant, or one material on chosen parts. */
export type VariantPick =
  | { kind: 'VARIANT'; id: string }
  | { kind: 'MATERIAL'; /** The parts that wear it. */ parts: readonly string[]; /** What it is called on the sheet. */ name: string; material: MaterialInstance };

/** The id a colourway's material takes in its tile's project. */
export const COLOURWAY_MATERIAL_PREFIX = 'k6-colourway-';

/**
 * The project a pick shows: the project with the variant applied, or with the material on the parts. Null for a variant that
 * is not in the project any more.
 */
export function pickProject(base: ProjectState, pick: VariantPick, index: number): ProjectState | null {
  if (pick.kind === 'VARIANT') {
    const v = variantById(base, pick.id);
    return v ? applyVariant(base, v) : null;
  }
  const id = `${COLOURWAY_MATERIAL_PREFIX}${index + 1}`;
  const nodes = { ...base.scene.nodes };
  for (const p of pick.parts) {
    const n = nodes[p];
    if (n && n.kind === 'PART') {
      const { faceMaterials: _faces, ...rest } = n;
      nodes[p] = { ...rest, material: id };
    }
  }
  return pruneMaterials({ ...base, scene: { ...base.scene, nodes }, materials: { ...base.materials, [id]: { ...pick.material, id } } });
}

export function pickName(base: ProjectState, pick: VariantPick): string {
  return pick.kind === 'VARIANT' ? (variantById(base, pick.id)?.name ?? '') : pick.name;
}

/** The pick of a colourway for a material and parts: a (material x parts) combination as the sheet's tile. */
export function colourway(parts: readonly string[], name: string, material: MaterialInstance): VariantPick {
  return { kind: 'MATERIAL', parts, name, material };
}

/**
 * The tiles of a variant sheet: one per pick (N picks, N tiles, in the order given; a variant that is gone is skipped), each
 * the scene as the project has it, framed alike on a square picture so that the colourways are comparable.
 */
export function variantSheetPlan(base: ProjectState, picks: readonly VariantPick[]): SheetTile[] {
  const box = productBounds(base);
  const cam = activeCamera(base);
  const tiles: SheetTile[] = [];
  picks.forEach((pick, i) => {
    const state = pickProject(base, pick, i);
    if (!state) return;
    const framed = cam && !isEmptyBox(box) ? frameBox({ ...cam, aspect: customFromPixels(1, 1) }, box, 1, 1.15) : cam;
    const entry: SheetLabelled = { name: pickName(base, pick), key: null, family: '' };
    tiles.push({ index: tiles.length, entry, state: framed ? { ...state, camera: { ...state.camera, cameras: { ...state.camera.cameras, [framed.id]: framed } } } : state });
  });
  return tiles;
}

/** The file of the variant sheet. */
export function variantSheetFileName(projectName: string): string {
  return `${safeFileName(projectName, 'repackshot').replace(/ /g, '-')}-variant-sheet.png`;
}

// ------------------------------------------------------------------------------------------------------ elevations

/** The orthographic views: the three elevations and the plan (the top). */
export type ElevationKey = 'FRONT' | 'SIDE' | 'BACK' | 'TOP';
export const ELEVATION_KEYS: readonly ElevationKey[] = ['FRONT', 'SIDE', 'BACK', 'TOP'];

/** Azimuth and elevation of each, degrees: level (0) for an elevation, straight above (89.9, the steepest the basis takes) for the plan. */
export const ELEVATION_AXES: Readonly<Record<ElevationKey, { azimuth: number; elevation: number }>> = {
  FRONT: { azimuth: 0, elevation: 0 },
  SIDE: { azimuth: 90, elevation: 0 },
  BACK: { azimuth: 180, elevation: 0 },
  TOP: { azimuth: 0, elevation: 89.9 },
};

/** The camera of a view: orthographic, axis-aligned, framed on the box (`aspect` is width / height of the picture). */
export function elevationCamera(cam: CameraState, view: ElevationKey, box: Box, aspect: number): CameraState {
  const axes = ELEVATION_AXES[view];
  const c: CameraState = { ...cam, ...axes, projection: 'ORTHOGRAPHIC', straightVerticals: false };
  delete c.optics;
  delete c.lensDraft;
  const framed = isEmptyBox(box) ? c : frameBox(c, box, aspect);
  // A flat view has no use for a depth of field.
  return { ...framed, focusDistance: framed.distance };
}

/** The directions an elevation looks along (a unit vector from the camera to the target): along Y, X, -Y and down. */
export function elevationForward(view: ElevationKey): Vec3 {
  const a = ELEVATION_AXES[view];
  return cameraBasis(a.azimuth, a.elevation).forward;
}

/** The words of a batch: the view's name and what the scene's own look is called. */
export interface BatchWords {
  view(key: ElevationKey): string;
  /** What `{variant}` says for the scene as it is. */
  currentLook: string;
  untitled: string;
  studio: string;
}

export interface BatchOptions {
  /** Ids of the variants; empty: the scene as it is, once. */
  variants: readonly string[];
  views: readonly ElevationKey[];
  /** The name template (`{project}_{variant}_{camera}`); `{camera}` is the view's name. */
  template: string;
  width: number;
  height: number;
  ext: string;
  date: Date;
}

export interface BatchItem {
  index: number;
  view: ElevationKey;
  /** The variant's name, or the current look's. */
  variant: string;
  /** The file, unique in the batch. */
  file: string;
  /** The project the engine renders: the variant applied and the view's camera on the active camera. */
  state: ProjectState;
  width: number;
  height: number;
}

/** Names that do not repeat: a repeated one gets `-2`, `-3`... before its extension (file systems compare without case). */
export function uniqueFileNames(names: readonly string[]): string[] {
  const seen = new Map<string, number>();
  return names.map((name) => {
    const k = name.toLowerCase();
    const n = (seen.get(k) ?? 0) + 1;
    seen.set(k, n);
    if (n === 1) return name;
    const dot = name.lastIndexOf('.');
    return dot < 0 ? `${name}-${n}` : `${name.slice(0, dot)}-${n}${name.slice(dot)}`;
  });
}

/**
 * The batch of elevations and plans: every variant (or the scene once) by every view, variant by variant, each an image whose
 * name the template gives with `{variant}` and `{camera}` (the view). V variants x W views is V x W items.
 */
export function elevationBatch(base: ProjectState, o: BatchOptions, words: BatchWords): BatchItem[] {
  const cam = activeCamera(base);
  const looks: { name: string; state: ProjectState }[] = [];
  if (o.variants.length === 0) looks.push({ name: words.currentLook, state: base });
  for (const id of o.variants) {
    const v = variantById(base, id);
    if (v) looks.push({ name: v.name, state: applyVariant(base, v) });
  }
  const aspect = o.width / o.height;
  const items: Omit<BatchItem, 'file'>[] = [];
  const names: string[] = [];
  for (const look of looks) {
    const box = productBounds(look.state, true);
    for (const view of o.views) {
      const values: NameValues = {
        project: base.meta.name || words.untitled,
        camera: words.view(view),
        studio: words.studio,
        variant: look.name,
        output: `${o.width}x${o.height}`,
        date: o.date,
        n: items.length + 1,
      };
      names.push(`${safeFileName(expandTemplate(o.template, values))}.${o.ext}`);
      const ec = elevationCamera(cam, view, box, aspect);
      const withCam: CameraState = { ...ec, aspect: customFromPixels(o.width, o.height) };
      items.push({ index: items.length, view, variant: look.name, width: o.width, height: o.height, state: { ...look.state, camera: { ...look.state.camera, cameras: { ...look.state.camera.cameras, [cam.id]: withCam } } } });
    }
  }
  const files = uniqueFileNames(names);
  return items.map((it, i) => ({ ...it, file: files[i] }));
}

// ------------------------------------------------------------------------------------------------------ panorama strips

/** Pixels one strip may hold: a render of this size fits the browser's memory with room for the passes. */
export const STRIP_PIXELS = 1 << 22;

export interface Strip {
  index: number;
  /** First row and number of rows of the strip in the panorama. */
  y: number;
  rows: number;
  /** The render region of the strip: the whole width, these rows (core/region.ts fractions of the frame). */
  region: { x0: number; y0: number; x1: number; y1: number };
}

/**
 * The strips of a `width x height` panorama: bands of whole rows that cover the image exactly once, none with more than
 * `maxPixels` pixels (nor fewer rows than a region may have: a short tail joins the strip before it). The region of each is
 * exactly its rows (`regionPixels` gives them back).
 */
export function stripPlan(width: number, height: number, maxPixels: number = STRIP_PIXELS): Strip[] {
  const W = Math.max(1, Math.round(width));
  const H = Math.max(1, Math.round(height));
  const per = Math.min(H, Math.max(MIN_REGION_PX, Math.floor(maxPixels / W)));
  const bands: { y: number; rows: number }[] = [];
  for (let y = 0; y < H; y += per) bands.push({ y, rows: Math.min(per, H - y) });
  // A tail too thin to be a region joins the band before it.
  if (bands.length > 1 && bands[bands.length - 1].rows < MIN_REGION_PX) {
    const tail = bands.pop()!;
    bands[bands.length - 1].rows += tail.rows;
  }
  return bands.map((b, index) => ({ index, y: b.y, rows: b.rows, region: { x0: 0, y0: b.y / H, x1: 1, y1: (b.y + b.rows) / H } }));
}

/** Whether a strip's region is the rows it stands for in a frame of this size. */
export function stripRegionExact(s: Strip, width: number, height: number): boolean {
  const r = regionPixels(s.region, width, height);
  return r.x === 0 && r.w === Math.round(width) && r.y === s.y && r.h === s.rows;
}

/** A strip's pixels once rendered: RGBA, `width x rows`. */
export interface StripPixels {
  y: number;
  rows: number;
  pixels: Uint8ClampedArray;
}

/**
 * The panorama from its strips: each laid at its rows. The strips must cover the image exactly (no gap, no overlap), or it
 * throws: a missing or repeated band is a seam the person would find.
 */
export function stitchStrips(strips: readonly StripPixels[], width: number, height: number): Uint8ClampedArray {
  const out = new Uint8ClampedArray(width * height * 4);
  const sorted = [...strips].sort((a, b) => a.y - b.y);
  let next = 0;
  for (const s of sorted) {
    if (s.y !== next) throw new Error(`The strips do not meet at row ${next}`);
    if (s.pixels.length !== width * s.rows * 4) throw new Error(`The strip at row ${s.y} has the wrong size`);
    out.set(s.pixels, s.y * width * 4);
    next = s.y + s.rows;
  }
  if (next !== height) throw new Error(`The strips end at row ${next} of ${height}`);
  return out;
}

/** The camera of the panorama: the chosen one as an equirectangular camera, level when it was asked to be straight. */
export function panoramaCamera(cam: CameraState): CameraState {
  const c: CameraState = { ...cam, projection: 'EQUIRECTANGULAR', aspect: customFromPixels(2, 1) };
  delete c.optics;
  return c;
}

/** The size of the biggest panorama: 2:1, the width given. */
export function panoramaSize(width: number): { width: number; height: number } {
  const w = Math.max(32, Math.round(width / 2) * 2);
  return { width: w, height: w / 2 };
}
