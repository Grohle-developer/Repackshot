// The product animator (phase WS2, UI.md §2.5): the right panel of the Animation workspace. On top, the quick moves:
// one click makes a finished animation at the playhead, of the part selected in the scene (it opens about its hinge,
// slides, unscrews, spins, fades), of the whole product (a turntable, an exploded view) or of the camera (orbit, push
// in, rise, pan); More… is the three-step wizard with every kind. Under them, the properties of the animation that is
// selected (panels/anim-props.ts), where a joint's line is placed on the part and everything else is tuned.

import { clipTargetName } from '../sentence';
import * as anim from '../anim-commands';
import { QUICK_MOVES, addQuick, quickBlocked, quickNodes, type QuickMove, type QuickScope } from '../animator';
import { h, icon } from '../dom';
import { dyn } from '../names';
import type { Ctx, Scope } from '../reactive';
import { getLang, t } from '../strings';
import { toggleTracingWalk, walkAroundSelection, canWalkAround } from '../walk-commands';
import { recordingCamera, toggleRecordingCamera } from '../motion-commands';
import { cameraMovesSection } from './anim-moves';
import { propsColumn } from './anim-props';

const SCOPES: readonly QuickScope[] = ['PART', 'PRODUCT', 'CAMERA'];

function quickGrid(ctx: Ctx, scope: Scope): HTMLElement {
  const { store } = ctx;
  const buttons = new Map<string, HTMLButtonElement>();
  const card = (q: QuickMove) => {
    const b = h(
      'button',
      { type: 'button', class: 'quick-move', 'data-quick': q.key, onclick: () => addQuick(ctx, q.key) },
      icon(q.icon, 18),
      h('span', { class: 'quick-move-name' }, t(dyn(`animator.quick.${q.key}`))),
    ) as HTMLButtonElement;
    buttons.set(q.key, b);
    return b;
  };
  const heads = new Map<QuickScope, HTMLElement>();
  const groups = SCOPES.map((sc) => {
    const head = h('div', { class: 'field-label quick-head' });
    heads.set(sc, head);
    return h('div', { class: 'quick-group', 'data-quick-scope': sc }, head, h('div', { class: 'quick-grid' }, ...QUICK_MOVES.filter((q) => q.scope === sc).map(card)));
  });
  // N3: the camera walk's two tools sit with the camera's quick moves: they are not clips yet (the first one asks for
  // a path on the floor), so they are buttons of their own.
  const trace = h('button', { type: 'button', class: 'quick-move', 'data-quick': 'WALK_TRACE', 'data-tip': t('animator.quick.WALK_TRACE.tip'), onclick: () => void toggleTracingWalk(ctx) }, icon('walk', 18), h('span', { class: 'quick-move-name' }, t('animator.quick.WALK_TRACE'))) as HTMLButtonElement;
  const around = h('button', { type: 'button', class: 'quick-move', 'data-quick': 'WALK_AROUND', onclick: () => void walkAroundSelection(ctx) }, icon('orbit', 18), h('span', { class: 'quick-move-name' }, t('animator.quick.WALK_AROUND'))) as HTMLButtonElement;
  // N5: and the recording of the viewport's navigation: press it, orbit, pan and dolly the viewport, press it again.
  const record = h('button', { type: 'button', class: 'quick-move', 'data-quick': 'RECORD', 'data-tip': t('record.note'), 'aria-pressed': 'false', onclick: () => {
    toggleRecordingCamera(ctx);
    sync();
  } }, icon('record', 18), h('span', { class: 'quick-move-name', 'data-record-label': '' }, t('record.start'))) as HTMLButtonElement;
  const sync = () => {
    const on = recordingCamera(ctx);
    record.setAttribute('aria-pressed', String(on));
    record.querySelector('[data-record-label]')!.textContent = t(on ? 'record.stop' : 'record.start');
    if (on) ctx.ui.toast(t('record.recording'));
  };
  groups[SCOPES.indexOf('CAMERA')].querySelector('.quick-grid')!.append(trace, around, record);
  scope.watch((_s, u) => u.walkTool !== null, (on) => trace.setAttribute('aria-pressed', String(on)));
  // With no part selected, one line says what the first group needs.
  const need = h('p', { class: 'note quick-need', 'data-field': 'animator.need' }, t('animator.intro'));
  const more = h('button', { type: 'button', class: 'btn btn-block', 'data-action': 'animator.more', 'data-tip': t('anim.animateTip'), onclick: () => anim.openWizard(ctx) }, icon('plus', 14), t('animator.more'));
  scope.watch(
    (s) => [s.selection.ids, s.scene.nodes, s.scene.roots] as const,
    () => {
      const s = store.get();
      const nodes = quickNodes(s);
      const name = nodes.length === 1 ? clipTargetName(s, { kind: 'NODE', id: nodes[0] }, getLang()) : nodes.length > 1 ? t('inspector.parts', { n: nodes.length }) : null;
      heads.get('PART')!.textContent = name ? t('animator.scope.PART.of', { name }) : t('animator.scope.PART');
      heads.get('PRODUCT')!.textContent = t('animator.scope.PRODUCT');
      heads.get('CAMERA')!.textContent = t('animator.scope.CAMERA');
      need.style.display = nodes.length === 0 ? '' : 'none';
      around.disabled = !canWalkAround(s);
      around.setAttribute('data-tip', t(around.disabled ? 'animator.quick.WALK_AROUND.need' : 'animator.quick.WALK_AROUND.tip'));
      for (const q of QUICK_MOVES) {
        const b = buttons.get(q.key)!;
        const why = quickBlocked(s, q.key);
        b.disabled = why !== null;
        b.setAttribute('data-tip', why ? t(why) : t(dyn(`animator.quick.${q.key}.tip`)));
      }
    },
    (a, b) => a[0] === b[0] && a[1] === b[1] && a[2] === b[2],
  );
  return h('div', { class: 'quick', 'data-animator': '' }, need, ...groups, more);
}

export function animatorPanel(ctx: Ctx, scope: Scope): HTMLElement {
  return h(
    'div',
    { class: 'animator', 'data-guide': 'animator' },
    h('div', { class: 'animator-quick' }, quickGrid(ctx, scope), cameraMovesSection(ctx)),
    h('div', { class: 'animator-props' }, propsColumn(ctx, scope)),
  );
}
