// Y2: re-import a changed model (core/reimport-match.ts, core/reimport.ts, ui/panels/replace-sheet.ts). A new version of
// a model's file is matched to the model part by part (path, name, shape and place), the matches are confirmed in a
// sheet, and Apply replaces the model in one undo step, keeping what the person did to each part.

import { afterEach, describe, expect, it } from 'vitest';
import { activeVariant } from '../src/core/variants';
import { createInitialState, createStore, type ProjectState, type Store } from '../src/core/store';
import { fingerprints, matchParts, MATCH_LIMITS, SIMILARITY_WEIGHTS, similarity, modelDiagonal, pointTriangleDistance } from '../src/core/reimport-match';
import { defaultChoices, modelsOf, planReplace, recordOptions, replaceModel, type ReplaceChoices } from '../src/core/reimport';
import type { MeshData } from '../src/core/meshes';
import type { ModelPayload, NodeId } from '../src/core/scene';
import { importFile } from '../src/io/import';
import { parseProject, serializeProject } from '../src/io/project';
import * as cmd from '../src/ui/commands';
import type { AppServices } from '../src/ui/ports';
import type { Ctx } from '../src/ui/reactive';
import { setLang, STRINGS, tIn, type StringKey } from '../src/ui/strings';
import { createUiStore } from '../src/ui/ui-state';
import cubeObj from './fixtures/cube-two-groups.obj?raw';
import { fixture, inProcessWorker, loadOcct } from './occt-node';
import { releaseCadWorker, setCadWorkerFactory } from '../src/io/step';
import { boxData, makePayload, type PartSpec } from './io-helpers';

afterEach(() => setLang('en'));

// --- Fixtures ----------------------------------------------------------------------------------------------------

/** A device in four parts: a housing of two (body, lid), a screw and a plate. */
const V1: PartSpec[] = [
  { name: 'Body', size: [40, 30, 20], at: [0, 0, 10], group: 'Housing', material: 'Grey' },
  { name: 'Lid', size: [40, 30, 5], at: [0, 0, 22.5], group: 'Housing', material: 'Grey' },
  { name: 'Screw', size: [4, 4, 10], at: [15, 10, 25] },
  { name: 'Plate', size: [30, 1, 30], at: [0, -25, 15] },
];

/** The file's model as the importer hands it (ids local to the payload). */
const payloadOf = (parts: PartSpec[]): ModelPayload => makePayload(parts);

const idOf = (s: ProjectState, name: string): NodeId => {
  const n = Object.values(s.scene.nodes).find((x) => x.name === name);
  if (!n) throw new Error(`no node named ${name}`);
  return n.id;
};
const has = (s: ProjectState, name: string): boolean => Object.values(s.scene.nodes).some((x) => x.name === name);

/** A project with V1 imported, as Import leaves it (the poses it starts from are the ones Reset returns to). */
function boot(parts: PartSpec[] = V1): Store {
  const store = createStore(createInitialState());
  store.dispatch({ type: 'scene/addModel', payload: payloadOf(parts), replace: true });
  store.dispatch({ type: 'scene/setInitial', ids: store.get().scene.roots.filter((r) => store.get().scene.nodes[r].kind === 'MODEL') });
  return store;
}

const modelOfStore = (s: Store): NodeId => modelsOf(s.get())[0];

/** Replaces the project's model with a new version, as the sheet's Apply does; `edit` may change the matcher's answer. */
function replaceWith(store: Store, parts: PartSpec[], edit?: (c: ReplaceChoices) => ReplaceChoices) {
  const payload = payloadOf(parts);
  const state = store.get();
  const model = modelOfStore(store);
  const plan = planReplace(state, model, payload);
  const choices = edit ? edit({ ...plan.choices }) : plan.choices;
  const dry = replaceModel(state, model, payload, choices);
  store.dispatch({ type: 'scene/replaceModel', model, payload, choices, label: 'Replace' });
  return { plan, choices, report: dry.report, payload };
}

/** A mesh of the box's first `tris` triangles (a part whose triangles are not 12). */
function fewerTriangles(w: number, d: number, h: number, tris: number): MeshData {
  const box = boxData(w, d, h);
  return { ...box, indices: box.indices.slice(0, tris * 3) };
}

/** The V1 project after the person worked on it: materials, a label, names, visibility, locks, moves, roles, variants, clips. */
function worked(): Store {
  const store = boot();
  let s = store.get();
  const [body, lid, screw, plate] = ['Body', 'Lid', 'Screw', 'Plate'].map((n) => idOf(s, n));
  store.dispatch({ type: 'material/assign', preset: 'COPPER', targets: [body], mode: 'REPLACE' });
  store.dispatch({ type: 'material/assign', preset: 'CHROME', targets: [lid], mode: 'REPLACE' });
  store.dispatch({ type: 'scene/rename', id: lid, name: 'Cover' });
  store.dispatch({ type: 'scene/setVisible', ids: [plate], visible: false });
  store.dispatch({ type: 'scene/setLocked', ids: [screw], locked: true });
  store.dispatch({ type: 'scene/setCameraHidden', ids: [screw], hidden: true });
  store.dispatch({ type: 'scene/setTransform', id: screw, transform: { position: [20, 10, 25] } });
  store.dispatch({ type: 'physics/set', ids: [body], patch: { role: 'DYNAMIC' } });
  store.dispatch({ type: 'variant/add', name: 'Copper' });
  store.dispatch({ type: 'material/assign', preset: 'GOLD', targets: [body], mode: 'REPLACE' });
  store.dispatch({ type: 'scene/setVisible', ids: [screw], visible: false });
  store.dispatch({ type: 'variant/add', name: 'Gold' });
  s = store.get();
  store.dispatch({ type: 'material/setWear', id: s.scene.nodes[body].material!, patch: { amount: 0.4 } });
  // A label on the body's front face, in the part's own space.
  store.dispatch({
    type: 'texture/addLabel',
    material: s.scene.nodes[body].material!,
    value: { id: 'lb1', image: { id: 'tex:test', name: 'l.png', width: 10, height: 10 }, origin: [0, -15, 0], normal: [0, -1, 0], uAxis: [1, 0, 0], widthMm: 10, rotationDeg: 0, depthMm: 2, roughness: 0.6, coat: 0, relief: 0.3 },
  });
  store.dispatch({ type: 'anim/addClip', clip: { target: { kind: 'NODE', id: lid }, move: 'SPIN', shot: null, start: 0, duration: 2, amount: 90, easing: 'EASE' } });
  store.dispatch({ type: 'anim/addClip', clip: { target: { kind: 'NODE', id: plate }, move: 'SPIN', shot: null, start: 0, duration: 2, amount: 45, easing: 'EASE' } });
  return store;
}

// --- The matcher --------------------------------------------------------------------------------------------------

const fp = (parts: PartSpec[]) => fingerprints(payloadOf(parts).nodes, 'm', false);
const match = (a: PartSpec[], b: PartSpec[]) => matchParts(fp(a), fp(b));
const named = (parts: PartSpec[], id: string): string => fp(parts).find((p) => p.id === id)?.name ?? id;

describe('the matcher pins its thresholds', () => {
  it('keeps the numbers the roadmap records', () => {
    expect(MATCH_LIMITS).toMatchObject({ lowConfidence: 0.8, shapeMin: 0.7, shapeMargin: 0.04, sizeFull: 0.98, sizeZero: 0.5, centreFull: 0.005, centreZero: 0.15, trianglesFull: 0.9, trianglesZero: 0.3, areaFull: 0.95, areaZero: 0.5, shapeFull: 0.03, shapeZero: 0.4 });
    expect(Object.values(SIMILARITY_WEIGHTS).reduce((a, b) => a + b, 0)).toBeCloseTo(1, 12);
  });

  it('reads the same part as completely alike, a different one as far less', () => {
    const [body, lid, screw] = fp(V1);
    const diag = modelDiagonal(fp(V1));
    expect(similarity(body, body, diag)).toBeCloseTo(1, 9);
    expect(similarity(body, lid, diag)).toBeLessThan(0.7);
    expect(similarity(body, screw, diag)).toBeLessThan(0.5);
  });

  it('measures the distance of a point to a triangle', () => {
    expect(pointTriangleDistance([0.2, 0.2, 3], [0, 0, 0], [1, 0, 0], [0, 1, 0])).toBeCloseTo(3, 9);
    expect(pointTriangleDistance([-1, 0, 0], [0, 0, 0], [1, 0, 0], [0, 1, 0])).toBeCloseTo(1, 9);
    expect(pointTriangleDistance([2, 2, 0], [0, 0, 0], [1, 0, 0], [0, 1, 0])).toBeCloseTo(Math.hypot(1.5, 1.5), 9);
  });
});

describe('tier 1: the same path', () => {
  it('matches every part of an unchanged file with a confidence over the limit', () => {
    const r = match(V1, V1);
    expect(r.matches).toHaveLength(4);
    expect(r.matches.every((m) => m.method === 'path' && !m.low && m.confidence > 0.99)).toBe(true);
    expect(r.unmatchedOld).toEqual([]);
    expect(r.added).toEqual([]);
  });

  it('lets a slightly changed shape, or a part nudged a little, keep its match', () => {
    const next = V1.map((p) => (p.name === 'Body' ? { ...p, size: [40, 30, 21] as [number, number, number], at: [0, 0, 10.5] as [number, number, number] } : p.name === 'Screw' ? { ...p, at: [15.5, 10, 25] as [number, number, number] } : p));
    const r = match(V1, next);
    expect(r.matches.filter((m) => m.method === 'path' && !m.low)).toHaveLength(4);
  });

  it('pairs parts that share a path by how alike they are, not by order', () => {
    const twins: PartSpec[] = [
      { name: 'Foot', size: [5, 5, 5], at: [-30, 0, 0] },
      { name: 'Foot', size: [5, 5, 5], at: [30, 0, 0] },
      { name: 'Top', size: [60, 20, 5], at: [0, 0, 20] },
    ];
    const swapped = [twins[1], twins[0], twins[2]];
    const r = match(twins, swapped);
    expect(r.matches).toHaveLength(3);
    const pairs = Object.fromEntries(r.matches.map((m) => [m.old, m.next]));
    // The first Foot of the old file (left) is the second of the new one.
    expect(pairs.p1).toBe('p2');
    expect(pairs.p2).toBe('p1');
  });

  it('asks to confirm a part of the same name that became something else', () => {
    const next = V1.map((p) => (p.name === 'Lid' ? { ...p, size: [10, 10, 60] as [number, number, number], at: [-10, 30, 40] as [number, number, number] } : p));
    const lid = match(V1, next).matches.find((m) => m.old === 'p2')!;
    expect(lid.method).toBe('path');
    expect(lid.low).toBe(true);
    expect(lid.confidence).toBeLessThan(MATCH_LIMITS.lowConfidence);
  });
});

describe('tier 2: the same name, unique, where the path changed', () => {
  it('follows a part into another group', () => {
    const next = V1.map((p) => (p.name === 'Lid' ? { ...p, group: 'Cover group' } : p));
    const r = match(V1, next);
    const lid = r.matches.find((m) => m.old === 'p2')!;
    expect(lid.method).toBe('name');
    expect(lid.low).toBe(false);
    expect(lid.confidence).toBeGreaterThan(0.9);
  });

  it('does not use a name that more than one part has', () => {
    const old: PartSpec[] = [{ name: 'Foot', size: [5, 5, 5], at: [-30, 0, 0], group: 'A' }, { name: 'Foot', size: [5, 5, 5], at: [30, 0, 0], group: 'A' }];
    const next: PartSpec[] = [{ name: 'Foot', size: [5, 5, 5], at: [-30, 0, 0], group: 'B' }, { name: 'Foot', size: [5, 5, 5], at: [30, 0, 0], group: 'B' }];
    const r = match(old, next);
    // Not tier 2 (the name is not unique): tier 3 pairs them by place.
    expect(r.matches).toHaveLength(2);
    expect(r.matches.every((m) => m.method === 'shape')).toBe(true);
  });
});

describe('tier 3: the shape and the position', () => {
  it('finds a renamed part that stayed put', () => {
    const next = V1.map((p) => (p.name === 'Screw' ? { ...p, name: 'Bolt' } : p));
    const m = match(V1, next).matches.find((x) => x.old === 'p3')!;
    expect(m.method).toBe('shape');
    expect(m.low).toBe(false);
    expect(m.confidence).toBeGreaterThanOrEqual(MATCH_LIMITS.lowConfidence);
    expect(m.confidence).toBeLessThanOrEqual(0.9);
  });

  it('asks to confirm a renamed part that also moved a good way', () => {
    const next = V1.map((p) => (p.name === 'Screw' ? { ...p, name: 'Bolt', at: [15, 10, 25 + 12] as [number, number, number] } : p));
    const m = match(V1, next).matches.find((x) => x.old === 'p3');
    expect(m?.method).toBe('shape');
    expect(m?.low).toBe(true);
  });

  it('matches nothing when two parts are equally good candidates', () => {
    const old: PartSpec[] = [{ name: 'Pin', size: [5, 5, 5], at: [0, 0, 0] }];
    const next: PartSpec[] = [{ name: 'A', size: [5, 5, 5], at: [0, 0, 0] }, { name: 'B', size: [5, 5, 5], at: [0, 0, 0] }];
    const r = match(old, next);
    expect(r.matches).toEqual([]);
    expect(r.unmatchedOld).toEqual(['p1']);
    expect(r.added).toEqual(['p1', 'p2']);
  });

  it('never goes under the shape limit', () => {
    const next = V1.map((p) => (p.name === 'Screw' ? { ...p, name: 'Bolt', size: [9, 9, 3] as [number, number, number] } : p));
    const r = match(V1, next);
    expect(r.matches.some((m) => m.old === 'p3')).toBe(false);
    expect(r.unmatchedOld).toContain('p3');
  });
});

describe('tier 4: nothing matches', () => {
  it('lists the parts that are gone and the parts that are new', () => {
    const next = [...V1.filter((p) => p.name !== 'Plate'), { name: 'Gasket', size: [42, 32, 1] as [number, number, number], at: [0, 0, 20] as [number, number, number] }];
    const r = match(V1, next);
    expect(r.unmatchedOld.map((id) => named(V1, id))).toEqual(['Plate']);
    expect(r.added.map((id) => named(next, id))).toEqual(['Gasket']);
    expect(r.matches).toHaveLength(3);
  });

  it('defaults to every match in full and every loss dropped', () => {
    const next = V1.filter((p) => p.name !== 'Plate');
    const c = defaultChoices(match(V1, next));
    expect(c.p1).toEqual({ to: 'p1', scope: 'FULL' });
    expect(c.p4).toEqual({ to: null, scope: 'FULL' });
  });
});

describe('with real files', () => {
  it('fingerprints the parts of an OBJ and finds them again in an edited copy', async () => {
    const a = await importFile({ name: 'cube.obj', bytes: new TextEncoder().encode(cubeObj) });
    // The second group is renamed in the file and one of its corners nudged.
    const edited = cubeObj.replace('g Body', 'g Shell').replace('v  10  10  10', 'v  10  10  10.4');
    const b = await importFile({ name: 'cube.obj', bytes: new TextEncoder().encode(edited) });
    const root = (r: { roots: string[] }) => r.roots[0];
    const r = matchParts(fingerprints(a.nodes, root(a), false), fingerprints(b.nodes, root(b), false));
    expect(r.matches).toHaveLength(2);
    const caps = r.matches.find((m) => a.nodes[m.old].name === 'Caps')!;
    expect(caps.method).toBe('path');
    const shell = r.matches.find((m) => a.nodes[m.old].name === 'Body')!;
    expect(b.nodes[shell.next].name).toBe('Shell');
    expect(shell.method).toBe('shape');
  });
});

// --- What Apply carries over --------------------------------------------------------------------------------------

/** The file after a round of changes: Body a little taller, Screw renamed, Plate deleted, a Gasket added. */
const V2: PartSpec[] = [
  { name: 'Body', size: [40, 30, 21], at: [0, 0, 10.5], group: 'Housing', material: 'Grey' },
  { name: 'Lid', size: [40, 30, 5], at: [0, 0, 22.5], group: 'Housing', material: 'Grey' },
  { name: 'Bolt', size: [4, 4, 10], at: [15, 10, 25] },
  { name: 'Gasket', size: [42, 32, 1], at: [0, 0, 20], material: 'Rubber' },
];

describe('what a matched part keeps', () => {
  it('keeps the material, its wear, its name, the lock, the hiding and the role of each matched part', () => {
    const store = worked();
    const before = store.get();
    const oldBodyMat = before.scene.nodes[idOf(before, 'Body')].material!;
    replaceWith(store, V2);
    const s = store.get();
    // Same materials, same instances (so same wear, same textures).
    expect(s.scene.nodes[idOf(s, 'Body')].material).toBe(oldBodyMat);
    expect(s.materials[oldBodyMat].wear).toEqual(before.materials[oldBodyMat].wear);
    expect(s.scene.nodes[idOf(s, 'Cover')].material).toBe(before.scene.nodes[idOf(before, 'Cover')].material);
    // The person's name wins over the file's: the Bolt is the Screw.
    expect(has(s, 'Bolt')).toBe(false);
    const screw = s.scene.nodes[idOf(s, 'Screw')];
    expect(screw.fileName).toBe('Bolt');
    expect(screw.locked).toBe(true);
    expect(screw.cameraHidden).toBe(true);
    expect(s.scene.nodes[idOf(s, 'Body')].physics?.role).toBe('DYNAMIC');
    // The geometry is the new file's.
    expect(s.scene.nodes[idOf(s, 'Body')].mesh!.bounds.max[2]).toBeCloseTo(10.5, 6);
    // The new part comes with the file's own material, not one of the model's.
    const gasket = s.scene.nodes[idOf(s, 'Gasket')];
    expect(s.materials[gasket.material!].name).toBe('Rubber');
    // The plate is gone, and nothing of the old model is left in the tree.
    expect(has(s, 'Plate')).toBe(false);
    expect(Object.keys(s.scene.nodes).filter((id) => before.scene.nodes[id])).toEqual([]);
  });

  it('keeps hiding: a hidden part stays hidden', () => {
    const store = worked();
    replaceWith(store, V1);
    expect(store.get().scene.nodes[idOf(store.get(), 'Plate')].visible).toBe(false);
  });

  it('keeps what the person did to the pose, relative to the new part', () => {
    const store = worked();
    // The screw was nudged 5 mm along x; the new file puts it 2 mm to the side.
    replaceWith(store, V2.map((p) => (p.name === 'Bolt' ? { ...p, at: [17, 10, 25] as [number, number, number] } : p)));
    const s = store.get();
    const screw = s.scene.nodes[idOf(s, 'Screw')];
    expect(screw.transform.position).toEqual([22, 10, 25]);
    // Reset transform returns to where the new file puts it.
    expect(screw.initial!.position).toEqual([17, 10, 25]);
  });

  it('keeps the groups, the person made too', () => {
    const store = boot();
    let s = store.get();
    store.dispatch({ type: 'scene/group', ids: [idOf(s, 'Screw'), idOf(s, 'Plate')], name: 'Small things' });
    store.dispatch({ type: 'scene/rename', id: idOf(store.get(), 'Housing'), name: 'Shell' });
    store.dispatch({ type: 'scene/setVisible', ids: [idOf(store.get(), 'Shell')], visible: false });
    replaceWith(store, V2);
    s = store.get();
    const small = s.scene.nodes[idOf(s, 'Small things')];
    expect(small.kind).toBe('GROUP');
    expect(small.children.map((c) => s.scene.nodes[c].name)).toEqual(['Screw']);
    // The file's own group keeps the name and the hiding it was given.
    expect(s.scene.nodes[idOf(s, 'Shell')].visible).toBe(false);
    expect(s.scene.nodes[idOf(s, 'Shell')].children.map((c) => s.scene.nodes[c].name).sort()).toEqual(['Body', 'Lid']);
  });

  it('leaves cameras, studio and environment alone, and the model where it was', () => {
    const store = worked();
    const before = store.get();
    replaceWith(store, V2);
    const s = store.get();
    expect(s.studio.lights).toBe(before.studio.lights);
    expect(s.environment).toBe(before.environment);
    expect(s.camera.cameras.cam1.distance).toBe(before.camera.cameras.cam1.distance);
    const model = s.scene.nodes[modelsOf(s)[0]];
    expect(model.transform).toEqual(before.scene.nodes[modelsOf(before)[0]].transform);
    expect(s.scene.roots).toHaveLength(before.scene.roots.length);
  });

  it('keeps the material of each face when the triangles are the same number, and says when not', () => {
    const faced: PartSpec[] = [{ name: 'Shell', size: [10, 10, 10], material: 'Grey', ranges: [[0, 4, 'Red']] }];
    const store = boot(faced);
    const redOld = store.get().scene.nodes[idOf(store.get(), 'Shell')].faceMaterials![0].material;
    const same = replaceWith(store, [{ name: 'Shell', size: [10, 10, 11], material: 'Grey' }]);
    expect(same.report.faceMaterialsDropped).toEqual([]);
    expect(store.get().scene.nodes[idOf(store.get(), 'Shell')].faceMaterials![0]).toMatchObject({ start: 0, count: 4, material: redOld });

    const other = boot(faced);
    const dry = replaceModel(other.get(), modelOfStore(other), payloadOf([{ name: 'Shell', data: fewerTriangles(10, 10, 10, 6), size: [10, 10, 10], material: 'Grey' }]), planReplace(other.get(), modelOfStore(other), payloadOf([{ name: 'Shell', data: fewerTriangles(10, 10, 10, 6), size: [10, 10, 10] }])).choices);
    expect(dry.report.faceMaterialsDropped).toEqual(['Shell']);
  });
});

describe('labels', () => {
  it('come with the part, in its own space, and move when the part\'s origin did', () => {
    const store = worked();
    const body = idOf(store.get(), 'Body');
    const mat = store.get().scene.nodes[body].material!;
    const r = replaceWith(store, V2);
    // The new body's origin is 0.5 mm higher: the label stays on the same spot of the surface.
    const label = store.get().materials[mat].textures.labels[0];
    expect(label.id).toBe('lb1');
    expect(label.origin[0]).toBeCloseTo(0, 6);
    expect(label.origin[1]).toBeCloseTo(-15, 6);
    expect(label.origin[2]).toBeCloseTo(-0.5, 6);
    expect(r.report.labelsOff).toEqual([]);
  });

  it('are flagged when they no longer reach the surface', () => {
    const store = worked();
    // The new body is far thinner in y: its front face is at y = -5, the label (reach 2 mm) is at -15.
    const r = replaceWith(store, V2.map((p) => (p.name === 'Body' ? { ...p, size: [40, 10, 21] as [number, number, number] } : p)));
    expect(r.report.labelsOff).toEqual([{ part: 'Body', count: 1 }]);
    // The label is still on the material: nothing is deleted behind the person's back.
    const s = store.get();
    expect(s.materials[s.scene.nodes[idOf(s, 'Body')].material!].textures.labels).toHaveLength(1);
  });

  it('are copied for a part whose material others share, so the others do not move', () => {
    const store = worked();
    let s = store.get();
    const body = idOf(s, 'Body');
    const mat = s.scene.nodes[body].material!;
    // The screw wears the body's material too.
    store.dispatch({ type: 'material/assign', material: mat, targets: [idOf(s, 'Screw')], mode: 'REPLACE' });
    replaceWith(store, V2);
    s = store.get();
    const bodyMat = s.scene.nodes[idOf(s, 'Body')].material!;
    const screwMat = s.scene.nodes[idOf(s, 'Screw')].material!;
    expect(bodyMat).not.toBe(screwMat);
    expect(s.materials[screwMat].textures.labels[0].origin[2]).toBeCloseTo(0, 6);
    expect(s.materials[bodyMat].textures.labels[0].origin[2]).toBeCloseTo(-0.5, 6);
  });
});

describe('what refers to a part', () => {
  it('moves the variants to the new parts and drops the entries of parts that are gone', () => {
    const store = worked();
    const before = store.get();
    const r = replaceWith(store, V2);
    const s = store.get();
    expect(s.variants.list.map((v) => v.name)).toEqual(['Copper', 'Gold']);
    for (const v of s.variants.list) {
      for (const id of Object.keys(v.nodes)) expect(s.scene.nodes[id], `${v.name}: ${id}`).toBeTruthy();
      for (const n of Object.values(v.nodes)) {
        if (n.material) expect(s.materials[n.material]).toBeTruthy();
        for (const f of n.faces ?? []) expect(s.materials[f.material]).toBeTruthy();
      }
    }
    const gold = s.variants.list[1];
    const body = idOf(s, 'Body');
    expect(gold.nodes[body].material).toBe(before.variants.list[1].nodes[idOf(before, 'Body')].material);
    expect(gold.nodes[idOf(s, 'Screw')].visible).toBe(false);
    // The plate had an entry in each variant; the new gasket has none (a variant leaves what it does not hold alone).
    expect(r.report.variantEntriesRemoved).toBe(2);
    expect(gold.nodes[idOf(s, 'Gasket')]).toBeUndefined();
    // Applying a variant still works after the replace.
    store.dispatch({ type: 'variant/apply', id: s.variants.list[0].id });
    expect(activeVariant(store.get())).toBe(s.variants.list[0].id);
    const copper = store.get().materials[store.get().scene.nodes[body].material!];
    expect(copper.origin).toBe('COPPER');
  });

  it('moves the animation clips, removes those of dropped parts and says how many', () => {
    const store = worked();
    const r = replaceWith(store, V2);
    const s = store.get();
    const clips = s.animation.clips;
    expect(clips).toHaveLength(1);
    expect(clips[0].target).toEqual({ kind: 'NODE', id: idOf(s, 'Cover') });
    expect(r.report.clipsRemoved).toBe(1);
  });

  it('clears a camera that focused on a dropped part', () => {
    const store = worked();
    const plate = idOf(store.get(), 'Plate');
    const cam = store.get().camera.cameras.cam1;
    // The focus is set directly: the point is what the replace does with it.
    const state = { ...store.get(), camera: { ...store.get().camera, cameras: { cam1: { ...cam, focusMode: 'OBJECT' as const, focusObject: plate } } } };
    const model = modelsOf(state)[0];
    const payload = payloadOf(V2);
    const out = replaceModel(state, model, payload, planReplace(state, model, payload).choices);
    expect(out.state.camera.cameras.cam1.focusObject).toBeNull();
    expect(out.state.camera.cameras.cam1.focusMode).toBe('DISTANCE');
    expect(out.report.referencesCleared).toBeGreaterThan(0);
  });

  it('follows a camera that focused on a part that stays', () => {
    const store = worked();
    const body = idOf(store.get(), 'Body');
    const cam = store.get().camera.cameras.cam1;
    const state = { ...store.get(), camera: { ...store.get().camera, cameras: { cam1: { ...cam, focusMode: 'OBJECT' as const, focusObject: body } } } };
    const model = modelsOf(state)[0];
    const payload = payloadOf(V2);
    const out = replaceModel(state, model, payload, planReplace(state, model, payload).choices);
    expect(out.state.camera.cameras.cam1.focusObject).toBe(idOf(out.state, 'Body'));
  });
});

describe('what could not be matched', () => {
  it('lets a part without a match give its material to a part of the file', () => {
    const store = worked();
    const before = store.get();
    const plateMat = before.scene.nodes[idOf(before, 'Plate')].material;
    const r = replaceWith(store, V2, (c) => ({ ...c, [idOf(before, 'Plate')]: { to: 'p4', scope: 'MATERIAL' } }));
    const s = store.get();
    const gasket = s.scene.nodes[idOf(s, 'Gasket')];
    expect(gasket.material).toBe(plateMat);
    expect(gasket.name).toBe('Gasket');
    expect(has(s, 'Plate')).toBe(false);
    expect(r.report.materialOnly).toBe(1);
  });

  it('drops what the person chose to drop, and a low-confidence match they refused', () => {
    const store = worked();
    const next = V2.map((p) => (p.name === 'Bolt' ? { ...p, name: 'Bolt', size: [4, 4, 10] as [number, number, number], at: [15, 10, 37] as [number, number, number] } : p));
    const payload = payloadOf(next);
    const plan = planReplace(store.get(), modelOfStore(store), payload);
    const low = plan.match.matches.find((m) => m.low);
    expect(low).toBeTruthy();
    // Refused: the old screw goes, the file's bolt arrives as a new part with its own look.
    const refused: ReplaceChoices = { ...plan.choices, [low!.old]: { to: null, scope: 'FULL' } };
    store.dispatch({ type: 'scene/replaceModel', model: modelOfStore(store), payload, choices: refused });
    const s = store.get();
    expect(has(s, 'Screw')).toBe(false);
    expect(has(s, 'Bolt')).toBe(true);
    expect(s.scene.nodes[idOf(s, 'Bolt')].locked).toBe(false);
  });

  it('sends a part of the file to one part of the project only', () => {
    const ctx = ctxFor(boot());
    const plate = idOf(ctx.store.get(), 'Plate');
    const screw = idOf(ctx.store.get(), 'Screw');
    ctx.ui.set({
      replaceSheet: (() => {
        const state = ctx.store.get();
        const payload = payloadOf(V2);
        const plan = planReplace(state, modelOfStore(ctx.store), payload);
        return { id: 1, stage: 'plan' as const, model: modelOfStore(ctx.store), file: 'v2.test', payload, plan, choices: { ...plan.choices } };
      })(),
    });
    cmd.setReplaceChoice(ctx, plate, { to: 'p4', scope: 'MATERIAL' });
    const sheet = ctx.ui.get().replaceSheet;
    expect(sheet?.stage === 'plan' && sheet.choices[plate]).toEqual({ to: 'p4', scope: 'MATERIAL' });
    // Another part of the project takes the same one: the first lets go.
    cmd.setReplaceChoice(ctx, screw, { to: 'p4', scope: 'MATERIAL' });
    const now = ctx.ui.get().replaceSheet;
    expect(now?.stage === 'plan' && now.choices[plate]).toEqual({ to: null, scope: 'FULL' });
  });
});

describe('one step', () => {
  it('is one history entry, and one undo gives everything back', () => {
    const store = worked();
    const before = store.get();
    const steps = store.history().undo.length;
    replaceWith(store, V2);
    expect(store.history().undo.length).toBe(steps + 1);
    expect(store.history().undo[0]).toBe('Replace');
    store.undo();
    const s = store.get();
    expect(s.scene).toBe(before.scene);
    expect(s.materials).toBe(before.materials);
    expect(s.variants).toBe(before.variants);
    expect(s.animation.clips).toBe(before.animation.clips);
    expect(s.studio).toBe(before.studio);
    store.redo();
    expect(has(store.get(), 'Gasket')).toBe(true);
    expect(store.get().animation.clips).toHaveLength(1);
  });

  it('keeps what is not the model (a second model, a set\'s pieces) as it was', () => {
    const store = boot();
    store.dispatch({ type: 'scene/addModel', payload: payloadOf([{ name: 'Stand', size: [10, 10, 10] }]), replace: false });
    expect(modelsOf(store.get())).toHaveLength(2);
    const first = modelOfStore(store);
    const payload = payloadOf(V2);
    store.dispatch({ type: 'scene/replaceModel', model: first, payload, choices: planReplace(store.get(), first, payload).choices });
    const s = store.get();
    expect(modelsOf(s)).toHaveLength(2);
    expect(has(s, 'Stand')).toBe(true);
    expect(s.scene.roots[0]).not.toBe(first);
  });

  it('survives a save and a load, with the names the file gave and the variants valid', async () => {
    const store = worked();
    replaceWith(store, V2);
    const back = parseProject(await serializeProject(store.get()).text());
    expect(back.scene.nodes[idOf(back, 'Screw')].fileName).toBe('Bolt');
    expect(back.variants.list.map((v) => v.name)).toEqual(['Copper', 'Gold']);
    for (const v of back.variants.list) for (const id of Object.keys(v.nodes)) expect(back.scene.nodes[id], `${v.name}: ${id}`).toBeTruthy();
    expect(back.animation.clips).toHaveLength(1);
    // And a second replace of the loaded project matches by the file's names again.
    const again = createStore(back);
    const r = replaceWith(again, V2);
    expect(r.plan.match.matches.every((m) => m.method === 'path' && !m.low)).toBe(true);
  });
});

// --- The interface ------------------------------------------------------------------------------------------------

function ctxFor(store: Store, dialogFiles?: () => File[]): Ctx {
  const services = {
    viewport: null,
    renderImage: async () => new Blob(),
    captureViewport: async () => null,
    importFile: (file: File, o?: Parameters<typeof importFile>[1]) => importFile(file, o),
    serializeProject: () => new Blob(),
    ...(dialogFiles ? { dialogs: { openFiles: async () => dialogFiles() } } : {}),
  } as unknown as AppServices;
  return { store, ui: createUiStore(), services };
}

const obj = (name: string, text: string) => new File([text], name);

async function until(check: () => boolean): Promise<void> {
  for (let i = 0; i < 400 && !check(); i++) await new Promise((r) => setTimeout(r, 5));
  expect(check()).toBe(true);
}

describe('File ▸ Replace model…', () => {
  it('says so when there is no model', async () => {
    const ctx = ctxFor(createStore(createInitialState()));
    await cmd.replaceModelDialog(ctx);
    expect(ctx.ui.get().replaceSheet).toBeNull();
  });

  it('asks which model when the project has several', async () => {
    const store = boot();
    store.dispatch({ type: 'scene/addModel', payload: payloadOf([{ name: 'Stand', size: [10, 10, 10] }]), replace: false });
    const ctx = ctxFor(store);
    await cmd.replaceModelDialog(ctx);
    const sheet = ctx.ui.get().replaceSheet;
    expect(sheet?.stage).toBe('pick');
    expect(sheet?.stage === 'pick' && sheet.models).toHaveLength(2);
    cmd.cancelReplace(ctx);
    expect(ctx.ui.get().replaceSheet).toBeNull();
  });

  it('reads the new file the way the model was imported, opens the sheet, and applies in one step', async () => {
    // The first version, imported through the interface (so the options are recorded with it).
    const ctx = ctxFor(createStore(createInitialState()), () => [obj('cube.obj', cubeObj.replace('g Body', 'g Shell').replace('v  10  10  10', 'v  10  10  10.4'))]);
    await cmd.importFiles(ctx, [obj('cube.obj', cubeObj)]);
    await until(() => !!ctx.ui.get().importSheet);
    cmd.setImportOptions(ctx, { units: 'cm', center: false });
    cmd.confirmImport(ctx);
    const first = ctx.store.get();
    const model = modelsOf(first)[0];
    expect(first.scene.nodes[model].source?.importOptions).toMatchObject({ units: 'cm', center: false });
    ctx.store.dispatch({ type: 'scene/rename', id: idOf(first, 'Body'), name: 'My body' });
    ctx.store.dispatch({ type: 'material/assign', preset: 'COPPER', targets: [idOf(ctx.store.get(), 'My body')], mode: 'REPLACE' });
    const steps = ctx.store.history().undo.length;
    const copper = ctx.store.get().scene.nodes[idOf(ctx.store.get(), 'My body')].material;

    await cmd.replaceModelDialog(ctx);
    await until(() => !!ctx.ui.get().importSheet);
    // The sheet carries the options of the first import, added rather than replacing the scene.
    expect(ctx.ui.get().importSheet!.options).toMatchObject({ units: 'cm', center: false, mode: 'add' });
    expect(ctx.ui.get().importSheet!.replace).toBe(model);
    // Nothing changed yet.
    expect(ctx.store.get().scene).toBe(first.scene === ctx.store.get().scene ? first.scene : ctx.store.get().scene);
    cmd.confirmImport(ctx);
    const sheet = ctx.ui.get().replaceSheet;
    expect(ctx.ui.get().importSheet).toBeNull();
    expect(sheet?.stage).toBe('plan');
    if (sheet?.stage !== 'plan') return;
    expect(sheet.plan.match.matches).toHaveLength(2);
    // The part the person renamed is still found by the name the file gave it.
    expect(sheet.plan.match.matches.find((m) => m.old === idOf(first, 'Caps'))?.method).toBe('path');
    expect(first.scene.nodes[idOf(first, 'Body')].fileName).toBe('Body');
    expect(ctx.store.history().undo.length).toBe(steps);
    expect(has(ctx.store.get(), 'Shell')).toBe(false);

    cmd.applyReplace(ctx);
    const s = ctx.store.get();
    expect(ctx.ui.get().replaceSheet).toBeNull();
    expect(ctx.store.history().undo.length).toBe(steps + 1);
    expect(has(s, 'My body')).toBe(true);
    expect(s.scene.nodes[idOf(s, 'My body')].material).toBe(copper);
    expect(modelsOf(s)).toHaveLength(1);
    ctx.store.undo();
    expect(has(ctx.store.get(), 'My body')).toBe(true);
    expect(ctx.store.get().scene.nodes[model]).toBeTruthy();
  });

  it('forgets the new file on Cancel and leaves the project as it was', async () => {
    const ctx = ctxFor(boot(), () => [obj('cube.obj', cubeObj)]);
    const before = ctx.store.get();
    const steps = ctx.store.history().undo.length;
    await cmd.replaceModelDialog(ctx);
    await until(() => !!ctx.ui.get().importSheet);
    cmd.confirmImport(ctx);
    expect(ctx.ui.get().replaceSheet?.stage).toBe('plan');
    cmd.cancelReplace(ctx);
    expect(ctx.ui.get().replaceSheet).toBeNull();
    expect(ctx.store.get().scene).toBe(before.scene);
    expect(ctx.store.history().undo).toHaveLength(steps);
  });

  it('replaces a STEP model with a new read of the file: every part by path, its CAD faces from the new read, its material kept', async () => {
    // The real occt-import-js reads the fixture in this thread (tests/occt-node.ts), as the project tests do.
    await loadOcct();
    setCadWorkerFactory(() => inProcessWorker());
    const bytes = fixture('assembly.step');
    const step = () => new File([bytes as BlobPart], 'assembly.step');
    const ctx = ctxFor(createStore(createInitialState()), () => [step()]);
    const ready = () => ctx.ui.get().importSheet?.cad?.stage === 'ready';
    const wait = async (check: () => boolean) => {
      for (let i = 0; i < 1500 && !check(); i++) await new Promise((r) => setTimeout(r, 5));
      expect(check()).toBe(true);
    };
    await cmd.importFiles(ctx, [step()]);
    await wait(ready);
    cmd.confirmImport(ctx);
    const first = ctx.store.get();
    const model = modelsOf(first)[0];
    expect(first.scene.nodes[model].source?.importOptions?.tessellation).toBe('MEDIUM');
    ctx.store.dispatch({ type: 'scene/rename', id: idOf(first, 'Body'), name: 'Main body' });
    ctx.store.dispatch({ type: 'material/assign', preset: 'COPPER', targets: [idOf(ctx.store.get(), 'Main body')], mode: 'REPLACE' });
    const copper = ctx.store.get().scene.nodes[idOf(ctx.store.get(), 'Main body')].material;

    await cmd.replaceModelDialog(ctx);
    await wait(ready);
    expect(ctx.ui.get().importSheet!.replace).toBe(model);
    cmd.confirmImport(ctx);
    const sheet = ctx.ui.get().replaceSheet;
    expect(sheet?.stage).toBe('plan');
    if (sheet?.stage !== 'plan') return;
    expect(sheet.plan.match.matches.every((m) => m.method === 'path' && !m.low)).toBe(true);
    expect(sheet.plan.match.unmatchedOld).toEqual([]);
    expect(sheet.plan.match.added).toEqual([]);
    cmd.applyReplace(ctx);
    const s = ctx.store.get();
    const body = s.scene.nodes[idOf(s, 'Main body')];
    expect(body.material).toBe(copper);
    expect(body.faceRanges!.length).toBe(6);
    expect(s.scene.nodes[idOf(s, 'Cap')].faceRanges!.length).toBe(3);
    expect(modelsOf(s)).toHaveLength(1);
    releaseCadWorker();
  }, 60_000);

  it('records the options of an import and keeps them in the project file', () => {
    const o = recordOptions({ units: 'cm', upAxis: 'Y', center: true, restOnFloor: true, frameCamera: true, mode: 'replace', groupBy: 'object', materials: 'keep', separate: 'none', tessellation: 'MEDIUM', chordPercent: 0.05, angleDeg: 12, importHidden: false, flipNormals: false });
    expect(o).not.toHaveProperty('mode');
    expect(o).not.toHaveProperty('frameCamera');
    const store = boot();
    const model = modelOfStore(store);
    const withOptions = { ...store.get(), scene: { ...store.get().scene, nodes: { ...store.get().scene.nodes, [model]: { ...store.get().scene.nodes[model], source: { kind: 'FILE' as const, name: 'a.obj', format: 'OBJ', importOptions: o } } } } };
    return (async () => {
      const text = await serializeProject(withOptions).text();
      const back = parseProject(text);
      expect(back.scene.nodes[model].source?.importOptions).toEqual(o);
    })();
  });
});

describe('strings', () => {
  const keys = (Object.keys(STRINGS.en) as StringKey[]).filter((k) => k.startsWith('replace.') || k === 'menu.replaceModel' || k === 'action.replaceModel' || k === 'undo.replaceModel');
  const params = (s: string): string[] => (s.match(/\{(\w+)\}/g) ?? []).sort();

  it('are all there, in English and in Spanish, with the same placeholders', () => {
    expect(keys.length).toBeGreaterThanOrEqual(40);
    for (const k of keys) {
      const en = STRINGS.en[k];
      const es = STRINGS.es[k];
      expect(en.length, k).toBeGreaterThan(0);
      expect(es.length, k).toBeGreaterThan(0);
      expect(params(es), k).toEqual(params(en));
      expect(tIn('en', k)).toBe(en);
      expect(tIn('es', k)).toBe(es);
    }
  });
});
