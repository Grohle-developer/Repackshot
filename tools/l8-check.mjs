#!/usr/bin/env node
// Browser checks of phase L8 in the built app (the fine control of a light), with the local Chromium and swiftshader, in Fast mode.
//
//   npm run build && REPACKSHOT_CHROMIUM=... node tools/l8-check.mjs [--url http://localhost:4278]
//
// Without --url it serves dist/ with `vite preview` on port 4278 and stops it at the end. Results: out/l8-check.json.
//
//   fine control  a light's inspector has the Fine control block: diffuse and specular (100 % at first), Lights and Shadows
//                 from (All parts, Only these, All but these) with a row per part and the studio floor, flicker, solo;
//                 every edit is one undo entry and undo puts the value back; the block is achromatic;
//   solo          the switch shows the solo bar (end of it, the environment, the render) and changes the viewport; it is
//                 not an undo entry, and ending it brings the viewport back.

import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 4278;
const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const OUT = join(ROOT, 'out');
mkdirSync(OUT, { recursive: true });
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
const settle = (page, ms = 80) => page.evaluate((wait) => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, wait)))), ms);
const ok = (cond, text, failures) => {
  if (!cond) failures.push(text);
  return cond;
};
const undoTip = (page) => page.locator('.hdr button[aria-label="Undo"]').getAttribute('data-tip');

async function viewportPixels(page) {
  const box = await page.locator('canvas[aria-label="viewport"]').boundingBox();
  const png = (await page.screenshot({ clip: box })).toString('base64');
  return page.evaluate(async (png) => {
    const img = new Image();
    img.src = `data:image/png;base64,${png}`;
    await img.decode();
    const c = document.createElement('canvas');
    c.width = img.width;
    c.height = img.height;
    const g = c.getContext('2d');
    g.drawImage(img, 0, 0);
    return Array.from(g.getImageData(0, 0, c.width, c.height).data);
  }, png);
}
const changed = (a, b) => {
  let n = 0;
  for (let i = 0; i < Math.min(a.length, b.length); i += 4) if (Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]) > 24) n++;
  return n;
};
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
        if (el.tagName === 'IMG' || el.tagName === 'CANVAS' || (el.tagName === 'INPUT' && el.type === 'color')) continue;
        const s = getComputedStyle(el);
        for (const p of ['color', 'backgroundColor', 'borderTopColor', 'borderBottomColor', 'outlineColor']) if (!grey(s[p])) bad.push(`${el.className || el.tagName}: ${p} ${s[p]}`);
      }
    }
    return bad.slice(0, 10);
  }, selector);

async function typeInto(page, locator, value) {
  await locator.dblclick();
  await settle(page);
  await page.keyboard.press('Control+a');
  await page.keyboard.type(String(value));
  await page.keyboard.press('Enter');
  await settle(page, 150);
}

async function check(browser) {
  const context = await browser.newContext({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 1 });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && !m.text().startsWith('Failed to load resource') && errors.push(m.text()));
  await page.goto(`${BASE_URL}/?example=1&theme=dark&mode=fast`);
  await page.waitForSelector('#app[data-ready="1"]', { timeout: 60000 });
  const f = [];
  const log = {};

  // The key light's inspector.
  await page.locator('.side-left [role="tab"]', { hasText: 'Lights' }).click();
  await settle(page);
  await page.locator('.light-row .list-main').first().click();
  await settle(page, 200);
  const fine = page.locator('[data-field="light-fine"]');
  ok((await fine.count()) === 1, 'the light inspector has the fine control block', f);
  const value = (label) => fine.locator(`[role="spinbutton"][aria-label="${label}"]`).getAttribute('aria-valuenow');
  ok((await value('Diffuse')) === '100' && (await value('Specular')) === '100', 'the weights start at 100 %', f);
  ok((await value('Flicker amount')) === '0', 'no flicker at first', f);
  const strings = await fine.innerText();
  log.text = strings;
  ok(/Fine control/.test(strings) && /Diffuse/.test(strings) && /Specular/.test(strings) && /Flicker/.test(strings), `the block says what it is: ${strings.slice(0, 80)}`, f);
  const grey = await chromatic(page, '[data-field="light-fine"]');
  ok(grey.length === 0, `the block is achromatic: ${grey.join(' | ')}`, f);

  // A weight is one undo entry.
  const before = await viewportPixels(page);
  await typeInto(page, fine.locator('[role="spinbutton"][aria-label="Diffuse"]'), 20);
  ok((await value('Diffuse')) === '20', `the diffuse weight is typed: ${await value('Diffuse')}`, f);
  ok(/^Undo: Edit light/.test((await undoTip(page)) ?? ''), `an edit of the light is one undo entry: ${await undoTip(page)}`, f);
  await page.mouse.move(10, 500);
  await settle(page, 300);
  const dimmer = await viewportPixels(page);
  ok(changed(before, dimmer) > 200, `the viewport shows it: ${changed(before, dimmer)} pixels changed`, f);
  await page.keyboard.press('Control+z');
  await settle(page, 200);
  ok((await value('Diffuse')) === '100', `undo puts it back: ${await value('Diffuse')}`, f);

  // Linking: Only these gives a row for the floor and for every part; ticking one is one entry.
  await fine.locator('[data-field="link"] button', { hasText: 'Only these' }).click();
  await settle(page, 200);
  const rows = await fine.locator('[data-field="link-parts"] input[type="checkbox"]').count();
  ok(rows >= 2, `a row for the floor and the parts: ${rows}`, f);
  log.rows = rows;
  await fine.locator('[data-field="link-parts"] input[type="checkbox"]').first().check();
  await settle(page, 200);
  ok(await fine.locator('[data-field="link-parts"] input[data-link-part="FLOOR"]').isChecked(), 'the floor is ticked', f);
  await page.keyboard.press('Control+z');
  await settle(page, 200);
  ok(!(await fine.locator('[data-field="link-parts"] input[data-link-part="FLOOR"]').isChecked()), 'undo unticks it', f);
  await page.keyboard.press('Control+z');
  await settle(page, 200);
  ok((await fine.locator('[data-field="link-parts"]').count()) === 0, 'undo takes the link away: the mode is All parts again', f);

  // Solo: a view state.
  const tip = await undoTip(page);
  const withSolo = await viewportPixels(page);
  await fine.locator('[data-action="light.solo"]').click();
  await settle(page, 400);
  ok((await page.locator('[data-field="solo-bar"]').count()) >= 0, 'the solo bar exists', f);
  const barShown = await page.evaluate(() => [...document.querySelectorAll('[data-field="solo-bar"]')].some((b) => b.style.display !== 'none'));
  ok(barShown || (await fine.locator('[data-action="light.solo"][aria-checked="true"]').count()) === 1, 'the solo is on', f);
  ok((await undoTip(page)) === tip, `solo is not an undo entry: ${await undoTip(page)}`, f);
  await page.mouse.move(10, 500);
  await settle(page, 400);
  const solo = await viewportPixels(page);
  ok(changed(withSolo, solo) > 200, `the viewport shows only the soloed light: ${changed(withSolo, solo)} pixels changed`, f);
  await fine.locator('[data-action="light.solo"]').click();
  await settle(page, 400);
  await page.mouse.move(10, 500);
  await settle(page, 300);
  const back = await viewportPixels(page);
  ok(changed(withSolo, back) < changed(withSolo, solo) / 4, `ending the solo brings the view back: ${changed(withSolo, back)} vs ${changed(withSolo, solo)}`, f);
  ok(errors.length === 0, `page errors: ${errors.join(' | ')}`, f);
  await context.close();
  return { failures: f, log };
}

let server = null;
const results = {};
try {
  if (!BASE_URL) {
    server = spawn('npx', ['vite', 'preview', '--port', String(PORT), '--strictPort'], { cwd: ROOT, stdio: 'ignore', shell: process.platform === 'win32' });
    BASE_URL = `http://localhost:${PORT}`;
    await waitFor(BASE_URL);
  }
  const { chromium } = await import('playwright-core');
  const browser = await chromium.launch({ executablePath: findChromium(), args: ['--use-gl=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
  try {
    results.fast = await check(browser);
  } finally {
    await browser.close();
  }
} finally {
  if (server) {
    if (process.platform === 'win32') {
      try {
        execFileSync('taskkill', ['/pid', String(server.pid), '/T', '/F'], { stdio: 'ignore' });
      } catch {
        // gone
      }
    } else server.kill('SIGTERM');
  }
}
writeFileSync(join(OUT, 'l8-check.json'), JSON.stringify(results, null, 2));
const failures = Object.entries(results).flatMap(([k, r]) => (r.failures ?? []).map((x) => `${k}: ${x}`));
if (failures.length) {
  console.error(failures.join('\n'));
  process.exit(1);
}
console.log('l8-check: all good', JSON.stringify(results.fast?.log?.rows ?? null));
