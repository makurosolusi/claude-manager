import type { Database } from "bun:sqlite";
import { runsOf, subtasksOf } from "../tasks/tasks.store.ts";
import type { Task } from "../tasks/tasks.types.ts";
import type { ReportRecord } from "../verify/verify.types.ts";

// Which of the owner's requests closed as done changed a screen and keep no picture of it. Each is named once, ever.

export function unpictured(d: { db: Database; record: (key: string, rid: string) => ReportRecord | null; log: (line: string) => void }, closed: readonly Task[]): number[] {
  const out: number[] = [];
  for (const t of closed) {
    if (t.source !== "owner" || t.parentId !== null) continue;
    try {
      d.db.run("CREATE TABLE IF NOT EXISTS proof_asks(task_id INTEGER PRIMARY KEY)");
      const family = [t.id, ...subtasksOf(d.db, t.id).map((s) => s.id)];
      if (d.db.query("SELECT 1 FROM task_proofs WHERE task_id IN (SELECT value FROM json_each(?)) LIMIT 1").get(JSON.stringify(family))) continue;
      const screen = family.some((id) => runsOf(d.db, id).some((r) => r.rid && d.record(r.managerId, r.rid)?.screen));
      if (screen && d.db.run("INSERT OR IGNORE INTO proof_asks (task_id) VALUES (?)", [t.id]).changes) out.push(t.id);
    } catch (err) {
      // The close has happened: only the reminder is lost.
      d.log(`proofs: looking for the picture of T-${t.id} after its close failed: ${(err as Error).message}`);
    }
  }
  return out;
}
