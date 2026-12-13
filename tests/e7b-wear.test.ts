// Phase E7b: the wear of what E7 left out. A wear that goes by the scene (`WearProps.around`) sees the part's modelled
// fillets, the parts next to it and the scene's vertical; one drawn before keeps its bytes. The Fast preview bakes a
// part's own variant, and the thumbnails show the wear. With rt.wasm, each is checked against the engine's picture (its
// albedo pass: what the surface is, without the light).

import { mkdirSync, writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { instanceFromPreset, plainInstance, type MaterialInstance } from '../src/core/materials';
import { cloneGraph, minimalGraph, newNode, outputNode } from '../src/core/material-graph';
import { bakedSphere, bakeProgram, planBake, readOutputs, THUMB_BAKE, type BakePlan, type BakeResult } from '../src/core/material-preview';
import { compileGraph, encodeProgram, OP, withoutSurroundings, withSceneUp, WORDS, type Program } from '../src/core/material-program';
import { ProgramRunner } from '../src/core/material-interp';
import { registerMesh, type MeshData } from '../src/core/meshes';
import type { NodeId, SceneNode } from '../src/core/scene';
import { createInitialState, reduce, type ProjectState } from '../src/core/store';
import { newWear, settleWear } from '../src/core/wear';
import { buildWearGraph, wearGraph, wearVariant, wornVariants } from '../src/core/wear-graph';
import type { WearProps, WearType } from '../src/data/types';
import { encodePng } from '../src/io/image';
import { parseProject, serializeProject } from '../src/io/project';
import { projectScene, tonemapFor, writeRsb, type SceneView } from '../src/io/rsb';
import { programsView } from '../src/render/engine';
import { GraphBakes } from '../src/render/graph-preview';
import { exactBytes } from '../src/render/tiles';
import { thumbKey } from '../src/ui/names';
import { box, moved } from './browser/programs-scene';
import { loadRt, renderWithPasses, RT_WASM } from './wasm-engine';
import { cellMaterial, roundBox, wearCell } from './wear-scene';

const NONE: Record<WearType, number> = { edges: 0, scratches: 0, smudges: 0, dust: 0, dirt: 0, patina: 0, roughVar: 0, dents: 0 };
const VIEW: SceneView = { width: 64, height: 64, maxSamples: 4, maxSeconds: 0, textures: true, programs: true };

const fnv = (bytes: Uint8Array): string => {
  let h = 0x811c9dc5;
  for (const b of bytes) h = Math.imul(h ^ b, 0x01000193) >>> 0;
  return h.toString(16);
};
const ops = (p: Program): number[] => Array.from({ length: p.code.length / WORDS }, (_, i) => p.code[i * WORDS]);
const mean = (a: number[]) => a.reduce((x, y) => x + y, 0) / a.length;
function correlation(a: number[], b: number[]): number {
  const [ma, mb] = [mean(a), mean(b)];
  let [num, da, db] = [0, 0, 0];
  for (let i = 0; i < a.length; i++) {
    num += (a[i] - ma) * (b[i] - mb);
    da += (a[i] - ma) ** 2;
    db += (b[i] - mb) ** 2;
  }
  return num / Math.sqrt(da * db);
}

interface PartSpec {
  id: string;
  mesh: MeshData;
  position?: [number, number, number];
  rotation?: [number, number, number];
}

/** A scene of parts in one library material with only the wear given (the master at 1). */
function sceneOf(parts: PartSpec[], preset: string, wear: Partial<WearProps>, tag: string): ProjectState {
  const nodes: Record<NodeId, SceneNode> = {};
  for (const p of parts) {
    nodes[p.id] = { id: p.id, name: p.id, kind: 'PART', parent: 'model', children: [], transform: { position: p.position ?? [0, 0, 0], rotation: p.rotation ?? [0, 0, 0], scale: [1, 1, 1] }, visible: true, locked: false, mesh: registerMesh(`e7b:${tag}:${p.id}`, p.mesh), material: 'm', smooth: true } as SceneNode;
  }
  nodes.model = { id: 'model', name: 'model', kind: 'MODEL', parent: null, children: parts.map((p) => p.id), transform: { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] }, visible: true, locked: false } as SceneNode;
  let s = reduce(createInitialState(), { type: 'scene/addModel', payload: { nodes, roots: ['model'], materials: { m: instanceFromPreset('m', preset, 150)! } }, replace: true });
  s = reduce(s, { type: 'material/setWear', id: cellMaterial(s), patch: { ...NONE, amount: 1, colorVar: 0, ...wear } });
  return s;
}
const partId = (s: ProjectState, name: string): NodeId => Object.values(s.scene.nodes).find((n) => n.name === name)!.id;
const materialOf = (s: ProjectState): MaterialInstance => s.materials[cellMaterial(s)];
const set = (s: ProjectState, patch: Partial<WearProps>): ProjectState => reduce(s, { type: 'material/setWear', id: cellMaterial(s), patch });
/** The same project as v0.1.34 left it: its wear does not say whether it goes by the scene. */
function before(s: ProjectState): ProjectState {
  const id = cellMaterial(s);
  const { around, ...wear } = s.materials[id].wear;
  void around;
  return { ...s, materials: { ...s.materials, [id]: { ...s.materials[id], wear } } };
}

describe('old projects keep their look', () => {
  it('a wear drawn by v0.1.34 writes the bytes that version wrote', () => {
    // Taken at the commit this phase started from (894ba5c), where `around` did not exist. COPPER's were re-taken at M4, which
    // changed the catalogue's copper on purpose (its base colour is now copper's measured reflectivity, and the wear's edge
    // substrate derives from it); the `around` logic they pin did not change (CAR_PAINT's are those of v0.1.34 still).
    for (const [preset, basic, want] of [
      ['COPPER', 'WORKSHOP', ['e2edbd5d', 'b3d8b0aa', '162c51c9']],
      ['CAR_PAINT', 'ALL', ['e877b7f8', '730d5c93', 'cbbd745c']],
    ] as const) {
      const s = wearCell(preset, basic);
      expect(projectScene(before(s), VIEW).scene.programs!.map((p) => fnv(p.bytes)), preset).toEqual(want);
      expect(projectScene(set(s, { around: false }), VIEW).scene.programs!.map((p) => fnv(p.bytes)), preset).toEqual(want);
      expect(projectScene(s, VIEW).scene.programs!.map((p) => fnv(p.bytes)), preset).not.toEqual(want);
    }
  });

  it('a new material goes by the scene; a wear that shows in a file of before does not, one that draws nothing does', async () => {
    expect(newWear('COPPER')!.around).toBe(true);
    expect(plainInstance('m', 'x', {}).wear.around).toBe(true);
    const shown: WearProps = { ...newWear('COPPER')!, amount: 0.5, around: undefined };
    delete shown.around;
    expect(settleWear(shown, 'COPPER')).toBe(shown);
    expect(settleWear({ ...shown, amount: 0 }, 'COPPER').around).toBe(true);
    // Whatever the file says is taken as it is.
    for (const around of [true, false]) for (const amount of [0, 0.5]) expect(settleWear({ ...shown, amount, around }, 'COPPER').around).toBe(around);
    // Through a project file.
    const s = wearCell('COPPER', 'WORKSHOP');
    const id = cellMaterial(s);
    for (const [state, want] of [
      [s, true],
      [before(s), undefined],
      [set(s, { around: false }), false],
    ] as const) expect(parseProject(await serializeProject(state).text()).materials[id].wear.around).toBe(want);
  });

  it('"Apply to the whole model" takes it along', () => {
    let s = sceneOf([{ id: 'a', mesh: moved(box([0, 0, 0], [10, 10, 10])) }], 'COPPER', { dust: 1 }, 'all');
    const id = cellMaterial(s);
    const other = { ...instanceFromPreset('other', 'CHROME', 100)!, id: 'other' };
    s = { ...s, materials: { ...s.materials, other }, scene: { ...s.scene, nodes: { ...s.scene.nodes, [partId(s, 'a')]: { ...s.scene.nodes[partId(s, 'a')], faceMaterials: [{ start: 0, count: 2, material: 'other' }] } } } };
    const off = reduce(set(s, { around: false }), { type: 'material/wearToModel', id });
    expect(off.materials.other.wear.around).toBe(false);
    expect(reduce(s, { type: 'material/wearToModel', id }).materials.other.wear.around).toBe(true);
  });
});

describe('what the graph reads', () => {
  const worn = (patch: Partial<WearProps>): MaterialInstance => {
    const m = instanceFromPreset('m', 'CAR_PAINT', 150)!;
    return { ...m, wear: { ...m.wear, ...NONE, amount: 1, colorVar: 0, ...patch } };
  };
  const compiled = (m: MaterialInstance) => compileGraph(buildWearGraph(m)!).program!;

  it('fillets, what is near and the scene’s vertical; the sharp folds and the part’s Z for a wear of before', () => {
    const all = { edges: 1, dirt: 1, dust: 1 };
    const now = compiled(worn(all));
    expect(ops(now)).toEqual(expect.arrayContaining([OP.ROUND, OP.NEAR]));
    expect(ops(now)).not.toContain(OP.EDGE);
    expect(ops(now)).not.toContain(OP.CAVITY);
    expect(now.sceneUp).toBeTypeOf('number');
    const then = compiled(worn({ ...all, around: false }));
    expect(ops(then)).toEqual(expect.arrayContaining([OP.EDGE, OP.CAVITY, OP.VZ]));
    expect(ops(then)).not.toContain(OP.ROUND);
    expect(then.sceneUp).toBeUndefined();
    expect(then.uses.surroundings).toBeUndefined();
  });

  it('an engine that does not look around the point gets the folds in their place, and nothing else changes', () => {
    const p = compiled(worn({ edges: 1, dirt: 1 }));
    const q = withoutSurroundings(p);
    expect(ops(q).map((o) => (o === OP.EDGE ? OP.ROUND : o === OP.CAVITY ? OP.NEAR : o))).toEqual(ops(p));
    expect(ops(q)).not.toContain(OP.ROUND);
    expect(ops(q)).not.toContain(OP.NEAR);
    expect(q.consts).toEqual(p.consts);
    // The engine's word: bit 15 (rt_core::FEATURE_SURROUNDINGS).
    expect(programsView(1 | 2 | 32)).toEqual({ programs: true, surroundings: false });
    expect(programsView(1 | 2 | 32 | 32768)).toEqual({ programs: true });
    expect(programsView(32768)).toEqual({});
    const s = sceneOf([{ id: 'a', mesh: moved(box([0, 0, 0], [10, 10, 10])) }], 'CAR_PAINT', { edges: 1, dirt: 1, perObject: false }, 'old-engine');
    const [now, old] = [projectScene(s, VIEW).scene, projectScene(s, { ...VIEW, surroundings: false }).scene];
    expect(fnv(now.programs![0].bytes)).not.toBe(fnv(old.programs![0].bytes));
    expect(fnv(old.programs![0].bytes)).toBe(fnv(projectScene(set(s, { around: false }), VIEW).scene.programs![0].bytes));
  });

  it('the vertical has constants of its own, whatever else is (0, 0, 1) in the graph', () => {
    // A colour (0, 0, 1) and the vertical: turning the vertical must not turn the blue.
    const g = cloneGraph(minimalGraph(worn({})));
    const blue = newNode('COLOR', 'n90', 0, 0)!;
    blue.params.color = [0, 0, 1];
    const up = newNode('GEOMETRY', 'n91', 0, 0)!;
    g.nodes.push(blue, up);
    const out = outputNode(g)!;
    g.links = [
      { from: 'n90', output: 'color', to: out.id, input: 'baseColor' },
      { from: 'n91', output: 'upScene', to: out.id, input: 'roughness' },
    ];
    const { program } = compileGraph(g);
    const turned = withSceneUp(program!, [1, 0, 0]);
    const changed = [...turned.consts].flatMap((x, i) => (x === program!.consts[i] ? [] : [i]));
    expect(changed).toEqual([program!.sceneUp, program!.sceneUp! + 2]);
    expect([...program!.consts.slice(program!.sceneUp, program!.sceneUp! + 3)]).toEqual([0, 0, 1]);
    const at = (p: Program, N: [number, number, number]) => {
      const run = new ProgramRunner(p);
      run.setPoint({ P: [0, 0, 0], N, UV0: [0, 0, 0], UV1: [0, 0, 0], I: N, T: [0, 1, 0], B: [0, 0, 1], dUVdT: [0, 0, 0], dUVdB: [0, 0, 0] });
      run.run();
      const o = readOutputs(run, p);
      return { colour: o.baseColor, up: o.roughness };
    };
    expect(at(program!, [1, 0, 0])).toEqual({ colour: [0, 0, 1], up: 0 });
    expect(at(turned, [1, 0, 0])).toEqual({ colour: [0, 0, 1], up: 1 });
  });

  it('a turned part has its own copy with the vertical in its space; upright ones share the material', () => {
    const mesh = moved(box([-10, -10, -10], [10, 10, 10]));
    const s = sceneOf(
      [
        { id: 'upright', mesh },
        { id: 'spun', mesh, position: [40, 0, 0], rotation: [0, 0, 73] },
        { id: 'lying', mesh, position: [80, 0, 0], rotation: [90, 0, 0] },
        { id: 'lying2', mesh, position: [120, 0, 0], rotation: [90, 0, 0] },
      ],
      'COPPER',
      { dust: 1, perObject: false },
      'copies',
    );
    const { scene } = projectScene(s, VIEW);
    expect(scene.materials).toHaveLength(2);
    const at = scene.instances!.map((i) => i.materialId);
    expect(at).toEqual([0, 0, 1, 1]);
    const program = compileGraph(wearGraph(materialOf(s))!).program!;
    // Turned 90° about X, the part's Y points up in the scene.
    expect(fnv(scene.programs![1].bytes)).toBe(fnv(encodeProgram(withSceneUp(program, [0, 1, 0]))));
    // A model turned as a whole turns its parts too.
    const model = Object.values(s.scene.nodes).find((n) => n.kind === 'MODEL')!.id;
    const tipped = reduce(s, { type: 'scene/setTransform', id: model, transform: { rotation: [-90, 0, 0] } });
    expect(projectScene(tipped, VIEW).scene.materials.length).toBeGreaterThan(2);
    // A wear of before has one material, however the parts are turned.
    expect(projectScene(before(s), VIEW).scene.materials).toHaveLength(1);
  });
});

describe('Fast mode and the thumbnails', () => {
  it('the variants a material’s parts fall in', () => {
    const s = wearCell('COPPER', 'WORKSHOP');
    const m = materialOf(s);
    const want = [...new Set(['base', 'post', 'ball'].map((p) => wearVariant(m, partId(s, p))))].sort((a, b) => a - b);
    expect(wornVariants(s, m)).toEqual(want);
    expect(want.length).toBeGreaterThan(1);
    expect(wornVariants(s, { ...m, wear: { ...m.wear, perObject: false } })).toEqual([0]);
    expect(wornVariants(s, { ...m, wear: { ...m.wear, amount: 0 } })).toEqual([]);
  });

  it('each variant has a bake of its own, at its own size, and one forgotten takes no late result', async () => {
    const s = wearCell('COPPER', 'WORKSHOP');
    const m = materialOf(s);
    const asked: { program: Program; size: number; channel: string; done: (r: BakeResult | null) => void }[] = [];
    const workers = { bake: (program: Program, _plan: BakePlan, size: number, channel: string) => new Promise<BakeResult | null>((done) => asked.push({ program, size, channel, done })) };
    let readies = 0;
    const textures = { apply: () => undefined, setBaked: () => undefined };
    const bakes = new GraphBakes(() => textures as never, () => readies++);
    bakes.setWorkers(workers as never);
    const { MeshPhysicalMaterial } = await import('three');
    const [a, b] = [new MeshPhysicalMaterial(), new MeshPhysicalMaterial()];
    bakes.apply(a, { ...m, graph: wearGraph(m, 0)! }, s);
    bakes.apply(b, { ...m, graph: wearGraph(m, 7)! }, s, undefined, `${m.id}|7`, 256);
    expect(asked.map((x) => [x.channel, x.size])).toEqual([
      [`fast:${m.id}:quick`, 128],
      [`fast:${m.id}`, 512],
      [`fast:${m.id}|7:quick`, 128],
      [`fast:${m.id}|7`, 256],
    ]);
    expect(asked[0].program.consts).not.toEqual(asked[2].program.consts);
    // Asked again with nothing changed: nothing more is baked.
    bakes.apply(b, { ...m, graph: wearGraph(m, 7)! }, s, undefined, `${m.id}|7`, 256);
    expect(asked).toHaveLength(4);
    bakes.forget(`${m.id}|7`);
    const result: BakeResult = { size: 128, maps: {}, emissionScale: 0, values: {}, varying: [] };
    asked[2].done(result);
    asked[0].done(result);
    await new Promise((r) => setTimeout(r, 0));
    expect(readies).toBe(1);
  });

  it('its maps are a slice through the part’s front: no dust in them, as the note in the panel says', () => {
    const m = instanceFromPreset('m', 'COPPER', 150)!;
    const colour = (patch: Partial<WearProps>) => {
      const program = compileGraph(buildWearGraph({ ...m, wear: { ...m.wear, ...NONE, amount: 1, colorVar: 0, ...patch } })!).program!;
      return bakeProgram(program, [], planBake(program, null, 150), 32).varying.includes('baseColor');
    };
    expect(colour({ dust: 1 })).toBe(false);
    expect(colour({ patina: 0.8 })).toBe(true);
  });

  it('a thumbnail’s key tells a worn material from a clean one, and keeps the clean one’s', () => {
    const m = instanceFromPreset('m', 'COPPER', 150)!;
    expect(thumbKey(m)).toBe('preset:COPPER');
    const worn = (p: Partial<WearProps>) => thumbKey({ ...m, wear: { ...m.wear, amount: 0.7, ...p } });
    expect(worn({})).not.toBe('preset:COPPER');
    expect(worn({ patina: 0.9 })).not.toBe(worn({}));
    // What the sphere does not show does not make another one.
    expect(worn({ perObject: false, refSize: 2 })).toBe(worn({}));
    expect(thumbKey({ ...m, wear: { ...m.wear, amount: 0, seed: 9 } })).toBe('preset:COPPER');
    expect(bakedSphere(m)).toBeNull();
  });

  it('a worn sphere is the program on the sphere: dust on its top, patina around it', () => {
    const m = instanceFromPreset('m', 'COPPER', 150)!;
    const sphere = bakedSphere({ ...m, wear: { ...m.wear, ...NONE, amount: 1, dust: 1, colorVar: 0 } })!;
    const { maps, size } = bakeProgram(sphere.program, [], sphere.plan, 64);
    const metal = (row: number) => mean(Array.from({ length: size }, (_, i) => maps.metal![(row * size + i) * 4]));
    // Rows from the top: dust (not a metal) on the cap, the bare copper from the equator down.
    expect(metal(4)).toBeLessThan(200);
    expect(metal(40)).toBe(255);
    expect(metal(60)).toBe(255);
  });
});

// --- Against the engine's picture -------------------------------------------------------------------

interface Shot {
  size: number;
  albedo: Float32Array;
  normal: Float32Array;
  part: Uint32Array;
}

async function shoot(s: ProjectState, azimuth: number, elevation: number, distance: number, target: [number, number, number], size = 160): Promise<Shot> {
  const rt = await loadRt();
  let t = reduce(s, { type: 'render/set', patch: { width: size, height: size } });
  t = reduce(t, { type: 'camera/set', id: t.camera.active, patch: { azimuth, elevation, distance, target, focalMm: 100, fstop: 0 } });
  const { scene } = projectScene(t, { width: size, height: size, maxSamples: 8, maxSeconds: 0, textures: true, programs: true });
  // Albedo, normal and part.
  const { passes } = renderWithPasses(rt, writeRsb(scene), size, size, 8, 1 | 2 | 8);
  return { size, albedo: passes.albedo!, normal: passes.normal!, part: passes.partId! };
}

/**
 * The pixels of a part (its place in the scene's instances): where in its own extent in the picture, 0 to 1, u right and
 * v up. Not the ones on its outline or on a sharp edge, whose albedo is of both sides.
 */
function pixelsOf(shot: Shot, instance: number): { u: number; v: number; i: number }[] {
  const at: [number, number, number][] = [];
  for (let i = 0; i < shot.part.length; i++) if (shot.part[i] === instance + 1) at.push([i % shot.size, Math.floor(i / shot.size), i]);
  const [x0, x1] = [Math.min(...at.map((p) => p[0])), Math.max(...at.map((p) => p[0]))];
  const [y0, y1] = [Math.min(...at.map((p) => p[1])), Math.max(...at.map((p) => p[1]))];
  const n = (i: number) => [...shot.normal.subarray(i * 3, i * 3 + 3)];
  const inside = (i: number) => [-1, 1, -shot.size, shot.size].every((d) => shot.part[i + d] === shot.part[i] && n(i).reduce((a, x, k) => a + x * n(i + d)[k], 0) > 0.75);
  return at.filter(([, , i]) => inside(i)).map(([x, y, i]) => ({ u: (x + 0.5 - x0) / (x1 + 1 - x0), v: 1 - (y + 0.5 - y0) / (y1 + 1 - y0), i }));
}
const rgbAt = (shot: Shot, i: number) => [shot.albedo[i * 3], shot.albedo[i * 3 + 1], shot.albedo[i * 3 + 2]];
const far = (a: readonly number[], b: readonly number[]) => Math.max(...a.slice(0, 3).map((x, k) => Math.abs(x - b[k])));
const share = <T>(a: T[], f: (x: T) => boolean) => {
  expect(a.length).toBeGreaterThan(20);
  return a.filter(f).length / a.length;
};
const toLinear = (b: number) => (b / 255 <= 0.04045 ? b / 255 / 12.92 : ((b / 255 + 0.055) / 1.055) ** 2.4);

/** A block with its upright edges modelled round (3 mm), and a post, round too, standing on it. */
const block = (): PartSpec => ({ id: 'block', mesh: roundBox([-45, -30, 0], [45, 30, 34], 3) });
const post = (): PartSpec => ({ id: 'post', mesh: roundBox([-16, -16, 0], [16, 16, 46], 6), position: [0, -8, 34] });

describe.skipIf(!RT_WASM)('against the engine’s picture', () => {
  it('a modelled fillet wears as an edge does; the flat of the face does not', async () => {
    const s = sceneOf([block()], 'CAR_PAINT', { edges: 1, perObject: false }, 'fillet');
    const paint = materialOf(s).params.baseColor as readonly number[];
    const worn = async (state: ProjectState) => {
      const shot = await shoot(state, 0, 0, 500, [0, 0, 17]);
      // Away from the top and the bottom, whose edges are sharp.
      const px = pixelsOf(shot, 0).filter((p) => p.v > 0.25 && p.v < 0.75);
      const isWorn = (p: { i: number }) => far(rgbAt(shot, p.i), paint) > 0.05;
      return { fillets: share(px.filter((p) => Math.min(p.u, 1 - p.u) * 90 < 3), isWorn), face: share(px.filter((p) => Math.min(p.u, 1 - p.u) * 90 > 8), isWorn) };
    };
    const now = await worn(s);
    expect(now.fillets).toBeGreaterThan(0.7);
    expect(now.face).toBe(0);
    expect(await worn(before(s))).toEqual({ fillets: 0, face: 0 });
  }, 60_000);

  it('dirt gathers where one part stands on another, and fades away from the joint', async () => {
    const s = sceneOf([block(), post()], 'CAR_PAINT', { dirt: 1, perObject: false }, 'joint');
    const paint = materialOf(s).params.baseColor as readonly number[];
    const dirty = async (state: ProjectState) => {
      const shot = await shoot(state, 0, 0, 500, [0, 0, 50]);
      const isDirty = (p: { i: number }) => far(rgbAt(shot, p.i), paint) > 0.02;
      const px = pixelsOf(shot, 1);
      return { foot: share(px.filter((p) => p.v * 46 < 3), isDirty), top: share(px.filter((p) => p.v * 46 > 15), isDirty) };
    };
    const now = await dirty(s);
    expect(now.foot).toBeGreaterThan(0.7);
    expect(now.top).toBe(0);
    expect(await dirty(before(s))).toEqual({ foot: 0, top: 0 });
    // Lifted further than the dirt reaches (9 mm for a 150 mm part), the joint is gone.
    const lifted = reduce(s, { type: 'scene/setTransform', id: partId(s, 'post'), transform: { position: [0, -8, 48] } });
    expect((await dirty(lifted)).foot).toBe(0);
  }, 60_000);

  it('dust lies on what faces up in the scene, however the part is turned', async () => {
    const s = sceneOf([{ id: 'slab', mesh: moved(box([-40, -25, -25], [40, 25, 25])), rotation: [90, 0, 0] }], 'CAR_PAINT', { dust: 1, perObject: false }, 'dust');
    const paint = materialOf(s).params.baseColor as readonly number[];
    const dusty = async (state: ProjectState) => {
      const shot = await shoot(state, 0, 45, 500, [0, 0, 0]);
      const px = pixelsOf(shot, 0);
      const isDusty = (p: { i: number }) => far(rgbAt(shot, p.i), paint) > 0.05;
      return { top: share(px.filter((p) => shot.normal[p.i * 3 + 2] > 0.95), isDusty), front: share(px.filter((p) => shot.normal[p.i * 3 + 1] < -0.95), isDusty) };
    };
    const now = await dusty(s);
    expect(now.top).toBeGreaterThan(0.4);
    expect(now.front).toBe(0);
    // Before, it lay on the part's own top, which this turn puts in front.
    const then = await dusty(before(s));
    expect(then.top).toBe(0);
    expect(then.front).toBeGreaterThan(0.4);
  }, 60_000);

  it('Fast bakes of a part’s variant what the engine draws on that part', async () => {
    const plate = moved(box([-60, 0, 0], [60, 8, 90]));
    const s = sceneOf([0, 1, 2, 3].map((k) => ({ id: `plate${k}`, mesh: plate, position: [0, 40 * k, 0] as [number, number, number] })), 'COPPER', { patina: 0.8 }, 'variants');
    const m = materialOf(s);
    const k = [0, 1, 2, 3].find((j) => wearVariant(m, partId(s, `plate${j}`)) !== 0)!;
    const id = partId(s, `plate${k}`);
    let alone = s;
    for (const j of [0, 1, 2, 3]) if (j !== k) alone = reduce(alone, { type: 'scene/setTransform', id: partId(s, `plate${j}`), transform: { position: [0, 4000 + 40 * j, 0] } });
    const shot = await shoot(alone, 0, 0, 800, [0, 40 * k, 45]);
    const instance = projectScene(alone, VIEW).ids.instances.findIndex((x) => x.node === id);
    const px = pixelsOf(shot, instance).filter((p) => p.u > 0.03 && p.u < 0.97 && p.v > 0.03 && p.v < 0.97);
    const engine = px.map((p) => rgbAt(shot, p.i)[0]);
    const fast = (variant: number) => {
      const program = compileGraph(wearGraph(m, variant)!).program!;
      const plan = planBake(program, { min: [-60, 0, 0], max: [60, 8, 90] }, s.scene.partSizeMm);
      const { maps, size } = bakeProgram(program, [], plan, 256);
      // The slice through the front plane: the box's front projection, 120 mm across, about the middle of the height.
      return px.map((p) => {
        const col = Math.min(size - 1, Math.floor(p.u * size));
        const t = ((p.v - 0.5) * 90) / 120 + 0.5;
        return toLinear(maps.color![(Math.min(size - 1, Math.floor((1 - t) * size)) * size + col) * 4]);
      });
    };
    expect(correlation(engine, fast(wearVariant(m, id)))).toBeGreaterThan(0.9);
    expect(Math.abs(correlation(engine, fast(0)))).toBeLessThan(0.4);
  }, 60_000);

  it('a thumbnail’s maps are what the engine draws on a sphere of that size', async () => {
    const seg = 96;
    const p: number[] = [];
    const idx: number[] = [];
    for (let j = 0; j <= seg / 2; j++) {
      for (let i = 0; i <= seg; i++) {
        const [phi, a] = [(j / (seg / 2)) * Math.PI, (i / seg) * 2 * Math.PI];
        p.push(Math.sin(phi) * Math.cos(a), Math.sin(phi) * Math.sin(a), -Math.cos(phi));
      }
    }
    for (let j = 0; j < seg / 2; j++) {
      for (let i = 0; i < seg; i++) {
        const a = j * (seg + 1) + i;
        idx.push(a, a + 1, a + seg + 2, a, a + seg + 2, a + seg + 1);
      }
    }
    const ball: MeshData = { positions: Float32Array.from(p.map((x) => x * 50)), normals: Float32Array.from(p), indices: Uint32Array.from(idx) };
    const s = sceneOf([{ id: 'ball', mesh: ball }], 'COPPER', { patina: 0.7, dust: 0.8, perObject: false, refSize: 0.1 }, 'sphere');
    const sphere = bakedSphere(materialOf(s))!;
    const { maps, size } = bakeProgram(sphere.program, [], sphere.plan, THUMB_BAKE);
    const shot = await shoot(s, 0, 20, 700, [0, 0, 0]);
    const px = pixelsOf(shot, 0).filter((q) => Math.hypot(q.u - 0.5, q.v - 0.5) < 0.42);
    const baked = px.map(({ i }) => {
      const [x, y, z] = shot.normal.subarray(i * 3, i * 3 + 3);
      const u = (((Math.atan2(y, x) + Math.PI / 2) / (2 * Math.PI) + 0.5) % 1 + 1) % 1;
      const v = Math.asin(Math.max(-1, Math.min(1, z))) / Math.PI + 0.5;
      return toLinear(maps.color![(Math.min(size - 1, Math.floor((1 - v) * size)) * size + Math.min(size - 1, Math.floor(u * size))) * 4]);
    });
    expect(correlation(px.map((q) => rgbAt(shot, q.i)[0]), baked)).toBeGreaterThan(0.9);
  }, 60_000);
});

// docs/ui/wear-around.png: the same parts under the same wear, as v0.1.34 drew them (left) and as they are drawn now.
describe.skipIf(!process.env.REPACK_WRITE_CAPTURES || !RT_WASM)('the capture', () => {
  it('draws a wear of before beside one that goes by the scene', async () => {
    const rt = await loadRt();
    const [w, h, samples] = [480, 420, Number(process.env.REPACK_WEAR_SAMPLES) || 256];
    const parts: PartSpec[] = [block(), post(), { id: 'lying', mesh: roundBox([-10, -10, 0], [10, 10, 70], 3), position: [34, -66, 10], rotation: [0, -90, 12] }];
    let s = sceneOf(parts, 'CAR_PAINT', { edges: 0.8, dirt: 0.9, dust: 0.45, scratches: 0.3, perObject: true }, 'capture');
    s = reduce(s, { type: 'render/set', patch: { width: w, height: h } });
    s = reduce(s, { type: 'camera/set', id: s.camera.active, patch: { azimuth: 24, elevation: 30, distance: 330, target: [2, -22, 30], focalMm: 70, fstop: 0 } });
    s = { ...s, environment: { ...s.environment, background: 'COLOR', color: [0.1, 0.1, 0.1, 1] } };
    const gap = 8;
    const sheet = new Uint8Array((2 * w + gap) * h * 4).fill(255);
    for (const [k, state] of [before(s), s].entries()) {
      const t0 = performance.now();
      const { image } = renderWithPasses(rt, writeRsb(projectScene(state, { width: w, height: h, maxSamples: samples, maxSeconds: 0, textures: true, programs: true }).scene), w, h, samples, 0);
      console.log(`${k === 0 ? 'before' : 'now'}: ${((performance.now() - t0) / 1000).toFixed(1)} s`);
      const px = exactBytes(image.sum, samples, state.image.exposureEv, tonemapFor(state.image.viewTransform));
      for (let y = 0; y < h; y++) sheet.set(px.subarray(y * w * 4, (y + 1) * w * 4), (y * (2 * w + gap) + k * (w + gap)) * 4);
    }
    for (let i = 3; i < sheet.length; i += 4) sheet[i] = 255;
    mkdirSync('docs/ui', { recursive: true });
    writeFileSync('docs/ui/wear-around.png', await encodePng({ width: 2 * w + gap, height: h, data: sheet }));
  }, 1_200_000);
});
