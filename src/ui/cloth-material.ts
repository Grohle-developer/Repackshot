// S9c: cloth from where the person looks for it. A soft material (a fabric, a leather, a rubber sheet: core/cloth.ts
// `softStart`) has *Simulate physics* in its own section: it makes every part that wears the material cloth, with the
// fabric that moves like it, and its handles (how it moves, its weight, its stiffness, how easily it folds) edit those
// parts. And any part, whatever its material, becomes cloth with *Simulate as cloth* in its menu. Each of these is the
// store's `physics/set` and `physics/cloth` under one gesture: one undo step.

import { isClothPart, materialCloth, softStart, type ClothProps } from '../core/cloth';
import type { MaterialId } from '../core/materials';
import { partsUnder, type NodeId } from '../core/scene';
import { materialName, targetLabel } from './names';
import type { Ctx } from './reactive';
import { L, t } from './strings';

let gestures = 0;
const newGesture = (kind: string): string => `${kind}${++gestures}:${Date.now()}`;

/** The cloth fields a part gets when it becomes cloth without any of its own: what its material starts with, if it is soft. */
function startFor(ctx: Ctx, part: NodeId): ClothProps | null {
  const s = ctx.store.get();
  const node = s.scene.nodes[part];
  if (!node || node.physics?.cloth) return null;
  return softStart(node.material ? s.materials[node.material] : undefined);
}

/** Makes `parts` cloth (each with its material's start when it has no cloth fields yet), under `gesture`. */
function makeCloth(ctx: Ctx, parts: readonly NodeId[], gesture: string, label: ReturnType<typeof L>): void {
  // The start first: the role then finds the fabric already there.
  for (const part of parts) {
    const start = startFor(ctx, part);
    if (start) ctx.store.dispatch({ type: 'physics/cloth', ids: [part], patch: start, gesture, label });
  }
  ctx.store.dispatch({ type: 'physics/set', ids: [...parts], patch: { role: 'CLOTH' }, gesture, label });
}

/**
 * The material's *Simulate physics*: on, every part that wears it becomes cloth (the fabric its material moves like);
 * off, they are static again (their cloth fields stay, for the next time). One undo step. The workspace stays where
 * it is (WS4: the Physics workspace's panel has no Material section, and this switch is in it); the block says where the
 * cloth is started.
 */
export function simulateMaterial(ctx: Ctx, material: MaterialId, on: boolean): void {
  const s = ctx.store.get();
  const { parts } = materialCloth(s, material);
  if (parts.length === 0) {
    ctx.ui.toast(t('cloth.materialNoParts'));
    return;
  }
  const gesture = newGesture('cloth-material');
  const name = s.materials[material] ? materialName(s.materials[material]) : '';
  if (on) {
    makeCloth(ctx, parts.filter((p) => !isClothPart(s, p)), gesture, L('undo.simulateMaterial', { material: name }));
  } else {
    // Only the parts that are cloth by their own role: one that is cloth by its group stays the group's.
    const own = parts.filter((p) => s.scene.nodes[p]?.physics?.role === 'CLOTH');
    if (own.length > 0) ctx.store.dispatch({ type: 'physics/set', ids: own, patch: { role: 'STATIC' }, gesture, label: L('undo.unsimulateMaterial', { material: name }) });
  }
}

/** A handle of the material's cloth: `patch` on the cloth fields of every part that wears it (null clears a field). */
export function setMaterialCloth(ctx: Ctx, material: MaterialId, patch: { [K in keyof ClothProps]?: ClothProps[K] | null }, gesture?: string): void {
  const s = ctx.store.get();
  const parts = materialCloth(s, material).parts.filter((p) => s.scene.nodes[p]?.physics?.role === 'CLOTH');
  if (parts.length === 0) return;
  const name = s.materials[material] ? materialName(s.materials[material]) : '';
  ctx.store.dispatch({ type: 'physics/cloth', ids: parts, patch, gesture, label: L('undo.materialCloth', { material: name }) });
}

/**
 * *Simulate as cloth* (the part menu): the parts of the selection become cloth, whatever they are made of, with the
 * fabric their material moves like when it is a soft one (the default fabric otherwise). One undo step.
 */
export function simulateAsCloth(ctx: Ctx, ids: readonly NodeId[]): void {
  const s = ctx.store.get();
  const parts = partsUnder(s, [...ids]).filter((p) => {
    const n = s.scene.nodes[p];
    return !!n?.mesh && !n.liquid && !isClothPart(s, p);
  });
  if (parts.length === 0) {
    ctx.ui.toast(t('cloth.nothing'));
    return;
  }
  makeCloth(ctx, parts, newGesture('as-cloth'), L('undo.asCloth', { target: targetLabel(s, parts) }));
  ctx.ui.set({ workspace: 'physics' });
}
