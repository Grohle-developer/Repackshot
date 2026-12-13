// Live links (phase Y12): what the page does with the models a modelling program sends through the launcher
// (core/live-link.ts says which model an arrival belongs to; rt-app/src/link.rs holds them until the page takes them).
//
// An arrival whose program and object a model's link names replaces that model through Y2's replace (ui/commands.ts
// `replaceFromLink`: one undo step, matched parts keep their materials, labels and variants), on its own when that model's
// link is on *Auto-update* and the matcher is sure, or after the replace sheet when it is not (or Preferences ask for
// the sheet every time). With *Auto-update* off, or when no model is linked to it, the arrival waits in the inspector's
// *Live link* section: *Update now* for the first, *Replace <model> and link* for the second.

import { linkFor, programName, received, targetOf, type IncomingModel, type LinkPort } from '../core/live-link';
import type { NodeId } from '../core/scene';
import { replaceFromLink } from './commands';
import type { Ctx } from './reactive';
import { L, t } from './strings';

const errorText = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** A person is in the middle of an import or a replace: what arrives waits its turn. */
const busy = (ctx: Ctx): boolean => !!ctx.ui.get().importSheet || !!ctx.ui.get().replaceSheet;

const portOf = (ctx: Ctx): LinkPort | null => ctx.services.link ?? null;

function setWaiting(ctx: Ctx, waiting: IncomingModel[]): void {
  const u = ctx.ui.get();
  ctx.ui.set({ link: { ...u.link, waiting } });
}

/** Keeps `ev` waiting. A newer model of the same program and object makes an older one pointless: that one is let go. */
function keepWaiting(ctx: Ctx, ev: IncomingModel): boolean {
  const cur = ctx.ui.get().link.waiting;
  if (cur.some((w) => w.seq === ev.seq)) return false;
  const same = (w: IncomingModel): boolean => w.program === ev.program && w.object === ev.object;
  for (const old of cur.filter(same)) void portOf(ctx)?.drop(old.seq).catch(() => undefined);
  setWaiting(ctx, [...cur.filter((w) => !same(w)), ev]);
  return true;
}

function forget(ctx: Ctx, seq: number): void {
  setWaiting(
    ctx,
    ctx.ui.get().link.waiting.filter((w) => w.seq !== seq),
  );
}

/** Asks the launcher how the link stands (the section shows it). */
export async function refreshLinkStatus(ctx: Ctx): Promise<void> {
  const port = portOf(ctx);
  if (!port) return;
  try {
    const status = await port.status();
    ctx.ui.set({ link: { ...ctx.ui.get().link, status } });
  } catch {
    // The launcher is going away: the loop finds out.
  }
}

/**
 * Replaces `model` with an arrival and drops it from the launcher. A model that cannot be read (not a glTF the importer
 * takes) is told and let go, so that it does not come back at every poll.
 */
async function apply(ctx: Ctx, ev: IncomingModel, model: NodeId, link: ReturnType<typeof linkFor>): Promise<void> {
  const port = portOf(ctx);
  if (!port) return;
  forget(ctx, ev.seq);
  try {
    const blob = await port.file(ev.seq);
    await replaceFromLink(ctx, new File([blob], ev.name), model, link);
  } catch (e) {
    ctx.ui.toast(t('link.failed', { name: ev.name, reason: errorText(e) }));
  }
  await port.drop(ev.seq).catch(() => undefined);
}

/** What happened to an arrival. */
export type Arrival = 'applied' | 'waiting' | 'unmatched';

/** A model arrived. */
export async function handleIncoming(ctx: Ctx, ev: IncomingModel): Promise<Arrival> {
  const state = ctx.store.get();
  const target = targetOf(state, ev);
  const program = programName(ev.program);
  if (!target) {
    if (keepWaiting(ctx, ev)) ctx.ui.toast(t('link.toastUnmatched', { program, name: ev.name }));
    return 'unmatched';
  }
  const link = state.scene.nodes[target].source!.link!;
  if (!link.auto || busy(ctx)) {
    if (keepWaiting(ctx, ev) && !link.auto) ctx.ui.toast(t('link.toastWaiting', { program, name: ev.name }));
    return 'waiting';
  }
  await apply(ctx, ev, target, received(link, ev));
  return 'applied';
}

/** Update now: the model that arrived replaces the one linked to it. */
export async function updateNow(ctx: Ctx, ev: IncomingModel): Promise<void> {
  const target = targetOf(ctx.store.get(), ev);
  if (!target || busy(ctx)) return;
  await apply(ctx, ev, target, received(ctx.store.get().scene.nodes[target].source!.link!, ev));
}

/** The first time: the model that arrived replaces `model`, which from then on is linked to it (Auto-update on). */
export async function replaceAndLink(ctx: Ctx, ev: IncomingModel, model: NodeId): Promise<void> {
  if (busy(ctx) || !ctx.store.get().scene.nodes[model]) return;
  await apply(ctx, ev, model, linkFor(ev, true));
}

/** Lets a waiting model go without using it. */
export function dismiss(ctx: Ctx, ev: IncomingModel): void {
  forget(ctx, ev.seq);
  void portOf(ctx)?.drop(ev.seq).catch(() => undefined);
}

/** The Auto-update switch of a model's link: one undo step. */
export function setAutoUpdate(ctx: Ctx, model: NodeId, auto: boolean): void {
  const n = ctx.store.get().scene.nodes[model];
  const link = n?.source?.link;
  if (!n || !link || link.auto === auto) return;
  ctx.store.dispatch({ type: 'scene/setLink', model, link: { ...link, auto }, label: L('undo.linkAuto', { name: n.name }) });
}

/** Removes a model's link. */
export function unlink(ctx: Ctx, model: NodeId): void {
  const n = ctx.store.get().scene.nodes[model];
  if (!n?.source?.link) return;
  ctx.store.dispatch({ type: 'scene/setLink', model, link: null, label: L('undo.modelUnlink', { name: n.name }) });
}

/** Switches the whole link on or off (the launcher refuses models while it is off). */
export async function setLinkEnabled(ctx: Ctx, on: boolean): Promise<void> {
  const port = portOf(ctx);
  if (!port) return;
  try {
    await port.setEnabled(on);
    if (!on) setWaiting(ctx, []);
  } catch (e) {
    ctx.ui.toast(errorText(e));
  }
  await refreshLinkStatus(ctx);
}

/** A new key for the add-ons. */
export async function pairAgain(ctx: Ctx): Promise<void> {
  const port = portOf(ctx);
  if (!port) return;
  try {
    await port.pairAgain();
    ctx.ui.toast(t('link.paired'));
  } catch (e) {
    ctx.ui.toast(errorText(e));
  }
  await refreshLinkStatus(ctx);
}

/** Auto-update links that were busy when their model arrived take it now. */
async function drainWaiting(ctx: Ctx): Promise<void> {
  for (const ev of ctx.ui.get().link.waiting) {
    if (busy(ctx)) return;
    const target = targetOf(ctx.store.get(), ev);
    const link = target ? ctx.store.get().scene.nodes[target].source?.link : undefined;
    if (target && link?.auto) await apply(ctx, ev, target, received(link, ev));
  }
}

/**
 * Follows the launcher for models that arrive: one long poll after another until the returned function is called.
 * Every model that arrives goes through `handleIncoming`.
 */
export function startLinkWatch(ctx: Ctx, options: { retryMs?: number } = {}): () => void {
  const port = portOf(ctx);
  let stopped = false;
  if (!port) return () => undefined;
  const retry = options.retryMs ?? 3000;
  void (async () => {
    await refreshLinkStatus(ctx);
    let after = 0;
    let polls = 0;
    while (!stopped) {
      try {
        const r = await port.events(after);
        if (stopped) return;
        for (const ev of r.events) {
          if (ev.seq <= after) continue;
          try {
            await handleIncoming(ctx, ev);
          } catch (e) {
            ctx.ui.toast(t('link.failed', { name: ev.name, reason: errorText(e) }));
          }
        }
        after = Math.max(after, r.seq);
        await drainWaiting(ctx);
        if (++polls % 10 === 0 || r.enabled !== (ctx.ui.get().link.status?.enabled ?? r.enabled)) await refreshLinkStatus(ctx);
      } catch {
        await new Promise((resolve) => setTimeout(resolve, retry));
      }
    }
  })();
  return () => {
    stopped = true;
  };
}
