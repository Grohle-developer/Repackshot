// Scatter (phase S1): the presets of the Scatter section, with stable keys (added, never renamed). Each is a patch over the
// defaults of core/scatter.ts `SCATTER_DEFAULTS` (never the source part or the seed: those are the person's), named for what it
// is (docs/research/particles.md §5.4: Pebbles, Sprinkles, Grass-like cover, Scatter on surface and in volume).
//
// The values are ◆ for the verdict (ROADMAP S1, rule 11): the density, the sizes and the turns are a first look at what each
// kind of piece does in a still (pebbles lie on their flat side and touch, sprinkles lie any way at all, petals follow the
// surface they fall on), not a photographic decision.

import type { Label } from './types';

/** The numbers a preset sets: some of the fields of `core/scatter.ts` `ScatterSpec` (never the source or the seed). */
export interface ScatterPresetPatch {
  mode?: 'SURFACE' | 'VOLUME';
  facing?: 'ALL' | 'UP';
  density?: number;
  limit?: number;
  minDistanceMm?: number;
  scaleMin?: number;
  scaleMax?: number;
  stretch?: number;
  align?: number;
  tiltDeg?: number;
  spinDeg?: number;
  offsetMm?: number;
  jitterMm?: number;
}

export interface ScatterPreset {
  key: string;
  label: Label;
  patch: ScatterPresetPatch;
}

export const SCATTER_PRESETS: readonly ScatterPreset[] = [
  { key: 'SURFACE', label: { en: 'Scatter on surface', es: 'Dispersar en superficie' }, patch: { mode: 'SURFACE', facing: 'UP', density: 0.5, limit: 2000, minDistanceMm: 0, scaleMin: 0.75, scaleMax: 1.25, stretch: 0.15, align: 0, tiltDeg: 10, spinDeg: 360, offsetMm: 0, jitterMm: 0 } },
  { key: 'VOLUME', label: { en: 'Scatter in volume', es: 'Dispersar en volumen' }, patch: { mode: 'VOLUME', density: 0.02, limit: 2000, minDistanceMm: 0, scaleMin: 0.75, scaleMax: 1.25, stretch: 0.1, tiltDeg: 180, spinDeg: 360, offsetMm: 0, jitterMm: 0 } },
  { key: 'PEBBLES', label: { en: 'Pebbles', es: 'Guijarros' }, patch: { mode: 'SURFACE', facing: 'UP', density: 1.2, limit: 4000, minDistanceMm: 0, scaleMin: 0.6, scaleMax: 1.4, stretch: 0.35, align: 0, tiltDeg: 25, spinDeg: 360, offsetMm: -0.15, jitterMm: 0.1 } },
  { key: 'SPRINKLES', label: { en: 'Sprinkles', es: 'Grageas' }, patch: { mode: 'SURFACE', facing: 'UP', density: 0.3, limit: 1500, minDistanceMm: 0, scaleMin: 0.85, scaleMax: 1.15, stretch: 0.05, align: 1, tiltDeg: 60, spinDeg: 360, offsetMm: 0, jitterMm: 0 } },
  { key: 'PETALS', label: { en: 'Petals', es: 'Pétalos' }, patch: { mode: 'SURFACE', facing: 'ALL', density: 0.15, limit: 800, minDistanceMm: 2, scaleMin: 0.8, scaleMax: 1.3, stretch: 0.2, align: 1, tiltDeg: 12, spinDeg: 360, offsetMm: 0.05, jitterMm: 0.05 } },
];

/** The preset of a key, or null. */
export function scatterPreset(key: string): ScatterPreset | null {
  return SCATTER_PRESETS.find((p) => p.key === key) ?? null;
}
