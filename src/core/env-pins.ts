// W1: the pins of the environment, as the project keeps them and as the engine is given them. A pin is a light shape painted
// on the environment (a soft disc, a rectangle or a strip) with its colour temperature, intensity in stops, size, soft edge
// and position (azimuth and elevation) in the frame of the environment's own image. The engine adds the pins to whatever the
// environment is, exactly and importance sampled (rt-core `environment/pins.rs`); the Fast preview bakes them into its
// environment texture (render/preview.ts, `paintPins` of core/env-recipes.ts), where W2's recipes paint theirs.
//
// `EnvPin` is W2's (data/environments.ts): the recipes of the library are lists of them, and a recipe applied as an HDRI is
// a map that has them baked in. These are the pins that stay editable: `EnvironmentState.pins`.

import type { EnvPin } from '../data/environments';
import { cameraPosition, activeCamera } from './camera';
import { kelvinTint, recipeDirection } from './env-sky';
import { dot, length, normalize, scale, sub, type Vec3 } from './math';
import type { ProjectState } from './store';

/** Most pins an environment has (rt-core `MAX_ENV_PINS`). */
export const MAX_ENV_PINS = 16;
/** The shapes the editor makes (a ring, `O`, is only in the recipes: the engine does not draw it). */
export const PIN_SHAPES = ['D', 'R', 'S'] as const;
export type PinShape = (typeof PIN_SHAPES)[number];

/** The limits of each control, in the units the interface shows. */
export const PIN_LIMITS = {
  stops: { min: -6, max: 8 },
  k: { min: 2000, max: 12000 },
  /** A disc's angular radius, degrees. */
  r: { min: 0.5, max: 80 },
  /** A rectangle's width and height, degrees. */
  size: { min: 1, max: 170 },
  feather: { min: 0, max: 1 },
  el: { min: -89, max: 89 },
} as const;

/** The pin as the RSB's `ENVP` section has it (rt-core `EnvPin`): shape 0 a disc, 1 a rectangle (a strip is a thin one). */
export interface EnvPinWire {
  shape: 0 | 1;
  azDeg: number;
  elDeg: number;
  size: [number, number];
  feather: number;
  stops: number;
  color: [number, number, number];
}

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** Whether the pin is one the engine draws: a disc, a rectangle or a strip, and not put out. */
export function isLivePin(p: EnvPin): boolean {
  return !p.off && (p.shape === 'D' || p.shape === 'R' || p.shape === 'S');
}

/** The pin in the engine's terms, or null when the engine does not draw it (put out, a ring, damaged). */
export function pinWire(p: EnvPin): EnvPinWire | null {
  if (!isLivePin(p)) return null;
  if (!finite(p.az) || !finite(p.el) || !finite(p.stops) || !finite(p.k) || !finite(p.feather)) return null;
  const tint = kelvinTint(clamp(p.k, PIN_LIMITS.k.min, PIN_LIMITS.k.max));
  const size: [number, number] =
    p.shape === 'D'
      ? [clamp(p.r ?? 10, PIN_LIMITS.r.min, PIN_LIMITS.r.max), 0]
      : [clamp(p.w ?? 20, PIN_LIMITS.size.min, PIN_LIMITS.size.max), clamp(p.h ?? 10, PIN_LIMITS.size.min, PIN_LIMITS.size.max)];
  return {
    shape: p.shape === 'D' ? 0 : 1,
    azDeg: p.az,
    elDeg: clamp(p.el, PIN_LIMITS.el.min, PIN_LIMITS.el.max),
    size,
    feather: clamp(p.feather, 0, 1),
    stops: clamp(p.stops, PIN_LIMITS.stops.min, PIN_LIMITS.stops.max),
    color: [tint[0], tint[1], tint[2]],
  };
}

/** The pins the engine is given: the live ones, in order, at most `MAX_ENV_PINS`. */
export function wirePins(pins: readonly EnvPin[] | undefined): EnvPinWire[] {
  const out: EnvPinWire[] = [];
  for (const p of pins ?? []) {
    const w = pinWire(p);
    if (w) out.push(w);
    if (out.length === MAX_ENV_PINS) break;
  }
  return out;
}

/** A new pin of `shape` at `az`, `el`: a soft one at the middle of the ranges. */
export function newPin(shape: PinShape, az = 0, el = 35): EnvPin {
  const base = { az, el, feather: 0.35, stops: 1, k: 6500 };
  if (shape === 'D') return { shape, ...base, r: 12 };
  if (shape === 'S') return { shape, ...base, w: 80, h: 8 };
  return { shape, ...base, w: 40, h: 25 };
}

/** The pins of a project's environment. */
export const pinsOf = (env: { pins?: readonly EnvPin[] }): readonly EnvPin[] => env.pins ?? [];

/** The pins a file or a library gives, read as they are used: the ones that read right, and nothing when none does. */
export function sanitizePins(raw: unknown): EnvPin[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: EnvPin[] = [];
  for (const r of raw) {
    if (typeof r !== 'object' || r === null) continue;
    const p = r as Record<string, unknown>;
    if (p.shape !== 'D' && p.shape !== 'R' && p.shape !== 'S') continue;
    if (!finite(p.az) || !finite(p.el) || !finite(p.feather) || !finite(p.stops) || !finite(p.k)) continue;
    const pin: EnvPin = {
      shape: p.shape,
      az: p.az,
      el: clamp(p.el, PIN_LIMITS.el.min, PIN_LIMITS.el.max),
      feather: clamp(p.feather, 0, 1),
      stops: clamp(p.stops, PIN_LIMITS.stops.min, PIN_LIMITS.stops.max),
      k: clamp(p.k, PIN_LIMITS.k.min, PIN_LIMITS.k.max),
    };
    if (p.shape === 'D') pin.r = finite(p.r) ? clamp(p.r, PIN_LIMITS.r.min, PIN_LIMITS.r.max) : 12;
    else {
      pin.w = finite(p.w) ? clamp(p.w, PIN_LIMITS.size.min, PIN_LIMITS.size.max) : 40;
      pin.h = finite(p.h) ? clamp(p.h, PIN_LIMITS.size.min, PIN_LIMITS.size.max) : 20;
    }
    if (p.off === true) pin.off = true;
    out.push(pin);
    if (out.length === MAX_ENV_PINS) break;
  }
  return out.length > 0 ? out : undefined;
}

// ---------------------------------------------------------------- directions

/** The unit direction of a pin's axis in the frame of the environment's image. */
export function pinDirection(p: Pick<EnvPin, 'az' | 'el'>): Vec3 {
  return recipeDirection(p.az, p.el);
}

/** The azimuth and elevation (degrees) of a unit direction of that frame: the inverse of `pinDirection`. */
export function directionAngles(d: Vec3): { az: number; el: number } {
  const n = normalize(d);
  const az = (Math.atan2(n[0], -n[1]) * 180) / Math.PI;
  const el = (Math.asin(clamp(n[2], -1, 1)) * 180) / Math.PI;
  return { az: Math.abs(az) < 1e-9 ? 0 : az, el };
}

/** The turn of the environment about +Z, degrees, as the engine applies it to the pins (the sky is not turned). */
export function pinsRotationDeg(env: { kind: string; rotationDeg: number }): number {
  return env.kind === 'SKY' ? 0 : env.rotationDeg;
}

/** A world direction in the frame of the environment's image: turned back by the environment's rotation. */
export function worldToEnvironment(d: Vec3, rotationDeg: number): Vec3 {
  const a = (rotationDeg * Math.PI) / 180;
  const c = Math.cos(a);
  const s = Math.sin(a);
  return [c * d[0] + s * d[1], -s * d[0] + c * d[1], d[2]];
}

/** The direction of the image's frame in the world: turned by the rotation (the engine's `to_world`). */
export function environmentToWorld(d: Vec3, rotationDeg: number): Vec3 {
  return worldToEnvironment(d, -rotationDeg);
}

// ---------------------------------------------------------------- place highlight

/**
 * The direction from which the environment is seen reflected at `point` of the product, about `normal` (the smoothed one:
 * core/light-placement.ts), by the active camera: the camera's ray mirrored, as placement by reflection puts a light (L1).
 * In the world; null when the geometry is degenerate.
 */
export function highlightDirection(state: ProjectState, point: Vec3, normal: Vec3): Vec3 | null {
  const cam = activeCamera(state);
  if (!cam) return null;
  const n = normalize(normal);
  const d = normalize(sub(point, cameraPosition(cam)));
  if (length(n) === 0 || length(d) === 0) return null;
  const r = normalize(sub(d, scale(n, 2 * dot(d, n))));
  return length(r) === 0 ? null : r;
}

/** Where a pin goes to be seen reflected at `point`: its azimuth and elevation in the frame of the environment's image. */
export function highlightPosition(state: ProjectState, point: Vec3, normal: Vec3): { az: number; el: number } | null {
  const r = highlightDirection(state, point, normal);
  if (!r) return null;
  const a = directionAngles(worldToEnvironment(r, pinsRotationDeg(state.environment)));
  return { az: a.az, el: clamp(a.el, PIN_LIMITS.el.min, PIN_LIMITS.el.max) };
}

// ---------------------------------------------------------------- edits (the patches `env/set` takes)

/** The pins with `pin` added (at most `MAX_ENV_PINS`; null when there is no room). */
export function withAdded(pins: readonly EnvPin[] | undefined, pin: EnvPin): EnvPin[] | null {
  const list = pins ?? [];
  return list.length >= MAX_ENV_PINS ? null : [...list, pin];
}

/** The pins with number `i` changed by `patch` (the same list when `i` is not there). */
export function withChanged(pins: readonly EnvPin[] | undefined, i: number, patch: Partial<EnvPin>): EnvPin[] {
  const list = [...(pins ?? [])];
  if (i < 0 || i >= list.length) return list;
  list[i] = { ...list[i], ...patch };
  if (list[i].off === false) delete list[i].off;
  return list;
}

/** The pins without number `i`. */
export function withRemoved(pins: readonly EnvPin[] | undefined, i: number): EnvPin[] {
  return (pins ?? []).filter((_, k) => k !== i);
}
