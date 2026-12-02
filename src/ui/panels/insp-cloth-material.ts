// Inspector ▸ Material ▸ Physics (phase S9c): for a soft material (a fabric, a leather, a rubber or paper sheet), the
// switch *Simulate physics* and, while it is on, the handles of how the cloth moves: the fabric it moves like, its
// weight, its stiffness and how easily it folds. They speak for every part that wears the material (the section says
// how many), through the same actions as the part's Physics section, where the anchors, the thickness and the rest are.

import { clothParams, clothPropsOf, materialCloth, softStart, type ClothProps } from '../../core/cloth';
import type { MaterialId } from '../../core/materials';
import { CLOTH_DEFAULTS, CLOTH_LIMITS, FABRIC_PRESETS, fabricPreset, type FabricKey } from '../../data/fabrics';
import { simulateMaterial, setMaterialCloth } from '../cloth-material';
import { field, numberField, select, slider, toggle } from '../components/controls';
import { h } from '../dom';
import type { Ctx, Scope } from '../reactive';
import { formatNumber, getLang, lbl, t } from '../strings';
import { openPhysicsSection } from './insp-physics';

/** The Physics block of the Material section, or null for a material that is not soft. */
export function clothMaterialBlock(ctx: Ctx, scope: Scope, material: MaterialId): HTMLElement | null {
  const { store } = ctx;
  if (!softStart(store.get().materials[material])) return null;
  const set = (patch: { [K in keyof ClothProps]?: ClothProps[K] | null }, gesture?: string) => setMaterialCloth(ctx, material, patch, gesture);
  const simulate = toggle(false, (on) => simulateMaterial(ctx, material, on), t('cloth.simulate'));
  simulate.el.setAttribute('data-field', 'material.simulate');
  const count = h('p', { class: 'note', style: 'margin:0', 'data-field': 'material.clothParts' });
  const fabric = select(
    FABRIC_PRESETS.map((f) => ({ value: f.key, label: `${lbl(f.label)} · ${formatNumber(f.weightGsm, getLang(), 0)} g/m²` })),
    fabricPreset(undefined).key,
    (v) => set({ fabric: v as FabricKey, weightGsm: null, thicknessMm: null }),
    t('cloth.movesLike'),
  );
  fabric.el.setAttribute('data-field', 'material.fabric');
  const weight = numberField({ value: 120, min: CLOTH_LIMITS.weight.min, max: CLOTH_LIMITS.weight.max, step: 10, digits: 0, unit: 'g/m²', ariaLabel: t('cloth.weight'), onChange: (v, g) => set({ weightGsm: v }, g) });
  weight.el.setAttribute('data-field', 'material.weight');
  const stiffness = slider({ value: 1, min: CLOTH_LIMITS.stiffness.min, max: CLOTH_LIMITS.stiffness.max, step: 0.05, digits: 2, unit: '×', ariaLabel: t('cloth.stiffness'), onChange: (v, g) => set({ stiffness: v }, g) });
  stiffness.el.setAttribute('data-field', 'material.stiffness');
  const bending = slider({ value: 1, min: CLOTH_LIMITS.bending.min, max: CLOTH_LIMITS.bending.max, step: 0.05, digits: 2, unit: '×', ariaLabel: t('cloth.bending'), onChange: (v, g) => set({ bending: v }, g) });
  bending.el.setAttribute('data-field', 'material.bending');
  const more = h('button', { type: 'button', class: 'btn-link', 'data-action': 'material.clothMore', onclick: () => openPhysicsSection() }, t('cloth.more'));
  const handles = h(
    'div',
    { class: 'stack', 'data-field': 'material.clothHandles' },
    field(t('cloth.movesLike'), fabric.el),
    field(t('cloth.weight'), weight.el),
    field(t('cloth.stiffness'), stiffness.el),
    field(t('cloth.bending'), bending.el),
    h('div', { class: 'note' }, t('cloth.bendingAux')),
    h('div', null, more),
  );
  scope.watch(
    (s) => [s.scene.nodes, s.materials[material]] as const,
    () => {
      const s = store.get();
      const { parts, on } = materialCloth(s, material);
      simulate.set(on === true);
      simulate.el.classList.toggle('is-mixed', on === null);
      const n = formatNumber(parts.length, getLang(), 0);
      count.textContent = parts.length === 0 ? t('cloth.materialNoParts') : on === null ? t('cloth.materialSome', { n }) : on ? t('cloth.materialOn', { n }) : t('cloth.materialOff', { n });
      handles.style.display = on === false ? 'none' : '';
      const first = parts.find((p) => s.scene.nodes[p]?.physics?.role === 'CLOTH');
      if (!first) return;
      const p = clothPropsOf(s, first);
      fabric.set(fabricPreset(p.fabric).key);
      weight.set(clothParams(p).massPerArea * 1000);
      stiffness.set(p.stiffness ?? CLOTH_DEFAULTS.stiffness);
      bending.set(p.bending ?? 1);
    },
    (a, b) => a[0] === b[0] && a[1] === b[1],
  );
  return h('div', { class: 'stack', 'data-field': 'material.cloth' }, h('div', { class: 'subhead' }, t('cloth.materialHead')), field(t('cloth.simulate'), simulate.el), count, handles);
}
