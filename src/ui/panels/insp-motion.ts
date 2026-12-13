// Motion blur and target lock in a camera's fields (phase N5, UI.md §5.1 "Camera"): a switch and the shutter angle (what
// moves while it is open blurs), and the lock: Lock onto the selection or onto the point the camera looks at, and Unlock.
// Both edit the camera they are given and each change is one undo step (ui/motion-commands.ts).

import { activeCamera, type CameraId, type CameraState } from '../../core/camera';
import { MAX_SHUTTER_DEG, MIN_SHUTTER_DEG, shutterAngle } from '../../core/motion-blur';
import { sanitizeLock } from '../../core/camera-lock';
import type { ProjectState } from '../../core/store';
import { field, numberField, toggle } from '../components/controls';
import { h, icon } from '../dom';
import { clipTargetName } from '../sentence';
import { clearLock, lockOnSelection, lockOnTargetPoint, setMotionBlur, setShutter } from '../motion-commands';
import type { Ctx, Scope } from '../reactive';
import { getLang, t } from '../strings';

/** What a camera's lock says in words: what it keeps centred. */
export function lockText(state: ProjectState, cam: Pick<CameraState, 'lock'>): string {
  const lock = sanitizeLock(cam.lock);
  if (!lock) return '';
  if (lock.kind === 'POINT') return t('camera.lockedPoint');
  return t('camera.lockedOn', { name: clipTargetName(state, { kind: 'NODE', id: lock.id }, getLang()) });
}

export function motionRows(ctx: Ctx, scope: Scope, camId: () => CameraId): HTMLElement {
  const { store } = ctx;
  const current = (): CameraState => store.get().camera.cameras[camId()] ?? activeCamera(store.get());
  const on = toggle(shutterAngle(current()) > 0, (v) => setMotionBlur(ctx, v, camId()), t('camera.motionBlur'));
  on.el.setAttribute('data-motion-blur', '');
  const angle = numberField({
    value: shutterAngle(current()) || 180,
    min: MIN_SHUTTER_DEG,
    max: MAX_SHUTTER_DEG,
    step: 5,
    digits: 0,
    unit: '°',
    ariaLabel: t('camera.shutter'),
    onChange: (v, g) => setShutter(ctx, v, camId(), g),
  });
  const angleRow = field(t('camera.shutter'), angle.el);
  angleRow.setAttribute('data-shutter', '');
  const note = h('div', { class: 'note', 'data-motion-note': '' });

  const lockLabel = h('div', { class: 'note', 'data-lock-text': '' });
  const selection = h('button', { type: 'button', class: 'btn', style: 'flex:1', 'data-action': 'camera.lockSelection', onclick: () => void lockOnSelection(ctx, camId()) }, icon('target', 14), t('camera.lockSelection'));
  const point = h('button', { type: 'button', class: 'btn', style: 'flex:1', 'data-action': 'camera.lockPoint', onclick: () => lockOnTargetPoint(ctx, camId()) }, icon('target', 14), t('camera.lockPoint'));
  const clear = h('button', { type: 'button', class: 'btn', 'data-action': 'camera.lockClear', onclick: () => clearLock(ctx, camId()) }, t('camera.lockClear')) as HTMLButtonElement;

  scope.watch(
    (s) => [s.camera.cameras[camId()], s.animation.clips.length > 0, s.scene.nodes] as const,
    ([c, clips]) => {
      if (!c) return;
      const deg = shutterAngle(c);
      on.set(deg > 0);
      if (deg > 0) angle.set(deg);
      angleRow.style.display = deg > 0 ? '' : 'none';
      note.style.display = deg > 0 ? '' : 'none';
      note.textContent = t(clips ? 'camera.motionBlurNote' : 'camera.motionBlurNeedsClips');
      const s = store.get();
      const text = lockText(s, c);
      lockLabel.textContent = text;
      lockLabel.style.display = text ? '' : 'none';
      clear.style.display = text ? '' : 'none';
    },
    (a, b) => a[0] === b[0] && a[1] === b[1] && a[2] === b[2],
  );
  return h(
    'div',
    { class: 'stack', 'data-guide': 'motion-blur' },
    field(t('camera.motionBlur'), on.el),
    angleRow,
    note,
    h('div', { class: 'field-label' }, t('camera.lock')),
    h('div', { class: 'row' }, selection, point),
    h('div', { class: 'row' }, lockLabel, clear),
    h('div', { class: 'note' }, t('camera.lockNote')),
  );
}
