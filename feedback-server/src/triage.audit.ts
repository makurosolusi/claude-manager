import type { Database } from "bun:sqlite";

/** Who did it: the admin, the server's own heuristics, or a rule by id. */
export type Actor = "admin" | "system" | `rule:${number}`;

export interface AuditEntry { id: number; at: number; actor: string; itemId: number | null; action: string; detail: unknown }

/** Appends one audit row. Call it inside the transaction of the change it describes. */
export function writeAudit(db: Database, actor: Actor, itemId: number | null, action: string, detail: Record<string, unknown> = {}, now = Date.now()): void {
  db.query("INSERT INTO audit (at, actor, item_id, action, detail) VALUES (?,?,?,?,?)").run(now, actor, itemId, action, JSON.stringify(detail));
}

/** Audit rows for several items at once (one statement), same action and detail for each. */
export function writeAuditMany(db: Database, actor: Actor, itemIds: number[], action: string, detail: Record<string, unknown> = {}, now = Date.now()): void {
  for (const id of itemIds) writeAudit(db, actor, id, action, detail, now);
}

/** One page of the audit log, newest first; `before` is an id cursor and `itemId` narrows it to one item. */
export function listAudit(db: Database, q: { itemId?: number; before?: number; limit: number }): { entries: AuditEntry[]; nextBefore: number | null } {
  const where: string[] = ["1 = 1"];
  const args: number[] = [];
  if (q.itemId !== undefined) { where.push("item_id = ?"); args.push(q.itemId); }
  if (q.before !== undefined) { where.push("id < ?"); args.push(q.before); }
  const rows = db.query(`SELECT id, at, actor, item_id, action, detail FROM audit WHERE ${where.join(" AND ")} ORDER BY id DESC LIMIT ?`).all(...args, q.limit + 1) as { id: number; at: number; actor: string; item_id: number | null; action: string; detail: string }[];
  const page = rows.slice(0, q.limit);
  return {
    entries: page.map((r) => ({ id: r.id, at: r.at, actor: r.actor, itemId: r.item_id, action: r.action, detail: JSON.parse(r.detail) as unknown })),
    nextBefore: rows.length > q.limit ? page[page.length - 1]!.id : null,
  };
}
