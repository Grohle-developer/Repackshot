// Presentation mode in the real interface (headless Chromium, the app itself through Vite): Shift P enters, nothing that edits
// is on screen, a variant is chosen from the strip, Esc leaves, and the project is as it was: not dirty, the same undo
// entry, the same variant on the scene. The first-use guide of the mode starts the first time and Esc ends it before it
// ends the presentation. Skipped without Chromium (REPACKSHOT_CHROMIUM, /opt/pw-browsers); it needs no rt.wasm.
//
// Mutations it was checked to fail on (rule 3): the sandbox not opened (the variant chosen inside is the project's after
// Esc and the undo entry changes), the chrome not hidden (the view bar shows).

import { existsSync, readdirSync } from 'node:fs';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright-core';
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

describe.skipIf(!executablePath)('presentation mode, in a browser', { timeout: 600000 }, () => {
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

  const afterTheTour = (context: BrowserContext) =>
    context.addInitScript(() => {
      try {
        if (!localStorage.getItem('repackshot.settings')) localStorage.setItem('repackshot.settings', JSON.stringify({ schema: 1, settings: {}, layout: { tourSeen: true } }));
      } catch {
        // No storage: nothing to seed.
      }
    });

  async function open(context: BrowserContext, query: string): Promise<Page> {
    await afterTheTour(context);
    const page = await context.newPage();
    await page.goto(`${url}?lang=en&mode=fast&example=1&${query}`, { waitUntil: 'load', timeout: 60000 });
    await page.waitForSelector('#app[data-ready="1"]', { timeout: 120000 });
    await page.waitForSelector('[data-id]', { timeout: 60000 });
    await settle(page, 300);
    return page;
  }

  /** What the person can see of the project's state in the header. */
  const header = (page: Page) =>
    page.evaluate(() => {
      const dot = document.querySelector('.project-name .dirty') as HTMLElement | null;
      const undo = document.querySelector('[aria-label="Undo"]') as HTMLButtonElement | null;
      return { dirty: !!dot && dot.style.display !== 'none', undo: undo?.getAttribute('data-tip') ?? '', undoDisabled: undo?.disabled ?? null };
    });

  const visible = (page: Page, selector: string) =>
    page.evaluate((sel) => {
      const el = document.querySelector(sel) as HTMLElement | null;
      if (!el) return false;
      const r = el.getBoundingClientRect();
      return getComputedStyle(el).display !== 'none' && r.width > 0 && r.height > 0;
    }, selector);

  /** Two variants through the interface: the example as it comes, and with its first part hidden. */
  async function twoVariants(page: Page) {
    await page.getByRole('tab', { name: 'Variants' }).click();
    for (const name of ['Shown', 'Hidden']) {
      if (name === 'Hidden') {
        await page.getByRole('tab', { name: 'Parts' }).click();
        await page.locator('[data-id]').first().click();
        await page.keyboard.press('h');
        await page.getByRole('tab', { name: 'Variants' }).click();
      }
      await page.click('[data-action="variants.save"]');
      await page.keyboard.type(name);
      await page.keyboard.press('Enter');
      await settle(page, 300);
    }
    await page.waitForSelector('[data-variant]', { timeout: 10000 });
  }

  it('shows the product alone, applies a variant from the strip, and leaves the project exactly as it was', async () => {
    const context = await browser.newContext({ viewport: { width: 1400, height: 900 } });
    const page = await open(context, 'tour=0');
    await twoVariants(page);
    // Save the state as clean? The project is unsaved in the example: dirty stays dirty, which is also a case.
    const shownVariant = () => page.locator('[data-variant][data-shown="true"] .list-main div').first().textContent();
    const before = { header: await header(page), shown: await shownVariant() };
    expect(before.shown).toBe('Hidden');

    await page.keyboard.press('Shift+P');
    await page.waitForSelector('.pres', { timeout: 5000 });
    await settle(page, 300);
    expect(await page.evaluate(() => document.querySelector('.app')!.hasAttribute('data-presenting'))).toBe(true);
    // Nothing that edits: no header, no panels, no view bar, no meter, no frame edge.
    for (const sel of ['.hdr', 'header', '.side-left', '.side-right', '.ov-tl', '.ov-tr', '.ov-bl', '.ov-br', '.status', '.frame-edge']) expect(await visible(page, sel), sel).toBe(false);
    // The product fills the screen.
    const box = await page.evaluate(() => {
      const r = (document.querySelector('.vp') as HTMLElement).getBoundingClientRect();
      return { w: r.width, h: r.height, iw: window.innerWidth, ih: window.innerHeight };
    });
    expect(box.w).toBe(box.iw);
    expect(box.h).toBe(box.ih);
    expect(await visible(page, '.pres-exit')).toBe(true);
    expect(await visible(page, '[data-strip="variants"]')).toBe(true);
    expect(await page.locator('.pres-chip[data-variant]').count()).toBe(2);

    // Choose the other variant: the strip follows, and the editor's own list (hidden) is untouched until it leaves.
    await page.locator('.pres-chip[data-variant]', { hasText: 'Shown' }).click();
    await settle(page, 200);
    expect(await page.locator('.pres-chip[data-variant]', { hasText: 'Shown' }).getAttribute('aria-pressed')).toBe('true');
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowRight');
    await settle(page, 200);

    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('.pres'), undefined, { timeout: 5000 });
    await settle(page, 200);
    expect(await page.evaluate(() => document.querySelector('.app')!.hasAttribute('data-presenting'))).toBe(false);
    expect(await visible(page, '.ov-tl')).toBe(true);
    expect(await visible(page, '.side-left')).toBe(true);
    // As it was: dirty or not as before, the same last undo entry, the same variant on the scene.
    expect(await header(page)).toEqual(before.header);
    expect(await shownVariant()).toBe(before.shown);
    await context.close();
  });

  it('is entered from the application menu, left by the Exit button, and its guide starts first and ends before the mode', async () => {
    const context = await browser.newContext({ viewport: { width: 1400, height: 900 } });
    const page = await open(context, 'tour=auto');
    const before = await header(page);
    await page.click('.brand-btn');
    await page.getByRole('menuitem', { name: /Full screen presentation/ }).click();
    await page.waitForSelector('.pres', { timeout: 5000 });
    // The first-use guide of the mode: three steps ringing the real controls.
    await page.waitForSelector('.tour.fug[data-guide-overlay="presentation"]', { timeout: 5000 });
    await settle(page, 300);
    expect(await page.locator('.tour.fug .tour-count').textContent()).toMatch(/^1 of [23]$/);
    // Escape ends the guide and leaves the mode on screen.
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('.tour.fug'), undefined, { timeout: 5000 });
    expect(await page.locator('.pres').count()).toBe(1);
    // Exit button.
    await page.click('.pres-exit');
    await page.waitForFunction(() => !document.querySelector('.pres'), undefined, { timeout: 5000 });
    expect(await header(page)).toEqual(before);
    await context.close();
  });
});
