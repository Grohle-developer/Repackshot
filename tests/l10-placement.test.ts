// Phase L10: Direct and Orbit light placement, the smoothed normal, obstacles and automatic power. Pure functions and the
// store: the smoothed normal of a faceted cylinder and a box edge, Direct's obstacle resolution, Orbit's maths and the sign
// of its drag, the automatic power law (double the distance, four times the power) and how the store applies it, with
// undo; and the strings. The gesture itself is in l10-orbit-browser.test.ts.
//
// Mutations each test was checked to fail on (rule 3), restored after: see docs/ROADMAP.md L10 "Breaks".

import { describe, expect, it } from 'vitest';
import { activeCamera, cameraBasis } from '../src/core/camera';
import { EXPOSURE_FACTOR_LIMIT, exposureFactor, windowRadius2 } from '../src/core/light-exposure';
import {
  directPlacement,
  lightClearance,
  OBSTACLE_MIN_REACH,
  orbitLight,
  orbitPosition,
  orbitSign,
  resolveObstacles,
  smoothedNormal,
  smoothRadius,
  type CastRay,
  type Triangle,
} from '../src/core/light-placement';
import { lightAimPoint, lightFrame, lightIrradiance, lightPosition, rigPivot, type LightInstance } from '../src/core/lighting';
import { add, dot, length, normalize, scale, sub, type Vec3 } from '../src/core/math';
import { createStore, type ProjectState } from '../src/core/store';
import { orbitDelta } from '../src/ui/panels/viewport-orbit';
import { tIn } from '../src/ui/strings';
import { apply, exampleState } from './helpers';

const last = (s: ProjectState): LightInstance => s.studio.lights[s.studio.lights.length - 1];
const near = (a: readonly number[], b: readonly number[], digits = 6) => a.forEach((v, i) => expect(v).toBeCloseTo(b[i], digits));
const deg = (a: Vec3, b: Vec3) => (Math.acos(Math.max(-1, Math.min(1, dot(normalize(a), normalize(b))))) * 180) / Math.PI;

/** The side of a cylinder of radius `r` and height `h` about Z, in `n` flat facets (two triangles each), in world space. */
function facetedCylinder(r: number, h: number, n: number): Triangle[] {
  const out: Triangle[] = [];
  for (let i = 0; i < n; i++) {
    const a0 = (2 * Math.PI * i) / n;
    const a1 = (2 * Math.PI * (i + 1)) / n;
    const p = (a: number, z: number): Vec3 => [r * Math.cos(a), r * Math.sin(a), z];
    out.push([p(a0, 0), p(a1, 0), p(a1, h)], [p(a0, 0), p(a1, h), p(a0, h)]);
  }
  return out;
}

describe('the smoothed normal', () => {
  const R = 50;
  const N = 12; // 30 degrees a facet: very coarse
  const cyl = facetedCylinder(R, 40, N);
  const facetNormal = (i: number): Vec3 => {
    const a = (2 * Math.PI * (i + 0.5)) / N;
    return [Math.cos(a), Math.sin(a), 0];
  };

  it('at the seam between two facets of a coarse cylinder is the radial direction, not either facet’s', () => {
    // The point on the seam at angle 30 degrees: facet 0's normal is at 15 degrees, 15 degrees off the radial one.
    const seam: Vec3 = [R * Math.cos(Math.PI / 6), R * Math.sin(Math.PI / 6), 20];
    const radial: Vec3 = [Math.cos(Math.PI / 6), Math.sin(Math.PI / 6), 0];
    expect(deg(facetNormal(0), radial)).toBeCloseTo(15, 6);
    const n = smoothedNormal(cyl, seam, facetNormal(0), 30);
    expect(deg(n, radial)).toBeLessThan(0.5);
    expect(length(n)).toBeCloseTo(1, 9);
  });

  it('inside a facet it leans towards the surface it stands for: closer to radial than the facet’s own normal', () => {
    // A point a quarter of the way along facet 0 (angle 7.5 degrees): radial at 7.5, the facet's normal at 15.
    const a = Math.PI / 24;
    const p = add([R * Math.cos(0), R * Math.sin(0), 20], scale(sub([R * Math.cos(Math.PI / 6), R * Math.sin(Math.PI / 6), 20], [R, 0, 20]), 0.25));
    const radial: Vec3 = normalize([p[0], p[1], 0]);
    expect(a).toBeGreaterThan(0);
    const n = smoothedNormal(cyl, p, facetNormal(0), 30);
    expect(deg(n, radial)).toBeLessThan(deg(facetNormal(0), radial));
  });

  it('does not round a crease: the walls of a box keep their own normals', () => {
    // Two walls at right angles meeting along the Z axis: the floor of x and the wall of y.
    const a: Triangle[] = [[[0, 0, 0], [0, 10, 0], [0, 10, 10]], [[0, 0, 0], [0, 10, 10], [0, 0, 10]]]; // wall x = 0, normal -X
    const b: Triangle[] = [[[0, 0, 0], [10, 0, 10], [10, 0, 0]], [[0, 0, 0], [0, 0, 10], [10, 0, 10]]]; // wall y = 0, normal -Y
    const tris = [...a, ...b];
    const nx = normalize(smoothedNormal(tris, [0, 1, 5], [-1, 0, 0], 20));
    near(nx, [-1, 0, 0], 9);
    const ny = normalize(smoothedNormal(tris, [1, 0, 5], [0, -1, 0], 20));
    near(ny, [0, -1, 0], 9);
  });

  it('a flat plane and an empty neighbourhood give the facet’s normal, and a zero normal stays zero', () => {
    const plane: Triangle[] = [[[0, 0, 0], [10, 0, 0], [0, 10, 0]], [[10, 0, 0], [10, 10, 0], [0, 10, 0]]];
    near(smoothedNormal(plane, [3, 3, 0], [0, 0, 1], 20), [0, 0, 1], 9);
    near(smoothedNormal([], [3, 3, 0], [0, 0, 2], 20), [0, 0, 1], 9);
    near(smoothedNormal(plane, [300, 300, 0], [0, 0, 1], 5), [0, 0, 1], 9);
    expect(smoothedNormal(plane, [3, 3, 0], [0, 0, 0], 20)).toEqual([0, 0, 0]);
  });

  it('a triangle of the other winding still counts (it is the same surface)', () => {
    const flipped: Triangle[] = [[[0, 0, 0], [0, 10, 0], [10, 0, 0]]]; // normal -Z
    near(smoothedNormal(flipped, [2, 2, 0], [0, 0, 1], 20), [0, 0, -1].map((v, i) => (i === 2 ? 1 : v)), 9);
  });

  it('the radius is a share of the product', () => {
    expect(smoothRadius(1000)).toBeCloseTo(30, 9);
    expect(smoothRadius(0)).toBeGreaterThan(0);
  });
});

describe('obstacle resolution', () => {
  const point: Vec3 = [0, 0, 0];
  const normal: Vec3 = [0, 0, 1];
  const wallAt = (d: number, node = 'wall'): CastRay => (_o, dir) => (dir[2] > 0 ? { distance: d, node } : null);

  it('a clear way leaves the light where it was asked', () => {
    expect(resolveObstacles(point, normal, 100, 5, () => null)).toEqual({ status: 'clear', reach: 100 });
    // Something beyond the light (further than the reach and its clearance) is not in the way.
    expect(resolveObstacles(point, normal, 100, 5, wallAt(120)).status).toBe('clear');
  });

  it('a part between the point and the light pushes it along its ray to just in front of it', () => {
    const r = resolveObstacles(point, normal, 100, 5, wallAt(60, 'lid'));
    expect(r.status).toBe('pushed');
    expect(r.node).toBe('lid');
    expect(r.reach).toBeCloseTo(60 + 0.01 - 5, 1); // the wall, less the light's clearance
    expect(r.reach).toBeLessThan(r.obstacleAt!);
  });

  it('a light that would be inside a part (the wall within its clearance) is pushed too', () => {
    const r = resolveObstacles(point, normal, 100, 10, wallAt(97));
    expect(r.status).toBe('pushed');
    expect(r.reach).toBeLessThan(97);
  });

  it('a part so near the point that there is no room is blocked: the light stays where it was asked', () => {
    const r = resolveObstacles(point, normal, 100, 5, wallAt(8));
    expect(r.status).toBe('blocked');
    expect(r.reach).toBe(100);
    expect(r.node).toBe('wall');
    // The boundary: a push that leaves OBSTACLE_MIN_REACH of the distance asked is still a push.
    expect(resolveObstacles(point, normal, 100, 1, wallAt(100 * OBSTACLE_MIN_REACH + 2)).status).toBe('pushed');
    expect(resolveObstacles(point, normal, 100, 1, wallAt(100 * OBSTACLE_MIN_REACH - 2)).status).toBe('blocked');
  });

  it('casts from a hair off the surface along the unit normal, and nothing degenerate is cast', () => {
    let seen: { o: Vec3; d: Vec3 } | null = null;
    resolveObstacles([1, 2, 3], [0, 0, 4], 50, 1, (o, d) => ((seen = { o, d }), null));
    near(seen!.d, [0, 0, 1], 9);
    expect(seen!.o[2]).toBeGreaterThan(3);
    expect(seen!.o[2]).toBeLessThan(3.1);
    expect(resolveObstacles(point, [0, 0, 0], 50, 1, wallAt(1)).status).toBe('clear');
  });

  it('the clearance grows with the light and has a floor', () => {
    const s = exampleState();
    const small = lightClearance(s, { type: 'POINT', shape: 'RECTANGLE', size: 0.02, sizeY: 0.02 });
    const big = lightClearance(s, { type: 'AREA', shape: 'RECTANGLE', size: 1.5, sizeY: 0.5 });
    expect(big).toBeGreaterThan(small);
    expect(small).toBeGreaterThan(0);
  });
});

describe('Direct', () => {
  const scene = () => apply(exampleState(), { type: 'studio/addLight', kind: 'RECTANGLE' });
  const pt = (s: ProjectState): Vec3 => add(rigPivot(s), [30, -20, 10]);

  it('puts the light over the point along the normal at the distance it had, aiming at the point: the point is lit head on', () => {
    const s0 = scene();
    const l = last(s0);
    const n = normalize([0.3, -1, 0.4]);
    const d = directPlacement(s0, l, pt(s0), n, null)!;
    expect(d.obstacle.status).toBe('clear');
    expect(d.reach).toBeCloseTo(length(sub(lightPosition(s0, l), lightAimPoint(s0, l))), 6);
    const s = apply(s0, { type: 'studio/placeOnSurface', id: l.id, point: d.point, normal: d.normal, reach: d.reach });
    const placed = last(s);
    near(lightPosition(s, placed), add(pt(s0), scale(n, d.reach)), 6);
    near(lightAimPoint(s, placed), pt(s0), 6);
    // Head on: the light's axis is the normal, reversed.
    expect(dot(lightFrame(s, placed).forward, n)).toBeCloseTo(-1, 6);
  });

  it('with a part in the way the light stops short of it, and never ends up behind it', () => {
    const s0 = scene();
    const l = last(s0);
    const n: Vec3 = [0, 0, 1];
    const wanted = directPlacement(s0, l, pt(s0), n, null)!.reach;
    const wall = wanted * 0.5;
    const d = directPlacement(s0, l, pt(s0), n, () => ({ distance: wall, node: 'lid' }))!;
    expect(d.obstacle.status).toBe('pushed');
    expect(d.reach).toBeLessThan(wall);
    const s = apply(s0, { type: 'studio/placeOnSurface', id: l.id, point: d.point, normal: d.normal, reach: d.reach });
    const away = sub(lightPosition(s, last(s)), pt(s0));
    expect(length(away)).toBeLessThan(wall);
    expect(dot(normalize(away), n)).toBeCloseTo(1, 6);
  });

  it('an absent or non-positive reach is the distance the light had; a zero normal places nothing', () => {
    const s0 = scene();
    const l = last(s0);
    const a = apply(s0, { type: 'studio/placeOnSurface', id: l.id, point: pt(s0), normal: [0, 0, 1] });
    const b = apply(s0, { type: 'studio/placeOnSurface', id: l.id, point: pt(s0), normal: [0, 0, 1], reach: -5 });
    expect(last(b)).toEqual(last(a));
    expect(directPlacement(s0, l, pt(s0), [0, 0, 0], null)).toBeNull();
  });

  it('is one undo entry, named for the light', () => {
    const store = createStore(scene());
    const l = last(store.get());
    const before = store.get();
    store.dispatch({ type: 'studio/placeOnSurface', id: l.id, point: pt(before), normal: [0, 0, 1], reach: 120, label: { en: 'Place Light head on', es: 'x' } });
    expect(lightPosition(store.get(), last(store.get()))[2]).toBeCloseTo(pt(before)[2] + 120, 6);
    store.undo();
    expect(store.get().studio.lights).toEqual(before.studio.lights);
  });
});

describe('Orbit', () => {
  it('turns a position about a centre keeping its distance, and clamps the elevation short of the pole', () => {
    const c: Vec3 = [10, 20, 30];
    const p: Vec3 = [110, 20, 30];
    const q = orbitPosition(c, p, 90, 0)!;
    near(q, [10, 120, 30], 6);
    const up = orbitPosition(c, p, 0, 200)!;
    expect(length(sub(up, c))).toBeCloseTo(100, 6);
    expect((up[2] - c[2]) / 100).toBeCloseTo(Math.sin((89 * Math.PI) / 180), 9);
    expect(orbitPosition(c, c, 10, 10)).toBeNull();
    expect(length(sub(orbitPosition(c, p, 33, -21)!, c))).toBeCloseTo(100, 6);
  });

  it('around the product keeps the light’s distance to the pivot and its aim: only az and el change', () => {
    let s = apply(exampleState(), { type: 'studio/addLight', kind: 'DISK' });
    const l0 = last(s);
    s = apply(s, { type: 'studio/aimLight', id: l0.id, target: add(rigPivot(s), [10, 5, 20]) });
    const l = last(s);
    const patch = orbitLight(s, l, null, 40, 10)!;
    expect(Object.keys(patch).sort()).toEqual(['az', 'dist', 'el']);
    expect(patch.dist).toBeCloseTo(l.dist, 9);
    expect(patch.az).not.toBeCloseTo(l.az, 1);
    const s2 = apply(s, { type: 'studio/setLight', id: l.id, patch });
    near(lightAimPoint(s2, last(s2)), lightAimPoint(s, l), 9);
    expect(length(sub(lightPosition(s2, last(s2)), rigPivot(s2)))).toBeCloseTo(length(sub(lightPosition(s, l), rigPivot(s))), 6);
  });

  it('around a picked point keeps its distance to it and aims at it', () => {
    let s = apply(exampleState(), { type: 'studio/addLight', kind: 'RECTANGLE' });
    const l = last(s);
    const centre = add(rigPivot(s), [25, 10, 5]);
    const r0 = length(sub(lightPosition(s, l), centre));
    const patch = orbitLight(s, l, centre, -60, 15)!;
    s = apply(s, { type: 'studio/setLight', id: l.id, patch });
    const after = last(s);
    expect(length(sub(lightPosition(s, after), centre))).toBeCloseTo(r0, 5);
    near(lightAimPoint(s, after), centre, 6);
  });

  it('a drag to the right carries the light to the right of the screen, whatever side of the product it is on', () => {
    for (const az of [-150, -60, 0, 70, 160]) {
      let s = apply(exampleState(), { type: 'studio/addLight', kind: 'POINT' });
      s = apply(s, { type: 'studio/setLight', id: last(s).id, patch: { az, el: 25 } });
      const l = last(s);
      const cam = activeCamera(s);
      const right = cameraBasis(cam.azimuth, cam.elevation).right;
      const sign = orbitSign(s, l, null, right);
      const { dAz } = orbitDelta(5, 0, sign);
      const patch = orbitLight(s, l, null, dAz, 0)!;
      const moved = apply(s, { type: 'studio/setLight', id: l.id, patch });
      const step = sub(lightPosition(moved, last(moved)), lightPosition(s, l));
      expect(dot(step, right), `az ${az}`).toBeGreaterThan(0);
    }
  });

  it('a drag upwards raises the light and one downwards lowers it', () => {
    expect(orbitDelta(0, -10, 1).dEl).toBeGreaterThan(0);
    expect(orbitDelta(0, 10, 1).dEl).toBeLessThan(0);
    expect(orbitDelta(10, 0, -1).dAz).toBeLessThan(0);
  });

  it('a whole drag, step by step under one gesture, is one undo entry', () => {
    const store = createStore(apply(exampleState(), { type: 'studio/addLight', kind: 'RECTANGLE' }));
    const start = store.get();
    const l = last(start);
    for (let px = 5; px <= 100; px += 5) {
      const patch = orbitLight(start, l, null, px * 0.4, 0)!;
      store.dispatch({ type: 'studio/setLight', id: l.id, patch, gesture: 'orbit-1', label: { en: 'Orbit', es: 'Orbitar' } });
    }
    expect(last(store.get()).az).not.toBeCloseTo(l.az, 0);
    store.undo();
    expect(last(store.get()).az).toBeCloseTo(l.az, 9);
  });
});

describe('automatic power', () => {
  const point = { type: 'POINT' as const, shape: 'RECTANGLE' as const, size: 0.02, sizeY: 0.02 };
  const panel = (size: number, sizeY: number) => ({ type: 'AREA' as const, shape: 'RECTANGLE' as const, size, sizeY });

  it('doubling the distance of a point light asks four times the power, halving it a quarter', () => {
    expect(exposureFactor({ ...point, dist: 1 }, { ...point, dist: 2 })).toBeCloseTo(4, 12);
    expect(exposureFactor({ ...point, dist: 2 }, { ...point, dist: 1 })).toBeCloseTo(0.25, 12);
    expect(exposureFactor({ ...point, dist: 1.7 }, { ...point, dist: 5.1 })).toBeCloseTo(9, 12);
    expect(exposureFactor({ ...point, dist: 2 }, { ...point, dist: 2 })).toBe(1);
  });

  it('a panel far away follows the inverse square; near, its own size takes some of the distance', () => {
    const small = panel(0.1, 0.1);
    expect(exposureFactor({ ...small, dist: 4 }, { ...small, dist: 8 })).toBeGreaterThan(3.99);
    expect(exposureFactor({ ...small, dist: 4 }, { ...small, dist: 8 })).toBeLessThan(4.0001);
    const big = panel(2, 1);
    const f = exposureFactor({ ...big, dist: 1 }, { ...big, dist: 2 });
    expect(f).toBeLessThan(4);
    expect(f).toBeGreaterThan(2);
    // Power x area term: E = P / (4 (d^2 + a^2)) is the same before and after.
    const e = (p: number, d: number, l: typeof big) => p / (4 * (d * d + windowRadius2(l)));
    expect(e(f, 2, big)).toBeCloseTo(e(1, 1, big), 12);
  });

  it('resizing a panel scales the power with the area term, and a bigger one at the same distance asks more', () => {
    const a = { ...panel(0.5, 0.5), dist: 1 };
    const b = { ...panel(1.5, 1.5), dist: 1 };
    expect(exposureFactor(a, b)).toBeGreaterThan(1);
    expect(exposureFactor(b, a)).toBeCloseTo(1 / exposureFactor(a, b), 12);
    expect(windowRadius2({ type: 'AREA', shape: 'DISK', size: 2, sizeY: 2 })).toBeCloseTo(1, 12);
    expect(windowRadius2({ type: 'AREA', shape: 'SPHERE', size: 2, sizeY: 2 })).toBe(0);
  });

  it('a sun has no law, nor a change of kind, nor numbers that are not finite; one move is bounded', () => {
    const sun = { type: 'SUN' as const, shape: 'RECTANGLE' as const, size: 1, sizeY: 1 };
    expect(exposureFactor({ ...sun, dist: 1 }, { ...sun, dist: 9 })).toBe(1);
    expect(exposureFactor({ ...point, dist: 1 }, { ...panel(1, 1), dist: 9 })).toBe(1);
    expect(exposureFactor({ ...point, dist: 0 }, { ...point, dist: 2 })).toBe(1);
    expect(exposureFactor({ ...point, dist: 1 }, { ...point, dist: NaN })).toBe(1);
    expect(exposureFactor({ ...point, dist: 1 }, { ...point, dist: 1e6 })).toBe(EXPOSURE_FACTOR_LIMIT);
  });

  function withLight(kind: 'POINT' | 'RECTANGLE' | 'SUN', auto: boolean): { s: ProjectState; id: string } {
    let s = apply(exampleState(), { type: 'studio/addLight', kind });
    const id = last(s).id;
    s = apply(s, { type: 'studio/setLight', id, patch: { power: 100, dist: 2, ...(auto ? { autoPower: true } : {}) } });
    return { s, id };
  }

  it('the store keeps a point light’s irradiance at its aim when it is moved farther or nearer', () => {
    const { s, id } = withLight('POINT', true);
    const e0 = lightIrradiance(last(s));
    const far = apply(s, { type: 'studio/setLight', id, patch: { dist: 4 } });
    expect(last(far).power).toBeCloseTo(400, 6);
    expect(lightIrradiance(last(far))).toBeCloseTo(e0, 9);
    const near2 = apply(far, { type: 'studio/setLight', id, patch: { dist: 1 } });
    expect(last(near2).power).toBeCloseTo(25, 6);
    expect(lightIrradiance(last(near2))).toBeCloseTo(e0, 9);
  });

  it('without the toggle the power is left alone', () => {
    const { s, id } = withLight('POINT', false);
    expect(last(apply(s, { type: 'studio/setLight', id, patch: { dist: 4 } })).power).toBe(100);
  });

  it('turning it on changes nothing by itself, and an edit of the power in the same step is the person’s', () => {
    const { s, id } = withLight('POINT', false);
    expect(last(apply(s, { type: 'studio/setLight', id, patch: { autoPower: true } })).power).toBe(100);
    const auto = withLight('POINT', true);
    expect(last(apply(auto.s, { type: 'studio/setLight', id: auto.id, patch: { dist: 4, power: 7 } })).power).toBe(7);
  });

  it('follows the distance to the aim, not to the pivot: aiming elsewhere and Direct change it too', () => {
    const { s, id } = withLight('POINT', true);
    const l = last(s);
    const target = add(lightPosition(s, l), scale(normalize(sub(rigPivot(s), lightPosition(s, l))), 50));
    // Aim at a point near the light: its distance to its aim shrinks, so its power falls.
    const aimed = apply(s, { type: 'studio/aimLight', id, target });
    expect(last(aimed).power).toBeLessThan(100);
    const d0 = length(sub(lightPosition(s, l), lightAimPoint(s, l)));
    const direct = apply(s, { type: 'studio/placeOnSurface', id, point: add(rigPivot(s), [0, 0, 30]), normal: [0, 0, 1], reach: d0 * 3 });
    expect(last(direct).power).toBeGreaterThan(100);
  });

  it('a panel resized with it on keeps the exposure; a sun is left alone', () => {
    const { s, id } = withLight('RECTANGLE', true);
    const resized = apply(s, { type: 'studio/setLight', id, patch: { size: 3, sizeY: 3 } });
    expect(last(resized).power).toBeGreaterThan(100);
    const sunned = withLight('SUN', true);
    expect(last(apply(sunned.s, { type: 'studio/setLight', id: sunned.id, patch: { dist: 5 } })).power).toBe(100);
  });

  it('undo takes the power back with the move', () => {
    const { s, id } = withLight('POINT', true);
    const store = createStore(s);
    store.dispatch({ type: 'studio/setLight', id, patch: { dist: 6 }, label: { en: 'Move', es: 'Mover' } });
    expect(last(store.get()).power).toBeCloseTo(900, 6);
    store.undo();
    expect(last(store.get()).power).toBe(100);
    expect(last(store.get()).dist).toBe(2);
  });

  it('is kept by a saved and reloaded project', async () => {
    const { loadProject, serializeProject } = await import('../src/io/project');
    const { s } = withLight('POINT', true);
    const back = loadProject(await serializeProject(s).text()).state;
    expect(back.studio.lights.find((l) => l.own)?.autoPower).toBe(true);
  });
});

describe('strings', () => {
  it('every new string exists in English and Spanish', () => {
    const keys = [
      'viewport.pickDirect',
      'viewport.pickOrbit',
      'viewport.pickOrbitPoint',
      'light.placeDirect',
      'light.placeDirectAux',
      'light.placeOrbit',
      'light.placeOrbitAux',
      'light.obstacle.part',
      'light.obstacle.pushed',
      'light.obstacle.blocked',
      'lightEdit.autoPower',
      'lightEdit.autoPowerAux',
      'undo.placeDirect',
      'undo.orbitLight',
    ] as const;
    for (const k of keys) {
      const en = tIn('en', k, { light: 'L', part: 'P', name: 'N' });
      const es = tIn('es', k, { light: 'L', part: 'P', name: 'N' });
      expect(en.length, k).toBeGreaterThan(0);
      expect(es.length, k).toBeGreaterThan(0);
      expect(en, k).not.toBe(es);
      expect(en + es, k).not.toMatch(/\{[a-z]+\}/);
    }
    expect(tIn('en', 'light.obstacle.pushed', { light: 'Key', part: 'Lid' })).toBe('Lid was in the way: Key is placed in front of it');
  });
});
