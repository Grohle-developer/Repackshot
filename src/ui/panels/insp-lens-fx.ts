// The lens effects of a camera in the inspector (phase O6, UI.md §2.4 Camera ▸ Lens ▸ Lens effects): ghost flare, the
// diffraction star, bloom, halation, and dust and scratches on the front element. Everything goes through the store
// (camera/set with the camera's `optics.effects`), one undo entry per change or drag. They are made on the image
// (core/lens-effects-image.ts), so the Full view, a render and every file carry them; Fast does not draw them.

import type { CameraId, CameraState } from '../../core/camera';
import { ghostList, LENS_FX, newLensEffects, spikeCount, type LensEffects } from '../../core/lens-effects';
import { OPTICS_NEUTRAL, opticsOf, tracedOf, type CameraOptics } from '../../core/optics';
import * as cmd from '../commands';
import { field, numberField, slider } from '../components/controls';
import { h, icon } from '../dom';
import { type Ctx, type Scope } from '../reactive';
import { formatNumber, getLang, t, type StringKey } from '../strings';

/** The Lens effects subsection of camera `camId()`. */
export function lensEffectsFields(ctx: Ctx, scope: Scope, camId: () => CameraId): HTMLElement {
  const { store } = ctx;
  const cam = (): CameraState | undefined => store.get().camera.cameras[camId()];
  const optics = (): CameraOptics => {
    const c = cam();
    return c ? opticsOf(c) : OPTICS_NEUTRAL;
  };
  const effects = (): LensEffects => optics().effects ?? newLensEffects();
  const set = (patch: Partial<LensEffects>, what: StringKey, gesture?: string) => {
    store.dispatch({ type: 'camera/set', id: camId(), patch: { optics: { ...optics(), effects: { ...effects(), ...patch } } }, gesture, label: cmd.editLabel('camera', what) });
  };
  const pct = (v: number) => `${formatNumber(v * 100, getLang(), 0)} %`;
  const times = (v: number) => `${formatNumber(v, getLang(), 2)}×`;
  const L = LENS_FX.limits;
  const row = (label: StringKey, tip: StringKey, ...controls: (Node | null)[]) => {
    const r = field(t(label), ...controls);
    r.setAttribute('data-tip', t(tip));
    return r;
  };
  const ghosts = slider({ value: effects().ghosts, min: L.ghosts.min, max: L.ghosts.max, step: 0.05, format: times, ariaLabel: t('camera.fxGhosts'), onChange: (v, g) => set({ ghosts: v }, 'camera.fxGhosts', g) });
  const star = slider({ value: effects().star, min: L.star.min, max: L.star.max, step: 0.05, format: times, ariaLabel: t('camera.fxStar'), onChange: (v, g) => set({ star: v }, 'camera.fxStar', g) });
  const bloom = slider({ value: effects().bloom, min: 0, max: 1, step: 0.01, format: pct, ariaLabel: t('camera.fxBloom'), onChange: (v, g) => set({ bloom: v }, 'camera.fxBloom', g) });
  const halation = slider({ value: effects().halation, min: 0, max: 1, step: 0.01, format: pct, ariaLabel: t('camera.fxHalation'), onChange: (v, g) => set({ halation: v }, 'camera.fxHalation', g) });
  const dust = slider({ value: effects().dust, min: 0, max: 1, step: 0.01, format: pct, ariaLabel: t('camera.fxDust'), onChange: (v, g) => set({ dust: v }, 'camera.fxDust', g) });
  const scratches = slider({ value: effects().scratches, min: 0, max: 1, step: 0.01, format: pct, ariaLabel: t('camera.fxScratches'), onChange: (v, g) => set({ scratches: v }, 'camera.fxScratches', g) });
  const seed = numberField({ value: effects().seed, min: L.seed.min, max: L.seed.max, step: 1, digits: 0, ariaLabel: t('camera.fxSeed'), onChange: (v, g) => set({ seed: Math.round(v) }, 'camera.fxSeed', g) });
  const shuffle = h(
    'button',
    { type: 'button', class: 'icon-btn', 'aria-label': t('camera.fxShuffle'), 'data-tip': t('camera.fxShuffle'), onclick: () => set({ seed: Math.floor(Math.random() * 1_000_000) }, 'camera.fxSeed') },
    icon('refresh', 14),
  );
  const ghostRow = row('camera.fxGhosts', 'camera.fxGhostsAux', ghosts.el);
  const ghostNow = h('div', { class: 'aux', 'data-fx': 'ghosts-now' });
  const ghostSimple = h('div', { class: 'aux', 'data-fx': 'ghosts-simple' }, t('camera.fxGhostsSimple'));
  const starNow = h('div', { class: 'aux', 'data-fx': 'star-now' });
  scope.watch(
    (s) => [s.camera.cameras[camId()]?.optics, s.camera.active] as const,
    () => {
      const e = effects();
      const o = optics();
      ghosts.set(e.ghosts);
      star.set(e.star);
      bloom.set(e.bloom);
      halation.set(e.halation);
      dust.set(e.dust);
      scratches.set(e.scratches);
      seed.set(e.seed);
      const tr = tracedOf(o);
      ghostRow.style.display = tr ? '' : 'none';
      ghostNow.style.display = tr ? '' : 'none';
      ghostSimple.style.display = tr ? 'none' : '';
      if (tr) {
        const all = ghostList(tr).length;
        ghostNow.textContent = t('camera.fxGhostsNow', { n: Math.min(LENS_FX.ghostCap, all), pairs: all });
      }
      const spikes = spikeCount(o.blades);
      starNow.textContent = spikes > 0 ? t('camera.fxStarNow', { n: spikes, blades: o.blades }) : t('camera.fxStarRound');
    },
  );
  return h(
    'div',
    { class: 'stack', 'data-guide': 'camera-lens-fx' },
    h('div', { class: 'note' }, t('camera.fxNote')),
    ghostRow,
    ghostNow,
    ghostSimple,
    row('camera.fxStar', 'camera.fxStarAux', star.el),
    starNow,
    row('camera.fxBloom', 'camera.fxBloomAux', bloom.el),
    row('camera.fxHalation', 'camera.fxHalationAux', halation.el),
    row('camera.fxDust', 'camera.fxDustAux', dust.el),
    row('camera.fxScratches', 'camera.fxScratchesAux', scratches.el),
    row('camera.fxSeed', 'camera.fxSeedAux', seed.el, shuffle),
  );
}
