// G2: who renders a scene, the CPU or the GPU (Settings ▸ Render engine ▸ Render with), and what the person is told.
//
//   CPU   never the GPU.
//   AUTO  the GPU whenever it does the scene whole (`gpuGaps`): its picture is then the CPU's. Else the CPU, and the meter says why.
//   GPU   the same, and the meter also says when there is no card.

import type { GpuTracer } from './tracer';
import { gpuLog } from './log';
import { GPU_GAPS, gpuGaps, type GpuScene } from './scene';

export type DeviceChoice = 'AUTO' | 'CPU' | 'GPU';

/**
 * Why a scene went to the CPU with the GPU asked for: what the scene has, no card, an image the card has no room for (G18), a card that
 * failed, or (G17) the card still compiling the scene's shader, for as long as it does (G14: Finish by Noise and the passes are the card's).
 */
export const GPU_REASONS = [...GPU_GAPS, 'FAILED', 'NO_GPU', 'COMPILING', 'TOO_LARGE'] as const;
export type GpuReason = (typeof GPU_REASONS)[number];

/** The reasons the CPU renders `scene` (empty: the GPU does). What the image asks for, Finish by Noise and every pass, is the card's (G14): it is no reason. */
export function gpuReasons(choice: DeviceChoice, scene: GpuScene | undefined): GpuReason[] {
  if (choice === 'CPU' || !scene) return ['NO_GPU'];
  return gpuGaps(scene);
}

/** G18: how long a card that failed is left alone, ms: twice as long after each failure that follows another, up to the most. */
const AGAIN_MS = 15_000;
const AGAIN_MOST_MS = 600_000;
/** G18: the failures in a row after which other parts, or a Render, no longer try it before its time. */
const IN_A_ROW = 3;

/** What is asked of the card: the scene's parts by their mesh key, the image's pixels and the planes of its passes. */
export interface GpuAsk {
  meshKey?: string;
  pixels?: number;
  /** The mask of the passes asked for (`RNDR.passes`). */
  passes?: number;
  /** A Render was asked for: a card that failed at something else is tried for it. */
  render?: boolean;
}

/** What the room an image takes on the card depends on. */
const roomKey = (scene: GpuScene, ask: GpuAsk): string => [ask.pixels, ask.passes ?? 0, scene.render.causticPhotons, ask.meshKey].join('|');

/** The GPU as an engine uses it: the card, the choice, and what the last failure was. */
export class GpuLane {
  /**
   * The card failed (its memory, its driver): the CPU renders until it is tried again. G18: never for good. It is after a while,
   * longer each time it fails again; at once (G17) for a scene of other parts, if it was those that did not fit, and for a Render.
   */
  failed: string | null = null;
  /** G18: the last failure, also while the card is tried again: over when the card makes an image. */
  failure: string | null = null;
  /** G17: the parts (their mesh key) the card could not begin; null: the failure is the card's own, whatever the scene. */
  private failedOn: string | null = null;
  private failures = 0;
  /** When it is tried again, on `now`'s clock. */
  private again = 0;
  /** G18: the images it had no room for (`tooLarge`). */
  private readonly noRoom = new Set<string>();

  constructor(
    readonly tracer: GpuTracer,
    public choice: DeviceChoice,
    private readonly now: () => number = () => performance.now(),
  ) {}

  /** The card is left alone now. */
  get down(): boolean {
    return this.tracer.lost || (this.failed !== null && this.now() < this.again);
  }

  /** The reasons the CPU renders this image (empty: the GPU does). */
  reasons(scene: GpuScene | undefined, ask: GpuAsk = {}): GpuReason[] {
    if (this.failed !== null) {
      // G17: a scene that did not fit says nothing of another one (three that did not, that there is no room: another program has the card's memory).
      const others = this.failedOn !== null && ask.meshKey !== undefined && ask.meshKey !== this.failedOn;
      if (this.now() >= this.again || ((others || ask.render === true) && this.failures < IN_A_ROW)) this.failed = this.failedOn = null;
    }
    if (this.choice !== 'CPU' && (this.failed !== null || this.tracer.lost)) return ['FAILED'];
    const why = gpuReasons(this.choice, scene);
    if (why.length === 0 && ask.pixels !== undefined && (!this.tracer.takes(ask.pixels, ask.passes ?? 0) || this.noRoom.has(roomKey(scene!, ask)))) return ['TOO_LARGE'];
    return why;
  }

  /** G18: the card had no room for this image once it knew what the scene puts beside it (the caustics' photons). It is no failure: another image may fit. */
  tooLarge(scene: GpuScene, ask: GpuAsk): void {
    this.noRoom.add(roomKey(scene, ask));
  }

  /** `on`: the parts it failed to begin, when it is them it may have failed for. */
  fail(err: unknown, on: string | null = null): void {
    this.failed = this.failure = err instanceof Error ? err.message : String(err);
    this.failedOn = on;
    const wait = Math.min(AGAIN_MOST_MS, AGAIN_MS * 2 ** this.failures++);
    this.again = this.now() + wait;
    gpuLog(`the card failed (${this.failed}); the CPU renders ${on === null ? 'meanwhile' : 'this scene'}, and the card is tried again in ${Math.round(wait / 1000)} s`, true);
  }

  /** G18: the card made an image: what failed before is over. */
  worked(): void {
    this.failed = this.failure = this.failedOn = null;
    this.failures = 0;
  }
}
