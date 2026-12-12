// G12: the effects of a scene as the engine prepares them for the card: the solids the section view caps, the meshes of the
// weather (the drops' caps, the drops in the air, the dust's grains) and the evaluated particles of the ambient effects.
// That is the engine's own work (rt-core `gpu_effects::gpu_effects_block`: the particles' evaluation, the weather's meshing
// and the solids' welding are what the CPU's pictures are made of), so the card does not repeat it: the page's rt.wasm reads
// the scene once, hands the numbers over, and the shader (wgsl.ts) traces them. A scene with none of it needs none.

/** The exports of rt.wasm this needs. */
export interface RtEffectsExports {
  memory: WebAssembly.Memory;
  rt_alloc(len: number): number;
  rt_free(ptr: number, len: number): void;
  rt_scene_load(ptr: number, len: number): number;
  rt_scene_free(handle: number): number;
  rt_scene_effects_gpu_len(handle: number): number;
  rt_scene_effects_gpu_copy(handle: number, ptr: number): number;
}

/** True when this build of the module prepares the effects for the card. */
export function hasEffectsGpuExport(rt: object): rt is RtEffectsExports {
  const e = rt as Partial<RtEffectsExports>;
  return typeof e.rt_scene_effects_gpu_len === 'function' && typeof e.rt_scene_effects_gpu_copy === 'function' && typeof e.rt_scene_load === 'function';
}

/** The scene's own fields that make the engine's block necessary: ambient effects, drops (on the parts or in the air), grains of dust, a section that caps. */
export function wantsEffectsBlock(s: { effects?: unknown[]; wetParts?: unknown[]; wetFalling?: unknown[]; section?: { cap?: boolean } | null }): boolean {
  return !!(s.effects && s.effects.length > 0) || !!(s.wetParts && s.wetParts.length > 0) || !!(s.wetFalling && s.wetFalling.length > 0) || !!s.section?.cap;
}

/** `rt-core/src/gpu_effects.rs`: the block's header and the sets' headers, in words. */
export const FX_HEADER = 8;
export const FX_SET_HEADER = 20;
export const FX_PARTICLE_WORDS = 12;
export const FX_VERSION = 1;

/** A mesh of the weather, in world space. */
export interface FxMesh {
  /** 0: the drops' caps and the drops in the air (water); 1: the dust's grains. */
  kind: number;
  material: { kind: number; baseColor: number[]; metallic: number; roughness: number; ior: number; transmission: number; coat: number; coatRoughness: number; opacity: number; flags: number };
  positions: Float32Array;
  normals: Float32Array;
  indices: Uint32Array;
}

/** The particles of one ambient effect, as the engine evaluated them. */
export interface FxSet {
  material: number;
  /** `rt_sim::FLAG_*`: camera 1, reflections 2, shadows 4. */
  flags: number;
  count: number;
  clear: boolean;
  widened: boolean;
  hasDiscs: boolean;
  allDiscs: boolean;
  tinted: boolean;
  forward: boolean;
  tip: number;
  cameraPad: number;
  forwardShare: number;
  forwardG: number;
  /** The camera's footprint: where its rays start, the width of a pixel per unit of distance, and at any distance. */
  origin: [number, number, number];
  perDistance: number;
  constant: number;
  /** Per particle ([`FX_PARTICLE_WORDS`] words each): centre, radius, axis, shape (0 sphere, 1 disc, 2 capsule, 3 drop), tint, id. */
  words: Uint32Array;
  floats: Float32Array;
}

/** What the engine prepared of a scene's effects. */
export interface GpuEffects {
  /** Says what the block was made of (the file's hash): equal keys, equal geometry. */
  key: string;
  /** Per file instance: 0 not capped, 1 a closed solid wound outward, 2 inward. Empty without a section. */
  caps: Uint8Array;
  section: boolean;
  meshes: FxMesh[];
  sets: FxSet[];
  /** G14: who owns the weather's meshes' triangles, for the part and material passes (null: the block has none). */
  owners: FxOwners | null;
}

/** G14: `Scene::pass_instance` as the engine's block gives it (rt-core `gpu_effects::push_owners`). */
export interface FxOwners {
  /** The drops' meshes: how many caps, the triangles of each, the triangles of a drop in the air, and the instance each lies on or left (`NO_INSTANCE`: none). */
  caps: { caps: number; capTriangles: number; sphereTriangles: number; owners: Uint32Array } | null;
  /** The dust's grains: the triangles of each, and the instance each lies on. */
  motes: { triangles: number; owners: Uint32Array } | null;
}

/** `weather::NO_INSTANCE`. */
export const NO_INSTANCE = 0xffffffff;

/** G14 (`Scene::pass_instance`): the instance the part and material passes name for a hit on triangle `triangle` of instance `instance`, given where the weather's meshes are among the instances (`plan`). */
export function passInstance(owners: FxOwners | null, plan: { caps: number; motes: number } | undefined, instance: number, triangle: number): number {
  if (!owners || !plan) return instance;
  if (instance === plan.motes && owners.motes) {
    const owner = owners.motes.owners[Math.floor(triangle / owners.motes.triangles)];
    return owner === undefined ? instance : owner;
  }
  const c = owners.caps;
  if (instance !== plan.caps || !c) return instance;
  const per = Math.max(1, c.capTriangles);
  const inCaps = c.caps * per;
  const k = triangle < inCaps ? Math.floor(triangle / per) : c.caps + Math.floor((triangle - inCaps) / c.sphereTriangles);
  const owner = c.owners[k];
  return owner !== undefined && owner !== NO_INSTANCE ? owner : instance;
}

/** G14: the owners at the end of the block, when its header says where they start. */
function parseOwners(block: Uint32Array): FxOwners | null {
  const at = block[5];
  if (at === 0 || at + 8 > block.length) return null;
  let o = at;
  const caps = block[o] === 1 ? { caps: block[o + 1], capTriangles: block[o + 2], sphereTriangles: block[o + 3], owners: block.slice(o + 5, o + 5 + block[o + 4]) } : null;
  o += 5 + block[o + 4];
  const motes = block[o] === 1 ? { triangles: block[o + 1], owners: block.slice(o + 3, o + 3 + block[o + 2]) } : null;
  return { caps, motes };
}

/** The parts of the engine's block (`rt_scene_effects_gpu`); null when it is not one this reader knows. */
export function parseEffects(block: Uint32Array, key: string): GpuEffects | null {
  if (block.length < FX_HEADER || block[0] !== FX_VERSION) return null;
  const f = new Float32Array(block.buffer, block.byteOffset, block.length);
  const files = block[1];
  const [meshCount, setCount] = [block[2], block[3]];
  let at = FX_HEADER;
  const caps = Uint8Array.from(block.subarray(at, at + files));
  at += files;
  const meshes: FxMesh[] = [];
  for (let k = 0; k < meshCount; k++) {
    const kind = block[at++];
    const m = f.subarray(at + 1, at + 11);
    const material = { kind: block[at], baseColor: [m[0], m[1], m[2]], metallic: m[3], roughness: m[4], ior: m[5], transmission: m[6], coat: m[7], coatRoughness: m[8], opacity: m[9], flags: block[at + 11] };
    at += 12;
    const [vertices, hasNormals, indices] = [block[at], block[at + 1], block[at + 2]];
    at += 3;
    const positions = f.slice(at, at + vertices * 3);
    at += vertices * 3;
    const normals = hasNormals ? f.slice(at, at + vertices * 3) : new Float32Array(0);
    at += hasNormals ? vertices * 3 : 0;
    meshes.push({ kind, material, positions, normals, indices: block.slice(at, at + indices) });
    at += indices;
  }
  const sets: FxSet[] = [];
  for (let k = 0; k < setCount; k++) {
    const h = block.subarray(at, at + FX_SET_HEADER);
    const hf = f.subarray(at, at + FX_SET_HEADER);
    const count = h[2];
    at += FX_SET_HEADER;
    sets.push({
      material: h[0],
      flags: h[1],
      count,
      clear: h[3] !== 0,
      widened: h[4] !== 0,
      hasDiscs: h[5] !== 0,
      tinted: (h[6] & 1) !== 0,
      forward: (h[6] & 2) !== 0,
      tip: hf[7],
      cameraPad: hf[8],
      forwardShare: hf[9],
      forwardG: hf[10],
      allDiscs: h[11] !== 0,
      origin: [hf[12], hf[13], hf[14]],
      perDistance: hf[15],
      constant: hf[16],
      words: block.subarray(at, at + count * FX_PARTICLE_WORDS),
      floats: f.subarray(at, at + count * FX_PARTICLE_WORDS),
    });
    at += count * FX_PARTICLE_WORDS;
  }
  if (at > block.length) return null;
  return { key, caps, section: (block[4] & 1) !== 0, meshes, sets, owners: parseOwners(block) };
}

/**
 * The engine's effects of the scene `rsb` (the whole file the CPU would render: the parts, the effects, the weather and the
 * section), or null when the module refuses it or answers nothing it can read.
 */
export function readEffectsBlock(rt: RtEffectsExports, rsb: Uint8Array, key: string): GpuEffects | null {
  const ptr = rt.rt_alloc(rsb.length);
  new Uint8Array(rt.memory.buffer, ptr, rsb.length).set(rsb);
  const handle = rt.rt_scene_load(ptr, rsb.length);
  rt.rt_free(ptr, rsb.length);
  if (handle === 0) return null;
  try {
    const len = rt.rt_scene_effects_gpu_len(handle) >>> 0;
    if (len === 0xffffffff || len % 4 !== 0 || len > 1 << 29) return null;
    const out = rt.rt_alloc(len);
    try {
      if (rt.rt_scene_effects_gpu_copy(handle, out) !== 0) return null;
      return parseEffects(new Uint32Array(rt.memory.buffer.slice(out, out + len)), key);
    } finally {
      rt.rt_free(out, len);
    }
  } finally {
    rt.rt_scene_free(handle);
  }
}

/** A hash of the file's bytes: what the effects' block depends on is all of it. */
export function fileKey(bytes: Uint8Array): string {
  let h = 2166136261;
  for (let i = 0; i < bytes.length; i++) h = Math.imul(h ^ bytes[i], 16777619);
  return `${bytes.length}:${h >>> 0}`;
}

/** The block of a scene's effects, asked of the engine once for each file: the last answer is kept (a view that moves only the light asks again for the same particles). */
export function effectsBlockCache(): (rt: object | null, rsb: () => Uint8Array) => GpuEffects | undefined {
  let last: { key: string; fx: GpuEffects | null } | null = null;
  return (rt, rsb) => {
    if (!rt || !hasEffectsGpuExport(rt)) return undefined;
    const bytes = rsb();
    const key = fileKey(bytes);
    if (!last || last.key !== key) last = { key, fx: readEffectsBlock(rt, bytes, key) };
    return last.fx ?? undefined;
  };
}
