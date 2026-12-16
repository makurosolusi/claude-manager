import { Database } from "bun:sqlite";
import { chmodSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { assertTestWriteSafe } from "../app.paths.ts";
import { BACKOFF_MAX_MS, feedbackDir, QUEUE_CAP, RETRY_EVERY_MS } from "./feedback.types.ts";
import type { DeliveredNotice, QueueReason } from "./feedback.view.types.ts";

export interface QueuedItem { id: string; kind: string; title: string; body: string; fingerprint: string; project: string; createdAt: number; attempts: number; nextAt: number; lastError: string | null }

export const outboxPath = () => join(feedbackDir(), "outbox.db");

const SCHEMA = `
CREATE TABLE IF NOT EXISTS outbox (
  id TEXT PRIMARY KEY, kind TEXT NOT NULL, title TEXT NOT NULL, body TEXT NOT NULL DEFAULT '',
  fingerprint TEXT NOT NULL, createdAt INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 0,
  nextAt INTEGER NOT NULL DEFAULT 0, lastError TEXT
);
-- Why: the queue must say why it is stuck (503 paused, 429, unreachable) and that waiting reports went out, across
-- processes (CLI, host, dashboard). Key/value so later notes need no migration; old builds ignore the table.
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)`;

/** Opens the queue (owner-only folder and file, WAL), creating it on first use. Items are stored already redacted. */
export function openOutbox(path = outboxPath()): Database {
  assertTestWriteSafe(path);
  mkdirSync(feedbackDir(), { recursive: true, mode: 0o700 });
  const db = new Database(path, { create: true, strict: true });
  chmodSync(path, 0o600);
  db.run("PRAGMA busy_timeout = 5000");
  db.run("PRAGMA journal_mode = WAL");
  db.exec(SCHEMA);
  // Why: the project key is chosen when the report is written, so a retry from the host (another cwd) still files it under the right project.
  if (!db.query<{ name: string }, []>("SELECT name FROM pragma_table_info('outbox')").all().some((c) => c.name === "project")) {
    db.run("ALTER TABLE outbox ADD COLUMN project TEXT NOT NULL DEFAULT ''");
  }
  return db;
}

/** Adds an item and drops the oldest beyond QUEUE_CAP; returns its id. */
export function enqueue(db: Database, it: Pick<QueuedItem, "kind" | "title" | "body" | "fingerprint" | "project">, now = Date.now()): string {
  const id = Bun.randomUUIDv7();
  db.run("INSERT INTO outbox (id, kind, title, body, fingerprint, project, createdAt) VALUES (?, ?, ?, ?, ?, ?, ?)", [id, it.kind, it.title, it.body, it.fingerprint, it.project, now]);
  db.run("DELETE FROM outbox WHERE id IN (SELECT id FROM outbox ORDER BY createdAt DESC, rowid DESC LIMIT -1 OFFSET ?)", [QUEUE_CAP]);
  return id;
}

/** Items in send order; `due` keeps only those whose backoff has passed. */
export function pending(db: Database, now: number, due: boolean): QueuedItem[] {
  return db.query<QueuedItem, [number]>("SELECT * FROM outbox WHERE nextAt <= ? ORDER BY createdAt, rowid").all(due ? now : Number.MAX_SAFE_INTEGER);
}

export const countPending = (db: Database): number => db.query<{ n: number }, []>("SELECT COUNT(*) AS n FROM outbox").get()!.n;
export const remove = (db: Database, id: string): void => void db.run("DELETE FROM outbox WHERE id = ?", [id]);

/**
 * Records a failed attempt; the next one waits RETRY_EVERY_MS doubled per attempt, up to BACKOFF_MAX_MS, or at least
 * `minWaitMs` (a 429's Retry-After).
 */
export function fail(db: Database, it: QueuedItem, error: string, now = Date.now(), minWaitMs = 0): void {
  const wait = Math.max(Math.min(RETRY_EVERY_MS * 2 ** it.attempts, BACKOFF_MAX_MS), minWaitMs);
  db.run("UPDATE outbox SET attempts = attempts + 1, nextAt = ?, lastError = ? WHERE id = ?", [now + wait, error.slice(0, 200), it.id]);
}

/**
 * Earliest createdAt and retry time over the queue (null when empty). A report never tried has nextAt 0 ("due now");
 * it counts from when it was queued, so the next retry is never shown as 1970.
 */
export const queueTimes = (db: Database): { oldestAt: number | null; nextAt: number | null } =>
  db.query<{ oldestAt: number | null; nextAt: number | null }, []>("SELECT MIN(createdAt) AS oldestAt, MIN(MAX(nextAt, createdAt)) AS nextAt FROM outbox").get()!;

/** A JSON value from `meta`, or null when unset or unreadable (a broken row is treated as unset and overwritten next time). */
export function getMeta<T>(db: Database, key: string): T | null {
  const row = db.query<{ value: string }, [string]>("SELECT value FROM meta WHERE key = ?").get(key);
  if (!row) return null;
  try {
    return JSON.parse(row.value) as T;
  } catch {
    return null; // only this module writes meta, always JSON; a hand-edited row reads as unset rather than breaking the queue
  }
}

/** Sets (or with null, clears) a `meta` key. */
export function setMeta(db: Database, key: string, value: unknown): void {
  if (value === null) db.run("DELETE FROM meta WHERE key = ?", [key]);
  else db.run("INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value", [key, JSON.stringify(value)]);
}

/** `meta` keys: why the queue is stuck, its last failure text, and the unseen "waiting reports delivered" notice. */
export const META = { reason: "reason", lastError: "lastError", delivered: "delivered" } as const;

/**
 * Notes a flush in `meta`: a failure sets the reason while anything waits; a send or an empty queue clears it; reports
 * that had waited add to the unseen delivered notice.
 */
export function recordOutcome(db: Database, r: { sent: number; pending: number; delivered: number }, failure: { reason: QueueReason; error: string } | null, now: number): void {
  if (failure && r.pending > 0) {
    setMeta(db, META.reason, failure.reason);
    setMeta(db, META.lastError, failure.error.slice(0, 200));
  } else if (r.sent > 0 || r.pending === 0) {
    setMeta(db, META.reason, null);
    setMeta(db, META.lastError, null);
  }
  if (r.delivered > 0) setMeta(db, META.delivered, { count: (getMeta<DeliveredNotice>(db, META.delivered)?.count ?? 0) + r.delivered, at: now });
}
