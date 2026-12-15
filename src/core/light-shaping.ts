// L11: the shape of a light's emission: a procedural profile (the feather of a panel's edge, a hot centre, barn doors and
// an egg-crate grid), a gobo (a mask the light projects), and the flags and reflectors that cut or bounce it. The engine
// (rt-core `light/shaping.rs`, the `LMOD` section) and the GPU shader (`render/gpu/wgsl.ts`) draw them; this is what the page
// decides: the numbers a light carries, how they are normalised, and the cards.
//
// The profile only ever removes light from the bare light, so `power` stays an upper bound and the viewport meter stays
// honest: the feather is a smoothstep to 0 at the panel's edge over `edge` of the half size, the hot centre dims the rim
// by `1 - hot * m²`, the barn doors cut each axis at `barn` degrees with a soft band of `barnSoft`, the grid is the share
// of an egg-crate cell that is open at an angle, `1 - tan(a) / tan(grid)` on each axis. A spot has the hot centre and the
// gobo. The gobo is a grey image (255 open) that covers the window `fov` degrees wide as the light sees it; a panel's rays
// cross it `depth` half sizes of the panel in front of it, so a big panel blurs it as a real one does.

import { GOBOS } from '../data/gobos';
import type { ImageRef } from './images';
import type { LightInstance } from './lighting';

/** The profile of a panel or a spot. Absent fields are 0 (nothing). */
export interface LightProfile {
  /** Panels: the feather of the edge, 0..1 of the half size. */
  edge?: number;
  /** Panels and spots: the rim dimmed against the centre, 0..1. */
  hot?: number;
  /** Panels: the barn doors' half angle, degrees (0: open). */
  barn?: number;
  /** Panels: the softness of the barn doors, 0..1. */
  barnSoft?: number;
  /** Panels: the egg-crate grid's angle, degrees (0: no grid). */
  grid?: number;
}

/** A gobo of a light: a catalogue pattern (`asset`, public/assets/gobo) or an image of the person's. */
export interface LightGobo {
  /** The id of a catalogue gobo (`data/gobos.ts`). */
  asset?: string;
  /** An imported image (the registry's id, as the textures' are). */
  image?: ImageRef;
  /** The full angle between the pattern's edges, degrees. */
  fov: number;
  /** Panels: how far in front of the panel the pattern is, in half sizes of the panel. */
  depth: number;
  /** Turned about the light's axis, degrees, anticlockwise as the light sees the pattern (it reads as drawn, as a slide does on the wall). */
  rotation: number;
  /** Softness, 0..1. */
  blur: number;
}

export const PROFILE_LIMITS = { barn: [10, 89], grid: [10, 89], fov: [10, 170], depth: [0, 10] } as const;

/** A gobo that was just chosen: the pattern fills a cone as wide as the light's own, panels a little in front. */
export function newGobo(source: { asset?: string; image?: ImageRef }, fov = 40): LightGobo {
  return { ...source, fov, depth: 1, rotation: 0, blur: 0 };
}

const clamp = (v: number, lo: number, hi: number): number => (Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : lo);
const unit = (v: number | undefined): number => clamp(v ?? 0, 0, 1);
const angle = (v: number | undefined, lim: readonly [number, number]): number => (v && v > 0 ? clamp(v, lim[0], lim[1]) : 0);

/** The profile as the engine takes it: every field present and in range (an angle of 0 is off). */
export function profileValues(p: LightProfile | undefined): Required<LightProfile> {
  return {
    edge: unit(p?.edge),
    hot: unit(p?.hot),
    barn: angle(p?.barn, PROFILE_LIMITS.barn),
    barnSoft: unit(p?.barnSoft),
    grid: angle(p?.grid, PROFILE_LIMITS.grid),
  };
}

/** Whether a profile changes anything. */
export function hasProfile(p: LightProfile | undefined): boolean {
  const v = profileValues(p);
  return v.edge > 0 || v.hot > 0 || v.barn > 0 || v.grid > 0;
}

/** The file name of a catalogue gobo's picture. */
export const goboFile = (id: string): string => `${id.replace(/_/g, '-')}.png`;

/** The registry id a gobo's pixels are kept under. */
export function goboImageId(g: LightGobo): string | null {
  if (g.image) return g.image.id;
  return g.asset && GOBOS.some((x) => x.id === g.asset) ? `gobo:${g.asset}` : null;
}

/** The gobo as the engine takes it (angles in range), or none when its picture is unknown. */
export function goboValues(g: LightGobo | undefined): LightGobo | undefined {
  if (!g || goboImageId(g) === null) return undefined;
  return { ...g, fov: clamp(g.fov, PROFILE_LIMITS.fov[0], PROFILE_LIMITS.fov[1]), depth: clamp(g.depth, PROFILE_LIMITS.depth[0], PROFILE_LIMITS.depth[1]), rotation: Number.isFinite(g.rotation) ? g.rotation : 0, blur: unit(g.blur) };
}

/** Whether a light carries anything of L11 that the engine reads. */
export function hasLightShaping(l: Pick<LightInstance, 'profile' | 'gobo' | 'type'>): boolean {
  if (l.type === 'SPOT') return unit(l.profile?.hot) > 0 || goboValues(l.gobo) !== undefined;
  if (l.type === 'AREA') return hasProfile(l.profile) || goboValues(l.gobo) !== undefined;
  return false;
}

/** The gobo images a set of lights uses, once each, in the order of first use. */
export function goboImagesOf(lights: readonly Pick<LightInstance, 'gobo' | 'enabled'>[]): { id: string; asset?: string; ref?: ImageRef }[] {
  const out: { id: string; asset?: string; ref?: ImageRef }[] = [];
  for (const l of lights) {
    const g = goboValues(l.gobo);
    const id = g ? goboImageId(g) : null;
    if (g && id && !out.some((o) => o.id === id)) out.push({ id, ...(g.asset ? { asset: g.asset } : {}), ...(g.image ? { ref: g.image } : {}) });
  }
  return out;
}
