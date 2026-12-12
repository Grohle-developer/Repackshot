// Presentation mode (phase Y3), the part that is arithmetic: how the product turns by keys and by itself, how far it may
// be zoomed, and what the strips offer. Pure: no DOM, no engine, no store. The mode itself (the sandbox the project is
// shown in, the full screen, the layer) is ui/presentation.ts; what is changed here is a temporary copy, never the project.

import { activeCamera, type CameraState } from './camera';
import { showsVariant } from './variants';
import type { ProjectState } from './store';

/** What an arrow key turns the product by, degrees. */
export const KEY_STEP_DEG = 15;
/** How fast the turntable turns, degrees a second (a turn in half a minute). */
export const TURNTABLE_DEG_PER_S = 12;
/** The elevation the keys and the drag stay within, degrees: the product is never seen upside down. */
export const ELEVATION_LIMIT_DEG = 85;
/** How near and how far the product may be zoomed to, as a fraction and a multiple of the distance the camera had. */
export const ZOOM_MIN = 0.25;
export const ZOOM_MAX = 4;

export type ArrowKey = 'ArrowLeft' | 'ArrowRight' | 'ArrowUp' | 'ArrowDown';

/** Whether a key is one that turns the product by a step. */
export function isArrowKey(key: string): key is ArrowKey {
  return key === 'ArrowLeft' || key === 'ArrowRight' || key === 'ArrowUp' || key === 'ArrowDown';
}

const wrap = (deg: number): number => ((((deg + 180) % 360) + 360) % 360) - 180;
const clampElevation = (deg: number): number => Math.max(-ELEVATION_LIMIT_DEG, Math.min(ELEVATION_LIMIT_DEG, deg));

/** The camera's new azimuth and elevation after an arrow key: left and right turn the product, up and down tilt the view. */
export function keyOrbit(cam: Pick<CameraState, 'azimuth' | 'elevation'>, key: ArrowKey, step = KEY_STEP_DEG): { azimuth: number; elevation: number } {
  switch (key) {
    case 'ArrowLeft':
      return { azimuth: wrap(cam.azimuth - step), elevation: cam.elevation };
    case 'ArrowRight':
      return { azimuth: wrap(cam.azimuth + step), elevation: cam.elevation };
    case 'ArrowUp':
      return { azimuth: cam.azimuth, elevation: clampElevation(cam.elevation + step) };
    default:
      return { azimuth: cam.azimuth, elevation: clampElevation(cam.elevation - step) };
  }
}

/** The azimuth the turntable reaches after `seconds` (the longest step is a tenth of a second: a stalled frame does not jump). */
export function turntableAzimuth(azimuth: number, seconds: number, speed = TURNTABLE_DEG_PER_S): number {
  return wrap(azimuth + speed * Math.max(0, Math.min(0.1, seconds)));
}

/**
 * The patch that keeps a camera within the zoom limits of the distance it had, or null when it is. An orthographic camera
 * zooms by its width; the elevation is kept within its limit too.
 */
export function limitView(cam: CameraState, base: Pick<CameraState, 'distance' | 'orthoWidth'>): Partial<CameraState> | null {
  const patch: Partial<CameraState> = {};
  const near = base.distance * ZOOM_MIN;
  const far = base.distance * ZOOM_MAX;
  if (cam.distance < near) patch.distance = near;
  else if (cam.distance > far) patch.distance = far;
  if (cam.projection === 'ORTHOGRAPHIC') {
    const lo = base.orthoWidth * ZOOM_MIN;
    const hi = base.orthoWidth * ZOOM_MAX;
    if (cam.orthoWidth < lo) patch.orthoWidth = lo;
    else if (cam.orthoWidth > hi) patch.orthoWidth = hi;
  }
  if (cam.elevation > ELEVATION_LIMIT_DEG) patch.elevation = ELEVATION_LIMIT_DEG;
  else if (cam.elevation < -ELEVATION_LIMIT_DEG) patch.elevation = -ELEVATION_LIMIT_DEG;
  return Object.keys(patch).length > 0 ? patch : null;
}

/** The fields of a camera that are its view: what Reset view puts back. */
export function viewOf(cam: CameraState): Partial<CameraState> {
  return { azimuth: cam.azimuth, elevation: cam.elevation, distance: cam.distance, target: [...cam.target] as CameraState['target'], orthoWidth: cam.orthoWidth, focusDistance: cam.focusDistance };
}

/** Whether the turntable starts on: not when the person asked their system for less motion. */
export function turntableDefault(reducedMotion: boolean): boolean {
  return !reducedMotion;
}

// ------------------------------------------------------------------ the strips

export interface StripVariant {
  id: string;
  name: string;
  /** A small picture of the look (a data URL), when it has one. */
  thumb?: string;
  shown: boolean;
}

export interface StripCamera {
  id: string;
  /** The camera's own name; '' where it has none (the interface numbers it). */
  name: string;
  active: boolean;
}

export interface StripStudio {
  id: string;
  name: string;
}

export interface Strips {
  variants: StripVariant[];
  cameras: StripCamera[];
  studios: StripStudio[];
}

/** What the strips offer: the project's variants, its saved cameras and the studios saved with it. */
export function stripsOf(state: ProjectState): Strips {
  const active = activeCamera(state)?.id;
  return {
    variants: state.variants.list.map((v) => ({ id: v.id, name: v.name, ...(v.thumb ? { thumb: v.thumb } : {}), shown: showsVariant(state, v) })),
    cameras: Object.values(state.camera.cameras).map((c) => ({ id: c.id, name: c.name, active: c.id === active })),
    studios: state.studio.saved.map((s) => ({ id: s.id, name: s.name })),
  };
}

/** Whether the strips have anything to offer at all. */
export function stripsEmpty(s: Strips): boolean {
  return s.variants.length === 0 && s.cameras.length <= 1 && s.studios.length === 0;
}
