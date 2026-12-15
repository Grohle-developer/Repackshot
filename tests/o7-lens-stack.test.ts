// Phase O7: the lens generator. The geometry of a lens made from a prescription (the sag of each surface against the
// analytic one, the centre thickness, watertight and consistently wound elements, no element inside another, the
// cemented surface shared, the scale, determinism), the barrel (ink, iris, baffles, tube), and the scene side (one
// undo step, names, the project saved and opened again).

import { describe, expect, it } from 'vitest';
import { lensPrescription } from '../src/data/lenses';
import {
  LENS_STACK_NAMES_EN,
  OVERLAP_REL,
  addLensStack,
  bladeOutline,
  buildLensStack,
  buildableLenses,
  elementMesh,
  elementName,
  isBuildable,
  normalizeLensStack,
  planLens,
  sagOf,
  type LensPlan,
  type PlannedElement,
} from '../src/core/lens-stack';
import { getMesh } from '../src/core/meshes';
import { boundsOf, partsUnder } from '../src/core/scene';
import { createInitialState, createStore } from '../src/core/store';
import { ownPriority } from '../src/core/liquid';
import { loadProject, serializeProject } from '../src/io/project';
import { exampleState } from './helpers';

const DG = 'double_gauss_normal';
const sameBytes = (a: ArrayLike<number>, b: ArrayLike<number>): boolean => {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (!Object.is(a[i], b[i])) return false;
  return true;
};
const analyticSag = (r: number, h: number) => r - Math.sign(r) * Math.sqrt(r * r - h * h);

/** The vertices of a face (a run of triangles), as index set. */
function faceVertices(data: { indices: Uint32Array }, range: { start: number; count: number }): Set<number> {
  const out = new Set<number>();
  for (let t = range.start; t < range.start + range.count; t++) for (let k = 0; k < 3; k++) out.add(data.indices[t * 3 + k]);
  return out;
}

/** Every edge of the mesh has two triangles, where vertices at one position are one vertex. */
function openEdges(data: { positions: Float32Array; indices: Uint32Array }): { edges: number; open: number; overshared: number } {
  const key = new Map<string, number>();
  const ids: number[] = [];
  for (let i = 0; i < data.positions.length / 3; i++) {
    const k = `${data.positions[i * 3]},${data.positions[i * 3 + 1]},${data.positions[i * 3 + 2]}`;
    if (!key.has(k)) key.set(k, key.size);
    ids.push(key.get(k)!);
  }
  const count = new Map<string, number>();
  for (let t = 0; t < data.indices.length; t += 3) {
    const v = [ids[data.indices[t]], ids[data.indices[t + 1]], ids[data.indices[t + 2]]];
    for (let k = 0; k < 3; k++) {
      const a = v[k];
      const b = v[(k + 1) % 3];
      const e = a < b ? `${a}_${b}` : `${b}_${a}`;
      count.set(e, (count.get(e) ?? 0) + 1);
    }
  }
  let open = 0;
  let overshared = 0;
  for (const c of count.values()) {
    if (c === 1) open++;
    if (c > 2) overshared++;
  }
  return { edges: count.size, open, overshared };
}

/** Signed volume of a closed mesh (positive when the triangles wind counter-clockwise seen from outside). */
function volumeOf(data: { positions: Float32Array; indices: Uint32Array }): number {
  const p = data.positions;
  let v = 0;
  for (let t = 0; t < data.indices.length; t += 3) {
    const [a, b, c] = [data.indices[t] * 3, data.indices[t + 1] * 3, data.indices[t + 2] * 3];
    v += (p[a] * (p[b + 1] * p[c + 2] - p[b + 2] * p[c + 1]) - p[a + 1] * (p[b] * p[c + 2] - p[b + 2] * p[c]) + p[a + 2] * (p[b] * p[c + 1] - p[b + 1] * p[c])) / 6;
  }
  return v;
}

describe('the prescriptions the generator offers', () => {
  it('draws the lenses made of spheres and planes, not the mirror lens or the cylindrical adapter', () => {
    const keys = buildableLenses().map((l) => l.key);
    expect(keys).toContain('double_gauss_normal');
    expect(keys).toContain('inverted_telephoto_wide');
    expect(keys).not.toContain('catadioptric_mirror');
    expect(keys).not.toContain('anamorphic_adapter_2x');
    expect(isBuildable(lensPrescription('catadioptric_mirror'))).toBe(false);
  });

  it('normalises options: unknown lens, ranges, whole counts', () => {
    expect(normalizeLensStack({ prescription: 'nope' }).prescription).toBe('double_gauss_normal');
    expect(normalizeLensStack({ prescription: 'catadioptric_mirror' }).prescription).toBe('double_gauss_normal');
    const o = normalizeLensStack({ blades: 99, fNumber: 0, segments: 3, sizeMm: -4 });
    expect(o).toMatchObject({ blades: 12, fNumber: 0.7, segments: 256, sizeMm: 5 });
  });
});

describe('the surfaces match the prescription', () => {
  for (const key of ['double_gauss_normal', 'inverted_telephoto_wide', 'achromat_doublet', 'meniscus_single']) {
    it(`${key}: sag at the edge, sag along the surface, centre thickness`, () => {
      const plan = planLens({ prescription: key, sizeMm: 80 });
      const p = lensPrescription(key)!;
      for (const e of plan.elements) {
        const mesh = elementMesh(e, 256);
        const front = faceVertices(mesh.data, mesh.faceRanges[0]);
        const back = faceVertices(mesh.data, mesh.faceRanges[2]);
        const pos = mesh.data.positions;
        // The prescription's own numbers, scaled.
        const rF = p.surfaces[e.surface].r === null ? null : p.surfaces[e.surface].r! * plan.scale;
        const rB = p.surfaces[e.surface + 1].r === null ? null : p.surfaces[e.surface + 1].r! * plan.scale;
        let maxErr = 0;
        for (const i of front) {
          const h = Math.hypot(pos[i * 3], pos[i * 3 + 1]);
          const want = e.zFront + (rF === null ? 0 : analyticSag(rF, h));
          maxErr = Math.max(maxErr, Math.abs(pos[i * 3 + 2] - want));
        }
        for (const i of back) {
          const h = Math.hypot(pos[i * 3], pos[i * 3 + 1]);
          const want = e.zBack + e.backShift + (rB === null ? 0 : analyticSag(rB, h));
          maxErr = Math.max(maxErr, Math.abs(pos[i * 3 + 2] - want));
        }
        // float32 positions of a few tens of millimetres.
        expect(maxErr, `L${e.number}`).toBeLessThan(2e-5 * Math.max(1, e.zBack));
        // The rim: the edge's two rings sit at the analytic sag of the edge.
        if (rF !== null) expect(zAtRim(mesh.data, front, e.rim)).toBeCloseTo(e.zFront + analyticSag(rF, e.rim), 3);
        // Centre thickness: the poles of the two surfaces are the prescription's d (the cemented overlap aside).
        const poleF = Math.min(...[...front].filter((i) => Math.hypot(pos[i * 3], pos[i * 3 + 1]) < 1e-9).map((i) => pos[i * 3 + 2]));
        const poleB = Math.max(...[...back].filter((i) => Math.hypot(pos[i * 3], pos[i * 3 + 1]) < 1e-9).map((i) => pos[i * 3 + 2]));
        expect(poleB - poleF, `L${e.number} thickness`).toBeCloseTo(p.surfaces[e.surface].d! * plan.scale + e.backShift, 3);
      }
    });
  }

  it('the sag function is the textbook one, R - sqrt(R² - h²), for both signs', () => {
    for (const r of [58.95, -28.99, 874.13, -4314.6]) for (const h of [0, 3, 12.5, 20]) expect(sagOf(r, h)).toBeCloseTo(analyticSag(r, h), 9);
    expect(sagOf(null, 7)).toBe(0);
  });
});

function zAtRim(data: { positions: Float32Array }, verts: Set<number>, rim: number): number {
  let best = 0;
  let bestH = -1;
  for (const i of verts) {
    const h = Math.hypot(data.positions[i * 3], data.positions[i * 3 + 1]);
    if (h > bestH) {
      bestH = h;
      best = data.positions[i * 3 + 2];
    }
  }
  expect(bestH).toBeCloseTo(rim, 3);
  return best;
}

describe('the elements are solids', () => {
  const plan = planLens({ prescription: DG, sizeMm: 50 });
  for (const e of plan.elements) {
    it(`L${e.number} is watertight, wound outwards and has outward normals`, () => {
      const m = elementMesh(e, 256);
      const edges = openEdges(m.data);
      expect(edges.open).toBe(0);
      expect(edges.overshared).toBe(0);
      expect(volumeOf(m.data)).toBeGreaterThan(0);
      // Smooth normals agree with the winding: each vertex normal is on the outer side of its triangle.
      const { positions: p, normals: n, indices: ix } = m.data;
      let bad = 0;
      for (let t = 0; t < ix.length; t += 3) {
        const [a, b, c] = [ix[t] * 3, ix[t + 1] * 3, ix[t + 2] * 3];
        const u = [p[b] - p[a], p[b + 1] - p[a + 1], p[b + 2] - p[a + 2]];
        const w = [p[c] - p[a], p[c + 1] - p[a + 1], p[c + 2] - p[a + 2]];
        const g = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]];
        const dot = g[0] * (n[a] + n[b] + n[c]) + g[1] * (n[a + 1] + n[b + 1] + n[c + 1]) + g[2] * (n[a + 2] + n[b + 2] + n[c + 2]);
        if (dot <= 0) bad++;
      }
      expect(bad).toBe(0);
    });
  }

  it('uses at least 256 segments around and unit normals', () => {
    const m = elementMesh(plan.elements[0], normalizeLensStack({}).segments);
    expect(normalizeLensStack({ segments: 10 }).segments).toBeGreaterThanOrEqual(256);
    for (let i = 0; i < m.data.normals.length; i += 3) expect(Math.hypot(m.data.normals[i], m.data.normals[i + 1], m.data.normals[i + 2])).toBeCloseTo(1, 5);
  });

  it('every prescription gives elements that keep their edge and do not touch each other', () => {
    for (const l of buildableLenses()) {
      const p = planLens({ prescription: l.key, sizeMm: 50 });
      for (const e of p.elements) {
        expect(e.rim, `${l.key} L${e.number}`).toBeGreaterThan(0);
        expect(e.zBack + e.backShift + sagOf(e.rBack, e.rim) - (e.zFront + sagOf(e.rFront, e.rim)), `${l.key} L${e.number} edge`).toBeGreaterThan(0);
      }
      assertNoOverlap(p);
    }
  });
});

/** No point of the solid of one element is inside another element's solid, but the cemented overlap of the same group. */
function assertNoOverlap(plan: LensPlan): void {
  const zf = (e: PlannedElement, h: number) => e.zFront + sagOf(e.rFront, h);
  const zb = (e: PlannedElement, h: number) => e.zBack + e.backShift + sagOf(e.rBack, h);
  for (let i = 0; i < plan.elements.length; i++) {
    for (let j = i + 1; j < plan.elements.length; j++) {
      const a = plan.elements[i];
      const b = plan.elements[j];
      const reach = Math.min(a.rim, b.rim);
      for (let k = 0; k <= 200; k++) {
        const h = (reach * k) / 200;
        const overlap = Math.min(zb(a, h), zb(b, h)) - Math.max(zf(a, h), zf(b, h));
        if (a.group > 0 && a.group === b.group && j === i + 1) {
          // Cemented neighbours overlap by exactly the sliver, nowhere else.
          expect(overlap, `${plan.options.prescription} L${a.number}/L${b.number} at ${h}`).toBeCloseTo(a.backShift, 6);
        } else {
          expect(overlap, `${plan.options.prescription} L${a.number}/L${b.number} at ${h}`).toBeLessThanOrEqual(1e-9);
        }
      }
    }
  }
}

describe('cemented doublets', () => {
  const plan = planLens({ prescription: DG, sizeMm: 50 });
  const doublets = plan.elements.filter((e) => e.group > 0);

  it('the double Gauss has two doublets, front and rear, with rising priorities', () => {
    expect(doublets.map((e) => [e.group, e.role, e.priority])).toEqual([[1, 'front', 1], [1, 'rear', 2], [2, 'front', 1], [2, 'rear', 2]]);
    expect(plan.elements.filter((e) => e.group === 0).map((e) => e.number)).toEqual([1, 6]);
  });

  it('the shared surface is shared: the front of the second is the back of the first, less the sliver', () => {
    for (const g of [1, 2]) {
      const [a, b] = plan.elements.filter((e) => e.group === g);
      expect(b.rFront).toBe(a.rBack);
      expect(b.zFront).toBe(a.zBack);
      expect(a.backShift).toBeCloseTo(OVERLAP_REL * a.rim, 12);
      expect(b.backShift).toBe(0);
      const ma = elementMesh(a, 256);
      const mb = elementMesh(b, 256);
      // The same sphere in the two meshes: rear surface of A at the radius h vs front of B at h.
      const zOn = (m: ReturnType<typeof elementMesh>, face: number, h: number) => {
        const verts = faceVertices(m.data, m.faceRanges[face]);
        let z: number | null = null;
        for (const i of verts) {
          const x = m.data.positions[i * 3];
          const y = m.data.positions[i * 3 + 1];
          if (Math.abs(y) < 1e-9 && x > 0 && Math.abs(x - h) < 1e-3) z = m.data.positions[i * 3 + 2];
        }
        return z;
      };
      // Pick a ring that both meshes have: the rim.
      const za = zOn(ma, 2, a.rim);
      const zb = zOn(mb, 0, b.rim);
      expect(za).not.toBeNull();
      expect(zb).not.toBeNull();
      expect(za! - zb!).toBeCloseTo(a.backShift, 4);
    }
  });

  it('the payload carries the priorities on the glass of the doublets only, and the index of each glass', () => {
    const b = buildLensStack({ prescription: DG, sizeMm: 50 });
    const byName = (n: string) => Object.values(b.payload.nodes).find((x) => x.name === n)!;
    const mat = (n: string) => b.payload.materials[byName(n).material!];
    expect(ownPriority(mat('L2 (doublet front)'))).toBe(1);
    expect(ownPriority(mat('L3 (doublet rear)'))).toBe(2);
    expect(ownPriority(mat('L1 (front element)'))).toBe(0);
    expect(mat('L3 (doublet rear)').params.ior).toBe(1.699);
    expect(mat('L2 (doublet front)').params.ior).toBe(1.67);
  });

  it('a lens without a cemented pair uses no priority at all (the plain path)', () => {
    const b = buildLensStack({ prescription: 'triplet' });
    for (const m of Object.values(b.payload.materials)) expect(ownPriority(m)).toBe(0);
  });
});

describe('scaling', () => {
  it('by focal length every length is the prescription times f / reference', () => {
    const p = lensPrescription(DG)!;
    const a = planLens({ prescription: DG, scaleBy: 'FOCAL', sizeMm: 50 });
    const b = planLens({ prescription: DG, scaleBy: 'FOCAL', sizeMm: 100 });
    expect(a.scale).toBeCloseTo(0.5, 12);
    expect(b.scale).toBeCloseTo(1, 12);
    let z = 0;
    p.surfaces.forEach((s, i) => {
      const e = b.elements.find((x) => x.surface === i);
      if (e) expect(e.zFront).toBeCloseTo(z, 9);
      z += s.d ?? 0;
    });
    b.elements.forEach((e, i) => {
      expect(e.rim).toBeCloseTo(a.elements[i].rim * 2, 9);
      expect(e.thickness).toBeCloseTo(a.elements[i].thickness * 2, 9);
      expect(e.zFront).toBeCloseTo(a.elements[i].zFront * 2, 9);
    });
    // The first element's radius is the prescription's own front semi-aperture.
    expect(b.elements[0].rim).toBeCloseTo(p.surfaces[0].semiAperture!, 9);
  });

  it('by the front diameter the first element is that wide', () => {
    for (const key of [DG, 'inverted_telephoto_wide', 'meniscus_single']) {
      const plan = planLens({ prescription: key, scaleBy: 'FRONT', sizeMm: 40 });
      expect(plan.elements[0].rim * 2).toBeCloseTo(40, 6);
    }
  });

  it('the meshes are in millimetres: the bounds of the stack follow the scale', () => {
    const small = buildLensStack({ prescription: DG, sizeMm: 50, tube: false, baffles: false, iris: false });
    const big = buildLensStack({ prescription: DG, sizeMm: 100, tube: false, baffles: false, iris: false });
    const extent = (b: ReturnType<typeof buildLensStack>) => {
      let lo = Infinity;
      let hi = -Infinity;
      for (const id of b.ids.elements) {
        const r = b.payload.nodes[id].mesh!.bounds;
        lo = Math.min(lo, r.min[2]);
        hi = Math.max(hi, r.max[2]);
      }
      return hi - lo;
    };
    expect(extent(big) / extent(small)).toBeCloseTo(2, 4);
  });
});

describe('determinism', () => {
  it('the same options give the same plan, the same bytes and the same payload', () => {
    const a = buildLensStack({ prescription: DG, sizeMm: 50 });
    const b = buildLensStack({ prescription: DG, sizeMm: 50 });
    expect(JSON.stringify(a.payload)).toBe(JSON.stringify(b.payload));
    for (const n of Object.values(a.payload.nodes)) {
      if (!n.mesh) continue;
      const x = getMesh(n.mesh.id)!;
      const y = getMesh(b.payload.nodes[n.id].mesh!.id)!;
      expect(n.mesh.id).toBe(b.payload.nodes[n.id].mesh!.id);
      expect(sameBytes(x.positions, y.positions)).toBe(true);
      expect(sameBytes(x.indices, y.indices)).toBe(true);
    }
  });

  it('a different lens or size is a different mesh id', () => {
    const a = buildLensStack({ prescription: DG, sizeMm: 50 }).payload.nodes.e1.mesh!.id;
    const b = buildLensStack({ prescription: DG, sizeMm: 51 }).payload.nodes.e1.mesh!.id;
    expect(a).not.toBe(b);
  });
});

describe('the barrel', () => {
  it('inks the edge: the edge band has its own black material, the surfaces keep the glass', () => {
    const b = buildLensStack({ prescription: DG, sizeMm: 50 });
    const e1 = b.payload.nodes.e1;
    expect(e1.faceMaterials).toHaveLength(1);
    const range = e1.faceRanges![1];
    expect(e1.faceMaterials![0]).toMatchObject({ start: range.start, count: range.count, material: 'ink' });
    expect(b.payload.materials.ink.preset).toBe('FLOCK_BLACK');
    expect(b.payload.materials[e1.material!].family).toBe('GLASS');
    const bare = buildLensStack({ prescription: DG, sizeMm: 50, inkedEdges: false });
    expect(bare.payload.nodes.e1.faceMaterials).toBeUndefined();
  });

  it('a coated doublet is still one material per element: only the edge is a face of its own (the faces of a part are other instances to the engine, and a nested solid must be one)', () => {
    const b = buildLensStack({ prescription: DG, coated: true });
    for (const id of b.ids.elements) {
      const faces = b.payload.nodes[id].faceMaterials!;
      expect(faces).toHaveLength(1);
      expect(faces[0].material).toBe('ink');
    }
    expect(b.payload.materials.glass2.params.coating).toBe('MULTICOAT');
    expect(b.payload.materials.glass2.params.priority).toBe(1);
    expect(b.payload.materials.glass3.params.priority).toBe(2);
  });

  it('coated elements use the multicoat, plain ones the lens glass', () => {
    expect(buildLensStack({ prescription: DG, coated: true }).payload.materials.glass1.preset).toBe('GLASS_COATED_MULTI');
    expect(buildLensStack({ prescription: DG, coated: false }).payload.materials.glass1.preset).toBe('LENS_ELEMENT');
  });

  it('has an iris of the asked blades at the stop, black and matte, that closes with the f-number', () => {
    const wide = planLens({ prescription: DG, fNumber: 2.8 });
    const narrow = planLens({ prescription: DG, fNumber: 11, blades: 7 });
    expect(narrow.iris!.blades).toBe(7);
    expect(narrow.iris!.openRadius).toBeLessThan(wide.iris!.openRadius);
    // The opening's radius is the stop's, scaled by the f-numbers' ratio.
    expect(narrow.iris!.openRadius / wide.iris!.openRadius).toBeCloseTo(Math.max(2.8, 2.03) / 11, 6);
    // Never wider than the prescription's own f-number.
    expect(planLens({ prescription: DG, fNumber: 1 }).iris!.fNumber).toBe(2.03);
    const b = buildLensStack({ prescription: DG, fNumber: 11, blades: 7 });
    expect(b.ids.blades).toHaveLength(7);
    expect(b.payload.materials.blade.preset).toBe('FLOCK_BLACK');
    // The blades tile the ring: each one's inner edge is tangent to the opening.
    const o = bladeOutline(narrow.iris!, 0);
    const mid = [(o[0][0] + o[3][0]) / 2, (o[0][1] + o[3][1]) / 2];
    expect(Math.hypot(mid[0], mid[1])).toBeCloseTo(narrow.iris!.openRadius, 9);
    expect(mid[1]).toBeCloseTo(0, 9);
  });

  it('the iris sits in the air gap of the stop, touching no element', () => {
    for (const l of buildableLenses()) {
      const p = planLens({ prescription: l.key, sizeMm: 50 });
      if (!p.iris) continue;
      for (const e of p.elements) {
        const top = Math.min(p.iris.outerRadius, e.rim);
        for (let k = 0; k <= 50; k++) {
          const h = p.iris.openRadius + ((top - p.iris.openRadius) * k) / 50;
          if (top < p.iris.openRadius) break;
          const zf = e.zFront + sagOf(e.rFront, h);
          const zb = e.zBack + e.backShift + sagOf(e.rBack, h);
          expect(p.iris.zHigh < zf || p.iris.zLow > zb, `${l.key} iris vs L${e.number} at ${h}`).toBe(true);
        }
      }
    }
  });

  it('baffles and the tube clear the elements; each part can be turned off', () => {
    const p = planLens({ prescription: DG, sizeMm: 50 });
    expect(p.tube!.rInner).toBeGreaterThan(p.maxRim);
    expect(p.tube!.zFront).toBeLessThan(Math.min(...p.elements.map((e) => e.zFront)));
    expect(p.baffles.length).toBeGreaterThan(0);
    for (const baf of p.baffles) expect(baf.rIn).toBeLessThan(p.tube!.rInner);
    const bare = buildLensStack({ prescription: DG, iris: false, baffles: false, tube: false });
    expect(Object.keys(bare.payload.nodes).sort()).toEqual(['e1', 'e2', 'e3', 'e4', 'e5', 'e6', 'elements', 'lens']);
    const noTube = buildLensStack({ prescription: DG, tube: false });
    expect(noTube.ids.tube).toBeNull();
    expect(noTube.ids.baffles.length).toBeGreaterThan(0);
    expect(buildLensStack({ prescription: DG }).payload.materials.anodised.preset).toBe('ALU_ANOD_BLACK');
  });

  it('the barrel parts are closed solids too', () => {
    const b = buildLensStack({ prescription: DG, sizeMm: 50 });
    for (const id of [b.ids.tube!, ...b.ids.baffles, ...b.ids.blades]) {
      const m = getMesh(b.payload.nodes[id].mesh!.id)!;
      expect(openEdges(m).open, id).toBe(0);
      expect(volumeOf(m), id).toBeGreaterThan(0);
    }
  });
});

describe('in the scene', () => {
  it('Add ▸ Lens is one undo step: the group, the elements named, lying on the floor', () => {
    const store = createStore(createInitialState());
    const build = buildLensStack({ prescription: DG, sizeMm: 50 });
    const root = addLensStack(store, build, 'Add lens');
    const s = store.get();
    expect(s.scene.nodes[root].kind).toBe('GROUP');
    expect(s.scene.nodes[root].name).toBe('Double-Gauss normal 50 mm');
    const parts = partsUnder(s, [root]).map((id) => s.scene.nodes[id].name);
    expect(parts).toEqual(expect.arrayContaining(['L1 (front element)', 'L2 (doublet front)', 'L3 (doublet rear)', 'L4 (doublet front)', 'L5 (doublet rear)', 'L6 (rear element)', 'Tube', 'Baffle 1', 'Blade 1', 'Blade 9']));
    // On the floor: the lowest point is z = 0, and the axis lies along Y (the front towards -Y).
    const b = boundsOf(s, [root])!;
    expect(b.min[2]).toBeCloseTo(0, 3);
    const ys = [s.scene.nodes[root].children.length];
    expect(ys[0]).toBe(3);
    expect(b.max[1] - b.min[1]).toBeGreaterThan(b.max[0] - b.min[0]);
    expect(s.selection.ids).toEqual([root]);
    store.undo();
    expect(Object.keys(store.get().scene.nodes)).toEqual([]);
    expect(Object.keys(store.get().materials).filter((m) => store.get().materials[m].preset === 'FLOCK_BLACK')).toEqual([]);
    store.redo();
    expect(partsUnder(store.get(), [root]).length).toBe(parts.length);
  });

  it('adds beside what is there and names the cemented elements by their role', () => {
    const store = createStore(exampleState());
    const before = Object.keys(store.get().scene.nodes).length;
    const build = buildLensStack({ prescription: 'achromat_doublet' });
    addLensStack(store, build, 'Add lens');
    expect(Object.keys(store.get().scene.nodes).length).toBeGreaterThan(before);
    const names = Object.values(store.get().scene.nodes).map((n) => n.name);
    expect(names).toContain('L1 (doublet front)');
    expect(names).toContain('L2 (doublet rear)');
  });

  it('names a lens of one element and the middle of a triple', () => {
    const one = planLens({ prescription: 'meniscus_single' });
    expect(elementName(one, one.elements[0])).toBe('L1');
    const triple = planLens({ prescription: 'fast_asymmetric' });
    expect(triple.elements.map((e) => elementName(triple, e))).toContain('L3 (cemented middle)');
    const es = { ...LENS_STACK_NAMES_EN, roleFront: ' (elemento frontal)' };
    expect(elementName(one, { ...one.elements[0] }, es)).toBe('L1');
  });

  it('is saved with the project and opens again with the same parts and bytes', async () => {
    const store = createStore(createInitialState());
    const build = buildLensStack({ prescription: DG, sizeMm: 50, segments: 256 });
    addLensStack(store, build, 'Add lens');
    const text = await serializeProject(store.get()).text();
    const loaded = loadProject(text);
    const names = (st: ReturnType<typeof store.get>) => Object.values(st.scene.nodes).map((n) => `${n.name}|${n.mesh?.triangles ?? ''}`).sort();
    expect(names(loaded.state)).toEqual(names(store.get()));
    const e3 = Object.values(loaded.state.scene.nodes).find((n) => n.name === 'L3 (doublet rear)')!;
    expect(e3.faceMaterials).toHaveLength(1);
    expect(ownPriority(loaded.state.materials[e3.material!])).toBe(2);
    const back = getMesh(e3.mesh!.id)!;
    const orig = getMesh(Object.values(store.get().scene.nodes).find((n) => n.name === 'L3 (doublet rear)')!.mesh!.id)!;
    expect(sameBytes(back.positions, orig.positions)).toBe(true);
    expect(await serializeProject(loaded.state).text()).toBe(text);
  });
});
