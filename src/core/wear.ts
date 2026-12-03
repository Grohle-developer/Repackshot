// Default wear of a library material: the family
// table, then substrate colours derived from the material's own colour, then
// the patina colour of its category, then the adjustments of the preset.

import { materialPreset } from '../data/materials';
import {
  WEAR_CATEGORY_DEFAULTS,
  WEAR_PAINTED,
  WEAR_PATINA_BY_CATEGORY,
  WEAR_PRESET_OVERRIDES,
  WEAR_PROP_DEFAULTS,
} from '../data/wear';
import type { RGBA, WearPatch, WearProps } from '../data/types';

/** Moves a colour towards white by `t` (0 keeps it, 1 is white). Alpha is 1. */
export function lighten(color: readonly number[], t: number): RGBA {
  const c = [...color.slice(0, 3), 1.0];
  while (c.length < 4) c.push(1.0);
  return [c[0] + (1 - c[0]) * t, c[1] + (1 - c[1]) * t, c[2] + (1 - c[2]) * t, 1];
}

/** Moves a colour towards black by `t` (0 keeps it, 1 is black). Alpha is 1. */
export function darken(color: readonly number[], t: number): RGBA {
  const c = color.slice(0, 3);
  while (c.length < 3) c.push(0.0);
  return [c[0] * (1 - t), c[1] * (1 - t), c[2] * (1 - t), 1];
}

function withPatch(base: WearProps, patch: WearPatch): WearProps {
  return { ...base, ...patch };
}

/** Colour used for the bare metal under chipped paint. */
const BARE_METAL: RGBA = [0.6, 0.6, 0.62, 1];

/**
 * The wear a library material comes out with. Starts from the table of its
 * category, derives the edge substrate from the material's own colour (lighter
 * and smoother metal, bare metal under paint, lighter wood or plastic), sets
 * the patina colour of the category and finishes with the preset's own
 * adjustments. `refSize` is the size of the part in metres. Emitters get a
 * master amount of 0. Returns null for an unknown preset.
 */
export function wearDefaults(presetKey: string, refSize?: number): WearProps | null {
  const preset = materialPreset(presetKey);
  if (preset === undefined) return null;
  const { category, family, params } = preset;

  let out = withPatch(WEAR_PROP_DEFAULTS, WEAR_CATEGORY_DEFAULTS[category]);
  if (refSize) out = { ...out, refSize: Math.max(refSize, 1e-3) };
  if (family === 'EMISSIVE') return { ...out, amount: 0 };

  const base = params.baseColor ?? params.woodColor1 ?? params.threadColor1 ?? [0.8, 0.8, 0.8, 1];
  const metallic = params.metallic ?? 0;

  if (WEAR_PAINTED.has(presetKey)) {
    // Paint chips off at the edge and bare metal shows.
    out = {
      ...out,
      edgeColor: BARE_METAL,
      edgeMetal: 1,
      edgeRough: 0.3,
      scratchColor: BARE_METAL,
    };
  } else if (category === 'METAL' || metallic > 0.5) {
    // Worn metal at the edge is the same metal, polished by rubbing: lighter
    // and smoother. The groove of a scratch is freshly exposed metal too:
    // lighter still.
    out = {
      ...out,
      edgeColor: lighten(base, 0.3),
      edgeMetal: 1,
      edgeRough: 0.18,
      scratchColor: lighten(base, 0.45),
    };
  } else if (family === 'WOOD') {
    out = {
      ...out,
      edgeColor: lighten(base, 0.35),
      edgeMetal: 0,
      edgeRough: 0.55,
      scratchColor: lighten(base, 0.3),
    };
  } else {
    // In plastic, leather or ceramic a scratch is a darker line: the broken
    // surface stops reflecting like the rest.
    out = {
      ...out,
      edgeColor: lighten(base, 0.35),
      edgeMetal: 0,
      edgeRough: 0.5,
      scratchColor: darken(base, 0.45),
    };
  }

  out = { ...out, patinaColor: WEAR_PATINA_BY_CATEGORY[category] };
  return withPatch(out, WEAR_PRESET_OVERRIDES[presetKey] ?? {});
}

/**
 * E7: the master amount a material comes out with. Zero: a product is photographed new, and wear is asked for (the
 * levels *Used* and *Old*, a basic, the slider). The mix of its category stays (`wearDefaults`), so raising the master
 * brings in the wear that material would have. The catalogue's own amount (`WEAR_CATEGORY_DEFAULTS`) is what the
 * versions before E7 stored in every material, and drew in none.
 */
export const NEW_WEAR_AMOUNT = 0;

/** The wear a new instance of a library material gets: `wearDefaults`, clean. Null for an unknown preset. */
export function newWear(presetKey: string, refSize?: number): WearProps | null {
  const d = wearDefaults(presetKey, refSize);
  return d ? { ...d, amount: Math.min(d.amount, NEW_WEAR_AMOUNT), drawn: true, around: true } : null;
}

const sameValue = (a: unknown, b: unknown): boolean => (Array.isArray(a) && Array.isArray(b) ? a.length === b.length && a.every((x, i) => x === b[i]) : a === b);

/**
 * E7: the wear of a material read from a file. One a version that draws wear wrote (`drawn`) is taken as it is. One
 * from before was never seen: if it is still exactly what its library material came out with (`presetKey`; only the
 * part size may differ), nobody chose it, and it is made clean, so that a project of before opens looking as it
 * did; a wear somebody changed is theirs, and is drawn now.
 *
 * E7b: a wear that shows in a file of before (no `around`) keeps the look it had; one that draws nothing has none to
 * keep, and goes by the scene like a new one when it is raised.
 */
export function settleWear(wear: WearProps, presetKey: string | null): WearProps {
  const around = (w: WearProps): WearProps => (w.around === undefined && !(w.amount > 0) ? { ...w, around: true } : w);
  if (wear.drawn) return around(wear);
  const was = presetKey ? wearDefaults(presetKey) : null;
  const untouched = was !== null && (Object.keys(was) as (keyof WearProps)[]).every((k) => k === 'refSize' || k === 'drawn' || sameValue(wear[k], was[k]));
  return around({ ...wear, ...(untouched ? { amount: Math.min(wear.amount, NEW_WEAR_AMOUNT) } : {}), drawn: true });
}
