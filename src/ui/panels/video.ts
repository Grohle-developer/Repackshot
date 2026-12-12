// The Video workspace (phase WS3, UI.md §2.5): where the project's results are assembled and edited. It takes the
// window under the top bar, in four zones the way an editing suite lays them out (copying none):
//   left    the footage: the project's results that can be cut (its videos and its images), each added to the track
//           with a click on its + or a double click;
//   centre  the monitor: the frame of the edit under the playhead, drawn from the same recipe an export draws, with
//           the transport under it;
//   right   the inspector: the selected clip (the part of its source, its speed, how it fits, the transition that
//           brings it in), the selected title, or, with nothing selected, the picture, the ending and the export;
//   bottom  the track: a ruler, the clips in order (magnetic: no gaps), their transitions, and the titles' lane.
// The keys (Space, Home, End, ← →, S, Delete, Ctrl D) work while the focus is in the workspace.
//
// N7: the footage also lists what was brought in from outside (Import media…, or a drop on the workspace; on the track, it
// goes there), with what it weighs in the project file and a way to locate a file that is not here; under the titles, the
// sound tracks, each sound with its waveform as it is heard (its volume and its fades), dragged, trimmed and moved
// between tracks; a clip with sound shows its own. While it plays, the playhead follows the sound.

import { videoLabel, type VideoCodec } from '../../core/render';
import { audioSeconds, embeddedBytes, MEDIA_EMBED_BYTES, type AudioClip, type MediaItem } from '../../core/media';
import { formatBytes } from '../../core/models';
import { audibleEnd, shownTracks, soundGainAt, soundPlan, timelineSeconds, type SoundItem } from '../../core/video-sound';
import { clipSeconds, editFrames, editSeconds, frameAt, layout } from '../../core/video-edit';
import { TITLE_PLACES, TRANSITION_DIRECTIONS, VIDEO_ENDINGS, VIDEO_FITS, VIDEO_LIMITS, VIDEO_SIZES, videoTransition, type EndingKey, type FitKey, type TitlePlace, type TransitionDirection, type TransitionKey, type VideoTone } from '../../data/video';
import { field, numberField, segmented, select, textField, toggle } from '../components/controls';
import { section } from '../components/section';
import { h, icon } from '../dom';
import { dynamic, shallowEq, type Ctx, type Scope } from '../reactive';
import { formatNumber, getLang, lbl, t } from '../strings';
import * as cmd from '../commands';
import * as video from '../video';
import { cancelExport, exportContainer, exportContainers, exportName, exportSound, exportVideo, soundOtherText } from '../video-export';
import { playAhead, VideoStage } from '../video-player';
import { PEAKS_PER_S, SoundPlayer } from '../video-sound';
import { resultLine } from './project-results';

const secs = (v: number, digits = 2): string => `${formatNumber(v, getLang(), digits)} s`;

/** A drag that outlives the element it began on (the track is rebuilt as the edit changes): listeners on the window. */
function dragOnWindow(e: PointerEvent, move: (dx: number, ev: PointerEvent) => void, up?: (dx: number, moved: boolean) => void): void {
  const x0 = e.clientX;
  let moved = false;
  const onMove = (ev: PointerEvent) => {
    if (Math.abs(ev.clientX - x0) > 3) moved = true;
    if (moved) move(ev.clientX - x0, ev);
  };
  const onUp = (ev: PointerEvent) => {
    window.removeEventListener('pointermove', onMove);
    window.removeEventListener('pointerup', onUp);
    window.removeEventListener('pointercancel', onUp);
    up?.(ev.clientX - x0, moved);
  };
  window.addEventListener('pointermove', onMove);
  window.addEventListener('pointerup', onUp);
  window.addEventListener('pointercancel', onUp);
}

// --- the footage -----------------------------------------------------------------------------------------------

/** "2.5 s · 1920 × 1080 · 30 fps · with sound · 12 MB": a file from outside in a line. */
function mediaLine(ctx: Ctx, m: MediaItem, used: number): string {
  const parts: string[] = [];
  if (m.kind !== 'IMAGE') parts.push(secs(m.seconds, 1));
  if (m.kind !== 'AUDIO') parts.push(`${m.width} × ${m.height}`);
  if (m.fps > 0) parts.push(`${formatNumber(m.fps, getLang(), 2)} ${t('anim.fps')}`);
  if (m.kind === 'VIDEO' && m.sound) parts.push(t('video.withSound'));
  parts.push(formatBytes(m.bytes, getLang()));
  if (!m.embedded) parts.push(t('video.linked'));
  if (!video.isHere(ctx, m.id)) parts.push(t('video.notHere'));
  if (used > 0) parts.push(t('video.used', { n: used }));
  return parts.join(' · ');
}

function mediaRow(ctx: Ctx, m: MediaItem, used: number): HTMLElement {
  const here = video.isHere(ctx, m.id);
  const add = () => video.addToTrack(ctx, m.id);
  const btn = (ic: Parameters<typeof icon>[0], label: string, tip: string, action: string, run: () => void) => h('button', { type: 'button', class: 'icon-btn', 'data-action': action, 'aria-label': `${label}: ${m.name}`, 'data-tip': tip, onclick: run }, icon(ic, 14));
  const item = h(
    'div',
    { class: `vbin-item${here ? '' : ' is-missing'}`, role: 'listitem', 'data-source': m.id, 'data-media': m.kind.toLowerCase(), 'data-kind': m.kind === 'IMAGE' ? 'image' : m.kind === 'AUDIO' ? 'sound' : 'video', 'data-used': used, 'data-here': here ? 1 : 0 },
    h('span', { class: 'results-pic' }, m.thumb ? h('img', { src: m.thumb, alt: '' }) : icon(m.kind === 'AUDIO' ? 'sound' : 'film', 16), m.kind === 'VIDEO' ? h('span', { class: 'results-badge', 'aria-hidden': 'true' }, icon('play', 12)) : null),
    h('span', { class: 'results-text', 'data-tip': `${mediaLine(ctx, m, used)}${m.embedded ? '' : `. ${t('video.linkedTip')}`}` }, h('span', { class: 'results-name' }, m.name), h('span', { class: 'aux tabular results-line' }, mediaLine(ctx, m, used))),
    here ? null : h('button', { type: 'button', class: 'btn', 'data-action': 'video.locate', 'data-tip': t('video.locateTip'), onclick: () => void video.locateMedia(ctx, m.id) }, t('video.locate')),
    m.kind === 'VIDEO' && m.sound ? btn('sound', t('video.addSound'), t('video.addSound'), 'video.addSound', () => video.addSound(ctx, m.id)) : null,
    btn('trash', t('common.delete'), t('common.delete'), 'video.removeMedia', () => video.removeMedia(ctx, m.id)),
    btn('plus', t('video.add'), t('video.addTip'), 'video.add', add),
  );
  item.addEventListener('dblclick', (e) => {
    if (!(e.target as HTMLElement).closest('button')) add();
  });
  return item;
}

function bin(ctx: Ctx, scope: Scope): HTMLElement {
  const { store, ui } = ctx;
  const list = h('div', { class: 'vbin-list', role: 'list', 'aria-label': t('video.footage') });
  const count = h('span', { class: 'aux tabular' });
  scope.watch(
    (s, u) => [u.results, s.meta.id, s.video.clips, s.video.media, s.video.audio, u.videoEdit.mediaRev] as const,
    () => {
      const sources = video.footage(ctx);
      const media = video.outside(ctx);
      const results = ui.get().results;
      const used = new Map<string, number>();
      for (const c of [...store.get().video.clips, ...store.get().video.audio]) used.set(c.source, (used.get(c.source) ?? 0) + 1);
      const n = sources.length + media.length;
      count.textContent = n > 0 ? String(n) : '';
      if (n === 0) {
        list.replaceChildren(
          h('p', { class: 'note', 'data-field': 'video.footageEmpty' }, t('video.footageEmpty')),
          h('button', { type: 'button', class: 'btn', 'data-action': 'video.toAnimation', onclick: () => ui.set({ workspace: 'animation' }) }, icon('film', 14), t('video.toAnimation')),
        );
        return;
      }
      list.replaceChildren(
        ...sources.map((src) => {
          const r = results.find((x) => x.id === src.id)!;
          const n = used.get(src.id) ?? 0;
          const add = () => video.addToTrack(ctx, src.id);
          const item = h(
            'div',
            { class: 'vbin-item', role: 'listitem', 'data-source': src.id, 'data-kind': src.seconds > 0 ? 'video' : 'image', 'data-used': n },
            h('span', { class: 'results-pic' }, src.thumb ? h('img', { src: src.thumb, alt: '' }) : icon('camera', 16), src.seconds > 0 ? h('span', { class: 'results-badge', 'aria-hidden': 'true' }, icon('play', 12)) : null),
            h('span', { class: 'results-text' }, h('span', { class: 'results-name' }, src.name), h('span', { class: 'aux tabular results-line' }, n > 0 ? `${resultLine(r)} · ${t('video.used', { n })}` : resultLine(r))),
            h('button', { type: 'button', class: 'icon-btn', 'data-action': 'video.add', 'aria-label': `${t('video.add')}: ${src.name}`, 'data-tip': t('video.addTip'), onclick: add }, icon('plus', 14)),
          );
          item.addEventListener('dblclick', add);
          return item;
        }),
        ...(media.length > 0
          ? [
              h('p', { class: 'note vbin-group' }, t('video.fromOutside')),
              ...media.map((m) => mediaRow(ctx, m, used.get(m.id) ?? 0)),
              h('p', { class: 'note vbin-size', 'data-field': 'video.embedded' }, t('video.embeddedLine', { size: formatBytes(embeddedBytes(media), getLang()), max: formatBytes(MEDIA_EMBED_BYTES, getLang()) })),
            ]
          : []),
      );
      if (media.length > 0 && sources.length > 0) list.prepend(h('p', { class: 'note vbin-group' }, t('video.fromProject')));
    },
    shallowEq,
  );
  // N7: bringing files in, and the one being read.
  const bring = h('button', { type: 'button', class: 'btn', 'data-action': 'video.importMedia', 'data-tip': t('video.importMediaTip'), onclick: () => void video.importMedia(ctx) }, icon('upload', 14), t('video.importMedia'));
  const reading = h('p', { class: 'note vbin-reading', role: 'status', 'data-field': 'video.reading' });
  scope.watch(
    (_s, u) => u.videoEdit.reading,
    (name) => {
      reading.textContent = name ? t('video.reading', { name }) : '';
      reading.style.display = name ? '' : 'none';
      bring.toggleAttribute('disabled', name !== null);
    },
  );
  return h('aside', { class: 'vbin', 'data-guide': 'video-footage', 'aria-label': t('video.footage') }, h('div', { class: 'vhead' }, icon('results', 14), h('span', { class: 'field-label', style: 'font-weight:600' }, t('video.footage')), count, h('span', { style: 'flex:1' }), ctx.services.media ? bring : null), reading, list);
}

// --- the monitor -----------------------------------------------------------------------------------------------

/** The widest the monitor's picture is drawn (the export draws the edit's own size). */
const MONITOR_MAX = 960;

function monitor(ctx: Ctx, scope: Scope, stage: VideoStage): HTMLElement {
  const { store, ui } = ctx;
  const bank = video.soundBank(ctx);
  const player = new SoundPlayer(bank);
  const canvas = h('canvas', { class: 'vmon-canvas', 'aria-label': t('video.monitor'), role: 'img' }) as HTMLCanvasElement;
  const empty = h('p', { class: 'note vmon-empty', 'data-field': 'video.empty' }, t('video.empty'));
  const gone = h('p', { class: 'note vmon-missing', 'data-field': 'video.missing', role: 'status' });
  let drawing = false;
  let again = false;
  let disposed = false;
  const paint = async () => {
    if (disposed) return;
    if (drawing) {
      again = true;
      return;
    }
    drawing = true;
    try {
      const v = store.get().video;
      const k = Math.min(1, MONITOR_MAX / v.width);
      const w = Math.max(2, Math.round(v.width * k));
      const hh = Math.max(2, Math.round(v.height * k));
      if (canvas.width !== w || canvas.height !== hh) {
        canvas.width = w;
        canvas.height = hh;
      }
      const g = canvas.getContext('2d');
      const { playhead: at, playing } = ui.get().videoEdit;
      if (g) await stage.draw(g, w, hh, frameAt(v, at), playing ? 'playing' : 'still', playing ? playAhead(v, at) : undefined);
      // Machine-readable copies for the browser checks: the playhead the picture is of, and what keeps the time.
      canvas.dataset.t = String(at);
      canvas.dataset.clock = playing ? (player.active ? 'sound' : 'page') : '';
    } finally {
      drawing = false;
      if (again && !disposed) {
        again = false;
        void paint();
      }
    }
  };
  stage.onFrame = () => void paint();
  scope.onDispose(() => {
    disposed = true;
  });
  scope.watch((s, u) => [s.video, u.videoEdit.playhead, u.results, u.videoEdit.playing] as const, () => void paint(), shallowEq);
  scope.watch(
    (_s, u) => u.videoEdit.mediaRev,
    () => void stage.retryMissing(),
  );
  scope.watch(
    (s, u) => [s.video.clips, u.results, s.video.audio, u.videoEdit.mediaRev] as const,
    () => {
      const missing = video.missingNames(ctx);
      empty.style.display = store.get().video.clips.length === 0 ? '' : 'none';
      gone.style.display = missing.length > 0 ? '' : 'none';
      gone.textContent = missing.length > 0 ? t('video.missing', { names: missing.join(', ') }) : '';
    },
    shallowEq,
  );

  // Playback: the playhead follows the clock while it plays, and stops at the end. N7: with sound, the sound's clock; a
  // playhead put somewhere else while it plays takes the sound there.
  let raf = 0;
  let last = 0;
  let shown = 0;
  let starting = false;
  const begin = async () => {
    starting = true;
    const from = ui.get().videoEdit.playhead;
    await player.start(soundPlan(store.get().video), from);
    starting = false;
    if (!ui.get().videoEdit.playing || disposed) {
      player.stop();
      return;
    }
    shown = ui.get().videoEdit.playhead;
    last = performance.now();
    raf = requestAnimationFrame(tick);
  };
  const tick = (now: number) => {
    const u = ui.get().videoEdit;
    if (!u.playing || disposed) return;
    const total = editSeconds(store.get().video);
    if (player.active && Math.abs(u.playhead - shown) > 1e-6) {
      void begin();
      return;
    }
    const next = player.active ? player.position() : u.playhead + Math.min(0.25, (now - last) / 1000);
    last = now;
    shown = next;
    if (next >= total) ui.set({ videoEdit: { ...u, playhead: total, playing: false } });
    else {
      ui.set({ videoEdit: { ...u, playhead: next } });
      raf = requestAnimationFrame(tick);
    }
  };
  scope.watch(
    (_s, u) => u.videoEdit.playing,
    (playing) => {
      cancelAnimationFrame(raf);
      if (playing) {
        if (!starting) void begin();
      } else player.stop();
    },
  );
  // What is heard follows the edit, and takes in a source as soon as it is decoded.
  const resound = () => player.update(soundPlan(store.get().video));
  scope.watch((s) => s.video, resound);
  bank.listeners.add(resound);
  scope.onDispose(() => {
    bank.listeners.delete(resound);
    player.dispose();
    cancelAnimationFrame(raf);
    if (ui.get().videoEdit.playing) ui.set({ videoEdit: { ...ui.get().videoEdit, playing: false } });
  });

  const btn = (ic: Parameters<typeof icon>[0], label: string, run: () => void, action: string) => h('button', { type: 'button', class: 'icon-btn', 'aria-label': label, 'data-tip': label, 'data-action': action, onclick: run }, icon(ic));
  const play = h('button', { type: 'button', class: 'icon-btn', 'data-action': 'video.play', onclick: () => video.playPause(ctx) });
  const time = h('span', { class: 'tabular vmon-time', 'data-field': 'video.time' });
  const frame = h('span', { class: 'aux tabular' });
  const out = h('span', { class: 'aux tabular', 'data-field': 'video.output' });
  scope.watch(
    (s, u) => [s.video, u.videoEdit.playhead, u.videoEdit.playing] as const,
    ([v, at, playing]) => {
      const total = editSeconds(v);
      play.replaceChildren(icon(playing ? 'pause' : 'play'));
      play.setAttribute('aria-label', t(playing ? 'anim.pause' : 'anim.play'));
      play.setAttribute('data-tip', t(playing ? 'anim.pause' : 'anim.play'));
      play.setAttribute('data-kbd', t('key.space'));
      play.toggleAttribute('disabled', total <= 0);
      time.textContent = `${video.clock(at)} / ${video.clock(total)}`;
      frame.textContent = total > 0 ? t('anim.frame', { n: Math.min(editFrames(v), Math.floor(at * v.fps) + 1) }) : '';
      out.textContent = `${v.width} × ${v.height} · ${v.fps} ${t('anim.fps')}`;
    },
    (a, b) => a[0] === b[0] && a[1] === b[1] && a[2] === b[2],
  );
  return h(
    'section',
    { class: 'vmon', 'data-guide': 'video-monitor', 'aria-label': t('video.monitor') },
    h('div', { class: 'vmon-stage' }, canvas, empty),
    gone,
    h(
      'div',
      { class: 'vmon-bar' },
      btn('rewind', t('anim.stop'), () => video.seek(ctx, 0), 'video.toStart'),
      play,
      btn('toEnd', t('anim.toEnd'), () => video.seek(ctx, editSeconds(store.get().video)), 'video.toEnd'),
      time,
      frame,
      h('span', { style: 'flex:1' }),
      out,
    ),
  );
}

// --- the inspector ---------------------------------------------------------------------------------------------

function clipView(ctx: Ctx, scope: Scope, id: string): HTMLElement {
  const { store } = ctx;
  const get = () => store.get().video.clips.find((c) => c.id === id);
  const c0 = get();
  if (!c0) return h('div');
  const isVideo = c0.kind === 'VIDEO';
  const g = (name: string) => `video:${name}:${id}`;
  const head = h('div', { class: 'anim-props-head', 'data-field': 'video.clipHead' });
  const line = h('div', { class: 'note', 'data-field': 'video.clipLine' });

  const rows: HTMLElement[] = [];
  const inF = numberField({ value: c0.in, min: 0, max: c0.sourceSeconds, step: 0.1, digits: 2, unit: 's', ariaLabel: t('video.in'), onChange: (v, gs) => video.setClip(ctx, id, { in: v }, gs) });
  const outF = numberField({ value: c0.out, min: 0, max: isVideo ? c0.sourceSeconds : VIDEO_LIMITS.maxStillSeconds, step: 0.1, digits: 2, unit: 's', ariaLabel: t(isVideo ? 'video.out' : 'video.stillSeconds'), onChange: (v, gs) => video.setClip(ctx, id, { out: v }, gs) });
  const speed = numberField({ value: c0.speed, min: VIDEO_LIMITS.speed.min, max: VIDEO_LIMITS.speed.max, step: 0.25, digits: 2, unit: '×', ariaLabel: t('video.speed'), onChange: (v, gs) => video.setClip(ctx, id, { speed: v }, gs) });
  const reverse = toggle(c0.reverse, (v) => video.setClip(ctx, id, { reverse: v }), t('anim.reverse'));
  const fit = segmented<FitKey>(VIDEO_FITS.map((f) => ({ value: f.key, label: lbl(f.label) })), c0.fit, (v) => video.setClip(ctx, id, { fit: v }), { ariaLabel: t('video.fit') });
  fit.el.setAttribute('data-tip', t('video.fitTip'));
  if (isVideo) rows.push(field(t('video.in'), inF.el), field(t('video.out'), outF.el), field(t('video.speed'), speed.el), field(t('anim.reverse'), reverse.el));
  else rows.push(field(t('video.stillSeconds'), outF.el));
  rows.push(field(t('video.fit'), fit.el));
  // N7: the sound of its source, kept or left out.
  const kept = toggle(c0.sound ? !c0.sound.muted : false, (v) => video.setClip(ctx, id, { sound: { muted: !v, volume: get()?.sound?.volume ?? 1 } }), t('video.soundKept'));
  kept.el.setAttribute('data-tip', t('video.soundKeptTip'));
  kept.el.setAttribute('data-field', 'video.soundKept');
  const volume = numberField({ value: (c0.sound?.volume ?? 1) * 100, min: VIDEO_LIMITS.volume.min * 100, max: VIDEO_LIMITS.volume.max * 100, step: 5, digits: 0, unit: '%', ariaLabel: t('video.volume'), onChange: (v, gs) => video.setClip(ctx, id, { sound: { muted: get()?.sound?.muted ?? false, volume: v / 100 } }, gs) });
  const soundNote = h('p', { class: 'note', style: 'margin:0' });
  if (c0.sound) rows.push(field(t('video.soundKept'), kept.el), field(t('video.volume'), volume.el), soundNote);

  // The transition that brings it in.
  const tr0 = c0.transition;
  const kinds = video.transitionsFor(ctx, id);
  const kind = select(kinds.map((k) => ({ value: k, label: lbl(videoTransition(k)!.label) })), kinds.includes(tr0.kind) ? tr0.kind : 'CUT', (v) => video.setTransition(ctx, id, { kind: v as TransitionKey }), t('video.transition'));
  kind.el.setAttribute('data-field', 'video.transition');
  const trRows: HTMLElement[] = [field(t('video.transition'), kind.el)];
  const dur = numberField({ value: tr0.duration, min: VIDEO_LIMITS.transition.min, max: VIDEO_LIMITS.transition.max, step: 0.1, digits: 2, unit: 's', ariaLabel: t('video.transitionSeconds'), onChange: (v) => video.setTransition(ctx, id, { duration: v }, g('tr')) });
  if (tr0.kind !== 'CUT') trRows.push(field(t('anim.duration'), dur.el));
  if (videoTransition(tr0.kind)?.directed) trRows.push(field(t('joint.direction'), select(TRANSITION_DIRECTIONS.map((d) => ({ value: d.key, label: lbl(d.label) })), tr0.direction ?? 'LEFT', (v) => video.setTransition(ctx, id, { direction: v as TransitionDirection }), t('joint.direction')).el));
  const trNote = h('p', { class: 'note', style: 'margin:0' }, lbl(videoTransition(tr0.kind)!.description));
  trRows.push(trNote);

  scope.watch(
    (s) => s.video.clips,
    () => {
      const c = get();
      if (!c) return;
      head.textContent = c.name;
      const src = isVideo ? t('video.clipLineVideo', { len: secs(clipSeconds(c)), src: secs(c.sourceSeconds) }) : t('video.clipLineImage', { len: secs(clipSeconds(c)) });
      line.textContent = `${src} · ${c.width} × ${c.height}`;
      inF.set(c.in);
      outF.set(c.out);
      speed.set(c.speed);
      reverse.set(c.reverse);
      fit.set(c.fit);
      dur.set(c.transition.duration);
      kept.set(c.sound ? !c.sound.muted : false);
      volume.set((c.sound?.volume ?? 1) * 100);
      soundNote.textContent = c.reverse ? t('video.soundReversed') : c.speed !== 1 ? t('video.soundSpeed') : '';
      soundNote.style.display = soundNote.textContent ? '' : 'none';
    },
  );
  const split = h('button', { type: 'button', class: 'btn', 'data-action': 'video.split', 'data-kbd': 'S', onclick: () => video.splitAtPlayhead(ctx) }, icon('scissors', 14), t('video.split'));
  scope.watch((s, u) => [s.video.clips, u.videoEdit.playhead, u.videoEdit.selected] as const, () => split.toggleAttribute('disabled', !video.canSplit(ctx)), shallowEq);
  return h(
    'div',
    { class: 'anim-props-body' },
    head,
    line,
    section(ctx, 'video-clip', t('video.secClip'), h('div', { class: 'stack' }, ...rows)),
    section(ctx, 'video-transition', t('video.secTransition'), h('div', { class: 'stack' }, ...trRows)),
    h(
      'div',
      { class: 'row anim-props-actions' },
      split,
      h('button', { type: 'button', class: 'btn', 'data-action': 'video.duplicate', onclick: () => video.duplicateSelected(ctx) }, icon('duplicate', 14), t('common.duplicate')),
      h('button', { type: 'button', class: 'btn', 'data-action': 'video.delete', onclick: () => video.removeSelected(ctx) }, icon('trash', 14), t('common.delete')),
    ),
  );
}

/** N7: the inspector of a sound. */
function audioView(ctx: Ctx, scope: Scope, id: string): HTMLElement {
  const { store } = ctx;
  const get = () => store.get().video.audio.find((x) => x.id === id);
  const a0 = get();
  if (!a0) return h('div');
  const set = (patch: Partial<Omit<AudioClip, 'id' | 'source'>>, gs?: string) => video.setAudio(ctx, id, patch, gs);
  const head = h('div', { class: 'anim-props-head', 'data-field': 'video.soundHead' }, a0.name);
  const line = h('div', { class: 'note', 'data-field': 'video.soundLine' });
  const num = (value: number, label: string, max: number | undefined, onChange: (v: number, gs?: string) => void) => numberField({ value, min: 0, max, step: 0.1, digits: 2, unit: 's', ariaLabel: label, onChange });
  const start = num(a0.start, t('anim.start'), undefined, (v, gs) => set({ start: v }, gs));
  const inF = num(a0.in, t('video.in'), a0.sourceSeconds, (v, gs) => set({ in: v }, gs));
  const outF = num(a0.out, t('video.out'), a0.sourceSeconds, (v, gs) => set({ out: v }, gs));
  const fadeIn = num(a0.fadeIn, t('video.fadeIn'), VIDEO_LIMITS.maxFade, (v, gs) => set({ fadeIn: v }, gs));
  const fadeOut = num(a0.fadeOut, t('video.fadeOut'), VIDEO_LIMITS.maxFade, (v, gs) => set({ fadeOut: v }, gs));
  const volume = numberField({ value: a0.volume * 100, min: VIDEO_LIMITS.volume.min * 100, max: VIDEO_LIMITS.volume.max * 100, step: 5, digits: 0, unit: '%', ariaLabel: t('video.volume'), onChange: (v, gs) => set({ volume: v / 100 }, gs) });
  const muted = toggle(a0.muted, (v) => set({ muted: v }), t('video.muted'));
  muted.el.setAttribute('data-field', 'video.soundMuted');
  const tracks = Array.from({ length: VIDEO_LIMITS.audioTracks }, (_, i) => ({ value: String(i), label: String(i + 1) }));
  const track = segmented<string>(tracks, String(a0.track), (v) => set({ track: Number(v) }), { ariaLabel: t('video.soundTrack') });
  const split = h('button', { type: 'button', class: 'btn', 'data-action': 'video.split', 'data-kbd': 'S', onclick: () => video.splitAtPlayhead(ctx) }, icon('scissors', 14), t('video.split'));
  scope.watch((s, u) => [s.video, u.videoEdit.playhead, u.videoEdit.audio] as const, () => split.toggleAttribute('disabled', !video.canSplit(ctx)), shallowEq);
  scope.watch(
    (s) => s.video,
    (v) => {
      const a = get();
      if (!a) return;
      const total = editSeconds(v);
      const past = a.start >= total ? ` · ${t('video.soundPast')}` : audibleEnd(a, total) < a.start + audioSeconds(a) - 1e-6 ? ` · ${t('video.soundCut')}` : '';
      line.textContent = `${t('video.soundLine', { len: secs(audioSeconds(a)), src: secs(a.sourceSeconds) })}${past}`;
      start.set(a.start);
      inF.set(a.in);
      outF.set(a.out);
      fadeIn.set(a.fadeIn);
      fadeOut.set(a.fadeOut);
      volume.set(a.volume * 100);
      muted.set(a.muted);
      track.set(String(a.track));
    },
  );
  return h(
    'div',
    { class: 'anim-props-body' },
    head,
    line,
    section(
      ctx,
      'video-sound',
      t('video.secSound'),
      h('div', { class: 'stack' }, field(t('anim.start'), start.el), field(t('video.in'), inF.el), field(t('video.out'), outF.el), field(t('video.volume'), volume.el), field(t('video.fadeIn'), fadeIn.el), field(t('video.fadeOut'), fadeOut.el), field(t('video.muted'), muted.el), field(t('video.soundTrack'), track.el)),
    ),
    h(
      'div',
      { class: 'row anim-props-actions' },
      split,
      h('button', { type: 'button', class: 'btn', 'data-action': 'video.duplicate', onclick: () => video.duplicateSelected(ctx) }, icon('duplicate', 14), t('common.duplicate')),
      h('button', { type: 'button', class: 'btn', 'data-action': 'video.delete', onclick: () => video.removeSelected(ctx) }, icon('trash', 14), t('common.delete')),
    ),
  );
}

function titleView(ctx: Ctx, scope: Scope, id: string): HTMLElement {
  const { store } = ctx;
  const get = () => store.get().video.titles.find((x) => x.id === id);
  const t0 = get();
  if (!t0) return h('div');
  const g = `video:title:${id}`;
  const text = textField(t0.text, (v) => video.setTitle(ctx, id, { text: v }), t('video.titleText'), t('video.titleText'));
  text.el.setAttribute('data-field', 'video.titleText');
  const start = numberField({ value: t0.start, min: 0, step: 0.1, digits: 2, unit: 's', ariaLabel: t('anim.start'), onChange: (v, gs) => video.setTitle(ctx, id, { start: v }, gs ?? g) });
  const dur = numberField({ value: t0.duration, min: VIDEO_LIMITS.minClip, step: 0.1, digits: 2, unit: 's', ariaLabel: t('anim.duration'), onChange: (v, gs) => video.setTitle(ctx, id, { duration: v }, gs ?? g) });
  const place = segmented<TitlePlace>(TITLE_PLACES.map((p) => ({ value: p.key, label: lbl(p.label) })), t0.place, (v) => video.setTitle(ctx, id, { place: v }), { ariaLabel: t('video.titlePlace') });
  const size = numberField({ value: t0.size, min: VIDEO_LIMITS.titleSize.min, max: VIDEO_LIMITS.titleSize.max, step: 0.5, digits: 1, unit: '%', ariaLabel: t('video.titleSize'), onChange: (v, gs) => video.setTitle(ctx, id, { size: v }, gs ?? g) });
  const tone = segmented<VideoTone>([{ value: 'WHITE', label: t('video.white') }, { value: 'BLACK', label: t('video.black') }], t0.tone, (v) => video.setTitle(ctx, id, { tone: v }), { ariaLabel: t('video.titleTone') });
  const fade = numberField({ value: t0.fade, min: 0, max: 5, step: 0.1, digits: 2, unit: 's', ariaLabel: t('video.titleFade'), onChange: (v, gs) => video.setTitle(ctx, id, { fade: v }, gs ?? g) });
  scope.watch(
    (s) => s.video.titles,
    () => {
      const x = get();
      if (!x) return;
      text.set(x.text);
      start.set(x.start);
      dur.set(x.duration);
      place.set(x.place);
      size.set(x.size);
      tone.set(x.tone);
      fade.set(x.fade);
    },
  );
  return h(
    'div',
    { class: 'anim-props-body' },
    h('div', { class: 'anim-props-head' }, t('video.title')),
    section(
      ctx,
      'video-title',
      t('video.secTitle'),
      h('div', { class: 'stack' }, field(t('video.titleText'), text.el), field(t('anim.start'), start.el), field(t('anim.duration'), dur.el), field(t('video.titlePlace'), place.el), field(t('video.titleSize'), size.el), field(t('video.titleTone'), tone.el), field(t('video.titleFade'), fade.el)),
    ),
    h('div', { class: 'row anim-props-actions' }, h('button', { type: 'button', class: 'btn', 'data-action': 'video.delete', onclick: () => video.removeSelected(ctx) }, icon('trash', 14), t('common.delete'))),
  );
}

function exportBlock(ctx: Ctx, scope: Scope): HTMLElement {
  const { store, ui } = ctx;
  const host = h('div', { class: 'stack', 'data-field': 'video.export' });
  scope.watch(
    (s, u) => [s.video, u.video, u.videoEdit.container, u.videoExport, u.results, s.meta.name, u.videoSound] as const,
    () => {
      const v = store.get().video;
      const all = exportContainers(ctx);
      const running = ui.get().videoExport;
      if (running) {
        const bar = h('div', { class: 'vexp-bar', role: 'progressbar', 'aria-valuemin': 0, 'aria-valuemax': running.frames, 'aria-valuenow': running.frame }, h('div', { style: `width:${Math.round((running.frame / Math.max(1, running.frames)) * 100)}%` }));
        host.replaceChildren(
          h('p', { class: 'note', style: 'margin:0', 'data-field': 'video.exporting', role: 'status' }, t('video.exporting', { name: running.name, i: running.frame, n: running.frames })),
          bar,
          h('button', { type: 'button', class: 'btn', 'data-action': 'video.cancelExport', onclick: () => cancelExport() }, t('common.cancel')),
        );
        return;
      }
      if (all.length === 0) {
        host.replaceChildren(h('p', { class: 'note', style: 'margin:0' }, t('video.exportCannot')));
        return;
      }
      const container = exportContainer(ctx)!;
      const seg = segmented<VideoCodec>(all.map((c) => ({ value: c, label: videoLabel(c, ui.get().video?.[c]) })), container, (c) => ui.set({ videoEdit: { ...ui.get().videoEdit, container: c } }), { ariaLabel: t('video.container') });
      const frames = editFrames(v);
      const go = h('button', { type: 'button', class: 'btn btn-primary btn-block', 'data-action': 'video.export', onclick: () => void exportVideo(ctx) }, icon('download', 14), t('video.exportNow'));
      // N7: what becomes of the sound in this container.
      const sound = exportSound(ctx, container);
      const other: VideoCodec = container === 'MP4' ? 'WEBM' : 'MP4';
      const soundText = sound === 'NONE' || frames === 0 ? '' : sound === 'OTHER' ? soundOtherText(container) : sound === 'SILENT' ? t('video.soundNone') : t('video.exportSound', { codec: sound === 'OPUS' ? 'Opus' : 'AAC' });
      go.toggleAttribute('disabled', frames === 0 || sound === 'OTHER');
      host.replaceChildren(
        field(t('video.container'), seg.el),
        h('p', { class: 'note', style: 'margin:0', 'data-field': 'video.exportLine' }, frames > 0 ? t('video.exportLine', { name: exportName(ctx, container), s: secs(editSeconds(v)), n: frames }) : t('video.exportEmpty')),
        ...(soundText ? [h('p', { class: 'note', style: 'margin:0', 'data-field': 'video.exportSound', 'data-sound': sound }, soundText)] : []),
        ...(sound === 'OTHER' ? [h('button', { type: 'button', class: 'btn', 'data-action': 'video.useOther', onclick: () => ui.set({ videoEdit: { ...ui.get().videoEdit, container: other } }) }, t('video.useOther', { video: other === 'MP4' ? 'MP4' : 'WebM' }))] : []),
        go,
      );
    },
    shallowEq,
  );
  return host;
}

function outputView(ctx: Ctx, scope: Scope): HTMLElement {
  const { store } = ctx;
  const v0 = store.get().video;
  const g = 'video:output';
  const sizeKey = (w: number, hh: number) => VIDEO_SIZES.find((s) => s.width === w && s.height === hh)?.key ?? 'CUSTOM';
  const size = select([...VIDEO_SIZES.map((s) => ({ value: s.key, label: lbl(s.label) })), { value: 'CUSTOM', label: t('video.sizeCustom') }], sizeKey(v0.width, v0.height), (k) => {
    const s = VIDEO_SIZES.find((x) => x.key === k);
    if (s) video.setOutput(ctx, { width: s.width, height: s.height });
  }, t('video.size'));
  size.el.setAttribute('data-field', 'video.size');
  const w = numberField({ value: v0.width, min: VIDEO_LIMITS.size.min, max: VIDEO_LIMITS.size.max, step: 2, digits: 0, unit: 'px', ariaLabel: t('render.width'), onChange: (x, gs) => video.setOutput(ctx, { width: x }, gs ?? g) });
  const hh = numberField({ value: v0.height, min: VIDEO_LIMITS.size.min, max: VIDEO_LIMITS.size.max, step: 2, digits: 0, unit: 'px', ariaLabel: t('render.height'), onChange: (x, gs) => video.setOutput(ctx, { height: x }, gs ?? g) });
  const fps = numberField({ value: v0.fps, min: VIDEO_LIMITS.fps.min, max: VIDEO_LIMITS.fps.max, step: 1, digits: 0, unit: t('anim.fps'), ariaLabel: t('anim.fps'), onChange: (x, gs) => video.setOutput(ctx, { fps: x }, gs ?? g) });
  const bg = segmented<VideoTone>([{ value: 'BLACK', label: t('video.black') }, { value: 'WHITE', label: t('video.white') }], v0.background, (x) => video.setOutput(ctx, { background: x }), { ariaLabel: t('video.background') });
  bg.el.setAttribute('data-tip', t('video.backgroundTip'));
  const ending = select(VIDEO_ENDINGS.map((e) => ({ value: e.key, label: lbl(e.label) })), v0.ending.kind, (k) => video.setOutput(ctx, { ending: { ...store.get().video.ending, kind: k as EndingKey } }), t('video.ending'));
  const endSecs = numberField({ value: v0.ending.duration, min: VIDEO_LIMITS.transition.min, max: VIDEO_LIMITS.transition.max, step: 0.1, digits: 2, unit: 's', ariaLabel: t('video.endingSeconds'), onChange: (x, gs) => video.setOutput(ctx, { ending: { ...store.get().video.ending, duration: x } }, gs ?? g) });
  const endRow = field(t('anim.duration'), endSecs.el);
  scope.watch(
    (s) => s.video,
    (v) => {
      size.set(sizeKey(v.width, v.height));
      w.set(v.width);
      hh.set(v.height);
      fps.set(v.fps);
      bg.set(v.background);
      ending.set(v.ending.kind);
      endSecs.set(v.ending.duration);
      endRow.style.display = v.ending.kind === 'CUT' ? 'none' : '';
    },
  );
  return h(
    'div',
    { class: 'anim-props-body' },
    h('p', { class: 'note', style: 'margin:0' }, t('video.outputNote')),
    section(ctx, 'video-picture', t('video.secPicture'), h('div', { class: 'stack' }, field(t('video.size'), size.el), field(t('render.width'), w.el), field(t('render.height'), hh.el), field(t('anim.fps'), fps.el), field(t('video.background'), bg.el))),
    section(ctx, 'video-ending', t('video.secEnding'), h('div', { class: 'stack' }, field(t('video.ending'), ending.el), endRow)),
    section(ctx, 'video-export', t('video.secExport'), exportBlock(ctx, scope)),
  );
}

function inspector(ctx: Ctx, scope: Scope): HTMLElement {
  const body = dynamic(
    scope,
    (s, u) => {
      const e = u.videoEdit;
      const c = e.selected ? s.video.clips.find((x) => x.id === e.selected) : undefined;
      if (c) return `c:${c.id}:${c.kind}:${c.transition.kind}:${s.video.clips[0]?.id === c.id ? 1 : 0}`;
      if (e.audio && s.video.audio.some((x) => x.id === e.audio)) return `a:${e.audio}`;
      if (e.title && s.video.titles.some((x) => x.id === e.title)) return `t:${e.title}`;
      return 'out';
    },
    (sc, key) => (key.startsWith('c:') ? clipView(ctx, sc, key.split(':')[1]) : key.startsWith('a:') ? audioView(ctx, sc, key.slice(2)) : key.startsWith('t:') ? titleView(ctx, sc, key.slice(2)) : outputView(ctx, sc)),
    undefined,
    'div',
    'anim-props vinsp-body',
  );
  const head = h('span', { class: 'field-label', style: 'font-weight:600' });
  scope.watch((_s, u) => [u.videoEdit.selected, u.videoEdit.title, u.videoEdit.audio] as const, ([c, ti, a]) => (head.textContent = c ? t('video.inspClip') : ti ? t('video.inspTitle') : a ? t('video.inspSound') : t('video.inspOutput')), shallowEq);
  return h('aside', { class: 'vinsp', 'data-guide': 'video-inspector', 'aria-label': t('video.inspector') }, h('div', { class: 'vhead' }, head), body);
}

// --- the track -------------------------------------------------------------------------------------------------

/**
 * N7: the waveform of a piece of a source, `width` × `height` pixels, in the colour of the text around it: the peaks of its
 * part, by what it is heard at (`item`: its volume and its fades; absent, as the source is).
 */
function waveform(peaks: Float32Array, piece: { at: number; in: number; seconds: number; rate: number; soundStart: number }, item: SoundItem | undefined, width: number, height: number): SVGSVGElement {
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('class', `vt-wave${item ? '' : ' is-silent'}`);
  svg.setAttribute('viewBox', `0 0 ${Math.max(1, width)} ${height}`);
  svg.setAttribute('preserveAspectRatio', 'none');
  svg.setAttribute('aria-hidden', 'true');
  const n = Math.max(1, Math.min(2000, Math.round(width / 2)));
  const top: string[] = [];
  const bottom: string[] = [];
  let most = 0;
  for (let i = 0; i < n; i++) {
    const a = (i / n) * piece.seconds;
    const b = ((i + 1) / n) * piece.seconds;
    const from = Math.max(0, Math.floor((piece.in - piece.soundStart + a * piece.rate) * PEAKS_PER_S));
    const to = Math.max(from + 1, Math.ceil((piece.in - piece.soundStart + b * piece.rate) * PEAKS_PER_S));
    let v = 0;
    for (let k = from; k < Math.min(to, peaks.length); k++) v = Math.max(v, peaks[k]);
    if (item) v *= soundGainAt(item, piece.at + (a + b) / 2);
    most = Math.max(most, v);
    const y = Math.min(1, v) * (height / 2 - 1) + 0.5;
    const x = ((i + 0.5) / n) * width;
    top.push(`${x.toFixed(1)} ${(height / 2 - y).toFixed(1)}`);
    bottom.push(`${x.toFixed(1)} ${(height / 2 + y).toFixed(1)}`);
  }
  const path = document.createElementNS(NS, 'path');
  path.setAttribute('d', `M${top.join('L')}L${bottom.reverse().join('L')}Z`);
  svg.append(path);
  svg.dataset.peak = most.toFixed(3);
  return svg;
}

function timeline(ctx: Ctx, scope: Scope): HTMLElement {
  const { store, ui } = ctx;
  const bank = video.soundBank(ctx);
  const tool = (ic: Parameters<typeof icon>[0], label: string, run: () => void, action: string, kbd?: string) =>
    h('button', { type: 'button', class: 'btn', 'data-action': action, 'data-kbd': kbd, onclick: run }, icon(ic, 14), h('span', null, label)) as HTMLButtonElement;
  const split = tool('scissors', t('video.split'), () => video.splitAtPlayhead(ctx), 'video.splitBar', 'S');
  const dup = tool('duplicate', t('common.duplicate'), () => video.duplicateSelected(ctx), 'video.duplicateBar');
  const del = tool('trash', t('common.delete'), () => video.removeSelected(ctx), 'video.deleteBar');
  const title = tool('plus', t('video.addTitle'), () => video.addTitle(ctx), 'video.addTitle');
  const zoom = (k: number) => ui.set({ videoEdit: { ...ui.get().videoEdit, zoom: Math.min(16, Math.max(1, k === 0 ? 1 : ui.get().videoEdit.zoom * k)) } });
  const zb = (ic: Parameters<typeof icon>[0], label: string, k: number) => h('button', { type: 'button', class: 'icon-btn', 'aria-label': label, 'data-tip': label, onclick: () => zoom(k) }, icon(ic));
  const total = h('span', { class: 'aux tabular', 'data-field': 'video.total' });
  const exportBtn = h('button', { type: 'button', class: 'btn btn-primary', 'data-action': 'video.exportBar', 'data-guide': 'video-export' });
  scope.watch(
    (s, u) => [s.video, u.videoEdit.selected, u.videoEdit.title, u.videoEdit.playhead, u.videoExport, u.videoEdit.audio] as const,
    () => {
      const v = store.get().video;
      const e = ui.get().videoEdit;
      split.disabled = !video.canSplit(ctx);
      dup.disabled = !video.selectedClip(ctx) && !video.selectedAudio(ctx);
      del.disabled = !e.selected && !e.title && !e.audio;
      title.disabled = v.clips.length === 0;
      total.textContent = v.clips.length > 0 ? t('video.total', { s: secs(editSeconds(v)), n: editFrames(v), clips: v.clips.length }) + (v.audio.length > 0 ? t('video.totalSounds', { n: v.audio.length }) : '') : '';
      const running = ui.get().videoExport;
      exportBtn.replaceChildren(icon('download', 14), running ? t('video.exportingShort', { i: running.frame, n: running.frames }) : t('video.exportNow'));
      exportBtn.disabled = v.clips.length === 0 || running !== null;
    },
    shallowEq,
  );
  exportBtn.addEventListener('click', () => void exportVideo(ctx));

  const lanes = h('div', { class: 'vt-lanes' });
  const scroll = h('div', { class: 'vt-scroll', 'data-guide': 'video-track', tabindex: 0, role: 'group', 'aria-label': `${t('video.track')} · ${t('video.keys')}` }, lanes);
  const playhead = h('div', { class: 'tl-playhead vt-playhead', 'aria-hidden': 'true' }, h('span', { class: 'tl-playhead-cap' }));
  let pps = 40;
  const measure = () => {
    const span = Math.max(5, timelineSeconds(store.get().video));
    const fit = Math.max(200, (scroll.clientWidth || 1000) - 24);
    pps = (fit * ui.get().videoEdit.zoom) / span;
    return span * pps;
  };
  const placeHead = () => {
    playhead.style.left = `${ui.get().videoEdit.playhead * pps}px`;
  };
  const timeAt = (clientX: number) => (clientX - lanes.getBoundingClientRect().left) / pps;

  const rebuild = () => {
    const v = store.get().video;
    const e = ui.get().videoEdit;
    const width = measure();
    lanes.style.width = `${width}px`;
    scroll.dataset.pxPerS = String(pps);
    const plan = new Map(soundPlan(v).map((x) => [x.id, x]));
    const startOf = new Map(v.media.map((m) => [m.id, m.soundStart]));
    bank.retain([...v.clips, ...v.audio, ...v.media.map((m) => ({ source: m.id }))].map((c) => c.source));
    // The ruler: a mark every second (every five or ten when they would crowd).
    const span = width / pps;
    const every = pps >= 40 ? 1 : pps >= 12 ? 5 : 10;
    const ruler = h('div', { class: 'vt-ruler', 'data-ruler': '' });
    for (let s = 0; s <= span + 1e-6; s += every) ruler.append(h('span', { class: 'vt-tick', style: `left:${s * pps}px` }, `${s} s`));
    ruler.addEventListener('pointerdown', (ev) => {
      ev.preventDefault();
      ui.set({ videoEdit: { ...ui.get().videoEdit, playing: false } });
      video.seek(ctx, timeAt(ev.clientX));
      dragOnWindow(ev, (_dx, mv) => video.seek(ctx, timeAt(mv.clientX)));
    });

    const placed = layout(v);
    const track = h('div', { class: 'vt-track', 'data-track': 'clips' });
    for (const p of placed) {
      const c = p.clip;
      const thumb = video.isHere(ctx, c.source) ? video.thumbOf(ctx, c.source) : undefined;
      const tr = videoTransition(c.transition.kind);
      const block = h(
        'div',
        { class: `vt-clip${e.selected === c.id ? ' is-selected' : ''}${thumb === undefined ? ' is-missing' : ''}`, 'data-clip': c.id, 'data-start': p.start.toFixed(3), 'data-end': p.end.toFixed(3), 'data-transition': c.transition.kind, style: `left:${p.start * pps}px;width:${Math.max(4, (p.end - p.start) * pps)}px` },
        thumb ? h('img', { class: 'vt-thumb', src: thumb, alt: '', draggable: false }) : null,
        h('span', { class: 'vt-name' }, c.name),
        h('span', { class: 'aux tabular vt-len' }, secs(p.end - p.start)),
        h('span', { class: 'vt-trim', 'data-edge': 'start', 'aria-hidden': 'true' }),
        h('span', { class: 'vt-trim', 'data-edge': 'end', 'aria-hidden': 'true' }),
      );
      // N7: its own sound, along its lower edge.
      if (c.sound && thumb !== undefined) {
        const s = bank.peek(c.source);
        if (s) block.append(waveform(s.peaks, { at: p.start, in: c.in, seconds: p.end - p.start, rate: c.speed, soundStart: startOf.get(c.source) ?? 0 }, plan.get(c.id), (p.end - p.start) * pps, 14));
        if (!plan.has(c.id)) block.classList.add('is-quiet');
      }
      block.setAttribute('data-tip', `${c.name} · ${secs(p.end - p.start)}${c.speed !== 1 ? ` · ${formatNumber(c.speed, getLang(), 2)} ×` : ''}${c.reverse ? ` · ${t('say.reversed')}` : ''}`);
      // The transition that brings it in: over the seconds it shares with the clip before, or a mark at the cut.
      if (c.transition.kind !== 'CUT' && tr) {
        const mark = h('span', { class: `vt-tr${p.lead > 0 ? ' is-overlap' : ''}`, 'data-tr': c.transition.kind, 'data-tip': `${lbl(tr.label)} · ${secs(c.transition.duration)}`, style: p.lead > 0 ? `width:${p.lead * pps}px` : '' });
        block.append(mark);
      }
      block.addEventListener('pointerdown', (ev) => {
        if (ev.button !== 0) return;
        ev.preventDefault();
        scroll.focus({ preventScroll: true });
        video.selectClip(ctx, c.id);
        const edge = (ev.target as HTMLElement).closest<HTMLElement>('.vt-trim')?.dataset.edge as 'start' | 'end' | undefined;
        if (edge) {
          const from = structuredClone(c);
          const gesture = `video:trim:${c.id}:${edge}:${ev.timeStamp}`;
          const k = pps;
          dragOnWindow(ev, (dx) => video.trimClip(ctx, from, edge, dx / k, gesture));
          return;
        }
        // The body: dragged past the middle of another clip, it takes its place when it is let go.
        dragOnWindow(
          ev,
          (_dx, mv) => {
            lanes.dataset.dragging = c.id;
            const at = timeAt(mv.clientX);
            const others = layout(store.get().video).filter((x) => x.clip.id !== c.id);
            let index = 0;
            for (const o of others) if (at > (o.start + o.end) / 2) index++;
            lanes.dataset.dropIndex = String(index);
          },
          (_dx, moved) => {
            const index = Number(lanes.dataset.dropIndex);
            delete lanes.dataset.dragging;
            delete lanes.dataset.dropIndex;
            if (moved && Number.isInteger(index)) video.moveClip(ctx, c.id, index);
          },
        );
      });
      track.append(block);
    }
    if (placed.length === 0) track.append(h('span', { class: 'note vt-empty' }, t('video.trackEmpty')));
    track.addEventListener('pointerdown', (ev) => {
      if (ev.target === track) video.selectClip(ctx, null);
    });

    const titles = h('div', { class: 'vt-track vt-titles', 'data-track': 'titles' });
    for (const ti of v.titles) {
      const block = h(
        'div',
        { class: `vt-title${e.title === ti.id ? ' is-selected' : ''}`, 'data-title': ti.id, 'data-start': ti.start.toFixed(3), style: `left:${ti.start * pps}px;width:${Math.max(4, ti.duration * pps)}px`, 'data-tip': `${ti.text || t('video.title')} · ${secs(ti.duration)}` },
        h('span', { class: 'vt-name' }, ti.text || t('video.title')),
        h('span', { class: 'vt-trim', 'data-edge': 'end', 'aria-hidden': 'true' }),
      );
      block.addEventListener('pointerdown', (ev) => {
        if (ev.button !== 0) return;
        ev.preventDefault();
        scroll.focus({ preventScroll: true });
        video.selectTitle(ctx, ti.id);
        const end = !!(ev.target as HTMLElement).closest('.vt-trim');
        const gesture = `video:title:${ti.id}:${end ? 'len' : 'move'}:${ev.timeStamp}`;
        const k = pps;
        dragOnWindow(ev, (dx) => video.setTitle(ctx, ti.id, end ? { duration: Math.max(VIDEO_LIMITS.minClip, ti.duration + dx / k) } : { start: Math.max(0, ti.start + dx / k) }, gesture));
      });
      titles.append(block);
    }
    titles.addEventListener('pointerdown', (ev) => {
      if (ev.target === titles) video.selectTitle(ctx, null);
    });
    // N7: the sound tracks: those with something on them, and an empty one to drag to.
    const total = editSeconds(v);
    const shown = shownTracks(v.audio);
    const sounds = Array.from({ length: shown }, (_, i) => h('div', { class: `vt-track vt-sounds${v.mutedTracks.includes(i) ? ' is-muted' : ''}`, 'data-track': 'sound', 'data-index': i }));
    for (const a of v.audio) {
      const here = video.isHere(ctx, a.source);
      const len = audioSeconds(a);
      const item = plan.get(a.id);
      const block = h(
        'div',
        { class: `vt-sound${e.audio === a.id ? ' is-selected' : ''}${here ? '' : ' is-missing'}${item ? '' : ' is-quiet'}`, 'data-sound': a.id, 'data-start': a.start.toFixed(3), 'data-end': (a.start + len).toFixed(3), style: `left:${a.start * pps}px;width:${Math.max(4, len * pps)}px`, 'data-tip': `${a.name} · ${secs(len)} · ${formatNumber(a.volume * 100, getLang(), 0)} %${a.muted ? ` · ${t('video.muted')}` : ''}` },
        h('span', { class: 'vt-name' }, a.name),
        h('span', { class: 'vt-trim', 'data-edge': 'start', 'aria-hidden': 'true' }),
        h('span', { class: 'vt-trim', 'data-edge': 'end', 'aria-hidden': 'true' }),
      );
      const s = here ? bank.peek(a.source) : null;
      if (s) block.append(waveform(s.peaks, { at: a.start, in: a.in, seconds: len, rate: 1, soundStart: startOf.get(a.source) ?? 0 }, item, len * pps, 30));
      // What is past the end of the video is not heard.
      const heard = audibleEnd(a, total);
      if (heard < a.start + len - 1e-6) block.append(h('span', { class: 'vt-past', 'aria-hidden': 'true', style: `left:${Math.max(0, heard - a.start) * pps}px` }));
      block.addEventListener('pointerdown', (ev) => {
        if (ev.button !== 0) return;
        ev.preventDefault();
        scroll.focus({ preventScroll: true });
        video.selectAudio(ctx, a.id);
        const edge = (ev.target as HTMLElement).closest<HTMLElement>('.vt-trim')?.dataset.edge as 'start' | 'end' | undefined;
        const from = structuredClone(a);
        const gesture = `video:sound:${a.id}:${edge ?? 'move'}:${ev.timeStamp}`;
        const k = pps;
        dragOnWindow(ev, (dx, mv) => {
          if (edge) video.trimAudio(ctx, from, edge, dx / k, gesture);
          else video.setAudio(ctx, a.id, { start: Math.max(0, from.start + dx / k), track: trackAt(mv.clientY) ?? from.track }, gesture);
        });
      });
      sounds[Math.min(a.track, shown - 1)].append(block);
    }
    for (const lane of sounds)
      lane.addEventListener('pointerdown', (ev) => {
        if (ev.target === lane) video.selectAudio(ctx, null);
      });
    lanes.replaceChildren(ruler, track, titles, ...sounds, playhead);
    labels.replaceChildren(
      h('span', { class: 'vt-label vt-label-ruler' }),
      h('span', { class: 'vt-label' }, t('video.laneClips')),
      h('span', { class: 'vt-label vt-label-titles' }, t('video.laneTitles')),
      ...sounds.map((_, i) => {
        const off = v.mutedTracks.includes(i);
        const label = t(off ? 'video.unmuteTrack' : 'video.muteTrack');
        return h('span', { class: 'vt-label vt-label-sound' }, h('span', { 'aria-hidden': 'true' }, t('video.laneSound', { n: i + 1 })), h('button', { type: 'button', class: 'icon-btn', 'aria-label': `${label}: ${t('video.laneSound', { n: i + 1 })}`, 'aria-pressed': off ? 'true' : 'false', 'data-tip': label, 'data-action': 'video.muteTrack', onclick: () => video.muteTrack(ctx, i, !off) }, icon(off ? 'soundOff' : 'sound', 14)));
      }),
    );
    placeHead();
  };
  /** The sound track under a height of the window, or null. */
  const trackAt = (clientY: number): number | null => {
    for (const lane of lanes.querySelectorAll<HTMLElement>('.vt-sounds')) {
      const r = lane.getBoundingClientRect();
      if (clientY >= r.top && clientY < r.bottom) return Number(lane.dataset.index);
    }
    return null;
  };
  // N7: the labels of the lanes go with them (the sound tracks come and go).
  const labels = h('div', { class: 'vt-labels' });
  scope.watch((s, u) => [s.video, u.videoEdit.selected, u.videoEdit.title, u.videoEdit.zoom, u.results, u.videoEdit.audio, u.videoEdit.mediaRev] as const, rebuild, shallowEq);
  const heard = () => rebuild();
  bank.listeners.add(heard);
  scope.onDispose(() => bank.listeners.delete(heard));
  scope.watch((_s, u) => u.videoEdit.playhead, placeHead);
  const ro = new ResizeObserver(() => rebuild());
  ro.observe(scroll);
  scope.onDispose(() => ro.disconnect());

  // N7: files dropped on the track go there: the pictures where they fall between clips, a sound where it falls in time.
  const body = h(
    'section',
    { class: 'vt', 'aria-label': t('video.track') },
    h('div', { class: 'vt-bar', 'data-tip-keys': t('video.keys') }, split, dup, del, h('span', { class: 'ov-sep' }), title, h('span', { class: 'ov-sep' }), zb('minus', t('anim.zoomOut'), 0.5), zb('frame', t('anim.zoomFit'), 0), zb('plus', t('anim.zoomIn'), 2), h('span', { style: 'flex:1' }), total, exportBtn),
    h('div', { class: 'vt-body' }, labels, scroll),
  );
  body.addEventListener('drop', (ev) => {
    const files = ctx.services.media ? droppedMedia(ev) : null;
    if (!files) return;
    const time = Math.max(0, timeAt(ev.clientX));
    const index = layout(store.get().video).filter((x) => time > (x.start + x.end) / 2).length;
    const inside = (ev.target as HTMLElement).closest('.vt-scroll') !== null;
    void video.importMedia(ctx, files, inside ? { index, time, track: trackAt(ev.clientY) ?? undefined } : {});
  });
  return body;
}

/** N7: the files of a drop that are for the Video workspace (a project dropped anywhere opens); the event is taken. */
function droppedMedia(e: DragEvent): File[] | null {
  if (e.defaultPrevented || !e.dataTransfer?.types.includes('Files')) return null;
  const { files } = cmd.readDrop(e.dataTransfer);
  if (files.length === 0 || files.some(cmd.isProjectFile)) return null;
  e.preventDefault();
  return files;
}

export function videoWorkspace(ctx: Ctx, scope: Scope): HTMLElement {
  const stage = new VideoStage((id) => video.sourceFile(ctx, id));
  scope.onDispose(() => stage.dispose());
  // A playhead or a selection left from another project is put where this edit has them.
  video.seek(ctx, ctx.ui.get().videoEdit.playhead);
  const root = h('div', { class: 'video', 'data-video': '' }, bin(ctx, scope), monitor(ctx, scope, stage), inspector(ctx, scope), timeline(ctx, scope));
  // N7: a file dropped anywhere else in the workspace goes to the footage.
  if (ctx.services.media) {
    root.addEventListener('dragover', (e) => {
      if (e.dataTransfer?.types.includes('Files')) e.preventDefault();
    });
    root.addEventListener('drop', (e) => {
      const files = droppedMedia(e);
      if (files) void video.importMedia(ctx, files);
    });
  }
  root.addEventListener('keydown', (e) => {
    const el = e.target as HTMLElement;
    // A button takes its own Space, a field and a select their arrows.
    if ((e.key === ' ' || e.key.startsWith('Arrow')) && el.closest('button, select, input, textarea, [role="spinbutton"], [role="switch"]')) return;
    if (video.videoKey(ctx, e)) {
      e.preventDefault();
      e.stopPropagation();
    }
  });
  return root;
}
