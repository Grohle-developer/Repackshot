// The recorded simulation from the Physics workspace (phase WS5), without the DOM: play it, move through it, and
// render it as an animation (the render window in Animation mode, its range set to the recording), so an effect goes
// from Start to a video without leaving the workspace. The playhead and the render settings are the project's, the
// same ones the Animation workspace and the render window use.

import { recording } from '../core/physics-recording';
import * as cmd from './commands';
import type { Ctx } from './reactive';
import { L } from './strings';

/** Play / pause the recording: from its start when the playhead is outside it (or at its end). */
export function playRecording(ctx: Ctx): void {
  const s = ctx.store.get();
  const r = recording(s);
  if (!r) return;
  if (s.animation.playing) {
    ctx.store.dispatch({ type: 'anim/play', playing: false });
    return;
  }
  const at = s.animation.playhead;
  if (at < r.start - 1e-6 || at >= r.end - 1e-6) ctx.store.dispatch({ type: 'anim/playhead', t: r.start });
  ctx.store.dispatch({ type: 'anim/play', playing: true });
}

/** The playhead to `t` seconds of the animation, kept inside the recording; playing stops. */
export function seekRecording(ctx: Ctx, t: number): void {
  const r = recording(ctx.store.get());
  if (!r) return;
  ctx.store.dispatch({ type: 'anim/play', playing: false });
  ctx.store.dispatch({ type: 'anim/playhead', t: Math.min(r.end, Math.max(r.start, t)) });
}

/**
 * Render animation…: the render window in Animation mode with its range set to the recording's frames (one undo
 * step for the settings; nothing renders until the window says so). Returns false when there is no recording.
 */
export function renderRecording(ctx: Ctx): boolean {
  const s = ctx.store.get();
  const a = s.render.animation;
  // The render counts frames at its own rate.
  const r = recording(s, a.fps);
  if (!r) return false;
  if (s.render.mode !== 'ANIMATION' || a.range !== 'RANGE' || a.from !== r.from || a.to !== r.to) {
    ctx.store.dispatch({ type: 'render/set', patch: { mode: 'ANIMATION', animation: { ...a, range: 'RANGE', from: r.from, to: r.to } }, label: L('undo.render') });
  }
  ctx.store.dispatch({ type: 'anim/play', playing: false });
  cmd.openRenderWindow(ctx);
  return true;
}
