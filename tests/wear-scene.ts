// The scene of the wear's tests and of its sheet (phase E7): a box with a cylinder on it and a sphere beside it, the
// three with one library material under a basic of the wear. Three parts, so a material that varies per part shows it.

import { instanceFromPreset, type MaterialInstance } from '../src/core/materials';
import { registerMesh } from '../src/core/meshes';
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
