// The automatic backup's controller (U8, General ▸ Automatic recovery; the decisions in
// core/backup.ts, the storage behind ui/ports.ts `BackupPort`, wired by main.ts from
// io/backup.ts): while the setting is on and the project has unsaved changes, a copy of
// the project file is kept every N minutes — on the web in the browser's storage the
// platform uses, on the desktop in the data folder through the launcher — into a few
// rotating slots, the oldest dropped. A save, a deliberate discard (the unsaved-changes
// question's Don't save) or a clean close clears the copies; a close with unsaved
// changes leaves them, and at the next start the person is asked whether to recover the
// newest one.

import { nextSlot, recoverableCopy, shouldBackup, type BackupCopy } from '../core/backup';
import type { ProjectState } from '../core/store';
import * as cmd from './commands';
import { t } from './strings';
import type { Ctx } from './reactive';

/** How often the clock looks; a copy is written within one tick of being due. */
export const BACKUP_TICK_MS = 15_000;

export interface BackupOptions {
  now?(): number;
  tickMs?: number;
  /** Where the clean-close check listens; the page's window by default. */
  win?: { addEventListener(type: 'pagehide', fn: () => void): void; removeEventListener(type: 'pagehide', fn: () => void): void } | null;
}

/**
 * Keeps the copies while the application runs. The clock only looks; the project is serialised when a copy is
 * due, so an idle application costs nothing. Returns the controller: `check` looks once (the clock's own
 * tick, for tests that move time by hand), `dispose` stops it all.
 */
export function installBackup(ctx: Ctx, o: BackupOptions = {}): { check(): void; dispose(): void } {
  const port = ctx.services.backup;
  const now = () => o.now?.() ?? Date.now();
  const win = o.win === undefined ? (typeof window === 'undefined' ? null : window) : o.win;
  /** When a copy was last due (kept or not): the clock's own cadence. */
  let lastAt: number | null = null;
  /** When the project was last saved to a file in this session (what a copy says it follows). */
  let savedAt: number | null = null;

  const keep = async (state: ProjectState): Promise<void> => {
    try {
      const text = await ctx.services.project.serialize(state).text();
      port.write(nextSlot(port.read()), { name: state.meta.name, savedAt, writtenAt: now(), project: text });
    } catch (err) {
      // A mesh too large to embed, a store that kept nothing: this copy is not kept; the next interval tries again.
      console.warn(`the automatic recovery copy was not kept: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const check = (): void => {
    // Y3: while the presentation shows its copy of the project there is nothing of the person's to keep.
    if (ctx.store.sandboxed()) return;
    const at = now();
    if (!shouldBackup(ctx.ui.get().settings, ctx.store.get().meta.dirty, lastAt, at)) return;
    lastAt = at;
    void keep(ctx.store.get());
  };

  const timer = setInterval(check, Math.max(1000, o.tickMs ?? BACKUP_TICK_MS));
  check();
  // The project was saved to a file: the copy of its unsaved changes has nothing left to hold.
  const offStore = ctx.store.subscribe((_s, _prev, action) => {
    if (action.type === 'meta/saved') {
      savedAt = now();
      port.clear();
      return;
    }
    // Another project took the store's place (New, Open, a recovery): what it saved is not this session's.
    if (action.type === 'history/reset') savedAt = null;
  });
  // The person said Don't save (or Quit without saving): the changes are deliberately gone.
  const offDiscard = cmd.onDiscardUnsaved(() => port.clear());
  // A close without unsaved changes is a clean one: nothing is left to recover. A crash never comes here,
  // and neither does a close while the project is dirty — that is exactly what the copies are kept for.
  const onHide = () => {
    if (!ctx.store.get().meta.dirty) port.clear();
  };
  win?.addEventListener('pagehide', onHide);
  return {
    check,
    dispose: () => {
      clearInterval(timer);
      offStore();
      offDiscard();
      win?.removeEventListener('pagehide', onHide);
    },
  };
}

/**
 * At start: the newest copy newer than any save of its project means the application closed with unsaved
 * changes — the person is asked, in the language of the interface, whether to recover them. True when the
 * question is on screen (the start's own offers, the example and the last project, stand down for it).
 */
export async function offerBackupRecovery(ctx: Ctx): Promise<boolean> {
  const port = ctx.services.backup;
  const copy = recoverableCopy(port.read());
  if (!copy) return false;
  const name = copy.name || t('app.untitled');
  ctx.ui.set({
    prompt: {
      message: t('backup.found', { name }),
      options: [
        {
          label: t('backup.recover'),
          primary: true,
          run: () => {
            port.clear();
            void openRecoveredCopy(ctx, copy, name);
          },
        },
        { label: t('backup.discard'), run: () => port.clear() },
      ],
    },
  });
  return true;
}

/** Opens a kept copy as the project it was taken from (the same reader as Open; a damaged copy says so). */
async function openRecoveredCopy(ctx: Ctx, copy: BackupCopy, name: string): Promise<void> {
  const file = new File([copy.project], `${cmd.projectFileSlug(name)}.repack`);
  await cmd.openProjectFile(ctx, file);
}
