import { fire, type SyncCtx } from "./tasks.sync.ts";
import { listTasks, runsOf } from "./tasks.store.ts";
import type { Task } from "./tasks.types.ts";

// A one-time clean-up: Review cards whose branch was merged before the host could see it ("merge not detected") move to Done.

/** The name this sweep is recorded under; a new rule gets a new name so it runs once of its own. */
export const MERGED_REVIEW_SWEEP = "review-merged-branches-v1";

/** Records that a sweep ran (the table is created here, outside the versioned steps, like the run index). */
function markDone(s: SyncCtx): void {
  s.db.run("INSERT OR IGNORE INTO task_sweeps (name, at) VALUES (?, ?)", [MERGED_REVIEW_SWEEP, s.now()]);
}

/** Every Review task, paged: the sweep must not stop at the board's page size. */
function reviewTasks(s: SyncCtx): Task[] {
  const out: Task[] = [];
  for (let cursor: string | undefined; ; ) {
    const page = listTasks(s.db, { status: ["review"], limit: 200, ...(cursor ? { cursor } : {}) });
    out.push(...page.items);
    if (!page.next) return out;
    cursor = page.next;
  }
}

/**
 * Moves each Review task whose branch is merged (or gone with its head in the base) to Done, once per database. A task without a
 * branch, or whose branch exists unmerged, stays. Returns how many moved; 0 when it already ran.
 */
export async function sweepMergedReview(s: SyncCtx): Promise<number> {
  s.db.run("CREATE TABLE IF NOT EXISTS task_sweeps (name TEXT PRIMARY KEY, at INTEGER NOT NULL)");
  if (s.db.query("SELECT 1 FROM task_sweeps WHERE name = ?").get(MERGED_REVIEW_SWEEP)) return 0;
  let moved = 0;
  for (const t of reviewTasks(s)) {
    if (!t.branch) continue;
    const head = runsOf(s.db, t.id).flatMap((r) => r.evidence?.commits ?? []).at(-1) ?? null;
    if (!(await s.git.branchMerged(t.cwd, t.branch, head))) continue;
    if (await fire(s, t.id, { kind: "completed" }, "host")) moved++;
  }
  markDone(s);
  if (moved) s.log(`tasks: ${moved} Review task${moved === 1 ? "" : "s"} with a merged branch moved to Done`);
  return moved;
}
