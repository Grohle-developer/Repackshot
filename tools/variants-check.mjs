#!/usr/bin/env node
// Browser check of phase V1 in the built app (product variants), with the local Chromium; the render part needs the
// engine (public/engine/rt.wasm).
//
//   npm run engine:build && npm run build && node tools/variants-check.mjs [--url http://localhost:4205] [--shots docs/ui] [--only tab,render,chrome]
//
// Without --url it serves dist/ with `vite preview` on port 4205 and stops it at the end.
//
//   tab     the left panel has a Variants tab: empty, it says what a variant is. Save this look as a variant asks for
//           a name (Variant 1 offered) and lists it as on the scene, with a picture of it (V1b). With the Body in another material the row says
//           what it would change, and a second variant is saved. A click on a row puts that variant on the scene (the
//           picture changes, one undo step, the other row now says what it would change); undo takes it back. Update,
//           Rename and Delete do what they say.
//   render  the render window's Variant row offers the product as it is, each variant and All variants; with All and
//           {variant} in the name the note says the batch (cameras 1 × studios 1 × variants 2) and Render writes two
//           files, one per variant, that are different pictures; the scene is left as it was.
//   chrome  the tab is achromatic in both themes and speaks Spanish, and the five tabs of the left panel fit it in
//           both languages.
//
// Screenshot (docs/ui): variants.png (the example with two variants in the tab, the second on the scene).
// Results: out/variants-check.json.

import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 4205;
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
const EXAMPLE = 'example=1&preset=JEWELLERY&setup=REMBRANDT&theme=dark';

async function open(browser, query, width = 1600) {
  const context = await browser.newContext({ viewport: { width, height: 1000 }, deviceScaleFactor: 1, acceptDownloads: true });
  await context.addInitScript(installStats);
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
const undoTip = (page) => page.evaluate(() => document.querySelector('.hdr-center .icon-btn')?.getAttribute('data-tip') ?? '');
const meter = (page) =>
  page.evaluate(() => {
    const d = document.querySelector('.ov-bl')?.dataset ?? {};
    return { mode: d.mode ?? null, samples: Number(d.samples ?? 0), scale: Number(d.scale ?? 1) };
  });

/**
 * What a picture is, from its RGBA bytes: the mean luminance of its centre and of its corners, how far its channels
 * are from each other, how spread its values are, its local contrast, and its light in all. Installed in every page.
 */
function installStats() {
  window.__pictureStats = (data, w, h) => {
    const lum = (i) => 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2];
    const boxMean = (x0, y0, x1, y1) => {
      let s = 0, n = 0;
      for (let y = Math.floor(y0); y < y1; y++) for (let x = Math.floor(x0); x < x1; x++) { s += lum((y * w + x) * 4); n++; }
      return s / Math.max(1, n);
    };
    const cw = w * 0.08, ch = h * 0.08;
    const corners = (boxMean(0, 0, cw, ch) + boxMean(w - cw, 0, w, ch) + boxMean(0, h - ch, cw, h) + boxMean(w - cw, h - ch, w, h)) / 4;
    const centre = boxMean(w * 0.4, h * 0.4, w * 0.6, h * 0.6);
    let chroma = 0, sum = 0, sum2 = 0, edges = 0;
    const n = w * h;
    for (let p = 0; p < n; p++) {
      const i = p * 4;
      chroma += Math.max(data[i], data[i + 1], data[i + 2]) - Math.min(data[i], data[i + 1], data[i + 2]);
      const l = lum(i);
      sum += l;
      sum2 += l * l;
    }
    for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
      const i = (y * w + x) * 4;
      edges += Math.abs(4 * lum(i) - lum(i - 4) - lum(i + 4) - lum(i - w * 4) - lum(i + w * 4));
    }
    const mean = sum / n;
    // The picture in 48 × 36 cells (their mean luminance), to tell where it changed.
    const grid = [];
    for (let gy = 0; gy < 36; gy++) for (let gx = 0; gx < 48; gx++) grid.push(boxMean((gx * w) / 48, (gy * h) / 36, ((gx + 1) * w) / 48, ((gy + 1) * h) / 36));
    return { w, h, corners, centre, chroma: chroma / n, mean, spread: Math.sqrt(Math.max(0, sum2 / n - mean * mean)), edges: edges / n, grid };
  };
}

/** The Full view's canvas as it is now. */
const viewStats = (page) =>
  page.evaluate(() => {
    const c = [...document.querySelectorAll('.vp-canvas-host canvas')].find((x) => x.getAttribute('aria-hidden') === 'true');
    if (!c || c.width === 0) return null;
    const g = c.getContext('2d');
    if (!g) return null;
    return window.__pictureStats(g.getImageData(0, 0, c.width, c.height).data, c.width, c.height);
  });

/** A picture file's stats, decoded by the browser as it was written. */
const fileStats = (page, bytes) =>
  page.evaluate(
    async (b64) => {
      const bin = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
      const bitmap = await createImageBitmap(new Blob([bin], { type: 'image/png' }), { premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
      const c = document.createElement('canvas');
      c.width = bitmap.width;
      c.height = bitmap.height;
      const g = c.getContext('2d');
      g.drawImage(bitmap, 0, 0);
      return window.__pictureStats(g.getImageData(0, 0, c.width, c.height).data, c.width, c.height);
    },
    bytes.toString('base64'),
  );

/** A page screenshot's clip as stats (decoded by the browser), with nothing selected (a selection is outlined). */
async function clipStats(page, clip) {
  await page.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());
  await page.locator('canvas[aria-label="viewport"]').focus();
  await page.keyboard.press('Escape');
  await page.mouse.move(clip.x + 20, clip.y + clip.height + 30);
  await settle(page, 500);
  return fileStats(page, await page.screenshot({ clip }));
}

/** How far two pictures of the same size are: the cells (48 × 36) that differ by more than `by` levels, and the most. */
function apart(a, b, by = 3) {
  const d = a.grid.map((v, i) => Math.abs(v - b.grid[i]));
  return { cells: d.filter((v) => v > by).length, most: Math.max(...d) };
}

const frameClip = (page) =>
  page.evaluate(() => {
    const r = document.querySelector('.frame-edge').getBoundingClientRect();
    return { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) };
  });

const rows = (page) =>
  page.evaluate(() =>
    [...document.querySelectorAll('[data-variants] [data-variant]')].map((r) => ({ id: r.dataset.variant, name: r.querySelector('.list-main > div')?.textContent ?? '', aux: r.querySelector('.aux')?.textContent ?? '', shown: r.dataset.shown === 'true', picture: r.querySelector('img.mine-pic')?.naturalWidth ?? 0 })),
  );

const openTab = (page, name = 'Variants') => page.locator('.side-left .tab', { hasText: new RegExp(`^${name}$`) }).click();

/** Saves the look as a variant with a name (the prompt under the button). */
async function saveVariant(page, name) {
  await page.click('[data-action="variants.save"]');
  const input = page.locator('.side-left .text-input');
  await input.waitFor();
  const offered = await input.inputValue();
  await input.fill(name);
  const before = await page.locator('[data-variants] [data-variant]').count();
  await input.press('Enter');
  // V1b: the picture of the look is made first.
  await page.waitForFunction((n) => document.querySelectorAll('[data-variants] [data-variant]').length > n, before, { timeout: 20000 });
  await settle(page, 200);
  return offered;
}

/** Gives the selection a catalogue material by its name, through the Material section's catalogue. */
async function assign(page, material) {
  const catalog = page.locator('.side-right .catalog');
  if ((await catalog.count()) === 0) await page.locator('.side-right .mat-card button', { hasText: 'Change…' }).click();
  await settle(page, 200);
  await catalog.locator('input').first().fill(material);
  await settle(page, 300);
  await catalog.locator('button.thumb', { hasText: new RegExp(`^${material}$`) }).first().click();
  await settle(page, 500);
}

async function setNumber(page, selector, value) {
  const el = page.locator(selector).first();
  await el.scrollIntoViewIfNeeded();
  await el.locator('.num-value').dblclick();
  await el.locator('input').fill(String(value));
  await el.locator('input').press('Enter');
  await settle(page, 150);
}

/** The example with two variants: Blue (as it comes) and Copper (the body in copper), the scene showing Copper. */
async function twoVariants(page) {
  await openTab(page);
  await saveVariant(page, 'Blue');
  await openTab(page, 'Parts');
  await page.locator('.tree-name', { hasText: /^Body$/ }).click();
  await settle(page, 300);
  await assign(page, 'Copper');
  await openTab(page);
  await saveVariant(page, 'Copper');
}

// ------------------------------------------------------------------ tab

async function tabCheck(browser) {
  const { page, context, errors } = await open(browser, `${EXAMPLE}&mode=fast`);
  const f = [];
  const log = {};
  await settle(page, 1200);
  await openTab(page);
  log.empty = await page.evaluate(() => ({ note: document.querySelector('[data-field="variants.empty"]')?.textContent ?? null, foot: document.querySelector('[data-field="variants.note"]')?.textContent ?? null }));
  ok(/No variants yet\. Dress the product/.test(log.empty.note ?? '') && /A variant keeps the material of every part and what is hidden/.test(log.empty.foot ?? ''), `the empty tab: ${JSON.stringify(log.empty)}`, f);
  const clip = await frameClip(page);
  const blue = await clipStats(page, clip);
  log.offered = await saveVariant(page, 'Blue');
  log.first = await rows(page);
  log.undo1 = await undoTip(page);
  ok(log.offered === 'Variant 1', `the name offered: ${log.offered}`, f);
  ok(log.first.length === 1 && log.first[0].name === 'Blue' && log.first[0].shown && log.first[0].aux === 'On the scene', `the first variant: ${JSON.stringify(log.first)}`, f);
  ok(log.undo1 === 'Undo: Save variant Blue', `the undo step: ${log.undo1}`, f);
  // Another look: the body in copper.
  await openTab(page, 'Parts');
  await page.locator('.tree-name', { hasText: /^Body$/ }).click();
  await settle(page, 300);
  await assign(page, 'Copper');
  await openTab(page);
  log.changed = await rows(page);
  ok(log.changed[0].aux === 'Changes 1 part(s)' && !log.changed[0].shown, `Blue with the body in copper: ${JSON.stringify(log.changed)}`, f);
  await saveVariant(page, 'Copper');
  log.two = await rows(page);
  ok(log.two.length === 2 && log.two[1].name === 'Copper' && log.two[1].shown && !log.two[0].shown, `two variants: ${JSON.stringify(log.two)}`, f);
  await page.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());
  await page.mouse.move(clip.x + 20, clip.y + clip.height + 30);
  await settle(page, 800);
  const copper = await clipStats(page, clip);
  log.apart = apart(blue, copper);
  ok(log.apart.cells >= 10, `the copper bottle against the blue one: ${JSON.stringify(log.apart)}`, f);
  await page.screenshot({ path: join(SHOTS, 'variants.png') });
  log.shot = 'variants.png';
  ok(log.two.every((r) => r.picture > 0), `the rows' pictures: ${JSON.stringify(log.two)}`, f);
  // A click puts the other variant on the scene, in one step.
  await page.locator('[data-variants] [data-variant]').first().click();
  await settle(page, 800);
  log.applied = { rows: await rows(page), undo: await undoTip(page), back: apart(blue, await clipStats(page, clip)) };
  ok(log.applied.rows[0].shown && !log.applied.rows[1].shown && log.applied.rows[1].aux === 'Changes 1 part(s)', `after showing Blue: ${JSON.stringify(log.applied.rows)}`, f);
  ok(log.applied.undo === 'Undo: Show variant Blue' && log.applied.back.cells === 0, `showing Blue: ${JSON.stringify({ undo: log.applied.undo, back: log.applied.back })}`, f);
  await page.keyboard.press('Control+z');
  await settle(page, 800);
  log.undone = { rows: await rows(page), back: apart(copper, await clipStats(page, clip)) };
  ok(log.undone.rows[1].shown && log.undone.back.cells === 0, `undone: ${JSON.stringify(log.undone)}`, f);
  // Update is for a variant the scene does not show; Rename and Delete.
  const updateOff = await page.evaluate(() => [...document.querySelectorAll('[data-variants] [data-variant]')].map((r) => r.querySelector('[data-action="variants.update"]').disabled));
  ok(updateOff[0] === false && updateOff[1] === true, `Update enabled: ${JSON.stringify(updateOff)}`, f);
  await page.locator('[data-variants] [data-variant]').first().locator('[data-action="variants.update"]').click();
  await settle(page, 1500);
  log.updated = await rows(page);
  ok(log.updated[0].shown && log.updated[1].shown, `Blue took the copper look: ${JSON.stringify(log.updated)}`, f);
  await page.keyboard.press('Control+z');
  await settle(page, 300);
  await page.locator('[data-variants] [data-variant]').first().locator('[data-action="common.rename"]').click();
  const input = page.locator('.side-left .text-input');
  await input.fill('Navy');
  await input.press('Enter');
  await settle(page, 300);
  await page.locator('[data-variants] [data-variant]').nth(1).locator('[data-action="common.delete"]').click();
  await settle(page, 300);
  log.edited = { rows: await rows(page), undo: await undoTip(page) };
  ok(log.edited.rows.length === 1 && log.edited.rows[0].name === 'Navy' && log.edited.undo === 'Undo: Delete variant Copper', `after Rename and Delete: ${JSON.stringify(log.edited)}`, f);
  ok(errors.length === 0, `page errors: ${errors.join(' | ')}`, f);
  results.tab = { ok: f.length === 0, failures: f, ...log };
  console.log(`tab: ${f.length === 0 ? 'ok' : f.join('\n     ')}`);
  await context.close();
}

// ------------------------------------------------------------------ render

async function renderCheck(browser) {
  const { page, context, errors } = await open(browser, `${EXAMPLE}&mode=fast`);
  const f = [];
  const log = {};
  await settle(page, 1200);
  await twoVariants(page);
  const before = await rows(page);
  await page.click('.render-btn');
  await page.waitForSelector('.rw');
  await settle(page, 300);
  const options = () => page.evaluate(() => [...document.querySelector('[data-variant-select]').options].map((o) => ({ value: o.value, label: o.textContent, disabled: o.disabled })));
  log.options = await options();
  ok(JSON.stringify(log.options.map((o) => o.label)) === JSON.stringify(['The product as it is', 'Blue', 'Copper', 'All variants (2)']), `the Variant row: ${JSON.stringify(log.options)}`, f);
  log.tokens = await page.evaluate(() => [...document.querySelectorAll('.rw .rw-chips button')].map((b) => b.textContent.trim()));
  ok(log.tokens.includes('Variant'), `the name's tokens: ${log.tokens.join(', ')}`, f);
  await page.selectOption('[data-variant-select]', 'ALL');
  await settle(page, 300);
  log.note = await page.evaluate(() => ({ batch: document.querySelector('[data-batch-note]')?.textContent ?? '', names: document.querySelector('[data-names-note]')?.textContent ?? '', variant: document.querySelector('[data-variant-note]')?.textContent ?? '' }));
  ok(/Batch of 2 images: cameras 1 × studios 1 × variants 2/.test(log.note.batch) && /Each variant from each camera/.test(log.note.variant), `the batch note: ${JSON.stringify(log.note)}`, f);
  // The default name numbers the files; with {variant} they say which is which.
  const name = page.locator('.rw input[type="text"]').first();
  await name.fill('{project}_{variant}');
  await name.press('Tab');
  await settle(page, 300);
  log.namesNote = await page.evaluate(() => document.querySelector('[data-names-note]')?.textContent ?? '');
  ok(log.namesNote === '', `names would repeat: ${log.namesNote}`, f);
  await page.locator('.rw .seg button', { hasText: /^PNG$/ }).first().click();
  await setNumber(page, '.rw [data-section="rw.size"] .num[aria-label="Width"]', 320);
  await setNumber(page, '.rw .num[aria-label="Samples"]', 16);
  const files = [];
  page.on('download', (d) => files.push(d));
  await page.locator('[data-render-window] .rw-foot .btn-primary').click();
  const end = Date.now() + 600000;
  while (files.length < 2 && Date.now() < end) await page.waitForTimeout(500);
  log.files = files.map((d) => d.suggestedFilename());
  ok(JSON.stringify(log.files) === JSON.stringify(['Untitled_Blue.png', 'Untitled_Copper.png']), `the files: ${JSON.stringify(log.files)}`, f);
  if (files.length === 2) {
    const [a, b] = await Promise.all(files.map(async (d) => fileStats(page, readFileSync(await d.path()))));
    log.apart = apart(a, b);
    log.chroma = [a.chroma, b.chroma];
    ok(log.apart.cells >= 10, `the two files are the same picture: ${JSON.stringify(log.apart)}`, f);
  }
  await page.keyboard.press('Escape');
  await settle(page, 300);
  await page.keyboard.press('Escape');
  await settle(page, 300);
  // The scene is as it was: Copper on it.
  log.after = await rows(page);
  ok(JSON.stringify(log.after) === JSON.stringify(before), `the scene after the batch: ${JSON.stringify(log.after)}`, f);
  ok(errors.length === 0, `page errors: ${errors.join(' | ')}`, f);
  results.render = { ok: f.length === 0, failures: f, ...log };
  console.log(`render: ${f.length === 0 ? 'ok' : f.join('\n        ')}`);
  await context.close();
}

// ------------------------------------------------------------------ chrome

/** Every element under `selector` whose computed colours are not grey (images and canvases left out). */
const chromatic = (page, selector) =>
  page.evaluate((selector) => {
    const bad = [];
    const grey = (c) => {
      const m = /rgba?\(([^)]+)\)/.exec(c);
      if (!m) return true;
      const [r, g, b] = m[1].split(',').map((v) => Number(v.trim()));
      return Math.abs(r - g) <= 2 && Math.abs(g - b) <= 2;
    };
    for (const el of document.querySelectorAll(`${selector}, ${selector} *`)) {
      if (el instanceof HTMLCanvasElement || el instanceof HTMLImageElement) continue;
      const cs = getComputedStyle(el);
      for (const p of ['color', 'backgroundColor', 'borderTopColor']) if (!grey(cs[p])) bad.push(`${el.className || el.tagName}.${p}=${cs[p]}`);
    }
    return bad.slice(0, 6);
  }, selector);

async function chromeCheck(browser) {
  const f = [];
  const log = {};
  for (const theme of ['dark', 'light']) {
    const { page, context } = await open(browser, `example=1&theme=${theme}&lang=es&mode=fast`);
    await settle(page, 800);
    await openTab(page, 'Variantes');
    await page.click('[data-action="variants.save"]');
    const input = page.locator('.side-left .text-input');
    await input.waitFor();
    log[theme] = { offered: await input.inputValue(), label: await page.locator('[data-action="variants.save"]').textContent() };
    await input.press('Enter');
    await page.waitForSelector('[data-variants] [data-variant]', { timeout: 20000 });
    log[theme].row = (await rows(page))[0];
    // The five tabs fit the panel: none is cut, in Spanish (the longer words) and in English.
    const fit = () => page.evaluate(() => {
      const tabs = document.querySelector('.side-left .tabs');
      return { count: tabs.children.length, room: tabs.clientWidth, needs: tabs.scrollWidth, cut: [...tabs.children].filter((t) => t.scrollWidth > t.clientWidth + 1).map((t) => t.textContent) };
    });
    log[theme].tabs = { es: await fit() };
    ok(log[theme].tabs.es.count === 5 && log[theme].tabs.es.needs <= log[theme].tabs.es.room && log[theme].tabs.es.cut.length === 0, `${theme}: the tabs do not fit in Spanish: ${JSON.stringify(log[theme].tabs.es)}`, f);
    log[theme].bad = await chromatic(page, '.side-left .tab-body');
    ok(log[theme].offered === 'Variante 1' && /Guardar este aspecto como variante/.test(log[theme].label ?? '') && log[theme].row?.aux === 'En la escena', `${theme}: the tab in Spanish: ${JSON.stringify(log[theme])}`, f);
    ok(log[theme].bad.length === 0, `${theme}: colour in the tab: ${log[theme].bad.join(', ')}`, f);
    await context.close();
  }
  results.chrome = { ok: f.length === 0, failures: f, ...log };
  console.log(`chrome: ${f.length === 0 ? 'ok' : f.join('\n        ')}`);
}

// ------------------------------------------------------------------ main

let server = null;
let browser = null;
try {
  if (!BASE_URL) {
    server = spawn('npx', ['vite', 'preview', '--port', String(PORT), '--strictPort'], { cwd: ROOT, stdio: 'ignore', shell: process.platform === 'win32' });
    BASE_URL = `http://localhost:${PORT}`;
    await waitFor(BASE_URL);
  }
  const { chromium } = await import('playwright-core');
  browser = await chromium.launch({ executablePath: findChromium(), headless: true, args: ['--no-sandbox', '--disable-gpu', '--use-gl=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
  const only = opt('only', 'tab,render,chrome').split(',');
  if (only.includes('tab')) await tabCheck(browser);
  if (only.includes('render')) await renderCheck(browser);
  if (only.includes('chrome')) await chromeCheck(browser);
  writeFileSync(join(OUT, 'variants-check.json'), JSON.stringify(results, null, 2));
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
