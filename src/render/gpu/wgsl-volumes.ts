// S5: the ambient volumes (haze, light shafts, ground fog) in the GPU tracer's shader (wgsl.ts includes it): rt-core's
// integrator/volume.rs, function by function. Delta tracking for the free flight (the volume's own majorant, chunked for the fog),
// ratio tracking for the shadow rays of a scattering vertex and of the surfaces, the Henyey-Greenstein phase function of the solids'
// media (G9, `phaseHG`, `phaseSample`). The numbers are in the tables: where they start is `sc.vol.x` (0: none), how many volumes
// `sc.vol.y`; 16 floats each (scene.ts `volumeBlock`):
//   0 kind (0 uniform, 1 ground fog)  1 g  2 extinction per mm  3 the fog's floor
//   4..6 the box's minimum  7 the fog's scale height  8..10 its maximum  12..14 the albedo
// S6, kind 2 (a baked smoke grid, rt-core integrator/smoke.rs): 2 the extinction of a density of 1, 3 / 7 / 11 the voxels along x / y / z,
//   15 where its payload starts in the tables from \`sc.vol.x\`: the density of every voxel (x fastest), then the majorant of every 8 x 8 x 8 brick.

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
// ---------------------------------------------------------------- S6: the baked smoke (integrator/smoke.rs)
const GRID_STEPS = 512u;
const GRID_BRICK = 8.0;
fn gridDims(k: u32) -> vec3i { return vec3i(i32(vtab(k, 3u)), i32(vtab(k, 7u)), i32(vtab(k, 11u))); }
fn gridData(k: u32) -> u32 { return u32(sc.vol.x) + u32(vtab(k, 15u)); }
fn gridVoxel(base: u32, dims: vec3i, x: i32, y: i32, z: i32) -> f32 {
  if (x < 0 || y < 0 || z < 0 || x >= dims.x || y >= dims.y || z >= dims.z) { return 0.0; }
  return tables[base + u32(x + dims.x * (y + dims.y * z))];
}
/// \`Grid::lookup\`: the density, 0 to 1, at p: trilinear between voxel centres, zero beyond them.
fn gridLookup(k: u32, p: vec3f) -> f32 {
  let dims = gridDims(k);
  let mn = volMin(k);
  let cell = (volMax(k) - mn) / vec3f(dims);
  let u = (p - mn) / cell - vec3f(0.5);
  let fl = floor(u);
  let f = u - fl;
  let i = vec3i(fl);
  let base = gridData(k);
  let c000 = gridVoxel(base, dims, i.x, i.y, i.z);
  let c100 = gridVoxel(base, dims, i.x + 1, i.y, i.z);
  let c010 = gridVoxel(base, dims, i.x, i.y + 1, i.z);
  let c110 = gridVoxel(base, dims, i.x + 1, i.y + 1, i.z);
  let c001 = gridVoxel(base, dims, i.x, i.y, i.z + 1);
  let c101 = gridVoxel(base, dims, i.x + 1, i.y, i.z + 1);
  let c011 = gridVoxel(base, dims, i.x, i.y + 1, i.z + 1);
  let c111 = gridVoxel(base, dims, i.x + 1, i.y + 1, i.z + 1);
  let c00 = c000 + (c100 - c000) * f.x;
  let c10 = c010 + (c110 - c010) * f.x;
  let c01 = c001 + (c101 - c001) * f.x;
  let c11 = c011 + (c111 - c011) * f.x;
  let c0 = c00 + (c10 - c00) * f.y;
  let c1 = c01 + (c11 - c01) * f.y;
  return c0 + (c1 - c0) * f.z;
}
/// The walk over the majorant bricks (\`Grid::walk\`): the state of the 3D digital differential analyser, and the segment it found last.
struct GridWalk { idx: vec3i, step: vec3i, tmax: vec3f, tdelta: vec3f, t: f32, t1: f32, finished: bool, segA: f32, segB: f32, segM: f32 }
fn gridWalkStart(k: u32, o: vec3f, d: vec3f, t0: f32, t1: f32) -> GridWalk {
  var w: GridWalk;
  let dims = gridDims(k);
  let mn = volMin(k);
  let cell = (volMax(k) - mn) / vec3f(dims);
  let nb = (dims + vec3i(7)) / vec3i(8);
  w.idx = vec3i(0); w.step = vec3i(0);
  w.tmax = vec3f(1e30); w.tdelta = vec3f(1e30);
  for (var a = 0u; a < 3u; a++) {
    let bw = cell[a] * GRID_BRICK;
    let db = d[a] / bw;
    let pb = (o[a] + d[a] * t0 - mn[a]) / bw;
    let i = clamp(i32(floor(pb)), 0, nb[a] - 1);
    w.idx[a] = i;
    if (db > 0.0) { w.step[a] = 1; w.tmax[a] = t0 + (f32(i + 1) - pb) / db; w.tdelta[a] = 1.0 / db; }
    else if (db < 0.0) { w.step[a] = -1; w.tmax[a] = t0 + (f32(i) - pb) / db; w.tdelta[a] = -1.0 / db; }
  }
  w.t = t0; w.t1 = t1; w.finished = false; w.segA = 0.0; w.segB = 0.0; w.segM = 0.0;
  return w;
}
/// The next brick segment of the walk (in w.segA, w.segB and the majorant w.segM, extinction per mm): false when there are no more.
fn gridWalkNext(w: ptr<function, GridWalk>, k: u32) -> bool {
  let dims = gridDims(k);
  let nb = (dims + vec3i(7)) / vec3i(8);
  let majors = gridData(k) + u32(dims.x * dims.y * dims.z);
  for (var guard = 0u; guard < 4096u; guard++) {
    if ((*w).finished) { return false; }
    let tm = (*w).tmax;
    var a = 2u;
    if (tm.x <= tm.y && tm.x <= tm.z) { a = 0u; } else if (tm.y <= tm.z) { a = 1u; }
    let end = min(tm[a], (*w).t1);
    var emit = false;
    if (end > (*w).t) {
      let b = (*w).idx;
      (*w).segA = (*w).t; (*w).segB = end;
      (*w).segM = vtab(k, 2u) * tables[majors + u32(b.x + nb.x * (b.y + nb.y * b.z))];
      (*w).t = end;
      emit = true;
    }
    if ((*w).t >= (*w).t1) { (*w).finished = true; }
    (*w).idx[a] += (*w).step[a];
    if ((*w).idx[a] < 0 || (*w).idx[a] >= nb[a]) { (*w).finished = true; }
    (*w).tmax[a] += (*w).tdelta[a];
    if (emit) { return true; }
  }
  return false;
}
/// \`Grid::collide\`: delta tracking over the bricks, the first real collision within [lo, hi] (below 0: none).
fn gridCollide(k: u32, o: vec3f, d: vec3f, lo: f32, hi: f32) -> f32 {
  let c = volClip(k, o, d, lo, hi);
  if (!(c.x < c.y)) { return -1.0; }
  var w = gridWalkStart(k, o, d, c.x, c.y);
  var steps = 0u;
  let sigma = vtab(k, 2u);
  for (var n = 0u; n < 4096u; n++) {
    if (!gridWalkNext(&w, k)) { break; }
    if (w.segM > 0.0) {
      var t = w.segA;
      for (var s = 0u; s < GRID_STEPS; s++) {
        steps++;
        if (steps > GRID_STEPS) { return -1.0; }
        let dt = -log(1.0 - rnd()) / w.segM;
        if (t + dt >= w.segB) { break; }
        t += dt;
        // Real with probability the density over the majorant, null otherwise.
        if (rnd() * w.segM < sigma * gridLookup(k, o + d * t)) { return t; }
      }
    }
  }
  return -1.0;
}
/// \`Grid::transmittance\`: ratio tracking over the bricks.
fn gridTransmit(k: u32, o: vec3f, d: vec3f, hi: f32) -> f32 {
  let c = volClip(k, o, d, 0.0, hi);
  if (!(c.x < c.y)) { return 1.0; }
  var w = gridWalkStart(k, o, d, c.x, c.y);
  var tr = 1.0;
  var steps = 0u;
  let sigma = vtab(k, 2u);
  for (var n = 0u; n < 4096u; n++) {
    if (!gridWalkNext(&w, k)) { break; }
    if (w.segM > 0.0) {
      var t = w.segA;
      for (var s = 0u; s < GRID_STEPS; s++) {
        steps++;
        if (steps > GRID_STEPS) { return tr; }
        let dt = -log(1.0 - rnd()) / w.segM;
        if (t + dt >= w.segB) { break; }
        t += dt;
        tr *= 1.0 - min(sigma * gridLookup(k, o + d * t) / w.segM, 1.0);
        if (tr < 1e-4) { return 0.0; }
      }
    }
  }
  return tr;
}
/// \`Volume::collide\`: delta tracking, the first real collision of the ray within [lo, hi] (below 0: none).
fn volCollide(k: u32, o: vec3f, d: vec3f, lo: f32, hi: f32) -> f32 {
  if (vtab(k, 0u) > 1.5) { return gridCollide(k, o, d, lo, hi); }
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
  if (vtab(k, 0u) > 1.5) { return gridTransmit(k, o, d, hi); }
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
