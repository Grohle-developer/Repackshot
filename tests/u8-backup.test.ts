// Phase U8, part 1 — automatic backup and recovery: when General ▸ Automatic recovery is on and the project
// has unsaved changes, a copy is kept every N minutes through the platform's store (the browser's storage on
// the web, the launcher's data folder on the desktop), into a few rotating slots; a save, a deliberate
// discard or a clean close clears them, a close with unsaved changes leaves them, and at the next start the
// newest copy newer than any save of its project is offered back (core/backup.ts decides, io/backup.ts keeps,
// ui/backup.ts runs the clock and asks).

import { describe, expect, it } from 'vitest';
import { backupKey, BACKUP_COPIES, nextSlot, recoverableCopy, shouldBackup, validBackupCopy, type BackupCopy } from '../src/core/backup';
import { backupStore, clearBackupCopies, readBackupCopies, writeBackupCopy } from '../src/io/backup';
import { PREFIX, type KeyValue } from '../src/io/prefs';
import { defaultSettings } from '../src/core/settings';
import { createInitialState, createStore, type ProjectState } from '../src/core/store';
import { installBackup, offerBackupRecovery } from '../src/ui/backup';
import * as cmd from '../src/ui/commands';
import { createUiStore } from '../src/ui/ui-state';
import type { AppServices } from '../src/ui/ports';
import type { Ctx } from '../src/ui/reactive';

type Store = KeyValue & { data: Map<string, string> };

function kv(initial: Record<string, string> = {}): Store {
  const data = new Map<string, string>(Object.entries(initial));
  return { data, getItem: (k) => data.get(k) ?? null, setItem: (k, v) => void data.set(k, v), removeItem: (k) => void data.delete(k) };
}

const settings = (over: { autosave?: boolean; minutes?: number } = {}) => ({
  ...defaultSettings(),
  'general.autosave': over.autosave ?? true,
  'general.autosaveMinutes': over.minutes ?? 5,
});

const copy = (over: Partial<BackupCopy> = {}): BackupCopy => ({ name: 'Bottle', savedAt: null, writtenAt: 1_000, project: '{"format":"repack"}', ...over });

describe('the backup timing (core/backup.ts)', () => {
  const s = settings();

  it('copies only while the setting is on and the project has unsaved changes', () => {
    expect(shouldBackup(settings({ autosave: false }), true, null, 50_000)).toBe(false);
    expect(shouldBackup(s, false, null, 50_000)).toBe(false);
    expect(shouldBackup(s, true, null, 0)).toBe(true);
  });

  it('waits the interval someone chose, then copies again', () => {
    expect(shouldBackup(s, true, 10_000, 10_000 + 5 * 60_000 - 1)).toBe(false);
    expect(shouldBackup(s, true, 10_000, 10_000 + 5 * 60_000)).toBe(true);
    expect(shouldBackup(settings({ minutes: 1 }), true, 10_000, 10_000 + 61_000)).toBe(true);
  });
});

describe('the copies kept (io/backup.ts)', () => {
  it('live in the platform store under the backup keys, and only there', () => {
    const store = kv();
    expect(writeBackupCopy(store, 1, copy())).toBe(true);
    expect([...store.data.keys()]).toEqual([`${PREFIX}${backupKey(1)}`]);
    expect(readBackupCopies(store)[1]).toEqual(copy());
    expect(readBackupCopies(store).length).toBe(BACKUP_COPIES);
  });

  it('reads as null what is empty, damaged or not a copy', () => {
    const store = kv({ [`${PREFIX}${backupKey(0)}`]: '{not json', [`${PREFIX}${backupKey(1)}`]: JSON.stringify({ name: 3, project: 'x', writtenAt: 'now' }) });
    expect(readBackupCopies(store)).toEqual([null, null, null]);
    expect(validBackupCopy({ name: 'x', project: '', writtenAt: 1 })).toBeNull();
    expect(validBackupCopy({ name: 'x', project: 'p', writtenAt: 0 })).toBeNull();
    expect(validBackupCopy(null)).toBeNull();
  });

  it('clears every slot', () => {
    const store = kv();
    writeBackupCopy(store, 0, copy());
    writeBackupCopy(store, 2, copy());
    clearBackupCopies(store);
    expect([...store.data.keys()]).toEqual([]);
  });

  it('says so when the store keeps nothing (a full or blocked storage)', () => {
    const store = kv();
    store.setItem = () => {
      throw new Error('quota');
    };
    expect(writeBackupCopy(store, 0, copy())).toBe(false);
    expect(writeBackupCopy(null, 0, copy())).toBe(false);
    expect(() => clearBackupCopies(store)).not.toThrow();
  });

  it('a new copy goes to the empty slot, then over the oldest', () => {
    expect(nextSlot([null, null, null])).toBe(0);
    expect(nextSlot([copy({ writtenAt: 30 }), copy({ writtenAt: 10 }), null])).toBe(2);
    expect(nextSlot([copy({ writtenAt: 30 }), copy({ writtenAt: 10 }), copy({ writtenAt: 20 })])).toBe(1);
  });
});

describe('the recovery decision (core/backup.ts)', () => {
  it('offers the newest copy of a project that closed with unsaved changes', () => {
    const newest = copy({ writtenAt: 2_000 });
    expect(recoverableCopy([copy({ writtenAt: 1_000 }), null, newest])).toBe(newest);
  });

  it('offers nothing without a copy, or one a save already follows', () => {
    expect(recoverableCopy([null, null, null])).toBeNull();
    // The copy was taken, then the project was saved: what the file holds is at least as new.
    expect(recoverableCopy([copy({ writtenAt: 1_000, savedAt: 2_000 })])).toBeNull();
    // A project never saved in that session: any copy is newer than no save.
    expect(recoverableCopy([copy({ writtenAt: 1_000 })])).toEqual(copy({ writtenAt: 1_000 }));
  });
});

// ------------------------------------------------------------------ the controller

interface Harness {
  ctx: Ctx;
  store: Store;
  clock: { at: number };
  /** The controller on a clock the test moves by hand (its own interval is too slow to wait for). */
  run(o?: { win?: { addEventListener(type: 'pagehide', fn: () => void): void; removeEventListener(type: 'pagehide', fn: () => void): void } | null }): ReturnType<typeof installBackup>;
  /** The files the fake project reader was asked to open. */
  opened: File[];
}

function makeCtxWithBackup(o: { autosave?: boolean } = {}): Harness {
  const store = createStore(createInitialState());
  const ui = createUiStore({ settings: settings({ autosave: o.autosave }) });
  const kvStore = kv();
  const clock = { at: 10_000 };
  const opened: File[] = [];
  const services = {
    project: {
      serialize: (state: ProjectState) => new Blob([JSON.stringify({ format: 'repack', name: state.meta.name })]),
      open: async (file: File) => {
        opened.push(file);
        return { ok: false as const, fault: { code: 'DAMAGED' as const, detail: 'for the test' } };
      },
    },
    backup: backupStore(kvStore),
  } as unknown as AppServices;
  const ctx: Ctx = { store, ui, services };
  return {
    ctx,
    store: kvStore,
    clock,
    opened,
    run: (opts = {}) => installBackup(ctx, { now: () => clock.at, tickMs: 3_600_000, win: opts.win ?? null }),
  };
}

describe('the backup while the application runs (ui/backup.ts)', () => {
  it('keeps a copy when one is due, with the project and its name; nothing while it is not', async () => {
    const { ctx, clock, run, store } = makeCtxWithBackup();
    const backup = run();
    expect(store.data.size).toBe(0);
    ctx.store.dispatch({ type: 'meta/rename', name: 'Bottle' });
    backup.check();
    await new Promise((r) => setTimeout(r, 0));
    expect(store.data.size).toBe(1);
    const found = recoverableCopy(readBackupCopies(store))!;
    expect(found.name).toBe('Bottle');
    expect(found.project).toContain('"Bottle"');
    // Not due again before the interval has passed.
    clock.at += 60_000;
    backup.check();
    await new Promise((r) => setTimeout(r, 0));
    expect(store.data.size).toBe(1);
    backup.dispose();
  });

  it('copies nothing while the setting is off, or the project clean', async () => {
    const { ctx, run, store } = makeCtxWithBackup({ autosave: false });
    const backup = run();
    ctx.store.dispatch({ type: 'meta/rename', name: 'Bottle' });
    backup.check();
    await new Promise((r) => setTimeout(r, 0));
    expect(store.data.size).toBe(0);
    backup.dispose();
  });

  it('keeps only the last few copies, the oldest giving way', async () => {
    const { ctx, clock, run, store } = makeCtxWithBackup();
    const backup = run();
    ctx.store.dispatch({ type: 'meta/rename', name: 'Bottle' });
    for (let i = 0; i < BACKUP_COPIES + 2; i++) {
      backup.check();
      await new Promise((r) => setTimeout(r, 0));
      clock.at += 5 * 60_000;
    }
    expect(store.data.size).toBe(BACKUP_COPIES);
    backup.dispose();
  });

  it('a save clears the copies; a copy after it says what save it follows', async () => {
    const { ctx, clock, run, store } = makeCtxWithBackup();
    const backup = run();
    ctx.store.dispatch({ type: 'meta/rename', name: 'Bottle' });
    backup.check();
    await new Promise((r) => setTimeout(r, 0));
    expect(store.data.size).toBe(1);
    const savedAt = clock.at;
    ctx.store.dispatch({ type: 'meta/saved' });
    expect(store.data.size).toBe(0);
    // Still working after the save: the next copy, when it is due, carries the save it follows.
    ctx.store.dispatch({ type: 'meta/rename', name: 'Bottle 2' });
    clock.at += 5 * 60_000;
    backup.check();
    await new Promise((r) => setTimeout(r, 0));
    expect(recoverableCopy(readBackupCopies(store))!.savedAt).toBe(savedAt);
    backup.dispose();
  });

  it("the unsaved-changes question's Don't save clears the copies: the changes were deliberately discarded", async () => {
    const { ctx, run, store } = makeCtxWithBackup();
    const backup = run();
    ctx.store.dispatch({ type: 'meta/rename', name: 'Bottle' });
    backup.check();
    await new Promise((r) => setTimeout(r, 0));
    expect(store.data.size).toBe(1);
    let proceed = false;
    const q = cmd.unsavedQuestion(ctx, 'save first?', () => {
      proceed = true;
    });
    expect(q).not.toBeNull();
    q!.spec.options[2].run(false);
    expect(proceed).toBe(true);
    expect(store.data.size).toBe(0);
    backup.dispose();
  });

  it('a clean close clears the copies; a close with unsaved changes leaves them', async () => {
    const { ctx, run, store } = makeCtxWithBackup();
    const handlers: (() => void)[] = [];
    const win = {
      addEventListener: (_t: 'pagehide', fn: () => void) => void handlers.push(fn),
      removeEventListener: () => undefined,
    };
    const backup = run({ win });
    ctx.store.dispatch({ type: 'meta/rename', name: 'Bottle' });
    backup.check();
    await new Promise((r) => setTimeout(r, 0));
    expect(store.data.size).toBe(1);
    // The page goes away while the project still has unsaved changes: the copy is what recovery offers.
    handlers.forEach((fn) => fn());
    expect(store.data.size).toBe(1);
    // Saved, so clean: the same close takes the copy away.
    ctx.store.dispatch({ type: 'meta/saved' });
    handlers.forEach((fn) => fn());
    expect(store.data.size).toBe(0);
    backup.dispose();
  });
});

describe('the question at start (ui/backup.ts)', () => {
  it('asks about the copy left by a close with unsaved changes, in the language of the interface', async () => {
    const { ctx, store } = makeCtxWithBackup();
    writeBackupCopy(store, 0, copy({ name: 'Bottle', writtenAt: 1_000 }));
    expect(await offerBackupRecovery(ctx)).toBe(true);
    const prompt = ctx.ui.get().prompt!;
    expect(prompt.message).toContain('Bottle');
    expect(prompt.options.map((o) => o.label)).toEqual(['Recover', 'Discard']);
    // Discard clears the copy; nothing opens.
    prompt.options[1].run(false);
    expect(store.data.size).toBe(0);
    expect(ctx.store.get().meta.name).toBe('');
  });

  it('recovers through the same reader as Open: the copy as a project file', async () => {
    const { ctx, store, opened } = makeCtxWithBackup();
    writeBackupCopy(store, 1, copy({ name: 'Bottle', writtenAt: 1_000 }));
    await offerBackupRecovery(ctx);
    ctx.ui.get().prompt!.options[0].run(false);
    await new Promise((r) => setTimeout(r, 0));
    // The fake reader says the copy is damaged (it is not a real project file): the person hears it, the copy
    // is gone, and the empty project stays.
    expect(opened).toHaveLength(1);
    expect(opened[0].name).toBe('bottle.repack');
    expect(await opened[0].text()).toBe(copy().project);
    expect(store.data.size).toBe(0);
    // The question itself is closed by the header that draws it (widgets' confirmBox), not here.
  });

  it('asks nothing without a copy, or one a save already follows', async () => {
    const { ctx, store } = makeCtxWithBackup();
    expect(await offerBackupRecovery(ctx)).toBe(false);
    expect(ctx.ui.get().prompt).toBeNull();
    writeBackupCopy(store, 0, copy({ writtenAt: 1_000, savedAt: 2_000 }));
    expect(await offerBackupRecovery(ctx)).toBe(false);
    expect(ctx.ui.get().prompt).toBeNull();
  });
});
