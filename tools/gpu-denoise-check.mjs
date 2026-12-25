#!/usr/bin/env node
// G20: check of the graphics card's denoiser against the engine's, on this computer's card:
//
//   npm run engine:build && node tools/gpu-denoise-check.mjs [--only glasses,drops] [--samples 16] [--size 320x240] [--glass 0|1|both]
//        [--preset FULL|VIEWPORT|both] [--strength 1] [--adaptive 0.05] [--again] [--buffers MB] [--times 5] [--without GLASS,...] [--sheet out/x.png]
//
//   Each scene of tests/browser/gpu-scene.ts is rendered and denoised on the card (src/render/gpu/denoiser.ts, in a page of the local
//   Chromium). The engine's module (public/engine/rt.wasm) then makes its own guides of the scene and denoises the card's image twice:
//     filter   by the card's own guides: the same numbers in, so what differs is the filter alone (its last bits)
//     guides   the card's guides against the engine's: the surfaces, the normals and the depths of the ray through the centre of each pixel, one by one,
//              and the colour, whose samples are of other random numbers, by blocks of 8 x 8
//     image    how far (RMS, in display values) the card's denoised image is from the finished one (--far samples), and how far the engine's own is (its image,
//              its guides, its filter, as many samples): the card's is not to be farther
//   It fails over the limits below. --adaptive T: an image finished by noise, each block with its own samples. --again: the image given back to
//   the card from the page (a view that is over). --buffers: the card taken to have buffers of that many MB, so that the image goes by bands.
//   Results: out/gpu-denoise-check.json; --sheet: the noisy image, the card's and the engine's.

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
const SAMPLES = Number(opt('samples', '16'));
const SIZE = opt('size', '320x240').split('x').map(Number);
const both = (v, all) => (v === 'both' ? all : [v]);
const RUNS = both(opt('glass', 'both'), ['0', '1']).flatMap((g) => both(opt('preset', 'both'), ['FULL', 'VIEWPORT']).map((preset) => ({ glass: g === '1', preset })));
const FAR = Number(opt('far', '2048'));
const ASK = { far: FAR, strength: Number(opt('strength', '1')), again: args.includes('--again'), times: Number(opt('times', '1')), ...(opt('adaptive', '') ? { adaptive: Number(opt('adaptive', '')) } : {}), ...(opt('buffers', '') ? { buffersMB: Number(opt('buffers', '')) } : {}) };
/** What may differ: of the filter (the RMS and the 999th thousandth of the difference over the image's mean), of the guides (shares of the pixels; the colour's blocks, times the noise of the engine's own), of the image (the card's error over that with the engine's guides). */
const LIMITS = { filter: 0.0005, filterWorst: 0.01, surface: 0.002, normal: 0.005, normalThroughGlass: 0.015, depth: 0.003, colour: 1.6, mean: 0.01, image: 1.1 };
if (!process.env.REPACKSHOT_CHROMIUM) throw new Error('set REPACKSHOT_CHROMIUM to a Chromium with WebGPU');
if (!existsSync(join(ROOT, 'public/engine/rt.wasm'))) throw new Error('no public/engine/rt.wasm: npm run engine:build');
mkdirSync(join(ROOT, 'out'), { recursive: true });

const bytes = (b64) => {
  const b = Buffer.from(b64, 'base64');
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
};
const floats = (b64) => new Float32Array(bytes(b64));
const words = (b64) => new Uint32Array(bytes(b64));

const server = await createServer({ root: ROOT, configFile: false, logLevel: 'error', server: { host: '127.0.0.1', port: 0, hmr: false, watch: null } });
await server.listen();
const { loadRt } = await server.ssrLoadModule('/tests/wasm-engine.ts');
const { PassAccumulator, Scratch, tileAlbedo, tileExact, tileGuideAlbedo, tileGuideNormal } = await server.ssrLoadModule('/src/render/pass-planes.ts');
const { DENOISE_GUIDE_MASK, denoiseBand, denoiseImage } = await server.ssrLoadModule('/src/render/denoise.ts');
const { GUIDE_GLASS_BIT } = await server.ssrLoadModule('/src/render/pass-planes.ts');
const { rescaledPlane, rescaledSums, BLOCK } = await server.ssrLoadModule('/src/render/adaptive.ts');
const { Accumulator, tileGrid } = await server.ssrLoadModule('/src/render/tiles.ts');

/** The engine's guides of a scene, as the workers make them (render/worker.ts), and as the denoiser reads them; `image`: its image of as many samples too. */
async function engineGuides(rsb, w, h, samples, glass, first = 0, image = null) {
  const rt = await loadRt();
  const file = new Uint8Array(bytes(rsb));
  const ptr = rt.rt_alloc(file.length);
  new Uint8Array(rt.memory.buffer, ptr, file.length).set(file);
  const scene = rt.rt_scene_load(ptr, file.length);
  rt.rt_free(ptr, file.length);
  if (!scene) throw new Error('the engine refuses the scene');
  const mask = DENOISE_GUIDE_MASK | (glass ? GUIDE_GLASS_BIT : 0);
  const tiles = tileGrid(w, h);
  const passes = new PassAccumulator(w, h, mask, tiles);
  const scratch = new Scratch(rt);
  for (const t of tiles) {
    const n = t.w * t.h * 3;
    passes.setExact(t.index, tileExact(rt, scene, t, mask, scratch));
    if (glass) passes.setGuideNormal(t.index, tileGuideNormal(rt, scene, t, scratch));
    const albedo = new Float32Array(n * samples);
    const through = glass ? new Float32Array(n * samples) : undefined;
    for (let s = 0; s < samples; s++) {
      tileAlbedo(rt, scene, t, first + s, scratch, albedo, s * n);
      if (through) tileGuideAlbedo(rt, scene, t, first + s, scratch, through, s * n);
    }
    passes.addAlbedo(t.index, 0, samples, albedo, through);
    if (image) {
      const out = rt.rt_alloc(t.w * t.h * 16);
      const rgba = new Float32Array(t.w * t.h * 4 * samples);
      for (let s = 0; s < samples; s++) {
        if (rt.rt_render_tile_rgba(scene, t.x, t.y, t.w, t.h, s, out) !== 0) throw new Error('the engine does not render the tile');
        rgba.set(new Float32Array(rt.memory.buffer, out, t.w * t.h * 4), s * t.w * t.h * 4);
      }
      rt.rt_free(out, t.w * t.h * 16);
      image.add(t.index, 0, samples, rgba);
    }
  }
  rt.rt_scene_free(scene);
  return passes.resolveForDenoise();
}

/** How far a picture is from the finished one: the RMS over its pixels, in display values. */
function error(sum, samples, far) {
  const level = (v) => Math.min(1, Math.max(0, v)) ** (1 / 2.2);
  let e = 0;
  for (let i = 0; i < sum.length; i++) if (i % 4 !== 3) e += (level(sum[i] / samples) - level(far[i] / FAR)) ** 2;
  return Math.sqrt(e / ((sum.length / 4) * 3));
}

/** The noise of the blocks of the guides' colour: that of the engine with half the samples, twice, brought to the difference of two of all of them. */
function colourNoise(a, b, w, h) {
  return guidesApart({ ...a }, { ...b }, w, h).colour / Math.SQRT2;
}

/** The root mean square and the 999th thousandth of the difference of two sums, over the mean of the second; of the pixels where `of` says so. */
function apart(a, b, samples, of = null) {
  const n = a.length / 4;
  let [sum, level, count] = [0, 0, 0];
  const all = [];
  for (let p = 0; p < n; p++) {
    let [d, l] = [0, 0];
    for (let c = 0; c < 3; c++) {
      d = Math.max(d, Math.abs(a[p * 4 + c] - b[p * 4 + c]));
      l += b[p * 4 + c] / 3;
    }
    level += l;
    if (of && !of(p)) continue;
    count++;
    sum += d * d;
    all.push(d);
  }
  level = Math.max(level / n, 1e-9 * samples);
  all.sort((x, y) => x - y);
  return { rms: Math.sqrt(sum / Math.max(1, count)) / level, worst: (all[Math.floor(all.length * 0.999)] ?? 0) / level };
}

/** The card's guides against the engine's. */
function guidesApart(card, engine, w, h) {
  const n = w * h;
  let [surface, normal, depth, same] = [0, 0, 0, 0];
  for (let p = 0; p < n; p++) {
    if (card.partId[p] !== engine.partId[p] || card.materialId[p] !== engine.materialId[p]) {
      surface++;
      continue;
    }
    if (engine.partId[p] === 0) continue;
    same++;
    let d = 0;
    for (let c = 0; c < 3; c++) d = Math.max(d, Math.abs(card.normal[p * 3 + c] - engine.normal[p * 3 + c]));
    if (!(d < 0.02)) normal++;
    if (!(Math.abs(card.depth[p] - engine.depth[p]) <= 1e-3 * Math.abs(engine.depth[p]) + 1e-6)) depth++;
  }
  // The colour: the means of the picture, and its blocks'.
  let [ma, mb, sq, blocks] = [0, 0, 0, 0];
  for (let y = 0; y + 8 <= h; y += 8) {
    for (let x = 0; x + 8 <= w; x += 8) {
      const [a, b] = [[0, 0, 0], [0, 0, 0]];
      for (let j = 0; j < 8; j++) for (let i = 0; i < 8; i++) for (let c = 0; c < 3; c++) {
        const o = ((y + j) * w + x + i) * 3 + c;
        a[c] += card.albedo[o] / 64;
        b[c] += engine.albedo[o] / 64;
      }
      for (let c = 0; c < 3; c++) {
        ma += a[c];
        mb += b[c];
        sq += (a[c] - b[c]) ** 2;
      }
      blocks += 3;
    }
  }
  return { surface: surface / n, normal: normal / Math.max(1, same), depth: depth / Math.max(1, same), colour: Math.sqrt(sq / blocks) / Math.max(1e-3, mb / blocks), mean: Math.abs(ma - mb) / Math.max(1e-3, mb) };
}

const shown = (sum, samples) => {
  const out = Buffer.alloc(sum.length);
  for (let i = 0; i < sum.length; i++) {
    const v = Math.max(0, sum[i] / samples);
    out[i] = i % 4 === 3 ? 255 : Math.min(255, 255 * (v <= 0.0031308 ? 12.92 * v : 1.055 * Math.min(1, v) ** (1 / 2.4) - 0.055));
  }
  return out.toString('base64');
};

const browser = await chromium.launch({ executablePath: process.env.REPACKSHOT_CHROMIUM, headless: true, args: ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist'] });
const results = {};
const pictures = [];
let ok = true;
try {
  const page = await browser.newPage();
  page.on('console', (m) => ['error', 'warning'].includes(m.type()) && console.log(`page: ${m.text().slice(0, 1500)}`));
  page.on('pageerror', (e) => console.log(`page: ${e}`));
  await page.goto(`${server.resolvedUrls.local[0]}tests/browser/gpu.html`);
  await page.waitForFunction(() => window.gpuReady === true, null, { timeout: 60000 });
  const adapter = await page.evaluate((s) => window.gpuOpen(s), args.includes('--software'));
  if (!adapter) throw new Error('no WebGPU here');
  console.log(`adapter: ${adapter}; ${SIZE.join(' × ')}, ${SAMPLES} samples`);
  const only = opt('only', 'example,glasses,bottle,drops,images,lens,motionBevel,furPatch,panoramaPart,catcher');
  const without = opt('without', '').split(',').filter(Boolean);
  for (const name of only.split(',')) {
    const engines = new Map();
    for (const run of RUNS) {
      const label = `${name} ${run.preset}${run.glass ? ' through glass' : ''}`;
      const r = await page.evaluate(([n, s, size, ask, w]) => window.gpuDenoise(n, s, size, ask, w), [name, SAMPLES, SIZE, { ...ASK, ...run, guides: Math.min(64, SAMPLES) }, without]);
      const { width: w, height: h } = r;
      const card = { width: w, height: h, partId: words(r.part), materialId: words(r.material), albedo: floats(r.albedo), normal: floats(r.normal), depth: floats(r.depth) };
      const clean = floats(r.clean);
      // An image finished by noise goes to the engine's filter as the page's: rescaled to its most samples, with each pixel's own.
      let [sum, lum2, counts] = [floats(r.sum), floats(r.lum2), undefined];
      if (r.blocks) {
        const blocks = new Int32Array(bytes(r.blocks));
        sum = rescaledSums(sum, w, h, blocks, r.samples);
        lum2 = rescaledPlane(lum2, w, h, blocks, r.samples);
        counts = Float32Array.from({ length: w * h }, (_, p) => blocks[Math.floor(Math.floor(p / w) / BLOCK) * Math.ceil(w / BLOCK) + Math.floor((p % w) / BLOCK)]);
      }
      const rt = await loadRt();
      const filtered = (guides, of = { sum, lum2 }) => denoiseImage(w, h, r.samples, of.sum, of.lum2, guides, 1, async (job) => denoiseBand(rt, job), run.preset, ASK.strength, counts);
      const shots = Math.min(64, SAMPLES);
      if (!engines.has(run.glass)) {
        const half = Math.max(1, shots >> 1);
        const [one, two] = [await engineGuides(r.rsb, w, h, half, run.glass), await engineGuides(r.rsb, w, h, half, run.glass, half)];
        const image = r.blocks || engines.size > 0 ? null : new Accumulator(w, h, tileGrid(w, h), { lum2: true });
        engines.set(run.glass, { guides: await engineGuides(r.rsb, w, h, shots, run.glass, 0, image), noise: colourNoise(one, two, w, h), image: image ?? [...engines.values()][0]?.image ?? null });
      }
      const { guides: engine, noise, image: own } = engines.get(run.glass);
      // (An image finished by noise has the card's own samples of each block: the engine's filter is given the same image.)
      const [same, whole] = [await filtered(card), await filtered(engine, own ?? undefined)];
      const f = apart(clean, same, r.samples);
      const g = guidesApart(card, engine, w, h);
      const far = floats(r.far);
      const i = { card: error(clean, r.samples, far), engine: error(whole, r.samples, far), noisy: error(sum, r.samples, far) };
      const alpha = (() => {
        for (let p = 3; p < clean.length; p += 4) if (Math.abs(clean[p] - sum[p]) > 1e-3 * r.samples) return false;
        return true;
      })();
      const wrong = [
        !(f.rms <= LIMITS.filter) && 'filter', !(f.worst <= LIMITS.filterWorst) && 'filter (worst)', !(g.surface <= LIMITS.surface) && 'surfaces', !(g.normal <= (run.glass ? LIMITS.normalThroughGlass : LIMITS.normal)) && 'normals', !(g.depth <= LIMITS.depth) && 'depths',
        !(g.colour <= LIMITS.colour * noise + 0.002) && 'colour', !(g.mean <= LIMITS.mean) && 'mean colour', !(i.card <= LIMITS.image * i.engine + 0.0005 && (ASK.strength < 0.5 || i.card <= i.noisy + 0.0005)) && 'image', !alpha && 'coverage',
      ].filter(Boolean);
      if (wrong.length > 0) ok = false;
      results[label] = { filter: f, guides: g, image: i, ms: { first: r.first, next: r.next, pass: r.pass, compile: r.compile }, samples: r.samples, wrong };
      const pc = (v) => `${(100 * v).toFixed(3)} %`;
      console.log(`${wrong.length ? 'FAIL' : 'ok  '} ${label.padEnd(36)} filter ${pc(f.rms)} (worst ${pc(f.worst)})  surfaces ${pc(g.surface)}  normals ${pc(g.normal)}  depths ${pc(g.depth)}  colour ${pc(g.colour)} (noise ${pc(noise)}, mean ${pc(g.mean)})  image ${pc(i.card)} (the engine's ${pc(i.engine)}, noisy ${pc(i.noisy)})  ${r.first.toFixed(0)}/${r.next.toFixed(0)} ms${wrong.length ? `  <- ${wrong.join(', ')}` : ''}${r.gaps.length ? `  gaps: ${r.gaps}` : ''}`);
      if (opt('sheet', '')) pictures.push({ name: label, w, h, shown: [shown(sum, r.samples), shown(clean, r.samples), shown(whole, r.samples)] });
    }
  }
  if (opt('sheet', '')) {
    const sheet = await browser.newPage({ viewport: { width: 3 * SIZE[0] + 40, height: 400 } });
    await sheet.setContent('<body style="margin:8px;font:12px sans-serif;background:#fff;color:#111"></body>');
    await sheet.evaluate((list) => {
      const grid = document.createElement('div');
      grid.style.cssText = 'display:grid;grid-template-columns:repeat(3,auto);gap:6px;justify-content:start';
      for (const p of list) {
        p.shown.forEach((b64, k) => {
          const cell = document.createElement('div');
          const c = Object.assign(document.createElement('canvas'), { width: p.w, height: p.h });
          c.getContext('2d').putImageData(new ImageData(Uint8ClampedArray.from(atob(b64), (x) => x.charCodeAt(0)), p.w, p.h), 0, 0);
          cell.append(Object.assign(document.createElement('div'), { textContent: k === 0 ? p.name : ['', 'graphics card', 'engine'][k] }), c);
          grid.append(cell);
        });
      }
      document.body.append(grid);
    }, pictures);
    await sheet.screenshot({ path: resolve(ROOT, opt('sheet', '')), fullPage: true });
  }
} finally {
  await browser.close();
  await server.close();
}
writeFileSync(join(ROOT, 'out', 'gpu-denoise-check.json'), JSON.stringify(results, null, 1));
console.log(ok ? 'the card denoises as the engine does' : 'the card does NOT denoise as the engine does');
process.exit(ok ? 0 : 1);
