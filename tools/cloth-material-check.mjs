#!/usr/bin/env node
// Browser check of phase S9c in the built app (cloth for any material, and from the material itself), with the local
// Chromium and swiftshader, in Fast mode.
//
//   npm run engine:build && npm run build && node tools/cloth-material-check.mjs [--url http://localhost:4198] [--shots docs/ui]
//
// Without --url it serves dist/ with `vite preview` on port 4198 and stops it at the end.
//
//   any       a Box (the default material, nothing soft about it): its Material section has no Physics block; a right
//             click on its row ▸ Simulate as cloth makes it cloth in one undo step ("Undo: Simulate Box as cloth"), the
//             physics bar opens, and its Physics section has Cloth pressed with the cloth's fields, the new ones among
//             them (Folds, Damping, Friction).
//   material  a Plane given Denim from the catalogue: its Material section has the Physics block with Simulate physics
//             off and "Makes cloth of the 1 part(s) that wear this material"; switching it on is one undo step
//             ("Undo: Simulate physics of Denim"), the part is cloth, the block says so and shows how it moves: Moves
//             like Denim · 400 g/m², its weight, its stiffness and how it folds; a Folds of 0.3 reaches the part's
//             Physics section, and the Physics workspace says what Start will do ("Start simulates: 1 cloth part"); off
//             again, the part is static and the handles go.
//   chrome    the block is achromatic in both themes, and speaks Spanish.
//
// Screenshot (docs/ui): cloth-material.png (the Denim sheet's Material section with its Physics block on).
// Results: out/cloth-material-check.json.

import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 4198;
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

async function open(browser, query) {
  const context = await browser.newContext({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 1 });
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
const row = (page, name) => page.locator('.tree-row', { has: page.locator('.tree-name', { hasText: new RegExp(`^${name}$`) }) }).first();
const undoTip = (page) => page.locator('.hdr button[aria-label="Undo"], .hdr button[aria-label="Deshacer"]').first().getAttribute('data-tip');
const text = (page, selector) => page.evaluate((s) => document.querySelector(s)?.textContent ?? null, selector);
const BLOCK = '[data-field="material.cloth"]';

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

async function add(page, name, menu = 'Add') {
  await page.click('.brand-btn');
  await settle(page);
  await page.locator('.floating > .menu > .menu-item', { hasText: new RegExp(`^${menu}$`) }).hover();
  await settle(page, 150);
  await page.locator('.menu-sub .menu-item', { hasText: new RegExp(`^${name}$`) }).click();
  await settle(page, 300);
}

/** Gives the selection a catalogue material by its name, through the Material section's catalogue. */
async function assign(page, material, change = 'Change…') {
  const catalog = page.locator('.side-right .catalog');
  if ((await catalog.count()) === 0) await page.locator('.side-right .mat-card button', { hasText: change }).click();
  await settle(page, 200);
  await catalog.locator('input').first().fill(material);
  await settle(page, 300);
  await catalog.locator('button.thumb', { hasText: new RegExp(`^${material}$`) }).first().click();
  await settle(page, 500);
}

async function setSwitch(page, on) {
  const sw = page.locator(`${BLOCK} [data-field="material.simulate"]`);
  const now = (await sw.getAttribute('aria-checked')) === 'true' || (await sw.getAttribute('aria-pressed')) === 'true';
  if (now !== on) await sw.click();
  await settle(page, 300);
}

async function anyCheck(browser) {
  const f = [];
  const log = {};
  const { page, context, errors } = await open(browser, 'theme=dark&lang=en&mode=fast&tour=0');
  await add(page, 'Box');
  await row(page, 'Box').click();
  await settle(page, 200);
  log.block = await page.locator(BLOCK).count();
  ok(log.block === 0, 'a hard material shows the Physics block', f);
  await row(page, 'Box').click({ button: 'right' });
  await settle(page, 150);
  const item = page.locator('.floating .menu-item', { hasText: /^Simulate as cloth/ });
  ok((await item.count()) === 1, 'the part menu has no Simulate as cloth', f);
  await item.first().click();
  await settle(page, 400);
  log.undo = await undoTip(page);
  ok(/Simulate Box as cloth/.test(log.undo ?? ''), `the undo step: ${log.undo}`, f);
  log.drawer = await page.locator('.phys').count();
  ok(log.drawer === 1, 'the physics bar did not open', f);
  log.role = await page.evaluate(() => document.querySelector('[data-section="physics"] [data-field="phys.role"] [aria-pressed="true"], [data-section="physics"] [data-field="phys.role"] .is-active')?.textContent ?? null);
  ok(log.role === 'Cloth', `the role pressed: ${log.role}`, f);
  for (const k of ['cloth.fabric', 'cloth.stiffness', 'cloth.bending', 'cloth.damping', 'cloth.friction', 'cloth.thickness']) {
    const el = page.locator(`[data-section="physics"] [data-field="${k}"]`);
    ok((await el.count()) === 1 && (await el.isVisible()), `the Physics section has no ${k}`, f);
  }
  ok(errors.length === 0, `errors in the page: ${errors.join(' | ')}`, f);
  await context.close();
  results.any = { ok: f.length === 0, failures: f, ...log };
  console.log(`any: ${f.length === 0 ? 'OK' : `FAILED\n  - ${f.join('\n  - ')}`}`);
}

async function materialCheck(browser) {
  const f = [];
  const log = {};
  const { page, context, errors } = await open(browser, 'theme=dark&lang=en&mode=fast&tour=0');
  await add(page, 'Box');
  await add(page, 'Plane');
  await row(page, 'Plane').click();
  await settle(page, 200);
  await assign(page, 'Denim');
  log.name = await text(page, '.side-right .mat-name');
  ok(/Denim/.test(log.name ?? ''), `the plane's material: ${log.name}`, f);
  ok((await page.locator(BLOCK).count()) === 1, 'a fabric shows no Physics block', f);
  log.off = await text(page, `${BLOCK} [data-field="material.clothParts"]`);
  ok(/^Makes cloth of the 1 part\(s\) that wear this material$/.test(log.off ?? ''), `the block, off: ${log.off}`, f);
  ok(!(await page.locator(`${BLOCK} [data-field="material.clothHandles"]`).isVisible()), 'the handles show with the switch off', f);
  await setSwitch(page, true);
  log.undo = await undoTip(page);
  ok(/Simulate physics of Denim/.test(log.undo ?? ''), `the undo step: ${log.undo}`, f);
  log.on = await text(page, `${BLOCK} [data-field="material.clothParts"]`);
  ok(/^The 1 part\(s\) that wear this material are cloth/.test(log.on ?? ''), `the block, on: ${log.on}`, f);
  ok(await page.locator(`${BLOCK} [data-field="material.clothHandles"]`).isVisible(), 'no handles with the switch on', f);
  log.fabric = await page.locator(`${BLOCK} [data-field="material.fabric"]`).evaluate((el) => el.options[el.selectedIndex].textContent);
  ok(/^Denim · 400 g\/m²$/.test(log.fabric ?? ''), `it moves like: ${log.fabric}`, f);
  log.weight = await text(page, `${BLOCK} [data-field="material.weight"] .num-value`);
  ok(log.weight === '400', `its weight: ${log.weight}`, f);
  log.role = await page.evaluate(() => document.querySelector('[data-section="physics"] [data-field="phys.role"] [aria-pressed="true"], [data-section="physics"] [data-field="phys.role"] .is-active')?.textContent ?? null);
  ok(log.role === 'Cloth', `the part's role: ${log.role}`, f);
  // Folds 0.3 from the material reaches the part's own Physics section.
  const folds = page.locator(`${BLOCK} [data-field="material.bending"] .num`).first();
  await folds.scrollIntoViewIfNeeded();
  await folds.locator('.num-value').dblclick();
  await folds.locator('input').fill('0.3');
  await folds.locator('input').press('Enter');
  await settle(page, 300);
  log.folds = await text(page, '[data-section="physics"] [data-field="cloth.bending"] .num-value');
  ok(log.folds === '0.3', `Folds in the Physics section: ${log.folds}`, f);
  // WS4: the switch leaves the workspace where it is (the block is in the Material section); the Physics workspace
  // says what Start will do.
  ok((await page.locator('.app').getAttribute('data-workspace')) === 'render', 'Simulate physics left the Render workspace', f);
  await page.locator(BLOCK).scrollIntoViewIfNeeded();
  await page.mouse.move(700, 500);
  await settle(page, 400);
  await page.screenshot({ path: join(SHOTS, 'cloth-material.png') });
  await page.click('.ws-tab[data-workspace="physics"]');
  await settle(page, 300);
  log.plan = await text(page, '[data-field="phys.plan"]');
  ok(log.plan === 'Start simulates: 1 cloth part', `the physics bar: ${log.plan}`, f);
  await page.click('.ws-tab[data-workspace="render"]');
  await settle(page, 300);
  log.shot = 'cloth-material.png';
  // Off: static again, the handles go.
  await setSwitch(page, false);
  log.offAgain = await text(page, `${BLOCK} [data-field="material.clothParts"]`);
  ok(/^Makes cloth of the 1 part/.test(log.offAgain ?? ''), `off again: ${log.offAgain}`, f);
  log.roleOff = await page.evaluate(() => document.querySelector('[data-section="physics"] [data-field="phys.role"] [aria-pressed="true"], [data-section="physics"] [data-field="phys.role"] .is-active')?.textContent ?? null);
  ok(log.roleOff === 'Static', `the part's role, off: ${log.roleOff}`, f);
  ok(errors.length === 0, `errors in the page: ${errors.join(' | ')}`, f);
  await context.close();
  results.material = { ok: f.length === 0, failures: f, ...log };
  console.log(`material: ${f.length === 0 ? 'OK' : `FAILED\n  - ${f.join('\n  - ')}`}`);
}

async function chromeCheck(browser) {
  const f = [];
  const log = {};
  for (const theme of ['dark', 'light']) {
    const { page, context, errors } = await open(browser, `theme=${theme}&lang=es&mode=fast&tour=0`);
    await add(page, 'Plano', 'Añadir');
    await row(page, 'Plano').click();
    await settle(page, 200);
    await assign(page, 'Lino', 'Cambiar…');
    await setSwitch(page, true);
    const words = (await text(page, BLOCK)) ?? '';
    ok(/Simular físicas/.test(words) && /Se mueve como/.test(words) && /Pliegue/.test(words) && /son tela/.test(words), `${theme}: the block in Spanish: ${words.slice(0, 160)}`, f);
    log[theme] = await chromatic(page, BLOCK);
    ok(log[theme].length === 0, `${theme}: the block has colour: ${log[theme].join(' | ')}`, f);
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
  const only = opt('only', 'any,material,chrome').split(',');
  if (only.includes('any')) await anyCheck(browser);
  if (only.includes('material')) await materialCheck(browser);
  if (only.includes('chrome')) await chromeCheck(browser);
  writeFileSync(join(OUT, 'cloth-material-check.json'), JSON.stringify(results, null, 2));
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
