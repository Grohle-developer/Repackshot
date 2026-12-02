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

import { videoLabel, type VideoCodec } from '../../core/render';
import { clipSeconds, editFrames, editSeconds, frameAt, layout } from '../../core/video-edit';
import { TITLE_PLACES, TRANSITION_DIRECTIONS, VIDEO_ENDINGS, VIDEO_FITS, VIDEO_LIMITS, VIDEO_SIZES, videoTransition, type EndingKey, type FitKey, type TitlePlace, type TransitionDirection, type TransitionKey, type VideoTone } from '../../data/video';
import { field, numberField, segmented, select, textField, toggle } from '../components/controls';
import { section } from '../components/section';
import { h, icon } from '../dom';
import { dynamic, shallowEq, type Ctx, type Scope } from '../reactive';
import { formatNumber, getLang, lbl, t } from '../strings';
import * as video from '../video';
import { cancelExport, exportContainer, exportContainers, exportName, exportVideo } from '../video-export';
import { VideoStage } from '../video-player';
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

function bin(ctx: Ctx, scope: Scope): HTMLElement {
  const { store, ui } = ctx;
  const list = h('div', { class: 'vbin-list', role: 'list', 'aria-label': t('video.footage') });
  const count = h('span', { class: 'aux tabular' });
  scope.watch(
    (s, u) => [u.results, s.meta.id, s.video.clips] as const,
    () => {
      const sources = video.footage(ctx);
      const results = ui.get().results;
      const used = new Map<string, number>();
      for (const c of store.get().video.clips) used.set(c.source, (used.get(c.source) ?? 0) + 1);
      count.textContent = sources.length > 0 ? String(sources.length) : '';
      if (sources.length === 0) {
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
      );
    },
    (a, b) => a[0] === b[0] && a[1] === b[1] && a[2] === b[2],
  );
  return h('aside', { class: 'vbin', 'aria-label': t('video.footage') }, h('div', { class: 'vhead' }, icon('results', 14), h('span', { class: 'field-label', style: 'font-weight:600' }, t('video.footage')), count), list);
}

// --- the monitor -----------------------------------------------------------------------------------------------

/** The widest the monitor's picture is drawn (the export draws the edit's own size). */
const MONITOR_MAX = 960;

function monitor(ctx: Ctx, scope: Scope, stage: VideoStage): HTMLElement {
  const { store, ui } = ctx;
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
      if (g) await stage.draw(g, w, hh, frameAt(v, ui.get().videoEdit.playhead), false);
      // A machine-readable copy for the browser check: the playhead the picture is of.
      canvas.dataset.t = String(ui.get().videoEdit.playhead);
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
  scope.watch((s, u) => [s.video, u.videoEdit.playhead, u.results] as const, () => void paint(), (a, b) => a[0] === b[0] && a[1] === b[1] && a[2] === b[2]);
  scope.watch(
    (s, u) => [s.video.clips, u.results] as const,
    () => {
      const have = new Set(ui.get().results.map((r) => r.id));
      const missing = [...new Set(store.get().video.clips.filter((c) => !have.has(c.source)).map((c) => c.name))];
      empty.style.display = store.get().video.clips.length === 0 ? '' : 'none';
      gone.style.display = missing.length > 0 ? '' : 'none';
      gone.textContent = missing.length > 0 ? t('video.missing', { names: missing.join(', ') }) : '';
    },
    (a, b) => a[0] === b[0] && a[1] === b[1],
  );

  // Playback: the playhead follows the clock while it plays, and stops at the end.
  let raf = 0;
  let last = 0;
  const tick = (now: number) => {
    const u = ui.get().videoEdit;
    if (!u.playing || disposed) return;
    const total = editSeconds(store.get().video);
    const next = u.playhead + Math.min(0.25, (now - last) / 1000);
    last = now;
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
        last = performance.now();
        raf = requestAnimationFrame(tick);
      }
    },
  );
  scope.onDispose(() => {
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
    { class: 'vmon', 'aria-label': t('video.monitor') },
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
    (s, u) => [s.video, u.video, u.videoEdit.container, u.videoExport, u.results, s.meta.name] as const,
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
      go.toggleAttribute('disabled', frames === 0);
      host.replaceChildren(
        field(t('video.container'), seg.el),
        h('p', { class: 'note', style: 'margin:0', 'data-field': 'video.exportLine' }, frames > 0 ? t('video.exportLine', { name: exportName(ctx, container), s: secs(editSeconds(v)), n: frames }) : t('video.exportEmpty')),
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
      if (e.title && s.video.titles.some((x) => x.id === e.title)) return `t:${e.title}`;
      return 'out';
    },
    (sc, key) => (key.startsWith('c:') ? clipView(ctx, sc, key.split(':')[1]) : key.startsWith('t:') ? titleView(ctx, sc, key.slice(2)) : outputView(ctx, sc)),
    undefined,
    'div',
    'anim-props vinsp-body',
  );
  const head = h('span', { class: 'field-label', style: 'font-weight:600' });
  scope.watch((_s, u) => [u.videoEdit.selected, u.videoEdit.title] as const, ([c, ti]) => (head.textContent = c ? t('video.inspClip') : ti ? t('video.inspTitle') : t('video.inspOutput')), (a, b) => a[0] === b[0] && a[1] === b[1]);
  return h('aside', { class: 'vinsp', 'aria-label': t('video.inspector') }, h('div', { class: 'vhead' }, head), body);
}

// --- the track -------------------------------------------------------------------------------------------------

function timeline(ctx: Ctx, scope: Scope): HTMLElement {
  const { store, ui } = ctx;
  const tool = (ic: Parameters<typeof icon>[0], label: string, run: () => void, action: string, kbd?: string) =>
    h('button', { type: 'button', class: 'btn', 'data-action': action, 'data-kbd': kbd, onclick: run }, icon(ic, 14), h('span', null, label)) as HTMLButtonElement;
  const split = tool('scissors', t('video.split'), () => video.splitAtPlayhead(ctx), 'video.splitBar', 'S');
  const dup = tool('duplicate', t('common.duplicate'), () => video.duplicateSelected(ctx), 'video.duplicateBar');
  const del = tool('trash', t('common.delete'), () => video.removeSelected(ctx), 'video.deleteBar');
  const title = tool('plus', t('video.addTitle'), () => video.addTitle(ctx), 'video.addTitle');
  const zoom = (k: number) => ui.set({ videoEdit: { ...ui.get().videoEdit, zoom: Math.min(16, Math.max(1, k === 0 ? 1 : ui.get().videoEdit.zoom * k)) } });
  const zb = (ic: Parameters<typeof icon>[0], label: string, k: number) => h('button', { type: 'button', class: 'icon-btn', 'aria-label': label, 'data-tip': label, onclick: () => zoom(k) }, icon(ic));
  const total = h('span', { class: 'aux tabular', 'data-field': 'video.total' });
  const exportBtn = h('button', { type: 'button', class: 'btn btn-primary', 'data-action': 'video.exportBar' });
  scope.watch(
    (s, u) => [s.video, u.videoEdit.selected, u.videoEdit.title, u.videoEdit.playhead, u.videoExport] as const,
    () => {
      const v = store.get().video;
      const e = ui.get().videoEdit;
      split.disabled = !video.canSplit(ctx);
      dup.disabled = !video.selectedClip(ctx);
      del.disabled = !e.selected && !e.title;
      title.disabled = v.clips.length === 0;
      total.textContent = v.clips.length > 0 ? t('video.total', { s: secs(editSeconds(v)), n: editFrames(v), clips: v.clips.length }) : '';
      const running = ui.get().videoExport;
      exportBtn.replaceChildren(icon('download', 14), running ? t('video.exportingShort', { i: running.frame, n: running.frames }) : t('video.exportNow'));
      exportBtn.disabled = v.clips.length === 0 || running !== null;
    },
    shallowEq,
  );
  exportBtn.addEventListener('click', () => void exportVideo(ctx));

  const lanes = h('div', { class: 'vt-lanes' });
  const scroll = h('div', { class: 'vt-scroll', tabindex: 0, role: 'group', 'aria-label': `${t('video.track')} · ${t('video.keys')}` }, lanes);
  const playhead = h('div', { class: 'tl-playhead vt-playhead', 'aria-hidden': 'true' }, h('span', { class: 'tl-playhead-cap' }));
  let pps = 40;
  const measure = () => {
    const span = Math.max(5, editSeconds(store.get().video));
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
    const results = ui.get().results;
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
      const thumb = results.find((r) => r.id === c.source)?.thumb;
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
    lanes.replaceChildren(ruler, track, titles, playhead);
    placeHead();
  };
  scope.watch((s, u) => [s.video, u.videoEdit.selected, u.videoEdit.title, u.videoEdit.zoom, u.results] as const, rebuild, shallowEq);
  scope.watch((_s, u) => u.videoEdit.playhead, placeHead);
  const ro = new ResizeObserver(() => rebuild());
  ro.observe(scroll);
  scope.onDispose(() => ro.disconnect());

  const labels = h('div', { class: 'vt-labels', 'aria-hidden': 'true' }, h('span', { class: 'vt-label vt-label-ruler' }), h('span', { class: 'vt-label' }, t('video.laneClips')), h('span', { class: 'vt-label' }, t('video.laneTitles')));
  return h(
    'section',
    { class: 'vt', 'aria-label': t('video.track') },
    h('div', { class: 'vt-bar', 'data-tip-keys': t('video.keys') }, split, dup, del, h('span', { class: 'ov-sep' }), title, h('span', { class: 'ov-sep' }), zb('minus', t('anim.zoomOut'), 0.5), zb('frame', t('anim.zoomFit'), 0), zb('plus', t('anim.zoomIn'), 2), h('span', { style: 'flex:1' }), total, exportBtn),
    h('div', { class: 'vt-body' }, labels, scroll),
  );
}

export function videoWorkspace(ctx: Ctx, scope: Scope): HTMLElement {
  const stage = new VideoStage((id) => ctx.services.results.get(id));
  scope.onDispose(() => stage.dispose());
  // A playhead or a selection left from another project is put where this edit has them.
  video.seek(ctx, ctx.ui.get().videoEdit.playhead);
  const root = h('div', { class: 'video', 'data-video': '' }, bin(ctx, scope), monitor(ctx, scope, stage), inspector(ctx, scope), timeline(ctx, scope));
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
