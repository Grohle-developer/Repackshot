// G1: what the GPU tracer draws against the engine, in a real browser and without a graphics card (Chromium's software
// WebGPU adapter, so the same shader runs anywhere, slowly): small pictures of some of the scenes of gpu-scene.ts against
// the real rt.wasm. All of them at high samples on the card: tools/gpu-check.mjs. Skipped without a Chromium
// (REPACKSHOT_CHROMIUM) or without rt.wasm.
//
// The flat world over a visible floor is here because the floor once did not stop the shadow rays: the light from under it
// made the parts 2 % brighter, and a scene with a strong lamp did not show it.

import { existsSync } from 'node:fs';
import { chromium, type Browser, type Page } from 'playwright-core';
import { createServer, type ViteDevServer } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PASS_KEYS, passMask, type PassKey } from '../src/core/passes';
import { adaptiveRun, engineRenderer, type BlockRt } from './browser/gpu-adaptive';
import { loadRt, renderWithPasses, RT_WASM } from './wasm-engine';

const executablePath = [process.env.REPACKSHOT_CHROMIUM, '/opt/pw-browsers/chromium'].find((p) => !!p && existsSync(p));
const SIZE: [number, number] = [96, 72];
const SAMPLES = 256;

describe.skipIf(!executablePath || !RT_WASM)('the GPU tracer against the engine', () => {
  let server: ViteDevServer;
  let browser: Browser;
  let page: Page;
  let adapter: string | null = null;
  beforeAll(async () => {
    server = await createServer({ configFile: false, logLevel: 'error', server: { host: '127.0.0.1', port: 0, hmr: false } });
    await server.listen();
    browser = await chromium.launch({ executablePath, headless: true, args: ['--no-sandbox', '--enable-unsafe-webgpu', '--use-webgpu-adapter=swiftshader', '--enable-unsafe-swiftshader', '--enable-features=Vulkan'] });
    page = await browser.newPage();
    await page.goto(`${server.resolvedUrls!.local[0]}tests/browser/gpu.html`);
    await page.waitForFunction(() => window.gpuReady === true, null, { timeout: 120000 });
    adapter = await page.evaluate(() => window.gpuOpen!(true));
  }, 180000);
  afterAll(async () => {
    await browser?.close();
    await server?.close();
  });

  // G7: the programs: the tyres (noises, a bump, the edges), a wear (the fillets, what is near), an opacity and a bevel that vary.
  // G8: wood from close (its knots), the cloths, and the patterns as nodes under a wear.
  // G9: what is inside a solid: wax and soap, milk behind glass walls, liquids nested in their glass, a medium seen through glass.
  // G10: IES lights, 220 lights and emitting parts, parts hidden to the camera.
  // G11: the panoramas (the sphere, a part of it, a fisheye, a fisheye past its circle), the thin lens (an iris, the squeeze, the tilt and the shift, the bands,
  // a picture), the traced lenses (a triplet, a wide, a fisheye, the anamorphic adapter, a tilt, a mirror, one with strong aberrations, the overrides), the
  // filters and the front glass, the camera prepared by the engine's own rt.wasm as the app does.
  it.each(['flat', 'catcher', 'coats', 'bevels', 'plate', 'labels', 'glass', 'coats with everything', 'tyres', 'worn', 'outputs', 'woodgrain', 'cloths', 'grains', 'wax', 'milk', 'liquid', 'wedge', 'seen', 'ies', 'ies2', 'many', 'hidden', 'equirect', 'fisheyeFull', 'iris', 'squeeze', 'mask', 'traced', 'tracedAnamorphic', 'tracedTilt', 'filters', 'filters2', 'drops', 'sectionCut', 'sectionStudio', 'motes', 'rain', 'dropShapes', 'wetParts', 'dustParts', 'flight', 'wetFloor', 'wetCatcher', 'causticBall', 'causticTiny', 'causticOff', 'causticMetal', 'causticCatcher'])('%s is the same picture', async (title) => {
    // G6: the shader with every feature, which a scene gets while its own is compiled.
    const [name, everything] = [title.split(' ')[0], title.includes('everything')];
    expect(adapter).not.toBeNull();
    const r = await page.evaluate(([n, s, size, all]) => window.gpuRun!(n, s, size, [], all), [name, SAMPLES, SIZE, everything] as const);
    const bytes = (b64: string) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    const gpu = new Float32Array(bytes(r.sum).buffer);
    const cpu = renderWithPasses(await loadRt(), bytes(r.rsb), SIZE[0], SIZE[1], SAMPLES, 0).image.sum;
    expect(gpu.length).toBe(cpu.length);
    const mean = (x: ArrayLike<number>, c: number) => Array.from(x).reduce((s, v, i) => (i % 4 === c ? s + v : s), 0);
    for (let c = 0; c < 4; c++) expect(Math.abs(mean(gpu, c) / mean(cpu, c) - 1)).toBeLessThan(0.008);
    // The software adapter compiles the shader with every feature in about three minutes (a card, in forty seconds).
  }, 400000);

  // G9: the control: the shader without the walk of a medium, or without the interior list of nested solids, does not draw the
  // scene that is for it (a check that passes whatever it does would prove nothing).
  it.each([['wax', 'MEDIA'], ['liquid', 'NESTED'], ['wedge', 'NESTED']] as const)('%s without %s is another picture', async (name, feature) => {
    expect(adapter).not.toBeNull();
    const r = await page.evaluate(([n, s, size, off]) => window.gpuRun!(n, s, size, [off]), [name, SAMPLES, SIZE, feature] as const);
    const bytes = (b64: string) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    const gpu = new Float32Array(bytes(r.sum).buffer);
    const cpu = renderWithPasses(await loadRt(), bytes(r.rsb), SIZE[0], SIZE[1], SAMPLES, 0).image.sum;
    const mean = (x: ArrayLike<number>, c: number) => Array.from(x).reduce((s, v, i) => (i % 4 === c ? s + v : s), 0);
    expect(Math.max(...[0, 1, 2].map((c) => Math.abs(mean(gpu, c) / mean(cpu, c) - 1)))).toBeGreaterThan(0.03);
  }, 180000);

  // G10: the lights left: IES profiles (a beam, an asymmetric lobe, a blade, a half to 180 and one from 90 to 270), 220 lights and parts that
  // emit chosen by flux, and parts the camera does not see.

  // G12: the section view (capped, with a studio floor it does not cut), dust, rain, drops of every shape, the rain and dust on the parts, drops in the air and the floor under weather, the effects prepared by the engine's own rt.wasm as the app does.
  // G13: caustics (a glass ball, the same with the photons off, polished metal, a shadow catcher), each pass of photons traced by the card; without the feature the focus is missing.
  // G10: the control: the shader without the profiles draws the IES lights as points; without the camera's flag the hidden parts are seen.
  it.each([['ies', 'IES'], ['ies2', 'IES'], ['hidden', 'HIDDEN'], ['equirect', 'PANORAMA'], ['fisheyeFull', 'PANORAMA'], ['iris', 'LENS'], ['tracedTilt', 'LENS'], ['drops', 'PANE'], ['dropsLaid', 'PANE'], ['sectionCut', 'SECTION'], ['motes', 'EFFECTS'], ['wetParts', 'WEATHER'], ['wetFloor', 'FLOORWET'], ['causticTiny', 'CAUSTICS']] as const)('%s without %s is another picture', async (name, feature) => {
    expect(adapter).not.toBeNull();
    const r = await page.evaluate(([n, s, size, off]) => window.gpuRun!(n, s, size, [off]), [name, SAMPLES, SIZE, feature] as const);
    const bytes = (b64: string) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    const gpu = new Float32Array(bytes(r.sum).buffer);
    const cpu = renderWithPasses(await loadRt(), bytes(r.rsb), SIZE[0], SIZE[1], SAMPLES, 0).image.sum;
    const mean = (x: ArrayLike<number>, c: number) => Array.from(x).reduce((s, v, i) => (i % 4 === c ? s + v : s), 0);
    // The photons only bring the caustic's light sooner (the path tracer alone finds it too, by chance): without them the picture's mean is a little short at these samples, and its blocks far noisier (tools/gpu-check.mjs: 11 % against 1 %).
    expect(Math.max(...[0, 1, 2].map((c) => Math.abs(mean(gpu, c) / mean(cpu, c) - 1)))).toBeGreaterThan(feature === 'CAUSTICS' ? 0.012 : 0.03);
  }, 180000);

  // G7, G8: what a picture averages away (a thread, a pore, one instruction among a hundred): the shader's own numbers, at
  // points away from any picture, against the page's reference interpreter, which the engine is pinned to bit by bit.
  it.each(['graphs', 'graphs2', 'tyres', 'grains', 'woods', 'cloths'])('%s: the shader runs its programs and its patterns to the reference’s numbers', async (name) => {
    expect(adapter).not.toBeNull();
    const list = await page.evaluate(([n, k]) => window.gpuCross!(n, k), [name, 600] as const);
    expect(list.length).toBeGreaterThan(2);
    for (const c of list) expect([c.what, c.worst <= 0.02, c.off <= 0.005, c.where]).toEqual([c.what, true, true, c.where]);
  }, 180000);

  // G14: the passes of the image: the engine's own (rt.wasm, one thread) against the card's: the passes of the centre ray (normal, depth, the ids, the circle of confusion) pixel by pixel,
  // those that follow the samples (albedo, coverage) and the paths' (shadow, reflection, the light groups) by their means, and the light groups, together, against the image they make.
  it.each(['plastics', 'catcher', 'emitters', 'glass'])('%s: the passes of the card are the engine’s', async (name) => {
    expect(adapter).not.toBeNull();
    const keys = [...PASS_KEYS];
    const r = await page.evaluate(([n, s, size, k]) => window.gpuPasses!(n, s, k, size, true), [name, SAMPLES, SIZE, keys] as const);
    expect(r.gaps).toEqual([]);
    const bytes = (b64: string) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    const reference = renderWithPasses(await loadRt(), bytes(r.rsb), SIZE[0], SIZE[1], SAMPLES, passMask(keys)).passes as unknown as Record<string, Float32Array | Uint32Array>;
    const n = SIZE[0] * SIZE[1];
    const plane = (key: PassKey) => {
      const b = bytes(r.passes[key]!);
      return key === 'partId' || key === 'materialId' ? new Uint32Array(b.buffer) : new Float32Array(b.buffer);
    };
    // The centre ray: the same hit in all but the pixels on a silhouette's edge, where the card's rounding may take the other side.
    for (const key of ['normal', 'depth', 'partId', 'materialId', 'coc'] as const) {
      const [a, b] = [plane(key), reference[key]];
      const c = a.length / n;
      let off = 0;
      for (let p = 0; p < n; p++) for (let k = 0; k < c; k++) if (!(a[p * c + k] === b[p * c + k] || Math.abs(a[p * c + k] - b[p * c + k]) <= 1e-3 * Math.max(1, Math.abs(b[p * c + k])))) { off++; break; }
      expect([key, off / n < 0.01]).toEqual([key, true]);
    }
    const mean = (x: ArrayLike<number>, c: number, ch: number) => Array.from(x).reduce((s, v, i) => (i % c === ch ? s + v : s), 0) / n;
    for (const key of ['albedo', 'alpha', 'shadow'] as const) {
      const [a, b] = [plane(key), reference[key] as Float32Array];
      const c = a.length / n;
      for (let ch = 0; ch < c; ch++) expect([key, ch, Math.abs(mean(a, c, ch) - mean(b, c, ch)) <= 0.01 * Math.max(0.05, mean(b, c, ch))]).toEqual([key, ch, true]);
    }
    // The light groups together are the image: the sums of the card's own render.
    const image = new Float32Array(bytes(r.sum).buffer);
    for (let ch = 0; ch < 3; ch++) {
      let sum = 0;
      for (const g of [1, 2, 3, 4, 5, 6, 7, 8]) sum += mean(plane(`light${g}` as PassKey), 3, ch);
      const whole = mean(Array.from(image).map((v) => v / SAMPLES), 4, ch);
      expect([name, ch, Math.abs(sum / whole - 1) < 0.01]).toEqual([name, ch, true]);
    }
  }, 240000);

  // G14: the control: the shader without the split of the paths gives a light group no light.
  it('the passes’ shader without its split gives the groups nothing', async () => {
    expect(adapter).not.toBeNull();
    const r = await page.evaluate(([n, s, size]) => window.gpuPasses!(n, s, ['light1', 'light4'], size, true, ['SPLIT']), ['plastics', 64, SIZE] as const);
    const b = Uint8Array.from(atob(r.passes.light1!), (c) => c.charCodeAt(0));
    expect(Math.max(...new Float32Array(b.buffer))).toBe(0);
  }, 180000);

  // G14: Finish by Noise by blocks: the card's rounds against the engine's, the same loop of the page on both.
  it('finishes by noise by blocks as the engine does', async () => {
    expect(adapter).not.toBeNull();
    const [w, h, target, cap] = [64, 48, 0.04, 256];
    const g = await page.evaluate(([n, size, t, c]) => window.gpuAdaptive!(n, size, t, c), ['plastics', [64, 48] as [number, number], target, cap] as const);
    const bytes = (b64: string) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    const rt = await loadRt();
    const file = bytes(g.rsb);
    const ptr = rt.rt_alloc(file.length);
    new Uint8Array(rt.memory.buffer, ptr, file.length).set(file);
    const handle = rt.rt_scene_load(ptr, file.length);
    rt.rt_free(ptr, file.length);
    const renderer = engineRenderer(rt as unknown as BlockRt, handle, w, h);
    const c = await adaptiveRun({ width: w, height: h, ev: 0, target, cap }, renderer);
    renderer.free();
    rt.rt_scene_free(handle);
    const avg = (x: ArrayLike<number>) => Array.from(x).reduce((s, v) => s + v, 0) / x.length;
    expect(Math.abs(avg(g.counts) / avg(c.counts) - 1)).toBeLessThan(0.2);
    // The blocks that need more are the same ones.
    const [ma, mb] = [avg(g.counts), avg(c.counts)];
    let [sxy, sxx, syy] = [0, 0, 0];
    g.counts.forEach((v, i) => ((sxy += (v - ma) * (c.counts[i] - mb)), (sxx += (v - ma) ** 2), (syy += (c.counts[i] - mb) ** 2)));
    expect(sxy / Math.sqrt(sxx * syy)).toBeGreaterThan(0.7);
    expect(Math.abs(g.rounds.length - c.rounds.length)).toBeLessThanOrEqual(Math.max(2, 0.3 * c.rounds.length));
    expect(g.reason).toBe(c.reason);
  }, 240000);

  it('a session whose parts another one takes off the card while it reads its HDRI still renders its own', async () => {
    const r = await page.evaluate(() => window.gpuTogether!(true));
    expect(r.alone.length).toBeGreaterThan(1000);
    expect(r.together).toBe(r.alone);
  }, 180000);
});
