// The first-use guide's overlay (UI.md §4.8): the guided tour's look (panels/tour.ts, tour.css) for one feature's short
// guide. A layer over the whole application that dims everything but the area the step talks about, rings it and
// puts a card with a short text beside it: Next · Back · Skip, "Don't show guides again", progress dots, and the
// keyboard (→ ← Esc). It is modal like the tour: the layer takes the pointer and the keys while it is up.
//
// The area is looked for on every frame (the interface moves under it). One that never appears is not an error: a step
// goes to the middle of the screen with no ring, or is skipped when it says so (`onMissing`), so a folded panel, a
// smaller layout or a control that exists only in some states never leaves the guide stuck. The card is a live region
// and each step moves the focus to Next, so a screen reader reads every step.

import { guideById, guideKeyAction, guideName, guideNext, guideBack, guideStepWords, guidesNever, endGuide, goToGuideStep } from '../first-use';
import { h, placeAt } from '../dom';
import type { Ctx, Scope } from '../reactive';
import { t } from '../strings';
import { findTarget, placeCard, type Box } from '../tour';
import { controlBoxes, visibleBox } from './tour';

/** How long a step waits for its area to appear before it is shown in the middle or skipped. */
const WAIT_MS = 700;
const PAD = 4;
const RING = 4;

export function firstUseOverlay(ctx: Ctx, scope: Scope): HTMLElement {
  const run0 = ctx.ui.get().firstUse;
  const guide = run0 ? guideById(run0.id) : undefined;
  const root = h('div', { class: 'tour fug is-center', role: 'dialog', 'aria-modal': 'true', 'aria-label': guide ? `${t('fug.label')}: ${guideName(guide.id)}` : t('fug.label'), 'data-guide-overlay': run0?.id ?? '' });
  if (!guide) return root;
  const shield = h('div', { class: 'tour-shield' });
  const spot = h('div', { class: 'tour-spot', 'aria-hidden': 'true' });
  const count = h('div', { class: 'tour-count', 'aria-hidden': 'true' });
  const title = h('h2', { class: 'tour-title' });
  const text = h('p', { class: 'tour-text' });
  const dots = h('div', { class: 'tour-dots', role: 'img' });
  const skipBtn = h('button', { type: 'button', class: 'btn tour-skip', 'data-guide-skip': '', onclick: () => endGuide(ctx) }, t('fug.skip'));
  const backBtn = h('button', { type: 'button', class: 'btn', 'data-guide-back': '', onclick: () => guideBack(ctx) }, t('fug.back'));
  const nextBtn = h('button', { type: 'button', class: 'btn btn-primary', 'data-guide-next': '', onclick: () => guideNext(ctx) });
  const neverBtn = h('button', { type: 'button', class: 'btn-link guide-never', 'data-guide-never': '', onclick: () => guidesNever(ctx) }, t('fug.never'));
  const card = h(
    'div',
    { class: 'tour-card', 'aria-live': 'polite', 'aria-atomic': 'true' },
    count,
    title,
    text,
    dots,
    h('div', { class: 'tour-actions' }, skipBtn, h('span', { style: 'flex:1' }), backBtn, nextBtn),
    h('div', { class: 'tour-keys' }, t('fug.keys'), ' ', neverBtn),
  );
  root.append(shield, spot, card);

  const steps = guide.steps;
  let index = -1;
  let direction: 1 | -1 = 1;
  let shownAt = 0;
  let scrolled = false;
  let last = '';
  let raf = 0;
  let missing = false;

  // ------------------------------------------------------------------ the step on the card
  const show = (i: number) => {
    const step = steps[i];
    if (!step) return;
    direction = i < index ? -1 : 1;
    index = i;
    shownAt = performance.now();
    scrolled = false;
    missing = false;
    last = '';
    const words = guideStepWords(guide, step);
    title.textContent = words.title;
    text.textContent = words.text;
    count.textContent = t('fug.step', { n: i + 1, total: steps.length });
    dots.setAttribute('aria-label', t('fug.dots', { n: i + 1, total: steps.length }));
    dots.replaceChildren(...steps.map((s, k) => h('span', { class: `tour-dot${k < i ? ' is-done' : ''}${k === i ? ' is-on' : ''}`, 'data-step': s.id })));
    nextBtn.textContent = i === steps.length - 1 ? t('fug.finish') : t('fug.next');
    backBtn.disabled = i === 0;
    skipBtn.style.visibility = i === steps.length - 1 ? 'hidden' : '';
    root.dataset.step = step.id;
    root.dataset.target = '';
    if (step.targets.length === 0) {
      spot.style.display = 'none';
      place(null);
    }
    nextBtn.focus({ preventScroll: true });
  };

  // ------------------------------------------------------------------ the ring and the card
  const place = (area: Box | null, avoid: Box | null = null, controls?: () => Box[]) => {
    const key = area ? `${area.x}|${area.y}|${area.w}|${area.h}` : 'center';
    const box = card.getBoundingClientRect();
    const full = `${key}|${avoid ? `${avoid.x}|${avoid.y}|${avoid.w}|${avoid.h}` : ''}|${box.width}|${box.height}|${window.innerWidth}|${window.innerHeight}`;
    if (full === last) return;
    last = full;
    root.classList.toggle('is-center', area === null);
    if (area) {
      const x = Math.max(RING, area.x - PAD);
      const y = Math.max(RING, area.y - PAD);
      Object.assign(spot.style, {
        display: '',
        left: `${x}px`,
        top: `${y}px`,
        width: `${Math.min(window.innerWidth - RING, area.x + area.w + PAD) - x}px`,
        height: `${Math.min(window.innerHeight - RING, area.y + area.h + PAD) - y}px`,
      });
    }
    const at = placeCard(area, { w: box.width, h: box.height }, { w: window.innerWidth, h: window.innerHeight }, avoid, undefined, undefined, controls);
    placeAt(card, at.x, at.y);
    root.dataset.place = at.where;
  };

  const tick = (now: number) => {
    raf = requestAnimationFrame(tick);
    // The card is built before it is in the page, where focus cannot go yet: the first frame puts it on Next.
    if (root.isConnected && !root.contains(document.activeElement)) nextBtn.focus({ preventScroll: true });
    const step = steps[index];
    if (!step || step.targets.length === 0) {
      if (step) place(null);
      return;
    }
    const target = findTarget(step);
    if (!target) {
      // Not there (yet): the screen stays dimmed; after a moment the step is skipped or shown in the middle.
      spot.style.display = 'none';
      root.classList.add('is-center');
      last = '';
      if (now - shownAt > WAIT_MS) {
        if (step.onMissing === 'skip') {
          if (direction === 1 && index >= steps.length - 1) endGuide(ctx);
          else if (direction === 1) goToGuideStep(ctx, index + 1);
          else if (index > 0) goToGuideStep(ctx, index - 1);
          else root.dataset.target = '';
        } else {
          missing = true;
          root.dataset.target = '';
          place(null);
        }
      }
      return;
    }
    if (missing) {
      missing = false;
      last = '';
    }
    // An area inside a scrolled panel or window is brought into view once, and measured on the next frame.
    if (!scrolled) {
      scrolled = true;
      if (target.closest('.side-scroll, .rw-body, .sw-content, .me-side, .le-main')) {
        target.scrollIntoView({ block: 'nearest', inline: 'nearest' });
        return;
      }
    }
    root.dataset.target = target.getAttribute('data-guide') ?? '';
    const win = target.closest<HTMLElement>('.rw, .sw, .me, .le');
    const wb = win && win !== target ? win.getBoundingClientRect() : null;
    place(visibleBox(target), wb ? { x: wb.left, y: wb.top, w: wb.width, h: wb.height } : null, () => controlBoxes(win ?? target));
  };

  // ------------------------------------------------------------------ keys: the guide owns them all while it is up
  const onKey = (e: KeyboardEvent) => {
    if (e.isComposing) return;
    const action = guideKeyAction(e);
    if (action) {
      e.preventDefault();
      e.stopImmediatePropagation();
      if (action === 'next') guideNext(ctx);
      else if (action === 'back') guideBack(ctx);
      else endGuide(ctx);
      return;
    }
    if (e.key === 'Tab') {
      e.stopImmediatePropagation();
      const order = [skipBtn, neverBtn, backBtn, nextBtn].filter((b) => !(b as HTMLButtonElement).disabled && b.style.visibility !== 'hidden');
      const at = order.indexOf(document.activeElement as HTMLButtonElement);
      e.preventDefault();
      order[at < 0 ? order.length - 1 : (at + (e.shiftKey ? order.length - 1 : 1)) % order.length].focus({ preventScroll: true });
      return;
    }
    // Enter and Space press the focused button; anywhere else Enter goes to Next. Every other key is swallowed, so that
    // no shortcut of the application runs under the guide.
    e.stopImmediatePropagation();
    if ((e.key === 'Enter' || e.key === ' ') && !(e.target instanceof HTMLButtonElement)) {
      e.preventDefault();
      guideNext(ctx);
    }
  };
  window.addEventListener('keydown', onKey, true);
  const keepFocus = (e: FocusEvent) => {
    if (!root.contains(e.target as Node)) nextBtn.focus({ preventScroll: true });
  };
  document.addEventListener('focusin', keepFocus);
  for (const type of ['pointerdown', 'mousedown', 'click', 'wheel', 'contextmenu'] as const) {
    shield.addEventListener(type, (e) => {
      e.preventDefault();
      e.stopPropagation();
    });
  }

  scope.onDispose(() => {
    cancelAnimationFrame(raf);
    window.removeEventListener('keydown', onKey, true);
    document.removeEventListener('focusin', keepFocus);
  });
  scope.watch((_s, u) => (u.firstUse && u.firstUse.id === guide.id ? u.firstUse.step : -1), (i) => i >= 0 && show(i));
  raf = requestAnimationFrame(tick);
  return root;
}
