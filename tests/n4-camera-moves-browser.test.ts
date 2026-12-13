// The camera moves library in the real interface (headless Chromium, the app itself through Vite): the Animation workspace
// has the library; choosing the Arc rise and pressing Add puts its bars on the timeline; one Ctrl+Z takes them away; a
// handheld bar can be added over it. Skipped without Chromium (REPACKSHOT_CHROMIUM, /opt/pw-browsers); it needs no rt.wasm.
// With REPACKSHOT_SHOT=<path> it also leaves a picture of the library there (docs/ui/camera-moves.png).
//
// Mutations it was checked to fail on (rule 3): the section not mounted in the animator (no cards); Add not wired (no bars).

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

describe.skipIf(!executablePath)('the camera moves library, in a browser', { timeout: 600000 }, () => {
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

  it('Arc rise adds its bars to the timeline at the playhead; one Ctrl+Z takes them away; a handheld goes over them', async () => {
    const context = await browser.newContext({ viewport: { width: 1500, height: process.env.REPACKSHOT_SHOT ? 1500 : 1000 } });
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
    await page.click('[data-workspace="animation"]');
    await settle(page, 400);

    // The library is a section of the animator, folded until it is opened.
    await page.waitForSelector('[data-section="camera-moves"]', { timeout: 5000 });
    await page.click('[data-section="camera-moves"] .section-head');
    await page.waitForSelector('[data-move="arc_rise"]', { state: 'visible', timeout: 5000 });
    expect(await page.locator('[data-move]').count()).toBeGreaterThanOrEqual(14);
    expect(await page.locator('.tl-bar').count()).toBe(0);

    await page.click('[data-move="arc_rise"]');
    expect(await page.getAttribute('[data-move="arc_rise"]', 'aria-pressed')).toBe('true');
    const shot = process.env.REPACKSHOT_SHOT;
    if (shot) {
      await page.mouse.move(5, 5);
      await settle(page, 300);
      await page.locator('[data-section="camera-moves"]').screenshot({ path: shot });
    }
    await page.click('[data-action="moves.add"]');
    await page.waitForSelector('.tl-bar', { timeout: 5000 });
    expect(await page.locator('.tl-bar').count()).toBe(2);
    const bars = (await page.locator('.tl-bar').allTextContents()).join(' ');
    expect(bars).toMatch(/orbit/i);

    // A handheld bar over one of them (the move left both selected: Ctrl+click takes one out, so the other shows its properties).
    await page.locator('.tl-bar').first().click({ modifiers: ['Control'] });
    await settle(page, 300);
    await page.click('[data-action="moves.handheldOver"]');
    await page.waitForFunction(() => document.querySelectorAll('.tl-bar').length === 3, undefined, { timeout: 5000 });
    expect(await page.locator('[data-field="moves.intensity"]').count()).toBe(1);

    // Ctrl+Z, twice: the handheld, then the move (both bars at once).
    await page.locator('.tl-bar').first().focus();
    await page.keyboard.press('Control+z');
    await settle(page, 200);
    expect(await page.locator('.tl-bar').count()).toBe(2);
    await page.keyboard.press('Control+z');
    await settle(page, 200);
    expect(await page.locator('.tl-bar').count()).toBe(0);
    await context.close();
  });
});
