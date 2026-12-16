import type { Database } from "bun:sqlite";
import { MAX_COMMENTS_PER_ITEM } from "./config.ts";
import { ownersOf } from "./tokens.store.ts";

/** Who is reading: a reader token (its project scope) or the admin (scope "*"). */
export interface Viewer { name: string; admin: boolean; projects: string[] }

export interface InboxItem {
  id: number; kind: string; title: string; status: string; project: string; projectName: string; machine: string; cmVersion: string;
  count: number; labels: string[]; claimedBy: string | null; claimedAt: number | null; createdAt: number; updatedAt: number;
}

export type Fail = { ok: false; status: number; code: string; error: string; extra?: Record<string, unknown> };
export type Outcome<T> = { ok: true; value: T } | Fail;
const fail = (status: number, code: string, error: string, extra?: Record<string, unknown>): Fail => ({ ok: false, status, code, error, extra });

const SUMMARY = `id, kind, title, status, project, (SELECT name FROM project_info WHERE project_info.project = feedback.project) AS project_name,
  machine, cm_version, count, labels, claimed_by, claimed_at, created_at, updated_at`;
type Raw = { id: number; kind: string; title: string; status: string; project: string; project_name: string | null; machine: string; cm_version: string; count: number; labels: string; claimed_by: string | null; claimed_at: number | null; created_at: number; updated_at: number };
const toItem = (r: Raw): InboxItem => ({ id: r.id, kind: r.kind, title: r.title, status: r.status, project: r.project, projectName: r.project_name ?? "", machine: r.machine, cmVersion: r.cm_version, count: r.count, labels: JSON.parse(r.labels) as string[], claimedBy: r.claimed_by, claimedAt: r.claimed_at, createdAt: r.created_at, updatedAt: r.updated_at });

/** SQL that limits rows to what `v` may see: the scope has "*", lists the project, or the token owns it. Items without a project are for "*" only. */
function visible(v: Viewer): { sql: string; args: string[] } {
  if (v.admin || v.projects.includes("*")) return { sql: "1 = 1", args: [] };
  const marks = v.projects.map(() => "?").join(",") || "NULL";
  return { sql: `(project <> '' AND (project IN (${marks}) OR project IN (SELECT project FROM project_owner WHERE token_name = ?)))`, args: [...v.projects, v.name] };
}

export const INBOX_STATUSES = ["new", "claimed", "done", "mine"] as const;
export interface InboxQuery { projects?: string[]; status?: (typeof INBOX_STATUSES)[number]; before?: number; limit: number }

/** Newest first, only what `v` may see; with no status filter spam and trashed items stay out. */
export function listInbox(db: Database, v: Viewer, q: InboxQuery): InboxItem[] {
  const vis = visible(v);
  const where = [vis.sql];
  const args: (string | number)[] = [...vis.args];
  if (q.projects?.length) { where.push(`project IN (${q.projects.map(() => "?").join(",")})`); args.push(...q.projects); }
  if (q.status === "mine") { where.push("status = 'claimed' AND claimed_by = ?"); args.push(v.name); }
  else if (q.status) { where.push("status = ?"); args.push(q.status); }
  else where.push("status NOT IN ('spam','trashed')");
  if (q.before !== undefined) { where.push("id < ?"); args.push(q.before); }
  return (db.query(`SELECT ${SUMMARY} FROM feedback WHERE ${where.join(" AND ")} ORDER BY id DESC LIMIT ?`).all(...args, q.limit) as Raw[]).map(toItem);
}

/** One visible item with body, occurrences and comments, or null (also when it exists but is not visible). */
export function getInbox(db: Database, v: Viewer, id: number) {
  const vis = visible(v);
  const raw = db.query(`SELECT ${SUMMARY}, body, os, note FROM feedback WHERE id = ? AND ${vis.sql}`).get(id, ...vis.args) as (Raw & { body: string; os: string; note: string | null }) | null;
  if (!raw) return null;
  const occurrences = (db.query("SELECT body, cm_version, os, created_at FROM occurrence WHERE feedback_id = ? ORDER BY id").all(id) as { body: string; cm_version: string; os: string; created_at: number }[])
    .map((o) => ({ body: o.body, cmVersion: o.cm_version, os: o.os, createdAt: o.created_at }));
  const comments = (db.query("SELECT id, author, body, created_at FROM comment WHERE feedback_id = ? ORDER BY id").all(id) as { id: number; author: string; body: string; created_at: number }[])
    .map((c) => ({ id: c.id, author: c.author, body: c.body, createdAt: c.created_at }));
  return { ...toItem(raw), body: raw.body, os: raw.os, note: raw.note, occurrences, comments };
}

interface Target { id: number; project: string; status: string; claimed_by: string | null }
const target = (db: Database, v: Viewer, id: number): Target | null => {
  const vis = visible(v);
  return db.query(`SELECT id, project, status, claimed_by FROM feedback WHERE id = ? AND ${vis.sql}`).get(id, ...vis.args) as Target | null;
};
const summary = (db: Database, id: number): InboxItem => toItem(db.query(`SELECT ${SUMMARY} FROM feedback WHERE id = ?`).get(id) as Raw);
const taken = (by: string | null) => fail(409, "taken", `taken by ${by ?? "someone"}`, { claimedBy: by });

/** A project with owners belongs to them: other readers (even with scope "*") may not take its items; the admin may. */
function ownerGate(db: Database, v: Viewer, project: string): Fail | null {
  if (v.admin) return null;
  const owners = ownersOf(db, project);
  return owners.length && !owners.includes(v.name) ? fail(403, "not-owner", `project is owned by ${owners.join(", ")}`, { owners }) : null;
}

/** The first reader to take an item of an unowned project becomes its owner, but only when the project is named in its own scope: a "*" scope must not lock out scoped readers. The admin never owns. */
function adopt(db: Database, v: Viewer, project: string, now: number): void {
  if (v.admin || !project || !v.projects.includes(project)) return;
  db.query("INSERT INTO project_owner (project, token_name, created_at) SELECT ?1, ?2, ?3 WHERE NOT EXISTS (SELECT 1 FROM project_owner WHERE project = ?1)").run(project, v.name, now);
}

/** Takes a new item atomically: the guarded UPDATE lets exactly one caller win; the loser gets 409 naming the holder. */
export function claimItem(db: Database, v: Viewer, id: number, now = Date.now()): Outcome<InboxItem> {
  return db.transaction((): Outcome<InboxItem> => {
    const t = target(db, v, id);
    if (!t) return fail(404, "not-found", "not found");
    // A taken item answers 409 naming the holder before ownership is checked, so the loser of a race learns who won.
    if (t.status !== "new") return t.status === "claimed" ? taken(t.claimed_by) : fail(409, "not-open", `item is ${t.status}`);
    const blocked = ownerGate(db, v, t.project);
    if (blocked) return blocked;
    const r = db.query("UPDATE feedback SET status = 'claimed', claimed_by = ?, claimed_at = ?, updated_at = ? WHERE id = ? AND status = 'new'").run(v.name, now, now, id);
    if (r.changes === 0) return fail(409, "not-open", "item changed, try again");
    adopt(db, v, t.project, now);
    return { ok: true, value: summary(db, id) };
  })();
}

/** Gives a claimed item back to the inbox: only its holder (or the admin) may. */
export function releaseItem(db: Database, v: Viewer, id: number, now = Date.now()): Outcome<InboxItem> {
  return db.transaction((): Outcome<InboxItem> => {
    const t = target(db, v, id);
    if (!t) return fail(404, "not-found", "not found");
    if (t.status !== "claimed") return fail(409, "not-claimed", `item is ${t.status}`);
    if (!v.admin && t.claimed_by !== v.name) return fail(403, "not-holder", `held by ${t.claimed_by ?? "someone"}`, { claimedBy: t.claimed_by });
    db.query("UPDATE feedback SET status = 'new', claimed_by = NULL, claimed_at = NULL, updated_at = ? WHERE id = ?").run(now, id);
    return { ok: true, value: summary(db, id) };
  })();
}

/** Marks an item done: the holder (or admin) for a claimed one; for a new one anyone allowed to take it (claim and resolve in one step). */
export function resolveItem(db: Database, v: Viewer, id: number, note: string | null, now = Date.now()): Outcome<InboxItem> {
  return db.transaction((): Outcome<InboxItem> => {
    const t = target(db, v, id);
    if (!t) return fail(404, "not-found", "not found");
    if (t.status === "claimed" && !v.admin && t.claimed_by !== v.name) return fail(403, "not-holder", `held by ${t.claimed_by ?? "someone"}`, { claimedBy: t.claimed_by });
    if (t.status === "new") {
      const blocked = ownerGate(db, v, t.project);
      if (blocked) return blocked;
    } else if (t.status !== "claimed") return fail(409, "not-open", `item is ${t.status}`);
    db.query("UPDATE feedback SET status = 'done', note = COALESCE(?, note), claimed_by = COALESCE(claimed_by, ?), claimed_at = COALESCE(claimed_at, ?), updated_at = ? WHERE id = ?").run(note, v.name, now, now, id);
    if (t.status === "new") adopt(db, v, t.project, now);
    return { ok: true, value: summary(db, id) };
  })();
}

/** Adds a comment to a visible item. */
export function commentItem(db: Database, v: Viewer, id: number, body: string, now = Date.now()): Outcome<{ id: number; author: string; body: string; createdAt: number }> {
  return db.transaction((): Outcome<{ id: number; author: string; body: string; createdAt: number }> => {
    if (!target(db, v, id)) return fail(404, "not-found", "not found");
    const n = (db.query("SELECT COUNT(*) AS n FROM comment WHERE feedback_id = ?").get(id) as { n: number }).n;
    if (n >= MAX_COMMENTS_PER_ITEM) return fail(409, "too-many-comments", `at most ${MAX_COMMENTS_PER_ITEM} comments per item`);
    const r = db.query("INSERT INTO comment (feedback_id, author, body, created_at) VALUES (?,?,?,?)").run(id, v.name, body, now);
    return { ok: true, value: { id: Number(r.lastInsertRowid), author: v.name, body, createdAt: now } };
  })();
}
