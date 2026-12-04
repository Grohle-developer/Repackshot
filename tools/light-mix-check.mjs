#!/usr/bin/env node
// Browser check of the light mixer (phase K8) in the built app:
//
//   npm run engine:build && npm run build && npx vite preview --port 4403 --strictPort
//   node tools/light-mix-check.mjs [--url http://localhost:4403] [--shots docs/ui]
//
//   open     the button of the Light section opens it, Esc closes it, and nothing is rendered until it is asked for;
//   groups   Render the groups gives a row to each light and to the environment (which has no colour of its own);
//   live     an intensity at 0 and another at 2 change the picture at once, without another render;
//   exr      Save groups writes one EXR per group, the background's too (that they add up: tests/light-mix.test.ts);
//   studio   Save as studio keeps the mix in the library and leaves the open scene as it was;
//   apply    Apply to the scene gives the factors to the lights, and a render of it is the mix (mean within 2 %);
//   undo     one undo brings the lights back;
//   member   a light put in Group A shares a row after rendering again;
//   es       the window in Spanish.
//
// Screenshots (docs/ui): light-mix.png (as rendered), light-mix-evening.png (mixed). Results: out/light-mix-check.json.

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const URL_ = opt('url', 'http://localhost:4403');
const SHOTS = resolve(ROOT, opt('shots', 'out'));
mkdirSync(SHOTS, { recursive: true });
mkdirSync(join(ROOT, 'out'), { recursive: true });

const results = {};
let failed = 0;
const check = (name, ok, data) => {
  results[name] = { ok: Boolean(ok), ...data };
  if (!ok) failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name} ${JSON.stringify(data)}`);
};

const browser = await chromium.launch({ executablePath: process.env.REPACKSHOT_CHROMIUM ?? '/opt/pw-browsers/chromium', headless: true, args: ['--no-sandbox', '--use-gl=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
try {
  const context = await browser.newContext({ viewport: { width: 1600, height: 1000 }, acceptDownloads: true });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && !m.text().startsWith('Failed to load resource') && errors.push(m.text()));
  const files = new Map();
  page.on('download', async (d) => files.set(d.suggestedFilename(), readFileSync(await d.path())));
  await page.goto(`${URL_}/?example=1&setup=THREE_POINT&theme=dark&lang=en&mode=fast`);
  await page.waitForSelector('#app[data-ready="1"]', { timeout: 90000 });
  await page.waitForFunction(() => !document.querySelectorAll('.hdr .seg button')[1]?.disabled, null, { timeout: 60000 });

  const openBtn = page.locator('button', { hasText: /^Light mixer…$/ });
  const LM = '[data-light-mix]';
  const act = (k) => page.locator(`${LM} [data-mix="${k}"]`);
  const rows = () => page.locator(`${LM} .lm-row[data-group]`);
  const mean = () =>
    page.locator(`${LM} canvas`).evaluate((c) => {
      const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
      const s = [0, 0, 0];
      for (let i = 0; i < d.length; i += 4) for (let k = 0; k < 3; k++) s[k] += d[i + k];
      return s.map((v) => v / (d.length / 4));
    });
  const rendered = () => page.waitForFunction(() => /^\d/.test(document.querySelector('[data-mix-status]')?.textContent ?? '') && document.querySelector('[data-light-mix] [data-mix="render"]')?.textContent === 'Render again', null, { timeout: 400000 });
  const setRange = (row, v) =>
    row.locator('input[type="range"]').evaluate((el, value) => {
      el.value = String(value);
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    }, v);
  const setColor = (row, hex) =>
    row.locator('input[type="color"]').evaluate((el, value) => {
      el.value = value;
      el.dispatchEvent(new Event('input', { bubbles: true }));
    }, hex);

  await openBtn.scrollIntoViewIfNeeded();
  await openBtn.click();
  await page.waitForSelector(LM);
  const before = { rows: await rows().count(), status: await page.locator('[data-mix-status]').innerText(), apply: await act('apply').isDisabled() };
  await page.keyboard.press('Escape');
  const closed = (await page.locator(LM).count()) === 0;
  check('open', closed && before.rows === 0 && before.apply, { closed, ...before });

  await openBtn.click();
  await act('render').click();
  await rendered();
  await page.waitForTimeout(300);
  const labels = await rows().evaluateAll((els) => els.map((e) => ({ key: e.dataset.group, color: !!e.querySelector('input[type="color"]') })));
  const status = await page.locator('[data-mix-status]').innerText();
  check('groups', labels.length >= 4 && labels[0].key === 'ENVIRONMENT' && !labels[0].color && labels.slice(1).every((l) => l.color), { labels, status });
  await page.screenshot({ path: join(SHOTS, 'light-mix.png') });
  const neutral = await mean();

  // The groups as files: a row each, and the background colour, which lights nothing and has no row.
  files.clear();
  await act('exr').click();
  const end = Date.now() + 60000;
  while (Date.now() < end && files.size < labels.length + 1) await new Promise((r) => setTimeout(r, 200));
  const names = [...files.keys()];
  check('exr', files.size === labels.length + 1 && names.some((n) => n.endsWith('_BACKDROP.exr')) && names.every((n) => /_light\d_.*\.exr$/.test(n)) && [...files.values()].every((b) => b.readUInt32LE(0) === 20000630), { names });

  const t0 = Date.now();
  await setRange(rows().nth(0), 0.3);
  await setRange(rows().nth(1), 2);
  await setColor(rows().nth(1), '#ffb070');
  await page.waitForTimeout(400);
  const mixed = await mean();
  check('live', mixed.some((v, c) => Math.abs(v - neutral[c]) > 3) && mixed[0] / mixed[2] > neutral[0] / neutral[2], { neutral, mixed, ms: Date.now() - t0 });
  await page.screenshot({ path: join(SHOTS, 'light-mix-evening.png') });

  await act('studio').click();
  await page.locator(`${LM} .lm-foot .text-input`).fill('Evening');
  await page.locator(`${LM} .lm-foot .btn-primary`, { hasText: /^Save/ }).click();
  await page.waitForTimeout(500);
  const stillApplies = !(await act('apply').isDisabled());
  await page.keyboard.press('Escape');
  await page.locator('button', { hasText: /^Studios$/ }).first().click();
  const listed = await page.locator('.app').getByText('Evening', { exact: true }).count();
  await page.locator('button', { hasText: /^Parts$/ }).first().click();
  check('studio', stillApplies && listed >= 1, { stillApplies, listed });

  // Again from the start: the window keeps nothing once closed.
  await openBtn.click();
  await act('render').click();
  await rendered();
  await setRange(rows().nth(0), 0.3);
  await setRange(rows().nth(1), 2);
  await setColor(rows().nth(1), '#ffb070');
  await page.waitForTimeout(400);
  const want = await mean();
  await act('apply').click();
  await page.waitForSelector(LM, { state: 'detached' });
  await openBtn.click();
  await act('render').click();
  await rendered();
  await page.waitForTimeout(300);
  const got = await mean();
  const off = Math.max(...want.map((v, c) => Math.abs(got[c] - v) / v));
  check('apply', off < 0.02, { want, got, off });
  await page.keyboard.press('Escape');

  await page.keyboard.press('Control+z');
  await openBtn.click();
  await act('render').click();
  await rendered();
  await page.waitForTimeout(300);
  const back = await mean();
  check('undo', Math.max(...neutral.map((v, c) => Math.abs(back[c] - v))) < 0.01, { neutral, back });

  // Two lights in group A share a row.
  const count = await rows().count();
  const members = page.locator(`${LM} .lm-row select`);
  await members.nth(0).selectOption('A');
  await members.nth(1).selectOption('A');
  await act('render').click();
  await page.waitForFunction(() => document.querySelector('[data-light-mix] [data-mix="render"]')?.textContent === 'Stop', null, { timeout: 10000 });
  await rendered();
  const keys = await rows().evaluateAll((els) => els.map((e) => e.dataset.group));
  check('member', keys.includes('GROUP:A') && keys.length === count - 1, { keys, count });
  await page.keyboard.press('Escape');

  const es = await context.newPage();
  await es.goto(`${URL_}/?example=1&setup=THREE_POINT&theme=light&lang=es&mode=fast`);
  await es.waitForSelector('#app[data-ready="1"]', { timeout: 90000 });
  await es.locator('button', { hasText: /^Mezclador de luces…$/ }).click();
  const title = await es.locator(`${LM} .rw-title-text`).innerText();
  check('es', title === 'Mezclador de luces', { title });
  check('no page errors', errors.length === 0, { errors });
} finally {
  await browser.close();
  writeFileSync(join(ROOT, 'out', 'light-mix-check.json'), JSON.stringify(results, null, 2));
}
process.exit(failed ? 1 : 0);
