// G2, the desktop: the launcher's native engine and the GPU side by side. The GPU belongs to an engine of the page
// (PathTracerEngine over a few workers, which give it the denoise and the exact 8 bits); every view and every Render goes
// to it when the scene is the GPU's, and to the native engine when it is not (or when the AI wants the passes kept in the
// launcher). Both draw on the same canvas, one at a time.

import type { EngineStatus, RenderEngine, RenderOptions } from '../engine';
import type { NativeEngine } from '../native';
import type { PathTracerEngine, RenderedPixels } from '../pathtracer';
import type { CameraState } from '../../core/camera';
import type { ProjectState } from '../../core/store';
import type { GpuLane, GpuReason } from './choice';
import { gpuLog } from './log';

export class DualEngine implements RenderEngine {
  readonly kind = 'pathtracer' as const;
  private front: NativeEngine | PathTracerEngine;
  private active = false;
  private state: ProjectState | null = null;
  /** The view has to be given to one of the two again. */
  private undecided = true;
  private why: GpuReason[] = [];
  /** G17: what the last decision knew of the card's shader. */
  private compiling = false;

  constructor(
    readonly native: NativeEngine,
    readonly gpu: PathTracerEngine,
  ) {
    this.front = native;
    gpu.gpuOnly = true;
  }

  private each(fn: (e: NativeEngine | PathTracerEngine) => void): void {
    fn(this.native);
    fn(this.gpu);
  }

  /** Who shows the view: asked again after each change. */
  private decide(): void {
    if (!this.state) return;
    this.undecided = false;
    this.why = this.gpu.viewReasons(this.state);
    // G17: while the card compiles the scene's shader the native engine shows it (for a scene changed meanwhile, its own shader is asked for).
    this.compiling = this.why.length === 0 && this.gpu.gpuCompiling;
    if (this.compiling) {
      this.why = ['COMPILING'];
      if (this.front === this.native) this.gpu.prepareView(this.state);
    }
    const next = this.why.length === 0 ? this.gpu : this.native;
    if (next === this.front) return;
    this.front.setActive(false);
    this.front = next;
    next.setActive(this.active);
  }

  setGpu(lane: GpuLane | null): void {
    this.gpu.setGpu(lane);
    this.undecided = true;
  }

  get workers(): number {
    return this.native.workers;
  }

  get simd(): boolean {
    return this.native.simd;
  }

  setGestureResolution(mode: 'AUTO' | 'HALF' | 'QUARTER'): void {
    this.each((e) => e.setGestureResolution(mode));
  }

  setViewportLimit(limit: Parameters<PathTracerEngine['setViewportLimit']>[0]): void {
    this.each((e) => e.setViewportLimit(limit));
    this.undecided = true;
  }

  setWhileRender(mode: 'SHARE' | 'PAUSE'): void {
    this.each((e) => e.setWhileRender(mode));
  }

  setPixelFilter(setting: Parameters<PathTracerEngine['setPixelFilter']>[0]): void {
    this.each((e) => e.setPixelFilter(setting));
  }

  mount(canvas: HTMLCanvasElement): void {
    this.each((e) => e.mount(canvas));
  }

  setActive(on: boolean): void {
    this.active = on;
    if (on) this.decide();
    this.front.setActive(on);
  }

  onFrame(fn: () => void): () => void {
    const off = [this.native.onFrame(fn), this.gpu.onFrame(fn)];
    return () => off.forEach((f) => f());
  }

  sceneChanged(): void {
    this.each((e) => e.sceneChanged());
    this.undecided = true;
  }

  sync(state: ProjectState, prev: ProjectState | null): void {
    this.state = state;
    this.each((e) => e.sync(state, prev));
    this.undecided = true;
  }

  resize(width: number, height: number, dpr: number): void {
    this.each((e) => e.resize(width, height, dpr));
    this.undecided = true;
  }

  setViewCamera(fn: ((state: ProjectState) => CameraState | null) | null): void {
    this.each((e) => e.setViewCamera(fn));
    this.undecided = true;
  }

  beginGesture(): void {
    this.each((e) => e.beginGesture());
  }

  gestureView(patch: Parameters<PathTracerEngine['gestureView']>[0]): void {
    this.each((e) => e.gestureView(patch));
  }

  endGesture(): void {
    this.each((e) => e.endGesture());
  }

  frame(): void {
    // A card that failed leaves the view to the native engine, and one that compiles, until it has.
    if (this.active && (this.undecided || (this.front === this.gpu && this.gpu.gpuDown) || this.gpu.gpuCompiling !== this.compiling)) this.decide();
    this.front.frame();
  }

  status(): EngineStatus {
    const st = this.front.status();
    if (this.front !== this.native || this.why.length === 0) return st;
    // G18: and what the card said when it failed.
    const failure = this.gpu.gpuFailure;
    return { ...st, gpuWhy: this.why, ...(failure !== null ? { gpuFailure: failure } : {}) };
  }

  meteredExposure(): number | null {
    return this.front.meteredExposure();
  }

  /** L9: both engines keep the switch, so the view that takes over paints the same. */
  setFalseColour(on: boolean): void {
    this.each((e) => e.setFalseColour(on));
  }

  /** L9, the light meter: what the view in front shows. */
  readLuminance(rect: Parameters<PathTracerEngine['readLuminance']>[0]): ReturnType<PathTracerEngine['readLuminance']> {
    return this.front.readLuminance(rect);
  }

  capture(): Promise<Blob | null> {
    return this.front.capture();
  }

  async renderPixels(opts: RenderOptions): Promise<RenderedPixels> {
    // The AI wants the passes in the launcher: the native engine's.
    if (opts.passesInLauncher) return this.native.renderPixels(opts);
    let why = this.gpu.renderReasons(opts);
    if (why.length === 0) {
      try {
        return await this.gpu.renderPixels(opts);
      } catch (err) {
        if (opts.signal?.aborted) throw err;
        // The card failed, or (G18) the page did beside it (its memory): the native engine, which needs neither, makes it.
        gpuLog(`the render goes to the native engine: ${err instanceof Error ? err.message : String(err)}`, true);
        why = this.gpu.gpuDown ? [] : this.gpu.renderReasons(opts);
        if (why.length === 0) why = ['FAILED'];
      }
    }
    const px = await this.native.renderPixels(opts);
    // G18: who made it, and why it was not the card.
    const failure = why.includes('FAILED') ? this.gpu.gpuFailure : null;
    return { ...px, gpuWhy: why, ...(failure !== null ? { gpuFailure: failure } : {}) };
  }

  async render(opts: RenderOptions): Promise<ImageBitmap> {
    const px = await this.renderPixels(opts);
    return createImageBitmap(new ImageData(px.data as Uint8ClampedArray<ArrayBuffer>, px.width, px.height), { premultiplyAlpha: 'none' });
  }

  pick(): null {
    return null;
  }

  dispose(): void {
    this.each((e) => e.dispose());
  }
}
