// Brush orientation (phase E7c, the owner's request): the brush lies on the surface under the pointer, turned by its normal,
// as in Nomad Sculpt, instead of being a screen circle. A stamp is a disc of millimetres on the tangent plane (the same size
// on the surface at any angle of view); the cursor is a ring lying on the surface; the normal is the smoothed one of L10, so
// it does not jitter from facet to facet; and the option (*Follow the surface* by default, or *Screen* as before) is kept.
// Without a DOM; the cursor in the real view is in brush-surface-browser.test.ts.

import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { defaultSettings, SETTING_ROWS } from '../src/core/settings';
import type { MeshData } from '../src/core/meshes';
import { BRUSH_DEFAULTS, dabProjected, dabSurface, MaskEditor, mirrorNormal, Stroke, surfaceOf, type Brush } from '../src/core/paint-brush';
import { brushNormal, normalThrough } from '../src/core/paint-surface';
import { defaultLayout } from '../src/core/settings';
import { createStore } from '../src/core/store';
import { BrushCursor } from '../src/render/brush-cursor';
import { STRINGS, type StringKey } from '../src/ui/strings';
import type { AppServices } from '../src/ui/ports';
import type { Ctx } from '../src/ui/reactive';
import { brushing, setBrush, startBrush, stopBrush } from '../src/ui/paint-commands';
import { createUiStore } from '../src/ui/ui-state';
import { exampleState } from './helpers';
import { gridMesh } from './uv-fixtures';

const SIZE = 1024;
const hard: Brush = { ...BRUSH_DEFAULTS, hardness: 1, strength: 1 };

/** The 100 mm square grid of `gridMesh` turned about X by `deg`, its UVs the plane's own (so a texel is 100/1024 mm of the plane). */
function tiltedPlane(deg: number): { data: MeshData; normal: [number, number, number]; at: (u: number, v: number) => [number, number, number] } {
  const g = gridMesh(24, 100);
  const c = Math.cos((deg * Math.PI) / 180);
  const s = Math.sin((deg * Math.PI) / 180);
  const positions = Float32Array.from(g.positions);
  for (let i = 0; i < positions.length; i += 3) {
    const y = positions[i + 1];
    positions[i + 1] = y * c;
    positions[i + 2] = y * s;
  }
  const at = (u: number, v: number): [number, number, number] => {
    const y = (v - 0.5) * 100;
    return [(u - 0.5) * 100, y * c, y * s];
  };
  return { data: { ...g, positions, uvs2: g.uvs }, normal: [0, -s, c], at };
}

/** The painted texels of a mask as points of the tilted plane (mm). */
function paintedOn(ed: MaskEditor, at: (u: number, v: number) => [number, number, number]): [number, number, number][] {
  const out: [number, number, number][] = [];
  for (let y = 0; y < SIZE; y++) for (let x = 0; x < SIZE; x++) if (ed.get(x, y) > 0) out.push(at((x + 0.5) / SIZE, 1 - (y + 0.5) / SIZE));
  return out;
}

describe('the stamp is a disc on the tangent plane', () => {
  for (const tilt of [0, 35, 70]) {
    it(`on a plane tilted ${tilt}°, with the brush along its normal, it is a disc of the radius in surface millimetres`, () => {
      const { data, normal, at } = tiltedPlane(tilt);
      const s = surfaceOf(data, 1)!;
      const ed = new MaskEditor({ size: SIZE, tiles: {} });
      const centre = at(0.5, 0.5);
      dabProjected(ed, s, centre, normal, { ...hard, radius: 12 });
      const pts = paintedOn(ed, at);
      const texel = 100 / SIZE;
      expect(pts.length).toBeGreaterThan(0);
      // Every painted texel is within the radius of the centre in the plane (to a texel), and the disc is full.
      for (const p of pts) expect(Math.hypot(p[0] - centre[0], p[1] - centre[1], p[2] - centre[2])).toBeLessThanOrEqual(12 + 1.5 * texel);
      const area = pts.length * texel * texel;
      expect(area).toBeGreaterThan(Math.PI * 11.5 * 11.5);
      expect(area).toBeLessThan(Math.PI * 12.5 * 12.5);
    });
  }

  it('the same disc comes whatever the angle: a grazing view changes nothing on the surface', () => {
    const counts = [0, 40, 80].map((tilt) => {
      const { data, normal, at } = tiltedPlane(tilt);
      const ed = new MaskEditor({ size: SIZE, tiles: {} });
      dabProjected(ed, surfaceOf(data, 1)!, at(0.5, 0.5), normal, { ...hard, radius: 9 });
      return paintedOn(ed, at).length;
    });
    expect(Math.max(...counts) - Math.min(...counts)).toBeLessThanOrEqual(2);
  });

  it('a normal that is not the plane\'s makes the disc narrower on it, as a stamp tilted against the surface would be', () => {
    const { data, normal, at } = tiltedPlane(0);
    const s = surfaceOf(data, 1)!;
    const straight = new MaskEditor({ size: SIZE, tiles: {} });
    dabProjected(straight, s, at(0.5, 0.5), normal, { ...hard, radius: 12 });
    const slanted = new MaskEditor({ size: SIZE, tiles: {} });
    // 60 degrees off: the facing test passes (the surface still faces the brush) but the footprint is the ellipse of a tilted disc.
    dabProjected(slanted, s, at(0.5, 0.5), [Math.sin(1.05), 0, Math.cos(1.05)], { ...hard, radius: 12 });
    const a = paintedOn(straight, at).length;
    const b = paintedOn(slanted, at).length;
    // The depth slab cuts a plane that is tilted to the brush: its height grows with the distance, so it narrows.
    expect(b).toBeLessThan(a * 0.9);
  });

  it('with the ball of the screen orientation the same dab on the plane is the same disc (the two agree where the surface is flat)', () => {
    const { data, normal, at } = tiltedPlane(50);
    const s = surfaceOf(data, 1)!;
    const a = new MaskEditor({ size: SIZE, tiles: {} });
    const b = new MaskEditor({ size: SIZE, tiles: {} });
    dabProjected(a, s, at(0.4, 0.6), normal, { ...hard, radius: 10 });
    dabSurface(b, s, at(0.4, 0.6), { ...hard, radius: 10 });
    expect(Math.abs(paintedOn(a, at).length - paintedOn(b, at).length)).toBeLessThanOrEqual(3);
  });
});

/** Two plates 2 mm apart, the front one facing +Z and the back one -Z (its winding reversed); the front in the left half of the UVs, the back in the right. */
function plates(): MeshData {
  const g = gridMesh(12, 100);
  const T = g.positions.length / 3;
  const positions = new Float32Array(2 * g.positions.length);
  const uvs = new Float32Array(2 * g.uvs!.length);
  positions.set(g.positions);
  uvs.set(g.uvs!);
  for (let i = 0; i < T; i++) {
    positions[3 * (T + i)] = g.positions[3 * i];
    positions[3 * (T + i) + 1] = g.positions[3 * i + 1];
    positions[3 * (T + i) + 2] = -2;
    // Left half of the UV square for the front, right half for the back.
    uvs[2 * i] = g.uvs![2 * i] * 0.5;
    uvs[2 * (T + i)] = 0.5 + g.uvs![2 * i] * 0.5;
    uvs[2 * (T + i) + 1] = g.uvs![2 * i + 1];
  }
  const indices = new Uint32Array(2 * g.indices.length);
  indices.set(g.indices);
  for (let k = 0; k < g.indices.length; k += 3) {
    // Reversed: it faces down.
    indices[g.indices.length + k] = g.indices[k] + T;
    indices[g.indices.length + k + 1] = g.indices[k + 2] + T;
    indices[g.indices.length + k + 2] = g.indices[k + 1] + T;
  }
  return { positions, normals: new Float32Array(positions.length), indices, uvs, uvs2: uvs };
}

describe('what is behind the surface is not painted through it', () => {
  it('the ball of the screen orientation reaches the back of a thin plate, the stamp that follows the surface does not', () => {
    const s = surfaceOf(plates(), 1)!;
    const side = (ed: MaskEditor, back: boolean): number => {
      let n = 0;
      for (let y = 0; y < SIZE; y++) for (let x = back ? SIZE / 2 : 0; x < (back ? SIZE : SIZE / 2); x++) if (ed.get(x, y) > 0) n++;
      return n;
    };
    const ball = new MaskEditor({ size: SIZE, tiles: {} });
    dabSurface(ball, s, [0, 0, 0], { ...hard, radius: 15 });
    expect(side(ball, false)).toBeGreaterThan(100);
    expect(side(ball, true)).toBeGreaterThan(100);
    const disc = new MaskEditor({ size: SIZE, tiles: {} });
    dabProjected(disc, s, [0, 0, 0], [0, 0, 1], { ...hard, radius: 15 });
    expect(side(disc, false)).toBeGreaterThan(100);
    expect(side(disc, true)).toBe(0);
    // And from the other side it is the back that is painted.
    const under = new MaskEditor({ size: SIZE, tiles: {} });
    dabProjected(under, s, [0, 0, -2], [0, 0, -1], { ...hard, radius: 15 });
    expect(side(under, true)).toBeGreaterThan(100);
    expect(side(under, false)).toBe(0);
  });
});

describe('a stroke along a normal', () => {
  it('Stroke.at with a normal paints discs on the surface; without one it paints balls as before', () => {
    const { data, normal, at } = tiltedPlane(30);
    const s = surfaceOf(data, 1)!;
    const edN = new MaskEditor({ size: SIZE, tiles: {} });
    const withN = new Stroke(edN, { ...hard, radius: 6 }, s, {});
    for (let i = 0; i <= 8; i++) withN.at(at(0.3 + 0.05 * i, 0.5), 1, normal);
    const edB = new MaskEditor({ size: SIZE, tiles: {} });
    const ball = new Stroke(edB, { ...hard, radius: 6 }, s, {});
    for (let i = 0; i <= 8; i++) ball.at(at(0.3 + 0.05 * i, 0.5));
    expect(Math.abs(paintedOn(edN, at).length - paintedOn(edB, at).length)).toBeLessThan(paintedOn(edB, at).length * 0.03);
    // A band 12 mm wide and 40 mm long, plus the two caps (one disc).
    const area = paintedOn(edN, at).length * (100 / SIZE) ** 2;
    expect(area).toBeGreaterThan(12 * 40);
    expect(area).toBeLessThan(12 * 40 + Math.PI * 36 + 20);
  });

  it('the mirrored dab has the mirrored normal, so the mirrored half lies on its own surface', () => {
    expect(mirrorNormal([0.2, 0.3, 0.9], 'X')).toEqual([-0.2, 0.3, 0.9]);
    expect(mirrorNormal([0.2, 0.3, 0.9], 'Z')).toEqual([0.2, 0.3, -0.9]);
  });
});

/** A closed cylinder side of `seg` flat facets (axis Z, radius `r`, 40 tall), UVs by angle and height. */
function facetedCylinder(seg: number, r = 20): MeshData {
  const positions: number[] = [];
  const uvs: number[] = [];
  for (let j = 0; j <= 1; j++) {
    for (let i = 0; i <= seg; i++) {
      const a = (2 * Math.PI * (i % seg)) / seg;
      positions.push(r * Math.cos(a), r * Math.sin(a), j * 40);
      uvs.push(i / seg, j);
    }
  }
  const indices: number[] = [];
  for (let i = 0; i < seg; i++) {
    const a = i;
    const b = i + 1;
    const c = i + seg + 1;
    const d = c + 1;
    indices.push(a, b, d, a, d, c);
  }
  return { positions: Float32Array.from(positions), normals: new Float32Array(positions.length), indices: Uint32Array.from(indices), uvs: Float32Array.from(uvs), uvs2: Float32Array.from(uvs) };
}

describe('the smoothed normal under the brush', () => {
  it('gives the normal of the curve a faceted cylinder stands for, not of the facet that was hit', () => {
    const seg = 24;
    const r = 20;
    const s = surfaceOf(facetedCylinder(seg, r), 1)!;
    const facetAngle = Math.PI / seg;
    let worstFacet = 0;
    let worstSmooth = 0;
    // Points along the facet edge side (where the facet's normal is furthest from the radial one).
    for (let k = 0; k < seg; k++) {
      const a0 = (2 * Math.PI * k) / seg;
      const a1 = (2 * Math.PI * (k + 1)) / seg;
      const t = 0.9;
      const p: [number, number, number] = [r * (Math.cos(a0) * (1 - t) + Math.cos(a1) * t), r * (Math.sin(a0) * (1 - t) + Math.sin(a1) * t), 20];
      const am = (a0 + a1) / 2;
      const facet: [number, number, number] = [Math.cos(am), Math.sin(am), 0];
      const radial = [p[0] / Math.hypot(p[0], p[1]), p[1] / Math.hypot(p[0], p[1]), 0];
      const n = brushNormal(s, p, facet, 8);
      const err = (v: readonly number[]) => Math.acos(Math.min(1, v[0] * radial[0] + v[1] * radial[1] + v[2] * radial[2]));
      worstFacet = Math.max(worstFacet, err(facet));
      worstSmooth = Math.max(worstSmooth, err(n));
      expect(Math.hypot(n[0], n[1], n[2])).toBeCloseTo(1, 6);
    }
    expect(worstFacet).toBeGreaterThan(facetAngle * 0.7);
    expect(worstSmooth).toBeLessThan(worstFacet * 0.5);
  });

  it('does not jitter: the angle between the normals of two points a pixel apart is far below a facet\'s', () => {
    const seg = 24;
    const r = 20;
    const s = surfaceOf(facetedCylinder(seg, r), 1)!;
    let prev: [number, number, number] | null = null;
    let worst = 0;
    for (let i = 0; i < 400; i++) {
      const a = (2 * Math.PI * i) / 400;
      const k = Math.floor((a / (2 * Math.PI)) * seg);
      const am = (2 * Math.PI * (k + 0.5)) / seg;
      // The point is on the facet's flat, between its two corners.
      const a0 = (2 * Math.PI * k) / seg;
      const a1 = (2 * Math.PI * (k + 1)) / seg;
      const t = (a - a0) / (a1 - a0);
      const p: [number, number, number] = [r * (Math.cos(a0) * (1 - t) + Math.cos(a1) * t), r * (Math.sin(a0) * (1 - t) + Math.sin(a1) * t), 20];
      const n = brushNormal(s, p, [Math.cos(am), Math.sin(am), 0], 8);
      if (prev) worst = Math.max(worst, Math.acos(Math.min(1, n[0] * prev[0] + n[1] * prev[1] + n[2] * prev[2])));
      prev = n;
    }
    // A facet's normal jumps by 15 degrees at each edge; the smoothed one moves by a fraction of that between samples.
    expect(worst).toBeLessThan((2 * Math.PI) / seg / 4);
  });

  it('a world normal goes to the part\'s space and back (the transpose of the matrix, not the matrix)', () => {
    // Scaled 1:3 along X, turned 90 about Z: a normal that is not an axis, so the matrix and its transpose differ.
    const c = Math.cos(Math.PI / 2);
    const s = Math.sin(Math.PI / 2);
    const m = [3 * c, 3 * s, 0, 0, -s, c, 0, 0, 0, 0, 1, 0, 5, 6, 7, 1];
    const local = normalThrough(m, [0, 1, 0]);
    // A tangent plane of the part (x = const) maps to a plane of the world: a world normal along Y was X in the part.
    expect(Math.abs(local[0])).toBeCloseTo(1, 6);
    expect(Math.abs(local[1])).toBeLessThan(1e-9);
    expect(Math.hypot(...local)).toBeCloseTo(1, 9);
  });
});

describe('the cursor lies on the surface', () => {
  const asThree = (v: readonly number[]) => new THREE.Vector3(v[0], v[1], v[2]);

  it('stands at the point, turned by the normal, flat in its plane, with the radius asked', () => {
    const cursor = new BrushCursor();
    expect(cursor.group.visible).toBe(false);
    for (const normal of [[0, 0, 1], [0, -1, 0], [0.6, 0, 0.8], [-0.3, 0.5, 0.812403840463596]] as const) {
      const n = asThree(normal).normalize();
      cursor.place({ point: [10, 20, 30], normal: [n.x, n.y, n.z], radius: 15, hardness: 0.5, pixel: 0.3 }, asThree);
      expect(cursor.group.visible).toBe(true);
      // Its axis (+Z of the ring) is the normal; its centre is on the point, a hair along the normal.
      const axis = new THREE.Vector3(0, 0, 1).applyQuaternion(cursor.group.quaternion);
      expect(axis.distanceTo(n)).toBeLessThan(1e-6);
      expect(cursor.group.position.distanceTo(new THREE.Vector3(10, 20, 30))).toBeLessThan(0.1);
      // Every vertex of every ring lies in the tangent plane (local z = 0), the outer ring at the radius.
      let outerMax = 0;
      cursor.group.children.forEach((child, i) => {
        const pos = (child as THREE.Mesh).geometry.getAttribute('position');
        for (let k = 0; k < pos.count; k++) {
          expect(pos.getZ(k)).toBe(0);
          if (i === 1) outerMax = Math.max(outerMax, Math.hypot(pos.getX(k), pos.getY(k)));
        }
      });
      expect(outerMax).toBeGreaterThan(15);
      expect(outerMax).toBeLessThan(15.4);
    }
    cursor.place(null, asThree);
    expect(cursor.group.visible).toBe(false);
    cursor.dispose();
  });

  it('is never picked and draws over the model', () => {
    const cursor = new BrushCursor();
    cursor.place({ point: [0, 0, 0], normal: [0, 0, 1], radius: 10, hardness: 1, pixel: 0.2 }, asThree);
    for (const child of cursor.group.children) {
      const mesh = child as THREE.Mesh;
      const hits: THREE.Intersection[] = [];
      mesh.raycast(new THREE.Raycaster(new THREE.Vector3(0, 0, 5), new THREE.Vector3(0, 0, -1)), hits);
      expect(hits).toHaveLength(0);
      expect((mesh.material as THREE.Material).depthTest).toBe(false);
    }
    // A hard brush has no soft edge to show: one ring.
    expect(cursor.group.children[2].visible).toBe(false);
    cursor.dispose();
  });
});

function make(): Ctx {
  const state = exampleState();
  const part = Object.values(state.scene.nodes).find((n) => n.kind === 'PART' && n.mesh && n.material)!;
  const store = createStore({ ...state, selection: { level: 'PART', ids: [part.id] } });
  const ui = createUiStore({}, { layout: defaultLayout(), onLayout: () => undefined });
  return { store, ui, services: {} as unknown as AppServices };
}

describe('the option', () => {
  it('is Follow the surface by default, and the setting has its words in English and Spanish', () => {
    expect(defaultSettings()['brush.orientation']).toBe('SURFACE');
    const row = SETTING_ROWS.find((r) => r.kind === 'setting' && r.id === 'brush.orientation');
    expect(row).toBeTruthy();
    for (const k of ['set.brush.orientation', 'set.brush.orientation.aux', 'set.brush.orientation.SURFACE', 'set.brush.orientation.SCREEN', 'brush.orientation', 'brush.orientation.surface', 'brush.orientation.screen', 'brush.orientation.tip'] as StringKey[]) {
      expect(STRINGS.en[k].length).toBeGreaterThan(0);
      expect(STRINGS.es[k].length).toBeGreaterThan(0);
    }
  });

  it('starts on the surface, and what is chosen stays: through leaving the mode, entering it again, and a new session', () => {
    const ctx = make();
    expect(startBrush(ctx)).toBe(true);
    expect(ctx.ui.get().brushTool!.orientation).toBe('surface');
    setBrush(ctx, { orientation: 'screen' });
    expect(ctx.ui.get().brushTool!.orientation).toBe('screen');
    // It is a setting (saved with the others), not only the mode's.
    expect(ctx.ui.get().settings['brush.orientation']).toBe('SCREEN');
    stopBrush(ctx);
    expect(brushing(ctx)).toBe(false);
    startBrush(ctx);
    expect(ctx.ui.get().brushTool!.orientation).toBe('screen');
    // A new session reads the setting (the module's memory is gone): the interface state is made from the settings file.
    const fresh = make();
    fresh.ui.set({ settings: ctx.ui.get().settings });
    startBrush(fresh);
    expect(fresh.ui.get().brushTool!.orientation).toBe('screen');
    setBrush(fresh, { orientation: 'surface' });
    expect(fresh.ui.get().settings['brush.orientation']).toBe('SURFACE');
  });
});
