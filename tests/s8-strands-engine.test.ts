// Phase S8 with the real rt.wasm (`npm run engine:build`): the engine reads the STRN section the page writes. A fur grown by the page's
// generator over a plane renders, differs from the same scene without it, is the same bits every time, and has a pinned hash (the page's
// generator, the section's bytes and the engine's curves and fibre together, so a change in any of them is seen here). The engine's own
// pins (native, WASI scalar and simd128) are in rt-core `render/s8_tests.rs`. Skipped without rt.wasm.

import { describe, expect, it } from 'vitest';
import { defaultParams } from '../src/core/primitives';
import { reduce } from '../src/core/store';
import { strandPreset } from '../src/data/strands';
import { projectScene, writeRsb } from '../src/io/rsb';
import { exampleState } from './helpers';
import { fnv1a, loadRt, renderWithPasses, resolveRgb, RT_WASM } from './wasm-engine';

const W = 96;
const H = 72;
const SPP = 4;

/** The example with a 100 x 80 mm patch of short fur beside the product, the camera close over it. */
function fur(strands: boolean): Uint8Array {
  let state = exampleState();
  state = reduce(state, { type: 'scene/addPrimitive', kind: 'PLANE', params: { ...defaultParams('PLANE'), width: 100, depth: 80 }, position: [900, 0, 0], name: 'Patch' });
  const id = Object.keys(state.scene.nodes).find((k) => state.scene.nodes[k].name === 'Patch')!;
  state = reduce(state, { type: 'strands/set', id, patch: { ...strandPreset('FUR_SHORT')!.patch, density: 100, seed: 5 } });
  const { scene } = projectScene(state, { width: W, height: H, maxSamples: SPP, maxSeconds: 0, ...(strands ? { strands: true } : {}) });
  scene.camera = { ...scene.camera, position: [900, -130, 55], target: [900, 0, 12], up: [0, 0, 1], focalMm: 50, fstop: 0, focusDist: 0 };
  return writeRsb(scene);
}

describe.skipIf(!RT_WASM)('the engine reads the page’s strands', () => {
  it('renders them, the same every time, and differs from the scene without them', async () => {
    const rt = await loadRt();
    const render = (rsb: Uint8Array) => resolveRgb(renderWithPasses(rt, rsb, W, H, SPP, 0).image, SPP);
    const withFur = render(fur(true));
    const again = render(fur(true));
    const bare = render(fur(false));
    expect(Array.from(again)).toEqual(Array.from(withFur));
    expect(withFur.every((v) => Number.isFinite(v))).toBe(true);
    let differ = 0;
    for (let i = 0; i < withFur.length; i += 3) if (Math.abs(withFur[i] - bare[i]) + Math.abs(withFur[i + 1] - bare[i + 1]) + Math.abs(withFur[i + 2] - bare[i + 2]) > 0.01) differ++;
    // The patch is a good part of the picture.
    expect(differ).toBeGreaterThan(W * H * 0.15);
    // The scene file with the strands is what an engine without them would skip: the same instances, the same everything else.
    expect(fur(true).length).toBeGreaterThan(fur(false).length);
  });

  it('gives the pinned image of the page’s fur', async () => {
    const rt = await loadRt();
    const { image } = renderWithPasses(rt, fur(true), W, H, SPP, 0);
    expect(fnv1a(resolveRgb(image, SPP))).toBe(799_331_065);
  });
});
