// Baking the light setup to an environment (phase L9): the current lights and set, without the product, seen from the
// product's centre as an equirectangular HDR panorama. The panorama is the environment the same lights give to the
// product, so it can be exported, kept in the project and used in place of the lights.
//
// A bake is a render job (core/render.ts `RenderJob.bake`): it runs through the queue like any render, with its progress,
// on the processor or the card. The job renders `bakeState(project, spec)`, a copy of the project:
//   * the camera is the engine's equirectangular one (K3, core/panorama.ts) at the centre of the product, level, looking
//     along +X, which is where the engine's HDRI convention (rt-core environment.rs) puts the middle of the image, so the
//     panorama is used as it comes with a rotation of 0;
//   * the product is hidden (`visible: false`), and nothing else: the set's cards, backdrop and floor stay, because they
//     are part of what lights the product; the product-on-the-floor effects (contact shadow and reflection) go, being
//     the product's own;
//   * every enabled light is visible to the camera, as the panorama is made of what it sees (a panel the setup hides from
//     the lens is a bright rectangle in an environment);
//   * the background is the environment, the exposure 0 and the image adjustments none: a panorama is light, not a
//     picture (the file is linear, 32-bit, without a view transform, so these are belt and braces).

import { cameraBasis, cameraPosition, type CameraState } from './camera';
import { polar } from './light-math';
import { add, boxCenter, isEmptyBox, type Vec3 } from './math';
import { productBounds, productParts, sceneBounds } from './scene';
import type { EnvironmentState, ProjectState } from './store';

/** The widths a bake is offered at: the engine keeps an environment up to 4096 wide (rt-core `MAX_LINEAR_WIDTH`). */
export const BAKE_WIDTHS: readonly number[] = [1024, 2048, 4096];
export const DEFAULT_BAKE_WIDTH = 2048;

/** The files a bake is saved as: Radiance RGBE (`.hdr`) or OpenEXR (`.exr`), both linear light. */
export type BakeFormat = 'EXR' | 'HDR';
export const BAKE_FORMATS: readonly BakeFormat[] = ['EXR', 'HDR'];

/** What the person asked for. */
export interface BakeRequest {
  width: number;
  format: BakeFormat;
}

/** The setup an environment was baked from, kept with it in the project (`EnvironmentState.bakedFrom`). */
export interface BakedFrom {
  /** The product type and the light setup in force (the keys of the catalogue, or of the library). */
  preset: string;
  lightSetup: string;
  /** How many lights were on. */
  lights: number;
  /** The point it was seen from, world millimetres. */
  centreMm: Vec3;
  width: number;
  height: number;
  format: BakeFormat;
  /** The set's decoration was in the panorama. */
  set: boolean;
  /** When it was baked, ms since the epoch. */
  at: number;
}

/** The job's own record of a bake: what to render, and where it was seen from. */
export interface EnvBake {
  width: number;
  height: number;
  format: BakeFormat;
  centreMm: Vec3;
  source: Omit<BakedFrom, 'at'>;
}

/** The size of a bake's panorama: twice as wide as high (the equirectangular frame is 2:1), a width of the offered ones. */
export function bakeSize(width: number): { width: number; height: number } {
  const w = BAKE_WIDTHS.includes(width) ? width : DEFAULT_BAKE_WIDTH;
  return { width: w, height: w / 2 };
}

/** The point the product is seen from: the centre of the product's bounds, else of the scene's, else the origin. */
export function bakeCentre(state: ProjectState): Vec3 {
  const product = productBounds(state);
  if (!isEmptyBox(product)) return boxCenter(product);
  const all = sceneBounds(state);
  return isEmptyBox(all) ? [0, 0, 0] : boxCenter(all);
}

/** The azimuth that makes the camera look along +X (polar(az, 0, -1) = [-sin az, cos az, 0]). */
export const BAKE_AZIMUTH = 270;
/** The camera sits this far from its orbit target: the target is behind the eye, so the eye is exactly the centre. */
const EYE_DISTANCE_MM = 1;

/** The equirectangular camera at `centre`: level, looking along +X, with no lens effects of the camera it replaces. */
export function bakeCamera(base: CameraState, centre: Vec3): CameraState {
  const { optics: _o, focusStack: _f, lensDraft: _l, focusPoint: _p, focusObject: _fo, fisheyeFovDeg: _fi, ...rest } = base;
  return {
    ...rest,
    projection: 'EQUIRECTANGULAR',
    aspect: { preset: '2:1', w: 2, h: 1 },
    azimuth: BAKE_AZIMUTH,
    elevation: 0,
    distance: EYE_DISTANCE_MM,
    // The orbit target is one millimetre behind the eye, so that the eye is at the centre.
    target: add(centre, polar(BAKE_AZIMUTH, 0, -EYE_DISTANCE_MM)),
    straightVerticals: true,
    focusMode: 'DISTANCE',
    locked: true,
  };
}

/** The job's record of a bake of `state`: the size, the format, the centre and the setup it comes from. */
export function planBake(state: ProjectState, req: BakeRequest): EnvBake {
  const { width, height } = bakeSize(req.width);
  const centreMm = bakeCentre(state);
  const format: BakeFormat = req.format === 'HDR' ? 'HDR' : 'EXR';
  return {
    width,
    height,
    format,
    centreMm,
    source: {
      preset: state.studio.preset,
      lightSetup: state.studio.lightSetup,
      lights: state.studio.lights.filter((l) => l.enabled).length,
      centreMm,
      width,
      height,
      format,
      set: Object.values(state.scene.nodes).some((n) => n.setPiece !== undefined),
    },
  };
}

/** The copy of the project a bake renders (see the top of this file). The project itself is not touched. */
export function bakeState(state: ProjectState, bake: Pick<EnvBake, 'centreMm'>): ProjectState {
  const nodes = { ...state.scene.nodes };
  for (const id of productParts(state)) {
    const n = nodes[id];
    if (n && n.visible) nodes[id] = { ...n, visible: false };
  }
  const active = state.camera.cameras[state.camera.active];
  const cameras = active ? { ...state.camera.cameras, [active.id]: bakeCamera(active, bake.centreMm) } : state.camera.cameras;
  const { exterior: _x, ...environment } = state.environment;
  const env: EnvironmentState = { ...environment, background: 'ENVIRONMENT', groundShadow: 0, groundReflection: 0 };
  return {
    ...state,
    scene: { ...state.scene, nodes },
    camera: { ...state.camera, cameras },
    environment: env,
    studio: { ...state.studio, lights: state.studio.lights.map((l) => (l.enabled && !l.camera ? { ...l, camera: true } : l)) },
    image: { ...state.image, exposureEv: 0, exposureMode: 'MANUAL', bloom: 0, sharpen: 0, saturation: 0, contrast: 0, vignette: 0 },
  };
}

/** The record kept in the environment once the panorama is baked. */
export function bakedFromOf(bake: EnvBake, at: number): BakedFrom {
  return { ...bake.source, at };
}

/**
 * What the environment is once the person uses the baked panorama in place of the lights: the HDRI, as it comes
 * (rotation 0, strength 1: it is the light the setup gave).
 */
export function useBakedPatch(): Pick<EnvironmentState, 'kind' | 'rotationDeg' | 'strength'> {
  return { kind: 'HDRI', rotationDeg: 0, strength: 1 };
}

/** The camera's position (for the tests and the plan's checks). */
export function bakeEye(base: CameraState, centre: Vec3): Vec3 {
  return cameraPosition(bakeCamera(base, centre));
}

/** The direction the bake camera looks along, unit (+X). */
export function bakeForward(): Vec3 {
  return cameraBasis(BAKE_AZIMUTH, 0).forward;
}

/** A record read from a project file: well formed, or null (a hand-edited or damaged one is dropped). */
export function sanitizeBakedFrom(raw: unknown): BakedFrom | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const r = raw as Record<string, unknown>;
  const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
  const c = r.centreMm;
  if (typeof r.preset !== 'string' || typeof r.lightSetup !== 'string' || !num(r.lights) || !num(r.width) || !num(r.height) || !num(r.at)) return null;
  if (!Array.isArray(c) || c.length !== 3 || !c.every(num)) return null;
  const format: BakeFormat = r.format === 'HDR' ? 'HDR' : 'EXR';
  return { preset: r.preset, lightSetup: r.lightSetup, lights: Math.max(0, Math.round(r.lights)), centreMm: [c[0], c[1], c[2]], width: Math.round(r.width), height: Math.round(r.height), format, set: r.set === true, at: r.at };
}

/** A job's bake as read from a project file, or undefined. */
export function sanitizeEnvBake(raw: unknown): EnvBake | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined;
  const r = raw as Record<string, unknown>;
  const source = sanitizeBakedFrom({ ...(r.source as object), at: 0 });
  const c = r.centreMm;
  const ok = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
  if (!source || !Array.isArray(c) || c.length !== 3 || !c.every(ok)) return undefined;
  const { width, height } = bakeSize(typeof r.width === 'number' ? r.width : DEFAULT_BAKE_WIDTH);
  const format: BakeFormat = r.format === 'HDR' ? 'HDR' : 'EXR';
  const { at: _at, ...rest } = source;
  return { width, height, format, centreMm: [c[0], c[1], c[2]], source: { ...rest, width, height, format } };
}
