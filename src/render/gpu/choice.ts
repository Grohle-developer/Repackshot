// G2: who renders a scene, the CPU or the GPU (Settings ▸ Render engine ▸ Render with), and what the person is told.
//
//   CPU   never the GPU.
//   AUTO  the GPU whenever it does the scene whole (`gpuGaps`): its picture is then the CPU's. Else the CPU, in silence.
//   GPU   the same, and the meter says why the CPU renders when it does.

import type { GpuTracer } from './tracer';
import { gpuGaps, type GpuGap, type GpuScene } from './scene';

export type DeviceChoice = 'AUTO' | 'CPU' | 'GPU';

/** Why a scene went to the CPU with the GPU asked for: what the scene has, what was asked of the image, or no card. */
export type GpuReason = GpuGap | 'PASSES' | 'FAILED' | 'NO_GPU';

/** What an image asks for beside the scene. */
export interface GpuAsk {
  /** The passes asked for beside the image (render/gpu/passes.ts says which the card cannot give). */
  passes?: readonly string[];
}

/** The reasons the CPU renders `scene` (empty: the GPU does). */
export function gpuReasons(choice: DeviceChoice, scene: GpuScene | undefined, _ask: GpuAsk = {}): GpuReason[] {
  if (choice === 'CPU' || !scene) return ['NO_GPU'];
  const out: GpuReason[] = gpuGaps(scene);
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
  reasons(scene: GpuScene | undefined, ask: GpuAsk = {}): GpuReason[] {
    if (this.choice !== 'CPU' && (this.failed !== null || this.tracer.lost)) return ['FAILED'];
    return gpuReasons(this.choice, scene, ask);
  }

  fail(err: unknown): void {
    this.failed = err instanceof Error ? err.message : String(err);
    console.warn(`gpu: ${this.failed}; the CPU renders from now on`);
  }
}
