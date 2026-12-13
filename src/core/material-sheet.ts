// Material sheet (phase Y9): one picture with a ball of each material of the project, or of the library, with their names,
// for catalogues and approvals. This file is the part that needs no browser and no engine: which materials go on the sheet,
// where each ball and each line of text sits (`sheetLayout`), and the project each ball is rendered from (`tileProject`):
// a copy of the open project with one ball in it, the material on it, the same studio and the same camera for every
// ball, so the sheet is comparable. The engine renders each project (src/ui/material-sheet-run.ts) with the same
// material evaluation as any render, wear and labels included; the pictures are then laid out on a canvas.

import { activeCamera, frameBox } from './camera';
import { boxCenter, isEmptyBox } from './math';
import { instanceFromItem, type Library } from './library';
import { partMaterials, pruneMaterials, type MaterialInstance } from './materials';
import { allParts, effectiveVisible, isSetPiece, productBounds } from './scene';
import { buildStudio } from './lighting';
import { defaultParams, normalizeParams } from './primitives';
import { reducePrimitive } from './primitive-ops';
import type { ProjectState } from './store';
import type { Vec3 } from './math';

/** Where the materials come from: the ones the visible parts use, every one of the project, or the library's. */
export type SheetSource = 'PROJECT_VISIBLE' | 'PROJECT_ALL' | 'LIBRARY';
export const SHEET_SOURCES: readonly SheetSource[] = ['PROJECT_VISIBLE', 'PROJECT_ALL', 'LIBRARY'];

/** The shape each material is shown on: a sphere, the classic material ball (a sphere on a base) or a rounded cube. */
export type SheetShape = 'SPHERE' | 'BALL_BASE' | 'ROUNDED_CUBE';
export const SHEET_SHAPES: readonly SheetShape[] = ['SPHERE', 'BALL_BASE', 'ROUNDED_CUBE'];

/** The studio that lights every ball: the project's, or the neutral one of the catalogue (the Standard product type). */
export type SheetStudio = 'PROJECT' | 'NEUTRAL';
export const SHEET_STUDIOS: readonly SheetStudio[] = ['PROJECT', 'NEUTRAL'];

/** The lines under a ball: nothing, its name, its name and catalogue key, or its name and family. */
export type SheetLabels = 'NONE' | 'NAME' | 'NAME_KEY' | 'NAME_FAMILY';
export const SHEET_LABELS: readonly SheetLabels[] = ['NAME', 'NAME_KEY', 'NAME_FAMILY', 'NONE'];

export type SheetBackground = 'WHITE' | 'GREY' | 'BLACK';
export const SHEET_BACKGROUNDS: readonly SheetBackground[] = ['WHITE', 'GREY', 'BLACK'];

/** Fast or Full: how many samples each ball gets. */
export type SheetQuality = 'FAST' | 'FULL';
export const SHEET_QUALITIES: readonly SheetQuality[] = ['FAST', 'FULL'];
export const SHEET_SAMPLES: Readonly<Record<SheetQuality, number>> = { FAST: 32, FULL: 256 };

export type SheetOutput = 'PNG' | 'PDF';
export const SHEET_OUTPUTS: readonly SheetOutput[] = ['PNG', 'PDF'];

export interface SheetOptions {
  source: SheetSource;
  shape: SheetShape;
  studio: SheetStudio;
  /** Balls per row. */
  columns: number;
  /** Side of a ball's picture, pixels. */
  ballPx: number;
  /** Space between balls, pixels. */
  gap: number;
  labels: SheetLabels;
  /** The line over the grid; empty: none. */
  title: string;
  background: SheetBackground;
  quality: SheetQuality;
  output: SheetOutput;
}

export const SHEET_LIMITS = {
  columns: { min: 1, max: 12 },
  ballPx: { min: 64, max: 1024 },
  gap: { min: 0, max: 200 },
  title: 80,
} as const;

export function defaultSheetOptions(): SheetOptions {
  return { source: 'PROJECT_VISIBLE', shape: 'SPHERE', studio: 'NEUTRAL', columns: 4, ballPx: 256, gap: 32, labels: 'NAME', title: '', background: 'WHITE', quality: 'FAST', output: 'PNG' };
}

const clampInt = (v: number, lo: number, hi: number, fallback: number): number => (Number.isFinite(v) ? Math.min(hi, Math.max(lo, Math.round(v))) : fallback);

/** The options inside their limits (what the dialog's fields may leave out of range). */
export function cleanSheetOptions(o: SheetOptions): SheetOptions {
  const d = defaultSheetOptions();
  return {
    ...o,
    columns: clampInt(o.columns, SHEET_LIMITS.columns.min, SHEET_LIMITS.columns.max, d.columns),
    ballPx: clampInt(o.ballPx, SHEET_LIMITS.ballPx.min, SHEET_LIMITS.ballPx.max, d.ballPx),
    gap: clampInt(o.gap, SHEET_LIMITS.gap.min, SHEET_LIMITS.gap.max, d.gap),
    title: o.title.trim().slice(0, SHEET_LIMITS.title),
  };
}

// ---------------------------------------------------------------------------
// Which materials
// ---------------------------------------------------------------------------

/** One ball of the sheet: a material and the words under it. */
export interface SheetEntry {
  /** The project's material id, or the library item's id. */
  id: string;
  name: string;
  /** The catalogue key it comes from, when it has one. */
  key: string | null;
  /** The material family's name, in the interface's language. */
  family: string;
  material: MaterialInstance;
}

/** What a cell's text needs of its entry. */
export type SheetLabelled = Pick<SheetEntry, 'name' | 'key' | 'family'>;

/** What the interface names: a material's name and its family's. */
export interface SheetNamer {
  name(mat: MaterialInstance): string;
  family(mat: MaterialInstance): string;
}

const entryOf = (mat: MaterialInstance, id: string, namer: SheetNamer, key: string | null): SheetEntry => ({
  id,
  name: namer.name(mat),
  key,
  family: namer.family(mat),
  material: mat,
});

/**
 * The materials a sheet shows, in order: the project's visible parts' in the order of the scene tree, or all of the
 * project's (the neutral default aside), or the library's in the order it keeps them.
 */
export function sheetEntries(state: ProjectState, library: Library, source: SheetSource, namer: SheetNamer): SheetEntry[] {
  if (source === 'LIBRARY') {
    return library.materials.map((item) => {
      const inst = instanceFromItem(item);
      return entryOf({ ...inst, id: item.id }, item.id, namer, item.source ?? null);
    });
  }
  const ids: string[] = [];
  // The studio's set pieces (backdrop, set floor…) are not the product: their materials stay off the sheet, unless a
  // part of the product uses one too.
  const ofProduct = new Set<string>();
  for (const part of allParts(state)) {
    if (isSetPiece(state.scene.nodes[part])) continue;
    for (const m of partMaterials(state.scene.nodes[part])) ofProduct.add(m);
  }
  const ofSet = new Set<string>();
  for (const part of allParts(state)) {
    if (!isSetPiece(state.scene.nodes[part])) continue;
    for (const m of partMaterials(state.scene.nodes[part])) if (!ofProduct.has(m)) ofSet.add(m);
  }
  if (source === 'PROJECT_VISIBLE') {
    for (const part of allParts(state)) {
      if (isSetPiece(state.scene.nodes[part]) || !effectiveVisible(state, part)) continue;
      for (const m of partMaterials(state.scene.nodes[part])) if (state.materials[m] && !ids.includes(m)) ids.push(m);
    }
  } else {
    for (const m of Object.values(state.materials)) if (m.role !== 'DEFAULT' && !ofSet.has(m.id)) ids.push(m.id);
  }
  return ids.map((id) => {
    const mat = state.materials[id];
    return entryOf(mat, id, namer, mat.origin ?? mat.preset ?? null);
  });
}

// ---------------------------------------------------------------------------
// Layout
// ---------------------------------------------------------------------------

/** The text lines under the ball of an entry, as the label choice says. */
export function labelLines(entry: Pick<SheetEntry, 'name' | 'key' | 'family'>, labels: SheetLabels): string[] {
  switch (labels) {
    case 'NONE':
      return [];
    case 'NAME':
      return [entry.name];
    case 'NAME_KEY':
      return entry.key ? [entry.name, entry.key] : [entry.name];
    case 'NAME_FAMILY':
      return [entry.name, entry.family];
  }
}

/** How many lines of text the label choice may put under a ball (the most any entry has). */
export function labelLineCount(labels: SheetLabels): number {
  return labels === 'NONE' ? 0 : labels === 'NAME' ? 1 : 2;
}

export interface SheetCell {
  /** Top-left corner of the ball's picture. */
  x: number;
  y: number;
  /** Centre of the text lines, and the baseline of the first one. */
  textX: number;
  textY: number;
}

export interface SheetLayout {
  width: number;
  height: number;
  columns: number;
  rows: number;
  /** Space round the sheet; the gap between balls, as chosen. */
  margin: number;
  /** Font size of the labels and of the title, pixels; the line height of the labels. */
  fontPx: number;
  titlePx: number;
  lineHeight: number;
  /** Baseline of the title and the height of the band it takes (0: no title). */
  titleY: number;
  titleBand: number;
  cells: SheetCell[];
}

/**
 * Where everything goes for `n` balls: the columns shrink to the number of balls when there are fewer than the row holds,
 * the page is a margin (the gap) round a grid of balls with their lines of text under them, and a band over the grid for the
 * title. The text sizes follow the ball's: a bigger ball gets bigger words.
 */
export function sheetLayout(n: number, o: Pick<SheetOptions, 'columns' | 'ballPx' | 'gap' | 'labels' | 'title'>): SheetLayout {
  const count = Math.max(0, Math.floor(n));
  const columns = Math.max(1, Math.min(o.columns, Math.max(1, count)));
  const rows = Math.max(1, Math.ceil(count / columns));
  const margin = Math.max(o.gap, Math.round(o.ballPx / 8));
  const fontPx = Math.max(11, Math.round(o.ballPx * 0.075));
  const titlePx = Math.round(fontPx * 1.7);
  const lineHeight = Math.round(fontPx * 1.35);
  const lines = labelLineCount(o.labels);
  const textGap = lines > 0 ? Math.round(fontPx * 0.6) : 0;
  const textBlock = lines > 0 ? textGap + lines * lineHeight : 0;
  const titleBand = o.title.length > 0 ? Math.round(titlePx * 1.4) + Math.round(margin / 2) : 0;
  const cellH = o.ballPx + textBlock;
  const width = 2 * margin + columns * o.ballPx + (columns - 1) * o.gap;
  const height = 2 * margin + titleBand + rows * cellH + (rows - 1) * o.gap;
  const cells: SheetCell[] = [];
  for (let i = 0; i < count; i++) {
    const c = i % columns;
    const r = Math.floor(i / columns);
    const x = margin + c * (o.ballPx + o.gap);
    const y = margin + titleBand + r * (cellH + o.gap);
    cells.push({ x, y, textX: x + o.ballPx / 2, textY: y + o.ballPx + textGap + Math.round(fontPx * 0.9) });
  }
  return { width, height, columns, rows, margin, fontPx, titlePx, lineHeight, titleY: margin + Math.round(titlePx * 0.95), titleBand, cells };
}

/** The background's colour, as the sheet is painted (neutral: a mid-light grey for the chrome-free catalogue page). */
export const SHEET_BACKGROUND_RGB: Readonly<Record<SheetBackground, readonly [number, number, number]>> = {
  WHITE: [255, 255, 255],
  GREY: [200, 200, 200],
  BLACK: [0, 0, 0],
};

/** The colour of the text on a background: dark on white and grey, light on black. */
export function sheetInk(bg: SheetBackground): readonly [number, number, number] {
  return bg === 'BLACK' ? [235, 235, 235] : [24, 24, 24];
}

// ---------------------------------------------------------------------------
// The project each ball is rendered from
// ---------------------------------------------------------------------------

/** The catalogue studio the neutral sheet is lit by. */
export const NEUTRAL_PRODUCT_TYPE = 'GENERIC';

/** The measures of the shapes, in diameters of the ball (the ball is as wide as the project's part size). */
const BASE = { radius: 0.34, height: 0.22 } as const;
const CUBE_BEVEL = 0.12;
/** How much of its box a round shape's frame is fitted to (a sphere's silhouette is about 0.6 of its box's corners). */
const ROUND_FIT = 0.62;
const BASE_FIT_Z = 0.9;
/** The id the ball's material has in a tile's project. */
export const SHEET_MATERIAL_ID = 'sheet';

/**
 * A copy of `base` with one ball in it: the entry's material on the shape, the studio chosen and a camera that frames it, and
 * nothing else of the scene. The ball is as big as the project's part size, so a material's patterns (wood grain, weave, a
 * label) are at the scale they have on the product. The exposure is fixed (a metered one would give every ball its own), the
 * image effects that are not about the material (glow, sharpen, vignette) are off and the picture is square.
 */
export function tileProject(base: ProjectState, entry: Pick<SheetEntry, 'material'>, shape: SheetShape, studio: SheetStudio): ProjectState {
  const size = base.scene.partSizeMm > 0 ? base.scene.partSizeMm : 200;
  const cam = activeCamera(base);
  const manual = base.image.exposureMode !== 'AUTO';
  let s: ProjectState = {
    ...base,
    scene: { ...base.scene, nodes: {}, roots: [], partSizeMm: size, type: 'PRODUCT' },
    selection: { level: 'PART', ids: [] },
    materials: {},
    section: null,
    effects: [],
    variants: { list: [] },
    image: { ...base.image, exposureMode: 'MANUAL', exposureEv: manual ? base.image.exposureEv : 0, bloom: 0, sharpen: 0, vignette: 0 },
    camera: cam ? { ...base.camera, cameras: { ...base.camera.cameras, [cam.id]: { ...cam, aspect: { preset: '1:1', w: 1, h: 1 } } } } : base.camera,
  };
  const r = size / 2;
  const add = (kind: 'SPHERE' | 'BOX' | 'PEDESTAL', params: Record<string, number>, position: Vec3, name: string, material?: string): void => {
    s = reducePrimitive(s, { type: 'scene/addPrimitive', kind, params: normalizeParams(kind, { ...defaultParams(kind, size), ...params }), position, name, ...(material ? { material } : {}) });
  };
  if (shape === 'BALL_BASE') {
    const baseR = Math.max(0.1, BASE.radius * size);
    const baseH = BASE.height * size;
    add('PEDESTAL', { radius: baseR, height: baseH, bevel: baseH * 0.15 }, [0, 0, baseH / 2], 'Base');
    add('SPHERE', { radius: r }, [0, 0, baseH + r * 0.82], 'Ball');
  } else if (shape === 'ROUNDED_CUBE') {
    add('BOX', { width: size, depth: size, height: size, bevel: CUBE_BEVEL * size }, [0, 0, r], 'Cube');
  } else {
    add('SPHERE', { radius: r }, [0, 0, r], 'Ball');
  }
  // The ball's material: the entry's, under an id of its own (the base keeps the neutral one the primitives were made with).
  const ball = Object.values(s.scene.nodes).find((n) => n.name === 'Ball' || n.name === 'Cube');
  if (ball) s = { ...s, scene: { ...s.scene, nodes: { ...s.scene.nodes, [ball.id]: { ...ball, material: SHEET_MATERIAL_ID } } }, materials: { ...s.materials, [SHEET_MATERIAL_ID]: { ...entry.material, id: SHEET_MATERIAL_ID } } };
  s = pruneMaterials(s);
  // The studio: the project's own, or the catalogue's neutral one, without the floor (the ball sits on the picture).
  if (studio === 'NEUTRAL') s = buildStudio({ ...s, studio: { ...s.studio, preset: NEUTRAL_PRODUCT_TYPE, lightSetup: 'PRESET', customPreset: null, customSetup: null } });
  s = { ...s, studio: { ...s.studio, floor: false } };
  // The camera: the shape fills the picture. A box fitted to a round shape leaves it well inside (the corners of the box are
  // not the sphere's), so a ball is fitted to a box shrunk about its centre.
  const live = activeCamera(s);
  const box = productBounds(s);
  if (!live || isEmptyBox(box)) return s;
  // A ball on a base is as tall as it is wide plus the base, whose foot is not round: its height is fitted more loosely.
  const fit: Vec3 = shape === 'ROUNDED_CUBE' ? [1, 1, 1] : shape === 'BALL_BASE' ? [ROUND_FIT, ROUND_FIT, BASE_FIT_Z] : [ROUND_FIT, ROUND_FIT, ROUND_FIT];
  const c = boxCenter(box);
  const shrunk = { min: box.min.map((v, i) => c[i] + (v - c[i]) * fit[i]) as Vec3, max: box.max.map((v, i) => c[i] + (v - c[i]) * fit[i]) as Vec3 };
  return { ...s, camera: { ...s.camera, cameras: { ...s.camera.cameras, [live.id]: frameBox(live, shrunk, 1) } } };
}

/** One ball of the job: what it is of and the project the engine renders for it. */
export interface SheetTile {
  index: number;
  /** What is written under the picture (K6 reuses the sheet for the variant sheet, whose tiles have no material of their own). */
  entry: SheetLabelled;
  state: ProjectState;
}

/** The job: one tile per material, in the sheet's order, each lit and framed alike. */
export function sheetPlan(base: ProjectState, entries: readonly SheetEntry[], o: Pick<SheetOptions, 'shape' | 'studio'>): SheetTile[] {
  return entries.map((entry, index) => ({ index, entry, state: tileProject(base, entry, o.shape, o.studio) }));
}

/** The file's name: the title when there is one, else the project's, and "-material-sheet". */
export function sheetFileName(title: string, projectName: string, output: SheetOutput): string {
  const stem = (title || projectName || 'repackshot').trim().replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '-').replace(/\s+/g, '-').replace(/-{2,}/g, '-').replace(/^-+|-+$/g, '') || 'repackshot';
  return `${stem}-material-sheet.${output === 'PDF' ? 'pdf' : 'png'}`;
}
