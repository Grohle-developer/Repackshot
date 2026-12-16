// G15: the engine's sample generator (rt-core sampler.rs) for the card: Owen-scrambled Sobol points, one independently scrambled sequence per
// pixel, in the engine's layout of the camera path's dimensions (two for the place in the pixel, two for the lens, then six for each of the
// first ten vertices: the light chosen, the point on it, the direction of the surface's lobe, the roulette). The card drew these from a PCG
// stream (uniform random numbers): on average the same picture, but for the same samples a noisier one, by as much as several times the variance
// where a small light's penumbra or a glossy lobe is what a pixel sees. The direction numbers are the engine's (Joe and Kuo, new-joe-kuo-6.21201,
// whose licence sampler.rs reproduces); tests/g15-gpu-converge.test.ts pins them, and the layout, to its source.
//
// What differs from the engine is the scramble's seeds: a hash of 32 bits (wgsl.ts `sob`), not the engine's of 64, so the points of a pixel are
// another scramble of the same sequence (the same stratification, other numbers).

/** sampler.rs `SOBOL_DIMENSIONS`. */
export const SOBOL_DIMENSIONS = 64;

/** sampler.rs `LAYOUT`: the Sobol dimension of each logical dimension. */
export const LAYOUT: readonly number[] = [
  0, 1, 11, 50, // camera, lens
  19, 2, 15, 10, 13, 20, // vertex 0
  21, 5, 27, 3, 59, 25, // vertex 1
  26, 6, 57, 18, 47, 28, // vertex 2
  31, 24, 44, 22, 58, 34, // vertex 3
  37, 49, 52, 4, 9, 39, // vertex 4
  41, 7, 12, 16, 29, 42, // vertex 5
  45, 8, 38, 14, 46, 48, // vertex 6
  51, 33, 36, 32, 56, 53, // vertex 7
  54, 35, 63, 43, 62, 55, // vertex 8
  60, 23, 30, 17, 40, 61, // vertex 9
];

/** sampler.rs: the logical dimensions of the camera, the lens and the path's vertices. */
export const DIM_CAMERA = 0;
export const DIM_LENS = 2;
export const DIM_FIRST_BOUNCE = 4;
export const DIMS_PER_BOUNCE = 6;
export const OFFSET_LIGHT_SELECT = 0;
export const OFFSET_LIGHT = 1;
export const OFFSET_BSDF = 3;
export const OFFSET_ROULETTE = 5;

/** sampler.rs `JOE_KUO`: degree, coefficients and the initial direction numbers of dimensions 2 to 64. */
export const JOE_KUO: readonly (readonly [number, number, readonly number[]])[] = [
  [1, 0, [1]],
  [2, 1, [1, 3]],
  [3, 1, [1, 3, 1]],
  [3, 2, [1, 1, 1]],
  [4, 1, [1, 1, 3, 3]],
  [4, 4, [1, 3, 5, 13]],
  [5, 2, [1, 1, 5, 5, 17]],
  [5, 4, [1, 1, 5, 5, 5]],
  [5, 7, [1, 1, 7, 11, 19]],
  [5, 11, [1, 1, 5, 1, 1]],
  [5, 13, [1, 1, 1, 3, 11]],
  [5, 14, [1, 3, 5, 5, 31]],
  [6, 1, [1, 3, 3, 9, 7, 49]],
  [6, 13, [1, 1, 1, 15, 21, 21]],
  [6, 16, [1, 3, 1, 13, 27, 49]],
  [6, 19, [1, 1, 1, 15, 7, 5]],
  [6, 22, [1, 3, 1, 15, 13, 25]],
  [6, 25, [1, 1, 5, 5, 19, 61]],
  [7, 1, [1, 3, 7, 11, 23, 15, 103]],
  [7, 4, [1, 3, 7, 13, 13, 15, 69]],
  [7, 7, [1, 1, 3, 13, 7, 35, 63]],
  [7, 8, [1, 3, 5, 9, 1, 25, 53]],
  [7, 14, [1, 3, 1, 13, 9, 35, 107]],
  [7, 19, [1, 3, 1, 5, 27, 61, 31]],
  [7, 21, [1, 1, 5, 11, 19, 41, 61]],
  [7, 28, [1, 3, 5, 3, 3, 13, 69]],
  [7, 31, [1, 1, 7, 13, 1, 19, 1]],
  [7, 32, [1, 3, 7, 5, 13, 19, 59]],
  [7, 37, [1, 1, 3, 9, 25, 29, 41]],
  [7, 41, [1, 3, 5, 13, 23, 1, 55]],
  [7, 42, [1, 3, 7, 3, 13, 59, 17]],
  [7, 50, [1, 3, 1, 3, 5, 53, 69]],
  [7, 55, [1, 1, 5, 5, 23, 33, 13]],
  [7, 56, [1, 1, 7, 7, 1, 61, 123]],
  [7, 59, [1, 1, 7, 9, 13, 61, 49]],
  [7, 62, [1, 3, 3, 5, 3, 55, 33]],
  [8, 14, [1, 3, 1, 15, 31, 13, 49, 245]],
  [8, 21, [1, 3, 5, 15, 31, 59, 63, 97]],
  [8, 22, [1, 3, 1, 11, 11, 11, 77, 249]],
  [8, 38, [1, 3, 1, 11, 27, 43, 71, 9]],
  [8, 47, [1, 1, 7, 15, 21, 11, 81, 45]],
  [8, 49, [1, 3, 7, 3, 25, 31, 65, 79]],
  [8, 50, [1, 3, 1, 1, 19, 11, 3, 205]],
  [8, 52, [1, 1, 5, 9, 19, 21, 29, 157]],
  [8, 56, [1, 3, 7, 11, 1, 33, 89, 185]],
  [8, 67, [1, 3, 3, 3, 15, 9, 79, 71]],
  [8, 70, [1, 3, 7, 11, 15, 39, 119, 27]],
  [8, 84, [1, 1, 3, 1, 11, 31, 97, 225]],
  [8, 97, [1, 1, 1, 3, 23, 43, 57, 177]],
  [8, 103, [1, 3, 7, 7, 17, 17, 37, 71]],
  [8, 115, [1, 3, 1, 5, 27, 63, 123, 213]],
  [8, 122, [1, 1, 3, 5, 11, 43, 53, 133]],
  [9, 8, [1, 3, 5, 5, 29, 17, 47, 173, 479]],
  [9, 13, [1, 3, 3, 11, 3, 1, 109, 9, 69]],
  [9, 16, [1, 1, 1, 5, 17, 39, 23, 5, 343]],
  [9, 22, [1, 3, 1, 5, 25, 15, 31, 103, 499]],
  [9, 25, [1, 1, 1, 11, 11, 17, 63, 105, 183]],
  [9, 44, [1, 1, 5, 11, 9, 29, 97, 231, 363]],
  [9, 47, [1, 1, 5, 15, 19, 45, 41, 7, 383]],
  [9, 52, [1, 3, 7, 7, 31, 19, 83, 137, 221]],
  [9, 55, [1, 1, 1, 3, 23, 15, 111, 223, 83]],
  [9, 59, [1, 1, 5, 13, 31, 15, 55, 25, 161]],
  [9, 62, [1, 1, 3, 13, 25, 47, 39, 87, 257]],
];

let matrices: Uint32Array | null = null;

/** sampler.rs `build_matrices`: the 32 direction numbers of every Sobol dimension (most significant first), dimension after dimension. */
export function sobolMatrices(): Uint32Array {
  if (matrices) return matrices;
  const out = new Uint32Array(SOBOL_DIMENSIONS * 32);
  for (let k = 0; k < 32; k++) out[k] = (1 << (31 - k)) >>> 0;
  for (let d = 1; d < SOBOL_DIMENSIONS; d++) {
    const [s, a, m] = JOE_KUO[d - 1];
    const v = out.subarray(d * 32, d * 32 + 32);
    for (let i = 0; i < 32; i++) {
      if (i < s) v[i] = (m[i] << (31 - i)) >>> 0;
      else {
        let value = (v[i - s] ^ (v[i - s] >>> s)) >>> 0;
        for (let k = 1; k < s; k++) if ((a >>> (s - 1 - k)) & 1) value = (value ^ v[i - k]) >>> 0;
        v[i] = value;
      }
    }
  }
  return (matrices = out);
}

/** sampler.rs `sobol`: the unscrambled point `index` of Sobol dimension `dim`, as a 32-bit fraction. */
export function sobol(dim: number, index: number): number {
  const m = sobolMatrices();
  let x = 0;
  for (let bits = index >>> 0, k = 0; bits !== 0; bits >>>= 1, k++) if (bits & 1) x ^= m[(dim % SOBOL_DIMENSIONS) * 32 + k];
  return x >>> 0;
}

const reverse = (x: number): number => {
  let v = x >>> 0;
  let r = 0;
  for (let i = 0; i < 32; i++, v >>>= 1) r = ((r << 1) | (v & 1)) >>> 0;
  return r;
};

/** sampler.rs `owen_scramble` (Burley 2020), as wgsl.ts `owen` does it. */
export function owenScramble(x: number, seed: number): number {
  let v = reverse(x);
  v = (v + seed) >>> 0;
  v = (v ^ Math.imul(v, 0x6c50b47c)) >>> 0;
  v = (v ^ Math.imul(v, 0xb82f1e52)) >>> 0;
  v = (v ^ Math.imul(v, 0xc7afe638)) >>> 0;
  v = (v ^ Math.imul(v, 0x8d22f6e6)) >>> 0;
  return reverse(v);
}

/**
 * The numbers the shader reads (wgsl.ts `sobolBits`): the 32 direction numbers of the Sobol dimension of each logical dimension (the layout
 * applied), each as its two halves of 16 bits (floats hold them exactly): 64 × 32 × 2 floats.
 */
export function sobolTable(): Float32Array {
  const m = sobolMatrices();
  const out = new Float32Array(SOBOL_DIMENSIONS * 64);
  for (let d = 0; d < SOBOL_DIMENSIONS; d++) {
    for (let k = 0; k < 32; k++) {
      const v = m[LAYOUT[d] * 32 + k];
      out[d * 64 + 2 * k] = v >>> 16;
      out[d * 64 + 2 * k + 1] = v & 0xffff;
    }
  }
  return out;
}
