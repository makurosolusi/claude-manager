import type { Database } from "bun:sqlite";
import type { Span } from "./since.types.ts";

// When the owner was away. One mark for all his devices, so an absence is one absence with a phone and a desktop open. The rules are
// pure; the mark is kept in tasks.db, so a restart of the host neither forgets an absence nor shows one twice.

/** Away for less than this is not an absence. */
export const AWAY_MS = 30 * 60_000;
/** An absence nobody looked at is old news this long after he came back; until then a new one is added to it. */
export const UNSEEN_MS = 12 * 3_600_000;

/** `here`: his last sign on any device. `open`: an absence that ended and that he has not seen the card of. */
export interface Mark { here: number | null; open: Span | null }
export const NO_MARK: Mark = { here: null, open: null };

const live = (m: Mark, now: number): Span | null => (m.open && now - m.open.to < UNSEEN_MS ? m.open : null);

/** The absence to tell him about: the one under way (he is not back yet), or the last one he has not seen. */
export function spanOf(m: Mark, now: number): Span | null {
  if (m.here !== null && now - m.here >= AWAY_MS) return { from: live(m, m.here)?.from ?? m.here, to: now };
  return live(m, now);
}

/** He gave a sign: an absence under way ends now. */
export const arrive = (m: Mark, now: number): Mark => ({ here: now, open: spanOf(m, now) });

/** He saw the card of the absence that began at `from`; null when that one is not open (any more). */
export const closeSpan = (m: Mark, from: number, now: number): Mark | null => (spanOf(m, now)?.from === from ? { here: now, open: null } : null);

const TABLE = "CREATE TABLE IF NOT EXISTS since_state (key TEXT PRIMARY KEY, value TEXT NOT NULL)";
/** Small values that outlive the host, beside the tasks. Made on open without a version bump: an older binary ignores the table. */
export interface SinceState { get(key: string): string | null; set(key: string, value: string): void }

export function sinceState(db: Database): SinceState {
  db.run(TABLE);
  return {
    get: (key) => db.query<{ value: string }, [string]>("SELECT value FROM since_state WHERE key = ?").get(key)?.value ?? null,
    set: (key, value) => void db.run("INSERT INTO since_state (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", [key, value]),
  };
}
