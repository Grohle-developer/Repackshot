// The pixels of the lens effects (phase O6; the model is core/lens-effects.ts), on an exposed linear image `e`
// (w × h × 3, in place), called by `finishLinear` after the veil. In the order they are made:
//
//   dust and scratches  the front element's: specks and fine lines that take light away (multiply by 1 − a, a ≥ 0: never
//                       any added). Seen against bright, out-of-focus light and not in the dark (the opacity follows
//                       the local brightness), and more and sharper the further the lens is stopped down (`stopFactor`).
//                       Seeded: the same specks in every frame and every picture size.
//   ghosts              for each source (a cluster of bright blocks, at most LENS_FX.maxSources) and each of the lens's
//                       strongest ghosts: a copy of the source's light, spread over the iris's shape, at c + k (p − c),
//                       scaled by the ghost's reflectance product per band. Adds R_i R_j of the source's light.
//   star                the diffraction spikes of the iris's edges (n for n blades, 2n for odd n), tapering, each band as
//                       long as its wavelength. Adds a share of the source's light that grows with the f-number.
//   bloom               the light over LENS_FX.bloomThreshold, a share of it moved out by a wide kernel: energy kept.
//   halation            the film's: the luminance over LENS_FX.halationThreshold, spread by a narrower kernel and added
//                       with the red tint: adds that luminance times the gain, tinted.
//
// "Source" and "excess" are said of the exposed image: the part of a pixel over a threshold, with a soft knee.

import { LENS_FX, spikeAngles, stopFactor, unit, type LensFxPlan } from './lens-effects';

/** `gaussian` of core/image-finish.ts, passed in to keep the modules apart: a blur of `sigma` px of `a` (w × h × 3), `b` scratch. */
export type Blur = (a: Float32Array, b: Float32Array, w: number, h: number, sigma: number) => void;

export interface Pic {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** The part of a value `m` over `t`, with a soft knee of `k` each side: 0 under t − k, m − t over t + k. */
export function excessOf(m: number, t: number, k: number): number {
  if (!(m > t - k)) return 0;
  return m < t + k ? ((m - t + k) * (m - t + k)) / (4 * k) : m - t;
}

/** A small deterministic generator (the integer mixing of mulberry32): numbers in [0, 1). */
export function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const clamp01 = (v: number) => (v > 1 ? 1 : v > 0 ? v : 0);

// ------------------------------------------------------------------------------------------------ sources

/** A bright light of the picture: where its light is centred (px) and its excess light per channel. */
export interface Source {
  x: number;
  y: number;
  flux: [number, number, number];
  /** The sum of `flux`. */
  energy: number;
}

/**
 * The brightest lights of an exposed image: its excess over `threshold` collected in blocks of about a 72nd of the
 * picture's height, then the strongest block taken with the blocks within two of it as one source, again, at most `max`
 * times, stopping at a source a thousandth as strong as the first. Ties go to the first block (reading order).
 */
export function findSources(e: Float32Array, w: number, h: number, lines: number, threshold: number, max: number): Source[] {
  const d = Math.max(2, Math.round(lines / 72));
  const bw = Math.ceil(w / d);
  const bh = Math.ceil(h / d);
  const n = bw * bh;
  const E = new Float32Array(n);
  const FX = new Float64Array(n);
  const FY = new Float64Array(n);
  const F = new Float32Array(n * 3);
  const knee = threshold / 4;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const p = (y * w + x) * 3;
      const m = Math.max(e[p], e[p + 1], e[p + 2]);
      if (!(m > threshold - knee)) continue;
      const share = excessOf(m, threshold, knee) / m;
      const q = Math.floor(y / d) * bw + Math.floor(x / d);
      const r = e[p] * share;
      const g = e[p + 1] * share;
      const b = e[p + 2] * share;
      const s = r + g + b;
      F[q * 3] += r;
      F[q * 3 + 1] += g;
      F[q * 3 + 2] += b;
      E[q] += s;
      FX[q] += s * (x + 0.5);
      FY[q] += s * (y + 0.5);
    }
  }
  const out: Source[] = [];
  let first = 0;
  for (let k = 0; k < max; k++) {
    let best = -1;
    let bestE = 0;
    for (let q = 0; q < n; q++) {
      if (E[q] > bestE) {
        bestE = E[q];
        best = q;
      }
    }
    if (best < 0 || (k > 0 && bestE < first * 1e-3)) break;
    if (k === 0) first = bestE;
    const bx = best % bw;
    const by = Math.floor(best / bw);
    let energy = 0;
    let sx = 0;
    let sy = 0;
    const flux: [number, number, number] = [0, 0, 0];
    for (let yy = Math.max(0, by - 2); yy <= Math.min(bh - 1, by + 2); yy++) {
      for (let xx = Math.max(0, bx - 2); xx <= Math.min(bw - 1, bx + 2); xx++) {
        const q = yy * bw + xx;
        if (!(E[q] > 0)) continue;
        energy += E[q];
        sx += FX[q];
        sy += FY[q];
        flux[0] += F[q * 3];
        flux[1] += F[q * 3 + 1];
        flux[2] += F[q * 3 + 2];
        E[q] = 0;
      }
    }
    out.push({ x: sx / energy, y: sy / energy, flux, energy });
  }
  return out;
}

// ------------------------------------------------------------------------------------------------ ghosts

/** The iris as a shape: how far inside it a point (in units of its circumradius) is, 1 on the edge. */
interface Iris {
  /** How far inside the iris (in circumradii) a point is: 1 on its edge. */
  metric: (u: number, v: number) => number;
  /** Its area in circumradii squared (π for a circle). */
  area: number;
}

function irisShape(blades: number, roundness: number, rotationRad: number): Iris {
  const metric = irisMetric(blades, roundness, rotationRad);
  // The area by counting a 96 × 96 grid over [−1.1, 1.1]²: for the big ghosts, whose weights are not summed pixel by pixel.
  const cells = 96;
  const side = 2.2 / cells;
  let inside = 0;
  for (let j = 0; j < cells; j++) for (let i = 0; i < cells; i++) if (metric(-1.1 + (i + 0.5) * side, -1.1 + (j + 0.5) * side) <= 1) inside++;
  return { metric, area: inside * side * side };
}

function irisMetric(blades: number, roundness: number, rotationRad: number): (u: number, v: number) => number {
  const n = Math.round(blades);
  if (!(n >= 3)) return (u, v) => Math.sqrt(u * u + v * v);
  const nx: number[] = [];
  const ny: number[] = [];
  for (let m = 0; m < n; m++) {
    const [c, s] = unit(rotationRad + Math.PI / n + (2 * Math.PI * m) / n);
    nx.push(c);
    ny.push(s);
  }
  const apothem = unit(Math.PI / n)[0];
  const rho = clamp01(roundness);
  return (u, v) => {
    let mp = -Infinity;
    for (let m = 0; m < n; m++) {
      const q = u * nx[m] + v * ny[m];
      if (q > mp) mp = q;
    }
    return (1 - rho) * (mp / apothem) + rho * Math.sqrt(u * u + v * v);
  };
}

/** The edge of a ghost as a fraction of its radius: its circle of confusion, from a nearly focused ghost (small `spread`) to a strongly defocused one. */
export function ghostEdge(spread: number): number {
  const E = LENS_FX.ghostEdge;
  return E.min + ((E.max - E.min) * spread) / (spread + 1);
}

/**
 * Adds `colour` spread over the iris shape of radius `r` px at (cx, cy), with an edge `edge · r` wide (px) that falls
 * smoothly from full to nothing across the rim (a smoothstep of the iris metric: the defocused image of an extended
 * source, not a cut-out). The weights sum to 1, so the total added is `colour`; light is only ever added.
 */
function splatShape(e: Float32Array, w: number, h: number, cx: number, cy: number, r: number, iris: Iris, colour: readonly [number, number, number], edge: number): void {
  const metric = iris.metric;
  // Half-width of the soft rim in metric units: the rim runs from 1 − half to 1 + half (never under a pixel).
  const half = Math.max(edge / 2, 0.5 / r);
  const reach = r * (1 + half) + 1;
  const x0 = Math.floor(cx - reach);
  const x1 = Math.ceil(cx + reach);
  const y0 = Math.floor(cy - reach);
  const y1 = Math.ceil(cy + reach);
  const weight = (x: number, y: number) => {
    const m = metric((x + 0.5 - cx) / r, (y + 0.5 - cy) / r);
    const t = (1 + half - m) / (2 * half);
    return t >= 1 ? 1 : t <= 0 ? 0 : t * t * (3 - 2 * t);
  };
  // Small ghosts: the weights summed pixel by pixel; big ones: the shape's area (the rim is symmetric about the edge).
  let sum = 0;
  if (r <= 24) {
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) sum += weight(x, y);
  } else {
    sum = iris.area * r * r;
  }
  if (!(sum > 0)) return;
  const k = 1 / sum;
  for (let y = Math.max(0, y0); y <= Math.min(h - 1, y1); y++) {
    for (let x = Math.max(0, x0); x <= Math.min(w - 1, x1); x++) {
      const a = weight(x, y) * k;
      if (a <= 0) continue;
      const p = (y * w + x) * 3;
      e[p] += colour[0] * a;
      e[p + 1] += colour[1] * a;
      e[p + 2] += colour[2] * a;
    }
  }
}

/** A ghost's radius on the picture, px: its spread (a fraction of the entrance pupil, f / 2N long), at least the minimum. */
export function ghostRadiusPx(spread: number, fPx: number, fNumber: number, lines: number): number {
  const r = (spread * fPx) / (2 * Math.max(fNumber, 0.5));
  return Math.max(LENS_FX.ghostRadius.min * lines, r);
}

function drawGhosts(e: Float32Array, w: number, h: number, pic: Pic, plan: LensFxPlan, sources: readonly Source[]): void {
  const gh = plan.ghosts;
  if (!gh) return;
  const cx = pic.x + pic.width / 2;
  const cy = pic.y + pic.height / 2;
  const fPx = plan.focalOverSensor * Math.max(pic.width, pic.height);
  const rot = (plan.iris.rotationDeg * Math.PI) / 180;
  const upright = irisShape(plan.iris.blades, plan.iris.roundness, rot);
  const turned = irisShape(plan.iris.blades, plan.iris.roundness, rot + Math.PI);
  for (const s of sources) {
    for (const g of gh.list) {
      // Each band is its own ghost: its own place and size (the glass's index at that wavelength), its own reflectance.
      // Bands that coincide (a glass without dispersion) are drawn in one go.
      const same = g.bands.every((b) => b.k === g.bands[0].k && b.spread === g.bands[0].spread);
      const groups: number[][] = same ? [[0, 1, 2]] : [[0], [1], [2]];
      for (const bandsOf of groups) {
        const ref = g.bands[bandsOf[0]];
        const r = ghostRadiusPx(ref.spread, fPx, plan.fNumber, pic.height);
        const colour: [number, number, number] = [0, 0, 0];
        for (const c of bandsOf) colour[c] = s.flux[c] * g.colour[c] * gh.gain;
        // A ghost wider than a few pictures is skipped (too faint, too costly), and so is one whose brightest pixel,
        // about its light over the disc's area, would be too faint to show.
        if (r > LENS_FX.ghostRadius.max * pic.height) continue;
        if (Math.max(colour[0], colour[1], colour[2]) / (Math.PI * r * r) < LENS_FX.ghostFloor) continue;
        splatShape(e, w, h, cx + ref.k * (s.x - cx), cy + ref.k * (s.y - cy), r, ref.k < 0 ? turned : upright, colour, ghostEdge(ref.spread));
      }
    }
  }
}

// ------------------------------------------------------------------------------------------------ the star

/**
 * The profile of a spike at `t` px of a length `len`: the diffraction pattern's 1/r² fall-off from a core a sixth of the
 * length wide (the real core is a pixel or so, but a picture's highlights are not the hundred thousand times white of a
 * real sun, so the spike is carried further), tapering linearly to nothing at the tip.
 */
export function spikeWeight(t: number, len: number): number {
  const t0 = Math.max(1, len / 6);
  const x = t / t0;
  const taper = 1 - t / len;
  return taper > 0 ? taper / (1 + x * x) : 0;
}

function splat1(e: Float32Array, w: number, h: number, x: number, y: number, c: number, v: number): void {
  const fx = x - 0.5;
  const fy = y - 0.5;
  const x0 = Math.floor(fx);
  const y0 = Math.floor(fy);
  const tx = fx - x0;
  const ty = fy - y0;
  for (let j = 0; j < 2; j++) {
    const yy = y0 + j;
    if (yy < 0 || yy >= h) continue;
    const wy = j === 0 ? 1 - ty : ty;
    for (let i = 0; i < 2; i++) {
      const xx = x0 + i;
      if (xx < 0 || xx >= w) continue;
      e[(yy * w + xx) * 3 + c] += v * wy * (i === 0 ? 1 - tx : tx);
    }
  }
}

function drawStar(e: Float32Array, w: number, h: number, pic: Pic, plan: LensFxPlan, sources: readonly Source[]): void {
  const st = plan.star;
  if (!st) return;
  const angles = spikeAngles(st.blades, plan.iris.rotationDeg);
  if (angles.length === 0) return;
  const n = plan.fNumber;
  const share = (st.gain * LENS_FX.starGain * stopFactor(n)) / angles.length;
  if (!(share > 0)) return;
  const len = Math.min(0.6 * pic.height, LENS_FX.starLength * pic.height * Math.sqrt(Math.max(n, 0.5) / LENS_FX.stopRef));
  const dirs = angles.map((a) => unit(a));
  for (let c = 0; c < 3; c++) {
    const lc = len * LENS_FX.starBands[c];
    let total = 0;
    for (let t = 0; t <= lc; t++) total += spikeWeight(t, lc);
    if (!(total > 0)) continue;
    for (const s of sources) {
      const v = (s.flux[c] * share) / total;
      if (!(v > 0)) continue;
      for (const [ux, uy] of dirs) {
        for (let t = 0; t <= lc; t++) {
          const a = v * spikeWeight(t, lc);
          if (a <= 0) continue;
          const x = s.x + ux * t;
          const y = s.y + uy * t;
          // A line about two pixels wide: the centre and a quarter each side, across.
          splat1(e, w, h, x, y, c, a * 0.5);
          splat1(e, w, h, x - uy, y + ux, c, a * 0.25);
          splat1(e, w, h, x + uy, y - ux, c, a * 0.25);
        }
      }
    }
  }
}

// ------------------------------------------------------------------------------------------------ bloom and halation

/**
 * `hi` (w × h × 3) spread by the Gaussians `sigmas` (fractions of `lines`) with `shares`, each channel's total kept
 * equal to `hi`'s: made on a smaller copy and laid back bilinearly, as the glow and the veil are.
 */
export function spreadLight(hi: Float32Array, w: number, h: number, lines: number, sigmas: readonly number[], shares: readonly number[], blur: Blur): Float32Array {
  const d = Math.max(1, Math.round(lines / 180));
  const sw = Math.ceil(w / d);
  const sh = Math.ceil(h / d);
  const small = new Float32Array(sw * sh * 3);
  const counts = new Float32Array(sw * sh);
  const total = [0, 0, 0];
  for (let y = 0; y < h; y++) {
    const sy = Math.floor(y / d);
    for (let x = 0; x < w; x++) {
      const p = (y * w + x) * 3;
      const q = sy * sw + Math.floor(x / d);
      counts[q]++;
      for (let c = 0; c < 3; c++) {
        small[q * 3 + c] += hi[p + c];
        total[c] += hi[p + c];
      }
    }
  }
  const v = new Float32Array(hi.length);
  if (!(total[0] > 0 || total[1] > 0 || total[2] > 0)) return v;
  for (let q = 0; q < sw * sh; q++) {
    const c = counts[q] || 1;
    small[q * 3] /= c;
    small[q * 3 + 1] /= c;
    small[q * 3 + 2] /= c;
  }
  const scratch = new Float32Array(small.length);
  const mixed = new Float32Array(small.length);
  for (let k = 0; k < sigmas.length; k++) {
    const b = small.slice();
    blur(b, scratch, sw, sh, (sigmas[k] * lines) / d);
    for (let q = 0; q < b.length; q++) mixed[q] += b[q] * shares[k];
  }
  const got = [0, 0, 0];
  for (let y = 0; y < h; y++) {
    const fy = Math.max(0, Math.min(sh - 1, (y + 0.5) / d - 0.5));
    const y0 = Math.floor(fy);
    const y1 = Math.min(sh - 1, y0 + 1);
    const ty = fy - y0;
    for (let x = 0; x < w; x++) {
      const fx = Math.max(0, Math.min(sw - 1, (x + 0.5) / d - 0.5));
      const x0 = Math.floor(fx);
      const x1 = Math.min(sw - 1, x0 + 1);
      const tx = fx - x0;
      const p = (y * w + x) * 3;
      for (let c = 0; c < 3; c++) {
        const top = mixed[(y0 * sw + x0) * 3 + c] * (1 - tx) + mixed[(y0 * sw + x1) * 3 + c] * tx;
        const bottom = mixed[(y1 * sw + x0) * 3 + c] * (1 - tx) + mixed[(y1 * sw + x1) * 3 + c] * tx;
        const val = top * (1 - ty) + bottom * ty;
        v[p + c] = val;
        got[c] += val;
      }
    }
  }
  const scale = [0, 1, 2].map((c) => (got[c] > 0 ? total[c] / got[c] : 0));
  for (let p = 0; p < v.length; p += 3) {
    v[p] *= scale[0];
    v[p + 1] *= scale[1];
    v[p + 2] *= scale[2];
  }
  return v;
}

/** The excess of `e` over `threshold` (soft knee of a quarter of it), colour kept: w × h × 3. Null when there is none. */
function excessImage(e: Float32Array, threshold: number): Float32Array | null {
  const hi = new Float32Array(e.length);
  const knee = threshold / 4;
  let any = false;
  for (let p = 0; p < e.length; p += 3) {
    const m = Math.max(e[p], e[p + 1], e[p + 2]);
    if (!(m > threshold - knee)) continue;
    const share = excessOf(m, threshold, knee) / m;
    hi[p] = e[p] * share;
    hi[p + 1] = e[p + 1] * share;
    hi[p + 2] = e[p + 2] * share;
    any = true;
  }
  return any ? hi : null;
}

/** Bloom: `amount` (0 to 1) of the light over the threshold moved out by the wide kernel; each channel's total kept. */
export function bloomPass(e: Float32Array, w: number, h: number, lines: number, amount: number, blur: Blur): void {
  const hi = excessImage(e, LENS_FX.bloomThreshold);
  if (!hi) return;
  const v = spreadLight(hi, w, h, lines, LENS_FX.bloomSigma, LENS_FX.bloomShares, blur);
  const f = Math.min(1, amount) * LENS_FX.bloomMax;
  for (let p = 0; p < e.length; p++) e[p] = Math.max(0, e[p] - f * hi[p] + f * v[p]);
}

/** Halation: the luminance over the threshold, spread by the film-base kernel and added, tinted red. */
export function halationPass(e: Float32Array, w: number, h: number, lines: number, amount: number, blur: Blur): void {
  const hi = excessImage(e, LENS_FX.halationThreshold);
  if (!hi) return;
  for (let p = 0; p < hi.length; p += 3) {
    const l = 0.2126 * hi[p] + 0.7152 * hi[p + 1] + 0.0722 * hi[p + 2];
    hi[p] = l;
    hi[p + 1] = l;
    hi[p + 2] = l;
  }
  const v = spreadLight(hi, w, h, lines, LENS_FX.halationSigma, LENS_FX.halationShares, blur);
  const f = Math.min(1, amount) * LENS_FX.halationGain;
  const tint = LENS_FX.halationTint;
  for (let p = 0; p < e.length; p += 3) {
    const a = f * v[p];
    e[p] += a * tint[0];
    e[p + 1] += a * tint[1];
    e[p + 2] += a * tint[2];
  }
}

// ------------------------------------------------------------------------------------------------ dust and scratches

/** The brightness field the dust is seen against: the picture's luminance blurred wide, on blocks (nearest lookup). */
function brightness(e: Float32Array, w: number, h: number, lines: number, blur: Blur): (x: number, y: number) => number {
  const d = Math.max(1, Math.round(lines / 60));
  const sw = Math.ceil(w / d);
  const sh = Math.ceil(h / d);
  const small = new Float32Array(sw * sh * 3);
  const counts = new Float32Array(sw * sh);
  for (let y = 0; y < h; y++) {
    const sy = Math.floor(y / d);
    for (let x = 0; x < w; x++) {
      const p = (y * w + x) * 3;
      const q = sy * sw + Math.floor(x / d);
      counts[q]++;
      const l = 0.2126 * e[p] + 0.7152 * e[p + 1] + 0.0722 * e[p + 2];
      small[q * 3] += l;
      small[q * 3 + 1] += l;
      small[q * 3 + 2] += l;
    }
  }
  for (let q = 0; q < sw * sh; q++) {
    const c = counts[q] || 1;
    small[q * 3] /= c;
    small[q * 3 + 1] /= c;
    small[q * 3 + 2] /= c;
  }
  blur(small, new Float32Array(small.length), sw, sh, (0.04 * lines) / d);
  return (x, y) => {
    const bx = Math.max(0, Math.min(sw - 1, Math.floor(x / d)));
    const by = Math.max(0, Math.min(sh - 1, Math.floor(y / d)));
    return small[(by * sw + bx) * 3];
  };
}

/** How much of its opacity a speck has over a background of brightness `b`: 0 in the dark, near 1 in bright light. */
export function dustGate(b: number): number {
  return b > 0 ? b / (b + LENS_FX.dustHalf) : 0;
}

/**
 * Dust specks and scratches, seeded: speck i is the same whatever the amount (the amount sets how many of the same
 * list are drawn), at the same place of every picture size (positions are fractions of the picture, sizes of its height).
 */
export function dustAndScratches(e: Float32Array, w: number, h: number, pic: Pic, plan: LensFxPlan, blur: Blur): void {
  const lines = pic.height;
  const vis = stopFactor(plan.fNumber);
  if (!(vis > 0)) return;
  const bright = brightness(e, w, h, lines, blur);
  const hard = 0.15 + 0.85 * (1 - vis);
  const nDust = Math.round(plan.dust * LENS_FX.dustMax);
  const rd = seeded(plan.seed);
  for (let i = 0; i < nDust; i++) {
    const cx = pic.x + rd() * pic.width;
    const cy = pic.y + rd() * pic.height;
    const u = rd();
    const r = Math.max(1.5, lines * (0.003 + 0.018 * u * u));
    const op = (0.2 + 0.5 * rd()) * vis;
    const gate = dustGate(bright(cx, cy));
    if (!(gate > 0)) continue;
    for (let y = Math.max(0, Math.floor(cy - r)); y <= Math.min(h - 1, Math.ceil(cy + r)); y++) {
      for (let x = Math.max(0, Math.floor(cx - r)); x <= Math.min(w - 1, Math.ceil(cx + r)); x++) {
        const dn = Math.sqrt((x + 0.5 - cx) * (x + 0.5 - cx) + (y + 0.5 - cy) * (y + 0.5 - cy)) / r;
        const a = op * gate * clamp01((1 - dn) / hard);
        if (a <= 0) continue;
        const p = (y * w + x) * 3;
        const t = 1 - a;
        e[p] *= t;
        e[p + 1] *= t;
        e[p + 2] *= t;
      }
    }
  }
  const nScratch = Math.round(plan.scratches * LENS_FX.scratchMax);
  const rs = seeded((plan.seed ^ 0x9e3779b9) >>> 0);
  const width = Math.max(1, lines * 0.001);
  for (let i = 0; i < nScratch; i++) {
    const sx = pic.x + rs() * pic.width;
    const sy = pic.y + rs() * pic.height;
    const [dx, dy] = unit(2 * Math.PI * rs());
    const len = lines * (0.06 + 0.3 * rs());
    const op = (0.2 + 0.4 * rs()) * vis;
    const ex = sx + dx * len;
    const ey = sy + dy * len;
    const pad = width * 2 + 1;
    for (let y = Math.max(0, Math.floor(Math.min(sy, ey) - pad)); y <= Math.min(h - 1, Math.ceil(Math.max(sy, ey) + pad)); y++) {
      for (let x = Math.max(0, Math.floor(Math.min(sx, ex) - pad)); x <= Math.min(w - 1, Math.ceil(Math.max(sx, ex) + pad)); x++) {
        const px = x + 0.5 - sx;
        const py = y + 0.5 - sy;
        const t = Math.max(0, Math.min(len, px * dx + py * dy));
        const ox = px - dx * t;
        const oy = py - dy * t;
        const dist = Math.sqrt(ox * ox + oy * oy);
        const line = clamp01(1 - dist / (width * 2));
        if (line <= 0) continue;
        const a = op * line * dustGate(bright(x, y));
        if (a <= 0) continue;
        const p = (y * w + x) * 3;
        const k = 1 - a;
        e[p] *= k;
        e[p + 1] *= k;
        e[p + 2] *= k;
      }
    }
  }
}

// ------------------------------------------------------------------------------------------------ all of them

/** Applies the lens effects of `plan` to the exposed image `e` (in place); `pic` is the picture inside it. */
export function applyLensFx(e: Float32Array, w: number, h: number, pic: Pic, plan: LensFxPlan, blur: Blur): void {
  if (plan.dust > 0 || plan.scratches > 0) dustAndScratches(e, w, h, pic, plan, blur);
  if (plan.ghosts || plan.star) {
    const sources = findSources(e, w, h, pic.height, LENS_FX.sourceThreshold, LENS_FX.maxSources);
    drawGhosts(e, w, h, pic, plan, sources);
    drawStar(e, w, h, pic, plan, sources);
  }
  if (plan.bloom > 0) bloomPass(e, w, h, pic.height, plan.bloom, blur);
  if (plan.halation > 0) halationPass(e, w, h, pic.height, plan.halation, blur);
}
