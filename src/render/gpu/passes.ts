// G14: the passes of an image on the graphics card (SPEC, AI-POST.md §7.4, K8): which planes the card keeps beside the sums of the image, where,
// and how they become the engine's `RenderPasses` (core/passes.ts) when the render is over. What the shader writes (wgsl.ts):
//
//   albedo slot    the sum over the samples of the camera ray's base colour (rgb) and coverage (w): `render_tile_albedo`, one ray for both,
//                  a second look at the ray of each sample of the image
//   exact slots    normal and depth (a background pixel's depth is -1), then the part (0 nothing, -1 the floor, else the instance + 1) and
//                  its triangle: the ray through the centre of the pixel, once (`render_tile_exact`); the page makes the ids and the
//                  circle of confusion of them
//   path slots     the sum of the reflection (rgb) and the shadow, and the samples off the objects the shadow is the mean of
//   light slots    the sum of the light of each light group asked for
//
// The planes follow the sums of the image (and the photons') in the same buffer, a slot after another, `pixels` vec4 each.

import { FLOOR_ID, PASS_KEYS, passMask, type PassKey, type RenderPasses } from '../../core/passes';
import { cocDiameter } from '../../core/lens-coc';
import { passInstance } from './effects';
import { EXACT_BITS, LIGHTS_BITS, LIGHT_BIT, PATH_BITS, SAMPLED_BITS, SHADOW_BIT } from './pass-bits';
import { FIRST_RECORD, instancesOf, type GpuScene } from './scene';

/** Where each plane is: slots (vec4 per pixel) from the first plane. */
export interface PassPlan {
  /** The passes asked for (the known bits). */
  mask: number;
  albedoAt: number;
  exactAt: number;
  pathAt: number;
  lightsAt: number;
  /** Slots in all. */
  slots: number;
  /** The light groups asked for, in order of their slots. */
  groups: number[];
}

/** The planes of the passes in `mask`; none (0 slots) without any of the shader's. */
export function planPasses(mask: number): PassPlan {
  const known = mask & ((1 << PASS_KEYS.length) - 1);
  let slots = 0;
  const take = (n: number): number => {
    const at = slots;
    slots += n;
    return at;
  };
  const albedoAt = known & SAMPLED_BITS ? take(1) : 0;
  const exactAt = known & EXACT_BITS ? take(2) : 0;
  const pathAt = known & PATH_BITS ? take(known & SHADOW_BIT ? 2 : 1) : 0;
  const lightsAt = slots;
  const groups: number[] = [];
  for (let g = 0; g < 8; g++) if (known & (LIGHT_BIT << g)) groups.push(g);
  slots += groups.length;
  return { mask: known, albedoAt, exactAt, pathAt, lightsAt, slots, groups };
}

/** What the shader is compiled with for these passes (render/gpu/tracer.ts `FEATURES`). */
export function passFeatures(mask: number): { PASSES: boolean; SPLIT: boolean } {
  return { PASSES: (mask & (SAMPLED_BITS | EXACT_BITS)) !== 0, SPLIT: (mask & PATH_BITS) !== 0 };
}

/** The mask of a list of pass keys. */
export const maskOf = (keys: readonly PassKey[]): number => passMask(keys);

/** What the planes are read against: the camera, the parts and what the weather's meshes stand for. */
export interface PassContext {
  width: number;
  height: number;
  camera: { focalMm: number; sensorMm: number; fstop: number; focusDist: number; ortho: boolean; projection?: number };
  /** The material of each instance of the card's list (the file's, the weather's, the particles'); the number of materials of the scene. */
  materialOf: (instance: number) => number;
  materials: number;
  /** The number the engine gives an instance of the card's list for the part pass, with its triangle (the drops count as their part): `pass_instance`. */
  partOf: (instance: number, triangle: number) => number;
}

/** The samples each plane's mean is over: the albedo and the coverage (the first round's, with adaptive sampling), the paths' (every pixel's own). */
export interface PassSamples {
  sampled: number;
  paths: number | ArrayLike<number>;
}

const f = Math.fround;

/** The passes the shader's planes make, as the engine resolves them (`PassFilm::resolve`: the sum times the f32 reciprocal of its samples). `raw`: the planes as the card holds them. */
export function resolvePasses(raw: Float32Array, plan: PassPlan, ctx: PassContext, samples: PassSamples): RenderPasses {
  const { width, height } = ctx;
  const n = width * height;
  const out: RenderPasses = { width, height };
  const slot = (s: number): Float32Array => raw.subarray(s * n * 4, (s + 1) * n * 4);
  const at = (k: number | ArrayLike<number>, p: number): number => (typeof k === 'number' ? k : k[p]);
  const keys = new Set<PassKey>(PASS_KEYS.filter((_, i) => (plan.mask >> i) & 1));
  const mean = (s: number): number => (s > 0 ? f(1 / s) : 0);
  if (plan.mask & SAMPLED_BITS) {
    const a = slot(plan.albedoAt);
    const inv = mean(samples.sampled);
    if (keys.has('albedo')) {
      const albedo = new Float32Array(n * 3);
      if (inv > 0) for (let p = 0; p < n; p++) for (let c = 0; c < 3; c++) albedo[p * 3 + c] = f(a[p * 4 + c] * inv);
      out.albedo = albedo;
    }
    if (keys.has('alpha')) {
      const alpha = new Float32Array(n);
      if (inv > 0) for (let p = 0; p < n; p++) alpha[p] = f(a[p * 4 + 3] * inv);
      out.alpha = alpha;
    }
  }
  if (plan.mask & EXACT_BITS) {
    const e = slot(plan.exactAt);
    const ids = slot(plan.exactAt + 1);
    if (keys.has('normal')) {
      const normal = new Float32Array(n * 3);
      for (let p = 0; p < n; p++) for (let c = 0; c < 3; c++) normal[p * 3 + c] = e[p * 4 + c];
      out.normal = normal;
    }
    const depth = new Float32Array(n);
    for (let p = 0; p < n; p++) depth[p] = e[p * 4 + 3] < 0 ? Infinity : e[p * 4 + 3];
    if (keys.has('depth')) out.depth = depth;
    if (keys.has('partId') || keys.has('materialId')) {
      const part = new Uint32Array(n);
      const material = new Uint32Array(n);
      for (let p = 0; p < n; p++) {
        const mark = ids[p * 4];
        if (mark === 0) continue;
        if (mark < 0) {
          part[p] = FLOOR_ID;
          material[p] = FLOOR_ID;
          continue;
        }
        const instance = ctx.partOf(mark - 1 - FIRST_RECORD, ids[p * 4 + 1]);
        part[p] = instance + 1;
        const m = ctx.materialOf(instance);
        material[p] = m >= 0 && m < ctx.materials ? m + 1 : 0;
      }
      if (keys.has('partId')) out.partId = part;
      if (keys.has('materialId')) out.materialId = material;
    }
    if (keys.has('coc')) {
      const lens = { fstop: ctx.camera.fstop, focusDist: ctx.camera.focusDist, ortho: ctx.camera.ortho || ctx.camera.projection !== undefined && ctx.camera.projection > 0, focalMm: ctx.camera.focalMm, sensorMm: ctx.camera.sensorMm };
      const long = Math.max(width, height);
      const coc = new Float32Array(n);
      for (let p = 0; p < n; p++) coc[p] = f(cocDiameter(lens, depth[p], long));
      out.coc = coc;
    }
  }
  if (plan.mask & PATH_BITS) {
    const r = slot(plan.pathAt);
    if (keys.has('reflection')) {
      const reflection = new Float32Array(n * 3);
      for (let p = 0; p < n; p++) {
        const s = at(samples.paths, p);
        if (s > 0) for (let c = 0; c < 3; c++) reflection[p * 3 + c] = f(r[p * 4 + c] * mean(s));
      }
      out.reflection = reflection;
    }
    if (keys.has('shadow')) {
      const open = slot(plan.pathAt + 1);
      const shadow = new Float32Array(n);
      for (let p = 0; p < n; p++) if (open[p * 4] > 0) shadow[p] = f(r[p * 4 + 3] * f(1 / open[p * 4]));
      out.shadow = shadow;
    }
    plan.groups.forEach((g, k) => {
      const l = slot(plan.lightsAt + k);
      const plane = new Float32Array(n * 3);
      for (let p = 0; p < n; p++) {
        const s = at(samples.paths, p);
        if (s > 0) for (let c = 0; c < 3; c++) plane[p * 3 + c] = f(l[p * 4 + c] * mean(s));
      }
      (out as unknown as Record<string, Float32Array>)[`light${g + 1}`] = plane;
    });
  }
  return out;
}

/** True for the keys of the light groups. */
export const isLightPass = (k: PassKey): boolean => (passMask([k]) & LIGHTS_BITS) !== 0;

/**
 * What the planes are read against, for the scene `page` the render was asked for and `scene` as the card has it (`expandEffects`: the weather's
 * meshes and the stand-ins of the particles among the instances). The number the engine gives a part: the file's instances, then the weather's
 * (the drops count as the part they lie on or left), then a number for each set of particles (the instances' count and the set's place) and each of strands.
 */
export function passContext(page: GpuScene, scene: GpuScene): PassContext {
  const file = instancesOf(page).length;
  const fx = scene.fx;
  const plan = scene.fxPlan;
  const instances = instancesOf(scene);
  const engineCount = file + (fx?.meshes.length ?? 0);
  const setOf = new Map<number, number>((plan?.sets ?? []).map((p) => [p.instance, fx ? fx.sets.indexOf(p.set) : 0]));
  // S8: the sets of strands come after those of particles, by their place in the file (the card has no part for one without strands).
  const strandsAt = engineCount + (fx?.sets.length ?? 0);
  const strandOf = new Map<number, number>((scene.strandPlan?.instances ?? []).map((i, k) => [i, (page.strands ?? []).indexOf(scene.strands![k]!)]));
  const c = scene.camera;
  return {
    width: scene.render.width,
    height: scene.render.height,
    camera: { focalMm: c.focalMm, sensorMm: c.sensorMm, fstop: c.fstop, focusDist: c.focusDist, ortho: c.ortho, projection: c.projection },
    materials: scene.materials.length,
    partOf: (instance, triangle) => {
      const set = setOf.get(instance);
      const strand = strandOf.get(instance);
      if (strand !== undefined) return strandsAt + strand;
      return set !== undefined ? engineCount + set : passInstance(fx?.owners ?? null, plan, instance, triangle);
    },
    materialOf: (instance) => {
      if (instance < engineCount) return instances[instance]?.materialId ?? -1;
      const set = fx?.sets[instance - engineCount];
      if (set) return set.material;
      return page.strands?.[instance - strandsAt]?.materialId ?? -1;
    },
  };
}
