// E5b-2, the render region with the real engine (rt.wasm in Node, tests/wasm-engine.ts): the camera cut down to a window of
// its sensor (io/rsb.ts `withWindow`) renders the pixels of that window of the frame, so the engine traces only the region
// and the image it hands back is the region of the full render, on a pinhole and with depth of field.
// Skipped without rt.wasm (`npm run engine:build`).

import { describe, expect, it } from 'vitest';
import { cropPlane, regionPixels, type PixelRect } from '../src/core/region';
import { projectScene, writeRsb, windowSupported } from '../src/io/rsb';
import { stackScene } from './browser/stack-scene';
import { loadRt, renderWithPasses, RT_WASM, type Rt } from './wasm-engine';
import type { ProjectState } from '../src/core/store';

const W = 128;
const H = 80;
const SAMPLES = 64;

async function sums(rt: Rt, state: ProjectState, width: number, height: number, window?: PixelRect): Promise<Float32Array> {
  const { scene } = projectScene(state, { width, height, maxSamples: SAMPLES, maxSeconds: 0, maxDepth: 2, seed: 7, ...(window ? { window: { ...window, frameW: W, frameH: H } } : {}) });
  return renderWithPasses(rt, writeRsb(scene, { meshes: true }), width, height, SAMPLES, 0).image.sum;
}

/** Mean absolute difference over the colour channels, as a fraction of the mean value. */
function relativeError(a: Float32Array, b: Float32Array): number {
  let diff = 0;
  let mean = 0;
  for (let i = 0; i < a.length; i++) {
    if (i % 4 === 3) continue;
    diff += Math.abs(a[i] - b[i]);
    mean += Math.abs(a[i]);
  }
  return diff / Math.max(1e-9, mean);
}

describe.skipIf(!RT_WASM)('the region as a window of the sensor, in the real engine', () => {
  for (const [name, camera] of [
    ['a pinhole', { fstop: 0 }],
    ['depth of field', { fstop: 2.8 }],
  ] as const) {
    it(`${name}: the window image is the region of the full image`, async () => {
      const rt = await loadRt();
      const state = stackScene(W, H, camera);
      expect(windowSupported(state, {})).toBe(true);
      const rect = regionPixels({ x0: 0.3, y0: 0.2, x1: 0.8, y1: 0.9 }, W, H);
      const full = await sums(rt, state, W, H);
      const cut = cropPlane(full, W, H, rect);
      const win = await sums(rt, state, rect.w, rect.h, rect);
      expect(win.length).toBe(rect.w * rect.h * 4);
      const err = relativeError(win, cut);
      expect(err).toBeLessThan(0.1);
      // And not the wrong place: the window against another part of the frame is far off.
      const wrong = cropPlane(full, W, H, { ...rect, x: 0, y: 0 });
      expect(relativeError(win, wrong)).toBeGreaterThan(0.3);
    }, 60000);
  }
});
