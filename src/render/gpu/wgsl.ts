// The GPU tracer (phase G1): the engine's path tracer for the scenes of render/gpu/scene.ts, in WGSL. Ported from our own
// Rust, function by function: rt-core's integrator/mod.rs (`radiance_weighted`, `shadow_catcher`), bsdf.rs, bsdf/energy.rs,
// light.rs, environment.rs, warp.rs, scene/mod.rs (`generate_ray`), G3, bevel.rs with geometry/edges.rs and, G5, texture/*.rs, G9, integrator/medium.rs and integrator/nested.rs. What differs is the noise (random numbers by PCG
// instead of Sobol) and the last bits: on average it is the same image.
// What only some scenes need (G4) is behind an \`override\`: each set of them is a pipeline of its own, compiled when a scene
// asks for it (tracer.ts), and the others do not pay for it.

import { EDGE_VEC4 } from './edges';
import { EXACT_BITS, LIGHT_BIT, PATH_BITS, SAMPLED_BITS, SHADOW_BIT } from './pass-bits';
import { FIRST_RECORD, LIGHT_VEC4, PERMUTATION_AT, SOBOL_AT, SURFACE_VEC4 } from './scene';
import { IMAGE_HEADER } from './textures';
import { wgslCamera } from './wgsl-camera';
import { wgslCaustics } from './wgsl-caustics';
import { wgslEffects } from './wgsl-effects';
import { wgslPatterns } from './wgsl-patterns';
import { wgslPrograms } from './wgsl-programs';
import { wgslVolumes } from './wgsl-volumes';
import { wgslStrands } from './wgsl-strands';
import { guideEntry } from './wgsl-guides';

/** The traversal's stack. */
export const STACK = 64;
/** Pixels a side of a workgroup. */
export const GROUP = 8;

/**
 * G14 (E10): Finish by Noise runs a round by blocks, a workgroup of the entry point \`blocks\` each, with the list of blocks at the end of the tables.
 * It is an entry point of its own, and not a branch of \`main\`: a shader that carries both is bigger than the software adapter's compiler takes with
 * every feature of a pattern scene on (it fails), and a card compiles only the entry point it is asked for.
 */
const BLOCK_HEAD = `  var at = vec2u(g.x, g.y + job.row);
  var first = job.sample; var limit = job.count;
  let k = wg.y * groups.x + wg.x;
  // (A workgroup past the list is sent off the image, to leave by the line below: an early return here breaks some compilers.)
  if (k >= job.blocks) { at = size; } else {
    let e = job.list + 3u * k;
    let block = u32(tables[e]);
    let cols = (size.x + ${GROUP}u - 1u) / ${GROUP}u;
    at = vec2u((block % cols) * ${GROUP}u + lid.x, (block / cols) * ${GROUP}u + lid.y);
    first = u32(tables[e + 1u]); limit = u32(tables[e + 2u]);
  }`;
const BLOCK_LOOP = `  // (In a block's pass the samples are those from job.sample up to limit: the bound of the loop, not a break, which some compilers cannot take.)
  let samples = min(job.count, select(0u, limit - job.sample, limit > job.sample));
  for (var k = 0u; k < samples; k++) {`;

/** The camera's ray of sample `index` of pixel `at` (its place in the picture `i`): `o`, `d`, its `weight`, and whether there is one (`skip`). The guides of the denoiser (G20) are of the same rays as the image. */
const CAMERA = `    rng = mix32(i ^ mix32(index ^ mix32(job.seed)));
    sobKey = mix32(i ^ mix32(job.seed ^ 0x5851f42du)); sobIndex = index;
    // N5: the time of the sample in the exposure, for its whole path.
    if (MOTION) { shutterT = rnd(); }
    let uv = (vec2f(at) + vec2f(pixel(sob(0u)), pixel(sob(1u)))) / sc.size.zw;
    screen = uv;
    let q = vec2f(uv.x - 0.5, 0.5 - uv.y) * vec2f(sc.right.w, sc.up.w);
    var o = sc.eye.xyz; var d = sc.forward.xyz;
    var weight = vec3f(1.0);
    var cameraOk = true;
    var skip = false;
    camSample = index; camPixel = i; causIter = job.iteration + k;
//#passes
    if (SPLIT) { for (var g = 0u; g < 8u; g++) { lightsOut[g] = vec3f(0.0); } reflOut = vec3f(0.0); reflShare = vec3f(0.0); clearParts(); tell = false; }
//#end
    let bits = select(0u, blku(1u), sc.view.w > 0.5);
    if (PANORAMA && sc.view.x > 0.5) {
      // K3: a pinhole at the camera's position, along the panorama's direction; a fisheye sees nothing past 180 degrees from its axis.
      let p = panorama(uv);
      d = p.xyz; cameraOk = p.w > 0.5;
    } else if (sc.forward.w > 0.5) { o += sc.right.xyz * q.x + sc.up.xyz * q.y; }
    else if (LENS && (bits & 1u) != 0u) {
      // O1, O2: the lens. The three bands of a banded lens's samples are stratified over the pixel's samples (strata), and share the draws of their group.
      let banded = blk(7u) > 0.5;
      var band = 0u;
      if (banded) {
        let at = camSample + (mix32((camPixel * 2654435761u) ^ 0x51ed270bu) % 3u);
        band = at % 3u; lensIdx = at / 3u;
        grng = mix32(camPixel ^ mix32((at / 3u) ^ mix32(job.seed ^ 0x2545f491u)));
      } else { lensIdx = camSample; grng = mix32(u32(rnd() * 4294967040.0) ^ 0x68e31da4u); }
      var lr = lensSample(uv, banded, band);
      if ((bits & 4u) != 0u) {
        let fs = blku(4u); let nf = blku(fs);
        for (var f = 0u; f < nf; f++) { lr = filterScatter(blku(fs + 1u + f), lr); }
      }
      o = lr.o; d = lr.d; weight = lr.w;
    } else {
      d = normalize(sc.forward.xyz * sc.optics.x + sc.right.xyz * q.x + sc.up.xyz * q.y);
      if (sc.eye.w > 0.0) {
        let focus = o + d * (sc.optics.y / dot(d, sc.forward.xyz)); let l = disk(sob2(2u)) * sc.eye.w;
        o += sc.right.xyz * l.x + sc.up.xyz * l.y; d = normalize(focus - o);
      }
    }
    if (PANE && cameraOk && (bits & 8u) != 0u) {
      // S3: through the front glass, after the lens and its filters; what a mote or the way back stops is dark and opaque.
      let pane = crossPane(o, d);
      // The front glass stops it: dark and opaque, for the albedo and the coverage too (through_glass).
      if (pane.kind == 1u) { total += vec4f(0.0, 0.0, 0.0, 1.0); skip = true;
//#passes
        pAlbedo.w += 1.0;
//#end
      }
      if (!skip && pane.kind == 2u) {
        o = pane.o; d = pane.d; weight *= pane.w;
        if (pane.bent && sc.forward.w < 0.5) {
          // Where a pinhole at the camera would see the ray now, for the background image.
          let z = dot(d, sc.forward.xyz);
          if (z > 1e-6) { let kf = sc.optics.x / z; screen = clamp(vec2f(0.5 + dot(d, sc.right.xyz) * kf / sc.right.w, 0.5 - dot(d, sc.up.xyz) * kf / sc.up.w), vec2f(0.0), vec2f(1.0)); }
        }
      }
    }
    // N5: the camera is where it is at the sample's time (the lens, its filters and the pane are in its own frame).
    if (MOTION && cameraOk && sc.mot.x > 0.5) { let m = moveCamera(o, d, shutterT); o = m[0]; d = m[1]; }
    let sampleT = shutterT;
    if (!cameraOk && !skip) { total += vec4f(0.0, 0.0, 0.0, select(1.0, 0.0, sc.back.w == 2.0)); skip = true; }
`;

const GUIDE_ENTRY = guideEntry(CAMERA, GROUP);

const entry = (name: string, blocks: boolean): string => `
@compute @workgroup_size(${GROUP}, ${GROUP})
fn ${name}(@builtin(global_invocation_id) g: vec3u${blocks ? ', @builtin(workgroup_id) wg: vec3u, @builtin(local_invocation_id) lid: vec3u, @builtin(num_workgroups) groups: vec3u' : ''}) {
  let size = vec2u(sc.size.zw);
${blocks ? BLOCK_HEAD : '  let at = vec2u(g.x, g.y + job.row);'}
  if (at.x >= size.x || at.y >= size.y) { return; }
  let i = at.y * size.x + at.x;
  lightsAt = u32(sc.cone.w);
  var total = vec4f(0.0);
  var squares = 0.0;
  // G14: the passes' sums of this pixel's samples of the dispatch: albedo and coverage, reflection and shadow, the samples off the objects, and the light groups.
//#passes
  var pAlbedo = vec4f(0.0); var pRefl = vec4f(0.0); var pOpen = 0.0;
  var pLights: array<vec3f, 8>;
//#end
${blocks ? BLOCK_LOOP : '  for (var k = 0u; k < job.count; k++) {'}
    // Sample k of the dispatch: the pixel's own index of it, and the photon map's.
    ${blocks ? 'var index = first + job.sample + k;' : 'let index = job.sample + k;'}
//#passes
    // The ray through the centre of the pixel, for the exact passes. (Before the sample's own: made after it, the compiler gave another ray to the pixels whose sample the front glass stops.)
    let exactly = PASSES && index == 0u && (job.mask & ${EXACT_BITS}u) != 0u;
    var centre = Centre(vec3f(0.0), vec3f(0.0, 0.0, 1.0), false);
    if (exactly) { centre = centreRay(at); }
//#end
${CAMERA}//#passes
    // G14: the path for the image (phase 0), for the first hit of this sample's camera ray (1: albedo, coverage) and for the ray through the centre of the pixel (2: the exact passes) is one call, so that the compiler writes it out once.
    for (var phase = 0u; phase < select(select(1u, 3u, PASSES), 4u, SPLIT); phase++) {
      var po = o; var pd = d;
      var live = !skip;
      if (MOTION) { shutterT = sampleT; }
      var exact = false;
      // (Written as conditions on the constant itself, so that a shader without passes has none of it.)
      if (PASSES) {
        if (phase == 1u) { live = live && (job.mask & ${SAMPLED_BITS}u) != 0u; }
        if (phase == 2u) {
          exact = exactly;
          if (exact) {
            po = centre.o; pd = centre.d; live = centre.ok;
            // N5: the passes that do not depend on the sample are those of the middle of the exposure.
            if (MOTION) { shutterT = 0.5; if (sc.mot.x > 0.5) { let m = moveCamera(po, pd, 0.5); po = m[0]; pd = m[1]; } }
          } else { live = false; }
        }
        if (phase == 1u || phase == 2u) { firstOnly = true; fhKind = 0u; }
      }
      if (!PASSES) { if (phase == 1u || phase == 2u) { live = false; } }
      if (SPLIT) {
        if (phase == 3u) { live = !skip && (job.mask & ${SHADOW_BIT}u) != 0u; shadowMode = true; }
      }
      var r = vec4f(0.0);
      if (live) { r = radiance(po, pd); }
      firstOnly = false; shadowMode = false;
      if (phase == 0u && live) {
        var c = vec4f(r.xyz * weight, r.w);
        if (finite(c.xyz)) { total += c; let l = lum(c.xyz); squares += l * l; } else { total += vec4f(0.0, 0.0, 0.0, c.w); }
        if (SPLIT) {
          // K8: the light of the sample by group and what its first surface reflected, times its weight (the lens's); the shadow where it meets the floor.
          for (var g = 0u; g < 8u; g++) { pLights[g] += lightsOut[g] * weight; }
          pRefl += vec4f(reflOut * weight, 0.0);
        }
      }
      if (SPLIT) {
        if (phase == 3u && live) { pRefl.w += shadowRes.x; pOpen += shadowRes.y; }
      }
      if (PASSES) {
        // The base colour and the coverage of what this sample's camera ray meets first.
        if (phase == 1u && live) { pAlbedo += vec4f(select(vec3f(0.0), fhAlbedo, fhKind != 0u), select(0.0, 1.0, fhKind == 2u)); }
        if (phase == 2u && exact) { writeExact(po, pd, i, size); }
      }
    }
//#end
//#plain
    if (!skip) {
      var c = radiance(o, d);
      c = vec4f(c.xyz * weight, c.w);
      if (finite(c.xyz)) { total += c; let l = lum(c.xyz); squares += l * l; } else { total += vec4f(0.0, 0.0, 0.0, c.w); }
    }
//#end
  }
//#passes
  let planeBase = job.planes; let planeSize = size.x * size.y;
  if (PASSES && (job.mask & ${SAMPLED_BITS}u) != 0u) { sums[planeBase + job.albedoAt * planeSize + i] += pAlbedo; }
  if (SPLIT) {
    if ((job.mask & ${PATH_BITS}u) != 0u) { sums[planeBase + job.pathAt * planeSize + i] += pRefl; }
    if ((job.mask & ${SHADOW_BIT}u) != 0u) { sums[planeBase + (job.pathAt + 1u) * planeSize + i].x += pOpen; }
    for (var g = 0u; g < 8u; g++) {
      if ((job.mask & (${LIGHT_BIT}u << g)) == 0u) { continue; }
      let slot = job.lightsAt + countOneBits((job.mask >> 9u) & ((1u << g) - 1u));
      sums[planeBase + slot * planeSize + i] += vec4f(pLights[g], 0.0);
    }
  }
//#end
  sums[i] += total;
  // G18: never a zero, even where every sample was black: the least number above it says that the pixel's samples were computed (tracer.ts gpuSumsProblem).
  atomicStore(&lum2[i], max(1u, bitcast<u32>(bitcast<f32>(atomicLoad(&lum2[i])) + squares)));
}
`;

const SOURCE = /* wgsl */ `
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
  map: vec4f,      // G4, the environment image: its scale, the sine and cosine of its turn; S1: the root of the instances' BVH in the nodes (0: none)
  grid: vec4f,     // G4: the columns and rows of its distribution, and where it starts in the tables; G6: where the clear lobe's energy does
  plate: vec4f,    // G4, the background image: from the picture to it, u × x + y, v × z + w
  plateAt: vec4f,  // G4: its width and height, and whether the background colour is around it
  cone: vec4f,     // G5, the camera's pixel for the texture reads: its size on the sensor, the spread, the width a ray starts with; where the lights start
  view: vec4f,     // G11, the camera: the panorama's projection (0 none, 1 equirectangular, 2 fisheye), its two fields of view (radians), where the camera's block starts in the tables (0: none)
  fx: vec4f,       // G12, the camera's footprint for the particles: where its rays start, the width of a pixel per unit of distance
  fx2: vec4f,      // G12: its width at any distance; where the section's numbers start in the surfaces (0: none); where the floor's weather does (0: none)
  caus: vec4f,     // G13: where the caustics' numbers start in the tables (0: none), the photons of a pass, the buckets of its grid
  mot: vec4f,      // N5, motion blur: whether the camera moves (1), where the moving parts' poses start in the surfaces, how many parts move, the first of their triangles
  eyeC: vec4f,     // N5: the camera's position when the shutter closes (w: where the moving triangles end)
  tgt0: vec4f,     // N5: the camera's target when the shutter opens, and closes (tgt1)
  tgt1: vec4f,
  upv0: vec4f,     // N5: its up direction when the shutter opens, and closes (upv1)
  upv1: vec4f,
  vol: vec4f,       // S5, the ambient volumes: where their numbers start in the tables (0: none), how many; E14 (z): the specular budget of a path (0: the single counter of before)
  strand: vec4f,    // S8, the strands: where the sets' numbers start in the tables and where the segments' do (both in units of 16 floats; 0: none), the sets and the segments
  pins: vec4f,      // W1, the environment's pins: where their numbers start in the tables, how many, their share of the samples, the mass of the environment without them
  port: vec4f,      // G16, the portals (K4): where they start in the tables (0: none), how many, the share of the environment's samples drawn through them
}
// G4: the environment is an image (an HDRI, the sky); the background is one; some part emits light.
override ENV_MAP: bool = false;
override PLATE: bool = false;
override EMIT: bool = false;
// L8: some light has diffuse and specular weights or links to parts.
override LINKS: bool = false;
// L11: some panel or spot has a profile (a feather, a hot centre, barn doors, a grid) or a gobo.
override SHAPES: bool = false;
// G5: some material has images; light goes through some surface without turning (opacity).
override TEXTURES: bool = false;
override PASSABLE: bool = false;
// G6: some material is clear.
override GLASS: bool = false;
// G7: some material has a program; light goes without turning through some surface with one (a varying opacity, a thin wall).
override PROGRAMS: bool = false;
override SEE_PROGRAMS: bool = false;
// G8: some part has a wood or a cloth, its material's own or its program's.
override PATTERNS: bool = false;
// M5a: some part has a woven fabric (its threads, and the sheen of its fibres).
override WOVEN: bool = false;
// M7: some material has a thin film (a lens coating, a sensor's passivation).
override FILM: bool = false;
// G9: some part is a solid with a scattering medium inside; some clear solid nests in another by priority.
override MEDIA: bool = false;
override NESTED: bool = false;
// G10: some light follows an IES profile; some part is hidden to the camera.
override IES: bool = false;
override HIDDEN: bool = false;
// G11: the camera is a panorama; it has a lens (thin or traced, with or without filters); it has a front glass with something on it.
override PANORAMA: bool = false;
override LENS: bool = false;
override PANE: bool = false;
// G12: the section view cuts the model; rain, dust or snow lies on some part, or on the floor; the scene has ambient effects.
override SECTION: bool = false;
override WEATHER: bool = false;
override FLOORWET: bool = false;
// G17: the floor is a shadow catcher (a path of shadow rays of its own, which the compilers write out again).
override CATCHER: bool = false;
override EFFECTS: bool = false;
// G13: the scene renders caustics: a pass of photons for each sample, gathered by its paths.
override CAUSTICS: bool = false;
// S5: the scene has ambient volumes (haze, light shafts, ground fog).
override VOLUMES: bool = false;
// S8: some part grows strands: curves in the BVH, shaded by a fibre's lobes.
override STRANDS: bool = false;
// W1: the environment has pins.
override PINS: bool = false;
// G16: the environment's next-event samples are drawn through the portals of a room (K4).
override PORTALS: bool = false;
// E14: the render has a specular budget (RNDR.glass_depth). Three pieces, each of which the check breaks on its own: the lobe says which events are specular (and the roulette waits for the others), the budget is apart from the diffuse one, and the clamp counts only the bounces after a diffuse or glossy one.
override GLASS_LOBE: bool = false;
override GLASS_BUDGET: bool = false;
override GLASS_CLAMP: bool = false;
// S1: some part is an instance of a mesh that others are (a scattered set): the top level over the instances.
override INSTANCED: bool = false;
// N5: some part moves during the exposure, or the camera does (the poses at the closing of the shutter, MOTN): each sample draws a time.
override MOTION: bool = false;
// G14: the passes of the image (render/gpu/passes.ts): the first hit of the camera rays (albedo, alpha, the exact passes), and the split of the light of the paths (the shadow, the reflection, the light groups).
override PASSES: bool = false;
override SPLIT: bool = false;
// G14: sample (the first of the dispatch; in a block's pass the offset inside the pass), count, seed, row (the band of rows); the photon map's iteration;
// where the list of blocks is in the tables (0: the whole image) and how many they are; the passes asked for and where each of their planes is (in vec4 of the sums).
struct Step { sample: u32, count: u32, seed: u32, row: u32, iteration: u32, list: u32, blocks: u32, mask: u32, albedoAt: u32, exactAt: u32, pathAt: u32, lightsAt: u32, planes: u32, mapBase: u32, maps: u32, room: u32 }

@group(0) @binding(0) var<storage, read> nodes: array<Node>;
@group(0) @binding(1) var<storage, read> tris: array<Tri>;
@group(0) @binding(2) var<storage, read> surfaces: array<vec4f>;
@group(0) @binding(3) var<storage, read> texels: array<u32>;
@group(0) @binding(4) var<storage, read> tables: array<f32>;
@group(0) @binding(5) var<storage, read_write> sums: array<vec4f>;
@group(0) @binding(6) var<uniform> sc: Scene;
@group(0) @binding(7) var<uniform> job: Step;
/// The variance of each pixel as the bits of a float (G13: after the pixels, the heads of the photons' grid, which are atomic).
@group(0) @binding(8) var<storage, read_write> lum2: array<atomic<u32>>;
/// The sharp edges and, G5, the meshes' own texture coordinates.
@group(0) @binding(9) var<storage, read> edges: array<vec4f>;
@group(0) @binding(10) var envImage: texture_2d<f32>;
@group(0) @binding(11) var plateImage: texture_2d<f32>;

// G14 (K8, integrator/mod.rs \`Split\`): the light of the path by light group, and what its first surface reflected of it; the groups a sum of lights told, until \`give\` shares what was added.
var<private> partsG: array<vec3f, 8>;
var<private> tell: bool;
var<private> lightsOut: array<vec3f, 8>;
var<private> reflOut: vec3f;
// The share of the path's light its first surface reflected by a specular lobe (the engine's \`reflected\`).
var<private> reflShare: vec3f;
// G14: what a camera ray meets first (the passes): 0 nothing, 1 the floor, 2 a surface, with where, its normal, which part and triangle, and its base colour.
var<private> firstOnly: bool;
// G14 (integrator/mod.rs floor_shadow): the path asks for how much of the floor's light the scene blocks where the camera ray meets it (x), and whether it met no object (y), through the shadow catcher's own light sample.
var<private> shadowMode: bool;
var<private> shadowRes: vec2f;
var<private> fhKind: u32;
var<private> fhT: f32;
var<private> fhNormal: vec3f;
var<private> fhId: u32;
var<private> fhTri: u32;
var<private> fhAlbedo: vec3f;
//#guides
// G20: what a ray of the guides met, for the chain through glass: the event it is at, the point, the surface's normals facing the ray, whether it came from outside, the material's block, and what the surface does to a ray (scene.ts \`deltaOf\`).
var<private> guideEvent: u32;
var<private> fhHit: vec3f;
var<private> fhNs: vec3f;
var<private> fhNg: vec3f;
var<private> fhOut: bool;
var<private> fhBlock: u32;
var<private> fhCode: u32;
//#end
//#passes
fn clearParts() { for (var g = 0u; g < 8u; g++) { partsG[g] = vec3f(0.0); } }
fn tellPart(group: u32, c: vec3f) { if (SPLIT && tell) { partsG[group & 7u] += c; } }
/// \`added\` of the light was added to the path: its groups' parts of \`whole\` (which is \`by\` times what they told), each in the share \`added\` kept of it (Parts::give).
fn giveParts(by: vec3f, whole: vec3f, added: vec3f) {
  if (!SPLIT) { return; }
  let a = peak(added); let w = peak(whole);
  if (!(a > 0.0)) { clearParts(); return; }
  let kept = select(a / w, 1.0, a == w);
  for (var g = 0u; g < 8u; g++) {
    if (peak(partsG[g]) > 0.0) { let c = by * partsG[g] * kept; lightsOut[g] += c; reflOut += c * reflShare; }
    partsG[g] = vec3f(0.0);
  }
}
/// Split.light: \`added\` came from the lights of one group; \`share\` of it was reflected by the first surface's specular lobes.
fn giveOne(added: vec3f, share: vec3f, group: u32) { if (SPLIT) { lightsOut[group & 7u] += added; reflOut += added * share; } }
/// Behind::give: the light the shadow catcher lets through, each group by its share of what is behind it, channel by channel.
fn giveBehind(shown: vec3f) {
  if (!SPLIT) { return; }
  var whole = vec3f(0.0);
  for (var g = 0u; g < 8u; g++) { whole += partsG[g]; }
  for (var g = 0u; g < 8u; g++) {
    let k = select(vec3f(0.0), partsG[g] / whole, whole > vec3f(0.0));
    if (peak(k) > 0.0) { lightsOut[g] += shown * k; reflOut += shown * k * reflShare; }
    partsG[g] = vec3f(0.0);
  }
}
//#end
//#plain
fn clearParts() {}
fn tellPart(group: u32, c: vec3f) {}
fn giveParts(by: vec3f, whole: vec3f, added: vec3f) {}
fn giveOne(added: vec3f, share: vec3f, group: u32) {}
fn giveBehind(shown: vec3f) {}
//#end

const PI = 3.14159265358979;
const TAU = 6.28318530717959;
const FAR = 1e30;
const EPS = 1e-3;
// L1 (light.rs): the clear field, the soft disc a camera sees in place of a panel. The rim is this share of the apparent radius wide, no less than a quarter of a degree; the luminance it sees is at most CLEAR_MAX.
const CLEAR_RIM = 0.5;
const CLEAR_MIN_RIM = 0.00436332313;
const CLEAR_MAX = 64.0;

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

// ---------------------------------------------------------------- G15: the camera path's numbers (sampler.rs)
// The engine's Owen-scrambled Sobol points in the engine's layout (sobol.ts): the place in the pixel, the lens, and for the first ten vertices the
// light chosen, the point on it, the lobe's direction and the roulette; a scramble a pixel and a dimension. Every other number (the cut-outs, the
// media, the dispersion, what is past the tenth vertex) is the PCG stream's, as the engine's are hashed. Stateless: a dimension of a sample is the
// same number wherever it is asked for, and asking for it moves nothing.
var<private> sobKey: u32;
var<private> sobIndex: u32;
/// The unscrambled point sobIndex of logical dimension dim (its Sobol dimension's direction numbers, by the bits of the index).
fn sobolBits(dim: u32, index: u32) -> u32 {
  let at = ${SOBOL_AT}u + dim * 64u;
  var x = 0u; var bits = index;
  loop {
    if (bits == 0u) { break; }
    let k = firstTrailingBit(bits);
    x ^= (u32(tables[at + 2u * k]) << 16u) | u32(tables[at + 2u * k + 1u]);
    bits &= bits - 1u;
  }
  return x;
}
/// sampler.rs owen_scramble (Burley 2020).
fn owen(x: u32, seed: u32) -> u32 {
  var v = reverseBits(x);
  v += seed;
  v ^= v * 0x6c50b47cu; v ^= v * 0xb82f1e52u; v ^= v * 0xc7afe638u; v ^= v * 0x8d22f6e6u;
  return reverseBits(v);
}
/// One number of logical dimension dim of this pixel's sample (past the table: the PCG stream).
fn sob(dim: u32) -> f32 {
  if (dim >= 64u) { return rnd(); }
  let seed = mix32(sobKey ^ ((dim + 1u) * 0x9e3779b9u));
  return f32(owen(sobolBits(dim, sobIndex), seed) >> 8u) * 5.9604645e-8;
}
fn sob2(dim: u32) -> vec2f { return vec2f(sob(dim), sob(dim + 1u)); }
/// The first of the six dimensions of path vertex v (sampler.rs bounce_dim).
fn vertexDim(v: u32) -> u32 { return 4u + 6u * min(v, 10u); }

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
// S1: \`inst\` is the record in \`tris\` of the instance a hit is on (an instanced part, the top level of two: its triangle is of the mesh's own BVH, in the mesh's own space), or NOINST.
struct Hit { t: f32, tri: u32, b: vec2f, inst: u32 }
const NOINST = 0xffffffffu;
fn slab(n: Node, o: vec3f, inv: vec3f, lo: f32, t: f32) -> f32 {
  let a = (n.lo - o) * inv; let b = (n.hi - o) * inv;
  let near = min(a, b); let far = max(a, b);
  let e = max(max(near.x, near.y), max(near.z, lo));
  let x = min(min(far.x, far.y), min(far.z, t)) * 1.0000004;
  return select(FAR, e, e <= x);
}
/// A ray of a path since the camera: G12, the engine's RayClass (which sets of particles it sees; the camera's ray steps over the parts hidden to it, G10).
fn traceKind(o: vec3f, d: vec3f, tmax: f32, any: bool, kind: u32) -> Hit {
  if (SECTION && sc.fx2.y > 0.0) { return traceSection(o, d, tmax, any, kind); }
  return traceRaw(o, d, 0.0, tmax, any, kind);
}
fn trace(o: vec3f, d: vec3f, tmax: f32, any: bool) -> Hit { return traceKind(o, d, tmax, any, KIND_SECONDARY); }
fn traceShadow(o: vec3f, d: vec3f, tmax: f32, any: bool) -> Hit { return traceKind(o, d, tmax, any, KIND_SHADOW); }
/// The traversal, over [lo, tmax] of the ray (without the section view): G10, RayClass::Camera steps over the parts hidden to the camera (INSTANCE_NO_CAMERA, the last number of a part's record); G12, the particles are records in the leaves; N5, the parts that move during the exposure, posed at the path's time.
fn traceRaw(o: vec3f, d: vec3f, lo: f32, tmax: f32, any: bool, kind: u32) -> Hit {
  var h = walkBvh(0u, o, d, lo, tmax, any, kind, Hit(tmax, 0xffffffffu, vec2f(0.0), NOINST), NOINST);
  if (MOTION && sc.mot.z > 0.5 && !(any && h.tri != 0xffffffffu)) { h = walkMoving(o, d, lo, any, kind, h); }
  if (INSTANCED && sc.map.w > 0.5 && !(any && h.tri != 0xffffffffu)) { h = walkInstances(o, d, lo, any, kind, h); }
  return h;
}
/// The BVH whose root is node \`root\`, walked by the ray from the hit \`start\` (its \`t\` is the farthest a hit may be).
/// \`inst\`: the instance (its record in \`tris\`) whose mesh this is, or NOINST.
fn walkBvh(root: u32, o: vec3f, d: vec3f, lo: f32, tmax: f32, any: bool, kind: u32, start: Hit, inst: u32) -> Hit {
  var h = start;
  // A zero component would make a NaN of 0 × infinity on a box's plane.
  let inv = 1.0 / select(d, vec3f(1e-20), abs(d) < vec3f(1e-20));
  var stack: array<u32, ${STACK}>;
  var sp = 0u;
  var at = root;
  let first = max(lo, EPS);
  if (slab(nodes[root], o, inv, lo, tmax) >= FAR) { return h; }
  loop {
    let n = nodes[at];
    if (n.count > 0u) {
      for (var k = n.next; k < n.next + n.count; k++) {
        if (STRANDS && tris[k].n0.w < -2.5) {
          let t = strandHit(k, o, d, first, h.t);
          if (t < h.t) { h = Hit(t, k, vec2f(0.0), NOINST); if (any) { return h; } }
          continue;
        }
        if (EFFECTS && tris[k].n0.w < -0.5) {
          if (sees(tris[k].p0.w, kind)) {
            let t = particleHit(k, o, d, kind == KIND_CAMERA, first, h.t);
            if (t < h.t) { h = Hit(t, k, vec2f(0.0), NOINST); if (any) { return h; } }
          }
          continue;
        }
        let a = tris[k].p0.xyz; let e1 = tris[k].p1.xyz - a; let e2 = tris[k].p2.xyz - a;
        let p = cross(d, e2); let det = dot(e1, p);
        if (det == 0.0) { continue; }
        let i = 1.0 / det; let s = o - a; let u = dot(s, p) * i; let q = cross(s, e1); let v = dot(d, q) * i; let t = dot(e2, q) * i;
        if (u >= 0.0 && v >= 0.0 && u + v <= 1.0 && t > first && t < h.t) {
          if (HIDDEN && kind == KIND_CAMERA && surfaces[u32(tris[k].p0.w) * ${SURFACE_VEC4}u + 22u].w > 0.5) { continue; }
          h = Hit(t, k, vec2f(u, v), inst);
          if (any) { return h; }
        }
      }
    } else {
      let l = at + 1u; let r = n.next;
      let a = slab(nodes[l], o, inv, lo, h.t); let b = slab(nodes[r], o, inv, lo, h.t);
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
// ---------------------------------------------------------------- S1: instanced parts (geometry/mod.rs: the top level over the instances, the bottom level of each mesh)
/// The top level: a BVH over the instances' boxes (\`sc.map.w\` is its root). A leaf's items are records in \`tris\`: the box (p0 and p1), the instance's own record (p0.w), the root of its mesh's BVH (p1.w), and the rows of the world-to-mesh transform (n0, n1 and n2, the translation in w). The ray goes to the mesh's space by it (the same \`t\`) and walks the mesh's BVH, which exists once however many instances use it.
fn walkInstances(o: vec3f, d: vec3f, lo: f32, any: bool, kind: u32, start: Hit) -> Hit {
  var h = start;
  let inv = 1.0 / select(d, vec3f(1e-20), abs(d) < vec3f(1e-20));
  var stack: array<u32, ${STACK}>;
  var sp = 0u;
  var at = u32(sc.map.w);
  if (slab(nodes[at], o, inv, lo, h.t) >= FAR) { return h; }
  loop {
    let n = nodes[at];
    if (n.count > 0u) {
      for (var k = n.next; k < n.next + n.count; k++) {
        let p = tris[k];
        if (slab(Node(p.p0.xyz, 0u, p.p1.xyz, 0u), o, inv, lo, h.t) >= FAR) { continue; }
        if (HIDDEN && kind == KIND_CAMERA && surfaces[u32(p.p0.w) * ${SURFACE_VEC4}u + 22u].w > 0.5) { continue; }
        let lo2 = vec3f(dot(p.n0.xyz, o) + p.n0.w, dot(p.n1.xyz, o) + p.n1.w, dot(p.n2.xyz, o) + p.n2.w);
        let ld = vec3f(dot(p.n0.xyz, d), dot(p.n1.xyz, d), dot(p.n2.xyz, d));
        h = walkBvh(u32(p.p1.w), lo2, ld, lo, h.t, any, kind, h, k);
        if (any && h.tri != 0xffffffffu) { return h; }
      }
    } else {
      let l = at + 1u; let r = n.next;
      let a = slab(nodes[l], o, inv, lo, h.t); let b = slab(nodes[r], o, inv, lo, h.t);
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
/// A triangle of an instanced part in the world: its corners by the instance's transform (the inverse of the stored one), its normals by the inverse transpose (the stored matrix's transpose), the instance's own record in p0.w (geometry/mod.rs \`hit_details\`).
fn instTri(h: Hit) -> Tri {
  var t = tris[h.tri];
  let p = tris[h.inst];
  let r0 = p.n0.xyz; let r1 = p.n1.xyz; let r2 = p.n2.xyz;
  let k = 1.0 / dot(r0, cross(r1, r2));
  let c0 = cross(r1, r2) * k; let c1 = cross(r2, r0) * k; let c2 = cross(r0, r1) * k;
  let tr = -(c0 * p.n0.w + c1 * p.n1.w + c2 * p.n2.w);
  t.p0 = vec4f(c0 * t.p0.x + c1 * t.p0.y + c2 * t.p0.z + tr, p.p0.w);
  t.p1 = vec4f(c0 * t.p1.x + c1 * t.p1.y + c2 * t.p1.z + tr, t.p1.w);
  t.p2 = vec4f(c0 * t.p2.x + c1 * t.p2.y + c2 * t.p2.z + tr, t.p2.w);
  if (t.n0.w > 0.5) {
    // (Not made of length one each: hit_details turns the blend of the three.)
    t.n0 = vec4f(r0 * t.n0.x + r1 * t.n0.y + r2 * t.n0.z, 1.0);
    t.n1 = vec4f(r0 * t.n1.x + r1 * t.n1.y + r2 * t.n1.z, 1.0);
    t.n2 = vec4f(r0 * t.n2.x + r1 * t.n2.y + r2 * t.n2.z, 1.0);
  }
  return t;
}
// ---------------------------------------------------------------- N5: motion blur (scene/mod.rs, geometry/motion.rs, shutter.rs)
/// The time of the path being traced in the exposure, 0 (the shutter opens) to 1 (it closes).
var<private> shutterT: f32;
/// Vec4 of a moving part's record: its BVH (x: the root node, y and z: its triangles), the two quaternions, the two stretches (three rows each), the two translations.
const MOVE_VEC4 = 11u;
struct Pose { r0: vec3f, r1: vec3f, r2: vec3f, t: vec3f }
/// geometry/motion.rs \`Moving::at\`: the rotation by the normalised blend of the quaternions, the stretch and the translation blended, at \`time\`.
fn poseAt(at: u32, time: f32) -> Pose {
  let q = normalize(mix(surfaces[at + 1u], surfaces[at + 2u], time));
  let x = q.x; let y = q.y; let z = q.z; let w = q.w;
  let a0 = vec3f(1.0 - 2.0 * (y * y + z * z), 2.0 * (x * y - z * w), 2.0 * (x * z + y * w));
  let a1 = vec3f(2.0 * (x * y + z * w), 1.0 - 2.0 * (x * x + z * z), 2.0 * (y * z - x * w));
  let a2 = vec3f(2.0 * (x * z - y * w), 2.0 * (y * z + x * w), 1.0 - 2.0 * (x * x + y * y));
  let s0 = mix(surfaces[at + 3u].xyz, surfaces[at + 6u].xyz, time);
  let s1 = mix(surfaces[at + 4u].xyz, surfaces[at + 7u].xyz, time);
  let s2 = mix(surfaces[at + 5u].xyz, surfaces[at + 8u].xyz, time);
  return Pose(a0.x * s0 + a0.y * s1 + a0.z * s2, a1.x * s0 + a1.y * s1 + a1.z * s2, a2.x * s0 + a2.y * s1 + a2.z * s2, mix(surfaces[at + 9u].xyz, surfaces[at + 10u].xyz, time));
}
/// The moving parts: each one's BVH, in its own space, walked by the ray taken there.
fn walkMoving(o: vec3f, d: vec3f, lo: f32, any: bool, kind: u32, start: Hit) -> Hit {
  var h = start;
  for (var i = 0u; i < u32(sc.mot.z); i++) {
    let at = u32(sc.mot.y) + i * MOVE_VEC4;
    let p = poseAt(at, shutterT);
    let det = dot(p.r0, cross(p.r1, p.r2));
    if (det == 0.0) { continue; }
    let k = 1.0 / det;
    let c0 = cross(p.r1, p.r2) * k; let c1 = cross(p.r2, p.r0) * k; let c2 = cross(p.r0, p.r1) * k;
    let ov = o - p.t;
    h = walkBvh(u32(surfaces[at].x), c0 * ov.x + c1 * ov.y + c2 * ov.z, c0 * d.x + c1 * d.y + c2 * d.z, lo, h.t, any, kind, h, NOINST);
    if (any && h.tri != 0xffffffffu) { return h; }
  }
  return h;
}
/// Where the poses of the part of the record id are (it moves: its record holds its place among the moving parts, plus 1).
fn moverOf(id: u32) -> u32 { return u32(sc.mot.y) + (u32(surfaces[id * ${SURFACE_VEC4}u + 25u].y) - 1u) * MOVE_VEC4; }
/// The way from a part's mesh to the world (the rows m0 to m2, the translation in w) and back (i0 to i2): its record's, or, of a part that moves, where it is at the path's time (geometry/mod.rs \`instance_parts\`, \`world_of\`).
struct Place { m0: vec4f, m1: vec4f, m2: vec4f, i0: vec4f, i1: vec4f, i2: vec4f }
fn placeOf(id: u32) -> Place {
  if (MOTION) {
    if (surfaces[id * ${SURFACE_VEC4}u + 25u].y > 0.5) {
      let p = poseAt(moverOf(id), shutterT);
      let k = 1.0 / dot(p.r0, cross(p.r1, p.r2));
      let c0 = cross(p.r1, p.r2) * k; let c1 = cross(p.r2, p.r0) * k; let c2 = cross(p.r0, p.r1) * k;
      let back = -(c0 * p.t.x + c1 * p.t.y + c2 * p.t.z);
      return Place(vec4f(p.r0, p.t.x), vec4f(p.r1, p.t.y), vec4f(p.r2, p.t.z), vec4f(c0.x, c1.x, c2.x, back.x), vec4f(c0.y, c1.y, c2.y, back.y), vec4f(c0.z, c1.z, c2.z, back.z));
    }
  }
  let s = id * ${SURFACE_VEC4}u + 12u;
  return Place(surfaces[s + 1u], surfaces[s + 2u], surfaces[s + 3u], surfaces[s + 4u], surfaces[s + 5u], surfaces[s + 6u]);
}
/// A normal of the world in the part's mesh, and one of the mesh in the world (neither made unit); and a displacement of the mesh in the world.
fn intoMesh(at: Place, n: vec3f) -> vec3f { return at.m0.xyz * n.x + at.m1.xyz * n.y + at.m2.xyz * n.z; }
fn outOfMesh(at: Place, n: vec3f) -> vec3f { return at.i0.xyz * n.x + at.i1.xyz * n.y + at.i2.xyz * n.z; }
fn carried(at: Place, v: vec3f) -> vec3f { return vec3f(dot(at.m0.xyz, v), dot(at.m1.xyz, v), dot(at.m2.xyz, v)); }
/// A triangle of a moving part in the world, at the path's time: its corners by the pose, its normals by the inverse transpose (geometry/mod.rs \`hit_details\`).
fn movedTri(k: u32) -> Tri {
  var t = tris[k];
  let p = poseAt(moverOf(u32(t.p0.w)), shutterT);
  t.p0 = vec4f(vec3f(dot(p.r0, t.p0.xyz), dot(p.r1, t.p0.xyz), dot(p.r2, t.p0.xyz)) + p.t, t.p0.w);
  t.p1 = vec4f(vec3f(dot(p.r0, t.p1.xyz), dot(p.r1, t.p1.xyz), dot(p.r2, t.p1.xyz)) + p.t, t.p1.w);
  t.p2 = vec4f(vec3f(dot(p.r0, t.p2.xyz), dot(p.r1, t.p2.xyz), dot(p.r2, t.p2.xyz)) + p.t, t.p2.w);
  if (t.n0.w > 0.5) {
    let kd = 1.0 / dot(p.r0, cross(p.r1, p.r2));
    let m0 = cross(p.r1, p.r2); let m1 = cross(p.r2, p.r0); let m2 = cross(p.r0, p.r1);
    t.n0 = vec4f(vec3f(dot(m0, t.n0.xyz), dot(m1, t.n0.xyz), dot(m2, t.n0.xyz)) * kd, 1.0);
    t.n1 = vec4f(vec3f(dot(m0, t.n1.xyz), dot(m1, t.n1.xyz), dot(m2, t.n1.xyz)) * kd, 1.0);
    t.n2 = vec4f(vec3f(dot(m0, t.n2.xyz), dot(m1, t.n2.xyz), dot(m2, t.n2.xyz)) * kd, 1.0);
  }
  return t;
}
/// scene/mod.rs \`Camera::basis\` (forward, right, up) of a camera at \`pos\` looking at \`tgt\` with \`upv\` about up.
fn basisOf(pos: vec3f, tgt: vec3f, upv: vec3f) -> mat3x3f {
  var f = tgt - pos;
  let fl = length(f);
  f = select(vec3f(0.0, 1.0, 0.0), f / fl, fl > 0.0);
  var r = cross(f, upv);
  let rl = length(r);
  r = select(vec3f(0.0), r / rl, rl > 0.0);
  if (dot(r, r) < 0.5) { r = normalize(cross(f, select(vec3f(1.0, 0.0, 0.0), vec3f(0.0, 0.0, 1.0), abs(f.z) < 0.9))); }
  return mat3x3f(f, r, cross(r, f));
}
/// shutter.rs \`CameraMotion::ray\`: a ray of the camera as it is when the shutter opens, carried with the camera to where it is at \`time\`.
fn moveCamera(o: vec3f, d: vec3f, time: f32) -> mat2x3f {
  let b0 = basisOf(sc.eye.xyz, sc.tgt0.xyz, sc.upv0.xyz);
  let pos = mix(sc.eye.xyz, sc.eyeC.xyz, time);
  let b1 = basisOf(pos, mix(sc.tgt0.xyz, sc.tgt1.xyz, time), mix(sc.upv0.xyz, sc.upv1.xyz, time));
  let local = o - sc.eye.xyz;
  return mat2x3f(pos + b1[1] * dot(local, b0[1]) + b1[2] * dot(local, b0[2]) + b1[0] * dot(local, b0[0]), b1[1] * dot(d, b0[1]) + b1[2] * dot(d, b0[2]) + b1[0] * dot(d, b0[0]));
}
fn blocked(o: vec3f, d: vec3f, distance: f32) -> bool {
  let tmax = select(FAR, distance * 0.9999, distance < FAR);
  // The visible floor is in the way too (light from under it).
  if (sc.floor.x == 1.0 && d.z != 0.0) { let t = (sc.floor.y - o.z) / d.z; if (t > EPS && t < tmax) { return true; } }
  return traceShadow(o, d, tmax, true).tri != 0xffffffffu;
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

// ---------------------------------------------------------------- M7: thin films (bsdf/film.rs)
// One or two transparent layers over a dielectric or a metal: the characteristic matrix of Born and Wolf (Macleod's admittances), at 12 wavelengths
// summed into linear sRGB. film = (d1, n1, d2, n2): thicknesses in nm and indices, from the outside in; 0: no layer.
const FILM_L = array<f32, 12>(400.0, 430.0, 460.0, 490.0, 520.0, 550.0, 580.0, 610.0, 640.0, 670.0, 700.0, 730.0);
const FILM_W = array<vec3f, 12>(vec3f(0.0015490, -0.0019628, 0.0185296), vec3f(0.0548600, -0.0601120, 0.4349609), vec3f(-0.0025592, -0.0315263, 0.5214308), vec3f(-0.1379470, 0.1216643, 0.1304402), vec3f(-0.2637185, 0.3833587, -0.0139759), vec3f(-0.0353346, 0.4201970, -0.0452686), vec3f(0.4354699, 0.2052624, -0.0319869), vec3f(0.6175339, -0.0078343, -0.0110737), vec3f(0.2823225, -0.0272040, -0.0023410), vec3f(0.0454163, -0.0024712, -0.0005962), vec3f(0.0023988, 0.0005481, -0.0001097), vec3f(0.0000090, 0.0000801, -0.0000094));
fn cmul(a: vec2f, b: vec2f) -> vec2f { return vec2f(a.x * b.x - a.y * b.y, a.x * b.y + a.y * b.x); }
fn cdiv(a: vec2f, b: vec2f) -> vec2f { let d = max(dot(b, b), 1e-30); return vec2f(a.x * b.x + a.y * b.y, a.y * b.x - a.x * b.y) / d; }
fn csqrt(a: vec2f) -> vec2f {
  let m = sqrt(dot(a, a)); let re = sqrt(max(0.5 * (m + a.x), 0.0)); let im = sqrt(max(0.5 * (m - a.x), 0.0));
  return vec2f(re, select(im, -im, a.y < 0.0));
}
/// cos of the ray in a medium of index n (Snell from s0 = n0 sin t0), on the branch of the wave that does not grow.
fn cosIn(n: vec2f, s0: f32) -> vec2f {
  let q = cdiv(vec2f(s0 * s0, 0.0), cmul(n, n));
  var c = csqrt(vec2f(1.0 - q.x, -q.y));
  let y = cmul(n, c);
  if (y.y > 0.0 || (y.y == 0.0 && y.x < 0.0)) { c = -c; }
  return c;
}
/// The reflectance of the stack at one wavelength, averaged over the two polarisations (reflectance_at).
fn filmAt(l: f32, cos0: f32, n0: f32, film: vec4f, sub: vec2f) -> f32 {
  let c0 = clamp(cos0, 1e-4, 1.0);
  let s0 = n0 * sqrt(max(0.0, 1.0 - c0 * c0));
  let cs = cosIn(sub, s0);
  var cl0 = vec2f(1.0, 0.0); var cl1 = vec2f(1.0, 0.0);
  if (film.x > 0.0) { cl0 = cosIn(vec2f(film.y, 0.0), s0); }
  if (film.z > 0.0) { cl1 = cosIn(vec2f(film.w, 0.0), s0); }
  var total = 0.0;
  for (var pol = 0u; pol < 2u; pol++) {
    let p = pol == 1u;
    var eta0 = vec2f(n0 * c0, 0.0); if (p) { eta0 = vec2f(n0 / c0, 0.0); }
    var b = vec2f(1.0, 0.0);
    var c = cmul(sub, cs); if (p) { c = cdiv(sub, cs); }
    for (var j = 1; j >= 0; j--) {
      var d = film.x; var n = film.y; var cj = cl0;
      if (j == 1) { d = film.z; n = film.w; cj = cl1; }
      if (d <= 0.0) { continue; }
      let nj = vec2f(n, 0.0);
      var etaj = cmul(nj, cj); if (p) { etaj = cdiv(nj, cj); }
      let delta = cmul(nj, cj) * (TAU * d / l);
      let a = delta.x - TAU * floor(delta.x / TAU);
      let eb = exp(delta.y); let emb = exp(-delta.y);
      let ch = 0.5 * (eb + emb); let sh = 0.5 * (eb - emb);
      let cosD = vec2f(cos(a) * ch, -sin(a) * sh);
      let sinD = vec2f(sin(a) * ch, cos(a) * sh);
      let iSin = vec2f(-sinD.y, sinD.x);
      let nb = cmul(cosD, b) + cmul(cdiv(iSin, etaj), c);
      let nc = cmul(cmul(iSin, etaj), b) + cmul(cosD, c);
      b = nb; c = nc;
    }
    let eb0 = cmul(eta0, b);
    let num = eb0 - c; let den = eb0 + c;
    total += dot(num, num) / max(dot(den, den), 1e-30);
  }
  return clamp(0.5 * total, 0.0, 1.0);
}
/// The film's reflectance in linear sRGB over a dielectric of index n2, from a medium of index n0.
fn filmDielectric(film: vec4f, cos0: f32, n0: f32, n2: f32) -> vec3f {
  var o = vec3f(0.0);
  for (var i = 0u; i < 12u; i++) { o += FILM_W[i] * filmAt(FILM_L[i], cos0, n0, film, vec2f(n2, 0.0)); }
  return clamp(o, vec3f(0.0), vec3f(1.0));
}
/// ... and over a metal of (n, k) per channel, in air: nk interpolated between the anchors of blue (450 nm), green (550) and red (620).
fn filmMetal(film: vec4f, cos0: f32, nkR: vec2f, nkG: vec2f, nkB: vec2f) -> vec3f {
  var o = vec3f(0.0);
  for (var i = 0u; i < 12u; i++) {
    let l = FILM_L[i];
    var nk = nkR;
    if (l <= 450.0) { nk = nkB; }
    else if (l <= 550.0) { nk = mix(nkB, nkG, (l - 450.0) / 100.0); }
    else if (l <= 620.0) { nk = mix(nkG, nkR, (l - 550.0) / 70.0); }
    o += FILM_W[i] * filmAt(l, cos0, 1.0, film, vec2f(nk.x, -nk.y));
  }
  return clamp(o, vec3f(0.0), vec3f(1.0));
}

// ---------------------------------------------------------------- the surface (bsdf.rs, opaque)
struct Surface {
  diffuse: vec3f, metallic: f32, f0m: vec3f, dielectric: f32, f90m: vec3f, f0: f32,
  f90: f32, ax: f32, ay: f32, a2: f32, iso: f32, coat: f32, coatA: f32, specular: f32,
  ms: vec3f, msNorm: f32, coatMs: f32, coatNorm: f32, mean: f32, tangent: f32,
  base: vec4f, baseMs: f32, coatLA: f32, coatLMs: f32, coatLS: f32, centre: vec3f, norm: f32, axis: vec3f, xAxis: vec3f,
  // G6, the clear part: its weight, the index across it, the width whose energy is given back (below 0: none), a thin wall; its colour.
  clear: f32, eta: f32, clearA: f32, thin: f32, tint: vec3f,
  // M4: the edge tint of its metal and whether the metal has one (its Fresnel is then the conductor's, \`f0m\` is its reflectivity).
  edge: vec3f, conductor: f32,
  // M5a: the sheen of woven fibres, its colour times its strength (black: none).
  sheen: vec3f,
  // M7: the thin film (d1, n1, d2, n2; d1 and d2 both 0: none) and the index of the dielectric under it.
  film: vec4f, filmIor: f32,
}
fn load(i: u32) -> Surface {
  let b = i * ${SURFACE_VEC4}u;
  let v0 = surfaces[b]; let v1 = surfaces[b + 1u]; let v2 = surfaces[b + 2u]; let v3 = surfaces[b + 3u]; let v4 = surfaces[b + 4u]; let v5 = surfaces[b + 5u];
  let v6 = surfaces[b + 6u]; let v7 = surfaces[b + 7u]; let v8 = surfaces[b + 8u]; let v9 = surfaces[b + 9u];
  return Surface(v0.xyz, v0.w, v1.xyz, v1.w, v2.xyz, v2.w, v3.x, v3.y, v3.z, v3.w, v4.x, v4.y, v4.z, v4.w, v5.xyz, v5.w, v6.x, v6.y, v6.z, v6.w,
    v7, v8.x, v8.y, v8.z, v8.w, v9.xyz, v9.w, surfaces[b + 10u].xyz, surfaces[b + 11u].xyz, 0.0, 1.0, -1.0, 0.0, vec3f(1.0), surfaces[b + 26u].xyz, surfaces[b + 26u].w, vec3f(0.0), surfaces[b + 27u], surfaces[b + 28u].x);
}
fn filmOn(film: vec4f) -> bool { return FILM && film.x + film.z > 0.0; }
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
// M4: Gulbrandsen's artist-friendly conductor (bsdf/conductor.rs): (n, k) of a channel from its reflectivity and edge tint, and the
// Fresnel equations for an absorbing medium, averaged over the two polarisations.
fn artistNk(reflectivity: f32, edge: f32) -> vec2f {
  let r = clamp(reflectivity, 0.0, 0.9999); let g = clamp(edge, 0.0, 1.0); let sr = sqrt(r);
  let n = g * ((1.0 - r) / (1.0 + r)) + (1.0 - g) * ((1.0 + sr) / (1.0 - sr));
  let k2 = max(0.0, ((n + 1.0) * (n + 1.0) * r - (n - 1.0) * (n - 1.0)) / (1.0 - r));
  return vec2f(n, sqrt(k2));
}
fn conductorFresnel(cosI: f32, nk: vec2f) -> f32 {
  let c = clamp(cosI, 0.0, 1.0); let c2 = c * c; let s2 = 1.0 - c2;
  let t = nk.x * nk.x - nk.y * nk.y - s2;
  let w2 = sqrt(t * t + 4.0 * nk.x * nk.x * nk.y * nk.y);
  let a = sqrt(max(0.0, 0.5 * (w2 + t)));
  let rs = (w2 - 2.0 * a * c + c2) / max(1e-12, w2 + 2.0 * a * c + c2);
  let up = c2 * w2 + s2 * s2; let cross = 2.0 * a * c * s2;
  let rp = rs * (up - cross) / max(1e-12, up + cross);
  return clamp(0.5 * (rs + rp), 0.0, 1.0);
}
fn conductor3(reflectivity: vec3f, edge: vec3f, c: f32) -> vec3f {
  return vec3f(conductorFresnel(c, artistNk(reflectivity.x, edge.x)), conductorFresnel(c, artistNk(reflectivity.y, edge.y)), conductorFresnel(c, artistNk(reflectivity.z, edge.z)));
}
/// The hemispherical average of the conductor's Fresnel, \`2 ∫ F(μ) μ dμ\`, by the same 8 nodes as the engine's.
fn conductorAverage3(reflectivity: vec3f, edge: vec3f) -> vec3f {
  var sum = vec3f(0.0);
  for (var i = 0u; i < 8u; i++) { let g = GAUSS[i]; sum += conductor3(reflectivity, edge, g.x) * (2.0 * g.x * g.y); }
  return sum;
}
fn fresnel(s: Surface, c: f32) -> vec3f {
  if (filmOn(s.film)) {
    // M7: the film's reflectance over the dielectric and over the metal (its conductor, the brightest edge when it has no tint), by their weights.
    var o = filmDielectric(s.film, c, 1.0, s.filmIor) * s.dielectric;
    if (s.metallic > 0.0) {
      let e = select(vec3f(1.0), s.edge, s.conductor > 0.5);
      o += filmMetal(s.film, c, artistNk(s.f0m.x, e.x), artistNk(s.f0m.y, e.y), artistNk(s.f0m.z, e.z)) * s.metallic;
    }
    return o;
  }
  let m = fifth(c);
  let d = vec3f(s.f0 + (s.f90 - s.f0) * m);
  if (!GLASS && s.metallic <= 0.0) { return d * s.dielectric; }
  var metal = mix(s.f0m, s.f90m, m);
  if (s.conductor > 0.5) { metal = conductor3(s.f0m, s.edge, c); }
  return d * s.dielectric + metal * s.metallic;
}
fn coatFresnel(s: Surface, c: f32) -> f32 { return s.coat * (0.04 + 0.96 * fifth(c)); }
fn lost(alpha: f32, mu: f32) -> f32 { return max(0.0, 1.0 - look(0u, mu, alpha)); }

// G6: the clear part (bsdf.rs: \`fresnel_dielectric\`, \`refract\`, \`eval_refraction\`, \`refraction_pdf\`, \`sample_clear\`).
fn dielectricF(cosine: f32, eta: f32) -> f32 {
  let c = clamp(cosine, 0.0, 1.0); let s2 = (1.0 - c * c) / (eta * eta);
  if (s2 >= 1.0) { return 1.0; }
  let t = sqrt(1.0 - s2); let a = (c - eta * t) / (c + eta * t); let b = (eta * c - t) / (eta * c + t);
  return 0.5 * (a * a + b * b);
}
fn clearFresnel(s: Surface, c: f32) -> f32 {
  if (filmOn(s.film)) { return clamp(lum(clearFilm(s, c)), 0.0, 1.0); }
  let r = dielectricF(c, s.eta); return select(r, 2.0 * r / (1.0 + r), s.thin > 0.5);
}
/// M7: the film's reflectance of the clear part's interface (R' of the sheet when it is a thin wall), per channel; the plain Fresnel without a film.
fn clearFilm(s: Surface, c: f32) -> vec3f {
  if (!filmOn(s.film)) { let p = dielectricF(c, s.eta); return vec3f(select(p, 2.0 * p / (1.0 + p), s.thin > 0.5)); }
  let r = filmDielectric(s.film, c, max(1.0, 1.0 / s.eta), max(1.0, s.eta));
  return select(r, 2.0 * r / (vec3f(1.0) + r), s.thin > 0.5);
}
fn reflectChance(s: Surface, wo: vec3f, ch: f32) -> f32 { if (s.clearA >= 0.0) { return clearFresnel(s, ch); } return min(clearFresnel(s, wo.z), 0.99); }
/// energy.rs \`clear_albedo\`, and what the lobe is times for it.
fn giveBack(s: Surface, mu: f32) -> f32 {
  if (s.clearA < 0.0) { return 1.0; }
  let ior = max(s.eta, 1.0 / s.eta);
  let t = clamp((ior - 1.0) / (ior + 1.0) * 2.0, 0.0, 1.0) * 16.0; let k = min(u32(t), 15u);
  let base = u32(sc.grid.w) + select(17u, 0u, s.eta >= 1.0) * 1024u + k * 1024u;
  return 1.0 / max(0.05, mix(look(base, mu, s.clearA), look(base + 1024u, mu, s.clearA), t - f32(k)));
}
/// What a straight ray keeps of its light through a thin wall of m (Bsdf::straight_transmittance).
fn straight(m: Mat, cosine: f32) -> vec3f {
  if (m.thin < 0.5 && m.ior >= 1.0001) { return vec3f(0.0); }
  let c = min(abs(cosine), 1.0); let r = dielectricF(c, max(1.0, m.ior));
  if (filmOn(m.film)) {
    // M7: what the film does not reflect, per channel.
    let rf = filmDielectric(m.film, c, 1.0, max(1.0, m.ior));
    let metallic = select(clamp(m.metallic, 0.0, 1.0), 0.0, m.glass > 0.5);
    return clamp(m.base, vec3f(0.0), vec3f(1.0)) * ((1.0 - metallic) * clamp(m.transmission, 0.0, 1.0) * (1.0 - clamp(m.coat, 0.0, 1.0) * (0.04 + 0.96 * fifth(c)))) * (vec3f(1.0) - 2.0 * rf / (vec3f(1.0) + rf));
  }
  let metallic = select(clamp(m.metallic, 0.0, 1.0), 0.0, m.glass > 0.5);
  return clamp(m.base, vec3f(0.0), vec3f(1.0)) * ((1.0 - metallic) * clamp(m.transmission, 0.0, 1.0) * (1.0 - clamp(m.coat, 0.0, 1.0) * (0.04 + 0.96 * fifth(c))) * (1.0 - 2.0 * r / (1.0 + r)));
}

/// Chances of the coat, the specular lobe, the cosine (diffuse and multiple scattering) and the clear part.
fn chances(s: Surface, wo: vec3f) -> vec4f {
  let coat = coatFresnel(s, wo.z);
  let below = 1.0 - coat;
  var w = vec4f(coat, 0.0, below * lum(s.diffuse) * basePasses(s, wo.z), 0.0);
  if (GLASS) { w.w = below * s.clear; }
  if (WOVEN) { w.z += below * lum(s.sheen) * SHEEN_CHOICE; }
  if (s.specular > 0.0) { w.y = below * lum(fresnel(s, wo.z)); }
  if (s.msNorm > 0.0) { w.z += below * lum(s.ms) * lost(s.mean, wo.z); }
  if (s.coatNorm > 0.0) { w.z += s.coatMs * lost(s.coatA, wo.z); }
  let total = w.x + w.y + w.z + w.w;
  return select(vec4f(0.0), w / total, total > 0.0);
}
struct Eval { f: vec3f, pdf: f32 }
// M5a (bsdf.rs \`sheen_f\`): the sheen of woven fibres: Estevez and Kulla's Charlie distribution at roughness one half, over Neubelt and Pettineo's visibility.
const SHEEN_MAX = 0.36;
const SHEEN_CHOICE = 0.4;
fn sheenF(s: Surface, wo: vec3f, wi: vec3f) -> vec3f {
  let h = normalize(wo + wi);
  let d = max(1.0 - h.z * h.z, 0.0) / PI;
  let v = 1.0 / (4.0 * (wo.z + wi.z - wo.z * wi.z));
  return s.sheen * (d * v);
}
fn respond(s: Surface, wo: vec3f, wi: vec3f, w: vec4f, diffuseOnly: bool) -> Eval {
  if (GLASS && wo.z > 0.0 && wi.z < 0.0 && s.clear > 0.0 && s.thin < 0.5) {
    // Refraction, with the 1/η² of radiance.
    var h = normalize(wo + wi * s.eta); if (h.z < 0.0) { h = -h; }
    let co = dot(wo, h); let ci = dot(wi, h);
    if (!(co > 0.0 && ci < 0.0)) { return Eval(vec3f(0.0), 0.0); }
    let iso = s.iso > 0.5; let d = ggxD(h, s.ax, s.ay, s.a2, iso); let lo = lambda(wo, s.ax, s.ay, s.a2, iso); let li = lambda(wi, s.ax, s.ay, s.a2, iso);
    let den = co + s.eta * ci;
    let k = d * -ci * co / (wo.z * den * den);
    var kept = vec3f(1.0 - dielectricF(co, s.eta));
    if (filmOn(s.film)) { kept = vec3f(1.0) - clearFilm(s, co); }
    let f = kept * (k * giveBack(s, wo.z) / ((1.0 + lo + li) * -wi.z));
    return Eval(s.tint * select(s.clear * coatPasses(s, wo.z) * f, vec3f(0.0), diffuseOnly), w.w * (1.0 - reflectChance(s, wo, co)) * k * s.eta * s.eta / (1.0 + lo));
  }
  if (wo.z <= 0.0 || wi.z <= 0.0) { return Eval(vec3f(0.0), 0.0); }
  let under = coatPasses(s, wo.z) * coatPasses(s, wi.z);
  var diffuse = s.diffuse * (basePasses(s, wo.z) * basePasses(s, wi.z) * s.norm / PI);
  if (WOVEN && peak(s.sheen) > 0.0) { diffuse += sheenF(s, wo, wi); }
  var below = diffuse;
  var top = 0.0;
  var pdf = w.z * wi.z / PI;
  let h = normalize(wo + wi);
  let c = max(0.0, dot(wo, h));
  let iso = s.iso > 0.5;
  if (s.specular > 0.0 || (GLASS && s.clear > 0.0)) {
    let d = ggxD(h, s.ax, s.ay, s.a2, iso); let lo = lambda(wo, s.ax, s.ay, s.a2, iso); let li = lambda(wi, s.ax, s.ay, s.a2, iso);
    if (s.specular > 0.0) {
      below += fresnel(s, c) * (d / ((1.0 + lo + li) * 4.0 * wo.z * wi.z));
      pdf += w.y * d / ((1.0 + lo) * 4.0 * wo.z);
    }
    if (GLASS && s.clear > 0.0) {
      below += clearFilm(s, c) * (s.clear * giveBack(s, wo.z) * d / ((1.0 + lo + li) * 4.0 * wo.z * wi.z));
      pdf += w.w * reflectChance(s, wo, c) * d / ((1.0 + lo) * 4.0 * wo.z);
    }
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
/// G12 (Bsdf::eval and pdf with a forward lobe): the particle's lobe over the surface's, each by its share.
fn respondF(s: Surface, wo: vec3f, wi: vec3f, w: vec4f, diffuseOnly: bool, fs: f32, fg: f32, fa: vec3f) -> Eval {
  let e = respond(s, wo, wi, w, diffuseOnly);
  if (!(EFFECTS && fs > 0.0)) { return e; }
  if (wo.z <= 0.0) { return Eval(vec3f(0.0), 0.0); }
  let cosv = abs(wi.z);
  let ph = forwardPhase(fg, -dot(wi, wo));
  var lobe = vec3f(0.0);
  if (cosv > 1.0e-6) { lobe = fa * (fs * ph / cosv); }
  return Eval(e.f * (1.0 - fs) + lobe, e.pdf * (1.0 - fs) + ph * fs);
}
/// The next direction in the local frame (z 0: none; below: through the surface). A thin wall's straight way is -wo itself.
fn scatter(s: Surface, wo: vec3f, w: vec4f, u: vec2f) -> vec3f {
  lobeNarrow = false;
  if (GLASS && w.w > 0.0 && u.x >= w.x + w.y + w.z) {
    lobeNarrow = max(s.ax, s.ay) <= NARROW_ALPHA;
    var v = vec2f(clamp((u.x - w.x - w.y - w.z) / w.w, 0.0, 0.99999994), u.y);
    var reflects = false; var h: vec3f;
    if (s.clearA >= 0.0) { h = vndf(wo, s.ax, s.ay, v); reflects = rnd() < clearFresnel(s, dot(wo, h)); }
    else {
      let r = reflectChance(s, wo, 1.0); reflects = v.x < r;
      if (!reflects && s.thin > 0.5) { return -wo; }
      v.x = min(select((v.x - r) / (1.0 - r), v.x / r, reflects), 0.99999994);
      h = vndf(wo, s.ax, s.ay, v);
    }
    let c = dot(wo, h);
    if (reflects) { let l = h * (2.0 * c) - wo; return select(vec3f(0.0), l, l.z > 0.0); }
    let s2 = (1.0 - c * c) / (s.eta * s.eta);
    if (s2 >= 1.0) { return vec3f(0.0); }
    let l = normalize(h * (c / s.eta - sqrt(1.0 - s2)) - wo / s.eta);
    return select(vec3f(0.0), l, l.z < 0.0);
  }
  if (u.x < w.x + w.y) {
    var h: vec3f;
    if (u.x < w.x) { lobeNarrow = s.coatA <= NARROW_ALPHA; h = vndf(wo, s.coatA, s.coatA, vec2f(u.x / w.x, u.y)); } else { lobeNarrow = max(s.ax, s.ay) <= NARROW_ALPHA; h = vndf(wo, s.ax, s.ay, vec2f((u.x - w.x) / w.y, u.y)); }
    let l = h * (2.0 * dot(wo, h)) - wo;
    return select(vec3f(0.0), l, l.z > 0.0);
  }
  if (w.z > 0.0) { return cosine(vec2f(clamp((u.x - w.x - w.y) / w.z, 0.0, 0.99999994), u.y)); }
  return vec3f(0.0);
}

// ---------------------------------------------------------------- a surface from a material's numbers (G5; Bsdf::surface_at, bsdf/energy.rs)
struct Mat {
  base: vec3f, roughness: f32, metallic: f32, ior: f32, coat: f32, coatRoughness: f32, anisotropy: f32, opacity: f32, transmission: f32, emitter: f32, emission: vec3f, images: f32,
  // G6: the absorption of its inside by mm; a thin wall; a glass; the Abbe number (0: no dispersion); it has an absorption distance.
  sigma: vec3f, thin: f32, glass: f32, abbe: f32, absorbs: f32,
  // G9: where the record of its solid is (0: none).
  medium: f32,
  // M5a: the sheen of its fibres, set by a woven pattern (0: none).
  sheen: f32,
  // M7: its thin film (d1, n1, d2, n2) and its dielectric's index. Not in the material's block but in the part's record: whoever calls straight() sets it from there.
  film: vec4f, filmIor: f32,
}
fn matAt(b: u32) -> Mat {
  let v0 = surfaces[b]; let v1 = surfaces[b + 1u]; let v2 = surfaces[b + 2u]; let v3 = surfaces[b + 3u]; let v5 = surfaces[b + 5u]; let v6 = surfaces[b + 6u];
  return Mat(v0.xyz, v0.w, v1.x, v1.y, v1.z, v1.w, v2.x, v2.y, v2.z, v2.w, v3.xyz, v3.w, v5.xyz, v5.w, v6.x, v6.y, v6.z, v6.w, 0.0, vec4f(0.0), 1.0);
}
const MIN_ALPHA = 1e-3;
const MIN_COMPENSATED = 2e-3;
fn average(base: u32, alpha: f32) -> f32 {
  let t = clamp(sqrt(max(0.0, alpha)), 0.0, 1.0) * 31.0; let i = min(u32(t), 30u);
  return mix(tables[base + i], tables[base + i + 1u], t - f32(i));
}
fn multipleAverage(f: f32, e: f32) -> f32 {
  let d = 1.0 - f * (1.0 - e);
  return select(0.0, f * f * e / d, d > 0.0);
}
fn multiple(f0: f32, f90: f32, e: f32) -> f32 { return multipleAverage(f0 + (f90 - f0) / 21.0, e); }
/// Layer::new: its norm (alpha < 0: smooth).
fn layerNorm(f0: f32, f90: f32, strength: f32, alpha: f32, ms: f32) -> f32 {
  var a = f0 + (f90 - f0) / 21.0;
  if (alpha >= 0.0) { let e = average(2304u, alpha); a = f0 * e + (f90 - f0) * average(2336u, alpha) + ms * (1.0 - e); }
  return 1.0 / (1.0 - min(a * strength, 0.999));
}
const GAUSS = array<vec2f, 8>(vec2f(0.019855072, 0.05061427), vec2f(0.10166676, 0.11119052), vec2f(0.2372338, 0.15685332), vec2f(0.40828268, 0.18134189), vec2f(0.5917173, 0.18134189), vec2f(0.7627662, 0.15685332), vec2f(0.8983332, 0.11119052), vec2f(0.9801449, 0.05061427));
/// What scene.ts \`surfaceRecord\` works out once, at a point, met from outside or from inside (a clear solid tells); \`was\` keeps the axes of the part.
fn principled(m: Mat, was: Surface, outside: bool) -> Surface {
  var s = was;
  let base = clamp(m.base, vec3f(0.0), vec3f(1.0));
  s.metallic = clamp(m.metallic, 0.0, 1.0);
  if (GLASS && m.glass > 0.5) { s.metallic = 0.0; }
  var opaque = (1.0 - s.metallic) * (1.0 - clamp(m.transmission, 0.0, 1.0));
  // M5a (bsdf.rs): the sheen of woven fibres sits over the rest, which keeps what it leaves.
  s.sheen = vec3f(0.0);
  var kept = 1.0;
  if (WOVEN && m.sheen > 0.0 && !(GLASS && m.glass > 0.5)) {
    s.sheen = (vec3f(0.3) + 0.7 * base) * clamp(m.sheen, 0.0, 1.0);
    kept = 1.0 - peak(s.sheen) * SHEEN_MAX;
  }
  opaque *= kept;
  let r = (max(1.0, m.ior) - 1.0) / (max(1.0, m.ior) + 1.0);
  s.f0 = r * r; s.f90 = min(1.0, 50.0 * s.f0);
  // M7 (Bsdf::surface_at): the energy tables know the film by its largest reflectance over the dielectric, at a few angles.
  s.film = was.film; s.filmIor = max(1.0, m.ior);
  if (filmOn(was.film) && (1.0 - s.metallic) * (1.0 - clamp(m.transmission, 0.0, 1.0)) > 0.0) {
    var peakF = 0.0;
    for (var i = 0u; i < 3u; i++) { peakF = max(peakF, peak(filmDielectric(was.film, 1.0 - 0.2 * f32(i), 1.0, s.filmIor))); }
    s.f0 = clamp(peakF, 0.0, 1.0); s.f90 = min(1.0, 50.0 * s.f0);
  }
  let rough = clamp(m.roughness, 0.0, 1.0); let alpha = max(MIN_ALPHA, rough * rough);
  let a = clamp(m.anisotropy, 0.0, 1.0);
  s.ax = alpha; s.ay = alpha; s.a2 = alpha * alpha; s.iso = 1.0; s.mean = alpha;
  if (a > 0.0) { let k = sqrt(1.0 - 0.9 * a); s.ax = max(MIN_ALPHA, alpha / k); s.ay = max(MIN_ALPHA, alpha * k); s.iso = 0.0; s.mean = sqrt(s.ax * s.ay); }
  let cr = clamp(m.coatRoughness, 0.0, 1.0);
  s.coat = clamp(m.coat, 0.0, 1.0); s.coatA = max(MIN_ALPHA, cr * cr);
  s.diffuse = base * opaque; s.f0m = base; s.f90m = min(vec3f(1.0), 50.0 * base);
  s.dielectric = select(kept, opaque, s.metallic > 0.0);
  if (GLASS) {
    let ior = max(1.0, m.ior);
    s.clear = (1.0 - s.metallic) * clamp(m.transmission, 0.0, 1.0);
    s.thin = select(0.0, 1.0, m.thin > 0.5 || ior < 1.0001);
    s.eta = select(1.0 / ior, ior, s.thin > 0.5 || outside);
    s.tint = base; if (s.thin < 0.5) { s.tint = select(sqrt(base), vec3f(1.0), m.absorbs > 0.5); }
    if (s.clear > 0.0) {
      s.dielectric = opaque;
      if (s.thin < 0.5 && !outside) { s.coat = 0.0; }
    }
    s.clearA = select(-1.0, s.mean, s.clear > 0.0 && s.thin < 0.5 && s.mean >= MIN_COMPENSATED);
  }
  s.specular = select(0.0, 1.0, (s.f90 > 0.0 && opaque > 0.0) || s.metallic > 0.0);
  s.ms = vec3f(0.0); s.msNorm = 0.0;
  var under = 0.0;
  if (s.specular > 0.0 && s.mean >= MIN_COMPENSATED) {
    let e = average(2304u, s.mean);
    if (1.0 - e > 1e-6) {
      under = multiple(s.f0, s.f90, e);
      if (opaque > 0.0) { s.ms = vec3f(opaque * under); }
      if (s.metallic > 0.0) {
        if (s.conductor > 0.5) { let avg = conductorAverage3(base, s.edge); s.ms += s.metallic * vec3f(multipleAverage(avg.x, e), multipleAverage(avg.y, e), multipleAverage(avg.z, e)); }
        else { s.ms += s.metallic * vec3f(multiple(base.x, s.f90m.x, e), multiple(base.y, s.f90m.y, e), multiple(base.z, s.f90m.z, e)); }
      }
      if (peak(s.ms) > 0.0) { s.msNorm = 1.0 / (PI * (1.0 - e)); } else { s.ms = vec3f(0.0); under = 0.0; }
    }
  }
  s.coatMs = 0.0; s.coatNorm = 0.0;
  var over = 0.0;
  if (s.coat > 0.0 && s.coatA >= MIN_COMPENSATED) {
    let e = average(2304u, s.coatA);
    if (1.0 - e > 1e-6) { over = multiple(0.04, 1.0, e); s.coatMs = s.coat * over; s.coatNorm = 1.0 / (PI * (1.0 - e)); }
  }
  s.base = vec4f(0.0, 0.0, 0.0, -1.0); s.baseMs = 0.0; s.coatLA = -1.0; s.coatLMs = 0.0; s.coatLS = 0.0; s.norm = 1.0;
  let below = peak(s.diffuse) > 0.0 && s.f90 > 0.0;
  if (below) {
    s.base = vec4f(s.f0, s.f90, 1.0, select(-1.0, s.mean, s.mean >= MIN_COMPENSATED)); s.baseMs = under;
    s.norm = layerNorm(s.f0, s.f90, 1.0, s.base.w, under);
  }
  if (s.coat > 0.0) {
    s.coatLA = select(-1.0, s.coatA, s.coatA >= MIN_COMPENSATED); s.coatLMs = over; s.coatLS = s.coat;
    if (below) {
      var sum = 0.0;
      for (var i = 0u; i < 8u; i++) { let g = GAUSS[i]; sum += g.y * 2.0 * g.x * basePasses(s, g.x) * coatPasses(s, g.x); }
      s.norm = 1.0 / max(0.001, sum);
    } else { s.norm = layerNorm(0.04, 1.0, s.coat, s.coatLA, over); }
  }
  return s;
}

// ---------------------------------------------------------------- images (G5; texture/image.rs)
fn imageWord(image: u32, k: u32) -> u32 { return texels[image * ${IMAGE_HEADER}u + k]; }
fn levelSize(image: u32, level: u32) -> vec2u { return max(vec2u(imageWord(image, 0u), imageWord(image, 1u)) >> vec2u(level), vec2u(1u)); }
fn back(u: f32, wrap: u32) -> f32 {
  if (!(abs(u) < FAR)) { return 0.0; }
  if (wrap == 1u) { return clamp(u, 0.0, 1.0); }
  if (wrap == 2u) { return u - 2.0 * floor(u * 0.5); }
  return u - floor(u);
}
fn within(i: i32, n: i32, wrap: u32) -> i32 {
  if (wrap == 1u) { return clamp(i, 0, n - 1); }
  let p = select(n, 2 * n, wrap == 2u); let m = ((i % p) + p) % p;
  return select(2 * n - 1 - m, m, m < n);
}
fn texel(from0: u32, w: i32, x: i32, y: i32, srgb: bool) -> vec4f {
  let c = unpack4x8unorm(texels[from0 + u32(y * w + x)]);
  return select(c, vec4f(linear(c.rgb), c.a), srgb);
}
fn bilinear(image: u32, level: u32, uv: vec2f, wrap: u32) -> vec4f {
  let size = vec2i(levelSize(image, level)); let start = imageWord(image, 4u + level); let srgb = imageWord(image, 3u) == 1u;
  let f = vec2f(back(uv.x, wrap), back(1.0 - uv.y, wrap)) * vec2f(size) - 0.5;
  let o = floor(f); let t = f - o; let a = vec2i(o);
  let x0 = within(a.x, size.x, wrap); let x1 = within(a.x + 1, size.x, wrap); let y0 = within(a.y, size.y, wrap); let y1 = within(a.y + 1, size.y, wrap);
  return mix(
    mix(texel(start, size.x, x0, y0, srgb), texel(start, size.x, x1, y0, srgb), t.x),
    mix(texel(start, size.x, x0, y1, srgb), texel(start, size.x, x1, y1, srgb), t.x), t.y);
}
/// The image at a level of detail: one level, or the two around it. One place reads the texels, in loops: the drivers'
/// compilers write every call out whole, and many of them took half a minute.
fn sampleImage(image: u32, uv: vec2f, lod: f32, wrap: u32) -> vec4f {
  let last = imageWord(image, 2u) - 1u;
  var level = 0u; var t = 0.0;
  if (lod > 0.0) { let l = min(lod, f32(last)); level = u32(l); t = l - floor(l); }
  var out = bilinear(image, level, uv, wrap);
  if (t > 0.0) { out = mix(out, bilinear(image, level + 1u, uv, wrap), t); }
  return out;
}
fn lodOf(image: u32, du: vec3f, dv: vec3f, dx: vec3f, dy: vec3f) -> f32 {
  let size = vec2f(levelSize(image, 0u));
  let a = vec2f(dot(du, dx), dot(dv, dx)) * size; let b = vec2f(dot(du, dy), dot(dv, dy)) * size;
  let r = max(dot(a, a), dot(b, b));
  if (!(r > 1.0)) { return 0.0; }
  return 0.5 * log2(min(r, FAR));
}

// ---------------------------------------------------------------- where an image falls (G5; texture/mapping.rs)
/// The hit in the part's own space (shade.rs \`Local\`).
struct Local { p: vec3f, n: vec3f, uv: array<vec2f, 2>, gu: array<vec3f, 2>, gv: array<vec3f, 2> }
struct Coord { uv: vec2f, weight: f32, du: vec3f, dv: vec3f }
fn axisOf(i: u32) -> vec3f { return vec3f(f32(i == 0u), f32(i == 1u), f32(i == 2u)); }
/// The k-th way a point reads a slot's image (three for a box projection).
fn coordOf(s: u32, l: ptr<function, Local>, k: u32) -> Coord {
  let a = surfaces[s]; let b = surfaces[s + 1u]; let c = surfaces[s + 2u];
  let kind = u32(a.y); let axis = u32(a.z);
  var at = vec2f(0.0); var gu = vec3f(0.0); var gv = vec3f(0.0); var weight = 1.0; var centre = 0.5;
  let p = (*l).p; let n = (*l).n;
  if (kind == 1u) {
    let w2 = n * n; let w4 = w2 * w2; let sum = w4.x + w4.y + w4.z;
    weight = select(f32(k == 2u), w4[k] / sum, sum > 1e-12);
    if (k == 2u) { let f = select(-1.0, 1.0, n.z >= 0.0); at = vec2f(f * p.x, p.y); gu = vec3f(f, 0.0, 0.0); gv = vec3f(0.0, 1.0, 0.0); }
    else if (k == 1u) { let f = select(-1.0, 1.0, n.y <= 0.0); at = vec2f(f * p.x, p.z); gu = vec3f(f, 0.0, 0.0); gv = vec3f(0.0, 0.0, 1.0); }
    else { let f = select(-1.0, 1.0, n.x >= 0.0); at = vec2f(f * p.y, p.z); gu = vec3f(0.0, f, 0.0); gv = vec3f(0.0, 0.0, 1.0); }
    at /= b.xy; gu /= b.x; gv /= b.y;
  } else if (kind == 2u) {
    let i = select(0u, 1u, axis == 0u); let j = select(2u, 1u, axis == 2u);
    at = vec2f(p[i], p[j]) / b.xy; gu = axisOf(i) / b.x; gv = axisOf(j) / b.y;
  } else if (kind >= 3u) {
    let si = (axis + 1u) % 3u; let ti = (axis + 2u) % 3u;
    let x = p[si]; let y = p[ti]; let h = p[axis]; let r2 = x * x + y * y;
    var theta = 0.0; if (r2 > 0.0) { theta = atan2(y, x); }
    at.x = (theta + 0.5 * PI) / TAU; at.x -= floor(at.x + 0.5);
    if (r2 > 1e-20) { gu = (axisOf(ti) * x - axisOf(si) * y) / (TAU * r2); }
    if (kind == 3u) { at.y = h / b.y; gv = axisOf(axis) / b.y; }
    else {
      let r = length(p);
      if (r > 1e-12) { at.y = asin(clamp(h / r, -1.0, 1.0)) / PI; let rho = sqrt(r2); if (rho > 1e-12) { gv = (axisOf(axis) - p * (h / (r * r))) / (PI * rho); } }
    }
  } else { let own = u32(a.w); at = (*l).uv[own]; gu = (*l).gu[own]; gv = (*l).gv[own]; centre = 0.0; }
  let q = at * c.xy; let x = gu * c.x; let y = gv * c.y;
  return Coord(vec2f(b.z * q.x - b.w * q.y, b.w * q.x + b.z * q.y) + c.zw + centre, weight, x * b.z - y * b.w, x * b.w + y * b.z);
}

// ---------------------------------------------------------------- what the images make of a material (G5; texture/shade.rs)
fn scalarOf(code: u32, t: vec4f) -> f32 {
  let channel = code & 7u;
  var v = lum(t.rgb); if (channel < 4u) { v = t[channel]; }
  return select(v, 1.0 - v, (code & 8u) != 0u);
}
fn tangential(v: vec3f, n: vec3f) -> vec3f { return v - n * dot(n, v); }
fn safeUnit(v: vec3f) -> vec3f { let l = length(v); return select(vec3f(0.0), v / l, l > 0.0); }
/// Around a point: itself, a step along u, back, along v, back.
fn stepOf(i: u32, e: vec2f) -> vec2f { let k = select(-1.0, 1.0, (i & 1u) == 1u); return select(select(vec2f(0.0, k * e.y), vec2f(k * e.x, 0.0), i < 3u), vec2f(0.0), i == 0u); }
struct Look { m: Mat, normal: vec3f, bent: bool }
/// The material at a point of the part, and (relief) its outward shading normal bent by the normal slot and the labels' edges.
fn evaluate(block: u32, m0: Mat, l: ptr<function, Local>, dx: vec3f, dy: vec3f, n0: vec3f, relief: bool) -> Look {
  var m = m0; var n = n0; var bent = false;
  let tint = surfaces[block + 4u];
  for (var k = 0u; k < 6u; k++) {
    let s = block + 7u + 4u * k;
    let way = surfaces[s];
    if (way.x < 0.0 || (k == 3u && !relief)) { continue; }
    let image = u32(way.x); let read = surfaces[s + 3u]; let wrap = u32(read.x); let code = u32(read.y);
    let high = k == 3u && (code & 32u) != 0u;
    var t = vec4f(0.0); var sum = vec3f(0.0);
    for (var j = 0u; j < select(1u, 3u, way.y == 1.0); j++) {
      let c = coordOf(s, l, j);
      if (c.weight <= 0.0) { continue; }
      let lod = lodOf(image, c.du, c.dv, dx, dy);
      var v = vec4f(0.0); var slope = vec2f(0.0);
      let e = 1.0 / vec2f(levelSize(image, min(u32(lod), imageWord(image, 2u) - 1u)));
      for (var i = select(0u, 1u, high); i < select(1u, 5u, high); i++) {
        v = sampleImage(image, c.uv + stepOf(i, e), lod, wrap);
        if (high) { slope += stepOf(i, vec2f(1.0)) * scalarOf(code, v); }
      }
      if (high) { sum += c.weight * safeUnit(n0 - tangential(c.du * (slope.x * read.z * 0.5 / e.x) + c.dv * (slope.y * read.z * 0.5 / e.y), n0)); }
      else if (k == 3u) {
        let q = v.xyz * 2.0 - 1.0;
        let a = tangential(c.du, n0); let b = tangential(c.dv, n0);
        let f = read.z / sqrt(max(max(dot(a, a), dot(b, b)), 1e-20));
        sum += c.weight * safeUnit(a * (f * q.x) + b * (f * q.y) + n0 * q.z);
      } else { t += c.weight * v; }
    }
    switch (k) {
      case 0u: { if (m.emitter > 0.5) { m.emission *= t.rgb; } else { m.base *= t.rgb; } }
      case 1u: { m.roughness *= scalarOf(code, t); }
      case 2u: { m.metallic *= scalarOf(code, t); }
      case 3u: { sum = safeUnit(sum); if (dot(sum, sum) > 0.0 && finite(sum)) { n = sum; bent = true; } }
      case 4u: { let a = scalarOf(code, t); if ((code & 16u) == 0u) { m.opacity *= a; } else if (a < read.w) { m.opacity = 0.0; } }
      default: { m.emission += tint.xyz * t.rgb * read.z; }
    }
  }
  let labels = u32(tint.w);
  if (labels > 0u) {
    var cover = 0.0; var lr = 0.0; var lc = 0.0; var edge = vec3f(0.0); var raised = false;
    for (var i = 0u; i < labels; i++) {
      let b = block + 31u + 5u * i;
      let v0 = surfaces[b]; let su = surfaces[b + 1u]; let tv = surfaces[b + 2u]; let pn = surfaces[b + 3u]; let more = surfaces[b + 4u];
      let d = (*l).p - v0.xyz;
      if (abs(dot(d, pn.xyz)) > pn.w || dot((*l).n, pn.xyz) <= 0.0) { continue; }
      let image = u32(v0.w);
      let st = vec2f(dot(d, su.xyz), dot(d, tv.xyz)) + 0.5;
      let lod = lodOf(image, su.xyz, tv.xyz, dx, dy);
      let e = 1.0 / vec2f(levelSize(image, min(u32(lod), imageWord(image, 2u) - 1u)));
      let edged = more.x > 0.0 && relief && all(st >= -e) && all(st <= 1.0 + e);
      var slope = vec2f(0.0);
      for (var k = 0u; k < select(1u, 5u, edged); k++) {
        let at = st + stepOf(k, e);
        if (any(at < vec2f(0.0)) || any(at > vec2f(1.0))) { continue; }
        let t = sampleImage(image, at, lod, 1u);
        if (k > 0u) { slope += stepOf(k, vec2f(1.0)) * t.a; }
        else if (t.a > 0.0) { m.base = mix(m.base, t.rgb, t.a); lr = mix(lr, su.w, t.a); lc = mix(lc, tv.w, t.a); cover += t.a * (1.0 - cover); }
      }
      if (edged) { edge += (su.xyz * (slope.x * 0.5 / e.x) + tv.xyz * (slope.y * 0.5 / e.y)) * (more.x * 0.15); raised = true; }
    }
    if (cover > 0.0) {
      let keep = 1.0 - cover;
      m.roughness = m.roughness * keep + lr; m.coat = m.coat * keep + lc; m.metallic *= keep; m.transmission *= keep; m.emission *= keep;
    }
    if (raised && dot(edge, edge) > 0.0) {
      let q = safeUnit(n - tangential(edge, n));
      if (dot(q, q) > 0.0 && finite(q)) { n = q; bent = true; }
    }
  }
  return Look(m, n, bent);
}
/// The hit of the triangle t (of the record id) in the part's own space.
fn localOf(id: u32, t: Tri, b: vec3f, hit: vec3f, wound: vec3f) -> Local {
  let s = id * ${SURFACE_VEC4}u + 12u;
  let at0 = placeOf(id);
  let m0 = at0.m0.xyz; let m1 = at0.m1.xyz; let m2 = at0.m2.xyz;
  let i0 = at0.i0; let i1 = at0.i1; let i2 = at0.i2;
  let h = vec4f(hit, 1.0);
  var l: Local;
  l.p = vec3f(dot(i0, h), dot(i1, h), dot(i2, h));
  l.n = vec3f(0.0);
  if (t.n0.w > 0.5) {
    l.n = normalize(m0 * t.n0.x + m1 * t.n0.y + m2 * t.n0.z) * b.x + normalize(m0 * t.n1.x + m1 * t.n1.y + m2 * t.n1.z) * b.y + normalize(m0 * t.n2.x + m1 * t.n2.y + m2 * t.n2.z) * b.z;
  }
  if (dot(l.n, l.n) > 1e-24) { l.n = normalize(l.n); } else { l.n = normalize(m0 * wound.x + m1 * wound.y + m2 * wound.z) * surfaces[s].w; }
  let own = surfaces[s + 8u].x;
  if (own >= 0.0) {
    let into = mat3x3f(vec3f(i0.x, i1.x, i2.x), vec3f(i0.y, i1.y, i2.y), vec3f(i0.z, i1.z, i2.z));
    let e1 = into * (t.p1.xyz - t.p0.xyz); let e2 = into * (t.p2.xyz - t.p0.xyz);
    let nt = cross(e1, e2); let area = dot(nt, nt);
    var gs = vec3f(0.0); var gt = vec3f(0.0);
    if (area > 1e-30) { gs = cross(e2, nt) / area; gt = cross(nt, e1) / area; }
    let at = u32(own) + 3u * u32(t.p1.w);
    let q0 = edges[at]; let q1 = edges[at + 1u]; let q2 = edges[at + 2u];
    let q = q0 * b.x + q1 * b.y + q2 * b.z; let d1 = q1 - q0; let d2 = q2 - q0;
    l.uv[0] = q.xy; l.uv[1] = q.zw;
    l.gu[0] = gs * d1.x + gt * d2.x; l.gv[0] = gs * d1.y + gt * d2.y; l.gu[1] = gs * d1.z + gt * d2.z; l.gv[1] = gs * d1.w + gt * d2.w;
  }
  return l;
}
/// The area a ray stands for on a surface of normal n (shade.rs: CameraCone::footprint, Footprint::cone). width < 0: a camera ray that came t.
struct Footprint { dx: vec3f, dy: vec3f }
fn footprintOf(d: vec3f, t: f32, n: vec3f, width: f32) -> Footprint {
  let along = dot(d, sc.forward.xyz);
  if (width < 0.0 && (sc.forward.w > 0.5 || along > 1e-6)) {
    var px = sc.right.xyz * sc.cone.x; var py = sc.up.xyz * sc.cone.x;
    if (sc.forward.w < 0.5) { let k = t * along / max(sc.optics.x, 1e-3); px = (px - d * dot(d, px)) * k; py = (py - d * dot(d, py)) * k; }
    var c = dot(d, n); if (abs(c) < 0.05) { c = select(0.05, -0.05, c < 0.0); }
    return Footprint((px - d * (dot(px, n) / c)) * 0.25, (py - d * (dot(py, n) / c)) * 0.25);
  }
  let w = select(width, sc.cone.y * t, width < 0.0);
  if (!(w > 0.0 && w < FAR)) { return Footprint(vec3f(0.0), vec3f(0.0)); }
  var e1 = d - n * dot(n, d);
  if (dot(e1, e1) > 1e-12) { e1 = normalize(e1); } else { e1 = basis(n)[0]; }
  return Footprint(e1 * (w / max(abs(dot(n, d)), 0.05)), cross(n, e1) * w);
}
/// TextureSetup::apply: the material at the hit, over where it starts (its own numbers, or what its program made of them); the normal of the result is the shading normal, in the world.
fn textured(id: u32, block: u32, start: Mat, t: Tri, b: vec3f, hit: vec3f, wound: vec3f, ns: vec3f, d: vec3f, f: Footprint) -> Look {
  let at = placeOf(id);
  let i0 = at.i0.xyz; let i1 = at.i1.xyz; let i2 = at.i2.xyz;
  var l = localOf(id, t, b, hit, wound);
  var n = normalize(intoMesh(at, ns));
  let side = select(1.0, -1.0, dot(n, l.n) < 0.0);
  var out = evaluate(block, start, &l, vec3f(dot(i0, f.dx), dot(i1, f.dx), dot(i2, f.dx)), vec3f(dot(i0, f.dy), dot(i1, f.dy), dot(i2, f.dy)), n * side, true);
  var w = ns;
  if (out.bent) {
    n = out.normal * side;
    w = facingViewer(safeUnit(outOfMesh(at, n)), d);
    if (!(finite(w) && dot(w, w) > 0.0)) { w = ns; }
  }
  out.normal = w;
  return out;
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
/// InstanceBevel::apply at a hit of the triangle t, at hit in the world, wound as crossed; scale: of its radius (G7: a program's weight).
fn bend(id: u32, t: Tri, hit: vec3f, wound: vec3f, d: vec3f, base: Bent, scale: f32) -> Bent {
  let s = id * ${SURFACE_VEC4}u + 12u;
  let b = surfaces[s];
  let r = b.x * scale;
  if (r <= 0.0 || t.p2.w > 2.0 * r) { return base; }
  let at = placeOf(id);
  let h = vec4f(hit, 1.0);
  let p = vec3f(dot(at.i0, h), dot(at.i1, h), dot(at.i2, h));
  let found = edgesWithin(p, 2.0 * r, u32(b.y), u32(b.z));
  if (found == 0u) { return base; }
  // The plane's normal in the mesh's space, on the side the ray came from, and whether that is the side it is wound to.
  let w0 = intoMesh(at, wound);
  let sgn = select(-1.0, 1.0, dot(wound, d) * b.w < 0.0);
  let ng = normalize(w0) * (b.w * sgn);
  var ns = normalize(intoMesh(at, base.normal));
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
    base.point + carried(at, off),
    facingViewer(normalize(outOfMesh(at, shading)), d),
    facingViewer(normalize(outOfMesh(at, fillet)), d));
  if (!(finite(out.point) && finite(out.normal) && finite(out.geometric))) { return base; }
  return out;
}

${wgslPrograms(SURFACE_VEC4)}
${wgslPatterns(SURFACE_VEC4, PERMUTATION_AT)}
${wgslCamera()}
${wgslEffects(SURFACE_VEC4)}
${wgslCaustics(SURFACE_VEC4)}
${wgslVolumes()}
${wgslStrands()}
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
// ---------------------------------------------------------------- the pins of the environment (W1; environment/pins.rs)
/// The mass of the environment without its pins, what its ramp is sampled by (\`sc.env.w\` is the mass with them).
fn rampMass() -> f32 { if (PINS && sc.pins.y > 0.5) { return sc.pins.w; } return sc.env.w; }
fn pinF(i: u32, k: u32) -> f32 { return tables[u32(sc.pins.x) + i * 20u + k]; }
fn pinV(i: u32, k: u32) -> vec3f { let a = u32(sc.pins.x) + i * 20u + k; return vec3f(tables[a], tables[a + 1u], tables[a + 2u]); }
/// \`pins::edge\`: a smoothstep of the distance to the centre over the half-size.
fn pinEdge(m: f32, feather: f32) -> f32 {
  if (feather <= 0.0) { return select(0.0, 1.0, m <= 1.0); }
  let t = clamp((1.0 - m) / feather, 0.0, 1.0);
  return t * t * (3.0 - 2.0 * t);
}
/// The coverage of pin i towards the unit direction d.
fn pinCover(i: u32, d: vec3f) -> f32 {
  let c = dot(d, pinV(i, 0u));
  let feather = pinF(i, 7u);
  if (pinF(i, 3u) < 0.5) {
    if (c <= 0.0 || c <= pinF(i, 16u)) { return 0.0; }
    return pinEdge(acos(min(c, 1.0)) / pinF(i, 17u), feather);
  }
  if (c <= 0.001) { return 0.0; }
  let x = dot(d, pinV(i, 4u)) / c; let y = dot(d, pinV(i, 8u)) / c;
  let m = max(abs(x) / pinF(i, 16u), abs(y) / pinF(i, 17u));
  if (m >= 1.0) { return 0.0; }
  return pinEdge(m, feather);
}
fn pinsRadiance(d: vec3f) -> vec3f {
  var sum = vec3f(0.0);
  for (var i = 0u; i < u32(sc.pins.y); i++) {
    let c = pinCover(i, d);
    if (c > 0.0) { sum += pinV(i, 12u) * c; }
  }
  return sum;
}
/// The density per steradian of pin i's own sampling at d (uniform over the cap, or over the rectangle's plane area).
fn pinPdfOne(i: u32, d: vec3f) -> f32 {
  let c = dot(d, pinV(i, 0u));
  if (pinF(i, 3u) < 0.5) {
    let cosR = pinF(i, 16u);
    if (c > 0.0 && c > cosR) { return 1.0 / (TAU * (1.0 - cosR)); }
    return 0.0;
  }
  if (c <= 0.001) { return 0.0; }
  let x = dot(d, pinV(i, 4u)) / c; let y = dot(d, pinV(i, 8u)) / c;
  let a = pinF(i, 16u); let b = pinF(i, 17u);
  if (abs(x) >= a || abs(y) >= b) { return 0.0; }
  return 1.0 / (4.0 * a * b * c * c * c);
}
/// The density of the pins' sampling: the pins chosen by their share of the flux.
fn pinsPdf(d: vec3f) -> f32 {
  var before = 0.0; var sum = 0.0;
  for (var i = 0u; i < u32(sc.pins.y); i++) {
    let cum = pinF(i, 11u);
    let p = pinPdfOne(i, d);
    if (p > 0.0) { sum += (cum - before) * p; }
    before = cum;
  }
  return sum;
}
fn pinsSample(u: vec2f) -> vec3f {
  let n = u32(sc.pins.y);
  var index = n - 1u; var before = 0.0; var previous = 0.0;
  for (var i = 0u; i < n; i++) {
    let cum = pinF(i, 11u);
    if (u.x < cum) { index = i; before = previous; break; }
    previous = cum; before = cum;
  }
  let width = pinF(index, 11u) - before;
  let u0 = select(0.5, clamp((u.x - before) / width, 0.0, 0.99999994), width > 0.0);
  let nn = pinV(index, 0u); let tt = pinV(index, 4u); let bb = pinV(index, 8u);
  if (pinF(index, 3u) < 0.5) {
    let om = u0 * (1.0 - pinF(index, 16u));
    let cosT = 1.0 - om; let sinT = sqrt(max(0.0, om * (2.0 - om)));
    let phi = TAU * u.y;
    return normalize(tt * (sinT * cos(phi)) + bb * (sinT * sin(phi)) + nn * cosT);
  }
  let x = pinF(index, 16u) * (2.0 * u0 - 1.0); let y = pinF(index, 17u) * (2.0 * u.y - 1.0);
  return normalize(nn + tt * x + bb * y);
}

fn sky(d: vec3f) -> vec3f {
  var base = vec3f(ramp(d.z));
  if (ENV_MAP) { base = envPixel(envAt(d)) * sc.map.x; }
  if (PINS) { base += pinsRadiance(d); }
  return base;
}
fn skyBasePdf(d: vec3f) -> f32 {
  if (ENV_MAP) {
    let s = sqrt(max(0.0, (1.0 - d.z) * (1.0 + d.z)));
    if (s <= 0.0) { return 0.0; }
    let c = min(vec2u(envAt(d) * sc.grid.xy), vec2u(sc.grid.xy) - 1u);
    return tables[u32(sc.grid.z) + c.y * u32(sc.grid.x) + c.x] / (2.0 * PI * PI * s);
  }
  return select(0.0, ramp(d.z) / (TAU * rampMass()), rampMass() > 0.0);
}
/// The density of \`skySample\`: with pins, the mixture of the pins' sampling and the environment's own.
fn skyPdf(d: vec3f) -> f32 {
  let base = skyBasePdf(d);
  if (PINS && sc.pins.y > 0.5) { return (1.0 - sc.pins.z) * base + sc.pins.z * pinsPdf(d); }
  return base;
}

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
  if (PINS && sc.pins.y > 0.5) {
    let q = sc.pins.z;
    if (u.x < q) { return pinsSample(vec2f(min(u.x / q, 0.99999994), u.y)); }
    return skyBaseSample(vec2f(clamp((u.x - q) / (1.0 - q), 0.0, 0.99999994), u.y));
  }
  return skyBaseSample(u);
}
fn skyBaseSample(u: vec2f) -> vec3f {
  if (ENV_MAP) {
    let w = u32(sc.grid.x); let h = u32(sc.grid.y);
    let start = u32(sc.grid.z);
    let y = bucket(start + 2u * w * h, h, u.y);
    let x = bucket(start + w * h + u32(y.x) * w, w, u.x);
    let theta = PI * (y.x + y.y) / sc.grid.y; let phi = TAU * ((x.x + x.y) / sc.grid.x - 0.5);
    let l = vec2f(cos(phi), -sin(phi)) * sin(theta);
    return normalize(vec3f(sc.map.z * l.x - sc.map.y * l.y, sc.map.y * l.x + sc.map.z * l.y, cos(theta)));
  }
  let lower = 0.5 * (sc.env.x + sc.env.y); let t = u.x * rampMass();
  var z = 0.0;
  if (t < lower) { z = invert(sc.env.x, sc.env.y, t / lower) - 1.0; } else { z = invert(sc.env.y, sc.env.z, clamp((t - lower) / (rampMass() - lower), 0.0, 1.0)); }
  z = clamp(z, -1.0, 1.0);
  return vec3f(sqrt(max(0.0, (1.0 - z) * (1.0 + z))) * vec2f(cos(TAU * u.y), sin(TAU * u.y)), z);
}

// ---------------------------------------------------------------- portals (portal.rs, K4; G16)
// Per portal (portals.ts \`packPortals\`): 16 floats (the corner, x0; ex, x1; ey, y0; ez out of the room, y1), the 128 x 128 cells of the
// environment's luminance times J over the rectified angles, then their summed-area table (129 x 129).
const PORT_R = 128u;
const PORT_ROW = 129u;
const PORT_FLOATS = 33041u;
const PORT_CELL = PI / 128.0;
fn portAt(k: u32) -> u32 { return u32(sc.port.x) + k * PORT_FLOATS; }
fn portV(k: u32, i: u32) -> vec3f { let a = portAt(k) + i; return vec3f(tables[a], tables[a + 1u], tables[a + 2u]); }
fn portSat(k: u32, b: u32, a: u32) -> f32 { return tables[portAt(k) + 16u + PORT_R * PORT_R + b * PORT_ROW + a]; }
fn portCellOf(angle: f32) -> f32 { return clamp((angle + 0.5 * PI) / PORT_CELL, 0.0, 128.0); }
fn portAngle(c: f32) -> f32 { return c * PORT_CELL - 0.5 * PI; }
/// \`integral\`: the table at the cell coordinates (a, b), bilinear inside a cell (exact for cells of constant value).
fn portIntegral(k: u32, a: f32, b: f32) -> f32 {
  let ia = min(floor(a), 127.0); let ib = min(floor(b), 127.0);
  let fa = a - ia; let fb = b - ib; let ua = u32(ia); let ub = u32(ib);
  let s00 = portSat(k, ub, ua); let s01 = portSat(k, ub, ua + 1u); let s10 = portSat(k, ub + 1u, ua); let s11 = portSat(k, ub + 1u, ua + 1u);
  let lo = s00 + fa * (s01 - s00); let hi = s10 + fa * (s11 - s10);
  return lo + fb * (hi - lo);
}
/// \`marginal\`: the sum over [a0, a] x [b0, b1] of the window w = (a0, a1, b0, b1).
fn portMarginal(k: u32, w: vec4f, a: f32) -> f32 {
  return portIntegral(k, a, w.w) - portIntegral(k, a, w.z) - portIntegral(k, w.x, w.w) + portIntegral(k, w.x, w.z);
}
/// \`window\` and \`through\`: the rectangle of cells through which p sees portal k (xyz w), and the light through it (w: 0 when it sees none).
struct PortSeen { w: vec4f, t: f32 }
fn portSeen(k: u32, p: vec3f) -> PortSeen {
  let none = PortSeen(vec4f(0.0), 0.0);
  let q = p - portV(k, 0u);
  let ex = portV(k, 4u); let ey = portV(k, 8u); let ez = portV(k, 12u);
  let d = -dot(q, ez);
  if (!(d > 1e-3)) { return none; }
  let px = dot(q, ex); let py = dot(q, ey);
  let at = portAt(k);
  let w = vec4f(portCellOf(atan2(tables[at + 3u] - px, d)), portCellOf(atan2(tables[at + 7u] - px, d)), portCellOf(atan2(tables[at + 11u] - py, d)), portCellOf(atan2(tables[at + 15u] - py, d)));
  if (!(w.y > w.x && w.w > w.z)) { return none; }
  let t = portMarginal(k, w, w.y);
  if (!(t > 0.0 && t < FAR)) { return none; }
  return PortSeen(w, t);
}
/// \`cell_at\` over \`J\`: the cell's value of the world direction dir over its J if dir is inside the window w, else 0.
fn portCellAt(k: u32, w: vec4f, dir: vec3f) -> f32 {
  let x = dot(dir, portV(k, 4u)); let y = dot(dir, portV(k, 8u)); let z = dot(dir, portV(k, 12u));
  if (!(z > 0.0)) { return 0.0; }
  let a = portCellOf(atan2(x, z)); let b = portCellOf(atan2(y, z));
  if (!(a >= w.x && a <= w.y && b >= w.z && b <= w.w)) { return 0.0; }
  let ia = min(u32(a), PORT_R - 1u); let ib = min(u32(b), PORT_R - 1u);
  let j = (x * x + z * z) * (y * y + z * z) / z;
  return select(0.0, tables[portAt(k) + 16u + ib * PORT_R + ia] / j, j > 0.0);
}
/// \`PortalMap::sample\`: a direction through portal k from its window w (whose sum is t), distributed as the cells; (0, 0, 0) when none.
fn portSample(k: u32, w: vec4f, t: f32, u: vec2f) -> vec3f {
  // The column: the marginal is piecewise linear in a, with its breaks at whole cells; the last edge at most the aim, by halving.
  let aim = u.x * t;
  var lo = u32(floor(w.x)); var hi = u32(ceil(w.y));
  while (hi - lo > 1u) { let mid = (lo + hi) / 2u; if (portMarginal(k, w, clamp(f32(mid), w.x, w.y)) <= aim) { lo = mid; } else { hi = mid; } }
  let left = max(f32(lo), w.x); let right = min(f32(hi), w.y);
  let ml = portMarginal(k, w, left); let mr = portMarginal(k, w, right);
  var a = left;
  if (mr > ml) { a = left + (right - left) * clamp((aim - ml) / (mr - ml), 0.0, 1.0); }
  let column = min(u32(floor(a)), PORT_R - 1u);
  // The row: that column's own prefix sums, between b0 and b1.
  let ca = f32(column); let cb = ca + 1.0;
  let p0 = portIntegral(k, cb, w.z) - portIntegral(k, ca, w.z); let p1 = portIntegral(k, cb, w.w) - portIntegral(k, ca, w.w);
  if (!(p1 > p0)) { return vec3f(0.0); }
  let goal = p0 + u.y * (p1 - p0);
  var lo2 = u32(floor(w.z)); var hi2 = u32(ceil(w.w));
  while (hi2 - lo2 > 1u) {
    let mid = (lo2 + hi2) / 2u; let m = clamp(f32(mid), w.z, w.w);
    if (portIntegral(k, cb, m) - portIntegral(k, ca, m) <= goal) { lo2 = mid; } else { hi2 = mid; }
  }
  let low = max(f32(lo2), w.z); let high = min(f32(hi2), w.w);
  let ql = portIntegral(k, cb, low) - portIntegral(k, ca, low); let qh = portIntegral(k, cb, high) - portIntegral(k, ca, high);
  var b = low;
  if (qh > ql) { b = low + (high - low) * clamp((goal - ql) / (qh - ql), 0.0, 1.0); }
  let al = portAngle(a); let be = portAngle(b);
  let l = normalize(vec3f(sin(al) * cos(be), cos(al) * sin(be), cos(al) * cos(be)));
  return normalize(portV(k, 4u) * l.x + portV(k, 8u) * l.y + portV(k, 12u) * l.z);
}
/// light.rs \`environment_pdf\`: the density per steradian with which next-event estimation at x draws the environment's direction d: the environment's
/// own, or, where x sees a portal, the mixture of the portals' (\`Seen::pdf\`) and the environment's.
fn envPdf(x: vec3f, d: vec3f) -> f32 {
  let own = skyPdf(d);
  if (!PORTALS) { return own; }
  var total = 0.0; var sum = 0.0;
  for (var k = 0u; k < u32(sc.port.y); k++) {
    let s = portSeen(k, x);
    if (s.t <= 0.0) { continue; }
    total += s.t; sum += portCellAt(k, s.w, d);
  }
  if (!(total > 0.0)) { return own; }
  let through = select(0.0, sum / (total * PORT_CELL * PORT_CELL), sum > 0.0);
  return sc.port.z * through + (1.0 - sc.port.z) * own;
}
/// light.rs \`environment_sample\`: a direction of the environment for next-event estimation at x and its density (w; 0: none). Without portals, or
/// where x sees none, the environment's own sample; else one number chooses the way (the portals' share) and, rescaled, the direction.
fn envSample(x: vec3f, u: vec2f) -> vec4f {
  if (!PORTALS) { let d = skySample(u); return vec4f(d, skyPdf(d)); }
  var total = 0.0;
  for (var k = 0u; k < u32(sc.port.y); k++) { total += portSeen(k, x).t; }
  if (!(total > 0.0)) { let d = skySample(u); return vec4f(d, skyPdf(d)); }
  let share = sc.port.z;
  var d = vec3f(0.0);
  if (u.x < share) {
    // The portal, by the light through it (\`Seen::sample\`), u.x rescaled inside its share.
    let aim = min(u.x / share, 0.99999994) * total;
    var acc = 0.0; var chosen = 0u; var cw = vec4f(0.0); var ct = 0.0; var before = 0.0;
    for (var k = 0u; k < u32(sc.port.y); k++) {
      let s = portSeen(k, x);
      if (s.t <= 0.0) { continue; }
      chosen = k; cw = s.w; ct = s.t; before = acc;
      if (acc + s.t > aim) { break; }
      acc += s.t;
    }
    if (!(ct > 0.0)) { return vec4f(0.0); }
    d = portSample(chosen, cw, ct, vec2f(clamp((aim - before) / ct, 0.0, 0.99999994), u.y));
    if (dot(d, d) == 0.0) { return vec4f(0.0); }
  } else {
    d = skySample(vec2f(clamp((u.x - share) / (1.0 - share), 0.0, 0.99999994), u.y));
  }
  let pdf = envPdf(x, d);
  return select(vec4f(0.0), vec4f(d, pdf), pdf > 0.0 && pdf < FAR);
}

// ---------------------------------------------------------------- lights (light.rs)
/// Where the lights start, read once.
var<private> lightsAt: u32;
fn L(i: u32, k: u32) -> vec4f { return surfaces[lightsAt + i * ${LIGHT_VEC4}u + k]; }
fn lightCount() -> u32 { return u32(sc.size.x); }
/// G10: float k of the block that starts at vec4 \`at\`.
fn blockF(at: u32, k: u32) -> f32 { return surfaces[at + (k >> 2u)][k & 3u]; }
/// ies.rs \`cell\`: the cell of the increasing angles (n of them, from float \`from\` of the block) that holds x: the last angle not above it, in 0 to n - 2.
fn iesCell(at: u32, start: u32, n: u32, x: f32) -> u32 {
  var lo = 0u; var hi = n;
  while (lo < hi) { let m = (lo + hi) / 2u; if (blockF(at, start + m) <= x) { lo = m + 1u; } else { hi = m; } }
  return min(select(lo - 1u, 0u, lo == 0u), n - 2u);
}
/// ies.rs \`fold\`: a horizontal angle reduced into the table's range by its symmetry (0 rotational, 1 quadrant, 2 bilateral about 0, 3 bilateral about 90, 4 full).
fn iesFold(sym: u32, phi: f32) -> f32 {
  let p = phi - 360.0 * floor(phi / 360.0);
  if (sym == 2u) { return select(p, 360.0 - p, p > 180.0); }
  if (sym == 1u) { let q = select(p, 360.0 - p, p > 180.0); return select(q, 180.0 - q, q > 90.0); }
  if (sym == 3u) {
    if (p >= 90.0 && p <= 270.0) { return p; }
    let q = 180.0 - p;
    return select(q, q + 360.0, q < 0.0);
  }
  return p;
}
/// ies.rs \`shape\`: the candela of the profile at vec4 \`at\` towards the unit direction (in the light's frame: z its axis, y its horizontal angle 0, bilinear), over its peak.
fn iesShape(at: u32, local: vec3f) -> f32 {
  let nv = u32(blockF(at, 0u)); let nh = u32(blockF(at, 1u)); let peak = blockF(at, 3u);
  if (nv < 2u) { return 0.0; }
  let gamma = atan2(sqrt(local.x * local.x + local.y * local.y), local.z) * 57.29577951308232;
  let last = blockF(at, 4u + nv - 1u);
  if (!(gamma >= blockF(at, 4u) && gamma <= last)) { return 0.0; }
  let i = iesCell(at, 4u, nv, gamma);
  let v0 = blockF(at, 4u + i); let v1 = blockF(at, 5u + i);
  let t = (gamma - v0) / (v1 - v0);
  let candela = 4u + nv + nh;
  let a0 = blockF(at, candela + i); let b0 = blockF(at, candela + i + 1u);
  let first = a0 + (b0 - a0) * t;
  if (nh == 1u) { return min(first / peak, 1.0); }
  let phi = iesFold(u32(blockF(at, 2u)), atan2(local.x, local.y) * 57.29577951308232);
  let j = iesCell(at, 4u + nv, nh, phi);
  let h0 = blockF(at, 4u + nv + j); let h1 = blockF(at, 5u + nv + j);
  let s = (phi - h0) / (h1 - h0);
  let a1 = blockF(at, candela + (j + 1u) * nv + i); let b1 = blockF(at, candela + (j + 1u) * nv + i + 1u);
  let second = a1 + (b1 - a1) * t;
  let own = blockF(at, candela + j * nv + i); let next = blockF(at, candela + j * nv + i + 1u);
  let row = own + (next - own) * t;
  return min((row + (second - row) * s) / peak, 1.0);
}
// L11 (light.rs shaping.rs): the profile and gobo of a panel or a spot, three vec4 at the place its record names (0: none).
fn shapeOf(i: u32) -> u32 {
  if (!SHAPES) { return 0u; }
  let k = L(i, 0u).x;
  if (k < 2.0) { return u32(L(i, 7u).x); }
  if (k == 3.0) { return u32(L(i, 7u).w); }
  return 0u;
}
fn goboShare(at: u32, p: vec2f, t: vec2f) -> f32 {
  let g = surfaces[at + 1u]; let r = surfaces[at + 2u];
  let image = u32(g.y);
  if (image == 0u) { return 1.0; }
  let u = -(p.x * g.w + t.x) * g.z; let v = (p.y * g.w + t.y) * g.z;
  let ru = u * r.x + v * r.y; let rv = v * r.x - u * r.y;
  if (!(abs(ru) <= 1.0 && abs(rv) <= 1.0)) { return 0.0; }
  return sampleImage(image - 1u, vec2f(0.5 * ru + 0.5, 0.5 * rv + 0.5), r.z, 1u).x;
}
fn door(t: f32, barn: f32, soft: f32) -> f32 {
  let w = barn * soft;
  if (w > 0.0) { let k = clamp((barn - t) / w, 0.0, 1.0); return k * k * (3.0 - 2.0 * k); }
  return select(0.0, 1.0, t <= barn);
}
/// The factor of area light i's profile and gobo for light leaving the point p (world) in the direction w (unit, away from the panel).
fn areaShape(i: u32, p: vec3f, w: vec3f) -> f32 {
  let at = shapeOf(i);
  if (at == 0u) { return 1.0; }
  let centre = L(i, 1u); let q = p - centre.xyz;
  let px = dot(q, L(i, 2u).xyz); let py = dot(q, L(i, 3u).xyz);
  let wz = dot(w, L(i, 4u).xyz);
  if (!(wz > 0.0)) { return 0.0; }
  var m = length(vec2f(px, py)) / centre.w;
  if (L(i, 0u).x == 0.0) { m = max(abs(px) / centre.w, abs(py) / L(i, 2u).w); }
  let a = surfaces[at]; let b = surfaces[at + 1u];
  var f = 1.0;
  if (a.x > 0.0) { let k = clamp((1.0 - m) / a.x, 0.0, 1.0); f *= k * k * (3.0 - 2.0 * k); }
  if (a.y > 0.0) { let mm = min(m, 1.0); f *= 1.0 - a.y * mm * mm; }
  let t = vec2f(dot(w, L(i, 2u).xyz) / wz, dot(w, L(i, 3u).xyz) / wz);
  if (a.z > 0.0) { f *= door(abs(t.x), a.z, a.w) * door(abs(t.y), a.z, a.w); }
  if (b.x > 0.0) { f *= max(0.0, 1.0 - abs(t.x) / b.x) * max(0.0, 1.0 - abs(t.y) / b.x); }
  return f * goboShare(at, vec2f(px, py), t);
}
fn spotMask(i: u32, x: vec3f) -> f32 {
  if (IES) {
    // G10 (SphereLight::mask): an IES light's share of its peak towards x, by the direction from its centre in its own frame.
    let at = u32(L(i, 7u).z);
    if (at > 0u) {
      let d = x - L(i, 1u).xyz; let l2 = dot(d, d);
      if (!(l2 > 0.0)) { return 0.0; }
      let u = d / sqrt(l2);
      return iesShape(at, vec3f(dot(u, L(i, 2u).xyz), dot(u, L(i, 3u).xyz), dot(u, L(i, 4u).xyz)));
    }
  }
  let edge = L(i, 7u).xy;
  if (edge.x < -1.0) { return 1.0; }
  let d = x - L(i, 1u).xyz; let l2 = dot(d, d);
  if (!(l2 > 0.0)) { return 0.0; }
  let c = dot(d, L(i, 4u).xyz) / sqrt(l2);
  if (c <= edge.x) { return 0.0; }
  var m = 1.0;
  if (c < edge.y) { let t = (c - edge.x) / (edge.y - edge.x); m = t * t * (3.0 - 2.0 * t); }
  let at = shapeOf(i);
  if (at > 0u) {
    // L11: a spot's hot centre and its gobo, projected from its centre in the frame of its axis and its up.
    let u = d / sqrt(l2); let a = surfaces[at];
    var f = 1.0;
    if (a.y > 0.0) { let s = clamp((1.0 - c) / (1.0 - edge.x), 0.0, 1.0); f *= 1.0 - a.y * s * s; }
    let lx = dot(u, L(i, 2u).xyz); let ly = dot(u, L(i, 3u).xyz);
    f *= goboShare(at, vec2f(0.0), vec2f(lx / c, ly / c));
    m *= f;
  }
  return m;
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
/// light.rs \`MAX_LOCAL_LIGHTS\`: past it a scene chooses its lights by flux, the same at every point.
const MAX_LOCAL_LIGHTS = 64u;
fn choose(x: vec3f) -> Chosen {
  let n = lightCount() + select(0u, 1u, sc.env.w > 0.0);
  if (n < 2u || n > MAX_LOCAL_LIGHTS) { return Chosen(x, -1.0); }
  var total = 0.0;
  for (var i = 0u; i < n; i++) { total += reach(i, x); }
  return Chosen(x, total);
}
fn chance(i: u32, c: Chosen) -> f32 {
  if (c.total < 0.0) { if (i == lightCount()) { return sc.size.y; } return L(i, 8u).x; }
  return select(0.0, reach(i, c.x) / c.total, c.total > 0.0);
}
/// The cumulative share of the flux up to and with light i (the environment's, the last, ends at 1): the engine's \`cdf\`, which the static selection picks by.
fn fluxCdf(i: u32) -> f32 { if (i >= lightCount()) { return 1.0; } return L(i, 8u).y; }
// ---------------------------------------------------------------- L8: weights and links of the lights (light.rs \`LightLink\`)
/// The vertex the ray that finds a light left, as light.rs \`Receiver\` says it: whether it is known, the part (an instance, or NONE for the floor) and the share of its sample that its specular lobes gave.
var<private> linkKnown: bool;
var<private> linkPart: u32;
var<private> linkShare: vec3f;
/// The shadow link in force while a shadow ray walks (0: none).
var<private> castLink: u32;
/// Light i's link block, 0 when it has none (the block is one before what it says).
fn linkOfLight(i: u32) -> u32 { return u32(L(i, 8u).w); }
/// Whether instance \`part\` (NONE: the studio floor) is in the set whose bitset starts at vec4 \`bitsAt\`.
fn memberOf(bitsAt: u32, floorBit: f32, part: u32) -> bool {
  if (part == 0xffffffffu) { return floorBit > 0.5; }
  let words = u32(surfaces[bitsAt].x);
  let w = part >> 6u;
  if (w >= words) { return false; }
  let bits = u32(surfaces[bitsAt + 1u + w][(part >> 4u) & 3u]);
  return ((bits >> (part & 15u)) & 1u) == 1u;
}
/// \`Lights::lights_part\`: whether the light of link block \`lk\` lights \`part\`.
fn linkLights(lk: u32, part: u32) -> bool {
  let head = surfaces[lk - 1u]; let sets = surfaces[lk];
  if (head.z < 0.5) { return true; }
  return memberOf(u32(sets.z), sets.x, part) == (head.z < 1.5);
}
/// Whether \`part\` casts the shadow of the light of link block \`lk\`.
fn linkCasts(lk: u32, part: u32) -> bool {
  let head = surfaces[lk - 1u]; let sets = surfaces[lk];
  if (head.w < 0.5) { return true; }
  return memberOf(u32(sets.w), sets.y, part) == (head.w < 1.5);
}
/// \`Lights::weigh\`: what the light of link block \`lk\` gives of what a ray that left the vertex of \`linkKnown\`, \`linkPart\` and \`linkShare\` finds of it.
fn linkWeigh(lk: u32) -> vec3f {
  let kw = surfaces[lk - 1u].xy;
  if (linkKnown && !linkLights(lk, linkPart)) { return vec3f(0.0); }
  if (kw.x == kw.y) { return vec3f(kw.x); }
  return vec3f(kw.x) * (vec3f(1.0) - linkShare) + vec3f(kw.y) * linkShare;
}
/// photon (G13): the light sends caustic photons, so the photon map brings its light through a surface that focuses light.
//#passes
struct LightRay { wi: vec3f, distance: f32, radiance: vec3f, pdf: f32, delta: bool, glossy: bool, shadow: bool, photon: bool, group: u32, link: u32 }
//#end
//#plain
struct LightRay { wi: vec3f, distance: f32, radiance: vec3f, pdf: f32, delta: bool, glossy: bool, shadow: bool, photon: bool, link: u32 }
//#end
fn lightSample(c: Chosen, us: f32, u: vec2f) -> LightRay {
//#passes
  var r = LightRay(vec3f(0.0), FAR, vec3f(0.0), 0.0, false, true, true, false, 0u, 0u);
//#end
//#plain
  var r = LightRay(vec3f(0.0), FAR, vec3f(0.0), 0.0, false, true, true, false, 0u);
//#end
  let n = lightCount() + select(0u, 1u, sc.env.w > 0.0);
  if (n == 0u || c.total == 0.0) { return r; }
  var i = 0u; var pmf = 0.0;
  // The share of the choice that is left to pick the point on the light: u rescaled inside the bucket that holds it.
  var pick = 0.0;
  if (c.total < 0.0) {
    // The static selection (\`pick\`): the first bucket of the cumulative shares whose end passes u, found by halving.
    var lo = 0u; var hi = n;
    while (lo < hi) { let m = (lo + hi) / 2u; if (fluxCdf(m) <= us) { lo = m + 1u; } else { hi = m; } }
    i = min(lo, n - 1u);
    let begin = select(fluxCdf(i - 1u), 0.0, i == 0u); let width = fluxCdf(i) - begin;
    pmf = chance(i, c);
    pick = select(0.0, clamp((us - begin) / width, 0.0, 0.99999994), width > 0.0);
  } else {
    var acc = 0.0;
    for (; i < n; i++) { pmf = chance(i, c); acc += pmf; if (acc > us || i == n - 1u) { break; } }
    pick = clamp((us - (acc - pmf)) / pmf, 0.0, 0.99999994);
  }
  if (!(pmf > 0.0)) { return r; }
//#passes
  if (i == lightCount()) { let e = envSample(c.x, u); r.wi = e.xyz; r.radiance = sky(r.wi); r.pdf = pmf * e.w; r.group = u32(sc.fx2.w); return r; }
//#end
//#plain
  if (i == lightCount()) { let e = envSample(c.x, u); r.wi = e.xyz; r.radiance = sky(r.wi); r.pdf = pmf * e.w; return r; }
//#end
  let flags = L(i, 0u);
//#passes
  r.group = u32(L(i, 8u).z);
//#end
//#plain
//#end
  if (EMIT && flags.x == 5.0) {
    // G4: a triangle of the part by its area, and a point of it (warp.rs \`uniform_triangle\`).
    let range = L(i, 7u); let first = u32(range.x); let n = u32(range.y);
    var lo = 0u; var hi = n;
    while (lo < hi) { let m = (lo + hi) / 2u; if (surfaces[first + 3u * m].w <= pick) { lo = m + 1u; } else { hi = m; } }
    let k = first + 3u * min(lo, n - 1u);
    let a = surfaces[k].xyz; let b = surfaces[k + 1u].xyz; let e = surfaces[k + 2u].xyz;
    let s = sqrt(u.x);
    let d = a * (1.0 - s) + b * (s * (1.0 - u.y)) + e * (s * u.y) - c.x;
    let d2 = dot(d, d); r.distance = sqrt(d2); r.wi = d / r.distance;
    let cs = abs(dot(r.wi, normalize(cross(b - a, e - a))));
    if (!(cs > 0.0 && d2 > 0.0)) { return r; }
    r.radiance = L(i, 5u).xyz; r.pdf = pmf * d2 / (L(i, 3u).w * cs); r.photon = true;
    return r;
  }
  // G15: every glossy light sends photons, the point lights and spots too.
  r.glossy = flags.y > 0.5; r.shadow = flags.w > 0.5; r.photon = r.glossy;
  // L8: a light with weights or links sends no photons.
  if (LINKS) { r.link = linkOfLight(i); r.photon = r.photon && r.link == 0u; }
  // L11: a light with a profile or a gobo sends no photons either.
  if (SHAPES && shapeOf(i) != 0u) { r.photon = false; }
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
    if (SHAPES) { r.radiance *= areaShape(i, c.x + d, -r.wi); }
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
/// L1 (light.rs AreaLight::clear_field_weight): the falloff of the clear field of area light i where the ray from o along d meets its face at t: the ellipse inscribed in the panel (the disk itself), a smootherstep rim whose width is an angle from o, measured to the rim by the first-order (1 - s) / |gradient of s with respect to the direction|.
fn clearField(i: u32, o: vec3f, d: vec3f, t: f32) -> f32 {
  let centre = L(i, 1u); let fx = L(i, 2u).xyz; let fy = L(i, 3u).xyz; let n = L(i, 4u).xyz;
  let hx = centre.w; let hy = select(L(i, 2u).w, hx, L(i, 0u).x == 1.0);
  let q = o + d * t - centre.xyz;
  let u = dot(q, fx) / hx; let v = dot(q, fy) / hy;
  let s2 = u * u + v * v;
  if (s2 >= 1.0) { return 0.0; }
  let s = sqrt(s2);
  var grad = fx * (1.0 / hx);
  if (s > 1e-6) { grad = (fx * (u / hx) + fy * (v / hy)) * (1.0 / s); }
  let k = -dot(grad, d) / dot(n, d);
  let perRadian = t * length(grad + n * k);
  var toRim = 1e30;
  if (perRadian > 0.0) { toRim = (1.0 - s) / perRadian; }
  let distance = max(length(centre.xyz - o), 1e-6);
  let rim = max(CLEAR_RIM * atan(sqrt(hx * hy) / distance), CLEAR_MIN_RIM);
  let x = clamp(toRim / rim, 0.0, 1.0);
  return x * x * x * (x * (6.0 * x - 15.0) + 10.0);
}
/// The light of the area, point and spot lights a ray crosses before tmax. pdf < 0: the camera's ray. offset: how far behind o the vertex it left is. noAreas: none of the lights that send photons (G15: the spheres too).
fn crossed(o: vec3f, d: vec3f, tmax: f32, pdf: f32, c: Chosen, offset: f32, noAreas: bool) -> vec3f {
  var sum = vec3f(0.0);
  for (var i = 0u; i < lightCount(); i++) {
    let flags = L(i, 0u);
    if (flags.x == 2.0 || select(flags.y, flags.z, pdf < 0.0) < 0.5) { continue; }
    let centre = L(i, 1u);
    if (flags.x < 2.0) {
      // G13: the photon map brings the light of the area lights (they all send photons) where the path has been through a surface that focuses it.
      if (noAreas && !(LINKS && linkOfLight(i) != 0u) && !(SHAPES && shapeOf(i) != 0u)) { continue; }
      let n = L(i, 4u); let den = dot(d, n.xyz);
      if (den >= 0.0) { continue; }
      let t = dot(centre.xyz - o, n.xyz) / den;
      if (!(t > EPS && t < tmax)) { continue; }
      let q = o + d * t - centre.xyz; let xy = vec2f(dot(q, L(i, 2u).xyz), dot(q, L(i, 3u).xyz));
      if (flags.x == 0.0) { if (abs(xy.x) > centre.w || abs(xy.y) > L(i, 2u).w) { continue; } } else if (dot(xy, xy) > centre.w * centre.w) { continue; }
      var w = 1.0;
      if (pdf >= 0.0) { let far = offset + t; w = heuristic(pdf, chance(i, c) * far * far / (L(i, 3u).w * -den)); }
      var part = L(i, 5u).xyz * (spread(-den, n.w) * w);
      if (SHAPES) { part *= areaShape(i, o + d * t, -d); }
      // L1: the camera (pdf < 0) sees the clear field of a light that has one (camera flag 2), its luminance bounded.
      if (pdf < 0.0 && flags.z > 1.5) { part *= clearField(i, o, d, t) * min(1.0, CLEAR_MAX / max(lum(part), 1e-30)); }
      if (LINKS && pdf >= 0.0) { let lk = linkOfLight(i); if (lk != 0u) { part *= linkWeigh(lk); } }
      sum += part; tellPart(u32(L(i, 8u).z), part);
    } else if (centre.w > 0.0) {
      // G15: so does it bring the light of the spheres of the point lights and spots.
      if (noAreas && !(LINKS && linkOfLight(i) != 0u) && !(SHAPES && shapeOf(i) != 0u)) { continue; }
      let oc = o - centre.xyz; let r2 = centre.w * centre.w;
      if (dot(oc, oc) <= r2) { continue; }
      let b = dot(oc, d); let e = oc - d * b; let disc = r2 - dot(e, e);
      if (disc < 0.0) { continue; }
      let t = -b - sqrt(disc);
      if (!(t > EPS && t < tmax)) { continue; }
      let vertex = o - d * offset; let v = vertex - centre.xyz;
      var w = spotMask(i, vertex);
      if (pdf >= 0.0) { let omc = sphereCone(centre.w, dot(v, v)); if (omc <= 0.0) { continue; } w *= heuristic(pdf, chance(i, c) / (TAU * omc)); }
      var part = L(i, 5u).xyz * w;
      if (LINKS && pdf >= 0.0) { let lk = linkOfLight(i); if (lk != 0u) { part *= linkWeigh(lk); } }
      sum += part; tellPart(u32(L(i, 8u).z), part);
    }
  }
  return sum;
}
/// The environment and the suns in a direction.
fn escaped(d: vec3f, pdf: f32, c: Chosen, noSuns: bool) -> vec3f {
  var sum = sky(d);
  if (pdf >= 0.0 && sc.env.w > 0.0) { sum *= heuristic(pdf, chance(lightCount(), c) * envPdf(c.x, d)); }
  tellPart(u32(sc.fx2.w), sum);
  for (var i = 0u; i < lightCount(); i++) {
    let flags = L(i, 0u); let sun = L(i, 7u);
    if ((noSuns && !(LINKS && linkOfLight(i) != 0u)) || flags.x != 2.0 || sun.w > 0.5 || select(flags.y, flags.z, pdf < 0.0) < 0.5 || dot(d, L(i, 4u).xyz) < sun.x) { continue; }
    var w = 1.0;
    if (pdf >= 0.0) { w = heuristic(pdf, chance(i, c) / sun.z); }
    var part = L(i, 5u).xyz * w;
    if (LINKS && pdf >= 0.0) { let lk = linkOfLight(i); if (lk != 0u) { part *= linkWeigh(lk); } }
    sum += part; tellPart(u32(L(i, 8u).z), part);
  }
  return sum;
}

//#passes
/// Lights::camera_sees_panel: a light the camera sees (an area light's face, a sphere light) that the ray crosses before tmax.
fn panelSeen(o: vec3f, d: vec3f, tmax: f32) -> bool {
  for (var i = 0u; i < lightCount(); i++) {
    let flags = L(i, 0u);
    if (flags.x == 2.0 || flags.z < 0.5) { continue; }
    let centre = L(i, 1u);
    if (flags.x < 2.0) {
      let n = L(i, 4u); let den = dot(d, n.xyz);
      if (den >= 0.0) { continue; }
      let t = dot(centre.xyz - o, n.xyz) / den;
      if (!(t > EPS && t < tmax)) { continue; }
      let q = o + d * t - centre.xyz; let xy = vec2f(dot(q, L(i, 2u).xyz), dot(q, L(i, 3u).xyz));
      if (flags.x == 0.0) { if (abs(xy.x) > centre.w || abs(xy.y) > L(i, 2u).w) { continue; } } else if (dot(xy, xy) > centre.w * centre.w) { continue; }
      return true;
    } else if (centre.w > 0.0) {
      let oc = o - centre.xyz; let r2 = centre.w * centre.w;
      if (dot(oc, oc) <= r2) { continue; }
      let b = dot(oc, d); let e = oc - d * b; let disc = r2 - dot(e, e);
      if (disc < 0.0) { continue; }
      let t = -b - sqrt(disc);
      if (!(t > EPS && t < tmax)) { continue; }
      if (spotMask(i, o) > 0.0) { return true; }
    }
  }
  return false;
}
//#end
// ---------------------------------------------------------------- the paths (integrator/mod.rs)
/// integrator/mod.rs \`specular_share\`: the share, per channel, of what the surface scatters from wi to wo that its specular lobes reflect (all but the diffuse lobe); none through the surface.
fn specularShare(all: vec3f, diffuse: vec3f, wiz: f32) -> vec3f {
  if (wiz <= 0.0) { return vec3f(0.0); }
  return select(vec3f(0.0), clamp(vec3f(1.0) - diffuse / all, vec3f(0.0), vec3f(1.0)), all > vec3f(0.0));
}
/// L8 (integrator/mod.rs \`lobe_share\`): the share, per channel, of what the surface scatters that does not go through the diffuse lobe: the specular lobes and what goes through the surface (refraction); a particle's forward lobe counts as diffuse.
fn lobeShare(all: vec3f, diffuse: vec3f) -> vec3f {
  return select(vec3f(0.0), clamp(vec3f(1.0) - diffuse / all, vec3f(0.0), vec3f(1.0)), all > vec3f(0.0));
}
/// What respondF gives for the diffuse lobe alone, as a short sum of its own (the whole of respond is not written out again for it: a call is a copy of it in the shader).
fn diffuseLobe(s: Surface, wo: vec3f, wi: vec3f, fs: f32, fg: f32, fa: vec3f) -> vec3f {
  if (wo.z <= 0.0) { return vec3f(0.0); }
  // Through the surface (wi below it) the diffuse lobe is nothing but a particle's forward lobe.
  var d = vec3f(0.0);
  if (wi.z > 0.0) {
    var lobe = s.diffuse * (basePasses(s, wo.z) * basePasses(s, wi.z) * s.norm / PI);
    if (WOVEN && peak(s.sheen) > 0.0) { lobe += sheenF(s, wo, wi); }
    d = lobe * (coatPasses(s, wo.z) * coatPasses(s, wi.z));
  }
  if (EFFECTS && fs > 0.0) {
    var lobe = vec3f(0.0);
    if (abs(wi.z) > 1.0e-6) { lobe = fa * (fs * forwardPhase(fg, -dot(wi, wo)) / abs(wi.z)); }
    d = d * (1.0 - fs) + lobe;
  }
  return d;
}
/// E14: whether the path has used its budget (integrator/mod.rs Prepared::spent): the diffuse and glossy events (depth), or the specular ones (sc.vol.z; 0: the single counter of before).
fn spent(diff: u32, spec: u32) -> bool {
  if (!GLASS_BUDGET) { return diff + spec >= u32(sc.floor.z); }
  return diff >= u32(sc.floor.z) || (sc.vol.z > 0.0 && f32(spec) >= sc.vol.z);
}
/// E14: whether the last lobe scatter() drew from is no wider than bsdf.rs NARROW_ALPHA.
var<private> lobeNarrow: bool;
const NARROW_ALPHA = 0.0225;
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
  if (sc.back.w == 0.0) { return escaped(d, -1.0, Chosen(vec3f(0.0), -1.0), false) * sc.optics.z; }
  if (PLATE && sc.back.w == 3.0) { let c = backplate(); tellPart(u32(sc.caus.w), c); return c; }
  tellPart(u32(sc.caus.w), sc.back.xyz);
  return sc.back.xyz;
}
/// What a straight ray keeps of its light crossing the passable part \`id\` at a hit (Prepared::straight_through): a cut-out lets \`1 - opacity\` through, a thin wall its straight transmittance.
/// G12: what a hit is of a particle (its tint, and its shape plus one; 0: not a particle).
fn partOf(h: Hit) -> vec4f {
  if (EFFECTS && isParticle(h)) { let r = tris[h.tri]; return vec4f(r.n2.xyz, r.n2.w + 1.0); }
  return vec4f(0.0);
}
/// The particle's own material: its tint, a disc a thin wall (integrator particle_material); the weather's drops are thin walls of water.
fn particleMat(id: u32, m0: Mat, pt: vec4f) -> Mat {
  var m = m0;
  if (EFFECTS && pt.w > 0.5) {
    let f = setFlags(id);
    if ((f & 128u) != 0u) { m.base *= pt.xyz; }
    if (u32(pt.w) == 2u && (f & 32u) != 0u) { m.thin = 1.0; }
  }
  return m;
}
/// Where a ray that crossed the surface it met straight goes on from (Prepared::straight_through): from just behind the surface, or, from a small clear particle that is not a thin wall, from beyond its far side.
fn crossOrigin(h: Hit, o: vec3f, d: vec3f, hit: vec3f, n: vec3f, id: u32, pt: vec4f) -> vec3f {
  if (EFFECTS && pt.w > 0.5 && (setFlags(id) & 8u) != 0u) {
    let m = particleMat(id, matAt(u32(surfaces[id * ${SURFACE_VEC4}u + 11u].w)), pt);
    if (m.thin < 0.5) {
      let far = o + d * particleExit(h.tri, o, d, h.t, false);
      return lift(far, particleNormal(h.tri, far));
    }
  }
  return lift(hit, -n);
}
fn keepAt(id: u32, t: Tri, b: vec3f, hit: vec3f, wound: vec3f, d: vec3f, n: vec3f, pt: vec4f) -> vec3f {
  let block = u32(surfaces[id * ${SURFACE_VEC4}u + 11u].w);
  var m = particleMat(id, matAt(block), pt);
  let prog = u32(surfaces[id * ${SURFACE_VEC4}u + 20u].z);
  let runs = SEE_PROGRAMS && prog > 0u;
  if (runs || (TEXTURES && m.images > 0.5)) {
    var l = localOf(id, t, b, hit, wound);
    // ProgramSetup::at_shadow: the program at the hit's own normal, every image on level 0.
    if (runs) { hostAt(id, t, b, hit, wound, d, &l); _ = shadingPoint(&l, host.normal, -d); runProgram(prog); m = resolved(m); }
    if (TEXTURES && m.images > 0.5) { m = evaluate(block, m, &l, vec3f(0.0), vec3f(0.0), l.n, false).m; }
  }
  if (WEATHER) {
    // S3c: the rain, dust and snow on it; the drops' caps are thin walls of water.
    let wat = u32(surfaces[id * ${SURFACE_VEC4}u + 23u].z);
    if (wat != 0u && pt.w < 0.5 && m.emitter < 0.5) {
      let lay = partLayers(wat, u32(t.p1.w), b);
      if (lay.x > 0.0 || lay.y > 0.0 || lay.z > 0.0) { m = weathered(m, lay, surfaces[id * ${SURFACE_VEC4}u + 24u].z); }
    }
    if ((recFlags(id) & 8u) != 0u) { m.thin = 1.0; }
  }
  // A small clear particle (a drop) is crossed whole as a thin wall of its material (S4b).
  if (EFFECTS && pt.w > 0.5 && (setFlags(id) & 8u) != 0u) { m.thin = 1.0; }
  let there = clamp(m.opacity, 0.0, 1.0);
  var kept = vec3f(1.0 - there);
  if (GLASS) { m.film = surfaces[id * ${SURFACE_VEC4}u + 27u]; kept += straight(m, dot(n, d)) * there; }
  return kept;
}
/// Prepared::walk: what a straight ray keeps of its light up to the first surface that stops it, and where that is (FAR: nothing does; not nearest: only whether something does).
struct Walk { keep: vec3f, t: f32 }
fn walk(o0: vec3f, d: vec3f, limit: f32, floorAt: f32, nearest: bool) -> Walk {
  if (!PASSABLE && !(LINKS && castLink != 0u)) { let h = traceShadow(o0, d, limit, !nearest); return Walk(vec3f(1.0), min(select(FAR, h.t, h.tri != 0xffffffffu), floorAt)); }
  var keep = vec3f(1.0); var o = o0; var travelled = 0.0; var tmax = limit;
  for (var k = 0u; k < 32u; k++) {
    let h = traceShadow(o, d, tmax, false);
    if (h.tri == 0xffffffffu || travelled + h.t >= floorAt) { return Walk(keep, floorAt); }
    let t = hitTri(h, o, d); let id = u32(t.p0.w);
    // L8: a part that does not cast this light's shadow is crossed as if it were not there (Prepared::shadow_linked).
    if (LINKS && castLink != 0u && !linkCasts(castLink, id - ${FIRST_RECORD}u)) {
      travelled += h.t; o = o + d * h.t; tmax = select(FAR, limit - travelled, limit < FAR);
      if (!(tmax > EPS)) { return Walk(keep, FAR); }
      continue;
    }
    if (surfaces[id * ${SURFACE_VEC4}u + 10u].w < 0.5) { return Walk(keep, travelled + h.t); }
    let b = vec3f(1.0 - h.b.x - h.b.y, h.b);
    let hit = t.p0.xyz * b.x + t.p1.xyz * b.y + t.p2.xyz * b.z;
    let wound = cross(t.p1.xyz - t.p0.xyz, t.p2.xyz - t.p0.xyz);
    var n = normalize(wound); if (dot(n, d) > 0.0) { n = -n; }
    let pt = partOf(h);
    keep *= keepAt(id, t, b, hit, wound, d, n, pt);
    if (peak(keep) <= 0.0) { return Walk(vec3f(0.0), travelled + h.t); }
    let next = crossOrigin(h, o, d, hit, n, id, pt);
    travelled += dot(next - o, d); o = next; tmax = select(FAR, limit - travelled, limit < FAR);
    if (!(tmax > EPS)) { return Walk(keep, FAR); }
  }
  return Walk(vec3f(0.0), travelled);
}
/// Prepared::shadow: what of a light's comes through (black: nothing).
fn arrives(o: vec3f, d: vec3f, distance: f32, link: u32) -> vec3f {
  // L8: with a shadow link only the parts of its set block the ray, and the floor only when it is one.
  let linked = LINKS && link != 0u && surfaces[link - 1u].w > 0.5;
  if (!PASSABLE && !linked) { return vec3f(select(1.0, 0.0, blocked(o, d, distance))); }
  let limit = select(FAR, distance * 0.9999, distance < FAR);
  var floorAt = FAR;
  if (sc.floor.x == 1.0 && d.z != 0.0 && (!linked || linkCasts(link, 0xffffffffu))) { let t = (sc.floor.y - o.z) / d.z; if (t > EPS && t < limit) { floorAt = t; } }
  if (linked) { castLink = link; }
  let w = walk(o, d, limit, floorAt, false);
  castLink = 0u;
  return select(vec3f(0.0), w.keep, w.t >= FAR);
}
/// integrator/mod.rs floor_light: the luminance of the light that reaches the floor plane where the ray meets it at t, with the scene in the way (x) and without it (y): one light sample and one sample of a white Lambertian plane.
fn floorLight(o: vec3f, d: vec3f, t: f32) -> vec2f {
  // L8: the catcher's light has no vertex behind it: no link applies and the weights count as diffuse.
  linkKnown = false; linkShare = vec3f(0.0);
  var x = o + d * t; x.z = sc.floor.y;
  let n = vec3f(0.0, 0.0, select(-1.0, 1.0, d.z < 0.0));
  let prior = lift(x, n); let f = basis(n); let by = Chosen(x, -1.0);
  var lit = 0.0; var open = 0.0;
  // A light's ray, then one by the cosine (one call of walk in the code: the compilers write each out).
  for (var k = 0u; k < 2u; k++) {
    var wi: vec3f; var limit = FAR; var light = 0.0; var pdf = 0.0; var shadow = true;
    if (k == 0u) {
      let us = rnd(); let ls = lightSample(by, us, rnd2());
      wi = ls.wi; let z = dot(wi, n);
      if (!(ls.pdf > 0.0 && lum(ls.radiance) > 0.0 && z > 0.0)) { continue; }
      var w = 1.0;
      if (!ls.delta && ls.glossy) { w = heuristic(ls.pdf, z / PI); }
      light = lum(ls.radiance) / PI * z * w / ls.pdf;
      if (!(light < FAR)) { continue; }
      limit = select(FAR, ls.distance * 0.9999, ls.distance < FAR); shadow = ls.shadow;
    } else {
      let l = cosine(rnd2());
      if (l.z <= 0.0) { continue; }
      wi = normalize(f * l); pdf = l.z / PI;
    }
    var h = Walk(vec3f(1.0), FAR);
    if (shadow) { h = walk(prior, wi, limit, FAR, k == 1u); }
    if (k == 0u) { open += light; if (h.t >= FAR) { lit += light * lum(h.keep); } continue; }
    let all = crossed(prior, wi, FAR, pdf, by, 0.0, false) + escaped(wi, pdf, by, false);
    var got = all;
    if (h.t < FAR) { got = crossed(prior, wi, h.t, pdf, by, 0.0, false); }
    let a = lum(all); let r = lum(got * h.keep);
    if (a < FAR && r < FAR) { open += a; lit += r; }
  }
  return vec2f(lit, open);
}
fn catcher(o: vec3f, d: vec3f, t: f32) -> vec4f {
  var x = o + d * t; x.z = sc.floor.y;
  let n = vec3f(0.0, 0.0, select(-1.0, 1.0, d.z < 0.0));
  let l = floorLight(o, d, t); let lit = l.x; let open = l.y;
  let keep = select(1.0, clamp(lit / open, 0.0, 1.0), open > 0.0);
//#passes
  if (SPLIT && shadowMode) { shadowRes = vec2f(1.0 - keep, 1.0); return vec4f(0.0); }
//#end
  if (sc.back.w == 2.0) { return vec4f(0.0, 0.0, 0.0, 1.0 - keep); }
  // G13: the caustics on it, relative to the open floor's light, times the background (with a transparent one they are not shown).
  var caustic = vec3f(0.0);
  if (CAUSTICS && open > 0.0) {
    let depth = u32(sc.floor.z);
    let c = gatherPhotons(x, n, select(0u, depth - 1u, depth > 1u), true, load(1u), vec3f(0.0, 0.0, 1.0), mat3x3f(vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), vec3f(0.0, 0.0, 1.0)), 0.0) / open;
    if (finite(c)) { caustic = clamp(c, vec3f(0.0), vec3f(64.0)); }
  }
  tell = SPLIT;
  let seen = behind(d);
  tell = false;
  return vec4f(seen * (keep + caustic), 1.0);
}
// ---------------------------------------------------------------- G9: what is inside a solid (integrator/medium.rs, integrator/nested.rs, integrator/mod.rs)
const NONE = 0xffffffffu;
const MAX_EVENTS = 1024u;
const ROULETTE_AFTER = 32u;
const MAX_FALSE_HITS = 64u;
const WALL_MIN_COS = 0.9659258;
/// The medium the path is inside: its extinction and scattering by mm, its anisotropy and the solid's index; whether the path is in one.
var<private> mT: vec3f;
var<private> mS: vec3f;
var<private> mG: f32;
var<private> mIor: f32;
var<private> scat: bool;
/// A solid's record (scene.ts \`mediumRecords\`): extinction and anisotropy, then scattering and a code (its priority times 4, 2 for a wall, 1 for a medium).
fn recCode(rec: u32) -> u32 { return u32(surfaces[rec + 1u].w); }
fn loadMedium(rec: u32, ior: f32) { let a = surfaces[rec]; mT = a.xyz; mG = a.w; mS = surfaces[rec + 1u].xyz; mIor = ior; }
fn channelOf(c: vec3f, k: u32) -> f32 { return select(select(c.z, c.y, k == 1u), c.x, k == 0u); }
/// medium.rs \`phase\`: the Henyey-Greenstein phase function of the cosine between the direction arrived along and the one left along.
fn phaseHG(c: f32, g: f32) -> f32 {
  let d = 1.0 + g * g - 2.0 * g * c;
  return (1.0 - g * g) / (4.0 * PI * d * sqrt(max(d, 1e-12)));
}
/// medium.rs \`sample_phase\`: a direction around \`dir\` distributed by it (xyz), and its density (w).
fn phaseSample(dir: vec3f, g: f32, u: vec2f) -> vec4f {
  var c = 1.0 - 2.0 * u.x;
  if (abs(g) >= 1e-3) { let q = (1.0 - g * g) / (1.0 - g + 2.0 * g * u.x); c = clamp((1.0 + g * g - q * q) / (2.0 * g), -1.0, 1.0); }
  let sn = sqrt(max(0.0, 1.0 - c * c)); let phi = TAU * u.y;
  return vec4f(normalize(basis(dir) * vec3f(sn * cos(phi), sn * sin(phi), c)), phaseHG(c, g));
}
/// How a walk ended: 0 the path crossed the solid without scattering (\`h\` is the surface that takes it), 1 it leaves after scattering (the exit lobe takes it), 2 it escaped, 3 it was absorbed.
struct Walked { kind: u32, h: Hit, pdf: f32 }
/// medium.rs \`walk\`: the path walks inside the solid until it leaves it. \`o\`, \`d\`: on return, the last segment of the walk; \`through\`: times its weight (spectral MIS over the three channels).
fn walkMedium(o: ptr<function, vec3f>, d: ptr<function, vec3f>, through: ptr<function, vec3f>, events: ptr<function, u32>) -> Walked {
  let entry = *through;
  let hero = min(u32(rnd() * 3.0), 2u);
  let sigmaHero = channelOf(mT, hero);
  let absorb = max(mT - mS, vec3f(0.0));
  var w = vec3f(1.0); var ratio = vec3f(1.0);
  var count = 0u; var pdf = 0.0;
  loop {
    let h = trace(*o, *d, FAR, false);
    let hits = h.tri != NONE;
    let tHit = select(FAR, h.t, hits);
    let cap = *events >= MAX_EVENTS || !(sigmaHero > 0.0);
    var t = FAR;
    if (!cap) { t = -log(1.0 - rnd()) / sigmaHero; }
    if (t < tHit) {
      // A scattering event.
      let tr = exp(-mT * t); let p = mT * tr; let f = mS * tr;
      let ph = channelOf(p, hero);
      if (!(ph > 0.0)) { return Walked(3u, h, 0.0); }
      w *= f / ph; ratio *= p / ph;
      let m = peak(ratio);
      if (m > 0.0) { w /= m; ratio /= m; }
      count++; *events += 1u;
      let current = entry * (w * (3.0 / (ratio.x + ratio.y + ratio.z)));
      if (!(peak(current) > 0.0 && finite(current))) { return Walked(3u, h, 0.0); }
      if (count > ROULETTE_AFTER) {
        let survive = clamp(peak(current) / peak(entry), 0.05, 1.0);
        if (rnd() >= survive) { return Walked(3u, h, 0.0); }
        w /= survive;
      }
      let x = *o + *d * t;
      let q = phaseSample(*d, mG, rnd2());
      pdf = q.w; *o = x; *d = q.xyz;
      continue;
    }
    // The boundary (or, past the last step, straight to it keeping all but absorption).
    if (hits) {
      if (cap) { w *= exp(-absorb * tHit); }
      else {
        let p = exp(-mT * tHit); let ph = channelOf(p, hero);
        if (!(ph > 0.0)) { return Walked(3u, h, 0.0); }
        w *= p / ph; ratio *= p / ph;
      }
    }
    *through = entry * (w * (3.0 / (ratio.x + ratio.y + ratio.z)));
    if (!(peak(*through) > 0.0 && finite(*through))) { return Walked(3u, h, 0.0); }
    if (!hits) { return Walked(2u, h, pdf); }
    if (count == 0u) { return Walked(0u, h, pdf); }
    let t3 = hitTri(h, *o, *d);
    let wound = cross(t3.p1.xyz - t3.p0.xyz, t3.p2.xyz - t3.p0.xyz);
    var ng = normalize(wound); if (dot(ng, *d) > 0.0) { ng = -ng; }
    let b = vec3f(1.0 - h.b.x - h.b.y, h.b);
    let point = t3.p0.xyz * b.x + t3.p1.xyz * b.y + t3.p2.xyz * b.z;
    let c = clamp(-dot(*d, ng), 0.0, 1.0);
    // medium.rs \`exit_or_reflect\`: the boundary's Fresnel from inside decides; past the last step it always lets the walk out.
    if (cap || rnd() >= dielectricF(c, 1.0 / max(mIor, 1.0001))) { return Walked(1u, h, pdf); }
    // Reflected back in (a step of the path, for the cap).
    *events += 1u;
    *d = normalize(*d + ng * (2.0 * c)); *o = lift(point, ng);
  }
}

// nested.rs: the clear solids a path is inside, in the order it entered them (the instance, its priority, its index, its material's block).
var<private> lInst: array<u32, 8>;
var<private> lPri: array<u32, 8>;
var<private> lIor: array<f32, 8>;
var<private> lBlock: array<u32, 8>;
var<private> lLen: u32;
fn listFind(inst: u32) -> i32 {
  for (var k = i32(lLen) - 1; k >= 0; k--) { if (lInst[k] == inst) { return k; } }
  return -1;
}
/// Where the solid of highest priority is (of equal ones, the last entered), leaving out \`skip\`; -1: none.
fn listTop(skip: i32) -> i32 {
  var best = -1;
  for (var k = 0; k < i32(lLen); k++) {
    if (k == skip) { continue; }
    if (best < 0 || lPri[k] >= lPri[best]) { best = k; }
  }
  return best;
}
fn indexOfTop(k: i32) -> f32 { if (k < 0) { return 1.0; } return lIor[k]; }
/// \`Interior::crossing\`: the index of the medium beyond a true interface of the solid (1: the air), or -1 for a false hit the path crosses straight.
fn crossing(inst: u32, priority: u32, entering: bool) -> f32 {
  let top = listTop(-1);
  if (entering) {
    if ((top >= 0 && priority < lPri[top]) || listFind(inst) >= 0) { return -1.0; }
    return indexOfTop(top);
  }
  let k = listFind(inst);
  if (k < 0) { return indexOfTop(top); }
  if (k != top) { return -1.0; }
  return indexOfTop(listTop(k));
}
/// \`Interior::pass\`: the path goes into the solid (noted) or out of it (forgotten).
fn listPass(inst: u32, priority: u32, ior: f32, block: u32, entering: bool) {
  if (entering) {
    if (lLen < 8u && listFind(inst) < 0) { lInst[lLen] = inst; lPri[lLen] = priority; lIor[lLen] = ior; lBlock[lLen] = block; lLen++; }
    return;
  }
  let k = listFind(inst);
  if (k < 0) { return; }
  for (var j = u32(k); j + 1u < lLen; j++) { lInst[j] = lInst[j + 1u]; lPri[j] = lPri[j + 1u]; lIor[j] = lIor[j + 1u]; lBlock[j] = lBlock[j + 1u]; }
  lLen--;
}
/// \`inside_of\`: the absorption of the solid the path is in now (the list's top), which also tells the scattering medium if it has one.
fn topMedium() -> vec3f {
  scat = false;
  let k = listTop(-1);
  if (k < 0) { return vec3f(0.0); }
  let b = lBlock[k];
  let rec = u32(surfaces[b + 6u].w);
  if (MEDIA && rec > 0u && (recCode(rec) & 1u) != 0u) { scat = true; loadMedium(rec, lIor[k]); }
  return surfaces[b + 5u].xyz;
}

/// Whether a part's face is the outside of its solid for a ray along \`d\` (the winding's side, turned by a mirror and a mesh wound inwards).
fn outsideOf(id: u32, wound: vec3f, d: vec3f) -> bool { return dot(wound, d) * surfaces[id * ${SURFACE_VEC4}u + 20u].y < 0.0; }
/// Prepared::far_face: where light arriving along \`d\` at \`point\` (on the outside of part \`id\`, facing \`n\`) and refracting into it leaves it again, when it is a thin wall for the exit vertices of a medium: the length inside, the far point, the far face's facing normal and the Fresnel transmittance out of it.
struct Far { t: f32, point: vec3f, n2: vec3f, out: f32, ok: bool }
fn farFace(id: u32, point: vec3f, n: vec3f, d: vec3f) -> Far {
  let none = Far(0.0, vec3f(0.0), vec3f(0.0), 0.0, false);
  let block = u32(surfaces[id * ${SURFACE_VEC4}u + 11u].w);
  if (block == 0u) { return none; }
  let rec = u32(surfaces[block + 6u].w);
  if (rec == 0u || (recCode(rec) & 2u) == 0u) { return none; }
  let ior = surfaces[block + 1u].y;
  // bsdf.rs \`refract\`(-d, n, ior).
  let ci = -dot(d, n); let s2 = (1.0 - ci * ci) / (ior * ior);
  if (s2 >= 1.0) { return none; }
  let inside = normalize(n * (ci / ior - sqrt(1.0 - s2)) + d / ior);
  let start = lift(point, -n);
  let h = traceShadow(start, inside, 5.0, false);
  if (h.tri == NONE) { return none; }
  let t3 = hitTri(h, start, inside);
  let wound = cross(t3.p1.xyz - t3.p0.xyz, t3.p2.xyz - t3.p0.xyz);
  var n2 = normalize(wound); if (dot(n2, inside) > 0.0) { n2 = -n2; }
  if (u32(t3.p0.w) != id || outsideOf(id, wound, inside) || dot(n, n2) < WALL_MIN_COS) { return none; }
  let b = vec3f(1.0 - h.b.x - h.b.y, h.b);
  return Far(h.t, t3.p0.xyz * b.x + t3.p1.xyz * b.y + t3.p2.xyz * b.z, n2, 1.0 - dielectricF(-dot(inside, n2), 1.0 / ior), true);
}
/// Prepared::shadow_from_exit: a shadow ray of a medium's exit vertex: what comes through (ok: none of it is blocked), and whether it crossed a wall. Besides the cut-outs and the thin walls, it crosses a thin smooth clear wall as if the two refractions cancelled.
struct Exited { keep: vec3f, ok: bool, walls: bool }
fn exitArrives(o0: vec3f, d: vec3f, distance: f32) -> Exited {
  let limit = select(FAR, distance * 0.9999, distance < FAR);
  var floorAt = FAR;
  if (sc.floor.x == 1.0 && d.z != 0.0) { let t = (sc.floor.y - o0.z) / d.z; if (t > EPS && t < limit) { floorAt = t; } }
  var keep = vec3f(1.0); var o = o0; var travelled = 0.0; var tmax = limit; var walls = false;
  for (var k = 0u; k < 32u; k++) {
    let h = traceShadow(o, d, tmax, false);
    if (h.tri == NONE) { return Exited(keep, floorAt >= FAR && peak(keep) > 0.0, walls); }
    if (travelled + h.t >= floorAt) { return Exited(keep, false, walls); }
    let t = hitTri(h, o, d); let id = u32(t.p0.w);
    let b = vec3f(1.0 - h.b.x - h.b.y, h.b);
    let hit = t.p0.xyz * b.x + t.p1.xyz * b.y + t.p2.xyz * b.z;
    let wound = cross(t.p1.xyz - t.p0.xyz, t.p2.xyz - t.p0.xyz);
    var n = normalize(wound); if (dot(n, d) > 0.0) { n = -n; }
    var next: vec3f;
    if (PASSABLE && surfaces[id * ${SURFACE_VEC4}u + 10u].w >= 0.5) {
      let pt = partOf(h);
      keep *= keepAt(id, t, b, hit, wound, d, n, pt);
      next = crossOrigin(h, o, d, hit, n, id, pt);
    } else {
      if (!outsideOf(id, wound, d)) { return Exited(keep, false, walls); }
      let f = farFace(id, hit, n, d);
      if (!f.ok) { return Exited(keep, false, walls); }
      let m = matAt(u32(surfaces[id * ${SURFACE_VEC4}u + 11u].w));
      let into = 1.0 - dielectricF(-dot(d, n), m.ior);
      var tint = clamp(m.base, vec3f(0.0), vec3f(1.0));
      if (m.absorbs > 0.5) { tint = exp(-m.sigma * f.t); }
      keep *= tint * (into * f.out);
      walls = true;
      next = lift(f.point, -f.n2);
    }
    if (!(peak(keep) > 0.0)) { return Exited(keep, false, walls); }
    travelled += dot(next - o, d); o = next;
    tmax = select(FAR, limit - travelled, limit < FAR);
    if (!(tmax > EPS)) { return Exited(keep, true, walls); }
  }
  return Exited(keep, false, walls);
}

fn radiance(o0: vec3f, d0: vec3f) -> vec4f {
  var o = o0; var d = d0;
  linkKnown = false; linkShare = vec3f(0.0); castLink = 0u;
  var sum = vec3f(0.0); var through = vec3f(1.0); var alpha = 1.0;
  var pdf = -1.0; var prior = Chosen(o, -1.0);
//#guides
  // G20: past the first event of a chain through glass the ray is no camera ray any more.
  if (guideEvent > 0u) { pdf = 1.0; }
//#end
  let depth = u32(sc.floor.z);
  // Since the last vertex: the distance through what let the ray pass without turning. The cut-outs so far. The width of the path's cone at that vertex (G5).
  var offset = 0.0; var cutouts = 0u; var cone = sc.cone.z;
  // E14: the events spent against the diffuse and the specular budgets, and the bounces the clamp counts (the vertices since the first one that was not specular). With the mode off every event is a diffuse one and all of them are the bounces of before.
  var diff = 0u; var spec = 0u; var clampN = 0u;
  // G15: the path's vertices so far: which of the Sobol points' dimensions the next one draws (sampler.rs bounce_dim; past the tenth, the PCG stream's).
  var vtx = 0u;
  // G6: the absorption of the solid the path is in, and the wavelength it carries since its first dispersive glass (0: none yet).
  var inside = vec3f(0.0); var lambda0 = 0.0;
  // G9: the steps of the path's walks in a medium; where a walk left (the albedo of the exit lobe: 0 at any other vertex); the false hits crossed; the light selection and density of the last exit vertex, and the wall its rays are inside (E9b).
  var events = 0u; var falseHits = 0u;
  var exitPdf = -1.0; var exitPrior = prior; var wallId = NONE; var wallBefore = 0.0;
  // G12: every vertex since the camera scattered by a narrow lobe (the path still sees small clear particles refract); small clear particles crossed straight since the last vertex; the weight of the widened particles the camera ray went through or shaded (their coverage).
  var sharp = true; var crossings = 0u; var alphaW = 1.0;
  // G13: where the path is in the split of the caustics (caustics.rs CausticState): 0 before its first surface that does not focus light, 1 after one, 2 after one and through a surface that focuses light since.
  var cstate = 0u;
  scat = false; lLen = 0u;
  loop {
    var h = Hit(FAR, NONE, vec2f(0.0), NOINST);
    var exitEta2 = 0.0;
    if (MEDIA && scat) {
      // Inside a medium: the walk takes the place of the straight segment.
      let wk = walkMedium(&o, &d, &through, &events);
      if (wk.kind == 3u) { break; }
      h = wk.h;
      if (wk.kind == 1u) { exitEta2 = mIor * mIor; pdf = wk.pdf; offset = 0.0; scat = false; }
    } else { h = traceKind(o, d, FAR, false, select(select(KIND_ROUGH, KIND_SECONDARY, sharp), KIND_CAMERA, pdf < 0.0)); }
    var tf = FAR;
    if (exitEta2 == 0.0 && (sc.floor.x == 1.0 || ((CATCHER || SPLIT) && sc.floor.x == 2.0 && pdf < 0.0))) { if (d.z != 0.0) { let t = (sc.floor.y - o.z) / d.z; if (t > EPS) { tf = t; } } }
    let near = min(h.t, tf);
//#passes
    if (PASSES && firstOnly) {
      // G14 (integrator/mod.rs first_hit): what the camera ray meets first: nothing (or a light panel it sees), the floor, or a surface (below).
      if (near >= FAR || (pdf < 0.0 && panelSeen(o, d, near))) { fhKind = 0u; return vec4f(0.0); }
      if (tf < h.t) { fhKind = 1u; fhT = tf; fhNormal = vec3f(0.0, 0.0, select(-1.0, 1.0, d.z < 0.0)); fhAlbedo = surfaces[0].xyz; return vec4f(0.0); }
    }
//#end
//#passes
    if (SPLIT && shadowMode) {
      // The shadow of the floor: nothing met (open, no shadow), an object first (neither), or the floor (the catcher's own light, below).
      shadowRes = vec2f(0.0, select(0.0, 1.0, near >= FAR));
      if (!(tf < h.t)) { return vec4f(0.0); }
    }
//#end
//#lit
    if (GLASS && near < FAR) { through *= exp(-inside * near); }
    // S5: the ambient volumes (integrator/mod.rs): delta tracking along the segment decides whether the ray scatters in the air before the surface (or the sky); inside a solid the air is absent. What the camera ray meets first (G14) is behind it.
    var vHit = false; var vT = near;
    if (VOLUMES && !(PASSES && firstOnly) && exitEta2 == 0.0 && !(MEDIA && scat) && !(GLASS && peak(inside) > 0.0)) { vHit = volFlight(o, d, near); if (vHit) { vT = evT; } }
    // G13: the photon map brings the light of the lights that send photons here.
    let dropped = CAUSTICS && cstate == 2u;
    // After a walk, the segment to its exit vertex crosses no light.
    var on = vec3f(0.0);
    if (exitEta2 == 0.0) { tell = SPLIT; on = crossed(o, d, vT, pdf, prior, offset, dropped); tell = false; }
    let seen = capped(through * on, clampN >= 2u);
    sum += seen;
    giveParts(through, through * on, seen);
    if (VOLUMES && vHit) {
      // S5: a real collision in the air: a scattering vertex. The albedo is what it keeps (the rest is a weight lost, so a white medium loses nothing).
      if (spent(diff, spec)) { break; }
      let p = o + d * vT;
      through *= evAlbedo;
      let g = evG;
      // Next-event estimation, as at a surface: one light, the phase function for the BSDF; what the air in between lets through by ratio tracking.
      let here = choose(p);
      let us = rnd(); let ls = lightSample(here, us, rnd2());
      let dropNee = CAUSTICS && cstate == 2u;
      if (ls.pdf > 0.0 && ls.pdf < FAR && lum(ls.radiance) > 0.0 && !(dropNee && ls.photon)) {
        let ph = phaseHG(dot(d, ls.wi), g);
        var kept = vec3f(1.0);
        if (ls.shadow) { kept = arrives(p, ls.wi, ls.distance, select(0u, ls.link, LINKS)); }
        if (peak(kept) > 0.0) {
          kept *= volThrough(p, ls.wi, ls.distance);
          var k = 1.0;
          if (!ls.delta && ls.glossy) { k = heuristic(ls.pdf, ph); }
          let added = capped(through * kept * ls.radiance * (ph * k / ls.pdf), clampN >= 1u);
          sum += added;
//#passes
          if (SPLIT) { giveOne(added, vec3f(0.0), ls.group); }
//#end
        }
      }
      // The next direction: the phase function's own, so its weight is one.
      let ps = phaseSample(d, g, rnd2());
      if (!(ps.w > 0.0 && ps.w < FAR)) { break; }
      if (diff >= 2u) { let q = clamp(peak(through), 0.05, 1.0); if (rnd() >= q) { break; } through /= q; }
      if (!(peak(through) > 0.0 && finite(through))) { break; }
      cone += sc.cone.y * (offset + vT);
      pdf = ps.w; prior = here; sharp = false; crossings = 0u; offset = 0.0;
      linkKnown = false; linkShare = vec3f(0.0);
      exitPdf = -1.0; wallId = NONE;
      o = p; d = ps.xyz; diff++; clampN++;
      continue;
    }
    if (near >= FAR) {
      if (pdf < 0.0) {
        if (sc.back.w == 2.0) { alpha = select(0.0, 1.0, peak(on) > 0.0); }
        else {
          tell = SPLIT; let shown = through * behind(d); tell = false;
          sum += shown;
          giveParts(through * select(1.0, sc.optics.z, sc.back.w == 0.0), shown, shown);
        }
      } else {
        tell = SPLIT; let lit = through * escaped(d, pdf, prior, dropped); tell = false;
        let added = capped(lit, clampN >= 2u);
        sum += added;
        giveParts(through, lit, added);
      }
      break;
    }
//#unlit
    // S8: a strand hit scatters by its fibre's lobes (integrator/mod.rs, bsdf/fibre.rs): a vertex of its own, like the air's: next-event estimation, the lobes for the next direction, and the shadow and bounce rays start beyond the strand's own tube.
    if (STRANDS && tf >= h.t && h.tri != NONE && h.tri != CAP && tris[h.tri].n0.w < -2.5) {
      if (spent(diff, spec)) { break; }
      let rec = u32(tris[h.tri].p0.w); let fset = u32(tris[h.tri].n1.y);
      let sh = strandShade(h.tri, o, d, h.t);
      let nrm = normalize(sh.normal - sh.tangent * dot(sh.normal, sh.tangent));
      let fx = sh.tangent; let fy = cross(nrm, sh.tangent); let fz = nrm;
      let wo = vec3f(dot(-d, fx), dot(-d, fy), dot(-d, fz));
      let p = o + d * h.t;
//#guides
      fhCode = 0u;
//#end
//#passes
      if (PASSES && firstOnly) { fhKind = 2u; fhT = h.t; fhNormal = select(nrm, -nrm, dot(nrm, d) > 0.0); fhId = rec; fhTri = 0u; fhAlbedo = load(rec).f0m; return vec4f(0.0); }
//#end
      linkKnown = false; linkShare = vec3f(0.0);
      let here = choose(p);
      let us = rnd(); let ls = lightSample(here, us, rnd2());
      let dropNee = CAUSTICS && cstate == 2u;
      if (ls.pdf > 0.0 && ls.pdf < FAR && lum(ls.radiance) > 0.0 && !(dropNee && ls.photon)) {
        let wl = vec3f(dot(ls.wi, fx), dot(ls.wi, fy), dot(ls.wi, fz));
        let f = fibreEval(fset, wo, wl);
        if (peak(f) > 0.0) {
          let across = sqrt(max(1.0e-4, 1.0 - dot(ls.wi, sh.tangent) * dot(ls.wi, sh.tangent)));
          let go = sh.radius / across * 1.01 + EPS;
          let org = sh.centre + ls.wi * go;
          let gone = dot(org - p, ls.wi);
          let dist = ls.distance - max(gone, 0.0);
          var kept = vec3f(1.0);
          if (ls.shadow && dist > EPS) { kept = arrives(org, ls.wi, dist, select(0u, ls.link, LINKS)); }
          if (peak(kept) > 0.0) {
            if (VOLUMES) { kept *= volThrough(org, ls.wi, max(dist, 0.0)); }
            var k = 1.0;
            if (!ls.delta && ls.glossy) { k = heuristic(ls.pdf, fibrePdf(fset, wo, wl)); }
            let added = capped(through * kept * f * ls.radiance * (sgCosine(wl) * k / ls.pdf), clampN >= 1u);
            sum += added;
//#passes
            if (SPLIT) { giveOne(added, vec3f(0.0), ls.group); }
//#end
          }
        }
      }
      let fs = fibreSample(fset, wo, vec4f(rnd(), rnd(), rnd(), rnd()));
      if (!(fs.pdf > 0.0)) { break; }
      through *= fs.weight;
      if (diff >= 2u) { let q = clamp(peak(through), 0.05, 1.0); if (rnd() >= q) { break; } through /= q; }
      if (!(peak(through) > 0.0 && finite(through))) { break; }
      let wn = normalize(fx * fs.wi.x + fy * fs.wi.y + fz * fs.wi.z);
      let acrossN = sqrt(max(1.0e-4, 1.0 - dot(wn, sh.tangent) * dot(wn, sh.tangent)));
      let origin = sh.centre + wn * (sh.radius / acrossN * 1.01 + EPS);
      cone += sc.cone.y * (offset + h.t);
      pdf = fs.pdf; prior = here; sharp = sharp && fs.pdf >= 100.0; crossings = 0u;
      offset = max(dot(origin - p, wn), 0.0);
      linkKnown = false; linkShare = vec3f(0.0);
      exitPdf = -1.0; wallId = NONE;
      o = origin; d = wn; diff++; clampN++;
      continue;
    }
    var x: vec3f; var ng: vec3f; var ns: vec3f; var id = 0u; var block = 0u; var prog = 0u; var m: Mat; var from0: vec3f; var outside = true;
//#passes
    var grain = vec3f(0.0); var tinted = false; var albedoRaw = vec3f(0.0);
//#end
//#plain
    var grain = vec3f(0.0); var tinted = false;
//#end
    // G9: the record of the solid the part is, and its index; whether it nests (S7), and the index of what is beyond its surface.
    var rec = 0u; var solidIor = 1.0; var solid = false; var nestedOther = 0.0;
    let onFloor = tf < h.t;
    var floorMat = false;
    var virt = false; var isPart = false; var pt = vec4f(0.0); var fs = 0.0; var fg = 0.0; var fa = vec3f(0.0); var mirror = false;
    if (tf < h.t) {
//#lit
      x = o + d * tf; x.z = sc.floor.y;
      // S3e: the rain, dust and snow on the studio floor: (valid, wet, dust, snow).
      var lay = vec4f(0.0); var por = 0.0;
      if (FLOORWET && sc.fx2.z > 0.0) {
        lay = floorLayers(x.x, x.y); por = surfaces[u32(sc.fx2.z) + 1u].z;
        if (!(lay.y > 0.0 || lay.z > 0.0 || lay.w > 0.0)) { lay = vec4f(0.0); }
      }
//#passes
      if ((CATCHER && sc.floor.x == 2.0) || (SPLIT && shadowMode)) {
//#end
//#plain
      if (CATCHER && sc.floor.x == 2.0) {
//#end
        // Where dust and snow cover the catcher it shows them, and its water film reflects by Fresnel; the rest is the catcher (one choice by their shares).
//#passes
        if (lay.x > 0.5 && cutouts < 64u && !(SPLIT && shadowMode)) {
//#end
//#plain
        if (lay.x > 0.5 && cutouts < 64u) {
//#end
          let sh = catcherShares(lay.yzw, d.z); let u = rnd(); cutouts++;
          if (u < sh.x) { m = catcherCover(lay.yzw, por); floorMat = true; }
          else if (u < sh.x + sh.y) { m = plainMat(vec3f(1.0), WET_COAT_ROUGHNESS, 1.0); floorMat = true; }
        }
        if (!floorMat) {
          var c = catcher(o, d, tf);
//#passes
          if (SPLIT && shadowMode) { return vec4f(0.0); }
//#end
          // Where its film wets it, the catcher darkens what is behind it as a wet porous floor darkens.
          if (lay.x > 0.5 && lay.y > 0.0) {
            let k = catcherWet(lay.yzw, por);
            if (sc.back.w == 2.0) { c.w = 1.0 - (1.0 - c.w) * k; } else { c = vec4f(c.xyz * k, c.w); }
          }
          giveBehind(through * c.xyz);
          return vec4f(sum + through * c.xyz, c.w * alphaW);
        }
      } else if (lay.x > 0.5) { m = weathered(plainMat(surfaces[0].xyz, 1.0, 0.0), lay.yzw, por); floorMat = true; }
      ng = vec3f(0.0, 0.0, select(-1.0, 1.0, d.z < 0.0)); ns = ng; from0 = x;
//#unlit
    } else {
      let t = hitTri(h, o, d); id = u32(t.p0.w);
      virt = h.tri == CAP || isParticle(h); isPart = EFFECTS && virt && h.tri != CAP;
      if (isPart) { pt = partOf(h); }
      if (isPart) {
        let sf = setFlags(id);
        if (!sharp && (sf & 8u) != 0u && exitEta2 == 0.0) {
          // S4b: a path that scattered off a rough lobe crosses a small clear particle (a drop) straight, as a shadow ray does, so the drops make no caustics: a straight event, which keeps the density and the light selection of the last vertex.
          crossings++;
          if (crossings > 32u) { break; }
          let w0 = cross(t.p1.xyz - t.p0.xyz, t.p2.xyz - t.p0.xyz);
          var n0 = normalize(w0); if (dot(n0, d) > 0.0) { n0 = -n0; }
          through *= keepAt(id, t, vec3f(1.0, 0.0, 0.0), t.p0.xyz, w0, d, n0, pt);
          if (!(peak(through) > 0.0 && finite(through))) { break; }
          let next = crossOrigin(h, o, d, t.p0.xyz, n0, id, pt);
          offset += dot(next - o, d); o = next; continue;
        }
//#passes
        if (pdf < 0.0 && (sf & 16u) != 0u && !firstOnly) {
//#end
//#plain
        if (pdf < 0.0 && (sf & 16u) != 0u) {
//#end
          // A particle widened to the minimum size on screen: the camera ray shades it with probability q, weighted by its real share of the widened area over q, or goes on through it, weighted by the rest over 1 - q, to see what is behind.
          let cover = particleCoverage(h.tri);
          if (cover < 1.0) {
            let q = max(cover, 0.5);
            var weight = cover;
            if (cutouts < 64u) {
              let u = rnd(); cutouts++;
              if (u < q) { weight = cover / q; }
              else {
                let keepOn = (1.0 - cover) / (1.0 - q);
                through *= keepOn; alphaW *= keepOn;
                let step = particleExit(h.tri, o, d, h.t, true) * (1.0 + 1.0e-6) + EPS;
                o = o + d * step; offset += step; continue;
              }
            }
            through *= weight; alphaW *= weight;
          }
        }
      }
      let b = vec3f(1.0 - h.b.x - h.b.y, h.b);
      let hit = t.p0.xyz * b.x + t.p1.xyz * b.y + t.p2.xyz * b.z;
      let wound = cross(t.p1.xyz - t.p0.xyz, t.p2.xyz - t.p0.xyz);
      ng = normalize(wound);
      if (dot(ng, d) > 0.0) { ng = -ng; }
      let facing = ng;
      ns = ng; x = hit; from0 = hit;
//#passes
      // G20 (geometry/mod.rs hit_details): the blend of the vertex normals turned to the ray, whatever side the triangle is on: the passes' and the guides' normal where no bevel rounds the part.
      var faced = ng;
//#end
      if (GLASS || PROGRAMS) { outside = dot(wound, d) * surfaces[id * ${SURFACE_VEC4}u + 20u].y < 0.0; }
      if (t.n0.w > 0.5) {
        let n = t.n0.xyz * b.x + t.n1.xyz * b.y + t.n2.xyz * b.z;
        if (dot(n, n) > 1e-12) {
          ns = normalize(n);
//#passes
          faced = select(ns, -ns, dot(ns, d) > 0.0);
//#end
          if (dot(ns, ng) < 0.0) { ns = -ns; } if (dot(ns, d) >= -1e-4) { ns = ng; }
          // Geometry::terminator_point: the hit lifted onto the smooth surface.
          let side = select(1.0, -1.0, dot(n, ng) < 0.0);
          let n0 = normalize(t.n0.xyz) * side; let n1 = normalize(t.n1.xyz) * side; let n2 = normalize(t.n2.xyz) * side;
          x -= n0 * (min(0.0, dot(hit - t.p0.xyz, n0)) * b.x) + n1 * (min(0.0, dot(hit - t.p1.xyz, n1)) * b.y) + n2 * (min(0.0, dot(hit - t.p2.xyz, n2)) * b.z);
        }
      }
//#guides
      // G20: what the chain through glass turns at: the point, the surface's own normals (without the bevel), the side.
      fhHit = hit; fhNs = faced; fhNg = ng; fhOut = outside;
//#end
      if (TEXTURES || PASSABLE || GLASS || PROGRAMS || PATTERNS || WEATHER || EFFECTS) {
        // G5: the material here.
        block = u32(surfaces[id * ${SURFACE_VEC4}u + 11u].w);
//#passes
        if (block > 0u) { m = matAt(block); albedoRaw = m.base; }
//#end
//#plain
        if (block > 0u) { m = matAt(block); }
//#end
      }
      // G12: a cap of the section and a particle have no texture, pattern, program or bevel; a particle's tint, a disc a thin wall.
      if (virt && block > 0u) { m.images = 0.0; }
      if (isPart && block > 0u) {
        let sm = particleMat(id, m, pt);
        tinted = sm.thin != m.thin || any(sm.base != m.base);
        m = sm;
      }
      if ((MEDIA || NESTED) && block > 0u) { rec = u32(m.medium); solidIor = max(m.ior, 1.0); }
      if (PROGRAMS && !virt) { prog = u32(surfaces[id * ${SURFACE_VEC4}u + 20u].z); }
      // G8: the material's own pattern: where its numbers are (0: none), and its kind.
      var own = vec2f(0.0);
      if (PATTERNS && !virt) { own = surfaces[id * ${SURFACE_VEC4}u + 22u].yz; }
      var foot = Footprint(vec3f(0.0), vec3f(0.0));
      if (block > 0u && (prog > 0u || (TEXTURES && m.images > 0.5))) { let far = offset + h.t; foot = footprintOf(d, far, facing, select(cone + sc.cone.y * far, -1.0, pdf < 0.0)); }
      // G7 (ProgramSetup::apply): a material's program gives the material here, bends the normal and weighs the bevel: with a
      // weight that is not a constant it runs at the plain shading point for the weight, then at the point bevelled by it.
      var bent = Bent(x, ns, ng);
      var scale = 1.0; var side = 1.0;
      let varies = PROGRAMS && prog > 0u && (u32(surfaces[prog].w) & 2u) != 0u;
      if (varies) { scale = 0.0; }
      var local: Local;
      if ((PROGRAMS && prog > 0u) || (PATTERNS && own.x > 0.0)) { local = localOf(id, t, b, hit, wound); hostAt(id, t, b, hit, wound, d, &local); hostFootprint(foot, &local); }
      for (var turn = 0u; turn < 2u; turn++) {
        bent = Bent(x, ns, ng);
        if (scale > 0.0 && !virt) { bent = bend(id, t, hit, wound, d, bent, scale); }
        if (!PROGRAMS || prog == 0u) { break; }
        side = shadingPoint(&local, bent.normal, -d);
        runProgram(prog);
        if (!varies || turn == 1u) { break; }
        scale = ranged(programOutput(14u).x, 1.0, 0.0, 1.0);
        if (!(scale > 0.0)) { break; }
      }
      x = bent.point; ns = bent.normal; ng = bent.geometric;
//#passes
      let passNormal = select(faced, ns, surfaces[id * ${SURFACE_VEC4}u + 12u].x > 0.0);
//#end
//#plain
//#end
      if (PATTERNS && own.x > 0.0 && block > 0u) {
        // G8 (PatternSetup::apply): the material's wood or cloth colours it here, stretches its highlight along the grain
        // and tilts the normal by its relief.
        let kind = u32(own.y);
        let placed = placementOf(-1.0, kind);
        if (placed > 0u) {
          let at = placeOf(id);
          var even = safeUnit(intoMesh(at, host.normal));
          if (!(dot(even, even) > 0.0)) { even = safeUnit(intoMesh(at, host.wound)) * (surfaces[id * ${SURFACE_VEC4}u + 12u].w * host.sgn); }
          var nm = safeUnit(intoMesh(at, ns));
          if (!(dot(nm, nm) > 0.0)) { nm = even; }
          let tint = patterned(kind, u32(own.x), 0u, placed, host.p, nm, even);
          m.base = tint.color;
          m.roughness = clamp(m.roughness * tint.rough + tint.roughAdd, 0.0, 1.0);
          if (WOVEN) { m.sheen = tint.sheen; }
          if (tint.anisotropy > 0.0) {
            m.anisotropy = tint.anisotropy;
            if (tint.grained) { grain = safeUnit(carried(at, tint.grain)); }
          }
          if (tint.sloped) {
            let n = facingViewer(safeUnit(outOfMesh(at, bumped(nm, tint.slope))), d);
            if (finite(n) && dot(n, n) > 0.0) { ns = n; }
          }
          tinted = true;
        }
      }
      if (PROGRAMS && prog > 0u) {
        if ((u32(surfaces[prog].w) & 1u) != 0u) {
          // The program's normal, back to the world and to the side the ray came from.
          let n = facingViewer(safeUnit(outOfMesh(placeOf(id), programOutput(12u) * side)), d);
          if (finite(n) && dot(n, n) > 0.0) { ns = n; }
        }
        m = resolved(m);
        // G8: a pattern's grain, where the program's anisotropy is above 0.
        if (PATTERNS && host.grained && m.anisotropy > 0.0) {
          grain = safeUnit(carried(placeOf(id), host.grain));
        }
      }
      if (TEXTURES && block > 0u && m.images > 0.5) {
        let look = textured(id, block, m, t, b, hit, wound, ns, d, foot);
        m = look.m; ns = look.normal;
      }
      if (WEATHER && !virt && block > 0u && m.emitter < 0.5) {
        // S3c: the rain, dust and snow over all of it.
        let wat = u32(surfaces[id * ${SURFACE_VEC4}u + 23u].z);
        if (wat != 0u) {
          let lay = partLayers(wat, u32(t.p1.w), b);
          if (lay.x > 0.0 || lay.y > 0.0 || lay.z > 0.0) { m = weathered(m, lay, surfaces[id * ${SURFACE_VEC4}u + 24u].z); tinted = true; }
        }
      }
//#guides
      fhBlock = block; fhCode = select(u32(surfaces[id * ${SURFACE_VEC4}u + 25u].z), 0u, isPart);
//#end
//#passes
      if (PASSES && firstOnly) {
        // G14: a surface: where, the shading normal of the bevel (not the program's or the image's), the part and its triangle, and the base colour there (a particle's before its tint).
        fhKind = 2u; fhT = h.t; fhNormal = passNormal; fhId = id; fhTri = u32(t.p1.w);
        fhAlbedo = select(load(id).f0m, select(m.base, albedoRaw, isPart), block > 0u);
        return vec4f(0.0);
      }
//#end
      if (isPart && block > 0u) {
        // S4b: the forward lobe of a particle that has one (dust, pollen, a dust cloud); a smooth clear one only reflects and refracts like a mirror.
        let sf = setFlags(id);
        if ((sf & 64u) != 0u) { fs = surfaces[id * ${SURFACE_VEC4}u + 24u].x; fg = surfaces[id * ${SURFACE_VEC4}u + 24u].y; fa = clamp(m.base, vec3f(0.0), vec3f(1.0)); }
        mirror = (sf & 8u) != 0u && m.emitter < 0.5 && select(m.metallic, 0.0, m.glass > 0.5) <= 0.0 && m.transmission >= 1.0 && m.roughness * m.roughness <= MIN_ALPHA && (m.coat <= 0.0 || m.coatRoughness * m.coatRoughness <= MIN_ALPHA);
      }
      if (NESTED && rec > 0u) {
        // S7: a surface of a clear solid: a false hit is crossed straight (the list notes the solid or forgets it), a true one refracts against the medium beyond it. An exit vertex of a walk is always a way out.
        solid = true;
        if (exitEta2 == 0.0) {
          let priority = recCode(rec) >> 2u;
          let across = crossing(id, priority, outside);
          var matched = across < 0.0;
          if (!matched) { nestedOther = across; matched = abs(select(across / solidIor, solidIor / across, outside) - 1.0) < 1e-4; }
          if (matched && falseHits < MAX_FALSE_HITS) {
            falseHits++;
            listPass(id, priority, solidIor, block, outside);
            // An index-matched interface: the medium beyond is the list's top now.
            if (across >= 0.0) { inside = topMedium(); }
            let next = lift(hit, -ng); offset += dot(next - o, d); o = next; continue;
          }
        }
      }
      if (EMIT) {
        // G4: an emitter reflects nothing: its light, against the choice of it as a light, and the path ends.
        let e = surfaces[id * ${SURFACE_VEC4}u + 19u];
        if (e.w > -1.5) {
          var w = 1.0;
          if (pdf >= 0.0 && e.w >= 0.0) { let l = u32(e.w); let far = offset + h.t; w = heuristic(pdf, chance(l, prior) * far * far / (L(l, 3u).w * max(abs(dot(facing, d)), 1e-7))); }
          var light = e.xyz; if ((TEXTURES || PROGRAMS) && block > 0u) { light = m.emission; }
          if (!(dropped && e.w >= 0.0)) { let added = capped(through * light * w, clampN >= 2u); sum += added; giveOne(added, reflShare, u32(surfaces[id * ${SURFACE_VEC4}u + 25u].x)); }
          break;
        }
      }
      if (PASSABLE && block > 0u && m.opacity < 1.0 && cutouts < 64u && exitEta2 == 0.0) {
        // A cut-out lets the ray through with probability 1 - opacity (out of a scattering solid through one: out of its medium).
        cutouts++;
        if (rnd() >= max(m.opacity, 0.0)) { let next = lift(hit, -ng); offset += dot(next - o, d); o = next; if (MEDIA && !outside) { scat = false; } continue; }
      }
      if ((TEXTURES || PROGRAMS) && block > 0u && peak(m.emission) > 0.0) { let added = capped(through * m.emission, clampN >= 2u); sum += added; giveOne(added, reflShare, u32(surfaces[id * ${SURFACE_VEC4}u + 25u].x)); }
    }
//#guides
    // G20: the guides end at the first hit: what follows is not in their shader (specialise.ts leaves out what comes after a block that always leaves).
    if (PASSES) { return vec4f(0.0); }
//#end
    if (spent(diff, spec)) { break; }
    let onFirst = pdf < 0.0;
    var s = load(id);
    if (floorMat) { s = principled(m, s, true); }
    if ((TEXTURES || GLASS || PROGRAMS || PATTERNS || WEATHER || EFFECTS) && block > 0u) {
      let solid = GLASS && m.transmission > 0.0 && m.thin < 0.5 && m.ior >= 1.0001 && (m.glass > 0.5 || m.metallic < 1.0);
      if (GLASS && m.abbe > 0.0 && solid) {
        // The first dispersive glass chooses the path's channel and its wavelength (dispersion.rs).
        if (lambda0 == 0.0) {
          let v = min(rnd() * 3.0, 2.9999998); let c = u32(v);
          let band = select(select(vec2f(400.0, 490.0), vec2f(490.0, 580.0), c == 1u), vec2f(580.0, 700.0), c == 0u);
          lambda0 = mix(band.x, band.y, v - f32(c)); through *= 3.0 * axisOf(c);
        }
        let b = (m.ior - 1.0) / (m.abbe * (1.0 / (486.1 * 486.1) - 1.0 / (656.3 * 656.3)));
        m.ior = max(1.0, m.ior - b / (587.6 * 587.6) + b / (lambda0 * lambda0));
      }
      if ((TEXTURES && m.images > 0.5) || (GLASS && m.transmission > 0.0) || (PROGRAMS && prog > 0u) || tinted) { s = principled(m, s, outside); }
      // S7 (Bsdf::surface_nested): at a true interface the clear part refracts at the ratio of the solid's index to the one beyond it.
      // O7 (the same): a thin film coats an air-glass surface; between two glasses (a cemented doublet) the interface is plain.
      if (NESTED && nestedOther > 0.0 && abs(nestedOther - 1.0) > 1e-4) { s.film = vec4f(0.0); }
      if (NESTED && nestedOther > 0.0 && s.thin < 0.5) { s.eta = select(nestedOther / max(m.ior, 1.0), max(m.ior, 1.0) / nestedOther, outside); }
    }
    var f = basis(ns);
    // G8 (Tint::frame): a pattern that stretches the roughness along its grain gives the frame its tangent.
    var along = vec3f(0.0);
    if (PATTERNS) { along = grain - ns * dot(ns, grain); }
    if (PATTERNS && dot(along, along) > 1e-12 && m.anisotropy > 0.0) { let g = normalize(along); f = mat3x3f(g, cross(ns, g), ns); }
    else if (s.tangent > 0.5) {
      var g = cross(s.axis, x - s.centre); g -= ns * dot(ns, g);
      if (dot(g, g) <= 1e-12) { g = s.xAxis - ns * dot(ns, s.xAxis); }
      if (dot(g, g) > 1e-12) { g = normalize(g); f = mat3x3f(g, cross(ns, g), ns); }
    }
    let wo = -d * f; // the transpose: into the frame
    if (wo.z <= 0.0) { break; }
    // G9 (Bsdf::medium_exit): where a walk leaves, a Lambertian lobe that transmits to the outside, of the albedo exitEta2 and nothing else.
    let ex = MEDIA && exitEta2 > 0.0;
    // G13: every surface that does not focus light gathers the photons (the first one's light is direct, a later one's indirect); the state after this vertex, unless its event turns out straight, says whether the light of the photon lights is the map's.
    var nextState = cstate;
    if (CAUSTICS) {
      let caster = surfaces[id * ${SURFACE_VEC4}u + 24u].w > 0.5;
      if (!caster) {
        // A medium's exit vertex gathers the photons on the outside of its surface, where its lobe looks.
        let budget = select(0u, depth - diff - 1u, depth > diff + 1u);
        tell = SPLIT;
        let bright = through * gatherPhotons(from0, select(ng, -ng, ex), budget, false, s, wo, f, select(0.0, exitEta2, ex));
        tell = false;
        let added = capped(bright, cstate != 0u);
        sum += added;
        giveParts(through, bright, added);
      }
      nextState = select(1u, select(0u, 2u, cstate != 0u), caster);
    }
    let dropNee = CAUSTICS && nextState == 2u;
    let w = chances(s, wo);
    let start = lift(x, ng);
    let here = choose(x);
    let vd = vertexDim(vtx);
    let us = sob(vd); let ls = lightSample(here, us, sob2(vd + 1u));
    if (ls.pdf > 0.0 && ls.pdf < FAR && lum(ls.radiance) > 0.0 && (ls.delta || !mirror) && !(dropNee && ls.photon) && !(LINKS && ls.link != 0u && !linkLights(ls.link, select(id - ${FIRST_RECORD}u, 0xffffffffu, onFloor)))) {
      let wi = ls.wi * f;
      var e: Eval;
      if (ex) { e = Eval(vec3f(select(0.0, exitEta2 / PI, wi.z < 0.0)), max(-wi.z, 0.0) / PI); } else { e = respondF(s, wo, wi, w, !ls.glossy, fs, fg, fa); }
      // L8: the light's weights for the diffuse lobe and for every other (what is not diffuse is specular, transmission included).
      let fAll = e.f; var kw = vec2f(1.0);
      if (LINKS && ls.link != 0u) {
        kw = surfaces[ls.link - 1u].xy;
        if (kw.x != 1.0 || kw.y != 1.0) {
          if (ex || !ls.glossy) { e.f *= kw.x; }
          else { let fd = diffuseLobe(s, wo, wi, fs, fg, fa); e.f = fd * kw.x + max(e.f - fd, vec3f(0.0)) * kw.y; }
        }
      }
      if (peak(e.f) > 0.0) {
        var kept = vec3f(1.0);
        var leaves = start; var reach = ls.distance;
        if (ls.shadow) {
          // Light behind a refracting surface: from its other side.
          if (wi.z < 0.0) {
            if (EFFECTS && fs > 0.0) {
              // From beyond a particle that its forward lobe lights through, that much nearer the light.
              leaves = beyondOf(h, x, ls.wi, pdf < 0.0); reach = ls.distance - max(dot(leaves - x, ls.wi), 0.0);
            } else if (GLASS) { leaves = lift(from0, -ng); }
          }
          if (ex) { let a = exitArrives(leaves, ls.wi, reach); kept = select(vec3f(0.0), a.keep, a.ok && !(CAUSTICS && a.walls && ls.photon)); } else { kept = arrives(leaves, ls.wi, reach, select(0u, ls.link, LINKS)); }
        }
        // S5: what the air in between lets through (ratio tracking), outside the solids.
        if (VOLUMES && peak(kept) > 0.0 && !(GLASS && peak(inside) > 0.0)) { kept *= volThrough(leaves, ls.wi, reach); }
        if (peak(kept) > 0.0) {
          var k = 1.0;
          if (!ls.delta && ls.glossy) { k = heuristic(ls.pdf, e.pdf); }
          let added = capped(through * e.f * kept * ls.radiance * (abs(wi.z) * k / ls.pdf), clampN >= 1u);
          sum += added;
          // At the first surface, the share of this light its specular lobes reflect (none of a light that only lights the diffuse lobe).
//#passes
          if (SPLIT) {
            var sp = select(vec3f(0.0), specularShare(fAll, diffuseLobe(s, wo, wi, fs, fg, fa), wi.z), ls.glossy);
            if (LINKS && (kw.x != 1.0 || kw.y != 1.0)) { sp = (kw.y * sp) / max(kw.x * (vec3f(1.0) - sp) + kw.y * sp, vec3f(1e-30)); }
            giveOne(added, select(reflShare, sp, onFirst), ls.group);
          }
//#end
        }
      }
    }
    var l: vec3f;
    lobeNarrow = false;
    if (ex) { let c = cosine(sob2(vd + 3u)); l = vec3f(c.x, c.y, -c.z); }
    else if (EFFECTS && fs > 0.0) {
      // The lobe is chosen with probability its share, and inside it the direction; the surface keeps the rest.
      let u = sob2(vd + 3u);
      if (u.x < fs) { l = forwardSample(fg, wo, vec2f(clamp(u.x / fs, 0.0, 0.99999994), u.y)).xyz; }
      else { l = scatter(s, wo, w, vec2f(clamp((u.x - fs) / (1.0 - fs), 0.0, 0.99999994), u.y)); }
    } else { l = scatter(s, wo, w, sob2(vd + 3u)); }
    if (select(l.z <= 0.0, l.z == 0.0, GLASS || (EFFECTS && fs > 0.0))) { break; }
    // Straight through a thin wall: not scattering, the path keeps the density and the distance of its last vertex.
    let passes0 = GLASS && l.z < 0.0 && s.thin > 0.5 && !ex;
    var wi = d; var density = 0.0;
    if (passes0) { m.film = s.film; through *= straight(m, wo.z) / (w.w * (1.0 - reflectChance(s, wo, 1.0))); if (dot(wi, ng) >= 0.0) { break; } }
    else {
      var e: Eval;
      if (ex) { e = Eval(vec3f(exitEta2 / PI), -l.z / PI); } else { e = respondF(s, wo, l, w, false, fs, fg, fa); }
      density = e.pdf;
      if (!(e.pdf > 0.0 && e.pdf < FAR)) { break; }
      // L8: what this vertex was, for the lights the ray finds (an exit vertex scatters as diffuse).
      if (LINKS) { linkKnown = true; linkPart = select(id - ${FIRST_RECORD}u, 0xffffffffu, onFloor); linkShare = select(lobeShare(e.f, diffuseLobe(s, wo, l, fs, fg, fa)), vec3f(0.0), ex); }
//#passes
      if (SPLIT) { if (onFirst) { reflShare = specularShare(e.f, diffuseLobe(s, wo, l, fs, fg, fa), l.z); } }
//#end
      wi = normalize(f * l);
      if (dot(wi, ng) * l.z <= 0.0) { break; }
      through *= e.f * (abs(l.z) / e.pdf);
    }
    // E14: a straight event or a sample of a narrow lobe spends the specular budget; the roulette waits for a vertex that is not one.
    let delta = GLASS_LOBE && sc.vol.z > 0.0 && (passes0 || lobeNarrow);
    if (diff >= 2u && !delta) { let q = clamp(peak(through), 0.05, 1.0); if (sob(vd + 5u) >= q) { break; } through /= q; }
    if (!(peak(through) > 0.0 && finite(through))) { break; }
    vtx++;
    if (delta) { spec++; if (!GLASS_CLAMP || clampN > 0u) { clampN++; } } else { diff++; clampN++; }
    if (passes0) { let next = lift(from0, -ng); offset += dot(next - o, d); o = next; continue; }
    let travelled = offset + h.t;
    cone += sc.cone.y * (offset + near); offset = 0.0;
    pdf = select(density, 1.0e30, mirror); prior = here; cstate = nextState;
    sharp = sharp && density >= 100.0; crossings = 0u;
    if (MEDIA) {
      // E9b: a BSDF sample of an exit vertex that crosses a thin wall in and out is, for multiple importance sampling, one straight event of that vertex, as its shadow rays cross the wall.
      var nextPdf = -1.0; var nextPrior = prior; var nextWall = NONE;
      if (ex) { nextPdf = density; nextPrior = here; }
      else if (exitPdf >= 0.0 && l.z < 0.0 && !onFloor) {
        if (wallId == NONE && outside) {
          if (farFace(id, from0, ng, d).ok) { nextPdf = exitPdf; nextPrior = exitPrior; nextWall = id; wallBefore = travelled; }
        } else if (wallId == id && !outside) {
          pdf = exitPdf; prior = exitPrior; offset = wallBefore + travelled; nextPdf = exitPdf; nextPrior = exitPrior;
        }
      }
      exitPdf = nextPdf; exitPrior = nextPrior; wallId = nextWall;
    }
    o = start; d = wi;
    if (EFFECTS && fs > 0.0 && l.z < 0.0) {
      // Through the particle by its forward lobe: from its far side, and never into it.
      o = beyondOf(h, x, wi, onFirst); offset = max(dot(o - x, wi), 0.0);
    } else if (GLASS && l.z < 0.0) {
      o = lift(from0, -ng);
      if (NESTED && solid) {
        // S7: into the solid or out of it by the list (an exit vertex leaves the walk's medium into what is beyond its surface); the inside is the list's top.
        listPass(id, recCode(rec) >> 2u, solidIor, block, outside);
        inside = topMedium();
      } else {
        inside = select(vec3f(0.0), m.sigma, outside);
        if (MEDIA) { scat = false; if (outside && rec > 0u && (recCode(rec) & 1u) != 0u) { scat = true; loadMedium(rec, solidIor); } }
      }
    }
  }
  return vec4f(sum, alpha * alphaW);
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

/// For the checks (tests/browser/gpu-cross.ts): the programs and the patterns at given points, away from any picture, to be
/// compared number by number with the reference interpreter. Sixteen vec4 an item of the sums' buffer, read and then written:
///   a program  (1, where it is, the record of the part whose placements its patterns take, 0), then the nine registers of
///              the shading point; out: its fifteen outputs, then the grain a pattern told (w: 1 with one)
///   a pattern  (2, the vec4 its numbers are in, the number they start at, its placement), (the point, its kind), the shading
///              normal, the normal its projections go by; out: (colour, roughness), (what is added to it, anisotropy,
///              height, 1 with a grain + 2 with a slope), the grain, the slope
@compute @workgroup_size(64)
fn probe(@builtin(global_invocation_id) g: vec3u) {
  let at = g.x * 16u;
  if (at + 16u > arrayLength(&sums)) { return; }
  let head = sums[at];
  hostless = true; host.foot = false; host.grained = false;
  if (head.x == 1.0) {
    host.id = u32(head.z);
    for (var k = 0u; k < 9u; k++) { rv[k] = sums[at + 1u + k].xyz; }
    runProgram(u32(head.y));
    for (var o = 0u; o < 15u; o++) { sums[at + o] = vec4f(programOutput(o), 0.0); }
    sums[at + 15u] = vec4f(host.grain, select(0.0, 1.0, host.grained));
  } else if (head.x == 2.0) {
    let p = sums[at + 1u];
    let q = patterned(u32(p.w), u32(head.y), u32(head.z), u32(head.w), p.xyz, sums[at + 2u].xyz, sums[at + 3u].xyz);
    sums[at] = vec4f(q.color, q.rough);
    sums[at + 1u] = vec4f(q.roughAdd, q.anisotropy, q.height, select(0.0, 1.0, q.grained) + select(0.0, 2.0, q.sloped));
    sums[at + 2u] = vec4f(q.grain, 0.0);
    sums[at + 3u] = vec4f(q.slope, 0.0);
  }
}

//#passes
/// G14 (render.rs centre_ray): the ray through the centre of the pixel, without jitter and through the centre of the lens (w: 0 where a fisheye sees nothing).
struct Centre { o: vec3f, d: vec3f, ok: bool }
fn centreRay(at: vec2u) -> Centre {
  let uv = (vec2f(at) + 0.5) / sc.size.zw;
  let q = vec2f(uv.x - 0.5, 0.5 - uv.y) * vec2f(sc.right.w, sc.up.w);
  var c = Centre(sc.eye.xyz, sc.forward.xyz, true);
  if (PANORAMA && sc.view.x > 0.5) { let p = panorama(uv); c.d = p.xyz; c.ok = p.w > 0.5; }
  else if (sc.forward.w > 0.5) { c.o += sc.right.xyz * q.x + sc.up.xyz * q.y; }
  else if (LENS && sc.view.w > 0.5 && (blku(1u) & 1u) != 0u) {
    // Lens::thin_ray through the centre of the pupil: the sensor's shift and the lens's tilt are in the exact passes, and a traced lens's chief ray (through the centre of its stop) where it has one.
    let th = blku(2u);
    let xy = vec2f(q.x + blk(th), q.y + blk(th + 1u));
    var r = thinRay(th, xy.x, xy.y, vec2f(0.0));
    if ((blku(1u) & 2u) != 0u) {
      let tr = blku(3u); let sq = blk(tr + 19u);
      let h = lensChief(tr, xy.x / select(1.0, sq, sq > 0.0), xy.y);
      if (h.ok) { r = lensWorld(tr, h.p, h.d); }
    }
    c.o = r.o; c.d = r.d;
  }
  else { c.d = normalize(sc.forward.xyz * sc.optics.x + sc.right.xyz * q.x + sc.up.xyz * q.y); }
  return c;
}

/// G14 (passes.rs Exact::of): what the centre ray met: the normal and the depth (along the view axis from the camera's plane; a panorama has none: the distance), the part and its triangle; the page makes the ids and the circle of confusion of them.
fn writeExact(o: vec3f, d: vec3f, i: u32, size: vec2u) {
  let pano = PANORAMA && sc.view.x > 0.5;
  let depth = select(fhT * dot(d, sc.forward.xyz) + dot(o - sc.eye.xyz, sc.forward.xyz), fhT * length(d), pano);
  let base = job.planes + job.exactAt * size.x * size.y + i;
  // A background pixel has no normal and a depth of -1 (the page makes it infinite); the part: 0 nothing, -1 the floor, else the instance + 1.
  sums[base] = select(vec4f(0.0, 0.0, 0.0, -1.0), vec4f(fhNormal, depth), fhKind != 0u);
  sums[base + size.x * size.y] = vec4f(select(select(-1.0, f32(fhId) + 1.0, fhKind == 2u), 0.0, fhKind == 0u), f32(fhTri), 0.0, 0.0);
}
//#end

`;

/** The source with the lines of `parts` (between //#name and //#end), without the others', and with the light of the paths (//#lit to //#unlit) unless it is the guides'. */
function variant(source: string, parts: readonly string[]): string {
  return source
    .replace(/\/\/#lit\n([\s\S]*?)\/\/#unlit\n/g, parts.includes('guides') ? '' : '$1')
    .replace(/\/\/#(passes|plain|guides)\n([\s\S]*?)\/\/#end\n/g, (_, name: string, lines: string) => (parts.includes(name) ? lines : ''));
}

/**
 * G14: the passes' code is in the shader only when a render asks for them. An \`override\` that is false does not take its code out of a shader
 * on every backend (the software adapter and the compilers still read it: the plain shader took 2.5 times as long to compile), so the lines
 * between //#passes and //#end are the full shader's (\`WGSL\`) and those between //#plain and //#end the plain one's (\`WGSL_PLAIN\`).
 */
const made = (passes: boolean): string => {
  const src = variant(SOURCE + entry('main', false) + entry('blocks', true), passes ? ['passes'] : ['plain']);
  // The plain shader is the one before the passes, line by line: the calls that tell the passes where light came from are not in it (their functions there do nothing).
  return passes ? src : src.replace(/^[ \t]*(?:tell = (?:SPLIT|false);|photonLight = li;|photonGroup = u32\(L\(photonLight, 8u\)\.z\);|tellPart\([^\n]*\);|giveParts\([^\n]*\);|giveBehind\([^\n]*\);)[ \t]*\n/gm, '').replace(/ ?(?:tellPart|giveOne)\([^\n;]*(?:\([^\n;]*\))*[^\n;]*\);/g, '').replace(/ tell = (?:SPLIT|false);/g, '').replace('vec4f(power, f32(photonGroup))', 'vec4f(power, 0.0)');
};
export const WGSL = made(true);
export const WGSL_PLAIN = made(false);

/**
 * G20: the shader of the denoiser's guides: the camera rays of the image and what they meet first (or through glass), without its light. The
 * lines between //#lit and //#unlit (the light of a path) are not in it, and every first hit ends the ray, so what follows is not compiled.
 */
export const WGSL_GUIDES = variant(SOURCE + GUIDE_ENTRY, ['passes', 'guides']).replaceAll('PASSES && firstOnly', 'PASSES');
