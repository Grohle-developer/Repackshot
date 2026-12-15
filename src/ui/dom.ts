// Tiny DOM helpers: `h` builds elements, `icon` builds an inline SVG icon.

import { ICONS, type IconName } from './icons';

export type Child = Node | string | number | null | undefined | false | Child[];

export type Attrs = Record<string, unknown> & {
  class?: string;
  style?: Partial<CSSStyleDeclaration> | string;
};

function append(el: Node, child: Child): void {
  if (child === null || child === undefined || child === false) return;
  if (Array.isArray(child)) {
    for (const c of child) append(el, c);
    return;
  }
  el.appendChild(typeof child === 'string' || typeof child === 'number' ? document.createTextNode(String(child)) : child);
}

/** Creates an element: on* attributes become listeners, data-* and aria-* stay attributes. */
export function h<K extends keyof HTMLElementTagNameMap>(tag: K, attrs?: Attrs | null, ...children: Child[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      if (v === undefined || v === null || v === false) continue;
      if (k === 'class') el.className = String(v);
      else if (k === 'style') {
        if (typeof v === 'string') el.setAttribute('style', v);
        else Object.assign(el.style, v);
      } else if (k.startsWith('on') && typeof v === 'function') {
        el.addEventListener(k.slice(2).toLowerCase(), v as EventListener);
      } else if (k in el && !k.includes('-') && typeof v !== 'string') {
        (el as unknown as Record<string, unknown>)[k] = v;
      } else if (v === true) el.setAttribute(k, '');
      else el.setAttribute(k, String(v));
    }
  }
  // Our fields: no autofill suggestions, no spelling underline; images and links are not dragged out of the window
  // unless a component says so (the browser's own interface; ui/guards.ts).
  if ((tag === 'input' || tag === 'textarea') && el instanceof HTMLElement) {
    if (!el.hasAttribute('autocomplete')) el.setAttribute('autocomplete', 'off');
    if (!el.hasAttribute('spellcheck')) el.setAttribute('spellcheck', 'false');
  }
  if ((tag === 'img' || tag === 'a') && el instanceof HTMLElement && !el.hasAttribute('draggable')) el.setAttribute('draggable', 'false');
  for (const c of children) append(el, c);
  return el;
}

export function clear(el: Element): void {
  while (el.firstChild) el.removeChild(el.firstChild);
}

/** Replaces the children of `el`. */
export function setChildren(el: Element, ...children: Child[]): void {
  clear(el);
  for (const c of children) append(el, c);
}

const SVG_NS = 'http://www.w3.org/2000/svg';

/** Monochrome inline icon: 1.5 px stroke in currentColor, 16 px box by default. */
export function icon(name: IconName, size = 16, label?: string): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', String((1.5 * 24) / size));
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('class', 'icon');
  if (label) {
    svg.setAttribute('role', 'img');
    svg.setAttribute('aria-label', label);
  } else svg.setAttribute('aria-hidden', 'true');
  for (const d of ICONS[name]) {
    if (d.startsWith('c:')) {
      const [cx, cy, r, fill] = d.slice(2).split(',');
      const c = document.createElementNS(SVG_NS, 'circle');
      c.setAttribute('cx', cx);
      c.setAttribute('cy', cy);
      c.setAttribute('r', r);
      if (fill === 'f') c.setAttribute('fill', 'currentColor');
      svg.appendChild(c);
    } else {
      const p = document.createElementNS(SVG_NS, 'path');
      p.setAttribute('d', d);
      svg.appendChild(p);
    }
  }
  return svg;
}

/** Whether the event target is a text field (shortcuts must not fire there). */
export function isTyping(e: Event): boolean {
  const el = e.target as HTMLElement | null;
  if (!el) return false;
  if (el.isContentEditable) return true;
  if (el.getAttribute?.('role') === 'spinbutton') return true;
  if (el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) return true;
  if (el instanceof HTMLInputElement) return !['checkbox', 'radio', 'button', 'range', 'color'].includes(el.type);
  return false;
}

/**
 * The Android tablet app's saving (P9, packaging/android): a WebView has no downloads, so the app gives the page
 * `RepackshotAndroid`, which writes a file to Downloads/Repackshot in base64 pieces. Null in a browser and on the desktop.
 */
export interface AndroidSaver {
  begin(name: string, mime: string): number;
  append(id: number, base64: string): void;
  /** The name the file got (Android numbers a name that is taken). */
  finish(id: number): string;
  abort(id: number): void;
}

export function androidSaver(win: unknown = globalThis): AndroidSaver | null {
  const b = (win as { RepackshotAndroid?: Partial<AndroidSaver> } | null)?.RepackshotAndroid;
  return b && typeof b.begin === 'function' && typeof b.append === 'function' && typeof b.finish === 'function' ? (b as AndroidSaver) : null;
}

/** Bytes per piece sent to the app: a multiple of 3, so each piece is whole base64. */
const ANDROID_PIECE = 3 * 256 * 1024;

/** Writes a blob through the Android app; resolves with the name it got. */
export async function saveThroughAndroid(saver: AndroidSaver, blob: Blob, name: string): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const id = saver.begin(name, blob.type || 'application/octet-stream');
  try {
    for (let at = 0; at < bytes.length; at += ANDROID_PIECE) {
      const piece = bytes.subarray(at, Math.min(bytes.length, at + ANDROID_PIECE));
      let text = '';
      for (let i = 0; i < piece.length; i += 0x8000) text += String.fromCharCode(...piece.subarray(i, i + 0x8000));
      saver.append(id, btoa(text));
    }
    return saver.finish(id);
  } catch (err) {
    saver.abort(id);
    throw err;
  }
}

/** Downloads a blob under a file name (in the Android app, to its Downloads folder). */
export function downloadBlob(blob: Blob, name: string): void {
  const saver = androidSaver();
  if (saver) {
    // The app says where it went (or that it failed) itself.
    void saveThroughAndroid(saver, blob, name).catch((err: unknown) => console.error(`could not save ${name}: ${err instanceof Error ? err.message : String(err)}`));
    return;
  }
  const url = URL.createObjectURL(blob);
  const a = h('a', { href: url, download: name, style: 'display:none' });
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

/** Opens an address in a new tab of the browser through a temporary link (no window.open, no access to this page). */
export function openInNewTab(url: string): void {
  const a = h('a', { href: url, target: '_blank', rel: 'noopener noreferrer', style: 'display:none' });
  document.body.appendChild(a);
  a.click();
  a.remove();
}

/** Linear 0..1 colour channel to an sRGB hex string (for colour inputs). */
export function linearToHex(rgb: readonly number[]): string {
  const enc = (c: number) => {
    const v = Math.max(0, Math.min(1, c));
    const s = v <= 0.0031308 ? v * 12.92 : 1.055 * Math.pow(v, 1 / 2.4) - 0.055;
    return Math.round(s * 255)
      .toString(16)
      .padStart(2, '0');
  };
  return `#${enc(rgb[0])}${enc(rgb[1])}${enc(rgb[2])}`;
}

/** sRGB hex string to linear 0..1 channels. */
export function hexToLinear(hex: string): [number, number, number] {
  const n = parseInt(hex.replace('#', ''), 16);
  const dec = (v: number) => {
    const s = v / 255;
    return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  const r = dec((n >> 16) & 255);
  const g = dec((n >> 8) & 255);
  const b = dec(n & 255);
  const round = (x: number) => Math.round(x * 10000) / 10000;
  return [round(r), round(g), round(b)];
}

/**
 * The effective CSS zoom of an element (Settings ▸ Accessibility ▸ Interface size zooms the chrome). A
 * position written in `left` / `top` is multiplied by it, while pointer events and getBoundingClientRect are in
 * screen pixels: positions computed from those are divided by it (`placeAt`).
 */
export function cssZoom(el: Element): number {
  const z = (el as Element & { currentCSSZoom?: number }).currentCSSZoom;
  return typeof z === 'number' && z > 0 ? z : 1;
}

/**
 * A row of controls that scrolls sideways when it does not fit (no visible scrollbar): fades the edge it still scrolls
 * towards (`data-more` = `start`, `end` or `both`, read by `.scroll-hint` in components.css) and lets a mouse wheel move
 * it. `vertical` says whether the strip is a column just now (the viewport's toolbar standing on the left): it then
 * scrolls up and down, the fade is at the top and the bottom (`data-axis="y"`) and the wheel does its own work. Returns
 * what stops it.
 */
export function scrollHint(row: HTMLElement, vertical: () => boolean = () => false): () => void {
  row.classList.add('scroll-hint');
  const update = () => {
    const col = vertical();
    if (col) row.dataset.axis = 'y';
    else delete row.dataset.axis;
    const max = col ? row.scrollHeight - row.clientHeight : row.scrollWidth - row.clientWidth;
    const at = col ? row.scrollTop : row.scrollLeft;
    if (max <= 1) delete row.dataset.more;
    else row.dataset.more = at <= 1 ? 'end' : at >= max - 1 ? 'start' : 'both';
  };
  const wheel = (e: WheelEvent) => {
    if (vertical() || row.scrollWidth <= row.clientWidth || Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return;
    row.scrollLeft += e.deltaY;
    e.preventDefault();
  };
  row.addEventListener('scroll', update, { passive: true });
  row.addEventListener('wheel', wheel, { passive: false });
  const size = new ResizeObserver(update);
  size.observe(row);
  // Controls that come and go (a switch shown with a tool) change what there is to scroll to.
  const changes = new MutationObserver(update);
  changes.observe(row, { attributes: true, attributeFilter: ['style', 'hidden'], subtree: true, childList: true });
  return () => {
    row.removeEventListener('scroll', update);
    row.removeEventListener('wheel', wheel);
    size.disconnect();
    changes.disconnect();
  };
}

/** Puts a fixed element at a point of the screen (CSS pixels of the window), whatever the interface size. */
export function placeAt(el: HTMLElement, x: number, y: number): void {
  const z = cssZoom(el);
  el.style.left = `${x / z}px`;
  el.style.top = `${y / z}px`;
}
