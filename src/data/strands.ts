// Strands (phase S8): the presets of the Strands section, with stable keys (added, never renamed). Each is a patch over the
// defaults of core/strands.ts `STRAND_DEFAULTS` (never the seed: that is the person's), named for what it is in a photographer's
// language (docs/research/particles.md §5.4: Short fur, Grass, Fuzz, Brush bristles, Long hair).
//
// The values are ◆ for the verdict (ROADMAP S8, rule 11): the densities, lengths, thicknesses and colours are a first look at
// what each kind of fibre does in a still (fur lies over and catches the light along its length, grass stands and bends,
// fuzz is a haze of very short pale fibres, bristles stand stiff and in rows, long hair falls), not a photographic decision.

import type { Label } from './types';

/** The numbers a preset sets: some of the fields of `core/strands.ts` `StrandSpec` (never the seed). */
export interface StrandPresetPatch {
  density?: number;
  limit?: number;
  facing?: 'ALL' | 'UP';
  minDistanceMm?: number;
  lengthMm?: number;
  lengthVar?: number;
  radiusMm?: number;
  taper?: number;
  detail?: number;
  lay?: number;
  combDeg?: number;
  messy?: number;
  curl?: number;
  curlRadius?: number;
  clump?: number;
  clumpMm?: number;
  stiffness?: number;
  color?: [number, number, number];
  shine?: number;
}

export interface StrandPreset {
  key: string;
  label: Label;
  patch: StrandPresetPatch;
}

export const STRAND_PRESETS: readonly StrandPreset[] = [
  {
    key: 'FUR_SHORT',
    label: { en: 'Short fur', es: 'Pelo corto' },
    patch: { density: 400, limit: 60000, facing: 'ALL', minDistanceMm: 0, lengthMm: 4, lengthVar: 0.3, radiusMm: 0.025, taper: 0.4, detail: 5, lay: 0.55, combDeg: 0, messy: 0.25, curl: 0, curlRadius: 0.04, clump: 0.15, clumpMm: 1.5, stiffness: 0.75, color: [0.16, 0.085, 0.04], shine: 0.5 },
  },
  {
    key: 'GRASS',
    label: { en: 'Grass', es: 'Hierba' },
    patch: { density: 150, limit: 60000, facing: 'UP', minDistanceMm: 0, lengthMm: 25, lengthVar: 0.45, radiusMm: 0.3, taper: 0.9, detail: 6, lay: 0.15, combDeg: 40, messy: 0.35, curl: 0, curlRadius: 0.04, clump: 0.5, clumpMm: 6, stiffness: 0.45, color: [0.04, 0.2, 0.02], shine: 0.35 },
  },
  {
    key: 'FUZZ',
    label: { en: 'Fuzz', es: 'Pelusa' },
    patch: { density: 1200, limit: 100000, facing: 'ALL', minDistanceMm: 0, lengthMm: 0.7, lengthVar: 0.4, radiusMm: 0.008, taper: 0, detail: 3, lay: 0.3, combDeg: 0, messy: 0.6, curl: 0.4, curlRadius: 0.12, clump: 0, clumpMm: 1, stiffness: 0.8, color: [0.65, 0.63, 0.58], shine: 0.2 },
  },
  {
    key: 'BRISTLES',
    label: { en: 'Brush bristles', es: 'Cerdas de cepillo' },
    patch: { density: 250, limit: 40000, facing: 'UP', minDistanceMm: 0.35, lengthMm: 14, lengthVar: 0.05, radiusMm: 0.11, taper: 0.1, detail: 3, lay: 0, combDeg: 0, messy: 0.12, curl: 0, curlRadius: 0.04, clump: 0, clumpMm: 4, stiffness: 0.95, color: [0.5, 0.4, 0.26], shine: 0.6 },
  },
  {
    key: 'LONG_HAIR',
    label: { en: 'Long hair', es: 'Pelo largo' },
    patch: { density: 120, limit: 60000, facing: 'ALL', minDistanceMm: 0, lengthMm: 60, lengthVar: 0.15, radiusMm: 0.04, taper: 0.3, detail: 9, lay: 0.75, combDeg: 0, messy: 0.15, curl: 0.8, curlRadius: 0.025, clump: 0.3, clumpMm: 5, stiffness: 0.25, color: [0.2, 0.11, 0.05], shine: 0.65 },
  },
];

/** The preset of a key, or null. */
export function strandPreset(key: string): StrandPreset | null {
  return STRAND_PRESETS.find((p) => p.key === key) ?? null;
}
