// The 360° viewer output (phase R2, SPEC §3.8, UI.md §2.7): what the render window sets for it. A viewer job renders the
// product from many views round it (rings of views, one or several heights) and writes one package a shop puts on its
// web page: the pictures and a small page of our own that shows them (src/io/viewer360.ts). The views themselves are
// core/viewer-views.ts. Pure; a project of before R2 has none of this and reads the defaults.

/** What goes round: the product on a turntable (the lights, the background and the camera stay) or the camera. */
export type ViewerTurn = 'PRODUCT' | 'CAMERA';
export const VIEWER_TURNS: readonly ViewerTurn[] = ['PRODUCT', 'CAMERA'];
/** The pictures a browser shows everywhere and a shop can serve as they are. */
export type ViewerPicture = 'JPEG' | 'PNG';
export const VIEWER_PICTURES: readonly ViewerPicture[] = ['JPEG', 'PNG'];
/** The language of the viewer's labels. */
export type ViewerLang = 'en' | 'es';
export const VIEWER_LANGS: readonly ViewerLang[] = ['en', 'es'];

export interface ViewerOutput {
  /** Views in one turn. */
  views: number;
  /** Heights: the camera's own, and the ones above it. */
  rings: number;
  /** Degrees between one height and the next. */
  ringStepDeg: number;
  turn: ViewerTurn;
  picture: ViewerPicture;
  /** PNG only: no background. */
  transparent: boolean;
  /** The page starts turning by itself (never for a visitor who asked for less motion). */
  autoRotate: boolean;
  lang: ViewerLang;
  /** Also one HTML file with everything inside, when it is not too big (`SINGLE_HTML_MAX`). */
  single: boolean;
  /**
   * Y1: with every variant chosen, one product page with all of them (a picker of the variants, and a Photo of each) in
   * place of one viewer for each. A project of before has none: a viewer for each variant.
   */
  page: boolean;
}

/** The numbers of views the window offers. */
export const VIEW_CHOICES: readonly number[] = [24, 36, 72];
export const MIN_VIEWS = 4;
export const MAX_VIEWS = 180;
export const MAX_RINGS = 5;
export const MIN_RING_STEP = 5;
export const MAX_RING_STEP = 45;
/** The highest a ring goes: from higher the turn would be a spin of the picture. */
export const MAX_RING_ELEVATION = 85;
/** Biggest single HTML file written, bytes: what a page can still be asked to download in one piece. */
export const SINGLE_HTML_MAX = 20 * 1024 * 1024;

export const DEFAULT_VIEWER: Readonly<ViewerOutput> = Object.freeze({
  views: 36,
  rings: 1,
  ringStepDeg: 25,
  turn: 'PRODUCT',
  picture: 'JPEG',
  transparent: false,
  autoRotate: false,
  lang: 'en',
  single: true,
  page: false,
});

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * Viewer settings from anything that looks like them: the fields it has, checked and clamped, over `base`. Returns `base`
 * itself when nothing differs (watchers compare by reference). Pure, idempotent.
 */
export function normaliseViewer(raw: unknown, base: ViewerOutput = DEFAULT_VIEWER): ViewerOutput {
  if (!isRecord(raw)) return base;
  const int = (v: unknown, lo: number, hi: number, fallback: number): number => (typeof v === 'number' && Number.isFinite(v) ? Math.max(lo, Math.min(hi, Math.round(v))) : fallback);
  const one = <T extends string>(v: unknown, list: readonly T[], fallback: T): T => ((list as readonly unknown[]).includes(v) ? (v as T) : fallback);
  const flag = (v: unknown, fallback: boolean): boolean => (typeof v === 'boolean' ? v : fallback);
  const picture = one(raw.picture, VIEWER_PICTURES, base.picture);
  const next: ViewerOutput = {
    views: int(raw.views, MIN_VIEWS, MAX_VIEWS, base.views),
    rings: int(raw.rings, 1, MAX_RINGS, base.rings),
    ringStepDeg: int(raw.ringStepDeg, MIN_RING_STEP, MAX_RING_STEP, base.ringStepDeg),
    turn: one(raw.turn, VIEWER_TURNS, base.turn),
    picture,
    // A JPEG has no transparency.
    transparent: picture === 'PNG' && flag(raw.transparent, base.transparent),
    autoRotate: flag(raw.autoRotate, base.autoRotate),
    lang: one(raw.lang, VIEWER_LANGS, base.lang),
    single: flag(raw.single, base.single),
    page: flag(raw.page, base.page),
  };
  return (Object.keys(next) as (keyof ViewerOutput)[]).every((k) => next[k] === base[k]) ? base : next;
}

/**
 * The elevations of the rings, degrees, from the camera's own (`elevation`) upwards. None goes above
 * `MAX_RING_ELEVATION`: the one that would stops there and is the last, so there may be fewer rings than asked.
 */
export function ringElevations(elevation: number, v: Pick<ViewerOutput, 'rings' | 'ringStepDeg'>): number[] {
  const out = [elevation];
  for (let i = 1; i < v.rings && out[out.length - 1] < MAX_RING_ELEVATION; i++) out.push(Math.min(MAX_RING_ELEVATION, elevation + i * v.ringStepDeg));
  return out;
}

/** The pictures a package of these settings has, seen by a camera at `elevation`. */
export function viewerPictures(elevation: number, v: Pick<ViewerOutput, 'views' | 'rings' | 'ringStepDeg'>): number {
  return ringElevations(elevation, v).length * v.views;
}
