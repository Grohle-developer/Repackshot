// G8: the procedural wood and cloth in the GPU tracer's shader (wgsl.ts includes it): rt-core's pattern.rs
// (`sample_at`, `bump`), pattern/noise.rs, pattern/wood.rs, pattern/knots.rs (`flow`) and pattern/cloth.rs, from our own
// port of them in TypeScript (core/patterns.ts), operation by operation. A pattern is read from its 25 numbers (the
// PATN layout: two colours, the scale, sixteen parameters, the variant, the seed), wherever they are in the surfaces'
// buffer (a material's own, or the constants of a program's Wood or Fabric instruction), and laid where a placement
// says (patterns.ts): the frame of the part and its knots.

import { PATTERN_VEC4, KNOT_VEC4 } from './patterns';

/** `SV`: vec4s of a surface record; `PERM`: where the noise's permutation starts in the tables. */
export const wgslPatterns = (SV: number, PERM: number): string => /* wgsl */ `
// ---------------------------------------------------------------- wood and cloth (G8; pattern/*.rs)
/// What a pattern makes of a material at a point (pattern.rs \`Sampled\`): its tint, its grain and its relief's slope, in the part's space.
struct Patterned { color: vec3f, rough: f32, roughAdd: f32, anisotropy: f32, grain: vec3f, grained: bool, slope: vec3f, sloped: bool, height: f32, sheen: f32 }
/// The pattern being read: where its numbers are (a vec4 and a number from it), and its placement.
var<private> patAt: u32;
var<private> patOff: u32;
var<private> placeAt: u32;
fn pn(j: u32) -> f32 { let i = patOff + j; return surfaces[patAt + (i >> 2u)][i & 3u]; }
/// A parameter of the recipe: never below 0 (Pattern::recipe).
fn pv(j: u32) -> f32 { return max(pn(7u + j), 0.0); }

// pattern/noise.rs: gradient noise over a permutation of 256, and a hash of a cell.
fn perm(i: u32) -> u32 { return u32(tables[${PERM}u + i]); }
fn noise3(p: vec3f) -> f32 {
  if (!finite(p)) { return 0.0; }
  let fl = floor(p); let c = lattice(fl) & vec3u(255u);
  let q = p - fl; let r = q - 1.0;
  let w = q * q * q * (q * (q * 6.0 - 15.0) + 10.0);
  let a = perm(c.x) + c.y; let aa = perm(a) + c.z; let ab = perm(a + 1u) + c.z;
  let b = perm(c.x + 1u) + c.y; let ba = perm(b) + c.z; let bb = perm(b + 1u) + c.z;
  let x0 = gradn(perm(aa), q); let x1 = gradn(perm(ba), vec3f(r.x, q.y, q.z));
  let x2 = gradn(perm(ab), vec3f(q.x, r.y, q.z)); let x3 = gradn(perm(bb), vec3f(r.x, r.y, q.z));
  let x4 = gradn(perm(aa + 1u), vec3f(q.x, q.y, r.z)); let x5 = gradn(perm(ba + 1u), vec3f(r.x, q.y, r.z));
  let x6 = gradn(perm(ab + 1u), vec3f(q.x, r.y, r.z)); let x7 = gradn(perm(bb + 1u), r);
  let y0 = x0 + w.x * (x1 - x0); let y1 = x2 + w.x * (x3 - x2); let y2 = x4 + w.x * (x5 - x4); let y3 = x6 + w.x * (x7 - x6);
  let z0 = y0 + w.y * (y1 - y0); let z1 = y2 + w.y * (y3 - y2);
  return z0 + w.z * (z1 - z0);
}
fn fbmOf(p: vec3f, octaves: u32) -> f32 {
  var sum = 0.0; var amplitude = 1.0; var total = 0.0; var q = p;
  for (var o = 0u; o < max(1u, octaves); o++) {
    sum += amplitude * noise3(q + vec3f(19.191, 7.453, 31.337) * f32(o));
    total += amplitude; amplitude *= 0.5; q *= 2.0;
  }
  return sum / total;
}
fn hash01(a: i32, b: i32, c: u32) -> f32 {
  var x = bitcast<u32>(a) * 0x9e3779b1u + bitcast<u32>(b) * 0x85ebca77u + c * 0xc2b2ae3du;
  x ^= x >> 16u; x *= 0x7feb352du; x ^= x >> 15u; x *= 0x846ca68bu; x ^= x >> 16u;
  return f32(x >> 8u) * (1.0 / 16777216.0);
}
/// smoothstep of pattern/wood.rs (no guard for equal edges).
fn ease(e0: f32, e1: f32, x: f32) -> f32 { let t = clamp((x - e0) / (e1 - e0), 0.0, 1.0); return t * t * (3.0 - 2.0 * t); }

// pattern/knots.rs: what the knots placed on the part do to a point of the wood frame.
struct Flow { inside: bool, knot: u32, a: f32, b: f32, rho: f32, radius: f32, point: vec3f, bulge: f32 }
fn knotAt(i: u32) -> u32 { return placeAt + ${PATTERN_VEC4}u + ${KNOT_VEC4}u * i; }
fn knotFlow(q: vec3f) -> Flow {
  var out = Flow(false, 0u, 0.0, 0.0, 0.0, 0.0, q, 0.0);
  let count = u32(surfaces[placeAt].z);
  for (var i = 0u; i < count; i++) {
    let k = knotAt(i);
    let k0 = surfaces[k]; let k1 = surfaces[k + 1u];
    let rel = q - k0.xyz;
    let s = dot(rel, k1.xyz);
    if (s <= 0.0) { continue; }
    let across = surfaces[k + 3u].xyz;
    let a = dot(rel, across); let b = dot(rel, surfaces[k + 2u].xyz);
    let rho2 = a * a + b * b;
    let r = k1.w * (0.5 + 0.5 * s / k0.w);
    if (rho2 < r * r) { return Flow(true, i, a, b, sqrt(rho2), r, q, 0.0); }
    let reach = 3.0 * r;
    if (rho2 >= reach * reach) { continue; }
    let fade = 1.0 - ease(1.5 * r, reach, sqrt(rho2));
    let k2 = r * r / rho2;
    out.point += across * (-a * k2 * fade);
    out.bulge += 0.35 * r * k2 * fade;
  }
  return out;
}

// pattern/wood.rs.
struct WoodP { light: vec3f, dark: vec3f, ringMm: f32, ringVariation: f32, ringNoise: f32, axialNoise: f32, colorNoise: f32, poreMm: f32, poreDepth: f32, poreBand: f32, fibre: f32, figure: u32 }
var<private> wood: WoodP;
/// The recipe of the wood being read; its two colours pulled apart by its contrast (\`Wood::colors\`).
fn loadWood() {
  let light = vec3f(pn(0u), pn(1u), pn(2u)); let dark = vec3f(pn(3u), pn(4u), pn(5u));
  let variant = u32(max(pn(23u), 0.0));
  wood = WoodP(light, dark, pn(6u), pv(0u), pv(1u), pv(2u), pv(3u), pv(5u), pv(6u), min(pv(7u), 1.0), pv(8u), select(0u, variant, variant >= 1u && variant <= 3u));
  let c = pv(4u);
  let mean = light * 0.6 + dark * 0.4;
  let la = lum(light); let lb = lum(dark); let lm = lum(mean);
  let den = abs(la - lb) - c * (la + lb - 2.0 * lm) * select(-1.0, 1.0, la >= lb);
  if (c <= 0.0 || abs(la - lb) <= 0.0 || den <= 0.0) { return; }
  let k = min(2.0 * lm * c / den, 1.5);
  wood.light = clamp(mean * (1.0 - k) + light * k, vec3f(0.0), vec3f(1.0));
  wood.dark = clamp(mean * (1.0 - k) + dark * k, vec3f(0.0), vec3f(1.0));
}
fn ringProfile(fr: f32) -> f32 { return clamp((fr - 0.225) / 0.7, 0.0, 1.0) * (1.0 - ease(0.95, 1.0, fr)); }
fn ringPhase(q: vec3f, bulge: f32) -> f32 {
  let s = max(wood.ringMm, 1e-3);
  let slow = q / vec3f(25.0, 25.0, 100.0);
  let push = 1.5 * s * wood.ringNoise;
  let x = q.x + push * fbmOf(slow, 2u);
  let y = q.y + push * fbmOf(slow + vec3f(41.3, 17.9, 5.1), 2u);
  var rho = sqrt(x * x + y * y);
  rho += wood.axialNoise * s * fbmOf(q / vec3f(50.0, 50.0, 150.0) + vec3f(3.7, 91.1, 12.5), 2u);
  rho -= bulge;
  let phase = rho / s;
  return phase + 0.6 * wood.ringVariation * noise3(vec3f(phase * 0.37, 7.31, 2.9));
}
/// How dark the wood is at a point, and where in its ring it is (below 0: the figure has no rings).
fn woodFigure(q: vec3f, bulge: f32) -> vec2f {
  if (wood.figure == 1u) {
    let s = max(wood.ringMm, 1e-3);
    let k = hash01(i32(floor(q.x / s)), i32(floor(q.y / (8.0 * s))), 41u);
    let qs = q.x / s; let edge = qs - floor(qs);
    let seam = 1.0 - ease(0.0, 0.04, min(edge, 1.0 - edge));
    return vec2f(min(0.24 + 0.3 * k + 0.35 * seam, 1.0), -1.0);
  }
  if (wood.figure == 2u) {
    let n = noise3(q * (1.0 / 0.15) + 17.0); let m = noise3(q * (1.0 / 0.6) + 3.0);
    return vec2f(clamp(0.4 + 1.1 * n + 0.6 * m, 0.0, 1.0), -1.0);
  }
  let phase = ringPhase(q, bulge);
  let fr = phase - floor(phase);
  var dark = ringProfile(fr);
  if (wood.figure == 3u) {
    let streak = noise3(q / vec3f(2.0, 2.0, 40.0) + 5.5);
    dark = clamp(0.1 + 0.4 * dark + 0.9 * ease(0.05, 0.35, streak), 0.0, 1.0);
  }
  return vec2f(dark, fr);
}
/// Bamboo: what its fibre bundles and its nodes do to the colour, and the nodes' height (mm).
fn bamboo(q: vec3f) -> vec2f {
  let s = max(wood.ringMm, 1e-3);
  let strip = i32(floor(q.x / s));
  let ci = i32(floor(q.x / 0.816)); let cj = i32(floor(q.y / 0.816)); let kk = i32(floor(q.z / 4.0));
  var e = FAR;
  for (var i = ci - 1; i <= ci + 1; i++) {
    for (var j = cj - 1; j <= cj + 1; j++) {
      let id = bitcast<i32>(bitcast<u32>(i) * 7919u + bitcast<u32>(j) * 104729u);
      let centre = vec3f((f32(i) + hash01(id, kk, 60u)) * 0.816, (f32(j) + hash01(id, kk, 61u)) * 0.816, f32(kk) * 4.0 + 1.5 + (4.0 - 2.0 * 1.5) * hash01(id, kk, 62u));
      let d = (q - centre) / vec3f(0.2, 0.2, 1.5);
      e = min(e, dot(d, d));
    }
  }
  let fleck = 1.0 - ease(0.5, 1.0, e);
  let shift = 150.0 * hash01(strip, 0, 51u);
  let n = i32(floor((q.z - shift) / 150.0));
  let c0 = shift + f32(n) * 150.0 + 30.0 * (2.0 * hash01(strip, n, 52u) - 1.0);
  let c1 = shift + f32(n + 1) * 150.0 + 30.0 * (2.0 * hash01(strip, n + 1, 52u) - 1.0);
  let gap = min(abs(q.z - c0), abs(q.z - c1));
  let node = 1.0 - ease(0.8, 1.2, gap);
  return vec2f((1.0 - 0.1 * fleck) * (1.0 - 0.15 * node), 0.02 * (1.0 - ease(0.0, 1.5, gap)));
}
/// How open the pores are at a point (ring below 0: no ring to band them by).
fn pores(q: vec3f, ring: f32) -> f32 {
  if (wood.poreMm <= 0.0 || wood.poreDepth <= 0.0) { return 0.0; }
  let n = noise3(q / vec3f(wood.poreMm, wood.poreMm, wood.poreMm * 10.0) + vec3f(13.1, 5.7, 77.7));
  var band = 1.0; var banded = 0.0;
  if (ring >= 0.0) { band = ease(0.0, 0.04, ring) * (1.0 - ease(0.12, 0.24, ring)); banded = wood.poreBand; }
  let lo = 0.25 - 0.2 * banded;
  return ease(lo, lo + 0.2, n) * (1.0 - banded * (1.0 - band));
}
fn slowNoise(q: vec3f) -> f32 { return fbmOf(q / vec3f(60.0, 60.0, 180.0) + 57.0, 3u); }
struct WoodAt { color: vec3f, dark: f32, height: f32, roughAdd: f32, ring: f32 }
/// \`Wood::height\`: the relief alone at a point of the wood frame, with the ring the pores of the point it is around are banded by.
fn woodHeight(q0: vec3f, ring: f32) -> f32 {
  let fl = knotFlow(q0);
  if (fl.inside) { let t = fl.rho / fl.radius; return -0.05 * (1.0 - t * t); }
  var h = -(0.15 * wood.poreDepth * wood.poreMm) * pores(fl.point, ring);
  if (wood.figure == 1u) { h += bamboo(fl.point).y; }
  return h;
}
/// \`Wood::sample\`.
fn woodSample(q0: vec3f) -> WoodAt {
  let fl = knotFlow(q0);
  if (fl.inside) {
    // The end grain of a knot: fine rings about its axis, darker, a bark pocket at its rim, a crack across the wide ones.
    let fine = max(wood.ringMm / 3.0, 1e-3);
    let phase = fl.rho / fine + 0.3 * noise3(q0 * (1.0 / 3.0) + 29.0);
    let dark = ringProfile(phase - floor(phase));
    var color = wood.light * (1.0 - dark) + wood.dark * dark;
    color *= (1.0 - 0.35 * surfaces[placeAt].w) * (1.0 + 0.5 * wood.colorNoise * slowNoise(q0));
    color *= 1.0 - 0.5 * (1.0 - ease(0.4, 0.5, fl.radius - fl.rho));
    let k = knotAt(fl.knot);
    if (surfaces[k + 3u].w > 0.5) {
      let crack = surfaces[k + 2u].w; let sn = sin(crack); let cs = cos(crack);
      if (fl.a * cs + fl.b * sn > 0.0) { color *= 1.0 - 0.2 * (1.0 - ease(0.1, 0.15, abs(fl.b * cs - fl.a * sn))); }
    }
    let t = fl.rho / fl.radius;
    return WoodAt(clamp(color, vec3f(0.0), vec3f(1.0)), dark, -0.05 * (1.0 - t * t), 0.1, -1.0);
  }
  let q = fl.point;
  let figure = woodFigure(q, fl.bulge);
  let dark = figure.x;
  var color = wood.light * (1.0 - dark) + wood.dark * dark;
  let fibre = noise3(q / vec3f(0.3, 0.3, 30.0));
  color *= max(1.0 + 0.12 * wood.fibre * fibre + 0.5 * wood.colorNoise * slowNoise(q), 0.0);
  let pore = pores(q, figure.y);
  if (pore > 0.0) { color *= 1.0 - 0.6 * min(wood.poreDepth, 1.0) * pore; }
  var height = -(0.15 * wood.poreDepth * wood.poreMm) * pore;
  if (wood.figure == 1u) { let b = bamboo(q); color *= b.x; height += b.y; }
  let banded = wood.poreMm > 0.0 && wood.poreDepth > 0.0 && wood.poreBand > 0.0;
  return WoodAt(clamp(color, vec3f(0.0), vec3f(1.0)), dark, height, 0.0, select(-1.0, figure.y, banded));
}

// pattern/cloth.rs.
struct ClothP { warp: vec3f, weft: vec3f, pitchMm: f32, relief: f32, twist: f32, weave: u32 }
var<private> cloth: ClothP;
fn loadCloth() {
  let variant = u32(max(pn(23u), 0.0));
  cloth = ClothP(vec3f(pn(0u), pn(1u), pn(2u)), vec3f(pn(3u), pn(4u), pn(5u)), pn(6u), min(pv(0u), 1.0), clamp(pv(1u), 0.0, 1.0), select(0u, variant, variant <= 6u));
}
fn remE(a: i32, m: i32) -> i32 { return ((a % m) + m) % m; }
/// Whether the warp thread i is over the weft thread j.
fn warpUp(i: i32, j: i32) -> f32 {
  var up = remE(i + j, 2) == 0;
  switch (cloth.weave) {
    case 1u: { up = remE(i + j, 4) < 2; }
    case 6u: { up = remE(i + j, 4) < 3; }
    case 2u: { up = remE(j - 2 * i, 5) != 0; }
    case 3u: { up = remE((i >> 1u) + (j >> 1u), 2) == 0; }
    default: {}
  }
  return select(0.0, 1.0, up);
}
fn twistOf(s: f32, c: f32, depth: f32) -> f32 {
  let t = s * 2.0 + c * 2.8;
  return 1.0 - depth * (1.0 - ease(0.0, 1.0, abs(2.0 * (t - floor(t)) - 1.0)));
}
fn roundThread(c: f32) -> f32 { let t = 2.0 * c / 0.86; if (abs(t) >= 1.0) { return 0.0; } return sqrt(1.0 - t * t); }
const MEAN_SHADE = array<f32, 7>(0.892, 0.902, 0.907, 0.9, 0.881, 0.861, 0.907);
struct ClothAt { color: vec3f, rough: f32, height: f32, alongV: bool }
/// \`Cloth::sample\` at (u, v) of a plane, mm.
fn clothSample(u: f32, v: f32) -> ClothAt {
  let p = max(cloth.pitchMm, 1e-3);
  let x = u / p; let y = v / p;
  var z = 0.0; var warp = 0.0;
  var i = i32(floor(x)); var j = i32(floor(y));
  if (cloth.weave == 5u) {
    // Felt: no threads.
    z = 0.5 + 0.5 * fbmOf(vec3f(x, y, 0.5), 4u);
    warp = ease(-0.3, 0.3, fbmOf(vec3f(x * 0.37, y * 0.37, 9.5), 2u));
  } else if (cloth.weave == 4u) {
    // Knit: the two legs of each stitch, leaning; the highest one over the point.
    let i0 = i; let j0 = j;
    let fx = x - floor(x); let fy = y - floor(y);
    for (var dj = -1; dj <= 1; dj++) {
      for (var di = -1; di <= 1; di++) {
        for (var leg = 0; leg < 2; leg++) {
          let side = f32(2 * leg - 1);
          let dx = fx - f32(di) - (0.5 + side * 0.19); let dy = fy - f32(dj) - 0.5;
          let along = (dx * side * 0.258819 + dy * 0.965926) / 0.62;
          let across = (dx * 0.965926 - dy * side * 0.258819) / 0.24;
          let e = along * along + across * across;
          if (e < 1.0) { let h = sqrt(1.0 - e); if (h > z) { z = h; i = i0 + di; j = j0 + dj; } }
        }
      }
    }
    warp = hash01(i, j, 11u);
  } else {
    let cx = x - floor(x) - 0.5; let cy = y - floor(y) - 0.5;
    let ym = y - 0.5; let ky = i32(floor(ym));
    let liftWarp = warpUp(i, ky) + (warpUp(i, ky + 1) - warpUp(i, ky)) * ease(0.0, 1.0, ym - floor(ym));
    let xm = x - 0.5; let kx = i32(floor(xm));
    let s0 = 1.0 - warpUp(kx, j); let s1 = 1.0 - warpUp(kx + 1, j);
    let liftWeft = s0 + (s1 - s0) * ease(0.0, 1.0, xm - floor(xm));
    let depth = 0.12 * cloth.twist;
    let zw = (0.35 + 0.65 * liftWarp) * roundThread(cx) * twistOf(y, cx, depth);
    let zf = (0.35 + 0.65 * liftWeft) * roundThread(cy) * twistOf(x, cy, depth);
    if (zw >= zf) { z = zw; warp = 1.0; } else { z = zf; }
  }
  let over = warp > 0.5;
  let thread = select(j, i, over); let salt = select(2, 1, over);
  let base = cloth.warp * warp + cloth.weft * (1.0 - warp);
  let shade = (0.7 + 0.3 * clamp(z, 0.0, 1.0) * (1.0 / 0.95)) / MEAN_SHADE[cloth.weave];
  let color = base * (shade * (0.94 + 0.12 * hash01(thread, salt, cloth.weave)));
  return ClothAt(clamp(color, vec3f(0.0), vec3f(1.0)), 0.9 + 0.2 * hash01(thread, salt + 7, 3u), z * cloth.relief * 0.5 * p, over || cloth.weave == 4u);
}


// pattern/woven.rs (M5a): the fabric thread by thread; \`wUp\` is Weave::warp_up, \`wovenSample\` is Woven::sample.
struct WovenP { warp: vec3f, weft: vec3f, pitchU: f32, pitchV: f32, relief: f32, twist: f32, width: f32, fibre: f32, aniso: f32, sheen: f32, wear: f32, weave: u32, tilt: vec2f }
var<private> woven: WovenP;
fn loadWoven() {
  let variant = u32(max(pn(23u), 0.0));
  let pu = pn(6u);
  let widthIn = pv(3u);
  let twist = clamp(pv(1u), 0.0, 1.0);
  let angle = twist * 30.0 * (PI / 180.0);
  woven = WovenP(vec3f(pn(0u), pn(1u), pn(2u)), vec3f(pn(3u), pn(4u), pn(5u)), pu, select(pu, pv(2u), pv(2u) > 0.0), min(pv(0u), 1.0), twist,
    select(0.86, clamp(widthIn, 0.4, 0.98), widthIn > 0.0), min(pv(4u), 1.0), clamp(1.0 - min(pv(5u), 1.0), 0.0, 1.0), min(pv(6u), 1.0), min(pv(7u), 1.0),
    select(0u, variant, variant <= 7u), vec2f(sin(angle), cos(angle)));
}
/** Whether the warp thread i is over the weft thread j. */
fn wUp(i: i32, j: i32) -> f32 {
  var up = remE(i + j, 2) == 0;
  switch (woven.weave) {
    case 1u: { up = remE(i + j, 3) < 2; }
    case 2u: { up = remE(i + j, 4) < 3; }
    case 3u: { up = remE(j - 2 * i, 5) != 0; }
    case 4u: { up = remE((i >> 1u) + (j >> 1u), 2) == 0; }
    case 5u: { let m = remE(i, 12); up = remE(select(11 - m, m, m < 6) + j, 4) < 2; }
    case 7u: { up = remE(j + 2 * i, 5) < 3; }
    default: {}
  }
  return select(0.0, 1.0, up);
}
fn roundW(c: f32, w: f32) -> f32 { let t = 2.0 * c / w; if (abs(t) >= 1.0) { return 0.0; } return sqrt(1.0 - t * t); }
const WOVEN_SHADE = array<f32, 8>(0.904, 0.898, 0.907, 0.907, 0.91, 0.908, 0.881, 0.898);
struct WovenAt { color: vec3f, rough: f32, height: f32, alongV: bool, sheen: f32 }
fn wovenSample(u: f32, v: f32) -> WovenAt {
  let pu = max(woven.pitchU, 1e-3); let pvv = max(woven.pitchV, 1e-3);
  let x = u / pu; let y = v / pvv;
  let width = clamp(woven.width, 0.4, 0.98);
  var i = i32(floor(x)); var j = i32(floor(y));
  var z = 0.0; var warp = 0.0;
  if (woven.weave == 6u) {
    // Jersey: the two legs of each stitch, leaning; the highest one over the point.
    let i0 = i; let j0 = j;
    let fx = x - floor(x); let fy = y - floor(y);
    for (var dj = -1; dj <= 1; dj++) {
      for (var di = -1; di <= 1; di++) {
        for (var leg = 0; leg < 2; leg++) {
          let side = f32(2 * leg - 1);
          let dx = fx - f32(di) - (0.5 + side * 0.19); let dy = fy - f32(dj) - 0.5;
          let along = (dx * side * 0.258819 + dy * 0.965926) / 0.62;
          let across = (dx * 0.965926 - dy * side * 0.258819) / 0.24;
          let e = along * along + across * across;
          if (e < 1.0) { let h = sqrt(1.0 - e); if (h > z) { z = h; i = i0 + di; j = j0 + dj; } }
        }
      }
    }
    warp = hash01(i, j, 11u);
  } else {
    let cx = x - floor(x) - 0.5; let cy = y - floor(y) - 0.5;
    let ym = y - 0.5; let ky = i32(floor(ym));
    let liftWarp = wUp(i, ky) + (wUp(i, ky + 1) - wUp(i, ky)) * ease(0.0, 1.0, ym - floor(ym));
    let xm = x - 0.5; let kx = i32(floor(xm));
    let s0 = 1.0 - wUp(kx, j); let s1 = 1.0 - wUp(kx + 1, j);
    let liftWeft = s0 + (s1 - s0) * ease(0.0, 1.0, xm - floor(xm));
    let depth = 0.12 * woven.twist;
    let zw = (0.35 + 0.65 * liftWarp) * roundW(cx, width) * twistOf(y, cx, depth);
    let zf = (0.35 + 0.65 * liftWeft) * roundW(cy, width) * twistOf(x, cy, depth);
    if (zw >= zf) { z = zw; warp = 1.0; } else { z = zf; }
  }
  let over = warp > 0.5;
  let thread = select(j, i, over); let salt = select(2, 1, over);
  let base = woven.warp * warp + woven.weft * (1.0 - warp);
  let shade = (0.7 + 0.3 * clamp(z, 0.0, 1.0) * (1.0 / 0.95)) / WOVEN_SHADE[woven.weave];
  var color = base * (shade * (0.94 + 0.12 * hash01(thread, salt, 40u + woven.weave)));
  var rough = woven.fibre * (0.9 + 0.2 * hash01(thread, salt + 7, 43u));
  var relief = 1.0; var sheen = woven.sheen;
  if (woven.wear > 0.0) {
    let k = ease(0.0, 0.15, woven.wear - hash01(i, j, 17u));
    if (k > 0.0) { color = color + (vec3f(1.0) - color) * (0.25 * k); rough += 0.3 * k; relief = 1.0 - 0.4 * k; sheen = min(sheen + 0.5 * k, 1.0); }
  }
  return WovenAt(clamp(color, vec3f(0.0), vec3f(1.0)), clamp(rough, 0.0, 1.0), z * woven.relief * relief * 0.5 * min(pu, pvv), over || woven.weave == 6u, sheen);
}
/** Woven::across: the direction the roughness is wide along, across the thread on top turned by the fibres' pitch. */
fn wovenAcross(alongV: bool, a: vec3f, b: vec3f) -> vec3f {
  return select(b * woven.tilt.y + a * woven.tilt.x, a * woven.tilt.y + b * woven.tilt.x, alongV);
}

/// pattern.rs \`sample_at\`: the pattern of \`kind\` (1 wood, 2 cloth, 3 woven) whose numbers start at \`off\` of the vec4 \`at\`, laid by
/// the placement \`placed\`, at p of the part's space; ns: the shading normal there, even: the one its projections go by.
fn patterned(kind: u32, at: u32, off: u32, placed: u32, p: vec3f, ns: vec3f, even: vec3f) -> Patterned {
  patAt = at; patOff = off; placeAt = placed;
  var out = Patterned(vec3f(0.0), 1.0, 0.0, 0.0, vec3f(0.0), false, vec3f(0.0), false, 0.0, 0.0);
  let origin = surfaces[placed + 1u];
  let a0 = surfaces[placed + 2u].xyz; let a1 = surfaces[placed + 3u].xyz; let a2 = surfaces[placed + 4u].xyz;
  if (kind == 1u) {
    loadWood();
    let d = p - origin.xyz;
    let s = woodSample(vec3f(dot(d, a0), dot(d, a1), dot(d, a2)) * origin.w);
    out.color = s.color; out.height = s.height; out.roughAdd = s.roughAdd;
    // The pores are rougher, the summer wood a touch smoother.
    out.rough = (1.0 + 0.08 * (0.4 - s.dark)) * (1.0 - s.height * 4.0);
    out.anisotropy = min(pv(9u), 1.0);
    if (out.anisotropy > 0.0) { out.grain = a2; out.grained = true; }
    if (!((wood.poreMm > 0.0 && wood.poreDepth > 0.0) || wood.figure == 1u || surfaces[placed].z > 0.0)) { return out; }
    let f = basis(ns);
    let pace = 0.02 / origin.w;
    var g = vec3f(0.0);
    for (var k = 0u; k < 2u; k++) {
      let e = p + f[k] * pace - origin.xyz;
      g += f[k] * ((woodHeight(vec3f(dot(e, a0), dot(e, a1), dot(e, a2)) * origin.w, s.ring) - s.height) * 50.0);
    }
    out.slope = g; out.sloped = true;
    return out;
  }
  if (kind == 3u) {
    // M5a: pattern.rs \`sample_woven\`: the cloth's box projection, each plane's thread-by-thread sample.
    loadWoven();
    var w = abs(even); w *= w; w *= w; w *= w;
    let all = w.x + w.y + w.z;
    if (all > 0.0) { w /= all; } else { w = vec3f(0.0, 0.0, 1.0); }
    let d = (p - origin.xyz) * origin.w;
    let pace = 0.05 * min(woven.pitchU, woven.pitchV);
    var color = vec3f(0.0); var rough = 0.0; var sheen = 0.0; var grad = vec3f(0.0); var total = 0.0; var height = 0.0; var heaviest = 0.0;
    for (var k = 0u; k < 3u; k++) {
      if (w[k] < 0.02) { continue; }
      let a = select(0u, 1u, k == 0u); let b = select(2u, 1u, k == 2u);
      var here: WovenAt; var du = 0.0; var dv = 0.0;
      for (var e = 0u; e < select(1u, 3u, woven.relief > 0.0); e++) {
        let s = wovenSample(d[a] + select(0.0, pace, e == 1u), d[b] + select(0.0, pace, e == 2u));
        if (e == 0u) { here = s; } else if (e == 1u) { du = (s.height - here.height) / pace; } else { dv = (s.height - here.height) / pace; }
      }
      if (w[k] > heaviest) { heaviest = w[k]; out.grain = wovenAcross(here.alongV, axisOf(a), axisOf(b)); }
      color += here.color * w[k]; rough += here.rough * w[k]; sheen += here.sheen * w[k]; height += here.height * w[k]; total += w[k];
      grad += (axisOf(a) * du + axisOf(b) * dv) * w[k];
    }
    let k = select(1.0, 1.0 / total, total > 0.0);
    out.color = color * k; out.rough = 0.0; out.roughAdd = rough * k; out.height = height * k; out.sheen = sheen * k;
    out.anisotropy = woven.aniso; out.grained = heaviest > 0.0 && woven.aniso > 0.0;
    if (woven.relief > 0.0) { out.slope = grad * k; out.sloped = true; }
    return out;
  }
  loadCloth();
  // Three projections along the part's axes, each by how much the surface faces it.
  var w = abs(even); w *= w; w *= w; w *= w;
  let all = w.x + w.y + w.z;
  if (all > 0.0) { w /= all; } else { w = vec3f(0.0, 0.0, 1.0); }
  let d = (p - origin.xyz) * origin.w;
  let pace = 0.05 * cloth.pitchMm;
  var color = vec3f(0.0); var rough = 0.0; var grad = vec3f(0.0); var total = 0.0; var height = 0.0; var heaviest = 0.0;
  for (var k = 0u; k < 3u; k++) {
    if (w[k] < 0.02) { continue; }
    let a = select(0u, 1u, k == 0u); let b = select(2u, 1u, k == 2u);
    var here: ClothAt; var du = 0.0; var dv = 0.0;
    // The point, and a step along each axis of the plane for the slope of its relief.
    for (var e = 0u; e < select(1u, 3u, cloth.relief > 0.0); e++) {
      let s = clothSample(d[a] + select(0.0, pace, e == 1u), d[b] + select(0.0, pace, e == 2u));
      if (e == 0u) { here = s; } else if (e == 1u) { du = (s.height - here.height) / pace; } else { dv = (s.height - here.height) / pace; }
    }
    if (w[k] > heaviest) { heaviest = w[k]; out.grain = axisOf(select(b, a, here.alongV)); }
    color += here.color * w[k]; rough += here.rough * w[k]; height += here.height * w[k]; total += w[k];
    grad += (axisOf(a) * du + axisOf(b) * dv) * w[k];
  }
  let k = select(1.0, 1.0 / total, total > 0.0);
  out.color = color * k; out.rough = rough * k; out.height = height * k;
  if (cloth.weave != 5u) { out.anisotropy = 0.5; out.grained = heaviest > 0.0; }
  if (cloth.relief > 0.0) { out.slope = grad * k; out.sloped = true; }
  return out;
}
/// pattern.rs \`bump\`: a shading normal tilted by a relief's slope.
fn bumped(ns: vec3f, g: vec3f) -> vec3f { return safeUnit(ns - (g - ns * dot(ns, g))); }
/// The placement of the pattern of \`kind\` whose numbers are at \`k\` of a program's constants (below 0: a material's own), among the hit's (0: none).
fn placementOf(k: f32, kind: u32) -> u32 {
  var at = u32(surfaces[host.id * ${SV}u + 22u].x);
  if (at == 0u) { return 0u; }
  let count = u32(surfaces[at].x);
  at += 1u;
  for (var i = 0u; i < count; i++) {
    let head = surfaces[at];
    if (head.x == k && u32(head.y) == kind) { return at; }
    at += ${PATTERN_VEC4}u + ${KNOT_VEC4}u * u32(head.z);
  }
  return 0u;
}
`;
