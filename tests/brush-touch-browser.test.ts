// The brush on a touch screen (the owner's Android tablet), in a browser (headless Chromium, real touch events through the
// DevTools protocol): one finger dragged over the part paints, two fingers put down together (a pinch) move the view and
// leave no mark, and a finger put down and lifted at once paints a dot. Skipped without Chromium (REPACKSHOT_CHROMIUM).

import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { chromium, type Browser, type CDPSession, type Page } from 'playwright-core';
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

interface Point {
  x: number;
  y: number;
}

describe.skipIf(!executablePath)('the brush with fingers', { timeout: 300000 }, () => {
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
  const undoTip = async (page: Page) => (await page.locator('header [aria-label="Undo"]').first().getAttribute('data-tip')) ?? '';

  /** The brush on over the body of the example's bottle, with an effect layer, and the point of the part on screen. */
  async function ready(): Promise<{ page: Page; cdp: CDPSession; part: Point; close: () => Promise<void> }> {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1, hasTouch: true });
    const page = await context.newPage();
    await page.goto(`${url}?lang=en&mode=fast&example=1&tour=0`, { waitUntil: 'load', timeout: 60000 });
    await page.waitForSelector('#app[data-ready="1"]', { timeout: 120000 });
    await page.waitForSelector('[data-id]', { timeout: 60000 });
    await settle(page, 500);
    const canvas = page.locator('canvas[aria-label="viewport"]').first();
    const before = (await canvas.boundingBox())!;
    // The part under the middle of the picture, selected with a click.
    await page.mouse.click(before.x + before.width * 0.5, before.y + before.height * 0.55);
    await settle(page, 200);
    await page.keyboard.press('b');
    await page.waitForSelector('[data-brush-bar]:not([hidden])', { timeout: 10000 });
    if ((await page.locator('[data-brush-uvs]:not([hidden])').count()) === 1) {
      await page.locator('[data-brush-make-uvs]').click();
      await page.waitForSelector('[data-brush-uvs][hidden]', { state: 'attached', timeout: 10000 });
    }
    await page.locator('[data-brush-add-effect]').click();
    await page.locator('.floating .menu-item', { hasText: /^Rust/ }).first().click();
    await settle(page, 400);
    const box = (await canvas.boundingBox())!;
    return { page, cdp: await context.newCDPSession(page), part: { x: box.x + box.width * 0.5, y: box.y + box.height * 0.55 }, close: () => context.close() };
  }

  const touch = (cdp: CDPSession, type: 'touchStart' | 'touchMove' | 'touchEnd', points: Point[]) =>
    cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : points.map((p, i) => ({ x: p.x, y: p.y, id: i })) });

  it('a pinch with two fingers moves the view and paints nothing; one finger dragged paints', async () => {
    const { page, cdp, part, close } = await ready();
    try {
      const layerTip = await undoTip(page);
      expect(layerTip).toMatch(/Add a paint layer/);

      // Two fingers down together and drawn apart.
      await touch(cdp, 'touchStart', [{ x: part.x - 20, y: part.y }, { x: part.x + 20, y: part.y }]);
      for (let i = 1; i <= 12; i++) {
        await touch(cdp, 'touchMove', [{ x: part.x - 20 - i * 6, y: part.y }, { x: part.x + 20 + i * 6, y: part.y }]);
        await page.waitForTimeout(20);
      }
      await touch(cdp, 'touchEnd', []);
      await settle(page, 400);
      const afterPinch = await undoTip(page);
      expect(afterPinch).not.toMatch(/Paint on/);
      // The view moved (the camera's own controls got both fingers), and it is the step that can be undone.
      expect(afterPinch).toMatch(/camera/i);
      // Undoing that one step puts the view back, and the step before it is the layer: no stroke is hiding under it.
      await page.locator('header [aria-label="Undo"]').first().click();
      await settle(page, 400);
      expect(await undoTip(page)).toBe(layerTip);

      // One finger dragged over the part paints: one stroke, one undo step.
      await touch(cdp, 'touchStart', [part]);
      for (let i = 1; i <= 10; i++) {
        await touch(cdp, 'touchMove', [{ x: part.x + i * 12, y: part.y + Math.sin(i / 2) * 10 }]);
        await page.waitForTimeout(20);
      }
      await touch(cdp, 'touchEnd', []);
      await settle(page, 400);
      expect(await undoTip(page)).toMatch(/Paint on/);
    } finally {
      await close();
    }
  });

  it('a finger that lands first and is joined by a second within a moment leaves no mark', async () => {
    const { page, cdp, part, close } = await ready();
    try {
      // The first finger down, the second a few frames later (a pinch is never exactly at once), both drawn together.
      await touch(cdp, 'touchStart', [part]);
      await page.waitForTimeout(30);
      await touch(cdp, 'touchStart', [part, { x: part.x + 60, y: part.y }]);
      for (let i = 1; i <= 10; i++) {
        await touch(cdp, 'touchMove', [{ x: part.x + i * 3, y: part.y }, { x: part.x + 60 - i * 3, y: part.y }]);
        await page.waitForTimeout(20);
      }
      await touch(cdp, 'touchEnd', []);
      await settle(page, 400);
      const tip = await undoTip(page);
      expect(tip).not.toMatch(/Paint on/);
    } finally {
      await close();
    }
  });

  it('a tap paints a dot', async () => {
    const { page, cdp, part, close } = await ready();
    try {
      await touch(cdp, 'touchStart', [part]);
      await page.waitForTimeout(40);
      await touch(cdp, 'touchEnd', []);
      await settle(page, 400);
      expect(await undoTip(page)).toMatch(/Paint on/);
    } finally {
      await close();
    }
  });
});
