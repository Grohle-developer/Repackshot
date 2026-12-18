// RSB v1, the engine's binary scene (ARCHITECTURE §5.2), written from TypeScript.
//
// The byte layout and the meaning of every value are those of
// engine/crates/rt-core/src/scene/rsb.rs: `writeRsb` mirrors its reference
// writer (`Scene::to_rsb`) byte for byte, section order and defaults included
// (tests/rsb.test.ts compares against a file written by `rt --write-example`).
// `projectScene` maps a ProjectState onto it: the active camera, a mesh per
// distinct geometry, an instance per visible part, a material per material
// instance, the resolved rig, the environment (dome, sky, flat or HDRI, and the
// background image), the floor, the render settings and the ambient effects
// (S4a: one FXAM section of parameters per effect, with a material of its own
// after the parts' ones). Model space only (Z up, millimetres): no three.js here.

import { glassBouncesOf } from '../core/render';
import { fabricRecipe, PATN_PARAMS, seedOf, woodRecipe, wovenRecipe } from '../core/pattern-recipe';
import { WOVEN_DEFAULTS } from '../data/weaves';
import { coatingOf } from '../core/thin-film';
import { wirePins, type EnvPinWire } from '../core/env-pins';
import { playheadPose, posedMaterial, type Pose } from '../core/animation';
import { shutterPoses } from '../core/motion-blur';
import { partIsExempt, resolveSection } from '../core/section';
import { activeVolumes, effectFxam, engineParticleCap, fxamPayload, isAirEffect, type AmbientEffect, type FxamFields } from '../core/effects';
import { activeSmoke } from '../core/smoke';
import { visibleStrands } from '../core/strands';
import { pixelAngleOf, planFuzz, resolveFuzz, withFuzzBlend } from '../core/fuzz';
import { instanceFromPreset } from '../core/materials';
import type { EffectMaterial } from '../data/effects';
import { flattenGraph } from '../core/material-preview';
import { compileGraph, encodeProgram, OUTPUT_KEYS, withoutSurroundings, withSceneUp, type Program } from '../core/material-program';
import type { MaterialGraph } from '../core/material-graph';
import { drawnGraph, wearGraph, wearVariant } from '../core/wear-graph';
import { paintedState } from '../core/paint-graph';
import { activeCamera, cameraPosition, isPanoramic, outputFrameRect, SENSOR_MM, type CameraId, type CameraState } from '../core/camera';
import { exteriorOf, renderedCamera } from '../core/interior-camera';
import { panoramaFov, projectionCode } from '../core/panorama';
import type { CameraAspect } from '../core/aspect';
import { kelvinToRgb } from '../core/light-math';
import { iesBytesOf, iesProfileOf, iesSpot } from '../core/ies';
import { isSphereLike, lightFrame, SPOT_DEFAULTS, type LightInstance } from '../core/lighting';
import { fabricMeanColor, wovenMeanColor, type MaterialInstance } from '../core/materials';
import { mat4Compose, mat4Invert, mat4Multiply, normalize, transformDirection, type Mat4 } from '../core/math';
import { getMesh, type MeshData } from '../core/meshes';
import { poseRows, visibleScatters } from '../core/scatter';
import type { PassIds, PassInstance } from '../core/pass-ids';
import { groupIndexes, lightGroupsOf } from '../core/light-mix';
import { goboImageId, goboValues, hasLightShaping, profileValues } from '../core/light-shaping';
import { hasLightControl, lightWeights, litUnderSolo, type PartLink, type Solo } from '../core/light-links';
import { LIGHT_PASS_KEYS, passMask, type PassKey } from '../core/passes';
import { autoCaustics, causticsFields, isCaster, type CausticsMode, type CausticsQuality } from '../core/caustics';
import { areaLightFlux, EMIT_RADIANCE_PER_WATT, pointLightFlux, SUN_IRRADIANCE_PER_POWER } from '../core/photometry';
import { getImage, gradientPixels, GRADIENT_COLUMNS, GRADIENT_ROWS } from '../core/images';
import { labelFrame, slotMapping, TEXTURE_SLOTS, type MaterialTextures, type TextureSlotKey } from '../core/textures';
import { APERTURE_SIZE, combinePictures, getAperturePicture } from '../core/aperture';
import { filtersOf, frontGlassOf, glassFromScene, isNeutralOptics, OPTICS_NEUTRAL, type CameraOptics, type FrontGlass, type LensFilter } from '../core/optics';
import { windowSensor, type RegionWindow } from '../core/region';
import { paneAxes, recordedGlass, type GlassFrame, type PaneAxes } from '../core/wet';
import { coarseWeather, partWeather, recordedParts, ROUND_SHAPE } from '../core/wet-parts';
import { FLOOR_POROSITY } from '../data/wet-parts';
import { posedCloth } from '../core/cloth';
import { posedLiquidMesh, renderedPriority } from '../core/liquid';
import { FRONT_GLASS_FIXED } from '../data/front-glass';
import { resolvedFocusDistance } from '../core/focus';
import type { PupilProfile } from '../data/bokeh';
import { lensFilterType } from '../data/lens-filters';
import type { CoatingId, LensSurface } from '../data/lenses';
import { composeLens, tracedLensTilts, type ComposedLens, type TracedLens } from '../core/traced-lens';
import { polar, toWorldAzimuth } from '../core/light-math';
import { allParts, hiddenToCamera, partsUnder, localMatrix, worldMatrix, type NodeId, type SceneNode } from '../core/scene';
import { scenePortals } from '../core/portals';
import type { ProjectState } from '../core/store';
import { QUALITY_PRESETS } from '../data/quality';
import { DOME_FLOOR, DOME_HORIZON, DOME_ZENITH } from '../data/environment';

// ------------------------------------------------------------------ format

export const RSB_MAGIC = 'RSB1';
export const TAG_CAMR = 'CAMR';
export const TAG_MESH = 'MESH';
export const TAG_MATL = 'MATL';
export const TAG_PATN = 'PATN';
export const TAG_LGHT = 'LGHT';
export const TAG_ENVR = 'ENVR';
export const TAG_FLOR = 'FLOR';
export const TAG_RNDR = 'RNDR';
export const TAG_INST = 'INST';
/** S1: a scattered mesh: one mesh, many compact poses (rt-core `geometry::scatter`). */
export const TAG_SCAT = 'SCAT';
/** Bytes of a `SCAT` header (mesh, material, flags, count) and of each pose (position 3, quaternion 4, scale 3 floats). */
export const SCAT_HEADER_BYTES = 16;
export const SCAT_POSE_BYTES = 40;
export const TAG_BMAP = 'BMAP';
/** M2a (read by the engine from M2b): the texture images, decoded to 8-bit rows (ARCHITECTURE §5.2). */
export const TAG_IMGS = 'IMGS';
/**
 * M3b: a material's program (the compiled graph of a node material, core/material-program.ts `encodeProgram`, its
 * images as IMGS indices), for an engine that runs them (render/engine.ts `readsPrograms`). Written last.
 */
export const TAG_PROG = 'PROG';
/** O1: the camera's optics beyond the plain thin lens (optional, right after CAMR). */
export const TAG_LENS = 'LENS';
/** S4a: an ambient effect's parameters (rt_sim::params; the engine evaluates the particles). */
export const TAG_FXAM = 'FXAM';
/** Q1: the section view's plane (written after the FXAM sections; absent without a section). */
export const TAG_SECT = 'SECT';
/**
 * S7: the nested-dielectric priorities of the materials (`u32 count; u32 priority[count]`, written after SECT, only
 * when one is above 0, for an engine with bit 14: render/engine.ts `readsNested`).
 */
export const TAG_NEST = 'NEST';
/**
 * K2: the portals (INTERIORS.md §3.3): the rectangles of a room's windows the sun, the sky and the environment come in by
 * (`u32 count; count x (f32 corner[3]; f32 u[3]; f32 v[3])`, world millimetres, `u × v` pointing into the room), written
 * after LGRP and only when the scene has one: a scene without rooms is the bytes of before. An engine that does not know
 * it skips the section; K4 samples them.
 */
export const TAG_PORT = 'PORT';
/** Bytes of one portal of a `PORT` section. */
export const PORT_BYTES = 36;
const TAG_LGRP = 'LGRP';
const TAG_LLNK = 'LLNK';
const TAG_LMOD = 'LMOD';
/**
 * N5: the frame's motion (`u32 flags (bit 0: the camera moves); u32 count; [f32 position[3] target[3] up[3]]; (u32 instance; f32 transform[12])[count]`,
 * after LLNK, only when something moves): the poses when the shutter closes; CAMR and INST are the poses when it opens. An engine
 * of before skips it and draws the frame sharp (rt-core `scene::rsb`, `shutter`).
 */
export const TAG_MOTN = 'MOTN';
/** S5: an ambient volume (haze, light shafts, ground fog; rt-core `integrator::volume`). */
export const TAG_VOLM = 'VOLM';
/** Bytes of a `VOLM` payload. */
export const VOLM_BYTES = 60;
/** S6: a baked smoke or steam grid (`SMOK`; rt-core `integrator::smoke`). */
export const TAG_SMOK = 'SMOK';
/** Bytes of the head of a `SMOK` payload, before its packed frame. */
export const SMOK_HEAD_BYTES = 48;
/** S8: strands (`STRN`; rt-core `geometry::strands`). */
export const TAG_STRN = 'STRN';
/** Bytes of the head of a `STRN` payload, before the strands' point counts and points. */
export const STRN_HEAD_BYTES = 44;
/** Bytes of an instance of a `MOTN` section. */
export const MOTN_INSTANCE_BYTES = 52;
/** `LLNK`: the id of the studio floor in a link's list (rt-core `LINK_FLOOR`). */
export const LINK_FLOOR = 0xffffffff;
/**
 * M4: the edge tints of the metals (`u32 count; count x (u32 material; f32 edge[3])`, after the PATN sections, only for the materials that have
 * one). Such a material's `baseColor` is its reflectivity and the engine gives it Gulbrandsen's conductor Fresnel. An engine of
 * before skips the section and draws the metal with Schlick between its colour and white.
 */
export const TAG_MEDG = 'MEDG';
/** M7: the thin films of the materials. */
export const TAG_MFLM = 'MFLM';
/**
 * W1: the pins of the environment (`u32 count; count x (u32 shape; f32 az, el, size0, size1, feather, stops; f32 colour[3])`, 40 bytes
 * each, after ENVR, only when the environment has some). An engine of before skips the section and lights with the environment alone.
 */
export const TAG_ENVP = 'ENVP';
/** W1: the bytes of one pin of `ENVP`. */
export const ENVP_PIN_BYTES = 40;
/** `INST.flags` bit 1: the section view does not cut this instance (the studio, not the model). Written only with a section. */
export const INSTANCE_NO_SECTION = 2;
/** `INST.flags` bit 2 (K3): the camera does not see this instance; everything else does (rt-core `INSTANCE_NO_CAMERA`). */
export const INSTANCE_NO_CAMERA = 4;
/** `SECT.flags` bit 0: the cut solids are capped. */
export const SECTION_CAP = 1;
/** Bytes of a `SECT` payload: `u32 flags; f32 normal[3] distance`. */
export const SECT_BYTES = 20;
/**
 * L5: an IES photometric profile, the file's text (`u32 byte_len`, the bytes, zero padding to 4), once for each distinct profile
 * the IES lights use, after the LGHT sections; an LGHT of kind 5 names its profile by position among them.
 */
export const TAG_IESP = 'IESP';

/** `MATL.kind`. */
export const MATERIAL_PRINCIPLED = 0;
export const MATERIAL_GLASS = 1;
export const MATERIAL_EMISSIVE = 2;
/** `MATL.flags` bit 0: the emitter is also sampled as a light. */
export const MATERIAL_FLAG_LIGHT = 1;
/** `MATL.flags` bit 1: the clear part is a thin wall (straight transmission, no refraction). */
export const MATERIAL_FLAG_THIN = 2;
/** `LGHT.kind`. */
export const LIGHT_RECT = 0;
export const LIGHT_DISK = 1;
export const LIGHT_SUN = 2;
/** L4: a point light (a sphere of diameter `size_x`; 0 is a point) and a spot (the same, inside a cone). */
export const LIGHT_POINT = 3;
export const LIGHT_SPOT = 4;
/**
 * L5: an IES light: the point light of `power` watts and diameter `size_x` whose intensity follows the profile of the IESP
 * section named by the 80th byte of its LGHT (the light's `direction` is the profile's axis, `up` its horizontal angle 0).
 */
export const LIGHT_IES = 5;
/** `LGHT.flags`. */
export const LIGHT_FLAG_GLOSSY = 1;
export const LIGHT_FLAG_CAMERA = 2;
/** L4: the light casts no shadow (its shadow rays are not traced). */
export const LIGHT_FLAG_NO_SHADOW = 4;
/**
 * L1: with LIGHT_FLAG_CAMERA on a rect or a disk, the camera sees a soft disc in the panel's window and not the panel
 * with its edges (the clear field); the light's emission and its reflections do not change (rt-core `LIGHT_FLAG_CLEAR_FIELD`).
 */
export const LIGHT_FLAG_CLEAR_FIELD = 8;
/** `ENVR.kind`. */
export const ENV_STUDIO = 0;
export const ENV_FLAT = 1;
export const ENV_SKY = 2;
export const ENV_HDRI = 3;
/** `ENVR.background_mode`. */
export const BACKGROUND_ENVIRONMENT = 0;
export const BACKGROUND_COLOR = 1;
export const BACKGROUND_TRANSPARENT = 2;
export const BACKGROUND_BACKPLATE = 3;
/** `ENVR.hdri_map` and `ENVR.backplate_map` without a bitmap. */
export const NO_BITMAP = 0xffffffff;
/** `ENVR.backplate_fit`. */
export const BACKPLATE_FILL = 0;
export const BACKPLATE_FIT = 1;
export const BACKPLATE_STRETCH = 2;
/** `BMAP.format`. */
export const BITMAP_RGB8 = 0;
export const BITMAP_RGBA8 = 1;
export const BITMAP_RGB_F32 = 2;
export const BITMAP_HDR = 16;
export const BITMAP_EXR = 17;
/** `ENVR.sky_turbidity` when nothing says otherwise. */
export const DEFAULT_TURBIDITY = 3;
/** `ENVR.sky_model` (E5c): 0 the physical sky (and what a file without the field means), 1 the classic one. */
export const SKY_MODEL_PHYSICAL = 0;
export const SKY_MODEL_CLASSIC = 1;
/** `FLOR.mode`. */
export const FLOOR_NONE = 0;
export const FLOOR_VISIBLE = 1;
export const FLOOR_SHADOW_CATCHER = 2;
/** `RNDR.tonemap`. */
export const TONEMAP_LINEAR = 0;
export const TONEMAP_ACES = 1;
export const TONEMAP_FILMIC = 2;
export const TONEMAP_AGX = 3;
export const TONEMAP_STANDARD = 4;
/** `RNDR.max_depth` 0 means this. */
export const DEFAULT_MAX_DEPTH = 8;
/** Largest image side the engine accepts. */
export const MAX_DIMENSION = 16384;

export type RsbVec = [number, number, number];

export interface RsbCamera {
  position: RsbVec;
  target: RsbVec;
  up: RsbVec;
  focalMm: number;
  /** Along the longer image side. */
  sensorMm: number;
  fstop: number;
  focusDist: number;
  ortho: boolean;
  orthoWidth: number;
  /** O1: the LENS section (rt-core `optics::LensParams`); absent or null: none, the plain thin lens. */
  lens?: RsbLens | null;
  /**
   * K3, the end of CAMR (rt-core `Camera::projection`, `fov_x_deg`, `fov_y_deg`, `exterior`; core/panorama.ts): the
   * projection (0 the camera of `ortho`, 1 equirectangular, 2 fisheye), its fields of view across the image's width and
   * height in degrees, and the exterior factor of the camera ray. Absent: 0, 360, 180 and 1, and then the 16 bytes are
   * not written, as before K3.
   */
  projection?: number;
  fovXDeg?: number;
  fovYDeg?: number;
  exterior?: number;
  /** S3: the front glass (GLAS, written right after LENS; rt-core `optics::glass::GlassParams`); absent: none. */
  glass?: RsbGlass | null;
}

/** S3: the front glass, field for field (rt-core `optics::glass::GlassParams`, the `GLAS` payload). */
export interface RsbGlass {
  flags: number;
  distanceMm: number;
  seed: number;
  dropCoverage: number;
  dropSizeMm: number;
  dropSizeVar: number;
  contactAngleDeg: number;
  ior: number;
  dustCoverage: number;
  dustSizeMm: number;
  dustSizeVar: number;
  dustOpacity: number;
  /**
   * S3b: the drops (x, y, a) and the motes (x, y, r) one by one, mm in the pane's axes (a pane fed by the scene: the
   * frame of its recorded simulation), appended to the 48 bytes; the coverage fields are then 0. Only for an engine
   * with bit 7 (render/engine.ts `readsGlassLayout`, `SceneView.glassLayout`).
   */
  layout?: { drops: Float32Array; motes: Float32Array };
}

/** S3b: word 48 of a GLAS payload that lists its drops and motes (rt-core `GLAS_LAYOUT_VERSION`). */
export const GLAS_LAYOUT_VERSION = 1;

/** Bytes of a GLAS payload: its 48, and its layout when it has one. */
export function glasBytes(g: RsbGlass): number {
  return GLAS_BYTES + (g.layout ? 4 * (3 + g.layout.drops.length + g.layout.motes.length) : 0);
}

/** Tag and size of the front glass section (S3). */
export const TAG_GLAS = 'GLAS';
export const GLAS_BYTES = 48;

/** `LENS.profile`. */
export const LENS_PROFILE: Readonly<Record<PupilProfile, number>> = { uniform: 0, centreBright: 1, ringBright: 2, apodized: 3 };
/** `LENS.mask_kind`: none, an aperture mask that replaces the iris, a texture multiplied with it. */
export const MASK_NONE = 0;
export const MASK_APERTURE = 1;
export const MASK_TEXTURE = 2;

/** The LENS section, field for field (rt-core `optics::LensParams`). */
export interface RsbLens {
  blades: number;
  roundness: number;
  rotationDeg: number;
  profile: number;
  profileParam: number;
  obstruction: number;
  catsEye: number;
  squeeze: number;
  shiftXMm: number;
  shiftYMm: number;
  tiltDeg: number;
  tiltAxisDeg: number;
  caAmount: number;
  swirl: number;
  /** Image height of the frame's corner on the sensor, mm (0: half the image's diagonal). */
  fieldMm: number;
  maskKind: number;
  maskWidth: number;
  maskHeight: number;
  /** maskWidth × maskHeight bytes, rows top to bottom (empty without a mask). */
  mask: Uint8Array;
  /** O3a: the stack of effect filters (up to three; absent or empty: none, and the O1 bytes). */
  filters?: RsbLensFilter[];
  /** O2: the traced lens, after the filter slots (absent: the thin lens). */
  prescription?: RsbPrescription;
  /**
   * F1: after the prescription, the output frame's sensor along its longer side (mm) when the camera's sensor covers more
   * than the frame (a viewport's image): the traced lens derives what belongs to the frame's corner from it, so the
   * viewport sees the lens of the render. Absent or 0: the camera's own (and the bytes of before).
   */
  frameSensorMm?: number;
}

/** `LENS` surface kinds (rt-core `optics::traced::SURFACE_*`). */
export const SURFACE_KIND = { sphere: 0, plane: 1, asphere: 2, cylinderX: 3, cylinderY: 4, mirror: 5 } as const;
/** `LENS` surface coatings (rt-core `COATING_*`): 0 is a surface that is not air–glass. */
export const SURFACE_COATING: Readonly<Record<CoatingId, number>> = { none: 1, single: 2, multi: 3 };
/** `LENS` focus modes (rt-core `FOCUS_*`). */
export const FOCUS_MODE = { unit: 0, internal: 1, floating: 2, anamorphic: 3 } as const;

/** One surface of a traced lens (rt-core `optics::traced::SurfaceSpec`). */
export interface RsbSurface {
  kind: number;
  /** 0: a plane. */
  radius: number;
  thickness: number;
  /** The medium after the surface: 1 is air. */
  nd: number;
  vd: number;
  /** 0: derived by the engine. */
  semiAperture: number;
  coating: number;
  conic: number;
  aspheric: [number, number, number, number];
}

/** The traced lens of a LENS section (rt-core `optics::traced::Prescription`). */
export interface RsbPrescription {
  stop: number;
  focusMode: number;
  fNumberMin: number;
  magnification: [number, number];
  distortion: number;
  vignetting: number;
  spherical: number;
  breathing: number;
  moving: { surface: number; base: number; near: number }[];
  surfaces: RsbSurface[];
}

/** Size of a prescription after the filter slots. */
function prescriptionSize(t: RsbPrescription): number {
  return 4 + 8 + 7 * 4 + 4 + t.moving.length * 12 + t.surfaces.length * 48;
}

/** The bytes of a prescription at the end of LENS (rt-core `scene::rsb::prescription_bytes`). */
export function prescriptionBytes(t: RsbPrescription): Uint8Array {
  const out = new Uint8Array(prescriptionSize(t));
  const v = new DataView(out.buffer);
  let o = 0;
  const u32 = (x: number) => (v.setUint32(o, x >>> 0, true), (o += 4));
  const f32 = (x: number) => (v.setFloat32(o, x, true), (o += 4));
  u32(t.surfaces.length);
  u32(t.stop);
  u32(t.focusMode);
  for (const x of [t.fNumberMin, t.magnification[0], t.magnification[1], t.distortion, t.vignetting, t.spherical, t.breathing]) f32(x);
  u32(t.moving.length);
  for (const m of t.moving) {
    u32(m.surface);
    f32(m.base);
    f32(m.near);
  }
  for (const sf of t.surfaces) {
    u32(sf.kind);
    for (const x of [sf.radius, sf.thickness, sf.nd, sf.vd, sf.semiAperture]) f32(x);
    u32(sf.coating);
    f32(sf.conic);
    for (const x of sf.aspheric) f32(x);
  }
  return out;
}

/** One LENS filter slot (rt-core `optics::filters::FilterParams`). */
export interface RsbLensFilter {
  /** `FILTER_*`: 0 none, 1 white, 2 black, 3 gold diffusion, 4 glimmer, 5 soft, 6 net, 7 star, 8 streak. */
  kind: number;
  grade: number;
  /** All zero: the kind's own. */
  tint: [number, number, number];
  angleDeg: number;
  /** Star: 4, 6 or 8 (0: 6). */
  points: number;
}

/** The three filter slots of a LENS section: 28 bytes each. */
export const LENS_FILTER_SLOTS = 3;
const LENS_FILTER_BYTES = 28;

/** True when a slot holds anything (the engine writes the slots when one does). */
function filterSlotUsed(f: RsbLensFilter): boolean {
  return f.kind !== 0 || f.grade !== 0 || f.tint.some((v) => v !== 0) || f.angleDeg !== 0 || f.points !== 0;
}

/** M2a: how a slot reads its image (one of the six of the MATL texture block). */
export interface RsbTextureSlot {
  /** Index into the IMGS images, or -1: no image. */
  image: number;
  projection: number;
  axis: number;
  uvSet: number;
  sizeMm: number;
  rotationDeg: number;
  offset: [number, number];
  repeat: [number, number];
  wrap: number;
  channel: number;
  flags: number;
  strength: number;
  cutoff: number;
}

/** M2a: a label, its frame in the part's own space with the turn applied. */
export interface RsbLabel {
  image: number;
  origin: RsbVec;
  u: RsbVec;
  v: RsbVec;
  normal: RsbVec;
  widthMm: number;
  heightMm: number;
  depthMm: number;
  roughness: number;
  coat: number;
  relief: number;
}

/** M2a: the texture block at the end of a MATL section. */
export interface RsbTextures {
  /** color, roughness, metal, normal, alpha, emission (core/textures.ts TEXTURE_SLOTS). */
  slots: RsbTextureSlot[];
  emissionTint: RsbVec;
  labels: RsbLabel[];
}

/** M2a: a texture image of the IMGS section. */
export interface RsbImage {
  width: number;
  height: number;
  /** 1, 3 or 4 bytes per pixel. */
  channels: number;
  /** IMAGE_SRGB or IMAGE_LINEAR. */
  colorSpace: number;
  /** width × height × channels bytes, rows from the top. */
  data: Uint8Array;
}

export interface RsbMaterial {
  kind: number;
  baseColor: RsbVec;
  metallic: number;
  roughness: number;
  ior: number;
  transmission: number;
  coat: number;
  coatRoughness: number;
  emission: RsbVec;
  emissionPower: number;
  flags: number;
  /** E5: coverage (below one, a stochastic cut-out). */
  opacity: number;
  /** E5: anisotropy of the GGX lobes, 0..1. */
  anisotropy: number;
  /** E5: absorption distance of the clear part in mm (0: a surface tint). */
  absorptionMm: number;
  /** E6: edge bevel radius in mm (0: sharp edges); the engine rounds the shading normal near the mesh's sharp edges. */
  bevelMm: number;
  /** E9: mean free path of the scattering medium inside a clear solid, mm (0: none). */
  scatterMm: number;
  /** E9: single-scattering albedo of that medium, per channel (linear RGB). */
  scatterColor: RsbVec;
  /** E9: Henyey–Greenstein anisotropy of that medium, -0.9 (backwards) to 0.9 (forwards). */
  scatterG: number;
  /** E9c: Abbe number of solid glass without a medium (0: no dispersion). */
  abbe: number;
  /**
   * M4: the edge tint of the metal part (0..1 per channel). Present: `baseColor` is the metal's reflectivity (its reflectance at
   * normal incidence) and its Fresnel is the artist-friendly conductor curve (core/conductor.ts); absent: Schlick, as always.
   */
  edgeTint?: RsbVec;
  /**
   * M7: a thin film over the surface (core/thin-film.ts, rt-core `bsdf::film`): `[d1, n1, d2, n2]`, two layers from the outside
   * in, each a thickness in nanometres and an index (0: no layer). Present: the Fresnel term of the specular lobe and of the
   * clear part of glass is the film's tinted reflectance (`MFLM`); absent: the plain Fresnel, as always.
   */
  film?: [number, number, number, number];
  /** M2a: the texture block, written only when the scene carries textures (`RsbScene.textures`). */
  textures?: RsbTextures;
}

export interface RsbMesh {
  positions: ArrayLike<number>;
  /** Empty, or one per position (zero normals: the face normal). */
  normals: ArrayLike<number>;
  indices: ArrayLike<number>;
  materialId: number;
  /** M2a: texture coordinates (2 per vertex), written only when the scene carries textures. */
  uvs?: ArrayLike<number>;
  uvs2?: ArrayLike<number>;
}

export interface RsbInstance {
  mesh: number;
  /** The 3 x 4 object-to-world matrix by rows (12 numbers). */
  transform: number[];
  materialId: number;
  flags: number;
}

/** S1: one copy of a scattered mesh: its position, rotation (a quaternion x y z w) and scale along its own axes. */
export interface RsbPose {
  position: [number, number, number];
  rotation: [number, number, number, number];
  scale: [number, number, number];
}

/** S1: a scattered mesh (`SCAT`): the copies of one mesh, all with one material and flags, after the file's instances. */
export interface RsbScatter {
  mesh: number;
  materialId: number;
  flags: number;
  poses: RsbPose[];
}

/** S1: bytes of a SCAT payload of `count` copies. */
export function scatBytes(count: number): number {
  return SCAT_HEADER_BYTES + SCAT_POSE_BYTES * count;
}

/** N5: what moves during the exposure (`MOTN`): the camera and the instances (by their position in the INST list) when the shutter closes. */
export interface RsbMotion {
  cameraClose?: { position: RsbVec; target: RsbVec; up: RsbVec };
  instances: { instance: number; transform: number[] }[];
}

/**
 * S5: an ambient volume (`VOLM`): a participating medium in a box. `kind` 0 fills the box evenly (haze, light shafts), 1 is ground fog
 * (the density falls off as `exp(-(z - baseZ) / height)` above `baseZ`). Units: mm, extinction per mm.
 */
export interface RsbVolume {
  kind: number;
  min: RsbVec;
  max: RsbVec;
  sigmaT: number;
  albedo: RsbVec;
  g: number;
  baseZ: number;
  height: number;
}

/**
 * S6: a baked smoke or steam (`SMOK`): a density grid in a box. `frame` is the packed grid (`SMKF`: the bricks of 8 x 8 x 8 voxels that
 * are not empty, each voxel `round(255 sqrt(d))`); the extinction at a point is `sigmaMax` times its density, trilinear.
 * Units: mm, extinction per mm.
 */
export interface RsbSmoke {
  min: RsbVec;
  max: RsbVec;
  sigmaMax: number;
  albedo: RsbVec;
  g: number;
  frame: Uint8Array;
}

/**
 * S8: the strands of a part (`STRN`): `points` are `(x, y, z, radius)` in millimetres, strand after strand from root to tip, and
 * `counts` how many each strand has; between two neighbouring points the engine draws a cubic Bézier segment of a fibre.
 */
export interface RsbStrands {
  materialId: number;
  /** The fibre: its colour (or, with `melanin`, eumelanin and pheomelanin), index of refraction, the two roughnesses and the scales' tilt in degrees. */
  fibre: { color: RsbVec; melanin: boolean; eta: number; betaM: number; betaN: number; tiltDeg: number };
  counts: Uint32Array;
  points: Float32Array;
  /** What they were made from (core/strands.ts `StrandResult.key`): in the scene's mesh key, so the card makes its BVH again when they change. */
  key?: string;
}

/** S8: bytes of a `STRN` payload of `strands` strands and `points` control points. */
export function strnBytes(strands: number, points: number): number {
  return STRN_HEAD_BYTES + 4 * strands + 16 * points;
}

/** N5: the number of bytes of a `MOTN` payload. */
export function motnBytes(m: RsbMotion): number {
  return 8 + (m.cameraClose ? 36 : 0) + MOTN_INSTANCE_BYTES * m.instances.length;
}

/** L8: a set of parts of an `LLNK` link: the instances' positions, and the studio floor. */
export interface RsbPartSet {
  include: boolean;
  /** Positions among the instances; `LINK_FLOOR` is the floor. */
  ids: number[];
}

/** L8: the weights and links of a light (`LLNK`, rt-core `scene::LightLink`). */
export interface RsbLightLink {
  diffuse: number;
  specular: number;
  lit?: RsbPartSet;
  shadow?: RsbPartSet;
}

/** L11: the mask a light projects (`LMOD`, rt-core `scene::Gobo`): an image of `IMGS`, the angle it covers, its depth in front of a panel (half sizes), its turn and its softness. */
export interface RsbGobo {
  image: number;
  fovDeg: number;
  depth: number;
  rotationDeg: number;
  blur: number;
}

/** L11: the profile and gobo of a light (`LMOD`, rt-core `scene::LightShape`). */
export interface RsbLightShape {
  edge: number;
  hot: number;
  barnDeg: number;
  barnSoft: number;
  gridDeg: number;
  gobo?: RsbGobo;
}

export interface RsbLight {
  /** L11: its profile and gobo; absent, none. Written in `LMOD` for an engine that reads it (it skips what it does not know). */
  shape?: RsbLightShape;
  /** L8: its weights and links; absent, none. Written in `LLNK` for an engine that reads it (it skips what it does not know). */
  link?: RsbLightLink;
  kind: number;
  position: RsbVec;
  direction: RsbVec;
  up: RsbVec;
  sizeX: number;
  sizeY: number;
  color: RsbVec;
  power: number;
  spreadDeg: number;
  angleDeg: number;
  flags: number;
  /**
   * L5, kind LIGHT_IES: the profile's file (one character per byte, core/ies.ts). `writeRsb` writes each distinct text once
   * as an IESP section and the light with the position of its profile; the LGHT is 80 bytes then, 76 for every other kind.
   */
  ies?: string;
}

export interface RsbEnvironment {
  kind: number;
  floor: number;
  horizon: number;
  zenith: number;
  strength: number;
  rotationDeg: number;
  backgroundColor: RsbVec;
  backgroundMode: number;
  /** E5: the bitmap of the HDRI, or NO_BITMAP. */
  hdriMap: number;
  /** E5: the bitmap of the background image, or NO_BITMAP. */
  backplateMap: number;
  backplateFit: number;
  skyTurbidity: number;
  /** E5: where the sky's sun is, degrees: azimuth from +X towards +Y, elevation above the horizon. */
  sunAzimuthDeg: number;
  sunElevationDeg: number;
  /** E5: the output frame inside the image, `[u0, v0, u1, v1]` from the top left. */
  backplateRect: [number, number, number, number];
  /** E5c: SKY_MODEL_PHYSICAL or SKY_MODEL_CLASSIC. */
  skyModel: number;
  /** W1: the pins painted on the environment (core/env-pins.ts `wirePins`); absent or empty: none, no `ENVP`. */
  pins?: EnvPinWire[];
}

/** E5: an image the environment refers to (RSB `BMAP`). */
export interface RsbBitmap {
  format: number;
  /** The size for the raw formats; 0 for the files that carry theirs. */
  width: number;
  height: number;
  data: Uint8Array;
}

export interface RsbFloor {
  mode: number;
  z: number;
  color: RsbVec;
}

export interface RsbRender {
  width: number;
  height: number;
  maxSamples: number;
  seed: number;
  maxSeconds: number;
  exposureEv: number;
  tonemap: number;
  maxDepth: number;
  clampIndirect: number;
  /** X2: the exact passes to write next to the image, bit i = PASS_KEYS[i] of core/passes.ts (0: none). */
  passes: number;
  /** E5b-1: what the host hands out, bit 0 the denoised image, bit 1 also the one without denoise (core/caustics.ts). */
  denoise: number;
  /** E5b-1: caustic photons per sample (0: none). */
  causticPhotons: number;
  /** E5b-1: the caustics' first gather radius in pixels at the camera's target distance (0: the engine's 3). */
  causticRadius: number;
  /** U11b: how much of the denoised image is handed out, 0..1 (noisy × (1 − s) + denoised × s; default 1). */
  denoiseStrength: number;
  /** E11: the pixel filter (core/antialias.ts: 0 the box of one pixel, 1 the centre, 2 a tent, 3 Blackman–Harris). */
  pixelFilter: number;
  /** E11: the samples an edge pixel takes per sample index (1: none more; at most 16). */
  edgeSupersample: number;
  /** E10: bit 0, adaptive sampling (render/adaptive.ts; 0 or absent: every pixel alike, as before). */
  adaptive?: number;
  /** E10: with adaptive sampling, the noise target, a fraction 0..1 (0 or absent: none). */
  noiseThreshold?: number;
  /** E14: the specular budget of a path, the most glass and mirror events (`RNDR.glass_depth`; 0 or absent: the single counter of before, `maxDepth` counts every event). */
  glassDepth?: number;
  /** K5: bit 0, path guiding (`RNDR.guiding`, `GUIDING_ON`; 0 or absent: unguided, the bytes of before). */
  guiding?: number;
  /** K5: the guide's memory budget in MiB (`RNDR.guide_memory_mb`; 0 or absent: the engine's, 16). */
  guideMemoryMb?: number;
}

/** K5: `RNDR.guiding` bit 0, the image is rendered with path guiding (rt_core::guiding::GUIDING_ON). */
export const GUIDING_ON = 1;

/** What the engine renders: `rt_core::scene::Scene`, field for field. */
// `PATN.kind` and `variant` codes of the patterns (E6), and their recipes: core/pattern-recipe.ts (M3c: the Wood and
// Fabric nodes of a graph compile from the same).
export { PATTERN_CLOTH, PATTERN_WOOD, PATTERN_WOVEN, WEAVES, WOOD_FIGURES } from '../core/pattern-recipe';

/** E6: the procedural pattern of a material (`PATN`, 108 B, written right after the MATL sections). */
export interface RsbPattern {
  /** Index of its material among the MATL sections. */
  material: number;
  kind: number;
  /** Wood: the spring wood (light). Cloth: the warp (`threadColor1`). Linear RGB. */
  colorA: RsbVec;
  /** Wood: the summer wood (dark). Cloth: the weft (`threadColor2`). */
  colorB: RsbVec;
  /** Wood: the ring spacing (bamboo: the strip width), mm. Cloth: the distance between threads, mm. */
  scaleMm: number;
  /**
   * Wood: ring variation, ring noise, axial noise, colour noise, contrast (0: the colours as given), pore width
   * (mm, 0: none), pore depth, pore band (0 diffuse- to 1 ring-porous), fibre, anisotropy along the grain; knots
   * (figure RINGS only): count (0 to 12), diameter (mm), variation of the diameter (± fraction), darkness; two
   * unused (0). Cloth: the relief (`weaveDepth`), the yarn's twist (`yarnTwist`), then 0. PATN_PARAMS of them.
   */
  params: number[];
  /** Wood: the figure (WOOD_FIGURES). Cloth: the weave (WEAVES). */
  variant: number;
  /** The material's seed (`wear.seed`): where the knots are. */
  seed: number;
}

export { PATN_PARAMS } from '../core/pattern-recipe';

export interface RsbScene {
  camera: RsbCamera;
  materials: RsbMaterial[];
  /** E6: the materials' procedural patterns (absent: none). */
  patterns?: RsbPattern[];
  meshes: RsbMesh[];
  /** null: one identity instance per mesh with the mesh's material (no INST sections). */
  instances: RsbInstance[] | null;
  lights: RsbLight[];
  environment: RsbEnvironment;
  floor: RsbFloor;
  render: RsbRender;
  /** E5: the bitmaps, referred to by index from the environment. */
  bitmaps: RsbBitmap[];
  /**
   * M2a: the scene carries textures: the IMGS section, the MATL texture blocks and the meshes' UVs. Off (absent),
   * the file is byte for byte what it was before M2a; M2b turns it on when the engine reads them.
   */
  textures?: boolean;
  /** M2a: the texture images (IMGS), referred to by index from the materials' slots and labels. */
  images?: RsbImage[];
  /** S4a: the ambient effects (FXAM), each referring to its material by index. */
  effects?: RsbEffect[];
  /** M3b: the materials' programs (PROG, last), each referring to its material by index. */
  programs?: RsbProgram[];
  /** Q1: the section view's plane (SECT): `normal · p = distance` (mm), what stays is `<=`; absent: the whole model. */
  section?: RsbSection;
  /** S3c: the rain, dust and snow on the instances (WETP, after INST), for an engine with bit 8. */
  wetParts?: RsbWetPart[];
  /** S3d: the drops in the air (WETF, after the WETP sections), for an engine with bit 9. */
  wetFalling?: RsbFallingDrop[];
  /** S3e: the rain, dust and snow on the studio floor (WETG, after WETF), for an engine with bit 11. */
  wetFloor?: RsbWetFloor;
  /** S7: each material's nested-dielectric priority (NEST), in MATL order; written only when one is above 0. */
  priorities?: number[];
  /** K8: the light groups (LGRP, after NEST): the plane of every light, of every material's emission, of the environment and of the background. */
  lightGroups?: RsbLightGroups;
  /** K2: the portals (PORT, after LGRP): the windows of the rooms of the scene; absent: none. */
  portals?: RsbPortal[];
  /** N5: what moves during the exposure (MOTN, after LLNK), for an engine with bit 20; absent or empty: nothing, the bytes of before. */
  motion?: RsbMotion;
  /**
   * S1: the scattered meshes (SCAT, right after the INST sections), for an engine with bit 21: each is one mesh and a pose for
   * every copy; the engine's instances are `instances` and then the copies, set by set. Absent or empty: nothing.
   */
  scatter?: RsbScatter[];
  /** S5: the ambient volumes (VOLM, after MOTN), for an engine with bit 22; absent or empty: clear air, the bytes of before. */
  volumes?: RsbVolume[];
  /** S6: the baked smoke and steam (SMOK, after VOLM), for an engine with bit 23; absent or empty: none, the bytes of before. */
  smoke?: RsbSmoke[];
  /** S8: the strands (STRN, after SMOK), for an engine with bit 25; absent or empty: none, the bytes of before. */
  strands?: RsbStrands[];
}

/** K2: a portal, a rectangle in world space (mm): its corner, its two sides; `u × v` faces into the room. */
export interface RsbPortal {
  corner: [number, number, number];
  u: [number, number, number];
  v: [number, number, number];
}

/** K8: the payload of an LGRP section (rt-core `scene::LightGroups`): groups below 8, the lights in the order of the LGHT sections. */
export interface RsbLightGroups {
  environment: number;
  backdrop: number;
  lights: number[];
  materials: number[];
}

/** S3e: the payload of a WETG section (rt-core `weather::FloorWeather`). */
export interface RsbWetFloor {
  nx: number;
  ny: number;
  x0: number;
  y0: number;
  cell: number;
  z: number;
  porosity: number;
  /** Wet, dust and snow bytes of each cell, row after row. */
  values: Uint8Array;
}
export const TAG_WETG = 'WETG';
/** S3e: the header of a WETG payload, bytes (rt-core `weather::WETG_HEADER`). */
export const WETG_HEADER = 32;
/** S3e: a WETP whose resolutions take two bytes (rt-core `TAG_WTP2`). */
export const TAG_WTP2 = 'WTP2';
/** S3e: the tag of the motes tail (rt-core `weather::MOTE_TAG`). */
export const WETP_MOTE_TAG = 'MOT1';

/** S3d: a drop in the air of a WETF section (rt-core `weather::FallingDrop`). */
export interface RsbFallingDrop {
  /** The instance it left (the index among the instances the file means), or `NO_INSTANCE`. */
  instance: number;
  /** Its centre, world, mm. */
  position: readonly [number, number, number];
  /** The radius of its sphere, mm. */
  radius: number;
}

/** S3d: the instance of a drop in the air that left none of the file's (rt-core `weather::NO_INSTANCE`). */
export const NO_INSTANCE = 0xffffffff;
export const TAG_WETF = 'WETF';

/** S3c: the payload of a WETP section (rt-core `weather::PartWeather`). */
export interface RsbWetPart {
  /** Its instance (the index among the instances the file means). */
  instance: number;
  /** The resolution of each triangle of the instance's mesh (S3e: past 255, the section is a WTP2). */
  resolution: Uint8Array | Uint16Array;
  /** Wet, dust and snow bytes of each sample. */
  values: Uint8Array;
  capAngleDeg: number;
  porosity: number;
  /** Its drops: their triangle in the mesh, their point in the instance's object space, their contact radius. */
  drops: { triangle: number; position: readonly [number, number, number]; radius: number }[];
  /**
   * S3f: the shape of each drop (core/wet-parts.ts `DropShape`, axes in the instance's object space), written as the
   * shape tail of the section; absent: round caps, no tail.
   */
  shapes?: readonly (readonly number[])[];
  /** S3e: the dust's motes (the motes tail: the grains' size, its variation, the seed of their places); absent: none. */
  motes?: { sizeMm: number; sizeVar: number; seed: number };
}

/** S3e: true when a part's resolutions take two bytes (a WTP2 section). */
export function wetpWide(p: Pick<RsbWetPart, 'resolution'>): boolean {
  for (const r of p.resolution) if (r > 255) return true;
  return false;
}

/** S3f: the tag of the shape tail of a WETP section (rt-core `weather::SHAPE_TAG`). */
export const WETP_SHAPE_TAG = 'SHP1';

/** S3c: the header of a WETP payload, bytes (rt-core `weather::WETP_HEADER`). */
export const WETP_HEADER = 24;
export const TAG_WETP = 'WETP';

/** The bytes of a WETP payload. */
export function wetpBytes(p: RsbWetPart): number {
  const tail = (p.shapes && p.shapes.length > 0 ? 8 + 4 * 15 * p.shapes.length : 0) + (p.motes ? 16 : 0);
  const res = (wetpWide(p) ? 2 : 1) * p.resolution.length;
  return WETP_HEADER + Math.ceil(res / 4) * 4 + Math.ceil(p.values.length / 4) * 4 + 20 * p.drops.length + tail;
}

/** Q1: the section view's plane, as `SECT` holds it (core/section.ts `resolveSection`). */
export interface RsbSection {
  normal: RsbVec;
  distance: number;
  cap: boolean;
}

/** M3b: a material's program, the payload of `PROG` after its material index. */
export interface RsbProgram {
  /** Index of its material among the MATL sections. */
  material: number;
  /** The program's bytes (`encodeProgram`, its images as indices into IMGS). */
  bytes: Uint8Array;
}

/** S4a: an ambient effect, the fields of `FXAM` (core/effects.ts `effectFxam`). */
export type RsbEffect = FxamFields;

// The defaults of rt-core (`impl Default` of each struct): what a field the
// interface does not have is written as.

export function defaultCamera(): RsbCamera {
  return { position: [0, -1000, 0], target: [0, 0, 0], up: [0, 0, 1], focalMm: 50, sensorMm: 36, fstop: 0, focusDist: 1000, ortho: false, orthoWidth: 1000 };
}

export function defaultMaterial(): RsbMaterial {
  return {
    kind: MATERIAL_PRINCIPLED,
    baseColor: [0.8, 0.8, 0.8],
    metallic: 0,
    roughness: 0.5,
    ior: 1.5,
    transmission: 0,
    coat: 0,
    coatRoughness: 0,
    emission: [0, 0, 0],
    emissionPower: 0,
    flags: 0,
    opacity: 1,
    anisotropy: 0,
    absorptionMm: 0,
    bevelMm: 0,
    scatterMm: 0,
    scatterColor: [1, 1, 1],
    scatterG: 0,
    abbe: 0,
  };
}

export function defaultLight(): RsbLight {
  return { kind: LIGHT_RECT, position: [0, 0, 1000], direction: [0, 0, -1], up: [0, 1, 0], sizeX: 500, sizeY: 500, color: [1, 1, 1], power: 1, spreadDeg: 180, angleDeg: 0.5, flags: LIGHT_FLAG_GLOSSY | LIGHT_FLAG_CAMERA };
}

/** W1: the environment's pins that are on, as the scene carries them (no field at all when there are none). */
function pinFields(env: { pins?: Parameters<typeof wirePins>[0] }): { pins?: EnvPinWire[] } {
  const pins = wirePins(env.pins);
  return pins.length > 0 ? { pins } : {};
}

export function defaultEnvironment(): RsbEnvironment {
  return {
    kind: ENV_STUDIO,
    floor: 0.1,
    horizon: 0.3,
    zenith: 0.6,
    strength: 1,
    rotationDeg: 0,
    backgroundColor: [0.05, 0.05, 0.05],
    backgroundMode: BACKGROUND_ENVIRONMENT,
    hdriMap: NO_BITMAP,
    backplateMap: NO_BITMAP,
    backplateFit: BACKPLATE_FILL,
    skyTurbidity: DEFAULT_TURBIDITY,
    sunAzimuthDeg: 0,
    sunElevationDeg: 45,
    backplateRect: [0, 0, 1, 1],
    skyModel: SKY_MODEL_PHYSICAL,
  };
}

export function defaultFloor(): RsbFloor {
  return { mode: FLOOR_NONE, z: 0, color: [0.5, 0.5, 0.5] };
}

export function defaultRender(): RsbRender {
  return { width: 640, height: 360, maxSamples: 64, seed: 0, maxSeconds: 0, exposureEv: 0, tonemap: TONEMAP_ACES, maxDepth: DEFAULT_MAX_DEPTH, clampIndirect: 0, passes: 0, denoise: 0, causticPhotons: 0, causticRadius: 0, denoiseStrength: 1, pixelFilter: 0, edgeSupersample: 1, adaptive: 0, noiseThreshold: 0, glassDepth: 0 };
}

export const IDENTITY_ROWS: readonly number[] = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0];

/** The instances a file without INST sections means. */
export function implicitInstances(meshes: readonly RsbMesh[]): RsbInstance[] {
  return meshes.map((m, i) => ({ mesh: i, transform: [...IDENTITY_ROWS], materialId: m.materialId, flags: 0 }));
}

function sameInstances(a: readonly RsbInstance[], b: readonly RsbInstance[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const x = a[i];
    const y = b[i];
    if (x.mesh !== y.mesh || x.materialId !== y.materialId || x.flags !== y.flags) return false;
    // Compared as the f32 the file holds, like rt-core compares its Transform.
    for (let k = 0; k < 12; k++) if (Math.fround(x.transform[k]) !== Math.fround(y.transform[k])) return false;
  }
  return true;
}

export interface WriteOptions {
  /**
   * false: leave the MESH and BMAP sections out, for `rt_scene_update` on a scene that already has
   * these meshes and bitmaps (the engine keeps them, and the meshes' BVHs). The INST sections are then
   * always written. The project's mesh key names both, so a change of either sends everything.
   */
  meshes?: boolean;
}

const CAMR_BYTES = 60;
/** K3: the projection, the two fields of view and the exterior factor after the 60 bytes of before. */
const CAMR_K3_BYTES = 16;

/** K3: true when a camera carries a K3 field that is not its default, and so writes the 76-byte CAMR. */
export function writesCameraK3(c: RsbCamera): boolean {
  return (c.projection ?? 0) !== 0 || (c.fovXDeg ?? 360) !== 360 || (c.fovYDeg ?? 180) !== 180 || (c.exterior ?? 1) !== 1;
}
/** LENS without its picture: 15 numbers before the picture's three words. */
const LENS_BYTES = 72;
/** MATL with E6's `bevel_mm` and E9's fields (the medium and the Abbe number). */
const MATL_BYTES = 100;
const PATN_BYTES = 108;
/**
 * M2a: where the texture block of a MATL starts: after E6's `bevel_mm` (72 to 76) and E9's `scatter_mm scatter_color[3]
 * scatter_g abbe` (76 to 100), written in every MATL.
 */
export const MATL_TEXTURE_OFFSET = 100;
/** M2a: version of the texture block (its first word). */
export const TEXTURE_BLOCK_VERSION = 1;
/** Words of one slot of the texture block. */
const TEXTURE_SLOT_WORDS = 15;
/** Words of one label. */
const LABEL_WORDS = 19;
/** `IMGS` colour spaces. */
export const IMAGE_SRGB = 0;
export const IMAGE_LINEAR = 1;
/** Texture slot `projection`, `axis`, `wrap`, `channel` and `flags` codes. */
export const PROJECTION_CODES = { UV: 0, BOX: 1, PLANAR: 2, CYLINDRICAL: 3, SPHERICAL: 4 } as const;
export const AXIS_CODES = { X: 0, Y: 1, Z: 2 } as const;
export const WRAP_CODES = { REPEAT: 0, CLAMP: 1, MIRROR: 2 } as const;
export const CHANNEL_CODES = { R: 0, G: 1, B: 2, A: 3, L: 4 } as const;
export const SLOT_FLAG_INVERT = 1;
export const SLOT_FLAG_CUTOUT = 2;
export const SLOT_FLAG_HEIGHT = 4;

/** A MATL payload: the fields of E5 and E6 (`bevel_mm`), and with a texture block the padding to it and the block. */
function materialBytes(m: RsbMaterial): number {
  if (!m.textures) return MATL_BYTES;
  return MATL_TEXTURE_OFFSET + 4 * (1 + 6 * TEXTURE_SLOT_WORDS + 3 + 1 + m.textures.labels.length * LABEL_WORDS);
}

/** An IMGS payload: the count, then per image four words and its rows, each padded to four bytes. */
function imagesBytes(images: readonly RsbImage[]): number {
  let n = 4;
  for (const im of images) n += 16 + im.data.length + ((4 - (im.data.length % 4)) % 4);
  return n;
}
const LGHT_BYTES = 76;
/** L5: an IES light's LGHT carries the position of its profile after the flags. */
const LGHT_IES_BYTES = 80;
/** IESP: the length of the file, the file, zero padding to 4. */
const iespBytes = (profile: Uint8Array): number => 4 + profile.length + ((4 - (profile.length % 4)) % 4);
const ENVR_BYTES = 84;
const FLOR_BYTES = 20;
const RNDR_BYTES = 64;
/** E10: with adaptive sampling asked for, `adaptive` and `noise_threshold` after it (rt-core writes them only then). */
const RNDR_BYTES_ADAPTIVE = 72;
/** E14: with a glass depth, `glass_depth` after those two (which are then written whatever they are). */
const RNDR_BYTES_GLASS = 76;
/** K5: with path guiding (or a budget for it), `guiding` and `guide_memory_mb` after those three (written whatever they are). */
const RNDR_BYTES_GUIDED = 84;

/** The bytes of a render section: 64 as E11 wrote it, 72 with adaptive sampling (E10), 76 with a glass depth (E14), 84 guided (K5). */
function renderBytes(r: RsbRender): number {
  if ((r.guiding ?? 0) !== 0 || (r.guideMemoryMb ?? 0) !== 0) return RNDR_BYTES_GUIDED;
  if ((r.glassDepth ?? 0) !== 0) return RNDR_BYTES_GLASS;
  return (r.adaptive ?? 0) !== 0 || (r.noiseThreshold ?? 0) !== 0 ? RNDR_BYTES_ADAPTIVE : RNDR_BYTES;
}
const INST_BYTES = 60;

function meshBytes(m: RsbMesh, uvs = false): number {
  const n = m.positions.length / 3;
  const base = 4 * (2 + n * 6 + m.indices.length + 1);
  if (!uvs) return base;
  // M2a: u32 uv_sets, then each set's 2n floats.
  const sets = m.uvs && m.uvs.length === 2 * n ? (m.uvs2 && m.uvs2.length === 2 * n ? 2 : 1) : 0;
  return base + 4 + sets * 8 * n;
}

/** A BMAP payload: four words, the data, zero padding to a multiple of four. */
function bitmapBytes(b: RsbBitmap): number {
  return 16 + b.data.length + ((4 - (b.data.length % 4)) % 4);
}

/** True when a LENS section writes its filter slots: there is a filter, or a prescription follows them. */
function writesFilterSlots(l: RsbLens): boolean {
  return (l.filters ?? []).some(filterSlotUsed) || l.prescription !== undefined;
}

/** A LENS payload: the numbers, the picture, zero padding to a multiple of four, the filters when there are any (or a prescription), and the prescription. */
function lensBytes(l: RsbLens): number {
  const filters = writesFilterSlots(l) ? LENS_FILTER_SLOTS * LENS_FILTER_BYTES : 0;
  const traced = l.prescription ? prescriptionSize(l.prescription) + (l.frameSensorMm ? 4 : 0) : 0;
  return LENS_BYTES + l.mask.length + ((4 - (l.mask.length % 4)) % 4) + filters + traced;
}

/** Little-endian writer over a buffer of the exact final size. */
class ByteWriter {
  readonly bytes: Uint8Array;
  private readonly view: DataView;
  private pos = 0;
  constructor(size: number) {
    this.bytes = new Uint8Array(size);
    this.view = new DataView(this.bytes.buffer);
  }
  tag(t: string): void {
    for (let i = 0; i < 4; i++) this.bytes[this.pos + i] = t.charCodeAt(i);
    this.pos += 4;
  }
  u32(v: number): void {
    this.view.setUint32(this.pos, v >>> 0, true);
    this.pos += 4;
  }
  f32(v: number): void {
    this.view.setFloat32(this.pos, v, true);
    this.pos += 4;
  }
  vec(v: readonly number[]): void {
    this.f32(v[0]);
    this.f32(v[1]);
    this.f32(v[2]);
  }
  raw(data: Uint8Array): void {
    this.bytes.set(data, this.pos);
    this.pos += data.length;
  }
  pad(n: number): void {
    this.pos += n; // the buffer starts zeroed
  }
  section(t: string, len: number, body: () => void): void {
    this.tag(t);
    this.u32(len);
    const end = this.pos + len;
    body();
    if (this.pos !== end) throw new Error(`RSB ${t}: wrote ${this.pos - end + len} bytes, expected ${len}`);
  }
  get length(): number {
    return this.pos;
  }
}

/** M2a: the texture block of a MATL, from MATL_TEXTURE_OFFSET (right after E9's fields: no padding left). */
function writeTextureBlock(w: ByteWriter, t: RsbTextures): void {
  w.pad(MATL_TEXTURE_OFFSET - MATL_BYTES);
  w.u32(TEXTURE_BLOCK_VERSION);
  for (let k = 0; k < 6; k++) {
    const s = t.slots[k] ?? noTextureSlot();
    w.u32(s.image < 0 ? 0xffffffff : s.image);
    w.u32(s.projection);
    w.u32(s.axis);
    w.u32(s.uvSet);
    w.f32(s.sizeMm);
    w.f32(s.rotationDeg);
    w.f32(s.offset[0]);
    w.f32(s.offset[1]);
    w.f32(s.repeat[0]);
    w.f32(s.repeat[1]);
    w.u32(s.wrap);
    w.u32(s.channel);
    w.u32(s.flags);
    w.f32(s.strength);
    w.f32(s.cutoff);
  }
  w.vec(t.emissionTint);
  w.u32(t.labels.length);
  for (const l of t.labels) {
    w.u32(l.image < 0 ? 0xffffffff : l.image);
    w.vec(l.origin);
    w.vec(l.u);
    w.vec(l.v);
    w.vec(l.normal);
    w.f32(l.widthMm);
    w.f32(l.heightMm);
    w.f32(l.depthMm);
    w.f32(l.roughness);
    w.f32(l.coat);
    w.f32(l.relief);
  }
}

/** A slot without an image (what an empty slot of the texture block holds). */
export function noTextureSlot(): RsbTextureSlot {
  return { image: -1, projection: 0, axis: 2, uvSet: 0, sizeMm: 100, rotationDeg: 0, offset: [0, 0], repeat: [1, 1], wrap: 0, channel: 0, flags: 0, strength: 1, cutoff: 0.5 };
}

/** Serialises a scene exactly as rt-core's `Scene::to_rsb` does. */
export function writeRsb(scene: RsbScene, opts: WriteOptions = {}): Uint8Array {
  const withMeshes = opts.meshes !== false;
  const implicit = implicitInstances(scene.meshes);
  const given = scene.instances ?? implicit;
  // rt-core writes INST only when the instances differ from the implicit ones; an update without
  // meshes always carries them, so the engine never pairs kept meshes with stale materials.
  const instances = !withMeshes || !sameInstances(given, implicit) ? given : null;

  const patterns = scene.patterns ?? [];
  const tex = scene.textures === true;
  // L11: a gobo's picture is an image of the file whether or not the materials carry textures.
  const images = tex || scene.lights.some((l) => l.shape?.gobo) ? (scene.images ?? []) : [];
  const effects = scene.effects ?? [];
  const programs = scene.programs ?? [];
  const section = scene.section ?? null;
  // L5: the IES lights' profiles, once each, in the order of first use.
  const profileTexts: string[] = [];
  for (const l of scene.lights) if (l.kind === LIGHT_IES && l.ies !== undefined && !profileTexts.includes(l.ies)) profileTexts.push(l.ies);
  const profiles = profileTexts.map(iesBytesOf);
  const written = scene.lights.filter((l) => l.kind !== LIGHT_IES || l.ies !== undefined);
  // L8: the weights and links of the written lights, up to the last that has any.
  const linked = (l: RsbLight): boolean => l.link !== undefined && (l.link.diffuse !== 1 || l.link.specular !== 1 || l.link.lit !== undefined || l.link.shadow !== undefined);
  let linkCount = written.length;
  while (linkCount > 0 && !linked(written[linkCount - 1])) linkCount--;
  const links = written.slice(0, linkCount).map((l) => l.link ?? { diffuse: 1, specular: 1 });
  const llnkBytes = (): number => 4 + links.reduce((n, k) => n + 24 + 4 * ((k.lit?.ids.length ?? 0) + (k.shadow?.ids.length ?? 0)), 0);
  // L11: the profiles and gobos of the written lights, up to the last that has any (40 bytes each).
  let shapeCount = written.length;
  while (shapeCount > 0 && !written[shapeCount - 1].shape) shapeCount--;
  const shapes = written.slice(0, shapeCount).map((l) => l.shape ?? { edge: 0, hot: 0, barnDeg: 0, barnSoft: 0, gridDeg: 0 });
  const camrBytes = CAMR_BYTES + (writesCameraK3(scene.camera) ? CAMR_K3_BYTES : 0);
  // S3: an effect's payload is longer with the S3 fields.
  const fxams = effects.map(fxamPayload);
  let size = 8 + 8 + camrBytes + fxams.reduce((n, p) => n + 8 + p.length, 0) + patterns.length * (8 + PATN_BYTES);
  for (const l of written) size += 8 + (l.kind === LIGHT_IES ? LGHT_IES_BYTES : LGHT_BYTES);
  for (const p of profiles) size += 8 + iespBytes(p);
  for (const m of scene.materials) size += 8 + (tex ? materialBytes(m) : MATL_BYTES);
  const lens = scene.camera.lens ?? null;
  if (lens) size += 8 + lensBytes(lens);
  const glass = scene.camera.glass ?? null;
  if (glass) size += 8 + glasBytes(glass);
  size += 8 + ENVR_BYTES + 8 + FLOR_BYTES + 8 + renderBytes(scene.render);
  if (scene.environment.pins && scene.environment.pins.length > 0) size += 8 + 4 + ENVP_PIN_BYTES * scene.environment.pins.length;
  if (withMeshes) for (const m of scene.meshes) size += 8 + meshBytes(m, tex);
  if (withMeshes) for (const b of scene.bitmaps) size += 8 + bitmapBytes(b);
  if (withMeshes && images.length > 0) size += 8 + imagesBytes(images);
  if (instances) size += instances.length * (8 + INST_BYTES);
  const scatter = (scene.scatter ?? []).filter((s) => s.poses.length > 0);
  for (const s of scatter) size += 8 + scatBytes(s.poses.length);
  const wetParts = scene.wetParts ?? [];
  for (const p of wetParts) size += 8 + wetpBytes(p);
  const wetFalling = scene.wetFalling ?? [];
  if (wetFalling.length > 0) size += 8 + 4 + 20 * wetFalling.length;
  const wetFloor = scene.wetFloor ?? null;
  if (wetFloor) size += 8 + WETG_HEADER + Math.ceil(wetFloor.values.length / 4) * 4;
  for (const p of programs) size += 8 + 4 + p.bytes.length;
  if (section) size += 8 + SECT_BYTES;
  // S7: the priorities, only when one is above 0 (a scene without is the bytes of before).
  const priorities = (scene.priorities ?? []).some((p) => p > 0) ? scene.priorities! : null;
  if (priorities) size += 8 + 4 + 4 * priorities.length;
  // M4: the edge tints, only for the materials that have one.
  const tinted = scene.materials.flatMap((m, i) => (m.edgeTint ? [{ id: i, tint: m.edgeTint }] : []));
  if (tinted.length > 0) size += 8 + 4 + 16 * tinted.length;
  // M7: the thin films, only for the materials that have one.
  const filmed = scene.materials.flatMap((m, i) => (m.film ? [{ id: i, film: m.film }] : []));
  if (filmed.length > 0) size += 8 + 4 + 20 * filmed.length;
  // K8: the light groups; a light whose LGHT is not written (an IES one without its profile) takes its group with it.
  const groups = scene.lightGroups ?? null;
  const groupLights = groups ? scene.lights.flatMap((l, i) => (written.includes(l) ? [groups.lights[i] ?? 0] : [])) : [];
  if (groups) size += 8 + 16 + 4 * (groupLights.length + groups.materials.length);
  if (links.length > 0) size += 8 + llnkBytes();
  if (shapes.length > 0) size += 8 + 4 + 40 * shapes.length;
  const portals = scene.portals ?? [];
  if (portals.length > 0) size += 8 + 4 + PORT_BYTES * portals.length;
  // N5: the poses at the closing of the shutter, only when something moves (a still frame is the bytes of before).
  const motion = scene.motion && (scene.motion.cameraClose || scene.motion.instances.length > 0) ? scene.motion : null;
  if (motion) size += 8 + motnBytes(motion);
  const volumes = (scene.volumes ?? []).filter((v) => v.sigmaT > 0);
  size += volumes.length * (8 + VOLM_BYTES);
  const smoke = (scene.smoke ?? []).filter((g) => g.sigmaMax > 0 && g.frame.length > 16);
  for (const g of smoke) size += 8 + SMOK_HEAD_BYTES + g.frame.length;
  const strands = (scene.strands ?? []).filter((s) => s.counts.length > 0);
  for (const s of strands) size += 8 + strnBytes(s.counts.length, s.points.length / 4);

  const w = new ByteWriter(size);
  w.tag(RSB_MAGIC);
  w.u32(0); // header_len

  const c = scene.camera;
  w.section(TAG_CAMR, camrBytes, () => {
    w.vec(c.position);
    w.vec(c.target);
    w.vec(c.up);
    w.f32(c.focalMm);
    w.f32(c.sensorMm);
    w.f32(c.fstop);
    w.f32(c.focusDist);
    w.u32(c.ortho ? 1 : 0);
    w.f32(c.orthoWidth);
    // K3: only when one is set, so a camera of before keeps its bytes.
    if (camrBytes > CAMR_BYTES) {
      w.u32(c.projection ?? 0);
      w.f32(c.fovXDeg ?? 360);
      w.f32(c.fovYDeg ?? 180);
      w.f32(c.exterior ?? 1);
    }
  });
  if (lens) {
    w.section(TAG_LENS, lensBytes(lens), () => {
      w.u32(lens.blades);
      w.f32(lens.roundness);
      w.f32(lens.rotationDeg);
      w.u32(lens.profile);
      for (const v of [lens.profileParam, lens.obstruction, lens.catsEye, lens.squeeze, lens.shiftXMm, lens.shiftYMm, lens.tiltDeg, lens.tiltAxisDeg, lens.caAmount, lens.swirl, lens.fieldMm]) w.f32(v);
      w.u32(lens.maskKind);
      w.u32(lens.maskWidth);
      w.u32(lens.maskHeight);
      w.raw(lens.mask);
      w.pad((4 - (lens.mask.length % 4)) % 4);
      const filters = lens.filters ?? [];
      if (writesFilterSlots(lens)) {
        for (let i = 0; i < LENS_FILTER_SLOTS; i++) {
          const f = filters[i] ?? { kind: 0, grade: 0, tint: [0, 0, 0], angleDeg: 0, points: 0 };
          w.u32(f.kind);
          w.f32(f.grade);
          for (const v of f.tint) w.f32(v);
          w.f32(f.angleDeg);
          w.u32(f.points);
        }
      }
      if (lens.prescription) {
        w.raw(prescriptionBytes(lens.prescription));
        if (lens.frameSensorMm) w.f32(lens.frameSensorMm);
      }
    });
  }
  // S3: the front glass, right after the camera's optics, only when there is one.
  if (glass) {
    w.section(TAG_GLAS, glasBytes(glass), () => {
      w.u32(glass.flags);
      w.f32(glass.distanceMm);
      w.u32(glass.seed);
      for (const v of [glass.dropCoverage, glass.dropSizeMm, glass.dropSizeVar, glass.contactAngleDeg, glass.ior, glass.dustCoverage, glass.dustSizeMm, glass.dustSizeVar, glass.dustOpacity]) w.f32(v);
      // S3b: the drops and motes one by one.
      const l = glass.layout;
      if (l) {
        w.u32(GLAS_LAYOUT_VERSION);
        w.u32(l.drops.length / 3);
        w.u32(l.motes.length / 3);
        for (const v of l.drops) w.f32(v);
        for (const v of l.motes) w.f32(v);
      }
    });
  }
  for (const m of scene.materials) {
    const t = tex ? m.textures : undefined;
    w.section(TAG_MATL, t ? materialBytes(m) : MATL_BYTES, () => {
      w.u32(m.kind);
      w.vec(m.baseColor);
      for (const v of [m.metallic, m.roughness, m.ior, m.transmission, m.coat, m.coatRoughness]) w.f32(v);
      w.vec(m.emission);
      w.f32(m.emissionPower);
      w.u32(m.flags);
      w.f32(m.opacity);
      w.f32(m.anisotropy);
      w.f32(m.absorptionMm);
      w.f32(m.bevelMm);
      // E9 appends the medium and the Abbe number.
      w.f32(m.scatterMm);
      w.vec(m.scatterColor);
      w.f32(m.scatterG);
      w.f32(m.abbe);
      if (t) writeTextureBlock(w, t);
    });
  }
  for (const p of patterns) {
    w.section(TAG_PATN, PATN_BYTES, () => {
      w.u32(p.material);
      w.u32(p.kind);
      w.vec(p.colorA);
      w.vec(p.colorB);
      w.f32(p.scaleMm);
      for (let i = 0; i < PATN_PARAMS; i++) w.f32(p.params[i] ?? 0);
      w.u32(p.variant);
      w.u32(p.seed >>> 0);
    });
  }
  if (tinted.length > 0) {
    w.section(TAG_MEDG, 4 + 16 * tinted.length, () => {
      w.u32(tinted.length);
      for (const t of tinted) {
        w.u32(t.id);
        w.vec(t.tint);
      }
    });
  }
  if (filmed.length > 0) {
    w.section(TAG_MFLM, 4 + 20 * filmed.length, () => {
      w.u32(filmed.length);
      for (const f of filmed) {
        w.u32(f.id);
        for (const v of f.film) w.f32(v);
      }
    });
  }
  if (withMeshes) {
    for (const mesh of scene.meshes) {
      w.section(TAG_MESH, meshBytes(mesh, tex), () => {
        const n = mesh.positions.length / 3;
        w.u32(n);
        w.u32(mesh.indices.length);
        for (let i = 0; i < n * 3; i++) w.f32(mesh.positions[i]);
        if (mesh.normals.length === n * 3) for (let i = 0; i < n * 3; i++) w.f32(mesh.normals[i]);
        else for (let i = 0; i < n * 3; i++) w.f32(0);
        for (let i = 0; i < mesh.indices.length; i++) w.u32(mesh.indices[i]);
        w.u32(mesh.materialId);
        if (tex) {
          const sets = mesh.uvs && mesh.uvs.length === 2 * n ? (mesh.uvs2 && mesh.uvs2.length === 2 * n ? 2 : 1) : 0;
          w.u32(sets);
          if (sets >= 1) for (let i = 0; i < 2 * n; i++) w.f32(mesh.uvs![i]);
          if (sets >= 2) for (let i = 0; i < 2 * n; i++) w.f32(mesh.uvs2![i]);
        }
      });
    }
  }
  if (instances) {
    for (const inst of instances) {
      w.section(TAG_INST, INST_BYTES, () => {
        w.u32(inst.mesh);
        for (let k = 0; k < 12; k++) w.f32(inst.transform[k]);
        w.u32(inst.materialId);
        w.u32(inst.flags);
      });
    }
  }
  // S1: the scattered meshes, after the instances: the copies are instances of one mesh, in this order.
  for (const s of scatter) {
    w.section(TAG_SCAT, scatBytes(s.poses.length), () => {
      w.u32(s.mesh);
      w.u32(s.materialId);
      w.u32(s.flags);
      w.u32(s.poses.length);
      for (const p of s.poses) {
        for (const v of p.position) w.f32(v);
        for (const v of p.rotation) w.f32(v);
        for (const v of p.scale) w.f32(v);
      }
    });
  }
  // S3c: the rain, dust and snow on the instances, after them (rt_core `Scene::to_rsb`).
  for (const p of wetParts) {
    // S3e: two-byte resolutions in a WTP2 section of their own.
    const wide = wetpWide(p);
    w.section(wide ? TAG_WTP2 : TAG_WETP, wetpBytes(p), () => {
      w.u32(p.instance);
      w.u32(p.resolution.length);
      w.u32(p.values.length / 3);
      w.u32(p.drops.length);
      w.f32(p.capAngleDeg);
      w.f32(p.porosity);
      if (wide) {
        const r = new Uint8Array(2 * p.resolution.length);
        const rv = new DataView(r.buffer);
        p.resolution.forEach((x, i) => rv.setUint16(2 * i, x, true));
        w.raw(r);
        w.pad((4 - (r.length % 4)) % 4);
      } else {
        w.raw(Uint8Array.from(p.resolution));
        w.pad((4 - (p.resolution.length % 4)) % 4);
      }
      w.raw(p.values);
      w.pad((4 - (p.values.length % 4)) % 4);
      for (const d of p.drops) {
        w.u32(d.triangle);
        w.vec(d.position);
        w.f32(d.radius);
      }
      // S3f: the shape tail.
      if (p.shapes && p.shapes.length > 0) {
        w.raw(new TextEncoder().encode(WETP_SHAPE_TAG));
        w.u32(p.shapes.length);
        for (const s of p.shapes) for (const v of s) w.f32(v);
      }
      // S3e: the motes tail.
      if (p.motes) {
        w.raw(new TextEncoder().encode(WETP_MOTE_TAG));
        w.f32(p.motes.sizeMm);
        w.f32(p.motes.sizeVar);
        w.u32(p.motes.seed);
      }
    });
  }
  // S3d: the drops in the air, after them.
  if (wetFalling.length > 0) {
    w.section(TAG_WETF, 4 + 20 * wetFalling.length, () => {
      w.u32(wetFalling.length);
      for (const d of wetFalling) {
        w.u32(d.instance);
        w.vec(d.position);
        w.f32(d.radius);
      }
    });
  }
  // S3e: the studio floor's, after them.
  if (wetFloor) {
    w.section(TAG_WETG, WETG_HEADER + Math.ceil(wetFloor.values.length / 4) * 4, () => {
      w.u32(wetFloor.nx);
      w.u32(wetFloor.ny);
      w.f32(wetFloor.x0);
      w.f32(wetFloor.y0);
      w.f32(wetFloor.cell);
      w.f32(wetFloor.z);
      w.f32(wetFloor.porosity);
      w.u32(0);
      w.raw(wetFloor.values);
      w.pad((4 - (wetFloor.values.length % 4)) % 4);
    });
  }
  // An IES light without its profile is no light for the engine, and is not written (rt_core `Scene::to_rsb`).
  for (const l of written) {
    w.section(TAG_LGHT, l.kind === LIGHT_IES ? LGHT_IES_BYTES : LGHT_BYTES, () => {
      w.u32(l.kind);
      w.vec(l.position);
      w.vec(l.direction);
      w.vec(l.up);
      w.f32(l.sizeX);
      w.f32(l.sizeY);
      w.vec(l.color);
      w.f32(l.power);
      w.f32(l.spreadDeg);
      w.f32(l.angleDeg);
      w.u32(l.flags);
      if (l.kind === LIGHT_IES) w.u32(profileTexts.indexOf(l.ies!));
    });
  }
  for (const p of profiles) {
    w.section(TAG_IESP, iespBytes(p), () => {
      w.u32(p.length);
      w.raw(p);
      w.pad((4 - (p.length % 4)) % 4);
    });
  }
  for (const p of fxams) w.section(TAG_FXAM, p.length, () => w.raw(p));
  // Q1: the section view, only when there is one: a scene without it is the bytes of before.
  if (section) {
    w.section(TAG_SECT, SECT_BYTES, () => {
      w.u32(section.cap ? SECTION_CAP : 0);
      w.vec(section.normal);
      w.f32(section.distance);
    });
  }
  if (priorities) {
    w.section(TAG_NEST, 4 + 4 * priorities.length, () => {
      w.u32(priorities.length);
      for (const p of priorities) w.u32(Math.max(0, Math.round(p)));
    });
  }
  if (groups) {
    w.section(TAG_LGRP, 16 + 4 * (groupLights.length + groups.materials.length), () => {
      for (const v of [groups.environment, groups.backdrop, groupLights.length, groups.materials.length, ...groupLights, ...groups.materials]) w.u32(v);
    });
  }
  if (links.length > 0) {
    w.section(TAG_LLNK, llnkBytes(), () => {
      w.u32(links.length);
      for (const k of links) {
        w.f32(Math.min(1, Math.max(0, k.diffuse)));
        w.f32(Math.min(1, Math.max(0, k.specular)));
        w.u32(k.lit ? (k.lit.include ? 1 : 2) : 0);
        w.u32(k.shadow ? (k.shadow.include ? 1 : 2) : 0);
        w.u32(k.lit?.ids.length ?? 0);
        w.u32(k.shadow?.ids.length ?? 0);
        for (const id of [...(k.lit?.ids ?? []), ...(k.shadow?.ids ?? [])]) w.u32(id);
      }
    });
  }
  if (shapes.length > 0) {
    w.section(TAG_LMOD, 4 + 40 * shapes.length, () => {
      w.u32(shapes.length);
      for (const k of shapes) {
        for (const v of [k.edge, k.hot, k.barnDeg, k.barnSoft, k.gridDeg]) w.f32(v);
        w.u32(k.gobo ? k.gobo.image : 0xffffffff);
        for (const v of k.gobo ? [k.gobo.fovDeg, k.gobo.depth, k.gobo.rotationDeg, k.gobo.blur] : [0, 0, 0, 0]) w.f32(v);
      }
    });
  }
  if (motion) {
    w.section(TAG_MOTN, motnBytes(motion), () => {
      w.u32(motion.cameraClose ? 1 : 0);
      w.u32(motion.instances.length);
      if (motion.cameraClose) {
        w.vec(motion.cameraClose.position);
        w.vec(motion.cameraClose.target);
        w.vec(motion.cameraClose.up);
      }
      for (const m of motion.instances) {
        w.u32(m.instance);
        for (const v of m.transform) w.f32(v);
      }
    });
  }
  // S5: the ambient volumes, only when there are any.
  for (const v of volumes) {
    w.section(TAG_VOLM, VOLM_BYTES, () => {
      w.u32(v.kind);
      w.u32(0);
      w.vec(v.min);
      w.vec(v.max);
      w.f32(v.sigmaT);
      w.vec(v.albedo);
      w.f32(v.g);
      w.f32(v.baseZ);
      w.f32(v.height);
    });
  }
  // S6: the baked smoke and steam, only when there is any.
  for (const g of smoke) {
    w.section(TAG_SMOK, SMOK_HEAD_BYTES + g.frame.length, () => {
      w.u32(0);
      w.vec(g.min);
      w.vec(g.max);
      w.f32(g.sigmaMax);
      w.vec(g.albedo);
      w.f32(g.g);
      w.raw(g.frame);
    });
  }
  // S8: the strands, only when there are any.
  for (const s of strands) {
    w.section(TAG_STRN, strnBytes(s.counts.length, s.points.length / 4), () => {
      w.u32(s.materialId);
      w.u32(s.fibre.melanin ? 1 : 0);
      w.vec(s.fibre.color);
      w.f32(s.fibre.eta);
      w.f32(s.fibre.betaM);
      w.f32(s.fibre.betaN);
      w.f32(s.fibre.tiltDeg);
      w.u32(s.counts.length);
      w.u32(s.points.length / 4);
      for (const c of s.counts) w.u32(c);
      for (const v of s.points) w.f32(v);
    });
  }
  if (portals.length > 0) {
    w.section(TAG_PORT, 4 + PORT_BYTES * portals.length, () => {
      w.u32(portals.length);
      for (const p of portals) {
        w.vec(p.corner);
        w.vec(p.u);
        w.vec(p.v);
      }
    });
  }
  if (withMeshes && images.length > 0) {
    w.section(TAG_IMGS, imagesBytes(images), () => {
      w.u32(images.length);
      for (const im of images) {
        w.u32(im.width);
        w.u32(im.height);
        w.u32(im.channels);
        w.u32(im.colorSpace);
        w.raw(im.data);
        w.pad((4 - (im.data.length % 4)) % 4);
      }
    });
  }
  if (withMeshes) {
    for (const b of scene.bitmaps) {
      w.section(TAG_BMAP, bitmapBytes(b), () => {
        w.u32(b.format);
        w.u32(b.width);
        w.u32(b.height);
        w.u32(b.data.length);
        w.raw(b.data);
        w.pad((4 - (b.data.length % 4)) % 4);
      });
    }
  }
  const e = scene.environment;
  w.section(TAG_ENVR, ENVR_BYTES, () => {
    w.u32(e.kind);
    for (const v of [e.floor, e.horizon, e.zenith, e.strength, e.rotationDeg]) w.f32(v);
    w.vec(e.backgroundColor);
    w.u32(e.backgroundMode);
    w.u32(e.hdriMap);
    w.u32(e.backplateMap);
    w.u32(e.backplateFit);
    w.f32(e.skyTurbidity);
    w.f32(e.sunAzimuthDeg);
    w.f32(e.sunElevationDeg);
    for (const v of e.backplateRect) w.f32(v);
    w.u32(e.skyModel);
  });
  // W1: the pins, only when the environment has some (the bytes of before W1 otherwise).
  if (e.pins && e.pins.length > 0) {
    w.section(TAG_ENVP, 4 + ENVP_PIN_BYTES * e.pins.length, () => {
      w.u32(e.pins!.length);
      for (const p of e.pins!) {
        w.u32(p.shape);
        for (const v of [p.azDeg, p.elDeg, p.size[0], p.size[1], p.feather, p.stops]) w.f32(v);
        w.vec(p.color);
      }
    });
  }
  const f = scene.floor;
  w.section(TAG_FLOR, FLOR_BYTES, () => {
    w.u32(f.mode);
    w.f32(f.z);
    w.vec(f.color);
  });
  const r = scene.render;
  w.section(TAG_RNDR, renderBytes(r), () => {
    w.u32(r.width);
    w.u32(r.height);
    w.u32(r.maxSamples);
    w.u32(r.seed);
    w.f32(r.maxSeconds);
    w.f32(r.exposureEv);
    w.u32(r.tonemap);
    w.u32(r.maxDepth);
    w.f32(r.clampIndirect);
    w.u32(r.passes);
    w.u32(r.denoise);
    w.u32(r.causticPhotons);
    w.f32(r.causticRadius);
    w.f32(r.denoiseStrength);
    w.u32(r.pixelFilter);
    w.u32(r.edgeSupersample);
    if (renderBytes(r) >= RNDR_BYTES_ADAPTIVE) {
      w.u32(r.adaptive ?? 0);
      w.f32(r.noiseThreshold ?? 0);
    }
    if (renderBytes(r) >= RNDR_BYTES_GLASS) w.u32(Math.max(0, Math.min(1024, Math.round(r.glassDepth ?? 0))));
    if (renderBytes(r) === RNDR_BYTES_GUIDED) {
      w.u32((r.guiding ?? 0) >>> 0);
      w.u32(Math.max(0, Math.min(1024, Math.round(r.guideMemoryMb ?? 0))));
    }
  });
  // M3b: the materials' programs, last.
  for (const p of programs) {
    w.section(TAG_PROG, 4 + p.bytes.length, () => {
      w.u32(p.material);
      w.raw(p.bytes);
    });
  }
  if (w.length !== size) throw new Error(`RSB: wrote ${w.length} bytes, expected ${size}`);
  return w.bytes;
}

// ------------------------------------------------------------------ project

/** E5b-2: where a render of a region lies in its frame. */
export type SceneWindow = RegionWindow;

/** How the image is framed and sampled. */
export interface SceneView {
  /** L8: only these lights, and the environment or not (the viewport's solo, a view state; a render takes it only when chosen). */
  solo?: Solo | null;
  /** Image size in pixels. */
  width: number;
  height: number;
  maxSamples: number;
  maxSeconds: number;
  /** Background as alpha 0 (a transparent PNG), whatever the environment says. */
  transparent?: boolean;
  /** Camera to render through (default: the active one). */
  camera?: CameraId;
  /** The camera as a gesture has it right now (orbit, pan, zoom before the store hears of it). */
  cameraPatch?: Partial<Omit<CameraState, 'id'>>;
  /**
   * F1: the frames of a gesture: a traced lens's focus on a point or an object takes the engine's last answer for the
   * lens instead of solving it again (core/focus.ts `resolvedFocusDistance`).
   */
  focusFast?: boolean;
  /**
   * The viewport: the image covers a view of `viewW x viewH` CSS pixels in which the output
   * frame sits inset exactly as the preview draws it (`outputFrameRect`). Absent: the image is
   * the output frame itself (Render).
   */
  viewport?: { viewW: number; viewH: number };
  /**
   * O5, a shot of a focus stack through a lens that breathes: the sensor the image covers over the frame's (default 1), so
   * every shot has the framing of the camera's own focus (render/focus-stack.ts). The lens is still the frame's.
   */
  sensorScale?: number;
  /**
   * E5b-2, the render region: the image is `rect` of an output frame of `frameW × frameH` pixels (the width and height of this
   * view are the rect's). The camera's sensor is cut down to it (`withWindow`), so the image is those pixels of the frame.
   */
  window?: SceneWindow;
  /** The animation pose to render (default: the playhead's, when clips move anything). */
  pose?: Pose | null;
  /** `RNDR.max_depth` (default: the quality tier's bounces). */
  maxDepth?: number;
  /** `RNDR.clamp_indirect` (default 0: off). */
  clampIndirect?: number;
  /**
   * E14, `RNDR.glass_depth` from Advanced's glass bounces (core/render.ts `glassBouncesOf`: null the quality tier's, 0 off): the most
   * glass and mirror events of a path; then `maxDepth` counts only the diffuse and glossy ones and the clamp leaves a pure glass chain
   * whole. Default: the project's own setting. Off (0) writes the bytes of before.
   */
  glassBounces?: number | null;
  /**
   * K5, `RNDR.guiding`: render with path guiding (core/render.ts `guidingOf`: Advanced's switch On; Automatic guides nothing for now).
   * Only a Render sets it, never the live viewport. Default off: the bytes of before.
   */
  guiding?: boolean;
  /** `RNDR.seed` (default 0). */
  seed?: number;
  /** `RNDR.passes`: the exact passes the engine writes next to the image (AI-POST.md §7.4; default none). */
  passes?: readonly PassKey[];
  /** E5b-1, `RNDR.denoise` (core/caustics.ts `denoiseBits`; default 0). */
  denoise?: number;
  /** U11b, `RNDR.denoise_strength`: 0..1 (core/render.ts `denoiseFraction`; default 1). */
  denoiseStrength?: number;
  /** E11, `RNDR.pixel_filter` (core/antialias.ts `pixelFilterFields`; default 0, the box). */
  pixelFilter?: number;
  /** E11, `RNDR.edge_supersample`: 1..16 (default 1). */
  edgeSupersample?: number;
  /**
   * E10, `RNDR.adaptive` and `RNDR.noise_threshold`: adaptive sampling to this noise target (a fraction, core/render.ts
   * `noiseFraction`; 0: none, the samples or the time end it). Absent: every pixel alike, the bytes of before.
   */
  adaptive?: { noiseThreshold: number };
  /** E5b-1: the caustics switch and quality; Automatic is decided here, from the scene (core/caustics.ts). Default off. */
  caustics?: { mode: CausticsMode; quality: CausticsQuality };
  /**
   * M2a: write the textures (IMGS, the MATL texture blocks, the meshes' UVs) for an engine that reads them (M2b
   * turns it on from the engine's own word). Off by default: the bytes are those of before M2a.
   */
  textures?: boolean;
  /**
   * M3b: write each node material's program (PROG) for an engine that runs them (render/engine.ts `readsPrograms`);
   * only with `textures` (a program reads IMGS and the UVs). Off by default: a node material is the mean of its
   * outputs, as before.
   */
  programs?: boolean;
  /**
   * M3c: with `programs`, false for an engine that runs programs but not their pattern instructions (the Wood and
   * Fabric nodes, render/engine.ts `readsPatternNodes`): a node material with them is then the mean of its outputs.
   */
  patternNodes?: boolean;
  /**
   * E7b: with `programs`, false for an engine that does not run the instructions that look around a point (render/engine.ts
   * `readsSurroundings`): the part's sharp folds stand for its fillets and for what is near it.
   */
  surroundings?: boolean;
  /**
   * L5: write the IES lights as such (LGHT kind 5 and the IESP sections) for an engine that renders them (render/engine.ts
   * `readsIes`). Off by default: an IES light is the spot light that stands for it in Fast, which any engine reads.
   */
  ies?: boolean;
  /**
   * K3: write the interior cameras (the projection, the fields of view and the exterior factor at the end of CAMR, and
   * the parts hidden to the camera as `INST.flags` bit 2) for an engine that reads them (render/engine.ts
   * `readsCameras`). Off by default: an engine of before K3 shows every part and renders the standard camera, and the
   * page writes what it reads.
   */
  cameras?: boolean;
  /**
   * S3: write the drops (the drop shape, the mixes of shapes and the shape variation of the effects, the S3 fields of
   * FXAM) and the camera's front glass (GLAS) for an engine that draws them (render/engine.ts `readsDrops`). Off by
   * default: an effect of drops is written as spheres, a mix as its heaviest shape, and no front glass.
   */
  drops?: boolean;
  /**
   * S3b: write a front glass fed by the scene, drop by drop (the frame of its recorded simulation at the pose's instant:
   * the tail of GLAS), for an engine with bit 7 (render/engine.ts `readsGlassLayout`). Off by default: an engine of S3
   * would draw the coverage fields, which such a pane has at 0, so the page writes no such pane for it.
   */
  glassLayout?: boolean;
  /**
   * S3c: write the rain, dust and snow on the parts (the frame of their recorded simulation at the pose's instant: a
   * WETP section per instance of a recorded part) for an engine with bit 8 (render/engine.ts `readsWetParts`). Off by
   * default: an engine of before skips the section, and the page writes what it reads.
   */
  wetParts?: boolean;
  /**
   * S3d: and the drops in the air of that frame (the WETF section: drips and splashes falling), for an engine with bit 9
   * (render/engine.ts `readsWetFlight`); with `wetParts` only. Off by default: an engine of before skips it.
   */
  wetFlight?: boolean;
  /**
   * S3f: and the shapes of the drops on the parts (the shape tail of WETP), for an engine with bit 10 (render/engine.ts
   * `readsWetShapes`); with `wetParts` only. Off by default: an engine of before would ignore it and draw round caps.
   */
  wetShapes?: boolean;
  /**
   * S3e: and the rain, dust and snow on the studio floor (the WETG section), for an engine with bit 11 (render/engine.ts
   * `readsWetFloor`); with `wetParts` only. Off by default: an engine of before skips it and draws the floor dry.
   */
  wetFloor?: boolean;
  /**
   * S3e: and the set's fine samples as they are (two-byte resolutions: WTP2), for an engine with bit 12 (`readsWetFine`);
   * with `wetParts` only. Off by default: the page writes them coarser, as a WETP of one-byte resolutions.
   */
  wetFine?: boolean;
  /**
   * S3e: and the dust's motes (the motes tail of WETP), for an engine with bit 13 (`readsWetMotes`); with `wetParts`
   * only. Off by default: an engine of before ignores the tail and draws the layer alone.
   */
  wetMotes?: boolean;
  /** S4a: the engine's particle cap (default: core/effects.ts `engineParticleCap`, what Settings say here). */
  particleCap?: number;
  /**
   * S7: write the materials' nested-dielectric priorities (NEST: core/liquid.ts `renderedPriority`, the liquid inside its
   * glass) for an engine with bit 14 (render/engine.ts `readsNested`). Off by default: an engine of before skips the
   * section and draws the liquid against air where it touches the glass, and the page writes what it reads.
   */
  nested?: boolean;
  /**
   * N5: write the frame's motion (the MOTN section: the instances and the camera when the shutter closes) for an engine with
   * bit 20 (render/engine.ts `readsMotionBlur`), when the camera's shutter angle is above 0 and something moves in the
   * exposure (core/motion-blur.ts). The lights, the environment and the section are posed in the middle of the exposure.
   * Off by default: an engine of before skips the section and draws the frame sharp, and the page writes what it reads.
   */
  motionBlur?: boolean;
  /**
   * S1: write the scattered copies as SCAT sections (one mesh and a pose for each, 40 bytes) for an engine with bit 21
   * (render/engine.ts `readsScatter`). Off by default: the copies go as ordinary instances, which every engine reads.
   */
  scatter?: boolean;
  /**
   * S5: write the ambient volumes (the VOLM sections: haze, light shafts, ground fog) for an engine with bit 22
   * (render/engine.ts `readsVolumes`). Off by default: an engine of before skips them and renders clear air.
   */
  volumes?: boolean;
  /**
   * S6: write the baked smoke and steam (the SMOK sections) for an engine with bit 23 (render/engine.ts `readsSmoke`). Off by default:
   * an engine of before skips them and renders clear air.
   */
  smoke?: boolean;
  /**
   * S8: write the strands (the STRN sections: hair, fur, grass and fuzz as curves) for an engine with bit 25 (render/engine.ts
   * `readsStrands`). Off by default: an engine of before skips them and draws none.
   */
  strands?: boolean;
}

/** A scene and the identity of its geometry: an equal `meshKey` means the same MESH sections. */
export interface ProjectScene {
  scene: RsbScene;
  meshKey: string;
  /**
   * What each instance of `scene.instances` was made from, in the same order: the ids of the passes
   * (`partId` is the index + 1, `materialId` the RSB material index + 1; AI-POST.md §7.4). The Fast-mode
   * preview draws the same numbers (render/preview-passes.ts) from it.
   */
  ids: PassIds;
  /**
   * The project material of every RSB material, in RSB order (`materialId` `i + 1` is `materialOrder[i]`; null:
   * the neutral material of a part without one). What the AI guard's table is made from (`guardMaterials`).
   */
  materialOrder: (string | null)[];
}

/** An axis-aligned box. */
interface Bounds {
  min: [number, number, number];
  max: [number, number, number];
}

const localBounds = new WeakMap<RsbMesh, Bounds | null>();

/** The box of a mesh's positions (cached per mesh). */
function meshBounds(m: RsbMesh): Bounds | null {
  if (localBounds.has(m)) return localBounds.get(m)!;
  const p = m.positions;
  let b: Bounds | null = null;
  for (let i = 0; i + 2 < p.length; i += 3) {
    if (!b) b = { min: [p[i], p[i + 1], p[i + 2]], max: [p[i], p[i + 1], p[i + 2]] };
    for (let k = 0; k < 3; k++) {
      b.min[k] = Math.min(b.min[k], p[i + k]);
      b.max[k] = Math.max(b.max[k], p[i + k]);
    }
  }
  localBounds.set(m, b);
  return b;
}

/** `into` grown by the box `b` moved by the 3 × 4 rows of an instance (its eight corners). */
function extendBounds(into: Bounds | null, b: Bounds | null, rows: readonly number[]): Bounds | null {
  if (!b) return into;
  let out = into;
  for (let c = 0; c < 8; c++) {
    const v = [c & 1 ? b.max[0] : b.min[0], c & 2 ? b.max[1] : b.min[1], c & 4 ? b.max[2] : b.min[2]];
    const w: [number, number, number] = [0, 0, 0];
    for (let r = 0; r < 3; r++) w[r] = rows[r * 4] * v[0] + rows[r * 4 + 1] * v[1] + rows[r * 4 + 2] * v[2] + rows[r * 4 + 3];
    if (!out) out = { min: [...w], max: [...w] };
    else
      for (let k = 0; k < 3; k++) {
        out.min[k] = Math.min(out.min[k], w[k]);
        out.max[k] = Math.max(out.max[k], w[k]);
      }
  }
  return out;
}

/** `image.viewTransform` to `RNDR.tonemap`. */
export function tonemapFor(viewTransform: ProjectState['image']['viewTransform']): number {
  return viewTransform === 'STANDARD' ? TONEMAP_STANDARD : viewTransform === 'AGX' ? TONEMAP_AGX : TONEMAP_FILMIC;
}

/** Linear value of the preview's fallback grey (#b3b3b3) for a part without material. */
const FALLBACK_GREY = ((179 / 255 + 0.055) / 1.055) ** 2.4;

function rgbOf(v: unknown, fallback: readonly number[]): RsbVec {
  return Array.isArray(v) && v.length >= 3 && v.slice(0, 3).every((x) => typeof x === 'number' && Number.isFinite(x)) ? [v[0], v[1], v[2]] : [fallback[0], fallback[1], fallback[2]];
}

function num(v: unknown, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

/** Largest |g| of a scattering medium's Henyey–Greenstein phase (the engine clamps to it too). */
export const SCATTER_G_MAX = 0.9;

/** Absorption distance of a GLASS material without its own (`absorptionMm` of core/materials.ts). */
export const GLASS_ABSORPTION_MM = 50;

/**
 * A material instance with the semantics of rt-core: SIMPLE, WOOD and FABRIC as principled (wood
 * and fabric with the mean colour of their pattern, which `patternToRsb` sends; SIMPLE with its transmission,
 * opacity and anisotropy, E5), GLASS as kind 1 (clear glass: its colour after `absorptionMm`
 * millimetres inside, or a surface tint at 0; a thin wall with `walls` THIN; E9: a scattering
 * medium inside with `scatterMm`, `scatterColor` and `scatterG`, and dispersion with `abbe`),
 * EMISSIVE as kind 2 with radiance `colour x emitPower x EMIT_RADIANCE_PER_WATT` (the colour of a
 * black body at its temperature, normalised to its largest channel, or the colour given), sampled
 * as a light when it emits. The edge bevel (E6, `bevelRadiusMm`) goes to every family but the
 * emitter, which has none. Wear comes later (E7).
 */
export function materialToRsb(inst: MaterialInstance | null | undefined, opts: { program?: Program | null } = {}): RsbMaterial {
  const m = defaultMaterial();
  if (!inst) {
    m.baseColor = [FALLBACK_GREY, FALLBACK_GREY, FALLBACK_GREY];
    return m;
  }
  // M3a: a material of nodes is the means of its outputs: all an engine that does not run graphs gets, and the base of
  // the program (`opts.program`, PROG) for one that does (M3b): what it does not read point by point (the kind, the
  // absorption, the thin walls, the bevel radius). A program whose emission varies is no emitter: it reflects and
  // adds its emission where it has some, as Fast draws it.
  if (inst.graph) inst = { ...inst, ...flattenGraph(inst.graph, !(opts.program && emissionVaries(opts.program))) };
  const p = inst.params;
  if (inst.family !== 'EMISSIVE') m.bevelMm = Math.max(0, num(inst.bevelRadiusMm, 0));
  switch (inst.family) {
    case 'SIMPLE':
      m.baseColor = rgbOf(p.baseColor, [0.8, 0.8, 0.8]);
      m.metallic = clamp01(num(p.metallic, 0));
      // M4: the edge tint of a metal; the colour is then its reflectivity. A material without it keeps Schlick.
      if (Array.isArray(p.edgeTint) && m.metallic > 0) m.edgeTint = rgbOf(p.edgeTint, [1, 1, 1]).slice(0, 3).map(clamp01) as RsbVec;
      m.roughness = clamp01(num(p.roughness, 0.5));
      m.coat = clamp01(num(p.coat, 0));
      m.coatRoughness = clamp01(num(p.coatRoughness, 0.03));
      m.ior = Math.max(1, num(p.ior, 1.5));
      m.transmission = clamp01(num(p.transmission, 0));
      m.opacity = clamp01(num(p.opacity, 1));
      m.anisotropy = clamp01(num(p.anisotropic, 0));
      m.film = coatingOf(p) ?? undefined;
      break;
    case 'GLASS':
      m.kind = MATERIAL_GLASS;
      m.baseColor = rgbOf(p.baseColor, [1, 1, 1]);
      m.roughness = clamp01(num(p.roughness, 0));
      m.ior = Math.max(1, num(p.ior, 1.52));
      m.transmission = clamp01(num(p.transmission, 1));
      m.absorptionMm = Math.max(0, num(p.absorptionMm, GLASS_ABSORPTION_MM));
      m.flags = p.walls === 'THIN' ? MATERIAL_FLAG_THIN : 0;
      // E9: a scattering medium inside the solid (mean free path, albedo, direction) and the
      // dispersion of the glass (its Abbe number). A project without them writes the defaults.
      m.scatterMm = Math.max(0, num(p.scatterMm, 0));
      m.scatterColor = rgbOf(p.scatterColor, [1, 1, 1]).map(clamp01) as RsbVec;
      m.scatterG = Math.min(SCATTER_G_MAX, Math.max(-SCATTER_G_MAX, num(p.scatterG, 0)));
      m.abbe = Math.max(0, num(p.abbe, 0));
      m.film = coatingOf(p) ?? undefined;
      break;
    case 'WOOD': {
      const a = rgbOf(p.woodColor1, [0.56, 0.38, 0.21]);
      const b = rgbOf(p.woodColor2, [0.3, 0.18, 0.09]);
      m.baseColor = [a[0] * 0.6 + b[0] * 0.4, a[1] * 0.6 + b[1] * 0.4, a[2] * 0.6 + b[2] * 0.4];
      m.roughness = clamp01(num(p.roughness, 0.45));
      m.coat = clamp01(num(p.coat, 0));
      m.coatRoughness = 0.03;
      break;
    }
    case 'FABRIC': {
      m.baseColor = fabricMeanColor(p);
      m.roughness = clamp01(num(p.roughness, 0.75));
      m.coat = clamp01(num(p.coat, 0));
      m.coatRoughness = clamp01(num(p.coatRoughness, 0.05));
      break;
    }
    case 'WOVEN': {
      // M5a: the flat colour and roughness an engine without the woven material draws; the engine that has it takes both from the threads.
      m.baseColor = wovenMeanColor(p);
      m.roughness = clamp01(num(p.fibreRoughness, WOVEN_DEFAULTS.fibreRoughness));
      break;
    }
    case 'EMISSIVE': {
      m.kind = MATERIAL_EMISSIVE;
      m.baseColor = [0.03, 0.03, 0.03];
      m.roughness = 0.4;
      m.emission = p.emitKind === 'COLOR' ? rgbOf(p.emitColor, [1, 1, 1]) : (kelvinToRgb(num(p.temperature, 5600)) as RsbVec);
      m.emissionPower = Math.max(0, num(p.emitPower, 50)) * EMIT_RADIANCE_PER_WATT;
      m.flags = m.emissionPower > 0 ? MATERIAL_FLAG_LIGHT : 0;
      break;
    }
  }
  return m;
}

/** M3b: the emission or its strength is not a constant of the program (it varies over the part). */
export function emissionVaries(p: Program): boolean {
  const at = (k: string) => p.outputs[OUTPUT_KEYS.indexOf(k)];
  return [at('emission'), at('emissionStrength')].some((o) => o.kind === 'F' || o.kind === 'V');
}

const programCache = new WeakMap<MaterialGraph, Program | null>();

/**
 * M3b: the program a node material is written as for an engine that runs them: its graph compiled (cached per graph
 * object); null when it does not compile or a value of it is not finite (the RSB holds finite numbers only): the
 * material is then its mean alone.
 */
export function graphProgram(g: MaterialGraph): Program | null {
  const hit = programCache.get(g);
  if (hit !== undefined) return hit;
  const { program } = compileGraph(g);
  const ok = program && Number.isFinite(program.absorptionMm) && program.consts.every((x) => Number.isFinite(x)) ? program : null;
  programCache.set(g, ok);
  return ok;
}

/** S4a: an effect's own material (data/effects.ts) as the engine's. */
export function effectMaterialToRsb(m: EffectMaterial): RsbMaterial {
  const out = defaultMaterial();
  out.kind = m.kind === 'GLASS' ? MATERIAL_GLASS : MATERIAL_PRINCIPLED;
  out.baseColor = [m.baseColor[0], m.baseColor[1], m.baseColor[2]];
  out.roughness = clamp01(m.roughness);
  out.ior = Math.max(1, m.ior);
  out.transmission = clamp01(m.transmission);
  out.absorptionMm = Math.max(0, m.absorptionMm);
  out.flags = m.thin ? MATERIAL_FLAG_THIN : 0;
  return out;
}

/** S4a: the material an effect renders with: a catalogue material by key, or its own. */
export function effectMaterial(state: ProjectState, e: AmbientEffect): RsbMaterial {
  const inst = e.material ? instanceFromPreset(`fx:${e.id}`, e.material, state.scene.partSizeMm) : null;
  return inst ? materialToRsb(inst) : effectMaterialToRsb(e.ownMaterial);
}

/**
 * One light of the resolved rig: placed like the preview places it (`lightFrame`: around the rig pivot, aimed at
 * it or at its own aim, turned by its roll), its power converted to the engine's units. Rect / disk (an ellipse is
 * the disk of the same area: the engine has no ellipse) with `areaLightFlux`; a sun's power is its irradiance;
 * a point, and an area light of shape SPHERE, are kind 3 (a glowing sphere of diameter `size_x`) and a spot kind 4
 * (the same inside a cone of `spread_deg` with a soft edge of `angle_deg`), both with `pointLightFlux` (L4).
 * `LightInstance.angle` and `angle_deg` of a sun are both degrees (0.545 is the real sun's angular diameter, as
 * in the recipes). A light that casts no shadow has LIGHT_FLAG_NO_SHADOW. A rect or disk the camera sees (`camera`) has
 * LIGHT_FLAG_CLEAR_FIELD too (L1): it reads as a soft disc, never as a panel with edges.
 */
export function lightToRsb(state: ProjectState, l: LightInstance, opts: { ies?: boolean; parts?: readonly NodeId[]; goboImage?: (id: string) => number } = {}): RsbLight {
  const shaped = withShape(lightToRsbControlled(state, l, opts), l, opts.goboImage);
  return shaped;
}

/** L11: the light with its profile and gobo, when it has any the engine reads (a panel's or a spot's). */
function withShape(rsb: RsbLight, l: LightInstance, goboImage?: (id: string) => number): RsbLight {
  if (!hasLightShaping(l) || (rsb.kind !== LIGHT_RECT && rsb.kind !== LIGHT_DISK && rsb.kind !== LIGHT_SPOT)) return rsb;
  const spot = rsb.kind === LIGHT_SPOT;
  const p = profileValues(l.profile);
  const g = goboValues(l.gobo);
  const id = g ? goboImageId(g) : null;
  const image = g && id && goboImage ? goboImage(id) : -1;
  const shape: RsbLightShape = {
    edge: spot ? 0 : p.edge,
    hot: p.hot,
    barnDeg: spot ? 0 : p.barn,
    barnSoft: spot ? 0 : p.barnSoft,
    gridDeg: spot ? 0 : p.grid,
    ...(g && image >= 0 ? { gobo: { image, fovDeg: g.fov, depth: spot ? 0 : g.depth, rotationDeg: g.rotation, blur: g.blur } } : {}),
  };
  const plain = shape.edge === 0 && shape.hot === 0 && shape.barnDeg === 0 && shape.gridDeg === 0 && !shape.gobo;
  return plain ? rsb : { ...rsb, shape };
}

function lightToRsbControlled(state: ProjectState, l: LightInstance, opts: { ies?: boolean; parts?: readonly NodeId[] }): RsbLight {
  const rsb = lightKindToRsb(state, l, opts);
  // L8: its weights and links, when it has any. The parts are the scene's instances, in order (`opts.parts`: the part each is of).
  if (!hasLightControl(l)) return rsb;
  const w = lightWeights(l);
  const set = (link: PartLink | undefined): RsbPartSet | undefined => {
    if (!link) return undefined;
    const members = new Set(partsUnder(state, link.parts));
    const ids: number[] = [];
    (opts.parts ?? []).forEach((node, i) => {
      if (members.has(node)) ids.push(i);
    });
    if (link.floor) ids.push(LINK_FLOOR);
    return { include: link.mode === 'include', ids };
  };
  const lit = set(l.link);
  const shadow = set(l.shadowLink);
  return { ...rsb, link: { diffuse: w.diffuse, specular: w.specular, ...(lit ? { lit } : {}), ...(shadow ? { shadow } : {}) } };
}

function lightKindToRsb(state: ProjectState, l: LightInstance, opts: { ies?: boolean }): RsbLight {
  const size = state.scene.partSizeMm || 1;
  const frame = lightFrame(state, l);
  const pos = frame.position;
  const dir = frame.forward;
  // Without a roll the engine squares the world's Z to the axis itself (what every file before L4 says); a light
  // straight up or down, or turned, gets its own up.
  const up: RsbVec = !l.roll && Math.abs(dir[2]) < 0.9999 ? [0, 0, 1] : [frame.up[0], frame.up[1], frame.up[2]];
  const flags = (l.glossy ? LIGHT_FLAG_GLOSSY : 0) | (l.camera ? LIGHT_FLAG_CAMERA : 0) | (l.shadow === false ? LIGHT_FLAG_NO_SHADOW : 0);
  const color: RsbVec = [l.color[0], l.color[1], l.color[2]];
  if (l.type === 'SUN') {
    return { ...defaultLight(), kind: LIGHT_SUN, position: pos, direction: dir, up, color, power: Math.max(0, l.power) * SUN_IRRADIANCE_PER_POWER, spreadDeg: 180, angleDeg: Math.max(0, l.angle), flags };
  }
  if (isSphereLike(l)) {
    const diameter = Math.max(0, l.size) * size;
    const power = pointLightFlux(Math.max(0, l.power), state.scene.partSizeMm);
    // L5: an IES light whose profile reads is that profile for an engine that has IES lights (`opts.ies`), and for one that
    // has not, the spot light that stands for it in Fast (core/ies.ts `iesSpot`); one whose file does not read is a point.
    const profile = l.type === 'IES' && l.ies ? iesProfileOf(l.ies.text) : null;
    if (profile && opts.ies) {
      return { kind: LIGHT_IES, position: pos, direction: dir, up, sizeX: diameter, sizeY: diameter, color, power, spreadDeg: 180, angleDeg: 0, flags, ies: l.ies!.text };
    }
    const approx = profile ? iesSpot(profile) : null;
    const spot = l.type === 'SPOT' || approx !== null;
    const cone = approx ? Math.min(179, approx.cone) : Math.min(179, Math.max(1, l.spread));
    const blend = approx ? approx.blend : Math.min(1, Math.max(0, l.blend ?? SPOT_DEFAULTS.blend));
    return {
      kind: spot ? LIGHT_SPOT : LIGHT_POINT,
      position: pos,
      direction: dir,
      up,
      sizeX: diameter,
      sizeY: diameter,
      color,
      power,
      spreadDeg: spot ? cone : 180,
      // A spot's soft edge in degrees, inward from the edge of its cone.
      angleDeg: spot ? (blend * cone) / 2 : 0,
      flags,
    };
  }
  const w = Math.max(1e-3, l.size) * size;
  const h = Math.max(1e-3, l.shape === 'SQUARE' || l.shape === 'DISK' ? l.size : l.sizeY) * size;
  const disk = l.shape === 'DISK' || l.shape === 'ELLIPSE';
  const sizeX = l.shape === 'ELLIPSE' ? Math.sqrt(w * h) : w;
  return {
    kind: disk ? LIGHT_DISK : LIGHT_RECT,
    position: pos,
    direction: dir,
    up,
    sizeX,
    sizeY: disk ? sizeX : h,
    color,
    power: areaLightFlux(Math.max(0, l.power), state.scene.partSizeMm),
    spreadDeg: Math.min(180, Math.max(1, l.spread)),
    angleDeg: defaultLight().angleDeg,
    flags: l.camera ? flags | LIGHT_FLAG_CLEAR_FIELD : flags,
  };
}

export { CLOTH_SPAN_MM, MAX_KNOTS, WOOD_ANISOTROPY, WOOD_RING_SPAN_MM } from '../core/pattern-recipe';

/**
 * The procedural pattern of a material instance (E6, `PATN`; null for the families without one), as
 * rt_core::pattern draws it. Wood: its two colours, `ringDensity` rings per 100 mm (physical: the ring spacing is
 * `100 / ringDensity` mm times `woodScale`, whatever the part's size), contrast, variation, noises, pores and figure;
 * fibres at full strength and the roughness stretched along the grain; its knots (only woods with rings have them:
 * `knotCount` 0 elsewhere), placed by the material's seed. Fallbacks are FAMILY_PARAMS' and, for the recipe-only
 * fields, those of a diffuse-porous wood. Cloth: warp and weft colours, `threadCount` threads per cm (physical: the
 * thread spacing is `10 / threadCount` mm whatever the part's size), its relief, its yarn's twist (none on carbon tows
 * and mesh) and its weave; the fuzz is not drawn.
 */
export function patternToRsb(inst: MaterialInstance | null | undefined, _partSizeMm: number, material: number): RsbPattern | null {
  // M3a: a material of nodes has no pattern (its graph is its program, M3b, or the means of its outputs).
  if (!inst || inst.graph) return null;
  const seed = inst.wear?.seed;
  const recipe = inst.family === 'WOOD' ? woodRecipe(inst.params, seedOf(seed)) : inst.family === 'FABRIC' ? fabricRecipe(inst.params, seedOf(seed)) : inst.family === 'WOVEN' ? wovenRecipe(inst.params, seedOf(seed)) : null;
  return recipe ? { material, kind: recipe.kind, colorA: recipe.colorA, colorB: recipe.colorB, scaleMm: recipe.scaleMm, params: recipe.params, variant: recipe.variant, seed: recipe.seed } : null;
}

/**
 * The camera for an image of `width x height` pixels. Without `viewport` it is the output
 * frame: the 36 mm sensor on the longer side, as the engine assumes. With it, the image covers
 * the whole viewport and the output frame sits inset where the preview draws it, so the sensor
 * (and an orthographic width, and a panorama's fields of view) grows by the viewport over the frame.
 * K3: the camera rendered is `renderedCamera` (the straight verticals: level, with the lens shift
 * that keeps the frame), and a panorama writes its projection and fields of view (core/panorama.ts).
 */
export function cameraToRsb(cam0: CameraState, outW: number, outH: number, width: number, height: number, viewport?: { viewW: number; viewH: number }): RsbCamera {
  const cam = renderedCamera(cam0);
  let sensorMm = SENSOR_MM;
  let orthoWidth = cam.orthoWidth;
  // K3: the output frame inside the image, in the image's proportions (for a panorama's fields of view).
  let frameW = width;
  let frameH = height;
  if (viewport && viewport.viewW > 0 && viewport.viewH > 0) {
    const frame = outputFrameRect(viewport.viewW, viewport.viewH, outW, outH);
    const outAspect = outW > 0 && outH > 0 ? outW / outH : 16 / 9;
    // Millimetres of sensor per CSS pixel of the viewport, then per image pixel.
    const mmPerCss = outAspect >= 1 ? SENSOR_MM / frame.width : SENSOR_MM / frame.height;
    const mmPerPx = (mmPerCss * viewport.viewW) / Math.max(1, width);
    sensorMm = mmPerPx * Math.max(width, height);
    orthoWidth = (cam.orthoWidth * viewport.viewW) / frame.width;
    frameW = (frame.width * width) / viewport.viewW;
    frameH = (frame.height * height) / viewport.viewH;
  }
  const ortho = cam.projection === 'ORTHOGRAPHIC';
  const panoramic = isPanoramic(cam.projection);
  const lens = cam.projection === 'PERSPECTIVE' && cam.optics && !isNeutralOptics(cam.optics) ? lensToRsb(cam.optics, outW, outH) : null;
  // F1: the sensor of a viewport's image covers the frame and what lies around it; a traced lens is still the frame's
  // (its rims, the corner its artistic distortion is measured against), so the Full view and the render agree.
  if (lens?.prescription && sensorMm !== SENSOR_MM) lens.frameSensorMm = SENSOR_MM;
  const fov = panoramic ? panoramaFov(cam, frameW, frameH, width, height) : null;
  return {
    position: cameraPosition(cam),
    target: [cam.target[0], cam.target[1], cam.target[2]],
    up: [0, 0, 1],
    focalMm: Math.max(1, cam.focalMm),
    sensorMm,
    fstop: Math.max(0, cam.fstop),
    focusDist: Math.max(0, cam.focusDistance),
    ortho,
    orthoWidth: Math.max(1e-3, orthoWidth),
    ...(lens ? { lens } : {}),
    ...(fov ? { projection: projectionCode(cam.projection), fovXDeg: Math.min(MAX_FOV_DEG, fov.x), fovYDeg: Math.min(MAX_FOV_DEG, fov.y) } : {}),
  };
}

/**
 * E5b-2: whether a render of a region can be traced as a window of the sensor: a perspective camera without a traced lens or
 * a front glass (whose drops are laid out over the whole frame). Otherwise the whole frame is rendered and the region cut out.
 */
export function windowSupported(state: ProjectState, view: Pick<SceneView, 'camera' | 'cameraPatch'>, pose: Pose | null | undefined = undefined): boolean {
  const { cam } = viewCamera(state, view, pose === undefined ? currentPose(state) : pose);
  const seen = renderedCamera(cam);
  return seen.projection === 'PERSPECTIVE' && !seen.optics?.traced && !frontGlassOf(seen.optics);
}

/**
 * E5b-2: the camera of a frame cut down to the window `win`: the same millimetres per pixel as the frame, the sensor as
 * large as the window's longer side, and a lens shift (the camera's own added) to the window's centre. The frame's other
 * optics (its bokeh, its filters, the field the lens is measured against) are the frame's.
 */
export function withWindow(camera: RsbCamera, win: SceneWindow | undefined, outW: number, outH: number): RsbCamera {
  if (!win) return camera;
  const sensor = windowSensor({ x: win.x, y: win.y, w: win.w, h: win.h }, win.frameW, win.frameH, SENSOR_MM);
  const base = camera.lens ?? lensToRsb(OPTICS_NEUTRAL, outW, outH);
  return { ...camera, sensorMm: sensor.sensorMm, lens: { ...base, shiftXMm: base.shiftXMm + sensor.shiftXMm, shiftYMm: base.shiftYMm + sensor.shiftYMm } };
}

/** O5: the camera with its sensor `scale` times as large (a traced lens keeps the frame it was made for, as in F1). */
export function withSensorScale(camera: RsbCamera, scale: number | undefined): RsbCamera {
  if (scale === undefined || scale === 1 || !(scale > 0) || !Number.isFinite(scale)) return camera;
  // The shift moves the same frame on the same image circle: it grows with it.
  const lens = camera.lens ? { ...camera.lens, shiftXMm: camera.lens.shiftXMm * scale, shiftYMm: camera.lens.shiftYMm * scale, ...(camera.lens.prescription && !camera.lens.frameSensorMm ? { frameSensorMm: SENSOR_MM } : {}) } : undefined;
  return { ...camera, sensorMm: camera.sensorMm * scale, ...(lens ? { lens } : {}) };
}

/**
 * S3: the GLAS fields of a front glass: its knobs, the rest the pane's fixed values (data/front-glass.ts). S3b: with
 * the frame of a recorded simulation, its drops and motes one by one (no coverage, the cap angle it was recorded with).
 */
export function glassToRsb(g: FrontGlass, frame?: GlassFrame & { capAngleDeg: number }): RsbGlass {
  const F = FRONT_GLASS_FIXED;
  if (frame) {
    return {
      flags: 0,
      distanceMm: Math.max(0, g.distanceMm),
      seed: Math.max(0, Math.round(g.seed)) >>> 0,
      dropCoverage: 0,
      dropSizeMm: 0,
      dropSizeVar: F.dropSizeVar,
      contactAngleDeg: Math.min(175, Math.max(5, frame.capAngleDeg)),
      ior: F.ior,
      dustCoverage: 0,
      dustSizeMm: F.dustSizeMm,
      dustSizeVar: F.dustSizeVar,
      dustOpacity: F.dustOpacity,
      layout: { drops: frame.drops, motes: frame.motes },
    };
  }
  return {
    flags: 0,
    distanceMm: Math.max(0, g.distanceMm),
    seed: Math.max(0, Math.round(g.seed)) >>> 0,
    dropCoverage: Math.min(0.9, Math.max(0, g.drops)),
    dropSizeMm: Math.min(50, Math.max(0, g.dropSizeMm)),
    dropSizeVar: F.dropSizeVar,
    contactAngleDeg: F.contactAngleDeg,
    ior: F.ior,
    dustCoverage: Math.min(0.5, Math.max(0, g.dust)),
    dustSizeMm: F.dustSizeMm,
    dustSizeVar: F.dustSizeVar,
    dustOpacity: F.dustOpacity,
  };
}

/** Widest field of view the engine reads (`CAMR.fov_x_deg`, rt-core `MAX_FOV_DEG`). */
export const MAX_FOV_DEG = 3600;

/**
 * O2: the scene the engine reads to tell what it makes of a camera's traced lens (`rt_scene_lens_info`, the
 * launcher's /api/lens/info): the camera and its LENS section for an output frame of `outW × outH`, nothing else.
 */
export function lensInfoRsb(cam: CameraState, outW: number, outH: number): Uint8Array {
  const camera = cameraToRsb(cam, outW, outH, outW, outH);
  return writeRsb({
    camera,
    materials: [],
    meshes: [],
    instances: null,
    lights: [],
    environment: defaultEnvironment(),
    floor: defaultFloor(),
    render: { ...defaultRender(), width: Math.max(1, outW), height: Math.max(1, outH) },
    bitmaps: [],
  });
}

/**
 * G11: the scene the engine reads to prepare a camera's optics for the graphics card (`rt_scene_camera_gpu`, render/gpu/camera.ts):
 * the camera with its LENS and GLAS, for the render's frame, nothing else, and at a fixed place: what the engine prepares (the traced
 * lens's focusing and pupil bounds, the pupil, the filters, the pane's drops) does not depend on where the camera stands.
 */
export function cameraGpuRsb(scene: Pick<RsbScene, 'camera' | 'render'>): Uint8Array {
  return writeRsb({
    camera: { ...scene.camera, position: [0, -1000, 0], target: [0, 0, 0], up: [0, 0, 1] },
    materials: [],
    meshes: [],
    instances: null,
    lights: [],
    environment: defaultEnvironment(),
    floor: defaultFloor(),
    render: { ...defaultRender(), width: Math.max(1, scene.render.width), height: Math.max(1, scene.render.height) },
    bitmaps: [],
  });
}

/** Half the diagonal of the output frame on the reference sensor (36 mm along its longer side), mm. */
export function frameFieldMm(outW: number, outH: number): number {
  const aspect = outW > 0 && outH > 0 ? outW / outH : 16 / 9;
  const [w, h] = aspect >= 1 ? [SENSOR_MM, SENSOR_MM / aspect] : [SENSOR_MM * aspect, SENSOR_MM];
  return Math.hypot(w, h) / 2;
}

/**
 * The LENS section of a camera's optics (O1) for an output frame of `outW × outH`: the field effects (cat's eye,
 * swirl, chromatic aberration) grow towards the frame's corner whatever part of the viewport the image covers. The
 * pictures come from core/aperture.ts; one that has not been read yet is left out (the iris draws the shape) until
 * it arrives. The onion-ring texture is a modulation the camera's amplitude scales; the others apply as they are.
 */
export function lensToRsb(o: CameraOptics, outW: number, outH: number): RsbLens {
  const composed = o.traced ? composeLens(o.traced) : null;
  const mask = o.mask ? (getAperturePicture(o.mask) ?? null) : null;
  const texture = o.texture ? (getAperturePicture(o.texture) ?? null) : null;
  const amount = o.texture === 'onion_rings' ? o.onionAmplitude : 1;
  const picture = mask || texture ? combinePictures(mask, texture, amount) : null;
  const kind = mask ? MASK_APERTURE : texture ? MASK_TEXTURE : MASK_NONE;
  const blades = o.blades >= 3 ? Math.min(18, Math.round(o.blades)) : 0;
  const unit = (v: number) => Math.min(1, Math.max(0, v));
  return {
    blades,
    roundness: unit(o.roundness),
    rotationDeg: o.rotationDeg,
    profile: LENS_PROFILE[o.profile] ?? 0,
    profileParam: unit(o.profileParam),
    // A mirror lens's central obstruction and an anamorphic adapter's squeeze are the traced lens's own.
    obstruction: Math.min(0.95, Math.max(0, composed ? Math.max(o.obstruction, composed.obstruction) : o.obstruction)),
    catsEye: unit(o.catsEye),
    // With a traced lens, the thin lens's squeeze does not apply (the engine desqueezes by what it traces).
    squeeze: Math.min(4, Math.max(1, composed ? composed.squeeze : o.squeeze)),
    shiftXMm: o.shiftXMm,
    shiftYMm: o.shiftYMm,
    // O4: a traced lens has its own tilt (the simple lens's, which the engine ignored with a traced lens before O4,
    // does not apply to it), and a lens with cylinders none.
    tiltDeg: Math.min(45, Math.max(-45, composed ? (tracedLensTilts(o.traced!) ? (o.tracedTiltDeg ?? 0) : 0) : o.tiltDeg)),
    tiltAxisDeg: composed ? (o.tracedTiltAxisDeg ?? 0) : o.tiltAxisDeg,
    caAmount: unit(o.caAmount),
    swirl: unit(o.swirl),
    fieldMm: frameFieldMm(outW, outH),
    maskKind: kind,
    maskWidth: picture ? APERTURE_SIZE : 0,
    maskHeight: picture ? APERTURE_SIZE : 0,
    mask: picture ?? new Uint8Array(0),
    ...(filtersOf(o).length > 0 ? { filters: filtersToRsb(filtersOf(o)) } : {}),
    ...(o.traced && composed ? { prescription: prescriptionToRsb(o.traced, composed) } : {}),
  };
}

/**
 * The LENS prescription of a camera's traced lens (O2): the surfaces of `composed` (core/traced-lens.ts
 * `composeLens`: the catalogue's, with the person's coating and variable gap, an adapter in front of its lens) as
 * the engine reads them, and the artistic overrides. rt-core's tests convert the catalogue the same way.
 */
export function prescriptionToRsb(t: TracedLens, composed: ComposedLens): RsbPrescription {
  const kindOf = (s: LensSurface): number => {
    switch (s.kind) {
      case 'plane':
        return SURFACE_KIND.plane;
      case 'asphere':
        return SURFACE_KIND.asphere;
      case 'cylinder':
        return s.axis === 'x' ? SURFACE_KIND.cylinderX : SURFACE_KIND.cylinderY;
      case 'mirror':
        return SURFACE_KIND.mirror;
      default:
        return SURFACE_KIND.sphere;
    }
  };
  const focus = composed.focus;
  const unitOr = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, Number.isFinite(v) ? v : 0));
  const squeeze = composed.squeezeFocus;
  return {
    stop: composed.stop,
    focusMode: squeeze ? FOCUS_MODE.anamorphic : focus.mode === 'internal' ? FOCUS_MODE.internal : focus.mode === 'floating' ? FOCUS_MODE.floating : FOCUS_MODE.unit,
    fNumberMin: composed.fNumberMin,
    magnification: composed.magnification,
    distortion: unitOr(t.distortion, -1, 1),
    vignetting: unitOr(t.vignetting, 0, 1),
    spherical: unitOr(t.spherical, -1, 1),
    breathing: unitOr(t.breathing, -1, 1),
    moving: (squeeze ? [squeeze] : (focus.moving ?? [])).map((m) => ({ surface: m.surface, base: m.dBase, near: m.dNear })),
    surfaces: composed.surfaces.map((s) => {
      const a = s.kind === 'asphere' ? (s.asphere?.coefficients ?? []) : [];
      return {
        kind: kindOf(s),
        radius: s.r ?? 0,
        thickness: s.d ?? 0,
        nd: s.glass?.nd ?? 1,
        vd: s.glass?.vd ?? 0,
        semiAperture: s.semiAperture ?? 0,
        coating: s.coating === null ? 0 : SURFACE_COATING[s.coating],
        conic: s.kind === 'asphere' ? (s.asphere?.conic ?? 0) : 0,
        aspheric: [a[0] ?? 0, a[1] ?? 0, a[2] ?? 0, a[3] ?? 0],
      };
    }),
  };
}

/** The LENS filter slots of a camera's filters (O3a): the type's kind, the grade, the tint (zeros: the type's own). */
export function filtersToRsb(filters: readonly LensFilter[]): RsbLensFilter[] {
  return filters.slice(0, LENS_FILTER_SLOTS).map((f) => {
    const type = lensFilterType(f.type);
    return {
      kind: type?.kind ?? 0,
      grade: Math.min(2, Math.max(0, f.grade)),
      tint: type?.tint && f.tint ? [f.tint[0], f.tint[1], f.tint[2]] : [0, 0, 0],
      angleDeg: type?.angle ? f.angleDeg : 0,
      points: type?.points ? (f.points === 4 || f.points === 8 ? f.points : 6) : 0,
    };
  });
}

/** The 3 x 4 rows of a column-major Mat4. */
export function matrixRows(m: Mat4): number[] {
  return [m[0], m[4], m[8], m[12], m[1], m[5], m[9], m[13], m[2], m[6], m[10], m[14]];
}

/** Derived meshes (flat shading, face-material groups), cached per registry entry. */
const derived = new WeakMap<MeshData, Map<string, RsbMesh>>();

/** The triangles of each material of a part with face materials, in order of first appearance. */
function faceGroups(node: SceneNode, triangles: number): { material: string | null; tris: number[] }[] {
  const per = new Array<string | null>(triangles).fill(node.material ?? null);
  for (const f of node.faceMaterials ?? []) for (let t = f.start; t < f.start + f.count && t < triangles; t++) per[t] = f.material;
  const groups: { material: string | null; tris: number[] }[] = [];
  const index = new Map<string | null, number>();
  for (let t = 0; t < triangles; t++) {
    let g = index.get(per[t]);
    if (g === undefined) {
      g = groups.push({ material: per[t], tris: [] }) - 1;
      index.set(per[t], g);
    }
    groups[g].tris.push(t);
  }
  return groups;
}

/** A sub-mesh of some triangles, its vertices compacted. */
function subMesh(data: MeshData, tris: readonly number[], flat: boolean): RsbMesh {
  const remap = new Map<number, number>();
  const indices = new Uint32Array(tris.length * 3);
  for (let i = 0; i < tris.length; i++) {
    for (let k = 0; k < 3; k++) {
      const v = data.indices[tris[i] * 3 + k];
      let r = remap.get(v);
      if (r === undefined) {
        r = remap.size;
        remap.set(v, r);
      }
      indices[i * 3 + k] = r;
    }
  }
  const positions = new Float32Array(remap.size * 3);
  const normals = flat ? new Float32Array(0) : new Float32Array(remap.size * 3);
  const uvs = data.uvs ? new Float32Array(remap.size * 2) : undefined;
  const uvs2 = data.uvs && data.uvs2 ? new Float32Array(remap.size * 2) : undefined;
  for (const [v, r] of remap) {
    positions.set(data.positions.subarray(v * 3, v * 3 + 3), r * 3);
    if (!flat) normals.set(data.normals.subarray(v * 3, v * 3 + 3), r * 3);
    if (uvs && data.uvs) uvs.set(data.uvs.subarray(v * 2, v * 2 + 2), r * 2);
    if (uvs2 && data.uvs2) uvs2.set(data.uvs2.subarray(v * 2, v * 2 + 2), r * 2);
  }
  return { positions, normals, indices, materialId: 0, ...(uvs ? { uvs } : {}), ...(uvs2 ? { uvs2 } : {}) };
}

function partMeshes(node: SceneNode, data: MeshData): { key: string; mesh: RsbMesh; material: string | null; tris?: readonly number[] }[] {
  const flat = node.smooth === false;
  const base = `${node.mesh!.id}|${flat ? 'f' : 's'}`;
  let cache = derived.get(data);
  if (!cache) {
    cache = new Map();
    derived.set(data, cache);
  }
  if (!node.faceMaterials?.length) {
    let mesh = cache.get(base);
    if (!mesh) {
      // Flat shading: zero normals, which the engine reads as "use the face normal".
      mesh = { positions: data.positions, normals: flat ? new Float32Array(0) : data.normals, indices: data.indices, materialId: 0, ...(data.uvs ? { uvs: data.uvs } : {}), ...(data.uvs2 ? { uvs2: data.uvs2 } : {}) };
      cache.set(base, mesh);
    }
    return [{ key: base, mesh, material: node.material ?? null }];
  }
  const groups = faceGroups(node, data.indices.length / 3);
  const sig = groups.map((g) => g.tris.length).join(',') + ':' + JSON.stringify(node.faceMaterials.map((f) => [f.start, f.count]));
  return groups.map((g, i) => {
    const key = `${base}|${sig}|${i}`;
    let mesh = cache!.get(key);
    if (!mesh) {
      mesh = subMesh(data, g.tris, flat);
      cache!.set(key, mesh);
    }
    return { key, mesh, material: g.material, tris: g.tris };
  });
}

/** RGBA rows as rows of `channels` bytes per pixel (1: the red, a grey image's value; 3: RGB; 4: as they are). */
export function channelsOf(rgba: Uint8Array, channels: number): Uint8Array {
  if (channels === 4) return rgba;
  const n = rgba.length / 4;
  const out = new Uint8Array(n * channels);
  for (let i = 0; i < n; i++) for (let c = 0; c < channels; c++) out[i * channels + c] = rgba[4 * i + c];
  return out;
}

/** The slots whose image is colour (decoded from sRGB by the engine); the others are data. */
const SRGB_SLOTS: readonly TextureSlotKey[] = ['color', 'emission'];

/**
 * M2a: a material's textures as its MATL texture block: every slot with the mapping it uses (its own or the
 * shared one) and its image's index (`imageFor`, which may say -1: not decoded), the labels with their frames.
 */
export function texturesToRsb(t: MaterialTextures, imageFor: (id: string, colorSpace: number) => number): RsbTextures {
  const slots = TEXTURE_SLOTS.map((k): RsbTextureSlot => {
    const s = t[k];
    if (!s) return noTextureSlot();
    const m = slotMapping(t, k);
    return {
      image: imageFor(s.image.id, SRGB_SLOTS.includes(k) ? IMAGE_SRGB : IMAGE_LINEAR),
      projection: PROJECTION_CODES[m.projection],
      axis: AXIS_CODES[m.axis],
      uvSet: m.uvSet,
      sizeMm: m.sizeMm,
      rotationDeg: m.rotationDeg,
      offset: [m.offset[0], m.offset[1]],
      repeat: [m.repeat[0], m.repeat[1]],
      wrap: WRAP_CODES[m.wrap],
      channel: CHANNEL_CODES[s.channel],
      flags: (s.invert ? SLOT_FLAG_INVERT : 0) | (s.cutout ? SLOT_FLAG_CUTOUT : 0) | (s.height ? SLOT_FLAG_HEIGHT : 0),
      strength: s.strength,
      cutoff: s.cutoff,
    };
  });
  const tint = t.emission?.tint ?? [1, 1, 1];
  const labels = t.labels.map((l): RsbLabel => {
    const f = labelFrame(l, l.image.width / l.image.height);
    return { image: imageFor(l.image.id, IMAGE_SRGB), origin: f.origin, u: f.u, v: f.v, normal: f.normal, widthMm: f.width, heightMm: f.height, depthMm: f.depth, roughness: l.roughness, coat: l.coat, relief: l.relief };
  });
  return { slots, emissionTint: [tint[0], tint[1], tint[2]], labels };
}

/** The pose the preview shows (core/animation.ts playheadPose): the playhead's, when clips exist and it moved. */
export function currentPose(state: ProjectState): Pose | null {
  return playheadPose(state);
}

/**
 * The camera a view renders and the frame it takes (what `projectScene` writes): the one asked for, the shot's when an
 * animation poses it, then a gesture's live view or the camera looked through (`cameraPatch`); the frame of a viewport
 * image is the image of the camera on screen, with its ratio (U13): a camera looked through has its own (F1: it used to
 * take the active camera's, and the Full view showed another picture than the one the click was picked on), the shot's
 * camera of an animation the output's. Its focus distance is the one it resolves to as it is now (F1, core/focus.ts:
 * a point or an object it follows, from the camera and the scene at the pose; `focusFast` for a gesture's frames).
 */
export function viewCamera(state: ProjectState, view: Pick<SceneView, 'camera' | 'cameraPatch' | 'focusFast'>, pose: Pose | null): { cam: CameraState; frame: CameraAspect } {
  const chosen = (view.camera && state.camera.cameras[view.camera]) || activeCamera(state);
  let cam: CameraState = chosen;
  if (!view.camera && pose?.camera) {
    const base = state.camera.cameras[pose.camera.camera] ?? chosen;
    cam = { ...base, ...pose.camera, id: base.id };
  }
  if (view.cameraPatch) cam = { ...cam, ...view.cameraPatch };
  const frame = view.cameraPatch?.aspect ?? chosen.aspect;
  cam = { ...cam, focusDistance: resolvedFocusDistance(state, cam, pose, { fast: view.focusFast === true }) };
  return { cam, frame };
}

/**
 * F1: the scene the engine reads to tell what a view's pixel shows (`rt_scene_pick`, focus with a click): the camera of
 * `view` exactly as `projectScene` writes it (the pose, the camera looked through, the viewport's frame inset in its
 * image), at the view's size, and nothing else: the engine gives the chief ray of a point of that image, and the
 * viewport finds what it meets.
 */
export function focusPickRsb(state: ProjectState, view: Pick<SceneView, 'width' | 'height' | 'camera' | 'cameraPatch' | 'viewport' | 'pose' | 'sensorScale'>): Uint8Array {
  const pose = view.pose === undefined ? currentPose(state) : view.pose;
  const width = Math.max(1, Math.min(MAX_DIMENSION, Math.round(view.width)));
  const height = Math.max(1, Math.min(MAX_DIMENSION, Math.round(view.height)));
  const { cam, frame } = viewCamera(state, view, pose);
  return writeRsb({
    camera: withSensorScale(cameraToRsb(cam, frame.w, frame.h, width, height, view.viewport), view.sensorScale),
    materials: [],
    meshes: [],
    instances: null,
    lights: [],
    environment: defaultEnvironment(),
    floor: defaultFloor(),
    render: { ...defaultRender(), width, height },
    bitmaps: [],
  });
}

/**
 * S3b: the scene the engine reads to lay out a view's front glass (`rt_scene_glass`): the camera of `view` as
 * `projectScene` writes it, with its front glass even when nothing is on it by hand (a pane fed by the scene, or one
 * without drops: the engine still says where the pane is and how much of it the rays cross), and nothing else. Null when
 * the camera has no front glass switched on, or is panoramic.
 */
export function glassPaneRsb(state: ProjectState, view: Pick<SceneView, 'width' | 'height' | 'camera' | 'cameraPatch' | 'viewport' | 'pose'>): Uint8Array | null {
  const pose = view.pose === undefined ? currentPose(state) : view.pose;
  const width = Math.max(1, Math.min(MAX_DIMENSION, Math.round(view.width)));
  const height = Math.max(1, Math.min(MAX_DIMENSION, Math.round(view.height)));
  const { cam, frame } = viewCamera(state, view, pose);
  const g = cam.optics?.frontGlass;
  if (!g?.on || isPanoramic(cam.projection)) return null;
  const camera = cameraToRsb(cam, frame.w, frame.h, width, height, view.viewport);
  camera.glass = glassFromScene(g) ? { ...glassToRsb(g), dropCoverage: 0, dustCoverage: 0 } : glassToRsb(g);
  return writeRsb({
    camera,
    materials: [],
    meshes: [],
    instances: null,
    lights: [],
    environment: defaultEnvironment(),
    floor: defaultFloor(),
    render: { ...defaultRender(), width, height },
    bitmaps: [],
  });
}

/**
 * S3b: the scene the engine lays out camera `cameraId`'s front glass for the render's frame (its aspect, as the render
 * sees it: the square of the pane the simulation of the scene's rain wets), and the axes of that pane as the engine
 * makes them from the camera it writes (right, up, forward). Null without a front glass switched on.
 */
export function glassFrameRsb(state: ProjectState, cameraId: string): { rsb: Uint8Array; axes: PaneAxes } | null {
  const cam = state.camera.cameras[cameraId];
  if (!cam) return null;
  const rsb = glassPaneRsb(state, { width: cam.aspect.w, height: cam.aspect.h, camera: cameraId, pose: null });
  if (!rsb) return null;
  const { cam: seen, frame } = viewCamera(state, { camera: cameraId }, null);
  const c = cameraToRsb(seen, frame.w, frame.h, cam.aspect.w, cam.aspect.h);
  return { rsb, axes: paneAxes(c.position, c.target, c.up) };
}

/** The engine's scene for a project state and a view. */
export function projectScene(project: ProjectState, view: SceneView): ProjectScene {
  // E7c: what is painted on the parts is laid over their materials as nodes (core/paint-graph.ts), so that it is drawn by the
  // programs and the images the engine already reads.
  const painted = paintedState(project);
  const pose = view.pose === undefined ? currentPose(painted) : view.pose;
  const width = Math.max(1, Math.min(MAX_DIMENSION, Math.round(view.width)));
  const height = Math.max(1, Math.min(MAX_DIMENSION, Math.round(view.height)));

  const { cam, frame } = viewCamera(painted, view, pose);
  const camera = withWindow(withSensorScale(cameraToRsb(cam, frame.w, frame.h, width, height, view.viewport), view.sensorScale), view.window, frame.w, frame.h);
  // M5b: the fuzz of the fabrics, for a camera: how much of it the distance keeps, and the sheen it takes the place of (core/fuzz.ts).
  const fuzz = view.strands ? planFuzz(painted, { eye: [camera.position[0], camera.position[1], camera.position[2]], pixelAngle: pixelAngleOf(camera.focalMm, camera.sensorMm, Math.max(width, height)), ...(camera.ortho ? { pixelMm: camera.orthoWidth / Math.max(1, width) } : {}) }) : null;
  const state = fuzz ? withFuzzBlend(painted, fuzz) : painted;
  // N5: when the shutter is open for a while the frame has three poses: the opening (the frame's own), the middle (what does
  // not blur) and the closing (what moves).
  const shutter = view.motionBlur ? shutterPoses(painted, pose, view.camera) : null;
  const motion: RsbMotion = { instances: [] };
  if (shutter) {
    const closing = cameraToRsb(viewCamera(painted, view, shutter.close).cam, frame.w, frame.h, width, height, view.viewport);
    const differs = (a: readonly number[], b: readonly number[]) => a.some((v, k) => v !== b[k]);
    if (differs(closing.position, camera.position) || differs(closing.target, camera.target) || differs(closing.up, camera.up)) motion.cameraClose = { position: closing.position, target: closing.target, up: closing.up };
  }
  // What does not blur is posed once, in the middle of the exposure.
  const still = shutter ? shutter.mid : pose;
  // S3: the front glass, for an engine that draws it (not through a panoramic camera, which has no front element).
  // S3b: one fed by the scene goes drop by drop (the frame of its recording the pose shows), for an engine that reads
  // that; without a recording it is a dry pane, which changes nothing and is left out.
  const glass = view.drops && !isPanoramic(cam.projection) ? frontGlassOf(cam.optics) : null;
  if (glass && !glassFromScene(glass)) camera.glass = glassToRsb(glass);
  else if (glass && view.glassLayout) {
    const frame = recordedGlass(state, pose, cam.id);
    if (frame) camera.glass = glassToRsb(glass, frame);
  }
  // K3: the exterior factor of the camera ray, and the panorama, only for an engine that reads them.
  const exterior = exteriorOf(state.environment.exterior);
  if (view.cameras && exterior !== 1) camera.exterior = exterior;
  if (!view.cameras) {
    delete camera.projection;
    delete camera.fovXDeg;
    delete camera.fovYDeg;
  }

  // Geometry: a mesh per distinct (mesh, shading, face groups), an instance per visible part.
  const nodes = state.scene.nodes;
  // The world matrix of a node as `at` poses it (cached per pose).
  const worldsOf = (at: Pose | null): ((id: NodeId) => Mat4) => {
    const worlds = new Map<NodeId, Mat4>();
    const world = (id: NodeId): Mat4 => {
      const hit = worlds.get(id);
      if (hit) return hit;
      const node = nodes[id];
      const p = at?.nodes[id];
      const local = p ? mat4Compose(p.position, p.rotation, p.scale) : localMatrix(node);
      const m = node.parent && nodes[node.parent] ? mat4Multiply(world(node.parent), local) : local;
      worlds.set(id, m);
      return m;
    };
    return world;
  };
  const worldOf = worldsOf(pose);
  const worldClose = shutter ? worldsOf(shutter.close) : null;
  const visible = (id: NodeId): boolean => {
    for (let n: SceneNode | undefined = nodes[id]; n; n = n.parent ? nodes[n.parent] : undefined) {
      if (!(pose?.nodes[n.id]?.visible ?? n.visible)) return false;
    }
    return true;
  };
  // N1: what the FADE clips leave of a part's opacity: its own and its ancestors', multiplied (1 without fades).
  const opacityOf = (id: NodeId): number => {
    let o = 1;
    for (let n: SceneNode | undefined = nodes[id]; n; n = n.parent ? nodes[n.parent] : undefined) o *= pose?.nodes[n.id]?.opacity ?? 1;
    return o;
  };

  const materials: RsbMaterial[] = [];
  const patterns: RsbPattern[] = [];
  const materialOrder: (string | null)[] = [];
  const materialIndex = new Map<string | null, number>();
  // M2a: the texture images in IMGS order, one per image and colour space, when the scene carries textures.
  const images: RsbImage[] = [];
  const imageIds: string[] = [];
  const imageIndex = new Map<string, number>();
  const imageFor = (id: string, colorSpace: number): number => {
    const key = `${id}|${colorSpace}`;
    let i = imageIndex.get(key);
    if (i === undefined) {
      const im = getImage(id);
      const channels = im?.channels ?? 4;
      // The pixels are decoded before the scene is written (io/texture-pixels.ts); without them the slot is empty.
      i = im?.rgba8 ? images.push({ width: im.width, height: im.height, channels, colorSpace, data: channelsOf(im.rgba8, channels) }) - 1 : -1;
      imageIndex.set(key, i);
      if (i >= 0) imageIds.push(key);
    }
    return i;
  };
  // L11: a gobo's picture as a linear grey image of IMGS (the luminance of a colour one), once per image.
  const goboFor = (id: string): number => {
    const key = `${id}|gobo`;
    let i = imageIndex.get(key);
    if (i === undefined) {
      const im = getImage(id);
      i = -1;
      if (im?.rgba8) {
        const grey = new Uint8Array(im.width * im.height);
        for (let k = 0; k < grey.length; k++) grey[k] = Math.round(0.2126 * im.rgba8[4 * k] + 0.7152 * im.rgba8[4 * k + 1] + 0.0722 * im.rgba8[4 * k + 2]);
        i = images.push({ width: im.width, height: im.height, channels: 1, colorSpace: IMAGE_LINEAR, data: grey }) - 1;
        imageIds.push(key);
      }
      imageIndex.set(key, i);
    }
    return i;
  };
  // M3b: the programs of the node materials, for an engine that runs them (they read IMGS and the UVs: textures on).
  const programs: RsbProgram[] = [];
  // N1: a material the animation changes (its colour, its opacity), and a part's fade on top: a copy of the material
  // for each opacity a part wears it at. Without fades every key is the material's id, as before.
  const fadedIndex = new Map<string, number>();
  // E7: the wear of a material is a graph over it (core/wear-graph.ts), drawn by an engine that runs programs; a
  // material that varies per part has a copy for each variant its parts fall in, with that variant's program.
  const wornIndex = new Map<string, number>();
  const posed = new Map<number, MaterialInstance>();
  const readsVertical = new Set<number>();
  const programOf = (graph: MaterialGraph | null): Program | null => {
    const compiled = view.programs && view.textures && graph ? graphProgram(graph) : null;
    if (!compiled || (view.patternNodes === false && compiled.uses.patterns)) return null;
    return view.surroundings === false ? withoutSurroundings(compiled) : compiled;
  };
  // E7b: where the scene's vertical is in a part's own space, for a program that reads it (the dust of the wear): null
  // for a part that stands upright. From the part as it stands, not as a clip or a simulation holds it: the dust a part
  // has gathered moves with it.
  const standing = new Map<NodeId, Mat4>();
  const verticalOf = (id: NodeId): [number, number, number] | null => {
    const v = normalize(transformDirection(mat4Invert(worldMatrix(state, id, standing)), [0, 0, 1])).map((x) => Math.round(x * 1000) / 1000 + 0) as [number, number, number];
    return !v.every(Number.isFinite) || (v[0] === 0 && v[1] === 0 && v[2] > 0) ? null : v;
  };
  const pushProgram = (program: Program, material: number) => programs.push({ material, bytes: encodeProgram(program, (ref, k) => imageFor(ref.id, program.images[k].srgb ? IMAGE_SRGB : IMAGE_LINEAR)) });
  const baseFor = (key: string | null, mp: Pose['materials'][string] | undefined): number => {
    let i = materialIndex.get(key);
    if (i === undefined) {
      const inst = key ? posedMaterial(state.materials[key], mp) : null;
      const program = programOf(inst ? drawnGraph(inst) : null);
      const m = materialToRsb(inst, { program });
      if (view.textures && key) m.textures = texturesToRsb(state.materials[key].textures, imageFor);
      i = materials.push(m) - 1;
      if (program) pushProgram(program, i);
      if (program?.sceneUp !== undefined) readsVertical.add(i);
      // A wood or a fabric of the family drawn through its wear's program draws its pattern there (its Wood or
      // Fabric node), not twice.
      const pattern = program && inst && !inst.graph ? null : patternToRsb(inst, state.scene.partSizeMm, i);
      if (pattern) patterns.push(pattern);
      materialOrder.push(key);
      materialIndex.set(key, i);
      if (inst) posed.set(i, inst);
    }
    return i;
  };
  /**
   * The copy of material `i` part `part` of variant `variant` wears: the same material, its wear's noises moved, and
   * (E7b) the scene's vertical where the part, turned, has it.
   */
  const wornFor = (i: number, key: string | null, variant: number, part: NodeId): number => {
    const inst = posed.get(i);
    const up = part && readsVertical.has(i) ? verticalOf(part) : null;
    if (!inst || (variant === 0 && !up)) return i;
    const wk = `${i}|${variant}|${up?.join(',') ?? ''}`;
    let wi = wornIndex.get(wk);
    if (wi === undefined) {
      const graph = variant === 0 ? drawnGraph(inst) : wearGraph(inst, variant);
      const upright = graph && programs.some((p) => p.material === i) ? programOf(graph) : null;
      const program = upright && up ? withSceneUp(upright, normalize(up)) : upright;
      if (!program) wi = i;
      else {
        wi = materials.push({ ...materials[i] }) - 1;
        pushProgram(program, wi);
        materialOrder.push(key);
      }
      wornIndex.set(wk, wi);
    }
    return wi;
  };
  const materialFor = (id: string | null, partOpacity = 1, part = ''): number => {
    const key = id && state.materials[id] ? id : null;
    const mp = key ? pose?.materials[key] : undefined;
    const i = wornFor(baseFor(key, mp), key, key ? wearVariant(state.materials[key], part) : 0, part);
    const opacity = (mp?.opacity ?? 1) * partOpacity;
    if (!(opacity < 1)) return i;
    const fk = `${i}|${opacity}`;
    let fi = fadedIndex.get(fk);
    if (fi === undefined) {
      const m: RsbMaterial = { ...materials[i] };
      // A cut-out lets the light through with probability 1 - opacity; an emitter, which has no coverage, dims.
      if (m.kind === MATERIAL_EMISSIVE) m.emissionPower *= opacity;
      else m.opacity *= opacity;
      fi = materials.push(m) - 1;
      // The copy draws like its material: the same pattern (wood, fabric) and program (a graph).
      const pattern = patterns.find((p) => p.material === i);
      if (pattern) patterns.push({ ...pattern, material: fi });
      const program = programs.find((p) => p.material === i);
      if (program) programs.push({ ...program, material: fi });
      materialOrder.push(key);
      fadedIndex.set(fk, fi);
    }
    return fi;
  };

  // Q1: the cutting plane where the animation has put it, for an engine that cuts (every one this version ships).
  const cutting = resolveSection(state.section, pose?.sectionOffsetMm ?? 0);

  const meshes: RsbMesh[] = [];
  const meshKeys: string[] = [];
  const meshIndex = new Map<string, number>();
  const instances: RsbInstance[] = [];
  const passInstances: PassInstance[] = [];
  // S3c: what each instance is made of: its part and that part's triangles (all of them, or a face group's).
  const instanceParts: { node: NodeId; tris: readonly number[] | null }[] = [];
  let casterBounds: Bounds | null = null;
  let litEmitter = false;
  for (const id of allParts(state)) {
    const own = nodes[id];
    if (!own.mesh || !visible(id)) continue;
    // N1: a part faded out all the way is not there (nor its shadow), like a hidden one.
    const partOpacity = opacityOf(id);
    if (!(partOpacity > 0)) continue;
    // S9: a cloth part with a recorded frame at the pose is drawn with that frame's sheet (the MESH carries it: an engine
    // of any version draws it). S7: a recorded liquid shows the surface of the frame the pose says (core/liquid.ts).
    const cloth = posedCloth(state, id, pose);
    const posedMesh = own.liquid ? posedLiquidMesh(state, pose, id) : null;
    const node = cloth?.node ?? (posedMesh ? { ...own, mesh: { ...own.mesh, id: posedMesh } } : own);
    const data = cloth?.data ?? getMesh(node.mesh!.id);
    if (!data || data.indices.length === 0) continue;
    const rows = matrixRows(worldOf(id));
    // N5: where the part is when the shutter closes (nothing is written for a part that does not move).
    const closeRows = worldClose ? matrixRows(worldClose(id)) : null;
    const moves = closeRows !== null && closeRows.some((v, k) => v !== rows[k]);
    for (const part of partMeshes(node, data)) {
      const materialId = materialFor(part.material, partOpacity, id);
      let mi = meshIndex.get(part.key);
      if (mi === undefined) {
        // The instances carry the materials. A mesh names material 0, valid in any scene that has
        // a mesh, so meshes the workers keep across updates never point past a shorter MATL list.
        mi = meshes.push({ ...part.mesh, materialId: 0 }) - 1;
        meshIndex.set(part.key, mi);
        meshKeys.push(part.key);
      }
      // Q1: the studio around the product (a set's backdrop, floor and cards) is not cut by the section.
      // K3: a part hidden to the camera, for an engine that reads it.
      const flags = (cutting && partIsExempt(state, id) ? INSTANCE_NO_SECTION : 0) | (view.cameras && hiddenToCamera(state, id) ? INSTANCE_NO_CAMERA : 0);
      if (moves) motion.instances.push({ instance: instances.length, transform: closeRows! });
      instances.push({ mesh: mi, transform: rows, materialId, flags });
      passInstances.push({ node: id, material: part.material, materialId: materialId + 1 });
      instanceParts.push({ node: id, tris: part.tris ?? null });
      // Automatic caustics: where the glass and polished metal are (E5b-1).
      if (view.caustics?.mode === 'AUTO') {
        const m = materials[materialId];
        if (isCaster(m)) casterBounds = extendBounds(casterBounds, meshBounds(meshes[mi]), rows);
        if (m.kind === MATERIAL_EMISSIVE && m.flags & MATERIAL_FLAG_LIGHT) litEmitter = true;
      }
    }
  }
  // S1: the scattered copies, after every instance of the parts (the engine's numbering: the file's instances, then each set's
  // copies in order): as SCAT sections (one mesh, a pose each) for an engine that reads them, else as ordinary instances.
  const scatterSets: RsbScatter[] = [];
  for (const r of visibleScatters(state)) {
    const source = nodes[r.source];
    const data = source?.mesh ? getMesh(source.mesh.id) : undefined;
    const partOpacity = opacityOf(r.target);
    if (!source || !data || data.indices.length === 0 || !(partOpacity > 0)) continue;
    for (const part of partMeshes(source, data)) {
      const materialId = materialFor(part.material, partOpacity, r.source);
      let mi = meshIndex.get(part.key);
      if (mi === undefined) {
        mi = meshes.push({ ...part.mesh, materialId: 0 }) - 1;
        meshIndex.set(part.key, mi);
        meshKeys.push(part.key);
      }
      // The copies are as visible to the section and to the camera as the part they lie on.
      const flags = (cutting && partIsExempt(state, r.target) ? INSTANCE_NO_SECTION : 0) | (view.cameras && hiddenToCamera(state, r.target) ? INSTANCE_NO_CAMERA : 0);
      if (view.scatter) scatterSets.push({ mesh: mi, materialId, flags, poses: r.poses.map((p) => ({ position: p.position, rotation: p.rotation, scale: p.scale })) });
      else for (const p of r.poses) instances.push({ mesh: mi, transform: poseRows(p), materialId, flags });
      const pass: PassInstance = { node: r.source, material: part.material, materialId: materialId + 1 };
      const made = { node: r.source, tris: part.tris ?? null };
      for (let i = 0; i < r.poses.length; i++) {
        passInstances.push(pass);
        instanceParts.push(made);
      }
    }
  }
  // A scene without parts still needs no material; one with parts always has its materials.

  // The resolved rig, posed like the preview poses it.
  const lights: RsbLight[] = [];
  // The sky's sun is the rig's (first) sun light: SPEC §3.4, "sky and sun from the sun light".
  let toSun: RsbVec | null = null;
  // K8: the light groups, when their passes are asked for.
  const groupIds = (view.passes ?? []).some((k) => (LIGHT_PASS_KEYS as readonly PassKey[]).includes(k)) ? groupIndexes(lightGroupsOf(state)) : null;
  const lightGroupList: number[] = [];
  for (const l0 of state.studio.lights) {
    const lp = still?.lights[l0.id];
    const l = lp ? { ...l0, power: lp.power, color: lp.color, az: lp.az, el: lp.el, enabled: lp.enabled } : l0;
    if (!l.enabled || !(l.power > 0)) continue;
    // L8: a solo that was asked for (the viewport's, or the render's when it was chosen) leaves out the other lights.
    if (!litUnderSolo(view.solo, l0.id)) continue;
    const light = lightToRsb(state, l, { ies: view.ies === true, parts: instanceParts.map((p) => p.node), goboImage: goboFor });
    if (l.type === 'SUN' && !toSun) toSun = [-light.direction[0], -light.direction[1], -light.direction[2]];
    lights.push(light);
    if (groupIds) lightGroupList.push(groupIds.light(l.id));
  }

  // S4a: the ambient effects, each with a material of its own after the parts' (its passes' materialId).
  const cap = view.particleCap ?? engineParticleCap();
  const effects: RsbEffect[] = [];
  for (const e of state.effects) {
    // S5: a volume is air, not particles: no material, no FXAM (it has its own section below).
    if (!e.enabled || isAirEffect(e)) continue;
    const materialId = materials.push(effectMaterial(state, e)) - 1;
    materialOrder.push(null);
    effects.push(effectFxam(state, e, materialId, cap, view.drops === true));
  }
  // S5: the ambient volumes (haze, light shafts, ground fog), for an engine that reads them: the box around the scene and the camera.
  const volumes: RsbVolume[] = view.volumes ? activeVolumes(state, [camera.position[0], camera.position[1], camera.position[2]]).map((v) => ({ kind: v.kind, min: [v.min[0], v.min[1], v.min[2]], max: [v.max[0], v.max[1], v.max[2]], sigmaT: v.sigmaT, albedo: [v.albedo[0], v.albedo[1], v.albedo[2]], g: v.g, baseZ: v.baseZ, height: v.height })) : [];

  // S6: the baked smoke and steam at the frame the playhead shows, for an engine that reads them.
  const smoke: RsbSmoke[] = view.smoke ? activeSmoke(state).map((g) => ({ min: [g.min[0], g.min[1], g.min[2]], max: [g.max[0], g.max[1], g.max[2]], sigmaMax: g.sigmaMax, albedo: [g.albedo[0], g.albedo[1], g.albedo[2]], g: g.g, frame: g.frame })) : [];

  // S8: the strands of the parts, for an engine that reads them: their points and fibre, and the material of the part they grow on.
  const strandSets: RsbStrands[] = [];
  if (view.strands) {
    for (const r of [...visibleStrands(state), ...(fuzz ? fuzz.parts.flatMap((p) => resolveFuzz(state, p) ?? []) : [])]) {
      const target = nodes[r.target];
      const data = target?.mesh ? getMesh(target.mesh.id) : undefined;
      const partOpacity = opacityOf(r.target);
      if (!target || !data || data.indices.length === 0 || !(partOpacity > 0)) continue;
      const first = partMeshes(target, data)[0];
      if (!first) continue;
      const materialId = materialFor(first.material, partOpacity, r.target);
      strandSets.push({ materialId, fibre: { color: [r.fibre.color[0], r.fibre.color[1], r.fibre.color[2]], melanin: r.fibre.melanin, eta: r.fibre.eta, betaM: r.fibre.betaM, betaN: r.fibre.betaN, tiltDeg: r.fibre.tiltDeg }, counts: r.counts, points: r.points, key: r.key });
    }
  }

  // Q1: the cutting plane, as it goes to the engine (`cutting`, resolved before the instances).
  const section: RsbSection | null = cutting ? { normal: [cutting.normal[0], cutting.normal[1], cutting.normal[2]], distance: cutting.distance, cap: cutting.cap } : null;

  const env = state.environment;
  const flat = env.kind === 'FLAT';
  // The engine's flat environment is grey: the colour's luminance.
  const grey = 0.2126 * env.color[0] + 0.7152 * env.color[1] + 0.0722 * env.color[2];
  // The bitmaps: the HDRI when it lights, the background image when it shows (and is loaded).
  const bitmaps: RsbBitmap[] = [];
  const imageKeys: string[] = [];
  const hdri = env.kind === 'HDRI' && env.hdri ? getImage(env.hdri.id) : undefined;
  const hdriMap = hdri && (hdri.format === 'HDR' || hdri.format === 'EXR') ? bitmaps.push({ format: hdri.format === 'HDR' ? BITMAP_HDR : BITMAP_EXR, width: 0, height: 0, data: hdri.bytes }) - 1 : NO_BITMAP;
  if (hdriMap !== NO_BITMAP) imageKeys.push(env.hdri!.id);
  const plate = !view.transparent && env.background === 'BACKPLATE' && env.backplate ? getImage(env.backplate.id) : undefined;
  // L6: a GRADIENT background is an image made from its two colours, stretched over the output frame.
  const gradient = !view.transparent && env.background === 'GRADIENT' ? gradientPixels(env.gradient.top, env.gradient.bottom) : null;
  const backplateMap = plate?.rgba8
    ? bitmaps.push({ format: BITMAP_RGBA8, width: plate.width, height: plate.height, data: plate.rgba8 }) - 1
    : gradient
      ? bitmaps.push({ format: BITMAP_RGBA8, width: GRADIENT_COLUMNS, height: GRADIENT_ROWS, data: gradient }) - 1
      : NO_BITMAP;
  if (backplateMap !== NO_BITMAP) imageKeys.push(gradient ? `gradient:${[...env.gradient.top, ...env.gradient.bottom].join(',')}` : env.backplate!.id);
  // Without a sun light the sky's sun is the environment's own, placed like a light (camera-relative); N1: where a
  // SUN_ARC has put it.
  const skySun = still?.skySun ?? env.skySun;
  const sun = toSun ?? polar(toWorldAzimuth(skySun.az), skySun.el, 1);
  const sunLength = Math.hypot(sun[0], sun[1], sun[2]) || 1;
  // The output frame inside a viewport image: the background image fits it.
  let backplateRect: [number, number, number, number] = [0, 0, 1, 1];
  if (view.viewport && view.viewport.viewW > 0 && view.viewport.viewH > 0) {
    const f = outputFrameRect(view.viewport.viewW, view.viewport.viewH, frame.w, frame.h);
    backplateRect = [f.x / view.viewport.viewW, f.y / view.viewport.viewH, (f.x + f.width) / view.viewport.viewW, (f.y + f.height) / view.viewport.viewH];
  }
  const environment: RsbEnvironment = {
    kind: flat ? ENV_FLAT : env.kind === 'SKY' ? ENV_SKY : env.kind === 'HDRI' ? ENV_HDRI : ENV_STUDIO,
    floor: flat ? grey : DOME_FLOOR,
    horizon: flat ? grey : DOME_HORIZON,
    zenith: flat ? grey : DOME_ZENITH,
    // L8: a solo without the environment puts it out.
    strength: view.solo && !view.solo.environment ? 0 : Math.max(0, env.strength),
    rotationDeg: still ? still.envRotationDeg : env.rotationDeg,
    backgroundColor: [env.color[0], env.color[1], env.color[2]],
    backgroundMode: view.transparent
      ? BACKGROUND_TRANSPARENT
      : env.background === 'COLOR'
        ? BACKGROUND_COLOR
        : env.background === 'TRANSPARENT'
          ? BACKGROUND_TRANSPARENT
          : env.background === 'BACKPLATE' || env.background === 'GRADIENT'
            ? BACKGROUND_BACKPLATE
            : BACKGROUND_ENVIRONMENT,
    hdriMap,
    backplateMap,
    backplateFit: gradient || env.backplateFit === 'STRETCH' ? BACKPLATE_STRETCH : env.backplateFit === 'FIT' ? BACKPLATE_FIT : BACKPLATE_FILL,
    // Each model clamps the turbidity to its own range (the physical sky 1 to 10, the classic one 1.7 to 10).
    skyTurbidity: Number.isFinite(env.skyTurbidity) ? Math.min(10, Math.max(1, env.skyTurbidity)) : DEFAULT_TURBIDITY,
    skyModel: env.skyModel === 'CLASSIC' ? SKY_MODEL_CLASSIC : SKY_MODEL_PHYSICAL,
    // W1: the pins that are on, and nothing at all when there are none (the field stays out of the scene).
    ...pinFields(env),
    sunAzimuthDeg: (Math.atan2(sun[1], sun[0]) * 180) / Math.PI,
    sunElevationDeg: (Math.asin(Math.max(-1, Math.min(1, sun[2] / sunLength))) * 180) / Math.PI,
    backplateRect,
  };

  // The preview's floor is a shadow catcher (a shadow on nothing), shown when floor and shadow are on.
  const floor: RsbFloor = { ...defaultFloor(), mode: state.studio.floor && state.studio.shadow && state.scene.roots.length > 0 ? FLOOR_SHADOW_CATCHER : FLOOR_NONE };

  const quality = state.render.quality;
  const render: RsbRender = {
    ...defaultRender(),
    width,
    height,
    maxSamples: Math.max(0, Math.round(view.maxSamples)),
    maxSeconds: Math.max(0, view.maxSeconds),
    exposureEv: state.image.exposureEv,
    tonemap: tonemapFor(state.image.viewTransform),
    maxDepth: view.maxDepth !== undefined && view.maxDepth > 0 ? Math.round(view.maxDepth) : quality === 'CUSTOM' ? DEFAULT_MAX_DEPTH : (QUALITY_PRESETS[quality]?.bounces ?? DEFAULT_MAX_DEPTH),
    clampIndirect: Math.max(0, view.clampIndirect ?? 0),
    seed: Math.max(0, Math.round(view.seed ?? 0)) >>> 0,
    passes: passMask(view.passes ?? []),
    denoise: Math.max(0, Math.round(view.denoise ?? 0)) >>> 0,
    denoiseStrength: Number.isFinite(view.denoiseStrength) ? Math.max(0, Math.min(1, view.denoiseStrength!)) : 1,
    pixelFilter: Math.max(0, Math.round(view.pixelFilter ?? 0)) >>> 0,
    edgeSupersample: Math.max(1, Math.min(16, Math.round(Number.isFinite(view.edgeSupersample) ? view.edgeSupersample! : 1))),
    adaptive: view.adaptive ? 1 : 0,
    noiseThreshold: view.adaptive && Number.isFinite(view.adaptive.noiseThreshold) ? Math.max(0, Math.min(1, view.adaptive.noiseThreshold)) : 0,
    glassDepth: Math.min(1024, glassBouncesOf(view.glassBounces !== undefined ? view.glassBounces : state.render.advanced.glassBounces, quality)),
    ...(view.guiding ? { guiding: GUIDING_ON } : {}),
  };
  if (view.caustics) {
    const centre: [number, number, number] | null = casterBounds
      ? [(casterBounds.min[0] + casterBounds.max[0]) / 2, (casterBounds.min[1] + casterBounds.max[1]) / 2, (casterBounds.min[2] + casterBounds.max[2]) / 2]
      : null;
    const auto =
      view.caustics.mode === 'AUTO' &&
      autoCaustics(
        centre,
        lights.map((l) => ({ kind: l.kind, position: l.position, sizeX: l.sizeX, sizeY: l.sizeY, angleDeg: l.angleDeg, glossy: (l.flags & LIGHT_FLAG_GLOSSY) !== 0 })),
        litEmitter,
      );
    const c = causticsFields(view.caustics.mode, view.caustics.quality, auto);
    render.causticPhotons = c.photons;
    render.causticRadius = c.radiusPx;
  }

  // S3c: the recorded rain, dust and snow on the parts at the pose's frame, instance by instance, for an engine that
  // draws it. A part whose mesh is no longer the one recorded is left dry.
  const wetParts: RsbWetPart[] = [];
  const recorded = view.wetParts ? recordedParts(state, pose) : null;
  if (recorded) {
    const index = new Map(recorded.track.parts.map((p, k) => [p.node, k] as const));
    instanceParts.forEach((ip, i) => {
      const k = index.get(ip.node);
      const node = nodes[ip.node];
      const tp = k === undefined ? undefined : recorded.track.parts[k];
      const data = node?.mesh ? getMesh(node.mesh.id) : undefined;
      if (k === undefined || !tp || !data || node.mesh?.id !== tp.mesh || data.indices.length / 3 !== tp.triangles) return;
      const w = partWeather(recorded.track, recorded.frame, k, ip.tris);
      if (!w) return;
      if (w.drops.length === 0 && w.values.every((v) => v === 0)) return;
      // S3f: with the shapes of its drops (round for a drop of a track of before), for an engine with bit 10.
      const shapes = view.wetShapes && w.drops.some((d) => d.shape) ? w.drops.map((d) => d.shape ?? ROUND_SHAPE) : undefined;
      // S3e: the set's fine samples as they are for an engine with bit 12, coarser for one without; the dust's motes for
      // an engine with bit 13, on a part with dust.
      const fine = view.wetFine ? w : coarseWeather(w);
      let dusty = false;
      for (let k = 1; k < w.values.length && !dusty; k += 3) dusty = w.values[k] > 0;
      const motes = view.wetMotes && recorded.track.motes && dusty ? recorded.track.motes : undefined;
      wetParts.push({ instance: i, resolution: fine.resolution, values: fine.values, capAngleDeg: tp.capAngleDeg, porosity: tp.porosity, drops: w.drops.map(({ triangle, position, radius }) => ({ triangle, position, radius })), ...(shapes ? { shapes } : {}), ...(motes ? { motes: { ...motes } } : {}) });
    });
  }
  // S3e: the studio floor of that frame, for an engine that draws it, when the floor is there.
  const fl = recorded?.frame.floor;
  const wetFloor: RsbWetFloor | null =
    view.wetFloor && fl && state.studio.floor && fl.values.some((v) => v > 0) ? { nx: fl.nx, ny: fl.ny, x0: fl.x0, y0: fl.y0, cell: fl.cell, z: fl.z, porosity: FLOOR_POROSITY, values: fl.values } : null;
  // S3d: the drops in the air at that frame, each from the first instance of the part it left, for an engine that draws
  // them. Those of a part that is not drawn are left out, as its weather is.
  const wetFalling: RsbFallingDrop[] = [];
  if (recorded && view.wetFlight) {
    const first = new Map<NodeId, number>();
    instanceParts.forEach((ip, i) => {
      if (!first.has(ip.node)) first.set(ip.node, i);
    });
    for (const f of recorded.frame.falling) {
      const node = recorded.track.parts[f.part]?.node;
      const instance = node !== undefined ? first.get(node) : undefined;
      if (instance !== undefined) wetFalling.push({ instance, position: f.position, radius: f.radius });
    }
  }

  // S7: the nested-dielectric priority of every material, for an engine that reads them (none above 0: no NEST).
  const priorities = view.nested ? materialOrder.map((key) => renderedPriority(state, key)) : [];

  // K2: the windows of the scene's rooms (and the panes of an imported interior), for the engine of K4.
  const portals: RsbPortal[] = scenePortals(state, worldOf).map((p) => ({ corner: p.corner, u: p.u, v: p.v }));

  const lightGroups: RsbLightGroups | null = groupIds ? { environment: groupIds.environment, backdrop: groupIds.backdrop, lights: lightGroupList, materials: materials.map(() => groupIds.emitters) } : null;

  return {
    scene: { ...(lightGroups ? { lightGroups } : {}), camera, materials, patterns, meshes, instances, lights, environment, floor, render, bitmaps, ...(view.textures ? { textures: true, images } : images.length > 0 ? { images } : {}), ...(effects.length > 0 ? { effects } : {}), ...(programs.length > 0 ? { programs } : {}), ...(section ? { section } : {}), ...(wetParts.length > 0 ? { wetParts } : {}), ...(wetFalling.length > 0 ? { wetFalling } : {}), ...(wetFloor ? { wetFloor } : {}), ...(priorities.some((p) => p > 0) ? { priorities } : {}), ...(portals.length > 0 ? { portals } : {}), ...(scatterSets.length > 0 ? { scatter: scatterSets } : {}), ...(volumes.length > 0 ? { volumes } : {}), ...(smoke.length > 0 ? { smoke } : {}), ...(strandSets.length > 0 ? { strands: strandSets } : {}), ...(motion.cameraClose || motion.instances.length > 0 ? { motion } : {}) },
    // The bitmaps travel with the meshes (an update keeps both): a new image is a new key. With textures (M2a) the
    // meshes carry their UVs and IMGS travels with them too.
    meshKey: meshKeys.join(';') + (strandSets.length > 0 ? `|strands:${strandSets.map((x) => x.key ?? '').join('~')}` : '') + (imageKeys.length ? `|images:${imageKeys.join(',')}` : '') + (view.textures ? `|textures:${imageIds.join(',')}` : imageIds.length ? `|gobos:${imageIds.join(',')}` : ''),
    ids: {
      instances: passInstances,
      floor:
        floor.mode === FLOOR_NONE
          ? null
          : { z: floor.z, albedo: [floor.color[0], floor.color[1], floor.color[2]], camera: { position: camera.position, target: camera.target, up: camera.up, focalMm: camera.focalMm, sensorMm: camera.sensorMm, ortho: camera.ortho, orthoWidth: camera.orthoWidth } },
    },
    materialOrder,
  };
}
