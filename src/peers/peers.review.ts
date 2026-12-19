import type { Database } from "bun:sqlite";
import { writeAudit, type AuditActor } from "./peers.audit.ts";
import { setBlocked } from "./peers.contacts.ts";
import type { Perms } from "./peers.perms.ts";

// The review queue for messages from friends' devices: a message waits here before it may wake a manager. The decision on
// arrival and the allowed moves are pure; the DB helpers apply them, and every move writes an audit row (ids and codes, never text).

export type ReviewState = "waiting" | "forwarded" | "redirected" | "rejected" | "expired" | "limited";
export type ReviewAction = "forward" | "redirect" | "reject" | "expire";
export interface ReviewRow { fromDevice: string; msgId: string; threadId: string; target: string; toHandle: string | null; state: ReviewState; at: number; expiresAt: number; decidedAt: number | null; decidedBy: AuditActor | null }

export const DAY_MS = 86_400_000;
/** Messages one friend's device may send per hour before they are turned away as "limited". */
export const REVIEW_RATE_PER_HOUR = 30;
/** At most one audit row for "limited" arrivals per device in this time. */
export const LIMITED_AUDIT_GAP_MS = 3_600_000;
export const SETTINGS_KEY = "messages:settings";

export interface MessageSettings { talk: boolean; stopAll: boolean; expiryDays: number; managersOff: string[] }
export const DEFAULT_SETTINGS: MessageSettings = { talk: true, stopAll: false, expiryDays: 7, managersOff: [] };

/** The stored settings over the defaults; a missing or damaged row, or a bad field, means the default. */
export function messageSettings(db: Database): MessageSettings {
  const row = db.query("SELECT value FROM meta WHERE key = ?").get(SETTINGS_KEY) as { value: string } | null;
  if (!row) return { ...DEFAULT_SETTINGS, managersOff: [] };
  let o: Partial<Record<keyof MessageSettings, unknown>> = {};
  try {
    const v = JSON.parse(row.value) as unknown;
    if (v && typeof v === "object" && !Array.isArray(v)) o = v as typeof o;
  } catch {
    // a damaged row counts as missing: the defaults apply
  }
  return {
    talk: typeof o.talk === "boolean" ? o.talk : DEFAULT_SETTINGS.talk,
    stopAll: typeof o.stopAll === "boolean" ? o.stopAll : DEFAULT_SETTINGS.stopAll,
    expiryDays: typeof o.expiryDays === "number" && o.expiryDays >= 1 && Number.isFinite(o.expiryDays) ? o.expiryDays : DEFAULT_SETTINGS.expiryDays,
    managersOff: Array.isArray(o.managersOff) ? o.managersOff.filter((x): x is string => typeof x === "string") : [],
  };
}

export function saveMessageSettings(db: Database, patch: Partial<MessageSettings>): MessageSettings {
  const next = { ...messageSettings(db), ...patch };
  db.query("INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(SETTINGS_KEY, JSON.stringify(next));
  return next;
}

export interface ArrivalFacts { overLimit: boolean; threadRejected: boolean; threadApproved: boolean; ruleMatches: boolean }

/** Where a friend's message starts. First match wins: limited, thread rejected, thread approved or an always-allow rule, else waiting. */
export function decideArrival(f: ArrivalFacts): { state: ReviewState; by: AuditActor; reason: string } {
  if (f.overLimit) return { state: "limited", by: "system", reason: "rate-limit" };
  if (f.threadRejected) return { state: "rejected", by: "system", reason: "thread-rejected" };
  if (f.threadApproved) return { state: "forwarded", by: "rule", reason: "thread-approved" };
  if (f.ruleMatches) return { state: "forwarded", by: "rule", reason: "always-allow" };
  return { state: "waiting", by: "system", reason: "new" };
}

/** True when the contact's always-allow list names `target` (a handle) or "*". */
export const ruleMatches = (perms: Perms | null, target: string): boolean =>
  Array.isArray(perms?.autoForward) && perms.autoForward.some((h) => h === "*" || h === target);

/** The state an action leads to; only a waiting item can move. */
export function nextState(from: ReviewState, action: ReviewAction): ReviewState | null {
  if (from !== "waiting") return null;
  return action === "forward" ? "forwarded" : action === "redirect" ? "redirected" : action === "reject" ? "rejected" : "expired";
}

interface Row { from_device: string; msg_id: string; thread_id: string; target: string; to_handle: string | null; state: ReviewState; at: number; expires_at: number; decided_at: number | null; decided_by: AuditActor | null }
const toRow = (r: Row): ReviewRow => ({ fromDevice: r.from_device, msgId: r.msg_id, threadId: r.thread_id, target: r.target, toHandle: r.to_handle, state: r.state, at: r.at, expiresAt: r.expires_at, decidedAt: r.decided_at, decidedBy: r.decided_by });

export function getReview(db: Database, fromDevice: string, msgId: string): ReviewRow | null {
  const r = db.query("SELECT * FROM review WHERE from_device = ? AND msg_id = ?").get(fromDevice, msgId) as Row | null;
  return r ? toRow(r) : null;
}

/** Items in `state` (waiting by default), oldest first. */
export const listReview = (db: Database, state: ReviewState = "waiting"): ReviewRow[] =>
  (db.query("SELECT * FROM review WHERE state = ? ORDER BY at, msg_id").all(state) as Row[]).map(toRow);

export interface Arrival { from: string; id: string; thread: string; target: string; perms: Perms | null; overLimit?: boolean }

/**
 * Records a friend's message and decides its arrival state. A message seen before returns its stored state and writes nothing
 * (a replayed envelope). The caller wakes a manager only on "forwarded".
 */
export function enqueue(db: Database, a: Arrival, now = Date.now()): ReviewState {
  return db.transaction(() => {
    const seen = getReview(db, a.from, a.id);
    if (seen) return seen.state;
    const t = db.query("SELECT rejected_at FROM threads WHERE id = ?").get(a.thread) as { rejected_at: number | null } | null;
    const d = decideArrival({ overLimit: a.overLimit === true, threadRejected: t?.rejected_at != null, threadApproved: isApproved(db, a.thread, a.from, a.target), ruleMatches: ruleMatches(a.perms, a.target) });
    const expires = now + messageSettings(db).expiryDays * DAY_MS;
    const decided = d.state === "waiting";
    db.query("INSERT INTO review (from_device, msg_id, thread_id, target, state, at, expires_at, decided_at, decided_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(a.from, a.id, a.thread, a.target, d.state, now, expires, decided ? null : now, decided ? null : d.by);
    // A flood writes at most one "limited" audit row per device per hour; the review row above still records each message.
    const quiet = d.state === "limited" && db.query("SELECT 1 FROM audit WHERE action = 'arrive-limited' AND device = ? AND at > ?").get(a.from, now - LIMITED_AUDIT_GAP_MS) !== null;
    if (!quiet) writeAudit(db, { actor: d.by, action: `arrive-${d.state}`, device: a.from, thread: a.thread, msg: a.id, detail: d.reason }, now);
    return d.state;
  })();
}

/** Moves a waiting item to the state `action` leads to, with the audit row; null when the item is missing or no longer waiting. */
function decide(db: Database, from: string, id: string, action: ReviewAction, by: AuditActor, now: number, extra: { toHandle?: string; detail?: string } = {}): ReviewRow | null {
  return db.transaction(() => {
    const cur = getReview(db, from, id);
    const to = cur ? nextState(cur.state, action) : null;
    if (!cur || !to) return null;
    db.query("UPDATE review SET state = ?, to_handle = COALESCE(?, to_handle), decided_at = ?, decided_by = ? WHERE from_device = ? AND msg_id = ? AND state = 'waiting'")
      .run(to, extra.toHandle ?? null, now, by, from, id);
    writeAudit(db, { actor: by, action: `${action}${extra.detail === "block" ? "-block" : ""}`, device: from, thread: cur.threadId, msg: id, detail: extra.detail ?? extra.toHandle }, now);
    return getReview(db, from, id);
  })();
}

/** True when the owner let a message of `device` through in `thread` to `target`: that device's later messages there to that manager pass (no other device's, no other manager's). */
export const isApproved = (db: Database, thread: string, device: string, target: string): boolean =>
  db.query("SELECT 1 FROM review_approvals WHERE thread_id = ? AND device = ? AND target = ?").get(thread, device, target) !== null;

/** Lets a waiting message through (the owner's call) and approves its thread for that device, so its later messages in it pass. */
export function forward(db: Database, from: string, id: string, now = Date.now()): ReviewRow | null {
  const r = decide(db, from, id, "forward", "owner", now);
  if (r) db.query("INSERT OR REPLACE INTO review_approvals (thread_id, device, at, target) VALUES (?, ?, ?, ?)").run(r.threadId, from, now, r.target);
  return r;
}

/** Sends a waiting message to another manager `to` (a handle) and adds that manager to the thread, when the thread exists. */
export function redirect(db: Database, from: string, id: string, to: string, now = Date.now()): ReviewRow | null {
  const r = decide(db, from, id, "redirect", "owner", now, { toHandle: to });
  if (r) db.query("INSERT OR IGNORE INTO members (thread_id, handle) SELECT id, ? FROM threads WHERE id = ?").run(to, r.threadId);
  return r;
}

/** Turns a waiting message away and marks its thread rejected, so later messages in it are rejected on arrival. */
export function reject(db: Database, from: string, id: string, now = Date.now(), by: AuditActor = "owner"): ReviewRow | null {
  const r = decide(db, from, id, "reject", by, now);
  if (r) db.query("UPDATE threads SET rejected_at = ? WHERE id = ?").run(now, r.threadId);
  return r;
}

/** Reject, and block the device here at once. The relay is told by the caller (`blockDevice`). */
export function rejectAndBlock(db: Database, from: string, id: string, now = Date.now()): ReviewRow | null {
  const r = decide(db, from, id, "reject", "owner", now, { detail: "block" });
  if (r) {
    db.query("UPDATE threads SET rejected_at = ? WHERE id = ?").run(now, r.threadId);
    setBlocked(db, from, true);
    cutOffDevice(db, from, now);
  }
  return r;
}

/** The device was blocked or unlinked: its open wakes are closed and everything of it still waiting is rejected. Returns how many were rejected. */
export function cutOffDevice(db: Database, from: string, now = Date.now()): number {
  db.query("UPDATE work SET done = 1 WHERE kind = 'wake' AND done = 0 AND from_device = ?").run(from);
  return rejectWaitingOf(db, from, now);
}

/** Waiting items past their expiry become "expired" (system); returns how many. */
export function expireWaiting(db: Database, now = Date.now()): number {
  const due = db.query("SELECT from_device, msg_id FROM review WHERE state = 'waiting' AND expires_at <= ?").all(now) as { from_device: string; msg_id: string }[];
  return due.filter((d) => decide(db, d.from_device, d.msg_id, "expire", "system", now, { detail: "expired" })).length;
}

/** The device was unlinked or blocked: everything of it still waiting is rejected by the system. */
export function rejectWaitingOf(db: Database, from: string, now = Date.now()): number {
  const ids = db.query("SELECT msg_id FROM review WHERE from_device = ? AND state = 'waiting'").all(from) as { msg_id: string }[];
  return ids.filter((i) => reject(db, from, i.msg_id, now, "system")).length;
}
