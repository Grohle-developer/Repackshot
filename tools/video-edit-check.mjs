#!/usr/bin/env node
// Browser check of phase WS3 in the built app (the Video workspace), with the local Chromium and swiftshader, the
// engine and the real WebCodecs: the footage is rendered here, cut, and exported.
//
//   npm run engine:build && npm run build && node tools/video-edit-check.mjs [--url http://localhost:4201] [--shots docs/ui] [--only edit,chrome]
//
// Without --url it serves dist/ with `vite preview` on port 4201 and stops it at the end.
//
//   edit    the Video tab is the fourth of five; with nothing rendered its footage says so and offers the way to
//           Animation. A 12-frame video and an image are rendered from the project; the footage lists both. On the
//           track: the video (+), the image (double click), the video again; the first clip gives the edit its
//           picture (160 × 90 at 24 fps); the image shortened to 1 s from the inspector, the last clip brought in
//           with a cross dissolve of 0.2 s that makes the edit 0.2 s shorter; the monitor shows the picture (not
//           the background) and, in the middle of the dissolve, a mix that is neither clip; S splits the first clip
//           at the playhead and undo joins it; an edge of the image dragged trims it; the first clip dragged past
//           the last goes last; a title is added and typed; Export video writes an .mp4 (a .webm where the browser
//           has no H.264 encoder) that lands in the footage
//           with the edit's frames, and plays.
//   chrome  the workspace is achromatic in both themes, and speaks Spanish.
//
// Screenshot (docs/ui): video-workspace.png (the edit with its footage, monitor, inspector and track).
// Results: out/video-edit-check.json.

import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 4201;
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

const undoTip = (page) => page.locator('.hdr button[aria-label="Undo"], .hdr button[aria-label="Deshacer"]').first().getAttribute('data-tip');
const clips = (page) => page.evaluate(() => [...document.querySelectorAll('.vt-clip')].map((c) => ({ id: c.dataset.clip, start: Number(c.dataset.start), end: Number(c.dataset.end), tr: c.dataset.transition, name: c.querySelector('.vt-name')?.textContent ?? '', kind: /\.(webm|mp4)$/.test(c.querySelector('.vt-name')?.textContent ?? '') ? 'video' : 'image' })));
const totalText = (page) => page.evaluate(() => document.querySelector('[data-field="video.total"]')?.textContent ?? '');
const timeText = (page) => page.evaluate(() => document.querySelector('[data-field="video.time"]')?.textContent ?? '');

async function setNumber(page, selector, value) {
  const el = page.locator(selector).first();
  await el.scrollIntoViewIfNeeded();
  await el.locator('.num-value').dblclick();
  await el.locator('input').fill(String(value));
  await el.locator('input').press('Enter');
  await settle(page, 200);
}

/** The monitor's picture as its mean colour and how many of its pixels are not the background's black. */
const monitor = (page) =>
  page.evaluate(async () => {
    await new Promise((r) => setTimeout(r, 700));
    const c = document.querySelector('.vmon-canvas');
    const px = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
    let lit = 0;
    const sum = [0, 0, 0];
    for (let i = 0; i < px.length; i += 4) {
      if (px[i] + px[i + 1] + px[i + 2] > 24) lit++;
      sum[0] += px[i];
      sum[1] += px[i + 1];
      sum[2] += px[i + 2];
    }
    const n = px.length / 4;
    return { w: c.width, h: c.height, lit: lit / n, mean: sum.map((v) => Math.round((v / n) * 10) / 10), t: Number(c.dataset.t) };
  });

/** Clicks the ruler at `t` seconds of the edit. */
async function seekTo(page, t) {
  const r = await box(page, '.vt-ruler');
  const pps = Number(await page.locator('.vt-scroll').getAttribute('data-px-per-s'));
  await page.mouse.click(r.x + t * pps, r.y + 8);
  await settle(page, 300);
}

/** Renders from the render window as it is set (Enter) and waits for its file. */
async function renderNow(page) {
  const [download] = await Promise.all([page.waitForEvent('download', { timeout: 600000 }), page.keyboard.press('Enter')]);
  return download.suggestedFilename();
}

async function editCheck(browser) {
  const f = [];
  const log = {};
  const { page, context, errors } = await open(browser, 'example=1&tour=0&mode=fast&workspace=video');
  await page.waitForFunction(() => !document.querySelectorAll('.hdr .seg button')[1]?.disabled, null, { timeout: 60000 }).catch(() => {});
  log.tabs = (await page.locator('.ws-tab').allTextContents()).map((x) => x.trim());
  ok(JSON.stringify(log.tabs) === JSON.stringify(['Render', 'Animation', 'Physics', 'Video', 'Queue']), `the tabs: ${JSON.stringify(log.tabs)}`, f);
  log.empty = await page.evaluate(() => ({
    zones: ['.vbin', '.vmon', '.vinsp', '.vt'].map((s) => document.querySelectorAll(`.dock ${s}`).length),
    footage: document.querySelector('[data-field="video.footageEmpty"]')?.textContent ?? null,
    monitor: getComputedStyle(document.querySelector('[data-field="video.empty"]')).display !== 'none',
    exportOff: document.querySelector('[data-action="video.exportBar"]').disabled,
    scene: getComputedStyle(document.querySelector('.vp')).visibility,
  }));
  ok(log.empty.zones.join() === '1,1,1,1' && /nothing to cut yet/.test(log.empty.footage ?? '') && log.empty.monitor && log.empty.exportOff && log.empty.scene === 'hidden', `the empty workspace: ${JSON.stringify(log.empty)}`, f);

  // The footage: a 12-frame video of the cap opening, and an image, rendered from the project.
  await page.click('[data-action="video.toAnimation"]');
  await settle(page, 300);
  await page.locator('.side-left .tree-row', { has: page.locator('.tree-name', { hasText: /^Cap$/ }) }).first().click();
  await settle(page, 200);
  await page.click('[data-quick="OPEN"]');
  await settle(page, 300);
  await page.click('[data-action="results.render"]');
  await page.waitForSelector('.rw');
  await page.locator('.rw .seg button', { hasText: 'Video' }).click();
  await settle(page, 200);
  await page.locator('.rw .seg button', { hasText: /^WebM VP/ }).click();
  await page.locator('.rw .seg button', { hasText: 'From–to' }).click();
  await setNumber(page, '.rw .num[aria-label="Range start"]', 1);
  await setNumber(page, '.rw .num[aria-label="Range end"]', 12);
  await setNumber(page, '.rw [data-section="rw.anim"] .num[aria-label="Width"]', 160);
  await setNumber(page, '.rw .num[aria-label="Samples"]', 2);
  log.videoFile = await renderNow(page);
  await page.waitForSelector('.results-item[data-kind="video"]', { timeout: 60000 });
  // The image: the render window again (it closed when the video started), in Image mode, small and quick.
  if ((await page.locator('.rw').count()) === 0) await page.locator('.hdr .render-btn').click();
  await page.waitForSelector('.rw');
  await page.locator('.rw .seg button', { hasText: /^Image$/ }).first().click();
  await settle(page, 300);
  await setNumber(page, '.rw .num[aria-label="Width"]', 160);
  await setNumber(page, '.rw .num[aria-label="Samples"]', 2);
  log.imageFile = await renderNow(page);
  await page.waitForFunction(() => document.querySelectorAll('.results-item').length === 2, null, { timeout: 60000 });
  await page.keyboard.press('Escape');
  await settle(page, 300);

  await tab(page, 'video').click();
  await settle(page, 400);
  log.footage = await page.evaluate(() => [...document.querySelectorAll('.vbin-item')].map((el) => ({ kind: el.dataset.kind, name: el.querySelector('.results-name')?.textContent, line: el.querySelector('.results-line')?.textContent })));
  ok(log.footage.length === 2 && log.footage.some((x) => x.kind === 'video' && x.name === log.videoFile && /^0\.5 s · 12 frames · 160 × 90$/.test(x.line ?? '')) && log.footage.some((x) => x.kind === 'image' && x.name === log.imageFile), `the footage: ${JSON.stringify(log.footage)}`, f);

  // On the track: the video, the image, the video again.
  await page.locator('.vbin-item[data-kind="video"] [data-action="video.add"]').click();
  await settle(page, 300);
  await page.locator('.vbin-item[data-kind="image"]').dblclick();
  await settle(page, 300);
  await page.locator('.vbin-item[data-kind="video"] [data-action="video.add"]').click();
  await settle(page, 400);
  log.added = { clips: await clips(page), total: await totalText(page), output: await page.locator('[data-field="video.output"]').textContent(), undo: await undoTip(page), used: await page.locator('.vbin-item[data-kind="video"]').getAttribute('data-used') };
  ok(log.added.clips.map((c) => c.kind).join() === 'video,image,video' && log.added.clips.map((c) => `${c.start}-${c.end}`).join() === '0-0.5,0.5-3.5,3.5-4', `the track: ${JSON.stringify(log.added.clips)}`, f);
  ok(log.added.total === '3 clips · 4 s · 96 frames' && log.added.output === '160 × 90 · 24 fps' && log.added.undo === 'Undo: Add clip' && log.added.used === '2', `after adding: ${JSON.stringify(log.added)}`, f);

  // The image: a second on screen, from the inspector.
  await page.locator('.vt-clip').nth(1).click({ position: { x: 100, y: 20 } });
  await settle(page, 300);
  log.inspClip = await page.evaluate(() => ({ head: document.querySelector('[data-field="video.clipHead"]')?.textContent, line: document.querySelector('[data-field="video.clipLine"]')?.textContent }));
  ok(log.inspClip.head === log.imageFile && /^3 s on screen · image/.test(log.inspClip.line ?? ''), `the inspector of the image: ${JSON.stringify(log.inspClip)}`, f);
  await setNumber(page, '.vinsp .num[aria-label="On screen"]', 1);
  // The last clip comes in with a cross dissolve of 0.2 s.
  await page.locator('.vt-clip').nth(2).click({ position: { x: 20, y: 20 } });
  await settle(page, 300);
  await page.locator('.vinsp [data-field="video.transition"]').selectOption('DISSOLVE');
  await settle(page, 300);
  await setNumber(page, '.vinsp .num[aria-label="Seconds of the transition"]', 0.2);
  log.cut = { clips: await clips(page), total: await totalText(page), undo: await undoTip(page), marks: await page.locator('.vt-tr.is-overlap').count() };
  ok(log.cut.clips.map((c) => `${c.start}-${c.end}`).join() === '0-0.5,0.5-1.5,1.3-1.8' && log.cut.clips[2].tr === 'DISSOLVE' && log.cut.marks === 1, `after the dissolve: ${JSON.stringify(log.cut.clips)}`, f);
  ok(log.cut.total === '3 clips · 1.8 s · 43 frames' && log.cut.undo === 'Undo: Change transition', `the edit: ${log.cut.total} / ${log.cut.undo}`, f);

  // The monitor: the picture of each clip, and in the middle of the dissolve a mix that is neither.
  await seekTo(page, 0.25);
  const m1 = await monitor(page);
  await seekTo(page, 1.0);
  const m2 = await monitor(page);
  await seekTo(page, 1.4);
  const mix = await monitor(page);
  await seekTo(page, 1.7);
  const m3 = await monitor(page);
  log.monitor = { m1, m2, mix, m3, time: await timeText(page) };
  ok(m1.w === 160 && m1.h === 90 && m1.lit > 0.9 && m2.lit > 0.9 && m3.lit > 0.9, `the monitor's pictures: ${JSON.stringify([m1, m2, m3])}`, f);
  ok(Math.abs(m1.t - 0.25) < 0.02 && Math.abs(mix.t - 1.4) < 0.02 && /^0:01\.7\d \/ 0:01\.80$/.test(log.monitor.time), `the playhead: ${m1.t}, ${mix.t}, ${log.monitor.time}`, f);

  // S splits the first clip at the playhead; undo joins it.
  await seekTo(page, 0.25);
  await page.locator('.vt-clip').first().click({ position: { x: 12, y: 20 } });
  await page.locator('.vt-scroll').focus();
  await page.keyboard.press('s');
  await settle(page, 300);
  log.split = { clips: (await clips(page)).map((c) => `${c.start}-${c.end}`), undo: await undoTip(page) };
  ok(log.split.clips.join() === '0-0.25,0.25-0.5,0.5-1.5,1.3-1.8' && log.split.undo === 'Undo: Split clip', `after S: ${JSON.stringify(log.split)}`, f);
  await page.keyboard.press('Control+z');
  await settle(page, 300);
  ok((await clips(page)).length === 3, 'undo did not join the split', f);

  // The image's end edge dragged to the left: it is trimmed, in one undo step. Selected first: the selected clip is
  // over its neighbours, and the clip after this one shares its last 0.2 s.
  await page.locator('.vt-clip').nth(1).click({ position: { x: 100, y: 20 } });
  await settle(page, 300);
  const before = (await clips(page))[1];
  const edge = await page.locator('.vt-clip').nth(1).locator('.vt-trim[data-edge="end"]').boundingBox();
  const pps = Number(await page.locator('.vt-scroll').getAttribute('data-px-per-s'));
  await page.mouse.move(edge.x + 3, edge.y + 20);
  await page.mouse.down();
  await page.mouse.move(edge.x + 3 - pps * 0.4, edge.y + 20, { steps: 5 });
  await page.mouse.up();
  await settle(page, 300);
  const after = (await clips(page))[1];
  log.trim = { before: before.end - before.start, after: after.end - after.start, undo: await undoTip(page) };
  ok(Math.abs(log.trim.after - 0.6) < 0.05 && log.trim.undo === 'Undo: Edit clip', `the trim: ${JSON.stringify(log.trim)}`, f);

  // The first clip dragged past the last: it goes last.
  const first = await page.locator('.vt-clip').first().boundingBox();
  const lanes = await box(page, '.vt-lanes');
  await page.mouse.move(first.x + first.width / 2, first.y + 20);
  await page.mouse.down();
  await page.mouse.move(lanes.x + 1.7 * pps, first.y + 20, { steps: 8 });
  await page.mouse.up();
  await settle(page, 300);
  log.moved = { kinds: (await clips(page)).map((c) => c.kind), undo: await undoTip(page) };
  ok(log.moved.kinds.join() === 'image,video,video' && log.moved.undo === 'Undo: Move clip', `after the drag: ${JSON.stringify(log.moved)}`, f);
  await page.keyboard.press('Control+z');
  await settle(page, 300);

  // A title.
  await seekTo(page, 0.1);
  await page.click('[data-action="video.addTitle"]');
  await settle(page, 300);
  await page.locator('.vinsp [data-field="video.titleText"]').fill('Example bottle');
  await page.locator('.vinsp [data-field="video.titleText"]').press('Enter');
  await settle(page, 400);
  log.title = { lane: await page.locator('.vt-title').allTextContents(), head: await page.locator('.vinsp .vhead').textContent() };
  ok(log.title.lane.length === 1 && /Example bottle/.test(log.title.lane[0]) && log.title.head === 'Title', `the title: ${JSON.stringify(log.title)}`, f);
  const withTitle = await monitor(page);
  log.titlePicture = withTitle.mean;

  await page.locator('.vt-clip').nth(2).click({ position: { x: 20, y: 20 } });
  await settle(page, 300);
  await seekTo(page, 1.0);
  await page.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());
  await page.mouse.move(700, 990);
  await settle(page, 700);
  await page.screenshot({ path: join(SHOTS, 'video-workspace.png') });
  log.shot = 'video-workspace.png';

  // Export: a .webm of the edit, which lands in the footage as a video of its seconds and frames.
  const expected = await totalText(page);
  const [download] = await Promise.all([page.waitForEvent('download', { timeout: 600000 }), page.click('[data-action="video.exportBar"]')]);
  log.exported = download.suggestedFilename();
  // MP4 where this browser encodes H.264, WebM otherwise.
  ok(/^Untitled_video\.(mp4|webm)$/.test(log.exported), `the exported file: ${log.exported}`, f);
  await page.waitForFunction(() => document.querySelectorAll('.vbin-item[data-kind="video"]').length === 2, null, { timeout: 60000 });
  await settle(page, 500);
  log.afterExport = { footage: await page.evaluate(() => [...document.querySelectorAll('.vbin-item')].map((el) => `${el.querySelector('.results-name')?.textContent} | ${el.querySelector('.results-line')?.textContent}`)), expected, exporting: await page.locator('[data-field="video.exporting"]').count() };
  const m = /· ([\d.]+) s · (\d+) frames$/.exec(expected);
  ok(!!m && log.afterExport.footage.some((x) => x.startsWith(`${log.exported} | `) && x.includes(` s · ${m[2]} frames · 160 × 90`)) && log.afterExport.exporting === 0, `after the export: ${JSON.stringify(log.afterExport)}`, f);
  // It plays (its frames decode at the edit's size) from the project's results.
  await tab(page, 'animation').click();
  await settle(page, 500);
  log.resultsBox = await page.evaluate(() => ({ workspace: document.querySelector('.app')?.dataset.workspace, names: [...document.querySelectorAll('.results-box .results-item .results-name')].map((e) => e.textContent) }));
  ok(log.resultsBox.names.includes(log.exported), `the project's results after the export: ${JSON.stringify(log.resultsBox)}`, f);
  if (log.resultsBox.names.includes(log.exported)) await page.locator('.results-box .results-item').nth(log.resultsBox.names.indexOf(log.exported)).locator('.results-open').click();
  await page.waitForFunction(() => (document.querySelector('.results-video')?.readyState ?? 0) >= 1, null, { timeout: 30000 }).catch(() => {});
  await settle(page, 500);
  log.plays = await page.evaluate(() => ((v) => ({ w: v.videoWidth, h: v.videoHeight, duration: Number.isFinite(v.duration) ? Math.round(v.duration * 100) / 100 : null }))(document.querySelector('.results-video')));
  ok(log.plays.w === 160 && log.plays.h === 90 && (log.plays.duration === null || (!!m && Math.abs(log.plays.duration - Number(m[1])) < 0.15)), `the exported video: ${JSON.stringify(log.plays)}`, f);
  ok(errors.length === 0, `errors in the page: ${errors.join(' | ')}`, f);
  await context.close();
  results.edit = { ok: f.length === 0, failures: f, ...log };
  console.log(`edit: ${f.length === 0 ? 'OK' : `FAILED\n  - ${f.join('\n  - ')}`}`);
}

async function chromeCheck(browser) {
  const f = [];
  const log = {};
  for (const theme of ['dark', 'light']) {
    const { page, context, errors } = await open(browser, `theme=${theme}&lang=es&mode=fast&tour=0&example=1&workspace=video`);
    await settle(page, 300);
    const words = (await page.evaluate(() => document.querySelector('.video')?.textContent ?? '')) ?? '';
    ok(/Material/.test(words) && /Ir a Animación/.test(words) && /Exportar vídeo/.test(words) && /Dividir/.test(words) && /Títulos/.test(words) && /Fondo/.test(words), `${theme}: the workspace in Spanish: ${words.slice(0, 220)}`, f);
    log[`${theme}Tab`] = (await tab(page, 'video').textContent())?.trim();
    ok(log[`${theme}Tab`] === 'Vídeo', `${theme}: the tab: ${log[`${theme}Tab`]}`, f);
    log[theme] = await chromatic(page, '.video');
    ok(log[theme].length === 0, `${theme}: colour in the Video workspace: ${log[theme].join(' | ')}`, f);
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
  const only = opt('only', 'edit,chrome').split(',');
  if (only.includes('edit')) await editCheck(browser);
  if (only.includes('chrome')) await chromeCheck(browser);
  writeFileSync(join(OUT, 'video-edit-check.json'), JSON.stringify(results, null, 2));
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
