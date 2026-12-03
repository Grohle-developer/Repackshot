#!/usr/bin/env node
// Browser check of phase WS4 in the built app (the Physics workspace), with the local Chromium and swiftshader, in
// Fast mode; the run check needs the engine (public/engine/rt.wasm).
//
//   npm run engine:build && npm run build && node tools/physics-workspace-check.mjs [--url http://localhost:4202] [--shots docs/ui] [--only setup,run,chrome]
//
// Without --url it serves dist/ with `vite preview` on port 4202 and stops it at the end.
//
//   setup   the workspace's right panel is the physics of the selection, not the inspector. With nothing selected:
//           the simulation as a whole (Stop after 30 s, Everything falls, Nothing moves, the scene's weather), the
//           actions of the dock disabled and saying to select a part, and the table empty with the seven parts of the
//           example still. Everything falls makes the bottle's five parts bodies in one undo step (the table lists
//           them, the bar says what Start simulates); Nothing moves gives them back. With the Cap selected: eight
//           presets; Rubber sets its friction and bounciness (the fields show them) in one undo step and is pressed;
//           made Dynamic, its row in the table carries the preset and its numbers, and a click on a row selects its
//           part; From the material gives the numbers back. Stop after takes 5 s.
//   run     with everything falling and Stop after 1 s, Start runs the simulator: it reports the bodies, stops by
//           itself at rest or at 1 s of simulated time, never later. WS5: before the run the dock says nothing is
//           recorded; after it, the Recording row says what was (its seconds, its frames, 5 bodies), Play moves
//           through it, and Render animation… opens the render window in Animation mode with the recording's
//           range; a small video of it is rendered by the engine and lands in the project's results with the
//           recording's frames. Reset puts the parts back and takes the recording away.
//   chrome  the panel, the actions and the table are achromatic in both themes, and speak Spanish.
//
// Screenshots (docs/ui): physics-workspace.png (the bottle's parts as bodies, the Cap selected and behaving like
// rubber), physics-recording.png (WS5: the parts fallen, the Recording row with its playhead part of the way).
// Results: out/physics-workspace-check.json.

import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 4202;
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
const text = (page, selector) => page.evaluate((s) => document.querySelector(s)?.textContent ?? null, selector);
const treeRow = (page, name) => page.locator('.side-left .tree-row', { has: page.locator('.tree-name', { hasText: new RegExp(`^${name}$`) }) }).first();
const table = (page) =>
  page.evaluate(() => {
    const out = {};
    for (const g of document.querySelectorAll('.physw-group')) out[g.dataset.group] = [...g.querySelectorAll('.physw-row')].map((r) => [...r.children].map((c) => c.textContent.trim()).filter(Boolean).join(' | '));
    out.statics = document.querySelector('[data-field="physw.statics"]')?.textContent ?? null;
    return out;
  });
const fieldValue = (page, name) => page.evaluate((n) => document.querySelector(`.side-right [data-field="${n}"] .num-value`)?.textContent ?? null, name);

async function setupCheck(browser) {
  const f = [];
  const log = {};
  const { page, context, errors } = await open(browser, 'example=1&tour=0&mode=fast&workspace=physics');
  await settle(page, 300);
  log.world = await page.evaluate(() => ({
    panel: document.querySelector('.side-right .physw-panel')?.dataset.physw ?? null,
    inspector: document.querySelectorAll('.side-right [data-section="product"]').length,
    stop: document.querySelector('[data-field="physw.stopAfter"] .num-value')?.textContent ?? null,
    fall: !document.querySelector('[data-action="physw.allFall"]').disabled,
    still: document.querySelector('[data-action="physw.noneMove"]').disabled,
    weather: document.querySelectorAll('.side-right [data-section="ambient"]').length,
    actions: [...document.querySelectorAll('.physw-actions .btn')].map((b) => `${b.dataset.action}:${b.disabled ? 0 : 1}`),
    what: document.querySelector('[data-field="physw.selection"]')?.textContent ?? null,
  }));
  ok(log.world.panel === 'world' && log.world.inspector === 0 && log.world.stop === '30' && log.world.fall && log.world.still && log.world.weather === 1, `the panel with nothing selected: ${JSON.stringify(log.world)}`, f);
  ok(log.world.actions.join() === 'physw.drop:0,physw.drape:0,physw.asCloth:0,physw.toLiquid:0,physw.toSource:0' && /Select a part/.test(log.world.what ?? ''), `the actions with nothing selected: ${JSON.stringify(log.world.actions)} ${log.world.what}`, f);
  log.empty = await table(page);
  ok(log.empty.bodies.length === 0 && log.empty.cloth.length === 0 && log.empty.liquids.length === 0 && /^7 parts stay still/.test(log.empty.statics ?? ''), `the table of a still scene: ${JSON.stringify(log.empty)}`, f);

  // Everything falls, and back.
  await page.click('[data-action="physw.allFall"]');
  await settle(page, 400);
  log.fall = { table: await table(page), undo: await undoTip(page), plan: await text(page, '[data-field="phys.plan"]') };
  ok(log.fall.table.bodies.length === 5 && /^2 parts stay still/.test(log.fall.table.statics ?? '') && log.fall.undo === 'Undo: Everything falls' && /5 dynamic parts/.test(log.fall.plan ?? ''), `after Everything falls: ${JSON.stringify(log.fall)}`, f);
  await page.click('[data-action="physw.noneMove"]');
  await settle(page, 400);
  log.none = { bodies: (await table(page)).bodies.length, undo: await undoTip(page) };
  ok(log.none.bodies === 0 && log.none.undo === 'Undo: Nothing moves', `after Nothing moves: ${JSON.stringify(log.none)}`, f);

  // The Cap: its presets, its numbers, its row.
  await treeRow(page, 'Cap').click();
  await settle(page, 300);
  log.cap = await page.evaluate(() => ({
    panel: document.querySelector('.side-right .physw-panel')?.dataset.physw ?? null,
    presets: [...document.querySelectorAll('.body-preset')].map((b) => b.textContent.trim()),
    pressed: document.querySelectorAll('.body-preset[aria-pressed="true"]').length,
    material: document.querySelector('[data-action="physw.fromMaterial"]').disabled,
    what: document.querySelector('[data-field="physw.selection"]')?.textContent ?? null,
    actions: [...document.querySelectorAll('.physw-actions .btn')].filter((b) => !b.disabled).length,
    section: document.querySelectorAll('.side-right [data-section="physics"] [data-field="phys.role"]').length,
    materialSection: document.querySelectorAll('.side-right .mat-card').length,
  }));
  ok(log.cap.panel === 'selection' && log.cap.presets.join() === 'Rubber,Plastic,Wood,Metal,Glass,Stone,Foam,Cardboard' && log.cap.pressed === 0 && log.cap.material, `the Cap's presets: ${JSON.stringify(log.cap)}`, f);
  ok(log.cap.what === 'Cap' && log.cap.actions === 5 && log.cap.section === 1 && log.cap.materialSection === 0, `the Cap's panel and actions: ${JSON.stringify(log.cap)}`, f);
  await page.click('.body-preset[data-preset="RUBBER"]');
  await settle(page, 300);
  log.rubber = { pressed: await page.locator('.body-preset[aria-pressed="true"]').textContent(), friction: await fieldValue(page, 'phys.friction'), bounciness: await fieldValue(page, 'phys.bounciness'), undo: await undoTip(page) };
  ok(log.rubber.pressed === 'Rubber' && log.rubber.friction === '0.9' && log.rubber.bounciness === '0.8' && log.rubber.undo === 'Undo: How Cap behaves', `after Rubber: ${JSON.stringify(log.rubber)}`, f);
  await page.locator('.side-right [data-field="phys.role"] button', { hasText: /^Dynamic$/ }).click();
  await settle(page, 400);
  log.row = (await table(page)).bodies;
  ok(log.row.length === 1 && /^Cap · Rubber \| 1,100 kg\/m³ \| 0\.9 \| 0\.8$/.test(log.row[0]), `the Cap's row: ${JSON.stringify(log.row)}`, f);
  // A click on a row selects its part (from another selection).
  await treeRow(page, 'Body').click();
  await settle(page, 200);
  await page.locator('.physw-row[data-kind="body"]').first().click();
  await settle(page, 300);
  log.picked = { what: await text(page, '[data-field="physw.selection"]'), selected: await page.locator('.physw-row.is-selected').count() };
  ok(log.picked.what === 'Cap' && log.picked.selected === 1, `a click on the row: ${JSON.stringify(log.picked)}`, f);
  // Nothing hovered, focused or announced in the picture.
  await page.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());
  await page.mouse.move(700, 990);
  await page.waitForFunction(() => document.querySelectorAll('.toast').length === 0, null, { timeout: 15000 }).catch(() => {});
  await settle(page, 500);
  await page.screenshot({ path: join(SHOTS, 'physics-workspace.png') });
  log.shot = 'physics-workspace.png';
  await page.click('[data-action="physw.fromMaterial"]');
  await settle(page, 300);
  log.back = { pressed: await page.locator('.body-preset[aria-pressed="true"]').count(), friction: await fieldValue(page, 'phys.friction') };
  ok(log.back.pressed === 0 && log.back.friction === '0.5', `From the material: ${JSON.stringify(log.back)}`, f);

  // Stop after.
  await page.keyboard.press('Escape');
  await page.locator('.vp').click({ position: { x: 40, y: 300 } }).catch(() => {});
  await page.evaluate(() => document.querySelector('.crumb')?.click());
  await settle(page, 300);
  const stop = page.locator('[data-field="physw.stopAfter"] .num').first();
  if ((await stop.count()) === 1) {
    await stop.locator('.num-value').dblclick();
    await stop.locator('input').fill('5');
    await stop.locator('input').press('Enter');
    await settle(page, 300);
  }
  log.stop = { value: await text(page, '[data-field="physw.stopAfter"] .num-value'), undo: await undoTip(page) };
  ok(log.stop.value === '5' && log.stop.undo === 'Undo: Change the simulation', `Stop after: ${JSON.stringify(log.stop)}`, f);
  ok(errors.length === 0, `errors in the page: ${errors.join(' | ')}`, f);
  await context.close();
  results.setup = { ok: f.length === 0, failures: f, ...log };
  console.log(`setup: ${f.length === 0 ? 'OK' : `FAILED\n  - ${f.join('\n  - ')}`}`);
}

async function runCheck(browser) {
  const f = [];
  const log = {};
  const { page, context, errors } = await open(browser, 'example=1&tour=0&mode=fast&workspace=physics');
  await page.waitForFunction(() => !document.querySelectorAll('.hdr .seg button')[1]?.disabled, null, { timeout: 60000 }).catch(() => {});
  const stop = page.locator('[data-field="physw.stopAfter"] .num').first();
  await stop.locator('.num-value').dblclick();
  await stop.locator('input').fill('1');
  await stop.locator('input').press('Enter');
  await settle(page, 200);
  await page.click('[data-action="physw.allFall"]');
  await settle(page, 300);
  log.before = await page.evaluate(() => ({ row: document.querySelector('.physw-rec-row')?.dataset.recording ?? null, note: document.querySelector('[data-field="physw.noRecording"]')?.textContent ?? null }));
  ok(log.before.row === 'none' && /Nothing recorded yet/.test(log.before.note ?? ''), `the Recording row before a run: ${JSON.stringify(log.before)}`, f);
  await page.click('[data-action="phys.start"]');
  await page.waitForFunction(() => /Running|En marcha/.test(document.querySelector('[data-field="phys.state"]')?.textContent ?? ''), null, { timeout: 60000 }).catch(() => {});
  log.running = { state: await text(page, '[data-field="phys.state"]'), badge: await page.locator('.ws-tab[data-workspace="physics"] .badge').textContent() };
  await page.waitForFunction(() => document.querySelector('[data-action="phys.start"]') && !document.querySelector('[data-action="phys.start"]').disabled && /stopped|Stopped|rest/.test(document.querySelector('[data-field="phys.state"]')?.textContent ?? ''), null, { timeout: 120000 });
  log.ended = { state: await text(page, '[data-field="phys.state"]'), time: await text(page, '[data-field="phys.time"]'), awake: await text(page, '[data-field="phys.awake"]'), undo: await undoTip(page) };
  const simulated = Number((/([\d.]+)/.exec(log.ended.time ?? '') ?? [])[1]);
  ok(/everything is at rest|after 1 s of simulated time/.test(log.ended.state ?? ''), `how the run ended: ${JSON.stringify(log.ended)}`, f);
  ok(Number.isFinite(simulated) && simulated > 0 && simulated <= 1.01, `the simulated time with Stop after 1 s: ${log.ended.time}`, f);
  ok(/of 5/.test(log.ended.awake ?? ''), `the bodies the simulator reported: ${log.ended.awake}`, f);
  // WS5: the recording, from here.
  await settle(page, 400);
  const rec = () =>
    page.evaluate(() => {
      const row = document.querySelector('.physw-rec-row');
      return { row: row?.dataset.recording ?? null, from: Number(row?.dataset.from), to: Number(row?.dataset.to), line: document.querySelector('[data-field="physw.recordingLine"]')?.textContent ?? null, at: document.querySelector('[data-field="physw.recordingTime"] .num-value')?.textContent ?? null };
    });
  log.recorded = await rec();
  const frames = log.recorded.to - log.recorded.from + 1;
  ok(log.recorded.row === 'ready' && log.recorded.from === 1 && frames >= 2 && frames <= 25 && new RegExp(`s · ${frames} frames · 5 bodies$`).test(log.recorded.line ?? ''), `the Recording row after the run: ${JSON.stringify(log.recorded)}`, f);
  // Play moves through it; pressed again, it stops where it is.
  await page.click('[data-action="physw.playRecording"]');
  await settle(page, 350);
  await page.click('[data-action="physw.playRecording"]');
  await settle(page, 300);
  log.played = (await rec()).at;
  ok(Number(log.played) > 0 && Number(log.played) <= simulated + 0.05, `the playhead after playing a moment: ${log.played} s of ${simulated}`, f);
  await page.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());
  await page.mouse.move(700, 990);
  await settle(page, 500);
  await page.screenshot({ path: join(SHOTS, 'physics-recording.png') });
  log.shot = 'physics-recording.png';
  // Render animation…: the render window, in Animation mode, its range the recording's.
  await page.click('[data-action="physw.renderRecording"]');
  await page.waitForSelector('.rw');
  await settle(page, 300);
  log.window = await page.evaluate(() => ({
    pressed: [...document.querySelectorAll('.rw .seg button[aria-pressed="true"]')].map((b) => b.textContent.trim()),
    from: document.querySelector('.rw .num[aria-label="Range start"] .num-value')?.textContent ?? null,
    to: document.querySelector('.rw .num[aria-label="Range end"] .num-value')?.textContent ?? null,
  }));
  ok(log.window.pressed.includes('Animation') && log.window.pressed.includes('From–to') && Number(log.window.from) === log.recorded.from && Number(log.window.to) === log.recorded.to, `the render window from the recording: ${JSON.stringify(log.window)}`, f);
  // A small video of it, for real.
  const setNumber = async (selector, value) => {
    const el = page.locator(selector).first();
    await el.scrollIntoViewIfNeeded();
    await el.locator('.num-value').dblclick();
    await el.locator('input').fill(String(value));
    await el.locator('input').press('Enter');
    await settle(page, 150);
  };
  await page.locator('.rw .seg button', { hasText: 'Video' }).click();
  await settle(page, 200);
  await setNumber('.rw [data-section="rw.anim"] .num[aria-label="Width"]', 160);
  await setNumber('.rw .num[aria-label="Samples"]', 2);
  const [download] = await Promise.all([page.waitForEvent('download', { timeout: 600000 }), page.locator('[data-render-window] .rw-foot .btn-primary').click()]);
  log.file = download.suggestedFilename();
  await page.keyboard.press('Escape');
  await page.click('.ws-tab[data-workspace="animation"]');
  await page.waitForSelector('.results-item[data-kind="video"]', { timeout: 60000 });
  log.result = await page.evaluate(() => ({ name: document.querySelector('.results-item .results-name')?.textContent ?? null, line: document.querySelector('.results-item .results-line')?.textContent ?? null }));
  ok(/\.(mp4|webm)$/.test(log.file) && log.result.name === log.file && new RegExp(` s · ${frames} frames · 160 × 90$`).test(log.result.line ?? ''), `the rendered recording: ${log.file} ${JSON.stringify(log.result)}`, f);
  await page.click('.ws-tab[data-workspace="physics"]');
  await settle(page, 300);
  // Reset puts the parts back and takes the run's clips away, and the recording with them.
  await page.click('[data-action="phys.reset"]');
  await settle(page, 400);
  log.reset = { undo: await undoTip(page), row: (await rec()).row };
  ok(log.reset.undo === 'Undo: Reset the simulation' && log.reset.row === 'none', `after Reset: ${JSON.stringify(log.reset)}`, f);
  ok(errors.length === 0, `errors in the page: ${errors.join(' | ')}`, f);
  await context.close();
  results.run = { ok: f.length === 0, failures: f, ...log };
  console.log(`run: ${f.length === 0 ? 'OK' : `FAILED\n  - ${f.join('\n  - ')}`}`);
}

async function chromeCheck(browser) {
  const f = [];
  const log = {};
  for (const theme of ['dark', 'light']) {
    const { page, context, errors } = await open(browser, `theme=${theme}&lang=es&mode=fast&tour=0&example=1&workspace=physics`);
    await settle(page, 300);
    await page.click('[data-action="physw.allFall"]');
    await settle(page, 300);
    const bad = [...(await chromatic(page, '.side-right .physw')), ...(await chromatic(page, '.dock'))];
    const world = (await page.evaluate(() => `${document.querySelector('.side-right .physw')?.textContent ?? ''} | ${document.querySelector('.dock')?.textContent ?? ''}`)) ?? '';
    ok(/Parar tras/.test(world) && /Todo cae/.test(world) && /Nada se mueve/.test(world) && /Cuerpos/.test(world) && /Telas/.test(world) && /Líquidos/.test(world) && /Dejar caer/.test(world), `${theme}: the workspace in Spanish: ${world.slice(0, 200)}`, f);
    await treeRow(page, 'Tapón').click().catch(() => {});
    await settle(page, 300);
    const sel = (await page.evaluate(() => document.querySelector('.side-right .physw')?.textContent ?? '')) ?? '';
    ok(/Se comporta como/.test(sel) && /Goma/.test(sel) && /Según el material/.test(sel), `${theme}: the selection's panel in Spanish: ${sel.slice(0, 160)}`, f);
    bad.push(...(await chromatic(page, '.side-right .physw')));
    log[theme] = bad;
    ok(bad.length === 0, `${theme}: colour in the Physics workspace: ${bad.join(' | ')}`, f);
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
  const only = opt('only', 'setup,run,chrome').split(',');
  if (only.includes('setup')) await setupCheck(browser);
  if (only.includes('run')) await runCheck(browser);
  if (only.includes('chrome')) await chromeCheck(browser);
  writeFileSync(join(OUT, 'physics-workspace-check.json'), JSON.stringify(results, null, 2));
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
