// W1: the pin editor of the Environment section: the pins painted on the environment, each with its controls, a small unrolled
// preview of the environment where they can be dragged, and Place highlight (a click on the product puts the pin where the
// environment is reflected there). Every change is an `env/set` of the store (core/env-pins.ts has the edits), so every change
// is undone like any other.

import type { EnvPin } from '../../data/environments';
import { DOME_FLOOR, DOME_HORIZON, DOME_ZENITH } from '../../data/environment';
import { bakePins, rampMap, type EnvMap } from '../../core/env-recipes';
import { MAX_ENV_PINS, PIN_LIMITS, pinsOf, type PinShape } from '../../core/env-pins';
import { pinOutline, pinToUv, uvToPin } from '../../core/env-pins-map';
import { getImage } from '../../core/images';
import { skyImage, SKY_HEIGHT, SKY_WIDTH } from '../../core/sky';
import type { EnvironmentState } from '../../core/store';
import * as cmd from '../commands';
import { field, slider, toggle, type NumberControl } from '../components/controls';
import { h, icon } from '../dom';
import { dynamic, type Ctx, type Scope } from '../reactive';
import { t, type StringKey } from '../strings';

const MAP_WIDTH = 256;
const MAP_HEIGHT = 128;
/** A marker is grabbed within this many CSS pixels of its centre. */
const GRAB_PX = 9;

/** The shapes the editor offers, with their words. */
const SHAPES: readonly { shape: PinShape; label: StringKey }[] = [
  { shape: 'D', label: 'env.pin.shape.D' },
  { shape: 'R', label: 'env.pin.shape.R' },
  { shape: 'S', label: 'env.pin.shape.S' },
];

/** The environment without its pins, as a small float panorama (what the preview draws pins over). */
function previewBase(env: EnvironmentState): EnvMap {
  const hdri = env.kind === 'HDRI' && env.hdri ? getImage(env.hdri.id) : undefined;
  const nearest = (src: EnvMap): EnvMap => {
    const rgb = new Float32Array(3 * MAP_WIDTH * MAP_HEIGHT);
    for (let y = 0; y < MAP_HEIGHT; y++) {
      const sy = Math.min(src.height - 1, Math.floor((y * src.height) / MAP_HEIGHT));
      for (let x = 0; x < MAP_WIDTH; x++) {
        const sx = Math.min(src.width - 1, Math.floor((x * src.width) / MAP_WIDTH));
        for (let k = 0; k < 3; k++) rgb[3 * (y * MAP_WIDTH + x) + k] = src.rgb[3 * (sy * src.width + sx) + k];
      }
    }
    return { width: MAP_WIDTH, height: MAP_HEIGHT, rgb };
  };
  if (hdri?.linear) return nearest({ width: hdri.previewWidth ?? hdri.width, height: hdri.previewHeight ?? hdri.height, rgb: hdri.linear });
  if (env.kind === 'SKY') {
    // The sun does not matter to where the pins are: the sky as the preview shows it, its sun by the environment's own.
    const sun = (env.skySun.el * Math.PI) / 180;
    const rgb = skyImage({ model: env.skyModel, sunAzimuthDeg: env.skySun.az, sunElevationDeg: (sun * 180) / Math.PI, turbidity: env.skyTurbidity, floor: DOME_FLOOR, horizon: DOME_HORIZON, zenith: DOME_ZENITH, strength: 1 });
    return nearest({ width: SKY_WIDTH, height: SKY_HEIGHT, rgb });
  }
  return rampMap(MAP_WIDTH, MAP_HEIGHT, DOME_FLOOR, DOME_HORIZON, DOME_ZENITH, env.kind === 'FLAT' ? env.color : undefined);
}

/** A linear value to display: a soft shoulder and the sRGB curve (the editor shows where the light is, not an exposure). */
function display(v: number): number {
  const x = Math.max(0, v) / (1 + Math.max(0, v));
  const c = x <= 0.0031308 ? 12.92 * x : 1.055 * x ** (1 / 2.4) - 0.055;
  return Math.round(255 * Math.min(1, Math.max(0, c)));
}

/** The unrolled environment with its pins, a canvas whose markers can be dragged. */
function pinMap(ctx: Ctx, scope: Scope, selected: { index: number }, onSelect: (i: number) => void): HTMLCanvasElement {
  const canvas = h('canvas', {
    class: 'pin-map',
    width: MAP_WIDTH * 2,
    height: MAP_HEIGHT * 2,
    tabindex: '0',
    role: 'img',
    'aria-label': t('env.pins.previewLabel'),
    'data-tip': t('env.pins.preview'),
    'data-pin-map': '',
  }) as HTMLCanvasElement;
  const g = canvas.getContext('2d')!;
  let baseKey = '';
  let base: EnvMap | null = null;
  const draw = () => {
    const env = ctx.store.get().environment;
    const key = `${env.kind}|${env.hdri?.id ?? ''}|${env.skyModel}|${env.skyTurbidity}|${env.skySun.az},${env.skySun.el}|${env.color.join(',')}`;
    if (key !== baseKey || !base) {
      baseKey = key;
      base = previewBase(env);
    }
    const lit = bakePins(base, pinsOf(env), MAP_WIDTH);
    const img = g.createImageData(lit.width, lit.height);
    for (let i = 0; i < lit.width * lit.height; i++) {
      img.data[4 * i] = display(lit.rgb[3 * i]);
      img.data[4 * i + 1] = display(lit.rgb[3 * i + 1]);
      img.data[4 * i + 2] = display(lit.rgb[3 * i + 2]);
      img.data[4 * i + 3] = 255;
    }
    const tmp = document.createElement('canvas');
    tmp.width = lit.width;
    tmp.height = lit.height;
    tmp.getContext('2d')!.putImageData(img, 0, 0);
    g.imageSmoothingEnabled = true;
    g.drawImage(tmp, 0, 0, canvas.width, canvas.height);
    const px = (u: number, v: number): [number, number] => [u * canvas.width, v * canvas.height];
    pinsOf(env).forEach((p, i) => {
      const on = i === selected.index;
      // The outline in a white line over a black one, so that it reads on any panorama.
      for (const [width, ink] of [[on ? 4 : 3, 'rgba(0,0,0,0.85)'], [on ? 2 : 1, p.off ? 'rgba(255,255,255,0.45)' : '#fff']] as const) {
        g.lineWidth = width;
        g.strokeStyle = ink;
        for (const piece of pinOutline(p)) {
          g.beginPath();
          piece.forEach(([u, v], k) => (k === 0 ? g.moveTo(...px(u, v)) : g.lineTo(...px(u, v))));
          g.stroke();
        }
      }
      const [cx, cy] = px(...pinToUv(p));
      g.fillStyle = '#000';
      g.beginPath();
      g.arc(cx, cy, on ? 8 : 6, 0, 2 * Math.PI);
      g.fill();
      g.fillStyle = '#fff';
      g.beginPath();
      g.arc(cx, cy, on ? 6 : 4, 0, 2 * Math.PI);
      g.fill();
      g.fillStyle = '#000';
      g.font = `bold ${on ? 11 : 10}px sans-serif`;
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.fillText(String(i + 1), cx, cy + 0.5);
    });
  };
  let queued = false;
  const redraw = () => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => {
      queued = false;
      draw();
    });
  };
  scope.watch((s) => s.environment, redraw);
  // The selection is the block's own: it asks for a redraw by this event.
  canvas.addEventListener('pin-redraw', redraw);
  draw();

  // Dragging a marker: azimuth and elevation, one undo step for the drag.
  let drag: { pointer: number; index: number; gesture: string } | null = null;
  const at = (e: PointerEvent): { u: number; v: number; scaleX: number } => {
    const r = canvas.getBoundingClientRect();
    return { u: (e.clientX - r.left) / r.width, v: (e.clientY - r.top) / r.height, scaleX: r.width };
  };
  canvas.addEventListener('pointerdown', (e) => {
    const pins = pinsOf(ctx.store.get().environment);
    const { u, v, scaleX } = at(e);
    const r = canvas.getBoundingClientRect();
    let best = -1;
    let bestD = GRAB_PX;
    pins.forEach((p, i) => {
      const [pu, pv] = pinToUv(p);
      // The seam: the nearer of the two images of the marker.
      const du = Math.min(Math.abs(pu - u), 1 - Math.abs(pu - u)) * scaleX;
      const dv = Math.abs(pv - v) * r.height;
      const d = Math.hypot(du, dv);
      if (d < bestD) {
        best = i;
        bestD = d;
      }
    });
    if (best < 0) return;
    e.preventDefault();
    canvas.setPointerCapture(e.pointerId);
    onSelect(best);
    drag = { pointer: e.pointerId, index: best, gesture: `pin-drag-${best}-${Date.now()}` };
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!drag || e.pointerId !== drag.pointer) return;
    const { u, v } = at(e);
    const a = uvToPin(Math.min(1, Math.max(0, u)), Math.min(1, Math.max(0, v)));
    cmd.moveEnvPin(ctx, drag.index, a.az, a.el, drag.gesture);
  });
  const end = (e: PointerEvent) => {
    if (drag && e.pointerId === drag.pointer) drag = null;
  };
  canvas.addEventListener('pointerup', end);
  canvas.addEventListener('pointercancel', end);
  // Arrow keys move the selected pin: a degree, ten with Shift.
  canvas.addEventListener('keydown', (e) => {
    const p = pinsOf(ctx.store.get().environment)[selected.index];
    const step = e.shiftKey ? 10 : 1;
    const move: Record<string, [number, number]> = { ArrowLeft: [step, 0], ArrowRight: [-step, 0], ArrowUp: [0, step], ArrowDown: [0, -step] };
    const m = move[e.key];
    if (!p || !m) return;
    e.preventDefault();
    cmd.moveEnvPin(ctx, selected.index, p.az + m[0], p.el + m[1], `pin-key-${selected.index}`);
  });
  return canvas;
}

/** One pin's controls. `sync` brings them to the pin's values without a change. */
function pinRow(ctx: Ctx, scope: Scope, index: number, shape: PinShape, onSelect: (i: number) => void): HTMLElement {
  const edit = (patch: Partial<EnvPin>, what: StringKey, g?: string) => cmd.editEnvPin(ctx, index, patch, what, g);
  const p0 = pinsOf(ctx.store.get().environment)[index];
  const num = (label: StringKey, key: keyof EnvPin, min: number, max: number, step: number, unit?: string, digits?: number): NumberControl =>
    slider({ value: Number(p0?.[key] ?? min), min, max, step, ...(unit ? { unit } : {}), ...(digits !== undefined ? { digits } : {}), ariaLabel: t(label), onChange: (v, g) => edit({ [key]: v } as Partial<EnvPin>, label, g) });
  const az = num('env.pin.az', 'az', -180, 180, 1, '°');
  const el = num('env.pin.el', 'el', PIN_LIMITS.el.min, PIN_LIMITS.el.max, 1, '°');
  const stops = num('env.pin.stops', 'stops', PIN_LIMITS.stops.min, PIN_LIMITS.stops.max, 0.1, undefined, 1);
  const k = num('env.pin.k', 'k', PIN_LIMITS.k.min, PIN_LIMITS.k.max, 50, 'K', 0);
  const feather = num('env.pin.feather', 'feather', 0, 1, 0.01);
  const r = shape === 'D' ? num('env.pin.r', 'r', PIN_LIMITS.r.min, PIN_LIMITS.r.max, 0.5, '°', 1) : null;
  const w = shape !== 'D' ? num('env.pin.w', 'w', PIN_LIMITS.size.min, PIN_LIMITS.size.max, 1, '°', 0) : null;
  const hh = shape !== 'D' ? num('env.pin.h', 'h', PIN_LIMITS.size.min, PIN_LIMITS.size.max, 1, '°', 0) : null;
  const on = toggle(!p0?.off, (v) => edit({ off: v ? undefined : true }, 'env.pin.on'), t('env.pin.on'));
  const place = h('button', { type: 'button', class: 'btn', 'data-pin-place': String(index), 'data-tip': t('env.pin.place.aux'), onclick: () => cmd.pickPinHighlight(ctx, index) }, icon('reflect', 14), t('env.pin.place')) as HTMLButtonElement;
  const remove = h('button', { type: 'button', class: 'btn', 'data-pin-remove': String(index), 'aria-label': t('env.pin.remove'), 'data-tip': t('env.pin.remove'), onclick: () => cmd.removeEnvPin(ctx, index) }, icon('trash', 14));
  const title = h('button', { type: 'button', class: 'pin-title', onclick: () => onSelect(index) }, t('env.pin.name', { n: index + 1, shape: t(SHAPES.find((s) => s.shape === shape)!.label) }));
  const row = h(
    'div',
    { class: 'stack pin-row', 'data-pin': String(index) },
    h('div', { class: 'row', style: 'justify-content:space-between;align-items:center;gap:6px' }, title, on.el),
    field(t('env.pin.az'), az.el),
    field(t('env.pin.el'), el.el),
    field(t('env.pin.stops'), stops.el),
    field(t('env.pin.k'), k.el),
    ...(r ? [field(t('env.pin.r'), r.el)] : []),
    ...(w && hh ? [field(t('env.pin.w'), w.el), field(t('env.pin.h'), hh.el)] : []),
    field(t('env.pin.feather'), feather.el),
    h('div', { class: 'row', style: 'gap:6px' }, place, remove),
  );
  scope.watch(
    (s) => pinsOf(s.environment)[index],
    (p) => {
      if (!p) return;
      az.set(p.az);
      el.set(p.el);
      stops.set(p.stops);
      k.set(p.k);
      feather.set(p.feather);
      r?.set(p.r ?? PIN_LIMITS.r.min);
      w?.set(p.w ?? PIN_LIMITS.size.min);
      hh?.set(p.h ?? PIN_LIMITS.size.min);
      on.set(!p.off);
    },
  );
  scope.watch(
    (_s, u) => u.pickMode?.kind === 'highlight' && u.pickMode.pin === index,
    (armed) => place.setAttribute('aria-pressed', String(armed)),
  );
  return row;
}

/** The Environment section's pins: the preview, the buttons that add one and one row of controls for each. */
export function pinsBlock(ctx: Ctx, scope: Scope): HTMLElement {
  const selected = { index: 0 };
  let map: HTMLCanvasElement;
  let list: HTMLElement;
  const activate = () => {
    for (const row of list?.querySelectorAll<HTMLElement>('[data-pin]') ?? []) row.classList.toggle('is-active', Number(row.dataset.pin) === selected.index);
    map?.dispatchEvent(new Event('pin-redraw'));
  };
  const onSelect = (i: number) => {
    selected.index = i;
    activate();
  };
  const add = SHAPES.map(({ shape, label }) =>
    h('button', { type: 'button', class: 'btn', 'data-pin-add': shape, onclick: () => cmd.addEnvPin(ctx, shape) }, icon('plus', 14), t(label)),
  );
  const empty = h('p', { class: 'note', style: 'margin:0' }, t('env.pins.none'));
  map = pinMap(ctx, scope, selected, onSelect);
  list = dynamic(
    scope,
    (s) => pinsOf(s.environment).map((p) => p.shape).join(''),
    (inner, shapes) => {
      const rows = [...shapes].map((shape, i) => pinRow(ctx, inner, i, shape as PinShape, onSelect));
      queueMicrotask(activate);
      return h('div', { class: 'stack' }, ...rows);
    },
    undefined,
    'div',
    'stack',
  );
  const sync = () => {
    const n = pinsOf(ctx.store.get().environment).length;
    empty.style.display = n === 0 ? '' : 'none';
    map.style.display = n === 0 ? 'none' : '';
    for (const b of add) (b as HTMLButtonElement).disabled = n >= MAX_ENV_PINS;
    if (selected.index >= n) selected.index = Math.max(0, n - 1);
    activate();
  };
  scope.watch((s) => pinsOf(s.environment).length, sync);
  return h(
    'div',
    { class: 'stack', 'data-env-pins': '' },
    h('div', { class: 'field-label', 'data-tip': t('env.pins.note') }, t('env.pins')),
    h('p', { class: 'note', style: 'margin:0' }, t('env.pins.note')),
    h('div', { class: 'row', style: 'gap:6px;flex-wrap:wrap' }, ...add),
    empty,
    map,
    list,
  );
}
