// One press tidies what only machines wrote: preview and run per area, then Undo puts exactly those batches back.
import type { CleanupId, RestoreResult } from "../../server/machine.types.ts";
import { TIDY_ITEMS } from "./machine.judge.ts";
import { machineError, previewCleanup, restoreBatch, runCleanup } from "./machine.ts";

export interface TidyResult { batches: string[]; moved: number; bytes: number; skipped: CleanupId[] }

/** Runs each asked item that is also in TIDY_ITEMS; a blocked or failing one is skipped and named, the others go on. */
export async function tidyUp(items: readonly CleanupId[], api = { preview: previewCleanup, run: runCleanup }): Promise<TidyResult> {
  const done: TidyResult = { batches: [], moved: 0, bytes: 0, skipped: [] };
  for (const item of TIDY_ITEMS.filter((i) => items.includes(i))) {
    try {
      const plan = await api.preview(item, "r");
      if (plan.blocked) done.skipped.push(item);
      else if (plan.count > 0) {
        const r = await api.run(plan.planId);
        if (r.moved > 0) done.batches.push(r.batch);
        done.moved += r.moved;
        done.bytes += r.bytes;
      }
    } catch (e) {
      console.warn(`tidy up of ${item} failed: ${machineError(e)}`);
      done.skipped.push(item);
    }
  }
  return done;
}

/** Restores every batch a tidy-up made; one that fails does not stop the rest and is reported as kept. */
export async function undoTidy(batches: readonly string[], restore: (batch: string) => Promise<RestoreResult> = restoreBatch): Promise<RestoreResult> {
  // Only the counts and reasons are read (restoreSummary); the trash list itself refetches after the write.
  const total: RestoreResult = { batches: [], totalBytes: 0, retentionDays: 0, restored: 0, kept: 0, skipped: [] };
  for (const batch of batches) {
    try {
      const r = await restore(batch);
      total.restored += r.restored;
      total.kept += r.kept;
      total.skipped.push(...r.skipped);
    } catch (e) {
      total.kept += 1;
      total.skipped.push({ reason: machineError(e), count: 1 });
    }
  }
  return total;
}
