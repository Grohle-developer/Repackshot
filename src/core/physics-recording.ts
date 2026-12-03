// What a simulation left recorded in the animation (phase WS5, UI.md §2.5): every run records itself as PHYSICS
// clips (the bodies' falls, the cloth's shapes, the liquids' particles, the rain, dust and snow on the parts, the
// front glass). This says, from the project alone, where that recording is in time and what is in it, so the Physics
// workspace can play it and render it as an animation without a visit to the timeline. Pure.

import { clipEnd, type MotionClip } from './animation';
import type { ProjectState } from './store';

export interface Recording {
  /** Seconds of the animation: the first recorded clip's start and the last one's end. */
  start: number;
  end: number;
  /** The frames that show it, 1-based and inclusive, at the animation's rate (frame 1 is t = 0). */
  from: number;
  to: number;
  frames: number;
  fps: number;
  /** What was recorded: bodies, cloth parts, liquids, and whether the weather on the parts and the front glass were. */
  bodies: number;
  cloth: number;
  liquids: number;
  weather: boolean;
  glass: boolean;
}

/** What kind of recording a PHYSICS clip carries. */
export function recordingKind(c: Pick<MotionClip, 'move' | 'track' | 'cloth' | 'liquid' | 'parts' | 'glass'>): 'BODY' | 'CLOTH' | 'LIQUID' | 'WEATHER' | 'GLASS' | null {
  if (c.move !== 'PHYSICS') return null;
  if (c.cloth) return 'CLOTH';
  if (c.liquid) return 'LIQUID';
  if (c.parts) return 'WEATHER';
  if (c.glass) return 'GLASS';
  return c.track ? 'BODY' : null;
}

/**
 * The recorded simulation of the project, or null when it has none. `fps`: the rate its frames are counted at (the
 * animation's by default; a render counts them at its own).
 */
export function recording(state: ProjectState, rate?: number): Recording | null {
  const fps = rate && rate > 0 ? rate : state.animation.fps > 0 ? state.animation.fps : 24;
  let start = Infinity;
  let end = -Infinity;
  const count = { BODY: 0, CLOTH: 0, LIQUID: 0, WEATHER: 0, GLASS: 0 };
  for (const c of state.animation.clips) {
    const kind = recordingKind(c);
    if (!kind) continue;
    count[kind]++;
    start = Math.min(start, c.start);
    end = Math.max(end, clipEnd(c));
  }
  if (!(end > start)) return null;
  // Frame n shows t = (n − 1) / fps. The last frame is the one at the recording's end (where everything came to
  // rest), so 2 s from the start at 24 fps are frames 1 to 49.
  const from = Math.round(start * fps) + 1;
  const to = Math.max(from, Math.round(end * fps) + 1);
  return { start, end, from, to, frames: to - from + 1, fps, bodies: count.BODY, cloth: count.CLOTH, liquids: count.LIQUID, weather: count.WEATHER > 0, glass: count.GLASS > 0 };
}
