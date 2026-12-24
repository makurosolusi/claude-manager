/**
 * One Telegram voice on linked computers (docs/plans/telegram-one-voice-nodes.md): while a principal's Central speaks for this
 * node, its news goes out as quiet progress rows (outbox.tg = "central") the principal bundles. Each row is for one principal
 * (outbox.tgTo), so no two bundle it. A row that principal says it filed becomes "taken"; an old unfiled one is the node's to send.
 */
import type { Database } from "bun:sqlite";
import { maskText } from "../claude/secret.mask.ts";
import { CliError } from "../cli.error.ts";
import { immediate } from "./nodes.db.ts";
import { centralPrincipal, prune, toItem, type Row } from "./nodes.outbox.ts";
import { BODY_MAX, PROTOCOL, TITLE_MAX, TOOK_MAX, type OutboxItem } from "./nodes.types.ts";

const HASH_CHARS = 32;

/** True when a principal role.json lists has said its Central speaks for this node. */
export function centralAbove(db: Database): boolean {
  return centralPrincipal(db) !== null;
}

/** Stores what one principal last said about its Central; the caller checks that role.json lists it. */
export function setCentral(db: Database, principalId: string, on: boolean): void {
  db.run("INSERT INTO followers (principalId, central) VALUES (?1, ?2) ON CONFLICT (principalId) DO UPDATE SET central = ?2", [principalId, on ? 1 : 0]);
}

export interface News { text: string; project?: string; managerId?: string; dedupe?: string }

/** Files one piece of news for the principal: line 1 is the title, the rest the body. The same `dedupe` is stored once. Throws when it cannot be stored. */
export function handOver(db: Database, n: News, now = Date.now()): void {
  const text = maskText(n.text.trim(), { prose: true }).text;
  if (!text) throw new CliError("news text is required");
  const title = text.split("\n", 1)[0]!.slice(0, TITLE_MAX);
  const body = text.slice(title.length).trim().slice(0, BODY_MAX);
  const id = `news:${n.dedupe === undefined ? Bun.randomUUIDv7() : new Bun.CryptoHasher("sha256").update(n.dedupe).digest("hex").slice(0, HASH_CHARS)}`;
  immediate(db, () => {
    db.run("INSERT OR IGNORE INTO outbox (id, v, kind, title, body, refs, managerId, project, createdAt, tg, tgTo) VALUES (?, ?, 'progress', ?, ?, '[]', ?, ?, ?, 'central', ?)",
      [id, PROTOCOL, title, body, n.managerId ?? null, n.project ?? null, now, centralPrincipal(db)]);
    prune(db, now);
  });
}

/** The principal filed these rows: the ones handed to it are no longer this node's to send. `ids` comes off the wire. */
export function takeNews(db: Database, principalId: string, ids: readonly unknown[]): void {
  const known = ids.slice(0, TOOK_MAX).filter((id): id is string => typeof id === "string");
  db.run("UPDATE outbox SET tg = 'taken' WHERE tg = 'central' AND tgTo = ? AND id IN (SELECT value FROM json_each(?))", [principalId, JSON.stringify(known)]);
}

/** Every handed-over row still unfiled and unsent, once the oldest of them is `maxAge` old; else none. */
export function overdueNews(db: Database, now: number, maxAge: number): OutboxItem[] {
  const rows = db.query<Row, []>("SELECT * FROM outbox WHERE tg = 'central' AND tgSentAt IS NULL ORDER BY rowid").all();
  return rows.some((r) => now - r.createdAt >= maxAge) ? rows.map(toItem) : [];
}

/** Records that this node sent these rows to the owner's Telegram itself. */
export function markNewsSent(db: Database, rowids: number[], now = Date.now()): void {
  db.run("UPDATE outbox SET tgSentAt = ? WHERE tgSentAt IS NULL AND rowid IN (SELECT value FROM json_each(?))", [now, JSON.stringify(rowids)]);
}
