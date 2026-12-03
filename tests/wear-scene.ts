// The scene of the wear's tests and of its sheet (phase E7): a box with a cylinder on it and a sphere beside it, the
// three with one library material under a basic of the wear. Three parts, so a material that varies per part shows it.

import { instanceFromPreset, type MaterialInstance } from '../src/core/materials';
import { registerMesh, type MeshData } from '../src/core/meshes';
import type { NodeId, SceneNode } from '../src/core/scene';
import { createInitialState, reduce, type ProjectState } from '../src/core/store';
import { box, cylinder, moved, sphere } from './browser/programs-scene';

/** The part size the cell's material is made for, mm. */
export const WEAR_PART_MM = 150;

/** The id of the cell's one material. */
export function cellMaterial(s: ProjectState): string {
  return Object.keys(s.materials)[0];
}

/** One cell: the three parts with the material `preset` under the basic `basic` (a key of `WEAR_PRESETS`), `size` pixels square. */
export function wearCell(preset: string, basic: string, size = 240): ProjectState {
  const nodes: Record<NodeId, SceneNode> = {};
  const part = (id: string, mesh: ReturnType<typeof registerMesh>, position: [number, number, number]): void => {
    nodes[id] = { id, name: id, kind: 'PART', parent: 'model', children: [], transform: { position, rotation: [0, 0, 0], scale: [1, 1, 1] }, visible: true, locked: false, mesh, material: 'm', smooth: true } as SceneNode;
  };
  part('base', registerMesh('e7-sheet:box', moved(box([-55, -45, 0], [55, 45, 50]))), [0, 0, 0]);
  part('post', registerMesh('e7-sheet:cylinder', cylinder()), [-18, 6, 50]);
  part('ball', registerMesh('e7-sheet:sphere', sphere(24)), [42, -72, 0]);
  nodes.model = { id: 'model', name: 'model', kind: 'MODEL', parent: null, children: ['base', 'post', 'ball'], transform: { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] }, visible: true, locked: false } as SceneNode;
  const materials: Record<string, MaterialInstance> = { m: instanceFromPreset('m', preset, WEAR_PART_MM)! };
  let s = reduce(createInitialState(), { type: 'scene/addModel', payload: { nodes, roots: ['model'], materials }, replace: true });
  // The model's material gets an id of the project's own.
  s = reduce(s, { type: 'material/wearPreset', id: cellMaterial(s), key: basic });
  s = reduce(s, { type: 'render/set', patch: { width: size, height: size } });
  s = reduce(s, { type: 'camera/set', id: s.camera.active, patch: { azimuth: 28, elevation: 24, distance: 340, target: [2, -14, 50], focalMm: 50, fstop: 0 } });
  return { ...s, environment: { ...s.environment, background: 'COLOR', color: [0.1, 0.1, 0.1, 1] } };
}

/**
 * E7b: a box from `lo` to `hi` whose four edges along Z are modelled round, of radius `r` (six facets each, smooth); its
 * top and bottom edges are sharp.
 */
export function roundBox(lo: readonly [number, number, number], hi: readonly [number, number, number], r: number, steps = 6): MeshData {
  const outline: { x: number; y: number; nx: number; ny: number }[] = [];
  [
    [hi[0] - r, hi[1] - r],
    [lo[0] + r, hi[1] - r],
    [lo[0] + r, lo[1] + r],
    [hi[0] - r, lo[1] + r],
  ].forEach(([cx, cy], q) => {
    for (let i = 0; i <= steps; i++) {
      const a = ((q + i / steps) * Math.PI) / 2;
      const [nx, ny] = [Math.cos(a), Math.sin(a)];
      outline.push({ x: cx + r * nx, y: cy + r * ny, nx, ny });
    }
  });
  const m = outline.length;
  const p: number[] = [];
  const n: number[] = [];
  const idx: number[] = [];
  for (const o of outline) {
    for (const z of [lo[2], hi[2]]) {
      p.push(o.x, o.y, z);
      n.push(o.nx, o.ny, 0);
    }
  }
  for (let i = 0; i < m; i++) {
    const [a, b] = [2 * i, 2 * ((i + 1) % m)];
    idx.push(a, b, b + 1, a, b + 1, a + 1);
  }
  for (const up of [-1, 1]) {
    const z = up < 0 ? lo[2] : hi[2];
    const centre = p.length / 3;
    p.push((lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, z);
    n.push(0, 0, up);
    for (const o of outline) {
      p.push(o.x, o.y, z);
      n.push(0, 0, up);
    }
    for (let i = 0; i < m; i++) {
      const [a, b] = [centre + 1 + i, centre + 1 + ((i + 1) % m)];
      if (up > 0) idx.push(centre, a, b);
      else idx.push(centre, b, a);
    }
  }
  return { positions: Float32Array.from(p), normals: Float32Array.from(n), indices: Uint32Array.from(idx) };
}
