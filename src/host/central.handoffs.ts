import type { Database } from "bun:sqlite";
import { shortLine } from "./central.overview.ts";
import type { CentralHandoff } from "./host.types.ts";

// #490 The work Central handed out (docs/plans/central-page.md): one row per `central.delegate`, stamped with that manager's
// reports. Text and report titles are masked before they are stored.

export const HANDOFFS_MAX = 20;
export const HANDOFF_KEEP_MS = 90 * 24 * 3_600_000;

export interface NewHandoff {
  at: number; project: string; cwd: string; managerId: string; text: string; inboxIds: number[]; delivered: CentralHandoff["delivered"];
}

export function addHandoff(db: Database, h: NewHandoff): void {
  db.query("INSERT INTO central_handoffs (at, project, cwd, manager_id, text, inbox_ids, delivered) VALUES (?, ?, ?, ?, ?, ?, ?)")
    .run(h.at, h.project, h.cwd, h.managerId, shortLine(h.text), JSON.stringify(h.inboxIds), h.delivered);
}

/** A report belongs to that manager's latest handoff; nothing happens when it was handed none. */
export function stampReport(db: Database, managerId: string, report: { kind: string; title: string; at: number }): void {
  db.query(`UPDATE central_handoffs SET report_kind = ?, report_title = ?, report_at = ?
    WHERE id = (SELECT id FROM central_handoffs WHERE manager_id = ? ORDER BY id DESC LIMIT 1)`)
    .run(report.kind, shortLine(report.title), report.at, managerId);
}

interface Row {
  id: number; at: number; project: string; managerId: string; text: string; inboxIds: string; delivered: CentralHandoff["delivered"];
  reportKind: string | null; reportTitle: string | null; reportAt: number | null;
}

/** The newest handoffs, each with the tasks its owner requests were filed as; rows older than HANDOFF_KEEP_MS are deleted. */
export function listHandoffs(db: Database, now: number): CentralHandoff[] {
  db.query("DELETE FROM central_handoffs WHERE at < ?").run(now - HANDOFF_KEEP_MS);
  const rows = db.query<Row, [number]>(`SELECT id, at, project, manager_id AS managerId, text, inbox_ids AS inboxIds, delivered,
    report_kind AS reportKind, report_title AS reportTitle, report_at AS reportAt FROM central_handoffs ORDER BY id DESC LIMIT ?`).all(HANDOFFS_MAX);
  const tasks = db.query<{ id: number; status: string }, [string]>(`SELECT DISTINCT t.id, t.status FROM task_inbox i JOIN tasks t ON t.id = i.task_id
    WHERE i.id IN (SELECT value FROM json_each(?)) ORDER BY t.id`);
  return rows.map((r) => ({
    id: r.id, at: r.at, project: shortLine(r.project), managerId: r.managerId, text: r.text, delivered: r.delivered,
    tasks: tasks.all(r.inboxIds),
    report: r.reportKind === null ? null : { kind: r.reportKind, title: r.reportTitle!, at: r.reportAt! },
  }));
}
