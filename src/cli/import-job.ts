// `repackshot-cli import` (phase Y14): a model file to a project, with no window, through the application's own importers
// (src/io/import.ts: STEP and IGES through occt-import-js, GLB and glTF, OBJ, 3DM, and the rest the sheet reads) and the
// same options code the import sheet applies (core/import-options.ts) and the same store actions the sheet dispatches after
// it (ui/commands.ts `confirmImport`). Every body keeps the name the file gives it: STEP product names, glTF node names, OBJ
// groups and objects, 3DM layers and objects. Names that repeat get a stable suffix. No DOM; the libraries that the
// importers fetch in a browser are loaded from their own files by cli/node-libs.ts.

import { applyImportOptions, centrePivot, defaultImportOptions, fitTextureBudget, releaseImport, withoutImages, type ImportOptions, type ImportUnit, IMPORT_UNITS } from '../core/import-options';
import { recordOptions } from '../core/reimport';
import { productParts, partWorldBounds, type NodeId, type SceneNode } from '../core/scene';
import { createInitialState, reduce, type Action, type ProjectState } from '../core/store';
import { registerTextureImage } from '../core/texture-images';
import { detectFormat, importFile, type ImportFormat } from '../io/import';
import { importMessageText, SET_PIECE_NAMES } from './import-words';
import { releaseNodeLibs, useNodeCad, useNodeRhino } from './node-libs';

/** What the command is given. */
export interface ImportRequest {
  /** The file's name (its extension and its name decide the format and the model's name). */
  name: string;
  bytes: Uint8Array;
  /** The numbers' unit, overriding what the file declares (and the size guess for a file that declares none). */
  units?: ImportUnit;
  /** A project whose studio, cameras and render settings the result keeps; its product is replaced. */
  template?: ProjectState;
  /** The files next to the model that it names: an OBJ's `.mtl`, textures, a glTF's `.bin`. */
  companions?: ReadonlyMap<string, Blob>;
}

/** One body of the result, as `--json` lists it. */
export interface ImportedPart {
  /** The name in the project (the file's own, with a suffix only where two bodies shared one). */
  name: string;
  /** The name the file gave it, when the suffix changed it. */
  fileName?: string;
  triangles: number;
  /** World bounds in millimetres, the model's Z up: after the import's centring and resting on the floor. */
  bounds: { min: [number, number, number]; max: [number, number, number] };
}

export interface Imported {
  state: ProjectState;
  format: ImportFormat;
  units: ImportUnit;
  parts: ImportedPart[];
  /** What the readers said while reading, in words. */
  messages: string[];
}

/** The unit a word on the command line names, or throws with the ones there are. */
export function parseUnits(text: string): ImportUnit {
  const u = text.trim().toLowerCase();
  const hit = IMPORT_UNITS.find((k) => k === u);
  if (!hit) throw new Error(`a unit is ${IMPORT_UNITS.join(', ')} (got "${text}")`);
  return hit;
}

/**
 * Names the bodies of a model apart: the first keeps its name, the next ones of the same name become `Name (2)`,
 * `Name (3)`... (skipping any name the file already uses), in the file's order, so the same file always gives the same names.
 */
export function uniqueNames(names: readonly string[]): string[] {
  const taken = new Set(names);
  const seen = new Set<string>();
  const next = new Map<string, number>();
  return names.map((name) => {
    if (!seen.has(name)) {
      seen.add(name);
      return name;
    }
    let n = next.get(name) ?? 2;
    let candidate = `${name} (${n})`;
    while (taken.has(candidate) || seen.has(candidate)) candidate = `${name} (${++n})`;
    next.set(name, n + 1);
    seen.add(candidate);
    return candidate;
  });
}


/** The model's bodies in the file's order (a walk down the tree). */
function partsInOrder(nodes: Record<NodeId, SceneNode>, roots: readonly NodeId[]): NodeId[] {
  const out: NodeId[] = [];
  const walk = (id: NodeId) => {
    const n = nodes[id];
    if (!n) return;
    if (n.kind === 'PART') out.push(id);
    for (const c of n.children) walk(c);
  };
  for (const r of roots) walk(r);
  return out;
}

/** A model file to a project: what the import sheet makes with its defaults, in Node. Throws with the reason. */
export async function importModel(req: ImportRequest): Promise<Imported> {
  const format = detectFormat(req.name, req.bytes);
  if (!format) throw new Error(`${req.name}: unknown file format`);
  if (format === 'STEP' || format === 'IGES') useNodeCad();
  if (format === '3DM') useNodeRhino();
  let read;
  try {
    read = await importFile({ name: req.name, bytes: req.bytes }, req.companions ? { companions: req.companions } : {});
  } catch (err) {
    throw new Error(`${req.name}: ${err instanceof Error ? err.message : String(err)}`);
  } finally {
    releaseNodeLibs();
  }
  const base = req.template ?? createInitialState();
  // The sheet's defaults: the file's units and axes, centred, resting on the floor, the camera framed; the product replaces
  // what was there (a template's own).
  const options: ImportOptions = { ...defaultImportOptions(read.detected, false), mode: 'replace', ...(req.units ? { units: req.units } : {}) };
  const applied = applyImportOptions(read, options);
  if (applied.roots.length === 0) throw new Error(`${req.name}: every part is hidden in the file`);
  releaseImport(read, applied);
  const placed = centrePivot(applied);

  // The textures that fit the project's budget (as the sheet does); the others leave their materials.
  const textures = fitTextureBudget(applied.textures ?? [], new Map());
  const gone = new Set(textures.filter((x) => x.dropped && x.id).map((x) => x.id));
  for (const x of textures) {
    if (x.dropped || x.unused || !x.bytes) continue;
    try {
      registerTextureImage(x.name, x.bytes, x.id);
    } catch {
      gone.add(x.id);
    }
  }

  // Part names: the file's, made unique. `fileName` keeps what the file said, as the sheet does (Replace model reads it).
  const order = partsInOrder(placed.nodes, placed.roots);
  const unique = uniqueNames(order.map((id) => placed.nodes[id].name));
  const nodes: Record<NodeId, SceneNode> = Object.fromEntries(Object.entries(placed.nodes).map(([id, n]) => [id, { ...n, fileName: n.fileName ?? n.name }]));
  order.forEach((id, i) => {
    nodes[id] = { ...nodes[id], name: unique[i] };
  });
  const rootId = placed.roots[0];
  const root = nodes[rootId];
  if (root?.source) nodes[rootId] = { ...root, source: { ...root.source, importOptions: recordOptions(options) } };
  const model = { nodes, roots: placed.roots, materials: withoutImages(placed.materials, gone) };

  const steps: Action[] = [
    { type: 'scene/addModel', payload: model, replace: true },
    { type: 'scene/center', ids: [] },
    { type: 'scene/restOnFloor', ids: [] },
    { type: 'camera/frame' },
    { type: 'scene/setInitial', ids: [] },
    { type: 'studio/fitSet', names: SET_PIECE_NAMES },
  ];
  let state = base;
  const stem = req.name.replace(/^.*[\\/]/, '').replace(/\.[^.]+$/, '') || req.name;
  if (!req.template || !req.template.meta.name) state = reduce(state, { type: 'meta/rename', name: stem });
  for (const step of steps) {
    // The actions that name nodes name the model that just came in: the last root.
    const roots = state.scene.roots;
    const added = step.type === 'scene/addModel' ? [] : [roots[roots.length - 1]];
    state = reduce(state, 'ids' in step ? { ...step, ids: added } : step);
  }

  const parts = productParts(state).map((id): ImportedPart => {
    const n = state.scene.nodes[id];
    const b = partWorldBounds(state, id);
    const round = (v: readonly number[]) => v.map((x) => Math.round(x * 1000) / 1000) as [number, number, number];
    return { name: n.name, ...(n.fileName && n.fileName !== n.name ? { fileName: n.fileName } : {}), triangles: n.mesh?.triangles ?? 0, bounds: { min: round(b.min), max: round(b.max) } };
  });
  return { state, format, units: options.units, parts, messages: [...read.warnings, ...read.notes, ...applied.notes].map(importMessageText) };
}
