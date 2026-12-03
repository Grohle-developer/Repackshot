// The GPU tracer (phase G1): the engine's path tracer for the scenes of render/gpu/scene.ts, in WGSL. Ported from our own
// Rust, function by function: rt-core's integrator/mod.rs (`radiance_weighted`, `shadow_catcher`), bsdf.rs, bsdf/energy.rs,
// light.rs, environment.rs, warp.rs, scene/mod.rs (`generate_ray`) and, G3, bevel.rs with geometry/edges.rs. What differs is the noise (random numbers by PCG
// instead of Sobol) and the last bits: on average it is the same image.
// What only some scenes need (G4) is behind an \`override\`: each set of them is a pipeline of its own, compiled when a scene
// asks for it (tracer.ts), and the others do not pay for it.

import { EDGE_VEC4 } from './edges';
import { LIGHT_VEC4, SURFACE_VEC4 } from './scene';

/** The traversal's stack. */
export const STACK = 64;
/** Pixels a side of a workgroup. */
export const GROUP = 8;

export const WGSL = /* wgsl */ `
struct Node { lo: vec3f, next: u32, hi: vec3f, count: u32 }
struct Tri { p0: vec4f, p1: vec4f, p2: vec4f, n0: vec4f, n1: vec4f, n2: vec4f }
struct Scene {
  eye: vec4f,      // position, lens radius
  forward: vec4f,  // w: orthographic
  right: vec4f,    // w: sensor (or image) width
  up: vec4f,       // w: its height
  optics: vec4f,   // focal length, focus distance, exterior factor, pixel filter
  env: vec4f,      // radiance below, at the horizon, above; their mass
  back: vec4f,     // background colour, mode (0 environment, 1 colour, 2 transparent)
  floor: vec4f,    // mode (0 none, 1 visible, 2 catcher), z, depth, indirect clamp
  size: vec4f,     // lights, the environment's share of the flux, width, height
  map: vec4f,      // G4, the environment image: its scale, the sine and cosine of its turn
  grid: vec4f,     // G4: the columns and rows of its distribution
  plate: vec4f,    // G4, the background image: from the picture to it, u × x + y, v × z + w
  plateAt: vec4f,  // G4: its width and height, and whether the background colour is around it
}
// G4: the environment is an image (an HDRI, the sky); the background is one; some part emits light.
override ENV_MAP: bool = false;
override PLATE: bool = false;
override EMIT: bool = false;
struct Step { sample: u32, count: u32, seed: u32, row: u32 }

@group(0) @binding(0) var<storage, read> nodes: array<Node>;
@group(0) @binding(1) var<storage, read> tris: array<Tri>;
@group(0) @binding(2) var<storage, read> surfaces: array<vec4f>;
@group(0) @binding(3) var<storage, read> lights: array<vec4f>;
@group(0) @binding(4) var<storage, read> tables: array<f32>;
@group(0) @binding(5) var<storage, read_write> sums: array<vec4f>;
@group(0) @binding(6) var<uniform> sc: Scene;
@group(0) @binding(7) var<uniform> job: Step;
@group(0) @binding(8) var<storage, read_write> lum2: array<f32>;
@group(0) @binding(9) var<storage, read> edges: array<vec4f>;
@group(0) @binding(10) var envImage: texture_2d<f32>;
@group(0) @binding(11) var plateImage: texture_2d<f32>;

const PI = 3.14159265358979;
const TAU = 6.28318530717959;
const FAR = 1e30;
const EPS = 1e-3;

// ---------------------------------------------------------------- random numbers (PCG RXS-M-XS, M. E. O'Neill 2014)
var<private> rng: u32;
fn mix32(x: u32) -> u32 {
  let s = x * 747796405u + 2891336453u;
  let w = ((s >> ((s >> 28u) + 4u)) ^ s) * 277803737u;
  return (w >> 22u) ^ w;
}
fn rnd() -> f32 {
  rng = rng * 747796405u + 2891336453u;
  let w = ((rng >> ((rng >> 28u) + 4u)) ^ rng) * 277803737u;
  return f32(((w >> 22u) ^ w) >> 8u) * 5.9604645e-8;
}
fn rnd2() -> vec2f { let a = rnd(); return vec2f(a, rnd()); }

// ---------------------------------------------------------------- warps
fn disk(u: vec2f) -> vec2f {
  let a = 2.0 * u - 1.0;
  if (a.x == 0.0 && a.y == 0.0) { return vec2f(0.0); }
  var r = a.x; var phi = 0.25 * PI * (a.y / a.x);
  if (abs(a.x) <= abs(a.y)) { r = a.y; phi = 0.5 * PI - 0.25 * PI * (a.x / a.y); }
  return r * vec2f(cos(phi), sin(phi));
}
fn cosine(u: vec2f) -> vec3f { let d = disk(u); return vec3f(d, sqrt(max(0.0, 1.0 - dot(d, d)))); }
fn cone(u: vec2f, omc: f32) -> vec3f {
  let o = u.x * omc;
  let s = sqrt(max(0.0, o * (2.0 - o)));
  return vec3f(s * cos(TAU * u.y), s * sin(TAU * u.y), 1.0 - o);
}
fn basis(n: vec3f) -> mat3x3f {
  let s = select(1.0, -1.0, n.z < 0.0);
  let a = -1.0 / (s + n.z);
  let b = n.x * n.y * a;
  return mat3x3f(vec3f(1.0 + s * n.x * n.x * a, s * b, -s * n.x), vec3f(b, s + n.y * n.y * a, -n.y), n);
}
fn peak(c: vec3f) -> f32 { return max(c.r, max(c.g, c.b)); }
fn lum(c: vec3f) -> f32 { return dot(c, vec3f(0.2126, 0.7152, 0.0722)); }
fn heuristic(a: f32, b: f32) -> f32 { if (!(a > 0.0)) { return 0.0; } let r = b / a; return 1.0 / (1.0 + r * r); }

// ---------------------------------------------------------------- rays
struct Hit { t: f32, tri: u32, b: vec2f }
fn slab(n: Node, o: vec3f, inv: vec3f, t: f32) -> f32 {
  let a = (n.lo - o) * inv; let b = (n.hi - o) * inv;
  let near = min(a, b); let far = max(a, b);
  let e = max(max(near.x, near.y), max(near.z, 0.0));
  let x = min(min(far.x, far.y), min(far.z, t)) * 1.0000004;
  return select(FAR, e, e <= x);
}
fn trace(o: vec3f, d: vec3f, tmax: f32, any: bool) -> Hit {
  var h = Hit(tmax, 0xffffffffu, vec2f(0.0));
  // A zero component would make a NaN of 0 × infinity on a box's plane.
  let inv = 1.0 / select(d, vec3f(1e-20), abs(d) < vec3f(1e-20));
  var stack: array<u32, ${STACK}>;
  var sp = 0u;
  var at = 0u;
  if (slab(nodes[0], o, inv, tmax) >= FAR) { return h; }
  loop {
    let n = nodes[at];
    if (n.count > 0u) {
      for (var k = n.next; k < n.next + n.count; k++) {
        let a = tris[k].p0.xyz; let e1 = tris[k].p1.xyz - a; let e2 = tris[k].p2.xyz - a;
        let p = cross(d, e2); let det = dot(e1, p);
        if (det == 0.0) { continue; }
        let i = 1.0 / det; let s = o - a; let u = dot(s, p) * i; let q = cross(s, e1); let v = dot(d, q) * i; let t = dot(e2, q) * i;
        if (u >= 0.0 && v >= 0.0 && u + v <= 1.0 && t > EPS && t < h.t) {
          h = Hit(t, k, vec2f(u, v));
          if (any) { return h; }
        }
      }
    } else {
      let l = at + 1u; let r = n.next;
      let a = slab(nodes[l], o, inv, h.t); let b = slab(nodes[r], o, inv, h.t);
      if (a < FAR || b < FAR) {
        if (a <= b) { if (b < FAR && sp < ${STACK}u) { stack[sp] = r; sp++; } at = l; }
        else { if (a < FAR && sp < ${STACK}u) { stack[sp] = l; sp++; } at = r; }
        continue;
      }
    }
    if (sp == 0u) { break; }
    sp--; at = stack[sp];
  }
  return h;
}
fn blocked(o: vec3f, d: vec3f, distance: f32) -> bool {
  let tmax = select(FAR, distance * 0.9999, distance < FAR);
  // The visible floor is in the way too (light from under it).
  if (sc.floor.x == 1.0 && d.z != 0.0) { let t = (sc.floor.y - o.z) / d.z; if (t > EPS && t < tmax) { return true; } }
  return trace(o, d, tmax, true).tri != 0xffffffffu;
}
// offset_origin (math.rs; C. Wächter and N. Binder, "A Fast and Robust Method for Avoiding Self-Intersection", 2019).
fn lift(p: vec3f, n: vec3f) -> vec3f {
  let ulps = vec3i(256.0 * n);
  let moved = bitcast<vec3f>(bitcast<vec3i>(p) + select(ulps, -ulps, p < vec3f(0.0)));
  return select(moved, p + n / 65536.0, abs(p) < vec3f(0.03125));
}

// ---------------------------------------------------------------- energy of the rough lobes (bsdf/energy.rs)
fn look(base: u32, mu: f32, alpha: f32) -> f32 {
  let t = clamp(sqrt(max(vec2f(mu, alpha), vec2f(0.0))), vec2f(0.0), vec2f(1.0)) * 31.0;
  let i = min(vec2u(t), vec2u(30u)); let f = t - vec2f(i);
  let a = base + i.y * 32u + i.x;
  return mix(mix(tables[a], tables[a + 1u], f.x), mix(tables[a + 32u], tables[a + 33u], f.x), f.y);
}
fn fifth(mu: f32) -> f32 { let m = clamp(1.0 - mu, 0.0, 1.0); let m2 = m * m; return m2 * m2 * m; }
fn passes(f0: f32, f90: f32, strength: f32, alpha: f32, ms: f32, mu: f32) -> f32 {
  if (strength <= 0.0) { return 1.0; }
  var e = f0 + (f90 - f0) * fifth(mu);
  if (alpha >= 0.0) { let a = look(0u, mu, alpha); e = f0 * a + (f90 - f0) * look(1024u, mu, alpha) + ms * (1.0 - a); }
  return 1.0 - clamp(e * strength, 0.0, 1.0);
}

// ---------------------------------------------------------------- the surface (bsdf.rs, opaque)
struct Surface {
  diffuse: vec3f, metallic: f32, f0m: vec3f, dielectric: f32, f90m: vec3f, f0: f32,
  f90: f32, ax: f32, ay: f32, a2: f32, iso: f32, coat: f32, coatA: f32, specular: f32,
  ms: vec3f, msNorm: f32, coatMs: f32, coatNorm: f32, mean: f32, tangent: f32,
  base: vec4f, baseMs: f32, coatLA: f32, coatLMs: f32, coatLS: f32, centre: vec3f, norm: f32, axis: vec3f, xAxis: vec3f,
}
fn load(i: u32) -> Surface {
  let b = i * ${SURFACE_VEC4}u;
  let v0 = surfaces[b]; let v1 = surfaces[b + 1u]; let v2 = surfaces[b + 2u]; let v3 = surfaces[b + 3u]; let v4 = surfaces[b + 4u]; let v5 = surfaces[b + 5u];
  let v6 = surfaces[b + 6u]; let v7 = surfaces[b + 7u]; let v8 = surfaces[b + 8u]; let v9 = surfaces[b + 9u];
  return Surface(v0.xyz, v0.w, v1.xyz, v1.w, v2.xyz, v2.w, v3.x, v3.y, v3.z, v3.w, v4.x, v4.y, v4.z, v4.w, v5.xyz, v5.w, v6.x, v6.y, v6.z, v6.w,
    v7, v8.x, v8.y, v8.z, v8.w, v9.xyz, v9.w, surfaces[b + 10u].xyz, surfaces[b + 11u].xyz);
}
fn basePasses(s: Surface, mu: f32) -> f32 { return passes(s.base.x, s.base.y, s.base.z, s.base.w, s.baseMs, mu); }
fn coatPasses(s: Surface, mu: f32) -> f32 { return passes(0.04, 1.0, s.coatLS, s.coatLA, s.coatLMs, mu); }
fn ggxD(h: vec3f, ax: f32, ay: f32, a2: f32, iso: bool) -> f32 {
  if (iso) { let t = a2 * h.z * h.z + dot(h.xy, h.xy); return select(0.0, a2 / (PI * t * t), t > 0.0); }
  let e = h.xy / vec2f(ax, ay); let t = dot(e, e) + h.z * h.z;
  return select(0.0, 1.0 / (PI * ax * ay * t * t), t > 0.0);
}
fn lambda(w: vec3f, ax: f32, ay: f32, a2: f32, iso: bool) -> f32 {
  let c2 = w.z * w.z;
  if (c2 <= 0.0) { return FAR; }
  let e = vec2f(ax, ay) * w.xy;
  return (sqrt(1.0 + select(dot(e, e), a2 * dot(w.xy, w.xy), iso) / c2) - 1.0) * 0.5;
}
fn vndf(wo: vec3f, ax: f32, ay: f32, u: vec2f) -> vec3f {
  let v = normalize(vec3f(ax * wo.x, ay * wo.y, wo.z));
  let l2 = dot(v.xy, v.xy);
  var t1 = vec3f(1.0, 0.0, 0.0);
  if (l2 > 0.0) { t1 = vec3f(-v.y, v.x, 0.0) / sqrt(l2); }
  let t2 = cross(v, t1);
  let r = sqrt(u.x); let p1 = r * cos(TAU * u.y); let s = 0.5 * (1.0 + v.z);
  let p2 = (1.0 - s) * sqrt(max(0.0, 1.0 - p1 * p1)) + s * r * sin(TAU * u.y);
  let n = t1 * p1 + t2 * p2 + v * sqrt(max(0.0, 1.0 - p1 * p1 - p2 * p2));
  return normalize(vec3f(ax * n.x, ay * n.y, max(n.z, 1e-7)));
}
fn fresnel(s: Surface, c: f32) -> vec3f {
  let m = fifth(c);
  let d = vec3f(s.f0 + (s.f90 - s.f0) * m);
  if (s.metallic <= 0.0) { return d; }
  return d * s.dielectric + mix(s.f0m, s.f90m, m) * s.metallic;
}
fn coatFresnel(s: Surface, c: f32) -> f32 { return s.coat * (0.04 + 0.96 * fifth(c)); }
fn lost(alpha: f32, mu: f32) -> f32 { return max(0.0, 1.0 - look(0u, mu, alpha)); }

/// Chances of the coat, the specular lobe and the cosine (diffuse and multiple scattering).
fn chances(s: Surface, wo: vec3f) -> vec3f {
  let coat = coatFresnel(s, wo.z);
  let below = 1.0 - coat;
  var w = vec3f(coat, 0.0, below * lum(s.diffuse) * basePasses(s, wo.z));
  if (s.specular > 0.0) { w.y = below * lum(fresnel(s, wo.z)); }
  if (s.msNorm > 0.0) { w.z += below * lum(s.ms) * lost(s.mean, wo.z); }
  if (s.coatNorm > 0.0) { w.z += s.coatMs * lost(s.coatA, wo.z); }
  let total = w.x + w.y + w.z;
  return select(vec3f(0.0), w / total, total > 0.0);
}
struct Eval { f: vec3f, pdf: f32 }
fn respond(s: Surface, wo: vec3f, wi: vec3f, w: vec3f, diffuseOnly: bool) -> Eval {
  if (wo.z <= 0.0 || wi.z <= 0.0) { return Eval(vec3f(0.0), 0.0); }
  let under = coatPasses(s, wo.z) * coatPasses(s, wi.z);
  let diffuse = s.diffuse * (basePasses(s, wo.z) * basePasses(s, wi.z) * s.norm / PI);
  var below = diffuse;
  var top = 0.0;
  var pdf = w.z * wi.z / PI;
  let h = normalize(wo + wi);
  let c = max(0.0, dot(wo, h));
  let iso = s.iso > 0.5;
  if (s.specular > 0.0) {
    let d = ggxD(h, s.ax, s.ay, s.a2, iso); let lo = lambda(wo, s.ax, s.ay, s.a2, iso); let li = lambda(wi, s.ax, s.ay, s.a2, iso);
    below += fresnel(s, c) * (d / ((1.0 + lo + li) * 4.0 * wo.z * wi.z));
    pdf += w.y * d / ((1.0 + lo) * 4.0 * wo.z);
  }
  if (s.msNorm > 0.0) { below += s.ms * (lost(s.mean, wo.z) * lost(s.mean, wi.z) * s.msNorm); }
  if (s.coat > 0.0) {
    let a2 = s.coatA * s.coatA;
    let d = ggxD(h, s.coatA, s.coatA, a2, true); let lo = lambda(wo, s.coatA, s.coatA, a2, true); let li = lambda(wi, s.coatA, s.coatA, a2, true);
    top = coatFresnel(s, c) * d / ((1.0 + lo + li) * 4.0 * wo.z * wi.z);
    pdf += w.x * d / ((1.0 + lo) * 4.0 * wo.z);
  }
  if (s.coatNorm > 0.0) { top += s.coatMs * lost(s.coatA, wo.z) * lost(s.coatA, wi.z) * s.coatNorm; }
  if (diffuseOnly) { return Eval(diffuse * under, pdf); }
  return Eval(below * under + top, pdf);
}
/// The next direction in the local frame (z ≤ 0: none).
fn scatter(s: Surface, wo: vec3f, w: vec3f, u: vec2f) -> vec3f {
  if (u.x < w.x) { let h = vndf(wo, s.coatA, s.coatA, vec2f(u.x / w.x, u.y)); return h * (2.0 * dot(wo, h)) - wo; }
  if (u.x < w.x + w.y) { let h = vndf(wo, s.ax, s.ay, vec2f((u.x - w.x) / w.y, u.y)); return h * (2.0 * dot(wo, h)) - wo; }
  if (w.z > 0.0) { return cosine(vec2f(clamp((u.x - w.x - w.y) / w.z, 0.0, 0.99999994), u.y)); }
  return vec3f(0.0);
}

// ---------------------------------------------------------------- the edge bevel (bevel.rs, geometry/edges.rs)
struct Bent { point: vec3f, normal: vec3f, geometric: vec3f }
struct Pull { v: vec2f, m: f32, g: f32, d: f32, convex: bool, there: bool }
var<private> pulls: array<Pull, 8>;
var<private> pullCount: u32;
var<private> near2: array<f32, 8>;
var<private> nearId: array<u32, 8>;
fn boxDistance2(p: vec3f, n: Node) -> f32 { let d = max(max(n.lo - p, p - n.hi), vec3f(0.0)); return dot(d, d); }
fn onSegment(p: vec3f, a: vec3f, b: vec3f) -> vec2f {
  let ab = b - a; let l2 = dot(ab, ab);
  let t = select(0.0, clamp(dot(p - a, ab) / l2, 0.0, 1.0), l2 > 0.0);
  let q = p - a - ab * t;
  return vec2f(dot(q, q), t);
}
/// The 8 nearest edges within the radius (MeshEdges::within): how many.
fn edgesWithin(p: vec3f, radius: f32, root: u32, base: u32) -> u32 {
  let r2 = radius * radius;
  var found = 0u; var stack: array<u32, 32>; var sp = 1u; stack[0] = root;
  for (var visits = 0u; visits < 128u && sp > 0u; visits++) {
    sp--; let n = nodes[stack[sp]];
    var bound = r2; if (found == 8u) { bound = min(near2[7], r2); }
    if (boxDistance2(p, n) > bound) { continue; }
    if (n.count > 0u) {
      for (var k = n.next; k < n.next + n.count; k++) {
        let e = (base + k) * ${EDGE_VEC4}u;
        let d2 = onSegment(p, edges[e].xyz, edges[e + 1u].xyz).x;
        bound = r2; if (found == 8u) { bound = min(near2[7], r2); }
        if (d2 > bound) { continue; }
        var i = found;
        while (i > 0u && (near2[i - 1u] > d2 || (near2[i - 1u] == d2 && nearId[i - 1u] > k))) { i--; }
        if (i >= 8u) { continue; }
        for (var j = min(found, 7u); j > i; j--) { near2[j] = near2[j - 1u]; nearId[j] = nearId[j - 1u]; }
        near2[i] = d2; nearId[i] = k; found = min(found + 1u, 8u);
      }
      continue;
    }
    let l = root + n.next; let r = l + 1u;
    let leftFirst = boxDistance2(p, nodes[l]) <= boxDistance2(p, nodes[r]);
    if (sp + 2u <= 32u) { stack[sp] = select(l, r, leftFirst); stack[sp + 1u] = select(r, l, leftFirst); sp += 2u; } else { stack[sp] = select(r, l, leftFirst); sp++; }
  }
  return found;
}
/// What an edge asks of the normal (Local::pull).
fn pullOf(id: u32, triangle: f32, p: vec3f, ng: vec3f, ns: vec3f, sgn: f32, f: mat3x3f, radius: f32) -> Pull {
  var out = Pull(vec2f(0.0), 0.0, 0.0, 0.0, false, false);
  let e = id * ${EDGE_VEC4}u;
  let a = edges[e]; let b = edges[e + 1u];
  var side = 0u;
  if (a.w != triangle) {
    if (b.w == triangle) { side = 1u; }
    else {
      let c0 = dot(edges[e + 2u].xyz * sgn, ng);
      var c1 = -2.0; if (b.w >= 0.0) { c1 = dot(edges[e + 7u].xyz * sgn, ng); }
      side = select(1u, 0u, c0 >= c1);
      if (max(c0, c1) < 0.9063078) { return out; }
    }
  }
  let o = e + 2u + side * 5u;
  let plane = edges[o]; let into = edges[o + 1u];
  if (into.w < 0.5 || plane.w > 1.5 || dot(p - a.xyz, into.xyz) < -1e-3 * radius) { return out; }
  let s = onSegment(p, a.xyz, b.xyz);
  var v = -into.xyz; var half = 1.0;
  if (plane.w < 0.5) {
    let n = edges[o + 2u].xyz * sgn;
    var other = mix(edges[o + 3u].xyz, edges[o + 4u].xyz, s.y);
    if (dot(other, other) > 0.0) { other = normalize(other); other = select(other, -other, dot(other, n) < 0.0); } else { other = n; }
    let k = dot(ns, other); let across = other - ns * k; let w = length(across);
    if (w < 1e-4) { if (k > 0.0) { return out; } half = 1e4; }
    else { v = across / w; half = min(w / max(1.0 + k, 1e-8), 1e4); }
  }
  let v2 = vec2f(dot(v, f[0]), dot(v, f[1])); let l = length(v2);
  if (l < 1e-6) { return out; }
  return Pull(v2 / l, min(half, 1.0), max(half, 1.0), sqrt(s.x), dot(v, into.xyz) < 0.0, true);
}
fn asks(i: u32, r: f32) -> f32 { return pulls[i].g * (pulls[i].m * r - pulls[i].d); }
fn feasible(w: vec2f, r: f32) -> bool {
  for (var i = 0u; i < pullCount; i++) { if (dot(w, pulls[i].v) < asks(i, r) - 1e-5 * r) { return false; } }
  return true;
}
/// The shortest offset that gives every edge what it asks (z < 0: there is none).
fn shortest(r: f32) -> vec3f {
  var best = vec3f(0.0, 0.0, -1.0); var none = true;
  for (var i = 0u; i < pullCount; i++) {
    let a = asks(i, r);
    if (a <= 0.0) { continue; }
    none = false;
    let w = pulls[i].v * a; let n2 = dot(w, w);
    if ((best.z < 0.0 || n2 < best.z) && feasible(w, r)) { best = vec3f(w, n2); }
  }
  if (none) { return vec3f(0.0); }
  for (var i = 0u; i < pullCount; i++) { for (var j = i + 1u; j < pullCount; j++) {
    let vi = pulls[i].v; let vj = pulls[j].v; let det = vi.x * vj.y - vi.y * vj.x;
    if (abs(det) <= 1e-6) { continue; }
    let ai = asks(i, r); let aj = asks(j, r);
    let w = vec2f(ai * vj.y - aj * vi.y, vi.x * aj - vj.x * ai) / det; let n2 = dot(w, w);
    if ((best.z < 0.0 || n2 < best.z) && feasible(w, r)) { best = vec3f(w, n2); }
  } }
  return best;
}
fn facingViewer(n: vec3f, d: vec3f) -> vec3f { let c = -dot(n, d); return select(n, normalize(n - d * (0.01 - c)), c < 0.01); }
/// InstanceBevel::apply at a hit of the triangle t, at hit in the world, wound as crossed.
fn bend(id: u32, t: Tri, hit: vec3f, wound: vec3f, d: vec3f, base: Bent) -> Bent {
  let s = id * ${SURFACE_VEC4}u + 12u;
  let b = surfaces[s];
  let r = b.x;
  if (r <= 0.0 || t.p2.w > 2.0 * r) { return base; }
  let m0 = surfaces[s + 1u]; let m1 = surfaces[s + 2u]; let m2 = surfaces[s + 3u];
  let i0 = surfaces[s + 4u]; let i1 = surfaces[s + 5u]; let i2 = surfaces[s + 6u];
  let h = vec4f(hit, 1.0);
  let p = vec3f(dot(i0, h), dot(i1, h), dot(i2, h));
  let found = edgesWithin(p, 2.0 * r, u32(b.y), u32(b.z));
  if (found == 0u) { return base; }
  // The plane's normal in the mesh's space, on the side the ray came from, and whether that is the side it is wound to.
  let w0 = m0.xyz * wound.x + m1.xyz * wound.y + m2.xyz * wound.z;
  let sgn = select(-1.0, 1.0, dot(wound, d) * b.w < 0.0);
  let ng = normalize(w0) * (b.w * sgn);
  var ns = normalize(m0.xyz * base.normal.x + m1.xyz * base.normal.y + m2.xyz * base.normal.z);
  if (dot(ns, ng) < 0.0) { ns = ng; }
  let f = basis(ns);
  pullCount = 0u;
  for (var i = 0u; i < found; i++) {
    let q = pullOf(u32(b.z) + nearId[i], t.p1.w, p, ng, ns, sgn, f, r);
    if (q.there) { pulls[pullCount] = q; pullCount++; }
  }
  if (pullCount == 0u) { return base; }
  var used = r; var w = shortest(r);
  if (w.z < 0.0) {
    // They do not all fit (a thin wall): the largest radius that does.
    var lo = 0.0; var hi = r; w = vec3f(0.0);
    for (var k = 0u; k < 16u; k++) { let mid = 0.5 * (lo + hi); let q = shortest(mid); if (q.z >= 0.0) { lo = mid; w = q; } else { hi = mid; } }
    used = lo;
  }
  if (w.x == 0.0 && w.y == 0.0) { return base; }
  let w3 = f[0] * w.x + f[1] * w.y;
  let shading = ns * used + w3; let fillet = ng * used + w3; let l = length(shading);
  var up = 0.0;
  for (var i = 0u; i < pullCount; i++) {
    let a = asks(i, used);
    if (pulls[i].convex && a > 0.0 && dot(w.xy, pulls[i].v) <= a + 1e-4 * used) { up = max(up, pulls[i].d * a / l); }
  }
  let off = normalize(fillet) * up;
  let out = Bent(
    base.point + vec3f(dot(m0.xyz, off), dot(m1.xyz, off), dot(m2.xyz, off)),
    facingViewer(normalize(i0.xyz * shading.x + i1.xyz * shading.y + i2.xyz * shading.z), d),
    facingViewer(normalize(i0.xyz * fillet.x + i1.xyz * fillet.y + i2.xyz * fillet.z), d));
  if (!(finite(out.point) && finite(out.normal) && finite(out.geometric))) { return base; }
  return out;
}

// ---------------------------------------------------------------- the environment (environment.rs: the ramp; G4, the image)
fn ramp(z: f32) -> f32 { return select(mix(sc.env.y, sc.env.z, z), mix(sc.env.y, sc.env.x, -z), z < 0.0); }
/// Where the image has a direction of the world.
fn envAt(d: vec3f) -> vec2f {
  let x = sc.map.z * d.x + sc.map.y * d.y; let y = sc.map.z * d.y - sc.map.y * d.x;
  var u = 0.0;
  if (x != 0.0 || y != 0.0) { u = 0.5 + atan2(-y, x) / TAU; }
  return vec2f(u - floor(u), acos(clamp(d.z, -1.0, 1.0)) / PI);
}
/// Image::bilinear, the columns going around.
fn envPixel(at: vec2f) -> vec3f {
  let size = vec2f(textureDimensions(envImage));
  let f = vec2f(at.x * size.x - 0.5, clamp(at.y * size.y - 0.5, 0.0, size.y - 1.0));
  let o = floor(f); let t = f - o;
  let w = i32(size.x);
  let x0 = (i32(o.x) + w) % w; let x1 = (x0 + 1) % w; let y0 = i32(o.y); let y1 = min(y0 + 1, i32(size.y) - 1);
  return mix(
    mix(textureLoad(envImage, vec2i(x0, y0), 0).rgb, textureLoad(envImage, vec2i(x1, y0), 0).rgb, t.x),
    mix(textureLoad(envImage, vec2i(x0, y1), 0).rgb, textureLoad(envImage, vec2i(x1, y1), 0).rgb, t.x), t.y);
}
fn sky(d: vec3f) -> vec3f {
  if (ENV_MAP) { return envPixel(envAt(d)) * sc.map.x; }
  return vec3f(ramp(d.z));
}
fn skyPdf(d: vec3f) -> f32 {
  if (ENV_MAP) {
    let s = sqrt(max(0.0, (1.0 - d.z) * (1.0 + d.z)));
    if (s <= 0.0) { return 0.0; }
    let c = min(vec2u(envAt(d) * sc.grid.xy), vec2u(sc.grid.xy) - 1u);
    return tables[ENV_TABLE + c.y * u32(sc.grid.x) + c.x] / (2.0 * PI * PI * s);
  }
  return select(0.0, ramp(d.z) / (TAU * sc.env.w), sc.env.w > 0.0);
}
const ENV_TABLE = 2304u;
/// bitmap.rs \`search\`: the place of u in the n cumulative values from \`base\`: the bucket and where in it.
fn bucket(base: u32, n: u32, u: f32) -> vec2f {
  var lo = 0u; var hi = n;
  while (lo < hi) { let m = (lo + hi) / 2u; if (tables[base + m] <= u) { lo = m + 1u; } else { hi = m; } }
  let i = min(lo, n - 1u);
  var before = 0.0; if (i > 0u) { before = tables[base + i - 1u]; }
  let w = tables[base + i] - before;
  return vec2f(f32(i), select(0.5, clamp((u - before) / w, 0.0, 0.99999994), w > 0.0));
}
fn invert(a: f32, b: f32, u: f32) -> f32 {
  let c = u * 0.5 * (a + b); let d = a + sqrt(max(0.0, a * a + 2.0 * (b - a) * c));
  return select(0.0, clamp(2.0 * c / d, 0.0, 1.0), d > 0.0);
}
fn skySample(u: vec2f) -> vec3f {
  if (ENV_MAP) {
    let w = u32(sc.grid.x); let h = u32(sc.grid.y);
    let y = bucket(ENV_TABLE + 2u * w * h, h, u.y);
    let x = bucket(ENV_TABLE + w * h + u32(y.x) * w, w, u.x);
    let theta = PI * (y.x + y.y) / sc.grid.y; let phi = TAU * ((x.x + x.y) / sc.grid.x - 0.5);
    let l = vec2f(cos(phi), -sin(phi)) * sin(theta);
    return normalize(vec3f(sc.map.z * l.x - sc.map.y * l.y, sc.map.y * l.x + sc.map.z * l.y, cos(theta)));
  }
  let lower = 0.5 * (sc.env.x + sc.env.y); let t = u.x * sc.env.w;
  var z = 0.0;
  if (t < lower) { z = invert(sc.env.x, sc.env.y, t / lower) - 1.0; } else { z = invert(sc.env.y, sc.env.z, clamp((t - lower) / (sc.env.w - lower), 0.0, 1.0)); }
  z = clamp(z, -1.0, 1.0);
  return vec3f(sqrt(max(0.0, (1.0 - z) * (1.0 + z))) * vec2f(cos(TAU * u.y), sin(TAU * u.y)), z);
}

// ---------------------------------------------------------------- lights (light.rs)
fn L(i: u32, k: u32) -> vec4f { return lights[i * ${LIGHT_VEC4}u + k]; }
fn lightCount() -> u32 { return u32(sc.size.x); }
fn spotMask(i: u32, x: vec3f) -> f32 {
  let edge = L(i, 7u).xy;
  if (edge.x < -1.0) { return 1.0; }
  let d = x - L(i, 1u).xyz; let l2 = dot(d, d);
  if (!(l2 > 0.0)) { return 0.0; }
  let c = dot(d, L(i, 4u).xyz) / sqrt(l2);
  if (c <= edge.x) { return 0.0; }
  if (c >= edge.y) { return 1.0; }
  let t = (c - edge.x) / (edge.y - edge.x);
  return t * t * (3.0 - 2.0 * t);
}
fn facing(v: vec3f, d2: f32, axis: vec3f, bound: f32) -> f32 {
  if (d2 <= bound * bound) { return 1.0; }
  let i = 1.0 / sqrt(d2); let su = bound * i; let cu = sqrt(max(0.0, 1.0 - su * su)); let ct = dot(v, axis) * i;
  if (ct >= cu) { return 1.0; }
  return max(0.0, ct * cu + sqrt(max(0.0, 1.0 - ct * ct)) * su);
}
/// What light i can send to x (the last one is the environment).
fn reach(i: u32, x: vec3f) -> f32 {
  if (i == lightCount()) { return PI * 0.5 * sc.env.w; }
  let kind = L(i, 0u).x; let base = L(i, 5u).w;
  if (kind == 2.0) { return base; }
  let v = x - L(i, 1u).xyz; let d2 = dot(v, v);
  // G4, an emitting part: both its sides count (MeshEmitter::weight).
  if (EMIT && kind == 5.0) { return base / (max(d2, L(i, 3u).w) * 1e-6); }
  if (kind < 2.0) { return base * facing(v, d2, L(i, 4u).xyz, L(i, 6u).w) / (max(d2, L(i, 3u).w) * 1e-6); }
  return base * spotMask(i, x) / max(d2 * 1e-6, L(i, 6u).w);
}
/// Where a light was chosen from: the point and the sum of the weights there (below 0: by flux).
struct Chosen { x: vec3f, total: f32 }
fn choose(x: vec3f) -> Chosen {
  let n = lightCount() + select(0u, 1u, sc.env.w > 0.0);
  if (n < 2u) { return Chosen(x, -1.0); }
  var total = 0.0;
  for (var i = 0u; i < n; i++) { total += reach(i, x); }
  return Chosen(x, total);
}
fn chance(i: u32, c: Chosen) -> f32 {
  if (c.total < 0.0) { if (i == lightCount()) { return sc.size.y; } return L(i, 8u).x; }
  return select(0.0, reach(i, c.x) / c.total, c.total > 0.0);
}
struct LightRay { wi: vec3f, distance: f32, radiance: vec3f, pdf: f32, delta: bool, glossy: bool, shadow: bool }
fn lightSample(c: Chosen, us: f32, u: vec2f) -> LightRay {
  var r = LightRay(vec3f(0.0), FAR, vec3f(0.0), 0.0, false, true, true);
  let n = lightCount() + select(0u, 1u, sc.env.w > 0.0);
  if (n == 0u || c.total == 0.0) { return r; }
  var i = 0u; var acc = 0.0; var pmf = 0.0;
  for (; i < n; i++) { pmf = chance(i, c); acc += pmf; if (acc > us || i == n - 1u) { break; } }
  if (!(pmf > 0.0)) { return r; }
  if (i == lightCount()) { r.wi = skySample(u); r.radiance = sky(r.wi); r.pdf = pmf * skyPdf(r.wi); return r; }
  let flags = L(i, 0u);
  if (EMIT && flags.x == 5.0) {
    // G4: a triangle of the part by its area, and a point of it (warp.rs \`uniform_triangle\`).
    let range = L(i, 7u); let first = u32(range.x); let n = u32(range.y);
    let pick = clamp((us - (acc - pmf)) / pmf, 0.0, 0.99999994);
    var lo = 0u; var hi = n;
    while (lo < hi) { let m = (lo + hi) / 2u; if (lights[first + 3u * m].w <= pick) { lo = m + 1u; } else { hi = m; } }
    let k = first + 3u * min(lo, n - 1u);
    let a = lights[k].xyz; let b = lights[k + 1u].xyz; let e = lights[k + 2u].xyz;
    let s = sqrt(u.x);
    let d = a * (1.0 - s) + b * (s * (1.0 - u.y)) + e * (s * u.y) - c.x;
    let d2 = dot(d, d); r.distance = sqrt(d2); r.wi = d / r.distance;
    let cs = abs(dot(r.wi, normalize(cross(b - a, e - a))));
    if (!(cs > 0.0 && d2 > 0.0)) { return r; }
    r.radiance = L(i, 5u).xyz; r.pdf = pmf * d2 / (L(i, 3u).w * cs);
    return r;
  }
  r.glossy = flags.y > 0.5; r.shadow = flags.w > 0.5;
  if (flags.x == 2.0) {
    let sun = L(i, 7u);
    r.delta = sun.w > 0.5; r.radiance = L(i, 5u).xyz;
    if (r.delta) { r.wi = L(i, 4u).xyz; r.pdf = pmf; return r; }
    r.wi = normalize(mat3x3f(L(i, 2u).xyz, L(i, 3u).xyz, L(i, 4u).xyz) * cone(u, sun.y)); r.pdf = pmf / sun.z;
    return r;
  }
  let centre = L(i, 1u);
  if (flags.x < 2.0) {
    let hy = L(i, 2u).w;
    var p = (2.0 * u - 1.0) * vec2f(centre.w, hy);
    if (flags.x == 1.0) { p = disk(u) * centre.w; }
    let d = centre.xyz + L(i, 2u).xyz * p.x + L(i, 3u).xyz * p.y - c.x;
    let d2 = dot(d, d); r.distance = sqrt(d2); r.wi = d / r.distance;
    let cs = -dot(r.wi, L(i, 4u).xyz);
    if (!(cs > 0.0 && d2 > 0.0)) { return r; }
    r.radiance = L(i, 5u).xyz * spread(cs, L(i, 4u).w); r.pdf = pmf * d2 / (L(i, 3u).w * cs);
    return r;
  }
  let mask = spotMask(i, c.x); let d = centre.xyz - c.x; let d2 = dot(d, d);
  if (!(mask > 0.0 && d2 > 0.0)) { return r; }
  let dist = sqrt(d2); let to = d / dist; let r2 = centre.w * centre.w;
  if (centre.w > 0.0 && !(d2 - r2 > 0.0)) { return r; }
  let omc = sphereCone(centre.w, d2);
  if (omc <= 0.0) { r.wi = to; r.distance = dist; r.radiance = L(i, 6u).xyz * (mask / (d2 * 1e-6)); r.pdf = pmf; r.delta = true; return r; }
  r.wi = normalize(basis(to) * cone(u, omc));
  let b = dot(r.wi, d); let e = d - r.wi * b;
  r.distance = max(0.0, b - sqrt(max(0.0, r2 - dot(e, e)))); r.radiance = L(i, 5u).xyz * mask; r.pdf = pmf / (TAU * omc);
  return r;
}
fn spread(c: f32, e: f32) -> f32 { if (e == 0.0) { return 1.0; } return pow(c, e); }
fn sphereCone(radius: f32, d2: f32) -> f32 {
  let r2 = radius * radius;
  if (!(radius > 0.0) || !(d2 - r2 > 0.0)) { return 0.0; }
  let s2 = r2 / d2; let o = s2 / (1.0 + sqrt(max(0.0, 1.0 - s2)));
  return select(o, 0.0, o < 1e-7);
}
/// The light of the area, point and spot lights a ray crosses before tmax. pdf < 0: the camera's ray.
fn crossed(o: vec3f, d: vec3f, tmax: f32, pdf: f32, c: Chosen) -> vec3f {
  var sum = vec3f(0.0);
  for (var i = 0u; i < lightCount(); i++) {
    let flags = L(i, 0u);
    if (flags.x == 2.0 || select(flags.y, flags.z, pdf < 0.0) < 0.5) { continue; }
    let centre = L(i, 1u);
    if (flags.x < 2.0) {
      let n = L(i, 4u); let den = dot(d, n.xyz);
      if (den >= 0.0) { continue; }
      let t = dot(centre.xyz - o, n.xyz) / den;
      if (!(t > EPS && t < tmax)) { continue; }
      let q = o + d * t - centre.xyz; let xy = vec2f(dot(q, L(i, 2u).xyz), dot(q, L(i, 3u).xyz));
      if (flags.x == 0.0) { if (abs(xy.x) > centre.w || abs(xy.y) > L(i, 2u).w) { continue; } } else if (dot(xy, xy) > centre.w * centre.w) { continue; }
      var w = 1.0;
      if (pdf >= 0.0) { w = heuristic(pdf, chance(i, c) * t * t / (L(i, 3u).w * -den)); }
      sum += L(i, 5u).xyz * (spread(-den, n.w) * w);
    } else if (centre.w > 0.0) {
      let oc = o - centre.xyz; let r2 = centre.w * centre.w;
      if (dot(oc, oc) <= r2) { continue; }
      let b = dot(oc, d); let e = oc - d * b; let disc = r2 - dot(e, e);
      if (disc < 0.0) { continue; }
      let t = -b - sqrt(disc);
      if (!(t > EPS && t < tmax)) { continue; }
      var w = spotMask(i, o);
      if (pdf >= 0.0) { let omc = sphereCone(centre.w, dot(oc, oc)); if (omc <= 0.0) { continue; } w *= heuristic(pdf, chance(i, c) / (TAU * omc)); }
      sum += L(i, 5u).xyz * w;
    }
  }
  return sum;
}
/// The environment and the suns in a direction.
fn escaped(d: vec3f, pdf: f32, c: Chosen) -> vec3f {
  var sum = sky(d);
  if (pdf >= 0.0 && sc.env.w > 0.0) { sum *= heuristic(pdf, chance(lightCount(), c) * skyPdf(d)); }
  for (var i = 0u; i < lightCount(); i++) {
    let flags = L(i, 0u); let sun = L(i, 7u);
    if (flags.x != 2.0 || sun.w > 0.5 || select(flags.y, flags.z, pdf < 0.0) < 0.5 || dot(d, L(i, 4u).xyz) < sun.x) { continue; }
    var w = 1.0;
    if (pdf >= 0.0) { w = heuristic(pdf, chance(i, c) / sun.z); }
    sum += L(i, 5u).xyz * w;
  }
  return sum;
}

// ---------------------------------------------------------------- the paths (integrator/mod.rs)
fn finite(c: vec3f) -> bool { return all(c < vec3f(1e30)) && all(c > vec3f(-1e30)); }
fn capped(c: vec3f, indirect: bool) -> vec3f {
  if (!finite(c)) { return vec3f(0.0); }
  let p = peak(c);
  if (indirect && sc.floor.w > 0.0 && p > sc.floor.w) { return c * (sc.floor.w / p); }
  return c;
}
/// The path's place in the picture, where the background image is read.
var<private> screen: vec2f;
fn linear(c: vec3f) -> vec3f { return select(pow((c + 0.055) / 1.055, vec3f(2.4)), c / 12.92, c <= vec3f(0.04045)); }
fn platePixel(x: i32, y: i32) -> vec3f { return linear(textureLoad(plateImage, vec2i(x, y), 0).rgb); }
/// Backplate::lookup (integrator/mod.rs).
fn backplate() -> vec3f {
  let at = screen * sc.plate.xz + sc.plate.yw;
  if (sc.plateAt.z > 0.5 && (any(at < vec2f(0.0)) || any(at > vec2f(1.0)))) { return sc.back.xyz; }
  let f = clamp(at, vec2f(0.0), vec2f(1.0)) * sc.plateAt.xy - 0.5;
  let o = floor(f); let t = f - o;
  let last = vec2i(sc.plateAt.xy) - 1;
  let a = clamp(vec2i(o), vec2i(0), last); let b = clamp(vec2i(o) + 1, vec2i(0), last);
  return mix(mix(platePixel(a.x, a.y), platePixel(b.x, a.y), t.x), mix(platePixel(a.x, b.y), platePixel(b.x, b.y), t.x), t.y);
}
fn behind(d: vec3f) -> vec3f {
  if (sc.back.w == 0.0) { return escaped(d, -1.0, Chosen(vec3f(0.0), -1.0)) * sc.optics.z; }
  if (PLATE && sc.back.w == 3.0) { return backplate(); }
  return sc.back.xyz;
}
fn catcher(o: vec3f, d: vec3f, t: f32) -> vec4f {
  var x = o + d * t; x.z = sc.floor.y;
  let n = vec3f(0.0, 0.0, select(-1.0, 1.0, d.z < 0.0));
  let prior = lift(x, n); let f = basis(n); let by = Chosen(x, -1.0);
  var lit = 0.0; var open = 0.0;
  let us = rnd(); let ls = lightSample(by, us, rnd2());
  if (ls.pdf > 0.0 && lum(ls.radiance) > 0.0 && dot(ls.wi, n) > 0.0) {
    let z = dot(ls.wi, n);
    var w = 1.0;
    if (!ls.delta && ls.glossy) { w = heuristic(ls.pdf, z / PI); }
    let c = lum(ls.radiance) / PI * z * w / ls.pdf;
    if (c < 1e30) { open += c; if (!ls.shadow || !blocked(prior, ls.wi, ls.distance)) { lit += c; } }
  }
  let l = cosine(rnd2());
  if (l.z > 0.0) {
    let wi = normalize(f * l); let pdf = l.z / PI;
    let h = trace(prior, wi, FAR, false);
    let all = crossed(prior, wi, FAR, pdf, by) + escaped(wi, pdf, by);
    var got = all;
    if (h.tri != 0xffffffffu) { got = crossed(prior, wi, h.t, pdf, by); }
    let a = lum(all); let r = lum(got);
    if (a < 1e30 && r < 1e30) { open += a; lit += r; }
  }
  let keep = select(1.0, clamp(lit / open, 0.0, 1.0), open > 0.0);
  if (sc.back.w == 2.0) { return vec4f(0.0, 0.0, 0.0, 1.0 - keep); }
  return vec4f(behind(d) * keep, 1.0);
}
fn radiance(o0: vec3f, d0: vec3f) -> vec4f {
  var o = o0; var d = d0;
  var sum = vec3f(0.0); var through = vec3f(1.0); var alpha = 1.0;
  var pdf = -1.0; var prior = Chosen(o, -1.0);
  let depth = u32(sc.floor.z);
  for (var bounce = 0u; bounce <= depth; bounce++) {
    let h = trace(o, d, FAR, false);
    var tf = FAR;
    if (sc.floor.x == 1.0 || (sc.floor.x == 2.0 && pdf < 0.0)) { if (d.z != 0.0) { let t = (sc.floor.y - o.z) / d.z; if (t > EPS) { tf = t; } } }
    let near = min(h.t, tf);
    let on = crossed(o, d, near, pdf, prior);
    sum += capped(through * on, bounce >= 2u);
    if (near >= FAR) {
      if (pdf < 0.0) { if (sc.back.w == 2.0) { alpha = select(0.0, 1.0, peak(on) > 0.0); } else { sum += through * behind(d); } }
      else { sum += capped(through * escaped(d, pdf, prior), bounce >= 2u); }
      break;
    }
    var x: vec3f; var ng: vec3f; var ns: vec3f; var id = 0u;
    if (tf < h.t) {
      if (sc.floor.x == 2.0) { let c = catcher(o, d, tf); return vec4f(sum + through * c.xyz, c.w); }
      x = o + d * tf; x.z = sc.floor.y;
      ng = vec3f(0.0, 0.0, select(-1.0, 1.0, d.z < 0.0)); ns = ng;
    } else {
      let t = tris[h.tri]; id = u32(t.p0.w);
      let b = vec3f(1.0 - h.b.x - h.b.y, h.b);
      let hit = t.p0.xyz * b.x + t.p1.xyz * b.y + t.p2.xyz * b.z;
      let wound = cross(t.p1.xyz - t.p0.xyz, t.p2.xyz - t.p0.xyz);
      ng = normalize(wound);
      if (dot(ng, d) > 0.0) { ng = -ng; }
      if (EMIT) {
        // G4: an emitter reflects nothing: its light, against the choice of it as a light, and the path ends.
        let e = surfaces[id * ${SURFACE_VEC4}u + 19u];
        if (e.w > -1.5) {
          var m = 1.0;
          if (pdf >= 0.0 && e.w >= 0.0) { let l = u32(e.w); m = heuristic(pdf, chance(l, prior) * h.t * h.t / (L(l, 3u).w * max(abs(dot(ng, d)), 1e-7))); }
          sum += capped(through * e.xyz * m, bounce >= 2u);
          break;
        }
      }
      ns = ng; x = hit;
      if (t.n0.w > 0.5) {
        let n = t.n0.xyz * b.x + t.n1.xyz * b.y + t.n2.xyz * b.z;
        if (dot(n, n) > 1e-12) {
          ns = normalize(n); if (dot(ns, ng) < 0.0) { ns = -ns; } if (dot(ns, d) >= -1e-4) { ns = ng; }
          // Geometry::terminator_point: the hit lifted onto the smooth surface.
          let side = select(1.0, -1.0, dot(n, ng) < 0.0);
          let n0 = t.n0.xyz * side; let n1 = t.n1.xyz * side; let n2 = t.n2.xyz * side;
          x -= n0 * (min(0.0, dot(hit - t.p0.xyz, n0)) * b.x) + n1 * (min(0.0, dot(hit - t.p1.xyz, n1)) * b.y) + n2 * (min(0.0, dot(hit - t.p2.xyz, n2)) * b.z);
        }
      }
      let bent = bend(id, t, hit, wound, d, Bent(x, ns, ng));
      x = bent.point; ns = bent.normal; ng = bent.geometric;
    }
    if (bounce >= depth) { break; }
    let s = load(id);
    var f = basis(ns);
    if (s.tangent > 0.5) {
      var g = cross(s.axis, x - s.centre); g -= ns * dot(ns, g);
      if (dot(g, g) <= 1e-12) { g = s.xAxis - ns * dot(ns, s.xAxis); }
      if (dot(g, g) > 1e-12) { g = normalize(g); f = mat3x3f(g, cross(ns, g), ns); }
    }
    let wo = -d * f; // the transpose: into the frame
    if (wo.z <= 0.0) { break; }
    let w = chances(s, wo);
    let start = lift(x, ng);
    let here = choose(x);
    let us = rnd(); let ls = lightSample(here, us, rnd2());
    if (ls.pdf > 0.0 && ls.pdf < FAR && lum(ls.radiance) > 0.0) {
      let wi = ls.wi * f;
      let e = respond(s, wo, wi, w, !ls.glossy);
      if (peak(e.f) > 0.0 && (!ls.shadow || !blocked(start, ls.wi, ls.distance))) {
        var m = 1.0;
        if (!ls.delta && ls.glossy) { m = heuristic(ls.pdf, e.pdf); }
        sum += capped(through * e.f * ls.radiance * (wi.z * m / ls.pdf), bounce >= 1u);
      }
    }
    let l = scatter(s, wo, w, rnd2());
    if (l.z <= 0.0) { break; }
    let e = respond(s, wo, l, w, false);
    if (!(e.pdf > 0.0 && e.pdf < FAR)) { break; }
    let wi = normalize(f * l);
    if (dot(wi, ng) <= 0.0) { break; }
    through *= e.f * (l.z / e.pdf);
    if (bounce >= 2u) { let q = clamp(peak(through), 0.05, 1.0); if (rnd() >= q) { break; } through /= q; }
    if (!(peak(through) > 0.0 && finite(through))) { break; }
    pdf = e.pdf; prior = here; o = start; d = wi;
  }
  return vec4f(sum, alpha);
}

fn pixel(u: f32) -> f32 {
  let k = sc.optics.w;
  if (k == 1.0) { return 0.5; }
  if (k == 2.0) { return 0.5 + select(1.0 - sqrt(2.0 - 2.0 * u), sqrt(2.0 * u) - 1.0, u < 0.5); }
  if (k == 3.0) {
    let s = clamp(select(1.0 - sqrt(max(0.0, 0.5 - 0.5 * u)), sqrt(0.5 * u), u < 0.5) * 255.0, 0.0, 255.0);
    let i = min(u32(s), 254u);
    return 0.5 + mix(tables[2048u + i], tables[2049u + i], s - f32(i));
  }
  return u;
}

@compute @workgroup_size(${GROUP}, ${GROUP})
fn main(@builtin(global_invocation_id) g: vec3u) {
  let size = vec2u(sc.size.zw);
  let at = vec2u(g.x, g.y + job.row);
  if (at.x >= size.x || at.y >= size.y) { return; }
  let i = at.y * size.x + at.x;
  var total = vec4f(0.0);
  var squares = 0.0;
  for (var k = 0u; k < job.count; k++) {
    rng = mix32(i ^ mix32((job.sample + k) ^ mix32(job.seed)));
    let uv = (vec2f(at) + vec2f(pixel(rnd()), pixel(rnd()))) / sc.size.zw;
    screen = uv;
    let q = vec2f(uv.x - 0.5, 0.5 - uv.y) * vec2f(sc.right.w, sc.up.w);
    var o = sc.eye.xyz; var d = sc.forward.xyz;
    if (sc.forward.w > 0.5) { o += sc.right.xyz * q.x + sc.up.xyz * q.y; }
    else {
      d = normalize(sc.forward.xyz * sc.optics.x + sc.right.xyz * q.x + sc.up.xyz * q.y);
      if (sc.eye.w > 0.0) {
        let focus = o + d * (sc.optics.y / dot(d, sc.forward.xyz)); let l = disk(rnd2()) * sc.eye.w;
        o += sc.right.xyz * l.x + sc.up.xyz * l.y; d = normalize(focus - o);
      }
    }
    let c = radiance(o, d);
    if (finite(c.xyz)) { total += c; let l = lum(c.xyz); squares += l * l; } else { total += vec4f(0.0, 0.0, 0.0, c.w); }
  }
  sums[i] += total;
  lum2[i] += squares;
}
`;
