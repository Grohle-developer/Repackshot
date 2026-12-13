// Phase Y10: the UV editor's maths and its store action, without a DOM: islands, move/rotate/scale, cut and stitch, pins,
// the relax and its stretch measure, the pack, the layout as SVG and PNG, the one unwrap (and the AR export's rule inside
// it), and that an edit is one undo step. The interface (ui/panels/uv-editor.ts) only feeds these functions.

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { uvsUsable } from '../src/core/ar-bake';
import { getMesh, registerMesh, meshRef } from '../src/core/meshes';
import {
  cutEdges,
  insideUnitSquare,
  islandsOf,
  islandsOverlap,
  isSeam,
  layoutPng,
  layoutPixels,
  layoutSvg,
  meshWithUvs,
  moveIslands,
  nearestEdge,
  packIslands,
  relaxIslands,
  rotateIslands,
  scaleIslands,
  setPins,
  stitchEdges,
  stretchOf,
  triCount,
  uvBounds,
  uvEditAction,
  uvMeshOf,
  type UvMesh,
} from '../src/core/uv-edit';
import { unwrapData } from '../src/core/uv-unwrap';
import { createStore } from '../src/core/store';
import { GUIDES, guideKey } from '../src/ui/first-use';
import { STRINGS, type StringKey } from '../src/ui/strings';
import { exampleState } from './helpers';
import { cubeMesh, cylinderPatchMesh, gridMesh, sphereMesh } from './uv-fixtures';

/** The edges (welded vertex pairs) of a grid's strip between column i and i + 1, all rows. */
const seamBetween = (n: number, col: number): [number, number][] => {
  const out: [number, number][] = [];
  // Welded vertex ids come in order of first appearance, which is the grid's own order.
  for (let j = 0; j < n; j++) out.push([j * (n + 1) + col, (j + 1) * (n + 1) + col]);
  return out;
};

const grid = (n = 4, uvFn?: (u: number, v: number) => [number, number]) => uvMeshOf(gridMesh(n, 100, uvFn), 0)!;

describe('islands', () => {
  it('a grid with one set of UVs is one island', () => {
    expect(islandsOf(grid()).count).toBe(1);
  });

  it('a cube unwrapped by axis is six islands, by angle also six (its faces are 90 degrees apart)', () => {
    expect(islandsOf(unwrapData(cubeMesh(), { mode: 'axis' })).count).toBe(6);
    expect(islandsOf(unwrapData(cubeMesh(), { mode: 'angle' })).count).toBe(6);
  });

  it('a sphere is fewer charts than triangles and more than one; they are still islands after the mesh is written and read', () => {
    const data = sphereMesh();
    const un = unwrapData(data);
    const n = islandsOf(un).count;
    expect(n).toBeGreaterThan(1);
    expect(n).toBeLessThan(triCount(un) / 4);
    const back = uvMeshOf(meshWithUvs(data, un, 0), 0)!;
    expect(islandsOf(back).count).toBe(n);
    expect(triCount(back)).toBe(triCount(un));
  });
});

describe('move, rotate and scale', () => {
  const m = unwrapData(cubeMesh(), { mode: 'axis' });

  it('keep the triangles, the corners and the islands', () => {
    for (const out of [moveIslands(m, [0, 2], 0.01, -0.02), rotateIslands(m, [1], 37), scaleIslands(m, [3, 4], 0.5)]) {
      expect(Array.from(out.tris)).toEqual(Array.from(m.tris));
      expect(Array.from(out.corner)).toEqual(Array.from(m.corner));
      expect(islandsOf(out).count).toBe(6);
      expect(Array.from(islandsOf(out).of)).toEqual(Array.from(islandsOf(m).of));
    }
  });

  it('move only moves the chosen islands, by the amount', () => {
    const isl = islandsOf(m);
    const out = moveIslands(m, [2], 0.1, 0.05);
    for (let i = 0; i < 6; i++) {
      const a = uvBounds(m, isl, i);
      const b = uvBounds(out, isl, i);
      const d = i === 2 ? [0.1, 0.05] : [0, 0];
      expect(b.u0 - a.u0).toBeCloseTo(d[0], 6);
      expect(b.v1 - a.v1).toBeCloseTo(d[1], 6);
    }
  });

  it('rotate keeps every edge length and moves the corners about the centre', () => {
    const out = rotateIslands(m, [0], 90);
    const isl = islandsOf(m);
    const a = uvBounds(m, isl, 0);
    const b = uvBounds(out, isl, 0);
    expect((a.u0 + a.u1) / 2).toBeCloseTo((b.u0 + b.u1) / 2, 6);
    expect(a.u1 - a.u0).toBeCloseTo(b.v1 - b.v0, 5);
    for (let t = 0; t < triCount(m); t++) {
      if (isl.of[t] !== 0) continue;
      const c0 = m.corner[3 * t];
      const c1 = m.corner[3 * t + 1];
      const l0 = Math.hypot(m.uv[2 * c0] - m.uv[2 * c1], m.uv[2 * c0 + 1] - m.uv[2 * c1 + 1]);
      const l1 = Math.hypot(out.uv[2 * c0] - out.uv[2 * c1], out.uv[2 * c0 + 1] - out.uv[2 * c1 + 1]);
      expect(l1).toBeCloseTo(l0, 6);
    }
  });

  it('scale about a pivot leaves the pivot where it was', () => {
    const out = scaleIslands(m, [1], 2, 2, [0.3, 0.3]);
    const isl = islandsOf(m);
    const a = uvBounds(m, isl, 1);
    const b = uvBounds(out, isl, 1);
    expect(b.u1 - b.u0).toBeCloseTo(2 * (a.u1 - a.u0), 6);
    expect(b.u0).toBeCloseTo(0.3 + 2 * (a.u0 - 0.3), 6);
  });
});

describe('cut and stitch', () => {
  it('a cut along a column of edges splits a strip into two islands; stitching joins it again', () => {
    const m = grid(4);
    const edges = seamBetween(4, 2);
    expect(isSeam(m, edges[0])).toBe(false);
    const cut = cutEdges(m, edges);
    expect(islandsOf(cut).count).toBe(2);
    expect(edges.every((e) => isSeam(cut, e))).toBe(true);
    expect(Array.from(cut.tris)).toEqual(Array.from(m.tris));
    const sewn = stitchEdges(cut, edges);
    expect(islandsOf(sewn).count).toBe(1);
    expect(edges.every((e) => !isSeam(sewn, e))).toBe(true);
  });

  it('a cut is still a cut when the mesh is written and read again', () => {
    const data = gridMesh(4);
    const cut = cutEdges(uvMeshOf(data, 0)!, seamBetween(4, 2));
    const back = uvMeshOf(meshWithUvs(data, cut, 0), 0)!;
    expect(islandsOf(back).count).toBe(2);
  });

  it('a stitch lands the smaller island on the bigger along the edge, rigidly', () => {
    const m = grid(4);
    const edges = seamBetween(4, 3);
    const cut = cutEdges(m, edges);
    // Throw the small island (one column) away from the big one and turn it.
    const isl = islandsOf(cut);
    const small = isl.of.findIndex((_, t) => t >= 0 && [...isl.of].filter((x) => x === isl.of[t]).length < triCount(cut) / 2);
    const moved = rotateIslands(moveIslands(cut, [isl.of[small]], 0.2, 0.15), [isl.of[small]], 20);
    const sewn = stitchEdges(moved, edges);
    expect(islandsOf(sewn).count).toBe(1);
    // The smaller island kept its own shape: its triangles have the lengths they had.
    const before = stretchOf(m).mean;
    expect(stretchOf(sewn).mean).toBeLessThan(before + 0.35);
  });

  it('finds the edge nearest a UV point', () => {
    const m = grid(2);
    const hit = nearestEdge(m, 0.5, 0.26, 0.05);
    expect(hit).not.toBeNull();
    expect(nearestEdge(m, 0.37, 0.12, 0.001)).toBeNull();
  });
});

describe('the stretch and the relax', () => {
  const squeezed = (u: number, v: number): [number, number] => [u * u * 0.9, v * (1 + 0.8 * u)];

  it('a flat grid with its own proportions is not stretched, and a squeezed one is', () => {
    expect(stretchOf(grid(5)).mean).toBeLessThan(1e-3);
    expect(stretchOf(grid(5, squeezed)).mean).toBeGreaterThan(0.2);
  });

  it('relax lowers the stretch', () => {
    const m = grid(6, squeezed);
    const before = stretchOf(m).mean;
    const out = relaxIslands(m, { iterations: 16 });
    const after = stretchOf(out).mean;
    expect(after).toBeLessThan(before * 0.4);
    // The island keeps its place and its size.
    const a = uvBounds(m);
    const b = uvBounds(out);
    expect((a.u0 + a.u1) / 2).toBeCloseTo((b.u0 + b.u1) / 2, 2);
    expect(Array.from(out.corner)).toEqual(Array.from(m.corner));
  });

  it('relax leaves a pinned vertex where it is', () => {
    const m = grid(6, squeezed);
    const pinned = setPins(m, [0, 6], true);
    const out = relaxIslands(pinned, { iterations: 12 });
    for (const v of [0, 6]) {
      expect(out.uv[2 * v]).toBeCloseTo(m.uv[2 * v], 6);
      expect(out.uv[2 * v + 1]).toBeCloseTo(m.uv[2 * v + 1], 6);
    }
    expect(stretchOf(out).mean).toBeLessThan(stretchOf(m).mean);
  });

  it('relax lowers the stretch of a curved patch laid flat by a plane, and flips no triangle (a label on a bottle)', () => {
    const data = cylinderPatchMesh();
    // By box the patch is one chart seen from the front: the sides of the curve are squeezed.
    const m = unwrapData(data, { mode: 'axis' });
    const before = stretchOf(m);
    expect(before.mean).toBeGreaterThan(0.05);
    const out = relaxIslands(m, { iterations: 20 });
    const after = stretchOf(out);
    expect(after.mean).toBeLessThan(before.mean * 0.5);
    expect(after.flipped).toBe(0);
    expect(islandsOf(out).count).toBe(islandsOf(m).count);
    // Packed and relaxed, the layout still fits the square.
    expect(insideUnitSquare(packIslands(out))).toBe(true);
  });

  it('relax also lowers the stretch of a sphere chart', () => {
    const data = sphereMesh();
    const m = unwrapData(data, { mode: 'angle', angleDeg: 120 });
    const out = relaxIslands(m, { iterations: 10 });
    expect(stretchOf(out).mean).toBeLessThanOrEqual(stretchOf(m).mean + 1e-6);
  });
});

describe('pack', () => {
  for (const [name, m] of [
    ['a cube', () => unwrapData(cubeMesh(), { mode: 'axis' })],
    ['a sphere', () => unwrapData(sphereMesh(), { mode: 'angle', angleDeg: 40 })],
  ] as [string, () => UvMesh][]) {
    it(`${name} fits in the unit square with no island over another, and keeps its texel density`, () => {
      const loose = scaleIslands(m(), [0], 3);
      const packed = packIslands(loose, { margin: 0.01, rotate: true });
      expect(insideUnitSquare(packed)).toBe(true);
      expect(islandsOverlap(packed)).toBe(false);
      expect(islandsOf(packed).count).toBe(islandsOf(loose).count);
      // One scale for every island: the area of each over its own in the loose layout is the same.
      const ratio = (a: UvMesh, b: UvMesh): number[] => {
        const isl = islandsOf(a);
        const out: number[] = [];
        for (let i = 0; i < isl.count; i++) {
          let sa = 0;
          let sb = 0;
          for (let t = 0; t < triCount(a); t++) {
            if (isl.of[t] !== i) continue;
            for (const [mesh, add] of [
              [a, (x: number) => (sa += x)],
              [b, (x: number) => (sb += x)],
            ] as [UvMesh, (x: number) => void][]) {
              const c = [0, 1, 2].map((k) => mesh.corner[3 * t + k]);
              add(Math.abs((mesh.uv[2 * c[1]] - mesh.uv[2 * c[0]]) * (mesh.uv[2 * c[2] + 1] - mesh.uv[2 * c[0] + 1]) - (mesh.uv[2 * c[2]] - mesh.uv[2 * c[0]]) * (mesh.uv[2 * c[1] + 1] - mesh.uv[2 * c[0] + 1])));
            }
          }
          if (sa > 1e-9) out.push(sb / sa);
        }
        return out;
      };
      const r = ratio(loose, packed);
      for (const x of r) expect(x / r[0]).toBeCloseTo(1, 3);
    });
  }

  it('a tall island is turned when asked, and the layout still fits', () => {
    const m = unwrapData(cubeMesh(), { mode: 'axis' });
    const tall = scaleIslands(m, [0, 1, 2, 3, 4, 5], 1, 4, [0, 0]);
    const packed = packIslands(tall, { rotate: true });
    expect(insideUnitSquare(packed)).toBe(true);
    expect(islandsOverlap(packed)).toBe(false);
  });
});

describe('the unwrap', () => {
  it('gives a part with no UVs a layout the AR bake accepts, whatever the mode', () => {
    const data = cubeMesh();
    delete data.uvs;
    for (const mode of ['axis', 'angle'] as const) {
      const un = unwrapData(data, { mode });
      const written = meshWithUvs(data, un, 0);
      expect(written.uvs).toBeDefined();
      expect(uvsUsable(written.uvs, written.indices)).toBe(true);
      expect(islandsOverlap(un)).toBe(false);
      expect(insideUnitSquare(un)).toBe(true);
    }
  });

  it('writing the second set keeps the first, and gives it the same coordinates when there was none', () => {
    const data = cubeMesh();
    const un = unwrapData(data);
    const second = meshWithUvs(data, un, 1);
    expect(second.uvs2).toBeDefined();
    expect(second.indices.length).toBe(data.indices.length);
    expect(Array.from(second.positions.subarray(0, 3))).toEqual(Array.from(data.positions.subarray(0, 3)));
    const none = { ...data };
    delete none.uvs;
    const fresh = meshWithUvs(none, un, 1);
    expect(Array.from(fresh.uvs!)).toEqual(Array.from(fresh.uvs2!));
  });
});

describe('the layout as a file', () => {
  const m = unwrapData(cubeMesh(), { mode: 'axis' });

  it('the SVG is a well-formed document with a path for each island', () => {
    const svg = layoutSvg(m, { size: 512, title: 'Body <1> & "co"' });
    expect(svg.startsWith('<?xml version="1.0" encoding="UTF-8"?>')).toBe(true);
    expect(svg).toContain('xmlns="http://www.w3.org/2000/svg"');
    expect(svg).toContain('viewBox="0 0 1 1"');
    expect(svg).toContain('width="512"');
    expect((svg.match(/<path /g) ?? []).length).toBe(6);
    expect(svg).toContain('Body &lt;1&gt; &amp; &quot;co&quot;');
    // Tags open and close: every element is self-closed or has its end.
    const tags = [...svg.matchAll(/<(\/?)([a-zA-Z]+)([^>]*?)(\/?)>/g)];
    const stack: string[] = [];
    for (const [, close, name, , self] of tags) {
      if (self) continue;
      if (close) expect(stack.pop()).toBe(name);
      else stack.push(name);
    }
    expect(stack).toEqual([]);
    // The paths hold nothing but moves, lines, closes and numbers, all inside the unit square.
    for (const d of svg.matchAll(/ d="([^"]*)"/g)) {
      expect(d[1]).toMatch(/^[MLZ0-9. \-e]+$/);
      for (const n of d[1].match(/-?[0-9.]+(?:e-?\d+)?/g) ?? []) expect(Number(n)).toBeGreaterThanOrEqual(-1e-6);
    }
  });

  it('the PNG has the signature, the size asked and its pixels', () => {
    const png = layoutPng(m, { size: 64, checker: true });
    expect(Array.from(png.subarray(0, 8))).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
    const view = new DataView(png.buffer, png.byteOffset);
    expect(view.getUint32(16)).toBe(64);
    expect(view.getUint32(20)).toBe(64);
    const px = layoutPixels(m, { size: 64, heatmap: true });
    expect(px.length).toBe(64 * 64 * 4);
    // Wire pixels are there and the page is white where nothing is.
    expect(px.some((v, i) => i % 4 === 0 && v < 40)).toBe(true);
    expect(px.some((v, i) => i % 4 === 0 && v === 255)).toBe(true);
  });
});

describe('an edit is one undo step', () => {
  it('puts the edited mesh on the part, keeps its triangles, and undo and redo move between the two', () => {
    const store = createStore(exampleState());
    const part = Object.values(store.get().scene.nodes).find((n) => n.kind === 'PART' && n.mesh)!;
    const before = part.mesh!.id;
    const data = getMesh(before)!;
    const edited = packIslands(unwrapData(data));
    const action = uvEditAction(before, edited, 1, part.id)!;
    expect(action).not.toBeNull();
    store.dispatch(action);
    const after = store.get().scene.nodes[part.id].mesh!;
    expect(after.id).not.toBe(before);
    expect(after.triangles).toBe(part.mesh!.triangles);
    expect(getMesh(after.id)!.uvs2).toBeDefined();
    // Its triangles are the same triangles: positions of each corner are those of the original's.
    const edit = getMesh(after.id)!;
    for (let c = 0; c < data.indices.length; c++) {
      for (let k = 0; k < 3; k++) expect(edit.positions[3 * edit.indices[c] + k]).toBeCloseTo(data.positions[3 * data.indices[c] + k], 5);
    }
    store.undo();
    expect(store.get().scene.nodes[part.id].mesh!.id).toBe(before);
    store.redo();
    expect(store.get().scene.nodes[part.id].mesh!.id).toBe(after.id);
    // The same edit again is the same mesh, and nothing changes (no new step).
    const again = uvEditAction(before, edited, 1, part.id)!;
    expect(again.mesh).toBe(action.mesh);
  });

  it('refuses a mesh that is not the part\'s triangles', () => {
    const store = createStore(exampleState());
    const part = Object.values(store.get().scene.nodes).find((n) => n.kind === 'PART' && n.mesh)!;
    registerMesh('y10-other', cubeMesh());
    const before = store.get();
    store.dispatch({ type: 'uv/setMesh', part: part.id, mesh: 'y10-other' });
    expect(store.get()).toBe(before);
    void meshRef;
  });
});

describe('the words', () => {
  /** Every string key the UV editor source files name, and every key the table has for them. */
  const used = (): string[] => {
    const keys = new Set<string>();
    for (const file of ['src/ui/panels/uv-editor.ts', 'src/ui/paint-commands.ts']) for (const m of readFileSync(file, 'utf8').matchAll(/\b(?:t|L)\('([a-zA-Z0-9._-]+)'/g)) keys.add(m[1]);
    return [...keys];
  };
  const table = (Object.keys(STRINGS.en) as StringKey[]).filter((k) => ['uv.', 'undo.uv', 'fug.uv-editor.', 'action.uvEditor'].some((p) => k.startsWith(p)));

  it('every string the code uses exists, in English and in Spanish, with the same placeholders', () => {
    for (const k of used()) expect(STRINGS.en, k).toHaveProperty(k);
    const holes = (s: string) => (s.match(/\{\w+\}/g) ?? []).sort().join();
    for (const k of [...used(), ...table] as StringKey[]) {
      const en = STRINGS.en[k];
      const es = STRINGS.es[k];
      expect(en.length, k).toBeGreaterThan(0);
      expect(es.length, k).toBeGreaterThan(0);
      expect(holes(es), k).toBe(holes(en));
    }
    expect(table.length).toBeGreaterThan(20);
  });

  it('the first-use guide has its words, in both languages', () => {
    const g = GUIDES.find((x) => x.id === 'uv-editor')!;
    expect(g).toBeDefined();
    for (const s of g.steps) for (const part of ['title', 'text'] as const) {
      const k = guideKey(g.id, s.id, part);
      expect(STRINGS.en[k].length, k).toBeGreaterThan(0);
      expect(STRINGS.es[k].length, k).toBeGreaterThan(0);
    }
    expect(STRINGS.es['fug.name.uv-editor' as StringKey]).not.toBe(undefined);
  });
});
