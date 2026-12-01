// Vertex colours (painted in Nomad or ZBrush, scans) have no place in the model yet: every reader says so in
// the sheet's notes instead of dropping them quietly, and a file without them says nothing.

import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { importFile } from '../src/io/import';
import { convertScene } from '../src/io/three-scene';
import { encode } from './io-helpers';

const NOTE = { code: 'vertexColors', params: {} };

/** A GLB of one triangle, with a COLOR_0 (Nomad's vertex paint) when asked. */
function glb(colours: boolean): Uint8Array {
  const data = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, ...(colours ? [1, 0, 0, 0, 1, 0, 0, 0, 1] : [])]);
  const json = JSON.stringify({
    asset: { version: '2.0' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0, name: 'Sculpt' }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0, ...(colours ? { COLOR_0: 1 } : {}) } }] }],
    accessors: [
      { bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [0, 0, 0], max: [1, 1, 0] },
      ...(colours ? [{ bufferView: 0, byteOffset: 36, componentType: 5126, count: 3, type: 'VEC3' }] : []),
    ],
    bufferViews: [{ buffer: 0, byteLength: data.byteLength }],
    buffers: [{ byteLength: data.byteLength }],
  });
  const j = new TextEncoder().encode(json + ' '.repeat((4 - (json.length % 4)) % 4));
  const total = 12 + 8 + j.length + 8 + data.byteLength;
  const out = new Uint8Array(total);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, 0x46546c67, true);
  dv.setUint32(4, 2, true);
  dv.setUint32(8, total, true);
  dv.setUint32(12, j.length, true);
  dv.setUint32(16, 0x4e4f534a, true);
  out.set(j, 20);
  const o = 20 + j.length;
  dv.setUint32(o, data.byteLength, true);
  dv.setUint32(o + 4, 0x004e4942, true);
  out.set(new Uint8Array(data.buffer), o + 8);
  return out;
}
const quad = 'f 1 2 3\nf 1 3 4\n';

describe('vertex colours are said, never dropped quietly', () => {
  it('OBJ: `v x y z r g b` and ZBrush #MRGB polypaint', async () => {
    const painted = 'v 0 0 0 1 0 0\nv 1 0 0 0 1 0\nv 1 1 0 0 0 1\nv 0 1 0 1 1 1\n' + quad;
    expect((await importFile({ name: 'painted.obj', bytes: encode(painted) })).notes).toContainEqual(NOTE);
    const zbrush = 'v 0 0 0\nv 1 0 0\nv 1 1 0\nv 0 1 0\n#MRGB ff102030ff102030\n' + quad;
    expect((await importFile({ name: 'zbrush.obj', bytes: encode(zbrush) })).notes).toContainEqual(NOTE);
    const plain = 'v 0 0 0\nv 1 0 0\nv 1 1 0\nv 0 1 0\n' + quad;
    expect((await importFile({ name: 'plain.obj', bytes: encode(plain) })).notes).not.toContainEqual(NOTE);
  });

  it('glTF (what Nomad exports): COLOR_0', async () => {
    expect((await importFile({ name: 'sculpt.glb', bytes: glb(true) })).notes).toContainEqual(NOTE);
    expect((await importFile({ name: 'sculpt.glb', bytes: glb(false) })).notes).not.toContainEqual(NOTE);
  });

  it('the formats read through three (glTF, FBX, DAE, USD, 3MF, 3DM): a mesh with a colour attribute', () => {
    const geometry = (colours: boolean) => {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, 1, 0, 0, 0, 1, 0], 3));
      if (colours) g.setAttribute('color', new THREE.Float32BufferAttribute([1, 0, 0, 0, 1, 0, 0, 0, 1], 3));
      return g;
    };
    const scene = (colours: boolean) => {
      const root = new THREE.Group();
      const holder = new THREE.Group();
      holder.add(new THREE.Mesh(geometry(colours), new THREE.MeshStandardMaterial()));
      root.add(holder);
      return root;
    };
    expect(convertScene(scene(true), { fileName: 'a.glb', format: 'GLTF' }).notes).toEqual([NOTE]);
    expect(convertScene(scene(false), { fileName: 'a.glb', format: 'GLTF' }).notes).toEqual([]);
  });
});
