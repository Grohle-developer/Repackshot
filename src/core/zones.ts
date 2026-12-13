// False colour by exposure zones and the light meter's maths (phase L9). Pure: numbers in, numbers out.
//
// What is measured. The values are the scene-referred luminance of the linear image, after the exposure and before the
// view transform (the curve that makes display values: Standard, Filmic, AgX) and before the image adjustments (glow,
// sharpen, saturation, contrast, vignette). So a zone says what the light did at the exposure in force, not what a curve
// then made of it, and it reads the same under any view transform.
//
// The zones are Ansel Adams' (the Zone System), eleven of them, 0 to X, one stop apart. Zone V is middle grey, the
// 18 % grey card: a scene luminance of 0.18 after exposure. Zone n is centred on 0.18 * 2^(n - 5), so each zone covers
// half a stop either side of its centre (a luminance from 2^-0.5 to 2^+0.5 times its centre).
//
// Display white is a scene luminance of 1.0 after exposure (the value the Standard curve ends at): from there up the
// picture is clipped, which is zone VIII and above (zone VII's centre is 0.72, zone VIII's 1.44). Below zone I there is
// nothing to read: zone 0 is the crushed shadows (4.5 stops or more under middle grey).

/** The luminance of the 18 % grey card after exposure: zone V. */
export const MIDDLE_GREY = 0.18;
/** The zone of middle grey. */
export const MIDDLE_ZONE = 5;
/** Zones 0 to X. */
export const ZONE_COUNT = 11;
/** The last zone below the clip: VII (centre 0.72; display white, 1.0, is half a stop up from it). */
export const LAST_UNCLIPPED_ZONE = 7;
/** The scene luminance, after exposure, from which the picture is clipped (display white). */
export const CLIP_LEVEL = 1;
/** The stops from middle grey under which a pixel is crushed (the lower edge of zone I). */
export const CRUSH_STOPS = -4.5;
/** The scene luminance, after exposure, under which a pixel is crushed (zone 0). */
export const CRUSH_LEVEL = MIDDLE_GREY * 2 ** CRUSH_STOPS;

/** Rec. 709 luminance of linear RGB. */
export function luminance(r: number, g: number, b: number): number {
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** The exposure's gain on linear light: 2^ev. */
export function exposureFactor(ev: number): number {
  return 2 ** ev;
}

/** Stops from middle grey of a luminance (after exposure): 0 is zone V, +1 is zone VI. -Infinity for black. */
export function stopsFromGrey(y: number): number {
  return y > 0 ? Math.log2(y / MIDDLE_GREY) : -Infinity;
}

/** The zone as a continuous number: 5 at middle grey, 6 one stop up. */
export function zoneValue(y: number): number {
  return MIDDLE_ZONE + stopsFromGrey(y);
}

/** The zone a luminance (after exposure) falls in: a whole number from 0 to X (10); black and NaN are 0. */
export function zoneOf(y: number): number {
  const z = zoneValue(y);
  if (!(z > 0)) return 0;
  return Math.min(ZONE_COUNT - 1, Math.round(z));
}

/** Whether a luminance (after exposure) is clipped (display white and above), crushed (zone 0), or neither. */
export type ZoneFlag = 'CLIPPED' | 'CRUSHED' | null;
export function zoneFlag(y: number): ZoneFlag {
  if (y >= CLIP_LEVEL) return 'CLIPPED';
  if (!(y >= CRUSH_LEVEL)) return 'CRUSHED';
  return null;
}

/** The roman numeral of a zone: 0, I, II... X. */
export const ZONE_NAMES: readonly string[] = ['0', 'I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X'];

export function zoneName(zone: number): string {
  return ZONE_NAMES[Math.max(0, Math.min(ZONE_COUNT - 1, Math.round(zone)))];
}

/** The centre of a zone, scene luminance after exposure. */
export function zoneCentre(zone: number): number {
  return MIDDLE_GREY * 2 ** (zone - MIDDLE_ZONE);
}

// ------------------------------------------------------------------------------------------------ the palette

export type Rgb8 = readonly [number, number, number];

/**
 * ◆ The false-colour palette (the choice is the session lead's): cold to warm with the exposure, so "darker" and
 * "brighter" read without the legend. Purple is the crushed shadows, green is middle grey (the colour video monitors
 * give the mid tones), amber is the last zone that holds, red is clipped. Zones VIII to X are all clipped and share
 * the one colour. Entries are sRGB bytes; they are content drawn over the render, not interface chrome.
 */
export const ZONE_PALETTE: readonly Rgb8[] = [
  [70, 0, 110], // 0   crushed
  [30, 40, 170], // I
  [0, 90, 220], // II
  [0, 160, 200], // III
  [0, 160, 140], // IV
  [70, 185, 70], // V   middle grey
  [190, 210, 40], // VI
  [250, 200, 30], // VII
];
/** Clipped: display white and above (zones VIII to X). */
export const CLIPPED_COLOUR: Rgb8 = [235, 50, 50];

/** One row of the legend: the zone(s), the colour, and the luminance range after exposure it stands for. */
export interface LegendEntry {
  /** `0`, `I`... `VII` or `VIII+` */
  label: string;
  zones: readonly number[];
  colour: Rgb8;
  /** Lower and upper luminance edges, after exposure (the last has none above). */
  from: number;
  to: number | null;
  flag: ZoneFlag;
}

/** The legend, dark to light: the eight colours of the palette (zones 0 to VII, then the clipped VIII to X). */
export function legend(): LegendEntry[] {
  const out: LegendEntry[] = ZONE_PALETTE.map((colour, zone) => ({
    label: ZONE_NAMES[zone],
    zones: [zone],
    colour,
    from: zone === 0 ? 0 : MIDDLE_GREY * 2 ** (zone - MIDDLE_ZONE - 0.5),
    to: zone === LAST_UNCLIPPED_ZONE ? CLIP_LEVEL : MIDDLE_GREY * 2 ** (zone - MIDDLE_ZONE + 0.5),
    flag: zone === 0 ? ('CRUSHED' as const) : null,
  }));
  out.push({ label: `${ZONE_NAMES[LAST_UNCLIPPED_ZONE + 1]}+`, zones: [8, 9, 10], colour: CLIPPED_COLOUR, from: CLIP_LEVEL, to: null, flag: 'CLIPPED' });
  return out;
}

/** The colour of a luminance after exposure (NaN and black are the crushed colour). */
export function zoneColour(y: number): Rgb8 {
  if (y >= CLIP_LEVEL) return CLIPPED_COLOUR;
  return ZONE_PALETTE[Math.min(LAST_UNCLIPPED_ZONE, zoneOf(y))];
}

/** The colour of a pixel of linear RGB at an exposure gain (`exposureFactor`). */
export function falseColourOf(r: number, g: number, b: number, gain: number): Rgb8 {
  return zoneColour(luminance(r, g, b) * gain);
}

// ------------------------------------------------------------------------------------------------ the light meter

/** A reading of one luminance. */
export interface LightReading {
  /** The luminance, linear scene-referred, before the exposure. */
  luminance: number;
  /** The luminance after the exposure in force (what the zones are of). */
  exposed: number;
  /** Stops from middle grey after the exposure (the "EV" of the reading; -Infinity for black). */
  stops: number;
  /** The zone as a number, continuous (5 at middle grey). */
  zone: number;
  /** The zone it falls in: 0 to X. */
  zoneIndex: number;
  flag: ZoneFlag;
}

/** The reading of a luminance (linear, before the exposure) at an exposure in stops. */
export function readingOf(y: number, exposureEv: number): LightReading {
  const exposed = y * exposureFactor(exposureEv);
  return { luminance: y, exposed, stops: stopsFromGrey(exposed), zone: zoneValue(exposed), zoneIndex: zoneOf(exposed), flag: zoneFlag(exposed) };
}

/** A rectangle of pixels of an image, from (x0, y0) up to but not including (x1, y1). */
export interface PixelRect {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** What a meter reads: the linear luminance of the pixels of an image. */
export interface LuminanceSource {
  width: number;
  height: number;
  /** The luminance (linear, before the exposure) of the pixel, or null while it has no samples. */
  luminanceAt(x: number, y: number): number | null;
}

/** The side, in pixels of the image, of a spot meter's reading (it averages a few pixels: one is noise). */
export const SPOT_PIXELS = 5;

/** The pixels a spot reading at (x, y) averages: a square of `SPOT_PIXELS` centred on it, inside the image. */
export function spotRect(x: number, y: number, width: number, height: number): PixelRect {
  const half = Math.floor(SPOT_PIXELS / 2);
  const cx = Math.floor(x);
  const cy = Math.floor(y);
  return { x0: Math.max(0, cx - half), y0: Math.max(0, cy - half), x1: Math.min(width, cx + half + 1), y1: Math.min(height, cy + half + 1) };
}

/** An area reading: the average and the range of the luminance of the pixels read. */
export interface AreaReading {
  /** Pixels read (those without samples are left out). */
  pixels: number;
  mean: LightReading;
  /** The darkest and the brightest pixel. */
  min: LightReading;
  max: LightReading;
  /** The brightest over the darkest, in stops (null when the darkest is black: it has no finite range). */
  rangeStops: number | null;
}

/**
 * The reading of a rectangle of pixels at an exposure: the mean of the linear luminance (an average of light, not of
 * stops), the darkest and the brightest pixel and the range between them. Null when the rectangle holds no pixel with
 * samples. The rectangle is clipped to the image.
 */
export function readArea(src: LuminanceSource, rect: PixelRect, exposureEv: number): AreaReading | null {
  const x0 = Math.max(0, Math.floor(Math.min(rect.x0, rect.x1)));
  const x1 = Math.min(src.width, Math.ceil(Math.max(rect.x0, rect.x1)));
  const y0 = Math.max(0, Math.floor(Math.min(rect.y0, rect.y1)));
  const y1 = Math.min(src.height, Math.ceil(Math.max(rect.y0, rect.y1)));
  let n = 0;
  let sum = 0;
  let lo = Infinity;
  let hi = -Infinity;
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const v = src.luminanceAt(x, y);
      if (v === null || !Number.isFinite(v)) continue;
      const l = Math.max(0, v);
      n++;
      sum += l;
      if (l < lo) lo = l;
      if (l > hi) hi = l;
    }
  }
  if (n === 0) return null;
  return { pixels: n, mean: readingOf(sum / n, exposureEv), min: readingOf(lo, exposureEv), max: readingOf(hi, exposureEv), rangeStops: lo > 0 ? Math.log2(hi / lo) : null };
}

/** What the meter keeps for the chip: a spot or an area, the exposure the zones are of, and the reading. */
export interface MeterReading {
  kind: 'SPOT' | 'AREA';
  /** The exposure in stops the zones are of. */
  exposureEv: number;
  area: AreaReading;
}

/** The stops of a reading as text: `+1.0`, `-2.5`, `0.0`; black is `-∞`. */
export function formatStops(stops: number, digits = 1): string {
  if (stops === -Infinity) return '-∞';
  if (!Number.isFinite(stops)) return '–';
  const v = stops.toFixed(digits);
  const s = Number(v) === 0 ? (0).toFixed(digits) : v;
  return Number(s) > 0 ? `+${s}` : s;
}
