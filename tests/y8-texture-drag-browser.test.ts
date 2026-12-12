// Placing a texture by dragging, in the real interface (headless Chromium, the app itself through Vite): the example's
// Label part gets an image in its colour slot through the inspector's Load button, T turns the mode on, and a mouse drag
// on the part changes the offset the inspector shows; one Ctrl+Z restores it. Skipped without Chromium
// (REPACKSHOT_CHROMIUM, /opt/pw-browsers); it needs no rt.wasm.
//
// Mutations it was checked to fail on (rule 3): the pointer handler's write to the store taken out (the offset does not
// move).

import { existsSync, readdirSync } from 'node:fs';
import { chromium, type Browser, type Page } from 'playwright-core';
import { createServer, type ViteDevServer } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { colourImage } from '../tools/texture-fixtures.mjs';

function findChromium(): string | null {
  const fromEnv = process.env.REPACKSHOT_CHROMIUM;
  if (fromEnv && existsSync(fromEnv)) return fromEnv;
  const base = process.env.PLAYWRIGHT_BROWSERS_PATH || '/opt/pw-browsers';
  if (existsSync(`${base}/chromium`)) return `${base}/chromium`;
  try {
    const entries = readdirSync(base)
      .filter((n) => /^chromium-\d+$/.test(n))
      .sort((a, b) => Number(b.split('-')[1]) - Number(a.split('-')[1]));
    for (const e of entries) if (existsSync(`${base}/${e}/chrome-linux/chrome`)) return `${base}/${e}/chrome-linux/chrome`;
  } catch {
    // No browsers installed.
  }
  return null;
}

const executablePath = findChromium();

describe.skipIf(!executablePath)('placing a texture by dragging, in a browser', { timeout: 600000 }, () => {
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
  const offset = (page: Page) =>
    page.evaluate(() => ['U', 'V'].map((a) => Number(document.querySelector(`[aria-label="Offset ${a}"]`)?.getAttribute("aria-valuenow") ?? NaN)));

  it('a mouse drag on the part moves the offset the inspector shows, and one Ctrl+Z restores it', async () => {
    const context = await browser.newContext({ viewport: { width: 1400, height: 900 } });
    await context.addInitScript(() => {
      try {
        localStorage.setItem('repackshot.settings', JSON.stringify({ schema: 1, settings: {}, layout: { tourSeen: true, guidesOff: true } }));
      } catch {
        // No storage: nothing to seed.
      }
    });
    const page = await context.newPage();
    await page.goto(`${url}?lang=en&mode=fast&example=1&tour=0`, { waitUntil: 'load', timeout: 60000 });
    await page.waitForSelector('#app[data-ready="1"]', { timeout: 120000 });
    await page.waitForSelector('[data-id]', { timeout: 60000 });
    await settle(page, 300);

    // Select the Label part and give its colour slot an image.
    await page.locator('[data-id]', { hasText: 'Label' }).first().click();
    await settle(page, 200);
    const chooser = page.waitForEvent('filechooser');
    await page.click('[data-texture-load="color"]');
    await (await chooser).setFiles({ name: 'chart.png', mimeType: 'image/png', buffer: (globalThis as unknown as { Buffer: { from(b: Uint8Array): never } }).Buffer.from(colourImage(64)) });
    await page.waitForSelector('[data-texture-mapping]', { timeout: 10000 });
    await settle(page, 200);
    expect(await offset(page)).toEqual([0, 0]);
    const undoLabel = () => page.evaluate(() => (document.querySelector('[aria-label="Undo"]') as HTMLElement | null)?.getAttribute('data-tip') ?? '');
    const undoBefore = await undoLabel();

    // T: the mode is on and the chip names the map.
    await page.locator('.vp canvas:visible').first().hover();
    await page.keyboard.press('t');
    await page.waitForSelector('[data-texture-chip]:not([hidden])', { timeout: 5000 });
    expect(await page.locator('[data-texture-chip]').textContent()).toContain('Colour');

    // Drag on the part: the first start point of a grid that lands on it changes the offset.
    const box = (await page.locator('.vp canvas:visible').first().boundingBox())!;
    let moved: number[] | null = null;
    for (const fy of [0.5, 0.45, 0.55, 0.4, 0.6, 0.35, 0.65]) {
      for (const fx of [0.5, 0.45, 0.55, 0.4, 0.6]) {
        const x = box.x + box.width * fx;
        const y = box.y + box.height * fy;
        await page.mouse.move(x, y);
        await page.mouse.down();
        await page.mouse.move(x + 20, y + 5, { steps: 4 });
        await page.mouse.move(x + 40, y + 10, { steps: 4 });
        await page.mouse.up();
        await settle(page, 100);
        const now = await offset(page);
        if (now[0] !== 0 || now[1] !== 0) {
          moved = now;
          break;
        }
      }
      if (moved) break;
    }
    expect(moved, 'a drag on the part moved the texture').not.toBeNull();

    // One drag is one undo step: Ctrl+Z puts the offset back.
    await page.keyboard.press('Escape');
    await settle(page, 100);
    expect(await page.locator('[data-texture-chip]').isHidden()).toBe(true);
    await page.keyboard.press('Control+z');
    await settle(page, 200);
    expect(await offset(page)).toEqual([0, 0]);
    expect(await undoLabel()).toBe(undoBefore);
    await context.close();
  });
});
