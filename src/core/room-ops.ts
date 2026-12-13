// The room in the scene (phase K2): adding it, editing its measures and its openings live (the surfaces are made again
// and keep their materials and their visibility), a material for each surface, hiding the wall on the camera's side,
// the exterior view's image and Convert to meshes. Pure functions over ProjectState; the geometry is core/room.ts.
// Every operation is an action of the store (prefix `room/`), so it is undoable and a drag of a field is one entry.
//
// A room is a GROUP (`SceneNode.room`) with one PART per surface (`SceneNode.roomPart`), in the room's own space and
// centred on its bounds: the group's origin is the centre of the room. Making the room taller keeps the floor where it
// was. The meshes are not saved in a project: they are made again from the spec (io/project.ts), under the id they had.

import { WINDOW_GLASS_PRESET, ROOM_SURFACE_MATERIAL } from '../data/room';
import type { ActionBase, ProjectState } from './store';
import { activeCamera, cameraPosition, frameActive } from './camera';
import type { ImageRef } from './images';
import { nextId } from './ids';
import { reducePrimitive } from './primitive-ops';
import { instanceFromPreset, type MaterialId } from './materials';
import { boxCenter, boxSize, isEmptyBox, mat4Invert, round, transformDirection, transformPoint, type Vec3 } from './math';
import { getMesh, meshRef, registerMesh, type MeshId, type MeshRef, type TriangleRange } from './meshes';
import {
  cameraSideWall,
  defaultOpening,
  defaultRoom,
  fitOpening,
  generateRoom,
  nextOpeningId,
  normalizeRoom,
  openingsOverlap,
  piecesOfSurface,
  roomMeshId,
  sameRoom,
  wallLength,
  wallPiece,
  ROOM_PIECES,
  WALL_KEYS,
  type OpeningKind,
  type RoomOpening,
  type RoomPiece,
  type RoomSpec,
  type RoomSurface,
  type RoomView,
  type WallKey,
} from './room';
import { cleanSelection, hasProduct, localMatrix, measuredSizeMm, productBounds, reduceScene, subtree, worldMatrix, type NodeId, type SceneNode } from './scene';
import { newSlot, reduceTextures } from './textures';
import { nextName } from './transform';

/** The names a room's nodes and its window glass take (the interface's, in its language). */
export interface RoomNames {
  room: string;
  pieces: Record<RoomPiece, string>;
  glass: string;
}

export const ROOM_NAMES_EN: RoomNames = {
  room: 'Room',
  pieces: {
    FLOOR: 'Floor',
    CEILING: 'Ceiling',
    WALL_FRONT: 'Front wall',
    WALL_BACK: 'Back wall',
    WALL_LEFT: 'Left wall',
    WALL_RIGHT: 'Right wall',
    SKIRTING: 'Skirting',
    GLASS: 'Window glass',
    VIEW: 'Exterior view',
    SWEEP: 'Cyclorama',
  },
  glass: 'Window glass',
};

export type RoomAction =
  /** A new room at the root, centred at `position` (the middle of the room, mm). */
  | ({ type: 'room/add'; spec: RoomSpec; position: Vec3; names?: RoomNames } & ActionBase)
  /** New measures, style, skirting or exterior view for a room (never its openings: they have their own actions). */
  | ({ type: 'room/set'; id: NodeId; patch: Partial<Omit<RoomSpec, 'openings' | 'view'>> & { view?: Partial<RoomView> }; names?: RoomNames } & ActionBase)
  | ({ type: 'room/addOpening'; id: NodeId; kind: OpeningKind; wall?: WallKey; names?: RoomNames } & ActionBase)
  | ({ type: 'room/setOpening'; id: NodeId; opening: string; patch: Partial<Omit<RoomOpening, 'id'>>; names?: RoomNames } & ActionBase)
  | ({ type: 'room/removeOpening'; id: NodeId; opening: string; names?: RoomNames } & ActionBase)
  /** A catalogue material for a surface (the four walls together are WALLS). */
  | ({ type: 'room/setSurface'; id: NodeId; surface: RoomSurface; preset: string; names?: RoomNames } & ActionBase)
  /** Hides the wall `wall` to the camera (every other wall is shown again); null shows them all. */
  | ({ type: 'room/hideWall'; id: NodeId; wall: WallKey | null } & ActionBase)
  /** The image of the exterior view (null: none), as the emission of the view's material. */
  | ({ type: 'room/setViewImage'; id: NodeId; image: ImageRef | null; names?: RoomNames } & ActionBase)
  /** Convert to meshes: the room keeps its geometry and stops being parametric. */
  | ({ type: 'room/convert'; ids: NodeId[] } & ActionBase)
  /** The example: the default room with a sofa and a floor lamp in it, one undo step. */
  | ({ type: 'room/addExample'; names?: RoomNames; sofa: string; lamp: string } & ActionBase);

const r6 = (v: number): number => round(v, 6);

// ---------------------------------------------------------------------------
// Meshes
// ---------------------------------------------------------------------------

export interface RoomMeshes {
  ref: MeshRef;
  faceRanges: TriangleRange[];
}

/** Logical faces of the room meshes made here, by id. */
const madeFaces = new Map<MeshId, TriangleRange[]>();

/** The mesh of every piece of a spec, registered under `roomMeshId(owner, piece, spec)` (made once: the id names the content). */
export function ensureRoomMeshes(owner: string, spec: RoomSpec): Map<RoomPiece, RoomMeshes> {
  const clean = normalizeRoom(spec);
  const out = new Map<RoomPiece, RoomMeshes>();
  let made: ReturnType<typeof generateRoom> | null = null;
  for (const piece of ROOM_PIECES) {
    const probe = roomMeshId(owner, piece, clean);
    const hit = getMesh(probe);
    const faces = madeFaces.get(probe);
    if (hit && faces) {
      out.set(piece, { ref: meshRef(probe, hit), faceRanges: faces.map((r) => ({ ...r })) });
      continue;
    }
    made ??= generateRoom(clean);
    const g = made.get(piece);
    if (!g) continue;
    madeFaces.set(probe, g.faceRanges);
    out.set(piece, { ref: registerMesh(probe, g.data), faceRanges: g.faceRanges.map((r) => ({ ...r })) });
  }
  return out;
}

/** The nodes of a state that hold a room's surfaces, by piece (the first one of each). */
export function roomParts(state: ProjectState, id: NodeId): Map<RoomPiece, NodeId> {
  const out = new Map<RoomPiece, NodeId>();
  for (const c of state.scene.nodes[id]?.children ?? []) {
    const p = state.scene.nodes[c]?.roomPart;
    if (p && !out.has(p)) out.set(p, c);
  }
  return out;
}

/** The room a node belongs to: itself when it is one, else the nearest ancestor that is. */
export function roomOf(state: ProjectState, id: NodeId | undefined): NodeId | null {
  for (let cur = id ? state.scene.nodes[id] : undefined; cur; cur = cur.parent ? state.scene.nodes[cur.parent] : undefined) if (cur.room) return cur.id;
  return null;
}

// ---------------------------------------------------------------------------
// Materials
// ---------------------------------------------------------------------------

/** The scene's unedited instance of a catalogue material, or a new one. */
function catalogueMaterial(state: ProjectState, preset: string): { state: ProjectState; id: MaterialId | null } {
  const existing = Object.values(state.materials).find((m) => m.preset === preset && !m.edited && m.role !== 'DEFAULT' && !m.library);
  if (existing) return { state, id: existing.id };
  const id = nextId('m', Object.keys(state.materials));
  const inst = instanceFromPreset(id, preset, state.scene.partSizeMm);
  if (!inst) return { state, id: null };
  return { state: { ...state, materials: { ...state.materials, [id]: inst } }, id };
}

/** Clear glass that is a thin wall: it lets light straight through and does not refract (INTERIORS.md §3.3). */
function windowGlass(state: ProjectState, name: string): { state: ProjectState; id: MaterialId | null } {
  const existing = Object.values(state.materials).find((m) => m.origin === WINDOW_GLASS_PRESET && m.name === name && m.params.walls === 'THIN');
  if (existing) return { state, id: existing.id };
  const id = nextId('m', Object.keys(state.materials));
  const inst = instanceFromPreset(id, WINDOW_GLASS_PRESET, state.scene.partSizeMm);
  if (!inst) return { state, id: null };
  const glass = { ...inst, name, preset: null, edited: true, params: { ...inst.params, walls: 'THIN' } };
  return { state: { ...state, materials: { ...state.materials, [id]: glass } }, id };
}

function surfaceMaterial(state: ProjectState, piece: RoomPiece, names: RoomNames): { state: ProjectState; id: MaterialId | null } {
  return piece === 'GLASS' ? windowGlass(state, names.glass) : catalogueMaterial(state, ROOM_SURFACE_MATERIAL[piece]);
}

// ---------------------------------------------------------------------------
// Building the surfaces
// ---------------------------------------------------------------------------

const IDENTITY = { position: [0, 0, 0] as Vec3, rotation: [0, 0, 0] as Vec3, scale: [1, 1, 1] as Vec3 };

/** The parts of the group made again from a spec: those that stay keep their material and visibility, new ones start neutral. */
function build(state: ProjectState, id: NodeId, spec: RoomSpec, names: RoomNames): ProjectState {
  const group = state.scene.nodes[id];
  const meshes = ensureRoomMeshes(id, spec);
  const have = roomParts(state, id);
  let next = state;
  const nodes = { ...next.scene.nodes };
  const children: NodeId[] = [];
  const taken = Object.values(nodes).map((n) => n.name);
  for (const piece of ROOM_PIECES) {
    const m = meshes.get(piece);
    const existing = have.get(piece);
    if (!m) {
      // A surface the room no longer has (the glass of the last window): it goes, and so does whatever hangs from it.
      if (existing) for (const d of subtree({ ...next, scene: { ...next.scene, nodes } }, existing)) delete nodes[d];
      continue;
    }
    if (existing) {
      const n = nodes[existing];
      const same = n.mesh?.triangles === m.ref.triangles;
      const rest: SceneNode = { ...n, mesh: m.ref, faceRanges: m.faceRanges, smooth: false };
      if (!same) delete rest.faceMaterials;
      nodes[existing] = rest;
      children.push(existing);
      continue;
    }
    const mat = surfaceMaterial(next, piece, names);
    next = mat.state;
    const nid = nextId('n', Object.keys(nodes));
    const name = taken.includes(names.pieces[piece]) ? nextName(names.pieces[piece], taken) : names.pieces[piece];
    taken.push(name);
    nodes[nid] = {
      id: nid,
      name,
      kind: 'PART',
      parent: id,
      children: [],
      transform: { position: [...IDENTITY.position], rotation: [...IDENTITY.rotation], scale: [...IDENTITY.scale] },
      initial: { position: [...IDENTITY.position], rotation: [...IDENTITY.rotation], scale: [...IDENTITY.scale] },
      visible: true,
      locked: false,
      mesh: m.ref,
      material: mat.id,
      faceRanges: m.faceRanges,
      smooth: false,
      roomPart: piece,
    };
    children.push(nid);
  }
  // The group's children that are not surfaces (a lamp the person put in the room) stay, after the surfaces.
  const others = group.children.filter((c) => nodes[c] && !nodes[c].roomPart);
  nodes[id] = { ...nodes[id], room: spec, children: [...children, ...others] };
  next = { ...next, scene: { ...next.scene, nodes } };
  return cleanSelection(next);
}

function addRoom(state: ProjectState, action: Extract<RoomAction, { type: 'room/add' }>): ProjectState {
  const names = action.names ?? ROOM_NAMES_EN;
  const spec = normalizeRoom(action.spec);
  const wasEmpty = Object.keys(state.scene.nodes).length === 0 || !state.scene.roots.some((r) => state.scene.nodes[r]?.kind !== 'LIGHT');
  const id = nextId('n', Object.keys(state.scene.nodes));
  const taken = Object.values(state.scene.nodes).map((n) => n.name);
  const name = taken.includes(names.room) ? nextName(names.room, taken) : names.room;
  const position = action.position.map(r6) as Vec3;
  const node: SceneNode = {
    id,
    name,
    kind: 'GROUP',
    parent: null,
    children: [],
    transform: { position, rotation: [0, 0, 0], scale: [1, 1, 1] },
    initial: { position: [...position], rotation: [0, 0, 0], scale: [1, 1, 1] },
    visible: true,
    locked: false,
    room: spec,
  };
  let next: ProjectState = { ...state, scene: { ...state.scene, nodes: { ...state.scene.nodes, [id]: node }, roots: [...state.scene.roots, id] } };
  next = build(next, id, spec, names);
  next = { ...next, selection: { level: 'GROUP', ids: [id] } };
  if (wasEmpty) {
    const size = measuredSizeMm(next);
    if (size > 0) next = { ...next, scene: { ...next.scene, partSizeMm: Math.round(size * 100) / 100 } };
    next = frameActive(next);
  }
  return cleanSelection(next);
}

/** Puts a new spec on a room: its surfaces are made again, and the floor stays where it was when the height changes. */
function respec(state: ProjectState, id: NodeId, spec: RoomSpec, names: RoomNames): ProjectState {
  const node = state.scene.nodes[id];
  if (!node?.room) return state;
  if (sameRoom(spec, node.room)) return state;
  let next = build(state, id, spec, names);
  const dz = (spec.height - node.room.height) / 2;
  if (dz !== 0) {
    const move = transformDirection(localMatrix(node), [0, 0, dz]);
    const n = next.scene.nodes[id];
    const position: Vec3 = [r6(n.transform.position[0] + move[0]), r6(n.transform.position[1] + move[1]), r6(n.transform.position[2] + move[2])];
    next = { ...next, scene: { ...next.scene, nodes: { ...next.scene.nodes, [id]: { ...n, transform: { ...n.transform, position } } } } };
  }
  return next;
}

function setRoom(state: ProjectState, action: Extract<RoomAction, { type: 'room/set' }>): ProjectState {
  const node = state.scene.nodes[action.id];
  if (!node?.room) return state;
  const { view, ...rest } = action.patch;
  const spec = normalizeRoom({ ...node.room, ...rest, view: { ...node.room.view, ...view } });
  return respec(state, action.id, spec, action.names ?? ROOM_NAMES_EN);
}

/** The first place along a wall where an opening of this size fits, nearest the middle; null when none does. */
function freeSpot(spec: RoomSpec, o: RoomOpening): number | null {
  const L = wallLength(spec, o.wall);
  const room = L / 2 - 20 - o.width / 2;
  if (room < 0) return null;
  const step = 100;
  for (let k = 0; k * step <= room + 1e-6; k++) {
    for (const at of k === 0 ? [0] : [k * step, -k * step]) {
      if (Math.abs(at) > room) continue;
      const probe = { ...o, at };
      if (!spec.openings.some((x) => openingsOverlap(spec, x, probe))) return at;
    }
  }
  return null;
}

function addOpening(state: ProjectState, action: Extract<RoomAction, { type: 'room/addOpening' }>): ProjectState {
  const node = state.scene.nodes[action.id];
  if (!node?.room || node.room.style === 'CYCLORAMA') return state;
  const spec = node.room;
  const walls = action.wall ? [action.wall] : (['BACK', 'FRONT', 'LEFT', 'RIGHT'] as const);
  const base = defaultOpening(action.kind);
  for (const wall of walls) {
    const probe = fitOpening(spec, { id: nextOpeningId(spec), kind: action.kind, wall, at: 0, ...base, portal: action.kind === 'WINDOW' });
    const at = freeSpot(spec, probe);
    if (at === null) continue;
    return respec(state, action.id, { ...spec, openings: [...spec.openings, { ...probe, at }] }, action.names ?? ROOM_NAMES_EN);
  }
  return state;
}

function setOpening(state: ProjectState, action: Extract<RoomAction, { type: 'room/setOpening' }>): ProjectState {
  const node = state.scene.nodes[action.id];
  const spec = node?.room;
  const old = spec?.openings.find((o) => o.id === action.opening);
  if (!spec || !old) return state;
  const clean: Partial<RoomOpening> = {};
  for (const [k, v] of Object.entries(action.patch)) if (v !== undefined) (clean as Record<string, unknown>)[k] = v;
  const fitted = fitOpening(spec, { ...old, ...clean, id: old.id });
  // A move onto another opening is refused: the opening stays where it was.
  if (spec.openings.some((x) => x.id !== old.id && openingsOverlap(spec, x, fitted))) return state;
  const openings = spec.openings.map((o) => (o.id === old.id ? fitted : o));
  return respec(state, action.id, { ...spec, openings }, action.names ?? ROOM_NAMES_EN);
}

function removeOpening(state: ProjectState, action: Extract<RoomAction, { type: 'room/removeOpening' }>): ProjectState {
  const spec = state.scene.nodes[action.id]?.room;
  if (!spec || !spec.openings.some((o) => o.id === action.opening)) return state;
  return respec(state, action.id, { ...spec, openings: spec.openings.filter((o) => o.id !== action.opening) }, action.names ?? ROOM_NAMES_EN);
}

function setSurface(state: ProjectState, action: Extract<RoomAction, { type: 'room/setSurface' }>): ProjectState {
  const parts = roomParts(state, action.id);
  const mat = catalogueMaterial(state, action.preset);
  if (!mat.id) return state;
  const nodes = { ...mat.state.scene.nodes };
  let changed = mat.state !== state;
  for (const piece of piecesOfSurface(action.surface)) {
    const pid = parts.get(piece);
    const n = pid ? nodes[pid] : undefined;
    if (!pid || !n || (n.material === mat.id && !n.faceMaterials)) continue;
    const rest: SceneNode = { ...n, material: mat.id };
    delete rest.faceMaterials;
    nodes[pid] = rest;
    changed = true;
  }
  return changed ? { ...mat.state, scene: { ...mat.state.scene, nodes } } : state;
}

function hideWall(state: ProjectState, action: Extract<RoomAction, { type: 'room/hideWall' }>): ProjectState {
  const parts = roomParts(state, action.id);
  let next = state;
  for (const wall of WALL_KEYS) {
    const pid = parts.get(wallPiece(wall));
    if (!pid) continue;
    next = reduceScene(next, { type: 'scene/setCameraHidden', ids: [pid], hidden: action.wall === wall });
  }
  return next;
}

function setViewImage(state: ProjectState, action: Extract<RoomAction, { type: 'room/setViewImage' }>): ProjectState {
  const view = roomParts(state, action.id).get('VIEW');
  const mat = view ? state.scene.nodes[view]?.material : null;
  if (!mat) return state;
  return reduceTextures(state, { type: 'texture/setSlot', material: mat, slot: 'emission', value: action.image ? newSlot('emission', action.image) : null });
}

function convertRoom(state: ProjectState, ids: readonly NodeId[]): ProjectState {
  const nodes = { ...state.scene.nodes };
  let changed = false;
  for (const id of ids) {
    if (!nodes[id]?.room) continue;
    for (const d of subtree(state, id)) {
      const n = nodes[d];
      if (!n || (!n.room && !n.roomPart)) continue;
      const rest = { ...n };
      delete rest.room;
      delete rest.roomPart;
      nodes[d] = rest;
      changed = true;
    }
  }
  return changed ? { ...state, scene: { ...state.scene, nodes } } : state;
}

/** The sofa and the lamp of the example room: primitives, in the room's own space with its floor at z = 0 (mm). */
const EXAMPLE_PIECES: readonly { part: 'sofa' | 'lamp'; kind: 'BOX' | 'CYLINDER' | 'SPHERE'; params: Record<string, number>; at: Vec3; material: string }[] = [
  { part: 'sofa', kind: 'BOX', params: { width: 2000, depth: 850, height: 380, bevel: 40, bevelSegments: 4 }, at: [-600, 1400, 190], material: 'VELVET' },
  { part: 'sofa', kind: 'BOX', params: { width: 2000, depth: 220, height: 460, bevel: 60, bevelSegments: 4 }, at: [-600, 1715, 610], material: 'VELVET' },
  { part: 'sofa', kind: 'BOX', params: { width: 200, depth: 850, height: 260, bevel: 40, bevelSegments: 4 }, at: [-1600, 1400, 510], material: 'VELVET' },
  { part: 'sofa', kind: 'BOX', params: { width: 200, depth: 850, height: 260, bevel: 40, bevelSegments: 4 }, at: [400, 1400, 510], material: 'VELVET' },
  { part: 'lamp', kind: 'CYLINDER', params: { radius: 160, height: 20, segments: 48 }, at: [1500, 1500, 10], material: 'BRASS' },
  { part: 'lamp', kind: 'CYLINDER', params: { radius: 15, height: 1500, segments: 24 }, at: [1500, 1500, 770], material: 'BRASS' },
  { part: 'lamp', kind: 'SPHERE', params: { radius: 190, segments: 48 }, at: [1500, 1500, 1690], material: 'LED_WARM' },
];

function addExample(state: ProjectState, action: Extract<RoomAction, { type: 'room/addExample' }>): ProjectState {
  const spec = defaultRoom();
  let next = addRoom(state, { type: 'room/add', spec, position: [0, 0, spec.height / 2], names: action.names });
  const room = next.selection.ids[0];
  const floorZ = next.scene.nodes[room].transform.position[2] - spec.height / 2;
  EXAMPLE_PIECES.forEach((p) => {
    const name = p.part === 'sofa' ? action.sofa : action.lamp;
    next = reducePrimitive(next, { type: 'scene/addPrimitive', kind: p.kind, params: p.params, position: [p.at[0], p.at[1], floorZ + p.at[2]], name, material: p.material });
  });
  return { ...next, selection: { level: 'GROUP', ids: [room] } };
}

/** Reducer of the room actions; other actions return the state unchanged. */
export function reduceRoom(state: ProjectState, action: RoomAction): ProjectState {
  switch (action.type) {
    case 'room/add':
      return addRoom(state, action);
    case 'room/set':
      return setRoom(state, action);
    case 'room/addOpening':
      return addOpening(state, action);
    case 'room/setOpening':
      return setOpening(state, action);
    case 'room/removeOpening':
      return removeOpening(state, action);
    case 'room/setSurface':
      return setSurface(state, action);
    case 'room/hideWall':
      return hideWall(state, action);
    case 'room/setViewImage':
      return setViewImage(state, action);
    case 'room/convert':
      return convertRoom(state, action.ids);
    case 'room/addExample':
      return addExample(state, action);
    default:
      return state;
  }
}

// ---------------------------------------------------------------------------
// Placing a new room, and the wall on the camera's side
// ---------------------------------------------------------------------------

/**
 * Where a new room goes and how big it is: the default room, centred on the scene's product and wide and tall enough to
 * hold it with a metre around it; without a product, standing on the origin.
 */
export function placeRoom(state: ProjectState): { spec: RoomSpec; position: Vec3 } {
  const spec = defaultRoom();
  if (!hasProduct(state, true)) return { spec, position: [0, 0, spec.height / 2] };
  const pb = productBounds(state, true);
  if (isEmptyBox(pb)) return { spec, position: [0, 0, spec.height / 2] };
  const size = boxSize(pb);
  const up = (v: number) => Math.ceil(v / 100) * 100;
  const fitted = normalizeRoom({ ...spec, width: Math.max(spec.width, up(size[0] + 2000)), depth: Math.max(spec.depth, up(size[1] + 2000)), height: Math.max(spec.height, up(size[2] + 400)) });
  const c = boxCenter(pb);
  return { spec: fitted, position: [r6(c[0]), r6(c[1]), r6(pb.min[2] + fitted.height / 2)] };
}

/** The wall of a room that stands between it and the active camera (null for a cyclorama or a camera in its middle). */
export function wallToHide(state: ProjectState, id: NodeId): WallKey | null {
  const spec = state.scene.nodes[id]?.room;
  const cam = activeCamera(state);
  if (!spec || !cam) return null;
  const inverse = mat4Invert(worldMatrix(state, id));
  return cameraSideWall(spec, transformPoint(inverse, cameraPosition(cam)));
}

/** The wall of a room that is hidden to the camera now, if any. */
export function hiddenWall(state: ProjectState, id: NodeId): WallKey | null {
  const parts = roomParts(state, id);
  for (const wall of WALL_KEYS) {
    const pid = parts.get(wallPiece(wall));
    if (pid && state.scene.nodes[pid]?.cameraHidden) return wall;
  }
  return null;
}
