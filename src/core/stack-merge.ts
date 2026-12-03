// Focus stacking, the merge (phase O5, SPEC §3.5): several shots of the same picture focused at different distances, put
// together in linear light. Two methods, both streaming: a shot is added as it comes and can be let go, so the memory is
// that of a couple of images whatever the number of shots.
//
// DEPTH (`DepthMerge`), the engine's way. The engine gives the exact depth of every pixel, so each pixel knows which
// focus it wants; it takes the two shots on either side of it, mixed in proportion. Depths are kept as the *blur
// coordinate* of core/focus-stack.ts: pixels of blur disc (diameter) from the near end of the range, 0 there and growing
// away from the camera. It is linear in the inverse of the distance, so a point at coordinate a, seen by a shot focused at
// coordinate b, is a disc |a − b| pixels wide, whatever a and b are.
//
// Which focus a pixel wants is not only its own depth. Behind the edge of something nearer, the shot that has the
// background sharp has that nearer thing as a wide disc laid over it: the light halo every stacking program leaves
// round an edge. A disc of radius (b − a) / 2 from a pixel at coordinate a reaches a neighbour r pixels away when
// b > a + 2r: so the focus a pixel may take is at most a + 2r for every pixel nearer than it, r away. That is the lower
// envelope of cones standing on the depth map (a grey erosion by a cone; `focusMap`), found for the whole image in two
// sweeps with the chamfer metric of Borgefors (1986), "Distance transformations in digital images". The price is said
// as it is: next to an edge, within the width of the nearer thing's disc, the background keeps some of its own blur.
// `HALO_SLOPE` sets how much of one is taken for how much of the other.
//
// CONTRAST (`ContrastMerge`), the photographer's way: the Laplacian pyramid of every shot (Burt and Adelson 1983, "The
// Laplacian pyramid as a compact image code"), at every place and scale the coefficient of the shot with the most local
// energy there (Burt and Kolczynski 1993, "Enhanced image capture through fusion"), and the pyramid put back together.
// It knows nothing of depth, so it also finds what is seen through glass or in a mirror, whose focus is not that of the
// surface; and it keeps the strongest noise of every shot and the halos of the discs.
//
// Both work on the engine's premultiplied RGBA. Pure functions and classes, no DOM.

/**
 * How fast the focus may go away from the camera beside a nearer edge, in pixels of blur disc per pixel of image: 2 is
 * the disc just touching (no halo at all, the widest band of blurred background), larger lets the disc's thin rim in.
 */
export const HALO_SLOPE = 2;
/** How much nearer still, in pixels of blur disc: the pixel's own width and the shot beyond the one that fits. */
export const HALO_MARGIN = 1.5;

/**
 * The coordinate each pixel is focused at: its own (`coord`, blur pixels, growing away), held back beside nearer things
 * so that their discs do not lie over it (see above), `margin` blur pixels more than the cone says. `slope` infinite: its
 * own, as it is. Two sweeps over the image, the 3 × 3 chamfer mask (1 and √2 a step), and one over the neighbours for the
 * margin (a pixel does not hold itself back). A coordinate may be any finite number; the result never exceeds `coord`.
 */
export function focusMap(coord: Float32Array, width: number, height: number, slope = HALO_SLOPE, margin = HALO_MARGIN): Float32Array {
  const out = Float32Array.from(coord);
  if (!Number.isFinite(slope) || !(slope > 0)) return out;
  const a = slope;
  const b = slope * Math.SQRT2;
  const w = width;
  const cone = Float32Array.from(coord);
  /** The least of `v` and what the neighbours one way along the sweep (`-1`: left and up) allow, over `less`. */
  const from = (src: Float32Array, x: number, y: number, way: number, v0: number, less: number): number => {
    const i = y * w + x;
    let v = v0;
    const side = x + way >= 0 && x + way < w;
    if (side) v = Math.min(v, src[i + way] + a - less);
    if (y + way >= 0 && y + way < height) {
      const r = i + way * w;
      v = Math.min(v, src[r] + a - less);
      if (x > 0) v = Math.min(v, src[r - 1] + b - less);
      if (x < w - 1) v = Math.min(v, src[r + 1] + b - less);
    }
    return v;
  };
  for (let y = 0; y < height; y++) for (let x = 0; x < w; x++) cone[y * w + x] = from(cone, x, y, -1, cone[y * w + x], 0);
  for (let y = height - 1; y >= 0; y--) for (let x = w - 1; x >= 0; x--) cone[y * w + x] = from(cone, x, y, 1, cone[y * w + x], 0);
  for (let y = 0; y < height; y++) for (let x = 0; x < w; x++) out[y * w + x] = from(cone, x, y, 1, from(cone, x, y, -1, coord[y * w + x], margin), margin);
  return out;
}

/**
 * The share of shot `i` in a pixel focused at coordinate `t`, for shots at the coordinates `shots` (growing): linear
 * between the two on either side, the first or the last alone beyond them. The shares of a pixel add up to 1.
 */
export function shotWeight(shots: readonly number[], i: number, t: number): number {
  const at = shots[i];
  if (t <= at) {
    if (i === 0) return 1;
    const before = shots[i - 1];
    return t <= before ? 0 : (t - before) / (at - before);
  }
  if (i === shots.length - 1) return 1;
  const after = shots[i + 1];
  return t >= after ? 0 : (after - t) / (after - at);
}

/** What a merge takes: shot `i`'s plane as sums of `samples` samples a pixel, `channels` floats a pixel. */
export interface StackMerge {
  add(i: number, sum: Float32Array, samples: number): void;
  /** The merged plane, as means (one sample a pixel). */
  result(): Float32Array;
}

/** The merge by depth: `focus` is the map of `focusMap`, `shots` the shots' coordinates, growing. */
export class DepthMerge implements StackMerge {
  private readonly out: Float32Array;

  constructor(
    private readonly focus: Float32Array,
    private readonly shots: readonly number[],
    private readonly channels = 4,
  ) {
    this.out = new Float32Array(focus.length * channels);
  }

  add(i: number, sum: Float32Array, samples: number): void {
    const { focus, shots, channels: ch, out } = this;
    if (sum.length !== out.length) throw new Error(`a shot of ${sum.length} values in a stack of ${out.length}`);
    const k = 1 / Math.max(1, samples);
    for (let p = 0; p < focus.length; p++) {
      const w = shotWeight(shots, i, focus[p]) * k;
      if (w === 0) continue;
      for (let c = 0; c < ch; c++) out[p * ch + c] += sum[p * ch + c] * w;
    }
  }

  /** A stack stopped after `done` shots: what the shots to come would have given is the last one's (`sum`) as it is. */
  fill(done: number, sum: Float32Array, samples: number): void {
    const { focus, shots, channels: ch, out } = this;
    if (done < 1 || done >= shots.length) return;
    const k = 1 / Math.max(1, samples);
    for (let p = 0; p < focus.length; p++) {
      if (focus[p] <= shots[done - 1]) continue;
      const w = (1 - shotWeight(shots, done - 1, focus[p])) * k;
      for (let c = 0; c < ch; c++) out[p * ch + c] += sum[p * ch + c] * w;
    }
  }

  result(): Float32Array {
    return this.out;
  }
}

// ------------------------------------------------------------------ the pyramid

interface Level {
  w: number;
  h: number;
  /** RGBA, premultiplied. */
  data: Float32Array;
}

const CH = 4;

/** One level down: the 5-tap binomial of Burt and Adelson (1 4 6 4 1)/16 each way, every other pixel; the border is held. */
export function pyramidDown(src: { w: number; h: number; data: Float32Array }): Level {
  const { w, h, data } = src;
  const W = (w + 1) >> 1;
  const H = (h + 1) >> 1;
  const row = new Float32Array(W * h * CH);
  const cx = (x: number) => (x < 0 ? 0 : x >= w ? w - 1 : x);
  for (let x = 0; x < W; x++) {
    const x0 = cx(2 * x - 2) * CH;
    const x1 = cx(2 * x - 1) * CH;
    const x2 = cx(2 * x) * CH;
    const x3 = cx(2 * x + 1) * CH;
    const x4 = cx(2 * x + 2) * CH;
    for (let y = 0; y < h; y++) {
      const o = y * w * CH;
      for (let c = 0; c < CH; c++) row[(y * W + x) * CH + c] = (data[o + x0 + c] + data[o + x4 + c] + 4 * (data[o + x1 + c] + data[o + x3 + c]) + 6 * data[o + x2 + c]) / 16;
    }
  }
  const out = new Float32Array(W * H * CH);
  const cy = (y: number) => (y < 0 ? 0 : y >= h ? h - 1 : y) * W * CH;
  for (let y = 0; y < H; y++) {
    const y0 = cy(2 * y - 2);
    const y1 = cy(2 * y - 1);
    const y2 = cy(2 * y);
    const y3 = cy(2 * y + 1);
    const y4 = cy(2 * y + 2);
    for (let i = 0; i < W * CH; i++) out[y * W * CH + i] = (row[y0 + i] + row[y4 + i] + 4 * (row[y1 + i] + row[y3 + i]) + 6 * row[y2 + i]) / 16;
  }
  return { w: W, h: H, data: out };
}

/** One level up, to `w` × `h`: the pixels spread over every other one and the same kernel, doubled (its even and odd taps). */
export function pyramidUp(src: { w: number; h: number; data: Float32Array }, w: number, h: number): Float32Array {
  const { w: W, h: H, data } = src;
  const row = new Float32Array(w * H * CH);
  const cx = (x: number) => (x < 0 ? 0 : x >= W ? W - 1 : x) * CH;
  for (let x = 0; x < w; x++) {
    const m = x >> 1;
    const a = cx(m - 1);
    const b = cx(m);
    const d = cx(m + 1);
    for (let y = 0; y < H; y++) {
      const o = y * W * CH;
      const q = (y * w + x) * CH;
      for (let c = 0; c < CH; c++) row[q + c] = x & 1 ? (data[o + b + c] + data[o + d + c]) / 2 : (data[o + a + c] + 6 * data[o + b + c] + data[o + d + c]) / 8;
    }
  }
  const out = new Float32Array(w * h * CH);
  const n = w * CH;
  const cy = (y: number) => (y < 0 ? 0 : y >= H ? H - 1 : y) * n;
  for (let y = 0; y < h; y++) {
    const m = y >> 1;
    const a = cy(m - 1);
    const b = cy(m);
    const d = cy(m + 1);
    for (let i = 0; i < n; i++) out[y * n + i] = y & 1 ? (row[b + i] + row[d + i]) / 2 : (row[a + i] + 6 * row[b + i] + row[d + i]) / 8;
  }
  return out;
}

/** The energy of a level's coefficients: |luminance|² + alpha², over a 3 × 3 window. */
function energyOf(l: Level): Float32Array {
  const { w, h, data } = l;
  const e = new Float32Array(w * h);
  for (let p = 0; p < e.length; p++) {
    const y = 0.2126 * data[p * CH] + 0.7152 * data[p * CH + 1] + 0.0722 * data[p * CH + 2];
    e[p] = y * y + data[p * CH + 3] * data[p * CH + 3];
  }
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let s = 0;
      for (let dy = -1; dy <= 1; dy++) {
        const yy = y + dy < 0 ? 0 : y + dy >= h ? h - 1 : y + dy;
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx < 0 ? 0 : x + dx >= w ? w - 1 : x + dx;
          s += e[yy * w + xx];
        }
      }
      out[y * w + x] = s;
    }
  }
  return out;
}

/** The merge by contrast: the best coefficient of every level kept as the shots come, the coarsest level averaged. */
export class ContrastMerge implements StackMerge {
  private readonly best: Level[] = [];
  private readonly energy: Float32Array[] = [];
  private base: Level | null = null;
  private shots = 0;
  private readonly levels: number;

  constructor(
    private readonly width: number,
    private readonly height: number,
  ) {
    // Down to a coarsest level of about 8 pixels on the short side.
    this.levels = Math.max(1, Math.floor(Math.log2(Math.max(2, Math.min(width, height)) / 8)));
  }

  add(_i: number, sum: Float32Array, samples: number): void {
    const k = 1 / Math.max(1, samples);
    const data = new Float32Array(sum.length);
    for (let i = 0; i < sum.length; i++) data[i] = sum[i] * k;
    let cur: Level = { w: this.width, h: this.height, data };
    for (let l = 0; l < this.levels; l++) {
      const down = pyramidDown(cur);
      const up = pyramidUp(down, cur.w, cur.h);
      for (let i = 0; i < up.length; i++) up[i] = cur.data[i] - up[i];
      const lap: Level = { w: cur.w, h: cur.h, data: up };
      const e = energyOf(lap);
      const best = this.best[l];
      if (!best) {
        this.best[l] = lap;
        this.energy[l] = e;
      } else {
        const was = this.energy[l];
        for (let p = 0; p < e.length; p++) {
          if (e[p] <= was[p]) continue;
          was[p] = e[p];
          for (let c = 0; c < CH; c++) best.data[p * CH + c] = up[p * CH + c];
        }
      }
      cur = down;
    }
    if (!this.base) this.base = cur;
    else for (let i = 0; i < cur.data.length; i++) this.base.data[i] += cur.data[i];
    this.shots++;
  }

  result(): Float32Array {
    if (!this.base) return new Float32Array(this.width * this.height * CH);
    let cur: Level = { ...this.base, data: this.base.data.map((v) => v / this.shots) };
    for (let l = this.levels - 1; l >= 0; l--) {
      const lap = this.best[l];
      const up = pyramidUp(cur, lap.w, lap.h);
      for (let i = 0; i < up.length; i++) up[i] += lap.data[i];
      cur = { w: lap.w, h: lap.h, data: up };
    }
    // Picking coefficients of different shots can undershoot: light and coverage are never negative, coverage never over 1.
    const out = cur.data;
    for (let i = 0; i < out.length; i += CH) {
      for (let c = 0; c < 3; c++) if (!(out[i + c] > 0)) out[i + c] = 0;
      out[i + 3] = out[i + 3] > 1 ? 1 : out[i + 3] > 0 ? out[i + 3] : 0;
    }
    return out;
  }
}
