// The weaves of the woven material (phase M5a): the fabrics the engine weaves thread by thread (rt_core::pattern::woven),
// after the model of Irawan and Marschner, "Specular Reflection from Woven Cloth" (ACM TOG 2012). The keys and the
// numbers are stable (rule 7: added, never renamed or renumbered): the number is what `PATN.variant` of the woven
// pattern (kind 3) holds, the engine's own enum.
//
// `warpShare` is the share of the surface the warp covers at the default thread width, as the engine measures it (its
// test pins the same numbers): the colour the Fast preview shows and the engine's weave averages to.

import type { Label } from './types';

export type WeaveKey = 'PLAIN' | 'TWILL21' | 'TWILL31' | 'SATIN5' | 'BASKET' | 'HERRINGBONE' | 'KNIT' | 'GABARDINE';

export interface WeaveInfo {
  key: WeaveKey;
  /** `PATN.variant` of a woven pattern (rt_core::pattern::woven::Weave). */
  code: number;
  label: Label;
  /** The crossings after which the diagram repeats, along the warp's width and along the weft's. */
  period: readonly [number, number];
  /** The share of the face the warp covers. */
  warpShare: number;
}

export const WOVEN_WEAVES: readonly WeaveInfo[] = [
  { key: 'PLAIN', code: 0, label: { en: 'Plain', es: 'Tafetán' }, period: [2, 2], warpShare: 0.5 },
  { key: 'TWILL21', code: 1, label: { en: 'Twill 2/1', es: 'Sarga 2/1' }, period: [3, 3], warpShare: 0.62 },
  { key: 'TWILL31', code: 2, label: { en: 'Twill 3/1', es: 'Sarga 3/1' }, period: [4, 4], warpShare: 0.685 },
  { key: 'SATIN5', code: 3, label: { en: 'Satin, 5-harness', es: 'Raso, 5 lizos' }, period: [5, 5], warpShare: 0.72 },
  { key: 'BASKET', code: 4, label: { en: 'Basket (panama)', es: 'Panamá (cesta)' }, period: [4, 4], warpShare: 0.5 },
  { key: 'HERRINGBONE', code: 5, label: { en: 'Herringbone', es: 'Espiga' }, period: [12, 4], warpShare: 0.5 },
  { key: 'KNIT', code: 6, label: { en: 'Knit (jersey)', es: 'Punto (jersey)' }, period: [1, 1], warpShare: 0.5 },
  { key: 'GABARDINE', code: 7, label: { en: 'Gabardine', es: 'Gabardina' }, period: [5, 5], warpShare: 0.56 },
];

export const WEAVE_KEYS: readonly WeaveKey[] = WOVEN_WEAVES.map((w) => w.key);

/** The engine's number of a weave key (plain for an unknown one: a project of a later version). */
export function weaveCode(key: unknown): number {
  return WOVEN_WEAVES.find((w) => w.key === key)?.code ?? 0;
}

/** The share of the face a weave's warp covers (0.5 for an unknown key). */
export function weaveWarpShare(key: unknown): number {
  return WOVEN_WEAVES.find((w) => w.key === key)?.warpShare ?? 0.5;
}

/**
 * What the woven material starts with where the inspector or a file says nothing (◆ Fable's call, ROADMAP M5a). The thread
 * width is the one the E6 cloth has (0.86 of the pitch); the twist, the highlight and the sheen are those of a cotton or
 * wool a thumb-width away: the yarn's grooves just read, the highlight is a band across the thread about a third as wide
 * along it as across, and the fibres add a soft glow at grazing angles without turning the fabric to velvet.
 */
export const WOVEN_DEFAULTS = {
  weaveType: 'PLAIN' as WeaveKey,
  warpCount: 40,
  weftCount: 40,
  threadWidth: 0.86,
  yarnTwist: 0.6,
  weaveDepth: 0.35,
  fibreRoughness: 0.45,
  highlightWidth: 0.35,
  sheen: 0.3,
  frayed: 0,
} as const;

/** Limits of the woven material's controls (the engine clamps to them too). */
export const WOVEN_LIMITS = {
  /** Threads per cm, each direction. */
  count: { min: 2, max: 200 },
  /** A thread's width over the distance between threads. */
  threadWidth: { min: 0.4, max: 0.98 },
} as const;

/**
 * What a woven fabric's fuzz starts with (phase M5b, `core/fuzz.ts`): none (`amount` 0: every fabric of before looks as it did). The
 * fibres are real curves (S8's strands) that stand off the threads: `amount` is their density as a share of the most the page grows
 * (`FUZZ_MAX_DENSITY` a square centimetre), `lengthMm` how far they stand off and `lean` how far they lie over (0: upright, 1: flat).
 */
export const FUZZ_DEFAULTS = {
  amount: 0,
  lengthMm: 1.2,
  lean: 0.45,
} as const;

/** Limits of the woven material's fuzz controls (◆ the lengths: a velvet's pile is 1 to 3 mm, a felt's fuzz under 1, a peach's under 0.5). */
export const FUZZ_LIMITS = {
  amount: { min: 0, max: 1 },
  lengthMm: { min: 0.1, max: 4 },
  lean: { min: 0, max: 1 },
} as const;
