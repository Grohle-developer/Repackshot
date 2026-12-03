// The joint of a HINGE, SLIDE or SCREW clip in the animation's properties (phase WS2, UI.md §2.5): where its line is on
// the part and which way it goes. The axis is one of the world's (X right, Y depth, Z up); the place is one of nine
// across it, drawn as the part's box seen along the axis (its four edges, the middles of its faces, its centre): a
// lid's hinge is a click on the edge it is on, and the viewport draws the line and the swing as it is placed. A slide
// has no place (it only has a direction); a screw also has how far it travels.

import { JOINT_AXES, sanitizeJoint, type JointAxis, type JointSide } from '../../core/joints';
import * as animator from '../animator';
import { field, lengthField, segmented } from '../components/controls';
import { h, icon } from '../dom';
import type { Ctx, Scope } from '../reactive';
import { t } from '../strings';

const SIDES: readonly JointSide[] = [-1, 0, 1];
const SIGN: Record<string, string> = { '-1': '−', '0': '·', '1': '+' };

export function jointKnobs(ctx: Ctx, scope: Scope, id: string): HTMLElement[] {
  const { store } = ctx;
  const get = () => store.get().animation.clips.find((c) => c.id === id);
  const c0 = get();
  if (!c0) return [];
  const rows: HTMLElement[] = [];

  const axis = segmented<JointAxis>(
    JOINT_AXES.map((a) => ({ value: a, label: a })),
    animator.jointAnchorOf(c0)?.axis ?? null,
    (a) => animator.setJointAxis(ctx, id, a),
    { ariaLabel: t('joint.axis') },
  );
  axis.el.setAttribute('data-tip', t('joint.axisTip'));
  axis.el.setAttribute('data-field', 'joint.axis');
  rows.push(field(t('joint.axis'), axis.el));

  // The nine places, as the part's box seen along the axis: columns along the first axis across, rows up the second.
  const cells = new Map<string, HTMLButtonElement>();
  const grid = h('div', { class: 'joint-grid', role: 'group', 'aria-label': t('joint.place'), 'data-field': 'joint.place' });
  for (const v of [...SIDES].reverse()) {
    for (const u of SIDES) {
      const cell = h('button', { type: 'button', class: 'joint-cell', 'aria-pressed': 'false', 'data-u': u, 'data-v': v, onclick: () => animator.setJointPlace(ctx, id, u, v) }, h('span', { class: 'joint-dot', 'aria-hidden': 'true' })) as HTMLButtonElement;
      cells.set(`${u},${v}`, cell);
      grid.append(cell);
    }
  }
  const across = h('span', { class: 'aux joint-across' });
  const place = c0.move === 'SLIDE' ? null : field(t(c0.move === 'HINGE' ? 'joint.hinge' : 'joint.place'), h('div', { class: 'joint-place' }, grid, across));
  if (place) {
    place.setAttribute('data-tip', t(c0.move === 'HINGE' ? 'joint.hingeTip' : 'joint.placeTip'));
    rows.push(place);
  }

  const flip = h('button', { type: 'button', class: 'btn', 'data-action': 'joint.flip', 'data-tip': t('joint.flipTip'), onclick: () => animator.flipJointDirection(ctx, id) }, icon('refresh', 14), t(c0.move === 'HINGE' ? 'joint.flipHinge' : 'joint.flip'));
  rows.push(field(t('joint.direction'), flip));

  let travel: ReturnType<typeof lengthField> | null = null;
  if (c0.move === 'SCREW') {
    travel = lengthField({ value: sanitizeJoint(c0.joint)?.travel ?? 0, step: 1, ariaLabel: t('joint.travel'), onChange: (v, g) => animator.setJointTravel(ctx, id, v, g) });
    const row = field(t('joint.travel'), travel.el);
    row.setAttribute('data-tip', t('joint.travelTip'));
    row.setAttribute('data-field', 'joint.travel');
    rows.push(row);
  }
  const free = h('p', { class: 'note', style: 'margin:0', 'data-field': 'joint.free' }, t('joint.free'));
  rows.push(free);

  scope.watch(
    (s) => s.animation.clips.find((c) => c.id === id)?.joint,
    () => {
      const c = get();
      if (!c) return;
      const a = animator.jointAnchorOf(c);
      axis.set(a?.axis ?? null);
      for (const [key, cell] of cells) {
        const on = !!a && key === `${a.u},${a.v}`;
        cell.setAttribute('aria-pressed', String(on));
        const [u, v] = key.split(',');
        const [ua, va] = animator.placeAxes(a?.axis ?? 'X');
        cell.setAttribute('aria-label', t('joint.cell', { a: ua, u: SIGN[u], b: va, v: SIGN[v] }));
      }
      const [ua, va] = animator.placeAxes(a?.axis ?? 'X');
      across.textContent = t('joint.across', { a: ua, b: va });
      travel?.set(sanitizeJoint(c.joint)?.travel ?? 0);
      // A line that was not placed with these controls (typed, or from a file): they say so until one is pressed.
      free.style.display = a ? 'none' : '';
    },
  );
  return rows;
}
