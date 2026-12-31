import { sweepOldCopies } from "../install/exec.replace.ts";
import { liveBinPath } from "../install/live.binary.ts";
import { housekeep } from "../machine/housekeep.ts";
import { trash } from "../machine/trash.store.ts";

/** Expired trash batches are purged at dashboard start and this often (PLAN/18 §7.2). */
export const TRASH_PURGE_INTERVAL_MS = 6 * 60 * 60_000;

/**
 * Removes trash batches past their retention. `trash.purgeExpired` takes the machine lock itself (waiting its turn), so
 * many dashboards never race; it must not be wrapped in that lock again (the lock is not re-entrant). Never throws.
 * `oldCopies` removes replaced programs that were kept while something still ran from them.
 */
export async function trashPurgeTick(
  purge: () => Promise<number> = () => trash.purgeExpired(),
  sweep: () => Promise<unknown> = () => housekeep(),
  oldCopies: () => void = () => sweepOldCopies(liveBinPath()),
): Promise<void> {
  try {
    const n = await purge();
    if (n) console.log(`machine: purged ${n} expired trash batch${n === 1 ? "" : "es"}`);
  } catch (err) {
    console.error(`machine: trash purge failed: ${err instanceof Error ? err.message : String(err)}`);
  }
  try {
    oldCopies();
  } catch (err) {
    console.error(`machine: removing old program copies failed: ${err instanceof Error ? err.message : String(err)}`);
  }
  await sweep(); // autopilot housekeeping: it has its own 24 h throttle and autopilot switch, and never throws
}

/** Purges now and every TRASH_PURGE_INTERVAL_MS; null in read-only mode (nothing is written). */
export function startTrashPurgeLoop(readOnly: boolean, purge?: () => Promise<number>): ReturnType<typeof setInterval> | null {
  if (readOnly) return null;
  void trashPurgeTick(purge);
  return setInterval(() => void trashPurgeTick(purge), TRASH_PURGE_INTERVAL_MS);
}
