// L11: flags and reflectors, the cards that cut and bounce a light. They are ordinary primitive parts (a plane of a card
// material), placed where the light needs them and hidden to the camera (`cameraHidden`: invisible to the camera rays
// only, so they still block the light, cast its shadow and show in a glossy part's reflection, as a real flag out of frame
// does). Nothing about them is special to the engine: a flag is geometry that blocks, a bounce card geometry that scatters,
// and light linking (L8) can say that a flag cuts one light and not the others.
//
//   FLAG           black, between the light and the product: its shadow is the cut
//   NEGATIVE_FILL  a big black card beside the product, on the side away from the light: it takes away the fill
//   BOUNCE         white, on the far side: it sends the light back, soft
//   SILVER         brushed aluminium on the far side: the same, hard and brighter
//
// The placement is the one a photographer would start from, in part sizes from the rig pivot, and a start only: the card
// is a part like any, to move and resize.

import type { Label } from '../data/types';
import { lightPosition, rigPivot, levelUp, type LightInstance } from './lighting';
import { add, cross, length, normalize, scale, sub, type Vec3 } from './math';
import { eulerOf } from './sets';
import { defaultParams, normalizeParams, type PrimitiveParams } from './primitives';
import type { ProjectState } from './store';

export type LightCardKind = 'FLAG' | 'NEGATIVE_FILL' | 'BOUNCE' | 'SILVER';
export const LIGHT_CARD_KINDS: readonly LightCardKind[] = ['FLAG', 'NEGATIVE_FILL', 'BOUNCE', 'SILVER'];

export interface LightCardSpec {
  kind: LightCardKind;
  /** The catalogue material of the card. */
  material: 'CARD_BLACK' | 'CARD_WHITE' | 'ALU_BRUSH';
  label: Label;
  aux: Label;
  /** Width and height, part sizes. */
  size: readonly [number, number];
  /** Where it stands: between the light and the pivot (`between`) or on the far side from the light (`far`), part sizes from the pivot. */
  stand: 'between' | 'far';
  dist: number;
}

export const LIGHT_CARDS: Readonly<Record<LightCardKind, LightCardSpec>> = {
  FLAG: { kind: 'FLAG', material: 'CARD_BLACK', label: { en: 'Flag', es: 'Bandera' }, aux: { en: 'A black card between the light and the product: it cuts the light and casts its shadow.', es: 'Una cartulina negra entre el foco y el producto: corta la luz y proyecta su sombra.' }, size: [0.9, 1.4], stand: 'between', dist: 0.6 },
  NEGATIVE_FILL: { kind: 'NEGATIVE_FILL', material: 'CARD_BLACK', label: { en: 'Negative fill', es: 'Relleno negativo' }, aux: { en: 'A big black card beside the product, away from the light: it takes the fill off that side.', es: 'Una cartulina negra grande junto al producto, lejos del foco: quita el relleno de ese lado.' }, size: [1.4, 2], stand: 'far', dist: 1.3 },
  BOUNCE: { kind: 'BOUNCE', material: 'CARD_WHITE', label: { en: 'Bounce card', es: 'Cartulina de rebote' }, aux: { en: 'A white card on the far side that sends the light back, soft.', es: 'Una cartulina blanca al otro lado que devuelve la luz, suave.' }, size: [1.1, 1.1], stand: 'far', dist: 1 },
  SILVER: { kind: 'SILVER', material: 'ALU_BRUSH', label: { en: 'Silver reflector', es: 'Reflector plateado' }, aux: { en: 'A brushed-aluminium card on the far side that sends the light back, harder and brighter.', es: 'Una cartulina de aluminio cepillado al otro lado que devuelve la luz, más dura y brillante.' }, size: [0.8, 0.8], stand: 'far', dist: 1 },
};

/** Where a card goes and how big it is. */
export interface LightCardPlacement {
  kind: LightCardKind;
  material: string;
  params: PrimitiveParams;
  position: Vec3;
  /** Euler degrees, as the sets' cards have them. */
  rotation: Vec3;
}

/** The placement of a card of `kind` for `light`: pure, the same scene gives the same one. */
export function placeLightCard(state: ProjectState, light: Pick<LightInstance, 'az' | 'el' | 'dist'>, kind: LightCardKind): LightCardPlacement {
  const spec = LIGHT_CARDS[kind];
  const S = state.scene.partSizeMm > 0 ? state.scene.partSizeMm : 200;
  const pivot = rigPivot(state);
  const at = lightPosition(state, light);
  const toLight = normalize(sub(at, pivot));
  const horizontal = normalize([toLight[0], toLight[1], 0] as Vec3);
  const side: Vec3 = length(horizontal) > 0 ? horizontal : [0, 1, 0];
  let centre: Vec3;
  let normal: Vec3;
  if (spec.stand === 'between') {
    centre = add(pivot, scale(sub(at, pivot), spec.dist));
    normal = normalize(sub(at, centre));
  } else {
    // On the far side, a little low: the card receives the light and the product at the same angle.
    centre = add(pivot, add(scale(side, -spec.dist * S), [0, 0, 0.05 * S] as Vec3));
    normal = kind === 'NEGATIVE_FILL' ? normalize(sub(pivot, centre)) : normalize(add(normalize(sub(at, centre)), normalize(sub(pivot, centre))));
  }
  if (length(normal) === 0) normal = [0, 0, 1];
  let up = levelUp(scale(normal, -1));
  if (length(up) === 0) up = [0, 0, 1];
  const right = normalize(cross(up, normal));
  const [w, h] = spec.size;
  // The card stands on the floor: lifted when its low edge would go through it.
  const low = centre[2] - (Math.abs(up[2]) * h * S) / 2 - (Math.abs(right[2]) * w * S) / 2;
  if (low < 0) centre = [centre[0], centre[1], centre[2] - low];
  const params = normalizeParams('PLANE', { ...defaultParams('PLANE', S), width: Math.round(w * S * 10) / 10, depth: Math.round(h * S * 10) / 10 });
  return { kind, material: spec.material, params, position: centre.map((v) => Math.round(v * 1e6) / 1e6) as Vec3, rotation: eulerOf(right, up, normal) };
}
