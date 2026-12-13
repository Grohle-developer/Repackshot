// The catalogue of ambient effects (phase S4a, ROADMAP S0 and S4a): particles of the air that need no cache,
// evaluated by the engine's own simulator (engine/crates/rt-sim) from the parameters below. The keys are stable
// (rule 7: added, never renamed); `code` is the `kind` the RSB `FXAM` section carries.
//
// The values of `values` and of `material` were proposed with the contact sheet `out/ambient-sheet.html` and
// accepted by the lead (rule 11, ROADMAP S4a verdict); changing them is the lead's call. The three S5 effects (volumes: haze,
// light shafts, ground fog) are not particles: they carry a `volume` (density, albedo, anisotropy, the fog's height) that the
// engine reads as a participating medium (the RSB `VOLM` section, rt-core integrator/volume.rs). Their defaults are this phase's
// proposals for the lead's verdict (rule 11, ◆ in the ROADMAP's S5).
//
// S3 adds the drop shape (a round body and a tip trailing it), the mixes of shapes, the variation of the drops' and the
// streaks' lengths, and the preset WATER_DROPS: its values, the drop's length and tip, and the mix's default weights are
// this phase's proposals for the lead's verdict (rule 11, ◆ in the ROADMAP's S3).

import type { Label, RGB } from './types';

export type EffectKind =
  | 'DUST_MOTES'
  | 'POLLEN'
  | 'RAIN'
  | 'SNOW'
  | 'DUST_CLOUD'
  | 'ASH'
  | 'BUBBLES'
  | 'CONFETTI'
  | 'HAZE'
  | 'LIGHT_SHAFTS'
  | 'GROUND_FOG'
  | 'WATER_DROPS'
  | 'STEAM_CUP'
  | 'RISING_SMOKE'
  | 'MIST_PLUME';

/** S3 adds DROP: the convex hull of a round body and a smaller tip that trails it (rt_sim::Shape::Drop). */
export type EffectShape = 'SPHERE' | 'DISC' | 'CAPSULE' | 'DROP';

/** The shapes in the order of the engine's codes (FXAM `shape`, and the weights of a mix: rt_sim::MIX_SHAPES). */
export const EFFECT_SHAPES: readonly EffectShape[] = ['SPHERE', 'DISC', 'CAPSULE', 'DROP'];

/** S3: the weights of a mix of shapes (each particle picks one in proportion), and whether the mix is on. */
export interface ShapeMix {
  on: boolean;
  SPHERE: number;
  DISC: number;
  CAPSULE: number;
  DROP: number;
}

/** S3: a drop's length (its tip's centre from its body's, in body radii) and its tip's radius over its body's. */
export const DROP_TAIL = 1.6;
export const DROP_TIP = 0.15;
/** S3: the mix an effect starts from when Mix is chosen: every shape alike, drops twice (a proposal, rule 11). */
export const DEFAULT_MIX: Readonly<ShapeMix> = { on: false, SPHERE: 1, DISC: 1, CAPSULE: 1, DROP: 2 };

/**
 * S5: what a volume effect is: a participating medium (the air), not particles. `density` is the extinction in 1/m (the light
 * that goes a metre through it keeps `exp(-density)`; for ground fog, at the floor), `albedo` the share of it that is scattered
 * rather than absorbed, per channel, `anisotropy` the Henyey–Greenstein asymmetry (0 even, + towards the light's way on,
 * - back), `heightMm` the ground fog's scale height (the density has dropped by 1/e there; unused by the others).
 */
export interface EffectVolume {
  density: number;
  albedo: RGB;
  anisotropy: number;
  heightMm: number;
}

/** S5: the range of a volume's density (1/m), its anisotropy and its fog height (mm) the engine and the interface accept. */
export const VOLUME_DENSITY_MAX = 20;
export const VOLUME_ANISOTROPY_MAX = 0.9;
export const VOLUME_HEIGHT_RANGE: readonly [number, number] = [10, 5_000];

/**
 * S6: what a smoke or steam effect is: a gas simulated once (baked) into a cache of density grids that the engine renders as a
 * heterogeneous medium. The numbers the person moves are in the photographer's terms: `rise` (how hard the heat lifts it, 0..1),
 * `swirl` (how much it curls, 0..1), `fade` (how fast it thins out, 0..1), `amount` (how much of it there is: the extinction of
 * the render, so it is live and needs no new bake), the grid's `res` (cells along an edge) and the box's `sizeMm` and length in
 * `seconds`, the source's `radiusMm`, and where it stands (`part`: the top of a part; or a `point` in mm).
 */
export interface EffectSmoke {
  res: number;
  sizeMm: number;
  seconds: number;
  amount: number;
  rise: number;
  swirl: number;
  fade: number;
  radiusMm: number;
  /** Extinction per metre of a density of 1 (before `amount`), and the medium's colour and forward glow. */
  extinction: number;
  albedo: RGB;
  anisotropy: number;
  /** The part the source stands on top of ('' when it stands on `point`), and that point, mm. */
  part: string;
  point: [number, number, number];
  /** The baked frames (core/smoke.ts); absent until it is baked. */
  cache?: SmokeCache;
}

/** S6: a baked smoke: the packed frames one after another, `offsets[i]..offsets[i + 1]` being frame `i` (core/smoke.ts). */
export interface SmokeCache {
  /** The key of the numbers it was baked from (core/smoke.ts `smokeKey`). */
  key: string;
  res: number;
  fps: number;
  frames: number;
  offsets: number[];
  /** The frames' bytes, base64. */
  data: string;
  /** How long the bake took, ms (the meter says so; never invented). */
  bakeMs: number;
}

/** S6: the grid levels a bake offers (cells along an edge) and the ranges the interface accepts. */
export const SMOKE_LEVELS: readonly number[] = [48, 64, 96];
export const SMOKE_RANGES = {
  sizeMm: [50, 3000],
  seconds: [0.5, 12],
  amount: [0, 4],
  radiusMm: [2, 600],
  extinction: [0.5, 80],
} as const;

/**
 * The engine's material of an effect (the RSB `MATL` fields it uses): `GLASS` is a clear dielectric (`ior`,
 * `transmission`), `SURFACE` the principled surface; `thin` makes the clear part a thin wall. `forward` (S4b) is the
 * share of what a particle scatters into a forward lobe (Henyey–Greenstein, asymmetry `forwardG`): what makes dust
 * glow in the beam of a light behind it. It travels in the effect's `FXAM`, not in `MATL`; an opaque material only.
 */
export interface EffectMaterial {
  kind: 'SURFACE' | 'GLASS';
  baseColor: RGB;
  roughness: number;
  ior: number;
  transmission: number;
  /** Absorption distance of the clear part, mm (0: none). */
  absorptionMm: number;
  thin: boolean;
  /** Share of the forward lobe, 0..1 (0: none), and its asymmetry, -1 < g < 1 (S4b). */
  forward: number;
  forwardG: number;
}

/** The parameters of an effect that a preset sets (core/effects.ts `AmbientEffect` holds them, and more). */
export interface EffectValues {
  /** Particles per cubic metre of the region (or of the cloud). */
  density: number;
  /** Mean diameter, mm, and its relative variation. */
  sizeMm: number;
  sizeVar: number;
  shape: EffectShape;
  /** Speed a particle is born with, m/s, in a random direction (it relaxes to its fall). */
  energy: number;
  /** Turbulence strength as a share of its scale (the Chaos knob), the scale in mm and the speed of change in m/s. */
  chaos: number;
  turbulenceScaleMm: number;
  turbulenceSpeed: number;
  /** Wind: speed in m/s and the direction it blows towards, degrees (0: +X, 90: +Y). */
  windSpeed: number;
  windDirDeg: number;
  /** Terminal fall speed at 1 g, m/s, its relative variation, and gravity as a multiple of g (negative rises). */
  fallSpeed: number;
  fallVar: number;
  gravity: number;
  /** Turns per second of a disc. */
  spin: number;
  /** Capsule length as the distance travelled in this many seconds. */
  streak: number;
  /** S3: a drop's length and tip (DROP_TAIL, DROP_TIP), the variation of the drops' and capsules' lengths, the mix. */
  dropTail: number;
  dropTip: number;
  shapeVar: number;
  mix: ShapeMix;
  /** Cloud envelope (0: the region box is filled): radius as a multiple of the part size, and its softness 0..1. */
  cloudRadius: number;
  cloudSoftness: number;
  /** Per-particle tint variation 0..1, and the tints a particle picks from (empty: the material's colour). */
  tintVar: number;
  palette: readonly RGB[];
  /** Seen by camera rays, in reflections, casting shadows. */
  camera: boolean;
  reflections: boolean;
  shadows: boolean;
}

export interface EffectPreset {
  key: EffectKind;
  /** The `FXAM.kind` code. */
  code: number;
  label: Label;
  /** One line of what it is for. */
  intent: Label;
  /** Listed, not available yet (none today: the S5 volumes came). */
  soon?: boolean;
  /** The preset's values (accepted, see the file's head). On a volume they are inert (it has no particles). */
  values?: EffectValues;
  material?: EffectMaterial;
  /** S5: a volume preset: its medium. Absent on the particle presets. */
  volume?: EffectVolume;
  /** S6: a smoke or steam preset: its gas and its medium. Absent on the others. */
  smoke?: EffectSmoke;
}

const surface = (baseColor: RGB, roughness: number, extra: Partial<EffectMaterial> = {}): EffectMaterial => ({
  kind: 'SURFACE',
  baseColor,
  roughness,
  ior: 1.5,
  transmission: 0,
  absorptionMm: 0,
  thin: false,
  forward: 0,
  forwardG: 0,
  ...extra,
});

/**
 * The forward lobe of the dust, the pollen and the dust cloud (S4b): g 0.7 is the brief's (ROADMAP S4b, point 2);
 * the share of 0.5 is this phase's proposal, for the lead's verdict on the sheet (rule 11).
 */
const FORWARD = { forward: 0.5, forwardG: 0.7 };

const BASE: Omit<EffectValues, 'density' | 'sizeMm' | 'shape'> = {
  sizeVar: 0.4,
  energy: 0,
  chaos: 0.2,
  turbulenceScaleMm: 120,
  turbulenceSpeed: 0.02,
  windSpeed: 0,
  windDirDeg: 0,
  fallSpeed: 0.3,
  fallVar: 0.4,
  gravity: 1,
  spin: 0,
  streak: 0,
  dropTail: DROP_TAIL,
  dropTip: DROP_TIP,
  shapeVar: 0,
  mix: DEFAULT_MIX,
  cloudRadius: 0,
  cloudSoftness: 0.5,
  tintVar: 0.2,
  palette: [],
  camera: true,
  reflections: true,
  shadows: true,
};

/** What a volume effect holds in the particle fields it does not use: nothing is evaluated (core/effects.ts `requestedParticles`). */
const VOLUME_VALUES: EffectValues = { ...BASE, density: 0, sizeMm: 1, shape: 'SPHERE' };
const VOLUME_MATERIAL: EffectMaterial = surface([1, 1, 1], 1);

// The values below were accepted with the contact sheet (see the file's head). The densities are photographic, not
// physical: the region is the product's box with its margin (or the cloud's sphere), a few litres around the product,
// and the camera sees no more than that; on the example bottle (12.7 l of region, a 1.6 l cloud) they give about
// 1 900 dust motes, 500 grains of pollen, 250 drops of rain, 150 snowflakes, 4 900 grains of dust in the cloud,
// 190 flakes of ash, 130 bubbles and 60 pieces of confetti.
export const EFFECT_PRESETS: readonly EffectPreset[] = [
  {
    key: 'DUST_MOTES',
    code: 1,
    label: { en: 'Dust motes', es: 'Motas de polvo' },
    intent: { en: 'Specks floating in the air; a light behind the product makes them glow in its beam.', es: 'Motas que flotan en el aire; un foco detrás del producto las hace brillar en su haz.' },
    values: { ...BASE, density: 150_000, sizeMm: 0.2, sizeVar: 0.6, shape: 'SPHERE', energy: 0.02, chaos: 0.3, turbulenceScaleMm: 80, windSpeed: 0.02, gravity: 0.05, tintVar: 0.3, shadows: false },
    material: surface([0.8, 0.78, 0.74], 0.35, FORWARD),
  },
  {
    key: 'POLLEN',
    code: 2,
    label: { en: 'Pollen', es: 'Polen' },
    intent: { en: 'Yellowish grains drifting slowly, for spring and garden scenes.', es: 'Granos amarillentos que derivan despacio, para escenas de primavera y jardín.' },
    values: { ...BASE, density: 40_000, sizeMm: 0.3, sizeVar: 0.4, shape: 'SPHERE', energy: 0.03, chaos: 0.4, windSpeed: 0.05, windDirDeg: 20, fallSpeed: 0.2, gravity: 0.1, tintVar: 0.3, shadows: false },
    material: surface([0.85, 0.66, 0.22], 0.6, FORWARD),
  },
  {
    key: 'RAIN',
    code: 3,
    label: { en: 'Rain', es: 'Lluvia' },
    intent: { en: 'Falling raindrops, each with its round body and its tip, slanted by the wind.', es: 'Gotas de lluvia que caen, cada una con su cuerpo redondo y su punta, inclinadas por el viento.' },
    // Drops, not streaks (the owner, 2026-12-11: rain looked like sticks, then like fat drops): 1.6 mm across ± 40 %,
    // as raindrops are (1 to 2 mm), slim, their tip 2.6 body radii away and 0.12 of one wide; twice as many as the
    // streaks were, since each covers less. `streak` is kept for whoever chooses the capsule.
    values: { ...BASE, density: 40_000, sizeMm: 1.6, sizeVar: 0.4, shape: 'DROP', dropTail: 2.6, dropTip: 0.12, shapeVar: 0.3, chaos: 0.05, turbulenceScaleMm: 300, windSpeed: 1, fallSpeed: 6.5, fallVar: 0.2, streak: 0.012, tintVar: 0, shadows: false },
    material: { kind: 'GLASS', baseColor: [1, 1, 1], roughness: 0, ior: 1.33, transmission: 1, absorptionMm: 0, thin: false, forward: 0, forwardG: 0 },
  },
  {
    key: 'SNOW',
    code: 4,
    label: { en: 'Snow', es: 'Nieve' },
    intent: { en: 'Slow, tumbling flakes for winter and outdoor gear.', es: 'Copos lentos que giran, para invierno y material de exterior.' },
    values: { ...BASE, density: 12_000, sizeMm: 4, sizeVar: 0.5, shape: 'DISC', chaos: 0.3, turbulenceScaleMm: 200, turbulenceSpeed: 0.05, windSpeed: 0.4, windDirDeg: 30, fallSpeed: 1, fallVar: 0.3, spin: 0.5, tintVar: 0.1 },
    material: surface([0.92, 0.93, 0.95], 0.55, { transmission: 0.3, thin: true }),
  },
  {
    key: 'DUST_CLOUD',
    code: 5,
    label: { en: 'Dust cloud', es: 'Polvareda' },
    intent: { en: 'A cloud of dust around the base, as if the product had just landed.', es: 'Una nube de polvo alrededor de la base, como si el producto acabara de aterrizar.' },
    values: { ...BASE, density: 3_000_000, sizeMm: 0.3, sizeVar: 0.6, shape: 'SPHERE', energy: 0.3, chaos: 0.8, turbulenceScaleMm: 60, turbulenceSpeed: 0.05, windSpeed: 0.2, fallSpeed: 0.1, gravity: 0.2, cloudRadius: 0.6, cloudSoftness: 0.6, tintVar: 0.3, shadows: false },
    material: surface([0.55, 0.46, 0.36], 0.8, FORWARD),
  },
  {
    key: 'ASH',
    code: 6,
    label: { en: 'Ash', es: 'Ceniza' },
    intent: { en: 'Dark flakes drifting down, for dramatic and industrial moods.', es: 'Copos oscuros que bajan a la deriva, para ambientes dramáticos e industriales.' },
    values: { ...BASE, density: 15_000, sizeMm: 1.5, sizeVar: 0.6, shape: 'DISC', chaos: 0.5, turbulenceScaleMm: 150, turbulenceSpeed: 0.05, windSpeed: 0.3, windDirDeg: 200, fallSpeed: 0.4, spin: 0.8, tintVar: 0.4, shadows: false },
    material: surface([0.09, 0.085, 0.08], 0.85),
  },
  {
    key: 'BUBBLES',
    code: 7,
    label: { en: 'Rising bubbles', es: 'Burbujas que suben' },
    intent: { en: 'Clear bubbles rising around the product, for drinks and cosmetics.', es: 'Burbujas transparentes que suben alrededor del producto, para bebidas y cosmética.' },
    values: { ...BASE, density: 10_000, sizeMm: 2.5, sizeVar: 0.6, shape: 'SPHERE', energy: 0.05, chaos: 0.3, turbulenceScaleMm: 100, fallSpeed: 0.25, fallVar: 0.4, gravity: -1, tintVar: 0, shadows: false },
    material: { kind: 'GLASS', baseColor: [1, 1, 1], roughness: 0, ior: 1.33, transmission: 1, absorptionMm: 0, thin: true, forward: 0, forwardG: 0 },
  },
  {
    key: 'CONFETTI',
    code: 8,
    label: { en: 'Falling confetti', es: 'Confeti que cae' },
    intent: { en: 'Paper flakes in a few colours, tumbling down for launches and celebrations.', es: 'Papelitos de unos pocos colores que caen girando, para lanzamientos y celebraciones.' },
    values: {
      ...BASE,
      density: 5_000,
      sizeMm: 8,
      sizeVar: 0.3,
      shape: 'DISC',
      chaos: 0.4,
      turbulenceScaleMm: 200,
      turbulenceSpeed: 0.1,
      windSpeed: 0.3,
      windDirDeg: 330,
      fallSpeed: 0.8,
      fallVar: 0.4,
      spin: 1.5,
      tintVar: 0.15,
      palette: [
        [0.85, 0.12, 0.15],
        [0.95, 0.7, 0.1],
        [0.1, 0.35, 0.85],
        [0.15, 0.65, 0.3],
      ],
    },
    material: surface([0.9, 0.9, 0.9], 0.5),
  },
  {
    // S3: drops of water as drops (a round body, a tip trailing up), their lengths varying: what a person means by
    // "a drop". Every value is a proposal for the lead's verdict (rule 11).
    key: 'WATER_DROPS',
    code: 12,
    label: { en: 'Water drops', es: 'Gotas de agua' },
    intent: { en: 'Falling drops with a round body and a tip, clear water that refracts the scene.', es: 'Gotas que caen con el cuerpo redondo y la punta, agua transparente que refracta la escena.' },
    values: { ...BASE, density: 8_000, sizeMm: 3, sizeVar: 0.5, shape: 'DROP', chaos: 0.05, turbulenceScaleMm: 300, windSpeed: 0.3, fallSpeed: 2.5, fallVar: 0.3, shapeVar: 0.3, tintVar: 0, shadows: false },
    material: { kind: 'GLASS', baseColor: [1, 1, 1], roughness: 0, ior: 1.33, transmission: 1, absorptionMm: 0, thin: false, forward: 0, forwardG: 0 },
  },
  {
    key: 'HAZE',
    code: 9,
    label: { en: 'Haze', es: 'Calima' },
    intent: { en: 'A thin haze through the whole set: the light glows in it and the distance fades.', es: 'Una calima fina por todo el set: la luz brilla en ella y la distancia se difumina.' },
    values: VOLUME_VALUES,
    material: VOLUME_MATERIAL,
    // ◆ proposal: a studio haze you see only across a few metres, a little forward.
    volume: { density: 0.35, albedo: [1, 1, 1], anisotropy: 0.35, heightMm: 0 },
  },
  {
    key: 'LIGHT_SHAFTS',
    code: 10,
    label: { en: 'Light shafts', es: 'Haces de luz' },
    intent: { en: 'Visible beams of light: a denser haze that lights up where the light comes through a gap.', es: 'Haces de luz visibles: una calima más densa que se enciende donde la luz entra por un hueco.' },
    values: VOLUME_VALUES,
    material: VOLUME_MATERIAL,
    // ◆ proposal: denser than haze and strongly forward, so a beam glows when you look into it.
    volume: { density: 0.9, albedo: [1, 1, 1], anisotropy: 0.65, heightMm: 0 },
  },
  {
    key: 'GROUND_FOG',
    code: 11,
    label: { en: 'Ground fog', es: 'Niebla baja' },
    intent: { en: 'A low, soft layer of fog over the floor that thins out with height.', es: 'Una capa baja y suave de niebla sobre el suelo que se aclara con la altura.' },
    values: VOLUME_VALUES,
    material: VOLUME_MATERIAL,
    // ◆ proposal: thick at the floor, gone by a few hands' height.
    volume: { density: 2.2, albedo: [1, 1, 1], anisotropy: 0.2, heightMm: 250 },
  },
  {
    // S6: the gas presets. Every number is a first look for the lead's verdict (rule 11, ◆ in the ROADMAP's S6).
    key: 'STEAM_CUP',
    code: 13,
    label: { en: 'Steam from a cup', es: 'Vapor de una taza' },
    intent: { en: 'A soft wisp of steam that curls up from a rim or a pot and thins out as it rises.', es: 'Un hilo suave de vapor que se enrosca desde un borde o una olla y se aclara al subir.' },
    values: VOLUME_VALUES,
    material: VOLUME_MATERIAL,
    smoke: { res: 64, sizeMm: 260, seconds: 4, amount: 1, rise: 0.55, swirl: 0.5, fade: 0.65, radiusMm: 28, extinction: 7, albedo: [1, 1, 1], anisotropy: 0.3, part: '', point: [0, 0, 0] },
  },
  {
    key: 'RISING_SMOKE',
    code: 14,
    label: { en: 'Rising smoke', es: 'Humo que sube' },
    intent: { en: 'A thin column of grey smoke that climbs, bends and curls from a point or a small opening.', es: 'Una columna fina de humo gris que sube, se curva y se enrosca desde un punto o una abertura pequeña.' },
    values: VOLUME_VALUES,
    material: VOLUME_MATERIAL,
    smoke: { res: 64, sizeMm: 400, seconds: 5, amount: 1, rise: 0.85, swirl: 0.7, fade: 0.12, radiusMm: 16, extinction: 22, albedo: [0.82, 0.82, 0.84], anisotropy: 0.45, part: '', point: [0, 0, 0] },
  },
  {
    key: 'MIST_PLUME',
    code: 15,
    label: { en: 'Soft mist plume', es: 'Penacho de bruma suave' },
    intent: { en: 'A wide, slow, pale plume of mist for dry ice, cold drinks and atmosphere.', es: 'Un penacho ancho, lento y pálido de bruma para hielo seco, bebidas frías y ambiente.' },
    values: VOLUME_VALUES,
    material: VOLUME_MATERIAL,
    smoke: { res: 48, sizeMm: 500, seconds: 6, amount: 1, rise: 0.2, swirl: 0.35, fade: 0.2, radiusMm: 90, extinction: 3, albedo: [1, 1, 1], anisotropy: 0.15, part: '', point: [0, 0, 0] },
  },
];

/** True when the preset is a volume (S5: haze, light shafts, ground fog), not particles. */
export function isVolumeKind(key: unknown): boolean {
  return typeof key === 'string' && EFFECT_PRESETS.some((p) => p.key === key && p.volume !== undefined);
}

/** True when the preset is a gas (S6: steam, smoke, mist), baked and rendered as a density grid. */
export function isSmokeKind(key: unknown): boolean {
  return typeof key === 'string' && EFFECT_PRESETS.some((p) => p.key === key && p.smoke !== undefined);
}

/** The presets that can be added now. */
export const AVAILABLE_EFFECTS: readonly EffectPreset[] = EFFECT_PRESETS.filter((p) => !p.soon);

export function effectPreset(key: string): EffectPreset | undefined {
  return EFFECT_PRESETS.find((p) => p.key === key);
}

export function isEffectKind(key: unknown): key is EffectKind {
  return typeof key === 'string' && EFFECT_PRESETS.some((p) => p.key === key);
}
