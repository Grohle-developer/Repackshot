// G14: compiling the shader of a Render's passes ahead of it. A shader for a set of features takes 30 to 44 s to compile on a graphics card, once
// while the app is open; when the person turns on a pass (or opens the render window with some on), the card starts compiling it, so that it
// is usually ready when Render is pressed. This is the rule of when to ask (pure: main.ts gives it the card).

import { passMask, type PassKey } from '../../core/passes';

/** What the render window asks of the card: the passes it will write (Finish by Noise needs no shader of its own). */
export interface WarmAsk {
  /** The engine chosen: `CPU` never warms. */
  device: 'AUTO' | 'CPU' | 'GPU';
  /** The render window is open. */
  open: boolean;
  /** The passes the output asks for (and the light groups). */
  passes: readonly PassKey[];
}

/** The mask to prepare the card for, or null when there is nothing to ask of it. */
export function warmMaskOf(ask: WarmAsk): number | null {
  if (ask.device === 'CPU' || !ask.open || ask.passes.length === 0) return null;
  return passMask(ask.passes);
}

/** Asks the card to prepare for a mask once for each change of it (a mask that was asked and is still the one is not asked again). */
export class WarmUp {
  private last: number | null = null;

  constructor(private readonly prepare: (mask: number) => Promise<void>) {}

  /** Returns true when the card was asked. */
  update(ask: WarmAsk): boolean {
    const mask = warmMaskOf(ask);
    if (mask === this.last) return false;
    this.last = mask;
    if (mask === null) return false;
    void this.prepare(mask);
    return true;
  }
}
