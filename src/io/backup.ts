// Where the automatic backup's copies live (core/backup.ts): the platform's key-value
// store, which is the browser's localStorage on the web and the launcher's
// `state/<name>.json` in the data folder on the desktop (io/platform.ts). The store
// keeps JSON strings, so every copy is read and written as text; a store that is full,
// blocked or missing (a private window) keeps nothing and the application runs the same.

import { backupKey, BACKUP_COPIES, validBackupCopy, type BackupCopy } from '../core/backup';
import { PREFIX, type KeyValue } from './prefs';

/** Every copy the store holds, by slot; a slot that is empty or damaged reads as null. */
export function readBackupCopies(kv: KeyValue | null): (BackupCopy | null)[] {
  const out: (BackupCopy | null)[] = [];
  for (let slot = 0; slot < BACKUP_COPIES; slot++) {
    let raw: string | null = null;
    try {
      raw = kv?.getItem(PREFIX + backupKey(slot)) ?? null;
    } catch {
      raw = null;
    }
    if (raw === null) {
      out.push(null);
      continue;
    }
    try {
      out.push(validBackupCopy(JSON.parse(raw)));
    } catch {
      out.push(null);
    }
  }
  return out;
}

/** Writes one copy to its slot; false when the store refused or kept nothing. */
export function writeBackupCopy(kv: KeyValue | null, slot: number, copy: BackupCopy): boolean {
  if (!kv) return false;
  try {
    kv.setItem(PREFIX + backupKey(slot), JSON.stringify(copy));
    return true;
  } catch (err) {
    // Full or blocked storage: this copy is simply not kept.
    console.warn(`the automatic recovery copy could not be kept: ${err instanceof Error ? err.message : String(err)}`);
    return false;
  }
}

/** Removes every copy (a save, a deliberate discard, a clean close). */
export function clearBackupCopies(kv: KeyValue | null): void {
  if (!kv) return;
  for (let slot = 0; slot < BACKUP_COPIES; slot++) {
    try {
      kv.removeItem(PREFIX + backupKey(slot));
    } catch {
      // Left behind: harmless, it is overwritten by the next copy or never read again.
    }
  }
}

/**
 * The copies as a service the interface can reach (ui/ports.ts `BackupPort`; the interface never imports
 * io): what the platform's key-value store holds, written and cleared through it.
 */
export function backupStore(kv: KeyValue | null): { read(): (BackupCopy | null)[]; write(slot: number, copy: BackupCopy): boolean; clear(): void } {
  return {
    read: () => readBackupCopies(kv),
    write: (slot, copy) => writeBackupCopy(kv, slot, copy),
    clear: () => clearBackupCopies(kv),
  };
}
