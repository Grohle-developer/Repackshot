// K4: the engine samples the portals K2 writes (`PORT`). The feature bit the page reads, and, with the real rt.wasm (skipped
// without it, or with an engine of before K4), K2's example room in the Interior scene type rendered from the page's own RSB
// with its portal and with the section taken out: the same picture (the means agree) and, lit by the sky alone, less than
// half the noise (two seeds).

import { describe, expect, it } from 'vitest';
import { reduce, type ProjectState } from '../src/core/store';
import { PORT_BYTES, projectScene, TAG_PORT, writeRsb } from '../src/io/rsb';
import { ENGINE_FEATURE_PORTALS, samplesPortals } from '../src/render/engine';
import { GUIDE_GLASS_BIT } from '../src/render/pass-planes';
import { interiorsState, interiorsView } from './interiors-scene';
import { sections } from './rsb-reader';
import { loadRt, renderWithPasses, resolveRgb, RT_WASM } from './wasm-engine';

describe('the portals feature bit', () => {
  it('is bit 30 of the features, apart from the pass mask', () => {
    expect(ENGINE_FEATURE_PORTALS).toBe(2 ** 30);
    expect(samplesPortals(2 ** 31 - 1)).toBe(true);
    expect(samplesPortals(2 ** 30 - 1)).toBe(false);
    expect(samplesPortals(undefined)).toBe(false);
    // The same bit number in another set: a job's pass mask (E15).
    expect(GUIDE_GLASS_BIT).toBe(ENGINE_FEATURE_PORTALS);
  });

  it('the example room writes its window as a portal', () => {
    const { scene } = projectScene(interiorsState(), interiorsView(48, 30, 8));
    const port = sections(writeRsb(scene)).filter((s) => s.tag === TAG_PORT);
    expect(port).toHaveLength(1);
    expect(port[0].payload.getUint32(0, true)).toBeGreaterThanOrEqual(1);
    expect(port[0].payload.byteLength).toBe(4 + PORT_BYTES * port[0].payload.getUint32(0, true));
  });
});

const readsPortals = async (): Promise<boolean> => {
  if (!RT_WASM) return false;
  const rt = (await loadRt()) as unknown as { rt_features?: () => number };
  return samplesPortals(rt.rt_features?.());
};

/** The example room lit by the sky alone: the recipe's sun and fill panels deleted, the sky at full strength (and, in
 * `measure`, the floor lamp's shade switched off: it gives the room most of its light). */
function skyOnly(): ProjectState {
  let s = interiorsState();
  for (const l of s.studio.lights) s = reduce(s, { type: 'studio/deleteLight', id: l.id });
  return reduce(s, { type: 'env/set', patch: { strength: 1 } });
}

/**
 * The error of an image of 16 samples (from two seeds) and its mean, with the portal or with the section taken out; `dark`
 * switches the emitting parts off.
 */
async function measure(state: ProjectState, portal: boolean, dark = false): Promise<{ error: number; mean: number }> {
  const rt = await loadRt();
  const [w, h, spp] = [48, 30, 16];
  const image = (seed: number) => {
    const projected = projectScene(state, { ...interiorsView(w, h, spp), seed }).scene;
    const scene = dark ? { ...projected, materials: projected.materials.map((m) => ({ ...m, emissionPower: 0 })) } : projected;
    const rsb = writeRsb(portal ? scene : { ...scene, portals: undefined });
    expect(sections(rsb).some((s) => s.tag === TAG_PORT)).toBe(portal);
    return resolveRgb(renderWithPasses(rt, rsb, w, h, spp, 0).image, spp);
  };
  const [a, b] = [image(1), image(2)];
  let err = 0;
  let sum = 0;
  for (let i = 0; i < a.length; i++) {
    err += (a[i] - b[i]) ** 2 / 2;
    sum += (a[i] + b[i]) / 2;
  }
  return { error: err / a.length, mean: sum / a.length };
}

describe.skipIf(!RT_WASM)('the portal of the example room, in the real rt.wasm', () => {
  it('lit by the sky alone, the room has the same mean and less than half the noise', async () => {
    if (!(await readsPortals())) return; // An engine of before K4: nothing to measure.
    const without = await measure(skyOnly(), false, true);
    const withPortal = await measure(skyOnly(), true, true);
    expect(Math.abs(withPortal.mean / without.mean - 1)).toBeLessThan(0.05);
    expect(withPortal.error).toBeLessThan(0.5 * without.error);
  }, 300000);

  it('with the midday recipe (a sun and two fill panels) the picture is the same', async () => {
    if (!(await readsPortals())) return;
    const without = await measure(interiorsState(), false);
    const withPortal = await measure(interiorsState(), true);
    expect(Math.abs(withPortal.mean / without.mean - 1)).toBeLessThan(0.05);
    expect(withPortal.error).toBeLessThan(1.05 * without.error);
  }, 300000);
});
