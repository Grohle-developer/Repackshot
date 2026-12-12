// What the CAD detail costs (phase Y7): the triangles, memory and time of a tessellation quality, before it is
// applied. Pure: no DOM, no worker, no three.
//
// occt-import-js does not say anything about a face before it meshes it (no surface type, no area), so the
// estimate starts from what IS known without asking the library again: the tessellation the model was read at
// (its quality, and for every CAD face its triangles, its size and how far its normals turn). From that:
//
//   - A flat face with few triangles (a rectangle, a polygon) does not change with the quality.
//   - A curved face is cut into steps of an angle `delta`, the stricter of the angular limit and the chord limit:
//     a step of angle d on a radius r sags r (1 - cos(d / 2)), so a chord c allows d = 2 acos(1 - c / r). Its
//     radius is estimated from its size and its turning. The triangles go with the number of steps, `turning /
//     delta`, to the power 1 (a cylinder, a cone, a fillet) or 2 (a sphere, a torus: normals that do not lie in a
//     plane).
//   - A flat face with many triangles (the disc at the end of a cylinder) is a polygon with a round edge: it
//     goes with the steps of that edge, like a curved face (radius: half its size, turning: a full circle).
//
//   triangles(q) = sum over the faces of  reference triangles x (steps(q) / steps(reference)) ^ power
//
// Memory is the geometry the engine keeps (src/io/rsb.ts, a MESH section: 6 floats per vertex, 3 indices per
// triangle); the viewport's own copy is not counted. Time is the read and conversion of the fixtures
// (tests/fixtures/*.step, *.igs) per triangle, measured on one computer: relative, not a promise. The vertex
// count follows the triangle count at the ratio the reference tessellation has. The library's chord is a
// fraction of the model's bounding box diagonal (found by calibration: the mean of the sides was 29 % off).
//
// The numbers are estimates; the interface says "about". They are calibrated against real tessellations of the
// fixtures in tests/y7-tessellation-estimate.test.ts.

import type { TessellationParams } from './import-options';
import type { MeshData } from './meshes';
import type { ModelPayload, NodeId, SceneNode } from './scene';

/** One CAD face of the model as read, boiled down to what the estimate needs. */
export interface FaceSample {
  /** Triangles the face has at the reference quality. */
  triangles: number;
  /** Median side of the face's bounding box, in the model's units (the radius of a cylinder is about half of it). */
  extent: number;
  /** How far the normals of the face turn, radians (0: flat); a closed surface counts 2 pi. */
  turning: number;
  /** The normals do not lie in a plane: a sphere or a torus, whose triangles go with the square of the steps. */
  doubly: boolean;
}

/** What a model as read says about its own tessellation. */
export interface TessellationBasis {
  /** Diagonal of the model's bounding box: what the library's chord ratio is a fraction of (found by calibration). */
  size: number;
  /** The quality the model was read at. */
  reference: TessellationParams;
  faces: FaceSample[];
  /** Triangles and vertices at the reference quality. */
  triangles: number;
  vertices: number;
}

/** The estimate for one quality. */
export interface CostEstimate {
  triangles: number;
  vertices: number;
  /** Bytes of the engine's copy of the geometry. */
  bytes: number;
  /** Seconds to read and convert the file again at this quality. */
  seconds: number;
}

// --- Constants (measured; see the test) ---------------------------------------------------------------

/** A flat face with up to this many triangles is a polygon: the quality does not change it. */
export const FLAT_FIXED_TRIANGLES = 8;
/** The tessellator never uses fewer steps than this around a curve. */
export const MIN_STEPS = 4;
/** Bytes per vertex (position and normal, 3 floats each) and per triangle (3 indices) in the engine's geometry (src/io/rsb.ts). */
export const BYTES_PER_VERTEX = 24;
export const BYTES_PER_TRIANGLE = 12;
/** Seconds per triangle to read (the library) and convert (CAD faces, normals, sharp edges), measured on the fixtures. */
export const SECONDS_PER_TRIANGLE = 12e-6;
/** The normals are in a plane (singly curved) when det / trace^3 of their covariance is under this. */
const DOUBLY_RATIO = 0.002;

// --- The basis ----------------------------------------------------------------------------------------

/** The faces of one mesh: its CAD face ranges, or the whole mesh as one face. */
export function faceSamples(mesh: MeshData, ranges?: readonly { start: number; count: number }[]): FaceSample[] {
  const total = mesh.indices.length / 3;
  const runs = ranges && ranges.length > 0 ? ranges : [{ start: 0, count: total }];
  const P = mesh.positions;
  const I = mesh.indices;
  const out: FaceSample[] = [];
  for (const r of runs) {
    const end = Math.min(total, r.start + r.count);
    if (end <= r.start) continue;
    const lo = [Infinity, Infinity, Infinity];
    const hi = [-Infinity, -Infinity, -Infinity];
    // Normals of the triangles: the first one that is not degenerate is the reference of the turning.
    let ref: [number, number, number] | null = null;
    let minDot = 1;
    let n = 0;
    let sx = 0, sy = 0, sz = 0, sxx = 0, syy = 0, szz = 0, sxy = 0, sxz = 0, syz = 0;
    for (let t = r.start; t < end; t++) {
      const a = 3 * I[3 * t], b = 3 * I[3 * t + 1], c = 3 * I[3 * t + 2];
      for (const v of [a, b, c]) {
        for (let k = 0; k < 3; k++) {
          const x = P[v + k];
          if (x < lo[k]) lo[k] = x;
          if (x > hi[k]) hi[k] = x;
        }
      }
      const ux = P[b] - P[a], uy = P[b + 1] - P[a + 1], uz = P[b + 2] - P[a + 2];
      const vx = P[c] - P[a], vy = P[c + 1] - P[a + 1], vz = P[c + 2] - P[a + 2];
      let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      const len = Math.hypot(nx, ny, nz);
      if (!(len > 0)) continue;
      nx /= len; ny /= len; nz /= len;
      if (!ref) ref = [nx, ny, nz];
      minDot = Math.min(minDot, ref[0] * nx + ref[1] * ny + ref[2] * nz);
      n++;
      sx += nx; sy += ny; sz += nz;
      sxx += nx * nx; syy += ny * ny; szz += nz * nz; sxy += nx * ny; sxz += nx * nz; syz += ny * nz;
    }
    const sides = [hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]].sort((p, q) => p - q);
    let turning = n > 0 ? Math.acos(Math.max(-1, Math.min(1, minDot))) : 0;
    // Turning only measured from one normal: a surface that comes back (a whole cylinder) turns a full circle.
    if (turning > 0.9 * Math.PI) turning = 2 * Math.PI;
    let doubly = false;
    if (n > 3 && turning > 0.05) {
      const m = [sx / n, sy / n, sz / n];
      const cxx = sxx / n - m[0] * m[0], cyy = syy / n - m[1] * m[1], czz = szz / n - m[2] * m[2];
      const cxy = sxy / n - m[0] * m[1], cxz = sxz / n - m[0] * m[2], cyz = syz / n - m[1] * m[2];
      const trace = cxx + cyy + czz;
      const det = cxx * (cyy * czz - cyz * cyz) - cxy * (cxy * czz - cyz * cxz) + cxz * (cxy * cyz - cyy * cxz);
      doubly = trace > 0 && det / trace ** 3 > DOUBLY_RATIO;
    }
    out.push({ triangles: end - r.start, extent: sides[1], turning, doubly });
  }
  return out;
}

/** Diagonal of the bounds of the parts of a payload, in its units (0 when empty). */
function diagonalSize(nodes: Record<NodeId, SceneNode>, roots: readonly NodeId[]): number {
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  const walk = (id: NodeId, off: readonly number[]): void => {
    const n = nodes[id];
    if (!n) return;
    const here = [off[0] + n.transform.position[0], off[1] + n.transform.position[1], off[2] + n.transform.position[2]];
    if (n.kind === 'PART' && n.mesh) {
      for (let k = 0; k < 3; k++) {
        min[k] = Math.min(min[k], here[k] + n.mesh.bounds.min[k]);
        max[k] = Math.max(max[k], here[k] + n.mesh.bounds.max[k]);
      }
    }
    for (const c of n.children) walk(c, here);
  };
  for (const r of roots) walk(r, [0, 0, 0]);
  if (!Number.isFinite(min[0])) return 0;
  return Math.hypot(max[0] - min[0], max[1] - min[1], max[2] - min[2]);
}

/**
 * The basis of a model as a reader returned it, read at `reference`. `meshOf` gives the geometry of a part's mesh
 * (core/meshes `getMesh`). Null when the model has no triangles.
 */
export function tessellationBasis(payload: ModelPayload, reference: TessellationParams, meshOf: (id: string) => MeshData | undefined): TessellationBasis | null {
  const faces: FaceSample[] = [];
  let triangles = 0;
  let vertices = 0;
  for (const node of Object.values(payload.nodes)) {
    if (node.kind !== 'PART' || !node.mesh) continue;
    const mesh = meshOf(node.mesh.id);
    if (!mesh) continue;
    // A part scaled in its node has its faces scaled too: the sizes are in the model's units.
    const s = Math.max(...node.transform.scale.map(Math.abs));
    for (const f of faceSamples(mesh, node.faceRanges)) faces.push({ ...f, extent: f.extent * s });
    triangles += mesh.indices.length / 3;
    vertices += mesh.positions.length / 3;
  }
  const size = diagonalSize(payload.nodes, payload.roots);
  if (triangles === 0 || !(size > 0)) return null;
  return { size, reference, faces, triangles, vertices };
}

// --- The estimate -------------------------------------------------------------------------------------

/** The angle (radians) of one step on a curve of radius `r`: the stricter of the angle and the chord limit. */
export function stepAngle(r: number, chord: number, angleRad: number): number {
  const sag = r > 0 ? Math.min(1, chord / r) : 1;
  const byChord = 2 * Math.acos(1 - sag);
  return Math.max(1e-6, Math.min(angleRad, byChord));
}

/** Steps around a face's curve at a quality. */
function steps(f: FaceSample, size: number, q: TessellationParams): number {
  const flat = f.turning < 0.05;
  const turning = flat ? 2 * Math.PI : f.turning;
  // The radius from the size of the face and how far it turns (the chord of the arc is 2 r sin(turning / 2)).
  const r = flat ? f.extent / 2 : f.extent / (2 * Math.sin(Math.min(turning, Math.PI) / 2));
  const chord = (q.chordPercent / 100) * size;
  return Math.max(MIN_STEPS, turning / stepAngle(r, chord, (q.angleDeg * Math.PI) / 180));
}

/** Triangles at a quality. Never fewer for a finer one (each face is monotone in both fields). */
export function estimateTriangles(basis: TessellationBasis, q: TessellationParams): number {
  let total = 0;
  for (const f of basis.faces) {
    const fixed = f.turning < 0.05 && f.triangles <= FLAT_FIXED_TRIANGLES;
    if (fixed) {
      total += f.triangles;
      continue;
    }
    const k = steps(f, basis.size, q) / steps(f, basis.size, basis.reference);
    total += f.triangles * k ** (f.doubly ? 2 : 1);
  }
  return Math.max(1, Math.round(total));
}

/** The cost of a quality: triangles, vertices (in the reference's proportion), engine memory and time. */
export function estimateCost(basis: TessellationBasis, q: TessellationParams): CostEstimate {
  const triangles = estimateTriangles(basis, q);
  const vertices = Math.max(3, Math.round((triangles * basis.vertices) / basis.triangles));
  return { triangles, vertices, bytes: vertices * BYTES_PER_VERTEX + triangles * BYTES_PER_TRIANGLE, seconds: triangles * SECONDS_PER_TRIANGLE };
}

// --- Words --------------------------------------------------------------------------------------------

/** A count with two or three significant figures: 950, 1.2 K, 12 K, 1.2 M. */
export function formatCount(n: number): string {
  const round = (v: number) => (v < 10 ? v.toFixed(1) : String(Math.round(v))).replace(/\.0$/, '');
  if (n < 1000) return String(Math.round(n));
  if (n < 1e6) return `${round(n / 1e3)} K`;
  return `${round(n / 1e6)} M`;
}

/** Bytes as KB, MB or GB (powers of 1024), two or three significant figures. */
export function formatBytes(b: number): string {
  const round = (v: number) => (v < 10 ? v.toFixed(1) : String(Math.round(v))).replace(/\.0$/, '');
  if (b < 1024 * 1024) return `${Math.max(1, Math.round(b / 1024))} KB`;
  if (b < 1024 ** 3) return `${round(b / 1024 ** 2)} MB`;
  return `${round(b / 1024 ** 3)} GB`;
}

/** Seconds as "under 1 s", "3 s", "2 min" (coarse: it is an estimate). */
export function formatSeconds(s: number): string {
  if (s < 1) return '< 1 s';
  if (s < 60) return `${Math.round(s)} s`;
  return `${Math.round(s / 60)} min`;
}

export interface CostText {
  triangles: string;
  memory: string;
  time: string;
}

/** The three pieces of the line the interface shows, each ready to be put after an "about". */
export function costText(c: CostEstimate): CostText {
  return { triangles: formatCount(c.triangles), memory: formatBytes(c.bytes), time: formatSeconds(c.seconds) };
}
