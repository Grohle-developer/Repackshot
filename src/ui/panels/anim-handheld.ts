// The knobs of a HANDHELD clip in the animation's properties (phase N4): the preset it started from, the intensity, the
// frequency of the drift, the layers and the seed. Every edit is an action of the store (one undo entry per drag of a
// field); the shake itself is core/handheld.ts.

import { HANDHELD_MAX_HZ, HANDHELD_MAX_INTENSITY, HANDHELD_MAX_OCTAVES, HANDHELD_MIN_HZ, sanitizeHandheld } from '../../core/handheld';
import { HANDHELD_PRESETS } from '../../data/camera-moves';
import { defaultHandheld, editHandheld, setHandheldPreset } from '../camera-moves-commands';
import { field, numberField, select } from '../components/controls';
import { h } from '../dom';
import type { Ctx, Scope } from '../reactive';
import { lbl, t } from '../strings';

const CUSTOM = '__custom__';

export function handheldKnobs(ctx: Ctx, scope: Scope, id: string): HTMLElement[] {
  const { store } = ctx;
  const get = () => store.get().animation.clips.find((c) => c.id === id);
  const now = () => sanitizeHandheld(get()?.handheld) ?? defaultHandheld();
  const p0 = now();
  const edit = (patch: Parameters<typeof editHandheld>[2], g?: string) => editHandheld(ctx, id, patch, g);

  const preset = select(
    [...HANDHELD_PRESETS.map((p) => ({ value: p.key, label: lbl(p.name) })), { value: CUSTOM, label: t('moves.handheldCustom') }],
    p0.preset && HANDHELD_PRESETS.some((p) => p.key === p0.preset) ? p0.preset : CUSTOM,
    (v) => (v === CUSTOM ? edit({ preset: undefined }) : setHandheldPreset(ctx, id, v)),
    t('moves.handheldPreset'),
  );
  const intensity = numberField({ value: Math.round(p0.intensity * 100), min: 0, max: HANDHELD_MAX_INTENSITY * 100, step: 5, digits: 0, unit: '%', ariaLabel: t('moves.intensity'), onChange: (v, g) => edit({ intensity: v / 100 }, g) });
  const freq = numberField({ value: p0.frequencyHz, min: HANDHELD_MIN_HZ, max: HANDHELD_MAX_HZ, step: 0.1, digits: 2, unit: 'Hz', ariaLabel: t('moves.frequency'), onChange: (v, g) => edit({ frequencyHz: v }, g) });
  const layers = numberField({ value: p0.octaves, min: 1, max: HANDHELD_MAX_OCTAVES, step: 1, digits: 0, ariaLabel: t('moves.layers'), onChange: (v, g) => edit({ octaves: Math.round(v) }, g) });
  const seed = numberField({ value: p0.seed, min: 0, max: 99999, step: 1, digits: 0, ariaLabel: t('moves.seed'), onChange: (v, g) => edit({ seed: Math.round(v) }, g) });

  scope.watch(
    (s) => s.animation.clips.find((c) => c.id === id)?.handheld,
    (v) => {
      const p = sanitizeHandheld(v);
      if (!p) return;
      intensity.set(Math.round(p.intensity * 100));
      freq.set(p.frequencyHz);
      layers.set(p.octaves);
      seed.set(p.seed);
      preset.set(p.preset && HANDHELD_PRESETS.some((x) => x.key === p.preset) ? p.preset : CUSTOM);
    },
  );

  const rows = [
    h('p', { class: 'note', style: 'margin:0', 'data-field': 'moves.handheldNote' }, t('moves.handheldNote')),
    field(t('moves.handheldPreset'), preset.el),
    field(t('moves.intensity'), intensity.el),
    field(t('moves.frequency'), freq.el),
    field(t('moves.layers'), layers.el),
    field(t('moves.seed'), seed.el),
  ];
  rows[2].setAttribute('data-field', 'moves.intensity');
  return rows;
}
