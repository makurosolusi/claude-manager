import type { Database } from "bun:sqlite";
import type { RelayLimits } from "./peers.config.ts";
import { areLinked, isBlocked } from "./peers.store.ts";
import { deleteMessages, noteInserted, queueTotals } from "./peers.totals.ts";

// The mailbox: opaque messages waiting for a device. The relay never looks inside `ct`.

export interface Incoming { id: string; v: number; n: string; ct: string }
export interface QueuedMessage { seq: number; id: string; from: string; to: string; v: number; n: string; ct: string; at: number }
export type SendResult = { id: string; to: string; ok: true } | { id: string; to: string; ok: false; error: string };

const MSG_ID_RE = /^[A-Za-z0-9_-]{8,64}$/;
const B64_RE = /^[A-Za-z0-9+/]+={0,2}$/;

/** Checks one message of a send call; the error code, or null when well formed and within the size cap. */
export function badMessage(m: unknown, to: unknown, lim: RelayLimits): string | null {
  const x = m as Partial<Incoming> | null;
  if (!x || typeof x !== "object" || typeof to !== "string" || !/^[0-9A-Z]{16}$/.test(to)) return "invalid";
  if (typeof x.id !== "string" || !MSG_ID_RE.test(x.id) || !Number.isInteger(x.v) || typeof x.n !== "string" || typeof x.ct !== "string") return "invalid";
  if (!B64_RE.test(x.n) || !B64_RE.test(x.ct)) return "invalid";
  return x.n.length + x.ct.length > lim.messageMaxBytes ? "too-large" : null;
}

/**
 * Queues one message from `from` to `to`. Not linked: refused. Blocked by the recipient: answered as accepted and dropped,
 * so the sender learns nothing. A repeated id from the same sender is accepted once.
 */
export function enqueue(db: Database, from: string, to: string, m: Incoming, lim: RelayLimits, now = Date.now()): { ok: true; stored: boolean } | { ok: false; error: string } {
  if (from === to || !areLinked(db, from, to)) return { ok: false, error: "not-linked" };
  if (isBlocked(db, to, from)) return { ok: true, stored: false };
  const dup = db.query("SELECT 1 FROM peer_msg WHERE sender = ? AND msg_id = ?").get(from, m.id) !== null;
  if (dup) return { ok: true, stored: false };
  const count = (sql: string, ...args: string[]) => (db.query(sql).get(...args) as { n: number }).n;
  if (count("SELECT COUNT(*) AS n FROM peer_msg WHERE recipient = ?", to) >= lim.queueMax) return { ok: false, error: "queue-full" };
  if (count("SELECT COUNT(*) AS n FROM peer_msg WHERE recipient = ? AND sender = ?", to, from) >= lim.perSenderQueueMax) return { ok: false, error: "sender-queue-full" };
  // One sender's share of the whole relay, across all recipients: a few linked devices cannot take everyone's room.
  const size = m.n.length + m.ct.length;
  const mine = db.query("SELECT COUNT(*) AS n, COALESCE(SUM(length(n) + length(ct)), 0) AS bytes FROM peer_msg WHERE sender = ?").get(from) as { n: number; bytes: number };
  if (mine.n >= lim.senderQueuedMax || mine.bytes + size > lim.senderBytesMax) return { ok: false, error: "sender-quota" };
  // Relay-wide cap (running totals): when full, expired messages go first; if it is still full the new message is refused (never an unexpired one dropped).
  const full = () => {
    const t = queueTotals(db);
    return t.messages >= lim.totalMessagesMax || t.bytes + size > lim.totalBytesMax;
  };
  if (full()) {
    purgeExpiredRelay(db, lim, now);
    if (full()) return { ok: false, error: "relay-full" };
  }
  db.query("INSERT INTO peer_msg (sender, recipient, msg_id, v, n, ct, created_at) VALUES (?,?,?,?,?,?,?)").run(from, to, m.id, m.v, m.n, m.ct, now);
  noteInserted(db, size);
  return { ok: true, stored: true };
}

/** The oldest unacknowledged, unexpired messages for `to`, at most `limit`. */
export function fetchInbox(db: Database, to: string, lim: RelayLimits, now = Date.now()): QueuedMessage[] {
  const rows = db.query("SELECT seq, msg_id, sender, recipient, v, n, ct, created_at FROM peer_msg WHERE recipient = ? AND created_at > ? ORDER BY seq LIMIT ?")
    .all(to, now - lim.messageTtlMs, lim.inboxBatchMax) as { seq: number; msg_id: string; sender: string; recipient: string; v: number; n: string; ct: string; created_at: number }[];
  return rows.map((r) => ({ seq: r.seq, id: r.msg_id, from: r.sender, to: r.recipient, v: r.v, n: r.n, ct: r.ct, at: r.created_at }));
}

/** Deletes delivered messages of `to` by sequence number; returns how many. Other devices' messages cannot be acknowledged. */
export function ackMessages(db: Database, to: string, seqs: number[]): number {
  return db.transaction(() => seqs.reduce((n, s) => n + deleteMessages(db, "recipient = ? AND seq = ?", to, s), 0))();
}

/**
 * Deletes messages and invites past their time to live, and devices that never linked to anyone and have been idle longer than
 * `deviceIdleMs` (so abandoned registrations cannot fill the device cap). Returns the number of messages removed.
 */
export function purgeExpiredRelay(db: Database, lim: RelayLimits, now = Date.now()): number {
  db.query("DELETE FROM peer_invite WHERE expires_at <= ?").run(now);
  db.query(`DELETE FROM peer_device WHERE last_seen <= ?1
    AND NOT EXISTS (SELECT 1 FROM peer_link l WHERE l.a = peer_device.id OR l.b = peer_device.id)
    AND NOT EXISTS (SELECT 1 FROM peer_msg m WHERE m.sender = peer_device.id OR m.recipient = peer_device.id)`).run(now - lim.deviceIdleMs);
  db.query("DELETE FROM peer_invite WHERE device NOT IN (SELECT id FROM peer_device)").run();
  db.query("DELETE FROM peer_block WHERE blocker NOT IN (SELECT id FROM peer_device)").run();
  return deleteMessages(db, "created_at <= ?", now - lim.messageTtlMs);
}
