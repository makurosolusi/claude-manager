import type { Database } from "bun:sqlite";

// The audit log of message decisions: who let what through, turned it away or let it expire. It records ids and short reason
// codes only, never message text, and rows are dropped after AUDIT_KEEP_MS.

export type AuditActor = "owner" | "rule" | "system";
export interface AuditEntry { seq: number; at: number; actor: AuditActor; action: string; device: string | null; thread: string | null; msg: string | null; detail: string | null }
export interface AuditInput { actor: AuditActor; action: string; device?: string; thread?: string; msg?: string; detail?: string }

export const AUDIT_KEEP_MS = 180 * 86_400_000;
export const AUDIT_PAGE = 100;
/** `detail` is a reason code (for example "rate-limit"), so it is cut short: a caller can't smuggle a message in. */
const DETAIL_MAX = 80;

export function writeAudit(db: Database, e: AuditInput, now = Date.now()): void {
  db.query("INSERT INTO audit (at, actor, action, device, thread, msg, detail) VALUES (?, ?, ?, ?, ?, ?, ?)")
    .run(now, e.actor, e.action, e.device ?? null, e.thread ?? null, e.msg ?? null, e.detail ? e.detail.slice(0, DETAIL_MAX) : null);
}

/** Newest first; `before` is the seq of the last row of the previous page. */
export function listAudit(db: Database, before?: number, limit = AUDIT_PAGE): AuditEntry[] {
  const cap = Math.max(1, Math.min(limit, AUDIT_PAGE));
  return db.query("SELECT * FROM audit WHERE seq < ? ORDER BY seq DESC LIMIT ?").all(before ?? Number.MAX_SAFE_INTEGER, cap) as AuditEntry[];
}

export function pruneAudit(db: Database, now = Date.now()): void {
  db.query("DELETE FROM audit WHERE at < ?").run(now - AUDIT_KEEP_MS);
}
