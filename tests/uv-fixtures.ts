// Meshes for the UV editor's and the brush's tests (phases Y10, E7c): small, exact, and made here so that nothing in the
// importers is in the way.

import type { MeshData } from '../src/core/meshes';

/** A unit-sided flat grid of n x n quads in the plane z = 0 (millimetres: `size` wide), one set of UVs laid out as it is. */
export function gridMesh(n: number, size = 100, uvFn: (u: number, v: number) => [number, number] = (u, v) => [u, v]): MeshData {
  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  for (let j = 0; j <= n; j++) {
    for (let i = 0; i <= n; i++) {
      const u = i / n;
      const v = j / n;
      positions.push((u - 0.5) * size, (v - 0.5) * size, 0);
      normals.push(0, 0, 1);
      uvs.push(...uvFn(u, v));
    }
  }
  const indices: number[] = [];
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      const a = j * (n + 1) + i;
      const b = a + 1;
      const c = a + n + 1;
      const d = c + 1;
      indices.push(a, b, d, a, d, c);
    }
  }
  return { positions: Float32Array.from(positions), normals: Float32Array.from(normals), indices: Uint32Array.from(indices), uvs: Float32Array.from(uvs) };
}

/** A cube of side `s` centred on the origin: 24 vertices (flat normals), every face's UVs the whole unit square. */
export function cubeMesh(s = 100): MeshData {
  const h = s / 2;
  const faces: { n: [number, number, number]; u: [number, number, number]; v: [number, number, number] }[] = [
    { n: [1, 0, 0], u: [0, 1, 0], v: [0, 0, 1] },
    { n: [-1, 0, 0], u: [0, -1, 0], v: [0, 0, 1] },
    { n: [0, 1, 0], u: [-1, 0, 0], v: [0, 0, 1] },
    { n: [0, -1, 0], u: [1, 0, 0], v: [0, 0, 1] },
    { n: [0, 0, 1], u: [1, 0, 0], v: [0, 1, 0] },
    { n: [0, 0, -1], u: [1, 0, 0], v: [0, -1, 0] },
  ];
  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  faces.forEach((f, k) => {
    for (const [a, b] of [
      [-1, -1],
      [1, -1],
      [1, 1],
      [-1, 1],
    ]) {
      positions.push(h * (f.n[0] + a * f.u[0] + b * f.v[0]), h * (f.n[1] + a * f.u[1] + b * f.v[1]), h * (f.n[2] + a * f.u[2] + b * f.v[2]));
      normals.push(...f.n);
      uvs.push((a + 1) / 2, (b + 1) / 2);
    }
    const o = 4 * k;
    indices.push(o, o + 1, o + 2, o, o + 2, o + 3);
  });
  return { positions: Float32Array.from(positions), normals: Float32Array.from(normals), indices: Uint32Array.from(indices), uvs: Float32Array.from(uvs) };
}

/** A UV sphere of radius `r` with `seg` segments around and `rings` rings, smooth normals, no UVs. */
export function sphereMesh(r = 50, seg = 16, rings = 10): MeshData {
  const positions: number[] = [];
  const normals: number[] = [];
  for (let j = 0; j <= rings; j++) {
    const phi = (Math.PI * j) / rings;
    for (let i = 0; i <= seg; i++) {
      const th = (2 * Math.PI * (i % seg)) / seg;
      const n = [Math.sin(phi) * Math.cos(th), Math.sin(phi) * Math.sin(th), Math.cos(phi)];
      positions.push(r * n[0], r * n[1], r * n[2]);
      normals.push(...n);
    }
  }
  const indices: number[] = [];
  for (let j = 0; j < rings; j++) {
    for (let i = 0; i < seg; i++) {
      const a = j * (seg + 1) + i;
      const b = a + 1;
      const c = a + seg + 1;
      const d = c + 1;
      if (j > 0) indices.push(a, c, b);
      if (j < rings - 1) indices.push(b, c, d);
    }
  }
  return { positions: Float32Array.from(positions), normals: Float32Array.from(normals), indices: Uint32Array.from(indices) };
}

/** A patch of a cylinder (axis Z, radius `r`, `height` tall) spanning `spanDeg` degrees, `seg` x `rings` quads, smooth normals, no UVs: a label on a bottle. */
export function cylinderPatchMesh(r = 40, height = 60, spanDeg = 150, seg = 24, rings = 6): MeshData {
  const positions: number[] = [];
  const normals: number[] = [];
  for (let j = 0; j <= rings; j++) {
    for (let i = 0; i <= seg; i++) {
      const a = ((i / seg - 0.5) * spanDeg * Math.PI) / 180;
      positions.push(r * Math.sin(a), -r * Math.cos(a), (j / rings) * height);
      normals.push(Math.sin(a), -Math.cos(a), 0);
    }
  }
  const indices: number[] = [];
  for (let j = 0; j < rings; j++) {
    for (let i = 0; i < seg; i++) {
      const a = j * (seg + 1) + i;
      const b = a + 1;
      const c = a + seg + 1;
      const d = c + 1;
      indices.push(a, d, b, a, c, d);
    }
  }
  return { positions: Float32Array.from(positions), normals: Float32Array.from(normals), indices: Uint32Array.from(indices) };
}
