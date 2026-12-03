// The Video workspace's catalogues (phase WS3): the transitions between two clips of the edit, the directions some of
// them have, where a title sits, the output sizes offered and the limits of what can be typed. The keys are stable
// (rule 7: added, never renamed). What each transition draws is core/video-edit.ts (`frameAt`).

import type { Label } from './types';

export type TransitionKey = 'CUT' | 'DISSOLVE' | 'DIP_BLACK' | 'DIP_WHITE' | 'WIPE' | 'PUSH' | 'SLIDE';

export interface TransitionItem {
  key: TransitionKey;
  label: Label;
  description: Label;
  /**
   * The two clips are on screen at once while it lasts, so the incoming clip starts that much earlier and the edit is
   * that much shorter. A dip is not: the outgoing clip goes to the colour and the incoming one comes from it.
   */
  overlap: boolean;
  /** It goes somewhere: a direction is chosen. */
  directed: boolean;
}

export const VIDEO_TRANSITIONS: readonly TransitionItem[] = [
  { key: 'CUT', label: { en: 'Cut', es: 'Corte' }, description: { en: 'One clip ends, the next begins', es: 'Un clip termina y empieza el siguiente' }, overlap: false, directed: false },
  { key: 'DISSOLVE', label: { en: 'Cross dissolve', es: 'Fundido encadenado' }, description: { en: 'One clip fades into the next', es: 'Un clip se funde con el siguiente' }, overlap: true, directed: false },
  { key: 'DIP_BLACK', label: { en: 'Dip to black', es: 'Fundido a negro' }, description: { en: 'Fades to black and comes back from it', es: 'Funde a negro y vuelve desde él' }, overlap: false, directed: false },
  { key: 'DIP_WHITE', label: { en: 'Dip to white', es: 'Fundido a blanco' }, description: { en: 'Fades to white and comes back from it', es: 'Funde a blanco y vuelve desde él' }, overlap: false, directed: false },
  { key: 'WIPE', label: { en: 'Wipe', es: 'Cortinilla' }, description: { en: 'The next clip uncovers across the picture', es: 'El siguiente clip se descubre a través de la imagen' }, overlap: true, directed: true },
  { key: 'PUSH', label: { en: 'Push', es: 'Empuje' }, description: { en: 'The next clip pushes this one out', es: 'El siguiente clip empuja a este fuera' }, overlap: true, directed: true },
  { key: 'SLIDE', label: { en: 'Slide', es: 'Deslizamiento' }, description: { en: 'The next clip slides in over this one', es: 'El siguiente clip entra deslizándose sobre este' }, overlap: true, directed: true },
];

export function videoTransition(key: string): TransitionItem | undefined {
  return VIDEO_TRANSITIONS.find((t) => t.key === key);
}

/** Where a directed transition goes: the incoming clip travels that way (LEFT: it enters from the right). */
export type TransitionDirection = 'LEFT' | 'RIGHT' | 'UP' | 'DOWN';
export const TRANSITION_DIRECTIONS: readonly { key: TransitionDirection; label: Label }[] = [
  { key: 'LEFT', label: { en: 'To the left', es: 'Hacia la izquierda' } },
  { key: 'RIGHT', label: { en: 'To the right', es: 'Hacia la derecha' } },
  { key: 'UP', label: { en: 'Upwards', es: 'Hacia arriba' } },
  { key: 'DOWN', label: { en: 'Downwards', es: 'Hacia abajo' } },
];

/** How the edit ends: on its last frame, or fading to a colour. */
export type EndingKey = 'CUT' | 'DIP_BLACK' | 'DIP_WHITE';
export const VIDEO_ENDINGS: readonly { key: EndingKey; label: Label }[] = [
  { key: 'CUT', label: { en: 'On the last frame', es: 'En el último fotograma' } },
  { key: 'DIP_BLACK', label: { en: 'Fade to black', es: 'Fundido a negro' } },
  { key: 'DIP_WHITE', label: { en: 'Fade to white', es: 'Fundido a blanco' } },
];

/** How a clip of another shape fills the picture: whole with bars, or filling it with its edges cut. */
export type FitKey = 'FIT' | 'FILL';
export const VIDEO_FITS: readonly { key: FitKey; label: Label }[] = [
  { key: 'FIT', label: { en: 'Whole', es: 'Entero' } },
  { key: 'FILL', label: { en: 'Fill', es: 'Rellenar' } },
];

export type TitlePlace = 'UPPER' | 'CENTER' | 'LOWER';
export const TITLE_PLACES: readonly { key: TitlePlace; label: Label }[] = [
  { key: 'UPPER', label: { en: 'Top', es: 'Arriba' } },
  { key: 'CENTER', label: { en: 'Centre', es: 'Centro' } },
  { key: 'LOWER', label: { en: 'Bottom', es: 'Abajo' } },
];

export type VideoTone = 'BLACK' | 'WHITE';

/** The output sizes offered next to "as the first clip". */
export const VIDEO_SIZES: readonly { key: string; label: Label; width: number; height: number }[] = [
  { key: 'HD', label: { en: '1920 × 1080 · 16:9', es: '1920 × 1080 · 16:9' }, width: 1920, height: 1080 },
  { key: 'HD720', label: { en: '1280 × 720 · 16:9', es: '1280 × 720 · 16:9' }, width: 1280, height: 720 },
  { key: 'SQUARE', label: { en: '1080 × 1080 · 1:1', es: '1080 × 1080 · 1:1' }, width: 1080, height: 1080 },
  { key: 'VERTICAL', label: { en: '1080 × 1920 · 9:16', es: '1080 × 1920 · 9:16' }, width: 1080, height: 1920 },
  { key: 'UHD', label: { en: '3840 × 2160 · 16:9', es: '3840 × 2160 · 16:9' }, width: 3840, height: 2160 },
];

export const VIDEO_LIMITS = {
  /** Seconds: the shortest a clip may be on screen, and the shortest piece of a source it may show. */
  minClip: 0.1,
  /** Seconds a still image stays when it is added. */
  stillSeconds: 3,
  maxStillSeconds: 600,
  speed: { min: 0.25, max: 4 },
  /** Seconds a transition, or the ending's fade, may last. */
  transition: { min: 0.1, max: 5, default: 0.5 },
  fps: { min: 1, max: 60, default: 24 },
  size: { min: 16, max: 8192 },
  /** N7: the longest side an edit takes from a first clip that comes from outside. */
  mediaSide: 3840,
  /** A title's height as a percentage of the picture's. */
  titleSize: { min: 2, max: 30, default: 7 },
  titleSeconds: 3,
  titleChars: 200,
  maxClips: 200,
  maxTitles: 50,
  /** N7: files from outside in a project, sounds on its sound tracks, and how many of those there are. */
  maxMedia: 200,
  maxAudio: 200,
  audioTracks: 4,
  /** N7: the volume of a sound, as its amplitude (2 is +6 dB), and the longest fade, seconds. */
  volume: { min: 0, max: 2 },
  maxFade: 60,
  /** N7: seconds of sound a file may have: it is decoded whole, 0.37 MB a second in stereo (an hour is 1.3 GB). */
  maxSoundSeconds: 3600,
} as const;
