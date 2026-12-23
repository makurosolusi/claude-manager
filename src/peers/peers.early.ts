import type { Database } from "bun:sqlite";
import { KEEP_MS } from "./peers.chat.types.ts";
import { directoryAt, forgetSync, noteHeard } from "./peers.directory.ts";
import type { Envelope } from "./peers.types.ts";

// Nothing written early is lost, on either side of a new link:
// - "unheard": a device whose code was entered here and that has not answered yet. An older version drops what comes before its owner
//   presses Accept, so our messages to it wait in the outbox until its first envelope.
// - "early": what a contact still pending here (joined before joining connected at once) wrote. It is kept sealed, as it came: not opened,
//   shown, counted, logged or answered. It is handled after Accept and deleted with Decline and Block.

/** Most envelopes, and most bytes of them, kept for one pending contact; what comes after that is dropped. */
export const EARLY_MAX = 200;
export const EARLY_MAX_BYTES = 2 * 1024 * 1024;

/** An envelope as the relay handed it over, with the time it got there. */
export type EarlyEnvelope = Envelope & { at: number };
interface EarlyRow { seq: number; from_device: string; envelope: string }

const unheardKey = (device: string): string => `unheard:${device}`;
/** SQL that is true while `column` names a device that has not answered yet. */
export const unheardSql = (column: string): string => `EXISTS (SELECT 1 FROM meta WHERE key = 'unheard:' || ${column})`;

export const markUnheard = (db: Database, device: string): void =>
  void db.query("INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)").run(unheardKey(device), String(Date.now()));
export const isUnheard = (db: Database, device: string): boolean => db.query("SELECT 1 FROM meta WHERE key = ?").get(unheardKey(device)) !== null;
/** Lets the messages kept for `device` go. */
export const clearUnheard = (db: Database, device: string): void => void db.query("DELETE FROM meta WHERE key = ?").run(unheardKey(device));

/** An envelope of a linked device arrived: it knows us now. A question for its managers asked before that may be lost, so it is asked again at once. */
export function heardNow(db: Database, device: string): void {
  if (!isUnheard(db, device)) return;
  clearUnheard(db, device);
  if (directoryAt(db, device) === null) forgetSync(db, device);
  noteHeard(db, device, false);
}

const ensureEarly = (db: Database): void =>
  void db.run("CREATE TABLE IF NOT EXISTS early (seq INTEGER PRIMARY KEY AUTOINCREMENT, from_device TEXT NOT NULL, id TEXT NOT NULL, envelope TEXT NOT NULL, at INTEGER NOT NULL, UNIQUE (from_device, id))");

/**
 * Keeps an envelope of a pending contact as it came. False when it was not kept: it was there already, the limits are reached, or the
 * contact is not pending any more. One statement, so a Block or Decline in another process can't be followed by a late row.
 */
export function keepEarly(db: Database, { v, id, from, to, n, ct, at }: EarlyEnvelope, now = Date.now()): boolean {
  ensureEarly(db);
  const envelope = JSON.stringify({ v, id, from, to, n, ct, at });
  return db.query(`INSERT OR IGNORE INTO early (from_device, id, envelope, at) SELECT ?1, ?2, ?3, ?4
    WHERE EXISTS (SELECT 1 FROM contacts WHERE device_id = ?1 AND state = 'pending' AND blocked = 0)
      AND (SELECT COUNT(*) < ?5 AND COALESCE(SUM(LENGTH(envelope)), 0) + LENGTH(?3) <= ?6 FROM early WHERE from_device = ?1)`)
    .run(from, id, envelope, now, EARLY_MAX, EARLY_MAX_BYTES).changes === 1;
}

/** Deletes what was kept from a device that was declined, unlinked or blocked. */
export function forgetEarly(db: Database, device: string): void {
  ensureEarly(db);
  db.query("DELETE FROM early WHERE from_device = ?").run(device);
}

/** Runs of deliverEarly in this process, by database: the poll and the round every two seconds must not hand on the same row at once. */
const delivering = new Map<string, Promise<void>>();

/**
 * Hands what was kept from contacts that are accepted now to `handle`, oldest first, one run at a time in this process. A row goes only
 * after it was handled, so a crash repeats one message (its id is known then) instead of losing it; when `handle` answers false it stays
 * for the next run and the rows after it go on. Rows too old, or of a device that is no contact or blocked, are deleted.
 */
export async function deliverEarly(db: Database, handle: (m: EarlyEnvelope) => Promise<boolean | void>, now = Date.now()): Promise<void> {
  const before = delivering.get(db.filename);
  const run = (async () => {
    await before?.catch(() => undefined); // its own caller hears of that
    await deliverRows(db, handle, now);
  })();
  delivering.set(db.filename, run);
  try {
    await run;
  } finally {
    if (delivering.get(db.filename) === run) delivering.delete(db.filename);
  }
}

async function deliverRows(db: Database, handle: (m: EarlyEnvelope) => Promise<boolean | void>, now: number): Promise<void> {
  ensureEarly(db);
  if (!db.query("SELECT 1 FROM early LIMIT 1").get()) return;
  db.query("DELETE FROM early WHERE at < ? OR from_device NOT IN (SELECT device_id FROM contacts WHERE blocked = 0)").run(now - KEEP_MS);
  const next = db.query("SELECT e.seq, e.from_device, e.envelope FROM early e JOIN contacts c ON c.device_id = e.from_device WHERE c.state = 'active' AND c.blocked = 0 AND e.seq > ? ORDER BY e.seq LIMIT 1");
  const after = (seq: number) => next.get(seq) as EarlyRow | null;
  for (let row = after(0); row; row = after(row.seq)) { // read anew each time: a Block may come in between
    if ((await handle(JSON.parse(row.envelope) as EarlyEnvelope)) !== false) db.query("DELETE FROM early WHERE seq = ?").run(row.seq);
  }
}
