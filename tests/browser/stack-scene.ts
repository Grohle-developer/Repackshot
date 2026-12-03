// A deep product for measuring focus stacking (phase O5): three upright cards, one behind the other and overlapping on
// the image, and a ramp that runs from before the first to behind the last, all of them fine checkers (so every depth has
// detail to be sharp or not); and, out of the product's range, a wall of the same checker far behind. Lit by a flat white
// environment, without a floor or lights, through a 100 mm lens at f/2.8.
//
// The tests (tests/focus-stack-engine.test.ts) render it with the real rt.wasm in Node.

import type { CameraState } from '../../src/core/camera';
import { instanceFromPreset } from '../../src/core/materials';
import type { Vec3 } from '../../src/core/math';
import { registerMesh, type MeshData } from '../../src/core/meshes';
import type { NodeId, SceneNode } from '../../src/core/scene';
import { createInitialState, reduce, type ProjectState } from '../../src/core/store';

/** Distance of each thing from the camera, millimetres along its axis. */
export const STACK_DEPTHS = { front: 500, middle: 570, back: 660, rampNear: 490, rampFar: 670, wall: 1400 } as const;

interface Quad {
  origin: Vec3;
  u: Vec3;
  v: Vec3;
  nu: number;
  nv: number;
}

/** The tiles of one colour of a checkered parallelogram (`u`, `v`: one tile's sides). */
function checker(q: Quad, parity: number): MeshData {
  const positions: number[] = [];
  const normals: number[] = [];
  const indices: number[] = [];
  const n: Vec3 = [q.u[1] * q.v[2] - q.u[2] * q.v[1], q.u[2] * q.v[0] - q.u[0] * q.v[2], q.u[0] * q.v[1] - q.u[1] * q.v[0]];
  const l = Math.hypot(...n);
  for (let j = 0; j < q.nv; j++) {
    for (let i = 0; i < q.nu; i++) {
      if ((i + j) % 2 !== parity) continue;
      const base = positions.length / 3;
      const corners = [
        [i, j],
        [i + 1, j],
        [i + 1, j + 1],
        [i, j + 1],
      ];
      for (const [a, b] of corners) {
        for (let c = 0; c < 3; c++) positions.push(q.origin[c] + q.u[c] * a + q.v[c] * b);
        normals.push(n[0] / l, n[1] / l, n[2] / l);
      }
      indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
    }
  }
  return { positions: new Float32Array(positions), normals: new Float32Array(normals), indices: new Uint32Array(indices) };
}

const node = (id: string, kind: SceneNode['kind'], parent: string | null, children: string[]): SceneNode => ({
  id,
  name: id,
  kind,
  parent,
  children,
  transform: { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] },
  visible: true,
  locked: false,
});

/** The distance of the camera from the world's origin, along +Y. */
const AT = 600;

/**
 * The scene at `width` × `height`, with camera fields over its own. `step`: only a plain light card in front of a plain
 * dark one that fills the frame (the front's depth and the back's), the hardest edge for a halo.
 */
export function stackScene(width = 480, height = 300, camera: Partial<CameraState> = {}, step = false): ProjectState {
  const y = (depth: number) => depth - AT;
  // Tiles of about 5 pixels whatever the image's width and the depth.
  const k = 480 / width;
  const card = (x0: number, x1: number, z0: number, z1: number, depth: number, tile: number): Quad => ({ origin: [x0, y(depth), z0], u: [tile, 0, 0], v: [0, 0, tile], nu: Math.round((x1 - x0) / tile), nv: Math.round((z1 - z0) / tile) });
  const run = STACK_DEPTHS.rampFar - STACK_DEPTHS.rampNear;
  const along = Math.round(60 / k);
  const quads: Record<string, Quad> = step
    ? {
        front: { ...card(-160, 0, -100, 100, STACK_DEPTHS.front, 160), v: [0, 0, 200], nv: 1 },
        back: { ...card(-160, 160, -100, 100, STACK_DEPTHS.back, 160), v: [0, 0, 200], nv: 1 },
      }
    : {
        front: card(-80, -22, -12, 46, STACK_DEPTHS.front, 2.1 * k),
        middle: card(-40, 24, -22, 40, STACK_DEPTHS.middle, 2.3 * k),
        back: card(6, 96, -24, 48, STACK_DEPTHS.back, 2.6 * k),
        ramp: { origin: [-110, y(STACK_DEPTHS.rampNear), -46], u: [2.4 * k, 0, 0], v: [0, run / along, 24 / along], nu: Math.round(92 / k), nv: along },
        wall: card(-340, 340, -230, 230, STACK_DEPTHS.wall, 11 * k),
      };
  const materials: ProjectState['materials'] = {};
  const colour = (id: string, rgb: [number, number, number]) => {
    const inst = instanceFromPreset(id, 'ABS_MATTE', 100)!;
    inst.params = { ...inst.params, baseColor: [...rgb, 1], roughness: 1 };
    materials[id] = inst;
  };
  colour('mLight', [0.8, 0.78, 0.74]);
  colour('mDark', [0.04, 0.05, 0.07]);
  const nodes: Record<NodeId, SceneNode> = { product: node('product', 'MODEL', null, []), set: node('set', 'MODEL', null, []) };
  for (const [key, q] of Object.entries(quads)) {
    for (const parity of [0, 1]) {
      const id = `${step ? 'step-' : ''}${key}${parity}`;
      const parent = key === 'wall' ? 'set' : 'product';
      // The wall is a set's piece: it is not the product, so it is out of the automatic range.
      const piece = key === 'wall' ? { setPiece: 'CARD' as unknown as SceneNode['setPiece'] } : {};
      nodes[id] = { ...node(id, 'PART', parent, []), mesh: registerMesh(`o5:${width}:${id}`, checker(q, parity)), material: step ? (key === 'front' ? 'mLight' : 'mDark') : parity ? 'mDark' : 'mLight', smooth: false, ...piece };
      nodes[parent].children.push(id);
    }
  }
  let s = reduce(createInitialState(), { type: 'scene/addModel', payload: { nodes, roots: ['product', 'set'], materials }, replace: true });
  s = reduce(s, { type: 'render/set', patch: { width, height } });
  s = reduce(s, { type: 'env/set', patch: { kind: 'FLAT', color: [1, 1, 1, 1], strength: 1, background: 'COLOR', groundShadow: 0, groundReflection: 0 } });
  s = { ...s, studio: { ...s.studio, floor: false, shadow: false, lights: [] } };
  return reduce(s, {
    type: 'camera/set',
    id: s.camera.active,
    patch: { azimuth: 0, elevation: 0, distance: AT, target: [0, 0, 0], focalMm: 100, fstop: 2.8, focusDistance: AT, focusMode: 'DISTANCE', projection: 'PERSPECTIVE', aspect: { preset: 'CUSTOM', w: width, h: height }, ...camera },
  });
}
