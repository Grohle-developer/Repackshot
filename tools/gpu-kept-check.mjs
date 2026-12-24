#!/usr/bin/env node
// Browser check of phase G18 on this computer's graphics card, through the launcher (engine/target/release/repackshot, which serves dist/;
// its page in this Chromium): the card is not given up, and it is said who renders.
//
//   npm run engine:build && npm run build && (in engine/) cargo build --release -p rt-app
//   REPACKSHOT_CHROMIUM=... node tools/gpu-kept-check.mjs
//
//   view    the card draws the Full view; the browser's graphics process is stopped (what a driver reset does to it):
//           the native engine shows the view, and the card again as soon as the browser gives it.
//   render  the same in the middle of a Render (Measure performance): it is made again on the card that comes back, and says so.
//   empty   a frame with nothing in it over a transparent background: the card's, and the card goes on (it was taken for a card that fails).
//   log     the launcher's log says which card there is, that it was lost and who rendered.
//
// Results: out/gpu-kept-check.json.

import { spawn } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { createServer } from 'vite';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
if (!process.env.REPACKSHOT_CHROMIUM) throw new Error('set REPACKSHOT_CHROMIUM to a Chromium with WebGPU');
const results = {};
let failed = 0;
const check = (name, ok, data) => {
  results[name] = { ok, ...data };
  if (!ok) failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name} ${JSON.stringify(data)}`);
};

const bin = ['repackshot.exe', 'repackshot'].map((n) => join(ROOT, 'engine/target/release', n)).find(existsSync);
if (!bin) throw new Error('no launcher: cargo build --release -p rt-app in engine/');
const dir = join(ROOT, 'out', 'gpu-kept');
rmSync(dir, { recursive: true, force: true });
mkdirSync(dir, { recursive: true });
const exe = join(dir, bin.endsWith('.exe') ? 'repackshot.exe' : 'repackshot');
copyFileSync(bin, exe);
writeFileSync(join(dir, 'portable.txt'), '');
const child = spawn(exe, ['--serve-only', '--app-dir', join(ROOT, 'dist'), '--port', '4196'], { cwd: dir, stdio: ['ignore', 'pipe', 'pipe'] });
/** A Chromium of its own for each part: one whose graphics process stops twice in a short while is refused the card for minutes. */
const launch = () => chromium.launch({ executablePath: process.env.REPACKSHOT_CHROMIUM, headless: true, args: ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist'] });
const url = new Promise((done, reject) => {
  let text = '';
  const timer = setTimeout(() => reject(new Error(`the launcher printed no URL: ${text}`)), 20000);
  const read = (c) => {
    text += c;
    const m = /http:\/\/127\.0\.0\.1:\d+\/#token=[0-9a-f]{32}/.exec(text);
    if (m) {
      clearTimeout(timer);
      done(m[0]);
    }
  };
  child.stdout.on('data', read);
  child.stderr.on('data', read);
});

/** The app in a Chromium of its own, once the card draws its view. */
async function app(part) {
  const browser = await launch();
  try {
    const page = await (await browser.newContext({ viewport: { width: 1600, height: 1000 } })).newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto((await url).replace('/#', '/?lang=en&theme=dark&example=1&mode=full#'));
    await page.waitForSelector('#app[data-ready="1"]', { timeout: 90000 });
    // The first start of a portable folder opens the model chooser.
    await page.locator('.sw .sw-chooser button', { hasText: 'Done' }).click({ timeout: 4000 }).catch(() => undefined);
    await page.keyboard.press('Escape');
    const meter = () => page.evaluate(() => { const d = document.querySelector('.ov-bl').dataset; return { gpu: d.gpu, why: d.gpuWhy, samples: Number(d.samples) }; });
    /** Seconds until the meter says it. */
    const until = async (what, fn, ms) => {
      const t = Date.now();
      for (;;) {
        const m = await meter();
        if (fn(m)) return (Date.now() - t) / 1000;
        if (Date.now() - t > ms) throw new Error(`${what}: ${JSON.stringify(m)}`);
        await page.waitForTimeout(50);
      }
    };
    /** Stops the graphics process of this Chromium (its own process id, asked of it), as a driver reset does. */
    const crash = async () => {
      const cdp = await browser.newBrowserCDPSession();
      const { processInfo } = await cdp.send('SystemInfo.getProcessInfo');
      const gpu = processInfo.find((p) => p.type === 'GPU');
      if (!gpu) throw new Error('this browser has no graphics process');
      process.kill(gpu.id, 'SIGKILL');
    };
    await until('the card draws the view', (m) => m.gpu !== '' && m.samples > 16, 60000);
    await part({ page, meter, until, crash, errors });
  } finally {
    await browser.close();
  }
}

const PARTS = {
  // (The browser holds the page still while it starts another graphics process: who shows the view meanwhile may never be seen.)
  view: () => app(async ({ page, meter, until, crash, errors }) => {
    const { gpu } = await meter();
    const said = [];
    page.on('console', (m) => /^gpu: the card (was lost|is )/.test(m.text()) && said.push(m.text()));
    const t = Date.now();
    await crash();
    for (; said.length < 2 && Date.now() - t < 60000; ) await page.waitForTimeout(100);
    const opened = (Date.now() - t) / 1000;
    const drawn = opened + (await until('the card is back', (m) => m.gpu !== '' && m.samples > 4, 60000));
    check('view', said.length === 2 && /was lost/.test(said[0]) && errors.length === 0, { card: gpu, said, secondsToTheCard: opened, secondsToItsPicture: drawn, errors });
  }),
  // A Render of ten seconds (Settings ▸ Render engine ▸ Measure performance), interrupted in the middle.
  render: () => app(async ({ page, crash, errors }) => {
    await page.keyboard.press('Control+Comma');
    await page.locator('#sw-opt-engine').click();
    const row = page.locator('.sw [data-row="engine.measure"]');
    await row.locator('button').first().click();
    await page.waitForTimeout(3000);
    await crash();
    await page.waitForFunction(() => /samples per pixel/.test(document.querySelector('.sw [data-row="engine.measure"]')?.textContent ?? ''), null, { timeout: 90000 });
    const made = (await row.innerText()).replace(/\s+/g, ' ').replace(/^.*Measure \(10 s\) /, '');
    check('render', /GPU ·/.test(made) && errors.length === 0, { made, errors });
  }),
  // The card's own page (tools/gpu-check.mjs): the tracer, alone.
  empty: async () => {
    const server = await createServer({ root: ROOT, configFile: false, logLevel: 'error', server: { host: '127.0.0.1', port: 0, hmr: false, watch: null } });
    await server.listen();
    const browser = await launch();
    try {
      const page = await browser.newPage();
      await page.goto(`${server.resolvedUrls.local[0]}tests/browser/gpu.html`);
      await page.waitForFunction(() => window.gpuReady === true, null, { timeout: 60000 });
      await page.evaluate(() => window.gpuOpen(false));
      const empty = await page.evaluate(() => window.gpuEmpty(16));
      check('empty', empty.light === 0 && empty.computed === empty.pixels, empty);
    } finally {
      await browser.close();
      await server.close();
    }
  },
};
try {
  for (const [name, part] of Object.entries(PARTS)) await part().catch((err) => check(name, false, { error: String(err).slice(0, 600) }));
  const file = ['data/logs/repackshot.log', 'logs/repackshot.log'].map((f) => join(dir, f)).find(existsSync);
  const lines = (file ? readFileSync(file, 'utf8') : '').split('\n').filter((l) => /page:/.test(l));
  const said = (re) => lines.some((l) => re.test(l));
  check('log', said(/gpu: the card is /) && said(/gpu: the card was lost/), { lines });
} finally {
  child.kill();
  writeFileSync(join(ROOT, 'out', 'gpu-kept-check.json'), JSON.stringify(results, null, 1));
}
process.exit(failed ? 1 : 0);
