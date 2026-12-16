import type { Database } from "bun:sqlite";
import type { ItemFilter, ListQuery, SortKey } from "./validate.items.ts";

const DAY_MS = 24 * 60 * 60 * 1000;
/** Sort keys to columns; the only text ever put into ORDER BY. */
const SORT_COL: Record<SortKey, string> = { createdAt: "created_at", updatedAt: "updated_at", count: "count" };

const SUMMARY_COLS = "id, kind, title, status, project, machine, cm_version, os, count, labels, note, claimed_by, claimed_at, trashed_at, group_id, category, priority, assigned_to, created_at, updated_at";
const FULL_COLS = `${SUMMARY_COLS}, body, device, fingerprint, client_id`;

interface Raw {
  id: number; kind: string; title: string; status: string; project: string; machine: string; cm_version: string; os: string; count: number; labels: string;
  note: string | null; claimed_by: string | null; claimed_at: number | null; trashed_at: number | null; created_at: number; updated_at: number;
  group_id: number | null; category: string | null; priority: string | null; assigned_to: string | null;
  body?: string; device?: string; fingerprint?: string; client_id?: string | null;
}

/** An item as the admin sees it. The list leaves out body, device, fingerprint and clientId; export and PATCH include them. Never any hash. */
export interface AdminItem {
  id: number; kind: string; title: string; status: string; project: string; machine: string; cmVersion: string; os: string; count: number; labels: string[];
  note: string | null; claimedBy: string | null; claimedAt: number | null; trashedAt: number | null; createdAt: number; updatedAt: number;
  groupId: number | null; category: string | null; priority: string | null; assignedTo: string | null;
  body?: string; device?: string; fingerprint?: string; clientId?: string | null;
}

const toItem = (r: Raw): AdminItem => ({
  id: r.id, kind: r.kind, title: r.title, status: r.status, project: r.project, machine: r.machine, cmVersion: r.cm_version, os: r.os, count: r.count,
  labels: JSON.parse(r.labels) as string[], note: r.note, claimedBy: r.claimed_by, claimedAt: r.claimed_at, trashedAt: r.trashed_at, createdAt: r.created_at, updatedAt: r.updated_at,
  groupId: r.group_id, category: r.category, priority: r.priority, assignedTo: r.assigned_to,
  ...(r.body === undefined ? {} : { body: r.body, device: r.device, fingerprint: r.fingerprint, clientId: r.client_id ?? null }),
});

/** Escapes LIKE wildcards so a search for `50%` matches the text, not everything. */
const likeOf = (q: string) => `%${q.replace(/[\\%_]/g, "\\$&")}%`;

/**
 * The WHERE clause for a filter. Trashed items are out unless the filter asks for status trashed; `everything` (export) keeps them in.
 * Parameterized: values only ever travel as arguments.
 */
export function whereOf(f: ItemFilter, now: number, everything = false): { sql: string; args: (string | number)[] } {
  const where: string[] = ["1 = 1"];
  const args: (string | number)[] = [];
  if (f.status) { where.push("status = ?"); args.push(f.status); }
  else if (!everything) where.push("status <> 'trashed'");
  if (f.kind) { where.push("kind = ?"); args.push(f.kind); }
  if (f.project) { where.push("project = ?"); args.push(f.project); }
  if (f.machine) { where.push("machine = ?"); args.push(f.machine); }
  if (f.category) { where.push("category = ?"); args.push(f.category); }
  if (f.priority) { where.push("priority = ?"); args.push(f.priority); }
  if (f.assignedTo) { where.push("assigned_to = ?"); args.push(f.assignedTo); }
  if (f.groupId) { where.push("group_id = ?"); args.push(f.groupId); }
  if (f.label) { where.push("EXISTS (SELECT 1 FROM json_each(feedback.labels) WHERE value = ?)"); args.push(f.label); }
  if (f.q) { where.push("(title LIKE ? ESCAPE '\\' OR body LIKE ? ESCAPE '\\')"); args.push(likeOf(f.q), likeOf(f.q)); }
  if (f.olderThanDays !== undefined) { where.push("updated_at < ?"); args.push(now - f.olderThanDays * DAY_MS); }
  return { sql: where.join(" AND "), args };
}

const encodeCursor = (q: ListQuery, value: number, id: number) => Buffer.from(JSON.stringify([q.sort, q.order, value, id])).toString("base64url");

/** The `[value, id]` a cursor points after, or null when it is malformed or was made for another sort or order. */
export function decodeCursor(cursor: string, q: ListQuery): [number, number] | null {
  try {
    const v = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")) as unknown;
    if (!Array.isArray(v) || v.length !== 4 || v[0] !== q.sort || v[1] !== q.order || !Number.isInteger(v[2]) || !Number.isInteger(v[3])) return null;
    return [v[2] as number, v[3] as number];
  } catch {
    return null;
  }
}

/** One page, sorted by the chosen column with the id as tie-break; `nextCursor` is null on the last page. */
export function listItems(db: Database, q: ListQuery, after: [number, number] | null, now = Date.now()): { items: AdminItem[]; nextCursor: string | null } {
  const w = whereOf(q.filter, now);
  const col = SORT_COL[q.sort];
  const dir = q.order === "asc" ? "ASC" : "DESC";
  if (after) { w.sql += ` AND (${col}, id) ${q.order === "asc" ? ">" : "<"} (?, ?)`; w.args.push(...after); }
  const rows = db.query(`SELECT ${SUMMARY_COLS} FROM feedback WHERE ${w.sql} ORDER BY ${col} ${dir}, id ${dir} LIMIT ?`).all(...w.args, q.limit + 1) as Raw[];
  const page = rows.slice(0, q.limit);
  const last = page[page.length - 1];
  const next = rows.length > q.limit && last ? encodeCursor(q, q.sort === "createdAt" ? last.created_at : q.sort === "updatedAt" ? last.updated_at : last.count, last.id) : null;
  return { items: page.map(toItem), nextCursor: next };
}

/** One full item (with body), or null. */
export function getAdminItem(db: Database, id: number): AdminItem | null {
  const r = db.query(`SELECT ${FULL_COLS} FROM feedback WHERE id = ?`).get(id) as Raw | null;
  return r ? toItem(r) : null;
}

/** The next `limit` full items after id `afterId`, oldest first, for the streamed export (trashed items included unless the filter says otherwise). */
export function exportBatch(db: Database, f: ItemFilter, afterId: number, limit: number, now = Date.now()): AdminItem[] {
  const w = whereOf(f, now, true);
  return (db.query(`SELECT ${FULL_COLS} FROM feedback WHERE ${w.sql} AND id > ? ORDER BY id LIMIT ?`).all(...w.args, afterId, limit) as Raw[]).map(toItem);
}

/** How many items match, and up to `limit` of them (newest first) as a preview. */
export function previewMatches(db: Database, f: ItemFilter, limit: number, now = Date.now()): { count: number; samples: AdminItem[] } {
  const w = whereOf(f, now);
  const count = (db.query(`SELECT COUNT(*) AS n FROM feedback WHERE ${w.sql}`).get(...w.args) as { n: number }).n;
  const samples = (db.query(`SELECT ${SUMMARY_COLS} FROM feedback WHERE ${w.sql} ORDER BY id DESC LIMIT ?`).all(...w.args, limit) as Raw[]).map(toItem);
  return { count, samples };
}
