// Inspector ▸ Liquid (UI.md §2.4, phase S7): for a part Convert to liquid made, its preset (how it moves, and its look
// on its own material), its particle size (automatic from its volume, or its own), what the volume gives (an estimate,
// said as one) or what a run recorded (the engine's count), the part it came from, and the engine's word when the render
// engine in use cannot draw it inside its glass (bit 14, nested dielectrics). Every change is an action of the store.
//
// S7b: a source (a liquid that pours from the tip of a part) has a Source group before the particle size: its flow
// (L/min), the pressure at its mouth (kPa), where it goes, its cone and how long it runs; under them, what those
// numbers give by the simulator's own formulas (the speed it leaves at and the width of the jet), and the simulator's
// word when it cannot move particles of this size that fast.

import { autoSpacing, exitSpeedMm, hasLiquidSurfacer, jetRadiusMm, liquidSpacing, liquidVolume, presetOf, sanitizeEmitter, sourceSpacing, sourceVolume, speedLimitMm, surfaceOf, tensionOf, thicknessOf } from '../../core/liquid';
import type { NodeId } from '../../core/scene';
import type { ProjectState } from '../../core/store';
import {
  LIQUID_PRESETS,
  LIQUID_SPACING_LIMITS,
  LIQUID_SURFACE_LABELS,
  LIQUID_SURFACES,
  LIQUID_TARGET_PARTICLES,
  LIQUID_TENSION_LIMITS,
  LIQUID_THICKNESS_LIMITS,
  SOURCE_DIRECTION_LABELS,
  SOURCE_DIRECTIONS,
  SOURCE_LIMITS,
  SOURCE_TARGET_PARTICLES,
  type LiquidSurface,
  type SourceDirection,
} from '../../data/liquids';
import { field, numberField, select, toggle } from '../components/controls';
import { section } from '../components/section';
import { h } from '../dom';
import * as liquid from '../liquid';
import type { Ctx, Scope } from '../reactive';
import { formatNumber, getLang, lbl, t } from '../strings';

/** The recorded run of a liquid part (its last PHYSICS clip with a liquid track), if any. */
function recorded(s: ProjectState, id: NodeId) {
  const clips = s.animation.clips.filter((c) => c.move === 'PHYSICS' && c.liquid && c.liquid.node === id);
  return clips.length > 0 ? clips[clips.length - 1].liquid! : null;
}

export function liquidSection(ctx: Ctx, scope: Scope, ids: NodeId[]): HTMLElement {
  const { store } = ctx;
  const first = ids[0];
  const preset = select(
    LIQUID_PRESETS.map((p) => ({ value: p.key, label: lbl(p.label) })),
    presetOf(store.get().scene.nodes[first]).key,
    (v) => liquid.setLiquidPreset(ctx, ids, v),
    t('liquid.preset'),
  );
  preset.el.setAttribute('data-field', 'liquid.preset');
  const spacing = numberField({
    value: liquidSpacing(store.get(), first),
    min: LIQUID_SPACING_LIMITS.min,
    max: LIQUID_SPACING_LIMITS.max,
    step: 0.1,
    digits: 2,
    unit: 'mm',
    ariaLabel: t('liquid.spacing'),
    onChange: (v, g) => liquid.setLiquidSpacing(ctx, ids, v, g),
  });
  spacing.el.setAttribute('data-field', 'liquid.spacing');
  const auto = toggle(true, (on) => liquid.setLiquidSpacing(ctx, ids, on ? null : liquidSpacing(store.get(), first)), t('liquid.spacingAuto'));
  auto.el.setAttribute('data-field', 'liquid.spacingAuto');
  // S10: the surface, and how thick the liquid is and how much it beads (multiples of its preset's numbers).
  const node0 = () => store.get().scene.nodes[first];
  const surface = select(
    LIQUID_SURFACES.map((v) => ({ value: v, label: lbl(LIQUID_SURFACE_LABELS[v]) })),
    surfaceOf(node0()),
    (v) => liquid.setLiquidLook(ctx, ids, { surface: v as LiquidSurface }),
    t('liquid.surface'),
  );
  surface.el.setAttribute('data-field', 'liquid.surface');
  const thickness = numberField({
    value: thicknessOf(node0()),
    min: LIQUID_THICKNESS_LIMITS.min,
    max: LIQUID_THICKNESS_LIMITS.max,
    step: 0.1,
    digits: 2,
    unit: '×',
    ariaLabel: t('liquid.thickness'),
    onChange: (v, g) => liquid.setLiquidLook(ctx, ids, { thickness: v }, g),
  });
  thickness.el.setAttribute('data-field', 'liquid.thickness');
  const tension = numberField({
    value: tensionOf(node0()),
    min: LIQUID_TENSION_LIMITS.min,
    max: LIQUID_TENSION_LIMITS.max,
    step: 0.1,
    digits: 2,
    unit: '×',
    ariaLabel: t('liquid.tension'),
    onChange: (v, g) => liquid.setLiquidLook(ctx, ids, { tension: v }, g),
  });
  tension.el.setAttribute('data-field', 'liquid.tension');
  // S7b: the fields of a source (shown only for one).
  const emitterOf = () => sanitizeEmitter(store.get().scene.nodes[first]?.liquid?.emitter);
  const flow = numberField({
    value: emitterOf().flowLpm,
    min: SOURCE_LIMITS.flowLpm.min,
    max: SOURCE_LIMITS.flowLpm.max,
    step: 0.1,
    digits: 1,
    unit: 'L/min',
    ariaLabel: t('liquid.flow'),
    onChange: (v, g) => liquid.setSource(ctx, ids, { flowLpm: v }, g),
  });
  flow.el.setAttribute('data-field', 'liquid.flow');
  const pressure = numberField({
    value: emitterOf().pressureKpa,
    min: SOURCE_LIMITS.pressureKpa.min,
    max: SOURCE_LIMITS.pressureKpa.max,
    step: 0.05,
    digits: 2,
    unit: 'kPa',
    ariaLabel: t('liquid.pressure'),
    onChange: (v, g) => liquid.setSource(ctx, ids, { pressureKpa: v }, g),
  });
  pressure.el.setAttribute('data-field', 'liquid.pressure');
  const direction = select(
    SOURCE_DIRECTIONS.map((d) => ({ value: d, label: lbl(SOURCE_DIRECTION_LABELS[d]) })),
    emitterOf().direction,
    (v) => liquid.setSource(ctx, ids, { direction: v as SourceDirection }),
    t('liquid.direction'),
  );
  direction.el.setAttribute('data-field', 'liquid.direction');
  const spread = numberField({
    value: emitterOf().spreadDeg,
    min: SOURCE_LIMITS.spreadDeg.min,
    max: SOURCE_LIMITS.spreadDeg.max,
    step: 1,
    digits: 0,
    unit: '°',
    ariaLabel: t('liquid.spread'),
    onChange: (v, g) => liquid.setSource(ctx, ids, { spreadDeg: v }, g),
  });
  spread.el.setAttribute('data-field', 'liquid.spread');
  const seconds = numberField({
    value: emitterOf().seconds,
    min: SOURCE_LIMITS.seconds.min,
    max: SOURCE_LIMITS.seconds.max,
    step: 0.1,
    digits: 1,
    unit: 's',
    ariaLabel: t('liquid.seconds'),
    onChange: (v, g) => liquid.setSource(ctx, ids, { seconds: v }, g),
  });
  seconds.el.setAttribute('data-field', 'liquid.seconds');
  const jet = h('p', { class: 'note', style: 'margin:0', 'data-field': 'liquid.jet' });
  const jetLimit = h('div', { class: 'note', 'data-liquid': 'jet-limit' });
  const sourceGroup = h(
    'div',
    { class: 'stack', 'data-field': 'liquid.source' },
    field(t('liquid.flow'), flow.el),
    field(t('liquid.pressure'), pressure.el),
    field(t('liquid.direction'), direction.el),
    field(t('liquid.spread'), spread.el),
    field(t('liquid.seconds'), seconds.el),
    jet,
    jetLimit,
  );
  const note = h('p', { class: 'note', style: 'margin:0', 'data-field': 'liquid.note' });
  const motion = h('p', { class: 'note', style: 'margin:0', 'data-field': 'liquid.motion' });
  const count = h('p', { class: 'note', style: 'margin:0', 'data-field': 'liquid.count' });
  const from = h('p', { class: 'note', style: 'margin:0', 'data-field': 'liquid.from' });
  // The render engine's word: without bit 14 the liquid meets its glass as against air.
  const oldEngine = h('div', { class: 'note', 'data-liquid': 'old-engine' }, t('liquid.oldEngine'));
  const noSurface = h('div', { class: 'note', 'data-liquid': 'no-surface' }, t('liquid.noSurface'));

  scope.watch(
    (s, u) => [s.scene.nodes, s.animation.clips, u.engineInfo?.nested] as const,
    () => {
      const s = store.get();
      const node = s.scene.nodes[first];
      if (!node?.liquid) return;
      const p = presetOf(node);
      preset.set(p.key);
      surface.set(surfaceOf(node));
      thickness.set(thicknessOf(node));
      tension.set(tensionOf(node));
      const own = typeof node.liquid.spacingMm === 'number';
      const mm = liquidSpacing(s, first);
      spacing.set(mm);
      spacing.el.classList.toggle('is-disabled', !own);
      auto.set(!own);
      const e = node.liquid.emitter ? sanitizeEmitter(node.liquid.emitter) : null;
      const volume = e ? sourceVolume(e) : liquidVolume(s, first);
      auto.el.setAttribute(
        'data-tip',
        e
          ? t('liquid.sourceAutoTip', { n: formatNumber(SOURCE_TARGET_PARTICLES, getLang(), 0), mm: formatNumber(sourceSpacing(e, p.density), getLang(), 2) })
          : t('liquid.spacingAutoTip', { n: formatNumber(LIQUID_TARGET_PARTICLES, getLang(), 0), mm: formatNumber(autoSpacing(volume), getLang(), 2) }),
      );
      motion.textContent = t('liquid.viscosity', { v: formatNumber(p.viscosity * thicknessOf(node), getLang(), 1), d: formatNumber(p.density, getLang(), 0) });
      const track = recorded(s, first);
      const estimate = { n: formatNumber(Math.round(volume / (mm * mm * mm)), getLang(), 0), mm: formatNumber(mm, getLang(), 2), ml: formatNumber(volume / 1000, getLang(), 1) };
      count.textContent = track
        ? t('liquid.recorded', { frames: formatNumber(track.frames, getLang(), 0), n: formatNumber(track.particles, getLang(), 0) })
        : e
          ? t('liquid.sourceEstimate', { ...estimate, s: formatNumber(e.seconds, getLang(), 1) })
          : t('liquid.estimate', estimate);
      const source = node.liquid.source ? s.scene.nodes[node.liquid.source] : undefined;
      from.textContent = e ? (source ? t('liquid.fromSource', { name: source.name }) : t('liquid.sourceGone')) : source ? t('liquid.from', { name: source.name }) : '';
      from.style.display = e || source ? '' : 'none';
      // S7b: the source's fields, and what they give by the simulator's own formulas.
      sourceGroup.style.display = e ? '' : 'none';
      note.textContent = t(e ? 'liquid.sourceNote' : 'liquid.note');
      if (e) {
        flow.set(e.flowLpm);
        pressure.set(e.pressureKpa);
        direction.set(e.direction);
        spread.set(e.spreadDeg);
        seconds.set(e.seconds);
        const speed = exitSpeedMm(e.pressureKpa, p.density);
        jet.textContent = t('liquid.jet', { v: formatNumber(speed / 1000, getLang(), 2), d: formatNumber(2 * jetRadiusMm(e, p.density), getLang(), 1) });
        const limit = speedLimitMm(mm);
        jetLimit.textContent = t('liquid.jetLimit', { v: formatNumber(limit / 1000, getLang(), 2) });
        jetLimit.style.display = speed > limit ? '' : 'none';
      }
      oldEngine.style.display = ctx.ui.get().engineInfo?.nested === false ? '' : 'none';
      noSurface.style.display = track && !hasLiquidSurfacer() ? '' : 'none';
    },
    (a, b) => a[0] === b[0] && a[1] === b[1] && a[2] === b[2],
  );

  const body = h(
    'div',
    { class: 'stack', 'data-field': 'liquid' },
    field(t('liquid.preset'), preset.el),
    motion,
    field(t('liquid.thickness'), thickness.el),
    field(t('liquid.tension'), tension.el),
    field(t('liquid.surface'), surface.el),
    sourceGroup,
    field(t('liquid.spacing'), spacing.el),
    field(t('liquid.spacingAuto'), auto.el),
    count,
    from,
    note,
    oldEngine,
    noSurface,
  );
  return section(ctx, 'liquid', t('section.liquid'), body);
}
