// The Trace walk tool in the real interface (headless Chromium, the app itself through Vite): W turns the tool on over the
// example, three clicks on the floor leave three handles and the curve, Enter makes the walk, and the timeline has a walk
// clip in the camera track; one Ctrl+Z takes it away. A handle can be dragged without the camera orbiting. Skipped without Chromium
// (REPACKSHOT_CHROMIUM, /opt/pw-browsers); it needs no rt.wasm.
//
// Mutations it was checked to fail on (rule 3): the floor click not adding its point (no handles), Enter not handled (no
// clip), the release of a click swallowed before the camera controls see it (the camera orbits with the next drag).

import { existsSync, readdirSync } from 'node:fs';
import { chromium, type Browser, type Page } from 'playwright-core';
import { createServer, type ViteDevServer } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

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

describe.skipIf(!executablePath)('tracing a camera walk, in a browser', { timeout: 600000 }, () => {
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

  it('three floor clicks and Enter make a walk clip in the timeline; Ctrl+Z takes it away', async () => {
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

    const canvas = page.locator('.vp canvas:visible').first();
    await canvas.hover();
    await page.keyboard.press('w');
    await page.waitForSelector('[data-walk-chip]:not([hidden])', { timeout: 5000 });
    expect(await page.locator('[data-walk-chip]').textContent()).toContain('Tracing a walk');

    // Three clicks inside the frame, below the product, where the camera sees the floor in front of it.
    const box = (await canvas.boundingBox())!;
    const spots: [number, number][] = [
      [0.3, 0.68],
      [0.5, 0.73],
      [0.72, 0.68],
    ];
    for (const [fx, fy] of spots) {
      await page.mouse.click(box.x + box.width * fx, box.y + box.height * fy);
      await settle(page, 80);
    }
    await page.waitForFunction(() => document.querySelectorAll('[data-walk-handle]').length === 3, undefined, { timeout: 5000 });
    expect(await page.locator('[data-walk-handle]').count()).toBe(3);

    // The handle is where the click was.
    const first = await page.locator('[data-walk-handle="0"]').boundingBox();
    expect(Math.abs(first!.x + first!.width / 2 - (box.x + box.width * 0.3))).toBeLessThan(3);
    expect(Math.abs(first!.y + first!.height / 2 - (box.y + box.height * 0.68))).toBeLessThan(3);

    // A handle is dragged: the middle one moves.
    const mid = (await page.locator('[data-walk-handle="1"]').boundingBox())!;
    const x0 = mid.x + mid.width / 2;
    const y0 = mid.y + mid.height / 2;
    await page.mouse.move(x0, y0);
    await page.mouse.down();
    await page.mouse.move(x0 + 20, y0 - 12, { steps: 4 });
    await page.mouse.up();
    await settle(page, 300);
    const moved = (await page.locator('[data-walk-handle="1"]').boundingBox())!;
    expect(Math.abs(moved.x + moved.width / 2 - (x0 + 20))).toBeLessThan(3);
    expect(await page.locator('[data-walk-handle]').count()).toBe(3);
    // The camera did not follow the drag (the first click's release must not leave the orbit controls dragging): the
    // other points stay where they were.
    const first2 = (await page.locator('[data-walk-handle="0"]').boundingBox())!;
    expect(Math.abs(first2.x - first!.x) + Math.abs(first2.y - first!.y)).toBeLessThan(2);

    // Enter makes the walk: a bar in the timeline, the tool is off.
    await page.keyboard.press('Enter');
    await page.waitForSelector('[data-clip]', { timeout: 5000 });
    expect(await page.locator('[data-walk-chip]').isHidden()).toBe(true);
    const bars = await page.locator('.tl-bar').allTextContents();
    expect(bars.some((t) => /walks/.test(t))).toBe(true);
    expect(await page.locator('[data-field="walk.speed"]').count()).toBe(1);

    // One Ctrl+Z takes the walk away.
    await page.locator('.tl-bar').first().focus();
    await page.keyboard.press('Control+z');
    await settle(page, 200);
    expect(await page.locator('.tl-bar').count()).toBe(0);
    await context.close();
  });

  it('Esc leaves the tool and leaves nothing behind', async () => {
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
    const canvas = page.locator('.vp canvas:visible').first();
    await canvas.hover();
    await page.keyboard.press('w');
    await page.waitForSelector('[data-walk-chip]:not([hidden])', { timeout: 5000 });
    const box = (await canvas.boundingBox())!;
    await page.mouse.click(box.x + box.width * 0.4, box.y + box.height * 0.7);
    await settle(page, 80);
    await page.keyboard.press('Escape');
    await settle(page, 100);
    expect(await page.locator('[data-walk-chip]').isHidden()).toBe(true);
    expect(await page.locator('[data-walk-handle]').count()).toBe(0);
    await context.close();
  });
});
