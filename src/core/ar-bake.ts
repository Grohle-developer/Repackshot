// Y4: a material baked to what USD Preview Surface and glTF metallic-roughness read (phase Y4, ROADMAP). Pure: no DOM, no
// three. The scene writers (io/ar-usd.ts, io/ar-gltf.ts) take the result; core/ar-export.ts gathers the parts.
//
// A material of the project is more than those formats hold: procedural woods and fabrics, node graphs, wear, image
// maps in any projection, labels. What they hold is a handful of factors and four maps (base colour with its opacity,
// roughness and metal packed as glTF packs them, a tangent-space normal, an emission), read through the part's UVs.
// So the part is rasterised into its UV square and the material is evaluated at the surface point of every texel:
//
//   - the program of the material (its graph, its wear's, the family's pattern, else the minimal one) runs in the
//     reference interpreter (`ProgramRunner`, the one the Fast preview and the G7/G8 cross checks use) at the point,
//     with the patterns placed in the part's box exactly as the Fast preview places them (`patternPlacements`);
//   - the image slots (core/textures.ts) are read through their own projection, multiplied into the program's
//     values as the preview's shader does (colour x base colour, roughness x roughness, metal x metal, alpha x
//     opacity, emission added), and the labels are laid over in order;
//   - a part with no UVs, or whose UVs overlap or leave the unit square, is unwrapped first (`autoUnwrap`: six planar
//     charts by the dominant axis of each triangle, packed in rows) and baked into that.
//
// A material that has nothing to bake (a plain catalogue material, a graph that is only constants) stays factors, and no
// image is made. A map that turns out not to vary (a wood with its contrast at 0) is dropped to its factor too.
//
// Conventions: the part's own space (millimetres, Z up) in and out of the shading; UVs v up with the image's row 0 at
// v = 1 (core/textures.ts), and the image written is rows from the top; the colour map is sRGB, the others linear.

import { compileGraph, withoutSurroundings, withSceneUp, type Program } from './material-program';
import { SRGB_TO_LINEAR, ProgramRunner, type ImagePixels, type ShadingPoint } from './material-interp';
import { newShadingPoint, patternPlacements, readOutputs, type OutputValues } from './material-preview';
import { familyBakeGraph, minimalGraph, outputSetup, type MaterialGraph } from './material-graph';
import { drawnGraph, wearVariant } from './wear-graph';
import { fabricRecipe } from './pattern-recipe';
import { getImage } from './images';
import { cross, dot, normalize, type Box, type Vec3 } from './math';
import type { MaterialInstance } from './materials';
import {
  hasTextures,
  labelCoords,
  labelFrame,
  projectPoint,
  texelOf,
  wrapCoord,
  type TextureChannel,
  type TextureMapping,
  type TextureSlot,
} from './textures';

// --- What a bake gives -------------------------------------------------------------------------------------

/** Straight 8-bit RGBA, rows from the top. */
export interface ArImage {
  width: number;
  height: number;
  rgba: Uint8Array;
}

/**
 * A material as the exported formats read it. A map that is there replaces the factor of its channel (the writers use
 * 1 for it, so that the map is the value); one that is not is its factor.
 */
export interface ArMaterial {
  name: string;
  /** Linear, 0 to 1. */
  baseColor: Vec3;
  /** 1 opaque. */
  opacity: number;
  metallic: number;
  roughness: number;
  ior: number;
  /** 0 opaque, 1 clear: glTF `KHR_materials_transmission`; USD has no such input and uses the opacity. */
  transmission: number;
  clearcoat: number;
  clearcoatRoughness: number;
  /** Linear radiance of the emission, unbounded (a lamp is above 1). */
  emissive: Vec3;
  /** sRGB colour with the opacity in its alpha when `opacity` varies. */
  color: ArImage | null;
  /** Linear: G is the roughness and B the metal (glTF's packing), R 255. */
  orm: ArImage | null;
  /** Tangent space, OpenGL convention (green up in the image), in the exported UVs. */
  normal: ArImage | null;
  /** sRGB, the emission over `emissionScale`. */
  emission: ArImage | null;
  emissionScale: number;
  /** The material is see-through in places (an alpha map or an opacity below 1). */
  blend: boolean;
}

/** One chunk of a part with one material, in the part's own space (mm, Z up). */
export interface ArChunk {
  positions: Float32Array;
  normals: Float32Array;
  indices: Uint32Array;
  /** The mesh's first set of UVs (v up), when it has them. */
  uvs: Float32Array | null;
  uvs2: Float32Array | null;
}

/** A baked chunk: its geometry with the UVs the maps are in, and its material. */
export interface ArBaked {
  chunk: ArChunk;
  /** The UVs the maps are in (v up): the mesh's own or an automatic unwrap's; null when the material has no map. */
  uvs: Float32Array | null;
  /** The chunk was unwrapped: its vertices are split along the charts' borders. */
  unwrapped: boolean;
  material: ArMaterial;
}

/** What `bakeChunk` needs to know about the part. */
export interface ArBakeContext {
  partId: string;
  /** The part's local bounds (mm): the box the patterns are placed in. */
  bounds: Box;
  /** The scene's vertical in the part's space (unit), for a graph that reads it; null: the part's own Z. */
  up: Vec3 | null;
  /** Side of the maps, texels. */
  size: number;
  /** Called now and then in a long bake: lets the interface breathe. */
  tick?: () => Promise<void>;
}

// --- Small things ------------------------------------------------------------------------------------------

const clamp01 = (x: number): number => (x <= 0 ? 0 : x >= 1 ? 1 : x);
const finite = (x: number, d: number): number => (Number.isFinite(x) ? x : d);

/** Linear to sRGB, as a byte. */
export function srgbByte(c: number): number {
  const x = clamp01(finite(c, 0));
  return Math.round((x <= 0.0031308 ? x * 12.92 : 1.055 * x ** (1 / 2.4) - 0.055) * 255);
}
const byte = (c: number): number => Math.round(clamp01(finite(c, 0)) * 255);
/** sRGB byte to linear. */
const lin = (b: number): number => SRGB_TO_LINEAR[b];

const programs = new WeakMap<MaterialGraph, Program | null>();
function compiled(g: MaterialGraph): Program | null {
  let p = programs.get(g);
  if (p === undefined) {
    p = compileGraph(g).program;
    programs.set(g, p);
  }
  return p;
}

/** The program a material of a part draws through: its wear's or its graph's, the family's pattern, else its own values. */
export function programOf(inst: MaterialInstance, partId: string): Program | null {
  const g = drawnGraph(inst, wearVariant(inst, partId)) ?? familyBakeGraph(inst) ?? minimalGraph(inst);
  const p = compiled(g) ?? compiled(minimalGraph(inst));
  return p ? withoutSurroundings(p) : null;
}

/** The pixels of an image of the project, or null when they are not decoded (or it is not there). */
export function pixelsOf(id: string): ImagePixels | null {
  const d = getImage(id);
  return d?.rgba8 && d.rgba8.length >= d.width * d.height * 4 ? { width: d.width, height: d.height, rgba: d.rgba8 } : null;
}

// --- UVs: usable or not, and an automatic unwrap ---------------------------------------------------------------

const GRID = 128;

/**
 * Whether the mesh's UVs can hold a bake: every one inside the unit square, and no two triangles laid over each other
 * (more than a hundredth of the covered texels of a 128 x 128 grid claimed twice). Mirrored halves and tiled UVs fail.
 */
export function uvsUsable(uvs: ArrayLike<number> | null | undefined, indices: ArrayLike<number>): boolean {
  if (!uvs || uvs.length === 0 || indices.length === 0) return false;
  const eps = 1e-4;
  for (let i = 0; i < uvs.length; i++) if (!(uvs[i] >= -eps && uvs[i] <= 1 + eps)) return false;
  const owner = new Int32Array(GRID * GRID).fill(-1);
  let covered = 0;
  let twice = 0;
  let area = 0;
  for (let t = 0; t < indices.length; t += 3) {
    const a = indices[t] * 2;
    const b = indices[t + 1] * 2;
    const c = indices[t + 2] * 2;
    const ax = uvs[a] * GRID;
    const ay = uvs[a + 1] * GRID;
    const bx = uvs[b] * GRID;
    const by = uvs[b + 1] * GRID;
    const cx = uvs[c] * GRID;
    const cy = uvs[c + 1] * GRID;
    const det = (bx - ax) * (cy - ay) - (cx - ax) * (by - ay);
    area += Math.abs(det) / 2;
    if (Math.abs(det) < 1e-9) continue;
    const x0 = Math.max(0, Math.floor(Math.min(ax, bx, cx)));
    const x1 = Math.min(GRID - 1, Math.ceil(Math.max(ax, bx, cx)));
    const y0 = Math.max(0, Math.floor(Math.min(ay, by, cy)));
    const y1 = Math.min(GRID - 1, Math.ceil(Math.max(ay, by, cy)));
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const px = x + 0.5 - ax;
        const py = y + 0.5 - ay;
        const l1 = (px * (cy - ay) - (cx - ax) * py) / det;
        const l2 = ((bx - ax) * py - px * (by - ay)) / det;
        const l0 = 1 - l1 - l2;
        // Strictly inside: a texel on a shared edge is nobody's fault.
        if (l0 <= 1e-6 || l1 <= 1e-6 || l2 <= 1e-6) continue;
        const k = y * GRID + x;
        if (owner[k] >= 0 && owner[k] !== t) twice++;
        else if (owner[k] < 0) covered++;
        owner[k] = t;
      }
    }
  }
  // No area at all (every UV the same): nothing to bake into.
  if (covered === 0 || area < 4) return false;
  return twice <= covered * 0.01;
}

/** The faces' planar chart: which two coordinates a triangle of dominant axis `axis` is laid out by. */
function chartCoords(axis: number, sign: number, p: ArrayLike<number>, o: number): [number, number] {
  // Seen from outside, right-handed: the chart is never mirrored.
  if (axis === 0) return sign > 0 ? [p[o + 1], p[o + 2]] : [-p[o + 1], p[o + 2]];
  if (axis === 1) return sign > 0 ? [-p[o], p[o + 2]] : [p[o], p[o + 2]];
  return sign > 0 ? [p[o], p[o + 1]] : [p[o], -p[o + 1]];
}

/**
 * An automatic unwrap for the parts that have no usable UVs: every triangle goes to the chart of the axis its face
 * looks along most (six charts), the charts are laid in rows of one texel density, and the vertices are split along them.
 * The shading data (positions, normals, the mesh's own UVs) goes with the new vertices. Deterministic.
 */
export function autoUnwrap(chunk: ArChunk, size: number): ArChunk & { uvs: Float32Array; srcUvs: Float32Array | null; srcUvs2: Float32Array | null } {
  const { positions, normals, indices } = chunk;
  const tris = indices.length / 3;
  const chartOf = new Int32Array(tris);
  const charts: number[][] = [[], [], [], [], [], []];
  for (let t = 0; t < tris; t++) {
    const a = indices[3 * t] * 3;
    const b = indices[3 * t + 1] * 3;
    const c = indices[3 * t + 2] * 3;
    const e1: Vec3 = [positions[b] - positions[a], positions[b + 1] - positions[a + 1], positions[b + 2] - positions[a + 2]];
    const e2: Vec3 = [positions[c] - positions[a], positions[c + 1] - positions[a + 1], positions[c + 2] - positions[a + 2]];
    const n = cross(e1, e2);
    const ax = Math.abs(n[0]) >= Math.abs(n[1]) && Math.abs(n[0]) >= Math.abs(n[2]) ? 0 : Math.abs(n[1]) >= Math.abs(n[2]) ? 1 : 2;
    const k = ax * 2 + (n[ax] >= 0 ? 0 : 1);
    chartOf[t] = k;
    charts[k].push(t);
  }
  // Each chart's coordinates and size, in mm.
  const flat = new Float64Array(tris * 6);
  const used: { k: number; w: number; h: number; x0: number; y0: number }[] = [];
  for (let k = 0; k < 6; k++) {
    if (charts[k].length === 0) continue;
    const ax = k >> 1;
    const sign = k & 1 ? -1 : 1;
    let x0 = Infinity;
    let y0 = Infinity;
    let x1 = -Infinity;
    let y1 = -Infinity;
    for (const t of charts[k]) {
      for (let v = 0; v < 3; v++) {
        const [x, y] = chartCoords(ax, sign, positions, indices[3 * t + v] * 3);
        flat[t * 6 + 2 * v] = x;
        flat[t * 6 + 2 * v + 1] = y;
        x0 = Math.min(x0, x);
        y0 = Math.min(y0, y);
        x1 = Math.max(x1, x);
        y1 = Math.max(y1, y);
      }
    }
    used.push({ k, w: Math.max(x1 - x0, 1e-6), h: Math.max(y1 - y0, 1e-6), x0, y0 });
  }
  // The density: the biggest scale (uv per mm) at which the rows of charts, each with a border of 4 texels, fit.
  const pad = 4 / size;
  const place = (s: number): { at: { x: number; y: number }[]; ok: boolean } => {
    const at: { x: number; y: number }[] = [];
    let x = pad;
    let y = pad;
    let row = 0;
    for (const c of used) {
      const w = c.w * s + pad;
      const h = c.h * s + pad;
      if (x + w > 1) {
        x = pad;
        y += row;
        row = 0;
      }
      at.push({ x, y });
      x += w;
      row = Math.max(row, h);
      if (y + h > 1) return { at, ok: false };
    }
    return { at, ok: true };
  };
  let area = 0;
  for (const c of used) area += c.w * c.h;
  let s = Math.sqrt(0.6 / Math.max(area, 1e-9));
  let layout = place(s);
  for (let i = 0; i < 60 && !layout.ok; i++) {
    s *= 0.9;
    layout = place(s);
  }
  // Soup: three vertices a triangle.
  const n = tris * 3;
  const outP = new Float32Array(n * 3);
  const outN = new Float32Array(n * 3);
  const outUv = new Float32Array(n * 2);
  const srcUv = chunk.uvs ? new Float32Array(n * 2) : null;
  const srcUv2 = chunk.uvs2 ? new Float32Array(n * 2) : null;
  const outI = new Uint32Array(n);
  used.forEach((c, ci) => {
    for (const t of charts[c.k]) {
      for (let v = 0; v < 3; v++) {
        const o = t * 3 + v;
        const src = indices[3 * t + v];
        outP.set(positions.subarray(src * 3, src * 3 + 3), o * 3);
        outN.set(normals.subarray(src * 3, src * 3 + 3), o * 3);
        if (srcUv) srcUv.set(chunk.uvs!.subarray(src * 2, src * 2 + 2), o * 2);
        if (srcUv2) srcUv2.set(chunk.uvs2!.subarray(src * 2, src * 2 + 2), o * 2);
        const x = flat[t * 6 + 2 * v];
        const y = flat[t * 6 + 2 * v + 1];
        // Charts are laid from the top of the square down: v up, so a chart's own y goes up.
        outUv[o * 2] = layout.at[ci].x + (x - c.x0) * s;
        outUv[o * 2 + 1] = 1 - (layout.at[ci].y + (y - c.y0) * s);
        outI[o] = o;
      }
    }
  });
  return { positions: outP, normals: outN, indices: outI, uvs: outUv, uvs2: srcUv2 ? srcUv2 : null, srcUvs: srcUv, srcUvs2: srcUv2 };
}

// --- Evaluating a material at a point of a part ---------------------------------------------------------------------

/** What a material is at one point. */
interface Sample {
  color: [number, number, number];
  rough: number;
  metal: number;
  opacity: number;
  emission: [number, number, number];
  /** Where the normal is, in the part's space (unit). */
  normal: [number, number, number];
}

/** A slot's pixels and mapping, ready to read. */
interface SlotRead {
  slot: TextureSlot;
  px: ImagePixels;
  mapping: TextureMapping;
}

const luma = (r: number, g: number, b: number): number => 0.2126 * r + 0.7152 * g + 0.0722 * b;

/** One channel (0..1) of a pixel read as it is, data and not colour. */
function channelOf(rgba: Uint8Array | Uint8ClampedArray, at: number, ch: TextureChannel): number {
  if (ch === 'R') return rgba[at] / 255;
  if (ch === 'G') return rgba[at + 1] / 255;
  if (ch === 'B') return rgba[at + 2] / 255;
  if (ch === 'A') return rgba[at + 3] / 255;
  return luma(rgba[at], rgba[at + 1], rgba[at + 2]) / 255;
}

/** A shading point made once and filled for each texel. */
type Point = ReturnType<typeof newShadingPoint>;

/** The frame (along the image's u and v on the surface) a slot's map is in at a triangle, from its projected corners. */
function slotFrame(read: SlotRead, tri: { p: number[][]; n: number[]; uv: number[][] }): { u: Vec3; v: Vec3 } | null {
  const m = read.mapping;
  const aspect = read.px.width / read.px.height;
  const corners: [number, number][] = [];
  for (let i = 0; i < 3; i++) {
    const list = projectPoint(m, tri.p[i], tri.n, aspect, [tri.uv[i][0], tri.uv[i][1]]);
    if (list.length === 0) return null;
    const best = list.reduce((a, b) => (b.weight > a.weight ? b : a));
    corners.push([best.u, best.v]);
  }
  // A turn about an axis wraps at a seam: bring the corners to the first one.
  for (let i = 1; i < 3; i++) {
    corners[i][0] -= Math.round(corners[i][0] - corners[0][0]);
  }
  return frameOf(tri.p, corners);
}

/** dP/du and dP/dv (unit) of a triangle from its corners' coordinates; null when they are degenerate. */
function frameOf(p: readonly (readonly number[])[], uv: readonly (readonly number[])[]): { u: Vec3; v: Vec3 } | null {
  const e1: Vec3 = [p[1][0] - p[0][0], p[1][1] - p[0][1], p[1][2] - p[0][2]];
  const e2: Vec3 = [p[2][0] - p[0][0], p[2][1] - p[0][1], p[2][2] - p[0][2]];
  const du1 = uv[1][0] - uv[0][0];
  const dv1 = uv[1][1] - uv[0][1];
  const du2 = uv[2][0] - uv[0][0];
  const dv2 = uv[2][1] - uv[0][1];
  const det = du1 * dv2 - du2 * dv1;
  if (Math.abs(det) < 1e-12) return null;
  const r = 1 / det;
  const u: Vec3 = [(e1[0] * dv2 - e2[0] * dv1) * r, (e1[1] * dv2 - e2[1] * dv1) * r, (e1[2] * dv2 - e2[2] * dv1) * r];
  const v: Vec3 = [(e2[0] * du1 - e1[0] * du2) * r, (e2[1] * du1 - e1[1] * du2) * r, (e2[2] * du1 - e1[2] * du2) * r];
  if (Math.hypot(u[0], u[1], u[2]) < 1e-12 || Math.hypot(v[0], v[1], v[2]) < 1e-12) return null;
  return { u, v };
}

/** The evaluator of one material on one part: the program, the images and the labels, resolved once. */
class Shader {
  readonly program: Program;
  private readonly run: ProgramRunner;
  private readonly reads: Partial<Record<'color' | 'roughness' | 'metal' | 'normal' | 'alpha' | 'emission', SlotRead>> = {};
  private readonly labels: { px: ImagePixels; frame: ReturnType<typeof labelFrame>; roughness: number }[] = [];
  /** Image slots and labels whose pixels are not there: said to the person. */
  missing = 0;
  /** A slot the formats cannot hold (a height map). */
  heightMaps = 0;
  private readonly emissive: boolean;

  constructor(
    readonly inst: MaterialInstance,
    program: Program,
    bounds: Box,
    up: Vec3 | null,
  ) {
    this.program = up ? withSceneUp(program, up) : program;
    const images = this.program.images.map((im) => (im.image ? pixelsOf(im.image.id) : null));
    this.run = new ProgramRunner(this.program, images, patternPlacements(this.program, bounds));
    this.emissive = inst.family === 'EMISSIVE';
    const t = inst.textures;
    for (const key of ['color', 'roughness', 'metal', 'normal', 'alpha', 'emission'] as const) {
      const slot = t[key];
      if (!slot) continue;
      const px = pixelsOf(slot.image.id);
      if (!px) {
        this.missing++;
        continue;
      }
      if (key === 'normal' && slot.height) {
        this.heightMaps++;
        continue;
      }
      this.reads[key] = { slot, px, mapping: slot.mapping ?? t.mapping };
    }
    for (const l of t.labels) {
      const px = pixelsOf(l.image.id);
      if (!px) {
        this.missing++;
        continue;
      }
      this.labels.push({ px, frame: labelFrame(l, px.width / px.height), roughness: l.roughness });
    }
  }

  /** The values of the program at a point. */
  outputs(pt: ShadingPoint): OutputValues {
    this.run.setPoint(pt);
    this.run.run();
    return readOutputs(this.run, this.program);
  }

  /** Colour of an image slot at a point (linear), blended over the box projection's axes. */
  private colorAt(r: SlotRead, p: readonly number[], n: readonly number[], uv: readonly [number, number]): [number, number, number, number] {
    const list = projectPoint(r.mapping, p, n, r.px.width / r.px.height, uv);
    let cr = 0;
    let cg = 0;
    let cb = 0;
    let ca = 0;
    let w = 0;
    for (const e of list) {
      const [col, row] = texelOf(wrapCoord(e.u, r.mapping.wrap), wrapCoord(e.v, r.mapping.wrap), r.px.width, r.px.height);
      const at = (row * r.px.width + col) * 4;
      cr += lin(r.px.rgba[at]) * e.weight;
      cg += lin(r.px.rgba[at + 1]) * e.weight;
      cb += lin(r.px.rgba[at + 2]) * e.weight;
      ca += (r.px.rgba[at + 3] / 255) * e.weight;
      w += e.weight;
    }
    return w > 0 ? [cr / w, cg / w, cb / w, ca / w] : [1, 1, 1, 1];
  }

  /** A scalar slot's value at a point (the channel it reads, inverted when asked). */
  private scalarAt(r: SlotRead, p: readonly number[], n: readonly number[], uv: readonly [number, number]): number {
    const list = projectPoint(r.mapping, p, n, r.px.width / r.px.height, uv);
    let v = 0;
    let w = 0;
    for (const e of list) {
      const [col, row] = texelOf(wrapCoord(e.u, r.mapping.wrap), wrapCoord(e.v, r.mapping.wrap), r.px.width, r.px.height);
      v += channelOf(r.px.rgba, (row * r.px.width + col) * 4, r.slot.channel) * e.weight;
      w += e.weight;
    }
    const x = w > 0 ? v / w : 1;
    return r.slot.invert ? 1 - x : x;
  }

  /** The tangent-space normal a normal slot gives at a point, before it is bent by strength. */
  private normalAt(r: SlotRead, p: readonly number[], n: readonly number[], uv: readonly [number, number]): [number, number, number] {
    const list = projectPoint(r.mapping, p, n, r.px.width / r.px.height, uv);
    let x = 0;
    let y = 0;
    let z = 0;
    let w = 0;
    for (const e of list) {
      const [col, row] = texelOf(wrapCoord(e.u, r.mapping.wrap), wrapCoord(e.v, r.mapping.wrap), r.px.width, r.px.height);
      const at = (row * r.px.width + col) * 4;
      x += (r.px.rgba[at] / 127.5 - 1) * e.weight;
      y += (r.px.rgba[at + 1] / 127.5 - 1) * e.weight;
      z += (r.px.rgba[at + 2] / 127.5 - 1) * e.weight;
      w += e.weight;
    }
    return w > 0 ? [x / w, y / w, z / w] : [0, 0, 1];
  }

  /** The material at a point of a triangle: `tri` carries its corners for the normal slot's frame. */
  sample(pt: Point, tri: { p: number[][]; n: number[]; uv: number[][] } | null, into: Sample): Sample {
    const o = this.outputs(pt);
    const base = o.baseColor as number[];
    let r = base[0];
    let g = base[1];
    let b = base[2];
    let rough = o.roughness as number;
    let metal = o.metallic as number;
    let opacity = o.opacity as number;
    const em = o.emission as number[];
    const strength = o.emissionStrength as number;
    let er = em[0] * strength;
    let eg = em[1] * strength;
    let eb = em[2] * strength;
    const nrm = o.normal as number[];
    let nx = nrm[0];
    let ny = nrm[1];
    let nz = nrm[2];
    const uv0: [number, number] = [pt.UV0[0], pt.UV0[1]];
    const P = pt.P;
    const N = pt.N;
    const c = this.reads.color;
    if (c) {
      const [cr, cg, cb] = this.colorAt(c, P, N, uv0);
      if (this.emissive) {
        er *= cr;
        eg *= cg;
        eb *= cb;
      } else {
        r *= cr;
        g *= cg;
        b *= cb;
      }
    }
    if (this.reads.roughness) rough *= this.scalarAt(this.reads.roughness, P, N, uv0);
    if (this.reads.metal) metal *= this.scalarAt(this.reads.metal, P, N, uv0);
    const a = this.reads.alpha;
    if (a) {
      const v = this.scalarAt(a, P, N, uv0);
      opacity *= a.slot.cutout ? (v >= a.slot.cutoff ? 1 : 0) : v;
    }
    const e = this.reads.emission;
    if (e) {
      const [cr, cg, cb] = this.colorAt(e, P, N, uv0);
      er += e.slot.tint[0] * cr * e.slot.strength;
      eg += e.slot.tint[1] * cg * e.slot.strength;
      eb += e.slot.tint[2] * cb * e.slot.strength;
    }
    const ns = this.reads.normal;
    if (ns && tri) {
      const f = slotFrame(ns, tri);
      if (f) {
        const t = this.normalAt(ns, P, N, uv0);
        const k = ns.slot.strength;
        const fu = normalize(f.u);
        const fv = normalize(f.v);
        // The frame, made orthogonal to the surface's own normal.
        const d1 = dot(fu, N);
        const tu = normalize([fu[0] - d1 * N[0], fu[1] - d1 * N[1], fu[2] - d1 * N[2]]);
        const tv = normalize(cross(N as Vec3, tu));
        const sgn = dot(cross(fu, fv), N as Vec3) >= 0 ? 1 : -1;
        const x = t[0] * k;
        const y = t[1] * k * sgn;
        const z = Math.max(t[2], 1e-3);
        // Over the program's normal when it has one that differs from the surface's: bend it.
        const bent = normalize([x * tu[0] + y * tv[0] + z * N[0], x * tu[1] + y * tv[1] + z * N[1], x * tu[2] + y * tv[2] + z * N[2]]);
        nx = bent[0] + (nx - N[0]);
        ny = bent[1] + (ny - N[1]);
        nz = bent[2] + (nz - N[2]);
      }
    }
    // Labels, in order, each over what is there by its alpha: its colour, its finish's roughness, no metal.
    for (const l of this.labels) {
      const st = labelCoords(l.frame, P, N);
      if (!st) continue;
      const [col, row] = texelOf(st[0], st[1], l.px.width, l.px.height);
      const at = (row * l.px.width + col) * 4;
      const al = l.px.rgba[at + 3] / 255;
      if (al <= 0) continue;
      r += (lin(l.px.rgba[at]) - r) * al;
      g += (lin(l.px.rgba[at + 1]) - g) * al;
      b += (lin(l.px.rgba[at + 2]) - b) * al;
      rough += (l.roughness - rough) * al;
      metal -= metal * al;
      opacity += (1 - opacity) * al;
    }
    const nl = Math.hypot(nx, ny, nz) || 1;
    into.color[0] = r;
    into.color[1] = g;
    into.color[2] = b;
    into.rough = clamp01(rough);
    into.metal = clamp01(metal);
    into.opacity = clamp01(opacity);
    into.emission[0] = er;
    into.emission[1] = eg;
    into.emission[2] = eb;
    into.normal[0] = nx / nl;
    into.normal[1] = ny / nl;
    into.normal[2] = nz / nl;
    return into;
  }

  /** The plain values (clear coat, IOR, transmission) of the program: they have no map. */
  scalars(pt: ShadingPoint): { coat: number; coatRoughness: number; ior: number; transmission: number } {
    const o = this.outputs(pt);
    return { coat: clamp01(o.coat as number), coatRoughness: clamp01(o.coatRoughness as number), ior: Math.min(3, Math.max(1, o.ior as number)), transmission: clamp01(o.transmission as number) };
  }
}

// --- The bake ---------------------------------------------------------------------------------------------------------

/** Two bytes of a map the same everywhere. */
const SAME = 0.004;

/** The material's name for the formats. */
export function materialNameOf(inst: MaterialInstance, taken: ReadonlySet<string>): string {
  const base = (inst.name ?? inst.origin ?? inst.preset ?? 'Material').toString();
  let name = base;
  for (let i = 2; taken.has(name); i++) name = `${base} ${i}`;
  return name;
}

/** The point of a texel's surface, filled into `pt`. */
function fillPoint(pt: Point, P: ArrayLike<number>, N: ArrayLike<number>, uv0: readonly [number, number], uv1: readonly [number, number], T: Vec3, B: Vec3, dT: number, dB: number): void {
  for (let i = 0; i < 3; i++) {
    pt.P[i] = P[i];
    pt.N[i] = N[i];
    pt.T[i] = T[i];
    pt.B[i] = B[i];
    pt.I[i] = N[i] * Math.cos(Math.PI / 3) + T[i] * Math.sin(Math.PI / 3);
  }
  pt.UV0[0] = uv0[0];
  pt.UV0[1] = uv0[1];
  pt.UV1[0] = uv1[0];
  pt.UV1[1] = uv1[1];
  pt.dUVdT[0] = dT;
  pt.dUVdT[1] = 0;
  pt.dUVdB[0] = 0;
  pt.dUVdB[1] = dB;
}

/** A unit tangent for a unit normal: the part's +Z laid on its plane, else +Y or +X. */
function unitTangent(n: Vec3): Vec3 {
  for (const c of [[0, 0, 1], [0, 1, 0], [1, 0, 0]] as Vec3[]) {
    const k = dot(c, n);
    const t: Vec3 = [c[0] - k * n[0], c[1] - k * n[1], c[2] - k * n[2]];
    const l = Math.hypot(t[0], t[1], t[2]);
    if (l > 0.05) return [t[0] / l, t[1] / l, t[2] / l];
  }
  return [1, 0, 0];
}

/** A material that has nothing to bake: its factors, from the values of its program at any point. */
function constants(inst: MaterialInstance, shader: Shader | null, program: Program | null): { values: OutputValues; scalars: ReturnType<Shader['scalars']> } {
  if (shader) {
    const pt = newShadingPoint();
    return { values: shader.outputs(pt), scalars: shader.scalars(pt) };
  }
  // A fabric too fine to hold in a map: its inputs, with the mean colour of its weave.
  const s = outputSetup(inst).inputs;
  const values: OutputValues = {
    baseColor: s.baseColor as [number, number, number],
    roughness: s.roughness as number,
    metallic: s.metallic as number,
    opacity: s.opacity as number,
    emission: s.emission as [number, number, number],
    emissionStrength: s.emissionStrength as number,
    normal: [0, 0, 1],
  };
  void program;
  return { values, scalars: { coat: s.coat as number, coatRoughness: s.coatRoughness as number, ior: s.ior as number, transmission: s.transmission as number } };
}

/** How many texels one thread of a fabric spans on a chunk of `areaMm2` baked at `size`: under 2.5 it would only be noise. */
export function fabricThreadTexelsOn(inst: MaterialInstance, areaMm2: number, size: number): number {
  if (inst.family !== 'FABRIC' || inst.graph) return Infinity;
  const texelMm = Math.sqrt(Math.max(areaMm2, 1e-9) / (0.6 * size * size));
  return fabricRecipe(inst.params, 0).scaleMm / texelMm;
}

/** Surface of a chunk, mm². */
export function chunkArea(c: Pick<ArChunk, 'positions' | 'indices'>): number {
  let area = 0;
  const p = c.positions;
  for (let t = 0; t < c.indices.length; t += 3) {
    const a = c.indices[t] * 3;
    const b = c.indices[t + 1] * 3;
    const d = c.indices[t + 2] * 3;
    const n = cross([p[b] - p[a], p[b + 1] - p[a + 1], p[b + 2] - p[a + 2]], [p[d] - p[a], p[d + 1] - p[a + 1], p[d + 2] - p[a + 2]]);
    area += Math.hypot(n[0], n[1], n[2]) / 2;
  }
  return area;
}

/** The factors of a material with no maps: clear coat, IOR, emission and the rest, from the values read. */
function plain(name: string, v: OutputValues, s: ReturnType<Shader['scalars']>): ArMaterial {
  const base = v.baseColor as number[];
  const em = v.emission as number[];
  const k = v.emissionStrength as number;
  return {
    name,
    baseColor: [clamp01(base[0]), clamp01(base[1]), clamp01(base[2])],
    opacity: clamp01(v.opacity as number),
    metallic: clamp01(v.metallic as number),
    roughness: clamp01(v.roughness as number),
    ior: s.ior,
    transmission: s.transmission,
    clearcoat: s.coat,
    clearcoatRoughness: s.coatRoughness,
    emissive: [Math.max(0, em[0] * k), Math.max(0, em[1] * k), Math.max(0, em[2] * k)],
    color: null,
    orm: null,
    normal: null,
    emission: null,
    emissionScale: 1,
    blend: (v.opacity as number) < 1,
  };
}

/** Fills the covered texels' neighbours with their values, `rounds` times: the border a filtered read of the map needs. */
function dilate(mask: Uint8Array, size: number, planes: { data: Float32Array; stride: number }[], rounds: number): void {
  for (let round = 0; round < rounds; round++) {
    const next = mask.slice();
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const i = y * size + x;
        if (mask[i]) continue;
        let from = -1;
        for (let dy = -1; dy <= 1 && from < 0; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            const xx = x + dx;
            const yy = y + dy;
            if (xx < 0 || yy < 0 || xx >= size || yy >= size) continue;
            if (mask[yy * size + xx]) {
              from = yy * size + xx;
              break;
            }
          }
        }
        if (from < 0) continue;
        for (const p of planes) for (let k = 0; k < p.stride; k++) p.data[i * p.stride + k] = p.data[from * p.stride + k];
        next[i] = 1;
      }
    }
    mask.set(next);
  }
}

/**
 * Bakes one chunk of a part with one material. A material with nothing to bake comes back as factors and the chunk as it
 * was; otherwise the chunk's UVs are the maps' (an unwrap's when the mesh's own cannot hold them).
 */
export async function bakeChunk(chunk: ArChunk, inst: MaterialInstance, ctx: ArBakeContext, name: string): Promise<ArBaked> {
  const program = programOf(inst, ctx.partId);
  const area = chunkArea(chunk);
  const fine = inst.family === 'FABRIC' && !inst.graph && !drawnGraph(inst, wearVariant(inst, ctx.partId)) && fabricThreadTexelsOn(inst, area, ctx.size) < 2.5;
  const textured = hasTextures(inst.textures);
  const trivial = !program || (program.code.length === 0 && !textured);
  const shader = program && !fine ? new Shader(inst, program, ctx.bounds, ctx.up) : null;
  if (fine || trivial || !shader) {
    // An imageless slot (a dropped file) is still a plain material.
    const c = constants(inst, fine ? null : shader, program);
    return { chunk, uvs: null, unwrapped: false, material: plain(name, c.values, c.scalars) };
  }

  // The UVs the maps are in.
  let work: ArChunk & { srcUvs?: Float32Array | null; srcUvs2?: Float32Array | null } = chunk;
  let uvs = chunk.uvs;
  let unwrapped = false;
  if (!uvsUsable(chunk.uvs, chunk.indices)) {
    const u = autoUnwrap(chunk, ctx.size);
    work = u;
    uvs = u.uvs;
    unwrapped = true;
  }
  const src0 = unwrapped ? ((work as ReturnType<typeof autoUnwrap>).srcUvs ?? null) : chunk.uvs;
  const src1 = unwrapped ? ((work as ReturnType<typeof autoUnwrap>).srcUvs2 ?? null) : chunk.uvs2;
  const size = ctx.size;
  const n = size * size;
  const owner = new Int32Array(n).fill(-1);
  const tris = work.indices.length / 3;
  const uv = uvs!;
  // Which triangle each texel centre is in.
  for (let t = 0; t < tris; t++) {
    const a = work.indices[3 * t] * 2;
    const b = work.indices[3 * t + 1] * 2;
    const c = work.indices[3 * t + 2] * 2;
    const ax = uv[a] * size;
    const ay = (1 - uv[a + 1]) * size;
    const bx = uv[b] * size;
    const by = (1 - uv[b + 1]) * size;
    const cx = uv[c] * size;
    const cy = (1 - uv[c + 1]) * size;
    const det = (bx - ax) * (cy - ay) - (cx - ax) * (by - ay);
    if (Math.abs(det) < 1e-12) continue;
    const x0 = Math.max(0, Math.floor(Math.min(ax, bx, cx)));
    const x1 = Math.min(size - 1, Math.ceil(Math.max(ax, bx, cx)));
    const y0 = Math.max(0, Math.floor(Math.min(ay, by, cy)));
    const y1 = Math.min(size - 1, Math.ceil(Math.max(ay, by, cy)));
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const px = x + 0.5 - ax;
        const py = y + 0.5 - ay;
        const l1 = (px * (cy - ay) - (cx - ax) * py) / det;
        const l2 = ((bx - ax) * py - px * (by - ay)) / det;
        if (l1 < -1e-6 || l2 < -1e-6 || 1 - l1 - l2 < -1e-6) continue;
        owner[y * size + x] = t;
      }
    }
  }

  const col = new Float32Array(n * 3);
  const rgh = new Float32Array(n);
  const met = new Float32Array(n);
  const opa = new Float32Array(n).fill(1);
  const emi = new Float32Array(n * 3);
  const nrm = new Float32Array(n * 3);
  const pt = newShadingPoint();
  const sample: Sample = { color: [0, 0, 0], rough: 0, metal: 0, opacity: 1, emission: [0, 0, 0], normal: [0, 0, 1] };
  const P = work.positions;
  const Nn = work.normals;
  const ix = work.indices;
  let lastTri = -1;
  let frame: { tu: Vec3; tv: Vec3; eu: Vec3; ev: Vec3; dT: number; dB: number; corners: { p: number[][]; n: number[]; uv: number[][] } } | null = null;
  const triFrame = (t: number): NonNullable<typeof frame> => {
    const i0 = ix[3 * t];
    const i1 = ix[3 * t + 1];
    const i2 = ix[3 * t + 2];
    const corner = (i: number) => [P[i * 3], P[i * 3 + 1], P[i * 3 + 2]];
    const p = [corner(i0), corner(i1), corner(i2)];
    const e1 = [p[1][0] - p[0][0], p[1][1] - p[0][1], p[1][2] - p[0][2]];
    const e2 = [p[2][0] - p[0][0], p[2][1] - p[0][1], p[2][2] - p[0][2]];
    const fn = cross(e1, e2);
    const l = Math.hypot(fn[0], fn[1], fn[2]);
    const face: Vec3 = l > 0 ? [fn[0] / l, fn[1] / l, fn[2] / l] : [0, 0, 1];
    const uvs3 = [i0, i1, i2].map((i) => [uv[i * 2], uv[i * 2 + 1]]);
    const f = frameOf(p, uvs3);
    const nrmAt = (i: number): Vec3 => [Nn[i * 3], Nn[i * 3 + 1], Nn[i * 3 + 2]];
    const mid = normalize([nrmAt(i0)[0] + nrmAt(i1)[0] + nrmAt(i2)[0], nrmAt(i0)[1] + nrmAt(i1)[1] + nrmAt(i2)[1], nrmAt(i0)[2] + nrmAt(i1)[2] + nrmAt(i2)[2]]);
    const tu = f ? normalize(f.u) : unitTangent(mid);
    const tvRaw = f ? normalize(f.v) : normalize(cross(mid, tu));
    // The frame the exported normal map is in: orthonormal about the smooth normal.
    const k = dot(tu, mid);
    const eu = normalize([tu[0] - k * mid[0], tu[1] - k * mid[1], tu[2] - k * mid[2]]);
    const k2 = dot(tvRaw, mid);
    const k3 = dot(tvRaw, eu);
    const ev = normalize([tvRaw[0] - k2 * mid[0] - k3 * eu[0], tvRaw[1] - k2 * mid[1] - k3 * eu[1], tvRaw[2] - k2 * mid[2] - k3 * eu[2]]);
    const srcUv = [i0, i1, i2].map((i) => [src0 ? src0[i * 2] : 0, src0 ? src0[i * 2 + 1] : 0]);
    return {
      tu,
      tv: tvRaw,
      eu,
      ev,
      dT: f ? 1 / Math.max(Math.hypot(f.u[0], f.u[1], f.u[2]), 1e-9) : 0,
      dB: f ? 1 / Math.max(Math.hypot(f.v[0], f.v[1], f.v[2]), 1e-9) : 0,
      corners: { p, n: face, uv: srcUv },
    };
  };
  const nP = [0, 0, 0];
  const nN = [0, 0, 0];
  for (let y = 0; y < size; y++) {
    if (ctx.tick && y % 16 === 15) await ctx.tick();
    for (let x = 0; x < size; x++) {
      const i = y * size + x;
      const t = owner[i];
      if (t < 0) continue;
      if (t !== lastTri) {
        frame = triFrame(t);
        lastTri = t;
      }
      const f = frame!;
      const i0 = ix[3 * t];
      const i1 = ix[3 * t + 1];
      const i2 = ix[3 * t + 2];
      const ax = uv[i0 * 2] * size;
      const ay = (1 - uv[i0 * 2 + 1]) * size;
      const bx = uv[i1 * 2] * size;
      const by = (1 - uv[i1 * 2 + 1]) * size;
      const cx = uv[i2 * 2] * size;
      const cy = (1 - uv[i2 * 2 + 1]) * size;
      const det = (bx - ax) * (cy - ay) - (cx - ax) * (by - ay);
      const px = x + 0.5 - ax;
      const py = y + 0.5 - ay;
      let l1 = (px * (cy - ay) - (cx - ax) * py) / det;
      let l2 = ((bx - ax) * py - px * (by - ay)) / det;
      // A texel centre a hair outside its triangle (a rounding at an edge) counts on the edge.
      l1 = Math.min(1, Math.max(0, l1));
      l2 = Math.min(1 - l1, Math.max(0, l2));
      const l0 = 1 - l1 - l2;
      for (let k = 0; k < 3; k++) {
        nP[k] = P[i0 * 3 + k] * l0 + P[i1 * 3 + k] * l1 + P[i2 * 3 + k] * l2;
        nN[k] = Nn[i0 * 3 + k] * l0 + Nn[i1 * 3 + k] * l1 + Nn[i2 * 3 + k] * l2;
      }
      const nl = Math.hypot(nN[0], nN[1], nN[2]) || 1;
      nN[0] /= nl;
      nN[1] /= nl;
      nN[2] /= nl;
      const s0: [number, number] = src0 ? [src0[i0 * 2] * l0 + src0[i1 * 2] * l1 + src0[i2 * 2] * l2, src0[i0 * 2 + 1] * l0 + src0[i1 * 2 + 1] * l1 + src0[i2 * 2 + 1] * l2] : [0, 0];
      const s1: [number, number] = src1 ? [src1[i0 * 2] * l0 + src1[i1 * 2] * l1 + src1[i2 * 2] * l2, src1[i0 * 2 + 1] * l0 + src1[i1 * 2 + 1] * l1 + src1[i2 * 2 + 1] * l2] : s0;
      fillPoint(pt, nP, nN, s0, s1, f.eu, f.ev, f.dT, f.dB);
      shader.sample(pt, f.corners, sample);
      col.set(sample.color, i * 3);
      rgh[i] = sample.rough;
      met[i] = sample.metal;
      opa[i] = sample.opacity;
      emi.set(sample.emission, i * 3);
      // The normal in the maps' frame: (along u, along v, along the surface).
      const sx = sample.normal[0];
      const sy = sample.normal[1];
      const sz = sample.normal[2];
      nrm[i * 3] = sx * f.eu[0] + sy * f.eu[1] + sz * f.eu[2];
      nrm[i * 3 + 1] = sx * f.ev[0] + sy * f.ev[1] + sz * f.ev[2];
      nrm[i * 3 + 2] = sx * nN[0] + sy * nN[1] + sz * nN[2];
    }
  }

  // The border.
  const mask = new Uint8Array(n);
  for (let i = 0; i < n; i++) mask[i] = owner[i] >= 0 ? 1 : 0;
  dilate(mask, size, [{ data: col, stride: 3 }, { data: rgh, stride: 1 }, { data: met, stride: 1 }, { data: opa, stride: 1 }, { data: emi, stride: 3 }, { data: nrm, stride: 3 }], 3);

  // Which maps vary; the others are the factors they have.
  const range = (data: Float32Array, stride: number, k: number): { min: number; max: number; mean: number } => {
    let lo = Infinity;
    let hi = -Infinity;
    let sum = 0;
    let cnt = 0;
    for (let i = 0; i < n; i++) {
      if (!mask[i]) continue;
      const v = data[i * stride + k];
      if (v < lo) lo = v;
      if (v > hi) hi = v;
      sum += v;
      cnt++;
    }
    return cnt ? { min: lo, max: hi, mean: sum / cnt } : { min: 0, max: 0, mean: 0 };
  };
  const varies = (data: Float32Array, stride: number, ks: number[]): boolean => ks.some((k) => {
    const r = range(data, stride, k);
    return r.max - r.min > SAME;
  });
  const mean3 = (data: Float32Array): Vec3 => [range(data, 3, 0).mean, range(data, 3, 1).mean, range(data, 3, 2).mean];
  const colorVaries = varies(col, 3, [0, 1, 2]);
  const roughVaries = varies(rgh, 1, [0]);
  const metalVaries = varies(met, 1, [0]);
  const opacityVaries = varies(opa, 1, [0]);
  const emissionVaries = varies(emi, 3, [0, 1, 2]);
  const normalVaries = range(nrm, 3, 0).max - range(nrm, 3, 0).min > SAME || range(nrm, 3, 1).max - range(nrm, 3, 1).min > SAME;

  const pt0 = newShadingPoint();
  const sc = shader.scalars(pt0);
  const meanColor = mean3(col);
  const meanEmission = mean3(emi);
  const m: ArMaterial = {
    name,
    baseColor: [clamp01(meanColor[0]), clamp01(meanColor[1]), clamp01(meanColor[2])],
    opacity: clamp01(range(opa, 1, 0).mean),
    metallic: clamp01(range(met, 1, 0).mean),
    roughness: clamp01(range(rgh, 1, 0).mean),
    ior: sc.ior,
    transmission: sc.transmission,
    clearcoat: sc.coat,
    clearcoatRoughness: sc.coatRoughness,
    emissive: [Math.max(0, meanEmission[0]), Math.max(0, meanEmission[1]), Math.max(0, meanEmission[2])],
    color: null,
    orm: null,
    normal: null,
    emission: null,
    emissionScale: 1,
    blend: opacityVaries || range(opa, 1, 0).min < 1 - SAME,
  };
  if (colorVaries || opacityVaries) {
    const rgba = new Uint8Array(n * 4);
    for (let i = 0; i < n; i++) {
      rgba[i * 4] = srgbByte(col[i * 3]);
      rgba[i * 4 + 1] = srgbByte(col[i * 3 + 1]);
      rgba[i * 4 + 2] = srgbByte(col[i * 3 + 2]);
      rgba[i * 4 + 3] = opacityVaries ? byte(opa[i]) : 255;
    }
    m.color = { width: size, height: size, rgba };
  }
  if (roughVaries || metalVaries) {
    const rgba = new Uint8Array(n * 4);
    for (let i = 0; i < n; i++) {
      rgba[i * 4] = 255;
      rgba[i * 4 + 1] = byte(rgh[i]);
      rgba[i * 4 + 2] = byte(met[i]);
      rgba[i * 4 + 3] = 255;
    }
    m.orm = { width: size, height: size, rgba };
  }
  if (normalVaries) {
    const rgba = new Uint8Array(n * 4);
    for (let i = 0; i < n; i++) {
      const x = nrm[i * 3];
      const y = nrm[i * 3 + 1];
      const z = Math.max(nrm[i * 3 + 2], 0);
      const l = Math.hypot(x, y, z) || 1;
      rgba[i * 4] = byte(0.5 + x / l / 2);
      rgba[i * 4 + 1] = byte(0.5 + y / l / 2);
      rgba[i * 4 + 2] = byte(0.5 + z / l / 2);
      rgba[i * 4 + 3] = 255;
    }
    m.normal = { width: size, height: size, rgba };
  }
  if (emissionVaries) {
    let top = 0;
    for (let i = 0; i < n; i++) if (mask[i]) top = Math.max(top, emi[i * 3], emi[i * 3 + 1], emi[i * 3 + 2]);
    top = Math.max(top, 1e-6);
    const rgba = new Uint8Array(n * 4);
    for (let i = 0; i < n; i++) {
      rgba[i * 4] = srgbByte(emi[i * 3] / top);
      rgba[i * 4 + 1] = srgbByte(emi[i * 3 + 1] / top);
      rgba[i * 4 + 2] = srgbByte(emi[i * 3 + 2] / top);
      rgba[i * 4 + 3] = 255;
    }
    m.emission = { width: size, height: size, rgba };
    m.emissionScale = top;
  }
  const hasMap = m.color || m.orm || m.normal || m.emission;
  const out: ArBaked = { chunk: unwrapped ? { positions: work.positions, normals: work.normals, indices: work.indices, uvs: uvs, uvs2: work.uvs2 } : chunk, uvs: hasMap ? uvs : null, unwrapped: unwrapped && !!hasMap, material: m };
  // An unwrap that no map used leaves the geometry as it was.
  if (!hasMap) out.chunk = chunk;
  return out;
}

/** What the Shader found it could not read, for the notes of a bake: how many slots had no pixels, how many were height maps. */
export function textureProblems(inst: MaterialInstance, partId: string, bounds: Box): { missing: number; heightMaps: number } {
  const program = programOf(inst, partId);
  if (!program) return { missing: 0, heightMaps: 0 };
  const s = new Shader(inst, program, bounds, null);
  return { missing: s.missing, heightMaps: s.heightMaps };
}
