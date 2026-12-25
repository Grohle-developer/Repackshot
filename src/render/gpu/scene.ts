// The engine's scene for the GPU tracer (phase G1): what `projectScene` (src/io/rsb.ts) gives, packed in the buffers
// render/gpu/wgsl.ts reads, and the list of what of it the GPU does not do yet. A scene with any of it is the CPU's: the
// GPU never renders something else in its place. The formulas are the engine's (rt-core: bsdf.rs, bsdf/energy.rs,
// light.rs), with what does not change over a material worked out here once.
//
// `render` depends on `core` only: the scene is taken by its shape (`GpuScene`), which `RsbScene` has.

import { FX_PARTICLE_WORDS, type FxMesh, type FxSet, type GpuEffects } from './effects';
import { Words, instanceBox, packFloor, packPart, packSection, sectionPlane, type SectionBox, type WetFloor, type WetPart } from './effects-pack';
import { artistToNk, conductorAverage } from '../../core/conductor';
import { filmOverDielectric, sanitizeFilm } from '../../core/thin-film';
import { iesEfficiency, iesIntensityDir, iesProfileOf, type IesProfile } from '../../core/ies';
import { extractBends, type MeshBends } from './bends';
import { buildBvh, inOrder } from './bvh';
import { MM2_TO_M2, causticBlock, causticSpheres, firstRadius, focusesLight, pixelFootprint, radiusTable, towards, type PhotonSource, type Sphere } from './caustics';
import { EDGE_VEC4, edgeRecords, extractEdges, type MeshEdges } from './edges';
import { envPlacing, hdriOf, unreadHdri, type EnvMap } from './environment';
import { deltaOf } from './guides';
import { packPins, type GpuPin, type PinPack } from './pins';
import { PORTAL_SHARE, packPortals, skyLuminance, type GpuPortal } from './portals';
import { NOISE_PERMUTATION } from '../../core/patterns';
import { sobolTable } from './sobol';
import { isPatternKind, patternNumbers, placementRecord, placePattern, type GpuPattern } from './patterns';
import { PATTERN_WOVEN } from '../../core/pattern-recipe';
import { programBlock, programsOf, unreadablePrograms, type GpuProgram } from './programs';
import { moveRecord, splitMotion, sweptBox } from './motion';
import { poseRows } from '../../core/scatter';
import { layStrands, MAX_GPU_SEGMENTS, SET_FLOATS, strandSegments } from './strands';
import { BRICK, densityOf, unpackFrame } from '../../core/smoke';
import { ALBEDO, ALBEDO_AVG, BLACKMAN_HARRIS_INV_CDF, SCHLICK, SCHLICK_AVG } from './tables';
import { changesEmission, hasAlpha, materialBlock, readsUvs, usesImages, type GpuImage } from './textures';

type Vec = readonly [number, number, number] | readonly number[];

/** A slot of a material's texture block (src/io/rsb.ts `RsbTextureSlot`). */
interface GpuSlot {
  image: number; projection: number; axis: number; uvSet: number; sizeMm: number; rotationDeg: number; offset: readonly number[]; repeat: readonly number[];
  wrap: number; channel: number; flags: number; strength: number; cutoff: number;
}
interface GpuLabel {
  image: number; origin: Vec; u: Vec; v: Vec; normal: Vec; widthMm: number; heightMm: number; depthMm: number; roughness: number; coat: number; relief: number;
}

export interface GpuScene {
  camera: { position: Vec; target: Vec; up: Vec; focalMm: number; sensorMm: number; fstop: number; focusDist: number; ortho: boolean; orthoWidth: number; lens?: unknown; projection?: number; exterior?: number; glass?: unknown;
    /** K3, a panorama's fields of view across the image's width and height, degrees (src/io/rsb.ts `fovXDeg`, `fovYDeg`; absent: 360 and 180). */
    fovXDeg?: number; fovYDeg?: number;
    /** G11: the camera prepared by the engine for the card (rt-core `optics::gpu_camera_block`, read by camera.ts): the traced lens's focusing and pupil bounds, the pupil, the filters' tables, the front glass's drops. Absent: not asked of the engine (a lens or a pane is then `LENS`); empty: the camera has none of it. */
    gpu?: Float32Array };
  materials: { kind: number; baseColor: Vec; metallic: number; roughness: number; ior: number; transmission: number; coat: number; coatRoughness: number; emission: Vec; emissionPower: number; flags: number; opacity: number; anisotropy: number; bevelMm: number; absorptionMm?: number; scatterMm?: number; scatterColor?: Vec; scatterG?: number; abbe?: number; edgeTint?: Vec; film?: readonly number[]; textures?: { slots: GpuSlot[]; emissionTint: Vec; labels: GpuLabel[] } }[];
  meshes: { positions: ArrayLike<number>; normals: ArrayLike<number>; indices: ArrayLike<number>; materialId: number; uvs?: ArrayLike<number>; uvs2?: ArrayLike<number> }[];
  instances: { mesh: number; transform: number[]; materialId: number; flags: number }[] | null;
  /**
   * S1: the scattered meshes (src/io/rsb.ts `RsbScatter`): one mesh and a compact pose for every copy, after the instances. The card keeps the
   * mesh's BVH once and a BVH over the copies, whatever the mesh has (`instancesOf` lays them among the instances, flagged).
   */
  scatter?: { mesh: number; materialId: number; flags: number; poses: { position: readonly number[]; rotation: readonly number[]; scale: readonly number[] }[] }[];
  /** S8: the strands (src/io/rsb.ts `RsbStrands`): curves the card does not trace yet (`gpuGaps` says `STRANDS`: the CPU renders them). */
  strands?: { materialId: number; fibre: { color: readonly number[]; melanin: boolean; eta: number; betaM: number; betaN: number; tiltDeg: number }; counts: Uint32Array; points: Float32Array }[];
  /** S8: the instance that stands for each set of strands (its record is the set's material), laid by `expandEffects` (never given by the page). */
  strandPlan?: { instances: number[] };
  /** G10: an IES light (kind 5) carries its profile's file, one character per byte (src/io/rsb.ts `RsbLight.ies`). */
  lights: { kind: number; position: Vec; direction: Vec; up: Vec; sizeX: number; sizeY: number; color: Vec; power: number; spreadDeg: number; angleDeg: number; flags: number; ies?: string;
    /** L8: its diffuse and specular weights and its light and shadow links (src/io/rsb.ts `RsbLightLink`). */
    link?: { diffuse: number; specular: number; lit?: { include: boolean; ids: number[] }; shadow?: { include: boolean; ids: number[] } };
    /** L11: its profile and gobo (src/io/rsb.ts `RsbLightShape`). */
    shape?: { edge: number; hot: number; barnDeg: number; barnSoft: number; gridDeg: number; gobo?: { image: number; fovDeg: number; depth: number; rotationDeg: number; blur: number } } }[];
  environment: {
    kind: number; floor: number; horizon: number; zenith: number; strength: number; rotationDeg: number; backgroundColor: Vec; backgroundMode: number;
    hdriMap: number; backplateMap: number; backplateFit: number; backplateRect: readonly number[]; skyTurbidity: number; sunAzimuthDeg: number; sunElevationDeg: number; skyModel: number;
    /** W1: the pins painted on the environment (src/io/rsb.ts `EnvPinWire`). */
    pins?: readonly GpuPin[];
  };
  /** G4: the HDRI and the background image, as the scene file carries them. */
  bitmaps?: { format: number; width: number; height: number; data: Uint8Array }[];
  floor: { mode: number; z: number; color: Vec };
  render: { width: number; height: number; seed: number; maxDepth: number; clampIndirect: number;
    /** E14: the specular budget of a path (`RNDR.glass_depth`; 0 or absent: the single counter of before). */
    glassDepth?: number; pixelFilter: number; causticPhotons: number;
    /** G13: the first radius the photons are gathered within, in pixels (0: the engine's 3). */
    causticRadius?: number };
  /** G5: the texture images. */
  images?: GpuImage[];
  /** G8: the materials' wood and cloth (src/io/rsb.ts `RsbPattern`). */
  patterns?: GpuPattern[];
  effects?: unknown[];
  /** G7: the materials' programs (src/io/rsb.ts `RsbProgram`). */
  programs?: { material: number; bytes: Uint8Array }[];
  section?: unknown;
  wetParts?: unknown[];
  wetFalling?: unknown[];
  wetFloor?: unknown;
  priorities?: number[];
  /** G12: what the engine prepared of the scene's effects (render/gpu/effects.ts): the cut's caps, the weather's meshes, the evaluated particles. Absent: not asked of the engine (a scene that needs it has the gaps `EFFECTS`, `SECTION` or `WEATHER`). */
  fx?: GpuEffects;
  /** G12: the same, laid out among the scene's instances by `expandEffects` (never given by the page). */
  fxPlan?: FxPlan;
  /** N5: what moves during the exposure (src/io/rsb.ts `RsbMotion`): the instances and the camera when the shutter closes. Absent: nothing. */
  motion?: { cameraClose?: { position: Vec; target: Vec; up: Vec }; instances: { instance: number; transform: number[] }[] };
  /** S5: the ambient volumes (src/io/rsb.ts `RsbVolume`): haze, light shafts and ground fog, in the engine's units (mm). */
  volumes?: { kind: number; min: Vec; max: Vec; sigmaT: number; albedo: Vec; g: number; baseZ: number; height: number }[];
  /** S6: the baked smoke and steam (src/io/rsb.ts `RsbSmoke`): a packed density grid each, in the engine's units (mm). */
  smoke?: { min: Vec; max: Vec; sigmaMax: number; albedo: Vec; g: number; frame: Uint8Array }[];
  /** G14, K8: the light group of every light, of every material's emission, of the environment and of the background (src/io/rsb.ts `RsbLightGroups`); absent: all in group 0. */
  lightGroups?: { environment: number; backdrop: number; lights: number[]; materials: number[] };
  /** G16 (K4): the portals of the rooms (src/io/rsb.ts `RsbPortal`): the environment's next-event samples are drawn through them. */
  portals?: GpuPortal[];
}

/** G12: where `expandEffects` put what the engine prepared, among the scene's instances. */
export interface FxPlan {
  /** The instance of the water (drops on the parts and in the air), or -1. */
  caps: number;
  /** The instance of the dust's grains, or -1. */
  motes: number;
  /** Each particle set, with the instance that stands for it (its record is the effect's material). */
  sets: { instance: number; set: FxSet }[];
}

// The codes of the scene file (src/io/rsb.ts), stable.
const MATERIAL_GLASS = 1;
const MATERIAL_EMISSIVE = 2;
const LIGHT = { RECT: 0, DISK: 1, SUN: 2, POINT: 3, SPOT: 4, IES: 5 } as const;
const FLAG_GLOSSY = 1;
const FLAG_CAMERA = 2;
const FLAG_NO_SHADOW = 4;
/** L1 (rt-core LIGHT_FLAG_CLEAR_FIELD): a rect or disk the camera sees as a soft disc; the record's camera number is 2 for it. */
const FLAG_CLEAR_FIELD = 8;
/** `INST.flags` (geometry/mod.rs): back faces are not hit; the section view does not cut it; the camera does not see it. */
const INSTANCE_ONE_SIDED = 1;
const INSTANCE_NO_SECTION = 2;
const INSTANCE_NO_CAMERA = 4;
/** G12, the card's own flags of an instance (the file has none above 4): the drops of the weather (water), and a stand-in for a set of particles. */
const INSTANCE_CAPS = 0x100;
const INSTANCE_PARTICLES = 0x200;
/** S1, the card's own flag too: the instance is one of a scattered set, of a mesh whose BVH is kept once (the top level over the instances); the page never writes it. */
const INSTANCE_INSTANCED = 0x400;
const ENV_FLAT = 1;
const ENV_SKY = 2;
const BACKGROUND_COLOR = 1;
const BACKGROUND_TRANSPARENT = 2;
const BACKGROUND_BACKPLATE = 3;
const BACKPLATE_FIT = 1;
const BACKPLATE_STRETCH = 2;
const BITMAP_RGBA8 = 1;
const MATERIAL_FLAG_LIGHT = 1;
const MATERIAL_FLAG_THIN = 2;
const DEFAULT_DEPTH = 8;

/** Why a scene is not the GPU's (yet). */
export const GPU_GAPS = ['PROGRAMS', 'EFFECTS', 'SECTION', 'WEATHER', 'CAUSTICS', 'LENS', 'ENVIRONMENT', 'BACKPLATE', 'IES', 'INSTANCE_FLAGS', 'MOTION', 'STRANDS', 'EMPTY'] as const;
export type GpuGap = (typeof GPU_GAPS)[number];

/** The widest and tallest background image every card with WebGPU takes. */
const MAX_PLATE = 8192;

/** The background image of a scene that shows one. */
function plateOf(s: GpuScene): NonNullable<GpuScene['bitmaps']>[number] | null {
  return s.environment.backgroundMode === BACKGROUND_BACKPLATE ? (s.bitmaps?.[s.environment.backplateMap] ?? null) : null;
}

const NO_IMAGES: GpuImage[] = [];
const imagesOf = (s: GpuScene): GpuImage[] => s.images ?? NO_IMAGES;

/** G8: the pattern the engine draws of a material (pattern.rs `PatternSetup::new`): its first one, on what does not emit and has no program. */
function patternOf(s: GpuScene, material: number, programs: (GpuProgram | null)[]): GpuPattern | null {
  if (programs[material] || s.materials[material]?.kind === MATERIAL_EMISSIVE) return null;
  const p = s.patterns?.find((x) => x.material === material);
  return p && isPatternKind(p.kind) && p.scaleMm > 0 && Number.isFinite(p.scaleMm) ? p : null;
}

/** G7: the program of each material that has one the engine runs. */
const programsFor = (s: GpuScene): (GpuProgram | null)[] => programsOf(s.programs, s.materials.map((m) => ({ emissive: m.kind === MATERIAL_EMISSIVE, bevelMm: m.bevelMm })));

/** An emitter sampled as a light (light.rs: not one whose images, or whose program, change what it emits). */
const isLight = (m: GpuScene['materials'][number], images: GpuImage[], program: GpuProgram | null = null): boolean =>
  m.kind === MATERIAL_EMISSIVE && (m.flags & MATERIAL_FLAG_LIGHT) !== 0 && lum(radianceOf(m)) > 0 && !changesEmission(m.textures, images) && !program?.emissionVaries;
/** G6: a material with a clear part, or with one an image may uncover. */
const isClear = (m: GpuScene['materials'][number], images: GpuImage[]): boolean => m.kind !== MATERIAL_EMISSIVE && m.transmission > 0 && (m.kind === MATERIAL_GLASS || m.metallic < 1 || usesImages(m.textures, images));
const isThin = (m: GpuScene['materials'][number]): boolean => (m.flags & MATERIAL_FLAG_THIN) !== 0;
/** Whether the scene has a clear material (G7: or one a program may make clear somewhere): its shader reads `glassTables`. */
export const hasGlass = (s: GpuScene): boolean => {
  const programs = programsFor(s);
  return instancesOf(s).some((i) => isClear(s.materials[i.materialId], imagesOf(s)) || !!programs[i.materialId]?.transmits);
};

/** G9, medium.rs `is_clear_solid`: a clear solid has an inside (not a thin wall, not a metal, not an emitter, not index-matched to the air). */
export const isSolid = (m: GpuScene['materials'][number]): boolean =>
  m.kind !== MATERIAL_EMISSIVE && m.transmission > 0 && !(m.kind !== MATERIAL_GLASS && m.metallic >= 1) && !isThin(m) && m.ior >= 1.0001;

/** The most `|g|` of the phase function (medium.rs `MAX_G`). */
const MAX_G = 0.9;

/** G9: the medium inside a solid, per millimetre and per channel (medium.rs `ScatterMedium`; the index is the material's). */
export interface GpuMedium {
  sigmaS: V3;
  sigmaA: V3;
  sigmaT: V3;
  g: number;
}

/** G9, medium.rs `of`: the scattering medium inside the solids of a material, if it has one. */
export function mediumOf(m: GpuScene['materials'][number]): GpuMedium | null {
  const mfp = m.scatterMm ?? 0;
  if (!(mfp > 0 && Number.isFinite(mfp) && isSolid(m))) return null;
  const sigma = 1 / mfp;
  const albedo = v3(m.scatterColor ?? [1, 1, 1]).map((v) => clamp(v, 0, 1)) as V3;
  const sigmaA = albedo.map((a) => (1 - a) * sigma) as V3;
  const absorption = m.absorptionMm ?? 0;
  if (absorption > 0) v3(m.baseColor).forEach((c, k) => (sigmaA[k] += -Math.log(clamp(c, 1e-4, 1)) / absorption));
  const sigmaS = albedo.map((a) => a * sigma) as V3;
  const g = m.scatterG ?? 0;
  return { sigmaS, sigmaA, sigmaT: sigmaS.map((v, k) => v + sigmaA[k]) as V3, g: Number.isFinite(g) ? clamp(g, -MAX_G, MAX_G) : 0 };
}

/** integrator/mod.rs `is_wall`: a solid a shadow ray from a medium's exit vertex may cross (smooth, wholly clear glass with no medium, no coat, no cut-out). */
const WALL_MAX_ROUGHNESS = 0.05;
export const isWall = (m: GpuScene['materials'][number]): boolean =>
  isSolid(m) && !mediumOf(m) && (m.kind === MATERIAL_GLASS || m.metallic <= 0) && m.transmission >= 1 && m.roughness <= WALL_MAX_ROUGHNESS && m.coat <= 0 && m.opacity >= 1;

/** S7: whether some material has a priority above 0 (the scene nests its clear solids). */
export const nests = (s: GpuScene): boolean => !!s.priorities?.some((p) => p > 0);

/** vec4s of a solid's record (wgsl.ts `mediumT`, `mediumS`): its extinction and anisotropy, then its scattering and a code. */
export const MEDIUM_VEC4 = 2;

/** G9: the records of the solids some part is made of, when the scene has a medium or nests: where each material's is (0: none), and whether either is used. */
function mediumRecords(s: GpuScene, used: ReadonlySet<number>): { records: number[]; of: number[]; media: boolean; nested: boolean } {
  const records: number[] = [];
  const of = s.materials.map(() => -1);
  const solids = s.materials.map((m, i) => used.has(i) && isSolid(m));
  const media = solids.some((x, i) => x && !!mediumOf(s.materials[i]));
  const nested = nests(s) && solids.some(Boolean);
  if (media || nested) {
    s.materials.forEach((m, i) => {
      if (!solids[i]) return;
      const medium = mediumOf(m);
      const priority = Math.max(0, Math.round(s.priorities?.[i] ?? 0));
      of[i] = records.length / 4;
      records.push(...(medium?.sigmaT ?? [0, 0, 0]), medium?.g ?? 0, ...(medium?.sigmaS ?? [0, 0, 0]), priority * 4 + (isWall(m) ? 2 : 0) + (medium ? 1 : 0));
    });
  }
  return { records, of, media, nested };
}
const radianceOf = (m: GpuScene['materials'][number]): V3 => v3(m.emission).map((v) => Math.max(0, v * m.emissionPower)) as V3;

/** K3: the projection, 1 equirectangular or 2 fisheye; any other value is the standard camera, as the engine reads it. */
const panoramic = (c: GpuScene['camera']): boolean => c.projection === 1 || c.projection === 2;
/** True when the camera's rays go through its lens: not orthographic and not a panorama (`Camera::through_lens`). */
const throughLens = (c: GpuScene['camera']): boolean => !c.ortho && !panoramic(c);

/** G13: whether a part of material `material` focuses light (caustics.rs `is_caster`). */
const casts = (s: GpuScene, material: number): boolean => focusesLight(s.materials[material], !!mediumOf(s.materials[material]));

/**
 * G13: whether the scene renders caustics (`CausticSetup::new` is not none): photons asked for, a part that focuses light, and a light that sends them (a
 * glossy area light or sun, an emitting part; G15: a glossy point light, spot or IES light). The exact sources are `packScene`'s; this is the question the gaps ask, which must not cost a scan of the vertices.
 */
export function hasCaustics(s: GpuScene): boolean {
  if (!(s.render.causticPhotons > 0)) return false;
  const instances = instancesOf(s);
  if (!instances.some((i) => casts(s, i.materialId) && (s.meshes[i.mesh]?.positions.length ?? 0) >= 3)) return false;
  // G15: the point lights, spots and IES lights send photons too.
  const sends = s.lights.some((l) => (l.flags & FLAG_GLOSSY) !== 0 && l.power > 0 && (l.kind === LIGHT.SUN || l.kind === LIGHT.POINT || l.kind === LIGHT.SPOT || l.kind === LIGHT.IES || ((l.kind === LIGHT.RECT || l.kind === LIGHT.DISK) && l.sizeX !== 0)));
  if (sends) return true;
  const programs = programsFor(s);
  return instances.some((i) => isLight(s.materials[i.materialId], imagesOf(s), programs[i.materialId]));
}

/** What of a scene the GPU tracer does not do: empty, and the scene is the GPU's. */
export function gpuGaps(s: GpuScene): GpuGap[] {
  const out = new Set<GpuGap>();
  const some = (v: unknown[] | undefined) => !!v && v.length > 0;
  const used = new Set(instancesOf(s).map((i) => i.materialId));
  const programs = programsFor(s);
  s.materials.forEach((_, i) => {
    // G7: the programs run on the card, but for one with more registers than the shader has.
    if (used.has(i) && programs[i]?.tooBig) out.add('PROGRAMS');
  });
  if (unreadablePrograms(s.programs, s.materials.length)) out.add('PROGRAMS');
  // G12: what the engine prepares: without its block the CPU's. The weather's layers, the floor's and a section that does not cap are the shader's own.
  if (some(s.effects) && !s.fx) out.add('EFFECTS');
  if ((s.section as { cap?: boolean } | undefined)?.cap && !s.fx) out.add('SECTION');
  if ((some(s.wetFalling) || (s.wetParts as { drops?: unknown[]; motes?: unknown }[] | undefined)?.some((p) => (p.drops?.length ?? 0) > 0 || !!p.motes)) && !s.fx) out.add('WEATHER');
  // G13: the card traces the caustics' photons itself, but for what it does not do with them: the photons do not go through the section view, nor meet the particles or the weather's drops (the engine leaves those to its own tracer).
  if (hasCaustics(s) && (some(s.effects) || !!s.section || some(s.wetFalling) || (s.wetParts as { drops?: unknown[]; motes?: unknown }[] | undefined)?.some((p) => (p.drops?.length ?? 0) > 0 || !!p.motes))) out.add('CAUSTICS');
  // G11: a panorama is the card's; so is a lens or a front glass, with the camera as the engine prepared it (the traced lens's focusing is its own).
  if (((s.camera.lens && throughLens(s.camera)) || (s.camera.glass && !panoramic(s.camera))) && !s.camera.gpu) out.add('LENS');
  if (unreadHdri(s)) out.add('ENVIRONMENT');
  const plate = plateOf(s);
  if (plate && (plate.format !== BITMAP_RGBA8 || Math.max(plate.width, plate.height) > MAX_PLATE)) out.add('BACKPLATE');
  // G10: an IES light whose profile is not there, or does not read (the page writes none): the engine leaves it out.
  if (s.lights.some((l) => l.kind > LIGHT.IES || (l.kind === LIGHT.IES && (l.ies === undefined || !iesProfileOf(l.ies))))) out.add('IES');
  // G10: a one-sided part (back faces not hit, a one-sided emitter): the page never writes it. The camera's flag is the GPU's.
  if (s.instances?.some((i) => (i.flags & INSTANCE_ONE_SIDED) !== 0)) out.add('INSTANCE_FLAGS');
  // S8: the card traces the strands (wgsl-strands.ts), up to what its buffers take; more fall back to the engine's CPU. The section view cuts the card's whole BVH, strands too, which the engine's does not.
  if (strandSegments(s.strands) > MAX_GPU_SEGMENTS || (strandSegments(s.strands) > 0 && !!s.section)) out.add('STRANDS');
  if (instancesOf(s).length === 0) out.add('EMPTY');
  // N5: what moves is the card's, but for what it does not do with it: the cut, the particles and the weather are posed once (the engine's own).
  if (movingOf(s).size > 0 && (some(s.effects) || !!s.section || some(s.wetParts) || some(s.wetFalling) || !!s.wetFloor || hasCaustics(s))) out.add('MOTION');
  return [...out];
}

/**
 * N5: the parts that move during the exposure and where each is when the shutter closes (its instance's number to its transform): the scene file's
 * (`MOTN`), less the emitters (the engine poses the light it samples for a lamp once, geometry/mod.rs `set_motion`'s callers), a part that does not
 * move, and one with no triangle.
 */
export function movingOf(s: Pick<GpuScene, 'motion' | 'instances' | 'meshes' | 'materials'>): Map<number, number[]> {
  const out = new Map<number, number[]>();
  const all = instancesOf(s as GpuScene);
  for (const m of s.motion?.instances ?? []) {
    const inst = all[m.instance];
    if (!inst || out.has(m.instance) || m.transform.length !== 12 || !m.transform.every(Number.isFinite)) continue;
    const material = s.materials[inst.materialId];
    if (material && material.kind === MATERIAL_EMISSIVE && (material.flags & MATERIAL_FLAG_LIGHT) !== 0) continue;
    if (Math.floor((s.meshes[inst.mesh]?.indices.length ?? 0) / 3) === 0) continue;
    if (m.transform.every((v, k) => v === inst.transform[k])) continue;
    out.set(m.instance, m.transform);
  }
  return out;
}

// ------------------------------------------------------------------ small vectors

type V3 = [number, number, number];
const v3 = (v: Vec): V3 => [v[0], v[1], v[2]];
const add = (a: Vec, b: Vec, k = 1): V3 => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k];
const dot = (a: Vec, b: Vec): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec, b: Vec): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const length = (a: Vec): number => Math.sqrt(dot(a, a));
const unit = (a: Vec): V3 => {
  const l = length(a);
  return l > 0 ? [a[0] / l, a[1] / l, a[2] / l] : [0, 0, 0];
};
const lum = (c: Vec): number => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
const clamp = (x: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, x));
const DEG = Math.PI / 180;

/** Frame::from_normal (math.rs). */
function frameOf(n: Vec): [V3, V3, V3] {
  const sign = n[2] < 0 || Object.is(n[2], -0) ? -1 : 1;
  const a = -1 / (sign + n[2]);
  const b = n[0] * n[1] * a;
  return [[1 + sign * n[0] * n[0] * a, sign * b, -sign * n[0]], [b, sign + n[1] * n[1] * a, -n[1]], v3(n)];
}

/** light.rs `light_frame`: the light looks along `z`, its `y` the nearest to `up`. */
function lightFrame(normal: Vec, up: Vec): [V3, V3, V3] {
  const z = unit(normal);
  const y = unit(add(up, z, -dot(z, up)));
  return dot(y, y) < 0.5 ? frameOf(z) : [cross(y, z), y, z];
}

// ------------------------------------------------------------------ the rough lobes' energy (bsdf/energy.rs)

const MIN_ALPHA = 1e-3;
const MIN_COMPENSATED = 2e-3;
const NODES = 32;

function locate(x: number): [number, number] {
  const t = clamp(x, 0, 1) * (NODES - 1);
  const i = Math.min(Math.floor(t), NODES - 2);
  return [i, t - i];
}

function lookup(table: readonly number[], mu: number, alpha: number): number {
  const [i, u] = locate(Math.sqrt(Math.max(0, mu)));
  const [j, v] = locate(Math.sqrt(Math.max(0, alpha)));
  const row = (k: number) => (table[k * NODES + i] + (table[k * NODES + i + 1] - table[k * NODES + i]) * u) / 65535;
  return row(j) + (row(j + 1) - row(j)) * v;
}

function average(table: readonly number[], alpha: number): number {
  const [j, v] = locate(Math.sqrt(Math.max(0, alpha)));
  return table[j] + (table[j + 1] - table[j]) * v;
}

const schlickAverage = (f0: number, f90: number) => f0 + (f90 - f0) / 21;
const multipleFresnel = (f: number, e: number) => {
  const d = 1 - f * (1 - e);
  return d > 0 ? (f * f * e) / d : 0;
};

/** `Lobe::new`: the norm and the mean albedo of a rough lobe's extra lobe, or null. */
function lobeOf(alpha: number): { norm: number; eAvg: number } | null {
  if (!(alpha >= MIN_COMPENSATED)) return null;
  const eAvg = average(ALBEDO_AVG, alpha);
  return 1 - eAvg > 1e-6 ? { norm: 1 / Math.PI / (1 - eAvg), eAvg } : null;
}

interface Layer {
  f0: number;
  f90: number;
  strength: number;
  /** Below 0: smooth. */
  alpha: number;
  ms: number;
  norm: number;
}
const CLEAR: Layer = { f0: 0, f90: 0, strength: 0, alpha: -1, ms: 0, norm: 1 };

function layerOf(f0: number, f90: number, strength: number, alpha: number, ms: number): Layer {
  if (!(strength > 0) || (f90 <= 0 && f0 <= 0)) return CLEAR;
  const rough = alpha >= MIN_COMPENSATED;
  const eAvg = average(ALBEDO_AVG, alpha);
  const avg = (rough ? f0 * eAvg + (f90 - f0) * average(SCHLICK_AVG, alpha) + ms * (1 - eAvg) : schlickAverage(f0, f90)) * strength;
  return { f0, f90, strength, alpha: rough ? alpha : -1, ms, norm: 1 / (1 - Math.min(avg, 0.999)) };
}

function layerPasses(l: Layer, mu: number): number {
  let e: number;
  if (l.alpha >= 0) {
    const a = lookup(ALBEDO, mu, l.alpha);
    e = l.f0 * a + (l.f90 - l.f0) * lookup(SCHLICK, mu, l.alpha) + l.ms * (1 - a);
  } else e = l.f0 + (l.f90 - l.f0) * clamp(1 - mu, 0, 1) ** 5;
  return 1 - clamp(e * l.strength, 0, 1);
}

const GAUSS_8 = [[0.019855072, 0.05061427], [0.10166676, 0.11119052], [0.2372338, 0.15685332], [0.40828268, 0.18134189], [0.5917173, 0.18134189], [0.7627662, 0.15685332], [0.8983332, 0.11119052], [0.9801449, 0.05061427]] as const;

function jointNorm(below: Layer, above: Layer): number {
  if (above.strength <= 0) return below.norm;
  if (below.strength <= 0) return above.norm;
  return 1 / Math.max(0.001, GAUSS_8.reduce((s, [mu, w]) => s + w * 2 * mu * layerPasses(below, mu) * layerPasses(above, mu), 0));
}

// ------------------------------------------------------------------ materials

/** vec4s of a surface record (wgsl.ts `Surface`). */
export const SURFACE_VEC4 = 29;

interface Axes {
  centre: Vec;
  axis: Vec;
  x: Vec;
}

/** `Bsdf::principled` of an opaque material (bsdf.rs), as the record the shader evaluates. */
export function surfaceRecord(m: GpuScene['materials'][number], axes: Axes | null): number[] {
  const base = v3(m.baseColor).map((v) => clamp(v, 0, 1)) as V3;
  const metallic = clamp(m.metallic, 0, 1);
  const transmission = clamp(m.transmission, 0, 1);
  const ior = Math.max(1, m.ior);
  let f0 = ((ior - 1) / (ior + 1)) ** 2;
  let f90 = Math.min(1, 50 * f0);
  const dielectric = (1 - metallic) * (1 - transmission);
  // M7: a thin film. The energy tables know it by its largest reflectance over the dielectric at a few angles (Bsdf::surface_at).
  const film = sanitizeFilm(m.film);
  if (film && dielectric > 0) {
    const peak = Math.min(1, Math.max(0, ...[1, 0.8, 0.6].map((c) => Math.max(...filmOverDielectric(film, c, 1, ior)))));
    f0 = peak;
    f90 = Math.min(1, 50 * peak);
  }
  const rough = clamp(m.roughness, 0, 1);
  const alpha = Math.max(MIN_ALPHA, rough * rough);
  const anisotropy = clamp(m.anisotropy, 0, 1);
  const stretch = Math.sqrt(1 - 0.9 * anisotropy);
  const ax = anisotropy > 0 ? Math.max(MIN_ALPHA, alpha / stretch) : alpha;
  const ay = anisotropy > 0 ? Math.max(MIN_ALPHA, alpha * stretch) : alpha;
  const coat = clamp(m.coat, 0, 1);
  const coatRough = clamp(m.coatRoughness, 0, 1);
  const coatAlpha = Math.max(MIN_ALPHA, coatRough * coatRough);
  const metalF90 = base.map((v) => Math.min(1, 50 * v)) as V3;
  // M4: a metal with an edge tint has the conductor's Fresnel, and its average (not Schlick's) in the extra lobe of multiple scattering.
  const edge = m.edgeTint && metallic > 0 ? (v3(m.edgeTint).map((v) => clamp(v, 0, 1)) as V3) : null;
  const conductorAvg = edge ? base.map((r, c) => conductorAverage(...artistToNk(r, edge[c]))) : null;
  const diffuse = base.map((v) => v * dielectric) as V3;
  const mean = anisotropy > 0 ? Math.sqrt(ax * ay) : ax;
  // The extra lobes of multiple scattering.
  const hasSpecular = (f90 > 0 && dielectric > 0) || metallic > 0;
  const lobe = hasSpecular ? lobeOf(mean) : null;
  let ms: V3 = [0, 0, 0];
  if (lobe) {
    const of = (a: number, b: number) => multipleFresnel(schlickAverage(a, b), lobe.eAvg);
    const d = dielectric > 0 ? dielectric * of(f0, f90) : 0;
    ms = [0, 1, 2].map((c) => d + (metallic > 0 ? metallic * (conductorAvg ? multipleFresnel(conductorAvg[c], lobe.eAvg) : of(base[c], metalF90[c])) : 0)) as V3;
  }
  const specMs = lobe && Math.max(...ms) > 0 ? lobe : null;
  const coatLobe = coat > 0 ? lobeOf(coatAlpha) : null;
  const coatFms = coatLobe ? multipleFresnel(schlickAverage(0.04, 1), coatLobe.eAvg) : 0;
  const baseLayer = Math.max(...diffuse) > 0 ? layerOf(f0, f90, 1, mean, specMs ? multipleFresnel(schlickAverage(f0, f90), specMs.eAvg) : 0) : CLEAR;
  const coatLayer = coat > 0 ? layerOf(0.04, 1, coat, coatAlpha, coatFms) : CLEAR;
  return [
    ...diffuse, metallic,
    ...base, metallic > 0 ? dielectric : 1,
    ...metalF90, f0,
    f90, ax, ay, alpha * alpha,
    anisotropy > 0 ? 0 : 1, coat, coatAlpha, hasSpecular ? 1 : 0,
    ...(specMs ? ms : [0, 0, 0]), specMs ? specMs.norm : 0,
    coatLobe ? coat * coatFms : 0, coatLobe ? coatLobe.norm : 0, mean, axes && anisotropy > 0 ? 1 : 0,
    baseLayer.f0, baseLayer.f90, baseLayer.strength, baseLayer.alpha,
    baseLayer.ms, coatLayer.alpha, coatLayer.ms, coatLayer.strength,
    ...v3(axes?.centre ?? [0, 0, 0]), jointNorm(baseLayer, coatLayer),
    ...v3(axes?.axis ?? [0, 0, 1]), 0,
    ...v3(axes?.x ?? [1, 0, 0]), 0,
    ...new Array<number>(28).fill(0), // the bevel: packScene
    0, 0, 0, NO_EMITTER, // G4: the light it emits, and its place among the lights: packScene
    -1, 0, 0, 0, // G5: where its mesh's own texture coordinates are; G7: its program, its mesh's UV sets: packScene
    0, 0, 0, 1, // G7: its mesh's bends, and the scale of its transform: packScene
    0, 0, 0, 0, // G8: its patterns' placements, and its material's own pattern (its numbers, its kind): packScene
    0, 0, 0, 0, // G12: its section flags, its particle set's flags, where its weather is, its drops' tip: packScene
    0, 0, 0, 0, // G12: its particles' forward lobe (share, asymmetry), its porosity: packScene
    0, 0, 0, 0, // G14: the light group of its emission; N5: its place among the parts that move; G20: what it does to a ray of the guides: packScene
    ...(edge ?? [0, 0, 0]), edge ? 1 : 0, // M4: the edge tint of its metal, and that it has one
    ...(film ?? [0, 0, 0, 0]), // M7: its thin film (d1, n1, d2, n2)
    ior, 0, 0, 0, // M7: the index of the dielectric under it
  ];
}

/** The last number of a record: not an emitter; an emitter that is not sampled as a light. */
const NO_EMITTER = -2;
const UNSAMPLED = -1;

/** `Bsdf::lambert`: the visible floor, and the plane the shadow catcher measures on. */
export function lambertRecord(albedo: Vec): number[] {
  const r = new Array<number>(SURFACE_VEC4 * 4).fill(0);
  v3(albedo).forEach((v, i) => (r[i] = clamp(v, 0, 1)));
  r[7] = 1; // the dielectric's weight
  r[13] = r[14] = r[15] = 1; // widths
  r[16] = r[18] = 1; // isotropic; the coat's width
  r[26] = 1;
  r[31] = r[33] = -1; // both layers clear
  r[39] = 1; // the diffuse norm
  r[79] = NO_EMITTER;
  r[80] = -1;
  r[87] = 1;
  return r;
}

// ------------------------------------------------------------------ lights

/** vec4s of a light record (wgsl.ts `Light`). */
export const LIGHT_VEC4 = 9;

/** An emitting part in the world (light.rs `MeshEmitter`): 3 vec4 a triangle, its corners with the cumulative share of the area in the first one's w. */
interface Emitter {
  triangles: number[];
  area: number;
  centroid: V3;
  bound: number;
}
/** The last emitter of each mesh (by its positions), with the place it was made for: a view that moves asks for it again. */
const emitterKept = new WeakMap<object, { key: string; made: Emitter | null }>();

function emitterOf(s: GpuScene, inst: NonNullable<GpuScene['instances']>[number]): Emitter | null {
  const { positions, indices } = s.meshes[inst.mesh];
  const key = `${indices.length}|${inst.transform.join()}`;
  const kept = emitterKept.get(positions);
  if (kept?.key === key) return kept.made;
  const made = makeEmitter(positions, indices, inst.transform);
  emitterKept.set(positions, { key, made });
  return made;
}

function makeEmitter(positions: ArrayLike<number>, indices: ArrayLike<number>, t: readonly number[]): Emitter | null {
  const rows = rowsOf(t);
  const triangles: number[] = [];
  let area = 0;
  let centroid: V3 = [0, 0, 0];
  for (let i = 0; i + 2 < indices.length; i += 3) {
    const [a, b, c] = [0, 1, 2].map((k) => rows.map((r, axis) => Math.fround(dot(r, [0, 1, 2].map((j) => positions[indices[i + k] * 3 + j])) + t[axis * 4 + 3])) as V3);
    const own = length(cross(add(b, a, -1), add(c, a, -1))) / 2;
    if (!(own > 0 && Number.isFinite(own))) continue;
    area += own;
    centroid = add(centroid, add(add(a, b), c), own / 3);
    triangles.push(...a, area, ...b, 0, ...c, 0);
  }
  if (!(area > 0)) return null;
  centroid = centroid.map((v) => v / area) as V3;
  let bound = 0;
  for (let i = 0; i < triangles.length; i += 4) bound = Math.max(bound, length(add(triangles.slice(i, i + 3), centroid, -1)));
  for (let i = 3; i < triangles.length; i += 12) triangles[i] /= area;
  triangles[triangles.length - 9] = 1;
  return { triangles, area, centroid, bound };
}

/** `Lights::new` (light.rs): each light's record, and the static choice by the flux that reaches the scene. `map`: the environment's image; null: a black one. `start`: where the records go, in vec4. */
function lightsOf(s: GpuScene, lo: V3, hi: V3, map: EnvMap | null | undefined, start: number, programs: (GpuProgram | null)[], spheres: readonly Sphere[] | null): { records: number[]; count: number; envWeight: number; env: number[]; emitters: Map<number, number>; ies: boolean; links: boolean; shapes: boolean; photons: PhotonSource[]; pins: PinPack | null; baseMass: number } {
  const centre = add(lo, hi).map((v) => v / 2) as V3;
  const radius = Math.max(1, length(add(hi, lo, -1)) / 2);
  const reach = (p: Vec, normal: Vec | null): number => {
    const to = add(centre, p, -1);
    const d = Math.max(length(to) * 1e-3, radius * 1e-3);
    return (normal ? 0.05 + 0.95 * Math.max(0, dot(normal, unit(to))) : 1) / (d * d);
  };
  const list: { record: number[]; weight: number; ies?: string; group: number; link?: GpuLink; linkAt?: number; shape?: GpuShape; shapeIn?: number }[] = [];
  // G13: the lights that send caustic photons, by the weight caustics.rs `CausticSetup::new` chooses them with (and where each is in the list).
  const photons: PhotonSource[] = [];
  for (const [lightIndex, l] of s.lights.entries()) {
    // G14 (K8): the light group of this light, the engine's plane of it in the passes of the light groups.
    const group = s.lightGroups?.lights[lightIndex] ?? 0;
    // L8: its weights and links, when it has any (light.rs `LightLink::is_plain`).
    const link = linkOf(l.link);
    const glossy = l.flags & FLAG_GLOSSY ? 1 : 0;
    const camera = l.flags & FLAG_CAMERA ? 1 : 0;
    const shadow = l.flags & FLAG_NO_SHADOW ? 0 : 1;
    const power = Math.max(0, l.power);
    const color = v3(l.color).map((v) => Math.max(0, v)) as V3;
    const times = (k: number) => color.map((v) => v * k) as V3;
    if (l.kind === LIGHT.RECT || l.kind === LIGHT.DISK) {
      const disk = l.kind === LIGHT.DISK;
      const hx = Math.abs(l.sizeX) / 2;
      const hy = disk ? 0 : Math.abs(l.sizeY) / 2;
      const area = disk ? Math.PI * hx * hx : 4 * hx * hy;
      const [x, y, z] = lightFrame(l.direction, l.up);
      if (!(area > 0) || dot(z, z) < 0.5) continue;
      const radiance = times(power / (Math.PI * area * 1e-6));
      const exponent = l.spreadDeg >= 180 ? 0 : -1 / Math.log2(Math.cos((Math.max(1, l.spreadDeg) / 2) * DEG));
      const flux = (lum(color) * power * 2) / (exponent + 2);
      if (!(flux > 0)) continue;
      const shape = shapeOf(l.shape);
      if (spheres && glossy && !link && !shape) photons.push({ kind: 0, light: list.length, weight: lum(radiance) * area * MM2_TO_M2 * towards(spheres, l.position, z) });
      list.push({ group, link, shape, shapeIn: disk ? hx : Math.max(hx, hy), weight: flux * reach(l.position, z), record: [disk ? 1 : 0, glossy, camera && l.flags & FLAG_CLEAR_FIELD ? 2 : camera, shadow, ...v3(l.position), hx, ...x, hy, ...y, area, ...z, exponent, ...radiance, lum(radiance) * area * 1e-6, 0, 0, 0, disk ? hx : Math.hypot(hx, hy), 0, 0, 0, 0] });
    } else if (l.kind === LIGHT.SUN) {
      const to = unit(v3(l.direction).map((v) => -v) as V3);
      const irradiance = times(power);
      if (dot(to, to) < 0.5 || !(lum(irradiance) > 0)) continue;
      const half = Math.min(Math.PI / 2, (Math.max(0, l.angleDeg) / 2) * DEG);
      const delta = half < 1e-5;
      const omc = 2 * Math.sin(half / 2) ** 2;
      const radiance = delta ? irradiance : times(power / (Math.PI * Math.sin(half) ** 2));
      const [x, y, z] = frameOf(to);
      if (spheres && glossy && !link) photons.push({ kind: 1, light: list.length, weight: lum(irradiance) * spheres.reduce((a, q) => a + Math.PI * q[3] * q[3] * MM2_TO_M2, 0) });
      list.push({ group, link, weight: Math.PI * lum(irradiance), record: [2, glossy, camera, shadow, 0, 0, 0, 0, ...x, 0, ...y, 0, ...z, 0, ...radiance, lum(irradiance), 0, 0, 0, 0, 1 - omc, omc, 2 * Math.PI * omc, delta ? 1 : 0] });
    } else {
      const spot = l.kind === LIGHT.SPOT;
      // G10 (light.rs): an IES light is the point light masked by its profile in the frame of its axis and its `up`; one without a profile, or without an axis, is no light.
      const profile = l.kind === LIGHT.IES && l.ies !== undefined ? iesProfileOf(l.ies) : null;
      const frame = profile ? lightFrame(l.direction, l.up) : null;
      if (l.kind === LIGHT.IES && (!profile || !frame || dot(frame[2], frame[2]) < 0.5)) continue;
      const axis = spot ? unit(l.direction) : ([0, 0, -1] as V3);
      const flux = lum(color) * power;
      if (dot(axis, axis) < 0.5 || !(flux > 0)) continue;
      const r = Number.isFinite(l.sizeX) ? Math.abs(l.sizeX) / 2 : 0;
      const half = (clamp(l.spreadDeg, 1, 180) / 2) * DEG;
      const outer = spot ? Math.cos(half) : -2;
      const inner = spot ? Math.cos(Math.max(0, half - Math.max(0, l.angleDeg) * DEG)) : -2;
      const intensity = times(power / (4 * Math.PI));
      const rm = r * 1e-3;
      const radiance = r > 0 ? times(power / (4 * Math.PI) / (Math.PI * rm * rm)) : ([0, 0, 0] as V3);
      const toScene = add(centre, l.position, -1);
      let toward: number;
      if (profile && frame) {
        // What matters is how bright it is where the scene is: inside the sphere that bounds it, the light's whole flux goes there, in whatever directions the profile has it.
        const local = unit(toScene);
        toward = length(toScene) <= radius ? iesEfficiency(profile) : length(toScene) > 0 ? Math.min(1, iesIntensityDir(profile, [dot(local, frame[0]), dot(local, frame[1]), dot(local, frame[2])]) / profile.peak) * 0.95 + 0.05 : 0.05;
      } else {
        const c = dot(unit(toScene), axis);
        const t = clamp((c - outer) / (inner - outer || 1), 0, 1);
        toward = 0.05 + 0.95 * (!spot ? 1 : c <= outer ? 0 : c >= inner ? 1 : t * t * (3 - 2 * t));
      }
      // L11: a spot's gobo is projected in the frame of its axis and its up, laid where an IES light keeps its own (x, y, then the axis).
      const shape = spot ? shapeOf(l.shape) : undefined;
      const spotFrame = shape ? lightFrame(l.direction, l.up) : null;
      const axes: number[] = frame ? [...frame[0], 0, ...frame[1], 0, ...frame[2], 0] : spotFrame ? [...spotFrame[0], 0, ...spotFrame[1], 0, ...axis, 0] : [0, 0, 0, 0, 0, 0, 0, 0, ...axis, 0];
      // G15 (caustics.rs): a point light, spot or IES light sends photons as an area light does, by its intensity and the solid angle of the spheres seen from it.
      if (spheres && glossy && !link && !shape) photons.push({ kind: 3, light: list.length, weight: lum(intensity) * towards(spheres, l.position, null) });
      list.push({ group, link, shape, shapeIn: 1, weight: flux * toward * reach(l.position, null), ies: profile ? l.ies : undefined, record: [3, glossy, camera, shadow, ...v3(l.position), r, ...axes, ...radiance, lum(intensity), ...intensity, Math.max(rm * rm, 1e-6), outer, inner, 0, 0] });
    }
  }
  // G4: the emitting parts, after the lights, and their triangles, after every record.
  const emitters = new Map<number, number>();
  const triangles: number[][] = [];
  instancesOf(s).forEach((inst, i) => {
    const m = s.materials[inst.materialId];
    if (!isLight(m, imagesOf(s), programs[inst.materialId])) return;
    const emitter = emitterOf(s, inst);
    if (!emitter) return;
    const radiance = radianceOf(m);
    const base = lum(radiance) * emitter.area * 1e-6;
    emitters.set(i, list.length);
    if (spheres) photons.push({ kind: 2, light: list.length, weight: base * 0.5 * towards(spheres, emitter.centroid, null) });
    list.push({ group: s.lightGroups?.materials[inst.materialId] ?? 0, weight: base * Math.PI * 2 * reach(emitter.centroid, null), record: [5, 1, 0, 1, ...emitter.centroid, 0, 0, 0, 0, 0, 0, 0, 0, emitter.area, 0, 0, 0, 0, ...radiance, base, 0, 0, 0, emitter.bound, triangles.length, emitter.triangles.length / 12, 0, 0] });
    triangles.push(emitter.triangles);
  });
  let at = start + list.length * LIGHT_VEC4;
  for (const l of list) {
    if (l.record[0] !== 5) continue;
    const own = triangles[l.record[28]].length / 4;
    l.record[28] = at;
    at += own;
  }
  // G10: the profiles of the IES lights, once each, after the triangles; a light's record says where its own is.
  const profiles = new Map<string, number>();
  const blocks: number[][] = [];
  for (const l of list) {
    if (l.ies === undefined) continue;
    let where = profiles.get(l.ies);
    if (where === undefined) {
      const block = iesBlock(iesProfileOf(l.ies)!);
      profiles.set(l.ies, (where = at));
      blocks.push(block);
      at += block.length / 4;
    }
    l.record[30] = where;
  }
  // L8: the weights and links of the lights that have any, after the profiles: per light three vec4 (the weights and the modes; the floor flags and where the bitsets are; spare) and then its two bitsets over the instances, each a vec4 with its count of vec4 and then 16 instances to a float (a float holds 24 bits exactly).
  const linkBlocks: number[][] = [];
  for (const l of list) {
    if (!l.link) continue;
    const bitsets = [l.link.lit, l.link.shadow].map((set) => bitsetOf(set));
    const head = at;
    const lit = head + 3;
    const shadow = lit + bitsets[0].length / 4;
    const mode = (set: { include: boolean } | undefined): number => (set ? (set.include ? 1 : 2) : 0);
    const floorIn = (set: { ids: number[] } | undefined): number => (set?.ids.includes(LINK_FLOOR) ? 1 : 0);
    const block = [l.link.diffuse, l.link.specular, mode(l.link.lit), mode(l.link.shadow), floorIn(l.link.lit), floorIn(l.link.shadow), lit, shadow, 0, 0, 0, 0, ...bitsets[0], ...bitsets[1]];
    linkBlocks.push(block);
    l.linkAt = head + 1;
    at += block.length / 4;
  }
  // L11: the profiles and gobos of the lights that have any, after the links: three vec4 each (the feather, the hot centre, the barn doors' tangent and softness; the grid's tangent, the gobo's image and the scale of its window, one over the depth in mm; the turn's cosine and sine, the blur's level), the place in the record's vec4 7.
  const shapeBlocks: number[][] = [];
  for (const l of list) {
    if (!l.shape) continue;
    const g = l.shape.gobo;
    const depth = g ? g.depth * (l.shapeIn ?? 1) : 0;
    const turn = g ? g.rotationDeg * DEG : 0;
    shapeBlocks.push([l.shape.edge, l.shape.hot, tanOf(l.shape.barnDeg), l.shape.barnSoft, tanOf(l.shape.gridDeg), g ? g.image + 1 : 0, g ? 1 / Math.tan((clamp(g.fovDeg, 1, 170) / 2) * DEG) : 0, depth > 0 ? 1 / depth : 0, Math.cos(turn), Math.sin(turn), g ? clamp(g.blur, 0, 1) * 6 : 0, 0]);
    l.shapeIn = at;
    const kind = l.record[0];
    if (kind === 3) l.record[31] = at;
    else l.record[28] = at;
    at += 3;
  }
  const e = s.environment;
  const k = Math.max(0, e.strength);
  const flat = e.kind === ENV_FLAT;
  const ramp = map === null ? [0, 0, 0] : [flat ? e.horizon : e.floor, e.horizon, flat ? e.horizon : e.zenith].map((v) => Math.max(0, v * k));
  // Twice the mean radiance over the sphere.
  const baseMass = map ? 2 * map.mean * envPlacing(s).scale : 0.5 * (ramp[0] + ramp[1]) + 0.5 * (ramp[1] + ramp[2]);
  // W1: the pins add their flux to the environment's (`EnvLight::mean_radiance`); the base's own mass stays what its ramp is sampled by.
  const pins = packPins(s.environment.pins, k, s.environment.kind === ENV_SKY ? 0 : s.environment.rotationDeg, baseMass / 2);
  const mass = baseMass + (pins ? pins.flux / (2 * Math.PI) : 0);
  const envWeight = mass > 0 ? 4 * Math.PI * Math.PI * 0.5 * mass : 0;
  // G10, `Lights::new` and `build_cdf`: the static selection, in `f32` as the engine adds it up: the cumulative share of each entry (the last is exactly 1) and its own, the bucket's width.
  const weights = [...list.map((l) => Math.fround(l.weight)), ...(envWeight > 0 ? [Math.fround(envWeight)] : [])];
  let total = 0;
  for (const w of weights) total = Math.fround(total + w);
  const cdf: number[] = [];
  if (total > 0 && Number.isFinite(total)) {
    let acc = 0;
    for (const w of weights) cdf.push(Math.fround((acc = Math.fround(acc + w)) / total));
    cdf[cdf.length - 1] = 1;
  } else weights.forEach(() => cdf.push(0));
  const share = (i: number): number => (total > 0 ? Math.fround(cdf[i] - (i === 0 ? 0 : cdf[i - 1])) : 0);
  return {
    records: [list.flatMap((l, i) => [...l.record, share(i), cdf[i], l.group, l.linkAt ?? 0]), ...triangles, ...blocks, ...linkBlocks, ...shapeBlocks].flat(),
    links: linkBlocks.length > 0,
    shapes: shapeBlocks.length > 0,
    count: list.length,
    emitters,
    ies: profiles.size > 0,
    photons,
    envWeight: envWeight > 0 ? share(list.length) : 0,
    env: [...ramp, mass],
    pins,
    baseMass,
  };
}

/** L8: the weights and links of a light (src/io/rsb.ts `RsbLightLink`). */
type GpuLink = NonNullable<GpuScene['lights'][number]['link']>;
/** L11: the profile and gobo of a light (src/io/rsb.ts `RsbLightShape`). */
type GpuShape = NonNullable<GpuScene['lights'][number]['shape']>;
/** L11: a light's profile when it changes anything (as `LightShape::is_plain` in rt-core), else none. */
const shapeOf = (shape: GpuShape | undefined): GpuShape | undefined => (shape && (shape.edge !== 0 || shape.hot !== 0 || (shape.barnDeg > 0 && shape.barnDeg < 90) || shape.gridDeg > 0 || shape.gobo !== undefined) ? shape : undefined);
/** L11: `tan` of an angle in degrees, 0 for one that opens nothing (shaping.rs `tan_of`). */
const tanOf = (deg: number): number => (deg > 0 && deg < 90 ? Math.fround(Math.tan(deg * DEG)) : 0);
/** The id of the studio floor in a link's list (src/io/rsb.ts `LINK_FLOOR`). */
const LINK_FLOOR = 0xffffffff;
/** L8: a light's link when it changes anything (weights other than 1, or a set of parts), else none: as `LightLink::is_plain`. */
const linkOf = (link: GpuLink | undefined): GpuLink | undefined => (link && (link.diffuse !== 1 || link.specular !== 1 || link.lit !== undefined || link.shadow !== undefined) ? link : undefined);
/** L8: the bitset of a set of parts: a vec4 with the count of vec4 that follow, and those, with 16 instances in each float. The floor is not in it. */
function bitsetOf(set: { ids: number[] } | undefined): number[] {
  const ids = (set?.ids ?? []).filter((i) => i !== LINK_FLOOR);
  const words = ids.length > 0 ? Math.floor(Math.max(...ids) / 64) + 1 : 0;
  const out = new Array<number>(4 + words * 4).fill(0);
  out[0] = words;
  for (const i of ids) out[4 + (i >> 4)] += 2 ** (i & 15);
  return out;
}

/** G10: the symmetries of a profile as the shader reads them. */
const IES_SYMMETRY = { ROTATIONAL: 0, QUADRANT: 1, BILATERAL_0: 2, BILATERAL_90: 3, FULL: 4 } as const;

/** G10: a profile for the shader, in floats padded to a vec4: the counts of its vertical and horizontal angles, its symmetry, its peak; the angles; the candela. */
function iesBlock(p: IesProfile): number[] {
  const out = [p.vertical.length, p.horizontal.length, IES_SYMMETRY[p.symmetry], p.peak, ...p.vertical, ...p.horizontal, ...p.candela];
  while (out.length % 4 !== 0) out.push(0);
  return out;
}

// ------------------------------------------------------------------ everything

/** The parts in the world and their BVH: what stays while the camera, the light and the materials change. */
export interface PackedGeometry {
  triangles: number;
  nodes: ArrayBuffer;
  /** 6 vec4 a triangle: its corners (w: the surface record, the triangle of its mesh, its clearance) and their normals (w: 1 with normals). */
  tris: Float32Array<ArrayBuffer>;
  /** G3: the sharp edges of the parts with a bevel (edges.ts `EDGE_VEC4`); their BVHs are at the end of `nodes`. G5: then the texture coordinates of the meshes that need them, 3 vec4 a triangle (the first and the second set of each corner). */
  edges: Float32Array<ArrayBuffer>;
  /** G5: per mesh, where its texture coordinates start in `edges`, in vec4; -1: none. */
  uvsOf: Float32Array<ArrayBuffer>;
  /** G7: per mesh, where its bends are in `edges`, in vec4: their BVH, the bends, each triangle's own curvature; 0: none. */
  bendsOf: Float32Array<ArrayBuffer>;
  /** G3: per instance, the root of its edges' BVH and its first edge; a root of 0: no edges. */
  edgesOf: Float32Array<ArrayBuffer>;
  lo: V3;
  hi: V3;
  /** N5: the parts that move: each one's instance, the root of its BVH (in `nodes`, in its own space) and its triangles (in `tris`, in its own space), after the others. */
  moving: { instance: number; root: number; first: number; end: number }[];
  /** S1: the root, in `nodes`, of the BVH over the instances of the scattered sets (0: none). */
  tlas: number;
}

/** What the parts are made of, apart from the rest of the scene: what the BVH worker is sent. */
export interface GeometryJob {
  meshes: GpuScene['meshes'];
  instances: NonNullable<GpuScene['instances']>;
  /** G3: the instances whose material has a bevel. */
  bevel: boolean[];
  /** G5: the meshes whose own texture coordinates some material reads. */
  uvs: boolean[];
  /** G7: the instances whose program reads the part's sharp edges, and the meshes whose bends one reads. */
  curvature: boolean[];
  bends: boolean[];
  /** G12: the particles of the ambient effects as the triangles' records (`TRI_FLOATS` each) that stand for them in the BVH. */
  prims: Float32Array;
  /** N5: per instance, its transform when the shutter closes if it moves (the part is then in a BVH of its own, in its own space), else null. */
  moving: (number[] | null)[];
  /** S1: the instances of a scattered set: their mesh's BVH is made once, in the mesh's own space, and a BVH over the instances' boxes finds them. */
  instanced: boolean[];
}

/** G12, the identity of an instance that stands for nothing: the weather's meshes sit in the world already. */
const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0];

/**
 * G12: the scene with what the engine prepared of its effects (`fx`) among its parts: the weather's meshes as one more mesh each with one more
 * instance and material (the engine's own order: after the file's, the water, then the dust), and an instance for each set of particles that
 * stands for its material. The particles themselves are records in the BVH (`particleRecords`).
 */
export function expandEffects(s: GpuScene): GpuScene {
  return expandStrands(expandEffectsOnly(s));
}

/** S8: an instance (of a mesh of no triangles) for each set of strands: its record is the set's material, and the strands' records in the BVH name it. */
function expandStrands(s: GpuScene): GpuScene {
  const sets = (s.strands ?? []).filter((g) => g.counts.some((c) => c > 1));
  if (sets.length === 0 || s.strandPlan) return s;
  const meshes = [...s.meshes, { positions: new Float32Array(0), normals: new Float32Array(0), indices: new Uint32Array(0), materialId: 0 }];
  const instances = [...instancesOf(s)];
  const plan: number[] = [];
  for (const g of sets) {
    instances.push({ mesh: meshes.length - 1, transform: IDENTITY, materialId: Math.max(0, Math.min(g.materialId, s.materials.length - 1)), flags: 0 });
    plan.push(instances.length - 1);
  }
  return { ...s, meshes, instances, strands: sets, strandPlan: { instances: plan }, scatter: undefined };
}

function expandEffectsOnly(s: GpuScene): GpuScene {
  const fx = s.fx;
  if (!fx || s.fxPlan) return s;
  const meshes = [...s.meshes];
  const instances = [...instancesOf(s)];
  const materials = [...s.materials];
  const plan: FxPlan = { caps: -1, motes: -1, sets: [] };
  const material = (m: FxMesh['material']): number =>
    materials.push({ kind: m.kind, baseColor: m.baseColor, metallic: m.metallic, roughness: m.roughness, ior: m.ior, transmission: m.transmission, coat: m.coat, coatRoughness: m.coatRoughness, emission: [0, 0, 0], emissionPower: 0, flags: m.flags, opacity: m.opacity, anisotropy: 0, bevelMm: 0 }) - 1;
  for (const w of fx.meshes) {
    if (w.indices.length < 3) continue;
    const materialId = material(w.material);
    meshes.push({ positions: w.positions, normals: w.normals, indices: w.indices, materialId });
    instances.push({ mesh: meshes.length - 1, transform: IDENTITY, materialId, flags: w.kind === 0 ? INSTANCE_CAPS : 0 });
    if (w.kind === 0) plan.caps = instances.length - 1;
    else plan.motes = instances.length - 1;
  }
  // A mesh of no triangles: the set's instance has nothing to hit.
  const none = meshes.push({ positions: new Float32Array(0), normals: new Float32Array(0), indices: new Uint32Array(0), materialId: 0 }) - 1;
  for (const set of fx.sets) {
    if (set.count === 0) continue;
    const materialId = Math.min(set.material, s.materials.length - 1);
    instances.push({ mesh: none, transform: IDENTITY, materialId: Math.max(0, materialId), flags: INSTANCE_PARTICLES });
    plan.sets.push({ instance: instances.length - 1, set });
  }
  return { ...s, meshes, instances, materials, fxPlan: plan, scatter: undefined };
}

/** G12: the records of a scene's particles, one per particle, that stand for it in the BVH: the box in the corners, the particle in the normals (wgsl.ts `particleHit`). */
function particleRecords(s: Pick<GpuScene, 'fxPlan'>): Float32Array<ArrayBuffer> {
  const sets = s.fxPlan?.sets ?? [];
  const out = new Float32Array(sets.reduce((n, p) => n + p.set.count, 0) * 24);
  let o = 0;
  for (const { instance, set } of sets) {
    for (let j = 0; j < set.count; j++, o += 24) {
      const f = set.floats.subarray(j * FX_PARTICLE_WORDS, (j + 1) * FX_PARTICLE_WORDS);
      const shape = set.words[j * FX_PARTICLE_WORDS + 7];
      const [cx, cy, cz, r, ax, ay, az] = f;
      const c = [cx, cy, cz];
      const a = [ax, ay, az];
      const lo: number[] = [];
      const hi: number[] = [];
      for (let k = 0; k < 3; k++) {
        if (shape === 2) (lo[k] = -(Math.abs(a[k]) + r)), (hi[k] = Math.abs(a[k]) + r);
        else if (shape === 3) (lo[k] = Math.min(-r, a[k] - r * set.tip)), (hi[k] = Math.max(r, a[k] + r * set.tip));
        else (lo[k] = -r), (hi[k] = r);
      }
      const near = Math.max(Math.abs(cx), Math.abs(cy), Math.abs(cz)) * 1e-6;
      const box = [0, 1, 2].map((k) => {
        const pad = Math.max(Math.abs(lo[k]), Math.abs(hi[k])) * 1e-4 + near + (set.widened ? set.cameraPad : 0);
        return [c[k] + lo[k] - pad, c[k] + hi[k] + pad];
      });
      out.set([box[0][0], box[1][0], box[2][0], FIRST_RECORD + instance, box[0][1], box[1][1], box[2][1], set.words[j * FX_PARTICLE_WORDS + 11], box[0][0], box[1][0], box[2][0], 1e30], o);
      out.set([cx, cy, cz, -1, ax, ay, az, r, f[8], f[9], f[10], shape], o + 12);
    }
  }
  return out;
}

/** The particles' records and the strands' (S8), after the triangles in the BVH. */
function allRecords(s: GpuScene): Float32Array<ArrayBuffer> {
  const particles = particleRecords(s);
  if (!s.strandPlan || !s.strands) return particles;
  const strands = layStrands(s.strands, s.strandPlan.instances.map((i) => FIRST_RECORD + i)).records;
  const out = new Float32Array(particles.length + strands.length);
  out.set(particles);
  out.set(strands, particles.length);
  return out;
}

export function geometryJob(s: GpuScene): GeometryJob {
  const instances = instancesOf(s);
  const programs = programsFor(s);
  const moving = movingOf(s);
  // G7: a program's shading point has the mesh's own coordinates, and its tangent runs along them.
  const uvs = s.meshes.map((m, k) => !!m.uvs && m.uvs.length > 0 && instances.some((i) => i.mesh === k && (!!programs[i.materialId] || readsUvs(s.materials[i.materialId].textures, imagesOf(s)))));
  return {
    meshes: s.meshes.map(({ positions, normals, indices, materialId, uvs: first, uvs2 }, k) => ({ positions, normals, indices, materialId, ...(uvs[k] ? { uvs: first, uvs2 } : {}) })),
    instances,
    bevel: instances.map((i) => bevelRadius(s.materials[i.materialId], i.transform) * (programs[i.materialId]?.bevel ?? 1) > 0),
    uvs,
    curvature: instances.map((i) => !!programs[i.materialId]?.curvature),
    bends: s.meshes.map((_, k) => instances.some((i) => i.mesh === k && !!programs[i.materialId]?.rounded)),
    prims: allRecords(s),
    moving: instances.map((_, k) => moving.get(k) ?? null),
    instanced: instances.map((i, k) => (i.flags & INSTANCE_INSTANCED) !== 0 && !moving.has(k)),
  };
}

/** The radius of the bevel in the mesh's own space (bevel.rs `radius_of`); 0: none. */
function bevelRadius(m: GpuScene['materials'][number], transform: readonly number[]): number {
  if (m.kind === MATERIAL_EMISSIVE || !(m.bevelMm > 0) || !Number.isFinite(m.bevelMm)) return 0;
  const rows = rowsOf(transform);
  const det = Math.abs(dot(rows[0], cross(rows[1], rows[2])));
  const r = m.bevelMm / (det > 0 && Number.isFinite(det) ? Math.cbrt(det) : 1);
  return Number.isFinite(r) ? r : 0;
}

export interface PackedScene {
  width: number;
  height: number;
  /** The surface records, the lights with the triangles of the emitting parts, and (G5) the material blocks. */
  surfaces: Float32Array<ArrayBuffer>;
  tables: Float32Array<ArrayBuffer>;
  /** The scene's part of the uniforms (wgsl.ts `Scene`). */
  uniforms: Float32Array<ArrayBuffer>;
  /** G4: the background image, RGBA of 8 bits. */
  plate: { width: number; height: number; data: Uint8Array } | null;
  /** G4: what of the shader the scene needs (its `override` constants). */
  features: GpuFeatures;
  /** G13: the photons of a pass and the buckets of the grid they are put in (null: no caustics). */
  caustics: { photons: number; buckets: number } | null;
}

/** The shader's `override` constants. */
export interface GpuFeatures {
  ENV_MAP: boolean;
  PLATE: boolean;
  EMIT: boolean;
  /** L8: some light has weights or links. */
  LINKS: boolean;
  /** L11: some panel or spot has a profile or a gobo. */
  SHAPES: boolean;
  TEXTURES: boolean;
  PASSABLE: boolean;
  GLASS: boolean;
  /** G7: some material has a program; light goes without turning through some surface with one (its shadow rays run it). */
  PROGRAMS: boolean;
  SEE_PROGRAMS: boolean;
  /** G8: some part has a wood or a cloth, its material's or its program's. */
  PATTERNS: boolean;
  /** M5a: some part has a woven fabric: the shader weaves it thread by thread, and its surfaces have the fibres' sheen. */
  WOVEN: boolean;
  /** M7: some material has a thin film: the shader sums its reflectance over 12 wavelengths where the surface's Fresnel is. */
  FILM: boolean;
  /** G9: some part is a solid with a scattering medium inside (wax, milk, soap). */
  MEDIA: boolean;
  /** G9: some part is a clear solid in a scene where materials have priorities (a liquid in its glass). */
  NESTED: boolean;
  /** G10: some light follows an IES profile. */
  IES: boolean;
  /** G10: some part is hidden to the camera (`INST.flags` bit 2): the camera's rays step over it. */
  HIDDEN: boolean;
  /** G11: the camera is a panorama (equirectangular or a fisheye). */
  PANORAMA: boolean;
  /** G11: the camera has a lens (the enhanced thin lens or a traced one, with or without filters). */
  LENS: boolean;
  /** G11: the camera has a front glass with drops or dust on it. */
  PANE: boolean;
  /** G12: the section view cuts the model. */
  SECTION: boolean;
  /** G12: the rain, dust or snow lies on some part. */
  WEATHER: boolean;
  /** G12: the rain, dust or snow lies on the studio floor. */
  FLOORWET: boolean;
  /** G17: the floor is a shadow catcher. */
  CATCHER: boolean;
  /** G12: the scene has ambient effects: particles of analytic shapes. */
  EFFECTS: boolean;
  /** G13: the scene renders caustics: a pass of photons for each sample, and a map of them to gather. */
  CAUSTICS: boolean;
  /** N5: some part moves during the exposure, or the camera does: each sample draws a time. */
  MOTION: boolean;
  /** S1: some part is one of a scattered set: the shader walks the BVH over the instances, and each mesh's own. */
  INSTANCED: boolean;
  /** S5: the scene has ambient volumes (haze, light shafts, ground fog): the free flight and the transmittance of the air. */
  VOLUMES: boolean;
  /** S8: the scene has strands (wgsl-strands.ts). */
  STRANDS: boolean;
  /** E14: the render has a specular budget: the lobe of a sample says whether it is specular. */
  GLASS_LOBE: boolean;
  /** E14: the specular events have a budget apart from the diffuse ones. */
  GLASS_BUDGET: boolean;
  /** E14: the clamp counts the bounces after the first that was not specular. */
  GLASS_CLAMP: boolean;
  /** W1: the environment has pins: the shader adds them to the sky, samples them and weighs them (`pinsRadiance`, `pinsPdf`, `pinsSample`). */
  PINS: boolean;
  /** G16: the environment's samples go through the portals of a room. */
  PORTALS: boolean;
  /** G14: the render asks for the albedo, the coverage or the exact passes: a second look at the camera rays (the session's, not the scene's). */
  PASSES: boolean;
  /** G14: the render asks for the shadow, the reflection or the light groups: the shader splits the light of the paths. */
  SPLIT: boolean;
}

/** G6: `normals_oppose_winding` (mesh.rs): the vertex normals say the outside is the winding's back. Kept by mesh (its positions). */
const insideOutKept = new WeakMap<object, boolean>();
function insideOut(m: GpuScene['meshes'][number]): boolean {
  if (m.normals.length === 0) return false;
  const kept = insideOutKept.get(m.positions);
  if (kept !== undefined) return kept;
  let agreement = 0;
  const at = (v: ArrayLike<number>, i: number): V3 => [v[i * 3], v[i * 3 + 1], v[i * 3 + 2]];
  for (let i = 0; i + 2 < m.indices.length; i += 3) {
    const [a, b, c] = [m.indices[i], m.indices[i + 1], m.indices[i + 2]];
    const p = at(m.positions, a);
    agreement += dot(unit(cross(add(at(m.positions, b), p, -1), add(at(m.positions, c), p, -1))), add(add(at(m.normals, a), at(m.normals, b)), at(m.normals, c)));
  }
  insideOutKept.set(m.positions, agreement < 0);
  return agreement < 0;
}

/** The surface records before the instances': the visible floor's and the shadow catcher's. */
export const FIRST_RECORD = 2;

const laidScatter = new WeakMap<object, NonNullable<GpuScene['instances']>>();
export function instancesOf(s: GpuScene): NonNullable<GpuScene['instances']> {
  const own = s.instances ?? s.meshes.map((m, mesh) => ({ mesh, transform: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0], materialId: m.materialId, flags: 0 }));
  if (!s.scatter || s.scatter.length === 0) return own;
  // S1: the copies of the scattered meshes after the file's instances, in the engine's own order, each one flagged as one of an instanced set.
  let all = laidScatter.get(s);
  if (!all) {
    all = [...own];
    for (const g of s.scatter) for (const p of g.poses) all.push({ mesh: g.mesh, transform: poseRows({ position: p.position as [number, number, number], rotation: p.rotation as [number, number, number, number], scale: p.scale as [number, number, number] }), materialId: g.materialId, flags: g.flags | INSTANCE_INSTANCED });
    laidScatter.set(s, all);
  }
  return all;
}

const rowsOf = (t: readonly number[]): V3[] => [[t[0], t[1], t[2]], [t[4], t[5], t[6]], [t[8], t[9], t[10]]];

/** Floats of a triangle. */
export const TRI_FLOATS = 24;

/** The triangles of the parts in the world, before their BVH puts them in order. */
function layGeometry(s: GeometryJob, edges: (MeshEdges | null)[], which?: number[], local = false): { raw: Float32Array<ArrayBuffer>; count: number; lo: V3; hi: V3 } {
  const instances = s.instances;
  // N5: the parts that do not move, with the particles; or (`which`, `local`) one that does, in its own space.
  const picked = which ?? instances.map((_, k) => k).filter((k) => !s.moving[k] && !s.instanced[k]);
  const prims = local ? new Float32Array(0) : s.prims;
  const parts = picked.reduce((n, k) => n + Math.floor(s.meshes[instances[k].mesh].indices.length / 3), 0);
  const count = parts + prims.length / 24;
  const raw = new Float32Array(count * 24);
  const lo: V3 = [Infinity, Infinity, Infinity];
  const hi: V3 = [-Infinity, -Infinity, -Infinity];
  let o = 0;
  picked.forEach((k) => {
    const inst = instances[k];
    const { positions, normals, indices } = s.meshes[inst.mesh];
    const t = local ? IDENTITY : inst.transform;
    const rows = rowsOf(t);
    // The cofactors: normals by the inverse transpose, whose sign is the determinant's.
    const co = [cross(rows[1], rows[2]), cross(rows[2], rows[0]), cross(rows[0], rows[1])];
    const turn = dot(rows[0], co[0]) < 0 ? -1 : 1;
    for (let i = 0; i + 2 < indices.length; i += 3, o += 24) {
      const smooth: V3[] = [];
      for (let c = 0; c < 3; c++) {
        const v = indices[i + c] * 3;
        const [x, y, z] = [positions[v], positions[v + 1], positions[v + 2]];
        for (let a = 0; a < 3; a++) {
          const p = Math.fround(rows[a][0] * x + rows[a][1] * y + rows[a][2] * z + t[a * 4 + 3]);
          raw[o + c * 4 + a] = p;
          if (p < lo[a]) lo[a] = p;
          if (p > hi[a]) hi[a] = p;
        }
        raw[o + c * 4 + 3] = c === 0 ? FIRST_RECORD + k : c === 1 ? i / 3 : Math.min(1e30, edges[inst.mesh]?.clearance[i / 3] ?? 1e30);
        if (normals.length > 0) smooth.push([0, 1, 2].map((a) => turn * (co[a][0] * normals[v] + co[a][1] * normals[v + 1] + co[a][2] * normals[v + 2])) as V3);
      }
      // G20: the engine blends the normals of the mesh and then turns the blend, so those of a stretched part are not of one length: they are kept in proportion, the longest of the triangle 1.
      const longs = smooth.map((n) => Math.sqrt(dot(n, n)));
      const most = Math.max(...longs);
      if (longs.length > 0 && longs.every((l) => l > 0) && Number.isFinite(most)) smooth.forEach((n, c) => raw.set([n[0] / most, n[1] / most, n[2] / most, 1], o + 12 + c * 4));
    }
  });
  // G12: the particles go after the triangles, and are in no bounds (geometry/mod.rs: what lights the scene is framed by the parts).
  raw.set(prims, parts * 24);
  return { raw, count, lo, hi };
}

/** The parts with their BVH and their sharp edges (the app does it in a worker: bvh-worker.ts). `kept`: the edges of the meshes already done, by their place in the scene. */
export function packGeometry(s: GeometryJob, kept = new Map<number, MeshEdges>(), keptBends = new Map<number, MeshBends>()): PackedGeometry {
  const { meshes, instances, bevel, curvature } = s;
  const edgesOfMesh = (i: number): MeshEdges => {
    let e = kept.get(i);
    if (!e) kept.set(i, (e = extractEdges(meshes[i])));
    return e;
  };
  // Parts with the same transform are faces of one part: a boundary edge of one may go on in another (bevel.rs `across_table`).
  // Looked at only where a mesh has such an edge: a scatter has a hundred thousand copies.
  let groups: number[][] | null = null;
  const together = (k: number): number[] => {
    if (!groups) {
      const by = new Map<string, number[]>();
      groups = instances.map((i) => {
        const at = i.transform.map(Math.fround).join();
        let g = by.get(at);
        if (!g) by.set(at, (g = [i.mesh]));
        else if (!g.includes(i.mesh)) g.push(i.mesh);
        return g;
      });
    }
    return groups[k].filter((m) => m !== instances[k].mesh).sort((a, b) => a - b);
  };
  const open = new Map<number, boolean>();
  const isOpen = (mesh: number, e: MeshEdges): boolean => {
    let v = open.get(mesh);
    if (v === undefined) open.set(mesh, (v = e.edges.some((x) => !x.faces[1])));
    return v;
  };
  const laid: (MeshEdges | null)[] = meshes.map(() => null);
  const records: Float32Array[] = [];
  const trees: ArrayBuffer[] = [];
  const made = new Map<string, [number, number]>();
  const treeAt = new Map<number, number>();
  const edgesOf = new Float32Array(instances.length * 2);
  let edgeCount = 0;
  let nodeCount = 0;
  instances.forEach((inst, k) => {
    if (!bevel[k] && !curvature[k]) return;
    const mine = edgesOfMesh(inst.mesh);
    laid[inst.mesh] = mine;
    if (mine.edges.length === 0) return;
    const others = isOpen(inst.mesh, mine) ? together(k) : [];
    const key = `${inst.mesh}|${others.join()}`;
    let place = made.get(key);
    if (!place) {
      let root = treeAt.get(inst.mesh);
      if (root === undefined) {
        treeAt.set(inst.mesh, (root = nodeCount));
        trees.push(mine.nodes);
        nodeCount += mine.nodes.byteLength / 32;
      }
      made.set(key, (place = [root, edgeCount]));
      records.push(edgeRecords(meshes[inst.mesh], mine, others.map((m) => ({ mesh: meshes[m], edges: edgesOfMesh(m) }))));
      edgeCount += mine.edges.length;
    }
    edgesOf.set(place, k * 2);
  });
  const laying = layGeometry(s, laid);
  const { lo, hi } = laying;
  // N5: with nothing that stays (a part alone, turning), the BVH of the rest is one degenerate triangle no ray hits.
  const hollow = laying.count === 0;
  const raw = hollow ? new Float32Array(TRI_FLOATS) : laying.raw;
  const count = hollow ? 1 : laying.count;
  const bvh = buildBvh(raw, TRI_FLOATS, count);
  const own = bvh.nodes.byteLength / 32;
  const nodes = new Uint8Array(bvh.nodes.byteLength + nodeCount * 32);
  nodes.set(new Uint8Array(bvh.nodes));
  let o = bvh.nodes.byteLength;
  for (const t of trees) {
    nodes.set(new Uint8Array(t), o);
    o += t.byteLength;
  }
  instances.forEach((inst, k) => {
    if ((bevel[k] || curvature[k]) && (laid[inst.mesh]?.edges.length ?? 0) > 0) edgesOf[k * 2] += own;
  });
  // G5: the texture coordinates go after the edges (an empty buffer cannot be bound).
  let place = Math.max(1, edgeCount) * EDGE_VEC4;
  const uvsOf = Float32Array.from(meshes, (m, i) => {
    if (!s.uvs[i]) return -1;
    const own = place;
    place += Math.floor(m.indices.length / 3) * 3;
    return own;
  });
  // G7: then the bends of the meshes a program reads them of.
  const bendsOf = new Float32Array(meshes.length * 3);
  const bent = meshes.map((m, i) => {
    if (!s.bends[i]) return null;
    let b = keptBends.get(i);
    if (!b) keptBends.set(i, (b = extractBends(m, insideOut(m))));
    if (b.bends.length === 0) return null;
    bendsOf.set([place, place + b.nodes.length / 4, place + (b.nodes.length + b.bends.length) / 4], i * 3);
    place += (b.nodes.length + b.bends.length) / 4 + Math.ceil(b.own.length / 4);
    return b;
  });
  const edges = new Float32Array(place * 4);
  bent.forEach((b, i) => {
    if (!b) return;
    edges.set(b.nodes, bendsOf[i * 3] * 4);
    edges.set(b.bends, bendsOf[i * 3 + 1] * 4);
    edges.set(b.own, bendsOf[i * 3 + 2] * 4);
  });
  meshes.forEach((m, i) => {
    if (uvsOf[i] < 0) return;
    const count = m.positions.length / 3;
    const sets = [m.uvs, m.uvs2].map((u) => (u && u.length === count * 2 ? u : null));
    for (let k = 0; k < Math.floor(m.indices.length / 3) * 3; k++) {
      const v = m.indices[k];
      sets.forEach((u, set) => u && edges.set([u[v * 2], u[v * 2 + 1]], (uvsOf[i] + k) * 4 + set * 2));
    }
  });
  o = 0;
  for (const r of records) {
    edges.set(r, o);
    o += r.length;
  }
  // N5: each part that moves has a BVH of its own over its triangles in its own space, after the static one and the edges' (its inner nodes' children and its leaves' triangles are numbered from where it lies), and the box it sweeps is in the scene's bounds.
  const still = inOrder(raw, TRI_FLOATS, bvh);
  const moving: PackedGeometry['moving'] = [];
  const lo0: V3 = [Infinity, Infinity, Infinity];
  const hi0: V3 = [-Infinity, -Infinity, -Infinity];
  const trees2: Uint8Array[] = [];
  const tris2: Float32Array[] = [];
  let nodeAt = nodes.byteLength / 32;
  let triAt = still.length / TRI_FLOATS;
  s.moving.forEach((close, k) => {
    if (!close) return;
    const inst = instances[k];
    const part = layGeometry(s, laid, [k], true);
    const b = buildBvh(part.raw, TRI_FLOATS, part.count);
    const copy = new Uint8Array(b.nodes.byteLength);
    copy.set(new Uint8Array(b.nodes));
    const u = new Uint32Array(copy.buffer);
    for (let i = 0; i < copy.byteLength / 32; i++) u[i * 8 + 3] += u[i * 8 + 7] > 0 ? triAt : nodeAt;
    moving.push({ instance: k, root: nodeAt, first: triAt, end: triAt + part.count });
    trees2.push(copy);
    tris2.push(inOrder(part.raw, TRI_FLOATS, b));
    nodeAt += copy.byteLength / 32;
    triAt += part.count;
    // The scene's bounds hold the part wherever it goes.
    const mesh = s.meshes[inst.mesh];
    const a = [Infinity, Infinity, Infinity];
    const z = [-Infinity, -Infinity, -Infinity];
    for (let v = 0; v + 2 < mesh.positions.length; v += 3) for (let c = 0; c < 3; c++) {
      a[c] = Math.min(a[c], mesh.positions[v + c]);
      z[c] = Math.max(z[c], mesh.positions[v + c]);
    }
    const box = sweptBox(splitMotion(inst.transform, close), a, z);
    for (let c = 0; c < 3; c++) {
      lo[c] = Math.min(lo[c], box.lo[c]);
      hi[c] = Math.max(hi[c], box.hi[c]);
    }
  });
  // S1: the instances of the scattered sets. A BVH for each mesh they are of, once, in the mesh's own space, and a BVH over the instances' boxes (the top level): a leaf's items are records in `tris` that hold the box, the instance's record, the mesh's root and the world-to-mesh transform (wgsl.ts `walkInstances`).
  const hull = new Map<number, { lo: V3; hi: V3 } | null>();
  const roots = new Map<number, number>();
  const flat: number[] = [];
  instances.forEach((inst, k) => {
    if (!s.instanced[k] || s.moving[k]) return;
    const mesh = s.meshes[inst.mesh];
    if (!mesh || mesh.indices.length < 3) return;
    const t = inst.transform;
    const rows = rowsOf(t);
    const det = dot(rows[0], cross(rows[1], rows[2]));
    if (!(Math.abs(det) > 0) || !Number.isFinite(det)) return;
    let box = hull.get(inst.mesh);
    if (box === undefined) {
      const a: V3 = [Infinity, Infinity, Infinity];
      const z: V3 = [-Infinity, -Infinity, -Infinity];
      for (let v = 0; v + 2 < mesh.positions.length; v += 3) for (let c = 0; c < 3; c++) {
        a[c] = Math.min(a[c], mesh.positions[v + c]);
        z[c] = Math.max(z[c], mesh.positions[v + c]);
      }
      hull.set(inst.mesh, (box = Number.isFinite(a[0]) ? { lo: a, hi: z } : null));
    }
    if (!box) return;
    let root = roots.get(inst.mesh);
    if (root === undefined) {
      const part = layGeometry(s, laid, [k], true);
      // The records of the mesh's triangles name the floor's (record 0, never hidden): the copy's own record is read from its place in the top level (wgsl.ts `walkInstances`, `instTri`).
      for (let o = 3; o < part.raw.length; o += TRI_FLOATS) part.raw[o] = 0;
      const b = buildBvh(part.raw, TRI_FLOATS, part.count);
      const copy = new Uint8Array(b.nodes.byteLength);
      copy.set(new Uint8Array(b.nodes));
      const u = new Uint32Array(copy.buffer);
      for (let i = 0; i < copy.byteLength / 32; i++) u[i * 8 + 3] += u[i * 8 + 7] > 0 ? triAt : nodeAt;
      roots.set(inst.mesh, (root = nodeAt));
      trees2.push(copy);
      tris2.push(inOrder(part.raw, TRI_FLOATS, b));
      nodeAt += copy.byteLength / 32;
      triAt += part.count;
    }
    // The world box, padded like the engine's (geometry/mod.rs `instance_bounds`), and the inverse of the transform (the rows of the world-to-mesh matrix).
    const lo: V3 = [Infinity, Infinity, Infinity];
    const hi: V3 = [-Infinity, -Infinity, -Infinity];
    for (let c = 0; c < 8; c++) {
      const p = [c & 1 ? box.hi[0] : box.lo[0], c & 2 ? box.hi[1] : box.lo[1], c & 4 ? box.hi[2] : box.lo[2]];
      for (let a = 0; a < 3; a++) {
        const q = Math.fround(t[a * 4] * p[0] + t[a * 4 + 1] * p[1] + t[a * 4 + 2] * p[2] + t[a * 4 + 3]);
        lo[a] = Math.min(lo[a], q);
        hi[a] = Math.max(hi[a], q);
      }
    }
    const pad = Math.max(...lo.map(Math.abs), ...hi.map(Math.abs)) * 1e-5;
    for (let a = 0; a < 3; a++) {
      lo[a] = Math.fround(lo[a] - pad);
      hi[a] = Math.fround(hi[a] + pad);
    }
    const co = [cross(rows[1], rows[2]), cross(rows[2], rows[0]), cross(rows[0], rows[1])];
    // The inverse of the 3 x 3 block has the cofactors as its columns; the translation goes through it.
    const inv = [0, 1, 2].map((r) => [co[0][r] / det, co[1][r] / det, co[2][r] / det]);
    const tr = [0, 1, 2].map((r) => -(inv[r][0] * t[3] + inv[r][1] * t[7] + inv[r][2] * t[11]));
    flat.push(lo[0], lo[1], lo[2], FIRST_RECORD + k, hi[0], hi[1], hi[2], root, lo[0], lo[1], lo[2], 0, ...inv[0], tr[0], ...inv[1], tr[1], ...inv[2], tr[2]);
    for (let a = 0; a < 3; a++) {
      lo0[a] = Math.min(lo0[a], lo[a]);
      hi0[a] = Math.max(hi0[a], hi[a]);
    }
  });
  let tlas = 0;
  if (flat.length > 0) {
    const raw = Float32Array.from(flat);
    const count = raw.length / TRI_FLOATS;
    const b = buildBvh(raw, TRI_FLOATS, count);
    const copy = new Uint8Array(b.nodes.byteLength);
    copy.set(new Uint8Array(b.nodes));
    const u = new Uint32Array(copy.buffer);
    for (let i = 0; i < copy.byteLength / 32; i++) u[i * 8 + 3] += u[i * 8 + 7] > 0 ? triAt : nodeAt;
    tlas = nodeAt;
    trees2.push(copy);
    tris2.push(inOrder(raw, TRI_FLOATS, b));
    nodeAt += copy.byteLength / 32;
    triAt += count;
    for (let a = 0; a < 3; a++) {
      lo[a] = Math.min(lo[a], lo0[a]);
      hi[a] = Math.max(hi[a], hi0[a]);
    }
  }
  let allNodes = nodes;
  let allTris = still;
  if (trees2.length > 0) {
    allNodes = new Uint8Array(nodeAt * 32);
    allNodes.set(nodes);
    let at = nodes.byteLength;
    for (const t of trees2) {
      allNodes.set(t, at);
      at += t.byteLength;
    }
    allTris = new Float32Array(triAt * TRI_FLOATS);
    allTris.set(still);
    let ta = still.length;
    for (const t of tris2) {
      allTris.set(t, ta);
      ta += t.length;
    }
  }
  return { triangles: hollow ? 0 : count, nodes: allNodes.buffer, tris: allTris, edges, edgesOf, uvsOf, bendsOf, lo, hi, moving, tlas };
}

/** Whether the scene's environment is an image (an HDRI that is there, or the sky): `packScene` is then given it. */
export const hasEnvMap = (s: GpuScene): boolean => s.environment.kind === ENV_SKY || hdriOf(s) !== null;

/** From the picture to the background image (integrator/mod.rs `Backplate::lookup`): u × [0] + [1], v × [2] + [3]. */
function platePlacing(s: GpuScene, plate: { width: number; height: number }): number[] {
  const [u0, v0, u1, v1] = s.environment.backplateRect;
  const [x0, y0, x1, y1] = u1 > u0 && v1 > v0 ? [u0, v0, u1, v1] : [0, 0, 1, 1];
  const frame = ((x1 - x0) * s.render.width) / ((y1 - y0) * s.render.height);
  const ratio = frame / (plate.width / plate.height);
  const fit = s.environment.backplateFit;
  // Below 1: the image is wider than the frame.
  const ku = fit === BACKPLATE_STRETCH || ratio < 1 === (fit === BACKPLATE_FIT) ? 1 : ratio;
  const kv = fit === BACKPLATE_STRETCH || ratio < 1 !== (fit === BACKPLATE_FIT) ? 1 : 1 / ratio;
  return [ku / (x1 - x0), 0.5 - ku * (x0 / (x1 - x0) + 0.5), kv / (y1 - y0), 0.5 - kv * (y0 / (y1 - y0) + 0.5)];
}

/** The rest of a scene without gaps, over its parts; `map`: its environment's image when it has one (`hasEnvMap`), null when that is black; `clearTables`: the clear lobe's energy when it has glass (`hasGlass`). */
export function packScene(s: GpuScene, geometry: Pick<PackedGeometry, 'lo' | 'hi' | 'edgesOf' | 'uvsOf' | 'bendsOf' | 'moving' | 'tlas'>, map?: EnvMap | null, clearTables?: Float32Array): PackedScene {
  const { lo, hi, edgesOf, uvsOf, bendsOf } = geometry;
  const images = imagesOf(s);
  const programs = programsFor(s);
  const lightsAt = (FIRST_RECORD + instancesOf(s).length) * SURFACE_VEC4;
  // G13: the spheres the photons are aimed at (the parts that focus light), if the scene renders caustics.
  const spheres = hasCaustics(s) ? causticSpheres(instancesOf(s).filter((i) => casts(s, i.materialId)).map((i) => ({ positions: s.meshes[i.mesh].positions, transform: i.transform }))) : null;
  const l = lightsOf(s, lo, hi, map, lightsAt, programs, spheres);
  // G9: the records of the solids, when the scene has a medium or nests, after the lights.
  const usedMaterials = new Set(instancesOf(s).map((i) => i.materialId));
  const solids = mediumRecords(s, usedMaterials);
  const solidsAt = lightsAt + l.records.length / 4;
  // G5: a block for each material whose numbers are needed at a point: one with images, an opacity or (G6) a clear part.
  const blocks: number[] = [];
  const blocksAt = solidsAt + solids.records.length / 4;
  // G12: a material the effects change at a point (a particle's tint, the weather's layers) has its numbers at hand too.
  const fxPlan = s.fxPlan;
  const changed = new Set<number>(fxPlan?.sets.map((p) => instancesOf(s)[p.instance].materialId));
  const weatherParts = (s.wetParts ?? []) as unknown as WetPart[];
  for (const w of weatherParts) {
    const inst = instancesOf(s)[w.instance];
    if (inst) changed.add(inst.materialId);
  }
  const blockOf = s.materials.map((m, i) => {
    if (!usesImages(m.textures, images) && !(m.kind !== MATERIAL_EMISSIVE && m.opacity < 1) && !isClear(m, images) && !programs[i] && !patternOf(s, i, programs) && !changed.has(i)) return 0;
    const own = blocksAt + blocks.length / 4;
    const absorption = m.absorptionMm ?? 0;
    // A medium that scatters has the absorption in its own coefficients (integrator/mod.rs: `medium::of(m).map_or_else(|| medium_of(m), |_| None)`).
    const solid = isClear(m, images) && m.metallic < 1 && !isThin(m) && absorption > 0 && !mediumOf(m);
    const abbe = m.abbe ?? 0;
    blocks.push(
      ...materialBlock(m, m.kind === MATERIAL_EMISSIVE, radianceOf(m), images, {
        sigma: v3(m.baseColor).map((c) => (solid ? -Math.log(clamp(c, 1e-4, 1)) / absorption : 0)),
        thin: isThin(m),
        glass: m.kind === MATERIAL_GLASS,
        abbe: abbe > 0 && Number.isFinite(abbe) ? abbe : 0,
        absorbs: absorption > 0,
        medium: solids.of[i] >= 0 ? solidsAt + solids.of[i] : 0,
      }),
    );
    return own;
  });
  // G7: the programs of the materials some part wears, after the blocks.
  const laidPrograms: number[] = [];
  const programAt = programs.map((p, i) => {
    if (!p || !usedMaterials.has(i)) return 0;
    const own = blocksAt + blocks.length / 4 + laidPrograms.length / 4;
    laidPrograms.push(...programBlock(p, (k) => !!images[k]));
    return own;
  });
  // G8: the numbers of each material's own pattern, then each part's placements.
  const laidPatterns: number[] = [];
  const patternsAt = () => blocksAt + blocks.length / 4 + laidPrograms.length / 4 + laidPatterns.length / 4;
  const numbersAt = s.materials.map((_, i) => {
    const p = usedMaterials.has(i) ? patternOf(s, i, programs) : null;
    if (!p) return 0;
    const own = patternsAt();
    const numbers = patternNumbers(p);
    while (numbers.length % 4 !== 0) numbers.push(0);
    laidPatterns.push(...numbers);
    return own;
  });
  let patterned = false;
  let woven = false;
  const filmed = s.materials.some((m) => sanitizeFilm(m.film) !== null);
  let glass = false;
  let passable = false;
  let textures = false;
  let seeThrough = false;
  const surfaces: number[] = [...lambertRecord(s.floor.color), ...lambertRecord([1, 1, 1])];
  let emits = false;
  let hidden = false;
  // G12: what lies in the tail of the surfaces (the section's numbers, the parts' and the floor's weather), by place from its start.
  const tail = new Words();
  const sectionPlaneOf = s.section ? sectionPlane(s.section as { normal: readonly number[]; distance: number }) : null;
  const sectionBoxes: SectionBox[] = [];
  const patches: { record: number; rel: number }[] = [];
  let weather = false;
  const middles = new Map<number, V3>();
  const middleOf = (mesh: number): V3 => {
    let mid = middles.get(mesh);
    if (!mid) {
      const { positions } = s.meshes[mesh];
      const a: V3 = [Infinity, Infinity, Infinity];
      const b: V3 = [-Infinity, -Infinity, -Infinity];
      for (let i = 0; i < positions.length; i++) {
        a[i % 3] = Math.min(a[i % 3], positions[i]);
        b[i % 3] = Math.max(b[i % 3], positions[i]);
      }
      middles.set(mesh, (mid = add(a, b).map((v) => v / 2) as V3));
    }
    return mid;
  };
  // N5: the place of each part among those that move, plus 1 (the shader finds its poses by it).
  const closing = movingOf(s);
  const movers = geometry.moving.filter((m) => closing.has(m.instance));
  const moverOf = new Map(movers.map((m, i) => [m.instance, i + 1]));
  instancesOf(s).forEach((inst, k) => {
    const m = s.materials[inst.materialId];
    let axes: Axes | null = null;
    if (m.anisotropy > 0) {
      // The brushing turns about the part's own axis, through the middle of its mesh.
      const rows = rowsOf(inst.transform);
      const mid = middleOf(inst.mesh);
      axes = { centre: rows.map((r, k) => dot(r, mid) + inst.transform[k * 4 + 3]), axis: unit(rows.map((r) => r[2])), x: unit(rows.map((r) => r[0])) };
    }
    const record = surfaceRecord(m, axes);
    const program = programs[inst.materialId];
    // G3: the bevel: its radius, its edges, and the ways into the mesh's space and back. G7: a program's constant weight scales it.
    const radius = bevelRadius(m, inst.transform) * (program?.bevel ?? 1);
    const block = blockOf[inst.materialId];
    if ((radius > 0 && edgesOf[k * 2] > 0) || block > 0) {
      const t = inst.transform;
      const rows = rowsOf(t);
      const co = [cross(rows[1], rows[2]), cross(rows[2], rows[0]), cross(rows[0], rows[1])];
      const det = dot(rows[0], co[0]);
      const back = [0, 1, 2].map((a) => [co[0][a] / det, co[1][a] / det, co[2][a] / det] as V3);
      const move: V3 = [t[3], t[7], t[11]];
      const bevel = [edgesOf[k * 2] > 0 ? radius : 0, edgesOf[k * 2], edgesOf[k * 2 + 1], det < 0 ? -1 : 1, ...rows.flatMap((r, a) => [...r, move[a]]), ...back.flatMap((r) => [...r, -dot(r, move)])];
      if (bevel.every(Number.isFinite)) record.splice(48, 28, ...bevel);
    }
    if (m.kind === MATERIAL_EMISSIVE) {
      emits = true;
      record.splice(76, 4, ...radianceOf(m), l.emitters.get(k) ?? UNSAMPLED);
    }
    // G14 (K8): what the material emits is the light of its group, an emitter's or an image's or a program's.
    record[100] = s.lightGroups?.materials[inst.materialId] ?? 0;
    record[101] = moverOf.get(k) ?? 0;
    // G20: what it does to the rays of the denoiser's guides; a set of particles is the end of any chain.
    record[102] = fxPlan?.sets.some((p) => p.instance === k) ? 0 : deltaOf(m);
    if (block > 0) {
      // Light goes through it without turning where it is not all there.
      // G12 (integrator `passable`): the drops' caps are crossed straight by shadow rays, so are small clear particles that cast shadows; a set with a disc is a thin wall.
      const fxSet = fxPlan?.sets.find((p) => p.instance === k)?.set;
      const caps = (inst.flags & INSTANCE_CAPS) !== 0;
      const thin = isThin(m) || !!fxSet?.hasDiscs;
      const through =
        caps ||
        (m.kind !== MATERIAL_EMISSIVE && (m.opacity < 1 || hasAlpha(m.textures, images) || !!program?.seeThrough || (!!fxSet?.clear && (fxSet.flags & 4) !== 0) || (thin && m.transmission > 0 && (m.kind === MATERIAL_GLASS || m.metallic < 1))));
      // The shadow rays run the program of whatever they cross (integrator `straight_through`): a cut-out, a thin wall.
      seeThrough ||= through && !!program;
      glass ||= isClear(m, images) || !!program?.transmits;
      passable ||= through;
      textures ||= usesImages(m.textures, images);
      record[43] = through ? 1 : 0;
      record[47] = block;
      record[80] = uvsOf[inst.mesh];
      const rows = rowsOf(inst.transform);
      const det = dot(rows[0], cross(rows[1], rows[2]));
      record[81] = det < 0 !== insideOut(s.meshes[inst.mesh]) ? -1 : 1;
      if (program) {
        const mesh = s.meshes[inst.mesh];
        const count = mesh.positions.length / 3;
        const has = (u: ArrayLike<number> | undefined) => !!u && u.length === count * 2;
        record[82] = programAt[inst.materialId];
        record[83] = uvsOf[inst.mesh] < 0 || !has(mesh.uvs) ? 0 : has(mesh.uvs2) ? 2 : 1;
        // bevel.rs `instance_scale`: the radii of a program are the part's own millimetres.
        const scale = Math.cbrt(Math.abs(det));
        record.splice(84, 4, ...bendsOf.subarray(inst.mesh * 3, inst.mesh * 3 + 3), scale > 0 && Number.isFinite(scale) ? scale : 1);
      }
      // G8: where its patterns lie on this part: its material's own, or those of its program's Wood and Fabric instructions.
      const own = patternOf(s, inst.materialId, programs);
      const placements: number[][] = [];
      if (own) {
        const placed = placePattern(s.meshes[inst.mesh], inst.transform, own.kind, patternNumbers(own));
        if (placed) {
          placements.push(placementRecord(-1, own.kind, placed));
          if (own.kind === PATTERN_WOVEN) woven = true;
        }
      }
      for (const { k, kind } of program?.patterns ?? []) {
        const placed = placePattern(s.meshes[inst.mesh], inst.transform, kind, program!.decoded.program.consts, k);
        if (placed) placements.push(placementRecord(k, kind, placed));
      }
      if (placements.length > 0) {
        patterned = true;
        record[88] = patternsAt();
        if (own) record.splice(89, 2, numbersAt[inst.materialId], own.kind);
        laidPatterns.push(placements.length, 0, 0, 0, ...placements.flat());
      }
    }
    // G10: hidden to the camera: what only a camera ray (a straight one from it) does not hit.
    if ((inst.flags & INSTANCE_NO_CAMERA) !== 0) {
      record[91] = 1;
      hidden = true;
    }
    // G12: the section view's flags (exempt from the cut, how it caps, the way the winding turns), the set of particles it stands for, its weather.
    {
      const rows = rowsOf(inst.transform);
      const exempt = (inst.flags & INSTANCE_NO_SECTION) !== 0;
      const code = sectionPlaneOf && !exempt && (s.section as { cap?: boolean }).cap ? (s.fx?.caps[k] ?? 0) : 0;
      const set = fxPlan?.sets.find((p) => p.instance === k)?.set;
      record[92] = (exempt ? 1 : 0) | (code << 1) | ((inst.flags & INSTANCE_CAPS) !== 0 ? 8 : 0) | (set ? 16 : 0) | (dot(rows[0], cross(rows[1], rows[2])) < 0 ? 32 : 0);
      if (sectionPlaneOf && (exempt || code > 0) && s.meshes[inst.mesh].indices.length > 0) {
        const box = instanceBox(s.meshes[inst.mesh].positions, inst.transform);
        if (box) sectionBoxes.push({ box, exempt: exempt ? FIRST_RECORD + k : -1 });
      }
      if (set) {
        record[93] = (set.flags & 7) | (set.clear ? 8 : 0) | (set.widened ? 16 : 0) | (set.hasDiscs ? 32 : 0) | (set.forward ? 64 : 0) | (set.tinted ? 128 : 0);
        record[95] = set.tip;
        record[96] = set.forwardShare;
        record[97] = set.forwardG;
      }
      const part = weatherParts.find((p) => p.instance === k);
      if (part) {
        const rel = packPart(tail, part);
        if (rel >= 0) {
          weather = true;
          patches.push({ record: surfaces.length + 94, rel });
          record[98] = Math.fround(Math.min(1, Math.max(0, part.porosity)));
        }
      }
      if ((inst.flags & INSTANCE_CAPS) !== 0 || fxPlan?.motes === k) weather = true;
    }
    // G13: a part that focuses light (the photons cross it; any other surface stores them).
    if (spheres && casts(s, inst.materialId)) record[99] = 1;
    surfaces.push(...record);
  });
  // G12: the section's numbers and the floor's weather, after the parts'.
  const sectionAt = sectionPlaneOf ? tail.at : -1;
  if (sectionPlaneOf) packSection(tail, sectionPlaneOf, !!(s.section as { cap?: boolean }).cap, sectionBoxes);
  const floorRel = s.wetFloor ? packFloor(tail, s.wetFloor as unknown as WetFloor) : -1;
  // N5: the poses of the parts that move, after the floor's weather: per part its BVH and triangles, then the two ends of its motion (motion.ts).
  const motionRel = tail.at;
  for (const m of movers) tail.floats(m.root, m.first, m.end, 0, ...moveRecord(splitMotion(instancesOf(s)[m.instance].transform, closing.get(m.instance)!)));

  // Camera (scene/mod.rs `generate_ray`).
  const c = s.camera;
  let forward = unit(add(c.target, c.position, -1));
  if (dot(forward, forward) === 0) forward = [0, 1, 0];
  let right = unit(cross(forward, c.up));
  if (dot(right, right) < 0.5) right = unit(cross(forward, Math.abs(forward[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0]));
  const up = cross(right, forward);
  const { width, height } = s.render;
  const aspect = width / height;
  const sensorW = aspect >= 1 ? c.sensorMm : c.sensorMm * aspect;
  const sensorH = aspect >= 1 ? c.sensorMm / aspect : c.sensorMm;
  // K3: a panorama ignores the orthographic flag, the focal length, the sensor and the aperture (`Camera::panoramic`).
  const pano = panoramic(c);
  const ortho = c.ortho && !pano;
  const lens = !ortho && !pano && c.fstop > 0 && c.focusDist > 0 ? c.focalMm / c.fstop / 2 : 0;
  const fovX = (pano ? (c.fovXDeg ?? 360) : 0) * RAD_F32;
  const depth = s.render.maxDepth === 0 ? DEFAULT_DEPTH : s.render.maxDepth;
  // E14: the specular budget of a path (0: the single counter of before).
  const glassDepth = Math.min(1024, Math.max(0, Math.floor(s.render.glassDepth ?? 0)));
  const plate = plateOf(s);
  // As the engine: a background image that is not there is the colour, a mode it does not know the environment.
  const mode = s.environment.backgroundMode;
  const background = mode === BACKGROUND_BACKPLATE ? (plate ? mode : BACKGROUND_COLOR) : mode === BACKGROUND_COLOR || mode === BACKGROUND_TRANSPARENT ? mode : 0;
  const placing = envPlacing(s);
  // CameraCone (texture/shade.rs): a panorama's pixel is its field of view over the width, as an angle, with a focal length of 1.
  // G12: the tail starts where the others end.
  const headLen = surfaces.length + l.records.length + solids.records.length + blocks.length + laidPrograms.length + laidPatterns.length;
  const tailStart = headLen / 4;
  for (const p of patches) surfaces[p.record] = tailStart + p.rel;
  const cameraClose = s.motion?.cameraClose ?? null;
  const pixel = pano ? fovX / width : ortho ? c.orthoWidth / width : c.sensorMm / Math.max(width, height);
  const block = c.gpu ?? new Float32Array(0);
  const footprint = fxPlan?.sets[0]?.set;
  const blockAt = FIXED_TABLES.length + (map?.table.length ?? 0);
  const parts = block.length > 0 ? block[1] : 0;
  // G13: the numbers of the photon pass, after everything else in the tables, and the size of the pass.
  let caustics: PackedScene['caustics'] = null;
  let causBlock: number[] | null = null;
  if (spheres && l.photons.length > 0) {
    const radii = radiusTable(firstRadius(s.render.causticRadius ?? 0, pixelFootprint(c, width, height)));
    const centre = [0, 1, 2].map((i) => (lo[i] + hi[i]) / 2);
    const extent = Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]);
    const bounded = lo.every(Number.isFinite) && hi.every(Number.isFinite);
    causBlock = causticBlock(spheres, l.photons, bounded ? { centre, radius: Math.max(0.5 * extent, 1e-3) } : { centre: [0, 0, 0], radius: 1 }, Math.max(0, depth - 1), radii);
    if (causBlock) {
      const photons = Math.floor(s.render.causticPhotons);
      caustics = { photons, buckets: Math.min(1 << 24, 2 ** Math.ceil(Math.log2(Math.max(2, photons * 2)))) };
    }
  }
  const causAt = FIXED_TABLES.length + (map?.table.length ?? 0) + block.length + (glass ? (clearTables?.length ?? 0) : 0);
  // S5: the ambient volumes' numbers after everything else in the tables.
  const volumes = volumeBlock(s);
  const volumeCount = volumeEntries(s);
  const volAt = causAt + (causBlock?.length ?? 0);
  // W1: the pins' numbers after the volumes'.
  const pinsAt = volAt + volumes.length;
  const pinTable = l.pins?.table ?? new Float32Array(0);
  // S8: the strands' numbers after the pins', at a multiple of 16 floats (the shader finds them by a number of those).
  const laidStrands = s.strandPlan && s.strands ? layStrands(s.strands, s.strandPlan.instances.map((i) => FIRST_RECORD + i)) : null;
  const strandAt = Math.ceil((pinsAt + pinTable.length) / 16) * 16;
  // G16: the portals' frames and tables after everything else (K4: none for a black environment).
  const portAt = laidStrands ? strandAt + laidStrands.block.length : pinsAt + pinTable.length;
  const portals = l.envWeight > 0 ? packPortals(s.portals, skyLuminance(l.env.slice(0, 3), map ?? null, placing, l.pins)) : null;
  const uniforms = new Float32Array([
    ...v3(c.position), lens,
    ...forward, ortho ? 1 : 0,
    ...right, ortho ? c.orthoWidth : sensorW,
    ...up, ortho ? c.orthoWidth / aspect : sensorH,
    c.focalMm, c.focusDist, c.exterior ?? 1, s.render.pixelFilter,
    ...l.env,
    ...v3(s.environment.backgroundColor).map((v) => Math.max(0, v)), background,
    s.floor.mode, s.floor.z, depth, s.render.clampIndirect,
    l.count, l.envWeight, width, height,
    // S1: the root of the BVH over the scattered instances in the nodes (0: none), after the environment image's placing.
    placing.scale, Math.sin(placing.rotationDeg * DEG), Math.cos(placing.rotationDeg * DEG), geometry.tlas,
    map?.columns ?? 0, map?.rows ?? 0, FIXED_TABLES.length, blockAt + block.length,
    ...(plate ? platePlacing(s, plate) : [1, 0, 1, 0]),
    plate?.width ?? 0, plate?.height ?? 0, s.environment.backplateFit === BACKPLATE_FIT ? 1 : 0, 0,
    // CameraCone (texture/shade.rs), a quarter of a pixel.
    pixel, ortho ? 0 : (FOOTPRINT_SCALE * pixel) / (pano ? 1 : Math.max(1e-3, c.focalMm)), ortho ? FOOTPRINT_SCALE * pixel : 0, lightsAt,
    // G11: the panorama's projection and fields of view, and where the camera's block starts (0: none).
    pano ? c.projection! : 0, fovX, pano ? (c.fovYDeg ?? 180) * RAD_F32 : 0, block.length > 0 ? blockAt : 0,
    // G12: the camera's footprint for the particles (where its rays start, the width of a pixel per unit of distance, and at any distance), then where the section's numbers and the floor's weather start in the surfaces (0: none).
    ...(footprint ? [...footprint.origin, footprint.perDistance, footprint.constant] : [0, 0, 0, 0, 0]),
    // G14: the light group of the environment.
    sectionAt >= 0 ? tailStart + sectionAt : 0, floorRel >= 0 ? tailStart + floorRel : 0, s.lightGroups?.environment ?? 0,
    // G13: where the photon pass's numbers start in the tables (0: no caustics), its photons, the buckets of the grid.
    // G14: and the light group of the background.
    caustics && causBlock ? causAt : 0, caustics?.photons ?? 0, caustics?.buckets ?? 0, s.lightGroups?.backdrop ?? 0,
    // N5: whether the camera moves, where the moving parts' poses start in the surfaces, how many, the first of their triangles; the camera when the shutter closes (its position, and where the moving triangles end), and its target and its up direction when it opens and when it closes.
    cameraClose ? 1 : 0, movers.length > 0 ? tailStart + motionRel : 0, movers.length, movers[0]?.first ?? 0,
    ...(cameraClose ? v3(cameraClose.position) : v3(c.position)), movers.length > 0 ? movers[movers.length - 1].end : 0,
    ...v3(c.target), 0, ...(cameraClose ? v3(cameraClose.target) : v3(c.target)), 0,
    ...v3(c.up), 0, ...(cameraClose ? v3(cameraClose.up) : v3(c.up)), 0,
    // S5: where the ambient volumes' numbers start in the tables (0: none), and how many; E14: the specular budget of a path (0: the single counter of before).
    volumes.length > 0 ? volAt : 0, volumeCount, glassDepth, 0,
    // S8: where the strands' numbers start in the tables, in units of 16 floats (0: none), the sets, and where the segments start in them (also in units of 16).
    laidStrands ? strandAt / 16 : 0, s.strands?.length ?? 0, laidStrands ? (strandAt + (s.strands?.length ?? 0) * SET_FLOATS) / 16 : 0, laidStrands?.segments ?? 0,
    // W1: where the pins' numbers start in the tables, how many, their share of the samples, and the mass of the environment without them (the ramp's own).
    l.pins ? pinsAt : 0, l.pins?.count ?? 0, l.pins?.share ?? 0, l.baseMass,
    // G16: where the portals start in the tables (0: none), how many, the share of the environment's samples drawn through them.
    portals ? portAt : 0, portals?.count ?? 0, portals ? PORTAL_SHARE : 0, 0,
  ]);
  if (glass && !clearTables) throw new Error('no tables of the clear lobe');
  const tables = new Float32Array(portAt + (portals?.table.length ?? 0));
  tables.set(FIXED_TABLES);
  if (map) tables.set(map.table, FIXED_TABLES.length);
  tables.set(block, blockAt);
  if (glass) tables.set(clearTables!, causAt - clearTables!.length);
  if (causBlock) tables.set(causBlock, causAt);
  tables.set(volumes, volAt);
  tables.set(pinTable, pinsAt);
  if (laidStrands) tables.set(laidStrands.block, strandAt);
  if (portals) tables.set(portals.table, portAt);
  return {
    width, height, surfaces: joined(Float32Array.from([surfaces, l.records, solids.records, blocks, laidPrograms, laidPatterns].flat()), tail), tables, uniforms, plate,
    features: { ENV_MAP: !!map, PLATE: plate !== null, EMIT: emits, LINKS: l.links, SHAPES: l.shapes, TEXTURES: textures, PASSABLE: passable, GLASS: glass, PROGRAMS: laidPrograms.length > 0, SEE_PROGRAMS: seeThrough, PATTERNS: patterned, WOVEN: woven, FILM: filmed, MEDIA: solids.media, NESTED: solids.nested, IES: l.ies, HIDDEN: hidden, PANORAMA: pano, LENS: (parts & 1) !== 0, PANE: (parts & 8) !== 0, SECTION: sectionAt >= 0, WEATHER: weather, FLOORWET: floorRel >= 0, CATCHER: s.floor.mode === 2, EFFECTS: !!fxPlan && fxPlan.sets.length > 0, CAUSTICS: !!caustics, MOTION: movers.length > 0 || !!cameraClose, INSTANCED: geometry.tlas > 0, VOLUMES: volumes.length > 0, STRANDS: !!laidStrands, PINS: !!l.pins, PORTALS: !!portals, GLASS_LOBE: glassDepth > 0, GLASS_BUDGET: glassDepth > 0, GLASS_CLAMP: glassDepth > 0, PASSES: false, SPLIT: false },
    caustics,
  };
}

/** S5: floats of one ambient volume in the tables (wgsl-volumes.ts). */
export const VOLUME_FLOATS = 16;

/** S6: the most smoke grids the shader walks (rt-core integrator/smoke.rs `MAX_GRIDS`). */
const MAX_GRID_ENTRIES = 2;

/** S5: the volumes of a scene the engine would use (`VolumeSet::new`: the active ones, at most four). */
function activeVolumes(s: Pick<GpuScene, 'volumes'>): NonNullable<GpuScene['volumes']> {
  const out: NonNullable<GpuScene['volumes']> = [];
  for (const v of s.volumes ?? []) {
    const finite = [...v.min, ...v.max, ...v.albedo, v.sigmaT, v.g, v.baseZ, v.height].every(Number.isFinite);
    const box = v.max[0] > v.min[0] && v.max[1] > v.min[1] && v.max[2] > v.min[2];
    if (!finite || !box || !(v.sigmaT > 0) || (v.kind !== 0 && !(v.kind === 1 && v.height > 0))) continue;
    if (out.length >= 4) break;
    out.push(v);
  }
  return out;
}

/** S6: a smoke grid as the shader reads it: its box and medium, its density (`(byte / 255)^2` of each voxel) and its majorant bricks. */
interface GridBlock {
  header: number[];
  density: Float32Array;
  majorant: Float32Array;
}

/** The largest density each brick's lookups can read: its voxels and one more on every side (rt-core `integrator::smoke` `brick_majorants`). */
export function brickMajorants(density: Float32Array, dims: readonly [number, number, number]): Float32Array {
  const b = dims.map((d) => Math.ceil(d / BRICK));
  const out = new Float32Array(b[0] * b[1] * b[2]);
  for (let bz = 0; bz < b[2]; bz++) {
    for (let by = 0; by < b[1]; by++) {
      for (let bx = 0; bx < b[0]; bx++) {
        let m = 0;
        for (let z = Math.max(0, bz * BRICK - 1); z <= Math.min(dims[2] - 1, (bz + 1) * BRICK); z++) {
          for (let y = Math.max(0, by * BRICK - 1); y <= Math.min(dims[1] - 1, (by + 1) * BRICK); y++) {
            for (let x = Math.max(0, bx * BRICK - 1); x <= Math.min(dims[0] - 1, (bx + 1) * BRICK); x++) m = Math.max(m, density[x + dims[0] * (y + dims[1] * z)]);
          }
        }
        out[bx + b[0] * (by + b[1] * bz)] = m;
      }
    }
  }
  return out;
}

/** The smoke grids the engine would use (`Grid::new`: finite, a positive extinction, a box with volume, a frame that decodes; at most two). */
function gridBlocks(s: Pick<GpuScene, 'smoke'>): GridBlock[] {
  const out: GridBlock[] = [];
  for (const g of s.smoke ?? []) {
    if (out.length >= MAX_GRID_ENTRIES) break;
    const finite = [...g.min, ...g.max, ...g.albedo, g.sigmaMax, g.g].every(Number.isFinite);
    const box = g.max[0] > g.min[0] && g.max[1] > g.min[1] && g.max[2] > g.min[2];
    if (!finite || !box || !(g.sigmaMax > 0)) continue;
    const un = unpackFrame(g.frame);
    if (!un) continue;
    const density = Float32Array.from(un.voxels, (v) => densityOf(v));
    const c = (x: number) => Math.min(1, Math.max(0, x));
    out.push({
      // The last number is where the density starts, from the start of the volumes' numbers: filled in by `volumeBlock`.
      header: [2, Math.min(0.9, Math.max(-0.9, g.g)), g.sigmaMax, un.dims[0], ...g.min, un.dims[1], ...g.max, un.dims[2], c(g.albedo[0]), c(g.albedo[1]), c(g.albedo[2]), 0],
      density,
      majorant: brickMajorants(density, un.dims),
    });
  }
  return out;
}

/** S6: how many volumes the shader loops over: the uniform and fog ones, then the grids. */
export function volumeEntries(s: Pick<GpuScene, 'volumes' | 'smoke'>): number {
  return activeVolumes(s).length + gridBlocks(s).length;
}

/**
 * S5: the ambient volumes' numbers for the shader (integrator/volume.rs `VolumeSet::new`: the active ones, at most four, the albedo and the
 * anisotropy clamped), 16 floats each: kind, g, extinction, the fog's floor; the box's minimum and the fog's scale height; its maximum; the albedo.
 * S6: then the baked smoke (integrator/smoke.rs: at most two), kind 2: g, the extinction of a density of 1, the grid's x size, the box's minimum, the y
 * size, its maximum, the z size, the albedo, and in the last float where its payload starts, from the start of these numbers; after the headers,
 * each grid's payload: the density of every voxel, then the majorant of every brick (x fastest).
 */
export function volumeBlock(s: Pick<GpuScene, 'volumes' | 'smoke'>): Float32Array {
  const out: number[] = [];
  for (const v of activeVolumes(s)) {
    const c = (x: number) => Math.min(1, Math.max(0, x));
    out.push(v.kind, Math.min(0.9, Math.max(-0.9, v.g)), v.sigmaT, v.baseZ, ...v.min, v.height, ...v.max, 0, c(v.albedo[0]), c(v.albedo[1]), c(v.albedo[2]), 0);
  }
  const grids = gridBlocks(s);
  if (grids.length === 0) return Float32Array.from(out);
  const heads = out.length + grids.length * VOLUME_FLOATS;
  let at = heads;
  for (const g of grids) {
    g.header[15] = at;
    out.push(...g.header);
    at += g.density.length + g.majorant.length;
  }
  const all = new Float32Array(at);
  all.set(out);
  at = heads;
  for (const g of grids) {
    all.set(g.density, at);
    at += g.density.length;
    all.set(g.majorant, at);
    at += g.majorant.length;
  }
  return all;
}

/** The head of the surfaces' buffer and its tail (G12), which starts on a vec4. */
function joined(head: Float32Array<ArrayBuffer>, tail: Words): Float32Array<ArrayBuffer> {
  if (tail.n === 0) return head;
  const out = new Float32Array(head.length + tail.n);
  out.set(head);
  out.set(tail.f.subarray(0, tail.n), head.length);
  return out;
}

const FOOTPRINT_SCALE = 0.25;
/** `fmath::DEG_TO_RAD`. */
const RAD_F32 = Math.fround(Math.PI / 180);

/** What every scene has of the tables; an environment image's distribution goes after it. */
const FIXED_TABLES = new Float32Array([...ALBEDO.map((v) => v / 65535), ...SCHLICK.map((v) => v / 65535), ...BLACKMAN_HARRIS_INV_CDF, ...ALBEDO_AVG, ...SCHLICK_AVG, ...NOISE_PERMUTATION, ...sobolTable()]);
/** G8: where the patterns' noise has its permutation in them (wgsl.ts). */
export const PERMUTATION_AT = 2368;
/** G15: where the Sobol points' direction numbers are in them (sobol.ts `sobolTable`, wgsl.ts `sobolBits`). */
export const SOBOL_AT = PERMUTATION_AT + 512;
