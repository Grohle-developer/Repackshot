// Inspector ▸ Strands (UI.md §2.4, phase S8): hair, fur, grass or fuzz grown over this part, as parameters. A preset (short
// fur, grass, fuzz, brush bristles, long hair), how many (a density and a limit) and how far apart, how long and how varied,
// how thick and how much thinner at the tip, how they lie and which way they are combed, how wild, curled and clumped they are,
// how stiff, their colour and sheen, and a seed; under them, how many strands that makes. Every change is an action of the
// store (core/strands.ts), one undo step; the strands are not saved, they are worked out again from these numbers.

import type { NodeId } from '../../core/scene';
import { STRAND_DEFAULTS, STRAND_LIMIT, STRAND_RANGES, sanitizeStrands, type StrandSpec } from '../../core/strands';
import { STRAND_PRESETS } from '../../data/strands';
import { colorField, field, numberField, segmented, select } from '../components/controls';
import { section } from '../components/section';
import { h } from '../dom';
import * as cmd from '../strands';
import type { Ctx, Scope } from '../reactive';
import { formatNumber, getLang, lbl, t } from '../strings';

type NumericField = Exclude<{ [K in keyof StrandSpec]: StrandSpec[K] extends number ? K : never }[keyof StrandSpec], never>;

const PRESET_NONE = '';

export function strandsSection(ctx: Ctx, scope: Scope, id: NodeId): HTMLElement {
  const { store } = ctx;
  const spec = (): StrandSpec => store.get().scene.nodes[id]?.strands ?? { ...STRAND_DEFAULTS };
  const preset = select(
    [{ value: PRESET_NONE, label: t('strands.presetPick') }, ...STRAND_PRESETS.map((p) => ({ value: p.key, label: lbl(p.label) }))],
    PRESET_NONE,
    (v) => {
      if (v !== PRESET_NONE) cmd.applyStrandPreset(ctx, id, v);
      preset.set(PRESET_NONE);
    },
    t('strands.preset'),
  );
  preset.el.setAttribute('data-field', 'strands.preset');
  const facing = segmented(
    [
      { value: 'ALL', label: t('strands.facingAll') },
      { value: 'UP', label: t('strands.facingUp') },
    ],
    spec().facing,
    (v) => cmd.setStrands(ctx, id, { facing: v }),
    { full: true, ariaLabel: t('strands.facing') },
  );
  const color = colorField(spec().color, (rgb, g) => cmd.setStrands(ctx, id, { color: rgb }, g), t('strands.color'));
  color.el.setAttribute('data-field', 'strands.color');

  const numbers = new Map<NumericField, ReturnType<typeof numberField>>();
  const num = (key: NumericField, label: string, digits: number, unit = ''): HTMLElement => {
    const r = STRAND_RANGES[key];
    const c = numberField({ value: spec()[key], min: r.min, max: r.max, step: r.step, digits, unit, ariaLabel: label, onChange: (v, g) => cmd.setStrands(ctx, id, { [key]: v } as Partial<StrandSpec>, g) });
    c.el.setAttribute('data-field', `strands.${key}`);
    numbers.set(key, c);
    return field(label, c.el);
  };
  const rows = [
    num('density', t('strands.density'), 0),
    num('limit', t('strands.limit'), 0),
    num('minDistanceMm', t('strands.minDistance'), 2, 'mm'),
    num('lengthMm', t('strands.length'), 1, 'mm'),
    num('lengthVar', t('strands.lengthVar'), 2),
    num('radiusMm', t('strands.radius'), 3, 'mm'),
    num('taper', t('strands.taper'), 2),
    num('detail', t('strands.detail'), 0),
    num('lay', t('strands.lay'), 2),
    num('combDeg', t('strands.comb'), 0, '°'),
    num('messy', t('strands.messy'), 2),
    num('curl', t('strands.curl'), 1),
    num('curlRadius', t('strands.curlRadius'), 2),
    num('clump', t('strands.clump'), 2),
    num('clumpMm', t('strands.clumpSize'), 1, 'mm'),
    num('stiffness', t('strands.stiffness'), 2),
    num('shine', t('strands.shine'), 2),
    num('seed', t('strands.seed'), 0),
  ];
  const reseed = h('button', { type: 'button', class: 'btn', 'data-action': 'strands.reseed', 'data-tip': t('strands.reseedAux'), onclick: () => cmd.reseedStrands(ctx, id) }, t('strands.reseed'));
  const remove = h('button', { type: 'button', class: 'btn', 'data-action': 'strands.clear', onclick: () => cmd.clearStrands(ctx, id) }, t('strands.clear')) as HTMLButtonElement;
  const count = h('p', { class: 'note', style: 'margin:0', 'data-field': 'strands.count' });
  const note = h('p', { class: 'note', style: 'margin:0' }, t('strands.note', { limit: formatNumber(STRAND_LIMIT, getLang(), 0) }));

  scope.watch(
    (s) => s.scene.nodes[id]?.strands,
    () => {
      const node = store.get().scene.nodes[id];
      if (!node) return;
      const sp = sanitizeStrands(spec());
      facing.set(sp.facing);
      color.set(sp.color);
      for (const [key, c] of numbers) c.set(sp[key]);
      remove.style.display = node.strands ? '' : 'none';
      const counts = node.strands ? cmd.strandCounts(ctx, id) : null;
      const n = (v: number) => formatNumber(v, getLang(), 0);
      if (!node.strands) count.textContent = '';
      else if (!counts) count.textContent = t('strands.none');
      else if (counts.strands < counts.wanted) count.textContent = t('strands.countShort', { n: n(counts.strands), wanted: n(counts.wanted) });
      else count.textContent = t('strands.count', { n: n(counts.strands), segments: n(counts.segments) });
    },
    (a, b) => a === b,
  );

  const body = h('div', { class: 'stack', 'data-field': 'strands' }, field(t('strands.preset'), preset.el), field(t('strands.facing'), facing.el), ...rows.slice(0, 3), ...rows.slice(3), field(t('strands.color'), color.el), h('div', { class: 'row' }, reseed, remove), count, note);
  // A part with no strands yet has the section collapsed: it is the first thing a person adds, not a setting of every part.
  return section(ctx, 'strands', t('section.strands'), body, null, true);
}
