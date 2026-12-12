// USDZ out, for AR (phase Y4): a USDA text layer of our own and the USDZ package around it.
//
// The layer (Pixar's text format, the subset Apple's AR Quick Look, Vision Pro and three's reader take): metres, Y up, one
// `Xform` for the product, one `Mesh` per part (points, vertex normals, triangles, `primvars:st`) bound to a `Material`
// whose `UsdPreviewSurface` reads the baked maps through `UsdUVTexture` and `UsdPrimvarReader_float2`. A material
// with no maps is its factors alone.
//
// The package is a ZIP of the layer first and the PNG maps after it, every entry stored (never compressed) and its data
// beginning on a 64-byte boundary, as the USDZ specification asks: the local header's extra field is padded to make it so.
// The writer is `io/zip.ts`'s format with that alignment; the reader of the tests is in tests/y4-export-ar.test.ts.

import { crc32 } from './image';
import { dosDateTime, uniqueNames } from './zip';
import type { ArImage, ArMaterial } from '../core/ar-bake';
import type { ArPrim, ArScene } from '../core/ar-export';

// --- Names ---------------------------------------------------------------------------------------------------

/** A USD identifier from a name: letters, digits and `_`, not starting with a digit, never empty. */
export function usdIdentifier(name: string): string {
  const s = name
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^A-Za-z0-9_]+/g, '_')
    .replace(/^_+(?=.)|_+$/g, '');
  if (s === '' || s === '_') return 'Part';
  return /^[0-9]/.test(s) ? `_${s}` : s;
}

/** The identifiers of a list of names, each unique among its siblings (`Part`, `Part_2`...). */
export function usdIdentifiers(names: readonly string[]): string[] {
  const taken = new Set<string>();
  return names.map((n) => {
    const base = usdIdentifier(n);
    let id = base;
    for (let i = 2; taken.has(id.toLowerCase()); i++) id = `${base}_${i}`;
    taken.add(id.toLowerCase());
    return id;
  });
}

// --- Numbers and lists ---------------------------------------------------------------------------------------------

/** A number to a tenth of a micrometre (metres) or seven digits: short, and never in a form USD cannot read. */
export function usdNumber(x: number): string {
  if (!Number.isFinite(x)) return '0';
  const r = Math.round(x * 1e7) / 1e7;
  return Object.is(r, -0) ? '0' : String(r);
}

const triple = (a: ArrayLike<number>, i: number): string => `(${usdNumber(a[i])}, ${usdNumber(a[i + 1])}, ${usdNumber(a[i + 2])})`;

function tupleList(a: ArrayLike<number>, per: 2 | 3): string {
  const out: string[] = [];
  for (let i = 0; i + per <= a.length; i += per) out.push(per === 3 ? triple(a, i) : `(${usdNumber(a[i])}, ${usdNumber(a[i + 1])})`);
  return `[${out.join(', ')}]`;
}

const intList = (a: ArrayLike<number>): string => `[${Array.from(a).join(', ')}]`;

// --- Files of a scene ---------------------------------------------------------------------------------------------------

/** Where each map of each material lives in the package. */
export interface ArFiles {
  /** Per material, the path of each map it has (`textures/Name_color.png`). */
  maps: { color?: string; orm?: string; normal?: string; emission?: string }[];
  /** The images and their paths, in the order they are written. */
  images: { path: string; image: ArImage }[];
}

/** The package's textures: named after their material, never twice the same name. */
export function arFiles(scene: Pick<ArScene, 'materials'>): ArFiles {
  const ids = usdIdentifiers(scene.materials.map((m) => m.name));
  const images: ArFiles['images'] = [];
  const maps = scene.materials.map((m, i) => {
    const out: ArFiles['maps'][number] = {};
    const add = (kind: 'color' | 'orm' | 'normal' | 'emission', suffix: string, img: ArImage | null) => {
      if (!img) return;
      const path = `textures/${ids[i]}_${suffix}.png`;
      out[kind] = path;
      images.push({ path, image: img });
    };
    add('color', 'color', m.color);
    add('orm', 'orm', m.orm);
    add('normal', 'normal', m.normal);
    add('emission', 'emission', m.emission);
    return out;
  });
  return { maps, images };
}

// --- The layer ------------------------------------------------------------------------------------------------------------

function meshBlock(p: ArPrim, id: string, material: string, pad: string): string {
  const tris = p.indices.length / 3;
  const lo = [Infinity, Infinity, Infinity];
  const hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < p.positions.length; i += 3) {
    for (let k = 0; k < 3; k++) {
      lo[k] = Math.min(lo[k], p.positions[i + k]);
      hi[k] = Math.max(hi[k], p.positions[i + k]);
    }
  }
  const lines = [
    `def Mesh "${id}" (`,
    '    prepend apiSchemas = ["MaterialBindingAPI"]',
    '    kind = "subcomponent"',
    ')',
    '{',
    `    float3[] extent = [${triple(lo, 0)}, ${triple(hi, 0)}]`,
    `    int[] faceVertexCounts = [${new Array(tris).fill(3).join(', ')}]`,
    `    int[] faceVertexIndices = ${intList(p.indices)}`,
    `    point3f[] points = ${tupleList(p.positions, 3)}`,
    `    normal3f[] normals = ${tupleList(p.normals, 3)} (`,
    '        interpolation = "vertex"',
    '    )',
  ];
  if (p.uvs) lines.push(`    texCoord2f[] primvars:st = ${tupleList(p.uvs, 2)} (`, '        interpolation = "vertex"', '    )');
  lines.push('    uniform token subdivisionScheme = "none"', `    rel material:binding = <${material}>`, '}');
  return lines.map((l) => pad + l).join('\n');
}

/** A colour as USD writes it: linear, three numbers. */
const rgb = (c: ArrayLike<number>): string => `(${usdNumber(c[0])}, ${usdNumber(c[1])}, ${usdNumber(c[2])})`;

/** The material of a surface: a UsdPreviewSurface and the readers of its maps. */
function materialBlock(m: ArMaterial, id: string, root: string, files: ArFiles['maps'][number], pad: string): string {
  const path = `${root}/${id}`;
  const L: string[] = [];
  const shader = (name: string, body: string[]) => L.push(`    def Shader "${name}"`, '    {', ...body.map((b) => `        ${b}`), '    }');
  const tex = (name: string, file: string, space: 'sRGB' | 'raw', extra: string[] = [], out: string[] = ['float3 outputs:rgb']) =>
    shader(name, [
      'uniform token info:id = "UsdUVTexture"',
      `asset inputs:file = @${file}@`,
      `float2 inputs:st.connect = <${path}/stReader.outputs:result>`,
      'token inputs:wrapS = "clamp"',
      'token inputs:wrapT = "clamp"',
      `token inputs:sourceColorSpace = "${space}"`,
      ...extra,
      ...out,
    ]);
  const surface: string[] = ['uniform token info:id = "UsdPreviewSurface"'];
  const textured = files.color || files.orm || files.normal || files.emission;
  surface.push(files.color ? `color3f inputs:diffuseColor.connect = <${path}/color.outputs:rgb>` : `color3f inputs:diffuseColor = ${rgb(m.baseColor)}`);
  surface.push(files.orm ? `float inputs:metallic.connect = <${path}/orm.outputs:b>` : `float inputs:metallic = ${usdNumber(m.metallic)}`);
  surface.push(files.orm ? `float inputs:roughness.connect = <${path}/orm.outputs:g>` : `float inputs:roughness = ${usdNumber(m.roughness)}`);
  // Glass has no scattering here: the part is as see-through as its transmission says, down to a floor, because a clear
  // sheet drawn at opacity 0 is not there at all in Quick Look.
  const opacity = Math.min(m.opacity, 1 - 0.9 * m.transmission);
  if (m.color && m.blend) surface.push(`float inputs:opacity.connect = <${path}/color.outputs:a>`);
  else surface.push(`float inputs:opacity = ${usdNumber(opacity)}`);
  surface.push(`float inputs:ior = ${usdNumber(m.ior)}`);
  surface.push(`float inputs:clearcoat = ${usdNumber(m.clearcoat)}`, `float inputs:clearcoatRoughness = ${usdNumber(m.clearcoatRoughness)}`);
  if (files.emission) surface.push(`color3f inputs:emissiveColor.connect = <${path}/emission.outputs:rgb>`);
  else surface.push(`color3f inputs:emissiveColor = ${rgb(m.emissive)}`);
  if (files.normal) surface.push(`normal3f inputs:normal.connect = <${path}/normal.outputs:rgb>`);
  surface.push('int inputs:useSpecularWorkflow = 0', 'token outputs:surface');
  L.push(`def Material "${id}"`, '{', `    token outputs:surface.connect = <${path}/surface.outputs:surface>`);
  shader('surface', surface);
  if (textured) {
    shader('stReader', ['uniform token info:id = "UsdPrimvarReader_float2"', 'token inputs:varname = "st"', 'float2 outputs:result']);
    if (files.color) tex('color', files.color, 'sRGB', [], ['float3 outputs:rgb', 'float outputs:a']);
    if (files.orm) tex('orm', files.orm, 'raw', [], ['float outputs:g', 'float outputs:b']);
    if (files.normal) tex('normal', files.normal, 'raw', ['float4 inputs:scale = (2, 2, 2, 1)', 'float4 inputs:bias = (-1, -1, -1, 0)']);
    if (files.emission) tex('emission', files.emission, 'sRGB', [`float4 inputs:scale = (${usdNumber(m.emissionScale)}, ${usdNumber(m.emissionScale)}, ${usdNumber(m.emissionScale)}, 1)`]);
  }
  L.push('}');
  return L.map((l) => pad + l).join('\n');
}

/** The text layer of a scene (`files` from `arFiles`). */
export function writeUsda(scene: ArScene, files: ArFiles = arFiles(scene)): string {
  const root = usdIdentifier(scene.name);
  const matIds = usdIdentifiers(scene.materials.map((m) => m.name));
  const meshIds = usdIdentifiers(scene.prims.map((p) => p.name));
  // A mesh and the Materials scope share the root's namespace: a part named "Materials" steps aside.
  const clash = meshIds.findIndex((id) => id.toLowerCase() === 'materials');
  if (clash >= 0) meshIds[clash] = `${meshIds[clash]}_part`;
  const out: string[] = [
    '#usda 1.0',
    '(',
    `    defaultPrim = "${root}"`,
    '    doc = "Written by Repackshot (phase Y4): real size in metres, Y up."',
    '    metersPerUnit = 1',
    '    upAxis = "Y"',
    ')',
    '',
    `def Xform "${root}" (`,
    '    kind = "component"',
    ')',
    '{',
  ];
  scene.prims.forEach((p, i) => {
    out.push(meshBlock(p, meshIds[i], `/${root}/Materials/${matIds[p.material]}`, '    '), '');
  });
  out.push('    def Scope "Materials"', '    {');
  scene.materials.forEach((m, i) => out.push(materialBlock(m, matIds[i], `/${root}/Materials`, files.maps[i], '        '), ''));
  if (out[out.length - 1] === '') out.pop();
  out.push('    }', '}', '');
  return out.join('\n');
}

// --- The package --------------------------------------------------------------------------------------------------------

/** The alignment of every file's data in a USDZ. */
export const USDZ_ALIGN = 64;
/** The extra-field id the padding goes under (the one Pixar's `usdzip` uses). */
const PAD_ID = 0x1986;

/**
 * A USDZ: the entries stored in the order given (the root layer first), each one's data beginning at a multiple of 64
 * bytes from the start of the file. The local header's extra field is the padding; the central directory repeats the
 * names, sizes and offsets and carries no extra.
 */
export function usdzPackage(entries: readonly { name: string; data: Uint8Array }[], date = new Date()): Uint8Array {
  const { date: dd, time: tt } = dosDateTime(date);
  const enc = new TextEncoder();
  const names = uniqueNames(entries.map((e) => e.name));
  const parts: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  entries.forEach((e, i) => {
    const nameBytes = enc.encode(names[i]);
    const base = 30 + nameBytes.length;
    // The data starts at offset + base + extra: pad the extra field up to the boundary (a field is 4 bytes of header + body).
    let extra = (USDZ_ALIGN - ((offset + base) % USDZ_ALIGN)) % USDZ_ALIGN;
    if (extra > 0 && extra < 4) extra += USDZ_ALIGN;
    const crc = crc32(e.data);
    const local = new Uint8Array(base + extra);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, 0x0800, true);
    lv.setUint16(8, 0, true);
    lv.setUint16(10, tt, true);
    lv.setUint16(12, dd, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, e.data.length, true);
    lv.setUint32(22, e.data.length, true);
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, extra, true);
    local.set(nameBytes, 30);
    if (extra > 0) {
      lv.setUint16(base, PAD_ID, true);
      lv.setUint16(base + 2, extra - 4, true);
    }
    const dir = new Uint8Array(46 + nameBytes.length);
    const dv = new DataView(dir.buffer);
    dv.setUint32(0, 0x02014b50, true);
    dv.setUint16(4, 20, true);
    dv.setUint16(6, 20, true);
    dv.setUint16(8, 0x0800, true);
    dv.setUint16(10, 0, true);
    dv.setUint16(12, tt, true);
    dv.setUint16(14, dd, true);
    dv.setUint32(16, crc, true);
    dv.setUint32(20, e.data.length, true);
    dv.setUint32(24, e.data.length, true);
    dv.setUint16(28, nameBytes.length, true);
    dv.setUint32(42, offset, true);
    dir.set(nameBytes, 46);
    parts.push(local, e.data);
    central.push(dir);
    offset += local.length + e.data.length;
  });
  const directory = central.reduce((n, d) => n + d.length, 0);
  const end = new Uint8Array(22);
  const ev = new DataView(end.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, directory, true);
  ev.setUint32(16, offset, true);
  const all = [...parts, ...central, end];
  const out = new Uint8Array(all.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of all) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

/** The USDZ of a scene: the layer, then the maps; `png` encodes an image (the orchestrator's, which is async, has done it). */
export function writeUsdz(scene: ArScene, png: (image: ArImage) => Uint8Array, date?: Date): Uint8Array {
  const files = arFiles(scene);
  const layer = new TextEncoder().encode(writeUsda(scene, files));
  const root = `${usdIdentifier(scene.name)}.usda`;
  return usdzPackage([{ name: root, data: layer }, ...files.images.map((f) => ({ name: f.path, data: png(f.image) }))], date);
}
