import type { Database } from "bun:sqlite";
import { isThreadId, type ChatMsg, type Sender } from "./peers.chat.types.ts";

// Delivery receipts. The sender keeps one `delivery` row per (message, device): queued or sent by itself, then delivered, review,
// read or declined as the other device reports back. The receiver tells the sender in "rcpt" messages, many ids per message, so a
// batch fits the relay's 64 KiB envelope. An older device stores a "rcpt" and ignores it (routeMessage refuses the kind), and never
// sends one: its messages stay "sent".

/** "failed": the relay refused the message for good (never set by a receipt: only this device's own send sets it). */
export type DeliveryState = "queued" | "sent" | "delivered" | "review" | "read" | "declined" | "failed";
export type ReceiptState = "delivered" | "review" | "read" | "declined";
export interface Receipt { id: string; s: ReceiptState }
const RECEIPT_STATES: readonly string[] = ["delivered", "review", "read", "declined"] satisfies ReceiptState[];

/** Ids per "rcpt" message: about 40 bytes each as JSON, so a full batch stays near 8 KiB, far under the 64 KiB envelope. */
export const RECEIPT_BATCH = 200;
/** Messages older than this get no receipt any more (the relay and the outbox keep a message 14 days). */
export const RECEIPT_WINDOW_MS = 14 * 24 * 3_600_000;
/** The version a device needs to send receipts; the UI says so on a message that stays "sent". */
export const RECEIPTS_SINCE = "3.28";

/**
 * Moves a message may make. A friend's message decided "review" on arrival may still become delivered (the owner forwarded it) or
 * declined; once delivered it never goes back to review, and read and declined are final. An out-of-order receipt is dropped.
 */
const NEXT: Record<DeliveryState, readonly DeliveryState[]> = {
  queued: ["sent", "delivered", "review", "read", "declined", "failed"],
  sent: ["delivered", "review", "read", "declined"],
  review: ["delivered", "read", "declined"],
  delivered: ["read"],
  read: [],
  declined: [],
  failed: [],
};
export const mayMove = (from: DeliveryState | null, to: DeliveryState): boolean => from === null || NEXT[from].includes(to);

const RECEIPTS_OUT = `CREATE TABLE IF NOT EXISTS receipts_out (
  from_device TEXT NOT NULL, msg_id TEXT NOT NULL, state TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (from_device, msg_id))`;
/** What this device last told each sender about each of its messages (the receiver's side of `delivery`). */
export const ensureReceiptsOut = (db: Database): void => void db.run(RECEIPTS_OUT);
const deliveryState = (db: Database, msgId: string, device: string): DeliveryState | null =>
  (db.query("SELECT state FROM delivery WHERE msg_id = ? AND to_device = ?").get(msgId, device) as { state: DeliveryState } | null)?.state ?? null;

/** Why a send failed, as shown under the message: a relay code or a short sentence. */
const REASON_MAX = 120;

/** Records `state` for our message `msgId` to `device` when the move is allowed; false when it is not (stale or out of order). */
export function setDelivery(db: Database, msgId: string, device: string, state: DeliveryState, now = Date.now(), reason?: string): boolean {
  if (!mayMove(deliveryState(db, msgId, device), state)) return false;
  db.query("INSERT INTO delivery (msg_id, to_device, state, at, reason) VALUES (?, ?, ?, ?, ?) ON CONFLICT(msg_id, to_device) DO UPDATE SET state = excluded.state, at = excluded.at, reason = excluded.reason")
    .run(msgId, device, state, now, reason ? reason.slice(0, REASON_MAX) : null);
  return true;
}

/** The outbox handed a queued message to the relay. */
export const markSent = (db: Database, msgId: string, device: string, now = Date.now()): void =>
  void db.query("UPDATE delivery SET state = 'sent', at = ? WHERE msg_id = ? AND to_device = ? AND state = 'queued'").run(now, msgId, device);

/** The receipts in a "rcpt" message's data: valid ids and states only, at most RECEIPT_BATCH. Anything else is another device's noise. */
export function parseReceipts(data: unknown): Receipt[] {
  const items = (data as { items?: unknown } | null)?.items;
  if (!Array.isArray(items)) return [];
  const out: Receipt[] = [];
  for (const it of items.slice(0, RECEIPT_BATCH)) {
    const r = it as Partial<Receipt> | null;
    if (r && isThreadId(r.id) && typeof r.s === "string" && RECEIPT_STATES.includes(r.s)) out.push({ id: r.id, s: r.s });
  }
  return out;
}

/**
 * Applies the "rcpt" messages that arrived (the inbox stores them; routing refuses the kind). A receipt only moves a delivery row
 * this device made for that very device, so one device can't speak for another's copy. Each stored "rcpt" is marked read once
 * applied. Returns how many rows moved.
 */
export function applyReceipts(db: Database, me: string, now = Date.now()): number {
  const rows = db.query("SELECT from_device, id, body FROM messages WHERE from_device != ? AND read_at IS NULL AND json_valid(body) AND json_extract(body, '$.k') = 'rcpt'").all(me) as { from_device: string; id: string; body: string }[];
  let moved = 0;
  for (const r of rows) {
    for (const rc of parseReceipts((JSON.parse(r.body) as ChatMsg).data)) {
      if (deliveryState(db, rc.id, r.from_device) !== null && setDelivery(db, rc.id, r.from_device, rc.s, now)) moved++;
    }
    db.query("UPDATE messages SET read_at = ? WHERE from_device = ? AND id = ?").run(now, r.from_device, r.id);
  }
  return moved;
}

/** What the sender should know about a message here: the review queue decides first, then whether someone read it. Null: say nothing (held back for flooding). */
export function receiptFor(review: string | null, read: boolean): ReceiptState | null {
  if (review === "limited") return null;
  if (review === "waiting") return "review";
  if (review === "rejected" || review === "expired") return "declined";
  return read ? "read" : "delivered";
}

/** The receipts this device owes, per sender device (active, unblocked contacts only), in batches of RECEIPT_BATCH. */
export function dueReceipts(db: Database, me: string, now = Date.now()): Map<string, Receipt[][]> {
  ensureReceiptsOut(db);
  const rows = db.query(`SELECT m.from_device AS dev, m.id, m.read_at, rv.state AS review, o.state AS told FROM messages m
    JOIN contacts c ON c.device_id = m.from_device AND c.blocked = 0 AND c.state = 'active'
    LEFT JOIN review rv ON rv.from_device = m.from_device AND rv.msg_id = m.id
    LEFT JOIN receipts_out o ON o.from_device = m.from_device AND o.msg_id = m.id
    WHERE m.from_device != ? AND m.at > ? AND json_valid(m.body) AND json_extract(m.body, '$.k') = 'msg' AND (o.state IS NULL OR o.state NOT IN ('read', 'declined'))
    ORDER BY m.at, m.rowid`).all(me, now - RECEIPT_WINDOW_MS) as { dev: string; id: string; read_at: number | null; review: string | null; told: DeliveryState | null }[];
  const due = new Map<string, Receipt[]>();
  for (const r of rows) {
    const s = receiptFor(r.review, r.read_at !== null);
    if (!s || s === r.told || !mayMove(r.told, s)) continue;
    due.set(r.dev, [...(due.get(r.dev) ?? []), { id: r.id, s }]);
  }
  const out = new Map<string, Receipt[][]>();
  for (const [dev, list] of due) {
    const batches: Receipt[][] = [];
    for (let i = 0; i < list.length; i += RECEIPT_BATCH) batches.push(list.slice(i, i + RECEIPT_BATCH));
    out.set(dev, batches);
  }
  return out;
}

/** Remembers that `device` was told `items`, so the next round sends only what changed. */
export function markTold(db: Database, device: string, items: readonly Receipt[], now = Date.now()): void {
  ensureReceiptsOut(db);
  const q = db.query("INSERT INTO receipts_out (from_device, msg_id, state, at) VALUES (?, ?, ?, ?) ON CONFLICT(from_device, msg_id) DO UPDATE SET state = excluded.state, at = excluded.at");
  db.transaction(() => { for (const r of items) q.run(device, r.id, r.s, now); })();
}

/** The sender of receipts: the host itself, never a manager or a person. */
export const hostSender = (deviceId: string): Sender => ({ handle: `${deviceId}/host`, name: "host" });

/** One "rcpt" message; its id doubles as its thread so it never lands in a conversation. */
export const receiptMsg = (from: Sender, id: string, items: readonly Receipt[]): ChatMsg =>
  ({ v: 1, k: "rcpt", id, thread: id, members: [from.handle], from, data: { items } });

export interface DeliveryView { state: DeliveryState; retry?: number; needsNewer?: boolean; reason?: string }
/** How far a state has come, for the one line shown under a message sent to several devices: the least advanced copy wins. */
const SHOW_RANK: Record<DeliveryState, number> = { queued: 0, sent: 1, review: 2, delivered: 3, read: 4, declined: 5, failed: 6 };
/** Final bad outcomes: one copy in such a state is what the line shows (failed before declined). */
const OUTCOME_RANK: Partial<Record<DeliveryState, number>> = { declined: 1, failed: 2 };

/**
 * The tick line of each of our messages in `msgIds`: a copy that failed shows Failed (with why), else one that was declined
 * shows Declined, else the least advanced copy (a message in review never shows as delivered). Queued carries its retry count;
 * "sent" to devices that never sent a receipt carries needsNewer.
 */
export function deliveryOf(db: Database, msgIds: readonly string[]): Map<string, DeliveryView> {
  const out = new Map<string, DeliveryView>();
  if (!msgIds.length) return out;
  const rows = db.query(`SELECT d.msg_id, d.to_device, d.state, d.reason, o.tries,
      EXISTS (SELECT 1 FROM delivery x WHERE x.to_device = d.to_device AND x.state IN ('delivered', 'review', 'read', 'declined')) AS answers
    FROM delivery d LEFT JOIN outbox o ON o.id = d.msg_id AND o.to_device = d.to_device
    WHERE d.msg_id IN (SELECT value FROM json_each(?))`).all(JSON.stringify(msgIds)) as { msg_id: string; state: DeliveryState; reason: string | null; tries: number | null; answers: number }[];
  for (const r of rows) {
    const cur = out.get(r.msg_id);
    const mine = OUTCOME_RANK[r.state] ?? 0;
    const theirs = cur ? OUTCOME_RANK[cur.state] ?? 0 : 0;
    if (cur && (theirs > mine || (theirs === mine && (mine > 0 || SHOW_RANK[cur.state] <= SHOW_RANK[r.state])))) continue;
    out.set(r.msg_id, { state: r.state, ...(r.state === "queued" ? { retry: r.tries ?? 0 } : {}), ...(r.state === "sent" && !r.answers ? { needsNewer: true } : {}),
      ...(r.state === "failed" && r.reason ? { reason: r.reason } : {}) });
  }
  return out;
}
