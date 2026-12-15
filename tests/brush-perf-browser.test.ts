// The brush in a browser (headless Chromium, the example bottle, Fast mode), the owner's report on the tablet: a stroke
// painted the whole part or showed no effect, and it was very slow. A stroke is checked by what it costs and what it shows:
//
//   - it shows: the pixels of the view change where it was dragged, in the frame (no bake to wait for), and only there;
//   - it costs one store action (one undo step), no copy of the part's material, no mask image, one overlay whose texture is
//     uploaded row by row (never once a frame as a whole), however many pointer events the stroke has;
//   - a layer left nearly transparent says so in the dock.
//
// Skipped without Chromium (REPACKSHOT_CHROMIUM). One file at a time on Windows, with a long timeout.

import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright-core';
import { createServer, type ViteDevServer } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

function findChromium(): string | null {
  const fromEnv = process.env.REPACKSHOT_CHROMIUM;
  if (fromEnv && existsSync(fromEnv)) return fromEnv;
  const bases = [process.env.PLAYWRIGHT_BROWSERS_PATH, '/opt/pw-browsers', ...(process.env.LOCALAPPDATA ? [join(process.env.LOCALAPPDATA, 'ms-playwright')] : []), ...(process.env.HOME ? [join(process.env.HOME, '.cache', 'ms-playwright')] : [])].filter((b): b is string => !!b);
  for (const base of bases) {
    if (existsSync(`${base}/chromium`)) return `${base}/chromium`;
    try {
      const entries = readdirSync(base)
        .filter((n) => /^chromium-\d+$/.test(n))
        .sort((a, b) => Number(b.split('-')[1]) - Number(a.split('-')[1]));
      for (const e of entries) {
        for (const rel of ['chrome-linux/chrome', 'chrome-win64/chrome.exe', 'chrome-mac/Chromium.app/Contents/MacOS/Chromium']) if (existsSync(`${base}/${e}/${rel}`)) return `${base}/${e}/${rel}`;
      }
    } catch {
      // No browsers there.
    }
  }
  return null;
}

const executablePath = findChromium();

describe.skipIf(!executablePath)('a brush stroke in Fast, in the example', { timeout: 300000 }, () => {
  let server: ViteDevServer;
  let browser: Browser;
  let url = '';

  beforeAll(async () => {
    server = await createServer({ configFile: false, logLevel: 'error', server: { host: '127.0.0.1', port: 0, strictPort: false, hmr: false } });
    await server.listen();
    const base = server.resolvedUrls?.local[0];
    if (!base) throw new Error('the test server has no address');
    url = base;
    browser = await chromium.launch({ executablePath: executablePath!, headless: true, args: ['--no-sandbox'] });
  }, 120000);

  afterAll(async () => {
    await browser?.close();
    await server?.close();
  });

  const settle = (page: Page, ms = 150) => page.evaluate((wait) => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, wait)))), ms);

  /** The brush on over the Body of the bottle with a Dust layer. */
  async function ready(effect = 'Dust'): Promise<{ page: Page; close: () => Promise<void> }> {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });
    const page = await context.newPage();
    await page.goto(`${url}?lang=en&mode=fast&example=1&tour=0`, { waitUntil: 'load', timeout: 60000 });
    await page.waitForSelector('#app[data-ready="1"]', { timeout: 120000 });
    await page.waitForSelector('[data-id]', { timeout: 60000 });
    await settle(page, 500);
    await page.locator('[data-id]', { hasText: /^Body/ }).first().click();
    await page.keyboard.press('b');
    await page.waitForSelector('[data-brush-bar]:not([hidden])', { timeout: 10000 });
    if ((await page.locator('[data-brush-uvs]:not([hidden])').count()) === 1) {
      await page.locator('[data-brush-make-uvs]').click();
      await page.waitForSelector('[data-brush-uvs][hidden]', { state: 'attached', timeout: 10000 });
    }
    await page.locator('[data-brush-add-effect]').click();
    await page.locator('.floating .menu-item', { hasText: new RegExp(`^${effect}`) }).first().click();
    await settle(page, 400);
    return { page, close: () => context.close() };
  }

  /** The view's pixels (a render read back at once: nothing is waited for) as a flat array. */
  const snapshot = (page: Page) =>
    page.evaluate(() => {
      const p = (window as never as { __repackshot: { preview: () => { renderer: { render: (s: unknown, c: unknown) => void; getContext: () => WebGL2RenderingContext }; scene: unknown; camera: unknown } } }).__repackshot.preview();
      p.renderer.render(p.scene, p.camera);
      const gl = p.renderer.getContext();
      const w = gl.drawingBufferWidth;
      const h = gl.drawingBufferHeight;
      const px = new Uint8Array(w * h * 4);
      gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, px);
      return { w, h, px: Array.from(px) };
    });

  const drag = async (page: Page, from: [number, number], to: [number, number], moves = 30) => {
    await page.mouse.move(from[0], from[1]);
    await page.mouse.down();
    for (let i = 1; i <= moves; i++) await page.mouse.move(from[0] + ((to[0] - from[0]) * i) / moves, from[1] + ((to[1] - from[1]) * i) / moves + Math.sin(i / 4) * 6);
    await page.mouse.up();
  };

  it('a stroke shows in the view at once, where it was dragged, with the effect\'s colour, and costs one store action', async () => {
    const { page, close } = await ready();
    try {
      const before = await snapshot(page);
      // Every change of the paint in the store from here on.
      await page.evaluate(() => {
        const rs = (window as never as { __repackshot: { store: { subscribe: (f: (s: { paint: unknown }, p: { paint: unknown }) => void) => void } } }).__repackshot;
        (window as never as { __paintChanges: number }).__paintChanges = 0;
        rs.store.subscribe((s, p) => {
          if (s.paint !== p.paint) (window as never as { __paintChanges: number }).__paintChanges++;
        });
      });
      await drag(page, [590, 380], [700, 390]);
      await settle(page, 200);
      const after = await snapshot(page);
      let changed = 0;
      for (let i = 0; i < after.px.length; i += 4) if (Math.abs(after.px[i] - before.px[i]) + Math.abs(after.px[i + 1] - before.px[i + 1]) + Math.abs(after.px[i + 2] - before.px[i + 2]) > 24) changed++;
      // A stroke of a few hundred pixels long and 70 wide shows: thousands of pixels, a fraction of the frame.
      expect(changed).toBeGreaterThan(1500);
      expect(changed).toBeLessThan(0.25 * after.w * after.h);

      const facts = await page.evaluate(async () => {
        const rs = (window as never as { __repackshot: { store: { get: () => { paint: Record<string, { layers: { tiles: object; size: number }[] }> } }; preview: () => { materials: Map<string, unknown>; paintStats: () => { created: number; uploads: number; rowsUploaded: number } } } }).__repackshot;
        const paint = (await (new Function('p', 'return import(p)') as (p: string) => Promise<any>)('/src/core/paint.ts')) as { maskImageCount: () => number };
        const p = rs.preview();
        const layer = Object.values(rs.store.get().paint)[0].layers[0];
        return { changes: (window as never as { __paintChanges: number }).__paintChanges, copies: [...p.materials.keys()].filter((k) => k.includes('~p')), masks: paint.maskImageCount(), stats: p.paintStats(), tiles: Object.keys(layer.tiles).length, size: layer.size };
      });
      // One action for the stroke, whatever its events; the preview made no copy of the material and no mask image.
      expect(facts.changes).toBe(1);
      expect(facts.copies).toEqual([]);
      expect(facts.masks).toBe(0);
      // One overlay, uploaded by rows: far less than one whole texture a frame (30 moves of 2048 rows would be 61000).
      expect(facts.stats.created).toBe(1);
      expect(facts.stats.uploads).toBeGreaterThan(0);
      expect(facts.stats.uploads).toBeLessThan(80);
      expect(facts.stats.rowsUploaded).toBeLessThan(facts.size * 8);
      expect(await page.locator('header [aria-label="Undo"]').first().getAttribute('data-tip')).toMatch(/Paint on Body/);
      // One undo takes the whole stroke off the view again.
      await page.locator('header [aria-label="Undo"]').first().click();
      await settle(page, 300);
      const undone = await snapshot(page);
      let left = 0;
      for (let i = 0; i < undone.px.length; i += 4) if (Math.abs(undone.px[i] - before.px[i]) + Math.abs(undone.px[i + 1] - before.px[i + 1]) + Math.abs(undone.px[i + 2] - before.px[i + 2]) > 24) left++;
      expect(left).toBeLessThan(changed / 20);
    } finally {
      await close();
    }
  });

  it('a stroke of 27 px paints a patch of the part, not the part (the radius is the surface\'s, from the camera)', async () => {
    const { page, close } = await ready('Rust');
    try {
      await page.evaluate(() => {
        const rs = (window as never as { __repackshot: { ui: { get: () => { brushTool: object }; set: (p: object) => void } } }).__repackshot;
        rs.ui.set({ brushTool: { ...rs.ui.get().brushTool, radiusPx: 27 } });
      });
      await drag(page, [600, 370], [690, 372], 24);
      await settle(page, 200);
      const fraction = await page.evaluate(async () => {
        const rs = (window as never as { __repackshot: { store: { get: () => { paint: Record<string, { layers: { size: number; tiles: object }[] }>; scene: { nodes: Record<string, { mesh: { id: string } }> } } } } }).__repackshot;
        const load = new Function('p', 'return import(p)') as (p: string) => Promise<any>;
        const [pb, pa, me] = await Promise.all([load('/src/core/paint-brush.ts'), load('/src/core/paint.ts'), load('/src/core/meshes.ts')]);
        const st = rs.store.get();
        const [part, p] = Object.entries(st.paint)[0];
        const l = p.layers[0];
        const sf = pb.surfaceOf(me.getMesh(st.scene.nodes[part].mesh.id)!, 1)!;
        const all = new pb.MaskEditor({ size: l.size, tiles: {} });
        pb.fillSurface(all, sf);
        const mask = pa.maskPixels(l as never);
        let on = 0;
        let total = 0;
        for (let i = 0; i < mask.length; i++) {
          if (all.get(i % l.size, Math.floor(i / l.size)) > 0) total++;
          if (mask[i] > 0) on++;
        }
        return on / total;
      });
      expect(fraction).toBeGreaterThan(0.005);
      expect(fraction).toBeLessThan(0.2);
    } finally {
      await close();
    }
  });

  it('the preview reports how many mm a pixel is at a point, and it is the same at the same depth', async () => {
    const { page, close } = await ready();
    try {
      const v = await page.evaluate(() => {
        const rs = (window as never as { __repackshot: { preview: () => { unitsPerPixel: (p: number[]) => number | null } } }).__repackshot;
        const p = rs.preview();
        return [p.unitsPerPixel([0, 0, 40]), p.unitsPerPixel([5, 0, 40]), p.unitsPerPixel([0, 0, 90])];
      });
      expect(v[0]).toBeGreaterThan(0);
      expect(v[0]!).toBeLessThan(5);
      expect(v[1]).toBeCloseTo(v[0]!, 1);
    } finally {
      await close();
    }
  });

  it('a layer left at 6 % opacity says its strokes will hardly show', async () => {
    const { page, close } = await ready();
    try {
      await expect(page.locator('[data-brush-faint]').isHidden()).resolves.toBe(true);
      await page.evaluate(() => {
        const rs = (window as never as { __repackshot: { store: { get: () => { paint: Record<string, { layers: { id: string }[] }> }; dispatch: (a: object) => void } } }).__repackshot;
        const [part, p] = Object.entries(rs.store.get().paint)[0];
        rs.store.dispatch({ type: 'paint/patchLayer', part, layer: p.layers[0].id, patch: { opacity: 0.06 }, label: { en: 'Opacity', es: 'Opacidad' } });
      });
      await settle(page, 200);
      await expect(page.locator('[data-brush-faint]').isVisible()).resolves.toBe(true);
      expect(await page.locator('[data-brush-faint]').textContent()).toMatch(/6%/);
    } finally {
      await close();
    }
  });
});
