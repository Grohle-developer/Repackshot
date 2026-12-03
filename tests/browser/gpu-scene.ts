// The scenes the GPU tracer is compared with the engine on (phase G1; tools/gpu-check.mjs, tests/g1-gpu.test.ts): each is
// one family of what the GPU does (a kind of surface, of light, of floor, of camera), and the app's own example.

import { buildExample } from '../../src/core/example';
import { createInitialState, reduce } from '../../src/core/store';
import { defaultCamera, defaultEnvironment, defaultLight, defaultMaterial, defaultRender, projectScene, type RsbLight, type RsbMaterial, type RsbScene } from '../../src/io/rsb';
import { box, cylinder, moved, sphere } from './programs-scene';

const GLOSSY = 1;
const CAMERA = 2;
const NO_SHADOW = 4;
const at = (x: number, y: number, z: number): number[] => [1, 0, 0, x, 0, 1, 0, y, 0, 0, 1, z];
const material = (m: Partial<RsbMaterial>): RsbMaterial => ({ ...defaultMaterial(), ...m });
const light = (l: Partial<RsbLight>): RsbLight => ({ ...defaultLight(), flags: GLOSSY, spreadDeg: 180, angleDeg: 0, color: [1, 1, 1], ...l });
const KEY = light({ kind: 0, position: [-260, -220, 320], direction: [0.62, 0.5, -0.65], up: [0, 0, 1], sizeX: 220, sizeY: 160, power: 5 });

/** A box, a cylinder on it, two balls beside them, on a visible floor, under a soft box and the studio's ramp. */
function base(materials: Partial<RsbMaterial>[], patch: Partial<RsbScene> = {}, render: Partial<RsbScene['render']> = {}): RsbScene {
  const meshes = [moved(box([-55, -45, 0], [55, 45, 40])), cylinder(), sphere(32), sphere(20)].map((m, i) => ({ positions: m.positions, normals: m.normals, indices: m.indices, materialId: i % materials.length }));
  // programs-scene.ts's spheres are about their own centre or stand on the ground: place them by their lowest point.
  const low = meshes.map((m) => m.positions.reduce((z, v, i) => (i % 3 === 2 ? Math.min(z, v) : z), Infinity));
  return {
    camera: { ...defaultCamera(), position: [150, -420, 190], target: [5, -10, 48], up: [0, 0, 1], focalMm: 50, sensorMm: 36, fstop: 0, focusDist: 0, ortho: false, orthoWidth: 300 },
    materials: materials.map(material),
    meshes,
    instances: [at(0, 0, 0.2), at(-14, 4, 40.4), at(72, -70, 0.2 - low[2]), [0.8, 0, 0, -70, 0, 1.2, 0, -80, 0, 0, 1, 0.2 - low[3]]].map((transform, mesh) => ({ mesh, transform, materialId: meshes[mesh].materialId, flags: 0 })),
    lights: [{ ...KEY }],
    environment: defaultEnvironment(),
    floor: { mode: 1, z: 0, color: [0.35, 0.35, 0.35] },
    render: { ...defaultRender(), width: 240, height: 180, seed: 7, pixelFilter: 0, ...render },
    bitmaps: [],
    ...patch,
  };
}

const RED = { baseColor: [0.6, 0.08, 0.05], roughness: 0.45 } as Partial<RsbMaterial>;
const WHITE = { baseColor: [0.8, 0.8, 0.8], roughness: 0.6 } as Partial<RsbMaterial>;
const MIXED = [RED, { baseColor: [0.9, 0.62, 0.25], metallic: 1, roughness: 0.3 }, { baseColor: [0.1, 0.2, 0.5], roughness: 0.2, coat: 1, coatRoughness: 0.05 }, WHITE] as Partial<RsbMaterial>[];

export const GPU_CASES: Record<string, () => RsbScene> = {
  /** Lambert, plastic, satin: the diffuse under its specular layer. */
  plastics: () => base([WHITE, RED, { baseColor: [0.05, 0.3, 0.1], roughness: 0.08 }, { baseColor: [0.8, 0.8, 0.8], roughness: 1 }]),
  /** Metals from polished to matt, and a half metal. */
  metals: () => base([{ baseColor: [0.95, 0.93, 0.88], metallic: 1, roughness: 0.05 }, { baseColor: [0.95, 0.64, 0.54], metallic: 1, roughness: 0.9 }, { baseColor: [0.9, 0.7, 0.3], metallic: 1, roughness: 0.35 }, { baseColor: [0.5, 0.5, 0.5], metallic: 0.5, roughness: 0.5 }]),
  /** Brushed metal about each part's axis, and clear coats, rough and polished. */
  brushed: () => base([{ baseColor: [0.7, 0.7, 0.72], metallic: 1, roughness: 0.4, anisotropy: 0.9 }, { baseColor: [0.8, 0.5, 0.2], metallic: 1, roughness: 0.3, anisotropy: 0.5 }]),
  coats: () => base([{ ...RED, coat: 1 }, { ...RED, coat: 1, coatRoughness: 0.5 }, { baseColor: [0.9, 0.7, 0.3], metallic: 1, roughness: 0.5, coat: 0.6, coatRoughness: 0.2 }, { ...WHITE, coat: 0.5 }]),
  /** The other lights: a disc with a narrow spread, a bulb, a spot with a soft edge, the sun, one without shadow and not in reflections. */
  lights: () =>
    base(MIXED, {
      lights: [
        light({ kind: 1, position: [200, -200, 300], direction: [-0.55, 0.5, -0.67], up: [0, 0, 1], sizeX: 140, power: 2, spreadDeg: 60, color: [1, 0.8, 0.6] }),
        light({ kind: 3, position: [-120, -150, 120], sizeX: 30, power: 1, flags: GLOSSY | CAMERA }),
        light({ kind: 4, position: [0, -260, 260], direction: [0, 0.7, -0.71], sizeX: 10, spreadDeg: 50, angleDeg: 8, power: 6, color: [0.6, 0.8, 1] }),
        light({ kind: 2, direction: [0.5, 0.4, -0.77], angleDeg: 3, power: 0.6 }),
        light({ kind: 0, position: [0, -300, 60], direction: [0, 1, 0], up: [0, 0, 1], sizeX: 60, sizeY: 60, power: 0.4, flags: NO_SHADOW }),
      ],
    }),
  /** Only the world: a flat one. */
  flat: () => base(MIXED, { lights: [], environment: { ...defaultEnvironment(), kind: 1, horizon: 0.7 } }),
  /** A shot for a cut-out: the transparent background and the shadow on the catcher. */
  catcher: () => base(MIXED, { floor: { mode: 2, z: 0, color: [0.5, 0.5, 0.5] }, environment: { ...defaultEnvironment(), backgroundMode: 2 } }),
  /** The lens's blur, the soft box in the picture, the fine pixel filter, the indirect light's limit. */
  lens: () => {
    const s = base(MIXED, {}, { pixelFilter: 3, clampIndirect: 2 });
    return { ...s, camera: { ...s.camera, fstop: 0.7, focusDist: 430, focalMm: 35 }, lights: [{ ...KEY, position: [-120, 260, 220], direction: [0.3, -0.8, -0.5], flags: GLOSSY | CAMERA }, { ...KEY, power: 2 }], environment: { ...defaultEnvironment(), backgroundMode: 1 } };
  },
  /** No perspective, a tall picture, the tent filter. */
  ortho: () => {
    const s = base(MIXED, { floor: { mode: 0, z: 0, color: [0, 0, 0] } }, { width: 160, height: 240, pixelFilter: 2 });
    return { ...s, camera: { ...s.camera, ortho: true, orthoWidth: 230 } };
  },
  /** G3: rounded edges, wide: a box's corners, a cylinder's rim on it, and a wall thinner than its own rounding. */
  bevel: () => {
    const s = base([{ ...RED, bevelMm: 6, roughness: 0.25 }, { baseColor: [0.9, 0.62, 0.25], metallic: 1, roughness: 0.3, bevelMm: 5 }, { ...WHITE, bevelMm: 6 }, WHITE]);
    const wall = moved(box([-30, -2, 0], [30, 2, 60]));
    s.meshes[2] = { ...s.meshes[2], positions: wall.positions, normals: wall.normals, indices: wall.indices };
    s.instances![2].transform = at(96, -60, 0.2);
    return s;
  },
  /** G3: a part sent as a mesh per face (its edges are boundaries), an open tray (rims, and edges that go in), a part mirrored, turned and scaled unevenly. */
  bevels: () => {
    const s = base([{ ...WHITE, bevelMm: 5 }, { ...RED, bevelMm: 4, roughness: 0.2 }, { baseColor: [0.2, 0.3, 0.6], bevelMm: 5, coat: 1 }]);
    const all = moved(box([-40, -30, 0], [40, 30, 50]));
    const cut = (from: number, to: number) => ({ positions: all.positions, normals: all.normals, indices: all.indices.slice(from, to), materialId: 0 });
    const faces = [0, 1, 2, 3, 4, 5].map((f) => cut(f * 6, f * 6 + 6));
    const tray = moved(box([-35, -35, 0], [35, 35, 30]));
    const lid = [...tray.indices].filter((_, i) => Math.floor(i / 6) !== 2);
    const block = moved(box([-25, -15, 0], [25, 15, 30]));
    s.meshes = [...faces, { positions: tray.positions, normals: tray.normals, indices: lid, materialId: 1 }, { positions: block.positions, normals: block.normals, indices: block.indices, materialId: 2 }];
    s.instances = [
      ...faces.map((_, mesh) => ({ mesh, transform: at(-40, 20, 0.2), materialId: 0, flags: 0 })),
      { mesh: 6, transform: at(60, -50, 0.2), materialId: 1, flags: 0 },
      { mesh: 7, transform: [-0.8, 0.9, 0, -70, 0.6, 1.2, 0, -90, 0, 0, 1.4, 0.2], materialId: 2, flags: 0 },
    ];
    return s;
  },
  /** The app's example as it opens. */
  example: () => {
    let s = reduce(createInitialState(), { type: 'scene/addModel', payload: buildExample({} as never), replace: true });
    s = reduce(s, { type: 'camera/frame' });
    const { scene } = projectScene(s, { width: 320, height: 180, maxSamples: 64, maxSeconds: 0 });
    return scene;
  },
};
