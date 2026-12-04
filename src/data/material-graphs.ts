// The example material graphs (phase M3a, the criterion of ROADMAP M3a): ten graphs the editor's Examples menu
// lays on a material, each built from the nodes of data/material-nodes.ts. Data only: core/material-examples.ts
// makes a graph of each (the catalogue's defaults for whatever an entry does not set). Keys are stable.
//
// A link is [from node, its output, to node, its input]. Coordinates are where the nodes sit on the editor's canvas.
// Sizes are in millimetres of the part; the cylindrical label of PLASTIC_LABEL is laid out for the example bottle
// (radius 31 mm, body from 5 to 98 mm): 40 mm tall at 44 mm, a third of the turn, facing the reference camera (where
// the bottle's own paper label part covers it: on any other part it shows).

import type { Label } from './types';

export interface ExampleNode {
  id: string;
  type: string;
  x: number;
  y: number;
  params?: Readonly<Record<string, unknown>>;
  inputs?: Readonly<Record<string, number | readonly [number, number, number]>>;
}

export type ExampleLink = readonly [from: string, output: string, to: string, input: string];

export interface ExampleGraph {
  key: string;
  label: Label;
  description: Label;
  nodes: readonly ExampleNode[];
  links: readonly ExampleLink[];
  /** The image node that receives the built-in label picture (core/material-examples.ts `labelPixels`). */
  labelImage?: string;
}

const OUT = (inputs: ExampleNode['inputs'] = {}, params: ExampleNode['params'] = {}): ExampleNode => ({ id: 'out', type: 'OUTPUT', x: 940, y: 40, inputs, params });

export const MATERIAL_GRAPHS: readonly ExampleGraph[] = [
  {
    key: 'PLASTIC_LABEL',
    label: { en: 'Plastic with a label', es: 'Plástico con etiqueta' },
    description: { en: 'Glossy blue plastic with a printed paper label wrapped around the front.', es: 'Plástico azul brillante con una etiqueta de papel impresa alrededor del frente.' },
    labelImage: 'img',
    nodes: [
      { id: 'map', type: 'MAPPING', x: 40, y: 60, params: { projection: 'CYLINDRICAL', axis: 'Z', sizeMm: 40, repeatU: 2.857, repeatV: 1, offsetU: 0.2778, offsetV: -1.1 } },
      { id: 'img', type: 'IMAGE', x: 280, y: 60, params: { wrap: 'CLAMP' } },
      { id: 'base', type: 'MIX', x: 520, y: 40, inputs: { a: [0.012, 0.06, 0.28] } },
      { id: 'rough', type: 'MIX', x: 520, y: 250, inputs: { a: [0.16, 0.16, 0.16], b: [0.55, 0.55, 0.55] } },
      { id: 'coat', type: 'MATH', x: 520, y: 460, params: { op: 'MULTIPLY_ADD' }, inputs: { b: -0.5, c: 0.5 } },
      OUT({ roughness: 0.16, coatRoughness: 0.02 }),
    ],
    links: [
      ['map', 'vector', 'img', 'vector'],
      ['img', 'alpha', 'base', 'fac'],
      ['img', 'color', 'base', 'b'],
      ['img', 'alpha', 'rough', 'fac'],
      ['img', 'alpha', 'coat', 'a'],
      ['base', 'color', 'out', 'baseColor'],
      ['rough', 'color', 'out', 'roughness'],
      ['coat', 'value', 'out', 'coat'],
    ],
  },
  {
    key: 'BRUSHED_SCRATCHED',
    label: { en: 'Brushed metal with scratches', es: 'Metal cepillado con arañazos' },
    description: { en: 'Steel brushed in fine horizontal lines, with scratches from a second noise that also bump it.', es: 'Acero cepillado en líneas horizontales finas, con arañazos de un segundo ruido que además lo marcan.' },
    nodes: [
      { id: 'map', type: 'MAPPING', x: 40, y: 60, params: { projection: 'OBJECT', axis: 'Z', sizeMm: 100 } },
      { id: 'sep', type: 'SEPARATE_RGB', x: 260, y: 40 },
      { id: 'zz', type: 'MATH', x: 480, y: 40, params: { op: 'MULTIPLY' }, inputs: { b: 60 } },
      { id: 'comb', type: 'COMBINE_RGB', x: 700, y: 40 },
      { id: 'brush', type: 'NOISE', x: 260, y: 300, params: { octaves: 3, gain: 0.6 }, inputs: { scale: 4 } },
      { id: 'scratch', type: 'NOISE', x: 260, y: 560, params: { kind: 'SIMPLEX', octaves: 2, seed: 7 }, inputs: { scale: 30 } },
      { id: 'mask', type: 'MATH', x: 480, y: 560, params: { op: 'SMOOTHSTEP' }, inputs: { b: 0.7, c: 0.78 } },
      { id: 'ramp', type: 'RAMP', x: 480, y: 300, params: { stops: [{ pos: 0.3, color: [0.2, 0.2, 0.2] }, { pos: 0.7, color: [0.34, 0.34, 0.34] }] } },
      { id: 'rough', type: 'MATH', x: 700, y: 330, params: { op: 'MULTIPLY_ADD' }, inputs: { b: 0.25 } },
      { id: 'bump', type: 'BUMP', x: 700, y: 560, inputs: { distance: 0.02 } },
      OUT({ baseColor: [0.62, 0.63, 0.64], metallic: 1, anisotropic: 0.8 }),
    ],
    links: [
      ['map', 'vector', 'sep', 'color'],
      ['sep', 'b', 'zz', 'a'],
      ['sep', 'r', 'comb', 'r'],
      ['sep', 'g', 'comb', 'g'],
      ['zz', 'value', 'comb', 'b'],
      ['comb', 'color', 'brush', 'vector'],
      ['map', 'vector', 'scratch', 'vector'],
      ['scratch', 'value', 'mask', 'a'],
      ['brush', 'value', 'ramp', 'fac'],
      ['mask', 'value', 'rough', 'a'],
      ['ramp', 'color', 'rough', 'c'],
      ['mask', 'value', 'bump', 'height'],
      ['rough', 'value', 'out', 'roughness'],
      ['bump', 'normal', 'out', 'normal'],
    ],
  },
  {
    key: 'MARBLE',
    label: { en: 'Marble', es: 'Mármol' },
    description: { en: 'White marble with grey veins: the sine of a coordinate bent by a noise, through a colour ramp, under a clear coat.', es: 'Mármol blanco con vetas grises: el seno de una coordenada doblada por un ruido, por una rampa de color, bajo un barniz.' },
    nodes: [
      { id: 'map', type: 'MAPPING', x: 40, y: 60, params: { projection: 'OBJECT', axis: 'Z', sizeMm: 100, rotationDeg: 30 } },
      { id: 'noise', type: 'NOISE', x: 260, y: 40, params: { octaves: 6, gain: 0.55 }, inputs: { scale: 2.5 } },
      { id: 'sep', type: 'SEPARATE_RGB', x: 260, y: 330 },
      { id: 'phase', type: 'MATH', x: 480, y: 120, params: { op: 'MULTIPLY_ADD' }, inputs: { b: 7 } },
      { id: 'x4', type: 'MATH', x: 480, y: 360, params: { op: 'MULTIPLY' }, inputs: { b: 5 } },
      { id: 'sin', type: 'MATH', x: 700, y: 120, params: { op: 'SINE' } },
      { id: 'abs', type: 'MATH', x: 700, y: 330, params: { op: 'ABSOLUTE' } },
      { id: 'pow', type: 'MATH', x: 700, y: 520, params: { op: 'POWER' }, inputs: { b: 0.55 } },
      {
        id: 'ramp',
        type: 'RAMP',
        x: 700,
        y: 720,
        params: {
          stops: [
            { pos: 0, color: [0.1, 0.1, 0.11] },
            { pos: 0.35, color: [0.5, 0.49, 0.48] },
            { pos: 1, color: [0.88, 0.87, 0.85] },
          ],
        },
      },
      OUT({ roughness: 0.15, coat: 0.7, coatRoughness: 0.03 }),
    ],
    links: [
      ['map', 'vector', 'noise', 'vector'],
      ['map', 'vector', 'sep', 'color'],
      ['sep', 'r', 'x4', 'a'],
      ['noise', 'value', 'phase', 'a'],
      ['x4', 'value', 'phase', 'c'],
      ['phase', 'value', 'sin', 'a'],
      ['sin', 'value', 'abs', 'a'],
      ['abs', 'value', 'pow', 'a'],
      ['pow', 'value', 'ramp', 'fac'],
      ['ramp', 'color', 'out', 'baseColor'],
    ],
  },
  {
    key: 'LEATHER',
    label: { en: 'Leather', es: 'Cuero' },
    description: { en: 'Brown leather: a fine grain bumped from a noise, its colour mottled by a coarser one.', es: 'Cuero marrón: un grano fino en relieve por un ruido, su color moteado por otro más grueso.' },
    nodes: [
      { id: 'grain', type: 'NOISE', x: 40, y: 60, params: { kind: 'SIMPLEX', octaves: 3, gain: 0.6 }, inputs: { scale: 90 } },
      { id: 'pits', type: 'MATH', x: 260, y: 60, params: { op: 'POWER' }, inputs: { b: 1.8 } },
      { id: 'bump', type: 'BUMP', x: 480, y: 40, inputs: { distance: 0.12, strength: 1 } },
      { id: 'mottle', type: 'NOISE', x: 40, y: 360, params: { octaves: 4 }, inputs: { scale: 6 } },
      {
        id: 'ramp',
        type: 'RAMP',
        x: 260,
        y: 360,
        params: {
          stops: [
            { pos: 0.3, color: [0.07, 0.035, 0.018] },
            { pos: 0.7, color: [0.2, 0.1, 0.05] },
          ],
        },
      },
      { id: 'rough', type: 'MATH', x: 480, y: 330, params: { op: 'MULTIPLY_ADD' }, inputs: { b: 0.3, c: 0.42 } },
      OUT({ coat: 0.08, coatRoughness: 0.3 }),
    ],
    links: [
      ['grain', 'value', 'pits', 'a'],
      ['pits', 'value', 'bump', 'height'],
      ['mottle', 'value', 'ramp', 'fac'],
      ['grain', 'value', 'rough', 'a'],
      ['ramp', 'color', 'out', 'baseColor'],
      ['rough', 'value', 'out', 'roughness'],
      ['bump', 'normal', 'out', 'normal'],
    ],
  },
  {
    key: 'WOOD_TWO_NOISES',
    // M3c (decision 1.6): rebuilt on the Wood node with the catalogue's oak, so it looks as the Wood family does (until
    // M3c it was two noises and a ramp, rings around the part's axis that did not look like the family's wood). Its key
    // stays (CLAUDE.md rule 7); its name is the wood it is now.
    label: { en: 'Oak (Wood node)', es: 'Roble (nodo Madera)' },
    description: {
      en: 'The catalogue’s oak through the Wood node: fine straight rings, ring-porous pores and fibres, in millimetres of the part, as the Wood family draws it.',
      es: 'El roble del catálogo con el nodo Madera: anillos finos y rectos, poros en anillo y fibras, en milímetros de la pieza, como lo pinta la familia Madera.',
    },
    nodes: [
      {
        id: 'wood',
        type: 'WOOD',
        x: 360,
        y: 40,
        params: {
          woodColor1: [0.56, 0.38, 0.21],
          woodColor2: [0.3, 0.18, 0.09],
          ringDensity: 33,
          ringVariation: 0.45,
          ringNoise: 0.35,
          axialNoise: 0.25,
          colorNoise: 0.2,
          ringContrast: 0.35,
          poreSize: 0.3,
          poreDepth: 0.5,
          poreBand: 1,
        },
        inputs: { roughness: 0.4 },
      },
      OUT({ baseColor: [0.456, 0.3, 0.162], roughness: 0.4 }),
    ],
    links: [
      ['wood', 'color', 'out', 'baseColor'],
      ['wood', 'roughness', 'out', 'roughness'],
      ['wood', 'anisotropy', 'out', 'anisotropic'],
      ['wood', 'normal', 'out', 'normal'],
    ],
  },
  {
    key: 'GLASS_DIRT',
    label: { en: 'Glass with Fresnel dirt', es: 'Vidrio con suciedad por Fresnel' },
    description: { en: 'Clear glass whose dust settles in patches and shows where the surface turns away from the view.', es: 'Vidrio transparente cuyo polvo se posa en manchas y se ve donde la superficie se aparta de la vista.' },
    nodes: [
      { id: 'fres', type: 'FRESNEL', x: 40, y: 60, inputs: { blend: 0.35 } },
      { id: 'noise', type: 'NOISE', x: 40, y: 300, params: { octaves: 5 }, inputs: { scale: 8 } },
      { id: 'patch', type: 'MATH', x: 260, y: 300, params: { op: 'SMOOTHSTEP' }, inputs: { b: 0.45, c: 0.7 } },
      { id: 'dirt', type: 'MATH', x: 480, y: 120, params: { op: 'MULTIPLY' } },
      { id: 'base', type: 'MIX', x: 700, y: 20, inputs: { a: [0.97, 0.98, 0.98], b: [0.42, 0.37, 0.3] } },
      { id: 'trans', type: 'MATH', x: 700, y: 260, params: { op: 'MULTIPLY_ADD' }, inputs: { b: -0.75, c: 1 } },
      { id: 'rough', type: 'MATH', x: 700, y: 470, params: { op: 'MULTIPLY_ADD' }, inputs: { b: 0.6, c: 0.01 } },
      OUT({ ior: 1.52 }, { absorptionMm: 60 }),
    ],
    links: [
      ['noise', 'value', 'patch', 'a'],
      ['fres', 'facing', 'dirt', 'a'],
      ['patch', 'value', 'dirt', 'b'],
      ['dirt', 'value', 'base', 'fac'],
      ['dirt', 'value', 'trans', 'a'],
      ['dirt', 'value', 'rough', 'a'],
      ['base', 'color', 'out', 'baseColor'],
      ['trans', 'value', 'out', 'transmission'],
      ['rough', 'value', 'out', 'roughness'],
    ],
  },
  {
    key: 'CHECKS',
    label: { en: 'Checks', es: 'Cuadros' },
    description: { en: 'Black and white checks on a box projection, glossy.', es: 'Cuadros negros y blancos con una proyección de caja, brillante.' },
    nodes: [
      { id: 'map', type: 'MAPPING', x: 40, y: 60, params: { projection: 'BOX', sizeMm: 100 } },
      { id: 'check', type: 'CHECKER', x: 300, y: 60, inputs: { scale: 8, color1: [0.82, 0.82, 0.8], color2: [0.03, 0.03, 0.035] } },
      OUT({ roughness: 0.28, coat: 0.3, coatRoughness: 0.04 }),
    ],
    links: [
      ['map', 'vector', 'check', 'vector'],
      ['check', 'color', 'out', 'baseColor'],
    ],
  },
  {
    key: 'METALLIC_FLAKES',
    label: { en: 'Metallic paint with flakes', es: 'Pintura metalizada con copos' },
    description: { en: 'Deep red car paint under a clear coat, its flakes a fine noise that tilts the normal outwards and lifts the colour.', es: 'Pintura roja de coche bajo un barniz, sus copos un ruido fino que inclina la normal hacia fuera y aclara el color.' },
    // C1: the noise's red and green tilt the normal and its blue is held at 1, so every flake faces out of the
    // surface (a noise's own blue put half of them into it).
    nodes: [
      { id: 'flakes', type: 'NOISE', x: 40, y: 60, params: { octaves: 1 }, inputs: { scale: 900 } },
      { id: 'split', type: 'SEPARATE_RGB', x: 260, y: 60 },
      { id: 'tilt', type: 'COMBINE_RGB', x: 440, y: 60, inputs: { b: 1 } },
      { id: 'nmap', type: 'NORMAL_MAP', x: 640, y: 60, inputs: { strength: 0.35 } },
      { id: 'sparkle', type: 'NOISE', x: 40, y: 330, params: { octaves: 1, seed: 3 }, inputs: { scale: 900 } },
      { id: 'mix', type: 'MIX', x: 300, y: 330, inputs: { a: [0.3, 0.012, 0.02], b: [0.62, 0.07, 0.06] } },
      OUT({ metallic: 0.7, roughness: 0.33, coat: 1, coatRoughness: 0.02 }),
    ],
    links: [
      ['flakes', 'color', 'split', 'color'],
      ['split', 'r', 'tilt', 'r'],
      ['split', 'g', 'tilt', 'g'],
      ['tilt', 'color', 'nmap', 'color'],
      ['sparkle', 'value', 'mix', 'fac'],
      ['mix', 'color', 'out', 'baseColor'],
      ['nmap', 'normal', 'out', 'normal'],
    ],
  },
  {
    key: 'GLAZED_CERAMIC',
    label: { en: 'Glazed ceramic', es: 'Cerámica con esmalte' },
    description: { en: 'Celadon glaze that pools towards the foot: its clear coat and its colour follow a ramp of the height.', es: 'Esmalte celadón que se acumula hacia el pie: su barniz y su color siguen una rampa de la altura.' },
    nodes: [
      { id: 'map', type: 'MAPPING', x: 40, y: 60, params: { projection: 'OBJECT', axis: 'Y', sizeMm: 100 } },
      { id: 'grad', type: 'GRADIENT', x: 260, y: 40 },
      { id: 'noise', type: 'NOISE', x: 260, y: 230, inputs: { scale: 3 } },
      { id: 'g', type: 'MATH', x: 480, y: 120, params: { op: 'MULTIPLY_ADD' }, inputs: { b: 0.25 } },
      {
        id: 'coat',
        type: 'RAMP',
        x: 700,
        y: 40,
        params: {
          stops: [
            { pos: 0, color: [1, 1, 1] },
            { pos: 0.55, color: [0.8, 0.8, 0.8] },
            { pos: 1, color: [0.35, 0.35, 0.35] },
          ],
        },
      },
      {
        id: 'color',
        type: 'RAMP',
        x: 700,
        y: 300,
        params: {
          stops: [
            { pos: 0.05, color: [0.1, 0.2, 0.15] },
            { pos: 0.6, color: [0.3, 0.46, 0.36] },
            { pos: 1, color: [0.42, 0.56, 0.47] },
          ],
        },
      },
      OUT({ roughness: 0.3, coatRoughness: 0.01, subsurface: 0.2 }),
    ],
    links: [
      ['map', 'vector', 'grad', 'vector'],
      ['map', 'vector', 'noise', 'vector'],
      ['noise', 'value', 'g', 'a'],
      ['grad', 'value', 'g', 'c'],
      ['g', 'value', 'coat', 'fac'],
      ['g', 'value', 'color', 'fac'],
      ['coat', 'color', 'out', 'coat'],
      ['color', 'color', 'out', 'baseColor'],
    ],
  },
  {
    key: 'STRIPES',
    label: { en: 'Stripes', es: 'Rayas' },
    description: { en: 'Navy and cream bands along the mesh’s UVs, the cream ones matte.', es: 'Bandas azul marino y crema a lo largo de las UV de la malla, las crema mates.' },
    nodes: [
      { id: 'map', type: 'MAPPING', x: 40, y: 60, params: { projection: 'UV' } },
      { id: 'stripes', type: 'STRIPES', x: 260, y: 60, params: { axis: 'Y', softness: 0.15 }, inputs: { scale: 10, width: 0.5, color1: [0.74, 0.69, 0.58], color2: [0.015, 0.03, 0.09] } },
      { id: 'rough', type: 'MATH', x: 520, y: 260, params: { op: 'MULTIPLY_ADD' }, inputs: { b: 0.35, c: 0.2 } },
      OUT({ coat: 0.2 }),
    ],
    links: [
      ['map', 'vector', 'stripes', 'vector'],
      ['stripes', 'color', 'out', 'baseColor'],
      ['stripes', 'value', 'rough', 'a'],
      ['rough', 'value', 'out', 'roughness'],
    ],
  },
];

/**
 * The tyres of the catalogue (materials.ts `TYRE_NEW`, `TYRE_USED`, `TYRE_OLD`): carbon-black rubber in three states,
 * not examples of the editor. What their numbers come from:
 *   - colour: carbon black makes a tread compound reflect 2 to 4 % of the light, mottled over a centimetre or so as the
 *     compound is never perfectly even. Sun and ozone dry the surface of an old one to a greyer, paler skin;
 *   - skin: the mould leaves a fine stipple, a fraction of a millimetre, as relief and as roughness. A new tyre is a
 *     soft satin, leather's sheen (roughness about 0.4); road use mattes it (about 0.65); an old one is dry (0.85);
 *   - bloom: the waxes and antiozonants a tyre carries migrate to the surface and leave a brownish haze in patches,
 *     rougher where it lies: faint on a used one, heavy and wider on an old one;
 *   - stains: on an old one, pale tide marks where water dried with the road's dirt in it;
 *   - cracks: ozone crazing, a network of fine cracks about a centimetre apart (the ridges of two noises, a quarter of
 *     a millimetre wide and 0.3 mm deep), over the areas that aged most;
 *   - wear: edges scuffed greyer and rougher, grooves holding road dust (the engine's curvature, 1.5 mm).
 * The index is rubber's, 1.52. Sizes are millimetres of the part (a noise's scale is cells per 100 mm).
 */
interface TyreLook {
  key: string;
  label: ExampleGraph['label'];
  description: ExampleGraph['description'];
  /** The compound's two ends, linear. */
  rubber: readonly [Rgb, Rgb];
  /** Roughness of the clean skin: `base` to `base + skin`. */
  rough: { base: number; skin: number };
  /** Height of the mould's stipple, mm. */
  reliefMm: number;
  bloom?: { from: number; to: number; amount: number; color: Rgb; rough: number };
  stains?: { amount: number; color: Rgb };
  scuff?: { amount: number; color: Rgb };
  dust?: { amount: number; color: Rgb };
  cracks?: { depthMm: number; color: Rgb };
}
type Rgb = readonly [number, number, number];

const TYRE_LOOKS: readonly TyreLook[] = [
  {
    key: 'TYRE_NEW',
    label: { en: 'Tyre rubber, new', es: 'Caucho de neumático nuevo' },
    description: {
      en: 'A new tyre: deep carbon-black rubber with the soft, leather-like sheen of the mould’s fine stipple.',
      es: 'Un neumático nuevo: caucho negro de humo profundo con el brillo suave, como de cuero, del punteado fino del molde.',
    },
    rubber: [
      [0.016, 0.0155, 0.015],
      [0.022, 0.021, 0.02],
    ],
    rough: { base: 0.36, skin: 0.1 },
    reliefMm: 0.02,
  },
  {
    key: 'TYRE_USED',
    label: { en: 'Tyre rubber, used', es: 'Caucho de neumático usado' },
    description: {
      en: 'A used tyre: rubber matted by the road, its stipple and mottled compound showing, a faint brownish bloom, scuffed edges and dust in the grooves.',
      es: 'Un neumático usado: caucho matificado por la carretera, con su punteado y su compuesto moteado a la vista, un leve velo pardo, aristas rozadas y polvo en las ranuras.',
    },
    rubber: [
      [0.022, 0.021, 0.02],
      [0.031, 0.03, 0.028],
    ],
    rough: { base: 0.62, skin: 0.16 },
    reliefMm: 0.035,
    bloom: { from: 0.58, to: 0.8, amount: 0.35, color: [0.062, 0.056, 0.048], rough: 0.14 },
    scuff: { amount: 0.3, color: [0.058, 0.057, 0.055] },
    dust: { amount: 0.35, color: [0.075, 0.069, 0.06] },
  },
  {
    key: 'TYRE_OLD',
    label: { en: 'Tyre rubber, old and cracked', es: 'Caucho de neumático viejo y agrietado' },
    description: {
      en: 'An old tyre: dry, greyed rubber crazed by ozone, heavy brown bloom, pale water stains, worn edges and road dirt.',
      es: 'Un neumático viejo: caucho seco y agrisado, cuarteado por el ozono, con mucho velo pardo, manchas claras de agua, aristas gastadas y tierra.',
    },
    rubber: [
      [0.025, 0.024, 0.022],
      [0.035, 0.033, 0.03],
    ],
    rough: { base: 0.74, skin: 0.1 },
    reliefMm: 0.03,
    bloom: { from: 0.5, to: 0.72, amount: 0.35, color: [0.07, 0.06, 0.048], rough: 0.08 },
    stains: { amount: 0.25, color: [0.062, 0.06, 0.056] },
    scuff: { amount: 0.4, color: [0.07, 0.068, 0.064] },
    dust: { amount: 0.6, color: [0.1, 0.09, 0.072] },
    cracks: { depthMm: 0.3, color: [0.005, 0.005, 0.005] },
  },
];

/** The graph of one tyre: a colour chain and a roughness chain, each taking the layers the look has, in order. */
function tyreGraph(t: TyreLook): ExampleGraph {
  const nodes: ExampleNode[] = [];
  const links: ExampleLink[] = [];
  const node = (id: string, type: string, x: number, y: number, params?: ExampleNode['params'], inputs?: ExampleNode['inputs']) =>
    nodes.push({ id, type, x, y, ...(params ? { params } : {}), ...(inputs ? { inputs } : {}) });
  const link = (from: string, output: string, to: string, input: string) => links.push([from, output, to, input]);
  const noise = (id: string, y: number, kind: string, octaves: number, seed: number, scale: number) =>
    node(id, 'NOISE', 40, y, { kind, octaves, gain: id === 'mottle' ? 0.55 : 0.5, seed }, { scale });
  const math = (id: string, x: number, y: number, op: string, inputs: ExampleNode['inputs'], clamp = false) =>
    node(id, 'MATH', x, y, clamp ? { op, clamp } : { op }, inputs);

  noise('skin', 40, 'SIMPLEX', 2, 11, 700);
  noise('mottle', 230, 'PERLIN', 4, 3, 9);
  node('rubber', 'RAMP', 260, 230, {
    stops: [
      { pos: 0.2, color: t.rubber[0] },
      { pos: 0.8, color: t.rubber[1] },
    ],
  });
  link('mottle', 'value', 'rubber', 'fac');
  math('roughSkin', 480, 40, 'MULTIPLY_ADD', { b: t.rough.skin, c: t.rough.base });
  link('skin', 'value', 'roughSkin', 'a');
  let color = 'rubber';
  let rough = 'roughSkin';
  let x = 700;
  // A layer: `fac` (a node's value) times `amount` lays `layer` over the colour so far, and adds `dRough` times it to the roughness.
  const layer = (id: string, fac: readonly [string, string], amount: number, layerColor: Rgb, dRough: number) => {
    math(`${id}Amount`, x - 220, 1000 + nodes.length * 10, 'MULTIPLY', { b: amount });
    link(fac[0], fac[1], `${id}Amount`, 'a');
    node(id, 'MIX', x, 230, undefined, { b: layerColor });
    link(color, 'color', id, 'a');
    link(`${id}Amount`, 'value', id, 'fac');
    color = id;
    if (dRough !== 0) {
      math(`${id}Rough`, x, 40, 'MULTIPLY_ADD', { b: dRough });
      link(fac[0], fac[1], `${id}Rough`, 'a');
      link(rough, 'value', `${id}Rough`, 'c');
      rough = `${id}Rough`;
    }
    x += 220;
  };

  if (t.bloom) {
    noise('bloomNoise', 420, 'PERLIN', 5, 7, 2.5);
    math('bloomMask', 260, 420, 'SMOOTHSTEP', { b: t.bloom.from, c: t.bloom.to });
    link('bloomNoise', 'value', 'bloomMask', 'a');
    layer('bloom', ['bloomMask', 'value'], t.bloom.amount, t.bloom.color, t.bloom.rough);
  }
  if (t.stains) {
    // Tide marks: a narrow band of a noise, so the stains have sharp, wandering rims.
    noise('stainNoise', 520, 'PERLIN', 4, 31, 5);
    math('stainMask', 260, 520, 'SMOOTHSTEP', { b: 0.56, c: 0.6 });
    link('stainNoise', 'value', 'stainMask', 'a');
    layer('stains', ['stainMask', 'value'], t.stains.amount, t.stains.color, 0.05);
  }
  if (t.scuff || t.dust) node('curv', 'CURVATURE', 40, 610, { radiusMm: 1.5 });
  if (t.scuff) layer('scuff', ['curv', 'edges'], t.scuff.amount, t.scuff.color, 0.1);
  if (t.dust) layer('dust', ['curv', 'cavities'], t.dust.amount, t.dust.color, 0.18);

  let height: readonly [string, string] = ['skin', 'value'];
  let distance = t.reliefMm;
  if (t.cracks) {
    // Ozone crazing: where either of two noises crosses its middle, a crack (1 on it, 0 off it); only over the areas
    // a third noise says aged most. A fine noise added to both breaks their lines into a jagged run.
    noise('jag', 700, 'PERLIN', 1, 24, 90);
    for (const [id, seed, scale, octaves, y] of [['crackA', 21, 9, 2, 800], ['crackB', 22, 15, 1, 900]] as const) {
      noise(id, y, 'PERLIN', octaves, seed, scale);
      math(`${id}Jag`, 260, y, 'MULTIPLY_ADD', { b: 0.08 });
      link('jag', 'value', `${id}Jag`, 'a');
      link(id, 'value', `${id}Jag`, 'c');
      math(`${id}Mid`, 370, y, 'SUBTRACT', { b: 0.54 });
      link(`${id}Jag`, 'value', `${id}Mid`, 'a');
      math(`${id}Abs`, 480, y, 'ABSOLUTE', {});
      link(`${id}Mid`, 'value', `${id}Abs`, 'a');
      math(`${id}Off`, 700, y, 'SMOOTHSTEP', { b: 0, c: 0.012 });
      link(`${id}Abs`, 'value', `${id}Off`, 'a');
    }
    math('crackOff', 920, 850, 'MINIMUM', {});
    link('crackAOff', 'value', 'crackOff', 'a');
    link('crackBOff', 'value', 'crackOff', 'b');
    math('crackOn', 1140, 850, 'SUBTRACT', { a: 1 });
    link('crackOff', 'value', 'crackOn', 'b');
    noise('agedNoise', 1000, 'PERLIN', 3, 23, 3);
    math('aged', 260, 1000, 'SMOOTHSTEP', { b: 0.45, c: 0.6 });
    link('agedNoise', 'value', 'aged', 'a');
    math('crack', 1360, 850, 'MULTIPLY', {});
    link('crackOn', 'value', 'crack', 'a');
    link('aged', 'value', 'crack', 'b');
    layer('cracked', ['crack', 'value'], 1, t.cracks.color, 0.1);
    // The relief in millimetres: the stipple's, less the cracks' depth.
    math('stippleMm', 480, 1200, 'MULTIPLY', { b: t.reliefMm });
    link('skin', 'value', 'stippleMm', 'a');
    math('reliefMm', 700, 1200, 'MULTIPLY_ADD', { b: -t.cracks.depthMm });
    link('crack', 'value', 'reliefMm', 'a');
    link('stippleMm', 'value', 'reliefMm', 'c');
    height = ['reliefMm', 'value'];
    distance = 1;
  }
  math('roughness', x, 40, 'MULTIPLY_ADD', { b: 1, c: 0 }, true);
  link(rough, 'value', 'roughness', 'a');
  node('relief', 'BUMP', x, 610, undefined, { distance, strength: 1 });
  link(height[0], height[1], 'relief', 'height');
  node('out', 'OUTPUT', x + 240, 40, undefined, { ior: 1.52, coat: 0 });
  link(color, 'color', 'out', 'baseColor');
  link('roughness', 'value', 'out', 'roughness');
  link('relief', 'normal', 'out', 'normal');
  return { key: t.key, label: t.label, description: t.description, nodes, links };
}

/** The three tyres' graphs, by their catalogue key. */
export const TYRE_GRAPHS: Readonly<Record<'TYRE_NEW' | 'TYRE_USED' | 'TYRE_OLD', ExampleGraph>> = Object.fromEntries(
  TYRE_LOOKS.map((t) => [t.key, tyreGraph(t)]),
) as Record<'TYRE_NEW' | 'TYRE_USED' | 'TYRE_OLD', ExampleGraph>;

export function exampleGraphDef(key: string): ExampleGraph | undefined {
  return MATERIAL_GRAPHS.find((g) => g.key === key);
}
