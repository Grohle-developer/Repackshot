// Painted layers on a part (phase E7c, SPEC §3.3): the state, the masks and the actions. Pure: no DOM, no three.
//
// A part may carry a stack of layers over its material. A layer is either an *effect* (wet, dust, snow, mud, frost, scuffs,
// rust: data/paint-effects.ts) that leaves the material underneath and changes how it looks, or *another material* laid
// over the part's own where it is painted. What is painted is a mask, one byte a texel, in the part's second UV set (the
// one the editor of phase Y10 makes and keeps for the masks: `uvs2`), at 1K, 2K or 4K. The layers belong to the part, not
// to the material: two parts that share one material carry different paint.
//
// Storage. A mask is a grid of tiles of 256 x 256 bytes; the state keeps, for each tile that has any paint, the *id of its
// content* (a hash), and the bytes live in a registry beside the meshes and the images (this file). A stroke changes some
// tiles and so the ids of those, which is what an undo step is: the state before had the old ids, and their bytes are
// still registered. An all-zero tile is not kept. A project file holds each tile once, packed (a delta against the texel
// to the left, then PackBits: runs of equal bytes), and a mask nobody painted costs nothing.
//
// Rendering. Nothing here draws. core/paint-graph.ts lays each layer over the part's material as nodes (the mask is an
// image node on the second UV set), so the engine's programs, the Fast preview's bake and the GPU's programs all draw it
// through the paths they have for node materials and image textures; `maskImage` is the mask as the image registry
// (core/images.ts) holds it, with the mask in the alpha channel.

import { paintEffect, type PaintEffectKey } from '../data/paint-effects';
import type { ImageRef } from './images';
import { getImage, registerImage, unregisterImage } from './images';
import type { MaterialId } from './materials';
import type { NodeId } from './scene';
import type { ActionBase, ProjectState } from './store';

// --- Vocabulary --------------------------------------------------------------------------------------------------

export const MASK_SIZES = [1024, 2048, 4096] as const;
export type MaskSize = (typeof MASK_SIZES)[number];
/** 2K by default: 4 MB a layer in memory, enough for a part seen across the frame. */
export const DEFAULT_MASK_SIZE: MaskSize = 2048;
/** The side of a tile, texels. */
export const TILE = 256;
/** The most layers on one part. */
export const MAX_LAYERS = 8;

export type PaintKind = 'effect' | 'material';

export interface PaintLayer {
  /** Unique on its part: `pl1`, `pl2`... */
  id: string;
  /** The name the person gave it, or null for the effect's or material's own. */
  name: string | null;
  kind: PaintKind;
  /** `effect`: which. */
  effect: PaintEffectKey | null;
  /** `material`: the material laid over the part's own. */
  material: MaterialId | null;
  size: MaskSize;
  /** How much of the layer shows where it is fully painted, 0..1. */
  opacity: number;
  visible: boolean;
  /** `effect`: a colour of its own instead of the effect's (linear), or null. */
  color: [number, number, number] | null;
  /** `effect`: a roughness of its own instead of the effect's, or null. */
  roughness: number | null;
  /** `effect`: how much the effect's relief shows, 0 (flat) to 3. */
  relief: number;
  /** The tiles that have paint: tile number (row * tiles per row + column) to the id of its content. */
  tiles: Record<string, string>;
}

export interface PartPaint {
  /** From the material up: each over the ones before it. */
  layers: PaintLayer[];
}

export const tilesPerRow = (size: number): number => size / TILE;

// --- Tiles -------------------------------------------------------------------------------------------------------

const tileBytes = new Map<string, Uint8Array>();

function hashBytes(data: Uint8Array): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x9747b28c;
  for (let i = 0; i < data.length; i++) {
    h1 = Math.imul(h1 ^ data[i], 0x01000193);
    h2 = Math.imul(h2 + data[i] + 1, 0x85ebca6b) ^ (h2 >>> 15);
  }
  return `pt:${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(8, '0')}${data.length.toString(16)}`;
}

/** The id a tile of these bytes has, or null for a tile with no paint. */
export function tileIdOf(data: Uint8Array): string | null {
  for (let i = 0; i < data.length; i++) if (data[i] !== 0) return hashBytes(data);
  return null;
}

/** Keeps a tile's bytes (a copy) under their id and returns it; null for a tile with no paint. */
export function registerTile(data: Uint8Array): string | null {
  const id = tileIdOf(data);
  if (id && !tileBytes.has(id)) tileBytes.set(id, Uint8Array.from(data));
  return id;
}

export function getTile(id: string): Uint8Array | undefined {
  return tileBytes.get(id);
}

/** Every tile id the state's layers use. */
export function tilesInUse(state: Pick<ProjectState, 'paint'>): Set<string> {
  const out = new Set<string>();
  for (const p of Object.values(state.paint ?? {})) for (const l of p.layers) for (const id of Object.values(l.tiles)) out.add(id);
  return out;
}

/** Forgets every tile but `keep` (a project was replaced). */
export function retainTiles(keep: ReadonlySet<string>): void {
  for (const id of [...tileBytes.keys()]) if (!keep.has(id)) tileBytes.delete(id);
}

// --- Packing for the file ----------------------------------------------------------------------------------------

/**
 * A tile packed for the project file: each byte as its difference from the one before (so a soft edge becomes small
 * numbers and a flat area zeros), then PackBits: a control byte under 128 is that many plus one literal bytes, from 128 a
 * run of (control - 125) copies of the byte after it (3 to 130).
 */
export function packTile(data: Uint8Array): Uint8Array {
  const d = new Uint8Array(data.length);
  for (let i = 0; i < data.length; i++) d[i] = (data[i] - (i > 0 ? data[i - 1] : 0)) & 255;
  const out: number[] = [];
  let i = 0;
  while (i < d.length) {
    let run = 1;
    while (i + run < d.length && d[i + run] === d[i] && run < 130) run++;
    if (run >= 3) {
      out.push(125 + run, d[i]);
      i += run;
      continue;
    }
    const start = i;
    let n = 0;
    while (i < d.length && n < 128) {
      let r = 1;
      while (i + r < d.length && d[i + r] === d[i] && r < 3) r++;
      if (r >= 3) break;
      i++;
      n++;
    }
    out.push(n - 1, ...d.subarray(start, start + n));
  }
  return Uint8Array.from(out);
}

/** The tile of a packed one, `length` bytes; null when the packing is damaged. */
export function unpackTile(packed: Uint8Array, length: number = TILE * TILE): Uint8Array | null {
  const d = new Uint8Array(length);
  let o = 0;
  let i = 0;
  while (i < packed.length) {
    const c = packed[i++];
    if (c < 128) {
      const n = c + 1;
      if (i + n > packed.length || o + n > length) return null;
      d.set(packed.subarray(i, i + n), o);
      i += n;
      o += n;
    } else {
      const n = c - 125;
      if (i >= packed.length || o + n > length) return null;
      d.fill(packed[i++], o, o + n);
      o += n;
    }
  }
  if (o !== length) return null;
  for (let k = 1; k < length; k++) d[k] = (d[k] + d[k - 1]) & 255;
  return d;
}

// --- Masks -------------------------------------------------------------------------------------------------------

/** The whole mask, `size * size` bytes, rows from the top (the image's own: v = 1 is the first row). */
export function maskPixels(layer: Pick<PaintLayer, 'size' | 'tiles'>): Uint8Array {
  const n = layer.size;
  const out = new Uint8Array(n * n);
  const per = tilesPerRow(n);
  for (const [k, id] of Object.entries(layer.tiles)) {
    const data = tileBytes.get(id);
    const i = Number(k);
    if (!data || !Number.isInteger(i) || i < 0 || i >= per * per) continue;
    const x0 = (i % per) * TILE;
    const y0 = Math.floor(i / per) * TILE;
    for (let y = 0; y < TILE; y++) out.set(data.subarray(y * TILE, (y + 1) * TILE), (y0 + y) * n + x0);
  }
  return out;
}

const masks = new Map<string, ImageRef>();
/**
 * How many mask images are kept. One is 4 bytes a texel (16 MB at 2K) and a stroke makes a new one, so without a bound a
 * session of strokes (and of undo) fills a tablet's memory; one that is dropped is made again, from its tiles, when asked.
 */
export const MASK_IMAGES_KEPT = 4;

/** The registry id a layer's mask image has: the size and the content of its tiles. */
export function maskImageId(layer: Pick<PaintLayer, 'size' | 'tiles'>): string {
  let h = 0x811c9dc5;
  const keys = Object.keys(layer.tiles).sort((a, b) => Number(a) - Number(b));
  for (const k of keys) {
    const s = `${k}=${layer.tiles[k]};`;
    for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193);
  }
  return `paint:${layer.size}:${keys.length}:${(h >>> 0).toString(16)}`;
}

/**
 * The mask as an image the engine, the preview and the GPU read like any texture: straight RGBA, 8 bits, rows from the
 * top, white with the mask in the alpha channel (the image node's alpha output is the mask). Made once for each content.
 */
export function maskImage(layer: Pick<PaintLayer, 'size' | 'tiles'>): ImageRef {
  const id = maskImageId(layer);
  const hit = masks.get(id);
  if (hit && getImage(id)) {
    // Most recently used last.
    masks.delete(id);
    masks.set(id, hit);
    return hit;
  }
  const n = layer.size;
  const mask = maskPixels(layer);
  const rgba = new Uint8Array(n * n * 4).fill(255);
  for (let i = 0; i < mask.length; i++) rgba[4 * i + 3] = mask[i];
  const ref = registerImage(id, 'paint mask', { format: 'PNG', bytes: new Uint8Array(0), width: n, height: n, rgba8: rgba, channels: 4 });
  masks.delete(id);
  masks.set(id, ref);
  while (masks.size > MASK_IMAGES_KEPT) {
    const oldest = masks.keys().next().value as string;
    masks.delete(oldest);
    unregisterImage(oldest);
  }
  return ref;
}

/** How many mask images are alive now (a test, the bench). */
export const maskImageCount = (): number => masks.size;

// --- Normalising -------------------------------------------------------------------------------------------------

const clamp = (v: unknown, lo: number, hi: number, fallback: number): number => (typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : fallback);

/** A layer as a file or an action holds it, every field checked; null when it cannot be one. */
export function normalizeLayer(v: unknown): PaintLayer | null {
  if (!v || typeof v !== 'object') return null;
  const r = v as Record<string, unknown>;
  if (typeof r.id !== 'string' || r.id === '') return null;
  const kind: PaintKind = r.kind === 'material' ? 'material' : 'effect';
  const effect = kind === 'effect' && typeof r.effect === 'string' && paintEffect(r.effect) ? (r.effect as PaintEffectKey) : null;
  const material = kind === 'material' && typeof r.material === 'string' ? r.material : null;
  if (kind === 'effect' && !effect) return null;
  if (kind === 'material' && !material) return null;
  const size = (MASK_SIZES as readonly number[]).includes(r.size as number) ? (r.size as MaskSize) : DEFAULT_MASK_SIZE;
  const per = tilesPerRow(size);
  const tiles: Record<string, string> = {};
  if (r.tiles && typeof r.tiles === 'object') {
    for (const [k, id] of Object.entries(r.tiles as Record<string, unknown>)) {
      const i = Number(k);
      if (Number.isInteger(i) && i >= 0 && i < per * per && typeof id === 'string') tiles[String(i)] = id;
    }
  }
  const c = Array.isArray(r.color) && r.color.length === 3 && r.color.every((x) => typeof x === 'number' && Number.isFinite(x)) ? ([clamp(r.color[0], 0, 1, 0), clamp(r.color[1], 0, 1, 0), clamp(r.color[2], 0, 1, 0)] as [number, number, number]) : null;
  return {
    id: r.id,
    name: typeof r.name === 'string' && r.name !== '' ? r.name.slice(0, 80) : null,
    kind,
    effect,
    material,
    size,
    opacity: clamp(r.opacity, 0, 1, 1),
    visible: r.visible !== false,
    color: kind === 'effect' ? c : null,
    roughness: kind === 'effect' && typeof r.roughness === 'number' ? clamp(r.roughness, 0, 1, 0.5) : null,
    relief: clamp(r.relief, 0, 3, 1),
    tiles,
  };
}

/** A new, empty layer. */
export function newLayer(id: string, what: { effect: PaintEffectKey } | { material: MaterialId }, size: MaskSize = DEFAULT_MASK_SIZE): PaintLayer {
  return {
    id,
    name: null,
    kind: 'effect' in what ? 'effect' : 'material',
    effect: 'effect' in what ? what.effect : null,
    material: 'material' in what ? what.material : null,
    size,
    opacity: 1,
    visible: true,
    color: null,
    roughness: null,
    relief: 1,
    tiles: {},
  };
}

export function nextLayerId(paint: PartPaint | undefined): string {
  let max = 0;
  for (const l of paint?.layers ?? []) {
    const n = Number(l.id.slice(2));
    if (l.id.startsWith('pl') && Number.isInteger(n) && n > max) max = n;
  }
  return `pl${max + 1}`;
}

export function layerOf(state: Pick<ProjectState, 'paint'>, part: NodeId, layer: string): PaintLayer | undefined {
  return state.paint?.[part]?.layers.find((l) => l.id === layer);
}

/** The project's paint with the dead dropped: parts that are gone, materials a layer names that are gone. */
export function hasPaint(state: Pick<ProjectState, 'paint'>): boolean {
  return !!state.paint && Object.values(state.paint).some((p) => p.layers.length > 0);
}

// --- Actions -----------------------------------------------------------------------------------------------------

export type PaintAction =
  | ({ type: 'paint/addLayer'; part: NodeId; layer: PaintLayer } & ActionBase)
  | ({ type: 'paint/removeLayer'; part: NodeId; layer: string } & ActionBase)
  | ({ type: 'paint/patchLayer'; part: NodeId; layer: string; patch: Partial<Pick<PaintLayer, 'name' | 'effect' | 'material' | 'opacity' | 'visible' | 'color' | 'roughness' | 'relief'>> } & ActionBase)
  | ({ type: 'paint/moveLayer'; part: NodeId; layer: string; index: number } & ActionBase)
  /** What a stroke changed: tile number to the id of its new content (null: the tile is empty now). Strokes with one gesture are one undo step. */
  | ({ type: 'paint/tiles'; part: NodeId; layer: string; tiles: Record<string, string | null> } & ActionBase)
  /** Empties a layer's mask. */
  | ({ type: 'paint/clearLayer'; part: NodeId; layer: string } & ActionBase);

function withPart(state: ProjectState, part: NodeId, fn: (p: PartPaint) => PartPaint | null): ProjectState {
  const node = state.scene.nodes[part];
  if (!node || node.kind !== 'PART' || !node.mesh) return state;
  const cur = state.paint?.[part] ?? { layers: [] };
  const next = fn(cur);
  if (!next || next === cur) return state;
  const paint = { ...(state.paint ?? {}) };
  if (next.layers.length === 0) delete paint[part];
  else paint[part] = next;
  if (Object.keys(paint).length === 0) {
    const { paint: _gone, ...rest } = state;
    void _gone;
    return rest as ProjectState;
  }
  return { ...state, paint };
}

function withLayer(state: ProjectState, part: NodeId, layer: string, fn: (l: PaintLayer) => PaintLayer | null): ProjectState {
  return withPart(state, part, (p) => {
    const i = p.layers.findIndex((l) => l.id === layer);
    if (i < 0) return null;
    const next = fn(p.layers[i]);
    if (!next) return null;
    const layers = [...p.layers];
    layers[i] = next;
    return { layers };
  });
}

export function reducePaint(state: ProjectState, action: PaintAction): ProjectState {
  switch (action.type) {
    case 'paint/addLayer':
      return withPart(state, action.part, (p) => {
        const l = normalizeLayer(action.layer);
        if (!l || p.layers.length >= MAX_LAYERS || p.layers.some((x) => x.id === l.id)) return null;
        if (l.kind === 'material' && !state.materials[l.material!]) return null;
        return { layers: [...p.layers, l] };
      });
    case 'paint/removeLayer':
      return withPart(state, action.part, (p) => (p.layers.some((l) => l.id === action.layer) ? { layers: p.layers.filter((l) => l.id !== action.layer) } : null));
    case 'paint/patchLayer':
      return withLayer(state, action.part, action.layer, (l) => {
        const merged = normalizeLayer({ ...l, ...action.patch, id: l.id, kind: l.kind, size: l.size, tiles: l.tiles });
        return merged && JSON.stringify(merged) !== JSON.stringify(l) ? merged : null;
      });
    case 'paint/moveLayer':
      return withPart(state, action.part, (p) => {
        const i = p.layers.findIndex((l) => l.id === action.layer);
        if (i < 0) return null;
        const to = Math.max(0, Math.min(p.layers.length - 1, Math.round(action.index)));
        if (to === i) return null;
        const layers = [...p.layers];
        const [l] = layers.splice(i, 1);
        layers.splice(to, 0, l);
        return { layers };
      });
    case 'paint/tiles':
      return withLayer(state, action.part, action.layer, (l) => {
        const per = tilesPerRow(l.size);
        const tiles = { ...l.tiles };
        let changed = false;
        for (const [k, id] of Object.entries(action.tiles)) {
          const i = Number(k);
          if (!Number.isInteger(i) || i < 0 || i >= per * per) continue;
          if (id === null) {
            if (k in tiles) {
              delete tiles[k];
              changed = true;
            }
          } else if (tiles[k] !== id && tileBytes.has(id)) {
            tiles[k] = id;
            changed = true;
          }
        }
        return changed ? { ...l, tiles } : null;
      });
    case 'paint/clearLayer':
      return withLayer(state, action.part, action.layer, (l) => (Object.keys(l.tiles).length > 0 ? { ...l, tiles: {} } : null));
    default:
      return state;
  }
}

// --- The project file --------------------------------------------------------------------------------------------

/** The state's paint without what points at nothing: parts that are gone or no longer have a mesh, a layer whose material is gone. */
export function livingPaint(state: Pick<ProjectState, 'paint' | 'scene' | 'materials'>): Record<NodeId, PartPaint> | undefined {
  if (!state.paint) return undefined;
  const out: Record<NodeId, PartPaint> = {};
  for (const [id, p] of Object.entries(state.paint)) {
    const node = state.scene.nodes[id];
    if (!node || node.kind !== 'PART' || !node.mesh) continue;
    const layers = p.layers.filter((l) => l.kind === 'effect' || (l.material && state.materials[l.material]));
    if (layers.length > 0) out[id] = { layers };
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

/** One entry of the project file's paintTiles block: a tile's id and its packed bytes. */
export interface SavedTile {
  id: string;
  /** What packTile gave. */
  data: Uint8Array;
}

/** The tiles a project file must hold: every tile of the living paint, packed, once each. */
export function tilesToSave(paint: Record<NodeId, PartPaint> | undefined): SavedTile[] {
  const out: SavedTile[] = [];
  const seen = new Set<string>();
  for (const p of Object.values(paint ?? {})) {
    for (const l of p.layers) {
      for (const id of Object.values(l.tiles)) {
        const data = tileBytes.get(id);
        if (!data || seen.has(id)) continue;
        seen.add(id);
        out.push({ id, data: packTile(data) });
      }
    }
  }
  return out;
}

/**
 * The paint of a loaded file made safe: layers normalised, those of parts and materials that are not there dropped, the
 * tiles of the file registered (each checked against the id it came with) and a layer's tile that is missing or damaged
 * left unpainted. How many tiles could not be had is `lost`.
 */
export function placePaint(state: ProjectState, saved: readonly SavedTile[]): { state: ProjectState; lost: number } {
  const raw = (state as { paint?: unknown }).paint;
  if (raw === undefined) return { state, lost: 0 };
  const good = new Set<string>();
  for (const t of saved) {
    const data = unpackTile(t.data);
    if (data && tileIdOf(data) === t.id) {
      registerTile(data);
      good.add(t.id);
    }
  }
  let lost = 0;
  const paint: Record<NodeId, PartPaint> = {};
  if (raw && typeof raw === 'object') {
    for (const [part, p] of Object.entries(raw as Record<string, unknown>)) {
      const list = (p as { layers?: unknown })?.layers;
      if (!Array.isArray(list)) continue;
      const layers: PaintLayer[] = [];
      for (const l of list.slice(0, MAX_LAYERS)) {
        const n = normalizeLayer(l);
        if (!n) continue;
        const tiles: Record<string, string> = {};
        for (const [k, id] of Object.entries(n.tiles)) {
          if (good.has(id) || tileBytes.has(id)) tiles[k] = id;
          else lost++;
        }
        layers.push({ ...n, tiles });
      }
      if (layers.length > 0) paint[part] = { layers };
    }
  }
  const { paint: _old, ...bare } = state;
  void _old;
  const next = (Object.keys(paint).length > 0 ? { ...bare, paint } : bare) as ProjectState;
  const living = livingPaint(next);
  const { paint: _p, ...none } = next;
  void _p;
  return { state: living ? { ...none, paint: living } : (none as ProjectState), lost };
}
