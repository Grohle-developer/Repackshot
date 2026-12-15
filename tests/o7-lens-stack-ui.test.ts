// Phase O7 in the interface without the DOM: Add ▸ Lens (from a prescription) opens its dialog, Add puts the lens in as
// one undo step in the language of the interface, and every string of it exists in English and Spanish.

import { describe, expect, it } from 'vitest';
import { createInitialState, createStore } from '../src/core/store';
import * as cmd from '../src/ui/commands';
import type { AppServices } from '../src/ui/ports';
import type { Ctx } from '../src/ui/reactive';
import { setLang, STRINGS, type StringKey } from '../src/ui/strings';
import { createUiStore } from '../src/ui/ui-state';

const makeCtx = (): Ctx => ({ store: createStore(createInitialState()), ui: createUiStore(), services: { viewport: null } as unknown as AppServices });

describe('Add ▸ Lens in the interface', () => {
  it('the menu entry opens the dialog; Add puts the lens in as one undo step and closes it', () => {
    setLang('en');
    const ctx = makeCtx();
    cmd.openLensStack(ctx);
    expect(ctx.ui.get().lensStack).toBe(true);
    cmd.addLensFromPrescription(ctx, { prescription: 'achromat_doublet', sizeMm: 80 });
    expect(ctx.ui.get().lensStack).toBe(false);
    expect(ctx.store.history().undo).toEqual(['Add Achromatic doublet 80 mm']);
    expect(Object.values(ctx.store.get().scene.nodes).map((n) => n.name)).toContain('L1 (doublet front)');
    ctx.store.undo();
    expect(Object.keys(ctx.store.get().scene.nodes)).toEqual([]);
  });

  it('names everything in the language of the interface', () => {
    setLang('es');
    const ctx = makeCtx();
    cmd.addLensFromPrescription(ctx, { prescription: 'achromat_doublet' });
    const names = Object.values(ctx.store.get().scene.nodes).map((n) => n.name);
    expect(names).toEqual(expect.arrayContaining(['L1 (frente del doblete)', 'L2 (parte trasera del doblete)', 'Montura', 'Tubo', 'Diafragma', 'Lámina 1']));
    setLang('en');
  });

  it('every string of it exists in English and Spanish', () => {
    const keys = Object.keys(STRINGS.en).filter((k) => k.startsWith('lensStack.') || k.startsWith('add.lens') || k === 'action.addLens' || k === 'undo.addLens');
    expect(keys.length).toBeGreaterThan(30);
    for (const key of keys) {
      expect(STRINGS.en[key as StringKey], key).not.toBe('');
      expect(STRINGS.es[key as StringKey], key).not.toBe('');
    }
    // The Spanish is not the English left as it is (apart from the names that are the same in both).
    expect(STRINGS.es['lensStack.title']).not.toBe(STRINGS.en['lensStack.title']);
  });
});
