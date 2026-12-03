// The project's results (phase WS2, UI.md §2.5): the box of the Animation workspace where what is rendered from this
// project lands: its videos, which play here, and its images. Each one with its picture, its name and what it is
// (seconds and frames of a video, pixels of an image); a click plays a video in the box's monitor or opens an image in
// the results viewer; Save again and Delete on each. On top, Render animation… (the render window in Animation mode).
// The results of other projects are not here: they are in the Queue workspace's history, with these.

import { isKeptVideo, projectResults, videoSeconds, type ResultMeta } from '../../core/results';
import * as cmd from '../commands';
import { h, icon } from '../dom';
import type { Ctx, Scope } from '../reactive';
import { L, formatNumber, getLang, t } from '../strings';

/** "4 s · 96 frames · 1920 × 1080" for a video the history keeps, "1920 × 1080" for an image. */
export function resultLine(r: ResultMeta): string {
  const size = `${r.width} × ${r.height}`;
  if (isKeptVideo(r)) return t('results.videoLine', { s: formatNumber(videoSeconds(r), getLang(), 2), n: r.video?.frames ?? 0, size });
  if (r.video) return t('results.videoFrameLine', { size });
  return r.frames && r.frames > 1 ? t('results.frameLine', { i: r.frame ?? 1, n: r.frames, size }) : size;
}

export function projectResultsBox(ctx: Ctx, scope: Scope): HTMLElement {
  const { store, ui } = ctx;
  const count = h('span', { class: 'aux tabular', 'data-field': 'results.count' });
  const render = h(
    'button',
    {
      type: 'button',
      class: 'btn btn-primary btn-sm',
      'data-action': 'results.render',
      'data-tip': t('anim.renderTip'),
      onclick: () => {
        if (store.get().render.mode !== 'ANIMATION') store.dispatch({ type: 'render/set', patch: { mode: 'ANIMATION' }, label: L('undo.render') });
        cmd.openRenderWindow(ctx);
      },
    },
    icon('film', 14),
    t('anim.renderAnimation'),
  );

  // The monitor: the video picked in the list, playing in a loop; hidden until one is.
  const video = h('video', { class: 'results-video', controls: true, loop: true, muted: true, playsinline: true, 'aria-label': t('results.monitor') }) as HTMLVideoElement;
  const monitor = h('div', { class: 'results-monitor', style: 'display:none' }, video);
  let playing: string | null = null;
  let url: string | null = null;
  const stop = () => {
    video.pause();
    video.removeAttribute('src');
    if (url) URL.revokeObjectURL(url);
    url = null;
    playing = null;
    monitor.style.display = 'none';
    monitor.dataset.result = '';
  };
  scope.onDispose(stop);
  const play = async (r: ResultMeta) => {
    if (playing === r.id) {
      stop();
      paint();
      return;
    }
    const blobs = await ctx.services.results.get(r.id).catch(() => null);
    if (!blobs?.file) {
      ui.toast(t('rv.missing'));
      return;
    }
    stop();
    url = URL.createObjectURL(blobs.file);
    playing = r.id;
    // N7: an export with sound is heard (the click that plays it lets the browser); anything else has none.
    video.muted = !r.video?.sound;
    video.src = url;
    monitor.style.display = '';
    monitor.dataset.result = r.id;
    void video.play().catch(() => {});
    paint();
  };

  const list = h('div', { class: 'results-list', role: 'list', 'aria-label': t('results.title') });
  const paint = () => {
    const mine = projectResults(ui.get().results, store.get().meta.id);
    count.textContent = mine.length > 0 ? String(mine.length) : '';
    if (playing && !mine.some((r) => r.id === playing)) stop();
    if (mine.length === 0) {
      list.replaceChildren(h('p', { class: 'note', 'data-field': 'results.empty' }, t('results.empty')));
      return;
    }
    list.replaceChildren(
      ...mine.map((r) => {
        const kept = isKeptVideo(r);
        const open = () => (kept ? void play(r) : cmd.openResult(ctx, r.id));
        return h(
          'div',
          { class: `results-item${playing === r.id ? ' is-playing' : ''}`, role: 'listitem', 'data-result': r.id, 'data-kind': kept ? 'video' : 'image' },
          h(
            'button',
            { type: 'button', class: 'results-open', 'aria-label': `${t(kept ? 'results.play' : 'results.open')}: ${r.name}`, 'data-tip': t(kept ? 'results.playTip' : 'results.openTip'), onclick: open },
            h('span', { class: 'results-pic' }, r.thumb ? h('img', { src: r.thumb, alt: '' }) : icon('camera', 16), kept ? h('span', { class: 'results-badge', 'aria-hidden': 'true' }, icon(playing === r.id ? 'pause' : 'play', 12)) : null),
            h('span', { class: 'results-text' }, h('span', { class: 'results-name' }, r.name), h('span', { class: 'aux tabular results-line' }, resultLine(r))),
          ),
          h('button', { type: 'button', class: 'icon-btn', 'aria-label': `${t('rv.saveAgain')}: ${r.name}`, 'data-tip': t('rv.saveAgain'), onclick: () => void cmd.saveResultAgain(ctx, r.id) }, icon('download', 14)),
          h('button', { type: 'button', class: 'icon-btn', 'aria-label': `${t('common.delete')}: ${r.name}`, 'data-tip': t('common.delete'), onclick: () => void cmd.deleteResult(ctx, r.id) }, icon('trash', 14)),
        );
      }),
    );
  };
  scope.watch((s, u) => [u.results, s.meta.id] as const, paint, (a, b) => a[0] === b[0] && a[1] === b[1]);

  return h(
    'aside',
    { class: 'results-box', 'aria-label': t('results.title'), 'data-guide': 'project-results' },
    h('div', { class: 'results-head' }, icon('results', 14), h('span', { class: 'field-label', style: 'font-weight:600' }, t('results.title')), count, h('span', { style: 'flex:1' }), render),
    monitor,
    list,
  );
}
