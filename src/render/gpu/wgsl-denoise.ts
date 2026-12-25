// G20: the engine's denoiser (engine/crates/rt-post/src/denoise.rs, E5b-1: an edge-avoiding a-trous filter guided by the exact passes and by the
// variance of each pixel) as compute passes. The filter in Rust is the reference: the same steps, parameters and order. What differs is the last
// bits of the numbers, and one step where the order of the pixels matters there and cannot here: a firefly takes the largest variance around it
// as it was before any was brought down.
//
// The passes, each over the rows of a band with its halo:
//   prep     the light with the base colour divided out (rgb) and the variance of its mean (w)
//   firefly  a pixel four times brighter than every neighbour on its surface is brought down
//   spread   where a pixel has fewer than four samples, its variance is that of the light around it
//   wavelet  a level of the filter: the variance blurred (3 x 3), then 25 taps `step` pixels apart
//   finish   the base colour multiplied back, as sums of the image's samples, blended with the noisy ones by the strength

import { DENOISE_PRESETS } from '../denoise';

/** Per preset: the levels of the filter and the radius of the spatial variance (denoise.rs `Preset`). */
export const FILTERS = { FULL: { levels: 5, radius: 3 }, VIEWPORT: { levels: 3, radius: 1 } } as const satisfies Record<keyof typeof DENOISE_PRESETS, { levels: number; radius: number }>;

/** Pixels a side of a workgroup. */
export const DENOISE_GROUP = 8;
/** Bytes of `Job`. */
export const DENOISE_JOB_BYTES = 64;

/** The entry points. */
export const DENOISE_PASSES = ['prep', 'firefly', 'spread', 'wavelet', 'finish'] as const;
export type DenoisePass = (typeof DENOISE_PASSES)[number];

export const WGSL_DENOISE = /* wgsl */ `
struct Job {
  width: u32, rows: u32,   // the band, with its halo
  first: u32,              // where its first pixel is in the image and the squares
  lo: u32,                 // the image's row it starts at (its blocks' samples)
  samples: f32,            // the samples of the image (the most of a pixel, with Finish by Noise)
  colour: f32,             // one over the samples of the guides' colour
  strength: f32,
  counted: u32,            // blocks a row of the samples of each block; 0: every pixel has the image's
  step: i32, radius: i32,
}
@group(0) @binding(0) var<uniform> job: Job;
/// The sums of the image (rgb, coverage) and those of the squared luminance of its samples.
@group(0) @binding(1) var<storage, read> image: array<vec4f>;
@group(0) @binding(2) var<storage, read> squares: array<f32>;
/// Two planes of the band (wgsl-guides.ts): the sum of the base colour and the surface; its normal and its depth.
@group(0) @binding(3) var<storage, read> guide: array<vec4f>;
@group(0) @binding(4) var<storage, read> counts: array<u32>;
@group(0) @binding(5) var<storage, read> was: array<vec4f>;
@group(0) @binding(6) var<storage, read_write> now: array<vec4f>;

const BLOCK = 8u;
const SIGMA_LUMINANCE = 4.0;
const SIGMA_DEPTH = 1.0;
const SIGMA_ALBEDO = 0.1;
const MIN_ALBEDO = 0.01;
const ENOUGH = 4.0;
const FIREFLY_RATIO = 4.0;
const FIREFLY_FLOOR = 0.05;
const KERNEL = array<f32, 5>(0.0625, 0.25, 0.375, 0.25, 0.0625);
const GAUSS = array<f32, 3>(0.25, 0.5, 0.25);

fn luminance(c: vec3f) -> f32 { return dot(c, vec3f(0.2126, 0.7152, 0.0722)); }
/// A number that is not finite is a zero (by its bits: a compiler may take for granted that there are none).
fn sound(c: vec3f) -> vec3f { return select(c, vec3f(0.0), (bitcast<vec3u>(c) & vec3u(0x7f800000u)) == vec3u(0x7f800000u)); }
fn unsound(c: vec3f) -> bool { return any((bitcast<vec3u>(c) & vec3u(0x7f800000u)) == vec3u(0x7f800000u)); }
fn inside(x: i32, y: i32) -> bool { return x >= 0 && y >= 0 && x < i32(job.width) && y < i32(job.rows); }
fn place(x: i32, y: i32) -> u32 { return u32(y) * job.width + u32(x); }
fn samplesOf(at: vec2u) -> f32 {
  if (job.counted == 0u) { return job.samples; }
  return max(1.0, f32(counts[((at.y + job.lo) / BLOCK) * job.counted + at.x / BLOCK]));
}
fn colourOf(p: u32) -> vec3f { return sound(guide[p].xyz * job.colour); }
fn deep(p: u32) -> vec4f { return guide[p + job.width * job.rows]; }

struct Here { surface: f32, n: vec3f, z: f32, dz: vec2f, a: vec3f }
/// The depth one pixel along an axis, by the neighbours on the same surface.
fn slope(z: f32, surface: f32, x: i32, y: i32, along: vec2i) -> f32 {
  let ax = x - along.x; let ay = y - along.y; let bx = x + along.x; let by = y + along.y;
  var before = false; var after = false; var za = 0.0; var zb = 0.0;
  if (inside(ax, ay)) { let q = place(ax, ay); if (guide[q].w == surface) { before = true; za = deep(q).w; } }
  if (inside(bx, by)) { let q = place(bx, by); if (guide[q].w == surface) { after = true; zb = deep(q).w; } }
  if (before && after) { return 0.5 * (zb - za); }
  if (before) { return z - za; }
  if (after) { return zb - z; }
  return 0.0;
}
fn here(at: vec2u, p: u32) -> Here {
  let g = guide[p]; let e = deep(p);
  let x = i32(at.x); let y = i32(at.y);
  return Here(g.w, sound(e.xyz), e.w, vec2f(slope(e.w, g.w, x, y, vec2i(1, 0)), slope(e.w, g.w, x, y, vec2i(0, 1))), colourOf(p));
}
fn falloff(x: f32) -> f32 {
  let t = 1.0 - x * 0.0625;
  if (!(t > 0.0)) { return 0.0; }
  let t2 = t * t; let t4 = t2 * t2; let t8 = t4 * t4;
  return t8 * t8;
}
fn facing(a: vec3f, b: vec3f) -> f32 {
  var v = max(dot(a, b), 0.0);
  v *= v; v *= v; v *= v; v *= v; v *= v; v *= v; v *= v;
  return v;
}
fn depthTerm(g: Here, z: f32, dx: i32, dy: i32) -> f32 {
  let expected = abs(g.dz.x * f32(dx) + g.dz.y * f32(dy));
  return abs(g.z - z) / (SIGMA_DEPTH * expected + 1.0e-3 * abs(g.z) + 1.0e-6);
}

@compute @workgroup_size(${DENOISE_GROUP}, ${DENOISE_GROUP})
fn prep(@builtin(global_invocation_id) id: vec3u) {
  let at = id.xy;
  if (at.x >= job.width || at.y >= job.rows) { return; }
  let p = at.y * job.width + at.x;
  if (guide[p].w == 0.0) { now[p] = vec4f(0.0); return; }
  let n = samplesOf(at);
  let c = image[job.first + p].xyz / n;
  let by = max(colourOf(p), vec3f(MIN_ALBEDO));
  var v = 0.0;
  if (n >= ENOUGH) {
    let l = luminance(c); let ld = luminance(by);
    v = max(squares[job.first + p] / n - l * l, 0.0) / (n - 1.0) / (ld * ld);
  }
  now[p] = vec4f(c / by, v);
}

@compute @workgroup_size(${DENOISE_GROUP}, ${DENOISE_GROUP})
fn firefly(@builtin(global_invocation_id) id: vec3u) {
  let at = id.xy;
  if (at.x >= job.width || at.y >= job.rows) { return; }
  let p = at.y * job.width + at.x;
  let own = was[p]; let surface = guide[p].w;
  now[p] = own;
  if (surface == 0.0) { return; }
  var brightest = 0.0; var count = 0u; var widest = 0.0;
  for (var dy = -1; dy <= 1; dy++) {
    for (var dx = -1; dx <= 1; dx++) {
      let x = i32(at.x) + dx; let y = i32(at.y) + dy;
      if ((dx == 0 && dy == 0) || !inside(x, y)) { continue; }
      let q = place(x, y);
      if (guide[q].w != surface) { continue; }
      let o = was[q];
      brightest = max(brightest, luminance(o.xyz)); widest = max(widest, o.w); count++;
    }
  }
  let limit = FIREFLY_RATIO * brightest + FIREFLY_FLOOR;
  let l = luminance(own.xyz);
  if (count >= 3u && l > limit) { now[p] = vec4f(own.xyz * (limit / l), widest); }
}

@compute @workgroup_size(${DENOISE_GROUP}, ${DENOISE_GROUP})
fn spread(@builtin(global_invocation_id) id: vec3u) {
  let at = id.xy;
  if (at.x >= job.width || at.y >= job.rows) { return; }
  let p = at.y * job.width + at.x;
  let own = was[p];
  now[p] = own;
  if (guide[p].w == 0.0 || samplesOf(at) >= ENOUGH) { return; }
  let g = here(at, p);
  var sw = 0.0; var m1 = 0.0; var m2 = 0.0;
  for (var dy = -job.radius; dy <= job.radius; dy++) {
    for (var dx = -job.radius; dx <= job.radius; dx++) {
      let x = i32(at.x) + dx; let y = i32(at.y) + dy;
      if (!inside(x, y)) { continue; }
      let q = place(x, y);
      if (guide[q].w != g.surface) { continue; }
      let e = deep(q);
      var w = 1.0;
      if (q != p) { w = facing(g.n, sound(e.xyz)) * falloff(depthTerm(g, e.w, dx, dy)); }
      let l = luminance(was[q].xyz);
      sw += w; m1 += w * l; m2 += w * l * l;
    }
  }
  if (sw > 0.0) { let a = m1 / sw; now[p] = vec4f(own.xyz, max(m2 / sw - a * a, 0.0)); }
}

@compute @workgroup_size(${DENOISE_GROUP}, ${DENOISE_GROUP})
fn wavelet(@builtin(global_invocation_id) id: vec3u) {
  let at = id.xy;
  if (at.x >= job.width || at.y >= job.rows) { return; }
  let p = at.y * job.width + at.x;
  let own = was[p];
  if (guide[p].w == 0.0) { now[p] = own; return; }
  let g = here(at, p);
  var kw = 0.0; var kv = 0.0;
  for (var j = 0; j < 3; j++) {
    for (var i = 0; i < 3; i++) {
      let x = i32(at.x) + i - 1; let y = i32(at.y) + j - 1;
      if (!inside(x, y)) { continue; }
      let q = place(x, y);
      if (guide[q].w != g.surface) { continue; }
      let k = GAUSS[j] * GAUSS[i];
      kw += k; kv += k * was[q].w;
    }
  }
  let blurred = select(own.w, kv / kw, kw > 0.0);
  let lp = luminance(own.xyz);
  let sharp = 1.0 / (SIGMA_LUMINANCE * sqrt(max(blurred, 0.0) + 1.0e-10));
  var sw = 0.0; var sv = 0.0; var sc = vec3f(0.0);
  for (var j = 0; j < 5; j++) {
    for (var i = 0; i < 5; i++) {
      let dx = (i - 2) * job.step; let dy = (j - 2) * job.step;
      let x = i32(at.x) + dx; let y = i32(at.y) + dy;
      if (!inside(x, y)) { continue; }
      let q = place(x, y);
      let c = guide[q];
      if (c.w != g.surface) { continue; }
      let e = deep(q); let o = was[q];
      var w = KERNEL[j] * KERNEL[i];
      if (q != p) {
        let far = abs(g.a - sound(c.xyz * job.colour));
        w *= facing(g.n, sound(e.xyz)) * falloff(abs(lp - luminance(o.xyz)) * sharp + depthTerm(g, e.w, dx, dy) + (far.x + far.y + far.z) / SIGMA_ALBEDO);
      }
      sw += w; sv += w * w * o.w; sc += w * o.xyz;
    }
  }
  now[p] = vec4f(sc / sw, sv / (sw * sw));
}

@compute @workgroup_size(${DENOISE_GROUP}, ${DENOISE_GROUP})
fn finish(@builtin(global_invocation_id) id: vec3u) {
  let at = id.xy;
  if (at.x >= job.width || at.y >= job.rows) { return; }
  let p = at.y * job.width + at.x;
  let raw = image[job.first + p] * (job.samples / samplesOf(at));
  var out = raw.xyz;
  if (guide[p].w != 0.0) {
    let c = was[p].xyz * max(colourOf(p), vec3f(MIN_ALBEDO)) * job.samples;
    if (!unsound(c)) { out = select(raw.xyz * (1.0 - job.strength) + c * job.strength, c, job.strength >= 1.0); }
  }
  now[p] = vec4f(out, raw.w);
}
`;
