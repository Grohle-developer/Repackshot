#!/usr/bin/env node
// Browser check of the import sheet's Missing files section in the built app, with the local Chromium and swiftshader.
//
//   npm run build && node tools/missing-files-check.mjs [--url http://localhost:4196] [--shots docs/ui]
//
// Without --url it serves dist/ with `vite preview` on port 4196 and stops it at the end. The fixture is the textured
// OBJ of tools/texture-fixtures.mjs (no binary images in the repository).
//
//   files    the OBJ chosen alone through Import model… shows Missing files: 1 with quad.mtl, no note repeating it,
//            and in the browser Choose files… and Ignore (no Search a folder…, which needs the desktop's dialogs).
//            Choose files… with the library reads the model again: the section lists the images the library names;
//            choosing them empties it, a toast says how many were found, and Import brings the Paint material with
//            its colour image.
//   ignore   the OBJ alone again: Ignore hides the section and Import brings the model without the library.
//   chrome   the section is achromatic in both themes, and speaks Spanish.
//
// Screenshots (docs/ui): import-missing-files.png (light, English), import-missing-files-dark.png (dark, Spanish).
// Results: out/missing-files-check.json.

import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { texturedObj } from './texture-fixtures.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 4196;
const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const SHOTS = resolve(ROOT, opt('shots', 'docs/ui'));
const OUT = join(ROOT, 'out');
const FIX = join(OUT, 'missing-files-fixtures');
mkdirSync(SHOTS, { recursive: true });
mkdirSync(FIX, { recursive: true });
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
  page.on('console', (m) => {
    const text = m.text();
    if (m.type() === 'error' && !text.startsWith('Failed to load resource')) errors.push(text);
  });
  await page.goto(`${BASE_URL}/?${query}`);
  await page.waitForSelector('#app[data-ready="1"]', { timeout: 60000 });
  return { page, context, errors };
}

const settle = (page, ms = 60) => page.evaluate((wait) => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, wait)))), ms);
const ok = (cond, text, failures) => {
  if (!cond) failures.push(text);
  return cond;
};

/** Every element under `selector` whose computed colours are not grey. */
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
        const s = getComputedStyle(el);
        for (const p of ['color', 'backgroundColor', 'borderTopColor', 'borderBottomColor', 'outlineColor']) if (!grey(s[p])) bad.push(`${el.className || el.tagName}: ${p} ${s[p]}`);
      }
    }
    return bad.slice(0, 10);
  }, selector);

const missingNames = (page) => page.evaluate(() => [...document.querySelectorAll('[data-missing-file]')].map((e) => e.getAttribute('data-missing-file')));

/** The fixture on disk: the OBJ, its library and its images. */
function writeFixture() {
  const { obj, mtl, images } = texturedObj();
  const objPath = join(FIX, 'quad.obj');
  const mtlPath = join(FIX, 'quad.mtl');
  writeFileSync(objPath, obj);
  writeFileSync(mtlPath, mtl);
  const imagePaths = Object.entries(images).map(([name, bytes]) => {
    const p = join(FIX, name);
    writeFileSync(p, bytes);
    return p;
  });
  return { objPath, mtlPath, imagePaths };
}

/** Chooses files through the button that opens the browser's file input. */
async function choose(page, button, files) {
  const chooser = page.waitForEvent('filechooser', { timeout: 30000 });
  await button.click();
  await (await chooser).setFiles(files);
  await settle(page, 250);
}

async function filesCheck(browser, fx) {
  const f = [];
  const log = {};
  const { page, context, errors } = await open(browser, 'theme=light&lang=en&mode=fast');
  await choose(page, page.getByRole('button', { name: /Import model/ }).first(), fx.objPath);
  await page.waitForSelector('[data-import-missing]:not([hidden])', { timeout: 60000 });
  log.first = await missingNames(page);
  ok(JSON.stringify(log.first) === JSON.stringify(['quad.mtl']), `the library is not what is missing: ${log.first}`, f);
  const head = await page.locator('.import-head').textContent();
  ok(!/were not among the files chosen/.test(head), 'a note repeats the missing library', f);
  ok((await page.locator('[data-missing="folder"]').count()) === 0, 'the browser offers Search a folder…', f);
  ok((await page.locator('[data-missing="ignore"]').count()) === 1, 'no Ignore', f);
  await page.locator('[data-import-sheet]').screenshot({ path: join(SHOTS, 'import-missing-files.png') });
  await choose(page, page.locator('[data-missing="files"]'), fx.mtlPath);
  await page.waitForFunction(() => document.querySelectorAll('[data-missing-file]').length > 1, null, { timeout: 30000 });
  log.second = await missingNames(page);
  ok(!log.second.includes('quad.mtl') && log.second.includes('paint colour.png'), `after the library: ${log.second}`, f);
  log.toast1 = await page.locator('.toast').last().textContent().catch(() => '');
  ok(/Found 1 of 1/.test(log.toast1 ?? ''), `the toast says: ${log.toast1}`, f);
  await choose(page, page.locator('[data-missing="files"]'), fx.imagePaths);
  // Gone from the screen, not only marked hidden (a display rule could keep an empty box drawn).
  await page.waitForSelector('[data-import-missing]', { state: 'hidden', timeout: 30000 });
  const box = await page.locator('[data-import-missing]').boundingBox();
  ok(box === null, `the empty section is still drawn: ${JSON.stringify(box)}`, f);
  log.toast2 = await page.locator('.toast').last().textContent().catch(() => '');
  ok(/Found \d+ of \d+/.test(log.toast2 ?? ''), `the toast says: ${log.toast2}`, f);
  const kept = await page.locator('[data-import-textures-kept]').getAttribute('data-import-textures-kept');
  ok(Number(kept) > 0, `no texture kept after finding them: ${kept}`, f);
  await page.getByRole('button', { name: /^Import$/ }).click();
  await page.waitForFunction(() => document.querySelectorAll('.tree-row').length > 0, null, { timeout: 60000 });
  ok(errors.length === 0, `errors in the page: ${errors.join(' | ')}`, f);
  await context.close();
  results.files = { ok: f.length === 0, failures: f, ...log };
  console.log(`files: ${f.length === 0 ? 'OK' : `FAILED\n  - ${f.join('\n  - ')}`}`);
}

async function ignoreCheck(browser, fx) {
  const f = [];
  const { page, context, errors } = await open(browser, 'theme=light&lang=en&mode=fast');
  await choose(page, page.getByRole('button', { name: /Import model/ }).first(), fx.objPath);
  await page.waitForSelector('[data-import-missing]:not([hidden])', { timeout: 60000 });
  await page.locator('[data-missing="ignore"]').click();
  await settle(page, 150);
  ok(!(await page.locator('[data-import-missing]').isVisible()), 'Ignore left the section on screen', f);
  await page.getByRole('button', { name: /^Import$/ }).click();
  await page.waitForFunction(() => document.querySelectorAll('.tree-row').length > 0, null, { timeout: 60000 });
  ok(errors.length === 0, `errors in the page: ${errors.join(' | ')}`, f);
  await context.close();
  results.ignore = { ok: f.length === 0, failures: f };
  console.log(`ignore: ${f.length === 0 ? 'OK' : `FAILED\n  - ${f.join('\n  - ')}`}`);
}

async function chromeCheck(browser, fx) {
  const f = [];
  const log = {};
  for (const theme of ['dark', 'light']) {
    const { page, context, errors } = await open(browser, `theme=${theme}&lang=es&mode=fast`);
    await choose(page, page.getByRole('button', { name: /Importar modelo/ }).first(), fx.objPath);
    await page.waitForSelector('[data-import-missing]:not([hidden])', { timeout: 60000 });
    log[theme] = await chromatic(page, '[data-import-missing]');
    ok(log[theme].length === 0, `${theme}: the section has colour: ${log[theme].join(' | ')}`, f);
    const text = await page.locator('[data-import-missing]').textContent();
    ok(/Archivos que faltan/.test(text) && /Elegir archivos/.test(text) && /Ignorar/.test(text), `${theme}: not in Spanish: ${text.slice(0, 120)}`, f);
    if (theme === 'dark') await page.locator('[data-import-sheet]').screenshot({ path: join(SHOTS, 'import-missing-files-dark.png') });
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
  const fx = writeFixture();
  const { chromium } = await import('playwright-core');
  browser = await chromium.launch({ executablePath: findChromium(), headless: true, args: ['--no-sandbox', '--disable-gpu', '--use-gl=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
  const only = opt('only', 'files,ignore,chrome').split(',');
  if (only.includes('files')) await filesCheck(browser, fx);
  if (only.includes('ignore')) await ignoreCheck(browser, fx);
  if (only.includes('chrome')) await chromeCheck(browser, fx);
  writeFileSync(join(OUT, 'missing-files-check.json'), JSON.stringify(results, null, 2));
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
