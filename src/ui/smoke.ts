// S6: the commands of the smoke and steam effects: Bake (the gas simulator in its worker, with progress and cancel), Clear the bake, and
// Where it stands. A finished bake is one action of the store (`effect/smoke-cache`, core/effects.ts), one undo step; the simulation itself
// is derived data (core/smoke.ts: its key says whether it still belongs to the numbers).

import { trustCache, type AmbientEffect } from '../core/effects';
import { bakeFrames, gasBytes, gasParams, makeCache, smokeKey, type SmokeBakeHandle } from '../core/smoke';
import { effectPreset } from '../data/effects';
import type { Ctx } from './reactive';
import { L, lbl, t } from './strings';

/** The bake that is running, if any (one at a time: a new one replaces it). */
let running: { effect: string; handle: SmokeBakeHandle } | null = null;

const nameOf = (e: AmbientEffect) => e.name || lbl(effectPreset(e.preset)?.label ?? { en: e.preset, es: e.preset });

/** Starts the bake of effect `id` (a new one replaces the one in progress). */
export function bakeSmoke(ctx: Ctx, id: string): void {
  const state = ctx.store.get();
  const e = state.effects.find((x) => x.id === id);
  const port = ctx.services.smoke;
  if (!e || !e.smoke) return;
  if (!port) {
    ctx.ui.toast(t('ambient.smoke.noEngine'));
    return;
  }
  cancelBake(ctx);
  const key = smokeKey(state, e.seed, e.smoke);
  const frames = bakeFrames(state, e.smoke);
  const params = gasParams(state, e.seed, e.smoke);
  ctx.ui.set({ smokeBake: { effect: id, done: 0, total: frames } });
  const handle = port.bake(gasBytes(params), frames, (done, total) => {
    if (running?.handle === handle) ctx.ui.set({ smokeBake: { effect: id, done, total } });
  });
  running = { effect: id, handle };
  void handle.done.then(
    (result) => {
      if (running?.handle !== handle) return;
      running = null;
      ctx.ui.set({ smokeBake: null });
      if (!result) return;
      const now = ctx.store.get().effects.find((x) => x.id === id);
      if (!now?.smoke) return;
      const cache = trustCache(makeCache(key, params.res, params.fps, result.frames, result.ms));
      ctx.store.dispatch({ type: 'effect/smoke-cache', id, cache, label: L('undo.smokeBake', { name: nameOf(now) }) });
    },
    (err: unknown) => {
      if (running?.handle !== handle) return;
      running = null;
      ctx.ui.set({ smokeBake: null });
      const message = err instanceof Error ? err.message : String(err);
      ctx.ui.toast(message === 'NO_ENGINE' ? t('ambient.smoke.noEngine') : t('ambient.smoke.failed', { message }));
    },
  );
}

/** Stops the bake in progress: nothing is kept of it. */
export function cancelBake(ctx: Ctx): void {
  const r = running;
  if (!r) return;
  running = null;
  r.handle.cancel();
  ctx.ui.set({ smokeBake: null });
}

/** Throws the baked frames of effect `id` away (the effect shows nothing until it is baked again). */
export function clearBake(ctx: Ctx, id: string): void {
  const e = ctx.store.get().effects.find((x) => x.id === id);
  if (!e?.smoke?.cache) return;
  ctx.store.dispatch({ type: 'effect/smoke-cache', id, cache: null, label: L('undo.smokeClear', { name: nameOf(e) }) });
}
