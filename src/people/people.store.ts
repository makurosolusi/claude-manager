import type { Database } from "bun:sqlite";
import { appDir } from "../app.paths.ts";
import { freeDiskBytes } from "../nodes/nodes.disk.ts";
import { cleanDeviceName } from "../peers/peers.identity.ts";
import type { Envelope, Identity } from "../peers/peers.types.ts";
import { isThumb, newMessageId, openContent, peekFrame, PeopleCryptoError, type Opened, type PeerKeys } from "./people.crypto.ts";
import { burnOneTimeKey, helloRow, oweHello, ownKeys } from "./people.db.ts";
import { addIncomingFile, fileRow, fileView, headOf, refuse, type FileRow, type FreeBytes } from "./people.files.ts";
import {
  CONTROL_ITEMS_MAX, FRAME, KEEP_DAYS, NICKNAME_MAX_CHARS, PAGE_DEFAULT, PAGE_MAX, TEXT_MAX_CHARS,
  type Cap, type ChatAnswer, type ChatLink, type ChatListAnswer, type ChatPatch, type ChatReady, type ChatSummary, type Content, type Control,
  type FilePause, type MessageView, type PeopleSettings, type QuoteView, type ReceiptItem, type SendBody, type SendState,
} from "./people.types.ts";

// Messages of the people chat: what was written, what waits to go out, and what the page shows. Every change of a message and of what
// belongs to it (its one-time key, its file, its place in the queue) is one transaction. A deleted message leaves an empty row:
// its id stays known, so the same message delivered again is never shown again. No error here carries text or a file name.

/** 0: shown, 1: shown as "deleted", 2: not shown. */
type Gone = 0 | 1 | 2;
export interface MessageRow {
  seq: number; device: string; mine: number; id: string; at: number; kind: "msg" | "unknown"; text: string; re: string | null; file: string | null;
  state: SendState | null; told: "" | "delivered" | "read"; read_at: number | null; quiet: number; gone: Gone;
}
/** `body`: a control frame as JSON. `envelope`: sealed, kept until the relay takes it, so trying again sends the same bytes. */
export interface OutRow { seq: number; device: string; id: string; kind: "msg" | "control"; body: string | null; envelope: string | null; seals: number; tries: number; next_at: number; sent_at: number | null }

const HOUR_MS = 3_600_000;
const RESEAL_AFTER_MS = HOUR_MS;
/** Sealed once, then again at most three times. */
const SEALS_MAX = 4;
/** After this long with their computer online and no hello, their claude-manager is too old. */
const OLD_AFTER_MS = 15 * 60_000;
const PREVIEW_CHARS = 140;
const RANK: Record<SendState, number> = { failed: 0, waiting: 0, sent: 1, delivered: 2, read: 3 };

const message = (db: Database, device: string, mine: boolean, id: string): MessageRow | null =>
  db.query("SELECT * FROM messages WHERE device = ? AND mine = ? AND id = ?").get(device, mine ? 1 : 0, id) as MessageRow | null;
const count = (db: Database, sql: string, ...args: (string | number)[]): number => (db.query(sql).get(...args) as { n: number }).n;
export const noMessage =() => refuse("no-message", "This message is not here any more.", "not_found");

// ---------------------------------------------------------------- settings

export const getSettings = (db: Database): PeopleSettings => ({ receipts: (db.query("SELECT value FROM meta WHERE key = 'receipts'").get() as { value: string } | null)?.value !== "off" });
export function saveSettings(db: Database, s: Partial<PeopleSettings>): PeopleSettings {
  if (s?.receipts !== undefined && typeof s.receipts !== "boolean") throw refuse("bad-request", "receipts: expected true or false");
  if (s?.receipts !== undefined) db.query("INSERT OR REPLACE INTO meta (key, value) VALUES ('receipts', ?)").run(s.receipts ? "on" : "off");
  return getSettings(db);
}

export function patchChat(db: Database, device: string, p: ChatPatch): void {
  if (!p || typeof p !== "object") throw refuse("bad-request", "Expected nickname, muted or keep.");
  if ((p.nickname !== undefined && typeof p.nickname !== "string") || (p.muted !== undefined && typeof p.muted !== "boolean") || (p.keep !== undefined && !KEEP_DAYS.includes(p.keep))) throw refuse("bad-request", "Expected nickname, muted or keep.");
  const nickname = p.nickname === undefined ? undefined : cleanDeviceName(p.nickname).slice(0, NICKNAME_MAX_CHARS) || null;
  db.transaction(() => {
    db.query("INSERT OR IGNORE INTO chats (device) VALUES (?)").run(device);
    if (nickname !== undefined) db.query("UPDATE chats SET nickname = ? WHERE device = ?").run(nickname, device);
    if (p.muted !== undefined) db.query("UPDATE chats SET muted = ? WHERE device = ?").run(p.muted ? 1 : 0, device);
    if (p.keep !== undefined) db.query("UPDATE chats SET keep = ? WHERE device = ?").run(p.keep, device);
  }).immediate();
}

// ---------------------------------------------------------------- writing

/** Stores the owner's message (or puts a failed one back) as `waiting` and queues it. Returns its id. */
export function addOutgoing(db: Database, device: string, body: SendBody, now: number): string {
  const queue = (id: string) => db.query("INSERT INTO out (device, id, kind) VALUES (?, ?, 'msg')").run(device, id);
  if (body && "retry" in body) {
    db.transaction(() => {
      if (db.query("UPDATE messages SET state = 'waiting' WHERE device = ? AND mine = 1 AND id = ? AND state = 'failed' AND gone = 0").run(device, String(body.retry)).changes !== 1) throw noMessage();
      queue(String(body.retry));
    }).immediate();
    return String(body.retry);
  }
  if (typeof body?.text !== "string" || (body.file !== undefined && typeof body.file !== "string") || (body.thumb !== undefined && !isThumb(body.thumb))) throw refuse("bad-request", "Expected a text or a file.");
  if (body.text.length > TEXT_MAX_CHARS) throw refuse("too-long", `A message has at most ${TEXT_MAX_CHARS} characters.`);
  if (!body.text.trim() && !body.file) throw refuse("empty", "Write something or add a file.");
  const id = newMessageId();
  db.transaction(() => {
    if (body.re && !message(db, device, body.re.mine === true, String(body.re.id))) throw noMessage();
    if (body.file && db.query("UPDATE files SET device = ?, state = 'moving', thumb = ?, at = ? WHERE id = ? AND state = 'staged'").run(device, body.thumb ?? null, now, body.file).changes !== 1) {
      throw refuse("no-file", "This file is not here any more. Add it again.", "not_found");
    }
    db.query("INSERT INTO messages (device, mine, id, at, kind, text, re, file, state) VALUES (?, 1, ?, ?, 'msg', ?, ?, ?, 'waiting')").run(device, id, now, body.text, body.re ? String(body.re.id) : null, body.file ?? null);
    queue(id);
  }).immediate();
  return id;
}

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
  return { t: "msg", text: m.text, ...(m.re ? { re: m.re } : {}), ...(file ? { file } : {}) };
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

/** Envelopes sent to the relay, for the hourly and daily allowance. */
export const noteSent = (db: Database, kind: "chunk" | "other", now: number): void => void db.query("INSERT INTO sent (at, kind) VALUES (?, ?)").run(now, kind);
export const sentSince = (db: Database, kind: "chunk" | "other", since: number): number => count(db, "SELECT COUNT(*) AS n FROM sent WHERE kind = ? AND at > ?", kind, since);

// ---------------------------------------------------------------- receiving

/** new: stored. known: seen before, nothing changed. used: its one-time key was used by another message, refused. no-key: we lack a key it names. */
export type Received = "new" | "known" | "used" | "no-key";
export interface IncomingPlace { dir?: string; free?: FreeBytes }

/**
 * Stores an opened, authentic message and deletes the one-time key it used (`opk`, 0: none), both in one transaction. A copy of a known
 * message, sealed with another key, stores nothing but still uses up that key, or the copy could be opened later.
 */
export function storeIncoming(db: Database, device: string, m: { id: string; at: number; opk: number; content: Opened }, now: number, o: IncomingPlace = {}): Received {
  return db.transaction((): Received => {
    if (m.opk !== 0 && !burnOneTimeKey(db, device, m.opk)) return "used";
    if (message(db, device, false, m.id)) {
      db.query("UPDATE messages SET told = '' WHERE device = ? AND mine = 0 AND id = ?").run(device, m.id); // they sent it again: our receipt got lost
      return "known";
    }
    const c = m.content;
    const file = c.t === "msg" && c.file ? addIncomingFile(db, device, c.file, now, o.dir ?? appDir(), o.free ?? freeDiskBytes) : null;
    const understood = c.t === "msg" && (!c.file || file !== null);
    // the relay's time is not proven: never from the future, or the message would never expire
    db.query("INSERT INTO messages (device, mine, id, at, kind, text, re, file) VALUES (?, 0, ?, ?, ?, ?, ?, ?)")
      .run(device, m.id, Number.isSafeInteger(m.at) && m.at > 0 ? Math.min(m.at, now) : now, understood ? "msg" : "unknown", understood ? c.text : "", understood ? (c.re ?? null) : null, file);
    return "new";
  }).immediate();
}

/** Opens and stores a content frame from a linked, unblocked contact. Throws a PeopleCryptoError when it is not authentic; no key is used up then. */
export async function receiveContent(db: Database, me: Identity, from: PeerKeys, env: Envelope & { at: number }, now: number, o: IncomingPlace = {}): Promise<Received> {
  const f = peekFrame(env);
  if (f.kind !== FRAME.content) throw new PeopleCryptoError("malformed", `envelope ${env.id}: not a message`);
  const keys = ownKeys(db, from.deviceId, f.spk, f.opk);
  if (!keys) {
    if (message(db, from.deviceId, false, env.id)) return "known"; // the very same envelope again: its key is gone
    oweHello(db, from.deviceId, now); // they may use keys from before a restored backup
    return "no-key";
  }
  return storeIncoming(db, from.deviceId, { id: env.id, at: env.at, opk: f.opk, content: await openContent(me, from, env, keys) }, now, o);
}

/** Moves own messages forward (never back). Ids that are not here are ignored. */
export function applyReceipts(db: Database, device: string, items: readonly ReceiptItem[]): void {
  db.transaction(() => {
    for (const { id, s } of items) {
      const m = message(db, device, true, id);
      if (!m) continue;
      db.query("DELETE FROM out WHERE device = ? AND id = ? AND kind = 'msg'").run(device, id);
      if (!m.gone && m.state && RANK[s] > RANK[m.state]) db.query("UPDATE messages SET state = ? WHERE seq = ?").run(s, m.seq);
    }
  }).immediate();
}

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

/** The owner saw everything up to `upTo`. With read receipts off, the other side is never told, also not after they are turned on. */
export function markRead(db: Database, device: string, upTo: number, now: number): number {
  db.query("UPDATE messages SET read_at = ?, quiet = ? WHERE device = ? AND mine = 0 AND read_at IS NULL AND seq <= ?").run(now, getSettings(db).receipts ? 0 : 1, device, upTo);
  return unreadOf(db, device);
}
const unreadOf = (db: Database, device: string): number => count(db, "SELECT COUNT(*) AS n FROM messages WHERE device = ? AND gone = 0 AND mine = 0 AND read_at IS NULL", device);

// ---------------------------------------------------------------- what the page shows

/** What the linked contacts (peers.db) say about one device. */
export interface ChatContact { device: string; name: string; link: ChatLink; online: boolean; lastSeen: number | null }

const oneLine = (s: string): string => s.replace(/\s+/g, " ").trim().slice(0, PREVIEW_CHARS);
const fileOf = (db: Database, m: MessageRow): FileRow | null => (m.file ? fileRow(db, m.file) : null);
const kindOf = (m: MessageRow): MessageView["kind"] => (m.gone ? "deleted" : m.kind);
/** Read receipts work both ways: with ours off, theirs is not shown either. */
const stateOf = (m: MessageRow, receipts: boolean): SendState | null => (!m.mine || m.gone ? null : m.state === "read" && !receipts ? "delivered" : m.state);

function readyOf(db: Database, c: ChatContact): ChatReady {
  const h = helloRow(db, c.device);
  if (h?.clock) return "clock";
  if (h && h.caps !== null) return "ready";
  return h?.waiting_since && c.lastSeen !== null && c.lastSeen - h.waiting_since >= OLD_AFTER_MS ? "old" : "waiting";
}

export function chatSummary(db: Database, c: ChatContact): ChatSummary {
  const row = db.query("SELECT nickname, muted, keep FROM chats WHERE device = ?").get(c.device) as { nickname: string | null; muted: number; keep: ChatSummary["keep"] } | null;
  const m = db.query("SELECT * FROM messages WHERE device = ? AND gone < 2 ORDER BY seq DESC LIMIT 1").get(c.device) as MessageRow | null;
  const caps = helloRow(db, c.device)?.caps;
  return {
    ...c, nickname: row?.nickname ?? null, ready: readyOf(db, c), caps: caps ? (JSON.parse(caps) as Cap[]) : [], muted: row?.muted === 1, keep: row?.keep ?? 0, unread: unreadOf(db, c.device),
    last: m && { at: m.at, mine: m.mine === 1, kind: kindOf(m), text: oneLine(m.text), fileName: fileOf(db, m)?.name ?? null, state: stateOf(m, getSettings(db).receipts) },
  };
}

/** Keeps a contact's device name with its chat, so the chat still has a name after they are unlinked. */
export const noteName = (db: Database, device: string, name: string): void =>
  void db.query("INSERT INTO chats (device, name) VALUES (?1, ?2) ON CONFLICT(device) DO UPDATE SET name = ?2 WHERE name IS NOT ?2").run(device, cleanDeviceName(name));

/** Every device with messages here, also one that is not linked any more, with the name last noted. */
export const chatDevices = (db: Database): { device: string; name: string | null }[] =>
  db.query("SELECT DISTINCT m.device, c.name FROM messages m LEFT JOIN chats c ON c.device = m.device WHERE m.gone < 2").all() as { device: string; name: string | null }[];

/** Chats, newest message first, then contacts without one. Pass an `unlinked` contact for each of `chatDevices` that peers.db lacks. */
export function chatList(db: Database, contacts: readonly ChatContact[]): ChatListAnswer {
  const chats = contacts.map((c) => chatSummary(db, c)).sort((a, b) => (b.last?.at ?? 0) - (a.last?.at ?? 0) || (a.nickname ?? a.name).localeCompare(b.nickname ?? b.name));
  return { chats, unread: chats.reduce((n, c) => n + (c.muted ? 0 : c.unread), 0), settings: getSettings(db) };
}

function quoteOf(db: Database, device: string, id: string): QuoteView {
  const m = message(db, device, true, id) ?? message(db, device, false, id);
  return { id, mine: m?.mine === 1, text: m ? oneLine(m.text) : "", fileName: m ? (fileOf(db, m)?.name ?? null) : null, gone: !m || m.gone > 0 };
}

/** `pauseOf`: why a moving file stands still, known by the sender loop. */
export function messageView(db: Database, m: MessageRow, receipts: boolean, pauseOf: (fileId: string) => FilePause | null = () => null): MessageView {
  const f = fileOf(db, m);
  return { id: m.id, mine: m.mine === 1, seq: m.seq, at: m.at, kind: kindOf(m), text: m.text, quote: m.re ? quoteOf(db, m.device, m.re) : null, file: f && fileView(f, pauseOf(f.id)), state: stateOf(m, receipts) };
}

/** One own message as the page shows it, for the answer of a send. */
export function sentView(db: Database, device: string, id: string): MessageView {
  const m = message(db, device, true, id);
  if (!m) throw noMessage();
  return messageView(db, m, getSettings(db).receipts);
}

/** One page of a chat, oldest first: the newest messages, or those before the seq `before`. */
export function chatPage(db: Database, device: string, o: { before?: number; limit?: number } = {}, pauseOf?: (fileId: string) => FilePause | null): Omit<ChatAnswer, "chat"> {
  const limit = Math.min(Math.max(Math.trunc(o.limit ?? PAGE_DEFAULT) || 1, 1), PAGE_MAX);
  const rows = db.query("SELECT * FROM messages WHERE device = ? AND gone < 2 AND seq < ? ORDER BY seq DESC LIMIT ?").all(device, o.before ?? Number.MAX_SAFE_INTEGER, limit + 1) as MessageRow[];
  const { receipts } = getSettings(db);
  const first = db.query("SELECT MIN(seq) AS seq FROM messages WHERE device = ? AND gone = 0 AND mine = 0 AND read_at IS NULL").get(device) as { seq: number | null };
  return { messages: rows.slice(0, limit).reverse().map((m) => messageView(db, m, receipts, pauseOf)), more: rows.length > limit, firstUnread: first.seq };
}
