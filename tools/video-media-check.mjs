#!/usr/bin/env node
// Browser check of phase N7 in the built app (footage and sound from outside in the Video workspace), with the local Chrome
// or Chromium, its real WebCodecs and Web Audio. It needs ffmpeg and ffprobe on the PATH: they make the files that come in
// and read the files that go out, so nothing of ours is checked with itself.
//
//   npm run build && node tools/video-media-check.mjs [--url http://localhost:4408] [--port 4408] [--shots docs/ui] [--only edit,late,project,chrome,shot]
//
// Without --url it serves dist/ with `vite preview` on --port and stops it at the end.
//
// The test footage: 320 × 180 at 30 fps, every frame with its own number written as eight black or white bars, and a
// rising tone of a tenth of a second when frame 60 comes on (2 s); a steady 440 Hz tone as the music; a still.
//
//   edit     the files come in through the file input (H.264 and AAC in MP4, VP9 and Opus in WebM, MP3, M4A, OGG, WAV, PNG),
//            each with its size, length and rate; one the browser does not decode says so. On the tracks: the still (1 s),
//            the movie from its second 1, the music under them at half volume with fades. The waveforms are drawn. While
//            it plays the playhead follows the sound's clock, and the frame on the monitor is the playhead's (measured).
//            Exported as MP4 and as WebM and read back by ffmpeg and by the browser: the frames and their times, the
//            tone, how far one is from the other, and the level of the music through its fades. Then with the movie's
//            sound left out: no tone.
//   late     a sound track that starts half a second after its picture (MP4 and WebM) comes out where the file has it.
//   project  saved and opened again: the same files, the same edit, and it exports; without its `media` block: it says what
//            is missing, refuses another file and takes the right one; the old projects' shape opens with nothing of it.
//   chrome   achromatic in both themes, in Spanish.
//   shot     the screenshot: a movie, a still and a voice of the kind people bring in, with music under them.
//
// Screenshot (docs/ui): video-media.png. Results: out/video-media-check.json.

import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const PORT = Number(opt('port', '4408'));
const SHOTS = resolve(ROOT, opt('shots', 'docs/ui'));
const OUT = join(ROOT, 'out');
const DIR = join(OUT, 'video-media');
const RATE = 48000;
mkdirSync(SHOTS, { recursive: true });
rmSync(DIR, { recursive: true, force: true });
mkdirSync(DIR, { recursive: true });
const results = {};
const fail = (msg) => {
  throw new Error(msg);
};

// ------------------------------------------------------------------ the footage, and what it is read with

function ff(bin, list, input) {
  const r = spawnSync(bin, ['-v', 'error', ...list], { cwd: DIR, input, maxBuffer: 1 << 30 });
  if (r.error || r.status !== 0) fail(`${bin} ${list.join(' ')}: ${r.error ?? r.stderr}`);
  return r.stdout;
}

const W = 320;
const H = 180;
const FPS = 30;
const CHIRP = 4800;
/** A tone that rises from 500 to 3000 Hz in a tenth of a second: it agrees with itself at one instant only. */
const chirp = Float32Array.from({ length: CHIRP }, (_, i) => Math.sin((2 * Math.PI * (500 + (1250 * i) / CHIRP) * i) / RATE));

function wav(samples) {
  const b = Buffer.alloc(44 + samples.length * 4);
  b.write('RIFF', 0);
  b.writeUInt32LE(36 + samples.length * 4, 4);
  b.write('WAVEfmt ', 8);
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20);
  b.writeUInt16LE(2, 22);
  b.writeUInt32LE(RATE, 24);
  b.writeUInt32LE(RATE * 4, 28);
  b.writeUInt16LE(4, 32);
  b.writeUInt16LE(16, 34);
  b.write('data', 36);
  b.writeUInt32LE(samples.length * 4, 40);
  samples.forEach((v, i) => {
    b.writeInt16LE(Math.round(v * 32767), 44 + i * 4);
    b.writeInt16LE(Math.round(v * 32767), 46 + i * 4);
  });
  return b;
}

function makeFootage() {
  const frames = Buffer.alloc(W * H * 120);
  for (let n = 0; n < 120; n++) for (let x = 0; x < W; x++) if ((n >> (7 - Math.floor(x / 40))) & 1) for (let y = 0; y < H; y++) frames[n * W * H + y * W + x] = 255;
  const beep = new Float32Array(4 * RATE);
  chirp.forEach((v, i) => (beep[2 * RATE + i] = 0.6 * v));
  writeFileSync(join(DIR, 'beep.wav'), wav(beep));
  writeFileSync(join(DIR, 'music.wav'), wav(Float32Array.from({ length: 10 * RATE }, (_, i) => 0.4 * Math.sin((2 * Math.PI * 440 * i) / RATE))));
  const raw = ['-f', 'rawvideo', '-pix_fmt', 'gray', '-s', `${W}x${H}`, '-r', String(FPS), '-i', '-'];
  // A key frame every 2 s only, as a camera writes them: seeking to each frame would be slow.
  ff('ffmpeg', ['-y', ...raw, '-i', 'beep.wav', '-c:v', 'libx264', '-g', '60', '-crf', '12', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '192k', 'movie.mp4'], frames);
  ff('ffmpeg', ['-y', ...raw, '-i', 'beep.wav', '-c:v', 'libvpx-vp9', '-g', '60', '-b:v', '2M', '-deadline', 'realtime', '-cpu-used', '8', '-pix_fmt', 'yuv420p', '-c:a', 'libopus', 'movie.webm'], frames);
  ff('ffmpeg', ['-y', '-itsoffset', '0.5', '-i', 'beep.wav', '-i', 'movie.mp4', '-map', '1:v', '-map', '0:a', '-c:v', 'copy', '-c:a', 'aac', '-b:a', '192k', 'late.mp4']);
  ff('ffmpeg', ['-y', '-itsoffset', '0.5', '-i', 'beep.wav', '-i', 'movie.webm', '-map', '1:v', '-map', '0:a', '-c:v', 'copy', '-c:a', 'libopus', 'late.webm']);
  for (const [codec, name] of [['libmp3lame', 'voice.mp3'], ['aac', 'voice.m4a'], ['libopus', 'voice.ogg']]) ff('ffmpeg', ['-y', '-i', 'beep.wav', '-c:a', codec, name]);
  ff('ffmpeg', ['-y', '-f', 'lavfi', '-i', `color=c=gray:s=${W}x${H}`, '-frames:v', '1', 'still.png']);
  writeFileSync(join(DIR, 'notes.mp4'), 'this is not a video');
}

/** The number in a grey frame of `W` × `H`: its eight bars. */
const numberIn = (px, at = 0) => {
  let n = 0;
  for (let b = 0; b < 8; b++) n = n * 2 + (px[at + (H >> 1) * W + b * 40 + 20] > 128 ? 1 : 0);
  return n;
};

/** Where the tone begins in mono samples, seconds (null when it is nowhere), by its largest agreement. */
function toneAt(s) {
  let best = 0;
  let at = -1;
  const score = (o, step) => {
    let sum = 0;
    for (let i = 0; i < CHIRP && o + i < s.length; i += step) sum += s[o + i] * chirp[i];
    return (sum * step) / (CHIRP / 2);
  };
  for (let o = 0; o + CHIRP < s.length; o += 2) {
    const v = score(o, 4);
    if (v > best) {
      best = v;
      at = o;
    }
  }
  let fine = at;
  best = 0;
  for (let o = Math.max(0, at - 24); o < at + 24; o++) {
    const v = score(o, 1);
    if (v > best) {
      best = v;
      fine = o;
    }
  }
  return best > 0.2 ? { t: fine / RATE, level: best } : null;
}

/** The amplitude of `hz` in a tenth of a second around `t`. */
function levelAt(s, t, hz) {
  const a = Math.max(0, Math.round((t - 0.05) * RATE));
  const n = Math.min(4800, s.length - a);
  let re = 0;
  let im = 0;
  for (let i = 0; i < n; i++) {
    re += s[a + i] * Math.cos((2 * Math.PI * hz * i) / RATE);
    im += s[a + i] * Math.sin((2 * Math.PI * hz * i) / RATE);
  }
  return (2 * Math.hypot(re, im)) / n;
}

/** An exported file as ffmpeg reads it: its streams, the number and the time of every frame, its sound. */
function readExport(file) {
  const info = JSON.parse(ff('ffprobe', ['-show_entries', 'stream=codec_name,codec_type,start_time,duration,nb_frames:format=duration', '-of', 'json', file]).toString());
  const times = ff('ffprobe', ['-select_streams', 'v:0', '-show_entries', 'frame=best_effort_timestamp_time', '-of', 'csv=p=0', file]).toString().split(/\r?\n/).filter(Boolean).map((x) => parseFloat(x));
  const px = ff('ffmpeg', ['-i', file, '-map', '0:v:0', '-fps_mode', 'passthrough', '-f', 'rawvideo', '-pix_fmt', 'gray', '-']);
  const numbers = times.map((_, i) => numberIn(px, i * W * H));
  const hasSound = info.streams.some((s) => s.codec_type === 'audio');
  let sound = null;
  if (hasSound) {
    const raw = ff('ffmpeg', ['-i', file, '-map', '0:a:0', '-af', 'aresample=async=1:first_pts=0,pan=mono|c0=c0', '-ar', String(RATE), '-f', 'f32le', '-']);
    sound = new Float32Array(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.length - (raw.length % 4)));
  }
  return { codecs: info.streams.map((s) => s.codec_name), duration: Number(info.format.duration), times, numbers, sound };
}

// ------------------------------------------------------------------ the browser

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

async function open(browser, query) {
  const context = await browser.newContext({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 1 });
  // Downloads and the file input instead of the system's dialogs; and what the sound was asked to play, and when.
  await context.addInitScript(() => {
    for (const n of ['showSaveFilePicker', 'showOpenFilePicker']) Object.defineProperty(window, n, { value: undefined, configurable: true });
    window.__starts = [];
    const start = AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start = function (when = 0, offset = 0, duration) {
      if (!(this.context instanceof OfflineAudioContext)) window.__starts.push({ when, offset, duration, length: this.buffer.duration, now: this.context.currentTime });
      return duration === undefined ? start.call(this, when, offset) : start.call(this, when, offset, duration);
    };
  });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && !m.text().startsWith('Failed to load resource') && errors.push(m.text()));
  await page.goto(`${BASE_URL}/?${query}`);
  await page.waitForSelector('#app[data-ready="1"]', { timeout: 90000 });
  await page.waitForSelector('.video');
  return { page, context, errors };
}

const settle = (page, ms = 60) => page.evaluate((wait) => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, wait)))), ms);
const ok = (cond, text, failures) => {
  if (!cond) failures.push(text);
  return cond;
};
const round = (v, d = 1) => Math.round(v * 10 ** d) / 10 ** d;

/** Brings files in through Import media… and waits for them. */
async function bring(page, names) {
  const before = await page.locator('.vbin-item[data-media]').count();
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.click('[data-action="video.importMedia"]')]);
  await chooser.setFiles(names.map((n) => join(DIR, n)));
  await page.waitForFunction((n) => document.querySelectorAll('.vbin-item[data-media]').length >= n && getComputedStyle(document.querySelector('[data-field="video.reading"]')).display === 'none', before + names.filter((n) => n !== 'notes.mp4').length, { timeout: 120000 });
  await settle(page, 200);
}
const row = (page, name) => page.locator('.vbin-item[data-media]', { has: page.locator('.results-name', { hasText: new RegExp(`^${name.replace('.', '\\.')}$`) }) });
const add = async (page, name) => {
  await row(page, name).locator('[data-action="video.add"]').click();
  await settle(page, 300);
};

async function setNumber(page, selector, value) {
  const el = page.locator(selector).first();
  await el.scrollIntoViewIfNeeded();
  await el.locator('.num-value').dblclick();
  await el.locator('input').fill(String(value));
  await el.locator('input').press('Enter');
  await settle(page, 200);
}
const undoTip = (page) => page.locator('.hdr button[aria-label="Undo"]').first().getAttribute('data-tip');
const clips = (page) => page.evaluate(() => [...document.querySelectorAll('.vt-clip')].map((c) => `${c.querySelector('.vt-name').textContent} ${c.dataset.start}-${c.dataset.end}`));
const toasts = (page) => page.locator('.toast').allTextContents();

/** Nothing selected, the container chosen, and the export: the file, read back. */
async function exportAs(page, container) {
  await page.locator('.vt-track[data-track="titles"]').click({ position: { x: 300, y: 12 } });
  await settle(page, 200);
  const seg = page.locator('[data-field="video.export"] .seg button', { hasText: container === 'MP4' ? /^MP4/ : /^WebM/ });
  if ((await seg.count()) === 0) return null;
  await seg.click();
  await settle(page, 200);
  const said = await page.locator('[data-field="video.exportSound"]').textContent().catch(() => null);
  const [download] = await Promise.all([page.waitForEvent('download', { timeout: 600000 }), page.click('[data-action="video.export"]')]);
  const name = `${Date.now()}_${download.suggestedFilename()}`;
  await download.saveAs(join(DIR, name));
  await page.waitForFunction(() => !document.querySelector('[data-field="video.exporting"]'), null, { timeout: 30000 });
  await settle(page, 300);
  return { name, said };
}

/** The exported file as this browser reads it: the frames at the middle of some of their times, and its sound. */
async function browserRead(page, name, at) {
  const b64 = readFileSync(join(DIR, name)).toString('base64');
  const out = await page.evaluate(
    async ({ b64, at, type, W, H }) => {
      const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
      const v = document.createElement('video');
      v.muted = true;
      v.src = URL.createObjectURL(new Blob([bytes], { type }));
      await new Promise((r, no) => {
        v.onloadeddata = r;
        v.onerror = () => no(new Error('the browser does not decode the export'));
      });
      const c = document.createElement('canvas');
      c.width = W;
      c.height = H;
      const g = c.getContext('2d', { willReadFrequently: true });
      const numbers = [];
      for (const t of at) {
        v.currentTime = t;
        await new Promise((r) => (v.onseeked = r));
        g.drawImage(v, 0, 0, W, H);
        let n = 0;
        for (let b = 0; b < 8; b++) n = n * 2 + (g.getImageData(b * 40 + 20, H >> 1, 1, 1).data[0] > 128 ? 1 : 0);
        numbers.push(n);
      }
      const s = await new OfflineAudioContext(2, 1, 48000).decodeAudioData(bytes.buffer).catch(() => null);
      return { numbers, duration: v.duration, sound: s ? [...s.getChannelData(0)] : null };
    },
    { b64, at, type: name.endsWith('mp4') ? 'video/mp4' : 'video/webm', W, H },
  );
  return { ...out, sound: out.sound ? Float32Array.from(out.sound) : null };
}

// ------------------------------------------------------------------ the checks

/** The edit of `edit` and `project`: the still for 1 s, the movie from its second 1, the music under them. */
async function buildEdit(page, movie = 'movie.mp4') {
  // The first clip gives the edit its size and its 30 fps.
  await add(page, movie);
  await add(page, 'still.png');
  await setNumber(page, '.vinsp .num[aria-label="On screen"]', 1);
  await page.locator('.vt-clip').first().click({ position: { x: 60, y: 14 } });
  await setNumber(page, '.vinsp .num[aria-label="From"]', 1);
  const last = await page.locator('.vt-clip').nth(1).boundingBox();
  const lanes = await page.locator('.vt-lanes').boundingBox();
  await page.mouse.move(last.x + last.width / 2, last.y + 14);
  await page.mouse.down();
  await page.mouse.move(lanes.x + 4, last.y + 14, { steps: 8 });
  await page.mouse.up();
  await settle(page, 300);
}

async function addMusic(page) {
  await page.locator('.vt-scroll').focus();
  await page.keyboard.press('Home');
  await add(page, 'music.wav');
  await setNumber(page, '.vinsp .num[aria-label="Volume"]', 50);
  await setNumber(page, '.vinsp .num[aria-label="Fade in"]', 1);
  await setNumber(page, '.vinsp .num[aria-label="Fade out"]', 1);
}

/** What an export of that edit must be: 4 s, the movie's frame n at n / 30, the tone with frame 60, the music's level. */
function judge(label, read, f, want = { tone: true, music: true }) {
  const at60 = read.times[read.numbers.indexOf(60)];
  const tone = read.sound ? toneAt(read.sound) : null;
  const out = { codecs: read.codecs, duration: read.duration, frames: read.times.length, frame60: at60, tone: tone ? round(tone.t, 4) : null, offsetMs: tone ? round((tone.t - at60) * 1000, 2) : null };
  // The second half of the first second is the still; from 1 s on, frame n of the edit shows frame n of the movie.
  const wrong = read.numbers.map((n, i) => [i, n]).filter(([i, n]) => i >= 30 && n !== i);
  ok(read.times.length === 120 && Math.abs(read.duration - 4) < 0.03, `${label}: ${read.times.length} frames, ${read.duration} s`, f);
  ok(wrong.length === 0, `${label}: frames that show another one: ${JSON.stringify(wrong.slice(0, 8))}`, f);
  ok(Math.abs(at60 - 2) < 0.002, `${label}: frame 60 at ${at60} s`, f);
  if (want.tone) ok(tone !== null && Math.abs(tone.t - at60) < 1 / FPS, `${label}: the tone at ${tone?.t} s, its frame at ${at60} s`, f);
  else ok(tone === null, `${label}: a tone at ${tone?.t} s of a sound left out`, f);
  if (want.music) {
    out.music = Object.fromEntries([0.1, 0.5, 1.5, 3.5, 3.9].map((t) => [t, round(levelAt(read.sound, t, 440), 3)]));
    // 0.4 at half volume is 0.2; up over the first second, down over the last one of the video (the file lasts 10).
    for (const [t, level] of [[0.1, 0.02], [0.5, 0.1], [1.5, 0.2], [3.5, 0.1], [3.9, 0.02]]) ok(Math.abs(out.music[t] - level) < 0.012, `${label}: the music at ${t} s is ${out.music[t]}, not ${level}`, f);
  }
  return out;
}

async function editCheck(browser) {
  const f = [];
  const log = {};
  const { page, context, errors } = await open(browser, 'example=1&tour=0&mode=fast&workspace=video');
  await page.waitForFunction(() => document.querySelector('[data-field="video.export"]') !== null);

  // Files from outside.
  const sounds = ['music.wav', 'voice.mp3', 'voice.m4a', 'voice.ogg'];
  await bring(page, ['movie.mp4', 'movie.webm', 'still.png', ...sounds, 'notes.mp4']);
  log.toasts = await toasts(page);
  ok(log.toasts.some((x) => /does not decode notes\.mp4/.test(x)), `the file that is not a video: ${JSON.stringify(log.toasts)}`, f);
  log.footage = await page.evaluate(() => [...document.querySelectorAll('.vbin-item[data-media]')].map((el) => `${el.dataset.media} | ${el.querySelector('.results-name').textContent} | ${el.querySelector('.results-line').textContent} | ${el.querySelector('img') ? 'picture' : 'icon'}`));
  for (const n of ['movie.mp4', 'movie.webm']) ok(log.footage.some((x) => x.startsWith(`video | ${n} | 4 s · 320 × 180 · 30 fps · with sound · `) && x.endsWith('picture')), `${n} in the footage: ${JSON.stringify(log.footage)}`, f);
  ok(log.footage.some((x) => x.startsWith('image | still.png | 320 × 180 · ')), 'the still in the footage', f);
  for (const n of sounds) ok(log.footage.some((x) => x.startsWith(`audio | ${n} | ${n === 'music.wav' ? '10' : '4'} s · `)), `${n} in the footage: ${JSON.stringify(log.footage)}`, f);
  log.weight = await page.locator('[data-field="video.embedded"]').textContent();
  log.importUndo = await undoTip(page);
  ok(/^Undo: Import voice\.ogg$/.test(log.importUndo ?? ''), `the undo of an import: ${log.importUndo}`, f);

  // On the tracks.
  await buildEdit(page);
  log.clips = await clips(page);
  log.output = await page.locator('[data-field="video.output"]').textContent();
  ok(log.clips.join() === 'still.png 0.000-1.000,movie.mp4 1.000-4.000' && log.output === '320 × 180 · 30 fps', `the track: ${JSON.stringify(log.clips)} ${log.output}`, f);
  await addMusic(page);
  log.sound = await page.evaluate(() => [...document.querySelectorAll('.vt-sound')].map((s) => ({ name: s.querySelector('.vt-name').textContent, start: s.dataset.start, end: s.dataset.end, peak: Number(s.querySelector('.vt-wave')?.dataset.peak ?? 0), past: s.querySelectorAll('.vt-past').length })));
  ok(log.sound.length === 1 && log.sound[0].start === '0.000' && log.sound[0].end === '10.000' && Math.abs(log.sound[0].peak - 0.2) < 0.01 && log.sound[0].past === 1, `the music on its track: ${JSON.stringify(log.sound)}`, f);
  ok((await undoTip(page)) === 'Undo: Edit sound', `the undo of a fade: ${await undoTip(page)}`, f);
  log.total = await page.locator('[data-field="video.total"]').textContent();
  ok(log.total === '2 clips · 4 s · 120 frames · sounds: 1', `the edit: ${log.total}`, f);
  // The movie's own waveform: something where the tone is, nothing elsewhere.
  log.wave = await page.evaluate(() => {
    const d = document.querySelectorAll('.vt-clip')[1].querySelector('.vt-wave path').getAttribute('d');
    const top = d.slice(1, d.indexOf('Z')).split('L').map((p) => p.split(' ').map(Number));
    const half = top.slice(0, top.length / 2);
    const width = half[half.length - 1][0];
    const loud = half.filter(([, y]) => y < 4).map(([x]) => (x / width) * 3);
    return { from: Math.min(...loud), to: Math.max(...loud) };
  });
  ok(Math.abs(log.wave.from - 1) < 0.05 && Math.abs(log.wave.to - 1.1) < 0.05, `the tone in the movie's waveform: ${JSON.stringify(log.wave)}`, f);

  // A sound dragged to another track and later, trimmed at its start, split and muted: each an undo step, all undone.
  const pps = Number(await page.locator('.vt-scroll').getAttribute('data-px-per-s'));
  const block = await page.locator('.vt-sound').boundingBox();
  const lane2 = await page.locator('.vt-sounds').nth(1).boundingBox();
  await page.mouse.move(block.x + 200, block.y + 10);
  await page.mouse.down();
  await page.mouse.move(block.x + 200 + pps, lane2.y + 10, { steps: 6 });
  await page.mouse.up();
  await settle(page, 200);
  const where = () => page.evaluate(() => [...document.querySelectorAll('.vt-sound')].map((s) => `${s.parentElement.dataset.index}:${Number(s.dataset.start).toFixed(1)}-${Number(s.dataset.end).toFixed(1)}`).join());
  log.moved = await where();
  const edge = await page.locator('.vt-sound .vt-trim[data-edge="start"]').boundingBox();
  await page.mouse.move(edge.x + 3, edge.y + 10);
  await page.mouse.down();
  // The track is longer now, so a second of it is narrower.
  await page.mouse.move(edge.x + 3 + Number(await page.locator('.vt-scroll').getAttribute('data-px-per-s')), edge.y + 10, { steps: 6 });
  await page.mouse.up();
  await settle(page, 200);
  log.trimmed = await where();
  await page.click('[data-action="video.muteTrack"] >> nth=1');
  await settle(page, 200);
  log.mutedQuiet = await page.locator('.vt-sounds.is-muted .vt-sound.is-quiet').count();
  ok(log.moved === '1:1.0-11.0' && log.trimmed === '1:2.0-11.0' && log.mutedQuiet === 1, `moved ${log.moved}, trimmed ${log.trimmed}, muted ${log.mutedQuiet}`, f);
  for (let i = 0; i < 3; i++) await page.keyboard.press('Control+z');
  await settle(page, 300);
  ok((await where()) === '0:0.0-10.0', `undone: ${await where()}`, f);

  // Playing: what keeps the time is the sound, and the frame on the monitor is the one of the playhead.
  await page.locator('.vt-scroll').focus();
  await page.keyboard.press('Home');
  await settle(page, 500);
  await page.evaluate(() => {
    window.__starts.length = 0;
    window.__seen = [];
    const c = document.querySelector('.vmon-canvas');
    const g = c.getContext('2d');
    const look = () => {
      let n = 0;
      for (let b = 0; b < 8; b++) n = n * 2 + (g.getImageData(Math.round(((b * 40 + 20) / 320) * c.width), c.height >> 1, 1, 1).data[0] > 128 ? 1 : 0);
      window.__seen.push({ t: Number(c.dataset.t), n, clock: c.dataset.clock });
      window.__look = requestAnimationFrame(look);
    };
    look();
  });
  const began = Date.now();
  await page.click('[data-action="video.play"]');
  await page.waitForTimeout(1000);
  await page.waitForFunction(() => document.querySelector('[data-action="video.play"]').getAttribute('aria-label') === 'Play', null, { timeout: 15000 });
  log.played = { wallSeconds: round((Date.now() - began) / 1000, 2) };
  const { seen, starts } = await page.evaluate(() => {
    cancelAnimationFrame(window.__look);
    return { seen: window.__seen, starts: window.__starts };
  });
  const off = seen.filter((s) => s.clock === 'sound' && s.t > 1.15 && s.t < 3.95).map((s) => s.n - s.t * FPS + 0.5);
  off.sort((a, b) => a - b);
  log.played = { ...log.played, looks: off.length, distinct: new Set(seen.filter((s) => s.t > 1.15).map((s) => s.n)).size, medianFrames: round(off[off.length >> 1] ?? NaN, 2), p05: round(off[Math.floor(off.length * 0.05)] ?? NaN, 2), p95: round(off[Math.floor(off.length * 0.95)] ?? NaN, 2), clock: [...new Set(seen.map((s) => s.clock))] };
  ok(off.length > 20 && Math.abs(log.played.medianFrames) < 1 && log.played.clock.includes('sound') && !log.played.clock.includes('page'), `the picture against the playhead: ${JSON.stringify(log.played)}`, f);
  // The two pieces: the music at once from its start, the movie's sound a second later from its second 1.
  const music = starts.find((s) => s.length > 9);
  const own = starts.find((s) => s.length < 9);
  log.starts = { pieces: starts.length, apart: music && own ? round(own.when - music.when, 4) : null, offset: own?.offset, late: starts.filter((s) => s.when < s.now).length };
  ok(starts.length === 2 && log.starts.apart === 1 && Math.abs(own.offset - 1) < 1e-6 && music.offset === 0 && log.starts.late === 0, `what was played: ${JSON.stringify(log.starts)}`, f);

  // Exported and read back, in both containers.
  for (const container of ['MP4', 'WEBM']) {
    const out = await exportAs(page, container);
    if (!out) {
      log[container] = 'this browser does not encode it';
      continue;
    }
    const read = readExport(out.name);
    log[container] = { ...judge(`${container} by ffmpeg`, read, f), said: out.said };
    ok(read.codecs.join() === (container === 'MP4' ? 'h264,aac' : 'vp9,opus') && out.said === (container === 'MP4' ? 'With sound (AAC).' : 'With sound (Opus).'), `${container}: ${read.codecs} ${out.said}`, f);
    const at = [30, 45, 59, 60, 61, 90, 119].map((n) => (n + 0.5) / FPS);
    const b = await browserRead(page, out.name, at);
    const tone = b.sound ? toneAt(b.sound) : null;
    log[`${container}Browser`] = { duration: b.duration, numbers: b.numbers, tone: tone ? round(tone.t, 4) : null, offsetMs: tone ? round((tone.t - 2) * 1000, 2) : null };
    ok(b.numbers.join() === '30,45,59,60,61,90,119' && Math.abs(b.duration - 4) < 0.03 && tone !== null && Math.abs(tone.t - 2) < 1 / FPS, `${container} by the browser: ${JSON.stringify(log[`${container}Browser`])}`, f);
  }

  // The movie's sound left out: the music alone.
  await page.locator('.vt-clip').nth(1).click({ position: { x: 100, y: 14 } });
  await settle(page, 300);
  await page.locator('.vinsp [data-field="video.soundKept"]').click();
  await settle(page, 200);
  ok((await undoTip(page)) === 'Undo: Edit clip' && (await page.locator('.vt-clip.is-quiet').count()) === 1, 'the movie’s sound is not left out', f);
  const quiet = await exportAs(page, 'WEBM');
  if (quiet) log.withoutIts = judge('without the movie’s sound', readExport(quiet.name), f, { tone: false, music: true });
  // An export is a result of the project: it can be cut again, with its sound.
  log.again = await page.evaluate(() => [...document.querySelectorAll('.vbin-item:not([data-media])')].length);
  ok(log.again === 3, `the exports in the footage: ${log.again}`, f);
  ok(errors.length === 0, `errors in the page: ${errors.join(' | ')}`, f);
  await context.close();
  results.edit = { ok: f.length === 0, failures: f, ...log };
  console.log(`edit: ${f.length === 0 ? 'OK' : `FAILED\n  - ${f.join('\n  - ')}`}`);
}

async function lateCheck(browser) {
  const f = [];
  const log = {};
  for (const name of ['late.mp4', 'late.webm', 'movie.webm']) {
    const { page, context, errors } = await open(browser, 'tour=0&mode=fast&workspace=video');
    await bring(page, [name]);
    await add(page, name);
    const out = await exportAs(page, 'WEBM');
    const read = readExport(out.name);
    const tone = toneAt(read.sound);
    const frame = name === 'movie.webm' ? 60 : 75;
    const at = read.times[read.numbers.indexOf(frame)];
    log[name] = { tone: tone ? round(tone.t, 4) : null, frame: at, offsetMs: tone ? round((tone.t - at) * 1000, 2) : null };
    ok(tone !== null && Math.abs(at - frame / FPS) < 0.002 && Math.abs(tone.t - at) < 1 / FPS, `${name}: ${JSON.stringify(log[name])}`, f);
    ok(errors.length === 0, `${name}: errors in the page: ${errors.join(' | ')}`, f);
    await context.close();
  }
  results.late = { ok: f.length === 0, failures: f, ...log };
  console.log(`late: ${f.length === 0 ? 'OK' : `FAILED\n  - ${f.join('\n  - ')}`}`);
}

async function openProject(page, path) {
  const chooser = page.waitForEvent('filechooser', { timeout: 30000 });
  await page.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());
  await page.keyboard.press('Control+o');
  const dont = page.getByRole('button', { name: /Don.t save/ });
  if (await dont.isVisible().catch(() => false)) await dont.click();
  await (await chooser).setFiles(path);
  await page.waitForFunction(() => [...document.querySelectorAll('.toast')].some((x) => /opened/i.test(x.textContent)), null, { timeout: 60000 });
  await settle(page, 500);
}

async function projectCheck(browser) {
  const f = [];
  const log = {};
  const a = await open(browser, 'tour=0&mode=fast&workspace=video');
  // The files from a drop on the track this time: the pictures where they fall, the sound where it falls.
  await a.page.evaluate(
    async (files) => {
      const dt = new DataTransfer();
      for (const { name, b64 } of files) dt.items.add(new File([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], name));
      const el = document.querySelector('.vt-track[data-track="clips"]');
      const r = el.getBoundingClientRect();
      const init = { bubbles: true, cancelable: true, dataTransfer: dt, clientX: r.left + 1, clientY: r.top + 10 };
      el.dispatchEvent(new DragEvent('dragover', init));
      el.dispatchEvent(new DragEvent('drop', init));
    },
    ['movie.mp4', 'music.wav'].map((name) => ({ name, b64: readFileSync(join(DIR, name)).toString('base64') })),
  );
  await a.page.waitForFunction(() => document.querySelectorAll('.vt-sound .vt-wave').length === 1, null, { timeout: 60000 });
  log.dropped = { clips: await clips(a.page), sounds: await a.page.locator('.vt-sound').count(), undo: await undoTip(a.page) };
  ok(log.dropped.clips.join() === 'movie.mp4 0.000-4.000' && log.dropped.sounds === 1 && log.dropped.undo === 'Undo: Import music.wav', `the drop on the track: ${JSON.stringify(log.dropped)}`, f);
  const saving = a.page.waitForEvent('download', { timeout: 30000 });
  await a.page.keyboard.press('Control+s');
  const path = join(DIR, 'edit.repack');
  await (await saving).saveAs(path);
  const body = JSON.parse(readFileSync(path, 'utf8'));
  log.saved = { bytes: readFileSync(path).length, media: body.media?.map((m) => [m.id, m.file.length]), state: body.state.video.media.map((m) => [m.name, m.bytes, m.embedded]) };
  const same = (name) => {
    const id = body.state.video.media.find((m) => m.name === name)?.id;
    return Buffer.from(body.media.find((m) => m.id === id)?.file ?? '', 'base64').equals(readFileSync(join(DIR, name)));
  };
  ok(body.media?.length === 2 && same('movie.mp4') && same('music.wav'), `the files in the project: ${JSON.stringify(log.saved)}`, f);
  ok(a.errors.length === 0, `errors: ${a.errors.join(' | ')}`, f);
  await a.context.close();

  // Opened elsewhere.
  const b = await open(browser, 'tour=0&mode=fast&workspace=video');
  await openProject(b.page, path);
  log.opened = { clips: await clips(b.page), here: await b.page.evaluate(() => [...document.querySelectorAll('.vbin-item[data-media]')].map((x) => x.dataset.here).join()), toasts: await toasts(b.page) };
  ok(log.opened.clips.join() === 'movie.mp4 0.000-4.000' && log.opened.here === '1,1' && !log.opened.toasts.some((x) => /not in the project/.test(x)), `opened again: ${JSON.stringify(log.opened)}`, f);
  const out = await exportAs(b.page, 'WEBM');
  const read = readExport(out.name);
  log.exported = { frames: read.numbers.length, tone: toneAt(read.sound)?.t };
  ok(read.numbers.every((n, i) => n === i) && Math.abs(log.exported.tone - 2) < 1 / FPS, `its export: ${JSON.stringify(log.exported)}`, f);
  await b.context.close();

  // Without the files: it says so, refuses another one, and takes the right ones.
  const bare = join(DIR, 'bare.repack');
  writeFileSync(bare, JSON.stringify({ ...body, media: undefined }));
  const c = await open(browser, 'tour=0&mode=fast&workspace=video');
  await openProject(c.page, bare);
  log.bare = { toasts: await toasts(c.page), note: await c.page.locator('[data-field="video.missing"]').textContent(), here: await c.page.evaluate(() => [...document.querySelectorAll('.vbin-item[data-media]')].map((x) => x.dataset.here).join()), clips: await clips(c.page) };
  ok(log.bare.toasts.some((x) => /^2 file\(s\) of the Video workspace are not in the project file/.test(x)) && /movie\.mp4, music\.wav/.test(log.bare.note) && log.bare.here === '0,0' && log.bare.clips.length === 1, `without its files: ${JSON.stringify(log.bare)}`, f);
  await c.page.click('[data-action="video.exportBar"]');
  await settle(c.page, 300);
  ok((await toasts(c.page)).some((x) => /^Not exported: these sources are not here: movie\.mp4, music\.wav/.test(x)), `the export without its files: ${JSON.stringify(await toasts(c.page))}`, f);
  const locate = async (name, file) => {
    const [chooser] = await Promise.all([c.page.waitForEvent('filechooser'), row(c.page, name).locator('[data-action="video.locate"]').click()]);
    await chooser.setFiles(join(DIR, file));
    await settle(c.page, 1200);
  };
  await locate('movie.mp4', 'late.mp4');
  ok((await row(c.page, 'movie.mp4').getAttribute('data-here')) === '0' && (await toasts(c.page)).some((x) => /late\.mp4 is not the file/.test(x)), 'another file was taken for the movie', f);
  await locate('movie.mp4', 'movie.mp4');
  await locate('music.wav', 'music.wav');
  log.located = await c.page.evaluate(() => ({ here: [...document.querySelectorAll('.vbin-item[data-media]')].map((x) => x.dataset.here).join(), note: getComputedStyle(document.querySelector('[data-field="video.missing"]')).display, waves: document.querySelectorAll('.vt-wave').length }));
  ok(log.located.here === '1,1' && log.located.note === 'none' && log.located.waves === 2, `located: ${JSON.stringify(log.located)}`, f);
  // The monitor shows it again: at half of it, frame 60 or so, which has white bars (frame 0 has none).
  await c.page.locator('.vt-ruler').click({ position: { x: Math.round(2 * Number(await c.page.locator('.vt-scroll').getAttribute('data-px-per-s'))), y: 8 } });
  log.lit = await c.page.evaluate(async () => {
    await new Promise((r) => setTimeout(r, 800));
    const el = document.querySelector('.vmon-canvas');
    const px = el.getContext('2d').getImageData(0, 0, el.width, el.height).data;
    let lit = 0;
    for (let i = 0; i < px.length; i += 4) if (px[i] > 128) lit++;
    return lit / (px.length / 4);
  });
  ok(log.lit > 0.2, `the monitor once located: ${log.lit}`, f);
  ok(c.errors.length === 0, `errors: ${c.errors.join(' | ')}`, f);
  await c.context.close();
  results.project = { ok: f.length === 0, failures: f, ...log };
  console.log(`project: ${f.length === 0 ? 'OK' : `FAILED\n  - ${f.join('\n  - ')}`}`);
}

/** Every element under `selector` whose computed colours are not grey (images and canvases left out). */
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
        if (el.tagName === 'IMG' || el.tagName === 'CANVAS') continue;
        const s = getComputedStyle(el);
        for (const p of ['color', 'backgroundColor', 'borderTopColor', 'borderBottomColor', 'outlineColor', 'fill', 'stroke']) if (!grey(s[p])) bad.push(`${el.getAttribute('class') || el.tagName}: ${p} ${s[p]}`);
      }
    }
    return bad.slice(0, 10);
  }, selector);

async function chromeCheck(browser) {
  const f = [];
  const log = {};
  for (const theme of ['dark', 'light']) {
    const { page, context, errors } = await open(browser, `theme=${theme}&lang=es&mode=fast&tour=0&workspace=video`);
    await bring(page, ['movie.mp4', 'music.wav']);
    await add(page, 'movie.mp4');
    await add(page, 'music.wav');
    await page.waitForSelector('.vt-sound .vt-wave');
    const words = (await page.evaluate(() => document.querySelector('.video')?.textContent ?? '')) ?? '';
    for (const w of ['Importar archivos…', 'De fuera', 'con sonido', 'en el proyecto', 'Sonido 1', 'Volumen', 'Entrada', 'Salida', 'Silenciado']) ok(words.includes(w), `${theme}: not in Spanish: ${w}`, f);
    log[theme] = await chromatic(page, '.video');
    ok(log[theme].length === 0, `${theme}: colour in the workspace: ${log[theme].join(' | ')}`, f);
    ok(errors.length === 0, `${theme}: errors in the page: ${errors.join(' | ')}`, f);
    await context.close();
  }
  results.chrome = { ok: f.length === 0, failures: f, ...log };
  console.log(`chrome: ${f.length === 0 ? 'OK' : `FAILED\n  - ${f.join('\n  - ')}`}`);
}

async function shotCheck(browser) {
  const f = [];
  // Two pictures of the gallery: one still, one as a slow zoom at 30 fps; speech-like bursts and music with a beat.
  const pics = ['render-output.png', 'engine-e5-sky-golden-hour.png'].map((n) => join(ROOT, 'docs', 'ui', n)).filter(existsSync);
  const [one, two] = [pics[0] ?? join(DIR, 'still.png'), pics[1] ?? pics[0] ?? join(DIR, 'still.png')];
  const talk = new Float32Array(5 * RATE);
  for (let i = 0; i < talk.length; i++) talk[i] = 0.55 * Math.max(0, Math.sin(i / RATE * 9) * Math.sin(i / RATE * 2.3 + 0.4)) * Math.sin((2 * Math.PI * 180 * i) / RATE);
  const beat = new Float32Array(14 * RATE);
  for (let i = 0; i < beat.length; i++) beat[i] = 0.7 * Math.exp(-((i / RATE) % 0.5) * 6) * Math.sin((2 * Math.PI * 110 * i) / RATE);
  writeFileSync(join(DIR, 'voice-over.wav'), wav(talk));
  writeFileSync(join(DIR, 'music-bed.wav'), wav(beat));
  ff('ffmpeg', ['-y', '-loop', '1', '-framerate', '30', '-i', one, '-i', 'voice-over.wav', '-t', '5', '-vf', "scale=2560:-2,zoompan=z='1+on/600':d=1:s=1280x720:fps=30", '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', 'workshop.mp4']);
  ff('ffmpeg', ['-y', '-i', two, '-vf', 'scale=1280:-2', '-frames:v', '1', 'packaging.png']);
  const { page, context, errors } = await open(browser, 'example=1&tour=0&mode=fast&workspace=video&theme=dark');
  await bring(page, ['workshop.mp4', 'packaging.png', 'music-bed.wav', 'voice-over.wav']);
  await add(page, 'workshop.mp4');
  await add(page, 'packaging.png');
  await page.locator('.vinsp [data-field="video.transition"]').selectOption('DISSOLVE');
  await page.locator('.vt-scroll').focus();
  await page.keyboard.press('Home');
  await add(page, 'music-bed.wav');
  for (const [k, v] of [['Volume', 60], ['Fade in', 1], ['Fade out', 2]]) await setNumber(page, `.vinsp .num[aria-label="${k}"]`, v);
  const at = async (t) => page.locator('.vt-ruler').click({ position: { x: Math.round(t * Number(await page.locator('.vt-scroll').getAttribute('data-px-per-s'))), y: 8 } });
  await at(1.5);
  await add(page, 'voice-over.wav');
  await page.locator('.vt-sound').first().click({ position: { x: 60, y: 8 } });
  await at(2.6);
  await page.waitForFunction(() => document.querySelectorAll('.toast').length === 0, null, { timeout: 30000 }).catch(() => undefined);
  await page.mouse.move(800, 940);
  await settle(page, 900);
  await page.screenshot({ path: join(SHOTS, 'video-media.png') });
  ok(errors.length === 0, `errors in the page: ${errors.join(' | ')}`, f);
  await context.close();
  results.shot = { ok: f.length === 0, failures: f };
  console.log(`shot: ${f.length === 0 ? 'OK' : `FAILED\n  - ${f.join('\n  - ')}`}`);
}

let server = null;
let browser = null;
try {
  if (!existsSync(join(ROOT, 'dist', 'index.html'))) fail('dist/ is missing: npm run build first');
  makeFootage();
  if (!BASE_URL) {
    // Vite itself, not through npx: its pid is the one to stop.
    server = spawn(process.execPath, [join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js'), 'preview', '--port', String(PORT), '--strictPort'], { cwd: ROOT, stdio: 'ignore' });
    BASE_URL = `http://localhost:${PORT}`;
  }
  await waitFor(BASE_URL);
  const { chromium } = await import('playwright-core');
  browser = await chromium.launch({ executablePath: findChromium(), headless: true, args: ['--no-sandbox', '--disable-gpu', '--use-gl=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
  const only = opt('only', 'edit,late,project,chrome,shot').split(',');
  if (only.includes('edit')) await editCheck(browser);
  if (only.includes('late')) await lateCheck(browser);
  if (only.includes('project')) await projectCheck(browser);
  if (only.includes('chrome')) await chromeCheck(browser);
  if (only.includes('shot')) await shotCheck(browser);
  const all = Object.values(results).every((r) => r.ok);
  console.log(all ? 'all checks passed' : 'SOME CHECKS FAILED');
  process.exitCode = all ? 0 : 1;
} catch (err) {
  console.error(err?.stack ?? err);
  process.exitCode = 1;
} finally {
  writeFileSync(join(OUT, 'video-media-check.json'), JSON.stringify(results, null, 2));
  await browser?.close().catch(() => {});
  server?.kill();
}
