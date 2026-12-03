#!/usr/bin/env node
// Browser check of focus stacking (phase O5), with the local Chromium, swiftshader and the real rt.wasm: the interface's
// own clicks, on the example, seen from near through its lens at f/1.4.
//
//   npm run build && node tools/focus-stack-check.mjs [--url http://host:port] [--shots docs/ui]
//
// Without --url it serves dist/ with `vite preview` on port 4407 and stops it at the end.
//
//   (a) Focus stacking on: the rows, the plan's line with its number of shots; a smaller aperture needs fewer;
//   (b) Two distances starts from the product's; two clicks on the product set both ends (one undo entry), and one undo
//       takes them back;
//   (c) the render window says the shots and multiplies the estimate;
//   (d) Render, keeping the shots: one PNG per shot and the merged one; while it runs the queue says the shot it is at;
//       the result says it is a stack;
//   (e) the merged image against the same camera's single render and against an f/32 one: the mean error over the product;
//   (f) an EXR of two shots by hand; stacking off again: one download;
//   (g) the same texts in Spanish, and no error on the console.
//
// Results: out/focus-stack-check.json; the pictures in out/focus-stack-check/. With --shots <dir> also the captures of the
// gallery: o5-stack-inspector.png and o5-stack-compare.png (single render, stack, f/32).

import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 4407;
const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const SHOTS = opt('shots', null) ? resolve(ROOT, opt('shots', null)) : null;
const OUT = join(ROOT, 'out', 'focus-stack-check');
mkdirSync(OUT, { recursive: true });
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
const SAMPLES = Number(opt('samples', '48'));
const WIDTH = Number(opt('width', '960'));

const results = {};
let failed = 0;
const fail = (msg) => {
  throw new Error(msg);
};
const check = (key, ok, detail = {}) => {
  results[key] = { ok: Boolean(ok), ...detail };
  if (!ok) failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${key} ${JSON.stringify(detail)}`);
};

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

const CAM = '[data-section="camera"]';
const settle = (page, ms = 400) => page.waitForTimeout(ms);
const plan = (page) => page.locator(`${CAM} [data-stack-plan]`).first();
const shotsNow = async (page) => Number(await plan(page).getAttribute('data-shots'));

async function setNumber(page, selector, value) {
  const el = page.locator(selector).first();
  await el.scrollIntoViewIfNeeded();
  await el.dblclick();
  const input = el.locator('input');
  await input.fill(String(value));
  await input.press('Enter');
  await settle(page, 200);
}

async function segment(page, label, option) {
  await page.locator(`${CAM} [data-stack] .seg[aria-label="${label}"] button`, { hasText: option }).first().click();
  await settle(page, 250);
}

async function open(browser, base, lang) {
  const context = await browser.newContext({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 1, reducedMotion: 'reduce', acceptDownloads: true });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && !m.text().startsWith('Failed to load resource') && !m.location().url.startsWith('https://api.github.com/') && errors.push(m.text()));
  await page.goto(`${base}/?example=1&theme=dark&lang=${lang}&mode=fast&tour=0`);
  await page.waitForSelector('#app[data-ready="1"]', { timeout: 90000 });
  await page.waitForFunction(() => !document.querySelectorAll('.hdr .seg button')[1]?.disabled, null, { timeout: 60000 });
  await settle(page, 1200);
  await page.keyboard.press('Escape');
  return { context, page, errors };
}

/** Renders from the window as it is set and gives the `n` files downloaded, in order, and the texts of the job's row. */
async function render(page, n, name) {
  const files = [];
  const texts = new Set();
  const arrived = new Promise((done, reject) => {
    const timer = setTimeout(() => reject(new Error(`${files.length} of ${n} files arrived`)), 1200000);
    page.on('download', async function take(d) {
      const i = files.push(null) - 1;
      files[i] = { name: d.suggestedFilename(), bytes: readFileSync(await d.path()) };
      if (files.filter(Boolean).length === n) {
        clearTimeout(timer);
        page.off('download', take);
        done();
      }
    });
  });
  await page.locator('.render-btn').click();
  await page.waitForSelector('.rw');
  await page.locator('.rw-foot .btn-primary').click();
  await page.locator('.ws-tab[data-workspace="queue"]').click();
  let over = false;
  const watch = (async () => {
    while (!over) {
      for (const t of await page.evaluate(() => [...document.querySelectorAll('.queue-row[data-status="RUNNING"]')].flatMap((e) => e.textContent.match(/(?:Shot|Toma) \d+ (?:of|de) \d+/g) ?? []))) texts.add(t);
      await new Promise((r) => setTimeout(r, 300));
    }
  })();
  await arrived;
  over = true;
  await watch;
  await page.locator('.ws-tab[data-workspace="render"]').click();
  await page.waitForSelector('.rv[data-ready="1"]', { timeout: 60000 });
  const said = await page.locator('.rv-data').first().textContent();
  await page.keyboard.press('Escape');
  await page.waitForSelector('.rv', { state: 'detached', timeout: 10000 });
  await settle(page, 400);
  for (const f of files) writeFileSync(join(OUT, `${name}-${f.name}`), f.bytes);
  return { files, texts: [...texts], said };
}

async function windowSettings(page, width, samples) {
  await page.locator('.render-btn').click();
  await page.waitForSelector('.rw');
  await setNumber(page, '.rw [data-section="rw.size"] .num[aria-label="Width"]', width);
  await setNumber(page, '.rw .num[aria-label="Samples"]', samples);
  const note = await page.locator('.rw [data-stack-note]').textContent();
  const estimate = await page.locator('.rw-estimate').first().textContent();
  await page.keyboard.press('Escape');
  await page.waitForSelector('.rw', { state: 'detached' });
  return { note, estimate };
}

/** In the page: the luminance error of pictures against a reference inside a box, and its local contrast (the sharpness). */
const compare = (page, images, box) =>
  page.evaluate(
    async ({ images, box }) => {
      const read = async (b64) => {
        const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
        const bmp = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
        const c = new OffscreenCanvas(bmp.width, bmp.height);
        const g = c.getContext('2d');
        g.drawImage(bmp, 0, 0);
        const { data, width, height } = g.getImageData(0, 0, bmp.width, bmp.height);
        const y = new Float32Array(width * height);
        for (let i = 0; i < y.length; i++) y[i] = (0.2126 * data[i * 4] + 0.7152 * data[i * 4 + 1] + 0.0722 * data[i * 4 + 2]) / 255;
        return { y, width, height };
      };
      const all = [];
      for (const b of images) all.push(await read(b));
      const ref = all[all.length - 1];
      const { width: w, height: h } = ref;
      return all.map((im) => {
        let e = 0;
        let n = 0;
        let lap = 0;
        for (let y = Math.round(box[1] * h); y < box[3] * h; y++) {
          for (let x = Math.round(box[0] * w); x < box[2] * w; x++) {
            const i = y * w + x;
            e += (im.y[i] - ref.y[i]) ** 2;
            const l = 4 * im.y[i] - im.y[i - 1] - im.y[i + 1] - im.y[i - w] - im.y[i + w];
            lap += l * l;
            n++;
          }
        }
        return { rms: Math.round(Math.sqrt(e / n) * 1e4) / 1e4, sharpness: Math.round(Math.sqrt(lap / n) * 1e4) / 1e4 };
      });
    },
    { images: images.map((b) => b.toString('base64')), box },
  );

let server = null;
let browser = null;
try {
  if (!existsSync(join(ROOT, 'public', 'engine', 'rt.wasm'))) fail('public/engine/rt.wasm is missing: npm run engine:build first');
  if (!existsSync(join(ROOT, 'dist', 'index.html'))) fail('dist/ is missing: npm run build first');
  let base = opt('url', null);
  if (!base) {
    server = spawn(process.execPath, [join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js'), 'preview', '--port', String(PORT), '--strictPort'], { cwd: ROOT, stdio: 'ignore' });
    base = `http://localhost:${PORT}`;
  }
  await waitFor(base);
  const { chromium } = await import('playwright-core');
  browser = await chromium.launch({ executablePath: process.env.REPACKSHOT_CHROMIUM ?? '/opt/pw-browsers/chromium', headless: true, args: ['--no-sandbox', '--use-gl=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
  const { context, page, errors } = await open(browser, base, 'en');
  const canvas = await page.locator('canvas[aria-label="viewport"]').first().boundingBox();
  // From near: the wheel over the product.
  await page.mouse.move(canvas.x + canvas.width / 2, canvas.y + canvas.height / 2);
  await page.mouse.wheel(0, -Number(opt('zoom', '500')));
  await settle(page, 900);

  // (a) the switch, the rows and the plan.
  await setNumber(page, `${CAM} .num[aria-label="Aperture"]`, 1.4);
  const toggle = page.locator(`${CAM} [data-focus-stack]`).first();
  await toggle.scrollIntoViewIfNeeded();
  check('off_by_default', (await toggle.getAttribute('aria-checked')) === 'false' && (await plan(page).count()) === 0);
  await toggle.click();
  await settle(page, 400);
  const wide = await shotsNow(page);
  const line = await plan(page).textContent();
  check('on_says_its_shots', wide > 2 && line.startsWith(`${wide} shots from`) && /neighbours overlap/.test(line), { wide, line });
  await setNumber(page, `${CAM} .num[aria-label="Aperture"]`, 5.6);
  const stopped = await shotsNow(page);
  check('a_smaller_aperture_needs_fewer', stopped < wide && stopped >= 1, { wide, stopped });
  await setNumber(page, `${CAM} .num[aria-label="Aperture"]`, 1.4);

  // (b) two distances, two clicks, one undo.
  await segment(page, 'Sharp between', 'Two distances');
  const ends = () => page.locator(`${CAM} [data-stack-end]`).evaluateAll((els) => els.map((e) => Number((e.matches('[role="spinbutton"]') ? e : e.querySelector('[role="spinbutton"]'))?.getAttribute('aria-valuenow'))));
  const typed = await ends();
  check('by_hand_starts_from_the_product', typed.length === 2 && typed[1] > typed[0] && (await shotsNow(page)) === wide, { typed });
  await page.locator(`${CAM} [data-stack-pick]`).first().click();
  await settle(page, 200);
  const banner = await page.locator('.ov-pick:not(.ov-look):visible').first().textContent();
  const clickAt = async (fx, fy) => {
    await page.mouse.move(canvas.x + canvas.width * fx, canvas.y + canvas.height * fy);
    await page.mouse.down();
    await page.mouse.up();
    await settle(page, 1200);
  };
  await clickAt(0.5, 0.62);
  const second = await page.locator('.ov-pick:not(.ov-look):visible').first().textContent();
  await clickAt(0.5, 0.35);
  const picked = await ends();
  const follows = await page.locator(`${CAM} [data-stack-follows]`).first().textContent();
  check('two_clicks_set_the_range', /nearest/.test(banner) && /farthest/.test(second) && picked[1] > picked[0] && (picked[0] !== typed[0] || picked[1] !== typed[1]) && /follow the points/.test(follows), { banner, second, picked, follows });
  await page.keyboard.press('Escape');
  await page.keyboard.press('Control+z');
  await settle(page, 400);
  const undone = await ends();
  check('one_undo_takes_them_back', JSON.stringify(undone) === JSON.stringify(typed), { undone });
  await segment(page, 'Sharp between', 'The product');
  await page.locator(`${CAM} [data-stack] [role="switch"][aria-label="Keep the shots"]`).first().click();
  await settle(page, 300);
  if (SHOTS) {
    await toggle.scrollIntoViewIfNeeded();
    await settle(page, 400);
    const r = await page.locator(`${CAM} [data-stack]`).first().boundingBox();
    const sec = await page.locator(CAM).first().boundingBox();
    const top = Math.max(0, r.y - 8);
    await page.screenshot({ path: join(SHOTS, 'o5-stack-inspector.png'), clip: { x: sec.x, y: top, width: sec.width, height: Math.min(1000 - top, r.height + 16) } });
  }

  // (c) the render window.
  const w = await windowSettings(page, WIDTH, SAMPLES);
  const n = await shotsNow(page);
  check('the_window_says_the_shots', w.note.includes(`${n} shots of Camera 1`) && w.estimate.endsWith(`× ${n} shots`), { ...w, n });

  // (d) the stack.
  const stack = await render(page, n + 1, 'stack');
  const names = stack.files.map((f) => f.name);
  const merged = stack.files.find((f) => !/_shot\d+\.png$/.test(f.name));
  check('the_shots_and_the_image_are_saved', names.filter((x) => /_shot\d{2}\.png$/.test(x)).length === n && !!merged && names.at(-1) === merged.name, { names });
  check('the_queue_says_the_shot', stack.texts.length > 0 && stack.texts.every((t) => t.endsWith(`of ${n}`)), { texts: stack.texts });
  check('the_result_is_a_stack', stack.said.includes(`Focus stack of ${n}`), { said: stack.said });

  // (e) the same camera in one render, and at f/32.
  await toggle.scrollIntoViewIfNeeded();
  await toggle.click();
  await settle(page, 300);
  const one = await render(page, 1, 'one');
  await setNumber(page, `${CAM} .num[aria-label="Aperture"]`, 32);
  const ref = await render(page, 1, 'f32');
  const box = [0.35, 0.15, 0.65, 0.85];
  const [mOne, mStack, mRef] = await compare(page, [one.files[0].bytes, merged.bytes, ref.files[0].bytes], box);
  check('nearer_to_f32_than_one_render', mStack.rms < 0.75 * mOne.rms && mStack.sharpness > mOne.sharpness && mStack.sharpness > 0.75 * mRef.sharpness, { box, one: mOne, stack: mStack, f32: mRef });
  if (SHOTS) {
    const url = (b) => `data:image/png;base64,${b.toString('base64')}`;
    const sheet = await context.newPage();
    await sheet.setViewportSize({ width: 1500, height: 640 });
    await sheet.setContent(
      `<body style="margin:0;background:#111;color:#ddd;font:15px sans-serif;display:grid;grid-template-columns:repeat(3,1fr);gap:6px">${[
        ['f/1.4, one render', one.files[0].bytes],
        [`f/1.4, focus stack of ${n}`, merged.bytes],
        ['f/32, one render', ref.files[0].bytes],
      ]
        .map(([t, b]) => `<figure style="margin:0"><div style="height:600px;background:url(${url(b)}) center/${Math.round(WIDTH * 1.15)}px no-repeat"></div><figcaption style="padding:8px">${t}</figcaption></figure>`)
        .join('')}</body>`,
    );
    await sheet.waitForTimeout(500);
    await sheet.screenshot({ path: join(SHOTS, 'o5-stack-compare.png') });
    await sheet.close();
  }

  // (f) an EXR of two shots by hand.
  await setNumber(page, `${CAM} .num[aria-label="Aperture"]`, 1.4);
  await toggle.scrollIntoViewIfNeeded();
  await toggle.click();
  await settle(page, 300);
  await segment(page, 'Shots', 'By hand');
  await setNumber(page, `${CAM} [data-stack-shots]`, 2);
  check('by_hand_says_what_is_left', (await shotsNow(page)) === 2 && /would overlap/.test(await plan(page).textContent()), { line: await plan(page).textContent() });
  await page.locator(`${CAM} [data-stack] [role="switch"][aria-label="Keep the shots"]`).first().click();
  await page.locator('.render-btn').click();
  await page.waitForSelector('.rw');
  await page.locator('.rw select').filter({ has: page.locator('option[value="EXR"]') }).first().selectOption('EXR').catch(async () => page.locator('.rw button', { hasText: 'EXR' }).first().click());
  await settle(page, 200);
  await page.keyboard.press('Escape');
  await windowSettings(page, 320, 4);
  const exr = await render(page, 1, 'two');
  check('an_exr_of_two_shots', /\.exr$/.test(exr.files[0].name) && exr.files[0].bytes.readUInt32LE(0) === 20000630 && exr.said.includes('Focus stack of 2'), { name: exr.files[0].name, bytes: exr.files[0].bytes.length });
  check('no_errors', errors.length === 0, { errors });
  await context.close();

  // (g) Spanish.
  const es = await open(browser, base, 'es');
  const t = es.page.locator(`${CAM} [data-focus-stack]`).first();
  await t.scrollIntoViewIfNeeded();
  await t.click();
  await settle(es.page, 400);
  const text = await es.page.locator(`${CAM} [data-stack]`).first().innerText();
  check('spanish', /Apilado de enfoque/.test(text) && /Nítido entre/.test(text) && /toma/.test(text) && es.errors.length === 0, { errors: es.errors });
  await es.context.close();
} catch (err) {
  failed++;
  results.error = String(err?.stack ?? err);
  console.error(err);
} finally {
  await browser?.close();
  server?.kill();
  writeFileSync(join(ROOT, 'out', 'focus-stack-check.json'), `${JSON.stringify(results, null, 1)}\n`);
}
console.log(failed === 0 ? 'all ok' : `${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
