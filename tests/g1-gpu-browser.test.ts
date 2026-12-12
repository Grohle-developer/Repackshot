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
  }, 180000);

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

  it('a session whose parts another one takes off the card while it reads its HDRI still renders its own', async () => {
    const r = await page.evaluate(() => window.gpuTogether!(true));
    expect(r.alone.length).toBeGreaterThan(1000);
    expect(r.together).toBe(r.alone);
  }, 180000);
});
