// G13: the caustics on the card (rt-core caustics.rs, and integrator/mod.rs where the camera path gathers the photons). The engine traces one pass of
// photons for each sample index and gathers them in that sample's paths (stochastic progressive photon mapping, in the probabilistic form of Knaus and
// Zwicker): so does the card. `photonClear` empties the grids' counts, `photonTrace` leaves each photon from its light, through the parts that focus
// light, to the first surface that does not, keeps it and counts it in its bucket, `photonScan` turns the counts into where each bucket starts and
// `photonSort` puts every photon in its bucket's place (a counting sort), and `main` (wgsl.ts) gathers them at every such surface its paths reach.
// G15: the card holds the maps of several passes at once (`job.maps` slots from the pass `job.mapBase`, of `job.room` it has room for): one dispatch
// traces the photons of all of them (photon i of slot k is photon i of pass mapBase + k, from the same stream of random numbers as alone) and one
// gathers several samples of every pixel, each in its own pass's map. G13's grid was a linked list a bucket: a gather chased it one dependent read at a
// time, and the few pixels at a bright focus (thousands of photons each) kept the card waiting while the rest of it was idle; a bucket's photons are
// now side by side, the places alone first (a vec4 each: where it landed, how many parts it crossed and whether on the catcher) and the rest only for
// the photons within the radius.
// In the sums' buffer after the pixels': the photons as traced (4 vec4 each: where it landed and its bucket, where it came from and its code, its
// flux and group, the surface's normal), then the sorted places, then the sorted rest (3 vec4: the way it came and its group, its flux, the normal),
// slot after slot. In the variance's buffer after the pixels', a slot's buckets' starts (one more: the end) and their cursors.
//
// Written to be pasted in the shader's template (no backticks, no dollar braces), with the surfaces' record size the one it was made for.

export const wgslCaustics = (S: number): string => /* wgsl */ `
// ---------------------------------------------------------------- G13: caustics (caustics.rs)
// What the tables hold of the scene's caustics, from sc.caus.x: its header (the spheres and the sources, the scene's sphere, the most parts a photon crosses, where the radii are and how many), the spheres (centre, radius), the sources (kind, light, the cumulative share of the selection, its own share), the radii.
fn cT(k: u32) -> f32 { return tables[u32(sc.caus.x) + k]; }
const C_SPHERES = 12u;
const C_SOURCES = 76u;
/// The most spheres photons are aimed at (caustics.rs MAX_SPHERES).
const C_MAX = 16u;
fn pixelCount() -> u32 { return u32(sc.size.z) * u32(sc.size.w); }
/// The sample the paths being traced are of: the pass whose map they gather.
var<private> causIter: u32;
/// G14: the light group of the light the photon being traced came from (told, with the photon, to the passes of the light groups).
var<private> photonGroup: u32;
/// caustics.rs radius: the gather radius of a pass (mm); the table's end goes on as the sixth root of the pass (r2 falls as k^(alpha - 1)).
fn radiusOf(it: u32) -> f32 {
  let n = u32(cT(8u)); let at = u32(cT(7u));
  if (it < n) { return cT(at + it); }
  return cT(at + n - 1u) * pow(f32(n - 1u) / f32(it), 0.16666667);
}
fn cellOf(p: vec3f, inv: f32) -> vec3i { return vec3i(clamp(floor(p * inv), vec3f(-1.0e9), vec3f(1.0e9))); }
fn bucketOf(c: vec3i, mask: u32) -> u32 { return ((bitcast<u32>(c.x) * 73856093u) ^ (bitcast<u32>(c.y) * 19349663u) ^ (bitcast<u32>(c.z) * 83492791u)) & mask; }
/// The photons as traced: the pixels' end of the sums' buffer (i counts across the slots: photon j of slot k is k * photons + j).
fn photonAt(i: u32) -> u32 { return pixelCount() + i * 4u; }
/// G15: the sorted photons' places and the rest of them (i: slot k's j-th is k * photons + j).
fn sortedAt(i: u32) -> u32 { return pixelCount() + job.room * u32(sc.caus.y) * 4u + i; }
fn restAt(i: u32) -> u32 { return pixelCount() + job.room * u32(sc.caus.y) * 5u + i * 3u; }
/// G15: where the counts (then the starts, and the end) of a slot's buckets are, in the variance's buffer after the pixels'; their cursors follow.
fn startsAt(slot: u32) -> u32 { return pixelCount() + slot * (2u * u32(sc.caus.z) + 1u); }
fn cursorsAt(slot: u32) -> u32 { return startsAt(slot) + u32(sc.caus.z) + 1u; }
/// G15: the slot that holds the map of pass it (the dispatch's maps start at job.mapBase).
fn slotOf(it: u32) -> u32 { return min(it - job.mapBase, max(job.maps, 1u) - 1u); }
/// G15: the slot and the pass of the photon being traced.
var<private> photonSlot: u32;
var<private> photonIter: u32;

fn usphere(u: vec2f) -> vec3f { let z = 1.0 - 2.0 * u.x; let r = sqrt(max(0.0, 1.0 - z * z)); return vec3f(r * cos(TAU * u.y), r * sin(TAU * u.y), z); }
/// caustics.rs cone_one_minus_cos.
fn coneOmc(r: f32, d: f32) -> f32 { let sin2 = (r * r) / (d * d); return sin2 / (1.0 + sqrt(max(0.0, 1.0 - sin2))); }

var<private> cAxis: array<vec3f, 16>;
var<private> cOmc: array<f32, 16>;
var<private> cShare: array<f32, 16>;
/// caustics.rs sample_towards: a direction from x towards the spheres and its density per steradian under the mixture of every sphere's cone (xyz, w; w 0: none). n: the side a one-sided light shines to.
fn sampleTowards(x: vec3f, oneSided: bool, n: vec3f, uPick: f32, u: vec2f) -> vec4f {
  let count = min(u32(cT(0u)), C_MAX);
  var total = 0.0;
  for (var i = 0u; i < count; i++) {
    let sph = vec4f(cT(C_SPHERES + i * 4u), cT(C_SPHERES + i * 4u + 1u), cT(C_SPHERES + i * 4u + 2u), cT(C_SPHERES + i * 4u + 3u));
    let d = sph.xyz - x; let dist = length(d);
    var axis = vec3f(0.0, 0.0, 1.0);
    if (dist > 0.0) { axis = d / dist; }
    var omc = 0.0; var omega = PI;
    if (!(dist <= sph.w)) { omc = coneOmc(sph.w, dist); omega = TAU * omc; }
    let facing = select(1.0, 0.05 + max(dot(n, axis), 0.0), oneSided);
    cAxis[i] = axis; cOmc[i] = omc; cShare[i] = omega * facing; total += omega * facing;
  }
  if (!(total > 0.0 && total < FAR)) { return vec4f(0.0); }
  var acc = 0.0; var k = count - 1u;
  for (var i = 0u; i < count; i++) { cShare[i] = cShare[i] / total; acc += cShare[i]; if (acc > uPick) { k = i; break; } }
  var dir: vec3f;
  if (cOmc[k] > 0.0) { dir = normalize(basis(cAxis[k]) * cone(u, cOmc[k])); }
  else if (oneSided) { dir = normalize(basis(n) * cosine(u)); }
  else { dir = usphere(u); }
  var pdf = 0.0;
  for (var i = 0u; i < count; i++) {
    let p = cShare[i];
    if (!(p > 0.0)) { continue; }
    if (cOmc[i] > 0.0) { if (1.0 - dot(dir, cAxis[i]) <= cOmc[i]) { pdf += p / (TAU * cOmc[i]); } }
    else { pdf += p * select(0.25 / PI, max(dot(dir, n), 0.0) / PI, oneSided); }
  }
  if (!(pdf > 0.0 && pdf < FAR)) { return vec4f(0.0); }
  return vec4f(dir, pdf);
}

var<private> photonLight: u32;
/// G15: the point light or spot (its index + 1; 0: none) whose mask the photon takes where it meets its first caster.
var<private> photonMask: u32;
struct Emitted { o: vec3f, d: vec3f, power: vec3f, ok: bool }
/// caustics.rs emit: a light chosen by the flux it sends at the spheres, a point on it, a direction inside the cone of one sphere; the flux (W) divides by the density of all of it.
fn emitPhoton() -> Emitted {
  var e = Emitted(vec3f(0.0), vec3f(0.0), vec3f(0.0), false);
  let ns = u32(cT(1u));
  let us = rnd();
  var lo = 0u; var hi = ns;
  while (lo < hi) { let m = (lo + hi) / 2u; if (cT(C_SOURCES + m * 4u + 2u) <= us) { lo = m + 1u; } else { hi = m; } }
  let j = min(lo, ns - 1u);
  let pl = cT(C_SOURCES + j * 4u + 3u);
  if (!(pl > 0.0)) { return e; }
  let uPoint = rnd2(); let uPick = rnd(); let uDir = rnd2();
  let kind = u32(cT(C_SOURCES + j * 4u)); let li = u32(cT(C_SOURCES + j * 4u + 1u));
  photonLight = li; photonMask = 0u;
  let count = sc.caus.y;
  if (kind == 3u) {
    // G15 (caustics.rs Source::Sphere): a point leaves its centre with its intensity, a sphere its surface with its radiance on the side it faces.
    let centre = L(li, 1u);
    photonMask = li + 1u;
    if (centre.w > 0.0) {
      let nrm = usphere(uPoint);
      let x = centre.xyz + nrm * centre.w;
      let sd = sampleTowards(x, true, nrm, uPick, uDir);
      if (!(sd.w > 0.0)) { return e; }
      let cs = dot(sd.xyz, nrm);
      if (!(cs > 0.0)) { return e; }
      let area = 4.0 * PI * centre.w * centre.w * 1.0e-6;
      e.power = L(li, 5u).xyz * (cs * area / (sd.w * pl * count));
      e.o = lift(x, nrm); e.d = sd.xyz; e.ok = true;
      return e;
    }
    let sd = sampleTowards(centre.xyz, false, vec3f(0.0), uPick, uDir);
    if (!(sd.w > 0.0)) { return e; }
    e.power = L(li, 6u).xyz * (1.0 / (sd.w * pl * count));
    e.o = centre.xyz; e.d = sd.xyz; e.ok = true;
    return e;
  }
  if (kind == 0u) {
    let centre = L(li, 1u);
    var p = (2.0 * uPoint - 1.0) * vec2f(centre.w, L(li, 2u).w);
    if (L(li, 0u).x == 1.0) { p = disk(uPoint) * centre.w; }
    let x = centre.xyz + L(li, 2u).xyz * p.x + L(li, 3u).xyz * p.y;
    let z = L(li, 4u).xyz;
    let sd = sampleTowards(x, true, z, uPick, uDir);
    if (!(sd.w > 0.0)) { return e; }
    let cs = dot(sd.xyz, z);
    if (!(cs > 0.0)) { return e; }
    let area = L(li, 3u).w * 1.0e-6;
    e.power = L(li, 5u).xyz * spread(cs, L(li, 4u).w) * (cs * area / (sd.w * pl * count));
    e.o = x; e.d = sd.xyz; e.ok = true;
    return e;
  }
  if (kind == 2u) {
    let range = L(li, 7u); let first = u32(range.x); let tn = u32(range.y);
    var a = 0u; var b = tn;
    while (a < b) { let m = (a + b) / 2u; if (surfaces[first + 3u * m].w <= uPoint.x) { a = m + 1u; } else { b = m; } }
    let k = min(a, tn - 1u);
    let begin = select(surfaces[first + 3u * (k - 1u)].w, 0.0, k == 0u);
    let width = surfaces[first + 3u * k].w - begin;
    let rest = select(0.0, clamp((uPoint.x - begin) / width, 0.0, 0.99999994), width > 0.0);
    let c0 = surfaces[first + 3u * k].xyz; let c1 = surfaces[first + 3u * k + 1u].xyz; let c2 = surfaces[first + 3u * k + 2u].xyz;
    let s = sqrt(rest);
    let x = c0 * (1.0 - s) + c1 * (s * (1.0 - uPoint.y)) + c2 * (s * uPoint.y);
    let normal = normalize(cross(c1 - c0, c2 - c0));
    let sd = sampleTowards(x, false, vec3f(0.0), uPick, uDir);
    if (!(sd.w > 0.0)) { return e; }
    let facing = dot(sd.xyz, normal); let cs = abs(facing);
    if (!(cs > 0.0)) { return e; }
    let area = L(li, 3u).w * 1.0e-6;
    e.power = L(li, 5u).xyz * (cs * area / (sd.w * pl * count));
    e.o = lift(x, select(-normal, normal, facing > 0.0)); e.d = sd.xyz; e.ok = true;
    return e;
  }
  // A sun: along its direction (inside its disc) from discs that cover the spheres, on a plane beyond the scene.
  let sun = L(li, 7u); let toSun = L(li, 4u).xyz;
  let delta = sun.w > 0.5;
  var travel = -toSun; var cs = 1.0; var pdfDir = 1.0;
  if (!delta) {
    let local = cone(uDir, sun.y);
    travel = -normalize(mat3x3f(L(li, 2u).xyz, L(li, 3u).xyz, L(li, 4u).xyz) * local);
    cs = local.z; pdfDir = 1.0 / sun.z;
  }
  let centre = vec3f(cT(2u), cT(3u), cT(4u)); let sr = cT(5u);
  let plane = centre + toSun * (2.0 * sr);
  var tilt = 0.0;
  if (!delta) { tilt = sqrt(max(0.0, 2.0 * sun.y - sun.y * sun.y)) * 4.0 * sr; }
  let count2 = min(u32(cT(0u)), C_MAX);
  var total = 0.0;
  for (var i = 0u; i < count2; i++) { let r = cT(C_SPHERES + i * 4u + 3u) + tilt; total += PI * r * r; }
  if (!(total > 0.0)) { return e; }
  var acc = 0.0; var pickK = count2 - 1u;
  for (var i = 0u; i < count2; i++) { let r = cT(C_SPHERES + i * 4u + 3u) + tilt; acc += PI * r * r / total; if (acc > uPick) { pickK = i; break; } }
  let fr = basis(toSun);
  let dk = disk(uPoint);
  let ck = vec3f(cT(C_SPHERES + pickK * 4u), cT(C_SPHERES + pickK * 4u + 1u), cT(C_SPHERES + pickK * 4u + 2u));
  let rk = cT(C_SPHERES + pickK * 4u + 3u) + tilt;
  let x = (ck - toSun * dot(ck - plane, toSun)) + fr[0] * (dk.x * rk) + fr[1] * (dk.y * rk);
  var pdfArea = 0.0;
  for (var i = 0u; i < count2; i++) {
    let ci = vec3f(cT(C_SPHERES + i * 4u), cT(C_SPHERES + i * 4u + 1u), cT(C_SPHERES + i * 4u + 2u));
    let ri = cT(C_SPHERES + i * 4u + 3u) + tilt;
    let pc = ci - toSun * dot(ci - plane, toSun);
    if (dot(x - pc, x - pc) <= ri * ri) { pdfArea += (PI * ri * ri / total) / (PI * ri * ri * 1.0e-6); }
  }
  if (!(pdfArea > 0.0)) { return e; }
  e.power = L(li, 5u).xyz * (cs / (pdfArea * pdfDir * pl * count));
  e.o = x; e.d = travel; e.ok = true;
  return e;
}

/// A photon that reached a surface that does not focus light: kept with its bucket, and counted in it.
fn storePhoton(index: u32, pos: vec3f, wi: vec3f, power: vec3f, n: vec3f, bounces: u32, onCatcher: bool) {
  let r = radiusOf(photonIter);
  let bucket = bucketOf(cellOf(pos, 0.5 / r), u32(sc.caus.z) - 1u);
  atomicAdd(&lum2[startsAt(photonSlot) + bucket], 1u);
  let at = photonAt(index);
  sums[at] = vec4f(pos, f32(bucket));
  sums[at + 1u] = vec4f(wi, f32(bounces) + select(0.0, 1024.0, onCatcher));
  sums[at + 2u] = vec4f(power, f32(photonGroup));
  sums[at + 3u] = vec4f(n, 0.0);
}

/// caustics.rs trace_photon.
fn tracePhoton(index: u32) {
  let ph = emitPhoton();
  photonGroup = u32(L(photonLight, 8u).z);
  if (!ph.ok) { return; }
  var o = ph.o; var d = ph.d; var power = ph.power;
  if (!(peak(power) > 0.0 && finite(power))) { return; }
  let maxBounces = u32(cT(6u));
  var throughput = 1.0; var bounces = 0u; var cutouts = 0u;
  var inside = vec3f(0.0); var lambda0 = 0.0;
  for (var turn = 0u; turn < maxBounces + 128u; turn++) {
    let h = traceKind(o, d, FAR, false, KIND_SECONDARY);
    var tf = FAR;
    // The floor, visible or a shadow catcher: photons land on both.
    if (sc.floor.x > 0.5 && d.z != 0.0) { let t = (sc.floor.y - o.z) / d.z; if (t > EPS) { tf = t; } }
    let near = min(h.t, tf);
    if (GLASS && near < FAR) { power *= exp(-inside * near); }
    if (near >= FAR) { return; }
    if (tf < h.t) {
      if (bounces > 0u) {
        let p = o + d * tf;
        storePhoton(index, vec3f(p.x, p.y, sc.floor.y), -d, power, vec3f(0.0, 0.0, select(-1.0, 1.0, d.z < 0.0)), bounces, sc.floor.x == 2.0);
      }
      return;
    }
    let t = hitTri(h, o, d); let id = u32(t.p0.w);
    let b = vec3f(1.0 - h.b.x - h.b.y, h.b);
    let hit = t.p0.xyz * b.x + t.p1.xyz * b.y + t.p2.xyz * b.z;
    let wound = cross(t.p1.xyz - t.p0.xyz, t.p2.xyz - t.p0.xyz);
    var ng = normalize(wound);
    if (dot(ng, d) > 0.0) { ng = -ng; }
    var ns = ng; var x = hit; var outside = true;
    if (GLASS) { outside = dot(wound, d) * surfaces[id * ${S}u + 20u].y < 0.0; }
    if (t.n0.w > 0.5) {
      let n = t.n0.xyz * b.x + t.n1.xyz * b.y + t.n2.xyz * b.z;
      if (dot(n, n) > 1e-12) {
        ns = normalize(n); if (dot(ns, ng) < 0.0) { ns = -ns; } if (dot(ns, d) >= -1e-4) { ns = ng; }
        let side = select(1.0, -1.0, dot(n, ng) < 0.0);
        let n0 = normalize(t.n0.xyz) * side; let n1 = normalize(t.n1.xyz) * side; let n2 = normalize(t.n2.xyz) * side;
        x -= n0 * (min(0.0, dot(hit - t.p0.xyz, n0)) * b.x) + n1 * (min(0.0, dot(hit - t.p1.xyz, n1)) * b.y) + n2 * (min(0.0, dot(hit - t.p2.xyz, n2)) * b.z);
      }
    }
    let block = u32(surfaces[id * ${S}u + 11u].w);
    var m: Mat;
    if (block > 0u) { m = matAt(block); }
    if (EMIT) { if (surfaces[id * ${S}u + 19u].w > -1.5) { return; } }
    if (PASSABLE && block > 0u && m.opacity < 1.0 && cutouts < 64u) {
      cutouts++;
      if (rnd() >= max(m.opacity, 0.0)) { o = lift(hit, -ng); continue; }
    }
    let caster = surfaces[id * ${S}u + 24u].w > 0.5;
    // G15: a spot's cone (an IES light's profile) where the photon meets its first caster, as next-event estimation from there sees it.
    if (caster && photonMask > 0u) {
      power *= spotMask(photonMask - 1u, hit); photonMask = 0u;
      if (!(peak(power) > 0.0)) { return; }
    }
    var s = load(id);
    if (GLASS && block > 0u && m.transmission > 0.0) {
      let solid = m.transmission > 0.0 && m.thin < 0.5 && m.ior >= 1.0001 && (m.glass > 0.5 || m.metallic < 1.0);
      if (m.abbe > 0.0 && solid) {
        // The first dispersive glass gives the photon its channel and its wavelength (dispersion.rs).
        if (lambda0 == 0.0) {
          let v = min(rnd() * 3.0, 2.9999998); let c = u32(v);
          let band = select(select(vec2f(400.0, 490.0), vec2f(490.0, 580.0), c == 1u), vec2f(580.0, 700.0), c == 0u);
          lambda0 = mix(band.x, band.y, v - f32(c)); power *= 3.0 * axisOf(c);
        }
        let bb = (m.ior - 1.0) / (m.abbe * (1.0 / (486.1 * 486.1) - 1.0 / (656.3 * 656.3)));
        m.ior = max(1.0, m.ior - bb / (587.6 * 587.6) + bb / (lambda0 * lambda0));
      }
      s = principled(m, s, outside);
    }
    if (!caster) {
      if (bounces > 0u) { storePhoton(index, hit, -d, power, ng, bounces, false); }
      // A receiver ends the photon, unless it goes straight through a thin wall.
      if (!(GLASS && s.thin > 0.5)) { return; }
    } else if (bounces >= maxBounces) { return; }
    // The shading normal, terminator point and edge bevel the camera paths use.
    let bent = bend(id, t, hit, wound, d, Bent(x, ns, ng), 1.0);
    x = bent.point; ns = bent.normal; ng = bent.geometric;
    var f = basis(ns);
    if (s.tangent > 0.5) {
      var g = cross(s.axis, x - s.centre); g -= ns * dot(ns, g);
      if (dot(g, g) <= 1e-12) { g = s.xAxis - ns * dot(ns, s.xAxis); }
      if (dot(g, g) > 1e-12) { g = normalize(g); f = mat3x3f(g, cross(ns, g), ns); }
    }
    let wo = -d * f;
    if (wo.z <= 0.0) { return; }
    let w = chances(s, wo);
    let l = scatter(s, wo, w, rnd2());
    if (select(l.z <= 0.0, l.z == 0.0, GLASS)) { return; }
    let straightWay = GLASS && l.z < 0.0 && s.thin > 0.5;
    var wi = d; var weight = vec3f(1.0);
    if (straightWay) {
      m.film = s.film;
      weight = straight(m, wo.z) / (w.w * (1.0 - reflectChance(s, wo, 1.0)));
      if (dot(wi, ng) >= 0.0) { return; }
    } else {
      if (!caster) { return; }
      let e = respond(s, wo, l, w, false);
      if (!(e.pdf > 0.0 && e.pdf < FAR)) { return; }
      wi = normalize(f * l);
      if (dot(wi, ng) * l.z <= 0.0) { return; }
      weight = e.f * (abs(l.z) / e.pdf);
      // Flux, not radiance: no 1/eta^2 across the interface; and Veach's correction of the shading normal (1997, 5.19).
      if (l.z < 0.0) { weight *= s.eta * s.eta; }
      let num = abs(dot(-d, ns)) * abs(dot(wi, ng)); let den = abs(dot(-d, ng)) * abs(dot(wi, ns));
      if (den > 0.0) { weight *= min(num / den, 10.0); }
      bounces++;
    }
    power *= weight;
    throughput *= peak(weight);
    if (bounces >= 3u) {
      let survive = clamp(throughput, 0.05, 1.0);
      if (rnd() >= survive) { return; }
      power /= survive; throughput /= survive;
    }
    if (!(peak(power) > 0.0 && finite(power))) { return; }
    if (l.z < 0.0) {
      o = lift(hit, -ng);
      if (!straightWay) { inside = select(vec3f(0.0), m.sigma, outside); }
    } else { o = lift(x, ng); }
    d = wi;
  }
}

/// The grids of the dispatch's passes, emptied (their counts).
@compute @workgroup_size(64)
fn photonClear(@builtin(global_invocation_id) g: vec3u, @builtin(num_workgroups) groups: vec3u) {
  if (!CAUSTICS) { return; }
  let i = g.y * groups.x * 64u + g.x;
  if (i >= (2u * u32(sc.caus.z) + 1u) * max(job.maps, 1u)) { return; }
  atomicStore(&lum2[pixelCount() + i], 0u);
}

/// G15: a slot's counts into where each bucket starts (and its cursor), and the end after the last: a workgroup a slot, each thread a run of buckets.
var<workgroup> scanPart: array<u32, 256>;
@compute @workgroup_size(256)
fn photonScan(@builtin(local_invocation_id) lid: vec3u, @builtin(workgroup_id) wg: vec3u) {
  if (!CAUSTICS) { return; }
  let slot = wg.x;
  let buckets = u32(sc.caus.z);
  let run = (buckets + 255u) / 256u;
  let first = min(lid.x * run, buckets); let last = min(first + run, buckets);
  let at = startsAt(slot);
  var own = 0u;
  for (var b = first; b < last; b++) { own += atomicLoad(&lum2[at + b]); }
  scanPart[lid.x] = own;
  workgroupBarrier();
  // Hillis and Steele, inclusive.
  for (var step = 1u; step < 256u; step *= 2u) {
    var add = 0u;
    if (lid.x >= step) { add = scanPart[lid.x - step]; }
    workgroupBarrier();
    scanPart[lid.x] += add;
    workgroupBarrier();
  }
  var start = scanPart[lid.x] - own;
  for (var b = first; b < last; b++) {
    let c = atomicLoad(&lum2[at + b]);
    atomicStore(&lum2[at + b], start);
    atomicStore(&lum2[at + buckets + 1u + b], start);
    start += c;
  }
  if (lid.x == 255u) { atomicStore(&lum2[at + buckets], scanPart[255]); }
}

/// G15: every kept photon of the dispatch's passes into its bucket's place: its place and code, then the rest.
@compute @workgroup_size(64)
fn photonSort(@builtin(global_invocation_id) g: vec3u, @builtin(num_workgroups) groups: vec3u) {
  if (!CAUSTICS) { return; }
  let index = g.y * groups.x * 64u + g.x;
  let n = u32(sc.caus.y);
  if (index >= n * max(job.maps, 1u)) { return; }
  let at = photonAt(index);
  let a = sums[at];
  if (a.w < 0.0) { return; }
  let slot = index / n;
  let place = slot * n + atomicAdd(&lum2[cursorsAt(slot) + u32(a.w)], 1u);
  let b = sums[at + 1u];
  sums[sortedAt(place)] = vec4f(a.xyz, b.w);
  let r = restAt(place);
  sums[r] = vec4f(b.xyz, sums[at + 2u].w);
  sums[r + 1u] = vec4f(sums[at + 2u].xyz, 0.0);
  sums[r + 2u] = sums[at + 3u];
}

/// The photons of the dispatch's passes: photon i of slot k is photon i of the pass job.mapBase + k, from its own stream of random numbers.
@compute @workgroup_size(64)
fn photonTrace(@builtin(global_invocation_id) g: vec3u, @builtin(num_workgroups) groups: vec3u) {
  if (!CAUSTICS) { return; }
  let index = g.y * groups.x * 64u + g.x;
  let n = u32(sc.caus.y);
  if (index >= n * max(job.maps, 1u)) { return; }
  photonSlot = index / n; photonIter = job.mapBase + photonSlot;
  let own = index - photonSlot * n;
  lightsAt = u32(sc.cone.w);
  rng = mix32(own ^ mix32(photonIter ^ mix32(job.seed ^ 0x0e5b0001u)));
  // Not kept until it lands (the buffer holds the photons of the passes before).
  sums[photonAt(index)] = vec4f(0.0, 0.0, 0.0, -1.0);
  tracePhoton(index);
}

/// caustics.rs gather_telling: the radiance the photons around point send along wo: those within the radius of the pass that crossed at most budget parts, on the catcher's plane or off it, on a surface facing as side does (within 60 degrees), each by the surface's f for the way it came and its flux, by the kernel 2 (1 - d2 / r2) / (pi r2). exitAlbedo: a medium's exit vertex, whose lobe is the Lambertian one that transmits.
fn gatherPhotons(point: vec3f, side: vec3f, budget: u32, onCatcher: bool, s: Surface, wo: vec3f, f: mat3x3f, exitAlbedo: f32) -> vec3f {
  var sum = vec3f(0.0);
  let r = radiusOf(causIter);
  let invCell = 0.5 / r; let invR2 = 1.0 / (r * r);
  let rm = r * 1.0e-3; let norm = 2.0 / (PI * rm * rm);
  let mask = u32(sc.caus.z) - 1u;
  let slot = slotOf(causIter);
  let starts = startsAt(slot); let base = slot * u32(sc.caus.y);
  let lo = cellOf(point - vec3f(r), invCell); let hi = cellOf(point + vec3f(r), invCell);
  for (var cz = lo.z; cz <= min(hi.z, lo.z + 1); cz++) {
    for (var cy = lo.y; cy <= min(hi.y, lo.y + 1); cy++) {
      for (var cx = lo.x; cx <= min(hi.x, lo.x + 1); cx++) {
        let cell = vec3i(cx, cy, cz);
        let bucket = bucketOf(cell, mask);
        let end = atomicLoad(&lum2[starts + bucket + 1u]);
        for (var i = atomicLoad(&lum2[starts + bucket]); i < end; i++) {
          // The place first: most photons of the cells visited are outside the radius.
          let a = sums[sortedAt(base + i)];
          let q = a.xyz - point;
          let d2 = dot(q, q) * invR2;
          if (d2 >= 1.0) { continue; }
          let code = u32(a.w); let crossed = code & 1023u; let onPlane = code >= 1024u;
          if (crossed > budget || onPlane != onCatcher || any(cellOf(a.xyz, invCell) != cell)) { continue; }
          let rest = restAt(base + i);
          let nrm = sums[rest + 2u].xyz;
          if (dot(nrm, side) < 0.5) { continue; }
          let b = sums[rest];
          let k = norm * (1.0 - d2);
          var fv = vec3f(0.0);
          if (onCatcher) { fv = vec3f(select(0.0, 1.0 / PI, dot(b.xyz, side) > 0.0)); }
          else if (exitAlbedo > 0.0) { fv = vec3f(select(0.0, exitAlbedo / PI, (b.xyz * f).z < 0.0)); }
          else { fv = respond(s, wo, b.xyz * f, vec4f(0.0), false).f; }
          if (peak(fv) > 0.0) { let part = fv * sums[rest + 1u].xyz * k; sum += part; tellPart(u32(b.w), part); }
        }
      }
    }
  }
  return sum;
}
`;
