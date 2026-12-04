// G7: the material programs in the GPU tracer's shader (wgsl.ts includes it): rt-core's program/interp.rs (the
// interpreter), program/noise.rs (the gradient noise), program/shade.rs (the shading point, what the outputs make of the
// material), surroundings.rs and geometry/bends.rs (`MeshBends::within`), and bevel.rs `BevelSetup::curvature`. The
// program is data in the surfaces' buffer (programs.ts says how it is laid out): editing a node compiles no shader.
// What differs from the engine is the last bits of the elementary functions.

import { BEND_NODE_VEC4, BEND_VEC4 } from './bends';
import { GPU_F_REGISTERS, GPU_V_REGISTERS, OP_MAPLOD } from './programs';

/** `SV`: vec4s of a surface record (scene.ts `SURFACE_VEC4`). */
export const wgslPrograms = (SV: number): string => /* wgsl */ `
// ---------------------------------------------------------------- material programs (G7; program/*.rs)
var<private> rf: array<f32, ${GPU_F_REGISTERS}>;
var<private> rv: array<vec3f, ${GPU_V_REGISTERS}>;
/// The level of detail each image and mapping is read on (below 0: not measured yet).
var<private> lods: array<f32, 32>;
/// Where the program that runs has its constants and its outputs.
var<private> progConsts: u32;
var<private> progOutputs: u32;
/// Where a program runs (shade.rs \`HitHost\`): the hit, and what it measured of the part there.
struct Host {
  id: u32, triangle: f32, clearance: f32, outside: bool,
  // The hit in the mesh's space and in the world; the triangle's normal as wound (world) and whether the ray met its front.
  p: vec3f, point: vec3f, wound: vec3f, sgn: f32,
  // The hit's own shading normal and the triangle's, both facing the ray (world).
  normal: vec3f, ng: vec3f,
  // The ray's footprint in the part's space, and the change of each UV set along its two axes ([2 × set + axis]).
  foot: bool, dx: vec3f, dy: vec3f, duv: array<vec2f, 4>,
  // The last curvature measured: its radius (below 0: none), the convexity and the concavity.
  measured: f32, convex: f32, concave: f32,
  // G8: the direction (the part's space) the first pattern a run sampled stretches the roughness along.
  grained: bool, grain: vec3f,
}
var<private> host: Host;
/// The checks' probe runs a program away from any part (wgsl.ts \`probe\`): it measures nothing, as the reference without a host.
var<private> hostless: bool;
/// G8: the last pattern a run sampled (its numbers, kind, point and normal), which the other outputs of the same node read again.
var<private> lastPattern: Patterned;
var<private> lastSet: bool;
var<private> lastK: u32;
var<private> lastKind: u32;
var<private> lastP: vec3f;
var<private> lastN: vec3f;
fn pc(k: u32) -> f32 { return surfaces[progConsts + (k >> 2u)][k & 3u]; }
fn pc3(k: u32) -> vec3f { return vec3f(pc(k), pc(k + 1u), pc(k + 2u)); }

// The gradient noise (noise.rs): Perlin's improved noise and simplex noise, a hash for each lattice corner.
fn hash3(c: vec3u, seed: u32) -> u32 {
  var h = (c.x * 73856093u) ^ (c.y * 19349663u) ^ (c.z * 83492791u) ^ (seed * 0x9e3779b1u);
  h ^= h >> 16u; h *= 0x7feb352du; h ^= h >> 15u; h *= 0x846ca68bu; h ^= h >> 16u;
  return h;
}
fn gradn(h: u32, p: vec3f) -> f32 {
  let g = h & 15u;
  let u = select(p.y, p.x, g < 8u);
  let v = select(select(p.z, p.x, g == 12u || g == 14u), p.y, g < 4u);
  return select(-u, u, (g & 1u) == 0u) + select(-v, v, (g & 2u) == 0u);
}
fn lattice(f: vec3f) -> vec3u { return bitcast<vec3u>(vec3i(f)); }
fn perlin3(p: vec3f, seed: u32) -> f32 {
  if (!all(abs(p) <= vec3f(1e9))) { return 0.0; }
  let fl = floor(p); let i = lattice(fl); let j = i + vec3u(1u);
  let a = p - fl; let b = a - 1.0;
  let w = a * a * a * (a * (a * 6.0 - 15.0) + 10.0);
  let g000 = gradn(hash3(i, seed), a);
  let g100 = gradn(hash3(vec3u(j.x, i.y, i.z), seed), vec3f(b.x, a.y, a.z));
  let g010 = gradn(hash3(vec3u(i.x, j.y, i.z), seed), vec3f(a.x, b.y, a.z));
  let g110 = gradn(hash3(vec3u(j.x, j.y, i.z), seed), vec3f(b.x, b.y, a.z));
  let g001 = gradn(hash3(vec3u(i.x, i.y, j.z), seed), vec3f(a.x, a.y, b.z));
  let g101 = gradn(hash3(vec3u(j.x, i.y, j.z), seed), vec3f(b.x, a.y, b.z));
  let g011 = gradn(hash3(vec3u(i.x, j.y, j.z), seed), vec3f(a.x, b.y, b.z));
  let g111 = gradn(hash3(j, seed), b);
  let x0 = g000 + w.x * (g100 - g000); let x1 = g010 + w.x * (g110 - g010);
  let x2 = g001 + w.x * (g101 - g001); let x3 = g011 + w.x * (g111 - g011);
  let y0 = x0 + w.y * (x1 - x0); let y1 = x2 + w.y * (x3 - x2);
  return y0 + w.z * (y1 - y0);
}
fn simplexCorner(h: u32, p: vec3f) -> f32 {
  let t = 0.6 - p.x * p.x - p.y * p.y - p.z * p.z;
  if (t < 0.0) { return 0.0; }
  let t2 = t * t;
  return t2 * t2 * gradn(h, p);
}
fn simplex3(p: vec3f, seed: u32) -> f32 {
  if (!all(abs(p) <= vec3f(1e9))) { return 0.0; }
  let s = (p.x + p.y + p.z) * (1.0 / 3.0);
  let fi = floor(p + s);
  let t = (fi.x + fi.y + fi.z) * (1.0 / 6.0);
  let p0 = p - (fi - t);
  // The simplex the point is in, by the order of its offsets.
  var o1 = vec3u(0u, 1u, 0u); var o2 = vec3u(1u, 1u, 0u);
  if (p0.x >= p0.y) {
    if (p0.y >= p0.z) { o1 = vec3u(1u, 0u, 0u); }
    else if (p0.x >= p0.z) { o1 = vec3u(1u, 0u, 0u); o2 = vec3u(1u, 0u, 1u); }
    else { o1 = vec3u(0u, 0u, 1u); o2 = vec3u(1u, 0u, 1u); }
  } else if (p0.y < p0.z) { o1 = vec3u(0u, 0u, 1u); o2 = vec3u(0u, 1u, 1u); }
  else if (p0.x < p0.z) { o2 = vec3u(0u, 1u, 1u); }
  let p1 = p0 - vec3f(o1) + (1.0 / 6.0);
  let p2 = p0 - vec3f(o2) + (2.0 / 6.0);
  let p3 = p0 - 1.0 + (3.0 / 6.0);
  let i = lattice(fi);
  return 32.0 * (simplexCorner(hash3(i, seed), p0) + simplexCorner(hash3(i + o1, seed), p1) + simplexCorner(hash3(i + o2, seed), p2) + simplexCorner(hash3(i + vec3u(1u), seed), p3));
}
fn fbm(simplex: bool, p: vec3f, octaves: f32, lacunarity: f32, gain: f32, seed: u32) -> f32 {
  let n = u32(clamp(floor(octaves + 0.5), 1.0, 8.0));
  var sum = 0.0; var norm = 0.0; var amp = 1.0; var freq = 1.0;
  for (var o = 0u; o < n; o++) {
    var v = 0.0;
    if (simplex) { v = simplex3(p * freq, seed + o); } else { v = perlin3(p * freq, seed + o); }
    sum += amp * v; norm += amp; amp *= gain; freq *= lacunarity;
  }
  return 0.5 + 0.5 * (sum / norm);
}

// The instructions' own functions (interp.rs).
fn clamp01(x: f32) -> f32 { return clamp(x, 0.0, 1.0); }
fn sstep(e0: f32, e1: f32, x: f32) -> f32 {
  if (e1 == e0) { return select(1.0, 0.0, x < e0); }
  let t = clamp01((x - e0) / (e1 - e0));
  return t * t * (3.0 - 2.0 * t);
}
fn powOp(x: f32, y: f32) -> f32 {
  if (x > 0.0) { return pow(x, y); }
  if (x == 0.0) { return select(0.0, 1.0, y == 0.0); }
  if (x < 0.0 && y == floor(y) && abs(y) <= 16777216.0) { let r = pow(-x, y); return select(r, -r, y - 2.0 * floor(y * 0.5) != 0.0); }
  return 0.0;
}
fn smoothMin(x: f32, y: f32, k: f32) -> f32 {
  let m = select(x, y, y < x);
  if (!(k > 0.0)) { return m; }
  let h = max(k - abs(x - y), 0.0) / k;
  return m - h * h * k * 0.25;
}
fn unitOr(x: vec3f, fallback: vec3f) -> vec3f { let l = length(x); if (!(l > 0.0 && l < FAR)) { return fallback; } return x / l; }
fn blendOp(mode: u32, x: vec3f, y: vec3f, t: f32) -> vec3f {
  var r = y;
  switch (mode) {
    case 1u: { r = x + y; }
    case 2u: { r = x * y; }
    case 3u: { r = x - y; }
    case 4u: { r = 1.0 - (1.0 - x) * (1.0 - y); }
    case 5u: { r = abs(x - y); }
    case 6u: { r = select(x, y, y > x); }
    case 7u: { r = select(x, y, y < x); }
    case 8u: { r = select(1.0 - 2.0 * (1.0 - x) * (1.0 - y), 2.0 * x * y, x < vec3f(0.5)); }
    default: {}
  }
  return x + t * (r - x);
}
/// Turns about an axis, -0.5 to 0.5.
fn turnsOf(s: f32, t: f32) -> f32 {
  var a = 0.0; if (s != 0.0 || t != 0.0) { a = atan2(t, s); }
  let c = (a + 0.5 * PI) / TAU;
  return c - floor(c + 0.5);
}
/// The coordinates of a projection before its turn, repeat and offset, and its centre (\`map_coords\`); m: its nine constants.
fn mapCoords(m: u32, p: vec3f, n: vec3f, uv: vec3f) -> vec4f {
  let proj = pc(m); let axis = pc(m + 1u); let size = pc(m + 2u);
  if (proj == 0.0) { return vec4f(uv.xy, 0.0, 0.0); }
  // The cross-section axes of the axis: Z (x, y, z), X (y, z, x), Y (z, x, y).
  var c = p; if (axis == 0.0) { c = p.yzx; } else if (axis != 2.0) { c = p.zxy; }
  if (proj == 1.0) { return vec4f(select(p.y, p.x, axis == 2.0 || axis == 1.0) / size, select(p.z, p.y, axis == 2.0) / size, 0.0, 0.5); }
  if (proj == 2.0) {
    let a = abs(n); var q: vec2f;
    if (a.x >= a.y && a.x >= a.z) { q = vec2f(select(-p.y, p.y, n.x >= 0.0), p.z); }
    else if (a.y >= a.z) { q = vec2f(select(-p.x, p.x, n.y <= 0.0), p.z); }
    else { q = vec2f(select(-p.x, p.x, n.z >= 0.0), p.y); }
    return vec4f(q / size, 0.0, 0.5);
  }
  if (proj == 3.0) { return vec4f(turnsOf(c.x, c.y), c.z / size, 0.0, 0.5); }
  if (proj == 4.0) {
    let r = length(p); var v = 0.0;
    if (r > 0.0) { v = asin(clamp(c.z / r, -1.0, 1.0)) / PI; }
    return vec4f(turnsOf(c.x, c.y), v, 0.0, 0.5);
  }
  return vec4f(c / size, 0.0);
}
/// What a turn, a repeat make of a change of the coordinates.
fn mapTurn(m: u32, d: vec2f) -> vec2f {
  let cs = vec2f(pc(m + 3u), pc(m + 4u)); let q = d * vec2f(pc(m + 5u), pc(m + 6u));
  return vec2f(cs.x * q.x - cs.y * q.y, cs.y * q.x + cs.x * q.y);
}
fn lodOfChange(image: u32, a: vec2f, b: vec2f) -> f32 {
  let size = vec2f(levelSize(image, 0u)); let x = a * size; let y = b * size;
  let r = max(dot(x, x), dot(y, y));
  if (!(r > 1.0)) { return 0.0; }
  return 0.5 * log2(min(r, FAR));
}
fn gradientOp(kind: u32, p: vec3f) -> f32 {
  var g = p.x;
  switch (kind) {
    case 1u: { g = select(0.0, p.x * p.x, p.x > 0.0); }
    case 2u: { let t = clamp01(p.x); g = t * t * (3.0 - 2.0 * t); }
    case 3u: { g = (p.x + p.y) * 0.5; }
    case 4u: { g = 1.0 - length(p); }
    case 5u: { var a = 0.0; if (p.x != 0.0 || p.y != 0.0) { a = atan2(p.y, p.x); } g = a / TAU + 0.5; }
    default: {}
  }
  return clamp01(g);
}
fn stripeOp(m: u32, p: vec3f, scale: f32, width: f32) -> f32 {
  let axis = pc(m);
  let q = select(select(p.x, p.z, axis == 2.0), p.y, axis == 1.0) * scale;
  let t = q - floor(q); let w = clamp01(width); let half = w * 0.5;
  let away = abs(t - half); let dist = min(1.0 - away, away);
  let e = clamp01(pc(m + 1u)) * 0.5 * min(1.0 - w, w);
  return 1.0 - sstep(half - e, half + e, dist);
}
fn rampOp(m: u32, x: f32) -> vec3f {
  let n = pc(m); let interp = pc(m + 1u); let first = m + 2u; let count = u32(n);
  var i = 0u; var copy = -1;
  if (n <= 1.0 || x <= pc(first)) { copy = 0; }
  else if (x >= pc(first + (count - 1u) * 4u)) { copy = i32(count) - 1; }
  else {
    while (f32(i) < n - 2.0 && x >= pc(first + (i + 1u) * 4u)) { i++; }
    if (interp == 2.0) { copy = i32(i); }
  }
  if (copy >= 0) { return pc3(first + u32(copy) * 4u + 1u); }
  let o = first + i * 4u;
  var t = (x - pc(o)) / (pc(o + 4u) - pc(o));
  if (interp == 1.0) { t = t * t * (3.0 - 2.0 * t); }
  let a = pc3(o + 1u);
  return a + t * (pc3(o + 5u) - a);
}
fn fresnelOp(ior: f32, cosv: f32) -> f32 {
  if (!(ior > 1.0)) { return 0.0; }
  let c = clamp01(abs(cosv));
  let g = sqrt(ior * ior - 1.0 + c * c);
  let a = (g - c) / (g + c); let b = (c * (g + c) - 1.0) / (c * (g - c) + 1.0);
  return clamp01(0.5 * a * a * (1.0 + b * b));
}
/// The tangent frame around n: t orthogonalised against it (\`frame_around\`); its second axis is n × it.
fn tangentAround(n: vec3f, t: vec3f) -> vec3f {
  let q = t - dot(t, n) * n; let l = length(q);
  if (l > 1e-6) { return q / l; }
  return basis(n)[0];
}
fn normalMapOp(space: u32, color: vec3f, s: f32, n0: vec3f, t: vec3f) -> vec3f {
  var m = 2.0 * color - 1.0;
  if (space == 1u) {
    let r = unitOr(n0 + s * (unitOr(m, n0) - n0), n0);
    let k = dot(r, n0);
    if (k < 0.0) { return unitOr(r - 2.0 * k * n0, n0); }
    return r;
  }
  m.z = abs(m.z);
  let ft = tangentAround(n0, t); let fb = cross(n0, ft);
  return unitOr(ft * (m.x * s) + fb * (m.y * s) + n0 * m.z, n0);
}

// What a program asks of the part (shade.rs \`HitHost\`).
/// A normal of the world in the hit's mesh.
fn toMesh(n: vec3f) -> vec3f {
  let s = host.id * ${SV}u + 12u;
  return safeUnit(surfaces[s + 1u].xyz * n.x + surfaces[s + 2u].xyz * n.y + surfaces[s + 3u].xyz * n.z);
}
/// BevelSetup::curvature: the convexity and the concavity of the part at the hit within a radius, from its sharp edges.
fn measure(radius: f32) -> vec2f {
  if (hostless) { return vec2f(0.0); }
  if (host.measured == radius) { return vec2f(host.convex, host.concave); }
  host.measured = radius; host.convex = 0.0; host.concave = 0.0;
  let b = surfaces[host.id * ${SV}u + 12u];
  let r = radius / surfaces[host.id * ${SV}u + 21u].w;
  if (!(r > 0.0 && r < FAR) || b.y == 0.0 || host.clearance > r) { return vec2f(0.0); }
  let found = edgesWithin(host.p, r, u32(b.y), u32(b.z));
  if (found == 0u) { return vec2f(0.0); }
  let ng = toMesh(host.wound) * (b.w * host.sgn);
  var ns = toMesh(host.normal);
  if (!(dot(ns, ns) > 0.0) || dot(ns, ng) < 0.0) { ns = ng; }
  let f = basis(ns);
  // The edges found, before another search writes over them.
  var ids: array<u32, 8>;
  for (var i = 0u; i < found; i++) { ids[i] = nearId[i]; }
  for (var i = 0u; i < found; i++) {
    let q = pullOf(u32(b.z) + ids[i], host.triangle, host.p, ng, ns, host.sgn, f, r);
    if (!q.there) { continue; }
    var near = 1.0 - q.d / r;
    if (!(near > 0.0)) { continue; }
    near = min(near, 1.0);
    let w = near * near * (3.0 - 2.0 * near) * q.m;
    if (q.convex) { host.convex = max(host.convex, w); } else { host.concave = max(host.concave, w); }
  }
  return vec2f(host.convex, host.concave);
}
// geometry/bends.rs \`MeshBends::within\`.
fn turnWithin(k: f32, r: f32) -> f32 {
  let x = min(k * r, 1.0);
  if (!(x > 0.0)) { return 0.0; }
  return min(x + 0.443 * x * x * x, 1.0);
}
fn closeness(d2: f32, r: f32) -> f32 {
  let near = min(1.0 - sqrt(d2) / r, 1.0);
  if (!(near > 0.0)) { return 0.0; }
  return near * near * (3.0 - 2.0 * near);
}
fn triangleDistance2(p: vec3f, a: vec3f, b: vec3f, c: vec3f) -> f32 {
  let n = cross(b - a, c - a); let l2 = dot(n, n);
  if (l2 > 0.0 && dot(cross(b - a, p - a), n) >= 0.0 && dot(cross(c - b, p - b), n) >= 0.0 && dot(cross(a - c, p - c), n) >= 0.0) { let h = dot(p - a, n); return h * h / l2; }
  return min(onSegment(p, a, b).x, min(onSegment(p, b, c).x, onSegment(p, c, a).x));
}
/// The most a node of the bends can give.
fn bendMost(node: u32, p: vec3f, r: f32) -> f32 {
  let lo = edges[node]; let d = max(max(lo.xyz - p, p - edges[node + 1u].xyz), vec3f(0.0));
  return closeness(dot(d, d), r) * turnWithin(lo.w, r);
}
/// surroundings.rs \`rounded\`: how much the part's own surface bends (convex) at the hit within a radius.
fn roundedAt(radius: f32) -> f32 {
  let v = surfaces[host.id * ${SV}u + 21u];
  let r = radius / v.w;
  if (hostless || !(host.outside && r > 0.0 && r < FAR) || v.x == 0.0) { return 0.0; }
  let n = toMesh(host.normal); let p = host.p;
  let own = u32(host.triangle);
  var best = turnWithin(edges[u32(v.z) + (own >> 2u)][own & 3u], r);
  if (best >= 1.0) { return best; }
  let root = u32(v.x); let first = u32(v.y);
  var stack: array<vec2f, 64>;
  stack[0] = vec2f(0.0, bendMost(root, p, r));
  var top = 1u; var visits = 0u;
  while (top > 0u && visits < 256u) {
    top--;
    let e = stack[top];
    if (e.y <= best) { continue; }
    visits++;
    let code = edges[root + u32(e.x) * ${BEND_NODE_VEC4}u + 1u].w;
    if (code < 0.0) {
      let c = u32(-code - 1.0);
      for (var k = c >> 3u; k < (c >> 3u) + (c & 7u); k++) {
        let b = first + k * ${BEND_VEC4}u; let v0 = edges[b]; let t = turnWithin(v0.w, r);
        if (t > best && dot(edges[b + 3u].xyz, n) > 0.0) { best = max(best, closeness(triangleDistance2(p, v0.xyz, edges[b + 1u].xyz, edges[b + 2u].xyz), r) * t); }
      }
      continue;
    }
    let l = u32(code);
    let ml = bendMost(root + l * ${BEND_NODE_VEC4}u, p, r); let mr = bendMost(root + (l + 1u) * ${BEND_NODE_VEC4}u, p, r);
    // The more promising child last, so that it is opened first.
    var one = vec2f(f32(l), ml); var other = vec2f(f32(l + 1u), mr);
    if (ml < mr) { let x = one; one = other; other = x; }
    if (top + 2u <= 64u) { stack[top] = other; stack[top + 1u] = one; top += 2u; } else { stack[top] = one; top++; }
  }
  return best;
}
const RING = array<vec2f, 8>(vec2f(1.0, 0.0), vec2f(0.70710678, 0.70710678), vec2f(0.0, 1.0), vec2f(-0.70710678, 0.70710678), vec2f(-1.0, 0.0), vec2f(-0.70710678, -0.70710678), vec2f(0.0, -1.0), vec2f(0.70710678, -0.70710678));
/// surroundings.rs \`near\`: how close something is to the surface at the hit, within a radius: thirteen fixed directions.
fn nearAt(radius: f32) -> f32 {
  if (hostless || !(radius > 0.0 && radius < FAR)) { return 0.0; }
  let own = toMesh(host.normal);
  if (!(dot(own, own) > 0.0)) { return 0.0; }
  let s = host.id * ${SV}u + 12u;
  let m0 = surfaces[s + 1u].xyz; let m1 = surfaces[s + 2u].xyz; let m2 = surfaces[s + 3u].xyz;
  let f = basis(own); let origin = lift(host.point, host.ng);
  var sum = 0.0;
  for (var i = 0u; i < 13u; i++) {
    var l = vec3f(0.0, 0.0, 1.0);
    if (i < 8u) { l = vec3f(RING[i] * 0.9396926, 0.34202015); } else if (i < 12u) { l = vec3f(RING[2u * (i - 8u) + 1u] * 0.57357645, 0.81915206); }
    let o = f * l;
    let dir = safeUnit(vec3f(dot(m0, o), dot(m1, o), dot(m2, o)));
    if (!(dot(dir, host.ng) >= 0.05)) { continue; }
    let h = trace(origin, dir, radius, false);
    if (h.tri != 0xffffffffu) { let w = clamp01(1.0 - h.t / radius); sum += w * w * (3.0 - 2.0 * w); }
  }
  return min(sum / 3.0, 1.0);
}

/// interp.rs \`Runner::run\`: the program at \`at\` of the surfaces' buffer, on the registers of the shading point.
fn runProgram(at: u32) {
  let head = surfaces[at];
  progConsts = at + u32(head.y); progOutputs = at + u32(head.z);
  for (var i = 0u; i < 32u; i++) { lods[i] = -1.0; }
  lastSet = false; host.grained = false;
  let count = u32(head.x);
  for (var pcAt = 0u; pcAt < count; pcAt++) {
    let i0 = surfaces[at + 1u + 2u * pcAt]; let i1 = surfaces[at + 2u + 2u * pcAt];
    let d = u32(i0.y); let a = u32(i0.z); let b = u32(i0.w); let c = u32(i1.x); let k = u32(i1.y);
    switch (u32(i0.x)) {
      case 1u: { rf[d] = pc(k); }
      case 2u: { rv[d] = pc3(k); }
      case 3u: { rf[d] = rf[a]; }
      case 4u: { rv[d] = rv[a]; }
      case 5u: { rv[d] = vec3f(rf[a]); }
      case 6u: { rf[d] = lum(rv[a]); }
      case 7u: { rf[d] = (rv[a].x + rv[a].y + rv[a].z) / 3.0; }
      case 8u: { rf[d] = rv[a].x; }
      case 9u: { rf[d] = rv[a].y; }
      case 10u: { rf[d] = rv[a].z; }
      case 11u: { rv[d] = vec3f(rf[a], rf[b], rf[c]); }
      case 20u: { rf[d] = rf[a] + rf[b]; }
      case 21u: { rf[d] = rf[a] - rf[b]; }
      case 22u: { rf[d] = rf[a] * rf[b]; }
      case 23u: { var q = 0.0; if (rf[b] != 0.0) { q = rf[a] / rf[b]; } rf[d] = q; }
      case 24u: { rf[d] = powOp(rf[a], rf[b]); }
      case 25u: { rf[d] = select(rf[a], rf[b], rf[b] < rf[a]); }
      case 26u: { rf[d] = select(rf[a], rf[b], rf[b] > rf[a]); }
      case 27u: { rf[d] = smoothMin(rf[a], rf[b], rf[c]); }
      case 28u: { rf[d] = -smoothMin(-rf[a], -rf[b], rf[c]); }
      case 29u: { rf[d] = abs(rf[a]); }
      case 30u: { rf[d] = sstep(rf[b], rf[c], rf[a]); }
      case 31u: { rf[d] = rf[a] * rf[b] + rf[c]; }
      case 32u: { rf[d] = select(0.0, 1.0, rf[a] < rf[b]); }
      case 33u: { rf[d] = select(0.0, 1.0, rf[a] > rf[b]); }
      case 34u: { rf[d] = floor(rf[a]); }
      case 35u: { rf[d] = rf[a] - floor(rf[a]); }
      case 36u: { rf[d] = sin(rf[a]); }
      case 37u: { rf[d] = clamp01(rf[a]); }
      case 38u: { rf[d] = rf[a] + rf[c] * (rf[b] - rf[a]); }
      case 39u: { rf[d] = 1.0 - rf[a]; }
      case 50u: { rv[d] = rv[a] + rv[b]; }
      case 51u: { rv[d] = rv[a] - rv[b]; }
      case 52u: { rv[d] = rv[a] * rv[b]; }
      case 53u: { rv[d] = rv[a] * rf[b]; }
      case 54u: { rv[d] = rv[a] + rf[c] * (rv[b] - rv[a]); }
      case 55u: { rv[d] = clamp(rv[a], vec3f(0.0), vec3f(1.0)); }
      case 56u: { rv[d] = unitOr(rv[a], rv[b]); }
      case 57u: { rv[d] = 1.0 - rv[a]; }
      case 58u: { rf[d] = dot(rv[a], rv[b]); }
      case 59u: { rf[d] = length(rv[a]); }
      case 70u: { rv[d] = blendOp(k, rv[a], rv[b], clamp01(rf[c])); }
      case 80u: {
        let q = mapCoords(k, rv[a], rv[b], rv[c]);
        rv[d] = vec3f(mapTurn(k, q.xy) + vec2f(pc(k + 7u), pc(k + 8u)) + q.w, q.z);
      }
      case ${OP_MAPLOD}u: {
        // The level of detail of the images read with the MAP before: the change of its coordinates across the footprint.
        if (host.foot) {
          var lod = 0.0;
          if (i1.w >= 0.0) {
            let q = mapCoords(k, rv[a], rv[b], rv[c]);
            let round = pc(k) == 3.0 || pc(k) == 4.0;
            var change: array<vec2f, 2>;
            for (var axis = 0u; axis < 2u; axis++) {
              var duv = vec2f(0.0); if (d > 0u) { duv = host.duv[2u * (d - 1u) + axis]; }
              let moved = mapCoords(k, rv[a] + select(host.dy, host.dx, axis == 0u), rv[b], rv[c] + vec3f(duv, 0.0));
              var du = moved.x - q.x; if (round) { du -= floor(du + 0.5); }
              change[axis] = mapTurn(k, vec2f(du, moved.y - q.y));
            }
            lod = lodOfChange(u32(i1.w), change[0], change[1]);
          }
          lods[u32(i1.z)] = lod;
        }
      }
      case 90u: {
        var texel = vec4f(1.0, 1.0, 1.0, 0.0);
        if (i1.y >= 0.0) {
          var lod = 0.0;
          if (host.foot && i1.z > 0.0) {
            let code = u32(i1.w); let slot = code & 63u;
            if (i1.z == 2.0 && lods[slot] < 0.0) { let uvs = 2u * (code >> 6u); lods[slot] = lodOfChange(k, host.duv[uvs], host.duv[uvs + 1u]); }
            lod = max(lods[slot], 0.0);
          }
          texel = sampleImage(k, rv[a].xy, lod, c);
        }
        rv[d] = texel.rgb;
        if (i0.w >= 0.0) { rf[b] = texel.a; }
      }
      case 100u, 101u: {
        let seed = u32(i1.z) | (u32(i1.w) << 16u);
        let p = rv[a] * rf[b];
        var o = vec3f(0.0);
        let channels = select(1u, 3u, u32(i0.x) == 101u);
        for (var ch = 0u; ch < channels; ch++) { o[ch] = fbm(pc(k) == 1.0, p, pc(k + 1u), pc(k + 2u), pc(k + 3u), seed + select(0u, 7919u * (ch + 1u), channels == 3u)); }
        if (channels == 3u) { rv[d] = o; } else { rf[d] = o.x; }
      }
      case 110u: { rf[d] = gradientOp(k, rv[a]); }
      case 111u: { let q = floor(rv[a] * rf[b]); let sum = q.x + q.y + q.z; rf[d] = sum - 2.0 * floor(sum * 0.5); }
      case 112u: { rf[d] = stripeOp(k, rv[a], rf[b], rf[c]); }
      case 113u: { rv[d] = rampOp(k, clamp01(rf[a])); }
      case 120u: { rf[d] = fresnelOp(rf[a], dot(rv[c], rv[b])); }
      case 121u: {
        let fc = 1.0 - clamp01(abs(dot(rv[c], rv[b]))); let bl = clamp(rf[a], 0.001, 0.999);
        var q = 0.0; if (fc > 0.0) { q = pow(fc, (1.0 - bl) / bl); }
        rf[d] = q;
      }
      case 122u: { rf[d] = measure(pc(k)).x; }
      case 123u: { rf[d] = measure(pc(k)).y; }
      case 126u: { rf[d] = max(measure(pc(k)).x, roundedAt(pc(k))); }
      case 127u: { rf[d] = max(measure(pc(k)).y, nearAt(pc(k))); }
      case 124u: { rv[d] = normalMapOp(k, rv[a], rf[b], rv[c], rv[5]); }
      case 125u: {
        let n0 = rv[a]; let t = tangentAround(n0, rv[5]);
        rv[d] = unitOr(n0 - (t * rf[b] + cross(n0, t) * rf[c]), n0);
      }
      case 130u, 131u, 132u, 133u, 140u, 141u, 142u, 143u: {
        // G8, the Wood and Fabric nodes: the pattern of the 25 constants at k, where the part has it placed; its colour, its
        // roughness over the one given, its height, or the normal tilted by its relief. One that draws nothing gives none.
        let code = u32(i0.x); let kind = select(2u, 1u, code < 140u);
        var found = false;
        if (PATTERNS) {
          let placed = placementOf(i1.y, kind);
          if (placed > 0u) {
            found = true;
            if (!(lastSet && lastK == k && lastKind == kind && all(lastP == rv[a]) && all(lastN == rv[b]))) {
              lastPattern = patterned(kind, progConsts, k, placed, rv[a], rv[b], rv[b]);
              lastSet = true; lastK = k; lastKind = kind; lastP = rv[a]; lastN = rv[b];
              if (lastPattern.grained && !host.grained) { host.grained = true; host.grain = lastPattern.grain; }
            }
          }
        }
        switch (code % 10u) {
          case 0u: { rv[d] = select(vec3f(0.0), lastPattern.color, found); }
          case 1u: { rf[d] = select(rf[c], rf[c] * lastPattern.rough + lastPattern.roughAdd, found); }
          case 2u: { rf[d] = select(0.0, lastPattern.height, found); }
          default: { var n = rv[b]; if (found && lastPattern.sloped) { n = bumped(rv[b], lastPattern.slope); } rv[d] = n; }
        }
      }
      default: {}
    }
  }
}
/// The value of output o after a run (a scalar in x).
fn programOutput(o: u32) -> vec3f {
  let e = surfaces[progOutputs + (o >> 1u)];
  let kind = select(e.x, e.z, (o & 1u) == 1u); let index = u32(select(e.y, e.w, (o & 1u) == 1u));
  if (kind == 0.0) { return vec3f(pc(index), 0.0, 0.0); }
  if (kind == 1.0) { return vec3f(rf[index], 0.0, 0.0); }
  if (kind == 2.0) { return pc3(index); }
  return rv[index];
}
/// v if it is a number, else the fallback, within lo..hi.
fn ranged(v: f32, fallback: f32, lo: f32, hi: f32) -> f32 { return select(fallback, clamp(v, lo, hi), v > -1e30 && v < 1e30); }
/// shade.rs \`resolve\`: the material with the outputs of the run. Its emission: an emitter's radiance, what any other adds.
fn resolved(m0: Mat) -> Mat {
  var m = m0;
  let c = programOutput(0u);
  m.base = vec3f(ranged(c.x, m0.base.x, 0.0, 1.0), ranged(c.y, m0.base.y, 0.0, 1.0), ranged(c.z, m0.base.z, 0.0, 1.0));
  m.metallic = ranged(programOutput(1u).x, m0.metallic, 0.0, 1.0);
  m.roughness = ranged(programOutput(2u).x, m0.roughness, 0.0, 1.0);
  m.anisotropy = ranged(programOutput(3u).x, m0.anisotropy, 0.0, 1.0);
  m.coat = ranged(programOutput(4u).x, m0.coat, 0.0, 1.0);
  m.coatRoughness = ranged(programOutput(5u).x, m0.coatRoughness, 0.0, 1.0);
  m.transmission = ranged(programOutput(6u).x, m0.transmission, 0.0, 1.0);
  m.ior = ranged(programOutput(7u).x, m0.ior, 1.0, 1e29);
  m.opacity = ranged(programOutput(11u).x, m0.opacity, 0.0, 1.0);
  let e = programOutput(9u);
  m.emission = vec3f(ranged(e.x, 0.0, 0.0, 1e29), ranged(e.y, 0.0, 0.0, 1e29), ranged(e.z, 0.0, 0.0, 1e29)) * ranged(programOutput(10u).x, 0.0, 0.0, 1e29);
  return m;
}
/// shade.rs \`context\`: the registers of the shading point of the hit, with the shading normal \`normal\` (world); the side
/// (1 or -1) that turns it to the outside of the part.
fn shadingPoint(l: ptr<function, Local>, normal: vec3f, toViewer: vec3f) -> f32 {
  let s = host.id * ${SV}u + 12u;
  let ns = toMesh(normal);
  let side = select(1.0, -1.0, dot(ns, (*l).n) < 0.0);
  var n = (*l).n; if (dot(ns, ns) > 0.0) { n = ns * side; }
  let sets = u32(surfaces[host.id * ${SV}u + 20u].w);
  var uv0 = vec3f(0.0); var gu = vec3f(0.0); var gv = vec3f(0.0);
  if (sets >= 1u) { uv0 = vec3f((*l).uv[0], 0.0); gu = (*l).gu[0]; gv = (*l).gv[0]; }
  var uv1 = uv0; if (sets >= 2u) { uv1 = vec3f((*l).uv[1], 0.0); }
  var i = safeUnit(vec3f(dot(surfaces[s + 4u].xyz, toViewer), dot(surfaces[s + 5u].xyz, toViewer), dot(surfaces[s + 6u].xyz, toViewer)));
  if (!(dot(i, i) > 0.0)) { i = n; }
  let along = gu - n * dot(n, gu);
  var t = basis(n)[0]; if (sets >= 1u && dot(along, along) > 1e-20) { t = normalize(along); }
  let b = cross(n, t);
  rv[0] = (*l).p; rv[1] = n; rv[2] = uv0; rv[3] = uv1; rv[4] = i; rv[5] = t; rv[6] = b;
  rv[7] = vec3f(dot(gu, t), dot(gv, t), 0.0); rv[8] = vec3f(dot(gu, b), dot(gv, b), 0.0);
  return side;
}
/// The hit a program runs at: the triangle t of the record id, met at \`hit\` (b: its weights) by a ray along d.
fn hostAt(id: u32, t: Tri, b: vec3f, hit: vec3f, wound: vec3f, d: vec3f, l: ptr<function, Local>) {
  let s = id * ${SV}u + 12u;
  host.id = id; host.triangle = t.p1.w; host.clearance = t.p2.w;
  host.p = (*l).p; host.point = hit; host.wound = wound;
  let sign = surfaces[s].w;
  host.sgn = select(-1.0, 1.0, dot(wound, d) * sign < 0.0);
  host.outside = dot(wound, d) * surfaces[id * ${SV}u + 20u].y < 0.0;
  var ng = normalize(wound); if (dot(ng, d) > 0.0) { ng = -ng; }
  var n = ng;
  if (t.n0.w > 0.5) { let q = t.n0.xyz * b.x + t.n1.xyz * b.y + t.n2.xyz * b.z; if (dot(q, q) > 1e-12) { n = normalize(q); if (dot(n, d) > 0.0) { n = -n; } } }
  host.normal = n; host.ng = ng;
  host.foot = false; host.measured = -1.0; host.grained = false;
}
/// shade.rs \`lod_footprint\`: the ray's footprint in the part's space.
fn hostFootprint(f: Footprint, l: ptr<function, Local>) {
  if (!(any(f.dx != vec3f(0.0)) || any(f.dy != vec3f(0.0)))) { return; }
  let s = host.id * ${SV}u + 12u;
  let i0 = surfaces[s + 4u].xyz; let i1 = surfaces[s + 5u].xyz; let i2 = surfaces[s + 6u].xyz;
  host.foot = true;
  host.dx = vec3f(dot(i0, f.dx), dot(i1, f.dx), dot(i2, f.dx)); host.dy = vec3f(dot(i0, f.dy), dot(i1, f.dy), dot(i2, f.dy));
  for (var k = 0u; k < 2u; k++) {
    host.duv[2u * k] = vec2f(dot((*l).gu[k], host.dx), dot((*l).gv[k], host.dx));
    host.duv[2u * k + 1u] = vec2f(dot((*l).gu[k], host.dy), dot((*l).gv[k], host.dy));
  }
}
`;

