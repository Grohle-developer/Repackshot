// S5: the ambient volumes (haze, light shafts, ground fog) in the GPU tracer's shader (wgsl.ts includes it): rt-core's
// integrator/volume.rs, function by function. Delta tracking for the free flight (the volume's own majorant, chunked for the fog),
// ratio tracking for the shadow rays of a scattering vertex and of the surfaces, the Henyey-Greenstein phase function of the solids'
// media (G9, `phaseHG`, `phaseSample`). The numbers are in the tables: where they start is `sc.vol.x` (0: none), how many volumes
// `sc.vol.y`; 16 floats each (scene.ts `volumeBlock`):
//   0 kind (0 uniform, 1 ground fog)  1 g  2 extinction per mm  3 the fog's floor
//   4..6 the box's minimum  7 the fog's scale height  8..10 its maximum  12..14 the albedo

export const wgslVolumes = (): string => /* wgsl */ `
// ---------------------------------------------------------------- S5: the ambient volumes (integrator/volume.rs)
const VOLUME_STEPS = 256u;
/// Where the last real collision of \`volFlight\` was, and what it scattered with.
var<private> evT: f32;
var<private> evAlbedo: vec3f;
var<private> evG: f32;
fn vtab(k: u32, i: u32) -> f32 { return tables[u32(sc.vol.x) + k * 16u + i]; }
fn volMin(k: u32) -> vec3f { return vec3f(vtab(k, 4u), vtab(k, 5u), vtab(k, 6u)); }
fn volMax(k: u32) -> vec3f { return vec3f(vtab(k, 8u), vtab(k, 9u), vtab(k, 10u)); }
/// \`Volume::density\`.
fn volDensity(k: u32, p: vec3f) -> f32 {
  let sigma = vtab(k, 2u);
  if (vtab(k, 0u) > 0.5) {
    let base = vtab(k, 3u);
    if (p.z < base) { return 0.0; }
    return sigma * exp(-(p.z - base) / vtab(k, 7u));
  }
  return sigma;
}
/// \`Volume::clip\`: the part of the ray inside the box within [lo, hi] (empty when y <= x).
fn volClip(k: u32, o: vec3f, d: vec3f, lo: f32, hi: f32) -> vec2f {
  var a = lo; var b = hi;
  let mn = volMin(k); let mx = volMax(k);
  for (var i = 0u; i < 3u; i++) {
    let oi = o[i]; let di = d[i];
    if (abs(di) < 1e-12) { if (oi < mn[i] || oi > mx[i]) { return vec2f(1.0, 0.0); } }
    else {
      let inv = 1.0 / di; let t0 = (mn[i] - oi) * inv; let t1 = (mx[i] - oi) * inv;
      a = max(a, min(t0, t1)); b = min(b, max(t0, t1));
    }
  }
  return vec2f(a, b);
}
/// \`Volume::chunk\`: where the chunk that starts at t ends (the fog's density changes by a factor e at most inside one), and its majorant.
fn volChunk(k: u32, o: vec3f, d: vec3f, t: f32, hi: f32) -> vec2f {
  let sigma = vtab(k, 2u);
  if (vtab(k, 0u) < 0.5) { return vec2f(hi, sigma); }
  let height = vtab(k, 7u); let base = vtab(k, 3u);
  var end = hi;
  if (abs(d.z) > 1e-9) { end = min(hi, t + height / abs(d.z)); }
  let z0 = o.z + d.z * t; let z1 = o.z + d.z * end;
  if (max(z0, z1) < base) { return vec2f(end, 0.0); }
  return vec2f(end, sigma * exp(-(max(min(z0, z1), base) - base) / height));
}
/// \`Volume::collide\`: delta tracking, the first real collision of the ray within [lo, hi] (below 0: none).
fn volCollide(k: u32, o: vec3f, d: vec3f, lo: f32, hi: f32) -> f32 {
  let c = volClip(k, o, d, lo, hi);
  var t = c.x; let h = c.y;
  var steps = 0u;
  for (var chunks = 0u; chunks < 512u; chunks++) {
    if (!(t < h)) { break; }
    let ch = volChunk(k, o, d, t, h);
    if (ch.y > 0.0) {
      for (var s = 0u; s < VOLUME_STEPS; s++) {
        steps++;
        if (steps > VOLUME_STEPS) { return -1.0; }
        let dt = -log(1.0 - rnd()) / ch.y;
        if (t + dt >= ch.x) { break; }
        t += dt;
        // Real with probability the density over the majorant, null otherwise.
        if (rnd() * ch.y < volDensity(k, o + d * t)) { return t; }
      }
    }
    t = ch.x;
  }
  return -1.0;
}
/// \`VolumeSet::free_flight\`: the nearest real collision of the volumes before tmax; the answer is in evT (below 0: none), evAlbedo, evG.
fn volFlight(o: vec3f, d: vec3f, tmax: f32) -> bool {
  var best = -1.0;
  for (var k = 0u; k < u32(sc.vol.y); k++) {
    let hi = select(tmax, min(best, tmax), best >= 0.0);
    let t = volCollide(k, o, d, 0.0, hi);
    if (t >= 0.0) { best = t; evAlbedo = vec3f(vtab(k, 12u), vtab(k, 13u), vtab(k, 14u)); evG = vtab(k, 1u); }
  }
  evT = best;
  return best >= 0.0;
}
/// \`Volume::transmittance\`: the analytic one for a uniform volume, ratio tracking for the fog.
fn volTransmit(k: u32, o: vec3f, d: vec3f, hi: f32) -> f32 {
  let c = volClip(k, o, d, 0.0, hi);
  var t = c.x; let h = c.y;
  if (!(t < h)) { return 1.0; }
  if (vtab(k, 0u) < 0.5) { return exp(-vtab(k, 2u) * (h - t)); }
  var tr = 1.0;
  var steps = 0u;
  for (var chunks = 0u; chunks < 512u; chunks++) {
    if (!(t < h)) { break; }
    let ch = volChunk(k, o, d, t, h);
    if (ch.y > 0.0) {
      for (var s = 0u; s < VOLUME_STEPS; s++) {
        steps++;
        if (steps > VOLUME_STEPS) { return tr; }
        let dt = -log(1.0 - rnd()) / ch.y;
        if (t + dt >= ch.x) { break; }
        t += dt;
        tr *= 1.0 - min(volDensity(k, o + d * t) / ch.y, 1.0);
        if (tr < 1e-4) { return 0.0; }
      }
    }
    t = ch.x;
  }
  return tr;
}
/// \`VolumeSet::transmittance\`: what the air lets through along the unit ray for the distance.
fn volThrough(o: vec3f, d: vec3f, distance: f32) -> f32 {
  var tr = 1.0;
  for (var k = 0u; k < u32(sc.vol.y); k++) {
    tr *= volTransmit(k, o, d, distance);
    if (tr <= 0.0) { return 0.0; }
  }
  return tr;
}
`;
