// glTF binary out (phase Y4): a scene as a GLB 2.0 of our own, with the materials baked (core/ar-bake.ts).
//
// Metres, Y up (glTF's own), one node and one mesh per part under the scene, every mesh one triangle primitive with POSITION,
// NORMAL, TEXCOORD_0 (v turned over: glTF's v runs down) and uint32 indices. A material is `pbrMetallicRoughness`
// (factors, the baked colour map, the baked packed roughness-metal map), `normalTexture`, `emissiveTexture` and the
// extensions its look needs: `KHR_materials_clearcoat`, `KHR_materials_ior`, `KHR_materials_transmission` and
// `KHR_materials_emissive_strength` (a lamp is brighter than 1). The images are PNGs inside the binary chunk.
//
// The container is the one of `io/glb.ts` (header, a JSON chunk padded with spaces, a BIN chunk padded with zeros, both on 4
// bytes), but this one is a whole scene; that one is one mesh for the project file.

import type { ArImage, ArMaterial } from '../core/ar-bake';
import type { ArScene } from '../core/ar-export';

const MAGIC = 0x46546c67;
const CHUNK_JSON = 0x4e4f534a;
const CHUNK_BIN = 0x004e4942;
const FLOAT = 5126;
const UINT = 5125;
const ARRAY_BUFFER = 34962;
const ELEMENT_ARRAY_BUFFER = 34963;

const pad4 = (n: number): number => (n + 3) & ~3;
const LITTLE = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1;

/** The bytes of a typed array, little endian. */
function bytesOf(a: Float32Array | Uint32Array): Uint8Array {
  if (LITTLE) return new Uint8Array(a.buffer, a.byteOffset, a.byteLength);
  const out = new Uint8Array(a.byteLength);
  const v = new DataView(out.buffer);
  for (let i = 0; i < a.length; i++) {
    if (a instanceof Float32Array) v.setFloat32(i * 4, a[i], true);
    else v.setUint32(i * 4, a[i], true);
  }
  return out;
}

interface Json {
  [key: string]: unknown;
}

/** The glTF material of a baked one (`texture` gives the index of an image's texture). */
export function gltfMaterial(m: ArMaterial, texture: (image: ArImage) => number): { material: Json; extensions: string[] } {
  const used = new Set<string>();
  const pbr: Json = {
    baseColorFactor: [m.color ? 1 : m.baseColor[0], m.color ? 1 : m.baseColor[1], m.color ? 1 : m.baseColor[2], m.color ? 1 : m.opacity],
    metallicFactor: m.orm ? 1 : m.metallic,
    roughnessFactor: m.orm ? 1 : m.roughness,
  };
  // A baked colour carries the opacity in its alpha; a plain material has it in the factor.
  if (m.color) pbr.baseColorTexture = { index: texture(m.color) };
  if (m.orm) pbr.metallicRoughnessTexture = { index: texture(m.orm) };
  const material: Json = { name: m.name, pbrMetallicRoughness: pbr, doubleSided: false };
  if (m.normal) material.normalTexture = { index: texture(m.normal) };
  const ext: Json = {};
  // Emission: the factor is 0..1, its strength (a lamp) is an extension.
  if (m.emission) {
    material.emissiveFactor = [1, 1, 1];
    material.emissiveTexture = { index: texture(m.emission) };
    if (m.emissionScale > 1) {
      ext.KHR_materials_emissive_strength = { emissiveStrength: m.emissionScale };
      used.add('KHR_materials_emissive_strength');
    }
  } else {
    const top = Math.max(m.emissive[0], m.emissive[1], m.emissive[2]);
    if (top > 1e-6) {
      material.emissiveFactor = m.emissive.map((c) => Math.min(1, c / Math.max(top, 1)));
      if (top > 1) {
        ext.KHR_materials_emissive_strength = { emissiveStrength: top };
        used.add('KHR_materials_emissive_strength');
      }
    }
  }
  material.alphaMode = m.blend ? 'BLEND' : 'OPAQUE';
  if (m.clearcoat > 0) {
    ext.KHR_materials_clearcoat = { clearcoatFactor: m.clearcoat, clearcoatRoughnessFactor: m.clearcoatRoughness };
    used.add('KHR_materials_clearcoat');
  }
  if (Math.abs(m.ior - 1.5) > 1e-4) {
    ext.KHR_materials_ior = { ior: m.ior };
    used.add('KHR_materials_ior');
  }
  if (m.transmission > 0) {
    ext.KHR_materials_transmission = { transmissionFactor: m.transmission };
    used.add('KHR_materials_transmission');
  }
  if (used.size > 0) material.extensions = ext;
  return { material, extensions: [...used] };
}

/** The GLB of a scene; `png` encodes an image (the orchestrator has done it, it is async). */
export function writeGlb(scene: ArScene, png: (image: ArImage) => Uint8Array): Uint8Array {
  const views: { byteOffset: number; byteLength: number; target?: number }[] = [];
  const chunks: Uint8Array[] = [];
  let length = 0;
  const push = (bytes: Uint8Array, target?: number): number => {
    const at = length;
    views.push({ byteOffset: at, byteLength: bytes.length, ...(target ? { target } : {}) });
    chunks.push(bytes);
    const padded = pad4(bytes.length);
    if (padded > bytes.length) chunks.push(new Uint8Array(padded - bytes.length));
    length += padded;
    return views.length - 1;
  };
  const accessors: Json[] = [];
  const accessor = (data: Float32Array | Uint32Array, type: 'VEC3' | 'VEC2' | 'SCALAR', component: number, target: number, minmax?: boolean): number => {
    const view = push(bytesOf(data), target);
    const per = type === 'VEC3' ? 3 : type === 'VEC2' ? 2 : 1;
    const a: Json = { bufferView: view, componentType: component, count: data.length / per, type };
    if (minmax) {
      const lo = [Infinity, Infinity, Infinity];
      const hi = [-Infinity, -Infinity, -Infinity];
      for (let i = 0; i < data.length; i += 3) {
        for (let k = 0; k < 3; k++) {
          lo[k] = Math.min(lo[k], data[i + k]);
          hi[k] = Math.max(hi[k], data[i + k]);
        }
      }
      a.min = lo;
      a.max = hi;
    }
    accessors.push(a);
    return accessors.length - 1;
  };

  // Images, once each, and their textures.
  const images: Json[] = [];
  const textures: Json[] = [];
  const textureOf = new Map<ArImage, number>();
  const texture = (image: ArImage): number => {
    let t = textureOf.get(image);
    if (t === undefined) {
      const view = push(png(image));
      images.push({ bufferView: view, mimeType: 'image/png', name: `image${images.length}` });
      textures.push({ sampler: 0, source: images.length - 1 });
      t = textures.length - 1;
      textureOf.set(image, t);
    }
    return t;
  };
  const used = new Set<string>();
  const materials = scene.materials.map((m) => {
    const g = gltfMaterial(m, texture);
    g.extensions.forEach((e) => used.add(e));
    return g.material;
  });

  const nodes: Json[] = [];
  const meshes: Json[] = [];
  scene.prims.forEach((p, i) => {
    const attributes: Json = {
      POSITION: accessor(p.positions, 'VEC3', FLOAT, ARRAY_BUFFER, true),
      NORMAL: accessor(p.normals, 'VEC3', FLOAT, ARRAY_BUFFER),
    };
    if (p.uvs) {
      // glTF's v runs down the image; ours runs up.
      const flipped = new Float32Array(p.uvs.length);
      for (let k = 0; k < p.uvs.length; k += 2) {
        flipped[k] = p.uvs[k];
        flipped[k + 1] = 1 - p.uvs[k + 1];
      }
      attributes.TEXCOORD_0 = accessor(flipped, 'VEC2', FLOAT, ARRAY_BUFFER);
    }
    const indices = accessor(p.indices, 'SCALAR', UINT, ELEMENT_ARRAY_BUFFER);
    meshes.push({ name: p.name, primitives: [{ attributes, indices, material: p.material, mode: 4 }] });
    nodes.push({ name: p.name, mesh: i });
  });

  const root: Json = {
    asset: { version: '2.0', generator: 'Repackshot (phase Y4)' },
    scene: 0,
    scenes: [{ name: scene.name, nodes: nodes.map((_, i) => i) }],
    nodes,
    meshes,
    materials,
    accessors,
    bufferViews: views.map((v) => ({ buffer: 0, ...v })),
    buffers: [{ byteLength: length }],
  };
  if (textures.length > 0) {
    root.textures = textures;
    root.images = images;
    // Clamped, filtered: a bake is read once over the part, never tiled.
    root.samplers = [{ magFilter: 9729, minFilter: 9987, wrapS: 33071, wrapT: 33071 }];
  }
  if (used.size > 0) root.extensionsUsed = [...used];

  const json = new TextEncoder().encode(JSON.stringify(root));
  const jsonLength = pad4(json.length);
  const total = 12 + 8 + jsonLength + 8 + length;
  const out = new Uint8Array(total);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, MAGIC, true);
  dv.setUint32(4, 2, true);
  dv.setUint32(8, total, true);
  dv.setUint32(12, jsonLength, true);
  dv.setUint32(16, CHUNK_JSON, true);
  out.set(json, 20);
  out.fill(0x20, 20 + json.length, 20 + jsonLength);
  const binAt = 20 + jsonLength;
  dv.setUint32(binAt, length, true);
  dv.setUint32(binAt + 4, CHUNK_BIN, true);
  let at = binAt + 8;
  for (const c of chunks) {
    out.set(c, at);
    at += c.length;
  }
  return out;
}
