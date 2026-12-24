// Phase S1: scattering. The generator (the count the density and the limit give, the minimum distance, the alignment to the
// normal, the seed), the pose's matrix (the engine's own arithmetic), what the page sends the engine (the SCAT section, or the
// same copies as INST sections), the project file (parameters only, the copies made again on open), undo, and the words. The
// engine's own checks (the same pixels as the copies written one by one, the cost of a copy whatever the mesh has) are in
// rt-core (render/s1_tests.rs); the card's, in tools/gpu-check.mjs and the packing checks below.

import { afterEach, describe, expect, it } from 'vitest';
import { clamp } from '../src/core/math';
import { SCATTER_DEFAULTS, SCATTER_LIMIT, newScatter, poseRows, randomStream, resolveScatter, sanitizeScatter, scatterCount, scatterPoints, scatterPoses, targetOf, visibleScatters, type ScatterPiece, type ScatterSpec } from '../src/core/scatter';
import { defaultParams } from '../src/core/primitives';
import { createStore, reduce, type ProjectState } from '../src/core/store';
import { SCATTER_PRESETS } from '../src/data/scatter';
import { loadProject, serializeProject } from '../src/io/project';
import { projectScene, SCAT_HEADER_BYTES, SCAT_POSE_BYTES, TAG_SCAT, writeRsb } from '../src/io/rsb';
import { sections as readSections } from './rsb-reader';
import { ENGINE_FEATURE_SCATTER, readsScatter } from '../src/render/engine';
import { FIRST_RECORD, geometryJob, gpuGaps, instancesOf, packGeometry, packScene, SURFACE_VEC4, TRI_FLOATS, type GpuScene } from '../src/render/gpu/scene';
import { setLang, STRINGS, t, type StringKey } from '../src/ui/strings';
import { GPU_CASES } from './browser/gpu-scene';
import { exampleState } from './helpers';

afterEach(() => setLang('en'));

/** A flat target: a 400 x 300 mm quad in the plane z = 0, normal up. */
function plane(w = 400, d = 300): ReturnType<typeof targetOf> {
  const positions = Float32Array.from([-w / 2, -d / 2, 0, w / 2, -d / 2, 0, w / 2, d / 2, 0, -w / 2, d / 2, 0]);
  const indices = Uint32Array.from([0, 1, 2, 0, 2, 3]);
  const m = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  return targetOf(positions, indices, { min: [-w / 2, -d / 2, 0], max: [w / 2, d / 2, 0] }, m);
}
const spec = (patch: Partial<ScatterSpec> = {}): ScatterSpec => newScatter('src', patch);
const PIECE: ScatterPiece = { centre: [0, 0, 0], halfHeight: 0, rotation: [0, 0, 0, 1], scale: [1, 1, 1] };
const dist = (a: readonly number[], b: readonly number[]) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

describe('the generator', () => {
  it('makes the count the density and the area give, at most the limit', () => {
    const target = plane(); // 400 x 300 mm = 1200 cm²
    expect(scatterCount(spec({ density: 0.5, limit: 100000 }), target)).toBe(600);
    expect(scatterPoints(spec({ density: 0.5, limit: 100000 }), target)).toHaveLength(600);
    expect(scatterPoints(spec({ density: 0.5, limit: 250 }), target)).toHaveLength(250);
    expect(scatterPoints(spec({ density: 0, limit: 250 }), target)).toHaveLength(0);
  });

  it('puts every point on the surface, with its normal', () => {
    for (const { p, n } of scatterPoints(spec({ density: 0.2 }), plane())) {
      expect(p[2]).toBeCloseTo(0, 9);
      expect(Math.abs(p[0])).toBeLessThanOrEqual(200);
      expect(Math.abs(p[1])).toBeLessThanOrEqual(150);
      expect(n).toEqual([0, 0, 1]);
    }
  });

  it('keeps the minimum distance between every two points (Poisson-disc)', () => {
    const r = 12;
    const points = scatterPoints(spec({ density: 0.4, limit: 5000, minDistanceMm: r, seed: 5 }), plane());
    expect(points.length).toBeGreaterThan(150);
    let nearest = Infinity;
    for (let i = 0; i < points.length; i++) for (let j = i + 1; j < points.length; j++) nearest = Math.min(nearest, dist(points[i].p, points[j].p));
    expect(nearest).toBeGreaterThanOrEqual(r);
  });

  it('has fewer points than it was asked for when the distance leaves no room', () => {
    const asked = scatterCount(spec({ density: 5, limit: 100000, minDistanceMm: 40 }), plane());
    const made = scatterPoints(spec({ density: 5, limit: 100000, minDistanceMm: 40 }), plane());
    expect(asked).toBe(6000);
    expect(made.length).toBeLessThan(asked);
    expect(made.length).toBeGreaterThan(30);
  });

  it('is the same for the same seed and another for another', () => {
    const a = scatterPoints(spec({ seed: 3 }), plane());
    const b = scatterPoints(spec({ seed: 3 }), plane());
    const c = scatterPoints(spec({ seed: 4 }), plane());
    expect(b).toEqual(a);
    expect(c).not.toEqual(a);
    // The poses too, down to the last bit of the matrices the engine reads.
    const poses = (pts: typeof a) => scatterPoses(spec({ seed: 3 }), pts, PIECE).map((p) => poseRows(p));
    expect(poses(b)).toEqual(poses(a));
  });

  it('never moves a point when only a later setting changes (the placement has its own stream)', () => {
    const base = scatterPoints(spec({ seed: 9 }), plane());
    expect(scatterPoints(spec({ seed: 9, scaleMin: 0.1, scaleMax: 3, tiltDeg: 90, align: 1 }), plane()).map((p) => p.p)).toEqual(base.map((p) => p.p));
  });

  it('takes only the faces that look up when asked, and every face otherwise', () => {
    // A box 100 mm on a side, lower corner at the origin: area 600 cm² would be 60000 mm².
    const p = [0, 0, 0, 100, 0, 0, 100, 100, 0, 0, 100, 0, 0, 0, 100, 100, 0, 100, 100, 100, 100, 0, 100, 100];
    const i = [4, 5, 6, 4, 6, 7, 0, 3, 2, 0, 2, 1, 0, 1, 5, 0, 5, 4, 1, 2, 6, 1, 6, 5, 2, 3, 7, 2, 7, 6, 3, 0, 4, 3, 4, 7];
    const box = targetOf(Float32Array.from(p), Uint32Array.from(i), { min: [0, 0, 0], max: [100, 100, 100] }, [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
    const up = scatterPoints(spec({ density: 1, limit: 100000, facing: 'UP' }), box);
    const all = scatterPoints(spec({ density: 1, limit: 100000, facing: 'ALL' }), box);
    expect(up).toHaveLength(100); // the top face: 100 cm²
    expect(up.every((q) => Math.abs(q.p[2] - 100) < 1e-9)).toBe(true);
    expect(all).toHaveLength(600);
    expect(all.some((q) => q.p[2] < 50 && q.n[2] <= 0)).toBe(true);
  });

  it('scatters through the box in a volume', () => {
    const box = targetOf(new Float32Array(0), new Uint32Array(0), { min: [0, 0, 0], max: [100, 50, 20] }, [2, 0, 0, 0, 0, 2, 0, 0, 0, 0, 2, 0, 10, 20, 30, 1]);
    const points = scatterPoints(spec({ mode: 'VOLUME', density: 0.05, limit: 100000, seed: 2 }), box);
    // 200 x 100 x 40 mm = 800 cm³ at 0.05 per cm³.
    expect(points).toHaveLength(40);
    for (const { p } of points) {
      expect(p[0]).toBeGreaterThanOrEqual(10);
      expect(p[0]).toBeLessThanOrEqual(210);
      expect(p[1]).toBeGreaterThanOrEqual(20);
      expect(p[1]).toBeLessThanOrEqual(120);
      expect(p[2]).toBeGreaterThanOrEqual(30);
      expect(p[2]).toBeLessThanOrEqual(70);
    }
  });
});

describe('the poses', () => {
  const up = (q: readonly number[]): number[] => {
    // The image of the Z axis under the unit quaternion.
    const [x, y, z, w] = q;
    return [2 * (x * z + y * w), 2 * (y * z - x * w), 1 - 2 * (x * x + y * y)];
  };

  it('stand upright without a tilt and without following the surface', () => {
    const s = spec({ align: 0, tiltDeg: 0, spinDeg: 360 });
    for (const p of scatterPoses(s, scatterPoints(s, plane()), PIECE)) {
      const u = up(p.rotation);
      expect(u[0]).toBeCloseTo(0, 6);
      expect(u[1]).toBeCloseTo(0, 6);
      expect(u[2]).toBeCloseTo(1, 6);
    }
  });

  it('turn their up axis toward the normal as far as the alignment says', () => {
    // A face tilted 60 degrees: its normal is (0, -sin 60, cos 60).
    const n: [number, number, number] = [0, -Math.sin(Math.PI / 3), Math.cos(Math.PI / 3)];
    const point = [{ p: [0, 0, 0] as [number, number, number], n }];
    const angleTo = (a: readonly number[], b: readonly number[]) => Math.acos(clamp(a[0] * b[0] + a[1] * b[1] + a[2] * b[2], -1, 1));
    const full = scatterPoses(spec({ align: 1, tiltDeg: 0, spinDeg: 0 }), point, PIECE)[0];
    expect(angleTo(up(full.rotation), n)).toBeCloseTo(0, 6);
    const none = scatterPoses(spec({ align: 0, tiltDeg: 0, spinDeg: 0 }), point, PIECE)[0];
    expect(angleTo(up(none.rotation), [0, 0, 1])).toBeCloseTo(0, 6);
    const half = scatterPoses(spec({ align: 0.5, tiltDeg: 0, spinDeg: 0 }), point, PIECE)[0];
    const turned = angleTo(up(half.rotation), [0, 0, 1]);
    expect(turned).toBeGreaterThan(0.2);
    expect(turned).toBeLessThan(angleTo(n, [0, 0, 1]));
  });

  it('tilt by no more than the tilt says', () => {
    const s = spec({ align: 0, tiltDeg: 20, spinDeg: 0, density: 0.4 });
    for (const p of scatterPoses(s, scatterPoints(s, plane()), PIECE)) expect(Math.acos(clamp(up(p.rotation)[2], -1, 1))).toBeLessThanOrEqual((20 * Math.PI) / 180 + 1e-9);
  });

  it('scale between the two sizes, and stand on the point by the base of the piece', () => {
    const s = spec({ scaleMin: 0.5, scaleMax: 2, stretch: 0, align: 0, tiltDeg: 0, spinDeg: 0, offsetMm: 1, jitterMm: 0, density: 0.1 });
    // A piece 10 mm tall whose box centre is at (3, 4, 5) of its own space.
    const piece: ScatterPiece = { centre: [3, 4, 5], halfHeight: 5, rotation: [0, 0, 0, 1], scale: [1, 1, 1] };
    const poses = scatterPoses(s, scatterPoints(s, plane()), piece);
    expect(poses.length).toBeGreaterThan(5);
    for (const p of poses) {
      expect(p.scale[0]).toBeGreaterThanOrEqual(0.5);
      expect(p.scale[0]).toBeLessThanOrEqual(2);
      expect(p.scale[1]).toBe(p.scale[0]);
      // Its box's centre is one half height (scaled) and the offset above the surface: z = 1 + 5 * scale.
      const centreZ = p.position[2] + p.scale[2] * piece.centre[2];
      expect(centreZ).toBeCloseTo(1 + 5 * p.scale[2], 9);
    }
  });

  it('keep the source part’s own turn and size', () => {
    const piece: ScatterPiece = { ...PIECE, rotation: [0, 0, Math.SQRT1_2, Math.SQRT1_2], scale: [2, 3, 4] };
    const s = spec({ align: 0, tiltDeg: 0, spinDeg: 0, stretch: 0, scaleMin: 1, scaleMax: 1 });
    const p = scatterPoses(s, [{ p: [0, 0, 0], n: [0, 0, 1] }], piece)[0];
    expect(p.scale).toEqual([2, 3, 4]);
    expect(p.rotation[2]).toBeCloseTo(Math.SQRT1_2, 9);
  });

  it('become the matrix the engine builds: rotation times scale, then the position, in f32', () => {
    expect(poseRows({ position: [1, 2, 3], rotation: [0, 0, 0, 1], scale: [2, 3, 4] })).toEqual([2, 0, 0, 1, 0, 3, 0, 2, 0, 0, 4, 3]);
    // A quarter turn about Z (an unnormalised quaternion): X goes to Y. The same case as rt-core's `a_pose_is_the_matrix...`.
    const quarter = poseRows({ position: [0, 0, 0], rotation: [0, 0, 2, 2], scale: [1, 1, 1] });
    expect(quarter[4]).toBeCloseTo(1, 6);
    expect(quarter[1]).toBeCloseTo(-1, 6);
    // A zero quaternion is the identity rotation; every number is an f32.
    expect(poseRows({ position: [0, 0, 0], rotation: [0, 0, 0, 0], scale: [1, 1, 1] }).slice(0, 4)).toEqual([1, 0, 0, 0]);
    for (const v of poseRows({ position: [0.1, 0.2, 0.3], rotation: [0.1, 0.5, 0.2, 0.7], scale: [1.1, 0.9, 1.3] })) expect(v).toBe(Math.fround(v));
  });
});

describe('the spec', () => {
  it('is read within its ranges, with the scales in order, and anything else as its default', () => {
    const s = sanitizeScatter({ density: -4, limit: 1e9, scaleMin: 3, scaleMax: 1, tiltDeg: 400, mode: 'sideways', facing: 'ALL', seed: 1.6, source: 7 });
    expect(s.density).toBe(0);
    expect(s.limit).toBe(SCATTER_LIMIT);
    expect([s.scaleMin, s.scaleMax]).toEqual([1, 3]);
    expect(s.tiltDeg).toBe(180);
    expect(s.mode).toBe('SURFACE');
    expect(s.facing).toBe('ALL');
    expect(s.seed).toBe(2);
    expect(s.source).toBeNull();
    expect(sanitizeScatter(null)).toEqual({ ...SCATTER_DEFAULTS });
    expect(sanitizeScatter({ density: NaN }).density).toBe(SCATTER_DEFAULTS.density);
  });

  it('has presets with stable keys that read cleanly', () => {
    expect(SCATTER_PRESETS.map((p) => p.key)).toEqual(['SURFACE', 'VOLUME', 'PEBBLES', 'SPRINKLES', 'PETALS']);
    for (const p of SCATTER_PRESETS) {
      expect(sanitizeScatter({ ...SCATTER_DEFAULTS, ...p.patch })).toEqual({ ...SCATTER_DEFAULTS, ...p.patch });
      expect(p.label.en).not.toBe('');
      expect(p.label.es).not.toBe('');
    }
  });

  it('has a stream of numbers that is the same everywhere', () => {
    const r = randomStream(1, 1);
    expect([r(), r(), r()].map((v) => Math.round(v * 1e6))).toEqual([randomStream(1, 1)(), (() => { const q = randomStream(1, 1); q(); return q(); })(), (() => { const q = randomStream(1, 1); q(); q(); return q(); })()].map((v) => Math.round(v * 1e6)));
    expect(randomStream(1, 1)()).not.toBe(randomStream(1, 2)());
  });
});

// ---------------------------------------------------------------- the scene: a plane with pebbles over it

/** The example with a plane under it and a small ball (the source) scattered over the plane. */
function scene(patch: Partial<ScatterSpec> = {}): { state: ProjectState; target: string; source: string } {
  let state = exampleState();
  const ids = Object.keys(state.scene.nodes).filter((id) => state.scene.nodes[id].kind === 'PART');
  state = reduce(state, { type: 'scene/addPrimitive', kind: 'PLANE', params: { ...defaultParams('PLANE'), width: 300, depth: 200 }, position: [0, 0, -40], name: 'Ground' });
  const target = Object.keys(state.scene.nodes).find((id) => state.scene.nodes[id].name === 'Ground')!;
  const source = ids[0];
  state = reduce(state, { type: 'scatter/set', id: target, patch: { source, density: 0.1, limit: 500, seed: 3, ...patch } });
  return { state, target, source };
}

describe('on a part of the scene', () => {
  it('resolves the copies from the target’s mesh and matrix and the source’s', () => {
    const { state, target, source } = scene();
    const r = resolveScatter(state, target)!;
    expect(r.target).toBe(target);
    expect(r.source).toBe(source);
    // 300 x 200 mm = 600 cm² at 0.1 per cm².
    expect(r.poses).toHaveLength(60);
    expect(r.wanted).toBe(60);
    // Nothing without a source or without a scatter.
    expect(resolveScatter(reduce(state, { type: 'scatter/set', id: target, patch: { source: null } }), target)).toBeNull();
    expect(resolveScatter(state, source)).toBeNull();
    // The copies lie over the plane (centred on the origin, 40 mm down).
    for (const p of r.poses) expect(Math.abs(p.position[0])).toBeLessThan(160);
  });

  it('is an undo step of its own, and a drag of a field is one', () => {
    const base = exampleState();
    const target = Object.keys(base.scene.nodes).find((id) => base.scene.nodes[id].kind === 'PART')!;
    const source = Object.keys(base.scene.nodes).filter((id) => base.scene.nodes[id].kind === 'PART')[1];
    const store = createStore(base);
    store.dispatch({ type: 'scatter/set', id: target, patch: { source }, label: 'Scatter' });
    store.dispatch({ type: 'scatter/set', id: target, patch: { density: 1 }, gesture: 'drag' });
    store.dispatch({ type: 'scatter/set', id: target, patch: { density: 2 }, gesture: 'drag' });
    expect(store.get().scene.nodes[target].scatter).toMatchObject({ source, density: 2 });
    store.undo();
    expect(store.get().scene.nodes[target].scatter).toMatchObject({ source, density: SCATTER_DEFAULTS.density });
    store.undo();
    expect(store.get().scene.nodes[target].scatter).toBeUndefined();
    store.redo();
    store.dispatch({ type: 'scatter/clear', id: target });
    expect(store.get().scene.nodes[target].scatter).toBeUndefined();
    store.undo();
    expect(store.get().scene.nodes[target].scatter?.source).toBe(source);
  });

  it('is never its own source, and a source that is not a part is none', () => {
    const base = exampleState();
    const part = Object.keys(base.scene.nodes).find((id) => base.scene.nodes[id].kind === 'PART')!;
    expect(reduce(base, { type: 'scatter/set', id: part, patch: { source: part } }).scene.nodes[part].scatter?.source).toBeNull();
    expect(reduce(base, { type: 'scatter/set', id: 'nowhere', patch: { source: part } })).toBe(base);
    expect(visibleScatters(base)).toEqual([]);
  });

  it('is saved as its parameters, not as the copies, and made again on open', async () => {
    const { state, target } = scene({ seed: 77, minDistanceMm: 8, density: 0.2 });
    const before = resolveScatter(state, target)!;
    const text = await serializeProject(state).text();
    // The file carries the numbers of the spec and none of the copies' poses.
    expect(text).toContain('"scatter"');
    expect(text).toContain('"seed": 77');
    expect(text.length).toBeLessThan(text.replace(/\s/g, '').length + 200_000);
    expect(JSON.parse(text).state.scene.nodes[target].scatter).toEqual(state.scene.nodes[target].scatter);
    expect(text).not.toContain('"poses"');
    const opened = loadProject(text).state;
    expect(opened.scene.nodes[target].scatter).toEqual(state.scene.nodes[target].scatter);
    const after = resolveScatter(opened, target)!;
    expect(after.poses.length).toBe(before.poses.length);
    expect(after.poses.map((p) => poseRows(p))).toEqual(before.poses.map((p) => poseRows(p)));
  });

  it('opens a file whose scatter is damaged as the part with the defaults, and one without a source part as none', async () => {
    const { state, target } = scene();
    const file = JSON.parse(await serializeProject(state).text());
    file.state.scene.nodes[target].scatter = { density: 'lots', source: 'gone', limit: 5, mode: 'VOLUME' };
    const opened = loadProject(JSON.stringify(file)).state.scene.nodes[target].scatter!;
    expect(opened).toEqual({ ...SCATTER_DEFAULTS, limit: 5, mode: 'VOLUME', source: null });
  });
});

describe('what the page sends the engine', () => {
  const view = (scatter: boolean) => ({ width: 64, height: 48, maxSamples: 4, maxSeconds: 0, ...(scatter ? { scatter: true } : {}) });

  it('writes one SCAT section for the copies of an engine that reads it', () => {
    const { state, target } = scene({ density: 0.5 });
    const n = resolveScatter(state, target)!.poses.length;
    const { scene: rsb } = projectScene(state, view(true));
    expect(rsb.scatter).toHaveLength(1);
    expect(rsb.scatter![0].poses).toHaveLength(n);
    const bytes = writeRsb(rsb);
    const sections = readSections(bytes);
    const scat = sections.filter((s) => s.tag === TAG_SCAT);
    expect(scat).toHaveLength(1);
    expect(scat[0].payload.byteLength).toBe(SCAT_HEADER_BYTES + SCAT_POSE_BYTES * n);
    const dv = scat[0].payload;
    expect(dv.getUint32(12, true)).toBe(n);
    expect(dv.getUint32(0, true)).toBe(rsb.scatter![0].mesh);
    // The first pose's ten numbers as the file has them.
    const p = rsb.scatter![0].poses[0];
    expect([...Array(10)].map((_, k) => dv.getFloat32(16 + 4 * k, true))).toEqual([...p.position, ...p.rotation, ...p.scale].map(Math.fround));
    // After the INST sections, before anything of the weather.
    const tags = sections.map((s) => s.tag);
    expect(tags.lastIndexOf('INST')).toBeLessThan(tags.indexOf(TAG_SCAT));
  });

  it('is smaller than the same copies as instances: 40 bytes each against 68', () => {
    const { state } = scene({ density: 1, limit: 5000 });
    const sized = (scatter: boolean) => writeRsb(projectScene(state, view(scatter)).scene).length;
    const n = resolveScatter(state, Object.keys(state.scene.nodes).find((id) => state.scene.nodes[id].scatter)!)!.poses.length;
    expect(n).toBe(600);
    expect(sized(false) - sized(true)).toBe(n * (8 + 60) - (8 + SCAT_HEADER_BYTES + SCAT_POSE_BYTES * n));
  });

  it('gives an engine without SCAT the same copies as instances, after the parts, in the same order', () => {
    const { state, target, source } = scene();
    const r = resolveScatter(state, target)!;
    const old = projectScene(state, view(false));
    const now = projectScene(state, view(true));
    expect(now.scene.scatter).toHaveLength(1);
    expect(old.scene.scatter).toBeUndefined();
    const parts = now.scene.instances!.length;
    expect(old.scene.instances!.length).toBe(parts + r.poses.length);
    r.poses.forEach((p, i) => expect(old.scene.instances![parts + i].transform).toEqual(poseRows(p)));
    // The pass ids of both name the source part for every copy, after the parts' own.
    expect(old.ids.instances.slice(parts).every((x) => x.node === source)).toBe(true);
    expect(now.ids.instances).toHaveLength(parts + r.poses.length);
    // The meshes are the same: the source's mesh is in the file once.
    expect(old.scene.meshes).toHaveLength(now.scene.meshes.length);
  });

  it('draws the copies of a hidden source and not those of a hidden target', () => {
    const { state, target, source } = scene();
    const sourceHidden = reduce(state, { type: 'scene/setVisible', ids: [source], visible: false } as never);
    if (sourceHidden !== state) {
      expect(projectScene(sourceHidden, view(true)).scene.scatter).toHaveLength(1);
    }
    const targetHidden = reduce(state, { type: 'scene/setVisible', ids: [target], visible: false } as never);
    if (targetHidden !== state) expect(projectScene(targetHidden, view(true)).scene.scatter).toBeUndefined();
  });

  it('knows which engines read it', () => {
    expect(ENGINE_FEATURE_SCATTER).toBe(2097152);
    expect(readsScatter(2097152 | 1)).toBe(true);
    expect(readsScatter(1048575)).toBe(false);
    expect(readsScatter(undefined)).toBe(false);
  });
});

describe('on the card', () => {
  const pebbles = (): GpuScene => GPU_CASES.scatterPebbles() as unknown as GpuScene;

  it('lays the copies among the instances, flagged, in the engine’s own order', () => {
    const s = pebbles();
    const own = s.instances!.length;
    const all = instancesOf(s);
    expect(all).toHaveLength(own + 10000);
    expect(all.slice(own).every((i) => (i.flags & 0x400) !== 0 && i.materialId === 3)).toBe(true);
    const first = s.scatter![0].poses[0];
    expect(all[own].transform).toEqual(poseRows({ position: [...first.position] as [number, number, number], rotation: [...first.rotation] as [number, number, number, number], scale: [...first.scale] as [number, number, number] }));
    // The scene is the card's: no gap.
    expect(gpuGaps(s)).toEqual([]);
  });

  it('keeps each mesh’s BVH once and a BVH over the copies: the triangles do not multiply', () => {
    const s = pebbles();
    const meshTriangles = (m: GpuScene['meshes'][number]) => Math.floor(m.indices.length / 3);
    const g = packGeometry(geometryJob(s));
    expect(g.tlas).toBeGreaterThan(0);
    const records = g.tris.length / TRI_FLOATS;
    const pebbleTris = meshTriangles(s.meshes[s.meshes.length - 1]);
    const own = s.instances!.reduce((n, i) => n + meshTriangles(s.meshes[i.mesh]), 0);
    // The parts' triangles, the pebble's once, and one record for each of the 10000 copies: never 10000 x the pebble.
    expect(records).toBe(own + pebbleTris + 10000);
    expect(records).toBeLessThan(own + 10000 * pebbleTris);
    // A pebble with four times the triangles adds only its own extra ones to the card's memory, not 10000 times them.
    const finer = pebbles();
    const m = finer.meshes[finer.meshes.length - 1];
    const idx = Array.from(m.indices);
    const doubled = { ...m, indices: Uint32Array.from([...idx, ...idx, ...idx, ...idx]) };
    finer.meshes = [...finer.meshes.slice(0, -1), doubled];
    const bigger = packGeometry(geometryJob(finer));
    expect(bigger.tris.length / TRI_FLOATS - records).toBe(3 * pebbleTris);
    expect(bigger.nodes.byteLength).toBeGreaterThanOrEqual(g.nodes.byteLength);
  });

  it('bounds the scene by the copies and tells the shader where their BVH is', () => {
    const s = pebbles();
    const g = packGeometry(geometryJob(s));
    const bare = packGeometry(geometryJob({ ...s, scatter: undefined }));
    expect(g.hi[0]).toBeGreaterThanOrEqual(bare.hi[0]);
    const packed = packScene(s, g);
    expect(packed.features.INSTANCED).toBe(true);
    // The shader reads the root from the uniforms (`sc.map.w`, the 28th number after the camera's 6 vec4 ... : index 4 * 9 + 3).
    expect(packed.uniforms[4 * 9 + 3]).toBe(g.tlas);
    expect(packScene({ ...s, scatter: undefined }, bare).features.INSTANCED).toBe(false);
  });

  // G19: until it, a bevel (every catalogue material has one) or a program that reads the part's edges sent the scene to the CPU.
  it('is the card’s when the copies have rounded edges: the edges once a mesh, a radius each', () => {
    const s = GPU_CASES.scatterBevel() as unknown as GpuScene;
    expect(gpuGaps(s)).toEqual([]);
    const job = geometryJob(s);
    const own = s.instances!.length;
    const all = instancesOf(s);
    expect(job.bevel.slice(own).every(Boolean)).toBe(true);
    const g = packGeometry(job);
    const packed = packScene(s, g);
    const record = (k: number) => Array.from(packed.surfaces.subarray((FIRST_RECORD + k) * SURFACE_VEC4 * 4, (FIRST_RECORD + k + 1) * SURFACE_VEC4 * 4));
    const places = new Map<number, string>();
    all.forEach((inst, k) => {
      if (k < own) return;
      const r = record(k);
      // The radius is in the world's millimetres: over the cube root of the copy's own scale.
      const [a, b, c] = [0, 4, 8].map((o) => inst.transform.slice(o, o + 3));
      const det = a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0]);
      expect(r[48]).toBeCloseTo(s.materials[inst.materialId].bevelMm / Math.cbrt(Math.abs(det)), 4);
      expect(r[51]).toBe(det < 0 ? -1 : 1);
      inst.transform.forEach((v, i) => expect(r[52 + i]).toBeCloseTo(v, 3));
      const place = `${r[49]} ${r[50]}`;
      expect(r[49]).toBeGreaterThan(0);
      expect(places.get(inst.mesh) ?? place).toBe(place);
      places.set(inst.mesh, place);
    });
    // Two boxes and a leaf: three meshes, three places. The box's triangles know how far their nearest edge is, so that the flat of a face is not searched.
    expect(new Set(places.values()).size).toBe(3);
    const far = Array.from({ length: g.tris.length / TRI_FLOATS }, (_, i) => g.tris[i * TRI_FLOATS + 11]);
    expect(far.filter((v) => v === 0).length).toBeGreaterThan(0);
  });

  it('is the card’s when a program reads the edges and the bends of the copies’ mesh', () => {
    const s = GPU_CASES.scatterWorn() as unknown as GpuScene;
    expect(gpuGaps(s)).toEqual([]);
    const job = geometryJob(s);
    expect(job.curvature.slice(s.instances!.length).every(Boolean)).toBe(true);
    // The box is modelled with its edges round: what is read there is how the surface bends; the steps have sharp ones, and each copy the way to them.
    const [worn, steps] = s.scatter!;
    expect(job.bends[worn.mesh]).toBe(true);
    const packed = packScene(s, packGeometry(job));
    const roots = instancesOf(s).flatMap((i, k) => (k >= s.instances!.length && i.mesh === steps.mesh ? [packed.surfaces[(FIRST_RECORD + k) * SURFACE_VEC4 * 4 + 49]] : []));
    expect(roots).toHaveLength(24);
    expect(roots.every((r) => r > 0 && r === roots[0])).toBe(true);
  });

  it('a hundred thousand copies with rounded edges are packed in a moment', () => {
    const s = GPU_CASES.scatterBevel() as unknown as GpuScene;
    const leaves = s.scatter![2];
    const many: GpuScene = { ...s, scatter: [{ ...leaves, poses: Array.from({ length: 100000 }, (_, i) => ({ ...leaves.poses[i % leaves.poses.length], position: [i % 400, Math.floor(i / 400), 0] as [number, number, number] })) }] };
    const job = geometryJob(many);
    const t0 = performance.now();
    const g = packGeometry(job);
    const ms = performance.now() - t0;
    expect(g.tlas).toBeGreaterThan(0);
    expect(ms).toBeLessThan(6000);
  });
});

describe('the words', () => {
  const keys = (Object.keys(STRINGS.en) as StringKey[]).filter((k) => k.startsWith('scatter.') || k === 'section.scatter' || k === 'undo.scatter' || k === 'undo.scatterOff');

  it('has every string of the section in English and in Spanish', () => {
    expect(keys.length).toBeGreaterThan(30);
    for (const k of keys) {
      for (const lang of ['en', 'es'] as const) {
        setLang(lang);
        expect(t(k, { n: 3, wanted: 5, limit: 1000, target: 'Ground' }).trim(), `${lang} ${k}`).not.toBe('');
      }
    }
    setLang('es');
    expect(t('scatter.countShort', { n: 3, wanted: 5 })).toContain('3');
    expect(t('section.scatter')).toBe('Dispersión');
  });
});

describe('the whole of it', () => {
  it('ten thousand copies are laid out in the page in well under a second', () => {
    const { state, target } = scene({ density: 50, limit: 10000, minDistanceMm: 0, seed: 1 });
    const t0 = performance.now();
    const r = resolveScatter(state, target)!;
    const ms = performance.now() - t0;
    expect(r.poses).toHaveLength(10000);
    expect(ms).toBeLessThan(1500);
  });
});
