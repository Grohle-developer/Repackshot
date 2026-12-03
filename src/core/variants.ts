// Product variants (phase V1, SPEC §3.3): the looks of one product. A variant is a name and what each node of the
// product wears and shows: the material of every part (and of its faces), and which nodes are hidden. The colourways
// of a bottle, a chair in its three woods, a kit with and without its lid: one project, one geometry, several
// pictures.
//
// A variant is taken from the scene (`variant/add`: the look there is now), applied to it (`variant/apply`: one undo
// step that puts every material and every visibility back) and taken again after a change (`variant/update`). It names
// material instances of the project, so two variants may share a material (editing it changes both), and an instance a
// variant names is kept while the variant is (core/materials.ts `pruneMaterials`). The decoration of a set is not the
// product: a variant does not hold it. A node made after a variant was taken is not in it: applying the variant leaves
// it as it is. A node or a material that is gone is skipped.
//
// A render takes a variant as it takes a saved studio (core/render.ts): the scene as it is, one variant, or each of
// them (cameras × studios × variants), every job on a copy of the project with its variant applied.
// Pure: no DOM, no engine.

import { nextId } from './ids';
import type { MaterialId } from './materials';
import { isSetPiece, type FaceRange, type NodeId, type SceneNode } from './scene';
import type { ActionBase, ProjectState } from './store';

/** What a variant holds of a node: whether it shows, and for a part its material and the materials of its faces. */
export interface VariantNode {
  visible: boolean;
  /** PART: the material of the whole part (null: none). Absent for a group or a model. */
  material?: MaterialId | null;
  /** PART: the faces with a material of their own. */
  faces?: FaceRange[];
}

export interface ProductVariant {
  id: string;
  name: string;
  nodes: Record<NodeId, VariantNode>;
  /** V1b: a small picture of the product in this look, as it was when the look was taken (a data URL). */
  thumb?: string;
}

export interface VariantsState {
  list: ProductVariant[];
}

export const VARIANT_LIMITS = {
  /** The most variants a project holds. */
  max: 64,
  /** The longest name. */
  name: 60,
  /** The longest thumbnail, in characters of its data URL. */
  thumb: 60000,
} as const;

export function defaultVariants(): VariantsState {
  return { list: [] };
}

const sameFaces = (a: readonly FaceRange[] | undefined, b: readonly FaceRange[] | undefined): boolean => {
  const x = a ?? [];
  const y = b ?? [];
  return x.length === y.length && x.every((f, i) => f.start === y[i].start && f.count === y[i].count && f.material === y[i].material);
};

/** What a variant would hold of a node as it is now. */
function nodeLook(n: SceneNode): VariantNode {
  if (n.kind !== 'PART') return { visible: n.visible };
  return { visible: n.visible, material: n.material ?? null, ...(n.faceMaterials && n.faceMaterials.length > 0 ? { faces: n.faceMaterials.map((f) => ({ ...f })) } : {}) };
}

/** The look of the product as it is: every node that is not a set's decoration. */
export function captureLook(state: Pick<ProjectState, 'scene'>): Record<NodeId, VariantNode> {
  const out: Record<NodeId, VariantNode> = {};
  for (const n of Object.values(state.scene.nodes)) if (!isSetPiece(n)) out[n.id] = nodeLook(n);
  return out;
}

export function variantById(state: Pick<ProjectState, 'variants'>, id: string): ProductVariant | undefined {
  return state.variants.list.find((v) => v.id === id);
}

/** Whether a node of the scene is as a variant holds it (a node the variant does not hold, or names a material that is gone for, counts as it is). */
function nodeMatches(state: Pick<ProjectState, 'materials'>, n: SceneNode, want: VariantNode): boolean {
  if (n.visible !== want.visible) return false;
  if (n.kind !== 'PART' || want.material === undefined) return true;
  const material = want.material !== null && !state.materials[want.material] ? (n.material ?? null) : want.material;
  const faces = (want.faces ?? []).filter((f) => state.materials[f.material]);
  return (n.material ?? null) === material && sameFaces(n.faceMaterials, faces);
}

/** Whether the scene shows a variant: every node it holds (and that is still there) is as it says. */
export function showsVariant(state: Pick<ProjectState, 'scene' | 'materials'>, v: ProductVariant): boolean {
  let any = false;
  for (const [id, want] of Object.entries(v.nodes)) {
    const n = state.scene.nodes[id];
    if (!n || isSetPiece(n)) continue;
    any = true;
    if (!nodeMatches(state, n, want)) return false;
  }
  return any;
}

/** The variant the scene shows now (the first one, in the list's order), or null. */
export function activeVariant(state: Pick<ProjectState, 'scene' | 'materials' | 'variants'>): string | null {
  return state.variants.list.find((v) => showsVariant(state, v))?.id ?? null;
}

/**
 * The project with a variant applied: the materials and the visibility of the nodes it holds. A node or a material
 * that is gone is skipped; the same state when nothing changes.
 */
export function applyVariant<S extends Pick<ProjectState, 'scene' | 'materials'>>(state: S, v: ProductVariant): S {
  let nodes: Record<NodeId, SceneNode> | null = null;
  for (const [id, want] of Object.entries(v.nodes)) {
    const n = state.scene.nodes[id];
    if (!n || isSetPiece(n) || nodeMatches(state, n, want)) continue;
    const next: SceneNode = { ...n, visible: want.visible };
    if (n.kind === 'PART' && want.material !== undefined) {
      if (want.material === null || state.materials[want.material]) next.material = want.material;
      const faces = (want.faces ?? []).filter((f) => state.materials[f.material]).map((f) => ({ ...f }));
      if (faces.length > 0) next.faceMaterials = faces;
      else delete next.faceMaterials;
    }
    (nodes ??= { ...state.scene.nodes })[id] = next;
  }
  return nodes ? { ...state, scene: { ...state.scene, nodes } } : state;
}

/** The material instances the variants name: kept while a variant names them. */
export function variantMaterials(state: Pick<ProjectState, 'variants'>): Set<MaterialId> {
  const out = new Set<MaterialId>();
  for (const v of state.variants?.list ?? []) {
    for (const n of Object.values(v.nodes)) {
      if (n.material) out.add(n.material);
      for (const f of n.faces ?? []) out.add(f.material);
    }
  }
  return out;
}

/** How many parts of the scene a variant dresses differently from the scene as it is. */
export function variantChanges(state: Pick<ProjectState, 'scene' | 'materials'>, v: ProductVariant): number {
  let n = 0;
  for (const [id, want] of Object.entries(v.nodes)) {
    const node = state.scene.nodes[id];
    if (node && !isSetPiece(node) && !nodeMatches(state, node, want)) n++;
  }
  return n;
}

/** A thumbnail as a project may hold it: a picture's data URL of a sane size, else nothing. */
const cleanThumb = (v: unknown): { thumb?: string } => (typeof v === 'string' && /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(v) && v.length <= VARIANT_LIMITS.thumb ? { thumb: v } : {});

const cleanName = (name: unknown): string => (typeof name === 'string' ? name.replace(/\s+/g, ' ').trim().slice(0, VARIANT_LIMITS.name) : '');

/** A name no other variant has: `name`, or `name 2`, `name 3`… */
export function freeName(list: readonly ProductVariant[], name: string, except?: string): string {
  const taken = new Set(list.filter((v) => v.id !== except).map((v) => v.name));
  if (!taken.has(name)) return name;
  for (let i = 2; ; i++) {
    const candidate = `${name.slice(0, VARIANT_LIMITS.name - String(i).length - 1)} ${i}`;
    if (!taken.has(candidate)) return candidate;
  }
}

/** The variants of a file, every field checked (a damaged entry is left out, never the project). */
export function sanitizeVariants(raw: unknown): VariantsState {
  const list: ProductVariant[] = [];
  const src = raw && typeof raw === 'object' && Array.isArray((raw as { list?: unknown }).list) ? (raw as { list: unknown[] }).list : [];
  const seen = new Set<string>();
  for (const item of src.slice(0, VARIANT_LIMITS.max)) {
    if (!item || typeof item !== 'object') continue;
    const v = item as Partial<ProductVariant>;
    const name = cleanName(v.name);
    if (typeof v.id !== 'string' || !v.id || seen.has(v.id) || !name || !v.nodes || typeof v.nodes !== 'object') continue;
    const nodes: Record<NodeId, VariantNode> = {};
    for (const [id, n] of Object.entries(v.nodes as Record<string, unknown>)) {
      if (!n || typeof n !== 'object') continue;
      const x = n as Partial<VariantNode>;
      const node: VariantNode = { visible: x.visible !== false };
      if (x.material === null || typeof x.material === 'string') node.material = x.material;
      if (Array.isArray(x.faces)) {
        const faces = x.faces.filter((f) => f && Number.isInteger(f.start) && Number.isInteger(f.count) && f.start >= 0 && f.count > 0 && typeof f.material === 'string').map((f) => ({ start: f.start, count: f.count, material: f.material }));
        if (faces.length > 0 && node.material !== undefined) node.faces = faces;
      }
      nodes[id] = node;
    }
    seen.add(v.id);
    list.push({ id: v.id, name: freeName(list, name), nodes, ...cleanThumb(v.thumb) });
  }
  return { list };
}

export type VariantAction =
  /** Takes the look of the scene as a new variant (`name`: its name, made unique). */
  | ({ type: 'variant/add'; name: string; thumb?: string } & ActionBase)
  /** Takes the look of the scene again into a variant there is. */
  | ({ type: 'variant/update'; id: string; thumb?: string } & ActionBase)
  /** Puts a variant on the scene. */
  | ({ type: 'variant/apply'; id: string } & ActionBase)
  | ({ type: 'variant/rename'; id: string; name: string } & ActionBase)
  | ({ type: 'variant/remove'; id: string } & ActionBase)
  /** Moves a variant to the place `to` of the list. */
  | ({ type: 'variant/move'; id: string; to: number } & ActionBase);

export function reduceVariants(state: ProjectState, action: VariantAction): ProjectState {
  const list = state.variants.list;
  const withList = (next: ProductVariant[]): ProjectState => ({ ...state, variants: { ...state.variants, list: next } });
  switch (action.type) {
    case 'variant/add': {
      const name = cleanName(action.name);
      if (!name || list.length >= VARIANT_LIMITS.max) return state;
      const nodes = captureLook(state);
      if (Object.keys(nodes).length === 0) return state;
      return withList([...list, { id: nextId('v', list.map((v) => v.id)), name: freeName(list, name), nodes, ...cleanThumb(action.thumb) }]);
    }
    case 'variant/update': {
      const v = variantById(state, action.id);
      if (!v || showsVariant(state, v)) {
        // The same look, but the scene may have nodes the variant did not hold yet.
        if (!v || Object.keys(captureLook(state)).every((id) => v.nodes[id])) return state;
      }
      // The picture is the new look's; without one, the old look's goes.
      return withList(list.map((x) => (x.id === action.id ? { id: x.id, name: x.name, nodes: captureLook(state), ...cleanThumb(action.thumb) } : x)));
    }
    case 'variant/apply': {
      const v = variantById(state, action.id);
      return v ? applyVariant(state, v) : state;
    }
    case 'variant/rename': {
      const v = variantById(state, action.id);
      const name = cleanName(action.name);
      if (!v || !name) return state;
      const free = freeName(list, name, v.id);
      return free === v.name ? state : withList(list.map((x) => (x.id === v.id ? { ...x, name: free } : x)));
    }
    case 'variant/remove':
      return list.some((v) => v.id === action.id) ? withList(list.filter((v) => v.id !== action.id)) : state;
    case 'variant/move': {
      const from = list.findIndex((v) => v.id === action.id);
      const to = Math.max(0, Math.min(list.length - 1, Math.round(action.to)));
      if (from < 0 || from === to) return state;
      const next = [...list];
      next.splice(to, 0, next.splice(from, 1)[0]);
      return withList(next);
    }
    default:
      return state;
  }
}
