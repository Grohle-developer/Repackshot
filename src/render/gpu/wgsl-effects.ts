// G12: the section view, the rain, dust and snow, and the ambient effects' particles in the GPU tracer's shader (wgsl.ts includes it):
// rt-core's geometry/section.rs (`trace_sectioned`, `cap_beyond`, `exempt_in`, `met_from_inside`), geometry/particles.rs (the
// particles' ray tests, their normals, their widening for the camera and their coverage), weather.rs (`PartWeather::at`,
// `FloorWeather::at`, `weathered`, the catcher's shares) and bsdf/forward.rs (the particles' forward lobe), function by function.
// What the engine prepares (the particles' evaluation, the weather's meshes, the solids the cut caps) is in the BVH and in the
// records of render/gpu/scene.ts; the cut's plane, the studio's boxes and the weather's samples are in the tail of the surfaces.

export const wgslEffects = (SV: number): string => /* wgsl */ `
// ---------------------------------------------------------------- G12: the kinds of ray
const KIND_CAMERA = 0u;
const KIND_SECONDARY = 1u;
const KIND_SHADOW = 2u;
const KIND_ROUGH = 3u;
const KIND_PARTS = 4u;
const CAP = 0xfffffffeu;
const NO_T = -1e30;
const MIN_PIXELS = 0.35;
/// The record of an instance: its flags (bit 0 exempt from the cut, 1 and 2 how it is capped, 3 the weather's water, 4 a set of particles, 5 a winding that turns), its set's flags (camera 1, reflections 2, shadows 4, clear 8, widened 16, discs 32, forward lobe 64, tinted 128), its weather, its drops' tip.
fn recFlags(rec: u32) -> u32 { return u32(surfaces[rec * ${SV}u + 23u].x); }
fn setFlags(rec: u32) -> u32 { return u32(surfaces[rec * ${SV}u + 23u].y); }
/// \`RayClass::sees\`: whether a ray of this kind sees the set of particles whose record is \`rec\`.
fn sees(rec: f32, kind: u32) -> bool {
  let f = setFlags(u32(rec));
  if (kind == KIND_CAMERA) { return (f & 1u) != 0u; }
  if (kind == KIND_SECONDARY) { return (f & 2u) != 0u; }
  if (kind == KIND_SHADOW) { return (f & 4u) != 0u; }
  if (kind == KIND_ROUGH) { return (f & select(2u, 4u, (f & 8u) != 0u)) != 0u; }
  return false;
}

// ---------------------------------------------------------------- the particles' ray tests (geometry/particles.rs)
/// stable_roots: the roots of a t^2 + 2 b t + c with the reduced discriminant \`disc\`, the smaller first.
fn roots2(a: f32, b: f32, c: f32, disc: f32) -> vec2f {
  let s = sqrt(a * disc);
  let q = -(b + select(s, -s, b < 0.0));
  if (q == 0.0) { return vec2f(0.0); }
  let t0 = c / q; let t1 = q / a;
  return select(vec2f(t1, t0), vec2f(t0, t1), t0 <= t1);
}
/// sphere_roots: (1 when it hits, then the two roots), by the stable form of Haines et al.
fn sphereRoots(o: vec3f, d: vec3f, c: vec3f, r: f32) -> vec3f {
  let f = o - c; let a = dot(d, d); let b = dot(f, d);
  let l = f - d * (b / a);
  let disc = r * r - dot(l, l);
  if (!(disc >= 0.0)) { return vec3f(0.0); }
  let t = roots2(a, b, dot(f, f) - r * r, disc);
  return vec3f(1.0, t.x, t.y);
}
fn keepNear(t: f32, lo: f32, hi: f32, best: f32) -> f32 { return select(best, t, t >= lo && t <= hi && t < best); }
fn dropRoots(o: vec3f, d: vec3f, c: vec3f, r: f32, axis: vec3f, rTip: f32) -> array<f32, 6> {
  var roots = array<f32, 6>(NO_T, NO_T, NO_T, NO_T, NO_T, NO_T);
  let len = length(axis);
  if (!(len > r - rTip) || len <= 0.0) {
    let s = sphereRoots(o, d, c, r);
    if (s.x > 0.5) { roots[0] = s.y; roots[1] = s.z; }
    return roots;
  }
  let u = axis * (1.0 / len);
  let sinB = clamp((r - rTip) / len, 0.0, 1.0);
  let cos2 = max(1.0 - sinB * sinB, 0.0);
  let sBody = r * sinB; let sTip = len + rTip * sinB;
  let s0 = sphereRoots(o, d, c, r);
  if (s0.x > 0.5) {
    if (dot(o + d * s0.y - c, u) < sBody) { roots[0] = s0.y; }
    if (dot(o + d * s0.z - c, u) < sBody) { roots[1] = s0.z; }
  }
  let s1 = sphereRoots(o, d, c + axis, rTip);
  if (s1.x > 0.5) {
    if (dot(o + d * s1.y - c, u) > sTip) { roots[2] = s1.y; }
    if (dot(o + d * s1.z - c, u) > sTip) { roots[3] = s1.z; }
  }
  let dd = dot(d, d);
  if (!(dd > 0.0)) { return roots; }
  let tc = dot(c - o, d) / dd;
  let w = o + d * tc - c;
  let sw = dot(w, u); let ds = dot(d, u);
  let wPerp = w - u * sw; let dPerp = d - u * ds;
  let k = r - sw * sinB;
  let a = cos2 * dot(dPerp, dPerp) - ds * ds * sinB * sinB;
  let b = cos2 * dot(wPerp, dPerp) + ds * sinB * k;
  let cc = cos2 * dot(wPerp, wPerp) - k * k;
  let disc = b * b - a * cc;
  if (!(disc >= 0.0) || (a == 0.0 && b == 0.0)) { return roots; }
  let sq = sqrt(disc);
  let q = -(b + select(sq, -sq, b < 0.0));
  for (var slot = 0u; slot < 2u; slot++) {
    var t = 0.0;
    if (q == 0.0) { if (slot == 1u) { break; } } else { t = select(q / a, cc / q, slot == 0u); }
    t += tc;
    if (abs(t) < 1e29) {
      let s = dot(o + d * t - c, u);
      if (s >= sBody && s <= sTip) { roots[4u + slot] = t; }
    }
  }
  return roots;
}
fn capsuleRoots(o: vec3f, d: vec3f, c: vec3f, half: vec3f, r: f32) -> array<f32, 6> {
  var roots = array<f32, 6>(NO_T, NO_T, NO_T, NO_T, NO_T, NO_T);
  let aEnd = c - half;
  let axisLen = 2.0 * length(half);
  if (!(axisLen > 0.0)) {
    let s = sphereRoots(o, d, c, r);
    if (s.x > 0.5) { roots[0] = s.y; roots[1] = s.z; }
    return roots;
  }
  let u = half * (2.0 / axisLen);
  let oo = o - aEnd;
  let dPerp = d - u * dot(d, u);
  let oPerp = oo - u * dot(oo, u);
  let a = dot(dPerp, dPerp);
  if (a > 0.0) {
    let b = dot(oPerp, dPerp);
    let l = oPerp - dPerp * (b / a);
    let disc = r * r - dot(l, l);
    if (disc < -1.0e-3 * r * r && a > 1.0e-6 * dot(d, d)) { return roots; }
    if (disc >= 0.0) {
      let t = roots2(a, b, dot(oPerp, oPerp) - r * r, disc);
      let s0 = dot(o + d * t.x - aEnd, u); let s1 = dot(o + d * t.y - aEnd, u);
      if (s0 >= 0.0 && s0 <= axisLen) { roots[0] = t.x; }
      if (s1 >= 0.0 && s1 <= axisLen) { roots[1] = t.y; }
    }
  }
  let e0 = sphereRoots(o, d, aEnd, r);
  if (e0.x > 0.5) {
    if (dot(o + d * e0.y - aEnd, u) < 0.0) { roots[2] = e0.y; }
    if (dot(o + d * e0.z - aEnd, u) < 0.0) { roots[3] = e0.z; }
  }
  let e1 = sphereRoots(o, d, c + half, r);
  if (e1.x > 0.5) {
    if (dot(o + d * e1.y - aEnd, u) > axisLen) { roots[4] = e1.y; }
    if (dot(o + d * e1.z - aEnd, u) > axisLen) { roots[5] = e1.z; }
  }
  return roots;
}
/// ParticleSet::camera_radius: a particle thinner than MIN_PIXELS pixels is widened to that many for the camera's rays.
fn cameraRadius(c: vec3f, r: f32) -> f32 { return max(r, 0.5 * MIN_PIXELS * (sc.fx2.x + sc.fx.w * length(c - sc.fx.xyz))); }
/// drop_at: a drop's axis and tip radius, as a ray sees it (widened: scaled about its body's centre).
fn dropAt(axis: vec3f, r: f32, tip: f32, widen: bool, c: vec3f) -> vec4f {
  if (widen) {
    let w = cameraRadius(c, r);
    if (w > r && r > 0.0) { return vec4f(axis * (w / r), w * tip); }
  }
  return vec4f(axis, r * tip);
}
/// ParticleSet::hit: the nearest \`t\` in [lo, hi] where the ray meets particle \`k\` (NO_T: none).
fn particleHit(k: u32, o: vec3f, d: vec3f, camera: bool, lo: f32, hi: f32) -> f32 {
  let t = tris[k]; let c = t.n0.xyz; let axis = t.n1.xyz; let shape = u32(t.n2.w);
  let rec = u32(t.p0.w);
  var r = t.n1.w;
  let widen = camera && (setFlags(rec) & 16u) != 0u;
  if (widen) { r = cameraRadius(c, r); }
  var best = FAR;
  if (shape == 0u) {
    let s = sphereRoots(o, d, c, r);
    if (s.x < 0.5) { return FAR; }
    best = keepNear(s.y, lo, hi, best); best = keepNear(s.z, lo, hi, best);
  } else if (shape == 3u) {
    let da = dropAt(axis, t.n1.w, surfaces[rec * ${SV}u + 23u].w, widen, c);
    let roots = dropRoots(o, d, c, r, da.xyz, da.w);
    for (var i = 0u; i < 6u; i++) { best = keepNear(roots[i], lo, hi, best); }
  } else if (shape == 1u) {
    let denom = dot(d, axis);
    if (denom == 0.0) { return FAR; }
    let s = dot(c - o, axis) / denom;
    let q = o + d * s - c;
    if (dot(q, q) <= r * r) { best = keepNear(s, lo, hi, best); }
  } else {
    let roots = capsuleRoots(o, d, c, axis, r);
    for (var i = 0u; i < 6u; i++) { best = keepNear(roots[i], lo, hi, best); }
  }
  return best;
}
/// ParticleSet::exit: where the ray leaves particle \`k\` that it entered at \`t\` (the farthest boundary; \`t\` for a disc).
fn particleExit(k: u32, o: vec3f, d: vec3f, t: f32, camera: bool) -> f32 {
  let p = tris[k]; let c = p.n0.xyz; let axis = p.n1.xyz; let shape = u32(p.n2.w);
  let rec = u32(p.p0.w);
  var r = p.n1.w;
  let widen = camera && (setFlags(rec) & 16u) != 0u;
  if (widen) { r = cameraRadius(c, r); }
  var far = t;
  if (shape == 0u) { let s = sphereRoots(o, d, c, r); if (s.x > 0.5) { far = max(far, s.z); } }
  else if (shape == 3u) {
    let da = dropAt(axis, p.n1.w, surfaces[rec * ${SV}u + 23u].w, widen, c);
    let roots = dropRoots(o, d, c, r, da.xyz, da.w);
    for (var i = 0u; i < 6u; i++) { if (roots[i] > far) { far = roots[i]; } }
  } else if (shape == 2u) {
    let roots = capsuleRoots(o, d, c, axis, r);
    for (var i = 0u; i < 6u; i++) { if (roots[i] > far) { far = roots[i]; } }
  }
  return far;
}
fn dropNormal(p: vec3f, c: vec3f, r: f32, axis: vec3f, rTip: f32) -> vec3f {
  let len = length(axis);
  if (!(len > r - rTip) || len <= 0.0) { return p - c; }
  let u = axis * (1.0 / len);
  let sinB = clamp((r - rTip) / len, 0.0, 1.0);
  let cosB = sqrt(max(1.0 - sinB * sinB, 0.0));
  let q = p - c; let s = dot(q, u);
  if (s < r * sinB) { return q; }
  if (s > len + rTip * sinB) { return p - (c + axis); }
  return normalize(q - u * s) * cosB + u * sinB;
}
fn dropDistance(p: vec3f, c: vec3f, r: f32, axis: vec3f, rTip: f32) -> f32 {
  let len = length(axis);
  if (!(len > r - rTip) || len <= 0.0) { return length(p - c) - r; }
  let u = axis * (1.0 / len);
  let sinB = clamp((r - rTip) / len, 0.0, 1.0);
  let cosB = sqrt(max(1.0 - sinB * sinB, 0.0));
  let q = p - c; let s = dot(q, u);
  let rho = length(q - u * s);
  let along = s * cosB - rho * sinB;
  if (along < 0.0) { return length(p - c) - r; }
  if (along > len * cosB) { return length(p - (c + axis)) - rTip; }
  return s * sinB + rho * cosB - r;
}
/// ParticleSet::normal: the outward unit normal of particle \`k\` at a point of its surface.
fn particleNormal(k: u32, p: vec3f) -> vec3f {
  let t = tris[k]; let c = t.n0.xyz; let axis = t.n1.xyz; let shape = u32(t.n2.w); let r = t.n1.w;
  let rec = u32(t.p0.w); let tip = surfaces[rec * ${SV}u + 23u].w;
  var n = vec3f(0.0, 0.0, 1.0);
  if (shape == 0u) { n = p - c; }
  else if (shape == 3u) {
    let w = cameraRadius(c, r);
    let real = dropAt(axis, r, tip, false, c);
    n = dropNormal(p, c, r, real.xyz, real.w);
    if (w > r && (setFlags(rec) & 16u) != 0u) {
      let wide = dropAt(axis, r, tip, true, c);
      if (abs(dropDistance(p, c, w, wide.xyz, wide.w)) < abs(dropDistance(p, c, r, real.xyz, real.w))) { n = dropNormal(p, c, w, wide.xyz, wide.w); }
    }
  } else if (shape == 1u) { n = axis; }
  else {
    let len2 = dot(axis, axis);
    var s = 0.0;
    if (len2 > 0.0) { s = clamp(dot(p - c, axis) / len2, -1.0, 1.0); }
    n = p - (c + axis * s);
  }
  let l = length(n);
  return select(vec3f(0.0, 0.0, 1.0), n / l, l > 0.0);
}
/// ParticleSet::coverage: the particle's real area over the widened one camera rays see.
fn particleCoverage(k: u32) -> f32 {
  let t = tris[k]; let r = t.n1.w; let w = cameraRadius(t.n0.xyz, r);
  if (w <= r) { return 1.0; }
  if (u32(t.n2.w) == 2u) {
    let len = 2.0 * length(t.n1.xyz);
    return (2.0 * r * len + PI * r * r) / (2.0 * w * len + PI * w * w);
  }
  return (r / w) * (r / w);
}
/// The record's index of whatever a hit is on.
fn recordOf(h: Hit) -> u32 { if (h.tri == CAP) { return u32(h.b.x); } if (INSTANCED && h.inst != NOINST) { return u32(tris[h.inst].p0.w); } return u32(tris[h.tri].p0.w); }
fn isParticle(h: Hit) -> bool { return EFFECTS && h.tri != CAP && h.tri != NONE && tris[h.tri].n0.w < -0.5 && tris[h.tri].n0.w > -2.5; }

// ---------------------------------------------------------------- the triangle a hit stands for
/// A hit on a cap of the section, or on a particle, has no triangle: this one, on its point with its normal (facing the ray's side by the winding the record says), stands for it, read at the barycentrics (1, 0, 0).
fn standIn(p: vec3f, n: vec3f, rec: u32, id: f32) -> Tri {
  let k = surfaces[rec * ${SV}u + 20u].y;
  let f = basis(n);
  let e1 = select(f[0], f[1], k < 0.0); let e2 = select(f[1], f[0], k < 0.0);
  return Tri(vec4f(p, f32(rec)), vec4f(p + e1, id), vec4f(p + e2, 1e30), vec4f(0.0), vec4f(0.0), vec4f(0.0));
}
fn hitTri(h: Hit, o: vec3f, d: vec3f) -> Tri {
  // N5: a triangle of a part that moves, in the world at the path's time.
  if (INSTANCED && h.inst != NOINST) { return instTri(h); }
  if (MOTION && h.tri >= u32(sc.mot.w) && h.tri < u32(sc.eyeC.w)) { return movedTri(h.tri); }
  if (!(SECTION || EFFECTS)) { return tris[h.tri]; }
  if (h.tri == CAP) {
    let pl = surfaces[u32(sc.fx2.y)];
    let at = o + d * h.t;
    return standIn(at - pl.xyz * (dot(pl.xyz, at) - pl.w), pl.xyz, u32(h.b.x), 0.0);
  }
  let t = tris[h.tri];
  if (EFFECTS && t.n0.w < -0.5 && t.n0.w > -2.5) { let p = o + d * h.t; return standIn(p, particleNormal(h.tri, p), u32(t.p0.w), t.p1.w); }
  return t;
}

// ---------------------------------------------------------------- the section view (geometry/section.rs)
fn secAt() -> u32 { return u32(sc.fx2.y); }
/// Where the ray is on the kept side: (0 never, 1 all of its range, 2 from t on, 3 until t, t).
fn spanOf(o: vec3f, d: vec3f, lo: f32, hi: f32) -> vec2f {
  let pl = surfaces[secAt()];
  let fromPlane = dot(pl.xyz, o) - pl.w; let towards = dot(pl.xyz, d);
  if (towards == 0.0) { return vec2f(select(0.0, 1.0, fromPlane <= 0.0), 0.0); }
  let t = -fromPlane / towards;
  if (towards > 0.0) {
    if (t < lo) { return vec2f(0.0, 0.0); }
    if (t >= hi) { return vec2f(1.0, 0.0); }
    return vec2f(3.0, t);
  }
  if (t <= lo) { return vec2f(1.0, 0.0); }
  if (t > hi) { return vec2f(0.0, 0.0); }
  return vec2f(2.0, t);
}
fn mayCap(p: vec3f) -> bool {
  let at = secAt(); let lo = surfaces[at + 2u]; let hi = surfaces[at + 3u];
  return lo.w > 0.5 && all(p >= lo.xyz) && all(p <= hi.xyz);
}
/// Solid::inside_before for the surface \`h\` meets: it is on a capped instance, and the ray meets it from the inside of its solid.
fn metFromInside(h: Hit, d: vec3f) -> bool {
  var t = tris[h.tri];
  if (INSTANCED && h.inst != NOINST) { t = instTri(h); }
  let f = recFlags(u32(t.p0.w));
  let code = (f >> 1u) & 3u;
  if (code == 0u) { return false; }
  var wound = cross(t.p1.xyz - t.p0.xyz, t.p2.xyz - t.p0.xyz);
  if ((f & 32u) != 0u) { wound = -wound; }
  let front = dot(wound, d) < 0.0;
  return select(!front, front, code == 2u);
}
fn capHidden(rec: u32, kind: u32) -> bool { return kind == KIND_CAMERA && surfaces[rec * ${SV}u + 22u].w > 0.5; }
/// cap_beyond: the cap at \`t\`, where the ray leaves the kept side without having hit anything: the next surface of the parts along it is met from inside its solid.
fn capBeyond(o: vec3f, d: vec3f, t: f32, kind: u32) -> Hit {
  let none = Hit(FAR, NONE, vec2f(0.0), NOINST);
  if (surfaces[secAt() + 1u].x < 0.5 || !mayCap(o + d * t)) { return none; }
  let h = traceRaw(o, d, t, FAR, false, KIND_PARTS);
  if (h.tri == NONE || !metFromInside(h, d)) { return none; }
  let rec = recordOf(h);
  if (capHidden(rec, kind)) { return none; }
  return Hit(t, CAP, vec2f(f32(rec), 0.0), NOINST);
}
/// first_exempt: the first studio instance the ray meets within [near, far], stepping over the surfaces of the cut model (at most 48).
fn firstExempt(o: vec3f, d: vec3f, near: f32, far: f32, kind: u32) -> Hit {
  var t = near;
  for (var i = 0u; i < 48u; i++) {
    let h = traceRaw(o, d, t, far, false, kind);
    if (h.tri == NONE) { return h; }
    if ((recFlags(recordOf(h)) & 1u) != 0u) { return h; }
    t = bitcast<f32>(bitcast<u32>(max(h.t, 0.0)) + 1u);
    if (t > far) { break; }
  }
  return Hit(far, NONE, vec2f(0.0), NOINST);
}
/// exempt_in: the nearest studio instance within [from, to], the removed part of the ray's range.
fn exemptIn(o: vec3f, d: vec3f, t0: f32, t1: f32, kind: u32) -> Hit {
  var best = Hit(t1, NONE, vec2f(0.0), NOINST);
  let at = secAt(); let n = u32(surfaces[at + 1u].y);
  if (n == 0u || !(t0 <= t1)) { return best; }
  let inv = 1.0 / select(d, vec3f(1e-20), abs(d) < vec3f(1e-20));
  for (var i = 0u; i < n; i++) {
    let lo = surfaces[at + 4u + 2u * i]; let hi = surfaces[at + 5u + 2u * i];
    let end = min(best.t, t1);
    let a = (lo.xyz - o) * inv; let b = (hi.xyz - o) * inv;
    let near = max(max(min(a.x, b.x), max(min(a.y, b.y), min(a.z, b.z))), t0);
    let far = min(min(max(a.x, b.x), min(max(a.y, b.y), max(a.z, b.z))), end);
    if (near > far) { continue; }
    let h = firstExempt(o, d, near, far, kind);
    if (h.tri != NONE && h.t < best.t) { best = h; }
  }
  return best;
}
/// trace_sectioned (and occluded_sectioned, for a ray that stops at the first hit): the model as if the removed side were empty, its cut capped, the studio kept.
fn traceSection(o: vec3f, d: vec3f, tmax: f32, any: bool, kind: u32) -> Hit {
  let sp = spanOf(o, d, EPS, tmax);
  if (sp.x == 0.0) { return exemptIn(o, d, EPS, tmax, kind); }
  if (sp.x == 1.0) { return traceRaw(o, d, 0.0, tmax, any, kind); }
  if (sp.x == 3.0) {
    let h = traceRaw(o, d, 0.0, sp.y, any, kind);
    if (h.tri != NONE) { return h; }
    let c = capBeyond(o, d, sp.y, kind);
    if (c.tri != NONE) { return c; }
    return exemptIn(o, d, sp.y, tmax, kind);
  }
  let e = exemptIn(o, d, EPS, sp.y, kind);
  if (e.tri != NONE) { return e; }
  let nearest = traceRaw(o, d, sp.y, tmax, any, kind);
  if (!any && surfaces[secAt() + 1u].x > 0.5 && mayCap(o + d * sp.y)) {
    // The next surface of the parts (particles are no solids) tells the inside.
    var next = nearest;
    if (EFFECTS) { next = traceRaw(o, d, sp.y, tmax, false, KIND_PARTS); }
    if (next.tri != NONE && metFromInside(next, d)) {
      let rec = recordOf(next);
      if (!capHidden(rec, kind)) { return Hit(sp.y, CAP, vec2f(f32(rec), 0.0), NOINST); }
    }
  }
  return nearest;
}

// ---------------------------------------------------------------- rain, dust and snow (weather.rs)
const DUST_ALBEDO = vec3f(0.42, 0.39, 0.35);
const DUST_ROUGHNESS = 0.9;
const SNOW_ALBEDO = 0.9;
const SNOW_ROUGHNESS = 0.85;
const SNOW_STEP_MM = 0.02;
const SNOW_COVER_MM = 0.5;
const WET_COAT_ROUGHNESS = 0.03;
const WET_DARKEN = 1.0;
const WATER_F0 = 0.0204;
const CATCHER_GREY = 0.5;
fn wordAt(base: u32, w: u32) -> u32 { return bitcast<u32>(surfaces[base + (w >> 2u)][w & 3u]); }
/// layers_of: the bytes (wet, dust, snow depth) of a point, as shares.
fn layersOf(v: vec3f) -> vec3f {
  let depth = v.z * SNOW_STEP_MM;
  return vec3f(v.x * (1.0 / 255.0), v.y * (1.0 / 255.0), select(0.0, 1.0 - exp(-depth / SNOW_COVER_MM), depth > 0.0));
}
fn unpackLayers(w: u32) -> vec3f { return vec3f(f32(w & 255u), f32((w >> 8u) & 255u), f32((w >> 16u) & 255u)); }
/// PartWeather::at: the layers (wet, dust, snow) at barycentric weights \`b\` of triangle \`tri\` of the part whose head is at \`at\` (all zero past its triangles).
fn partLayers(at: u32, tri: u32, b: vec3f) -> vec3f {
  let head = surfaces[at];
  if (tri >= u32(head.y)) { return vec3f(0.0); }
  let table = at + u32(head.z); let samples = at + u32(head.w);
  let r = wordAt(table, tri * 2u); let first = wordAt(table, tri * 2u + 1u);
  let rf = f32(r);
  let x = clamp(b.y * rf, 0.0, rf); let y = clamp(b.z * rf, 0.0, rf);
  var i = min(u32(floor(x)), r); var j = min(u32(floor(y)), r);
  // On the far edge (x + y = R): the cell below it.
  for (var guard = 0u; guard < 8192u && i + j + 1u > r; guard++) { if (i > 0u) { i -= 1u; } else { j -= 1u; } }
  let fx = x - f32(i); let fy = y - f32(j);
  var v = vec3f(0.0);
  // sample_index(r, i, j) = j (r + 1) - j (j - 1) / 2 + i
  let w1 = fx + fy;
  if (w1 > 1.0 && i + j + 2u <= r) {
    let a = first + (j + 1u) * (r + 1u) - ((j + 1u) * j) / 2u + (i + 1u);
    let c = first + (j + 1u) * (r + 1u) - ((j + 1u) * j) / 2u + i;
    let e = first + j * (r + 1u) - select(0u, (j * (j - 1u)) / 2u, j > 0u) + (i + 1u);
    v = unpackLayers(wordAt(samples, a)) * (w1 - 1.0) + unpackLayers(wordAt(samples, c)) * (1.0 - fx) + unpackLayers(wordAt(samples, e)) * (1.0 - fy);
  } else {
    let base = first + j * (r + 1u) - select(0u, (j * (j - 1u)) / 2u, j > 0u);
    let up = first + (j + 1u) * (r + 1u) - ((j + 1u) * j) / 2u;
    let w0 = max(1.0 - fx - fy, 0.0);
    let sum = w0 + fx + fy;
    v = (unpackLayers(wordAt(samples, base + i)) * w0 + unpackLayers(wordAt(samples, base + i + 1u)) * fx + unpackLayers(wordAt(samples, up + i)) * fy) / sum;
  }
  return layersOf(v);
}
/// FloorWeather::at: the layers at (x, y) of the floor's plane, from the four cells around it; (valid, wet, dust, snow) with valid 0 past its cells.
fn floorLayers(x: f32, y: f32) -> vec4f {
  let at = u32(sc.fx2.z);
  let a = surfaces[at]; let b = surfaces[at + 1u];
  let nx = u32(a.x); let ny = u32(a.y); let cell = b.x;
  let w = a.x * cell; let h = a.y * cell;
  let dx = x - a.z; let dy = y - a.w;
  if (!(dx >= 0.0 && dy >= 0.0 && dx <= w && dy <= h)) { return vec4f(0.0); }
  let fx = clamp(dx / cell - 0.5, 0.0, f32(nx - 1u)); let fy = clamp(dy / cell - 0.5, 0.0, f32(ny - 1u));
  let i0 = min(u32(floor(fx)), nx - 1u); let j0 = min(u32(floor(fy)), ny - 1u);
  let i1 = min(i0 + 1u, nx - 1u); let j1 = min(j0 + 1u, ny - 1u);
  let tx = fx - f32(i0); let ty = fy - f32(j0);
  let cells = at + 2u;
  let c00 = unpackLayers(wordAt(cells, j0 * nx + i0)); let c10 = unpackLayers(wordAt(cells, j0 * nx + i1));
  let c01 = unpackLayers(wordAt(cells, j1 * nx + i0)); let c11 = unpackLayers(wordAt(cells, j1 * nx + i1));
  let lo = c00 + (c10 - c00) * tx; let hi = c01 + (c11 - c01) * tx;
  return vec4f(1.0, layersOf(lo + (hi - lo) * ty));
}
fn lerp3(a: vec3f, b: vec3f, t: f32) -> vec3f { return a + (b - a) * t; }
/// weathered: the material under the layers (wet, dust, snow) of a surface whose wet film darkens it by \`porosity\`.
fn weathered(m0: Mat, layers: vec3f, porosity: f32) -> Mat {
  var m = m0;
  if (m.emitter > 0.5) { return m; }
  let wet = clamp(layers.x, 0.0, 1.0); let dust = clamp(layers.y, 0.0, 1.0); let snow = clamp(layers.z, 0.0, 1.0);
  if (dust > 0.0) {
    let soaked = lerp3(DUST_ALBEDO, DUST_ALBEDO * DUST_ALBEDO, wet);
    m.base = lerp3(m.base, soaked, dust);
    m.roughness = m.roughness + (DUST_ROUGHNESS - m.roughness) * dust;
    m.metallic *= 1.0 - dust; m.transmission *= 1.0 - dust; m.coat *= 1.0 - dust; m.anisotropy *= 1.0 - dust;
  }
  if (wet > 0.0) {
    let k = 1.0 + wet * clamp(porosity, 0.0, 1.0) * WET_DARKEN;
    if (k > 1.0 && m.metallic < 1.0) {
      let dark = pow(clamp(m.base, vec3f(0.0), vec3f(1.0)), vec3f(k));
      m.base = lerp3(dark, m.base, clamp(m.metallic, 0.0, 1.0));
    }
    let coat = max(m.coat, wet);
    if (m.coat > 0.0) { m.coatRoughness = min(m.coatRoughness, m.coatRoughness + (WET_COAT_ROUGHNESS - m.coatRoughness) * wet); } else { m.coatRoughness = WET_COAT_ROUGHNESS; }
    m.coat = coat;
  }
  if (snow > 0.0) {
    m.base = lerp3(m.base, vec3f(SNOW_ALBEDO), snow);
    m.roughness = m.roughness + (SNOW_ROUGHNESS - m.roughness) * snow;
    m.metallic *= 1.0 - snow; m.transmission *= 1.0 - snow; m.coat *= 1.0 - snow; m.anisotropy *= 1.0 - snow;
    if (m.glass > 0.5 && m.transmission <= 0.0) { m.glass = 0.0; }
  }
  return m;
}
/// A plain material of a colour and a roughness (Material::default otherwise): the visible floor under weather, the catcher's cover and film.
fn plainMat(color: vec3f, roughness: f32, metallic: f32) -> Mat {
  return Mat(color, roughness, metallic, 1.5, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, vec3f(0.0), 0.0, vec3f(0.0), 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, vec4f(0.0), 1.5);
}
/// catcher_shares: the share dust and snow cover, and what of the rest the water film reflects (its Fresnel at cosine \`c\`).
fn catcherShares(l: vec3f, c: f32) -> vec2f {
  let cover = 1.0 - (1.0 - clamp(l.y, 0.0, 1.0)) * (1.0 - clamp(l.z, 0.0, 1.0));
  let m = 1.0 - clamp(abs(c), 0.0, 1.0);
  let fresnel = WATER_F0 + (1.0 - WATER_F0) * m * m * m * m * m;
  return vec2f(cover, (1.0 - cover) * clamp(l.x, 0.0, 1.0) * fresnel);
}
fn catcherWet(l: vec3f, porosity: f32) -> f32 {
  let w = clamp(l.x, 0.0, 1.0) * clamp(porosity, 0.0, 1.0) * WET_DARKEN;
  return select(1.0, pow(CATCHER_GREY, w), w > 0.0);
}
fn catcherCover(l: vec3f, porosity: f32) -> Mat {
  let cover = 1.0 - (1.0 - clamp(l.y, 0.0, 1.0)) * (1.0 - clamp(l.z, 0.0, 1.0));
  let snow = select(0.0, clamp(l.z / cover, 0.0, 1.0), cover > 0.0);
  return weathered(plainMat(DUST_ALBEDO, DUST_ROUGHNESS, 0.0), vec3f(l.x, 1.0, snow), porosity);
}

// ---------------------------------------------------------------- the particles' forward lobe (bsdf/forward.rs)
fn forwardPhase(g: f32, mu: f32) -> f32 {
  let t = max(1.0 + g * g - 2.0 * g * clamp(mu, -1.0, 1.0), 1.0e-12);
  return (1.0 - g * g) * (0.25 / PI) / (t * sqrt(t));
}
/// Where a ray of the forward lobe that goes through the particle h goes on from: beyond its far side, never into it (the integrator's through).
fn beyondOf(h: Hit, start: vec3f, dir: vec3f, camera: bool) -> vec3f {
  let far = start + dir * particleExit(h.tri, start, dir, 0.0, camera);
  let n = particleNormal(h.tri, far);
  return lift(far, select(n, -n, dot(n, dir) < 0.0));
}
/// Forward::sample: a direction of the lobe around the way the path travels, and its density.
fn forwardSample(g: f32, wo: vec3f, u: vec2f) -> vec4f {
  var mu = 1.0 - 2.0 * u.x;
  if (abs(g) >= 1.0e-3) { let s = (1.0 - g * g) / (1.0 - g + 2.0 * g * u.x); mu = (1.0 + g * g - s * s) / (2.0 * g); }
  mu = clamp(mu, -1.0, 1.0);
  let sn = sqrt(max(1.0 - mu * mu, 0.0));
  let a = TAU * u.y;
  let f = basis(-wo);
  let wi = normalize(f * vec3f(sn * cos(a), sn * sin(a), mu));
  return vec4f(wi, forwardPhase(g, -dot(wi, wo)));
}
`;
