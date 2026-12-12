// Phase Y7: what the CAD detail costs. The estimator (core/tessellation-estimate.ts) predicts the triangles of a
// tessellation quality from the model as read, before the file is read again. It is calibrated here against
// the real library (occt-import-js, in Node) on the STEP and IGES fixtures: read at one quality, predict
// another, read at that one, compare.

import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { TESSELLATION_PRESETS, type TessellationParams } from '../src/core/import-options';
import { getMesh } from '../src/core/meshes';
import type { ModelPayload } from '../src/core/scene';
import {
  BYTES_PER_TRIANGLE,
  BYTES_PER_VERTEX,
  costText,
  estimateCost,
  estimateTriangles,
  formatBytes,
  formatCount,
  formatSeconds,
  stepAngle,
  tessellationBasis,
  type TessellationBasis,
} from '../src/core/tessellation-estimate';
import { costLine } from '../src/ui/panels/import-sheet';
import { setLang, t } from '../src/ui/strings';
import { loadOcct, readCad } from './occt-node';

beforeAll(async () => {
  await loadOcct();
}, 60_000);
afterEach(() => setLang('en'));

/** Triangles and vertices of every part of a payload. */
function counts(p: ModelPayload): { triangles: number; vertices: number } {
  let triangles = 0;
  let vertices = 0;
  for (const n of Object.values(p.nodes)) {
    if (n.kind !== 'PART' || !n.mesh) continue;
    const m = getMesh(n.mesh.id)!;
    triangles += m.indices.length / 3;
    vertices += m.positions.length / 3;
  }
  return { triangles, vertices };
}

const FILES = ['box.step', 'cylinder.step', 'assembly.step', 'quarter.igs', 'quarter-inch.igs'];
const REFERENCES: TessellationParams[] = [TESSELLATION_PRESETS.LOW, TESSELLATION_PRESETS.MEDIUM, TESSELLATION_PRESETS.HIGH];
const TARGETS: TessellationParams[] = [
  ...REFERENCES,
  { chordPercent: 0.5, angleDeg: 30 },
  { chordPercent: 0.002, angleDeg: 3 },
  { chordPercent: 0.05, angleDeg: 5 },
  { chordPercent: 0.01, angleDeg: 20 },
  { chordPercent: 0.1, angleDeg: 8 },
  { chordPercent: 0.02, angleDeg: 10 },
];
/** The calibration tolerance, relative to the real count. Measured worst case: 9 %. */
const TOLERANCE = 0.12;

describe('the estimate against the real tessellation of the fixtures', () => {
  it('predicts the triangles of every other quality within the tolerance', async () => {
    let worst = 0;
    let n = 0;
    for (const file of FILES) {
      for (const ref of REFERENCES) {
        const basis = tessellationBasis(await readCad(file, ref), ref, getMesh)!;
        expect(basis, file).not.toBeNull();
        for (const q of TARGETS) {
          const real = counts(await readCad(file, q)).triangles;
          const est = estimateTriangles(basis, q);
          const err = Math.abs(est - real) / real;
          worst = Math.max(worst, err);
          n++;
          expect(err, `${file} read at ${JSON.stringify(ref)}, predicted ${JSON.stringify(q)}: real ${real}, estimated ${est}`).toBeLessThanOrEqual(TOLERANCE);
        }
      }
    }
    expect(n).toBe(FILES.length * REFERENCES.length * TARGETS.length);
    expect(worst).toBeLessThanOrEqual(TOLERANCE);
  }, 120_000);

  it('is exact at the quality the model was read at', async () => {
    for (const file of FILES) {
      const ref = TESSELLATION_PRESETS.MEDIUM;
      const payload = await readCad(file, ref);
      const basis = tessellationBasis(payload, ref, getMesh)!;
      expect(estimateTriangles(basis, ref), file).toBe(counts(payload).triangles);
    }
  });

  it('predicts the engine memory of the geometry within the tolerance', async () => {
    for (const file of ['cylinder.step', 'assembly.step', 'quarter.igs']) {
      const ref = TESSELLATION_PRESETS.LOW;
      const basis = tessellationBasis(await readCad(file, ref), ref, getMesh)!;
      for (const q of [TESSELLATION_PRESETS.MEDIUM, TESSELLATION_PRESETS.HIGH]) {
        const real = counts(await readCad(file, q));
        const realBytes = real.vertices * BYTES_PER_VERTEX + real.triangles * BYTES_PER_TRIANGLE;
        const est = estimateCost(basis, q);
        expect(Math.abs(est.bytes - realBytes) / realBytes, `${file} ${JSON.stringify(q)}`).toBeLessThanOrEqual(TOLERANCE);
      }
    }
  });

  it('keeps flat parts as they are: a box costs the same at any quality', async () => {
    const basis = tessellationBasis(await readCad('box.step', TESSELLATION_PRESETS.MEDIUM), TESSELLATION_PRESETS.MEDIUM, getMesh)!;
    for (const q of TARGETS) expect(estimateTriangles(basis, q)).toBe(12);
  });
});

describe('monotonicity: a finer setting never gives fewer triangles', () => {
  const chords = [5, 2, 1, 0.5, 0.2, 0.1, 0.05, 0.02, 0.01, 0.005, 0.002, 0.001];
  const angles = [60, 45, 30, 20, 12, 8, 5, 3, 2, 1];

  /** Hand-made bases: a cylinder-like, a sphere-like, a flat polygon and a disc, with radii around the chord's range. */
  const synthetic: TessellationBasis = {
    size: 100,
    reference: TESSELLATION_PRESETS.MEDIUM,
    triangles: 1000,
    vertices: 700,
    faces: [
      { triangles: 400, extent: 20, turning: 2 * Math.PI, doubly: false },
      { triangles: 300, extent: 8, turning: Math.PI, doubly: true },
      { triangles: 2, extent: 50, turning: 0, doubly: false },
      { triangles: 60, extent: 30, turning: 0, doubly: false },
      { triangles: 238, extent: 90, turning: 0.4, doubly: false },
    ],
  };

  it('holds for a synthetic model over the whole range of both fields', () => {
    for (const a of angles) {
      let last = 0;
      for (const c of chords) {
        const n = estimateTriangles(synthetic, { chordPercent: c, angleDeg: a });
        expect(n, `angle ${a}, chord ${c}`).toBeGreaterThanOrEqual(last);
        last = n;
      }
    }
    for (const c of chords) {
      let last = 0;
      for (const a of angles) {
        const n = estimateTriangles(synthetic, { chordPercent: c, angleDeg: a });
        expect(n, `chord ${c}, angle ${a}`).toBeGreaterThanOrEqual(last);
        last = n;
      }
    }
  });

  it('holds for the fixtures, and the presets are in order', async () => {
    for (const file of FILES) {
      const ref = TESSELLATION_PRESETS.MEDIUM;
      const basis = tessellationBasis(await readCad(file, ref), ref, getMesh)!;
      const [low, medium, high] = ['LOW', 'MEDIUM', 'HIGH'].map((k) => estimateTriangles(basis, TESSELLATION_PRESETS[k as 'LOW']));
      expect(low, file).toBeLessThanOrEqual(medium);
      expect(medium, file).toBeLessThanOrEqual(high);
      for (const a of angles) {
        let last = 0;
        for (const c of chords) {
          const n = estimateTriangles(basis, { chordPercent: c, angleDeg: a });
          expect(n, `${file} angle ${a}, chord ${c}`).toBeGreaterThanOrEqual(last);
          last = n;
        }
      }
    }
  });

  it('the angle of a step is the stricter of the two limits, and shrinks with both', () => {
    expect(stepAngle(10, 100, 0.2)).toBeCloseTo(0.2, 9);
    expect(stepAngle(10, 0.001, 1)).toBeLessThan(0.05);
    expect(stepAngle(10, 0.01, 1)).toBeLessThan(stepAngle(10, 0.1, 1));
  });

  it('costs more memory and time for more triangles, in proportion', () => {
    const a = estimateCost(synthetic, TESSELLATION_PRESETS.LOW);
    const b = estimateCost(synthetic, TESSELLATION_PRESETS.HIGH);
    expect(b.triangles).toBeGreaterThan(a.triangles);
    expect(b.bytes).toBeGreaterThan(a.bytes);
    expect(b.seconds).toBeGreaterThan(a.seconds);
    expect(b.seconds / a.seconds).toBeCloseTo(b.triangles / a.triangles, 6);
  });

  it('a model with no triangles has no basis', () => {
    expect(tessellationBasis({ nodes: {}, roots: [], materials: {} }, TESSELLATION_PRESETS.MEDIUM, getMesh)).toBeNull();
  });
});

describe('the words', () => {
  it('formats counts with two or three figures', () => {
    expect(formatCount(0)).toBe('0');
    expect(formatCount(950)).toBe('950');
    expect(formatCount(1200)).toBe('1.2 K');
    expect(formatCount(12_345)).toBe('12 K');
    expect(formatCount(999_999)).toBe('1000 K');
    expect(formatCount(1_200_000)).toBe('1.2 M');
    expect(formatCount(85_000_000)).toBe('85 M');
  });

  it('formats memory in KB, MB and GB', () => {
    expect(formatBytes(10)).toBe('1 KB');
    expect(formatBytes(300 * 1024)).toBe('300 KB');
    expect(formatBytes(90 * 1024 * 1024)).toBe('90 MB');
    expect(formatBytes(1.5 * 1024 * 1024)).toBe('1.5 MB');
    expect(formatBytes(3.2 * 1024 ** 3)).toBe('3.2 GB');
  });

  it('formats time coarsely', () => {
    expect(formatSeconds(0.2)).toBe('< 1 s');
    expect(formatSeconds(3.4)).toBe('3 s');
    expect(formatSeconds(125)).toBe('2 min');
  });

  it('builds the line the sheet shows, in both languages, from the estimate', () => {
    const basis: TessellationBasis = { size: 100, reference: TESSELLATION_PRESETS.MEDIUM, triangles: 1_200_000, vertices: 1_200_000, faces: [{ triangles: 1_200_000, extent: 20, turning: 2 * Math.PI, doubly: false }] };
    const text = costText(estimateCost(basis, TESSELLATION_PRESETS.MEDIUM));
    expect(text).toEqual({ triangles: '1.2 M', memory: '41 MB', time: '14 s' });
    expect(costLine(basis, TESSELLATION_PRESETS.MEDIUM)).toBe('≈ 1.2 M triangles · ≈ 41 MB · about 14 s');
    setLang('es');
    expect(costLine(basis, TESSELLATION_PRESETS.MEDIUM)).toBe('≈ 1.2 M triángulos · ≈ 41 MB · unos 14 s');
  });

  it('says it is estimated once the file is read when there is nothing to estimate from', () => {
    expect(costLine(null, TESSELLATION_PRESETS.MEDIUM)).toBe(t('import.cost.soon'));
  });

  it('every new string exists in English and Spanish, and they differ', () => {
    for (const key of ['import.cost', 'import.cost.title', 'import.cost.soon'] as const) {
      setLang('en');
      const en = t(key);
      setLang('es');
      const es = t(key);
      expect(en, key).not.toBe('');
      expect(es, key).not.toBe('');
      expect(es, key).not.toBe(en);
    }
  });
});
