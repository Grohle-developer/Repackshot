#!/usr/bin/env node
// Browser check of phase Y1 (the product page with its variants): the page a package writes, opened on its own from disk,
// as the unpacked ZIP (index.html with its files beside it) and as the single HTML file.
//
//   REPACKSHOT_Y1_PACKAGE=out/y1 npx vitest run tests/y1-product-page.test.ts      (writes the packages: no engine)
//   REPACKSHOT_CHROMIUM=… node tools/viewer360-page-check.mjs [--package out/y1] [--shots docs/ui]
//
//   swatches   one button of the picker for each variant, with its name and its colour; one is checked; the strip is a
//              radio group the keyboard reaches (Tab goes in once, the arrows move through it, Space and Enter choose).
//   swap       choosing another variant keeps the angle and the height and shows the other variant's pictures.
//   photo      the Photo button opens the variant's still full size in a dialog: the focus goes in and comes back, Escape,
//              a click and the back gesture close it, and the page it was over is where it was.
//   asks       nothing is asked of any address but the package's own files.
//   es, calm   the Spanish page says its words in Spanish; turning by itself starts, and not for a visitor who asked for
//              less motion.
//
// Screenshots (docs/ui): viewer360-product-page.png (the swatches) and viewer360-product-photo.png (the Photo). Results:
// out/viewer360-page-check.json.

import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium } from 'playwright-core';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const PACKAGE = resolve(ROOT, opt('package', 'out/y1'));
const SHOTS = resolve(ROOT, opt('shots', 'out'));
if (!process.env.REPACKSHOT_CHROMIUM) throw new Error('set REPACKSHOT_CHROMIUM');
mkdirSync(SHOTS, { recursive: true });

const results = {};
let failed = 0;
const check = (name, ok, data = {}) => {
  results[name] = { ok: !!ok, ...data };
  if (!ok) failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name} ${JSON.stringify(data)}`);
};

const state = (page) =>
  page.evaluate(() => {
    const s = document.getElementById('v360-stage');
    return { frame: Number(s.dataset.frame), shown: Number(s.dataset.shown), variant: document.getElementById('v360').dataset.variant ?? '0', playing: s.dataset.playing === '1' };
  });
const waitShown = (page, i) => page.waitForFunction((n) => Number(document.getElementById('v360-stage').dataset.shown) === n, i, { timeout: 5000 }).then(() => true, () => false);
const swatches = (page) => page.evaluate(() => [...document.querySelectorAll('#v360-variants button')].map((b) => ({ role: b.getAttribute('role'), checked: b.getAttribute('aria-checked'), tab: b.tabIndex, name: b.textContent, colour: getComputedStyle(b.querySelector('.v360-dot')).backgroundColor })));
const dialog = (page) => page.evaluate(() => {
  const d = document.getElementById('v360-photo');
  const img = document.getElementById('v360-photo-img');
  return { open: !d.hidden, label: d.getAttribute('aria-label'), loaded: img.complete && img.naturalWidth > 0, width: img.naturalWidth, shown: img.getBoundingClientRect().width, focus: document.activeElement?.id ?? '' };
});

async function open(browser, url, options = {}) {
  const context = await browser.newContext({ viewport: { width: 900, height: 600 }, ...options });
  const page = await context.newPage();
  const requests = [];
  const errors = [];
  context.on('request', (r) => requests.push(r.url()));
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await page.goto(url);
  await page.waitForSelector('#v360[data-ready="1"]', { timeout: 30000 });
  return { context, page, requests, errors };
}

async function one(browser, name, file, shots) {
  const url = pathToFileURL(file).href;
  const { context, page, requests, errors } = await open(browser, url, { reducedMotion: 'reduce' });
  const dir = pathToFileURL(dirname(file)).href;

  // The picker.
  let sw = await swatches(page);
  check(`${name}.swatches`, sw.length === 3 && sw.every((b) => b.role === 'radio') && sw.map((b) => b.name).join() === 'Blue,Copper,Graphite' && sw.map((b) => b.checked).join() === 'true,false,false' && sw.map((b) => b.tab).join() === '0,-1,-1', { sw });
  check(`${name}.colours`, sw[0].colour === 'rgb(34, 85, 170)' && sw[1].colour === 'rgb(184, 115, 51)' && sw[2].colour === 'rgb(58, 61, 66)', { colours: sw.map((b) => b.colour) });
  const group = await page.evaluate(() => ({ role: document.getElementById('v360-variants').getAttribute('role'), label: document.getElementById('v360-variants').getAttribute('aria-label'), shown: !document.getElementById('v360-variants').hidden }));
  check(`${name}.group`, group.role === 'radiogroup' && group.label === 'Variants' && group.shown, group);
  await page.screenshot({ path: join(shots, name === 'disk' ? 'viewer360-product-page.png' : `viewer360-product-page-${name}.png`) });

  // The swap keeps the angle and the height.
  for (let i = 0; i < 3; i++) await page.keyboard.press('ArrowRight');
  const before = await state(page);
  const hash = (p) => p.locator('#v360-view').screenshot().then((b) => b.toString('base64'));
  const blue = await hash(page);
  await page.locator('#v360-variants button', { hasText: 'Copper' }).click();
  const ok = await waitShown(page, 3);
  const after = await state(page);
  const copper = await hash(page);
  sw = await swatches(page);
  check(`${name}.swap`, before.frame === 3 && after.frame === 3 && after.shown === 3 && after.variant === '1' && ok && blue !== copper && sw.map((b) => b.checked).join() === 'false,true,false' && sw.map((b) => b.tab).join() === '-1,0,-1', { before, after, differs: blue !== copper });

  // The keyboard: the arrows move through the swatches and do not turn the product.
  await page.locator('#v360-variants button[aria-checked="true"]').focus();
  await page.keyboard.press('ArrowRight');
  await waitShown(page, 3);
  const third = await state(page);
  const focus = await page.evaluate(() => document.activeElement.textContent);
  await page.keyboard.press('ArrowRight');
  const wrapped = await state(page);
  await page.keyboard.press('ArrowLeft');
  const back = await state(page);
  check(`${name}.keys`, third.variant === '2' && third.frame === 3 && focus === 'Graphite' && wrapped.variant === '0' && back.variant === '2' && back.frame === 3, { third, focus, wrapped, back });
  await page.keyboard.press('ArrowLeft');
  const second = await state(page);
  await page.keyboard.press('Tab');
  const out = await page.evaluate(() => document.activeElement.id);
  check(`${name}.tab`, second.variant === '1' && out !== '' && !(await page.evaluate(() => document.activeElement.closest('#v360-variants'))), { second, out });

  // The photo.
  await page.locator('#v360-photo-open').focus();
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.getElementById('v360-photo-img').complete && document.getElementById('v360-photo-img').naturalWidth > 0, null, { timeout: 5000 }).catch(() => {});
  let d = await dialog(page);
  const imgSrc = await page.evaluate(() => document.getElementById('v360-photo-img').src);
  const inert = await page.evaluate(() => document.getElementById('v360-stage').inert);
  check(`${name}.photo`, d.open && d.label === 'Photo of Copper' && d.loaded && d.width === 960 && d.focus === 'v360-photo-close' && inert && /stills\/copper\.png$|^data:image\/png/.test(imgSrc), { ...d, inert, src: imgSrc.slice(0, 60) });
  await page.screenshot({ path: join(shots, name === 'disk' ? 'viewer360-product-photo.png' : `viewer360-product-photo-${name}.png`) });
  await page.keyboard.press('ArrowRight');
  check(`${name}.photo.keys`, (await state(page)).variant === '1', await state(page));
  await page.keyboard.press('Escape');
  d = await dialog(page);
  check(`${name}.photo.escape`, !d.open && d.focus === 'v360-photo-open', d);
  await page.locator('#v360-photo-open').click();
  await page.mouse.click(450, 300);
  d = await dialog(page);
  check(`${name}.photo.click`, !d.open && d.focus === 'v360-photo-open', d);
  // The back gesture closes the photo and leaves the page where it is.
  await page.locator('#v360-photo-open').click();
  const opened = (await dialog(page)).open;
  await page.goBack().catch(() => {});
  await page.waitForTimeout(300);
  d = await dialog(page).catch(() => ({ open: 'gone' }));
  check(`${name}.photo.back`, opened && d.open === false && (await page.url()) === url, { opened, ...d, url: await page.url() });
  // A key press closed it with the history entry: no step is left over.
  await page.locator('#v360-photo-open').click();
  await page.keyboard.press('Escape');
  await page.waitForTimeout(300);
  check(`${name}.photo.history`, (await page.url()) === url && !(await dialog(page)).open, { url: await page.url() });

  const own = requests.filter((r) => !r.startsWith('data:') && !r.startsWith(dir) && r !== url);
  check(`${name}.asks`, own.length === 0 && errors.length === 0, { own, errors });
  await context.close();
}

async function spanish(browser, file) {
  const url = pathToFileURL(file).href;
  const calm = await open(browser, url, { reducedMotion: 'reduce' });
  const words = await calm.page.evaluate(() => ({ lang: document.documentElement.lang, group: document.getElementById('v360-variants').getAttribute('aria-label'), photo: document.getElementById('v360-photo-open').getAttribute('aria-label'), close: document.getElementById('v360-photo-close').getAttribute('aria-label') }));
  await calm.page.locator('#v360-photo-open').click();
  const label = (await dialog(calm.page)).label;
  const still = (await state(calm.page)).playing;
  check('es.words', words.lang === 'es' && words.group === 'Variantes' && words.photo === 'Foto' && words.close === 'Cerrar la foto' && label === 'Foto de Blue', { ...words, label });
  check('es.calm', !still, { playing: still });
  await calm.context.close();
  const busy = await open(browser, url);
  await busy.page.waitForTimeout(400);
  check('es.auto', (await state(busy.page)).playing, await state(busy.page));
  // Choosing another variant while it turns goes on turning; opening the photo stops it.
  await busy.page.locator('#v360-variants button', { hasText: 'Graphite' }).click();
  const turning = (await state(busy.page)).playing;
  await busy.page.locator('#v360-photo-open').click();
  const stopped = !(await state(busy.page)).playing;
  check('es.auto.swap', turning && stopped, { turning, stopped });
  await busy.context.close();
}

const browser = await chromium.launch({ executablePath: process.env.REPACKSHOT_CHROMIUM, args: ['--allow-file-access-from-files'] });
try {
  await one(browser, 'disk', join(PACKAGE, 'en', 'bottle', 'index.html'), SHOTS);
  await one(browser, 'single', join(PACKAGE, 'en', 'single.html'), SHOTS);
  await spanish(browser, join(PACKAGE, 'es', 'bottle', 'index.html'));
} finally {
  await browser.close();
}
mkdirSync(join(ROOT, 'out'), { recursive: true });
writeFileSync(join(ROOT, 'out', 'viewer360-page-check.json'), JSON.stringify(results, null, 2));
console.log(failed === 0 ? 'all checks passed' : `${failed} checks failed`);
process.exit(failed === 0 ? 0 : 1);
