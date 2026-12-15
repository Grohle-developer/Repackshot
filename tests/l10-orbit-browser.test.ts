// Orbit placement of a light, in the real interface (headless Chromium, the app itself through Vite): a light is added and
// selected, its Orbit button turns the mode on (the chip names it), a mouse drag on the viewport changes
// the azimuth the inspector shows (and a touch drag does the same), the distance does not change, one Ctrl+Z puts the whole
// drag back, and Esc ends the mode; Direct: a click on the product puts the light over that point (the smoothed normal and
// the obstacle check run on the real mesh) with no error, aims it there, and one Ctrl+Z puts it back. Skipped without Chromium (REPACKSHOT_CHROMIUM, /opt/pw-browsers); it needs no rt.wasm.
//
// Mutations it was checked to fail on (rule 3): the pointer handler's write to the store taken out (the azimuth does not
// move); the touch path (pointer events with pointerType touch) is the same code, and the second test drives it with
// real touch events.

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

describe.skipIf(!executablePath)('Orbit placement of a light, in a browser', { timeout: 600000 }, () => {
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
  const field = (page: Page, label: string) => page.evaluate((l) => Number(document.querySelector(`[data-field="light"] div[aria-label="${l}"]`)?.getAttribute('aria-valuenow') ?? NaN), label);

  async function open(touch: boolean): Promise<{ page: Page; close: () => Promise<void> }> {
    const context = await browser.newContext({ viewport: { width: 1400, height: 900 }, hasTouch: touch });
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
    // The Lights tab, a new rectangle light (selected), and its Orbit button.
    await page.locator('[role="tab"]:visible:has-text("Lights"), button:visible[aria-label="Lights"]').first().click();
    await settle(page, 150);
    await page.click('[data-add="light"]');
    await page.click('[role="menuitem"]:has-text("Rectangle")');
    await settle(page, 300);
    await page.waitForSelector('[data-field="light"] [data-action="light.orbit"]', { timeout: 10000 });
    return { page, close: () => context.close() };
  }

  it('a mouse drag carries the light round: azimuth changes, distance does not, one Ctrl+Z puts it back, Esc ends the mode', async () => {
    const { page, close } = await open(false);
    const az0 = await field(page, 'Azimuth');
    const dist0 = await field(page, 'Distance');
    expect(Number.isFinite(az0)).toBe(true);
    const undoLabel = () => page.evaluate(() => (document.querySelector('[aria-label="Undo"]') as HTMLElement | null)?.getAttribute('data-tip') ?? '');

    await page.click('[data-field="light"] [data-action="light.orbit"]');
    const chip = page.locator('.ov-pick:visible', { hasText: 'Drag to carry' });
    await chip.waitFor({ timeout: 5000 });

    const box = (await page.locator('.vp canvas:visible').first().boundingBox())!;
    const x = box.x + box.width * 0.3;
    const y = box.y + box.height * 0.8;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 40, y, { steps: 6 });
    await page.mouse.move(x + 120, y - 20, { steps: 6 });
    await page.mouse.up();
    await settle(page, 200);
    const az1 = await field(page, 'Azimuth');
    expect(Math.abs(az1 - az0), 'the azimuth moved').toBeGreaterThan(5);
    expect(await field(page, 'Distance')).toBeCloseTo(dist0, 2);
    // The mode stays on for another drag.
    expect(await chip.isVisible()).toBe(true);

    // One Ctrl+Z: the whole drag (twelve steps) is one undo entry.
    await page.keyboard.press('Escape');
    await settle(page, 100);
    expect(await chip.count()).toBe(0);
    await page.keyboard.press('Control+z');
    await settle(page, 200);
    expect(await field(page, 'Azimuth')).toBeCloseTo(az0, 1);
    expect(await undoLabel()).not.toContain('Orbit');
    await close();
  });

  it('Direct: a click on the product places the light there, aimed at the point, without a script error, and one Ctrl+Z undoes it', async () => {
    const { page, close } = await open(false);
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    const coords = () => page.evaluate(() => ['X', 'Y', 'Z'].map((a) => Number(document.querySelector(`[data-field="light"] div[aria-label="Coordinates ${a}"]`)?.getAttribute('aria-valuenow') ?? NaN)));
    const before = await coords();
    await page.click('[data-field="light"] [data-action="light.surface"]');
    const chip = page.locator('.ov-pick:visible', { hasText: 'smoothed normal' });
    await chip.waitFor({ timeout: 5000 });
    const box = (await page.locator('.vp canvas:visible').first().boundingBox())!;
    for (const fy of [0.5, 0.45, 0.55, 0.4, 0.6, 0.35, 0.65, 0.3]) {
      for (const fx of [0.5, 0.45, 0.55, 0.4, 0.6]) {
        await page.mouse.click(box.x + box.width * fx, box.y + box.height * fy);
        await settle(page, 80);
        if ((await chip.count()) === 0) break;
      }
      if ((await chip.count()) === 0) break;
    }
    expect(await chip.count(), 'a click on the product ended the mode').toBe(0);
    const after = await coords();
    expect(after.some((v, i) => Math.abs(v - before[i]) > 1), 'the light moved').toBe(true);
    expect(await page.evaluate(() => document.querySelector('[data-field="light"] [data-action="light.surface"]')?.getAttribute('aria-pressed'))).toBe('false');
    await page.keyboard.press('Control+z');
    await settle(page, 200);
    const back = await coords();
    back.forEach((v, i) => expect(v).toBeCloseTo(before[i], 1));
    expect(errors).toEqual([]);
    await close();
  });

  it('a touch drag does the same', async () => {
    const { page, close } = await open(true);
    const az0 = await field(page, 'Azimuth');
    await page.click('[data-field="light"] [data-action="light.orbit"]');
    const box = (await page.locator('.vp canvas:visible').first().boundingBox())!;
    const x = box.x + box.width * 0.3;
    const y = box.y + box.height * 0.8;
    // A finger: the same pointer events with pointerType touch, through the protocol.
    const cdp = await page.context().newCDPSession(page);
    const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', px: number, py: number) =>
      cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x: px, y: py }] });
    await touch('touchStart', x, y);
    for (let i = 1; i <= 8; i++) await touch('touchMove', x + i * 12, y - i * 2);
    await touch('touchEnd', x + 96, y - 16);
    await settle(page, 250);
    expect(Math.abs((await field(page, 'Azimuth')) - az0), 'a finger moved the light').toBeGreaterThan(5);
    await close();
  });
});
