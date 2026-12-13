// The effects of the brush (phase E7c, SPEC §3.3): what a painted layer does to the material under it where its mask is
// painted. Each is a *cover*: the colour, roughness, metal and clear coat of the layer replace the material's by the mask,
// and the layer may stand a little proud (relief, mm). The numbers are the look (rule 11: for the lead's verdict) and
// follow the wear's own recipes (core/wear-graph.ts WEAR_LOOK): *dust* and *rust* are its dust and patina, *scuffs* its
// edge wear, *mud* its dirt. Keys are stable: add, never rename.

import type { Label, RGB } from './types';

export type PaintEffectKey = 'wet' | 'dust' | 'snow' | 'mud' | 'frost' | 'scuffs' | 'rust';

export interface PaintEffectSpec {
  key: PaintEffectKey;
  label: Label;
  /** One line for the menu. */
  hint: Label;
  /** Linear colour of the layer. */
  color: RGB;
  /** `MIX` replaces the colour; `MULTIPLY` darkens it by the layer's (wet, mud). */
  blend: 'MIX' | 'MULTIPLY';
  /** How much of the material's colour the layer covers where fully painted, 0..1. */
  colorBy: number;
  /** The roughness where fully painted, and how much of the material's it replaces. */
  roughness: number;
  roughnessBy: number;
  /** The clear coat where fully painted (0: leaves the material's, which it only ever lowers for a dielectric). */
  coat: number;
  /** Metal where fully painted (0: dielectric: a layer on a metal makes it not one). */
  metal: number;
  /** Relief where fully painted, mm (0: none). */
  reliefMm: number;
}

export const PAINT_EFFECTS: readonly PaintEffectSpec[] = [
  {
    key: 'wet',
    label: { en: 'Wet', es: 'Mojado' },
    hint: { en: 'Darker and glossier, with a clear film', es: 'Más oscuro y brillante, con una película clara' },
    color: [0.45, 0.45, 0.47],
    blend: 'MULTIPLY',
    colorBy: 0.9,
    roughness: 0.04,
    roughnessBy: 1,
    coat: 1,
    metal: 0,
    reliefMm: 0,
  },
  {
    key: 'dust',
    label: { en: 'Dust', es: 'Polvo' },
    hint: { en: 'A pale, rough, matte veil', es: 'Un velo pálido, áspero y mate' },
    color: [0.55, 0.52, 0.48],
    blend: 'MIX',
    colorBy: 0.85,
    roughness: 0.95,
    roughnessBy: 1,
    coat: 0,
    metal: 0,
    reliefMm: 0,
  },
  {
    key: 'snow',
    label: { en: 'Snow', es: 'Nieve' },
    hint: { en: 'White, soft, standing proud of the surface', es: 'Blanca, suave, por encima de la superficie' },
    color: [0.9, 0.93, 0.97],
    blend: 'MIX',
    colorBy: 0.96,
    roughness: 0.75,
    roughnessBy: 1,
    coat: 0,
    metal: 0,
    reliefMm: 0.6,
  },
  {
    key: 'mud',
    label: { en: 'Mud and earth', es: 'Barro y tierra' },
    hint: { en: 'Dark, damp earth with a little body', es: 'Tierra oscura y húmeda, con algo de cuerpo' },
    color: [0.14, 0.095, 0.06],
    blend: 'MIX',
    colorBy: 0.96,
    roughness: 0.92,
    roughnessBy: 1,
    coat: 0,
    metal: 0,
    reliefMm: 0.4,
  },
  {
    key: 'frost',
    label: { en: 'Frost', es: 'Escarcha' },
    hint: { en: 'A thin, pale, frosted film', es: 'Una película fina, pálida y helada' },
    color: [0.78, 0.86, 0.95],
    blend: 'MIX',
    colorBy: 0.6,
    roughness: 0.55,
    roughnessBy: 0.9,
    coat: 0,
    metal: 0,
    reliefMm: 0.12,
  },
  {
    key: 'scuffs',
    label: { en: 'Scuffs', es: 'Rozaduras' },
    hint: { en: 'Light, dull marks where it has been rubbed', es: 'Marcas claras y mates donde se ha rozado' },
    color: [0.7, 0.7, 0.7],
    blend: 'MIX',
    colorBy: 0.5,
    roughness: 0.65,
    roughnessBy: 0.8,
    coat: 0,
    metal: 0,
    reliefMm: 0,
  },
  {
    key: 'rust',
    label: { en: 'Rust', es: 'Óxido' },
    hint: { en: 'Orange-brown corrosion, rough', es: 'Corrosión marrón anaranjada, áspera' },
    color: [0.32, 0.13, 0.05],
    blend: 'MIX',
    colorBy: 0.95,
    roughness: 0.85,
    roughnessBy: 1,
    coat: 0,
    metal: 0,
    reliefMm: 0.15,
  },
];

export function paintEffect(key: string): PaintEffectSpec | undefined {
  return PAINT_EFFECTS.find((e) => e.key === key);
}
