// The Focus stacking of a camera (phase O5, UI.md §5.1 "Camera"), under its Focus: the switch, and with it on what it is
// for, the range (the product, or two distances typed or clicked), the shots (Automatic or by hand) with the line that says
// how many, why and how sharp they come out, how they are merged, and whether the shots are kept too. Every edit is an
// undoable action of the camera it is given (ui/stack-commands.ts).

import { activeCamera, type CameraId, type CameraState } from '../../core/camera';
import { clampShots, focusStackOf, isStackPlan, MAX_STACK_SHOTS, MIN_STACK_SHOTS, shotName, STACK_MERGES, STACK_RANGES, stackEndDistance, type FocusStack } from '../../core/focus-stack';
import { playheadPose } from '../../core/animation';
import { formatExtension } from '../../core/render';
import { field, lengthField, numberField, segmented, toggle } from '../components/controls';
import { h, icon } from '../dom';
import { dyn } from '../names';
import { dynamic, type Ctx, type Scope } from '../reactive';
import { armStackPick, setStack, shownStackPlan, stackByHand, stackPlanText } from '../stack-commands';
import { t } from '../strings';

export function stackRows(ctx: Ctx, scope: Scope, camId: () => CameraId): HTMLElement {
  const { store } = ctx;
  const current = (): CameraState => store.get().camera.cameras[camId()] ?? activeCamera(store.get());
  const on = toggle(focusStackOf(current()).on, (v) => setStack(ctx, camId(), { on: v }, 'camera.stack'), t('camera.stack'));
  on.el.setAttribute('data-focus-stack', '');
  scope.watch(
    (s) => focusStackOf(s.camera.cameras[camId()] ?? activeCamera(s)).on,
    (v) => on.set(v),
  );
  // The rows under the switch are drawn again only when their shape changes: a drag of a distance goes on in its field.
  const shape = (f: FocusStack) => `${f.on}|${f.range}|${f.shots === null}|${f.merge}|${f.keepShots}`;
  const body = dynamic(
    scope,
    (s) => shape(focusStackOf(s.camera.cameras[camId()] ?? activeCamera(s))),
    (inner) => (focusStackOf(current()).on ? openRows(ctx, inner, camId, current) : null),
  );
  return h('div', { class: 'stack', 'data-stack': '' }, field(t('camera.stack'), on.el), body);
}

function openRows(ctx: Ctx, scope: Scope, camId: () => CameraId, current: () => CameraState): HTMLElement {
  const { store } = ctx;
  const f0 = focusStackOf(current());
  const rows: HTMLElement[] = [h('div', { class: 'note' }, t('camera.stackWhat'))];

  const range = segmented(
    STACK_RANGES.map((r) => ({ value: r, label: t(dyn(`camera.stackRange.${r}`)), title: t(dyn(`camera.stackRangeTip.${r}`)) })),
    f0.range,
    (r) => (r === 'MANUAL' ? stackByHand(ctx, camId()) : setStack(ctx, camId(), { range: 'AUTO' }, 'camera.stackRange')),
    { full: true, ariaLabel: t('camera.stackRange') },
  );
  rows.push(field(t('camera.stackRange'), range.el));

  if (f0.range === 'MANUAL') {
    // A distance typed here lets its point go.
    const end = (key: 'near' | 'far', label: 'camera.stackNear' | 'camera.stackFar') => {
      const value = () => stackEndDistance(store.get(), current(), focusStackOf(current())[key], playheadPose(store.get()));
      const ctl = lengthField({ value: value(), min: 1, max: 1e6, step: 1, digits: 1, ariaLabel: t(label), onChange: (v, g) => setStack(ctx, camId(), { [key]: { distance: v, point: null } }, label, g) });
      ctl.el.setAttribute('data-stack-end', key);
      scope.watch(
        (s) => [s.camera.cameras[camId()], s.scene.nodes, s.animation] as const,
        () => ctl.set(value()),
        (a, b) => a.every((x, i) => x === b[i]),
      );
      return field(t(label), ctl.el);
    };
    rows.push(end('near', 'camera.stackNear'), end('far', 'camera.stackFar'));
    const pick = h('button', { type: 'button', class: 'btn', 'data-tip': t('camera.stackPickTip'), 'data-stack-pick': '', onclick: () => armStackPick(ctx, camId()) }, icon('focus', 14), t('camera.stackPick'));
    scope.watch((_s, u) => u.pickMode?.kind === 'stack' && u.pickMode.camera === camId(), (armed) => pick.setAttribute('aria-pressed', String(armed)));
    rows.push(pick);
    const follows = h('div', { class: 'note', 'data-stack-follows': '' });
    scope.watch(
      (s) => {
        const f = focusStackOf(s.camera.cameras[camId()] ?? activeCamera(s));
        const name = (e: FocusStack['near']) => (e.point ? (s.scene.nodes[e.point.node]?.name ?? '') : t('camera.stackTyped'));
        return f.near.point || f.far.point ? t('camera.stackFollows', { near: name(f.near), far: name(f.far) }) : '';
      },
      (text) => {
        follows.textContent = text;
        follows.style.display = text ? '' : 'none';
      },
    );
    rows.push(follows);
  }

  const count = segmented(
    [
      { value: 'AUTO' as const, label: t('camera.stackCount.AUTO') },
      { value: 'MANUAL' as const, label: t('camera.stackCount.MANUAL') },
    ],
    f0.shots === null ? 'AUTO' : 'MANUAL',
    (v) => {
      // By hand starts from what Automatic takes.
      const st = store.get();
      const plan = shownStackPlan(st, current(), st.render.width, st.render.height, true);
      setStack(ctx, camId(), { shots: v === 'AUTO' ? null : clampShots(isStackPlan(plan) ? plan.distances.length : 10) }, 'camera.stackCount');
    },
    { full: true, ariaLabel: t('camera.stackCount') },
  );
  rows.push(field(t('camera.stackCount'), count.el));
  if (f0.shots !== null) {
    const n = numberField({ value: f0.shots, min: MIN_STACK_SHOTS, max: MAX_STACK_SHOTS, step: 1, ariaLabel: t('camera.stackCount'), onChange: (v, g) => setStack(ctx, camId(), { shots: clampShots(v) }, 'camera.stackCount', g) });
    n.el.setAttribute('data-stack-shots', '');
    scope.watch(
      (s) => focusStackOf(s.camera.cameras[camId()] ?? activeCamera(s)).shots,
      (v) => v !== null && n.set(v),
    );
    rows.push(field(t('camera.stackCount.MANUAL'), n.el));
  }

  // How many, why, how sharp.
  const plan = h('div', { class: 'note', role: 'status', 'data-stack-plan': '' });
  scope.watch(
    (s) => [s.camera.cameras[camId()], s.scene.nodes, s.animation, s.render.width, s.render.height] as const,
    () => {
      const s = store.get();
      const cam = current();
      const p = shownStackPlan(s, cam, s.render.width, s.render.height);
      plan.textContent = stackPlanText(cam, p, Math.max(s.render.width, s.render.height));
      plan.dataset.shots = isStackPlan(p) ? String(p.distances.length) : '0';
    },
    (a, b) => a.every((x, i) => x === b[i]),
  );
  rows.push(plan);

  const merge = segmented(
    STACK_MERGES.map((m) => ({ value: m, label: t(dyn(`camera.stackMerge.${m}`)) })),
    f0.merge,
    (m) => setStack(ctx, camId(), { merge: m }, 'camera.stackMerge'),
    { full: true, ariaLabel: t('camera.stackMerge') },
  );
  rows.push(field(t('camera.stackMerge'), merge.el), h('div', { class: 'note' }, t(dyn(`camera.stackMergeNote.${f0.merge}`))));

  const keep = toggle(f0.keepShots, (v) => setStack(ctx, camId(), { keepShots: v }, 'camera.stackKeep'), t('camera.stackKeep'));
  rows.push(field(t('camera.stackKeep'), keep.el));
  if (f0.keepShots) rows.push(h('div', { class: 'note' }, t('camera.stackKeepNote', { name: shotName(`….${formatExtension(store.get().render.format)}`, 0, 1) })));
  rows.push(h('div', { class: 'note' }, t('camera.stackViewport')));
  return h('div', { class: 'stack' }, ...rows);
}
