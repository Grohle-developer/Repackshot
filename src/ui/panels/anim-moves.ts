// The camera moves library of the Animation workspace (phase N4, UI.md §2.5): a section of the animator with the moves of
// data/camera-moves.json (turntable, push-in, reveal, truck, pedestal, crane, orbits...), each with its icon, its name
// and the parameters it can be applied with (length, distance, angle, ramp), and the handheld shake with its presets.
// A card selects a move; Add puts its clips on the timeline at the playhead (one undo step). The clips are ordinary
// ones, so they are tuned afterwards in the properties like any other.

import { handheldPreset, CAMERA_MOVE_LIBRARY, HANDHELD_PRESETS, type CameraMove } from '../../data/camera-moves';
import { EASING_KINDS } from '../../data/animation';
import { HANDHELD_MAX_HZ, HANDHELD_MAX_INTENSITY, HANDHELD_MIN_HZ, handheldFromPreset, sanitizeHandheld, type HandheldParams } from '../../core/handheld';
import type { EasingKind } from '../../data/types';
import { applyCameraMove, applyHandheld, defaultHandheld, defaultMoveParams, MOVE_LIMITS, moveClips, moveHas, type MoveParams } from '../camera-moves-commands';
import { section } from '../components/section';
import { field, numberField, select } from '../components/controls';
import { h, icon } from '../dom';
import type { IconName } from '../icons';
import type { Ctx } from '../reactive';
import { lbl, t } from '../strings';

/** The icon of a move: the one of what it does first. */
function iconOf(move: CameraMove): IconName {
  const first = move.clips[0]?.move;
  switch (first) {
    case 'ORBIT':
      return 'orbit';
    case 'RISE':
      return 'arrowUp';
    case 'DOLLY':
      return 'zoom';
    case 'TRACK':
      return 'pan';
    case 'ZOOM':
      return 'zoom';
    case 'FOCUS':
      return 'focus';
    case 'EXPLODE':
      return 'explode';
    case 'SPIN':
      return 'spin';
    default:
      return 'camera';
  }
}

const EASE_OWN = '__own__';

/** The ramps a move can be applied with: the kinds the clips know (a custom one starts from the classic curve, edited in the properties). */
export const RAMP_OPTIONS: readonly EasingKind[] = EASING_KINDS.map((e) => e.key);

export function cameraMovesSection(ctx: Ctx): HTMLElement {
  let key = CAMERA_MOVE_LIBRARY[0].key;
  let params: MoveParams = defaultMoveParams(CAMERA_MOVE_LIBRARY[0]);
  let shake: HandheldParams = defaultHandheld();
  let shakeS = 6;
  const cur = (): CameraMove => CAMERA_MOVE_LIBRARY.find((m) => m.key === key) ?? CAMERA_MOVE_LIBRARY[0];

  // The cards.
  const cards = new Map<string, HTMLButtonElement>();
  const grid = h('div', { class: 'quick-grid moves-grid', 'data-guide': 'moves-grid' });
  for (const m of CAMERA_MOVE_LIBRARY) {
    const b = h(
      'button',
      {
        type: 'button',
        class: 'quick-move',
        'data-move': m.key,
        'aria-pressed': String(m.key === key),
        'data-tip': lbl(m.description),
        onclick: () => choose(m.key),
        ondblclick: () => apply(),
      },
      icon(iconOf(m), 18),
      h('span', { class: 'quick-move-name' }, lbl(m.name)),
    ) as HTMLButtonElement;
    cards.set(m.key, b);
    grid.append(b);
  }

  // The parameters of the selected move.
  const note = h('p', { class: 'note', style: 'margin:0', 'data-field': 'moves.note' });
  const duration = numberField({ value: params.durationS, min: MOVE_LIMITS.durationS.min, max: MOVE_LIMITS.durationS.max, step: 0.5, digits: 1, unit: 's', ariaLabel: t('moves.duration'), onChange: (v) => (params = { ...params, durationS: v }) });
  const distance = numberField({ value: params.distancePct, min: MOVE_LIMITS.pct.min, max: MOVE_LIMITS.pct.max, step: 5, digits: 0, unit: '%', ariaLabel: t('moves.distance'), onChange: (v) => (params = { ...params, distancePct: v }) });
  const angle = numberField({ value: params.anglePct, min: MOVE_LIMITS.pct.min, max: MOVE_LIMITS.pct.max, step: 5, digits: 0, unit: '%', ariaLabel: t('moves.angle'), onChange: (v) => (params = { ...params, anglePct: v }) });
  const ease = select(
    [{ value: EASE_OWN, label: t('moves.easeOwn') }, ...EASING_KINDS.map((e) => ({ value: e.key, label: lbl(e.label) }))],
    EASE_OWN,
    (v) => (params = { ...params, ease: v === EASE_OWN ? null : (v as EasingKind) }),
    t('moves.ease'),
  );
  const distanceRow = field(t('moves.distance'), distance.el);
  const angleRow = field(t('moves.angle'), angle.el);
  const easeRow = field(t('moves.ease'), ease.el);
  easeRow.setAttribute('data-tip', t('moves.easeTip'));
  const add = h('button', { type: 'button', class: 'btn btn-block', 'data-action': 'moves.add', onclick: () => apply() }, icon('plus', 14), t('moves.add')) as HTMLButtonElement;
  const params$ = h('div', { class: 'stack', 'data-guide': 'moves-params' }, note, field(t('moves.duration'), duration.el), distanceRow, angleRow, easeRow, add);

  function sync(): void {
    const m = cur();
    for (const [k, b] of cards) b.setAttribute('aria-pressed', String(k === key));
    const has = moveHas(m);
    distanceRow.style.display = has.distance ? '' : 'none';
    angleRow.style.display = has.angle ? '' : 'none';
    note.textContent = lbl(m.description);
    duration.set(params.durationS);
    distance.set(params.distancePct);
    angle.set(params.anglePct);
    ease.set(params.ease ?? EASE_OWN);
    add.disabled = moveClips(ctx.store.get(), key, params) === null;
  }
  function choose(k: string): void {
    // Choosing the card already chosen (the first click of a double click) keeps what was typed.
    if (k !== key) {
      key = k;
      params = defaultMoveParams(cur());
    }
    sync();
  }
  function apply(): void {
    applyCameraMove(ctx, key, params);
  }

  // The handheld shake.
  const presetOptions = HANDHELD_PRESETS.map((p) => ({ value: p.key, label: lbl(p.name) }));
  const preset = select(presetOptions, shake.preset ?? HANDHELD_PRESETS[0].key, (v) => {
    const next = handheldFromPreset(v, { intensity: shake.intensity });
    if (next) shake = next;
    freq.set(shake.frequencyHz);
    seed.set(shake.seed);
    presetNote.textContent = handheldPreset(v) ? lbl(handheldPreset(v)!.description) : '';
  }, t('moves.handheldPreset'));
  preset.set(shake.preset ?? HANDHELD_PRESETS[0].key);
  const presetNote = h('p', { class: 'note', style: 'margin:0' }, lbl(handheldPreset(shake.preset ?? '')?.description ?? { en: '', es: '' }));
  const intensity = numberField({ value: Math.round(shake.intensity * 100), min: 0, max: HANDHELD_MAX_INTENSITY * 100, step: 5, digits: 0, unit: '%', ariaLabel: t('moves.intensity'), onChange: (v) => (shake = sanitizeHandheld({ ...shake, intensity: v / 100 })!) });
  const freq = numberField({ value: shake.frequencyHz, min: HANDHELD_MIN_HZ, max: HANDHELD_MAX_HZ, step: 0.1, digits: 2, unit: 'Hz', ariaLabel: t('moves.frequency'), onChange: (v) => (shake = sanitizeHandheld({ ...shake, frequencyHz: v })!) });
  const seed = numberField({ value: shake.seed, min: 0, max: 99999, step: 1, digits: 0, ariaLabel: t('moves.seed'), onChange: (v) => (shake = sanitizeHandheld({ ...shake, seed: Math.round(v) })!) });
  const length = numberField({ value: shakeS, min: 0.5, max: 600, step: 0.5, digits: 1, unit: 's', ariaLabel: t('moves.duration'), onChange: (v) => (shakeS = v) });
  const addShake = h('button', { type: 'button', class: 'btn btn-block', 'data-action': 'moves.addHandheld', 'data-tip': t('moves.handheldTip'), onclick: () => applyHandheld(ctx, shake, shakeS) }, icon('plus', 14), t('moves.addHandheld'));
  const handheld = h(
    'div',
    { class: 'stack', 'data-guide': 'moves-handheld' },
    h('div', { class: 'field-label' }, t('moves.handheld')),
    field(t('moves.handheldPreset'), preset.el),
    presetNote,
    field(t('moves.intensity'), intensity.el),
    field(t('moves.frequency'), freq.el),
    field(t('moves.seed'), seed.el),
    field(t('moves.duration'), length.el),
    addShake,
  );

  sync();
  return section(ctx, 'camera-moves', t('moves.title'), h('div', { class: 'stack', 'data-moves': '' }, grid, params$, handheld), null, true);
}
