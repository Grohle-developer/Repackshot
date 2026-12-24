// The scenes the GPU tracer is compared with the engine on (phase G1; tools/gpu-check.mjs, tests/g1-gpu.test.ts): each is
// one family of what the GPU does (a kind of surface, of light, of floor, of camera), and the app's own example.

import { buildExample } from '../../src/core/example';
import { addLensStack, buildLensStack } from '../../src/core/lens-stack';
import { libraryKey } from '../../src/core/lighting';
import { exampleGraph, graphOfExample, registerLabelImage } from '../../src/core/material-examples';
import { instanceFromPreset } from '../../src/core/materials';
import type { MaterialGraph } from '../../src/core/material-graph';
import { createInitialState, createStore, reduce, type Action, type ProjectState } from '../../src/core/store';
import { MATERIAL_GRAPHS, type ExampleGraph } from '../../src/data/material-graphs';
import { densityByte, packFrame } from '../../src/core/smoke';
import { defaultCamera, defaultEnvironment, defaultLight, defaultMaterial, defaultRender, noTextureSlot, projectScene, type RsbImage, type RsbLabel, type RsbLight, type RsbMaterial, type RsbScatter, type RsbScene, type RsbSmoke, type RsbVolume, type RsbTextures, type RsbTextureSlot } from '../../src/io/rsb';
import { normalizeOptics, type CameraOptics } from '../../src/core/optics';
import { newTracedLens } from '../../src/core/traced-lens';
import { cameraGpuRsb, glassToRsb, lensToRsb } from '../../src/io/rsb';
import { readCameraBlock, wantsCameraBlock } from '../../src/render/gpu/camera';
import type { GpuFeatures } from '../../src/render/gpu/scene';
import type { MeshData } from '../../src/core/meshes';
import { METALS, type MetalKey } from '../../src/data/metals';
import { box, cylinder, moved, sphere } from './programs-scene';
import { targetOf } from '../../src/core/scatter';
import { fibreOf, growStrands, sanitizeStrands, STRAND_DEFAULTS, type StrandSpec } from '../../src/core/strands';

const GLOSSY = 1;
const CAMERA = 2;
const NO_SHADOW = 4;
/** L1: a rect or a disk the camera sees as a soft disc (rt-core LIGHT_FLAG_CLEAR_FIELD). */
const CLEAR_FIELD = 8;
const at = (x: number, y: number, z: number): number[] => [1, 0, 0, x, 0, 1, 0, y, 0, 0, 1, z];
export const material = (m: Partial<RsbMaterial>): RsbMaterial => ({ ...defaultMaterial(), ...m });
const light = (l: Partial<RsbLight>): RsbLight => ({ ...defaultLight(), flags: GLOSSY, spreadDeg: 180, angleDeg: 0, color: [1, 1, 1], ...l });
const KEY = light({ kind: 0, position: [-260, -220, 320], direction: [0.62, 0.5, -0.65], up: [0, 0, 1], sizeX: 220, sizeY: 160, power: 5 });

/** S8: `scene` with strands grown by the page's generator (core/strands.ts) over a flat patch of the floor, centred on `at`, `size` mm across. */
function furOn(scene: RsbScene, patch: Partial<StrandSpec>, at: [number, number], size: [number, number]): RsbScene {
  const [cx, cy] = at;
  const [w, d] = size;
  const positions = Float32Array.from([cx - w / 2, cy - d / 2, 0, cx + w / 2, cy - d / 2, 0, cx + w / 2, cy + d / 2, 0, cx - w / 2, cy + d / 2, 0]);
  const target = targetOf(positions, Uint32Array.from([0, 1, 2, 0, 2, 3]), { min: [cx - w / 2, cy - d / 2, 0], max: [cx + w / 2, cy + d / 2, 0] }, [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
  const spec = sanitizeStrands({ ...STRAND_DEFAULTS, ...patch });
  const grown = growStrands(spec, target);
  return { ...scene, strands: [{ materialId: 0, fibre: fibreOf(spec), counts: grown.counts, points: grown.points }] };
}

/** A box, a cylinder on it, two balls beside them, on a visible floor, under a soft box and the studio's ramp. */
export function base(materials: Partial<RsbMaterial>[], patch: Partial<RsbScene> = {}, render: Partial<RsbScene['render']> = {}): RsbScene {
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

export const RED = { baseColor: [0.6, 0.08, 0.05], roughness: 0.45 } as Partial<RsbMaterial>;
export const WHITE = { baseColor: [0.8, 0.8, 0.8], roughness: 0.6 } as Partial<RsbMaterial>;
export const MIXED = [RED, { baseColor: [0.9, 0.62, 0.25], metallic: 1, roughness: 0.3 }, { baseColor: [0.1, 0.2, 0.5], roughness: 0.2, coat: 1, coatRoughness: 0.05 }, WHITE] as Partial<RsbMaterial>[];

/** A Radiance file of a panorama: `at` of each pixel's centre, u from the left and v from the top. */
export function hdrFile(w: number, h: number, at: (u: number, v: number) => number[]): Uint8Array {
  const head = [...`#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n\n-Y ${h} +X ${w}\n`].map((c) => c.charCodeAt(0));
  const out = new Uint8Array(head.length + w * h * 4);
  out.set(head);
  for (let i = 0; i < w * h; i++) {
    const c = at(((i % w) + 0.5) / w, (Math.floor(i / w) + 0.5) / h);
    const e = Math.ceil(Math.log2(Math.max(...c, 1e-30) * 1.001));
    out.set([...c.map((v) => Math.floor((v / 2 ** e) * 256)), e + 128], head.length + i * 4);
  }
  return out;
}

/** A room with a warm lamp, a window and a dark floor, each of its own colour. */
const ROOM = (u: number, v: number): number[] => {
  if (Math.hypot((u - 0.62) * 2, v - 0.3) < 0.035) return [160, 120, 70];
  if (u > 0.2 && u < 0.32 && v > 0.25 && v < 0.5) return [3, 5, 8];
  return v > 0.5 ? [0.1 + 0.1 * u, 0.08, 0.06] : [0.35, 0.3 + 0.3 * v, 0.2 + 0.4 * u];
};

/** A background image of 8 bits: a check of three colours with a slope in it. */
function plateImage(width: number, height: number): RsbScene['bitmaps'][number] {
  const data = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    const [x, y] = [i % width, Math.floor(i / width)];
    const odd = (Math.floor((x * 8) / width) + Math.floor((y * 5) / height)) % 2;
    data.set(odd ? [230, (200 * x) / width, 40, 255] : [30, 90, (250 * y) / height, 255], i * 4);
  }
  return { format: 1, width, height, data };
}

/**
 * G11: a scene for the camera's optics: the soft box and the small lights out of focus around the frame (seen by the camera, so they
 * are discs of light), the parts in focus at the middle. `optics` is the app's own (core/optics.ts) and is written as the page writes it.
 */
function bokeh(optics: Partial<CameraOptics>, fstop: number, patch: (lens: ReturnType<typeof lensToRsb>) => ReturnType<typeof lensToRsb> = (l) => l, scene: Partial<RsbScene> = {}, render: Partial<RsbScene['render']> = {}, materials: Partial<RsbMaterial>[] = MIXED, glow = 0.7): RsbScene {
  const s = base(materials, {}, { pixelFilter: 3, ...render });
  const dots = [[-210, 180, 70], [150, 230, 190], [260, 120, 30], [-60, 300, 150], [20, 170, 260], [-260, 40, 120]].map(([x, y, z]) => ({ ...KEY, kind: 3, position: [x, y, z] as [number, number, number], direction: [0, 0, -1] as [number, number, number], sizeX: 16, sizeY: 16, power: glow, flags: CAMERA }));
  const camera = { ...s.camera, fstop, focusDist: 430, focalMm: 50, ...(scene.camera ?? {}) };
  const lens = patch(lensToRsb(normalizeOptics(optics), s.render.width, s.render.height));
  return { ...s, lights: [{ ...KEY, power: 2.5 }, ...dots], environment: { ...defaultEnvironment(), backgroundMode: 1, backgroundColor: [0.02, 0.02, 0.025] }, ...scene, camera: { ...camera, lens } };
}

/** G11: `bokeh` through a catalogue lens of the traced lens (core/traced-lens.ts) at `focalMm` and `fstop`. */
function tracedScene(key: string, fstop: number, focalMm: number, optics: Partial<CameraOptics> = {}, at?: [number, number, number], glow = 0.08): RsbScene {
  const s = bokeh({ traced: newTracedLens(key), ...optics }, fstop, (l) => l, { camera: { focalMm } as never }, {}, MIXED, glow);
  return at ? { ...s, camera: { ...s.camera, position: at, target: [0, 0, 40] } } : s;
}

/** G11: `bokeh` with a front glass (core/optics.ts `FrontGlass`) on the camera, a lens of the optics given. */
function pane(glass: Parameters<typeof glassToRsb>[0], optics: Partial<CameraOptics>, fstop: number, focalMm = 50): RsbScene {
  const s = bokeh(optics, fstop, (l) => l, { camera: { focalMm } as never }, {}, MIXED, 0.08);
  return { ...s, camera: { ...s.camera, glass: glassToRsb(glass) } };
}

/**
 * G11: the scene as the card gets it: with its camera as `rt` (an instance of the engine's module) prepares it, when it has a lens or a front
 * glass (src/main.ts does the same with the page's own module). Throws when the engine refuses the camera.
 */
export function withCamera<T extends RsbScene>(scene: T, rt: object): T {
  if (!wantsCameraBlock(scene.camera)) return scene;
  const gpu = readCameraBlock(rt as never, cameraGpuRsb(scene));
  if (!gpu) throw new Error('the engine refuses this camera');
  return { ...scene, camera: { ...scene.camera, gpu } };
}

/** The controls (G4): the shader without a feature must not give the picture of the scene that is for it. */
export const GPU_CONTROLS: Record<Exclude<keyof GpuFeatures, 'PASSES' | 'SPLIT'>, string> = { CATCHER: 'catcher', ENV_MAP: 'sky', PLATE: 'fit', EMIT: 'emitters', TEXTURES: 'images', PASSABLE: 'cutouts', GLASS: 'glass', PROGRAMS: 'graphs2', SEE_PROGRAMS: 'outputs', PATTERNS: 'woods', WOVEN: 'woven', FILM: 'thinFilm', MEDIA: 'wax', NESTED: 'liquid', IES: 'ies', HIDDEN: 'hidden', PANORAMA: 'equirect', LENS: 'iris', PANE: 'drops', SECTION: 'sectionCut', WEATHER: 'wetParts', FLOORWET: 'wetFloor', EFFECTS: 'motes', CAUSTICS: 'causticTiny', MOTION: 'motionSpin', INSTANCED: 'scatterPebbles', LINKS: 'linkPart', SHAPES: 'goboSpot', VOLUMES: 'hazeStudio', STRANDS: 'furPatch', PINS: 'pinHot', PORTALS: 'portalRoom', GLASS_LOBE: 'lensStack', GLASS_BUDGET: 'lensStack', GLASS_CLAMP: 'lensStackClamp' };

/** G7: a part of the app: a primitive in a catalogue material, and what is done to that material after (a graph, a wear). */
interface Staged {
  kind: 'BOX' | 'CYLINDER' | 'SPHERE' | 'TORUS' | 'STEPS';
  params: Record<string, number>;
  /** Where the middle of its bounds is, mm. */
  at: [number, number, number];
  turn?: [number, number, number];
  material: string;
  graph?: () => MaterialGraph;
  wear?: Record<string, unknown>;
  /** The radius of its rounded edges, mm (the catalogue's: a quarter). */
  bevelMm?: number;
}
/** The app's own scene of those parts, framed, as the engine that runs programs gets it. */
function staged(parts: Staged[], size: [number, number] = [320, 200], lamp = 0, alone = false, strands = false, camera: Record<string, unknown> = {}): RsbScene {
  let s: ProjectState = createInitialState();
  parts.forEach((p, i) => {
    // A hair over the floor: a face lying in it would be the floor's or the part's by the last bit.
    s = reduce(s, { type: 'scene/addPrimitive', kind: p.kind, params: p.params, position: [p.at[0], p.at[1], p.at[2] + 0.2], rotation: p.turn, name: `part ${i}`, material: p.material } as Action);
    const material = Object.values(s.scene.nodes).find((n) => n.name === `part ${i}`)!.material!;
    // Each part its own material: two of one catalogue entry would share it.
    if (p.graph) {
      if (!s.materials[material].graph) s = reduce(s, { type: 'graph/enable', material } as Action);
      s = reduce(s, { type: 'graph/set', material, graph: p.graph() } as Action);
    }
    if (p.wear) s = reduce(s, { type: 'material/setWear', id: material, patch: p.wear } as Action);
    if (p.bevelMm !== undefined) s = reduce(s, { type: 'material/set', id: material, patch: { bevelRadiusMm: p.bevelMm } } as Action);
  });
  s = reduce(s, { type: 'camera/frame' });
  const cam = s.camera.cameras[s.camera.active];
  s = reduce(s, { type: 'camera/set', id: cam.id, patch: { fstop: 64, ...camera } } as Action);
  const { scene } = projectScene(s, { width: size[0], height: size[1], maxSamples: 64, maxSeconds: 0, textures: true, programs: true, ...(strands ? { strands: true } : {}) });
  // G8: a small lamp up and to the left, `lamp` mm away, beside the studio's soft boxes (or `alone`, under a dim world): a
  // highlight narrow enough to show which way a grain runs.
  if (alone) {
    scene.lights = [];
    scene.environment.strength *= 0.03;
  }
  if (lamp > 0) scene.lights.push(light({ kind: 1, position: [-0.5 * lamp, -0.6 * lamp, lamp], direction: [0.4, 0.48, -0.78], up: [0, 0, 1], sizeX: 0.08 * lamp, power: 3e-5 * lamp * lamp }));
  return scene;
}
const example = (key: string) => () => exampleGraph(key, key === 'PLASTIC_LABEL' ? registerLabelImage() : null)!;
/** The dusty glass with thin walls: shadow rays cross it, and run its program where they do. */
const thinDust = (): MaterialGraph => {
  const def = MATERIAL_GRAPHS.find((g) => g.key === 'GLASS_DIRT')!;
  return graphOfExample({ ...def, nodes: def.nodes.map((n) => (n.type === 'OUTPUT' ? { ...n, params: { ...n.params, thinWalls: true } } : n)) });
};
const WORN = { amount: 1, edges: 1, scratches: 1, smudges: 1, dust: 1, dirt: 1, patina: 1, roughVar: 1, dents: 1 };

/** G7: graphs whose outputs are not the usual ones: an opacity that varies (rays pass between wide bands, so that its shadow is bands too), a glow on what is not an emitter, a bevel weighed over the part. */
const OUTPUT_GRAPHS: Record<string, ExampleGraph> = {
  holes: {
    key: 'HOLES', label: { en: 'Holes', es: 'Agujeros' }, description: { en: '', es: '' },
    nodes: [
      { id: 'n', type: 'STRIPES', x: 0, y: 0, params: { axis: 'Z', softness: 0.1 }, inputs: { scale: 2.2, width: 0.5 } },
      { id: 'cut', type: 'MATH', x: 200, y: 0, params: { op: 'SMOOTHSTEP' }, inputs: { b: 0.45, c: 0.55 } },
      { id: 'out', type: 'OUTPUT', x: 400, y: 0, inputs: { baseColor: [0.7, 0.2, 0.1], roughness: 0.4 } },
    ],
    links: [['n', 'value', 'cut', 'a'], ['cut', 'value', 'out', 'opacity']],
  },
  glow: {
    key: 'GLOW', label: { en: 'Glow', es: 'Brillo' }, description: { en: '', es: '' },
    nodes: [
      { id: 's', type: 'STRIPES', x: 0, y: 0, params: { axis: 'Z', softness: 0.2 }, inputs: { scale: 8, width: 0.3 } },
      { id: 'out', type: 'OUTPUT', x: 400, y: 0, inputs: { baseColor: [0.1, 0.1, 0.12], roughness: 0.5, emission: [0.2, 0.8, 1], coat: 0.5 } },
    ],
    links: [['s', 'value', 'out', 'emissionStrength']],
  },
  weighed: {
    key: 'WEIGHED', label: { en: 'Weighed', es: 'Pesado' }, description: { en: '', es: '' },
    nodes: [
      { id: 'n', type: 'NOISE', x: 0, y: 0, params: { kind: 'SIMPLEX', octaves: 1, gain: 0.5, seed: 2 }, inputs: { scale: 2 } },
      { id: 'out', type: 'OUTPUT', x: 400, y: 0, inputs: { baseColor: [0.75, 0.75, 0.78], metallic: 1, roughness: 0.25 } },
    ],
    links: [['n', 'value', 'out', 'bevel']],
  },
  /** The part's sharp edges in yellow and its inner corners in blue: what EDGE and CAVITY read, straight to the colour. */
  edged: {
    key: 'EDGED', label: { en: 'Edged', es: 'Aristas' }, description: { en: '', es: '' },
    nodes: [
      { id: 'c', type: 'CURVATURE', x: 0, y: 0, params: { radiusMm: 16 } },
      { id: 'edges', type: 'MIX', x: 200, y: 0, inputs: { a: [0.2, 0.2, 0.22], b: [0.95, 0.85, 0.1] } },
      { id: 'hollows', type: 'MIX', x: 400, y: 0, inputs: { b: [0.05, 0.25, 0.95] } },
      { id: 'out', type: 'OUTPUT', x: 600, y: 0, inputs: { roughness: 0.6 } },
    ],
    links: [['c', 'edges', 'edges', 'fac'], ['edges', 'color', 'hollows', 'a'], ['c', 'cavities', 'hollows', 'fac'], ['hollows', 'color', 'out', 'baseColor']],
  },
};
const output = (key: string) => () => graphOfExample(OUTPUT_GRAPHS[key]);

/** An image of `channels` bytes a pixel, rows from the top. */
function image(width: number, height: number, channels: number, colorSpace: number, at: (x: number, y: number) => number[]): RsbImage {
  const data = new Uint8Array(width * height * channels);
  for (let i = 0; i < width * height; i++) data.set(at(i % width, Math.floor(i / width)).slice(0, channels), i * channels);
  return { width, height, channels, colorSpace, data };
}
const check = (x: number, y: number, n: number): boolean => (Math.floor(x / n) + Math.floor(y / n)) % 2 === 0;
const IMAGES: (() => RsbImage)[] = [
  /** 0: a colour, of odd sides, different at each corner. */
  () => image(77, 53, 3, 0, (x, y) => (check(x, y, 9) ? [250 - 2 * x, 60, 3 * y + 60] : [40, 180, 60 + 2 * x])),
  /** 1: grey, data. */
  () => image(64, 64, 1, 1, (x, y) => [check(x, y, 16) ? 255 : 60 + 2 * y]),
  /** 2: a tangent-space normal map: round bumps. */
  () =>
    image(64, 64, 3, 1, (x, y) => {
      const [a, b] = [((x % 32) - 15.5) / 16, (15.5 - (y % 32)) / 16];
      const r2 = a * a + b * b;
      const n = r2 < 0.9 ? [a * 0.8, b * 0.8, Math.sqrt(1 - 0.64 * r2)] : [0, 0, 1];
      return n.map((v) => Math.round((v * 0.5 + 0.5) * 255));
    }),
  /** 3: a height. */
  () => image(128, 96, 1, 1, (x, y) => [Math.round(127 + 60 * Math.sin(x / 6) + 60 * Math.cos(y / 7))]),
  /** 4: a label: rounded, with a soft edge, and its own colours. */
  () => image(96, 64, 4, 0, (x, y) => [check(x, y, 8) ? 235 : 30, y * 3, 200 - x, Math.round(255 * Math.min(1, Math.max(0, 30 - Math.hypot(Math.max(0, Math.abs(x - 47.5) - 18), y - 31.5)) / 4))]),
  /** 5: fine lines, far smaller than a pixel where they are seen. */
  () => image(512, 512, 3, 0, (x, y) => (x % 4 < 2 ? [240, 240, 240] : y % 8 < 4 ? [200, 20, 20] : [10, 10, 60])),
];
/** The six slots (colour, roughness, metal, normal, alpha, emission) with the given ones; `size` across a projection, mm. */
const textures = (slots: Record<number, Partial<RsbTextureSlot>>, more: Partial<RsbTextures> = {}): RsbTextures => ({ slots: [0, 1, 2, 3, 4, 5].map((k) => ({ ...noTextureSlot(), ...slots[k] })), labels: [], emissionTint: [1, 1, 1], ...more });
const label = (l: Partial<RsbLabel>): RsbLabel => ({ image: 4, origin: [0, 0, 0], u: [1, 0, 0], v: [0, 0, 1], normal: [0, -1, 0], widthMm: 50, heightMm: 34, depthMm: 30, roughness: 0.4, coat: 0, relief: 0, ...l });

/** `base` with images: the box and the cylinder have their own texture coordinates. */
function pictured(materials: Partial<RsbMaterial>[], patch: Partial<RsbScene> = {}): RsbScene {
  const s = base(materials, patch);
  const b = box([-55, -45, 0], [55, 45, 40]);
  s.meshes[0] = { ...s.meshes[0], uvs: b.uv, uvs2: b.uv.map((v, i) => (i % 2 ? v * 2 : 1 - v)) };
  return { ...s, textures: true, images: IMAGES.map((f) => f()) };
}


// ---------------------------------------------------------------- G9: what is inside a solid
/** A mesh of `m` with its points moved from `about` by `k` (a smaller copy of a solid, to hold in it). */
const shrunk = (m: MeshData, k: number, about: [number, number, number]): MeshData => ({ ...m, positions: m.positions.map((v, i) => about[i % 3] + k * (v - about[i % 3])) });
/** A hollow solid in one mesh: the walls between `outer` and `inner` (its faces turned inwards, as a cavity's), so that the wall is a solid of its own. */
function hollow(outer: MeshData, inner: MeshData): MeshData {
  const flipped = Array.from(inner.indices, (_, i) => inner.indices[i % 3 === 1 ? i + 1 : i % 3 === 2 ? i - 1 : i] + outer.positions.length / 3);
  return {
    positions: Float32Array.from([...outer.positions, ...inner.positions]),
    normals: Float32Array.from([...outer.normals, ...Array.from(inner.normals, (v) => -v)]),
    indices: Uint32Array.from([...outer.indices, ...flipped]),
    uvs: Float32Array.from([...(outer.uvs ?? []), ...(inner.uvs ?? [])]),
  };
}
const asMesh = (m: MeshData, materialId: number) => ({ positions: m.positions, normals: m.normals, indices: m.indices, materialId });
/** A glass vessel: a box of 3 mm walls (closed, so that its walls are one solid) and what is in it, a box of its own, `gap` mm short of the walls from the inside, or past it (below 0: into the walls, as a liquid that overlaps its glass is modelled). */
function jar(lo: [number, number, number], hi: [number, number, number], fill: number, gap: number): [MeshData, MeshData] {
  const wall = 3;
  const glass = hollow(moved(box(lo, hi)), moved(box([lo[0] + wall, lo[1] + wall, lo[2] + wall], [hi[0] - wall, hi[1] - wall, hi[2] - wall])));
  const g = wall + gap;
  return [glass, moved(box([lo[0] + g, lo[1] + g, lo[2] + g], [hi[0] - g, hi[1] - g, lo[2] + g + fill * (hi[2] - lo[2] - 2 * g)]))];
}
/** A glass flask: a ball of 3.2 mm walls, and its contents (a ball). */
function flask(r: number, gap: number): [MeshData, MeshData] {
  const outer = sphere(r);
  const about: [number, number, number] = [0, 0, r];
  const k = 1 - 3.2 / r;
  return [hollow(outer, shrunk(outer, k, about)), shrunk(outer, k - (gap + 0) / r, about)];
}
const GLASS_WALL = { kind: 1, transmission: 1, roughness: 0, ior: 1.5, baseColor: [1, 1, 1] } as Partial<RsbMaterial>;
/** Parts on the floor, each by its lowest point (or `on`'s, a part it is in), in the scene `base` makes. */
function vessels(materials: Partial<RsbMaterial>[], parts: { mesh: MeshData; material: number; at: [number, number]; scale?: number; on?: MeshData }[], patch: Partial<RsbScene> = {}): RsbScene {
  const s = base(materials, patch, {});
  s.meshes = parts.map((p) => asMesh(p.mesh, p.material));
  s.instances = parts.map((p, mesh) => {
    const k = p.scale ?? 1;
    const low = (p.on ?? p.mesh).positions.reduce((z, v, i) => (i % 3 === 2 ? Math.min(z, v) : z), Infinity);
    return { mesh, transform: [k, 0, 0, p.at[0], 0, k, 0, p.at[1], 0, 0, k, 0.2 - k * low], materialId: p.material, flags: 0 };
  });
  return s;
}
const WATER = { kind: 1, transmission: 1, roughness: 0, ior: 1.33, baseColor: [0.55, 0.85, 0.7], absorptionMm: 60 } as Partial<RsbMaterial>;
const MILK = { kind: 1, transmission: 1, roughness: 0, ior: 1.35, baseColor: [1, 1, 1], scatterMm: 0.35, scatterColor: [0.997, 0.993, 0.975], scatterG: 0 } as Partial<RsbMaterial>;
const JUICE = { kind: 1, transmission: 1, roughness: 0, ior: 1.35, baseColor: [1, 1, 1], scatterMm: 0.9, scatterColor: [0.997, 0.74, 0.3], scatterG: 0 } as Partial<RsbMaterial>;

// ---------------------------------------------------------------- G10: the lights left
/** An IES file (LM-63, type C, `TILT=NONE`, candela) of `f(gamma, phi)` over the given angles, in degrees. */
function iesFile(vertical: number[], horizontal: number[], f: (gamma: number, phi: number) => number): string {
  const rows = horizontal.map((phi) => vertical.map((g) => f(g, phi).toFixed(3)).join(' ')).join('\n');
  return `IESNA:LM-63-2002\n[LUMINAIRE] generated\nTILT=NONE\n1 1000 1 ${vertical.length} ${horizontal.length} 1 2 0 0 0\n1 1 10\n${vertical.join(' ')}\n${horizontal.join(' ')}\n${rows}\n`;
}
const steps = (from: number, to: number, step: number): number[] => Array.from({ length: Math.round((to - from) / step) + 1 }, (_, i) => from + i * step);
const RADIANS = Math.PI / 180;
/** A beam about the axis, nothing above the horizon of the light: rotational. */
const BEAM = iesFile(steps(0, 90, 5), [0], (g) => 20 + 980 * Math.cos(g * RADIANS) ** 6);
/** A lobe at 45 degrees from the axis that is strong on one side only (its horizontal angle 70): all 360 degrees given. */
const WASHER = iesFile(steps(0, 180, 10), steps(0, 360, 30), (g, p) => 15 + 985 * Math.exp(-(((g - 45) / 25) ** 2)) * (0.08 + 0.92 * Math.max(0, Math.cos((p - 70) * RADIANS)) ** 2));
/** Wide along the horizontal angle 0 and narrow across it: the quadrant of it (0 to 90) given. */
const BLADE = iesFile(steps(0, 180, 15), steps(0, 90, 30), (g, p) => 10 + 990 * Math.exp(-(((g - 55) / 30) ** 2)) * (0.05 + 0.95 * Math.cos(p * RADIANS) ** 4));
/** Bright towards the horizontal angle 0 and dim towards 180: its half (0 to 180) given. */
const SIDE = iesFile(steps(0, 90, 10), steps(0, 180, 30), (g, p) => 10 + 990 * Math.cos((g * RADIANS) / 1.4) ** 3 * Math.cos((p * RADIANS) / 2) ** 2);
/** Bright at 270 and dim at 90, nothing in between given beyond them: its half (90 to 270). */
const EDGE = iesFile(steps(0, 90, 10), steps(90, 270, 30), (g, p) => 10 + 990 * Math.cos((g * RADIANS) / 1.2) ** 4 * (0.1 + 0.9 * (0.5 - 0.5 * Math.cos((p - 90) * RADIANS))));
const iesLight = (l: Partial<RsbLight>, ies: string): RsbLight => ({ ...light({ kind: 5, flags: GLOSSY, ...l }), ies });

/** A deterministic scatter of numbers in [0, 1). */
function scatter(seed: number): () => number {
  let x = seed >>> 0;
  return () => ((x = (Math.imul(x, 1664525) + 1013904223) >>> 0) / 4294967296);
}


// ---------------------------------------------------------------- G13: caustics
/** The app's Medium caustic quality: photons for each sample and the first radius in pixels (src/core/caustics.ts). */
const PHOTONS = { causticPhotons: 16384, causticRadius: 3 };
/** A small light above and in front of the parts, looking at them: the caustics are as sharp as it is small. */
const SMALL = (size = 36, power = 2.5, from: [number, number, number] = [-140, -110, 250]): RsbLight => {
  const to: [number, number, number] = [0, 0, 25];
  return light({ kind: 0, position: from, direction: [to[0] - from[0], to[1] - from[1], to[2] - from[2]], up: [0, 0, 1], sizeX: size, sizeY: size, power });
};
/** Parts on the floor under a small light, with photons. */
const caustic = (materials: Partial<RsbMaterial>[], parts: Parameters<typeof vessels>[1], patch: Partial<RsbScene> = {}, render: Partial<RsbScene['render']> = PHOTONS): RsbScene => {
  const s = vessels(materials, parts, { lights: [SMALL()], ...patch });
  return { ...s, render: { ...s.render, ...render } };
};
const CLEAR = { ...GLASS_WALL, ior: 1.5 } as Partial<RsbMaterial>;
const CHROME = { baseColor: [0.95, 0.93, 0.88], metallic: 1, roughness: 0.04 } as Partial<RsbMaterial>;

/**
 * M4: a catalogue metal (data/metals.ts: its reflectivity and edge tint) on the four parts, from polished to matt, seen from a low
 * camera so that the edges of the balls and the floor reflect at grazing angles: under the soft box and a second one behind the parts,
 * whose reflection in the rim of each ball is the edge of the curve.
 */
function metalCase(key: MetalKey): RsbScene {
  const m = METALS[key];
  const own = (roughness: number): Partial<RsbMaterial> => ({ baseColor: [...m.reflectivity], edgeTint: [...m.edgeTint], metallic: 1, roughness });
  const s = base([own(0.06), own(0.2), own(0.4), own(0.7)]);
  const rim = light({ kind: 0, position: [40, 340, 170], direction: [-0.1, -0.9, -0.4], up: [0, 0, 1], sizeX: 320, sizeY: 180, power: 4 });
  return { ...s, camera: { ...s.camera, position: [150, -430, 50], target: [5, -10, 38] }, lights: [{ ...KEY }, rim] };
}

/** L1: the clear field. The panel is behind the parts and the floor is not drawn, so that the camera sees all of it (a visible floor would hide the lower half). */
const clearField = (materials: Partial<RsbMaterial>[], panel: Partial<RsbLight>, render: Partial<RsbScene['render']> = {}): RsbScene =>
  base(materials, { floor: { mode: 0, z: 0, color: [0.35, 0.35, 0.35] }, lights: [{ ...KEY, power: 1.5 }, light({ kind: 0, up: [0, 0, 1], flags: GLOSSY | CAMERA | CLEAR_FIELD, ...panel })] }, render);

/** L8: the world dimmed so that the key light is what the picture shows of the weights and links (the parts: 0 the box, 1 the cylinder, 2 and 3 the balls). */
const keyed = (materials: Partial<RsbMaterial>[], link: NonNullable<RsbLight['link']>, patch: Partial<RsbScene> = {}): RsbScene =>
  base(materials, { lights: [{ ...KEY, power: 6, link }], environment: { ...defaultEnvironment(), strength: 0.15 }, ...patch });

/** L11: a gobo's mask made here (no file): 64 x 64 linear grey, round holes in a dark plate and a bar across, 255 where the light passes. */
const goboMask = (): RsbImage => ({
  width: 64,
  height: 64,
  channels: 1,
  colorSpace: 1,
  data: Uint8Array.from({ length: 4096 }, (_, k) => {
    const [x, y] = [k % 64, Math.floor(k / 64)];
    const [fx, fy] = [(x % 16) + 0.5 - 8, (y % 16) + 0.5 - 8];
    return fx * fx + fy * fy < 5.5 * 5.5 || (y > 28 && y < 33) ? 255 : 0;
  }),
});

/** L11: a window as a gobo (the sheet's, tools/l11-sheet.mjs): 2 x 3 panes in a frame, 64 x 64 linear grey. */
const windowMask = (): RsbImage => ({
  width: 64,
  height: 64,
  channels: 1,
  colorSpace: 1,
  data: Uint8Array.from({ length: 4096 }, (_, k) => {
    const [x, y] = [k % 64, Math.floor(k / 64)];
    const [u, v] = [x - 31.5, y - 31.5];
    const inside = Math.abs(u) < 21 && Math.abs(v) < 28;
    const bar = Math.abs(u) < 1.6 || Math.abs(v + 9.3) < 1.6 || Math.abs(v - 9.3) < 1.6;
    return inside && !bar ? 255 : 0;
  }),
});

/** L11: the sheet's wall: a wide pale wall behind the parts, a spot from the front left aimed at it, the world dimmed. */
const wall = (shape: RsbLight['shape'] | undefined, power: number, spread: number): RsbScene => {
  const s = base([...MIXED, { baseColor: [0.85, 0.83, 0.8], roughness: 0.9 }], { environment: { ...defaultEnvironment(), strength: 0.1 }, images: [windowMask()] });
  const slab = moved(box([-420, 190, 0], [420, 198, 330]));
  s.meshes.push({ positions: slab.positions, normals: slab.normals, indices: slab.indices, materialId: 4 });
  s.instances!.push({ mesh: 4, transform: at(0, 0, 0), materialId: 4, flags: 0 });
  const from: [number, number, number] = [-230, -330, 230];
  const to = [0, 190, 120];
  const d = to.map((v, i) => v - from[i]);
  const n = Math.hypot(...d);
  s.lights = [light({ kind: 4, position: from, direction: d.map((v) => v / n) as [number, number, number], up: [0, 0, 1], sizeX: 30, sizeY: 30, power, spreadDeg: spread, angleDeg: spread / 8, ...(shape ? { shape } : {}) })];
  s.camera = { ...s.camera, position: [60, -470, 120], target: [0, 20, 95] };
  return s;
};

/** L11: the key as a spot or a panel with a shape, the world dimmed so that it is what the picture shows (the parts: 0 the box, 1 the cylinder, 2 and 3 the balls). */
const shaped = (key: Partial<RsbLight>, shape: NonNullable<RsbLight['shape']>, patch: Partial<RsbScene> = {}): RsbScene =>
  base(MIXED, { lights: [light({ ...KEY, ...key, shape })], environment: { ...defaultEnvironment(), strength: 0.12 }, images: [goboMask()], ...patch });

/** L11: the rim light from behind with a flag between it and the parts (flags 4: hidden to the camera). */
const flagged = (flags: number): RsbScene => {
  const s = base([...MIXED, { baseColor: [0.01, 0.01, 0.01], roughness: 1 }], { environment: { ...defaultEnvironment(), strength: 0.1 } });
  const flag = moved(box([-220, 235, 0], [10, 241, 300]));
  s.meshes.push({ positions: flag.positions, normals: flag.normals, indices: flag.indices, materialId: 4 });
  s.instances!.push({ mesh: 4, transform: at(0, 0, 0), materialId: 4, flags });
  s.lights = [light({ ...KEY, power: 0.4 }), light({ kind: 0, position: [40, 340, 170], direction: [-0.1, -0.9, -0.4], up: [0, 0, 1], sizeX: 320, sizeY: 180, power: 4 })];
  return s;
};

/** N5: a transform that turns about the vertical through (x, y) by `a` radians, then moves by (dx, dy), at height z (rows). */
const turned = (a: number, x: number, y: number, z: number, dx = 0, dy = 0): number[] => {
  const [c, k] = [Math.cos(a), Math.sin(a)];
  return [c, -k, 0, x - c * x + k * y + dx, k, c, 0, y - k * x - c * y + dy, 0, 0, 1, z];
};
/** N5: the scene with some of its parts' poses when the shutter closes (`MOTN`), and the camera's. */
const moving = (scene: RsbScene, close: (s: RsbScene) => NonNullable<RsbScene['motion']>): RsbScene => ({ ...scene, motion: close(scene) });

/** G19: the scene with its parts turning about the vertical through their middles while the shutter is open, each by its angle (0: it stays) and sliding a little, so that where a pattern is read in a part's own space shows. */
const stirred = (scene: RsbScene, angles: number[], slide: [number, number, number] = [6, -4, 3]): RsbScene =>
  moving(scene, (s) => ({
    instances: s.instances!.flatMap((inst, k) => {
      if (!angles[k]) return [];
      const { positions } = s.meshes[inst.mesh];
      const lo = [Infinity, Infinity, Infinity];
      const hi = [-Infinity, -Infinity, -Infinity];
      for (let i = 0; i < positions.length; i++) {
        lo[i % 3] = Math.min(lo[i % 3], positions[i]);
        hi[i % 3] = Math.max(hi[i % 3], positions[i]);
      }
      const mid = lo.map((v, a) => (v + hi[a]) / 2);
      const m = inst.transform;
      const [x, y] = [0, 1].map((r) => m[r * 4] * mid[0] + m[r * 4 + 1] * mid[1] + m[r * 4 + 2] * mid[2] + m[r * 4 + 3]);
      const [c, n] = [Math.cos(angles[k]), Math.sin(angles[k])];
      const turn = [c, -n, 0, x - c * x + n * y + slide[0], n, c, 0, y - n * x - c * y + slide[1], 0, 0, 1, slide[2]];
      // turn * m: where the part is when the shutter closes.
      return [{ instance: k, transform: [0, 1, 2].flatMap((r) => [0, 1, 2, 3].map((q) => turn[r * 4] * m[q] + turn[r * 4 + 1] * m[4 + q] + turn[r * 4 + 2] * m[8 + q] + (q === 3 ? turn[r * 4 + 3] : 0))) }];
    }),
  }));

/** S1: a small generator of numbers in [0, 1) (SplitMix32): the same scatter on every run. */
const stream = (seed: number): (() => number) => {
  let x = seed >>> 0;
  return () => {
    x = (x + 0x9e3779b9) >>> 0;
    let z = x;
    z = Math.imul(z ^ (z >>> 16), 0x21f0aaad);
    z = Math.imul(z ^ (z >>> 15), 0x735a2d97);
    return ((z ^ (z >>> 15)) >>> 0) / 4294967296;
  };
};
/** S1: a unit quaternion at random (uniform over the rotations). */
const randomTurn = (r: () => number): [number, number, number, number] => {
  const [u1, u2, u3] = [r(), r(), r()];
  const [a, b] = [Math.sqrt(1 - u1), Math.sqrt(u1)];
  return [a * Math.sin(2 * Math.PI * u2), a * Math.cos(2 * Math.PI * u2), b * Math.sin(2 * Math.PI * u3), b * Math.cos(2 * Math.PI * u3)];
};
/** S1: a small smooth blob (a pebble): a unit UV sphere of `seg` x `rings` segments about the origin. */
function blob(seg = 10, rings = 6): MeshData {
  const p: number[] = [];
  const idx: number[] = [];
  for (let j = 0; j <= rings; j++) for (let k = 0; k <= seg; k++) {
    const [phi, a] = [(j / rings) * Math.PI, (k / seg) * 2 * Math.PI];
    p.push(Math.sin(phi) * Math.cos(a), Math.sin(phi) * Math.sin(a), -Math.cos(phi));
  }
  for (let j = 0; j < rings; j++) for (let k = 0; k < seg; k++) {
    const a = j * (seg + 1) + k;
    const b = a + seg + 1;
    idx.push(a, a + 1, b + 1, a, b + 1, b);
  }
  return { positions: Float32Array.from(p), normals: Float32Array.from(p), indices: Uint32Array.from(idx) } as MeshData;
}
/** S1: a leaf: a flat diamond in the plane z = 0, one unit long, with no normals (the face's own: it shows both sides). */
const leaf = (): MeshData => ({ positions: Float32Array.from([-0.5, 0, 0, 0, -0.3, 0, 0.5, 0, 0, 0, 0.3, 0]), normals: new Float32Array(0), indices: Uint32Array.from([0, 1, 2, 0, 2, 3]) }) as MeshData;
/** S1: the scene with one more mesh, scattered: `poses` of `mesh` in material `materialId`. */
function scattered(scene: RsbScene, mesh: MeshData, materialId: number, poses: RsbScatter['poses']): RsbScene {
  const meshes = [...scene.meshes, { positions: mesh.positions, normals: mesh.normals, indices: mesh.indices, materialId: 0 }];
  return { ...scene, meshes, scatter: [...(scene.scatter ?? []), { mesh: meshes.length - 1, materialId, flags: 0, poses }] };
}
/** S1: `n` pebbles lying about a patch of the floor: each a stretched blob in a random turn, its lower side in the floor. */
function pebblePoses(n: number, seed: number, half: [number, number], size: number): RsbScatter['poses'] {
  const r = stream(seed);
  return Array.from({ length: n }, () => {
    const s = size * (0.7 + 0.8 * r());
    return { position: [(2 * r() - 1) * half[0], (2 * r() - 1) * half[1], 0.45 * s], rotation: randomTurn(r), scale: [s * (1 + 0.5 * r()), s * (0.8 + 0.4 * r()), s * (0.5 + 0.3 * r())] };
  });
}
/** S1: `n` leaves lying on a sphere (the large ball of `base`: centre (72, -70, 32.2), radius 32): each turned to the surface, spun about its normal. */
function leafPoses(n: number, seed: number, size: number): RsbScatter['poses'] {
  const r = stream(seed);
  return Array.from({ length: n }, () => {
    const z = 2 * r() - 1;
    const [t, rho] = [2 * Math.PI * r(), Math.sqrt(1 - z * z)];
    const nrm = [rho * Math.cos(t), rho * Math.sin(t), z];
    // The turn that takes +Z to the normal, then a spin about it.
    const [w, ax, ay] = [1 + nrm[2], -nrm[1], nrm[0]];
    const len = Math.hypot(ax, ay, w) || 1;
    const q: [number, number, number, number] = [ax / len, ay / len, 0, w / len];
    const half = Math.PI * r();
    const [sn, cs] = [Math.sin(half), Math.cos(half)];
    const spin: [number, number, number, number] = [nrm[0] * sn, nrm[1] * sn, nrm[2] * sn, cs];
    const rot: [number, number, number, number] = [spin[3] * q[0] + spin[0] * q[3] + spin[1] * q[2] - spin[2] * q[1], spin[3] * q[1] - spin[0] * q[2] + spin[1] * q[3] + spin[2] * q[0], spin[3] * q[2] + spin[0] * q[1] - spin[1] * q[0] + spin[2] * q[3], spin[3] * q[3] - spin[0] * q[0] - spin[1] * q[1] - spin[2] * q[2]];
    const s = size * (0.8 + 0.5 * r());
    return { position: [72 + 32.4 * nrm[0], -70 + 32.4 * nrm[1], 32.2 + 32.4 * nrm[2]], rotation: rot, scale: [s, s, s] };
  });
}

/** S5: a dim studio with a dark backdrop, so that the air has the key light to glow with and nothing else. */
const DIM = { ...defaultEnvironment(), strength: 0.12, backgroundMode: 1, backgroundColor: [0.02, 0.022, 0.028] as [number, number, number] };

/** S5: an ambient volume (src/io/rsb.ts `RsbVolume`): haze through the parts' box by default. */
const volume = (v: Partial<RsbVolume>): RsbVolume => ({ kind: 0, min: [-450, -650, 0], max: [450, 450, 450], sigmaT: 0.0012, albedo: [1, 1, 1], g: 0.4, baseZ: 0, height: 0, ...v });

/**
 * S5: a small room lit by the sun through a window, the air of it hazy: a wall 20 mm thick at y = 0 with a window (x ±90, z 140 to 380),
 * tall and wide enough that no sun comes over or around it; a back wall; the floor; the camera inside, to the side, looking across the beam.
 */
function windowRoom(sun: number[], haze: Partial<RsbVolume>, wall: number[][] = [[-3000, 0, 0, -90, 20, 3000], [90, 0, 0, 3000, 20, 3000], [-90, 0, 0, 90, 20, 140], [-90, 0, 380, 90, 20, 3000]]): RsbScene {
  // The wall with the window, the back wall and the two ends: a closed room 900 mm long (x), 500 deep (y).
  const parts = [...wall, [-3000, 480, 0, 3000, 500, 3000], [-480, 0, 0, -460, 500, 3000], [460, 0, 0, 480, 500, 3000]];
  const meshes = parts.map((q, i) => {
    const m = moved(box([q[0], q[1], q[2]], [q[3], q[4], q[5]]));
    return { positions: m.positions, normals: m.normals, indices: m.indices, materialId: i % 2 };
  });
  const len = Math.hypot(...sun);
  return {
    camera: { ...defaultCamera(), position: [-430, 250, 190], target: [0, 250, 190], up: [0, 0, 1], focalMm: 24, sensorMm: 36, fstop: 0, focusDist: 0, ortho: false, orthoWidth: 300 },
    materials: ([{ baseColor: [0.7, 0.68, 0.62], roughness: 0.8 }, { baseColor: [0.45, 0.5, 0.6], roughness: 0.8 }] as Partial<RsbMaterial>[]).map(material),
    meshes,
    instances: meshes.map((m, mesh) => ({ mesh, transform: at(0, 0, 0), materialId: m.materialId, flags: 0 })),
    lights: [{ ...defaultLight(), kind: 2, direction: sun.map((v) => v / len) as [number, number, number], power: 8, flags: GLOSSY, angleDeg: 0.5, color: [1, 0.95, 0.85] }],
    // A dim sky through the window and over the room: the air has something to glow with where the sun is not.
    environment: { ...defaultEnvironment(), strength: 0.08, backgroundMode: 1, backgroundColor: [0.01, 0.01, 0.012] },
    floor: { mode: 1, z: 0, color: [0.4, 0.4, 0.4] },
    render: { ...defaultRender(), width: 240, height: 180, seed: 7, pixelFilter: 0, maxDepth: 6 },
    bitmaps: [],
    volumes: [volume({ min: [-450, 0, 0], max: [450, 500, 600], sigmaT: 0.003, g: 0.6, ...haze })],
  };
}

/**
 * G16: K4's closed room (rt-core example.rs `k3_room`, `k4_window_room`): 4 x 3 m, 2.6 m high, walls 100 mm thick, lit by the daylight sky
 * alone through two windows: K4's, 1.6 x 1.2 m on its 0.8 m sill in the wall at y = -1500 with a thin pane, and a small open one, 0.5 x 0.6 m,
 * in the wall at x = -2000; a sofa, a table and a ball. With `portals` both windows are portals (src/io/rsb.ts `RsbPortal`, `u x v` into the
 * room): the environment's next-event samples go through them. Seen from a corner at eye height with a wide lens.
 */
function portalRoom(portals: boolean): RsbScene {
  const [x0, x1, y0, y1, h, t] = [-2000, 2000, -1500, 1500, 2600, 100];
  const slabs: [number[], number[], number][] = [
    [[x0 - t, y0 - t, -t], [x1 + t, y1 + t, 0], 1],
    [[x0 - t, y0 - t, h], [x1 + t, y1 + t, h + t], 0],
    [[x0 - t, y1, 0], [x1 + t, y1 + t, h], 0],
    [[x1, y0 - t, 0], [x1 + t, y1, h], 0],
    // The wall at y = -1500 round K4's window (x -800 to 800, z 800 to 2000).
    [[x0, y0 - t, 0], [-800, y0, h], 0],
    [[800, y0 - t, 0], [x1, y0, h], 0],
    [[-800, y0 - t, 0], [800, y0, 800], 0],
    [[-800, y0 - t, 2000], [800, y0, h], 0],
    // The wall at x = -2000 round the small window (y 200 to 700, z 1000 to 1600).
    [[x0 - t, y0 - t, 0], [x0, 200, h], 0],
    [[x0 - t, 700, 0], [x0, y1, h], 0],
    [[x0 - t, 200, 0], [x0, 700, 1000], 0],
    [[x0 - t, 200, 1600], [x0, 700, h], 0],
    // The sofa and the table.
    [[-900, 600, 0], [900, 1400, 700], 3],
    [[900, -300, 0], [1500, 300, 550], 4],
  ];
  const meshes = slabs.map(([lo, hi, m]) => ({ ...moved(box(lo as [number, number, number], hi as [number, number, number])), materialId: m }));
  // K4's pane: one quad facing the room in the middle of the wall's thickness.
  meshes.push({ positions: Float32Array.from([-800, y0 - 50, 800, 800, y0 - 50, 800, 800, y0 - 50, 2000, -800, y0 - 50, 2000]), normals: new Float32Array(0), indices: Uint32Array.from([0, 1, 2, 0, 2, 3]), uvs: new Float32Array(0), materialId: 2 });
  const ball = sphere(250);
  meshes.push({ ...ball, positions: ball.positions.map((v, i) => v + [-400, -300, 250][i % 3]), materialId: 5 });
  return {
    camera: { ...defaultCamera(), position: [1700, 1300, 1500], target: [-700, -1100, 600], up: [0, 0, 1], focalMm: 18, sensorMm: 36, fstop: 0, focusDist: 0, ortho: false, orthoWidth: 300 },
    materials: ([
      { baseColor: [0.85, 0.84, 0.82], roughness: 0.9 },
      { baseColor: [0.55, 0.38, 0.24], roughness: 0.45, coat: 0.6, coatRoughness: 0.15 },
      { kind: 1, baseColor: [0.96, 0.97, 0.98], roughness: 0, transmission: 1, ior: 1.5, flags: 2 },
      { baseColor: [0.25, 0.34, 0.5], roughness: 0.95 },
      { baseColor: [0.12, 0.11, 0.1], roughness: 0.2, coat: 1, coatRoughness: 0.05 },
      { baseColor: [0.95, 0.75, 0.45], metallic: 1, roughness: 0.3 },
    ] as Partial<RsbMaterial>[]).map(material),
    meshes,
    instances: meshes.map((m, mesh) => ({ mesh, transform: at(0, 0, 0), materialId: m.materialId, flags: 0 })),
    lights: [],
    environment: { ...defaultEnvironment(), kind: 2, sunAzimuthDeg: -100, sunElevationDeg: 30, floor: 0.25, strength: 0.6 },
    floor: { mode: 0, z: 0, color: [0, 0, 0] },
    render: { ...defaultRender(), width: 160, height: 120, seed: 7, pixelFilter: 0, maxDepth: 10 },
    bitmaps: [],
    ...(portals
      ? {
          portals: [
            { corner: [800, y0, 800], u: [-1600, 0, 0], v: [0, 0, 1200] },
            { corner: [x0, 700, 1000], u: [0, 0, 600], v: [0, -500, 0] },
          ],
        }
      : {}),
  };
}

/**
 * S6: a baked smoke (src/io/rsb.ts `RsbSmoke`) of `dims` voxels in a box, the density of each voxel from `f` over the box's own 0..1 coordinates, the grid
 * the engine reads from a SMOK section. Not a simulation: the checks need a field the two engines read alike, with thick and thin parts and brick edges.
 */
function smokeGrid(dims: [number, number, number], min: [number, number, number], max: [number, number, number], f: (x: number, y: number, z: number) => number, rest: Partial<RsbSmoke> = {}): RsbSmoke {
  const voxels = new Uint8Array(dims[0] * dims[1] * dims[2]);
  for (let z = 0; z < dims[2]; z++) for (let y = 0; y < dims[1]; y++) for (let x = 0; x < dims[0]; x++) voxels[x + dims[0] * (y + dims[1] * z)] = densityByte(f((x + 0.5) / dims[0], (y + 0.5) / dims[1], (z + 0.5) / dims[2]));
  return { min, max, sigmaMax: 0.03, albedo: [1, 1, 1], g: 0.4, frame: packFrame(dims, voxels), ...rest };
}

/** S6: a plume that leans, widens and breaks up as it climbs: a column of lumps about a bending axis, in a box 300 mm across and 400 high over the floor. */
const plume = (x: number, y: number, z: number): number => {
  const cx = 0.5 + 0.18 * Math.sin(z * 5) * z;
  const cy = 0.5 + 0.1 * Math.cos(z * 4) * z;
  const r2 = (x - cx) ** 2 + (y - cy) ** 2;
  const width = 0.03 + 0.09 * z;
  const lumps = 0.65 + 0.35 * Math.sin(z * 31 + x * 17) * Math.cos(y * 23 - z * 11);
  return Math.exp(-r2 / (2 * width * width)) * lumps * (1 - 0.6 * z);
};

/** O7: a generated double Gauss (core/lens-stack.ts) front-on under a strip and a soft round light, nested by priority, 40 bounces. */
function lensScene(coated: boolean): RsbScene {
  const store = createStore(createInitialState());
  addLensStack(store, buildLensStack({ prescription: 'double_gauss_normal', sizeMm: 50, coated }), 'Add lens');
  store.dispatch({ type: 'camera/frame' });
  const cam = store.get().camera.cameras[store.get().camera.active];
  const dist = cam.distance * 0.5 * (200 / 85);
  store.dispatch({ type: 'camera/set', id: store.get().camera.active, patch: { azimuth: 0, elevation: 1, focalMm: 200, distance: dist, fstop: 0, focusDistance: 0 } });
  store.dispatch({ type: 'studio/applySetup', setup: { key: libraryKey('o7'), name: 'O7', world: 'STUDIO', lights: [
    { role: 'KEY', size: 1.6, sizeY: 7, az: 24, el: 4, dist: 4.5, share: 0.6, spread: 120 },
    { role: 'FILL', shape: 'DISK', size: 3, az: 5, el: 3, dist: 5, share: 0.4, spread: 160 },
  ] } });
  return projectScene(store.get(), { width: 240, height: 180, maxSamples: 64, maxSeconds: 0, nested: true, glassLayout: true, maxDepth: 40 }).scene;
}

/** E14: an open tube about Z, its side facing in (rt-core example.rs `open_tube`). */
function openTube(radius: number, z0: number, z1: number, segments: number): { positions: Float32Array; normals: Float32Array; indices: Uint32Array } {
  const p: number[] = [];
  const n: number[] = [];
  const idx: number[] = [];
  for (let i = 0; i < segments; i++) {
    const a = (2 * Math.PI * i) / segments;
    const [c, sn] = [Math.cos(a), Math.sin(a)];
    p.push(radius * c, radius * sn, z0, radius * c, radius * sn, z1);
    n.push(-c, -sn, 0, -c, -sn, 0);
    const [u, v] = [2 * i, 2 * ((i + 1) % segments)];
    idx.push(u, v, u + 1, u + 1, v, v + 1);
  }
  return { positions: Float32Array.from(p), normals: Float32Array.from(n), indices: Uint32Array.from(idx) };
}

/** E14: a flat ring about Z at height `z`, facing up (rt-core example.rs `flat_ring`). */
function flatRing(inner: number, outer: number, z: number, segments: number): { positions: Float32Array; normals: Float32Array; indices: Uint32Array } {
  const p: number[] = [];
  const idx: number[] = [];
  for (let i = 0; i < segments; i++) {
    const a = (2 * Math.PI * i) / segments;
    const [c, sn] = [Math.cos(a), Math.sin(a)];
    p.push(inner * c, inner * sn, z, outer * c, outer * sn, z);
    const [u, v] = [2 * i, 2 * ((i + 1) % segments)];
    idx.push(u, u + 1, v + 1, u, v + 1, v);
  }
  return { positions: Float32Array.from(p), normals: Float32Array.from({ length: p.length }, (_, k) => (k % 3 === 2 ? 1 : 0)), indices: Uint32Array.from(idx) };
}

/**
 * E14: a lens stack (rt-core example.rs `e14_scene`): six clear glass elements, ellipsoids of 26 by 7.8 mm spaced 20 mm, in a black matt tube,
 * an iris plate with a 10 mm hole between the third and the fourth, a bright panel behind and a softbox in front that only the glossy rays find,
 * seen down the axis. A ray to the panel crosses twelve glass surfaces: one counter of 8 leaves the inside black.
 */
export function lensStack(render: Partial<RsbScene['render']> = {}): RsbScene {
  const unit = sphere(1);
  const panel = { positions: Float32Array.from([-60, -60, 0, 60, -60, 0, 60, 60, 0, -60, 60, 0]), normals: Float32Array.from([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]), indices: Uint32Array.from([0, 1, 2, 0, 2, 3]) };
  const meshes = [
    { ...openTube(30, 0, 130, 64), materialId: 1 },
    { ...flatRing(10, 29.5, 68, 64), materialId: 1 },
    { ...panel, materialId: 2 },
    { positions: unit.positions, normals: unit.normals, indices: unit.indices, materialId: 0 },
  ];
  const instances = [
    { mesh: 0, transform: at(0, 0, 0), materialId: 1, flags: 0 },
    { mesh: 1, transform: at(0, 0, 0), materialId: 1, flags: 0 },
    { mesh: 2, transform: at(0, 0, 0), materialId: 2, flags: 0 },
    ...Array.from({ length: 6 }, (_, k) => ({ mesh: 3, transform: [26, 0, 0, 0, 0, 26, 0, 0, 0, 0, 7.8, 18 + 20 * k], materialId: 0, flags: 0 })),
  ];
  const position: [number, number, number] = [0, 0, 400];
  const target: [number, number, number] = [0, 0, 60];
  const from: [number, number, number] = [160, -120, 330];
  const aim: [number, number, number] = [-160, 120, -260];
  const norm = Math.hypot(...aim);
  return {
    camera: { ...defaultCamera(), position, target, up: [0, 1, 0], focalMm: 120, sensorMm: 36, fstop: 0, focusDist: 0, ortho: false },
    materials: ([
      { kind: 1, transmission: 1, roughness: 0, ior: 1.5, baseColor: [1, 1, 1] },
      { baseColor: [0.03, 0.03, 0.03], roughness: 0.9, ior: 1 },
      { kind: 2, emission: [1, 1, 1], emissionPower: 3 },
    ] as Partial<RsbMaterial>[]).map(material),
    meshes,
    instances,
    lights: [light({ kind: 0, position: from, direction: [aim[0] / norm, aim[1] / norm, aim[2] / norm], up: [0, 1, 0], sizeX: 120, sizeY: 120, power: 20 })],
    environment: { ...defaultEnvironment(), strength: 0, backgroundMode: 1, backgroundColor: [0, 0, 0] },
    floor: { mode: 0, z: 0, color: [0, 0, 0] },
    render: { ...defaultRender(), width: 96, height: 96, seed: 7, pixelFilter: 0, maxDepth: 8, glassDepth: 48, ...render },
    bitmaps: [],
  };
}

export const GPU_CASES: Record<string, () => RsbScene> = {
  /** E14: the lens stack with its glass counted apart (48 events beside 8): the inside of the tube is lit. */
  lensStack: () => lensStack(),
  /** E14: the same with the clamp on: a path of glass alone is not clamped, the one that met the tube's wall is. */
  lensStackClamp: () => lensStack({ clampIndirect: 1.2 }),
  /** S5: haze through the studio: the parts, the floor and the key light, a white medium of 1.2 per metre around them (aerial perspective and the glow round the light). */
  hazeStudio: () => ({ ...base(MIXED, { lights: [{ ...KEY, power: 7 }], environment: DIM }), volumes: [volume({ sigmaT: 0.0004, g: 0.5 })] }),
  /** S5: a warm, absorbing haze, backward-scattering, thicker: the albedo and the sign of the phase function matter. */
  hazeWarm: () => ({ ...base(MIXED, { lights: [{ ...KEY, power: 7 }], environment: DIM }), volumes: [volume({ sigmaT: 0.0008, albedo: [1, 0.8, 0.55], g: -0.5 })] }),
  /** S5: the sun through a window into a hazy room: a shaft across the camera's view, the patch on the floor, the wall's shadow. */
  shaftsWindow: () => windowRoom([0.2, 0.9, -0.3], {}),
  /** S5: the same room with a blind across the window: two slats, so three shafts, and the solid between them dark. */
  shaftsBlind: () => windowRoom([0.2, 0.9, -0.3], {}, [[-3000, 0, 0, -90, 20, 3000], [90, 0, 0, 3000, 20, 3000], [-90, 0, 0, 90, 20, 140], [-90, 0, 380, 90, 20, 3000], [-90, 0, 195, 90, 20, 225], [-90, 0, 290, 90, 20, 320]]),
  /** S5: ground fog: thick at the floor, thinning out over a hand's height, around the parts; the fog is heterogeneous (delta tracking against a majorant). */
  groundFog: () => {
    const s = base(MIXED, { lights: [{ ...KEY, power: 7 }], environment: DIM });
    return { ...s, camera: { ...s.camera, position: [130, -400, 62], target: [5, -10, 42] }, volumes: [volume({ kind: 1, min: [-700, -800, 0], max: [700, 500, 400], sigmaT: 0.005, g: 0.2, height: 40 })] };
  },
  /** S5: haze and fog and glass together: a glass ball in the fog (nested media and the volumes), the key light behind. */
  hazeGlass: () => {
    const mats = [...MIXED, { kind: 1, transmission: 1, roughness: 0, ior: 1.5, baseColor: [0.9, 0.95, 1] } as Partial<RsbMaterial>];
    const s = base(mats, { lights: [{ ...KEY, power: 7 }], environment: DIM });
    const withGlass = { ...s, instances: s.instances!.map((i, k) => (k === 3 ? { ...i, materialId: 4 } : i)) };
    return { ...withGlass, volumes: [volume({ sigmaT: 0.0008 }), volume({ kind: 1, min: [-700, -800, 0], max: [700, 500, 400], sigmaT: 0.008, height: 60 })] };
  },
  /** S6: a soft blob of smoke through the studio (a grid with partial bricks: 36 x 40 x 44 voxels), the key light on it: the grid, the walk over its bricks, delta and ratio tracking. */
  smokeBlob: () => ({
    ...base(MIXED, { lights: [{ ...KEY, power: 7 }], environment: DIM }),
    smoke: [smokeGrid([36, 40, 44], [-150, -150, 0], [150, 150, 300], (x, y, z) => Math.exp(-((x - 0.5) ** 2 + (y - 0.5) ** 2 + (z - 0.45) ** 2) * 18))],
  }),
  /** S6: the plume, grey, a little forward glow of its own, seen from the side among the parts. */
  smokePlume: () => {
    const s = base(MIXED, { lights: [{ ...KEY, power: 7 }], environment: DIM });
    return { ...s, camera: { ...s.camera, position: [0, -520, 180], target: [0, 0, 160] }, smoke: [smokeGrid([48, 48, 64], [-150, -150, 0], [150, 150, 400], plume, { sigmaMax: 0.05, albedo: [0.82, 0.82, 0.86], g: 0.5 })] };
  },
  /** S6: a wall of smoke whose face is on a wall of bricks (a density of 0.8 from voxel 16 of 32, a brick edge) with the key light across it: a step of density a majorant that forgot its neighbours would cut. */
  smokeSlab: () => {
    const s = base(MIXED, { lights: [{ ...KEY, power: 7 }], environment: DIM });
    return { ...s, camera: { ...s.camera, position: [-60, -420, 170], target: [60, 0, 120] }, smoke: [smokeGrid([32, 32, 32], [-160, -160, 0], [160, 160, 320], (x) => (x > 0.5 ? 0.8 : 0), { sigmaMax: 0.02 })] };
  },
  /** S6: smoke and haze together (the grid and a uniform volume in one free flight) round a glass ball. */
  smokeHazeGlass: () => {
    const mats = [...MIXED, { kind: 1, transmission: 1, roughness: 0, ior: 1.5, baseColor: [0.9, 0.95, 1] } as Partial<RsbMaterial>];
    const s = base(mats, { lights: [{ ...KEY, power: 7 }], environment: DIM });
    const withGlass = { ...s, instances: s.instances!.map((i, k) => (k === 3 ? { ...i, materialId: 4 } : i)) };
    return { ...withGlass, volumes: [volume({ sigmaT: 0.0003 })], smoke: [smokeGrid([40, 40, 40], [-200, -200, 0], [200, 200, 400], (x, y, z) => Math.exp(-((x - 0.5) ** 2 + (y - 0.5) ** 2 + (z - 0.4) ** 2) * 10), { albedo: [1, 0.9, 0.8], g: -0.3 })] };
  },
  /** S8: a patch of coarse fur on the floor in front of the parts (6,400 strands, 25,600 segments): the curves, the BVH among triangles, the fibre's lobes, the strands' shadows. */
  furPatch: () => {
    const s = base(MIXED, { lights: [{ ...KEY, power: 6 }], environment: DIM });
    return furOn({ ...s, camera: { ...s.camera, position: [60, -330, 120], target: [0, -140, 5] } }, { density: 40, limit: 20000, lengthMm: 10, radiusMm: 0.25, seed: 4 }, [0, -150], [160, 100]);
  },
  /** S8: stiff upright strands seen from straight above: a ray along a strand's axis meets only its end caps. */
  furTips: () => {
    const s = base(MIXED, { lights: [{ ...KEY, power: 6 }], environment: DIM });
    return furOn({ ...s, camera: { ...s.camera, position: [0, -150.01, 300], target: [0, -150, 5], up: [0, 1, 0], focalMm: 100 } }, { density: 8, limit: 2000, lengthMm: 1.5, radiusMm: 0.8, taper: 0, detail: 3, lay: 0, messy: 0, stiffness: 1, curl: 0, clump: 0, lengthVar: 0, seed: 6 }, [0, -150], [60, 45]);
  },
  /** S8: fur filling the view (the camera close over a long patch): every path meets strands, several times, and they shade each other (84,000 segments). */
  furFull: () => {
    const s = base(MIXED, { lights: [{ ...KEY, power: 6 }], environment: DIM });
    return furOn({ ...s, camera: { ...s.camera, position: [0, -110, 60], target: [0, -20, 4] } }, { density: 60, limit: 40000, lengthMm: 12, radiusMm: 0.2, lay: 0.6, seed: 9 }, [0, -20], [220, 160]);
  },
  /** S8: fair, glossy hair lit from behind: the light goes through the fibre (the TT lobe) and comes out the camera's side. */
  furBehind: () => {
    const back = light({ kind: 0, position: [0, 220, 110], direction: [0, -0.9, -0.4], up: [0, 0, 1], sizeX: 260, sizeY: 160, power: 9 });
    const s = base(MIXED, { lights: [back], environment: DIM });
    return furOn({ ...s, camera: { ...s.camera, position: [0, -300, 70], target: [0, 0, 12] } }, { density: 50, limit: 20000, lengthMm: 24, radiusMm: 0.16, lay: 0.3, stiffness: 0.6, color: [0.75, 0.6, 0.35], shine: 0.7, seed: 2 }, [0, 0], [150, 90]);
  },
  /** S1: ten thousand pebbles lying on the floor around the parts (one mesh, ten thousand poses: the card keeps the mesh's BVH once and a BVH over the pebbles). */
  scatterPebbles: () => scattered({ ...base(MIXED), camera: { ...base(MIXED).camera, position: [0, -230, 150], target: [0, -10, 5] } }, blob(), 3, pebblePoses(10000, 7, [105, 85], 2.2)),
  /** S1: two thousand leaves on the large ball, each turned to its surface and spun about its normal. */
  scatterLeaves: () => scattered({ ...base(MIXED), camera: { ...base(MIXED).camera, position: [105, -190, 90], target: [72, -70, 30] } }, leaf(), 0, leafPoses(2000, 11, 11)),
  /** S1: scattered and ordinary geometry together: pebbles of two materials (a matt one and a metal), leaves on the ball, and a glass ball that refracts them. */
  scatterMix: () => {
    const mats = [...MIXED, { kind: 1, transmission: 1, roughness: 0, ior: 1.5, baseColor: [0.9, 0.95, 1] } as Partial<RsbMaterial>];
    const s = base(mats);
    const withGlass = { ...s, instances: s.instances!.map((i, k) => (k === 3 ? { ...i, materialId: 4 } : i)) };
    const a = scattered({ ...withGlass, camera: { ...s.camera, position: [40, -300, 150], target: [20, -20, 20] } }, blob(), 3, pebblePoses(3000, 3, [150, 100], 2.6));
    const b = scattered(a, blob(8, 5), 1, pebblePoses(1500, 5, [150, 100], 2));
    return scattered(b, leaf(), 0, leafPoses(1200, 9, 9));
  },
  /** G19: scattered copies with rounded edges, from close: boxes and cut tubes, each stretched and turned its own way (the radius is in the world's millimetres), a box mirrored, and leaves (a mesh whose edges are open) in a bevelled material. */
  scatterBevel: () => {
    const s = base([{ ...RED, bevelMm: 1.6, roughness: 0.25 }, { baseColor: [0.9, 0.62, 0.25], metallic: 1, roughness: 0.3, bevelMm: 1.2 }, WHITE, { ...WHITE, bevelMm: 0.8 }]);
    const near = { ...s, camera: { ...s.camera, position: [30, -290, 150] as [number, number, number], target: [22, -80, 14] as [number, number, number] } };
    const r = stream(21);
    const spread = (n: number, size: number, flip = false): RsbScatter['poses'] =>
      Array.from({ length: n }, () => ({ position: [(2 * r() - 1) * 85, -85 + (2 * r() - 1) * 45, 4 + 5 * r()], rotation: randomTurn(r), scale: [size * (0.8 + 0.6 * r()) * (flip ? -1 : 1), size * (0.6 + 0.5 * r()), size * (0.5 + 0.5 * r())] }));
    const cube = moved(box([-0.5, -0.5, -0.5], [0.5, 0.5, 0.5]));
    const a = scattered(near, cube, 0, spread(90, 13));
    const b = scattered(a, cube, 1, spread(50, 12, true));
    return scattered(b, leaf(), 3, leafPoses(300, 11, 14));
  },
  /** G19: scattered copies in a worn material (its program reads the part's sharp edges and how it bends), and in steps coloured by their edges and inner corners, without a bevel (it is the program that asks for them). */
  scatterWorn: () => {
    const s = staged([
      { kind: 'BOX', params: { width: 34, depth: 34, height: 34 }, at: [-60, 0, 17], material: 'ABS_GLOSS', wear: WORN },
      { kind: 'STEPS', params: { width: 34, depth: 34, height: 30, steps: 3 }, at: [60, 0, 15], turn: [0, 0, 215], material: 'ABS_MATTE', graph: output('edged'), bevelMm: 0 },
      { kind: 'BOX', params: { width: 230, depth: 150, height: 4 }, at: [0, 0, 2], material: 'ABS_MATTE' },
    ]);
    const r = stream(5);
    const spread = (n: number): RsbScatter['poses'] => Array.from({ length: n }, () => ({ position: [(2 * r() - 1) * 100, (2 * r() - 1) * 65, 12 + 10 * r()], rotation: randomTurn(r), scale: [0.5 + 0.4 * r(), 0.5 + 0.3 * r(), 0.5 + 0.3 * r()] }));
    const own = (k: number) => ({ mesh: s.instances![k].mesh, materialId: s.instances![k].materialId, flags: 0, poses: spread(24) });
    return { ...s, scatter: [own(0), own(1)] };
  },
  /** G19: rounded edges on parts that move: the box and the cylinder of `bevel` turn and the thin wall slides, one of them growing as it goes (the radius is the opening's). */
  motionBevel: () => {
    const s = base([{ ...RED, bevelMm: 6, roughness: 0.25 }, { baseColor: [0.9, 0.62, 0.25], metallic: 1, roughness: 0.3, bevelMm: 5 }, { ...WHITE, bevelMm: 6 }, WHITE]);
    const wall = moved(box([-30, -2, 0], [30, 2, 60]));
    s.meshes[2] = { ...s.meshes[2], positions: wall.positions, normals: wall.normals, indices: wall.indices };
    s.instances![2].transform = at(96, -60, 0.2);
    const out = stirred(s, [0.35, 0.2, 0.3]);
    const grown = out.motion!.instances[0].transform;
    [0, 4, 8].forEach((r) => (grown[r + 2] *= 1.25));
    return out;
  },
  /** G19: images on parts that move: by coordinates, a box, a cylinder and a sphere projection, with their normal maps; each is read where the part is at the path's time. */
  motionImages: () => stirred(GPU_CASES.images(), [0.5, 0.6, 0.7, 0.9]),
  /** G19: labels on parts that move, one over a bevel, one on a part stretched and turned. */
  motionLabels: () => stirred(GPU_CASES.labels(), [0.3, 0.5, 0.4]),
  /** G19: parts that move and light passes through where an image or a program cuts them: the shadow rays read them at the path's time too. */
  motionCutouts: () => stirred(GPU_CASES.cutouts(), [0.5, 0.6, 0.7]),
  /** G19: node materials on parts that move: wear (sharp edges, dirt where another part is near, dust on what faces up), wood, cloth, an image through a mapping. */
  motionPrograms: () =>
    stirred(
      staged([
        { kind: 'BOX', params: { width: 80, depth: 70, height: 60 }, at: [-100, 20, 30], turn: [0, 0, 20], material: 'ALU_ANOD', wear: WORN },
        { kind: 'CYLINDER', params: { radius: 34, height: 80 }, at: [0, 30, 40], material: 'OAK', wear: WORN },
        { kind: 'CYLINDER', params: { radius: 31, height: 93 }, at: [90, 30, 46.5], material: 'ABS_GLOSS', graph: example('PLASTIC_LABEL') },
        { kind: 'BOX', params: { width: 90, depth: 60, height: 36 }, at: [-50, -80, 18], turn: [0, 0, -15], material: 'PINE' },
        { kind: 'BOX', params: { width: 70, depth: 60, height: 40 }, at: [60, -80, 20], turn: [0, 0, 10], material: 'DENIM' },
      ]),
      [0.4, 0.6, 0.6, 0.35, 0.45],
    ),
  /** N5: both at once: the box turns while the camera moves (the clocks of the parts and of the camera must agree: a camera whose time ran the other way would give another picture). */
  motionBoth: () => moving(base(MIXED), (s) => ({ cameraClose: { position: [s.camera.position[0] + 110, s.camera.position[1] + 20, s.camera.position[2]], target: [s.camera.target[0] + 30, s.camera.target[1], s.camera.target[2]], up: [0, 0, 1] }, instances: [{ instance: 0, transform: turned(0.9, 0, 0, 0.2) }, { instance: 2, transform: s.instances![2].transform.map((v, k) => (k === 3 ? v + 60 : v)) }] })),
  /** N5: the same scene with nothing moving: the picture the blurred ones are shown against (tools/n5-sheet.mjs). */
  motionSharp: () => base(MIXED),
  /** N5: the box turns 52 degrees while the shutter is open (a spinning part: its corners blur into arcs). */
  motionSpin: () => moving(base(MIXED), () => ({ instances: [{ instance: 0, transform: turned(0.9, 0, 0, 0.2) }] })),
  /** N5: the large ball slides 90 mm to the right and 40 mm back while the shutter is open (a part translating: a streak). */
  motionSlide: () => moving(base(MIXED), (s) => ({ instances: [{ instance: 2, transform: s.instances![2].transform.map((v, k) => (k === 3 ? v + 90 : k === 7 ? v + 40 : v)) }] })),
  /** N5: the camera moves 90 mm to the right and turns to the right while the shutter is open (the background and the floor blur; the parts too). */
  motionCamera: () => moving(base(MIXED), (s) => ({ cameraClose: { position: [s.camera.position[0] + 90, s.camera.position[1], s.camera.position[2]], target: [s.camera.target[0] + 30, s.camera.target[1], s.camera.target[2]], up: [0, 0, 1] }, instances: [] })),
  /** L8: the same scene with the key light as it was (no weights, no link): the picture the linked one is shown against (tools/l8-sheet.mjs). */
  linkNone: () => base(MIXED, { lights: [{ ...KEY, power: 6 }], environment: { ...defaultEnvironment(), strength: 0.15 } }),
  /** L8: the key light's diffuse weight at 0 (only its highlights stay), and its specular weight at 0 (only the matte body), on plastics, a coat and a metal. */
  linkNoDiffuse: () => keyed([RED, { baseColor: [0.9, 0.7, 0.3], metallic: 1, roughness: 0.45 }, { baseColor: [0.1, 0.2, 0.5], roughness: 0.2, coat: 1, coatRoughness: 0.3 }, WHITE], { diffuse: 0, specular: 1 }, { lights: [{ ...KEY, power: 6, sizeX: 420, sizeY: 320, link: { diffuse: 0, specular: 1 } }] }),
  linkNoSpecular: () => keyed([RED, { baseColor: [0.9, 0.7, 0.3], metallic: 1, roughness: 0.3 }, { baseColor: [0.1, 0.2, 0.5], roughness: 0.2, coat: 1, coatRoughness: 0.05 }, WHITE], { diffuse: 1, specular: 0 }),
  /** L8: both weights between, and a glass ball that the specular weight takes the light through. */
  linkHalves: () => keyed([RED, { baseColor: [0.9, 0.62, 0.25], metallic: 1, roughness: 0.3 }, { kind: 1, transmission: 1, roughness: 0, ior: 1.5, baseColor: [0.9, 0.95, 1] }, WHITE], { diffuse: 0.4, specular: 0.15 }),
  /** L8: the key light lights only the cylinder and the small ball (the floor, the box and the large ball get the world's light alone). */
  linkPart: () => keyed(MIXED, { diffuse: 1, specular: 1, lit: { include: true, ids: [1, 3] } }),
  /** L8: the key light lights all but the cylinder and the floor; and the cylinder is the one part that does not cast its shadow (the other balls and the box do). */
  linkExcept: () => keyed(MIXED, { diffuse: 1, specular: 1, lit: { include: false, ids: [1, 0xffffffff] } }),
  linkShadow: () => keyed(MIXED, { diffuse: 1, specular: 1, shadow: { include: false, ids: [1] } }),
  linkShadowOnly: () => keyed(MIXED, { diffuse: 1, specular: 1, shadow: { include: true, ids: [2, 0xffffffff] } }),
  /** L11: the sheet's wall under a bare spot (the picture the gobo and the hot centre are shown against, tools/l11-sheet.mjs). */
  wallPlain: () => wall(undefined, 20, 56),
  /** L11: the same spot with a window as its gobo: the panes fall on the wall behind the parts. */
  wallGobo: () => wall({ edge: 0, hot: 0, barnDeg: 0, barnSoft: 0, gridDeg: 0, gobo: { image: 0, fovDeg: 80, depth: 0, rotationDeg: -8, blur: 0.08 } }, 12, 80),
  /** L11: the same spot with a hot centre: a pool of light on the wall that falls away to its rim. */
  wallHot: () => wall({ edge: 0, hot: 1, barnDeg: 0, barnSoft: 0, gridDeg: 0 }, 20, 56),
  /** L11: the key as a spot with a gobo, turned by 20 degrees and softened a little: the pattern falls on the floor, the box and the balls. */
  goboSpot: () => shaped({ kind: 4, sizeX: 36, sizeY: 36, power: 40, spreadDeg: 52, angleDeg: 0 }, { edge: 0, hot: 0, barnDeg: 0, barnSoft: 0, gridDeg: 0, gobo: { image: 0, fovDeg: 52, depth: 0, rotationDeg: 20, blur: 0.12 } }),
  /** L11: the same spot with a hot centre alone: the cone's rim dimmed. */
  hotSpot: () => shaped({ kind: 4, sizeX: 36, sizeY: 36, power: 40, spreadDeg: 70, angleDeg: 6 }, { edge: 0, hot: 0.7, barnDeg: 0, barnSoft: 0, gridDeg: 0 }),
  /** L11: the key as a big panel with a gobo a little in front of it (depth 2): the pattern is soft, as a panel's penumbra makes it. */
  goboPanel: () => shaped({ sizeX: 120, sizeY: 90, power: 6 }, { edge: 0, hot: 0, barnDeg: 0, barnSoft: 0, gridDeg: 0, gobo: { image: 0, fovDeg: 60, depth: 0.7, rotationDeg: 0, blur: 0 } }),
  /** L11: the key panel with a feather, a hot centre, barn doors and a grid: a beam of its own. */
  profilePanel: () => shaped({ sizeX: 300, sizeY: 220, power: 9 } as Partial<RsbLight>, { edge: 0.35, hot: 0.6, barnDeg: 50, barnSoft: 0.4, gridDeg: 75 }),
  /** L11: the same profile on a disk the camera sees (the profile shows on the panel itself, through the clear field). */
  profileDisk: () => shaped({ kind: 1, sizeX: 260, sizeY: 260, power: 9, flags: GLOSSY | CAMERA | CLEAR_FIELD }, { edge: 0.2, hot: 0.5, barnDeg: 0, barnSoft: 0, gridDeg: 60 }),
  /** L11: a rim light from behind and a flag between it and the parts: geometry hidden to the camera that blocks the rim on one side, a flagged rim. */
  flagRim: () => flagged(4),
  flagSeen: () => flagged(0),
  /** L11: the same rim light without the flag: the picture the flagged one is shown against (tools/l11-sheet.mjs). */
  flagNone: () => {
    const s = flagged(4);
    s.meshes.pop();
    s.instances!.pop();
    return s;
  },
  /** L1: a panel behind the parts that the camera sees (BACKLIT): a soft disc, its rim well inside the frame, seen through a glass ball too. */
  clearBacklit: () =>
    clearField([{ kind: 1, transmission: 1, roughness: 0, ior: 1.5, baseColor: [0.9, 0.95, 1] }, RED, { baseColor: [0.9, 0.7, 0.3], metallic: 1, roughness: 0.3 }, WHITE], { position: [0, 330, 50], direction: [0, -1, 0], sizeX: 620, sizeY: 480, power: 3 }),
  /** L1: a small, very powerful disk behind the part (ECLIPSE): its radiance is above the bound the camera sees. */
  clearEclipse: () => clearField([WHITE, RED, { kind: 1, transmission: 1, roughness: 0, ior: 1.5, baseColor: [1, 1, 1] }, WHITE], { kind: 1, position: [10, 300, 60], direction: [0, -1, 0], sizeX: 150, sizeY: 150, power: 6 }),
  /** L1: a soft box in frame seen at a grazing angle (about 76 degrees from its normal): the disc narrows, dims and stays soft. */
  clearGrazing: () => clearField(MIXED, { position: [-250, 60, 90], direction: [0.917, 0.401, 0], sizeX: 420, sizeY: 300, power: 3 }),
  /** M4: the metals of the catalogue by the artist-friendly conductor Fresnel, under a soft box, with grazing views. */
  metalGold: () => metalCase('GOLD'),
  metalCopper: () => metalCase('COPPER'),
  metalAluminium: () => metalCase('ALUMINIUM'),
  metalChrome: () => metalCase('CHROMIUM'),
  metalTitanium: () => metalCase('TITANIUM'),
  /** M4: the same through the shader's own per-point surface (a material with a block: a hair under full opacity), as a textured or programmed metal gets. */
  metalPoint: () => {
    const s = metalCase('COPPER');
    return { ...s, materials: s.materials.map((m) => ({ ...m, opacity: 0.9999 })) };
  },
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
  /** G11: a front glass under an orthographic camera (it has a pane, though no lens): the pane's drops cross the parallel rays. */
  dropsOrtho: () => {
    const s = base(MIXED, { floor: { mode: 0, z: 0, color: [0, 0, 0] } }, { width: 200, height: 200 });
    return { ...s, camera: { ...s.camera, ortho: true, orthoWidth: 230, glass: glassToRsb({ on: true, drops: 0.3, dropSizeMm: 14, dust: 0.1, seed: 4, distanceMm: 40 }) } };
  },
  /** G11: a macro lens with a floating focus, close up: the gaps that move to focus, a magnification of the lens at its near state. */
  tracedMacro: () => tracedScene('macro_floating', 4, 100, {}, [0, -330, 70], 0.03),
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
  /** G4: an HDRI, turned, seen through the exterior factor; the world is all the light. */
  hdri: () => {
    const s = base(MIXED, { lights: [], environment: { ...defaultEnvironment(), kind: 3, hdriMap: 0, strength: 1.3, rotationDeg: 40 }, bitmaps: [{ format: 16, width: 0, height: 0, data: hdrFile(256, 128, ROOM) }] });
    return { ...s, camera: { ...s.camera, exterior: 0.6, focalMm: 24 } };
  },
  /** G4: the sky of a low sun, with its sun light. */
  sky: () => {
    const s = base(MIXED, { lights: [light({ kind: 2, direction: [0.6, 0.5, -0.45], angleDeg: 0.53, power: 1.5, color: [1, 0.85, 0.7], flags: GLOSSY | CAMERA })], environment: { ...defaultEnvironment(), kind: 2, strength: 1, sunAzimuthDeg: -140, sunElevationDeg: 30, skyTurbidity: 4 } });
    return { ...s, camera: { ...s.camera, focalMm: 24 } };
  },
  /**
   * W1: a small hot pin on chrome: a 6 degree disc one and a half stops up over a studio dome (no lights), seen in the polished box, cylinder and balls; and a
   * second, a quarter as bright and four times as wide, on the other side, turned with the environment. No floor: with one, the pin's light would reach it
   * only through the chrome (a caustic that both engines estimate with enormous noise, and that says nothing of the pins).
   */
  pinHot: () =>
    base([CHROME, CHROME, { ...CHROME, baseColor: [0.9, 0.55, 0.35] }, CHROME], {
      lights: [],
      floor: { mode: 0, z: 0, color: [0, 0, 0] },
      environment: {
        ...defaultEnvironment(),
        strength: 0.8,
        rotationDeg: 25,
        pins: [
          { shape: 0, azDeg: 70, elDeg: 32, size: [6, 0], feather: 0.25, stops: 1.5, color: [1.05, 0.98, 0.85] },
          { shape: 0, azDeg: -110, elDeg: 20, size: [8, 0], feather: 0.6, stops: 2, color: [0.8, 0.9, 1.1] },
        ],
      },
    }),
  /**
   * W1: a large soft strip on a glossy part: a 110 by 16 degree strip over the product and a disc behind it, over a dim dome (no lights), on satin metal and
   * glossy paint and the white floor, whose lobes catch them: the pins as light, not as reflection only.
   */
  pinStrip: () =>
    base([{ baseColor: [0.9, 0.62, 0.25], metallic: 1, roughness: 0.28 }, { baseColor: [0.1, 0.2, 0.5], roughness: 0.2, coat: 1, coatRoughness: 0.08 }, WHITE, { baseColor: [0.8, 0.8, 0.82], metallic: 1, roughness: 0.4 }], {
      lights: [],
      environment: {
        ...defaultEnvironment(),
        strength: 0.4,
        pins: [
          { shape: 1, azDeg: 20, elDeg: 55, size: [110, 16], feather: 0.6, stops: 1.5, color: [1, 1, 1] },
          { shape: 0, azDeg: 160, elDeg: 40, size: [14, 0], feather: 0.4, stops: 0.5, color: [1.1, 0.95, 0.8] },
        ],
      },
    }),
  /** G4: a background image that fills the picture, its frame a part of it, under a catcher; a wide HDRI lights. */
  plate: () =>
    base(MIXED, {
      lights: [],
      floor: { mode: 2, z: 0, color: [0.5, 0.5, 0.5] },
      environment: { ...defaultEnvironment(), kind: 3, hdriMap: 1, backgroundMode: 3, backplateMap: 0, backplateFit: 0, backplateRect: [0.1, 0.05, 0.9, 0.95] },
      bitmaps: [plateImage(90, 120), { format: 16, width: 0, height: 0, data: hdrFile(1030, 515, ROOM) }],
    }),
  /** G4: the whole background image, the background colour on its sides. */
  fit: () => base(MIXED, { floor: { mode: 0, z: 0, color: [0, 0, 0] }, environment: { ...defaultEnvironment(), backgroundMode: 3, backgroundColor: [0.3, 0.1, 0.2], backplateMap: 0, backplateFit: 1 }, bitmaps: [plateImage(90, 120)] }),
  /** G4: parts that emit: a ball and a box sampled as lights (turned and scaled), and a cylinder that is not. */
  emitters: () => {
    const s = base([{ kind: 2, flags: 1, emission: [1, 0.6, 0.3], emissionPower: 3 }, { kind: 2, flags: 0, emission: [0.2, 0.5, 1], emissionPower: 0.4 }, WHITE, { kind: 2, flags: 1, emission: [0.5, 1, 0.6], emissionPower: 6 }], { lights: [], environment: { ...defaultEnvironment(), strength: 0.3 } });
    s.instances![0].transform = [0.5, 0.3, 0, -20, -0.2, 0.6, 0, 60, 0, 0, 1.5, 0.2];
    s.instances![1].transform = at(40, 40, 0.2);
    return s;
  },
  /** G5: the slots and the projections: the mesh's own coordinates with a turn (colour, roughness), a cylinder (colour, metal), a sphere with a normal map, a box projection with a height. */
  images: () =>
    pictured([
      { ...WHITE, textures: textures({ 0: { image: 0, rotationDeg: 25, repeat: [1.5, 1.2], offset: [0.1, 0.3] }, 1: { image: 1, uvSet: 1, flags: 1 } }) },
      { baseColor: [0.9, 0.8, 0.6], roughness: 0.35, metallic: 1, coat: 0.5, textures: textures({ 0: { image: 0, projection: 3, sizeMm: 60, wrap: 2 }, 2: { image: 1, projection: 3, sizeMm: 80, channel: 0 } }) },
      { ...RED, roughness: 0.3, textures: textures({ 0: { image: 0, projection: 4, sizeMm: 90 }, 3: { image: 2, projection: 4, sizeMm: 40, strength: 0.9, repeat: [4, 3] } }) },
      { baseColor: [0.7, 0.7, 0.75], roughness: 0.25, textures: textures({ 0: { image: 0, projection: 1, sizeMm: 30 }, 3: { image: 3, projection: 1, sizeMm: 30, flags: 4, strength: 1.2 } }) },
    ]),
  /** G5: the level of detail: lines finer than a pixel, seen straight, at a slant and in a mirror; a planar projection held at its edges. */
  mipmaps: () => {
    const lines = { ...WHITE, textures: textures({ 0: { image: 5, projection: 1, sizeMm: 45 } }) };
    return pictured([lines, { baseColor: [0.95, 0.95, 0.95], metallic: 1, roughness: 0.05, anisotropy: 0.4, textures: textures({ 1: { image: 1, projection: 3, sizeMm: 50 } }) }, { baseColor: [0.9, 0.9, 0.9], metallic: 1, roughness: 0 }, { ...WHITE, textures: textures({ 0: { image: 0, projection: 2, axis: 1, sizeMm: 25, wrap: 1 } }) }]);
  },
  /** G5: labels: two over each other on a box, with a coat and a paper edge; one around a metal cylinder; one on a bevelled, turned and scaled part. */
  labels: () => {
    const s = pictured([
      { ...RED, bevelMm: 4, textures: textures({}, { labels: [label({ origin: [-12, -45, 20], relief: 1, coat: 0.8, roughness: 0.2 }), label({ origin: [14, -45, 16], u: [0.8, 0, 0.6], v: [-0.6, 0, 0.8], relief: 0.5 })] }) },
      { baseColor: [0.95, 0.8, 0.5], metallic: 1, roughness: 0.2, textures: textures({}, { labels: [label({ origin: [0, -30, 40], widthMm: 55, heightMm: 36, depthMm: 40, roughness: 0.6 })] }) },
      { ...WHITE, textures: textures({}, { labels: [label({ origin: [0, 0, 0], u: [0.8, 0.6, 0], v: [0, 0, 1], normal: [0.6, -0.8, 0], depthMm: 100 })] }) },
    ]);
    s.instances![0].transform = [0.9, -0.2, 0, 0, 0.25, 1.1, 0, 0, 0, 0, 1.2, 0.2];
    return s;
  },
  /** G5: what is not all there, and its shadow: an opacity, an alpha image that cuts, one that thins, over a floor and under a soft box, a spot and the world. */
  cutouts: () =>
    pictured(
      [
        { ...RED, opacity: 0.4 },
        { ...WHITE, textures: textures({ 4: { image: 1, projection: 3, sizeMm: 60, flags: 2, cutoff: 0.7 } }) },
        { ...WHITE, baseColor: [0.2, 0.5, 0.8], textures: textures({ 4: { image: 1, projection: 1, sizeMm: 40, channel: 4 } }) },
      ],
      { lights: [{ ...KEY, flags: GLOSSY | CAMERA }, light({ kind: 4, position: [0, -260, 260], direction: [0, 0.7, -0.71], sizeX: 40, spreadDeg: 60, angleDeg: 8, power: 3 })] },
    ),
  /** G5: the same over the shadow catcher, cut out, with an image that glows and an emitter whose image makes it vary. */
  glowing: () =>
    pictured(
      [
        { ...RED, textures: textures({ 5: { image: 0, strength: 1.5, sizeMm: 40 } }, { emissionTint: [1, 0.6, 0.3] }) },
        { kind: 2, flags: 1, emission: [1, 1, 1], emissionPower: 2, textures: textures({ 0: { image: 0, projection: 3, sizeMm: 70 } }) },
        { ...WHITE, opacity: 0.5 },
      ],
      { floor: { mode: 2, z: 0, color: [0.5, 0.5, 0.5] }, environment: { ...defaultEnvironment(), backgroundMode: 1, backgroundColor: [0.4, 0.4, 0.4] } },
    ),
  /** G6: clear glass, a tinted block that absorbs, a thin wall around nothing, a frosted ball. */
  glass: () =>
    base([
      { kind: 1, transmission: 1, roughness: 0, ior: 1.52, baseColor: [0.4, 0.75, 0.6], absorptionMm: 40 },
      { kind: 1, transmission: 1, roughness: 0, ior: 1.5, flags: 2, baseColor: [0.95, 0.7, 0.4] },
      { kind: 1, transmission: 1, roughness: 0, ior: 1.52, baseColor: [1, 1, 1] },
      { kind: 1, transmission: 1, roughness: 0.45, ior: 1.5, baseColor: [0.8, 0.9, 1] },
    ], { lights: [{ ...KEY, sizeX: 400, sizeY: 300 }] }),
  /** G6: the rest of it: half clear plastic with a coat, a crystal that disperses, frosted thin walls, an index that matches the air; a part wound the other way and a mirrored one; cut out over the catcher. */
  glasses: () => {
    const s = base(
      [
        { baseColor: [0.8, 0.3, 0.2], transmission: 0.6, roughness: 0.2, ior: 1.46, coat: 1, coatRoughness: 0.1 },
        { kind: 1, transmission: 1, roughness: 0.3, ior: 1.5, flags: 2, coat: 0.5, baseColor: [0.7, 0.8, 0.95] },
        { kind: 1, transmission: 1, roughness: 0, ior: 1.7, abbe: 25, baseColor: [1, 1, 1] },
        { kind: 1, transmission: 1, roughness: 0.6, anisotropy: 0.5, ior: 1.5, absorptionMm: 20, baseColor: [0.9, 0.7, 0.5], opacity: 0.8 },
      ],
      { lights: [{ ...KEY, sizeX: 500, sizeY: 400 }], floor: { mode: 2, z: 0, color: [0.5, 0.5, 0.5] }, environment: { ...defaultEnvironment(), backgroundMode: 1, backgroundColor: [0.3, 0.35, 0.4] } },
    );
    const m = s.meshes[2];
    // The same ball wound inwards, its normals still outwards.
    s.meshes[2] = { ...m, indices: Array.from(m.indices, (_, i) => m.indices[i % 3 === 1 ? i + 1 : i % 3 === 2 ? i - 1 : i]) };
    s.instances![0].transform = [-1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0.2];
    return s;
  },
  /** G6: glass with images: a label on a bottle of glass, an alpha that cuts it, a colour on a thin wall and its shadow, a metal whose image uncovers glass; bevels. */
  bottle: () =>
    pictured(
      [
        { kind: 1, transmission: 1, roughness: 0.02, ior: 1.5, absorptionMm: 60, baseColor: [0.7, 0.85, 0.8], bevelMm: 3, textures: textures({}, { labels: [label({ origin: [0, -45, 20], relief: 1 })] }) },
        { kind: 1, transmission: 1, roughness: 0, ior: 1.5, flags: 2, baseColor: [1, 1, 1], textures: textures({ 0: { image: 0, projection: 3, sizeMm: 80 } }, { labels: [label({ origin: [0, -30, 40], widthMm: 40, heightMm: 26, depthMm: 40 })] }) },
        { baseColor: [0.9, 0.8, 0.6], metallic: 1, transmission: 1, roughness: 0.15, ior: 1.5, textures: textures({ 2: { image: 1, projection: 1, sizeMm: 50 } }) },
        { kind: 1, transmission: 1, roughness: 0.3, ior: 1.5, absorptionMm: 20, baseColor: [0.4, 0.5, 0.9], textures: textures({ 1: { image: 1, projection: 1, sizeMm: 40 }, 3: { image: 3, projection: 1, sizeMm: 30, flags: 4, strength: 0.8 } }) },
      ],
      { lights: [{ ...KEY, sizeX: 500, sizeY: 400 }] },
    ),
  /** G7: the catalogue's three tyres, node materials: noises, a ramp, a bump, the part's edges and hollows. */
  tyres: () =>
    staged([
      { kind: 'TORUS', params: { radius: 60, tube: 26 }, at: [-150, 0, 86], turn: [90, 0, 20], material: 'TYRE_NEW' },
      { kind: 'BOX', params: { width: 110, depth: 80, height: 70 }, at: [0, 0, 35], turn: [0, 0, 25], material: 'TYRE_USED', bevelMm: 4 },
      { kind: 'CYLINDER', params: { radius: 45, height: 90 }, at: [140, -10, 45], material: 'TYRE_OLD' },
      { kind: 'SPHERE', params: { radius: 30 }, at: [40, -110, 30], material: 'TYRE_OLD' },
    ]),
  /** G7 (E7b): wear with everything on: edges modelled round, dirt where a part stands on another, dust on what faces up. */
  worn: () =>
    staged([
      { kind: 'BOX', params: { width: 200, depth: 150, height: 30 }, at: [0, 0, 15], material: 'ABS_GLOSS', wear: WORN },
      { kind: 'CYLINDER', params: { radius: 35, height: 80 }, at: [-40, 10, 70], material: 'COPPER', wear: WORN },
      { kind: 'BOX', params: { width: 50, depth: 50, height: 60 }, at: [55, -20, 60], turn: [0, 0, 30], material: 'ALU_ANOD', wear: WORN },
      { kind: 'SPHERE', params: { radius: 28 }, at: [10, -95, 28], material: 'CHROME', wear: { ...WORN, amount: 0.6 } },
    ]),
  /** G7: the editor's examples: an image through a mapping (its level of detail), scratches by a bump, marble, leather. */
  graphs: () =>
    staged([
      { kind: 'CYLINDER', params: { radius: 31, height: 93 }, at: [-110, 0, 51.5], material: 'ABS_GLOSS', graph: example('PLASTIC_LABEL') },
      { kind: 'BOX', params: { width: 90, depth: 60, height: 70 }, at: [0, 10, 35], turn: [0, 0, -20], material: 'ALU_BRUSH', graph: example('BRUSHED_SCRATCHED') },
      { kind: 'SPHERE', params: { radius: 40 }, at: [105, 0, 40], material: 'ABS_GLOSS', graph: example('MARBLE') },
      { kind: 'TORUS', params: { radius: 40, tube: 16 }, at: [10, -100, 16], material: 'ABS_MATTE', graph: example('LEATHER') },
    ]),
  /** G7: the rest of them: glass with dust (a program on a clear solid, and on a thin wall, whose shadow runs it), checks, the flakes of a metallic paint (a normal map of noise), a glaze, stripes on the mesh's own coordinates. */
  graphs2: () =>
    staged([
      { kind: 'SPHERE', params: { radius: 42 }, at: [-115, 0, 42], material: 'PC_CLEAR', graph: example('GLASS_DIRT') },
      { kind: 'BOX', params: { width: 80, depth: 60, height: 80 }, at: [0, 10, 40], turn: [0, 0, 15], material: 'ABS_GLOSS', graph: example('CHECKS') },
      { kind: 'CYLINDER', params: { radius: 36, height: 70 }, at: [110, 0, 35], material: 'ABS_GLOSS', graph: example('METALLIC_FLAKES') },
      { kind: 'TORUS', params: { radius: 36, tube: 15 }, at: [-40, -105, 15], material: 'ABS_GLOSS', graph: example('GLAZED_CERAMIC') },
      { kind: 'BOX', params: { width: 60, depth: 50, height: 40 }, at: [70, -100, 20], material: 'ABS_GLOSS', graph: example('STRIPES') },
      { kind: 'CYLINDER', params: { radius: 30, height: 110 }, at: [-140, -95, 55], material: 'PC_CLEAR', graph: thinDust },
    ]),
  /** G7: an opacity that varies and its shadow, a glow on a plastic, the bevel of a cylinder's rims weighed by a noise (the app's box has its edges modelled round: no bevel shows on it), and steps coloured by their edges and their inner corners. */
  outputs: () =>
    staged([
      { kind: 'BOX', params: { width: 80, depth: 60, height: 90 }, at: [-100, 0, 45], turn: [0, 0, 20], material: 'ABS_GLOSS', graph: output('holes') },
      { kind: 'CYLINDER', params: { radius: 36, height: 80 }, at: [0, 0, 40], material: 'ABS_SATIN', graph: output('glow') },
      { kind: 'CYLINDER', params: { radius: 40, height: 60 }, at: [105, 0, 30], material: 'INOX', graph: output('weighed'), bevelMm: 8 },
      { kind: 'STEPS', params: { width: 130, depth: 150, height: 90, steps: 4 }, at: [10, -150, 45], turn: [0, 0, 215], material: 'ABS_MATTE', graph: output('edged') },
    ]),
  /** G8: the catalogue's woods: rings with pores and knots on a board (pine), streaks (ebony), bamboo's strips and nodes, fibreboard's speckle, a walnut ball. */
  woods: () =>
    staged([
      { kind: 'BOX', params: { width: 260, depth: 140, height: 36 }, at: [0, 30, 18], turn: [0, 0, 12], material: 'PINE' },
      { kind: 'CYLINDER', params: { radius: 34, height: 90 }, at: [-70, 20, 81], material: 'BAMBOO' },
      { kind: 'BOX', params: { width: 70, depth: 60, height: 60 }, at: [60, 40, 66], turn: [0, 0, -20], material: 'EBONY' },
      { kind: 'SPHERE', params: { radius: 34 }, at: [-20, -95, 34], material: 'WALNUT' },
      { kind: 'TORUS', params: { radius: 34, tube: 14 }, at: [95, -85, 14], material: 'MDF' },
    ]),
  /** G8: the catalogue's cloths: a plain weave, two twills, satin, canvas, a knit and felt, their threads' relief and their sheen. */
  cloths: () =>
    staged([
      { kind: 'BOX', params: { width: 90, depth: 70, height: 50 }, at: [-110, 40, 25], turn: [0, 0, 15], material: 'LINEN' },
      { kind: 'CYLINDER', params: { radius: 36, height: 80 }, at: [0, 50, 40], material: 'DENIM' },
      { kind: 'SPHERE', params: { radius: 38 }, at: [105, 40, 38], material: 'SATIN' },
      { kind: 'BOX', params: { width: 70, depth: 60, height: 40 }, at: [-120, -80, 20], turn: [0, 0, -10], material: 'CANVAS' },
      { kind: 'TORUS', params: { radius: 34, tube: 15 }, at: [-25, -85, 15], material: 'KNIT' },
      { kind: 'SPHERE', params: { radius: 30 }, at: [60, -90, 30], material: 'FELT' },
      { kind: 'CYLINDER', params: { radius: 26, height: 50 }, at: [130, -75, 25], material: 'TWILL' },
    ]),
  /** G8: the patterns as nodes: the editor's wood of two noises, an old wear over an oak and over a linen (each is its Wood or Fabric node under the wear's layers). */
  grains: () =>
    staged([
      { kind: 'BOX', params: { width: 120, depth: 90, height: 60 }, at: [-90, 20, 30], turn: [0, 0, 20], material: 'OAK', graph: example('WOOD_TWO_NOISES') },
      { kind: 'CYLINDER', params: { radius: 40, height: 90 }, at: [40, 30, 45], material: 'OAK', wear: WORN },
      { kind: 'SPHERE', params: { radius: 38 }, at: [-20, -95, 38], material: 'LINEN', wear: WORN },
      { kind: 'BOX', params: { width: 70, depth: 60, height: 50 }, at: [120, -60, 25], turn: [0, 0, -15], material: 'PINE', wear: { ...WORN, amount: 0.5 } },
    ]),
  /** G8: the woods from close, where their relief and their knots are wider than a pixel: a small pine board (its knots and their cracks), an oak block (its pores), bamboo (its bundles and a node), streaked ebony; under a small lamp, for the grain's highlight. */
  woodgrain: () =>
    staged(
      [
        { kind: 'BOX', params: { width: 70, depth: 44, height: 8 }, at: [0, 8, 4], turn: [0, 0, 10], material: 'PINE' },
        { kind: 'BOX', params: { width: 22, depth: 18, height: 14 }, at: [-20, 10, 15], turn: [0, 0, -15], material: 'OAK' },
        { kind: 'CYLINDER', params: { radius: 9, height: 22 }, at: [14, 14, 19], turn: [90, 0, 30], material: 'BAMBOO' },
        { kind: 'SPHERE', params: { radius: 9 }, at: [-4, -24, 9], material: 'EBONY' },
        { kind: 'CYLINDER', params: { radius: 8, height: 12 }, at: [24, -22, 6], material: 'WALNUT' },
      ],
      [320, 200],
      160,
    ),
  /** G8: the cloths from close, where a thread is three pixels: each weave's pattern, the knit's stitches, felt, and the sheen across the threads under a small lamp. */
  weaves: () =>
    staged(
      [
        { kind: 'BOX', params: { width: 9, depth: 7, height: 5 }, at: [-11, 4, 2.5], turn: [0, 0, 15], material: 'LINEN' },
        { kind: 'CYLINDER', params: { radius: 3.6, height: 8 }, at: [0, 5, 4], material: 'DENIM' },
        { kind: 'SPHERE', params: { radius: 3.8 }, at: [10.5, 4, 3.8], material: 'SATIN' },
        { kind: 'BOX', params: { width: 7, depth: 6, height: 4 }, at: [-12, -8, 2], turn: [0, 0, -10], material: 'CANVAS' },
        { kind: 'TORUS', params: { radius: 3.4, tube: 1.5 }, at: [-2.5, -8.5, 1.5], material: 'KNIT' },
        { kind: 'SPHERE', params: { radius: 3 }, at: [6, -9, 3], material: 'FELT' },
        { kind: 'CYLINDER', params: { radius: 2.6, height: 5 }, at: [13, -7.5, 2.5], material: 'TWILL' },
      ],
      [320, 200],
      40,
    ),
  /**
   * M7: thin films: four glass balls (a bare lens element, then the multicoat that reads magenta and green, the amber one and the blue one), an IR-cut disc
   * with its cyan reflection and a silicon sensor under its film, from a metre or so, in the studio's soft boxes: the tinted reflections the film makes
   * of the Fresnel term, and the glass that gives it up to the light that goes through.
   */
  thinFilm: () =>
    staged([
      { kind: 'SPHERE', params: { radius: 34 }, at: [-150, 40, 34], material: 'LENS_ELEMENT' },
      { kind: 'SPHERE', params: { radius: 34 }, at: [-75, 40, 34], material: 'GLASS_COATED_MULTI' },
      { kind: 'SPHERE', params: { radius: 34 }, at: [0, 40, 34], material: 'GLASS_COATED_AMBER' },
      { kind: 'SPHERE', params: { radius: 34 }, at: [75, 40, 34], material: 'GLASS_COATED_BLUE' },
      { kind: 'CYLINDER', params: { radius: 38, height: 8 }, at: [-100, -70, 4], turn: [60, 0, 0], material: 'GLASS_IRCUT' },
      { kind: 'BOX', params: { width: 80, depth: 60, height: 8 }, at: [40, -75, 4], turn: [0, 0, 15], material: 'SILICON_SENSOR' },
    ]),
  /** M5a: the woven fabrics of the catalogue at their real size, thread by thread, from a metre or so: a satin ball, a herringbone tweed, a knit, a denim, a panama, a poplin and a gabardine, the fibres' sheen over each. */
  woven: () =>
    staged([
      { kind: 'BOX', params: { width: 90, depth: 70, height: 50 }, at: [-110, 40, 25], turn: [0, 0, 15], material: 'WOVEN_TWEED' },
      { kind: 'CYLINDER', params: { radius: 36, height: 80 }, at: [0, 50, 40], material: 'WOVEN_DENIM' },
      { kind: 'SPHERE', params: { radius: 38 }, at: [105, 40, 38], material: 'WOVEN_SATIN' },
      { kind: 'BOX', params: { width: 70, depth: 60, height: 40 }, at: [-120, -80, 20], turn: [0, 0, -10], material: 'WOVEN_PANAMA' },
      { kind: 'TORUS', params: { radius: 34, tube: 15 }, at: [-25, -85, 15], material: 'WOVEN_JERSEY' },
      { kind: 'SPHERE', params: { radius: 30 }, at: [60, -90, 30], material: 'WOVEN_POPLIN' },
      { kind: 'CYLINDER', params: { radius: 26, height: 50 }, at: [130, -75, 25], material: 'WOVEN_GABARDINE' },
    ]),
  /** M5a: the same from close, where a thread is three pixels, under a small lamp: each weave's diagram, the highlight across the threads and the way a twill's or a herringbone's turns. */
  wovenClose: () =>
    staged(
      [
        { kind: 'BOX', params: { width: 9, depth: 7, height: 5 }, at: [-11, 4, 2.5], turn: [0, 0, 15], material: 'WOVEN_TWEED' },
        { kind: 'CYLINDER', params: { radius: 3.6, height: 8 }, at: [0, 5, 4], material: 'WOVEN_DENIM' },
        { kind: 'SPHERE', params: { radius: 3.8 }, at: [10.5, 4, 3.8], material: 'WOVEN_SATIN' },
        { kind: 'BOX', params: { width: 7, depth: 6, height: 4 }, at: [-12, -8, 2], turn: [0, 0, -10], material: 'WOVEN_PANAMA' },
        { kind: 'TORUS', params: { radius: 3.4, tube: 1.5 }, at: [-2.5, -8.5, 1.5], material: 'WOVEN_JERSEY' },
        { kind: 'SPHERE', params: { radius: 3 }, at: [6, -9, 3], material: 'WOVEN_TWILL' },
        { kind: 'CYLINDER', params: { radius: 2.6, height: 5 }, at: [13, -7.5, 2.5], material: 'WOVEN_GABARDINE' },
      ],
      [320, 200],
      40,
    ),
  /** M5b: the fuzzy fabrics of the catalogue as the page grows them (core/fuzz.ts), from close, in the studio's light: a velvet box, a flannel one and a tennis ball's felt, a part's 60,000 strands at most and the scene's 120,000 thinned (about 100,000 curves of 2 segments each). */
  fuzzFabrics: () =>
    staged(
      [
        { kind: 'BOX', params: { width: 40, depth: 30, height: 20 }, at: [-34, 8, 10], turn: [0, 0, 12], material: 'WOVEN_VELVET' },
        { kind: 'BOX', params: { width: 30, depth: 30, height: 10 }, at: [24, 22, 5], turn: [0, 0, -18], material: 'WOVEN_FLANNEL' },
        { kind: 'SPHERE', params: { radius: 16 }, at: [14, -22, 16], material: 'WOVEN_TENNIS_FELT' },
      ],
      [320, 200],
      0,
      false,
      true,
      { distance: 190 },
    ),
  /** M5b: fuzz at a grazing angle with the light behind it (the silhouette's glow: the fibres lit through and along): a velvet ball and a tennis ball's felt, a low camera, a soft box behind and a dim world. */
  fuzzGrazing: () => {
    const back = light({ kind: 0, position: [0, 220, 110], direction: [0, -0.9, -0.4], up: [0, 0, 1], sizeX: 260, sizeY: 160, power: 9 });
    const s = staged(
      [
        { kind: 'SPHERE', params: { radius: 24 }, at: [-22, 0, 24], material: 'WOVEN_VELVET' },
        { kind: 'SPHERE', params: { radius: 16 }, at: [24, -10, 16], material: 'WOVEN_TENNIS_FELT' },
      ],
      [320, 200],
      0,
      false,
      true,
      { distance: 150, elevation: 6, azimuth: 0 },
    );
    return { ...s, lights: [back], environment: DIM };
  },
  /** M5b: the level of detail's middle: a velvet ball far enough that about half of its fibres are grown and its sheen is half way between (the blend in the middle of the way). */
  fuzzBlend: () =>
    staged([{ kind: 'SPHERE', params: { radius: 30 }, at: [0, 0, 30], material: 'WOVEN_VELVET' }], [320, 200], 0, false, true, { distance: 1100 }),
  /** G8: the sheen along a grain: satin, denim and a pine with nothing but a small lamp over them, whose highlight each stretches its own way. */
  sheen: () =>
    staged(
      [
        { kind: 'SPHERE', params: { radius: 30 }, at: [-36, 0, 30], material: 'SATIN' },
        { kind: 'CYLINDER', params: { radius: 22, height: 70 }, at: [30, 10, 22], turn: [90, 0, 40], material: 'PINE' },
        { kind: 'SPHERE', params: { radius: 20 }, at: [18, -50, 20], material: 'DENIM' },
      ],
      [320, 200],
      260,
      true,
    ),
  /** G9: scattering media: a wax block (dense, forward), soap (white, a thin skin), an absorbing translucent plastic (it scatters backwards: the walk's absorption and its albedo together), a jade ball (a short walk, a coloured albedo). */
  wax: () =>
    base(
      [
        { kind: 1, transmission: 1, roughness: 0.15, ior: 1.45, baseColor: [1, 1, 1], scatterMm: 6, scatterColor: [0.97, 0.92, 0.78], scatterG: 0.3 },
        { kind: 1, transmission: 1, roughness: 0.05, ior: 1.4, baseColor: [1, 1, 1], scatterMm: 1.5, scatterColor: [0.98, 0.99, 0.96], scatterG: 0 },
        { kind: 1, transmission: 1, roughness: 0.3, ior: 1.5, baseColor: [0.9, 0.35, 0.25], absorptionMm: 30, scatterMm: 12, scatterColor: [0.99, 0.9, 0.8], scatterG: -0.3 },
        { kind: 1, transmission: 1, roughness: 0.02, ior: 1.6, baseColor: [1, 1, 1], scatterMm: 0.25, scatterColor: [0.6, 0.9, 0.7], scatterG: 0.6 },
      ],
      { lights: [{ ...KEY, sizeX: 300, sizeY: 220 }] },
      { width: 200, height: 150 },
    ),
  /** G9: a medium behind a wall: milk in a glass jar, juice in a glass flask, a milk ball in a jar of its own (no priorities: the lights reach it through the glass by the exit vertices' thin-wall rule). */
  milk: () => {
    const [jarGlass, jarMilk] = jar([-45, -30, 0], [45, 30, 70], 0.8, 0.6);
    const [flaskGlass, flaskJuice] = flask(32, 0.5);
    return vessels(
      [GLASS_WALL, MILK, JUICE],
      [
        { mesh: jarGlass, material: 0, at: [-45, 15] },
        { mesh: jarMilk, material: 1, at: [-45, 15], on: jarGlass },
        { mesh: flaskGlass, material: 0, at: [75, -45] },
        { mesh: flaskJuice, material: 2, at: [75, -45], on: flaskGlass },
      ],
      { lights: [{ ...KEY, sizeX: 400, sizeY: 300 }] },
    );
  },
  /** G9: nested solids with priorities: water that overlaps its glass box's walls, milk in its flask, a tinted liquid with absorption (S7). */
  liquid: () => {
    const [jarGlass, jarWater] = jar([-45, -30, 0], [45, 30, 70], 0.7, -1.5);
    const [flaskGlass, flaskMilk] = flask(32, -1.6);
    const s = vessels(
      [{ ...GLASS_WALL, ior: 1.5 }, WATER, MILK],
      [
        { mesh: jarGlass, material: 0, at: [-45, 15] },
        { mesh: jarWater, material: 1, at: [-45, 15], on: jarGlass },
        { mesh: flaskGlass, material: 0, at: [75, -45] },
        { mesh: flaskMilk, material: 2, at: [75, -45], on: flaskGlass },
      ],
      { lights: [{ ...KEY, sizeX: 400, sizeY: 300 }] },
    );
    // The glass holds the liquids: it outranks them.
    return { ...s, priorities: [2, 1, 1] };
  },
  /** G9: nested solids whose faces are not parallel: a glass block whose cavity is turned 20° in it (its walls are wedges) with water that overlaps the walls, and the same with milk, over stripes that the refraction moves, and a glass block with a prism of a light gel (index 1.1) and a milk ball wholly inside it, which its priority erases. The glass is crossed after the liquid, by faces that do not cancel the refraction, so a priority read wrongly bends the picture. */
  wedge: () => {
    const turned = (m: MeshData, deg: number): MeshData => {
      const [c, n] = [Math.cos((deg * Math.PI) / 180), Math.sin((deg * Math.PI) / 180)];
      const at = (v: ArrayLike<number>) => Float32Array.from(v, (x, i) => (i % 3 === 0 ? c * x - n * v[i + 1] : i % 3 === 1 ? n * v[i - 1] + c * x : x));
      return { ...m, positions: at(m.positions), normals: at(m.normals) };
    };
    const outer = moved(box([-45, -35, 0], [45, 35, 70]));
    const cavity = turned(moved(box([-34, -20, 3], [34, 20, 67])), 20);
    const glass = hollow(outer, cavity);
    const water = turned(moved(box([-35.5, -21.5, 1.5], [35.5, 21.5, 52])), 20);
    const slab = moved(box([-26, -26, 0], [26, 26, 52]));
    const prism = turned(moved(box([-15, -9, 8], [15, 9, 44])), 30);
    const ball = { ...sphere(11), positions: sphere(11).positions.map((v, i) => (i % 3 === 2 ? v + 15 : v + (i % 3 === 0 ? 0 : 0))) };
    const s = vessels(
      [GLASS_WALL, WATER, MILK, { baseColor: [0.75, 0.08, 0.05], roughness: 0.5 }, { baseColor: [0.05, 0.15, 0.7], roughness: 0.5 }, { ...GLASS_WALL, ior: 1.1 }],
      [
        // Stripes behind the vessels: what the glass and the liquid bend is what shows.
        ...Array.from({ length: 12 }, (_, k) => ({ mesh: moved(box([-4, -2, 0], [4, 2, 90])), material: 3 + (k % 2), at: [-110 + 20 * k, 70] as [number, number] })),
        { mesh: glass, material: 0, at: [-48, 10] },
        { mesh: water, material: 1, at: [-48, 10], on: glass },
        // Liquids wholly inside a solid glass: with priorities the glass wins and they are not there; ranked alike, the last entered would show.
        { mesh: slab, material: 0, at: [-8, -70] },
        { mesh: prism, material: 5, at: [-8, -70], on: slab },
        { mesh: ball, material: 2, at: [-8, -70], on: slab },
        { mesh: glass, material: 0, at: [62, -48], scale: 0.7 },
        { mesh: water, material: 2, at: [62, -48], scale: 0.7, on: glass },
      ],
      { lights: [{ ...KEY, sizeX: 400, sizeY: 300 }] },
    );
    return { ...s, priorities: [2, 1, 1, 0, 0, 1] };
  },
  /** G9: a medium seen through glass, and under it: wax behind a clear pane and a frosted one, soap inside a solid glass ball (no priorities: the engine's plain rule), a milk slab under a cut-out. */
  seen: () => {
    const pane = moved(box([-70, -75, 0], [70, -69, 60]));
    const frosted = moved(box([20, -35, 0], [90, -29, 50]));
    const slab = moved(box([-30, 10, 0], [30, 50, 36]));
    const ball = sphere(40);
    return vessels(
      [
        { kind: 1, transmission: 1, roughness: 0.01, ior: 1.5, baseColor: [1, 1, 1] },
        { kind: 1, transmission: 1, roughness: 0.3, ior: 1.5, baseColor: [0.9, 0.95, 1] },
        { kind: 1, transmission: 1, roughness: 0.1, ior: 1.45, baseColor: [1, 1, 1], scatterMm: 3, scatterColor: [0.98, 0.95, 0.85], scatterG: 0.2 },
        { kind: 1, transmission: 1, roughness: 0, ior: 1.4, baseColor: [1, 1, 1], scatterMm: 1.2, scatterColor: [0.97, 0.99, 0.99], scatterG: 0 },
        { ...MILK, opacity: 0.7 },
      ],
      [
        { mesh: slab, material: 2, at: [0, 0] },
        { mesh: pane, material: 0, at: [0, 0] },
        { mesh: frosted, material: 1, at: [0, 0] },
        { mesh: ball, material: 0, at: [-78, 20] },
        { mesh: shrunk(ball, 0.55, [0, 0, 40]), material: 3, at: [-78, 20], on: ball },
        { mesh: moved(box([60, 20, 0], [100, 60, 20])), material: 4, at: [0, 0] },
      ],
      { lights: [{ ...KEY, sizeX: 400, sizeY: 300 }] },
    );
  },
  /** G10: lights that follow a photometric profile: a rotational beam, an asymmetric one over all 360 degrees, a quadrant of a blade. */
  ies: () =>
    base(MIXED, {
      lights: [
        iesLight({ position: [-110, -60, 330], direction: [0.2, 0.1, -1], up: [0, 1, 0], sizeX: 30, power: 6 }, BEAM),
        iesLight({ position: [230, -110, 190], direction: [-0.8, 0.45, -0.35], up: [0, 0, 1], sizeX: 0, power: 5, color: [1, 0.85, 0.7] }, WASHER),
        iesLight({ position: [-20, -330, 120], direction: [0.05, 1, -0.2], up: [0.4, 0, 1], sizeX: 36, power: 4, color: [0.7, 0.85, 1] }, BLADE),
      ],
      environment: { ...defaultEnvironment(), strength: 0.15 },
    }),
  /** G10: the other two symmetries (a half to 180, a half from 90 to 270), turned about their axis, a light with no size, and one of the same profile as another. */
  ies2: () =>
    base(MIXED, {
      lights: [
        iesLight({ position: [180, -200, 260], direction: [-0.5, 0.5, -0.7], up: [1, 0, 0], sizeX: 0, power: 6, flags: 0 }, SIDE),
        iesLight({ position: [-210, 40, 220], direction: [0.8, -0.2, -0.6], up: [0, 1, 0.3], sizeX: 30, power: 5, color: [1, 0.9, 0.75], flags: 0 }, EDGE),
        iesLight({ position: [60, 220, 150], direction: [-0.2, -1, -0.15], up: [0, 0, 1], sizeX: 40, power: 3, color: [0.8, 0.9, 1] }, SIDE),
      ],
      environment: { ...defaultEnvironment(), strength: 0.1 },
    }),
  /** G10: more than 63 lights and emitting parts: 120 lights of every kind but the sun on a grid over the scene, and 100 small parts that emit, in a ring, with the environment. */
  many: () => {
    const s = base([RED, { baseColor: [0.9, 0.62, 0.25], metallic: 1, roughness: 0.3 }, { baseColor: [0.1, 0.2, 0.5], roughness: 0.2, coat: 1, coatRoughness: 0.05 }, WHITE, { kind: 2, flags: 1, emission: [1, 0.75, 0.5], emissionPower: 4 }, { kind: 2, flags: 1, emission: [0.5, 0.7, 1], emissionPower: 3 }]);
    const r = scatter(11);
    const lights: RsbLight[] = [];
    for (let k = 0; k < 120; k++) {
      const [gx, gy] = [(k % 12) - 5.5, Math.floor(k / 12) - 4.5];
      const position: [number, number, number] = [gx * 55 + (r() - 0.5) * 30, gy * 45 + (r() - 0.5) * 30, 260 + r() * 120];
      const color: [number, number, number] = [0.5 + 0.5 * r(), 0.5 + 0.5 * r(), 0.5 + 0.5 * r()];
      const kind = k % 4;
      const target = [(r() - 0.5) * 80, (r() - 0.5) * 80, 20];
      const direction = target.map((v, i) => v - position[i]) as [number, number, number];
      if (kind === 0) lights.push(light({ kind: 0, position, direction, up: [0, 0, 1], sizeX: 18 + 10 * r(), sizeY: 12 + 10 * r(), power: 0.03 * (0.5 + r()), color }));
      else if (kind === 1) lights.push(light({ kind: 1, position, direction, up: [0, 1, 0], sizeX: 20, power: 0.025 * (0.5 + r()), color, spreadDeg: 100 }));
      else if (kind === 2) lights.push(light({ kind: 3, position, sizeX: 8 * r(), power: 0.06 * (0.5 + r()), color }));
      else lights.push(light({ kind: 4, position, direction, sizeX: 4, spreadDeg: 45 + 30 * r(), angleDeg: 10, power: 0.08 * (0.5 + r()), color }));
    }
    s.lights = lights;
    const cube = moved(box([-4, -4, -4], [4, 4, 4]));
    s.meshes.push({ positions: cube.positions, normals: cube.normals, indices: cube.indices, materialId: 4 });
    const at = s.instances!.length;
    for (let k = 0; k < 100; k++) {
      const a = (k / 100) * 2 * Math.PI + r() * 0.05;
      const ring = 170 + 70 * r();
      s.instances!.push({ mesh: 4, transform: [1 + r(), 0.3 * r(), 0, ring * Math.cos(a), 0, 1 + r(), 0.3 * r(), ring * Math.sin(a), 0, 0, 1, 30 + 130 * r()], materialId: 4 + (k % 2), flags: 0 });
    }
    void at;
    s.environment = { ...defaultEnvironment(), strength: 0.2 };
    return s;
  },
  /** G10: parts the camera does not see, and light that does: a hidden ceiling over half the scene (its shadow falls, a polished ball shows its underside), a hidden emitter, a hidden wall seen through a glass ball. */
  hidden: () => {
    const s = base([RED, WHITE, { kind: 1, transmission: 1, roughness: 0, ior: 1.5, baseColor: [1, 1, 1] }, { baseColor: [0.95, 0.93, 0.88], metallic: 1, roughness: 0.04 }, { kind: 2, flags: 1, emission: [1, 0.8, 0.55], emissionPower: 6 }, { baseColor: [0.7, 0.15, 0.1], roughness: 0.5 }]);
    const parts = [
      { mesh: moved(box([-230, -130, 168], [0, 130, 172])), material: 1 },
      { mesh: moved(box([-185, -20, 40], [-175, 60, 110])), material: 4 },
      { mesh: moved(box([-220, 130, 0], [220, 136, 170])), material: 5 },
    ];
    for (const p of parts) s.meshes.push({ positions: p.mesh.positions, normals: p.mesh.normals, indices: p.mesh.indices, materialId: p.material });
    parts.forEach((p, k) => s.instances!.push({ mesh: 4 + k, transform: at(0, 0, 0), materialId: p.material, flags: 4 }));
    s.lights = [{ ...KEY, power: 7 }];
    return s;
  },
  /** G11: an equirectangular panorama of the whole sphere from inside the scene: the floor, the four parts, the studio's ramp overhead. */
  equirect: () => {
    const s = base(MIXED, {}, { width: 320, height: 160 });
    return { ...s, camera: { ...s.camera, position: [30, -150, 60], target: [30, 0, 60], up: [0, 0, 1], projection: 1, fovXDeg: 360, fovYDeg: 180 } as never, environment: { ...defaultEnvironment(), strength: 1 } };
  },
  /** G11: part of the sphere (220° by 100°) from a camera that looks down and to the side, its image taller than a frame of the full one: the axes of the longitude and the latitude. */
  panoramaPart: () => {
    const s = base(MIXED, {}, { width: 264, height: 120 });
    return { ...s, camera: { ...s.camera, position: [-60, -200, 150], target: [10, 0, 20], up: [0, 0, 1], projection: 1, fovXDeg: 220, fovYDeg: 100, exterior: 1 } as never };
  },
  /** G11: a fisheye of 150° across a 4:3 frame, from a low camera. */
  fisheye: () => {
    const s = base(MIXED, {}, { width: 240, height: 180 });
    return { ...s, camera: { ...s.camera, position: [40, -230, 40], target: [0, 0, 30], up: [0, 0, 1], projection: 2, fovXDeg: 150 } as never };
  },
  /** G11: a fisheye of 330°: its corners see nothing (past 180° from its axis), black over a transparent background's alpha. */
  fisheyeFull: () => {
    const s = base(MIXED, {}, { width: 240, height: 180 });
    return { ...s, camera: { ...s.camera, position: [0, -120, 50], target: [0, 0, 50], up: [0, 0, 1], projection: 2, fovXDeg: 330 } as never };
  },
  /** G11, the thin lens: an iris of six curved blades turned, a bright ring, a central obstruction, the cat's eye and the swirl, small lights out of focus around the frame. */
  iris: () => bokeh({ blades: 6, roundness: 0.35, rotationDeg: 15, profile: 'ringBright', profileParam: 0.6, obstruction: 0.3, catsEye: 0.6, swirl: 0.4 }, 1.4),
  /** G11: an anamorphic squeeze, a bright centre, the shift of the sensor and a tilt of the lens about a slanted axis (the plane of sharp focus leans). */
  squeeze: () => bokeh({ blades: 0, squeeze: 1.6, profile: 'centreBright', profileParam: 0.7, shiftXMm: 3, shiftYMm: -2, tiltDeg: 12, tiltAxisDeg: 30 }, 1.2, (l) => l, { camera: { focusDist: 320 } as never }),
  /** G11: the chromatic aberration by bands (strong), with a swirl and a cat's eye wide open: coloured rims that grow towards the corner. */
  fringe: () => bokeh({ blades: 5, roundness: 0, caAmount: 1, swirl: 0.8, catsEye: 0.8, profile: 'apodized', profileParam: 0.4 }, 2.4, (l) => l, {}, {}, [RED, WHITE, { baseColor: [0.2, 0.35, 0.7], roughness: 0.8 }, WHITE], 0.15),
  /** G11: a picture as the aperture (a cross with a short arm to the left and one down, so that no flip of it is the same), turned. */
  mask: () => {
    const size = 64;
    const mask = new Uint8Array(size * size).map((_, i) => {
      const [x, y] = [(i % size) - 31.5, Math.floor(i / size) - 31.5];
      return (Math.abs(x) < 7 && y > -16) || (Math.abs(y) < 7 && x > -26) ? 255 : 0;
    });
    return bokeh({ blades: 0, rotationDeg: 20 }, 1.6, (lens) => ({ ...lens, maskKind: 1, maskWidth: size, maskHeight: size, mask }));
  },
  /** G11, a traced lens (O2): a catalogue triplet at 50 mm, f/2.8: its surfaces, its stop, the three bands through its glasses, the coatings. */
  traced: () => tracedScene('triplet', 2.8, 50),
  /** G11: a wide traced lens (an inverted telephoto at 20 mm): the corner's pupil bounds, the falloff, the distortion. */
  tracedWide: () => tracedScene('inverted_telephoto_wide', 2.8, 20, {}, undefined, 0.04),
  /** G11: a fisheye of 180° (the pupil's rectangle at the edge of the field, rays that miss a surface or reflect inside). */
  tracedFisheye: () => tracedScene('fisheye_180', 4, 8, {}, [-12, -150, 60], 0.01),
  /** G11: the anamorphic adapter (cylinders, a squeeze that the image is desqueezed by) in front of a normal lens. */
  tracedAnamorphic: () => tracedScene('anamorphic_adapter_2x', 2.8, 50, { traced: { ...newTracedLens('anamorphic_adapter_2x'), master: 'double_gauss_normal' } }),
  /** G11: a tilt of the lens (O4): the plane of sharp focus leans, the sensor's grid of pupil bounds, with a shift. */
  tracedTilt: () => tracedScene('double_gauss_normal', 2, 50, { tracedTiltDeg: 6, tracedTiltAxisDeg: 20, shiftXMm: 2, shiftYMm: 1.5 }),
  /** G11: a mirror lens (reflecting surfaces, a central obstruction: doughnut bokeh). */
  tracedMirror: () => tracedScene('catadioptric_mirror', 5.6, 250, {}, [0, -1900, 330]),
  /** G11: a single meniscus lens wide open: its chromatic aberration and spherical aberration are strong, the coloured rims in the blur. */
  tracedFringe: () => tracedScene('meniscus_single', 5.6, 50, {}, undefined, 0.03),
  /** G11: the lens's artistic overrides (distortion, vignetting, spherical aberration, breathing), a swirl, and an iris of seven turned blades at its stop. */
  tracedOverrides: () => tracedScene('double_gauss_fast', 1.8, 50, { traced: { ...newTracedLens('double_gauss_fast'), distortion: 0.5, vignetting: 0.6, spherical: 0.4, breathing: 0.3, coating: 'single' }, blades: 7, roundness: 0.3, rotationDeg: 10, swirl: 0.5 }),
  /** G11, the effect filters (O3a): a gold diffusion and a six-pointed star in front of the thin lens, the small lights around the frame scattering into halos and rays. */
  filters: () => bokeh({ filters: [{ type: 'DIFFUSION_GOLD', grade: 1, tint: null, angleDeg: 0, points: 6 }, { type: 'STAR', grade: 1, angleDeg: 15, tint: null, points: 6 }] }, 2.8, (l) => l, {}, {}, MIXED, 0.4),
  /** G11: a glimmer (a cloud of sparkles), a streak and a net, three in a stack: the lobes of lines, of sparkles and of the radial table. */
  filters2: () => bokeh({ filters: [{ type: 'GLIMMER', grade: 2, tint: null, angleDeg: 0, points: 0 }, { type: 'STREAK', grade: 1, angleDeg: 10, tint: null, points: 0 }, { type: 'NET', grade: 1, angleDeg: 20, tint: null, points: 0 }] }, 4, (l) => l, {}, {}, MIXED, 0.4),
  /** G11: a black diffusion and a soft filter in front of a traced lens (the bands of its samples share the filters' draws). */
  filters3: () => tracedScene('triplet', 2.8, 50, { filters: [{ type: 'DIFFUSION_BLACK', grade: 2, tint: null, angleDeg: 0, points: 0 }, { type: 'SOFT', grade: 1, tint: null, angleDeg: 0, points: 0 }] }, undefined, 0.1),
  /** G14: the thin lens of `lens` with the box filter of the pixel, and a pinhole with its filter: what a pass is made of, one thing at a time. */
  lensBox: () => {
    const s = GPU_CASES.lens();
    return { ...s, render: { ...s.render, pixelFilter: 0 } };
  },
  lensFree: () => {
    const s = GPU_CASES.lensBox();
    return { ...s, render: { ...s.render, clampIndirect: 0 } };
  },
  lensOne: () => {
    const s = GPU_CASES.lensFree();
    return { ...s, lights: [s.lights[1]] };
  },
  /** G14: a light panel the camera sees, between it and the parts: for the passes it is background (the camera sees it, the passes do not). */
  panel: () => {
    const s = base(MIXED);
    return { ...s, lights: [{ ...KEY }, light({ kind: 0, position: [60, -250, 110], direction: [0.47, -0.88, 0.41], up: [0, 0, 1], sizeX: 90, sizeY: 60, power: 2, flags: GLOSSY | CAMERA })] };
  },
  filterPin: () => {
    const s = GPU_CASES.lens();
    return { ...s, camera: { ...s.camera, fstop: 0, focusDist: 0 } };
  },
  /** G11, the front glass (S3): rain (drops that merge, refract the scene upside down, go dark at the rim) and dust on the pane, in front of a thin lens at f/2.8. */
  drops: () => pane({ on: true, drops: 0.25, dropSizeMm: 7, dust: 0.08, seed: 5, distanceMm: 0 }, {}, 16),
  /** G11: the same pane in front of a traced lens (the pane sits 5 mm before its front vertex at least), the camera a little further so that the drops are bigger than the pixels. */
  dropsTraced: () => pane({ on: true, drops: 0.2, dropSizeMm: 9, dust: 0.05, seed: 11, distanceMm: 0 }, { traced: newTracedLens('triplet') }, 11, 50),
  /** G11: a pane given drop by drop (what the simulation of rain on the lens leaves: S3b), with dust. */
  dropsLaid: () => {
    const rng = scatter(3);
    const drops = new Float32Array(3 * 60).map((_, i) => (i % 3 === 2 ? 1.5 + 3 * rng() : (rng() - 0.5) * 70));
    const motes = new Float32Array(3 * 80).map((_, i) => (i % 3 === 2 ? 0.2 + 0.5 * rng() : (rng() - 0.5) * 70));
    const g = { ...glassToRsb({ on: true, drops: 0, dropSizeMm: 3, dust: 0, seed: 1, distanceMm: 30 }), layout: { drops, motes } };
    const s = bokeh({}, 12);
    return { ...s, camera: { ...s.camera, glass: g } };
  },
  /** G11, a project as the app writes it, in a viewport that is not the frame's shape: the example seen through a traced lens (a double Gauss at f/2.8) with a gold diffusion in front. */
  tracedExample: () => {
    let s = reduce(createInitialState(), { type: 'scene/addModel', payload: buildExample({} as never), replace: true });
    s = reduce(s, { type: 'camera/frame' });
    const cam = s.camera.cameras[s.camera.active];
    s = { ...s, camera: { ...s.camera, cameras: { ...s.camera.cameras, [s.camera.active]: { ...cam, fstop: 2.8, optics: normalizeOptics({ traced: newTracedLens('double_gauss_normal'), filters: [{ type: 'DIFFUSION_GOLD', grade: 0.5, tint: null, angleDeg: 0, points: 6 }] }) } } } };
    return projectScene(s, { width: 390, height: 318, maxSamples: 64, maxSeconds: 0, viewport: { viewW: 390, viewH: 318 } }).scene;
  },
  /** G11: the same pane over a background image (the picture a bent ray sees is the one in the direction it leaves the drop by). */
  dropsPlate: () => {
    const s = pane({ on: true, drops: 0.3, dropSizeMm: 7, dust: 0, seed: 9, distanceMm: 0 }, {}, 16);
    return { ...s, floor: { mode: 0, z: 0, color: [0, 0, 0] }, environment: { ...defaultEnvironment(), backgroundMode: 3, backplateMap: 0, backplateFit: 0 }, bitmaps: [plateImage(90, 120)] };
  },
  /** The app's example as it opens. */
  example: () => {
    let s = reduce(createInitialState(), { type: 'scene/addModel', payload: buildExample({} as never), replace: true });
    s = reduce(s, { type: 'camera/frame' });
    const { scene } = projectScene(s, { width: 320, height: 180, maxSamples: 64, maxSeconds: 0 });
    return scene;
  },
  /** O7: a generated double Gauss (core/lens-stack.ts: six elements, two cemented doublets nested by priority, inked edges, an iris, baffles and a tube) front-on under a strip and a small kicker: nested dielectrics, thin-film coating off (plain lens glass), at a depth that reaches the iris and back. */
  lensGenerated: () => lensScene(false),
  /** G13: a glass ball on the floor under a small light: the focus behind it, and its shadow. */
  causticBall: () => caustic([CLEAR], [{ mesh: sphere(34), material: 0, at: [0, 0] }]),
  /** G13: a light of 8 mm: the path tracer alone almost never finds it through the glass (its caustic is a handful of sparkles), the photons give it whole: the control of the feature. */
  causticTiny: () => caustic([CLEAR], [{ mesh: sphere(34), material: 0, at: [0, 0] }], { lights: [SMALL(8, 2.5)] }),
  /** G13: the same with the photons off: what the path tracer alone gives (the picture of a scene without caustics). */
  causticOff: () => caustic([CLEAR], [{ mesh: sphere(34), material: 0, at: [0, 0] }], {}, { causticPhotons: 0, causticRadius: 3 }),
  /** G13: a glass cylinder (a line of light behind it), and a clear ball beside it that the cylinder's light crosses. */
  causticCylinder: () => caustic([CLEAR], [{ mesh: cylinder(), material: 0, at: [-30, 0] }, { mesh: sphere(18), material: 0, at: [60, -30] }]),
  /** G13: polished metal: a chrome ball and a golden cylinder throw light on the floor by reflection (the metal's lobe, a sharp one). */
  causticMetal: () => caustic([CHROME, { baseColor: [0.95, 0.7, 0.3], metallic: 1, roughness: 0.08 }], [{ mesh: sphere(30), material: 0, at: [-20, 10] }, { mesh: cylinder(), material: 1, at: [55, -30] }]),
  /** G13: coloured, dispersive glass: a ball of crystal (fringes) and a tinted one that absorbs, under a sun with a size. */
  causticDispersive: () =>
    caustic(
      [{ ...CLEAR, ior: 1.55, abbe: 55 }, { ...CLEAR, baseColor: [0.35, 0.8, 0.55], absorptionMm: 30 }],
      [{ mesh: sphere(20), material: 0, at: [-30, 5] }, { mesh: sphere(16), material: 1, at: [50, -35] }],
      { lights: [light({ kind: 2, direction: [0.5, 0.45, -0.75], angleDeg: 1.2, power: 3 })] },
      // A path carries one wavelength: through the crystal it is noisy in both engines (7 % in blocks without photons at 4096 samples); the clamp, the same on both, keeps its sparkles out of the blocks.
      { ...PHOTONS, clampIndirect: 5 },
    ),
  /** G13: a liquid in a glass, nested (priorities): water in a box of glass, milk in a flask, a clear ball: the focus under each, the milk lit through the glass wall (the photon light's rule through a wall). */
  causticLiquid: () => {
    const [jarGlass, jarWater] = jar([-45, -30, 0], [45, 30, 70], 0.7, -1.5);
    const [flaskGlass, flaskMilk] = flask(32, -1.6);
    const s = caustic(
      [CLEAR, WATER, MILK],
      [
        { mesh: jarGlass, material: 0, at: [-45, 15] },
        { mesh: jarWater, material: 1, at: [-45, 15], on: jarGlass },
        { mesh: flaskGlass, material: 0, at: [75, -45] },
        { mesh: flaskMilk, material: 2, at: [75, -45], on: flaskGlass },
      ],
      { lights: [SMALL(50, 4, [-200, -140, 300])] },
    );
    // The milk lit by photons through its wall has rare bright samples in both engines (the sparkles the engine's own notes speak of): the indirect clamp, the same on both, keeps the blocks comparable.
    return { ...s, render: { ...s.render, clampIndirect: 4 }, priorities: [2, 1, 1] };
  },
  /** G13: a medium behind a wall (no priorities): milk in a glass jar, juice in a flask, lit through the glass by a small light. With caustics the exit vertices' shadow rays through a wall leave the light of the photon lights to the map. */
  causticMilk: () => {
    const [jarGlass, jarMilk] = jar([-45, -30, 0], [45, 30, 70], 0.8, 0.6);
    const [flaskGlass, flaskJuice] = flask(32, 0.5);
    const s = caustic(
      [CLEAR, MILK, JUICE],
      [
        { mesh: jarGlass, material: 0, at: [-45, 15] },
        { mesh: jarMilk, material: 1, at: [-45, 15], on: jarGlass },
        { mesh: flaskGlass, material: 0, at: [75, -45] },
        { mesh: flaskJuice, material: 2, at: [75, -45], on: flaskGlass },
      ],
      { lights: [SMALL(50, 4, [-200, -140, 300])] },
    );
    return { ...s, render: { ...s.render, clampIndirect: 4 } };
  },
  /** G13: what stores photons and what lets them through: two smooth balls whose focus falls on a rough gold ball and on a frosted glass ball (roughness above 0.25: receivers, not casters; the photons land on them and the engine stores them there). */
  causticReceivers: () =>
    caustic(
      [CLEAR, { ...CLEAR, roughness: 0.5 }, { baseColor: [0.95, 0.7, 0.3], metallic: 1, roughness: 0.4 }],
      [
        { mesh: sphere(22), material: 0, at: [-30, -20] },
        { mesh: sphere(12), material: 2, at: [-16, -9] },
        { mesh: sphere(22), material: 0, at: [35, 30] },
        { mesh: sphere(12), material: 1, at: [49, 41] },
      ],
      { lights: [SMALL(30, 3)] },
    ),
  /** G13: the focus of a ball falls on a white wall standing at the foot of which the floor is lit too, with a wide gather: the photons of the floor must not light the wall (the surface filter: normals within 60 degrees). */
  causticWall: () => caustic([CLEAR, WHITE], [{ mesh: sphere(30), material: 0, at: [0, 0] }, { mesh: moved(box([38, -70, 0], [44, 70, 90])), material: 1, at: [0, 0] }], {}, { causticPhotons: 16384, causticRadius: 10 }),
  /** G13: a thin wall between the light and a ball (the photons go straight through it: no event for the split), an emitting part that lights it as well, and a thin tinted pane. */
  causticPane: () =>
    caustic(
      [CLEAR, { kind: 1, transmission: 1, roughness: 0, ior: 1.5, flags: 2, baseColor: [0.95, 0.7, 0.4] }, { kind: 2, flags: 1, emission: [1, 0.85, 0.7], emissionPower: 4 }],
      [
        { mesh: sphere(30), material: 0, at: [20, 0] },
        { mesh: moved(box([-110, -70, 0], [-102, 40, 90])), material: 1, at: [0, 0] },
        { mesh: moved(box([-20, -20, 0], [20, 20, 10])), material: 2, at: [-40, 70] },
      ],
      { lights: [SMALL(36, 1.2)] },
    ),
  /** G13: a ball on a shadow catcher: its caustic and its shadow over the background. */
  causticCatcher: () => caustic([CLEAR], [{ mesh: sphere(34), material: 0, at: [0, 0] }], { floor: { mode: 2, z: 0, color: [0.5, 0.5, 0.5] }, environment: { ...defaultEnvironment(), backgroundMode: 1, backgroundColor: [0.4, 0.45, 0.5] } }),
  /** G13: a larger light (the size of its emission), and two bounces only: a photon that crosses more than the depth allows counts nowhere. */
  causticSoft: () => caustic([CLEAR], [{ mesh: sphere(34), material: 0, at: [0, 0] }], { lights: [SMALL(110, 4)] }, { ...PHOTONS, maxDepth: 3 }),
  /**
   * G15: a spot (a bulb of 8 mm) whose cone (14 degrees, its last 4 a smoothstep) is about as wide as the ball it lights: its photons take the cone where they meet the
   * glass, and its bulb's light through the glass is the map's, not the paths'. The ball is a little rough (0.1, still a caster): on perfectly smooth glass the
   * highlight is a spike smaller than a pixel, whose block one render of 4096 samples gets 10 to 20 % wrong on either side (G15 took it for a bias of the card; G16
   * measured it over 16 seeds on both sides: the same light within 3 %, TIMED_CASES `highlightSpot`).
   */
  causticSpot: () => caustic([{ ...CLEAR, roughness: 0.1 }], [{ mesh: sphere(34), material: 0, at: [0, 0] }], { lights: [light({ kind: 4, position: [-140, -110, 250], direction: [140, 110, -225], up: [0, 0, 1], sizeX: 8, sizeY: 8, power: 6, spreadDeg: 14, angleDeg: 4 })] }),
  /** G15: a point light (no size) in a dim room: the path tracer finds it through the glass only by next-event estimation at the glass (the ball is a little rough), the photons bring the whole focus. */
  causticPoint: () => caustic([{ ...CLEAR, roughness: 0.1 }], [{ mesh: sphere(34), material: 0, at: [0, 0] }], { lights: [light({ kind: 3, position: [-140, -110, 250], sizeX: 0, sizeY: 0, power: 12 })], environment: { ...defaultEnvironment(), strength: 0.15 } }),
  /** G16: K4's room lit by the sky through two windows that are portals: the card draws the sky's samples through them as the engine does. */
  portalRoom: () => portalRoom(true),
};

/**
 * G16: a delta light's highlight on perfectly smooth glass (roughness 0, the engine's narrowest lobe, alpha 0.001): a point light over the
 * ball, nothing else lit (a black surroundings, no floor), so the picture is the highlight and what the glass makes of it. The spike is
 * smaller than a pixel: only the pixel's own jitter finds it, and one render of 4096 samples is off by 5 % in its block on either side.
 * tools/gpu-seeds.mjs compares the card with the engine over many seeds.
 */
function highlight(m: Partial<RsbMaterial>, lamp: RsbLight): RsbScene {
  return vessels([m], [{ mesh: sphere(34), material: 0, at: [0, 0] }], { lights: [lamp], environment: { ...defaultEnvironment(), strength: 0, backgroundMode: 1, backgroundColor: [0, 0, 0] }, floor: { mode: 0, z: 0, color: [0, 0, 0] } });
}

/**
 * G15: scenes measured at equal time (tools/g15-equal-time.mjs) beside the caustic cases of GPU_CASES: the generated lens with its
 * multicoat (O7's open case), and the app's example as a person would light a glass product, at the size of a viewport, with
 * Advanced ▸ Caustics on at Medium (what tools/gpu-project-check.mjs calls causticGlass: a tinted glass body, a crystal cap).
 */
export const TIMED_CASES: Record<string, () => RsbScene> = {
  lensCoated: () => lensScene(true),
  /** G16: a point light's highlight on a smooth glass ball, alone (tools/gpu-seeds.mjs: the card against the engine over many seeds). */
  highlightGlass: () => highlight({ ...CLEAR, roughness: 0 }, light({ kind: 3, position: [-140, -110, 250], sizeX: 0, sizeY: 0, power: 12 })),
  /** G16: G15's `causticSpot` with a smooth ball and no photons: the highlight of its 8 mm bulb, which G15 measured 20 % dimmer on the card from one seed. */
  highlightSpot: () => caustic([{ ...CLEAR, roughness: 0 }], [{ mesh: sphere(34), material: 0, at: [0, 0] }], { lights: [light({ kind: 4, position: [-140, -110, 250], direction: [140, 110, -225], up: [0, 0, 1], sizeX: 8, sizeY: 8, power: 6, spreadDeg: 14, angleDeg: 4 })] }, {}),
  projectCaustic: () => {
    let s = reduce(createInitialState(), { type: 'scene/addModel', payload: buildExample({} as never), replace: true });
    s = reduce(s, { type: 'camera/frame' });
    for (const [key, preset] of [['cap', 'CRYSTAL'], ['body', 'GLASS_TINT']] as const) {
      const part = Object.values(s.scene.nodes).find((n) => (n as { key?: string }).key === key) as { material: string };
      s = { ...s, materials: { ...s.materials, [part.material]: instanceFromPreset(part.material as never, preset, 121)! } };
    }
    return projectScene(s, { width: 640, height: 360, maxSamples: 64, maxSeconds: 0, caustics: { mode: 'ON', quality: 'MEDIUM' } }).scene;
  },
};
