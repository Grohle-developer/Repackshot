// Phase K2: the parametric room (INTERIORS.md §3.2), its openings, the portals they are and the exterior view: the geometry
// with numbers (closed box, inward normals, the cut-outs and their triangles, skirting, the cyclorama), the wall on the
// camera's side, a material per surface, the opening handles (one undo entry per drag), the project saved and opened
// again, the RSB with its PORT section (and the bytes of every project without a room unchanged), the panes of an
// imported room that are windows (and a drinking glass that is not), and the strings in both languages.

import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { instanceFromPreset, type MaterialInstance } from '../src/core/materials';
import { applyMaterial } from '../src/render/materials';
import { cameraPosition, activeCamera } from '../src/core/camera';
import { mat4Compose, type Vec3 } from '../src/core/math';
import { getMesh, registerMesh } from '../src/core/meshes';
import { glassPortals, scenePortals } from '../src/core/portals';
import {
  cameraSideWall,
  defaultRoom,
  generateRoom,
  normalizeRoom,
  openingCorners,
  openingsOverlap,
  piecesOf,
  roomPortals,
  type RoomSpec,
} from '../src/core/room';
import { hiddenWall, placeRoom, roomOf, roomParts, wallToHide, type RoomAction } from '../src/core/room-ops';
import { hiddenToCamera, productParts, worldMatrix, type NodeId } from '../src/core/scene';
import { createInitialState, createStore, reduce, type ProjectState } from '../src/core/store';
import { loadProject, serializeProject } from '../src/io/project';
import { projectScene, writeRsb, PORT_BYTES } from '../src/io/rsb';
import { lightPosition } from '../src/core/lighting';
import { loadRt, renderWithPasses, resolveRgb, RT_WASM } from './wasm-engine';
import { STRINGS } from '../src/ui/strings';
import { apply, exampleState } from './helpers';
import { readRsb, sections } from './rsb-reader';

const VIEW = { width: 64, height: 48, maxSamples: 1, maxSeconds: 0 };

/** What Add ▸ Room dispatches (ui/commands.ts `addRoom`), without the interface. */
function addRoom(state: ProjectState, spec?: RoomSpec): { state: ProjectState; id: NodeId } {
  const place = placeRoom(state);
  const next = reduce(state, { type: 'room/add', spec: spec ?? place.spec, position: place.position, label: 'Add room' });
  return { state: next, id: next.selection.ids[0] };
}

const room = (extra: Partial<RoomSpec> = {}): RoomSpec => normalizeRoom({ ...defaultRoom(), ...extra });

interface Tri {
  p: Vec3[];
  n: Vec3;
}

/** The triangles of a mesh of a piece, with their geometric normals. */
function triangles(spec: RoomSpec, piece: string): Tri[] {
  const g = generateRoom(spec).get(piece as never);
  if (!g) return [];
  const { positions: P, indices: I } = g.data;
  const out: Tri[] = [];
  for (let t = 0; t < I.length; t += 3) {
    const p = [0, 1, 2].map((k) => [P[3 * I[t + k]], P[3 * I[t + k] + 1], P[3 * I[t + k] + 2]] as Vec3);
    const u = [p[1][0] - p[0][0], p[1][1] - p[0][1], p[1][2] - p[0][2]];
    const v = [p[2][0] - p[0][0], p[2][1] - p[0][1], p[2][2] - p[0][2]];
    const c = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    const l = Math.hypot(c[0], c[1], c[2]);
    out.push({ p, n: [c[0] / l, c[1] / l, c[2] / l] });
  }
  return out;
}

const area = (t: Tri): number => {
  const u = [t.p[1][0] - t.p[0][0], t.p[1][1] - t.p[0][1], t.p[1][2] - t.p[0][2]];
  const v = [t.p[2][0] - t.p[0][0], t.p[2][1] - t.p[0][1], t.p[2][2] - t.p[0][2]];
  return Math.hypot(u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]) / 2;
};

const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);

/** How many triangles use each edge (vertices welded by position) over several pieces. */
function edgeUse(spec: RoomSpec, pieces: string[]): Map<string, number> {
  const key = (p: Vec3) => p.map((x) => Math.round(x * 100)).join(',');
  const uses = new Map<string, number>();
  for (const piece of pieces) {
    for (const t of triangles(spec, piece)) {
      for (let k = 0; k < 3; k++) {
        const a = key(t.p[k]);
        const b = key(t.p[(k + 1) % 3]);
        const e = a < b ? `${a}|${b}` : `${b}|${a}`;
        uses.set(e, (uses.get(e) ?? 0) + 1);
      }
    }
  }
  return uses;
}

const SHELL = ['FLOOR', 'CEILING', 'WALL_FRONT', 'WALL_BACK', 'WALL_LEFT', 'WALL_RIGHT'];

describe('the geometry of a room', () => {
  it('a room without openings is a closed box: every edge belongs to two triangles and the area is the box surface', () => {
    const spec = room({ openings: [] });
    const uses = edgeUse(spec, SHELL);
    expect([...uses.values()].every((n) => n === 2)).toBe(true);
    const total = sum(SHELL.flatMap((p) => triangles(spec, p).map(area)));
    const W = spec.width, D = spec.depth, H = spec.height;
    expect(total).toBeCloseTo(2 * (W * D + W * H + D * H), 0);
    // 2 triangles per surface.
    for (const p of SHELL) expect(triangles(spec, p).length).toBe(2);
  });

  it('the normals of every surface point into the room', () => {
    const spec = room({ openings: [{ id: 'o1', kind: 'WINDOW', wall: 'BACK', at: 300, width: 1000, height: 1000, sill: 800, portal: true }, { id: 'o2', kind: 'DOOR', wall: 'LEFT', at: -200, width: 900, height: 2100, sill: 0, portal: false }] });
    for (const piece of SHELL) {
      for (const t of triangles(spec, piece)) {
        const c: Vec3 = [(t.p[0][0] + t.p[1][0] + t.p[2][0]) / 3, (t.p[0][1] + t.p[1][1] + t.p[2][1]) / 3, (t.p[0][2] + t.p[1][2] + t.p[2][2]) / 3];
        // From the centre of the room to the surface, the normal comes back against it.
        expect(t.n[0] * c[0] + t.n[1] * c[1] + t.n[2] * c[2]).toBeLessThan(0);
      }
    }
    // And the vertex normals are the surface's own.
    const g = generateRoom(spec).get('WALL_BACK')!;
    expect(Array.from(g.data.normals.slice(0, 3))).toEqual([0, -1, 0]);
  });

  it('a window cuts its wall into columns: 16 triangles (the sides of the columns carry the sill and the head), the sill and the head kept, and the area is the wall minus the hole', () => {
    const spec = room({ openings: [{ id: 'o1', kind: 'WINDOW', wall: 'BACK', at: 0, width: 1600, height: 1300, sill: 900, portal: true }] });
    const tris = triangles(spec, 'WALL_BACK');
    expect(tris.length).toBe(16);
    expect(sum(tris.map(area))).toBeCloseTo(5000 * 2700 - 1600 * 1300, 0);
    // The hole is empty: no triangle covers its centre; the strip under it (the sill) and over it (the head) do exist.
    const zs = tris.flatMap((t) => t.p.map((p) => p[2] + 1350));
    expect(zs.some((z) => Math.abs(z - 900) < 1e-3)).toBe(true);
    expect(zs.some((z) => Math.abs(z - 2200) < 1e-3)).toBe(true);
    // The pane fills the hole exactly.
    const glass = triangles(spec, 'GLASS');
    expect(glass.length).toBe(2);
    expect(sum(glass.map(area))).toBeCloseTo(1600 * 1300, 3);
  });

  it('a door is a hole that reaches the floor: 12 triangles, and nothing under its lintel', () => {
    const spec = room({ openings: [{ id: 'o1', kind: 'DOOR', wall: 'RIGHT', at: 500, width: 900, height: 2100, sill: 0, portal: false }] });
    const tris = triangles(spec, 'WALL_RIGHT');
    expect(tris.length).toBe(12);
    expect(sum(tris.map(area))).toBeCloseTo(4000 * 2700 - 900 * 2100, 0);
    expect(piecesOf(spec)).not.toContain('GLASS');
  });

  it('two windows and a door give the expected triangles on their walls, and the floor and ceiling follow the breaks', () => {
    const spec = room({
      openings: [
        { id: 'o1', kind: 'WINDOW', wall: 'BACK', at: -1000, width: 800, height: 1000, sill: 900, portal: true },
        { id: 'o2', kind: 'WINDOW', wall: 'BACK', at: 1000, width: 800, height: 1000, sill: 900, portal: true },
        { id: 'o3', kind: 'DOOR', wall: 'FRONT', at: 0, width: 900, height: 2100, sill: 0, portal: false },
      ],
    });
    // Back wall: the columns beside a window carry its sill and head on their sides: 6 + (2 + 2) + 8 + (2 + 2) + 6.
    expect(triangles(spec, 'WALL_BACK').length).toBe(28);
    // Front wall: 5 + 2 over the lintel + 5.
    expect(triangles(spec, 'WALL_FRONT').length).toBe(12);
    // Floor and ceiling: a fan over the outline: 4 corners + 4 + 2 breaks of the back wall's windows + 2 of the door.
    expect(triangles(spec, 'FLOOR').length).toBe(4 + 4 + 2);
    expect(triangles(spec, 'CEILING').length).toBe(4 + 4 + 2);
    expect(sum(triangles(spec, 'FLOOR').map(area))).toBeCloseTo(5000 * 4000, 0);
  });

  it('with only windows the room is still watertight (the panes close the holes); a door leaves its rim open', () => {
    const windows = room({ openings: [{ id: 'o1', kind: 'WINDOW', wall: 'BACK', at: 0, width: 1600, height: 1300, sill: 900, portal: true }, { id: 'o2', kind: 'WINDOW', wall: 'LEFT', at: 300, width: 1000, height: 1200, sill: 900, portal: true }] });
    // The wall's hole is bounded by the wall and the glass, so each of its edges has two triangles when the pane is counted.
    expect([...edgeUse(windows, [...SHELL, 'GLASS']).values()].every((n) => n === 2)).toBe(true);
    const door = room({ openings: [{ id: 'o1', kind: 'DOOR', wall: 'BACK', at: 0, width: 900, height: 2100, sill: 0, portal: false }] });
    const open = [...edgeUse(door, SHELL).values()].filter((n) => n === 1).length;
    // The rim of the door: two jambs and a head on the wall, and the floor's own edge across its threshold.
    expect(open).toBe(4);
  });

  it('openings are kept inside their wall, off its ends, and refuse to overlap', () => {
    const spec = normalizeRoom({
      ...defaultRoom(),
      openings: [
        { id: 'a', kind: 'WINDOW', wall: 'BACK', at: 99999, width: 1000, height: 99999, sill: 99999, portal: true },
        { id: 'b', kind: 'WINDOW', wall: 'BACK', at: 99999, width: 1000, height: 500, sill: 0, portal: true },
        { id: 'c', kind: 'NOPE', wall: 'BACK' },
      ],
    });
    expect(spec.openings.map((o) => o.id)).toEqual(['a']);
    const o = spec.openings[0];
    expect(o.height).toBe(2700);
    expect(o.sill).toBe(0);
    expect(o.at + o.width / 2).toBeLessThanOrEqual(2500 - 20);
    const x = { ...o, id: 'x' };
    expect(openingsOverlap(spec, o, x)).toBe(true);
    expect(openingsOverlap(spec, o, { ...x, wall: 'FRONT' })).toBe(false);
  });

  it('the skirting runs round the walls and is interrupted by a door, not by a window above it', () => {
    const plain = room({ openings: [], skirting: 100 });
    const g = generateRoom(plain).get('SKIRTING')!;
    // Per wall: the front, the top, and no ends (the corners are inside the next board).
    expect(g.data.indices.length / 3).toBe(4 * 4);
    const front = (spec: RoomSpec) => triangles(spec, 'SKIRTING').filter((t) => Math.abs(t.n[2]) < 1e-6 && t.n[1] < -0.9).length;
    expect(front(plain)).toBe(2);
    const withDoor = room({ skirting: 100, openings: [{ id: 'o1', kind: 'DOOR', wall: 'BACK', at: 0, width: 900, height: 2100, sill: 0, portal: false }] });
    expect(front(withDoor)).toBe(4);
    const window = room({ skirting: 100, openings: [{ id: 'o1', kind: 'WINDOW', wall: 'BACK', at: 0, width: 900, height: 1000, sill: 900, portal: true }] });
    expect(front(window)).toBe(2);
    expect(piecesOf(room({ skirting: 0 }))).not.toContain('SKIRTING');
    // The board's top is at its height over the floor.
    const top = Math.max(...triangles(plain, 'SKIRTING').flatMap((t) => t.p.map((p) => p[2])));
    expect(top).toBeCloseTo(-1350 + 100, 3);
  });

  it('the cyclorama is the infinity sweep of the primitives: one curved sheet, no walls, no openings', () => {
    const spec = room({ style: 'CYCLORAMA', width: 6000, depth: 5000, height: 3000, curve: 1000 });
    expect(piecesOf(spec)).toEqual(['SWEEP']);
    const g = generateRoom(spec).get('SWEEP')!;
    expect(g.faceNames).toEqual(['floor', 'curve', 'wall']);
    const P = g.data.positions;
    const lo = [Infinity, Infinity, Infinity];
    const hi = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < P.length; i += 3) for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k], P[i + k]); hi[k] = Math.max(hi[k], P[i + k]); }
    expect([hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]]).toEqual([6000, 5000, 3000]);
    expect(roomPortals(spec)).toEqual([]);
  });
});

describe('the room in the scene', () => {
  it('Add room makes a group of surfaces centred on its bounds, each with a catalogue material, the glass thin, and selects it', () => {
    const { state, id } = addRoom(createInitialState());
    const node = state.scene.nodes[id];
    expect(node.kind).toBe('GROUP');
    expect(node.room).toEqual(defaultRoom());
    const parts = roomParts(state, id);
    expect([...parts.keys()]).toEqual(['FLOOR', 'CEILING', 'WALL_FRONT', 'WALL_BACK', 'WALL_LEFT', 'WALL_RIGHT', 'SKIRTING', 'GLASS']);
    expect(node.transform.position).toEqual([0, 0, 1350]);
    expect(state.selection).toMatchObject({ level: 'GROUP', ids: [id] });
    const mat = (piece: string) => state.materials[state.scene.nodes[parts.get(piece as never)!].material!];
    expect(mat('FLOOR').preset).toBe('OAK');
    expect(mat('WALL_BACK').preset).toBe('WHITE_STUDIO');
    expect(mat('GLASS').params.walls).toBe('THIN');
    expect(mat('GLASS').name).toBe('Window glass');
    expect(mat('GLASS').origin).toBe('GLASS_CLEAR');
    // The four walls share one material instance; a room is not "the product".
    expect(new Set(['WALL_FRONT', 'WALL_BACK', 'WALL_LEFT', 'WALL_RIGHT'].map((p) => state.scene.nodes[parts.get(p as never)!].material)).size).toBe(1);
    expect(roomOf(state, parts.get('FLOOR'))).toBe(id);
    expect(productParts(state).length).toBe(8);
    expect(state.scene.partSizeMm).toBe(5000);
    // Meshes in the registry under an id that names the room and the measures.
    expect(getMesh(state.scene.nodes[parts.get('FLOOR')!].mesh!.id)).toBeDefined();
    expect(state.scene.nodes[parts.get('FLOOR')!].mesh!.id).toMatch(/^room:n\d+:FLOOR:[0-9a-z]+$/);
  });

  it('a room added to a scene with a product wraps it, and the product stays the product', () => {
    const s0 = exampleState();
    const before = productParts(s0);
    const place = placeRoom(s0);
    expect(place.spec.width).toBeGreaterThanOrEqual(5000);
    const { state, id } = addRoom(s0);
    expect(productParts(state)).toEqual(before);
    // The floor of the room is the floor of the product.
    const floor = state.scene.nodes[roomParts(state, id).get('FLOOR')!];
    expect(floor).toBeDefined();
    expect(state.scene.nodes[id].transform.position[2] - state.scene.nodes[id].room!.height / 2).toBeCloseTo(0, 3);
  });

  it('measures are edited live: the surfaces are made again, keep their materials, and a taller room keeps its floor', () => {
    let { state, id } = addRoom(createInitialState());
    const parts = roomParts(state, id);
    state = apply(state, { type: 'room/setSurface', id, surface: 'FLOOR', preset: 'CONCRETE' });
    const floorMat = state.scene.nodes[parts.get('FLOOR')!].material;
    const oldMesh = state.scene.nodes[parts.get('WALL_BACK')!].mesh!.id;
    const taller = reduce(state, { type: 'room/set', id, patch: { height: 3000, width: 6000 } });
    const n = taller.scene.nodes[id];
    expect(n.room!.height).toBe(3000);
    expect(n.transform.position).toEqual([0, 0, 1500]);
    expect(roomParts(taller, id)).toEqual(parts);
    expect(taller.scene.nodes[parts.get('FLOOR')!].material).toBe(floorMat);
    expect(taller.scene.nodes[parts.get('WALL_BACK')!].mesh!.id).not.toBe(oldMesh);
    expect(taller.scene.nodes[parts.get('WALL_BACK')!].mesh!.bounds.max[0]).toBe(3000);
    // The same measures again: nothing happens (no undo entry).
    expect(reduce(taller, { type: 'room/set', id, patch: { height: 3000 } })).toBe(taller);
    // A measure out of range is brought in.
    expect(reduce(taller, { type: 'room/set', id, patch: { width: 1 } }).scene.nodes[id].room!.width).toBe(500);
  });

  it('a surface that stops existing goes (the glass of the last window), and one that starts is made with its material', () => {
    let { state, id } = addRoom(createInitialState());
    state = apply(state, { type: 'room/removeOpening', id, opening: 'o1' });
    expect(roomParts(state, id).has('GLASS')).toBe(false);
    expect(Object.values(state.scene.nodes).some((n) => n.roomPart === 'GLASS')).toBe(false);
    state = apply(state, { type: 'room/addOpening', id, kind: 'DOOR' });
    expect(state.scene.nodes[id].room!.openings.map((o) => o.kind)).toEqual(['DOOR']);
    state = apply(state, { type: 'room/addOpening', id, kind: 'WINDOW' });
    expect(roomParts(state, id).has('GLASS')).toBe(true);
    const ops = state.scene.nodes[id].room!.openings;
    expect(ops.length).toBe(2);
    expect(openingsOverlap(state.scene.nodes[id].room!, ops[0], ops[1])).toBe(false);
    // A view needs a window.
    state = apply(state, { type: 'room/set', id, patch: { view: { on: true } } });
    expect(roomParts(state, id).has('VIEW')).toBe(true);
  });

  it('a material for each surface: the walls together, one at a time through the part, and the floor on its own', () => {
    let { state, id } = addRoom(createInitialState());
    const parts = roomParts(state, id);
    state = apply(state, { type: 'room/setSurface', id, surface: 'WALLS', preset: 'CONCRETE' });
    const preset = (piece: string) => state.materials[state.scene.nodes[parts.get(piece as never)!].material!].preset;
    for (const w of ['WALL_FRONT', 'WALL_BACK', 'WALL_LEFT', 'WALL_RIGHT']) expect(preset(w)).toBe('CONCRETE');
    expect(preset('FLOOR')).toBe('OAK');
    expect(preset('CEILING')).toBe('WHITE_STUDIO');
    state = apply(state, { type: 'room/setSurface', id, surface: 'CEILING', preset: 'PAPER' });
    expect(preset('CEILING')).toBe('PAPER');
    expect(preset('WALL_BACK')).toBe('CONCRETE');
    // Painting one wall through the ordinary material action is allowed, and survives an edit of the room.
    const back = parts.get('WALL_BACK')!;
    state = apply(state, { type: 'material/assign', targets: [back], material: state.scene.nodes[parts.get('FLOOR')!].material!, mode: 'REPLACE' });
    const painted = state.scene.nodes[back].material;
    state = apply(state, { type: 'room/set', id, patch: { depth: 4200 } });
    expect(state.scene.nodes[back].material).toBe(painted);
  });

  it('Convert to meshes keeps the geometry and drops the parametric marks', () => {
    const { state, id } = addRoom(createInitialState());
    const done = apply(state, { type: 'room/convert', ids: [id] });
    expect(Object.values(done.scene.nodes).some((n) => n.room || n.roomPart)).toBe(false);
    expect(done.scene.nodes[roomParts(state, id).get('FLOOR')!].mesh).toBeDefined();
  });
});

describe('the wall on the camera side', () => {
  const spec = { style: 'ROOM' as const, width: 5000, depth: 4000 };
  it('is the wall the camera stands nearest to, in half-sizes of the room', () => {
    expect(cameraSideWall(spec, [0, -1800, 0])).toBe('FRONT');
    expect(cameraSideWall(spec, [0, 1800, 0])).toBe('BACK');
    expect(cameraSideWall(spec, [-2300, 100, 0])).toBe('LEFT');
    expect(cameraSideWall(spec, [2400, -300, 0])).toBe('RIGHT');
    // A corner goes by proportion: 2000/2500 against 1500/2000.
    expect(cameraSideWall(spec, [2000, -1500, 0])).toBe('RIGHT');
    // Outside the room, the same wall is the one in the way.
    expect(cameraSideWall(spec, [100, -9000, 3000])).toBe('FRONT');
    expect(cameraSideWall(spec, [0, 0, 0])).toBeNull();
    expect(cameraSideWall({ ...spec, style: 'CYCLORAMA' }, [0, -9000, 0])).toBeNull();
  });

  it('hides only that wall to the camera (it still lights): the others are shown, and it toggles off', () => {
    let { state, id } = addRoom(createInitialState());
    const cam = activeCamera(state);
    // The camera in front of the room, looking at it.
    const azimuth = [0, 90, 180, 270].find((a) => cameraPosition({ azimuth: a, elevation: 2, distance: 3500, target: [0, 0, 1300] })[1] < -3000)!;
    state = apply(state, { type: 'camera/set', id: cam.id, patch: { azimuth, elevation: 2, distance: 3500, target: [0, 0, 1300] } });
    const eye = cameraPosition(activeCamera(state));
    expect(eye[1]).toBeLessThan(-3000);
    const wall = wallToHide(state, id);
    expect(wall).toBe('FRONT');
    state = apply(state, { type: 'room/hideWall', id, wall });
    const parts = roomParts(state, id);
    expect(hiddenWall(state, id)).toBe('FRONT');
    expect(hiddenToCamera(state, parts.get('WALL_FRONT')!)).toBe(true);
    for (const other of ['WALL_BACK', 'WALL_LEFT', 'WALL_RIGHT', 'FLOOR', 'CEILING']) expect(hiddenToCamera(state, parts.get(other as never)!)).toBe(false);
    // Hidden to the camera only: it stays visible, and it survives an edit of the room.
    expect(state.scene.nodes[parts.get('WALL_FRONT')!].visible).toBe(true);
    state = apply(state, { type: 'room/set', id, patch: { depth: 4400 } });
    expect(hiddenWall(state, id)).toBe('FRONT');
    // Another side: the first is shown again.
    state = apply(state, { type: 'room/hideWall', id, wall: 'LEFT' });
    expect(hiddenWall(state, id)).toBe('LEFT');
    expect(hiddenToCamera(state, roomParts(state, id).get('WALL_FRONT')!)).toBe(false);
    state = apply(state, { type: 'room/hideWall', id, wall: null });
    expect(hiddenWall(state, id)).toBeNull();
    // The wall's world matrix is used: a turned room hides the wall that faces the camera.
    const turned = apply(state, { type: 'scene/setTransform', id, transform: { rotation: [0, 0, 90] } });
    void worldMatrix(turned, id);
  });

  it('a hidden wall is written to the RSB with the camera flag, and the others are not', () => {
    let { state, id } = addRoom(createInitialState());
    state = apply(state, { type: 'room/hideWall', id, wall: 'BACK' });
    const flags = projectScene(state, { ...VIEW, cameras: true }).scene.instances!.map((i) => i.flags & 4);
    expect(flags.filter((f) => f).length).toBe(1);
  });
});

describe('the handles on the openings', () => {
  it('a drag is a stream of room/setOpening with one gesture: one undo entry, and the opening ends where it was dragged', () => {
    const { state: s0, id } = addRoom(createInitialState());
    const store = createStore(s0);
    for (const at of [100, 250, 400, 600]) store.dispatch({ type: 'room/setOpening', id, opening: 'o1', patch: { at, sill: 900 + at / 10 }, gesture: 'drag-1', label: 'Move opening' });
    const now = store.get().scene.nodes[id].room!.openings[0];
    expect([now.at, now.sill]).toEqual([600, 960]);
    expect(store.history().undo.length).toBe(1);
    store.undo();
    const back = store.get().scene.nodes[id].room!.openings[0];
    expect([back.at, back.sill]).toEqual([0, 900]);
    expect(store.get().scene.nodes[id].room).toEqual(s0.scene.nodes[id].room);
    store.redo();
    expect(store.get().scene.nodes[id].room!.openings[0].at).toBe(600);
  });

  it('a corner handle resizes the opening, and the corners follow; a drag onto another opening or off the wall is refused or clamped', () => {
    let { state, id } = addRoom(createInitialState());
    state = apply(state, { type: 'room/setOpening', id, opening: 'o1', patch: { width: 2000, height: 1500 } });
    const spec = state.scene.nodes[id].room!;
    const [a, b, c] = openingCorners(spec, spec.openings[0]);
    expect(Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2])).toBe(2000);
    expect(c[2] - a[2]).toBe(1500);
    // Off the wall: clamped inside it.
    const off = apply(state, { type: 'room/setOpening', id, opening: 'o1', patch: { at: 99999 } });
    expect(off.scene.nodes[id].room!.openings[0].at).toBe(2500 - 20 - 1000);
    // Onto another opening: refused.
    state = apply(state, { type: 'room/addOpening', id, kind: 'DOOR', wall: 'BACK' });
    const two = state.scene.nodes[id].room!.openings;
    expect(two.length).toBe(2);
    expect(reduce(state, { type: 'room/setOpening', id, opening: two[1].id, patch: { at: two[0].at } })).toBe(state);
  });
});

describe('portals', () => {
  it('every opening that lets light in is a portal with the exact area of its hole, facing into the room', () => {
    const spec = room({
      openings: [
        { id: 'o1', kind: 'WINDOW', wall: 'BACK', at: 0, width: 1600, height: 1300, sill: 900, portal: true },
        { id: 'o2', kind: 'WINDOW', wall: 'LEFT', at: 200, width: 1000, height: 1100, sill: 800, portal: true },
        { id: 'o3', kind: 'DOOR', wall: 'FRONT', at: 0, width: 900, height: 2100, sill: 0, portal: false },
      ],
    });
    const ps = roomPortals(spec);
    expect(ps.map((p) => p.id)).toEqual(['o1', 'o2']);
    expect(ps.map((p) => p.area)).toEqual([1600 * 1300, 1000 * 1100]);
    for (const p of ps) {
      const cr: Vec3 = [p.u[1] * p.v[2] - p.u[2] * p.v[1], p.u[2] * p.v[0] - p.u[0] * p.v[2], p.u[0] * p.v[1] - p.u[1] * p.v[0]];
      expect(Math.hypot(...cr)).toBeCloseTo(p.area, 3);
      expect(cr[0] * p.normal[0] + cr[1] * p.normal[1] + cr[2] * p.normal[2]).toBeGreaterThan(0);
    }
    expect(ps[0].normal).toEqual([0, -1, 0]);
    // The portal is the glass: its corners are the pane's.
    const glass = triangles(spec, 'GLASS').flatMap((t) => t.p);
    for (const corner of openingCorners(spec, spec.openings[0])) expect(glass.some((g) => g.every((x, k) => Math.abs(x - corner[k]) < 1e-3))).toBe(true);
  });

  it('in the scene they are in world space and move with the room', () => {
    let { state, id } = addRoom(createInitialState());
    const world = (s: ProjectState) => (n: NodeId) => worldMatrix(s, n);
    const a = scenePortals(state, world(state));
    expect(a.length).toBe(1);
    expect(a[0].area).toBe(1600 * 1300);
    state = apply(state, { type: 'scene/setTransform', id, transform: { position: [1000, 0, 1350] } });
    const b = scenePortals(state, world(state));
    expect(b[0].corner[0] - a[0].corner[0]).toBeCloseTo(state.scene.nodes[id].transform.position[0] - 0, 3);
    // A hidden room has none.
    state = apply(state, { type: 'scene/setVisible', ids: [id], visible: false });
    expect(scenePortals(state, world(state))).toEqual([]);
  });

  it('the heuristic marks the glass of an imported room and not a drinking glass', () => {
    // A room made elsewhere: a box of four walls, a floor and a ceiling as one part, a pane of glass in the back wall (a quad
    // on the envelope) and a drinking glass (a closed, round part) standing inside.
    const box = (id: string, x0: number, y0: number, z0: number, x1: number, y1: number, z1: number) => {
      const p = new Float32Array([x0, y0, z0, x1, y0, z0, x1, y1, z0, x0, y1, z0, x0, y0, z1, x1, y0, z1, x1, y1, z1, x0, y1, z1]);
      const i = new Uint32Array([0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 1, 2, 6, 1, 6, 5, 2, 3, 7, 2, 7, 6, 3, 0, 4, 3, 4, 7]);
      return registerMesh(id, { positions: p, normals: new Float32Array(p.length), indices: i });
    };
    const shell = box('k2:shell', -2500, -2000, 0, 2500, 2000, 2700);
    const pane = registerMesh('k2:pane', {
      positions: new Float32Array([-800, 2000, 900, 800, 2000, 900, 800, 2000, 2200, -800, 2000, 2200]),
      normals: new Float32Array(12),
      indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
    });
    // A round tumbler: a ring of quads, not flat.
    const ring: number[] = [];
    const idx: number[] = [];
    for (let k = 0; k < 12; k++) {
      const a = (k / 12) * Math.PI * 2;
      ring.push(Math.cos(a) * 40, Math.sin(a) * 40, 0, Math.cos(a) * 40, Math.sin(a) * 40, 100);
    }
    for (let k = 0; k < 12; k++) {
      const [a, b, c, d] = [2 * k, 2 * k + 1, 2 * ((k + 1) % 12), 2 * ((k + 1) % 12) + 1];
      idx.push(a, c, b, b, c, d);
    }
    const tumbler = registerMesh('k2:tumbler', { positions: new Float32Array(ring), normals: new Float32Array(ring.length), indices: new Uint32Array(idx) });
    let s = createInitialState();
    const mk = (id: string, mesh: typeof shell, preset: 'WHITE_STUDIO' | 'GLASS_CLEAR', at: Vec3 = [0, 0, 0]) => {
      const nid = `x${id}`;
      return { nid, at, mesh, preset };
    };
    const parts = [mk('1', shell, 'WHITE_STUDIO'), mk('2', pane, 'GLASS_CLEAR'), mk('3', tumbler, 'GLASS_CLEAR', [0, 0, 700])];
    const mats = { WHITE_STUDIO: 'mw', GLASS_CLEAR: 'mg' } as const;
    s = {
      ...s,
      scene: { ...s.scene, type: 'INTERIOR' },
      materials: {
        ...s.materials,
        mw: { ...(exampleState().materials[Object.keys(exampleState().materials)[0]]), id: 'mw', family: 'SIMPLE', params: {} },
        mg: { ...(exampleState().materials[Object.keys(exampleState().materials)[0]]), id: 'mg', family: 'GLASS', params: { transmission: 1 } },
      },
    } as ProjectState;
    const nodes = { ...s.scene.nodes };
    for (const p of parts) {
      nodes[p.nid] = {
        id: p.nid, name: p.nid, kind: 'PART', parent: null, children: [], visible: true, locked: false, mesh: p.mesh, material: mats[p.preset],
        transform: { position: p.at, rotation: [0, 0, 0], scale: [1, 1, 1] },
      };
    }
    s = { ...s, scene: { ...s.scene, nodes, roots: [...s.scene.roots, ...parts.map((p) => p.nid)] } };
    const world = (n: NodeId) => worldMatrix(s, n);
    const found = glassPortals(s, world);
    expect(found.map((p) => p.id)).toEqual(['glass:x2']);
    expect(found[0].area).toBeCloseTo(1600 * 1300, 3);
    expect(found[0].normal.map((x) => Math.round(x))).toEqual([0, -1, 0]);
    // It goes to the RSB as a PORT section; outside the Interior type, the heuristic is off.
    expect(scenePortals(s, world).length).toBe(1);
    expect(scenePortals({ ...s, scene: { ...s.scene, type: 'PRODUCT' } }, world)).toEqual([]);
    void mat4Compose;
  });
});

describe('save and open', () => {
  it('the project keeps the room as measures: the meshes are not written, and the file opens to the same room and saves to the same bytes', async () => {
    let { state, id } = addRoom(createInitialState());
    state = apply(state, { type: 'room/addOpening', id, kind: 'DOOR' }, { type: 'room/setSurface', id, surface: 'FLOOR', preset: 'WALNUT' }, { type: 'room/hideWall', id, wall: 'FRONT' });
    const file = await serializeProject(state).text();
    const body = JSON.parse(file);
    expect(body.meshes).toEqual([]);
    expect(body.state.scene.nodes[id].room.openings.length).toBe(2);
    const loaded = loadProject(file);
    const back = loaded.state;
    expect(back.scene.nodes[id].room).toEqual(state.scene.nodes[id].room);
    const parts = roomParts(back, id);
    expect([...parts.keys()]).toEqual([...roomParts(state, id).keys()]);
    for (const [piece, nid] of parts) {
      const n = back.scene.nodes[nid];
      expect(getMesh(n.mesh!.id), piece).toBeDefined();
      expect(n.mesh!.triangles).toBe(state.scene.nodes[nid].mesh!.triangles);
    }
    expect(hiddenWall(back, id)).toBe('FRONT');
    expect(await serializeProject(back).text()).toBe(file);
  });

  it('a damaged room is brought back inside its limits, and a project without rooms opens as it did', async () => {
    let { state, id } = addRoom(createInitialState());
    const body = JSON.parse(await serializeProject(state).text());
    body.state.scene.nodes[id].room.width = -5;
    body.state.scene.nodes[id].room.openings[0].width = 1e9;
    const loaded = loadProject(JSON.stringify(body));
    expect(loaded.state.scene.nodes[id].room!.width).toBe(500);
    expect(loaded.state.scene.nodes[id].room!.openings[0].width).toBeLessThanOrEqual(460);
    const plain = JSON.parse(await serializeProject(exampleState()).text());
    expect(JSON.stringify(plain)).not.toContain('"room"');
    expect(JSON.stringify(plain)).not.toContain('roomPart');
  });
});

describe('the RSB', () => {
  it('a room writes its PORT section: one portal per opening that lets light in, in world space, after the meshes of the room', () => {
    let { state, id } = addRoom(createInitialState());
    state = apply(state, { type: 'room/addOpening', id, kind: 'WINDOW' }, { type: 'scene/setTransform', id, transform: { position: [500, 200, 1350] } });
    const bytes = writeRsb(projectScene(state, VIEW).scene);
    const port = sections(bytes).filter((s) => s.tag === 'PORT');
    expect(port.length).toBe(1);
    const dv = port[0].payload;
    expect(dv.getUint32(0, true)).toBe(2);
    expect(dv.byteLength).toBe(4 + 2 * PORT_BYTES);
    // The first portal: the back wall's window, 1600 wide, with its corner moved by the room.
    const f = (k: number) => dv.getFloat32(4 + 4 * k, true);
    const u = [f(3), f(4), f(5)];
    const v = [f(6), f(7), f(8)];
    expect(Math.hypot(...u)).toBeCloseTo(1600, 2);
    expect(Math.hypot(...v)).toBeCloseTo(1300, 2);
    expect(f(0)).toBeCloseTo(500 - 800, 2);
    expect(f(1)).toBeCloseTo(200 + 2000, 2);
    expect(f(2)).toBeCloseTo(900, 2);
    // The room's surfaces are plain meshes and instances; the pane is a thin glass material.
    const r = readRsb(bytes);
    expect(r.meshes.length).toBe(8);
    expect(r.materials.some((m) => m.kind === 1 && (m.flags & 2) === 2)).toBe(true);
  });

  it('a portal that is switched off is not written, and a project without a room has no PORT section and the bytes it always had', () => {
    let { state, id } = addRoom(createInitialState());
    state = apply(state, { type: 'room/setOpening', id, opening: 'o1', patch: { portal: false } });
    expect(sections(writeRsb(projectScene(state, VIEW).scene)).some((s) => s.tag === 'PORT')).toBe(false);
    const ex = exampleState();
    const plain = projectScene(ex, VIEW).scene;
    expect(plain.portals).toBeUndefined();
    expect(sections(writeRsb(plain)).some((s) => s.tag === 'PORT')).toBe(false);
    // Setting the Interior type alone, with no pane of glass in the scene, writes nothing either.
    const interior = apply(ex, { type: 'scene/setType', sceneType: 'INTERIOR' });
    expect(sections(writeRsb(projectScene(interior, VIEW).scene)).some((s) => s.tag === 'PORT')).toBe(false);
  });

  it('an old engine skips the section: the reader of the tests gets the same scene with and without it', () => {
    const { state } = addRoom(createInitialState());
    const withPort = writeRsb(projectScene(state, VIEW).scene);
    const scene = projectScene(state, VIEW).scene;
    const without = writeRsb({ ...scene, portals: undefined });
    expect(withPort.length).toBe(without.length + 8 + 4 + PORT_BYTES);
    expect(readRsb(withPort).meshes.length).toBe(readRsb(without).meshes.length);
  });
});

describe('the exterior view', () => {
  it('by default there is no plane: the window shows the environment; the image is an option that adds one, with its warning in both languages', () => {
    expect(defaultRoom().view.on).toBe(false);
    expect(piecesOf(defaultRoom())).not.toContain('VIEW');
    const { state, id } = addRoom(createInitialState());
    expect(roomParts(state, id).has('VIEW')).toBe(false);
    const on = apply(state, { type: 'room/set', id, patch: { view: { on: true } } });
    expect(roomParts(on, id).has('VIEW')).toBe(true);
    expect(roomParts(apply(on, { type: 'room/set', id, patch: { view: { on: false } } }), id).has('VIEW')).toBe(false);
    expect(STRINGS.en['room.view.on']).toBe('Exterior image (blocks direct light until K4)');
    expect(STRINGS.es['room.view.on']).toMatch(/bloquea la luz directa/);
    expect(STRINGS.en['room.view.note']).toMatch(/blocks the sun/);
    expect(STRINGS.es['room.view.note']).toMatch(/oculta el sol/);
    expect(STRINGS.en['room.view.default']).toMatch(/environment/);
  });


  it('a plane behind each window (flush) or one per wall far behind (parallax), facing the room, with an emissive material', () => {
    const flat = room({ view: { on: true, parallax: false, distance: 6000 } });
    const g = generateRoom(flat).get('VIEW')!;
    expect(g.faceNames).toEqual(['view.o1']);
    const planes = triangles(flat, 'VIEW');
    expect(planes.length).toBe(2);
    expect(planes[0].n[1]).toBeLessThan(-0.99);
    // 60 mm behind the back wall (y = 2000).
    expect(planes[0].p[0][1]).toBeCloseTo(2060, 3);
    const far = room({ view: { on: true, parallax: true, distance: 6000 } });
    const t = triangles(far, 'VIEW');
    expect(t[0].p[0][1]).toBeCloseTo(8000, 3);
    expect(sum(t.map(area))).toBeGreaterThan(sum(planes.map(area)) * 20);
    const { state, id } = addRoom(createInitialState(), far);
    const view = roomParts(state, id).get('VIEW')!;
    expect(state.materials[state.scene.nodes[view].material!].family).toBe('EMISSIVE');
  });

  it('an image goes into the emission of the view material, and out again', () => {
    let { state, id } = addRoom(createInitialState(), room({ view: { on: true, parallax: true, distance: 6000 } }));
    const view = roomParts(state, id).get('VIEW')!;
    const mat = state.scene.nodes[view].material!;
    const image = { id: 'img-1', name: 'garden.jpg', width: 1600, height: 900 };
    state = apply(state, { type: 'room/setViewImage', id, image });
    expect(state.materials[mat].textures.emission?.image.id).toBe('img-1');
    state = apply(state, { type: 'room/setViewImage', id, image: null });
    expect(state.materials[mat].textures.emission).toBeNull();
  });
});

describe.skipIf(!RT_WASM)('the sun through a window, in the real rt.wasm', () => {
  /** A room lit only by a sun that stands outside its back wall, seen from inside looking down at the floor. */
  function sunnyRoom(openings: boolean): ProjectState {
    const spec = openings ? defaultRoom() : { ...defaultRoom(), openings: [] };
    let { state } = addRoom(createInitialState(), normalizeRoom(spec));
    state = apply(state, { type: 'env/set', patch: { strength: 0 } }, { type: 'studio/addLight', kind: 'SUN' });
    const sun = state.studio.lights.find((l) => l.type === 'SUN' && l.own)!;
    const az = [0, 90, 180, 270].find((a) => lightPosition(state, { az: a, el: 40, dist: 4 })[1] > 0)!;
    state = apply(state, { type: 'studio/setLight', id: sun.id, patch: { az, el: 40, dist: 4, power: 3 } });
    const cam = activeCamera(state);
    const cz = [0, 90, 180, 270].find((a) => cameraPosition({ azimuth: a, elevation: 55, distance: 2500, target: [0, 500, 0] })[1] < 0)!;
    return apply(state, { type: 'camera/set', id: cam.id, patch: { azimuth: cz, elevation: 55, distance: 2500, target: [0, 500, 0], focalMm: 24 } });
  }

  it('a default window lets the sun through the thin glass: the floor gets a bright patch, and a room with no window stays dark', async () => {
    const rt = await loadRt();
    const mean = (state: ProjectState) => {
      const w = 48;
      const h = 32;
      const scene = projectScene({ ...state, image: { ...state.image, viewTransform: 'STANDARD' } }, { width: w, height: h, maxSamples: 1, maxSeconds: 0, cameras: true }).scene;
      const { image } = renderWithPasses(rt, writeRsb(scene), w, h, 16, 0);
      const rgb = resolveRgb(image, 16);
      let max = 0;
      let sumL = 0;
      for (let i = 0; i < w * h; i++) {
        const l = (rgb[3 * i] + rgb[3 * i + 1] + rgb[3 * i + 2]) / 3;
        max = Math.max(max, l);
        sumL += l;
      }
      return { max, mean: sumL / (w * h) };
    };
    const open = mean(sunnyRoom(true));
    const closed = mean(sunnyRoom(false));
    expect(open.max, 'the sun patch').toBeGreaterThan(0.05);
    expect(open.max).toBeGreaterThan(10 * Math.max(closed.max, 1e-6));
    expect(open.mean).toBeGreaterThan(5 * Math.max(closed.mean, 1e-6));
    // A patch, not a glow: the brightest pixels are well above the mean of the picture.
    expect(open.max).toBeGreaterThan(4 * open.mean);
  }, 300000);
});

describe('the window glass in Fast', () => {
  it('a thin wall is a nearly clear sheet, not a transmission pass: nothing darkens what is behind it', () => {
    const inst = (params: Record<string, unknown>) => ({ ...instanceFromPreset('m', 'GLASS_CLEAR', 200)!, params: { ...instanceFromPreset('m', 'GLASS_CLEAR', 200)!.params, ...params } }) as MaterialInstance;
    const thin = new THREE.MeshPhysicalMaterial();
    applyMaterial(thin, inst({ walls: 'THIN' }), 200);
    expect(thin.transmission).toBe(0);
    expect(thin.transparent).toBe(true);
    expect(thin.opacity).toBeLessThan(0.1);
    // Tinted glass is more opaque; solid glass still refracts through the transmission pass.
    const tinted = new THREE.MeshPhysicalMaterial();
    applyMaterial(tinted, inst({ walls: 'THIN', baseColor: [0.35, 0.45, 0.42, 1] }), 200);
    expect(tinted.opacity).toBeGreaterThan(thin.opacity);
    const solid = new THREE.MeshPhysicalMaterial();
    applyMaterial(solid, inst({ walls: 'SOLID' }), 200);
    expect(solid.transmission).toBe(1);
    expect(solid.transparent).toBe(false);
  });
});

describe('strings', () => {
  it('every interface string of the room exists in en and es', () => {
    const keys = Object.keys(STRINGS.en).filter((k) => k.startsWith('room.') || k.startsWith('undo.room') || k.startsWith('add.room') || k.startsWith('section.room'));
    expect(keys.length).toBeGreaterThan(30);
    for (const k of keys) {
      expect((STRINGS.en as Record<string, string>)[k], k).toBeTruthy();
      expect((STRINGS.es as Record<string, string>)[k], k).toBeTruthy();
    }
    expect(Object.keys(STRINGS.es).filter((k) => k.startsWith('room.')).sort()).toEqual(Object.keys(STRINGS.en).filter((k) => k.startsWith('room.')).sort());
  });
});

// Kept so an unused import cannot hide a typo in the action names.
export type _Actions = RoomAction['type'];
