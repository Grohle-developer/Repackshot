// The library of environment recipes (phase W2, STUDIO-TOOLS.md §2): the 39 environments of docs/research/hdri-library.md
// §7, as data. A recipe is not a picture: it is what our own code (src/core/env-recipes.ts) turns into an equirectangular
// panorama at any width, so the same recipe gives a 256-wide thumbnail map and a 4096-wide file. Nothing here is a
// third-party HDRI (K7 and STUDIO-TOOLS §2: those are not offered); the eight preloaded CC0 panoramas of hdris.ts are
// the other half of the library, and the person's own files are the third.
//
// Conventions (research §2):
//   * Azimuth follows the light rig: 0 is the direction from the subject to the default camera, negative is
//     camera-left, positive camera-right, +-180 behind the subject; elevation is above the horizon. Both are
//     degrees and go through `polar` (core/light-math.ts), so a recipe placed at az -45 is where a light of the rig at
//     az -45 would be.
//   * 1.0 in the map is paper white: the radiance of a perfect white card lit by the reference illuminance
//     E_ref = 20 000 lx (the incident exposure of ISO 100, f/8, 1/125 s), 6 366 cd/m^2.
//   * A pin is given by the illuminance it makes on a card facing it, in stops relative to E_ref (what a photographer
//     meters with an incident meter), and a colour temperature; the builder solves its radiance (research §4.1).
//   * `AMB(-s)` is a uniform dome that gives E_ref * 2^-s on an unoccluded surface.
//   * Interiors are baked by the builder from a room: walls of a given albedo, emitters of a given luminance, windows
//     that look at an outdoor recipe.
//
// The look decisions are Fable's (marked with a diamond in docs/ROADMAP.md, W2): the stops, the feathers and the
// colour temperatures of each recipe are the research's numbers, not final judgement. Keys are stable: they are added,
// never renamed. This file is data and the tiny constructors that spell it; the recipe's hash (core/env-recipes.ts) is
// of the data it produces, so changing a number here changes the hash and the thumbnail test fails until the thumbnails
// are rendered again (tools/env-thumbs.mjs).

import type { Label } from './types';

export type EnvGroup = 'STUDIO' | 'OUTDOOR' | 'INDOOR';
export const ENV_GROUPS: readonly EnvGroup[] = ['STUDIO', 'OUTDOOR', 'INDOOR'];

// ---------------------------------------------------------------- pins and fields (studio)

/** A shape painted on the sphere that lights the product. R rectangle, S strip (a thin one), D disc, O ring. */
export interface EnvPin {
  shape: 'R' | 'S' | 'D' | 'O';
  /** Direction of the pin's axis: azimuth and elevation, degrees. */
  az: number;
  el: number;
  /** R and S: the full angular width and height seen from the subject, degrees. */
  w?: number;
  h?: number;
  /** D: the angular radius; O: the outer radius, degrees. */
  r?: number;
  /** O: the inner radius, degrees. */
  rIn?: number;
  /** The soft edge, as a fraction of the shape's half-size (0..1). */
  feather: number;
  /** The illuminance the pin makes at normal incidence, in stops relative to E_ref (20 000 lx). */
  stops: number;
  /** Colour temperature, kelvin; 6500 is the neutral white of the map. */
  k: number;
  /** R: a grid of panes (a window): `cols` x `rows`, the bars `bar` degrees thick. */
  panes?: { cols: number; rows: number; bar: number };
  /** D: ribs of an umbrella, as dark radial bands. */
  spokes?: number;
  /** W1: put out (kept in the list, not drawn). Absent: on; the recipes have none. */
  off?: boolean;
}

/** Light that is not a pin: a uniform dome, the floor, a gradient, a cyclorama. Radiance in paper whites. */
export type EnvField =
  | { t: 'AMB'; stops: number; k: number }
  | { t: 'UNIFORM'; p: number }
  | { t: 'FLOOR'; p: number }
  | { t: 'GRADIENT'; nadir: number; horizon: number; zenith: number }
  | { t: 'CYCLORAMA'; floor: number; front: number; back: { halfAz: number; lowP: number; lowEl: number; highP: number; highEl: number } };

export interface EnvStudio {
  kind: 'PINS';
  fields: EnvField[];
  pins: EnvPin[];
}

// ---------------------------------------------------------------- skies (outdoor)

export interface EnvSky {
  kind: 'SKY';
  /** How the daylight is made: the physical clear sky (core/sky.ts), the CIE overcast, a twilight or the night. */
  model: 'CLEAR' | 'OVERCAST' | 'TWILIGHT' | 'NIGHT';
  /** The sun (CLEAR and OVERCAST have none to paint; TWILIGHT's is below the horizon and gives only the glow): azimuth and elevation in the rig's convention. */
  sun: { az: number; el: number } | null;
  turbidity: number;
  /** Ground albedo. */
  albedo: number;
  /** Illuminance of the sky on a horizontal surface, lux: overrides what the model gives (open shade, overcast, twilight). */
  skyLux?: number;
  /** Clouds: the fraction of the sky they cover and the seed of their noise. */
  clouds?: { coverage: number; seed: number };
  /** The moon of the night: azimuth, elevation, angular radius in degrees, luminance in cd/m^2. */
  moon?: { az: number; el: number; radius: number; luminance: number };
  /** The sky's own luminance at night, cd/m^2, and how many stars (seeded, no catalogue). */
  night?: { skyLuminance: number; stars: number; seed: number };
  /** Pins on top of the sky (the warm bounce of the open shade). */
  pins?: EnvPin[];
}

// ---------------------------------------------------------------- rooms (indoor)

/** A face of the room's box: the wall the minus or plus side of an axis, the floor (-Z) and the ceiling (+Z). */
export type RoomFace = '-X' | '+X' | '-Y' | '+Y' | '-Z' | '+Z';

export interface RoomWindow {
  face: Exclude<RoomFace, '-Z' | '+Z'>;
  /** Centre along the face's first axis (Y for an X face, X for a Y face) and its height above the floor, metres. */
  u: number;
  v: number;
  w: number;
  h: number;
  /** A window of panes: the bars between them, metres. */
  panes?: { cols: number; rows: number; bar: number };
  /** What it looks at: the key of an outdoor recipe. */
  outside: string;
}

/** An emitter: a rectangle or disc on the ceiling facing down, or a sphere (a pendant, a lamp). Luminance in cd/m^2. */
export type RoomEmitter =
  | { shape: 'RECT'; at: [number, number, number]; size: [number, number]; L: number; k: number }
  | { shape: 'DISC'; at: [number, number, number]; r: number; L: number; k: number }
  | { shape: 'SPHERE'; at: [number, number, number]; r: number; L: number; k: number };

export interface EnvRoom {
  kind: 'ROOM';
  /** Width (X), depth (Y) and height (Z), metres; the room is the box from the origin to this corner. */
  size: [number, number, number];
  /** Where the panorama is seen from, metres. */
  probe: [number, number, number];
  albedo: { wall: number; ceiling: number; floor: number; faces?: Partial<Record<RoomFace, number>> };
  windows: RoomWindow[];
  emitters: RoomEmitter[];
  /** Tunes the emitters' luminance so that the mean horizontal illuminance on the plane at `height` is `lux` (a room with no window). */
  tune?: { height: number; lux: number };
}

export type EnvBuild = EnvStudio | EnvSky | EnvRoom;

export interface EnvRecipe {
  /** Stable key. */
  key: string;
  group: EnvGroup;
  /** The research's id, for the trail. */
  id: string;
  label: Label;
  /** What it is for, one sentence. */
  purpose: Label;
  build: EnvBuild;
}

// ---------------------------------------------------------------- constructors

const pin = (shape: EnvPin['shape'], az: number, el: number, rest: Omit<EnvPin, 'shape' | 'az' | 'el'>): EnvPin => ({ shape, az, el, ...rest });
const R = (az: number, el: number, w: number, h: number, feather: number, stops: number, k = 5600, extra: Partial<EnvPin> = {}): EnvPin => pin('R', az, el, { w, h, feather: feather / 100, stops, k, ...extra });
const S = (az: number, el: number, w: number, h: number, feather: number, stops: number, k = 5600): EnvPin => pin('S', az, el, { w, h, feather: feather / 100, stops, k });
const D = (az: number, el: number, r: number, feather: number, stops: number, k = 5600, extra: Partial<EnvPin> = {}): EnvPin => pin('D', az, el, { r, feather: feather / 100, stops, k, ...extra });
const O = (az: number, el: number, r: number, rIn: number, feather: number, stops: number, k = 5600): EnvPin => pin('O', az, el, { r, rIn, feather: feather / 100, stops, k });
const AMB = (stops: number, k = 6500): EnvField => ({ t: 'AMB', stops, k });
const studio = (fields: EnvField[], pins: EnvPin[]): EnvStudio => ({ kind: 'PINS', fields, pins });
const sky = (s: Omit<EnvSky, 'kind'>): EnvSky => ({ kind: 'SKY', ...s });

/** A grid of `nx` by `ny` emitters at `z`, `pitch` metres apart, centred on the room's middle (the office's panels). */
function grid(room: [number, number], z: number, pitch: number, size: [number, number], L: number, k: number): RoomEmitter[] {
  const nx = Math.floor(room[0] / pitch);
  const ny = Math.floor(room[1] / pitch);
  const out: RoomEmitter[] = [];
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) out.push({ shape: 'RECT', at: [room[0] / 2 + (i - (nx - 1) / 2) * pitch, room[1] / 2 + (j - (ny - 1) / 2) * pitch, z], size, L, k });
  return out;
}

const LIVING: Pick<EnvRoom, 'size' | 'probe' | 'albedo'> = { size: [5, 4, 2.6], probe: [2.5, 2, 0.8], albedo: { wall: 0.65, ceiling: 0.8, floor: 0.35 } };
const LIVING_WINDOW = { face: '-X', u: 2, v: 1.6, w: 2, h: 1.4 } as const;

// ---------------------------------------------------------------- the 39

export const ENV_RECIPES: readonly EnvRecipe[] = [
  // Studio (20)
  { key: 'STUDIO_SOFTBOX_SINGLE', group: 'STUDIO', id: 'studio_softbox_single', label: { en: 'Single softbox', es: 'Softbox único' }, purpose: { en: 'Hero shot with one soft key.', es: 'Foto de héroe con una luz principal suave.' }, build: studio([AMB(-3)], [R(-45, 35, 38, 52, 8, 0)]) },
  { key: 'STUDIO_SOFTBOX_PAIR_45', group: 'STUDIO', id: 'studio_softbox_pair_45', label: { en: 'Softbox pair at 45°', es: 'Pareja de softboxes a 45°' }, purpose: { en: 'The everyday product table.', es: 'La mesa de producto de todos los días.' }, build: studio([AMB(-4)], [R(-45, 40, 60, 60, 8, -0.5), R(45, 40, 60, 60, 8, -0.5)]) },
  { key: 'STUDIO_THREE_POINT', group: 'STUDIO', id: 'studio_three_point', label: { en: 'Three-point', es: 'Tres puntos' }, purpose: { en: 'Textbook key, fill and rim.', es: 'Principal, relleno y contraluz de manual.' }, build: studio([AMB(-5)], [R(-45, 35, 38, 52, 8, 0), R(50, 15, 70, 70, 15, -1.5, 6500), S(-150, 40, 7, 60, 5, -1.5)]) },
  { key: 'STUDIO_EDGE_STRIPS_PAIR', group: 'STUDIO', id: 'studio_edge_strips_pair', label: { en: 'Edge strips', es: 'Tiras de borde' }, purpose: { en: 'Edges of metal and bottles.', es: 'Bordes de metal y botellas.' }, build: studio([AMB(-6)], [S(-120, 30, 7, 80, 4, 0), S(120, 30, 7, 80, 4, 0)]) },
  { key: 'STUDIO_OVERHEAD_SCRIM', group: 'STUDIO', id: 'studio_overhead_scrim', label: { en: 'Overhead scrim', es: 'Difusor cenital' }, purpose: { en: 'Flat lay, even light from above.', es: 'Flat lay, luz pareja desde arriba.' }, build: studio([AMB(-5)], [D(0, 85, 42, 35, -0.2), R(0, 10, 62, 48, 15, -2.2, 6500)]) },
  { key: 'STUDIO_BEAUTY_DISH_CLAMSHELL', group: 'STUDIO', id: 'studio_beauty_dish_clamshell', label: { en: 'Beauty dish clamshell', es: 'Beauty dish en concha' }, purpose: { en: 'Cosmetics, butterfly pattern.', es: 'Cosmética, patrón mariposa.' }, build: studio([AMB(-4.5)], [D(0, 45, 13, 25, 0), R(0, -20, 75, 30, 20, -2.5)]) },
  { key: 'STUDIO_RING_LIGHT', group: 'STUDIO', id: 'studio_ring_light', label: { en: 'Ring light', es: 'Luz anular' }, purpose: { en: 'Circular catchlight, shadow hugging the outline.', es: 'Brillo circular, sombra pegada al contorno.' }, build: studio([AMB(-4)], [O(0, 22, 10, 5.5, 3, 0)]) },
  { key: 'STUDIO_STRIP_OVERHEAD_LONG', group: 'STUDIO', id: 'studio_strip_overhead_long', label: { en: 'Long overhead strip', es: 'Tira cenital larga' }, purpose: { en: 'One clean highlight along the part.', es: 'Un brillo limpio a lo largo de la pieza.' }, build: studio([AMB(-5)], [S(0, 75, 12, 110, 10, 0), R(0, 10, 62, 48, 15, -2.5, 6500)]) },
  { key: 'STUDIO_LIGHT_TENT_CUBE', group: 'STUDIO', id: 'studio_light_tent_cube', label: { en: 'Light tent', es: 'Cubo de luz' }, purpose: { en: 'Jewellery and glossy items.', es: 'Joyería y objetos brillantes.' }, build: studio([AMB(-7), { t: 'FLOOR', p: 0.35 }], [R(-45, 15, 70, 60, 20, -1.5), R(45, 15, 70, 60, 20, -1.5), R(-135, 15, 70, 60, 20, -1.5), R(135, 15, 70, 60, 20, -1.5), D(0, 85, 40, 20, -1.5)]) },
  { key: 'STUDIO_CYCLORAMA_WHITE_SWEEP', group: 'STUDIO', id: 'studio_cyclorama_white_sweep', label: { en: 'White cyclorama', es: 'Ciclorama blanco' }, purpose: { en: 'Seamless white for the shop.', es: 'Blanco continuo para tienda.' }, build: studio([AMB(-6), { t: 'CYCLORAMA', floor: 0.85, front: 0.03, back: { halfAz: 80, lowP: 0.95, lowEl: 8, highP: 0.5, highEl: 55 } }], [R(-55, 30, 45, 60, 10, -0.5), R(55, 30, 45, 60, 10, -0.5)]) },
  { key: 'STUDIO_HIGH_KEY_WHITE_DOME', group: 'STUDIO', id: 'studio_high_key_white_dome', label: { en: 'High-key white dome', es: 'Cúpula blanca high-key' }, purpose: { en: 'Cosmetics and medical, almost shadowless.', es: 'Cosmética y médico, casi sin sombras.' }, build: studio([{ t: 'GRADIENT', nadir: 0.85, horizon: 1, zenith: 0.9 }], [D(0, 80, 30, 30, 0.3)]) },
  { key: 'STUDIO_LOW_KEY_BLACK_RIM', group: 'STUDIO', id: 'studio_low_key_black_rim', label: { en: 'Low-key black rim', es: 'Low-key con contraluz' }, purpose: { en: 'Dramatic rim light on black.', es: 'Contraluz dramático sobre negro.' }, build: studio([{ t: 'UNIFORM', p: 2e-4 }], [S(-125, 20, 6, 60, 3, -0.3), S(125, 20, 6, 60, 3, -0.3), D(0, 80, 10, 10, -3)]) },
  { key: 'STUDIO_DARK_FIELD_GLASS', group: 'STUDIO', id: 'studio_dark_field_glass', label: { en: 'Dark field for glass', es: 'Campo oscuro para vidrio' }, purpose: { en: 'Glass edges white on black.', es: 'Bordes de vidrio blancos sobre negro.' }, build: studio([{ t: 'UNIFORM', p: 1e-4 }], [S(-125, 15, 5, 55, 3, 0), S(125, 15, 5, 55, 3, 0)]) },
  { key: 'STUDIO_BRIGHT_FIELD_GLASS', group: 'STUDIO', id: 'studio_bright_field_glass', label: { en: 'Bright field for glass', es: 'Campo claro para vidrio' }, purpose: { en: 'Glass and fragrance on a lit field.', es: 'Vidrio y perfumería sobre un campo iluminado.' }, build: studio([AMB(-6)], [R(180, 12, 80, 60, 6, 0), S(-85, 20, 7, 80, 4, -2.5), S(85, 20, 7, 80, 4, -2.5)]) },
  { key: 'STUDIO_GRADIENT_BACKDROP_CATALOGUE', group: 'STUDIO', id: 'studio_gradient_backdrop_catalogue', label: { en: 'Gradient backdrop', es: 'Fondo degradado' }, purpose: { en: 'The catalogue gradient reflection.', es: 'El reflejo degradado de catálogo.' }, build: studio([AMB(-5)], [R(165, 65, 98, 53, 35, 0), R(0, 15, 62, 48, 15, -2.2, 6500)]) },
  { key: 'STUDIO_WINDOW_PANELS_SIDE', group: 'STUDIO', id: 'studio_window_panels_side', label: { en: 'Side window', es: 'Ventana lateral' }, purpose: { en: 'Window light with the shadow of its bars.', es: 'Luz de ventana con la sombra de sus barrotes.' }, build: studio([AMB(-5)], [R(-75, 25, 40, 70, 3, 0, 5400, { panes: { cols: 2, rows: 3, bar: 1.5 } }), R(80, 10, 45, 60, 20, -3, 6500)]) },
  { key: 'STUDIO_TURNTABLE_EVEN_RING', group: 'STUDIO', id: 'studio_turntable_even_ring', label: { en: 'Turntable ring', es: 'Anillo de plato giratorio' }, purpose: { en: 'Even light all the way round for a 360° spin.', es: 'Luz pareja alrededor para un giro de 360°.' }, build: studio([AMB(-6), { t: 'FLOOR', p: 0.25 }], [...[0, 45, 90, 135, 180, 225, 270, 315].map((a) => R(a, 30, 28, 40, 12, -1.5)), D(0, 85, 35, 25, -1.5)]) },
  { key: 'STUDIO_RAKING_STRIP', group: 'STUDIO', id: 'studio_raking_strip', label: { en: 'Raking strip', es: 'Tira rasante' }, purpose: { en: 'Grain, weave and relief.', es: 'Veta, trama y relieve.' }, build: studio([AMB(-6)], [S(-85, 8, 67, 15, 5, 0), R(60, 30, 62, 55, 15, -3.3, 6500)]) },
  { key: 'STUDIO_SPOT_PAIR_WARM', group: 'STUDIO', id: 'studio_spot_pair_warm', label: { en: 'Warm gallery spots', es: 'Focos cálidos de galería' }, purpose: { en: 'A museum pair of warm spots.', es: 'Una pareja de focos cálidos de museo.' }, build: studio([AMB(-6, 3500)], [D(-30, 65, 3, 10, -0.5, 3500), D(30, 65, 3, 10, -0.5, 3500), D(0, 80, 35, 30, -2.8, 3500)]) },
  { key: 'STUDIO_UMBRELLA_PAIR', group: 'STUDIO', id: 'studio_umbrella_pair', label: { en: 'Umbrella pair', es: 'Pareja de paraguas' }, purpose: { en: 'The classic umbrella key pair.', es: 'La clásica pareja de paraguas.' }, build: studio([AMB(-5)], [D(-40, 30, 28, 8, -0.3, 5600, { spokes: 8 }), D(40, 30, 28, 8, -0.3, 5600, { spokes: 8 })]) },

  // Outdoor (11)
  { key: 'SKY_CLEAR_SUN_65', group: 'OUTDOOR', id: 'sky_clear_sun_65', label: { en: 'Clear midday', es: 'Mediodía despejado' }, purpose: { en: 'High sun on a clear day.', es: 'Sol alto en un día despejado.' }, build: sky({ model: 'CLEAR', sun: { az: -55, el: 65 }, turbidity: 2.5, albedo: 0.25 }) },
  { key: 'SKY_CLEAR_SUN_40', group: 'OUTDOOR', id: 'sky_clear_sun_40', label: { en: 'Clear mid-morning', es: 'Media mañana despejada' }, purpose: { en: 'Mid-morning or afternoon sun.', es: 'Sol de media mañana o de tarde.' }, build: sky({ model: 'CLEAR', sun: { az: -55, el: 40 }, turbidity: 2.5, albedo: 0.25 }) },
  { key: 'SKY_CLEAR_SUN_20', group: 'OUTDOOR', id: 'sky_clear_sun_20', label: { en: 'Low sun', es: 'Sol bajo' }, purpose: { en: 'Long shadows.', es: 'Sombras largas.' }, build: sky({ model: 'CLEAR', sun: { az: -55, el: 20 }, turbidity: 2.5, albedo: 0.25 }) },
  { key: 'SKY_GOLDEN_HOUR_6', group: 'OUTDOOR', id: 'sky_golden_hour_6', label: { en: 'Golden hour', es: 'Hora dorada' }, purpose: { en: 'Warm backlight.', es: 'Contraluz cálido.' }, build: sky({ model: 'CLEAR', sun: { az: -120, el: 6 }, turbidity: 3, albedo: 0.25 }) },
  { key: 'SKY_SUNSET_HORIZON', group: 'OUTDOOR', id: 'sky_sunset_horizon', label: { en: 'Sunset on the horizon', es: 'Atardecer en el horizonte' }, purpose: { en: 'A strong gradient, backlit.', es: 'Un degradado fuerte, a contraluz.' }, build: sky({ model: 'CLEAR', sun: { az: 165, el: 0.8 }, turbidity: 4, albedo: 0.25 }) },
  { key: 'SKY_BLUE_HOUR', group: 'OUTDOOR', id: 'sky_blue_hour', label: { en: 'Blue hour', es: 'Hora azul' }, purpose: { en: 'Dusk, for window-plus-lamp interiors.', es: 'Crepúsculo, para interiores de ventana y lámpara.' }, build: sky({ model: 'TWILIGHT', sun: { az: 165, el: -4 }, turbidity: 3, albedo: 0.2, skyLux: 30 }) },
  { key: 'SKY_OVERCAST_BRIGHT', group: 'OUTDOOR', id: 'sky_overcast_bright', label: { en: 'Bright overcast', es: 'Nublado luminoso' }, purpose: { en: 'Soft daylight with no shadows.', es: 'Luz de día suave sin sombras.' }, build: sky({ model: 'OVERCAST', sun: null, turbidity: 3, albedo: 0.2, skyLux: 12000 }) },
  { key: 'SKY_PARTLY_CLOUDY_45', group: 'OUTDOOR', id: 'sky_partly_cloudy_45', label: { en: 'Partly cloudy', es: 'Parcialmente nublado' }, purpose: { en: 'Sun and cumulus.', es: 'Sol y cúmulos.' }, build: sky({ model: 'CLEAR', sun: { az: -55, el: 50 }, turbidity: 3, albedo: 0.25, clouds: { coverage: 0.45, seed: 7 } }) },
  { key: 'SKY_HAZY_TURBID_30', group: 'OUTDOOR', id: 'sky_hazy_turbid_30', label: { en: 'Hazy sun', es: 'Sol con bruma' }, purpose: { en: 'Hazy air, soft sun.', es: 'Aire con bruma, sol suave.' }, build: sky({ model: 'CLEAR', sun: { az: -55, el: 30 }, turbidity: 7, albedo: 0.25 }) },
  { key: 'SKY_OPEN_SHADE', group: 'OUTDOOR', id: 'sky_open_shade', label: { en: 'Open shade', es: 'Sombra abierta' }, purpose: { en: 'Outdoor furniture in shade, with a warm bounce.', es: 'Mobiliario de exterior en sombra, con rebote cálido.' }, build: sky({ model: 'CLEAR', sun: null, turbidity: 2.5, albedo: 0.25, skyLux: 15000, pins: [R(120, 20, 60, 60, 20, -3, 4500)] }) },
  { key: 'SKY_NIGHT_MOON', group: 'OUTDOOR', id: 'sky_night_moon', label: { en: 'Moonlit night', es: 'Noche de luna' }, purpose: { en: 'Moon and stars.', es: 'Luna y estrellas.' }, build: sky({ model: 'NIGHT', sun: null, turbidity: 2, albedo: 0.1, moon: { az: -40, el: 45, radius: 0.26, luminance: 2500 }, night: { skyLuminance: 1e-3, stars: 900, seed: 31 } }) },

  // Indoor (8)
  { key: 'ROOM_LIVING_WINDOW_OVERCAST', group: 'INDOOR', id: 'room_living_window_overcast', label: { en: 'Living room, overcast window', es: 'Salón, ventana con cielo nublado' }, purpose: { en: 'A window-lit living room.', es: 'Un salón iluminado por una ventana.' }, build: { kind: 'ROOM', ...LIVING, windows: [{ ...LIVING_WINDOW, outside: 'SKY_OVERCAST_BRIGHT' }], emitters: [] } },
  { key: 'ROOM_LIVING_WINDOW_SUN_PATCH', group: 'INDOOR', id: 'room_living_window_sun_patch', label: { en: 'Living room, sun patch', es: 'Salón, mancha de sol' }, purpose: { en: 'The same room with the sun through the window.', es: 'La misma sala con el sol por la ventana.' }, build: { kind: 'ROOM', ...LIVING, windows: [{ ...LIVING_WINDOW, outside: 'SKY_CLEAR_SUN_40' }], emitters: [] } },
  { key: 'OFFICE_CEILING_PANELS', group: 'INDOOR', id: 'office_ceiling_panels', label: { en: 'Office ceiling panels', es: 'Oficina con paneles de techo' }, purpose: { en: 'An open-plan office.', es: 'Una oficina abierta.' }, build: { kind: 'ROOM', size: [10, 8, 2.7], probe: [5, 4, 0.85], albedo: { wall: 0.7, ceiling: 0.8, floor: 0.3 }, windows: [], emitters: grid([10, 8], 2.7, 1.2, [0.6, 0.6], 1500, 4000), tune: { height: 0.85, lux: 500 } } },
  { key: 'LOFT_TALL_WINDOWS_PENDANTS', group: 'INDOOR', id: 'loft_tall_windows_pendants', label: { en: 'Loft with pendants', es: 'Loft con colgantes' }, purpose: { en: 'An industrial loft: tall windows, brick, three pendants.', es: 'Un loft industrial: ventanales, ladrillo y tres colgantes.' }, build: { kind: 'ROOM', size: [9, 6, 4.2], probe: [4.5, 3, 1], albedo: { wall: 0.6, ceiling: 0.7, floor: 0.3, faces: { '+X': 0.3 } }, windows: [{ face: '-Y', u: 2.6, v: 2.1, w: 1.2, h: 3, panes: { cols: 4, rows: 8, bar: 0.03 }, outside: 'SKY_CLEAR_SUN_65' }, { face: '-Y', u: 6.4, v: 2.1, w: 1.2, h: 3, panes: { cols: 4, rows: 8, bar: 0.03 }, outside: 'SKY_CLEAR_SUN_65' }], emitters: [{ shape: 'SPHERE', at: [3, 3, 3.1], r: 0.15, L: 5000, k: 2700 }, { shape: 'SPHERE', at: [4.5, 3, 3.1], r: 0.15, L: 5000, k: 2700 }, { shape: 'SPHERE', at: [6, 3, 3.1], r: 0.15, L: 5000, k: 2700 }] } },
  { key: 'ROOM_DUSK_WINDOW_LAMPS', group: 'INDOOR', id: 'room_dusk_window_lamps', label: { en: 'Dusk room with lamps', es: 'Sala al anochecer con lámparas' }, purpose: { en: 'Mixed colour temperatures: blue window, warm lamps.', es: 'Temperaturas de color mezcladas: ventana azul, lámparas cálidas.' }, build: { kind: 'ROOM', ...LIVING, windows: [{ ...LIVING_WINDOW, outside: 'SKY_BLUE_HOUR' }], emitters: [{ shape: 'SPHERE', at: [1, 0.8, 0.6], r: 0.15, L: 500, k: 2700 }, { shape: 'SPHERE', at: [4.2, 3.4, 0.6], r: 0.15, L: 500, k: 2700 }] } },
  { key: 'SHOWROOM_TRACK_SPOTS', group: 'INDOOR', id: 'showroom_track_spots', label: { en: 'Showroom with track spots', es: 'Showroom con focos de carril' }, purpose: { en: 'A white showroom.', es: 'Un showroom blanco.' }, build: { kind: 'ROOM', size: [12, 9, 3.5], probe: [6, 4.5, 1], albedo: { wall: 0.85, ceiling: 0.85, floor: 0.5 }, windows: [], emitters: [3, 6, 9].flatMap((x) => [3, 6].map((y): RoomEmitter => ({ shape: 'DISC', at: [x, y + 0.75, 3.5], r: 0.12, L: 30000, k: 3500 }))) } },
  { key: 'WORKSHOP_FLUORESCENT_TUBES', group: 'INDOOR', id: 'workshop_fluorescent_tubes', label: { en: 'Workshop with fluorescent tubes', es: 'Taller con tubos fluorescentes' }, purpose: { en: 'Tools and workshop.', es: 'Herramientas y taller.' }, build: { kind: 'ROOM', size: [12, 8, 4], probe: [6, 4, 1], albedo: { wall: 0.5, ceiling: 0.7, floor: 0.2 }, windows: [], emitters: [3, 6, 9].flatMap((x) => [2.7, 5.3].flatMap((y): RoomEmitter[] => [-0.05, 0.05].map((dy) => ({ shape: 'RECT', at: [x, y + dy, 3.6], size: [1.2, 0.05], L: 12000, k: 4000 })))) } },
  { key: 'GALLERY_SKYLIGHT_DIFFUSE', group: 'INDOOR', id: 'gallery_skylight_diffuse', label: { en: 'Gallery with a skylight', es: 'Galería con claraboya' }, purpose: { en: 'A daylit gallery.', es: 'Una galería con luz natural.' }, build: { kind: 'ROOM', size: [8, 8, 4], probe: [4, 4, 1], albedo: { wall: 0.8, ceiling: 0.8, floor: 0.4 }, windows: [], emitters: [{ shape: 'RECT', at: [4, 4, 4], size: [2, 2], L: 3000, k: 6500 }] } },
];

/** The recipe of a key, or undefined. */
export function envRecipe(key: string): EnvRecipe | undefined {
  return ENV_RECIPES.find((r) => r.key === key);
}

/** The recipes of a group, in catalogue order. */
export function envRecipesOf(group: EnvGroup): EnvRecipe[] {
  return ENV_RECIPES.filter((r) => r.group === group);
}
