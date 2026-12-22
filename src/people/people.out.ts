import type { Database } from "bun:sqlite";
import type { Envelope } from "../peers/peers.types.ts";
import { newMessageId } from "./people.crypto.ts";
import { fileRow, headOf } from "./people.files.ts";
import { count, message } from "./people.store.ts";
import { CONTROL_ITEMS_MAX, type Content, type Control, type ReceiptItem } from "./people.types.ts";

// The queue of the people chat: what still has to be given to the relay, and what was given but not confirmed. The sending loop
// (people.send.ts) empties it; messages are queued by `addOutgoing`.

/** `body`: a control frame as JSON. `envelope`: sealed, kept until the relay takes it, so trying again sends the same bytes. */
export interface OutRow { seq: number; device: string; id: string; kind: "msg" | "control"; body: string | null; envelope: string | null; seals: number; tries: number; next_at: number; sent_at: number | null }

const RESEAL_AFTER_MS = 3_600_000;
/** Sealed once, then again at most three times. */
const SEALS_MAX = 4;

/** Queues a control frame. */
export const queueControl = (db: Database, device: string, c: Control): void =>
  void db.query("INSERT INTO out (device, id, kind, body) VALUES (?, ?, 'control', ?)").run(device, newMessageId(), JSON.stringify(c));

/** What is still to be given to the relay for one contact, in order. */
export const outQueue = (db: Database, device: string, limit = 20): OutRow[] =>
  db.query("SELECT * FROM out WHERE device = ? AND sent_at IS NULL ORDER BY seq LIMIT ?").all(device, limit) as OutRow[];

/** What to seal for a queued message; null when nothing of it is left to send (drop it with `outDropped`). */
export function contentToSeal(db: Database, device: string, id: string): Content | null {
  const m = message(db, device, true, id);
  const f = m?.file ? fileRow(db, m.file) : null;
  const file = f ? headOf(f) : null;
  if (!m || m.gone || (!m.text.trim() && !file)) return null;
  return { t: "msg", at: m.at, n: m.n, text: m.text, ...(m.re ? { re: m.re } : {}), ...(file ? { file } : {}) };
}

export const outSealed = (db: Database, seq: number, env: Envelope): void => void db.query("UPDATE out SET envelope = ?, seals = seals + 1 WHERE seq = ?").run(JSON.stringify(env), seq);
export const outRetryAt = (db: Database, seq: number, at: number): void => void db.query("UPDATE out SET tries = tries + 1, next_at = ? WHERE seq = ?").run(at, seq);

/** The relay took it. A message stays in the queue table until it is delivered, in case it has to be sealed again. */
export function outAccepted(db: Database, seq: number, now: number): void {
  db.transaction(() => {
    db.query("DELETE FROM out WHERE seq = ? AND kind = 'control'").run(seq);
    const m = db.query("UPDATE out SET envelope = NULL, tries = 0, next_at = 0, sent_at = ? WHERE seq = ? RETURNING device, id").get(now, seq) as { device: string; id: string } | null;
    if (m) db.query("UPDATE messages SET state = 'sent' WHERE device = ? AND mine = 1 AND id = ? AND state = 'waiting'").run(m.device, m.id);
  }).immediate();
}

/** It can't be sent: the message shows "Not sent. Try again". */
export function outDropped(db: Database, seq: number): void {
  db.transaction(() => {
    const m = db.query("DELETE FROM out WHERE seq = ? RETURNING device, id").get(seq) as { device: string; id: string } | null;
    if (m) db.query("UPDATE messages SET state = 'failed' WHERE device = ? AND mine = 1 AND id = ? AND state = 'waiting' AND gone = 0").run(m.device, m.id);
  }).immediate();
}

/** Call while the contact is online: messages the relay took an hour ago without a receipt are sealed again with other keys, at most 3 times. Returns how many. */
export const resealUndelivered = (db: Database, device: string, now: number): number =>
  db.query("UPDATE out SET sent_at = NULL, envelope = NULL WHERE device = ? AND kind = 'msg' AND sent_at <= ? AND seals < ?").run(device, now - RESEAL_AFTER_MS, SEALS_MAX).changes;

/** Queues one control frame with every receipt that is owed; false when there is none. */
export function queueReceipts(db: Database, device: string): boolean {
  return db.transaction(() => {
    const target = "CASE WHEN read_at IS NOT NULL AND quiet = 0 THEN 'read' ELSE 'delivered' END";
    const items = db.query(`SELECT id, ${target} AS s FROM messages WHERE device = ? AND mine = 0 AND told <> 'read' AND told <> ${target} ORDER BY seq LIMIT ?`).all(device, CONTROL_ITEMS_MAX) as ReceiptItem[];
    if (!items.length) return false;
    for (const i of items) db.query("UPDATE messages SET told = ? WHERE device = ? AND mine = 0 AND id = ?").run(i.s, device, i.id);
    queueControl(db, device, { t: "rcpt", items });
    return true;
  }).immediate();
}

/** Envelopes sent to the relay, for the hourly and daily allowance. */
export const noteSent = (db: Database, kind: "chunk" | "other", now: number): void => void db.query("INSERT INTO sent (at, kind) VALUES (?, ?)").run(now, kind);
export const sentSince = (db: Database, kind: "chunk" | "other", since: number): number => count(db, "SELECT COUNT(*) AS n FROM sent WHERE kind = ? AND at > ?", kind, since);
