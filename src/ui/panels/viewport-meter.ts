// False colour and the light meter on the viewport (phase L9). Interface DOM over the canvas, like the composition guides
// and the render region: the render, a capture and an export never contain it, and nothing here is in the project.
//
//   * The legend of the exposure zones (core/zones.ts), shown while false colour is on. Its frame is the overlay's, achromatic
//     like the rest of the chrome; the swatches are the palette itself, which is content shown over the render.
//   * The light meter: while it is on, a click on the viewport reads a spot and a drag reads an area of the Full view's
//     linear image (ports `readLuminance`), shown in a small chip with its mark. The reading is kept up to date while the
//     image refines, and is never a project change.

import { formatStops, legend, zoneName, type AreaReading, type LightReading } from '../../core/zones';
import { toggleFalseColour, toggleLightMeter } from '../commands';
import { h } from '../dom';
import type { Ctx, Scope } from '../reactive';
import { kbdFor } from '../shortcuts';
import { formatNumber, getLang, t } from '../strings';

/** The two toggles of the view bar: false colour and the light meter. */
export function meterButtons(ctx: Ctx, scope: Scope): HTMLElement[] {
  const zones = h('button', { type: 'button', class: 'ov-text-btn', 'data-zones': '', 'data-tip': t('viewport.zonesAux'), 'data-kbd': kbdFor('falseColour'), onclick: () => toggleFalseColour(ctx) }, t('viewport.zones'));
  const meter = h('button', { type: 'button', class: 'ov-text-btn', 'data-light-meter': '', 'data-tip': t('viewport.meterAux'), 'data-kbd': kbdFor('lightMeter'), onclick: () => toggleLightMeter(ctx) }, t('viewport.meter'));
  scope.watch((_s, u) => u.falseColour, (on) => zones.setAttribute('aria-pressed', String(on)));
  scope.watch((_s, u) => u.meterTool, (on) => meter.setAttribute('aria-pressed', String(on)));
  return [zones, meter];
}

/** A luminance as text: three significant digits, in the language's number format. */
function lum(v: number): string {
  if (v === 0) return '0';
  return formatNumber(Number(v.toPrecision(3)), getLang(), v < 0.01 ? 4 : v < 1 ? 3 : 2);
}

const stopsText = (r: LightReading) => formatStops(r.stops);

function zoneText(r: LightReading): string {
  const flag = r.flag === 'CLIPPED' ? ` (${t('zones.clipped')})` : r.flag === 'CRUSHED' ? ` (${t('zones.crushed')})` : '';
  return `${t('meter.zone', { zone: zoneName(r.zoneIndex) })}${flag}`;
}

/** The chip's text for a reading: a spot says what it read, an area its average and its range. */
export function chipLines(kind: 'SPOT' | 'AREA', area: AreaReading, size: { w: number; h: number }): string[] {
  const m = area.mean;
  if (kind === 'SPOT') return [`${t('meter.spot')} · ${t('meter.ev', { stops: stopsText(m) })} · ${zoneText(m)} · ${t('meter.luminance', { value: lum(m.luminance) })}`];
  const head = `${t('meter.area', { w: size.w, h: size.h })} · ${t('meter.average')} ${t('meter.ev', { stops: stopsText(m) })} · ${zoneText(m)} · ${t('meter.luminance', { value: lum(m.luminance) })}`;
  const range =
    area.rangeStops === null
      ? t('meter.rangeBlack', { hi: formatStops(area.max.stops) })
      : t('meter.range', { stops: area.rangeStops.toFixed(1), lo: formatStops(area.min.stops), hi: formatStops(area.max.stops) });
  return [head, range];
}

/** The layer over the viewport: the legend, the meter's pointer layer, its mark and its chip. */
export function viewportMeter(ctx: Ctx, scope: Scope): HTMLElement {
  const { ui, services } = ctx;
  const port = services.viewport;

  // The legend (dark to light, like the zones), its note and, in the Fast view, a line saying nothing is painted.
  const rows = legend()
    .reverse()
    .map((e) =>
      h(
        'div',
        { class: 'zl-row', 'data-zone': e.label },
        h('span', { class: 'zl-swatch', style: `background:rgb(${e.colour[0]},${e.colour[1]},${e.colour[2]})` }),
        h('span', { class: 'zl-label tabular' }, e.label),
        h('span', { class: 'zl-flag' }, e.flag === 'CLIPPED' ? t('zones.clipped') : e.flag === 'CRUSHED' ? t('zones.crushed') : e.label === 'V' ? t('zones.middle') : ''),
      ),
    );
  const fastNote = h('div', { class: 'zl-note zl-fast', style: 'display:none' }, t('zones.fast'));
  const legendEl = h('div', { class: 'ov zl', 'data-zones-legend': '', role: 'group', 'aria-label': t('zones.title'), style: 'display:none' }, h('div', { class: 'zl-title' }, t('zones.title')), ...rows, h('div', { class: 'zl-note' }, t('zones.note')), fastNote);
  scope.watch((_s, u) => u.falseColour, (on) => (legendEl.style.display = on ? '' : 'none'));

  // The meter: a layer that takes the pointer only while the meter is on.
  const mark = h('div', { class: 'lm-mark', style: 'display:none' });
  const chipText = h('div', { class: 'lm-lines tabular' });
  const clear = h('button', { type: 'button', class: 'vp-region-btn', onclick: () => setMark(null) }, t('meter.clear'));
  const chip = h('div', { class: 'ov lm-chip', 'data-meter-chip': '', role: 'status', 'data-tip': t('meter.tip'), style: 'display:none' }, chipText, clear);
  const layer = h('div', { class: 'lm-layer', 'data-meter-layer': '' }, mark);
  let at: { kind: 'SPOT' | 'AREA'; x0: number; y0: number; x1: number; y1: number } | null = null;
  let reading: string[] = [];

  const rectOf = (e: PointerEvent): { x: number; y: number } => {
    const r = port?.canvas.getBoundingClientRect() ?? layer.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };
  const read = (): void => {
    if (!at || !port?.readLuminance) return;
    const rect = at.kind === 'SPOT' ? { x: at.x0, y: at.y0 } : { x0: at.x0, y0: at.y0, x1: at.x1, y1: at.y1 };
    const got = port.readLuminance(rect);
    reading = got ? chipLines(at.kind, got.area, { w: Math.round(at.x1 - at.x0), h: Math.round(at.y1 - at.y0) }) : [t('meter.none')];
    chipText.replaceChildren(...reading.map((line) => h('div', null, line)));
  };
  const paintMark = (): void => {
    if (!at) {
      mark.style.display = 'none';
      chip.style.display = 'none';
      return;
    }
    const canvas = port?.canvas.getBoundingClientRect();
    const own = layer.getBoundingClientRect();
    const dx = canvas ? canvas.left - own.left : 0;
    const dy = canvas ? canvas.top - own.top : 0;
    mark.className = `lm-mark ${at.kind === 'SPOT' ? 'is-spot' : 'is-area'}`;
    mark.style.display = '';
    if (at.kind === 'SPOT') Object.assign(mark.style, { left: `${at.x0 + dx - 8}px`, top: `${at.y0 + dy - 8}px`, width: '16px', height: '16px' });
    else Object.assign(mark.style, { left: `${Math.min(at.x0, at.x1) + dx}px`, top: `${Math.min(at.y0, at.y1) + dy}px`, width: `${Math.abs(at.x1 - at.x0)}px`, height: `${Math.abs(at.y1 - at.y0)}px` });
    chip.style.display = '';
  };
  function setMark(next: typeof at): void {
    at = next;
    paintMark();
    if (at) read();
  }

  // Click: a spot. Drag: an area (a few pixels of travel make it a drag).
  let down: { x: number; y: number; id: number } | null = null;
  layer.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || !ui.get().meterTool) return;
    const p = rectOf(e);
    down = { ...p, id: e.pointerId };
    layer.setPointerCapture(e.pointerId);
    setMark({ kind: 'SPOT', x0: p.x, y0: p.y, x1: p.x, y1: p.y });
    e.preventDefault();
    e.stopPropagation();
  });
  layer.addEventListener('pointermove', (e) => {
    if (!down) return;
    const p = rectOf(e);
    if (Math.hypot(p.x - down.x, p.y - down.y) < 5) return;
    setMark({ kind: 'AREA', x0: Math.min(down.x, p.x), y0: Math.min(down.y, p.y), x1: Math.max(down.x, p.x), y1: Math.max(down.y, p.y) });
  });
  const end = (e: PointerEvent): void => {
    if (!down) return;
    layer.releasePointerCapture?.(e.pointerId);
    down = null;
  };
  layer.addEventListener('pointerup', end);
  layer.addEventListener('pointercancel', end);
  chip.addEventListener('pointerdown', (e) => e.stopPropagation());

  scope.watch(
    (_s, u) => u.meterTool,
    (on) => {
      layer.style.pointerEvents = on ? 'auto' : 'none';
      layer.classList.toggle('is-on', on);
      if (!on) setMark(null);
    },
  );
  // Escape puts the meter away.
  const onKey = (e: KeyboardEvent): void => {
    if (e.key === 'Escape' && at) {
      setMark(null);
      e.stopPropagation();
    }
  };
  window.addEventListener('keydown', onKey, true);
  scope.onDispose(() => window.removeEventListener('keydown', onKey, true));

  // The image refines and the exposure moves: the reading follows, at most four times a second.
  let last = 0;
  const off = port?.onFrame(() => {
    const now = performance.now();
    fastNote.style.display = ui.get().falseColour && port.kind !== 'pathtracer' ? '' : 'none';
    if (!at || now - last < 250) return;
    last = now;
    read();
  });
  if (off) scope.onDispose(off);

  return h('div', { class: 'lm-host', 'aria-hidden': 'false' }, legendEl, layer, chip);
}
