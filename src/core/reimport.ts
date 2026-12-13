// Re-import a changed model (phase Y2, ROADMAP): File ▸ Replace model… reads a new version of a model's file and puts
// it where the old one was, keeping what the person did to it, part by part. The matcher (core/reimport-match.ts)
// says which part of the file is which part of the project; the person confirms or changes that in a sheet; this
// module turns the answer into ONE state change (`scene/replaceModel`, one undo step).
//
// What a matched part keeps: its material (and the materials of its faces, when the triangles are still the same
// number), its name, visibility, lock, "hidden to the camera", smoothing, pivot, physics role, and the moves the
// person made to it, relative to the new part. Labels live in the material, in the part's space: they come along, are
// moved with the part if the new part's origin moved, and the ones that no longer reach its surface are listed. What
// refers to a part (variants, animation clips, saved studios, a camera's focus, the selection) follows it; what refers
// to a part that is gone is removed and counted. The cameras, studio, lights and environment are not touched.
// Pure: no DOM; the meshes it reads come from the registry (core/meshes.ts).

import { cloneInstance, partMaterials, type MaterialId } from './materials';
import { fingerprints, matchParts, modelDiagonal, pointTriangleDistance, type MatchResult, type PartFingerprint } from './reimport-match';
import { addModelMapped, type ModelPayload, type NodeId, type SceneNode, type Transform } from './scene';
import { getMesh } from './meshes';
import { mat4Compose, mat4Invert, transformDirection, type Vec3 } from './math';
import { nextId } from './ids';
import { variantMaterials, type ProductVariant, type VariantNode } from './variants';
import type { MotionClip } from './animation';
import type { ImportOptions } from './import-options';
import type { ModelLink } from './live-link';
import type { ActionBase, ProjectState } from './store';

/** What becomes of one part of the project: `FULL` brings everything over, `MATERIAL` only what it wears. `to: null` drops it. */
export interface ReplaceChoice {
  /** The part of the file (an id of the payload). */
  to: NodeId | null;
  scope: 'FULL' | 'MATERIAL';
}

/** The answer for every part of the project (its id → what becomes of it). */
export type ReplaceChoices = Record<NodeId, ReplaceChoice>;

export type ReimportAction =
  | ({ type: 'scene/replaceModel'; model: NodeId; payload: ModelPayload; choices: ReplaceChoices } & ActionBase)
  /** Y12: a model's link to a modelling program, set, changed (Auto-update) or removed (null). */
  | ({ type: 'scene/setLink'; model: NodeId; link: ModelLink | null } & ActionBase);

/** What the sheet shows before anything changes. */
export interface ReplacePlan {
  model: NodeId;
  olds: PartFingerprint[];
  news: PartFingerprint[];
  diag: number;
  match: MatchResult;
  /** The matcher's own answer: every match brought over in full, what has none dropped. */
  choices: ReplaceChoices;
}

/** What a replace did, for the toast and the log. */
export interface ReplaceReport {
  /** The model's name. */
  model: string;
  carried: number;
  /** Parts that gave their material to another part only. */
  materialOnly: number;
  /** Names of the parts of the project that are gone. */
  dropped: string[];
  /** Names of the parts of the file that came without a counterpart. */
  added: string[];
  /** Parts with labels that no longer reach the new surface. */
  labelsOff: { part: string; count: number }[];
  /** Parts whose face materials could not be kept (the triangles are not the same number). */
  faceMaterialsDropped: string[];
  clipsRemoved: number;
  variantEntriesRemoved: number;
  /** Camera focus, pivots, pinned parts, saved studios' entries... that named a part that is gone. */
  referencesCleared: number;
}

/** The import options a model is read with again on Replace (not where it goes: the mode and the camera). */
const RECORDED_OPTIONS = ['units', 'upAxis', 'center', 'restOnFloor', 'groupBy', 'materials', 'separate', 'tessellation', 'chordPercent', 'angleDeg', 'importHidden', 'flipNormals'] as const;

/** The part of an import's options that is kept with the model (`ModelSource.importOptions`). */
export function recordOptions(options: ImportOptions): Partial<ImportOptions> {
  const out: Record<string, unknown> = {};
  for (const k of RECORDED_OPTIONS) out[k] = options[k];
  return out as Partial<ImportOptions>;
}

/** The sheet's options for replacing a model: the ones it was imported with when they were kept, else `base`; always added, never replacing the scene. */
export function replaceOptions(base: ImportOptions, state: Pick<ProjectState, 'scene'>, model: NodeId): ImportOptions {
  const recorded = state.scene.nodes[model]?.source?.importOptions;
  return { ...base, ...(recorded ?? {}), mode: 'add' };
}

/** The models of the project: the top-level MODEL nodes (a set's decoration is not one). */
export function modelsOf(state: Pick<ProjectState, 'scene'>): NodeId[] {
  return state.scene.roots.filter((id) => state.scene.nodes[id]?.kind === 'MODEL' && !state.scene.nodes[id].setPiece);
}

/** The matcher's answer for a model and a new version of it. */
export function planReplace(state: ProjectState, model: NodeId, payload: ModelPayload): ReplacePlan {
  const olds = fingerprints(state.scene.nodes, model, true);
  const root = payload.roots[0];
  const news = root ? fingerprints(payload.nodes, root, false) : [];
  const match = matchParts(olds, news);
  return { model, olds, news, diag: modelDiagonal(olds, news), match, choices: defaultChoices(match) };
}

/** Every match brought over in full (also the low-confidence ones, until the person says otherwise); what has none dropped. */
export function defaultChoices(match: MatchResult): ReplaceChoices {
  const out: ReplaceChoices = {};
  for (const m of match.matches) out[m.old] = { to: m.next, scope: 'FULL' };
  for (const id of match.unmatchedOld) out[id] = { to: null, scope: 'FULL' };
  return out;
}

const cloneT = (t: Transform): Transform => ({ position: [...t.position] as Vec3, rotation: [...t.rotation] as Vec3, scale: [...t.scale] as Vec3 });

/** The new node's pose with what the person did to the old one (its pose against where the file had put it) on top. */
function carryTransform(fresh: Transform, old: SceneNode): Transform {
  const rest = old.initial ?? old.transform;
  const ratio = (a: number, b: number): number => (Math.abs(b) > 1e-12 ? a / b : 1);
  return {
    position: [0, 1, 2].map((k) => fresh.position[k] + old.transform.position[k] - rest.position[k]) as Vec3,
    rotation: [0, 1, 2].map((k) => fresh.rotation[k] + old.transform.rotation[k] - rest.rotation[k]) as Vec3,
    scale: [0, 1, 2].map((k) => fresh.scale[k] * ratio(old.transform.scale[k], rest.scale[k])) as Vec3,
  };
}

/** The parts' fields the person owns, taken from the old node onto the new one. */
function carryState(q: SceneNode, o: SceneNode): SceneNode {
  const next: SceneNode = { ...q, name: o.name, visible: o.visible, locked: o.locked, transform: carryTransform(q.transform, o) };
  if (o.cameraHidden !== undefined) next.cameraHidden = o.cameraHidden;
  if (o.pivot) next.pivot = { ...o.pivot, ...(o.pivot.point ? { point: [...o.pivot.point] as Vec3 } : {}) };
  if (o.physics) next.physics = { ...o.physics };
  if (o.kind === 'PART' && o.smooth !== undefined) next.smooth = o.smooth;
  return next;
}

function emptyReport(model: string): ReplaceReport {
  return { model, carried: 0, materialOnly: 0, dropped: [], added: [], labelsOff: [], faceMaterialsDropped: [], clipsRemoved: 0, variantEntriesRemoved: 0, referencesCleared: 0 };
}

/** Whether a label of a part (in the part's space) still has the new surface within its reach. */
function labelReaches(part: SceneNode, origin: Vec3, reach: number): boolean {
  const data = part.mesh ? getMesh(part.mesh.id) : undefined;
  if (!data) return true;
  const p = data.positions;
  const i = data.indices;
  const at = (k: number): Vec3 => [p[k * 3], p[k * 3 + 1], p[k * 3 + 2]];
  for (let t = 0; t + 2 < i.length; t += 3) if (pointTriangleDistance(origin, at(i[t]), at(i[t + 1]), at(i[t + 2])) <= reach) return true;
  return i.length < 3;
}

/**
 * The project with a model replaced by a new version of it, `choices` saying what becomes of each of its parts, and what
 * was done in the report. The reducer of `scene/replaceModel`; the sheet calls it too, on the state it is open over, to
 * say what Apply would do.
 */
export function replaceModel(state: ProjectState, modelId: NodeId, payload: ModelPayload, choices: ReplaceChoices): { state: ProjectState; report: ReplaceReport } {
  const oldModel = state.scene.nodes[modelId];
  const payloadRoot = payload.roots[0];
  if (!oldModel || oldModel.kind !== 'MODEL' || !payloadRoot || !payload.nodes[payloadRoot]) return { state, report: emptyReport(oldModel?.name ?? '') };
  const report = emptyReport(oldModel.name);
  const { state: added, nodeMap, matMap } = addModelMapped(state, payload, false);
  const newRoot = nodeMap.get(payloadRoot)!;
  const oldIds = new Set<NodeId>();
  const collect = (id: NodeId): void => {
    oldIds.add(id);
    for (const c of state.scene.nodes[id]?.children ?? []) collect(c);
  };
  collect(modelId);
  const nodes: Record<NodeId, SceneNode> = { ...added.scene.nodes };
  // The names the file gives are what the next replace compares.
  for (const [pid, n] of Object.entries(payload.nodes)) {
    const id = nodeMap.get(pid);
    if (id && nodes[id]) nodes[id] = { ...nodes[id], fileName: n.fileName ?? n.name };
  }
  const idMap = new Map<NodeId, NodeId>([[modelId, newRoot]]);
  const taken = Object.keys(nodes);

  // --- Parts ---------------------------------------------------------------------------------------------------
  const usedNew = new Set<NodeId>();
  const carried: { from: SceneNode; to: NodeId; full: boolean; keepFaces: boolean }[] = [];
  const handled = new Set<NodeId>();
  const ordered = Object.entries(choices).sort(([, a], [, b]) => (a.scope === b.scope ? 0 : a.scope === 'FULL' ? -1 : 1));
  for (const [from, choice] of ordered) {
    const o = state.scene.nodes[from];
    if (!o || o.kind !== 'PART' || !oldIds.has(from)) continue;
    handled.add(from);
    const target = choice.to === null ? undefined : nodeMap.get(choice.to);
    if (!target || nodes[target]?.kind !== 'PART' || usedNew.has(target)) {
      report.dropped.push(o.name);
      continue;
    }
    usedNew.add(target);
    const full = choice.scope === 'FULL';
    let q = nodes[target];
    const keepFaces = !!o.mesh && !!q.mesh && o.mesh.triangles === q.mesh.triangles;
    if (o.material && state.materials[o.material]) q = { ...q, material: o.material };
    else if (o.material === null) q = { ...q, material: null };
    if (keepFaces) {
      const faces = (o.faceMaterials ?? []).filter((f) => state.materials[f.material]).map((f) => ({ ...f }));
      const { faceMaterials: _drop, ...rest } = q;
      q = faces.length > 0 ? { ...rest, faceMaterials: faces } : rest;
    } else if (o.faceMaterials && o.faceMaterials.length > 0) report.faceMaterialsDropped.push(o.name);
    if (full) {
      q = carryState(q, o);
      idMap.set(from, target);
      report.carried++;
    } else report.materialOnly++;
    nodes[target] = q;
    carried.push({ from: o, to: target, full, keepFaces });
  }
  for (const id of oldIds) {
    const o = state.scene.nodes[id];
    if (o?.kind === 'PART' && !handled.has(id)) report.dropped.push(o.name);
  }
  const payloadParts = Object.entries(payload.nodes).filter(([, n]) => n.kind === 'PART');
  for (const [pid, n] of payloadParts) {
    const mapped = nodeMap.get(pid);
    if (mapped && !usedNew.has(mapped)) report.added.push(n.name);
  }

  // --- Groups --------------------------------------------------------------------------------------------------
  const pathOf = (tree: Readonly<Record<NodeId, SceneNode>>, id: NodeId, root: NodeId): string => {
    const names: string[] = [];
    for (let cur: NodeId | null = id; cur && cur !== root; cur = tree[cur]?.parent ?? null) names.unshift(tree[cur].fileName ?? tree[cur].name);
    return names.join('\u0001');
  };
  const newGroups = new Map<string, NodeId>();
  for (const [pid, n] of Object.entries(payload.nodes)) {
    const key = pathOf(payload.nodes, pid, payloadRoot);
    if (n.kind === 'GROUP' && !newGroups.has(key)) newGroups.set(key, nodeMap.get(pid)!);
  }
  const foundGroup = new Map<NodeId, NodeId>();
  for (const id of oldIds) {
    const g = state.scene.nodes[id];
    if (g.kind !== 'GROUP' || g.pattern) continue;
    const target = newGroups.get(pathOf(state.scene.nodes, id, modelId));
    if (!target || [...foundGroup.values()].includes(target)) continue;
    foundGroup.set(id, target);
    idMap.set(id, target);
    nodes[target] = carryState(nodes[target], g);
  }
  // A group the person made (not in the file): it is made again around the parts that carried over.
  const remade = new Map<NodeId, NodeId>();
  const ensureGroup = (gid: NodeId): NodeId => {
    const known = foundGroup.get(gid) ?? remade.get(gid);
    if (known) return known;
    const og = state.scene.nodes[gid];
    const parentOld = og.parent ? state.scene.nodes[og.parent] : undefined;
    const parent = !parentOld || parentOld.id === modelId || parentOld.kind !== 'GROUP' || parentOld.pattern ? newRoot : ensureGroup(parentOld.id);
    const id = nextId('n', taken);
    taken.push(id);
    const { pattern: _p, ...rest } = og;
    nodes[id] = { ...rest, id, parent, children: [], transform: cloneT(og.transform), initial: cloneT(og.initial ?? og.transform) };
    nodes[parent] = { ...nodes[parent], children: [...nodes[parent].children, id] };
    remade.set(gid, id);
    idMap.set(gid, id);
    return id;
  };
  for (const c of carried) {
    if (!c.full) continue;
    let g: NodeId | null = c.from.parent;
    while (g && g !== modelId && state.scene.nodes[g]?.kind !== 'GROUP') g = state.scene.nodes[g]?.parent ?? null;
    if (!g || g === modelId || foundGroup.has(g) || state.scene.nodes[g].pattern) continue;
    const k = ensureGroup(g);
    const q = nodes[c.to];
    if (q.parent === k) continue;
    if (q.parent) nodes[q.parent] = { ...nodes[q.parent], children: nodes[q.parent].children.filter((x) => x !== c.to) };
    nodes[k] = { ...nodes[k], children: [...nodes[k].children, c.to] };
    nodes[c.to] = { ...q, parent: k };
  }

  // --- The model's own node -------------------------------------------------------------------------------------
  const fresh = nodes[newRoot];
  const stem = oldModel.source?.name.replace(/\.[^.]+$/, '');
  const root: SceneNode = carryState(fresh, oldModel);
  root.name = oldModel.name === stem && fresh.name ? fresh.name : oldModel.name;
  root.transform = cloneT(oldModel.transform);
  root.initial = cloneT(oldModel.initial ?? oldModel.transform);
  // Y12: the link to a modelling program is the model's, not the file's: it stays unless the new file brings its own.
  if (oldModel.source?.link && root.source && !root.source.link) root.source = { ...root.source, link: oldModel.source.link };
  nodes[newRoot] = root;
  for (const id of oldIds) delete nodes[id];
  const roots = state.scene.roots.map((r) => (r === modelId ? newRoot : r));

  // --- Labels: they live in the material, in the part's space ----------------------------------------------------
  const materials = { ...added.materials };
  const usersOf = (m: MaterialId): NodeId[] => Object.values(nodes).filter((n) => partMaterials(n).includes(m)).map((n) => n.id);
  for (const c of carried) {
    const q = nodes[c.to];
    const mid = q.material;
    if (!mid || !materials[mid] || materials[mid].textures.labels.length === 0) continue;
    const rest = c.from.initial ?? c.from.transform;
    const born = q.initial ?? q.transform;
    const d: Vec3 = [rest.position[0] - born.position[0], rest.position[1] - born.position[1], rest.position[2] - born.position[2]];
    const shift = transformDirection(mat4Invert(mat4Compose(born.position, born.rotation, born.scale)), d);
    let inst = materials[mid];
    if (Math.hypot(shift[0], shift[1], shift[2]) > 1e-4) {
      const moved = inst.textures.labels.map((l) => ({ ...l, origin: [l.origin[0] + shift[0], l.origin[1] + shift[1], l.origin[2] + shift[2]] as Vec3 }));
      if (usersOf(mid).length <= 1) {
        inst = { ...inst, textures: { ...inst.textures, labels: moved } };
        materials[mid] = inst;
      } else {
        const id = nextId('m', Object.keys(materials));
        const copy = cloneInstance(inst, id);
        inst = { ...copy, textures: { ...copy.textures, labels: moved } };
        materials[id] = inst;
        nodes[c.to] = { ...q, material: id, ...(q.faceMaterials ? { faceMaterials: q.faceMaterials.map((f) => (f.material === mid ? { ...f, material: id } : f)) } : {}) };
      }
    }
    const off = inst.textures.labels.filter((l) => !labelReaches(nodes[c.to], l.origin, l.depthMm > 0 ? l.depthMm : 0.5 * l.widthMm)).length;
    if (off > 0) report.labelsOff.push({ part: nodes[c.to].name, count: off });
  }

  // --- What refers to a part ------------------------------------------------------------------------------------
  const mapId = (id: NodeId): NodeId | null | undefined => (oldIds.has(id) ? (idMap.get(id) ?? null) : undefined);
  const keptFaces = new Map(carried.filter((c) => c.full).map((c) => [c.from.id, c.keepFaces]));

  const variants = state.variants.list.map((v): ProductVariant => {
    const out: Record<NodeId, VariantNode> = {};
    for (const [id, vn] of Object.entries(v.nodes)) {
      const to = mapId(id);
      if (to === undefined) out[id] = vn;
      else if (to === null) report.variantEntriesRemoved++;
      else {
        const { faces, ...rest } = vn;
        out[to] = faces && keptFaces.get(id) !== false ? vn : rest;
      }
    }
    return { ...v, nodes: out };
  });

  const clips: MotionClip[] = [];
  for (const c of state.animation.clips) {
    let clip = c;
    if (c.target.kind === 'NODE') {
      const to = mapId(c.target.id);
      if (to === null) {
        report.clipsRemoved++;
        continue;
      }
      if (to !== undefined && to !== c.target.id) clip = { ...clip, target: { kind: 'NODE', id: to } };
    }
    if (clip.pivot?.kind === 'NODE') {
      const to = mapId(clip.pivot.id);
      if (to === null) {
        const { pivot: _pivot, ...rest } = clip;
        clip = rest;
        report.referencesCleared++;
      } else if (to !== undefined) clip = { ...clip, pivot: { kind: 'NODE', id: to } };
    }
    if (clip.explode) {
      let ex = clip.explode;
      if (ex.pinned) {
        const pinned = ex.pinned.map((id) => (mapId(id) === undefined ? id : mapId(id))).filter((id): id is NodeId => !!id);
        if (pinned.length !== ex.pinned.length) report.referencesCleared += ex.pinned.length - pinned.length;
        ex = { ...ex, pinned };
      }
      if (ex.centre?.kind === 'PART') {
        const to = mapId(ex.centre.id);
        if (to === null) {
          ex = { ...ex, centre: { kind: 'MODEL' } };
          report.referencesCleared++;
        } else if (to !== undefined) ex = { ...ex, centre: { kind: 'PART', id: to } };
      }
      clip = { ...clip, explode: ex };
    }
    clips.push(clip);
  }

  const cameras = { ...state.camera.cameras };
  for (const [cid, cam] of Object.entries(cameras)) {
    let next = cam;
    if (cam.focusObject) {
      const to = mapId(cam.focusObject);
      if (to === null) {
        next = { ...next, focusObject: null, focusMode: 'DISTANCE' };
        report.referencesCleared++;
      } else if (to !== undefined) next = { ...next, focusObject: to };
    }
    if (cam.focusPoint) {
      const to = mapId(cam.focusPoint.node);
      if (to === null) {
        next = { ...next, focusPoint: null, ...(cam.focusMode === 'POINT' ? { focusMode: 'DISTANCE' as const } : {}) };
        report.referencesCleared++;
      } else if (to !== undefined) next = { ...next, focusPoint: { ...cam.focusPoint, node: to } };
    }
    if (next !== cam) cameras[cid] = next;
  }

  const saved = state.studio.saved.map((s) => {
    const remap = <T,>(rec: Record<NodeId, T>): Record<NodeId, T> => {
      const out: Record<NodeId, T> = {};
      for (const [id, v] of Object.entries(rec)) {
        const to = mapId(id);
        if (to === undefined) out[id] = v;
        else if (to === null) report.referencesCleared++;
        else out[to] = v;
      }
      return out;
    };
    return { ...s, assignments: remap(s.assignments), visibility: remap(s.visibility) };
  });

  const selectionIds = state.selection.ids.map((id) => (mapId(id) === undefined ? id : mapId(id))).filter((id): id is NodeId => !!id);

  // Materials only the old model or the file used and nothing wears any longer go; the rest of the project's stay as they are.
  const candidates = new Set<MaterialId>(matMap.values());
  for (const id of oldIds) for (const m of partMaterials(state.scene.nodes[id])) candidates.add(m);
  const wornNow = new Set<MaterialId>();
  for (const n of Object.values(nodes)) for (const m of partMaterials(n)) wornNow.add(m);
  const variantState = { variants: { ...state.variants, list: variants } };
  const named = variantMaterials(variantState);
  for (const m of candidates) if (!wornNow.has(m) && !named.has(m) && materials[m]) delete materials[m];

  const next: ProjectState = {
    ...added,
    scene: { ...added.scene, nodes, roots },
    materials,
    variants: variantState.variants,
    animation: { ...state.animation, clips },
    camera: { ...state.camera, cameras },
    studio: { ...state.studio, saved },
    selection: { level: state.selection.level, ids: selectionIds },
  };
  return { state: next, report };
}

/** The reducer of `scene/replaceModel`. */
export function reduceReimport(state: ProjectState, action: ReimportAction): ProjectState {
  if (action.type === 'scene/setLink') {
    const n = state.scene.nodes[action.model];
    if (!n || n.kind !== 'MODEL' || !n.source) return state;
    const { link: _old, ...rest } = n.source;
    return { ...state, scene: { ...state.scene, nodes: { ...state.scene.nodes, [n.id]: { ...n, source: action.link ? { ...rest, link: action.link } : rest } } } };
  }
  return action.type === 'scene/replaceModel' ? replaceModel(state, action.model, action.payload, action.choices).state : state;
}
