import type { Database } from "bun:sqlite";
import { writeAudit } from "./peers.audit.ts";
import { bodyOf, finish, gate, type Job } from "./peers.auto.ts";
import { isAuto, OPEN_WORK_MAX, type ChatCtx, type LocalManager } from "./peers.chat.types.ts";
import { getContact } from "./peers.contacts.ts";
import { deviceOfHandle } from "./peers.directory.ts";
import { limitFreeAt, openWork } from "./peers.pace.ts";
import { holdForOwner, LIMIT_REASONS, messageSettings, type HeldWhy } from "./peers.review.ts";
import { isDirect, wakeTargets } from "./peers.settings.ts";
import { getThread, insertWork, isHuman } from "./peers.thread.ts";
import type { Identity } from "./peers.types.ts";

// Messages that wait although nobody has to decide on them (#323): from before messages went straight to the manager, from while the
// switch was off or its gate shut, and what came over the arrival limits. Each round of the host looks at them, so they go in after an
// update, when the owner turns the switch on, and when there is room again; how fast they then go is the pace's (peers.pace.ts). Queuing
// one moves it out of "waiting" for good in the same transaction, so none goes twice. A request for work (`ask`), and a message a manager already had, stay the owner's.

/** What Central couldn't take is tried again after this long, or as soon as its state changes to one that can. */
export const UNABLE_RETRY_MS = 15 * 60_000;

type Waiting =Pick<Job, "from_device" | "msg_id" | "thread_id" | "target"> & { held: HeldWhy | null };

/** What waits, oldest first: all but what is over a limit, or (`limited`) the first `max` such messages of that device. */
const waitingRows = (db: Database, now: number, limited: { device: string; max: number } | null = null): Waiting[] => (db.query(`SELECT r.from_device, r.msg_id, r.thread_id, r.target, r.held FROM review r
  JOIN messages m ON m.from_device = r.from_device AND m.id = r.msg_id
  JOIN threads t ON t.id = r.thread_id AND t.rejected_at IS NULL
  WHERE r.state = 'waiting' AND r.ask IS NULL AND COALESCE(r.desk, 'off') = 'off' AND r.expires_at > ?1
    AND ${limited ? "r.held = 'limit' AND r.from_device = ?2" : "r.held IS NOT 'limit' AND ?2 IS NULL"}
    AND NOT EXISTS (SELECT 1 FROM work w WHERE w.done = 0 AND w.from_device = r.from_device AND w.msg_id = r.msg_id)
  ORDER BY m.at, m.rowid LIMIT ?3`).all(now, limited?.device ?? null, limited?.max ?? -1) as Waiting[]).filter((r) => { const m = bodyOf(db, r.from_device, r.msg_id); return m !== null && !isAuto(m); });

/** The owner was told that this message waits for him. One over an arrival limit goes in by itself, so its arrival tells him nothing. */
const wasTold = (db: Database, r: Pick<Job, "from_device" | "msg_id">): boolean =>
  db.query("SELECT 1 FROM audit WHERE device = ? AND msg = ? AND (action = 'hold' OR (action = 'arrive-waiting' AND COALESCE(detail, '') NOT IN (?, ?)))").get(r.from_device, r.msg_id, ...LIMIT_REASONS) !== null;

/** Whatever made this message wait is over, and something else keeps it: a switch, or a gate that is shut. */
function clearHeld(db: Database, r: Waiting): void {
  if (r.held !== null) db.query("UPDATE review SET held = NULL WHERE from_device = ? AND msg_id = ? AND state = 'waiting'").run(r.from_device, r.msg_id);
}

/**
 * A message that waited, or was queued after it waited, and that the owner has answered himself since: nothing is left to do for it,
 * so no manager gets it. A request for work still needs his yes or no.
 */
function closeAnswered(db: Database, me: string, now: number): void {
  db.transaction(() => {
    const rows = db.query(`SELECT r.from_device, r.msg_id, r.thread_id FROM review r JOIN messages m ON m.from_device = r.from_device AND m.id = r.msg_id
      WHERE r.ask IS NULL AND ((r.state = 'waiting' AND r.held IS NOT 'limit' AND COALESCE(r.desk, 'off') = 'off') OR (r.state = 'direct' AND r.desk IS NULL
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

/** The work a message gets, as on its arrival: an own device's over a limit wakes the managers it named here, every other one is its target's. */
function workFor(db: Database, me: string, r: Waiting): { kind: "desk" | "wake"; targets: string[] } {
  const contact = getContact(db, r.from_device);
  if (r.held !== "limit" || contact?.trust !== "mine") return { kind: "desk", targets: [r.target] };
  const from = bodyOf(db, r.from_device, r.msg_id)?.from.handle;
  const here = (getThread(db, r.thread_id)?.members ?? []).filter((h) => deviceOfHandle(h) === me && h !== from && !isHuman(h));
  return { kind: "wake", targets: wakeTargets(db, contact, false, here) };
}

/** Queues waiting messages for their manager, like new ones; those the owner decided on meanwhile are left out. */
function queue(db: Database, me: string, group: readonly Waiting[], now: number): void {
  db.transaction(() => {
    for (const r of group) {
      const mine = db.query("UPDATE review SET state = 'direct', held = NULL, desk = NULL, decided_at = ?, decided_by = 'system' WHERE from_device = ? AND msg_id = ? AND state = 'waiting' AND ask IS NULL").run(now, r.from_device, r.msg_id);
      if (!mine.changes) continue;
      db.query("DELETE FROM work WHERE kind = 'desk' AND done = 1 AND from_device = ? AND msg_id = ?").run(r.from_device, r.msg_id);
      const { kind, targets } = workFor(db, me, r);
      for (const target of targets) insertWork(db, kind, r.from_device, r.msg_id, target, r.thread_id, now);
      writeAudit(db, { actor: "system", action: "unhold", device: r.from_device, thread: r.thread_id, msg: r.msg_id }, now);
    }
  }).immediate();
}

/**
 * Moves what a limit held back into the queue, as far as each device has room there and its hour is not full: only that many are looked
 * at. From there on it is a message like any other, for the manager, the desk or a wake. One nobody may get is closed without a notice:
 * its device sent many, and he heard of those before it.
 */
function queueLimited(ctx: ChatCtx, db: Database, me: Identity, now: number): void {
  const devices = db.query("SELECT DISTINCT from_device AS device FROM review WHERE state = 'waiting' AND held = 'limit'").all() as { device: string }[];
  for (const { device } of devices) {
    const max = OPEN_WORK_MAX - openWork(db, device);
    if (max <= 0 || limitFreeAt(db, device, now) > now) continue;
    const rows = waitingRows(db, now, { device, max });
    queue(db, me.deviceId, rows, now);
    for (const r of rows) {
      const g = gate(ctx, db, me, { ...r, seq: 0, kind: "desk" }, "manager");
      if (g.ok || g.hold) continue;
      db.query("UPDATE work SET done = 1 WHERE done = 0 AND from_device = ? AND msg_id = ?").run(device, r.msg_id);
      finish(db, me.deviceId, [r], "off");
    }
  }
}

/** Queues every waiting message that may go to its manager now, and keeps on the others why they wait. */
export function giveWaiting(ctx: ChatCtx, db: Database, me: Identity, now = Date.now()): void {
  queueLimited(ctx, db, me, now);
  closeAnswered(db, me.deviceId, now);
  const settings = messageSettings(db);
  const go: Waiting[] = [];
  for (const r of waitingRows(db, now)) {
    const contact = getContact(db, r.from_device);
    const g = contact && isDirect(settings, contact) ? gate(ctx, db, me, { ...r, seq: 0, kind: "desk" }, "manager") : null;
    if (!g?.ok) clearHeld(db, r);
    else if (r.held !== "unable" || mayRetry(db, r.target, g.manager, now)) go.push(r);
  }
  queue(db, me.deviceId, go, now);
}

/** These messages wait for the owner, for the reason `held`. He is told of each once, also when it was tried again in between. */
export function holdAll(db: Database, me: string, jobs: readonly Pick<Job, "from_device" | "msg_id">[], held: HeldWhy | null): void {
  for (const j of jobs) {
    const told = wasTold(db, j);
    if (holdForOwner(db, j.from_device, j.msg_id, Date.now(), held)) finish(db, me, [j], "off", told ? undefined : "request");
  }
}

/** Central refused one conversation's messages: they wait until it is worth another try. */
export function holdUnable(db: Database, me: string, jobs: readonly Job[], m: LocalManager, now: number): void {
  const first = jobs[0];
  if (!first) return;
  db.query("INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(refusalKey(first.target), JSON.stringify({ at: now, shut: m.shut === true } satisfies Refusal));
  holdAll(db, me, jobs, "unable");
}

/** After a host start Central may be able to take a message again: what waits for that reason is looked at once more. */
export const retryUnable = (db: Database): void => void db.query("UPDATE review SET held = NULL WHERE held = 'unable' AND state = 'waiting'").run();
