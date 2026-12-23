import type { Database } from "bun:sqlite";
import { writeAudit } from "./peers.audit.ts";
import { bodyOf, finish, gate, type Job } from "./peers.auto.ts";
import { isAuto, type ChatCtx } from "./peers.chat.types.ts";
import { getContact } from "./peers.contacts.ts";
import { DIRECT_TURNS_PER_HOUR, holdForOwner, messageSettings, type HeldWhy } from "./peers.review.ts";
import { isDirect } from "./peers.settings.ts";
import { allow, announce, insertWork } from "./peers.thread.ts";
import type { Identity } from "./peers.types.ts";

// Messages that wait although nobody has to decide on them (#323): from before messages went straight to the manager, from while the
// switch was off or its gate shut, and what the hourly limit held back. Each round of the host looks at them, so they go in after an
// update, when the owner turns the switch on, and when the hour is over. Queuing one moves it out of "waiting" for good in the same
// transaction, so none goes twice. A request for work (`ask`), and a message a manager already had, stay the owner's.

type Waiting = Pick<Job, "from_device" | "msg_id" | "thread_id" | "target"> & { held: HeldWhy | null };

const waitingRows = (db: Database, now: number): Waiting[] => (db.query(`SELECT r.from_device, r.msg_id, r.thread_id, r.target, r.held FROM review r
  JOIN messages m ON m.from_device = r.from_device AND m.id = r.msg_id
  JOIN threads t ON t.id = r.thread_id AND t.rejected_at IS NULL
  WHERE r.state = 'waiting' AND r.ask IS NULL AND COALESCE(r.desk, 'off') = 'off' AND r.expires_at > ? AND r.held IS NOT 'unable'
    AND NOT EXISTS (SELECT 1 FROM work w WHERE w.done = 0 AND w.from_device = r.from_device AND w.msg_id = r.msg_id)
  ORDER BY m.at, m.rowid`).all(now) as Waiting[]).filter((r) => { const m = bodyOf(db, r.from_device, r.msg_id); return m !== null && !isAuto(m); });

/** Stores why a message waits. One that was to go in by itself and now doesn't is told to the owner, who was not told before. */
function setHeld(db: Database, me: string, r: Waiting, held: HeldWhy | null): void {
  if (r.held === held) return;
  db.query("UPDATE review SET held = ? WHERE from_device = ? AND msg_id = ? AND state = 'waiting'").run(held, r.from_device, r.msg_id);
  const msg = r.held === "limit" ? bodyOf(db, r.from_device, r.msg_id) : null;
  if (msg) announce(db, me, r.from_device, msg, r.target, "waiting", "request");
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
  const groups = new Map<string, Waiting[]>();
  const settings = messageSettings(db);
  for (const r of waitingRows(db, now)) {
    const contact = getContact(db, r.from_device);
    if (!contact || !isDirect(settings, contact)) { setHeld(db, me.deviceId, r, null); continue; }
    const g = gate(ctx, db, me, { ...r, seq: 0, kind: "desk" }, "manager");
    if (!g.ok) { setHeld(db, me.deviceId, r, g.held ?? null); continue; }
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
    const told = db.query("SELECT 1 FROM audit WHERE action = 'hold' AND device = ? AND msg = ?").get(j.from_device, j.msg_id) !== null;
    if (holdForOwner(db, j.from_device, j.msg_id, Date.now(), held)) finish(db, me, [j], "off", told ? undefined : "request");
  }
}

/** After a host start Central may be able to take a message again: what waits for that reason is looked at once more. */
export const retryUnable = (db: Database): void => void db.query("UPDATE review SET held = NULL WHERE held = 'unable' AND state = 'waiting'").run();
