import type { Database } from "bun:sqlite";
import type { Span } from "./since.types.ts";

// When the owner was away. One mark for all his devices, so an absence is one absence with a phone and a desktop open. The rules are
// pure; the mark is kept in tasks.db, so a restart of the host neither forgets an absence nor shows one twice.

/** Away for less than this is not an absence. */
export const AWAY_MS = 30 * 60_000;
/** An absence nobody looked at is old news this long after he came back; until then a new one is added to it. */
export const UNSEEN_MS = 12 * 3_600_000;

/** The last absence that had news stays readable this long after he came back. */
export const KEEP_LAST_MS = 7 * 86_400_000;

/** `here`: his last sign on any device. `open`: an absence that ended and that he has not seen the card of. `last`: the newest one with news that is not open any more. */
export interface Mark { here: number | null; open: Span | null; last: Span | null }
export const NO_MARK: Mark = { here: null, open: null, last: null };

/** Whether something finished or got stuck in the span: only such an absence is kept. */
export type HasNews = (s: Span) => boolean;

const live = (m: Mark, now: number): Span | null => (m.open && now - m.open.to < UNSEEN_MS ? m.open : null);

/** An open absence nobody looked at in time is over, and becomes the last one if it had news. */
export function settle(m: Mark, now: number, news: HasNews): Mark {
  // While he is away, age counts up to when he left: that one is still added to the absence under way.
  const at = m.here !== null && now - m.here >= AWAY_MS ? m.here : now;
  if (!m.open || live(m, at)) return m;
  return { ...m, open: null, last: news(m.open) ? m.open : m.last };
}

export const lastOf = (m: Mark, now: number): Span | null => (m.last && now - m.last.to < KEEP_LAST_MS ? m.last : null);

/** The absence to tell him about: the one under way (he is not back yet), or the last one he has not seen. */
export function spanOf(m: Mark, now: number): Span | null {
  if (m.here !== null && now - m.here >= AWAY_MS) return { from: live(m, m.here)?.from ?? m.here, to: now };
  return live(m, now);
}

/** He gave a sign: an absence under way ends now. */
export const arrive = (m: Mark, now: number): Mark => ({ ...m, here: now, open: spanOf(m, now) });

/** He saw the card of the absence that began at `from`; null when that one is not open (any more). */
export function closeSpan(m: Mark, from: number, now: number, news: HasNews): Mark | null {
  const span = spanOf(m, now);
  return span?.from === from ? { here: now, open: null, last: news(span) ? span : m.last } : null;
}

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
