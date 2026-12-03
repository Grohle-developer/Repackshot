// G2: who renders a scene, the CPU or the GPU (Settings ▸ Render engine ▸ Render with), and what the person is told.
//
//   CPU   never the GPU.
//   GPU   the GPU whenever it does the scene whole (`gpuGaps`), also with sharp edges where the CPU rounds them (`sharp`).
//   AUTO  the GPU only when its picture is the CPU's: no gaps and no rounded edge.

import type { GpuTracer } from './tracer';
import { gpuGaps, ignoresBevel, type GpuGap, type GpuScene } from './scene';

export type DeviceChoice = 'AUTO' | 'CPU' | 'GPU';

/** Why a scene went to the CPU with the GPU asked for: what the scene has, what was asked of the image, or no card. */
export type GpuReason = GpuGap | 'BEVEL' | 'ADAPTIVE' | 'PASSES' | 'FAILED' | 'NO_GPU';

/** What an image asks for beside the scene. */
export interface GpuAsk {
  /** Sampling by blocks (Finish by Noise). */
  adaptive?: boolean;
  /** Pass files or the AI's passes: the engine's, with the image's own samples. */
  passes?: boolean;
}

/** The reasons the CPU renders `scene` (empty: the GPU does). */
export function gpuReasons(choice: DeviceChoice, scene: GpuScene | undefined, ask: GpuAsk): GpuReason[] {
  if (choice === 'CPU' || !scene) return ['NO_GPU'];
  const out: GpuReason[] = gpuGaps(scene);
  if (ask.adaptive) out.push('ADAPTIVE');
  if (ask.passes) out.push('PASSES');
  if (choice === 'AUTO' && ignoresBevel(scene)) out.push('BEVEL');
  return out;
}

/** The GPU as an engine uses it: the card, the choice, and what the last failure was. */
export class GpuLane {
  /** The card failed on a scene (its memory, its driver): the CPU renders from then on, until the engine restarts. */
  failed: string | null = null;

  constructor(
    readonly tracer: GpuTracer,
    public choice: DeviceChoice,
  ) {}

  /** The reasons the CPU renders this image (empty: the GPU does). */
  reasons(scene: GpuScene | undefined, ask: GpuAsk): GpuReason[] {
    if (this.choice !== 'CPU' && (this.failed !== null || this.tracer.lost)) return ['FAILED'];
    return gpuReasons(this.choice, scene, ask);
  }

  fail(err: unknown): void {
    this.failed = err instanceof Error ? err.message : String(err);
    console.warn(`gpu: ${this.failed}; the CPU renders from now on`);
  }
}
