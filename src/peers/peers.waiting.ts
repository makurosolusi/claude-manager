import type { Database } from "bun:sqlite";
import { writeAudit } from "./peers.audit.ts";
import { bodyOf, finish, gate, type Job } from "./peers.auto.ts";
import { isAuto, type ChatCtx, type LocalManager } from "./peers.chat.types.ts";
import { getContact } from "./peers.contacts.ts";
import { DIRECT_TURNS_PER_HOUR, holdForOwner, messageSettings, type HeldWhy } from "./peers.review.ts";
import { isDirect } from "./peers.settings.ts";
import { allow, announce, insertWork } from "./peers.thread.ts";
import type { Identity } from "./peers.types.ts";

// Messages that wait although nobody has to decide on them (#323): from before messages went straight to the manager, from while the
// switch was off or its gate shut, and what the hourly limit held back. Each round of the host looks at them, so they go in after an
// update, when the owner turns the switch on, and when the hour is over. Queuing one moves it out of "waiting" for good in the same
// transaction, so none goes twice. A request for work (`ask`), and a message a manager already had, stay the owner's.

/** What Central couldn't take is tried again after this long, or as soon as its state changes to one that can. */
export const UNABLE_RETRY_MS = 15 * 60_000;

type Waiting =Pick<Job, "from_device" | "msg_id" | "thread_id" | "target"> & { held: HeldWhy | null };

const waitingRows = (db: Database, now: number): Waiting[] => (db.query(`SELECT r.from_device, r.msg_id, r.thread_id, r.target, r.held FROM review r
  JOIN messages m ON m.from_device = r.from_device AND m.id = r.msg_id
  JOIN threads t ON t.id = r.thread_id AND t.rejected_at IS NULL
  WHERE r.state = 'waiting' AND r.ask IS NULL AND COALESCE(r.desk, 'off') = 'off' AND r.expires_at > ?
    AND NOT EXISTS (SELECT 1 FROM work w WHERE w.done = 0 AND w.from_device = r.from_device AND w.msg_id = r.msg_id)
  ORDER BY m.at, m.rowid`).all(now) as Waiting[]).filter((r) => { const m = bodyOf(db, r.from_device, r.msg_id); return m !== null && !isAuto(m); });

/** The owner was told that this message waits for him. One over the hourly limit goes in by itself, so its arrival tells him nothing. */
const wasTold = (db: Database, r: Pick<Job, "from_device" | "msg_id">): boolean =>
  db.query("SELECT 1 FROM audit WHERE device = ? AND msg = ? AND (action = 'hold' OR (action = 'arrive-waiting' AND detail IS NOT 'direct-limit'))").get(r.from_device, r.msg_id) !== null;

/** Stores why a message waits. One that was to go in by itself and now doesn't is told to the owner, unless he knows. */
function setHeld(db: Database, me: string, r: Waiting, held: HeldWhy | null): void {
  if (r.held === held) return;
  db.query("UPDATE review SET held = ? WHERE from_device = ? AND msg_id = ? AND state = 'waiting'").run(held, r.from_device, r.msg_id);
  const msg = r.held === "limit" && !wasTold(db, r) ? bodyOf(db, r.from_device, r.msg_id) : null;
  if (!msg) return;
  writeAudit(db, { actor: "system", action: "hold", device: r.from_device, thread: r.thread_id, msg: r.msg_id });
  announce(db, me, r.from_device, msg, r.target, "waiting", "request");
}

/**
 * A message that waited, or was queued after it waited, and that the owner has answered himself since: nothing is left to do for it,
 * so no manager gets it. A request for work still needs his yes or no.
 */
function closeAnswered(db: Database, me: string, now: number): void {
  db.transaction(() => {
    const rows = db.query(`SELECT r.from_device, r.msg_id, r.thread_id FROM review r JOIN messages m ON m.from_device = r.from_device AND m.id = r.msg_id
      WHERE r.ask IS NULL AND ((r.state = 'waiting' AND COALESCE(r.desk, 'off') = 'off') OR (r.state = 'direct' AND r.desk IS NULL
          AND EXISTS (SELECT 1 FROM work w WHERE w.kind = 'desk' AND w.done = 0 AND w.from_device = r.from_device AND w.msg_id = r.msg_id)
          AND EXISTS (SELECT 1 FROM audit a WHERE a.action = 'unhold' AND a.device = r.from_device AND a.msg = r.msg_id)))
        AND NOT EXISTS (SELECT 1 FROM work w WHERE w.kind = 'talk' AND w.done = 0 AND w.from_device = r.from_device AND w.msg_id = r.msg_id)
        AND EXISTS (SELECT 1 FROM messages h WHERE h.thread_id = r.thread_id AND h.from_device = ? AND h.rowid > m.rowid
          AND json_valid(h.body) AND json_extract(h.body, '$.k') = 'msg' AND json_extract(h.body, '$.from.human') = 1)`).all(me) as Pick<Job, "from_device" | "msg_id" | "thread_id">[];
    for (const r of rows) {
      db.query("UPDATE review SET state = 'direct', held = NULL, desk = 'quiet', decided_at = ?, decided_by = 'system' WHERE from_device = ? AND msg_id = ?").run(now, r.from_device, r.msg_id);
      db.query("UPDATE work SET done = 1 WHERE kind IN ('desk', 'reply') AND from_device = ? AND msg_id = ?").run(r.from_device, r.msg_id);
      writeAudit(db, { actor: "system", action: "answered", device: r.from_device, thread: r.thread_id, msg: r.msg_id }, now);
    }
  }).immediate();
}

interface Refusal { at: number; shut: boolean }
const refusalKey = (target: string): string => `unable:${target}`;

/** Whether what `target` refused is worth another try. `m` is that manager as it is now. */
function mayRetry(db: Database, target: string, m: LocalManager, now: number): boolean {
  const row = db.query("SELECT value FROM meta WHERE key = ?").get(refusalKey(target)) as { value: string } | null;
  const last = row ? (JSON.parse(row.value) as Refusal) : null;
  return !last || now - last.at >= UNABLE_RETRY_MS || (last.shut && !m.shut);
}

/** Queues one conversation's waiting messages for their manager, like new ones; those the owner decided on meanwhile are left out. */
function queue(db: Database, group: readonly Waiting[], now: number): void {
  db.transaction(() => {
    for (const r of group) {
      const mine = db.query("UPDATE review SET state = 'direct', held = NULL, desk = NULL, decided_at = ?, decided_by = 'system' WHERE from_device = ? AND msg_id = ? AND state = 'waiting' AND ask IS NULL").run(now, r.from_device, r.msg_id);
      if (!mine.changes) continue;
      db.query("DELETE FROM work WHERE kind = 'desk' AND done = 1 AND from_device = ? AND msg_id = ?").run(r.from_device, r.msg_id);
      insertWork(db, "desk", r.from_device, r.msg_id, r.target, r.thread_id, now);
      writeAudit(db, { actor: "system", action: "unhold", device: r.from_device, thread: r.thread_id, msg: r.msg_id }, now);
    }
  }).immediate();
}

/** Queues every waiting message that may go to its manager now, and keeps on the others why they wait. */
export function giveWaiting(ctx: ChatCtx, db: Database, me: Identity, now = Date.now()): void {
  closeAnswered(db, me.deviceId, now);
  const groups = new Map<string, Waiting[]>();
  const settings = messageSettings(db);
  for (const r of waitingRows(db, now)) {
    const contact = getContact(db, r.from_device);
    if (!contact || !isDirect(settings, contact)) { setHeld(db, me.deviceId, r, null); continue; }
    const g = gate(ctx, db, me, { ...r, seq: 0, kind: "desk" }, "manager");
    if (!g.ok) { setHeld(db, me.deviceId, r, g.held ?? null); continue; }
    if (r.held === "unable" && !mayRetry(db, r.target, g.manager, now)) continue;
    const key = `${r.from_device} ${r.thread_id} ${r.target}`;
    groups.set(key, [...(groups.get(key) ?? []), r]);
  }
  for (const group of groups.values()) { // one turn each, so each counts once
    if (allow(db, `direct:${group[0]!.from_device}`, DIRECT_TURNS_PER_HOUR, now)) queue(db, group, now);
    else for (const r of group) setHeld(db, me.deviceId, r, "limit");
  }
}

/** These messages wait for the owner, for the reason `held`. He is told of each once, also when it was tried again in between. */
export function holdAll(db: Database, me: string, jobs: readonly Pick<Job, "from_device" | "msg_id">[], held: HeldWhy | null): void {
  for (const j of jobs) {
    const told = wasTold(db, j);
    if (holdForOwner(db, j.from_device, j.msg_id, Date.now(), held)) finish(db, me, [j], "off", told ? undefined : "request");
  }
}

/** Central refused one conversation's messages: they wait until it is worth another try, and the turn it didn't take is not counted. */
export function holdUnable(db: Database, me: string, jobs: readonly Job[], m: LocalManager, now: number): void {
  const first = jobs[0];
  if (!first) return;
  db.query("INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(refusalKey(first.target), JSON.stringify({ at: now, shut: m.shut === true } satisfies Refusal));
  db.query("DELETE FROM rate WHERE rowid = (SELECT rowid FROM rate WHERE key = ? ORDER BY at DESC LIMIT 1)").run(`direct:${first.from_device}`);
  holdAll(db, me, jobs, "unable");
}

/** After a host start Central may be able to take a message again: what waits for that reason is looked at once more. */
export const retryUnable = (db: Database): void => void db.query("UPDATE review SET held = NULL WHERE held = 'unable' AND state = 'waiting'").run();
