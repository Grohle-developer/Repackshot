// The handheld camera (phase N4, STUDIO-TOOLS §4): a smooth, seeded noise that shakes the camera's rotation (pitch and
// yaw) and position, as a HANDHELD clip of the camera track. Pure and deterministic: the noise is value noise on an
// integer lattice, hashed with integer arithmetic only (no Math.sin, no clock, no Math.random), so the same seed gives
// the same shake at the same time on every machine and in every frame order. The camera has no roll (core/camera.ts), so
// the roll of the presets is not played; the clip shakes what the camera can show.

import { handheldPreset } from '../data/camera-moves';
import { clamp, type Vec3 } from './math';

/** What a HANDHELD clip carries. Amplitudes are copied from the preset, so a saved project keeps its shake. */
export interface HandheldParams {
  /** Whole number; another seed is another shake. */
  seed: number;
  /** A multiplier of the peak amplitudes below, 0..HANDHELD_MAX_INTENSITY: 0 is a steady camera. */
  intensity: number;
  /** The lowest frequency of the noise, hertz: the slow drift. Each octave doubles it. */
  frequencyHz: number;
  /** Layers of noise, 1..5, each twice as fast and half as strong. */
  octaves: number;
  /** Peak rotation at intensity 1, degrees. */
  pitchDeg: number;
  yawDeg: number;
  /** Peak translation at intensity 1, in part sizes. */
  positionParts: number;
  /** The preset it started from, for the panel (absent: set by hand). */
  preset?: string;
}

export const HANDHELD_MAX_INTENSITY = 3;
export const HANDHELD_MIN_HZ = 0.05;
export const HANDHELD_MAX_HZ = 6;
export const HANDHELD_MAX_OCTAVES = 5;
/** Seconds a handheld clip takes to come in and to go out, at most (a quarter of a short clip). */
export const HANDHELD_FADE_S = 0.4;

const finite = (n: unknown, fallback: number): number => (typeof n === 'number' && Number.isFinite(n) ? n : fallback);

/** The shake a preset names (subtle, medium, strong), at its own intensity. Null for an unknown key. */
export function handheldFromPreset(key: string, over: Partial<HandheldParams> = {}): HandheldParams | null {
  const p = handheldPreset(key);
  if (!p) return null;
  return sanitizeHandheld({
    seed: p.seed,
    intensity: 1,
    frequencyHz: p.bandHz[0],
    octaves: p.octaves,
    pitchDeg: p.rotationDeg.pitch,
    yawDeg: p.rotationDeg.yaw,
    positionParts: p.positionPartSizes,
    preset: key,
    ...over,
  });
}

/** A saved or typed shake brought within its limits; a missing or damaged one is null. */
export function sanitizeHandheld(p: Partial<HandheldParams> | undefined | null): HandheldParams | null {
  if (!p || typeof p !== 'object') return null;
  const out: HandheldParams = {
    seed: Math.trunc(finite(p.seed, 1)) | 0,
    intensity: clamp(finite(p.intensity, 1), 0, HANDHELD_MAX_INTENSITY),
    frequencyHz: clamp(finite(p.frequencyHz, 0.5), HANDHELD_MIN_HZ, HANDHELD_MAX_HZ),
    octaves: clamp(Math.round(finite(p.octaves, 3)), 1, HANDHELD_MAX_OCTAVES),
    pitchDeg: Math.max(0, finite(p.pitchDeg, 0)),
    yawDeg: Math.max(0, finite(p.yawDeg, 0)),
    positionParts: Math.max(0, finite(p.positionParts, 0)),
  };
  if (typeof p.preset === 'string') out.preset = p.preset;
  return out;
}

/** A hash of three integers to -1..1, with 32-bit integer arithmetic only. */
function lattice(seed: number, channel: number, i: number): number {
  let x = Math.imul(seed | 0, 0x27d4eb2d) ^ Math.imul(channel | 0, 0x165667b1) ^ Math.imul(i | 0, 0x9e3779b1);
  x ^= x >>> 15;
  x = Math.imul(x, 0x85ebca6b);
  x ^= x >>> 13;
  x = Math.imul(x, 0xc2b2ae35);
  x ^= x >>> 16;
  return ((x >>> 0) / 4294967295) * 2 - 1;
}

/** Smooth value noise, -1..1: the lattice values blended with the quintic curve (continuous, with a continuous slope). */
export function noise1(seed: number, channel: number, x: number): number {
  const i = Math.floor(x);
  const f = x - i;
  const u = f * f * f * (f * (f * 6 - 15) + 10);
  const a = lattice(seed, channel, i);
  const b = lattice(seed, channel, i + 1);
  return a + (b - a) * u;
}

/** Layers of noise, -1..1: the octaves summed with halving weights and divided by their total, so it never leaves -1..1. */
export function fractalNoise(seed: number, channel: number, t: number, frequencyHz: number, octaves: number): number {
  let sum = 0;
  let total = 0;
  let w = 1;
  let f = frequencyHz;
  for (let o = 0; o < octaves; o++) {
    // Each octave has its own lattice (the octave number in the channel), so the layers are not copies of one another.
    sum += w * noise1(seed, channel * 8 + o, t * f);
    total += w;
    w *= 0.5;
    f *= 2;
  }
  return total > 0 ? sum / total : 0;
}

/** The shake at an instant: the camera's turn about its own position, degrees, and its offset along its own axes (right, forward, up), part sizes. */
export interface HandheldShake {
  pitchDeg: number;
  yawDeg: number;
  offset: Vec3;
}

/**
 * The shake of a handheld camera at time `t` seconds, scaled by `envelope` (0..1, how much of it the clip lets through
 * now). Each peak is bounded by its amplitude times the intensity, and at intensity 0 everything is exactly zero.
 */
export function handheldAt(params: HandheldParams, t: number, envelope = 1): HandheldShake {
  const k = clamp(envelope, 0, 1) * params.intensity;
  if (!(k > 0)) return { pitchDeg: 0, yawDeg: 0, offset: [0, 0, 0] };
  const n = (channel: number) => fractalNoise(params.seed, channel, t, params.frequencyHz, params.octaves);
  return {
    pitchDeg: n(0) * params.pitchDeg * k,
    yawDeg: n(1) * params.yawDeg * k,
    offset: [n(2) * params.positionParts * k, n(3) * params.positionParts * k, n(4) * params.positionParts * k],
  };
}

/** How much of the shake a clip lets through at `t`: 0 outside it, rising and falling smoothly at its ends, 1 between. */
export function handheldEnvelope(start: number, end: number, t: number): number {
  if (!(end > start) || t <= start || t >= end) return 0;
  const edge = Math.min(HANDHELD_FADE_S, (end - start) / 4);
  const x = Math.min((t - start) / edge, (end - t) / edge, 1);
  return x * x * (3 - 2 * x);
}
