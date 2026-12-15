// The brush's cursor in the real view (headless Chromium, the example bottle, Fast mode): with the brush following the surface
// a ring lies on the part under the pointer, turned by the surface's normal there (so it is a circle where the part faces
// the camera and an ellipse where it turns away), and goes with the pointer; with the *Screen* orientation there is the
// screen circle instead; the choice stays when the mode is left and entered again. Skipped without Chromium (REPACKSHOT_CHROMIUM).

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

describe.skipIf(!executablePath)('the brush cursor on the surface, in the example', { timeout: 300000 }, () => {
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

  async function ready(): Promise<{ page: Page; close: () => Promise<void> }> {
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
    await page.locator('.floating .menu-item', { hasText: /^Dust/ }).first().click();
    await settle(page, 400);
    return { page, close: () => context.close() };
  }

  interface Ring {
    p: number[];
    axis: number[];
  }

  /** Where the cursor ring is and which way it faces (model space), or null when it is hidden. */
  const cursor = (page: Page): Promise<Ring | null> =>
    page.evaluate(() => {
      const g = (window as never as { __repackshot: { preview: () => { brushCursor: { group: { visible: boolean; position: { x: number; y: number; z: number }; quaternion: { x: number; y: number; z: number; w: number } } } } } }).__repackshot.preview().brushCursor.group;
      if (!g.visible) return null;
      const q = g.quaternion;
      // +Z of the ring turned by its quaternion.
      const axis = [2 * (q.x * q.z + q.w * q.y), 2 * (q.y * q.z - q.w * q.x), 1 - 2 * (q.x * q.x + q.y * q.y)];
      return { p: [g.position.x, g.position.y, g.position.z], axis };
    });

  const hover = async (page: Page, x: number, y: number) => {
    await page.mouse.move(x, y);
    await page.mouse.move(x + 1, y);
    await settle(page, 250);
  };

  const radial = (c: Ring) => {
    const l = Math.hypot(c.p[0], c.p[1]) || 1;
    return (c.axis[0] * c.p[0] + c.axis[1] * c.p[1]) / l;
  };

  it('a ring stands on the body under the pointer, turned by the surface\'s normal, and follows the pointer', async () => {
    const { page, close } = await ready();
    try {
      await hover(page, 640, 390);
      const middle = await cursor(page);
      expect(middle).not.toBeNull();
      // The body is a bottle round Z: its normal is radial. Under the middle of it, it faces the camera, level.
      expect(radial(middle!)).toBeGreaterThan(0.8);
      expect(Math.abs(middle!.axis[2])).toBeLessThan(0.6);
      // Further to the side the surface has turned: the ring has turned with it.
      await hover(page, 700, 390);
      const side = await cursor(page);
      expect(side).not.toBeNull();
      expect(radial(side!)).toBeGreaterThan(0.8);
      const dot = middle!.axis[0] * side!.axis[0] + middle!.axis[1] * side!.axis[1] + middle!.axis[2] * side!.axis[2];
      expect(Math.acos(Math.min(1, dot))).toBeGreaterThan(0.25);
      expect(Math.hypot(side!.p[0] - middle!.p[0], side!.p[1] - middle!.p[1], side!.p[2] - middle!.p[2])).toBeGreaterThan(5);
      // Off the part (the backdrop): no ring.
      await hover(page, 420, 300);
      expect(await cursor(page)).toBeNull();
      // On another part (the label): none either, the brush is for the body.
      await hover(page, 640, 470);
      expect(await cursor(page)).toBeNull();
    } finally {
      await close();
    }
  });

  it('with Screen orientation the screen circle shows and no ring lies on the part; the choice stays', async () => {
    const { page, close } = await ready();
    try {
      await hover(page, 640, 390);
      expect(await cursor(page)).not.toBeNull();
      expect(await page.locator('.brush-ring').isHidden()).toBe(true);
      await page.locator('[data-brush-orientation] >> text=Screen').click();
      await hover(page, 650, 392);
      expect(await cursor(page)).toBeNull();
      expect(await page.locator('.brush-ring').isVisible()).toBe(true);
      // Leave and enter again: still Screen.
      await page.keyboard.press('Escape');
      await settle(page, 200);
      await page.keyboard.press('b');
      await page.waitForSelector('[data-brush-bar]:not([hidden])', { timeout: 10000 });
      await hover(page, 640, 390);
      expect(await cursor(page)).toBeNull();
      await page.locator('[data-brush-orientation] >> text=Follow the surface').click();
      await hover(page, 645, 391);
      expect(await cursor(page)).not.toBeNull();
    } finally {
      await close();
    }
  });
});
