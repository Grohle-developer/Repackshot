#!/usr/bin/env node
// Browser check of phase WS2 in the built app (the product animator and the project's results), with the local
// Chromium and swiftshader, in Fast mode; the results check renders a real video with the engine and WebCodecs.
//
//   npm run engine:build && npm run build && node tools/animator-check.mjs [--url http://localhost:4200] [--shots docs/ui] [--only quick,joint,results,chrome]
//
// Without --url it serves dist/ with `vite preview` on port 4200 and stops it at the end.
//
//   quick    the Animation workspace's right panel is the product animator: with nothing selected the part's moves
//            are disabled and say why, the product's and the camera's are not; with the Cap selected the group is
//            named after it and Open makes one bar ("opens 90° · 2 s · smooth") at the playhead, selected, in one
//            undo step ("Undo: Add move"), with the hinge line and the swing drawn in the viewport; Turntable and
//            Push in make theirs; the properties are under the moves, and the dock has no properties any more.
//   joint    the hinge's controls: the axis it was placed with pressed, one of nine places pressed; another place
//            moves the line in the viewport and is one undo step ("Undo: Place the joint"); Open the other way
//            changes the sign of the angle; There and back says so in the bar; Add the way back makes a second bar
//            right after the first; the viewport at the end of the first bar shows the cap open (the picture changed).
//   results  Render animation… in the results box opens the render window in Animation mode; a 12-frame WebM at
//            160 px is rendered by the engine; the box then lists it as a video ("0.5 s · 12 frames · 160 × 90"),
//            a click plays it in the box's monitor (a video element with that duration), and the Queue's history
//            has it too.
//   chrome   the animator and the results box are achromatic in both themes, and speak Spanish.
//
// Screenshots (docs/ui): animator.png (the Cap open about its hinge, the animator and its properties),
// project-results.png (the rendered video playing in the results box).
// Results: out/animator-check.json.

import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 4200;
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

const hint = (page) => page.evaluate(() => document.querySelector('[data-anim]')?.dataset.hint ?? '');
const undoTip = (page) => page.locator('.hdr button[aria-label="Undo"], .hdr button[aria-label="Deshacer"]').first().getAttribute('data-tip');
const rows = async (page) => (await page.locator('.atr-clip').allTextContents()).map((r) => r.trim());
const treeRow = (page, name) => page.locator('.side-left .tree-row', { has: page.locator('.tree-name', { hasText: new RegExp(`^${name}$`) }) }).first();
/** The middle of the viewport as a picture: where the product is, clear of the toolbar, the meter and the corners. */
const viewportShot = async (page) => {
  const r = await box(page, '.vp');
  const clip = { x: r.x + Math.round(r.w * 0.2), y: r.y + Math.round(r.h * 0.12), width: Math.round(r.w * 0.6), height: Math.round(r.h * 0.62) };
  return (await page.screenshot({ clip })).toString('base64');
};
/** How many pixels differ between two pictures of the viewport (a channel apart by more than 24). */
const pixelsApart = (page, a, b) =>
  page.evaluate(
    async ([a, b]) => {
      const load = async (b64) => createImageBitmap(await (await fetch(`data:image/png;base64,${b64}`)).blob());
      const [ia, ib] = await Promise.all([load(a), load(b)]);
      const data = (img) => {
        const c = document.createElement('canvas');
        c.width = ia.width;
        c.height = ia.height;
        const g = c.getContext('2d');
        g.drawImage(img, 0, 0);
        return g.getImageData(0, 0, c.width, c.height).data;
      };
      const pa = data(ia);
      const pb = data(ib);
      let n = 0;
      for (let i = 0; i < pa.length; i += 4) if (Math.abs(pa[i] - pb[i]) > 24 || Math.abs(pa[i + 1] - pb[i + 1]) > 24 || Math.abs(pa[i + 2] - pb[i + 2]) > 24) n++;
      return n;
    },
    [a, b],
  );

async function quickCheck(browser) {
  const f = [];
  const log = {};
  const { page, context, errors } = await open(browser, 'example=1&tour=0&mode=fast&workspace=animation');
  await settle(page, 300);
  log.panel = await page.evaluate(() => ({
    animator: document.querySelectorAll('.side-right .animator').length,
    inspector: document.querySelectorAll('.side-right [data-section="product"]').length,
    dockProps: document.querySelectorAll('.dock .anim-props').length,
    props: document.querySelectorAll('.side-right .animator .anim-props').length,
    box: document.querySelectorAll('.dock .results-box').length,
    quick: [...document.querySelectorAll('.quick-move')].map((b) => `${b.dataset.quick}:${b.disabled ? 0 : 1}`),
    need: getComputedStyle(document.querySelector('[data-field="animator.need"]')).display !== 'none',
    openTip: document.querySelector('[data-quick="OPEN"]').getAttribute('data-tip'),
  }));
  ok(log.panel.animator === 1 && log.panel.inspector === 0 && log.panel.props === 1 && log.panel.dockProps === 0 && log.panel.box === 1, `the Animation workspace's panels: ${JSON.stringify(log.panel)}`, f);
  ok(JSON.stringify(log.panel.quick) === JSON.stringify(['OPEN:0', 'SLIDE:0', 'UNSCREW:0', 'SPIN:0', 'FADE_OUT:0', 'FADE_IN:0', 'TURNTABLE:1', 'EXPLODE:1', 'ASSEMBLE:1', 'ORBIT:1', 'PUSH:1', 'RISE:1', 'PAN:1']), `the quick moves with nothing selected: ${JSON.stringify(log.panel.quick)}`, f);
  ok(log.panel.need && /Select a part or a group/.test(log.panel.openTip ?? ''), `a part's move without a part: ${log.panel.openTip}`, f);
  // The Cap, selected in the scene: its group is named after it, and Open makes its bar.
  await treeRow(page, 'Cap').click();
  await settle(page, 300);
  log.head = await page.locator('[data-quick-scope="PART"] .quick-head').textContent();
  ok(log.head === 'Cap', `the part's group: ${log.head}`, f);
  ok(await page.locator('[data-quick="OPEN"]').isEnabled(), 'Open is disabled with the Cap selected', f);
  await page.click('[data-quick="OPEN"]');
  await settle(page, 400);
  log.rows = await rows(page);
  log.undo = await undoTip(page);
  log.hint = await hint(page);
  log.header = await page.locator('.anim-props-head').first().textContent();
  log.sentence = await page.locator('.anim-props-sentence').first().textContent();
  ok(log.rows.length === 1 && /^opens 90° · 2 s · smooth$/.test(log.rows[0]), `the timeline after Open: ${JSON.stringify(log.rows)}`, f);
  ok(log.undo === 'Undo: Add move', `the undo step: ${log.undo}`, f);
  // One part outlined; the hinge line, the arc of 90° (18 segments) and its arrowhead (2); the dot at the playhead.
  ok(log.hint === '1:21:1', `the viewport's hint: ${log.hint}`, f);
  ok(/^Cap · Hinge/.test(log.header ?? '') && log.sentence === 'Cap opens 90° over 2 s, smooth', `the properties: ${log.header} / ${log.sentence}`, f);
  ok((await page.locator('.side-left .tree-anim').count()) === 1, 'the scene tree does not show the animation under the Cap', f);
  // The product and the camera.
  await page.click('[data-quick="TURNTABLE"]');
  await settle(page, 300);
  await page.click('[data-quick="PUSH"]');
  await settle(page, 300);
  log.rows3 = await rows(page);
  ok(log.rows3.length === 3 && log.rows3.some((r) => /^spins 360° · 8 s · linear$/.test(r)) && log.rows3.some((r) => /^pushes in 30 % · 3 s · ease out$/.test(r)), `after Turntable and Push in: ${JSON.stringify(log.rows3)}`, f);
  ok(errors.length === 0, `errors in the page: ${errors.join(' | ')}`, f);
  await context.close();
  results.quick = { ok: f.length === 0, failures: f, ...log };
  console.log(`quick: ${f.length === 0 ? 'OK' : `FAILED\n  - ${f.join('\n  - ')}`}`);
}

async function jointCheck(browser) {
  const f = [];
  const log = {};
  const { page, context, errors } = await open(browser, 'example=1&tour=0&mode=fast&workspace=animation&select=cap');
  await settle(page, 300);
  await page.click('[data-quick="OPEN"]');
  await settle(page, 600);
  // The bar selected and the playhead at its start: the hinge line and the swing drawn, the cap closed.
  const closed = await viewportShot(page);
  const joint = () =>
    page.evaluate(() => ({
      axis: document.querySelector('[data-field="joint.axis"] [aria-pressed="true"]')?.textContent ?? null,
      cell: ((c) => (c ? `${c.dataset.u},${c.dataset.v}` : null))(document.querySelector('.joint-cell[aria-pressed="true"]')),
      cells: document.querySelectorAll('.joint-cell').length,
      free: getComputedStyle(document.querySelector('[data-field="joint.free"]')).display !== 'none',
      angle: document.querySelector('[data-section="anim-move"] .num-value')?.textContent ?? null,
      label: document.querySelector('.joint-cell[aria-pressed="true"]')?.getAttribute('aria-label') ?? null,
    }));
  log.start = await joint();
  ok(log.start.axis === 'X' && log.start.cells === 9 && log.start.cell !== null && !log.start.free, `the hinge's controls: ${JSON.stringify(log.start)}`, f);
  ok(Math.abs(Number((log.start.angle ?? '').replace('−', '-'))) === 90, `the angle: ${log.start.angle}`, f);
  // The picture at the end of the bar: the cap is open.
  await page.locator('.anim-rows').focus();
  await page.keyboard.press('End');
  await settle(page, 500);
  const open1 = await viewportShot(page);
  // The cap swung open: far more of the picture changed than the dot that marks the playhead (a few dozen pixels).
  log.opened = await pixelsApart(page, closed, open1);
  ok(log.opened > 1500, `the viewport at the end of the bar: ${log.opened} pixels changed`, f);
  await page.locator('[data-section="anim-move"]').scrollIntoViewIfNeeded();
  // Nothing hovered or focused in the picture.
  await page.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());
  await page.mouse.move(700, 990);
  await settle(page, 500);
  await page.screenshot({ path: join(SHOTS, 'animator.png') });
  log.shot = 'animator.png';
  // Another place: the opposite edge. The line moves, in one undo step; the cap still opens away from the bottle.
  const [u, v] = log.start.cell.split(',').map(Number);
  await page.locator(`.joint-cell[data-u="${-u || 1}"][data-v="${v}"]`).click();
  await settle(page, 400);
  log.moved = await joint();
  log.undoPlace = await undoTip(page);
  const open2 = await viewportShot(page);
  log.movedPixels = await pixelsApart(page, open1, open2);
  ok(log.moved.cell === `${-u || 1},${v}` && log.undoPlace === 'Undo: Place the joint', `after another place: ${JSON.stringify(log.moved)} ${log.undoPlace}`, f);
  ok(log.movedPixels > 1500, `the picture with the hinge on another edge: ${log.movedPixels} pixels changed`, f);
  // The axis: Z, a door's hinge.
  await page.locator('[data-field="joint.axis"] button', { hasText: /^Z$/ }).click();
  await settle(page, 300);
  log.z = await joint();
  ok(log.z.axis === 'Z' && /^X .*, Y /.test(log.z.label ?? ''), `after the axis Z: ${JSON.stringify(log.z)}`, f);
  // The other way.
  const before = log.z.angle;
  await page.click('[data-action="joint.flip"]');
  await settle(page, 300);
  log.flipped = (await joint()).angle;
  ok(Number((log.flipped ?? '').replace('−', '-')) === -Number((before ?? '').replace('−', '-')), `Open the other way: ${before} -> ${log.flipped}`, f);
  // There and back, and the way back as its own bar.
  await page.locator('[data-field="anim.bounce"]').click();
  await settle(page, 300);
  log.bounce = await rows(page);
  ok(log.bounce.length === 1 && / · there and back$/.test(log.bounce[0]), `There and back: ${JSON.stringify(log.bounce)}`, f);
  await page.locator('[data-field="anim.bounce"]').click();
  await settle(page, 200);
  await page.click('[data-action="joint.return"]');
  await settle(page, 400);
  log.bars = await page.evaluate(() => [...document.querySelectorAll('.tl-lane.is-clip .tl-bar')].map((b) => `${b.getAttribute('data-start')}-${b.getAttribute('data-end')}`));
  ok(log.bars.length === 2 && log.bars.includes('0-2') && log.bars.includes('2-4'), `Add the way back: ${JSON.stringify(log.bars)}`, f);
  ok(errors.length === 0, `errors in the page: ${errors.join(' | ')}`, f);
  await context.close();
  results.joint = { ok: f.length === 0, failures: f, ...log };
  console.log(`joint: ${f.length === 0 ? 'OK' : `FAILED\n  - ${f.join('\n  - ')}`}`);
}

async function setNumber(page, selector, value) {
  const el = page.locator(selector).first();
  await el.scrollIntoViewIfNeeded();
  await el.locator('.num-value').dblclick();
  await el.locator('input').fill(String(value));
  await el.locator('input').press('Enter');
  await settle(page, 150);
}

async function resultsCheck(browser) {
  const f = [];
  const log = {};
  const { page, context, errors } = await open(browser, 'example=1&tour=0&mode=fast&workspace=animation&select=cap');
  await page.waitForFunction(() => !document.querySelectorAll('.hdr .seg button')[1]?.disabled, null, { timeout: 60000 }).catch(() => {});
  await page.click('[data-quick="OPEN"]');
  await settle(page, 300);
  log.empty = await page.locator('[data-field="results.empty"]').count();
  ok(log.empty === 1, 'the results box of a project with nothing rendered does not say so', f);
  await page.click('[data-action="results.render"]');
  await page.waitForSelector('.rw');
  log.mode = await page.evaluate(() => document.querySelector('.rw .seg button[aria-pressed="true"]')?.textContent ?? null);
  await page.locator('.rw .seg button', { hasText: 'Video' }).click();
  await settle(page, 200);
  await page.locator('.rw .seg button', { hasText: /^WebM VP/ }).click();
  await page.locator('.rw .seg button', { hasText: 'From–to' }).click();
  await setNumber(page, '.rw .num[aria-label="Range start"]', 1);
  await setNumber(page, '.rw .num[aria-label="Range end"]', 12);
  await setNumber(page, '.rw [data-section="rw.anim"] .num[aria-label="Width"]', 160);
  await setNumber(page, '.rw .num[aria-label="Samples"]', 2);
  await settle(page, 200);
  const [download] = await Promise.all([page.waitForEvent('download', { timeout: 600000 }), page.keyboard.press('Enter')]);
  log.file = download.suggestedFilename();
  ok(/\.webm$/.test(log.file), `the file the job wrote: ${log.file}`, f);
  await page.waitForSelector('.results-item[data-kind="video"]', { timeout: 60000 });
  await page.keyboard.press('Escape');
  await settle(page, 400);
  log.items = await page.evaluate(() => [...document.querySelectorAll('.results-item')].map((el) => ({ kind: el.dataset.kind, name: el.querySelector('.results-name')?.textContent, line: el.querySelector('.results-line')?.textContent, pic: !!el.querySelector('.results-pic img') })));
  ok(log.items.length === 1 && log.items[0].kind === 'video' && log.items[0].name === log.file && /^0\.5 s · 12 frames · 160 × 90$/.test(log.items[0].line ?? '') && log.items[0].pic, `the results box: ${JSON.stringify(log.items)}`, f);
  // It plays in the box's monitor.
  await page.locator('.results-item .results-open').click();
  await page.waitForFunction(() => (document.querySelector('.results-video')?.readyState ?? 0) >= 1, null, { timeout: 30000 }).catch(() => {});
  await settle(page, 600);
  log.monitor = await page.evaluate(() => {
    const v = document.querySelector('.results-video');
    return { shown: getComputedStyle(document.querySelector('.results-monitor')).display !== 'none', w: v.videoWidth, h: v.videoHeight, duration: Number.isFinite(v.duration) ? Math.round(v.duration * 100) / 100 : null, playing: document.querySelectorAll('.results-item.is-playing').length };
  });
  ok(log.monitor.shown && log.monitor.w === 160 && log.monitor.h === 90 && log.monitor.playing === 1, `the monitor: ${JSON.stringify(log.monitor)}`, f);
  ok(log.monitor.duration === null || Math.abs(log.monitor.duration - 0.5) < 0.1, `the video lasts ${log.monitor.duration} s`, f);
  // Nothing hovered or focused in the picture.
  await page.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());
  await page.mouse.move(700, 990);
  await settle(page, 500);
  await page.screenshot({ path: join(SHOTS, 'project-results.png') });
  log.shot = 'project-results.png';
  // The Queue's history has it too (it is the same result).
  await tab(page, 'queue').click();
  await settle(page, 300);
  log.history = await page.locator('.history-item').count();
  ok(log.history === 1, `the Queue's history: ${log.history}`, f);
  ok(errors.length === 0, `errors in the page: ${errors.join(' | ')}`, f);
  await context.close();
  results.results = { ok: f.length === 0, failures: f, ...log };
  console.log(`results: ${f.length === 0 ? 'OK' : `FAILED\n  - ${f.join('\n  - ')}`}`);
}

async function chromeCheck(browser) {
  const f = [];
  const log = {};
  for (const theme of ['dark', 'light']) {
    const { page, context, errors } = await open(browser, `theme=${theme}&lang=es&mode=fast&tour=0&example=1&workspace=animation&select=cap`);
    await page.click('[data-quick="OPEN"]');
    await settle(page, 300);
    const words = (await page.evaluate(() => `${document.querySelector('.animator')?.textContent ?? ''} | ${document.querySelector('.results-box')?.textContent ?? ''}`)) ?? '';
    ok(/Abrir/.test(words) && /Deslizar/.test(words) && /Desenroscar/.test(words) && /Bisagra en/.test(words) && /Ida y vuelta/.test(words) && /Resultados del proyecto/.test(words), `${theme}: the animator in Spanish: ${words.slice(0, 200)}`, f);
    log[theme] = [...(await chromatic(page, '.animator')), ...(await chromatic(page, '.results-box'))];
    ok(log[theme].length === 0, `${theme}: colour in the animator or the results box: ${log[theme].join(' | ')}`, f);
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
  const only = opt('only', 'quick,joint,results,chrome').split(',');
  if (only.includes('quick')) await quickCheck(browser);
  if (only.includes('joint')) await jointCheck(browser);
  if (only.includes('results')) await resultsCheck(browser);
  if (only.includes('chrome')) await chromeCheck(browser);
  writeFileSync(join(OUT, 'animator-check.json'), JSON.stringify(results, null, 2));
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
