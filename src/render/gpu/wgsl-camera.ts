// G11: the camera's lens, its filters, its front glass and the panoramas in the GPU tracer's shader (wgsl.ts includes it):
// rt-core's scene/mod.rs (`generate_ray`, `panorama_dir`, `sample_ray`), optics/mod.rs (the thin lens: `sample_lens`,
// `thin_ray`, the tilt), optics/pupil.rs (the iris, the profile, the picture), optics/traced.rs and traced/tilt.rs (the
// traced lens: `trace_with`, `intersect`, `sample_setup`, `sample_finish`, `chief`), optics/filters.rs (`Filter::scatter`)
// and optics/glass.rs (`FrontGlass::cross`), function by function. What the engine prepares once for a camera (the traced
// lens's focusing, stop and bounds, the pupil, the filters' tables, the pane's drops and their grids) is a block of
// numbers in the tables that `rt_scene_camera_gpu` gives (rt-core `optics::gpu_camera_block`, read by render/gpu/camera.ts);
// the offsets of its parts are in its header. The numbers a sample draws come from the pixel's own generator, and from the
// group's for the three bands of a lens's samples, which share their pupil point and their filters' draws as the engine's
// `PixelSampler::strata` has them do.

/** `SV`: unused; the module reads the uniform `sc.view` (the projection, its two fields of view, where the block starts). */
export const wgslCamera = (): string => /* wgsl */ `
// ---------------------------------------------------------------- the camera (G11)
/// The camera's block: where it starts is \`sc.view.w\` (0: none); its header says the parts and where each is.
fn blk(i: u32) -> f32 { return tables[u32(sc.view.w) + i]; }
fn blku(i: u32) -> u32 { return u32(blk(i)); }
fn lerp1(a: f32, b: f32, t: f32) -> f32 { return a + (b - a) * t; }
const CA_SCALE = vec3f(-0.06, 0.12, -0.06);
const CA_SHIFT = vec3f(0.05, 0.0, -0.05);
const SWIRL_COMPRESS = 0.35;
const SWIRL_STRETCH = 0.25;
const SWIRL_TURN = 0.6;
const DEG = 0.017453292519943295;

/// The generator of a group of samples (the three bands of a lens share it).
var<private> grng: u32;
fn gnd() -> f32 {
  grng = grng * 747796405u + 2891336453u;
  let w = ((grng >> ((grng >> 28u) + 4u)) ^ grng) * 277803737u;
  return f32(((w >> 22u) ^ w) >> 8u) * 5.9604645e-8;
}
fn gnd2() -> vec2f { let a = gnd(); return vec2f(a, gnd()); }
/// The sample being drawn: its index and its pixel's.
var<private> camSample: u32;
var<private> camPixel: u32;
/// The index of the pupil's point in the pixel's sequence: the sample's, or its group's with bands.
var<private> lensIdx: u32;
/// The point of the pupil's numbers: the engine takes them from the Sobol points of the pixel, stratified; here the same kind of sequence, a
/// rank-1 lattice (the golden ratio's two generators, in 32 bits) shifted at random for each pixel, so that the noise of a blur is as low.
fn lensU() -> vec2f {
  let h = mix32(camPixel ^ 0x9e3779b9u); let h2 = mix32(h ^ 0x85ebca6bu);
  return vec2f(f32((h + lensIdx * 3242174889u) >> 8u), f32((h2 + lensIdx * 2447445415u) >> 8u)) * 5.9604645e-8;
}

// ---- panoramas (scene/mod.rs panorama_dir)
/// The direction of a panorama through the image point (xyz) and 1 when it sees something there, 0 when a fisheye sees nothing.
fn panorama(uv: vec2f) -> vec4f {
  let fx = sc.view.y;
  if (sc.view.x < 1.5) {
    let lon = (uv.x - 0.5) * fx;
    let lat = (0.5 - uv.y) * sc.view.z;
    let cl = cos(lat);
    return vec4f(sc.forward.xyz * (cl * cos(lon)) + sc.right.xyz * (cl * sin(lon)) + sc.up.xyz * sin(lat), 1.0);
  }
  let x = (uv.x - 0.5) * fx;
  let y = (0.5 - uv.y) * fx / max(sc.size.z / sc.size.w, 1e-6);
  let theta = sqrt(x * x + y * y);
  if (!(theta <= PI)) { return vec4f(0.0); }
  if (theta == 0.0) { return vec4f(sc.forward.xyz, 1.0); }
  return vec4f(sc.forward.xyz * cos(theta) + (sc.right.xyz * x + sc.up.xyz * y) * (sin(theta) / theta), 1.0);
}

// ---- the pupil (optics/pupil.rs)
fn findInterval(base: u32, len: u32, u: f32) -> u32 {
  var lo = 0u; var hi = len - 1u;
  loop {
    if (hi - lo <= 1u) { break; }
    let mid = (lo + hi) / 2u;
    if (blk(base + mid) <= u) { lo = mid; } else { hi = mid; }
  }
  return lo;
}
fn fractionAt(base: u32, i: u32, u: f32) -> f32 {
  let w = blk(base + i + 1u) - blk(base + i);
  if (w > 0.0) { return clamp((u - blk(base + i)) / w, 0.0, 0.99999994); }
  return 0.5;
}
/// Profile::sample_s; \`b\`: the profile's six numbers (kind, k, eps2, two sigma squared, the apodized table's ends).
fn profileS(b: u32, u: f32) -> f32 {
  let kind = blku(b); let k = blk(b + 1u); let lo = blk(b + 2u); let two = blk(b + 3u);
  var s = lo + u * (1.0 - lo);
  if (kind == 1u && k > 0.0) {
    let g0 = lo - 0.5 * k * lo * lo; let g1 = 1.0 - 0.5 * k;
    let c = g0 + u * (g1 - g0);
    s = 2.0 * c / (1.0 + sqrt(max(1.0 - 2.0 * k * c, 0.0)));
  } else if (kind == 2u && k > 0.0) {
    let g0 = (1.0 - k) * lo + 0.5 * k * lo * lo; let g1 = (1.0 - k) + 0.5 * k;
    let c = g0 + u * (g1 - g0); let bb = 1.0 - k;
    s = 2.0 * c / (bb + sqrt(max(bb * bb + 2.0 * k * c, 0.0)));
  } else if (kind == 3u) {
    let e = blk(b + 4u) - u * (blk(b + 4u) - blk(b + 5u));
    s = -two * log(max(e, 1.1754944e-38));
  }
  return clamp(s, lo, 1.0);
}
/// Pupil::sample: the point of the unit pupil for two uniform numbers.
fn pupilPoint(pb: u32, u: vec2f) -> vec2f {
  let kind = blku(pb);
  if (kind == 0u) {
    let x = disk(u);
    let pk = blku(pb + 1u); let k = blk(pb + 2u); let eps2 = blk(pb + 3u);
    if ((pk == 0u || (k == 0.0 && pk != 3u)) && eps2 == 0.0) { return x; }
    let r2 = dot(x, x);
    if (r2 == 0.0) { return vec2f(sqrt(profileS(pb + 1u, 0.0)), 0.0); }
    return x * sqrt(profileS(pb + 1u, min(r2, 0.99999994)) / r2);
  }
  if (kind < 3u) {
    let n = blku(pb + 7u); let nc = blku(pb + 8u);
    let vb = pb + 9u; let cb = vb + 2u * n;
    var i = 0u; var t = 0.0;
    if (nc == 0u) {
      let scaled = u.x * f32(n);
      i = min(u32(scaled), n - 1u); t = clamp(scaled - f32(i), 0.0, 1.0);
    } else {
      i = findInterval(cb, nc, u.x); t = fractionAt(cb, i, u.x);
    }
    let j = (i + 1u) % n;
    let a = vec2f(blk(vb + 2u * i), blk(vb + 2u * i + 1u)); let b = vec2f(blk(vb + 2u * j), blk(vb + 2u * j + 1u));
    let e = a + t * (b - a);
    return e * sqrt(profileS(pb + 1u, u.y));
  }
  let w = blku(pb + 7u); let h = blku(pb + 8u);
  let mb = pb + 11u; let cb = mb + h + 1u;
  let j = findInterval(mb, h + 1u, u.x);
  let fy = fractionAt(mb, j, u.x);
  let row = cb + j * (w + 1u);
  let i = findInterval(row, w + 1u, u.y);
  let fx = fractionAt(row, i, u.y);
  let x = (f32(i) + fx) * (2.0 / f32(w)) - 1.0;
  let y = 1.0 - (f32(j) + fy) * (2.0 / f32(h));
  let s = blk(pb + 9u); let c = blk(pb + 10u);
  if (s == 0.0 && c == 1.0) { return vec2f(x, y); }
  return vec2f(c * x - s * y, s * x + c * y);
}

// ---- the iris of a traced lens (Iris::signed_distance, Iris::gauge)
fn irisDist(ib: u32, x: f32, y: f32) -> f32 {
  let n = blku(ib);
  if (n == 0u) { return sqrt(x * x + y * y) - 1.0; }
  let ap = blk(ib + 1u); let ar = blk(ib + 2u);
  var m = -3.4e38;
  for (var k = 0u; k < n; k++) {
    let nx = blk(ib + 3u + 2u * k); let ny = blk(ib + 4u + 2u * k);
    var s = nx * x + ny * y - ap;
    if (ar > 0.0) { let c = ap - ar; let dx = x - c * nx; let dy = y - c * ny; s = sqrt(dx * dx + dy * dy) - ar; }
    m = max(m, s);
  }
  return m;
}
fn irisGauge(ib: u32, x: f32, y: f32) -> f32 {
  let n = blku(ib); let r2 = x * x + y * y;
  if (n == 0u || r2 == 0.0) { return sqrt(r2); }
  let ap = blk(ib + 1u); let ar = blk(ib + 2u);
  var m = 0.0;
  for (var k = 0u; k < n; k++) {
    let nx = blk(ib + 3u + 2u * k); let ny = blk(ib + 4u + 2u * k);
    var g = (nx * x + ny * y) / ap;
    if (ar > 0.0) {
      let c = ap - ar; let pc = c * (nx * x + ny * y); let kk = ap * ap - 2.0 * ap * ar;
      g = r2 / (pc + sqrt(max(pc * pc - r2 * kk, 0.0)));
    }
    m = max(m, g);
  }
  return m;
}
fn irisStops(ib: u32, inner2: f32, obstruction: f32, x: f32, y: f32) -> bool {
  let r2 = x * x + y * y;
  var outside = false;
  if (r2 >= inner2) { outside = select(irisDist(ib, x, y) > 0.0, true, r2 > 1.0002); }
  return outside || (obstruction > 0.0 && irisGauge(ib, x, y) < obstruction);
}

// ---- the traced lens (optics/traced.rs)
struct Isect { ok: bool, q: vec3f, n: vec3f }
/// traced.rs \`asphere_sag\`: (1, z, dz), or 0 past the conic's rim; \`sb\`: the surface's record.
fn asphereSag(sb: u32, r: f32) -> vec3f {
  let c = blk(sb + 1u); let conic = blk(sb + 4u);
  let r2 = r * r;
  let q = 1.0 - (1.0 + conic) * c * c * r2;
  if (q < 0.0) { return vec3f(0.0); }
  let root = sqrt(q);
  var z = c * r2 / (1.0 + root);
  var dz = select(0.0, c * r / root, root > 0.0);
  var rp = r2 * r; var rk = r2 * r2;
  for (var k = 0u; k < 4u; k++) {
    let a = blk(sb + 5u + k); let order = f32(2u * k + 4u);
    z += a * rk; dz += a * order * rp; rk *= r2; rp *= r2;
  }
  return vec3f(1.0, z, dz);
}
/// traced.rs \`intersect\`: the point on the surface (relative to its vertex) and its normal.
fn lensIntersect(sb: u32, zv: f32, p: vec3f, d: vec3f) -> Isect {
  if (d.z == 0.0) { return Isect(false, vec3f(0.0), vec3f(0.0)); }
  let t0 = (zv - p.z) / d.z;
  let x0 = p.x + d.x * t0; let y0 = p.y + d.y * t0;
  let c = blk(sb + 1u); let kind = blku(sb);
  if (c == 0.0 || kind == 1u) { return Isect(true, vec3f(x0, y0, 0.0), vec3f(0.0, 0.0, -1.0)); }
  var r2 = x0 * x0 + y0 * y0; var dt = x0 * d.x + y0 * d.y;
  if (kind == 4u) { r2 = x0 * x0; dt = x0 * d.x; }
  if (kind == 3u) { r2 = y0 * y0; dt = y0 * d.y; }
  let b = d.z - c * dt;
  let disc = b * b - c * c * r2;
  if (disc < 0.0) { return Isect(false, vec3f(0.0), vec3f(0.0)); }
  let root = sqrt(disc);
  let den = select(b - root, b + root, b >= 0.0);
  if (den == 0.0) { return Isect(false, vec3f(0.0), vec3f(0.0)); }
  var t = c * r2 / den;
  var q = vec3f(x0 + d.x * t, y0 + d.y * t, d.z * t);
  if (kind == 2u) {
    for (var s = 0u; s < 8u; s++) {
      let r = sqrt(q.x * q.x + q.y * q.y);
      let g = asphereSag(sb, r);
      if (g.x == 0.0) { return Isect(false, vec3f(0.0), vec3f(0.0)); }
      let f = q.z - g.y;
      let drdt = select(0.0, (q.x * d.x + q.y * d.y) / r, r > 0.0);
      let df = d.z - g.z * drdt;
      if (df == 0.0) { break; }
      t -= f / df;
      q = vec3f(x0 + d.x * t, y0 + d.y * t, d.z * t);
    }
    let r = sqrt(q.x * q.x + q.y * q.y);
    let g = asphereSag(sb, r);
    if (g.x == 0.0) { return Isect(false, vec3f(0.0), vec3f(0.0)); }
    var gx = 0.0; var gy = 0.0;
    if (r > 0.0) { gx = g.z * q.x / r; gy = g.z * q.y / r; }
    return Isect(true, q, normalize(vec3f(gx, gy, -1.0)));
  }
  var n = vec3f(c * q.x, c * q.y, c * q.z - 1.0);
  if (kind == 4u) { n = vec3f(c * q.x, 0.0, c * q.z - 1.0); }
  if (kind == 3u) { n = vec3f(0.0, c * q.y, c * q.z - 1.0); }
  return Isect(true, q, n);
}
struct Tr { ok: bool, stopped: bool, p: vec3f, d: vec3f }
/// TracedLens::trace_with: a ray from p along d back through the surfaces in a band; with \`through\` a ray that a rim or the iris stops carries on unclipped.
fn lensTrace(tr: u32, p0: vec3f, d0: vec3f, band: u32, clip0: bool, through: bool) -> Tr {
  let n = blku(tr); let stop = blku(tr + 1u); let stopR = blk(tr + 2u); let inner2 = blk(tr + 3u); let obstruction = blk(tr + 4u);
  let plate = blk(tr + 14u);
  let ib = tr + 24u; let sb0 = tr + 63u;
  var p = p0; var d = d0; var clip = clip0; var stopped = false;
  for (var j = 0u; j < n; j++) {
    let i = n - 1u - j; let sb = sb0 + i * 12u;
    let zv = blk(sb + 2u);
    let hit = lensIntersect(sb, zv, p, d);
    if (!hit.ok) { return Tr(false, true, p, d); }
    let q = hit.q;
    if (clip) {
      let semi = blk(sb + 3u); let r2 = q.x * q.x + q.y * q.y;
      let rim = semi > 0.0 && r2 > semi * semi;
      if (rim || (i == stop && irisStops(ib, inner2, obstruction, q.x / stopR, q.y / stopR))) {
        if (!through) { return Tr(false, true, p, d); }
        stopped = true; clip = false;
      }
    }
    p = vec3f(q.x, q.y, zv + q.z);
    if (blku(sb) == 5u) { d = d - hit.n * (2.0 * dot(d, hit.n)); }
    else {
      let eta = blk(sb + 9u + min(band, 2u));
      if (eta != 0.0) {
        // traced.rs \`refract\`
        var nm = hit.n; var cosI = -dot(d, nm);
        if (cosI < 0.0) { nm = -nm; cosI = -cosI; }
        let k = 1.0 - eta * eta * (1.0 - cosI * cosI);
        if (k < 0.0) { return Tr(false, true, p, d); }
        d = d * eta + nm * (eta * cosI - sqrt(k));
      }
    }
    if (i == stop && plate != 0.0) {
      let r2 = q.x * q.x + q.y * q.y;
      d = normalize(vec3f(d.x - plate * r2 * q.x, d.y - plate * r2 * q.y, d.z));
    }
  }
  return Tr(true, stopped, p, d);
}
fn tiltTurn(tb: u32, w: vec3f, inverse: bool) -> vec3f {
  let a = vec3f(blk(tb), blk(tb + 1u), blk(tb + 2u)); let s = select(blk(tb + 3u), -blk(tb + 3u), inverse); let c = blk(tb + 4u);
  return w * c + cross(w, a) * s + a * (dot(a, w) * (1.0 - c));
}
/// Tilt::to_body, for a ray of the lens frame.
fn tiltBody(tb: u32, r: Tr) -> Tr {
  if (!r.ok) { return r; }
  let pivot = vec3f(0.0, 0.0, blk(tb + 5u));
  return Tr(true, r.stopped, pivot + tiltTurn(tb, r.p - pivot, false), tiltTurn(tb, r.d, false));
}
/// The nodes around a sensor position (Tilt::around): the four, and the fractions.
struct Around { n: vec4u, t: vec2f }
fn tiltAround(tb: u32, x: f32, y: f32) -> Around {
  let reach = blk(tb + 18u); let step = blk(tb + 19u);
  let fx = clamp((x + reach) / step, 0.0, 8.0); let fy = clamp((y + reach) / step, 0.0, 8.0);
  let i0 = min(u32(fx), 8u); let j0 = min(u32(fy), 8u);
  let i1 = min(i0 + 1u, 8u); let j1 = min(j0 + 1u, 8u);
  return Around(vec4u(j0 * 9u + i0, j0 * 9u + i1, j1 * 9u + i0, j1 * 9u + i1), vec2f(fx - f32(i0), fy - f32(j0)));
}
/// Tilt::rect: the union of the four nodes' rectangles; x1 < x0 when none passes.
fn tiltRect(tb: u32, a: Around) -> vec4f {
  var r = vec4f(3.4e38, -3.4e38, 3.4e38, -3.4e38);
  for (var k = 0u; k < 4u; k++) {
    let at = tb + 24u + 4u * a.n[k];
    let b = vec4f(blk(at), blk(at + 1u), blk(at + 2u), blk(at + 3u));
    if (b.y < b.x) { continue; }
    r = vec4f(min(r.x, b.x), max(r.y, b.y), min(r.z, b.z), max(r.w, b.w));
  }
  return r;
}
fn tiltChief(tb: u32, a: Around) -> vec2f {
  var c: array<vec2f, 4>;
  for (var k = 0u; k < 4u; k++) { let at = tb + 24u + 324u + 2u * a.n[k]; c[k] = vec2f(blk(at), blk(at + 1u)); }
  return mix(mix(c[0], c[1], a.t.x), mix(c[2], c[3], a.t.x), a.t.y);
}

/// TracedLens::chief: the chief ray of the sensor position (x, y) (from the axis, desqueezed), in the camera's lens-like frame.
fn lensChief(tr: u32, x: f32, y: f32) -> Tr {
  let n = blku(tr); let breath = blk(tr + 17u); let field = blk(tr + 18u); let dist = blk(tr + 15u);
  let sb0 = tr + 63u; let rearZ = blk(tr + 8u);
  var fx = x * breath; var fy = y * breath;
  if (dist != 0.0) { let h = sqrt(fx * fx + fy * fy) / field; let k = 1.0 - dist * h * h; fx *= k; fy *= k; }
  if (blk(tr + 20u) > 0.5) {
    let tb = sb0 + n * 12u + 160u;
    let film = vec3f(blk(tb + 6u), blk(tb + 7u), blk(tb + 8u)) - vec3f(blk(tb + 9u), blk(tb + 10u), blk(tb + 11u)) * fx - vec3f(blk(tb + 12u), blk(tb + 13u), blk(tb + 14u)) * fy;
    let a = tiltAround(tb, fx, fy);
    let c = tiltChief(tb, a);
    let q = vec3f(c.x, c.y, rearZ);
    return tiltBody(tb, lensTrace(tr, film, normalize(q - film), 1u, false, false));
  }
  let film = vec3f(-fx, -fy, blk(tr + 5u));
  let r = sqrt(film.x * film.x + film.y * film.y);
  var cs = vec2f(1.0, 0.0);
  if (r > 0.0) { cs = film.xy / r; }
  let bb = sb0 + n * 12u;
  let f = min(r / blk(tr + 9u), 31.0);
  let b0 = u32(f); let b1 = min(b0 + 1u, 31u);
  let cx = lerp1(blk(bb + 128u + b0), blk(bb + 128u + b1), f - f32(b0));
  let q = vec3f(cs.x * cx, cs.y * cx, rearZ);
  return lensTrace(tr, film, normalize(q - film), 1u, false, false);
}

/// A lens sample's ray (the camera's frame, from the camera position) and colour weight; \`ok\` false: nothing brought back and no ray of its own.
struct LensRay { o: vec3f, d: vec3f, w: vec3f }
fn lensWorld(tr: u32, p: vec3f, d: vec3f) -> LensRay {
  let o = sc.eye.xyz + sc.right.xyz * p.x + sc.up.xyz * p.y + sc.forward.xyz * (blk(tr + 6u) - p.z);
  return LensRay(o, normalize(sc.right.xyz * d.x + sc.up.xyz * d.y - sc.forward.xyz * d.z), vec3f(1.0));
}
fn bandWeight(band: u32) -> vec3f { return select(select(vec3f(0.0, 0.0, 3.0), vec3f(0.0, 3.0, 0.0), band == 1u), vec3f(3.0, 0.0, 0.0), band == 0u); }

/// TracedLens::sample and Lens::traced_result: one camera sample through the traced lens at the sensor position (x, y) of the camera frame (the shift in, desqueezed), in a band, with the point of the pupil's rectangle from \`un\`.
fn tracedSample(tr: u32, x: f32, y: f32, band: u32, un: vec2f, swirl: f32, sensorXY: vec2f) -> LensRay {
  let n = blku(tr); let rearZ = blk(tr + 8u); let normaliser = blk(tr + 10u);
  let vig = blk(tr + 16u); let breath = blk(tr + 17u); let field = blk(tr + 18u); let dist = blk(tr + 15u);
  let sb0 = tr + 63u;
  var fx = x * breath; var fy = y * breath;
  let hh = sqrt(fx * fx + fy * fy) / field;
  if (dist != 0.0) { let k = 1.0 - dist * hh * hh; fx *= k; fy *= k; }
  let tilted = blk(tr + 20u) > 0.5;
  let tb = sb0 + n * 12u + 160u;
  var film = vec3f(-fx, -fy, blk(tr + 5u));
  var rect = vec4f(0.0);
  var cs = vec2f(1.0, 0.0);
  if (tilted) {
    film = vec3f(blk(tb + 6u), blk(tb + 7u), blk(tb + 8u)) - vec3f(blk(tb + 9u), blk(tb + 10u), blk(tb + 11u)) * fx - vec3f(blk(tb + 12u), blk(tb + 13u), blk(tb + 14u)) * fy;
    rect = tiltRect(tb, tiltAround(tb, fx, fy));
  } else {
    let r = sqrt(film.x * film.x + film.y * film.y);
    if (r > 0.0) { cs = film.xy / r; }
    let bb = sb0 + n * 12u;
    let f = r / blk(tr + 9u);
    let b0 = min(u32(f), 31u); let b1 = min(b0 + 1u, 31u);
    let p0 = vec4f(blk(bb + 4u * b0), blk(bb + 4u * b0 + 1u), blk(bb + 4u * b0 + 2u), blk(bb + 4u * b0 + 3u));
    let p1 = vec4f(blk(bb + 4u * b1), blk(bb + 4u * b1 + 1u), blk(bb + 4u * b1 + 2u), blk(bb + 4u * b1 + 3u));
    rect = vec4f(min(p0.x, p1.x), max(p0.y, p1.y), min(p0.z, p1.z), max(p0.w, p1.w));
  }
  var out = LensRay(vec3f(0.0), vec3f(0.0), vec3f(0.0));
  var traced = false;
  if (!(rect.y < rect.x || rect.w < rect.z)) {
    let w = rect.y - rect.x; let hgt = rect.w - rect.z;
    var px = rect.x + un.x * w; var py = rect.z + un.y * hgt;
    var jac = 1.0;
    if (swirl > 0.0) {
      let k = swirl * hh;
      let cx = 0.5 * (rect.x + rect.y); let cy = 0.5 * (rect.z + rect.w);
      let sn = sin(SWIRL_TURN * k); let co = cos(SWIRL_TURN * k);
      let comp = max(1.0 - SWIRL_COMPRESS * k, 0.05); let stretch = 1.0 + SWIRL_STRETCH * k;
      if (tilted) {
        let r = sqrt(film.x * film.x + film.y * film.y);
        var c2 = vec2f(1.0, 0.0);
        if (r > 0.0) { c2 = film.xy / r; }
        let dx = px - cx; let dy = py - cy;
        let radial = (dx * c2.x + dy * c2.y) * comp; let tang = (dy * c2.x - dx * c2.y) * stretch;
        let rr = co * radial - sn * tang; let tt = sn * radial + co * tang;
        px = cx + rr * c2.x - tt * c2.y; py = cy + rr * c2.y + tt * c2.x;
      } else {
        let radial = (px - cx) * comp; let tang = (py - cy) * stretch;
        px = cx + co * radial - sn * tang; py = cy + sn * radial + co * tang;
      }
      jac = comp * stretch;
    }
    var q = vec3f(px, py, rearZ);
    if (!tilted) { q = vec3f(cs.x * px - cs.y * py, cs.y * px + cs.x * py, rearZ); }
    let delta = q - film;
    let d = delta * (1.0 / sqrt(dot(delta, delta)));
    let area = w * hgt * jac;
    var r = lensTrace(tr, film, d, band, true, true);
    if (r.ok) {
      if (tilted) { r = tiltBody(tb, r); }
      var weight = 0.0;
      if (!r.stopped) {
        let zz = film.z - rearZ;
        if (tilted) {
          let nrm = vec3f(blk(tb + 15u), blk(tb + 16u), blk(tb + 17u)); let dz = abs(d.z);
          weight = area * dz * dz * dz * abs(dot(d, nrm)) / (zz * zz) / normaliser * blk(tr + 11u + band);
        } else {
          let cos4 = d.z * d.z * d.z * d.z;
          weight = area * cos4 / (zz * zz) / normaliser * blk(tr + 11u + band);
        }
        if (vig > 0.0) { weight *= max(1.0 - vig * hh * hh, 0.0); }
      }
      out = lensWorld(tr, r.p, r.d);
      out.w = bandWeight(band) * weight;
      traced = true;
    }
  }
  if (!traced) {
    // A sample the lens blocks still traces the chief ray (for the coverage of a transparent background) and weighs black.
    let c = lensChief(tr, x, y);
    if (c.ok) { out = lensWorld(tr, c.p, c.d); }
    else { out = LensRay(sc.eye.xyz, normalize(sc.forward.xyz * sc.optics.x + sc.right.xyz * sensorXY.x + sc.up.xyz * sensorXY.y), vec3f(0.0)); }
    out.w = vec3f(0.0);
  }
  return out;
}

// ---- the thin lens (optics/mod.rs)
fn turnAbout(w: vec3f, a: vec3f, s: f32, c: f32) -> vec3f { return w * c + cross(w, a) * s + a * (dot(a, w) * (1.0 - c)); }
/// Lens::thin_ray: the ray through the sensor point (x, y) (the shift in) and the point p of the unit pupil.
fn thinRay(th: u32, x: f32, y: f32, p: vec2f) -> LensRay {
  let dir = normalize(sc.forward.xyz * sc.optics.x + sc.right.xyz * x + sc.up.xyz * y);
  let radius = sc.eye.w;
  if (radius == 0.0) { return LensRay(sc.eye.xyz, dir, vec3f(1.0)); }
  let ts = blk(th + 2u); let tc = blk(th + 3u);
  if (ts == 0.0) {
    let focus = sc.eye.xyz + dir * (sc.optics.y / dot(dir, sc.forward.xyz));
    let o = sc.eye.xyz + (sc.right.xyz * p.x + sc.up.xyz * p.y) * radius;
    return LensRay(o, normalize(focus - o), vec3f(1.0));
  }
  let a = sc.right.xyz * blk(th + 5u) + sc.up.xyz * blk(th + 4u);
  let b = cross(sc.forward.xyz, a);
  let o = sc.eye.xyz + (turnAbout(sc.right.xyz, a, ts, tc) * p.x + turnAbout(sc.up.xyz, a, ts, tc) * p.y) * radius;
  let normal = normalize(sc.forward.xyz * sc.optics.x + b * (sc.optics.y * ts));
  let along = dot(dir, normal);
  let t = sc.optics.y * dot(sc.forward.xyz, normal) / along;
  if (along > 1e-6 && t > 0.0 && t < 1e12) { return LensRay(o, normalize(sc.eye.xyz + dir * t - o), vec3f(1.0)); }
  return LensRay(o, dir, vec3f(1.0));
}

/// The camera sample of a lens (Lens::sample_lens), before the filters.
fn lensSample(uv: vec2f, banded: bool, band: u32) -> LensRay {
  let bits = blku(1u);
  let th = blku(2u);
  let sensor = vec2f((uv.x - 0.5) * sc.right.w, (0.5 - uv.y) * sc.up.w);
  var xy = sensor + vec2f(blk(th), blk(th + 1u));
  if ((bits & 2u) != 0u) {
    let tr = blku(3u);
    let sq = blk(tr + 19u);
    let un = lensU();
    return tracedSample(tr, xy.x / select(1.0, sq, sq > 0.0), xy.y, band, un, blk(th + 7u), sensor);
  }
  if (sc.eye.w == 0.0) { return thinRay(th, xy.x, xy.y, vec2f(0.0)); }
  var p = pupilPoint(th + 12u, lensU());
  var weight = vec3f(1.0);
  let ca = blk(th + 6u); let swirl = blk(th + 7u); let cats = blk(th + 8u);
  if (swirl > 0.0 || cats > 0.0 || ca > 0.0) {
    var reference = blk(th + 10u);
    if (!(reference > 0.0)) { reference = 0.5 * sqrt(sc.right.w * sc.right.w + sc.up.w * sc.up.w); }
    let r = sqrt(xy.x * xy.x + xy.y * xy.y);
    let h = r / reference;
    var dir = vec2f(1.0, 0.0);
    if (r > 0.0) { dir = xy / r; }
    if (swirl > 0.0) {
      let k = swirl * h;
      let radial = (p.x * dir.x + p.y * dir.y) * max(1.0 - SWIRL_COMPRESS * k, 0.05);
      let tang = (p.y * dir.x - p.x * dir.y) * (1.0 + SWIRL_STRETCH * k);
      let s = sin(SWIRL_TURN * k); let c = cos(SWIRL_TURN * k);
      let q = vec2f(radial * dir.x - tang * dir.y, radial * dir.y + tang * dir.x);
      p = vec2f(c * q.x - s * q.y, s * q.x + c * q.y);
    }
    if (cats > 0.0) {
      let d = cats * h;
      let e = p + d * dir;
      if (dot(e, e) > 1.0) { weight = vec3f(0.0); }
    }
    if (ca > 0.0) {
      let scale = 1.0 + ca * CA_SCALE[band]; let shift = ca * CA_SHIFT[band] * h;
      p = p * scale + shift * dir;
      weight = weight * bandWeight(band);
    }
  }
  let sqz = blk(th + 9u);
  if (sqz != 1.0) { p.x /= sqz; }
  var r = thinRay(th, xy.x, xy.y, p);
  r.w = weight;
  return r;
}

// ---- the effect filters (optics/filters.rs, Filter::scatter)
fn tableAt(base: u32, u: f32) -> f32 {
  let f = u * 255.0;
  let i = min(u32(f), 254u);
  return lerp1(blk(base + i), blk(base + i + 1u), f - f32(i));
}
/// partition_point(v <= x) over a table of 256, clamped to 1..255 and less one, with the fraction in the cell (Inverse::locate).
fn tableLocate(base: u32, x: f32) -> vec2f {
  var lo = 0u; var hi = 256u;
  loop {
    if (lo >= hi) { break; }
    let mid = (lo + hi) / 2u;
    if (blk(base + mid) <= x) { lo = mid + 1u; } else { hi = mid; }
  }
  let i = clamp(lo, 1u, 255u) - 1u;
  let w = blk(base + i + 1u) - blk(base + i);
  var f = 0.0;
  if (w > 0.0) { f = clamp((x - blk(base + i)) / w, 0.0, 1.0); }
  return vec2f(f32(i), f);
}
/// One filter on a sample: the ray's direction and weight after it.
fn filterScatter(fb: u32, lr: LensRay) -> LensRay {
  let a = gnd(); let b = gnd(); let c = gnd(); let e = gnd();
  let s = blk(fb + 1u);
  if (a >= s) { return lr; }
  let second = blk(fb + 2u); let nl = blku(fb + 3u);
  let hasLine = blk(fb + 4u) > 0.5; let hasTail = blk(fb + 5u) > 0.5; let hasSpark = blk(fb + 6u) > 0.5;
  let core = vec3f(blk(fb + 7u), blk(fb + 8u), blk(fb + 9u)); let tinted = vec3f(blk(fb + 10u), blk(fb + 11u), blk(fb + 12u));
  let radial = fb + 16u;
  let tail = radial + 256u;
  let line = tail + select(0u, 256u, hasTail);
  let lines = line + select(0u, 256u, hasLine);
  let spark = lines + 16u;
  var delta = vec2f(0.0);
  var colour = core;
  if (hasLine && e < second) {
    let t = tableAt(line, b);
    let k = min(u32((e / second) * f32(nl)), nl - 1u);
    let cl = blk(lines + 2u * k); let sl = blk(lines + 2u * k + 1u);
    let across = 0.02 * DEG * (2.0 * c - 1.0);
    delta = vec2f(cl * t - sl * across, sl * t + cl * across);
    colour = tinted;
  } else if (hasSpark && e < second) {
    let want = (e / second) * blk(spark + 8192u + 4095u);
    var lo = 0u; var hi = 4096u;
    loop {
      if (lo >= hi) { break; }
      let mid = (lo + hi) / 2u;
      if (blk(spark + 8192u + mid) <= want) { lo = mid + 1u; } else { hi = mid; }
    }
    let j = min(lo, 4095u);
    let spread = 0.03 * DEG;
    delta = vec2f(blk(spark + 2u * j) + spread * (2.0 * b - 1.0), blk(spark + 2u * j + 1u) + spread * (2.0 * c - 1.0));
  } else {
    let r = tableAt(radial, b);
    let az = TAU * (a / s);
    delta = vec2f(cos(az) * r, sin(az) * r);
    if (hasTail) {
      let at = tableLocate(radial, r);
      let i = u32(at.x);
      let share = lerp1(blk(tail + i), blk(tail + i + 1u), at.y);
      colour = core + share * (tinted - core);
    }
  }
  return LensRay(lr.o, normalize(lr.d + sc.right.xyz * delta.x + sc.up.xyz * delta.y), lr.w * colour);
}

// ---- the front glass (optics/glass.rs, FrontGlass::cross)
struct Pane { kind: u32, o: vec3f, d: vec3f, w: f32, bent: bool }
fn gridCellOf(gb: u32, x: f32, y: f32) -> vec2i {
  let cols = i32(blk(gb + 3u)); let rows = i32(blk(gb + 4u));
  let col = floor((x - blk(gb + 1u)) / blk(gb)); let row = floor((y - blk(gb + 2u)) / blk(gb));
  let c = select(clamp(col, 0.0, f32(cols - 1)), 0.0, col != col);
  let r = select(clamp(row, 0.0, f32(rows - 1)), 0.0, row != row);
  return vec2i(i32(c), i32(r));
}
fn gridEnd(gb: u32) -> u32 { return gb + 6u + u32(blk(gb + 3u)) * u32(blk(gb + 4u)) + 1u + u32(blk(gb + 5u)); }
/// Whether a rectangle meets the grid (Grid::rect's early return).
fn gridMeets(gb: u32, x0: f32, y0: f32, x1: f32, y1: f32) -> bool {
  if (blk(gb + 5u) == 0.0) { return false; }
  let cell = blk(gb);
  return !(x1 < blk(gb + 1u) || y1 < blk(gb + 2u) || x0 > blk(gb + 1u) + cell * blk(gb + 3u) || y0 > blk(gb + 2u) + cell * blk(gb + 4u));
}
fn fresnelDielectric(cosIn: f32, eta: f32) -> f32 {
  let ci = clamp(cosIn, 0.0, 1.0);
  let s2 = (1.0 - ci * ci) / (eta * eta);
  if (s2 >= 1.0) { return 1.0; }
  let ct = sqrt(1.0 - s2);
  let rs = (ci - eta * ct) / (ci + eta * ct);
  let rp = (eta * ci - ct) / (eta * ci + ct);
  return 0.5 * (rs * rs + rp * rp);
}
/// traced.rs \`refract\` for the drops: false under total internal reflection.
fn refractDrop(d: vec3f, n: vec3f, eta: f32, out: ptr<function, vec3f>) -> bool {
  var nm = n; var cosI = -dot(d, nm);
  if (cosI < 0.0) { nm = -nm; cosI = -cosI; }
  let k = 1.0 - eta * eta * (1.0 - cosI * cosI);
  if (k < 0.0) { return false; }
  *out = d * eta + nm * (eta * cosI - sqrt(k));
  return true;
}
/// The ball of a drop: its radius and the height of its centre.
fn dropBall(a: f32, sinT: f32, cosT: f32) -> vec2f { let r = a / sinT; return vec2f(r, -r * cosT); }

fn crossPane(o0: vec3f, d0: vec3f) -> Pane {
  let pb = blku(5u);
  let distance = blk(pb); let half = blk(pb + 1u); let sinT = blk(pb + 2u); let cosT = blk(pb + 3u); let top = blk(pb + 4u);
  let ior = blk(pb + 6u); let opacity = blk(pb + 7u);
  let nd = blku(pb + 8u); let nm = blku(pb + 9u);
  let drops = pb + 16u; let motes = drops + 3u * nd;
  let dgb = motes + 3u * nm; let mgb = gridEnd(dgb);
  let fwd = sc.forward.xyz; let rgt = sc.right.xyz; let upv = sc.up.xyz;
  let centre = sc.eye.xyz + fwd * distance;
  let ov = o0 - centre;
  let o = vec3f(dot(ov, rgt), dot(ov, upv), dot(ov, fwd));
  let len = length(d0);
  let unchanged = Pane(0u, o0, d0, 1.0, false);
  if (!(len > 0.0)) { return unchanged; }
  let d = vec3f(dot(d0, rgt), dot(d0, upv), dot(d0, fwd)) * (1.0 / len);
  if (!(d.z > 0.0) || !(o.z < 0.0)) { return unchanged; }
  let tPane = -o.z / d.z;
  let at = vec2f(o.x + d.x * tPane, o.y + d.y * tPane);
  var weight = 1.0;
  if (nm > 0u && gridMeets(mgb, at.x, at.y, at.x, at.y)) {
    let cell = gridCellOf(mgb, at.x, at.y);
    let c = u32(cell.y) * u32(blk(mgb + 3u)) + u32(cell.x);
    let st = mgb + 6u; let items = st + u32(blk(mgb + 3u)) * u32(blk(mgb + 4u)) + 1u;
    for (var k = u32(blk(st + c)); k < u32(blk(st + c + 1u)); k++) {
      let m = motes + 3u * u32(blk(items + k));
      let dx = at.x - blk(m); let dy = at.y - blk(m + 1u); let r = blk(m + 2u);
      if (dx * dx + dy * dy <= r * r) { weight *= 1.0 - opacity; }
    }
  }
  if (weight <= 0.0) { return Pane(1u, o0, d0, 0.0, false); }
  var p = vec3f(at, 0.0); var dir = d; var bent = false;
  for (var crossed = 0u; crossed < 4u; crossed++) {
    // next_drop
    var best = -1; var bestT = 3.4e38; var bestBase = false;
    if (nd > 0u) {
      var tEnd = 4.0 * half;
      if (dir.z > 0.0) { tEnd = max((top - p.z) / dir.z, 0.0); }
      else if (dir.z < 0.0) { tEnd = max(-p.z / dir.z, 0.0); }
      tEnd = min(tEnd, 4.0 * half);
      let x1 = p.x + dir.x * tEnd; let y1 = p.y + dir.y * tEnd;
      var h0 = -3.4e38; var h1 = 3.4e38; var live = true;
      if (dir.z > 0.0) { h0 = -p.z / dir.z; } else if (dir.z < 0.0) { h1 = -p.z / dir.z; } else if (p.z < 0.0) { live = false; }
      let rx0 = min(p.x, x1); let ry0 = min(p.y, y1); let rx1 = max(p.x, x1); let ry1 = max(p.y, y1);
      if (live && gridMeets(dgb, rx0, ry0, rx1, ry1)) {
        let ca = gridCellOf(dgb, rx0, ry0); let cb = gridCellOf(dgb, rx1, ry1);
        let cols = u32(blk(dgb + 3u)); let st = dgb + 6u; let items = st + cols * u32(blk(dgb + 4u)) + 1u;
        for (var row = ca.y; row <= cb.y; row++) {
          for (var col = ca.x; col <= cb.x; col++) {
            let c = u32(row) * cols + u32(col);
            for (var k = u32(blk(st + c)); k < u32(blk(st + c + 1u)); k++) {
              let idx = u32(blk(items + k));
              let dr = drops + 3u * idx;
              let a = blk(dr + 2u);
              let ball = dropBall(a, sinT, cosT);
              let centreB = vec3f(blk(dr), blk(dr + 1u), ball.y);
              let f = p - centreB; let bq = dot(f, dir); let lq = f - dir * bq;
              let disc = ball.x * ball.x - dot(lq, lq);
              if (disc != disc || disc < 0.0) { continue; }
              let sq = sqrt(disc);
              let t0 = -bq - sq; let t1 = -bq + sq;
              let entry = max(t0, h0); let exit = min(t1, h1);
              if (entry != entry || entry >= exit || exit <= 0.0 || entry < -1e-6 * max(ball.x, 1.0)) { continue; }
              let base = h0 >= t0;
              let e = max(entry, 0.0);
              if (best < 0 || e < bestT) { best = i32(idx); bestT = e; bestBase = base; }
            }
          }
        }
      }
    }
    if (best < 0) { break; }
    bent = true;
    let dr = drops + 3u * u32(best);
    let ball = dropBall(blk(dr + 2u), sinT, cosT);
    let centreB = vec3f(blk(dr), blk(dr + 1u), ball.y);
    let entryP = p + dir * bestT;
    var into = vec3f(0.0);
    var okIn = false;
    if (bestBase) { okIn = refractDrop(dir, vec3f(0.0, 0.0, -1.0), 1.0 / ior, &into); }
    else {
      let n = (entryP - centreB) * (1.0 / ball.x);
      weight *= 1.0 - fresnelDielectric(-dot(dir, n), ior);
      okIn = refractDrop(dir, n, 1.0 / ior, &into);
    }
    if (!okIn) { return Pane(1u, o0, d0, 0.0, false); }
    dir = normalize(into); p = entryP;
    var leaves = false; var exitP = vec3f(0.0); var exitD = vec3f(0.0);
    for (var bounce = 0u; bounce <= 8u; bounce++) {
      let f = p - centreB; let bq = dot(f, dir); let lq = f - dir * bq;
      let disc = ball.x * ball.x - dot(lq, lq);
      var far = 0.0;
      if (!(disc != disc || disc < 0.0)) { far = max(-bq + sqrt(disc), 0.0); }
      var toBase = 3.4e38;
      if (dir.z < 0.0) { toBase = -p.z / dir.z; }
      if (toBase < far) {
        let sin2 = 1.0 - dir.z * dir.z;
        if (ior * ior * sin2 <= 1.0) { return Pane(1u, o0, d0, 0.0, false); }
        p = vec3f(p.x + dir.x * toBase, p.y + dir.y * toBase, 0.0);
        dir = vec3f(dir.x, dir.y, -dir.z);
        continue;
      }
      if (!(far < 3.4e38)) { return Pane(1u, o0, d0, 0.0, false); }
      let q = p + dir * far;
      let n = (q - centreB) * (1.0 / ball.x);
      let cosI = clamp(dot(dir, n), 0.0, 1.0);
      var t = vec3f(0.0);
      if (refractDrop(dir, n, ior, &t)) {
        weight *= 1.0 - fresnelDielectric(cosI, 1.0 / ior);
        exitP = q + n * (1e-4 * max(ball.x, 1e-2)); exitD = normalize(t);
        leaves = true;
        break;
      }
      dir = normalize(dir - n * (2.0 * dot(dir, n)));
      p = q;
    }
    if (!leaves) { return Pane(1u, o0, d0, 0.0, false); }
    p = exitP; dir = exitD;
  }
  if (!bent) {
    if (weight >= 1.0) { return unchanged; }
    return Pane(2u, o0, d0, weight, false);
  }
  if (dir.z <= 0.0) { return Pane(1u, o0, d0, 0.0, false); }
  let oo = centre + rgt * p.x + upv * p.y + fwd * p.z;
  return Pane(2u, oo, normalize(rgt * dir.x + upv * dir.y + fwd * dir.z), weight, true);
}
`;
