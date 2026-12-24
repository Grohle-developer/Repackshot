#!/usr/bin/env node
// Browser check of the GPU phases from G4 on in the built app, on this computer's graphics card: real projects, opened as a
// person opens them, whose Full view the card must render whole, with the CPU's picture.
//
//   npm run engine:build && npm run build && npx vite preview --port 4401 --strictPort
//   node tools/gpu-project-check.mjs --url http://localhost:4401 [--only hdri] [--shots out]
//
// Each project is the app's example changed through the store's own state and written with `serializeProject`. It is opened
// with Open project, rendered on CPU and then on GPU (Settings ▸ Render engine ▸ Render with): with GPU the meter must name
// the card and no reason for the CPU, and the mean brightness of the view be within 1 % of the CPU's, with all but a few of
// its 48 × 36 cells within 12 levels. The first GPU view's seconds are written down (its shader is compiled then).
//
//   hdri   G4: the fixture's HDRI lights, a background image in the frame.
//   sky    G4: the sky, seen.
//   glow   G4: the cap of the example emits, over a plastic collar (an emitter and a chrome turn the caustics on, which are the CPU's).
//   images G5: an image and a height map on the paper, a label on the painted body.
//   cut    G5: an opacity on the cap and a cut-out on the paper.
//   glass  G6: a tinted glass body and a crystal cap, a label on the glass.
//   tyre   G7: the catalogue's old tyre on the body and the new one on the cap: node materials.
//   wear   G7: an old wear with everything on the painted body, the cap and the base.
//   wood   G8: a pine body (its knots) and a walnut cap, an old wear on a bamboo base (its Wood node under the wear).
//   cloth  G8: a denim body, a satin cap and a knit base.
//   lens   G11: the thin lens wide open, seven curved blades, a bright ring, a little chromatic aberration.
//   traced G11: a catalogue lens (a double Gauss) traced through its surfaces, with a gold diffusion in front.
//   fisheye G11: a fisheye panorama from the camera's place.
//   rain   G11: rain and dust on the front glass, the lens stopped down so that they read.
//   causticGlass  G13: a tinted glass body and a crystal cap with the caustics on (Advanced ▸ Caustics: On, Medium quality).
//   causticChrome G13: a chrome body and a crystal cap, caustics on; the light and the parts' own caustic of the example.
//   sectionCut G12: the example cut through its axis, capped.
//   air    G12: dust motes in the air (the forward lobe) before the example.
//   snow   G12: snowflakes (discs) falling before the example.
//   rainfall G12: rain (streaks of clear water) before the example.
//
//
// --renders (G14) instead of the Full view: Render in the render window, on the card and on the workers, of the app's example:
//
//   passes  alpha, depth, normals, part id, shadow and reflection beside the image (Render ▸ Passes), 32 samples at 320 × 180: only the
//           denoiser's guides reach the workers with the card chosen (8 jobs, the CPU's 48 or 325), and every file (the image, the passes) has the CPU's mean (1 % of its range; the part ids' share of
//           values that agree).
//   noise   Finish by Noise at 5 % (512 samples as its cap): the same, and the image has the CPU's mean (2 %) and about its samples.
//
// Results: out/gpu-project-check.json; a screenshot of each on the GPU in --shots.

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { inflateSync } from 'node:zlib';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { createServer } from 'vite';
import { png } from './texture-fixtures.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const URL_ = opt('url', 'http://localhost:4401');
const SHOTS = resolve(ROOT, opt('shots', 'out'));
const OUT = join(ROOT, 'out', 'gpu-project-check');
mkdirSync(SHOTS, { recursive: true });
mkdirSync(OUT, { recursive: true });
if (!process.env.REPACKSHOT_CHROMIUM) throw new Error('set REPACKSHOT_CHROMIUM to a Chromium with WebGPU');

const server = await createServer({ root: ROOT, configFile: false, logLevel: 'error', server: { middlewareMode: true, hmr: false, watch: null } });
const load = (path) => server.ssrLoadModule(path);
const { buildExample } = await load('/src/core/example.ts');
const { createInitialState, reduce } = await load('/src/core/store.ts');
const { serializeProject } = await load('/src/io/project.ts');
const { loadBackplate, loadHdri } = await load('/src/io/hdri.ts');
const { instanceFromPreset } = await load('/src/core/materials.ts');
const { registerImage } = await load('/src/core/images.ts');
const { defaultMapping, defaultTextures, newSlot } = await load('/src/core/textures.ts');
const { normalizeOptics } = await load('/src/core/optics.ts');
const { newTracedLens } = await load('/src/core/traced-lens.ts');

/** A picture of four colours with a slope, as a PNG and as its pixels. */
function picture(w, h) {
  const rgba = new Uint8Array(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    const [x, y] = [i % w, Math.floor(i / w)];
    rgba.set([x < w / 2 ? 190 : 60, Math.round((150 * y) / h) + 40, y < h / 2 ? 170 : 70, 255], i * 4);
  }
  return { rgba, png: png(w, h, 4, (x, y) => rgba.subarray((y * w + x) * 4, (y * w + x) * 4 + 4)) };
}

const example = () => {
  const s = reduce(createInitialState(), { type: 'scene/addModel', payload: buildExample({}), replace: true });
  return reduce(s, { type: 'camera/frame' });
};
/** The example with another material, `preset` changed by `patch`, on its part `key` (base, body, label, collar, cap). */
const dressed = (s, key, preset, patch = {}) => {
  const part = Object.values(s.scene.nodes).find((n) => n.key === key);
  const made = instanceFromPreset(part.material, preset, 121);
  return { ...s, materials: { ...s.materials, [part.material]: { ...made, ...patch, params: { ...made.params, ...patch.params } } } };
};

/** An image of a material, from its pixels. */
function texture(id, w, h, at) {
  const bytes = png(w, h, 4, at);
  const rgba8 = new Uint8Array(w * h * 4);
  for (let i = 0; i < w * h; i++) rgba8.set(at(i % w, Math.floor(i / w)), i * 4);
  return registerImage(id, `${id}.png`, { format: 'PNG', bytes, width: w, height: h, channels: 4, rgba8 });
}
const CHECK = () => texture('check', 128, 64, (x, y) => ((x >> 3) + (y >> 3)) % 2 ? [200, 60 + y, 40, 255] : [240, 235, 220, 255]);
const WAVES = () => texture('waves', 64, 64, (x, y) => { const v = Math.round(128 + 60 * Math.sin(x / 4) * Math.cos(y / 5)); return [v, v, v, 255]; });
const LABEL = () => texture('label', 120, 80, (x, y) => [30 + x, 120, 200 - y, Math.hypot(Math.max(0, Math.abs(x - 60) - 20), y - 40) < 36 ? 255 : 0]);
/** Out of the bottle towards its first camera. */
const FRONT = [Math.cos((-125 * Math.PI) / 180), Math.sin((-125 * Math.PI) / 180), 0];

/** The example's active camera with `patch`. */
const camera = (s, patch) => ({ ...s, camera: { ...s.camera, cameras: { ...s.camera.cameras, [s.camera.active]: { ...s.camera.cameras[s.camera.active], ...patch } } } });

const { defaultSection } = await load('/src/core/section.ts');
const withEffect = (s, preset) => reduce(s, { type: 'effect/add', preset });

/** Advanced ▸ Caustics: On, at Medium quality (the engine's photons; on the card, a pass of them for each sample). */
const withCaustics = (s) => ({ ...s, render: { ...s.render, advanced: { ...s.render.advanced, caustics: 'ON', causticsQuality: 'MEDIUM' } } });

const PROJECTS = {
  sectionCut: async () => {
    const s = example();
    return reduce(s, { type: 'section/set', plane: { ...defaultSection(s), cap: true } });
  },
  air: async () => withEffect(example(), 'DUST_MOTES'),
  snow: async () => withEffect(example(), 'SNOW'),
  rainfall: async () => withEffect(example(), 'RAIN'),
  lens: async () => camera(example(), { fstop: 1.4, optics: normalizeOptics({ blades: 7, roundness: 0.3, profile: 'ringBright', profileParam: 0.5, caAmount: 0.5 }) }),
  traced: async () => camera(example(), { fstop: 2.8, optics: normalizeOptics({ traced: newTracedLens('double_gauss_normal'), filters: [{ type: 'DIFFUSION_GOLD', grade: 0.5, tint: null, angleDeg: 0, points: 6 }] }) }),
  tracedPlain: async () => camera(example(), { fstop: 2.8, optics: normalizeOptics({ traced: newTracedLens('double_gauss_normal') }) }),
  fisheye: async () => camera(example(), { projection: 'FISHEYE' }),
  rain: async () => camera(example(), { fstop: 11, optics: normalizeOptics({ frontGlass: { on: true, drops: 0.2, dropSizeMm: 7, dust: 0.05, seed: 3, distanceMm: 0 } }) }),
  hdri: async () => {
    const s = example();
    const hdri = await loadHdri('studio.hdr', new Uint8Array(readFileSync(join(ROOT, 'tests/fixtures/studio.hdr'))), 'hdri:check');
    const p = picture(160, 120);
    const backplate = await loadBackplate('plate.png', p.png, async () => ({ width: 160, height: 120, rgba: p.rgba }), 'plate:check');
    return { ...s, environment: { ...s.environment, kind: 'HDRI', hdri, rotationDeg: 70, background: 'BACKPLATE', backplate, backplateFit: 'FILL' } };
  },
  sky: async () => {
    const s = example();
    return { ...s, environment: { ...s.environment, kind: 'SKY', background: 'ENVIRONMENT' } };
  },
  images: async () => {
    const map = { ...defaultMapping(40), projection: 'CYLINDRICAL' };
    const s = dressed(example(), 'label', 'PAPER', { textures: { ...defaultTextures(), mapping: { ...map, sizeMm: 190, repeat: [6, 3] }, color: newSlot('color', CHECK()), normal: { ...newSlot('normal', WAVES()), height: true, strength: 0.4 } } });
    const label = { id: 'l1', image: LABEL(), origin: FRONT.map((v, i) => (i === 2 ? 74 : 28 * v)), normal: FRONT, uAxis: [-FRONT[1], FRONT[0], 0], widthMm: 26, rotationDeg: 0, depthMm: 12, roughness: 0.5, coat: 0.3, relief: 1 };
    return dressed(s, 'body', 'PAINT_MET', { textures: { ...defaultTextures(), labels: [label] } });
  },
  cut: async () => {
    const map = { ...defaultMapping(190), projection: 'CYLINDRICAL', repeat: [6, 3] };
    const s = dressed(example(), 'label', 'PAPER', { textures: { ...defaultTextures(), mapping: map, alpha: { ...newSlot('alpha', CHECK()), channel: 'G', cutout: true, cutoff: 0.7 } } });
    return dressed(s, 'cap', 'ABS_GLOSS', { params: { opacity: 0.4 } });
  },
  glass: async () => {
    const label = { id: 'l1', image: LABEL(), origin: FRONT.map((v, i) => (i === 2 ? 74 : 28 * v)), normal: FRONT, uAxis: [-FRONT[1], FRONT[0], 0], widthMm: 26, rotationDeg: 0, depthMm: 12, roughness: 0.5, coat: 0, relief: 0.3 };
    return dressed(dressed(example(), 'cap', 'CRYSTAL'), 'body', 'GLASS_TINT', { textures: { ...defaultTextures(), labels: [label] } });
  },
  causticGlass: async () => withCaustics(dressed(dressed(example(), 'cap', 'CRYSTAL'), 'body', 'GLASS_TINT')),
  causticChrome: async () => withCaustics(dressed(dressed(example(), 'cap', 'CRYSTAL'), 'body', 'CHROME')),
  glow: async () => dressed(dressed(example(), 'cap', 'LED_NEUTRAL'), 'collar', 'ABS_GLOSS'),
  tyre: async () => dressed(dressed(example(), 'body', 'TYRE_OLD'), 'cap', 'TYRE_NEW'),
  wood: async () => {
    const s = dressed(dressed(dressed(example(), 'body', 'PINE'), 'cap', 'WALNUT'), 'base', 'BAMBOO');
    const part = Object.values(s.scene.nodes).find((n) => n.key === 'base');
    return reduce(s, { type: 'material/setWear', id: part.material, patch: { amount: 1, edges: 1, scratches: 0.8, smudges: 0.6, dust: 1, dirt: 1, patina: 0.8, roughVar: 1, dents: 0.5 } });
  },
  cloth: async () => dressed(dressed(dressed(example(), 'body', 'DENIM'), 'cap', 'SATIN'), 'base', 'KNIT'),
  wear: async () => {
    let s = dressed(example(), 'body', 'PAINT_MET');
    for (const key of ['body', 'cap', 'base']) {
      const part = Object.values(s.scene.nodes).find((n) => n.key === key);
      s = reduce(s, { type: 'material/setWear', id: part.material, patch: { amount: 1, edges: 1, scratches: 0.8, smudges: 0.6, dust: 1, dirt: 1, patina: 0.8, roughVar: 1, dents: 0.5 } });
    }
    return s;
  },
};

const meter = (page) =>
  page.evaluate(() => {
    const el = document.querySelector('.ov-bl');
    const d = el.dataset;
    return { gpu: d.gpu, why: d.gpuWhy, samples: Number(d.samples), seconds: Number(d.seconds), text: el.innerText.replace(/\s+/g, ' ') };
  });
const samples = (page, n) => page.waitForFunction((k) => Number(document.querySelector('.ov-bl')?.dataset.scale) === 1 && Number(document.querySelector('.ov-bl')?.dataset.samples) >= k, n, { timeout: 240000 });
async function choose(page, value) {
  const list = page.locator('.sw [data-row="engine.device"] select');
  if (!(await page.locator('.sw').count())) await page.keyboard.press('Control+Comma');
  await page.locator('#sw-opt-engine').click();
  await list.waitFor({ timeout: 10000 });
  await list.selectOption(value);
  await page.waitForTimeout(800);
  await page.keyboard.press('Escape');
}
const cells = (page) =>
  page.evaluate(() => {
    const c = [...document.querySelectorAll('.vp-canvas-host canvas')].find((x) => x.getAttribute('aria-hidden') === 'true');
    const { data, width: w, height: h } = c.getContext('2d').getImageData(0, 0, c.width, c.height);
    const sum = new Float64Array(48 * 36);
    const n = new Float64Array(48 * 36);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const k = Math.floor((y * 36) / h) * 48 + Math.floor((x * 48) / w);
      const i = (y * w + x) * 4;
      sum[k] += (data[i] + data[i + 1] + data[i + 2]) / 3;
      n[k]++;
    }
    const grid = [...sum].map((s, k) => s / n[k]);
    return { grid, mean: grid.reduce((a, b) => a + b, 0) / grid.length };
  });

/** The planes of a PNG of 8 or 16 bits (grey, RGB or RGBA, not interlaced) as numbers 0..1: `channels` of them per pixel. */
function decodePng(buf) {
  let at = 8;
  let ihdr = null;
  const idat = [];
  while (at < buf.length) {
    const len = buf.readUInt32BE(at);
    const type = buf.toString('latin1', at + 4, at + 8);
    if (type === 'IHDR') ihdr = buf.subarray(at + 8, at + 8 + len);
    if (type === 'IDAT') idat.push(buf.subarray(at + 8, at + 8 + len));
    at += 12 + len;
  }
  const [w, h, depth, colour] = [ihdr.readUInt32BE(0), ihdr.readUInt32BE(4), ihdr[8], ihdr[9]];
  const channels = { 0: 1, 2: 3, 4: 2, 6: 4 }[colour];
  const bytes = depth / 8;
  const raw = inflateSync(Buffer.concat(idat));
  const stride = w * channels * bytes;
  const step = channels * bytes;
  const pixels = new Uint8Array(h * stride);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)];
    for (let i = 0; i < stride; i++) {
      const left = i >= step ? pixels[y * stride + i - step] : 0;
      const up = y > 0 ? pixels[(y - 1) * stride + i] : 0;
      const corner = y > 0 && i >= step ? pixels[(y - 1) * stride + i - step] : 0;
      const [pa, pb, pc] = [Math.abs(up - corner), Math.abs(left - corner), Math.abs(left + up - 2 * corner)];
      const predicted = f === 1 ? left : f === 2 ? up : f === 3 ? (left + up) >> 1 : f === 4 ? (pa <= pb && pa <= pc ? left : pb <= pc ? up : corner) : 0;
      pixels[y * stride + i] = (raw[y * (stride + 1) + 1 + i] + predicted) & 255;
    }
  }
  const values = new Float32Array(w * h * channels);
  for (let i = 0; i < values.length; i++) values[i] = depth === 16 ? ((pixels[i * 2] << 8) | pixels[i * 2 + 1]) / 65535 : pixels[i] / 255;
  return { width: w, height: h, channels, values };
}

/** The files of a ZIP (stored or deflated). */
function unzip(buf) {
  const out = [];
  for (let at = 0; at + 30 <= buf.length && buf.readUInt32LE(at) === 0x04034b50; ) {
    const [method, size, nameLen, extraLen] = [buf.readUInt16LE(at + 8), buf.readUInt32LE(at + 18), buf.readUInt16LE(at + 26), buf.readUInt16LE(at + 28)];
    const name = buf.toString('utf8', at + 30, at + 30 + nameLen);
    const body = buf.subarray(at + 30 + nameLen + extraLen, at + 30 + nameLen + extraLen + size);
    out.push({ name, bytes: method === 0 ? body : inflateSync(body) });
    at += 30 + nameLen + extraLen + size;
  }
  return out;
}

const results = {};
let failed = 0;
const browser = await chromium.launch({ executablePath: process.env.REPACKSHOT_CHROMIUM, headless: true, args: ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist'] });
/** G14: a Render in the render window of the example, with `how` done to the window first: the files it downloads, and the jobs the workers were given meanwhile. */
async function renderOnce(device, how) {
  const context = await browser.newContext({ viewport: { width: 1400, height: 900 }, acceptDownloads: true });
  // The workers' jobs: what a render the card does leaves them none of.
  await context.addInitScript(() => {
    // The file pickers off: a project opens through a file chooser and a render is a download.
    for (const n of ['showSaveFilePicker', 'showOpenFilePicker']) Object.defineProperty(window, n, { value: undefined, configurable: true });
    window.__jobs = 0;
    const post = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (m, ...rest) {
      if (m && (m.type === 'job' || m.type === 'blocks')) window.__jobs++;
      return post.call(this, m, ...rest);
    };
  });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => (m.type() === 'error' || /gpu:/.test(m.text())) && !m.text().startsWith('Failed to load resource') && !m.location().url.startsWith('https://api.github.com/') && errors.push(m.text()));
  const files = [];
  page.on('download', async (d) => files.push({ name: d.suggestedFilename(), bytes: readFileSync(await d.path()) }));
  // The app's example, opened as a person opens it, its Full view on the engine chosen (the card names itself in the meter); then Fast, so that the viewport asks the workers for nothing while it renders.
  const file = join(OUT, 'render-example.repack');
  writeFileSync(file, Buffer.from(await serializeProject(example()).arrayBuffer()));
  await page.goto(`${URL_}/?lang=en&theme=dark&mode=full`, { timeout: 120000 });
  await page.waitForSelector('#app[data-ready="1"]', { timeout: 90000 });
  const chooser = page.waitForEvent('filechooser', { timeout: 30000 });
  await page.locator('canvas[aria-label="viewport"]').focus();
  await page.keyboard.press('Control+o');
  await (await chooser).setFiles(file);
  await page.waitForFunction(() => document.querySelectorAll('.tree-name').length > 2, null, { timeout: 60000 });
  if ((await page.evaluate(() => document.querySelector('.ov-bl')?.dataset.mode)) !== 'full') await page.keyboard.press('Control+Shift+R');
  await page.waitForFunction(() => document.querySelector('.ov-bl')?.dataset.mode === 'full', null, { timeout: 90000 });
  await choose(page, device);
  if (device === 'GPU') await page.waitForFunction(() => document.querySelector('.ov-bl')?.dataset.gpu, null, { timeout: 120000 });
  else await page.waitForFunction(() => Number(document.querySelector('.ov-bl')?.dataset.samples) >= 8 && !document.querySelector('.ov-bl')?.dataset.gpu, null, { timeout: 120000 });
  await page.locator('.hdr .seg button').first().click();
  await page.waitForTimeout(1500);
  await page.evaluate(() => (window.__jobs = 0));
  await page.keyboard.press('Control+Enter');
  await page.waitForSelector('.rw');
  const field = async (selector, value) => {
    const el = page.locator(selector).first();
    await el.dblclick();
    const input = el.locator('input');
    await input.fill(String(value));
    await input.press('Enter');
  };
  await field('.rw [data-section="rw.size"] .num[aria-label="Width"]', 320);
  await how(page, field);
  const t0 = Date.now();
  await page.locator('.rw-foot .btn-primary').click();
  await page.waitForSelector('.rv[data-ready="1"]', { timeout: 600000 });
  await page.waitForTimeout(1500);
  const seconds = (Date.now() - t0) / 1000;
  const jobs = await page.evaluate(() => window.__jobs);
  const data = await page.locator('.rv-data').textContent();
  await context.close();
  return { files, jobs, seconds, data, errors };
}

const meanOf = (png, c) => {
  let sum = 0;
  for (let i = c; i < png.values.length; i += png.channels) sum += png.values[i];
  return sum / (png.width * png.height);
};
const RENDERS = {
  passes: async () => {
    const how = async (page, field) => {
      await field('.rw .num[aria-label="Samples"]', 32);
      for (const k of ['alpha', 'depth', 'normal', 'partId', 'shadow', 'reflection']) await page.locator(`.rw .chip[data-pass="${k}"]`).click();
      await page.locator('.rw .seg button', { hasText: 'PNG 16-bit' }).first().click();
    };
    const [gpu, cpu] = [await renderOnce('GPU', how), await renderOnce('CPU', how)];
    const list = (r) => r.files.flatMap((f) => (f.name.endsWith('.zip') ? unzip(f.bytes) : [f])).filter((f) => f.name.endsWith('.png'));
    const [a, b] = [list(gpu), list(cpu)];
    const names = b.map((f) => f.name).sort();
    const notes = [];
    // The denoiser's guides are the workers' (a few samples, G2): a handful of jobs, not the render's hundreds.
    let ok = gpu.jobs <= 16 && cpu.jobs > 3 * gpu.jobs && JSON.stringify(a.map((f) => f.name).sort()) === JSON.stringify(names) && names.length >= 7 && gpu.errors.length === 0;
    for (const f of b) {
      const mine = a.find((g) => g.name === f.name);
      if (!mine) continue;
      const [x, y] = [decodePng(mine.bytes), decodePng(f.bytes)];
      const kind = /_(alpha|depth|normals?|partid|shadow|reflection)/i.exec(f.name)?.[1]?.toLowerCase() ?? 'image';
      let good;
      let note;
      if (kind === 'partid') {
        let same = 0;
        for (let i = 0; i < x.values.length; i++) if (Math.abs(x.values[i] - y.values[i]) < 1e-3) same++;
        good = same / x.values.length > 0.99;
        note = `${((same / x.values.length) * 100).toFixed(2)} % of the values the same`;
      } else {
        const diffs = Array.from({ length: Math.min(x.channels, 3) }, (_, c) => Math.abs(meanOf(x, c) - meanOf(y, c)));
        good = diffs.every((d) => d < 0.01) && x.width === y.width;
        note = `means differ by ${diffs.map((d) => d.toFixed(4)).join(' ')}`;
      }
      ok &&= good;
      notes.push(`${f.name}: ${note}`);
    }
    return { ok, gpuJobs: gpu.jobs, cpuJobs: cpu.jobs, files: names, seconds: [gpu.seconds, cpu.seconds], notes, errors: gpu.errors };
  },
  noise: async () => {
    const how = async (page, field) => {
      await field('.rw .num[aria-label="Samples"]', 512);
      await page.locator('.rw [data-section="rw.quality"] .seg button', { hasText: 'Noise' }).first().click();
      await field('.rw [data-section="rw.quality"] .num[aria-label="Noise"]', 5);
    };
    const [gpu, cpu] = [await renderOnce('GPU', how), await renderOnce('CPU', how)];
    const image = (r) => r.files.find((f) => f.name.endsWith('.png'));
    const [x, y] = [decodePng(image(gpu).bytes), decodePng(image(cpu).bytes)];
    const diffs = [0, 1, 2].map((c) => Math.abs(meanOf(x, c) - meanOf(y, c)) / Math.max(meanOf(y, c), 1e-3));
    const samples = (r) => Number(/([0-9][0-9,]*) samples/.exec(r.data)?.[1]?.replace(/,/g, '') ?? NaN);
    const ok = gpu.jobs <= 16 && cpu.jobs > 3 * gpu.jobs && diffs.every((d) => d < 0.02) && Math.abs(samples(gpu) - samples(cpu)) <= 0.3 * samples(cpu) && gpu.errors.length === 0;
    return { ok, gpuJobs: gpu.jobs, cpuJobs: cpu.jobs, means: diffs, samples: [samples(gpu), samples(cpu)], data: [gpu.data, cpu.data], seconds: [gpu.seconds, cpu.seconds], errors: gpu.errors };
  },
};
try {
  const only = opt('only', '');
  if (args.includes('--renders')) {
    for (const [name, run] of Object.entries(RENDERS)) {
      if (only && !only.split(',').includes(name)) continue;
      const r = await run();
      if (!r.ok) failed++;
      results[`render ${name}`] = r;
      console.log(`${r.ok ? 'ok  ' : 'FAIL'} render ${name} ${JSON.stringify(r)}`);
    }
  }
  for (const [name, make] of Object.entries(args.includes('--renders') ? {} : PROJECTS)) {
    if (only && !only.split(',').includes(name)) continue;
    const file = join(OUT, `${name}.repack`);
    writeFileSync(file, Buffer.from(await serializeProject(await make()).arrayBuffer()));
    const context = await browser.newContext({ viewport: { width: 1400, height: 900 } });
    await context.addInitScript(() => {
      for (const n of ['showSaveFilePicker', 'showOpenFilePicker']) Object.defineProperty(window, n, { value: undefined, configurable: true });
    });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => (m.type() === 'error' || /gpu:/.test(m.text())) && !m.text().startsWith('Failed to load resource') && errors.push(m.text()));
    await page.goto(`${URL_}/?lang=en&theme=dark&mode=full`, { timeout: 120000 });
    await page.waitForSelector('#app[data-ready="1"]', { timeout: 90000 });
    const chooser = page.waitForEvent('filechooser', { timeout: 30000 });
    await page.locator('canvas[aria-label="viewport"]').focus();
    await page.keyboard.press('Control+o');
    await (await chooser).setFiles(file);
    await page.waitForFunction(() => document.querySelectorAll('.tree-name').length > 2, null, { timeout: 60000 });
    if ((await page.evaluate(() => document.querySelector('.ov-bl')?.dataset.mode)) !== 'full') await page.keyboard.press('Control+Shift+R');
    await page.waitForFunction(() => document.querySelector('.ov-bl')?.dataset.mode === 'full', null, { timeout: 90000 });
    await choose(page, 'CPU');
    await samples(page, 128);
    const cpu = await cells(page);
    await choose(page, 'GPU');
    const t0 = Date.now();
    await page.waitForFunction(() => { const d = document.querySelector('.ov-bl')?.dataset; return d?.gpu || (d?.gpuWhy && d.gpuWhy !== 'COMPILING'); }, null, { timeout: 240000 });
    const first = (Date.now() - t0) / 1000;
    await samples(page, 200);
    await page.waitForTimeout(2500);
    const m = await meter(page);
    const gpu = await cells(page);
    await page.screenshot({ path: join(SHOTS, `gpu-project-${name}.png`) });
    const diff = gpu.grid.map((v, k) => Math.abs(v - cpu.grid[k])).sort((a, b) => b - a);
    const over = diff.filter((v) => v > 12).length;
    const ok = m.gpu !== '' && m.why === '' && Math.abs(gpu.mean / cpu.mean - 1) < 0.01 && over <= 8 && errors.length === 0;
    if (!ok) failed++;
    results[name] = { ok, meter: m, firstSeconds: first, mean: [cpu.mean, gpu.mean], worst: diff.slice(0, 3), over, errors };
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${name} ${JSON.stringify(results[name])}`);
    await context.close();
  }
} finally {
  await browser.close();
  await server.close();
  writeFileSync(join(ROOT, 'out', 'gpu-project-check.json'), JSON.stringify(results, null, 1));
}
process.exit(failed ? 1 : 0);
