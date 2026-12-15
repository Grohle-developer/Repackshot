// The interface at the sizes of real screens, in a browser (headless Chromium, the page of the app itself through Vite):
// phones in landscape, small tablets and Android tablets (landscape and portrait), laptops and desktops. At each size,
// in both languages, the chrome must not collapse onto itself (the owner's Android tablet showed the viewport toolbar
// running under the camera chip, the scene tabs cut off and the inspector's level selector clipped):
//   - the boxes of the top bar's groups, of the viewport's overlays (toolbar, camera chip, meter card, axes card), of the
//     panel heads (tabs against the collapse button) and of the status bar's groups do not overlap one another;
//   - no control is clipped: every button of a tab strip, a segmented control, the top bar, the viewport toolbar and the
//     status bar is inside the box that clips it, or that box scrolls to it (a strip whose own scroll reaches it);
//   - the label of a control that is cut shorter ends in an ellipsis and has a tooltip (data-tip, title or aria-label);
//   - the current tab of a strip is always in view;
//   - with the brush on (E7c) its controls sit beside the canvas, never over it, every one is reachable (they scroll inside
//     their dock), they are a finger wide (40 px) on a touch screen, and the canvas keeps room for the part (the owner's
//     tablet showed the brush's toolbar covering the part being painted).
// Skipped without Chromium (REPACKSHOT_CHROMIUM, /opt/pw-browsers, the Playwright cache). Set
// REPACKSHOT_RESPONSIVE_SHOTS=<dir> to also leave a screenshot per size and language there.

import { existsSync, mkdirSync, readdirSync } from 'node:fs';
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

interface Size {
  name: string;
  w: number;
  h: number;
  dpr: number;
  /** A touch screen (the Android tablet app's WebView): fingers, not a mouse. */
  touch?: boolean;
}

/** CSS pixels (what window.innerWidth says), by device class. */
const SIZES: Size[] = [
  { name: 'small tablet', w: 1000, h: 668, dpr: 2, touch: true },
  { name: 'small tablet 1024x600', w: 1024, h: 600, dpr: 1, touch: true },
  { name: 'Android tablet at 1.7', w: 1180, h: 790, dpr: 1.7, touch: true },
  { name: 'tablet 1180x820', w: 1180, h: 820, dpr: 2, touch: true },
  { name: 'tablet 1280x800', w: 1280, h: 800, dpr: 1, touch: true },
  { name: 'portrait tablet 800x1280', w: 800, h: 1280, dpr: 1, touch: true },
  { name: 'portrait tablet 768x1024', w: 768, h: 1024, dpr: 1, touch: true },
  { name: 'laptop 1366x768', w: 1366, h: 768, dpr: 1 },
  { name: 'laptop 1440x900', w: 1440, h: 900, dpr: 1 },
  { name: 'desktop 1920x1080', w: 1920, h: 1080, dpr: 1 },
  { name: 'desktop 2560x1440', w: 2560, h: 1440, dpr: 1 },
  { name: 'phone landscape 900x420', w: 900, h: 420, dpr: 2, touch: true },
];

interface Box {
  name: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

/** What the page reports about itself: the boxes to compare and the controls that are cut (run inside the page). */
function audit(): { boxes: Box[]; groups: { name: string; boxes: Box[] }[]; clipped: string[]; cut: string[]; tabs: string[]; off: string[]; small: string[] } {
  const rectOf = (name: string, el: Element): Box | null => {
    const cs = getComputedStyle(el);
    const r = el.getBoundingClientRect();
    if (cs.display === 'none' || cs.visibility === 'hidden' || r.width === 0 || r.height === 0) return null;
    // What shows: the box clipped by every ancestor that clips (a control scrolled out of its strip is not on the screen).
    let [l, t, rt, b] = [r.left, r.top, r.right, r.bottom];
    for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
      const pcs = getComputedStyle(p);
      if (pcs.overflowX === 'visible' && pcs.overflowY === 'visible') continue;
      const pr = p.getBoundingClientRect();
      [l, t, rt, b] = [Math.max(l, pr.left), Math.max(t, pr.top), Math.min(rt, pr.right), Math.min(b, pr.bottom)];
    }
    if (rt - l <= 0 || b - t <= 0) return null;
    return { name, x: l, y: t, w: rt - l, h: b - t };
  };
  const named = (el: Element) => ((el.getAttribute('aria-label') || el.textContent || el.className || el.tagName) as string).trim().replace(/\s+/g, ' ').slice(0, 28);
  const boxes: Box[] = [];
  const add = (name: string, sel: string, root: ParentNode = document) => {
    root.querySelectorAll(sel).forEach((el, i) => {
      const b = rectOf(`${name}${i ? ` #${i + 1}` : ''}`, el);
      if (b) boxes.push(b);
    });
  };
  // Boxes that must not overlap: the viewport's overlays, one against the others.
  add('toolbar', '.ov-tl');
  add('camera chip', '.ov-tr');
  add('meter card', '.ov-bl');
  add('axes card', '.ov-br');
  // The brush mode's chip (E7c) is under the toolbar row, not over it.
  add('brush chip', '.ov-brush-chip');

  const groups: { name: string; boxes: Box[] }[] = [];
  const kids = (name: string, root: Element | null, sel = ':scope > *') => {
    if (!root) return;
    const list: Box[] = [];
    root.querySelectorAll(sel).forEach((el) => {
      const b = rectOf(named(el), el);
      if (b) list.push(b);
    });
    groups.push({ name, boxes: list });
  };
  // The controls themselves, not their groups (a group squeezed to nothing still shows its controls past its box).
  kids('top bar controls', document.querySelector('.hdr'), 'button, .hdr-sep, .mode-reason, .project-name, .hdr-left > *');
  kids('top bar groups', document.querySelector('.hdr'));
  kids('workspace tabs', document.querySelector('.ws-tabs, .hdr [role=tablist]'), 'button');
  kids('left head', document.querySelector('.side-left .side-head'));
  kids('right head', document.querySelector('.side-right .side-head'));
  kids('status bar', document.querySelector('.status'));
  kids('scene tabs', document.querySelector('.side-left .tabs'), 'button');
  kids('inspector levels', document.querySelector('.side-right [data-guide="levels"]'), 'button');
  const top = document.querySelector('.ov-top');
  if (top) kids('viewport top row', top);
  const bottom = document.querySelector('.ov-bottom');
  if (bottom) kids('viewport bottom row', bottom);

  // Clipping. The box that clips a control is its nearest ancestor with overflow other than visible; the control must be
  // inside it, or that ancestor must scroll (then a scroll reaches it).
  const clipped: string[] = [];
  const cut: string[] = [];
  const off: string[] = [];
  const small: string[] = [];
  const coarse = matchMedia('(pointer: coarse)').matches;
  const controls = document.querySelectorAll(
    '.hdr button, .ov-tl button, .ov-tr button, .ov-bl button, .ov-br button, .ov-text-btn, .side-left .tab, .side-left .side-head button, .side-right .side-head button, .side-right [data-guide="levels"] button, .status button, .status span, .status .btn-link',
  );
  const insideWindow = (b: DOMRect) => b.left >= -0.5 && b.top >= -0.5 && b.right <= window.innerWidth + 0.5 && b.bottom <= window.innerHeight + 0.5;
  controls.forEach((el) => {
    const cs = getComputedStyle(el);
    const r = el.getBoundingClientRect();
    if (cs.display === 'none' || cs.visibility === 'hidden' || r.width === 0 || r.height === 0) return;
    if (el.closest('[hidden], [aria-hidden="true"]')) return;
    // On a touch screen the controls of the chrome are about a finger wide (40 px).
    if (coarse && r.height < 39 && el.matches('.hdr button, .ov button, .side-left .tab, .side-left .side-head button, .side-right .side-head button, .side-right [data-guide="levels"] button')) {
      small.push(`${named(el)} is ${Math.round(r.height)} px high on a touch screen`);
    }
    let reachable = false;
    for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
      const pcs = getComputedStyle(p);
      const clips = pcs.overflowX !== 'visible' || pcs.overflowY !== 'visible';
      if (!clips) continue;
      const pr = p.getBoundingClientRect();
      const scrollsX = (pcs.overflowX === 'auto' || pcs.overflowX === 'scroll') && p.scrollWidth > p.clientWidth + 1;
      const scrollsY = (pcs.overflowY === 'auto' || pcs.overflowY === 'scroll') && p.scrollHeight > p.clientHeight + 1;
      const hidX = r.left < pr.left - 1 || r.right > pr.right + 1;
      const hidY = r.top < pr.top - 1 || r.bottom > pr.bottom + 1;
      if ((hidX && !scrollsX) || (hidY && !scrollsY)) clipped.push(`${named(el)} is cut by ${p.className || p.tagName}`);
      if ((hidX && scrollsX) || (hidY && scrollsY)) reachable = true;
      break;
    }
    // Outside the window altogether, with no scroll of its own box that brings it back.
    if (!insideWindow(r) && !reachable) off.push(`${named(el)} is outside the window`);
    // A label wider than its own box: it must end in an ellipsis and carry a tooltip.
    if ((el as HTMLElement).scrollWidth > (el as HTMLElement).clientWidth + 1 && cs.overflowX !== 'visible') {
      const tip = el.getAttribute('data-tip') || el.getAttribute('title') || el.getAttribute('aria-label');
      if (cs.textOverflow !== 'ellipsis' || !tip) cut.push(`${named(el)} is cut without an ellipsis and a tooltip`);
    }
  });

  // The current tab of each strip is in view (not hidden by its scroll).
  const tabs: string[] = [];
  document.querySelectorAll('[role=tablist]').forEach((list) => {
    const cur = list.querySelector('[role=tab][aria-selected=true]');
    const lr = list.getBoundingClientRect();
    if (!cur || lr.width === 0) return;
    const cr = cur.getBoundingClientRect();
    if (cr.left < lr.left - 1 || cr.right > lr.right + 1) tabs.push(`the current tab "${named(cur)}" is out of view in ${list.className}`);
  });
  return { boxes, groups, clipped, cut, tabs, off, small };
}

/** The brush's controls against the canvas (run inside the page, with the brush on). */
function auditBrush(): { dock: Box | null; canvas: Box | null; covered: number; unreachable: string[]; small: string[] } {
  const dock = document.querySelector('[data-brush-bar]') as HTMLElement | null;
  const canvas = ([...document.querySelectorAll('.vp-canvas-host canvas')].find((c) => !c.classList.contains('vp-backdrop')) ?? document.querySelector('.vp canvas')) as HTMLElement | null;
  const box = (name: string, el: Element | null): Box | null => {
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return r.width === 0 || r.height === 0 || getComputedStyle(el).display === 'none' ? null : { name, x: r.left, y: r.top, w: r.width, h: r.height };
  };
  const d = box('brush controls', dock);
  const c = box('canvas', canvas);
  let covered = 0;
  if (d && c) {
    const ox = Math.min(c.x + c.w, d.x + d.w) - Math.max(c.x, d.x);
    const oy = Math.min(c.y + c.h, d.y + d.h) - Math.max(c.y, d.y);
    covered = Math.max(0, ox) * Math.max(0, oy);
  }
  const named = (el: Element) => ((el.getAttribute('aria-label') || el.textContent || el.className) as string).trim().replace(/\s+/g, ' ').slice(0, 28);
  const coarse = matchMedia('(pointer: coarse)').matches;
  const unreachable: string[] = [];
  const small: string[] = [];
  dock?.querySelectorAll('button, select, input[type=range]').forEach((el) => {
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0 || getComputedStyle(el).display === 'none' || el.closest('[hidden]')) return;
    // A switch is tapped through its whole row (its label); the number fields' step arrows are for the mouse (the slider is the finger's).
    const target = Math.max(r.height, el.closest('label')?.getBoundingClientRect().height ?? 0);
    if (coarse && el.matches('button, select') && !el.matches('.num-step') && target < 39) small.push(`${named(el)} is ${Math.round(r.height)} px high on a touch screen`);
    // Reachable: inside the window now, or inside a box of the dock that scrolls down to it.
    const inWindow = r.left >= -0.5 && r.top >= -0.5 && r.right <= window.innerWidth + 0.5 && r.bottom <= window.innerHeight + 0.5;
    let scrollsTo = false;
    for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
      const cs = getComputedStyle(p);
      if (cs.overflowY === 'auto' || cs.overflowY === 'scroll') {
        scrollsTo = p.scrollHeight > p.clientHeight + 1;
        break;
      }
    }
    if (!inWindow && !scrollsTo) unreachable.push(`${named(el)} is outside the window and nothing scrolls to it`);
    // Nothing sticks out at the sides of the dock.
    if (d && (r.left < d.x - 1 || r.right > d.x + d.w + 1)) unreachable.push(`${named(el)} sticks out of the brush controls`);
  });
  return { dock: d, canvas: c, covered, unreachable, small };
}

function overlaps(a: Box, b: Box): boolean {
  const ox = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  const oy = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  return ox > 1 && oy > 1;
}

function problemsOf(r: ReturnType<typeof audit>): string[] {
  const out: string[] = [];
  const pairs = (name: string, boxes: Box[]) => {
    for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) if (overlaps(boxes[i], boxes[j])) out.push(`${name}: "${boxes[i].name}" overlaps "${boxes[j].name}"`);
  };
  pairs('viewport overlays', r.boxes);
  for (const g of r.groups) pairs(g.name, g.boxes);
  return [...out, ...r.clipped, ...r.cut, ...r.tabs, ...r.off, ...r.small];
}

describe.skipIf(!executablePath)('the interface keeps its layout at every screen size, in a browser', { timeout: 900000 }, () => {
  let server: ViteDevServer;
  let browser: Browser;
  let url = '';
  const shots = process.env.REPACKSHOT_RESPONSIVE_SHOTS;

  beforeAll(async () => {
    server = await createServer({ configFile: false, logLevel: 'error', server: { host: '127.0.0.1', port: 0, strictPort: false, hmr: false } });
    await server.listen();
    const base = server.resolvedUrls?.local[0];
    if (!base) throw new Error('the test server has no address');
    url = base;
    browser = await chromium.launch({ executablePath: executablePath!, headless: true, args: ['--no-sandbox'] });
    if (shots) mkdirSync(shots, { recursive: true });
  }, 120000);

  afterAll(async () => {
    await browser?.close();
    await server?.close();
  });

  async function open(size: Size, lang: 'en' | 'es', query = ''): Promise<{ page: Page; close: () => Promise<void> }> {
    const context = await browser.newContext({ viewport: { width: size.w, height: size.h }, deviceScaleFactor: size.dpr, hasTouch: !!size.touch });
    const page = await context.newPage();
    await page.goto(`${url}?lang=${lang}&example=1&tour=0&select=cap${query ? `&${query}` : ''}`, { waitUntil: 'load', timeout: 60000 });
    await page.waitForSelector('#app[data-ready="1"]', { timeout: 120000 });
    await page.waitForTimeout(700);
    return { page, close: () => context.close() };
  }

  const states = async (page: Page, size: Size, lang: string, check: (label: string) => Promise<void>) => {
    // Wide enough for the panels beside the viewport: they are open at once. Narrower, they are drawers, one at a time.
    const narrow = await page.evaluate(() => document.querySelector('.app')!.hasAttribute('data-narrow'));
    if (!narrow) {
      await check('panels open');
      return;
    }
    await check('panels folded');
    for (const side of ['left', 'right']) {
      await page.locator(`.side-${side} .rail .icon-btn`).first().click();
      await page.waitForTimeout(250);
      await check(`${side} drawer open`);
      if (shots) await page.screenshot({ path: join(shots, `${size.w}x${size.h}-${lang}-${side}.png`) });
      await page.locator(`.side-${side} .side-head .icon-btn`).last().click();
      await page.waitForTimeout(150);
    }
  };

  for (const lang of ['en', 'es'] as const) {
    for (const size of SIZES) {
      it(`${lang}: ${size.name} (${size.w} x ${size.h}) has no overlapping and no clipped control`, async () => {
        const { page, close } = await open(size, lang);
        try {
          const failures: string[] = [];
          await states(page, size, lang, async (label) => {
            for (const p of problemsOf(await page.evaluate(audit))) failures.push(`${label}: ${p}`);
          });
          if (shots) await page.screenshot({ path: join(shots, `${size.w}x${size.h}-${lang}.png`) });
          expect(failures).toEqual([]);
        } finally {
          await close();
        }
      });
    }
  }

  // The brush on (E7c): its controls are a dock beside the canvas, not a card over the part being painted.
  const BRUSH_ES = ['small tablet', 'laptop 1366x768', 'portrait tablet 800x1280'];
  for (const lang of ['en', 'es'] as const) {
    for (const size of SIZES.filter((s) => lang === 'en' || BRUSH_ES.includes(s.name))) {
      it(`${lang}: ${size.name} (${size.w} x ${size.h}) with the brush on keeps the canvas free and its controls reachable`, async () => {
        const { page, close } = await open(size, lang);
        try {
          await page.keyboard.press('b');
          await page.waitForSelector('[data-brush-bar]:not([hidden])', { timeout: 10000 });
          await page.waitForTimeout(300);
          const failures: string[] = [];
          const b = await page.evaluate(auditBrush);
          if (!b.dock) failures.push('the brush controls are not on screen');
          if (!b.canvas) failures.push('the canvas is not on screen');
          if (b.canvas && b.covered > 0) failures.push(`the brush controls cover ${Math.round((b.covered / (b.canvas.w * b.canvas.h)) * 100)} % of the canvas`);
          // Room for the part: a bottle needs about this much to be painted on.
          if (b.canvas && (b.canvas.w < 320 || b.canvas.h < 240)) failures.push(`the canvas is only ${Math.round(b.canvas.w)} x ${Math.round(b.canvas.h)} px with the brush on`);
          failures.push(...b.unreachable, ...b.small);
          for (const p of problemsOf(await page.evaluate(audit))) failures.push(p);
          if (shots) await page.screenshot({ path: join(shots, `${size.w}x${size.h}-${lang}-brush.png`) });
          expect(failures).toEqual([]);
        } finally {
          await close();
        }
      });
    }
  }

  it('keeps the viewport toolbar reachable by scrolling when it does not fit beside the camera chip', async () => {
    const { page, close } = await open({ name: 'tablet', w: 1180, h: 790, dpr: 1.7, touch: true }, 'en');
    try {
      const r = await page.evaluate(() => {
        const tl = document.querySelector('.ov-tl') as HTMLElement;
        const tr = document.querySelector('.ov-tr') as HTMLElement;
        const last = [...tl.querySelectorAll('button')].at(-1) as HTMLElement;
        tl.scrollLeft = tl.scrollWidth;
        const lr = last.getBoundingClientRect();
        const tlr = tl.getBoundingClientRect();
        return { reachable: lr.right <= tlr.right + 1 && lr.left >= tlr.left - 1, chipLeft: tr.getBoundingClientRect().left, toolbarRight: tlr.right };
      });
      expect(r.reachable).toBe(true);
      expect(r.toolbarRight).toBeLessThanOrEqual(r.chipLeft + 1);
    } finally {
      await close();
    }
  });
  // The owner's tablet: dragging a panel's edge with a finger did not work (the browser took the gesture as a scroll and
  // cancelled it: the handle had no `touch-action: none`), and nothing showed the edge could be dragged.
  it('resizes a side panel with a finger, and shows a grip on its edge', async () => {
    const { page, close } = await open({ name: 'tablet', w: 1280, h: 800, dpr: 1, touch: true }, 'en');
    try {
      const before = await page.evaluate(() => {
        const r = document.querySelector('.side-left .resizer') as HTMLElement;
        const box = r.getBoundingClientRect();
        const grip = getComputedStyle(r, '::after');
        return {
          x: box.left + box.width / 2,
          y: box.top + box.height / 2,
          handle: box.width,
          grip: { w: parseFloat(grip.width), h: parseFloat(grip.height), bg: grip.backgroundColor },
          width: (document.querySelector('.side-left') as HTMLElement).getBoundingClientRect().width,
        };
      });
      // Always visible, and finger-sized on a touch screen.
      expect(before.handle).toBeGreaterThanOrEqual(20);
      expect(before.grip.h).toBeGreaterThanOrEqual(36);
      expect(before.grip.bg).not.toBe('rgba(0, 0, 0, 0)');
      // A real touch drag (the browser's own gesture handling decides whether it is a scroll), in steps.
      const cdp = await page.context().newCDPSession(page);
      const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', x: number) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y: before.y }] });
      await touch('touchStart', before.x);
      for (let i = 1; i <= 10; i++) {
        await touch('touchMove', before.x + i * 8);
        await page.waitForTimeout(16);
      }
      await touch('touchEnd', before.x + 80);
      await page.waitForTimeout(200);
      const after = await page.evaluate(() => ({
        width: (document.querySelector('.side-left') as HTMLElement).getBoundingClientRect().width,
        dragging: document.querySelector('.side-left .resizer')!.classList.contains('is-dragging'),
      }));
      expect(after.width - before.width).toBeGreaterThan(60);
      expect(after.dragging).toBe(false);
    } finally {
      await close();
    }
  });
});
