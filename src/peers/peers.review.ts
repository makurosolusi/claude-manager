import type { Database } from "bun:sqlite";
import { writeAudit, type AuditActor } from "./peers.audit.ts";
import { KEEP_MS } from "./peers.chat.types.ts";
import { setBlocked } from "./peers.contacts.ts";
import type { Perms } from "./peers.perms.ts";

// Messages from friends' devices: each one is "direct" (shown to the owner, hidden from managers, answered by the reply desk,
// peers.desk.ts) until the owner decides on that very message; only then may it reach a manager. A request for work is "waiting" for
// the owner's yes or no. The decision on arrival and the allowed moves are pure; the DB helpers apply them, and every move writes an
// audit row (ids and codes, never text). Versions up to 3.30 also let messages pass by a rule (a contact's `autoForward`, or a
// `review_approvals` row that one Forward wrote for the rest of the thread): those stay stored and are ignored.

export type ReviewState = "waiting" | "forwarded" | "redirected" | "rejected" | "expired" | "limited" | "direct";
/**
 * How the message was answered. "manager-running" and "manager": the manager got it as a message turn (peers.direct.ts); the others are
 * the reply desk's. "quiet": no reply was needed; "off": none was allowed; null: not tried yet, or a message from before the desk.
 */
export type DeskState = "running" | "replied" | "quiet" | "failed" | "off" | "manager-running" | "manager";
export const givenToManager = (r: Pick<ReviewRow, "desk"> | null): boolean => r?.desk === "manager" || r?.desk === "manager-running";
/**
 * Why a message waits although messages go straight to the manager. "unable": Central can't take a message turn; "limit": its device sent
 * too many this hour, it goes in by itself (peers.waiting.ts). A row from before #326 may still say "first" until the next round of the host lets it in.
 */
export type HeldWhy = "unable" | "limit";
export type ReviewAction = "forward" | "redirect" | "reject" | "expire";
export interface ReviewRow { fromDevice: string; msgId: string; threadId: string; target: string; toHandle: string | null; state: ReviewState; at: number; expiresAt: number; decidedAt: number | null; decidedBy: AuditActor | null; ask: string | null; desk: DeskState | null; held: HeldWhy | null }

export const DAY_MS = 86_400_000;
/** At most one audit row for arrivals over the limit per device in this time. */
export const LIMITED_AUDIT_GAP_MS = 3_600_000;
export const SETTINGS_KEY ="messages:settings";

/** `direct`: a message from another device goes to the manager itself, as a message it can only answer; off: friends get the reply desk, own devices a normal wake. */
export interface MessageSettings { talk: boolean; stopAll: boolean; expiryDays: number; managersOff: string[]; direct: boolean }
export const DEFAULT_SETTINGS: MessageSettings = { talk: true, stopAll: false, expiryDays: 7, managersOff: [], direct: true };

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
    direct: typeof o.direct === "boolean" ? o.direct : DEFAULT_SETTINGS.direct,
  };
}

export function saveMessageSettings(db: Database, patch: Partial<MessageSettings>): MessageSettings {
  const next = { ...messageSettings(db), ...patch };
  db.query("INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(SETTINGS_KEY, JSON.stringify(next));
  return next;
}

export interface ArrivalFacts { /** The device sent too many this hour: it waits until there is room. */ overLimit: boolean; threadRejected: boolean }

/** The audit's reasons for a message that waits only because of a limit; "direct-limit" is what versions up to 3.31 wrote. */
export const LIMIT_REASONS = ["rate-limit", "direct-limit"] as const;

/** Where a friend's message starts. First match wins: thread rejected, over the hourly limit (waits, and goes in by itself), else direct. "limited" (turned away) is only in rows of versions up to 3.31. */
export function decideArrival(f: ArrivalFacts): { state: ReviewState; by: AuditActor; reason: string } {
  if (f.threadRejected) return { state: "rejected", by: "system", reason: "thread-rejected" };
  if (f.overLimit) return { state: "waiting", by: "system", reason: LIMIT_REASONS[0] };
  return { state: "direct", by: "system", reason: "new" };
}

/** The state an action leads to. A waiting item can move, and the owner may decide on a direct message at any time (it never expires). */
export function nextState(from: ReviewState, action: ReviewAction): ReviewState | null {
  if (from !== "waiting" && (from !== "direct" || action === "expire")) return null;
  return action === "forward" ? "forwarded" : action === "redirect" ? "redirected" : action === "reject" ? "rejected" : "expired";
}

interface Row { from_device: string; msg_id: string; thread_id: string; target: string; to_handle: string | null; state: ReviewState; at: number; expires_at: number; decided_at: number | null; decided_by: AuditActor | null; ask: string | null; desk: DeskState | null; held: HeldWhy | null }
const toRow = (r: Row): ReviewRow => ({ fromDevice: r.from_device, msgId: r.msg_id, threadId: r.thread_id, target: r.target, toHandle: r.to_handle, state: r.state, at: r.at, expiresAt: r.expires_at, decidedAt: r.decided_at, decidedBy: r.decided_by, ask: r.ask, desk: r.desk, held: r.held });

export function getReview(db: Database, fromDevice: string, msgId: string): ReviewRow | null {
  const r = db.query("SELECT * FROM review WHERE from_device = ? AND msg_id = ?").get(fromDevice, msgId) as Row | null;
  return r ? toRow(r) : null;
}

/**
 * The manager (handle) the owner let this message through to: its target when forwarded, the new one when redirected. Null when the
 * owner did not: no row, still waiting, turned away, or forwarded by a rule of an older version.
 */
export function ownerSentTo(r: ReviewRow | null): string | null {
  if (r?.decidedBy !== "owner") return null;
  return r.state === "forwarded" ? r.target : r.state === "redirected" ? r.toHandle : null;
}

/** Items in `state` (waiting by default), oldest first. */
export const listReview = (db: Database, state: ReviewState = "waiting"): ReviewRow[] =>
  (db.query("SELECT * FROM review WHERE state = ? ORDER BY at, msg_id").all(state) as Row[]).map(toRow);

/** What waits for the owner ends after his days; what waits only for room (`limited`) goes in by itself, so it stays as long as its text is kept. */
const expiresAt = (db: Database, now: number, limited = false): number => now + (limited ? KEEP_MS : messageSettings(db).expiryDays * DAY_MS);

/** `perms` is the sender's stored grants; none of them lets a message past review (`autoForward` is ignored). `desk` is set when it is known on arrival that no automatic reply will be tried. */
export interface Arrival { from: string; id: string; thread: string; target: string; perms: Perms | null; overLimit?: boolean; desk?: DeskState }

/**
 * Records a friend's message and decides its arrival state. A message seen before returns its stored state and writes nothing
 * (a replayed envelope). An arrival never wakes a manager.
 */
export function enqueue(db: Database, a: Arrival, now = Date.now()): ReviewState {
  return db.transaction(() => {
    const seen = getReview(db, a.from, a.id);
    if (seen) return seen.state;
    const t = db.query("SELECT rejected_at FROM threads WHERE id = ?").get(a.thread) as { rejected_at: number | null } | null;
    const d = decideArrival({ overLimit: a.overLimit === true, threadRejected: t?.rejected_at != null });
    const over = d.state === "waiting";
    const expires = expiresAt(db, now, over);
    // decided_at is also what pruning counts from, so a direct message has it too; only the owner's own decision lets one through (ownerSentTo).
    db.query("INSERT INTO review (from_device, msg_id, thread_id, target, state, at, expires_at, decided_at, decided_by, desk, held) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(a.from, a.id, a.thread, a.target, d.state, now, expires, now, d.by, d.state === "direct" ? a.desk ?? null : null, over ? "limit" : null);
    // A flood writes at most one audit row per device per hour; the review row above still records each message.
    const quiet = over && db.query("SELECT 1 FROM audit WHERE action = 'arrive-waiting' AND detail = ? AND device = ? AND at > ?").get(d.reason, a.from, now - LIMITED_AUDIT_GAP_MS) !== null;
    if (!quiet) writeAudit(db, { actor: d.by, action: `arrive-${d.state}`, device: a.from, thread: a.thread, msg: a.id, detail: d.reason }, now);
    return d.state;
  })();
}

/** Gives a message of the owner's own device a review row (friends' messages have one from their arrival), so how it went and what its sender asks for can be kept. `limited`: its device has too much queued, so it waits for room. */
export function admit(db: Database, a: Pick<Arrival, "from" | "id" | "thread" | "target">, now = Date.now(), limited = false): void {
  db.query("INSERT OR IGNORE INTO review (from_device, msg_id, thread_id, target, state, at, expires_at, decided_at, decided_by, held) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'system', ?)")
    .run(a.from, a.id, a.thread, a.target, limited ? "waiting" : "direct", now, expiresAt(db, now, limited), now, limited ? "limit" : null);
}

/** Moves an item to the state `action` leads to, with the audit row; null when the item is missing or already decided. */
function decide(db: Database, from: string, id: string, action: ReviewAction, by: AuditActor, now: number, extra: { toHandle?: string; detail?: string } = {}): ReviewRow | null {
  return db.transaction(() => {
    const cur = getReview(db, from, id);
    const to = cur ? nextState(cur.state, action) : null;
    if (!cur || !to) return null;
    db.query("UPDATE review SET state = ?, to_handle = COALESCE(?, to_handle), decided_at = ?, decided_by = ? WHERE from_device = ? AND msg_id = ? AND state = ?")
      .run(to, extra.toHandle ?? null, now, by, from, id, cur.state);
    writeAudit(db, { actor: by, action: `${action}${extra.detail === "block" ? "-block" : ""}`, device: from, thread: cur.threadId, msg: id, detail: extra.detail ?? extra.toHandle }, now);
    return getReview(db, from, id);
  })();
}

/** A direct message must wait for the owner with no automatic turn or reply (Central's, for the reason `held`): it moves to "waiting" with a new expiry. Null when the owner decided already. */
export function holdForOwner(db: Database, from: string, id: string, now = Date.now(), held: HeldWhy | null = null): ReviewRow | null {
  const cur = getReview(db, from, id);
  if (cur?.state !== "direct") return null;
  db.query("UPDATE review SET state = 'waiting', held = ?, expires_at = ?, decided_at = NULL, decided_by = NULL WHERE from_device = ? AND msg_id = ?")
    .run(held, now + messageSettings(db).expiryDays * DAY_MS, from, id);
  writeAudit(db, { actor: "system", action: "hold", device: from, thread: cur.threadId, msg: id }, now);
  return getReview(db, from, id);
}

/** The reply desk says a direct message asks for work: it now waits for the owner, with `ask` as its one line and a new expiry. Null when the owner decided already. */
export function raiseAsk(db: Database, from: string, id: string, ask: string, now = Date.now()): ReviewRow | null {
  return db.transaction(() => {
    const cur = getReview(db, from, id);
    if (cur?.state !== "direct") return null;
    db.query("UPDATE review SET state = 'waiting', ask = ?, expires_at = ?, decided_at = NULL, decided_by = NULL WHERE from_device = ? AND msg_id = ?")
      .run(ask, now + messageSettings(db).expiryDays * DAY_MS, from, id);
    writeAudit(db, { actor: "system", action: "ask", device: from, thread: cur.threadId, msg: id }, now);
    return getReview(db, from, id);
  })();
}

/** Stores how a message was answered; that a manager itself got it is also written to the audit. */
export function setDesk(db: Database, from: string, id: string, desk: DeskState | null): void {
  db.query("UPDATE review SET desk = ? WHERE from_device = ? AND msg_id = ?").run(desk, from, id);
  if (desk === "manager-running") writeAudit(db, { actor: "system", action: "to-manager", device: from, thread: getReview(db, from, id)?.threadId, msg: id, detail: "message-turn" });
}

/** Lets one message through (the owner's call). It covers that message only: the next one in the thread needs its own yes. */
export const forward = (db: Database, from: string, id: string, now = Date.now()): ReviewRow | null =>
  decide(db, from, id, "forward", "owner", now);

/** Sends a message to another manager `to` (a handle) and adds that manager to the thread, when the thread exists. */
export function redirect(db: Database, from: string, id: string, to: string, now = Date.now()): ReviewRow | null {
  const r = decide(db, from, id, "redirect", "owner", now, { toHandle: to });
  if (r) db.query("INSERT OR IGNORE INTO members (thread_id, handle) SELECT id, ? FROM threads WHERE id = ?").run(to, r.threadId);
  return r;
}

/** Turns one message away; later ones arrive as usual. A thread an older version marked rejected stays so until the owner writes in it. */
export const reject = (db: Database, from: string, id: string, now = Date.now(), by: AuditActor = "owner"): ReviewRow | null =>
  decide(db, from, id, "reject", by, now);

/** Reject, and block the device here at once. The relay is told by the caller (`blockDevice`). */
export function rejectAndBlock(db: Database, from: string, id: string, now = Date.now()): ReviewRow | null {
  const r = decide(db, from, id, "reject", "owner", now, { detail: "block" });
  if (r) {
    setBlocked(db, from, true);
    cutOffDevice(db, from, now);
  }
  return r;
}

/** The device was blocked or unlinked: its open wakes and automatic replies are closed and everything of it still waiting is rejected. Returns how many were rejected. */
export function cutOffDevice(db: Database, from: string, now = Date.now()): number {
  db.query("UPDATE work SET done = 1 WHERE kind IN ('wake', 'desk', 'talk', 'reply') AND done = 0 AND from_device = ?").run(from);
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
