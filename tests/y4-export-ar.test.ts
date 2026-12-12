// Y4: USDZ and glTF binary out, for AR. A 100 mm cube is 0.1 m and Y up; the USDZ is a stored ZIP with every file's data on a
// 64-byte boundary and a valid central directory (read back here by a small reader of its own); the USDA parses with the
// app's own USD reader and the GLB with its glTF importer, both keeping the geometry; a wood baked to a texture matches
// core/patterns.ts at the texels sampled; a label lands in the texture where it is on the part.

import { describe, expect, it } from 'vitest';
import { AR_NOTE_ORDER, arNotes, arParts, buildArScene, defaultArOptions, MM_TO_M, type ArOptions, type ArPrim, type ArScene } from '../src/core/ar-export';
import { autoUnwrap, bakeChunk, srgbByte, uvsUsable, type ArChunk } from '../src/core/ar-bake';
import { instanceFromPreset } from '../src/core/materials';
import { paletteItems } from '../src/ui/components/palette';
import { createStore } from '../src/core/store';
import { createUiStore } from '../src/ui/ui-state';
import { APP_MENU_LABEL_KEYS } from '../src/ui/panels/header';
import type { AppServices } from '../src/ui/ports';
import type { Ctx } from '../src/ui/reactive';
import { registerImage } from '../src/core/images';
import { patternPlacements } from '../src/core/material-preview';
import { compileGraph, OP } from '../src/core/material-program';
import { createInitialState, reduce, type ProjectState } from '../src/core/store';
import { defaultParams } from '../src/core/primitives';
import { sampleAt, recipeOf, PATTERN_WOOD } from '../src/core/patterns';
import { newLabel, newSlot } from '../src/core/textures';
import { crc32 } from '../src/io/image';
import { arFiles, usdIdentifier, usdIdentifiers, USDZ_ALIGN, usdzPackage, writeUsda, writeUsdz } from '../src/io/ar-usd';
import { writeGlb } from '../src/io/ar-gltf';
import { exportAr, arFileBase } from '../src/io/ar-export';
import { importFile } from '../src/io/import';
import { usdHeader } from '../src/io/usd';
import { STRINGS, type StringKey } from '../src/ui/strings';
import { readWithDefaults } from './io-helpers';
import { familyBakeGraph } from '../src/core/material-graph';

// --- Fixtures ---------------------------------------------------------------------------------------------------

/** A 100 mm cube, resting on the floor, in a material of the catalogue. */
function cubeProject(material = 'ABS_GLOSS', at: [number, number, number] = [0, 0, 50], name = 'Box'): ProjectState {
  return reduce(createInitialState(), { type: 'scene/addPrimitive', kind: 'BOX', params: { ...defaultParams('BOX', 200), width: 100, depth: 100, height: 100 }, position: at, name, material } as never);
}

const opts = (patch: Partial<ArOptions> = {}): ArOptions => ({ ...defaultArOptions('USDZ'), textureSize: 512, ...patch });

/** The box of a list of xyz positions. */
function extent(prims: readonly ArPrim[]): { min: number[]; max: number[] } {
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (const p of prims) {
    for (let i = 0; i < p.positions.length; i += 3) {
      for (let k = 0; k < 3; k++) {
        min[k] = Math.min(min[k], p.positions[i + k]);
        max[k] = Math.max(max[k], p.positions[i + k]);
      }
    }
  }
  return { min, max };
}

/** What the writers get for a PNG in the tests: the image's own bytes (nothing here decodes it). */
const fakePng = (img: { width: number; height: number; rgba: Uint8Array }): Uint8Array => {
  const b = new Uint8Array(8 + img.rgba.length);
  b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  b.set(img.rgba, 8);
  return b;
};

/** A reader of the ZIP of a USDZ: every entry of the central directory, with where its data starts. */
interface ZipRead {
  name: string;
  method: number;
  flags: number;
  crc: number;
  size: number;
  compressed: number;
  dataAt: number;
  data: Uint8Array;
}
function readZip(bytes: Uint8Array): ZipRead[] {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // The end record is the last 22 bytes (no comment).
  const end = bytes.length - 22;
  expect(v.getUint32(end, true)).toBe(0x06054b50);
  const count = v.getUint16(end + 10, true);
  expect(v.getUint16(end + 8, true)).toBe(count);
  const dirSize = v.getUint32(end + 12, true);
  const dirAt = v.getUint32(end + 16, true);
  expect(dirAt + dirSize).toBe(end);
  const out: ZipRead[] = [];
  let at = dirAt;
  for (let i = 0; i < count; i++) {
    expect(v.getUint32(at, true)).toBe(0x02014b50);
    const nameLen = v.getUint16(at + 28, true);
    const extraLen = v.getUint16(at + 30, true);
    const commentLen = v.getUint16(at + 32, true);
    const local = v.getUint32(at + 42, true);
    const name = new TextDecoder().decode(bytes.subarray(at + 46, at + 46 + nameLen));
    // The local header: its own name length and extra field give where the data starts.
    expect(v.getUint32(local, true)).toBe(0x04034b50);
    const lName = v.getUint16(local + 26, true);
    const lExtra = v.getUint16(local + 28, true);
    const dataAt = local + 30 + lName + lExtra;
    const size = v.getUint32(at + 24, true);
    out.push({
      name,
      method: v.getUint16(at + 10, true),
      flags: v.getUint16(at + 8, true),
      crc: v.getUint32(at + 16, true),
      size,
      compressed: v.getUint32(at + 20, true),
      dataAt,
      data: bytes.subarray(dataAt, dataAt + size),
    });
    expect(new TextDecoder().decode(bytes.subarray(local + 30, local + 30 + lName))).toBe(name);
    at += 46 + nameLen + extraLen + commentLen;
  }
  expect(at).toBe(end);
  return out;
}

/** The (u, v) of a point of a part, in the UVs of the prim it is on: found by the triangle that holds it (world space, metres). */
function uvOfWorldPoint(prim: ArPrim, p: readonly number[]): [number, number] | null {
  const P = prim.positions;
  let best: { d: number; uv: [number, number] } | null = null;
  for (let t = 0; t < prim.indices.length; t += 3) {
    const i = [prim.indices[t], prim.indices[t + 1], prim.indices[t + 2]];
    const a = [P[i[0] * 3], P[i[0] * 3 + 1], P[i[0] * 3 + 2]];
    const b = [P[i[1] * 3], P[i[1] * 3 + 1], P[i[1] * 3 + 2]];
    const c = [P[i[2] * 3], P[i[2] * 3 + 1], P[i[2] * 3 + 2]];
    const e1 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const e2 = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    const d = [p[0] - a[0], p[1] - a[1], p[2] - a[2]];
    const dot = (x: number[], y: number[]) => x[0] * y[0] + x[1] * y[1] + x[2] * y[2];
    const d11 = dot(e1, e1);
    const d12 = dot(e1, e2);
    const d22 = dot(e2, e2);
    const det = d11 * d22 - d12 * d12;
    if (det < 1e-18) continue;
    const l1 = (d22 * dot(d, e1) - d12 * dot(d, e2)) / det;
    const l2 = (d11 * dot(d, e2) - d12 * dot(d, e1)) / det;
    const l0 = 1 - l1 - l2;
    if (l0 < -1e-4 || l1 < -1e-4 || l2 < -1e-4) continue;
    // Distance from the plane.
    const n = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]];
    const nl = Math.hypot(n[0], n[1], n[2]) || 1;
    const dist = Math.abs(dot(d, n)) / nl;
    if (best && dist >= best.d) continue;
    const U = prim.uvs!;
    best = { d: dist, uv: [U[i[0] * 2] * l0 + U[i[1] * 2] * l1 + U[i[2] * 2] * l2, U[i[0] * 2 + 1] * l0 + U[i[1] * 2 + 1] * l1 + U[i[2] * 2 + 1] * l2] };
  }
  return best && best.d < 1e-6 ? best.uv : null;
}

/** A texel of an image at (u, v), v up: its bytes. */
function texel(img: { width: number; height: number; rgba: Uint8Array }, uv: readonly [number, number]): number[] {
  const x = Math.min(img.width - 1, Math.floor(uv[0] * img.width));
  const y = Math.min(img.height - 1, Math.floor((1 - uv[1]) * img.height));
  const at = (y * img.width + x) * 4;
  return [img.rgba[at], img.rgba[at + 1], img.rgba[at + 2], img.rgba[at + 3]];
}

/** Local space of the cube part (mm, Z up, centred) to world (m, Y up) for a part at `at` (mm). */
const toWorld = (p: readonly number[], at: readonly number[]): number[] => [(p[0] + at[0]) * MM_TO_M, (p[2] + at[2]) * MM_TO_M, -(p[1] + at[1]) * MM_TO_M];

// --- Units and axes -----------------------------------------------------------------------------------------------------

describe('units and the up axis', () => {
  it('a 100 mm cube is 0.1 m, standing on the floor, Y up', async () => {
    const scene = await buildArScene(cubeProject(), opts());
    expect(scene.prims).toHaveLength(1);
    const { min, max } = extent(scene.prims);
    expect(max[0] - min[0]).toBeCloseTo(0.1, 6);
    expect(max[1] - min[1]).toBeCloseTo(0.1, 6);
    expect(max[2] - min[2]).toBeCloseTo(0.1, 6);
    // Z up in the project became Y up: its base at z = 0 is y = 0.
    expect(min[1]).toBeCloseTo(0, 6);
    expect(max[1]).toBeCloseTo(0.1, 6);
  });

  it('a part moved along the project\'s +X, +Y and +Z goes to +X, -Z and +Y', async () => {
    const scene = await buildArScene(cubeProject('ABS_GLOSS', [200, 300, 450]), opts());
    const { min, max } = extent(scene.prims);
    const centre = [0, 1, 2].map((k) => (min[k] + max[k]) / 2);
    expect(centre[0]).toBeCloseTo(0.2, 6);
    expect(centre[1]).toBeCloseTo(0.45, 6);
    expect(centre[2]).toBeCloseTo(-0.3, 6);
  });

  it('the normals follow: the top face of the cube looks along +Y', async () => {
    const scene = await buildArScene(cubeProject(), opts());
    const p = scene.prims[0];
    let up = 0;
    for (let i = 0; i < p.normals.length; i += 3) if (p.normals[i + 1] > 0.99 && Math.abs(p.positions[i + 1] - 0.1) < 1e-6) up++;
    expect(up).toBeGreaterThan(0);
    for (let i = 0; i < p.normals.length; i += 3) expect(Math.hypot(p.normals[i], p.normals[i + 1], p.normals[i + 2])).toBeCloseTo(1, 4);
  });

  it('a mirrored part keeps its triangles facing out', async () => {
    let s = cubeProject();
    const id = Object.keys(s.scene.nodes).find((k) => s.scene.nodes[k].kind === 'PART')!;
    s = { ...s, scene: { ...s.scene, nodes: { ...s.scene.nodes, [id]: { ...s.scene.nodes[id], transform: { ...s.scene.nodes[id].transform, scale: [-1, 1, 1] } } } } };
    const p = (await buildArScene(s, opts())).prims[0];
    // The sum of (face normal . its vertex normal) is positive when the winding agrees with the normals.
    let agree = 0;
    for (let t = 0; t < p.indices.length; t += 3) {
      const [a, b, c] = [p.indices[t], p.indices[t + 1], p.indices[t + 2]];
      const e1 = [0, 1, 2].map((k) => p.positions[b * 3 + k] - p.positions[a * 3 + k]);
      const e2 = [0, 1, 2].map((k) => p.positions[c * 3 + k] - p.positions[a * 3 + k]);
      const n = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]];
      agree += n[0] * p.normals[a * 3] + n[1] * p.normals[a * 3 + 1] + n[2] * p.normals[a * 3 + 2] > 0 ? 1 : -1;
    }
    expect(agree).toBe(p.indices.length / 3);
  });

  it('the layer says metres and Y up, and its points are the same numbers', async () => {
    const scene = await buildArScene(cubeProject(), opts());
    const text = writeUsda(scene);
    expect(usdHeader(text)).toEqual({ metersPerUnit: 1, upAxis: 'Y' });
    expect(text).toContain('extent = [(-0.05, 0, -0.05), (0.05, 0.1, 0.05)]');
  });
});

// --- Which parts, which variant ----------------------------------------------------------------------------------------

describe('the parts that go out', () => {
  function two(): ProjectState {
    let s = cubeProject('ABS_GLOSS', [0, 0, 50], 'Left');
    s = reduce(s, { type: 'scene/addPrimitive', kind: 'BOX', params: { ...defaultParams('BOX', 200), width: 50, depth: 50, height: 50 }, position: [200, 0, 25], name: 'Right', material: 'COPPER' } as never);
    return s;
  }
  const names = (s: ArScene) => s.prims.map((p) => p.name);

  it('all visible ones, with the hidden left out', async () => {
    let s = two();
    expect(names(await buildArScene(s, opts()))).toEqual(['Left', 'Right']);
    const right = Object.values(s.scene.nodes).find((n) => n.name === 'Right')!;
    s = reduce(s, { type: 'scene/setVisible', ids: [right.id], visible: false } as never);
    expect(names(await buildArScene(s, opts()))).toEqual(['Left']);
  });

  it('the selection only', async () => {
    let s = two();
    const right = Object.values(s.scene.nodes).find((n) => n.name === 'Right')!;
    s = reduce(s, { type: 'scene/select', ids: [right.id], mode: 'set' } as never);
    expect(arParts(s, { parts: 'SELECTION' })).toEqual([right.id]);
    expect(names(await buildArScene(s, opts({ parts: 'SELECTION' })))).toEqual(['Right']);
  });

  it('a chosen variant is the look exported, whatever the scene shows now', async () => {
    let s = two();
    s = reduce(s, { type: 'variant/add', name: 'Brass' } as never);
    const right = Object.values(s.scene.nodes).find((n) => n.name === 'Right')!;
    const variant = s.variants.list[0].id;
    s = reduce(s, { type: 'scene/setVisible', ids: [right.id], visible: false } as never);
    expect(names(await buildArScene(s, opts()))).toEqual(['Left']);
    expect(names(await buildArScene(s, opts({ variant })))).toEqual(['Left', 'Right']);
  });

  it('names stay and repeat as Part, Part 2; the floor is off unless asked, and a square under the product', async () => {
    let s = cubeProject('ABS_GLOSS', [0, 0, 50], 'Part');
    s = reduce(s, { type: 'scene/addPrimitive', kind: 'BOX', params: { ...defaultParams('BOX', 200), width: 50, depth: 50, height: 50 }, position: [200, 0, 25], name: 'Part', material: 'COPPER' } as never);
    const scene = await buildArScene(s, opts({ floor: true }));
    expect(names(scene)).toEqual(['Part', 'Part 2', 'Floor']);
    const floor = scene.prims[2];
    expect(Math.max(...Array.from({ length: 4 }, (_, i) => floor.positions[i * 3 + 1]))).toBeCloseTo(0, 6);
    expect((await buildArScene(s, opts())).prims).toHaveLength(2);
  });

  it('USD identifiers are made from any name, and told apart', () => {
    expect(usdIdentifier('Tapa 2 (roja)')).toBe('Tapa_2_roja');
    expect(usdIdentifier('3D part')).toBe('_3D_part');
    expect(usdIdentifier('Ñandú')).toBe('Nandu');
    expect(usdIdentifier('日本')).toBe('Part');
    expect(usdIdentifiers(['A b', 'A_b', 'a b'])).toEqual(['A_b', 'A_b_2', 'a_b_3']);
  });
});

// --- The USDZ package ----------------------------------------------------------------------------------------------------

describe('the USDZ ZIP', () => {
  const entries = [
    { name: 'product.usda', data: new TextEncoder().encode('#usda 1.0\n') },
    { name: 'textures/a.png', data: new Uint8Array(1000).map((_, i) => i % 251) },
    { name: 'textures/b.png', data: new Uint8Array(3).fill(7) },
    { name: 'textures/c.png', data: new Uint8Array(0) },
  ];

  it('stores every entry, with every file\'s data on a 64-byte boundary and its CRC right', () => {
    const zip = usdzPackage(entries, new Date(2026, 11, 12, 10, 0, 0));
    const read = readZip(zip);
    expect(read.map((r) => r.name)).toEqual(entries.map((e) => e.name));
    read.forEach((r, i) => {
      expect(r.method, 'stored').toBe(0);
      expect(r.compressed).toBe(r.size);
      expect(r.dataAt % USDZ_ALIGN, `${r.name} aligned`).toBe(0);
      expect(Array.from(r.data)).toEqual(Array.from(entries[i].data));
      expect(r.crc).toBe(crc32(entries[i].data));
    });
  });

  it('a whole export is one too: the layer first, its textures after', async () => {
    const scene = await buildArScene(cubeProject('OAK'), opts());
    const zip = writeUsdz(scene, fakePng);
    const read = readZip(zip);
    expect(read[0].name).toMatch(/\.usda$/);
    expect(read.length).toBeGreaterThan(1);
    for (const r of read) {
      expect(r.dataAt % 64).toBe(0);
      expect(r.method).toBe(0);
      expect(r.crc).toBe(crc32(r.data));
    }
    expect(new TextDecoder().decode(read[0].data).startsWith('#usda 1.0')).toBe(true);
    // The textures the layer names are the ones in the package.
    const text = new TextDecoder().decode(read[0].data);
    for (const m of text.matchAll(/@(textures\/[^@]+)@/g)) expect(read.map((r) => r.name)).toContain(m[1]);
  });
});

// --- Reading back -----------------------------------------------------------------------------------------------------------

describe('the layer and the GLB read back by the app\'s own readers', () => {
  it('the USDA parses with the USD reader and keeps the geometry, the names and the size', async () => {
    let s = cubeProject('ABS_GLOSS', [0, 0, 50], 'Body');
    s = reduce(s, { type: 'scene/addPrimitive', kind: 'BOX', params: { ...defaultParams('BOX', 200), width: 40, depth: 40, height: 40 }, position: [0, 0, 120], name: 'Cap', material: 'COPPER' } as never);
    const scene = await buildArScene(s, opts());
    const text = writeUsda(scene);
    const back = await importFile({ name: 'out.usda', bytes: new TextEncoder().encode(text) });
    expect(back.format).toBe('USD');
    expect(back.detected).toMatchObject({ units: 'm', upAxis: 'Y', upAxisDeclared: true });
    const parts = Object.values(back.nodes).filter((n) => n.kind === 'PART');
    expect(parts.map((p) => p.name).sort()).toEqual(['Body', 'Cap']);
    const tris = parts.reduce((n, p) => n + p.mesh!.triangles, 0);
    expect(tris).toBe(scene.prims.reduce((n, p) => n + p.indices.length / 3, 0));
    const applied = await readWithDefaults({ name: 'out.usda', bytes: new TextEncoder().encode(text) });
    const body = Object.values(applied.nodes).find((n) => n.name === 'Body')!;
    // Back to millimetres and Z up: the cube is 100 mm.
    const size = body.mesh!.bounds.max.map((v, k) => v - body.mesh!.bounds.min[k]);
    size.forEach((v) => expect(v).toBeCloseTo(100, 3));
    expect(Object.keys(back.materials).length).toBe(2);
  });

  it('the USDZ reads back too', async () => {
    const scene = await buildArScene(cubeProject('ABS_GLOSS', [0, 0, 50], 'Body'), opts());
    const back = await importFile({ name: 'out.usdz', bytes: writeUsdz(scene, fakePng) });
    expect(Object.values(back.nodes).filter((n) => n.kind === 'PART').map((n) => n.name)).toEqual(['Body']);
    expect(back.detected).toMatchObject({ units: 'm', upAxis: 'Y' });
  });

  it('the GLB: header, chunks on 4 bytes, and the JSON holds what glTF 2.0 requires', async () => {
    const scene = await buildArScene(cubeProject('PAINT_MET'), opts({ format: 'GLB' }));
    const glb = writeGlb(scene, fakePng);
    const v = new DataView(glb.buffer, glb.byteOffset, glb.byteLength);
    expect(v.getUint32(0, true)).toBe(0x46546c67);
    expect(v.getUint32(4, true)).toBe(2);
    expect(v.getUint32(8, true)).toBe(glb.length);
    const jsonLen = v.getUint32(12, true);
    expect(v.getUint32(16, true)).toBe(0x4e4f534a);
    expect(jsonLen % 4).toBe(0);
    const bin = 20 + jsonLen;
    expect(v.getUint32(bin + 4, true)).toBe(0x004e4942);
    const binLen = v.getUint32(bin, true);
    expect(binLen % 4).toBe(0);
    expect(bin + 8 + binLen).toBe(glb.length);
    const json = JSON.parse(new TextDecoder().decode(glb.subarray(20, 20 + jsonLen)));
    expect(json.asset.version).toBe('2.0');
    expect(json.scenes[json.scene].nodes).toEqual([0]);
    expect(json.nodes[0]).toMatchObject({ name: 'Box', mesh: 0 });
    expect(json.buffers[0].byteLength).toBe(binLen);
    const prim = json.meshes[0].primitives[0];
    expect(prim.mode).toBe(4);
    const pos = json.accessors[prim.attributes.POSITION];
    expect(pos).toMatchObject({ componentType: 5126, type: 'VEC3' });
    expect(pos.min).toHaveLength(3);
    expect(pos.max).toHaveLength(3);
    expect(pos.max[1] - pos.min[1]).toBeCloseTo(0.1, 6);
    expect(json.accessors[prim.indices]).toMatchObject({ componentType: 5125, type: 'SCALAR' });
    for (const bv of json.bufferViews) {
      expect(bv.buffer).toBe(0);
      expect(bv.byteOffset % 4).toBe(0);
      expect(bv.byteOffset + bv.byteLength).toBeLessThanOrEqual(binLen);
    }
    for (const a of json.accessors) {
      const view = json.bufferViews[a.bufferView];
      const per = { SCALAR: 1, VEC2: 2, VEC3: 3 }[a.type as 'SCALAR'];
      expect(a.count * per * 4).toBeLessThanOrEqual(view.byteLength);
    }
    expect(json.materials[prim.material].pbrMetallicRoughness.metallicFactor).toBeCloseTo(scene.materials[0].metallic, 6);
    // A clear-coated paint.
    expect(json.extensionsUsed).toContain('KHR_materials_clearcoat');
  });

  it('the GLB round-trips through the glTF importer: size, name, triangles, material', async () => {
    const scene = await buildArScene(cubeProject('COPPER', [0, 0, 50], 'Body'), opts({ format: 'GLB' }));
    const glb = writeGlb(scene, fakePng);
    const raw = await importFile({ name: 'out.glb', bytes: glb });
    expect(raw.format).toBe('GLTF');
    expect(raw.detected).toMatchObject({ units: 'm', upAxis: 'Y' });
    const parts = Object.values(raw.nodes).filter((n) => n.kind === 'PART');
    expect(parts.map((p) => p.name)).toEqual(['Body']);
    expect(parts[0].mesh!.triangles).toBe(scene.prims[0].indices.length / 3);
    const applied = await readWithDefaults({ name: 'out.glb', bytes: glb });
    const body = Object.values(applied.nodes).find((n) => n.name === 'Body')!;
    const size = body.mesh!.bounds.max.map((v, k) => v - body.mesh!.bounds.min[k]);
    size.forEach((v) => expect(v).toBeCloseTo(100, 3));
    const [mat] = Object.values(applied.materials);
    expect(mat.params.metallic).toBeCloseTo(scene.materials[0].metallic, 5);
    expect(mat.params.roughness).toBeCloseTo(scene.materials[0].roughness, 5);
  });
});

// --- Materials: direct and baked ---------------------------------------------------------------------------------------------

describe('materials that need no baking stay factors', () => {
  it('a catalogue plastic is its colour, metal and roughness, with no image', async () => {
    const scene = await buildArScene(cubeProject('ABS_GLOSS'), opts());
    const m = scene.materials[0];
    expect([m.color, m.orm, m.normal, m.emission]).toEqual([null, null, null, null]);
    expect(m.baseColor[0]).toBeGreaterThan(0);
    expect(scene.prims[0].uvs).toBeNull();
    expect(arFiles(scene).images).toEqual([]);
  });

  it('glass keeps its IOR and is see-through; a lamp is emissive; paint has a clear coat', async () => {
    const glass = (await buildArScene(cubeProject('PMMA'), opts())).materials[0];
    expect(glass.transmission).toBeGreaterThan(0.5);
    expect(glass.ior).toBeGreaterThan(1.3);
    const paint = (await buildArScene(cubeProject('PAINT_MET'), opts())).materials[0];
    expect(paint.clearcoat).toBeGreaterThan(0);
    const text = writeUsda(await buildArScene(cubeProject('PMMA'), opts()));
    expect(text).toMatch(/float inputs:ior = 1\.\d+/);
    expect(text).toMatch(/float inputs:opacity = 0\.\d+/);
  });

  it('two parts with one material share it', async () => {
    let s = cubeProject('COPPER', [0, 0, 50], 'A');
    s = reduce(s, { type: 'scene/addPrimitive', kind: 'BOX', params: { ...defaultParams('BOX', 200), width: 50, depth: 50, height: 50 }, position: [200, 0, 25], name: 'B', material: 'COPPER' } as never);
    const scene = await buildArScene(s, opts());
    expect(scene.materials).toHaveLength(1);
    expect(scene.prims.map((p) => p.material)).toEqual([0, 0]);
  });
});

describe('a wood is baked to a texture', () => {
  it('its colour map matches core/patterns.ts at the texels sampled', async () => {
    const s = cubeProject('OAK', [0, 0, 50], 'Table');
    const scene = await buildArScene(s, opts({ textureSize: 512 }));
    const m = scene.materials[0];
    const prim = scene.prims[0];
    expect(m.color, 'a colour map').not.toBeNull();
    expect(prim.uvs).not.toBeNull();
    expect(m.color!.width).toBe(512);
    // The pattern as the engine places it on the part: its recipe and its box.
    const node = Object.values(s.scene.nodes).find((n) => n.kind === 'PART')!;
    const graph = familyBakeGraph(Object.values(s.materials)[0])!;
    const program = compileGraph(graph).program!;
    let k = -1;
    for (let pc = 0; pc < program.code.length; pc += 6) if (program.code[pc] === OP.WOOD) k = program.code[pc + 5];
    expect(k).toBeGreaterThanOrEqual(0);
    const recipe = recipeOf(PATTERN_WOOD, program.consts, k)!;
    const place = patternPlacements(program, node.mesh!.bounds)!(k, PATTERN_WOOD)!;
    // Points on the front, top and side faces of the cube (local mm, Z up, centred).
    const points: [number, number, number][] = [
      [0, -50, 0], [-30, -50, 20], [30, -50, -35], [10, -50, 40],
      [0, 0, 50], [-25, 30, 50], [40, -20, 50],
      [50, 10, 0], [50, -30, 25], [-50, 25, -10],
    ];
    let compared = 0;
    for (const p of points) {
      const uv = uvOfWorldPoint(prim, toWorld(p, [0, 0, 50]));
      if (!uv) continue;
      const want = sampleAt(recipe, place, p, [0, 0, 1], [0, 0, 1]).baseColor;
      const got = texel(m.color!, uv);
      // The texel is the centre of a square of 0.2 mm: the colour there, to the colour's own variation.
      [0, 1, 2].forEach((c) => expect(Math.abs(got[c] - srgbByte(want[c])), `${p} channel ${c}`).toBeLessThanOrEqual(12));
      compared++;
    }
    expect(compared).toBeGreaterThanOrEqual(8);
    // It really is a pattern, not one colour.
    const seen = new Set<number>();
    for (let i = 0; i < m.color!.rgba.length; i += 4 * 97) seen.add(m.color!.rgba[i]);
    expect(seen.size).toBeGreaterThan(8);
  });

  it('is exported with its map in both files', async () => {
    const scene = await buildArScene(cubeProject('OAK'), opts());
    const files = arFiles(scene);
    expect(files.images.length).toBeGreaterThanOrEqual(1);
    expect(files.images[0].path).toMatch(/^textures\/[A-Za-z0-9_]+_color\.png$/);
    const text = writeUsda(scene, files);
    expect(text).toContain('UsdUVTexture');
    expect(text).toContain('color3f inputs:diffuseColor.connect');
    expect(text).toContain('texCoord2f[] primvars:st');
    const glb = writeGlb(scene, fakePng);
    const jl = new DataView(glb.buffer, glb.byteOffset).getUint32(12, true);
    const json = JSON.parse(new TextDecoder().decode(glb.subarray(20, 20 + jl)));
    expect(json.materials[0].pbrMetallicRoughness.baseColorTexture).toEqual({ index: 0 });
    expect(json.images[0].mimeType).toBe('image/png');
    expect(json.meshes[0].primitives[0].attributes.TEXCOORD_0).toBeDefined();
  });
});

describe('a label lands where it is on the part', () => {
  function labelled(): { s: ProjectState } {
    let s = cubeProject('WHITE_STUDIO', [0, 0, 50], 'Box');
    const part = Object.values(s.scene.nodes).find((n) => n.kind === 'PART')!;
    const mat = part.material!;
    const px = new Uint8Array(4 * 4 * 4);
    for (let i = 0; i < 16; i++) px.set([255, 0, 0, 255], i * 4);
    const ref = registerImage('y4:label', 'red.png', { format: 'PNG', bytes: new Uint8Array(0), width: 4, height: 4, rgba8: px, channels: 4 });
    // The front face is y = -50 in the part's space (centred); the label is 40 mm wide, centred 10 mm right of the middle.
    const label = newLabel('lb1', ref, { origin: [10, -50, 0], normal: [0, -1, 0], uAxis: [1, 0, 0] }, 40);
    s = reduce(s, { type: 'texture/addLabel', material: mat, value: label } as never);
    return { s };
  }

  it('the texels under the label are its colour; the ones beside it are the part\'s', async () => {
    const { s } = labelled();
    const scene = await buildArScene(s, opts({ textureSize: 512 }));
    const m = scene.materials[0];
    const prim = scene.prims[0];
    expect(m.color).not.toBeNull();
    const at = (p: [number, number, number]) => {
      const uv = uvOfWorldPoint(prim, toWorld(p, [0, 0, 50]));
      expect(uv, `${p} is on the part`).not.toBeNull();
      return texel(m.color!, uv!);
    };
    // Inside: centre, and near the corners of the 40 mm square about (10, 0).
    for (const p of [[10, -50, 0], [-8, -50, 18], [28, -50, -18], [10, -50, 18]] as [number, number, number][]) {
      const t = at(p);
      expect(t[0], `${p} red`).toBeGreaterThan(240);
      expect(t[1]).toBeLessThan(20);
      expect(t[2]).toBeLessThan(20);
    }
    // Outside: the paper white of the part, on the same face and on others.
    for (const p of [[-25, -50, 0], [45, -50, 0], [10, -50, 30], [10, -50, -30], [10, 50, 0], [10, 0, 50]] as [number, number, number][]) {
      const t = at(p);
      expect(t[1], `${p} not red`).toBeGreaterThan(150);
    }
    // And the label is where it is: its 40 mm square of the 90 mm square sampled (a fifth of its area) is red.
    let red = 0;
    let all = 0;
    for (let y = 0; y <= 20; y++) {
      for (let x = 0; x <= 20; x++) {
        const t = at([-45 + 4.5 * x, -50, -45 + 4.5 * y]);
        all++;
        if (t[0] > 200 && t[1] < 60) red++;
      }
    }
    expect(red / all).toBeCloseTo((40 * 40) / (90 * 90), 1);
  });
});

describe('an image in a slot is baked through its own projection', () => {
  it('a colour map seen from above puts its left half at -X and its right half at +X', async () => {
    let s = cubeProject('WHITE_STUDIO', [0, 0, 50], 'Box');
    const mat = Object.values(s.scene.nodes).find((n) => n.kind === 'PART')!.material!;
    // Two pixels: red on the left, blue on the right.
    const ref = registerImage('y4:split', 'split.png', { format: 'PNG', bytes: new Uint8Array(0), width: 2, height: 1, rgba8: new Uint8Array([255, 0, 0, 255, 0, 0, 255, 255]), channels: 4 });
    s = reduce(s, { type: 'texture/setSlot', material: mat, slot: 'color', value: newSlot('color', ref) } as never);
    s = reduce(s, { type: 'texture/setMapping', material: mat, patch: { projection: 'PLANAR', axis: 'Z', sizeMm: 100 } } as never);
    const scene = await buildArScene(s, opts());
    const m = scene.materials[0];
    const prim = scene.prims[0];
    const at = (p: [number, number, number]) => texel(m.color!, uvOfWorldPoint(prim, toWorld(p, [0, 0, 50]))!);
    // Planar from above: the image spans 100 mm, centred on the part's origin; its left half is x < 0.
    for (const y of [-30, 0, 30]) {
      const left = at([-25, y, 50]);
      const right = at([25, y, 50]);
      expect(left[0], 'left is red').toBeGreaterThan(200);
      expect(left[2]).toBeLessThan(40);
      expect(right[2], 'right is blue').toBeGreaterThan(200);
      expect(right[0]).toBeLessThan(40);
    }
  });

  it('a wood has its roughness and its relief in maps as well as its colour', async () => {
    const m = (await buildArScene(cubeProject('OAK'), opts())).materials[0];
    expect(m.color).not.toBeNull();
    expect(m.orm).not.toBeNull();
    expect(m.normal).not.toBeNull();
    // Packed as glTF packs them: the roughness in G varies, the metal in B does not.
    let lo = 255;
    let hi = 0;
    for (let i = 1; i < m.orm!.rgba.length; i += 4) {
      lo = Math.min(lo, m.orm!.rgba[i]);
      hi = Math.max(hi, m.orm!.rgba[i]);
    }
    expect(hi - lo).toBeGreaterThan(3);
  });
});

describe('a part without usable UVs is unwrapped', () => {
  it('overlapping or leaving the square is not usable; a layout is', () => {
    // Two triangles over each other.
    const uv = new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]);
    expect(uvsUsable(uv, new Uint32Array([0, 1, 2, 3, 4, 5]))).toBe(false);
    expect(uvsUsable(new Float32Array([0, 0, 0.5, 0, 0, 0.5]), new Uint32Array([0, 1, 2]))).toBe(true);
    expect(uvsUsable(new Float32Array([0, 0, 2, 0, 0, 2]), new Uint32Array([0, 1, 2]))).toBe(false);
    expect(uvsUsable(null, new Uint32Array([0, 1, 2]))).toBe(false);
  });

  it('the unwrap lands every triangle inside the square, apart from each other', () => {
    const chunk = {
      positions: new Float32Array([0, 0, 0, 10, 0, 0, 0, 10, 0, 0, 0, 5, 10, 0, 5, 0, 0, 15]),
      normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, -1, 0, 0, -1, 0, 0, -1, 0]),
      indices: new Uint32Array([0, 1, 2, 3, 4, 5]),
      uvs: null,
      uvs2: null,
    };
    const u = autoUnwrap(chunk, 256);
    expect(u.uvs.every((x) => x >= 0 && x <= 1)).toBe(true);
    expect(uvsUsable(u.uvs, u.indices)).toBe(true);
    expect(u.positions.length).toBe(18);
  });
});

describe('a mesh with no UVs of its own is baked into an unwrap', () => {
  it('the wood at the middle of each triangle is the texel the unwrap puts there', async () => {
    // A 60 mm cube, 12 triangles, shared corners: no UVs.
    const c = 30;
    const corners = [[-c, -c, -c], [c, -c, -c], [c, c, -c], [-c, c, -c], [-c, -c, c], [c, -c, c], [c, c, c], [-c, c, c]];
    const faces = [[0, 3, 2, 1], [4, 5, 6, 7], [0, 1, 5, 4], [2, 3, 7, 6], [1, 2, 6, 5], [3, 0, 4, 7]];
    const positions: number[] = [];
    const normals: number[] = [];
    const indices: number[] = [];
    for (const f of faces) {
      const n = (() => {
        const a = corners[f[0]];
        const b = corners[f[1]];
        const d = corners[f[2]];
        const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
        const v = [d[0] - a[0], d[1] - a[1], d[2] - a[2]];
        const x = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
        const l = Math.hypot(x[0], x[1], x[2]);
        return [x[0] / l, x[1] / l, x[2] / l];
      })();
      const base = positions.length / 3;
      for (const i of f) {
        positions.push(...corners[i]);
        normals.push(...n);
      }
      indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
    }
    const chunk: ArChunk = { positions: new Float32Array(positions), normals: new Float32Array(normals), indices: new Uint32Array(indices), uvs: null, uvs2: null };
    const inst = instanceFromPreset('m1', 'OAK', 200)!;
    const bounds = { min: [-c, -c, -c] as [number, number, number], max: [c, c, c] as [number, number, number] };
    const baked = await bakeChunk(chunk, inst, { partId: 'p', bounds, up: null, size: 256 }, 'Oak');
    expect(baked.unwrapped).toBe(true);
    expect(baked.uvs).not.toBeNull();
    expect(baked.chunk.positions.length).toBe(36 * 3);
    expect(uvsUsable(baked.uvs, baked.chunk.indices)).toBe(true);
    const graph = familyBakeGraph(inst)!;
    const program = compileGraph(graph).program!;
    let k = -1;
    for (let pc = 0; pc < program.code.length; pc += 6) if (program.code[pc] === OP.WOOD) k = program.code[pc + 5];
    const recipe = recipeOf(PATTERN_WOOD, program.consts, k)!;
    const place = patternPlacements(program, bounds)!(k, PATTERN_WOOD)!;
    let compared = 0;
    const S = 256;
    for (let t = 0; t < baked.chunk.indices.length; t += 3) {
      const ids = [baked.chunk.indices[t], baked.chunk.indices[t + 1], baked.chunk.indices[t + 2]];
      const U = ids.map((i) => [baked.uvs![i * 2], baked.uvs![i * 2 + 1]]);
      const cu = (U[0][0] + U[1][0] + U[2][0]) / 3;
      const cv = (U[0][1] + U[1][1] + U[2][1]) / 3;
      // The centre of the texel that holds the middle of the triangle, and the point of the part there.
      const q = [(Math.floor(cu * S) + 0.5) / S, (Math.floor(cv * S) + 0.5) / S];
      const det = (U[1][0] - U[0][0]) * (U[2][1] - U[0][1]) - (U[2][0] - U[0][0]) * (U[1][1] - U[0][1]);
      const l1 = ((q[0] - U[0][0]) * (U[2][1] - U[0][1]) - (U[2][0] - U[0][0]) * (q[1] - U[0][1])) / det;
      const l2 = ((U[1][0] - U[0][0]) * (q[1] - U[0][1]) - (q[0] - U[0][0]) * (U[1][1] - U[0][1])) / det;
      if (l1 < 0 || l2 < 0 || l1 + l2 > 1) continue;
      const P = [0, 1, 2].map((a) => baked.chunk.positions[ids[0] * 3 + a] * (1 - l1 - l2) + baked.chunk.positions[ids[1] * 3 + a] * l1 + baked.chunk.positions[ids[2] * 3 + a] * l2);
      const want = sampleAt(recipe, place, P as [number, number, number], [0, 0, 1], [0, 0, 1]).baseColor;
      const got = texel(baked.material.color!, q as [number, number]);
      [0, 1, 2].forEach((ch) => expect(Math.abs(got[ch] - srgbByte(want[ch])), `triangle ${t / 3} channel ${ch}`).toBeLessThanOrEqual(3));
      compared++;
    }
    expect(compared).toBeGreaterThanOrEqual(10);
  });
});

describe('the interface', () => {
  it('the application menu lists Export 3D, and the palette both formats', () => {
    expect(APP_MENU_LABEL_KEYS).toContain('menu.export3d');
    const store = createStore(cubeProject());
    const ctx = { store, ui: createUiStore(), services: {} as unknown as AppServices } as Ctx;
    const ids = paletteItems(ctx).map((i) => i.id);
    expect(ids).toContain('action:exportUsdz');
    expect(ids).toContain('action:exportGlb');
  });

  it('every string of the export exists in English and in Spanish, and Spanish is not the English left in place', () => {
    const keys = Object.keys(STRINGS.en).filter((k) => /^(ar\.|menu\.export(3d|Usdz|Glb)$|dialog\.(export)?(usdz|glb|Usdz|Glb)$)/.test(k)) as StringKey[];
    expect(keys.length).toBeGreaterThanOrEqual(30);
    for (const k of keys) {
      expect(STRINGS.en[k], k).toBeTruthy();
      expect(STRINGS.es[k], k).toBeTruthy();
      if (STRINGS.en[k].length > 20) expect(STRINGS.es[k], `${k} is translated`).not.toBe(STRINGS.en[k]);
    }
  });
});

describe('what the export sheet says it dropped', () => {
  it('always says the lights, the environment and the lens stay behind; glass and fine detail join it', () => {
    expect(arNotes(cubeProject('ABS_GLOSS'), opts()).map((n) => n.code)).toContain('environment');
    const codes = arNotes(cubeProject('PMMA'), opts()).map((n) => n.code);
    expect(codes).toContain('glass');
    const order = codes.map((c) => AR_NOTE_ORDER.indexOf(c));
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(arNotes(cubeProject('OAK'), opts()).map((n) => n.code)).toContain('anisotropy');
  });

  it('every note has its words in both languages', () => {
    for (const code of AR_NOTE_ORDER) {
      const k = `ar.note.${code}` as StringKey;
      expect(STRINGS.en[k], k).toBeTruthy();
      expect(STRINGS.es[k], k).toBeTruthy();
    }
  });
});

describe('the files', () => {
  it('a whole export gives a USDZ or a GLB with a name made from the product', async () => {
    const s = { ...cubeProject('ABS_GLOSS'), meta: { ...cubeProject().meta, name: 'Frasco Ñandú 2' } };
    const usdz = await exportAr(s, opts());
    expect(usdz.fileName).toBe('Frasco-Nandu-2.usdz');
    expect(usdz.blob.type).toBe('model/vnd.usdz+zip');
    expect(usdz.parts).toBe(1);
    expect(usdz.triangles).toBeGreaterThan(0);
    const glb = await exportAr(s, opts({ format: 'GLB' }));
    expect(glb.fileName).toBe('Frasco-Nandu-2.glb');
    expect(glb.blob.type).toBe('model/gltf-binary');
    expect(arFileBase('')).toBe('product');
  });

  it('a baked GLB comes back through the glTF importer with its maps as texture slots', async () => {
    const out = await exportAr(cubeProject('OAK', [0, 0, 50], 'Table'), opts({ format: 'GLB' }));
    const back = await importFile({ name: out.fileName, bytes: new Uint8Array(await out.blob.arrayBuffer()) });
    const [m] = Object.values(back.materials);
    expect(m.textures.color, 'colour map').not.toBeNull();
    expect(m.textures.color!.image).toMatchObject({ width: 512, height: 512 });
    expect(m.textures.normal, 'normal map').not.toBeNull();
    expect(m.textures.roughness, 'roughness map').not.toBeNull();
  });

  it('refuses an empty scene', async () => {
    await expect(exportAr(createInitialState(), opts())).rejects.toThrow('nothing to export');
  });

  it('a baked export is a real PNG inside: the USDZ holds files that start with the PNG signature', async () => {
    const usdz = await exportAr(cubeProject('OAK'), opts());
    const zip = readZip(new Uint8Array(await usdz.blob.arrayBuffer()));
    const png = zip.find((e) => e.name.endsWith('.png'))!;
    expect(Array.from(png.data.subarray(0, 8))).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  });
});
