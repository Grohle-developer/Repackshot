// The presentation mode's layer (phase Y3, UI.md §2.13): over the product, which fills the screen, a small Exit button, the
// turntable and Reset view, and the strips of what the project offers: its variants (swatches and names), its saved cameras
// and the studios saved with it. Everything hides when nothing moves and comes back with the pointer or a touch. Choosing
// from a strip changes what is shown, never the project: the store is in its sandbox (ui/presentation.ts).

import { stripsEmpty, stripsOf } from '../../core/presentation';
import { h, icon } from '../dom';
import { cameraName } from '../names';
import { chooseCamera, chooseStudio, chooseVariant, exitPresentation, installPresentationEvents, resetView, toggleTurntable, turntableStep } from '../presentation';
import type { Ctx, Scope } from '../reactive';
import { t } from '../strings';

/** How long the layer stays after the last movement, ms. */
const IDLE_MS = 3000;

export function presentationLayer(ctx: Ctx, scope: Scope): HTMLElement {
  const { store, ui } = ctx;
  installPresentationEvents(ctx, scope);

  // ------------------------------------------------------------------ the buttons
  const exit = h('button', { type: 'button', class: 'btn pres-exit', 'data-guide': 'present-exit', 'data-present': 'exit', 'aria-label': t('present.exit'), 'data-tip': `${t('present.exit')} · ${t('key.escape')}`, onclick: () => exitPresentation(ctx) }, icon('close', 14), t('present.exit'));
  const turntable = h('button', { type: 'button', class: 'btn pres-btn', 'data-present': 'turntable', 'aria-label': t('present.turntable'), 'data-tip': t('present.turntable'), onclick: () => toggleTurntable(ctx) }, icon('spin', 14), t('present.turntable'));
  scope.watch((_s, u) => u.presenting?.turntable ?? false, (on) => turntable.setAttribute('aria-pressed', String(on)));
  const reset = h('button', { type: 'button', class: 'btn pres-btn', 'data-present': 'reset', 'aria-label': t('present.resetView'), 'data-tip': t('present.resetView'), onclick: () => resetView(ctx) }, icon('frame', 14), t('present.resetView'));
  const top = h('div', { class: 'pres-bar pres-top' }, h('div', { class: 'pres-group', 'data-guide': 'present-nav' }, turntable, reset), exit);

  // ------------------------------------------------------------------ the strips
  const strips = h('div', { class: 'pres-bar pres-strips', 'data-guide': 'present-strips', 'data-present': 'strips' });
  const group = (label: string, kind: string, ...items: HTMLElement[]) => h('div', { class: 'pres-strip', 'data-strip': kind, role: 'group', 'aria-label': label }, h('span', { class: 'pres-strip-title' }, label), h('div', { class: 'pres-items' }, ...items));
  scope.watch(
    // Not `s.camera` itself: it changes on every frame of the turntable and a strip rebuilt that often cannot be pressed.
    (s, u) => [u.library.studios, s.variants.list, s.scene.nodes, s.materials, s.camera.active, Object.values(s.camera.cameras).map((c) => `${c.id}${c.name}`).join(''), s.studio.saved, u.presenting?.studio ?? null] as const,
    ([, , , , , , , studio]) => {
      const s = store.get();
      const list = stripsOf(s, ui.get().library);
      const parts: HTMLElement[] = [];
      if (list.variants.length > 0) {
        parts.push(
          group(
            t('present.variants'),
            'variants',
            ...list.variants.map((v) =>
              h(
                'button',
                { type: 'button', class: `pres-chip pres-swatch${v.shown ? ' is-on' : ''}`, 'data-variant': v.id, 'aria-pressed': String(v.shown), onclick: () => chooseVariant(ctx, v.id) },
                v.thumb ? h('img', { class: 'pres-pic', src: v.thumb, alt: '', draggable: false }) : h('span', { class: 'pres-pic pres-pic-icon' }, icon('variants', 16)),
                h('span', { class: 'pres-name' }, v.name),
              ),
            ),
          ),
        );
      }
      if (list.cameras.length > 1) {
        parts.push(
          group(
            t('present.cameras'),
            'cameras',
            ...list.cameras.map((c) =>
              h('button', { type: 'button', class: `pres-chip${c.active ? ' is-on' : ''}`, 'data-camera': c.id, 'aria-pressed': String(c.active), onclick: () => chooseCamera(ctx, c.id) }, icon('camera', 14), h('span', { class: 'pres-name' }, cameraName(s, s.camera.cameras[c.id]))),
            ),
          ),
        );
      }
      if (list.studios.length > 0) {
        parts.push(
          group(
            t('present.studios'),
            'studios',
            ...list.studios.map((st) =>
              h('button', { type: 'button', class: `pres-chip${st.id === studio ? ' is-on' : ''}`, 'data-studio': st.id, 'aria-pressed': String(st.id === studio), onclick: () => chooseStudio(ctx, st.id) }, icon('studio', 14), h('span', { class: 'pres-name' }, st.name)),
            ),
          ),
        );
      }
      strips.replaceChildren(...parts);
      strips.toggleAttribute('hidden', stripsEmpty(list));
    },
    (a, b) => a.every((x, i) => x === b[i]),
  );

  const root = h('div', { class: 'pres', role: 'region', 'aria-label': t('present.label'), 'data-presentation': '' }, top, strips);

  // ------------------------------------------------------------------ hiding when nothing moves
  let timer = 0;
  const wake = () => {
    root.classList.remove('is-idle');
    window.clearTimeout(timer);
    // Kept while the pointer is on a bar or a guide is being read.
    timer = window.setTimeout(() => {
      if (root.querySelector('.pres-bar:hover')) return wake();
      if (ui.get().firstUse) return wake();
      root.classList.add('is-idle');
    }, IDLE_MS);
  };
  const events = ['pointermove', 'pointerdown', 'touchstart', 'keydown'] as const;
  for (const e of events) window.addEventListener(e, wake, { capture: true, passive: true });
  scope.onDispose(() => {
    for (const e of events) window.removeEventListener(e, wake, true);
    window.clearTimeout(timer);
  });
  wake();

  // ------------------------------------------------------------------ the turntable
  // It rests while a finger or the mouse is down: the person turning the product has the camera.
  let down = false;
  const press = () => (down = true);
  const release = () => (down = false);
  window.addEventListener('pointerdown', press, true);
  window.addEventListener('pointerup', release, true);
  window.addEventListener('pointercancel', release, true);
  let last = 0;
  let raf = 0;
  const tick = (now: number) => {
    raf = requestAnimationFrame(tick);
    const dt = last ? (now - last) / 1000 : 0;
    last = now;
    if (!down && dt > 0) turntableStep(ctx, dt);
  };
  raf = requestAnimationFrame(tick);
  scope.onDispose(() => {
    cancelAnimationFrame(raf);
    window.removeEventListener('pointerdown', press, true);
    window.removeEventListener('pointerup', release, true);
    window.removeEventListener('pointercancel', release, true);
  });
  return root;
}
