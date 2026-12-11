import { Database } from "bun:sqlite";
import { chmodSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { assertTestWriteSafe } from "../app.paths.ts";
import { BACKOFF_MAX_MS, feedbackDir, QUEUE_CAP, RETRY_EVERY_MS } from "./feedback.types.ts";

export interface QueuedItem { id: string; kind: string; title: string; body: string; fingerprint: string; createdAt: number; attempts: number; nextAt: number; lastError: string | null }

export const outboxPath = () => join(feedbackDir(), "outbox.db");

const SCHEMA = `
CREATE TABLE IF NOT EXISTS outbox (
  id TEXT PRIMARY KEY, kind TEXT NOT NULL, title TEXT NOT NULL, body TEXT NOT NULL DEFAULT '',
  fingerprint TEXT NOT NULL, createdAt INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 0,
  nextAt INTEGER NOT NULL DEFAULT 0, lastError TEXT
)`;

/** Opens the queue (owner-only folder and file, WAL), creating it on first use. Items are stored already redacted. */
export function openOutbox(path = outboxPath()): Database {
  assertTestWriteSafe(path);
  mkdirSync(feedbackDir(), { recursive: true, mode: 0o700 });
  const db = new Database(path, { create: true, strict: true });
  chmodSync(path, 0o600);
  db.run("PRAGMA busy_timeout = 5000");
  db.run("PRAGMA journal_mode = WAL");
  db.run(SCHEMA);
  return db;
}

/** Adds an item and drops the oldest beyond QUEUE_CAP; returns its id. */
export function enqueue(db: Database, it: Pick<QueuedItem, "kind" | "title" | "body" | "fingerprint">, now = Date.now()): string {
  const id = Bun.randomUUIDv7();
  db.run("INSERT INTO outbox (id, kind, title, body, fingerprint, createdAt) VALUES (?, ?, ?, ?, ?, ?)", [id, it.kind, it.title, it.body, it.fingerprint, now]);
  db.run("DELETE FROM outbox WHERE id IN (SELECT id FROM outbox ORDER BY createdAt DESC, rowid DESC LIMIT -1 OFFSET ?)", [QUEUE_CAP]);
  return id;
}

/** Items in send order; `due` keeps only those whose backoff has passed. */
export function pending(db: Database, now: number, due: boolean): QueuedItem[] {
  return db.query<QueuedItem, [number]>("SELECT * FROM outbox WHERE nextAt <= ? ORDER BY createdAt, rowid").all(due ? now : Number.MAX_SAFE_INTEGER);
}

export const countPending = (db: Database): number => db.query<{ n: number }, []>("SELECT COUNT(*) AS n FROM outbox").get()!.n;
export const remove = (db: Database, id: string): void => void db.run("DELETE FROM outbox WHERE id = ?", [id]);

/** Records a failed attempt; the next one waits RETRY_EVERY_MS doubled per attempt, up to BACKOFF_MAX_MS. */
export function fail(db: Database, it: QueuedItem, error: string, now = Date.now()): void {
  const wait = Math.min(RETRY_EVERY_MS * 2 ** it.attempts, BACKOFF_MAX_MS);
  db.run("UPDATE outbox SET attempts = attempts + 1, nextAt = ?, lastError = ? WHERE id = ?", [now + wait, error.slice(0, 200), it.id]);
}
