#!/usr/bin/env node
// Browser check of phase R2 (the 360° viewer to export), in the built app with the real engine, and then of what it
// wrote, opened on its own:
//
//   npm run engine:build && npm run build && npx vite preview --port 4406 --strictPort
//   REPACKSHOT_CHROMIUM=… node tools/viewer360-check.mjs --url http://localhost:4406 [--shots docs/ui] [--package out/r2]
//
//   window   the render window's 360° viewer mode: its section, what it hides (format, passes, ZIP, AI) and its summary.
//   export   the example from 12 views at 2 heights: a ZIP and an HTML file are downloaded, the window with the iframe
//            follows, and the project's cameras, clips and undo step are what they were.
//   es       the same window in Spanish and in the dark theme, with nothing cut.
//   disk     index.html of the unpacked ZIP and the single HTML, each opened from disk in a fresh browser: they load,
//            every view is another picture, and dragging, a finger, two fingers, the wheel, the keys, the buttons and
//            full screen show the view they should; nothing is asked of any address but the package's own files.
//   calm     turning by itself starts when loaded and stops when touched; not with prefers-reduced-motion.
//   page     the iframe of embed.txt in a page served over HTTP, with pictures that come slowly: the first view first,
//            the nearest loaded one while dragging; the page scrolls under the wheel until the viewer is clicked; the
//            Content-Security-Policy stops a request and a script of somebody else.
//
// With --package the export is skipped and the package of an earlier run is checked. Screenshots (docs/ui):
// viewer360-window.png, viewer360-done.png, viewer360-page.png. Results: out/viewer360-check.json.

import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium } from 'playwright-core';
import { unzipSync } from 'three/examples/jsm/libs/fflate.module.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const URL_ = opt('url', 'http://localhost:4406');
const SHOTS = resolve(ROOT, opt('shots', 'out'));
const OUT = join(ROOT, 'out', 'r2');
const given = opt('package', null);
if (!process.env.REPACKSHOT_CHROMIUM) throw new Error('set REPACKSHOT_CHROMIUM');
if (!given) rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });
mkdirSync(SHOTS, { recursive: true });
const VIEWS = 12;
const RINGS = 2;

const results = {};
let failed = 0;
const check = (name, ok, data = {}) => {
  results[name] = { ok: !!ok, ...data };
  if (!ok) failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name} ${JSON.stringify(data)}`);
};
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// ------------------------------------------------------------------ window and export

async function setNumber(page, label, value) {
  const field = page.locator(`.rw .num[aria-label="${label}"]:visible`).first();
  await field.scrollIntoViewIfNeeded();
  await field.locator('.num-value').dblclick();
  await field.locator('input').fill(String(value));
  await field.locator('input').press('Enter');
  await page.waitForTimeout(150);
}

async function exportPackage(browser) {
  const context = await browser.newContext({ viewport: { width: 1600, height: 1000 }, acceptDownloads: true });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && !m.text().startsWith('Failed to load resource') && errors.push(m.text()));
  const downloads = [];
  page.on('download', async (d) => downloads.push({ name: d.suggestedFilename(), bytes: readFileSync(await d.path()) }));
  await page.goto(`${URL_}/?example=1&theme=light&mode=fast`);
  await page.waitForSelector('#app[data-ready="1"]', { timeout: 90000 });
  await page.evaluate(() => document.querySelector('canvas[aria-label="viewport"]')?.focus());
  await page.keyboard.press('Control+Enter');
  await page.waitForSelector('[data-render-window]');
  await page.locator('.rw-titlebar button', { hasText: '360° viewer' }).click();
  await setNumber(page, 'Views per turn', VIEWS);
  await page.locator('.rw [aria-label="Heights"] button', { hasText: /^2$/ }).click();
  await page.locator('.rw [aria-label="Turns by itself"]').click();
  await setNumber(page, 'Width', 480);
  await setNumber(page, 'Samples', 24);
  await page.locator('[data-viewer-section]').scrollIntoViewIfNeeded();
  await page.evaluate(() => (document.querySelector('.rw-body').scrollTop = document.querySelector('[data-viewer-section]').offsetTop - 60));
  await page.waitForTimeout(300);
  const win = await page.evaluate(() => {
    const shown = (text) => [...document.querySelectorAll('.rw .rw-label')].some((x) => x.textContent === text && x.offsetParent !== null);
    return { mode: document.querySelector('.rw').dataset.mode, format: shown('Format'), passes: shown('Passes'), views: shown('Views per turn'), rings: document.querySelector('[data-rings-note]').textContent, summary: document.querySelector('.rw-summary').textContent, pack: document.querySelector('[data-package-note]').textContent };
  });
  check('window', win.mode === 'VIEWER' && !win.format && !win.passes && win.views && win.summary.startsWith(`${VIEWS * RINGS} views · 480 × `) && win.pack.includes('_360.zip'), win);
  await page.screenshot({ path: join(SHOTS, 'viewer360-window.png') });
  const overflow = await page.evaluate(() => [...document.querySelectorAll('.rw [data-viewer-section], .rw-titlebar')].some((x) => x.scrollWidth > x.clientWidth + 1));
  check('window.fits', !overflow);

  const t0 = Date.now();
  await page.locator('.rw-foot .btn-primary').click();
  await page.waitForSelector('[data-viewer-done]', { timeout: 900000 });
  while (downloads.length < 2 && Date.now() - t0 < 900000) await page.waitForTimeout(200);
  await page.waitForTimeout(500);
  const done = await page.evaluate(() => ({ files: document.querySelector('[data-viewer-files]').textContent, embed: document.querySelector('[data-embed]').textContent, focus: document.activeElement?.hasAttribute('data-embed-copy') ?? false }));
  await page.screenshot({ path: join(SHOTS, 'viewer360-done.png') });
  for (const d of downloads) writeFileSync(join(OUT, d.name.endsWith('.zip') ? 'package.zip' : 'single.html'), d.bytes);
  check('export', downloads.length === 2 && done.embed.startsWith('<iframe src="') && done.focus && errors.length === 0, { seconds: Math.round((Date.now() - t0) / 1000), downloads: downloads.map((d) => [d.name, d.bytes.length]), ...done, errors });
  await page.keyboard.press('Escape');
  const closed = await page.waitForSelector('[data-viewer-done]', { state: 'detached', timeout: 5000 }).then(() => true, () => false);
  // The queue's row says what it was.
  await page.locator('button', { hasText: /^Queue$/ }).first().click();
  const row = await page.waitForSelector('.queue-row', { timeout: 5000 }).then((x) => x.textContent(), () => '');
  check('export.queue', row.includes('_360.zip') && row.includes(`${VIEWS * RINGS} views`), { row });
  // The project's animation and cameras: still no clip, and the view is where it was.
  const undo = await page.evaluate(() => document.querySelector('.hdr-center .icon-btn')?.getAttribute('data-tip') ?? '');
  check('export.after', closed && /Undo/.test(undo) && !/camera|clip|animation/i.test(undo), { closed, undo });
  // In Spanish, in the dark theme: nothing is cut.
  await page.goto(`${URL_}/?example=1&theme=dark&mode=fast&lang=es&render=viewer`);
  await page.waitForSelector('[data-viewer-section]', { timeout: 90000 });
  await page.waitForTimeout(500);
  const es = await page.evaluate(() => ({
    title: document.querySelector('.rw-titlebar .seg button[aria-pressed="true"]')?.textContent ?? document.querySelector('.rw-titlebar').textContent,
    cut: [...document.querySelectorAll('.rw [data-viewer-section] .rw-ctrl, .rw [data-viewer-section] .rw-label, .rw-titlebar')].filter((x) => x.scrollWidth > x.clientWidth + 1).map((x) => x.textContent),
  }));
  check('es', /Visor 360°/.test(es.title) && es.cut.length === 0, es);
  await context.close();
}

// ------------------------------------------------------------------ the package on its own

const state = (page) =>
  page.evaluate(() => {
    const s = document.getElementById('v360-stage');
    return { frame: Number(s.dataset.frame), shown: Number(s.dataset.shown), zoom: Number(s.dataset.zoom), now: s.getAttribute('aria-valuenow'), text: s.getAttribute('aria-valuetext'), playing: s.dataset.playing === '1' };
  });
/** Waits until the canvas has the picture of view `i`, and says what it has. */
const shows = async (page, i) => {
  await page.waitForFunction((n) => Number(document.getElementById('v360-stage').dataset.shown) === n, i, { timeout: 4000 }).catch(() => {});
  const s = await state(page);
  return { ok: s.frame === i && s.shown === i, frame: s.frame, shown: s.shown };
};

async function openPage(browser, url, options = {}) {
  const context = await browser.newContext({ viewport: { width: 900, height: 600 }, ...options });
  const page = await context.newPage();
  const requests = [];
  const errors = [];
  context.on('request', (r) => requests.push(r.url()));
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await page.goto(url);
  return { context, page, requests, errors };
}

async function disk(browser, name, file) {
  const url = pathToFileURL(file).href;
  const { context, page, requests, errors } = await openPage(browser, url, { reducedMotion: 'reduce' });
  await page.waitForSelector('#v360[data-ready="1"]', { timeout: 30000 });
  const log = {};
  const bad = [];
  const want = async (what, i) => {
    const s = await shows(page, i);
    log[what] = s.shown;
    if (!s.ok) bad.push(`${what}: ${JSON.stringify(s)}, not ${i}`);
  };
  await want('start', 0);
  // The canvas really holds the picture of each view: as many different ones as views.
  const hashes = new Set();
  for (let i = 0; i < VIEWS; i++) {
    hashes.add(createHash('sha256').update(await page.locator('#v360-view').screenshot()).digest('hex'));
    await page.keyboard.press('ArrowRight');
  }
  log.pictures = hashes.size;
  if (hashes.size !== VIEWS) bad.push(`${hashes.size} different pictures of ${VIEWS}`);
  await want('a whole turn by keys', 0);
  // Dragging: the whole width is one turn; a quarter of it to the right, three views.
  const drag = async (dx, dy) => {
    await page.mouse.move(450, 250);
    await page.mouse.down();
    await page.mouse.move(450 + dx / 2, 250 + dy / 2, { steps: 4 });
    await page.mouse.move(450 + dx, 250 + dy, { steps: 4 });
    await page.mouse.up();
  };
  await drag(225, 0);
  await want('drag right', VIEWS / 4);
  await drag(-450, 0);
  await want('drag left, past the first', VIEWS - 3);
  await drag(0, 250);
  await want('drag down: from higher', VIEWS + VIEWS - 3);
  await page.keyboard.press('ArrowDown');
  await want('arrow down', VIEWS - 3);
  await page.keyboard.press('Home');
  await want('Home', 0);
  await page.keyboard.press('End');
  await want('End', VIEWS - 1);
  await page.keyboard.press('PageUp');
  await want('PageUp', 2);
  // The wheel: a notch is a view at 12 a turn.
  await page.mouse.move(450, 250);
  await page.mouse.wheel(0, 100);
  await want('wheel', 3);
  await page.mouse.wheel(0, -200);
  await want('wheel back', 1);
  // Buttons.
  await page.click('#v360-right');
  await want('button right', 2);
  await page.click('#v360-left');
  await want('button left', 1);
  await page.click('#v360-up');
  await want('button up', VIEWS + 1);
  await page.click('#v360-down');
  await want('button down', 1);
  // Zoom: keys, double click, and a drag that moves the picture instead of turning it.
  await page.keyboard.press('+');
  const z1 = (await state(page)).zoom;
  await drag(100, 0);
  const panned = await page.evaluate(() => document.getElementById('v360-view').style.transform);
  await want('a drag zoomed in does not turn', 1);
  await page.keyboard.press('0');
  const z0 = (await state(page)).zoom;
  await page.mouse.dblclick(600, 200);
  const z2 = (await state(page)).zoom;
  await page.mouse.dblclick(600, 200);
  log.zoom = [z1, z0, z2, (await state(page)).zoom, panned];
  if (!same(log.zoom.slice(0, 4), [1.5, 1, 2, 1]) || !/translate\(100px/.test(panned)) bad.push(`zoom ${JSON.stringify(log.zoom)}`);
  // Full screen, by its button; a screen reader hears where it is.
  await page.click('#v360-full');
  await page.waitForFunction(() => document.getElementById('v360-full').getAttribute('aria-label') === 'Leave full screen', null, { timeout: 4000 }).catch(() => {});
  log.full = await page.evaluate(() => [document.fullscreenElement?.id ?? null, document.getElementById('v360-full').getAttribute('aria-label')]);
  await page.click('#v360-full');
  await page.waitForFunction(() => document.fullscreenElement === null, null, { timeout: 4000 }).catch(() => {});
  if (!same(log.full, ['v360', 'Leave full screen'])) bad.push(`full screen ${JSON.stringify(log.full)}`);
  log.aria = [(await state(page)).now, (await state(page)).text];
  if (!same(log.aria, ['2', 'View 2 of 12, height 1 of 2'])) bad.push(`aria ${JSON.stringify(log.aria)}`);
  // prefers-reduced-motion: the package asked to turn by itself, and it did not; Space turns it all the same.
  log.still = !(await state(page)).playing;
  await page.evaluate(() => document.getElementById('v360-stage').focus());
  await page.keyboard.press('Space');
  log.space = (await state(page)).playing;
  await page.keyboard.press('Space');
  if (!log.still || !log.space) bad.push(`motion ${JSON.stringify([log.still, log.space])}`);
  // Small and tall: the controls and the picture stay inside.
  for (const size of [{ width: 280, height: 200 }, { width: 320, height: 800 }, { width: 1800, height: 500 }]) {
    await page.setViewportSize(size);
    const fits = await page.evaluate(() => {
      const all = [...document.querySelectorAll('#v360 button:not([hidden])')].map((b) => b.getBoundingClientRect());
      return document.documentElement.scrollWidth <= innerWidth && document.documentElement.scrollHeight <= innerHeight && all.every((r) => r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight);
    });
    if (!fits) bad.push(`does not fit ${size.width} × ${size.height}`);
  }
  const own = url.slice(0, url.lastIndexOf('/') + 1);
  const others = requests.filter((u) => !u.startsWith(own) && !u.startsWith('data:'));
  log.requests = { files: requests.filter((u) => u.startsWith('file:')).length, data: requests.filter((u) => u.startsWith('data:')).length, others };
  if (others.length > 0) bad.push('it asked for something else');
  check(`disk.${name}`, bad.length === 0 && errors.length === 0, { ...log, bad, errors });
  await context.close();
}

async function touch(browser, file) {
  const { context, page, errors } = await openPage(browser, pathToFileURL(file).href, { viewport: { width: 400, height: 700 }, hasTouch: true, isMobile: true, reducedMotion: 'reduce' });
  await page.waitForSelector('#v360[data-ready="1"]', { timeout: 30000 });
  const cdp = await context.newCDPSession(page);
  const send = (type, points) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points.map(([x, y], id) => ({ x, y, id })) });
  await send('touchStart', [[100, 300]]);
  for (const x of [130, 160, 200]) await send('touchMove', [[x, 300]]);
  await send('touchEnd', []);
  const turned = await shows(page, 3);
  await send('touchStart', [[150, 300]]);
  await send('touchStart', [[150, 300], [250, 300]]);
  for (const d of [20, 40, 50]) await send('touchMove', [[150 - d, 300], [250 + d, 300]]);
  await send('touchEnd', []);
  const z = (await state(page)).zoom;
  const after = await shows(page, 3);
  check('touch', turned.ok && z === 2 && after.ok && errors.length === 0, { turned, zoom: z, after, errors });
  await context.close();
}

async function calm(browser, file) {
  const url = pathToFileURL(file).href;
  const { context, page } = await openPage(browser, url, { reducedMotion: 'no-preference' });
  await page.waitForSelector('#v360[data-ready="1"]', { timeout: 30000 });
  const a = await state(page);
  await page.waitForTimeout(2500);
  const b = await state(page);
  await page.mouse.move(450, 250);
  await page.mouse.down();
  await page.mouse.up();
  const c = await state(page);
  await page.waitForTimeout(1500);
  const d = await state(page);
  check('calm', a.playing && b.frame !== a.frame && !c.playing && d.frame === c.frame && d.now === String((d.frame % VIEWS) + 1), { playing: a.playing, frames: [a.frame, b.frame, c.frame, d.frame] });
  await context.close();
}

async function inPage(browser, files, embed) {
  const seen = [];
  let slow = 0;
  const server = createServer((req, res) => {
    const path = decodeURIComponent(new URL(req.url, 'http://x').pathname).slice(1);
    seen.push(path);
    if (path === '') {
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.end(`<!doctype html><title>Shop</title><link rel="icon" href="data:,"><body style="margin:40px auto;max-width:760px;font:16px sans-serif"><h1>Bottle</h1>${embed}<p style="height:1500px">The rest of the page.</p>`);
      return;
    }
    const body = files[path];
    if (!body) {
      res.statusCode = 404;
      res.end();
      return;
    }
    res.setHeader('Content-Type', path.endsWith('.html') ? 'text/html; charset=utf-8' : path.endsWith('.jpg') ? 'image/jpeg' : 'text/plain');
    // Every picture after the first one takes its time, one after another.
    if (path.endsWith('.jpg') && !path.endsWith('/000.jpg')) setTimeout(() => res.end(body), 400 * ++slow);
    else res.end(body);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const { context, page, requests, errors } = await openPage(browser, `${origin}/`, { reducedMotion: 'reduce' });
  const frame = await (await page.waitForSelector('iframe')).contentFrame();
  await frame.waitForSelector('#v360-stage[data-shown="0"]', { timeout: 10000 });
  const early = await frame.evaluate(() => Number(document.getElementById('v360').dataset.loaded));
  const box = await (await page.$('iframe')).boundingBox();
  const mid = [box.x + box.width / 2, box.y + box.height / 2];
  // The wheel over a viewer nobody has clicked scrolls the shop's page.
  await page.mouse.move(...mid);
  await page.mouse.wheel(0, 100);
  await page.waitForTimeout(300);
  const scrolled = await page.evaluate(() => scrollY);
  const unturned = await frame.evaluate(() => Number(document.getElementById('v360-stage').dataset.frame));
  await page.evaluate(() => scrollTo(0, 0));
  // Half a turn while most of it is still coming: the nearest there is, then the one asked for.
  await page.mouse.down();
  await page.mouse.move(mid[0] + box.width / 2 - 10, mid[1], { steps: 3 });
  await page.mouse.up();
  const asked = await frame.evaluate(() => ({ frame: Number(document.getElementById('v360-stage').dataset.frame), shown: Number(document.getElementById('v360-stage').dataset.shown), loaded: Number(document.getElementById('v360').dataset.loaded) }));
  await frame.waitForSelector('#v360[data-ready="1"]', { timeout: 60000 });
  const later = await frame.evaluate(() => Number(document.getElementById('v360-stage').dataset.shown));
  await page.mouse.wheel(0, 100);
  await page.waitForTimeout(300);
  const clicked = await frame.evaluate(() => Number(document.getElementById('v360-stage').dataset.frame));
  const held = await page.evaluate(() => scrollY);
  await page.screenshot({ path: join(SHOTS, 'viewer360-page.png') });
  const foreign = requests.filter((u) => !u.startsWith(origin) && !u.startsWith('data:'));
  const extra = seen.filter((p) => p !== '' && !files[p]);
  check(
    'page',
    early < VIEWS * RINGS && scrolled > 0 && unturned === 0 && asked.frame === 6 && asked.loaded < VIEWS * RINGS && later === 6 && clicked === 7 && held === 0 && foreign.length === 0 && extra.length === 0 && errors.length === 0,
    { early, scrolled, unturned, asked, later, clicked, held, files: seen.length, foreign, extra, errors },
  );
  // What the policy is for: a request and a script of somebody else do not go through.
  let hits = 0;
  const other = createServer((_req, res) => {
    hits++;
    res.end();
  });
  await new Promise((r) => other.listen(0, '127.0.0.1', r));
  const track = `http://127.0.0.1:${other.address().port}/track.gif`;
  // The address answers when it is asked from outside the viewer.
  await page.evaluate((src) => new Promise((done) => Object.assign(new Image(), { onload: done, onerror: done, src })), track);
  const reachable = hits;
  const ran = await frame.evaluate(
    (src) =>
      new Promise((done) => {
        const s = document.createElement('script');
        s.textContent = 'window.__ran = true';
        document.body.appendChild(s);
        const i = new Image();
        i.onload = i.onerror = () => fetch('/').then(() => done('fetched'), () => done(window.__ran ? 'ran' : 'stopped'));
        i.src = src;
      }),
    track,
  );
  await page.waitForTimeout(200);
  check('policy', ran === 'stopped' && reachable === 1 && hits === reachable, { ran, reachable, hits });
  other.close();
  await context.close();
  server.close();
}

const browser = await chromium.launch({ executablePath: process.env.REPACKSHOT_CHROMIUM, headless: true, args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
try {
  if (!given) await exportPackage(browser);
  const from = given ? resolve(ROOT, given) : OUT;
  const files = unzipSync(new Uint8Array(readFileSync(join(from, 'package.zip'))));
  for (const [name, bytes] of Object.entries(files)) {
    const path = join(OUT, 'unpacked', name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, bytes);
  }
  const index = Object.keys(files).find((n) => n.endsWith('/index.html'));
  const folder = index.split('/')[0];
  const embed = new TextDecoder().decode(files[`${folder}/embed.txt`]).split('\n').find((l) => l.startsWith('<iframe'));
  check('zip', Object.keys(files).length === VIEWS * RINGS + 2 && !!embed, { files: Object.keys(files).length, folder, embed });
  const page = join(OUT, 'unpacked', index);
  const single = join(from, 'single.html');
  await disk(browser, 'zip', page);
  if (existsSync(single)) await disk(browser, 'single', single);
  await touch(browser, page);
  await calm(browser, page);
  await inPage(browser, Object.fromEntries(Object.entries(files).map(([n, b]) => [n, Buffer.from(b)])), embed);
} finally {
  await browser.close();
  writeFileSync(join(ROOT, 'out', 'viewer360-check.json'), JSON.stringify(results, null, 2));
}
console.log(failed === 0 ? 'all ok' : `${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
