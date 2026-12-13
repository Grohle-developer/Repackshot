// Inspector ▸ Scatter (UI.md §2.4, phase S1): many copies of another part over this one, as parameters. The part it scatters
// (the source), a preset (pebbles, sprinkles, petals...), where (its surface or its volume), how many (a density and a
// limit), how far apart (a minimum distance: Poisson-disc), how big, how turned (toward the surface, tilted, spun), how high
// above it, and a seed; under them, how many copies that makes (the number the engine will draw). Every change is an action of
// the store (core/scatter.ts), one undo step; the copies are not saved, they are worked out again from these numbers.

import { allParts, type NodeId } from '../../core/scene';
import { SCATTER_DEFAULTS, SCATTER_LIMIT, SCATTER_RANGES, sanitizeScatter, type ScatterSpec } from '../../core/scatter';
import { SCATTER_PRESETS } from '../../data/scatter';
import { field, numberField, segmented, select } from '../components/controls';
import { section } from '../components/section';
import { h } from '../dom';
import * as cmd from '../scatter';
import type { Ctx, Scope } from '../reactive';
import { formatNumber, getLang, lbl, t } from '../strings';

type NumericField = Exclude<{ [K in keyof ScatterSpec]: ScatterSpec[K] extends number ? K : never }[keyof ScatterSpec], never>;

const NONE = '';
const PRESET_NONE = '';

export function scatterSection(ctx: Ctx, scope: Scope, id: NodeId): HTMLElement {
  const { store } = ctx;
  const spec = (): ScatterSpec => store.get().scene.nodes[id]?.scatter ?? { ...SCATTER_DEFAULTS };
  const source = select([{ value: NONE, label: t('scatter.noSource') }], NONE, (v) => cmd.setScatter(ctx, id, { source: v === NONE ? null : v }), t('scatter.source'));
  source.el.setAttribute('data-field', 'scatter.source');
  const preset = select(
    [{ value: PRESET_NONE, label: t('scatter.presetPick') }, ...SCATTER_PRESETS.map((p) => ({ value: p.key, label: lbl(p.label) }))],
    PRESET_NONE,
    (v) => {
      if (v !== PRESET_NONE) cmd.applyScatterPreset(ctx, id, v);
      preset.set(PRESET_NONE);
    },
    t('scatter.preset'),
  );
  preset.el.setAttribute('data-field', 'scatter.preset');
  const mode = segmented(
    [
      { value: 'SURFACE', label: t('scatter.surface') },
      { value: 'VOLUME', label: t('scatter.volume') },
    ],
    spec().mode,
    (v) => cmd.setScatter(ctx, id, { mode: v }),
    { full: true, ariaLabel: t('scatter.mode') },
  );
  const facing = segmented(
    [
      { value: 'UP', label: t('scatter.facingUp') },
      { value: 'ALL', label: t('scatter.facingAll') },
    ],
    spec().facing,
    (v) => cmd.setScatter(ctx, id, { facing: v }),
    { full: true, ariaLabel: t('scatter.facing') },
  );
  const facingRow = field(t('scatter.facing'), facing.el);

  const numbers = new Map<NumericField, ReturnType<typeof numberField>>();
  const num = (key: NumericField, label: string, digits: number, unit = '', step: number = SCATTER_RANGES[key].step): HTMLElement => {
    const r = SCATTER_RANGES[key];
    const c = numberField({ value: spec()[key], min: r.min, max: r.max, step, digits, unit, ariaLabel: label, onChange: (v, g) => cmd.setScatter(ctx, id, { [key]: v } as Partial<ScatterSpec>, g) });
    c.el.setAttribute('data-field', `scatter.${key}`);
    numbers.set(key, c);
    return field(label, c.el);
  };
  const densityRow = num('density', t('scatter.density'), 2);
  const limitRow = num('limit', t('scatter.limit'), 0);
  const distanceRow = num('minDistanceMm', t('scatter.minDistance'), 1, 'mm');
  const scaleMinRow = num('scaleMin', t('scatter.scaleMin'), 2, '×');
  const scaleMaxRow = num('scaleMax', t('scatter.scaleMax'), 2, '×');
  const stretchRow = num('stretch', t('scatter.stretch'), 2);
  const alignRow = num('align', t('scatter.align'), 2);
  const tiltRow = num('tiltDeg', t('scatter.tilt'), 0, '°');
  const spinRow = num('spinDeg', t('scatter.spin'), 0, '°');
  const offsetRow = num('offsetMm', t('scatter.offset'), 2, 'mm');
  const jitterRow = num('jitterMm', t('scatter.jitter'), 2, 'mm');
  const seedRow = num('seed', t('scatter.seed'), 0);
  const reseed = h('button', { type: 'button', class: 'btn', 'data-action': 'scatter.reseed', 'data-tip': t('scatter.reseedAux'), onclick: () => cmd.reseed(ctx, id) }, t('scatter.reseed'));
  const remove = h('button', { type: 'button', class: 'btn', 'data-action': 'scatter.clear', onclick: () => cmd.clearScatter(ctx, id) }, t('scatter.clear')) as HTMLButtonElement;
  const count = h('p', { class: 'note', style: 'margin:0', 'data-field': 'scatter.count' });
  const note = h('p', { class: 'note', style: 'margin:0' }, t('scatter.note', { limit: formatNumber(SCATTER_LIMIT, getLang(), 0) }));

  const optionsOf = (): { value: string; label: string }[] => {
    const s = store.get();
    return [{ value: NONE, label: t('scatter.noSource') }, ...allParts(s).filter((p) => p !== id && s.scene.nodes[p]?.mesh).map((p) => ({ value: p, label: s.scene.nodes[p].name }))];
  };
  let listed = '';
  scope.watch(
    (s) => [s.scene.nodes, s.scene.roots] as const,
    () => {
      const s = store.get();
      const node = s.scene.nodes[id];
      if (!node) return;
      const sp = sanitizeScatter(spec());
      // The parts it may scatter, rebuilt only when the list of them changes.
      const options = optionsOf();
      const key = options.map((o) => `${o.value}:${o.label}`).join('|');
      if (key !== listed) {
        listed = key;
        const el = source.el as HTMLSelectElement;
        el.replaceChildren(...options.map((o) => h('option', { value: o.value }, o.label)));
      }
      source.set(sp.source !== null && s.scene.nodes[sp.source] ? sp.source : NONE);
      mode.set(sp.mode);
      facing.set(sp.facing);
      facingRow.style.display = sp.mode === 'SURFACE' ? '' : 'none';
      for (const [key2, c] of numbers) c.set(sp[key2]);
      alignRow.style.display = sp.mode === 'SURFACE' ? '' : 'none';
      offsetRow.style.display = sp.mode === 'SURFACE' ? '' : 'none';
      jitterRow.style.display = sp.mode === 'SURFACE' ? '' : 'none';
      (remove as HTMLElement).style.display = node.scatter ? '' : 'none';
      const counts = cmd.scatterCounts(ctx, id);
      if (!node.scatter || !sp.source) count.textContent = t('scatter.pickSource');
      else if (!counts) count.textContent = t('scatter.noCopies');
      else if (counts.copies < counts.wanted) count.textContent = t('scatter.countShort', { n: formatNumber(counts.copies, getLang(), 0), wanted: formatNumber(counts.wanted, getLang(), 0) });
      else count.textContent = t('scatter.count', { n: formatNumber(counts.copies, getLang(), 0) });
    },
    (a, b) => a[0] === b[0] && a[1] === b[1],
  );

  const body = h(
    'div',
    { class: 'stack', 'data-field': 'scatter' },
    field(t('scatter.source'), source.el),
    field(t('scatter.preset'), preset.el),
    field(t('scatter.mode'), mode.el),
    facingRow,
    densityRow,
    limitRow,
    distanceRow,
    scaleMinRow,
    scaleMaxRow,
    stretchRow,
    alignRow,
    tiltRow,
    spinRow,
    offsetRow,
    jitterRow,
    seedRow,
    h('div', { class: 'row' }, reseed, remove),
    count,
    note,
  );
  // A part with no scatter yet has the section collapsed: it is the first thing a person adds, not a setting of every part.
  return section(ctx, 'scatter', t('section.scatter'), body, null, true);
}
