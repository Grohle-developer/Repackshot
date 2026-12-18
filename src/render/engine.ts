// The web-side engine interface (ARCHITECTURE §5.0). Two implementations
// coexist: `preview` (three.js, render/preview.ts) and `pathtracer` (the Rust
// engine over a pool of wasm workers, render/pathtracer.ts). The user picks
// which one the viewport shows (Fast / Full); Render always uses the path
// tracer. main.ts wires both.

import type { PixelFilterFields } from '../core/antialias';
import type { CameraId } from '../core/camera';
import type { FrameScan } from '../core/doctor-engine';
import type { PassKey } from '../core/passes';
import type { FrameBox, LiveFrame } from '../core/live-frame';
import type { AdvancedSettings, FinishBy, RenderProgress } from '../core/render';
import type { NodeId } from '../core/scene';
import type { ProjectState } from '../core/store';
import type { RegionWindow } from '../core/region';
import type { PartsShown } from '../core/wet-parts';

export type { DisplayPrefs, NavigationPrefs } from '../core/settings';

/**
 * M2b: bit 0 of the engine's features (`rt_features` of rt.wasm, `features` of the launcher's `/api/info`): it reads
 * the texture data of the RSB (IMGS, the MATL texture blocks, the meshes' UVs), so the scene is written with them.
 */
export const ENGINE_FEATURE_TEXTURES = 1;

/** True when an engine of `features` reads the textures (M2b). */
export function readsTextures(features: number | undefined): boolean {
  return ((features ?? 0) & ENGINE_FEATURE_TEXTURES) !== 0;
}

/**
 * M3b: bit 1 of the engine's features: it runs the material programs (PROG, the compiled graph of a node material,
 * core/material-program.ts), so a node material is written as its program and not only as the mean of its outputs.
 * A program reads its images from IMGS and the meshes' UVs: the bit counts only with the textures' (bit 0).
 */
export const ENGINE_FEATURE_PROGRAMS = 2;

/** True when an engine of `features` runs the material programs (M3b; it reads the textures too). */
export function readsPrograms(features: number | undefined): boolean {
  const f = features ?? 0;
  return (f & ENGINE_FEATURE_PROGRAMS) !== 0 && (f & ENGINE_FEATURE_TEXTURES) !== 0;
}

/**
 * L5: bit 3 of the engine's features (rt_core::FEATURE_IES; bit 2 is the section view, Q1, which the page does not gate): it renders the IES lights (LGHT kind 5 and the IESP sections), so
 * the page writes them as such; for an engine without the bit an IES light goes as the spot light that stands for it in Fast.
 */
export const ENGINE_FEATURE_IES = 8;

/** True when an engine of `features` renders the IES lights (L5). */
export function readsIes(features: number | undefined): boolean {
  return ((features ?? 0) & ENGINE_FEATURE_IES) !== 0;
}

/**
 * K3: bit 4 of the engine's features (rt_core::FEATURE_CAMERAS): it reads the interior cameras, the panoramic projection
 * and the exterior factor at the end of CAMR and the parts hidden to the camera (`INST.flags` bit 2), so the page writes
 * them; for an engine without the bit it writes none of them (io/rsb.ts `SceneView.cameras`).
 */
export const ENGINE_FEATURE_CAMERAS = 16;

/** True when an engine of `features` reads the interior cameras (K3). */
export function readsCameras(features: number | undefined): boolean {
  return ((features ?? 0) & ENGINE_FEATURE_CAMERAS) !== 0;
}

/**
 * M3c: bit 5 of the engine's features (rt_core::FEATURE_PATTERN_NODES): it runs the pattern instructions of a program
 * (the Wood and Fabric nodes, WOOD* and CLOTH*). An engine with programs but without the bit refuses a program with
 * them, so the page writes such a node material as the mean of its outputs for it (io/rsb.ts `SceneView.patternNodes`).
 */
export const ENGINE_FEATURE_PATTERN_NODES = 32;

/** True when an engine of `features` runs the Wood and Fabric nodes of a program (M3c). */
export function readsPatternNodes(features: number | undefined): boolean {
  return ((features ?? 0) & ENGINE_FEATURE_PATTERN_NODES) !== 0;
}

/**
 * S3: bit 6 of the engine's features (rt_core::FEATURE_DROPS): it draws the drop shape, the mixes of shapes and the
 * shape variation of the ambient effects (the S3 fields of FXAM) and the front glass (GLAS), so the page writes them; for
 * an engine without the bit an effect of drops is spheres, a mix its heaviest shape, and there is no front glass
 * (io/rsb.ts `SceneView.drops`).
 */
export const ENGINE_FEATURE_DROPS = 64;

/** True when an engine of `features` draws drops and the front glass (S3). */
export function readsDrops(features: number | undefined): boolean {
  return ((features ?? 0) & ENGINE_FEATURE_DROPS) !== 0;
}

/**
 * S3b: bit 7 of the engine's features (rt_core::FEATURE_GLASS_LAYOUT): it reads a front glass laid out drop by drop
 * (the tail of GLAS: a pane fed by the scene, the frame of its recorded simulation), so the page writes one; an engine
 * without the bit would draw such a pane clean, and the page writes none for it (io/rsb.ts `SceneView.glassLayout`).
 */
export const ENGINE_FEATURE_GLASS_LAYOUT = 128;

/** True when an engine of `features` reads a front glass laid out drop by drop (S3b). */
export function readsGlassLayout(features: number | undefined): boolean {
  return ((features ?? 0) & ENGINE_FEATURE_GLASS_LAYOUT) !== 0;
}

/**
 * S3c: bit 8 of the engine's features (rt_core::FEATURE_WET_PARTS): it draws the rain, dust and snow on the parts (the
 * WETP sections: the wet film, the dust and the snow over each instance's material, its drops as caps of water), so the
 * page writes them; an engine without the bit draws the parts dry and clean (io/rsb.ts `SceneView.wetParts`).
 */
export const ENGINE_FEATURE_WET_PARTS = 256;

/** True when an engine of `features` draws the rain, dust and snow on the parts (S3c). */
export function readsWetParts(features: number | undefined): boolean {
  return ((features ?? 0) & ENGINE_FEATURE_WET_PARTS) !== 0;
}

/**
 * S3d: bit 9 of the engine's features (rt_core::FEATURE_WET_FLIGHT): it draws the drops in the air (the WETF section:
 * drips and splashes falling, as spheres of water) and names a drop as its part in the part and material passes, so the
 * page writes them; an engine without the bit (one of S3c) does not draw them (io/rsb.ts `SceneView.wetFlight`).
 */
export const ENGINE_FEATURE_WET_FLIGHT = 512;

/** True when an engine of `features` draws the drops in the air (S3d). */
export function readsWetFlight(features: number | undefined): boolean {
  return ((features ?? 0) & ENGINE_FEATURE_WET_FLIGHT) !== 0;
}

/**
 * S3f: bit 10 of the engine's features (rt_core::FEATURE_WET_SHAPES): it draws the drops on the parts with their shapes
 * (the shape tail of WETP: elongated as they slide, bulging downhill, merging with a neck, hanging). The page writes the
 * tail only for it (io/rsb.ts `SceneView.wetShapes`); an engine without it (S3c, S3d) draws round caps.
 */
export const ENGINE_FEATURE_WET_SHAPES = 1024;

/** True when an engine of `features` draws the shapes of the drops (S3f). */
export function readsWetShapes(features: number | undefined): boolean {
  return ((features ?? 0) & ENGINE_FEATURE_WET_SHAPES) !== 0;
}

/**
 * S3e: bit 11 of the engine's features (rt_core::FEATURE_WET_FLOOR): it draws the rain, dust and snow on the studio floor
 * (the WETG section), so the page writes it (io/rsb.ts `SceneView.wetFloor`); an engine without the bit draws the floor dry.
 */
export const ENGINE_FEATURE_WET_FLOOR = 2048;

/** True when an engine of `features` draws the weather of the studio floor (S3e). */
export function readsWetFloor(features: number | undefined): boolean {
  return ((features ?? 0) & ENGINE_FEATURE_WET_FLOOR) !== 0;
}

/**
 * S3e: bit 12 of the engine's features (rt_core::FEATURE_WET_FINE): it reads the weather of a part whose triangles'
 * resolutions take two bytes (WTP2: the set's fine samples), so the page writes them as they are
 * (`SceneView.wetFine`); for an engine without the bit it writes them coarser, as a WETP.
 */
export const ENGINE_FEATURE_WET_FINE = 4096;

/** True when an engine of `features` reads the set's fine samples (S3e). */
export function readsWetFine(features: number | undefined): boolean {
  return ((features ?? 0) & ENGINE_FEATURE_WET_FINE) !== 0;
}

/**
 * S3e: bit 13 of the engine's features (rt_core::FEATURE_WET_MOTES): it draws the dust's motes (the motes tail of WETP),
 * so the page writes it (`SceneView.wetMotes`); an engine without the bit draws the dust's layer alone.
 */
export const ENGINE_FEATURE_WET_MOTES = 8192;

/** True when an engine of `features` draws the dust's motes (S3e). */
export function readsWetMotes(features: number | undefined): boolean {
  return ((features ?? 0) & ENGINE_FEATURE_WET_MOTES) !== 0;
}

/**
 * S7: bit 14 of the engine's features (rt_core::FEATURE_NESTED_DIELECTRICS): it resolves nested dielectrics by priority
 * (NEST): a liquid inside its glass meets the glass at the ratio of their indices. The page writes the priorities only
 * for it (io/rsb.ts `SceneView.nested`); an engine without it draws every clear solid against the air, and the Liquid
 * section says so.
 */
export const ENGINE_FEATURE_NESTED_DIELECTRICS = 16384;

/** True when an engine of `features` resolves nested dielectrics (S7). */
export function readsNested(features: number | undefined): boolean {
  return ((features ?? 0) & ENGINE_FEATURE_NESTED_DIELECTRICS) !== 0;
}

/**
 * N5: bit 20 of the engine's features (rt_core::FEATURE_MOTION_BLUR): it reads the frame's motion (the MOTN section: the
 * instances and the camera when the shutter closes) and blurs what moves during the exposure. The page writes it only for
 * it (io/rsb.ts `SceneView.motionBlur`); an engine without it draws the frame sharp, at the pose when the shutter opens.
 */
export const ENGINE_FEATURE_MOTION_BLUR = 1048576;

/** True when an engine of `features` blurs what moves during the exposure (N5). */
export function readsMotionBlur(features: number | undefined): boolean {
  return ((features ?? 0) & ENGINE_FEATURE_MOTION_BLUR) !== 0;
}

/**
 * S1: bit 21 of the engine's features (rt_core::FEATURE_SCATTER): it reads the scattered meshes (the SCAT section: one mesh and
 * a compact pose for each copy). The page writes it only for it (io/rsb.ts `SceneView.scatter`); for an engine without it the
 * copies go as ordinary instances (INST), which every engine reads.
 */
export const ENGINE_FEATURE_SCATTER = 2097152;

/** True when an engine of `features` reads the scattered meshes (S1). */
export function readsScatter(features: number | undefined): boolean {
  return ((features ?? 0) & ENGINE_FEATURE_SCATTER) !== 0;
}

/**
 * S8: bit 25 of the engine's features (rt_core::FEATURE_STRANDS): it reads the strands (the STRN section: control points root to tip
 * and a fibre; hair, fur, grass and fuzz as curves). The page writes it only for it (io/rsb.ts `SceneView.strands`); an engine without
 * it draws none of them, which the Strands section says.
 */
export const ENGINE_FEATURE_STRANDS = 33554432;

/** True when an engine of `features` reads the strands (S8). */
export function readsStrands(features: number | undefined): boolean {
  return ((features ?? 0) & ENGINE_FEATURE_STRANDS) !== 0;
}

/**
 * S5: bit 22 of the engine's features (rt_core::FEATURE_VOLUMES): it reads the ambient volumes (the VOLM section: haze, light shafts,
 * ground fog). The page writes it only for it (io/rsb.ts `SceneView.volumes`); an engine without it renders clear air, which the
 * Ambient section says.
 */
export const ENGINE_FEATURE_VOLUMES = 4194304;

/** True when an engine of `features` reads the ambient volumes (S5). */
export function readsVolumes(features: number | undefined): boolean {
  return ((features ?? 0) & ENGINE_FEATURE_VOLUMES) !== 0;
}

/**
 * S6: bit 23 of the engine's features (rt_core::FEATURE_SMOKE): it reads the baked smoke and steam (the SMOK section: a density grid
 * as a heterogeneous medium). The page writes it only for it (io/rsb.ts `SceneView.smoke`); an engine without it renders clear air,
 * which the Ambient section says.
 */
export const ENGINE_FEATURE_SMOKE = 8388608;

/** True when an engine of `features` reads the baked smoke and steam (S6). */
export function readsSmoke(features: number | undefined): boolean {
  return ((features ?? 0) & ENGINE_FEATURE_SMOKE) !== 0;
}

/**
 * M5a: bit 24 of the engine's features (rt_core::FEATURE_WOVEN): it draws the woven material (`PATN` kind 3: thread by thread, with
 * the fibres' sheen). An engine without it draws no pattern for that kind and renders the material's flat colour (the fabric's mean).
 */
export const ENGINE_FEATURE_WOVEN = 16777216;

/** True when an engine of `features` draws the woven material (M5a). */
export function readsWoven(features: number | undefined): boolean {
  return ((features ?? 0) & ENGINE_FEATURE_WOVEN) !== 0;
}

/**
 * M7: bit 26 of the engine's features (rt_core::FEATURE_THIN_FILM): it reads the thin films of the materials (`MFLM`) and gives
 * their specular lobe, and the clear part of their glass, the film's tinted reflectance. An engine without it skips the section
 * and draws the plain Fresnel: the coating shows in the Fast preview only, and the render says so.
 */
export const ENGINE_FEATURE_THIN_FILM = 67108864;

/** True when an engine of `features` draws the thin films (M7). */
export function readsThinFilm(features: number | undefined): boolean {
  return ((features ?? 0) & ENGINE_FEATURE_THIN_FILM) !== 0;
}

/**
 * L11: bit 27 of the engine's features (rt_core::FEATURE_LIGHT_SHAPES): it reads the profile and the gobo of the lights (`LMOD`):
 * the feather, the hot centre, the barn doors and the egg-crate grid of a panel, the hot centre of a spot, and a mask a panel or a
 * spot projects. An engine without it skips the section and the lights are the bare panels and cones: the Fast preview shows them,
 * and the render says so.
 */
export const ENGINE_FEATURE_LIGHT_SHAPES = 134217728;

/** True when an engine of `features` draws the profile and the gobo of the lights (L11). */
export function readsLightShapes(features: number | undefined): boolean {
  return ((features ?? 0) & ENGINE_FEATURE_LIGHT_SHAPES) !== 0;
}

/**
 * W1: bit 28 of the engine's features (rt_core::FEATURE_ENV_PINS): it reads the pins of the environment (`ENVP`) and adds them, exactly and
 * importance sampled, to the environment's radiance. An engine without it skips the section and lights with the environment alone: the pins
 * show in the Fast preview only, and the render says so.
 */
export const ENGINE_FEATURE_ENV_PINS = 268435456;

/** True when an engine of `features` draws the pins of the environment (W1). */
export function readsEnvPins(features: number | undefined): boolean {
  return ((features ?? 0) & ENGINE_FEATURE_ENV_PINS) !== 0;
}

/**
 * K4: bit 30 of the engine's features (rt_core::FEATURE_PORTALS): it reads the portals of the rooms (`PORT`, written by K2 whenever the scene
 * has one) and draws the environment's samples through them. The page writes the section either way: an engine without the bit skips it and
 * renders the same picture with more noise. (Bit 30 of a job's pass mask, `GUIDE_GLASS_BIT`, is another set.)
 */
export const ENGINE_FEATURE_PORTALS = 1073741824;

/** True when an engine of `features` samples the environment through the portals (K4). */
export function samplesPortals(features: number | undefined): boolean {
  return ((features ?? 0) & ENGINE_FEATURE_PORTALS) !== 0;
}

/**
 * K5: bit 31 of the engine's features (rt_core::FEATURE_GUIDING): it reads `RNDR.guiding` and renders with path guiding (an
 * SD-tree it trains before the image). The page writes the field for a Render either way: an engine without the bit skips it
 * and renders the same picture unguided. With it every bit of the features is set (4294967295): the value is read as unsigned
 * (`>>> 0`), and a JavaScript bit operation on it gives a negative number, so the test below is on the unsigned result.
 */
export const ENGINE_FEATURE_GUIDING = 2147483648;

/** True when an engine of `features` renders with path guiding (K5). */
export function readsGuiding(features: number | undefined): boolean {
  return (((features ?? 0) & ENGINE_FEATURE_GUIDING) >>> 0) === ENGINE_FEATURE_GUIDING;
}

/**
 * K8: bit 17 of the engine's features (rt_core::FEATURE_PATH_PASSES): it renders the passes that come with the image's own
 * paths, the shadow and the reflection. An engine without it is not asked for them (its planes would be missing): the
 * render says so.
 */
export const ENGINE_FEATURE_PATH_PASSES = 131072;

/** True when an engine of `features` renders the shadow and reflection passes (K8). */
export function readsPathPasses(features: number | undefined): boolean {
  return ((features ?? 0) & ENGINE_FEATURE_PATH_PASSES) !== 0;
}

/**
 * K8: bit 16 of the engine's features (rt_core::FEATURE_LIGHT_GROUPS): it reads the light groups (LGRP) and renders the
 * light of each (`light1` … `light8`). Without it the light mixer says so and renders nothing.
 */
export const ENGINE_FEATURE_LIGHT_GROUPS = 65536;

/** True when an engine of `features` renders the light groups (K8). */
export function readsLightGroups(features: number | undefined): boolean {
  return ((features ?? 0) & ENGINE_FEATURE_LIGHT_GROUPS) !== 0;
}

/**
 * E7b: bit 15 of the engine's features (rt_core::FEATURE_SURROUNDINGS): it runs the instructions of a program that look
 * around the point (ROUND: the part's modelled fillets; NEAR: what is near the surface, other parts included). An engine
 * without it rejects them, so the page writes EDGE and CAVITY in their place for it (io/rsb.ts `SceneView.surroundings`).
 */
export const ENGINE_FEATURE_SURROUNDINGS = 32768;

/** True when an engine of `features` runs a program's surroundings (E7b). */
export function readsSurroundings(features: number | undefined): boolean {
  return ((features ?? 0) & ENGINE_FEATURE_SURROUNDINGS) !== 0;
}

/**
 * The scene view's program switches for an engine of `features` (M3b programs, M3c their pattern nodes, E7b their
 * surroundings).
 */
export function programsView(features: number | undefined): { programs?: true; patternNodes?: false; surroundings?: false } {
  if (!readsPrograms(features)) return {};
  return { programs: true, ...(readsPatternNodes(features) ? {} : { patternNodes: false }), ...(readsSurroundings(features) ? {} : { surroundings: false }) };
}

export interface EngineStatus {
  samples: number;
  seconds: number;
  converged: boolean;
  device: string;
  /** Path tracer: workers in the pool. */
  workers?: number;
  /** Path tracer: the simd128 build of the engine is running. */
  simd?: boolean;
  /** Path tracer: resolution divisor of what is on screen (1, or 2 and 4 during a camera gesture). */
  scale?: number;
  /** Path tracer: frames presented during camera gestures since it started (for measuring). */
  frames?: number;
  /** Path tracer: milliseconds the last reduced-resolution frame took, from the change to the image. */
  frameMs?: number;
  /** Path tracer: a Render is running (the viewport shares the engine with it, or waits). */
  rendering?: boolean;
  /**
   * Path tracer, while a Render runs: SHARED, the viewport goes on with `share` of the threads or workers;
   * PAUSED, it waits until the Render is over (Settings ▸ Render engine ▸ While a render runs, or a pool of one).
   */
  renderShare?: 'SHARED' | 'PAUSED';
  /** Threads (native) or workers (pool) the viewport renders on while it shares, and how many there are. */
  share?: { n: number; of: number };
  /** Path tracer: why the view is not simply converging (the engine does not answer, refused it, or was restarted). */
  issue?: import('./watchdog').ViewportIssue;
  /** Path tracer: passes received since the engine started (for checks: it only grows). */
  passes?: number;
  /** Path tracer: times the watchdog started the view again. */
  watchdog?: number;
  /** Path tracer: the scene of the image on the canvas (full resolution), and the scene of the project now. */
  shownKey?: string;
  wantKey?: string;
  /** Path tracer: pixels of the image the samples above are counted on (for estimates). */
  pixels?: number;
  /** The native engine of the desktop launcher (render/native.ts) is rendering. */
  native?: boolean;
  /**
   * K3: with the automatic exposure, what the engine's image metered (stops; core/image-passes.ts), null while nothing
   * was metered yet. Absent with the exposure by hand.
   */
  meteredEv?: number | null;
  /** G2: the image on screen is the GPU tracer's, on this card. */
  gpu?: { name: string };
  /** G2: the GPU was asked for and the image is the CPU's: why (render/gpu/choice.ts). */
  gpuWhy?: import('./gpu/choice').GpuReason[];
  /** Native engine: its render threads. */
  threads?: number;
  /** Native engine: its SIMD path (`avx2`, `sse2`, `neon`, `scalar`). */
  isa?: string;
  /** Path tracer (E5b-1): the image on screen is the engine's denoised one. */
  denoised?: boolean;
  /**
   * Path tracer (U11), the live denoise of the Full viewport: what it measured. `ms`, the last denoise's cost (the
   * pool; the launcher's own is in its state); `images`, the denoised images put on screen for this view;
   * `accumulated`, the samples of the newest pass (the pool: what the next denoise starts from); `at`, when the last
   * denoised image was put on screen (performance.now(), the pool).
   */
  liveDenoise?: { ms?: number; images: number; accumulated?: number; at?: number };
  /** Path tracer (E5b-1): the view renders caustics with this many photons per sample (absent: none). */
  caustics?: number;
  /**
   * Path tracer (E11): the pixel filter and edge samples the image on screen was asked to render with
   * (`RNDR.pixel_filter`, `RNDR.edge_supersample`), at full resolution.
   */
  pixelFilter?: PixelFilterFields;
  /**
   * Path tracer (E10): the view samples adaptively; its pixels have from `min` to `max` samples (`samples` is `max`),
   * `noise` is the relative error of the noisiest block at the last decision (-1 before it) and `eta` the seconds to
   * the noise target from the last pass (-1: unknown). The engine's numbers, as the meter prints them.
   */
  adaptive?: { min: number; max: number; noise: number; eta: number };
  /**
   * Preview (S3b): its approximation of the camera's front glass, the drops and motes the engine laid out (or the frame
   * of a recorded simulation) it draws; `noEngine` when it cannot, without rt.wasm; absent without a front glass.
   */
  glass?: { drops: number; motes: number; noEngine?: boolean };
  /** Preview (S3c): the recorded rain, dust and snow on the parts it draws (S3d: what of it is there, on how many parts, the drops on them and in the air). */
  parts?: PartsShown;
  /**
   * Path tracer (D1): what the Doctor reads of the view's accumulation, once every pixel has a few samples: the
   * fireflies and the frame's brightness by the stop (core/doctor-engine.ts `FrameScan`, made by render/frame-scan.ts).
   * Absent while there is no full-resolution accumulation to read.
   */
  scan?: FrameScan;
  /** Preview (E11): the multisampling it draws with now, and the most the device can do. */
  msaa?: { samples: number; max: number };
  /**
   * Preview (S4a): the particles of the ambient effects it draws (evaluated by rt.wasm's own simulator), of how many
   * the engine renders; `boxesOnly` when there is no rt.wasm and only the region boxes are drawn. Absent: no effect.
   */
  particles?: { shown: number; total: number; boxesOnly: boolean };
  /**
   * Preview (S5): the ambient volumes that are on. Haze and ground fog are drawn as a plain fog (an approximation), light shafts not at
   * all (Full and Render draw them); the meter says so. Absent: no volume.
   */
  volumes?: { haze: boolean; fog: boolean; shafts: boolean };
  /** Preview (S6): the baked smoke and steam drawn as soft points (an approximation: no light in them, no shadow). Absent: none. */
  smoke?: { shown: number; frame: number; frames: number };
  /** Preview (S8): the strands drawn as lines, one polyline for each (an approximation: no fibre shading, no shadow). Absent: none. */
  strands?: { shown: number; segments: number };
}

export interface RenderOptions {
  width: number;
  height: number;
  maxSamples: number;
  maxSeconds: number;
  /**
   * When to stop (render/schedule.ts). Absent: the samples or the time, whichever comes first,
   * with `maxSeconds` 0 meaning no time limit.
   */
  finishBy?: FinishBy;
  transparent: boolean;
  onProgress?: (p: RenderProgress) => void;
  signal?: AbortSignal;
  /** Camera to render through (default: the active one, or the camera track at `time`). */
  camera?: CameraId;
  /** Animation: the instant whose pose is rendered, seconds. */
  time?: number;
  /**
   * O5, a shot of a focus stack: the sensor the image covers over the frame's (default 1), which undoes the breathing of a
   * traced lens (render/focus-stack.ts).
   */
  sensorScale?: number;
  /**
   * E5b-2, the render region traced as a window of the sensor: `width` and `height` are the region's, and this says where it
   * lies in the output frame (io/rsb.ts `withWindow`). Absent: the whole frame.
   */
  window?: RegionWindow;
  /** Engine settings of the window's Advanced section. */
  advanced?: AdvancedSettings;
  /** Path tracer: also hand back the accumulated linear sums (16-bit PNG, EXR). */
  keepLinear?: boolean;
  /**
   * Path tracer: also render these exact passes next to the image and hand them back (AI-POST.md §7.4,
   * phase X2); the image does not change. The launcher keeps them by the render's id for the AI.
   */
  passes?: readonly PassKey[];
  /**
   * With `passes`, the native engine: leave them in the launcher (it keeps them with the linear image by the
   * render's id for the AI post-processing, X3c) instead of reading them back; `renderId` says which.
   */
  passesInLauncher?: boolean;
  /** Render this project instead of the one on screen (Settings ▸ Measure performance renders the example). */
  state?: ProjectState;
  /**
   * U14, the queue's live view: asked as the image accumulates (the pool: as tiles come back; the launcher: after every
   * pass), the box to fit a picture of the render in when one is wanted now, else null; while it is null no picture is
   * made and no sums are copied for one. `image`: the number of the image it has now (the launcher's pass), so the
   * same image is not asked for twice.
   */
  frameBox?: (image?: number) => FrameBox | null;
  /** U14: the picture `frameBox` asked for. */
  onFrame?: (frame: LiveFrame) => void;
  /**
   * Stopped (Pause, Stop): hand back the accumulation so far as a partial image instead of throwing the abort, when
   * at least one pass finished; the caller saves it and still treats the render as stopped. Without it (the preview,
   * Measure) an abort throws as before. Only the queue sets it.
   */
  partialOnAbort?: boolean;
  /**
   * Y13, the queue's renders on the desktop: let the launcher share the picture's tiles with the computers paired with
   * this one (Settings ▸ Render engine ▸ Render across computers), when the person turned that on and the scene allows
   * it; the picture is the same bits either way. The launcher ignores it without helpers, and other engines ignore it.
   */
  network?: boolean;
  /**
   * E10, Finish by Noise (core/render.ts `adaptiveOf`): sample adaptively to this noise target (a fraction), at most
   * `maxSamples` per pixel; with `finishBy` NOISE the render ends when every block is under it.
   */
  adaptive?: { noiseThreshold: number };
}

export interface PickHit {
  node: NodeId;
  face: number;
  point: [number, number, number];
  normal: [number, number, number];
}

export interface RenderEngine {
  readonly kind: 'preview' | 'pathtracer';
  mount(canvas: HTMLCanvasElement): void;
  /** Applies only what changed between `prev` and `state`. */
  sync(state: ProjectState, prev: ProjectState | null): void;
  resize(width: number, height: number, dpr: number): void;
  /** One step: a frame (preview) or one more sample (path tracer). */
  frame(): void;
  /** The truth about what is on screen; the meter prints exactly this. */
  status(): EngineStatus;
  render(opts: RenderOptions): Promise<ImageBitmap>;
  /** CSS pixels relative to the canvas. */
  pick(x: number, y: number): PickHit | null;
  dispose(): void;
}
