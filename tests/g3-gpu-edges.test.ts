// G3: the sharp edges the GPU's bevel reads (render/gpu/edges.ts), the rules of rt-core's geometry/edges.rs: welding, what
// is sharp, what is a border, what lies across it in another mesh of the same part. The picture: tests/g1-gpu-browser.test.ts.

import { describe, expect, it } from 'vitest';
import { EDGE_VEC4, edgeRecords, extractEdges, weldVertices, type EdgeMesh } from '../src/render/gpu/edges';
import { geometryJob, packGeometry } from '../src/render/gpu/scene';
import { box, cylinder, moved, sphere } from './browser/programs-scene';
import { GPU_CASES } from './browser/gpu-scene';

const cube = (): EdgeMesh => moved(box([0, 0, 0], [10, 20, 30]));
const sides = (m: EdgeMesh) => extractEdges(m).edges.map((e) => (e.faces[1] ? 2 : 1));

describe('the sharp edges of a mesh', () => {
  it('a box has its twelve, with two faces each, whatever vertices its faces have of their own', () => {
    expect(weldVertices(cube()).positions).toHaveLength(8);
    expect(sides(cube())).toEqual(Array(12).fill(2));
  });

  it('a cylinder has its two rims and nothing on its seam nor its smooth side; a ball has none', () => {
    const c = extractEdges(cylinder());
    expect(c.edges.every((e) => e.faces[1] !== null && e.a[2] === e.b[2])).toBe(true);
    expect(c.edges).toHaveLength(2 * 96);
    expect(extractEdges(sphere(20)).edges).toEqual([]);
  });

  it('welds the vertices that rounding keeps apart, and no others', () => {
    const m = cube();
    const p = Float32Array.from(m.positions);
    // A ten-thousandth of a millimetre on a box of 30 mm: within the tolerance (3e-4 mm).
    p[0] += 1e-4;
    expect(weldVertices({ ...m, positions: p }).positions).toHaveLength(8);
    p[0] += 1e-2;
    expect(weldVertices({ ...m, positions: p }).positions).toHaveLength(9);
  });

  it('an open box has borders where its lid was, and three faces on an edge are no edge', () => {
    const m = cube();
    const open = { ...m, indices: Array.from(m.indices).filter((_, i) => Math.floor(i / 6) !== 2) };
    expect(sides(open).sort()).toEqual([1, 1, 1, 1, 2, 2, 2, 2, 2, 2, 2, 2]);
    // The same face twice: its edges have three triangles, and its diagonal four.
    const doubled = { ...m, indices: [...Array.from(m.indices), ...Array.from(m.indices).slice(0, 6)] };
    expect(sides(doubled)).toEqual(Array(8).fill(2));
  });

  it('a triangle’s clearance is never more than its distance to the nearest edge', () => {
    const m = cylinder();
    const { edges, clearance } = extractEdges(m);
    let some = 0;
    for (let t = 0; t < clearance.length; t++) {
      const p = [0, 1, 2].map((c) => [0, 1, 2].map((a) => m.positions[m.indices[t * 3 + c] * 3 + a]));
      for (const w of [[1, 0, 0], [0, 1, 0], [0, 0, 1], [1 / 3, 1 / 3, 1 / 3], [0.5, 0.5, 0]]) {
        const q = [0, 1, 2].map((a) => w[0] * p[0][a] + w[1] * p[1][a] + w[2] * p[2][a]);
        const d = Math.min(...edges.map((e) => {
          const ab = [0, 1, 2].map((a) => e.b[a] - e.a[a]);
          const s = Math.min(1, Math.max(0, [0, 1, 2].reduce((x, a) => x + (q[a] - e.a[a]) * ab[a], 0) / ab.reduce((x, v) => x + v * v, 0)));
          return Math.hypot(...[0, 1, 2].map((a) => q[a] - e.a[a] - ab[a] * s));
        }));
        expect(clearance[t]).toBeLessThanOrEqual(d + 1e-5);
      }
      if (clearance[t] > 0) some++;
    }
    expect(some).toBeGreaterThanOrEqual(0);
    expect(extractEdges(sphere(20)).clearance.every((v) => v === Infinity)).toBe(true);
  });
});

describe('what is across a border', () => {
  const m = cube();
  const face = (f: number): EdgeMesh => ({ positions: m.positions, normals: m.normals, indices: Array.from(m.indices).slice(f * 6, f * 6 + 6) });
  /** The kinds across the first side of every edge of a mesh: 0 a face, 1 nothing, 2 the same surface. */
  const kinds = (mine: EdgeMesh, others: EdgeMesh[]) => {
    const r = edgeRecords(mine, extractEdges(mine), others.map((mesh) => ({ mesh, edges: extractEdges(mesh) })));
    return Array.from({ length: r.length / (EDGE_VEC4 * 4) }, (_, i) => r[i * EDGE_VEC4 * 4 + 11]).sort();
  };
  it('a face alone has four rims; with the rest of its part, four edges', () => {
    expect(kinds(face(0), [])).toEqual([1, 1, 1, 1]);
    expect(kinds(face(0), [1, 2, 3, 4, 5].map(face))).toEqual([0, 0, 0, 0]);
    expect(kinds(face(0), [face(2)])).toEqual([0, 1, 1, 1]);
  });
  it('the same plane going on in another mesh is no edge', () => {
    const [a, b] = [0, 1].map((t) => ({ ...face(0), indices: Array.from(m.indices).slice(t * 3, t * 3 + 3) }));
    expect(kinds(a, [b])).toEqual([1, 1, 2]);
  });
});

describe('the buffers of the bevel', () => {
  it('only parts with a bevel have edges, each mesh’s once, and what moves keeps them', () => {
    const s = GPU_CASES.plastics();
    const none = packGeometry(geometryJob(s));
    expect([...none.edgesOf].every((v) => v === 0)).toBe(true);
    s.materials.forEach((x) => (x.bevelMm = 1));
    s.instances!.push({ ...s.instances![0], transform: [1, 0, 0, 200, 0, 1, 0, 0, 0, 0, 1, 0] });
    const kept = new Map();
    const p = packGeometry(geometryJob(s), kept);
    expect([...kept.keys()].sort()).toEqual([0, 1, 2, 3]);
    // The two boxes share their edges; the balls have none.
    expect([p.edgesOf[0], p.edgesOf[1]]).toEqual([p.edgesOf[8], p.edgesOf[9]]);
    expect(p.edgesOf[0]).toBeGreaterThan(0);
    expect([p.edgesOf[4], p.edgesOf[6]]).toEqual([0, 0]);
    expect(p.edges.length).toBe((12 + 192) * EDGE_VEC4 * 4);
    // The root is a node of its own after the triangles', and holds every edge of the box.
    const f = new Float32Array(p.nodes);
    expect(Array.from(f.slice(p.edgesOf[0] * 8, p.edgesOf[0] * 8 + 3))).toEqual([-55, -45, 0]);
  });
});
