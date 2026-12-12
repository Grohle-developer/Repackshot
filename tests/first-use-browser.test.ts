// A first-use guide in the real interface (headless Chromium, the app itself through Vite): the Physics guide opens the
// first time the Physics workspace is entered, steps through its six steps with the keyboard and the buttons, rings the
// real controls, does not show again (not in the same session, not after a reload), is suppressed by ?tour=0, can be
// skipped with Escape, can be turned off for good, and is replayed from Help. Skipped without Chromium
// (REPACKSHOT_CHROMIUM, /opt/pw-browsers); it needs no rt.wasm.
//
// Mutations it was checked to fail on (rule 3): the seen state not written (it shows again after the reload), ?tour=0
// ignored (the guide shows), Escape not handled (the overlay stays).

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
const OVERLAY = '.tour.fug';

describe.skipIf(!executablePath)('first-use guides: the Physics guide, in a browser', { timeout: 600000 }, () => {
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

  const settle = (page: Page, ms = 120) => page.evaluate((wait) => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, wait)))), ms);

  /** A person who has done the guided tour (it would be on screen at a first start, and the guides wait for it). */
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
    await page.goto(`${url}?lang=en&mode=fast&${query}`, { waitUntil: 'load', timeout: 60000 });
    await page.waitForSelector('#app[data-ready="1"]', { timeout: 120000 });
    await settle(page, 300);
    return page;
  }

  const overlay = (page: Page) =>
    page.evaluate((sel) => {
      const el = document.querySelector(sel) as HTMLElement | null;
      if (!el) return null;
      const title = el.querySelector('.tour-title')?.textContent ?? '';
      const count = el.querySelector('.tour-count')?.textContent ?? '';
      const spot = el.querySelector('.tour-spot') as HTMLElement;
      const card = el.querySelector('.tour-card') as HTMLElement;
      const ring = el.dataset.target ?? '';
      return {
        guide: el.dataset.guideOverlay ?? '',
        step: el.dataset.step ?? '',
        title,
        count,
        ring,
        ringShown: getComputedStyle(spot).display !== 'none' && spot.getBoundingClientRect().width > 4,
        cardInside: card.getBoundingClientRect().left >= 0 && card.getBoundingClientRect().right <= window.innerWidth && card.getBoundingClientRect().top >= 0 && card.getBoundingClientRect().bottom <= window.innerHeight,
        live: card.getAttribute('aria-live'),
        modal: el.getAttribute('aria-modal'),
        focus: (document.activeElement as HTMLElement | null)?.getAttribute('data-guide-next') !== null,
        transition: getComputedStyle(spot).transitionDuration,
      };
    }, OVERLAY);

  const goPhysics = async (page: Page) => {
    await page.click('[data-workspace="physics"]');
    await settle(page, 200);
  };

  it('opens on the first visit, rings the real controls step by step, and does not come back', async () => {
    // Reduced motion: the ring does not animate.
    const context = await browser.newContext({ viewport: { width: 1600, height: 1000 }, reducedMotion: 'reduce' });
    const page = await open(context, 'tour=auto');
    expect(await overlay(page), 'nothing on the Render workspace').toBeNull();
    await goPhysics(page);
    await page.waitForSelector(OVERLAY, { timeout: 5000 });
    await settle(page, 300);

    const seen: string[] = [];
    const rings: string[] = [];
    for (let i = 0; i < 6; i++) {
      const o = await overlay(page);
      expect(o, `step ${i + 1}`).not.toBeNull();
      expect(o!.guide).toBe('physics');
      expect(o!.count).toBe(`${i + 1} of 6`);
      expect(o!.modal).toBe('true');
      expect(o!.live).toBe('polite');
      expect(o!.focus, 'the focus is on Next, so a screen reader reads the step').toBe(true);
      expect(o!.cardInside).toBe(true);
      expect(o!.ringShown, `${o!.step}: the real control is rung`).toBe(true);
      expect(o!.transition).toBe('0s');
      seen.push(o!.step);
      rings.push(o!.ring);
      if (i === 0) {
        expect(o!.title).toBe('Start the simulation');
        // The ring is on the transport bar, not on something else.
        const box = await page.evaluate(() => {
          const spot = document.querySelector('.tour.fug .tour-spot') as HTMLElement;
          const bar = document.querySelector('[data-guide="phys-transport"]') as HTMLElement;
          const a = spot.getBoundingClientRect();
          const b = bar.getBoundingClientRect();
          return { dx: Math.abs(a.left + 4 - b.left), dy: Math.abs(a.top + 4 - b.top) };
        });
        expect(box.dx).toBeLessThan(12);
        expect(box.dy).toBeLessThan(12);
      }
      // Right arrow moves on for the first steps; the button does the last ones.
      if (i < 3) await page.keyboard.press('ArrowRight');
      else if (i < 5) await page.click('[data-guide-next]');
      await settle(page, 200);
    }
    expect(seen).toEqual(['transport', 'status', 'panel', 'actions', 'table', 'recording']);
    expect(rings).toEqual(['phys-transport', 'phys-status', 'inspector', 'phys-actions', 'phys-table', 'phys-recording']);
    // The last step says Done.
    expect(await page.textContent('[data-guide-next]')).toBe('Done');
    // Back works from here.
    await page.keyboard.press('ArrowLeft');
    await settle(page, 150);
    expect((await overlay(page))!.step).toBe('table');
    await page.keyboard.press('ArrowRight');
    await settle(page, 150);
    await page.click('[data-guide-next]');
    await settle(page, 200);
    expect(await overlay(page), 'Done closes it').toBeNull();

    // Not again in the session...
    await page.click('[data-workspace="render"]');
    await goPhysics(page);
    expect(await overlay(page)).toBeNull();
    // ...and not after a reload: the seen state is in the settings document.
    const stored = await page.evaluate(() => localStorage.getItem('repackshot.settings'));
    expect(stored).toContain('"guidesSeen":["physics"]');
    await page.reload({ waitUntil: 'load' });
    await page.waitForSelector('#app[data-ready="1"]', { timeout: 120000 });
    await settle(page, 300);
    await goPhysics(page);
    expect(await overlay(page), 'does not show again after a reload').toBeNull();
    await context.close();
  });

  it('is quiet under ?tour=0 and under automation without ?tour=auto', async () => {
    const context = await browser.newContext({ viewport: { width: 1600, height: 1000 } });
    for (const q of ['tour=0', '']) {
      const page = await open(context, q);
      await goPhysics(page);
      await page.click('[data-workspace="video"]');
      await settle(page, 200);
      expect(await overlay(page), `?${q}`).toBeNull();
      await page.close();
    }
    await context.close();
  });

  it('Escape skips it, and counts as seen', async () => {
    const context = await browser.newContext({ viewport: { width: 1600, height: 1000 } });
    const page = await open(context, 'tour=auto');
    await page.click('[data-workspace="queue"]');
    await page.waitForSelector(OVERLAY, { timeout: 5000 });
    expect((await overlay(page))!.guide).toBe('queue');
    await page.keyboard.press('Escape');
    await settle(page, 200);
    expect(await overlay(page)).toBeNull();
    await page.click('[data-workspace="render"]');
    await page.click('[data-workspace="queue"]');
    await settle(page, 200);
    expect(await overlay(page)).toBeNull();
    await context.close();
  });

  it('Don’t show guides again turns them all off; Help ▸ Feature guides replays one, and shows them all again', async () => {
    const context = await browser.newContext({ viewport: { width: 1600, height: 1000 } });
    const page = await open(context, 'tour=auto');
    await page.click('[data-workspace="animation"]');
    await page.waitForSelector(OVERLAY, { timeout: 5000 });
    expect((await overlay(page))!.guide).toBe('animation');
    await page.click('[data-guide-never]');
    await settle(page, 200);
    expect(await overlay(page)).toBeNull();
    await page.click('[data-workspace="video"]');
    await settle(page, 300);
    expect(await overlay(page), 'the other features stay quiet').toBeNull();

    // Replay Physics from the Help menu: it works with the guides off.
    await page.click('[data-guide="app-menu"]');
    await page.click('[role="menuitem"]:has-text("Help")');
    await page.click('[role="menuitem"]:has-text("Feature guides")');
    await page.click('[role="menuitem"]:has-text("Physics workspace")');
    await page.waitForSelector(OVERLAY, { timeout: 5000 });
    const o = await overlay(page);
    expect(o!.guide).toBe('physics');
    expect(await page.getAttribute('#app > .app', 'data-workspace')).toBe('physics');
    await page.keyboard.press('Escape');
    await settle(page, 200);

    // Show all guides again: the guides are back, and Video explains itself on the next visit.
    await page.click('[data-guide="app-menu"]');
    await page.click('[role="menuitem"]:has-text("Help")');
    await page.click('[role="menuitem"]:has-text("Feature guides")');
    await page.click('[role="menuitem"]:has-text("Show all guides again")');
    await settle(page, 200);
    await page.click('[data-workspace="render"]');
    await page.click('[data-workspace="video"]');
    await page.waitForSelector(OVERLAY, { timeout: 5000 });
    expect((await overlay(page))!.guide).toBe('video');
    await context.close();
  });

  it('in Spanish, and on a small layout where a control is folded the step still shows', async () => {
    const context = await browser.newContext({ viewport: { width: 760, height: 900 } });
    await afterTheTour(context);
    const page = await context.newPage();
    await page.goto(`${url}?lang=es&mode=fast&tour=auto`, { waitUntil: 'load', timeout: 60000 });
    await page.waitForSelector('#app[data-ready="1"]', { timeout: 120000 });
    await settle(page, 300);
    await page.click('[data-workspace="physics"]');
    await page.waitForSelector(OVERLAY, { timeout: 5000 });
    expect((await overlay(page))!.title).toBe('Inicia la simulación');
    // Every step is reached with the keyboard and none breaks the page: a missing control is shown in the middle.
    for (let i = 0; i < 5; i++) {
      await page.keyboard.press('ArrowRight');
      await settle(page, 900);
      const o = await overlay(page);
      expect(o, `step ${i + 2}`).not.toBeNull();
      expect(o!.cardInside, `step ${i + 2}`).toBe(true);
    }
    await page.keyboard.press('Escape');
    await settle(page, 200);
    expect(await overlay(page)).toBeNull();
    await context.close();
  });
});
