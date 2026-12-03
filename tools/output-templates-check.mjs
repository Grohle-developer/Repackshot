#!/usr/bin/env node
// Browser check of phase R1 in the built app (output templates: Render window ▸ Output for), with the local Chromium; the
// render parts need the engine (public/engine/rt.wasm).
//
//   npm run engine:build && npm run build && node tools/output-templates-check.mjs [--url http://localhost:4405] [--shots docs/ui] [--only window,own,render,set,chrome]
//
// Without --url it serves dist/ with `vite preview` on port 4405 and stops it at the end.
//
//   window  Output for offers the general templates and the shops; with Amazon, the cut-out and the story chosen the
//           window says what each makes, that Amazon's meets its page, where the numbers come from and when they were
//           read; the rows the templates decide go away, the batch is three outputs, and one undo takes one choice back.
//   own     Save as my template copies the one chosen with its page's rules; made smaller, less full and transparent, the
//           window says the three things it does not meet; undo gives them back; Delete takes it away.
//   render  the three are rendered at once: three files of the template's size and format, measured here from their
//           pixels: the white one is 255, 255, 255 all around the product and the cut-out is clear there, the product
//           fills what the template says and is centred, and the camera of the project has not moved. The results viewer
//           says the template is met.
//   set     under a set with a backdrop and cards (High key white) the same white output is white too; with the contact
//           shadow kept, the result says that the background is not pure white.
//   chrome  the block is achromatic in both themes, speaks Spanish and fits the window.
//
// Screenshots (docs/ui): output-templates.png (the window with three templates), output-results.png (the three files).
// Results: out/output-templates-check.json.

import { spawn } from 'node:child_process';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 4405;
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
const EXAMPLE = 'example=1&preset=JEWELLERY&setup=REMBRANDT&theme=dark&mode=fast';

async function open(browser, query, height = 1000) {
  const context = await browser.newContext({ viewport: { width: 1600, height }, deviceScaleFactor: 1, acceptDownloads: true });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && !m.text().startsWith('Failed to load resource') && errors.push(m.text()));
  await page.goto(`${BASE_URL}/?${query}`);
  await page.waitForSelector('#app[data-ready="1"]', { timeout: 90000 });
  await settle(page, 1000);
  return { page, context, errors };
}

const settle = (page, ms = 60) => page.evaluate((wait) => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, wait)))), ms);
const ok = (cond, text, failures) => {
  if (!cond) failures.push(text);
  return cond;
};
const undoTip = (page) => page.evaluate(() => document.querySelector('.hdr-center .icon-btn')?.getAttribute('data-tip') ?? '');
const chip = (key) => `[data-outputs] .chip[data-output="${key}"]`;

async function openWindow(page) {
  await page.click('.render-btn');
  await page.waitForSelector('.rw [data-outputs]');
  await settle(page, 200);
}

/** What the block shows. */
const block = (page) =>
  page.evaluate(() => ({
    chips: [...document.querySelectorAll('[data-outputs] .chip')].map((b) => b.textContent),
    on: [...document.querySelectorAll('[data-outputs] .chip[aria-pressed="true"]')].map((b) => b.dataset.output),
    items: [...document.querySelectorAll('[data-output-item]')].map((r) => ({ key: r.dataset.outputItem, issues: r.dataset.issues, text: r.textContent, href: r.querySelector('a')?.href ?? null })),
    batch: document.querySelector('[data-batch-note]')?.textContent ?? '',
    summary: document.querySelector('.rw-summary')?.textContent ?? '',
    format: [...document.querySelectorAll('.rw .rw-row .rw-label')].some((x) => x.textContent === 'Transparent background' && x.offsetParent),
    size: !!document.querySelector('.rw [data-section="rw.size"]')?.offsetParent,
  }));

/** The frame of the viewport as bytes: where the camera is, seen. */
async function viewPicture(page) {
  await page.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());
  const r = await page.evaluate(() => {
    const b = document.querySelector('.frame-edge').getBoundingClientRect();
    return { x: Math.round(b.x), y: Math.round(b.y), width: Math.round(b.width), height: Math.round(b.height) };
  });
  await page.mouse.move(5, 5);
  await settle(page, 600);
  return (await page.screenshot({ clip: r })).toString('base64');
}

async function setNumber(page, selector, value) {
  const el = page.locator(selector).first();
  await el.scrollIntoViewIfNeeded();
  await el.locator('.num-value').dblclick();
  await el.locator('input').fill(String(value));
  await el.locator('input').press('Enter');
  await settle(page, 150);
}

/**
 * A file's pixels measured by the browser that decodes it: the size, the box of what is not the background (white or
 * clear; `far`: how many levels from white count, for a JPEG's ringing), and the pixels out of the box that are not it.
 */
const measure = (page, bytes, type, background, far = 24) =>
  page.evaluate(
    async ({ b64, type, background, far }) => {
      const bin = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
      const bitmap = await createImageBitmap(new Blob([bin], { type }), { premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
      const c = document.createElement('canvas');
      const w = (c.width = bitmap.width);
      const h = (c.height = bitmap.height);
      const g = c.getContext('2d', { willReadFrequently: true });
      g.drawImage(bitmap, 0, 0);
      const px = g.getImageData(0, 0, w, h).data;
      const thing = (i) => (background === 'WHITE' ? Math.min(px[i], px[i + 1], px[i + 2]) < 255 - far : px[i + 3] > far);
      let x0 = w, y0 = h, x1 = -1, y1 = -1, opaque = 0;
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4;
        if (px[i + 3] === 255) opaque++;
        if (!thing(i)) continue;
        x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
      }
      // Sixteen pixels round the box: two blocks of a JPEG.
      let off = 0;
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        if (x >= x0 - 16 && x <= x1 + 16 && y >= y0 - 16 && y <= y1 + 16) continue;
        const i = (y * w + x) * 4;
        if (background === 'WHITE' ? px[i] !== 255 || px[i + 1] !== 255 || px[i + 2] !== 255 : px[i + 3] !== 0) off++;
      }
      return { w, h, fill: Math.max((x1 - x0 + 1) / w, (y1 - y0 + 1) / h), cx: (x0 + x1 + 1) / 2 / w, cy: (y0 + y1 + 1) / 2 / h, off, opaque: opaque / (w * h) };
    },
    { b64: bytes.toString('base64'), type, background, far },
  );

/** Presses Render in the window and waits for `n` downloads. */
async function renderAll(page, n) {
  const files = [];
  const on = (d) => files.push(d);
  page.on('download', on);
  await page.locator('[data-render-window] .rw-foot .btn-primary').click();
  const end = Date.now() + 900000;
  while (files.length < n && Date.now() < end) await page.waitForTimeout(300);
  page.off('download', on);
  return Promise.all(files.map(async (d) => ({ name: d.suggestedFilename(), bytes: readFileSync(await d.path()) })));
}

const viewerLine = async (page) => {
  await page.waitForSelector('.rv-output', { timeout: 20000 });
  return page.evaluate(() => {
    const e = document.querySelector('.rv-output');
    return { text: e.textContent, issues: e.dataset.issues, key: e.dataset.output };
  });
};

// ------------------------------------------------------------------ window

async function windowCheck(browser) {
  const { page, context, errors } = await open(browser, EXAMPLE);
  const f = [];
  const log = {};
  const before = await viewPicture(page);
  await openWindow(page);
  log.start = await block(page);
  ok(log.start.on.length === 1 && log.start.on[0] === '' && log.start.items.length === 0 && log.start.format && log.start.size, `the window with none: ${JSON.stringify(log.start)}`, f);
  ok(log.start.chips.includes('Amazon, main image') && log.start.chips.includes('Transparent cut-out') && log.start.chips.length === 15, `the chips: ${log.start.chips.join(', ')}`, f);
  for (const k of ['AMAZON_MAIN', 'CUTOUT', 'STORY_9_16']) await page.click(chip(k));
  await settle(page, 300);
  log.three = await block(page);
  const [amazon] = log.three.items;
  ok(JSON.stringify(log.three.on) === JSON.stringify(['CUTOUT', 'STORY_9_16', 'AMAZON_MAIN']) && log.three.items.length === 3 && log.three.items.every((x) => x.issues === ''), `three chosen: ${JSON.stringify(log.three)}`, f);
  ok(/2000 × 2000 · JPEG 92 · pure white · product 90 % of the frame/.test(amazon?.text ?? '') && /It meets what the page asks/.test(amazon?.text ?? '') && /sell\.amazon\.com.*read on 2026-12-03/.test(amazon?.text ?? '') && amazon?.href === 'https://sell.amazon.com/blog/product-photos', `Amazon's line: ${JSON.stringify(amazon)}`, f);
  ok(!log.three.format && !log.three.size, 'the rows the templates decide are still there', f);
  ok(log.three.batch === 'Batch of 3 images: cameras 1 × studios 1 × variants 1 × outputs 3' && /^3 outputs/.test(log.three.summary), `the batch: ${log.three.batch} | ${log.three.summary}`, f);
  await page.locator('[data-outputs]').scrollIntoViewIfNeeded();
  await page.evaluate(() => (document.querySelector('.rw-body').scrollTop = 0));
  await settle(page, 200);
  await page.screenshot({ path: join(SHOTS, 'output-templates.png') });
  log.shot = 'output-templates.png';
  await page.keyboard.press('Escape');
  await settle(page, 200);
  ok((await viewPicture(page)) === before, 'choosing templates moved the camera or changed the scene', f);
  log.undo = await undoTip(page);
  await page.keyboard.press('Control+z');
  await openWindow(page);
  log.undone = (await block(page)).on;
  ok(log.undo === 'Undo: Render settings' && JSON.stringify(log.undone) === JSON.stringify(['CUTOUT', 'AMAZON_MAIN']), `one undo: ${log.undo} ${JSON.stringify(log.undone)}`, f);
  ok(errors.length === 0, `page errors: ${errors.join(' | ')}`, f);
  results.window = { ok: f.length === 0, failures: f, ...log };
  console.log(`window: ${f.length === 0 ? 'ok' : f.join('\n        ')}`);
  await context.close();
}

// ------------------------------------------------------------------ own

async function ownCheck(browser) {
  const { page, context, errors } = await open(browser, EXAMPLE);
  const f = [];
  const log = {};
  await openWindow(page);
  await page.click(chip('AMAZON_MAIN'));
  await page.click('[data-action="outputs.save"]');
  const input = page.locator('.rw-out-prompt input');
  await input.waitFor();
  log.offered = await input.inputValue();
  await input.fill('My shop');
  await input.press('Enter');
  await settle(page, 300);
  log.made = await block(page);
  ok(log.offered === 'Amazon, main image 2' && log.made.chips.includes('My shop') && log.made.on.length === 1 && log.made.on[0].startsWith('own:') && log.made.items[0]?.issues === '', `saved: ${JSON.stringify({ offered: log.offered, on: log.made.on, items: log.made.items })}`, f);
  await setNumber(page, '[data-output-editor] .num[aria-label="Template width"]', 480);
  await setNumber(page, '[data-output-editor] .num[aria-label="Template height"]', 480);
  await setNumber(page, '[data-output-editor] .num[aria-label="Product fills"]', 50);
  log.small = (await block(page)).items[0];
  ok(log.small?.issues === 'LONGEST_SMALL PRODUCT_SMALL SIDE_SMALL' && /under the size: 480 px on its longest side, 500 px asked/.test(log.small.text) && /product too small: 50 % of the frame, 85 % asked/.test(log.small.text), `made smaller: ${JSON.stringify(log.small)}`, f);
  await page.locator('[data-output-editor] button', { hasText: /^Transparent$/ }).click();
  await settle(page, 200);
  log.clear = (await block(page)).items[0];
  ok(/NOT_WHITE/.test(log.clear?.issues ?? '') && /PNG · transparent/.test(log.clear?.text ?? ''), `made transparent: ${JSON.stringify(log.clear)}`, f);
  await page.keyboard.press('Escape');
  log.undo = await undoTip(page);
  ok(log.undo === 'Undo: Template My shop', `its undo: ${log.undo}`, f);
  await page.keyboard.press('Control+z');
  await openWindow(page);
  ok((await block(page)).items[0]?.issues === log.small.issues, 'undo did not give the white back', f);
  await page.click('[data-action="outputs.remove"]');
  await settle(page, 200);
  log.gone = await block(page);
  ok(!log.gone.chips.includes('My shop') && JSON.stringify(log.gone.on) === '[""]', `deleted: ${JSON.stringify(log.gone.on)}`, f);
  ok(errors.length === 0, `page errors: ${errors.join(' | ')}`, f);
  results.own = { ok: f.length === 0, failures: f, ...log };
  console.log(`own: ${f.length === 0 ? 'ok' : f.join('\n     ')}`);
  await context.close();
}

// ------------------------------------------------------------------ render

async function renderCheck(browser) {
  const { page, context, errors } = await open(browser, EXAMPLE);
  const f = [];
  const log = {};
  const before = await viewPicture(page);
  await openWindow(page);
  for (const k of ['AMAZON_MAIN', 'CUTOUT', 'STORY_9_16']) await page.click(chip(k));
  const name = page.locator('.rw input.rw-name');
  await name.fill('{project}_{output}');
  await name.press('Tab');
  await setNumber(page, '.rw .num[aria-label="Samples"]', 24);
  const files = await renderAll(page, 3);
  log.files = files.map((x) => `${x.name} ${x.bytes.length}`);
  ok(JSON.stringify(files.map((x) => x.name)) === JSON.stringify(['Untitled_Amazon, main image.jpg', 'Untitled_Transparent cut-out.png', 'Untitled_Story 916.jpg']), `the files: ${log.files.join(', ')}`, f);
  if (files.length === 3) {
    const [a, c, s] = files;
    log.amazon = await measure(page, a.bytes, 'image/jpeg', 'WHITE');
    log.cutout = await measure(page, c.bytes, 'image/png', 'CLEAR');
    log.story = await measure(page, s.bytes, 'image/jpeg', 'CLEAR');
    ok(log.amazon.w === 2000 && log.amazon.h === 2000 && log.amazon.off === 0, `the white one: ${JSON.stringify(log.amazon)}`, f);
    ok(log.cutout.w === 2000 && log.cutout.h === 2000 && log.cutout.off === 0 && log.cutout.opaque > 0.05 && log.cutout.opaque < 0.9, `the cut-out: ${JSON.stringify(log.cutout)}`, f);
    ok(log.story.w === 1080 && log.story.h === 1920, `the story: ${JSON.stringify(log.story)}`, f);
    for (const [m, want] of [[log.amazon, 0.9], [log.cutout, 0.9]]) ok(Math.abs(m.fill - want) < 0.006 && Math.abs(m.cx - 0.5) < 0.004 && Math.abs(m.cy - 0.5) < 0.004, `the product in the image, ${want} wanted: ${JSON.stringify(m)}`, f);
  }
  log.viewer = await viewerLine(page);
  ok(log.viewer.issues === '' && /it meets everything checked/.test(log.viewer.text), `the results viewer: ${JSON.stringify(log.viewer)}`, f);
  // The three files side by side, as they came out, on a checker: the capture of the gallery.
  if (files.length === 3) {
    const sheet = await context.newPage();
    await sheet.setViewportSize({ width: 1180, height: 460 });
    const img = (x, type, w) => `<figure><div class="p"><img src="data:${type};base64,${x.bytes.toString('base64')}" style="height:400px;width:${w}px"></div><figcaption>${x.name}</figcaption></figure>`;
    await sheet.setContent(`<style>body{margin:12px;background:#777;font:13px system-ui;display:flex;gap:24px}figure{margin:0}.p{height:400px;background:repeating-conic-gradient(#8a8a8a 0 25%,#999 0 50%) 0 0/24px 24px}figcaption{padding-top:8px;color:#111}</style>${img(files[0], 'image/jpeg', 400)}${img(files[1], 'image/png', 400)}${img(files[2], 'image/jpeg', 225)}`);
    await sheet.waitForTimeout(800);
    await sheet.screenshot({ path: join(SHOTS, 'output-results.png') });
    await sheet.close();
    log.shot = 'output-results.png';
  }
  await page.keyboard.press('Escape');
  await settle(page, 400);
  ok((await viewPicture(page)) === before, 'the scene or its camera changed', f);
  ok(errors.length === 0, `page errors: ${errors.join(' | ')}`, f);
  results.render = { ok: f.length === 0, failures: f, ...log };
  console.log(`render: ${f.length === 0 ? 'ok' : f.join('\n        ')}`);
  await context.close();
}

// ------------------------------------------------------------------ set

async function setCheck(browser) {
  const { page, context, errors } = await open(browser, 'example=1&preset=JEWELLERY&setup=HIGH_KEY_WHITE&theme=dark&mode=fast');
  const f = [];
  const log = {};
  await openWindow(page);
  await page.click(chip('SQUARE_WHITE'));
  await setNumber(page, '.rw .num[aria-label="Samples"]', 8);
  const [file] = await renderAll(page, 1);
  log.white = file ? { name: file.name, ...(await measure(page, file.bytes, 'image/jpeg', 'WHITE')) } : null;
  ok(log.white?.off === 0 && Math.abs(log.white.fill - 0.85) < 0.006, `white under a set: ${JSON.stringify(log.white)}`, f);
  log.viewer = await viewerLine(page);
  ok(log.viewer.issues === '', `the viewer: ${JSON.stringify(log.viewer)}`, f);
  await context.close();

  // A project with the catcher's shadow: kept, the result says what it costs.
  const two = await open(browser, EXAMPLE);
  await two.page.locator('.side-right .toggle[aria-label="Contact shadow"]').click();
  await settle(two.page, 200);
  await openWindow(two.page);
  await two.page.click(chip('AMAZON_MAIN'));
  await two.page.locator('[data-outputs] .toggle[aria-label="Keep the contact shadow"]').click();
  await settle(two.page, 200);
  log.foreseen = (await block(two.page)).items[0]?.issues;
  ok(log.foreseen === 'SHADOW', `the shadow foreseen: ${log.foreseen}`, f);
  await setNumber(two.page, '.rw .num[aria-label="Samples"]', 8);
  const [shadow] = await renderAll(two.page, 1);
  log.shadow = shadow ? await measure(two.page, shadow.bytes, 'image/jpeg', 'WHITE', 40) : null;
  log.told = await viewerLine(two.page);
  ok(/NOT_WHITE/.test(log.told.issues) && /% of the pixels around the product/.test(log.told.text), `the shadow measured: ${JSON.stringify(log.told)}`, f);
  ok([...errors, ...two.errors].length === 0, `page errors: ${[...errors, ...two.errors].join(' | ')}`, f);
  await two.context.close();
  results.set = { ok: f.length === 0, failures: f, ...log };
  console.log(`set: ${f.length === 0 ? 'ok' : f.join('\n     ')}`);
}

// ------------------------------------------------------------------ chrome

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
    await openWindow(page);
    await page.click(chip('WALMART_CA_SILO'));
    await page.click('[data-action="outputs.save"]');
    await page.locator('.rw-out-prompt input').press('Enter');
    await settle(page, 300);
    await page.click(chip('BOL_MAIN'));
    await page.locator('[data-outputs] .toggle').nth(1).click();
    await settle(page, 300);
    const text = await page.evaluate(() => document.querySelector('[data-outputs]').textContent);
    const fit = await page.evaluate(() => {
      const b = document.querySelector('.rw-body');
      return { room: b.clientWidth, needs: b.scrollWidth };
    });
    log[theme] = { bad: await chromatic(page, '[data-outputs]'), fit, es: /Tiendas/.test(text) && /la sombra de contacto no es blanco puro \(recomendado\)/.test(text) && /consultada el 2026-12-03/.test(text) };
    ok(log[theme].bad.length === 0, `${theme}: colour: ${log[theme].bad.join(', ')}`, f);
    ok(log[theme].es, `${theme}: not in Spanish: ${text}`, f);
    ok(fit.needs <= fit.room, `${theme}: wider than the window: ${JSON.stringify(fit)}`, f);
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
    // Vite itself, without a shell in between: it stops with its own handle on every system.
    server = spawn(process.execPath, [join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js'), 'preview', '--port', String(PORT), '--strictPort'], { cwd: ROOT, stdio: 'ignore' });
    BASE_URL = `http://localhost:${PORT}`;
    await waitFor(BASE_URL);
  }
  const { chromium } = await import('playwright-core');
  browser = await chromium.launch({ executablePath: findChromium(), headless: true, args: ['--no-sandbox', '--disable-gpu', '--use-gl=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
  const checks = { window: windowCheck, own: ownCheck, render: renderCheck, set: setCheck, chrome: chromeCheck };
  for (const key of opt('only', Object.keys(checks).join(',')).split(',')) await checks[key](browser);
  writeFileSync(join(OUT, 'output-templates-check.json'), JSON.stringify(results, null, 2));
  const all = Object.values(results).every((r) => r.ok);
  console.log(all ? 'all checks passed' : 'SOME CHECKS FAILED');
  process.exitCode = all ? 0 : 1;
} catch (err) {
  console.error(err?.stack ?? err);
  process.exitCode = 1;
} finally {
  await browser?.close().catch(() => {});
  server?.kill();
}
