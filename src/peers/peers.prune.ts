import type { Database } from "bun:sqlite";
import { pruneAudit } from "./peers.audit.ts";
import { KEEP_MS, RATE_WINDOW_MS } from "./peers.chat.types.ts";
import { INVITE_TTL_MS } from "./peers.invite.ts";
import { CANCELLED_PREFIX } from "./peers.link.ts";
import { expireWaiting } from "./peers.review.ts";

// Keeps the chat database small: old bodies and finished work go, threads left with nothing go. A message row stays (body
// emptied) so its id still marks an old envelope as a replay.

const DAY_MS = 86_400_000;
const EMPTY = "{}";
/** How long a decided review row is kept (the audit keeps its own rows); a "limited" one (a flood) goes after a day. */
export const REVIEW_KEEP_MS = 180 * DAY_MS;
export const LIMITED_KEEP_MS = DAY_MS;

/** One cleaning pass. */
export function pruneChat(db: Database, now = Date.now()): void {
  const cutoff = now - KEEP_MS;
  db.query("DELETE FROM work WHERE done = 1 AND at < ?").run(cutoff);
  db.query("DELETE FROM meta WHERE key LIKE ? AND CAST(value AS INTEGER) < ?").run(`${CANCELLED_PREFIX}%`, now - INVITE_TTL_MS);
  db.query("DELETE FROM rate WHERE at < ?").run(now - RATE_WINDOW_MS);
  expireWaiting(db, now);
  db.query("DELETE FROM review WHERE state != 'waiting' AND decided_at < ?").run(now - REVIEW_KEEP_MS);
  db.query("DELETE FROM review WHERE state = 'limited' AND at < ?").run(now - LIMITED_KEEP_MS);
  pruneAudit(db, now);
  db.query("UPDATE messages SET body = ? WHERE at < ? AND body != ?").run(EMPTY, cutoff, EMPTY);
  const dead = "created_at < ? AND NOT EXISTS (SELECT 1 FROM messages m WHERE m.thread_id = threads.id AND m.body != '{}')";
  db.query(`DELETE FROM review_approvals WHERE thread_id IN (SELECT id FROM threads WHERE ${dead})`).run(cutoff);
  db.query(`DELETE FROM members WHERE thread_id IN (SELECT id FROM threads WHERE ${dead})`).run(cutoff);
  db.query(`DELETE FROM threads WHERE ${dead}`).run(cutoff);
}

/** Runs `pruneChat` at most once a day. */
export function pruneDaily(db: Database, now = Date.now()): void {
  const last = Number((db.query("SELECT value FROM meta WHERE key = 'pruned'").get() as { value: string } | null)?.value ?? 0);
  if (now - last < DAY_MS) return;
  pruneChat(db, now);
  db.query("INSERT INTO meta (key, value) VALUES ('pruned', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(String(now));
}
