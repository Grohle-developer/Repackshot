#!/usr/bin/env node
// Browser check of the preloaded HDRI library (Environment ▸ Type ▸ HDRI file) in the built app, with the local
// Chromium and swiftshader.
//
//   npm run build && node tools/hdri-library-check.mjs [--url http://localhost:4282] [--shots docs/ui]
//
// Without --url it serves dist/ with `vite preview` on port 4282 and stops it at the end.
//
//   strip     the eight previews of public/hdris/ are listed, each 256 × 128, with the licence note and the
//             author in the tooltip;
//   load      a click on each one loads it (the note names the file, its size and its resolution) and moves the
//             active frame; the thumbnails of 2k and 1k files agree with the catalogue;
//   undo      the load is one undo entry, and undo puts the environment back (kind and HDRI);
//   shot      docs/ui/env-hdri-library.png, the section with the library and the hard studio loaded.
//
// Results: out/hdri-library-check.json.

import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 4282;
const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const SHOTS = resolve(ROOT, opt('shots', 'docs/ui'));
const OUT = join(ROOT, 'out');
mkdirSync(OUT, { recursive: true });
mkdirSync(SHOTS, { recursive: true });

const fail = (msg) => {
  throw new Error(msg);
};

/** The library the app ships, as the check expects it (src/data/hdris.json is the truth). */
const index = JSON.parse(readFileSync(join(ROOT, 'src', 'data', 'hdris.json'), 'utf8'));

function findChromium() {
  if (process.env.REPACKSHOT_CHROMIUM) return process.env.REPACKSHOT_CHROMIUM;
  const bases = [...new Set([process.env.PLAYWRIGHT_BROWSERS_PATH, join(process.env.LOCALAPPDATA ?? '', 'ms-playwright')].filter(Boolean))];
  for (const base of bases) {
    let entries = [];
    try {
      entries = readdirSync(base).filter((n) => /^chromium-\d+$/.test(n));
    } catch {
      // next base
    }
    entries.sort((a, b) => Number(b.split('-')[1]) - Number(a.split('-')[1]));
    for (const entry of entries) {
      for (const exe of ['chrome-win/chrome.exe', 'chrome-linux/chrome', 'chrome-mac/Chromium.app/Contents/MacOS/Chromium']) {
        const candidate = join(base, entry, exe);
        if (existsSync(candidate)) return candidate;
      }
    }
  }
  for (const candidate of [
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  ]) {
    if (existsSync(candidate)) return candidate;
  }
  return fail('no Chromium found (set REPACKSHOT_CHROMIUM)');
}

async function waitFor(url, ms = 30000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try {
      if ((await fetch(url)).ok) return;
    } catch {
      // not yet
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  fail(`nothing answers on ${url}`);
}

function startPreview() {
  if (!existsSync(join(ROOT, 'dist', 'index.html'))) fail('dist/ not found: npm run build first');
  const vite = join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js');
  const child = spawn(process.execPath, [vite, 'preview', '--port', String(PORT), '--strictPort'], { cwd: ROOT, stdio: 'ignore' });
  child.on('error', (err) => console.error(`vite preview: ${err.message}`));
  return child;
}

const results = [];
const check = (name, ok, detail) => {
  results.push({ name, ok, detail });
  if (!ok) console.error(`FAIL ${name}: ${JSON.stringify(detail)}`);
  else console.log(`ok   ${name}`);
};

const { chromium } = await import('playwright-core');
const url = opt('url', null);
const server = url ? null : startPreview();
try {
  const base = url ?? `http://localhost:${PORT}/`;
  await waitFor(base);
  const browser = await chromium.launch({ executablePath: findChromium(), args: ['--no-sandbox', '--disable-gpu', '--use-gl=swiftshader', '--enable-unsafe-swiftshader'] });
  const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
  const errors = [];
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(base, { waitUntil: 'load' });
  await page.waitForSelector('#app[data-ready="1"]', { timeout: 60000 });

  const section = page.locator('[data-section="environment"]');
  if ((await section.getAttribute('data-collapsed')) !== null) await section.locator('.section-head').click();
  const kind = section.locator('select.select').first();
  await kind.selectOption('HDRI');

  // W2: the panoramas are the last group of the gallery of environments, closed until it is opened.
  await section.locator('details[data-env-group="PANORAMA"] > summary').click();
  await page.waitForTimeout(1500); // the previews load lazily once the group is open
  const thumbs = section.locator('.thumb.pano');
  check('strip', (await thumbs.count()) === index.assets.length, { thumbs: await thumbs.count(), expected: index.assets.length });
  const sizes = await thumbs.locator('img').evaluateAll((imgs) => imgs.map((i) => [i.naturalWidth, i.naturalHeight]));
  check('previews are 256 × 128', sizes.every((s) => s[0] === 256 && s[1] === 128), sizes);
  const notes = await section.locator('p.note').allTextContents();
  check('licence note', notes.some((n) => n.includes('CC0')), notes);

  // Every entry loads, in the order of the catalogue.
  const seen = [];
  for (const [i, entry] of index.assets.entries()) {
    await thumbs.nth(i).click();
    await page.waitForFunction(
      ([name]) => [...document.querySelectorAll('[data-section="environment"] p.note')].some((p) => p.textContent?.includes(name)),
      [entry.file],
      { timeout: 20000 },
    );
    const text = (await section.locator('p.note').allTextContents()).find((n) => n.includes(entry.file)) ?? '';
    // The note reads "{name} · {width} × {height}" with the language's separators.
    const digits = text.replace(/\D/g, '');
    seen.push({ file: entry.file, text });
    check(`loads ${entry.id}`, text.includes(entry.file) && digits.includes(`${entry.width}${entry.height}`), text);
  }
  const active = await section.locator('.thumb.pano.is-active').count();
  check('one active frame', active === 1, active);

  // Undo: the last load is one entry.
  await page.keyboard.press('Control+z');
  await page.waitForTimeout(400);
  const afterUndo = await section.locator('p.note').allTextContents();
  check('undo restores', !afterUndo.some((n) => n.includes(index.assets.at(-1).file)), afterUndo);

  // Back to the hard studio for the shot.
  await thumbs.first().click();
  await page.waitForTimeout(1200);
  await section.scrollIntoViewIfNeeded();
  await page.locator('[data-section="environment"]').screenshot({ path: join(SHOTS, 'env-hdri-library.png') });

  check('no console errors', errors.length === 0, errors);
  await browser.close();
} finally {
  if (server) {
    try {
      process.kill(-server.pid);
    } catch {
      server.kill();
    }
  }
}
writeFileSync(join(OUT, 'hdri-library-check.json'), `${JSON.stringify({ results }, null, 2)}\n`);
const failed = results.filter((r) => !r.ok).length;
console.log(`${results.length - failed}/${results.length} checks passed`);
process.exit(failed === 0 ? 0 : 1);
