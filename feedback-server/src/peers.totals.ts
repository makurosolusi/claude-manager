import type { Database } from "bun:sqlite";

// Running totals of the relay queue, so a send does not sum the whole table. They are computed from the table the first
// time a database is used (so a restart recomputes them) and every insert and delete of `peer_msg` goes through here.

interface Totals { messages: number; bytes: number }
const totals = new WeakMap<Database, Totals>();

const sizeSql = "length(n) + length(ct)";

/** The current totals of queued messages and bytes (nonce + ciphertext characters). */
export function queueTotals(db: Database): Readonly<Totals> {
  let t = totals.get(db);
  if (!t) {
    const r = db.query(`SELECT COUNT(*) AS n, COALESCE(SUM(${sizeSql}), 0) AS bytes FROM peer_msg`).get() as { n: number; bytes: number };
    t = { messages: r.n, bytes: r.bytes };
    totals.set(db, t);
  }
  return t;
}

/** Records one message of `size` bytes inserted. */
export function noteInserted(db: Database, size: number): void {
  const t = queueTotals(db) as Totals;
  t.messages += 1;
  t.bytes += size;
}

/** Deletes the `peer_msg` rows matching `where` (a constant SQL condition, never request data) and keeps the totals right; returns how many. */
export function deleteMessages(db: Database, where: string, ...args: (string | number)[]): number {
  const t = queueTotals(db) as Totals;
  const gone = db.query(`SELECT COUNT(*) AS n, COALESCE(SUM(${sizeSql}), 0) AS bytes FROM peer_msg WHERE ${where}`).get(...args) as { n: number; bytes: number };
  if (gone.n === 0) return 0;
  db.query(`DELETE FROM peer_msg WHERE ${where}`).run(...args);
  t.messages -= gone.n;
  t.bytes -= gone.bytes;
  return gone.n;
}

/** A per-key counter per UTC day (in memory, resets at midnight and on restart); `hit` is false once `max` is used up. */
export function createDailyCounter(max: number, now: () => number = Date.now) {
  const DAY_MS = 86_400_000;
  const counts = new Map<string, { day: number; n: number }>();
  return {
    hit(key: string, n = 1): boolean {
      const day = Math.floor(now() / DAY_MS);
      if (counts.size > 50_000) for (const [k, v] of counts) if (v.day !== day) counts.delete(k);
      const c = counts.get(key);
      const cur = c && c.day === day ? c : { day, n: 0 };
      if (cur.n + n > max) return false;
      cur.n += n;
      counts.set(key, cur);
      return true;
    },
  };
}
