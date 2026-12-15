// Lens generator from prescriptions (phase O7): Add ▸ Lens… makes a product-side object, a lens in the scene as geometry
// (a camera lens to be photographed), from one of the public prescriptions of data/lenses.json. It is NOT the camera's
// own optics (O2, the traced lens): nothing here changes how the picture is made, it makes a product.
//
// What it makes (millimetres, in the lens frame: the axis is Z, light travels along +Z, the vertex of the first
// surface is at z = 0; the group is then turned to lie along the world's Y axis, the front towards -Y):
//  * One PART per glass element: two spherical surfaces (or a flat) revolved around the axis from the radii and the
//    thicknesses of the prescription, cut at the element's semi-aperture, closed by a cylinder band (its edge). The
//    surfaces use the exact normals of the sphere, so with any number of segments the shading is that of a true
//    sphere, and a softbox reflected in them is an arc (and nested reflections at several depths read as depth).
//  * Cemented elements (a doublet, a triplet) share a surface: the rear surface of one element is the front surface of
//    the next. They are modelled for nested dielectrics (S7): the first extends a hair (OVERLAP_REL of its radius)
//    into the second, the second has the higher `priority`, so the shared surface is one glass-to-glass boundary
//    (the engine takes the index of the glass on each side), not two air gaps.
//  * The barrel: an ink on each element's cylindrical edge (a face material of the element: black, absorbing, which
//    stops the bright rings of total internal reflection), an iris of 5 to 12 matte-black blades at the stop surface
//    with a settable f-number, baffles in the air gaps between the groups and an outer tube. All are optional.
//
// Everything is a pure function of the options: the same options give the same bytes. Nothing here is the
// camera's: it only builds a `ModelPayload` that `scene/addModel` puts in the scene, so it is one undo step and the
// parts are saved with the project like any imported model.
//
// Clean room: the prescriptions are the public ones of lenses.json (expired patents and textbooks); the way an
// element, a cell, an iris and a baffle are drawn here is the textbook's (a lens is surfaces of revolution).

import { LENS_PRESCRIPTIONS, lensPrescription, type LensPrescription } from '../data/lenses';
import { instanceFromPreset, type MaterialId, type MaterialInstance } from './materials';
import { registerMesh, type MeshData, type TriangleRange } from './meshes';
import type { FaceRange, ModelPayload, NodeId, SceneNode } from './scene';
import type { ActionLabel, Store } from './store';

// ---------------------------------------------------------------------------
// Options
// ---------------------------------------------------------------------------

/** What the generated lens is scaled by (◆): the focal length it is named by, or the front element's diameter. */
export type LensStackScaleBy = 'FOCAL' | 'FRONT';

export interface LensStackOptions {
  /** `LensPrescription.key` (data/lenses.json). */
  prescription: string;
  scaleBy: LensStackScaleBy;
  /** Millimetres: the focal length (FOCAL) or the clear diameter of the front element (FRONT). */
  sizeMm: number;
  /** Elements with the multicoat (M7 GLASS_COATED_MULTI) instead of the plain lens glass (LENS_ELEMENT). */
  coated: boolean;
  /** A black absorbing ink on each element's cylindrical edge. */
  inkedEdges: boolean;
  /** An iris of blades at the stop surface. */
  iris: boolean;
  blades: number;
  /** The iris's f-number; never wider than the prescription's own. */
  fNumber: number;
  /** Black baffles in the air gaps between the groups. */
  baffles: boolean;
  /** The outer tube. */
  tube: boolean;
  /** Segments around the axis. */
  segments: number;
}

export const LENS_STACK_LIMITS = {
  sizeMm: { min: 5, max: 2000 },
  blades: { min: 5, max: 12 },
  fNumber: { min: 0.7, max: 64 },
  segments: { min: 256, max: 1024 },
} as const;

/** ◆ The defaults: a 50 mm lens, by its focal length, coated, inked, with a 9-blade iris at f/5.6, baffles and a tube. */
export const LENS_STACK_DEFAULTS: LensStackOptions = {
  prescription: 'double_gauss_normal',
  scaleBy: 'FOCAL',
  sizeMm: 50,
  coated: true,
  inkedEdges: true,
  iris: true,
  blades: 9,
  fNumber: 5.6,
  baffles: true,
  tube: true,
  segments: 256,
};

const clampTo = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));

/** Options that make a lens: every field present and in range; an unknown prescription falls back to the default. */
export function normalizeLensStack(o: Partial<LensStackOptions> = {}): LensStackOptions {
  const d = LENS_STACK_DEFAULTS;
  const num = (v: unknown, fb: number): number => (typeof v === 'number' && Number.isFinite(v) ? v : fb);
  const key = typeof o.prescription === 'string' && isBuildable(lensPrescription(o.prescription)) ? o.prescription : d.prescription;
  return {
    prescription: key,
    scaleBy: o.scaleBy === 'FRONT' ? 'FRONT' : 'FOCAL',
    sizeMm: clampTo(Math.round(num(o.sizeMm, d.sizeMm) * 100) / 100, LENS_STACK_LIMITS.sizeMm.min, LENS_STACK_LIMITS.sizeMm.max),
    coated: o.coated ?? d.coated,
    inkedEdges: o.inkedEdges ?? d.inkedEdges,
    iris: o.iris ?? d.iris,
    blades: Math.round(clampTo(num(o.blades, d.blades), LENS_STACK_LIMITS.blades.min, LENS_STACK_LIMITS.blades.max)),
    fNumber: clampTo(Math.round(num(o.fNumber, d.fNumber) * 10) / 10, LENS_STACK_LIMITS.fNumber.min, LENS_STACK_LIMITS.fNumber.max),
    baffles: o.baffles ?? d.baffles,
    tube: o.tube ?? d.tube,
    segments: Math.round(clampTo(num(o.segments, d.segments), LENS_STACK_LIMITS.segments.min, LENS_STACK_LIMITS.segments.max)),
  };
}

/**
 * ◆ A prescription can be drawn when every surface is a sphere or a plane: the catadioptric (mirrors) and the
 * anamorphic adapter (cylinders) are not offered, they are not stacks of round glass.
 */
export function isBuildable(p: LensPrescription | undefined): p is LensPrescription {
  return !!p && p.surfaces.length >= 3 && p.surfaces.every((s) => s.kind === 'sphere' || s.kind === 'plane');
}

/** The prescriptions the picker offers, in the research's order. */
export function buildableLenses(): LensPrescription[] {
  return LENS_PRESCRIPTIONS.filter(isBuildable);
}

// ---------------------------------------------------------------------------
// The plan: the numbers of a lens, in millimetres, before any mesh
// ---------------------------------------------------------------------------

/** How much the first element of a cemented pair reaches into the second, as a fraction of its rim radius (nested dielectrics). */
export const OVERLAP_REL = 1e-3;
/** Edge thickness an element keeps at least: its half centre thickness, or this fraction of its radius. */
const EDGE_MIN_REL = 0.02;
/** Air a gap keeps between two elements at their rims, as a fraction of the rim radius. */
const GAP_MIN_REL = 0.004;

export type ElementRole = 'single' | 'front' | 'rear' | 'middle';

export interface PlannedElement {
  /** 1-based, front to back: the "L3" of the name. */
  number: number;
  /** Index of the prescription's front surface (its back is the next one). */
  surface: number;
  /** Radius of curvature of each surface, mm (null: flat). */
  rFront: number | null;
  rBack: number | null;
  /** z of the front and back vertices, mm. */
  zFront: number;
  zBack: number;
  /** Centre thickness, mm. */
  thickness: number;
  /** The cut: the radius of the edge band, mm. */
  rim: number;
  /** z shift of the back surface into the next element (cemented): OVERLAP_REL of the rim; 0 otherwise. */
  backShift: number;
  nd: number;
  vd: number;
  /** The cemented group (0 for an element on its own), and the element's place in it. */
  group: number;
  role: ElementRole;
  /** Nested-dielectric priority: 0 on its own; 1, 2, 3 along a cemented group (the next one is the inside of the overlap). */
  priority: number;
}

export interface PlannedIris {
  /** Radius of the opening's inscribed circle (the blades' inner edges are tangent to it), mm. */
  openRadius: number;
  /** Where the blades end outwardly, mm. */
  outerRadius: number;
  /** The plate's extent along z. */
  zLow: number;
  zHigh: number;
  blades: number;
  fNumber: number;
}

export interface PlannedBaffle {
  index: number;
  zLow: number;
  zHigh: number;
  rIn: number;
  rOut: number;
}

export interface PlannedTube {
  rInner: number;
  rOuter: number;
  /** The front lip: its bore radius, and where the tube spans along z. */
  rLip: number;
  zFront: number;
  zRear: number;
  lipThickness: number;
}

export interface LensPlan {
  options: LensStackOptions;
  prescription: LensPrescription;
  /** Millimetres per prescription unit. */
  scale: number;
  elements: PlannedElement[];
  /** The stop surface: where it is and the f-number it is wide open at. */
  stopZ: number | null;
  nominalFNumber: number;
  iris: PlannedIris | null;
  baffles: PlannedBaffle[];
  tube: PlannedTube | null;
  /** Largest rim, mm. */
  maxRim: number;
  /** Things that were not as the prescription says (an aperture limited, a baffle or an iris with no room). */
  notes: string[];
}

/** Sag of a sphere of radius `r` at height `h` (the surface curves towards +z for r > 0): r - sgn(r) sqrt(r² - h²), in the stable form. */
export function sagOf(r: number | null, h: number): number {
  if (r === null || r === 0) return 0;
  const s = Math.sign(r);
  const root = Math.sqrt(Math.max(0, r * r - h * h));
  return (h * h) / (r + s * root);
}

/** Slope dz/dh of that surface. */
function slopeOf(r: number | null, h: number): number {
  if (r === null || r === 0) return 0;
  const root = Math.sqrt(Math.max(1e-12, r * r - h * h));
  return (Math.sign(r) * h) / root;
}

const zFrontAt = (e: PlannedElement, h: number): number => e.zFront + sagOf(e.rFront, h);
const zBackAt = (e: PlannedElement, h: number): number => e.zBack + e.backShift + sagOf(e.rBack, h);

/** The planned numbers of a lens. Pure: the same options give the same plan. */
export function planLens(input: Partial<LensStackOptions>): LensPlan {
  const options = normalizeLensStack(input);
  const p = lensPrescription(options.prescription)!;
  const notes: string[] = [];
  const refF = p.referenceFocalMm ?? 100;
  const stopSurface = p.surfaces.findIndex((s) => s.role === 'stop');
  const stopSemi = stopSurface >= 0 ? p.surfaces[stopSurface].semiAperture : null;
  const nominalN = p.fNumber ?? (stopSemi ? refF / (2 * stopSemi) : 4);

  const build = (scale: number): LensPlan => {
    const zs: number[] = [];
    let z = 0;
    for (const s of p.surfaces) {
      zs.push(z * scale);
      z += s.d ?? 0;
    }
    const entrance = (refF * scale) / (2 * nominalN);
    const elements: PlannedElement[] = [];
    p.surfaces.forEach((s, i) => {
      const back = p.surfaces[i + 1];
      if (!s.glass || !back) return;
      const rF = s.r === null ? null : s.r * scale;
      const rB = back.r === null ? null : back.r * scale;
      const stated = [s.semiAperture, back.semiAperture].filter((v): v is number => v !== null).map((v) => v * scale);
      // ◆ Where the prescription does not state a semi-aperture: a fifth wider than the entrance pupil.
      let rim = stated.length > 0 ? Math.max(...stated) : 1.2 * entrance;
      for (const r of [rF, rB]) if (r !== null) rim = Math.min(rim, 0.95 * Math.abs(r));
      elements.push({
        number: elements.length + 1, surface: i, rFront: rF, rBack: rB, zFront: zs[i], zBack: zs[i + 1], thickness: (s.d ?? 0) * scale, rim, backShift: 0,
        nd: s.glass.nd, vd: s.glass.vd, group: 0, role: 'single', priority: 0,
      });
    });

    // The rim stops where an element would get thinner than its edge may be.
    for (const e of elements) {
      const minEdge = Math.min(0.5 * e.thickness, EDGE_MIN_REL * e.rim);
      const thick = (h: number) => e.zBack + sagOf(e.rBack, h) - (e.zFront + sagOf(e.rFront, h));
      const lim = firstFailure(thick, e.rim, minEdge);
      if (lim < e.rim) {
        notes.push(`L${e.number} rim ${e.rim.toFixed(2)} -> ${lim.toFixed(2)} (edge thickness)`);
        e.rim = lim;
      }
    }
    // Cemented groups: the back surface of an element that has glass after it is the front of the next one.
    let group = 0;
    for (let k = 0; k < elements.length; k++) {
      const e = elements[k];
      const next = elements[k + 1];
      const cementedToNext = !!next && next.surface === e.surface + 1;
      if (cementedToNext && e.group === 0) e.group = ++group;
      if (cementedToNext) {
        next.group = e.group;
        e.backShift = 1; // marks it; the overlap is set once the group's rim is known
      }
    }
    for (const g of new Set(elements.map((e) => e.group).filter((v) => v > 0))) {
      const members = elements.filter((e) => e.group === g);
      const rim = Math.min(...members.map((e) => e.rim));
      members.forEach((e, k) => {
        e.rim = rim;
        e.role = k === 0 ? 'front' : k === members.length - 1 ? 'rear' : 'middle';
        e.priority = k + 1;
      });
    }
    for (const e of elements) e.backShift = e.backShift ? OVERLAP_REL * e.rim : 0;

    // Two elements with air between them must not touch at the rims (two passes: a rim that shrinks frees the next).
    for (let pass = 0; pass < 2; pass++) {
      for (let k = 0; k + 1 < elements.length; k++) {
        const a = elements[k];
        const b = elements[k + 1];
        if (b.surface === a.surface + 1) continue;
        const reach = Math.min(a.rim, b.rim);
        const minGap = GAP_MIN_REL * reach;
        const gap = (h: number) => zFrontAt(b, h) - zBackAt(a, h);
        if (gap(0) < minGap) {
          notes.push(`L${a.number}/L${b.number}: no air gap at the axis`);
          continue;
        }
        const lim = firstFailure(gap, reach, minGap);
        if (lim < reach) {
          notes.push(`L${a.number}/L${b.number} rims limited to ${lim.toFixed(2)} (they touch)`);
          for (const e of [a, b]) {
            const members = e.group > 0 ? elements.filter((x) => x.group === e.group) : [e];
            for (const m of members) {
              m.rim = Math.min(m.rim, lim);
              if (m.backShift) m.backShift = OVERLAP_REL * m.rim;
            }
          }
        }
      }
    }

    const maxRim = Math.max(...elements.map((e) => e.rim));
    const plan: LensPlan = { options, prescription: p, scale, elements, stopZ: stopSurface >= 0 ? zs[stopSurface] : null, nominalFNumber: nominalN, iris: null, baffles: [], tube: null, maxRim, notes };

    // The tube: round the widest element with a little air and a wall.
    if (options.tube) {
      const rInner = 1.03 * maxRim;
      const lip = 0.06 * maxRim;
      const front = Math.min(...elements.map((e) => Math.min(zFrontAt(e, 0), zFrontAt(e, e.rim))));
      const rear = Math.max(...elements.map((e) => Math.max(zBackAt(e, 0), zBackAt(e, e.rim))));
      plan.tube = { rInner, rOuter: rInner + 0.12 * maxRim, rLip: elements[0].rim, zFront: front - lip, zRear: rear + 0.3 * lip, lipThickness: lip };
    }
    const outerReach = plan.tube ? (plan.tube.rInner + plan.tube.rOuter) / 2 : 1.08 * maxRim;

    // The iris at the stop surface, wide open at the prescription's f-number.
    if (options.iris && plan.stopZ !== null) {
      const open = stopSemi ? stopSemi * scale : entrance;
      const n = Math.max(options.fNumber, nominalN);
      const openRadius = Math.max(0.02 * open, (open * nominalN) / n);
      const t = Math.min(0.012 * maxRim, 0.4 * openRadius);
      const z = findFreeZ(plan, plan.stopZ, t, openRadius, outerReach, 4 * maxRim);
      if (z === null) notes.push('iris: no room at the stop');
      else plan.iris = { openRadius, outerRadius: outerReach, zLow: z - t / 2, zHigh: z + t / 2, blades: options.blades, fNumber: n };
    }

    // Baffles in the air gaps between groups (not in the one that holds the iris).
    if (options.baffles) {
      const t = 0.03 * maxRim;
      for (let k = 0; k + 1 < elements.length; k++) {
        const a = elements[k];
        const b = elements[k + 1];
        if (b.surface === a.surface + 1) continue;
        const lo = zBackAt(a, a.rim);
        const hi = zFrontAt(b, b.rim);
        const holdsStop = plan.stopZ !== null && plan.stopZ >= Math.min(zBackAt(a, 0), lo) - 1e-9 && plan.stopZ <= Math.max(zFrontAt(b, 0), hi) + 1e-9;
        if (holdsStop) continue;
        const rIn = 1.02 * Math.max(a.rim, b.rim);
        const rOut = (plan.tube ? (plan.tube.rInner + plan.tube.rOuter) / 2 : 1.08 * maxRim);
        const z = findFreeZ(plan, (lo + hi) / 2, t, rIn, rOut, Math.abs(hi - lo) / 2);
        if (z === null || rOut <= rIn) {
          notes.push(`baffle ${plan.baffles.length + 1}: no room between L${a.number} and L${b.number}`);
          continue;
        }
        plan.baffles.push({ index: plan.baffles.length + 1, zLow: z - t / 2, zHigh: z + t / 2, rIn, rOut });
      }
    }
    return plan;
  };

  // The scale: by focal length it is linear; by the front diameter it is read off the plan at scale 1.
  let scale: number;
  if (options.scaleBy === 'FOCAL') scale = options.sizeMm / refF;
  else {
    const unit = build(1);
    scale = options.sizeMm / (2 * unit.elements[0].rim);
  }
  return build(scale);
}

/** The first h in [0, to] where f(h) falls below `min` (to itself when it never does), found by a scan and a bisection. */
function firstFailure(f: (h: number) => number, to: number, min: number): number {
  const steps = 200;
  let lastGood = 0;
  for (let i = 1; i <= steps; i++) {
    const h = (to * i) / steps;
    if (f(h) >= min) {
      lastGood = h;
      continue;
    }
    let lo = lastGood;
    let hi = h;
    for (let k = 0; k < 40; k++) {
      const mid = (lo + hi) / 2;
      if (f(mid) >= min) lo = mid;
      else hi = mid;
    }
    return lo;
  }
  return to;
}

/** True when a slab at z in [zLow, zHigh] between the radii touches an element (sampled along the radius). */
function slabHitsElement(plan: LensPlan, zLow: number, zHigh: number, rLow: number, rHigh: number): boolean {
  for (const e of plan.elements) {
    const top = Math.min(rHigh, e.rim);
    if (top < rLow) continue;
    const steps = 24;
    for (let i = 0; i <= steps; i++) {
      const h = rLow + ((top - rLow) * i) / steps;
      if (zHigh >= zFrontAt(e, h) && zLow <= zBackAt(e, h)) return true;
    }
  }
  return false;
}

/** The z closest to `prefer` (within `reach`) where a plate of thickness `t` between two radii touches no element, or null. */
function findFreeZ(plan: LensPlan, prefer: number, t: number, rLow: number, rHigh: number, reach: number): number | null {
  const step = t / 4;
  for (let k = 0; k * step <= reach; k++) {
    for (const sign of k === 0 ? [1] : [1, -1]) {
      const z = prefer + sign * k * step;
      if (!slabHitsElement(plan, z - t / 2, z + t / 2, rLow, rHigh)) return z;
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// Meshes
// ---------------------------------------------------------------------------

/** A face of a surface of revolution: a polyline in (r, z), with the unit normal at each point (in the same plane). */
interface Band {
  name: string;
  pts: [number, number][];
  nrm: [number, number][];
}

export interface RevolvedMesh {
  data: MeshData;
  faceRanges: TriangleRange[];
  faceNames: string[];
}

/**
 * Revolves bands around the z axis. A band is walked so that the normal (dz, -dr) points out of the solid; each band is
 * its own face (vertices are not shared between bands: the edge between two is hard), and the pole (r = 0) is a ring of
 * coincident vertices whose degenerate triangles are not made. The seam reuses the first ring's coordinates exactly.
 */
export function revolveBands(bands: readonly Band[], segments: number): RevolvedMesh {
  const cos = new Float64Array(segments + 1);
  const sin = new Float64Array(segments + 1);
  for (let j = 0; j <= segments; j++) {
    const a = (2 * Math.PI * (j % segments)) / segments;
    cos[j] = Math.cos(a);
    sin[j] = Math.sin(a);
  }
  let vertexCount = 0;
  for (const b of bands) vertexCount += b.pts.length * (segments + 1);
  const positions = new Float32Array(vertexCount * 3);
  const normals = new Float32Array(vertexCount * 3);
  const uvs = new Float32Array(vertexCount * 2);
  const indices: number[] = [];
  const faceRanges: TriangleRange[] = [];
  const faceNames: string[] = [];
  let base = 0;
  for (const b of bands) {
    const n = b.pts.length;
    let along = 0;
    const v: number[] = [];
    for (let i = 0; i < n; i++) {
      if (i > 0) along += Math.hypot(b.pts[i][0] - b.pts[i - 1][0], b.pts[i][1] - b.pts[i - 1][1]);
      v.push(along);
    }
    const total = along || 1;
    for (let j = 0; j <= segments; j++) {
      for (let i = 0; i < n; i++) {
        const k = base + j * n + i;
        const [r, z] = b.pts[i];
        const [nr, nz] = b.nrm[i];
        positions[k * 3] = r * cos[j];
        positions[k * 3 + 1] = r * sin[j];
        positions[k * 3 + 2] = z;
        normals[k * 3] = nr * cos[j];
        normals[k * 3 + 1] = nr * sin[j];
        normals[k * 3 + 2] = nz;
        uvs[k * 2] = j / segments;
        uvs[k * 2 + 1] = v[i] / total;
      }
    }
    const start = indices.length / 3;
    for (let j = 0; j < segments; j++) {
      for (let i = 0; i < n - 1; i++) {
        const a = base + j * n + i;
        const bb = base + (j + 1) * n + i;
        const c = base + (j + 1) * n + i + 1;
        const d = base + j * n + i + 1;
        if (b.pts[i][0] > 1e-12) indices.push(a, bb, c);
        if (b.pts[i + 1][0] > 1e-12) indices.push(a, c, d);
      }
    }
    faceRanges.push({ start, count: indices.length / 3 - start });
    faceNames.push(b.name);
    base += (segments + 1) * n;
  }
  return { data: { positions, normals, uvs, indices: Uint32Array.from(indices) }, faceRanges, faceNames };
}

/** Rings of a curved surface of rim `rim` and radius `r`: more where it bends more. */
function ringsFor(r: number | null, rim: number): number {
  if (r === null) return 2;
  return clampTo(Math.ceil((rim / Math.abs(r)) * 64) + 8, 8, 48);
}

/** The faces of one element: the front surface, the edge band, the back surface. */
export function elementBands(e: PlannedElement): Band[] {
  const mF = ringsFor(e.rFront, e.rim);
  const mB = ringsFor(e.rBack, e.rim);
  const front: Band = { name: 'front', pts: [], nrm: [] };
  for (let j = 0; j <= mF; j++) {
    const h = (e.rim * j) / mF;
    const s = slopeOf(e.rFront, h);
    const l = Math.hypot(s, 1);
    front.pts.push([h, zFrontAt(e, h)]);
    front.nrm.push([s / l, -1 / l]);
  }
  const edge: Band = { name: 'edge', pts: [[e.rim, zFrontAt(e, e.rim)], [e.rim, zBackAt(e, e.rim)]], nrm: [[1, 0], [1, 0]] };
  const back: Band = { name: 'back', pts: [], nrm: [] };
  for (let j = mB; j >= 0; j--) {
    const h = (e.rim * j) / mB;
    const s = slopeOf(e.rBack, h);
    const l = Math.hypot(s, 1);
    back.pts.push([h, zBackAt(e, h)]);
    back.nrm.push([-s / l, 1 / l]);
  }
  return [front, edge, back];
}

/** A flat-shaded prism: a convex polygon (counter-clockwise in xy) from z0 to z1. */
export function prismMesh(poly: readonly (readonly [number, number])[], z0: number, z1: number): RevolvedMesh {
  const n = poly.length;
  const pos: number[] = [];
  const nor: number[] = [];
  const idx: number[] = [];
  const ranges: TriangleRange[] = [];
  const names: string[] = [];
  const face = (name: string, verts: [number, number, number][], normal: [number, number, number], tris: number[][]) => {
    const b = pos.length / 3;
    for (const v of verts) {
      pos.push(v[0], v[1], v[2]);
      nor.push(normal[0], normal[1], normal[2]);
    }
    const start = idx.length / 3;
    for (const t of tris) idx.push(b + t[0], b + t[1], b + t[2]);
    ranges.push({ start, count: tris.length });
    names.push(name);
  };
  const fan = Array.from({ length: n - 2 }, (_, i) => [0, i + 1, i + 2]);
  face('top', poly.map(([x, y]) => [x, y, z1] as [number, number, number]), [0, 0, 1], fan);
  face('bottom', poly.map(([x, y]) => [x, y, z0] as [number, number, number]), [0, 0, -1], fan.map(([a, b, c]) => [a, c, b]));
  for (let i = 0; i < n; i++) {
    const [ax, ay] = poly[i];
    const [bx, by] = poly[(i + 1) % n];
    const len = Math.hypot(bx - ax, by - ay) || 1;
    face(`side${i + 1}`, [[ax, ay, z0], [bx, by, z0], [bx, by, z1], [ax, ay, z1]], [(by - ay) / len, -(bx - ax) / len, 0], [[0, 1, 2], [0, 2, 3]]);
  }
  return { data: { positions: Float32Array.from(pos), normals: Float32Array.from(nor), indices: Uint32Array.from(idx) }, faceRanges: ranges, faceNames: names };
}

/** The blade's outline (counter-clockwise), turned by its angle: inner edge tangent to the opening, sides along the rays through the polygon's corners. */
export function bladeOutline(iris: PlannedIris, index: number): [number, number][] {
  const n = iris.blades;
  const a = iris.openRadius;
  const half = Math.PI / n;
  const w = a * Math.tan(half);
  const R = iris.outerRadius;
  const raw: [number, number][] = [
    [a, -w],
    [R * Math.cos(half), -R * Math.sin(half)],
    [R * Math.cos(half), R * Math.sin(half)],
    [a, w],
  ];
  const phi = (2 * Math.PI * index) / n;
  const c = Math.cos(phi);
  const s = Math.sin(phi);
  return raw.map(([x, y]) => [x * c - y * s, x * s + y * c]);
}

/** The tube: a hollow cylinder with a front lip, a closed profile walked with outward normals. */
export function tubeBands(t: PlannedTube): Band[] {
  const lipBack = t.zFront + t.lipThickness;
  return [
    { name: 'outside', pts: [[t.rOuter, t.zFront], [t.rOuter, t.zRear]], nrm: [[1, 0], [1, 0]] },
    { name: 'rear', pts: [[t.rOuter, t.zRear], [t.rInner, t.zRear]], nrm: [[0, 1], [0, 1]] },
    { name: 'inside', pts: [[t.rInner, t.zRear], [t.rInner, lipBack]], nrm: [[-1, 0], [-1, 0]] },
    { name: 'lip back', pts: [[t.rInner, lipBack], [t.rLip, lipBack]], nrm: [[0, 1], [0, 1]] },
    { name: 'bore', pts: [[t.rLip, lipBack], [t.rLip, t.zFront]], nrm: [[-1, 0], [-1, 0]] },
    { name: 'front', pts: [[t.rLip, t.zFront], [t.rOuter, t.zFront]], nrm: [[0, -1], [0, -1]] },
  ];
}

/** A baffle: a flat ring (an annulus of thickness), walked with outward normals. */
export function baffleBands(b: PlannedBaffle): Band[] {
  return [
    { name: 'outer edge', pts: [[b.rOut, b.zLow], [b.rOut, b.zHigh]], nrm: [[1, 0], [1, 0]] },
    { name: 'rear', pts: [[b.rOut, b.zHigh], [b.rIn, b.zHigh]], nrm: [[0, 1], [0, 1]] },
    { name: 'bore', pts: [[b.rIn, b.zHigh], [b.rIn, b.zLow]], nrm: [[-1, 0], [-1, 0]] },
    { name: 'front', pts: [[b.rIn, b.zLow], [b.rOut, b.zLow]], nrm: [[0, -1], [0, -1]] },
  ];
}

/** The mesh of one planned element. */
export function elementMesh(e: PlannedElement, segments: number): RevolvedMesh {
  return revolveBands(elementBands(e), segments);
}

// ---------------------------------------------------------------------------
// The scene payload
// ---------------------------------------------------------------------------

/** The names the generated nodes take (the interface gives them in its language; these are the English ones). `{n}` is a number. */
export interface LensStackNames {
  /** `{lens}` is the prescription's name, `{mm}` its focal length. */
  root: string;
  elements: string;
  barrel: string;
  iris: string;
  blade: string;
  tube: string;
  baffle: string;
  /** `{n}` is the element's number, `{role}` its role in parentheses (or nothing). */
  element: string;
  roleFront: string;
  roleRear: string;
  roleDoubletFront: string;
  roleDoubletRear: string;
  roleCementedMiddle: string;
}

export const LENS_STACK_NAMES_EN: LensStackNames = {
  root: '{lens} {mm} mm',
  elements: 'Elements',
  barrel: 'Barrel',
  iris: 'Iris',
  blade: 'Blade {n}',
  tube: 'Tube',
  baffle: 'Baffle {n}',
  element: 'L{n}{role}',
  roleFront: ' (front element)',
  roleRear: ' (rear element)',
  roleDoubletFront: ' (doublet front)',
  roleDoubletRear: ' (doublet rear)',
  roleCementedMiddle: ' (cemented middle)',
};

const fill = (tpl: string, vars: Record<string, string | number>): string => tpl.replace(/\{(\w+)\}/g, (_m, k: string) => String(vars[k] ?? ''));

/** The name of element `e` of a plan: "L3 (doublet front)". A single element in the middle of the stack has no role. */
export function elementName(plan: LensPlan, e: PlannedElement, names: LensStackNames = LENS_STACK_NAMES_EN): string {
  const count = plan.elements.length;
  let role = '';
  if (e.group > 0) role = e.role === 'front' ? names.roleDoubletFront : e.role === 'rear' ? names.roleDoubletRear : names.roleCementedMiddle;
  else if (count > 1 && e.number === 1) role = names.roleFront;
  else if (count > 1 && e.number === count) role = names.roleRear;
  return fill(names.element, { n: e.number, role });
}

function hashOf(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193) >>> 0;
  return h.toString(16).padStart(8, '0');
}

const roundSig = (v: number): number => Number(v.toPrecision(10));

/** A mesh id that names its content: the bands' numbers and the segments. */
function meshIdOf(kind: string, bands: readonly Band[], segments: number): string {
  return `lens:${kind}:${hashOf(JSON.stringify([segments, bands.map((b) => [b.name, b.pts.map((p) => p.map(roundSig))])]))}`;
}

/** Where the lens sits in the scene: its axis along the world's Y, the front towards -Y (where the default camera is). */
export const LENS_STACK_ROTATION: [number, number, number] = [-90, 0, 0];

export interface LensStackBuild {
  payload: ModelPayload;
  plan: LensPlan;
  /** Node ids of the payload, by role. */
  ids: { root: NodeId; elements: NodeId[]; blades: NodeId[]; baffles: NodeId[]; tube: NodeId | null; barrel: NodeId | null; iris: NodeId | null };
}

/** The group of parts a lens is, ready for `scene/addModel`. Pure but for the meshes it registers (named by their content). */
export function buildLensStack(input: Partial<LensStackOptions>, names: LensStackNames = LENS_STACK_NAMES_EN, lensName?: string): LensStackBuild {
  const plan = planLens(input);
  const { options } = plan;
  const nodes: Record<NodeId, SceneNode> = {};
  const materials: Record<MaterialId, MaterialInstance> = {};
  const identity = { position: [0, 0, 0] as [number, number, number], rotation: [0, 0, 0] as [number, number, number], scale: [1, 1, 1] as [number, number, number] };
  const node = (id: string, kind: SceneNode['kind'], name: string, parent: string | null, children: string[], key: string): SceneNode => ({
    id, name, kind, key, parent, children, transform: { ...identity, position: [...identity.position], rotation: [...identity.rotation], scale: [...identity.scale] }, visible: true, locked: false,
  });
  const material = (id: string, preset: string, patch: Record<string, unknown> = {}): MaterialId => {
    const inst = instanceFromPreset(id, preset, plan.maxRim * 2)!;
    if (Object.keys(patch).length > 0) {
      inst.params = { ...inst.params, ...patch } as MaterialInstance['params'];
      inst.edited = true;
    }
    materials[id] = inst;
    return id;
  };
  const ink = material('ink', 'FLOCK_BLACK');

  const label = lensName ?? plan.prescription.name.en;
  const rootName = fill(names.root, { lens: label, mm: Math.round((plan.prescription.referenceFocalMm ?? 100) * plan.scale * 10) / 10 });
  nodes.lens = node('lens', 'GROUP', rootName, null, [], 'lens-stack');
  nodes.lens.transform.rotation = [...LENS_STACK_ROTATION];
  const ids: LensStackBuild['ids'] = { root: 'lens', elements: [], blades: [], baffles: [], tube: null, barrel: null, iris: null };

  const addPart = (id: string, name: string, parent: string, key: string, mesh: RevolvedMesh, kind: string, bands: readonly Band[] | null, mat: MaterialId, faceMaterials?: FaceRange[]) => {
    const meshId = bands ? meshIdOf(kind, bands, options.segments) : `lens:${kind}:${hashOf(Array.from(mesh.data.positions).map(roundSig).join(','))}`;
    const ref = registerMesh(meshId, mesh.data);
    nodes[id] = { ...node(id, 'PART', name, parent, [], key), mesh: ref, material: mat, faceRanges: mesh.faceRanges, smooth: true, ...(faceMaterials && faceMaterials.length > 0 ? { faceMaterials } : {}) };
    nodes[parent].children.push(id);
  };

  // The elements.
  nodes.elements = node('elements', 'GROUP', names.elements, 'lens', [], 'lens-elements');
  nodes.lens.children.push('elements');
  const glassPreset = options.coated ? 'GLASS_COATED_MULTI' : 'LENS_ELEMENT';
  for (const e of plan.elements) {
    const bands = elementBands(e);
    const mesh = revolveBands(bands, options.segments);
    const mat = material(`glass${e.number}`, glassPreset, { ior: e.nd, ...(e.priority > 0 ? { priority: e.priority } : {}) });
    const edge = mesh.faceRanges[mesh.faceNames.indexOf('edge')];
    const id = `e${e.number}`;
    addPart(id, elementName(plan, e, names), 'elements', `element${e.number}`, mesh, `element${e.number}`, bands, mat, options.inkedEdges ? [{ start: edge.start, count: edge.count, material: ink }] : undefined);
    ids.elements.push(id);
  }

  // The barrel.
  const wantsBarrel = !!plan.tube || plan.baffles.length > 0 || !!plan.iris;
  if (wantsBarrel) {
    nodes.barrel = node('barrel', 'GROUP', names.barrel, 'lens', [], 'lens-barrel');
    nodes.lens.children.push('barrel');
    ids.barrel = 'barrel';
  }
  if (plan.tube) {
    const bands = tubeBands(plan.tube);
    addPart('tube', names.tube, 'barrel', 'tube', revolveBands(bands, options.segments), 'tube', bands, material('anodised', 'ALU_ANOD_BLACK'));
    ids.tube = 'tube';
  }
  for (const b of plan.baffles) {
    const bands = baffleBands(b);
    const id = `baffle${b.index}`;
    addPart(id, fill(names.baffle, { n: b.index }), 'barrel', `baffle${b.index}`, revolveBands(bands, options.segments), `baffle${b.index}`, bands, ink);
    ids.baffles.push(id);
  }
  if (plan.iris) {
    nodes.iris = node('iris', 'GROUP', names.iris, 'lens', [], 'lens-iris');
    nodes.lens.children.push('iris');
    ids.iris = 'iris';
    const blackBlade = material('blade', 'FLOCK_BLACK');
    for (let i = 0; i < plan.iris.blades; i++) {
      const mesh = prismMesh(bladeOutline(plan.iris, i), plan.iris.zLow, plan.iris.zHigh);
      const id = `blade${i + 1}`;
      addPart(id, fill(names.blade, { n: i + 1 }), 'iris', `blade${i + 1}`, mesh, `blade${i + 1}`, null, blackBlade);
      ids.blades.push(id);
    }
  }
  return { payload: { nodes, roots: ['lens'], materials }, plan, ids };
}

// ---------------------------------------------------------------------------
// Into the scene
// ---------------------------------------------------------------------------

/**
 * Add ▸ Lens…: the lens goes in as one undo step, lying on the floor (the model is Z up, the lens axis along Y), and
 * that is the pose Reset transform returns to. Returns the id of the lens's group in the scene.
 */
export function addLensStack(store: Store, build: LensStackBuild, label: ActionLabel): NodeId {
  let root = '';
  store.transaction(label, () => {
    store.dispatch({ type: 'scene/addModel', payload: build.payload, replace: false });
    const roots = store.get().scene.roots;
    root = roots[roots.length - 1];
    store.dispatch({ type: 'scene/restOnFloor', ids: [root] });
    store.dispatch({ type: 'scene/setInitial', ids: [root] });
    store.dispatch({ type: 'scene/select', ids: [root], mode: 'set', level: 'GROUP' });
  });
  return root;
}
