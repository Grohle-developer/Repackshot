// G12: the scenes the GPU tracer is compared with the engine on for the effects: the section view, the rain, dust and snow on the
// parts, in the air and on the floor, and the ambient effects' particles (tools/gpu-check.mjs, tests/g12-gpu-effects.test.ts).
// They go into the other scenes' record (`GPU_CASES`) when this file is imported.

import { DROP_TAIL, DROP_TIP } from '../../src/data/effects';
import type { FxamFields } from '../../src/core/effects';
import { defaultMaterial, type RsbMaterial, type RsbScene, type RsbWetFloor, type RsbWetPart } from '../../src/io/rsb';
import { readEffectsBlock, wantsEffectsBlock, type RtEffectsExports } from '../../src/render/gpu/effects';
import { base, GPU_CASES, material, MIXED, RED, WHITE } from './gpu-scene';
import { box, moved } from './programs-scene';

const THIN = 2;

/** A set of particles with the defaults of an effect that has none of the optional parts. */
function fxam(p: Partial<FxamFields>): FxamFields {
  return {
    kind: 0, seed: 11, time: 0, count: 1000, regionCenter: [0, 0, 80], regionHalf: [160, 120, 90], band: [0, 0], sizeMm: 2, sizeVar: 0.3, shape: 0,
    fallSpeed: 0, fallVar: 0, wind: [0, 0, 0], turbulence: [0, 0, 0], cloudCenter: [0, 0, 0], cloudRadius: 0, cloudSoftness: 0, materialId: 0, tintVar: 0,
    flags: 7, streak: 0, gravity: 1, energy: 0, spin: 0, palette: [], forward: 0, forwardG: 0, mix: [0, 0, 0, 0], dropTail: DROP_TAIL, dropTip: DROP_TIP, shapeVar: 0, ...p,
  };
}

/** `scene` with one more material, which effect `p` is made of. */
function withEffects(scene: RsbScene, m: Partial<RsbMaterial>, ...p: Partial<FxamFields>[]): RsbScene {
  const materials = [...scene.materials, material(m)];
  return { ...scene, materials, effects: p.map((e) => fxam({ materialId: materials.length - 1, ...e })) };
}

const DUST: Partial<RsbMaterial> = { baseColor: [0.85, 0.8, 0.7], roughness: 0.9 };
const GLASS: Partial<RsbMaterial> = { kind: 1, baseColor: [1, 1, 1], roughness: 0, ior: 1.33, transmission: 1 };

/** The first part's triangles (object space) and a weather over them: wet on one side, dust on another, snow above, with `drops` on its top. */
function weatherOf(scene: RsbScene, instance: number, mix: { wet: number; dust: number; snow: number }, drops: number, motes: boolean): RsbWetPart {
  const m = scene.meshes[scene.instances![instance].mesh];
  const n = Math.floor(m.indices.length / 3);
  const R = 6;
  const resolution = new Uint8Array(n).fill(R);
  const values: number[] = [];
  const dropList: RsbWetPart['drops'] = [];
  for (let t = 0; t < n; t++) {
    const c = [0, 1, 2].map((k) => [0, 1, 2].map((a) => m.positions[m.indices[t * 3 + k] * 3 + a]));
    for (let j = 0; j <= R; j++) {
      for (let i = 0; i + j <= R; i++) {
        const w = [1 - (i + j) / R, i / R, j / R];
        const p = [0, 1, 2].map((a) => c[0][a] * w[0] + c[1][a] * w[1] + c[2][a] * w[2]);
        const side = (p[0] > 0 ? 1 : 0.35) * mix.wet;
        values.push(Math.round(255 * Math.min(1, side)), Math.round(255 * Math.min(1, (p[1] > 0 ? 0.9 : 0.1) * mix.dust)), Math.round(150 * (p[2] > 20 ? mix.snow : 0)));
      }
    }
    const up = [0, 1, 2].every((k) => m.positions[m.indices[t * 3 + k] * 3 + 2] === m.positions[m.indices[t * 3] * 3 + 2]) && m.positions[m.indices[t * 3] * 3 + 2] > 0;
    if (up) {
      for (const w of [[1 / 3, 1 / 3, 1 / 3], [0.6, 0.2, 0.2], [0.2, 0.6, 0.2], [0.2, 0.2, 0.6], [0.45, 0.45, 0.1]]) {
        if (dropList.length >= drops) break;
        const g = [0, 1, 2].map((a) => c[0][a] * w[0] + c[1][a] * w[1] + c[2][a] * w[2]);
        dropList.push({ triangle: t, position: [g[0], g[1], g[2]] as const, radius: 3 + ((t + dropList.length) % 4) * 1.5 });
      }
    }
  }
  return { instance, resolution, values: Uint8Array.from(values), capAngleDeg: 70, porosity: 0.8, drops: dropList, ...(motes ? { motes: { sizeMm: 1.2, sizeVar: 0.4, seed: 5 } } : {}) };
}

/** The studio floor under rain, dust and snow: a grid of cells with blobs of each. */
function floorWeather(wet: number, dust: number, snow: number, fine = false): RsbWetFloor {
  const n = 48;
  const values = new Uint8Array(n * n * 3);
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      const x = i - n / 2; const y = j - n / 2;
      const k = (j * n + i) * 3;
      if (fine) {
        const on = (i + j) % 2 === 0 ? 1 : 0;
        values[k] = Math.round(255 * wet * on); values[k + 1] = Math.round(255 * dust * (1 - on)); values[k + 2] = Math.round(120 * snow * (i % 3 === 0 ? 1 : 0));
        continue;
      }
      values[k] = Math.round(255 * wet * (x < 4 ? 1 : 0.2));
      values[k + 1] = Math.round(255 * dust * (y > 0 ? 0.8 : 0));
      values[k + 2] = Math.round(120 * snow * (x > 8 ? 1 : 0));
    }
  }
  return { nx: n, ny: n, x0: -240, y0: -240, cell: 10, z: 0, porosity: 0.7, values };
}

/** The scene with a floor that has weather on it: parts of one material, so that the picture is the floor's. */
function wetFloorOn(floorMode: number, wet: number, dust: number, snow: number, fine = false): RsbScene {
  return { ...base([WHITE, RED], { floor: { mode: floorMode, z: 0, color: [0.5, 0.45, 0.4] }, ...(floorMode === 2 ? { environment: { ...base([WHITE]).environment, backgroundMode: 1 } } : {}) }), wetFloor: floorWeather(wet, dust, snow, fine) };
}

/** The cut through the middle of the parts, the front half removed: `plane` goes through (0, 0). */
function cut(materials: Partial<RsbMaterial>[], cap: boolean, patch: Partial<RsbScene> = {}): RsbScene {
  return { ...base(materials, patch), section: { normal: [0, -1, 0], distance: 0, cap } };
}

/** A big flat slab under the parts: a closed box, not capped when the studio's. */
function slab(flags: number): { mesh: RsbScene['meshes'][number]; flags: number } {
  const m = moved(box([-200, -200, -4], [200, 200, 0]));
  return { mesh: { positions: m.positions, normals: m.normals, indices: m.indices, materialId: 1 }, flags };
}

Object.assign(GPU_CASES, {
  /** The cut, capped: the box, the cylinder and the ball it goes through show their section; the ball in front is gone. */
  sectionCut: () => cut(MIXED, true),
  /** The cut, not capped: the inside of each part. */
  sectionOpen: () => cut(MIXED, false),
  /** The cut with a studio floor that it does not cut (a set's piece) and a thin part that is not capped. */
  sectionStudio: () => {
    const s = cut([WHITE, RED, { ...MIXED[2], flags: THIN, transmission: 1, kind: 1 }, WHITE], true);
    const { mesh, flags } = slab(2);
    const meshes = [...s.meshes, mesh];
    return { ...s, meshes, instances: [...s.instances!, { mesh: meshes.length - 1, transform: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, -0.1], materialId: 1, flags }], floor: { ...s.floor, mode: 0 } };
  },
  /** Dust in the air: spheres with the forward lobe, lit from behind. */
  motes: () => withEffects(base(MIXED), DUST, { count: 4000, sizeMm: 1.6, forward: 0.5, forwardG: 0.7, shape: 0 }),
  /** Flakes: discs, thin walls, tinted by a palette. */
  snowflakes: () => withEffects(base(MIXED), { baseColor: [0.9, 0.92, 1] as [number, number, number], roughness: 0.8 }, { count: 1500, sizeMm: 4, shape: 1, tintVar: 0.4, palette: [[1, 1, 1], [0.8, 0.9, 1]] }),
  /** Rain: streaks of clear water, which the rough paths cross straight. */
  rain: () => withEffects(base(MIXED), GLASS, { count: 1200, sizeMm: 1.4, shape: 2, streak: 0.05, fallSpeed: 6, wind: [0.4, 0, 0] }),
  /** Drops with their tails, in a mix of shapes, with a tint and the camera not seeing the discs' effect. */
  dropShapes: () => withEffects(base(MIXED), GLASS, { count: 900, sizeMm: 3, shape: 3, shapeVar: 0.4 }),
  rainCam: () => withEffects(base(MIXED), GLASS, { count: 1200, sizeMm: 1.4, shape: 2, streak: 0.05, fallSpeed: 6, flags: 1 }),
  rainNoShadow: () => withEffects(base(MIXED), GLASS, { count: 1200, sizeMm: 1.4, shape: 2, streak: 0.05, fallSpeed: 6, flags: 3 }),
  rainShadowOnly: () => withEffects(base(MIXED), GLASS, { count: 1200, sizeMm: 1.4, shape: 2, streak: 0.05, fallSpeed: 6, flags: 5 }),
  mixed: () => withEffects(base(MIXED), { baseColor: [0.9, 0.5, 0.2] as [number, number, number], roughness: 0.4 }, { count: 1500, sizeMm: 3, shape: 0, mix: [1, 1, 1, 1], tintVar: 0.5, shapeVar: 0.5, streak: 0.04 }),
  /** Particles the camera does not see (they still shade, reflect and cast shadows), and ones only the camera sees. */
  unseen: () => withEffects(base(MIXED), { baseColor: [0.2, 0.7, 0.3] as [number, number, number], roughness: 0.5 }, { count: 600, sizeMm: 6, flags: 6 }, { count: 600, sizeMm: 6, flags: 1, seed: 3 }),
  /** Specks thinner than a pixel, widened for the camera and weighed by their coverage. */
  specks: () => withEffects(base(MIXED), { baseColor: [0.95, 0.9, 0.2] as [number, number, number], roughness: 0.7 }, { count: 20000, sizeMm: 0.3, sizeVar: 0.5 }),
  /** Rain and dust on the parts: a wet film darkening what is porous, its drops, a layer of dust and its grains, snow. */
  wetParts: () => {
    const s = base(MIXED);
    return { ...s, wetParts: [weatherOf(s, 0, { wet: 1, dust: 0.5, snow: 0.6 }, 6, false), weatherOf(s, 2, { wet: 0.8, dust: 0, snow: 0 }, 0, false)] };
  },
  dustParts: () => {
    const s = base(MIXED);
    return { ...s, wetParts: [weatherOf(s, 0, { wet: 0, dust: 1, snow: 0 }, 0, true), weatherOf(s, 3, { wet: 0.5, dust: 1, snow: 0 }, 0, true)] };
  },
  /** Drops in the air: a drip and a splash as spheres of water. */
  flight: () => ({ ...base(MIXED), wetFalling: Array.from({ length: 24 }, (_, k) => ({ instance: 0xffffffff, position: [-60 + (k % 8) * 18, -30 + Math.floor(k / 8) * 30, 70 + k * 3] as const, radius: 2 + (k % 3) })) }),
  /** The visible floor and the shadow catcher under rain, dust and snow. */
  wetFloor: () => wetFloorOn(1, 1, 0.6, 0.6),
  wetCatcher: () => wetFloorOn(2, 0.9, 0.5, 0.5),
  /** The floor's cells one by one (a checker of wet and dust), whose blend is the picture. */
  wetFloorFine: () => wetFloorOn(1, 1, 0.9, 0.8, true),
  /** A few big capsules, whose ends and sides are in the picture. */
  streaks: () => withEffects(base(MIXED), { baseColor: [0.9, 0.3, 0.2] as [number, number, number], roughness: 0.4 }, { count: 90, sizeMm: 9, shape: 2, streak: 0.09, fallSpeed: 6, regionHalf: [110, 80, 70] }),
  /** Discs of a material that is clear in part: thin walls that let light straight through. */
  flakesClear: () => withEffects(base(MIXED), { baseColor: [0.9, 0.95, 1] as [number, number, number], roughness: 0.2, transmission: 0.9 }, { count: 600, sizeMm: 7, shape: 1, regionHalf: [110, 80, 70] }),
  /** Many drops on the parts, whose shadows fall on them (a drop's cap is a thin wall of water). */
  drips: () => {
    const s = base(MIXED);
    return { ...s, wetParts: [weatherOf(s, 0, { wet: 0.4, dust: 0, snow: 0 }, 40, false), weatherOf(s, 1, { wet: 0.4, dust: 0, snow: 0 }, 40, false)] };
  },
});

void defaultMaterial;

/** The scene as the card gets it: with the engine's effects (render/gpu/effects.ts), when it has any (src/main.ts does the same with the page's own module). Throws when the engine refuses the scene. */
export function withEffectsBlock<T extends RsbScene>(scene: T, rt: object, bytes: Uint8Array): T {
  if (!wantsEffectsBlock(scene)) return scene;
  const fx = readEffectsBlock(rt as RtEffectsExports, bytes, 'check');
  if (!fx) throw new Error('the engine refuses this scene');
  return { ...scene, fx };
}
