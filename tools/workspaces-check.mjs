#!/usr/bin/env node
// Browser check of phase WS1 in the built app (the workspaces of the top bar), with the local Chromium and
// swiftshader, in Fast mode.
//
//   npm run build && node tools/workspaces-check.mjs [--url http://localhost:4199] [--shots docs/ui] [--only bar,dock,narrow,chrome]
//
// Without --url it serves dist/ with `vite preview` on port 4199 and stops it at the end.
//
//   bar     the top bar: the five tabs (Render, Animation, Physics, Video, Queue) left of undo and redo, Render… the last
//           control of the bar and the tallest button in it, no theme button, and no bar under the viewport. A session
//           starts in Render with nothing under the viewport; → and ← move between the tabs.
//   dock    each tab puts its tools on screen: Animation the timeline under the viewport (its top edge dragged makes it
//           taller, and the viewport shorter), Physics its bar, Queue the jobs and the history over the whole window
//           under the top bar, with the viewport behind keeping its size (it neither resizes nor restarts). Render…
//           opens the render window from any of them.
//   narrow  at 1000 px the tabs keep their icons and lose their words (the tooltip says them), and the top bar does not
//           overflow.
//   chrome  the top bar and the dock are achromatic in both themes, and the tabs speak Spanish.
//
// Screenshot (docs/ui): workspaces.png (the Animation workspace with the hero sequence).
// Results: out/workspaces-check.json.

import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 4199;
const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const SHOTS = resolve(ROOT, opt('shots', 'docs/ui'));
const OUT = join(ROOT, 'out');
mkdirSync(OUT, { recursive: true });
mkdirSync(SHOTS, { recursive: true });
const results = {};
const fail = (msg) => {
  throw new Error(msg);
};

function findChromium() {
  if (process.env.REPACKSHOT_CHROMIUM) return process.env.REPACKSHOT_CHROMIUM;
  for (const base of [process.env.PLAYWRIGHT_BROWSERS_PATH, '/opt/pw-browsers'].filter(Boolean)) {
    try {
      const dirs = execFileSync('ls', [base]).toString().split('\n').filter((d) => /^chromium-\d+$/.test(d)).sort().reverse();
      for (const d of dirs) if (existsSync(join(base, d, 'chrome-linux', 'chrome'))) return join(base, d, 'chrome-linux', 'chrome');
    } catch {
      // next
    }
  }
  return fail('no Chromium found (set REPACKSHOT_CHROMIUM)');
}

function stopServer(port) {
  const run = spawnSync('lsof', ['-t', '-i', `:${port}`]);
  for (const pid of (run.stdout?.toString() ?? '').split(/\s+/).filter(Boolean)) {
    try {
      process.kill(Number(pid), 'SIGTERM');
    } catch {
      // gone
    }
  }
}

async function waitFor(url, ms = 30000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try {
      if ((await fetch(url)).ok) return;
    } catch {
      // not yet
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  fail(`${url} did not answer`);
}

let BASE_URL = opt('url', null);

async function open(browser, query, width = 1600) {
  const context = await browser.newContext({ viewport: { width, height: 1000 }, deviceScaleFactor: 1 });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && !m.text().startsWith('Failed to load resource') && errors.push(m.text()));
  await page.goto(`${BASE_URL}/?${query}`);
  await page.waitForSelector('#app[data-ready="1"]', { timeout: 90000 });
  return { page, context, errors };
}

const settle = (page, ms = 60) => page.evaluate((wait) => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, wait)))), ms);
const ok = (cond, text, failures) => {
  if (!cond) failures.push(text);
  return cond;
};
const tab = (page, id) => page.locator(`.ws-tab[data-workspace="${id}"]`);
const box = (page, selector) => page.evaluate((s) => {
  const el = document.querySelector(s);
  if (!el) return null;
  const r = el.getBoundingClientRect();
  return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height), shown: getComputedStyle(el).visibility !== 'hidden' && getComputedStyle(el).display !== 'none' && r.width > 0 };
}, selector);
const workspace = (page) => page.evaluate(() => ({ app: document.querySelector('.app')?.dataset.workspace ?? null, tab: document.querySelector('.ws-tab[aria-selected="true"]')?.dataset.workspace ?? null }));

/** Every element under `selector` whose computed colours are not grey (images and canvases left out). */
const chromatic = (page, selector) =>
  page.evaluate((selector) => {
    const bad = [];
    const grey = (c) => {
      const m = /rgba?\(([^)]+)\)/.exec(c);
      if (!m) return true;
      const [r, g, b, a] = m[1].split(',').map((x) => Number(x.trim()));
      return a === 0 || (r === g && g === b);
    };
    for (const root of document.querySelectorAll(selector)) {
      for (const el of [root, ...root.querySelectorAll('*')]) {
        if (el.tagName === 'IMG' || el.tagName === 'CANVAS') continue;
        const s = getComputedStyle(el);
        for (const p of ['color', 'backgroundColor', 'borderTopColor', 'borderBottomColor', 'outlineColor']) if (!grey(s[p])) bad.push(`${el.className || el.tagName}: ${p} ${s[p]}`);
      }
    }
    return bad.slice(0, 10);
  }, selector);

async function barCheck(browser) {
  const f = [];
  const log = {};
  const { page, context, errors } = await open(browser, 'example=1&tour=0&mode=fast');
  log.bar = await page.evaluate(() => {
    const hdr = document.querySelector('.hdr');
    const controls = [...hdr.querySelectorAll('button, .project-name')].filter((el) => getComputedStyle(el).display !== 'none' && el.getBoundingClientRect().width > 0);
    const x = (el) => Math.round(el.getBoundingClientRect().x);
    const tabs = [...hdr.querySelectorAll('.ws-tab')];
    const last = controls.reduce((a, b) => (x(b) > x(a) ? b : a));
    return {
      tabs: tabs.map((t) => t.textContent.trim()),
      tabsRight: Math.max(...tabs.map((t) => Math.round(t.getBoundingClientRect().right))),
      undoX: x(hdr.querySelector('button[aria-label="Undo"]')),
      last: last.className,
      lastText: last.textContent.trim(),
      tallest: controls.every((c) => c.getBoundingClientRect().height <= last.getBoundingClientRect().height),
      theme: hdr.querySelectorAll('button[aria-label="Switch theme"]').length,
      bottomBar: document.querySelectorAll('.bar, .bar-wrap, .drawer-btn').length,
      tablist: hdr.querySelector('.ws-tabs')?.getAttribute('role'),
    };
  });
  ok(JSON.stringify(log.bar.tabs) === JSON.stringify(['Render', 'Animation', 'Physics', 'Video', 'Queue']), `the tabs: ${JSON.stringify(log.bar.tabs)}`, f);
  ok(log.bar.tabsRight <= log.bar.undoX, `the tabs are not left of Undo: ${log.bar.tabsRight} > ${log.bar.undoX}`, f);
  ok(/render-btn/.test(log.bar.last) && log.bar.lastText === 'Render…', `the last control of the bar: ${log.bar.last} "${log.bar.lastText}"`, f);
  ok(log.bar.tallest, 'Render… is not the tallest control of the bar', f);
  ok(log.bar.theme === 0, 'the theme button is still in the top bar', f);
  ok(log.bar.bottomBar === 0, 'the bottom bar is still there', f);
  ok(log.bar.tablist === 'tablist', 'the tabs are not a tablist', f);
  // The theme is still one click away, in the app menu.
  await page.click('.brand-btn');
  await settle(page, 150);
  log.menuTheme = await page.locator('.floating .menu-item', { hasText: /^(Dark|Light|System)$/ }).count();
  ok(log.menuTheme === 3, `the app menu's themes: ${log.menuTheme}`, f);
  await page.keyboard.press('Escape');
  // A session starts in Render, with nothing under the viewport.
  log.start = await workspace(page);
  ok(log.start.app === 'render' && log.start.tab === 'render', `a session starts in ${JSON.stringify(log.start)}`, f);
  const status = await box(page, '.status');
  const vp = await box(page, '.vp');
  ok(Math.abs(vp.y + vp.h - status.y) <= 1, `something is between the viewport and the status bar: ${vp.y + vp.h} vs ${status.y}`, f);
  // → ← move between the tabs, and the focus follows.
  await tab(page, 'render').focus();
  await page.keyboard.press('ArrowRight');
  await settle(page, 200);
  log.right = { ...(await workspace(page)), focus: await page.evaluate(() => document.activeElement?.dataset.workspace ?? null) };
  ok(log.right.tab === 'animation' && log.right.focus === 'animation', `→ from Render: ${JSON.stringify(log.right)}`, f);
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('ArrowLeft');
  await settle(page, 200);
  log.left = await workspace(page);
  ok(log.left.tab === 'queue', `← twice from Animation: ${JSON.stringify(log.left)}`, f);
  ok(errors.length === 0, `errors in the page: ${errors.join(' | ')}`, f);
  await context.close();
  results.bar = { ok: f.length === 0, failures: f, ...log };
  console.log(`bar: ${f.length === 0 ? 'OK' : `FAILED\n  - ${f.join('\n  - ')}`}`);
}

async function dockCheck(browser) {
  const f = [];
  const log = {};
  const { page, context, errors } = await open(browser, 'example=1&tour=0&mode=fast&sequence=HERO&t=2');
  const vp0 = await box(page, '.vp');
  const hdr = await box(page, '.hdr');
  const status = await box(page, '.status');

  // Animation: the timeline under the viewport and the side panels.
  await tab(page, 'animation').click();
  await settle(page, 300);
  const anim = await box(page, '.dock');
  const vpAnim = await box(page, '.vp');
  log.animation = { dock: anim, vp: vpAnim, timeline: await page.locator('.dock .anim').count(), bars: await page.locator('.dock .tl-bar').count() };
  ok(log.animation.timeline === 1 && log.animation.bars > 0, `the Animation dock: ${JSON.stringify(log.animation)}`, f);
  ok(anim.w === hdr.w && anim.h >= 300 && Math.abs(vpAnim.y + vpAnim.h - anim.y) <= 1 && Math.abs(anim.y + anim.h - status.y) <= 1, `the Animation dock is not under the viewport: ${JSON.stringify({ anim, vpAnim, status })}`, f);
  // Its top edge, dragged up 120 px: the timeline 120 px taller, the viewport 120 px shorter.
  const grip = await box(page, '.dock-resizer');
  await page.mouse.move(grip.x + 600, grip.y + 3);
  await page.mouse.down();
  await page.mouse.move(grip.x + 600, grip.y + 3 - 120, { steps: 6 });
  await page.mouse.up();
  await settle(page, 300);
  const taller = await box(page, '.dock');
  const vpTaller = await box(page, '.vp');
  log.dragged = { dock: taller.h - anim.h, vp: vpTaller.h - vpAnim.h };
  ok(Math.abs(log.dragged.dock - 120) <= 2 && Math.abs(log.dragged.vp + 120) <= 2, `dragging the dock's edge 120 px: ${JSON.stringify(log.dragged)}`, f);
  await page.mouse.move(700, 300);
  await settle(page, 400);
  await page.screenshot({ path: join(SHOTS, 'workspaces.png') });
  log.shot = 'workspaces.png';

  // Physics: its bar, short.
  await tab(page, 'physics').click();
  await settle(page, 300);
  const phys = await box(page, '.dock');
  log.physics = { dock: phys, bar: await page.locator('.dock .phys').count(), start: await page.locator('.dock [data-action="phys.start"]').count() };
  ok(log.physics.bar === 1 && log.physics.start === 1 && phys.h > 40 && phys.h < 200, `the Physics dock: ${JSON.stringify(log.physics)}`, f);

  // Queue: the whole window under the top bar; the viewport behind keeps its size.
  await tab(page, 'queue').click();
  await settle(page, 300);
  const queue = await box(page, '.dock');
  const vpQueue = await box(page, '.vp');
  log.queue = { dock: queue, vp: vpQueue, queue: await page.locator('.dock .queue').count(), history: await page.locator('.dock .queue-history').count(), left: await box(page, '.side-left') };
  ok(log.queue.queue === 1 && log.queue.history === 1, 'the Queue dock has no queue or no history', f);
  ok(queue.y === hdr.y + hdr.h && Math.abs(queue.y + queue.h - status.y) <= 1 && queue.w === hdr.w, `the Queue does not fill the window: ${JSON.stringify({ queue, hdr, status })}`, f);
  ok(!vpQueue.shown && !log.queue.left.shown, 'the viewport or the scene panel show through the Queue', f);
  ok(vpQueue.w === vp0.w && vpQueue.h === vp0.h, `the viewport behind the Queue changed size: ${vpQueue.w}×${vpQueue.h}, was ${vp0.w}×${vp0.h}`, f);

  // Render… opens the render window from any workspace; Render puts the scene back as it was.
  await page.locator('.hdr .render-btn').click();
  await settle(page, 300);
  log.renderWindow = await page.locator('[data-render-window]').count();
  ok(log.renderWindow === 1, 'Render… did not open the render window from the Queue', f);
  await page.keyboard.press('Escape');
  await tab(page, 'render').click();
  await settle(page, 300);
  const vp1 = await box(page, '.vp');
  log.back = { vp: vp1, dock: await box(page, '.dock') };
  ok(vp1.shown && vp1.w === vp0.w && vp1.h === vp0.h && !log.back.dock.shown, `back in Render: ${JSON.stringify(log.back)}`, f);
  ok(errors.length === 0, `errors in the page: ${errors.join(' | ')}`, f);
  await context.close();
  results.dock = { ok: f.length === 0, failures: f, ...log };
  console.log(`dock: ${f.length === 0 ? 'OK' : `FAILED\n  - ${f.join('\n  - ')}`}`);
}

async function narrowCheck(browser) {
  const f = [];
  const log = {};
  const { page, context, errors } = await open(browser, 'example=1&tour=0&mode=fast', 1000);
  log.bar = await page.evaluate(() => {
    const hdr = document.querySelector('.hdr');
    const tabs = [...hdr.querySelectorAll('.ws-tab')];
    return {
      overflow: hdr.scrollWidth - hdr.clientWidth,
      words: tabs.filter((t) => getComputedStyle(t.querySelector('.ws-label')).display !== 'none').length,
      icons: tabs.filter((t) => t.querySelector('svg')?.getBoundingClientRect().width > 0).length,
      tips: tabs.map((t) => t.getAttribute('data-tip') ?? '').filter((x) => x.length > 0).length,
      render: Math.round(hdr.querySelector('.render-btn').getBoundingClientRect().right),
      width: window.innerWidth,
    };
  });
  ok(log.bar.overflow <= 0, `the top bar overflows by ${log.bar.overflow} px at 1000 px`, f);
  ok(log.bar.words === 0 && log.bar.icons === 5 && log.bar.tips === 5, `the tabs at 1000 px: ${JSON.stringify(log.bar)}`, f);
  ok(log.bar.render <= log.bar.width, `Render… is cut at 1000 px: ${log.bar.render}`, f);
  await tab(page, 'queue').click();
  await settle(page, 300);
  log.queue = await page.locator('.dock .queue').count();
  ok(log.queue === 1, 'the Queue does not open at 1000 px', f);
  ok(errors.length === 0, `errors in the page: ${errors.join(' | ')}`, f);
  await context.close();
  results.narrow = { ok: f.length === 0, failures: f, ...log };
  console.log(`narrow: ${f.length === 0 ? 'OK' : `FAILED\n  - ${f.join('\n  - ')}`}`);
}

async function chromeCheck(browser) {
  const f = [];
  const log = {};
  for (const theme of ['dark', 'light']) {
    const { page, context, errors } = await open(browser, `theme=${theme}&lang=es&mode=fast&tour=0&example=1&sequence=HERO`);
    log[`${theme}Tabs`] = await page.locator('.ws-tab').allTextContents();
    ok(JSON.stringify(log[`${theme}Tabs`].map((x) => x.trim())) === JSON.stringify(['Render', 'Animación', 'Físicas', 'Vídeo', 'Cola']), `${theme}: the tabs in Spanish: ${JSON.stringify(log[`${theme}Tabs`])}`, f);
    const bad = [];
    for (const w of ['render', 'animation', 'physics', 'video', 'queue']) {
      await tab(page, w).click();
      await settle(page, 250);
      bad.push(...(await chromatic(page, '.hdr')), ...(await chromatic(page, '.dock')));
    }
    log[theme] = bad;
    ok(bad.length === 0, `${theme}: colour in the top bar or the dock: ${bad.join(' | ')}`, f);
    ok(errors.length === 0, `${theme}: errors in the page: ${errors.join(' | ')}`, f);
    await context.close();
  }
  results.chrome = { ok: f.length === 0, failures: f, ...log };
  console.log(`chrome: ${f.length === 0 ? 'OK' : `FAILED\n  - ${f.join('\n  - ')}`}`);
}

let server = null;
let browser = null;
try {
  if (!existsSync(join(ROOT, 'dist', 'index.html'))) fail('dist/ is missing: npm run build first');
  if (!BASE_URL) {
    stopServer(PORT);
    server = spawn('npx', ['vite', 'preview', '--port', String(PORT), '--strictPort'], { cwd: ROOT, stdio: 'ignore', detached: true, shell: process.platform === 'win32' });
    BASE_URL = `http://localhost:${PORT}`;
  }
  await waitFor(BASE_URL);
  const { chromium } = await import('playwright-core');
  browser = await chromium.launch({ executablePath: findChromium(), headless: true, args: ['--no-sandbox', '--disable-gpu', '--use-gl=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
  const only = opt('only', 'bar,dock,narrow,chrome').split(',');
  if (only.includes('bar')) await barCheck(browser);
  if (only.includes('dock')) await dockCheck(browser);
  if (only.includes('narrow')) await narrowCheck(browser);
  if (only.includes('chrome')) await chromeCheck(browser);
  writeFileSync(join(OUT, 'workspaces-check.json'), JSON.stringify(results, null, 2));
  const all = Object.values(results).every((r) => r.ok);
  console.log(all ? 'all checks passed' : 'SOME CHECKS FAILED');
  process.exitCode = all ? 0 : 1;
} catch (err) {
  console.error(err?.stack ?? err);
  process.exitCode = 1;
} finally {
  await browser?.close().catch(() => {});
  if (server) stopServer(PORT);
}
