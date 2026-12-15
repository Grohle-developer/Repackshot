// The paint layers in the scene tree, in the real panel (headless Chromium, the example bottle, Fast mode): each layer the brush
// made is a row under its part, with its name and kind, an eye, selection that opens the brush on it, rename and a menu that
// reorders and deletes; hiding it is its *Shown* flag and takes the paint off the view and out of the engine's scene; every
// change is one step of the undo history. Skipped without Chromium (REPACKSHOT_CHROMIUM).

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

describe.skipIf(!executablePath)('the paint layers in the scene tree, in the example', { timeout: 300000 }, () => {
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

  const drag = async (page: Page, y: number) => {
    await page.mouse.move(590, y);
    await page.mouse.down();
    for (let i = 1; i <= 12; i++) await page.mouse.move(590 + i * 8, y + Math.sin(i / 3) * 5);
    await page.mouse.up();
    await settle(page, 200);
  };

  /** The Body with a Dust layer and a Rust layer, each with a stroke, the brush left. */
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
    for (const [effect, y] of [['Dust', 375], ['Rust', 395]] as const) {
      await page.locator('[data-brush-add-effect]').click();
      await page.locator('.floating .menu-item', { hasText: new RegExp(`^${effect}`) }).first().click();
      await settle(page, 300);
      await drag(page, y);
    }
    await page.locator('[data-brush-done]').click();
    await settle(page, 300);
    return { page, close: () => context.close() };
  }

  const rows = (page: Page) => page.locator('.tree-row[data-paint-layer]');
  const names = (page: Page) => rows(page).locator('.tree-name').allTextContents();
  const layersOf = (page: Page) =>
    page.evaluate(() => {
      const st = (window as never as { __repackshot: { store: { get: () => { paint: Record<string, { layers: { id: string; name: string | null; visible: boolean }[] }> } } } }).__repackshot.store.get();
      return Object.values(st.paint)[0].layers.map((l) => ({ id: l.id, name: l.name, visible: l.visible }));
    });

  it('each layer is a row under its part with its name and kind, the last one made on top; the part has a twisty for them', async () => {
    const { page, close } = await ready();
    try {
      expect(await rows(page).count()).toBe(2);
      expect(await names(page)).toEqual(['Rust', 'Dust']);
      const body = page.locator('.tree-row[data-id]', { hasText: /^Body/ }).first();
      const bodyLevel = Number(await body.getAttribute('aria-level'));
      expect(Number(await rows(page).first().getAttribute('aria-level'))).toBe(bodyLevel + 1);
      expect(await rows(page).first().locator('.tree-mat').textContent()).toMatch(/Paint effect/);
      expect(await body.locator('.tree-twisty svg').count()).toBe(1);
      // Folding the part folds its layers away.
      await body.locator('.tree-twisty').click();
      expect(await rows(page).count()).toBe(0);
      await body.locator('.tree-twisty').click();
      expect(await rows(page).count()).toBe(2);
      // No layer row is a selectable part: it does not take the part's place in the selection.
      expect(await rows(page).first().getAttribute('data-id')).toBeNull();
    } finally {
      await close();
    }
  });

  it('the eye hides a layer in the view and in the engine\'s scene, as it does any row, and undo brings it back', async () => {
    const { page, close } = await ready();
    try {
      const dust = rows(page).filter({ hasText: 'Dust' });
      const before = await layersOf(page);
      expect(before.every((l) => l.visible)).toBe(true);
      const count = () =>
        page.evaluate(async () => {
          const load = new Function('p', 'return import(p)') as (p: string) => Promise<any>;
          const rs = (window as never as { __repackshot: { store: { get: () => unknown }; preview: () => { paintOverlays?: { meshes: () => { visible: boolean }[] } } } }).__repackshot;
          const graph = await load('/src/core/paint-graph.ts');
          const st = rs.store.get() as { scene: { nodes: Record<string, { material: string }> } };
          const drawn = graph.paintedState(st) as typeof st;
          // What the engine reads: the painted copy of the material has one mask image node a layer drawn.
          const mat = Object.values(drawn.scene.nodes).find((n) => n.material?.includes('~p'))?.material;
          const m = mat ? (drawn as unknown as { materials: Record<string, { graph: { nodes: { type: string }[] } }> }).materials[mat] : undefined;
          const masks = m ? m.graph.nodes.filter((n) => n.type === 'IMAGE').length : 0;
          // What the Fast view draws, when it draws overlays.
          const overlays = rs.preview().paintOverlays?.meshes().filter((o) => o.visible).length;
          return { masks, overlays };
        });
      expect((await count()).masks).toBe(2);
      await dust.locator('.tree-actions button').first().click();
      await settle(page, 400);
      expect((await layersOf(page)).map((l) => l.visible)).toEqual([false, true]);
      expect(await undoTip(page)).toMatch(/Hide a paint layer of Body/);
      expect(await dust.getAttribute('class')).toMatch(/is-hidden/);
      const hidden = await count();
      expect(hidden.masks).toBe(1);
      if (hidden.overlays !== undefined) expect(hidden.overlays).toBe(1);
      // Hide the other: nothing is painted at all.
      await rows(page).filter({ hasText: 'Rust' }).locator('.tree-actions button').first().click();
      await settle(page, 300);
      expect((await count()).masks).toBe(0);
      // Undo twice: both back.
      await page.locator('header [aria-label="Undo"]').first().click();
      await page.locator('header [aria-label="Undo"]').first().click();
      await settle(page, 300);
      expect((await layersOf(page)).every((l) => l.visible)).toBe(true);
      expect((await count()).masks).toBe(2);
    } finally {
      await close();
    }
  });

  it('a click on a row opens the brush on that layer; double click renames it; the menu reorders and deletes it', async () => {
    const { page, close } = await ready();
    try {
      const ids = (await layersOf(page)).map((l) => l.id);
      // Dust is the first made, the bottom of the stack.
      await rows(page).filter({ hasText: 'Dust' }).click();
      await page.waitForSelector('[data-brush-bar]:not([hidden])', { timeout: 10000 });
      expect(await page.locator('[data-brush-layer]').inputValue()).toBe(ids[0]);
      expect(await rows(page).filter({ hasText: 'Dust' }).getAttribute('class')).toMatch(/is-selected/);
      await rows(page).filter({ hasText: 'Rust' }).click();
      expect(await page.locator('[data-brush-layer]').inputValue()).toBe(ids[1]);
      expect(await rows(page).filter({ hasText: 'Dust' }).getAttribute('class')).not.toMatch(/is-selected/);

      // Rename: a double click opens a field, Enter keeps the name, and the dock follows.
      await rows(page).filter({ hasText: 'Rust' }).dblclick();
      const field = rows(page).locator('input');
      await field.fill('Old gate');
      await field.press('Enter');
      await settle(page, 300);
      expect(await names(page)).toEqual(['Old gate', 'Dust']);
      expect(await undoTip(page)).toMatch(/Rename a paint layer of Body/);
      expect((await layersOf(page)).map((l) => l.name)).toEqual([null, 'Old gate']);

      // Move it down (to the bottom of the stack): the tree lists it under Dust now.
      await rows(page).filter({ hasText: 'Old gate' }).click({ button: 'right' });
      await page.locator('.floating .menu-item', { hasText: /^Move down/ }).click();
      await settle(page, 300);
      expect(await names(page)).toEqual(['Dust', 'Old gate']);
      expect(await undoTip(page)).toMatch(/Move a paint layer of Body/);
      expect((await layersOf(page)).map((l) => l.id)).toEqual([ids[1], ids[0]]);
      await page.locator('header [aria-label="Undo"]').first().click();
      await settle(page, 300);
      expect(await names(page)).toEqual(['Old gate', 'Dust']);

      // Delete from the menu: one undo step brings it back.
      await rows(page).filter({ hasText: 'Dust' }).click({ button: 'right' });
      await page.locator('.floating .menu-item', { hasText: /^Delete layer/ }).click();
      await settle(page, 300);
      expect(await names(page)).toEqual(['Old gate']);
      await page.locator('header [aria-label="Undo"]').first().click();
      await settle(page, 300);
      expect(await names(page)).toEqual(['Old gate', 'Dust']);
    } finally {
      await close();
    }
  });

  it('in Spanish the rows and their menu are in Spanish', async () => {
    const { page, close } = await ready();
    try {
      await page.goto(`${url}?lang=es&mode=fast&example=1&tour=0`, { waitUntil: 'load', timeout: 60000 });
      await page.waitForSelector('#app[data-ready="1"]', { timeout: 120000 });
      // A fresh page has no paint: make a layer through the store and read the row.
      await page.evaluate(async () => {
        const load = new Function('p', 'return import(p)') as (p: string) => Promise<any>;
        const rs = (window as never as { __repackshot: { store: { get: () => { scene: { nodes: Record<string, { kind: string; mesh?: unknown; name: string }> } }; dispatch: (a: object) => void } } }).__repackshot;
        const paint = await load('/src/core/paint.ts');
        const st = rs.store.get();
        const part = Object.entries(st.scene.nodes).find(([, n]) => n.kind === 'PART' && !!n.mesh)![0];
        rs.store.dispatch({ type: 'paint/addLayer', part, layer: paint.newLayer('pl1', { effect: 'rust' }), label: { en: 'x', es: 'x' } });
      });
      await settle(page, 300);
      expect(await rows(page).count()).toBe(1);
      expect(await rows(page).first().locator('.tree-mat').textContent()).toMatch(/Efecto de pintura/);
      await rows(page).first().click({ button: 'right' });
      expect(await page.locator('.floating .menu-item', { hasText: /^Pintar en esta capa/ }).count()).toBe(1);
    } finally {
      await close();
    }
  });
});
