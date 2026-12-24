// G2: who renders a scene, the CPU or the GPU (Settings ▸ Render engine ▸ Render with), and what the person is told.
//
//   CPU   never the GPU.
//   AUTO  the GPU whenever it does the scene whole (`gpuGaps`): its picture is then the CPU's. Else the CPU, in silence.
//   GPU   the same, and the meter says why the CPU renders when it does.

import type { GpuTracer } from './tracer';
import { gpuGaps, type GpuGap, type GpuScene } from './scene';

export type DeviceChoice = 'AUTO' | 'CPU' | 'GPU';

/** Why a scene went to the CPU with the GPU asked for: what the scene has, no card, or (G17) the card still compiling the scene's shader, for as long as it does (G14: Finish by Noise and the passes are the card's). */
export type GpuReason = GpuGap | 'FAILED' | 'NO_GPU' | 'COMPILING';

/** The reasons the CPU renders `scene` (empty: the GPU does). What the image asks for, Finish by Noise and every pass, is the card's (G14): it is no reason. */
export function gpuReasons(choice: DeviceChoice, scene: GpuScene | undefined): GpuReason[] {
  if (choice === 'CPU' || !scene) return ['NO_GPU'];
  return gpuGaps(scene);
}

/** The GPU as an engine uses it: the card, the choice, and what the last failure was. */
export class GpuLane {
  /** The card failed (its memory, its driver): the CPU renders from then on, until the engine restarts or (G17) the scene's parts are others, if it was those that did not fit. */
  failed: string | null = null;
  /** G17: the parts (their mesh key) the card could not begin; null: the failure is the card's own, whatever the scene. */
  private failedOn: string | null = null;
  private failures = 0;

  constructor(
    readonly tracer: GpuTracer,
    public choice: DeviceChoice,
  ) {}

  /** The reasons the CPU renders this image (empty: the GPU does). `meshKey`: the scene's parts, when they are known. */
  reasons(scene: GpuScene | undefined, meshKey?: string): GpuReason[] {
    // G17: a scene that did not fit says nothing of another one (three that did not, that there is no room: another program has the card's memory).
    if (this.failed !== null && this.failedOn !== null && meshKey !== undefined && meshKey !== this.failedOn && this.failures < 3) this.failed = this.failedOn = null;
    if (this.choice !== 'CPU' && (this.failed !== null || this.tracer.lost)) return ['FAILED'];
    return gpuReasons(this.choice, scene);
  }

  /** `on`: the parts it failed to begin, when it is them it may have failed for. */
  fail(err: unknown, on: string | null = null): void {
    this.failed = err instanceof Error ? err.message : String(err);
    this.failedOn = on;
    this.failures++;
    console.warn(`gpu: ${this.failed}; the CPU renders ${on === null ? 'from now on' : 'this scene'}`);
  }
}
