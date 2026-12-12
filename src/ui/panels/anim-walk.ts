// The knobs of a WALK clip in the animation's properties (phase N3, UI.md §2.5): the eye height (standing, seated or free),
// the speed (which sets the clip's duration, and follows it), where the camera looks (forward, towards a part or a point,
// or by the path's points) and the simulated steps (cadence, vertical and lateral sway, nod). The path itself is edited in
// the viewport, where its points are dragged. Every edit is an action of the store (one undo entry per drag of a field).

import { resolveWalk, walkCruise, walkDurationFor, walkedLength, WALK_EYE_MAX_MM, WALK_EYE_MIN_MM, WALK_EYE_SEATED_MM, WALK_EYE_STANDING_MM, type WalkGaze, type WalkParams } from '../../core/camera-walk';
import { selectedNodes } from '../../core/scene';
import { field, lengthField, numberField, segmented, select, toggle } from '../components/controls';
import { h } from '../dom';
import { dyn } from '../names';
import type { Ctx, Scope } from '../reactive';
import { L, formatNumber, getLang, t } from '../strings';

const GAZES: readonly WalkGaze[] = ['FORWARD', 'TARGET', 'POINTS'];
const POINT = '__point__';

export function walkKnobs(ctx: Ctx, scope: Scope, id: string): HTMLElement[] {
  const { store } = ctx;
  const get = () => store.get().animation.clips.find((c) => c.id === id);
  const walkNow = () => resolveWalk(get()?.walk);
  const w0 = walkNow();
  if (!w0) return [h('p', { class: 'note', style: 'margin:0', 'data-field': 'walk.empty' }, t('walk.empty'))];
  const setW = (patch: Partial<WalkParams>, g?: string) => store.dispatch({ type: 'anim/setWalk', id, patch, gesture: g, label: L('undo.editWalk') });
  const rows: HTMLElement[] = [];

  // The path: how many points, how long. Its points are dragged in the viewport.
  const info = h('p', { class: 'note', style: 'margin:0', 'data-field': 'walk.path' });
  rows.push(info, h('p', { class: 'note', style: 'margin:0' }, t('walk.dragNote')));

  // Eye height.
  const eyeKind = (mm: number) => (mm === WALK_EYE_STANDING_MM ? 'STANDING' : mm === WALK_EYE_SEATED_MM ? 'SEATED' : null);
  const preset = segmented(
    [
      { value: 'STANDING', label: t('walk.eye.STANDING') },
      { value: 'SEATED', label: t('walk.eye.SEATED') },
    ] as const,
    eyeKind(w0.eyeMm),
    (k) => setW({ eyeMm: k === 'STANDING' ? WALK_EYE_STANDING_MM : WALK_EYE_SEATED_MM }),
    { full: true, ariaLabel: t('walk.eye') },
  );
  const eye = lengthField({ value: w0.eyeMm, min: WALK_EYE_MIN_MM, max: WALK_EYE_MAX_MM, step: 10, ariaLabel: t('walk.eye'), onChange: (v, g) => setW({ eyeMm: v }, g) });
  const eyeRow = field(t('walk.eye'), h('div', { class: 'stack', style: 'gap:6px' }, preset.el, eye.el));
  eyeRow.setAttribute('data-field', 'walk.eye');
  rows.push(eyeRow);

  // Speed: the cruising speed over the curve. Typing it sets the clip's duration; the duration sets it.
  const speed = numberField({
    value: walkCruise(w0, get()!.duration) / 1000,
    min: 0.1,
    max: 10,
    step: 0.1,
    digits: 2,
    unit: 'm/s',
    ariaLabel: t('walk.speed'),
    onChange: (v, g) => {
      const w = walkNow();
      if (w && v > 0) store.dispatch({ type: 'anim/setClip', id, patch: { duration: walkDurationFor(walkedLength(w), v * 1000, w.easeS) }, gesture: g, label: L('undo.editWalk') });
    },
  });
  const speedRow = field(t('walk.speed'), speed.el);
  speedRow.setAttribute('data-tip', t('walk.speedTip'));
  speedRow.setAttribute('data-field', 'walk.speed');
  rows.push(speedRow);

  // The gaze.
  const gaze = segmented(
    GAZES.map((g) => ({ value: g, label: t(dyn(`walk.gaze.${g}`)), title: t(dyn(`walk.gazeTip.${g}`)) })),
    w0.gaze,
    (g) => {
      // Towards a target needs one: the selected part, or the first node of the scene.
      const s = store.get();
      const sel = selectedNodes(s)[0] ?? s.scene.roots[0];
      setW(g === 'TARGET' && !walkNow()?.target && sel ? { gaze: g, target: { kind: 'NODE', id: sel } } : { gaze: g });
    },
    { full: true, ariaLabel: t('walk.gaze') },
  );
  const gazeRow = field(t('walk.gaze'), gaze.el);
  gazeRow.setAttribute('data-field', 'walk.gaze');
  rows.push(gazeRow);

  let pointFields: ReturnType<typeof lengthField>[] = [];
  if (w0.gaze === 'TARGET') {
    const s0 = store.get();
    const nodes = Object.values(s0.scene.nodes).filter((n) => n.kind === 'PART' || n.kind === 'GROUP' || n.kind === 'MODEL');
    const opts = [...nodes.map((n) => ({ value: n.id, label: n.name })), { value: POINT, label: t('walk.target.point') }];
    const cur = w0.target?.kind === 'NODE' ? w0.target.id : w0.target?.kind === 'POINT' ? POINT : (nodes[0]?.id ?? POINT);
    const sel = select(opts, cur, (v) => setW({ target: v === POINT ? { kind: 'POINT', point: [0, 0, 0] } : { kind: 'NODE', id: v } }), t('walk.target'));
    rows.push(field(t('walk.target'), sel.el));
    if (w0.target?.kind === 'POINT') {
      const pt = w0.target.point;
      pointFields = ([0, 1, 2] as const).map((k) =>
        lengthField({ value: pt[k], step: 1, label: 'XYZ'[k], ariaLabel: `${t('walk.target')} ${'XYZ'[k]}`, onChange: (v, g) => {
          const cur2 = walkNow()?.target;
          const p: [number, number, number] = cur2?.kind === 'POINT' ? [...cur2.point] : [0, 0, 0];
          p[k] = v;
          setW({ target: { kind: 'POINT', point: p } }, g);
        } }),
      );
      rows.push(field(t('walk.target.point'), h('div', { class: 'field-row3' }, ...pointFields.map((f) => f.el))));
    }
  }

  // The steps.
  const steps = toggle(w0.steps, (v) => setW({ steps: v }), t('walk.steps'));
  steps.el.setAttribute('data-tip', t('walk.stepsTip'));
  steps.el.setAttribute('data-field', 'walk.steps');
  rows.push(field(t('walk.steps'), steps.el));
  const stepFields: { set: (v: number) => void; read: (w: NonNullable<ReturnType<typeof walkNow>>) => number }[] = [];
  if (w0.steps) {
    const knob = (key: string, unit: string, value: number, step: number, min: number, max: number, patch: (v: number) => Partial<WalkParams>, read: (w: NonNullable<ReturnType<typeof walkNow>>) => number) => {
      const f = numberField({ value, min, max, step, digits: 2, unit, ariaLabel: t(dyn(key)), onChange: (v, g) => setW(patch(v), g) });
      const row = field(t(dyn(key)), f.el);
      row.setAttribute('data-field', key);
      rows.push(row);
      stepFields.push({ set: f.set, read });
    };
    knob('walk.cadence', 'steps/s', w0.cadence, 0.1, 0.5, 4, (v) => ({ cadence: v }), (w) => w.cadence);
    knob('walk.bob', 'mm', w0.bobMm, 1, 0, 100, (v) => ({ bobMm: v }), (w) => w.bobMm);
    knob('walk.sway', 'mm', w0.swayMm, 1, 0, 100, (v) => ({ swayMm: v }), (w) => w.swayMm);
    knob('walk.tilt', '°', w0.tiltDeg, 0.1, 0, 5, (v) => ({ tiltDeg: v }), (w) => w.tiltDeg);
  }

  scope.watch(
    (s) => s.animation.clips.find((c) => c.id === id),
    (c) => {
      const w = resolveWalk(c?.walk);
      if (!c || !w) return;
      info.textContent = t('walk.pathInfo', { n: String(w.points.length), m: formatNumber(Math.round(walkedLength(w) / 100) / 10, getLang()) });
      preset.set(eyeKind(w.eyeMm));
      eye.set(w.eyeMm);
      speed.set(walkCruise(w, c.duration) / 1000);
      steps.set(w.steps);
      stepFields.forEach((f) => f.set(f.read(w)));
      if (w.target?.kind === 'POINT') pointFields.forEach((f, k) => f.set((w.target as { point: number[] }).point[k]));
    },
  );
  return rows;
}
