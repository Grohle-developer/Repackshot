// Automatic backup and recovery (phase U8, General ▸ Automatic recovery): every few
// minutes, while the project has unsaved changes, a copy of the project file is kept
// through the platform (the browser's storage on the web, the launcher's data folder on
// the desktop); a few copies, the oldest dropped. At the next start, a copy newer than
// any save of its project means the application closed with unsaved changes, and the
// person is offered to recover it. Pure decisions, no DOM and no storage: the timing
// here, the reading and the writing in io/backup.ts, the timer and the question in
// ui/backup.ts.

import type { Settings } from './settings';

/** How many copies are kept: one that a crash damaged never leaves the person without one. */
export const BACKUP_COPIES = 3;

/** The keys of the platform store the copies live in (`repackshot.autosave.<n>`). */
export function backupKey(slot: number): string {
  return `autosave.${Math.max(0, Math.min(BACKUP_COPIES - 1, Math.floor(slot)))}`;
}

/**
 * One kept copy. `project` is the `.repack` file as text (the same content Save writes);
 * `savedAt` is when the project was last saved to a file at the moment the copy was taken
 * (null: never in that session), `writtenAt` when the copy was made.
 */
export interface BackupCopy {
  name: string;
  savedAt: number | null;
  writtenAt: number;
  project: string;
}

/** A stored copy, or null when the slot is empty or holds something that is not one. */
export function validBackupCopy(raw: unknown): BackupCopy | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.name !== 'string' || r.name.length > 200) return null;
  if (typeof r.project !== 'string' || r.project.length === 0) return null;
  if (typeof r.writtenAt !== 'number' || !Number.isFinite(r.writtenAt) || r.writtenAt <= 0 || r.writtenAt >= 8.64e15) return null;
  // `savedAt` may be absent (a copy of a version that had none): the copy says the project was never saved.
  if (r.savedAt != null && (typeof r.savedAt !== 'number' || !Number.isFinite(r.savedAt) || r.savedAt <= 0)) return null;
  return { name: r.name, savedAt: (r.savedAt as number | null) ?? null, writtenAt: r.writtenAt, project: r.project };
}

/**
 * Whether a copy is due now: the setting is on, the project has unsaved changes, and the
 * interval has passed since the last one was due (`lastAt`, null: none yet — the first copy
 * is due at once). The caller says what it counts as the last one; the controller counts
 * every attempt, so a store that refuses a copy (a full browser storage) is tried again at
 * the next interval, not at every tick.
 */
export function shouldBackup(s: Pick<Settings, 'general.autosave' | 'general.autosaveMinutes'>, dirty: boolean, lastAt: number | null, now: number): boolean {
  if (!s['general.autosave'] || !dirty) return false;
  const interval = Math.max(1, s['general.autosaveMinutes']) * 60_000;
  return lastAt === null || now - lastAt >= interval;
}

/**
 * The copy to offer at start: the newest one that is newer than any save of its project
 * (the application closed with unsaved changes), or null when there is nothing to
 * recover. A copy that a save has already overtaken holds nothing the file does not:
 * not offered.
 */
export function recoverableCopy(copies: readonly (BackupCopy | null)[]): BackupCopy | null {
  let best: BackupCopy | null = null;
  for (const copy of copies) {
    if (!copy || copy.writtenAt <= (copy.savedAt ?? 0)) continue;
    if (!best || copy.writtenAt > best.writtenAt) best = copy;
  }
  return best;
}

/** The slot a new copy goes to: the empty one, or the one holding the oldest copy. */
export function nextSlot(copies: readonly (BackupCopy | null)[]): number {
  let oldest = -1;
  let oldestAt = Infinity;
  copies.forEach((copy, slot) => {
    const at = copy?.writtenAt ?? -1;
    if (at < oldestAt) {
      oldestAt = at;
      oldest = slot;
    }
  });
  return oldest < 0 ? 0 : oldest;
}
