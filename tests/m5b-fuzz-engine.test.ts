// Phase M5b with the real rt.wasm (`npm run engine:build`): the engine reads what the page makes of a fuzzy fabric. A 20 x 15 mm patch of felt
// (12,000 fibres grown from the fabric's own numbers, the sheen lessened by the page's blend) renders, differs from the same patch without its
// fibres and from the same patch with fibres and the whole sheen, is the same bits every time, and has a pinned hash (the page's generator, the
// level of detail, the section's bytes and the engine's curves, fibre and woven shading together, so a change in any of them is seen here). The
// engine's own pins (native, WASI scalar and simd128) are in rt-core `render/m5b_tests.rs`. Skipped without rt.wasm.

import { describe, expect, it } from 'vitest';
import { defaultParams } from '../src/core/primitives';
import { createInitialState, reduce, type Action, type ProjectState } from '../src/core/store';
import { projectScene, writeRsb } from '../src/io/rsb';
import { fnv1a, loadRt, renderWithPasses, resolveRgb, RT_WASM } from './wasm-engine';

const W = 96;
const H = 72;
const SPP = 4;

/** A patch of felt on the floor, the camera low and close over it. `fuzz` is the amount of fuzz; `strands` asks the page to send the fibres. */
function patch(fuzz: number, strands: boolean): Uint8Array {
  let s: ProjectState = createInitialState();
  s = reduce(s, { type: 'scene/addPrimitive', kind: 'PLANE', params: { ...defaultParams('PLANE'), width: 20, depth: 15 }, position: [0, 0, 0.2], name: 'Patch', material: 'WOVEN_FELT' } as Action);
  const id = Object.values(s.scene.nodes).find((n) => n.name === 'Patch')!.material!;
  s = reduce(s, { type: 'material/setParam', id, key: 'fuzzAmount', value: fuzz } as Action);
  s = reduce(s, { type: 'camera/frame' } as Action);
  const cam = s.camera.cameras[s.camera.active];
  s = reduce(s, { type: 'camera/set', id: cam.id, patch: { fstop: 0, azimuth: 0, elevation: 18, distance: 60, target: [0, 0, 0], focalMm: 85 } } as Action);
  const { scene } = projectScene(s, { width: W, height: H, maxSamples: SPP, maxSeconds: 0, ...(strands ? { strands: true } : {}) });
  return writeRsb(scene);
}

describe.skipIf(!RT_WASM)('the engine reads the page’s fuzzy fabric', () => {
  it('renders the fibres, the same every time, and differs from the fabric without them and from the fibres over the whole sheen', async () => {
    const rt = await loadRt();
    const render = (rsb: Uint8Array) => resolveRgb(renderWithPasses(rt, rsb, W, H, SPP, 0).image, SPP);
    const fuzzy = render(patch(1, true));
    const again = render(patch(1, true));
    const bare = render(patch(0, true));
    expect(Array.from(again)).toEqual(Array.from(fuzzy));
    expect(fuzzy.every((v) => Number.isFinite(v))).toBe(true);
    const differ = (a: Float32Array, b: Float32Array) => {
      let n = 0;
      for (let i = 0; i < a.length; i += 3) if (Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]) > 0.01) n++;
      return n;
    };
    expect(differ(fuzzy, bare)).toBeGreaterThan(W * H * 0.05);
    // Asked for no strands (the Fast view's way, or an engine of before): the fabric alone, with all its sheen.
    const sheenOnly = render(patch(1, false));
    expect(Array.from(sheenOnly)).toEqual(Array.from(bare));
    expect(patch(1, true).length).toBeGreaterThan(patch(1, false).length);
  });

  it('gives the pinned image of the page’s fuzzy felt', async () => {
    const rt = await loadRt();
    const { image } = renderWithPasses(rt, patch(1, true), W, H, SPP, 0);
    expect(fnv1a(resolveRgb(image, SPP))).toBe(2_960_011_230);
  });
});
