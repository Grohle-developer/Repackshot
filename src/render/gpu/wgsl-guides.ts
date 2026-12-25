// G20: the guides of the denoiser on the graphics card: what the camera rays of the image meet first, or through glass (E15), as the
// engine makes them (rt-core integrator/guide.rs and render.rs `render_tile_albedo`, `render_tile_exact`). A shader of its own, of the
// same source as the image's without its light (wgsl.ts `WGSL_GUIDES`), which is short and compiles fast.
//
// Two planes of vec4, `room` pixels each, for the rows of a band (`Step`: mapBase, its first row; maps, the row after its last):
//   0  the sum of the base colour over the samples (rgb), and the surface under the centre of the pixel (w): 0 nothing, -1 the floor,
//      else the number of the part the engine names (`pass_instance`: a drop counts as the part it lies on), whatever it is, plus 1
//   1  its normal (xyz) and its depth (w)

import { GUIDE_GLASS_BIT } from '../pass-planes';
import { SURFACE_VEC4 } from './scene';

/** The most events of a chain through glass (guide.rs `MAX_EVENTS`). */
export const GUIDE_EVENTS = 32;

/** The shader's part that is the guides' own; `camera`: the camera's ray of a sample (wgsl.ts `CAMERA`); `group`: the pixels a side of a workgroup. */
export const guideEntry = (camera: string, group: number): string => `
/// scene.rs pass_instance: the part a hit on triangle \`tri\` of record \`id\` is told as (the drops' and the motes' meshes have an owner for each). scene.ts \`ownersTable\` writes the table.
fn ownerOf(id: u32, tri: u32) -> u32 {
  let c = job.list;
  if (c == 0u) { return id; }
  let n = u32(tables[c + 4u]);
  if (f32(id) == tables[c]) {
    let caps = u32(tables[c + 1u]); let per = u32(tables[c + 2u]); let inCaps = caps * per;
    var k = tri / per;
    if (tri >= inCaps) { k = caps + (tri - inCaps) / u32(tables[c + 3u]); }
    if (k < n) { let w = tables[c + 5u + k]; if (w >= 0.0) { return u32(w); } }
    return id;
  }
  let m = c + 5u + n;
  if (f32(id) == tables[m]) { let k = tri / u32(tables[m + 1u]); if (k < u32(tables[m + 2u])) { return u32(tables[m + 3u + k]); } }
  return id;
}

/// What a surface of record \`id\` does to a camera ray (guide.rs delta_of): 0 not a delta surface, 1 clear glass, 2 a thin clear wall, 3 a polished metal.
fn deltaOf(id: u32) -> u32 { return u32(surfaces[id * ${SURFACE_VEC4}u + 25u].z); }

/// guide.rs through_glass: the guide of a camera ray. The kind, the depth and the surface are its first hit's; the colour (times what the chain lets through) and the normal, the end of its chain's, or the first hit's where there is none.
struct Guide { kind: u32, t: f32, surface: f32, albedo: vec3f, normal: vec3f }
fn follow(o0: vec3f, d0: vec3f) -> Guide {
  var o = o0; var d = d0; var keep = vec3f(1.0);
  var g = Guide(0u, 0.0, 0.0, vec3f(0.0), vec3f(0.0));
  for (var e = 0u; e <= ${GUIDE_EVENTS}u; e++) {
    guideEvent = e; fhKind = 0u; fhCode = 0u;
    _ = radiance(o, d);
    if (e == 0u) {
      if (fhKind == 0u) { break; }
      g.kind = fhKind; g.t = fhT; g.albedo = fhAlbedo; g.normal = fhNormal; g.surface = -1.0;
      if (fhKind != 2u) { break; }
      let owner = ownerOf(fhId, fhTri);
      g.surface = f32(owner) + 1.0;
      if ((job.mask & ${GUIDE_GLASS_BIT}u) == 0u || deltaOf(owner) == 0u) { break; }
    }
    if (fhKind == 0u) { break; }
    if (fhKind == 1u || fhCode == 0u) { g.albedo = fhAlbedo * keep; g.normal = fhNormal; break; }
    if (e == ${GUIDE_EVENTS}u) { break; }
    // What the segment inside a solid absorbs, and the turn: the larger Fresnel term wins, a tie transmits.
    let into = normalize(d);
    var base = load(fhId).f0m; var ior = 1.0; var absorbs = false;
    if (fhBlock > 0u) {
      let m = matAt(fhBlock);
      base = m.base; ior = max(m.ior, 1.0); absorbs = m.absorbs > 0.5;
      if (fhCode == 1u && !fhOut && absorbs) { keep *= exp(-m.sigma * (fhT * length(d))); }
    }
    let c = clamp(-dot(into, fhNs), 0.0, 1.0);
    var away = into - fhNs * (2.0 * dot(into, fhNs));
    if (dot(away, fhNg) <= 0.0) { away = into - fhNg * (2.0 * dot(into, fhNg)); }
    var through = false;
    if (fhCode == 3u) {
      let w = fifth(c);
      keep *= base + (vec3f(1.0) - base) * w;
    } else {
      let thin = fhCode == 2u;
      let eta = select(1.0 / ior, ior, fhOut);
      var f = dielectricF(c, eta);
      if (thin) { f = 2.0 * f / (1.0 + f); }
      let s2 = (1.0 - c * c) / (eta * eta);
      through = f <= 0.5 && (thin || s2 < 1.0);
      if (through) {
        keep *= 1.0 - f;
        if ((thin || !fhOut) && !absorbs) { keep *= base; }
        if (!thin) { away = normalize(fhNs * (c / eta - sqrt(max(0.0, 1.0 - s2))) + into / eta); } else { away = into; }
      } else { keep *= f; }
    }
    if (!(peak(keep) > 0.0)) { break; }
    o = lift(fhHit, select(fhNg, -fhNg, through)); d = away;
  }
  guideEvent = 0u;
  return g;
}

@compute @workgroup_size(${group}, ${group})
fn guides(@builtin(global_invocation_id) g: vec3u) {
  let size = vec2u(sc.size.zw);
  let at = vec2u(g.x, g.y + job.row);
  if (at.x >= size.x || at.y >= min(job.maps, size.y)) { return; }
  let i = at.y * size.x + at.x;
  let slot = (at.y - job.mapBase) * size.x + at.x;
  lightsAt = u32(sc.cone.w);
  firstOnly = true; shadowMode = false;
  // (What the camera's part adds for a ray the front glass stops: the guides have no use for it.)
  var total = vec4f(0.0); var pAlbedo = vec4f(0.0);
  var sum = vec3f(0.0);
  var here = Guide(0u, 0.0, 0.0, vec3f(0.0), vec3f(0.0)); var depth = 0.0;
  for (var k = 0u; k < job.count; k++) {
    let index = job.sample + k;
    // (The ray through the centre of the pixel before the sample's own, as in the image's shader.)
    var centre = Centre(vec3f(0.0), vec3f(0.0, 0.0, 1.0), false);
    if (index == 0u) { centre = centreRay(at); }
${camera}    // The sample's own ray for the colour and, once, the ray through the centre of the pixel for the rest: one call, so that the compiler writes it out once.
    for (var turn = 0u; turn < 2u; turn++) {
      var po = o; var pd = d;
      var live = !skip;
      if (MOTION) { shutterT = sampleT; }
      if (turn == 1u) {
        live = index == 0u;
        if (live) {
          po = centre.o; pd = centre.d; live = centre.ok;
          if (MOTION) { shutterT = 0.5; if (sc.mot.x > 0.5) { let m = moveCamera(po, pd, 0.5); po = m[0]; pd = m[1]; } }
        }
      }
      if (live) {
        let r = follow(po, pd);
        if (turn == 0u) { if (r.kind != 0u && finite(r.albedo)) { sum += r.albedo; } }
        else {
          here = r;
          depth = select(r.t * dot(pd, sc.forward.xyz) + dot(po - sc.eye.xyz, sc.forward.xyz), r.t * length(pd), PANORAMA && sc.view.x > 0.5);
        }
      }
    }
  }
  if (job.sample == 0u) {
    sums[slot] = vec4f(sum, here.surface);
    sums[slot + job.room] = vec4f(here.normal, depth);
  } else { sums[slot] += vec4f(sum, 0.0); }
}
`;
