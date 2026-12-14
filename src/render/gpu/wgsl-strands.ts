// S8: the strands (hair, fur, grass, fuzz) in the GPU tracer's shader (wgsl.ts includes it): rt-core's geometry/strands.rs (the segment's
// capsules, tested from the ray's closest approach to their axis, so the same hits) and bsdf/fibre.rs (the lobes R, TT, TRT and the
// residual, the longitudinal term, the logistic azimuth), function by function. A segment is a record in the BVH (scene.ts / strands.ts
// `layStrands`): the box in the corners, the marker -3 in `n0.w`, its number in `n1.x`, its set in `n1.y`; its numbers are in the tables,
// where `sc.strand.z` (units of 16 floats) is the first segment and `sc.strand.x` the first set.

export const wgslStrands = (): string => /* wgsl */ `
// ---------------------------------------------------------------- S8: strands
struct SgSeg { p0: vec3f, p1: vec3f, p2: vec3f, p3: vec3f, r0: f32, r1: f32, pieces: u32, fs0: u32 }
fn sgLoad(k: u32) -> SgSeg {
  let b = (u32(sc.strand.z) + k) * 16u;
  return SgSeg(vec3f(tables[b], tables[b + 1u], tables[b + 2u]), vec3f(tables[b + 4u], tables[b + 5u], tables[b + 6u]), vec3f(tables[b + 8u], tables[b + 9u], tables[b + 10u]), vec3f(tables[b + 12u], tables[b + 13u], tables[b + 14u]), tables[b + 3u], tables[b + 7u], u32(tables[b + 11u]), u32(tables[b + 15u]));
}
fn sgBez(s: SgSeg, u: f32) -> vec3f {
  let a = s.p3 - s.p0 + (s.p1 - s.p2) * 3.0; let b = (s.p0 - s.p1 * 2.0 + s.p2) * 3.0; let c = (s.p1 - s.p0) * 3.0;
  return ((a * u + b) * u + c) * u + s.p0;
}
fn sgBezD(s: SgSeg, u: f32) -> vec3f {
  let a = s.p3 - s.p0 + (s.p1 - s.p2) * 3.0; let b = (s.p0 - s.p1 * 2.0 + s.p2) * 3.0; let c = (s.p1 - s.p0) * 3.0;
  return (a * (3.0 * u) + b * 2.0) * u + c;
}
/// \`Segment::node\`: the end \`k\` of the pieces, the segment's own ends exactly.
fn sgNode(s: SgSeg, k: u32) -> vec3f {
  if (k == 0u) { return s.p0; }
  if (k >= s.pieces) { return s.p3; }
  return sgBez(s, f32(k) / f32(s.pieces));
}
fn sgRadius(s: SgSeg, k: u32) -> f32 { return s.r0 + (s.r1 - s.r0) * ((f32(k) + 0.5) / f32(s.pieces)); }
/// \`sphere\`: where the ray enters the sphere within [tmin, tmax], FAR when it does not.
fn sgSphere(o: vec3f, d: vec3f, c: vec3f, r: f32, tmin: f32, tmax: f32) -> f32 {
  let dd = dot(d, d); let oc = c - o; let tp = dot(oc, d) / dd; let q = oc - d * tp; let q2 = dot(q, q); let r2 = r * r;
  if (q2 > r2) { return FAR; }
  let t = tp - sqrt((r2 - q2) / dd);
  return select(FAR, t, t >= tmin && t <= tmax);
}
/// \`capsule\`: (t, s) where the ray enters the capsule a-b of radius r within [tmin, tmax] and where along a-b that is; t is FAR for no hit. From the ray's closest approach to the axis (the quadratic's discriminant loses a thin fibre far away to f32).
fn sgCapsule(o: vec3f, d: vec3f, a: vec3f, b: vec3f, r: f32, tmin: f32, tmax: f32) -> vec2f {
  let e = b - a; let ee = dot(e, e); let m = cross(d, e); let mm = dot(m, m); let oa = a - o;
  if (mm > 1.0e-12 * dot(d, d) * ee && ee > 0.0) {
    let along = dot(oa, m); let dist2 = along * along / mm; let r2 = r * r;
    if (dist2 > r2) { return vec2f(FAR, 0.0); }
    let tc = dot(cross(oa, e), m) / mm;
    let half = sqrt((r2 - dist2) * ee / mm);
    let t = tc - half;
    let s = dot(o + d * t - a, e) / ee;
    if (s >= 0.0 && s <= 1.0) { return select(vec2f(FAR, 0.0), vec2f(t, s), t >= tmin && t <= tmax); }
    let centre = select(b, a, s < 0.0);
    return vec2f(sgSphere(o, d, centre, r, tmin, tmax), select(1.0, 0.0, s < 0.0));
  }
  let near = sgSphere(o, d, a, r, tmin, tmax); let far = sgSphere(o, d, b, r, tmin, tmax);
  if (far < near) { return vec2f(far, 1.0); }
  return vec2f(near, 0.0);
}
/// The nearest hit of segment record \`k\` within [lo, hi], FAR for none.
fn strandHit(k: u32, o: vec3f, d: vec3f, lo: f32, hi: f32) -> f32 {
  let s = sgLoad(u32(tris[k].n1.x));
  var best = hi; var found = FAR;
  var a = s.p0;
  for (var p = 0u; p < s.pieces; p++) {
    let b = sgNode(s, p + 1u);
    let c = sgCapsule(o, d, a, b, sgRadius(s, p), lo, best);
    if (c.x < best) { best = c.x; found = c.x; }
    a = b;
  }
  return found;
}
struct SgShade { centre: vec3f, tangent: vec3f, normal: vec3f, radius: f32 }
/// \`StrandSet::shade\`: where the ray met the strand (record \`k\`) at \`t\`: the axis point, the tangent, the normal facing the ray, the radius.
fn strandShade(k: u32, o: vec3f, d: vec3f, t: f32) -> SgShade {
  let s = sgLoad(u32(tris[k].n1.x));
  let limit = t * 1.000001 + 1.0e-6;
  var best = limit; var piece = 0u; var sAt = 0.0;
  var a = s.p0;
  for (var p = 0u; p < s.pieces; p++) {
    let b = sgNode(s, p + 1u);
    let c = sgCapsule(o, d, a, b, sgRadius(s, p), EPS, best);
    if (c.x < best) { best = c.x; piece = p; sAt = c.y; }
    a = b;
  }
  let u = clamp((f32(piece) + sAt) / f32(s.pieces), 0.0, 1.0);
  let pa = sgNode(s, piece); let pb = sgNode(s, piece + 1u);
  let e = pb - pa; let ee = dot(e, e);
  let hit = o + d * t;
  var along = 0.0; if (ee > 0.0) { along = clamp(dot(hit - pa, e) / ee, 0.0, 1.0); }
  let centre = pa + e * along;
  var tg = sgBezD(s, u);
  if (dot(tg, tg) < 1.0e-20) { tg = e; }
  tg = normalize(tg);
  var radial = hit - centre; radial = radial - tg * dot(radial, tg);
  var n: vec3f;
  if (dot(radial, radial) > 1.0e-20) { n = normalize(radial); } else { let toward = -d; n = normalize(toward - tg * dot(toward, tg)); }
  return SgShade(centre, tg, n, s.r0 + (s.r1 - s.r0) * u);
}

// ---------------------------------------------------------------- the fibre (bsdf/fibre.rs)
const SG_MIN_COS = 1.0e-4;
fn sgSet(fs0: u32, i: u32) -> f32 { return tables[(u32(sc.strand.x) + fs0) * 16u + i]; }
fn sgLogI0(x: f32) -> f32 {
  let t = x * (1.0 / 3.75);
  if (x < 3.75) {
    let t2 = t * t;
    let p = 1.0 + t2 * (3.5156229 + t2 * (3.0899424 + t2 * (1.2067492 + t2 * (0.2659732 + t2 * (0.0360768 + t2 * 0.0045813)))));
    return log(p);
  }
  let u = 1.0 / t;
  let q = 0.39894228 + u * (0.01328592 + u * (0.00225319 + u * (-0.00157565 + u * (0.00916281 + u * (-0.02057706 + u * (0.02635537 + u * (-0.01647633 + u * 0.00392377)))))));
  return log(q) + x - 0.5 * log(x);
}
fn sgM(v: f32, si: f32, ci: f32, so: f32, co: f32) -> f32 {
  let a = ci * co / v; let b = si * so / v;
  let l = sgLogI0(a) - b - 1.0 / v + log(0.5 / v) + 0.6931472;
  return exp(l) / (1.0 - exp(-2.0 / v));
}
fn sgLogistic(x: f32, s: f32) -> f32 {
  let e = exp(-abs(x) / s);
  let norm = 1.0 / (1.0 + exp(-PI / s)) - 1.0 / (1.0 + exp(PI / s));
  return e / (s * (1.0 + e) * (1.0 + e) * norm);
}
fn sgWrap(x0: f32) -> f32 {
  var x = x0;
  for (var i = 0u; i < 4u; i++) { if (x > PI) { x -= 2.0 * PI; } if (x < -PI) { x += 2.0 * PI; } }
  return x;
}
struct SgLobes { a0: vec3f, a1: vec3f, a2: vec3f, a3: vec3f, centre: vec4f, sinO: vec4f, cosO: vec4f, pick: vec4f, ok: bool }
/// \`Fibre::lobes\`: the weights and centres of the four lobes for \`wo\`.
fn sgLobes(fs0: u32, wo: vec3f) -> SgLobes {
  var r: SgLobes; r.ok = false;
  let sinO = clamp(wo.x, -1.0, 1.0); let cosO = sqrt(1.0 - sinO * sinO);
  if (cosO < SG_MIN_COS) { return r; }
  let perp = sqrt(wo.y * wo.y + wo.z * wo.z);
  let h = clamp(wo.y / perp, -1.0, 1.0);
  let cosG = sqrt(1.0 - h * h); let gammaO = asin(h);
  let eta = sgSet(fs0, 3u);
  let eta2 = sqrt(max(eta * eta - sinO * sinO, 1.0e-6)) / cosO;
  let sinGt = clamp(h / eta2, -1.0, 1.0); let cosGt = sqrt(1.0 - sinGt * sinGt); let gammaT = asin(sinGt);
  let sinT = sinO / eta; let cosT = sqrt(1.0 - sinT * sinT);
  let sigma = vec3f(sgSet(fs0, 0u), sgSet(fs0, 1u), sgSet(fs0, 2u));
  let t = exp(-sigma * (2.0 * cosGt / cosT));
  let f = dielectricF(cosO * cosG, eta);
  r.a0 = vec3f(f); r.a1 = t * ((1.0 - f) * (1.0 - f)); r.a2 = r.a1 * t * f;
  let ft = t * f;
  r.a3 = r.a2 * ft / max(vec3f(1.0) - ft, vec3f(1.0e-6));
  r.centre = vec4f(sgWrap(-gammaO), sgWrap(2.0 * gammaT - gammaO + PI), sgWrap(4.0 * gammaT - gammaO + 2.0 * PI), 0.0);
  var so = vec4f(sinO); var co = vec4f(cosO);
  for (var p = 0u; p < 3u; p++) {
    let st = sgSet(fs0, 9u + p * 2u); let ct = sgSet(fs0, 10u + p * 2u);
    so[p] = sinO * ct + cosO * st; co[p] = abs(cosO * ct - sinO * st);
  }
  r.sinO = so; r.cosO = co;
  let w0 = (r.a0.x + r.a0.y + r.a0.z) / 3.0; let w1 = (r.a1.x + r.a1.y + r.a1.z) / 3.0; let w2 = (r.a2.x + r.a2.y + r.a2.z) / 3.0; let w3 = (r.a3.x + r.a3.y + r.a3.z) / 3.0;
  let total = w0 + w1 + w2 + w3;
  r.pick = select(vec4f(0.25), vec4f(w0, w1, w2, w3) / total, total > 0.0);
  r.ok = true;
  return r;
}
/// The weights of the four lobes for the incident direction \`wi\` (\`mix\` of the engine with the lobes' own weights).
fn sgMix(fs0: u32, l: SgLobes, wi: vec3f, w0: vec3f, w1: vec3f, w2: vec3f, w3: vec3f) -> vec3f {
  let sinI = clamp(wi.x, -1.0, 1.0); let cosI = sqrt(1.0 - sinI * sinI);
  let phi = atan2(wi.y, wi.z);
  let s = sgSet(fs0, 8u);
  var sum = vec3f(0.0);
  for (var p = 0u; p < 4u; p++) {
    let m = sgM(sgSet(fs0, 4u + p), sinI, cosI, l.sinO[p], l.cosO[p]);
    var n = 0.5 / PI;
    if (p < 3u) { n = sgLogistic(sgWrap(phi - l.centre[p]), s); }
    var w = w0; if (p == 1u) { w = w1; } if (p == 2u) { w = w2; } if (p == 3u) { w = w3; }
    sum += w * (m * n);
  }
  return sum;
}
fn sgCosine(w: vec3f) -> f32 { return sqrt(max(0.0, 1.0 - w.x * w.x)); }
/// \`f(wo, wi)\` without the cosine: multiply by \`sgCosine(wi)\`.
fn fibreEval(fs0: u32, wo: vec3f, wi: vec3f) -> vec3f {
  let ci = sgCosine(wi);
  if (ci < SG_MIN_COS) { return vec3f(0.0); }
  let l = sgLobes(fs0, wo);
  if (!l.ok) { return vec3f(0.0); }
  return sgMix(fs0, l, wi, l.a0, l.a1, l.a2, l.a3) / ci;
}
fn fibrePdf(fs0: u32, wo: vec3f, wi: vec3f) -> f32 {
  if (sgCosine(wi) < SG_MIN_COS) { return 0.0; }
  let l = sgLobes(fs0, wo);
  if (!l.ok) { return 0.0; }
  return sgMix(fs0, l, wi, vec3f(l.pick.x), vec3f(l.pick.y), vec3f(l.pick.z), vec3f(l.pick.w)).x;
}
/// \`Fibre::sample\`: (wi, pdf) and the weight \`f cos / pdf\`; pdf 0 for none.
struct FibreSample { wi: vec3f, weight: vec3f, pdf: f32 }
fn fibreSample(fs0: u32, wo: vec3f, u: vec4f) -> FibreSample {
  var out = FibreSample(vec3f(0.0), vec3f(0.0), 0.0);
  let l = sgLobes(fs0, wo);
  if (!l.ok) { return out; }
  var p = 3u; var acc = 0.0;
  for (var q = 0u; q < 4u; q++) { acc += l.pick[q]; if (u.x < acc) { p = q; break; } }
  if (l.pick[p] <= 0.0) { return out; }
  let v = sgSet(fs0, 4u + p);
  let u0 = clamp(u.y, 1.0e-6, 1.0 - 1.0e-6);
  let tt = clamp(1.0 + v * log(u0 + (1.0 - u0) * exp(-2.0 / v)), -1.0, 1.0);
  let st = sqrt(max(0.0, 1.0 - tt * tt));
  let cosPsi = cos(2.0 * PI * u.z);
  let sinI = clamp(-tt * l.sinO[p] + st * cosPsi * l.cosO[p], -1.0, 1.0);
  let cosI = sqrt(1.0 - sinI * sinI);
  var phi: f32;
  if (p == 3u) { phi = sgWrap(2.0 * PI * u.w - PI); }
  else {
    let s = sgSet(fs0, 8u);
    let lo = 1.0 / (1.0 + exp(PI / s)); let hi = 1.0 / (1.0 + exp(-PI / s));
    let c = clamp(lo + u.w * (hi - lo), 1.0e-7, 1.0 - 1.0e-7);
    phi = sgWrap(l.centre[p] + clamp(-s * log(1.0 / c - 1.0), -PI, PI));
  }
  let wi = vec3f(sinI, cosI * sin(phi), cosI * cos(phi));
  let pdf = fibrePdf(fs0, wo, wi);
  if (!(pdf > 0.0 && pdf < FAR)) { return out; }
  out.wi = wi; out.pdf = pdf;
  out.weight = sgMix(fs0, l, wi, l.a0, l.a1, l.a2, l.a3) / pdf;
  return out;
}
`;
