import type { Database } from "bun:sqlite";
import { hostname } from "node:os";
import pkg from "../../package.json" with { type: "json" };
import { immediate } from "./nodes.db.ts";
import { CliError } from "../cli.error.ts";
import { maskText } from "../claude/secret.mask.ts";
import {
  KINDS, OUTBOX_ROW_CAP, PROGRESS_GAP_MS, PROTOCOL, REFS_MAX, REF_MAX, REPORT_BODY_MAX, REPORT_REPEAT_MS, RETENTION_DAYS, THREAD_ID_RE, TITLE_MAX,
  type Envelope, type Kind, type OutboxItem,
} from "./nodes.types.ts";
import { readRole } from "./nodes.role.ts";
import { cleanLabel } from "../control/peer.identity.ts";
import { nodeSendsMilestones, offerMilestone } from "../telegram/telegram.milestone.ts";

const DAY_MS = 86_400_000;
const MIN_MS = 60_000;

/** `telegram`: the owner's 2–4 line Telegram text of a milestone; `milestone`: a progress report that is one (telegram.milestone.ts). */
export interface ReportInput { kind: string; title: string; body?: string; refs?: string[]; managerId?: string; project?: string; label?: string; thread?: string; telegram?: string; milestone?: boolean }

export interface Row { rowid: number; id: string; v: number; kind: Kind; title: string; body: string; refs: string; managerId: string | null; label: string | null; project: string | null; thread: string | null; createdAt: number; tgSentAt: number | null; tg: string | null; tgTo: string | null }

export const toItem = (r: Row): OutboxItem => ({
  id: r.id, v: r.v, kind: r.kind, title: r.title, body: r.body, refs: JSON.parse(r.refs) as string[],
  ...(r.managerId ? { managerId: r.managerId } : {}), ...(r.label ? { label: r.label } : {}), ...(r.project ? { project: r.project } : {}), ...(r.thread ? { thread: r.thread } : {}), createdAt: r.createdAt, rowid: r.rowid,
  ...(r.tgSentAt !== null ? { tgSentAt: r.tgSentAt } : {}), ...(r.tg === "central" ? { tg: "central" as const } : {}),
});

const insert = (db: Database, kind: Kind, title: string, body: string, refs: string[], managerId: string | undefined, project: string | undefined, now: number): number => {
  const res = db.run(
    "INSERT INTO outbox (id, v, kind, title, body, refs, managerId, project, createdAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
    [Bun.randomUUIDv7(), PROTOCOL, kind, title, body, JSON.stringify(refs), managerId ?? null, project ?? null, now],
  );
  return Number(res.lastInsertRowid);
};

/** Highest rowid ever assigned (AUTOINCREMENT keeps it after rows are pruned). */
const topRowid = (db: Database): number =>
  db.query<{ s: number | null }, []>("SELECT seq AS s FROM sqlite_sequence WHERE name = 'outbox'").get()?.s ?? 0;

/** Highest ack among the principals role.json lists; a row in `followers` for anyone else counts for nothing. */
export function listedAck(db: Database): number {
  const ids = (readRole()?.principals ?? []).map((p) => p.id);
  return db.query<{ m: number }, [string]>("SELECT COALESCE(MAX(ackedRowid), 0) AS m FROM followers WHERE principalId IN (SELECT value FROM json_each(?))").get(JSON.stringify(ids))!.m;
}

/** The first principal in role.json order whose Central speaks here (the one news is handed to), or null. */
export function centralPrincipal(db: Database): string | null {
  const speaking = new Set(db.query<{ principalId: string }, []>("SELECT principalId FROM followers WHERE central = 1").all().map((r) => r.principalId));
  return readRole()?.principals.find((p) => speaking.has(p.id))?.id ?? null;
}

/** True when this is a node and no principal role.json lists was seen in the last `min` minutes. */
export function principalsUnseen(db: Database, min: number, now: number): boolean {
  const role = readRole();
  if (!role) return false;
  const ids = JSON.stringify(role.principals.map((p) => p.id));
  return db.query<{ c: number }, [string, number]>("SELECT COUNT(*) AS c FROM followers WHERE principalId IN (SELECT value FROM json_each(?)) AND lastSeenAt > ?").get(ids, now - min * MIN_MS)!.c === 0;
}

/** Drops rows past retention or the row cap, then appends an alert when any of them was never delivered. */
export function prune(db: Database, now: number): void {
  const maxAck = listedAck(db);
  const top = db.query<{ m: number }, []>("SELECT COALESCE(MAX(rowid), 0) AS m FROM outbox").get()!.m;
  const where = "createdAt < ? OR rowid <= ?";
  const args = [now - RETENTION_DAYS * DAY_MS, top - OUTBOX_ROW_CAP];
  const lost = db.query<{ n: number }, number[]>(`SELECT COUNT(*) AS n FROM outbox WHERE (${where}) AND rowid > ?`).get(...args, maxAck)!.n;
  db.run(`DELETE FROM outbox WHERE ${where}`, args);
  if (lost > 0) insert(db, "alert", `outbox full: ${lost} undelivered reports dropped`, "", [], undefined, undefined, now);
}

/** A note for the caller when a body is longer than a new report may be, else null. */
export function bodyCutNote(body?: string): string | null {
  return body !== undefined && body.length > REPORT_BODY_MAX ? `body cut to ${REPORT_BODY_MAX} characters` : null;
}

const hhmm = (ms: number): string => new Date(ms).toTimeString().slice(0, 5);

/** The newest report (handed-over news, `tg` set, is none) of the same kind, title and sender (manager, else project) within the repeat window; its rowid or null. */
function repeatOf(db: Database, kind: string, title: string, managerId: string | undefined, project: string | undefined, now: number): number | null {
  const who = managerId !== undefined ? "managerId = ?" : "managerId IS NULL AND project IS ?";
  const row = db.query<{ rowid: number }, [string, string, string | null, number]>(
    `SELECT rowid FROM outbox WHERE kind = ? AND title = ? AND ${who} AND createdAt > ? AND tg IS NULL ORDER BY rowid DESC LIMIT 1`,
  ).get(kind, title, managerId ?? project ?? null, now - REPORT_REPEAT_MS);
  return row?.rowid ?? null;
}

/** Refuses a progress report that is not a milestone when the same sender sent one within PROGRESS_GAP_MS. */
function guardProgress(db: Database, managerId: string | undefined, project: string | undefined, now: number): void {
  const who = managerId !== undefined ? "managerId = ?" : "managerId IS NULL AND project IS ?";
  const last = db.query<{ createdAt: number }, [string | null]>(
    `SELECT createdAt FROM outbox WHERE kind = 'progress' AND ${who} AND tg IS NULL ORDER BY rowid DESC LIMIT 1`,
  ).get(managerId ?? project ?? null);
  if (!last || now - last.createdAt >= PROGRESS_GAP_MS) return;
  throw new CliError(`progress was reported ${Math.max(1, Math.round((now - last.createdAt) / MIN_MS))} min ago; next at ${hhmm(last.createdAt + PROGRESS_GAP_MS)}, or use --milestone for a real milestone`);
}

/** Validates, masks and caps one report, stores it and prunes the outbox; returns the stored item. A repeat of a recent report returns that one; a hurried progress report throws. */
export function appendReport(db: Database, input: ReportInput, now = Date.now()): OutboxItem {
  if (!(KINDS as readonly string[]).includes(input.kind)) throw new CliError(`unknown report kind "${String(input.kind).slice(0, 40)}"; expected one of ${KINDS.join(", ")}`);
  const title = maskText((input.title ?? "").trim(), { prose: true }).text.slice(0, TITLE_MAX);
  if (!title) throw new CliError("report title is required");
  const body = maskText(input.body ?? "", { prose: true }).text.slice(0, REPORT_BODY_MAX);
  const refs = (input.refs ?? []).slice(0, REFS_MAX).map((r) => maskText(String(r), { prose: true }).text.slice(0, REF_MAX));
  const thread = input.thread?.trim() || undefined;
  if (thread !== undefined && !THREAD_ID_RE.test(thread)) throw new CliError("thread must be a report id (letters, digits . _ : -, at most 64)");
  const rowid = immediate(db, () => {
    const repeat = repeatOf(db, input.kind, title, input.managerId, input.project, now);
    if (repeat !== null) return repeat;
    if (input.kind === "progress" && input.milestone !== true) guardProgress(db, input.managerId, input.project, now);
    const id = insert(db, input.kind as Kind, title, body, refs, input.managerId, input.project, now);
    const label = cleanLabel(input.label);
    if (label) db.run("UPDATE outbox SET label = ? WHERE rowid = ?", [label, id]);
    if (thread) db.run("UPDATE outbox SET thread = ? WHERE rowid = ?", [thread, id]);
    const reportId = db.query<{ id: string }, [number]>("SELECT id FROM outbox WHERE rowid = ?").get(id)!.id;
    const telegram = input.telegram === undefined ? undefined : maskText(input.telegram, { prose: true }).text;
    offerMilestone(db, { rowid: id, id: reportId, kind: input.kind, milestone: input.milestone, title, body, telegram }, now);
    prune(db, now);
    return id;
  });
  return toItem(db.query<Row, [number]>("SELECT * FROM outbox WHERE rowid = ?").get(rowid)!);
}

/** Records that a principal is following, and the highest rowid it confirmed (clamped to the newest rowid that exists); `touch` false leaves lastSeenAt alone. */
export function recordSeen(db: Database, principalId: string, ackedRowid = 0, now = Date.now(), touch = true): void {
  db.run(
    `INSERT INTO followers (principalId, ackedRowid, lastSeenAt) VALUES (?1, ?2, ?3)
     ON CONFLICT (principalId) DO UPDATE SET ackedRowid = MAX(ackedRowid, ?2), lastSeenAt = CASE WHEN ?4 THEN ?3 ELSE lastSeenAt END`,
    [principalId, Math.min(ackedRowid, topRowid(db)), now, touch ? 1 : 0],
  );
}

/** `reader`: who gets the envelope, when that is not also the principal whose `since` is recorded as seen. */
export interface ReadOpts { since: number; instance?: string; principalId?: string; reader?: string; limit: number }

/** One envelope of items after `since`. A foreign instance restarts at 0 (`reset`); expired rows give a `gap`. */
export function readSince(db: Database, o: ReadOpts, now = Date.now()): Envelope {
  const meta = db.query<{ value: string }, [string]>("SELECT value FROM meta WHERE key = ?");
  const instanceId = meta.get("instanceId")!.value;
  const reset = o.instance !== undefined && o.instance !== instanceId;
  const since = reset ? 0 : Math.max(0, o.since);
  const min = db.query<{ m: number | null }, []>("SELECT MIN(rowid) AS m FROM outbox").get()!.m;
  const gap = min !== null && since < min - 1 ? { after: since, before: min } : undefined;
  const rows = db.query<Row, [number, number]>("SELECT * FROM outbox WHERE rowid > ? ORDER BY rowid LIMIT ?").all(since, o.limit);
  if (o.principalId && !reset && readRole()?.principals.some((p) => p.id === o.principalId)) recordSeen(db, o.principalId, since, now);
  const own = nodeSendsMilestones(db, rows.map((r) => r.rowid));
  // News handed to another principal is, to this reader, not its to relay.
  const reader = o.reader ?? o.principalId;
  const notTheirs = (r: Row) => own.has(r.rowid) || (r.tg === "central" && r.tgTo !== reader);
  return {
    protocol: PROTOCOL, nodeVersion: pkg.version, instanceId, nodeName: readRole()?.nodeName ?? hostname(),
    items: rows.map((r) => (notTheirs(r) ? { ...toItem(r), tg: "node" as const } : toItem(r))), ...(reset ? { reset } : {}), ...(gap ? { gap } : {}),
  };
}
