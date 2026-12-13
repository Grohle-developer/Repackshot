// Y4: the scene as the AR exports hold it (USDZ and glTF binary). Pure: no DOM; io/ar-export.ts writes the formats.
//
// What goes out: the visible parts (or the selection), each in world space, in metres at the product's real size
// (the project is in millimetres), Y up (the project is Z up: (x, y, z) mm becomes (x, z, -y) / 1000 m, a turn, so
// the winding and the handedness stay), with its normals and UVs, its name, and its material baked (core/ar-bake.ts).
// A part whose triangles carry several materials (faces assigned by hand) goes out as one mesh per material.
//
// What stays behind is listed before the export (`arNotes`) and again in the result: the formats have no place for it.

import { paintedState } from './paint-graph';
import { materialPreset } from '../data/materials';
import { applyVariant, variantById } from './variants';
import { bakeChunk, chunkArea, fabricThreadTexelsOn, programOf, textureProblems, type ArBaked, type ArChunk, type ArMaterial } from './ar-bake';
import { defaultInstance, type MaterialInstance } from './materials';
import { getMesh } from './meshes';
import { cross, mat4Invert, normalize, transformDirection, transformPoint, type Mat4, type Vec3 } from './math';
import { allParts, effectiveVisible, isSetPiece, partsUnder, worldMatrix, type NodeId, type SceneNode } from './scene';
import type { ProjectState } from './store';

// --- The options ---------------------------------------------------------------------------------------------

export type ArFormat = 'USDZ' | 'GLB';
export const AR_FORMATS: readonly ArFormat[] = ['USDZ', 'GLB'];
export const AR_TEXTURE_SIZES = [512, 1024, 2048] as const;
export type ArTextureSize = (typeof AR_TEXTURE_SIZES)[number];

export interface ArOptions {
  format: ArFormat;
  /** Every visible part, or only the selected ones that are visible. */
  parts: 'VISIBLE' | 'SELECTION';
  /** A variant of the product to export (its materials and what it shows), or null for the scene as it is. */
  variant: string | null;
  /** Side of the baked maps, texels. */
  textureSize: ArTextureSize;
  /** A matte floor under the product. */
  floor: boolean;
}

export function defaultArOptions(format: ArFormat): ArOptions {
  return { format, parts: 'VISIBLE', variant: null, textureSize: 1024, floor: false };
}

/** Metres in a millimetre: the project's unit to the formats'. */
export const MM_TO_M = 0.001;

// --- What is left behind ---------------------------------------------------------------------------------------

/** What the formats cannot hold (or hold only in part), one code each (`ar.note.*` in the interface). */
export type ArNoteCode = 'environment' | 'glass' | 'scatter' | 'dispersion' | 'anisotropy' | 'geometryMasks' | 'bevel' | 'heightMaps' | 'missingImages' | 'fineFabric';
/** The order the list is shown in. */
export const AR_NOTE_ORDER: readonly ArNoteCode[] = ['glass', 'scatter', 'dispersion', 'anisotropy', 'geometryMasks', 'bevel', 'heightMaps', 'fineFabric', 'missingImages', 'environment'];

// --- Which parts, which materials ------------------------------------------------------------------------------

/** The project with the chosen variant applied (the same state for none), and what is painted on the parts laid over their materials (E7c). */
export function arState(state: ProjectState, opts: Pick<ArOptions, 'variant'>): ProjectState {
  const v = opts.variant ? variantById(state, opts.variant) : undefined;
  return paintedState(v ? applyVariant(state, v) : state);
}

/** The parts that go out: visible, with geometry, not the decoration of a set; all, or the selection's. */
export function arParts(state: ProjectState, opts: Pick<ArOptions, 'parts'>): NodeId[] {
  const ids = opts.parts === 'SELECTION' ? partsUnder(state, state.selection.ids.filter((id) => state.scene.nodes[id])) : allParts(state);
  return ids.filter((id) => {
    const n = state.scene.nodes[id];
    return n && !isSetPiece(n) && n.mesh && getMesh(n.mesh.id) && effectiveVisible(state, id);
  });
}

/** One run of triangles of a part with one material. */
export interface ArSegment {
  part: NodeId;
  node: SceneNode;
  /** The triangles, or null for all of the part's. */
  tris: number[] | null;
  materialId: string | null;
  material: MaterialInstance;
  /** Display name: the part's, and for the second material and later `Part 2`... */
  name: string;
}

/** The part's triangles grouped by material, in the order the materials first appear. */
export function arSegments(state: ProjectState, part: NodeId): ArSegment[] {
  const node = state.scene.nodes[part];
  const mesh = node.mesh ? getMesh(node.mesh.id) : undefined;
  if (!mesh) return [];
  const fallback = defaultInstance('ar-default', state.scene.partSizeMm);
  const instOf = (id: string | null | undefined): MaterialInstance => (id ? (state.materials[id] ?? fallback) : fallback);
  const faces = node.faceMaterials ?? [];
  if (faces.length === 0) return [{ part, node, tris: null, materialId: node.material ?? null, material: instOf(node.material), name: node.name }];
  const total = mesh.indices.length / 3;
  const of = new Array<string | null>(total).fill(node.material ?? null);
  for (const f of faces) for (let t = f.start; t < Math.min(total, f.start + f.count); t++) of[t] = f.material;
  const groups = new Map<string | null, number[]>();
  for (let t = 0; t < total; t++) {
    const g = groups.get(of[t]);
    if (g) g.push(t);
    else groups.set(of[t], [t]);
  }
  return [...groups.entries()].map(([id, tris], i) => ({ part, node, tris, materialId: id, material: instOf(id), name: i === 0 ? node.name : `${node.name} ${i + 1}` }));
}

/** The chunk of a part's mesh for a run of triangles, its vertices renumbered. */
export function chunkOf(part: SceneNode, tris: readonly number[] | null): ArChunk {
  const mesh = getMesh(part.mesh!.id)!;
  if (!tris) return { positions: mesh.positions, normals: mesh.normals, indices: mesh.indices, uvs: mesh.uvs ?? null, uvs2: mesh.uvs2 ?? null };
  const map = new Map<number, number>();
  const order: number[] = [];
  const indices = new Uint32Array(tris.length * 3);
  tris.forEach((t, k) => {
    for (let v = 0; v < 3; v++) {
      const src = mesh.indices[3 * t + v];
      let dst = map.get(src);
      if (dst === undefined) {
        dst = order.length;
        map.set(src, dst);
        order.push(src);
      }
      indices[3 * k + v] = dst;
    }
  });
  const pick = (a: Float32Array, per: number): Float32Array => {
    const out = new Float32Array(order.length * per);
    order.forEach((src, i) => out.set(a.subarray(src * per, src * per + per), i * per));
    return out;
  };
  return { positions: pick(mesh.positions, 3), normals: pick(mesh.normals, 3), indices, uvs: mesh.uvs ? pick(mesh.uvs, 2) : null, uvs2: mesh.uvs2 ? pick(mesh.uvs2, 2) : null };
}

// --- Notes ------------------------------------------------------------------------------------------------------------

export interface ArNote {
  code: ArNoteCode;
  /** How many materials the note is about (the list says "3 materials" where it counts). */
  count: number;
}

const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

/** What the formats leave out of the scene as the options choose it. */
export function arNotes(source: ProjectState, opts: ArOptions): ArNote[] {
  const state = arState(source, opts);
  const hit = new Map<ArNoteCode, Set<string>>();
  const add = (code: ArNoteCode, key: string) => {
    let s = hit.get(code);
    if (!s) hit.set(code, (s = new Set()));
    s.add(key);
  };
  for (const part of arParts(state, opts)) {
    for (const seg of arSegments(state, part)) {
      const m = seg.material;
      const key = seg.materialId ?? 'default';
      if (m.family === 'GLASS') add('glass', key);
      if (num(m.params.scatterMm) > 0 || num(m.params.subsurface) > 0) add('scatter', key);
      if (num(m.params.abbe) > 0) add('dispersion', key);
      if (num(m.params.anisotropic) > 0 || m.family === 'WOOD' || m.family === 'FABRIC') add('anisotropy', key);
      if (m.bevelRadiusMm > 0) add('bevel', key);
      const program = programOf(m, part);
      if (program && (program.uses.curvature || program.uses.surroundings)) add('geometryMasks', key);
      const bounds = seg.node.mesh!.bounds;
      const problems = textureProblems(m, part, bounds);
      if (problems.heightMaps > 0) add('heightMaps', key);
      if (problems.missing > 0) add('missingImages', key);
      if (m.family === 'FABRIC' && !m.graph && fabricThreadTexelsOn(m, chunkArea(chunkOf(seg.node, seg.tris)), opts.textureSize) < 2.5) add('fineFabric', key);
    }
  }
  const out: ArNote[] = [];
  for (const code of AR_NOTE_ORDER) {
    if (code === 'environment') out.push({ code, count: 0 });
    else if (hit.has(code)) out.push({ code, count: hit.get(code)!.size });
  }
  return out;
}

// --- The scene ------------------------------------------------------------------------------------------------------

/** One mesh of the export: world space, metres, Y up. */
export interface ArPrim {
  /** The part's name (made unique); the writers turn it into an identifier where the format needs one. */
  name: string;
  positions: Float32Array;
  normals: Float32Array;
  /** The UVs the material's maps are in (v up), or the mesh's own for a plain material that has them; null: none. */
  uvs: Float32Array | null;
  indices: Uint32Array;
  /** Index in `ArScene.materials`. */
  material: number;
}

export interface ArScene {
  /** The product's name: the file's, and the root prim's. */
  name: string;
  prims: ArPrim[];
  materials: ArMaterial[];
  notes: ArNote[];
}

export interface ArHooks {
  /** Between parts and every few rows of a bake: lets the interface paint (a progress line). */
  tick?: () => Promise<void>;
  /** `done` of `total` meshes baked. */
  progress?: (done: number, total: number) => void;
}

/** A name not in `taken` (adds ` 2`, ` 3`... as the tree panel does). */
function freeName(base: string, taken: Set<string>): string {
  let name = base || 'Part';
  for (let i = 2; taken.has(name.toLowerCase()); i++) name = `${base || 'Part'} ${i}`;
  taken.add(name.toLowerCase());
  return name;
}

/** The scene's vertical in a part's space (unit), as the engine's files give it to a graph that reads it. */
function verticalIn(world: Mat4): Vec3 | null {
  const v = normalize(transformDirection(mat4Invert(world), [0, 0, 1]));
  const r = v.map((x) => Math.round(x * 1000) / 1000 + 0) as Vec3;
  return !r.every(Number.isFinite) || (r[0] === 0 && r[1] === 0 && r[2] > 0) ? null : r;
}

/** A part's mesh in world space, metres, Y up; the winding turned when the transform mirrors. */
export function toWorld(chunk: ArChunk, world: Mat4): { positions: Float32Array; normals: Float32Array; indices: Uint32Array } {
  const n = chunk.positions.length / 3;
  const positions = new Float32Array(n * 3);
  const normals = new Float32Array(n * 3);
  const inv = mat4Invert(world);
  // Normals go out with the inverse transpose, so a part scaled unevenly keeps them true.
  for (let i = 0; i < n; i++) {
    const p = transformPoint(world, [chunk.positions[i * 3], chunk.positions[i * 3 + 1], chunk.positions[i * 3 + 2]]);
    positions[i * 3] = p[0] * MM_TO_M;
    positions[i * 3 + 1] = p[2] * MM_TO_M;
    positions[i * 3 + 2] = -p[1] * MM_TO_M;
    const x = chunk.normals[i * 3];
    const y = chunk.normals[i * 3 + 1];
    const z = chunk.normals[i * 3 + 2];
    const q = normalize([inv[0] * x + inv[1] * y + inv[2] * z, inv[4] * x + inv[5] * y + inv[6] * z, inv[8] * x + inv[9] * y + inv[10] * z]);
    normals[i * 3] = q[0];
    normals[i * 3 + 1] = q[2];
    normals[i * 3 + 2] = -q[1];
  }
  // The sign of the determinant of the linear part: a mirror turns the triangles inside out.
  const c0: Vec3 = [world[0], world[1], world[2]];
  const c1: Vec3 = [world[4], world[5], world[6]];
  const c2: Vec3 = [world[8], world[9], world[10]];
  const det = cross(c0, c1)[0] * c2[0] + cross(c0, c1)[1] * c2[1] + cross(c0, c1)[2] * c2[2];
  const indices = new Uint32Array(chunk.indices);
  if (det < 0) for (let t = 0; t < indices.length; t += 3) [indices[t + 1], indices[t + 2]] = [indices[t + 2], indices[t + 1]];
  return { positions, normals, indices };
}

/** The matte floor under a product: a square sheet 2.5 times the footprint, at the lowest point of the parts. */
function floorPrim(prims: ArPrim[], materials: ArMaterial[], taken: Set<string>): void {
  let lo: Vec3 = [Infinity, Infinity, Infinity];
  let hi: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (const p of prims) {
    for (let i = 0; i < p.positions.length; i += 3) {
      for (let k = 0; k < 3; k++) {
        lo[k] = Math.min(lo[k], p.positions[i + k]);
        hi[k] = Math.max(hi[k], p.positions[i + k]);
      }
    }
  }
  if (!Number.isFinite(lo[0])) return;
  const cx = (lo[0] + hi[0]) / 2;
  const cz = (lo[2] + hi[2]) / 2;
  const half = Math.max(hi[0] - lo[0], hi[2] - lo[2], 0.01) * 1.25;
  const y = lo[1];
  const positions = new Float32Array([cx - half, y, cz - half, cx + half, y, cz - half, cx + half, y, cz + half, cx - half, y, cz + half]);
  const normals = new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0]);
  // Counter-clockwise seen from above (+Y).
  const indices = new Uint32Array([0, 2, 1, 0, 3, 2]);
  materials.push({
    name: 'Floor',
    baseColor: [0.6, 0.6, 0.6],
    opacity: 1,
    metallic: 0,
    roughness: 0.7,
    ior: 1.5,
    transmission: 0,
    clearcoat: 0,
    clearcoatRoughness: 0,
    emissive: [0, 0, 0],
    color: null,
    orm: null,
    normal: null,
    emission: null,
    emissionScale: 1,
    blend: false,
  });
  prims.push({ name: freeName('Floor', taken), positions, normals, uvs: null, indices, material: materials.length - 1 });
}

/** A finished export: the file and what the sheet should say of it. */
export interface ArResult {
  blob: Blob;
  /** Without the folder: `name.usdz` or `name.glb`. */
  fileName: string;
  /** What the formats could not hold. */
  notes: ArNote[];
  parts: number;
  triangles: number;
}

/** The scene of the options, baked. */
export async function buildArScene(source: ProjectState, opts: ArOptions, hooks: ArHooks = {}): Promise<ArScene> {
  const state = arState(source, opts);
  const parts = arParts(state, opts);
  const plan = parts.flatMap((p) => arSegments(state, p));
  const prims: ArPrim[] = [];
  const materials: ArMaterial[] = [];
  const shared = new Map<string, number>();
  const taken = new Set<string>();
  const takenMaterials = new Set<string>();
  const worlds = new Map<NodeId, Mat4>();
  let done = 0;
  for (const seg of plan) {
    const world = worldMatrix(state, seg.part, worlds);
    const chunk = chunkOf(seg.node, seg.tris);
    const label = seg.material.name ?? (seg.material.origin ? (materialPreset(seg.material.origin)?.label.en ?? seg.material.origin) : 'Material');
    let name = label;
    for (let i = 2; takenMaterials.has(name.toLowerCase()); i++) name = `${label} ${i}`;
    const baked: ArBaked = await bakeChunk(chunk, seg.material, { partId: seg.part, bounds: seg.node.mesh!.bounds, up: verticalIn(world), size: opts.textureSize, ...(hooks.tick ? { tick: hooks.tick } : {}) }, name);
    // A material with no maps is one for every part that has it; one with maps is the part's own.
    const key = `${seg.materialId ?? 'default'}`;
    const maps = baked.material.color || baked.material.orm || baked.material.normal || baked.material.emission;
    let index = maps ? undefined : shared.get(key);
    if (index === undefined) {
      takenMaterials.add(name.toLowerCase());
      materials.push(baked.material);
      index = materials.length - 1;
      if (!maps) shared.set(key, index);
    }
    const w = toWorld(baked.chunk, world);
    // The UVs go only where a map reads them.
    const uvs = baked.uvs;
    prims.push({ name: freeName(seg.name, taken), positions: w.positions, normals: w.normals, uvs, indices: w.indices, material: index });
    hooks.progress?.(++done, plan.length);
    if (hooks.tick) await hooks.tick();
  }
  if (opts.floor) floorPrim(prims, materials, taken);
  return { name: state.meta.name || 'Product', prims, materials, notes: arNotes(source, opts) };
}
