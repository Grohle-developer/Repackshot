#!/usr/bin/env node
// Browser bench and check of the brush (phases E7c, Y10 and the brush fixes) in headless Chromium, with the app served by
// Vite from this process (REPACKSHOT_CHROMIUM is the browser), Fast mode, the example bottle:
//
//   node tools/brush-bench.mjs [--throttle 4,6] [--part Body|Label|...] [--effect dust] [--strokes 6] [--shot docs/ui/x.png] [--hover x,y] [--profile]
//
// For each CPU throttling rate it drags strokes over the part with the mouse and reports, per pointer event, how long the
// handler took (the dab itself), how long the main thread was busy between a move and the next frame (the dab to screen
// latency), how many frames were dropped, how many textures were uploaded and materials rebuilt, and how much of the part
// one stroke painted (a stroke that paints the whole part is the bug the owner reported). Needs the dev server's
// `window.__repackshot` (src/main.ts). Results: out/brush-bench.json.

import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { createServer } from 'vite';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const THROTTLES = opt('throttle', '1,4,6').split(',').map(Number);
const EFFECT = opt('effect', 'dust');
const PART = opt('part', 'Body');
const SHOT = opt('shot', '');
const PROFILE = args.includes('--profile');
const STROKES = Number(opt('strokes', '4'));
const OUT = join(ROOT, 'out');
mkdirSync(OUT, { recursive: true });

const executablePath = process.env.REPACKSHOT_CHROMIUM;
if (!executablePath || !existsSync(executablePath)) throw new Error('set REPACKSHOT_CHROMIUM to a Chromium or Chrome executable');

const server = await createServer({ root: ROOT, configFile: false, logLevel: 'error', server: { host: '127.0.0.1', port: 0, strictPort: false, hmr: false } });
await server.listen();
const base = server.resolvedUrls?.local[0];
const browser = await chromium.launch({ executablePath, headless: true, args: ['--no-sandbox', '--use-gl=swiftshader', '--enable-unsafe-swiftshader'] });
const settle = (page, ms = 150) => page.evaluate((wait) => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, wait)))), ms);
const results = [];

try {
  for (const rate of THROTTLES) {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });
    const page = await context.newPage();
    const cdp = await context.newCDPSession(page);
    await page.goto(`${base}?lang=en&mode=fast&example=1&tour=0`, { waitUntil: 'load', timeout: 90000 });
    await page.waitForSelector('#app[data-ready="1"]', { timeout: 120000 });
    await page.waitForSelector('[data-id]', { timeout: 60000 });
    await settle(page, 500);
    const canvas = page.locator('canvas[aria-label="viewport"]').first();
    const box = (await canvas.boundingBox());
    await page.locator('[data-id]', { hasText: new RegExp(`^${PART}`, 'i') }).first().click();
    await settle(page, 200);
    await page.keyboard.press('b');
    await page.waitForSelector('[data-brush-bar]:not([hidden])', { timeout: 10000 });
    if ((await page.locator('[data-brush-uvs]:not([hidden])').count()) === 1) {
      await page.locator('[data-brush-make-uvs]').click();
      await page.waitForSelector('[data-brush-uvs][hidden]', { state: 'attached', timeout: 10000 });
    }
    await page.locator('[data-brush-add-effect]').click();
    await page.locator('.floating .menu-item', { hasText: new RegExp(`^${EFFECT}`, 'i') }).first().click();
    await settle(page, 600);

    await page.evaluate(() => {
      const w = window;
      w.__bench = { moves: [], longTasks: 0, frames: [] };
      new PerformanceObserver((l) => {
        for (const e of l.getEntries()) w.__bench.longTasks += e.duration;
      }).observe({ entryTypes: ['longtask'] });
      // The cost of each pointer event's handlers: from dispatch to the end of the task.
      const cv = document.querySelector('canvas[aria-label="viewport"]');
      let last = performance.now();
      const tick = () => {
        const n = performance.now();
        w.__bench.frames.push(n - last);
        last = n;
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
      void cv;
    });
    if (process.env.BENCH_SHOT) await page.screenshot({ path: join(OUT, 'brush-bench.png') });
    console.log(await page.evaluate(() => { const rs = window.__repackshot; const u = rs.ui.get(); return JSON.stringify({ tool: u.brushTool, sel: rs.store.get().selection }); }));
    await cdp.send('Emulation.setCPUThrottlingRate', { rate });
    await cdp.send('Profiler.enable');

    // What one frame of the scene costs here by itself (software GL in headless Chromium, not the tablet's GPU).
    const renderMs = await page.evaluate(() => {
      const p = window.__repackshot.preview();
      const gl = p.renderer.getContext();
      const px = new Uint8Array(4);
      const t = performance.now();
      for (let i = 0; i < 5; i++) {
        p.renderer.render(p.scene, p.camera);
        gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
      }
      return (performance.now() - t) / 5;
    });
    console.log('one frame (software GL), ms:', renderMs.toFixed(1));
    const strokeStats = [];
    let profileStats = {};
    for (let s = 0; s < STROKES; s++) {
      const y0 = 365 + 18 * s;
      await page.evaluate(() => {
        window.__bench.frames = [];
        window.__bench.longTasks = 0;
      });
      const t0 = Date.now();
      await cdp.send('Profiler.start');
      await page.mouse.move(590, y0);
      await page.mouse.down();
      const N = 40;
      for (let i = 1; i <= N; i++) {
        await page.mouse.move(590 + 100 * (i / N), y0 + Math.sin(i / 4) * 8);
      }
      await page.mouse.up();
      const wall = Date.now() - t0;
      {
        const { profile } = await cdp.send('Profiler.stop');
        const self = new Map();
        const dt = profile.timeDeltas;
        const byId = new Map(profile.nodes.map((n) => [n.id, n]));
        let program = 0;
        let idle = 0;
        let gc = 0;
        let app = 0;
        profile.samples.forEach((id, i) => {
          const n = byId.get(id);
          const ms = (dt[i] ?? 0) / 1000;
          const name = n.callFrame.functionName;
          if (name === '(program)') program += ms;
          else if (name === '(idle)') idle += ms;
          else if (name === '(garbage collector)') gc += ms;
          else {
            app += ms;
            const k = `${name || '(anon)'} ${n.callFrame.url.split('/').slice(-2).join('/')}:${n.callFrame.lineNumber + 1}`;
            self.set(k, (self.get(k) ?? 0) + ms);
          }
        });
        profileStats = { appJsMs: Math.round(app), programMs: Math.round(program), gcMs: Math.round(gc), idleMs: Math.round(idle) };
        if (PROFILE && s === 1) console.log([...self].sort((a, b) => b[1] - a[1]).slice(0, 14).map(([k, v]) => `${v.toFixed(0).padStart(7)} ms  ${k}`).join(String.fromCharCode(10)));
      }
      await settle(page, 300);
      const paintStats = await page.evaluate(() => window.__repackshot.preview().paintStats?.() ?? null);
      const info = await page.evaluate(async () => {
        const rs = window.__repackshot;
        const [pb, pa, me] = await Promise.all([import('/src/core/paint-brush.ts'), import('/src/core/paint.ts'), import('/src/core/meshes.ts')]);
        const st = rs.store.get();
        const out = { frames: window.__bench.frames.slice(), longTasks: window.__bench.longTasks, layers: [] };
        for (const [part, p] of Object.entries(st.paint ?? {})) for (const l of p.layers) out.layers.push({ part, id: l.id, opacity: l.opacity, tiles: Object.keys(l.tiles).length, size: l.size });
        for (const [part, p] of Object.entries(st.paint ?? {})) {
          const l = p.layers[0];
          const data = me.getMesh(st.scene.nodes[part].mesh.id);
          const sf = pb.surfaceOf(data, 1);
          const all = new pb.MaskEditor({ size: l.size, tiles: {} });
          pb.fillSurface(all, sf);
          const mask = pa.maskPixels(l);
          let on = 0;
          let total = 0;
          for (let i = 0; i < mask.length; i++) {
            const y = Math.floor(i / l.size);
            const x = i % l.size;
            if (all.get(x, y) > 0) total++;
            if (mask[i] > 0) on++;
          }
          out.coverage = { painted: on, surface: total, fraction: +(on / total).toFixed(3) };
        }
        return out;
      });
      const f = info.frames.filter((x) => x > 0).sort((a, b) => a - b);
      strokeStats.push({ ...profileStats, wallMsPer: wall / 40, worstFrame: f[f.length - 1] ?? 0, medianFrame: f[Math.floor(f.length / 2)] ?? 0, longTaskMs: info.longTasks, layers: info.layers, coverage: info.coverage, overlay: paintStats });
    }
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
    if (SHOT && rate === THROTTLES[0]) {
      const [hx, hy] = opt('hover', '1000,700').split(',').map(Number);
      await page.mouse.move(hx - 3, hy);
      await page.mouse.move(hx, hy);
      await settle(page, 600);
      mkdirSync(dirname(resolve(ROOT, SHOT)), { recursive: true });
      await page.screenshot({ path: resolve(ROOT, SHOT) });
    }
    results.push({ rate, strokes: strokeStats });
    console.log(JSON.stringify({ rate, strokes: strokeStats.map((s) => ({ ...s, layers: s.layers.map((l) => `${l.id}:${l.tiles}t`).join(',') })) }));
    await context.close();
  }
  writeFileSync(join(OUT, 'brush-bench.json'), JSON.stringify(results, null, 2));
} finally {
  await browser.close();
  await server.close();
}
