// Small building blocks: thumbnails, inline confirmations, tabs, floating
// menus and popovers, and the global tooltip with shortcut.

import { h, icon, placeAt } from '../dom';
import { accessLetter, accessKeysOn, assignAccessKeys, underlinedLabel, type AccessKey } from '../access-keys';
import type { IconName } from '../icons';
import { t } from '../strings';
import { dragSource, DRAGGING_CLASS } from './material-drag';

// --- Thumbnails -----------------------------------------------------------

export interface ThumbProps {
  src: string | null;
  caption: string;
  active: boolean;
  sphere?: boolean;
  /** A 2:1 picture (the HDRI library's panoramas) instead of the square-ish crop of the rest. */
  panorama?: boolean;
  title?: string;
  onClick(): void;
  /** Drag payload (a material: "preset:GOLD"), when the thumbnail can be dragged onto a part (pointer events). */
  drag?: string;
}

export function thumb(p: ThumbProps): HTMLButtonElement {
  const img = p.src ? h('img', { src: p.src, alt: '', loading: 'lazy', draggable: false }) : h('span', { class: 'thumb-ph' });
  const el = h(
    'button',
    {
      type: 'button',
      class: `thumb${p.sphere ? ' sphere' : ''}${p.panorama ? ' pano' : ''}${p.active ? ' is-active' : ''}`,
      'aria-pressed': String(p.active),
      'data-tip': p.title,
      onclick: p.onClick,
    },
    img,
    h('span', { class: 'thumb-caption' }, p.caption),
  ) as HTMLButtonElement;
  if (p.drag) dragSource(el, { payload: () => p.drag ?? null });
  return el;
}

/** Replaces the image of a thumbnail once it is rendered. */
export function setThumbImage(el: HTMLElement, src: string): void {
  const ph = el.querySelector('.thumb-ph, img');
  if (ph instanceof HTMLImageElement) {
    ph.src = src;
    return;
  }
  ph?.replaceWith(h('img', { src, alt: '', draggable: false }));
}

// --- Inline confirmation --------------------------------------------------

export interface ConfirmOption {
  label: string;
  primary?: boolean;
  /** The tooltip of the button: what this answer does. */
  title?: string;
  /** `remember`: the question's Remember my choice was ticked (false when it has none). */
  run(remember?: boolean): void;
}

export interface ConfirmSpec {
  message: string;
  options: ConfirmOption[];
  /** Label of the dismiss button (default: Cancel). */
  cancelLabel?: string;
  /** L7: a Remember my choice box under the answers, with this label (and `rememberAux` in its tooltip). */
  remember?: string;
  rememberAux?: string;
}

/** An inline confirmation in place (UI.md §4.3): two or three buttons, Esc cancels. */
export function confirmBox(spec: ConfirmSpec, onDone: () => void): HTMLElement {
  const box = spec.remember ? (h('input', { type: 'checkbox' }) as HTMLInputElement) : null;
  const buttons = spec.options.map((o) =>
    h(
      'button',
      {
        type: 'button',
        class: `btn${o.primary ? ' btn-primary' : ''}`,
        ...(o.title ? { 'data-tip': o.title } : {}),
        onclick: () => {
          const remember = box?.checked === true;
          onDone();
          o.run(remember);
        },
      },
      o.label,
    ),
  );
  const cancel = h('button', { type: 'button', class: 'btn', onclick: onDone }, spec.cancelLabel ?? t('common.cancel'));
  const remember = box ? h('label', { class: 'confirm-remember note', ...(spec.rememberAux ? { 'data-tip': spec.rememberAux } : {}) }, box, h('span', null, spec.remember!)) : null;
  const el = h('div', { class: 'confirm', role: 'alertdialog', 'aria-label': spec.message }, h('div', { class: 'confirm-msg' }, spec.message), h('div', { class: 'confirm-actions' }, ...buttons, cancel), remember);
  el.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      e.stopPropagation();
      onDone();
    } else if (e.key === 'Tab') {
      // The question keeps the focus until it is answered: Tab goes round its answers.
      const answers: HTMLElement[] = [...buttons, cancel, ...(box ? [box] : [])];
      const at = answers.indexOf(document.activeElement as HTMLElement);
      e.preventDefault();
      const next = e.shiftKey ? (at <= 0 ? answers.length - 1 : at - 1) : at < 0 || at === answers.length - 1 ? 0 : at + 1;
      answers[next].focus();
    }
  });
  queueMicrotask(() => (buttons[0] as HTMLButtonElement | undefined)?.focus());
  return el;
}

/** Shows a confirmation in a host element, replacing what it shows until done. */
export function showConfirmIn(host: HTMLElement, spec: ConfirmSpec): void {
  // The control that asked the question gets the focus back when it is answered (the answer took the focus with it).
  const opener = document.activeElement as HTMLElement | null;
  host.replaceChildren(
    confirmBox(spec, () => {
      host.replaceChildren();
      if (opener?.isConnected && (!document.activeElement || document.activeElement === document.body)) opener.focus({ preventScroll: true });
    }),
  );
}

// --- Tabs -------------------------------------------------------------------

export interface TabItem<T extends string> {
  id: T;
  label: string;
  icon?: IconName;
}

const stripFit = new WeakMap<Element, () => void>();
const stripObserved = new WeakSet<Element>();

export function tabs<T extends string>(items: readonly TabItem<T>[], current: T, onChange: (id: T) => void, ariaLabel: string): HTMLElement {
  const strip = h(
    'div',
    { class: 'tabs', role: 'tablist', 'aria-label': ariaLabel },
    items.map((it) =>
      h(
        'button',
        {
          type: 'button',
          class: 'tab',
          role: 'tab',
          'aria-selected': String(it.id === current),
          // A strip with little room shows the icons alone (panels.css): the name stays for the tooltip and for readers.
          'aria-label': it.label,
          'data-tip': it.label,
          onclick: () => onChange(it.id),
        },
        it.icon ? icon(it.icon, 14) : null,
        h('span', { class: 'tab-label' }, it.label),
      ),
    ),
  );
  // With little room the tabs that have an icon keep the icon alone (the name stays in the tooltip); a strip that
  // still does not fit scrolls, opened at the current tab so that it is never out of view.
  const iconsOnly = items.every((it) => it.icon);
  const fit = () => {
    strip.classList.remove('is-icons');
    if (iconsOnly && strip.scrollWidth > strip.clientWidth + 1) strip.classList.add('is-icons');
    const tab = strip.querySelector<HTMLElement>('[aria-selected="true"]');
    if (!tab || strip.scrollWidth <= strip.clientWidth) return;
    const s = strip.getBoundingClientRect();
    const r = tab.getBoundingClientRect();
    if (r.left < s.left) strip.scrollLeft += r.left - s.left;
    else if (r.right > s.right) strip.scrollLeft += r.right - s.right;
  };
  requestAnimationFrame(() => {
    fit();
    // The strip is as wide as its tabs: what changes with the panel is the room around it (one observer per row, always
    // fitting the strip that the row holds now).
    const row = strip.parentElement;
    if (!row) return;
    stripFit.set(row, fit);
    if (!stripObserved.has(row)) {
      stripObserved.add(row);
      new ResizeObserver(() => stripFit.get(row)?.()).observe(row);
    }
  });
  return strip;
}

// --- Floating menus and popovers --------------------------------------------

let openFloatingClose: (() => void) | null = null;

/** The controls a person can Tab to inside an element, in document order (hidden ones are left out). */
export function focusableIn(root: ParentNode): HTMLElement[] {
  return [...root.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), a[href], summary, [tabindex="0"]')].filter(
    (el) => el.offsetParent !== null || el === document.activeElement,
  );
}

/** Opens a floating element next to an anchor. Closes on outside click or Esc. */
export function openFloating(
  anchor: HTMLElement,
  content: HTMLElement,
  opts: { align?: 'start' | 'end'; above?: boolean; onClose?: () => void } = {},
): () => void {
  openFloatingClose?.();
  const el = h('div', { class: 'floating' }, content);
  document.body.appendChild(el);
  const place = () => {
    // Screen pixels throughout (the floating box may be zoomed by the interface size).
    const r = anchor.getBoundingClientRect();
    const box = el.getBoundingClientRect();
    const w = box.width;
    const hgt = box.height;
    let left = opts.align === 'end' ? r.right - w : r.left;
    left = Math.max(8, Math.min(window.innerWidth - w - 8, left));
    let top = opts.above ? r.top - hgt - 6 : r.bottom + 6;
    if (top + hgt > window.innerHeight - 8) top = Math.max(8, r.top - hgt - 6);
    if (top < 8) top = 8;
    placeAt(el, left, top);
  };
  place();
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    // A popover that had the focus gives it back to the control that opened it, so the focus does not fall to the body
    // (a command run from a menu item then sees the menu's button, and a window it opens gives the focus back there).
    const hadFocus = el.contains(document.activeElement);
    el.remove();
    document.removeEventListener('pointerdown', onDown, true);
    document.removeEventListener('keydown', onKey, true);
    window.removeEventListener('resize', close);
    if (openFloatingClose === close) openFloatingClose = null;
    if (hadFocus && anchor.isConnected) anchor.focus({ preventScroll: true });
    opts.onClose?.();
  };
  const onDown = (e: PointerEvent) => {
    const target = e.target as Node;
    if (!el.contains(target) && !anchor.contains(target)) close();
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.stopPropagation();
      close();
      anchor.focus();
    } else if (e.key === 'Tab') {
      // An open popover keeps the focus: Tab goes round its own controls (submenus included), and Escape gives it back.
      const controls = focusableIn(el);
      if (controls.length === 0) return;
      e.preventDefault();
      e.stopPropagation();
      const at = controls.indexOf(document.activeElement as HTMLElement);
      const next = e.shiftKey ? (at <= 0 ? controls.length - 1 : at - 1) : at < 0 || at === controls.length - 1 ? 0 : at + 1;
      controls[next].focus();
    }
  };
  // The key handler is live from the first moment: a Tab or Escape that arrives before the next task (the menu is in the
  // page already) must not slip out of the popover. The opening gesture's own keydown has passed the document's capture
  // phase by now, so it cannot reach this handler. The pointer handler waits, so the opening click is not an outside click.
  document.addEventListener('keydown', onKey, true);
  setTimeout(() => {
    if (closed) return;
    document.addEventListener('pointerdown', onDown, true);
    window.addEventListener('resize', close);
  });
  openFloatingClose = close;
  return close;
}

export function closeFloating(): void {
  openFloatingClose?.();
}

export interface MenuEntry {
  label: string;
  icon?: IconName;
  checked?: boolean;
  disabled?: boolean;
  /** Tooltip; on a disabled entry it also says "coming soon". */
  note?: string;
  kbd?: string;
  /** Quiet text at the right of the label (a camera's lens, a size). */
  aux?: string;
  run?(): void;
  /**
   * The menu stays open after a click and every entry's check is read again: for a list of toggles a person can
   * set in one go (the composition guides). A `run` that changes what is ticked rewrites the entries' `checked`;
   * entries without a check are left alone. Without it the menu closes, as every menu of the app does.
   */
  keepOpen?: boolean;
  /** Entries of a submenu, opened to the side (hover, click or the right arrow). */
  submenu?: MenuItems;
  /**
   * A second, smaller button at the right end of the row (the pencil that edits a camera): its own tooltip and
   * action, run instead of `run`. The right arrow moves from the row to it and the left arrow back.
   */
  action?: { icon: IconName; label: string; run(): void };
}

/** Menu content: entries, `null` separators and headings. */
export type MenuItems = readonly (MenuEntry | null | { heading: string })[];

/** Places a submenu next to its item, on the left when there is no room on the right. */
function placeSubmenu(sub: HTMLElement, item: HTMLElement): void {
  const r = item.getBoundingClientRect();
  const box = sub.getBoundingClientRect();
  const w = box.width;
  const hgt = box.height;
  let left = r.right + 2;
  if (left + w > window.innerWidth - 8) left = Math.max(8, r.left - w - 2);
  let top = r.top - 5;
  if (top + hgt > window.innerHeight - 8) top = Math.max(8, window.innerHeight - hgt - 8);
  placeAt(sub, left, top);
}

/** Builds menu content; `null` is a separator. Entries with `submenu` open it to the side. */
export function menuList(entries: MenuItems, close: () => void): HTMLElement {
  const el = h('div', { class: 'menu', role: 'menu' });
  let openSub: { item: HTMLElement; el: HTMLElement } | null = null;
  // The entries with a check of this level, to re-read them after a `keepOpen` click.
  const checked: { e: MenuEntry; item: HTMLElement; check: HTMLElement }[] = [];
  const syncChecks = () => {
    for (const b of checked) {
      b.item.setAttribute('aria-checked', String(b.e.checked));
      if (b.e.checked) b.check.replaceChildren(icon('check', 14));
      else b.check.replaceChildren();
    }
  };
  const closeSub = () => {
    openSub?.el.remove();
    openSub?.item.setAttribute('aria-expanded', 'false');
    openSub = null;
  };
  const showSub = (item: HTMLElement, items: MenuItems, focus: boolean) => {
    if (openSub?.item === item) {
      if (focus) (openSub.el.querySelector('.menu-item:not(:disabled)') as HTMLElement | null)?.focus();
      return;
    }
    closeSub();
    const sub = h('div', { class: 'floating menu-sub' }, menuList(items, close));
    // Inside the menu, so a click in it is not a click outside.
    el.appendChild(sub);
    placeSubmenu(sub, item);
    item.setAttribute('aria-expanded', 'true');
    openSub = { item, el: sub };
    sub.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowLeft') {
        e.stopPropagation();
        closeSub();
        item.focus();
      }
    });
    if (focus) (sub.querySelector('.menu-item:not(:disabled)') as HTMLElement | null)?.focus();
  };
  // U8: access letters — one per entry, unique at this level; Alt + letter picks it here.
  const pickable = entries.filter((e): e is MenuEntry => e !== null && !('heading' in e));
  const keys = accessKeysOn() ? assignAccessKeys(pickable.map((e) => e.label)) : [];
  const letterAt = new Map<MenuEntry, AccessKey>(pickable.map((e, i) => [e, keys[i] ?? { at: null, letter: null }]));
  const byLetter = new Map<string, { entry: MenuEntry; item: HTMLElement | null }>();
  for (const e of pickable) {
    const k = letterAt.get(e)!;
    if (k.letter !== null && !byLetter.has(k.letter)) byLetter.set(k.letter, { entry: e, item: null });
  }
  for (const e of entries) {
    if (e === null) {
      el.appendChild(h('div', { class: 'menu-sep', role: 'separator' }));
      continue;
    }
    if ('heading' in e) {
      el.appendChild(h('div', { class: 'menu-label aux' }, e.heading));
      continue;
    }
    const sub = e.submenu;
    const checkSpan = e.checked !== undefined ? h('span', { class: 'check' }, e.checked ? icon('check', 14) : null) : null;
    const key = letterAt.get(e)!;
    const item = h(
      'button',
      {
        type: 'button',
        class: 'menu-item',
        role: e.checked === undefined ? 'menuitem' : 'menuitemradio',
        'aria-checked': e.checked === undefined ? undefined : String(e.checked),
        'aria-haspopup': sub ? 'menu' : undefined,
        'aria-expanded': sub ? 'false' : undefined,
        ...(key.letter !== null ? { 'aria-keyshortcuts': `Alt+${key.letter.toUpperCase()}` } : {}),
        disabled: e.disabled,
        'data-tip': e.note,
      },
      checkSpan ?? (e.icon ? icon(e.icon, 16) : null),
      h('span', null, ...underlinedLabel(e.label, key.at)),
      sub
        ? h('span', { class: 'menu-right' }, e.aux ? h('span', { class: 'aux' }, e.aux) : null, icon('chevronRight', 14))
        : e.kbd || e.disabled || e.aux
          ? h(
              'span',
              { class: 'menu-right' },
              e.aux ? h('span', { class: 'aux' }, e.aux) : null,
              e.disabled && e.note ? h('span', { class: 'aux' }, t('common.comingSoon')) : null,
              e.kbd ? h('kbd', null, e.kbd) : null,
            )
          : null,
    );
    const hit = key.letter !== null ? byLetter.get(key.letter) : undefined;
    if (hit) hit.item = item;
    // The row's trailing action: a sibling button (a button inside a button is not HTML), in a flex row.
    const action = !sub && e.action ? e.action : null;
    const actionBtn = action
      ? h(
          'button',
          { type: 'button', class: 'menu-action', 'aria-label': action.label, 'data-tip': action.label, disabled: e.disabled },
          icon(action.icon, 14),
        )
      : null;
    if (action && actionBtn) {
      actionBtn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        close();
        action.run();
      });
      actionBtn.addEventListener('keydown', (ev) => {
        if (ev.key === 'ArrowLeft') {
          ev.preventDefault();
          ev.stopPropagation();
          item.focus();
        }
      });
      item.addEventListener('keydown', (ev) => {
        if (ev.key === 'ArrowRight') {
          ev.preventDefault();
          actionBtn.focus();
        }
      });
    }
    if (sub) {
      item.addEventListener('click', (ev) => {
        ev.stopPropagation();
        showSub(item, sub, true);
      });
      item.addEventListener('mouseenter', () => showSub(item, sub, false));
      item.addEventListener('keydown', (ev) => {
        if (ev.key === 'ArrowRight') {
          ev.preventDefault();
          showSub(item, sub, true);
        }
      });
    } else {
      item.addEventListener('mouseenter', () => {
        // Hovering an item of this level closes the submenu of another one.
        if (openSub && !openSub.el.contains(item)) closeSub();
      });
      item.addEventListener('click', () => {
        if (e.keepOpen) {
          // A list of toggles (the composition guides): stay open, re-read every check.
          e.run?.();
          syncChecks();
          return;
        }
        close();
        e.run?.();
      });
    }
    el.appendChild(actionBtn ? h('div', { class: 'menu-row' }, item, actionBtn) : item);
    if (checkSpan) checked.push({ e, item, check: checkSpan });
  }
  // U8: Alt + letter picks the entry that underlines it. While a menu is open the menu owns the Alt keys
  // (Alt H does not Show all underneath); a submenu owns them while the focus is inside it. Only while the
  // setting is on: with it off, the Alt keys are the application's as before.
  el.addEventListener(
    'keydown',
    (ev) => {
      if (!accessKeysOn()) return;
      if (openSub && openSub.el.contains(ev.target as Node)) return;
      const letter = accessLetter(ev);
      if (letter === null) return;
      ev.preventDefault();
      ev.stopPropagation();
      const hit = byLetter.get(letter);
      if (!hit || !hit.item || hit.entry.disabled) return;
      const sub = hit.entry.submenu;
      if (sub) showSub(hit.item, sub, true);
      else {
        close();
        hit.entry.run?.();
      }
    },
    true,
  );
  // Up and down move between the items of this level.
  el.addEventListener('keydown', (ev) => {
    if (ev.key !== 'ArrowDown' && ev.key !== 'ArrowUp') return;
    // The items of this level: direct children, or inside a `.menu-row` (an item with a trailing action).
    const items = [...el.querySelectorAll<HTMLButtonElement>(':scope > .menu-item, :scope > .menu-row > .menu-item')].filter((c) => !c.disabled);
    const active = document.activeElement as HTMLElement | null;
    const current = active?.classList.contains('menu-action') ? (active.parentElement?.querySelector('.menu-item') as HTMLButtonElement | null) : (active as HTMLButtonElement | null);
    const i = current ? items.indexOf(current) : -1;
    if (i < 0) return;
    ev.preventDefault();
    ev.stopPropagation();
    items[(i + (ev.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length].focus();
  });
  return el;
}

/** Opens a menu of entries under an anchor. */
export function openMenu(anchor: HTMLElement, entries: MenuItems, align: 'start' | 'end' = 'start'): void {
  let close = () => {};
  const content = menuList(entries, () => close());
  close = openFloating(anchor, content, { align });
  (content.querySelector('.menu-item:not(:disabled)') as HTMLElement | null)?.focus();
}

/** Opens a menu at a point of the window (a right click on the viewport). */
export function openMenuAt(x: number, y: number, entries: MenuItems): void {
  const anchor = h('div', { style: `position:fixed;left:${x}px;top:${y - 6}px;width:0;height:0` });
  document.body.appendChild(anchor);
  let close = () => {};
  const content = menuList(entries, () => close());
  close = openFloating(anchor, content, { onClose: () => anchor.remove() });
  (content.querySelector('.menu-item:not(:disabled)') as HTMLElement | null)?.focus();
}

// --- Tooltip -----------------------------------------------------------------

let tooltipDelay = 450;
/** Settings ▸ Accessibility ▸ Tooltip delay. */
export function setTooltipDelay(ms: number): void {
  tooltipDelay = Math.max(0, ms);
}

/** Global tooltip for every [data-tip] element; [data-kbd] adds the shortcut. */
export function installTooltips(): () => void {
  let tip: HTMLElement | null = null;
  let timer = 0;
  let current: HTMLElement | null = null;
  const hide = () => {
    window.clearTimeout(timer);
    tip?.remove();
    tip = null;
    current = null;
  };
  const show = (el: HTMLElement) => {
    const text = el.getAttribute('data-tip');
    if (!text) return;
    const kbd = el.getAttribute('data-kbd');
    tip = h('div', { class: 'tooltip', role: 'tooltip' }, h('span', null, text), kbd ? h('kbd', null, kbd) : null);
    document.body.appendChild(tip);
    const r = el.getBoundingClientRect();
    const box = tip.getBoundingClientRect();
    const w = box.width;
    const hh = box.height;
    let left = r.left + r.width / 2 - w / 2;
    left = Math.max(6, Math.min(window.innerWidth - w - 6, left));
    let top = r.bottom + 6;
    if (top + hh > window.innerHeight - 6) top = r.top - hh - 6;
    placeAt(tip, left, top);
  };
  const over = (e: MouseEvent) => {
    // No tooltips under a dragged material: they would sit on what it is about to land on.
    if (document.body.classList.contains(DRAGGING_CLASS)) {
      hide();
      return;
    }
    const el = (e.target as HTMLElement | null)?.closest?.('[data-tip]') as HTMLElement | null;
    if (el === current) return;
    hide();
    if (!el) return;
    current = el;
    timer = window.setTimeout(() => current === el && show(el), tooltipDelay);
  };
  document.addEventListener('mouseover', over);
  document.addEventListener('pointerdown', hide, true);
  document.addEventListener('wheel', hide, { passive: true });
  return () => {
    hide();
    document.removeEventListener('mouseover', over);
    document.removeEventListener('pointerdown', hide, true);
    document.removeEventListener('wheel', hide);
  };
}
